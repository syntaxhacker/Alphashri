"""Intraday chart-payload timestamps and trade-window alignment.

Regression for the invariant soak: a 5m chart payload collapsed every bar to
its session's midnight stamp (43 unique times for 3,114 bars), which also left
trade markers outside the returned candle window.
"""

from __future__ import annotations

import copy
from types import SimpleNamespace

import pandas as pd
import pytest

pytestmark = pytest.mark.unit

from api import backtest_routes as routes
from backtest import chart_data
from backtest.strategies import pattern_trade as pattern_strategy
from backtest.strategies import trendline_fvg as trendline_strategy


_PAYLOAD_BUILDERS = pytest.mark.parametrize(
    "build_payload",
    [pattern_strategy._build_candle_payload, trendline_strategy._build_candle_payload],
    ids=["pattern_trade", "trendline_fvg"],
)


def _intraday_frame(tz: str = "Asia/Kolkata", days: int = 3, bars_per_day: int = 75):
    """5m NSE-style frame (09:15..15:25) ending on today's IST session."""
    day0 = pd.Timestamp.now(tz="Asia/Kolkata").normalize() - pd.Timedelta(days=days - 1)
    stamps = []
    for offset in range(days):
        session_open = day0 + pd.Timedelta(days=offset, hours=9, minutes=15)
        stamps.extend(pd.date_range(session_open, periods=bars_per_day, freq="5min"))
    idx = pd.DatetimeIndex(stamps).tz_convert(tz)
    n = len(idx)
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(n)],
            "high": [101.0 + i for i in range(n)],
            "low": [99.0 + i for i in range(n)],
            "close": [100.5 + i for i in range(n)],
            "volume": [1000.0 + i for i in range(n)],
        },
        index=idx,
    )


def _daily_frame(n: int = 30) -> pd.DataFrame:
    end = pd.Timestamp.now(tz="Asia/Kolkata").normalize()
    idx = pd.date_range(end=end, periods=n, freq="D", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(n)],
            "high": [101.0 + i for i in range(n)],
            "low": [99.0 + i for i in range(n)],
            "close": [100.5 + i for i in range(n)],
            "volume": [1000.0 + i for i in range(n)],
        },
        index=idx,
    )


def _ist_wall(index) -> pd.DatetimeIndex:
    idx = pd.DatetimeIndex(index)
    if idx.tz is None:
        idx = idx.tz_localize("UTC")
    return idx.tz_convert("Asia/Kolkata")


def _trade(entry_time, exit_time, entry_price=100.0, exit_price=101.0, **extra):
    trade = {
        "entry_price": entry_price,
        "exit_price": exit_price,
        "entry_time": entry_time,
        "exit_time": exit_time,
        "quantity": 10,
        "gross_pnl": 10.0,
        "trading_costs": 1.0,
        "net_pnl": 9.0,
        "net_pnl_pct": 0.9,
        "exit_reason": "TP",
        "side": "LONG",
        "hold_duration_minutes": 15,
    }
    trade.update(extra)
    return trade


def _client(user_id: int = 7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def isolated_chart_state():
    handler = routes._backtest_handler
    cache_snapshot = copy.deepcopy(handler.backtest_cache)
    tf_cache_snapshot = dict(routes._chart_tf_cache._entries)
    routes._chart_tf_cache._entries.clear()
    chart_data._CHART_MEMO.clear()
    try:
        yield handler
    finally:
        handler.backtest_cache.clear()
        handler.backtest_cache.update(cache_snapshot)
        routes._chart_tf_cache._entries.clear()
        routes._chart_tf_cache._entries.update(tf_cache_snapshot)
        chart_data._CHART_MEMO.clear()


# ---------------------------------------------------------------------------
# strategy candle payload timestamps
# ---------------------------------------------------------------------------


@_PAYLOAD_BUILDERS
@pytest.mark.parametrize("tz", ["Asia/Kolkata", "UTC"])
def test_intraday_payload_index_round_trips_every_bar(build_payload, tz):
    frame = _intraday_frame(tz=tz)
    expected = [
        ts.strftime("%Y-%m-%dT%H:%M:%S") for ts in _ist_wall(frame.index)
    ]

    payload = build_payload(frame, 90)

    assert payload["index"] == expected
    assert len(set(payload["index"])) == len(frame)
    assert set(payload) == {"index", "open", "high", "low", "close", "volume"}
    assert payload["close"] == [float(v) for v in frame["close"]]


@_PAYLOAD_BUILDERS
def test_daily_payload_index_stays_session_midnight(build_payload):
    frame = _daily_frame()

    payload = build_payload(frame, 90)

    assert payload["index"] == [
        f"{ts.date().isoformat()}T00:00:00" for ts in _ist_wall(frame.index)
    ]
    assert all(stamp.endswith("T00:00:00") for stamp in payload["index"])


# ---------------------------------------------------------------------------
# chart_data marker/window alignment
# ---------------------------------------------------------------------------


def _intraday_candles(days: int = 2):
    frame = _intraday_frame(days=days)
    return frame, chart_data.format_candle_data(frame)


def test_intraday_markers_match_bars_and_drop_out_of_window_trades():
    frame, candles = _intraday_candles()
    inside = _trade(candles[10]["time"][:16], candles[20]["time"][:16])
    outside = _trade("2025-01-28T09:15", "2025-01-28T10:00")
    date_only = _trade(
        None,
        None,
        entry_date=candles[0]["date"],
        exit_date=candles[75]["date"],
    )

    out = chart_data.build_chart_data_for_symbol(
        "TEST", frame, [inside, outside, date_only]
    )

    assert out["total_trades"] == 2
    assert out["date_range"] == {
        "start": candles[0]["date"],
        "end": candles[-1]["date"],
    }
    entry, exit_, date_entry, date_exit = out["trades"]
    assert entry["candle_idx"] == 10
    assert exit_["candle_idx"] == 20
    # Date-only trades resolve to the first real bar of that session, not midnight.
    assert date_entry["time"] == candles[0]["time"]
    assert date_entry["candle_idx"] == 0
    assert date_exit["time"] == candles[75]["time"]
    assert date_exit["candle_idx"] == 75
    for marker in out["trades"]:
        assert marker["time"] is not None
        assert candles[0]["date"] <= marker["time"][:10] <= candles[-1]["date"]
        assert marker["candle_idx"] is not None


def test_chart_route_does_not_collapse_intraday_payload_times(isolated_chart_state):
    frame = _intraday_frame()
    candles_payload = pattern_strategy._build_candle_payload(frame, 90)
    trades = [
        _trade(candles_payload["index"][5][:16], candles_payload["index"][6][:16]),
        _trade("2025-01-28T09:15", "2025-01-28T10:00"),
    ]
    isolated_chart_state.backtest_cache[7] = {
        "candles": {"SYNTH": candles_payload},
        "chart_data": {"SYNTH": {"trades": trades}},
        "config": {"params": {"or_minutes": 15}, "strategy": "pattern_trade"},
        "results": [],
    }

    resp = _client().get("/api/backtest/chart/SYNTH")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    times = [candle["time"] for candle in body["candles"]]
    assert len(times) == len(frame)
    assert len(set(times)) == len(frame)
    assert all(not stamp.endswith("T00:00:00") for stamp in times)
    assert body["total_trades"] == 1
    for marker in body["trades"]:
        assert times[0][:10] <= marker["time"][:10] <= times[-1][:10]


# ---------------------------------------------------------------------------
# strategy trade_list shares the candle payload window
# ---------------------------------------------------------------------------


def _seed_trendline_run(monkeypatch, frame, trades):
    from chart_patterns import candles as chart_candles

    monkeypatch.setattr(
        chart_candles, "fetch_for_timeframe", lambda *a, **k: frame
    )

    class _Adapter:
        def run_on_candles(self, candles, params, symbol):
            return [dict(trade) for trade in trades]

    monkeypatch.setattr(trendline_strategy, "_resolve_adapter", lambda: _Adapter())


def test_trendline_candle_window_covers_trade_list(monkeypatch):
    frame = _intraday_frame()
    ist = _ist_wall(frame.index)
    early = _trade(
        ist[10].strftime("%Y-%m-%dT%H:%M"),
        ist[20].strftime("%Y-%m-%dT%H:%M"),
    )
    _seed_trendline_run(monkeypatch, frame, [early])

    # days=1 trims to the last session; the early trade must pull the window back.
    out = trendline_strategy.run_single_stock_backtest(
        ("RELIANCE", {"timeframe": "5m"}, 1)
    )

    assert out["success"] is True, out
    assert out["trade_list"] == [early]
    times = out["candles"]["index"]
    assert len(set(times)) == len(frame)
    assert times[0][:10] == ist[10].strftime("%Y-%m-%d")
    assert all(
        times[0][:10] <= trade["entry_time"][:10] <= times[-1][:10]
        for trade in out["trade_list"]
    )


def test_pattern_candle_window_covers_trade_list(monkeypatch):
    frame = _intraday_frame()
    ist = _ist_wall(frame.index)
    early = _trade(
        ist[10].strftime("%Y-%m-%dT%H:%M"),
        ist[20].strftime("%Y-%m-%dT%H:%M"),
    )
    monkeypatch.setattr(
        pattern_strategy, "simulate_pattern_trades", lambda *a, **k: [early]
    )
    from chart_patterns import candles as chart_candles

    monkeypatch.setattr(
        chart_candles, "fetch_for_timeframe", lambda *a, **k: frame
    )

    out = pattern_strategy.run_single_stock_backtest(
        ("RELIANCE", {"timeframe": "5m"}, 1)
    )

    assert out["success"] is True, out
    assert out["trade_list"] == [early]
    times = out["candles"]["index"]
    assert len(set(times)) == len(frame)
    assert times[0][:10] == ist[10].strftime("%Y-%m-%d")
    assert all(
        times[0][:10] <= trade["entry_time"][:10] <= times[-1][:10]
        for trade in out["trade_list"]
    )
