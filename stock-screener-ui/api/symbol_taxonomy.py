"""Symbol taxonomy — "where does this symbol belong?" in one cached read.

Endpoint: ``GET /api/symbols/{symbol}/taxonomy?market=india``

The answer is assembled ONLY from local, recorded sources. It never calls
TradingView (or any other network service) on the request path: the TradingView
frame is consumed once, offline, by ``scripts/market/build_symbol_taxonomy.py``
which writes ``data/symbol_taxonomy.json``. The endpoint reads that snapshot.

Sources (never invented; see docs/symbol-taxonomy.md):
  * NIFTY 50 membership + weights: ``api.reports_api.movers.NIFTY50_WEIGHTS``
    (Tickertape 2026-10-15 snapshot) — always available.
  * Other indices (NIFTY 100/200/500/MIDCP/NXT50 ...): optional
    ``data/index_membership.json`` registry. Absent => only NIFTY 50.
  * Themes: ``data/themes.json`` seed merged with active DB ``Theme`` membership
    (``api.sector._load_theme_membership``). DB unavailable => seed only.
  * Sector / industry: optional ``data/symbol_taxonomy.json`` snapshot. Absent
    => both ``null`` (not guessed).
  * Name / exchange / F&O: best-effort from the canonical instrument cache
    (``api.symbols``). Unavailable => ``null`` name/exchange and ``null``
    tradability flags (omitted rather than guessed).

The built record is cached for 24 h (in-process -> Redis -> disk, all fail-soft)
so hovers do not rebuild it. ``as_of`` is the (IST) build time of the cached
record; each index carries its own membership ``as_of``. ``source`` names every
contributing source and every absent one.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

import config
from api.utils import make_cache_helpers

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/symbols", tags=["symbols"])

# ===== Paths / constants =====

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
THEME_SEED_PATH = DATA_DIR / "themes.json"
ALIASES_PATH = DATA_DIR / "symbol_aliases.json"
INDEX_REGISTRY_PATH = DATA_DIR / "index_membership.json"
TAXONOMY_SNAPSHOT_PATH = DATA_DIR / "symbol_taxonomy.json"

NIFTY50_ID = "NIFTY50"
NIFTY50_NAME = "NIFTY 50"
NIFTY50_SOURCE = "NIFTY50_WEIGHTS (Tickertape 2026-10-15)"
NIFTY50_AS_OF = "2026-10-15"

SUPPORTED_MARKETS = ("india",)

CACHE_TTL_SEC = 24 * 60 * 60
_CACHE_REDIS_PREFIX = "symbols:taxonomy:"
_DISK_CACHE_DIR = ROOT / "experiments" / "data" / "symbol_taxonomy_cache"

# ===== Response shape =====


class IndexMembership(BaseModel):
    id: str
    name: str
    weight_pct: Optional[float] = None
    as_of: Optional[str] = None


class ThemeMembership(BaseModel):
    slug: str
    name: str
    category: Optional[str] = None


class Tradability(BaseModel):
    fno: Optional[bool] = None
    options: Optional[bool] = None
    index: Optional[bool] = None


class SymbolTaxonomyResponse(BaseModel):
    symbol: str
    market: str
    exchange: Optional[str] = None
    name: Optional[str] = None
    as_of: str
    source: str
    indices: list[IndexMembership] = Field(default_factory=list)
    sector: Optional[str] = None
    industry: Optional[str] = None
    themes: list[ThemeMembership] = Field(default_factory=list)
    tradability: Tradability = Field(default_factory=Tradability)
    universes: list[str] = Field(default_factory=list)


class TaxonomyNotFound(Exception):
    """No recorded evidence for the symbol (or an unsupported market)."""


# ===== Cache: 24 h, in-process -> Redis -> disk, all fail-soft =====

_mem_cache: dict[str, tuple[float, dict]] = {}
_mem_lock = threading.Lock()
_flights: dict[str, threading.Lock] = {}
_flights_guard = threading.Lock()
_clock = time.monotonic  # patchable in tests; a monotonic clock cannot extend a window

# Static seed/snapshot files are local and change only on rebuild/deploy.
# Cache parsed JSON by mtime so request builds do not re-read/re-parse them.
_static_json_cache: dict[str, tuple[int, Any]] = {}
_static_json_lock = threading.Lock()

_get_cache_path, _get_meta_path, _read_cache, _write_cache = make_cache_helpers(
    _DISK_CACHE_DIR, CACHE_TTL_SEC
)


def _clear_cache() -> None:
    """Drop the in-process taxonomy cache (test/refresh hook)."""
    with _mem_lock:
        _mem_cache.clear()
    with _static_json_lock:
        _static_json_cache.clear()


def _flight_lock(key: str) -> threading.Lock:
    with _flights_guard:
        return _flights.setdefault(key, threading.Lock())


def _cache_get(key: str) -> Optional[dict]:
    with _mem_lock:
        entry = _mem_cache.get(key)
        if entry is not None and _clock() - entry[0] < CACHE_TTL_SEC:
            return entry[1]
    # Redis (shared across workers); cache_get is a no-op when Redis is down.
    try:
        from cache.redis_client import cache_get

        value = cache_get(_CACHE_REDIS_PREFIX + key)
        if isinstance(value, dict):
            with _mem_lock:
                _mem_cache[key] = (_clock(), value)
            return value
    except Exception:  # pragma: no cover - Redis optional
        pass
    # Disk JSON + TTL meta (survives a restart).
    try:
        value = _read_cache(key)
        if isinstance(value, dict):
            with _mem_lock:
                _mem_cache[key] = (_clock(), value)
            return value
    except Exception:  # pragma: no cover - disk optional
        pass
    return None


def _cache_put(key: str, value: dict) -> None:
    with _mem_lock:
        _mem_cache[key] = (_clock(), value)
    try:
        from cache.redis_client import cache_set

        cache_set(_CACHE_REDIS_PREFIX + key, value, ttl=CACHE_TTL_SEC)
    except Exception:  # pragma: no cover - Redis optional
        pass
    try:
        _write_cache(key, value)
    except Exception:  # pragma: no cover - disk optional
        pass


# ===== Source loaders (module-level seams; all fail-soft / never invented) =====

_ALIASES: Optional[dict[str, str]] = None


def _load_aliases() -> dict[str, str]:
    global _ALIASES
    if _ALIASES is not None:
        return _ALIASES
    try:
        raw = json.loads(ALIASES_PATH.read_text(encoding="utf-8"))
        _ALIASES = {
            str(k).strip().upper(): str(v).strip().upper()
            for k, v in (raw.get("aliases") or {}).items()
        }
    except Exception as exc:
        logger.warning("symbol_taxonomy: aliases unavailable: %s", exc)
        _ALIASES = {}
    return _ALIASES


def _normalize_symbol(symbol: Any) -> str:
    """TV/prefix/alias -> canonical bare NSE symbol (single source of truth)."""
    from api.tv.symbols import normalize_tv_symbol

    sym = normalize_tv_symbol(symbol)
    if not sym:
        return ""
    return _load_aliases().get(sym, sym)


def _load_nifty50() -> dict[str, float]:
    try:
        from api.reports_api.movers import NIFTY50_WEIGHTS

        return {str(k).strip().upper(): float(v) for k, v in NIFTY50_WEIGHTS.items()}
    except Exception as exc:
        logger.warning("symbol_taxonomy: NIFTY50 weights unavailable: %s", exc)
        return {}


def _empty_registry() -> dict:
    return {"as_of": None, "source": None, "indices": []}


def _normalize_registry(raw: Any) -> dict:
    """Validate/normalise data/index_membership.json; skip empty indices.

    An index with no listed symbols contributes nothing (no fabricated members).
    """
    if not isinstance(raw, dict):
        return _empty_registry()
    out: list[dict] = []
    for entry in raw.get("indices") or []:
        if not isinstance(entry, dict):
            continue
        iid = str(entry.get("id") or "").strip().upper()
        symbols = {
            str(s).strip().upper() for s in (entry.get("symbols") or []) if str(s).strip()
        }
        if not iid or not symbols:
            continue
        weights: dict[str, float] = {}
        for sym, weight in (entry.get("weights") or {}).items():
            try:
                weights[str(sym).strip().upper()] = float(weight)
            except (TypeError, ValueError):
                continue
        out.append(
            {
                "id": iid,
                "name": str(entry.get("name") or iid).strip() or iid,
                "as_of": entry.get("as_of") or raw.get("as_of"),
                "source": entry.get("source") or raw.get("source"),
                "symbols": symbols,
                "weights": weights,
            }
        )
    return {"as_of": raw.get("as_of"), "source": raw.get("source"), "indices": out}


def _load_index_registry() -> dict:
    """Optional registry; absent/invalid => no extra indices (only NIFTY 50)."""
    try:
        if not INDEX_REGISTRY_PATH.exists():
            return _empty_registry()
        mtime_ns = INDEX_REGISTRY_PATH.stat().st_mtime_ns
        key = f"index_registry:{INDEX_REGISTRY_PATH}"
        with _static_json_lock:
            entry = _static_json_cache.get(key)
            if entry is not None and entry[0] == mtime_ns:
                return entry[1]
        value = _normalize_registry(json.loads(INDEX_REGISTRY_PATH.read_text(encoding="utf-8")))
        with _static_json_lock:
            _static_json_cache[key] = (mtime_ns, value)
        return value
    except Exception as exc:
        logger.warning("symbol_taxonomy: index registry unavailable: %s", exc)
        return _empty_registry()


def _load_theme_seed() -> dict[str, dict]:
    try:
        mtime_ns = THEME_SEED_PATH.stat().st_mtime_ns
    except Exception as exc:
        logger.warning("symbol_taxonomy: theme seed unavailable: %s", exc)
        return {}
    key = f"theme_seed:{THEME_SEED_PATH}"
    with _static_json_lock:
        entry = _static_json_cache.get(key)
        if entry is not None and entry[0] == mtime_ns:
            return entry[1]
    try:
        raw = json.loads(THEME_SEED_PATH.read_text(encoding="utf-8"))
        out: dict[str, dict] = {}
        for entry in raw or []:
            if not isinstance(entry, dict):
                continue
            slug = str(entry.get("slug") or "").strip()
            if not slug:
                continue
            symbols = {
                str(s).strip().upper() for s in (entry.get("symbols") or []) if str(s).strip()
            }
            out[slug] = {
                "name": str(entry.get("name") or slug),
                "category": entry.get("category"),
                "symbols": symbols,
            }
        with _static_json_lock:
            _static_json_cache[key] = (mtime_ns, out)
        return out
    except Exception as exc:
        logger.warning("symbol_taxonomy: theme seed unavailable: %s", exc)
        return {}


def _load_theme_db() -> tuple[dict, dict]:
    """Active DB Theme membership. Fail-soft => ({}, {}) (seed still used)."""
    try:
        from api.sector import _load_theme_membership

        info, members = _load_theme_membership()
        return info or {}, members or {}
    except Exception as exc:
        logger.warning("symbol_taxonomy: DB theme membership unavailable: %s", exc)
        return {}, {}


def _merge_themes(
    seed: dict[str, dict], db_info: dict, db_members: dict
) -> tuple[dict[str, dict], dict[str, set]]:
    """Union seed + DB membership; DB ``name``/``category`` win when present."""
    info: dict[str, dict] = {}
    members: dict[str, set] = {}
    for slug, row in (seed or {}).items():
        info[slug] = {"name": row.get("name") or slug, "category": row.get("category")}
        members[slug] = set(row.get("symbols") or set())
    for slug, row in (db_info or {}).items():
        prev = info.get(slug, {})
        info[slug] = {
            "name": row.get("name") or prev.get("name") or slug,
            "category": row.get("category") or prev.get("category"),
        }
    for slug, syms in (db_members or {}).items():
        members.setdefault(slug, set()).update(
            str(s).strip().upper() for s in (syms or set()) if str(s).strip()
        )
        info.setdefault(slug, {"name": slug, "category": None})
    return info, members


def _load_sector_snapshot() -> Optional[dict]:
    """Optional offline snapshot written by build_symbol_taxonomy.py; None if absent."""
    try:
        if not TAXONOMY_SNAPSHOT_PATH.exists():
            return None
        mtime_ns = TAXONOMY_SNAPSHOT_PATH.stat().st_mtime_ns
        cache_key = f"sector_snapshot:{TAXONOMY_SNAPSHOT_PATH}"
        with _static_json_lock:
            entry = _static_json_cache.get(cache_key)
            if entry is not None and entry[0] == mtime_ns:
                return entry[1]
        raw = json.loads(TAXONOMY_SNAPSHOT_PATH.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or not isinstance(raw.get("symbols"), dict):
            return None
        symbols: dict[str, dict] = {}
        for sym, row in raw["symbols"].items():
            key = _normalize_symbol(sym)
            if not key or not isinstance(row, dict):
                continue
            symbols[key] = {
                "sector": row.get("sector") or None,
                "industry": row.get("industry") or None,
            }
        value = {"as_of": raw.get("as_of"), "source": raw.get("source"), "symbols": symbols}
        with _static_json_lock:
            _static_json_cache[cache_key] = (mtime_ns, value)
        return value
    except Exception as exc:
        logger.warning("symbol_taxonomy: sector snapshot unavailable: %s", exc)
        return None


def _load_instrument_catalog() -> tuple[dict[str, dict], frozenset[str]]:
    """Best-effort name/exchange + F&O equity underlyings from api.symbols.

    Fail-soft => ({}, frozenset()): name/exchange stay ``null`` and tradability
    flags are omitted rather than guessed. This is a local DB/file read, never
    an external call, and it only runs once per symbol per 24 h cache window.
    """
    try:
        from api import symbols as _sym

        instruments = _sym._load_instruments() or []
        info: dict[str, dict] = {}
        for rec in instruments:
            sym = str(rec.get("trading_symbol") or "").strip().upper()
            if sym:
                info[sym] = {"name": rec.get("name"), "exchange": None}
        # exchange is not in the projected search cache; one narrow query fills it.
        try:
            from db.database import SessionLocal
            from db.models.broker import Instrument as _Instrument

            with SessionLocal() as db:
                rows = (
                    db.query(_Instrument.trading_symbol, _Instrument.exchange)
                    .filter(_Instrument.segment == "NSE_EQ")
                    .all()
                )
            for sym, exchange in rows:
                key = str(sym or "").strip().upper()
                if key in info:
                    info[key]["exchange"] = exchange
        except Exception:
            pass  # exchange stays None — honest, not guessed
        try:
            fno = frozenset(_sym._fno_underlyings(instruments))
        except Exception:
            fno = frozenset()
        return info, fno
    except Exception as exc:
        logger.warning("symbol_taxonomy: instrument catalog unavailable: %s", exc)
        return {}, frozenset()


def _now_iso() -> str:
    return datetime.now(config.IST).isoformat()


# ===== Build =====


def _compose_source(registry: dict, snapshot: Optional[dict], fno: frozenset, inst: dict, db_info: dict) -> str:
    parts = [NIFTY50_SOURCE]
    if registry.get("indices"):
        parts.append(
            f"index registry: {registry.get('source') or 'data/index_membership.json'} "
            f"(as_of {registry.get('as_of')})"
        )
    else:
        parts.append("index registry: absent (only NIFTY 50)")
    parts.append(
        "themes: data/themes.json + "
        + ("db:Theme active" if db_info else "db:Theme unavailable (seed only)")
    )
    if snapshot:
        parts.append(
            f"sector/industry: {snapshot.get('source') or 'data/symbol_taxonomy.json'} "
            f"(as_of {snapshot.get('as_of')})"
        )
    else:
        parts.append("sector/industry: absent (no snapshot)")
    parts.append("name/exchange: " + ("instrument DB" if inst else "unavailable (null)"))
    parts.append(
        "tradability: "
        + ("F&O universe loaded (fno/options derived)" if fno else "unavailable (flags omitted)")
    )
    return " | ".join(parts)


def _build(sym: str, market: str) -> dict:
    if not sym:
        raise TaxonomyNotFound("Empty symbol")
    if market not in SUPPORTED_MARKETS:
        raise TaxonomyNotFound(
            f"Unsupported market '{market}': only 'india' is available in Phase 1"
        )

    nifty = _load_nifty50()
    registry = _load_index_registry()
    theme_seed = _load_theme_seed()
    db_info, db_members = _load_theme_db()
    snapshot = _load_sector_snapshot()
    instrument, fno = _load_instrument_catalog()
    theme_info, theme_members = _merge_themes(theme_seed, db_info, db_members)

    # --- indices (NIFTY 50 first, then the optional registry) ---
    indices: list[dict] = []
    if sym in nifty:
        indices.append(
            {
                "id": NIFTY50_ID,
                "name": NIFTY50_NAME,
                "weight_pct": nifty[sym],
                "as_of": NIFTY50_AS_OF,
            }
        )
    seen_ids = {NIFTY50_ID}
    for idx in registry.get("indices", []):
        if idx["id"] in seen_ids or sym not in idx["symbols"]:
            continue
        seen_ids.add(idx["id"])
        weight = idx.get("weights", {}).get(sym)
        entry: dict[str, Any] = {
            "id": idx["id"],
            "name": idx["name"],
            "as_of": idx.get("as_of") or registry.get("as_of"),
        }
        if weight is not None:
            entry["weight_pct"] = weight
        indices.append(entry)
    universes = sorted({i["id"] for i in indices})

    # --- themes ---
    themes = [
        {
            "slug": slug,
            "name": info.get("name") or slug,
            "category": info.get("category"),
        }
        for slug, info in theme_info.items()
        if sym in theme_members.get(slug, set())
    ]
    themes.sort(key=lambda t: t["slug"])

    # --- sector / industry (snapshot only; never guessed) ---
    sector: Optional[str] = None
    industry: Optional[str] = None
    if snapshot and sym in snapshot.get("symbols", {}):
        row = snapshot["symbols"][sym]
        sector = row.get("sector") or None
        industry = row.get("industry") or None

    # --- name / exchange (instrument DB only) ---
    name: Optional[str] = None
    exchange: Optional[str] = None
    if sym in instrument:
        name = instrument[sym].get("name") or None
        exchange = instrument[sym].get("exchange") or None

    # --- tradability (omit flags, never guess) ---
    tradability: dict[str, Optional[bool]] = {"fno": None, "options": None, "index": None}
    if fno:  # a loaded F&O universe is the only cheap evidence we trust
        tradability["fno"] = sym in fno
        tradability["options"] = sym in fno

    # --- unknown symbol => 404 (no recorded evidence anywhere) ---
    known = (
        bool(indices)
        or bool(themes)
        or sector is not None
        or industry is not None
        or sym in instrument
        or sym in fno
    )
    if not known:
        raise TaxonomyNotFound(
            f"Unknown symbol '{sym}' (market='{market}'): no index, theme, "
            "sector snapshot or instrument record"
        )

    return {
        "symbol": sym,
        "market": market,
        "exchange": exchange,
        "name": name,
        "as_of": _now_iso(),
        "source": _compose_source(registry, snapshot, fno, instrument, db_info),
        "indices": indices,
        "sector": sector,
        "industry": industry,
        "themes": themes,
        "tradability": tradability,
        "universes": universes,
    }


def get_symbol_taxonomy(symbol: Any, market: str = "india") -> dict:
    """Return the (24 h-cached) taxonomy record for ``symbol``.

    Raises ``TaxonomyNotFound`` for a symbol with no recorded evidence or for an
    unsupported market; the router maps that to a 404 with a clear detail.
    """
    market = (market if isinstance(market, str) else "india").strip().lower()
    sym = _normalize_symbol(symbol)
    key = f"{market}:{sym}"

    cached = _cache_get(key)
    if cached is not None:
        return cached

    lock = _flight_lock(key)
    with lock:
        cached = _cache_get(key)
        if cached is not None:
            return cached
        value = _build(sym, market)  # misses/exceptions are never cached
        _cache_put(key, value)
        return value


# ===== Router =====


@router.get(
    "/{symbol}/taxonomy",
    response_model=SymbolTaxonomyResponse,
    summary="Symbol taxonomy — index/theme/sector/tradability membership",
    responses={404: {"description": "Unknown symbol or unsupported market"}},
)
async def symbol_taxonomy(
    symbol: str,
    market: str = Query("india", description="Market (Phase 1: india only)"),
):
    """One cached read answering "where does this symbol belong?".

    No per-request external calls: all sources are local files/DB and the
    TradingView sector frame is consumed once by an offline build script.
    """
    import asyncio

    try:
        return await asyncio.to_thread(get_symbol_taxonomy, symbol, market)
    except TaxonomyNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:  # pragma: no cover - defensive, never a raw 500
        logger.warning("symbol_taxonomy: build failed: %s", exc)
        raise HTTPException(
            status_code=503,
            detail={"code": "taxonomy_unavailable", "message": str(exc)},
        )


__all__ = [
    "router",
    "get_symbol_taxonomy",
    "SymbolTaxonomyResponse",
    "TaxonomyNotFound",
    "NIFTY50_SOURCE",
    "NIFTY50_AS_OF",
    "CACHE_TTL_SEC",
    "_clear_cache",
]
