"""Log redaction (T-63 / F-01, US-33 / NFR-08).

No log line may contain a password, a password hash, an access or refresh token (or its
hash), an API key, or the bytes or text of a bill. Before F-01 the SQL echo
(``echo=settings.DEBUG``) logged every bound parameter: argon2 hashes, refresh-token
hashes and the start of the stored bill image.

The login and bill-scan flow runs against a throwaway LOCAL PostgreSQL database (skipped
without one, like the other *_pg tests) on an engine built with the app's own
``hide_parameters`` setting and with SQL echo forced ON, the worst case. Every log record
of every logger is captured at DEBUG level.
"""

from __future__ import annotations

import hashlib
import io
import logging
import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from PIL import Image
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.ai import receipt as receipt_module
from app.core import database
from app.core.config import Settings, settings
from app.core.database import Base, get_db
from app.main import app
from app.models.receipt import Receipt
from app.models.user import User
from app.services import receipt_storage
from tests.test_transaction_integrity_pg import ADMIN_URL, _admin_engine_or_skip

PASSWORD = "Rd-Secret-Pass!" + uuid.uuid4().hex[:8]
BILL_MARKER = "BILLTEXT-" + uuid.uuid4().hex[:8].upper()
BILL_TEXT = f"{BILL_MARKER} HALDIRAM'S EXPRESS\nDate: 15/09/2026\nChole Bhature 2 x 160.00 320.00\nTOTAL: 546.00\n"


def test_sql_echo_is_off_by_default_and_parameters_are_always_hidden():
    assert Settings.model_fields["SQL_ECHO"].default is False
    assert database.engine.echo == (settings.DEBUG and settings.SQL_ECHO)
    assert database.engine.echo is False  # DEBUG alone no longer turns the echo on
    assert database.engine.sync_engine.hide_parameters is True


@pytest.fixture
async def echo_db() -> AsyncIterator[dict[str, Any]]:
    admin = await _admin_engine_or_skip()
    db_name = f"coinscious_t63_{uuid.uuid4().hex[:12]}"
    async with admin.connect() as conn:
        await conn.execute(text(f'CREATE DATABASE "{db_name}"'))
    url = make_url(ADMIN_URL).set(database=db_name)
    engine = None
    try:
        # SQL echo forced ON; parameters hidden exactly as the app engine hides them.
        engine = create_async_engine(url, poolclass=NullPool, echo=True,
                                     hide_parameters=database.engine.sync_engine.hide_parameters)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        async def override_get_db() -> AsyncIterator[Any]:
            async with sessions() as session:
                yield session

        app.dependency_overrides[get_db] = override_get_db
        yield {"engine": engine, "sessions": sessions}
    finally:
        app.dependency_overrides.clear()
        if engine is not None:
            await engine.dispose()
        async with admin.connect() as conn:
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE)'))
        await admin.dispose()


def _png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 64), (250, 250, 250)).save(buffer, format="PNG")
    return buffer.getvalue()


def _byte_forms(data: bytes) -> list[str]:
    """How the first bytes of a blob would look in a log line (repr, escaped, hex)."""
    head = data[:12]
    return [repr(head)[2:-1], head.hex(), "".join(f"\\x{b:02x}" for b in head)]


async def test_login_and_bill_scan_never_log_secrets_or_bill_contents(echo_db, monkeypatch, caplog):
    async def stub_ocr(*_args: Any, **_kwargs: Any) -> str:
        return BILL_TEXT

    monkeypatch.setattr(settings, "OCR_SPACE_ENABLED", False)  # never call the outside OCR service
    monkeypatch.setattr(receipt_module, "extract_text_tesseract", stub_ocr)
    # Store the bill in the database (BYTEA), the path whose bytes the old SQL echo logged;
    # another test module may leave an in-memory store set globally.
    monkeypatch.setattr(settings, "RECEIPT_STORAGE", "db")
    monkeypatch.setattr(receipt_storage, "_TEST_STORAGE", None)
    caplog.set_level(logging.DEBUG)  # every logger, including sqlalchemy.engine
    email = f"redaction-{uuid.uuid4().hex[:6]}@example.com"
    image = _png()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        signup = await client.post("/api/v1/auth/signup", json={"name": "Red Action", "email": email,
                                                               "password": PASSWORD})
        assert signup.status_code == 201, signup.text
        wrong = await client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD + "x"})
        assert wrong.status_code == 401
        login = await client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD})
        assert login.status_code == 200, login.text
        tokens = login.json()["tokens"]
        refreshed = await client.post("/api/v1/auth/refresh", json={"refresh_token": tokens["refreshToken"]})
        assert refreshed.status_code == 200, refreshed.text
        access = refreshed.json()["accessToken"]
        scan = await client.post(
            "/api/v1/receipts/scan",
            files={"file": ("bill.png", image, "image/png")},
            headers={"Authorization": f"Bearer {access}"},
        )
        assert scan.status_code == 201, scan.text
        assert scan.json()["data"]["amountPaise"] == 54600  # the bill text really was parsed

    async with echo_db["sessions"]() as session:
        password_hash = (await session.execute(select(User.hashed_password).where(User.email == email))).scalar_one()
        stored_image = (await session.execute(select(Receipt.image_data))).scalars().one()

    log = "\n".join(record.getMessage() for record in caplog.records)
    assert "INSERT INTO users" in log  # the echo really ran, so the checks below mean something

    secrets = {
        "password": PASSWORD,
        "password hash": password_hash,
        "argon2 prefix": "$argon2",
        "access token (login)": tokens["accessToken"],
        "access token (refresh)": access,
        "refresh token (login)": tokens["refreshToken"],
        "refresh token (refresh)": refreshed.json()["refreshToken"],
        "refresh token hash": hashlib.sha256(tokens["refreshToken"].encode()).hexdigest(),
        "bill text": BILL_MARKER,
        "bill line": "Chole Bhature",
    }
    for name, value in secrets.items():
        assert value not in log, f"{name} appeared in the logs"
    for form in _byte_forms(stored_image) + _byte_forms(image):
        assert form not in log, "bill image bytes appeared in the logs"
    assert "Bearer " not in log
    assert "gsk_" not in log  # no Groq key in any log line
    assert "helloworld" not in log  # no OCR.space key in any log line
    assert "SQL parameters hidden due to hide_parameters=True" in log


async def test_database_errors_do_not_carry_parameters(echo_db, caplog):
    """The catch-all error handler logs str(exc); a DB error must not contain the values."""
    caplog.set_level(logging.DEBUG)
    secret = "argon2-like-" + uuid.uuid4().hex
    with pytest.raises(DBAPIError) as raised:
        async with echo_db["engine"].connect() as conn:
            # Inserts a value into a missing table, so the driver error carries the statement.
            await conn.execute(text("INSERT INTO no_such_table (v) VALUES (:v)"), {"v": secret})
    assert secret not in str(raised.value)
    assert secret not in "\n".join(record.getMessage() for record in caplog.records)
