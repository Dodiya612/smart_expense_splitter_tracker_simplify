"""Bill scan: OCR text with misread rupee signs and column layouts, and Groq request handling."""

from __future__ import annotations

import json
import logging
from datetime import date

import httpx
import pytest

from app.ai.line_items import groq_line_items, rule_items, structure_line_items
from app.ai.rule_parser import RuleParser
from app.core.config import settings
from app.services.groq_client import (
    GroqClient,
    extract_json_object,
    groq_error_summary,
    post_chat_completion,
    with_model_options,
)

# Exact OCR.space output for a FreshMart receipt: the rupee sign came back as "·", "R" and
# "₴", and every column cell landed on its own line (labels first, values after them).
FRESHMART_OCR = (
    "FreshMart\nGROCERY & DAILY NEEDS\n12, Maple Avenue, Greenfield, Bengaluru - 560102\n"
    "Ph: +91 98765 43210\nBill No.: FM-28473\nDate: 24 Oct 2026\nTime: 11:32 AM\n"
    "Item\nQty\nAmount\nWhole Wheat Bread\n1\n·45.00\nMilk (1 L)\n1\n·56.00\n"
    "Bananas (1 Dozen)\n1\n·48.00\nSubtotal\nR149.00\nGST (5%)\nTotal\n₴7.45\n·156.45\n"
    "Scan for digital receipt\nThank You for Shopping with FreshMart! V"
)

# The same bill photographed at an angle, as OCR.space returns it in table mode (isTable=true,
# which the backend uses): row cells joined by tabs, values printed BEFORE their labels, and
# "Subtotal" paired with the tax value.
FRESHMART_TABLE_MODE_OCR = (
    "GROCERY & DAILY NEEDS\tFreshMart\t\r\n12, Maple Avenue, Greenfield, Bengaluru - 560102\t\r\n"
    "Ph: +91 98765 43210\t\r\nDate: 24 Oct 2026\t\r\nBill No.: FM-28473\tTime: 11:32 AM\t\r\n"
    "Amount\t\r\nQty\t\r\nItem\t\r\n₹45.00\t\r\nWhole Wheat Bread\t1\t\r\n₹56.00\t\r\n1\t\r\n"
    "Milk (1 L)\t\r\n₹48.00\t\r\n1\t\r\nBananas (1 Dozen)\t\r\n·149.00\t\r\nSubtotal\t·7.45\t\r\n"
    "GST (5%)\t\r\n₹156.45\t\r\nTotal\t\r\nScan for digital receipt\t\r\n"
    "Thank You for Shopping with FreshMart!"
)


# ==============================================================================
# Rule parser
# ==============================================================================


def test_freshmart_column_layout_with_misread_rupee_signs():
    r = RuleParser.parse_text(FRESHMART_OCR, "ocr_space")
    assert r.merchant == "FreshMart"
    assert r.expense_date == date(2026, 10, 24)
    assert r.subtotal == 149.00
    assert r.tax == 7.45
    assert r.total_amount == 156.45
    assert r.amount_minor == 15645
    assert [(i["item_name"], i["quantity"], i["total_price"]) for i in r.items] == [
        ("Whole Wheat Bread", 1.0, 45.00),
        ("Milk (1 L)", 1.0, 56.00),
        ("Bananas (1 Dozen)", 1.0, 48.00),
    ]
    assert r.confidence["total"] > 0


@pytest.mark.parametrize("sign", ["₹", "Rs.", "Rs", "INR", "R", "z", "?", "·", "₴", "€", ""])
def test_total_on_the_same_line_tolerates_a_misread_sign(sign):
    total, conf = RuleParser.extract_total(f"Tea 20.00\nTotal: {sign}1,240.50\n")
    assert total == 1240.50
    assert conf > 0


def test_total_value_on_the_next_line():
    assert RuleParser.extract_total("Grand Total\n₹ 512.00\nThanks")[0] == 512.00


def test_total_label_followed_by_other_words_is_not_read_from_the_next_line():
    # "Total Items 3" is not a total, and its line is not empty: no amount from a later line.
    text = "Total Items 3\nPaid by card\n999.00"
    assert RuleParser.extract_total(text)[0] is None


def test_percentages_phone_numbers_and_gstin_are_not_amounts():
    text = "GSTIN: 24ABCDE1234F1Z5\nPh: 98765 43210\nGST @5%: 12.50\nTotal 262.50"
    assert RuleParser.extract_tax(text) == 12.50
    assert RuleParser.extract_total(text)[0] == 262.50


def test_tax_picked_as_total_is_reconciled_with_subtotal_plus_tax():
    text = "Subtotal\n200.00\nCGST\nTotal\n10.00\n210.00"
    r = RuleParser.parse_text(text)
    assert r.subtotal == 200.00
    assert r.tax == 10.00
    assert r.total_amount == 210.00


def test_total_is_left_alone_when_no_candidate_fits():
    r = RuleParser.parse_text("Subtotal 500.00\nTotal 50.00")
    assert r.total_amount == 50.00  # nothing better printed: keep what the bill says


def test_inline_table_layout_still_works():
    text = (
        "CAFE BLUE\nDate: 05/11/2026\nItem   Qty   Rate   Amount\n"
        "Cold Coffee   2   120.00   240.00\nSandwich   1   90.00   90.00\n"
        "Subtotal   330.00\nCGST @2.5%   8.25\nSGST @2.5%   8.25\nGrand Total   346.50\n"
    )
    r = RuleParser.parse_text(text)
    assert r.total_amount == 346.50
    assert r.subtotal == 330.00
    assert [(i["item_name"], i["quantity"], i["total_price"]) for i in r.items] == [
        ("Cold Coffee", 2.0, 240.00),
        ("Sandwich", 1.0, 90.00),
    ]


def test_column_items_with_quantity_and_rate():
    text = "Item\nQty\nRate\nAmount\nPen\n3\n10.00\n30.00\nTotal\n30.00"
    items, _ = RuleParser.extract_items([ln for ln in text.splitlines()])
    assert items == [{"item_name": "Pen", "quantity": 3.0, "unit_price": 10.0, "total_price": 30.0}]


def test_column_items_need_a_money_amount():
    # A bare "2" after a name is a quantity, not a price: no item is invented.
    text = "Item\nQty\nNotebook\n2\nTotal\n80.00"
    items, _ = RuleParser.extract_items(text.splitlines())
    assert items == []


def test_rule_items_from_column_layout_pass_the_number_check():
    parsed = RuleParser.parse_text(FRESHMART_OCR)
    items = rule_items(parsed.items, FRESHMART_OCR)
    assert [(i.name, i.amount_paise) for i in items] == [
        ("Whole Wheat Bread", 4500),
        ("Milk (1 L)", 5600),
        ("Bananas (1 Dozen)", 4800),
    ]


# ==============================================================================
# Groq request handling
# ==============================================================================


def test_reasoning_models_get_low_effort_and_token_headroom():
    payload = with_model_options({"model": "openai/gpt-oss-20b", "max_tokens": 60})
    assert payload["reasoning_effort"] == "low"
    assert payload["max_tokens"] > 60


def test_other_models_are_sent_unchanged():
    payload = with_model_options({"model": "some-other-model", "max_tokens": 60})
    assert payload == {"model": "some-other-model", "max_tokens": 60}


@pytest.mark.parametrize(
    "reply",
    [
        '{"items": [{"name": "Tea", "amount": "20.00"}]}',
        '```json\n{"items": [{"name": "Tea", "amount": "20.00"}]}\n```',
        'Here you go:\n{"items": [{"name": "Tea", "amount": "20.00"}]}\nDone.',
    ],
)
def test_json_is_read_from_plain_or_fenced_replies(reply):
    assert extract_json_object(reply) == {"items": [{"name": "Tea", "amount": "20.00"}]}


@pytest.mark.parametrize("reply", [None, "", "no json here", "{broken"])
def test_unreadable_replies_give_none(reply):
    assert extract_json_object(reply) is None


def test_error_summary_keeps_code_and_message_but_not_generated_text():
    body = {
        "error": {
            "message": "Failed to validate JSON.",
            "type": "invalid_request_error",
            "code": "json_validate_failed",
            "failed_generation": "Whole Wheat Bread 45.00 SECRET-BILL-TEXT",
        }
    }
    summary = groq_error_summary(httpx.Response(400, json=body))
    assert "400" in summary and "json_validate_failed" in summary
    assert "SECRET-BILL-TEXT" not in summary


async def test_json_mode_400_is_retried_once_without_json_mode():
    seen: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        seen.append(body)
        if "response_format" in body:
            return httpx.Response(400, json={"error": {"code": "json_validate_failed", "message": "bad"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": '```json\n{"ok": 1}\n```'}}]})

    payload = {"model": "openai/gpt-oss-20b", "messages": [], "max_tokens": 100, "response_format": {"type": "json_object"}}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        response = await post_chat_completion("https://example.test/chat", payload, {}, 5.0, http)
    assert response.status_code == 200
    assert len(seen) == 2
    assert seen[0]["reasoning_effort"] == "low"
    assert "response_format" not in seen[1]


async def test_other_errors_are_not_retried():
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(404, json={"error": {"code": "model_not_found", "message": "gone"}})

    payload = {"model": "x", "messages": [], "response_format": {"type": "json_object"}}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        response = await post_chat_completion("https://example.test/chat", payload, {}, 5.0, http)
    assert response.status_code == 404
    assert calls == 1


async def test_line_items_survive_a_json_mode_rejection(monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key-placeholder")
    monkeypatch.setattr(settings, "GROQ_MODEL", "openai/gpt-oss-20b")
    reply = '{"items": [{"name": "Milk (1 L)", "quantity": "1", "amount": "56.00"}]}'

    def handler(request: httpx.Request) -> httpx.Response:
        if "response_format" in json.loads(request.content):
            return httpx.Response(400, json={"error": {"code": "json_validate_failed", "message": "bad"}})
        return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        assert await groq_line_items(FRESHMART_OCR, http_client=http) == reply


async def test_line_items_log_the_groq_error_without_bill_text(monkeypatch, caplog):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "test-key-placeholder")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            404, json={"error": {"code": "model_not_found", "message": "The model does not exist"}}
        )

    with caplog.at_level(logging.WARNING):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            assert await groq_line_items(FRESHMART_OCR, http_client=http) is None
    assert "model_not_found" in caplog.text
    assert "Whole Wheat Bread" not in caplog.text


async def test_scan_falls_back_to_column_items_when_groq_fails(monkeypatch):
    monkeypatch.setattr(settings, "AI_ENABLED", True)
    monkeypatch.setattr(settings, "BILL_LINE_ITEMS_LLM_ENABLED", True)

    async def failing_llm(_text: str) -> str | None:
        return None

    parsed = RuleParser.parse_text(FRESHMART_OCR)
    result = await structure_line_items(FRESHMART_OCR, parsed.items, llm_call=failing_llm)
    assert result.source == "rules"
    assert [i.amount_paise for i in result.items] == [4500, 5600, 4800]


async def test_category_call_reads_fenced_json(monkeypatch):
    def handler(_request: httpx.Request) -> httpx.Response:
        content = '```json\n{"category": "Groceries"}\n```'
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = GroqClient(api_key="test-key-placeholder", model="openai/gpt-oss-20b", http_client=http)
        assert await client.classify_category("milk and bread", "FreshMart") == "Groceries"


def test_default_model_is_one_groq_still_serves():
    assert type(settings).model_fields["GROQ_MODEL"].default == "openai/gpt-oss-20b"


# ==============================================================================
# Table mode / tilted photo
# ==============================================================================


def test_table_mode_text_from_a_tilted_photo():
    r = RuleParser.parse_text(FRESHMART_TABLE_MODE_OCR, "ocr_space")
    assert r.merchant == "FreshMart"
    assert r.expense_date == date(2026, 10, 24)
    assert r.total_amount == 156.45
    assert r.amount_minor == 15645
    assert r.subtotal == 149.00
    assert r.tax == 7.45


def test_table_mode_does_not_invent_items_from_scrambled_rows():
    # Cells are out of order here, so a name can sit next to another row's amount. The rule
    # parser must give no items rather than wrong ones (the LLM step reads these bills).
    r = RuleParser.parse_text(FRESHMART_TABLE_MODE_OCR)
    assert r.items == []


def test_value_on_the_line_before_its_label():
    assert RuleParser.extract_total("Paid by UPI\n₹512.00\nTotal\nThank you")[0] == 512.00


def test_arithmetic_finds_the_total_when_no_label_has_a_value():
    text = "Tea 20.00\nCoffee 30.00\nSub 50.00\nTax 2.50\nNet payable\n52.50"
    total, conf, subtotal, tax = RuleParser.reconcile_with_arithmetic(text, None, 0.0, None, None)
    assert (total, subtotal, tax) == (52.50, 50.00, 2.50)
    assert conf > 0


def test_arithmetic_leaves_consistent_values_alone():
    text = "Subtotal 100.00\nGST 5.00\nTotal 105.00\nPaid 200.00\nChange 95.00"
    r = RuleParser.parse_text(text)
    assert (r.total_amount, r.subtotal, r.tax) == (105.00, 100.00, 5.00)


def test_arithmetic_keeps_a_labelled_total_it_cannot_explain():
    r = RuleParser.parse_text("Item A 10.00\nItem B 25.00\nTotal 40.00")
    assert r.total_amount == 40.00


def test_merchant_cell_repeated_in_the_footer_wins():
    lines = ["GROCERY & DAILY NEEDS\tFreshMart", "Date: 24 Oct 2026", "Thanks for shopping at FreshMart"]
    assert RuleParser.extract_merchant(lines, "\n".join(lines))[0] == "FreshMart"


def test_merchant_without_tabs_is_unchanged():
    assert RuleParser.extract_merchant(["CAFE BLUE", "Date: 05/11/2026"])[0] == "Cafe Blue"


# ==============================================================================
# Rupee display fields on the scan response
# ==============================================================================


@pytest.mark.parametrize(
    ("paise", "rupees"),
    [(15645, "156.45"), (4500, "45.00"), (5, "0.05"), (0, "0.00"), (123456789, "1234567.89"), (-250, "-2.50"), (None, None)],
)
def test_paise_to_rupees(paise, rupees):
    from app.schemas.receipt import paise_to_rupees

    assert paise_to_rupees(paise) == rupees


def test_scan_response_shows_rupees_next_to_paise():
    import uuid

    from app.schemas.receipt import (
        ReceiptLineItem,
        ReceiptScanResponse,
        ReceiptScanResponseData,
    )

    data = ReceiptScanResponseData(
        receipt_id=uuid.uuid4(),
        amount_minor=15645,
        amount_paise=15645,
        file_size=1,
        items=[ReceiptLineItem(name="Milk (1 L)", amount_paise=5600, quantity="2", unit_price_paise=2800)],
    )
    body = ReceiptScanResponse(data=data).model_dump(mode="json", by_alias=True)["data"]
    assert body["amountPaise"] == 15645  # unchanged: the app still reads paise
    assert body["amountRupees"] == "156.45"
    assert body["items"][0]["amountPaise"] == 5600
    assert body["items"][0]["amountRupees"] == "56.00"
    assert body["items"][0]["unitPriceRupees"] == "28.00"


def test_scan_response_without_a_total_has_no_rupee_amount():
    import uuid

    from app.schemas.receipt import ReceiptScanResponse, ReceiptScanResponseData

    data = ReceiptScanResponseData(receipt_id=uuid.uuid4(), file_size=1)
    body = ReceiptScanResponse(data=data).model_dump(mode="json", by_alias=True)["data"]
    assert body["amountPaise"] is None
    assert body["amountRupees"] is None
