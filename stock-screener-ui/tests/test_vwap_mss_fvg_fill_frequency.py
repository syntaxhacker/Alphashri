"""Pure, data-free tests for the W04 fill-frequency combinations (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/fill_frequency.py``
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
from scripts.research.vwap_mss_fvg.variants import fill_frequency as F  # noqa: E402

pytestmark = pytest.mark.unit

_DAY = S.Day(
    date="d", t=np.arange(570, 600), o=np.full(30, 100.0),
    h=np.full(30, 100.4), l=np.full(30, 99.6), c=np.full(30, 100.0),
    vol=np.ones(30), vwap=np.full(30, 100.0), atr=np.full(30, 1.0),
    spread=np.full(30, 0.25),
)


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


def test_variants_and_frozen_cell():
    """Exactly three pre-registered combinations, all on the frozen next-open cell."""
    assert F.VARIANTS == (
        "mss5_next_open", "mss_and_bos_next_open", "mss5_next_open_cost",
    )
    assert F.CELL == {
        "swing_length": 5,
        "htf_min": 15,
        "strict_fvg": True,
        "fill_mode": "next_open",
        "vwap_filter": "on",
    }
    assert S.cell_id(F.CELL) == "sl5_htf15_strict_next_open_vwapon"
    assert F.MIN_HOLDOUT_N == 30
    assert F.ALPHA == 0.05
    assert F.MAX_SAME_BAR_SHARE == 0.05
    assert F.N_BOOT == 5000
    assert F.N_PERM == 10_000


def test_frozen_cost_threshold_is_the_v2_value():
    """The cost filter reuses v2's train-frozen threshold verbatim."""
    assert F.COST_RISK_MAX == pytest.approx(0.10009547066807306)
    assert F.COST_KEYS == ("0.5", "1.0", "2.0")


def test_schema_keys_are_exact():
    assert F.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert F.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "cost_sweep",
    )


def test_cost_filter_ok_is_causal_and_fail_closed():
    assert F.cost_filter_ok(0.1, 1.0) is True
    assert F.cost_filter_ok(0.10009547066807306, 1.0) is True
    assert F.cost_filter_ok(0.2, 1.0) is False
    assert F.cost_filter_ok(0.2, 0.0) is False          # non-positive risk
    assert F.cost_filter_ok(float("nan"), 1.0) is False
    assert F.cost_filter_ok(0.2, 1.0, threshold=None) is True


def test_cost_sweep_recomputes_r_from_spread_multiplier():
    trades = [_trade(0.6), _trade(0.6)]  # gross 1.0, spread 0.4, risk 1.0
    cs = F.cost_sweep(trades)
    assert tuple(cs) == F.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert F.cost_survives(cs) is True
    assert F.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(F.cost_sweep([])["2.0"])


def test_shares_are_disclosed_over_train_plus_holdout():
    trades = [
        _trade(1.0, "target", 0),
        _trade(1.0, "target", 3),
        _trade(-1.0, "stop_gap", 2),
    ]
    assert F.same_bar_target_share(trades) == pytest.approx(1 / 3)
    assert F.gap_stop_share(trades) == pytest.approx(1 / 3)
    assert math.isnan(F.same_bar_target_share([]))
    assert math.isnan(F.gap_stop_share([]))


def test_gate_is_pre_registered_and_fails_closed():
    assert F.gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert F.gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert F.gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert F.gate(30, 0.0, 0.01, 0.0, True) == "FAIL"
    assert F.gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert F.gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert F.gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    assert F.gate(30, float("nan"), 0.01, 0.0, True) == "FAIL"
    assert F.gate(30, 0.01, float("nan"), 0.0, True) == "FAIL"


def test_result_for_has_exact_schema_and_honest_numbers():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, "target", 0), _trade(0.1), _trade(-0.2)]
    out = F.result_for(
        "mss5_next_open", train, hold, [_DAY],
        n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == F.SCHEMA_KEYS
    assert tuple(out["numbers"]) == F.NUMBER_KEYS
    assert out["id"] == "W04"
    assert out["topic"] == "fill_frequency"
    assert out["variant"] == "mss5_next_open"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["holdout_mean_R"] == pytest.approx(0.066667, abs=1e-5)
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    # disclosures are over train+holdout fills (5), not holdout alone
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert out["numbers"]["gap_stop_share"] == pytest.approx(0.0)
    assert tuple(out["numbers"]["cost_sweep"]) == F.COST_KEYS
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert isinstance(out["artifact"], str) and out["artifact"].endswith(".py")
    assert "3 variants" in out["note"].lower()


def test_result_for_insufficient_beats_good_looking_numbers():
    out = F.result_for(
        "mss_and_bos_next_open", [_trade(1.0)] * 2, [_trade(1.0)] * 20,
        [_DAY], n_perm=100, n_boot=100, seed=3,
    )
    assert out["gate_result"] == "INSUFFICIENT"
