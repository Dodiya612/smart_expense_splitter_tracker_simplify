"""Validators of the shared expense request schemas (app/schemas/shared_expense.py).

Amounts are whole paise (no floats, no booleans, strictly positive); the amount and the
date accept every field alias; dates may be at most tomorrow; descriptions are trimmed.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from pydantic import ValidationError

from app.schemas.shared_expense import (
    SharedExpenseCreateRequest,
    SharedExpenseUpdateRequest,
    validate_expense_date_not_future,
    validate_paise_amount,
)

CATEGORY = str(uuid.uuid4())


def create(**fields):
    body = {"description": "Groceries", "category_id": CATEGORY, "split_mode": "equal", **fields}
    return SharedExpenseCreateRequest.model_validate(body)


def today_utc() -> date:
    return datetime.now(UTC).date()


# ---- validate_paise_amount ----------------------------------------------------------------


@pytest.mark.parametrize(("raw", "paise"), [(1, 1), (300000, 300000), ("2500", 2500)])
def test_whole_paise_are_accepted(raw, paise):
    assert validate_paise_amount(raw) == paise


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        (True, "boolean"),
        (12.5, "Floating-point money values are not allowed"),
        (100.0, "Floating-point money values are not allowed"),
        ("twelve", "valid integer number of paise"),
        ([100], "valid integer number of paise"),
        (0, "strictly greater than zero"),
        (-1, "strictly greater than zero"),
        ("-50", "strictly greater than zero"),
    ],
)
def test_floats_booleans_text_and_non_positive_amounts_are_rejected(raw, message):
    with pytest.raises(ValueError, match=message):
        validate_paise_amount(raw)


# ---- validate_expense_date_not_future -----------------------------------------------------


def test_dates_up_to_tomorrow_are_allowed_and_later_ones_are_not():
    assert validate_expense_date_not_future(None) is None
    assert validate_expense_date_not_future(today_utc()) == today_utc()
    tomorrow = today_utc() + timedelta(days=1)
    assert validate_expense_date_not_future(tomorrow) == tomorrow  # time-zone slack
    with pytest.raises(ValueError, match="cannot be later than tomorrow"):
        validate_expense_date_not_future(today_utc() + timedelta(days=2))


# ---- create request -----------------------------------------------------------------------


@pytest.mark.parametrize("alias", ["amount_paise", "amount_minor", "amountPaise", "amountMinor"])
def test_create_accepts_every_amount_alias_and_fills_both_fields(alias):
    req = create(**{alias: 4500})
    assert req.amount_paise == req.amount_minor == 4500


def test_create_without_an_amount_is_rejected():
    with pytest.raises(ValidationError, match="Amount is required"):
        create()


@pytest.mark.parametrize("bad", [0, -10, 99.5, True])
def test_create_with_a_bad_amount_is_rejected(bad):
    with pytest.raises(ValidationError):
        create(amount_paise=bad)


@pytest.mark.parametrize("alias", ["expense_date", "occurred_on", "expenseDate", "occurredOn"])
def test_create_accepts_every_date_alias(alias):
    req = create(amount_paise=100, **{alias: "2026-11-20"})
    assert req.expense_date == req.occurred_on == date(2026, 11, 20)


def test_create_without_a_date_uses_today():
    assert create(amount_paise=100).expense_date == today_utc()


def test_create_accepts_a_date_object():
    assert create(amount_paise=100, expense_date=date(2026, 1, 31)).expense_date == date(2026, 1, 31)


@pytest.mark.parametrize("bad", ["20-11-2026", "2026/11/20", "yesterday", "2026-02-30"])
def test_create_with_a_malformed_date_is_rejected(bad):
    with pytest.raises(ValidationError, match="Invalid date format"):
        create(amount_paise=100, expense_date=bad)


def test_create_with_a_date_after_tomorrow_is_rejected():
    later = (today_utc() + timedelta(days=5)).isoformat()
    with pytest.raises(ValidationError, match="cannot be later than tomorrow"):
        create(amount_paise=100, expense_date=later)


def test_create_trims_the_description_and_rejects_a_blank_one():
    assert create(amount_paise=100, description="  Rent  ").description == "Rent"
    with pytest.raises(ValidationError, match="empty or only whitespace"):
        create(amount_paise=100, description="   ")


def test_create_rejects_a_description_over_255_characters():
    with pytest.raises(ValidationError):
        create(amount_paise=100, description="x" * 256)


def test_create_rejects_an_unknown_split_mode():
    with pytest.raises(ValidationError):
        create(amount_paise=100, split_mode="halves")


def test_create_from_a_non_dict_is_left_to_field_validation():
    with pytest.raises(ValidationError):
        SharedExpenseCreateRequest.model_validate(["not", "a", "dict"])


# ---- update request -----------------------------------------------------------------------


def test_an_empty_update_changes_nothing():
    req = SharedExpenseUpdateRequest.model_validate({})
    assert req.amount_paise is None and req.expense_date is None and req.description is None


@pytest.mark.parametrize("alias", ["amount_paise", "amount_minor", "amountPaise", "amountMinor"])
def test_update_accepts_every_amount_alias(alias):
    req = SharedExpenseUpdateRequest.model_validate({alias: 900})
    assert req.amount_paise == req.amount_minor == 900


@pytest.mark.parametrize("bad", [0, -1, 1.5, False, "abc"])
def test_update_with_a_bad_amount_is_rejected(bad):
    with pytest.raises(ValidationError):
        SharedExpenseUpdateRequest.model_validate({"amount_paise": bad})


@pytest.mark.parametrize("alias", ["expense_date", "occurred_on", "expenseDate", "occurredOn"])
def test_update_accepts_every_date_alias(alias):
    req = SharedExpenseUpdateRequest.model_validate({alias: "2026-10-01"})
    assert req.expense_date == req.occurred_on == date(2026, 10, 1)


def test_update_rejects_a_malformed_or_future_date():
    with pytest.raises(ValidationError, match="Invalid date format"):
        SharedExpenseUpdateRequest.model_validate({"expense_date": "01/10/2026"})
    later = (today_utc() + timedelta(days=3)).isoformat()
    with pytest.raises(ValidationError, match="cannot be later than tomorrow"):
        SharedExpenseUpdateRequest.model_validate({"expense_date": later})


def test_update_trims_the_description_and_rejects_a_blank_one():
    assert SharedExpenseUpdateRequest.model_validate({"description": " Taxi "}).description == "Taxi"
    with pytest.raises(ValidationError, match="empty or only whitespace"):
        SharedExpenseUpdateRequest.model_validate({"description": "  "})


def test_an_explicit_null_description_in_an_update_means_unchanged():
    assert SharedExpenseUpdateRequest.model_validate({"description": None}).description is None


def test_update_from_a_non_dict_is_rejected():
    with pytest.raises(ValidationError):
        SharedExpenseUpdateRequest.model_validate("amount_paise=5")
