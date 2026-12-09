"""Pure, data-free tests for the W07 VWAP-as-target variants (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/vwap_target.py``
(RED first). These tests touch no parquet and never run the full simulation:
they pin the pre-registered schema, the causal 1:1 level derivation, the
reclaim-exit overlay precedence, and the fail-closed gate.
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
from scripts.research.vwap_mss_fvg.variants import vwap_target as V  # noqa: E402

pytestmark = pytest.mark.unit


def _day(close=(100.0,), vwap=(100.0,), t=(570,)):
    n = len(t)
    return S.Day(
        date="d", t=np.asarray(t, dtype=int),
        o=np.full(n, 100.0), h=np.full(n, 100.4), l=np.full(n, 99.6),
        c=np.asarray(close, dtype=float), vol=np.ones(n),
        vwap=np.asarray(vwap, dtype=float), atr=np.full(n, 1.0),
        spread=np.full(n, 0.25),
    )


def _trade(R, exit_kind="time", bars=0, date="d", risk=1.0, spread=0.4):
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread),
        "gross": float(R) * float(risk) + float(spread),
    }


def test_four_pre_registered_variants_and_frozen_constants():
    assert V.VARIANTS == (
        "vwap_target", "vwap_target_then_session", "vwap_reclaim_stop", "no_change",
    )
    assert V.CELL == {
        "swing_length": 5, "htf_min": 5, "strict_fvg": True,
        "fill_mode": "next_open", "vwap_filter": "on",
    }
    assert S.cell_id(V.CELL) == "sl5_htf5_strict_next_open_vwapon"
    assert V.SESSION_EXIT == 15 * 60 + 30
    assert V.MIN_HOLDOUT_N == 30
    assert V.ALPHA == 0.05
    assert V.MAX_SAME_BAR_SHARE == 0.05
    assert V.N_BOOT == 5000
    assert V.N_PERM == 10_000
    assert V.SEED == S.SEED


def test_result_schema_keys_are_exact():
    assert V.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note",
    )
    assert V.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "time_exit_share", "cost_sweep",
        "delta_vs_baseline_R",
    )
    assert V.COST_KEYS == ("0.5", "1.0", "2.0")


def test_vwap_target_levels_are_one_to_one_and_fail_closed():
    long_levels = V.vwap_target_levels(1, 100.0, 101.0)
    assert long_levels is not None
    target, stop = long_levels
    assert target == pytest.approx(101.0)
    assert stop == pytest.approx(99.0)
    assert abs(target - 100.0) == pytest.approx(abs(stop - 100.0))

    short_levels = V.vwap_target_levels(-1, 100.0, 99.0)
    assert short_levels is not None
    target, stop = short_levels
    assert target == pytest.approx(99.0)
    assert stop == pytest.approx(101.0)
    assert abs(target - 100.0) == pytest.approx(abs(stop - 100.0))

    # VWAP on the wrong side is a skip, not a flipped trade.
    assert V.vwap_target_levels(1, 100.0, 99.0) is None
    assert V.vwap_target_levels(-1, 100.0, 101.0) is None
    assert V.vwap_target_levels(1, 100.0, 100.0) is None
    assert V.vwap_target_levels(1, 100.0, float("nan")) is None


def test_reclaim_bar_is_first_causal_close_through_vwap():
    close = np.array([100.5, 99.5, 99.0, 101.0])
    vwap = np.array([100.0, 100.0, 100.0, 100.0])
    assert V.reclaim_bar(1, close, vwap, 0) == 1
    assert V.reclaim_bar(1, close, vwap, 3) is None
    assert V.reclaim_bar(-1, np.array([99.5, 100.5]), np.array([100.0, 100.0]), 0) == 1
    # Non-finite VWAP bars cannot trigger an exit.
    assert V.reclaim_bar(1, close, np.array([100.0, np.nan, 100.0, 100.0]), 0) == 2


def test_reclaim_overlay_respects_stop_target_precedence():
    day = _day(close=(100.5, 100.5, 99.0, 100.0, 100.0, 100.0),
               vwap=(100.0,) * 6, t=tuple(range(570, 576)))
    baseline = _trade(0.0, "time", 5)  # base exit at bar 5
    over = V.apply_reclaim(baseline, 1, day, 0, 100.0, 0.25, 1.0)
    assert over["exit"] == "reclaim"
    assert over["bars"] == 2
    assert over["exit_px"] == pytest.approx(99.0)
    assert over["R"] == pytest.approx(S.r_multiple(-1.0, 0.25, 1.0))

    stop_exit = _trade(-1.0, "stop", 1)
    assert V.apply_reclaim(stop_exit, 1, day, 0, 100.0, 0.25, 1.0) is stop_exit
    target_exit = _trade(1.0, "target", 2)
    assert V.apply_reclaim(target_exit, 1, day, 0, 100.0, 0.25, 1.0) is target_exit
    late_reclaim = _trade(0.0, "time", 1)
    assert V.apply_reclaim(late_reclaim, 1, day, 0, 100.0, 0.25, 1.0) is late_reclaim

    # A profitable reclaim on the entry-fill bar is refused, like a target hit.
    up_day = _day(close=(100.5, 100.5), vwap=(100.0, 100.0), t=(570, 571))
    entry_bar = _trade(0.0, "time", 2)
    assert V.apply_reclaim(entry_bar, 1, up_day, 0, 100.0, 0.25, 1.0) is entry_bar


def test_time_exit_share_counts_exits_over_train_plus_holdout():
    trades = [_trade(0.0, "time"), _trade(0.0, "time"), _trade(0.0, "target")]
    assert V.time_exit_share(trades) == pytest.approx(2 / 3)
    assert math.isnan(V.time_exit_share([]))


def test_result_for_has_exact_schema_and_honest_delta():
    train = [_trade(0.2, "target"), _trade(-0.1, "stop")]
    hold = [_trade(0.3, "time", 0), _trade(0.1, "target"), _trade(-0.2, "stop_gap", 2)]
    out = V.result_for(
        "vwap_target", train, hold, [_day()], baseline_hold_mean_R=-0.296763,
        n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == V.SCHEMA_KEYS
    assert tuple(out["numbers"]) == V.NUMBER_KEYS
    assert out["id"] == "W07"
    assert out["topic"] == "vwap_target"
    assert out["variant"] == "vwap_target"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["holdout_mean_R"] == pytest.approx(0.066667, abs=1e-5)
    assert out["numbers"]["delta_vs_baseline_R"] == pytest.approx(
        0.066667 - (-0.296763), abs=1e-5
    )
    assert out["numbers"]["time_exit_share"] == pytest.approx(1 / 5)
    assert out["numbers"]["gap_stop_share"] == pytest.approx(1 / 5)
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    assert tuple(out["numbers"]["cost_sweep"]) == V.COST_KEYS
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert "4 variants" in out["note"].lower()


def test_result_for_insufficient_beats_good_looking_numbers():
    out = V.result_for(
        "vwap_target", [_trade(1.0)] * 2, [_trade(1.0)] * 20,
        [_day()], baseline_hold_mean_R=0.0, n_perm=100, n_boot=100, seed=3,
    )
    assert out["gate_result"] == "INSUFFICIENT"
    assert out["numbers"]["delta_vs_baseline_R"] == pytest.approx(1.0)
