"""In-memory contract tests for GET /api/chart/depth/{symbol}.

No network and no production DB writes: instrument resolution, Upstox quotes and
the rate limiter are stubbed while the real FastAPI app, normalizer and router
run end to end.
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
import requests

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.abnormal_radar import quotes as q  # noqa: E402
from api.upstox_token import get_upstox_token as real_get_upstox_token  # noqa: E402
from market_data import market_data  # noqa: E402
from trading import utils as trading_utils  # noqa: E402

pytestmark = pytest.mark.unit

CUPID_KEY = "NSE_EQ|INE509F01029"
RELIANCE_KEY = "NSE_EQ|INE002A01018"
DEPTH_PATH = "/api/chart/depth/{symbol}"

RESPONSE_KEYS = {
    "symbol", "instrument_key", "source", "as_of", "latency_seconds",
    "delayed", "delay_label", "market_state", "depth_levels", "bids", "asks",
    "ltp", "prev_close", "total_buy_quantity", "total_sell_quantity",
    "circuit_status", "cached", "cache_age_seconds",
}

# Real lower-circuit CUPID shape: no bids, 39.6 lakh ask queue / 3771 orders.
CUPID_LOWER_RAW = {
    "ohlc": {"open": 379.8, "high": 381.85, "low": 273.0, "close": 273.0, "volume": 29452354},
    "depth": {
        "buy": [{"quantity": 0, "price": 0.0, "orders": 0} for _ in range(5)],
        "sell": [
            {"quantity": 3960000, "price": 273.0, "orders": 3771},
            {"quantity": 16241, "price": 273.05, "orders": 32},
            {"quantity": 8400, "price": 273.1, "orders": 21},
            {"quantity": 3100, "price": 273.15, "orders": 9},
            {"quantity": 1200, "price": 273.2, "orders": 4},
        ],
    },
    "timestamp": "2026-12-30T13:38:27.593+05:30",
    "instrument_token": CUPID_KEY,
    "symbol": "CUPID",
    "last_price": 273.0,
    "volume": 29454312,
    "prev_close_price": 379.3,
    "total_buy_quantity": 0.0,
    "total_sell_quantity": 3986941.0,
    "lower_circuit_limit": 273.0,
    "upper_circuit_limit": 349.04998779296875,
}

# Live 31 Dec 2026 capture: float32-rounded lower limit vs tick-size LTP.
CUPID_FLOAT32_LOWER_RAW = {
    **CUPID_LOWER_RAW,
    "depth": {
        "buy": [{"quantity": 0, "price": 0.0, "orders": 0} for _ in range(5)],
        "sell": [
            {"quantity": 4419030, "price": 215.95, "orders": 7537},
            {"quantity": 16241, "price": 216.0, "orders": 32},
            {"quantity": 8400, "price": 216.05, "orders": 21},
            {"quantity": 3100, "price": 216.1, "orders": 9},
            {"quantity": 1200, "price": 216.15, "orders": 4},
        ],
    },
    "timestamp": "2026-12-31T13:25:00.000+05:30",
    "last_price": 215.95,
    "prev_close_price": 245.05,
    "total_buy_quantity": 0.0,
    "total_sell_quantity": 4442971.0,
    "lower_circuit_limit": 215.9499969482422,
    "upper_circuit_limit": 274.54998779296875,
}

RELIANCE_RAW = {
    "ohlc": {"open": 1210.0, "high": 1218.5, "low": 1204.0, "close": 1216.0, "volume": 5123000},
    "depth": {
        "buy": [
            {"quantity": 676, "price": 1215.7, "orders": 3},
            {"quantity": 1420, "price": 1215.6, "orders": 7},
            {"quantity": 2250, "price": 1215.5, "orders": 11},
            {"quantity": 3100, "price": 1215.4, "orders": 14},
            {"quantity": 4900, "price": 1215.3, "orders": 19},
        ],
        "sell": [
            {"quantity": 41, "price": 1216.0, "orders": 2},
            {"quantity": 880, "price": 1216.1, "orders": 5},
            {"quantity": 1740, "price": 1216.2, "orders": 9},
            {"quantity": 2600, "price": 1216.3, "orders": 12},
            {"quantity": 3800, "price": 1216.4, "orders": 16},
        ],
    },
    "timestamp": "2026-12-31T12:39:58.486+05:30",
    "instrument_token": RELIANCE_KEY,
    "symbol": "RELIANCE",
    "last_price": 1216.0,
    "prev_close_price": 1205.0,
    "total_buy_quantity": 544165.0,
    "total_sell_quantity": 623798.0,
    "lower_circuit_limit": 1085.0,
    "upper_circuit_limit": 1325.0,
}


def _response(payload: dict | None = None, status_code: int = 200) -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.json.return_value = payload
    return resp


def _success(raw: dict) -> dict:
    return {"status": "success", "data": {"NSE_EQ:" + raw["symbol"]: raw}}


@pytest.fixture(autouse=True)
def _isolated_depth_state(monkeypatch):
    q.clear_quote_cache()
    original_limiter = q._rate_limiter
    q._rate_limiter = None
    q._consumer_rate_limiters.clear()
    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    monkeypatch.setattr(q, "get_upstox_token", lambda: "test-token")
    yield
    q.clear_quote_cache()
    q._rate_limiter = original_limiter
    q._consumer_rate_limiters.clear()


@pytest.fixture
def stub_instruments(monkeypatch):
    keys = {"CUPID": CUPID_KEY, "RELIANCE": RELIANCE_KEY}
    monkeypatch.setattr(market_data, "_ohlc_instrument_keys", lambda syms: {
        s: keys[s] for s in syms if s in keys
    })
    return keys


def test_cupid_lower_circuit_one_sided_book(auth_client, stub_instruments):
    with patch.object(q.requests, "get", return_value=_response(_success(CUPID_LOWER_RAW))):
        resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == RESPONSE_KEYS
    assert body["symbol"] == "CUPID"
    assert body["instrument_key"] == CUPID_KEY
    assert body["source"] == "upstox_v3_quotes"
    assert body["as_of"] == "2026-12-30T13:38:27.593+05:30"
    assert body["latency_seconds"] is None
    assert body["delayed"] is False
    assert body["delay_label"] == "live"
    assert body["market_state"] == "open"
    assert body["depth_levels"] == 5
    assert len(body["bids"]) == 5
    assert len(body["asks"]) == 5
    assert all(b == {"price": 0.0, "quantity": 0, "orders": 0} for b in body["bids"])
    assert body["asks"][0] == {"price": 273.0, "quantity": 3960000, "orders": 3771}
    assert body["ltp"] == 273.0
    assert body["prev_close"] == 379.3
    assert body["total_buy_quantity"] == 0.0
    assert body["total_sell_quantity"] == 3986941.0
    assert body["circuit_status"] == "lower"
    assert body["cached"] is False
    assert body["cache_age_seconds"] == 0.0
    assert "signal" not in body and "shorts" not in body


def test_float32_rounded_lower_limit_still_reports_lower_circuit(auth_client, stub_instruments):
    raw = CUPID_FLOAT32_LOWER_RAW
    with patch.object(q.requests, "get", return_value=_response(_success(raw))):
        locked = auth_client.get(DEPTH_PATH.format(symbol="CUPID")).json()
        assert locked["ltp"] == 215.95
        assert locked["asks"][0] == {"price": 215.95, "quantity": 4419030, "orders": 7537}
        assert all(b["quantity"] == 0 for b in locked["bids"])
        assert locked["circuit_status"] == "lower"

    q.clear_quote_cache()
    with patch.object(
        q.requests, "get",
        return_value=_response(_success({**raw, "last_price": 216.5})),
    ):
        not_locked = auth_client.get(DEPTH_PATH.format(symbol="CUPID")).json()
    assert not_locked["circuit_status"] == "none"


def test_reliance_normal_two_sided_book_and_cache_hit(auth_client, stub_instruments):
    with patch.object(q.requests, "get", return_value=_response(_success(RELIANCE_RAW))) as get:
        first = auth_client.get(DEPTH_PATH.format(symbol="reliance"))
        second = auth_client.get(DEPTH_PATH.format(symbol="RELIANCE"))

    assert get.call_count == 1
    assert first.status_code == second.status_code == 200
    body = first.json()
    assert body["symbol"] == "RELIANCE"
    assert body["instrument_key"] == RELIANCE_KEY
    assert body["bids"][0] == {"price": 1215.7, "quantity": 676, "orders": 3}
    assert body["asks"][0] == {"price": 1216.0, "quantity": 41, "orders": 2}
    assert body["ltp"] == 1216.0
    assert body["prev_close"] == 1205.0
    assert body["total_buy_quantity"] == 544165.0
    assert body["total_sell_quantity"] == 623798.0
    assert body["circuit_status"] == "none"
    assert body["cached"] is False
    assert body["cache_age_seconds"] == 0.0
    assert second.json()["cached"] is True
    assert second.json()["cache_age_seconds"] >= 0.0


def test_unauthenticated_request_returns_401(client, stub_instruments):
    assert client.get(DEPTH_PATH.format(symbol="CUPID")).status_code == 401


@pytest.mark.parametrize("symbol", [
    "NSE_EQ%7CINE509F01029", "BSE%3A500325", "NSE_FO%7CRELIANCE",
    "NSE_INDEX", "%20%20%20", "BAD_SYMBOL",
])
def test_invalid_symbols_return_400(auth_client, stub_instruments, symbol):
    resp = auth_client.get(DEPTH_PATH.format(symbol=symbol))
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "invalid_symbol"


def test_unresolved_instrument_key_returns_404(auth_client, monkeypatch):
    monkeypatch.setattr(market_data, "_ohlc_instrument_keys", lambda syms: {})
    resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))
    assert resp.status_code == 404
    assert resp.json()["detail"]["code"] == "instrument_key_unresolved"


@pytest.mark.parametrize("failure,code", [
    (_response({"status": "error", "message": "rate limit"}, status_code=429), "upstox_rate_limited"),
    (_response({"status": "error"}, status_code=503), "upstream_unavailable"),
    (_response(_success(RELIANCE_RAW), status_code=500), "upstream_unavailable"),
    (requests.Timeout("upstream timed out"), "upstream_unavailable"),
])
def test_provider_failures_return_typed_503(auth_client, stub_instruments, failure, code):
    effect = failure if isinstance(failure, Exception) else None
    with patch.object(q.requests, "get", return_value=None if effect else failure, side_effect=effect):
        resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == code


def test_missing_upstox_credential_returns_503(auth_client, stub_instruments, monkeypatch):
    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    monkeypatch.setattr(q, "get_upstox_token", real_get_upstox_token)
    resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "upstox_credential_missing"


def test_rate_limiter_denial_returns_503_not_empty_book(auth_client, stub_instruments):
    limiter = Mock()
    limiter.acquire.return_value = False
    with patch("upstox_trader.rate_limiter.UpstoxRateLimiter", return_value=limiter), \
         patch.object(q.requests, "get") as get:
        resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "upstox_rate_limited"
    get.assert_not_called()


def test_genuinely_empty_upstream_data_returns_503_depth_unavailable(auth_client, stub_instruments):
    with patch.object(q.requests, "get", return_value=_response({"status": "success", "data": {}})):
        resp = auth_client.get(DEPTH_PATH.format(symbol="CUPID"))
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "depth_unavailable"


def test_closed_market_delayed_label_and_honest_null_latency(
    auth_client, stub_instruments, monkeypatch
):
    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    with patch.object(q.requests, "get", return_value=_response(_success(RELIANCE_RAW))):
        resp = auth_client.get(DEPTH_PATH.format(symbol="RELIANCE"))
    assert resp.status_code == 200
    body = resp.json()
    assert body["latency_seconds"] is None
    assert body["delayed"] is True
    assert body["delay_label"] == "closed"
    assert body["market_state"] == "closed"
    assert body["as_of"] == RELIANCE_RAW["timestamp"]


def test_api_consumer_limiter_and_distinct_cache_slice(auth_client, stub_instruments):
    limiter = Mock()
    limiter.acquire.return_value = True
    with patch("upstox_trader.rate_limiter.UpstoxRateLimiter", return_value=limiter) as cls, \
         patch.object(q.requests, "get", return_value=_response(_success(RELIANCE_RAW))) as get:
        resp = auth_client.get(DEPTH_PATH.format(symbol="RELIANCE"))
        assert resp.status_code == 200
        cls.assert_called_once_with(consumer="api")
        limiter.acquire.assert_called_once()

        # The abnormal consumer has its own cache entry and limiter.
        q.fetch_quote_snapshots([RELIANCE_KEY], consumer="abnormal", token="test-token")
    assert get.call_count == 2
    assert "api" in q._cache_key(sorted([RELIANCE_KEY]), True, "api")
    assert "abnormal" in q._cache_key(sorted([RELIANCE_KEY]), True, "abnormal")
