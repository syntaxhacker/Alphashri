"""Network-free contract tests for the reusable Upstox V3 option OHLC helper."""

from __future__ import annotations

import importlib.util
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

MODULE_PATH = (
    Path(__file__).resolve().parents[1]
    / "reports"
    / "today-w-patterns"
    / "option_ohlc_v3.py"
)
SPEC = importlib.util.spec_from_file_location("_option_ohlc_v3_under_test", MODULE_PATH)
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)

pytestmark = pytest.mark.unit


def _response(payload, status_code=200):
    return SimpleNamespace(status_code=status_code, json=lambda: payload)


def _payload(rows):
    return {"status": "success", "data": {"candles": rows}}


def test_fetch_normalizes_candles_and_uses_config_token_for_intraday(monkeypatch):
    rows = [
        ["2027-01-01T09:16:00+05:30", 101, 105, 100, 104, 1200, 5000],
        ["2027-01-01T09:15:00+05:30", 100, 103, 99, 101, 1000, 4000],
    ]
    getter = MagicMock(return_value=_response(_payload(rows)))
    monkeypatch.setattr(mod.requests, "get", getter)
    monkeypatch.setattr(mod.config, "UPSTOX_ANALYTICS_TOKEN", "config-token")

    candles = mod.fetch_option_v3_candles("NSE_FO|44014")

    assert getter.call_args.args == (
        "https://api.upstox.com/v3/historical-candle/intraday/NSE_FO%7C44014/minutes/1",
    )
    assert getter.call_args.kwargs == {
        "headers": {"Authorization": "Bearer config-token", "Accept": "application/json"},
        "timeout": 10,
    }
    assert candles == [
        {
            "t": int(datetime.fromisoformat("2027-01-01T09:15:00+05:30").timestamp()),
            "o": 100.0,
            "h": 103.0,
            "l": 99.0,
            "c": 101.0,
            "v": 1000.0,
            "oi": 4000.0,
            "instrument_key": "NSE_FO|44014",
            "source": "upstox_v3_option_ohlc",
        },
        {
            "t": int(datetime.fromisoformat("2027-01-01T09:16:00+05:30").timestamp()),
            "o": 101.0,
            "h": 105.0,
            "l": 100.0,
            "c": 104.0,
            "v": 1200.0,
            "oi": 5000.0,
            "instrument_key": "NSE_FO|44014",
            "source": "upstox_v3_option_ohlc",
        },
    ]


def test_fetch_dedupes_by_timestamp_and_sorts_ascending(monkeypatch):
    first_t = "2027-01-01T09:15:00+05:30"
    second_t = "2027-01-01T09:16:00+05:30"
    rows = [
        [second_t, 101, 105, 100, 104, 1200, 5000],
        [first_t, 100, 103, 99, 101, 1000, 4000],
        [first_t, 100, 106, 99, 105, 1100, 4500],
    ]
    monkeypatch.setattr(mod.requests, "get", MagicMock(return_value=_response(_payload(rows))))

    candles = mod.fetch_option_v3_candles("BSE_FO|831716", token="explicit-token")

    assert len(candles) == 2
    assert [candle["t"] for candle in candles] == sorted(candle["t"] for candle in candles)
    assert candles[0]["c"] == 105.0
    assert candles[0]["v"] == 1100.0


def test_fetch_uses_historical_range_for_multiple_days_and_interval(monkeypatch):
    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2027, 1, 3, 12, 0, tzinfo=tz)

    getter = MagicMock(return_value=_response(_payload([])))
    monkeypatch.setattr(mod.requests, "get", getter)
    monkeypatch.setattr(mod, "datetime", FixedDateTime)
    monkeypatch.setattr(mod.config, "UPSTOX_ANALYTICS_TOKEN", "config-token")

    assert mod.fetch_option_v3_candles(
        "NSE_FO|44014", days=3, interval=5, token="explicit-token", timeout=4
    ) == []
    assert getter.call_args.args == (
        "https://api.upstox.com/v3/historical-candle/NSE_FO%7C44014/"
        "minutes/5/2027-01-03/2027-01-01",
    )
    assert getter.call_args.kwargs["headers"]["Authorization"] == "Bearer explicit-token"
    assert getter.call_args.kwargs["timeout"] == 4


def test_fetch_rejects_malformed_instrument_keys_before_network(monkeypatch):
    getter = MagicMock()
    monkeypatch.setattr(mod.requests, "get", getter)

    for bad_key in (None, "", "NSE_FO", "NSE_FO|", "|44014", "NSE_FO|1|2", "nse_fo|44014"):
        with pytest.raises(ValueError, match="instrument_key"):
            mod.fetch_option_v3_candles(bad_key, token="explicit-token")
    getter.assert_not_called()


def test_fetch_raises_typed_error_for_non_200_without_leaking_token(monkeypatch):
    response = _response({"error": "rate limited"}, status_code=429)
    response.json = MagicMock()
    monkeypatch.setattr(mod.requests, "get", MagicMock(return_value=response))

    with pytest.raises(RuntimeError, match="HTTP 429") as caught:
        mod.fetch_option_v3_candles("NSE_FO|44014", token="unit-test-secret")

    assert "unit-test-secret" not in str(caught.value)
    response.json.assert_not_called()


def test_fetch_requires_token_and_does_not_call_network(monkeypatch):
    getter = MagicMock()
    monkeypatch.setattr(mod.requests, "get", getter)
    monkeypatch.setattr(mod.config, "UPSTOX_ANALYTICS_TOKEN", "  ")

    with pytest.raises(RuntimeError, match="token"):
        mod.fetch_option_v3_candles("NSE_FO|44014")
    getter.assert_not_called()


def test_fetch_rejects_malformed_success_payload(monkeypatch):
    monkeypatch.setattr(
        mod.requests, "get", MagicMock(return_value=_response({"status": "success", "data": {}}))
    )

    with pytest.raises(RuntimeError, match="no candle list"):
        mod.fetch_option_v3_candles("NSE_FO|44014", token="explicit-token")


def test_nearest_candle_is_causal_even_when_input_is_unsorted():
    candles = [{"t": 300, "c": 30}, {"t": 100, "c": 10}, {"t": 200, "c": 20}]

    assert mod.nearest_candle(candles, 250) is candles[2]
    assert mod.nearest_candle(candles, 200) is candles[2]


def test_nearest_candle_enforces_max_age_and_requires_a_prior_candle():
    candles = [{"t": 100}, {"t": 200}, {"t": 300}]

    assert mod.nearest_candle(candles, 420, max_age_sec=120) is candles[2]
    assert mod.nearest_candle(candles, 421, max_age_sec=120) is None
    assert mod.nearest_candle(candles, 99) is None


def test_option_quotes_series_matches_live_data_shape_and_drops_oi():
    candles = [
        {
            "t": 1798773000,
            "o": 100.0,
            "h": 105.0,
            "l": 99.0,
            "c": 104.0,
            "v": 1200.0,
            "oi": 5000.0,
            "instrument_key": "NSE_FO|old",
            "source": "upstox_v3_option_ohlc",
        }
    ]

    assert mod.to_option_quotes_series(candles, "NSE_FO|44014") == [
        {
            "t": 1798773000,
            "o": 100.0,
            "h": 105.0,
            "l": 99.0,
            "c": 104.0,
            "v": 1200.0,
            "bid": None,
            "ask": None,
            "instrument_key": "NSE_FO|44014",
            "source": "upstox_v3_option_ohlc",
        }
    ]
