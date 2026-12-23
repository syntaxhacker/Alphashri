"""Market connections graph — GET /api/market/connections."""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import math
import os
import threading
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query

from api.auth import get_current_user
from config import IST

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/market", tags=["market"])

_ROOT = Path(__file__).resolve().parents[1]
_DEFAULT_TTL_SEC = 300.0
_MIN_TTL_SEC = 30.0
_DISK_CACHE_SCHEMA = 1
_DEFAULT_DISK_MAX_AGE_SEC = 86400.0
# Same gitignored dir as snapshot.py's _STALE_DIR (parents[2] there; this file is one level shallower).
_DISK_CACHE_DIR = _ROOT / "experiments" / "data" / "market_screen"
_DEFAULT_DISK_CACHE_PATH = _DISK_CACHE_DIR / "market_connections_cache.json"
_DEFAULT_DISK_CACHE_PATH_US = _DISK_CACHE_DIR / "market_connections_cache_us.json"
_DEFAULT_UNIVERSE = "all_equity"
_SUPPORTED_UNIVERSES = ("all_equity", "us")
_DISK_CACHE_DISABLED_VALUES = {"0", "off", "false", "no"}
_NO_MEMBERS_NOTES = {"INDIAVIX": "Volatility index has no constituent stocks."}
_SNAPSHOT_UNAVAILABLE_DETAIL = {
    "code": "snapshot_unavailable",
    "detail": "Market snapshot is unavailable. Retry shortly.",
}

def _new_entry() -> dict[str, Any]:
    return {"built_at_monotonic": None, "payload": None, "building": False}


# Per-universe entries; _cache stays as the default-universe entry object so
# existing default-universe reads/writes keep working.
_caches: dict[str, dict[str, Any]] = {_DEFAULT_UNIVERSE: _new_entry()}
_cache: dict[str, Any] = _caches[_DEFAULT_UNIVERSE]
# Condition on the existing cache lock: the single builder works outside it,
# so stale readers never queue behind a rebuild.
_cache_lock = threading.Condition(threading.Lock())


def _normalize_universe(universe: object = None) -> str:
    value = str(universe or _DEFAULT_UNIVERSE).strip().lower()
    return value or _DEFAULT_UNIVERSE


def _entry_for(universe: object = None) -> dict[str, Any]:
    key = _normalize_universe(universe)
    return _caches.setdefault(key, _new_entry())


class SnapshotUnavailable(RuntimeError):
    pass


def _clear_cache(universe: object = None) -> None:
    with _cache_lock:
        if universe is None:
            entries = list(_caches.values())
        else:
            entries = [_entry_for(universe)]
        for entry in entries:
            entry["built_at_monotonic"] = None
            entry["payload"] = None
            entry["building"] = False
        _cache_lock.notify_all()
    _load_aliases.cache_clear()


def _cache_ttl_seconds() -> float:
    raw = os.environ.get("MARKET_CONNECTIONS_TTL_SEC")
    if raw is None or not str(raw).strip():
        return _DEFAULT_TTL_SEC
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return _DEFAULT_TTL_SEC
    if not math.isfinite(value):
        return _DEFAULT_TTL_SEC
    return max(_MIN_TTL_SEC, value)


def _resolved_disk_cache_path(universe: object = None) -> Path | None:
    key = _normalize_universe(universe)
    raw = os.environ.get("MARKET_CONNECTIONS_DISK_CACHE")
    if raw is None or not str(raw).strip():
        if key == "us":
            return _DEFAULT_DISK_CACHE_PATH_US.resolve()
        return _DEFAULT_DISK_CACHE_PATH.resolve()
    if str(raw).strip().lower() in _DISK_CACHE_DISABLED_VALUES:
        return None
    path = Path(str(raw).strip()).expanduser()
    # Anchor relative overrides at _ROOT so seed-read and write cannot diverge with cwd.
    if not path.is_absolute():
        path = _ROOT / path
    path = path.resolve()
    if key == _DEFAULT_UNIVERSE:
        return path
    return path.with_name(f"{path.stem}_{key}{path.suffix}")


def _disk_cache_path(universe: object = None) -> Path | None:
    return _resolved_disk_cache_path(universe)


def _disk_max_age_sec() -> float:
    raw = os.environ.get("MARKET_CONNECTIONS_DISK_MAX_AGE_SEC")
    if raw is None or not str(raw).strip():
        return _DEFAULT_DISK_MAX_AGE_SEC
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return _DEFAULT_DISK_MAX_AGE_SEC
    if not math.isfinite(value):
        return _DEFAULT_DISK_MAX_AGE_SEC
    return max(0.0, value)


def _load_disk_payload(universe: object = None) -> dict[str, Any] | None:
    key = _normalize_universe(universe)
    path = _resolved_disk_cache_path(key)
    if path is None:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except Exception as exc:
        logger.warning("market connections disk cache load failed: %s", type(exc).__name__)
        return None
    if not isinstance(data, dict):
        return None
    schema = data.get("cache_schema")
    if isinstance(schema, bool) or schema != _DISK_CACHE_SCHEMA:
        return None
    saved_at = data.get("saved_at")
    saved_ts: float | None = None
    if isinstance(saved_at, bool):
        return None
    if isinstance(saved_at, (int, float)) and math.isfinite(float(saved_at)):
        saved_ts = float(saved_at)
    elif isinstance(saved_at, str):
        try:
            saved_ts = datetime.fromisoformat(saved_at.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    if saved_ts is None or time.time() - saved_ts > _disk_max_age_sec():
        return None
    payload = data.get("payload")
    if not isinstance(payload, dict):
        payload = data
    if not isinstance(payload.get("nodes"), list) or not isinstance(payload.get("edges"), list):
        return None
    if not isinstance(payload.get("meta"), dict):
        payload = {**payload, "meta": {}}
    # Legacy payloads predate meta.universe and are the default universe.
    effective_universe = payload["meta"].get("universe") or _DEFAULT_UNIVERSE
    if str(effective_universe).strip().lower() != key:
        return None
    return payload


def _seed_from_disk_if_cold(universe: object = None) -> None:
    key = _normalize_universe(universe)
    entry = _entry_for(key)
    with _cache_lock:
        if entry.get("payload") is not None:
            return
    payload = _load_disk_payload(key)
    if payload is None:
        return
    with _cache_lock:
        if entry.get("payload") is None:
            entry["payload"] = payload
            entry["built_at_monotonic"] = float("-inf")
            _cache_lock.notify_all()


def _persist_disk_cache(payload: dict[str, Any], universe: object = None) -> None:
    if universe is None:
        meta = payload.get("meta") if isinstance(payload, dict) else None
        universe = meta.get("universe") if isinstance(meta, dict) else None
    path = _resolved_disk_cache_path(universe)
    if path is None:
        return
    tmp = path.with_name(path.name + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        data = {"cache_schema": _DISK_CACHE_SCHEMA, "saved_at": time.time(), "payload": payload}
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, allow_nan=False)
        os.replace(tmp, path)
    except Exception as exc:
        logger.warning("market connections disk cache write failed: %s", type(exc).__name__)
        try:
            tmp.unlink(missing_ok=True)
        except Exception as exc:
            logger.debug("market connections tmp cleanup failed: %s", exc)


def _norm(symbol: object) -> str:
    return str(symbol or "").strip().upper()


def _mcap_of(row: dict) -> float | None:
    for key in ("market_cap_cr", "marketCapCr"):
        value = row.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return float(value)
    return None


def _usd_b_of(row: dict) -> float | None:
    value = row.get("marketCapUsdB")
    if (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    ):
        return float(value)
    return None


@functools.lru_cache(maxsize=1)
def _load_aliases() -> dict[str, str]:
    aliases = {"M_M": "M&M"}
    try:
        raw = json.loads((_ROOT / "data" / "symbol_aliases.json").read_text(encoding="utf-8"))
        src = raw.get("aliases", raw) if isinstance(raw, dict) else {}
        if isinstance(src, dict):
            for key, value in src.items():
                if isinstance(key, str) and isinstance(value, str):
                    aliases[key.strip().upper()] = value.strip().upper()
    except Exception as exc:
        logger.warning("symbol aliases unavailable; using built-in defaults: %s", exc)
    return aliases


def _load_snapshot(universe: object = None) -> Any:
    from api.market_screen.snapshot import MAX_LIMIT, build_snapshot

    return build_snapshot(universe=_normalize_universe(universe), limit=MAX_LIMIT)


def _load_index_defs(universe: object = None) -> list[Any]:
    if _normalize_universe(universe) == "us":
        from api.us_index_members import US_INDICES

        return list(US_INDICES)
    from chart_patterns.indices import INDIAN_INDICES

    return list(INDIAN_INDICES)


def _load_index_members(index_id: str, universe: object = None) -> Any:
    if _normalize_universe(universe) == "us":
        from api.us_index_members import members_for_us_index

        return members_for_us_index(index_id)
    from chart_patterns.index_members import members_for_index

    return members_for_index(index_id)


def _load_theme_membership() -> Any:
    import api.sector as sector_mod

    return sector_mod._load_theme_membership()


def _normalize_theme_result(result: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if isinstance(result, (tuple, list)) and len(result) == 2:
        info, mapping = result
        if isinstance(info, dict) and isinstance(mapping, dict):
            return info, mapping
        return {}, {}
    if isinstance(result, dict):
        return {}, result
    return {}, {}


def _build_payload(universe: object = None) -> dict[str, Any]:
    key = _normalize_universe(universe)
    is_us = key == "us"
    failures: list[dict[str, Any]] = []
    try:
        snap = _load_snapshot(key)
    except Exception as exc:
        logger.warning("market connections snapshot load failed: %s", type(exc).__name__)
        raise SnapshotUnavailable("snapshot load failed") from exc
    if isinstance(snap, list):
        snap = {"rows": snap}
    if not isinstance(snap, dict):
        raise SnapshotUnavailable("snapshot payload is not a dict")
    rows = snap.get("rows")
    if not isinstance(rows, list) or not rows:
        raise SnapshotUnavailable("snapshot has no rows")

    snapshot: dict[str, dict[str, Any]] = {}
    etf_rows = 0
    for row in rows:
        if not isinstance(row, dict):
            continue
        is_etf = row.get("etf") is True
        etf_rows += int(is_etf)
        if is_etf:
            continue
        sym = _norm(row.get("symbol"))
        if not sym or sym in snapshot:
            continue
        sector = row.get("sector")
        snapshot[sym] = {
            "sector": str(sector).strip() if isinstance(sector, str) and str(sector).strip() else None,
            "mcap": _mcap_of(row),
            "usd_b": _usd_b_of(row) if is_us else None,
        }
    if not snapshot:
        raise SnapshotUnavailable("snapshot has no equity rows")
    snapshot_syms = set(snapshot)
    aliases = _load_aliases()

    def resolve_member(symbol: object) -> str:
        raw = _norm(symbol)
        if not raw or raw in snapshot_syms:
            return raw
        resolved = aliases.get(raw, raw)
        return resolved if resolved in snapshot_syms else raw

    sector_syms: dict[str, set[str]] = defaultdict(set)
    for sym, info in snapshot.items():
        if info["sector"]:
            sector_syms[info["sector"]].add(sym)
    sector_names = sorted(sector_syms)

    try:
        raw_defs = _load_index_defs(key)
    except Exception as exc:
        raw_defs = []
        failures.append({"kind": "index", "id": "*", "status": None, "error": str(exc)[:200]})
    index_defs: list[dict[str, str]] = []
    for entry in raw_defs if isinstance(raw_defs, list) else []:
        if isinstance(entry, dict):
            idx = str(entry.get("id") or "").strip()
            label = str(entry.get("label") or idx)
        else:
            idx = _norm(entry)
            label = idx
        if idx:
            index_defs.append({"id": idx, "label": label})

    member_sets: dict[tuple[str, str], set[str]] = {}
    labels: dict[tuple[str, str], str] = {}
    notes: dict[tuple[str, str], str] = {}

    for entry in index_defs:
        idx = entry["id"]
        labels[("index", idx)] = entry["label"]
        members: Any = None
        failed = False
        try:
            members = _load_index_members(idx, key)
        except Exception as exc:
            failed = True
            failures.append({"kind": "index", "id": idx, "status": None, "error": str(exc)[:200]})
        if members is None:
            if not failed:
                failures.append({"kind": "index", "id": idx, "status": None, "error": "members unavailable"})
            member_sets[("index", idx)] = set()
        elif isinstance(members, (list, tuple, set, frozenset)):
            member_sets[("index", idx)] = {resolve_member(s) for s in members if _norm(s)}
        else:
            failures.append({"kind": "index", "id": idx, "status": None, "error": "members unavailable"})
            member_sets[("index", idx)] = set()
        if idx in _NO_MEMBERS_NOTES and not member_sets[("index", idx)]:
            notes[("index", idx)] = _NO_MEMBERS_NOTES[idx]

    for name in sector_names:
        member_sets[("sector", name)] = set(sector_syms[name])
        labels[("sector", name)] = name

    if is_us:
        theme_info, theme_mapping = {}, {}
    else:
        try:
            theme_info, theme_mapping = _normalize_theme_result(_load_theme_membership())
        except Exception as exc:
            theme_info, theme_mapping = {}, {}
            failures.append({"kind": "theme", "id": "*", "status": None, "error": str(exc)[:200]})
    theme_slugs = [str(s).strip() for s in theme_mapping.keys() if str(s).strip()]
    for slug in theme_info.keys():
        slug = str(slug).strip()
        if slug and slug not in theme_slugs:
            theme_slugs.append(slug)
            theme_mapping[slug] = set()
    for slug in theme_slugs:
        info = theme_info.get(slug) or {}
        name = info.get("name") if isinstance(info, dict) else None
        labels[("theme", slug)] = str(name) if name else slug
        raw_members = theme_mapping.get(slug) or set()
        if isinstance(raw_members, (list, tuple, set, frozenset)):
            member_sets[("theme", slug)] = {resolve_member(s) for s in raw_members if _norm(s)}
        else:
            member_sets[("theme", slug)] = set()

    def node_dict(kind: str, nid: str) -> dict[str, Any]:
        members = member_sets.get((kind, nid), set())
        in_snap = members & snapshot_syms
        mcap_vals = [snapshot[s]["mcap"] for s in in_snap if snapshot[s]["mcap"] is not None]
        ranked = sorted(in_snap, key=lambda s: (snapshot[s]["mcap"] is None, -(snapshot[s]["mcap"] or 0.0), s))
        node: dict[str, Any] = {
            "id": nid,
            "label": labels.get((kind, nid), nid),
            "kind": kind,
            "members_count": len(members),
            "in_snapshot_count": len(in_snap),
            "mcap_cr": round(sum(mcap_vals), 2),
            "mcap_coverage": round(len(mcap_vals) / len(in_snap), 4) if in_snap else 0.0,
            "empty": len(members) == 0,
            "members": [
                {
                    "symbol": s,
                    "mcap_cr": round(snapshot[s]["mcap"], 2) if snapshot[s]["mcap"] is not None else None,
                    "mcap_usd_b": round(snapshot[s]["usd_b"], 2)
                    if snapshot[s].get("usd_b") is not None
                    else None,
                    "sector": nid if kind == "sector" else snapshot[s]["sector"],
                }
                for s in ranked
            ],
        }
        if (kind, nid) in notes:
            node["note"] = notes[(kind, nid)]
        return node

    nodes: list[dict[str, Any]] = [node_dict("index", e["id"]) for e in index_defs]
    nodes += [node_dict("sector", name) for name in sector_names]
    nodes += [node_dict("theme", slug) for slug in theme_slugs]

    by_kind: dict[str, list[str]] = {
        "index": [e["id"] for e in index_defs],
        "sector": sector_names,
        "theme": theme_slugs,
    }
    edges: list[dict[str, Any]] = []
    for kind_a, kind_b in (("index", "sector"), ("index", "theme"), ("sector", "theme")):
        pair = f"{kind_a}-{kind_b}"
        for a in by_kind[kind_a]:
            set_a = member_sets.get((kind_a, a), set())
            if not set_a:
                continue
            for b in by_kind[kind_b]:
                set_b = member_sets.get((kind_b, b), set())
                if not set_b:
                    continue
                raw_shared = set_a & set_b
                shared = raw_shared & snapshot_syms
                if not shared:
                    continue
                ranked = sorted(shared, key=lambda s: (-(snapshot[s]["mcap"] or -1.0), s))
                mcap_vals = [snapshot[s]["mcap"] for s in shared if snapshot[s]["mcap"] is not None]
                usd_vals = [
                    snapshot[s]["usd_b"] for s in shared if snapshot[s].get("usd_b") is not None
                ]
                edges.append({
                    "source": a,
                    "target": b,
                    "pair": pair,
                    "shared_symbols": len(shared),
                    "shared_raw": len(raw_shared),
                    "shared_mcap_cr": round(sum(mcap_vals), 2),
                    "shared_usd_b": round(sum(usd_vals), 2) if usd_vals else None,
                    "shared_mcap_coverage": round(len(mcap_vals) / len(shared), 4) if shared else 0.0,
                    "top_symbols": ranked[:10],
                })

    equity_with_sector = sum(1 for v in snapshot.values() if v["sector"])
    equity_with_mcap = sum(1 for v in snapshot.values() if v["mcap"] is not None)
    idx_total = sum(len(member_sets.get(("index", i), set())) for i in by_kind["index"])
    idx_in = sum(len(member_sets.get(("index", i), set()) & snapshot_syms) for i in by_kind["index"])
    theme_total = sum(len(member_sets.get(("theme", s), set())) for s in theme_slugs)
    theme_in = sum(len(member_sets.get(("theme", s), set()) & snapshot_syms) for s in theme_slugs)
    coverage = {
        "snapshot_rows": len(rows),
        "snapshot_total": snap.get("total"),
        "snapshot_as_of": snap.get("as_of"),
        "snapshot_stale": snap.get("stale"),
        "equity_rows": len(snapshot),
        "etf_rows_excluded": etf_rows,
        "equity_with_sector": equity_with_sector,
        "equity_sector_coverage_pct": round(100 * equity_with_sector / len(snapshot), 2) if snapshot else 0.0,
        "equity_with_mcap": equity_with_mcap,
        "equity_mcap_coverage_pct": round(100 * equity_with_mcap / len(snapshot), 2) if snapshot else 0.0,
        "index_members_total": idx_total,
        "index_members_in_snapshot": idx_in,
        "index_members_in_snapshot_pct": round(100 * idx_in / idx_total, 2) if idx_total else 0.0,
        "theme_members_total": theme_total,
        "theme_members_in_snapshot": theme_in,
        "theme_members_in_snapshot_pct": round(100 * theme_in / theme_total, 2) if theme_total else 0.0,
        "sectors": len(sector_names),
    }
    if is_us:
        sources = {
            "snapshot": "build_snapshot(universe=us)",
            "indices": "api.us_index_members.members_for_us_index",
            "index_ids_source": "api/us_index_members.py US_INDICES",
            "themes": "none (US universe has no theme nodes)",
            "mcap_usd_b": "snapshot rows marketCapUsdB (USD billions)",
        }
        notes = [
            "No intra-kind edges; sector-sector is structurally 0 (single-valued sector).",
            "Edges require shared symbols in the equity (etf!=true) snapshot; mcap sums skip null mcap.",
            "US rows carry USD market cap in USD billions (marketCapUsdB), not INR crore; "
            "mcap_cr is null and shared_mcap_cr stays 0 for US — use mcap_usd_b / shared_usd_b.",
            "No theme nodes for the US universe.",
        ]
    else:
        sources = {
            "snapshot": "build_snapshot(universe=all_equity)",
            "indices": "chart_patterns.index_members.members_for_index",
            "index_ids_source": "chart_patterns/indices.py INDIAN_INDICES",
            "themes": "api.sector._load_theme_membership (DB themes)",
        }
        notes = [
            "No intra-kind edges; sector-sector is structurally 0 (single-valued sector).",
            "Edges require shared symbols in the equity (etf!=true) snapshot; mcap sums skip null mcap.",
            "INDIAVIX has no constituent stocks by design (empty node).",
        ]
    return {
        "meta": {
            "generated_at": datetime.now(IST).isoformat(),
            "universe": key,
            "snapshot_as_of": coverage["snapshot_as_of"],
            "min_shared": 1,
            "members_embedded": True,
            "total_member_entries": sum(len(n.get("members", [])) for n in nodes),
            "cache_ttl_sec": _cache_ttl_seconds(),
            "sources": sources,
            "coverage": coverage,
            "failures": failures,
            "notes": notes,
        },
        "nodes": nodes,
        "edges": edges,
    }


def _filtered_payload(base: dict[str, Any], min_shared: int, stale: bool = False) -> dict[str, Any]:
    if min_shared <= 1:
        edges = base["edges"]
    else:
        edges = [e for e in base["edges"] if e["shared_symbols"] >= min_shared]
    meta = {**base["meta"], "min_shared": min_shared}
    if stale:
        meta["stale"] = True
    return {
        "meta": meta,
        "nodes": base["nodes"],
        "edges": edges,
    }


def _store_built_payload(payload: dict[str, Any], universe: object = None) -> None:
    key = _normalize_universe(universe)
    entry = _entry_for(key)
    with _cache_lock:
        entry["payload"] = payload
        entry["built_at_monotonic"] = time.monotonic()
        entry["building"] = False
        _cache_lock.notify_all()
    _persist_disk_cache(payload, key)


def _clear_building(universe: object = None) -> None:
    entry = _entry_for(universe)
    with _cache_lock:
        entry["building"] = False
        _cache_lock.notify_all()


def _rebuild_background(universe: object = None) -> None:
    key = _normalize_universe(universe)
    try:
        payload = _build_payload(key)
    except Exception as exc:
        logger.warning("market connections background rebuild failed: %s", type(exc).__name__)
        _clear_building(key)
        return
    _store_built_payload(payload, key)


def _get_payload(min_shared: int, universe: object = None) -> dict[str, Any]:
    key = _normalize_universe(universe)
    entry = _entry_for(key)
    while True:
        _seed_from_disk_if_cold(key)
        spawn_rebuild = False
        stale_payload: dict[str, Any] | None = None
        is_builder = False
        with _cache_lock:
            payload = entry.get("payload")
            built_at = entry.get("built_at_monotonic")
            if (
                payload is not None
                and built_at is not None
                and time.monotonic() - built_at < _cache_ttl_seconds()
            ):
                return _filtered_payload(payload, min_shared)
            if payload is not None:
                # Expired: serve stale now, rebuild once in the background.
                stale_payload = payload
                if not entry.get("building"):
                    entry["building"] = True
                    spawn_rebuild = True
            elif entry.get("building"):
                _cache_lock.wait()
                continue
            else:
                entry["building"] = True
                is_builder = True
        if stale_payload is not None:
            if spawn_rebuild:
                try:
                    threading.Thread(
                        target=_rebuild_background,
                        args=(key,),
                        name=f"market-connections-rebuild-{key}",
                        daemon=True,
                    ).start()
                except Exception as exc:
                    logger.warning("market connections rebuild spawn failed: %s", type(exc).__name__)
                    _clear_building(key)
            return _filtered_payload(stale_payload, min_shared, stale=True)
        if is_builder:
            try:
                built = _build_payload(key)
            except BaseException:
                _clear_building(key)
                raise
            _store_built_payload(built, key)
            return _filtered_payload(built, min_shared)


def _prebuild_connections_bg() -> None:
    try:
        _get_payload(1)
    except Exception as exc:
        logger.warning("market connections prebuild failed: %s", type(exc).__name__)


_prebuild_thread: threading.Thread | None = None
_prebuild_thread_lock = threading.Lock()


def _maybe_prebuild_connections() -> bool:
    """Warm the Connections graph at startup, opt-in via MARKET_CONNECTIONS_PREBUILD.

    Off by default: the graph is only read by the Market -> Connections tab, and
    ``_get_payload`` already builds it on first request (single-flight per
    universe, TTL-bounded, disk-seeded). Eagerly warming it cost ~25-30 MB RSS on
    every boot for a page most sessions never open.
    """
    global _prebuild_thread
    if os.environ.get("MARKET_CONNECTIONS_PREBUILD", "0").strip().lower() not in (
        "1",
        "true",
        "yes",
        "on",
    ):
        return False
    with _prebuild_thread_lock:
        if _prebuild_thread is not None and _prebuild_thread.is_alive():
            return False
        thread = threading.Thread(
            target=_prebuild_connections_bg,
            name="market-connections-prebuild",
            daemon=True,
        )
        _prebuild_thread = thread
        try:
            thread.start()
        except Exception as exc:
            _prebuild_thread = None
            logger.warning("market connections prebuild failed: %s", type(exc).__name__)
            return False
    return True


def join_prebuild_thread(timeout: float = 1.0) -> bool:
    """Wait up to ``timeout`` for the startup prebuild thread; False if still running.

    The thread is a daemon warmup, so a stuck snapshot build must never hold
    shutdown open: the caller detaches after the bound. A finished join also
    drops the handle so the next lifespan cycle starts a fresh thread instead
    of waiting on a dead one.
    """
    global _prebuild_thread
    with _prebuild_thread_lock:
        thread = _prebuild_thread
    if thread is None:
        return True
    thread.join(timeout)
    if thread.is_alive():
        return False
    with _prebuild_thread_lock:
        if _prebuild_thread is thread:
            _prebuild_thread = None
    return True


@router.get(
    "/connections",
    summary="Market connections graph (index / sector / theme overlaps)",
    response_model=None,
    dependencies=[Depends(get_current_user)],
)
async def get_market_connections(
    min_shared: int = Query(
        default=1,
        ge=1,
        le=50,
        description="Minimum shared snapshot symbols for an edge to be returned.",
    ),
    universe: str = Query(
        default=_DEFAULT_UNIVERSE,
        pattern="^(all_equity|us)$",
        description="Universe to build connections for (all_equity or us).",
    ),
) -> dict[str, Any]:
    try:
        return await asyncio.to_thread(_get_payload, min_shared, universe)
    except SnapshotUnavailable as exc:
        raise HTTPException(
            status_code=503, detail=dict(_SNAPSHOT_UNAVAILABLE_DETAIL)
        ) from exc
