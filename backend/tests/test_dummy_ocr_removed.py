"""B7 / security finding F-08: the placeholder OCR endpoints are gone.

POST /api/v1/ocr/ocr-draft always answered "Dummy Store" and POST /api/v1/ocr/ocr-confirm
said "Receipt confirmed and saved." without saving anything. Both are removed; the real
bill scan is POST /api/v1/receipts/scan (app/api/v1/endpoints/receipts.py), which stays.
"""

from __future__ import annotations

import uuid

import pytest

from app.core.security import create_access_token
from app.main import app

DUMMY_ROUTES = ["/api/v1/ocr/ocr-draft", "/api/v1/ocr/ocr-confirm"]


@pytest.mark.parametrize("path", DUMMY_ROUTES)
async def test_dummy_ocr_endpoints_return_404(client, path):
    unauthenticated = await client.post(path)
    assert unauthenticated.status_code == 404

    token = create_access_token(uuid.uuid4(), email="someone@example.com")
    authenticated = await client.post(path, headers={"Authorization": f"Bearer {token}"})
    assert authenticated.status_code == 404
    assert "Dummy Store" not in authenticated.text
    assert "confirmed and saved" not in authenticated.text


def test_only_the_real_bill_scan_remains_in_the_contract():
    paths = app.openapi()["paths"]
    assert "/api/v1/receipts/scan" in paths
    assert "post" in paths["/api/v1/receipts/scan"]
    assert "/api/v1/receipts/{receipt_id}/image" in paths
    assert not [p for p in paths if p.startswith("/api/v1/ocr")]
    schemas = app.openapi()["components"]["schemas"]
    assert "ReceiptDraftResponse" not in schemas
    assert "ReceiptConfirmResponse" not in schemas
