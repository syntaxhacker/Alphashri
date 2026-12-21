"""Overall deadline for SSE stream fan-out workers.

The results stream worker and the watch live stream worker both fan out over
a bounded ``ThreadPoolExecutor``. Previously the executor was entered as a
context manager with no deadline, so a hung Upstox candle fetch / live chunk
held the worker (and its connection) until upstream returned. These tests
prove both workers terminate at the shared budget, emit only items that
finished in time, log a concise warning with counts, and leave fast paths and
the zero-budget (disabled) mode unchanged.
"""

from __future__ import annotations

import copy
import queue
import threading
import time

import numpy as np
import pandas as pd
import pytest

import api.chart_patterns as cp_api

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_enrich_timeout_markers():
    # Warm the lazy 48 MB instruments parse (tags_for) so the first timed test
    # measures the stream budget, not a one-time cold load outside it.
    cp_api.tags_for("__WARM__")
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


def _armed_row(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "setup_id": "breakout",
        "trigger_level": 100.0,
        "invalidate_level": 90.0,
        "base_days": 70,
        "range_pct": 10.0,
        "confidence": 80.0,
        "status": "forming",
        "end_date": "2026-09-26",
        "fresh": False,
    }


def _drain(out: queue.Queue, timeout: float = 2.0) -> list:
    """Drain worker queue frames until the terminator (mirrors the SSE drain)."""
    events = []
    end_at = time.monotonic() + timeout
    while True:
        remaining = max(0.0, end_at - time.monotonic())
        kind, payload = out.get(timeout=remaining)
        events.append((kind, payload))
        if kind in ("end", "error"):
            return events


def _run_worker(target, kwargs, timeout: float = 2.0):
    """Run a stream worker on a daemon thread; return (thread, elapsed)."""
    worker = threading.Thread(target=target, kwargs=kwargs, daemon=True)
    started = time.monotonic()
    worker.start()
    worker.join(timeout)
    return worker, time.monotonic() - started


def test_results_stream_worker_slow_fetch_ends_at_deadline(monkeypatch, caplog):
    """A blocked candle fetch must not hold the stream worker past the budget."""
    release = threading.Event()
    started = threading.Event()
    lock = threading.Lock()
    state = {"active": 0}
    idle = threading.Event()
    idle.set()
    df = _make_df()

    def _fetch(symbol, timeframe, **kwargs):
        if symbol == "SLOW":
            with lock:
                state["active"] += 1
                idle.clear()
            started.set()
            try:
                release.wait(10.0)
                return df
            finally:
                with lock:
                    state["active"] -= 1
                    if state["active"] == 0:
                        idle.set()
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    items = [_hit("SLOW"), _hit("FAST")]
    before = copy.deepcopy(items)
    out: queue.Queue = queue.Queue()
    stop = threading.Event()
    with caplog.at_level("WARNING", logger="api.chart_patterns"):
        worker, elapsed = _run_worker(
            cp_api._stream_results_worker,
            {
                "items": items, "default_timeframe": "1D",
                "fetch_lb": cp_api.config.READ_LOOKBACK_BARS,
                "lookback_bars": None, "out": out, "stop": stop,
            },
        )
        try:
            assert started.wait(timeout=1.0), "slow fetch never started"
            assert not worker.is_alive(), f"results stream worker hung ({elapsed:.2f}s)"
            assert elapsed < 1.0, f"results stream worker waited {elapsed:.2f}s for a blocked fetch"
            events = _drain(out)
            assert events[-1] == ("end", None)
            assert not [e for e in events if e[0] == "error"]
            emitted = [payload for kind, payload in events if kind == "item"]
            assert [it["symbol"] for it in emitted] == ["FAST"]
            assert emitted[0]["candles"]
            assert emitted[0]["last_close"] is not None
        finally:
            release.set()
            worker.join(5.0)
            idle.wait(5.0)

    assert "results stream" in caplog.text
    assert "1 of 2 task(s)" in caplog.text
    assert "budget deadline" in caplog.text
    # Late workers must not mutate the caller's items or enqueue after end.
    assert items == before
    assert out.empty()


def test_results_stream_worker_fast_path_emits_all_items(monkeypatch, caplog):
    """Fast fetches still stream every item, with no timeout warning."""
    df = _make_df()
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: df)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.5, raising=False)

    items = [_hit("FASTA"), _hit("FASTB")]
    out: queue.Queue = queue.Queue()
    with caplog.at_level("WARNING", logger="api.chart_patterns"):
        worker, _ = _run_worker(
            cp_api._stream_results_worker,
            {
                "items": items, "default_timeframe": "1D",
                "fetch_lb": cp_api.config.READ_LOOKBACK_BARS,
                "lookback_bars": None, "out": out, "stop": threading.Event(),
            },
        )
        assert not worker.is_alive()
        events = _drain(out)

    assert events[-1] == ("end", None)
    emitted = [payload for kind, payload in events if kind == "item"]
    assert {it["symbol"] for it in emitted} == {"FASTA", "FASTB"}
    assert all(it["candles"] and it["last_close"] is not None for it in emitted)
    assert "budget deadline" not in caplog.text


def test_results_stream_timeout_marks_key_and_repeat_skips_fetch(monkeypatch, caplog):
    """A stream timeout marks its unfinished keys; a repeat stream within the
    marker window skips their fetches instead of waiting the budget again."""
    release = threading.Event()
    started = threading.Event()
    calls: list = []
    calls_lock = threading.Lock()
    df = _make_df()

    def _fetch(symbol, timeframe, **kwargs):
        with calls_lock:
            calls.append(symbol)
        if symbol == "SLOW":
            started.set()
            release.wait(10.0)
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    out: queue.Queue = queue.Queue()
    with caplog.at_level("WARNING", logger="api.chart_patterns"):
        worker, _ = _run_worker(
            cp_api._stream_results_worker,
            {
                "items": [_hit("SLOW")], "default_timeframe": "1D",
                "fetch_lb": cp_api.config.READ_LOOKBACK_BARS,
                "lookback_bars": None, "out": out, "stop": threading.Event(),
            },
        )
        try:
            assert started.wait(timeout=1.0), "slow fetch never started"
            assert not worker.is_alive()
            assert cp_api._results_enrich_recently_timed_out(("SLOW", "1D"))
            _drain(out)
        finally:
            release.set()
            worker.join(5.0)

    with calls_lock:
        calls.clear()
    out2: queue.Queue = queue.Queue()
    worker2, elapsed2 = _run_worker(
        cp_api._stream_results_worker,
        {
            "items": [_hit("SLOW"), _hit("FAST")], "default_timeframe": "1D",
            "fetch_lb": cp_api.config.READ_LOOKBACK_BARS,
            "lookback_bars": None, "out": out2, "stop": threading.Event(),
        },
    )
    assert not worker2.is_alive()
    events = _drain(out2)
    with calls_lock:
        assert calls == ["FAST"], f"marked key was fetched again: {calls}"
    assert elapsed2 < 1.0
    emitted = {payload["symbol"]: payload for kind, payload in events if kind == "item"}
    assert emitted["SLOW"]["candles"] == []
    assert emitted["FAST"]["candles"]


def test_results_stream_worker_zero_budget_disables_deadline(monkeypatch, caplog):
    """Budget 0 keeps the old unbounded wait-until-complete behavior."""
    release = threading.Event()
    started = threading.Event()
    df = _make_df()

    def _fetch(symbol, timeframe, **kwargs):
        started.set()
        release.wait(10.0)
        return df

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.0, raising=False)

    out: queue.Queue = queue.Queue()
    worker = threading.Thread(
        target=cp_api._stream_results_worker,
        kwargs={
            "items": [_hit("GATED")], "default_timeframe": "1D",
            "fetch_lb": cp_api.config.READ_LOOKBACK_BARS,
            "lookback_bars": None, "out": out, "stop": threading.Event(),
        },
        daemon=True,
    )
    worker.start()
    try:
        assert started.wait(timeout=1.0)
        with pytest.raises(queue.Empty):
            out.get(timeout=0.15)
        assert worker.is_alive(), "zero budget must not cut off a slow fetch"
        release.set()
        worker.join(2.0)
        assert not worker.is_alive()
        events = _drain(out)
    finally:
        release.set()
        worker.join(5.0)

    assert events[-1] == ("end", None)
    emitted = [payload for kind, payload in events if kind == "item"]
    assert [it["symbol"] for it in emitted] == ["GATED"]
    assert emitted[0]["candles"]
    assert "budget deadline" not in caplog.text


def test_watch_stream_worker_slow_chunk_ends_at_deadline(monkeypatch, caplog):
    """A blocked watch.live chunk must not hold the watch stream worker."""
    release = threading.Event()
    started = threading.Event()
    lock = threading.Lock()
    state = {"active": 0}
    idle = threading.Event()
    idle.set()

    def _live(chunk_rows, min_rel_volume=0.7):
        if any(r["symbol"].startswith("SL") for r in chunk_rows):
            with lock:
                state["active"] += 1
                idle.clear()
            started.set()
            try:
                release.wait(10.0)
            finally:
                with lock:
                    state["active"] -= 1
                    if state["active"] == 0:
                        idle.set()
        return [
            dict(r, state="triggered", ltp=101.0, rel_volume=1.2,
                 vol_adj=1.1, pct_to_trigger=1.0)
            for r in chunk_rows
        ]

    monkeypatch.setattr(cp_api.watch_mod, "live", _live)
    monkeypatch.setattr(cp_api, "_STREAM_LIVE_CHUNK", 2, raising=False)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.2, raising=False)

    rows = [_armed_row("AAA"), _armed_row("BBB"), _armed_row("SL1"), _armed_row("SL2")]
    before = [dict(r) for r in rows]
    out: queue.Queue = queue.Queue()
    with caplog.at_level("WARNING", logger="api.chart_patterns"):
        worker, elapsed = _run_worker(
            cp_api._stream_watch_live_worker,
            {"rows": rows, "min_rel_volume": 0.7, "out": out, "stop": threading.Event()},
        )
        try:
            assert started.wait(timeout=1.0), "slow watch.live chunk never started"
            assert not worker.is_alive(), f"watch stream worker hung ({elapsed:.2f}s)"
            assert elapsed < 1.0, f"watch stream worker waited {elapsed:.2f}s for a blocked chunk"
            events = _drain(out)
            assert events[-1] == ("end", None)
            assert not [e for e in events if e[0] == "error"]
            emitted = [payload for kind, payload in events if kind == "item"]
            assert {r["symbol"] for r in emitted} == {"AAA", "BBB"}
        finally:
            release.set()
            worker.join(5.0)
            idle.wait(5.0)

    assert "watch stream" in caplog.text
    assert "1 of 2 task(s)" in caplog.text
    assert "budget deadline" in caplog.text
    assert rows == before
    assert out.empty()


def test_watch_stream_worker_fast_path_emits_all_rows(monkeypatch, caplog):
    """Fast chunked watch.live calls still stream every row."""
    def _live(chunk_rows, min_rel_volume=0.7):
        return [
            dict(r, state="triggered", ltp=101.0, rel_volume=1.2,
                 vol_adj=1.1, pct_to_trigger=1.0)
            for r in chunk_rows
        ]

    monkeypatch.setattr(cp_api.watch_mod, "live", _live)
    monkeypatch.setattr(cp_api, "_STREAM_LIVE_CHUNK", 2, raising=False)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.5, raising=False)

    rows = [_armed_row("AAA"), _armed_row("BBB"), _armed_row("CCC")]
    out: queue.Queue = queue.Queue()
    with caplog.at_level("WARNING", logger="api.chart_patterns"):
        worker, _ = _run_worker(
            cp_api._stream_watch_live_worker,
            {"rows": rows, "min_rel_volume": 0.7, "out": out, "stop": threading.Event()},
        )
        assert not worker.is_alive()
        events = _drain(out)

    assert events[-1] == ("end", None)
    emitted = [payload for kind, payload in events if kind == "item"]
    assert {r["symbol"] for r in emitted} == {"AAA", "BBB", "CCC"}
    assert all(r["state"] == "triggered" for r in emitted)
    assert "budget deadline" not in caplog.text


def test_watch_stream_worker_zero_budget_disables_deadline(monkeypatch, caplog):
    """Budget 0 disables the watch stream deadline as well."""
    release = threading.Event()
    started = threading.Event()

    def _live(chunk_rows, min_rel_volume=0.7):
        started.set()
        release.wait(10.0)
        return [dict(r, state="triggered", ltp=101.0) for r in chunk_rows]

    monkeypatch.setattr(cp_api.watch_mod, "live", _live)
    monkeypatch.setattr(cp_api, "_RESULTS_ENRICH_TIMEOUT_SEC", 0.0, raising=False)

    out: queue.Queue = queue.Queue()
    worker = threading.Thread(
        target=cp_api._stream_watch_live_worker,
        kwargs={"rows": [_armed_row("GATED")], "min_rel_volume": 0.7,
                "out": out, "stop": threading.Event()},
        daemon=True,
    )
    worker.start()
    try:
        assert started.wait(timeout=1.0)
        with pytest.raises(queue.Empty):
            out.get(timeout=0.15)
        assert worker.is_alive(), "zero budget must not cut off a slow watch chunk"
        release.set()
        worker.join(2.0)
        assert not worker.is_alive()
        events = _drain(out)
    finally:
        release.set()
        worker.join(5.0)

    assert events[-1] == ("end", None)
    emitted = [payload for kind, payload in events if kind == "item"]
    assert [r["symbol"] for r in emitted] == ["GATED"]
    assert "budget deadline" not in caplog.text
