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


@dataclass(frozen=True)
class CandleRequest:
    """One canonical candle read."""

    symbol: str
    timeframe: str
    market: str = "india"
    lookback_bars: Optional[int] = None
    from_date: Optional[str] = None
    to_date: Optional[str] = None
    as_of_date: Optional[str] = None
    include_partial_today: bool = False
    api_client: Any = None


@dataclass(frozen=True)
class CandleBatch:
    """A normalized candle frame plus its provenance.

    ``frame`` stays ``None`` for a no-data result; callers that only need the
    frame can use :func:`market_feed.frame`, which preserves the legacy
    ``DataFrame | None`` contract.
    """

    frame: Optional[pd.DataFrame]
    source: str
    as_of: Optional[str] = None
    cached: bool = False
    warnings: tuple[str, ...] = field(default_factory=tuple)

    @property
    def empty(self) -> bool:
        return self.frame is None or getattr(self.frame, "empty", True)

    def __bool__(self) -> bool:
        return not self.empty


@runtime_checkable
class CandleSource(Protocol):
    """A provider adapter for candle reads."""

    name: str
    market: str

    def candles(self, request: CandleRequest) -> CandleBatch: ...


def as_of_ist(value: Any) -> Optional[str]:
    """IST calendar date of a frame's last index value; never leaks UTC dates."""
    if value is None:
        return None
    try:
        stamp = pd.Timestamp(value)
        if stamp.tzinfo is None:
            stamp = stamp.tz_localize("UTC")
        return stamp.tz_convert("Asia/Kolkata").date().isoformat()
    except Exception:
        try:
            return str(value)[:10]
        except Exception:
            return None
