# ruff: noqa: F811
"""Edge cases for bill images (app/services/receipt_service.py, app/services/receipt_storage.py).

Oversized and empty images, storage failures (upload, clean-up, delete), an image missing
from storage, linking a group expense, deleting through the expense's receipt link, and
every branch of the database and Supabase storage back-ends. No outside service is called:
Supabase is answered by an httpx MockTransport.
"""

from __future__ import annotations

import logging
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import settings
from app.models.expense import Expense
from app.models.group import GroupMember
from app.models.receipt import Receipt
from app.services import receipt_storage
from app.services.receipt_service import (
    delete_receipt_for_expense,
    get_receipt_image,
    link_receipt_to_expense,
    purge_unlinked_receipts,
    scan_and_store_receipt,
)
from app.services.receipt_storage import (
    DatabaseReceiptStorage,
    InMemoryReceiptStorage,
    SupabaseReceiptStorage,
    generate_key,
    get_receipt_storage,
    set_test_receipt_storage,
)
from tests.api.test_receipts_images import (  # noqa: F401 - fixtures and helpers
    ReceiptApiFakeDB,
    ReceiptApiFakeSession,
    fake_db,
    make_test_jpeg,
    other_user,
    owner_user,
)

pytestmark = pytest.mark.anyio


@pytest.fixture(autouse=True)
def no_test_storage_override():
    """Each test chooses its own storage; never leak an override to other tests."""
    set_test_receipt_storage(None)
    yield
    set_test_receipt_storage(None)


class FailingStorage(InMemoryReceiptStorage):
    def __init__(self, fail_put: bool = False, fail_delete: bool = False) -> None:
        super().__init__()
        self.fail_put = fail_put
        self.fail_delete = fail_delete
        self.delete_calls: list[str] = []

    async def put(self, key, data, content_type="image/jpeg"):
        if self.fail_put:
            raise RuntimeError("bucket unavailable")
        await super().put(key, data, content_type)

    async def delete(self, key):
        self.delete_calls.append(key)
        if self.fail_delete:
            raise RuntimeError("bucket unavailable")
        await super().delete(key)


def _receipt(owner_id, *, expense_id=None, image=None, key=None, hours_old=0) -> Receipt:
    return Receipt(
        id=uuid.uuid4(), user_id=owner_id, expense_id=expense_id, storage_key=key or generate_key(),
        image_data=image, content_type="image/jpeg", file_size=10,
        created_at=datetime.now(UTC) - timedelta(hours=hours_old),
    )


def _expense(owner_id, *, group_id=None, receipt_id=None) -> Expense:
    now = datetime.now(UTC)
    return Expense(
        id=uuid.uuid4(), user_id=owner_id, group_id=group_id, category_id=uuid.uuid4(), amount_minor=5000,
        description="Bill", expense_date=now.date(), receipt_id=receipt_id, version=1,
        created_at=now, updated_at=now, deleted_at=None,
    )


# ---- scanning -----------------------------------------------------------------------------


async def test_an_image_over_5_mb_is_refused_with_413_and_nothing_is_stored(fake_db, owner_user):
    store = InMemoryReceiptStorage()
    huge = b"\xff\xd8\xff" + b"0" * (5 * 1024 * 1024)
    with pytest.raises(HTTPException) as err:
        await scan_and_store_receipt(ReceiptApiFakeSession(fake_db), owner_user, huge, storage=store)
    assert err.value.status_code == 413
    assert fake_db.receipts == {} and store._store == {}


async def test_an_empty_file_is_refused_with_422(fake_db, owner_user):
    with pytest.raises(HTTPException) as err:
        await scan_and_store_receipt(ReceiptApiFakeSession(fake_db), owner_user, b"", storage=InMemoryReceiptStorage())
    assert err.value.status_code == 422


async def test_a_storage_upload_failure_is_a_500_and_saves_no_row(fake_db, owner_user):
    store = FailingStorage(fail_put=True)
    with pytest.raises(HTTPException) as err:
        await scan_and_store_receipt(ReceiptApiFakeSession(fake_db), owner_user, make_test_jpeg(80, 80), storage=store)
    assert err.value.status_code == 500
    assert err.value.detail["code"] == "STORAGE_ERROR"
    assert fake_db.receipts == {}


async def test_a_failed_commit_still_raises_when_the_clean_up_delete_also_fails(fake_db, owner_user, caplog):
    session = ReceiptApiFakeSession(fake_db)
    real_commit = session.commit

    async def failing_commit():
        # Only the commit that saves the receipt row fails (the quota reservation commits first).
        if any(isinstance(obj, Receipt) for obj in session.pending):
            raise RuntimeError("connection lost")
        await real_commit()

    session.commit = failing_commit
    store = FailingStorage(fail_delete=True)

    with caplog.at_level(logging.WARNING), pytest.raises(RuntimeError, match="connection lost"):
        await scan_and_store_receipt(session, owner_user, make_test_jpeg(80, 80), storage=store)

    assert len(store.delete_calls) == 1  # the clean-up was attempted
    assert "Failed to clean up storage blob" in caplog.text
    assert fake_db.receipts == {}


# ---- reading the image --------------------------------------------------------------------


async def test_an_image_missing_from_storage_is_404(fake_db, owner_user):
    receipt = _receipt(owner_user.id)  # stored outside the database, but the blob is gone
    fake_db.receipts[receipt.id] = receipt
    with pytest.raises(HTTPException) as err:
        await get_receipt_image(ReceiptApiFakeSession(fake_db), receipt.id, owner_user, storage=InMemoryReceiptStorage())
    assert err.value.status_code == 404


# ---- linking a group expense --------------------------------------------------------------


async def test_a_group_member_may_link_a_receipt_to_the_groups_expense(fake_db, owner_user, other_user):
    group_id = uuid.uuid4()
    expense = _expense(other_user.id, group_id=group_id)  # added by another member
    receipt = _receipt(owner_user.id)
    fake_db.expenses[expense.id] = expense
    fake_db.receipts[receipt.id] = receipt
    fake_db.group_members.append(
        GroupMember(group_id=group_id, user_id=owner_user.id, role="member", status="active")
    )

    linked = await link_receipt_to_expense(ReceiptApiFakeSession(fake_db), receipt.id, expense.id, owner_user.id)

    assert linked.expense_id == expense.id


async def test_a_non_member_cannot_link_to_a_group_expense(fake_db, owner_user, other_user):
    expense = _expense(other_user.id, group_id=uuid.uuid4())
    receipt = _receipt(owner_user.id)
    fake_db.expenses[expense.id] = expense
    fake_db.receipts[receipt.id] = receipt

    with pytest.raises(HTTPException) as err:
        await link_receipt_to_expense(ReceiptApiFakeSession(fake_db), receipt.id, expense.id, owner_user.id)
    assert err.value.status_code == 404
    assert receipt.expense_id is None


# ---- deleting -----------------------------------------------------------------------------


async def test_delete_finds_the_receipt_through_the_expense_and_survives_a_storage_failure(
    fake_db, owner_user, caplog
):
    receipt = _receipt(owner_user.id)  # not linked by expense_id ...
    expense = _expense(owner_user.id, receipt_id=receipt.id)  # ... only through expense.receipt_id
    fake_db.receipts[receipt.id] = receipt
    fake_db.expenses[expense.id] = expense
    store = FailingStorage(fail_delete=True)

    with caplog.at_level(logging.WARNING):
        await delete_receipt_for_expense(ReceiptApiFakeSession(fake_db), expense.id, storage=store)

    assert receipt.id not in fake_db.receipts
    assert store.delete_calls == [receipt.storage_key]
    assert "Failed to delete receipt blob from storage" in caplog.text


async def test_a_permanent_delete_keeps_going_when_the_blob_cannot_be_deleted(fake_db, owner_user, caplog):
    from app.services.expenses import hard_delete_expense

    expense = _expense(owner_user.id)
    receipt = _receipt(owner_user.id, expense_id=expense.id)  # image kept outside the database
    fake_db.expenses[expense.id] = expense
    fake_db.receipts[receipt.id] = receipt
    store = FailingStorage(fail_delete=True)

    with caplog.at_level(logging.WARNING):
        await hard_delete_expense(ReceiptApiFakeSession(fake_db), owner_user.id, expense.id, storage=store)

    assert expense.id not in fake_db.expenses and receipt.id not in fake_db.receipts
    assert store.delete_calls == [receipt.storage_key]
    assert "Failed to delete receipt blob from storage during hard delete" in caplog.text


async def test_delete_with_no_receipt_does_nothing(fake_db, owner_user):
    expense = _expense(owner_user.id)
    fake_db.expenses[expense.id] = expense
    store = FailingStorage()
    await delete_receipt_for_expense(ReceiptApiFakeSession(fake_db), expense.id, storage=store)
    assert store.delete_calls == []


async def test_purge_keeps_going_when_a_blob_cannot_be_deleted(fake_db, owner_user, caplog):
    old = _receipt(owner_user.id, hours_old=48)
    fresh = _receipt(owner_user.id, hours_old=1)
    fake_db.receipts.update({old.id: old, fresh.id: fresh})
    store = FailingStorage(fail_delete=True)

    with caplog.at_level(logging.WARNING):
        purged = await purge_unlinked_receipts(ReceiptApiFakeSession(fake_db), storage=store, older_than_hours=24)

    assert purged == 1
    assert set(fake_db.receipts) == {fresh.id}
    assert "Error deleting blob" in caplog.text


# ---- DatabaseReceiptStorage ---------------------------------------------------------------


class _BrokenSession:
    async def execute(self, _stmt):
        raise SQLAlchemyError("database unavailable")

    async def commit(self):  # pragma: no cover - never reached
        pass


async def test_database_storage_without_a_session_does_not_write(caplog):
    store = DatabaseReceiptStorage(db=None)
    with caplog.at_level(logging.WARNING):
        await store.put("receipts/x.jpg", b"bytes")
    assert "No database session provided" in caplog.text
    await store.delete("receipts/x.jpg")  # nothing to clear without a session; must not raise


async def test_database_storage_raises_on_a_failed_write_and_logs_a_failed_clear(caplog):
    store = DatabaseReceiptStorage(db=_BrokenSession())
    with pytest.raises(SQLAlchemyError):
        await store.put("receipts/x.jpg", b"bytes")
    with caplog.at_level(logging.WARNING):
        await store.delete("receipts/x.jpg")  # logged, not raised
    assert "Failed to clear receipt image data" in caplog.text


async def test_database_storage_without_a_session_reads_through_its_own_session(monkeypatch, fake_db):
    receipt = _receipt(uuid.uuid4(), image=b"in-the-row")
    fake_db.receipts[receipt.id] = receipt

    class _Factory:
        async def __aenter__(self):
            return ReceiptApiFakeSession(fake_db)

        async def __aexit__(self, *exc):
            return False

    import app.core.database as database

    monkeypatch.setattr(database, "AsyncSessionLocal", lambda: _Factory())
    assert await DatabaseReceiptStorage(db=None).get(receipt.storage_key) == b"in-the-row"


# ---- SupabaseReceiptStorage ---------------------------------------------------------------


def _supabase(handler) -> tuple[SupabaseReceiptStorage, httpx.AsyncClient]:
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler), base_url="http://supabase.mock")
    store = SupabaseReceiptStorage(base_url="http://supabase.mock/", service_key="k", bucket="receipts", http_client=client)
    return store, client


async def test_supabase_unconfigured_refuses_uploads_and_returns_nothing(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", "")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_KEY", "")
    store = SupabaseReceiptStorage()
    with pytest.raises(RuntimeError, match="unconfigured"):
        await store.put("receipts/a.jpg", b"x")
    assert await store.get("receipts/a.jpg") is None
    await store.delete("receipts/a.jpg")  # no-op, must not raise


async def test_supabase_upload_falls_back_to_put_when_post_is_refused():
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        assert request.headers["Authorization"] == "Bearer k"
        assert request.url.path == "/storage/v1/object/receipts/a.jpg"  # bucket prefix removed once
        return httpx.Response(409 if request.method == "POST" else 200)

    store, client = _supabase(handler)
    async with client:
        await store.put("receipts/a.jpg", b"img", "image/jpeg")
    assert calls == ["POST", "PUT"]


async def test_supabase_upload_failure_is_raised():
    store, client = _supabase(lambda request: httpx.Response(500, text="boom"))
    async with client:
        with pytest.raises(RuntimeError, match="HTTP 500"):
            await store.put("receipts/a.jpg", b"img")


@pytest.mark.parametrize(("code", "expected"), [(200, b"img"), (404, None), (503, None)])
async def test_supabase_download_uses_the_private_endpoint(code, expected):
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        return httpx.Response(code, content=b"img" if code == 200 else b"error")

    store, client = _supabase(handler)
    async with client:
        assert await store.get("receipts/a.jpg") == expected
    assert paths == ["/storage/v1/object/authenticated/receipts/a.jpg"]


async def test_supabase_delete_failure_is_logged_not_raised(caplog):
    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("unreachable")

    store, client = _supabase(handler)
    async with client:
        with caplog.at_level(logging.WARNING):
            await store.delete("receipts/a.jpg")
    assert "Failed to delete receipt object from Supabase bucket" in caplog.text


# ---- choosing a back-end ------------------------------------------------------------------


async def test_storage_factory_follows_the_setting_and_the_test_override(monkeypatch):
    monkeypatch.setattr(settings, "RECEIPT_STORAGE", "supabase")
    assert isinstance(get_receipt_storage(), SupabaseReceiptStorage)
    monkeypatch.setattr(settings, "RECEIPT_STORAGE", "db")
    assert isinstance(get_receipt_storage(), DatabaseReceiptStorage)
    override = InMemoryReceiptStorage()
    set_test_receipt_storage(override)
    assert get_receipt_storage() is override
    assert receipt_storage._TEST_STORAGE is override
