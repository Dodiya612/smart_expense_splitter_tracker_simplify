"""Edge cases for the Asia/Kolkata date resolver (app/services/date_ranges.py).

Month, year and week boundaries, leap years, years outside the supported range, and a
period named twice in one question.
"""

from datetime import date

import pytest

from app.services.date_ranges import (
    PeriodError,
    PeriodSlots,
    RelativePeriod,
    format_day,
    month_range,
    monthly_trend_window,
    periods_from_text,
    period_slots_from_text,
    resolve_period,
    week_range,
)


def resolve(today: date, **slots):
    period = resolve_period(PeriodSlots(**slots), today)
    return period.start, period.end, period.label


# ---- weeks run Monday to Sunday -----------------------------------------------------------


@pytest.mark.parametrize(
    ("day", "monday", "sunday"),
    [
        (date(2026, 11, 23), date(2026, 11, 23), date(2026, 11, 29)),  # a Monday is its own start
        (date(2026, 11, 29), date(2026, 11, 23), date(2026, 11, 29)),  # a Sunday is its own end
        (date(2026, 12, 31), date(2026, 12, 28), date(2027, 1, 3)),  # a week across the new year
        (date(2028, 3, 1), date(2028, 2, 28), date(2028, 3, 5)),  # across the leap day
    ],
)
def test_week_range_is_monday_to_sunday_across_month_and_year_ends(day, monday, sunday):
    assert week_range(day) == (monday, sunday)


def test_last_week_on_a_monday_is_the_whole_previous_week():
    assert resolve(date(2027, 1, 4), date_range="last_week") == (
        date(2026, 12, 28),
        date(2027, 1, 3),
        "last week",
    )


# ---- months and years ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("day", "first", "last"),
    [
        (date(2028, 2, 10), date(2028, 2, 1), date(2028, 2, 29)),  # leap February
        (date(2027, 2, 28), date(2027, 2, 1), date(2027, 2, 28)),  # ordinary February
        (date(2026, 12, 31), date(2026, 12, 1), date(2026, 12, 31)),
        (date(2026, 4, 1), date(2026, 4, 1), date(2026, 4, 30)),
    ],
)
def test_month_range_handles_month_lengths_and_leap_years(day, first, last):
    assert month_range(day) == (first, last)


def test_last_month_on_the_first_of_january_is_december_of_the_previous_year():
    assert resolve(date(2027, 1, 1), date_range="last_month") == (
        date(2026, 12, 1),
        date(2026, 12, 31),
        "last month",
    )


def test_last_year_and_this_year_on_new_years_day():
    today = date(2027, 1, 1)
    assert resolve(today, date_range="last_year") == (date(2026, 1, 1), date(2026, 12, 31), "last year")
    assert resolve(today, date_range="this_year") == (date(2027, 1, 1), date(2027, 12, 31), "this year")


def test_february_without_a_year_in_january_means_last_year():
    assert resolve(date(2027, 1, 15), month="february") == (
        date(2026, 2, 1),
        date(2026, 2, 28),
        "in February 2026",
    )


def test_a_named_leap_february_ends_on_the_29th():
    assert resolve(date(2028, 6, 1), month="february", year=2028)[1] == date(2028, 2, 29)


def test_the_monthly_trend_window_starts_twelve_months_back_on_the_first():
    assert monthly_trend_window(date(2026, 3, 31)) == (date(2025, 3, 1), date(2026, 3, 31))
    assert monthly_trend_window(date(2027, 1, 1)) == (date(2026, 1, 1), date(2027, 1, 1))


def test_format_day_uses_the_short_month_name():
    assert format_day(date(2026, 1, 5)) == "5 Jan 2026"


# ---- years the resolver does not accept ---------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "How much did I spend in 1999?",
        "Spending in 2101",
        "Spending in March 1999",
        "Spending from 1 Jan 1999 to 5 Jan 1999",
    ],
)
def test_a_year_outside_2000_to_2100_is_reported(text):
    with pytest.raises(PeriodError, match="could not work out the year"):
        periods_from_text(text, today=date(2026, 11, 24))


def test_an_impossible_calendar_date_is_reported():
    with pytest.raises(PeriodError, match="could not work out a date"):
        periods_from_text("Spending between 2026-02-30 and 2026-03-05", today=date(2026, 11, 24))


# ---- the same period named twice ----------------------------------------------------------


def test_a_period_named_twice_counts_once():
    found = periods_from_text("What did I spend this month, and this month on food?", today=date(2026, 11, 24))
    assert found == [PeriodSlots(date_range=RelativePeriod.THIS_MONTH)]
    # ... so asking for "the one period" works instead of reporting two periods.
    assert period_slots_from_text("this month vs this month", today=date(2026, 11, 24)) == PeriodSlots(
        date_range=RelativePeriod.THIS_MONTH
    )


def test_two_different_periods_keep_their_order():
    found = periods_from_text("Compare last month with this month", today=date(2026, 11, 24))
    assert found == [
        PeriodSlots(date_range=RelativePeriod.LAST_MONTH),
        PeriodSlots(date_range=RelativePeriod.THIS_MONTH),
    ]
