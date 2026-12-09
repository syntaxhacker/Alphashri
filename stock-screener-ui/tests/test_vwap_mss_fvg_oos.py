"""Tests for the unseen-date OOS check of the frozen v2 filter.

Written before ``scripts/research/vwap_mss_fvg/oos.py`` exists (RED first).
Nothing here fetches from the network: the only permitted tick source is the
already-cached Dukascopy session JSON files.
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

from scripts.research.vwap_mss_fvg import oos, v2  # noqa: E402

pytestmark = pytest.mark.unit

EXPECTED_OOS_DATES = [
    "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-21", "2026-09-22",
    "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-28", "2026-09-29",
    "2026-09-30",
]


@pytest.mark.slow
def test_enumerate_only_dates_after_parquet_end():
    assert oos.parquet_end_date() == "2026-09-15"
    days = oos.enumerate_oos_days()
    assert days == EXPECTED_OOS_DATES
    assert all(day > oos.parquet_end_date() for day in days)
    assert not set(days) & set(oos.study_dates())


@pytest.mark.slow
def test_cached_tick_loader_never_fetches(monkeypatch):
    import scripts.smc_tick_eval as tick

    def forbidden(*args, **kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(tick.subprocess, "run", forbidden)
    for day in oos.enumerate_oos_days():
        assert oos.load_cached_ticks(day) == []


def test_bar_builder_column_contract(tmp_path):
    ticks = [
        {"timestamp": 1788999960000, "bidPrice": 100.0, "askPrice": 100.5,
         "bidVolume": 1.0, "askVolume": 2.0},
        {"timestamp": 1788999970000, "bidPrice": 100.2, "askPrice": 100.8,
         "bidVolume": 0.5, "askVolume": 1.5},
        {"timestamp": 1789000020000, "bidPrice": 99.8, "askPrice": 100.4,
         "bidVolume": 0.25, "askVolume": 0.75},
    ]
    path = tmp_path / "usatechidxusd_2099-01-01.json"
    path.write_text(json.dumps(ticks))
    bars = oos.bars_from_cached_file(str(path))

    assert list(bars.columns) == list(oos.BAR_COLUMNS)
    assert str(bars.index.tz) == "UTC"
    assert int(bars.index.min().second) == 0 and int(bars.index.min().minute) % 1 == 0
    assert len(bars) == 2
    first = bars.iloc[0]
    assert first["o"] == pytest.approx(100.25)  # mid quote, not bid
    assert first["h"] == pytest.approx(100.5)
    assert first["l"] == pytest.approx(100.25)
    assert first["c"] == pytest.approx(100.5)
    assert first["vol"] == pytest.approx(5.0)
    assert first["ticks"] == 2
    assert first["spread_pts"] == pytest.approx(0.55)
    assert bars.iloc[1]["ticks"] == 1

    # Documented reason we use the parquet's own builder: smc_tick_eval's
    # bid-only helper does not produce the parquet contract.
    from scripts.smc_tick_eval import build_1m_bars
    assert set(build_1m_bars(ticks)[0]) == {"time", "open", "high", "low", "close"}


@pytest.mark.slow
def test_no_date_overlap_with_study_parquet():
    frame = oos.build_oos_frame()
    assert list(frame.columns) == list(oos.BAR_COLUMNS)
    assert len(frame) == 0  # every cached OOS JSON currently has zero ticks
    parquet = oos.load_parquet()
    oos.assert_no_overlap(frame, parquet)

    overlapping = pd.DataFrame(
        {col: [1.0] for col in oos.BAR_COLUMNS},
        index=pd.DatetimeIndex([parquet.index[0]]),
    )
    with pytest.raises(ValueError, match="overlap"):
        oos.assert_no_overlap(overlapping, parquet)


@pytest.mark.slow
def test_frozen_thresholds_loaded_from_v2_json_unchanged():
    th = oos.load_frozen_thresholds()
    assert th["fvg_atr_min"] == 0.6009911963204518
    assert th["cost_risk_max"] == 0.10009547066807306
    assert th["vwap_condition"] == "close < VWAP at the fill bar (dist_atr < 0)"
    assert th["side"] == "short only (side == -1)"
    assert th["frozen_before_holdout"] is True
    with open(v2.JSON_OUT) as fh:
        frozen = json.load(fh)["thresholds"]
    assert th == frozen  # read verbatim, not re-derived


@pytest.mark.slow
def test_filter_predicate_is_v2_unchanged():
    th = oos.load_frozen_thresholds()
    base = dict(side=-1, fvg_atr=1.0, cost_risk=0.05, dist_atr=-0.5)
    rows = [
        base,
        {**base, "side": 1},
        {**base, "fvg_atr": th["fvg_atr_min"] - 1e-12},
        {**base, "fvg_atr": th["fvg_atr_min"]},
        {**base, "cost_risk": th["cost_risk_max"] + 1e-12},
        {**base, "cost_risk": th["cost_risk_max"]},
        {**base, "dist_atr": 0.0},
    ]
    got = [bool(oos.filter_trades([r], th)) for r in rows]
    assert got == [v2.passes_filter(r, th) for r in rows]
    assert got == [True, False, False, True, False, True, False]


def test_verdict_rule_with_n_below_30():
    assert oos.MIN_N == v2.MIN_HOLDOUT_N == 30
    assert oos.ALPHA == v2.ALPHA == 0.05
    for n in (0, 5, 29):
        verdict = oos.classify(n, (0.2, 0.8), 0.0001)
        assert verdict == v2.verdict(n, (0.2, 0.8), 0.0001)
        assert verdict["classification"] == "INSUFFICIENT DATA — hypothesis not tested"


@pytest.mark.slow
def test_end_to_end_outputs_are_honest_about_empty_caches(tmp_path):
    payload = oos.run_oos()
    assert payload["no_network_fetch"] is True
    assert payload["oos"]["cached_sessions"] == 11
    assert payload["oos"]["cached_date_range"] == ["2026-09-16", "2026-09-30"]
    assert payload["oos"]["usable_sessions"] == 0
    assert payload["oos"]["bars"] == 0
    assert payload["unfiltered"]["n"] == 0
    assert payload["filtered"]["n"] == 0
    assert payload["verdict"]["classification"] == "INSUFFICIENT DATA — hypothesis not tested"
    assert payload["thresholds"]["fvg_atr_min"] == oos.load_frozen_thresholds()["fvg_atr_min"]
    assert payload["cell_id"] == "sl5_htf15_strict_edge_vwapon"
    assert "not used in training" in payload["oos_claim"]
    assert payload["empty_cache_note"]

    oos.main(outdir=str(tmp_path))
    for name in ("oos.json", "oos.html", "oos_trades.csv"):
        assert (tmp_path / name).is_file()
    saved_text = (tmp_path / "oos.json").read_text()
    saved = json.loads(saved_text)
    assert json.dumps(saved, sort_keys=True) == json.dumps(payload, sort_keys=True)
    assert saved["no_network_fetch"] is True
    html_text = (tmp_path / "oos.html").read_text()
    assert "0.6009911963204518" in html_text
    assert "INSUFFICIENT DATA" in html_text
    assert "No network fetch" in html_text
    with open(tmp_path / "oos_trades.csv") as fh:
        assert fh.readline().strip().startswith("cell_id")
