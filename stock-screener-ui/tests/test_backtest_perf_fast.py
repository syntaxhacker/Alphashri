"""Disk candle cache, bounded retries, holiday skip and overlay cap (perf lane).

Run:
    CI_MODE=1 BACKTEST_ENGINE=candle \
        .venv/bin/python -m pytest tests/test_backtest_perf_fast.py -q -p no:xdist
"""

import os
import sys
import threading
import time
from pathlib import Path

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import numpy as np
import pandas as pd
import pytest

import backtest.api as bapi
import backtest.chart_data as chart_data
import backtest.utils as bt_utils

pytestmark = pytest.mark.unit


@pytest.fixture
def isolated_cache(monkeypatch, tmp_path):
    cache_dir = tmp_path / "candle_cache"
    monkeypatch.setattr(bt_utils, "CACHE_DIR", cache_dir)
    with bt_utils._DISK_LOCK:
        bt_utils._MEM_CACHE.clear()
    monkeypatch.setattr(bt_utils, "RETRY_DELAYS", (0.0, 0.0))
    yield cache_dir
    with bt_utils._DISK_LOCK:
        bt_utils._MEM_CACHE.clear()


def _frame(n=20):
    idx = pd.date_range("2026-09-01 09:15", periods=n, freq="5min", tz="UTC")
    return pd.DataFrame(
        {"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.5, "volume": 1000.0},
        index=idx,
    )


_UNSET = object()


class _UpstreamFake:
    def __init__(self, result=_UNSET, delay=0.0):
        self.result = _frame() if result is _UNSET else result
        self.delay = delay
        self.calls = []
        self.inflight = 0
        self.max_inflight = 0
        self._lock = threading.Lock()

    def _record(self, name, kwargs):
        with self._lock:
            self.calls.append((name, kwargs))
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
        if self.delay:
            time.sleep(self.delay)
        with self._lock:
            self.inflight -= 1
        return self.result

    def fetch_historical_data_v3(self, **kwargs):
        return self._record("historical", kwargs)

    def fetch_intraday_data_v3(self, **kwargs):
        return self._record("intraday", kwargs)


class TestDiskCandleCache:
    def test_historical_range_cached_and_never_expires(self, isolated_cache):
        upstream = _UpstreamFake()
        client = bt_utils.CachedUpstoxClient(upstream)
        kwargs = dict(symbol="SBIN", unit="minutes", interval=5,
                      to_date="2026-09-30", from_date="2026-08-01")
        first = client.fetch_historical_data_v3(**kwargs)
        second = client.fetch_historical_data_v3(**kwargs)
        assert len(upstream.calls) == 1
        pd.testing.assert_frame_equal(first, second)

        # Age the meta past any TTL and drop the in-memory copy: historical is immutable.
        for meta in isolated_cache.rglob("*.meta"):
            import json
            data = json.loads(meta.read_text())
            data["saved_at"] = time.time() - 30 * 86400
            meta.write_text(json.dumps(data))
        with bt_utils._DISK_LOCK:
            bt_utils._MEM_CACHE.clear()
        third = client.fetch_historical_data_v3(**kwargs)
        assert len(upstream.calls) == 1
        pd.testing.assert_frame_equal(first, third)

    def test_today_partial_window_ttl_60s_and_session_pin(self, isolated_cache, monkeypatch):
        today = bt_utils.datetime.now(bt_utils.IST).date().isoformat()
        live = f"live:{today}"
        fresh = {"version": bt_utils.CACHE_VERSION, "saved_at": time.time() - 30, "session": live}
        stale = {"version": bt_utils.CACHE_VERSION, "saved_at": time.time() - 61, "session": live}
        assert bt_utils._meta_fresh(fresh, live) is True
        assert bt_utils._meta_fresh(stale, live) is False
        assert bt_utils._meta_fresh(fresh, "closed:2026-09-30") is False

        closed_session = "closed:2026-09-30"
        pinned = {"version": bt_utils.CACHE_VERSION, "saved_at": time.time() - 10 * 86400,
                  "session": closed_session, "empty": False}
        assert bt_utils._meta_fresh(pinned, closed_session) is True

    def test_retry_bounded_and_typed_error(self, isolated_cache):
        upstream = _UpstreamFake(result=None)
        client = bt_utils.CachedUpstoxClient(upstream)
        out = client.fetch_historical_data_v3(
            symbol="FAILSYM", unit="minutes", interval=5,
            to_date="2026-09-30", from_date="2026-08-01",
        )
        assert out is None
        assert len(upstream.calls) == bt_utils.FETCH_RETRIES + 1
        detail = bt_utils.get_recent_fetch_error("FAILSYM", 0.0)
        assert detail and detail.startswith("market_data_unavailable:")
        assert "FAILSYM" in detail

        result = {"skipped_stocks": [{"symbol": "FAILSYM", "error": "No data"}]}
        bapi._rewrite_provider_errors(result, 0.0)
        assert result["skipped_stocks"][0]["error"] == detail

    def test_intraday_skipped_on_non_trading_session(self, isolated_cache, monkeypatch):
        from datetime import datetime as _datetime
        from types import SimpleNamespace

        # Pin to a post-open IST instant so the pre-open guard in
        # fetch_intraday_data_v3 cannot mask the trading-session branch.
        monkeypatch.setattr(
            bt_utils, "datetime",
            SimpleNamespace(
                now=lambda tz=None: _datetime(2026, 9, 30, 16, 0, tzinfo=tz or bt_utils.IST)
            ),
        )
        upstream = _UpstreamFake()
        client = bt_utils.CachedUpstoxClient(upstream)
        monkeypatch.setattr(bt_utils, "_is_trading_session", lambda: False)
        assert client.fetch_intraday_data_v3(symbol="SBIN", interval="5") is None
        assert upstream.calls == []

        monkeypatch.setattr(bt_utils, "_is_trading_session", lambda: True)
        monkeypatch.setattr(bt_utils, "_market_open", lambda: False)
        monkeypatch.setattr(bt_utils, "_session_key", lambda to_date: "closed:2026-09-30")
        assert client.fetch_intraday_data_v3(symbol="SBIN", interval="5") is not None
        assert client.fetch_intraday_data_v3(symbol="SBIN", interval="5") is not None
        assert len(upstream.calls) == 1

    def test_prefetch_parallel_bounded(self, isolated_cache, monkeypatch):
        upstream = _UpstreamFake(delay=0.12)
        client = bt_utils.CachedUpstoxClient(upstream)
        monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (client, None))
        symbols = ["A", "B", "C", "D", "E", "F", "G", "H"]
        t0 = time.monotonic()
        stats = bt_utils.prefetch_candles(
            symbols, "minutes", 5, "2026-09-30", "2026-08-01", include_intraday=False
        )
        elapsed = time.monotonic() - t0
        assert stats["prefetched"] == len(symbols)
        assert upstream.max_inflight <= bt_utils.MAX_UPSTOX_CONCURRENCY
        assert len(upstream.calls) == len(symbols)
        assert elapsed < 0.12 * len(symbols) * 0.8

    def test_handler_surfaces_typed_provider_error(self, isolated_cache, monkeypatch):
        class _DummyStrategy:
            def validate_params(self, params):
                return []

            def run(self, symbols, days, params, progress_callback=None):
                return {
                    "skipped_stocks": [{"symbol": "BADSYM", "error": "No data"}],
                    "results": [], "totals": {}, "chart_data": {}, "candles": {}, "config": {},
                }

        monkeypatch.setattr("backtest.strategies.get_strategy", lambda sid: _DummyStrategy)
        monkeypatch.setattr(bt_utils, "get_recent_fetch_error",
                            lambda sym, since: "market_data_unavailable: Upstox 429")
        out = bapi.handle_run_backtest({"strategy": "orb", "symbols": ["BADSYM"], "days": 30})
        assert "market_data_unavailable" in out.get("error", "")
        assert "Backtest failed for all symbols" in out.get("error", "")


class TestChartPatternDetectionCap:
    def test_long_frame_capped_to_newest_800_bars(self, monkeypatch):
        seen = {"len": None}

        def _fake_detect(frame, tf, symbol):
            seen["len"] = len(frame)
            return []

        monkeypatch.setattr("chart_patterns.engine.detect_patterns", _fake_detect)
        n = 1200
        idx = pd.date_range("2026-06-01 09:15", periods=n, freq="5min", tz="UTC")
        df = pd.DataFrame(
            {"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.5, "volume": 1000.0},
            index=idx,
        )
        assert chart_data.extract_detected_pattern_overlays(df, "5m", "SBIN") == []
        assert seen["len"] == chart_data._DETECT_BARS_CAP
