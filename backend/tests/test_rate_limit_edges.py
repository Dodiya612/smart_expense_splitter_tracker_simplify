"""Edges of the legacy account-only login limiter (app/core/rate_limit.py).

The exact limit (one below passes, at the limit is refused), the window ending, naive
timestamps, separate keys, the Retry-After value, and database errors (swallowed, rolled
back) - against a small in-memory session.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException

from app.core.rate_limit import check_login_rate_limit, record_failed_login_attempt, reset_login_rate_limit
from app.models.rate_limit import LoginRateLimit

pytestmark = pytest.mark.anyio

WINDOW = 900
LIMIT = 5


class _Result:
    def __init__(self, row):
        self._row = row

    def scalar_one_or_none(self):
        return self._row


class FakeSession:
    """Holds LoginRateLimit rows by key; can be told to fail every query."""

    def __init__(self, fail: bool = False):
        self.rows: dict[str, LoginRateLimit] = {}
        self.pending: list[LoginRateLimit] = []
        self.fail = fail
        self.commits = 0
        self.rollbacks = 0

    async def execute(self, stmt):
        if self.fail:
            raise RuntimeError("database unavailable")
        key = stmt.compile().params["key_1"]
        return _Result(self.rows.get(key))

    def add(self, row):
        self.pending.append(row)

    async def delete(self, row):
        self.rows.pop(row.key, None)

    async def commit(self):
        for row in self.pending:
            self.rows[row.key] = row
        self.pending.clear()
        self.commits += 1

    async def rollback(self):
        self.pending.clear()
        self.rollbacks += 1


def row(key: str, attempts: int, seconds_ago: float, naive: bool = False) -> LoginRateLimit:
    at = datetime.now(UTC) - timedelta(seconds=seconds_ago)
    return LoginRateLimit(key=key, attempts=attempts, last_attempt_at=at.replace(tzinfo=None) if naive else at)


async def check(db, key="a@example.com"):
    await check_login_rate_limit(db, key, max_attempts=LIMIT, window_seconds=WINDOW)


# ---- check_login_rate_limit ---------------------------------------------------------------


async def test_a_key_with_no_failures_is_allowed():
    await check(FakeSession())


async def test_one_below_the_limit_passes_and_at_the_limit_is_refused_with_retry_after():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", LIMIT - 1, seconds_ago=60)
    await check(db)

    db.rows["a@example.com"] = row("a@example.com", LIMIT, seconds_ago=60)
    with pytest.raises(HTTPException) as err:
        await check(db)
    assert err.value.status_code == 429
    assert err.value.detail["code"] == "RATE_LIMIT_EXCEEDED"
    retry_after = int(err.value.headers["Retry-After"])
    assert WINDOW - 62 <= retry_after <= WINDOW - 59


async def test_retry_after_is_never_below_one_second():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", LIMIT, seconds_ago=WINDOW - 0.2)
    with pytest.raises(HTTPException) as err:
        await check(db)
    assert err.value.headers["Retry-After"] == "1"


async def test_a_finished_window_resets_the_counter_without_committing():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", LIMIT + 3, seconds_ago=WINDOW)
    await check(db)  # exactly at the end of the window: allowed again
    assert db.rows["a@example.com"].attempts == 0
    assert db.commits == 0  # saved by the caller's own commit


async def test_a_naive_timestamp_is_read_as_utc():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", LIMIT, seconds_ago=30, naive=True)
    with pytest.raises(HTTPException):
        await check(db)
    db.rows["a@example.com"] = row("a@example.com", LIMIT, seconds_ago=WINDOW + 5, naive=True)
    await check(db)


async def test_one_blocked_key_does_not_block_another():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", LIMIT, seconds_ago=10)
    await check(db, key="b@example.com")
    with pytest.raises(HTTPException):
        await check(db, key="a@example.com")


async def test_a_database_error_while_checking_is_swallowed():
    await check(FakeSession(fail=True))  # the login goes on; the error is only logged


# ---- record_failed_login_attempt ----------------------------------------------------------


async def test_failures_count_up_inside_the_window_and_restart_after_it():
    db = FakeSession()
    for expected in (1, 2, 3):
        await record_failed_login_attempt(db, "a@example.com", window_seconds=WINDOW)
        assert db.rows["a@example.com"].attempts == expected

    db.rows["a@example.com"].last_attempt_at = datetime.now(UTC) - timedelta(seconds=WINDOW + 1)
    await record_failed_login_attempt(db, "a@example.com", window_seconds=WINDOW)
    assert db.rows["a@example.com"].attempts == 1


async def test_the_limit_is_reached_after_exactly_max_failures():
    db = FakeSession()
    for _ in range(LIMIT - 1):
        await record_failed_login_attempt(db, "a@example.com", window_seconds=WINDOW)
    await check(db)
    await record_failed_login_attempt(db, "a@example.com", window_seconds=WINDOW)
    with pytest.raises(HTTPException):
        await check(db)


async def test_a_database_error_while_recording_is_rolled_back_not_raised():
    db = FakeSession(fail=True)
    await record_failed_login_attempt(db, "a@example.com", window_seconds=WINDOW)
    assert db.rollbacks == 1
    assert db.rows == {}


# ---- reset_login_rate_limit ---------------------------------------------------------------


async def test_reset_removes_only_that_key():
    db = FakeSession()
    db.rows["a@example.com"] = row("a@example.com", 3, seconds_ago=5)
    db.rows["b@example.com"] = row("b@example.com", 2, seconds_ago=5)
    await reset_login_rate_limit(db, "a@example.com")
    assert set(db.rows) == {"b@example.com"}
    await reset_login_rate_limit(db, "nobody@example.com")  # nothing to remove
    assert set(db.rows) == {"b@example.com"}


async def test_a_database_error_while_resetting_is_rolled_back_not_raised():
    db = FakeSession(fail=True)
    await reset_login_rate_limit(db, "a@example.com")
    assert db.rollbacks == 1
