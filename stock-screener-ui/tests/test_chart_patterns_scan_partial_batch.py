"""Partial-bar batch failure handling in chart_patterns.scan.

When the bulk quote batch returns no frames for a large scan, the scan must
not fall back to one per-symbol 1-minute tape fetch for every symbol.
"""
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from sqlalchemy.orm import sessionmaker

import market_feed
from chart_patterns import jobs, scan, store

pytestmark = pytest.mark.unit


def _make_df(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    base = np.linspace(100.0, 120.0, n)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.0,
            "low": base - 1.0,
            "close": base,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    try:
        yield factory
    finally:
        jobs.reset()
        store.reset_session_factory()


def _run_job_with_quotes(monkeypatch, cp_store, symbols, quotes_result, job_id):
    calls: list[tuple[str, dict]] = []
    warnings: list[tuple] = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, kwargs))
        return _make_df(80)

    monkeypatch.setattr(scan.candles, "_today_is_session", lambda: True)
    monkeypatch.setattr(market_feed, "quotes", lambda syms, **kw: quotes_result)
    monkeypatch.setattr(scan.candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(
        scan, "engine_mod", SimpleNamespace(detect_patterns=lambda df, tf, sym: [])
    )
    monkeypatch.setattr(
        scan.logger, "warning", lambda *args, **kwargs: warnings.append(args)
    )
    store.save_job(
        {
            "job_id": job_id,
            "universe": "custom",
            "timeframe": "1D",
            "status": "queued",
            "params": {"symbols": list(symbols), "force": True},
        }
    )
    scan.run_job(job_id)
    return store.get_job(job_id), calls, warnings


def test_large_scan_skips_partial_fallback_when_batch_empty(cp_store, monkeypatch):
    symbols = [f"S{i:03d}" for i in range(25)]
    row, calls, warnings = _run_job_with_quotes(
        monkeypatch, cp_store, symbols, {}, "cpj_partial_large_empty"
    )

    assert row["status"] == "completed"
    assert row["done"] == 25
    assert row["failed"] == 0
    assert sorted(symbol for symbol, _ in calls) == sorted(symbols)
    for symbol, kwargs in calls:
        assert kwargs.get("partial_bar") is None, symbol
        assert not kwargs.get("include_partial_today"), symbol
    assert any(
        "skipping per-symbol tape fallback" in " ".join(map(str, entry))
        for entry in warnings
    )


def test_batch_success_passes_partial_bar_and_allows_missing_fallback(
    cp_store, monkeypatch
):
    symbols = [f"S{i:03d}" for i in range(25)]
    bar = _make_df(1)
    batch = {symbol: SimpleNamespace(frame=bar) for symbol in symbols[:-1]}
    row, calls, _ = _run_job_with_quotes(
        monkeypatch, cp_store, symbols, batch, "cpj_partial_large_success"
    )

    assert row["status"] == "completed"
    assert row["done"] == 25
    by_symbol = dict(calls)
    for symbol in symbols[:-1]:
        assert by_symbol[symbol]["partial_bar"] is not None
        assert by_symbol[symbol].get("include_partial_today") is True
    missing = symbols[-1]
    assert by_symbol[missing]["partial_bar"] is None
    assert by_symbol[missing].get("include_partial_today") is True


def test_small_scan_keeps_partial_fallback_when_batch_empty(cp_store, monkeypatch):
    symbols = ["AAA", "BBB", "CCC"]
    row, calls, _ = _run_job_with_quotes(
        monkeypatch, cp_store, symbols, {}, "cpj_partial_small_empty"
    )

    assert row["status"] == "completed"
    assert row["done"] == 3
    assert sorted(symbol for symbol, _ in calls) == sorted(symbols)
    for symbol, kwargs in calls:
        assert kwargs.get("partial_bar") is None, symbol
        assert kwargs.get("include_partial_today") is True, symbol


def test_process_symbol_disabled_fallback_omits_partial_today(cp_store, monkeypatch):
    seen: dict = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df(80)

    monkeypatch.setattr(scan.candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(
        scan, "engine_mod", SimpleNamespace(detect_patterns=lambda df, tf, sym: [])
    )
    store.save_job(
        {
            "job_id": "cpj_partial_direct_off",
            "universe": "nifty50",
            "timeframe": "1D",
            "status": "queued",
        }
    )
    result = scan._process_symbol(
        "AAA", "1D", "cpj_partial_direct_off", allow_partial_fallback=False
    )

    assert result["status"] == "empty"
    assert seen.get("partial_bar") is None
    assert "include_partial_today" not in seen
