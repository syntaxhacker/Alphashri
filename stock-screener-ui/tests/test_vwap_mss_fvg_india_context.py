"""TDD tests for the W10 cached-India-context study (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/india_context.py``
exists (RED first). No test opens a network socket: the Sensex cache is read
from disk and every orchestration call can be fed synthetic frames.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import oos_yf, strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import india_context as IC  # noqa: E402

pytestmark = pytest.mark.unit


RECORD_KEYS = {
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
}
NUMBER_KEYS = {
    "sessions", "train_n", "holdout_n", "holdout_mean_R", "holdout_ci_low",
    "placebo_p", "same_bar_target_share", "gap_stop_share", "spread_assumed",
    "cost_sweep",
}


def _sensex_row(ts: str, base: float) -> list:
    return [ts, base, base + 20.0, base - 20.0, base + 5.0, 0, 0]


def _write_sensex(directory, dates: list[str], bars: int = 70) -> list[str]:
    paths: list[str] = []
    for d in dates:
        rows = []
        for i in range(bars):
            minute = 15 + i
            ts = f"{d}T{9 + minute // 60:02d}:{minute % 60:02d}:00+05:30"
            rows.append(_sensex_row(ts, 78000.0 + i * 0.5))
        path = os.path.join(str(directory), f"{d}.json")
        with open(path, "w") as fh:
            json.dump(rows, fh)
        paths.append(path)
    return paths


def _metrics(n: int = 31, mean: float = 0.2, sessions: int = 12) -> dict:
    return {
        "sessions": 24, "train_n": 64, "holdout_n": n, "holdout_sessions":
        sessions, "mean_R": mean,
        "ci_low": 0.05 if n >= IC.MIN_N else -0.2, "ci_high": 0.35,
        "placebo_p": 0.01, "same_bar_target_share": 0.0, "gap_stop_share": 0.0,
        "spread_assumed": IC.SPREAD_PTS, "fill_honest": True,
        "sweep": [
            {"multiplier": m, "spread_pts": IC.SPREAD_EXACT * m, "n": n,
             "mean_R": mean if n >= IC.MIN_N else -0.2}
            for m in IC.SPREAD_MULTIPLIERS
        ],
        "first_session": "2026-07-06", "last_session": "2026-08-06",
    }


@pytest.mark.slow
def test_constants_and_gate_text_are_verbatim():
    assert IC.ID == "W10" and IC.TOPIC == "india_context"
    assert IC.VARIANTS == ("sensex_1m", "nifty_futures_1m")
    assert IC.MIN_N == 30 and IC.ALPHA == 0.05
    assert IC.MIN_HOLDOUT_SESSIONS >= 2
    assert IC.TRAIN_FRAC == 0.70
    assert IC.SPREAD_MULTIPLIERS == (0.5, 1.0, 2.0)
    assert IC.SPREAD_EXACT == 1.1223217391305957
    assert IC.SPREAD_PTS == 1.122322
    assert IC.SWING == 5 and IC.HTF_MIN == 5
    assert str(IC.TZ) == "Asia/Kolkata"
    assert IC.N_BOOT == 5000 and IC.N_PERM == 2000 and IC.SEED == S.SEED
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        assert IC.GATE_TEXT in fh.read()


def test_load_sensex_uses_observed_shape_and_unit_volume_fallback(tmp_path):
    path = _write_sensex(tmp_path, ["2026-07-06"], bars=70)[0]
    frame = IC.load_sensex(path)
    assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)
    assert str(frame.index.tz) == "Asia/Kolkata"
    assert len(frame) == 70
    assert str(frame.index[0]) == "2026-07-06 09:15:00+05:30"
    # Cache has no volume/bid-ask: unit volume and a frozen spread are the only
    # honest substitutions; they must be visible in the frame, not hidden.
    assert (frame["vol"] == 1.0).all()
    assert (frame["ticks"] == 1).all()
    assert np.allclose(frame["spread_pts"].to_numpy(float), IC.SPREAD_EXACT)
    assert frame.index.is_unique


def test_load_all_sensex_reads_every_cached_session(tmp_path):
    dates = ["2026-07-06", "2026-07-07", "2026-07-08"]
    _write_sensex(tmp_path, dates, bars=70)
    frame, sessions = IC.load_all_sensex(str(tmp_path))
    assert sessions == dates
    assert len(frame) == 3 * 70


def test_nifty_futures_is_reported_unusable_not_silently_used(tmp_path):
    path = os.path.join(str(tmp_path), "2026-11-18.jsonl")
    with open(path, "w") as fh:
        fh.write(json.dumps({
            "t": "2026-11-18T09:15:00+05:30", "close": 25345.0,
            "oi": 11400740, "volume": 69550, "spot": None,
        }) + "\n")
    info = IC.nifty_usability(str(tmp_path))
    assert info["files"] == 1
    assert info["has_ohlc"] is False
    assert info["usable"] is False
    assert "no o/h/l" in info["reason"].lower() or "close-only" in info["reason"].lower()


def test_split_dates_is_chronological_7030():
    dates = [f"2026-08-{d:02d}" for d in range(1, 25)]
    train, holdout = IC.split_dates(dates)
    assert train + holdout == dates
    assert len(train) == 17 and len(holdout) == 7
    assert max(train) < min(holdout)


def test_prepare_frame_keeps_ist_wall_clock(tmp_path):
    path = _write_sensex(tmp_path, ["2026-07-06"], bars=70)[0]
    frame = IC.load_sensex(path)
    out = IC.prepare_frame(frame)
    assert str(out.index.tz) == "Asia/Kolkata"
    assert out.index[0].hour == 9 and out.index[0].minute == 15


def test_fill_honesty_checks_are_real_contract_checks():
    assert IC.fill_honesty_checks() == {
        "no_entry_bar_profit_exit": True,
        "gap_stop_fills_at_open": True,
        "same_bar_target_disclosed": True,
    }


def test_gate_is_fail_closed_for_small_n_and_few_sessions():
    assert IC.gate_result(_metrics()) == "PASS"
    assert IC.gate_result(_metrics(n=29)) == "INSUFFICIENT"
    assert IC.gate_result(_metrics(sessions=3)) == "INSUFFICIENT"
    bad = _metrics()
    bad["ci_low"] = -0.01
    assert IC.gate_result(bad) == "FAIL"
    bad = _metrics()
    bad["placebo_p"] = 0.06
    assert IC.gate_result(bad) == "FAIL"
    bad = _metrics()
    bad["fill_honest"] = False
    assert IC.gate_result(bad) == "FAIL"
    bad = _metrics()
    bad["sweep"] = [{**row, "mean_R": -1.0} for row in bad["sweep"]]
    assert IC.gate_result(bad) == "FAIL"


def test_build_record_has_exact_schema_and_discloses_assumptions():
    record = IC.build_record("sensex_1m", _metrics())
    assert set(record) == RECORD_KEYS
    assert set(record["numbers"]) == NUMBER_KEYS
    assert record["id"] == "W10" and record["topic"] == "india_context"
    assert record["variant"] == "sensex_1m"
    assert record["gate_result"] == "PASS"
    assert record["numbers"]["spread_assumed"] == 1.122322
    assert set(record["numbers"]["cost_sweep"]) == {"0.5", "1.0", "2.0"}
    assert record["artifact"] == IC.ARTIFACT
    for snippet in (
        "Sensex", "assumed", "not observed", "unit volume", "Asia/Kolkata",
        "15:30", "HTF", "gap", "same-bar", "0.5", "1.0", "2.0", IC.GATE_TEXT,
    ):
        assert snippet.lower() in record["note"].lower()


def test_run_all_writes_one_json_with_two_records_and_no_network(monkeypatch, tmp_path):
    dates = [f"2026-07-{d:02d}" for d in range(6, 16)]

    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    _write_sensex(tmp_path, dates, bars=70)
    frames = IC.load_all_sensex(str(tmp_path))
    monkeypatch.setattr(IC, "load_all_sensex", lambda *_a, **_kw: frames)
    monkeypatch.setattr(IC, "events_and_zones", lambda _f: ({}, {}))
    monkeypatch.setattr(IC, "run_baseline", lambda *_a, **_kw: [])
    monkeypatch.setattr(IC, "matched_placebo_p", lambda *_a, **_kw: 0.5)

    results, meta = IC.run_all(sensex_dir=str(tmp_path))
    assert [row["variant"] for row in results] == list(IC.VARIANTS)
    assert meta["sensex_sessions"] == 10
    assert meta["nifty_usable"] is False
    for row in results:
        assert set(row) == RECORD_KEYS
        assert set(row["numbers"]) == NUMBER_KEYS
        assert row["gate_result"] == "INSUFFICIENT"

    path = tmp_path / "W10_india_context.json"
    IC.write_results(str(path), results)
    saved = json.loads(path.read_text())
    assert saved == results


def test_main_writes_the_item_json(monkeypatch, tmp_path):
    results = [IC.build_record(v, _metrics()) for v in IC.VARIANTS]
    monkeypatch.setattr(IC, "run_all", lambda **_kw: (results, {}))
    monkeypatch.setattr(IC, "ITEM", "W10_india_context.json")
    assert IC.main(outdir=str(tmp_path)) == 0
    payload = json.loads((tmp_path / "W10_india_context.json").read_text())
    assert [row["variant"] for row in payload] == list(IC.VARIANTS)
