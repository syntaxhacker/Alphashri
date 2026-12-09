"""Pure, data-free tests for the W17 NQ day-extreme target study (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/nq_day_extremes.py``
(RED first). These tests never read the parquet and never touch the holdout:
they pin the pre-registered configuration, the causal target helpers, fill
honesty inherited from ``strategy.simulate``, the exact result schema and the
locked ledger append.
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
from scripts.research.vwap_mss_fvg.variants import nq_day_extremes as W  # noqa: E402

pytestmark = pytest.mark.unit


def _day(
    highs: list[float], lows: list[float], t0: int = 570, spread: float = 0.25
) -> S.Day:
    n = len(highs)
    t = np.arange(t0, t0 + n)
    o = np.full(n, 100.0)
    h = np.asarray(highs, dtype=float)
    l = np.asarray(lows, dtype=float)
    return S.Day(
        date="d", t=t, o=o, h=h, l=l, c=(h + l) / 2.0,
        vol=np.ones(n), vwap=np.full(n, 100.0), atr=np.ones(n),
        spread=np.full(n, spread),
    )


def _trade(
    R: float,
    exit_kind: str = "time",
    bars: int = 0,
    date: object = "d",
    risk: float = 1.0,
    spread: float = 0.4,
    rr: float = 1.0,
) -> dict:
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread), "rr": float(rr),
        "gross": float(R) * float(risk) + float(spread),
    }


def test_pre_registered_variants_cell_and_schema():
    assert W.VARIANTS == (
        "prev_high_low", "running_high_low", "next_open_1to1",
    )
    assert W.CELL == {
        "swing_length": 5,
        "htf_min": 15,
        "strict_fvg": True,
        "fill_mode": "next_open",
        "vwap_filter": "on",
    }
    assert S.cell_id(W.CELL) == "sl5_htf15_strict_next_open_vwapon"
    assert W.MIN_HOLDOUT_N == 30
    assert W.ALPHA == 0.05
    assert W.MAX_SAME_BAR_SHARE == 0.05
    assert W.N_BOOT == 5000
    assert W.N_PERM == 10_000
    assert W.COST_KEYS == ("0.5", "1.0", "2.0")
    assert W.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert W.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "rr_median", "skipped_no_magnet", "cost_sweep",
        "delta_vs_control_R",
    )


def test_gate_text_is_verbatim_from_state():
    assert W.GATE_TEXT == (
        '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
        'holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, '
        '(c) matched-placebo permutation p < 0.05, (d) survives a second '
        'instrument/context, (e) fill honesty: no profit exit on entry-fill bar, '
        'gap-through stops fill at open, same-bar target share disclosed, (f) '
        'honest cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded '
        'as negative/insufficient — never promoted.'
    )


def test_previous_extreme_uses_completed_prior_rth_bars_only():
    prev = _day([110.0, 112.0, 108.0], [99.0, 98.0, 97.0], t0=570)
    # An after-hours print in the prior session must not become tomorrow's magnet.
    prev.h = np.r_[prev.h, 999.0]
    prev.l = np.r_[prev.l, 1.0]
    prev.t = np.r_[prev.t, 960]
    cur = _day([101.0, 101.0], [100.0, 100.0])
    assert W.previous_extreme(cur, prev, +1) == pytest.approx(112.0)
    assert W.previous_extreme(cur, prev, -1) == pytest.approx(97.0)
    assert W.previous_extreme(cur, None, +1) is None
    assert W.previous_extreme(cur, _day([], []), -1) is None


def test_running_extreme_uses_bars_strictly_before_fill_bar():
    day = _day([101.0, 103.0, 102.0, 104.0, 100.5, 999.0],
               [99.0, 98.0, 99.5, 97.0, 100.0, 1.0])
    assert W.running_extreme(day, 4, +1) == pytest.approx(104.0)
    assert W.running_extreme(day, 4, -1) == pytest.approx(97.0)
    assert W.running_extreme(day, 0, +1) is None  # no bar strictly before fill
    assert W.running_extreme(day, 1, +1) == pytest.approx(101.0)


def test_magnet_ok_is_strictly_beyond_entry_by_more_than_spread():
    assert W.magnet_ok(+1, 100.0, 100.25, 0.25) is False
    assert W.magnet_ok(+1, 100.0, 100.250001, 0.25) is True
    assert W.magnet_ok(-1, 100.0, 99.75, 0.25) is False
    assert W.magnet_ok(-1, 100.0, 99.749999, 0.25) is True
    assert W.magnet_ok(+1, 100.0, 99.0, 0.25) is False  # already reached
    assert W.magnet_ok(+1, float("nan"), 101.0, 0.25) is False
    assert W.magnet_ok(+1, 100.0, 101.0, float("nan")) is False


def test_control_target_is_the_frozen_w04_one_to_one_level():
    fill, stop, side = 100.0, 99.0, +1
    assert W.magnet_target(
        "next_open_1to1", side, fill, stop, _day([], []), 1, None, 0.25
    ) == pytest.approx(S.trade_levels(side, fill, stop))


def test_achieved_rr_distribution_and_median():
    trades = [_trade(0.0, rr=rr) for rr in (0.5, 1.0, 1.5, 2.0)]
    assert W.rr_median(trades) == pytest.approx(1.25)
    dist = W.rr_distribution(trades)
    assert dist["p25"] == pytest.approx(0.875)
    assert dist["below_1"] == 1
    assert dist["at_1"] == 1
    assert dist["above_1"] == 2
    assert math.isnan(W.rr_median([]))


def test_cost_sweep_and_gate_are_pre_registered():
    trades = [_trade(0.6), _trade(0.6)]
    cs = W.cost_sweep(trades)
    assert tuple(cs) == W.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert W.cost_survives(cs) is True
    assert W.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(W.cost_sweep([])["2.0"])
    assert W.gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert W.gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert W.gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert W.gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert W.gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert W.gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    assert W.gate(30, float("nan"), 0.01, 0.0, True) == "FAIL"


def test_non_unity_target_keeps_strategy_fill_honesty():
    """S.simulate is reused verbatim: no fill-bar profit, gap stop at open."""
    day = _day([101.0, 101.0, 152.0], [99.0, 90.0, 100.0], t0=570)
    # A 1.5R target (50 pts vs 10 pts risk) cannot exit on the fill bar.
    tr = S.simulate(+1, 100.0, 90.0, 150.0, day.o, day.h, day.l, day.c,
                    day.t, 1, 0.25)
    assert tr["exit"] == "stop"  # bar 1 trades through the stop first
    assert tr["bars"] == 0
    gap_day = _day([106.0, 106.0, 106.0], [106.0, 106.0, 106.0])
    gap_day.o = np.array([100.0, 106.0, 106.0])
    gap2 = S.simulate(-1, 100.0, 105.0, 90.0, gap_day.o, gap_day.h,
                      gap_day.l, gap_day.c, gap_day.t, 1, 0.25)
    assert gap2["exit"] == "stop_gap"  # open of bar 1 gaps through the stop
    assert gap2["exit_px"] == pytest.approx(106.0)


def test_matched_placebo_magnet_is_seeded_bounded_and_fail_closed():
    day = _day([101.0, 100.5, 100.4], [99.0, 99.5, 99.8])
    trades = [_trade(0.4, date="d", risk=1.0, spread=0.25, rr=1.5)]
    p1 = W.matched_placebo_p_magnet(trades, [day], n_perm=64, seed=7)
    p2 = W.matched_placebo_p_magnet(trades, [day], n_perm=64, seed=7)
    assert p1 == pytest.approx(p2)
    assert 0.0 < p1 <= 1.0
    assert math.isnan(W.matched_placebo_p_magnet([], [day], n_perm=8))


def test_result_for_exact_schema_and_honest_disclosure():
    train = [_trade(0.2, rr=1.0), _trade(-0.1, rr=0.5)]
    hold = [_trade(0.3, "target", 0, rr=1.5), _trade(0.1, rr=2.0),
            _trade(-0.2, rr=0.5)]
    out = W.result_for(
        "prev_high_low", train, hold, [_day([101.0], [99.0])],
        control_mean_R=0.05, n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == W.SCHEMA_KEYS
    assert tuple(out["numbers"]) == W.NUMBER_KEYS
    assert out["id"] == "W17"
    assert out["topic"] == "nq_day_extremes"
    assert out["variant"] == "prev_high_low"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["delta_vs_control_R"] == pytest.approx(
        out["numbers"]["holdout_mean_R"] - 0.05
    )
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert out["numbers"]["gap_stop_share"] == pytest.approx(0.0)
    assert out["numbers"]["rr_median"] == pytest.approx(1.0)
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    assert "3 variants" in out["note"].lower()
    assert "DIFFERENT strategy" in out["note"]
    assert W.GATE_TEXT in out["note"]


def test_control_delta_vs_control_is_zero():
    hold = [_trade(0.1), _trade(-0.2)]
    out = W.result_for(
        "next_open_1to1", [], hold, [_day([101.0], [99.0])],
        control_mean_R=-0.05, n_perm=50, n_boot=50, seed=3,
    )
    assert out["numbers"]["delta_vs_control_R"] == pytest.approx(0.0)


def test_ledger_append_is_locked_and_appends_one_row(tmp_path):
    path = tmp_path / "LEDGER.md"
    path.write_text("header\nrow-1\n")
    W.append_ledger_row("row-2\n", path=str(path))
    assert path.read_text() == "header\nrow-1\nrow-2\n"
    W.append_ledger_row("row-3\n", path=str(path))
    assert path.read_text().splitlines() == ["header", "row-1", "row-2", "row-3"]
