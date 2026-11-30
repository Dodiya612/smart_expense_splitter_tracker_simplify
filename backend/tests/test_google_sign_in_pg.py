"""POST /api/v1/auth/google on a real PostgreSQL database (T-75).

Real RS256 ID tokens are signed with a local key and Google's JWKS download is replaced
(tests/google_token_fakes.py), so the whole verification path runs without network.
SKIPPED without a local PostgreSQL (same COINSCIOUS_TEST_PG_URL rules as the other
*_pg tests: localhost only, never Supabase).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.config import settings
from app.core.database import get_db
from app.core.security import hash_password
from app.main import app
from app.models.refresh_token import RefreshToken
from app.models.user import User
from tests import google_token_fakes as g
from tests.test_transaction_integrity_pg import pg  # noqa: F401 - throwaway database fixture

PASSWORD = "Saffron-Monsoon-Lantern-42"
GOOGLE = "/api/v1/auth/google"


@pytest.fixture
async def api(pg, monkeypatch) -> AsyncIterator[AsyncClient]:  # noqa: F811
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", g.CLIENT_ID)
    g.install(monkeypatch)
    sessions = pg["sessions"]

    async def override_get_db() -> AsyncIterator[Any]:
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        client.sessions = sessions  # type: ignore[attr-defined]
        yield client
    app.dependency_overrides.clear()


async def users_with_email(api: AsyncClient, email: str) -> list[User]:
    async with api.sessions() as s:  # type: ignore[attr-defined]
        rows = await s.execute(select(User).where(func.lower(User.email) == email.lower()))
        return list(rows.scalars().all())


async def add_password_user(api: AsyncClient, email: str, active: bool = True) -> User:
    user = User(id=uuid.uuid4(), email=email, name="Existing User", hashed_password=hash_password(PASSWORD),
                is_active=active)
    async with api.sessions() as s:  # type: ignore[attr-defined]
        s.add(user)
        await s.commit()
    return user


async def test_new_google_user_is_created_without_a_password_and_gets_tokens(api):
    resp = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-new", email="neha@example.com", name="Neha")})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["user"]["email"] == "neha@example.com"
    assert body["user"]["name"] == "Neha"
    assert set(body["tokens"]) >= {"accessToken", "refreshToken", "tokenType", "expiresIn"}

    (user,) = await users_with_email(api, "neha@example.com")
    assert user.google_sub == "sub-new"
    assert user.hashed_password is None

    # The tokens are the normal ones: /auth/me and /auth/refresh accept them.
    me = await api.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {body['tokens']['accessToken']}"})
    assert me.status_code == 200 and me.json()["email"] == "neha@example.com"
    refreshed = await api.post("/api/v1/auth/refresh", json={"refresh_token": body["tokens"]["refreshToken"]})
    assert refreshed.status_code == 200

    # Signing in again with the same Google account reuses the user and adds a session.
    again = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-new", email="neha@example.com")})
    assert again.status_code == 200
    assert again.json()["user"]["id"] == body["user"]["id"]
    assert len(await users_with_email(api, "neha@example.com")) == 1
    async with api.sessions() as s:  # type: ignore[attr-defined]
        sessions = (await s.execute(select(func.count()).select_from(RefreshToken).where(
            RefreshToken.user_id == user.id))).scalar_one()
    assert sessions >= 2


async def test_existing_email_account_is_linked_case_insensitively(api):
    signup = await api.post("/api/v1/auth/signup", json={"name": "Asha Rao", "email": "asha.rao@example.com", "password": PASSWORD})
    assert signup.status_code == 201, signup.text
    token = g.make_token(sub="sub-asha", email="Asha.Rao@Example.COM")  # Google's casing differs
    resp = await api.post(GOOGLE, json={"idToken": token})
    assert resp.status_code == 200, resp.text
    assert resp.json()["user"]["id"] == signup.json()["user"]["id"]
    (user,) = await users_with_email(api, "asha.rao@example.com")
    assert user.google_sub == "sub-asha"
    assert user.hashed_password is not None  # the password still works too
    login = await api.post("/api/v1/auth/login", json={"email": "asha.rao@example.com", "password": PASSWORD})
    assert login.status_code == 200


async def test_a_stored_mixed_case_email_is_still_found(api):
    existing = await add_password_user(api, "Old.Style@Example.com")
    resp = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-old", email="old.style@example.com")})
    assert resp.status_code == 200, resp.text
    assert resp.json()["user"]["id"] == str(existing.id)
    assert len(await users_with_email(api, "old.style@example.com")) == 1


async def test_email_linked_to_another_google_account_is_refused(api):
    await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-one", email="ravi@example.com")})
    other = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-two", email="ravi@example.com")})
    assert other.status_code == 401
    (user,) = await users_with_email(api, "ravi@example.com")
    assert user.google_sub == "sub-one"  # never relinked


@pytest.mark.parametrize(
    "token_kwargs",
    [{"aud": "another-app.apps.googleusercontent.com"}, {"expires_in": -120}, {"email_verified": False}],
    ids=["wrong-audience", "expired", "email-not-verified"],
)
async def test_invalid_tokens_get_401_and_create_nothing(api, token_kwargs):
    resp = await api.post(GOOGLE, json={"idToken": g.make_token(email="ghost@example.com", **token_kwargs)})
    assert resp.status_code == 401
    assert resp.json()["code"] == "INVALID_GOOGLE_TOKEN"
    assert await users_with_email(api, "ghost@example.com") == []


async def test_nonce_from_the_app_is_checked(api):
    nonce = "app-nonce-6f1c2b9e8d7a"
    ok = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-n", email="nonce@example.com", nonce=nonce),
                                      "nonce": nonce})
    assert ok.status_code == 200, ok.text
    replayed = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-n", email="nonce@example.com",
                                                                     nonce="some-other-sign-in-nonce"), "nonce": nonce})
    assert replayed.status_code == 401
    assert replayed.json()["code"] == "INVALID_GOOGLE_TOKEN"
    too_short = await api.post(GOOGLE, json={"idToken": g.make_token(), "nonce": "short"})
    assert too_short.status_code == 422


async def test_google_keys_unreachable_gives_503(api, monkeypatch):
    g.install(monkeypatch, offline=True)
    resp = await api.post(GOOGLE, json={"idToken": g.make_token()})
    assert resp.status_code == 503
    assert resp.json()["code"] == "GOOGLE_UNAVAILABLE"


async def test_inactive_user_gets_the_same_error_as_password_login(api):
    await add_password_user(api, "sleepy@example.com", active=False)
    password_login = await api.post("/api/v1/auth/login", json={"email": "sleepy@example.com", "password": PASSWORD})
    google = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-sleepy", email="sleepy@example.com")})
    assert google.status_code == password_login.status_code == 401
    assert google.json()["code"] == password_login.json()["code"] == "ACCOUNT_INACTIVE"
    assert google.json()["message"] == password_login.json()["message"]
    (user,) = await users_with_email(api, "sleepy@example.com")
    assert user.google_sub is None  # nothing was linked


async def test_password_login_on_a_google_only_account_fails_generically(api):
    await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-only", email="only.google@example.com")})
    google_only = await api.post("/api/v1/auth/login", json={"email": "only.google@example.com", "password": "anything-at-all"})
    unknown = await api.post("/api/v1/auth/login", json={"email": "nobody@example.com", "password": "anything-at-all"})
    assert google_only.status_code == unknown.status_code == 401
    assert google_only.json()["code"] == unknown.json()["code"] == "INVALID_CREDENTIALS"
    assert google_only.json()["message"] == unknown.json()["message"] == "Invalid email or password."


async def test_change_password_on_a_google_only_account_gives_400(api):
    signed_in = await api.post(GOOGLE, json={"idToken": g.make_token(sub="sub-cp", email="cp@example.com")})
    token = signed_in.json()["tokens"]["accessToken"]
    resp = await api.post(
        "/api/v1/auth/change-password",
        json={"current_password": "x", "new_password": "Brand-New-Strong-Pass-77", "confirm_new_password": "Brand-New-Strong-Pass-77"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "GOOGLE_ACCOUNT"
    assert resp.json()["message"] == "This account uses Google sign-in."
    (user,) = await users_with_email(api, "cp@example.com")
    assert user.hashed_password is None


async def test_the_login_rate_limiter_applies(api, monkeypatch):
    # Per-address ceiling (needs a verified client address, as for /auth/login).
    monkeypatch.setattr(settings, "TRUSTED_CLIENT_IP_HEADER", "X-Test-Client-IP")
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_IP_MAX", 2)
    headers = {"X-Test-Client-IP": "198.51.100.7"}
    bad = g.make_token(aud="wrong-app")
    assert (await api.post(GOOGLE, json={"idToken": bad}, headers=headers)).status_code == 401
    assert (await api.post(GOOGLE, json={"idToken": bad}, headers=headers)).status_code == 401
    blocked = await api.post(GOOGLE, json={"idToken": g.make_token()}, headers=headers)
    assert blocked.status_code == 429
    assert blocked.json()["code"] == "RATE_LIMIT_EXCEEDED"


async def test_the_account_ceiling_applies_without_a_trusted_address(api, monkeypatch):
    monkeypatch.setattr(settings, "TRUSTED_CLIENT_IP_HEADER", None)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_ACCOUNT_MAX", 2)
    await add_password_user(api, "locked@example.com", active=False)
    token = g.make_token(sub="sub-locked", email="locked@example.com")
    assert (await api.post(GOOGLE, json={"idToken": token})).status_code == 401
    assert (await api.post(GOOGLE, json={"idToken": token})).status_code == 401
    assert (await api.post(GOOGLE, json={"idToken": token})).status_code == 429


async def test_no_token_or_email_in_logs(api, caplog):
    import logging

    caplog.set_level(logging.DEBUG)
    token = g.make_token(sub="sub-logs", email="private.person@example.com")
    assert (await api.post(GOOGLE, json={"idToken": token})).status_code == 200
    log = "\n".join(r.getMessage() for r in caplog.records)
    assert token not in log
    assert token.split(".")[1] not in log  # not even the payload part
    assert "private.person@example.com" not in log
