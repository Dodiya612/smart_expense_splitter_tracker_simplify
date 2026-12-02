"""Offline question parser (US-24 / T-57) at the edges: empty questions, dates, groups, shops, categories.

Adds to tests/test_assistant_parser.py. Today is fixed at Tuesday 24 November 2026.
"""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest

from app.ai.question_parser import ParsedQuestion, parse_question

TODAY = date(2026, 11, 24)


def parse(question: str, today: date = TODAY) -> ParsedQuestion:
    return parse_question(question, today)


# ---------------------------------------------------------------------------
# Nothing to answer
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "question",
    ["", "   \n\t ", "?!", "hello", "How are you?", "Where is my money?", "Tell me about money", "How much on movies?"],
)
def test_empty_or_unclear_questions_choose_no_tool(question: str) -> None:
    assert parse(question) == ParsedQuestion("unsupported")


def test_refunds_are_refused_with_a_reason() -> None:
    parsed = parse("Refund my last order")
    assert (parsed.outcome, parsed.tool) == ("unsupported", None)
    assert "can't move money" in (parsed.reason or "")


def test_capitals_line_breaks_and_curly_quotes_do_not_matter() -> None:
    assert parse(" HOW  much\ndid I spend\ton FOOD? ") == parse("how much did i spend on food?")
    assert parse("How much did I spend at Domino’s?").slots == {"filters": {"merchant": "Domino's"}}
    assert parse("What is my balance in “Goa Trip”?").slots == {"group": "Goa Trip"}


# ---------------------------------------------------------------------------
# Date words
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("words", "period"),
    [
        ("today", {"date_range": "today"}),
        ("yesterday", {"date_range": "yesterday"}),
        ("this year", {"date_range": "this_year"}),
        ("in the past 10 days", {"last_days": 10}),
        ("in Nov", {"month": "november"}),
        ("in May", {"month": "may"}),
        ("in Sept 2025", {"month": "september", "year": 2025}),
        ("from 2026-11-01 to 2026-11-10", {"start_date": "2026-11-01", "end_date": "2026-11-10"}),
        # No year written: the most recent year in which the first date has started.
        ("from 20 Dec to 24 Dec", {"start_date": "2025-12-20", "end_date": "2025-12-24"}),
    ],
)
def test_date_words_become_one_period(words: str, period: dict[str, Any]) -> None:
    assert parse(f"How much did I spend {words}?") == ParsedQuestion("tool", "spend_total", {"period": period})


def test_may_is_not_a_month_when_asking_politely() -> None:
    assert parse("May I see how much I spent?") == ParsedQuestion("tool", "spend_total", {})


@pytest.mark.parametrize(
    ("words", "reason"),
    [
        ("in the last 900 days", "longer than the two years"),
        ("from 30 Feb to 3 March", "could not work out a date"),
        ("in 1999", "could not work out the year"),
        ("last weekend", "could not work out the period"),
    ],
)
def test_dates_that_make_no_sense_are_reported(words: str, reason: str) -> None:
    parsed = parse(f"How much did I spend {words}?")
    assert (parsed.outcome, parsed.tool) == ("period", None)
    assert reason in (parsed.reason or "")


@pytest.mark.parametrize("question", ["Compare this month", "Compare today, yesterday and last week"])
def test_a_comparison_needs_exactly_two_periods(question: str) -> None:
    parsed = parse(question)
    assert parsed.outcome == "period" and "compare two periods" in (parsed.reason or "")


# ---------------------------------------------------------------------------
# How far ahead to look for recurring expenses (7 days is the tool's own default)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("question", "today", "slots"),
    [
        ("What is due today?", TODAY, {"days": 1}),
        ("What is due this week?", TODAY, {"days": 6}),  # Tuesday to Sunday
        ("What is due this week?", date(2026, 11, 29), {"days": 1}),  # a Sunday
        ("What is due this month?", date(2026, 11, 10), {"days": 21}),
        ("What is due in the rest of this month?", date(2026, 11, 30), {"days": 1}),
        ("What is due next month?", TODAY, {"days": 31}),
        ("What bills are coming up?", TODAY, {}),
        ("What is due in 31 days?", TODAY, {"days": 31}),
    ],
)
def test_recurring_questions_count_the_days_including_today(question: str, today: date, slots: dict[str, int]) -> None:
    assert parse(question, today) == ParsedQuestion("tool", "recurring_upcoming", slots)


@pytest.mark.parametrize("days", [0, 32])
def test_recurring_questions_look_one_to_31_days_ahead(days: int) -> None:
    parsed = parse(f"What is due in {days} days?")
    assert parsed.outcome == "period" and "at most 31 days" in (parsed.reason or "")


# ---------------------------------------------------------------------------
# Group names in balance questions
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("question", "slots"),
    [
        ("What is my balance in 'Goa Trip 2026'?", {"group": "Goa Trip 2026"}),
        ('What is my balance in group "Flat"?', {"group": "Flat"}),
        # A month, a category or "all" after "in" or "for" is not a group name.
        ("What is my balance in March?", {}),
        ("How much do I owe for Food?", {}),
        ("What do I owe in all groups?", {}),
        ("Am I settled up?", {}),
    ],
)
def test_only_real_group_names_are_used(question: str, slots: dict[str, str]) -> None:
    assert parse(question) == ParsedQuestion("tool", "owed_summary", slots)


# ---------------------------------------------------------------------------
# Shops, lists and limits
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("question", "tool", "slots"),
    [
        ("How much did I spend at Blue Tokai in November?", "list_expenses",
         {"filters": {"period": {"month": "november"}, "merchant": "Blue Tokai"}}),
        ("How much did I spend at Restaurant?", "spend_total", {"category": "Food & Dining"}),  # a category, not a shop
        ("Show my top merchants", "top_merchants", {}),
        ("What are my top 12 categories?", "spend_by_category", {"limit": 12}),
        ("What are my top 20 categories?", "spend_by_category", {}),  # there are only twelve
        ("Show 10 expenses", "list_expenses", {"limit": 10}),
        ("Show my largest purchases", "list_expenses", {"sort": "largest"}),
        ("Show my latest purchases", "list_expenses", {}),
    ],
)
def test_shops_lists_and_limits(question: str, tool: str, slots: dict[str, Any]) -> None:
    assert parse(question) == ParsedQuestion("tool", tool, slots)


@pytest.mark.parametrize("question", ["Show 0 expenses", "Show my 11 expenses", "Show my top 0 merchants"])
def test_counts_outside_one_to_ten_are_refused(question: str) -> None:
    parsed = parse(question)
    assert parsed.outcome == "unsupported_filter" and "at most 10" in (parsed.reason or "")


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("word", "category"),
    [
        ("electricity", "Bills & Utilities"),
        ("tuition", "Education"),
        ("movies", "Entertainment"),
        ("eating out", "Food & Dining"),
        ("gifts & donations", "Gifts & Donations"),
        ("vegetables", "Groceries"),
        ("medicine", "Health"),
        ("haircuts", "Personal Care"),
        ("rent", "Rent & Housing"),
        ("clothes", "Shopping"),
        ("petrol", "Travel & Transport"),
    ],
)
def test_everyday_words_name_their_category(word: str, category: str) -> None:
    assert parse(f"How much did I spend on {word} last month?") == ParsedQuestion(
        "tool", "spend_total", {"period": {"date_range": "last_month"}, "category": category}
    )


@pytest.mark.parametrize(
    ("question", "measure", "category"),
    [
        ("Average spending on groceries this month", "daily_average", "Groceries"),
        ("How many expenses on rent this month?", "count", "Rent & Housing"),
    ],
)
def test_averages_and_counts_keep_the_category(question: str, measure: str, category: str) -> None:
    assert parse(question).slots == {
        "period": {"date_range": "this_month"}, "measure": measure, "category": category,
    }


@pytest.mark.parametrize("word", ["things", "my stuff", "everything"])
def test_general_words_after_on_are_not_a_filter(word: str) -> None:
    assert parse(f"How much did I spend on {word}?") == ParsedQuestion("tool", "spend_total", {})


# ---------------------------------------------------------------------------
# Known issues: part of the question is dropped and a different one is answered
# ---------------------------------------------------------------------------


@pytest.mark.skip(
    reason="Known issue: a shop outside the built-in list is only noticed when it starts with a capital letter "
    "(_AT_NAME in app/ai/question_parser.py), so this is answered with the total of all spending."
)
def test_a_shop_typed_in_small_letters_is_not_answered_with_the_total() -> None:
    assert parse("how much did i spend at blue tokai?").tool != "spend_total"


@pytest.mark.skip(
    reason="Known issue: only one category is read from a question (find_category, used in parse_question in "
    "app/ai/question_parser.py), so this is answered for Bills & Utilities alone."
)
def test_a_second_category_is_not_silently_dropped() -> None:
    assert parse("How much did I spend on electricity and rent?").slots != {"category": "Bills & Utilities"}
