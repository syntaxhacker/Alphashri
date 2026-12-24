"""Current-session live-hit gate and live-seed freshness regressions."""

from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

from chart_patterns import live as live_mod
from chart_patterns.live import RingStore, seed_from_fetch

pytestmark = pytest.mark.unit

IST_ZONE = ZoneInfo("Asia/Kolkata")
NOW = datetime(2026, 12, 24, 15, 0, tzinfo=IST_ZONE)


def _ohlcv_frame(index: pd.DatetimeIndex) -> pd.DataFrame:
    closes = [100.0 + i for i in range(len(index))]
    return pd.DataFrame(
        {
            "open": closes,
            "high": [close + 1.0 for close in closes],
            "low": [close - 1.0 for close in closes],
            "close": closes,
            "volume": [10.0] * len(index),
        },
        index=index,
    )


def _frame(day: str, periods: int = 60) -> pd.DataFrame:
    """Five-minute bars from 09:15 IST, ending on the supplied session day."""
    index = pd.date_range(
        f"{day} 03:45", periods=periods, freq="5min", tz="UTC"
    )
    return _ohlcv_frame(index)


def _tf_frame(tf: str, session_day: str) -> pd.DataFrame:
    """60 bars ending on ``session_day`` using each TF's timestamp convention."""
    if tf == "1D":
        # Daily bars are indexed at IST midnight (18:30 UTC on the prior day).
        end = pd.Timestamp(f"{session_day} 00:00", tz=IST_ZONE).tz_convert("UTC")
        freq = "D"
    else:
        # Use a fixed historical tail on the intended IST session date.
        end = pd.Timestamp(f"{session_day} 10:00", tz="UTC")
        freq = {"5m": "5min", "15m": "15min", "1h": "h"}[tf]
    return _ohlcv_frame(pd.date_range(end=end, periods=60, freq=freq))


def _pin_market_hours(monkeypatch) -> None:
    monkeypatch.setattr(live_mod, "_now_ist", lambda: NOW)
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)


def test_live_sink_rejects_old_end_date_and_keeps_today(monkeypatch):
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_today_iso", lambda: "2026-12-24")
    buffer = []
    sink = srv._pattern_live_make_hit_sink(buffer)

    sink({"symbol": "OLD", "end_date": "2026-12-23 15:05:00+05:30"})
    sink({"symbol": "TODAY", "end_date": "2026-12-24 09:35:00+05:30"})

    assert [hit["symbol"] for hit in buffer] == ["TODAY"]


def test_live_sink_keeps_missing_end_date_legacy_behavior(monkeypatch):
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_today_iso", lambda: "2026-12-24")
    buffer = []
    sink = srv._pattern_live_make_hit_sink(buffer)

    sink({"symbol": "MISSING"})
    sink({"symbol": "NONE", "end_date": None})

    assert [hit["symbol"] for hit in buffer] == ["MISSING", "NONE"]


@pytest.mark.parametrize("tf", ["5m", "15m", "1h"])
def test_market_hours_seed_defers_stale_cache_only_frame(monkeypatch, tf):
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}

    def fetch(*_args, **_kwargs):
        raise AssertionError("cache-only mode must not fetch")

    assert not seed_from_fetch(
        store,
        "AAA",
        [tf],
        fetch,
        cache_fn=lambda _symbol, _tf: _tf_frame(tf, "2026-12-23"),
        stats=stats,
        cache_only=True,
    )
    assert stats == {"deferred": 1}
    assert not store.has("AAA", tf)


def test_market_hours_seed_cache_only_recovers_same_session_frame(monkeypatch):
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}

    def fetch(*_args, **_kwargs):
        raise AssertionError("a current cache frame needs no upstream fetch")

    assert seed_from_fetch(
        store,
        "AAA",
        ["5m"],
        fetch,
        cache_fn=lambda _symbol, _tf: _frame("2026-12-24"),
        stats=stats,
        cache_only=True,
    )
    assert stats == {"cached": 1}
    assert store.has("AAA", "5m")
    assert store.frame("AAA", "5m").index[-1].tz_convert(live_mod.IST).date().isoformat() == (
        "2026-12-24"
    )


@pytest.mark.parametrize("tf", ["5m", "15m", "1h"])
def test_market_hours_seed_rejects_stale_injected_cache_before_fetch(
    monkeypatch, tf
):
    """An injected stale cache frame is a miss, not a cache-only shortcut."""
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}
    calls = []

    def fetch(symbol, timeframe, lookback_bars=None):
        calls.append((symbol, timeframe, lookback_bars))
        return _tf_frame(tf, "2026-12-23")

    assert not seed_from_fetch(
        store,
        "AAA",
        [tf],
        fetch,
        cache_fn=lambda _symbol, _tf: _tf_frame(tf, "2026-12-23"),
        stats=stats,
    )
    assert calls == [("AAA", tf, live_mod.SEED_BARS_BY_TF[tf])]
    assert stats == {"fetched": 1}
    assert not store.has("AAA", tf)


@pytest.mark.parametrize("tf", ["5m", "15m", "1h"])
def test_market_hours_seed_rejects_stale_fetched_frame(monkeypatch, tf):
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}

    assert not seed_from_fetch(
        store,
        "AAA",
        [tf],
        lambda *_args, **_kwargs: _tf_frame(tf, "2026-12-23"),
        cache_fn=lambda _symbol, _tf: None,
        stats=stats,
    )
    assert stats == {"fetched": 1}
    assert not store.has("AAA", tf)


@pytest.mark.parametrize("source", ["cache", "fetch"])
def test_market_hours_seed_allows_previous_session_daily_frame(
    monkeypatch, source
):
    """A 1D ring may seed from the last completed session during market hours."""
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}
    daily = _tf_frame("1D", "2026-12-23")
    assert daily.index[-1] == pd.Timestamp("2026-12-22 18:30", tz="UTC")

    def fetch(*_args, **_kwargs):
        if source == "cache":
            raise AssertionError("a daily cache frame needs no upstream fetch")
        return daily

    assert seed_from_fetch(
        store,
        "RELIANCE",
        ["1D"],
        fetch,
        cache_fn=(
            (lambda _symbol, _tf: daily)
            if source == "cache"
            else (lambda _symbol, _tf: None)
        ),
        stats=stats,
        cache_only=source == "cache",
    )
    assert stats == {("cached" if source == "cache" else "fetched"): 1}
    assert store.has("RELIANCE", "1D")
    assert store.frame("RELIANCE", "1D").index[-1] == daily.index[-1]
