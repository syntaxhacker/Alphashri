"""TDD tests for the W14 NIFTY structural study (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/nifty_structural.py``
exists (RED first). Every test is offline: no parquet is opened by the
orchestration tests and no network socket is ever created.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import oos_yf, strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import nifty_structural as NS  # noqa: E402

pytestmark = pytest.mark.unit

RECORD_KEYS = {"id", "topic", "variant", "gate_result", "numbers", "artifact", "note"}
NUMBER_KEYS = {
    "train_n", "train_mean_R", "holdout_n", "holdout_mean_R",
    "holdout_ci_low", "placebo_p", "same_bar_target_share",
    "gap_stop_share", "cost_sweep", "delta_vs_baseline_R",
}


def _frame(days: int = 10, bars: int = 70, start: str = "2026-01-01") -> pd.DataFrame:
    parts = []
    for k in range(days):
        date = pd.Timestamp(start, tz=NS.TZ) + pd.Timedelta(days=k)
        idx = date + pd.to_timedelta(np.arange(bars), unit="m")
        base = 24000.0 + k
        parts.append(pd.DataFrame({
            "o": base + np.arange(bars) * 0.1,
            "h": base + np.arange(bars) * 0.1 + 2.0,
            "l": base + np.arange(bars) * 0.1 - 2.0,
            "c": base + np.arange(bars) * 0.1 + 1.0,
            "vol": np.full(bars, 1000.0),
            "ticks": np.ones(bars, dtype=int),
            "spread_pts": np.full(bars, NS.DEFAULT_SPREAD_PTS),
        }, index=idx))
    out = pd.concat(parts)
    out.index.name = "ts"
    return out.sort_index()


def _metrics(n: int = 31, mean: float = 0.2) -> dict:
    return {
        "train_n": 60, "train_mean_R": 0.1, "holdout_n": n,
        "holdout_mean_R": mean, "holdout_ci_low": 0.05 if n >= NS.MIN_HOLDOUT_N else -0.2,
        "placebo_p": 0.01, "same_bar_target_share": 0.0, "gap_stop_share": 0.0,
        "cost_sweep": {"0.25": 0.3, "0.5": 0.25, "1.0": 0.2},
        "gate_sweep": {"0.5": 0.25, "1.0": 0.2, "2.0": 0.1},
        "delta_vs_baseline_R": 0.0, "fill_honest": True,
    }


@pytest.mark.slow
def test_constants_and_gate_text_are_verbatim():
    assert NS.ID == "W14" and NS.TOPIC == "nifty_structural"
    assert NS.VARIANTS == ("edge_fill", "next_open", "swing_buffer", "atr_high")
    assert NS.MIN_HOLDOUT_N == 30 and NS.ALPHA == 0.05
    assert NS.N_BOOT == 5000 and NS.N_PERM == 10_000 and NS.SEED == S.SEED
    assert NS.COST_KEYS == ("0.25", "0.5", "1.0")
    assert NS.GATE_COST_KEYS == ("0.5", "1.0", "2.0")
    assert NS.LAST_ENTRY_NIFTY == 15 * 60 + 15
    assert NS.SWING == 5 and NS.HTF_MIN == 5 and NS.STRICT_FVG is True and NS.VWAP_ON is True
    assert str(NS.TZ) == "Asia/Kolkata"
    assert NS.TRAIN_FRAC == 0.70
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        assert NS.GATE_TEXT in fh.read()


def test_spread_proxy_is_proportional_and_deterministic():
    value = NS.proportional_spread(1.0, 100.0, 250.0)
    assert value == pytest.approx(2.5)
    assert NS.proportional_spread(1.0, 0.0, 250.0) == 0.0
    assert NS.DEFAULT_SPREAD_PTS > 0


@pytest.mark.slow
def test_load_nifty_frame_uses_observed_bars_and_exact_columns(tmp_path):
    path = tmp_path / "nifty.parquet"
    _frame().to_parquet(path)
    out = NS.load_nifty_frame(str(path))
    assert list(out.columns) == list(oos_yf.BAR_COLUMNS)
    assert str(out.index.tz) == "Asia/Kolkata"
    assert str(out.index.name) == "ts"
    assert out["vol"].gt(0).all()
    assert np.allclose(out["spread_pts"].to_numpy(float), NS.DEFAULT_SPREAD_PTS)


def test_split_sessions_is_chronological_7030():
    dates = [f"2026-07-{d:02d}" for d in range(1, 25)]
    train, holdout = NS.split_sessions(dates)
    assert train + holdout == dates
    assert len(train) == 17 and len(holdout) == 7
    assert max(train) < min(holdout)


def test_entry_window_enforces_1515_and_one_position_rule():
    t = np.arange(9 * 60 + 14, 15 * 60 + 30)
    assert NS.entry_window_ok_nifty(5, 6, t) is True
    late = int(np.flatnonzero(t == 15 * 60 + 15)[0])
    assert NS.entry_window_ok_nifty(5, late, t) is False
    assert NS.entry_window_ok_nifty(late, late, t) is False
    assert NS.entry_window_ok_nifty(5, 5 + S.MAX_HOLD_BARS + 1, t) is False


def test_swing_buffer_delegates_to_w08_primitive():
    zone = {"top": 100.0, "bottom": 99.0, "dir": "bull"}
    got = NS.stop_for("swing_buffer", 1, zone, level=98.5, atr_pts=2.0)
    assert got == pytest.approx(98.3)
    assert NS.stop_for("next_open", 1, zone, 98.5, 2.0) == pytest.approx(99.0)
    assert NS.risk_skip_ok(1.0, 2.0, 20.0) is True
    assert NS.risk_skip_ok(2.0, 2.0, 20.0) is False
    assert NS.risk_skip_ok(1.0, 70.0, 20.0) is False


def test_atr_high_regime_uses_only_completed_session_reference():
    assert NS.regime_ok("atr_high", 0.003, 0.002, None) is True
    assert NS.regime_ok("atr_high", 0.001, 0.002, None) is False
    assert NS.regime_ok("atr_high", 0.003, None, None) is False
    assert NS.regime_ok("next_open", 0.001, None, None) is True


def test_fill_honesty_checks_are_real_contract_checks():
    assert NS.fill_honesty_checks() == {
        "no_entry_bar_profit_exit": True,
        "gap_stop_fills_at_open": True,
        "same_bar_target_disclosed": True,
    }


def test_gate_is_fail_closed_and_uses_verbatim_state_criteria():
    assert NS.gate_result(_metrics()) == "PASS"
    assert NS.gate_result(_metrics(n=29)) == "INSUFFICIENT"
    bad = _metrics(); bad["holdout_ci_low"] = -0.01
    assert NS.gate_result(bad) == "FAIL"
    bad = _metrics(); bad["placebo_p"] = 0.06
    assert NS.gate_result(bad) == "FAIL"
    bad = _metrics(); bad["same_bar_target_share"] = 0.20
    assert NS.gate_result(bad) == "FAIL"
    bad = _metrics(); bad["fill_honest"] = False
    assert NS.gate_result(bad) == "FAIL"
    bad = _metrics(); bad["gate_sweep"] = {"0.5": -1.0, "1.0": -1.0, "2.0": -1.0}
    assert NS.gate_result(bad) == "FAIL"


def test_result_for_has_exact_schema_and_delta_vs_baseline():
    m = _metrics(mean=0.3)
    m["delta_vs_baseline_R"] = 0.1
    record = NS.result_for("atr_high", m)
    assert set(record) == RECORD_KEYS
    assert set(record["numbers"]) == NUMBER_KEYS
    assert record["id"] == "W14" and record["topic"] == "nifty_structural"
    assert record["variant"] == "atr_high"
    assert record["gate_result"] == "PASS"
    assert record["numbers"]["cost_sweep"] == {"0.25": 0.3, "0.5": 0.25, "1.0": 0.2}
    assert record["numbers"]["delta_vs_baseline_R"] == 0.1
    assert record["artifact"] == NS.ARTIFACT
    assert "0.25" in record["note"] and "2×" in record["note"] or "2x" in record["note"]
    assert NS.GATE_TEXT in record["note"]


def test_w12_baseline_check_is_honest_when_artifact_is_absent(tmp_path):
    text = NS.w12_baseline_check([], items_dir=str(tmp_path))
    assert "W12" in text and ("absent" in text.lower() or "not" in text.lower())


def test_w12_baseline_check_skips_none_numbers(tmp_path):
    # A landed W12 artifact plus a zero-trade holdout (NaN -> None via _num)
    # must degrade to "no comparable numbers", never float(None).
    artifact = {
        "variant": "mss5_next_open",
        "numbers": {"holdout_mean_R": -0.2, "holdout_ci_low": -0.41},
    }
    (tmp_path / "W12_nifty_baseline.json").write_text(json.dumps(artifact))
    m = _metrics()
    m["holdout_mean_R"] = float("nan")
    m["holdout_ci_low"] = float("nan")
    ours = NS.result_for("next_open", m)
    assert ours["numbers"]["holdout_mean_R"] is None
    text = NS.w12_baseline_check([ours], items_dir=str(tmp_path))
    assert "W12" in text and "no comparable" in text.lower()


def test_run_all_reports_all_four_variants_offline(monkeypatch, tmp_path):
    frame = _frame()
    # Hermetic: never read a landed W12 artifact (or its cut/spread) from the
    # repo tree — the checkout may or may not carry one (tracked reports/).
    monkeypatch.setattr(NS, "ITEMS_DIR", str(tmp_path))
    monkeypatch.setattr(NS, "load_nifty_frame", lambda *_a, **_kw: frame)
    monkeypatch.setattr(NS, "collect", lambda *_a, **_kw: {"trades": [], "skipped_risk": 0})
    monkeypatch.setattr(NS, "matched_placebo_p", lambda *_a, **_kw: 0.5)
    records, meta = NS.run_all(log=lambda *_a: None)
    assert [row["variant"] for row in records] == list(NS.VARIANTS)
    assert meta["variants"] == 4
    for row in records:
        assert set(row) == RECORD_KEYS
        assert set(row["numbers"]) == NUMBER_KEYS
        assert row["gate_result"] == "INSUFFICIENT"


def test_write_results_roundtrip(tmp_path):
    records = [NS.result_for(v, _metrics()) for v in NS.VARIANTS]
    path = tmp_path / "W14_nifty_structural.json"
    NS.write_results(str(path), records)
    assert json.loads(path.read_text()) == records
