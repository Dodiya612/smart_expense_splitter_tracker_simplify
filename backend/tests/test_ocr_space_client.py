"""OCR.space client (US-16): every way the cloud reader can fail, and what the scan does next.

Nothing here reaches the internet. httpx is answered by MockTransport and the
standard-library path by a stand-in for urlopen.
"""

from __future__ import annotations

import io
import json
from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest

from app.ai import ocr_space
from app.ai.ocr_space import OCR_SPACE_URL, extract_text_ocr_space
from app.ai.receipt import extract_receipt_data
from app.core.config import settings

IMAGE = b"\xff\xd8\xff-not-a-real-photo"
BILL_TEXT = "CHAI POINT\nDate: 29/09/2026\nTOTAL: 267.75"


def ok_body(text: Any = BILL_TEXT) -> dict[str, Any]:
    return {"ParsedResults": [{"ParsedText": text}], "IsErroredOnProcessing": False}


async def read_with(handler: Callable[[httpx.Request], httpx.Response], **kwargs: Any) -> str | None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        return await extract_text_ocr_space(IMAGE, client=http, **{"api_key": "test-key", **kwargs})


# ---------------------------------------------------------------------------
# What is sent
# ---------------------------------------------------------------------------


async def test_the_photo_and_the_key_are_posted_to_ocr_space() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=ok_body(f"  {BILL_TEXT}\r\n"))

    assert await read_with(handler) == BILL_TEXT  # surrounding blank space is trimmed

    assert len(seen) == 1
    assert (seen[0].method, str(seen[0].url)) == ("POST", OCR_SPACE_URL)
    body = seen[0].content
    assert IMAGE in body
    assert b'name="apikey"\r\n\r\ntest-key\r\n' in body


async def test_the_key_comes_from_settings_when_none_is_passed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OCR_SPACE_API_KEY", "key-from-settings")
    bodies: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(request.content)
        return httpx.Response(200, json=ok_body())

    assert await read_with(handler, api_key=None) == BILL_TEXT
    assert b"key-from-settings" in bodies[0]


# ---------------------------------------------------------------------------
# Failures: always None, never an exception
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("status", [400, 401, 403, 413, 429, 500, 503])
async def test_http_errors_give_no_text_and_are_not_retried(status: int) -> None:
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        # A body that would parse: the status alone must be enough to reject it.
        return httpx.Response(status, json=ok_body())

    assert await read_with(handler) is None
    assert calls == 1


async def test_a_missing_key_refused_by_the_service_gives_no_text(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "OCR_SPACE_API_KEY", None)
    assert await read_with(lambda _r: httpx.Response(403, text="The API key is invalid"), api_key=None) is None


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectTimeout("no connection in time"),
        httpx.ReadTimeout("no answer in time"),
        httpx.ConnectError("connection refused"),
    ],
)
async def test_timeouts_and_network_errors_give_no_text(error: Exception) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        raise error

    assert await read_with(handler, timeout_seconds=0.1) is None


@pytest.mark.parametrize("body", [b"", b"<html>Bad gateway</html>", b'{"ParsedResults": [', b'["a", "list"]', b"null"])
async def test_a_reply_that_is_not_the_expected_json_gives_no_text(body: bytes) -> None:
    assert await read_with(lambda _r: httpx.Response(200, content=body)) is None


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"ParsedResults": []},
        {"ParsedResults": None},
        {"ParsedResults": [{}]},
        ok_body(""),
        ok_body(None),
    ],
)
async def test_a_reply_without_text_gives_no_text(body: dict[str, Any]) -> None:
    assert await read_with(lambda _r: httpx.Response(200, json=body)) is None


async def test_a_file_over_the_service_limit_gives_no_text(caplog: pytest.LogCaptureFixture) -> None:
    # OCR.space reports this with status 200 and an error flag. Any text beside the flag is ignored.
    body = {
        **ok_body(),
        "IsErroredOnProcessing": True,
        "ErrorMessage": ["File size exceeds the maximum permissible limit"],
    }
    assert await read_with(lambda _r: httpx.Response(200, json=body)) is None
    assert "File size exceeds" in caplog.text


# ---------------------------------------------------------------------------
# The client the function opens for itself
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("status", [200, 500])
async def test_its_own_client_uses_the_configured_timeout_and_is_closed(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    monkeypatch.setattr(settings, "OCR_SPACE_TIMEOUT_SECONDS", 3.5)
    opened: list[httpx.AsyncClient] = []
    real_client = httpx.AsyncClient

    def open_client(**kwargs: Any) -> httpx.AsyncClient:
        http = real_client(transport=httpx.MockTransport(lambda _r: httpx.Response(status, json=ok_body())), **kwargs)
        opened.append(http)
        return http

    monkeypatch.setattr(ocr_space.httpx, "AsyncClient", open_client)
    text = await extract_text_ocr_space(IMAGE, api_key="test-key")

    assert text == (BILL_TEXT if status == 200 else None)
    assert len(opened) == 1
    assert opened[0].timeout == httpx.Timeout(3.5)
    assert opened[0].is_closed


async def test_a_client_that_was_passed_in_is_left_open() -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(500))) as http:
        assert await extract_text_ocr_space(IMAGE, api_key="test-key", client=http) is None
        assert not http.is_closed


# ---------------------------------------------------------------------------
# Standard-library path, used when httpx is not installed
# ---------------------------------------------------------------------------


@pytest.fixture
def urlopen(monkeypatch: pytest.MonkeyPatch) -> Callable[[Any], list[tuple[Any, float]]]:
    """Switch httpx off and answer urlopen with the given bytes or exception."""

    def install(answer: Any) -> list[tuple[Any, float]]:
        calls: list[tuple[Any, float]] = []

        def fake_urlopen(request: Any, timeout: float) -> io.BytesIO:
            calls.append((request, timeout))
            if isinstance(answer, Exception):
                raise answer
            return io.BytesIO(answer)

        monkeypatch.setattr(ocr_space, "httpx", None)
        monkeypatch.setattr("urllib.request.urlopen", fake_urlopen)
        return calls

    return install


async def test_without_httpx_the_same_request_is_sent_by_urllib(urlopen: Any) -> None:
    calls = urlopen(json.dumps(ok_body(f"{BILL_TEXT}\r\n")).encode())

    assert await extract_text_ocr_space(IMAGE, api_key="test-key", timeout_seconds=2.0) == BILL_TEXT

    request, timeout = calls[0]
    assert (len(calls), request.full_url, timeout) == (1, OCR_SPACE_URL, 2.0)
    assert IMAGE in request.data
    assert b'name="apikey"\r\n\r\ntest-key\r\n' in request.data
    boundary = request.get_header("Content-type").split("boundary=")[1]
    assert request.data.endswith(f"--{boundary}--\r\n".encode())


@pytest.mark.parametrize(
    "answer",
    [
        TimeoutError("timed out"),
        OSError("network unreachable"),
        b"<html>Bad gateway</html>",
        json.dumps({"ParsedResults": []}).encode(),
        json.dumps(ok_body("")).encode(),
    ],
)
async def test_without_httpx_failures_still_give_no_text(urlopen: Any, answer: Any) -> None:
    calls = urlopen(answer)
    assert await extract_text_ocr_space(IMAGE, api_key="test-key") is None
    assert len(calls) == 1


# ---------------------------------------------------------------------------
# What the scan does when the cloud reader fails
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("status", [413, 500])
async def test_a_failed_cloud_read_moves_on_to_the_local_reader(monkeypatch: pytest.MonkeyPatch, status: int) -> None:
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        ocr_space.httpx,
        "AsyncClient",
        lambda **kw: real_client(transport=httpx.MockTransport(lambda _r: httpx.Response(status)), **kw),
    )
    local_reader = AsyncMock(return_value=BILL_TEXT)
    monkeypatch.setattr("app.ai.receipt.extract_text_tesseract", local_reader)

    data = await extract_receipt_data(IMAGE, ocr_space_enabled=True, tesseract_enabled=True)

    local_reader.assert_awaited_once()
    assert (data.ocr_engine_used, data.amount_minor, data.is_draft) == ("tesseract", 26775, True)
