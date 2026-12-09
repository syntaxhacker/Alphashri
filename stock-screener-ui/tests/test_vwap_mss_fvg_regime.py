"""TDD tests for W05 — causal regime ATTRIBUTION on mss5 + next_open.

Written before ``variants/regime_attribution.py``. The tests pin the
pre-registered constants, causal regime predicates, the decision-time filter
(a rejected fill frees the position for a later MSS), reuse of the W01
``next_open`` machinery, fill honesty, cost scaling and the exact result schema.
"""
from __future__ import annotations

import os
import sys

import numpy as np
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import regime_attribution as RA  # noqa: E402

pytestmark = pytest.mark.unit


def _day(n=40, t0=570):
    t = np.arange(t0, t0 + n)
    o = np.full(n, 100.0)
    h = np.full(n, 100.5)
    l = np.full(n, 99.5)
    c = np.full(n, 100.0)
    return S.Day(
        date="2026-01-01", t=t, o=o, h=h, l=l, c=c,
        vol=np.ones(n), vwap=np.full(n, 100.0),
        atr=np.full(n, 2.0), spread=np.full(n, 0.1),
    )


def _long_zone(idx=1):
    return {"idx": idx, "dir": "bull", "top": 100.0, "bottom": 99.0}


def _events_long(idx=0):
    return {"idx": idx, "htf_idx": 0, "dir": 1, "level": 99.0}


# --------------------------------------------------------------------------
# pre-registration
# --------------------------------------------------------------------------

def test_constants_are_pre_registered():
    assert RA.VARIANTS == (
        "atr_low", "atr_high", "vwap_slope_up", "vwap_slope_dn", "no_filter",
    )
    assert RA.ATR_LOOKBACK == 60
    assert RA.VWAP_SLOPE_WINDOW == 30
    assert RA.HTF_MIN == 5
    assert RA.TIMING == "B"
    assert RA.CUT_DATE == "2026-07-14"
    assert RA.SEED == S.SEED == 20261129
    assert RA.N_BOOT >= 5000
    assert RA.N_PERM >= 10000
    assert RA.MIN_HOLDOUT_N == 30
    assert RA.ALPHA == 0.05
    assert RA.MAX_SAME_BAR_SHARE == 0.05
    assert RA.COST_MULTIPLIERS == ("0.5", "1.0", "2.0")


def test_pure_regime_predicates_truth_table():
    ok = RA.regime_ok
    assert ok("no_filter", float("nan"), None, None) is True
    assert ok("atr_low", 0.01, 0.02, None) is True
    assert ok("atr_low", 0.02, 0.02, None) is True  # inclusive boundary
    assert ok("atr_low", 0.0201, 0.02, None) is False
    assert ok("atr_low", 0.01, None, None) is False  # no causal reference
    assert ok("atr_low", float("nan"), 0.02, None) is False
    assert ok("atr_high", 0.02, 0.02, None) is True
    assert ok("atr_high", 0.019, 0.02, None) is False
    assert ok("atr_high", 0.03, None, None) is False
    assert ok("vwap_slope_up", None, None, 0.1) is True
    assert ok("vwap_slope_up", None, None, 0.0) is False
    assert ok("vwap_slope_up", None, None, -0.1) is False
    assert ok("vwap_slope_up", None, None, None) is False
    assert ok("vwap_slope_dn", None, None, -0.1) is True
    assert ok("vwap_slope_dn", None, None, 0.0) is False
    assert ok("vwap_slope_dn", None, None, 0.1) is False
    with pytest.raises(ValueError):
        ok("unknown", 0.01, 0.02, 0.1)


def test_vwap_slope_is_causal_and_defined_only_with_30_prior_bars():
    day = _day(n=40)
    day.vwap = np.arange(40, dtype=float)
    assert RA.vwap_slope_at(day, 29) is None
    assert RA.vwap_slope_at(day, 30) == pytest.approx(30.0)
    assert RA.vwap_slope_at(day, 39) == pytest.approx(30.0)
    day.vwap[9] = float("nan")
    assert RA.vwap_slope_at(day, 39) is None
    day.vwap[39] = float("nan")
    assert RA.vwap_slope_at(day, 39) is None


def test_trailing_atr_reference_uses_only_completed_sessions():
    days = []
    for k in range(1, 63):
        d = _day()
        d.date = f"session-{k:03d}"
        d.atr = np.full(len(d.t), 0.001 * k)
        days.append(d)
    refs = RA.trailing_atr_refs(days)
    for k in range(1, 61):
        assert refs[days[k - 1].date] is None  # fewer than 60 completed sessions
    assert refs[days[60].date] == pytest.approx(np.median([0.001 * i / 100 for i in range(1, 61)]))
    assert refs[days[61].date] == pytest.approx(np.median([0.001 * i / 100 for i in range(2, 62)]))
    before = dict(refs)
    days[-1].atr = np.full(len(days[-1].t), 100.0)  # future session cannot leak back
    assert RA.trailing_atr_refs(days) == before


# --------------------------------------------------------------------------
# fill mechanism reuse + decision-time semantics
# --------------------------------------------------------------------------

def test_unfiltered_collector_matches_w01_next_open_exactly():
    from scripts.research.vwap_mss_fvg.variants import entry_timing as ET

    day = _day(n=8)
    day.c[1] = 101.0  # zone-bar VWAP gate for the long
    events = {"2026-01-01": [_events_long()]}
    zones = {"2026-01-01": [_long_zone()]}
    cfg = RA.cell_config()
    refs = {"2026-01-01": 0.01}
    ours = RA.collect_filtered([day], events, zones, refs, "no_filter")
    theirs = ET.collect_timing([day], events, zones, "B")
    assert [(t["entry_t"], t["side"], t["R"]) for t in ours] == [
        (t["entry_t"], t["side"], t["R"]) for t in theirs
    ]


def test_rejected_entry_frees_position_for_later_mss():
    day = _day(n=40)
    day.vwap[2] = 100.0
    day.vwap[32] = 101.0   # slope at fill 32 = +1 -> vwap_slope_dn rejects long
    day.vwap[5] = 106.0
    day.vwap[35] = 105.0   # slope at fill 35 = -1 -> vwap_slope_dn accepts short
    day.vwap[31] = 100.0
    day.c[31] = 101.0      # zone-bar gate for the long
    day.vwap[34] = 105.0
    day.c[34] = 104.0      # zone-bar gate for the short
    day.o[35] = 104.8      # short fill below its stop (105)
    events = {"2026-01-01": [
        {"idx": 30, "htf_idx": 6, "dir": 1, "level": 99.0},
        {"idx": 33, "htf_idx": 7, "dir": -1, "level": 105.0},
    ]}
    zones = {"2026-01-01": [
        {"idx": 31, "dir": "bull", "top": 100.0, "bottom": 99.0},
        {"idx": 34, "dir": "bear", "top": 105.0, "bottom": 104.0},
    ]}
    cfg = RA.cell_config()
    refs = {"2026-01-01": 0.01}
    baseline = RA.collect_filtered([day], events, zones, refs, "no_filter")
    filtered = RA.collect_filtered([day], events, zones, refs, "vwap_slope_dn")
    assert [(t["entry_t"], t["side"]) for t in baseline] == [(602, 1)]
    assert [(t["entry_t"], t["side"]) for t in filtered] == [(605, -1)]


def test_fill_honesty_gap_stop_and_no_same_bar_target():
    day = _day(n=8)
    day.c[1] = 101.0
    day.o[3] = 98.5        # bar after the fill opens through the long stop
    events = {"2026-01-01": [_events_long()]}
    zones = {"2026-01-01": [_long_zone()]}
    trades = RA.collect_filtered(
        [day], events, zones, {"2026-01-01": 0.01}, "no_filter"
    )
    assert len(trades) == 1
    assert trades[0]["exit"] == "stop_gap"
    assert trades[0]["exit_px"] == pytest.approx(98.5)
    assert trades[0]["same_bar_target"] is False
    assert trades[0]["bars"] == 1


def test_no_entry_after_15_30_even_with_permissive_regime():
    day = _day(n=40, t0=929)
    day.c[31] = 104.0
    day.vwap[31] = 105.0
    events = {"2026-01-01": [
        {"idx": 30, "htf_idx": 6, "dir": -1, "level": 105.0}
    ]}
    zones = {"2026-01-01": [
        {"idx": 31, "dir": "bear", "top": 105.0, "bottom": 104.0}
    ]}
    trades = RA.collect_filtered(
        [day], events, zones, {"2026-01-01": 0.01}, "vwap_slope_up"
    )
    assert trades == []


# --------------------------------------------------------------------------
# stats, gate, schema
# --------------------------------------------------------------------------

def _trade(r=0.5, spread=0.1, risk=1.0):
    return {
        "R": r, "gross": r * risk + spread, "net": r * risk,
        "risk": risk, "exit": "target", "bars": 1, "same_bar_target": False,
    }


def test_cost_sweep_scales_fill_bar_spread():
    trades = [_trade(), _trade(r=-1.0)]
    sweep = RA.cost_sweep(trades)
    assert set(sweep) == {"0.5", "1.0", "2.0"}
    assert sweep["1.0"] == pytest.approx(-0.25)
    assert sweep["0.5"] == pytest.approx(-0.2)
    assert sweep["2.0"] == pytest.approx(-0.35)


def test_gate_is_pre_registered_fail_closed():
    good = {"0.5": 1.0, "1.0": 0.8, "2.0": 0.5}
    assert RA.gate_result(29, 0.1, 0.01, 0.0, good) == "INSUFFICIENT"
    assert RA.gate_result(30, 0.1, 0.01, 0.0, good) == "PASS"
    assert RA.gate_result(30, 0.0, 0.01, 0.0, good) == "FAIL"
    assert RA.gate_result(30, 0.1, 0.05, 0.0, good) == "FAIL"
    assert RA.gate_result(30, 0.1, 0.01, 0.06, good) == "FAIL"
    assert RA.gate_result(30, 0.1, 0.01, 0.0, {**good, "2.0": -0.1}) == "FAIL"


@pytest.mark.slow
def test_result_has_exact_schema_and_delta():
    baseline = [0.1, 0.2, -0.3]
    hold = [0.4, 0.2, -0.1]
    rec = RA.build_result(
        "atr_low", [_trade(), _trade()], [_trade(r=x) for x in hold], baseline
    )
    assert set(rec) == {
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note",
    }
    assert set(rec["numbers"]) == {
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "delta_vs_baseline_R", "cost_sweep",
    }
    assert set(rec["numbers"]["cost_sweep"]) == {"0.5", "1.0", "2.0"}
    assert rec["id"] == "W05"
    assert rec["topic"] == "regime_attribution"
    assert rec["variant"] == "atr_low"
    assert rec["gate_result"] in {"PASS", "FAIL", "INSUFFICIENT"}
    assert rec["numbers"]["train_n"] == 2
    assert rec["numbers"]["holdout_n"] == 3
    assert rec["numbers"]["delta_vs_baseline_R"] == pytest.approx(
        float(np.mean(hold)) - float(np.mean(baseline)), abs=1e-6
    )
    assert "5" in rec["note"]  # all five variants disclosed


# --------------------------------------------------------------------------
# real-data reproduction (same parquet / same cut as v1)
# --------------------------------------------------------------------------

@pytest.mark.slow
def test_w01_htf15_next_open_baseline_reproduces_exactly():
    tr = RA.w01_baseline_trades()
    train = [t for t in tr if str(t["date"]) < RA.CUT_DATE]
    hold = [t for t in tr if str(t["date"]) >= RA.CUT_DATE]
    assert len(train) == 64
    assert len(hold) == 22
    assert float(np.mean([t["R"] for t in train])) == pytest.approx(-0.059468, abs=1e-6)
    assert float(np.mean([t["R"] for t in hold])) == pytest.approx(0.140292, abs=1e-6)


@pytest.mark.slow
def test_w04_baseline_check_discloses_exact_match_and_metric_definition():
    text = RA.w04_baseline_check(RA.baseline_trades())
    assert "match exactly" in text
    assert "same_bar_target_share differs by definition" in text
    assert "would-be target" in text


@pytest.mark.slow
def test_no_filter_is_mss5_plus_next_open():
    from scripts.research.vwap_mss_fvg.variants import entry_timing as ET
    from scripts.research.vwap_mss_fvg.variants import htf_bias as HB

    df, days, zones = RA.get_inputs()
    events = HB.htf_events(df, RA.HTF_MIN)
    expected = ET.collect_timing(days, events, zones, RA.TIMING)
    actual = RA.baseline_trades()
    assert [(t["date"], t["entry_t"], t["side"], t["R"]) for t in actual] == [
        (t["date"], t["entry_t"], t["side"], t["R"]) for t in expected
    ]
    train = [t for t in actual if str(t["date"]) < RA.CUT_DATE]
    hold = [t for t in actual if str(t["date"]) >= RA.CUT_DATE]
    assert len(train) == 132
    assert len(hold) == 69
    assert float(np.mean([t["R"] for t in train])) == pytest.approx(-0.077561, abs=1e-6)
    assert float(np.mean([t["R"] for t in hold])) == pytest.approx(-0.296763, abs=1e-6)
