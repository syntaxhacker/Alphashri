"""TDD tests for the W06 second-instrument replication (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/second_instrument.py``
exists (RED first). No test calls yfinance: every download is injected.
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
from scripts.research.vwap_mss_fvg.variants import second_instrument as SI  # noqa: E402

pytestmark = pytest.mark.unit


RECORD_KEYS = {
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
}
NUMBER_KEYS = {
    "sessions", "train_n", "holdout_n", "holdout_mean_R", "holdout_ci_low",
    "placebo_p", "same_bar_target_share", "spread_assumed",
}


def _raw(symbol: str, start: str, periods: int = 90) -> pd.DataFrame:
    open_et = pd.Timestamp(start) + pd.Timedelta(hours=9, minutes=30)
    idx = pd.date_range(open_et, periods=periods, freq="min", tz="America/New_York")
    columns = {
        "Open": np.full(periods, 100.0), "High": np.full(periods, 101.0),
        "Low": np.full(periods, 99.0), "Close": np.full(periods, 100.5),
        "Volume": np.full(periods, 10.0),
    }
    cols = pd.MultiIndex.from_product(
        [list(columns), [symbol]], names=["Price", "Ticker"]
    )
    return pd.DataFrame(np.column_stack(list(columns.values())), index=idx, columns=cols)


def _parquet() -> pd.DataFrame:
    idx = pd.DatetimeIndex(
        [
            "2026-07-13 13:30+00:00", "2026-07-13 14:00+00:00",
            "2026-09-15 14:00+00:00",
        ],
        tz="UTC",
    )
    frame = pd.DataFrame(
        {col: np.full(len(idx), 100.0) for col in oos_yf.BAR_COLUMNS}, index=idx
    )
    frame["spread_pts"] = [1.0, 3.0, 2.0]
    return frame


def _metrics(n: int = 31, mean: float = 0.2) -> dict:
    return {
        "sessions": 12, "train_n": 64, "n": n, "mean_R": mean,
        "ci_low": 0.05 if n >= SI.MIN_N else -0.2, "ci_high": 0.35,
        "placebo_p": 0.01, "same_bar_target_share": 0.0, "gap_stop_share": 0.0,
        "spread_assumed": 1.1223, "fill_honest": True,
        "sweep": [
            {"multiplier": m, "spread_pts": 1.1223 * m, "n": n,
             "mean_R": mean if n >= SI.MIN_N else -0.2}
            for m in SI.SPREAD_MULTIPLIERS
        ],
        "first_session": "2026-10-30", "last_session": "2026-11-27",
        "chunk_statuses": ["ok"] * len(SI.chunk_windows()),
    }


@pytest.mark.slow
def test_symbols_window_and_frozen_gate_are_verbatim():
    assert SI.SYMBOLS == ("ES=F", "YM=F", "RTY=F")
    assert SI.MIN_N == 30 and SI.ALPHA == 0.05
    assert SI.SPREAD_MULTIPLIERS == (0.5, 1.0, 2.0)
    assert 0 < SI.CHUNK_DAYS <= 8
    windows = SI.chunk_windows()
    assert windows == oos_yf.chunk_windows(SI.TARGET_START, SI.END_EXCLUSIVE,
                                           SI.CHUNK_DAYS)
    assert len(windows) >= 2
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        state = fh.read()
    assert SI.GATE_TEXT in state


def test_fetch_symbol_reuses_yahoo_loader_without_network(monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    calls: list[tuple[str, str, str]] = []

    def fake(symbol: str, start: str, end: str) -> pd.DataFrame:
        calls.append((symbol, start, end))
        return _raw(symbol, start)

    before = oos_yf.SYMBOL
    frame, manifest = SI.fetch_symbol("ES=F", spread_pts=1.25, downloader=fake)
    assert len(calls) == len(SI.chunk_windows())
    assert all(call[0] == "ES=F" for call in calls)
    assert [row["status"] for row in manifest] == ["ok"] * len(calls)
    assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)
    assert str(frame.index.tz) == "UTC"
    assert frame.index.is_unique
    assert np.allclose(frame["spread_pts"].to_numpy(float), 1.25)
    assert (frame["ticks"] == 1).all()
    assert oos_yf.SYMBOL == before  # global state restored


def test_fetch_symbol_records_failed_chunks_instead_of_hiding_them(monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    windows = SI.chunk_windows()

    def fake(_symbol: str, start: str, _end: str) -> pd.DataFrame:
        if start == windows[1][0]:
            raise RuntimeError("simulated upstream failure")
        if start == windows[2][0]:
            return _raw("YM=F", start).iloc[:0]
        return _raw("YM=F", start)

    frame, manifest = SI.fetch_symbol("YM=F", downloader=fake)
    assert [row["status"] for row in manifest] == [
        "ok", "error", "empty", *["ok"] * (len(windows) - 3)
    ]
    assert len(frame) > 0 and frame.index.is_unique


def test_fill_honesty_checks_are_real_contract_checks():
    checks = SI.fill_honesty_checks()
    assert checks == {
        "no_entry_bar_profit_exit": True,
        "gap_stop_fills_at_open": True,
        "same_bar_target_disclosed": True,
    }


def test_gate_is_from_state_md_and_fails_closed():
    assert SI.gate_result(_metrics()) == "PASS"
    assert SI.gate_result(_metrics(n=29)) == "INSUFFICIENT"
    fail = _metrics()
    fail["ci_low"] = -0.01
    assert SI.gate_result(fail) == "FAIL"
    fail = _metrics()
    fail["placebo_p"] = 0.06
    assert SI.gate_result(fail) == "FAIL"
    fail = _metrics()
    fail["same_bar_target_share"] = 0.5
    assert SI.gate_result(fail) == "PASS"  # disclosure only; not a new cap
    fail = _metrics()
    fail["fill_honest"] = False
    assert SI.gate_result(fail) == "FAIL"
    fail = _metrics()
    fail["sweep"] = [{**row, "mean_R": -1.0} for row in fail["sweep"]]
    assert SI.gate_result(fail) == "FAIL"


def test_build_record_has_exact_schema_and_discloses_assumptions():
    record = SI.build_record("ES=F", _metrics())
    assert set(record) == RECORD_KEYS
    assert set(record["numbers"]) == NUMBER_KEYS
    assert record["id"] == "W06" and record["topic"] == "second_instrument"
    assert record["variant"] == "ES=F"
    assert record["gate_result"] == "PASS"
    assert record["numbers"]["spread_assumed"] == 1.1223
    assert record["numbers"]["holdout_n"] == 31
    assert record["artifact"] == SI.ARTIFACT
    for snippet in (
        "Dukascopy", "assumed", "Yahoo", "weaker", "15:30", "HTF",
        "gap", "same-bar", "0.5", "1.0", "2.0", SI.GATE_TEXT,
    ):
        assert snippet.lower() in record["note"].lower()


def test_run_all_fetches_once_per_symbol_and_writes_schema(monkeypatch, tmp_path):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    seen: list[str] = []

    def fake(symbol: str, start: str, _end: str) -> pd.DataFrame:
        seen.append(symbol)
        return _raw(symbol, start)

    days_seen: list[object] = []

    def fake_baseline(days, _mss, _zones):
        days_seen.append(days)
        return [
            {
                "R": 0.2, "exit": "target", "bars": 1,
                "same_bar_target": False, "date": d.date,
            }
            for d in days for _ in range(10)
        ]

    monkeypatch.setattr(SI, "run_baseline", fake_baseline)
    monkeypatch.setattr(SI, "matched_placebo_p", lambda *_a, **_kw: 0.01)
    fetch_calls: list[str] = []
    real_fetch = SI.fetch_symbol

    def spy(symbol, spread_pts=0.0, downloader=None):
        fetch_calls.append(symbol)
        return real_fetch(symbol, spread_pts=spread_pts, downloader=downloader)

    monkeypatch.setattr(SI, "fetch_symbol", spy)

    results, meta = SI.run_all(downloader=fake, parquet=_parquet())
    assert fetch_calls == list(SI.SYMBOLS)
    assert len(seen) == len(SI.SYMBOLS) * len(SI.chunk_windows())
    assert [row["variant"] for row in results] == list(SI.SYMBOLS)
    assert meta["fetches_per_symbol"] == 1
    for row in results:
        assert set(row) == RECORD_KEYS
        assert set(row["numbers"]) == NUMBER_KEYS
        assert row["numbers"]["holdout_n"] >= 30

    path = tmp_path / "W06_second_instrument.json"
    SI.write_results(str(path), results)
    saved = json.loads(path.read_text())
    assert saved == results


def test_main_writes_one_json_with_three_records(monkeypatch, tmp_path):
    results = [SI.build_record(symbol, _metrics()) for symbol in SI.SYMBOLS]
    monkeypatch.setattr(SI, "run_all", lambda **_kw: (results, {"fetches_per_symbol": 1}))
    monkeypatch.setattr(SI, "ITEM", "W06_second_instrument.json")
    assert SI.main(outdir=str(tmp_path)) == 0
    payload = json.loads((tmp_path / "W06_second_instrument.json").read_text())
    assert [row["variant"] for row in payload] == list(SI.SYMBOLS)
