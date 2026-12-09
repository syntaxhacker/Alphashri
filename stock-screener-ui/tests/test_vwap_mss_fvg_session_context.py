"""TDD tests for W03 session-context filters (written before the module exists).

The filters are applied at DECISION TIME in the entry rule — not by subsetting
the 80 v1 trades afterwards — so these tests pin both the pure predicate and the
recompute behaviour (a rejected entry frees the position for a later MSS).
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
from scripts.research.vwap_mss_fvg.variants import session_context as SC  # noqa: E402

pytestmark = pytest.mark.unit


def _day(t0=570, n=8):
    """Synthetic session: a long MSS at idx 0 and a short MSS at idx 3."""
    t = np.arange(t0, t0 + n)
    return S.Day(
        date="2026-01-01",
        t=t,
        o=np.array([99, 100, 100, 100, 104, 104, 104, 103][:n], float),
        h=np.array([101, 102, 101, 101, 105, 104.5, 104.5, 104][:n], float),
        l=np.array([98, 100, 99.5, 99.5, 103.5, 103.5, 102.5, 102][:n], float),
        c=np.array([100, 101, 100.5, 100, 104, 104, 103, 103][:n], float),
        vol=np.ones(n),
        vwap=np.array([100, 100, 100, 100, 105, 105, 105, 105][:n], float),
        atr=np.full(n, 2.0),
        spread=np.full(n, 0.1),
    )


def _events():
    return {
        "2026-01-01": [
            {"idx": 0, "htf_idx": 0, "dir": 1, "level": 99.0},
            {"idx": 3, "htf_idx": 1, "dir": -1, "level": 105.0},
        ]
    }


def _zones():
    return {
        "2026-01-01": [
            {"idx": 1, "dir": "bull", "top": 100.0, "bottom": 99.0, "start_idx": 0},
            {"idx": 4, "dir": "bear", "top": 105.0, "bottom": 104.0, "start_idx": 3},
        ]
    }


def test_constants_and_pre_registration():
    assert SC.CELL_ID == "sl5_htf15_strict_edge_vwapon"
    assert SC.CUT_DATE == v2_cut() == "2026-07-14"
    assert SC.VARIANTS == (
        "open_only", "no_lunch", "late_only", "short_only", "vwap_extended",
    )
    assert SC.VWAP_EXT_K == 0.5
    assert SC.MIN_HOLDOUT_N == 30
    assert SC.ALPHA == 0.05
    assert SC.N_BOOT >= 2000
    assert SC.N_PERM >= 10000


def v2_cut():
    from scripts.research.vwap_mss_fvg import v2

    return v2.CUT_DATE


@pytest.mark.slow
def test_v1_split_matches_hardcoded_cut():
    """The v1 70% date split really is 2026-07-14 (v2's frozen cut)."""
    df = S.load_bars()
    days = S.build_days(df)
    dates = sorted({d.date for d in days})
    assert str(dates[int(len(dates) * 0.70)]) == SC.CUT_DATE


def test_entry_filter_truth_table():
    base = dict(side=-1, t=600, close=100.0, vwap=100.0, atr=2.0)
    # baseline is the v1 cell: no extra filter
    assert SC.entry_filter_ok(None, **base) is True

    ok = lambda variant, **kw: SC.entry_filter_ok(variant, **{**base, **kw})

    assert ok("open_only", t=569) is False
    assert ok("open_only", t=570) is True
    assert ok("open_only", t=629) is True
    assert ok("open_only", t=630) is False
    assert ok("open_only", t=780) is False

    assert ok("no_lunch", t=689) is True
    assert ok("no_lunch", t=690) is False
    assert ok("no_lunch", t=779) is False
    assert ok("no_lunch", t=780) is True

    assert ok("late_only", t=779) is False
    assert ok("late_only", t=780) is True
    assert ok("late_only", t=930) is True  # LAST_ENTRY enforced by the collector

    assert ok("short_only", side=-1) is True
    assert ok("short_only", side=1) is False

    # vwap_extended: symmetric, 0.5 ATR at the ENTRY bar, boundaries inclusive.
    assert ok("vwap_extended", side=-1, close=99.0, vwap=100.0, atr=2.0) is True
    assert ok("vwap_extended", side=-1, close=99.001, vwap=100.0, atr=2.0) is False
    assert ok("vwap_extended", side=1, close=101.0, vwap=100.0, atr=2.0) is True
    assert ok("vwap_extended", side=1, close=100.999, vwap=100.0, atr=2.0) is False
    assert ok("vwap_extended", side=-1, close=101.0, vwap=100.0, atr=2.0) is False
    assert ok("vwap_extended", side=1, close=99.0, vwap=100.0, atr=2.0) is False
    assert ok("vwap_extended", side=-1, close=float("nan")) is False
    assert ok("vwap_extended", side=-1, vwap=float("inf")) is False
    assert ok("vwap_extended", side=-1, atr=0.0) is False

    with pytest.raises(ValueError):
        SC.entry_filter_ok("unknown", **base)


def test_filter_applied_at_decision_time_not_post_hoc():
    """A rejected long frees the position: the later short MSS can now enter."""
    day = _day()
    cfg = SC.cell_config()
    baseline = SC.collect_filtered([day], _events(), _zones(), cfg, None)
    short = SC.collect_filtered([day], _events(), _zones(), cfg, "short_only")

    assert [(t["entry_t"], t["side"]) for t in baseline] == [(572, 1)]
    # Not a subset of baseline: the second MSS was skipped by busy_until there.
    assert [(t["entry_t"], t["side"]) for t in short] == [(575, -1)]
    assert SC.same_bar_target_share(baseline + short) == 0.0


def test_hard_rules_gap_stop_at_open_and_no_same_bar_target():
    day = _day()
    cfg = SC.cell_config()
    trades = SC.collect_filtered([day], _events(), _zones(), cfg, None)
    assert trades[0]["exit"] == "target"
    assert trades[0]["bars"] >= 1  # no profit exit on the entry-fill bar

    # Gap-through stop: open below the long stop, fill at that open.
    gap = _day(n=4)
    gap.o = np.array([99, 100, 100, 98.5], float)
    gap.h = np.array([101, 102, 100.5, 99.0], float)
    gap.l = np.array([98, 100, 99.5, 98.0], float)
    gap.c = np.array([100, 101, 100.0, 98.5], float)
    gap_events = {"2026-01-01": [{"idx": 0, "htf_idx": 0, "dir": 1, "level": 99.0}]}
    gap_zones = {"2026-01-01": [_zones()["2026-01-01"][0]]}
    gap_trades = SC.collect_filtered([gap], gap_events, gap_zones, cfg, None)
    assert len(gap_trades) == 1
    assert gap_trades[0]["exit"] == "stop_gap"
    assert gap_trades[0]["exit_px"] == pytest.approx(98.5)


def test_no_entry_after_15_30_even_for_late_only():
    day = _day(t0=929, n=8)  # fills from 15:29 onward
    day.vwap = np.full(8, 105.0)  # pass the v1 zone-bar VWAP gate for a short
    cfg = SC.cell_config()
    events = {"2026-01-01": [{"idx": 0, "htf_idx": 0, "dir": -1, "level": 105.0}]}
    zones = {"2026-01-01": [{"idx": 1, "dir": "bear", "top": 105.0,
                              "bottom": 104.0, "start_idx": 0}]}
    trades = SC.collect_filtered([day], events, zones, cfg, "late_only")
    assert trades == []


def test_gate_rule_is_pre_registered():
    assert SC.gate_result(30, 0.01, 0.01) == "PASS"
    assert SC.gate_result(29, 0.50, 0.0001) == "INSUFFICIENT"
    assert SC.gate_result(0, float("nan"), float("nan")) == "INSUFFICIENT"
    assert SC.gate_result(40, -0.01, 0.001) == "FAIL"
    assert SC.gate_result(40, 0.01, 0.05) == "FAIL"
    assert SC.gate_result(40, 0.0, 0.01) == "FAIL"


def test_result_record_has_exact_schema():
    def t(long=True):
        return {"R": 0.5 if long else -1.0, "exit": "target", "bars": 1}

    rec = SC.build_result("short_only", [t()], [t()], [t(), t(False)])
    assert set(rec) == {"id", "topic", "variant", "gate_result", "numbers",
                        "artifact", "note"}
    assert set(rec["numbers"]) == {
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
    }
    assert rec["id"] == "W03"
    assert rec["topic"] == "session_context"
    assert rec["variant"] == "short_only"
    assert rec["gate_result"] in {"PASS", "FAIL", "INSUFFICIENT"}
    assert rec["numbers"]["train_n"] == 1
    assert rec["numbers"]["holdout_n"] == 1
    assert "5" in rec["note"]  # five variants tried, disclosed


def test_placebo_p_reuses_v2_permutation():
    from scripts.research.vwap_mss_fvg import v2

    subset = [0.9, 0.5, -0.2]
    universe = [0.9, 0.5, -0.2, 0.1, -1.0, 0.3, 0.7]
    assert SC.placebo_p(subset, universe) == pytest.approx(
        v2.permutation_test(subset, universe, n_perm=SC.N_PERM, seed=S.SEED)
    )
