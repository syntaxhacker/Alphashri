"""Tests for the Yahoo NQ=F out-of-sample check of the frozen v2 filter.

Written before ``scripts/research/vwap_mss_fvg/oos_yf.py`` exists (RED first).
Every test injects data: ``yfinance.download`` is never called by this module.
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

from scripts.research.vwap_mss_fvg import oos_yf, v2  # noqa: E402

pytestmark = pytest.mark.unit


EXPECTED_FVG_ATR_MIN = 0.6009911963204518
EXPECTED_COST_RISK_MAX = 0.10009547066807306


def _contract_frame(dates: list[str], spread: float = 1.0) -> pd.DataFrame:
    idx = pd.DatetimeIndex([pd.Timestamp(d) for d in dates], tz="UTC")
    return pd.DataFrame(
        {col: np.full(len(idx), float(spread)) for col in oos_yf.BAR_COLUMNS},
        index=idx,
    )


def _yahoo_raw(start: str, multi: bool = True, nan_last: bool = False) -> pd.DataFrame:
    idx = pd.date_range(start, periods=4, freq="min", tz="America/New_York")
    columns = {
        "Adj Close": [1.5, 2.5, 3.5, np.nan],
        "Close": [1.5, 2.5, 3.5, np.nan],
        "High": [2.0, 3.0, 4.0, np.nan],
        "Low": [0.5, 1.0, 2.0, np.nan],
        "Open": [1.0, 2.0, 3.0, np.nan],
        "Volume": [10.0, 0.0, 30.0, 40.0],
    }
    values = np.column_stack(list(columns.values()))
    if multi:
        cols = pd.MultiIndex.from_product(
            [list(columns), ["NQ=F"]], names=["Price", "Ticker"]
        )
    else:
        cols = list(columns)
    return pd.DataFrame(values, index=idx, columns=cols)


def test_chunk_windows_cover_target_with_short_chunks():
    windows = oos_yf.chunk_windows()
    starts = [pd.Timestamp(a) for a, _ in windows]
    ends = [pd.Timestamp(b) for _, b in windows]
    assert len(windows) >= 2
    assert starts[0] == pd.Timestamp(oos_yf.TARGET_START)
    assert ends[-1] == pd.Timestamp(oos_yf.END_EXCLUSIVE)
    assert ends[-1] >= pd.Timestamp(oos_yf.TARGET_END) + pd.Timedelta(days=1)
    assert all(0 < (e - s).days <= oos_yf.CHUNK_DAYS for s, e in zip(starts, ends))
    assert all(starts[i + 1] == ends[i] for i in range(len(windows) - 1))


def test_no_date_overlap_with_study_parquet():
    parquet = _contract_frame(
        ["2026-09-14 14:00+00:00", "2026-09-15 03:59+00:00"]
    )
    new = _contract_frame(["2026-10-23 14:00+00:00", "2026-11-27 20:00+00:00"])
    oos_yf.assert_no_overlap(new, parquet)  # no overlap, both directions

    overlapping = _contract_frame(["2026-09-15 03:00+00:00"])
    with pytest.raises(ValueError, match="overlap"):
        oos_yf.assert_no_overlap(overlapping, parquet)

    with pytest.raises(ValueError, match="empty"):
        oos_yf.assert_no_overlap(_contract_frame([]), parquet)

    with pytest.raises(ValueError, match="before"):
        oos_yf.assert_no_overlap(
            _contract_frame(["2026-09-10 14:00+00:00"]), parquet
        )


def test_frame_column_contract_from_yahoo_multiindex_and_flat():
    for multi in (True, False):
        frame = oos_yf.frame_from_yahoo(_yahoo_raw("2026-11-20", multi), 1.25)
        assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)
        assert str(frame.index.tz) == "UTC"
        assert len(frame) == 3  # the NaN-OHLC row is dropped
        assert frame.iloc[0]["o"] == pytest.approx(1.0)
        assert frame.iloc[0]["h"] == pytest.approx(2.0)
        assert frame.iloc[0]["l"] == pytest.approx(0.5)
        assert frame.iloc[0]["c"] == pytest.approx(1.5)
        assert frame.iloc[0]["vol"] == pytest.approx(10.0)
        assert (frame["ticks"] == 1).all()
        assert np.allclose(frame["spread_pts"].to_numpy(float), 1.25)


def test_frozen_spread_uses_train_rth_only():
    parquet = _contract_frame(
        [
            "2026-07-13 13:30+00:00",  # 09:30 ET, RTH, train
            "2026-07-13 18:00+00:00",  # 14:00 ET, RTH, train
            "2026-07-13 21:00+00:00",  # 17:00 ET, outside RTH
            "2026-07-14 14:00+00:00",  # cut date, never train
        ]
    )
    parquet["spread_pts"] = [1.0, 3.0, 50.0, 99.0]
    assert oos_yf.TRAIN_SPREAD_CUT == v2.CUT_DATE == "2026-07-14"
    assert oos_yf.frozen_spread_from_train(parquet) == pytest.approx(2.0)
    with pytest.raises(ValueError, match="no train"):
        oos_yf.frozen_spread_from_train(_contract_frame(["2026-09-15 14:00+00:00"]))


@pytest.mark.slow
def test_frozen_thresholds_equal_v2_json_unchanged():
    th = oos_yf.load_frozen_thresholds()
    with open(v2.JSON_OUT) as fh:
        assert th == json.load(fh)["thresholds"]
    assert th["fvg_atr_min"] == EXPECTED_FVG_ATR_MIN
    assert th["cost_risk_max"] == EXPECTED_COST_RISK_MAX
    assert th["frozen_before_holdout"] is True


@pytest.mark.slow
def test_filter_predicate_is_v2_unchanged():
    th = oos_yf.load_frozen_thresholds()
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
    got = [bool(oos_yf.filter_trades([r], th)) for r in rows]
    assert got == [v2.passes_filter(r, th) for r in rows]
    assert got == [True, False, False, True, False, True, False]


def test_verdict_rule_with_n_below_30():
    assert oos_yf.MIN_N == v2.MIN_HOLDOUT_N == 30
    assert oos_yf.ALPHA == v2.ALPHA == 0.05
    assert oos_yf.N_BOOT >= 2000 and oos_yf.N_PERM == 10000
    for n in (0, 5, 29):
        verdict = oos_yf.classify(n, (0.2, 0.8), 0.0001)
        assert verdict == v2.verdict(n, (0.2, 0.8), 0.0001)
        assert verdict["classification"] == "INSUFFICIENT DATA — hypothesis not tested"


def test_spread_sensitivity_is_predeclared(monkeypatch):
    assert oos_yf.SPREAD_MULTIPLIERS == (0.5, 1.0, 2.0)
    frame = _contract_frame(["2026-10-23 14:00+00:00"])
    seen: list[float] = []

    def fake_evaluate(_frame: pd.DataFrame, spread_pts: float, _th):
        seen.append(spread_pts)
        return {
            "n": 1, "wins": 1, "win_rate_pct": 100.0,
            "mean_R": spread_pts, "total_R": spread_pts,
        }

    monkeypatch.setattr(oos_yf, "evaluate_spread", fake_evaluate)
    rows = oos_yf.sensitivity(frame, 4.0, {})
    assert [row["multiplier"] for row in rows] == [0.5, 1.0, 2.0]
    assert seen == [2.0, 4.0, 8.0]


def test_fetch_uses_injected_downloader_and_tolerates_bad_chunks(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    calls: list[tuple[str, str]] = []

    def fake(start: str, end: str) -> pd.DataFrame:
        calls.append((start, end))
        if start == oos_yf.chunk_windows()[1][0]:
            raise RuntimeError("simulated upstream failure")
        if start == oos_yf.chunk_windows()[2][0]:
            return _yahoo_raw(start).iloc[:0]
        return _yahoo_raw(start)

    frame, manifest = oos_yf.fetch_all_chunks(downloader=fake)
    assert len(calls) == len(oos_yf.chunk_windows())
    assert len(manifest) == len(calls)
    assert [row["status"] for row in manifest] == [
        "ok", "error", "empty", "ok", "ok", "ok"
    ]
    assert frame.index.is_unique
    assert len(frame) == 4 * 3  # two chunks failed/empty; 3 valid bars per other chunk
    assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)


def test_empty_chunk_records_upstream_reason(monkeypatch):
    def fake(*_args, **_kwargs) -> pd.DataFrame:
        print("1m data not available: outside the last 30 days", file=sys.stderr)
        return _yahoo_raw("2026-10-23").iloc[:0]

    monkeypatch.setattr(oos_yf.yf, "download", fake)
    _frame, manifest = oos_yf.fetch_all_chunks()
    assert all(row["status"] == "empty" for row in manifest)
    assert all("not available" in row["upstream_note"] for row in manifest)


@pytest.mark.slow
def test_run_and_main_are_offline_with_injected_data(monkeypatch, tmp_path):
    frame = _contract_frame(["2026-10-23 14:00+00:00", "2026-11-27 20:00+00:00"])
    parquet = _contract_frame(["2026-09-15 03:59+00:00"])
    parquet["spread_pts"] = [1.0]

    monkeypatch.setattr(
        oos_yf, "fetch_all_chunks",
        lambda **kwargs: (frame, [{"chunk": "test", "rows": 2, "status": "ok"}]),
    )
    monkeypatch.setattr(oos_yf, "frozen_spread_from_train", lambda **kwargs: 1.0)
    monkeypatch.setattr(oos_yf, "run_cell", lambda _frame: [])
    monkeypatch.setattr(
        oos_yf, "evaluate_spread",
        lambda _frame, spread, _th: {
            "n": 0, "wins": 0, "win_rate_pct": float("nan"),
            "mean_R": float("nan"), "total_R": float("nan"),
        },
    )

    payload = oos_yf.run_oos_yf(parquet=parquet)
    assert payload["tests_use_injected_downloader"] is True
    assert payload["cell_id"] == "sl5_htf15_strict_edge_vwapon"
    assert payload["unfiltered"]["n"] == 0
    assert payload["filtered"]["n"] == 0
    assert payload["verdict"]["classification"] == "INSUFFICIENT DATA — hypothesis not tested"
    assert payload["thresholds"]["fvg_atr_min"] == EXPECTED_FVG_ATR_MIN
    assert payload["cost_assumption"]["spread_pts"] == 1.0
    assert "Dukascopy" in payload["cost_assumption"]["source"]
    assert "different instrument" in payload["instrument_caveat"].lower()
    assert len(payload["sensitivity"]) == 3

    oos_yf.main(outdir=str(tmp_path))
    for name in ("oos_yf.json", "oos_yf.html", "oos_yf_trades.csv"):
        assert (tmp_path / name).is_file()
    saved = json.loads((tmp_path / "oos_yf.json").read_text())
    assert json.dumps(saved, sort_keys=True) == json.dumps(payload, sort_keys=True)
    html_text = (tmp_path / "oos_yf.html").read_text()
    assert "1.0" in html_text
    assert "Dukascopy" in html_text
    assert "INSUFFICIENT DATA" in html_text
    with open(tmp_path / "oos_yf_trades.csv") as fh:
        assert fh.readline().strip().startswith("cell_id")
