"""Scheduled agri date selection: retry recent unpublished dates, newest first.

The workflow's scheduled run must decide from the published release assets
(not the run's wall clock), so a delayed run retries the last settled day
instead of collecting an unpublished one, and a PARTIAL day is attempted again
instead of being lost -- 2026-12-20 was fetched (9,084 rows) but never retried.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import pytest

from scripts.market.agri_pending_dates import (
    asset_date,
    main,
    newest_publishable,
    pending_dates,
    published_dates,
)

pytestmark = pytest.mark.unit


def ist(value: str) -> datetime:
    return datetime.fromisoformat(value)


def payload(day: str) -> str:
    return f"{day}.jsonl.gz"


def names(*days: str) -> list[str]:
    return [name for day in days for name in (payload(day), f"agri-{day}.json")]


def test_asset_date_recognises_only_the_agri_pair():
    assert asset_date("2026-12-21.jsonl.gz") == "2026-12-21"
    assert asset_date("agri-2026-12-21.json") == "2026-12-21"
    # Other workflows share the monthly release; they must not hide a gap.
    assert asset_date("levels-2026-12-21.jsonl.gz") is None
    assert asset_date("levels-2026-12-21.json") is None
    assert asset_date("52w-2026-12-21.json") is None
    assert asset_date("") is None
    assert asset_date("2026-12-21.jsonl") is None


def test_published_dates_ignores_other_workflow_assets():
    published = published_dates([
        payload("2026-12-18"),
        "levels-2026-12-19.jsonl.gz",
        "agri-2026-12-19.json",
        "52w-2026-12-20.json",
    ])
    assert published == {"2026-12-18", "2026-12-19"}


@pytest.mark.parametrize(
    ("now", "expected"),
    [
        # Before the ~05:12 IST publication the newest settled day is D-2.
        ("2026-12-21T00:12:00+05:30", "2026-12-19"),
        ("2026-12-21T05:29:00+05:30", "2026-12-19"),
        # From the buffer onwards D-1 is publishable.
        ("2026-12-21T05:30:00+05:30", "2026-12-20"),
        ("2026-12-21T20:00:00+05:30", "2026-12-20"),
    ],
)
def test_newest_publishable_caps_at_the_last_settled_day(now: str, expected: str):
    assert newest_publishable(ist(now)).isoformat() == expected


def test_pending_dates_retries_gaps_newest_first():
    # 2026-12-19 and 2026-12-20 are missing; the evening run already wrote 12-21.
    published = names(
        "2026-12-21", "2026-12-18", "2026-12-17", "2026-12-16", "2026-12-15",
    )
    assert pending_dates(published, ist("2026-12-22T14:00:00+05:30")) == [
        "2026-12-20", "2026-12-19",
    ]


def test_pending_dates_is_empty_when_everything_is_published():
    published = names(
        "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18",
        "2026-12-17", "2026-12-16", "2026-12-15",
    )
    assert pending_dates(published, ist("2026-12-22T14:00:00+05:30")) == []


def test_pending_dates_starts_at_the_settled_day_before_publication():
    # A run delayed past IST midnight must not collect the just-ended day,
    # whose feed is still hours away: 12-20 was PARTIAL at 00:12 and lost.
    assert pending_dates(names("2026-12-19"), ist("2026-12-21T00:12:00+05:30")) == [
        "2026-12-18", "2026-12-17", "2026-12-16",
    ]


def test_pending_dates_bounds_retries_by_lookback():
    # 12-10 is 11 days behind the newest candidate; a date that never becomes
    # publishable (a genuine holiday) ages out instead of retrying forever.
    published = names("2026-12-11", "2026-12-12", "2026-12-13")
    pending = pending_dates(published, ist("2026-12-22T14:00:00+05:30"))
    assert "2026-12-10" not in pending
    assert pending == [
        "2026-12-21", "2026-12-20", "2026-12-19",
    ]


def test_pending_dates_limit_caps_one_run():
    pending = pending_dates([], ist("2026-12-22T14:00:00+05:30"), limit=2)
    assert pending == ["2026-12-21", "2026-12-20"]


def test_pending_dates_limit_zero_covers_the_whole_window():
    pending = pending_dates([], ist("2026-12-22T14:00:00+05:30"), limit=0)
    assert pending == [
        "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18",
        "2026-12-17", "2026-12-16", "2026-12-15",
    ]


def test_pending_dates_crosses_a_month_boundary():
    published = names("2026-12-31", "2026-12-30")
    assert pending_dates(
        published, ist("2027-01-02T08:00:00+05:30")
    ) == ["2027-01-01", "2026-12-29", "2026-12-28"]


def test_cli_writes_dates_and_count(tmp_path: Path):
    published = tmp_path / "published.txt"
    published.write_text(
        "\n".join(names("2026-12-21") + ["levels-2026-12-20.jsonl.gz"]),
        encoding="utf-8",
    )
    output = tmp_path / "dates.txt"
    github_output = tmp_path / "github-output.txt"

    assert main([
        "--published", str(published),
        "--output", str(output),
        "--github-output", str(github_output),
        "--now", "2026-12-22T14:00:00+05:30",
        "--limit", "2",
    ]) == 0

    assert output.read_text(encoding="utf-8") == "2026-12-20\n2026-12-19\n"
    assert github_output.read_text(encoding="utf-8") == "count=2\n"


def test_cli_writes_an_empty_file_when_nothing_is_pending(tmp_path: Path):
    published = tmp_path / "published.txt"
    published.write_text("\n".join(names(
        "2026-12-21", "2026-12-20", "2026-12-19", "2026-12-18",
        "2026-12-17", "2026-12-16", "2026-12-15",
    )), encoding="utf-8")
    output = tmp_path / "dates.txt"

    main([
        "--published", str(published),
        "--output", str(output),
        "--now", "2026-12-22T14:00:00+05:30",
    ])

    assert output.read_text(encoding="utf-8") == ""


def test_workflow_uses_the_pending_scan_and_keeps_collecting_after_a_bad_date():
    workflow = (
        Path(__file__).resolve().parents[4] / ".github" / "workflows" / "refresh-agri.yml"
    ).read_text(encoding="utf-8")
    assert "agri_pending_dates.py" in workflow
    # A failed date must not discard dates that already collected successfully.
    assert "failed_dates.txt" in workflow
