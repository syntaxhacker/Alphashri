"""Focused unit tests for backtest pattern overlays and timeframe fallbacks."""

from __future__ import annotations

import copy
import json
import pickle
import sys
from types import ModuleType, SimpleNamespace

import pandas as pd
import pytest

pytestmark = pytest.mark.unit

from api import backtest_routes as routes
from api.backtest_routes import (
    _BACKTEST_TF_MINUTES_TO_ID,
    _fallback_tf_candles,
    _read_cached_tf_candles,
    _resample_daily_cached,
)
from backtest import chart_data
from backtest.adapters import pattern_trade as pt
from backtest.chart_data import build_chart_data_for_symbol, extract_pattern_overlays


def _daily_frame(n: int = 90) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="Asia/Kolkata")
    base = pd.Series(range(100, 100 + n), index=idx, dtype=float)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 2.0,
            "low": base - 2.0,
            "close": base + 1.0,
            "volume": 100_000.0,
        },
        index=idx,
    )


def _pattern_params(**over):
    params = {
        "pattern_id": "bear_flag",
        "side": "auto",
        "signal_status": "any",
        "holding_bars": 1,
        "stop_loss_pct": 0.0,
        "take_profit_pct": 0.0,
        "trade_size": 100,
    }
    params.update(over)
    return params


def _full_geometry_hit(pattern_id: str = "bear_flag", **over):
    hit = {
        "pattern_id": pattern_id,
        "pattern_name": pattern_id.replace("_", " ").title(),
        "direction": "bearish",
        "status": "confirmed",
        "quality": "high",
        "confidence": 82.5,
        "start_date": "2026-02-01",
        "end_date": "2026-02-20",
        "start_price": 120.0,
        "end_price": 110.0,
        "breakout_level": 109.0,
        "target": 95.0,
        "stop": 115.0,
        "rr": 2.1,
        "notes": "  measured move  ",
        "trendlines": [
            [
                {"t": "2026-02-01", "price": 120.0},
                {"t": "2026-02-20", "price": 110.0},
            ],
            [
                {"t": "2026-02-02", "price": 118.0},
                {"t": "2026-02-18", "price": 112.0},
                {"t": "2026-02-19", "price": None},
            ],
        ],
        "pivots": [
            {"t": "2026-02-05", "price": 115.0, "kind": "high"},
            {"t": "2026-02-08", "price": 105.0, "kind": "low"},
            {"t": "2026-02-09", "price": 107.0, "kind": "weird"},
        ],
    }
    hit.update(over)
    return hit


def _chart_candles_df(periods: int = 5) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(periods)],
            "high": [101.0 + i for i in range(periods)],
            "low": [99.5 + i for i in range(periods)],
            "close": [100.5 + i for i in range(periods)],
            "volume": [1000 + 100 * i for i in range(periods)],
        },
        index=pd.date_range("2024-01-15 09:15:00", periods=periods, freq="5min"),
    )


_BASE_TRADE = {
    "entry_price": 100.0,
    "exit_price": 102.0,
    "entry_time": "2024-01-15T09:15:00",
    "exit_time": "2024-01-15T09:30:00",
    "quantity": 100,
    "gross_pnl": 200.0,
    "trading_costs": 15.0,
    "net_pnl": 185.0,
    "net_pnl_pct": 1.85,
    "exit_reason": "TP",
    "date": "2024-01-15",
}


def _seed_chart_cache(
    user_id: int = 7,
    symbol: str = "SYNTH",
    candles=None,
    trades=None,
    config=None,
):
    routes._backtest_handler.backtest_cache[user_id] = {
        "candles": candles if candles is not None else {symbol: _chart_candles_df()},
        "chart_data": {
            symbol: {"trades": trades if trades is not None else [dict(_BASE_TRADE)]}
        },
        "config": config
        if config is not None
        else {"params": {"or_minutes": 15}, "strategy": "pattern_trade"},
        "results": [],
    }


def _client(user_id: int = 7):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    if user_id is not None:
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _install_failing_upstox(monkeypatch, mode: str = "init"):
    class _FakeAuth:
        access_token = None

    class _FakeUpstoxAPI:
        def __init__(self, **kwargs):
            if mode == "init":
                raise ValueError("corrupt instruments cache")
            self.auth_handler = _FakeAuth()

        def fetch_historical_data_v3(self, symbol=None, **kwargs):
            if mode == "fetch":
                raise RuntimeError("upstream unavailable")
            return None

        def fetch_intraday_data_v3(self, symbol=None, **kwargs):
            if mode == "fetch":
                raise RuntimeError("upstream unavailable")
            return None

    stub = ModuleType("upstox_trader.config_and_utils.upstox_api")
    stub.UpstoxAPI = _FakeUpstoxAPI
    monkeypatch.setitem(sys.modules, "upstox_trader.config_and_utils.upstox_api", stub)
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-token")


@pytest.fixture(autouse=True)
def _isolate_router_and_chart_state():
    handler = routes._backtest_handler
    cache_snapshot = copy.deepcopy(handler.backtest_cache)
    progress_snapshot = copy.deepcopy(handler.progress_state)
    tf_cache_snapshot = dict(routes._chart_tf_cache._entries)
    routes._chart_tf_cache._entries.clear()
    chart_data._CHART_MEMO.clear()
    try:
        yield
    finally:
        handler.backtest_cache.clear()
        handler.backtest_cache.update(cache_snapshot)
        handler.progress_state.clear()
        handler.progress_state.update(progress_snapshot)
        routes._chart_tf_cache._entries.clear()
        routes._chart_tf_cache._entries.update(tf_cache_snapshot)
        chart_data._CHART_MEMO.clear()


# ---------------------------------------------------------------------------
# pattern_trade geometry serialization / simulation
# ---------------------------------------------------------------------------


def test_serialize_pattern_geometry_preserves_sanitized_fields_and_is_json_safe():
    raw = _full_geometry_hit()

    geo = pt._serialize_pattern_geometry(raw, "fallback")

    assert geo == {
        "pattern_id": "bear_flag",
        "pattern_name": "Bear Flag",
        "direction": "bearish",
        "status": "confirmed",
        "quality": "high",
        "start_date": "2026-02-01",
        "end_date": "2026-02-20",
        "notes": "measured move",
        "confidence": 82.5,
        "start_price": 120.0,
        "end_price": 110.0,
        "breakout_level": 109.0,
        "target": 95.0,
        "stop": 115.0,
        "rr": 2.1,
        "trendlines": [
            [
                {"t": "2026-02-01", "price": 120.0},
                {"t": "2026-02-20", "price": 110.0},
            ],
            [
                {"t": "2026-02-02", "price": 118.0},
                {"t": "2026-02-18", "price": 112.0},
            ],
        ],
        "pivots": [
            {"t": "2026-02-05", "price": 115.0, "kind": "high"},
            {"t": "2026-02-08", "price": 105.0, "kind": "low"},
            {"t": "2026-02-09", "price": 107.0},
        ],
    }
    assert json.loads(json.dumps(geo, allow_nan=False)) == geo


def test_serialize_pattern_geometry_fallback_and_malformed_values():
    assert pt._serialize_pattern_geometry(None, "bear_flag") is None
    assert pt._serialize_pattern_geometry({}, "") is None

    geo = pt._serialize_pattern_geometry(
        {
            "pattern_id": "",
            "trendlines": "not-a-list",
            "pivots": {"not": "a-list"},
            "direction": "   ",
            "confidence": float("nan"),
            "breakout_level": float("inf"),
            "target": True,
            "stop": "not-a-number",
        },
        "bear_flag",
    )
    assert geo["pattern_id"] == "bear_flag"
    assert geo["pattern_name"] == "bear_flag"
    assert geo["trendlines"] == []
    assert geo["pivots"] == []
    assert "direction" not in geo
    assert "confidence" not in geo
    assert "breakout_level" not in geo
    assert "target" not in geo
    assert "stop" not in geo

    malformed = {
        "pattern_id": "bear_flag",
        "trendlines": [
            "not-a-line",
            [{"t": "a", "price": 1.0}],
            [
                {"t": "a", "price": 1.0},
                {"t": None, "price": 2.0},
                {"t": "bad-price", "price": "bad"},
                {"t": "nan", "price": float("nan")},
                {"t": "inf", "price": float("inf")},
                {"t": "bool", "price": True},
                {"t": "b", "price": 3.0},
            ],
        ],
        "pivots": [
            "not-a-point",
            {"t": "a", "price": "bad"},
            {"t": None, "price": 1.0},
            {"t": "nan", "price": float("nan")},
            {"t": "inf", "price": float("inf")},
            {"t": "b", "price": 2.0, "kind": "weird"},
        ],
    }
    cleaned = pt._serialize_pattern_geometry(malformed, "fallback")
    assert cleaned["trendlines"] == [
        [{"t": "a", "price": 1.0}, {"t": "b", "price": 3.0}]
    ]
    assert cleaned["pivots"] == [{"t": "b", "price": 2.0}]
    assert json.loads(json.dumps(cleaned, allow_nan=False)) == cleaned

    object_hit = SimpleNamespace(
        pattern_id="bull_flag",
        pattern_name="Bull Flag",
        trendlines=[[{"t": "2026-02-01", "price": 10}, {"t": "2026-02-02", "price": 12}]],
        pivots=[{"t": "2026-02-03", "price": 11, "kind": "low"}],
        confidence=77,
    )
    cleaned_obj = pt._serialize_pattern_geometry(object_hit, "fallback")
    assert cleaned_obj["pattern_id"] == "bull_flag"
    assert cleaned_obj["trendlines"] == [
        [{"t": "2026-02-01", "price": 10.0}, {"t": "2026-02-02", "price": 12.0}]
    ]
    assert cleaned_obj["pivots"] == [
        {"t": "2026-02-03", "price": 11.0, "kind": "low"}
    ]


def test_simulate_pattern_trades_carries_json_safe_geometry(monkeypatch):
    df = _daily_frame()
    hit = _full_geometry_hit()

    def fake_signal(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        return dict(hit) if len(norm_df) - 1 == 70 and pattern_id == "bear_flag" else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake_signal)
    trades = pt.simulate_pattern_trades(df, _pattern_params(), "TEST", days=None)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["pattern_id"] == "bear_flag"
    assert trade["pattern_geometry"] == [pt._serialize_pattern_geometry(hit, "bear_flag")]
    geo = trade["pattern_geometry"][0]
    assert geo["breakout_level"] == 109.0
    assert geo["target"] == 95.0
    assert geo["stop"] == 115.0
    assert geo["confidence"] == 82.5
    assert json.loads(json.dumps(trade, allow_nan=False)) == trade


def test_simulate_pattern_trades_copies_signal_geometry_containers(monkeypatch):
    """The trade record owns its geometry; it must not alias signal state.

    Both chart markers (entry/exit) are built from the same trade record, so a
    shared nested container would let one mutation leak into the other.
    """
    df = _daily_frame()
    hit = _full_geometry_hit()
    sentinel = {
        "pattern_id": "bear_flag",
        "pattern_name": "Bear Flag",
        "trendlines": [[{"t": "2026-02-01", "price": 120.0}]],
        "pivots": [],
    }

    def fake_signal(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        return dict(hit) if len(norm_df) - 1 == 70 and pattern_id == "bear_flag" else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake_signal)
    monkeypatch.setattr(pt, "_serialize_pattern_geometry", lambda h, pid: sentinel)

    trades = pt.simulate_pattern_trades(df, _pattern_params(), "TEST", days=None)

    assert len(trades) == 1
    geometry = trades[0]["pattern_geometry"]
    assert geometry == [sentinel]
    assert geometry[0] is not sentinel
    assert geometry[0]["trendlines"] is not sentinel["trendlines"]
    sentinel["trendlines"][0][0]["price"] = 999.0
    assert geometry[0]["trendlines"][0][0]["price"] == 120.0


def test_simulate_pattern_trades_legacy_hit_without_geometry_still_works(monkeypatch):
    df = _daily_frame()
    legacy_hit = {
        "pattern_id": "bear_flag",
        "pattern_name": "Bear Flag",
        "direction": "bearish",
        "status": "confirmed",
        "confidence": 70.0,
        "start_date": "2026-02-01",
        "end_date": "2026-03-12",
        "breakout_level": 180.0,
    }

    def fake_signal(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        return dict(legacy_hit) if len(norm_df) - 1 == 70 else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake_signal)
    trades = pt.simulate_pattern_trades(df, _pattern_params(), "TEST", days=None)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["pattern_id"] == "bear_flag"
    assert trade["pattern_geometry"] == [
        pt._serialize_pattern_geometry(legacy_hit, "bear_flag")
    ]
    assert trade["pattern_geometry"][0]["trendlines"] == []
    assert trade["pattern_geometry"][0]["pivots"] == []
    assert json.loads(json.dumps(trade, allow_nan=False)) == trade


def test_combo_any_stores_geometry_only_for_matched_pattern(monkeypatch):
    df = _daily_frame()
    hits = {
        "bear_flag": {70: _full_geometry_hit("bear_flag")},
        "head_shoulders": {
            72: _full_geometry_hit(
                "head_shoulders",
                pattern_name=None,
                trendlines=[
                    [{"t": "2026-02-03", "price": 130.0}, {"t": "2026-02-07", "price": 128.0}]
                ],
                pivots=[{"t": "2026-02-04", "price": 127.0, "kind": "low"}],
            )
        },
    }

    def fake_signal(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        hit = hits.get(pattern_id, {}).get(idx)
        return dict(hit) if hit is not None else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake_signal)
    params = _pattern_params(
        side="short",
        match_mode="any",
        pattern_rules=[
            {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
            {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
        ],
    )
    params.pop("pattern_id")

    trades = pt.simulate_pattern_trades(df, params, "TEST", days=None)

    assert len(trades) == 2
    assert trades[0]["matched_patterns"] == ["bear_flag"]
    assert [g["pattern_id"] for g in trades[0]["pattern_geometry"]] == ["bear_flag"]
    assert trades[0]["pattern_geometry"][0]["trendlines"] == [
        [
            {"t": "2026-02-01", "price": 120.0},
            {"t": "2026-02-20", "price": 110.0},
        ],
        [
            {"t": "2026-02-02", "price": 118.0},
            {"t": "2026-02-18", "price": 112.0},
        ],
    ]
    assert trades[1]["matched_patterns"] == ["head_shoulders"]
    assert [g["pattern_id"] for g in trades[1]["pattern_geometry"]] == ["head_shoulders"]
    assert trades[1]["pattern_geometry"][0]["pattern_name"] == "head_shoulders"
    assert trades[1]["pattern_geometry"][0]["pivots"] == [
        {"t": "2026-02-04", "price": 127.0, "kind": "low"}
    ]
    assert json.loads(json.dumps(trades, allow_nan=False)) == trades


def test_combo_all_stores_geometry_for_all_matched_patterns(monkeypatch):
    df = _daily_frame()
    hits = {
        "bear_flag": {72: _full_geometry_hit("bear_flag")},
        "head_shoulders": {
            72: _full_geometry_hit(
                "head_shoulders",
                pivots=[{"t": "2026-02-04", "price": 127.0, "kind": "low"}],
            )
        },
    }

    def fake_signal(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        hit = hits.get(pattern_id, {}).get(idx)
        return dict(hit) if hit is not None else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake_signal)
    params = _pattern_params(
        side="short",
        match_mode="all",
        pattern_rules=[
            {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
            {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
        ],
    )
    params.pop("pattern_id")

    trades = pt.simulate_pattern_trades(df, params, "TEST", days=None)

    assert len(trades) == 1
    trade = trades[0]
    assert trade["match_mode"] == "all"
    assert trade["matched_patterns"] == ["bear_flag", "head_shoulders"]
    assert [g["pattern_id"] for g in trade["pattern_geometry"]] == [
        "bear_flag",
        "head_shoulders",
    ]
    assert trade["pattern_geometry"][0]["trendlines"]
    assert trade["pattern_geometry"][1]["pivots"] == [
        {"t": "2026-02-04", "price": 127.0, "kind": "low"}
    ]
    assert json.loads(json.dumps(trade, allow_nan=False)) == trade


# ---------------------------------------------------------------------------
# chart_data pattern overlays + memo independence
# ---------------------------------------------------------------------------


def test_extract_pattern_overlays_one_based_ids_and_preserves_fields():
    full_hit = _full_geometry_hit(notes="measured move")
    legacy_trade = {
        "pattern_id": "bear_flag",
        "pattern_name": "Bear Flag",
        "signal_date": "2026-02-19",
        "match_mode": "any",
    }
    trades = [
        legacy_trade,
        {
            "pattern_id": "bear_flag",
            "pattern_name": "Bear Flag",
            "signal_date": "2026-02-20",
            "match_mode": "any",
            "pattern_geometry": [full_hit],
        },
        {
            "pattern_id": "bull_flag",
            "pattern_geometry": {
                "pattern_id": "bull_flag",
                "trendlines": [
                    [{"t": "2026-02-01", "price": 10.0}, {"t": "2026-02-02", "price": 12.0}]
                ],
                "pivots": [{"t": "2026-02-03", "price": 11.0, "kind": "low"}],
            },
        },
    ]

    overlays = extract_pattern_overlays(trades)

    assert [overlay["trade_id"] for overlay in overlays] == [2, 3]
    first = overlays[0]
    assert first["pattern_id"] == "bear_flag"
    assert first["pattern_name"] == "Bear Flag"
    assert first["signal_date"] == "2026-02-20"
    assert first["match_mode"] == "any"
    assert first["patterns"] == [pt._serialize_pattern_geometry(full_hit, "bear_flag")]

    second = overlays[1]
    assert second["pattern_id"] == "bull_flag"
    assert second["pattern_name"] is None
    assert second["signal_date"] is None
    assert second["match_mode"] is None
    assert second["patterns"] == [
        {
            "pattern_id": "bull_flag",
            "pattern_name": "bull_flag",
            "trendlines": [
                [{"t": "2026-02-01", "price": 10.0}, {"t": "2026-02-02", "price": 12.0}]
            ],
            "pivots": [{"t": "2026-02-03", "price": 11.0, "kind": "low"}],
        }
    ]


def test_extract_pattern_overlays_skips_legacy_trades_without_geometry():
    trades = [
        {"pattern_id": "bear_flag"},
        {"pattern_geometry": []},
        {"pattern_geometry": None},
        {"pattern_id": "bear_flag", "pattern_geometry": [{"pattern_id": "bear_flag"}]},
    ]

    overlays = extract_pattern_overlays(trades)

    assert len(overlays) == 1
    assert overlays[0]["trade_id"] == 4
    assert overlays[0]["patterns"][0]["pattern_id"] == "bear_flag"


def test_extract_pattern_overlays_handles_malformed_input():
    assert extract_pattern_overlays(None) == []
    assert extract_pattern_overlays("not-a-list") == []
    assert extract_pattern_overlays({"pattern_geometry": []}) == []

    trades = [
        "not-a-trade",
        {"pattern_geometry": "not-a-list"},
        {
            "pattern_id": "bear_flag",
            "pattern_name": "Bear Flag",
            "signal_date": "2026-02-20",
            "match_mode": "any",
            "pattern_geometry": [
                {"pattern_id": "   "},
                "not-a-pattern",
                {
                    "pattern_id": "bear_flag",
                    "pattern_name": "",
                    "direction": "",
                    "trendlines": [
                        "not-a-line",
                        [{"t": "only-one", "price": 1.0}],
                        [
                            {"t": "a", "price": 1.0},
                            {"t": None, "price": 2.0},
                            {"t": "bad-price", "price": "bad"},
                            {"t": "nan", "price": float("nan")},
                            {"t": "inf", "price": float("inf")},
                            {"t": "e", "price": 2.0},
                        ],
                    ],
                    "pivots": [
                        "not-a-point",
                        {"t": "a"},
                        {"t": "bad-price", "price": "bad"},
                        {"t": "nan", "price": float("nan")},
                        {"t": "z", "price": 3.0, "kind": "high"},
                        {"t": "w", "price": 4.0, "kind": "other"},
                    ],
                    "confidence": float("nan"),
                    "target": float("inf"),
                    "rr": "bad",
                    "stop": 5.0,
                },
            ],
        },
    ]

    overlays = extract_pattern_overlays(trades)

    assert len(overlays) == 1
    assert overlays[0]["trade_id"] == 3
    pattern = overlays[0]["patterns"][0]
    assert pattern["pattern_id"] == "bear_flag"
    assert pattern["pattern_name"] == "bear_flag"
    assert pattern["trendlines"] == [
        [{"t": "a", "price": 1.0}, {"t": "e", "price": 2.0}]
    ]
    assert pattern["pivots"] == [
        {"t": "z", "price": 3.0, "kind": "high"},
        {"t": "w", "price": 4.0},
    ]
    assert "confidence" not in pattern
    assert "target" not in pattern
    assert "rr" not in pattern
    assert "direction" not in pattern
    assert pattern["stop"] == 5.0


def test_build_chart_data_includes_overlays_and_memo_copy_is_independent(monkeypatch):
    candles_df = _chart_candles_df()
    hit = _full_geometry_hit(notes="measured move")
    trades = [
        {
            **_BASE_TRADE,
            "pattern_id": "bear_flag",
            "pattern_name": "Bear Flag",
            "signal_date": "2026-02-20",
            "match_mode": "any",
            "pattern_geometry": [hit],
        }
    ]
    original = chart_data.extract_pattern_overlays
    calls = []

    def spy_extract(value):
        calls.append(value)
        return original(value)

    monkeypatch.setattr(chart_data, "extract_pattern_overlays", spy_extract)

    first = build_chart_data_for_symbol("OVERLAY_TEST", candles_df, trades)
    assert len(calls) == 1
    assert first["pattern_overlays"][0]["trade_id"] == 1
    assert first["pattern_overlays"][0]["patterns"] == [
        pt._serialize_pattern_geometry(hit, "bear_flag")
    ]

    expected = copy.deepcopy(first["pattern_overlays"])
    first["pattern_overlays"][0]["patterns"][0]["trendlines"][0][0]["price"] = 9999.0
    first["pattern_overlays"][0]["patterns"][0]["pivots"].append(
        {"t": "poison", "price": 1.0}
    )
    first["pattern_overlays"].append({"trade_id": 999})

    second = build_chart_data_for_symbol("OVERLAY_TEST", candles_df, trades)
    assert len(calls) == 1  # memo hit
    assert second["pattern_overlays"] == expected

    second["pattern_overlays"][0]["patterns"][0]["trendlines"].clear()
    third = build_chart_data_for_symbol("OVERLAY_TEST", candles_df, trades)
    assert len(calls) == 1
    assert third["pattern_overlays"] == expected


def test_build_chart_data_legacy_trades_have_empty_overlays():
    result = build_chart_data_for_symbol(
        "LEGACY_TEST", _chart_candles_df(), [dict(_BASE_TRADE)]
    )
    assert result["pattern_overlays"] == []


# ---------------------------------------------------------------------------
# api/backtest_routes timeframe helpers and chart route
# ---------------------------------------------------------------------------


def test_backtest_tf_minutes_to_id_mapping():
    assert _BACKTEST_TF_MINUTES_TO_ID[1440] == "1D"
    assert _BACKTEST_TF_MINUTES_TO_ID[10080] == "1W"
    assert _BACKTEST_TF_MINUTES_TO_ID[43200] == "1M"
    assert set(_BACKTEST_TF_MINUTES_TO_ID.values()) == {
        "1m",
        "5m",
        "15m",
        "30m",
        "1h",
        "4h",
        "1D",
        "1W",
        "1M",
    }


@pytest.mark.parametrize(
    ("tf", "detail"),
    [
        ("banana", "Invalid timeframe"),
        ("", "Invalid timeframe"),
        ("999", "Unsupported timeframe"),
        ("-5", "Unsupported timeframe"),
    ],
)
def test_chart_route_invalid_or_unsupported_tf_is_422(tf, detail):
    _seed_chart_cache()

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": tf})

    assert resp.status_code == 422, resp.text
    assert detail in resp.json()["detail"]


@pytest.mark.parametrize("failure_mode", ["init", "fetch"])
def test_chart_route_upstox_failure_uses_provider_fallback(monkeypatch, failure_mode):
    _install_failing_upstox(monkeypatch, mode=failure_mode)
    fallback = _chart_candles_df(periods=3)
    seen = {}

    def fake_fallback(symbol, tf_id, tf_minutes=None):
        seen.update(symbol=symbol, tf_id=tf_id, tf_minutes=tf_minutes)
        return fallback

    monkeypatch.setattr(routes, "_fallback_tf_candles", fake_fallback)
    _seed_chart_cache()

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "15"})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total_candles"] == 3
    assert body["timeframe"] == 15
    assert seen == {"symbol": "SYNTH", "tf_id": "15m", "tf_minutes": 15}


@pytest.mark.parametrize("fallback_kind", ["none", "empty"])
def test_chart_route_503_when_no_fallback_frame_exists(monkeypatch, fallback_kind):
    _install_failing_upstox(monkeypatch, mode="init")
    empty = pd.DataFrame(columns=["open", "high", "low", "close", "volume"])

    def fake_fallback(*args, **kwargs):
        return None if fallback_kind == "none" else empty

    monkeypatch.setattr(routes, "_fallback_tf_candles", fake_fallback)
    _seed_chart_cache()

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "15"})

    assert resp.status_code == 503, resp.text
    assert "15m" in resp.json()["detail"]


def test_chart_route_tf_1440_uses_native_candles_without_provider(monkeypatch):
    class _ForbiddenUpstoxAPI:
        def __init__(self, **kwargs):
            raise AssertionError("tf=1440 must not touch Upstox")

    stub = ModuleType("upstox_trader.config_and_utils.upstox_api")
    stub.UpstoxAPI = _ForbiddenUpstoxAPI
    monkeypatch.setitem(sys.modules, "upstox_trader.config_and_utils.upstox_api", stub)

    def forbidden_fallback(*args, **kwargs):
        raise AssertionError("tf=1440 must not use timeframe fallback")

    monkeypatch.setattr(routes, "_fallback_tf_candles", forbidden_fallback)
    _seed_chart_cache()

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "1440"})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    # Native 5m bars are aggregated to one daily bar, never relabelled as 1D.
    assert body["total_candles"] == 1
    assert body["timeframe"] == 1440
    assert body["candles"][0]["open"] == 100.0
    assert body["date_range"] == {"start": "2024-01-15", "end": "2024-01-15"}


def test_chart_route_tf_1440_aggregates_each_session(monkeypatch):
    def forbidden_fallback(*args, **kwargs):
        raise AssertionError("tf=1440 must not use timeframe fallback")

    monkeypatch.setattr(routes, "_fallback_tf_candles", forbidden_fallback)
    index = pd.to_datetime([
        "2024-01-15 09:15:00", "2024-01-15 09:20:00",
        "2024-01-16 09:15:00", "2024-01-16 09:20:00",
    ])
    candles = pd.DataFrame(
        {
            "open": [100.0, 101.0, 200.0, 201.0],
            "high": [101.0, 102.0, 201.0, 202.0],
            "low": [99.0, 100.0, 199.0, 200.0],
            "close": [100.5, 101.5, 200.5, 201.5],
            "volume": [10, 20, 30, 40],
        },
        index=index,
    )
    _seed_chart_cache(candles={"SYNTH": candles})

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": "1440"})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total_candles"] == 2
    assert body["timeframe"] == 1440
    assert [c["date"] for c in body["candles"]] == ["2024-01-15", "2024-01-16"]
    assert [c["open"] for c in body["candles"]] == [100.0, 200.0]
    assert [c["high"] for c in body["candles"]] == [102.0, 202.0]
    assert [c["volume"] for c in body["candles"]] == [30, 70]


def _daily_provider_frame() -> pd.DataFrame:
    index = pd.date_range("2023-12-18", "2024-02-09", freq="D", tz="UTC")
    values = [100.0 + i for i in range(len(index))]
    return pd.DataFrame(
        {
            "open": values,
            "high": [v + 1.0 for v in values],
            "low": [v - 1.0 for v in values],
            "close": [v + 0.5 for v in values],
            "volume": [1000.0] * len(index),
        },
        index=index,
    )


@pytest.mark.parametrize(
    ("tf", "tf_id", "expected_count"),
    [("10080", "1W", 8), ("43200", "1M", 2)],
)
def test_chart_route_1w_1m_resamples_daily_without_network(
    monkeypatch, tmp_path, tf, tf_id, expected_count
):
    from chart_patterns import candles as chart_candles

    _install_failing_upstox(monkeypatch, mode="init")
    monkeypatch.setattr(chart_candles, "CACHE_DIR", tmp_path / "candles")
    daily = _daily_provider_frame()
    calls = []

    def fake_fetch(symbol, requested_tf, *args, **kwargs):
        calls.append((symbol, requested_tf))
        return daily if requested_tf == "1D" else None

    monkeypatch.setattr(chart_candles, "fetch_for_timeframe", fake_fetch)
    _seed_chart_cache()

    resp = _client().get("/api/backtest/chart/SYNTH", params={"tf": tf})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["total_candles"] == expected_count
    assert body["timeframe"] == int(tf)
    assert calls == [("SYNTH", tf_id), ("SYNTH", "1D")]


def test_resample_daily_cached_resamples_weekly_and_monthly(monkeypatch, tmp_path):
    from chart_patterns import candles as chart_candles

    monkeypatch.setattr(chart_candles, "CACHE_DIR", tmp_path / "candles")
    daily = _daily_provider_frame()
    monkeypatch.setattr(
        chart_candles,
        "fetch_for_timeframe",
        lambda symbol, tf_id, *a, **k: daily if tf_id == "1D" else None,
    )

    weekly = _resample_daily_cached("SYNTH", "1W")
    monthly = _resample_daily_cached("SYNTH", "1M")

    assert weekly is not None and len(weekly) == 8
    assert monthly is not None and len(monthly) == 2


def test_read_cached_tf_candles_returns_newest_matching_frame(monkeypatch, tmp_path):
    from chart_patterns import candles as chart_candles

    monkeypatch.setattr(chart_candles, "CACHE_DIR", tmp_path / "candles")
    cache_dir = tmp_path / "candles" / "15m"
    cache_dir.mkdir(parents=True)
    older = _chart_candles_df(periods=2)
    newer = _chart_candles_df(periods=4)
    older_path = cache_dir / "SYNTH.v3.pkl"
    newer_path = cache_dir / "SYNTH.lb500.v3.pkl"
    for path, frame, mtime in (
        (older_path, older, 1000),
        (newer_path, newer, 2000),
    ):
        with open(path, "wb") as handle:
            pickle.dump(frame, handle)
        import os

        os.utime(path, (mtime, mtime))

    loaded = _read_cached_tf_candles("SYNTH", "15m")

    assert loaded is not None and len(loaded) == 4
    assert list(loaded["close"]) == list(newer["close"])
    assert _read_cached_tf_candles("MISSING", "15m") is None


def test_fallback_tf_candles_returns_cached_stale_frame_when_provider_none(
    monkeypatch, tmp_path
):
    from chart_patterns import candles as chart_candles

    monkeypatch.setattr(chart_candles, "CACHE_DIR", tmp_path / "candles")
    cache_dir = tmp_path / "candles" / "15m"
    cache_dir.mkdir(parents=True)
    stale = _chart_candles_df(periods=4)
    with open(cache_dir / "SYNTH.v3.pkl", "wb") as handle:
        pickle.dump(stale, handle)
    monkeypatch.setattr(chart_candles, "fetch_for_timeframe", lambda *a, **k: None)

    result = _fallback_tf_candles("SYNTH", "15m", 15)

    assert result is not None and not result.empty
    assert len(result) == 4
    assert list(result["close"]) == list(stale["close"])


def test_chart_route_response_keeps_pattern_overlays():
    hit = _full_geometry_hit()
    trade_with_geometry = {
        **_BASE_TRADE,
        "pattern_id": "bear_flag",
        "pattern_name": "Bear Flag",
        "signal_date": "2026-02-20",
        "match_mode": "any",
        "pattern_geometry": [hit],
    }
    _seed_chart_cache(trades=[dict(_BASE_TRADE), trade_with_geometry])

    resp = _client().get("/api/backtest/chart/SYNTH")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(body["pattern_overlays"]) == 1
    overlay = body["pattern_overlays"][0]
    assert overlay["trade_id"] == 2
    assert overlay["pattern_id"] == "bear_flag"
    assert overlay["pattern_name"] == "Bear Flag"
    assert overlay["signal_date"] == "2026-02-20"
    assert overlay["match_mode"] == "any"
    pattern = overlay["patterns"][0]
    assert pattern["pattern_id"] == "bear_flag"
    assert pattern["breakout_level"] == 109.0
    assert pattern["target"] == 95.0
    assert pattern["stop"] == 115.0
    assert pattern["confidence"] == 82.5
    assert pattern["trendlines"] == [
        [
            {"t": "2026-02-01", "price": 120.0},
            {"t": "2026-02-20", "price": 110.0},
        ],
        [
            {"t": "2026-02-02", "price": 118.0},
            {"t": "2026-02-18", "price": 112.0},
        ],
    ]
    assert pattern["pivots"] == [
        {"t": "2026-02-05", "price": 115.0, "kind": "high"},
        {"t": "2026-02-08", "price": 105.0, "kind": "low"},
        {"t": "2026-02-09", "price": 107.0},
    ]
