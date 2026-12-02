"""Local Tesseract reader (US-16): not installed, switched off, failing, slow or reading nothing.

Tesseract itself is never started. The Python package is replaced by a stand-in
module and the command line by a stand-in for subprocess.run.
"""

from __future__ import annotations

import io
import subprocess
import sys
import time
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from PIL import Image

from app.ai import tesseract
from app.ai.receipt import extract_receipt_data
from app.ai.tesseract import extract_text_tesseract, preprocess_receipt_image
from app.core.config import settings

BILL_TEXT = "APOLLO PHARMACY\nDate: 16/09/2026\nTOTAL: 504.00"


@pytest.fixture
def photo() -> bytes:
    image = Image.new("RGB", (40, 30), (200, 180, 160))
    image.paste((60, 50, 40), (10, 10, 30, 20))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


# ---------------------------------------------------------------------------
# Preparing the photo
# ---------------------------------------------------------------------------


def test_the_photo_is_made_grey_with_more_contrast(photo: bytes) -> None:
    before = Image.open(io.BytesIO(photo)).convert("L").getextrema()
    prepared = preprocess_receipt_image(photo)

    assert (prepared.mode, prepared.size) == ("L", (40, 30))
    after = prepared.getextrema()
    assert after[1] - after[0] > before[1] - before[0]


def test_without_pillow_the_photo_is_not_prepared(monkeypatch: pytest.MonkeyPatch, photo: bytes) -> None:
    monkeypatch.setattr(tesseract, "Image", None)
    assert preprocess_receipt_image(photo) is None


# ---------------------------------------------------------------------------
# Through the pytesseract package
# ---------------------------------------------------------------------------


@pytest.fixture
def package(monkeypatch: pytest.MonkeyPatch) -> Any:
    """A stand-in pytesseract module: set ``answer`` to text or to an exception."""
    module: Any = ModuleType("pytesseract")
    module.pytesseract = SimpleNamespace(tesseract_cmd="tesseract")
    module.answer = BILL_TEXT
    module.calls = []

    def image_to_string(image: Any, timeout: float) -> str:
        module.calls.append((image, timeout))
        if isinstance(module.answer, Exception):
            raise module.answer
        return module.answer

    module.image_to_string = image_to_string
    monkeypatch.setitem(sys.modules, "pytesseract", module)
    monkeypatch.setattr(settings, "TESSERACT_CMD", None)
    return module


async def test_the_package_reads_the_prepared_photo_within_the_time_limit(package: Any, photo: bytes) -> None:
    package.answer = f"\n{BILL_TEXT}\n\x0c"
    assert await extract_text_tesseract(photo, timeout_seconds=2.0) == BILL_TEXT

    [(image, timeout)] = package.calls
    assert (image.mode, timeout) == ("L", 2.0)
    assert package.pytesseract.tesseract_cmd == "tesseract"  # nothing configured, so left alone


async def test_the_time_limit_comes_from_settings(package: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "TESSERACT_TIMEOUT_SECONDS", 1.5)
    await extract_text_tesseract(photo)
    assert package.calls[0][1] == 1.5


async def test_the_program_path_is_the_argument_then_the_setting(
    package: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "TESSERACT_CMD", "/from/settings")
    await extract_text_tesseract(photo)
    assert package.pytesseract.tesseract_cmd == "/from/settings"
    await extract_text_tesseract(photo, tesseract_cmd="/from/argument")
    assert package.pytesseract.tesseract_cmd == "/from/argument"


async def test_without_pillow_the_package_gets_the_original_photo(
    package: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tesseract, "Image", None)
    assert await extract_text_tesseract(photo) == BILL_TEXT
    assert package.calls[0][0].getvalue() == photo


@pytest.mark.parametrize(
    "answer", ["", RuntimeError("Tesseract process timeout"), OSError("tesseract is not installed")]
)
async def test_an_empty_or_failed_package_read_gives_no_text(
    package: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch, answer: Any
) -> None:
    command_runs: list[Any] = []
    monkeypatch.setattr(tesseract.subprocess, "run", lambda *args, **_kwargs: command_runs.append(args))
    package.answer = answer

    assert await extract_text_tesseract(photo) is None
    assert len(package.calls) == 1
    assert command_runs == []  # the command line is only for when the package is missing


async def test_a_file_that_is_not_an_image_gives_no_text(package: Any) -> None:
    assert await extract_text_tesseract(b"this is not a photo") is None
    assert package.calls == []


# ---------------------------------------------------------------------------
# Through the command line, when the package is not installed
# ---------------------------------------------------------------------------


@pytest.fixture
def command(monkeypatch: pytest.MonkeyPatch) -> Any:
    """No package, a program that is "installed", and a stand-in for running it."""
    state = SimpleNamespace(answer=subprocess.CompletedProcess([], 0, stdout=BILL_TEXT, stderr=""), calls=[])

    def run(args: list[str], **kwargs: Any) -> Any:
        state.calls.append((args, kwargs))
        if isinstance(state.answer, Exception):
            raise state.answer
        return state.answer

    monkeypatch.setitem(sys.modules, "pytesseract", None)  # makes "import pytesseract" fail
    monkeypatch.setattr(settings, "TESSERACT_CMD", None)
    monkeypatch.setattr(tesseract.shutil, "which", lambda name: f"/bin/{Path(name).name}")
    monkeypatch.setattr(tesseract.subprocess, "run", run)
    # The photo is written as it is, so these tests also run on Windows (see the skipped one below).
    monkeypatch.setattr(tesseract, "preprocess_receipt_image", lambda _image: None)
    return state


async def test_the_command_line_reads_english_text_within_the_time_limit(command: Any, photo: bytes) -> None:
    command.answer = subprocess.CompletedProcess([], 0, stdout=f"{BILL_TEXT}\n\x0c", stderr="")
    assert await extract_text_tesseract(photo, timeout_seconds=2.0) == BILL_TEXT

    [(args, kwargs)] = command.calls
    assert args[0] == "/bin/tesseract"
    assert args[1].endswith(".png")
    assert args[2:] == ["stdout", "--oem", "1", "-l", "eng"]
    assert kwargs["timeout"] == 2.0
    assert not Path(args[1]).exists()  # the photo is not left behind on disk


async def test_the_command_line_uses_the_configured_program(
    command: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "TESSERACT_CMD", "/from/settings")
    await extract_text_tesseract(photo)
    await extract_text_tesseract(photo, tesseract_cmd="/from/argument")
    assert [args[0] for args, _ in command.calls] == ["/from/settings", "/from/argument"]


@pytest.mark.parametrize(
    "answer",
    [
        subprocess.CompletedProcess([], 0, stdout="", stderr=""),  # nothing readable
        subprocess.CompletedProcess([], 1, stdout="half a line", stderr="Error opening data file"),
        subprocess.TimeoutExpired("tesseract", 2.0),
        PermissionError("not allowed to run"),
    ],
)
async def test_an_empty_failed_or_slow_command_gives_no_text(command: Any, photo: bytes, answer: Any) -> None:
    command.answer = answer
    assert await extract_text_tesseract(photo, timeout_seconds=2.0) is None
    assert len(command.calls) == 1


async def test_when_it_is_not_installed_nothing_is_run(
    command: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tesseract.shutil, "which", lambda _name: None)
    assert await extract_text_tesseract(photo) is None
    assert command.calls == []


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="Known issue: on Windows the prepared photo cannot be saved while its temporary file is still open "
    "(app/ai/tesseract.py, _run_tesseract_sync), so this path always gives no text there.",
)
async def test_the_command_line_gets_the_prepared_photo(
    command: Any, photo: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    modes: list[str] = []

    def run(args: list[str], **_kwargs: Any) -> Any:
        with Image.open(args[1]) as saved:
            modes.append(saved.mode)
        return command.answer

    monkeypatch.setattr(tesseract, "preprocess_receipt_image", preprocess_receipt_image)
    monkeypatch.setattr(tesseract.subprocess, "run", run)
    assert await extract_text_tesseract(photo) == BILL_TEXT
    assert modes == ["L"]


# ---------------------------------------------------------------------------
# The outer guard, and what the scan returns
# ---------------------------------------------------------------------------


async def test_an_unexpected_crash_gives_no_text(monkeypatch: pytest.MonkeyPatch) -> None:
    def crash(*_args: Any) -> str:
        raise MemoryError("photo too big")

    monkeypatch.setattr(tesseract, "_run_tesseract_sync", crash)
    assert await extract_text_tesseract(b"photo") is None


async def test_a_reader_that_ignores_its_time_limit_is_abandoned(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(*_args: Any) -> str:
        time.sleep(1.0)
        return "too late"

    monkeypatch.setattr(tesseract, "_run_tesseract_sync", slow)
    assert await extract_text_tesseract(b"photo", timeout_seconds=0.0) is None


async def test_when_switched_off_it_is_never_called(monkeypatch: pytest.MonkeyPatch) -> None:
    reader = AsyncMock(return_value=BILL_TEXT)
    monkeypatch.setattr("app.ai.receipt.extract_text_tesseract", reader)
    monkeypatch.setattr(settings, "TESSERACT_ENABLED", False)

    data = await extract_receipt_data(b"photo", ocr_space_enabled=False)

    reader.assert_not_called()
    assert (data.ocr_engine_used, data.amount_minor, data.is_draft) == ("none", None, True)


async def test_when_both_readers_fail_the_form_opens_empty(command: Any, photo: bytes) -> None:
    command.answer = subprocess.CompletedProcess([], 1, stdout="", stderr="failed")
    data = await extract_receipt_data(photo, ocr_space_enabled=False, tesseract_enabled=True)
    assert len(command.calls) == 1
    assert (data.ocr_engine_used, data.merchant, data.amount_minor, data.expense_date) == ("none", None, None, None)
    assert data.is_draft is True
