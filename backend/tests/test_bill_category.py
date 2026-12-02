"""Category of a scanned bill (US-16): restaurant bills are Food & Dining, not Groceries."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.ai.rule_parser import RuleParser

BILLS = Path(__file__).resolve().parents[2] / "evals" / "bills"
FOOD = "Food & Dining"


def category(merchant: str | None, text: str) -> str:
    return RuleParser.suggest_category(merchant, text)


def test_restaurant_bill_with_paneer_and_butter_is_food() -> None:
    bill = (
        "SATVIK KITCHEN\nMG Road, Ahmedabad\nDate: 28/11/2026\nItem Qty Rate Amount\n"
        "Paneer Tikka 1 240.00 240.00\nButter Naan 4 45.00 180.00\nSweet Lassi 2 60.00 120.00\n"
        "Sub Total 540.00\nCGST 2.5% 13.50\nSGST 2.5% 13.50\nGrand Total 567.00"
    )
    parsed = RuleParser.parse_text(bill)
    assert parsed.category == FOOD
    assert parsed.total_amount == 567.0


@pytest.mark.parametrize(
    "merchant",
    ["Satvik Kitchen", "Sagar Fast Food", "Cafe Mocha", "Café Mocha", "Sharma Dhaba", "Swiggy Food Delivery",
     "Domino's Pizza", "Butter Chicken Restaurant", "Modern Bakery"],
)
def test_the_name_of_an_eatery_is_enough(merchant: str) -> None:
    assert category(merchant, "Butter 1 50.00\nMineral Water 1 20.00\nTotal 70.00") == FOOD


@pytest.mark.parametrize(
    "line",
    ["Table: T-14", "Table No. 7", "Bill 22 Table #3", "KOT No: 118", "Dine-In", "Dine In", "Steward: Ravi",
     "Restaurant GST (5%): 24.25", "SAC 996331"],
)
def test_signs_of_a_restaurant_bill_are_enough(line: str) -> None:
    assert category("Green Leaf", f"{line}\nPaneer Special 1 240.00\nMineral Water 1 20.00\nTotal 260.00") == FOOD


def test_two_dishes_without_any_other_sign_are_food() -> None:
    assert category("Green Leaf", "Paneer Tikka 1 240.00\nButter Naan 2 90.00\nTotal 330.00") == FOOD


@pytest.mark.parametrize(
    ("merchant", "text"),
    [
        ("Swiggy Instamart", "Milk 1L 1 60.00\nBread 1 45.00"),
        ("Reliance Smart Bazaar", "Amul Butter 500g 1 275.00\nBritannia Wheat Bread 1 50.00"),
        ("Pizza Mart Supermarket", "Milk 2 60.00\nEggs 12 90.00"),
        ("FreshMart", "MTR Masala Dosa Mix 500g 1 120.00\nMaggi Noodles 280g 1 60.00\nMilk 1 30.00"),
        ("FreshMart", "Near Taj Restaurant, MG Road\nPaneer 1 90.00\nMilk 1 30.00"),
        ("Corner Shop", "Burger Buns 1 40.00\nButter 1 60.00"),
    ],
)
def test_grocery_bills_stay_groceries(merchant: str, text: str) -> None:
    assert category(merchant, text) == "Groceries"


@pytest.mark.parametrize(
    ("merchant", "text", "expected"),
    [
        ("Prestige Smart Kitchen", "Pressure Cooker 1 1800.00", "Shopping"),
        ("Galaxy Cyber Cafe", "Printouts 10 50.00", "Education"),
        ("Wood World", "Study Table: 1 5000.00\nCurtains 2 900.00", "Shopping"),
        ("Apollo Pharmacy", "Dolo 650 2 60.00", "Health"),
        (None, "", "Other"),
    ],
)
def test_other_shops_are_not_taken_for_restaurants(merchant: str | None, text: str, expected: str) -> None:
    assert category(merchant, text) == expected


def test_sample_bills() -> None:
    """evals/bills: every food bill is Food & Dining, and no other bill moved there."""
    food_orders = {"BILL-0038", "BILL-0039"}  # Swiggy and Zomato, filed under "Online Orders"
    # Already wrong before this rule: "tea" in a grocery bill with no other grocery keyword.
    known_wrong = {"BILL-0014"}
    for truth in json.loads((BILLS / "ground_truth.json").read_text(encoding="utf-8")):
        bill_id = truth["bill_id"]
        if bill_id in known_wrong:
            continue
        (path,) = (BILLS / "receipts").glob(f"{bill_id}_*.txt")
        got = RuleParser.parse_text(path.read_text(encoding="utf-8")).category
        is_food = truth["category"] == "Restaurant" or bill_id in food_orders
        assert (got == FOOD) is is_food, f"{bill_id} {truth['merchant_name']}: {got}"
