"""Overall deadline for batch candle enrichment (``/results`` hang fix).

``_enrich_with_candles`` fanned out ``_fetch_candles_retry`` calls over a
``with ThreadPoolExecutor`` with no overall deadline: under Upstox contention
one blocked fetch (65-67s observed) held ``GET /api/chart-patterns/results``
past two minutes because the executor context-manager exit joins every worker,
and single-key enrichment ran synchronously with no cap at all. These tests
prove a blocked fetch returns promptly at the deadline with frame-less items,
that late workers never mutate items after the response is built, and that
fast fetches still attach their real frame.
"""

from __future__ import annotations

import logging
import threading
import time

import numpy as np
import pandas as pd
import pytest

import api.chart_patterns as cp_api

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_enrich_timeout_markers():
    cp_api._reset_results_enrich_timeouts()
    yield
    cp_api._reset_results_enrich_timeouts()


def _make_df(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    base = np.linspace(100.0, 130.0, n)
    return pd.DataFrame(
        {"open": base, "high": base + 1.0, "low": base - 1.0, "close": base, "volume": 1000.0},
        index=idx,
    )


def _hit(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "name": f"{symbol} Co",
        "timeframe": "1D",
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 78.4,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 129.8,
        "end_price": 112.6,
        "breakout_level": 112.6,
        "target": 129.6,
        "stop": 102.5,
        "rr": 1.7,
        "bars_ago": 1,
        "volume_confirmed": True,
        "trendlines": [[{"t": "2026-04-26", "price": 129.8}, {"t": "2026-09-26", "price": 112.6}]],
        "notes": "synthetic",
    }


def _blocking_fetch():
    """Blocking ``fetch_for_timeframe`` + teardown/release state.

    Returns ``(fetch, release, wait_idle)``: the caller always ``release()``s
    the event in a ``finally`` and waits for running fetch threads to drain so
    a late worker can never leak into the next test.
    """
    release = threading.Event()
    lock = threading.Lock()
    state = {"active": 0}
    idle = threading.Event()
    idle.set()

    def _fetch(symbol, timeframe, **kwargs):
        with lock:
            state["active"] += 1
            idle.clear()
        try:
            release.wait(10.0)
            return _make_df()
        finally:
            with lock:
                state["active"] -= 1
                if state["active"] == 0:
                    idle.set()

    def wait_idle(timeout: float = 5.0) -> bool:
        return idle.wait(timeout)

    return _fetch, release, wait_idle


def _call_bounded(fn, timeout: float = 2.0):
    """Run ``fn`` on a daemon thread; returns (thread, outcome, elapsed)."""
    outcome: dict = {}

    def _runner():
        try:
            outcome["items"] = fn()
        except BaseException as exc:  # noqa: BLE001 - surfaced by assertions
            outcome["error"] = exc

    thread = threading.Thread(target=_runner, daemon=True, name="enrich-call")
    started = time.monotonic()
    thread.start()
    thread.join(timeout)
    return thread, outcome, time.monotonic() - started


def test_batch_slow_fetch_returns_at_deadline(monkeypatch):
    """A hung multi-key fan-out returns at the deadline with empty markers."""
    fetch, release, wait_idle = _blocking_fetch()
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    items = [_hit("SLOWA"), _hit("SLOWB"), _hit("SLOWA")]
    thread, outcome, elapsed = _call_bounded(
        lambda: cp_api._enrich_with_candles(items, "1D")
    )
    try:
        assert not thread.is_alive(), f"enrichment hung past deadline ({elapsed:.2f}s)"
        assert elapsed < 1.0, f"enrichment waited {elapsed:.2f}s for a blocked fetch"
    finally:
        release.set()
        thread.join(5.0)
        wait_idle()

    assert "error" not in outcome, outcome.get("error")
    out = outcome["items"]
    assert [it["symbol"] for it in out] == ["SLOWA", "SLOWB", "SLOWA"]
    for item in out:
        assert item["candles"] == []
        assert item["last_close"] is None
        assert item["day_change_pct"] is None
        assert item["close_bar_date"] is None
        assert "tags" in item, "normal finalize markers must still be attached"
    # Late workers released in teardown returned a frame; it must be discarded.
    assert all(item["candles"] == [] for item in out)


def test_single_key_slow_fetch_is_bounded(monkeypatch):
    """The single-key path is bounded too (it used to fetch synchronously)."""
    fetch, release, wait_idle = _blocking_fetch()
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    items = [_hit("ONLYSLOW")]
    thread, outcome, elapsed = _call_bounded(
        lambda: cp_api._enrich_with_candles(items, "1D")
    )
    try:
        assert not thread.is_alive(), f"single-key enrichment hung ({elapsed:.2f}s)"
        assert elapsed < 1.0, f"single-key enrichment waited {elapsed:.2f}s"
    finally:
        release.set()
        thread.join(5.0)
        wait_idle()

    assert "error" not in outcome, outcome.get("error")
    out = outcome["items"]
    assert [it["symbol"] for it in out] == ["ONLYSLOW"]
    assert out[0]["candles"] == []
    assert out[0]["last_close"] is None
    assert out[0]["day_change_pct"] is None


def test_fast_fetch_attaches_real_frame(monkeypatch):
    """Fast path semantics are unchanged: frame, close and change attach."""
    df = _make_df()
    calls: list = []

    def _fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.5, raising=False)

    items = [_hit("FASTA"), _hit("FASTB")]
    out = cp_api._enrich_with_candles(items, "1D")

    assert [it["symbol"] for it in out] == ["FASTA", "FASTB"]
    assert sorted(calls) == [("FASTA", "1D"), ("FASTB", "1D")]
    expected_close, expected_change = cp_api._last_close_change(df)
    for item in out:
        assert item["candles"], "fast fetch must attach its candle series"
        assert item["candles"][-1]["c"] == expected_close
        assert item["last_close"] == expected_close
        assert item["day_change_pct"] == expected_change
        assert item["close_bar_date"]


def test_slow_key_times_out_without_blocking_fast_key(monkeypatch):
    """Completed keys attach within budget; unfinished keys stay frame-less."""
    release = threading.Event()
    lock = threading.Lock()
    state = {"slow_active": 0}
    idle = threading.Event()
    idle.set()
    df = _make_df()

    def _fetch(symbol, timeframe, **kwargs):
        if symbol == "SLOW":
            with lock:
                state["slow_active"] += 1
                idle.clear()
            try:
                release.wait(10.0)
                return df
            finally:
                with lock:
                    state["slow_active"] -= 1
                    if state["slow_active"] == 0:
                        idle.set()
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    items = [_hit("SLOW"), _hit("FAST")]
    thread, outcome, elapsed = _call_bounded(
        lambda: cp_api._enrich_with_candles(items, "1D")
    )
    try:
        assert not thread.is_alive(), f"enrichment hung past deadline ({elapsed:.2f}s)"
        assert elapsed < 1.0, f"enrichment waited {elapsed:.2f}s"
    finally:
        release.set()
        thread.join(5.0)
        idle.wait(5.0)

    assert "error" not in outcome, outcome.get("error")
    slow, fast = outcome["items"]
    assert slow["symbol"] == "SLOW"
    assert slow["candles"] == []
    assert slow["last_close"] is None
    assert fast["symbol"] == "FAST"
    assert fast["candles"], "fast key that finished in budget must enrich"
    assert fast["last_close"] == cp_api._last_close_change(df)[0]


def test_zero_budget_disables_deadline(monkeypatch):
    """A non-positive budget keeps fetches unbounded and completes normally."""
    df = _make_df()
    calls: list = []

    def _fetch(symbol, timeframe, **kwargs):
        calls.append(symbol)
        time.sleep(0.05)
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.0, raising=False)

    out = cp_api._enrich_with_candles([_hit("ZERO1"), _hit("ZERO2")], "1D")

    assert sorted(calls) == ["ZERO1", "ZERO2"]
    assert [it["symbol"] for it in out] == ["ZERO1", "ZERO2"]
    assert all(it["candles"] for it in out)
    assert all(it["last_close"] is not None for it in out)


def test_fetch_exception_is_logged_and_isolated(monkeypatch, caplog):
    """A worker future that raises logs a warning and only blanks its key."""
    df = _make_df()

    def _fetch(symbol, timeframe, lookback_bars, **kwargs):
        if symbol == "BADFUT":
            raise RuntimeError("fetch exploded")
        return df

    monkeypatch.setattr(cp_api, "_fetch_candles_retry", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 2.0, raising=False)

    with caplog.at_level(logging.WARNING, logger="api.chart_patterns"):
        out = cp_api._enrich_with_candles([_hit("BADFUT"), _hit("GOODFUT")], "1D")

    assert out[0]["candles"] == []
    assert out[0]["last_close"] is None
    assert out[1]["candles"], "healthy key must still enrich"
    assert "BADFUT 1D" in caplog.text
    assert "raised fetch exploded" in caplog.text


def test_pool_failure_under_budget_logs_skipped_fallback(monkeypatch, caplog):
    """Executor setup failure under an active deadline is logged, not silent."""

    def _boom(*args, **kwargs):
        raise AssertionError("no fetch expected when executor setup fails")

    def _bad_pool(*args, **kwargs):
        raise RuntimeError("cannot start pool")

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _boom)
    monkeypatch.setattr(cp_api, "ThreadPoolExecutor", _bad_pool)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 5.0, raising=False)

    with caplog.at_level(logging.WARNING, logger="api.chart_patterns"):
        out = cp_api._enrich_with_candles([_hit("POOLFAIL")], "1D")

    assert out[0]["candles"] == []
    assert out[0]["last_close"] is None
    assert "executor setup failed" in caplog.text
    assert "serial fallback skipped" in caplog.text
    assert "POOLFAIL 1D" in caplog.text


def test_recent_timeout_is_not_retried_immediately(monkeypatch):
    """A repeat load inside the timeout window skips the hung key."""
    fetch, release, wait_idle = _blocking_fetch()
    calls: list = []

    def _counting_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return fetch(symbol, timeframe, **kwargs)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _counting_fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.1, raising=False)

    try:
        thread, outcome, elapsed = _call_bounded(
            lambda: cp_api._enrich_with_candles([_hit("SLOWX")], "1D")
        )
        assert not thread.is_alive(), f"enrichment hung past deadline ({elapsed:.2f}s)"
        assert "error" not in outcome, outcome.get("error")
        assert len(calls) == 1
    finally:
        release.set()
        wait_idle()

    started = time.monotonic()
    out = cp_api._enrich_with_candles([_hit("SLOWX")], "1D")
    repeat_elapsed = time.monotonic() - started

    assert len(calls) == 1, "recently timed-out key must not be fetched again"
    assert repeat_elapsed < 0.5
    assert out[0]["candles"] == []
    assert out[0]["last_close"] is None
