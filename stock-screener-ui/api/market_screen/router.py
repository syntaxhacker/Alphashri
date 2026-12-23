"""Market screen router — GET /api/market/snapshot."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import logging
import threading
from collections import OrderedDict
from dataclasses import astuple
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse

from api.auth import get_current_user
from api.gzip_middleware import MIN_GZIP_BYTES, compresslevel_for_size
from .config import (
    ALLOWED_UNIVERSES,
    MAX_LIMIT,
    MAX_SYMBOLS,
    UNIVERSES,
    UNSERVABLE_UNIVERSES,
)
from .wire import WIRE_FORMAT_COLUMNS, dumps, normalize_format, to_columnar

#: Snapshot assembly is the single heaviest eager import at boot (~0.5 s), so
#: these names resolve on first request. They stay module-level globals so
#: tests keep patching ``api.market_screen.router.build_snapshot``.
SnapshotFilters = None
build_snapshot = None
parse_csv_param = None
select_rows = None


def _ensure_snapshot_imports():
    """Import snapshot helpers once; never overwrite an injected test double."""
    global SnapshotFilters, build_snapshot, parse_csv_param, select_rows
    if (
        SnapshotFilters is None
        or build_snapshot is None
        or parse_csv_param is None
        or select_rows is None
    ):
        from . import snapshot as _snapshot

        if SnapshotFilters is None:
            SnapshotFilters = _snapshot.SnapshotFilters
        if build_snapshot is None:
            build_snapshot = _snapshot.build_snapshot
        if parse_csv_param is None:
            parse_csv_param = _snapshot.parse_csv_param
        if select_rows is None:
            select_rows = _snapshot.select_rows
    return SnapshotFilters, build_snapshot, parse_csv_param, select_rows

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/market", tags=["market"])

_DEFAULT_UNIVERSE = "all_equity"


def _universe_description() -> str:
    """Build the Query docs from the registry so they cannot drift from it."""
    options = []
    for uid in ALLOWED_UNIVERSES:
        spec = UNIVERSES[uid]
        label = f"{uid} ({spec.label})" if spec.label else uid
        if uid == _DEFAULT_UNIVERSE:
            label += " (default)"
        if spec.us_index_id:
            label += " (US index members)"
        elif spec.currency == "USD":
            label += " (US large/mid/small caps listed on NASDAQ/NYSE/AMEX)"
        options.append(label)
    excluded = ", ".join(sorted(UNSERVABLE_UNIVERSES))
    return (
        f"Universe: {', '.join(options)}. {excluded} is intentionally unsupported "
        "(see UNSERVABLE_UNIVERSES in api/market_screen/config.py for why)."
    )


# Evaluated once at import time: FastAPI copies this into the OpenAPI schema.
_UNIVERSE_DESCRIPTION = _universe_description()

# Fixed so an upstream error string can never reach a 502 response.
_MARKET_SOURCE_UNAVAILABLE_DETAIL = {
    "code": "market_source_unavailable",
    "detail": "Upstream market data is temporarily unavailable. Retry shortly.",
}

#: Missing TradingView cookies is a dependency/configuration fault, not a
#: transient gateway error: 503 + Retry-After, with the same envelope the
#: global TvCookiesUnavailable handler uses.
_COOKIES_RETRY_AFTER_SEC = 60
_TV_COOKIES_UNAVAILABLE_DETAIL = {
    "code": "tradingview_unavailable",
    "message": "TradingView data source is unavailable.",
    "hint": "Retry shortly; if it persists, reconnect TradingView.",
    "retryable": True,
}

#: Encoding a full frame costs 130-170 ms of event-loop time, and consecutive
#: polls are served from the same cached snapshot. Four entries hold both wire
#: formats for the frames a poll cycle can land on (~7 MB of bodies at the
#: 3,229-row frame; the gzipped twin adds ~1.3 MB per entry) older entries are
#: evicted first.
_ENCODED_CACHE_MAX_ENTRIES = 4
#: (rows anchor, encoded entry) per encoded-body cache key. The ETag is a
#: quoted SHA-256 over the frame identity stored beside the body, computed once
#: on encode-miss -- a cache hit costs no hashing/serialization. The entry also
#: memoizes the gzipped body, so a repeat poll skips both the dump and the
#: deflate.
_encoded_cache: OrderedDict[tuple[Any, ...], tuple[list[dict[str, Any]], "_EncodedBody"]] = (
    OrderedDict()
)
_encoded_cache_lock = threading.Lock()


class _EncodedBody:
    """One wire body with its strong ETag and a lazily gzipped twin.

    Shared between cache hits, so the gzip result is computed once per body
    (under ``lock``, which is per entry and never held while the main cache
    lock is taken).
    """

    __slots__ = ("body", "etag", "gzip_body", "lock")

    def __init__(self, body: bytes, etag: str) -> None:
        self.body = body
        self.etag = etag
        self.gzip_body: bytes | None = None
        self.lock = threading.Lock()

#: The endpoint is authenticated and its payload is per-user-visible universe
#: state: never let a shared cache store it, and always revalidate (the ETag
#: check below is the revalidation).
_SNAPSHOT_CACHE_CONTROL = "private, no-cache"


def _encoded_cache_key(
    fmt: str,
    payload: dict[str, Any],
    symbols_key: tuple[str, ...],
    filters_key: tuple[Any, ...] = (),
) -> tuple[Any, ...]:
    """Identity of one encoded body.

    ``format`` keeps the two layouts apart, and ``symbols_key`` keeps filtered
    subsets apart -- two different filters of the same frame can share a length
    and their first/last rows (``[A,C,D]`` vs ``[A,B,D]``), so the requested
    symbols are the only exact identity for them. ``filters_key`` (the
    canonical snapshot-filter tuple) does the same for the snapshot filters.
    Facets and aggregates ride along via ``repr`` (never ``dumps``: a cache
    hit must stay encode-free) because they describe the pre-filter frame
    and can differ while the returned rows coincide.

    ``_envelope`` slices the cached frame per request, so the ``rows`` list is a
    new object every time while its row dicts are shared with the shape cache.
    The first row therefore identifies the frame; ``as_of``/``update_mode``
    separate two frames whose row dicts happen to be reused.

    ``age_sec`` is deliberately absent: it is recomputed from ``time.time()``
    on every request, so keying on it would miss on every poll and re-encode
    the frame the cache exists to avoid. A hit reuses the age captured at
    encode time, bounded by the frame's own TTL and the entry's LRU slot; the
    client drops the field (``MarketSnapshot`` carries ``asOf`` only).
    """
    rows = payload.get("rows") or []
    # The anchor id is only trustworthy while the row dict is alive -- the
    # cache entry holds the rows list, which keeps every dict referenced.
    anchor = id(rows[0]) if rows else 0
    return (
        fmt,
        symbols_key,
        filters_key,
        anchor,
        len(rows),
        payload.get("universe"),
        payload.get("as_of"),
        payload.get("update_mode"),
        payload.get("total"),
        bool(payload.get("cached")),
        bool(payload.get("stale")),
        payload.get("total_before_filter"),
        repr(payload.get("sectors")),
        repr(payload.get("cap_tier_counts")),
        repr(payload.get("aggregates")),
    )


def _strong_etag(
    fmt: str,
    symbols_key: tuple[str, ...],
    payload: dict[str, Any],
    filters_key: tuple[Any, ...] = (),
    rows_bytes: bytes | None = None,
) -> str:
    """Quoted strong validator for the snapshot *data* in ``payload``.

    Hashes the frame identity that determines the rows (format, symbol
    filter, snapshot filters, universe, ``as_of`` frame stamp, update mode,
    total, stale flag, row count and row content) plus the pre-filter
    facets and aggregates (``repr``) — deliberately excluding
    ``cached`` and ``age_sec``: both are per-response metadata the client
    drops (see ``_encoded_cache_key``), and including them would flip the
    tag on the first cache-hit poll after every scan, defeating the 304.
    Computed only on encode-miss and stored beside the body, so hits pay
    no hashing cost.

    ``rows_bytes`` is the wire encoding of ``payload["rows"]`` when the
    caller already produced it for the body; passing it avoids a second
    full encode of the rows.
    """
    rows = payload.get("rows") or []
    # Serialized rows (the wire encoder) rather than repr(): same determinism
    # for the same row dicts, at dumps cost instead of repr cost on the miss.
    material = b"|".join([
        fmt.encode("utf-8"),
        repr(symbols_key).encode("utf-8"),
        repr(filters_key).encode("utf-8"),
        str(payload.get("universe")).encode("utf-8"),
        str(payload.get("as_of")).encode("utf-8"),
        str(payload.get("update_mode")).encode("utf-8"),
        str(payload.get("total")).encode("utf-8"),
        str(bool(payload.get("stale"))).encode("utf-8"),
        str(len(rows)).encode("utf-8"),
        rows_bytes if rows_bytes is not None else dumps(rows),
        str(payload.get("total_before_filter")).encode("utf-8"),
        repr(payload.get("sectors")).encode("utf-8"),
        repr(payload.get("cap_tier_counts")).encode("utf-8"),
        repr(payload.get("aggregates")).encode("utf-8"),
    ])
    return f'"{hashlib.sha256(material).hexdigest()}"'


def _if_none_match_matches(header_value: str | None, etag: str) -> bool:
    """True when an ``If-None-Match`` value matches ``etag`` (or is ``*``)."""
    if not header_value:
        return False
    candidates = [part.strip() for part in header_value.split(",")]
    return "*" in candidates or etag in candidates


#: Placeholder value for the rows array while the rest of the envelope is
#: serialized: the rows are dumped exactly once and spliced in, so the body
#: and the strong ETag share one encode instead of paying for two.
_ROWS_MARKER = "\x00__snapshot_rows__\x00"
_ROWS_TOKEN = dumps(_ROWS_MARKER)


def _encode_json_body_and_etag(
    payload: dict[str, Any],
    fmt: str,
    symbols_key: tuple[str, ...],
    filters_key: tuple[Any, ...],
) -> tuple[bytes, str]:
    """``(dumps(payload), _strong_etag(...))`` with a single rows encode.

    The envelope keeps its key order (the marker replaces the existing
    ``rows`` value in place), so splicing the rows bytes into the serialized
    template is byte-identical to ``dumps(payload)``, and the ETag material
    is byte-identical to the old ``dumps(rows)`` call.
    """
    rows_bytes = dumps(payload.get("rows") or [])
    etag = _strong_etag(fmt, symbols_key, payload, filters_key, rows_bytes=rows_bytes)
    template = dumps({**payload, "rows": _ROWS_MARKER})
    if template.count(_ROWS_TOKEN) != 1:
        # A data string collided with the marker, so the splice would corrupt
        # the body: pay for the second full encode instead.
        return dumps(payload), etag
    return template.replace(_ROWS_TOKEN, rows_bytes), etag


def _encode_body(
    payload: dict[str, Any],
    fmt: str,
    symbols_key: tuple[str, ...],
    filters_key: tuple[Any, ...] = (),
) -> _EncodedBody:
    """Return the encoded entry, encoding at most once per key."""
    key = _encoded_cache_key(fmt, payload, symbols_key, filters_key)
    with _encoded_cache_lock:
        hit = _encoded_cache.get(key)
        if hit is not None:
            _encoded_cache.move_to_end(key)
            return hit[1]

    if fmt == WIRE_FORMAT_COLUMNS:
        body = dumps(to_columnar(payload))
        etag = _strong_etag(fmt, symbols_key, payload, filters_key)
    else:
        body, etag = _encode_json_body_and_etag(
            payload, fmt, symbols_key, filters_key
        )

    entry = _EncodedBody(body, etag)
    with _encoded_cache_lock:
        _encoded_cache[key] = (payload.get("rows") or [], entry)
        _encoded_cache.move_to_end(key)
        while len(_encoded_cache) > _ENCODED_CACHE_MAX_ENTRIES:
            _encoded_cache.popitem(last=False)
    return entry


def _gzip_body(entry: _EncodedBody) -> bytes:
    """The gzipped wire body, computed once per cached entry.

    Runs in a worker thread (the endpoint calls it via ``asyncio.to_thread``),
    so the ~60 ms level-1 deflate never blocks the event loop. The level comes
    from the same size policy as SizeAwareGZipMiddleware, so a body compressed
    here or by the middleware is compressed at the same level.
    """
    with entry.lock:
        if entry.gzip_body is None:
            entry.gzip_body = gzip.compress(
                entry.body,
                compresslevel=compresslevel_for_size(len(entry.body)),
                mtime=0,
            )
        return entry.gzip_body


def _reset_encoded_cache() -> None:
    """Drop every encoded body (tests; also the escape hatch after a schema change)."""
    with _encoded_cache_lock:
        _encoded_cache.clear()


@router.get(
    "/snapshot",
    summary="Market snapshot (NSE / US) for the one-page screener",
    # Both layouts are pre-encoded bytes, not a Pydantic model.
    response_model=None,
    dependencies=[Depends(get_current_user)],
)
async def market_snapshot(
    request: Request,
    universe: str = Query(
        default=_DEFAULT_UNIVERSE,
        description=_UNIVERSE_DESCRIPTION,
    ),
    limit: int = Query(
        default=MAX_LIMIT,
        ge=1,
        le=MAX_LIMIT,
        description="Max rows returned (1..4000).",
    ),
    symbols: str | None = Query(
        default=None,
        description=(
            "Optional comma-separated symbols (max 20). Filtered against the "
            "full cached snapshot, before `limit` is applied; unknown symbols "
            "are omitted."
        ),
    ),
    force: bool = Query(
        default=False,
        description="Bypass the in-process/disk cache and re-fetch from TradingView.",
    ),
    q: str | None = Query(
        default=None,
        description="Case-insensitive substring over symbol + name + sector.",
    ),
    price_min: float | None = Query(default=None, description="Minimum close price."),
    price_max: float | None = Query(default=None, description="Maximum close price."),
    change_min: float | None = Query(default=None, description="Minimum day change %."),
    change_max: float | None = Query(default=None, description="Maximum day change %."),
    mcap_min: float | None = Query(
        default=None,
        description="Minimum market cap in the universe-native unit: INR crore (India) / USD billions (US).",
    ),
    mcap_max: float | None = Query(
        default=None,
        description="Maximum market cap in the universe-native unit: INR crore (India) / USD billions (US).",
    ),
    rsi_min: float | None = Query(default=None, description="Minimum RSI."),
    rsi_max: float | None = Query(default=None, description="Maximum RSI."),
    relvol_min: float | None = Query(default=None, description="Minimum relative volume."),
    relvol_max: float | None = Query(default=None, description="Maximum relative volume."),
    gap_min: float | None = Query(default=None, description="Minimum overnight gap %."),
    gap_max: float | None = Query(default=None, description="Maximum overnight gap %."),
    range_vs_atr_min: float | None = Query(default=None, description="Minimum (day high-day low)/ATR."),
    to_52w_high_min: float | None = Query(default=None, description="Minimum signed % to 52W high."),
    to_52w_high_max: float | None = Query(default=None, description="Maximum signed % to 52W high."),
    from_52w_low_min: float | None = Query(default=None, description="Minimum signed % from 52W low."),
    from_52w_low_max: float | None = Query(default=None, description="Maximum signed % from 52W low."),
    volume_min: float | None = Query(default=None, description="Minimum volume."),
    value_traded_min: float | None = Query(default=None, description="Minimum traded value."),
    pe_max: float | None = Query(default=None, description="Maximum P/E ratio."),
    ps_max: float | None = Query(default=None, description="Maximum P/S ratio."),
    pb_max: float | None = Query(default=None, description="Maximum P/B ratio."),
    roe_min: float | None = Query(default=None, description="Minimum ROE %."),
    div_yield_min: float | None = Query(default=None, description="Minimum dividend yield."),
    fcf_yield_min: float | None = Query(
        default=None,
        description="Minimum FCF yield in the shipped fcf_yield ratio unit (fcf/mcap).",
    ),
    debt_to_equity_max: float | None = Query(default=None, description="Maximum debt-to-equity."),
    rev_yoy_min: float | None = Query(default=None, description="Minimum revenue YoY growth %."),
    eps_yoy_min: float | None = Query(default=None, description="Minimum EPS YoY growth %."),
    pe_pct_max: float | None = Query(default=None, description="Sector percentile gate: pct_pe <= value (0..1); skipped when pct_avail_pe is false."),
    ps_pct_max: float | None = Query(default=None, description="Sector percentile gate: pct_ps <= value (0..1); skipped when pct_avail_ps is false."),
    pb_pct_max: float | None = Query(default=None, description="Sector percentile gate: pct_pb <= value (0..1); skipped when pct_avail_pb is false."),
    roe_pct_min: float | None = Query(default=None, description="Sector percentile gate: pct_roe >= value (0..1); skipped when pct_avail_roe is false."),
    de_pct_max: float | None = Query(default=None, description="Sector percentile gate: pct_de <= value (0..1); skipped when pct_avail_de is false."),
    fcf_yield_pct_min: float | None = Query(default=None, description="Sector percentile gate: pct_fcf_yield >= value (0..1); skipped when pct_avail_fcf_yield is false."),
    rev_yoy_pct_min: float | None = Query(default=None, description="Sector percentile gate: pct_rev_yoy >= value (0..1); skipped when pct_avail_rev_yoy is false."),
    eps_yoy_pct_min: float | None = Query(default=None, description="Sector percentile gate: pct_eps_yoy >= value (0..1); skipped when pct_avail_eps_yoy is false."),
    off_52w_high_pct_min: float | None = Query(default=None, description="Sector percentile gate: pct_off_52w_high >= value (0..1); skipped when pct_avail_off_52w_high is false."),
    above_sma20: bool = Query(default=False, description="Only rows with close > SMA20 (strict)."),
    above_sma50: bool = Query(default=False, description="Only rows with close > SMA50 (strict)."),
    above_sma200: bool = Query(default=False, description="Only rows with close > SMA200 (strict)."),
    fno_only: bool = Query(default=False, description="Only F&O-segment rows."),
    sectors: str | None = Query(
        default=None,
        description="Comma-separated exact sector names; empty = all sectors.",
    ),
    cap_tiers: str | None = Query(
        default=None,
        description="Comma-separated cap tiers (case-insensitive); empty = all tiers.",
    ),
    response_format: str = Query(
        default="json",
        alias="format",
        description=(
            "Response layout: json (default, the object envelope with rows) or "
            "columns (columns-v1: fields + equal-length columns + meta). Both "
            "layouts are encoded once per cached snapshot and served from an "
            "in-process encoded-body cache."
        ),
    ),
) -> Response:
    """Return the whole NSE market (one TV scan) shaped for the screener.

    The (potentially 58s cold) TV scan runs off the event loop via
    ``asyncio.to_thread`` so it can never block other requests.

    ``symbols`` is optional. An empty or whitespace-only value (e.g.
    ``?symbols=``) means no filter and returns all rows; otherwise it filters
    the full snapshot to the requested symbols (max 20, deduplicated
    case-insensitively) and ``total`` is the number of matches. The filter runs
    before ``limit`` truncates the response, so a symbol outside the first
    ``limit`` rows of the universe is still found.

    Snapshot filters (all optional) are applied after shaping, so percentile
    ranks stay pre-gate; a bounded gate fails closed on a missing value and a
    percentile gate is skipped only when its ``pct_avail_*`` is false. The
    envelope carries pre-filter facets (``total_before_filter``, ``sectors``,
    ``cap_tier_counts``) and pre-gate ``aggregates``. With any snapshot filter
    active, ``total`` is the filtered count before ``limit``.

    ``format`` is the wire layout, not a different dataset: both layouts encode
    the same rows (``columns`` hoists the field names once and transposes the
    values; ``json`` keeps the object envelope with ``rows``). Validated before
    any scan so a typo cannot burn a TradingView call. Both layouts are encoded
    once per cached frame and served as bytes from the encoded-body cache; the
    gzipped body is memoized beside them, so a repeat poll with
    ``Accept-Encoding: gzip`` skips both the dump and the deflate. Everything
    else is still compressed by GZipMiddleware against the request's
    ``Accept-Encoding``.
    """
    # Imported per request on purpose: snapshot assembly is the single
    # heaviest eager import at boot (~0.5 s) and this module's constants are
    # now owned by config.py, so importing the router no longer needs it.
    SnapshotFilters, build_snapshot, parse_csv_param, select_rows = (
        _ensure_snapshot_imports()
    )

    try:
        fmt = normalize_format(response_format)
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_format", "message": str(exc)},
        ) from exc

    wanted: list[str] | None = None
    if symbols is not None:
        raw = [s.strip() for s in symbols.split(",") if s.strip()]
        # Dedupe case-insensitively (first occurrence wins) before the cap
        # check so repeated entries do not burn the symbol budget.
        seen: set[str] = set()
        wanted = []
        for s in raw:
            key = s.upper()
            if key in seen:
                continue
            seen.add(key)
            wanted.append(s)
        if len(wanted) > MAX_SYMBOLS:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "too_many_symbols",
                    "detail": f"symbols accepts at most {MAX_SYMBOLS} symbols",
                },
            )

    snapshot_filters = SnapshotFilters(
        price_min=price_min,
        price_max=price_max,
        change_min=change_min,
        change_max=change_max,
        mcap_min=mcap_min,
        mcap_max=mcap_max,
        rsi_min=rsi_min,
        rsi_max=rsi_max,
        relvol_min=relvol_min,
        relvol_max=relvol_max,
        gap_min=gap_min,
        gap_max=gap_max,
        range_vs_atr_min=range_vs_atr_min,
        volume_min=volume_min,
        value_traded_min=value_traded_min,
        pe_max=pe_max,
        ps_max=ps_max,
        pb_max=pb_max,
        roe_min=roe_min,
        div_yield_min=div_yield_min,
        fcf_yield_min=fcf_yield_min,
        debt_to_equity_max=debt_to_equity_max,
        rev_yoy_min=rev_yoy_min,
        eps_yoy_min=eps_yoy_min,
        to52w_high_min=to_52w_high_min,
        to52w_high_max=to_52w_high_max,
        from52w_low_min=from_52w_low_min,
        from52w_low_max=from_52w_low_max,
        pe_pct_max=pe_pct_max,
        ps_pct_max=ps_pct_max,
        pb_pct_max=pb_pct_max,
        roe_pct_min=roe_pct_min,
        de_pct_max=de_pct_max,
        fcf_yield_pct_min=fcf_yield_pct_min,
        rev_yoy_pct_min=rev_yoy_pct_min,
        eps_yoy_pct_min=eps_yoy_pct_min,
        off_52w_high_pct_min=off_52w_high_pct_min,
        above_sma20=above_sma20,
        above_sma50=above_sma50,
        above_sma200=above_sma200,
        fno_only=fno_only,
        sectors=parse_csv_param(sectors),
        cap_tiers=parse_csv_param(cap_tiers),
        q=q,
    )
    filters_active = snapshot_filters.is_active()

    # A symbol filter must see the whole universe: the TV scan truncates to
    # ``limit``, so filtering a 12-row frame can never find rank 400. Build the
    # full frame (the same one the prewarm task caches) and apply the cap after
    # the filter. The cached frame is therefore keyed on MAX_LIMIT -- the cache
    # stores the full snapshot, and the filter stays a response transform.
    # Snapshot filters get the same full-frame treatment for the same reason.
    frame_limit = MAX_LIMIT if (wanted or filters_active) else limit
    try:
        result = await asyncio.to_thread(
            build_snapshot, universe, frame_limit, force, snapshot_filters
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": "invalid_universe", "message": str(exc)},
        ) from exc
    except Exception as exc:  # upstream TV failure without a cached fallback
        from api.tv.client import TvCookiesUnavailable

        if isinstance(exc, TvCookiesUnavailable):
            # Config fault, not a 502: warn once (shared one-shot with the
            # snapshot module) and return a retryable 503 with Retry-After.
            from .snapshot import warn_tv_cookies_unavailable_once

            warn_tv_cookies_unavailable_once(universe)
            return JSONResponse(
                status_code=503,
                content={"detail": dict(_TV_COOKIES_UNAVAILABLE_DETAIL)},
                headers={"Retry-After": str(_COOKIES_RETRY_AFTER_SEC)},
            )
        logger.exception("market snapshot upstream failure universe=%s", universe)
        raise HTTPException(
            status_code=502, detail=dict(_MARKET_SOURCE_UNAVAILABLE_DETAIL)
        ) from exc

    if wanted:
        rows, matched = select_rows(result["rows"], wanted, limit)
        result = {**result, "rows": rows, "total": matched}
    elif filters_active:
        # build_snapshot already filtered over the full frame and set total
        # to the pre-cap matched count; apply the requested cap here.
        result = {**result, "rows": result["rows"][:limit]}

    symbols_key = tuple(sorted(s.upper() for s in wanted)) if wanted else ()
    filters_key = astuple(snapshot_filters) if filters_active else ()
    # Encoding (columnar transpose + double dumps for body/ETag) is the
    # priciest synchronous step left in this handler; keep it off the event
    # loop so concurrent frame completions cannot stall every other request.
    entry = await asyncio.to_thread(_encode_body, result, fmt, symbols_key, filters_key)
    headers = {"ETag": entry.etag, "Cache-Control": _SNAPSHOT_CACHE_CONTROL}
    # Unchanged poll: the client already holds these exact bytes. `force`
    # always returns the full body (a manual refresh must not 304).
    if not force and _if_none_match_matches(request.headers.get("if-none-match"), entry.etag):
        return Response(status_code=304, headers=headers)
    # Compress here for large cached bodies (level 1 for the multi-MB frame):
    # the gzipped bytes are memoized on the cache entry, so repeat polls skip
    # both the dump and the deflate, and GZipMiddleware passes the response
    # through untouched. Small bodies keep the old path, and a client without
    # gzip gets the identity body (the middleware still adds Vary for it).
    compressible = len(entry.body) >= MIN_GZIP_BYTES
    if compressible and "gzip" in request.headers.get("accept-encoding", ""):
        gz_body = await asyncio.to_thread(_gzip_body, entry)
        return Response(
            content=gz_body,
            media_type="application/json",
            headers={
                **headers,
                "Content-Encoding": "gzip",
                "Vary": "Accept-Encoding",
            },
        )
    return Response(content=entry.body, media_type="application/json", headers=headers)
