# ruff: noqa: F811
"""Edge cases for recording settlements (app/services/settlement_service.py).

Boundaries of the amount, an archived group, bad idempotency keys, a stored replay that
can no longer be read, and a conflict at commit time (with and without a key).
Reuses the in-memory fake database and fixtures of tests/test_settlements.py.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy.exc import IntegrityError


from tests.test_settlements import (  # noqa: F401 - fixtures
    add_expense,
    auth_headers_stranger,
    auth_headers_user_a,
    auth_headers_user_b,
    client,
    expense_db,
    fake_session,
    get_balances,
    sample_category,
    sample_group,
    settle,
    user_a,
    user_b,
    user_c,
    user_stranger,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture
async def debt(client, sample_group, sample_category, auth_headers_user_a):
    """Alex paid 3,000.00 split three ways: Blair owes Alex 1,000.00 (100000 paise)."""
    await add_expense(client, sample_group, sample_category, auth_headers_user_a, 300000)


# ---- amount boundaries --------------------------------------------------------------------


async def test_exactly_what_is_owed_is_accepted_and_one_paisa_more_is_not(
    client, sample_group, auth_headers_user_b, user_a, user_b, expense_db, debt
):
    too_much = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=100001)
    assert too_much.status_code == 400
    assert len(expense_db.settlements) == 0

    exact = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=100000)
    assert exact.status_code == 201, exact.text
    bal = await get_balances(client, sample_group, auth_headers_user_b)
    assert bal["net_positions"][str(user_b.id)] == 0

    # Nothing is owed any more: even one paisa is refused.
    again = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1)
    assert again.status_code == 400
    assert len(expense_db.settlements) == 1


@pytest.mark.parametrize("amount", [0, -100])
async def test_zero_or_negative_amount_records_nothing(
    client, sample_group, auth_headers_user_b, user_a, user_b, expense_db, debt, amount
):
    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=amount)
    assert resp.status_code in (400, 422)
    assert len(expense_db.settlements) == 0


async def test_a_stranger_named_as_payee_is_refused(
    client, sample_group, auth_headers_user_b, user_b, user_stranger, expense_db, debt
):
    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_stranger, amount_paise=100)
    assert resp.status_code == 400
    assert len(expense_db.settlements) == 0


async def test_an_archived_group_cannot_be_settled(
    client, sample_group, auth_headers_user_b, user_a, user_b, expense_db, debt
):
    # Reading an archived group's balances is covered on PostgreSQL in tests/test_archived_groups_pg.py.
    sample_group.archived_at = datetime.now(UTC)
    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000)
    assert resp.status_code == 404
    assert resp.json()["code"] == "GROUP_NOT_FOUND"
    assert len(expense_db.settlements) == 0


# ---- idempotency keys ---------------------------------------------------------------------


@pytest.mark.parametrize("key", ["   ", "k" * 256])
async def test_a_blank_or_too_long_idempotency_key_is_rejected(
    client, sample_group, auth_headers_user_b, user_a, user_b, expense_db, debt, key
):
    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000, key=key)
    assert resp.status_code == 400
    assert resp.json()["code"] == "INVALID_IDEMPOTENCY_KEY"
    assert len(expense_db.settlements) == 0


async def test_a_255_character_key_is_accepted(
    client, sample_group, auth_headers_user_b, user_a, user_b, debt
):
    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000, key="k" * 255)
    assert resp.status_code == 201, resp.text


async def test_a_retry_whose_stored_response_is_unreadable_is_answered_from_the_settlement(
    client, sample_group, auth_headers_user_b, user_a, user_b, expense_db, debt
):
    first = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=25000, key="pay-1")
    assert first.status_code == 201, first.text
    (record,) = expense_db.idempotency_records.values()
    record.response_body = "{not json"

    retry = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=25000, key="pay-1")

    assert retry.status_code == 201, retry.text
    assert retry.headers.get("x-idempotent-replay") == "true"
    assert retry.json()["id"] == first.json()["id"]
    assert retry.json()["amount_paise"] == 25000
    assert len(expense_db.settlements) == 1


# ---- a conflict at commit time ------------------------------------------------------------


def _commit_fails_once(fake_session, monkeypatch, before_raise=None):
    real_commit = fake_session.commit
    state = {"failed": False}

    async def commit():
        if not state["failed"]:
            state["failed"] = True
            if before_raise is not None:
                before_raise()
            raise IntegrityError("unique constraint", params={}, orig=Exception())
        await real_commit()

    monkeypatch.setattr(fake_session, "commit", commit)


async def test_a_conflict_without_a_key_is_reported_and_nothing_is_saved(
    client, sample_group, auth_headers_user_b, user_a, user_b, fake_session, expense_db, debt, monkeypatch
):
    audits_before = len(expense_db.audit_events)
    _commit_fails_once(fake_session, monkeypatch)

    resp = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000)

    assert resp.status_code == 400
    assert resp.json()["code"] == "INTEGRITY_ERROR"
    assert len(expense_db.settlements) == 0
    assert len(expense_db.audit_events) == audits_before


async def test_a_concurrent_retry_with_the_same_key_gets_the_winners_response(
    client, sample_group, auth_headers_user_b, user_a, user_b, fake_session, expense_db, debt, monkeypatch
):
    winner = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000, key="race")
    assert winner.status_code == 201, winner.text
    stored = dict(expense_db.idempotency_records)

    # The retry does not see the winner's record yet, then hits the unique key at commit.
    expense_db.idempotency_records.clear()
    _commit_fails_once(fake_session, monkeypatch, before_raise=lambda: expense_db.idempotency_records.update(stored))

    retry = await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000, key="race")

    assert retry.status_code == 201, retry.text
    assert retry.headers.get("x-idempotent-replay") == "true"
    assert retry.json()["id"] == winner.json()["id"]
    assert len(expense_db.settlements) == 1


async def test_any_other_commit_failure_rolls_back_and_is_raised(
    client, sample_group, auth_headers_user_b, user_a, user_b, fake_session, expense_db, debt, monkeypatch
):
    rolled_back: list[bool] = []
    real_rollback = fake_session.rollback

    async def commit():
        raise RuntimeError("connection reset")

    async def rollback():
        rolled_back.append(True)
        await real_rollback()

    monkeypatch.setattr(fake_session, "commit", commit)
    monkeypatch.setattr(fake_session, "rollback", rollback)

    with pytest.raises(RuntimeError, match="connection reset"):
        await settle(client, sample_group, auth_headers_user_b, user_b, user_a, amount_paise=1000)
    assert rolled_back == [True]
    assert len(expense_db.settlements) == 0
