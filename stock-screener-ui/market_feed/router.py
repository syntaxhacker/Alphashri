"""Provider registry and the single market-data facade.

The facade is deliberately thin: adapters own provider translation, the
registry owns market selection, consumers own analysis. Adding a provider is
one `register` call, not a consumer edit.
"""

from __future__ import annotations

from typing import Optional

import pandas as pd

from .contract import CandleBatch, CandleRequest, CandleSource, NoDataError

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
        if key in self._adapters:
            return self._adapters[key]
        if _DEFAULT_MARKET not in self._adapters:
            from .adapters.upstox import UpstoxAdapter

            self._adapters[_DEFAULT_MARKET] = UpstoxAdapter()
        return self._adapters[_DEFAULT_MARKET]

    def candles(self, request: CandleRequest) -> CandleBatch:
        return self.adapter_for(request.market).candles(request)

    def frame(self, request: CandleRequest) -> Optional[pd.DataFrame]:
        try:
            return self.candles(request).frame
        except NoDataError:
            return None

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
            api_client=api_client,
        )
    )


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
            api_client=api_client,
        ).frame
    except NoDataError:
        return None
    except MarketFeedError:
        raise
