"""Pure, data-free tests for the W01 entry-timing comparison (research only)."""
from __future__ import annotations

import os
import sys

import numpy as np
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing as E  # noqa: E402

pytestmark = pytest.mark.unit


BULL = {"idx": 2, "dir": "bull", "top": 100.0, "bottom": 99.5}
BEAR = {"idx": 2, "dir": "bear", "top": 101.0, "bottom": 100.5}


def test_next_open_fills_at_immediate_next_bar_without_a_touch():
    o = np.array([100.0, 100.0, 100.0, 101.2, 101.5])
    f = E.next_open_fill(BULL["idx"], o)
    assert f["idx"] == 3
    assert f["fill"] == pytest.approx(101.2)  # no touch required; market entry
    assert E.next_open_fill(len(o) - 1, o) is None
    assert E.next_open_fill(9, o) is None


def test_close_confirm_requires_a_close_beyond_the_near_edge():
    c = np.array([100.0, 100.0, 100.0, 99.9, 100.1, 100.4])
    assert E.close_confirm_fill(BULL, 1, c, 3) is None  # still below the edge
    assert E.close_confirm_fill(BULL, 1, c, 2) is None  # not a later bar
    f = E.close_confirm_fill(BULL, 1, c, 4)
    assert f["idx"] == 4 and f["fill"] == pytest.approx(100.1)

    cb = np.array([101.0, 101.0, 101.0, 100.8, 100.4])
    assert E.close_confirm_fill(BEAR, -1, cb, 3) is None
    f2 = E.close_confirm_fill(BEAR, -1, cb, 4)
    assert f2["fill"] == pytest.approx(100.4)


def test_same_bar_target_is_disclosed_but_never_exited():
    t = np.array([570])
    o = np.array([100.0])
    h = np.array([110.0])
    l = np.array([99.5])
    c = np.array([105.0])
    tr = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    assert tr["exit"] == "time" and tr["exit_px"] == pytest.approx(105.0)
    assert E.same_bar_target_reached(1, h, l, 101.0, 0) is True


def test_gate_is_pre_registered_and_fails_closed():
    assert E.gate(30, 0.01, 0.01, 0.0) == "PASS"
    assert E.gate(29, 0.01, 0.01, 0.0) == "INSUFFICIENT"
    assert E.gate(30, -0.01, 0.01, 0.0) == "FAIL"
    assert E.gate(30, 0.01, 0.10, 0.0) == "FAIL"
    assert E.gate(30, 0.01, 0.01, 0.06) == "FAIL"


def test_matched_placebo_p_is_one_sided_and_seed_stable():
    day = S.Day(
        date="d", t=np.arange(570, 600), o=np.full(30, 100.0),
        h=np.full(30, 100.4), l=np.full(30, 99.6), c=np.full(30, 100.0),
        vol=np.ones(30), vwap=np.full(30, 100.0), atr=np.full(30, 1.0),
        spread=np.full(30, 0.25),
    )
    hi = [{"date": "d", "risk": 1.0, "R": 2.0}]
    lo = [{"date": "d", "risk": 1.0, "R": -2.0}]
    p_hi = E.matched_placebo_p(hi, [day], n_perm=50, seed=7)
    p_lo = E.matched_placebo_p(lo, [day], n_perm=50, seed=7)
    assert p_hi == pytest.approx(E.matched_placebo_p(hi, [day], n_perm=50, seed=7))
    assert 0.0 < p_hi <= 1.0 and 0.0 < p_lo <= 1.0
    assert p_hi < p_lo
