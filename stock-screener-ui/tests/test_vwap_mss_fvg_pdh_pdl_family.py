"""Pure, data-free tests for the W21 prior-day-high/low sweep family (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/pdh_pdl_family.py``
(RED first). These tests never read a parquet and never touch the v1 holdout:
they pin the three PRE-REGISTERED variants, the causal prior-session extreme,
the sweep signals, one-trade-per-level-per-session, the entry cutoff, the
inherited fill honesty, the exact result schema, the fail-closed gate and the
locked single-row ledger append.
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
from scripts.research.vwap_mss_fvg.variants import pdh_pdl_family as W  # noqa: E402

pytestmark = pytest.mark.unit


def _day(
    t: list[int],
    h: list[float],
    l: list[float],
    o: list[float] | None = None,
    c: list[float] | None = None,
    vwap: list[float] | None = None,
    atr: list[float] | None = None,
    spread: float = 0.25,
    date: object = "d",
) -> S.Day:
    n = len(t)
    o = o if o is not None else [100.0] * n
    c = c if c is not None else [(hi + lo) / 2.0 for hi, lo in zip(h, l)]
    vwap = vwap if vwap is not None else [100.0] * n
    atr = atr if atr is not None else [1.0] * n
    return S.Day(
        date=date,
        t=np.asarray(t, dtype=int),
        o=np.asarray(o, dtype=float),
        h=np.asarray(h, dtype=float),
        l=np.asarray(l, dtype=float),
        c=np.asarray(c, dtype=float),
        vol=np.ones(n),
        vwap=np.asarray(vwap, dtype=float),
        atr=np.asarray(atr, dtype=float),
        spread=np.full(n, spread, dtype=float),
    )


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


# --------------------------------------------------------------------------
# pre-registration / schema
# --------------------------------------------------------------------------

def test_pre_registered_variants_constants_and_schema():
    assert W.VARIANTS == (
        "sweep_reclaim", "sweep_closebeyond", "sweep_vwap_confirm",
    )
    assert W.SCHEMA_KEYS == (
        "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
    )
    assert W.NUMBER_KEYS == (
        "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
        "holdout_ci_low", "placebo_p", "same_bar_target_share",
        "gap_stop_share", "cost_sweep", "nifty_confirm",
    )
    assert W.COST_KEYS == ("0.5", "1.0", "2.0")
    assert W.ID == "W21"
    assert W.TOPIC == "pdh_pdl_family"
    assert W.MIN_HOLDOUT_N == 30
    assert W.ALPHA == 0.05
    assert W.MAX_SAME_BAR_SHARE == 0.05
    assert W.N_BOOT == 5000
    assert W.N_PERM == 10_000
    assert W.ATR_FRAC == 0.1
    assert W.CUT_DATE == "2026-07-14"
    assert W.NY_SPEC.rth_open == S.RTH_OPEN
    assert W.NY_SPEC.last_entry == S.LAST_ENTRY
    assert W.NIFTY_SPEC.last_entry == 915
    assert W.NIFTY_CUT == "2026-05-15"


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


# --------------------------------------------------------------------------
# causal prior-session extreme
# --------------------------------------------------------------------------

def test_previous_extreme_uses_completed_prior_rth_bars_only():
    prev = _day(
        [570, 571, 572, 960], [110.0, 112.0, 108.0, 999.0],
        [99.0, 98.0, 97.0, 1.0],
    )
    # t=960 is at the RTH close boundary -> excluded from both extremes.
    assert W.previous_extreme(prev, "high", W.NY_SPEC) == pytest.approx(112.0)
    assert W.previous_extreme(prev, "low", W.NY_SPEC) == pytest.approx(97.0)
    assert W.previous_extreme(_day([], [], []), "high", W.NY_SPEC) is None


# --------------------------------------------------------------------------
# sweep signals
# --------------------------------------------------------------------------

def test_sweep_reclaim_short_after_failed_high_sweep():
    day = _day([570, 571], [113.0, 101.0], [99.0, 99.0],
               o=[100.0, 108.0], c=[111.0, 100.0], vwap=[100.0, 100.0])
    sig = W.sweep_signal("sweep_reclaim", day, 0, 112.0, 97.0, W.NY_SPEC)
    assert sig is not None
    side, stop, level = sig
    assert side == -1
    assert stop == pytest.approx(112.0 + W.ATR_FRAC * 1.0)
    assert level == "high"


def test_sweep_reclaim_long_after_failed_low_sweep():
    day = _day([570, 571], [101.0, 101.0], [96.0, 99.0],
               o=[100.0, 99.0], c=[98.0, 100.0], vwap=[100.0, 100.0])
    sig = W.sweep_signal("sweep_reclaim", day, 0, 112.0, 97.0, W.NY_SPEC)
    assert sig is not None
    side, stop, level = sig
    assert side == +1
    assert stop == pytest.approx(97.0 - W.ATR_FRAC * 1.0)
    assert level == "low"


def test_sweep_closebeyond_is_continuation_in_sweep_direction():
    up = _day([570], [113.0], [100.0], c=[113.0], o=[100.0])
    sig_up = W.sweep_signal("sweep_closebeyond", up, 0, 112.0, 97.0, W.NY_SPEC)
    assert sig_up is not None
    assert sig_up[0] == +1
    assert sig_up[1] == pytest.approx(112.0 - W.ATR_FRAC)

    dn = _day([570], [100.0], [96.0], c=[96.0], o=[100.0])
    sig_dn = W.sweep_signal("sweep_closebeyond", dn, 0, 112.0, 97.0, W.NY_SPEC)
    assert sig_dn is not None
    assert sig_dn[0] == -1
    assert sig_dn[1] == pytest.approx(97.0 + W.ATR_FRAC)


def test_vwap_confirm_requires_close_on_correct_side():
    day = _day([570], [113.0], [99.0], c=[111.0], vwap=[112.0])
    assert W.sweep_signal("sweep_vwap_confirm", day, 0, 112.0, 97.0,
                          W.NY_SPEC) is not None
    day.vwap = np.array([110.0])  # close 111 > vwap 110 -> no short confirm
    assert W.sweep_signal("sweep_vwap_confirm", day, 0, 112.0, 97.0,
                          W.NY_SPEC) is None
    # reclaim without VWAP still fires on the same bar
    assert W.sweep_signal("sweep_reclaim", day, 0, 112.0, 97.0,
                          W.NY_SPEC) is not None


def test_no_signal_without_a_sweep_or_with_nonfinite_bar():
    day = _day([570], [111.0], [99.0], c=[110.0])  # high 111 < prev high 112
    assert W.sweep_signal("sweep_reclaim", day, 0, 112.0, 97.0, W.NY_SPEC) is None
    bad = _day([570], [113.0], [99.0], c=[float("nan")])
    assert W.sweep_signal("sweep_reclaim", bad, 0, 112.0, 97.0, W.NY_SPEC) is None


# --------------------------------------------------------------------------
# one trade per prior level per session, no late entry, fill honesty
# --------------------------------------------------------------------------

def test_one_trade_per_prior_level_per_session():
    prev = _day([570, 571], [112.0, 110.0], [98.0, 97.0], date="prev")
    # Two separate failed sweeps of the SAME prior high; only the first is taken.
    day = _day(
        [570, 571, 572, 573],
        [113.0, 101.0, 113.0, 101.0],
        [99.0, 99.0, 99.0, 99.0],
        o=[100.0, 108.0, 100.0, 108.0],
        c=[111.0, 100.0, 111.0, 100.0],
        date="cur",
    )
    trades = W.collect_trades([prev, day], "sweep_reclaim")
    high_trades = [tr for tr in trades if tr["level"] == "high"]
    assert len(high_trades) == 1
    assert high_trades[0]["signal_t"] == 570


def test_no_entry_at_or_after_last_entry():
    prev = _day([570], [112.0], [97.0], date="prev")
    # Signal at 929 (< 930) but the fill bar opens at 930 -> rejected.
    day = _day([929, 930], [113.0, 101.0], [99.0, 99.0],
               o=[100.0, 108.0], c=[111.0, 100.0], date="cur")
    assert W.collect_trades([prev, day], "sweep_reclaim") == []
    # Signal itself at/after the cutoff -> rejected.
    day2 = _day([930, 931], [113.0, 101.0], [99.0, 99.0],
                o=[100.0, 108.0], c=[111.0, 100.0], date="cur")
    assert W.collect_trades([prev, day2], "sweep_reclaim") == []


def test_fill_honesty_inherited_from_strategy_simulate():
    prev = _day([570], [112.0], [97.0], date="prev")
    # A later bar opens through the short stop -> stop_gap fill at its open.
    gp = _day([570, 571, 572], [113.0, 101.0, 114.0], [99.0, 99.0, 108.0],
              o=[100.0, 108.0, 114.0], c=[111.0, 100.0, 113.0], date="cur")
    trades = W.collect_trades([prev, gp], "sweep_reclaim")
    assert trades
    assert trades[0]["exit"] == "stop_gap"
    assert trades[0]["exit_px"] == pytest.approx(114.0)
    # No profit exit on the entry-fill bar, by construction of S.simulate.
    day = _day([570, 571, 572], [113.0, 150.0, 101.0], [99.0, 99.0, 99.0],
               o=[100.0, 108.0, 100.0], c=[111.0, 108.0, 100.0], date="cur")
    trades2 = W.collect_trades([prev, day], "sweep_reclaim")
    assert trades2
    assert not (trades2[0]["exit"] == "target" and trades2[0]["bars"] == 0)
    assert W.same_bar_target_share(trades2) == pytest.approx(0.0)
    assert W.gap_stop_share(trades) == pytest.approx(1.0)


def test_entry_opening_through_the_stop_is_skipped():
    prev = _day([570], [112.0], [97.0], date="prev")
    day = _day([570, 571], [113.0, 101.0], [99.0, 99.0],
               o=[100.0, 114.0], c=[111.0, 100.0], date="cur")
    assert W.collect_trades([prev, day], "sweep_reclaim") == []


def test_first_session_has_no_prior_level():
    day = _day([570, 571], [113.0, 101.0], [99.0, 99.0],
               o=[100.0, 108.0], c=[111.0, 100.0], date="cur")
    assert W.collect_trades([day], "sweep_reclaim") == []


# --------------------------------------------------------------------------
# statistics / gate
# --------------------------------------------------------------------------

def test_cost_sweep_matches_base_r_at_1x():
    trades = [_trade(0.6), _trade(0.6)]
    cs = W.cost_sweep(trades)
    assert tuple(cs) == W.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert W.cost_survives(cs) is True
    assert W.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(W.cost_sweep([])["2.0"])


def test_gate_is_fail_closed_and_requires_nifty_for_d():
    sweep = {"0.5": 0.8, "1.0": 0.6, "2.0": 0.2}
    assert W.primary_gate(30, 0.01, 0.01, 0.0, sweep) == "PASS"
    assert W.primary_gate(29, 0.01, 0.01, 0.0, sweep) == "INSUFFICIENT"
    assert W.primary_gate(30, -0.01, 0.01, 0.0, sweep) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.05, 0.0, sweep) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.06, sweep) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.0, {"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) == "FAIL"
    assert W.primary_gate(30, float("nan"), 0.01, 0.0, sweep) == "FAIL"
    # Gate (d) is mandatory: a primary PASS without NIFTY confirmation is not validated.
    assert W.final_gate("PASS", "not_run") == "FAIL"
    assert W.final_gate("PASS", "PASS holdout_n=40 mean_R=+0.2") == "PASS"
    assert W.final_gate("FAIL", "not_run") == "FAIL"
    assert W.final_gate("INSUFFICIENT", "not_run") == "INSUFFICIENT"


def test_matched_placebo_is_seeded_bounded_and_fail_closed():
    day = _day([570, 571, 572], [101.0, 100.5, 100.4], [99.0, 99.5, 99.8])
    trades = [_trade(0.4, date="d")]
    p1 = W.matched_placebo(trades, [day], n_perm=64, seed=7)
    p2 = W.matched_placebo(trades, [day], n_perm=64, seed=7)
    assert p1 == pytest.approx(p2)
    assert 0.0 < p1 <= 1.0
    assert math.isnan(W.matched_placebo([], [day], n_perm=8))


# --------------------------------------------------------------------------
# result schema / note / nifty confirm / ledger
# --------------------------------------------------------------------------

def test_result_for_exact_schema_and_honest_disclosure():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, "target", 0), _trade(0.1), _trade(-0.2)]
    out = W.result_for(
        "sweep_reclaim", train, hold, [_day([570], [101.0], [99.0])],
        n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == W.SCHEMA_KEYS
    assert tuple(out["numbers"]) == W.NUMBER_KEYS
    assert out["id"] == "W21"
    assert out["topic"] == "pdh_pdl_family"
    assert out["variant"] == "sweep_reclaim"
    assert out["numbers"]["train_n"] == 2
    assert out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["train_mean_R"] == pytest.approx(0.05)
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert out["numbers"]["gap_stop_share"] == pytest.approx(0.0)
    assert out["numbers"]["nifty_confirm"] == "not_run"
    assert out["gate_result"] == "INSUFFICIENT"
    assert 0.0 <= out["numbers"]["placebo_p"] <= 1.0
    assert "3 variants" in out["note"].lower()
    assert W.GATE_TEXT in out["note"]


def test_nifty_adapter_accepts_injected_days_and_is_deterministic():
    prev = _day([555, 556], [24150.0, 24145.0], [24100.0, 24105.0], date="np")
    cur = _day([555, 556, 557], [24160.0, 24145.0, 24145.0],
               [24095.0, 24100.0, 24100.0], o=[24140.0, 24135.0, 24135.0],
               c=[24145.0, 24135.0, 24135.0], date="nc")
    a = W.nifty_confirm_adapter("sweep_reclaim", days=[prev, cur], n_perm=32, n_boot=32)
    b = W.nifty_confirm_adapter("sweep_reclaim", days=[prev, cur], n_perm=32, n_boot=32)
    assert a == b
    assert isinstance(a, str)
    assert any(tok in a for tok in ("PASS", "FAIL", "INSUFFICIENT"))
    assert "holdout_n=" in a
    assert W.nifty_confirm_adapter("sweep_reclaim", days=[], n_perm=8, n_boot=8).startswith(
        "INSUFFICIENT"
    )


def test_ledger_append_is_locked_and_appends_one_row(tmp_path):
    path = tmp_path / "LEDGER.md"
    path.write_text("header\nrow-1\n")
    W.append_ledger_row("| W21 | a | b | c | d | e | f |\n", path=str(path))
    assert path.read_text().splitlines() == [
        "header", "row-1", "| W21 | a | b | c | d | e | f |",
    ]
    W.append_ledger_row("| W22 | a | b | c | d | e | f |\n", path=str(path))
    assert path.read_text().splitlines()[-1] == "| W22 | a | b | c | d | e | f |"
