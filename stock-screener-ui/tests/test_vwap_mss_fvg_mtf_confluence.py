"""Pure, data-free tests for the W09 multi-timeframe FVG confluence variants.

Written before ``scripts/research/vwap_mss_fvg/variants/mtf_confluence.py``
(RED first). These are unit tests of pure helpers only: they never read the
parquet and never look at the holdout to choose a threshold.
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
from scripts.research.vwap_mss_fvg.variants import mtf_confluence as M  # noqa: E402

pytestmark = pytest.mark.unit


_DAY = S.Day(
    date="d", t=np.arange(600, 630), o=np.full(30, 100.8),
    h=np.full(30, 101.5), l=np.full(30, 100.4), c=np.full(30, 101.0),
    vol=np.ones(30), vwap=np.full(30, 100.0), atr=np.full(30, 1.0),
    spread=np.full(30, 0.25),
)
_ONE_ZONE = {"idx": 2, "dir": "bull", "top": 101.0, "bottom": 100.5}
_HTF_BULL = {
    "dir": "bull", "top": 101.0, "bottom": 100.5,
    "htf_idx": 1, "usable_local": 2, "broken_local": None,
}


def _trade(
    R: float,
    exit_kind: str = "time",
    bars: int = 0,
    date: object = "d",
    risk: float = 1.0,
    spread: float = 0.4,
) -> dict:
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread),
        "gross": float(R) * float(risk) + float(spread),
    }


def test_variants_and_frozen_cell():
    assert M.VARIANTS == (
        "no_confluence", "fvg5_and_1m", "fvg15_and_1m", "fvg5_prior_bias",
    )
    assert M.CELL == F.CELL
    assert S.cell_id(M.CELL) == "sl5_htf15_strict_next_open_vwapon"
    assert M.SWING == 5
    assert M.HTF_BIAS_MIN == 5
    assert M.TOL_ATR_FRAC == pytest.approx(0.1)
    assert M.HTF_STRICT is True
    assert M.MIN_HOLDOUT_N == 30
    assert M.ALPHA == 0.05
    assert M.MAX_SAME_BAR_SHARE == 0.05
    assert M.N_BOOT == 5000
    assert M.N_PERM == 10_000


def test_schema_keys_are_exact():
    assert M.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert M.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "skipped_no_confluence", "cost_sweep", "delta_vs_baseline_R",
    )
    assert M.COST_KEYS == ("0.5", "1.0", "2.0")
    assert M.ITEM.endswith("W09_mtf_confluence.json")
    assert M.ARTIFACT.endswith("variants/mtf_confluence.py")


def test_zone_touch_overlap_and_atr_tolerance():
    """Confluence = overlap of the two zones, widened by 0.1 * ATR14."""
    assert M.zone_touch(100.0, 101.0, 100.0, 102.0, 1.0) is True
    assert M.zone_touch(100.0, 101.0, 101.05, 102.0, 1.0) is True
    assert M.zone_touch(100.0, 101.0, 101.2, 102.0, 1.0) is False
    assert M.zone_touch(100.0, 101.0, 99.0, 99.8, 1.0) is False
    assert M.zone_touch(100.0, 101.0, 99.9, 100.5, 1.0) is True
    assert M.zone_touch(100.0, 101.0, 100.0, 102.0, float("nan")) is False


def test_last_prior_zone_before_mss():
    zones = [
        {"htf_idx": 3, "dir": "bull"},
        {"htf_idx": 7, "dir": "bear"},
        {"htf_idx": 11, "dir": "bull"},
    ]
    assert M.last_prior_zone(zones, 10)["htf_idx"] == 7
    assert M.last_prior_zone(zones, 3) is None
    assert M.last_prior_zone([], 10) is None


def test_no_confluence_never_filters():
    assert M.confluence_ok(
        "no_confluence", 1, _ONE_ZONE, 1.0, [], 0, 2,
    ) is True


def test_zone_confluence_requires_alignment_causality_and_unfilled():
    base = dict(
        variant="fvg5_and_1m", side=1, fvg_zone=_ONE_ZONE,
        one_atr=1.0, htf_zones=[_HTF_BULL], mss_htf_idx=0, decision_local_idx=2,
    )
    assert M.confluence_ok(**base) is True
    opposite = {**base, "htf_zones": [{**_HTF_BULL, "dir": "bear"}]}
    assert M.confluence_ok(**opposite) is False
    future = {**base, "htf_zones": [{**_HTF_BULL, "usable_local": 3}]}
    assert M.confluence_ok(**future) is False
    filled = {**base, "htf_zones": [{**_HTF_BULL, "broken_local": 2}]}
    assert M.confluence_ok(**filled) is False
    break_later = {**base, "htf_zones": [{**_HTF_BULL, "broken_local": 3}]}
    assert M.confluence_ok(**break_later) is True


def test_prior_bias_uses_last_fvg_before_mss():
    zones = [
        {"htf_idx": 3, "dir": "bull", "top": 2.0, "bottom": 1.0,
         "usable_local": 0, "broken_local": None},
        {"htf_idx": 7, "dir": "bear", "top": 2.0, "bottom": 1.0,
         "usable_local": 0, "broken_local": None},
        {"htf_idx": 9, "dir": "bull", "top": 2.0, "bottom": 1.0,
         "usable_local": 0, "broken_local": None},
    ]
    common = dict(
        variant="fvg5_prior_bias", side=-1, fvg_zone=_ONE_ZONE,
        one_atr=1.0, decision_local_idx=2,
    )
    assert M.confluence_ok(**common, htf_zones=zones, mss_htf_idx=8) is True
    assert M.confluence_ok(**common, htf_zones=zones, mss_htf_idx=10) is False
    assert M.confluence_ok(**common, htf_zones=[], mss_htf_idx=10) is False


def test_unknown_variant_is_rejected():
    with pytest.raises(ValueError):
        M.confluence_ok("nope", 1, _ONE_ZONE, 1.0, [], 0, 2)


def test_gate_is_pre_registered_and_fails_closed():
    assert M.gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert M.gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert M.gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert M.gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert M.gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert M.gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    assert M.gate(30, float("nan"), 0.01, 0.0, True) == "FAIL"
    assert M.gate(30, 0.01, float("nan"), 0.0, True) == "FAIL"


def test_result_for_has_exact_schema_and_honest_numbers():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, "target", 0), _trade(0.1), _trade(-0.2)]
    out = M.result_for(
        "fvg5_and_1m", train, hold, [_DAY], baseline_hold_mean=0.1,
        skipped=7, n_perm=100, n_boot=100, seed=11,
        note_context="four variants disclosed",
    )
    assert tuple(out) == M.SCHEMA_KEYS
    assert tuple(out["numbers"]) == M.NUMBER_KEYS
    assert out["id"] == "W09"
    assert out["topic"] == "mtf_confluence"
    assert out["variant"] == "fvg5_and_1m"
    n = out["numbers"]
    assert n["train_n"] == 2
    assert n["holdout_n"] == 3
    assert n["train_mean_R"] == pytest.approx(0.05)
    assert n["holdout_mean_R"] == pytest.approx(0.066667, abs=1e-5)
    assert n["skipped_no_confluence"] == 7
    assert n["delta_vs_baseline_R"] == pytest.approx(-0.033333, abs=1e-5)
    assert n["same_bar_target_share"] == pytest.approx(1 / 5)
    assert tuple(n["cost_sweep"]) == M.COST_KEYS
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")
    assert "4 variants" in out["note"].lower()
    assert "second instrument" in out["note"].lower()
    assert "four variants disclosed" in out["note"]


def test_result_for_baseline_delta_is_zero():
    out = M.result_for(
        "no_confluence", [_trade(0.2)], [_trade(0.3)][:1], [_DAY],
        baseline_hold_mean=0.3, skipped=0, n_perm=50, n_boot=50, seed=3,
    )
    assert out["numbers"]["delta_vs_baseline_R"] == 0.0
    assert out["numbers"]["skipped_no_confluence"] == 0


def test_collect_mtf_no_confluence_matches_w04_exactly():
    """The baseline path must reproduce the frozen W04 combination byte-for-byte."""
    mss = {"d": [{"idx": 0, "dir": 1, "htf_idx": 2}]}
    fvg = {"d": [_ONE_ZONE]}
    w04 = F.collect_combo([_DAY], mss, fvg, cost_filter=False)
    mtf, skipped = M.collect_mtf([_DAY], mss, fvg, "no_confluence", {})
    assert skipped == 0
    assert mtf == w04


def test_collect_mtf_confluence_skips_at_decision_time():
    """A missing HTF confluence rejects the would-be entry and counts it once."""
    mss = {"d": [{"idx": 0, "dir": 1, "htf_idx": 2}]}
    fvg = {"d": [_ONE_ZONE]}
    trades, skipped = M.collect_mtf(
        [_DAY], mss, fvg, "fvg5_and_1m", {"d": []},
    )
    assert trades == []
    assert skipped == 1
    trades, skipped = M.collect_mtf(
        [_DAY], mss, fvg, "fvg5_and_1m", {"d": [_HTF_BULL]},
    )
    assert len(trades) == 1
    assert skipped == 0
