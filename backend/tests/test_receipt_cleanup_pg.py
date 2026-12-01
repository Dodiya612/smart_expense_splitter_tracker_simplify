"""Bill image clean-up on a real PostgreSQL database (US-16 / T-54, fix for MissingGreenlet).

The background clean-up failed on Render with MissingGreenlet as soon as an unconfirmed
scan was older than the retention time: purge_unlinked_receipts read the deferred
``image_data`` column, which makes SQLAlchemy lazy-load it, and async sessions cannot do
that. The in-memory fakes in tests/api/test_receipts_images.py never defer columns, so
only a real database shows the bug.

SKIPPED when no local PostgreSQL is reachable (same rules as the other *_pg tests).
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.models.receipt import Receipt
from app.models.user import User
from app.services import receipt_cleanup, receipt_storage
from app.services.receipt_service import purge_unlinked_receipts
from app.services.receipt_storage import InMemoryReceiptStorage
from tests.test_transaction_integrity_pg import pg  # noqa: F401 - throwaway database fixture


async def _add_user(sessions) -> User:
    user = User(id=uuid.uuid4(), email=f"scan-{uuid.uuid4().hex[:6]}@example.com", name="Scan User",
                hashed_password="x", is_active=True)
    async with sessions() as s:
        s.add(user)
        await s.commit()
    return user


def _receipt(user: User, *, hours_old: int, image: bytes | None, key: str) -> Receipt:
    return Receipt(
        id=uuid.uuid4(),
        user_id=user.id,
        expense_id=None,
        storage_key=key,
        image_data=image,
        content_type="image/jpeg",
        file_size=len(image or b"x"),
        created_at=datetime.now(UTC) - timedelta(hours=hours_old),
    )


async def test_old_unconfirmed_scans_are_purged_without_missing_greenlet(pg):  # noqa: F811
    sessions = pg["sessions"]
    user = await _add_user(sessions)
    store = InMemoryReceiptStorage()
    await store.put("receipts/external-old.jpg", b"external", "image/jpeg")
    await store.put("receipts/in-row-old.jpg", b"should-stay-untouched", "image/jpeg")

    old_in_row = _receipt(user, hours_old=48, image=b"\xff\xd8jpeg-in-row", key="receipts/in-row-old.jpg")
    old_external = _receipt(user, hours_old=48, image=None, key="receipts/external-old.jpg")
    fresh = _receipt(user, hours_old=1, image=b"\xff\xd8fresh", key="receipts/fresh.jpg")
    async with sessions() as s:
        s.add_all([old_in_row, old_external, fresh])
        await s.commit()

    async with sessions() as s:
        purged = await purge_unlinked_receipts(s, storage=store, older_than_hours=24)

    assert purged == 2
    async with sessions() as s:
        left = set((await s.execute(select(Receipt.id))).scalars().all())
    assert left == {fresh.id}
    # Only the image that lived outside the database is deleted from storage.
    assert await store.get("receipts/external-old.jpg") is None
    assert await store.get("receipts/in-row-old.jpg") == b"should-stay-untouched"


async def test_the_background_cleanup_run_completes(pg, monkeypatch):  # noqa: F811
    """The exact path of the Render log: run_cleanup() with its own sessions."""
    sessions = pg["sessions"]
    user = await _add_user(sessions)
    async with sessions() as s:
        s.add(_receipt(user, hours_old=48, image=b"\xff\xd8old", key="receipts/old.jpg"))
        await s.commit()
    monkeypatch.setattr(receipt_cleanup, "AsyncSessionLocal", sessions)
    monkeypatch.setattr(receipt_storage, "_TEST_STORAGE", None)  # images kept in the database

    stats = await receipt_cleanup.run_cleanup()

    assert stats.unconfirmed_scans == 1
    async with sessions() as s:
        assert (await s.execute(select(Receipt.id))).scalars().all() == []
