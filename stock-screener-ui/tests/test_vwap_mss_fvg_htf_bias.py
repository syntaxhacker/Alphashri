"""W02 — pure tests for the HTF-bias alternatives of the frozen MSS->FVG rule.

Written before ``scripts/research/vwap_mss_fvg/variants/htf_bias.py`` (RED first).
These are unit tests of pure helpers only: they never read the parquet, never run
the full simulation and never look at the holdout to choose a threshold.
"""
from __future__ import annotations

import math
import os
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg.variants import htf_bias as H  # noqa: E402

pytestmark = pytest.mark.unit


def _trade(R, exit="time", bars=0):
    return {"R": R, "exit": exit, "bars": bars}


def test_variants_and_frozen_cell():
    """All four variants are reported; the cell is the frozen v1 best-by-train cell."""
    from scripts.research.vwap_mss_fvg import strategy as S

    assert H.VARIANTS == ("mss15", "mss5", "mss30", "mss_and_bos")
    assert H.CELL == {
        "swing_length": 5,
        "htf_min": 15,
        "strict_fvg": True,
        "fill_mode": "edge",
        "vwap_filter": "on",
    }
    assert S.cell_id(H.CELL) == "sl5_htf15_strict_edge_vwapon"
    assert H.MIN_HOLDOUT_N == 30
    assert H.ALPHA == 0.05


def test_schema_keys_are_exact():
    assert H.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert H.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
    )


def test_bos_confirmation_keeps_only_same_direction_after_mss():
    mss = [{"idx": 10, "dir": 1}, {"idx": 20, "dir": -1}]
    bos = [
        {"idx": 5, "dir": 1},    # before any MSS: no bias yet
        {"idx": 12, "dir": 1},   # confirms the bull MSS
        {"idx": 13, "dir": -1},  # contradicts the bull bias
        {"idx": 22, "dir": -1},  # confirms the bear MSS
        {"idx": 23, "dir": 1},   # contradicts the bear bias
    ]
    assert H.confirm_bias_bos(mss, bos) == [
        mss[0], bos[1], mss[1], bos[3]
    ]
    assert H.confirm_bias_bos([], bos) == []


def test_gate_result_pre_registered_thresholds():
    assert H.gate_result(29, 0.5, 0.001) == "INSUFFICIENT"
    assert H.gate_result(30, 0.01, 0.01) == "PASS"
    assert H.gate_result(30, 0.0, 0.01) == "FAIL"
    assert H.gate_result(30, -0.01, 0.01) == "FAIL"
    assert H.gate_result(30, 0.01, 0.05) == "FAIL"
    assert H.gate_result(30, float("nan"), 0.01) == "FAIL"
    assert H.gate_result(30, 0.01, float("nan")) == "FAIL"


def test_placebo_p_is_seeded_bounded_and_extreme():
    universe = list(range(10))
    p1 = H.placebo_p([9, 8], universe, n_perm=999, seed=7)
    p2 = H.placebo_p([9, 8], universe, n_perm=999, seed=7)
    assert p1 == p2
    # the observed pair is the maximum mean possible; only its two orderings tie it
    assert 0.0 < p1 < 0.05
    assert 0.0 < H.placebo_p([0, 1], universe, n_perm=999, seed=7) <= 1.0
    assert math.isnan(H.placebo_p([], universe, n_perm=10, seed=7))
    assert math.isnan(H.placebo_p([1], [], n_perm=10, seed=7))


def test_same_bar_target_share():
    assert math.isnan(H.same_bar_target_share([]))
    trades = [
        _trade(1.0, "target", 0),
        _trade(1.0, "target", 3),
        _trade(-1.0, "stop", 0),
    ]
    assert H.same_bar_target_share(trades) == pytest.approx(1 / 3)


def test_result_for_has_exact_schema_and_honest_numbers():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, "target", 0), _trade(0.1), _trade(-0.2)]
    out = H.result_for(
        "mss5", train, hold, pooled_universe_r=[0.3, 0.1, -0.2, 0.4, -0.5],
        n_perm=200, n_boot=200, seed=11,
    )
    assert tuple(out) == H.SCHEMA_KEYS
    assert tuple(out["numbers"]) == H.NUMBER_KEYS
    assert out["id"] == "W02"
    assert out["topic"] == "htf_bias"
    assert out["variant"] == "mss5"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["holdout_mean_R"] == pytest.approx(0.066667, abs=1e-5)
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    # disclosure is over train+holdout fills (2 + 3 = 5), not holdout alone
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert isinstance(out["artifact"], str) and out["artifact"].endswith(".py")
    assert "placebo" in out["note"].lower()


def test_result_for_insufficient_beats_good_looking_numbers():
    out = H.result_for(
        "mss15", [_trade(1.0)] * 2, [_trade(1.0)] * 20,
        pooled_universe_r=[1.0] * 20 + [0.0] * 30,
        n_perm=100, n_boot=100, seed=3,
    )
    assert out["gate_result"] == "INSUFFICIENT"
