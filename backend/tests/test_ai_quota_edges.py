"""Daily AI limits (S2-AI-01) at the edges: the last call, midnight UTC, other users, a failing database.

The counting queries run for real against an in-memory SQLite database, with a
fixed clock, so the day boundary and the two-minute rule are checked exactly.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.ai import quota
from app.ai.quota import AIQuotaService, check_quota, get_quota_service, log_ai_usage
from app.core.config import settings
from app.models.ai_usage_log import AIUsageLog

MIDNIGHT = datetime(2026, 11, 24, tzinfo=UTC)
NOON = MIDNIGHT + timedelta(hours=12)
LIMIT = 3
ALEX, BLAIR = uuid.uuid4(), uuid.uuid4()


class SqliteSession:
    """The few AsyncSession methods the quota code uses, over a real SQLite session."""

    def __init__(self, session: Session) -> None:
        self._session = session
        self.bind: Any = None
        self.rollbacks = 0

    async def __aenter__(self) -> SqliteSession:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None

    def add(self, row: Any) -> None:
        self._session.add(row)

    async def execute(self, statement: Any, params: Any = None) -> Any:
        return self._session.execute(statement, params).freeze()()  # fully read, as AsyncSession does

    async def commit(self) -> None:
        self._session.commit()

    async def refresh(self, row: Any) -> None:
        self._session.refresh(row)

    async def rollback(self) -> None:
        self.rollbacks += 1
        self._session.rollback()

    def rows(self) -> list[AIUsageLog]:
        self._session.expire_all()
        return list(self._session.scalars(select(AIUsageLog).order_by(AIUsageLog.created_at)))

    def use(self, when: datetime, user: uuid.UUID = ALEX, feature: str = "ask", status: str = "success") -> None:
        self._session.add(
            AIUsageLog(user_id=user, feature=feature, provider="groq", model="m", status=status, created_at=when)
        )
        self._session.commit()


class BrokenSession:
    """Every statement and commit fails, as when the database is down."""

    def __init__(self, rollback_fails: bool = False) -> None:
        self.rollback_fails = rollback_fails
        self.rollbacks = 0

    @staticmethod
    def _down() -> OperationalError:
        return OperationalError("statement", {}, Exception("database is down"))

    def add(self, _row: Any) -> None:
        return None

    async def execute(self, *_args: Any) -> Any:
        raise self._down()

    async def commit(self) -> None:
        raise self._down()

    async def rollback(self) -> None:
        self.rollbacks += 1
        if self.rollback_fails:
            raise self._down()


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    state = SimpleNamespace(now=NOON)

    class FixedDatetime(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> datetime:  # type: ignore[override]
            return state.now

    monkeypatch.setattr(quota, "datetime", FixedDatetime)
    return state


@pytest.fixture
def db(clock: SimpleNamespace, monkeypatch: pytest.MonkeyPatch) -> Iterator[SqliteSession]:
    monkeypatch.setattr(settings, "AI_QUOTA_ASK_DAILY", LIMIT)
    # Rows the service writes get the fixed time too.
    monkeypatch.setattr(AIUsageLog.__table__.c.created_at.default, "arg", lambda _ctx: clock.now)
    engine = create_engine("sqlite://")
    AIUsageLog.__table__.create(engine)
    with Session(engine, expire_on_commit=False) as session:
        yield SqliteSession(session)
    engine.dispose()


@pytest.fixture
def own_sessions(db: SqliteSession, monkeypatch: pytest.MonkeyPatch) -> SqliteSession:
    """The sessions the quota code opens itself when the caller passes none."""
    monkeypatch.setattr("app.core.database.AsyncSessionLocal", lambda: db)
    return db


@pytest.fixture
def no_database(monkeypatch: pytest.MonkeyPatch) -> None:
    def unreachable() -> Any:
        raise OSError("connection refused")

    monkeypatch.setattr("app.core.database.AsyncSessionLocal", unreachable)


# ---------------------------------------------------------------------------
# Reaching the limit
# ---------------------------------------------------------------------------


async def test_the_last_call_is_allowed_and_the_next_one_is_refused(db: Any) -> None:
    service = AIQuotaService()
    left = []
    for _ in range(LIMIT):
        async with service.reserve(ALEX, "ask", db=db) as slot:
            assert slot.allowed and slot.is_ai_enabled and slot.reason is None
            left.append((slot.used_today, slot.remaining, slot.daily_limit))
            await slot.finalize(status="success", db=db)
    assert left == [(0, 2, 3), (1, 1, 3), (2, 0, 3)]

    entered = False
    with pytest.raises(HTTPException) as refused:
        async with service.reserve(ALEX, "ask", db=db):
            entered = True
    assert refused.value.status_code == 429
    assert refused.value.detail["code"] == "AI_QUOTA_EXCEEDED"
    assert not entered
    assert [row.status for row in db.rows()] == ["success"] * LIMIT  # the refused call left no row


async def test_a_refusal_can_be_returned_instead_of_raised(db: Any) -> None:
    for _ in range(LIMIT):
        db.use(NOON)
    async with AIQuotaService().reserve(ALEX, "ask", db=db, raise_on_exceeded=False) as slot:
        assert (slot.allowed, slot.remaining, slot.reason) == (False, 0, "QUOTA_EXCEEDED")
        assert await slot.finalize(status="success", db=db) is None  # nothing was reserved
    assert len(db.rows()) == LIMIT


async def test_failed_calls_do_not_use_up_the_limit(db: Any) -> None:
    for _ in range(LIMIT + 2):
        db.use(NOON, status="error")
    assert (await AIQuotaService().check_quota(ALEX, "ask", db=db)).remaining == LIMIT


async def test_a_limit_lowered_below_todays_use_never_goes_negative(db: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    for _ in range(LIMIT):
        db.use(NOON)
    monkeypatch.setattr(settings, "AI_QUOTA_ASK_DAILY", 1)
    status = await AIQuotaService().check_quota(ALEX, "ask", db=db, raise_on_exceeded=False)
    assert (status.allowed, status.used_today, status.remaining) == (False, LIMIT, 0)


async def test_when_ai_is_switched_off_nothing_is_reserved(db: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "AI_ENABLED", False)
    async with AIQuotaService().reserve(ALEX, "ask", db=db) as slot:
        assert (slot.allowed, slot.is_ai_enabled, slot.reason) == (False, False, "AI_DISABLED")
    assert db.rows() == []


# ---------------------------------------------------------------------------
# The day boundary and abandoned calls
# ---------------------------------------------------------------------------


async def test_the_limit_resets_exactly_at_midnight_utc(db: Any, clock: SimpleNamespace) -> None:
    service = AIQuotaService()
    clock.now = MIDNIGHT - timedelta(seconds=1)
    for _ in range(LIMIT):
        db.use(clock.now)
    assert (await service.check_quota(ALEX, "ask", db=db, raise_on_exceeded=False)).allowed is False

    clock.now = MIDNIGHT
    assert (await service.check_quota(ALEX, "ask", db=db)).remaining == LIMIT

    db.use(MIDNIGHT)  # a call at 00:00:00 belongs to the new day
    assert (await service.check_quota(ALEX, "ask", db=db)).remaining == LIMIT - 1


@pytest.mark.parametrize(("age_seconds", "remaining"), [(119, LIMIT - 1), (120, LIMIT - 1), (121, LIMIT)])
async def test_a_call_in_progress_holds_its_place_for_two_minutes(db: Any, age_seconds: int, remaining: int) -> None:
    db.use(NOON - timedelta(seconds=age_seconds), status="pending")
    assert (await AIQuotaService().check_quota(ALEX, "ask", db=db)).remaining == remaining


async def test_calls_in_progress_are_only_counted_when_asked(db: Any) -> None:
    db.use(NOON, status="pending")
    service = AIQuotaService()
    assert await service.get_usage_count(db, ALEX, "ask") == 0
    assert await service.get_usage_count(db, ALEX, "ask", include_pending=True) == 1


# ---------------------------------------------------------------------------
# Users and features are separate
# ---------------------------------------------------------------------------


async def test_one_users_limit_does_not_touch_another_user_or_feature(db: Any) -> None:
    service = AIQuotaService()
    for _ in range(LIMIT):
        db.use(NOON, user=ALEX)

    with pytest.raises(HTTPException):
        async with service.reserve(ALEX, "ask", db=db):
            pass
    async with service.reserve(BLAIR, "ask", db=db) as slot:
        assert (slot.allowed, slot.used_today) == (True, 0)
    async with service.reserve(ALEX, "receipt", db=db) as slot:
        assert (slot.allowed, slot.used_today) == (True, 0)


# ---------------------------------------------------------------------------
# Finishing a reservation
# ---------------------------------------------------------------------------


async def test_finishing_fills_in_the_reserved_row(db: Any) -> None:
    async with AIQuotaService().reserve(ALEX, "ask", db=db, provider="groq", model="test-model") as slot:
        [row] = db.rows()
        assert (row.id, row.status, row.model) == (slot.reservation_id, "pending", "test-model")
        await slot.finalize(status="error", prompt_tokens=20, completion_tokens=5, error_message="x" * 1500)

    [row] = db.rows()
    assert (row.status, row.total_tokens, len(row.error_message)) == ("error", 25, 1000)


async def test_an_unknown_status_is_rejected_and_changes_nothing(db: Any) -> None:
    async with AIQuotaService().reserve(ALEX, "ask", db=db) as slot:
        with pytest.raises(ValueError, match="Invalid status"):
            await slot.finalize(status="finished", db=db)
        assert [row.status for row in db.rows()] == ["pending"]


async def test_unknown_features_are_rejected_everywhere(db: Any) -> None:
    service = AIQuotaService()
    with pytest.raises(ValueError, match="Unknown AI feature"):
        await service.get_usage_count(db, ALEX, "poetry")
    with pytest.raises(ValueError, match="Unknown AI feature"):
        await service.check_quota(ALEX, "poetry", db=db)
    with pytest.raises(ValueError, match="Unknown AI feature"):
        async with service.reserve(ALEX, "poetry", db=db):
            pass
    assert db.rows() == []


# ---------------------------------------------------------------------------
# PostgreSQL lock shared by all workers
# ---------------------------------------------------------------------------


async def test_on_postgresql_the_count_is_taken_under_a_lock_for_that_user_feature_and_day(
    db: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    statements: list[tuple[str, Any]] = []
    run = db.execute

    async def execute(statement: Any, params: Any = None) -> Any:
        statements.append((str(statement), params))
        return None if "pg_advisory_xact_lock" in str(statement) else await run(statement, params)

    monkeypatch.setattr(db, "execute", execute)
    db.bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    async with AIQuotaService().reserve(ALEX, "ask", db=db) as slot:
        assert slot.allowed
        await slot.finalize()

    assert "pg_advisory_xact_lock" in statements[0][0]
    assert statements[0][1] == {"lock_key": f"ai_quota:{ALEX}:ask:2026-11-24"}
    assert "count" in statements[1][0].lower()


# ---------------------------------------------------------------------------
# A failing database never breaks the request
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("rollback_fails", [False, True])
async def test_with_a_broken_session_the_call_still_goes_ahead(clock: Any, rollback_fails: bool) -> None:
    broken: Any = BrokenSession(rollback_fails)
    broken.bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))
    service = AIQuotaService()

    async with service.reserve(ALEX, "ask", db=broken) as slot:
        assert (slot.allowed, slot.used_today) == (True, 0)
    # The lock, the count and the new row each failed, and each was rolled back.
    assert broken.rollbacks == 3


async def test_a_row_that_cannot_be_finished_is_rolled_back(db: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    broken: Any = BrokenSession()
    async with AIQuotaService().reserve(ALEX, "ask", db=db) as slot:
        assert await slot.finalize(status="success", db=broken) is None
    assert broken.rollbacks == 1
    assert [row.status for row in db.rows()] == ["pending"]  # it stops counting after two minutes


async def test_without_any_database_the_call_still_goes_ahead(clock: Any, no_database: None) -> None:
    service = AIQuotaService()
    assert (await service.check_quota(ALEX, "ask")).used_today == 0
    assert await log_ai_usage(ALEX, "ask", "groq", "m") is None
    assert await quota._finalize_reservation(uuid.uuid4(), "success") is None


# ---------------------------------------------------------------------------
# When the caller passes no session
# ---------------------------------------------------------------------------


async def test_without_a_session_the_service_opens_its_own(own_sessions: SqliteSession) -> None:
    saved = await log_ai_usage(ALEX, "ask", "groq", "m", prompt_tokens=4, completion_tokens=6, error_message="e" * 1200)
    assert saved is not None
    assert (saved.total_tokens, len(saved.error_message or "")) == (10, 1000)
    assert (await AIQuotaService().check_quota(ALEX, "ask")).remaining == LIMIT - 1

    finished = await quota._finalize_reservation(saved.id, "error", error_message="gave up")
    assert finished is not None
    assert [(row.status, row.error_message) for row in own_sessions.rows()] == [("error", "gave up")]
    assert (await AIQuotaService().check_quota(ALEX, "ask")).remaining == LIMIT


async def test_calls_running_at_once_in_this_process_share_the_limit(own_sessions: SqliteSession) -> None:
    service = AIQuotaService()
    async with service.reserve(ALEX, "ask") as first, service.reserve(ALEX, "ask") as second:
        assert (first.remaining, second.remaining) == (2, 1)
        async with service.reserve(ALEX, "ask") as third:
            assert (third.allowed, third.remaining) == (True, 0)
            with pytest.raises(HTTPException):
                async with service.reserve(ALEX, "ask"):
                    pass
        assert (await service.check_quota(ALEX, "ask")).remaining == 1  # the third place is free again
    assert (await service.check_quota(ALEX, "ask")).remaining == LIMIT


async def test_the_shared_service_can_forget_calls_in_progress(own_sessions: SqliteSession) -> None:
    service = get_quota_service()
    service.clear_in_memory_reservations()
    async with service.reserve(ALEX, "ask"):
        assert (await check_quota(ALEX, "ask")).remaining == LIMIT - 1
        service.clear_in_memory_reservations()
        assert (await check_quota(ALEX, "ask")).remaining == LIMIT
