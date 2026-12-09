"""Pure, data-free tests for the W20 VWAP reclaim/rejection family (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/vwap_reclaim_family.py``
(RED first). These tests never read a parquet and never touch the sealed
holdout: they pin the pre-registered configuration, the causal cross/retest
helpers, the fill honesty inherited from ``strategy.simulate``, the exact result
schema and the locked ledger append.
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
from scripts.research.vwap_mss_fvg.variants import vwap_reclaim_family as W  # noqa: E402

pytestmark = pytest.mark.unit


def _day(t, c, vwap=None, atr=None, o=None, h=None, l=None, spread=0.25):
    t = np.asarray(t, dtype=int)
    c = np.asarray(c, dtype=float)
    n = len(t)
    return S.Day(
        date="d", t=t, o=np.asarray(o if o is not None else c, dtype=float),
        h=np.asarray(h if h is not None else c, dtype=float),
        l=np.asarray(l if l is not None else c, dtype=float),
        c=c, vol=np.ones(n),
        vwap=np.asarray(vwap if vwap is not None else np.full(n, 100.0), dtype=float),
        atr=np.asarray(atr if atr is not None else np.ones(n), dtype=float),
        spread=np.full(n, float(spread)),
    )


def _trade(R=0.5, exit_kind="time", bars=1, risk=1.0, spread=0.4, date="d"):
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread),
        "gross": float(R) * float(risk) + float(spread),
        "fill_bar_profit": False, "gap_exit_at_open": True,
        "same_bar_target": False,
    }


def test_pre_registered_variants_constants_and_schema():
    assert W.VARIANTS == ("reclaim_close", "retest_close", "reclaim_next_open")
    assert W.ENTRY_START == 10 * 60
    assert W.ATR_STOP_FRAC == 0.2
    assert W.RETEST_FRAC == 0.1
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
        "gap_stop_share", "cost_sweep", "nifty_confirm",
    )
    assert W.ID == "W20"
    assert W.TOPIC == "vwap_reclaim_family"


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


def test_crossed_vwap_is_causal_and_windowed():
    day = _day(
        t=[600, 601, 602, 929, 930],
        c=[99.0, 101.0, 100.0, 101.0, 99.0],
        vwap=[100.0, 100.0, 100.0, 100.0, 100.0],
    )
    assert W.crossed_vwap(day, 1, +1) is True   # below -> above after 10:00
    assert W.crossed_vwap(day, 1, -1) is False  # not a short cross
    assert W.crossed_vwap(day, 4, -1) is False  # t == 930, no entry after 15:30
    assert W.crossed_vwap(day, 3, +1) is True
    assert W.crossed_vwap(day, 0, +1) is False  # no prior bar
    later = _day(t=[600, 601], c=[99.0, 99.5])
    assert W.crossed_vwap(later, 1, +1) is False  # still below VWAP
    early = _day(t=[599, 600], c=[99.0, 101.0])
    assert W.crossed_vwap(early, 0, +1) is False  # before 10:00 ET
    nan_vwap = _day(t=[600, 601], c=[99.0, 101.0], vwap=[100.0, float("nan")])
    assert W.crossed_vwap(nan_vwap, 1, +1) is False


def test_stop_level_is_vwap_minus_plus_fraction_of_atr_at_signal_bar():
    assert W.stop_level(100.0, 5.0, +1) == pytest.approx(99.0)
    assert W.stop_level(100.0, 5.0, -1) == pytest.approx(101.0)
    assert math.isnan(W.stop_level(float("nan"), 5.0, +1))


def test_retest_ready_requires_proximity_and_close_on_new_side():
    day = _day(
        t=[600, 601, 602, 603],
        c=[99.0, 101.0, 100.5, 99.9],
        l=[99.0, 100.0, 100.05, 99.0],
        h=[99.5, 101.0, 101.0, 100.0],
        vwap=[100.0] * 4, atr=[1.0] * 4,
    )
    assert W.retest_ready(day, 1, 2, +1) is True   # low within 0.1 ATR, close > VWAP
    assert W.retest_ready(day, 1, 2, -1) is False
    assert W.retest_ready(day, 1, 1, +1) is False  # k must be after the cross
    assert W.retest_ready(day, 2, 1, +1) is False
    far = _day(t=[600, 601, 602], c=[99.0, 101.0, 100.5],
               l=[99.0, 100.0, 100.5], vwap=[100.0] * 3, atr=[1.0] * 3)
    assert W.retest_ready(far, 1, 2, +1) is False  # low 100.5 > 100.1
    no_close = _day(t=[600, 601, 602], c=[99.0, 101.0, 99.9],
                    l=[99.0, 100.0, 100.0], vwap=[100.0] * 3, atr=[1.0] * 3)
    assert W.retest_ready(no_close, 1, 2, +1) is False


def test_simulate_reclaim_never_exits_on_fill_bar_and_gaps_at_open():
    day = _day(
        t=[600, 601, 602, 603],
        c=[100.0, 100.0, 100.0, 100.0],
        o=[100.0, 100.0, 100.0, 100.0],
        h=[100.0, 999.0, 100.0, 100.0],
        l=[100.0, 100.0, 90.0, 100.0],
    )
    # Target would have been touched on the fill bar 1; scan starts at 2 (bar 2
    # trades through the stop) so the would-be target is never taken.
    tr = W.simulate_reclaim(+1, 100.0, 99.0, 101.0, day, 1, 2, 0.25)
    assert tr["exit"] == "stop"
    assert tr["fill_bar_profit"] is False
    assert tr["gap_exit_at_open"] is True
    # Bar 1's high touched the target BEFORE the close fill: disclosed, never taken.
    assert tr["same_bar_target"] is True
    assert W.same_bar_target_share([tr]) == pytest.approx(1.0)
    gap_day = _day(
        t=[600, 601, 602], c=[100.0, 106.0, 106.0],
        o=[100.0, 100.0, 106.0], h=[100.0, 106.0, 106.0], l=[100.0, 99.0, 106.0],
    )
    gap = W.simulate_reclaim(-1, 100.0, 105.0, 90.0, gap_day, 1, 2, 0.25)
    assert gap["exit"] == "stop_gap"
    assert gap["exit_px"] == pytest.approx(106.0)
    assert gap["gap_exit_at_open"] is True
    assert W.gap_stop_share([gap]) == pytest.approx(1.0)


def test_fill_honesty_ok_is_strict():
    assert W.fill_honesty_ok([_trade()]) is True
    bad = _trade()
    bad["fill_bar_profit"] = True
    assert W.fill_honesty_ok([bad]) is False
    bad2 = _trade()
    bad2["gap_exit_at_open"] = False
    assert W.fill_honesty_ok([bad2]) is False
    assert W.fill_honesty_ok([]) is True
    assert W.fill_honesty_ok([_trade(exit_kind="target")]) is True


def test_cost_sweep_gate_and_shares_are_pre_registered():
    trades = [_trade(0.6), _trade(0.6)]
    cs = W.cost_sweep(trades)
    assert tuple(cs) == W.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert W.cost_survives(cs) is True
    assert W.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(W.cost_sweep([])["2.0"])
    assert W.primary_gate(30, 0.01, 0.01, 0.0, True, True) == "PASS"
    assert W.primary_gate(29, 0.01, 0.01, 0.0, True, True) == "INSUFFICIENT"
    assert W.primary_gate(30, -0.01, 0.01, 0.0, True, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.05, 0.0, True, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.06, True, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.0, False, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.0, True, False) == "FAIL"
    assert W.primary_gate(30, float("nan"), 0.01, 0.0, True, True) == "FAIL"


def test_final_gate_requires_nifty_confirmation_only_for_primary_pass():
    assert W.final_gate("PASS", True) == "PASS"
    assert W.final_gate("PASS", False) == "FAIL"
    assert W.final_gate("FAIL", True) == "FAIL"
    assert W.final_gate("INSUFFICIENT", True) == "INSUFFICIENT"


def test_result_for_exact_schema_and_nifty_not_run_when_primary_fails(monkeypatch):
    monkeypatch.setattr(W.E, "matched_placebo_p", lambda *a, **k: 0.01)
    hold = [_trade(-0.2) for _ in range(5)]
    calls = []

    def runner(variant):
        calls.append(variant)
        return {"status": "run", "survives": True}

    out = W.result_for(
        "reclaim_close", [_trade(0.1)], hold, [], n_perm=10, n_boot=100,
        nifty_runner=runner,
    )
    assert tuple(out) == W.SCHEMA_KEYS
    assert tuple(out["numbers"]) == W.NUMBER_KEYS
    assert out["id"] == "W20"
    assert out["topic"] == "vwap_reclaim_family"
    assert out["variant"] == "reclaim_close"
    assert out["numbers"]["train_n"] == 1
    assert out["numbers"]["holdout_n"] == 5
    assert out["gate_result"] == "INSUFFICIENT"
    assert out["numbers"]["nifty_confirm"] == "not run"
    assert calls == []
    assert "3 variants" in out["note"].lower()
    assert W.GATE_TEXT in out["note"]


def test_result_for_runs_nifty_only_on_primary_pass(monkeypatch):
    monkeypatch.setattr(W.E, "matched_placebo_p", lambda *a, **k: 0.01)
    train = [_trade(0.5) for _ in range(4)]
    hold = [_trade(0.5) for _ in range(30)]
    calls = []

    def ok_runner(variant):
        calls.append(variant)
        return {"status": "run", "survives": True}

    good = W.result_for(
        "retest_close", train, hold, [], n_perm=10, n_boot=100, nifty_runner=ok_runner
    )
    assert good["gate_result"] == "PASS"
    assert calls == ["retest_close"]
    assert good["numbers"]["nifty_confirm"]["survives"] is True

    calls.clear()

    def bad_runner(variant):
        calls.append(variant)
        return {"status": "run", "survives": False}

    bad = W.result_for(
        "retest_close", train, hold, [], n_perm=10, n_boot=100, nifty_runner=bad_runner
    )
    assert bad["gate_result"] == "FAIL"
    assert calls == ["retest_close"]


def test_ledger_append_is_locked_and_appends_one_row(tmp_path):
    path = tmp_path / "LEDGER.md"
    path.write_text("header\nrow-1\n")
    W.append_ledger_row("row-2\n", path=str(path))
    assert path.read_text() == "header\nrow-1\nrow-2\n"
    W.append_ledger_row("row-3\n", path=str(path))
    assert path.read_text().splitlines() == ["header", "row-1", "row-2", "row-3"]
