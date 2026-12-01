"""Saving a scanned bill on a real PostgreSQL database (US-16, fix for "Expense not found.").

On the live site "Confirm and save" after a bill scan failed: POST /api/v1/expenses with a
receiptId answered 404 "Expense not found.". The production sessions (app/core/database.py)
use autoflush=False, so create_expense's new expense was not in the database yet when
link_receipt_to_expense looked it up. The other *_pg tests use autoflush=True sessions and
the in-memory fakes never flush at all, so neither showed the bug. These tests use a session
factory with exactly the production settings.

SKIPPED when no local PostgreSQL is reachable (same rules as the other *_pg tests).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.database import AsyncSessionLocal, get_db
from app.core.security import create_access_token
from app.main import app
from app.models.category import Category
from app.models.expense import Expense
from app.models.receipt import Receipt
from app.models.user import User
from tests.test_transaction_integrity_pg import pg  # noqa: F401 - throwaway database fixture


def _user(name: str) -> User:
    return User(id=uuid.uuid4(), email=f"{name}-{uuid.uuid4().hex[:6]}@example.com", name=name.title(),
                hashed_password="x", is_active=True)


def _receipt(owner: User, expense_id: uuid.UUID | None = None) -> Receipt:
    return Receipt(id=uuid.uuid4(), user_id=owner.id, expense_id=expense_id,
                   storage_key=f"receipts/{uuid.uuid4().hex}.jpg", image_data=b"\xff\xd8bill",
                   content_type="image/jpeg", file_size=8, created_at=datetime.now(UTC))


@pytest.fixture
async def world(pg) -> AsyncIterator[dict[str, Any]]:  # noqa: F811
    # Exactly the production session settings (autoflush=False, expire_on_commit=False, ...).
    production_kw = {key: value for key, value in AsyncSessionLocal.kw.items() if key != "bind"}
    assert production_kw["autoflush"] is False
    sessions = async_sessionmaker(pg["engine"], **production_kw)

    owner, stranger = _user("meera"), _user("kabir")
    category = Category(id=uuid.uuid4(), owner_id=None, name="Food", is_default=True,
                        created_at=datetime.now(UTC))
    async with sessions() as s:
        s.add_all([owner, stranger, category])
        await s.commit()

    async def override_get_db() -> AsyncIterator[Any]:
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        yield {"sessions": sessions, "client": client, "owner": owner, "stranger": stranger,
               "category": category}
    app.dependency_overrides.clear()


async def _add(world: dict[str, Any], *rows: Any) -> None:
    async with world["sessions"]() as s:
        s.add_all(rows)
        await s.commit()


async def _save(world: dict[str, Any], receipt_id: uuid.UUID, key: str | None = None):
    headers = {"Authorization": f"Bearer {create_access_token(world['owner'].id, email=world['owner'].email)}"}
    if key:
        headers["Idempotency-Key"] = key
    body = {"amountMinor": 45_000, "description": "Dinner at Saffron", "categoryId": str(world["category"].id),
            "receiptId": str(receipt_id)}
    return await world["client"].post("/api/v1/expenses", json=body, headers=headers)


async def _expenses(world: dict[str, Any]) -> list[Expense]:
    async with world["sessions"]() as s:
        return list((await s.execute(select(Expense))).scalars().all())


async def _receipt_link(world: dict[str, Any], receipt_id: uuid.UUID) -> uuid.UUID | None:
    async with world["sessions"]() as s:
        return (await s.execute(select(Receipt.expense_id).where(Receipt.id == receipt_id))).scalar_one()


async def test_a_scanned_bill_saves_and_links_the_receipt(world):
    receipt = _receipt(world["owner"])
    await _add(world, receipt)

    res = await _save(world, receipt.id)

    assert res.status_code == 201, res.text
    expense_id = uuid.UUID(res.json()["data"]["id"])
    assert res.json()["data"]["receiptId"] == str(receipt.id)
    assert await _receipt_link(world, receipt.id) == expense_id
    assert [e.id for e in await _expenses(world)] == [expense_id]


async def test_b_a_retry_with_the_same_idempotency_key_returns_the_same_expense(world):
    receipt = _receipt(world["owner"])
    await _add(world, receipt)
    key = f"scan-{uuid.uuid4()}"

    first = await _save(world, receipt.id, key)
    second = await _save(world, receipt.id, key)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers.get("X-Idempotent-Replay") == "true"
    assert second.json()["data"]["id"] == first.json()["data"]["id"]
    assert len(await _expenses(world)) == 1
    assert str(await _receipt_link(world, receipt.id)) == first.json()["data"]["id"]


async def test_c_another_users_receipt_is_404_and_nothing_is_saved(world):
    receipt = _receipt(world["stranger"])
    await _add(world, receipt)

    res = await _save(world, receipt.id)

    assert res.status_code == 404, res.text
    assert res.json()["message"] == "Receipt not found."
    assert await _expenses(world) == []
    assert await _receipt_link(world, receipt.id) is None


async def test_d_an_already_linked_receipt_is_refused_and_nothing_is_saved(world):
    now = datetime.now(UTC)
    earlier = Expense(id=uuid.uuid4(), user_id=world["owner"].id, category_id=world["category"].id,
                      amount_minor=10_000, description="Earlier bill", expense_date=now.date(),
                      version=1, created_at=now, updated_at=now)
    await _add(world, earlier)
    receipt = _receipt(world["owner"], expense_id=earlier.id)
    await _add(world, receipt)

    res = await _save(world, receipt.id)

    assert res.status_code == 409, res.text
    assert await _receipt_link(world, receipt.id) == earlier.id
    async with world["sessions"]() as s:
        assert (await s.execute(select(func.count()).select_from(Expense))).scalar_one() == 1


async def test_e_attaching_a_bill_to_an_existing_expense_still_works(world):
    """The update path links a receipt to an expense that is already in the database."""
    now = datetime.now(UTC)
    expense = Expense(id=uuid.uuid4(), user_id=world["owner"].id, category_id=world["category"].id,
                      amount_minor=20_000, description="Groceries", expense_date=now.date(),
                      version=1, created_at=now, updated_at=now)
    await _add(world, expense)
    receipt = _receipt(world["owner"])
    await _add(world, receipt)
    headers = {"Authorization": f"Bearer {create_access_token(world['owner'].id, email=world['owner'].email)}"}

    res = await world["client"].patch(f"/api/v1/expenses/{expense.id}", headers=headers,
                                      json={"receiptId": str(receipt.id), "version": 1})

    assert res.status_code == 200, res.text
    assert await _receipt_link(world, receipt.id) == expense.id
