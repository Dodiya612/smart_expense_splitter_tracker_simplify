"""Real-PostgreSQL tests for group settings (US-21 / T-59).

Rename, promote/demote co-admins, archive and delete, through the real endpoints and
the real notification store (unique dedupe key per user). Alex owns the seeded group
(admin), Blair and Casey are members.

SKIPPED when no local PostgreSQL is reachable (same rules and COINSCIOUS_TEST_PG_URL
setting as tests/test_transaction_integrity_pg.py: localhost only, never Supabase).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select

from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models.expense import AuditEvent, Expense
from app.models.group import Group, GroupMember, GroupMemberRole, GroupMemberStatus, GroupType
from app.models.notification import Notification
from app.models.user import User
from app.services import notifications
from tests import test_notifications_pg as notif_pg

pg = notif_pg.pg  # throwaway database fixture (skips cleanly without PostgreSQL)
real_store = notif_pg.real_store


def bearer(user: Any) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, email=user.email)}"}


@pytest.fixture
async def api(real_store) -> AsyncIterator[AsyncClient]:
    async def override_get_db() -> AsyncIterator[Any]:
        async with real_store["sessions"]() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        yield client
    app.dependency_overrides.clear()


async def notes(real_store: dict[str, Any], user_id: uuid.UUID, kind: str) -> list[Notification]:
    async with real_store["sessions"]() as s:
        result = await s.execute(
            select(Notification).where(Notification.user_id == user_id, Notification.kind == kind)
        )
        return list(result.scalars().all())


async def add_user(real_store: dict[str, Any], name: str) -> User:
    user = User(id=uuid.uuid4(), email=f"{name}-{uuid.uuid4().hex[:6]}@example.com", name=name.title(),
                hashed_password="x", is_active=True)
    async with real_store["sessions"]() as s:
        s.add(user)
        await s.commit()
    return user


async def history_actions(real_store: dict[str, Any], group_id: uuid.UUID) -> list[str]:
    async with real_store["sessions"]() as s:
        result = await s.execute(select(AuditEvent.action).where(AuditEvent.entity_id == group_id))
        return list(result.scalars().all())


# ---------------------------------------------------------------------------
# Rename / description
# ---------------------------------------------------------------------------


async def test_admin_renames_and_other_members_are_notified_once(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    group = real_store["world"]["group"]
    url = f"/api/v1/groups/{group.id}"

    resp = await api.patch(url, json={"name": "Flat 4B", "description": "  Rent and bills  "}, headers=bearer(alex))
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == "Flat 4B"
    assert resp.json()["description"] == "Rent and bills"

    for user in (blair, casey):
        (row,) = await notes(real_store, user.id, "group_updated")
        assert row.title == "Flat 4B renamed"
        assert row.body == "Alex renamed Flat Expenses to Flat 4B."
        assert row.group_id == group.id
    assert await notes(real_store, alex.id, "group_updated") == []  # never the actor

    # The same values again change nothing and notify nobody.
    again = await api.patch(url, json={"name": "Flat 4B", "description": "Rent and bills"}, headers=bearer(alex))
    assert again.status_code == 200
    assert len(await notes(real_store, blair.id, "group_updated")) == 1

    # A description-only change is a new event: one more notice each.
    desc = await api.patch(url, json={"description": ""}, headers=bearer(alex))
    assert desc.status_code == 200
    assert desc.json()["description"] is None
    rows = await notes(real_store, blair.id, "group_updated")
    assert len(rows) == 2
    assert any(r.body == "Alex updated the group details." for r in rows)

    assert (await history_actions(real_store, group.id)).count("group_updated") == 2
    history = await api.get(f"{url}/history", headers=bearer(blair))
    assert history.status_code == 200
    assert {h["action"] for h in history.json()} >= {"group_updated"}


async def test_rename_rules_member_403_stranger_404_and_validation(real_store, api):
    alex, blair, _ = real_store["world"]["users"]
    group = real_store["world"]["group"]
    url = f"/api/v1/groups/{group.id}"
    stranger = await add_user(real_store, "stranger")

    member = await api.patch(url, json={"name": "Mine now"}, headers=bearer(blair))
    assert member.status_code == 403
    assert member.json()["code"] == "INSUFFICIENT_PERMISSIONS"
    outsider = await api.patch(url, json={"name": "Mine now"}, headers=bearer(stranger))
    assert outsider.status_code == 404
    assert outsider.json()["code"] == "GROUP_NOT_FOUND"
    missing = await api.patch(f"/api/v1/groups/{uuid.uuid4()}", json={"name": "x"}, headers=bearer(alex))
    assert missing.status_code == 404

    assert (await api.patch(url, json={}, headers=bearer(alex))).json()["code"] == "NO_CHANGES"
    assert (await api.patch(url, json={"name": "   "}, headers=bearer(alex))).status_code == 422
    assert (await api.patch(url, json={"name": "x" * 101}, headers=bearer(alex))).status_code == 422
    assert (await api.patch(url, json={"name": None}, headers=bearer(alex))).json()["code"] == "INVALID_NAME"
    assert (await api.patch(url, json={"name": "Hi"})).status_code == 401

    async with real_store["sessions"]() as s:
        assert (await s.get(Group, group.id)).name == "Flat Expenses"  # nothing changed
    assert await notes(real_store, blair.id, "group_updated") == []


# ---------------------------------------------------------------------------
# Roles
# ---------------------------------------------------------------------------


async def test_promote_and_demote_with_notifications(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    group = real_store["world"]["group"]
    url = f"/api/v1/groups/{group.id}/members/{blair.id}"

    resp = await api.patch(url, json={"role": "admin"}, headers=bearer(alex))
    assert resp.status_code == 200, resp.text
    roles = {m["userId"]: m["role"] for m in resp.json()["members"]}
    assert roles[str(blair.id)] == "admin"
    (you,) = await notes(real_store, blair.id, "member_role_changed")
    assert you.body == "Alex made you a co-admin."
    (other,) = await notes(real_store, casey.id, "member_role_changed")
    assert other.body == "Alex made Blair a co-admin."
    assert await notes(real_store, alex.id, "member_role_changed") == []

    # Promoting an admin again is a no-op 200 with no new notice.
    same = await api.patch(url, json={"role": "admin"}, headers=bearer(alex))
    assert same.status_code == 200
    assert len(await notes(real_store, blair.id, "member_role_changed")) == 1

    # The new co-admin can manage settings too.
    rename = await api.patch(f"/api/v1/groups/{group.id}", json={"name": "Flat 4B"}, headers=bearer(blair))
    assert rename.status_code == 200

    demote = await api.patch(url, json={"role": "member"}, headers=bearer(alex))
    assert demote.status_code == 200
    rows = await notes(real_store, blair.id, "member_role_changed")
    assert len(rows) == 2
    assert any(r.body == "Alex changed your role to member." for r in rows)
    assert (await history_actions(real_store, group.id)).count("member_role_changed") == 2

    # Members cannot change roles; strangers do not see the group; unknown target -> 404.
    stranger = await add_user(real_store, "stranger")
    casey_url = f"/api/v1/groups/{group.id}/members/{casey.id}"
    assert (await api.patch(casey_url, json={"role": "admin"}, headers=bearer(blair))).status_code == 403
    assert (await api.patch(casey_url, json={"role": "admin"}, headers=bearer(stranger))).status_code == 404
    unknown = await api.patch(f"/api/v1/groups/{group.id}/members/{stranger.id}", json={"role": "admin"},
                              headers=bearer(alex))
    assert unknown.status_code == 404
    assert unknown.json()["code"] == "MEMBER_NOT_FOUND"
    assert (await api.patch(casey_url, json={"role": "owner"}, headers=bearer(alex))).status_code == 422


async def test_owner_is_never_demoted_and_one_admin_always_remains(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    group = real_store["world"]["group"]
    base = f"/api/v1/groups/{group.id}/members"

    # Owner cannot demote themselves (they are also the only admin).
    own = await api.patch(f"{base}/{alex.id}", json={"role": "member"}, headers=bearer(alex))
    assert own.status_code == 400
    assert own.json()["code"] == "CANNOT_DEMOTE_OWNER"
    # A co-admin cannot demote the owner either.
    await api.patch(f"{base}/{blair.id}", json={"role": "admin"}, headers=bearer(alex))
    by_coadmin = await api.patch(f"{base}/{alex.id}", json={"role": "member"}, headers=bearer(blair))
    assert by_coadmin.status_code == 400
    # A co-admin may step down while another admin remains.
    step_down = await api.patch(f"{base}/{blair.id}", json={"role": "member"}, headers=bearer(blair))
    assert step_down.status_code == 200

    # Even if the owner's row were ever not an admin, the last admin cannot step down.
    async with real_store["sessions"]() as s:
        owner_row = await s.get(GroupMember, (group.id, alex.id))
        owner_row.role = GroupMemberRole.MEMBER.value
        casey_row = await s.get(GroupMember, (group.id, casey.id))
        casey_row.role = GroupMemberRole.ADMIN.value
        await s.commit()
    last = await api.patch(f"{base}/{casey.id}", json={"role": "member"}, headers=bearer(casey))
    assert last.status_code == 409
    assert last.json()["code"] == "LAST_ADMIN"
    async with real_store["sessions"]() as s:
        admins = await s.execute(select(func.count()).select_from(GroupMember).where(
            GroupMember.group_id == group.id, GroupMember.role == "admin",
            GroupMember.status == GroupMemberStatus.ACTIVE.value))
        assert admins.scalar_one() == 1


# ---------------------------------------------------------------------------
# Archive
# ---------------------------------------------------------------------------


async def test_archive_hides_the_group_and_keeps_history(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    group, cat = real_store["world"]["group"], real_store["world"]["category"]
    created = await api.post(
        f"/api/v1/groups/{group.id}/expenses",
        json={"amount_paise": 300000, "description": "Groceries", "category_id": str(cat.id), "split_mode": "equal"},
        headers=bearer(alex),
    )
    assert created.status_code == 201, created.text

    assert (await api.post(f"/api/v1/groups/{group.id}/archive", headers=bearer(blair))).status_code == 403
    resp = await api.post(f"/api/v1/groups/{group.id}/archive", headers=bearer(alex))
    assert resp.status_code == 200, resp.text
    assert resp.json()["archivedAt"] is not None

    listed = await api.get("/api/v1/groups", headers=bearer(blair))
    assert listed.status_code == 200
    assert str(group.id) not in {g["id"] for g in listed.json()}
    # B15: members can still open an archived group read-only (tests/test_archived_groups_pg.py).
    opened = await api.get(f"/api/v1/groups/{group.id}", headers=bearer(blair))
    assert opened.status_code == 200 and opened.json()["archivedAt"] is not None
    assert (await api.post(f"/api/v1/groups/{group.id}/archive", headers=bearer(alex))).status_code == 404

    async with real_store["sessions"]() as s:
        assert (await s.get(Group, group.id)).archived_at is not None
        kept = await s.execute(select(func.count()).select_from(Expense).where(Expense.group_id == group.id))
        assert kept.scalar_one() == 1
    assert "group_archived" in await history_actions(real_store, group.id)
    assert "expense_created" in {a for a in await _all_actions(real_store)}
    for user in (blair, casey):
        (row,) = await notes(real_store, user.id, "group_archived")
        assert row.body == "Alex archived Flat Expenses. Its history is kept."


async def _all_actions(real_store: dict[str, Any]) -> list[str]:
    async with real_store["sessions"]() as s:
        return list((await s.execute(select(AuditEvent.action))).scalars().all())


# ---------------------------------------------------------------------------
# Delete
# ---------------------------------------------------------------------------


async def test_delete_is_blocked_while_balances_are_unsettled_and_while_history_exists(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    group, cat = real_store["world"]["group"], real_store["world"]["category"]
    url = f"/api/v1/groups/{group.id}"
    created = await api.post(
        f"{url}/expenses",
        json={"amount_paise": 300000, "description": "Groceries", "category_id": str(cat.id), "split_mode": "equal"},
        headers=bearer(alex),
    )
    assert created.status_code == 201, created.text

    blocked = await api.delete(url, headers=bearer(alex))
    assert blocked.status_code == 409
    assert blocked.json()["code"] == "GROUP_HAS_UNSETTLED_BALANCES"
    assert "Archive" in blocked.json()["message"]

    for payer in (blair, casey):
        settled = await api.post(
            f"{url}/settlements",
            json={"payer_id": str(payer.id), "payee_id": str(alex.id), "amount_paise": 100000},
            headers=bearer(payer),
        )
        assert settled.status_code == 201, settled.text
    balances = await api.get(f"{url}/balances", headers=bearer(alex))
    assert all(v == 0 for v in balances.json()["net_positions"].values())

    still = await api.delete(url, headers=bearer(alex))
    assert still.status_code == 409
    assert still.json()["code"] == "GROUP_HAS_HISTORY"
    async with real_store["sessions"]() as s:
        assert await s.get(Group, group.id) is not None
        kept = await s.execute(select(func.count()).select_from(Expense).where(Expense.group_id == group.id))
        assert kept.scalar_one() == 1


async def test_delete_an_empty_group_notifies_members_once(real_store, api):
    alex, blair, casey = real_store["world"]["users"]
    stranger = await add_user(real_store, "stranger")
    now = datetime.now(UTC)
    empty = Group(id=uuid.uuid4(), name="Trip that never happened", type=GroupType.TRIP.value,
                  created_by=alex.id, created_at=now, updated_at=now)
    async with real_store["sessions"]() as s:
        s.add(empty)
        await s.flush()
        for user, role in ((alex, "admin"), (blair, "member"), (casey, "member")):
            s.add(GroupMember(group_id=empty.id, user_id=user.id, role=role,
                              status=GroupMemberStatus.ACTIVE.value, joined_at=now, updated_at=now))
        await s.commit()
    url = f"/api/v1/groups/{empty.id}"

    assert (await api.delete(url, headers=bearer(blair))).status_code == 403
    assert (await api.delete(url, headers=bearer(stranger))).status_code == 404
    resp = await api.delete(url, headers=bearer(alex))
    assert resp.status_code == 204, resp.text

    async with real_store["sessions"]() as s:
        assert await s.get(Group, empty.id) is None
        left = await s.execute(select(func.count()).select_from(GroupMember).where(GroupMember.group_id == empty.id))
        assert left.scalar_one() == 0
    assert (await api.get(url, headers=bearer(alex))).status_code == 404
    for user in (blair, casey):
        (row,) = await notes(real_store, user.id, "group_deleted")
        assert row.body == "Alex deleted Trip that never happened."
        assert row.group_id is None  # kept although the group is gone
    assert await notes(real_store, alex.id, "group_deleted") == []
    # The seeded group with its members is untouched.
    assert (await api.get(f"/api/v1/groups/{real_store['world']['group'].id}", headers=bearer(blair))).status_code == 200


# ---------------------------------------------------------------------------
# Dedupe
# ---------------------------------------------------------------------------


async def test_new_kinds_are_stored_once_per_event(real_store):
    alex, blair, _ = real_store["world"]["users"]
    group = real_store["world"]["group"]
    for kind in ("group_updated", "member_role_changed", "group_archived", "group_deleted"):
        first = await notifications.notify_users([blair.id], alex.id, kind, f"{group.id}:same", {"group_name": "Flat"})
        second = await notifications.notify_users([blair.id], alex.id, kind, f"{group.id}:same", {"group_name": "Flat"})
        assert len(first) == 1, kind
        assert second == [], kind
        assert len(await notes(real_store, blair.id, kind)) == 1, kind
