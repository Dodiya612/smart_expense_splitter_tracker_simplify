"""Password reset email through Brevo (US-04). No network: httpx gets a mock transport."""

from __future__ import annotations

import json
import logging

import httpx
import pytest

from app.core.config import settings
from app.services import email_service
from app.services.password_reset_service import hash_reset_token, reset_link

TO = "meera@example.in"
LINK = "https://app.example/reset-password?token=SECRET-TOKEN-abc123"


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setattr(settings, "BREVO_API_KEY", "test-brevo-key")
    monkeypatch.setattr(settings, "EMAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(settings, "EMAIL_FROM_NAME", "Coinscious")
    monkeypatch.setattr(settings, "PASSWORD_RESET_TTL_MINUTES", 30)


def _mock_transport(monkeypatch, handler) -> list[httpx.Request]:
    seen: list[httpx.Request] = []
    real_client = httpx.AsyncClient

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(recording)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(email_service.httpx, "AsyncClient", factory)
    return seen


def _no_secret_in_logs(caplog) -> None:
    text = caplog.text
    assert TO not in text
    assert "SECRET-TOKEN" not in text
    assert LINK not in text


async def test_sends_the_documented_brevo_request(configured, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    seen = _mock_transport(monkeypatch, lambda r: httpx.Response(201, json={"messageId": "<1@relay>"}))

    assert await email_service.send_password_reset_email(TO, "Meera", LINK) is True

    (request,) = seen
    assert request.method == "POST"
    assert str(request.url) == "https://api.brevo.com/v3/smtp/email"
    assert request.headers["api-key"] == "test-brevo-key"
    assert request.headers["content-type"] == "application/json"
    body = json.loads(request.content)
    assert body["sender"] == {"name": "Coinscious", "email": "no-reply@example.com"}
    assert body["to"] == [{"email": TO, "name": "Meera"}]
    assert body["subject"] == "Reset your Coinscious password"
    for part in (body["textContent"], body["htmlContent"]):
        assert "SECRET-TOKEN-abc123" in part
        assert "30 minutes" in part
        assert "ignore this email" in part
    _no_secret_in_logs(caplog)


@pytest.mark.parametrize("missing", ["BREVO_API_KEY", "EMAIL_FROM"])
async def test_missing_configuration_sends_nothing(configured, monkeypatch, caplog, missing):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(settings, missing, "")
    seen = _mock_transport(monkeypatch, lambda r: httpx.Response(201))

    assert await email_service.send_password_reset_email(TO, "Meera", LINK) is False
    assert seen == []
    assert "not configured" in caplog.text
    _no_secret_in_logs(caplog)


def _raise(exc: Exception):
    def handler(request: httpx.Request) -> httpx.Response:
        raise exc

    return handler


@pytest.mark.parametrize(
    "handler",
    [
        _raise(httpx.ReadTimeout("timed out")),
        _raise(httpx.ConnectError("unreachable")),
        lambda r: httpx.Response(401, json={"code": "unauthorized", "message": "Key not found"}),
        lambda r: httpx.Response(400, json={"code": "invalid_parameter", "message": "bad"}),
        lambda r: httpx.Response(500),
    ],
    ids=["timeout", "connect-error", "401", "400", "500"],
)
async def test_errors_and_timeouts_are_caught_and_logged_without_secrets(configured, monkeypatch, caplog, handler):
    caplog.set_level(logging.DEBUG)
    _mock_transport(monkeypatch, handler)

    assert await email_service.send_password_reset_email(TO, "Meera", LINK) is False
    assert "Password reset email not sent" in caplog.text
    _no_secret_in_logs(caplog)


def test_the_timeout_is_ten_seconds():
    assert email_service.TIMEOUT_SECONDS == 10.0


def test_reset_link_and_hash(monkeypatch):
    monkeypatch.setattr(settings, "FRONTEND_URL", "https://coinscious.example/")
    assert reset_link("abc-_123") == "https://coinscious.example/reset-password?token=abc-_123"
    monkeypatch.setattr(settings, "FRONTEND_URL", "")
    assert reset_link("abc") is None
    digest = hash_reset_token("abc")
    assert len(digest) == 64 and digest != "abc"
    assert digest == hash_reset_token("abc")
