# ruff: noqa: F811
"""Edge cases for budgets (app/services/budget_service.py).

* Two creates racing: the duplicate check passes for both, the database's unique index
  stops the second one. Without an idempotency key that is a 409; with the same key the
  second request gets the first one's response.
* The post-commit threshold check: one user's failure is logged and does not stop the
  next user's alerts.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime

import pytest

from app.models.budget import Budget
from app.services import budget_service, idempotency, notifications
from app.services.budget_service import Announcement
from app.services.budget_service import _check_users as real_check_users  # before conftest replaces it
from tests.test_authorization import FakeAuthAsyncSession
from tests.test_authorization import (  # noqa: F401 - fixtures
    auth_db,
    client_auth,
    headers_a,
    token_a,
    user_a,
)


@pytest.fixture
def clock(monkeypatch):
    now = datetime(2025, 3, 5, 6, 30, tzinfo=UTC)  # Wednesday, 12:00 in Asia/Kolkata
    monkeypatch.setattr(budget_service, "_now", lambda: now)
    return now


@pytest.fixture
def duplicate_check_misses(monkeypatch):
    """The concurrent create has not committed yet when this request checks for duplicates.

    Production sessions use autoflush=False, so the unique index is hit at commit. The shared
    fake session writes pending rows on every execute(); keep new budgets pending until
    commit() here, as the real session does.
    """

    async def never_a_duplicate(*_args, **_kwargs):
        return False

    monkeypatch.setattr(budget_service, "_active_duplicate", never_a_duplicate)

    real_execute = FakeAuthAsyncSession.execute

    async def execute_without_flushing_budgets(self, stmt, *args, **kwargs):
        held = [obj for obj in self.pending if isinstance(obj, Budget)]
        self.pending = [obj for obj in self.pending if not isinstance(obj, Budget)]
        try:
            return await real_execute(self, stmt, *args, **kwargs)
        finally:
            self.pending = held + self.pending

    monkeypatch.setattr(FakeAuthAsyncSession, "execute", execute_without_flushing_budgets)


async def test_a_racing_create_without_a_key_is_refused_by_the_unique_index(
    client_auth, headers_a, auth_db, clock, duplicate_check_misses
):
    body = {"period": "monthly", "limitPaise": 50_000}
    first = await client_auth.post("/api/v1/budgets", json=body, headers=headers_a)
    assert first.status_code == 201, first.text

    second = await client_auth.post("/api/v1/budgets", json={**body, "limitPaise": 70_000}, headers=headers_a)

    assert second.status_code == 409
    assert second.json()["code"] == "BUDGET_EXISTS"
    assert len(auth_db.budgets) == 1
    (kept,) = auth_db.budgets.values()
    assert kept.limit_paise == 50_000


async def test_a_racing_retry_with_the_same_key_gets_the_first_response(
    client_auth, headers_a, auth_db, clock, duplicate_check_misses, monkeypatch
):
    body = {"period": "weekly", "limitPaise": 12_000}
    headers = {**headers_a, "Idempotency-Key": "race-1"}
    first = await client_auth.post("/api/v1/budgets", json=body, headers=headers)
    assert first.status_code == 201, first.text

    # The retry arrives before the first request's idempotency record is visible.
    real_prepare = idempotency.prepare

    async def prepare_without_replay(*args, **kwargs):
        key, hashed, _replay = await real_prepare(*args, **kwargs)
        return key, hashed, None

    monkeypatch.setattr(budget_service.idempotency, "prepare", prepare_without_replay)
    retry = await client_auth.post("/api/v1/budgets", json=body, headers=headers)

    assert retry.status_code == 201, retry.text
    assert retry.headers.get("X-Idempotent-Replay") == "true"
    assert retry.json()["data"]["id"] == first.json()["data"]["id"]
    assert len(auth_db.budgets) == 1


class _Session:
    def __init__(self, log: list[str]):
        self.log = log

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def commit(self):
        self.log.append("commit")


async def test_one_users_failing_check_does_not_stop_the_others(monkeypatch, caplog):
    broken, healthy = uuid.uuid4(), uuid.uuid4()
    budget_id = uuid.uuid4()
    log: list[str] = []
    emitted: list[tuple] = []

    async def record_alerts(_session, user_id, _today):
        if user_id == broken:
            raise RuntimeError("row lock timeout")
        return [Announcement(user_id, budget_id, 80, f"budget_threshold:{budget_id}:2025-03-01:80", {"percent": 80})]

    async def emit(user_id, kind, ref, dedupe_key, payload):
        emitted.append((user_id, kind, ref, dedupe_key, payload))

    monkeypatch.setattr(budget_service, "AsyncSessionLocal", lambda: _Session(log))
    monkeypatch.setattr(budget_service, "_record_alerts", record_alerts)
    monkeypatch.setattr(notifications, "emit", emit)

    with caplog.at_level(logging.ERROR, logger="app.budgets"):
        await real_check_users([broken, healthy])

    assert f"Budget check failed for user={broken} (RuntimeError)" in caplog.text
    assert "row lock timeout" not in caplog.text  # only the error type is logged
    assert log == ["commit"]  # only the healthy user's transaction committed
    assert emitted == [
        (healthy, "budget_warning", str(budget_id), f"budget_threshold:{budget_id}:2025-03-01:80", {"percent": 80})
    ]


async def test_a_reached_100_percent_threshold_is_announced_as_exceeded(monkeypatch):
    user_id, budget_id = uuid.uuid4(), uuid.uuid4()
    emitted: list[str] = []

    async def record_alerts(_session, uid, _today):
        return [Announcement(uid, budget_id, 100, "k100", {})]

    async def emit(_user_id, kind, *_rest):
        emitted.append(kind)

    monkeypatch.setattr(budget_service, "AsyncSessionLocal", lambda: _Session([]))
    monkeypatch.setattr(budget_service, "_record_alerts", record_alerts)
    monkeypatch.setattr(notifications, "emit", emit)

    await real_check_users([user_id])

    assert emitted == ["budget_exceeded"]
