"""Analytics shortcuts (US-24 / T-52): fixed periods, group access, bad input, no data, no login.

Uses the in-memory world from tests/test_analytics.py, so the routes, validation,
authorization and bucket filling are the real code. Today is fixed at
Wednesday 18 November 2026.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient

from app.api.v1.endpoints import analytics_tools
from app.core.database import get_db
from app.main import app
from app.models.group import GroupMemberStatus
from app.services import settlement_service
from tests.test_analytics import FOOD, GROCERIES, World, add_shared

TODAY = date(2026, 11, 18)
BASE = "/api/v1/analytics-tools"

# path -> the inclusive range it must use on 18 Nov 2026
SUMMARIES = {
    "daily-spending": (TODAY, TODAY),
    "weekly-spending": (date(2026, 11, 16), date(2026, 11, 22)),
    "monthly-spending": (date(2026, 11, 1), date(2026, 11, 30)),
    "total-spending": (TODAY - timedelta(days=730), TODAY),
}
# path -> (granularity, first day, number of buckets)
TRENDS = {
    "daily-trends": ("day", date(2026, 10, 20), 30),
    "weekly-trends": ("week", date(2026, 9, 2), 12),
    "monthly-trends": ("month", date(2025, 11, 1), 13),
}
ALL_PATHS = [*SUMMARIES, "group-spending", *TRENDS]


@pytest.fixture
def world(monkeypatch: pytest.MonkeyPatch) -> World:
    monkeypatch.setattr(analytics_tools, "today_in_kolkata", lambda: TODAY)
    monkeypatch.setattr(settlement_service, "today_in_kolkata", lambda: TODAY)
    return World()


@pytest.fixture
async def client(world: World):
    async def override_get_db():
        yield world.session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


async def get(client: AsyncClient, w: World, path: str, user: Any = None, **params: str) -> dict[str, Any]:
    resp = await client.get(f"{BASE}/{path}", params=params, headers=w.headers(user or w.alex))
    assert resp.status_code == 200, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# Fixed periods
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path", SUMMARIES)
async def test_each_summary_counts_the_first_and_last_day_and_nothing_outside(
    client: AsyncClient, world: World, path: str
) -> None:
    start, end = SUMMARIES[path]
    inside = {start: 100, end: 2000} if start != end else {start: 2100}
    for day, amount in inside.items():
        world.add_personal(world.alex, amount, FOOD, day)
    world.add_personal(world.alex, 40000, FOOD, start - timedelta(days=1))
    world.add_personal(world.alex, 500000, FOOD, end + timedelta(days=1))
    world.add_personal(world.alex, 7000000, FOOD, start, deleted=True)
    world.add_personal(world.blair, 80000000, FOOD, start)

    body = await get(client, world, path)
    assert (body["from_date"], body["to_date"]) == (start.isoformat(), end.isoformat())
    assert (body["share_paise"], body["cash_paid_paise"], body["expense_count"]) == (2100, 2100, len(inside))


@pytest.mark.parametrize("path", TRENDS)
async def test_each_trend_fills_every_bucket_up_to_today(client: AsyncClient, world: World, path: str) -> None:
    granularity, start, count = TRENDS[path]
    world.add_personal(world.alex, 1500, FOOD, start)
    world.add_personal(world.alex, 2500, FOOD, TODAY)
    world.add_personal(world.alex, 99900, FOOD, start - timedelta(days=1))

    body = await get(client, world, path)
    assert (body["granularity"], body["from_date"], body["to_date"]) == (granularity, start.isoformat(), TODAY.isoformat())
    shares = [bucket["share_paise"] for bucket in body["buckets"]]
    assert shares == [1500, *[0] * (count - 2), 2500]
    assert body["buckets"][-1]["cumulative_share_paise"] == body["total_share_paise"] == 4000


async def test_shared_expenses_count_your_share_and_what_you_paid(client: AsyncClient, world: World) -> None:
    await add_shared(client, world, world.alex, 300000, GROCERIES, TODAY)

    alex = await get(client, world, "daily-spending")
    assert (alex["share_paise"], alex["cash_paid_paise"], alex["owed_to_you_paise"]) == (100000, 300000, 200000)
    blair = await get(client, world, "daily-spending", world.blair)
    assert (blair["share_paise"], blair["cash_paid_paise"], blair["you_owe_paise"]) == (100000, 0, 100000)


# ---------------------------------------------------------------------------
# One group
# ---------------------------------------------------------------------------


async def test_group_spending_leaves_out_personal_expenses_and_uses_the_range(
    client: AsyncClient, world: World
) -> None:
    gid = str(world.group.id)
    await add_shared(client, world, world.alex, 300000, GROCERIES, TODAY)
    await add_shared(client, world, world.alex, 60000, GROCERIES, date(2026, 10, 5))
    world.add_personal(world.alex, 50000, FOOD, TODAY)

    this_month = await get(client, world, "group-spending", group_id=gid)
    assert (this_month["from_date"], this_month["to_date"]) == ("2026-11-01", "2026-11-18")
    assert (this_month["group_id"], this_month["share_paise"], this_month["expense_count"]) == (gid, 100000, 1)

    october = await get(client, world, "group-spending", group_id=gid, **{"from": "2026-10-01", "to": "2026-10-31"})
    assert (october["share_paise"], october["expense_count"]) == (20000, 1)


async def test_group_spending_gives_strangers_the_same_404_as_a_missing_group(
    client: AsyncClient, world: World
) -> None:
    await add_shared(client, world, world.alex, 300000, GROCERIES, TODAY)
    answers = []
    for group_id in (world.group.id, uuid.uuid4()):
        resp = await client.get(
            f"{BASE}/group-spending", params={"group_id": str(group_id)}, headers=world.headers(world.stranger)
        )
        assert resp.status_code == 404
        answers.append(resp.json()["code"])
    assert answers == ["GROUP_NOT_FOUND", "GROUP_NOT_FOUND"]


async def test_a_member_who_left_still_sees_their_own_history(client: AsyncClient, world: World) -> None:
    await add_shared(client, world, world.alex, 300000, GROCERIES, TODAY)
    world.db.group_members[(world.group.id, world.casey.id)].status = GroupMemberStatus.LEFT.value
    casey = await get(client, world, "group-spending", world.casey, group_id=str(world.group.id))
    assert casey["share_paise"] == 100000


# ---------------------------------------------------------------------------
# Bad input, no data, no login
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "params",
    [
        {},  # the group is required
        {"group_id": "not-a-uuid"},
        {"group_id": str(uuid.uuid4()), "from": "2026-13-01"},
        {"group_id": str(uuid.uuid4()), "to": "yesterday"},
    ],
)
async def test_unreadable_group_parameters_get_422(client: AsyncClient, world: World, params: dict[str, str]) -> None:
    resp = await client.get(f"{BASE}/group-spending", params=params, headers=world.headers(world.alex))
    assert (resp.status_code, resp.json()["code"]) == (422, "VALIDATION_ERROR")
    assert world.session.analytics_sql == []


@pytest.mark.parametrize(
    ("start", "end", "code"),
    [("2026-11-20", "2026-11-01", "INVALID_RANGE"), ("2024-01-01", "2026-01-01", "RANGE_TOO_LARGE")],
)
async def test_reversed_or_too_long_ranges_get_400(
    client: AsyncClient, world: World, start: str, end: str, code: str
) -> None:
    resp = await client.get(
        f"{BASE}/group-spending",
        params={"group_id": str(world.group.id), "from": start, "to": end},
        headers=world.headers(world.alex),
    )
    assert (resp.status_code, resp.json()["code"]) == (400, code)
    assert world.session.analytics_sql == []


@pytest.mark.parametrize("path", [*SUMMARIES, "group-spending"])
async def test_summaries_without_expenses_are_all_zero(client: AsyncClient, world: World, path: str) -> None:
    params = {"group_id": str(world.group.id)} if path == "group-spending" else {}
    body = await get(client, world, path, world.blair, **params)
    amounts = ("share_paise", "cash_paid_paise", "expense_count", "owed_to_you_paise", "you_owe_paise")
    assert [body[name] for name in amounts] == [0] * 5


@pytest.mark.parametrize("path", TRENDS)
async def test_trends_without_expenses_are_empty_buckets(client: AsyncClient, world: World, path: str) -> None:
    body = await get(client, world, path, world.blair)
    assert [bucket["share_paise"] for bucket in body["buckets"]] == [0] * TRENDS[path][2]
    assert (body["total_share_paise"], body["total_cash_paid_paise"]) == (0, 0)


@pytest.mark.parametrize("path", ALL_PATHS)
@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer not-a-token"}], ids=["no-login", "bad-token"])
async def test_every_shortcut_needs_a_login(
    client: AsyncClient, world: World, path: str, headers: dict[str, str]
) -> None:
    resp = await client.get(f"{BASE}/{path}", params={"group_id": str(world.group.id)}, headers=headers)
    assert resp.status_code == 401
    assert world.session.analytics_sql == []
