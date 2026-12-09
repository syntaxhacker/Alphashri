"""Expected data session for a refresh run.

The refresh workflow must compare a computed payload's ``as_of`` with the
session the data should reach, not with the wall-clock IST date: the payload
is stamped with the last completed session, so a run after IST midnight or on
a holiday would otherwise skip publishing a valid catch-up.

This mirrors ``expected_session`` in ``scripts/compute_52w_ranges_upstox.py``
without importing that module's market-data dependencies; both share
:func:`trading.calendar.last_completed_session`.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from trading.calendar import last_completed_session
from trading.timezone import IST


def expected_data_session(
    to_date: Optional[str] = None, now: Optional[datetime] = None
) -> date:
    """The run's to-date capped at the last completed session.

    A future (or today pre-close) to-date never demands a bar that cannot
    exist yet, and a weekend/holiday to-date resolves to the prior trading day.
    """
    now_ist = now or datetime.now(IST)
    if now_ist.tzinfo is None:
        now_ist = now_ist.replace(tzinfo=IST)
    if to_date:
        try:
            target = datetime.strptime(to_date, "%Y-%m-%d").replace(
                hour=15, minute=30, tzinfo=IST
            )
            now_ist = min(now_ist, target)
        except ValueError:
            pass
    return last_completed_session(now_ist)
