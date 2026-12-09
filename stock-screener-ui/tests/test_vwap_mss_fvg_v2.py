"""Tests for the pre-registered, train-frozen v2 hypothesis test.

Written before ``scripts/research/vwap_mss_fvg/v2.py`` exists (RED first).
No test here reads the holdout to choose a threshold.
"""
from __future__ import annotations

import os
import sys
from types import SimpleNamespace

import numpy as np
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import v2  # noqa: E402

pytestmark = pytest.mark.unit


def _row(date, side=-1, fvg_atr=1.0, cost_risk=0.05, dist_atr=-1.0, R=0.1):
    return {
        "date": date,
        "segment": "train",
        "side": side,
        "fvg_atr": fvg_atr,
        "cost_risk": cost_risk,
        "dist_atr": dist_atr,
        "R": R,
    }


def test_freeze_thresholds_ignores_holdout_rows():
    """A holdout-only row cannot move a threshold, even if passed in by mistake."""
    assert v2.CUT_DATE == "2026-07-14"
    train = [
        _row("2025-07-09", fvg_atr=0.4, cost_risk=0.04, dist_atr=-1.0),
        _row("2025-07-10", fvg_atr=0.6, cost_risk=0.08, dist_atr=-2.0),
        _row("2025-07-14", fvg_atr=0.8, cost_risk=0.12, dist_atr=-3.0),
        _row("2025-07-15", fvg_atr=1.2, cost_risk=0.20, dist_atr=-4.0),
    ]
    clean = v2.freeze_thresholds(train)
    polluted = train + [
        _row("2026-08-01", fvg_atr=99.0, cost_risk=99.0, dist_atr=-99.0),
        _row("2026-09-01", fvg_atr=-99.0, cost_risk=-99.0, dist_atr=99.0),
    ]
    assert v2.freeze_thresholds(polluted) == clean
    assert clean["train_n"] == 4
    assert clean["fvg_atr_min"] == pytest.approx(0.7)
    assert clean["cost_risk_max"] == pytest.approx(0.10)
    assert clean["cut_date"] == v2.CUT_DATE
    assert "train only" in clean["source"].lower()


def test_filter_predicate_all_four_conditions():
    th = {"fvg_atr_min": 0.7, "cost_risk_max": 0.10}
    base = dict(side=-1, fvg_atr=0.8, cost_risk=0.05, dist_atr=-1.5)
    assert v2.passes_filter(base, th) is True
    assert v2.passes_filter({**base, "side": 1}, th) is False
    assert v2.passes_filter({**base, "fvg_atr": 0.69}, th) is False
    assert v2.passes_filter({**base, "fvg_atr": 0.7}, th) is True
    assert v2.passes_filter({**base, "cost_risk": 0.11}, th) is False
    assert v2.passes_filter({**base, "cost_risk": 0.10}, th) is True
    assert v2.passes_filter({**base, "dist_atr": 0.0}, th) is False
    assert v2.passes_filter({**base, "dist_atr": 1.5}, th) is False


def test_verdict_insufficient_when_n_below_30():
    assert v2.MIN_HOLDOUT_N == 30
    assert v2.ALPHA == 0.05
    verdict = v2.verdict(n=29, mean_ci=(0.2, 0.8), permutation_p=0.0001)
    assert verdict["classification"] == "INSUFFICIENT DATA — hypothesis not tested"
    verdict_zero = v2.verdict(n=0, mean_ci=(float("nan"), float("nan")),
                              permutation_p=float("nan"))
    assert verdict_zero["classification"] == "INSUFFICIENT DATA — hypothesis not tested"


def test_verdict_promising_when_all_conditions_met():
    verdict = v2.verdict(n=35, mean_ci=(0.02, 0.40), permutation_p=0.004)
    assert verdict["classification"] == "PROMISING"
    # p at the boundary must NOT be called promising (rule is p < 0.05)
    assert v2.verdict(n=35, mean_ci=(0.02, 0.40),
                      permutation_p=0.05)["classification"] != "PROMISING"


def test_verdict_not_promising_when_ci_crosses_zero():
    assert v2.verdict(n=35, mean_ci=(-0.10, 0.40),
                      permutation_p=0.001)["classification"] == "NOT PROMISING"
    assert v2.verdict(n=35, mean_ci=(0.10, 0.40),
                      permutation_p=0.20)["classification"] == "NOT PROMISING"
    assert v2.verdict(n=35, mean_ci=(0.0, 0.40),
                      permutation_p=0.001)["classification"] == "NOT PROMISING"


def test_r_arithmetic_unchanged():
    """Reuse the study's own formula: R = (gross - fill-bar spread) / risk."""
    from scripts.research.vwap_mss_fvg import strategy as S

    gross, net, risk = 14.705999999998312, 13.293829971179791, 14.705999999998312
    spread = gross - net
    assert S.r_multiple(gross, spread, risk) == pytest.approx(
        0.9039732062546796, abs=1e-12
    )
    assert v2.r_from_trade({"gross": gross, "net": net, "risk": risk}) == pytest.approx(
        0.9039732062546796, abs=1e-12
    )
    with pytest.raises(ValueError):
        S.r_multiple(1.0, 0.1, 0.0)


def test_compute_context_uses_study_definitions():
    """FVG height/ATR at the zone bar; signed (close - VWAP)/ATR and spread/risk at fill."""
    t = np.array([570, 571, 572, 573], dtype=float)
    day = SimpleNamespace(
        t=t,
        c=np.array([100.0, 101.0, 102.0, 103.0]),
        vwap=np.array([99.0, 99.0, 104.0, 99.0]),
        atr=np.array([2.0, 2.0, 4.0, 2.0]),
        spread=np.array([0.5, 0.5, 0.5, 0.8]),
    )
    zone = {"idx": 1, "top": 110.0, "bottom": 104.0, "dir": "bear"}
    trade = {"entry_t": 573, "fvg_idx": 1, "risk": 4.0, "side": -1}
    ctx = v2.compute_context(trade, day, zone)
    assert ctx["fvg_atr"] == pytest.approx(6.0 / 2.0)  # zone-bar ATR
    assert ctx["cost_risk"] == pytest.approx(0.8 / 4.0)  # fill-bar spread
    assert ctx["dist_atr"] == pytest.approx((103.0 - 99.0) / 2.0)  # fill-bar ATR
    assert ctx["below_vwap"] is False
    assert ctx["side"] == -1
    assert ctx["et_hour"] == 9


def test_bootstrap_and_permutation_are_seeded():
    values = [0.5, -1.0, 0.25, 0.75, -0.5]
    a = v2.bootstrap_mean_ci(values, n_resamples=2000, seed=20261129)
    b = v2.bootstrap_mean_ci(values, n_resamples=2000, seed=20261129)
    assert a == b
    assert a[0] <= a[1]
    p1 = v2.permutation_test([0.9, 0.8], values, n_perm=500, seed=7)
    p2 = v2.permutation_test([0.9, 0.8], values, n_perm=500, seed=7)
    assert p1 == p2
    assert 0.0 < p1 <= 1.0
