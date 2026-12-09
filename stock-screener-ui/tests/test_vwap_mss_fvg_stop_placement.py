"""W08 — pure, data-free tests for the stop-placement wave (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/stop_placement.py``
(RED first). These are unit tests of pure helpers only: they never read the
parquet, never run the full simulation and never look at the holdout to choose
a threshold.
"""
from __future__ import annotations

import math
import os
import sys

import numpy as np
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import stop_placement as P  # noqa: E402

pytestmark = pytest.mark.unit


BULL_ZONE = {"idx": 0, "top": 100.2, "bottom": 100.0, "dir": "bull"}
BEAR_ZONE = {"idx": 0, "top": 100.2, "bottom": 100.0, "dir": "bear"}


def _trade(
    R: float,
    exit_kind: str = "time",
    bars: int = 0,
    date: object = "d",
    risk: float = 1.0,
    spread: float = 0.4,
) -> dict:
    """A trade dict whose R is consistent with gross/spread/risk at 1x."""
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread),
        "gross": float(R) * float(risk) + float(spread),
    }


def _day(date: str) -> S.Day:
    """Tiny causal 1m frame: entry at bar 1 is the open 100.1."""
    o = np.array([100.0, 100.1] + [100.2] * 8, dtype=float)
    return S.Day(
        date=date, t=np.arange(570, 580), o=o,
        h=o + 0.2, l=o - 0.2, c=o.copy(),
        vol=np.ones(10), vwap=np.full(10, 99.0), atr=np.full(10, 1.0),
        spread=np.full(10, 0.25),
    )


def test_variants_and_frozen_cell():
    """Exactly four pre-registered stop placements on the frozen next-open cell."""
    assert P.STOP_VARIANTS == (
        "fvg_edge", "mss_swing", "mid_fvg", "swing_buffer",
    )
    assert P.CELL == {
        "swing_length": 5,
        "htf_min": 15,
        "strict_fvg": True,
        "fill_mode": "next_open",
        "vwap_filter": "on",
    }
    assert S.cell_id(P.CELL) == "sl5_htf15_strict_next_open_vwapon"
    assert P.BUFFER_ATR_FRAC == 0.1
    assert P.MAX_RISK_ATR == 3.0
    assert P.MIN_HOLDOUT_N == 30
    assert P.ALPHA == 0.05
    assert P.MAX_SAME_BAR_SHARE == 0.05
    assert P.N_BOOT == 5000
    assert P.N_PERM == 10_000


def test_schema_keys_are_exact():
    assert P.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert P.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "skipped_risk", "cost_sweep",
        "delta_vs_baseline_R",
    )
    assert P.COST_KEYS == ("0.5", "1.0", "2.0")


def test_stop_for_all_four_variants():
    """Stop prices are causal: derived only from the FVG, MSS level and ATR."""
    assert P.stop_for("fvg_edge", 1, BULL_ZONE, 99.0, 1.0) == 100.0
    assert P.stop_for("fvg_edge", -1, BEAR_ZONE, 101.0, 1.0) == 100.2
    assert P.stop_for("mid_fvg", 1, BULL_ZONE, 99.0, 1.0) == pytest.approx(100.1)
    assert P.stop_for("mid_fvg", -1, BEAR_ZONE, 101.0, 1.0) == pytest.approx(100.1)
    assert P.stop_for("mss_swing", 1, BULL_ZONE, 99.0, 1.0) == 99.0
    assert P.stop_for("mss_swing", -1, BEAR_ZONE, 101.0, 1.0) == 101.0
    assert P.stop_for("swing_buffer", 1, BULL_ZONE, 99.0, 1.0) == pytest.approx(98.9)
    assert P.stop_for("swing_buffer", -1, BEAR_ZONE, 101.0, 1.0) == pytest.approx(101.1)
    with pytest.raises(ValueError):
        P.stop_for("unknown", 1, BULL_ZONE, 99.0, 1.0)


def test_risk_skip_is_pre_declared_and_fail_closed():
    """Admissible risk is strictly > spread and at most 3x the causal ATR14."""
    assert P.risk_skip_ok(0.25, 1.1, 1.0) is True
    assert P.risk_skip_ok(0.25, 0.25, 1.0) is False  # risk == spread -> skip
    assert P.risk_skip_ok(0.25, 0.1, 1.0) is False   # risk < spread -> skip
    assert P.risk_skip_ok(0.25, 3.0, 1.0) is True    # exactly 3x ATR allowed
    assert P.risk_skip_ok(0.25, 3.01, 1.0) is False  # > 3x ATR -> skip
    assert P.risk_skip_ok(float("nan"), 1.0, 1.0) is False
    assert P.risk_skip_ok(0.25, float("nan"), 1.0) is False
    assert P.risk_skip_ok(0.25, 1.0, float("nan")) is False


def test_shares_are_disclosed_over_train_plus_holdout():
    trades = [
        _trade(1.0, "target", 0),
        _trade(-1.0, "stop_gap", 2),
        _trade(-1.0, "stop", 3),
    ]
    assert P.same_bar_target_share(trades) == pytest.approx(1 / 3)
    assert P.gap_stop_share(trades) == pytest.approx(1 / 3)
    assert math.isnan(P.same_bar_target_share([]))
    assert math.isnan(P.gap_stop_share([]))


def test_cost_sweep_recomputes_r_from_spread_multiplier():
    trades = [_trade(0.6), _trade(0.6)]  # gross 1.0, spread 0.4, risk 1.0
    cs = P.cost_sweep(trades)
    assert tuple(cs) == P.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert P.cost_survives(cs) is True
    assert P.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(P.cost_sweep([])["2.0"])


def test_gate_is_pre_registered_and_fails_closed():
    assert P.gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert P.gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert P.gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert P.gate(30, 0.0, 0.01, 0.0, True) == "FAIL"
    assert P.gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert P.gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert P.gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    assert P.gate(30, float("nan"), 0.01, 0.0, True) == "FAIL"
    assert P.gate(30, 0.01, float("nan"), 0.0, True) == "FAIL"


def test_collect_stop_counts_skipped_risk_and_keeps_baseline_unfiltered():
    """Only non-baseline placements apply the pre-declared risk skip."""
    a, b = _day("a"), _day("b")
    # FVG must be created after the MSS (idx > mss_idx) and clear valid_zone.
    zones = [{"idx": 1, "top": 100.5, "bottom": 100.0, "dir": "bull"}]
    ev_a = [{"idx": 0, "dir": 1, "level": 99.0, "htf_idx": 0}]
    ev_b = [{"idx": 0, "dir": 1, "level": 90.0, "htf_idx": 1}]  # risk 10.2 > 3 ATR

    base = P.collect_stop(
        [a, b], {"a": ev_a, "b": ev_b}, {"a": zones, "b": zones}, "fvg_edge"
    )
    assert base["skipped_risk"] == 0
    assert len(base["trades"]) == 2

    swing = P.collect_stop(
        [a, b], {"a": ev_a, "b": ev_b}, {"a": zones, "b": zones}, "mss_swing"
    )
    assert swing["skipped_risk"] == 1
    assert len(swing["trades"]) == 1


def test_result_for_has_exact_schema_and_honest_numbers():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, "target", 0), _trade(0.1), _trade(-0.2)]
    out = P.result_for(
        "mss_swing", train, hold, [_day("d")],
        baseline_hold_mean_R=0.05, skipped_risk=4,
        n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == P.SCHEMA_KEYS
    assert tuple(out["numbers"]) == P.NUMBER_KEYS
    assert out["id"] == "W08"
    assert out["topic"] == "stop_placement"
    assert out["variant"] == "mss_swing"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["holdout_mean_R"] == pytest.approx(0.066667, abs=1e-5)
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    assert out["numbers"]["skipped_risk"] == 4
    assert out["numbers"]["delta_vs_baseline_R"] == pytest.approx(
        0.0666667 - 0.05, abs=1e-5
    )
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert out["numbers"]["gap_stop_share"] == pytest.approx(0.0)
    assert tuple(out["numbers"]["cost_sweep"]) == P.COST_KEYS
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert isinstance(out["artifact"], str) and out["artifact"].endswith(".py")
    assert "4 variants" in out["note"].lower()
    assert "second instrument" in out["note"].lower()


def test_baseline_delta_is_zero():
    out = P.result_for(
        "fvg_edge", [_trade(0.1)], [_trade(0.2)], [_day("d")],
        baseline_hold_mean_R=0.2, skipped_risk=0,
        n_perm=50, n_boot=50, seed=7,
    )
    assert out["numbers"]["delta_vs_baseline_R"] == pytest.approx(0.0)


def test_result_for_insufficient_beats_good_looking_numbers():
    out = P.result_for(
        "mid_fvg", [_trade(1.0)] * 2, [_trade(1.0)] * 20,
        [_day("d")], baseline_hold_mean_R=0.0, skipped_risk=0,
        n_perm=100, n_boot=100, seed=3,
    )
    assert out["gate_result"] == "INSUFFICIENT"
