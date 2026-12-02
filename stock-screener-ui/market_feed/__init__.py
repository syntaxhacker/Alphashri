"""Single read gateway for market data used by charts, patterns and levels.

Consumers depend on this facade, never on a provider client. The first
adapter wraps the existing Upstox candle path, so the migration is additive
and parity is exact before a second provider is introduced.
"""

from .contract import (
    AuthError,
    CandleBatch,
    CandleRequest,
    CandleSource,
    MarketFeedError,
    NoDataError,
    RateLimitError,
    UnsupportedMarket,
)
from .router import MarketFeed, candles, feed, frame, register
from .snapshots import load_level_snapshot

__all__ = [
    "AuthError",
    "CandleBatch",
    "CandleRequest",
    "CandleSource",
    "MarketFeed",
    "MarketFeedError",
    "NoDataError",
    "RateLimitError",
    "UnsupportedMarket",
    "candles",
    "feed",
    "frame",
    "load_level_snapshot",
    "register",
]
