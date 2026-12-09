"""Canonical market-data contracts for the read gateway.

Adapters translate one upstream provider into these types. Consumers never
import a provider (Upstox, TradingView, Yahoo, …) directly.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional, Protocol, runtime_checkable

import pandas as pd


class MarketFeedError(RuntimeError):
    """Base class for expected market-data failures."""

    kind = "error"


class NoDataError(MarketFeedError):
    """The provider returned no usable rows."""

    kind = "no_data"


class AuthError(MarketFeedError):
    """The provider rejected the credential."""

    kind = "auth"


class RateLimitError(MarketFeedError):
    """The provider rate-limited the read."""

    kind = "rate_limit"


class UnsupportedMarket(MarketFeedError):
    """No adapter is registered for the requested market.

    Never silently route a market to another provider: a US chart that
    receives Indian candles is worse than an explicit failure.
    """

    kind = "unsupported_market"


class QuoteUnavailable(MarketFeedError):
    """The selected adapter does not implement quotes."""

    kind = "quote_unavailable"


@dataclass(frozen=True)
class CandleRequest:
    """One canonical candle read.

    ``daily_only`` keeps the read on the historical daily endpoint. The
    general live-edge ``1D`` path may additionally splice today's 1-minute
    tape (backfill/partial bar); batch producers that need exactly one call
    per symbol set this flag.
    """

    symbol: str
    timeframe: str
    market: str = "india"
    lookback_bars: Optional[int] = None
    from_date: Optional[str] = None
    to_date: Optional[str] = None
    as_of_date: Optional[str] = None
    include_partial_today: bool = False
    daily_only: bool = False
    #: Completed-session tolerance for a 1D cache read (``None`` = reader
    #: default). Batch producers that publish an as-of stamp pass ``0`` so a
    #: lagged cache hit can never be labelled with a newer session.
    max_lag_sessions: Optional[int] = None
    api_client: Any = None

    def __post_init__(self) -> None:
        if self.daily_only and self.include_partial_today:
            raise ValueError(
                "daily_only and include_partial_today are mutually exclusive"
            )


@dataclass(frozen=True)
class CandleBatch:
    """A normalized candle frame plus its provenance.

    Adapters raise :class:`NoDataError` instead of returning an empty batch;
    callers that only need the frame can use :func:`market_feed.frame`, which
    preserves the legacy ``DataFrame | None`` contract. ``frame=None`` remains
    valid for callers that model an empty batch themselves.
    """

    frame: Optional[pd.DataFrame]
    source: str
    as_of: Optional[str] = None
    cached: Optional[bool] = None  # None = adapter cannot report provenance
    warnings: tuple[str, ...] = field(default_factory=tuple)

    @property
    def empty(self) -> bool:
        return self.frame is None or getattr(self.frame, "empty", True)

    @property
    def rows(self) -> int:
        return 0 if self.empty else int(len(self.frame))

    def __bool__(self) -> bool:
        return not self.empty


@dataclass(frozen=True)
class Quote:
    """One current quote plus the one-row daily bar it came from.

    ``frame`` is kept for callers that append the quote to a daily series
    (the chart-pattern partial-bar path); ``price`` is the last close.
    """

    symbol: str
    source: str
    price: Optional[float] = None
    open: Optional[float] = None
    high: Optional[float] = None
    low: Optional[float] = None
    close: Optional[float] = None
    volume: Optional[float] = None
    as_of: Optional[str] = None
    frame: Optional[pd.DataFrame] = None


@runtime_checkable
class CandleSource(Protocol):
    """A provider adapter for candle reads."""

    name: str
    market: str

    def candles(self, request: CandleRequest) -> CandleBatch: ...


@runtime_checkable
class QuoteSource(Protocol):
    """A provider adapter for batch quote reads."""

    name: str
    market: str

    def quotes(self, symbols: list[str]) -> dict[str, Quote]: ...


def as_of_ist(value: Any) -> Optional[str]:
    """IST calendar date of a frame's last index value; never leaks UTC dates."""
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
        stamp = pd.Timestamp(value)
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        return stamp.tz_convert("Asia/Kolkata").date().isoformat()
    except Exception:
        try:
            return str(value)[:10]
        except Exception:
            return None
