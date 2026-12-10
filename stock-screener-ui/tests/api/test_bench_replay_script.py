"""Smoke tests for scripts/bench_replay.py pure helpers (no app import)."""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("bench_replay", ROOT / "scripts" / "bench_replay.py")
bench = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(bench)


def test_p50_and_max_of_warm_samples():
    assert bench.p50_ms([]) is None
    assert bench.max_ms([]) is None
    assert bench.p50_ms([10.0, 30.0, 20.0]) == 20.0
    assert bench.p50_ms([10.0, 20.0]) == 15.0
    assert bench.max_ms([10.0, 30.0, 20.0]) == 30.0


def test_extract_count_by_kind():
    assert bench.extract_count({"sessions": [{}, {}]}, "sessions") == 2
    assert bench.extract_count({"legs": [[1], [2], [3]]}, "chain") == 3
    assert bench.extract_count({"replay": {"frames": [1, 2, 3, 4]}}, "frames") == 4
    assert bench.extract_count({"frames": [1]}, "frames") == 1
    assert bench.extract_count(None, "frames") is None
    assert bench.extract_count({"nope": 1}, "frames") is None


def test_preview_enforce_failures_uses_warm_p50_over_threshold():
    cases = [
        {"name": "preview_1leg", "status": "ok", "warm_p50_ms": 301.0},
        {"name": "preview_4leg", "status": "ok", "warm_p50_ms": 300.0},
        {"name": "replay_frames", "status": "ok", "warm_p50_ms": 999.0},
        {"name": "preview_skipped", "status": "skipped", "warm_p50_ms": 999.0},
    ]
    assert bench.preview_enforce_failures(cases) == ["preview_1leg"]
    assert bench.preview_enforce_failures(cases, threshold_ms=1000.0) == []


def test_parser_defaults():
    args = bench.build_parser().parse_args([])
    assert args.runs == 3
    assert args.enforce is False
    assert args.threshold_ms == 300.0
    assert args.json_out is None
    args = bench.build_parser().parse_args(["--runs", "5", "--enforce", "--json-out", "/tmp/x.json"])
    assert args.runs == 5 and args.enforce is True and str(args.json_out) == "/tmp/x.json"


def test_render_table_marks_skipped():
    table = bench.render_table([{
        "name": "replay_frames", "status": "skipped", "cold_ms": None,
        "warm_p50_ms": None, "warm_max_ms": None, "bytes": None, "count": None,
        "count_kind": "frames", "reason": "no seeded position",
    }])
    assert "replay_frames" in table and "skipped" in table and "no seeded position" in table


@pytest.mark.parametrize("rel", bench.KEY_FILES)
def test_key_files_exist(rel):
    assert (ROOT / rel).is_file()
    digest = bench.sha256_of(ROOT / rel)
    assert digest and len(digest) == 64
