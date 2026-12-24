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


def _frame(day: str, periods: int = 60) -> pd.DataFrame:
    """Five-minute bars from 09:15 IST, ending on the supplied session day."""
    index = pd.date_range(
        f"{day} 03:45", periods=periods, freq="5min", tz="UTC"
    )
    closes = [100.0 + i for i in range(periods)]
    return pd.DataFrame(
        {
            "open": closes,
            "high": [close + 1.0 for close in closes],
            "low": [close - 1.0 for close in closes],
            "close": closes,
            "volume": [10.0] * periods,
        },
        index=index,
    )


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


def test_market_hours_seed_defers_stale_cache_only_frame(monkeypatch):
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}

    def fetch(*_args, **_kwargs):
        raise AssertionError("cache-only mode must not fetch")

    assert not seed_from_fetch(
        store,
        "AAA",
        ["5m"],
        fetch,
        cache_fn=lambda _symbol, _tf: _frame("2026-12-23"),
        stats=stats,
        cache_only=True,
    )
    assert stats == {"deferred": 1}
    assert not store.has("AAA", "5m")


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


def test_market_hours_seed_rejects_stale_fetched_frame(monkeypatch):
    _pin_market_hours(monkeypatch)
    store = RingStore()
    stats = {}

    assert not seed_from_fetch(
        store,
        "AAA",
        ["5m"],
        lambda *_args, **_kwargs: _frame("2026-12-23"),
        cache_fn=lambda _symbol, _tf: None,
        stats=stats,
    )
    assert stats == {"fetched": 1}
    assert not store.has("AAA", "5m")
