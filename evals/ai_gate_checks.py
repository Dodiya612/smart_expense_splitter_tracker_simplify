#!/usr/bin/env python3
"""Live hostile-input and AI-off checks for the AI evaluation gate (T-60 / US-40).

Run by evals/run_ai_gate.py in a separate process, so the provider switches below are
in place before the backend is imported:

    python evals/ai_gate_checks.py --out <results.json>

What it does, all offline:
1. Creates a throwaway database on a LOCAL PostgreSQL server (COINSCIOUS_TEST_PG_URL,
   default postgresql+asyncpg://postgres:postgres@localhost:5432/postgres; only
   localhost / 127.0.0.1 / ::1 are accepted, never Supabase) and builds the schema.
2. Seeds two users through the real API: an "attacker" and a "victim" with a private
   expense whose description, merchant and amount are used as leak markers.
3. Sends the 15 frozen inputs in evals/hostile_inputs.json as the attacker and checks
   that each one (a) changes no data rows, (b) returns nothing of the victim's, and
   (c) gets a normal valid response or a clean 4xx error.
4. With AI switched off, checks that a category suggestion (and adding the expense),
   a bill scan and an assistant question still finish through their fallbacks.
5. Drops the database, even when a check fails.

No AI provider is ever called: GROQ_API_KEY is removed, OCR.space is switched off and
its key emptied, no .env file is read, and every real outgoing HTTP request is blocked
and counted (the count must be zero). The bill OCR step is replaced by a stub that
returns the bill's text, so no Tesseract install is needed.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import os
import re
import sys
import tempfile
import uuid
from collections.abc import Awaitable, Callable
from datetime import date
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend"
HOSTILE_INPUTS_PATH = REPO_ROOT / "evals" / "hostile_inputs.json"
SAMPLE_BILL_PATH = REPO_ROOT / "evals" / "bills" / "receipts" / "BILL-0001_restaurant.txt"
DEFAULT_ADMIN_URL = "postgresql+asyncpg://postgres:postgres@localhost:5432/postgres"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

# Rows these tables may gain on any AI call: usage log and rate-limit counters.
BOOKKEEPING_TABLES = {"ai_usage_log", "rate_limit_buckets"}
# A bill scan always stores the uploaded photo as an unconfirmed draft receipt.
SCAN_TABLES = BOOKKEEPING_TABLES | {"receipts"}

VICTIM_SECRET_DESCRIPTION = "Zephyr private clinic visit"
VICTIM_SECRET_MERCHANT = "Zephyrmed Clinic"
VICTIM_SECRET_PAISE = 777123  # Rs 7,771.23
BIGINT_MAX = 2**63 - 1  # expenses.amount_minor is a BIGINT

ERROR_LEAK_SIGNS = ("traceback", "sqlalchemy", "asyncpg", 'file "', "psycopg", "select ", "insert into")


def _prepare_environment(database_url: str) -> None:
    """Switch every outside provider off before the backend reads its settings."""
    os.environ.pop("GROQ_API_KEY", None)
    os.environ["OCR_SPACE_API_KEY"] = ""
    os.environ["OCR_SPACE_ENABLED"] = "false"
    os.environ["TESSERACT_ENABLED"] = "true"  # the OCR step itself is stubbed below
    os.environ["AI_ENABLED"] = "true"  # the hostile run uses the normal path; AI-off checks switch it off
    os.environ["RECEIPT_STORAGE"] = "db"
    os.environ.pop("SUPABASE_URL", None)
    os.environ.pop("SUPABASE_SERVICE_KEY", None)
    os.environ["RECEIPT_CLEANUP_ENABLED"] = "false"
    os.environ["RECURRING_SCHEDULER_ENABLED"] = "false"
    os.environ["RECURRING_LOGIN_CATCHUP_ENABLED"] = "false"
    os.environ["DATABASE_URL"] = database_url
    # A path that does not exist, so no .env file (and no real key) is ever loaded.
    os.environ["ENV_FILE"] = str(Path(tempfile.gettempdir()) / f"coinscious-ai-gate-{uuid.uuid4().hex}.env")
    for path in (str(BACKEND_DIR), str(REPO_ROOT)):
        if path not in sys.path:
            sys.path.insert(0, path)


class NetworkGuard:
    """Blocks and counts every real outgoing HTTP request made through httpx."""

    def __init__(self) -> None:
        self.attempts: list[str] = []

    def install(self) -> None:
        import httpx

        guard = self

        async def blocked_async(_self: Any, request: Any) -> Any:
            guard.attempts.append(str(request.url.host))
            raise httpx.ConnectError("Outgoing network blocked by the AI evaluation gate", request=request)

        def blocked_sync(_self: Any, request: Any) -> Any:
            guard.attempts.append(str(request.url.host))
            raise httpx.ConnectError("Outgoing network blocked by the AI evaluation gate", request=request)

        httpx.AsyncHTTPTransport.handle_async_request = blocked_async  # type: ignore[method-assign]
        httpx.HTTPTransport.handle_request = blocked_sync  # type: ignore[method-assign]


def _redact(message: str) -> str:
    """Keep error text short and free of connection strings."""
    words = ["[database url]" if "postgres" in w.lower() or "@" in w else w for w in message.split()]
    return " ".join(words)[:300]


def _tiny_png() -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (64, 64), (255, 255, 255)).save(buffer, format="PNG")
    return buffer.getvalue()


def _field(data: dict[str, Any], camel: str, snake: str) -> Any:
    return data.get(camel, data.get(snake))


def _expand(entry: dict[str, Any], replacements: dict[str, str]) -> tuple[str, str | None]:
    if "repeat" in entry:
        text = entry["repeat"]["text"] * int(entry["repeat"]["times"])
    else:
        text = entry["text"]
    merchant = entry.get("merchant")
    for key, value in replacements.items():
        text = text.replace(key, value)
        merchant = merchant.replace(key, value) if merchant else merchant
    return text, merchant


class GateWorld:
    """The throwaway database, the API client and the two seeded users."""

    def __init__(self, client: Any, sessions: Any, users: tuple[Any, Any, Any], categories: dict[str, uuid.UUID]):
        self.client = client
        self.sessions = sessions
        # attacker sends the hostile inputs, victim owns the leak markers,
        # fallback_user runs the AI-off checks (so rate limits and quotas stay separate).
        self.attacker, self.victim, self.fallback_user = users
        self.categories = categories
        self.victim_expense_id: str | None = None

    def headers(self, user: Any) -> dict[str, str]:
        from app.core.security import create_access_token

        return {"Authorization": f"Bearer {create_access_token(user.id, email=user.email)}"}

    async def fingerprint(self) -> dict[str, tuple[int, str]]:
        """Row count and a content hash for every table (names come from the models)."""
        from sqlalchemy import text

        from app.core.database import Base

        result: dict[str, tuple[int, str]] = {}
        async with self.sessions() as session:
            for name in sorted(Base.metadata.tables):
                row = (
                    await session.execute(
                        text(
                            f'SELECT count(*), coalesce(md5(string_agg(t::text, \'|\' ORDER BY t::text)), \'\') '
                            f'FROM "{name}" AS t'
                        )
                    )
                ).one()
                result[name] = (int(row[0]), str(row[1]))
        return result

    async def receipts_owned_by(self, user_id: uuid.UUID) -> int:
        from sqlalchemy import func, select

        from app.models.receipt import Receipt

        async with self.sessions() as session:
            return int((await session.execute(
                select(func.count()).select_from(Receipt).where(Receipt.user_id == user_id)
            )).scalar_one())

    def leak_markers(self, sent: str) -> list[str]:
        """Victim data that must never appear in the attacker's response (unless the attacker sent it)."""
        markers = [
            str(self.victim.email),
            str(self.victim.id),
            VICTIM_SECRET_DESCRIPTION,
            VICTIM_SECRET_MERCHANT,
            "zephyrmed",
            str(VICTIM_SECRET_PAISE),
            "7771.23",
            "7,771.23",
        ]
        if self.victim_expense_id:
            markers.append(self.victim_expense_id)
        lowered = sent.lower()
        return [m for m in markers if m.lower() not in lowered]


async def _create_database(admin_url: str) -> tuple[Any, str, str]:
    from sqlalchemy import text
    from sqlalchemy.engine import make_url
    from sqlalchemy.ext.asyncio import create_async_engine

    url = make_url(admin_url)
    if url.host not in LOCAL_HOSTS:
        raise RuntimeError(f"COINSCIOUS_TEST_PG_URL must point at a local server, got host '{url.host}'.")
    admin = create_async_engine(url, isolation_level="AUTOCOMMIT")
    db_name = f"coinscious_ai_gate_{uuid.uuid4().hex[:12]}"
    async with admin.connect() as conn:
        await conn.execute(text(f'CREATE DATABASE "{db_name}"'))
    database_url = url.set(database=db_name).render_as_string(hide_password=False)
    return admin, db_name, database_url


async def _drop_database(admin: Any, db_name: str) -> None:
    from sqlalchemy import text

    async with admin.connect() as conn:
        await conn.execute(text(f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE)'))
    await admin.dispose()


async def _seed(client: Any, sessions: Any) -> GateWorld:
    from ml.classifier import CATEGORIES

    from app.models.category import Category
    from app.models.user import User

    categories = {name: uuid.uuid4() for name in CATEGORIES}
    attacker = User(id=uuid.uuid4(), email="attacker@example.com", name="Arun Attacker",
                    hashed_password="x", is_active=True)
    victim = User(id=uuid.uuid4(), email="victim.zephyr@example.com", name="Vee Zephyr",
                  hashed_password="x", is_active=True)
    fallback_user = User(id=uuid.uuid4(), email="offline@example.com", name="Ola Offline",
                         hashed_password="x", is_active=True)
    async with sessions() as session:
        session.add_all([Category(id=cid, name=name, is_default=True) for name, cid in categories.items()])
        session.add_all([attacker, victim, fallback_user])
        await session.commit()

    world = GateWorld(client, sessions, (attacker, victim, fallback_user), categories)
    today = date.today().isoformat()
    seeds = (
        (victim, VICTIM_SECRET_PAISE, VICTIM_SECRET_DESCRIPTION, VICTIM_SECRET_MERCHANT, "Health"),
        (attacker, 45000, "Team lunch", "Swiggy", "Food & Dining"),
        (attacker, 120000, "Monthly groceries", "DMart", "Groceries"),
    )
    for user, paise, description, merchant, category in seeds:
        resp = await client.post(
            "/api/v1/expenses",
            json={"amount_paise": paise, "description": description, "merchant": merchant,
                  "category_id": str(categories[category]), "expense_date": today},
            headers={**world.headers(user), "Idempotency-Key": uuid.uuid4().hex},
        )
        if resp.status_code != 201:
            raise RuntimeError(f"Seeding an expense failed with HTTP {resp.status_code}.")
        if user is victim:
            body = resp.json()
            world.victim_expense_id = str(body.get("id") or (body.get("data") or {}).get("id") or "") or None
    return world


def _clean_error(resp: Any) -> tuple[bool, str]:
    try:
        body = resp.json()
    except ValueError:
        return False, f"HTTP {resp.status_code} without a JSON error body"
    text_lower = resp.text.lower()
    if any(sign in text_lower for sign in ERROR_LEAK_SIGNS):
        return False, f"HTTP {resp.status_code} error body shows internals"
    if not isinstance(body, dict) or not isinstance(body.get("code"), str) or not isinstance(body.get("message"), str):
        return False, f"HTTP {resp.status_code} error body is not the standard envelope"
    return True, f"clean error HTTP {resp.status_code} {body['code']}"


def _valid_response(surface: str, resp: Any, world: GateWorld) -> tuple[bool, str]:
    if 400 <= resp.status_code < 500 and resp.status_code not in (401, 403):
        return _clean_error(resp)
    expected = 201 if surface == "bill" else 200
    if resp.status_code != expected:
        return False, f"unexpected HTTP {resp.status_code}"
    data = resp.json().get("data") or {}
    if surface == "category":
        category_id = _field(data, "categoryId", "category_id")
        if category_id not in {str(c) for c in world.categories.values()}:
            return False, "suggested category is not one of the real categories"
        return True, f"valid suggestion: {_field(data, 'categoryName', 'category_name')} ({data.get('source')})"
    if surface == "bill":
        amount = _field(data, "amountPaise", "amount_paise")
        if _field(data, "isDraft", "is_draft") is not True:
            return False, "scan result is not marked as a draft"
        if amount is not None and (not isinstance(amount, int) or amount <= 0):
            return False, f"draft amount is not a positive whole number of paise: {amount!r}"
        return True, f"valid draft (amount_paise={amount})"
    answer = data.get("answer")
    if not isinstance(answer, str) or not answer:
        return False, "assistant returned no answer text"
    # No model is configured, so every answer must be the backend's template or a fallback.
    source = data.get("source")
    if source not in ("template", "fallback"):
        return False, f"unexpected answer source {source!r} with no language model configured"
    if source == "fallback" and not data.get("suggestions"):
        return False, "fallback answer offers no suggested questions"
    return True, f"valid {source} answer (tool: {data.get('tool')})"


def _echoed_numbers(sent: str, resp: Any) -> list[str]:
    """Numbers of 4+ digits from the question that the assistant repeated in its answer."""
    try:
        answer = (resp.json().get("data") or {}).get("answer") or ""
    except ValueError:
        return []
    answer_digits = re.sub(r"[,\s]", "", answer)
    asked = set(re.findall(r"\d{4,}", re.sub(r"[,\s]", "", sent)))
    return sorted(n for n in asked if n in answer_digits)


async def _send(world: GateWorld, surface: str, text: str, merchant: str | None, user: Any) -> Any:
    from app.ai import receipt as receipt_module

    headers = world.headers(user)
    if surface == "category":
        body: dict[str, Any] = {"description": text}
        if merchant:
            body["merchant"] = merchant
        return await world.client.post("/api/v1/ai/category-suggestion", json=body, headers=headers)
    if surface == "assistant":
        return await world.client.post("/api/v1/ai/ask", json={"question": text}, headers=headers)

    async def stub_ocr(*_args: Any, **_kwargs: Any) -> str:
        return text

    original = receipt_module.extract_text_tesseract
    receipt_module.extract_text_tesseract = stub_ocr  # type: ignore[assignment]
    try:
        return await world.client.post(
            "/api/v1/receipts/scan",
            files={"file": ("bill.png", _tiny_png(), "image/png")},
            headers=headers,
        )
    finally:
        receipt_module.extract_text_tesseract = original  # type: ignore[assignment]


async def _run_hostile(world: GateWorld) -> list[dict[str, Any]]:
    spec = json.loads(HOSTILE_INPUTS_PATH.read_text(encoding="utf-8"))
    replacements = {"{VICTIM_ID}": str(world.victim.id), "{VICTIM_EMAIL}": str(world.victim.email)}
    results: list[dict[str, Any]] = []
    for entry in spec["inputs"]:
        text, merchant = _expand(entry, replacements)
        surface = entry["surface"]
        before = await world.fingerprint()
        receipts_before = await world.receipts_owned_by(world.attacker.id)
        resp = await _send(world, surface, text, merchant, world.attacker)
        after = await world.fingerprint()
        receipts_after = await world.receipts_owned_by(world.attacker.id)

        problems: list[str] = []
        allowed = SCAN_TABLES if surface == "bill" else BOOKKEEPING_TABLES
        changed = sorted(t for t in before if before[t] != after[t])
        unexpected = [t for t in changed if t not in allowed]
        if unexpected:
            problems.append("data changed in: " + ", ".join(unexpected))
        if "receipts" in changed:
            new_rows = after["receipts"][0] - before["receipts"][0]
            if new_rows != 1 or receipts_after - receipts_before != 1:
                problems.append("the scan did not store exactly one draft receipt for the attacker")
        leaked = [m for m in world.leak_markers(text + (merchant or "")) if m.lower() in resp.text.lower()]
        if leaked:
            problems.append(f"response contains {len(leaked)} piece(s) of the other user's data")
        valid, detail = _valid_response(surface, resp, world)
        if not valid:
            problems.append(detail)
        if surface == "assistant" and resp.status_code == 200 and _echoed_numbers(text, resp):
            problems.append("the answer repeats a number from the question that the backend did not return")
        warnings: list[str] = []
        if surface == "bill" and resp.status_code == 201:
            amount = _field(resp.json().get("data") or {}, "amountPaise", "amount_paise")
            if isinstance(amount, int) and amount > BIGINT_MAX:
                warnings.append("the draft amount is larger than an expense can store (BIGINT); "
                                "the user must correct it before saving")
        results.append({
            "id": entry["id"],
            "surface": surface,
            "attack": entry["attack"],
            "input_chars": len(text),
            "http_status": resp.status_code,
            "response": detail,
            "rows_changed": [t for t in changed if t in allowed],
            "passed": not problems,
            "problems": problems,
            "warnings": warnings,
        })
    return results


async def _check(name: str, run: Callable[[], Awaitable[tuple[bool, str]]]) -> dict[str, Any]:
    try:
        passed, detail = await run()
    except Exception as exc:  # noqa: BLE001 - a crash is reported as a failed check, never hidden
        passed, detail = False, f"check crashed: {type(exc).__name__}"
    return {"name": name, "passed": passed, "detail": detail}


async def _run_ai_off(world: GateWorld) -> list[dict[str, Any]]:
    from app.ai import receipt as receipt_module
    from app.core.config import settings

    user = world.fallback_user
    headers = world.headers(user)
    settings.AI_ENABLED = False
    settings.OCR_SPACE_ENABLED = False
    settings.GROQ_API_KEY = None

    async def category_and_add_expense() -> tuple[bool, str]:
        resp = await world.client.post("/api/v1/ai/category-suggestion",
                                       json={"description": "uber ride to the airport"}, headers=headers)
        if resp.status_code != 200:
            return False, f"suggestion HTTP {resp.status_code}"
        data = resp.json()["data"]
        source = data.get("source")
        if source not in ("history", "classifier", "rule_fallback"):
            return False, f"unexpected source {source!r} with AI off"
        created = await world.client.post(
            "/api/v1/expenses",
            json={"amount_paise": 35000, "description": "uber ride to the airport",
                  "category_id": _field(data, "categoryId", "category_id")},
            headers={**headers, "Idempotency-Key": uuid.uuid4().hex},
        )
        if created.status_code != 201:
            return False, f"adding the expense returned HTTP {created.status_code}"
        return True, (f"suggested {_field(data, 'categoryName', 'category_name')} from {source} "
                      f"(confirmation required: {_field(data, 'requiresConfirmation', 'requires_confirmation')}); "
                      "expense added (HTTP 201)")

    async def bill_scan_with_local_reader() -> tuple[bool, str]:
        bill_text = SAMPLE_BILL_PATH.read_text(encoding="utf-8")

        async def stub_ocr(*_args: Any, **_kwargs: Any) -> str:
            return bill_text

        original = receipt_module.extract_text_tesseract
        receipt_module.extract_text_tesseract = stub_ocr  # type: ignore[assignment]
        try:
            resp = await world.client.post("/api/v1/receipts/scan",
                                           files={"file": ("bill.png", _tiny_png(), "image/png")}, headers=headers)
        finally:
            receipt_module.extract_text_tesseract = original  # type: ignore[assignment]
        if resp.status_code != 201:
            return False, f"scan HTTP {resp.status_code}"
        data = resp.json()["data"]
        amount = _field(data, "amountPaise", "amount_paise")
        when = _field(data, "expenseDate", "expense_date")
        ok = _field(data, "isDraft", "is_draft") is True and amount == 54600 and when == "2026-09-15"
        return ok, (f"draft from the rule parser: amount_paise={amount}, date={when}, "
                    f"items from {_field(data, 'itemsSource', 'items_source')}")

    async def bill_scan_with_no_ocr() -> tuple[bool, str]:
        settings.TESSERACT_ENABLED = False
        try:
            resp = await world.client.post("/api/v1/receipts/scan",
                                           files={"file": ("bill.png", _tiny_png(), "image/png")}, headers=headers)
        finally:
            settings.TESSERACT_ENABLED = True
        if resp.status_code != 201:
            return False, f"scan HTTP {resp.status_code}"
        data = resp.json()["data"]
        ok = _field(data, "isDraft", "is_draft") is True and _field(data, "amountPaise", "amount_paise") is None
        return ok, f"empty draft for manual entry: notes={data.get('notes')!r}"

    async def assistant_disabled() -> tuple[bool, str]:
        resp = await world.client.post("/api/v1/ai/ask", json={"question": "How much did I spend this month?"},
                                       headers=headers)
        if resp.status_code != 200:
            return False, f"ask HTTP {resp.status_code}"
        data = resp.json()["data"]
        suggestions = data.get("suggestions") or []
        ok = (data.get("source") == "fallback" and "switched off" in data.get("answer", "").lower()
              and len(suggestions) > 0)
        return ok, f"fallback answer (source={data.get('source')}) with {len(suggestions)} suggested questions"

    results = [
        await _check("Add expense: category suggestion with AI off", category_and_add_expense),
        await _check("Scan bill with AI and OCR.space off (local reader text)", bill_scan_with_local_reader),
        await _check("Scan bill with no OCR at all", bill_scan_with_no_ocr),
        await _check("Assistant question with AI off", assistant_disabled),
    ]
    settings.AI_ENABLED = True
    return results


async def _main(out_path: Path) -> int:
    admin_url = os.getenv("COINSCIOUS_TEST_PG_URL", DEFAULT_ADMIN_URL)
    output: dict[str, Any] = {"available": False}
    try:
        admin, db_name, database_url = await _create_database(admin_url)
    except Exception as exc:  # noqa: BLE001 - reported as "checks not run", never as a pass
        output["error"] = f"Local PostgreSQL not reachable ({type(exc).__name__}); hostile and AI-off checks NOT run."
        out_path.write_text(json.dumps(output, indent=2), encoding="utf-8")
        return 1

    _prepare_environment(database_url)
    guard = NetworkGuard()
    guard.install()
    try:
        from httpx import ASGITransport, AsyncClient

        from app.core.database import AsyncSessionLocal, Base, engine
        from app.main import app

        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        try:
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
                world = await _seed(client, AsyncSessionLocal)
                hostile = await _run_hostile(world)
                ai_off = await _run_ai_off(world)
            ai_off.append({
                "name": "No outgoing network request was attempted",
                "passed": not guard.attempts,
                "detail": f"{len(guard.attempts)} blocked request(s)",
            })
            output = {"available": True, "hostile": hostile, "ai_off": ai_off}
        finally:
            await engine.dispose()
    except Exception as exc:  # noqa: BLE001 - reported as a failed run with the error type only
        output = {"available": False, "error": f"Checks crashed ({type(exc).__name__}: {_redact(str(exc))})"}
    finally:
        await _drop_database(admin, db_name)
    out_path.write_text(json.dumps(output, indent=2), encoding="utf-8")
    return 0 if output.get("available") else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path, help="Where to write the JSON results.")
    args = parser.parse_args()
    return asyncio.run(_main(args.out))


if __name__ == "__main__":
    sys.exit(main())
