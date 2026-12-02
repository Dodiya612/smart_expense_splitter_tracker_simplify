"""Sprint 4 Review and Feature Freeze test suite (T-64 / Issue #152).

Automated checks for the Sprint 4 exit criteria that can be verified in code:
1. Assistant: the frozen 60 questions are answered at >= 90% with no invented numbers
   (runs evals/assistant/run_eval.py --stub, the same command the AI gate uses).
2. Budget recommendations show the figures they came from and are never applied
   (no budget row is written) until the user accepts them through the budgets API.
3. Bill review: line items carry only numbers printed on the bill, warnings are raised
   for an unreadable bill, and the bill image is deleted with its expense (after the
   database commit).
4. Group roles: the owner is never demoted and at least one admin always remains.
5. Load: the k6 script targets 50 virtual users with a p95 < 500 ms threshold.
6. Security F-01: SQL echo is off by default and bound parameters are always hidden.
7. All-AI-off drill: category suggestion falls back to local rules and the assistant
   returns a fallback answer; neither calls the AI provider.

The live-PostgreSQL check at the end uses the throwaway-database fixture of
tests/test_notifications_pg.py and is SKIPPED (with the reason) when no local PostgreSQL
is reachable, like every other *_pg test (COINSCIOUS_TEST_PG_URL, localhost only).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi import HTTPException

from app.ai import fallbacks
from app.ai.assistant_service import ask_assistant
from app.ai.bill_review import build_review
from app.ai.line_items import LineItemsResult, check_items
from app.core.authorization import GroupPolicy, GroupRole
from app.core.config import Settings, settings
from app.core.database import engine
from app.models.budget import Budget
from app.models.user import User
from app.schemas.budget_recommendation import BudgetRecommendationRequest
from app.schemas.category_suggestion import CategorySuggestionRequest
from app.services import category_suggestion_service, receipt_cleanup
from app.services.budget_recommendation_service import get_last_three_completed_months, recommend_budget
from tests.test_authorization import FakeAuthAsyncSession, FakeAuthTestDB
from tests.test_bill_review import (
    BILL,
    CleanupSession,
    RecordingStorage,
    _expense_with_receipt,
    extracted,
)
from tests.test_budget_recommendation import (  # noqa: F401 - fixtures
    CATEGORY_1,
    FakeTxRecord,
    fake_rec_db,
    fake_session,
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent

# ── Criterion 1: Assistant answers the 60 questions at >= 90%, no invented numbers ──


def test_assistant_answers_the_60_questions_without_invented_numbers():
    questions = json.loads((REPO_ROOT / "evals" / "assistant" / "questions.json").read_text(encoding="utf-8"))
    assert len(questions["questions"]) == 60

    thresholds = yaml.safe_load((REPO_ROOT / "evals" / "thresholds.yaml").read_text(encoding="utf-8"))
    assistant = thresholds["assistant"]
    assert assistant["enabled"] is True and assistant["expected_size"] == 60
    assert assistant["metrics"]["answer_match_rate"]["target"] >= 0.90
    assert assistant["metrics"]["unreturned_number_rate"]["target"] == 0.0

    # The same offline command the AI gate runs (stub model, no Groq key, no network).
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "evals" / "assistant" / "run_eval.py"), "--stub"],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=300,
    )
    assert proc.returncode == 0, proc.stdout[-2000:] + proc.stderr[-2000:]
    result = json.loads(proc.stdout.strip().splitlines()[-1])
    assert result["total"] == 60
    assert result["answer_match_rate"] >= 0.90
    assert result["unreturned_number_rate"] == 0.0


# ── Criterion 2: Budget recommendation shows its figures, applied only when accepted ──


@pytest.mark.anyio
async def test_budget_recommendation_shows_its_figures_and_is_never_applied_by_itself(fake_session):
    user = User(id=uuid.uuid4(), email="freeze@example.com", created_at=datetime(2025, 1, 1, tzinfo=UTC))
    months = get_last_three_completed_months()
    # Groceries: Rs 2,000 twice a month for each of the three completed months = Rs 4,000 a month.
    fake_session.db.tx_records = [
        FakeTxRecord(uuid.uuid4(), day, CATEGORY_1, 200000)
        for start, end in months
        for day in (start, end)
    ]
    added: list[Any] = []
    real_add = fake_session.add
    fake_session.add = lambda obj: (added.append(obj), real_add(obj))  # type: ignore[method-assign]

    rec = await recommend_budget(
        fake_session, user, BudgetRecommendationRequest(category_id=CATEGORY_1, savings_level_percent=10)
    )

    # The figures it came from are returned with the recommendation.
    assert [m.net_paise for m in rec.historical_months] == [400000, 400000, 400000]
    assert rec.raw_median_paise == 400000
    assert rec.savings_paise == 40000
    assert rec.recommended_limit_paise == 360000  # median - savings, rounded to Rs 100
    assert rec.has_sufficient_history is True
    # Advisory only: nothing was staged or saved; a budget exists only after POST /budgets.
    assert added == []
    assert fake_session.db.budgets == {}
    assert not any(isinstance(obj, Budget) for obj in fake_session.pending)


# ── Criterion 3: Bill review (line items, warnings, image deleted with the expense) ──


def test_bill_line_items_keep_only_numbers_printed_on_the_bill():
    raw = [
        {"item_name": "Cappuccino", "quantity": 2, "unit_price": 120.0, "total_price": 240.0},
        {"item_name": "Invented dessert", "quantity": 1, "unit_price": 999.0, "total_price": 999.0},
    ]
    items, dropped = check_items(raw, BILL)
    assert [(i.name, i.amount_paise) for i in items] == [("Cappuccino", 24000)]
    assert dropped == 1


def test_unreadable_bill_is_a_draft_with_a_warning_for_manual_entry():
    review = build_review(extracted(raw_text="", ocr_engine_used="none"), LineItemsResult())
    assert [w.code for w in review.warnings] == ["NO_TEXT"]
    assert review.amount_paise is None
    assert set(review.low_confidence_fields) >= {"amount", "date", "merchant"}


@pytest.mark.anyio
async def test_bill_image_is_deleted_with_its_expense_after_the_commit():
    events: list[str] = []
    storage = RecordingStorage(events)
    receipt, expense = _expense_with_receipt(deleted_hours_ago=30)
    await storage.put(receipt.storage_key, b"jpeg", "image/jpeg")
    session = CleanupSession([(receipt, expense)], events)

    count = await receipt_cleanup.purge_deleted_expense_receipts(session, storage=storage, older_than_hours=24)

    assert count == 1
    assert session.deleted == [receipt]
    assert expense.receipt_id is None
    assert events == ["commit", f"delete:{receipt.storage_key}"]  # the file goes only after the commit
    assert await storage.get(receipt.storage_key) is None


# ── Criterion 4: Roles; the owner is never demoted and at least one admin remains ──


def test_owner_is_never_demoted_and_the_last_admin_cannot_step_down():
    owner, co_admin, member = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    GroupPolicy.authorize_role_change(owner, member, GroupRole.ADMIN.value, {owner})
    GroupPolicy.authorize_role_change(owner, co_admin, GroupRole.MEMBER.value, {owner, co_admin})

    with pytest.raises(HTTPException) as demote_owner:
        GroupPolicy.authorize_role_change(owner, owner, GroupRole.MEMBER.value, {owner, co_admin})
    assert demote_owner.value.status_code == 400
    assert demote_owner.value.detail["code"] == "CANNOT_DEMOTE_OWNER"

    with pytest.raises(HTTPException) as last_admin:
        GroupPolicy.authorize_role_change(owner, co_admin, GroupRole.MEMBER.value, {co_admin})
    assert last_admin.value.status_code == 409
    assert last_admin.value.detail["code"] == "LAST_ADMIN"


# ── Criterion 5: Load test targets 50 virtual users and p95 < 500 ms ──


def test_k6_script_targets_50_virtual_users_and_p95_under_500ms():
    script = (REPO_ROOT / "tests" / "load" / "k6_load_test.js").read_text(encoding="utf-8")
    targets = [int(t) for t in re.findall(r"target:\s*(\d+)", script)]
    assert max(targets) == 50
    assert "p(95)<500" in script.replace(" ", "")


# ── Criterion 6: F-01 fixed; SQL echo is off by default and parameters are hidden ──


def test_sql_echo_is_off_by_default_and_parameters_are_always_hidden():
    assert Settings.model_fields["SQL_ECHO"].default is False
    assert engine.sync_engine.hide_parameters is True
    assert engine.sync_engine.echo == (settings.DEBUG and settings.SQL_ECHO)
    alembic_env = (BACKEND_DIR / "alembic" / "env.py").read_text(encoding="utf-8")
    assert "hide_parameters=True" in alembic_env


# ── Criterion 7: All-AI-off fallbacks for categorize and ask ──


class _NoAICallsAllowed:
    """Stands in for the Groq client: any call means AI was used while switched off."""

    def is_configured(self) -> bool:
        return True

    async def classify_category(self, **_: Any) -> str:
        raise AssertionError("the AI provider was called while AI_ENABLED=false")


class _LowConfidenceClassifier:
    """Local classifier below the 0.60 threshold, the case that would otherwise ask the LLM."""

    def predict_single(self, **_: Any) -> dict[str, Any]:
        return {"category": "Other", "confidence": 0.30}


class _NoHistory:
    def get_merchant_history(self, *_: Any) -> dict[str, int]:
        return {}


@pytest.mark.anyio
async def test_ai_off_category_suggestion_falls_back_to_local_rules(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    db = FakeAuthAsyncSession(FakeAuthTestDB())

    result = await category_suggestion_service.suggest_category(
        db,  # type: ignore[arg-type]
        uuid.uuid4(),
        CategorySuggestionRequest(description="Uber ride to the airport", merchant="Uber"),
        classifier=_LowConfidenceClassifier(),  # type: ignore[arg-type]
        history_layer=_NoHistory(),  # type: ignore[arg-type]
        groq_client=_NoAICallsAllowed(),  # type: ignore[arg-type]
    )

    assert result.source == "rule_fallback"
    assert result.requires_confirmation is True


@pytest.mark.anyio
async def test_ai_off_assistant_returns_a_fallback_answer_without_calling_the_model(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    user = User(id=uuid.uuid4(), email="aioff@example.com")

    answer = await ask_assistant(
        None,  # type: ignore[arg-type] - must not touch the database either
        user,
        "How much did I spend this month?",
        llm=_NoAICallsAllowed(),  # type: ignore[arg-type]
    )

    assert answer.source == "fallback"
    assert answer.suggestions == list(fallbacks.SUGGESTIONS)
    assert not any(ch.isdigit() for ch in answer.answer)  # no figures without the backend


# ── Live PostgreSQL: AI-off requests and the last admin through the real API ──

from tests import test_notifications_pg as _notif_pg  # noqa: E402

pg = _notif_pg.pg  # throwaway database fixture (skips cleanly without PostgreSQL)
real_store = _notif_pg.real_store


@pytest.mark.anyio
async def test_live_pg_ai_off_requests_succeed_and_one_admin_always_remains(real_store, monkeypatch):
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import func, select

    from app.core.database import get_db
    from app.core.security import create_access_token
    from app.main import app
    from app.models.group import GroupMember, GroupMemberStatus

    monkeypatch.setattr(settings, "AI_ENABLED", False)
    monkeypatch.setattr(settings, "GROQ_API_KEY", None)
    alex, blair, _ = real_store["world"]["users"]
    group, category = real_store["world"]["group"], real_store["world"]["category"]

    def bearer(user: Any) -> dict[str, str]:
        return {"Authorization": f"Bearer {create_access_token(user.id, email=user.email)}"}

    async def override_get_db():
        async with real_store["sessions"]() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as api:
            suggestion = await api.post(
                "/api/v1/ai/category-suggestion", json={"description": "Uber ride", "merchant": "Uber"},
                headers=bearer(alex),
            )
            assert suggestion.status_code == 200, suggestion.text
            assert suggestion.json()["data"]["source"] in ("classifier", "history", "rule_fallback")

            saved = await api.post(
                "/api/v1/expenses",
                json={"amountPaise": 45000, "description": "Uber ride", "categoryId": str(category.id)},
                headers=bearer(alex),
            )
            assert saved.status_code == 201, saved.text

            asked = await api.post("/api/v1/ai/ask", json={"question": "How much did I spend?"}, headers=bearer(alex))
            assert asked.status_code == 200, asked.text
            assert asked.json()["data"]["source"] == "fallback"

            base = f"/api/v1/groups/{group.id}/members"
            own = await api.patch(f"{base}/{alex.id}", json={"role": "member"}, headers=bearer(alex))
            assert own.status_code == 400 and own.json()["code"] == "CANNOT_DEMOTE_OWNER"
            promote = await api.patch(f"{base}/{blair.id}", json={"role": "admin"}, headers=bearer(alex))
            assert promote.status_code == 200, promote.text
            step_down = await api.patch(f"{base}/{blair.id}", json={"role": "member"}, headers=bearer(blair))
            assert step_down.status_code == 200, step_down.text
    finally:
        app.dependency_overrides.clear()

    async with real_store["sessions"]() as s:
        admins = await s.execute(
            select(func.count()).select_from(GroupMember).where(
                GroupMember.group_id == group.id,
                GroupMember.role == "admin",
                GroupMember.status == GroupMemberStatus.ACTIVE.value,
            )
        )
    assert admins.scalar_one() == 1
