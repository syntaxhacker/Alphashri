"""Unit tests for the CI test-budget checker (scripts/perf/check_test_budgets.py).

Covers the tier-to-budget mapping and the warning-only contract: a miss is
reported but exits 0 unless ``--strict``, and misses reach the job summary.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "perf" / "check_test_budgets.py"
_spec = importlib.util.spec_from_file_location("check_test_budgets", _SCRIPT)
budgets = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(budgets)

BUDGETS = {
    "backend": {
        "pr_fast": {"wall_seconds": 300},
        "full": {"wall_seconds": 1200},
        "collection_seconds": 30,
        "fixture_setup_p95_ms": 50,
        "unmarked_test_max_seconds": 2,
        "unmarked_exempt_markers": ["slow"],
    },
    "frontend": {"changed": {"wall_seconds": 120}, "full": {"wall_seconds": 600}},
}


def test_backend_wall_miss_is_actionable():
    misses = budgets.check_summary(
        {"tier": "backend-pr-fast", "wall_seconds": 301, "shard": "3"}, BUDGETS
    )
    assert len(misses) == 1
    assert "backend-pr-fast wall 301.0s >= 300s" in misses[0]
    assert "shard=3" in misses[0]


def test_backend_within_budget_has_no_misses():
    assert budgets.check_summary({"tier": "backend-pr-fast", "wall_seconds": 10}, BUDGETS) == []


def test_slow_test_marker_exempts_but_unmarked_offender_is_listed():
    summary = {
        "tier": "backend-full",
        "slow_tests": [
            {"nodeid": "tests/test_x.py::slow_one", "duration_seconds": 9, "markers": ["slow"]},
            {"nodeid": "tests/test_x.py::unmarked_one", "duration_seconds": 9, "markers": []},
        ],
    }
    misses = budgets.check_summary(summary, BUDGETS)
    assert len(misses) == 1
    assert "unmarked_one" in misses[0]


def test_frontend_full_tier_uses_the_full_budget():
    misses = budgets.check_summary({"tier": "frontend-full", "wall_seconds": 601}, BUDGETS)
    assert len(misses) == 1
    assert "frontend-full wall 601.0s >= 600s" in misses[0]


def test_unknown_tier_is_reported():
    misses = budgets.check_summary({"tier": "mystery"}, BUDGETS)
    assert len(misses) == 1
    assert "unknown tier" in misses[0]


def test_summary_markdown_lists_every_miss():
    text = budgets.summary_markdown(["one missed", "two missed"])
    assert text.startswith("### Test budget misses (warning only)")
    assert "- one missed" in text and "- two missed" in text


def _write_summary(path: Path, payload: dict) -> Path:
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _budgets_path(tmp_path: Path) -> Path:
    path = tmp_path / "budgets.json"
    path.write_text(json.dumps(BUDGETS), encoding="utf-8")
    return path


def test_main_is_warning_only_by_default(tmp_path, monkeypatch, capsys):
    summary = _write_summary(tmp_path / "summary.json", {"tier": "frontend-changed", "wall_seconds": 999})
    job_summary = tmp_path / "job-summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(job_summary))
    assert budgets.main(["--budgets", str(_budgets_path(tmp_path)), "--summary", str(summary)]) == 0
    assert "budget miss(es)" in capsys.readouterr().out
    assert "frontend-changed wall 999.0s" in job_summary.read_text(encoding="utf-8")


def test_main_strict_fails_on_a_miss(tmp_path):
    summary = _write_summary(tmp_path / "summary.json", {"tier": "frontend-changed", "wall_seconds": 999})
    assert budgets.main(["--budgets", str(_budgets_path(tmp_path)), "--summary", str(summary), "--strict"]) == 1


def test_main_missing_summary_warns_but_does_not_fail(tmp_path):
    assert budgets.main(["--budgets", str(_budgets_path(tmp_path)), "--summary", str(tmp_path / "nope.json")]) == 0
