"""Expected data session for the refresh workflow's as_of guard.

The workflow compares the computed payload against this value instead of the
wall-clock IST date, so a cross-midnight or holiday catch-up still publishes.
"""

from __future__ import annotations

from datetime import date, datetime
from pathlib import Path

import pytest

import trading.calendar as cal
from scripts.expected_data_session import expected_data_session
from trading.timezone import IST

pytestmark = pytest.mark.unit

WORKFLOW = (
    Path(__file__).resolve().parents[2]
    / ".github"
    / "workflows"
    / "refresh-levels.yml"
)


def _no_holidays(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cal, "is_trading_holiday", lambda d=None: False)


def test_trading_day_before_close_expects_the_previous_session(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 7, 10, 0, tzinfo=IST)  # Monday, pre-close

    assert expected_data_session(None, now=now) == date(2026, 12, 4)


def test_trading_day_after_close_expects_today(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 7, 16, 37, tzinfo=IST)

    assert expected_data_session(None, now=now) == date(2026, 12, 7)


def test_post_midnight_run_still_expects_the_previous_session(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 8, 0, 30, tzinfo=IST)  # Tuesday, just past midnight

    assert expected_data_session(None, now=now) == date(2026, 12, 7)


def test_holiday_run_expects_the_prior_session(monkeypatch):
    holidays = {date(2026, 12, 7)}
    monkeypatch.setattr(
        cal,
        "is_trading_holiday",
        lambda d=None: (d.date() if isinstance(d, datetime) else d) in holidays,
    )
    now = datetime(2026, 12, 7, 21, 17, tzinfo=IST)

    assert expected_data_session(None, now=now) == date(2026, 12, 4)


def test_to_date_caps_the_expected_session(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 7, 21, 17, tzinfo=IST)

    assert expected_data_session("2026-12-04", now=now) == date(2026, 12, 4)
    # A weekend to-date resolves back to the prior trading day.
    assert expected_data_session("2026-12-05", now=now) == date(2026, 12, 4)


def test_future_to_date_does_not_expect_a_future_session(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 7, 16, 0, tzinfo=IST)

    assert expected_data_session("2999-01-01", now=now) == date(2026, 12, 7)


def test_invalid_to_date_is_ignored(monkeypatch):
    _no_holidays(monkeypatch)
    now = datetime(2026, 12, 7, 16, 0, tzinfo=IST)

    assert expected_data_session("not-a-date", now=now) == date(2026, 12, 7)


def test_refresh_levels_guard_uses_the_expected_data_session():
    text = WORKFLOW.read_text(encoding="utf-8")

    assert (
        "from scripts.expected_data_session import expected_data_session" in text
    ), "refresh-levels.yml no longer derives the guard from the session helper"
    assert 'EXPECTED_DATE="${TO_DATE:-$(TZ=Asia/Kolkata date +%F)}"' not in text, (
        "refresh-levels.yml compares as_of to the wall-clock IST date again"
    )
    assert 'if [ "$ACTUAL_DATE" != "$EXPECTED_DATE" ]' in text
    # The early already-published guard is session-keyed too: a run delayed
    # past IST midnight must not look up (or skip on) the wall-clock date's
    # asset, which is how Dec 8 candles got published as the Dec 9 book.
    assert 'DATE=$(TZ=Asia/Kolkata date +%F)' not in text, (
        "refresh-levels.yml early guard keys on the wall-clock IST date again"
    )
    assert 'levels-${SESSION_DATE}.jsonl.gz' in text
    # Crons carry an explicit IST timezone instead of UTC arithmetic.
    assert "timezone: 'Asia/Kolkata'" in text
