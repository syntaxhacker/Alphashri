"""Provider registry and the single market-data facade.

The facade is deliberately thin: adapters own provider translation, the
registry owns market selection, consumers own analysis. Adding a provider is
one `register` call, not a consumer edit.
"""

from __future__ import annotations

from typing import Optional

import pandas as pd

from .contract import (
    CandleBatch,
    CandleRequest,
    CandleSource,
    NoDataError,
    Quote,
    QuoteUnavailable,
    UnsupportedMarket,
)

_DEFAULT_MARKET = "india"


class MarketFeed:
    """Resolve a market to one adapter and expose the canonical read API."""

    def __init__(self) -> None:
        self._adapters: dict[str, CandleSource] = {}

    def register(self, adapter: CandleSource, *, market: Optional[str] = None) -> None:
        key = self._key(market or getattr(adapter, "market", None))
        self._adapters[key] = adapter

    def adapter_for(self, market: Optional[str]) -> CandleSource:
        key = self._key(market)
        adapter = self._adapters.get(key)
        if adapter is None and key == _DEFAULT_MARKET:
            from .adapters.upstox import UpstoxAdapter

            adapter = UpstoxAdapter()
            self._adapters[key] = adapter
        if adapter is None:
            raise UnsupportedMarket(f"no adapter registered for market {key!r}")
        return adapter

    def candles(self, request: CandleRequest) -> CandleBatch:
        return self.adapter_for(request.market).candles(request)

    def frame(self, request: CandleRequest) -> Optional[pd.DataFrame]:
        try:
            return self.candles(request).frame
        except NoDataError:
            return None

    def quotes(self, symbols: list[str], *, market: Optional[str] = None) -> dict[str, Quote]:
        adapter = self.adapter_for(market)
        read = getattr(adapter, "quotes", None)
        if read is None:
            raise QuoteUnavailable(
                f"adapter {getattr(adapter, 'name', adapter)!r} does not provide quotes"
            )
        cleaned = [str(symbol).upper() for symbol in symbols if str(symbol or "").strip()]
        return read(cleaned)

    def quote(self, symbol: str, *, market: Optional[str] = None) -> Optional[Quote]:
        return self.quotes([symbol], market=market).get(str(symbol or "").upper())

    def source_for(self, market: Optional[str] = None) -> str:
        return str(getattr(self.adapter_for(market), "name", "") or "")

    def cache_namespace(self, market: Optional[str] = None) -> str:
        """Cache-key suffix for non-default providers.

        The built-in Upstox source keeps the historical key shape; a second
        adapter gets a distinct namespace so a fallback cannot serve the other
        provider's cached bars.
        """
        source = self.source_for(market)
        return "" if source in ("", "upstox") else f"src:{source}"

    @staticmethod
    def _key(market: Optional[str]) -> str:
        return str(market or _DEFAULT_MARKET).strip().lower()


#: The process-wide facade. Tests may build an isolated ``MarketFeed``.
feed = MarketFeed()


def register(adapter: CandleSource, *, market: Optional[str] = None) -> None:
    feed.register(adapter, market=market)


def candles(
    symbol: str,
    timeframe: str,
    *,
    market: str = "india",
    lookback_bars: int | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    as_of_date: str | None = None,
    include_partial_today: bool = False,
    daily_only: bool = False,
    max_lag_sessions: int | None = None,
    api_client=None,
) -> CandleBatch:
    return feed.candles(
        CandleRequest(
            symbol=symbol,
            timeframe=timeframe,
            market=market,
            lookback_bars=lookback_bars,
            from_date=from_date,
            to_date=to_date,
            as_of_date=as_of_date,
            include_partial_today=include_partial_today,
            daily_only=daily_only,
            max_lag_sessions=max_lag_sessions,
            api_client=api_client,
        )
    )


def cache_namespace(market: str = "india") -> str:
    return feed.cache_namespace(market)


def quotes(symbols: list[str], *, market: str = "india") -> dict[str, Quote]:
    return feed.quotes(symbols, market=market)


def quote(symbol: str, *, market: str = "india") -> Optional[Quote]:
    return feed.quote(symbol, market=market)


def frame(
    symbol: str,
    timeframe: str,
    *,
    market: str = "india",
    lookback_bars: int | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    as_of_date: str | None = None,
    include_partial_today: bool = False,
    daily_only: bool = False,
    max_lag_sessions: int | None = None,
    api_client=None,
) -> Optional[pd.DataFrame]:
    """Legacy-shaped frame read; preserves ``DataFrame | None``."""
    from .contract import MarketFeedError, NoDataError

    try:
        return candles(
            symbol,
            timeframe,
            market=market,
            lookback_bars=lookback_bars,
            from_date=from_date,
            to_date=to_date,
            as_of_date=as_of_date,
            include_partial_today=include_partial_today,
            daily_only=daily_only,
            max_lag_sessions=max_lag_sessions,
            api_client=api_client,
        ).frame
    except NoDataError:
        return None
    except MarketFeedError:
        raise
