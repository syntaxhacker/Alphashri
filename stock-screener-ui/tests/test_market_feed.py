"""Contract, routing and parity tests for the market_feed gateway."""

from __future__ import annotations

import pandas as pd
import pytest
from fastapi import HTTPException

from market_feed import (
    AuthError,
    CandleBatch,
    CandleRequest,
    MarketFeed,
    NoDataError,
    QuoteUnavailable,
    UnsupportedMarket,
    candles,
    feed,
    frame,
    quote,
    quotes,
    register,
)
from market_feed.adapters.upstox import UpstoxAdapter
from market_feed.contract import as_of_ist

pytestmark = pytest.mark.unit


def _frame() -> pd.DataFrame:
    return pd.DataFrame(
        {
            "open": [100.0, 101.0],
            "high": [101.0, 102.0],
            "low": [99.0, 100.0],
            "close": [100.5, 101.5],
            "volume": [1000, 1100],
        },
        index=pd.date_range("2026-12-01", periods=2, freq="D", tz="UTC"),
    )


class FakeAdapter:
    name = "fake"
    market = "india"

    def __init__(self, value: pd.DataFrame | None = None) -> None:
        self.value = value
        self.requests: list[CandleRequest] = []

    def candles(self, request: CandleRequest) -> CandleBatch:
        self.requests.append(request)
        if self.value is None:
            raise NoDataError("none")
        return CandleBatch(self.value, self.name, as_of="2026-12-02")


def test_routes_by_market_and_preserves_provenance():
    feed = MarketFeed()
    adapter = FakeAdapter(_frame())
    feed.register(adapter)
    result = feed.candles(CandleRequest("RELIANCE", "1D", market="india"))
    assert result.frame is adapter.value
    assert result.source == "fake"
    assert result.as_of == "2026-12-02"
    assert adapter.requests[0].symbol == "RELIANCE"


def test_frame_preserves_legacy_none_contract():
    feed = MarketFeed()
    feed.register(FakeAdapter(None))
    assert feed.frame(CandleRequest("RELIANCE", "1D")) is None


def test_unknown_market_fails_explicitly_instead_of_cross_routing():
    feed = MarketFeed()
    feed.register(FakeAdapter(_frame()))
    with pytest.raises(UnsupportedMarket):
        feed.candles(CandleRequest("AAPL", "1D", market="usa"))


def test_upstox_adapter_calls_the_one_core_fetch(monkeypatch):
    expected = _frame()
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe, kwargs))
        return expected

    from market_data import market_data

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", fake_fetch)
    result = UpstoxAdapter().candles(
        CandleRequest(
            "RELIANCE",
            "1D",
            from_date="2026-11-01",
            to_date="2026-12-01",
            lookback_bars=400,
        )
    )
    assert result.frame is expected
    assert result.source == "upstox"
    assert calls[0][0:2] == ("RELIANCE", "1D")
    assert calls[0][2]["lookback_bars"] == 400
    assert calls[0][2]["daily_backfill"] is True


def test_daily_only_disables_the_live_edge_tape(monkeypatch):
    from market_data import market_data

    seen = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _frame()

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", fake_fetch)
    UpstoxAdapter().candles(CandleRequest("RELIANCE", "1D", daily_only=True))
    assert seen["daily_backfill"] is False


def test_upstox_adapter_forwards_max_lag_sessions(monkeypatch):
    from market_data import market_data

    seen = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _frame()

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", fake_fetch)
    UpstoxAdapter().candles(
        CandleRequest("RELIANCE", "1D", daily_only=True, max_lag_sessions=0)
    )
    assert seen["max_lag_sessions"] == 0


def test_frame_forwards_max_lag_sessions_to_the_request():
    adapter = FakeAdapter(_frame())
    previous = dict(feed._adapters)
    try:
        register(adapter)
        assert frame("RELIANCE", "1D", max_lag_sessions=0) is adapter.value
    finally:
        feed._adapters = previous
    assert adapter.requests[-1].max_lag_sessions == 0


def test_upstox_adapter_maps_no_data(monkeypatch):
    from market_data import market_data

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", lambda *a, **k: None)
    with pytest.raises(NoDataError):
        UpstoxAdapter().candles(CandleRequest("RELIANCE", "1D"))


def test_upstox_adapter_maps_auth_errors(monkeypatch):
    from market_data import market_data

    def boom(*args, **kwargs):
        raise HTTPException(status_code=401, detail="bad token")

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", boom)
    with pytest.raises(AuthError):
        UpstoxAdapter().candles(CandleRequest("RELIANCE", "1D"))


def test_upstox_adapter_maps_requests_rate_limit(monkeypatch):
    import requests

    from market_data import market_data
    from market_feed import RateLimitError

    response = requests.Response()
    response.status_code = 429

    def boom(*args, **kwargs):
        raise requests.HTTPError("slow down", response=response)

    monkeypatch.setattr(market_data, "fetch_candles_for_timeframe", boom)
    with pytest.raises(RateLimitError):
        UpstoxAdapter().candles(CandleRequest("RELIANCE", "1D"))


def test_module_facade_is_the_shared_registry():
    adapter = FakeAdapter(_frame())
    previous = dict(feed._adapters)
    try:
        register(adapter)
        assert candles("RELIANCE", "1D").source == "fake"
        assert frame("RELIANCE", "1D") is adapter.value
    finally:
        feed._adapters = previous


def test_empty_batch_is_falsey_and_rows_are_counted():
    assert not CandleBatch(None, "upstox")
    assert CandleBatch(None, "upstox").rows == 0
    batch = CandleBatch(_frame(), "upstox")
    assert batch
    assert batch.rows == 2


def test_as_of_ist_handles_missing_values():
    assert as_of_ist(None) is None
    assert as_of_ist(pd.NaT) is None


def test_quotes_wrap_the_batch_endpoint_and_keep_the_bar(monkeypatch):
    from market_data import market_data

    bar = _frame().tail(1)
    seen = {}

    def fake_batch(symbols, interval="1d"):
        seen["symbols"] = list(symbols)
        seen["interval"] = interval
        return {"RELIANCE": bar}

    monkeypatch.setattr(market_data, "fetch_ohlc_batch", fake_batch)
    batch = quotes(["RELIANCE", "TCS"])
    assert seen == {"symbols": ["RELIANCE", "TCS"], "interval": "1d"}
    assert set(batch) == {"RELIANCE"}
    quoted = batch["RELIANCE"]
    assert quoted.price == pytest.approx(101.5)
    assert quoted.high == pytest.approx(102.0)
    assert quoted.as_of == "2026-12-02"
    assert quoted.frame is bar


def test_quote_is_the_single_symbol_facade(monkeypatch):
    from market_data import market_data

    bar = _frame().tail(1)
    monkeypatch.setattr(market_data, "fetch_ohlc_batch", lambda *a, **k: {"TCS": bar})
    assert quote("tcs").symbol == "TCS"
    assert quote("MISSING") is None


def test_cache_namespace_is_empty_for_upstox_and_named_for_others():
    isolated = MarketFeed()
    assert isolated.cache_namespace("india") == ""
    isolated.register(FakeAdapter(_frame()))
    assert isolated.cache_namespace("india") == "src:fake"


def test_quotes_fail_explicitly_when_an_adapter_has_none():
    isolated = MarketFeed()
    isolated.register(FakeAdapter(_frame()))
    with pytest.raises(QuoteUnavailable):
        isolated.quotes(["RELIANCE"])


def test_daily_only_rejects_a_partial_bar_request():
    with pytest.raises(ValueError, match="mutually exclusive"):
        CandleRequest("RELIANCE", "1D", daily_only=True, include_partial_today=True)
