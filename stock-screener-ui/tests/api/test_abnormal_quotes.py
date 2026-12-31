"""In-memory contract tests for the Upstox V3 abnormal-radar quote path.

No network: ``requests.get`` is mocked with the verified 30 Dec 2026 CUPID
payload and F&O-shaped fixtures. Guards depth, circuit status, aggregate queue
quantities, batching, fail-loud errors and the short-TTL single-flight cache.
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
from trading import utils as trading_utils  # noqa: E402

pytestmark = pytest.mark.unit

CUPID_KEY = "NSE_EQ|INE509F01029"

CUPID_RAW = {
    "ohlc": {
        "open": 379.8, "high": 381.85, "low": 273.0, "close": 273.0,
        "volume": 29452354, "ts": 1798569000000,
    },
    "depth": {
        "buy": [{"quantity": 0, "price": 0.0, "orders": 0} for _ in range(5)],
        "sell": [
            {"quantity": 8614732, "price": 273.0, "orders": 9052},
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
    "average_price": 336.93,
    "net_change": -106.3,
    "total_buy_quantity": 0.0,
    "total_sell_quantity": 12754773.0,
    "lower_circuit_limit": 273.0,
    "upper_circuit_limit": 349.04998779296875,
    "prev_close_price": 379.3,
    "year_high": 475.0,
    "year_low": 67.42,
    "oi": 0.0,
    "previous_oi": 0.0,
    "cas_eligible": True,
    "indicative_imbalance_quantity_total": 0,
}

CONTRACT_KEYS = {
    "instrument_key", "symbol", "ltp", "prev_close", "open", "high", "low",
    "close", "volume", "vwap", "net_change", "change_pct",
    "lower_circuit_limit", "upper_circuit_limit", "circuit_status",
    "total_buy_quantity", "total_sell_quantity", "buy_levels", "sell_levels",
    "best_bid_qty", "best_ask_qty", "oi", "previous_oi", "year_high",
    "year_low", "cas_eligible", "indicative_imbalance_quantity_total",
    "as_of", "source", "latency_seconds", "delayed",
}


def _response(payload: dict | None = None, status_code: int = 200) -> Mock:
    resp = Mock()
    resp.status_code = status_code
    resp.json.return_value = payload
    return resp


def _success(data: dict) -> dict:
    return {"status": "success", "data": data}


@pytest.fixture(autouse=True)
def _isolated_quote_state(monkeypatch):
    q.clear_quote_cache()
    original_limiter = q._rate_limiter
    q._rate_limiter = None
    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    yield
    q.clear_quote_cache()
    q._rate_limiter = original_limiter


def test_cupid_real_payload_normalization():
    row = q.normalize_quote_entry(CUPID_KEY, CUPID_RAW)

    assert set(row) == CONTRACT_KEYS
    assert row["instrument_key"] == CUPID_KEY
    assert row["symbol"] == "CUPID"
    assert row["ltp"] == 273.0
    assert row["prev_close"] == 379.3
    assert (row["open"], row["high"], row["low"], row["close"]) == (
        379.8, 381.85, 273.0, 273.0
    )
    assert row["volume"] == 29454312
    assert row["vwap"] == 336.93
    assert row["net_change"] == -106.3
    assert row["change_pct"] == pytest.approx(-106.3 / 379.3 * 100)
    assert row["lower_circuit_limit"] == 273.0
    assert row["upper_circuit_limit"] == 349.04998779296875
    assert row["circuit_status"] == "lower"
    assert row["total_buy_quantity"] == 0.0
    assert row["total_sell_quantity"] == 12754773.0
    assert row["best_bid_qty"] == 0
    assert row["best_ask_qty"] == 8614732
    assert len(row["buy_levels"]) == 5
    assert len(row["sell_levels"]) == 5
    assert all(level == {"price": 0.0, "quantity": 0, "orders": 0} for level in row["buy_levels"])
    assert row["sell_levels"][0] == {"price": 273.0, "quantity": 8614732, "orders": 9052}
    assert row["sell_levels"][1] == {"price": 273.05, "quantity": 16241, "orders": 32}
    assert row["oi"] == 0.0
    assert row["previous_oi"] == 0.0
    assert row["year_high"] == 475.0
    assert row["year_low"] == 67.42
    assert row["cas_eligible"] is True
    assert row["indicative_imbalance_quantity_total"] == 0
    assert row["as_of"] == "2026-12-30T13:38:27.593+05:30"
    assert row["source"] == "upstox_v3_quotes"
    assert row["latency_seconds"] is None
    assert row["delayed"] is False


def test_fetch_quote_snapshots_maps_response_key_and_sends_v3_request():
    with patch.object(q.requests, "get", return_value=_response(_success({"NSE_EQ:CUPID": CUPID_RAW}))) as get:
        rows = q.fetch_quote_snapshots([CUPID_KEY], token="test-token")

    assert set(rows) == {CUPID_KEY}
    assert rows[CUPID_KEY]["best_ask_qty"] == 8614732
    assert rows[CUPID_KEY]["circuit_status"] == "lower"
    assert rows[CUPID_KEY]["delayed"] is False
    get.assert_called_once_with(
        q.QUOTES_URL,
        headers={"Authorization": "Bearer test-token", "Accept": "application/json"},
        params={"instrument_key": CUPID_KEY},
        timeout=10,
    )


def test_fo_payload_preserves_oi_and_computes_change_pct():
    raw = {
        **CUPID_RAW,
        "symbol": "RELIANCE",
        "instrument_token": "NSE_FO|RELIANCE",
        "last_price": 1420.5,
        "prev_close_price": 1400.0,
        "net_change": None,
        "lower_circuit_limit": 0.0,
        "upper_circuit_limit": 0.0,
        "oi": 123456.0,
        "previous_oi": 120000.0,
        "total_buy_quantity": 512.0,
        "total_sell_quantity": 384.0,
        "cas_eligible": False,
        "depth": {
            "buy": [{"quantity": 100, "price": 1420.0, "orders": 7},
                    {"quantity": 200, "price": 1419.5, "orders": 9}],
            "sell": [{"quantity": 50, "price": 1421.0, "orders": 3}],
        },
    }
    row = q.normalize_quote_entry("NSE_FO|RELIANCE", raw)

    assert row["oi"] == 123456.0
    assert row["previous_oi"] == 120000.0
    assert row["net_change"] == 20.5
    assert row["change_pct"] == pytest.approx(20.5 / 1400.0 * 100)
    assert row["circuit_status"] == "none"
    assert row["best_bid_qty"] == 100
    assert row["best_ask_qty"] == 50
    assert row["total_buy_quantity"] == 512.0
    assert row["total_sell_quantity"] == 384.0
    assert row["cas_eligible"] is False
    assert [level["orders"] for level in row["buy_levels"]] == [7, 9, 0, 0, 0]
    assert len(row["sell_levels"]) == 5


def test_batch_keys_over_50_and_fetch_splits_requests():
    keys = [f"NSE_EQ|KEY{i:03d}" for i in range(123)]
    batches = q.batch_keys(keys + [keys[0], "", None])
    assert [len(b) for b in batches] == [50, 50, 23]
    assert batches[0][0] == "NSE_EQ|KEY000"
    assert batches[-1][-1] == "NSE_EQ|KEY122"
    assert q.batch_keys(["A", "B"], size=1) == [["A"], ["B"]]
    with pytest.raises(ValueError):
        q.batch_keys(keys, size=0)

    def _payload_for(requested: str) -> dict:
        return {
            f"NSE_EQ:{requested.split('|')[-1]}": {
                **CUPID_RAW,
                "instrument_token": requested,
                "symbol": requested.split("|")[-1],
                "last_price": 100.0,
                "lower_circuit_limit": None,
                "upper_circuit_limit": None,
            }
        }

    many = [f"NSE_EQ|KEY{i:03d}" for i in range(60)]
    def _fake_get(url, headers=None, params=None, timeout=None):
        sent = params["instrument_key"].split(",")
        assert len(sent) <= 50
        data = {}
        for key in sent:
            data.update(_payload_for(key))
        return _response(_success(data))

    with patch.object(q.requests, "get", side_effect=_fake_get) as get:
        rows = q.fetch_quote_snapshots(many, token="test-token")

    assert get.call_count == 2
    assert set(rows) == set(many)
    assert rows[many[0]]["circuit_status"] == "unknown"


@pytest.mark.parametrize("failure", [
    _response({"status": "error"}, status_code=429),
    _response(_success({}), status_code=503),
    requests.Timeout("upstream timed out"),
])
def test_upstream_errors_are_not_swallowed(failure):
    effect = failure if isinstance(failure, Exception) else None
    if effect is None:
        with patch.object(q.requests, "get", return_value=failure):
            with pytest.raises(q.AbnormalQuoteFetchError):
                q.fetch_quote_snapshots([CUPID_KEY], token="test-token")
    else:
        with patch.object(q.requests, "get", side_effect=effect):
            with pytest.raises(q.AbnormalQuoteFetchError):
                q.fetch_quote_snapshots([CUPID_KEY], token="test-token")


def test_upstream_non_success_status_and_invalid_json_raise():
    bad_status = _response({"status": "failure", "message": "blocked"})
    with patch.object(q.requests, "get", return_value=bad_status):
        with pytest.raises(q.AbnormalQuoteFetchError):
            q.fetch_quote_snapshots([CUPID_KEY], token="test-token")

    bad_json = _response()
    bad_json.json.side_effect = ValueError("not json")
    with patch.object(q.requests, "get", return_value=bad_json):
        with pytest.raises(q.AbnormalQuoteFetchError):
            q.fetch_quote_snapshots([CUPID_KEY], token="test-token")

    assert q._cache == {}


def test_cache_hit_avoids_second_http_call_and_expiry_refetches(monkeypatch):
    payload = _success({"NSE_EQ:CUPID": CUPID_RAW})
    with patch.object(q.requests, "get", return_value=_response(payload)) as get:
        first = q.fetch_quote_snapshots([CUPID_KEY], token="test-token")
        second = q.fetch_quote_snapshots([CUPID_KEY], token="test-token")

    assert get.call_count == 1
    assert first == second
    cache_key = q._cache_key(sorted([CUPID_KEY]), True)
    q._cache[cache_key]["ts"] -= q.CACHE_TTL_OPEN_SEC + 1
    with patch.object(q.requests, "get", return_value=_response(payload)) as get:
        q.fetch_quote_snapshots([CUPID_KEY], token="test-token")
    assert get.call_count == 1


def test_missing_circuit_limits_gives_unknown_and_null_latency():
    raw = {
        **CUPID_RAW,
        "lower_circuit_limit": None,
        "upper_circuit_limit": None,
    }
    with patch.object(q.requests, "get") as get:
        row = q.normalize_quote_entry(CUPID_KEY, raw)

    get.assert_not_called()
    assert row["lower_circuit_limit"] is None
    assert row["upper_circuit_limit"] is None
    assert row["circuit_status"] == "unknown"
    assert row["latency_seconds"] is None
    assert row["vwap"] == 336.93


def test_partial_circuit_limit_confirms_lower_lock_only_when_at_limit():
    raw = {**CUPID_RAW, "upper_circuit_limit": None}
    assert q.normalize_quote_entry(CUPID_KEY, raw)["circuit_status"] == "lower"
    assert q.normalize_quote_entry(CUPID_KEY, {**raw, "last_price": 300.0})["circuit_status"] == "unknown"


def test_closed_market_marks_delayed_and_uses_longer_ttl(monkeypatch):
    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    with patch.object(q.requests, "get", return_value=_response(_success({"NSE_EQ:CUPID": CUPID_RAW}))):
        row = q.fetch_quote_snapshots([CUPID_KEY], token="test-token")[CUPID_KEY]
    assert row["delayed"] is True
    assert q._cache[q._cache_key(sorted([CUPID_KEY]), False)]["ttl"] == 60.0


def test_rate_limiter_uses_abnormal_consumer_and_fails_open():
    limiter = Mock()
    limiter.acquire.return_value = True
    with patch("upstox_trader.rate_limiter.UpstoxRateLimiter", return_value=limiter) as cls:
        q._rate_limiter = q._UNSET
        with patch.object(q.requests, "get", return_value=_response(_success({"NSE_EQ:CUPID": CUPID_RAW}))):
            q.fetch_quote_snapshots([CUPID_KEY], token="test-token")
    cls.assert_called_once_with(consumer="abnormal")
    limiter.acquire.assert_called_once()

    q.clear_quote_cache()
    q._rate_limiter = q._UNSET
    with patch("upstox_trader.rate_limiter.UpstoxRateLimiter", side_effect=RuntimeError("redis down")):
        with patch.object(q.requests, "get", return_value=_response(_success({"NSE_EQ:CUPID": CUPID_RAW}))):
            row = q.fetch_quote_snapshots([CUPID_KEY], token="test-token")[CUPID_KEY]
    assert row["symbol"] == "CUPID"


def test_token_resolution_and_genuine_empty_response():
    with patch.object(q, "get_upstox_token", return_value="env-token") as resolve, \
         patch.object(q.requests, "get", return_value=_response(_success({}))) as get:
        rows = q.fetch_quote_snapshots([CUPID_KEY])
    resolve.assert_called_once_with()
    assert rows == {}
    assert get.call_count == 1
    with patch.object(q.requests, "get") as get:
        assert q.fetch_quote_snapshots([CUPID_KEY]) == {}
    get.assert_not_called()


def test_float32_circuit_limits_tolerate_rounding_without_widening_semantics():
    # Upstox float32 limits (e.g. 215.9499969482422) can land just below tick-size LTP.
    assert q._circuit_status(215.95, 215.9499969482422, 274.54998779296875) == "lower"
    assert q._circuit_status(216.5, 215.9499969482422, 274.54998779296875) == "none"
    assert q._circuit_status(274.55, 215.9499969482422, 274.54998779296875) == "upper"
    assert q._circuit_status(274.5, 215.9499969482422, 274.54998779296875) == "none"
    assert q._circuit_status(215.95, 0.0, 274.54998779296875) == "none"
    assert q._circuit_status(215.95, None, 274.54998779296875) == "unknown"
    assert q._circuit_status(215.95, None, None) == "unknown"
