"""Pure, data-free tests for the W19 NY-session ORB family study (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/orb_family.py`` (RED
first). These tests never read the parquet and never touch the holdout: they
pin the pre-registered configuration, the no-lookahead opening range, the
fill honesty inherited from ``strategy.simulate``, the fail-closed gate and
the exact result schema.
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
from scripts.research.vwap_mss_fvg.variants import orb_family as W  # noqa: E402

pytestmark = pytest.mark.unit


def _day(
    n: int = 60,
    t0: int = 570,
    spread: float = 0.25,
    range_hi: float = 101.0,
    range_lo: float = 99.0,
    vwap: float = 100.0,
    date: object = "d",
) -> S.Day:
    t = np.arange(t0, t0 + n, dtype=int)
    o = np.full(n, 100.0)
    h = np.full(n, range_hi)
    l = np.full(n, range_lo)
    c = np.full(n, 100.0)
    return S.Day(
        date=date, t=t, o=o, h=h, l=l, c=c, vol=np.ones(n),
        vwap=np.full(n, vwap), atr=np.ones(n), spread=np.full(n, spread),
    )


def _trade(
    R: float,
    exit_kind: str = "target",
    bars: int = 1,
    date: object = "d",
    risk: float = 1.0,
    spread: float = 0.25,
) -> dict:
    return {
        "R": float(R), "exit": exit_kind, "bars": int(bars), "date": date,
        "risk": float(risk), "spread": float(spread),
        "gross": float(R) * float(risk) + float(spread),
    }


def test_pre_registered_config_and_exact_schema():
    assert W.VARIANTS == ("orb15", "orb30", "orb15_no_vwap")
    assert W.RANGE_LEN_MIN == {"orb15": 15, "orb30": 30, "orb15_no_vwap": 15}
    assert W.VWAP_ON == {"orb15": True, "orb30": True, "orb15_no_vwap": False}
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
    assert W.CUT_DATE == "2026-07-14"
    assert W.ID == "W19"
    assert W.TOPIC == "orb_family"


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


def test_range_end_is_fixed_before_first_candidate_bar():
    assert W.range_end("orb15") == 585          # 09:30 + 15m = 09:45 ET
    assert W.range_end("orb30") == 600          # 09:30 + 30m = 10:00 ET
    assert W.range_end("orb15_no_vwap") == 585
    assert W.range_end("orb15", session_open=555) == 570  # 09:15 + 15m IST
    assert W.vwap_enabled("orb15") is True
    assert W.vwap_enabled("orb30") is True
    assert W.vwap_enabled("orb15_no_vwap") is False
    with pytest.raises(ValueError):
        W.range_end("unknown")


def test_range_ignores_bars_after_its_last_bar_closes():
    day = _day(n=40)
    j = 585 - 570
    day.c[j], day.h[j], day.l[j] = 102.0, 102.5, 100.5
    day.h[30] = 500.0                            # a print after 09:45
    day.l[31] = 1.0
    cand = W.orb_candidate(day, "orb15")
    assert cand is not None and cand["ok"] is True
    assert cand["range_high"] == pytest.approx(101.0)
    assert cand["range_low"] == pytest.approx(99.0)


def test_first_close_beyond_range_sets_side_and_opposite_edge_stop():
    day = _day(n=40)
    j = 585 - 570                                # first post-range bar
    day.c[j] = 102.0                             # closes above range high
    day.h[j], day.l[j] = 102.5, 100.5
    cand = W.orb_candidate(day, "orb15")
    assert cand["ok"] is True
    assert cand["side"] == 1
    assert cand["entry"] == pytest.approx(102.0)
    assert cand["stop"] == pytest.approx(99.0)   # opposite range edge
    assert cand["range_high"] == pytest.approx(101.0)
    assert cand["j"] == j

    short = _day(n=40)
    short.c[j], short.h[j], short.l[j] = 98.0, 99.5, 97.5
    cand_s = W.orb_candidate(short, "orb15")
    assert cand_s["ok"] is True and cand_s["side"] == -1
    assert cand_s["stop"] == pytest.approx(101.0)


def test_vwap_filter_and_attribution_variant():
    day = _day(n=40, vwap=103.0)                 # close 102 < VWAP 103
    j = 585 - 570
    day.c[j], day.h[j], day.l[j] = 102.0, 102.5, 100.5
    rejected = W.orb_candidate(day, "orb15")
    assert rejected["ok"] is False and rejected["reason"] == "vwap"
    accepted = W.orb_candidate(day, "orb15_no_vwap")
    assert accepted["ok"] is True and accepted["side"] == 1


def test_no_entry_after_last_entry_and_entry_bar_through_stop():
    late_day = _day(n=30)                        # ends at t=599, no orb15 candidate
    assert W.orb_candidate(late_day, "orb30") is None
    day = _day(n=40)
    j = 585 - 570
    day.c[j], day.h[j], day.l[j] = 102.0, 102.5, 98.0  # entry bar pierces stop
    cand = W.orb_candidate(day, "orb15")
    assert cand["ok"] is False and cand["reason"] == "entry_bar_stop"


def test_collect_orb_is_one_trade_per_session_and_fill_honest():
    day = _day(n=60, date="d")
    j = 585 - 570
    day.c[j], day.h[j], day.l[j] = 102.0, 102.5, 100.5
    day.l[j + 1:] = 100.0                        # keep the stop intact
    day.c[j + 1], day.h[j + 1] = 104.0, 106.0     # second breakout, must be ignored
    trades, skipped = W.collect_orb([day], "orb15")
    assert len(trades) == 1
    tr = trades[0]
    assert tr["entry"] == pytest.approx(102.0)
    assert tr["stop"] == pytest.approx(99.0)
    assert tr["exit"] == "target"
    assert tr["bars"] >= 1                       # no profit exit on the fill bar
    assert W.same_bar_target_share(trades) == 0.0
    assert int(skipped) == 0

    gap = _day(n=60)
    gap.c[j], gap.h[j], gap.l[j] = 102.0, 102.5, 100.5
    gap.o[j + 1] = 98.0                          # opens through the long stop
    gap.h[j + 1] = 98.0
    gap.l[j + 1] = 97.5
    gap_trades, _ = W.collect_orb([gap], "orb15")
    assert gap_trades[0]["exit"] == "stop_gap"
    assert gap_trades[0]["exit_px"] == pytest.approx(98.0)
    assert W.gap_stop_share(gap_trades) == 1.0


def test_cost_sweep_gate_and_nifty_gate_are_pre_registered():
    trades = [_trade(0.6, spread=0.4), _trade(0.6, spread=0.4)]
    cs = W.cost_sweep(trades)
    assert tuple(cs) == W.COST_KEYS
    assert cs["0.5"] == pytest.approx(0.8)
    assert cs["1.0"] == pytest.approx(0.6)
    assert cs["2.0"] == pytest.approx(0.2)
    assert W.cost_survives(cs) is True
    assert W.cost_survives({"0.5": 0.8, "1.0": 0.6, "2.0": -0.1}) is False
    assert math.isnan(W.cost_sweep([])["2.0"])
    assert W.primary_gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert W.primary_gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert W.primary_gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert W.primary_gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    ok_nifty = {
        "holdout_n": 30, "ci_low": 0.01, "placebo_p": 0.01,
        "same_bar_target_share": 0.0, "cost_sweep_2x": 0.2,
    }
    assert W.nifty_gate(ok_nifty) is True
    assert W.nifty_gate({**ok_nifty, "holdout_n": 29}) is False
    assert W.nifty_gate({**ok_nifty, "cost_sweep_2x": -0.1}) is False


def test_result_for_exact_schema_and_no_nifty_when_primary_fails(monkeypatch):
    monkeypatch.setattr(W.E, "matched_placebo_p", lambda *a, **k: 0.20)
    hold = [_trade(0.1, bars=2), _trade(-0.2, bars=1)]
    called = []

    def runner():
        called.append(1)
        raise AssertionError("NIFTY must not run when the primary failed")

    out = W.result_for(
        "orb15", [_trade(0.2)], hold, [_day(n=20)],
        n_perm=50, n_boot=50, seed=11, nifty_runner=runner,
    )
    assert tuple(out) == W.SCHEMA_KEYS
    assert tuple(out["numbers"]) == W.NUMBER_KEYS
    assert out["id"] == "W19" and out["topic"] == "orb_family"
    assert out["variant"] == "orb15"
    assert out["numbers"]["train_n"] == 1
    assert out["numbers"]["holdout_n"] == 2
    assert out["numbers"]["placebo_p"] == pytest.approx(0.20)
    assert out["numbers"]["nifty_confirm"] is None
    assert out["gate_result"] == "INSUFFICIENT"
    assert called == []
    assert "3 variants" in out["note"].lower()
    assert "NIFTY not run" in out["note"]
    assert W.GATE_TEXT in out["note"]


def test_nifty_runs_only_after_primary_passes(monkeypatch):
    monkeypatch.setattr(W.E, "matched_placebo_p", lambda *a, **k: 0.01)
    hold = [_trade(1.0, bars=2) for _ in range(30)]
    nifty_metrics = {
        "holdout_n": 24, "holdout_mean_R": 0.05, "ci_low": -0.2,
        "placebo_p": 0.4, "same_bar_target_share": 0.0,
        "cost_sweep_2x": -0.1, "sessions": 308,
        "cut_date": "2026-05-15", "spread_assumed": 0.5,
    }
    called = []

    def runner():
        called.append(1)
        return dict(nifty_metrics)

    out = W.result_for(
        "orb30", [], hold, [_day(n=20)],
        n_perm=50, n_boot=50, seed=11, nifty_runner=runner,
    )
    assert out["gate_result"] == "FAIL"  # primary passed, NIFTY did not confirm
    assert called == [1]
    nc = out["numbers"]["nifty_confirm"]
    assert nc["run"] is True and nc["confirmed"] is False
    assert nc["holdout_n"] == 24 and nc["sessions"] == 308
    assert out["numbers"]["holdout_ci_low"] > 0
    assert out["numbers"]["cost_sweep"]["2.0"] > 0


def test_ledger_append_is_locked_and_appends_one_row(tmp_path):
    path = tmp_path / "LEDGER.md"
    path.write_text("header\nrow-1\n")
    W.append_ledger_row("row-2\n", path=str(path))
    assert path.read_text() == "header\nrow-1\nrow-2\n"
    W.append_ledger_row("row-3\n", path=str(path))
    assert path.read_text().splitlines() == ["header", "row-1", "row-2", "row-3"]


def test_write_results_roundtrip_has_exact_keys(tmp_path):
    record = {
        "id": "W19", "topic": "orb_family", "variant": "orb15",
        "gate_result": "FAIL",
        "numbers": {k: None for k in W.NUMBER_KEYS},
        "artifact": W.ARTIFACT, "note": "note",
    }
    path = tmp_path / "W19_orb_family.json"
    W.write_results(str(path), [record])
    import json
    loaded = json.loads(path.read_text())
    assert tuple(loaded[0]) == W.SCHEMA_KEYS
    assert tuple(loaded[0]["numbers"]) == W.NUMBER_KEYS
