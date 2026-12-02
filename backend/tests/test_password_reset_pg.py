"""Forgot / reset password (US-04) on a real PostgreSQL database built from the migrations.

The database is created with ``alembic upgrade head``, then ``downgrade -1`` and
``upgrade head`` again, so migration 020 is checked both ways. Sessions use exactly the
production settings. The Brevo call is replaced by a recorder (no network) except where a
test checks that an email failure still answers 200.

SKIPPED when no local PostgreSQL is reachable (same rules as the other *_pg tests).
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine, func, select, text, update
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.security import hash_password, verify_password
from app.main import app
from app.models.notification import Notification
from app.models.password_reset import PasswordResetToken
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.services import email_service, notifications
from app.services.notifications import _persist as real_persist
from app.services.password_reset_service import hash_reset_token

BACKEND_DIR = Path(__file__).resolve().parents[1]
ADMIN_URL = os.getenv("COINSCIOUS_TEST_PG_URL", "postgresql+asyncpg://postgres:postgres@localhost:5432/postgres")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
OLD = "Password123!"
NEW = "Monsoon-Chai-4-Two!"
GENERIC = "If an account exists for this email, we've sent a reset link."
INVALID = "This reset link is invalid or has expired."


def _run_alembic(env: dict[str, str], secret_url: str, *args: str) -> str:
    proc = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND_DIR, env=env,
                          capture_output=True, text=True, timeout=300)
    output = (proc.stdout + proc.stderr).replace(secret_url, "<database url>")
    assert proc.returncode == 0, f"alembic {' '.join(args)} failed:\n{output[-3000:]}"
    return output


@pytest.fixture(scope="module")
def migrated_db() -> Iterator[URL]:
    admin_url = make_url(ADMIN_URL)
    if admin_url.host not in LOCAL_HOSTS:
        pytest.skip(f"COINSCIOUS_TEST_PG_URL must point at a local server, got host '{admin_url.host}'.")
    admin = create_engine(admin_url.set(drivername="postgresql+psycopg"), poolclass=NullPool,
                          isolation_level="AUTOCOMMIT", connect_args={"connect_timeout": 3})
    name = f"coinscious_us04_{uuid.uuid4().hex[:12]}"
    try:
        with admin.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}"'))
    except Exception as exc:  # noqa: BLE001 - any connection problem means "no Postgres here"
        admin.dispose()
        pytest.skip(f"No local PostgreSQL reachable ({type(exc).__name__}). Set COINSCIOUS_TEST_PG_URL to run.")
    target = admin_url.set(database=name)
    try:
        secret_url = target.render_as_string(hide_password=False)
        env = {**os.environ, "DATABASE_URL": secret_url, "DEBUG": "false",
               "PYTHONPATH": os.pathsep.join([str(BACKEND_DIR.parent), str(BACKEND_DIR)])}
        assert "020_reset_tokens" in _run_alembic(env, secret_url, "upgrade", "head")
        assert "020_reset_tokens -> 019" in _run_alembic(env, secret_url, "downgrade", "-1")
        assert "-> 020_reset_tokens" in _run_alembic(env, secret_url, "upgrade", "head")
        yield target
    finally:
        with admin.connect() as conn:
            conn.execute(text("SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                              "WHERE datname = :d AND pid <> pg_backend_pid()"), {"d": name})
            conn.execute(text(f'DROP DATABASE IF EXISTS "{name}"'))
        admin.dispose()


@pytest.fixture
async def world(migrated_db, monkeypatch) -> AsyncIterator[dict[str, Any]]:
    engine = create_async_engine(migrated_db, poolclass=NullPool)
    production_kw = {k: v for k, v in AsyncSessionLocal.kw.items() if k != "bind"}
    sessions = async_sessionmaker(engine, **production_kw)
    monkeypatch.setattr(notifications, "_persist", real_persist)
    monkeypatch.setattr(notifications, "AsyncSessionLocal", sessions)
    monkeypatch.setattr(settings, "FRONTEND_URL", "https://coinscious.example")
    monkeypatch.setattr(settings, "PASSWORD_RESET_TTL_MINUTES", 30)

    sent: list[dict[str, str]] = []

    async def fake_send(to: str, name: str, link: str) -> bool:
        sent.append({"to": to, "name": name, "link": link})
        return True

    monkeypatch.setattr(email_service, "send_password_reset_email", fake_send)

    async def override_get_db() -> AsyncIterator[Any]:
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield {"sessions": sessions, "client": client, "sent": sent}
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def _user(world: dict[str, Any], *, password: str | None = OLD, active: bool = True) -> User:
    user = User(id=uuid.uuid4(), email=f"meera-{uuid.uuid4().hex[:8]}@example.in", name="Meera Iyer",
                hashed_password=hash_password(password) if password else None, is_active=active)
    async with world["sessions"]() as s:
        s.add(user)
        await s.commit()
    return user


async def _forgot(world: dict[str, Any], email: str) -> httpx.Response:
    return await world["client"].post("/api/v1/auth/forgot-password", json={"email": email})


async def _reset(world: dict[str, Any], token: str, password: str = NEW) -> httpx.Response:
    return await world["client"].post("/api/v1/auth/reset-password", json={"token": token, "newPassword": password})


async def _login(world: dict[str, Any], email: str, password: str, device: str = "Phone") -> httpx.Response:
    return await world["client"].post("/api/v1/auth/login",
                                      json={"email": email, "password": password, "device_label": device})


def _token_from(link: str) -> str:
    return parse_qs(urlparse(link).query)["token"][0]


async def _rows(world: dict[str, Any], user: User) -> list[PasswordResetToken]:
    async with world["sessions"]() as s:
        result = await s.execute(select(PasswordResetToken).where(PasswordResetToken.user_id == user.id))
        return list(result.scalars().all())


async def _request_link(world: dict[str, Any], user: User) -> str:
    res = await _forgot(world, user.email)
    assert res.status_code == 200, res.text
    return _token_from(world["sent"][-1]["link"])


# ---------------------------------------------------------------------------------------
# Forgot password
# ---------------------------------------------------------------------------------------


async def test_unknown_email_gets_the_generic_answer_and_no_email(world):
    res = await _forgot(world, "nobody-here@example.in")
    assert res.status_code == 200
    assert res.json() == {"message": GENERIC}
    assert world["sent"] == []
    async with world["sessions"]() as s:
        assert (await s.execute(select(func.count()).select_from(PasswordResetToken))).scalar_one() == 0


async def test_inactive_account_gets_the_generic_answer_and_no_email(world):
    user = await _user(world, active=False)
    res = await _forgot(world, user.email)
    assert res.status_code == 200 and res.json() == {"message": GENERIC}
    assert world["sent"] == []
    assert await _rows(world, user) == []


async def test_known_email_stores_one_hashed_token_and_emails_the_link(world):
    user = await _user(world)
    res = await _forgot(world, f"  {user.email.upper()} ")
    assert res.status_code == 200 and res.json() == {"message": GENERIC}

    (mail,) = world["sent"]
    assert mail["to"] == user.email and mail["name"] == "Meera Iyer"
    assert mail["link"].startswith("https://coinscious.example/reset-password?token=")
    raw = _token_from(mail["link"])
    (row,) = await _rows(world, user)
    assert row.token_hash == hash_reset_token(raw) and row.token_hash != raw
    assert row.used_at is None
    lifetime = row.expires_at - row.created_at
    assert timedelta(minutes=29) < lifetime <= timedelta(minutes=30)


async def test_a_new_request_invalidates_the_older_link(world):
    user = await _user(world)
    first = await _request_link(world, user)
    second = await _request_link(world, user)
    assert first != second
    (row,) = await _rows(world, user)
    assert row.token_hash == hash_reset_token(second)
    res = await _reset(world, first)
    assert res.status_code == 400 and res.json()["message"] == INVALID
    assert (await _reset(world, second)).status_code == 200


async def test_google_only_account_can_set_a_password(world):
    user = await _user(world, password=None)
    token = await _request_link(world, user)
    assert (await _reset(world, token)).status_code == 200
    assert (await _login(world, user.email, NEW)).status_code == 200


async def test_forgot_password_is_rate_limited_per_email(world, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_FORGOT_PASSWORD_EMAIL_MAX", 3)
    user = await _user(world)
    for _ in range(3):
        assert (await _forgot(world, user.email)).status_code == 200
    blocked = await _forgot(world, user.email)
    assert blocked.status_code == 429
    assert blocked.json()["code"] == "RATE_LIMIT_EXCEEDED"
    # The same limit applies to an address with no account, so a 429 reveals nothing.
    for _ in range(3):
        assert (await _forgot(world, "ghost@example.in")).status_code == 200
    assert (await _forgot(world, "ghost@example.in")).status_code == 429


async def test_forgot_password_is_rate_limited_per_client_address(world, monkeypatch):
    monkeypatch.setattr(settings, "TRUSTED_CLIENT_IP_HEADER", "X-Test-Client-IP")
    monkeypatch.setattr(settings, "RATE_LIMIT_FORGOT_PASSWORD_IP_MAX", 2)
    headers = {"X-Test-Client-IP": "203.0.113.7"}
    for i in range(2):
        res = await world["client"].post("/api/v1/auth/forgot-password", json={"email": f"a{i}@example.in"},
                                         headers=headers)
        assert res.status_code == 200
    res = await world["client"].post("/api/v1/auth/forgot-password", json={"email": "a9@example.in"},
                                     headers=headers)
    assert res.status_code == 429


async def test_email_failure_or_timeout_still_answers_200_and_logs_no_secrets(world, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    monkeypatch.undo()  # back to the real send_password_reset_email
    monkeypatch.setattr(notifications, "_persist", real_persist)
    monkeypatch.setattr(notifications, "AsyncSessionLocal", world["sessions"])
    monkeypatch.setattr(settings, "FRONTEND_URL", "https://coinscious.example")
    monkeypatch.setattr(settings, "BREVO_API_KEY", "test-brevo-key")
    monkeypatch.setattr(settings, "EMAIL_FROM", "no-reply@example.com")
    real_client = httpx.AsyncClient
    bodies: list[bytes] = []

    def timeout(request: httpx.Request) -> httpx.Response:
        bodies.append(request.content)
        raise httpx.ReadTimeout("timed out")

    def factory(*args, **kwargs):
        if "transport" not in kwargs:
            kwargs["transport"] = httpx.MockTransport(timeout)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(email_service.httpx, "AsyncClient", factory)
    async def override_get_db() -> AsyncIterator[Any]:
        async with world["sessions"]() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    user = await _user(world)

    res = await _forgot(world, user.email)

    assert res.status_code == 200 and res.json() == {"message": GENERIC}
    assert len(bodies) == 1  # the email really was attempted
    (row,) = await _rows(world, user)
    assert "timed out" in caplog.text
    assert user.email not in caplog.text
    assert row.token_hash not in caplog.text
    assert "token=" not in caplog.text


# ---------------------------------------------------------------------------------------
# Reset password
# ---------------------------------------------------------------------------------------


async def test_full_flow_resets_the_password_and_signs_every_device_out(world, caplog):
    caplog.set_level(logging.DEBUG)
    user = await _user(world)
    phone = (await _login(world, user.email, OLD, "Phone")).json()["tokens"]
    laptop = (await _login(world, user.email, OLD, "Laptop")).json()["tokens"]
    token = await _request_link(world, user)

    res = await _reset(world, token)
    assert res.status_code == 200, res.text

    assert (await _login(world, user.email, OLD)).status_code == 401
    assert (await _login(world, user.email, NEW, "After reset")).status_code == 200
    for device in (phone, laptop):
        me = await world["client"].get("/api/v1/auth/me", headers={"Authorization": f"Bearer {device['accessToken']}"})
        assert me.status_code == 401
        refreshed = await world["client"].post("/api/v1/auth/refresh", json={"refreshToken": device["refreshToken"]})
        assert refreshed.status_code == 401

    async with world["sessions"]() as s:
        row = (await s.execute(select(PasswordResetToken).where(PasswordResetToken.user_id == user.id))).scalar_one()
        assert row.used_at is not None
        stored = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert verify_password(NEW, stored.hashed_password) and stored.token_version == 1
        notices = (await s.execute(select(Notification).where(Notification.user_id == user.id))).scalars().all()
        assert [n.kind for n in notices] == ["password_changed"]
        old_sessions = (await s.execute(select(RefreshToken).where(
            RefreshToken.user_id == user.id, RefreshToken.device_label.in_(["Phone", "Laptop"])))).scalars().all()
        assert old_sessions and all(t.is_revoked for t in old_sessions)

    assert token not in caplog.text and NEW not in caplog.text and user.email not in caplog.text


async def test_a_used_link_cannot_be_used_again(world):
    user = await _user(world)
    token = await _request_link(world, user)
    assert (await _reset(world, token)).status_code == 200
    again = await _reset(world, token, "Another-Strong-Pass-77!")
    assert again.status_code == 400
    assert again.json() == {"code": "INVALID_RESET_TOKEN", "message": INVALID, "detail": None, "isRetryable": False}
    assert (await _login(world, user.email, NEW)).status_code == 200


async def test_an_expired_or_unknown_link_is_refused(world):
    user = await _user(world)
    token = await _request_link(world, user)
    async with world["sessions"]() as s:
        await s.execute(update(PasswordResetToken).where(PasswordResetToken.user_id == user.id)
                        .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
        await s.commit()
    expired = await _reset(world, token)
    assert expired.status_code == 400 and expired.json()["message"] == INVALID
    unknown = await _reset(world, "not-a-real-token")
    assert unknown.status_code == 400 and unknown.json()["message"] == INVALID
    assert (await _login(world, user.email, OLD)).status_code == 200


@pytest.mark.parametrize(
    ("password", "code"),
    [("short1!", "PASSWORD_TOO_SHORT"), ("password123", "WEAK_PASSWORD")],
)
async def test_weak_password_gets_the_change_password_error_and_keeps_the_link(world, password, code):
    user = await _user(world)
    token = await _request_link(world, user)
    res = await _reset(world, token, password)
    assert res.status_code == 422
    assert res.json()["code"] == code

    # Exactly the same answer as change-password gives for that password.
    tokens = (await _login(world, user.email, OLD)).json()["tokens"]
    change = await world["client"].post(
        "/api/v1/auth/change-password",
        json={"currentPassword": OLD, "newPassword": password, "confirmNewPassword": password},
        headers={"Authorization": f"Bearer {tokens['accessToken']}"},
    )
    assert change.status_code == 422
    assert change.json() == res.json()

    (row,) = await _rows(world, user)
    assert row.used_at is None
    assert (await _reset(world, token)).status_code == 200
