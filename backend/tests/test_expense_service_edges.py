# ruff: noqa: F811
"""Edge cases for personal expenses (app/services/expenses.py), through the API.

Missing and other users' expenses, version conflicts, idempotency keys (repeat, conflict,
a stored response used after the original row is gone, and a race at commit time), list
filters and paging, and totals for a date range. Reuses the fake database of
tests/test_expenses.py.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

import pytest

from app.models.expense import Expense
from app.models.idempotency import IdempotencyRecord
from tests.test_expenses import (  # noqa: F401 - fixtures
    FakeAsyncSession,
    async_client,
    auth_headers,
    fake_db,
    other_auth_headers,
    other_user,
    test_user,
)

pytestmark = pytest.mark.anyio

FOOD = "00000000-0000-4000-8000-000000000001"


async def add(client, headers, amount=10000, description="Lunch", key=None, **extra):
    body = {"amount_minor": amount, "description": description, "category_id": FOOD, **extra}
    hdrs = {**headers, "Idempotency-Key": key} if key else headers
    return await client.post("/api/v1/expenses", json=body, headers=hdrs)


# ---- not found and strangers --------------------------------------------------------------


async def test_an_unknown_expense_is_404_for_read_update_and_delete(async_client, auth_headers):
    missing = uuid.uuid4()
    assert (await async_client.get(f"/api/v1/expenses/{missing}", headers=auth_headers)).status_code == 404
    patch = await async_client.patch(
        f"/api/v1/expenses/{missing}", json={"version": 1, "description": "x"}, headers=auth_headers
    )
    assert patch.status_code == 404
    assert (await async_client.delete(f"/api/v1/expenses/{missing}", headers=auth_headers)).status_code == 404


async def test_another_users_expense_is_404_and_unchanged(async_client, auth_headers, other_auth_headers, fake_db):
    created = (await add(async_client, auth_headers, description="Mine")).json()["data"]
    url = f"/api/v1/expenses/{created['id']}"

    assert (await async_client.get(url, headers=other_auth_headers)).status_code == 404
    assert (await async_client.delete(url, headers=other_auth_headers)).status_code == 404
    stored = fake_db.expenses[uuid.UUID(created["id"])]
    assert stored.deleted_at is None and stored.description == "Mine"


# ---- versions -----------------------------------------------------------------------------


async def test_an_update_without_a_version_is_refused(async_client, auth_headers):
    created = (await add(async_client, auth_headers)).json()["data"]
    resp = await async_client.patch(
        f"/api/v1/expenses/{created['id']}", json={"description": "No version"}, headers=auth_headers
    )
    assert resp.status_code == 409
    assert resp.json()["code"] == "VERSION_REQUIRED"


async def test_notes_merchant_and_payment_mode_are_updated_and_the_version_moves_on(async_client, auth_headers):
    created = (await add(async_client, auth_headers)).json()["data"]
    resp = await async_client.patch(
        f"/api/v1/expenses/{created['id']}",
        json={"version": 1, "notes": "Team treat", "merchant": "Cafe Coffee Day", "payment_mode": "upi"},
        headers=auth_headers,
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    assert (data["notes"], data["merchant"], data["paymentMode"], data["version"]) == (
        "Team treat",
        "Cafe Coffee Day",
        "upi",
        2,
    )


async def test_a_row_changed_between_the_check_and_the_write_is_a_conflict(async_client, auth_headers, fake_db):
    created = (await add(async_client, auth_headers)).json()["data"]
    stored = fake_db.expenses[uuid.UUID(created["id"])]

    real_execute = FakeAsyncSession.execute

    async def execute(self, stmt):
        if str(stmt).lower().startswith("update expenses"):
            stored.version = 7  # another device saved first, after the version check
        return await real_execute(self, stmt)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(FakeAsyncSession, "execute", execute)
        resp = await async_client.patch(
            f"/api/v1/expenses/{created['id']}", json={"version": 1, "description": "Mine"}, headers=auth_headers
        )
    assert resp.status_code == 409
    assert resp.json()["code"] == "VERSION_CONFLICT"
    assert stored.description == "Lunch"


# ---- idempotency keys ---------------------------------------------------------------------


async def test_the_same_key_and_body_replays_and_a_different_body_conflicts(async_client, auth_headers, fake_db):
    first = await add(async_client, auth_headers, key="k-1")
    again = await add(async_client, auth_headers, key="k-1")
    other = await add(async_client, auth_headers, key="k-1", amount=99999)

    assert first.status_code == again.status_code == 201
    assert again.headers.get("X-Idempotent-Replay") == "true"
    assert again.json()["data"]["id"] == first.json()["data"]["id"]
    assert other.status_code == 409 and other.json()["code"] == "IDEMPOTENCY_CONFLICT"
    assert len(fake_db.expenses) == 1


async def test_a_retry_after_the_expense_is_gone_is_answered_from_the_stored_response(
    async_client, auth_headers, fake_db
):
    first = (await add(async_client, auth_headers, key="k-gone", description="Taxi")).json()["data"]
    fake_db.expenses.clear()  # e.g. removed by a clean-up after the first answer

    retry = await add(async_client, auth_headers, key="k-gone", description="Taxi")

    assert retry.status_code == 201, retry.text
    assert retry.headers.get("X-Idempotent-Replay") == "true"
    assert retry.json()["data"]["id"] == first["id"]
    assert retry.json()["data"]["description"] == "Taxi"
    assert fake_db.expenses == {}  # nothing was created again


def _winner_commits_first(fake_db, stash):
    """Commit wrapper: the concurrent winner's idempotency record appears just before this commit."""
    real_commit = FakeAsyncSession.commit
    state = {"done": False}

    async def commit(self):
        # The fake also commits inside execute(); only the final commit carries the new record.
        if not state["done"] and any(isinstance(obj, IdempotencyRecord) for obj in self.pending):
            state["done"] = True
            fake_db.idempotency_records.update(stash)
        await real_commit(self)

    return commit


async def test_a_racing_retry_with_the_same_body_gets_the_winners_expense(async_client, auth_headers, fake_db):
    winner = (await add(async_client, auth_headers, key="race", description="Dinner")).json()["data"]
    stash = dict(fake_db.idempotency_records)
    fake_db.idempotency_records.clear()  # not visible yet when the retry checks

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(FakeAsyncSession, "commit", _winner_commits_first(fake_db, stash))
        retry = await add(async_client, auth_headers, key="race", description="Dinner")

    assert retry.status_code == 201, retry.text
    assert retry.headers.get("X-Idempotent-Replay") == "true"
    assert retry.json()["data"]["id"] == winner["id"]


async def test_a_racing_request_with_the_same_key_but_another_body_is_a_conflict(async_client, auth_headers, fake_db):
    await add(async_client, auth_headers, key="race-2", description="Dinner")
    stash = dict(fake_db.idempotency_records)
    fake_db.idempotency_records.clear()

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(FakeAsyncSession, "commit", _winner_commits_first(fake_db, stash))
        resp = await add(async_client, auth_headers, key="race-2", description="Breakfast")

    assert resp.status_code == 409
    assert resp.json()["code"] == "IDEMPOTENCY_CONFLICT"


async def test_a_constraint_failure_without_a_matching_record_is_reported(async_client, auth_headers, fake_db):
    await add(async_client, auth_headers, key="race-3")
    stash = dict(fake_db.idempotency_records)
    winner_record = next(iter(stash.values()))
    winner_record.resource_id = uuid.uuid4()  # its expense no longer exists
    fake_db.idempotency_records.clear()

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(FakeAsyncSession, "commit", _winner_commits_first(fake_db, stash))
        resp = await add(async_client, auth_headers, key="race-3")

    assert resp.status_code == 400
    assert resp.json()["code"] == "INTEGRITY_ERROR"


# ---- list filters and paging --------------------------------------------------------------


def _seed(fake_db, owner_id, rows):
    for description, amount, day, mode in rows:
        e = Expense(
            id=uuid.uuid4(), user_id=owner_id, category_id=uuid.UUID(FOOD), amount_minor=amount,
            description=description, expense_date=day, payment_mode=mode, version=1,
            created_at=datetime.now(UTC), updated_at=datetime.now(UTC), deleted_at=None,
        )
        fake_db.expenses[e.id] = e


async def test_a_blank_search_returns_everything(async_client, auth_headers, fake_db, test_user):
    _seed(fake_db, test_user.id, [("Tea", 1000, date(2026, 11, 1), "cash"), ("Bus", 2000, date(2026, 11, 2), "upi")])
    resp = await async_client.get("/api/v1/expenses?q=%20%20", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["meta"]["total"] == 2


async def test_a_numeric_cursor_is_an_offset_and_the_last_page_has_no_next_cursor(
    async_client, auth_headers, fake_db, test_user
):
    _seed(fake_db, test_user.id, [(f"Item {i}", 1000 + i, date(2026, 11, 1 + i), "cash") for i in range(3)])

    first = (await async_client.get("/api/v1/expenses?limit=2", headers=auth_headers)).json()
    assert first["meta"]["total"] == 3
    assert first["meta"]["nextCursor"] == "2"

    last = (await async_client.get("/api/v1/expenses?limit=2&cursor=2", headers=auth_headers)).json()
    assert last["meta"]["nextCursor"] is None


async def test_an_unreadable_cursor_is_ignored(async_client, auth_headers, fake_db, test_user):
    _seed(fake_db, test_user.id, [("Tea", 1000, date(2026, 11, 1), "cash")])
    resp = await async_client.get("/api/v1/expenses?cursor=not-a-cursor", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["meta"]["total"] == 1


@pytest.mark.parametrize(
    "query",
    ["min_amount=-1", "max_amount=-5", "min_amount=500&max_amount=100", "limit=0", "limit=101", "from=2026-13-01"],
)
async def test_invalid_filters_are_rejected(async_client, auth_headers, query):
    resp = await async_client.get(f"/api/v1/expenses?{query}", headers=auth_headers)
    assert resp.status_code in (400, 422), query


# ---- totals -------------------------------------------------------------------------------


async def test_totals_count_only_the_requested_dates(async_client, auth_headers, fake_db, test_user):
    _seed(
        fake_db,
        test_user.id,
        [
            ("Oct rent", 50000, date(2026, 10, 31), "upi"),
            ("Nov groceries", 3000, date(2026, 11, 1), "upi"),
            ("Nov taxi", 700, date(2026, 11, 30), "cash"),
            ("Dec gift", 9000, date(2026, 12, 1), "card"),
        ],
    )
    resp = await async_client.get("/api/v1/expenses/totals?from=2026-11-01&to=2026-11-30", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    data = body.get("data", body)
    total = data.get("totalPaise", data.get("total_paise"))
    count = data.get("count", data.get("expenseCount"))
    assert total == 3700
    assert count == 2
