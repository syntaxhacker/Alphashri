#!/usr/bin/env python3
"""Backfill historical NIFTY arming events from recorded chain10s + tape.

For every ``experiments/data/nifty_chain10s/{date}.jsonl`` that also has a
matching tape and recorded report (the regime block supplies IV/RV), this
re-derives the Index Report's pre-move score per 10-second point and writes
``experiments/data/nifty_arming/{date}.jsonl``.

The write is one file per date, overwritten atomically, so the command is
idempotent and never touches another date's file. Gap journals
(``*.gaps.jsonl``) are ignored.

Examples:
    .venv/bin/python scripts/backfill_nifty_arming.py --dry-run
    .venv/bin/python scripts/backfill_nifty_arming.py
    .venv/bin/python scripts/backfill_nifty_arming.py --date 2026-11-30
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from api.reports_api import nifty_arming  # noqa: E402

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TAPE_DIR = nifty_arming.DATA_ROOT / "nifty_tape"


def discover_dates() -> list[str]:
    """Chain10s dates that have both a 1-minute tape and a recorded report."""
    dates: list[str] = []
    for path in sorted((nifty_arming.DATA_ROOT / "nifty_chain10s").glob("*.jsonl")):
        date_str = path.stem
        if not _DATE_RE.match(date_str):
            continue  # *.gaps.jsonl and stray files
        if not (_TAPE_DIR / f"{date_str}.jsonl").exists():
            continue
        if not (nifty_arming.REPORT_DIR / f"{date_str}.json").exists():
            continue
        dates.append(date_str)
    return dates


def combined_events(date_str: str) -> list[dict]:
    """Both sides' events for one day, in the persisted (t, side) order."""
    points = nifty_arming.points_for_date(date_str)
    tape = nifty_arming.load_tape(date_str)
    regime = nifty_arming.read_regime(date_str)
    events = nifty_arming.arming_events(points, tape, regime) + \
        nifty_arming.arming_events_down(points, tape, regime)
    events.sort(key=lambda event: (str(event.get("t") or ""), str(event.get("side") or "up")))
    return events


def backfill_date(date_str: str, dry_run: bool = False) -> tuple[int, list[str]]:
    """Compute (and unless ``dry_run``, write) one day; return count + errors."""
    if dry_run:
        events = combined_events(date_str)
        errors = nifty_arming.validate_events(events, date_str)
        return len(events), errors
    try:
        # None = not computed (missing recordings / no points) -> 0 events.
        count = nifty_arming.persist_arming_for_date(date_str)
        return (count if count is not None else 0), []
    except RuntimeError as exc:
        return len(combined_events(date_str)), [str(exc)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", action="append", default=None,
                        help="Only this date (repeatable); default = every eligible date")
    parser.add_argument("--dry-run", action="store_true",
                        help="Compute and validate without writing files")
    args = parser.parse_args(argv)

    dates = args.date or discover_dates()
    if not dates:
        print("No eligible dates (chain10s + tape + report).")
        return 0

    total = 0
    failures = 0
    for date_str in sorted(dates):
        count, errors = backfill_date(date_str, dry_run=args.dry_run)
        total += count
        suffix = " (dry run)" if args.dry_run else ""
        if errors:
            failures += 1
            print(f"{date_str}: {count} events, FAILED validation{suffix}")
            for error in errors:
                print(f"  - {error}")
            continue
        print(f"{date_str}: {count} events{suffix}")

    print(f"Total: {total} events across {len(dates)} dates"
          + (" (dry run, nothing written)" if args.dry_run else ""))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
