"""Archived groups stay readable for their members (US-21, B15) on real PostgreSQL.

After an admin archives a group it leaves the normal list and every write is still
refused (404 GROUP_NOT_FOUND, as before), but active members can list it with
GET /api/v1/groups?archived=true and read its details, expenses, balances, settlements
and history. Strangers get 404 for all of it, so an archived group's existence never leaks.

SKIPPED when no local PostgreSQL is reachable (same rules as the other *_pg tests).
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import func, select

from app.models.expense import AuditEvent, Expense
from app.models.group import Group, GroupInvitation, GroupMember
from app.models.settlement import Settlement
from tests.test_group_settings_pg import add_user, api, bearer, pg, real_store  # noqa: F401 - fixtures


async def _archived_world(real_store: dict[str, Any], api) -> dict[str, Any]:  # noqa: F811
    """Flat Expenses with one equal-split expense and one settlement, then archived by Alex."""
    alex, blair, casey = real_store["world"]["users"]
    group, cat = real_store["world"]["group"], real_store["world"]["category"]
    base = f"/api/v1/groups/{group.id}"
    created = await api.post(f"{base}/expenses", headers=bearer(alex), json={
        "amount_paise": 300000, "description": "Groceries", "category_id": str(cat.id), "split_mode": "equal",
    })
    assert created.status_code == 201, created.text
    settled = await api.post(f"{base}/settlements", headers=bearer(blair), json={
        "payer_id": str(blair.id), "payee_id": str(alex.id), "amount_paise": 50000,
    })
    assert settled.status_code == 201, settled.text
    code = await api.post(f"{base}/join-code", headers=bearer(alex))
    assert code.status_code in (200, 201), code.text
    archived = await api.post(f"{base}/archive", headers=bearer(alex))
    assert archived.status_code == 200, archived.text
    return {"base": base, "group": group, "expense": created.json(), "join_code": code.json()["code"],
            "alex": alex, "blair": blair, "casey": casey, "category": cat}


async def _snapshot(real_store: dict[str, Any], group_id) -> dict[str, Any]:
    async with real_store["sessions"]() as s:
        group = await s.get(Group, group_id)

        async def n(model: Any, *where: Any) -> int:
            return int((await s.execute(select(func.count()).select_from(model).where(*where))).scalar_one())

        return {
            "name": group.name,
            "archived_at": group.archived_at,
            "expenses": await n(Expense, Expense.group_id == group_id, Expense.deleted_at.is_(None)),
            "settlements": await n(Settlement, Settlement.group_id == group_id),
            "members": sorted((m.user_id, m.role, m.status) for m in (await s.execute(
                select(GroupMember).where(GroupMember.group_id == group_id))).scalars().all()),
            "invitations": await n(GroupInvitation, GroupInvitation.group_id == group_id),
            "audit": await n(AuditEvent),
        }


async def test_archived_group_moves_from_the_normal_list_to_the_archived_list(real_store, api):  # noqa: F811
    w = await _archived_world(real_store, api)
    for user in (w["alex"], w["blair"]):
        live = await api.get("/api/v1/groups", headers=bearer(user))
        assert live.status_code == 200
        assert str(w["group"].id) not in {g["id"] for g in live.json()}

        archived = await api.get("/api/v1/groups?archived=true", headers=bearer(user))
        assert archived.status_code == 200, archived.text
        (item,) = archived.json()
        assert item["id"] == str(w["group"].id)
        assert item["name"] == "Flat Expenses"
        assert item["memberCount"] == 3
        assert item["archivedAt"] is not None

    stranger = await add_user(real_store, "dev")
    assert (await api.get("/api/v1/groups?archived=true", headers=bearer(stranger))).json() == []
    # A live group never shows up in the archived list.
    fresh = await api.post("/api/v1/groups", headers=bearer(w["alex"]), json={"name": "Goa trip", "type": "trip"})
    assert fresh.status_code == 201, fresh.text
    names = {g["name"] for g in (await api.get("/api/v1/groups?archived=true", headers=bearer(w["alex"]))).json()}
    assert names == {"Flat Expenses"}
    live_item = next(g for g in (await api.get("/api/v1/groups", headers=bearer(w["alex"]))).json())
    assert live_item["archivedAt"] is None


async def test_members_can_read_an_archived_group_and_its_history(real_store, api):  # noqa: F811
    w = await _archived_world(real_store, api)
    base, blair = w["base"], w["blair"]

    details = await api.get(base, headers=bearer(blair))
    assert details.status_code == 200, details.text
    assert details.json()["archivedAt"] is not None
    assert len(details.json()["members"]) == 3

    expenses = await api.get(f"{base}/expenses", headers=bearer(blair))
    assert expenses.status_code == 200, expenses.text
    assert [e["description"] for e in expenses.json()] == ["Groceries"]

    one = await api.get(f"{base}/expenses/{w['expense']['id']}", headers=bearer(blair))
    assert one.status_code == 200, one.text

    balances = await api.get(f"{base}/balances", headers=bearer(blair))
    assert balances.status_code == 200, balances.text
    positions = balances.json()["net_positions"]
    # 3000 split three ways, Blair then paid back 500: Alex +1500, Blair -500, Casey -1000.
    assert positions == {str(w["alex"].id): 150000, str(blair.id): -50000, str(w["casey"].id): -100000}

    simplified = await api.get(f"{base}/balances/simplified", headers=bearer(blair))
    assert simplified.status_code == 200, simplified.text
    assert simplified.json()["total_amount_paise"] == 150000

    settlements = await api.get(f"{base}/settlements", headers=bearer(blair))
    assert settlements.status_code == 200, settlements.text
    assert [s["amount_paise"] for s in settlements.json()] == [50000]

    history = await api.get(f"{base}/history", headers=bearer(blair))
    assert history.status_code == 200, history.text


async def test_strangers_get_404_for_every_read_of_an_archived_group(real_store, api):  # noqa: F811
    w = await _archived_world(real_store, api)
    base = w["base"]
    stranger = await add_user(real_store, "dev")
    for path in ("", "/expenses", f"/expenses/{w['expense']['id']}", "/balances", "/balances/simplified",
                 "/settlements", "/history"):
        res = await api.get(f"{base}{path}", headers=bearer(stranger))
        assert res.status_code == 404, (path, res.text)
        assert res.json()["code"] in {"GROUP_NOT_FOUND", "NOT_FOUND"}, path


async def test_every_write_on_an_archived_group_is_refused_and_changes_nothing(real_store, api):  # noqa: F811
    w = await _archived_world(real_store, api)
    base, alex, blair, cat = w["base"], w["alex"], w["blair"], w["category"]
    expense_id, version = w["expense"]["id"], w["expense"]["version"]
    newcomer = await add_user(real_store, "erin")
    before = await _snapshot(real_store, w["group"].id)

    writes = [
        ("add expense", api.post(f"{base}/expenses", headers=bearer(blair), json={
            "amount_paise": 1000, "description": "Milk", "category_id": str(cat.id), "split_mode": "equal"})),
        ("edit expense", api.patch(f"{base}/expenses/{expense_id}", headers=bearer(alex),
                                   json={"description": "Changed", "version": version})),
        ("delete expense", api.delete(f"{base}/expenses/{expense_id}?version={version}", headers=bearer(alex))),
        ("settle", api.post(f"{base}/settlements", headers=bearer(blair), json={
            "payer_id": str(blair.id), "payee_id": str(alex.id), "amount_paise": 1000})),
        ("join", api.post("/api/v1/groups/join", headers=bearer(newcomer), json={"code": w["join_code"]})),
        ("invite", api.post(f"{base}/invitations", headers=bearer(alex), json={"user_id": str(newcomer.id)})),
        ("new join code", api.post(f"{base}/join-code", headers=bearer(alex))),
        ("rename", api.patch(base, headers=bearer(alex), json={"name": "New name"})),
        ("role", api.patch(f"{base}/members/{blair.id}", headers=bearer(alex), json={"role": "admin"})),
        ("leave", api.delete(f"{base}/members/{blair.id}", headers=bearer(blair))),
        ("archive again", api.post(f"{base}/archive", headers=bearer(alex))),
        ("delete group", api.delete(base, headers=bearer(alex))),
    ]
    for name, request in writes:
        res = await request
        assert res.status_code == 404, (name, res.status_code, res.text)
        assert res.json()["code"] == "GROUP_NOT_FOUND", (name, res.text)

    assert await _snapshot(real_store, w["group"].id) == before
