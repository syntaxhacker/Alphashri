"""Snapshot assembly for GET /api/market/snapshot.

One TradingView scan (``api.tv.scan_frame``) per universe. Shaped rows are
cached per ``(universe, scan_window)`` -- the *scan* window, not the requested
response cap -- with a read-time TTL: 5s while the universe's cash session is
live, 60s while it is closed. An expired memory frame serves stale while a
background refresh runs; a live cold miss (no memory frame) blocks on a scan. Hygiene
universes (US) scan one full frame so
local filters can drop OTC/preferred rows before the frame is sliced to the
requested ``limit`` per request. Universes without local hygiene (India)
ceiling-map the requested cap onto a small fixed ladder, bounding upstream TV
scans and cache entries to one per rung; the response is still sliced to the
exact requested cap. F&O/ETF membership sets are hoisted once per process.
A singleflight lock collapses N concurrent misses (or ``force`` requests) into
one TV scan. The last shaped payload is persisted to disk; on a cold start the
disk snapshot is served immediately (``stale: true``) while a background
refresh runs.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import pandas as pd
import requests

from api.tv import (
    INTRADAY_CHANGE_FIELDS,
    TvCookiesUnavailable,
    scan_frame,
    to_tv_ticker,
    tv_name_to_symbol,
)
from api.tv.auth import get_tv_cookies, refresh_tv_cookies
from api.tv.cache import cookies_changed, is_auth_failure
from api.tv.status import tv_feed_status
from api.us_index_members import member_keys_for_us_index, member_symbol_key
from chart_patterns.tags import etf_symbols, fno_symbols
from chart_patterns.universes import get_universe
from config import IST
from trading.week52.math import (
    pct_from_52w_low,
    position_pct_in_52w_range,
    signed_gap_pct_to_52w_high,
)

from .config import (
    ALLOWED_UNIVERSES,
    COLUMNS,
    MAX_LIMIT,
    MAX_SYMBOLS,
    UNIVERSES,
    CapTierSpec,
    UniverseSpec,
)
from .fields import EXTRA_FIELDS

try:
    from api.logo_store import warm_symbol_logoids
except Exception:  # snapshot must stay importable without the logo store

    def warm_symbol_logoids(pairs, db=None):  # type: ignore[no-redef]
        return 0


log = logging.getLogger("market_screen.snapshot")

#: Live TTL 5s (was 30s): at 30s, rebuilds ran ~35s apart and TV price moves took 2-24s to appear; 5s bounds displayed age to ~TTL+scan (~7s) while singleflight keeps load to ~1 scan per window per universe; clamped at 3s.
LIVE_TTL_SECONDS = max(3.0, float(os.getenv("MARKET_SCREEN_LIVE_TTL_SEC", "5")))
#: Closed-market TTL. Prices do not move between sessions, so reuse is free.
OFF_TTL_SECONDS = 60.0
#: Bound the shaped-frame cache defensively. India's scan window is quantized
#: (see FETCH_LIMIT_LADDER) and US uses one full frame, so real usage is far
#: below this cap; it stays as a hard safety bound on memory growth.
MAX_CACHE_ENTRIES = 32

#: India scan-window ladder. The shipped UI always requests the full frame
#: (MARKET_ROW_CAP = 4000), but the API accepts any 1..4000 cap. Ceiling-mapping
#: each request onto a fixed rung bounds TV scans and cache entries to
#: len(FETCH_LIMIT_LADDER) per universe instead of one per client-chosen limit.
#: Rungs are dense at the small end (deliberate caps/tests) and coarse near the
#: full frame: 1/12 -> 50, 51 -> 100, 300 -> 500, 4000 -> 4000.
FETCH_LIMIT_LADDER: tuple[int, ...] = (50, 100, 250, 500, 1000, 2000, MAX_LIMIT)

#: Disk-stale snapshot directory (gitignored experiments data).
_STALE_DIR = Path(__file__).resolve().parents[2] / "experiments" / "data" / "market_screen"
#: Serve a disk snapshot only if it is not older than this (3 days default).
_STALE_MAX_AGE_SEC = float(os.getenv("MARKET_SCREEN_STALE_MAX_AGE_SEC", "259200"))
#: Disk snapshot envelope version. Bumped when the persisted shape changes;
#: files of another version are ignored (and pruned) instead of misread.
_DISK_SCHEMA = 2
#: Hard cap on snapshot files kept in _STALE_DIR (newest win). The universe x
#: ladder product is far below this; it is a safety bound, not a target.
_DISK_MAX_FILES = 64
#: How long a waiter blocks for a singleflight result (seconds).
_SINGLEFLIGHT_WAIT_SEC = 60.0

#: Per-key throttle for ``force=true``. A successful forced scan records its
#: monotonic time under ``(universe, scan_window)``; a follow-up force arriving
#: within this window reuses the freshly cached frame instead of re-scanning.
#: This stops serial forced requests (or varying caps mapped to the same scan
#: bucket) from each launching a full TV scan. Genuine concurrency is still
#: collapsed by the singleflight below, so this only throttles sequential abuse.
#: A live market keeps a 1s window so a manual refresh always reflects the
#: current tape; a closed market can afford the 5s window.
FORCE_COOLDOWN_SEC = 5.0
FORCE_COOLDOWN_LIVE_SEC = 1.0

#: F&O / ETF membership hoisted once per process -- never re-read per row.
_FNO_SYMBOLS: frozenset[str] = fno_symbols()
_ETF_SYMBOLS: frozenset[str] = etf_symbols()

#: US index rows shown beside the US equity scan, in display order:
#: ``(display name, row symbol, lookup aliases)``. Aliases are tried in order
#: against the Upstox global instruments table (``name`` or ``trading_symbol``)
#: so a vendor spelling cannot make a row silently vanish: the S&P record is
#: named ``S&P`` with trading symbol ``^GSPC``, not ``S&P 500``. The first
#: alias of each row is the vendor symbol. ``US 30`` resolves to the Dow cash
#: index (``^DJI``) -- the same instrument its TradingView fallback shows --
#: not the vendor's ``DOW FUTURES`` record. ``IXIX`` is labelled "US Tech 100"
#: by the vendor but tracks the NASDAQ COMPOSITE (see global_instruments), so
#: its row is named for the composite and never presented as the Nasdaq-100.
US_INDEX_ROWS: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("Dow Jones", "DJI", ("^DJI", "DOW JONES")),
    ("S&P 500", "SPX", ("^GSPC", "S&P 500", "SPX", "S&P")),
    ("NASDAQ COMPOSITE", "IXIC", ("IXIX", "NASDAQ COMPOSITE", "US Tech 100")),
    ("US 30", "US30", ("^DJI", "US 30")),
)

#: Existing-source (TradingView) ticker per US index row, used only when the
#: Upstox global source fails. TV serves one Dow series, so ``Dow Jones`` and
#: ``US 30`` share it rather than inventing a second level.
_TV_US_INDEX_TICKERS: dict[str, str] = {
    "Dow Jones": "TVC:DJI",
    "S&P 500": "TVC:SPX",
    # The composite, matching the IXIX identity -- not TVC:NDX.
    "NASDAQ COMPOSITE": "TVC:IXIC",
    "US 30": "TVC:DJI",
}

#: Honest source labels carried by every index row.
INDEX_SOURCE_UPSTOX = "upstox_global"
INDEX_SOURCE_TRADINGVIEW = "tradingview"

class _BoundedCache(dict):
    """LRU dict: insertion order is recency, oldest entry is evicted at the cap.

    A dict subclass keeps every existing read/write site unchanged; keys and
    values are stored verbatim. Touched reads move an entry to the newest end.
    """

    def _touch(self, key: tuple[str, int]) -> None:
        value = super().pop(key)
        super().__setitem__(key, value)

    def __setitem__(self, key: tuple[str, int], value: dict[str, Any]) -> None:
        if key in self:
            self._touch(key)
        elif len(self) >= MAX_CACHE_ENTRIES:
            super().__delitem__(next(iter(self)))
        super().__setitem__(key, value)

    def __getitem__(self, key: tuple[str, int]) -> dict[str, Any]:
        value = super().__getitem__(key)
        self._touch(key)
        return value

    def get(self, key: tuple[str, int], default=None):
        if key not in self:
            return default
        value = super().get(key)
        self._touch(key)
        return value


#: ``(universe, scan_window) -> {"stored_at", "expires_at", "as_of", "update_mode", "rows"}``
#: Shaped rows for the whole scan window (bucket); the response cap is applied
#: per request, so one bucket frame serves every limit mapped to that bucket.
_cache: dict[tuple[str, int], dict[str, Any]] = _BoundedCache()
_cache_lock = threading.RLock()

#: singleflight: ``(universe, scan_window) -> {"event", "stored_at", "as_of", "update_mode", "rows", "exc"}``
_inflight: dict[tuple[str, int], dict[str, Any]] = {}
_inflight_lock = threading.Lock()

#: ``(universe, scan_window) -> monotonic time of the last successful forced scan``
_force_last_at: dict[tuple[str, int], float] = {}
_force_lock = threading.Lock()

#: Bounds concurrent scan+shape+aggregate computes across *distinct* cache
#: keys. Singleflight already collapses same-key computes, but concurrent
#: force/universe/rung requests each materialize a full shaped frame plus
#: aggregates and a disk payload at once (CPU/GIL/memory spike that starved
#: the event loop in the 2026-12-11 wedge). Two in flight keeps the spike
#: bounded while sequential singleflight waiters still share one result.
_compute_semaphore = threading.BoundedSemaphore(2)


# --------------------------------------------------------------------------- #
# Session liveness and read-time freshness
# --------------------------------------------------------------------------- #

def _universe_is_live(universe: str) -> bool:
    """Whether ``universe``'s cash session is open right now.

    The session predicate is chosen by the descriptor's ``tv_market``, never by
    the universe name. Imports are local so this module stays importable when a
    provider is missing (and so tests can swap the predicates), and every
    failure fails safe to the closed-market TTL: a wrong "live" answer would
    multiply TradingView scans.
    """
    spec = UNIVERSES.get(universe)
    if spec is None:
        return False
    try:
        if spec.tv_market == "india":
            from trading.utils import is_market_open

            return bool(is_market_open())
        if spec.tv_market == "america":
            from market_data.providers.sessions import is_us_open

            return bool(is_us_open())
    except Exception:
        return False
    return False


def _ttl_seconds(universe: str) -> float:
    """Freshness window for a cached frame, evaluated at request time."""
    return LIVE_TTL_SECONDS if _universe_is_live(universe) else OFF_TTL_SECONDS


def _is_fresh(entry: dict[str, Any], universe: str, now: float) -> bool:
    """Read-time freshness rule: ``now < stored_at + _ttl_seconds(universe)``.

    The stored ``expires_at`` is diagnostic only. An entry cached shortly
    before the open carries a ~60s ``expires_at``; once the session is live it
    must expire on the 5s window instead of staying fresh for that whole
    minute.
    """
    return now < entry["stored_at"] + _ttl_seconds(universe)


# --------------------------------------------------------------------------- #
# Force cooldown: throttle serial forced scans without touching the cache TTL
# --------------------------------------------------------------------------- #

def _force_in_cooldown(key: tuple[str, int], now_mono: float, universe: str) -> bool:
    """Whether a forced scan for ``key`` finished within the cooldown window."""
    cooldown = (
        FORCE_COOLDOWN_LIVE_SEC
        if _universe_is_live(universe)
        else FORCE_COOLDOWN_SEC
    )
    with _force_lock:
        last = _force_last_at.get(key)
    return last is not None and (now_mono - last) < cooldown


def _note_force_scan(key: tuple[str, int], now_mono: float) -> None:
    """Record the monotonic time of a successful forced scan for ``key``."""
    with _force_lock:
        _force_last_at[key] = now_mono


def _num(value: Any) -> float | None:
    """Coerce to float, yielding ``None`` (JSON null) for missing/NaN/inf."""
    if value is None:
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(f) or math.isinf(f):
        return None
    return f


def _finite_num(value: Any) -> float | None:
    """Finite float or ``None``; booleans are flags, never numeric readings."""
    if isinstance(value, bool):
        return None
    return _num(value)


def _text(value: Any) -> str | None:
    """Text column from pandas, where a missing cell is float('nan')."""
    if value is None:
        return None
    if isinstance(value, float) and math.isnan(value):
        return None
    return str(value)


def _has_local_hygiene(spec: UniverseSpec) -> bool:
    """Whether the spec drops rows locally after the TV scan (US and slices)."""
    return (
        spec.us_index_id is not None
        or spec.allowed_exchanges is not None
        or spec.require_stock_type
        or spec.exclude_symbol_pattern is not None
        or spec.exclude_name_pattern is not None
    )


def _scan_window(universe: str, limit: int) -> int:
    """Scan/cache window (bucket) for a universe and a requested response cap.

    Two explicit paths:

    * Hygiene universes (US) always scan the full frame. Local filters drop
      OTC/preferred rows *after* the scan, so fetching only ``limit`` rows could
      under-fill the response. One full frame therefore serves every cap.
    * Universes without local hygiene (India) ceiling-map the cap onto
      ``FETCH_LIMIT_LADDER``. A small cap still gets a small scan, but a client
      can only create one scan/cache entry per rung -- not one per value in
      1..4000. The exact requested cap is applied in ``_envelope``.
    """
    if _has_local_hygiene(UNIVERSES[universe]):
        return MAX_LIMIT
    return next(
        (rung for rung in FETCH_LIMIT_LADDER if rung >= limit),
        FETCH_LIMIT_LADDER[-1],  # defensive clamp for direct callers above MAX_LIMIT
    )


def _resolve_index_members(
    universe: str, spec: UniverseSpec
) -> frozenset[str] | None:
    """Membership keys for a US index slice, or None for a plain universe.

    A missing index id or unreadable membership data raises ``ValueError`` --
    the same error class as an unknown universe, which the router turns into a
    400. The snapshot must never claim a universe whose membership it cannot
    resolve, and it must never turn that into a 500.
    """
    if not spec.us_index_id:
        return None
    members = member_keys_for_us_index(spec.us_index_id)
    if members is None:
        raise ValueError(
            f"universe '{universe}' is unavailable: US index membership "
            f"'{spec.us_index_id}' could not be resolved"
        )
    return members


def _apply_frame_filters(
    df: pd.DataFrame,
    spec: UniverseSpec,
    members: frozenset[str] | None = None,
) -> pd.DataFrame:
    """Apply the spec's local hygiene (US: listed stocks only).

    The server-side filters are mirrored here so the guarantee holds even when
    the scanner returns extra rows (and for mocked frames). ``members`` is the
    resolved US index membership: the same row-predicate stage as hygiene, so
    every later step (shaping, facets, aggregates, tiers, pagination) sees only
    the member rows.
    """
    if df.empty or not _has_local_hygiene(spec):
        return df
    keep = pd.Series(True, index=df.index)
    if spec.allowed_exchanges is not None and "exchange" in df.columns:
        keep &= df["exchange"].astype(str).str.upper().isin(spec.allowed_exchanges)
    # A US index is the authority on its constituents: ADRs (type "dr") are
    # real members (ASML, ARM, PDD in the Nasdaq-100), so the stock-only
    # hygiene must not trim an index slice.
    if spec.require_stock_type and spec.us_index_id is None and "type" in df.columns:
        keep &= df["type"].astype(str).str.lower().eq("stock")
    if spec.exclude_symbol_pattern and "name" in df.columns:
        keep &= ~df["name"].astype(str).str.contains(
            spec.exclude_symbol_pattern, case=False, regex=True, na=False
        )
    if spec.exclude_name_pattern and "description" in df.columns:
        keep &= ~df["description"].astype(str).str.contains(
            spec.exclude_name_pattern, case=False, regex=True, na=False
        )
    if members is not None:
        # A frame without the ticker column cannot be proven to be the index,
        # so it contributes no rows rather than silently returning all of US.
        if "name" in df.columns:
            # Strip the exchange prefix with the same normaliser shaping uses,
            # then compare on the separator-free membership key.
            keep &= (
                df["name"].map(tv_name_to_symbol).map(member_symbol_key).isin(members)
            )
        else:
            keep &= False
    return df.loc[keep].reset_index(drop=True)


def _fetch_frame(universe: str, limit: int) -> pd.DataFrame:
    """Run the single TV scan described by ``UNIVERSES[universe]``."""
    spec = UNIVERSES[universe]
    if spec.tickers:
        tickers = [to_tv_ticker(symbol) for symbol in get_universe(universe)]
        return scan_frame(
            spec.tv_market,
            columns=list(spec.columns),
            tickers=tickers,
            limit=limit,
        )
    # Resolve membership before the scan: an unavailable index must not burn a
    # TradingView call.
    members = _resolve_index_members(universe, spec)
    df = scan_frame(
        spec.tv_market,
        columns=list(spec.columns),
        filters=list(spec.server_filters),
        sort="market_cap_basic",
        order="desc",
        limit=limit,
    )
    return _apply_frame_filters(df, spec, members)


def _frame_update_mode(df: pd.DataFrame) -> str | None:
    """``update_mode`` derived from the surfaced (post-filter) frame.

    Unique non-null modes in ``df``: none -> ``None``; one -> that value
    (all-streaming therefore reports ``"streaming"``); genuinely mixed ->
    ``",".join(sorted(modes))``. Deriving post-filter keeps rows dropped by
    local hygiene (e.g. OTC ``delayed_streaming_900`` on the US universe)
    from poisoning the reported mode or triggering a heal retry.
    """
    try:
        if not len(df) or "update_mode" not in df.columns:
            return None
        modes = sorted(
            {str(value) for value in df["update_mode"].dropna().unique().tolist()}
        )
    except Exception:
        return None
    if not modes:
        return None
    if len(modes) == 1:
        return modes[0]
    return ",".join(modes)


def _is_delayed(mode: str | None) -> bool:
    return isinstance(mode, str) and mode.startswith("delayed")


def _fetch_frame_with_heal(universe: str, limit: int):
    """One TV scan with the single-owner self-heal policy from api.tv.cache.

    A 401/403 that the transport already retried (``_tv_auth_retried``) is
    surfaced, never refreshed and retried a second time here. A delayed feed
    only rescans when a cookie refresh actually changed the jar, so an
    unchanged jar cannot spend a second upstream scan. When the feed is
    already streaming there is no extra request -- cookies are never touched.
    """
    try:
        df = _fetch_frame(universe, limit)
    except requests.HTTPError as exc:
        if not is_auth_failure(exc) or getattr(exc, "_tv_auth_retried", False):
            raise
        refresh_tv_cookies()  # self-heal: re-extract cookies
        df = _fetch_frame(universe, limit)  # retry once
    # Surfaced (post-filter) frame wins; the global feed status is only a
    # fallback when the frame carries no mode (e.g. empty/no column).
    update_mode = _frame_update_mode(df) or tv_feed_status().get("mode")
    if _is_delayed(update_mode):
        before = get_tv_cookies()
        after = refresh_tv_cookies()  # self-heal: try to regain streaming mode
        if cookies_changed(before, after):
            df = _fetch_frame(universe, limit)  # retry once
            update_mode = _frame_update_mode(df) or tv_feed_status().get("mode")
    return df, update_mode


# --------------------------------------------------------------------------- #
# US index quotes: Upstox global preferred, TradingView fallback
# --------------------------------------------------------------------------- #
#
# The index rows are metadata beside the US equity scan, not members of it:
# they are index instruments with no market cap or fundamentals, so they live
# in the envelope's ``indices`` list instead of polluting the screener rows,
# filters and breadth aggregates. Each row carries its own ``source`` and
# ``latency_seconds`` -- the envelope's ``as_of``/``update_mode`` describe the
# stock frame only. Global index quotes carry the vendor-advertised feed
# delay (20 s for the US indices, 120 s for GIFT NIFTY) and are never
# labelled live.

_QUOTE_PRICE_FIELDS = ("last_price", "ltp", "last", "price", "close")
_QUOTE_CHANGE_PCT_FIELDS = (
    "change_pct", "pct_change", "percent_change", "change_percent", "change",
)
_QUOTE_CHANGE_POINT_FIELDS = ("net_change", "change_points", "points_change")
_QUOTE_PREV_CLOSE_FIELDS = ("prev_close", "previous_close")
_QUOTE_AS_OF_FIELDS = (
    "as_of", "timestamp", "ts", "last_trade_time", "updated_at", "time",
)
_QUOTE_LATENCY_FIELDS = ("latency_seconds", "latency", "delay_seconds", "delay")
_QUOTE_IDENTITY_FIELDS = (
    "instrument_key", "instrument_token", "key", "symbol", "ticker",
)


def _first_present(mapping: Any, fields: tuple[str, ...]) -> Any:
    """First non-None value among ``fields`` in a quote mapping."""
    if not isinstance(mapping, dict):
        return None
    for field in fields:
        value = mapping.get(field)
        if value is not None:
            return value
    return None


def _iso_timestamp(value: Any) -> str | None:
    """ISO-8601 IST stamp for a quote timestamp, or None when unusable.

    Accepts ISO text, a ``datetime`` or an epoch number (seconds or
    milliseconds). Text that is not ISO is returned verbatim -- it is still the
    source's own stamp, and dropping it would be less honest than keeping it.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        stamp = value
    elif isinstance(value, (int, float)):
        seconds = float(value)
        if abs(seconds) > 1e12:  # epoch milliseconds
            seconds /= 1000.0
        if not math.isfinite(seconds) or seconds <= 0:
            return None
        stamp = datetime.fromtimestamp(seconds, tz=IST)
    else:
        text = str(value).strip()
        if not text:
            return None
        try:
            stamp = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return text
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=IST)
    return stamp.astimezone(IST).isoformat()


def _default_global_latency_seconds() -> float:
    """Provider's conservative delay for a record with no parseable latency."""
    try:
        from market_data.providers.upstox_global import DEFAULT_LATENCY_SECONDS

        return float(DEFAULT_LATENCY_SECONDS)
    except Exception:
        return 120.0


def _record_latency_seconds(record: Any) -> float | None:
    """Vendor-advertised feed delay from a global instruments record.

    Parsed by the provider's own ``parse_latency_seconds`` ("20 Seconds",
    "120 Seconds", ...) so the instruments table stays the single source of
    the delay. None when the record or parser is unavailable.
    """
    if not isinstance(record, dict):
        return None
    try:
        from market_data.providers.upstox_global import parse_latency_seconds

        return parse_latency_seconds(record.get("latency"))
    except Exception:
        return None


def _global_latency_seconds(quote: Any, record: Any = None) -> float:
    """Feed delay for a global row, never a floor and never "live".

    The instruments record is the single source of the advertised delay
    (US indices 20 s, GIFT NIFTY 120 s); the quote envelope is only read when
    the record carries no parseable latency, and an unknown feed falls back to
    the provider's conservative default. There is no minimum: a 20 s feed
    reports 20 s.
    """
    reported = _record_latency_seconds(record)
    if reported is None:
        reported = _num(_first_present(quote, _QUOTE_LATENCY_FIELDS))
    if reported is None:
        reported = _default_global_latency_seconds()
    return round(max(0.0, float(reported)), 3)


def _quote_payload(quote: Any) -> Any:
    """Unwrap the provider envelope to the per-instrument payload.

    ``fetch_global_quotes`` returns ``{source, latency_seconds, as_of,
    quote: {...}}`` per key, with last_price/ohlc/volume/timestamp nested
    under ``quote``; flat payloads carry those fields directly. Both shapes
    are tolerated: the envelope's metadata (outer) wins over the nested copy,
    so the provider-declared latency/as_of are never shadowed by a stale
    inner field. Non-dict payloads pass through unchanged.
    """
    if not isinstance(quote, dict):
        return quote
    inner = quote.get("quote")
    if not isinstance(inner, dict):
        return quote
    merged = dict(inner)
    merged.update({key: value for key, value in quote.items() if key != "quote"})
    return merged


def _global_quote_row(
    name: str,
    symbol: str,
    quote: Any,
    fetched_at: str,
    record: Any = None,
) -> dict[str, Any] | None:
    """One US index row from an Upstox global quote (None when unusable).

    A row without a positive level is dropped rather than shipped as a
    placeholder. Enveloped and flat provider payloads both read through
    ``_quote_payload``. ``latency_seconds`` is the vendor-advertised delay
    (the instruments ``record``, then the quote envelope, then the provider
    default) and ``delayed`` is always true, so a global index can never
    render as live. ``as_of`` is the source stamp when the payload carries
    one, else the fetch time, with the declared latency telling a consumer
    how old the level may be.
    """
    if isinstance(quote, (int, float)) and not isinstance(quote, bool):
        quote = {"last_price": quote}
    quote = _quote_payload(quote)
    price = _num(_first_present(quote, _QUOTE_PRICE_FIELDS))
    if price is None or price <= 0:
        return None
    change = _num(_first_present(quote, _QUOTE_CHANGE_PCT_FIELDS))
    if change is None:
        points = _num(_first_present(quote, _QUOTE_CHANGE_POINT_FIELDS))
        previous = price - points if points is not None else None
        if previous is None:
            ohlc = quote.get("ohlc") if isinstance(quote, dict) else None
            previous = _num(_first_present(ohlc, _QUOTE_PREV_CLOSE_FIELDS + ("close",)))
        if points is not None and previous:
            change = points / previous * 100
        elif previous:
            change = (price / previous - 1) * 100
    as_of = _iso_timestamp(_first_present(quote, _QUOTE_AS_OF_FIELDS)) or fetched_at
    latency = _global_latency_seconds(quote, record)
    return {
        "symbol": symbol,
        "name": name,
        "kind": "index",
        "currency": "USD",
        "close": price,
        "change": change,
        "source": INDEX_SOURCE_UPSTOX,
        "as_of": as_of,
        "latency_seconds": latency,
        "delayed": True,
    }


def _quotes_by_key(quotes: Any, keys: list[str]) -> dict[str, Any]:
    """Normalize a provider payload to ``{instrument key: quote}``.

    Accepted shapes: a mapping keyed by instrument key, a list of quote dicts
    carrying an identity field, or a positional list matching ``keys``. Any
    other shape yields ``{}`` so the caller falls back instead of guessing.
    """
    if isinstance(quotes, dict):
        return {key: quotes[key] for key in keys if key in quotes}
    if isinstance(quotes, (list, tuple)):
        by_key: dict[str, Any] = {}
        leftovers: list[Any] = []
        for item in quotes:
            ident = _first_present(item, _QUOTE_IDENTITY_FIELDS)
            if ident is not None and str(ident) in keys:
                by_key[str(ident)] = item
            else:
                leftovers.append(item)
        for key, item in zip([k for k in keys if k not in by_key], leftovers):
            by_key[key] = item
        return by_key
    return {}


def _global_instrument_lookups():
    """Lazy ``(key lookup, record lookup)`` from ``market_data.global_instruments``.

    Either may be None when the module (or that name) is absent: the source is
    optional and the caller must fall back rather than fail.
    """
    try:
        import market_data.global_instruments as global_instruments
    except Exception:
        return None, None
    return (
        getattr(global_instruments, "global_instrument_key", None),
        getattr(global_instruments, "global_instrument", None),
    )


def _resolve_index_instrument(
    aliases: tuple[str, ...],
) -> tuple[str | None, dict[str, Any] | None]:
    """Resolve one index row to ``(instrument key, instruments record)``.

    Aliases are tried in order, so the vendor symbol wins over a display
    spelling. A key-only table still resolves (the record stays None) and a
    record-only table still resolves (the key is read from the record), so one
    missing lookup cannot drop the row.
    """
    key_fn, record_fn = _global_instrument_lookups()
    if key_fn is None and record_fn is None:
        return None, None
    for alias in aliases:
        key = None
        record = None
        if key_fn is not None:
            try:
                key = key_fn(alias)
            except Exception:
                key = None
        if record_fn is not None:
            try:
                record = record_fn(alias)
            except Exception:
                record = None
        if key or record:
            if not key and isinstance(record, dict):
                key = record.get("instrument_key")
            return (
                str(key) if key else None,
                dict(record) if isinstance(record, dict) else None,
            )
    return None, None


def _upstox_global_index_rows(fetched_at: str) -> list[dict[str, Any]]:
    """US index rows from Upstox global quotes; ``[]`` when the source fails.

    Imports are local on purpose: the provider lives in ``market_data``
    (which pulls the Upstox client) and this module must stay importable when
    it is absent. Every failure -- missing module, unknown instrument,
    transport error, empty payload -- returns ``[]`` so the caller can fall
    back to the existing TradingView source. Rows are keyed by vendor symbol
    through ``US_INDEX_ROWS`` aliases, and each row carries the latency of its
    own instruments record.
    """
    try:
        from market_data.providers.upstox_global import fetch_global_quotes
    except Exception as exc:  # provider not installed: fall back
        log.debug("upstox global index source unavailable: %s", exc)
        return []

    resolved: dict[str, tuple[str, dict[str, Any] | None]] = {}
    for name, _symbol, aliases in US_INDEX_ROWS:
        key, record = _resolve_index_instrument(aliases)
        if key:
            resolved[name] = (key, record)
    if not resolved:
        return []

    keys = list(dict.fromkeys(key for key, _record in resolved.values()))
    try:
        quotes = fetch_global_quotes(keys)
    except Exception as exc:
        log.warning("upstox global index quote fetch failed: %s", exc)
        return []

    by_key = _quotes_by_key(quotes, keys)
    rows: list[dict[str, Any]] = []
    for name, symbol, _aliases in US_INDEX_ROWS:
        key, record = resolved.get(name, (None, None))
        if key is None:
            continue
        quote = by_key.get(key)
        if quote is None and isinstance(quotes, dict):
            quote = quotes.get(name)  # provider keyed by display name
        row = _global_quote_row(name, symbol, quote, fetched_at, record)
        if row is not None:
            rows.append(row)
    return rows


def _latency_from_update_mode(mode: Any) -> int | None:
    """Seconds of delay declared by a TV ``update_mode``, or None if unknown.

    ``streaming`` is 0 and ``delayed_streaming_900`` is 900. A bare ``delayed``
    says nothing about the amount, so it stays None rather than guessing.
    """
    if not isinstance(mode, str) or not mode:
        return None
    if mode == "streaming":
        return 0
    if mode.startswith("delayed"):
        match = re.search(r"(\d+)", mode)
        if match:
            return int(match.group(1))
    return None


def _tv_us_index_rows(fetched_at: str) -> list[dict[str, Any]]:
    """US index rows from the existing TradingView source (the fallback).

    One america scan over the index tickers with only the quote columns. Rows
    are matched by TV ticker; a ticker TV does not serve contributes no row.
    ``latency_seconds`` comes from the row's ``update_mode`` and is None when
    TV does not declare it -- never silently 0 -- with ``delayed`` staying
    true for an unknown mode.
    """
    tickers = list(dict.fromkeys(_TV_US_INDEX_TICKERS.values()))
    try:
        df = scan_frame(
            "america",
            columns=["name", "close", "change", "update_mode"],
            tickers=tickers,
            limit=len(tickers),
        )
    except Exception as exc:
        log.warning("US index fallback scan failed: %s", exc)
        return []
    try:
        records = df.to_dict("records") if df is not None else []
    except Exception:
        records = []
    by_ticker = {
        str(raw.get("name")): raw for raw in records if isinstance(raw, dict)
    }
    rows: list[dict[str, Any]] = []
    for name, symbol, _aliases in US_INDEX_ROWS:
        raw = by_ticker.get(_TV_US_INDEX_TICKERS[name])
        if raw is None:
            continue
        price = _num(raw.get("close"))
        if price is None or price <= 0:
            continue
        latency = _latency_from_update_mode(raw.get("update_mode"))
        rows.append(
            {
                "symbol": symbol,
                "name": name,
                "kind": "index",
                "currency": "USD",
                "close": price,
                "change": _num(raw.get("change")),
                "source": INDEX_SOURCE_TRADINGVIEW,
                "as_of": fetched_at,
                "latency_seconds": latency,
                "delayed": latency is None or latency > 0,
            }
        )
    return rows


#: Cache the rows for the US index feed's advertised delay: refetching a
#: 20 s-delayed quote faster only adds upstream load. The delay is still
#: declared per row, so a slower instrument (GIFT NIFTY, 120 s) stays honest.
_INDEX_CACHE_TTL_SEC = 20.0
_index_cache: dict[str, Any] = {"stored_at": 0.0, "rows": []}
_index_lock = threading.Lock()


def _us_index_rows() -> list[dict[str, Any]]:
    """US index quote rows: Upstox global preferred, TradingView per row.

    Each row prefers its Upstox quote and falls back to the existing
    TradingView source independently, so one unresolved vendor symbol cannot
    silently drop a row while the others stay on Upstox. Every row states its
    ``source``, ``as_of`` and ``latency_seconds``; global rows always carry
    ``delayed: true`` and are never labelled live. Results (including a total
    failure) are cached for ``_INDEX_CACHE_TTL_SEC`` so a 2 s client poll
    cannot hammer either source.
    """
    now = time.time()
    with _index_lock:
        if now - float(_index_cache["stored_at"]) < _INDEX_CACHE_TTL_SEC:
            return [dict(row) for row in _index_cache["rows"]]
    fetched_at = datetime.now(IST).isoformat()
    rows_by_name: dict[str, dict[str, Any]] = {}
    for row in _upstox_global_index_rows(fetched_at):
        rows_by_name.setdefault(row["name"], row)
    if len(rows_by_name) < len(US_INDEX_ROWS):
        for row in _tv_us_index_rows(fetched_at):
            rows_by_name.setdefault(row["name"], row)  # per-row fallback
    rows = [
        rows_by_name[name]
        for name, _symbol, _aliases in US_INDEX_ROWS
        if name in rows_by_name
    ]
    with _index_lock:
        _index_cache["stored_at"] = time.time()
        _index_cache["rows"] = rows
    return [dict(row) for row in rows]


def _absolute_tier(mcap: float | None, cap: CapTierSpec) -> str:
    """Absolute-cap tier from the spec's thresholds (native cap in billions)."""
    if mcap is None:
        return cap.fallback
    billions = mcap / 1e9
    for minimum, tier in cap.absolute:
        if billions >= minimum:
            return tier
    return cap.fallback


def _cap_tiers(rows: list[dict[str, Any]], spec: UniverseSpec) -> dict[int, str]:
    """Map each row index to a cap tier using the universe's spec.

    Rank mode sorts within the returned universe (India); absolute mode uses
    USD thresholds (US).
    """
    cap = spec.cap_tiers
    if cap.mode == "absolute":
        return {
            index: _absolute_tier(_num(row.get("market_cap_basic")), cap)
            for index, row in enumerate(rows)
        }
    ranked = sorted(
        ((index, _num(row.get("market_cap_basic")))
         for index, row in enumerate(rows)),
        key=lambda item: item[1] if item[1] is not None else -1.0,
        reverse=True,
    )
    tier_by_index: dict[int, str] = {}
    for rank, (index, mcap) in enumerate(ranked, start=1):
        tier = cap.fallback
        if mcap is not None:
            for max_rank, name in cap.ranks:
                if rank <= max_rank:
                    tier = name
                    break
        tier_by_index[index] = tier
    return tier_by_index


def _peer_input_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Adapt raw snapshot rows to the TV field spellings ``peer_medians`` reads.

    Field-name translation only — bucketing, distributions, coverage and
    ranks all stay in ``api.value_scan.scoring``. The one real rename:
    this scan selects ``return_on_equity`` while the value engine reads
    ``return_on_equity_fq``; either spelling (``_fq`` wins) feeds the same
    canonical ``roe`` candidate.
    """
    return [
        {
            "sector": raw.get("sector"),
            "price_earnings_ttm": raw.get("price_earnings_ttm"),
            "price_sales_ratio": raw.get("price_sales_ratio"),
            "price_book_fq": raw.get("price_book_fq"),
            "return_on_equity_fq": raw.get("return_on_equity_fq", raw.get("return_on_equity")),
            "free_cash_flow_ttm": raw.get("free_cash_flow_ttm"),
            "market_cap_basic": raw.get("market_cap_basic"),
            "total_revenue_yoy_growth_ttm": raw.get("total_revenue_yoy_growth_ttm"),
            "earnings_per_share_diluted_yoy_growth_ttm": raw.get(
                "earnings_per_share_diluted_yoy_growth_ttm"
            ),
            "debt_to_equity_fq": raw.get("debt_to_equity_fq"),
            "gross_margin_ttm": raw.get("gross_margin_ttm"),
            "operating_margin_ttm": raw.get("operating_margin_ttm"),
            "close": raw.get("close"),
            "price_52_week_high": raw.get("price_52_week_high"),
        }
        for raw in rows
    ]


def _shape_rows(rows: list[dict[str, Any]], *, universe: str = "all_equity") -> list[dict[str, Any]]:
    """Shape raw scanner rows into the one-page screener contract.

    All per-universe choices (currency, cap units/tiers, F&O/ETF flags) come
    from the registry; this function only assembles the shared field set.
    """
    # Local import, like _universe_is_live: api.value_scan's package init
    # pulls its router (redis cache, TV source), and this module must stay
    # importable without that chain. Ranks are computed ONCE over the full
    # pre-gate frame by the canonical value_scan helpers (peer_medians
    # distributions + _percentiles + sector_bucket alias-merge); the ship
    # shape is flat snapshot-style fields pct_<metric>/pct_avail_<metric>.
    from api.value_scan.scoring import (
        MIN_METRIC_COVERAGE,
        _COV_KEY,
        _DIST_METRICS,
        _fcf_yield_from,
        _off_52w_high_from,
        _percentiles,
        peer_medians,
        sector_bucket,
    )

    spec = UNIVERSES[universe]
    tier_by_index = _cap_tiers(rows, spec)
    peers = peer_medians(_peer_input_rows(rows))
    coverage_all = peers.get(_COV_KEY) or {}
    shaped: list[dict[str, Any]] = []
    for index, raw in enumerate(rows):
        symbol = tv_name_to_symbol(raw.get("name")) or None
        sym = (symbol or "").upper()
        mcap = _num(raw.get("market_cap_basic"))
        close = _num(raw.get("close"))
        low = _num(raw.get("price_52_week_low"))
        high = _num(raw.get("price_52_week_high"))
        pos_52w: float | None = None
        if close is not None and low is not None and high is not None and high != low:
            pos_52w = position_pct_in_52w_range(low, high, close)
        # Mover-preset ratios use the canonical signed/range variants (same as
        # dashboard), not the high-denominator gap: the "hair above/below"
        # tolerance belongs to the preset filter, not here. `_num` guarantees
        # finite operands; the divisor guards rule out inf/NaN.
        to_52w_high_pct = (
            signed_gap_pct_to_52w_high(high, close)
            if close is not None and high is not None and high > 0
            else None
        )
        from_52w_low_pct = (
            pct_from_52w_low(low, close)
            if close is not None and low is not None and low > 0
            else None
        )
        day_high = _num(raw.get("high"))
        day_low = _num(raw.get("low"))
        atr = _num(raw.get("ATR"))
        range_vs_atr = (
            (day_high - day_low) / atr
            if atr is not None and atr > 0
            and day_high is not None and day_low is not None
            else None
        )
        fcf = _num(raw.get("free_cash_flow_ttm"))
        # Ship the ratio, not two raw numbers. Mirror
        # value_scan._fcf_yield_from guards (minus its x100): valid iff
        # fcf present and mcap > 0, so true-zero FCF ships 0.0 (not a dash)
        # and negative FCF keeps its negative ratio.
        fcf_yield = (
            fcf / mcap
            if fcf is not None and mcap is not None and mcap > 0
            else None
        )
        # Percentile inputs, parsed once and reused by the row below.
        pe_ratio = _num(raw.get("price_earnings_ttm"))
        ps_ratio = _num(raw.get("price_sales_ratio"))
        pb_ratio = _num(raw.get("price_book_fq"))
        roe = _num(raw.get("return_on_equity"))
        debt_to_equity = _num(raw.get("debt_to_equity_fq"))
        rev_yoy = _num(raw.get("total_revenue_yoy_growth_ttm"))
        eps_yoy = _num(raw.get("earnings_per_share_diluted_yoy_growth_ttm"))
        # Canonical value_scan derivations for the rank inputs (FCF yield in
        # percent, off-52W-high in ratio form) — ranks come from scoring.py,
        # not from a re-derivation here. Avail mirrors score_row.available():
        # an absent coverage rate means "assume usable"; a present rate
        # below MIN_METRIC_COVERAGE makes the metric unavailable (gate
        # skipped server-side in value_scan, and by the Market rail).
        pct_bucket = sector_bucket(raw.get("sector"))
        pct = _percentiles(
            {
                "pe": pe_ratio,
                "ps": ps_ratio,
                "pb": pb_ratio,
                "roe": roe,
                "fcf_yield": _fcf_yield_from(fcf, mcap),
                "rev_yoy": rev_yoy,
                "eps_yoy": eps_yoy,
                "de": debt_to_equity,
                "off_52w_high": _off_52w_high_from(close, high),
            },
            peers,
            pct_bucket,
        )
        bucket_coverage = coverage_all.get(pct_bucket) or {}
        pct_avail = {
            metric: (
                bucket_coverage.get(metric) is None
                or bucket_coverage[metric] >= MIN_METRIC_COVERAGE
            )
            for metric in _DIST_METRICS
        }
        mcap_fields = {
            field: (mcap / scale) if (mcap is not None and scale is not None) else None
            for field, scale in spec.mcap_outputs
        }
        is_etf = (sym in _ETF_SYMBOLS) if spec.use_nse_tags else False
        non_equity_tier = spec.cap_tiers.non_equity_tier
        # An ETF has AUM, not a market cap; ranking it by size would label every
        # fund a micro-cap company and make the rail's Micro filter lie.
        cap_tier = (
            non_equity_tier
            if is_etf and non_equity_tier is not None
            else tier_by_index.get(index, spec.cap_tiers.fallback)
        )
        sma20 = _num(raw.get("SMA20"))
        sma50 = _num(raw.get("SMA50"))
        sma200 = _num(raw.get("SMA200"))
        above_sma20 = (
            close > sma20 if close is not None and sma20 is not None else None
        )
        above_sma50 = (
            close > sma50 if close is not None and sma50 is not None else None
        )
        above_sma200 = (
            close > sma200 if close is not None and sma200 is not None else None
        )
        sma_count = sum(
            1 for flag in (above_sma20, above_sma50, above_sma200) if flag is True
        )
        raw_logoid = raw.get("logoid")
        logoid = _text(raw_logoid) if isinstance(raw_logoid, str) else None
        row = {
            "symbol": symbol,
            "logoid": logoid,
            "name": _text(raw.get("description")),
            "sector": _text(raw.get("sector")),
            "exchange": _text(raw.get("exchange")),
            "close": close,
            "change": _num(raw.get("change")),
            # TradingView intraday deltas. They are null on fields/markets TV
            # has no intraday coverage for, so the UI must render a dash.
            "change_1m": _num(raw.get(INTRADAY_CHANGE_FIELDS["1m"])),
            "change_5m": _num(raw.get(INTRADAY_CHANGE_FIELDS["5m"])),
            "relative_volume": _num(raw.get("relative_volume_10d_calc")),
            **mcap_fields,
            "cap_tier": cap_tier,
            "rsi": _num(raw.get("RSI")),
            "adx": _num(raw.get("ADX")),
            "sma20": sma20,
            "sma50": sma50,
            "sma200": sma200,
            "above_sma20": above_sma20,
            "above_sma50": above_sma50,
            "above_sma200": above_sma200,
            "sma_count": sma_count,
            "perf_w": _num(raw.get("Perf.W")),
            "perf_1m": _num(raw.get("Perf.1M")),
            **{key: _num(raw.get(tv)) for key, tv in EXTRA_FIELDS.items()},
            "high_52w": high,
            "low_52w": low,
            "pos_52w": pos_52w,
            # Mover-preset inputs + derived ratios (one scan serves both views).
            "volume": _num(raw.get("volume")),
            "avg_volume": _num(raw.get("average_volume_10d_calc")),
            "gap": _num(raw.get("gap")),
            "atr": atr,
            "high": day_high,
            "low": day_low,
            "value_traded": _num(raw.get("Value.Traded")),
            "to_52w_high_pct": to_52w_high_pct,
            "from_52w_low_pct": from_52w_low_pct,
            "range_vs_atr": range_vs_atr,
            # Fundamentals for the treemap's metric selector; None when TV
            # has no coverage, which the UI renders as a dash rather than 0.
            "pe_ratio": pe_ratio,
            "pb_ratio": pb_ratio,
            "dividend_yield": _num(raw.get("dividend_yield_recent")),
            "roe": roe,
            # Value-filter fields (null when TV has no coverage for the market).
            "ps_ratio": ps_ratio,
            "fcf_yield": fcf_yield,
            "revenue": _num(raw.get("total_revenue")),
            "net_income": _num(raw.get("net_income")),
            "debt_to_equity": debt_to_equity,
            "current_ratio": _num(raw.get("current_ratio")),
            "gross_margin": _num(raw.get("gross_margin_ttm")),
            "operating_margin": _num(raw.get("operating_margin_ttm")),
            "rev_yoy": rev_yoy,
            "eps_yoy": eps_yoy,
            "fno": (sym in _FNO_SYMBOLS) if spec.use_nse_tags else False,
            "etf": is_etf,
            "currency": spec.currency,
            # Sector-relative percentile ranks (0..1, ascending) over the
            # pre-gate frame + per-metric bucket availability. None rank =
            # the row has no value for that metric; avail False = metric
            # unavailable for the bucket (gate skipped, never guessed).
            **{f"pct_{metric}": pct.get(metric) for metric in _DIST_METRICS},
            **{f"pct_avail_{metric}": pct_avail[metric] for metric in _DIST_METRICS},
        }
        shaped.append(row)
    return shaped


# --------------------------------------------------------------------------- #
# Snapshot filters (applied after _shape_rows, so pct ranks stay pre-gate)
# --------------------------------------------------------------------------- #
#
# Semantics replicate the frontend marketFilters.ts filterOnlyMarketRows:
# a bounded gate fails closed on a missing/non-finite row value; a percentile
# gate is skipped only when the shipped ``pct_avail_<metric>`` is explicitly
# False (metric unavailable for the bucket); SMA gates are strict ``>``;
# cap-tier matching lowercases both sides. Shipped pct metric names mirror
# api.value_scan.scoring._DIST_METRICS: pe, ps, pb, roe, fcf_yield, rev_yoy,
# eps_yoy, de, off_52w_high (fields ``pct_<metric>`` / ``pct_avail_<metric>``).


def parse_csv_param(value: str | None) -> tuple[str, ...]:
    """Split a comma-separated query value, stripping and dropping empties."""
    if not value:
        return ()
    return tuple(part.strip() for part in value.split(",") if part.strip())


@dataclass(frozen=True)
class SnapshotFilters:
    """Optional GET /api/market/snapshot filters (all unset = no filtering)."""

    price_min: float | None = None
    price_max: float | None = None
    change_min: float | None = None
    change_max: float | None = None
    #: Universe-native cap: INR crore (India) / USD billions (US).
    mcap_min: float | None = None
    mcap_max: float | None = None
    rsi_min: float | None = None
    rsi_max: float | None = None
    relvol_min: float | None = None
    relvol_max: float | None = None
    gap_min: float | None = None
    gap_max: float | None = None
    range_vs_atr_min: float | None = None
    volume_min: float | None = None
    value_traded_min: float | None = None
    pe_max: float | None = None
    ps_max: float | None = None
    pb_max: float | None = None
    roe_min: float | None = None
    div_yield_min: float | None = None
    #: Compared directly to the shipped ``fcf_yield`` ratio (fcf / mcap).
    fcf_yield_min: float | None = None
    debt_to_equity_max: float | None = None
    rev_yoy_min: float | None = None
    eps_yoy_min: float | None = None
    to52w_high_min: float | None = None
    to52w_high_max: float | None = None
    from52w_low_min: float | None = None
    from52w_low_max: float | None = None
    pe_pct_max: float | None = None
    ps_pct_max: float | None = None
    pb_pct_max: float | None = None
    roe_pct_min: float | None = None
    de_pct_max: float | None = None
    fcf_yield_pct_min: float | None = None
    rev_yoy_pct_min: float | None = None
    eps_yoy_pct_min: float | None = None
    off_52w_high_pct_min: float | None = None
    above_sma20: bool = False
    above_sma50: bool = False
    above_sma200: bool = False
    fno_only: bool = False
    sectors: tuple[str, ...] = ()
    cap_tiers: tuple[str, ...] = ()
    q: str | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "sectors",
            tuple(sorted({s.strip() for s in self.sectors if str(s).strip()})),
        )
        object.__setattr__(
            self,
            "cap_tiers",
            tuple(
                sorted(
                    {
                        str(t).strip().lower()
                        for t in self.cap_tiers
                        if str(t).strip()
                    }
                )
            ),
        )
        if isinstance(self.q, str):
            object.__setattr__(self, "q", self.q.strip() or None)

    def is_active(self) -> bool:
        numeric = (
            self.price_min, self.price_max, self.change_min, self.change_max,
            self.mcap_min, self.mcap_max, self.rsi_min, self.rsi_max,
            self.relvol_min, self.relvol_max, self.gap_min, self.gap_max,
            self.range_vs_atr_min, self.volume_min, self.value_traded_min,
            self.pe_max, self.ps_max, self.pb_max, self.roe_min,
            self.div_yield_min, self.fcf_yield_min, self.debt_to_equity_max,
            self.rev_yoy_min, self.eps_yoy_min, self.to52w_high_min,
            self.to52w_high_max, self.from52w_low_min, self.from52w_low_max,
            self.pe_pct_max, self.ps_pct_max, self.pb_pct_max,
            self.roe_pct_min, self.de_pct_max, self.fcf_yield_pct_min,
            self.rev_yoy_pct_min, self.eps_yoy_pct_min,
            self.off_52w_high_pct_min,
        )
        return (
            any(_finite_num(bound) is not None for bound in numeric)
            or self.above_sma20
            or self.above_sma50
            or self.above_sma200
            or self.fno_only
            or bool(self.sectors)
            or bool(self.cap_tiers)
            or bool(self.q)
        )


def _native_mcap(row: dict[str, Any]) -> float | None:
    """Universe-native cap: INR crore for India rows, USD billions for US."""
    if row.get("currency") == "USD":
        return _finite_num(row.get("marketCapUsdB"))
    value = _finite_num(row.get("market_cap_cr"))
    if value is not None:
        return value
    return _finite_num(row.get("marketCapUsdB"))


def _treemap_mcap(row: dict[str, Any]) -> float | None:
    """Cap in FE treemap units (marketTreemap.toTreemapRow): native cap × scale.

    FE multiplies marketCapOf (INR Cr / USD B) by ``mcapScale`` (INR 1e7,
    USD 1e9), so colour domains must use the scaled INR/USD values, never
    the native Cr/B figures the filters compare against.
    """
    usd_b = _finite_num(row.get("marketCapUsdB"))
    if row.get("currency") == "USD":
        return usd_b * 1e9 if usd_b is not None else None
    cr = _finite_num(row.get("market_cap_cr"))
    if cr is not None:
        return cr * 1e7
    return usd_b * 1e9 if usd_b is not None else None


def _in_range(value: Any, lo: Any, hi: Any) -> bool:
    lo_f = _finite_num(lo)
    hi_f = _finite_num(hi)
    if lo_f is None and hi_f is None:
        return True
    value_f = _finite_num(value)
    if value_f is None:
        return False
    if lo_f is not None and value_f < lo_f:
        return False
    if hi_f is not None and value_f > hi_f:
        return False
    return True


def _pct_gate_passes(
    row: dict[str, Any], metric: str, bound: Any, direction: str
) -> bool:
    bound_f = _finite_num(bound)
    if bound_f is None:
        return True
    if row.get(f"pct_avail_{metric}") is False:
        return True
    value_f = _finite_num(row.get(f"pct_{metric}"))
    if value_f is None:
        return False
    return value_f <= bound_f if direction == "max" else value_f >= bound_f


def _row_above_sma(row: dict[str, Any], flag_field: str, sma_field: str) -> bool:
    flag = row.get(flag_field)
    if isinstance(flag, bool):
        return flag
    close = _finite_num(row.get("close"))
    sma = _finite_num(row.get(sma_field))
    return close is not None and sma is not None and close > sma


def apply_snapshot_filters(
    rows: list[dict[str, Any]], filters: SnapshotFilters | None
) -> list[dict[str, Any]]:
    """Filter shaped rows; inactive filters return the rows untouched."""
    if filters is None or not filters.is_active():
        return list(rows)
    needle = filters.q.strip().lower() if filters.q else ""
    out: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        if needle:
            haystack = (
                f"{row.get('symbol') or ''} {row.get('name') or ''} "
                f"{row.get('sector') or ''}"
            ).lower()
            if needle not in haystack:
                continue
        if filters.cap_tiers and (
            str(row.get("cap_tier") or "").lower() not in filters.cap_tiers
        ):
            continue
        if not _in_range(row.get("close"), filters.price_min, filters.price_max):
            continue
        if not _in_range(row.get("change"), filters.change_min, filters.change_max):
            continue
        if not _in_range(_native_mcap(row), filters.mcap_min, filters.mcap_max):
            continue
        if not _in_range(row.get("rsi"), filters.rsi_min, filters.rsi_max):
            continue
        if not _in_range(
            row.get("relative_volume"), filters.relvol_min, filters.relvol_max
        ):
            continue
        if not _in_range(row.get("gap"), filters.gap_min, filters.gap_max):
            continue
        if not _in_range(row.get("range_vs_atr"), filters.range_vs_atr_min, None):
            continue
        if not _in_range(row.get("to_52w_high_pct"),
                         filters.to52w_high_min, filters.to52w_high_max):
            continue
        if not _in_range(row.get("from_52w_low_pct"),
                         filters.from52w_low_min, filters.from52w_low_max):
            continue
        if not _in_range(row.get("volume"), filters.volume_min, None):
            continue
        if not _in_range(row.get("value_traded"), filters.value_traded_min, None):
            continue
        if not _in_range(row.get("pe_ratio"), None, filters.pe_max):
            continue
        if not _in_range(row.get("ps_ratio"), None, filters.ps_max):
            continue
        if not _in_range(row.get("pb_ratio"), None, filters.pb_max):
            continue
        if not _in_range(row.get("roe"), filters.roe_min, None):
            continue
        if not _in_range(row.get("dividend_yield"), filters.div_yield_min, None):
            continue
        if not _in_range(row.get("fcf_yield"), filters.fcf_yield_min, None):
            continue
        if not _in_range(
            row.get("debt_to_equity"), None, filters.debt_to_equity_max
        ):
            continue
        if not _in_range(row.get("rev_yoy"), filters.rev_yoy_min, None):
            continue
        if not _in_range(row.get("eps_yoy"), filters.eps_yoy_min, None):
            continue
        if not _pct_gate_passes(row, "pe", filters.pe_pct_max, "max"):
            continue
        if not _pct_gate_passes(row, "ps", filters.ps_pct_max, "max"):
            continue
        if not _pct_gate_passes(row, "pb", filters.pb_pct_max, "max"):
            continue
        if not _pct_gate_passes(row, "roe", filters.roe_pct_min, "min"):
            continue
        if not _pct_gate_passes(row, "de", filters.de_pct_max, "max"):
            continue
        if not _pct_gate_passes(row, "fcf_yield", filters.fcf_yield_pct_min, "min"):
            continue
        if not _pct_gate_passes(row, "rev_yoy", filters.rev_yoy_pct_min, "min"):
            continue
        if not _pct_gate_passes(row, "eps_yoy", filters.eps_yoy_pct_min, "min"):
            continue
        if not _pct_gate_passes(
            row, "off_52w_high", filters.off_52w_high_pct_min, "min"
        ):
            continue
        if filters.above_sma20 and not _row_above_sma(
            row, "above_sma20", "sma20"
        ):
            continue
        if filters.above_sma50 and not _row_above_sma(
            row, "above_sma50", "sma50"
        ):
            continue
        if filters.above_sma200 and not _row_above_sma(
            row, "above_sma200", "sma200"
        ):
            continue
        if filters.fno_only and row.get("fno") is not True:
            continue
        if filters.sectors and (row.get("sector") or "") not in filters.sectors:
            continue
        out.append(row)
    return out


def snapshot_facets(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Pre-filter facets: distinct sectors and cap-tier counts over ``rows``."""
    row_list = list(rows or [])
    sectors: set[str] = set()
    counts: dict[str, int] = {}
    for row in row_list:
        if not isinstance(row, dict):
            continue
        sector = row.get("sector")
        if isinstance(sector, str) and sector.strip():
            sectors.add(sector)
        tier = str(row.get("cap_tier") or "").lower()
        if tier:
            counts[tier] = counts.get(tier, 0) + 1
    return {
        "total_before_filter": len(row_list),
        "sectors": sorted(sectors),
        "cap_tier_counts": {key: counts[key] for key in sorted(counts)},
    }


# --------------------------------------------------------------------------- #
# Aggregates over the PRE-GATE frame (computed once in _compute_once)
# --------------------------------------------------------------------------- #
#
# Universe-level semantics change (documented): aggregates describe the whole
# pre-gate scan frame, NOT the filtered/limited response rows, so a filtered
# request still reports market-wide colour domains / breadth. The algorithms
# replicate the frontend: robustColorBounds/marketColorDomain
# (marketTreemap.ts), computeSectorPeriods/sectorPeriodExtent
# (SectorPeriodView.tsx), aggregateSectorFlow (MarketFlowView.tsx),
# computeSectorBreadth (Sector52BreadthView.tsx) and computeMarketBreadth
# (marketBreadth.ts).

_ROBUST_MAD_SCALE = 1.4826
_ROBUST_IQR_SCALE = 1.349
_ROBUST_OUTLIER_SIGMAS = 4
_BREADTH_MIN_COVERAGE = 0.80
_SECTOR_PERIOD_EXTENT_FLOOR = 0.5
_UNCLASSIFIED_SECTOR = "Unclassified"

#: (treemap metric, shaped-row field or None for native cap, signed?)
_TREEMAP_COLOR_METRICS: tuple[tuple[str, str | None, bool], ...] = (
    ("change_pct", "change", True),
    ("relative_volume", "relative_volume", False),
    ("rsi", "rsi", False),
    ("pos_52w", "pos_52w", False),
    ("market_cap", None, False),
    ("adx", "adx", False),
    ("perf_w", "perf_w", True),
    ("perf_1m", "perf_1m", True),
    ("pe_ratio", "pe_ratio", False),
    ("pb_ratio", "pb_ratio", False),
    ("roe", "roe", False),
    ("dividend_yield", "dividend_yield", False),
)


def _percentile_sorted(sorted_values: list[float], p: float) -> float:
    if not sorted_values:
        return math.nan
    if len(sorted_values) == 1:
        return sorted_values[0]
    at = (p / 100) * (len(sorted_values) - 1)
    lo = math.floor(at)
    hi = math.ceil(at)
    if lo == hi:
        return sorted_values[lo]
    return sorted_values[lo] + (at - lo) * (sorted_values[hi] - sorted_values[lo])


def _robust_color_bounds(values: list[float], signed: bool) -> tuple[float, float]:
    finite = [v for v in values if isinstance(v, float) and math.isfinite(v)]
    if not finite:
        return (-math.inf, math.inf)
    sorted_values = sorted(finite)
    center = _percentile_sorted(sorted_values, 50)
    deviations = sorted(abs(v - center) for v in sorted_values)
    spread = _ROBUST_MAD_SCALE * _percentile_sorted(deviations, 50)
    if not spread > 0:
        spread = (
            _percentile_sorted(sorted_values, 75)
            - _percentile_sorted(sorted_values, 25)
        ) / _ROBUST_IQR_SCALE
    if not spread > 0:
        spread = (sorted_values[-1] - sorted_values[0]) / (2 * _ROBUST_OUTLIER_SIGMAS)
    if not spread > 0:
        return (-math.inf, math.inf)
    half = _ROBUST_OUTLIER_SIGMAS * spread
    if signed:
        extent = max(abs(center - half), abs(center + half), 0.01)
        return (-extent, extent)
    return (center - half, center + half)


def _color_domain(values: list[float], signed: bool) -> dict[str, Any]:
    finite = [v for v in values if isinstance(v, float) and math.isfinite(v)]
    if not finite:
        return {"min": 0.0, "max": 1.0, "clamped_low": False, "clamped_high": False}
    raw_min = min(finite)
    raw_max = max(finite)
    bounds_low, bounds_high = _robust_color_bounds(finite, signed)
    if signed:
        raw_extent = max(abs(raw_min), abs(raw_max), 0.01)
        extent = min(raw_extent, bounds_high)
        domain_min = max(raw_min, -extent)
        domain_max = min(raw_max, extent)
        if domain_min == domain_max:
            pad = max(abs(domain_min) * 0.05, 0.01)
            domain_min -= pad
            domain_max += pad
        return {
            "min": domain_min,
            "max": domain_max,
            "clamped_low": domain_min > raw_min,
            "clamped_high": domain_max < raw_max,
        }
    domain_min = max(raw_min, bounds_low)
    domain_max = max(domain_min, min(raw_max, bounds_high))
    if domain_min == domain_max:
        pad = max(abs(domain_min) * 0.05, 0.01)
        domain_min -= pad
        domain_max += pad
    return {
        "min": domain_min,
        "max": domain_max,
        "clamped_low": domain_min > raw_min,
        "clamped_high": domain_max < raw_max,
    }


def _median_of(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 0:
        return (ordered[mid - 1] + ordered[mid]) / 2
    return ordered[mid]


def _median_field(rows: list[dict[str, Any]], field: str) -> float | None:
    return _median_of(
        [v for row in rows if (v := _finite_num(row.get(field))) is not None]
    )


def _round4(value: float) -> float:
    # JS Math.round semantics (half toward +infinity), -0 normalized to 0.
    rounded = math.floor(value * 10_000 + 0.5) / 10_000
    return 0.0 if rounded == 0 else rounded


def _rows_by_sector(rows: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        sector = row.get("sector")
        sector = sector.strip() if isinstance(sector, str) else ""
        if not sector:
            continue
        groups.setdefault(sector, []).append(row)
    return groups


def _sector_period(rows: list[dict[str, Any]]) -> dict[str, Any]:
    result: list[dict[str, Any]] = []
    for sector, group in _rows_by_sector(rows).items():
        cells = []
        for period, field in (("1D", "change"), ("1W", "perf_w"), ("1M", "perf_1m")):
            values = [
                v for row in group if (v := _finite_num(row.get(field))) is not None
            ]
            cells.append(
                {"period": period, "median": _median_of(values), "n": len(values)}
            )
        result.append({"sector": sector, "n": len(group), "cells": cells})

    def day_key(item: dict[str, Any]) -> tuple[bool, float, str]:
        median = item["cells"][0]["median"]
        return (median is None, -(median or 0.0), item["sector"])

    result.sort(key=day_key)
    extent = _SECTOR_PERIOD_EXTENT_FLOOR
    for item in result:
        for cell in item["cells"]:
            if cell["median"] is not None:
                extent = max(extent, abs(cell["median"]))
    return {"extent": extent, "rows": result}


def _sector_flow(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        if _finite_num(row.get("change")) is None:
            continue
        sector = row.get("sector")
        sector = sector.strip() if isinstance(sector, str) else ""
        groups.setdefault(sector or _UNCLASSIFIED_SECTOR, []).append(row)

    result: list[dict[str, Any]] = []
    for sector, members in groups.items():
        turnover = 0.0
        signed_turnover = 0.0
        positive_turnover = 0.0
        negative_turnover = 0.0
        missing_turnover = 0
        advances = 0
        declines = 0
        for row in members:
            change = _finite_num(row.get("change")) or 0.0
            traded = _finite_num(row.get("value_traded"))
            if traded is None:
                volume = _finite_num(row.get("volume"))
                close = _finite_num(row.get("close"))
                if volume is not None and close is not None:
                    traded = volume * close
            if traded is not None and math.isfinite(traded):
                turnover += traded
                signed_turnover += traded * (
                    1.0 if change > 0 else -1.0 if change < 0 else 0.0
                )
                if change > 0:
                    positive_turnover += traded
                elif change < 0:
                    negative_turnover += traded
            else:
                missing_turnover += 1
            if change > 0:
                advances += 1
            elif change < 0:
                declines += 1
        result.append(
            {
                "sector": sector,
                "members": len(members),
                "turnover": turnover,
                "signed_turnover": signed_turnover,
                "positive_turnover": positive_turnover,
                "negative_turnover": negative_turnover,
                # FE sectorFlowFromAggregates reads median_change only.
                "median_change": _median_field(members, "change"),
                "advances": advances,
                "declines": declines,
                "missing_turnover": missing_turnover,
            }
        )
    result.sort(key=lambda item: (-item["turnover"], item["sector"]))
    return result


def _sector_52w(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for sector, group in _rows_by_sector(rows).items():
        cohort = [
            row for row in group if _finite_num(row.get("to_52w_high_pct")) is not None
        ]
        if not cohort:
            continue
        n = len(cohort)
        near_high = sum(
            1
            for row in cohort
            if (_finite_num(row.get("to_52w_high_pct")) or 0.0) >= -5
        )
        near_low = sum(
            1
            for row in cohort
            if (v := _finite_num(row.get("from_52w_low_pct"))) is not None and v <= 10
        )
        result.append(
            {
                "sector": sector,
                "n": n,
                "near_high_pct": (near_high / n) * 100,
                "near_low_pct": (near_low / n) * 100,
                "median_change": _median_field(group, "change"),
            }
        )
    result.sort(key=lambda item: (-item["near_high_pct"], item["sector"]))
    return result


def _coverage(covered: int, total: int) -> dict[str, Any]:
    ratio = covered / total if total > 0 else 0.0
    return {
        "covered": covered,
        "total": total,
        "ratio": ratio,
        "reliable": total > 0 and ratio >= _BREADTH_MIN_COVERAGE,
    }


def _breadth(rows: list[dict[str, Any]]) -> dict[str, Any]:
    snapshot = list(rows or [])
    eligible = [
        row
        for row in snapshot
        if isinstance(row, dict) and not row.get("etf")
    ]
    total = len(eligible)
    change_coverages = _coverage(
        sum(1 for row in eligible if _finite_num(row.get("change")) is not None), total
    )
    advances = 0
    declines = 0
    changes: list[float] = []
    high52_covered = 0
    low52_covered = 0
    new_highs = 0
    new_lows = 0
    volume_covered = 0
    up_volume_count = 0
    down_volume_count = 0
    for row in eligible:
        change = _finite_num(row.get("change"))
        if change is not None:
            changes.append(change)
            if change > 0:
                advances += 1
            elif change < 0:
                declines += 1
        high52 = _finite_num(row.get("high_52w"))
        low52 = _finite_num(row.get("low_52w"))
        close = _finite_num(row.get("close"))
        inverted = high52 is not None and low52 is not None and high52 <= low52
        raw_high = (
            not inverted and close is not None and high52 is not None and high52 > 0
        )
        raw_low = (
            not inverted and close is not None and low52 is not None and low52 > 0
        )
        to_high = _finite_num(row.get("to_52w_high_pct"))
        from_low = _finite_num(row.get("from_52w_low_pct"))
        if raw_high or to_high is not None:
            high52_covered += 1
            if (raw_high and close >= high52) or (to_high is not None and to_high >= 0):
                new_highs += 1
        if raw_low or from_low is not None:
            low52_covered += 1
            if (raw_low and close <= low52) or (
                from_low is not None and from_low <= 0
            ):
                new_lows += 1
        volume = _finite_num(row.get("volume"))
        avg_volume = _finite_num(row.get("avg_volume"))
        if volume is not None and avg_volume is not None:
            volume_covered += 1
            if change is not None and volume >= avg_volume:
                if change > 0:
                    up_volume_count += 1
                elif change < 0:
                    down_volume_count += 1
    high52_coverage = _coverage(high52_covered, total)
    low52_coverage = _coverage(low52_covered, total)
    volume_coverage = _coverage(volume_covered, total)
    change_reliable = change_coverages["reliable"]
    return {
        "total": total,
        "loaded_rows": len(snapshot),
        "etfs_excluded": len(snapshot) - total,
        "advances": 0 if total == 0 else advances if change_reliable else None,
        "declines": 0 if total == 0 else declines if change_reliable else None,
        "unchanged": (
            0
            if total == 0
            else total - advances - declines
            if change_reliable
            else None
        ),
        "change_coverage": change_coverages,
        "new_highs": new_highs if high52_coverage["reliable"] else None,
        "new_lows": new_lows if low52_coverage["reliable"] else None,
        "high52_coverage": high52_coverage,
        "low52_coverage": low52_coverage,
        "avg_change": (
            _round4(sum(changes) / len(changes)) if change_reliable else None
        ),
        "median_change": _round4(_median_of(changes)) if change_reliable else None,
        "up_volume_count": (
            up_volume_count if volume_coverage["reliable"] else None
        ),
        "down_volume_count": (
            down_volume_count if volume_coverage["reliable"] else None
        ),
        "volume_coverage": volume_coverage,
    }


def compute_aggregates(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Universe aggregates over the pre-gate shaped frame (see section note)."""
    row_list = [row for row in (rows or []) if isinstance(row, dict)]
    color_domains: dict[str, Any] = {}
    for metric, field, signed in _TREEMAP_COLOR_METRICS:
        if field is None:  # market_cap: FE treemap units (INR / USD, scaled)
            values = [
                v for row in row_list if (v := _treemap_mcap(row)) is not None
            ]
        else:
            values = [
                v
                for row in row_list
                if (v := _finite_num(row.get(field))) is not None
            ]
        color_domains[metric] = _color_domain(values, signed)
    return {
        "color_domains": color_domains,
        "sector_period": _sector_period(row_list),
        "sector_flow": _sector_flow(row_list),
        "sector_52w": _sector_52w(row_list),
        "breadth": _breadth(row_list),
    }


#: Discoverable alias; ``compute_aggregates`` is the canonical name.
compute_snapshot_aggregates = compute_aggregates


def filter_rows_by_symbols(
    rows: list[dict[str, Any]], symbols: list[str]
) -> list[dict[str, Any]]:
    """Keep only rows whose symbol is in ``symbols`` (case-insensitive).

    Applied to the already-built, cached snapshot so the TV scan and its TTL
    are never bypassed by a symbol-filtered request. Unknown symbols simply
    contribute no rows; an empty request keeps everything.
    """
    wanted = {s.strip().upper() for s in symbols if s.strip()}
    if not wanted:
        return list(rows)
    return [row for row in rows if str(row.get("symbol") or "").upper() in wanted]


def select_rows(
    rows: list[dict[str, Any]], symbols: list[str], limit: int
) -> tuple[list[dict[str, Any]], int]:
    """Filter by symbol first, then apply the response cap.

    ``build_snapshot`` truncates (and caches) to ``limit``, so filtering its
    rows afterwards hides any symbol outside the returned head: with
    ``limit=12&symbols=KAYNES`` the snapshot holds 12 rows and KAYNES may be
    rank 400. Callers pass the full frame here instead.

    Returns ``(rows_capped, matched_count)``; ``matched_count`` counts the
    matches before the cap, so a filtered response can report how many symbols
    were found even when fewer are returned.
    """
    matched = filter_rows_by_symbols(rows, symbols)
    return matched[:limit], len(matched)


def _warm_symbol_logoids_from_rows(rows: list[dict[str, Any]]) -> None:
    """Persist symbol -> logoid pairs from freshly shaped rows (best-effort).

    Called only from ``_compute_once_inner`` -- i.e. after a real scan has
    shaped a fresh frame -- never on a cache hit in ``build_snapshot``.
    Rows lacking a symbol or a logoid contribute no pair, and an empty
    pair list never reaches the (DB-writing) warm helper, so frames
    without logoids cost nothing. Any failure is logged and swallowed:
    warming must never fail or stall the snapshot response.
    """
    try:
        pairs = [
            (row.get("symbol"), row.get("logoid"))
            for row in rows or []
            if isinstance(row, dict) and row.get("symbol") and row.get("logoid")
        ]
        if not pairs:
            return
        warm_symbol_logoids(pairs)
    except Exception as exc:
        log.warning("symbol->logoid warm failed (%s): %s", type(exc).__name__, exc)


def _compute_once(universe: str, limit: int):
    """Bounded entry to one TV scan + shape; see ``_compute_semaphore``.

    Returns ``(rows, update_mode, as_of, stored_at, aggregates)``. Waiters
    beyond the bound block here (in their compute thread), never on the
    event loop, and same-key joining is unaffected (singleflight decides
    the winner before this is reached).
    """
    with _compute_semaphore:
        return _compute_once_inner(universe, limit)


def _compute_once_inner(universe: str, limit: int):
    """One TV scan + shape (+ cookie self-heal). Never falls back to cache.

    Returns ``(rows, update_mode, as_of, stored_at, aggregates)`` with shaped
    rows and aggregates computed over the pre-gate frame, warms the
    symbol -> logoid mapping from those rows (best-effort), and persists the
    payload as the disk-stale snapshot (best-effort).
    """
    df, update_mode = _fetch_frame_with_heal(universe, limit)
    rows = _shape_rows(df.to_dict("records"), universe=universe)
    _warm_symbol_logoids_from_rows(rows)
    aggregates = compute_aggregates(rows)
    stored_at = time.time()
    as_of = datetime.now(IST).isoformat()
    _save_stale_snapshot(
        universe, limit, stored_at, as_of, update_mode, rows, aggregates=aggregates
    )
    return rows, update_mode, as_of, stored_at, aggregates


# --------------------------------------------------------------------------- #
# Disk-stale snapshot (served immediately on a cold start, stale: true)
# --------------------------------------------------------------------------- #

def _stale_path(universe: str, limit: int) -> Path:
    return _STALE_DIR / f"snapshot_stale_{universe}_{limit}.json"


def _json_safe(value: Any) -> Any:
    """Coerce a value into something ``json.dumps`` can serialize.

    Rows are dicts of str/num/bool/None. Any other type (numpy scalars, NaN,
    stray objects) is coerced to a string or None so a single odd field can
    never fail the best-effort cache write.
    """
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    try:
        return str(value)
    except Exception:
        return None


def _prune_stale_files() -> None:
    """Drop expired/old-version snapshot files and cap the directory.

    Only files this module owns (``snapshot_stale_*.json``) are touched: the
    screener and market-connections caches share ``_STALE_DIR`` and must be
    left alone. Best-effort; never raises.
    """
    try:
        files = sorted(
            _STALE_DIR.glob("snapshot_stale_*.json"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
    except OSError:
        return
    now = time.time()
    for pos, path in enumerate(files):
        try:
            expired = now - path.stat().st_mtime > _STALE_MAX_AGE_SEC
        except OSError:
            continue
        if expired or pos >= _DISK_MAX_FILES:
            try:
                path.unlink()
            except OSError:
                pass


def _save_stale_snapshot(
    universe, limit, stored_at, as_of, update_mode, rows, aggregates=None
) -> None:
    """Persist the last shaped payload to disk (best-effort, never raises).

    The envelope is versioned and self-identifying (schema, universe, limit,
    saved_at, as_of, source) so a file can never be served for the wrong key
    or misread after a shape change. Writes are atomic (tmp + replace).
    """
    try:
        _STALE_DIR.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema": _DISK_SCHEMA,
            "universe": str(universe),
            "limit": int(limit),
            "stored_at": _json_safe(stored_at),
            "as_of": _json_safe(as_of),
            "update_mode": _json_safe(update_mode),
            "rows": [_json_safe(row) for row in rows],
        }
        if aggregates is not None:
            payload["aggregates"] = _json_safe(aggregates)
        tmp = _stale_path(universe, limit).with_suffix(".json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, allow_nan=False)
        tmp.replace(_stale_path(universe, limit))
        _prune_stale_files()
    except Exception as exc:  # disk problems must never fail a request
        log.debug("stale snapshot persist failed for %s/%s: %s", universe, limit, exc)


def _load_stale_snapshot(universe: str, limit: int) -> dict[str, Any] | None:
    """Load the disk-stale snapshot if it exists, is current and is not too old.

    Rejects another schema version and any file whose self-identifying key
    does not match the request, so an envelope written for a different
    universe/limit can never be served.
    """
    path = _stale_path(universe, limit)
    try:
        if not path.exists():
            return None
        if time.time() - path.stat().st_mtime > _STALE_MAX_AGE_SEC:
            return None
        with open(path, "r", encoding="utf-8") as fh:
            payload = json.load(fh)
        if not isinstance(payload, dict) or "rows" not in payload:
            return None
        if payload.get("schema") != _DISK_SCHEMA:
            return None
        if payload.get("universe") != universe or payload.get("limit") != int(limit):
            return None
        payload.setdefault("stored_at", path.stat().st_mtime)
        return payload
    except Exception as exc:
        log.debug("stale snapshot load failed for %s/%s: %s", universe, limit, exc)
        return None


# --------------------------------------------------------------------------- #
# Singleflight: N concurrent misses/force requests == one TV scan
# --------------------------------------------------------------------------- #

def _is_dead_inflight(inf: dict[str, Any]) -> bool:
    """A finished-with-error entry is a poisoned slot, not a live computation.

    Callers hold ``_inflight_lock``. Waiting on such an entry re-raises a stale
    failure forever, which is how ``force=true`` used to keep serving the disk
    snapshot after one bad background refresh.
    """
    return inf.get("exc") is not None and inf.get("event") is not None and inf["event"].is_set()


def _claim_slot(key: tuple[str, int]) -> tuple[dict[str, Any], bool]:
    """Return ``(inflight_entry, am_winner)`` for ``key``.

    The winner owns the computation; everyone else waits on its event. A dead
    (failed and already-signalled) entry is discarded so the caller retries as
    the winner instead of inheriting a permanent failure.
    """
    with _inflight_lock:
        inf = _inflight.get(key)
        if inf is not None and not _is_dead_inflight(inf):
            return inf, False
        _inflight.pop(key, None)  # dead slot must not poison later requests
        inf = {
            "event": threading.Event(),
            "stored_at": None, "as_of": None,
            "update_mode": None, "rows": None, "exc": None,
            "aggregates": None,
        }
        _inflight[key] = inf
        return inf, True


def diff_snapshot_frames(
    old_rows: list[dict[str, Any]] | None,
    new_rows: list[dict[str, Any]] | None,
) -> tuple[list[dict[str, Any]], list[str]] | None:
    """Symbol-keyed diff between two shaped frames.

    Returns ``(upserts, deletes)``: full new rows whose symbol is new or
    whose row dict changed (in new-frame order), plus symbols present only
    in the old frame (old-frame order). Returns ``None`` when a diff is
    unavailable — either frame missing, any row not a dict, any row without
    a usable (non-empty str) ``symbol``, or a duplicated symbol — so the
    caller falls back to a full frame instead of keying changes on a
    missing/ambiguous identity.
    """
    if old_rows is None or new_rows is None:
        return None

    def _index(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]] | None:
        by_symbol: dict[str, dict[str, Any]] = {}
        for row in rows:
            if not isinstance(row, dict):
                return None
            symbol = row.get("symbol")
            if not isinstance(symbol, str) or not symbol or symbol in by_symbol:
                return None
            by_symbol[symbol] = row
        return by_symbol

    old_by = _index(old_rows)
    if old_by is None:
        return None
    new_by = _index(new_rows)
    if new_by is None:
        return None
    upserts = [row for symbol, row in new_by.items() if old_by.get(symbol) != row]
    deletes = [symbol for symbol in old_by if symbol not in new_by]
    return upserts, deletes


def _prepare_frame_publish(
    prev_entry: dict[str, Any] | None,
    entry: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    """Build the SSE publish payload for a freshly computed cache entry.

    Emits a ``snapshot_delta`` against the previous frame for the same cache
    key when a symbol diff is available and changed rows (upserts+deletes)
    are at most half the previous row count; otherwise a full ``snapshot``
    frame. Aggregates/facets are the new frame's pre-gate envelope values
    (facets via the canonical ``snapshot_facets`` over the new rows).
    Sequence assignment is the stream publisher's job, not done here.
    """
    new_rows = entry.get("rows") or []
    aggregates = entry.get("aggregates")
    as_of = entry.get("as_of")
    try:
        facets = snapshot_facets(new_rows)
    except Exception:
        facets = {"total_before_filter": len(new_rows), "sectors": [], "cap_tier_counts": {}}
    prev_rows = prev_entry.get("rows") if prev_entry else None
    diff = diff_snapshot_frames(prev_rows, new_rows) if prev_rows else None
    if diff is not None and prev_rows:
        upserts, deletes = diff
        if len(upserts) + len(deletes) <= 0.5 * len(prev_rows):
            return "snapshot_delta", {
                "version": as_of,
                "base_version": (prev_entry or {}).get("as_of"),
                "as_of": as_of,
                "total": len(new_rows),
                "upserts": upserts,
                "deletes": deletes,
                "aggregates": aggregates,
                "facets": facets,
            }
    return "snapshot", {
        "version": as_of,
        "as_of": as_of,
        "total": len(new_rows),
        "rows": new_rows,
        "aggregates": aggregates,
        "facets": facets,
    }


def _publish_snapshot_version(universe: str, as_of: Any) -> None:
    try:
        from .stream import publish

        publish(universe, as_of)
    except Exception:
        log.debug("snapshot SSE publish failed for %s", universe, exc_info=True)


def _publish_snapshot_frame(universe: str, event: str, data: dict[str, Any]) -> None:
    try:
        from .stream import publish_frame

        publish_frame(universe, event, data)
    except Exception:
        log.debug("snapshot SSE publish failed for %s", universe, exc_info=True)


def _complete_inflight(key: tuple[str, int], inf: dict[str, Any]) -> None:
    """Publish the winner's result (or exception) and clear the inflight slot."""
    with _inflight_lock:
        if _inflight.get(key) is inf:
            _inflight.pop(key, None)
    if inf.get("exc") is None and inf.get("as_of"):
        if inf.get("publish_data") is not None and inf.get("publish_event"):
            _publish_snapshot_frame(key[0], inf["publish_event"], inf["publish_data"])
        else:
            _publish_snapshot_version(key[0], inf["as_of"])
    inf["event"].set()


def _run_singleflight(key: tuple[str, int], universe: str, limit: int) -> dict[str, Any]:
    """Run ``_compute_once`` for ``key``; waiters share the winner's result."""
    inf, am_winner = _claim_slot(key)
    if not am_winner:
        got = inf["event"].wait(timeout=_SINGLEFLIGHT_WAIT_SEC)
        if not got:
            raise TimeoutError(f"snapshot singleflight timed out for {key}")
        if inf["exc"] is not None:
            raise inf["exc"]
        return inf
    # We are the winner: compute once, publish to cache + inflight.
    try:
        rows, update_mode, as_of, stored_at, aggregates = _compute_once(universe, limit)
        entry = {
            "stored_at": stored_at,
            "expires_at": stored_at + _ttl_seconds(universe),
            "as_of": as_of,
            "update_mode": update_mode,
            "rows": rows,
            "aggregates": aggregates,
        }
        with _cache_lock:
            prev_entry = _cache.get(key)
            _cache[key] = entry
        inf.update(
            stored_at=stored_at, as_of=as_of, update_mode=update_mode,
            rows=rows, aggregates=aggregates,
        )
        publish_event, publish_data = _prepare_frame_publish(prev_entry, entry)
        inf["publish_event"] = publish_event
        inf["publish_data"] = publish_data
    except Exception as exc:  # waiters surface the upstream failure
        inf["exc"] = exc
        raise
    finally:
        _complete_inflight(key, inf)
    return inf


#: One-shot guard for the missing-cookies warning. Without it every poll (and
#: every failed background refresh) repeats the same warning while the config
#: stays broken. The flag is process-wide; callers share it so the router and
#: the refresh thread never double-log the same outage.
_TV_COOKIES_WARN_LOCK = threading.Lock()
_TV_COOKIES_WARNED = False


def warn_tv_cookies_unavailable_once(universe: str = "") -> None:
    """Log the TradingView-cookies-unavailable condition once per process."""
    global _TV_COOKIES_WARNED
    with _TV_COOKIES_WARN_LOCK:
        if _TV_COOKIES_WARNED:
            return
        _TV_COOKIES_WARNED = True
    log.warning(
        "TradingView cookies unavailable%s; market snapshot degraded",
        f" for {universe}" if universe else "",
    )


def _maybe_start_background_refresh(key: tuple[str, int], universe: str, limit: int) -> None:
    """Start a single background refresh for ``key`` unless one is in flight."""
    with _inflight_lock:
        existing = _inflight.get(key)
        if existing is not None:
            if not _is_dead_inflight(existing):
                return
            _inflight.pop(key, None)  # a finished-failed entry is not "in flight"
        inf = {
            "event": threading.Event(),
            "stored_at": None, "as_of": None,
            "update_mode": None, "rows": None, "exc": None,
            "aggregates": None,
        }
        _inflight[key] = inf

    def _refresh() -> None:
        try:
            rows, update_mode, as_of, stored_at, aggregates = _compute_once(
                universe, limit
            )
            entry = {
                "stored_at": stored_at,
                "expires_at": stored_at + _ttl_seconds(universe),
                "as_of": as_of,
                "update_mode": update_mode,
                "rows": rows,
                "aggregates": aggregates,
            }
            with _cache_lock:
                prev_entry = _cache.get(key)
                _cache[key] = entry
            inf.update(
                stored_at=stored_at, as_of=as_of, update_mode=update_mode,
                rows=rows, aggregates=aggregates,
            )
            publish_event, publish_data = _prepare_frame_publish(prev_entry, entry)
            inf["publish_event"] = publish_event
            inf["publish_data"] = publish_data
        except Exception as exc:
            if isinstance(exc, TvCookiesUnavailable):
                # Config fault, not a transient scan error: one warning total,
                # never one per refresh attempt.
                warn_tv_cookies_unavailable_once(universe)
            else:
                log.warning("background snapshot refresh failed for %s/%s: %s", universe, limit, exc)
            inf["exc"] = exc
        finally:
            # Must match _run_singleflight: leaving the slot behind poisons
            # every later request for this key, including force=true.
            _complete_inflight(key, inf)

    thread = threading.Thread(target=_refresh, daemon=True, name=f"snapshot-refresh-{universe}-{limit}")
    try:
        thread.start()
    except Exception as exc:
        # Starting a thread can fail (resource exhaustion). The slot must not
        # stay claimed by a refresh that will never run, and the stale serve
        # that triggered it must not turn into a 500.
        log.warning("background snapshot refresh could not start for %s/%s: %s", universe, limit, exc)
        inf["exc"] = exc  # a waiter must fall back to stale/disk, not read None rows
        _complete_inflight(key, inf)


def _envelope(
    entry: dict[str, Any],
    universe: str,
    *,
    limit: int,
    cached: bool,
    stale: bool,
    filters: SnapshotFilters | None = None,
) -> dict[str, Any]:
    """Build the response envelope from a cached/stale entry.

    ``entry["rows"]`` holds the whole scan window; slice to the requested cap
    here so a single cached frame serves every ``limit`` of a universe without
    a separate scan. Slicing a list yields a new list -- the cache is untouched.

    Facets (``total_before_filter``/``sectors``/``cap_tier_counts``) and
    ``aggregates`` describe the pre-filter scan-window frame. With active
    snapshot filters, ``total`` is the filtered count before the cap (the
    symbols-filter convention); without them it stays the returned count.
    Legacy entries without stored aggregates get them computed once here
    and stored back so later polls reuse them.
    """
    now = time.time()
    all_rows = entry.get("rows") or []
    facets = snapshot_facets(all_rows)
    filtered = apply_snapshot_filters(all_rows, filters)
    rows = filtered[:limit]
    total = len(filtered) if filters is not None and filters.is_active() else len(rows)
    aggregates = entry.get("aggregates")
    if aggregates is None:
        aggregates = compute_aggregates(
            [row for row in all_rows if isinstance(row, dict)]
        )
        try:
            entry["aggregates"] = aggregates
        except Exception:
            pass
    payload = {
        "as_of": entry["as_of"],
        "universe": universe,
        "total": total,
        "update_mode": entry["update_mode"],
        "rows": rows,
        "cached": cached,
        "stale": stale,
        "age_sec": round(max(0.0, now - entry["stored_at"]), 3),
        "total_before_filter": facets["total_before_filter"],
        "sectors": facets["sectors"],
        "cap_tier_counts": facets["cap_tier_counts"],
        "aggregates": aggregates,
    }
    if universe == "us":
        # Index quotes ride beside the equity frame, never inside it: each
        # row carries its own source/as_of/latency (see _us_index_rows).
        payload["indices"] = _us_index_rows()
    return payload


def _log(t0: float, universe: str, limit: int, rows: int, *, cache: str, stale: bool) -> None:
    """Structured timing log: universe, limit, elapsed_ms, rows, cache, stale."""
    elapsed_ms = (time.perf_counter() - t0) * 1000
    log.info(
        "snapshot universe=%s limit=%s elapsed_ms=%.1f rows=%d cache=%s stale=%s",
        universe, limit, elapsed_ms, rows, cache, stale,
    )


def build_snapshot(
    universe: str = "all_equity",
    limit: int = MAX_LIMIT,
    force: bool = False,
    filters: SnapshotFilters | None = None,
) -> dict[str, Any]:
    """Assemble the full snapshot response for one universe.

    A fresh in-memory entry (within the live/closed TTL) returns the shaped
    rows directly. An expired memory frame (live or closed) is served stale
    while one background refresh runs. ``force`` also scans. A cold miss
    follows the same split -- disk-stale serve when closed, a blocking scan when
    live (no memory frame to serve). On upstream failure both paths fall back
    to whatever memory/disk frame exists. Active ``filters`` are applied to
    the shaped pre-gate frame in ``_envelope`` (pct ranks stay pre-gate) and
    force a full-frame scan.
    """
    t0 = time.perf_counter()
    universe = (universe or "all_equity").strip().lower()
    if universe not in ALLOWED_UNIVERSES:
        raise ValueError(
            f"unknown universe '{universe}'; expected one of "
            + ", ".join(ALLOWED_UNIVERSES)
        )
    limit = int(limit)
    # Cache/singleflight key is the scan window (bucket), not the response cap.
    # US: every limit shares the one full hygienized frame. India: every limit
    # in a ladder rung shares that rung's scan; each request slices the frame
    # to its own cap in _envelope. This bounds scans/cache entries per universe.
    # Active snapshot filters scan the full frame (like the symbols filter):
    # filtering a rung-truncated head could never find later matches.
    filters_active = filters is not None and filters.is_active()
    fetch_limit = MAX_LIMIT if filters_active else _scan_window(universe, limit)
    key = (universe, fetch_limit)
    now = time.time()
    live = _universe_is_live(universe)

    with _cache_lock:
        entry = _cache.get(key)

    # Force cooldown: a forced scan that just completed already refreshed the
    # cached frame. A rapid follow-up force reuses it instead of paying for
    # another TV scan; genuinely concurrent forces are still collapsed by the
    # singleflight below. Only a usable memory frame is reused -- with no cache
    # entry the force request proceeds to a real scan.
    if force and entry is not None and entry.get("rows") is not None:
        if _force_in_cooldown(key, time.monotonic(), universe):
            cached = _is_fresh(entry, universe, now)
            _log(t0, universe, limit, min(len(entry["rows"]), limit),
                 cache="force_cooldown", stale=not cached)
            return _envelope(entry, universe, limit=limit, cached=cached, stale=not cached, filters=filters)

    # 1. Warm memory hit: shaped rows returned directly, no per-row work.
    if entry is not None and not force and _is_fresh(entry, universe, now):
        _log(t0, universe, limit, min(len(entry["rows"]), limit), cache="hit", stale=False)
        return _envelope(entry, universe, limit=limit, cached=True, stale=False, filters=filters)

    # 2. Expired memory entry: serve stale immediately and refresh in the
    #    background (live included -- frames are <=5s tick-old by construction).
    if entry is not None and not force:
        _maybe_start_background_refresh(key, universe, fetch_limit)
        _log(t0, universe, limit, min(len(entry["rows"]), limit), cache="hit", stale=True)
        return _envelope(entry, universe, limit=limit, cached=True, stale=True, filters=filters)

    # 3. Closed-market miss: serve the disk-stale snapshot immediately on a
    #    cold start. Live requests skip this too -- a days-old disk frame is
    #    worse than blocking for one scan.
    if not force and not live:
        disk = _load_stale_snapshot(universe, fetch_limit)
        if disk is not None:
            _maybe_start_background_refresh(key, universe, fetch_limit)
            _log(t0, universe, limit, min(len(disk["rows"]), limit), cache="miss", stale=True)
            return _envelope(disk, universe, limit=limit, cached=False, stale=True, filters=filters)

    # 4. Force, live cold miss, or no disk snapshot: singleflight TV scan
    #    (blocks this request, but N concurrent requests collapse to one).
    try:
        result = _run_singleflight(key, universe, fetch_limit)
    except Exception as exc:
        # Upstream failure: serve whatever we have (memory or disk); otherwise
        # re-raise so the router can map it (503 for missing TV cookies, 502
        # for any other upstream failure). Warn once for the cookie fault.
        if isinstance(exc, TvCookiesUnavailable):
            warn_tv_cookies_unavailable_once(universe)
        with _cache_lock:
            entry = _cache.get(key)
        if entry is not None:
            _log(t0, universe, limit, min(len(entry["rows"]), limit), cache="hit", stale=True)
            return _envelope(entry, universe, limit=limit, cached=True, stale=True, filters=filters)
        disk = _load_stale_snapshot(universe, fetch_limit)
        if disk is not None:
            _log(t0, universe, limit, min(len(disk["rows"]), limit), cache="miss", stale=True)
            return _envelope(disk, universe, limit=limit, cached=False, stale=True, filters=filters)
        raise

    # Only a successful forced scan arms the cooldown; failure paths above
    # return stale/disk or re-raise before reaching here.
    if force:
        _note_force_scan(key, time.monotonic())

    entry = {
        "stored_at": result["stored_at"],
        "expires_at": result["stored_at"] + _ttl_seconds(universe),
        "as_of": result["as_of"],
        "update_mode": result["update_mode"],
        "rows": result["rows"],
        "aggregates": result.get("aggregates"),
    }
    _log(t0, universe, limit, min(len(entry["rows"]), limit), cache="miss", stale=False)
    return _envelope(entry, universe, limit=limit, cached=False, stale=False, filters=filters)
