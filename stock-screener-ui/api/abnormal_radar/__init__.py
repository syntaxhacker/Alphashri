"""Canonical Upstox V3 batch quotes for abnormal-market-event detection.

Single I/O boundary preserving Level-2 depth, circuit limits and aggregate
buy/sell quantities that the rest of the app drops on quote reads.
"""

from .quotes import (
    AbnormalQuoteError,
    AbnormalQuoteFetchError,
    CACHE_TTL_CLOSED_SEC,
    CACHE_TTL_OPEN_SEC,
    MAX_BATCH_SIZE,
    QUOTES_URL,
    RATE_LIMIT_CONSUMER,
    SOURCE,
    batch_keys,
    clear_quote_cache,
    fetch_quote_snapshots,
    normalize_quote_entry,
)

__all__ = [
    "AbnormalQuoteError",
    "AbnormalQuoteFetchError",
    "CACHE_TTL_CLOSED_SEC",
    "CACHE_TTL_OPEN_SEC",
    "MAX_BATCH_SIZE",
    "QUOTES_URL",
    "RATE_LIMIT_CONSUMER",
    "SOURCE",
    "batch_keys",
    "clear_quote_cache",
    "fetch_quote_snapshots",
    "normalize_quote_entry",
]
