"""
Symbols API — symbol search and instrument loading.
"""

import asyncio
import heapq
import json
import sys
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, Dict, Any, List

from fastapi import APIRouter, Depends, HTTPException, Query

from api.auth import get_current_user

router = APIRouter(tags=["symbols"])

from db.database import SessionLocal
from db.models import Instrument
from api.tv import get_scanner_data, normalize_tv_symbol, to_tv_ticker
from trading.symbol_aliases import alias_map

_instruments_cache: List[Dict] = []
_instruments_loaded = False
#: Serialises the lazy instrument load. With no startup eager load, concurrent
#: first-use requests would otherwise each run the NSE_EQ query / parse the
#: instruments JSON before the cache is published.
_instruments_lock = threading.Lock()

#: Lowercase index for the per-keystroke local search, derived once per master
#: list (identity check) instead of re-lowercasing every symbol/name on every
#: request. ``source`` is the exact list object the rows were built from, so a
#: replaced cache can never serve stale rows.
_local_index_lock = threading.Lock()
_local_index: Dict[str, Any] = {"source": None, "rows": []}

#: F&O underlyings are re-derived hourly: the fallback source is the 43 MB
#: Upstox instruments file and search runs on every keystroke.
_FNO_CACHE: Dict[str, Any] = {"source": None, "ts": 0.0, "symbols": frozenset()}
_FNO_TTL_SECONDS = 3600

#: TV symbol search is driven by keystrokes, so repeated queries/backspaces must
#: not each POST to TradingView. One scan per (query, market, limit) per TTL,
#: with a singleflight so concurrent identical requests share the winner's work.
#: Distinct queries intentionally still scan once each — the key is the query.
_TV_SEARCH_TTL_SECONDS = 60.0
_TV_SEARCH_MAX_ENTRIES = 128
_TV_SEARCH_WAIT_SECONDS = 30.0
_tv_search_monotonic = time.monotonic  # patchable in tests; wall clock cannot extend a window


@dataclass(frozen=True)
class _TvSearchKey:
    query: str
    market: str
    limit: int


@dataclass
class _TvSearchEntry:
    stored_at: float
    results: list[dict]


@dataclass
class _TvSearchFlight:
    event: threading.Event = field(default_factory=threading.Event)
    results: list[dict] | None = None
    exc: BaseException | None = None


#: OrderedDict doubles as the LRU: first key is the least recently used.
_tv_search_cache: OrderedDict[_TvSearchKey, _TvSearchEntry] = OrderedDict()
_tv_search_cache_lock = threading.RLock()
_tv_search_inflight: dict[_TvSearchKey, _TvSearchFlight] = {}
_tv_search_inflight_lock = threading.Lock()


def clear_tv_search_cache() -> None:
    """Drop cached search results (in-flight scans are left alone)."""
    with _tv_search_cache_lock:
        _tv_search_cache.clear()


def _load_instruments():
    global _instruments_cache, _instruments_loaded

    if _instruments_loaded:
        return _instruments_cache

    # Double-checked locking: one caller runs the load; concurrent first-use
    # callers block here and then reuse the cache the winner published instead
    # of repeating the NSE_EQ query / instruments JSON parse.
    with _instruments_lock:
        if _instruments_loaded:
            return _instruments_cache

        db_error = None
        rows: List[Dict] = []
        try:
            # Only search_symbols consumes this cache; it reads these four keys.
            # Projecting them keeps the cold-start load off the wide instrument row.
            with SessionLocal() as db:
                instruments = (
                    db.query(
                        Instrument.trading_symbol,
                        Instrument.name,
                        Instrument.isin,
                        Instrument.segment,
                    )
                    .filter(Instrument.segment == 'NSE_EQ')
                    .all()
                )
            rows = [
                {
                    "trading_symbol": symbol,
                    "name": name,
                    "isin": isin,
                    "segment": segment,
                }
                for symbol, name, isin, segment in instruments
            ]
        except Exception as e:
            db_error = e

        if rows:
            _instruments_cache = rows
            _instruments_loaded = True
            print(f"✅ Loaded {len(rows)} instruments from database")
            return _instruments_cache

        # Live envs can have an empty instruments table (seed_instruments.py is
        # manual and never runs at startup), which used to cache [] forever and
        # silently break every local-only caller. Fall back to the shared
        # instruments JSON file — the same source the options endpoints use.
        if db_error is not None:
            print(
                f"⚠️ Failed to load instruments from database: {db_error} "
                f"— falling back to instruments file {_instruments_json_path()}"
            )
        else:
            print(
                "⚠️ Database has 0 NSE_EQ instruments — falling back to "
                f"instruments file {_instruments_json_path()}"
            )
        rows = _load_instruments_from_file()
        if rows:
            _instruments_cache = rows
            _instruments_loaded = True
            print(
                f"✅ Loaded {len(rows)} instruments from {_instruments_json_path()} "
                "(database instruments empty/unavailable)"
            )
            return _instruments_cache

        # Leave _instruments_loaded False: an empty/failed load must not latch
        # for the process lifetime — a later DB seed or instruments file is
        # picked up by the next load instead of requiring a restart. (Same
        # retryable latch fix on both the empty and exception paths.)
        _instruments_cache = []
        return _instruments_cache


def _instruments_json_path() -> Path:
    return (
        Path(__file__).resolve().parents[2]
        / "upstox_trader"
        / "config_and_utils"
        / "nse_instruments.json"
    )


def _load_instruments_from_file() -> List[Dict]:
    """Project NSE_EQ rows from the shared instruments JSON file.

    Same four-key projection as the DB load. An unreadable file or one with
    no NSE_EQ rows logs loudly (with the path) and returns [] — callers must
    not cache that outcome (see _load_instruments).
    """
    path = _instruments_json_path()
    from utils import instrument_master

    if not path.exists():
        print(
            f"🚨 Symbol search unavailable: database instruments empty and "
            f"instruments file unreadable ({path}): file not found"
        )
        return []
    try:
        # Shared process-wide parse (strict: a corrupt file still raises).
        records = instrument_master.load_instruments(path, strict=True)
    except Exception as exc:
        print(
            f"🚨 Symbol search unavailable: database instruments empty and "
            f"instruments file unreadable ({path}): {exc}"
        )
        return []
    rows = [
        {
            "trading_symbol": rec.get("trading_symbol") or "",
            "name": rec.get("name") or "",
            "isin": rec.get("isin") or "",
            "segment": rec.get("segment") or "",
        }
        for rec in records or []
        if isinstance(rec, dict)
        and rec.get("segment") == "NSE_EQ"
        and rec.get("trading_symbol")
    ]
    if not rows:
        print(
            f"🚨 Symbol search unavailable: instruments file {path} "
            "contains 0 NSE_EQ rows"
        )
    return rows


def _fno_symbols_from_records(records) -> set:
    """Equity underlyings that actually have NSE_FO contracts.

    Both CE and PE rows prove F&O membership; index derivatives are excluded
    because they carry ``asset_type == "INDEX"``.
    """
    symbols: set = set()
    for rec in records or []:
        if not isinstance(rec, dict):
            continue
        if rec.get("segment") != "NSE_FO":
            continue
        asset_type = rec.get("asset_type") or rec.get("underlying_type")
        if str(asset_type or "").upper() != "EQUITY":
            continue
        underlying = rec.get("underlying_symbol") or rec.get("asset_symbol")
        underlying = str(underlying or "").strip().upper()
        if underlying:
            symbols.add(underlying)
    return symbols


def _has_fo_records(records) -> bool:
    return any(
        isinstance(rec, dict) and rec.get("segment") == "NSE_FO"
        for rec in records or []
    )


def _load_fno_symbols_from_file() -> set:
    """Parse the shared instruments file (the option-chain endpoints' source)."""
    try:
        with open(_instruments_json_path(), encoding="utf-8") as fh:
            records = json.load(fh)
    except Exception as exc:
        print(f"⚠️ Failed to load F&O instruments: {exc}")
        return set()
    return _fno_symbols_from_records(records)


def _fno_underlyings(instruments) -> frozenset:
    """F&O equity underlyings known to the loaded instrument dataset.

    The NSE_EQ-only cache contains no derivative rows, so in that case the
    canonical instruments file is used. A dataset that *does* carry NSE_FO
    rows but no usable equity contracts yields an empty set — callers must
    return no results rather than fall back to non-F&O stocks.
    """
    now = time.monotonic()
    cached = _FNO_CACHE.get("symbols")
    if (
        _FNO_CACHE.get("source") is instruments
        and cached is not None
        and now - _FNO_CACHE.get("ts", 0.0) < _FNO_TTL_SECONDS
    ):
        return cached

    symbols = _fno_symbols_from_records(instruments)
    if not symbols and not _has_fo_records(instruments):
        symbols = _load_fno_symbols_from_file()

    result = frozenset(symbols)
    _FNO_CACHE.update({"source": instruments, "ts": now, "symbols": result})
    return result


def _current_instruments() -> List[Dict]:
    _main = sys.modules.get('api_server_fastapi')
    cache = _main._instruments_cache if _main and hasattr(_main, '_instruments_cache') else _instruments_cache
    return cache if _main and hasattr(_main, '_instruments_loaded') and _main._instruments_loaded else _load_instruments()


def _local_index_rows(instruments: List[Dict]) -> list[tuple]:
    """``(symbol, name, isin, symbol_lower, name_lower)`` for NSE_EQ rows.

    Built once per master list and reused by every keystroke. Only the fields
    the local search reads are kept, and the lowercase forms are computed here
    instead of twice per row per request.
    """
    with _local_index_lock:
        if _local_index["source"] is instruments:
            return _local_index["rows"]
    rows = [
        (
            inst.get('trading_symbol', '') or '',
            inst.get('name', '') or '',
            inst.get('isin', '') or '',
            (inst.get('trading_symbol', '') or '').lower(),
            (inst.get('name', '') or '').lower(),
        )
        for inst in instruments
        if inst.get('segment') == 'NSE_EQ'
    ]
    with _local_index_lock:
        _local_index["source"] = instruments
        _local_index["rows"] = rows
    return rows


def _search_local(
    instruments: List[Dict],
    query_lower: str,
    limit: int,
    fno_symbols: Optional[frozenset] = None,
) -> list[dict]:
    """Ranked local matches, identical to the historical full scan + sort.

    The scan is the same predicate/scoring as before, but over the lowercase
    index and with a bounded top-``limit`` heap instead of materialising and
    sorting every match. The heap rank ``(score, -len(symbol), -seq)`` refines
    the stable ``(-score, len(symbol))`` order with the insertion sequence, so
    the selected rows and their order are exactly the first ``limit`` of the
    full sort.

    ``fno_symbols`` is ``None`` when no F&O filter was requested; an empty set
    means "F&O requested but no contracts known" and filters every row out
    (never falls back to non-F&O stocks).
    """
    short_query = len(query_lower) <= 2
    if limit <= 0:
        return []
    kept: list[tuple] = []  # min-heap: worst retained rank on top
    for seq, (symbol, name, isin, symbol_lower, name_lower) in enumerate(
        _local_index_rows(instruments)
    ):
        if fno_symbols is not None and symbol.upper() not in fno_symbols:
            continue

        symbol_match = query_lower in symbol_lower
        name_match = query_lower in name_lower
        if not (symbol_match or name_match):
            continue

        is_symbol_prefix = symbol_lower.startswith(query_lower)
        if is_symbol_prefix:
            score = 100
        elif symbol_lower == query_lower:
            score = 95
        elif symbol_match:
            score = 80
        elif name_lower.startswith(query_lower):
            score = 75
        else:
            score = 40 if name_match else 30

        # Short queries keep only strong symbol-prefix matches.
        if short_query and not is_symbol_prefix:
            continue

        rank = (score, -len(symbol), -seq)
        row = {'symbol': symbol, 'name': name, 'isin': isin, 'score': score}
        if len(kept) < limit:
            heapq.heappush(kept, (rank, seq, row))
        elif rank > kept[0][0]:
            heapq.heapreplace(kept, (rank, seq, row))

    ordered = sorted(kept, key=lambda item: (-item[2]['score'], len(item[2]['symbol']), item[1]))
    results = [item[2] for item in ordered]
    for row in results:
        del row['score']
    return results


def _scan_tv(q: str, limit: int = 10, market: str = "india") -> list[dict]:
    """
    One uncached TradingView symbol scan (Query + col + .like()).

    Uses TV's scanner 'match' operation on the company name field (works well for
    partial searches like "id" -> Vodafone Idea / IDEA, "tata", etc).
    For very short queries (len<=2) only returns strong symbol prefix matches
    so that results stay small and relevant ("few results").
    Exceptions propagate so the cache never stores a failed scan.
    """
    from tradingview_screener import Query, col

    query = (q or "").strip()
    if not query:
        return []
    ql = query.lower()

    try:
        tvq = (
            Query()
            .set_markets(market)
            .select("ticker", "name", "close", "market_cap_basic")
            .where(col("name").like(ql))
            .order_by("market_cap_basic", ascending=False)
            .limit(200)
        )
        _, df = get_scanner_data(tvq)
        if df is None or df.empty:
            return []

        # The tradingview_screener DF is known to sometimes emit the ticker/symbol
        # as the first column (and occasionally with a duplicate 'ticker' label).
        # Use positional iloc for the first two columns for robustness — we don't
        # care about the exact pandas column names/labels.
        if df.empty:
            tickers = []
            names = []
        else:
            tickers = df.iloc[:, 0].astype(str).str.strip().tolist()
            # name is usually labeled 'name' (even when ticker is duplicated).
            # Fall back to iloc[2] (observed layout: ticker_val, ticker_null, name, ...)
            name_col = None
            for c in df.columns:
                if str(c).lower() == "name":
                    name_col = c
                    break
            if name_col is not None:
                names = df[name_col].astype(str).str.strip().tolist()
            else:
                names = (df.iloc[:, 2].astype(str).str.strip().tolist()
                         if df.shape[1] > 2 else tickers)

        out: list[dict] = []
        seen: set[str] = set()
        for full, nm in zip(tickers, names):
            if not full:
                continue
            nm = (nm or "").strip() or full

            # Normalize to bare symbol (NSE:IDEA -> IDEA). Prefer NSE over BSE dups.
            up = full.upper()
            if up.startswith("NSE:"):
                sym = up[4:]
            elif up.startswith("BSE:"):
                sym = up[4:]
            else:
                sym = up

            # Normalize using our shared TV <-> local instrument rule so that
            # 'BAJAJ_AUTO' from TV becomes 'BAJAJ-AUTO' (matching local Instrument),
            # 'NSE:IDEA' becomes 'IDEA', etc. This is the "normalized manner".
            sym = normalize_tv_symbol(sym or full)

            if not sym or sym in seen:
                continue

            sl = sym.lower()
            nl = nm.lower()

            if sl == ql:
                sc = 100
            elif sl.startswith(ql):
                sc = 95
            elif ql in sl:
                sc = 80
            elif nl.startswith(ql):
                sc = 70
            elif ql in nl:
                sc = 50
            else:
                sc = 30

            # For short queries ("id", "ta", etc) keep only the best symbol prefix matches
            # so we return *few* relevant results (e.g. IDEA for Vodafone Idea) instead of
            # every name containing the letters.
            if len(ql) <= 2 and sc < 80:
                continue

            out.append({
                "symbol": sym,
                "name": nm,
                "isin": "",
                "score": sc,
            })
            seen.add(sym)

        out.sort(key=lambda x: (-x.get("score", 0), len(x.get("symbol", ""))))
        out = out[:limit]
        for r in out:
            r.pop("score", None)
        return out
    except Exception as exc:
        print(f"⚠️ _search_tv (tradingview_screener) failed for q={q!r}: {exc}")
        raise


def _claim_tv_search(key: _TvSearchKey) -> tuple[_TvSearchFlight, bool]:
    """Return ``(flight, is_winner)``; a finished failed slot is discarded."""
    with _tv_search_inflight_lock:
        flight = _tv_search_inflight.get(key)
        if flight is not None and not (flight.exc is not None and flight.event.is_set()):
            return flight, False
        _tv_search_inflight.pop(key, None)
        flight = _TvSearchFlight()
        _tv_search_inflight[key] = flight
        return flight, True


def _finish_tv_search(key: _TvSearchKey, flight: _TvSearchFlight) -> None:
    """Publish the winner's outcome; pop before signalling so late callers hit cache."""
    with _tv_search_inflight_lock:
        if _tv_search_inflight.get(key) is flight:
            _tv_search_inflight.pop(key, None)
    flight.event.set()


def _search_tv_cached(q: str, limit: int = 10, market: str = "india") -> list[dict]:
    """One scan per normalized (query, market, limit) per TTL window.

    Concurrent identical requests share a singleflight; a failed scan raises to
    every waiter and is never stored. Callers get fresh dicts so mutating a
    result cannot corrupt later hits.
    """
    key = _TvSearchKey(
        (q or "").strip().lower(),
        (market or "india").strip().lower(),
        int(limit),
    )
    now = _tv_search_monotonic()
    with _tv_search_cache_lock:
        entry = _tv_search_cache.get(key)
        if entry is not None and now < entry.stored_at + _TV_SEARCH_TTL_SECONDS:
            _tv_search_cache.move_to_end(key)
            return [dict(r) for r in entry.results]

    flight, winner = _claim_tv_search(key)
    if not winner:
        if not flight.event.wait(_TV_SEARCH_WAIT_SECONDS):
            raise TimeoutError(f"TV symbol search singleflight timed out for {key}")
        if flight.exc is not None:
            raise flight.exc
        return [dict(r) for r in (flight.results or [])]

    try:
        results = _scan_tv(q, limit, market)
        with _tv_search_cache_lock:
            if len(_tv_search_cache) >= _TV_SEARCH_MAX_ENTRIES:
                _tv_search_cache.popitem(last=False)
            _tv_search_cache[key] = _TvSearchEntry(_tv_search_monotonic(), results)
            _tv_search_cache.move_to_end(key)
        flight.results = results
        return [dict(r) for r in results]
    except BaseException as exc:
        flight.exc = exc
        raise
    finally:
        _finish_tv_search(key, flight)


def _search_tv(q: str, limit: int = 10, market: str = "india") -> list[dict]:
    """Cached symbol search; an empty query or an upstream failure yields []."""
    if not (q or "").strip():
        return []
    try:
        return _search_tv_cached(q, limit, market)
    except Exception:
        return []


@router.get("/api/symbols/search")
async def search_symbols(
    q: str = Query(..., min_length=1, description="Search query"),
    limit: int = Query(10, ge=1, le=50, description="Max results"),
    source: str = Query("local", description="Search source: 'local' (DB instruments, default), 'tv' (tradingview_screener lib via Query+col.like), 'auto' (prefer local, fallback to tv)"),
    fno: bool = Query(False, description="Only return underlyings that have NSE_FO equity contracts"),
):
    # FastAPI supplies actual str for source via the Query default when using the router.
    # When calling this function directly from python (tests, scripts) the default value
    # is the Query(...) descriptor object itself — guard against it.
    if not isinstance(source, str):
        source = "local"
    if not isinstance(fno, bool):
        fno = False
    src = (source or "local").lower().strip()
    if src not in ("local", "tv", "auto"):
        src = "local"

    if src == "tv" and not fno:
        instruments = []
    else:
        # Lazy-load off the event loop on first use (file fallback can read ~45 MB).
        instruments = await asyncio.to_thread(_current_instruments)

    qq = q.strip() if isinstance(q, str) else ""
    if not qq:
        # An empty trimmed query matches every row via containment; mirror
        # the TV branch's empty guard in the normal 200-empty shape.
        resolved_source = (
            "tv" if src == "tv" or (src == "auto" and not instruments) else "local"
        )
        return {"results": [], "query": "", "total": 0, "source": resolved_source}

    # The file fallback parses ~45 MB; keep it off the event loop on first hit.
    fno_symbols = (
        await asyncio.to_thread(_fno_underlyings, instruments)
        if fno
        else frozenset()
    )

    if src == "tv":
        tv_results = await asyncio.to_thread(_search_tv, q, limit)
        if fno:
            tv_results = [r for r in tv_results if str(r.get("symbol") or "").upper() in fno_symbols]
        qq = (q or "").strip()
        return {"results": tv_results, "query": qq, "total": len(tv_results), "source": "tv"}

    if src == "auto" and (not instruments or len(instruments) == 0):
        tv_results = await asyncio.to_thread(_search_tv, q, limit)
        if fno:
            tv_results = [r for r in tv_results if str(r.get("symbol") or "").upper() in fno_symbols]
        qq = (q or "").strip()
        return {"results": tv_results, "query": qq, "total": len(tv_results), "source": "tv"}

    if not instruments:
        qq = (q or "").strip()
        return {"results": [], "query": qq, "total": 0, "source": "local"}

    qq = (q or "").strip()
    # Exact alias-key queries (e.g. LTIM) surface the stored target (LTM);
    # qq itself is echoed unchanged in the response.
    query_lower = (alias_map().get(qq.upper()) or qq).lower()

    # Pure CPU over the whole master: keep it off the event loop like the
    # instrument load above.
    results = await asyncio.to_thread(
        _search_local, instruments, query_lower, limit,
        fno_symbols if fno else None,
    )

    return {"results": results, "query": qq, "total": len(results), "source": "local"}


def _require_admin(user=Depends(get_current_user)):
    """Admin-only gate for debug surfaces; 403 for authenticated non-admins."""
    if not getattr(user, "is_admin", False):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


@router.get("/api/instruments/debug")
async def debug_instruments(user=Depends(_require_admin)):
    from db.database import SessionLocal
    from db.models import Instrument

    def _query():
        # Lazy-load on first use (debug is a use) so this endpoint reflects the
        # same cache state as symbol search without requiring startup preload.
        _current_instruments()
        db = SessionLocal()
        try:
            total = db.query(Instrument).count()
            nse_eq = db.query(Instrument).filter(Instrument.segment == 'NSE_EQ').count()
            sample = db.query(Instrument).filter(Instrument.segment == 'NSE_EQ').limit(3).all()
            return {
                "total_instruments": total,
                "nse_eq_count": nse_eq,
                "cache_loaded": _instruments_loaded,
                "cache_size": len(_instruments_cache),
                "sample": [s.to_dict() for s in sample]
            }
        finally:
            db.close()

    return await asyncio.to_thread(_query)
