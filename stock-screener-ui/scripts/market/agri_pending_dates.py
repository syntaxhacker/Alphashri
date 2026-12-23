#!/usr/bin/env python3
"""Scheduled agri dates: retry every recent date the release does not hold.

The refresh workflow used to collect wall-clock "yesterday" only. A scheduled
run that GitHub delayed past IST midnight then targeted a day the feed had not
published yet (a guaranteed PARTIAL), and a PARTIAL day was never retried --
2026-12-20 was lost that way even though a later morning attempt fetched 9,084
rows: the next run had already moved on to 2026-12-21.

Mirroring the LevelBook workflow, the scheduled run now decides from what the
monthly ``data-YYYY-MM`` releases actually contain: the newest dates still
missing, newest first, capped per run. A day stays pending for
``DEFAULT_LOOKBACK_DAYS`` so late publication and transient partials recover on
a later run. ``workflow_dispatch`` still takes explicit dates.

Only the agri asset pair is recognised -- ``YYYY-MM-DD.jsonl.gz`` (payload) and
``agri-YYYY-MM-DD.json`` (manifest); LevelBook/52W assets sharing the release
never make an agri date look published.
"""

from __future__ import annotations

import argparse
import re
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")
#: data.gov.in publishes a day's arrivals from ~05:12 IST the next day
#: (``agri_collect.default_arrival_date``); keep a small buffer so a run in
#: that window retries the last settled day instead of an unpublished one.
PUBLISH_READY_IST = time(5, 30)
DEFAULT_LOOKBACK_DAYS = 7
DEFAULT_LIMIT = 3

_PAYLOAD = re.compile(r"^(?P<date>\d{4}-\d{2}-\d{2})\.jsonl\.gz$")
_MANIFEST = re.compile(r"^agri-(?P<date>\d{4}-\d{2}-\d{2})\.json$")


def asset_date(name: str) -> Optional[str]:
    """The agri date an asset name carries, or ``None`` for other assets."""
    text = str(name or "").strip()
    for pattern in (_PAYLOAD, _MANIFEST):
        match = pattern.match(text)
        if match:
            return match.group("date")
    return None


def published_dates(names: Iterable[str]) -> set[str]:
    """Dates already present in the release, from payload or manifest names."""
    return {value for value in (asset_date(name) for name in names) if value}


def newest_publishable(now: datetime) -> date:
    """The newest arrival date the feed can have published at ``now`` (IST)."""
    current = now if now.tzinfo is not None else now.replace(tzinfo=IST)
    current = current.astimezone(IST)
    ready = (current.hour, current.minute) >= (
        PUBLISH_READY_IST.hour,
        PUBLISH_READY_IST.minute,
    )
    return current.date() - timedelta(days=1 if ready else 2)


def pending_dates(
    names: Iterable[str],
    now: Optional[datetime] = None,
    *,
    lookback_days: int = DEFAULT_LOOKBACK_DAYS,
    limit: int = DEFAULT_LIMIT,
) -> list[str]:
    """Newest-first dates to collect: recent days the release does not hold.

    ``limit`` caps one run's API quota (0 means no cap); ``lookback_days``
    bounds how long a date that never becomes publishable (a genuine holiday)
    is retried.
    """
    if lookback_days <= 0:
        return []
    current = now or datetime.now(IST)
    done = published_dates(names)
    newest = newest_publishable(current)
    days: list[str] = []
    for offset in range(lookback_days):
        day = (newest - timedelta(days=offset)).isoformat()
        if day in done:
            continue
        days.append(day)
        if limit and len(days) >= limit:
            break
    return days


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Pick the recent agri dates a scheduled refresh should (re)collect"
    )
    parser.add_argument("--published", type=Path, required=True,
                        help="File of release asset names, one per line")
    parser.add_argument("--output", type=Path, required=True,
                        help="Where to write the pending dates (one per line)")
    parser.add_argument("--github-output", type=Path, default=None,
                        help="Append count= to this $GITHUB_OUTPUT file")
    parser.add_argument("--lookback-days", type=int, default=DEFAULT_LOOKBACK_DAYS)
    parser.add_argument("--limit", type=int, default=DEFAULT_LIMIT,
                        help="Maximum dates per run (0 = no cap)")
    parser.add_argument("--now", default=None,
                        help="ISO timestamp override for tests (default: now in IST)")
    args = parser.parse_args(argv)

    names = (
        args.published.read_text(encoding="utf-8").splitlines()
        if args.published.exists()
        else []
    )
    now = datetime.fromisoformat(args.now) if args.now else None
    days = pending_dates(
        names, now, lookback_days=args.lookback_days, limit=args.limit,
    )

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        "".join(f"{day}\n" for day in days), encoding="utf-8"
    )
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as out:
            out.write(f"count={len(days)}\n")
    print("Pending agri dates: " + (", ".join(days) or "none"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
