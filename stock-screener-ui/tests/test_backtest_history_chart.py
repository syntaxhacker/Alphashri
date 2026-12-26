"""History chart/payload persistence contract.

A saved backtest must restore the same candles, marker trades, EMA visuals and
trade rows after the API process restarts (empty in-memory backtest_cache).
These tests prove the failure first: saving discards candles/built chart_data,
history endpoints return raw DB rows, and /chart/{symbol} 404s once the cache is
empty.
"""

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

SYMBOL = "HDFCBANK"
USER_ID = 1


def _sample_result(symbol=SYMBOL):
    base = datetime(2026, 11, 10, 9, 15, tzinfo=timezone.utc)
    times = [(base + timedelta(minutes=5 * i)).isoformat() for i in range(30)]
    candles = {
        symbol: {
            "index": times,
            "open": [100.0 + i * 0.1 for i in range(30)],
            "high": [101.0 + i * 0.1 for i in range(30)],
            "low": [99.0 + i * 0.1 for i in range(30)],
            "close": [100.5 + i * 0.1 for i in range(30)],
            "volume": [1000] * 30,
        }
    }
    raw_trades = [
        {
            "symbol": symbol,
            "side": "LONG",
            "entry_time": times[5],
            "exit_time": times[10],
            "entry_price": 100.5,
            "exit_price": 101.5,
            "quantity": 10,
            "gross_pnl": 10.5,
            "gross_pnl_pct": 1.05,
            "trading_costs": 0.5,
            "hold_duration_minutes": 25,
            "net_pnl": 10.0,
            "net_pnl_pct": 1.0,
            "exit_reason": "TARGET",
        }
    ]
    return {
        "strategy": "orb",
        "variation_id": None,
        "config": {
            "symbols": [symbol],
            "days": 5,
            "params": {"or_minutes": 45, "include_costs": True},
        },
        "candles": candles,
        # Raw producer payload: flat trades + EMA indicator visuals.
        "chart_data": {
            symbol: {
                "trades": raw_trades,
                "visuals": {
                    "ema_series": [
                        {"name": "EMA9", "data": [100.0] * 30},
                        {"name": "EMA21", "data": [99.5] * 30},
                    ]
                },
            }
        },
        "results": [
            {
                "symbol": symbol,
                "trades": 1,
                "success": True,
                "result": None,
                "trade_list": raw_trades,
                "wins": 1,
                "losses": 0,
                "win_rate": 100.0,
                "net_pnl": 10.0,
            }
        ],
        "totals": {
            "trades": 1,
            "wins": 1,
            "losses": 0,
            "net_pnl": 10.0,
            "net_pnl_pct": 1.0,
            "win_rate": 100.0,
        },
        "stats": {"trades": 1, "win_rate": 100.0, "net_pnl_pct": 1.0},
        "buy_hold": {"net_pnl_pct": 2.5, "net_pnl": 25.0},
        "run_time": "0.12",
        "skipped_stocks": [],
    }


@pytest.fixture
def history_env(db, auth_client, monkeypatch):
    """Route all helper-owned DB sessions to the in-memory test DB, disable Redis."""
    from db import database as db_module
    from tests.helpers.shared_session import SharedSession
    import api.backtest_routes as routes
    from backtest.api import BacktestRequestHandler

    monkeypatch.setattr(db_module, "SessionLocal", lambda *a, **kw: SharedSession(db))
    monkeypatch.setattr("cache.redis_client.cache_get", lambda *a, **kw: None)
    monkeypatch.setattr("cache.redis_client.cache_set", lambda *a, **kw: True)
    monkeypatch.setattr("cache.redis_client.cache_delete", lambda *a, **kw: True)
    monkeypatch.setattr("cache.redis_client.cache_delete_pattern", lambda *a, **kw: 0)
    monkeypatch.setattr("cache.redis_client.is_cache_available", lambda *a, **kw: False)

    handler = BacktestRequestHandler()
    monkeypatch.setattr(routes, "_backtest_handler", handler)
    routes._chart_tf_cache.clear()
    routes._formatted_chart_cache.clear()
    return auth_client


def test_history_detail_restores_candles_markers_ema_and_trade_rows(history_env):
    from backtest.api import save_backtest_result, get_backtest_history_details

    result = _sample_result()
    uuid = save_backtest_result(USER_ID, result)
    assert uuid, "save_backtest_result must return the saved uuid"

    details = get_backtest_history_details(uuid, USER_ID)
    assert details is not None
    assert details["saved_uuid"] == uuid
    assert details["candles"][SYMBOL]["close"], "candles must be persisted"
    assert details["config"] == result["config"]
    assert details["stats"] == result["stats"]
    assert details["buy_hold"] == result["buy_hold"]
    assert details["results"][0]["trade_list"], "trade_list must survive"
    chart = details["chart_data"][SYMBOL]
    assert chart["candles"], "built chart candles must be persisted"
    assert chart["trades"] and chart["trades"][0]["type"] == "entry"
    assert chart["visuals"]["ema_series"], "EMA indicators must be persisted"


def test_history_http_responses_match_frontend_dto(history_env):
    from backtest.api import save_backtest_result

    uuid = save_backtest_result(USER_ID, _sample_result())
    assert uuid

    listed = history_env.get("/api/backtest/history")
    assert listed.status_code == 200
    rows = listed.json()["history"]
    assert len(rows) == 1
    row = rows[0]
    assert row["saved_uuid"] == uuid
    assert row["saved_at"].endswith("+05:30"), "saved_at must be IST"
    assert row["strategy"] == "orb"
    assert row["days"] == 5
    assert row["params"] == {"or_minutes": 45, "include_costs": True}
    assert row["net_pnl"] == 10.0
    assert row["win_rate"] == 100.0

    detail = history_env.get(f"/api/backtest/history/{uuid}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["saved_uuid"] == uuid
    assert body["saved_at"].endswith("+05:30")
    assert body["results"][0]["trade_list"], "results[0].trade_list promoted"
    assert body["buy_hold"]["net_pnl_pct"] == 2.5
    assert body["totals"]["buy_hold"]["net_pnl_pct"] == 2.5
    assert body["stats"]["win_rate"] == 100.0
    assert body["candles"][SYMBOL]["close"], "candles present on details"
    chart = body["chart_data"][SYMBOL]
    assert chart["candles"], "built chart_data candles present"
    assert chart["trades"], "built chart_data marker trades present"
    assert chart["visuals"]["ema_series"], "built chart_data EMA series present"


def test_chart_endpoint_falls_back_to_latest_saved_history(history_env):
    from backtest.api import save_backtest_result

    uuid = save_backtest_result(USER_ID, _sample_result())
    assert uuid
    # Simulate an API restart: no in-memory cache for this user/symbol.
    import api.backtest_routes as routes

    assert SYMBOL not in routes._backtest_handler.backtest_cache.get(USER_ID, {}).get("candles", {})

    resp = history_env.get(f"/api/backtest/chart/{SYMBOL}")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["candles"], "candles restored from saved history"
    assert body["trades"], "trade markers restored from saved history"
    assert body["visuals"]["ema_series"], "EMA visuals restored from saved history"
