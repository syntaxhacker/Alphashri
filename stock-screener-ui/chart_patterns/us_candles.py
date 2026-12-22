"""US candle adapter for the pattern scanner (``market="usa"``).

The India scan pipeline (:mod:`chart_patterns.candles`) is built on the NSE
instruments file, the Upstox feed, IST session pinning and NSE holidays. US
index scans need none of that: this adapter is the scan-side twin of the US
chart path (``api.chart_patterns._us_symbol_chart``) and talks only to the
pluggable US provider (``market_data.providers.registry.provider_for("usa")``)
plus the namespaced US disk cache (:mod:`chart_patterns.us_cache`).

Timeframes are restricted to what the provider actually serves (Yahoo:
``1m/5m/15m/1h/1D``); anything else raises
:class:`UnsupportedTimeframeError` before any upstream call. The provider
frame is UTC-indexed (``normalize_ohlcv``) and is cached under
``experiments/data/us_chart_cache`` only, so a US fetch can never read or
poison an India candle cache entry.
"""
from __future__ import annotations

import logging
import sys
from typing import Optional

import pandas as pd

from . import us_cache
from .timeframes import resolve_timeframe_id

logger = logging.getLogger(__name__)

#: Timeframes the US stack is expected to serve when the provider advertises
#: no mapping of its own (mirrors ``market_data.providers.yahoo.TIMEFRAMES``).
US_TIMEFRAMES = frozenset({"1m", "5m", "15m", "1h", "1D"})


class UnsupportedTimeframeError(ValueError):
    """The shared US provider does not serve this timeframe."""


def _provider():
    """Resolve the US market-data provider (lazy: never at import)."""
    from market_data.providers.registry import provider_for

    return provider_for("usa")


def _canonical(tf_id: str) -> str:
    try:
        return resolve_timeframe_id(tf_id)
    except Exception:
        return tf_id


def supported_timeframes(provider=None) -> frozenset:
    """Timeframe ids the US provider serves (canonical ids).

    Reads the provider's ``TIMEFRAMES`` mapping (attribute or module-level,
    the shape Yahoo/Alpaca use) and falls back to :data:`US_TIMEFRAMES` when
    it cannot be resolved. Never raises.
    """
    try:
        provider = provider if provider is not None else _provider()
    except Exception:
        return US_TIMEFRAMES
    mapping = getattr(provider, "TIMEFRAMES", None)
    if not isinstance(mapping, dict):
        module = sys.modules.get(type(provider).__module__)
        mapping = getattr(module, "TIMEFRAMES", None)
    if isinstance(mapping, dict) and mapping:
        return frozenset(_canonical(str(key)) for key in mapping)
    return US_TIMEFRAMES


def is_supported_timeframe(tf_id: str, provider=None) -> bool:
    """True when ``tf_id`` (alias-aware) is served for the US market."""
    return _canonical(str(tf_id)) in supported_timeframes(provider)


def _tz_aware(df: pd.DataFrame) -> pd.DataFrame:
    """Guarantee a tz-aware index; a naive one is localized to UTC.

    The provider contract already promises UTC, so this is a last-resort guard
    (same stance as the US chart route) rather than a normal path.
    """
    try:
        if isinstance(df.index, pd.DatetimeIndex) and df.index.tz is None:
            return df.tz_localize("UTC")
    except Exception:
        return df
    return df


def _fill_provenance(prov, from_cache: bool) -> None:
    if isinstance(prov, dict):
        prov["from_cache"] = bool(from_cache)


def fetch_for_timeframe(
    symbol: str,
    tf_id: str,
    *,
    lookback_bars: Optional[int] = None,
    provenance: Optional[dict] = None,
) -> Optional[pd.DataFrame]:
    """Fetch (or serve from the US cache) one US symbol/timeframe frame.

    ``lookback_bars`` is accepted for symmetry with the India fetcher but is
    not part of the US cache key: the provider's full per-timeframe window is
    cached once and the scan slices the last N bars before detection.

    Raises :class:`UnsupportedTimeframeError` for a timeframe the provider
    does not serve, and lets provider failures propagate to the caller (the
    scan marks that symbol failed without aborting the job). Returns ``None``
    when the provider has no usable candles.
    """
    timeframe = _canonical(str(tf_id))
    supported = supported_timeframes()
    if timeframe not in supported:
        raise UnsupportedTimeframeError(
            f"unsupported US timeframe {tf_id!r}; expected one of {sorted(supported)}"
        )
    symbol_u = str(symbol).strip().upper()
    cached = us_cache.get_us_candles(symbol_u, timeframe)
    if cached is not None and not getattr(cached, "empty", True):
        _fill_provenance(provenance, True)
        return cached
    provider = _provider()
    df = provider.candles(symbol_u, timeframe)
    if df is None or getattr(df, "empty", True):
        us_cache.put_us_candles(symbol_u, timeframe, None)
        _fill_provenance(provenance, False)
        return None
    df = _tz_aware(df)
    us_cache.put_us_candles(symbol_u, timeframe, df)
    _fill_provenance(provenance, False)
    if isinstance(lookback_bars, int) and lookback_bars > 0 and len(df) > lookback_bars:
        logger.debug(
            "us scan frame has %d bars, caller slices to %d",
            len(df), lookback_bars,
        )
    return df


__all__ = [
    "US_TIMEFRAMES",
    "UnsupportedTimeframeError",
    "supported_timeframes",
    "is_supported_timeframe",
    "fetch_for_timeframe",
]
