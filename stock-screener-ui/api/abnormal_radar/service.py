"""Abnormal-radar orchestration: Tier 0 shortlist, Tier 1 V3 depth quotes, Tier 2 evidence.

All upstream I/O is injected through ``deps`` so the detector pipeline is pure
and testable without network or database access. Missing evidence is labelled
with an explicit ``unavailable_reason`` instead of being fabricated.
"""

from __future__ import annotations

import inspect
import json
import logging
import math
import threading
from datetime import datetime
from typing import Any, Callable, Mapping, Optional, Sequence

import config
from trading import utils as trading_utils

from . import providers
from .config import THRESHOLDS
from .detectors import detect_all
from .quotes import (
    AbnormalQuoteError,
    AbnormalQuoteFetchError,
    SOURCE,
    fetch_quote_snapshots,
)

logger = logging.getLogger(__name__)

__all__ = [
    "AbnormalRadarError",
    "AbnormalRadarUpstreamError",
    "SOURCE",
    "resolve_deps",
    "scan_abnormal",
    "get_events",
    "get_playbook",
    "run_abnormal_tick",
    "default_persist_fn",
    "default_emit_fn",
]

_MAX_SHORTLIST = 50
_EXTREME_MOVE_PCT = 15.0
_SECTIONS = (
    "candles",
    "chain",
    "positioning",
    "news",
    "linked",
    "levels",
    "futures",
    "benchmark",
)
_SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
_RULE_TO_CATALOG_ID = {
    "circuit_lock": "abnormal_circuit_lock",
    "queue_imbalance": "abnormal_queue_imbalance",
    "vwap_dislocation": "abnormal_vwap_dislocation",
    "circuit_step_sequence": "abnormal_circuit_steps",
    "fno_debut": "abnormal_fno_debut",
    "put_one_sided": "abnormal_put_one_sided",
    "call_write_wall": "abnormal_call_write_wall",
    "bearish_oi_flow": "abnormal_bearish_oi_flow",
}
_TICK_LOCK = threading.Lock()


class AbnormalRadarError(AbnormalQuoteError):
    """Base typed failure for abnormal-radar orchestration."""


class AbnormalRadarUpstreamError(AbnormalRadarError, AbnormalQuoteFetchError):
    """A required upstream tier failed; never collapsed into an empty result."""


def _num(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return out if math.isfinite(out) else None


def _normalize_now(now: Optional[datetime] = None) -> datetime:
    moment = now if now is not None else datetime.now(config.IST)
    if not isinstance(moment, datetime):
        raise TypeError("now must be a datetime")
    if moment.tzinfo is None:
        return moment.replace(tzinfo=config.IST)
    return moment.astimezone(config.IST)


def _clock(now: Optional[datetime] = None) -> tuple[datetime, str, str, str]:
    moment = _normalize_now(now)
    market_state = "open" if trading_utils.is_market_open(moment) else "closed"
    return moment, moment.isoformat(), moment.date().isoformat(), market_state


def _parse_ist(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=config.IST)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=config.IST)
    return parsed.astimezone(config.IST)


def _invoke_provider(fn: Callable, *, context: Mapping[str, Any]) -> Any:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return fn(context)
    params = sig.parameters
    if any(param.kind == inspect.Parameter.VAR_KEYWORD for param in params.values()):
        return fn(**context)
    accepted = {key: value for key, value in context.items() if key in params}
    if accepted:
        return fn(**accepted)
    positional = [
        param for param in params.values()
        if param.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    if len(positional) == 1:
        return fn(context)
    if not positional:
        return fn()
    return fn(*(context.get(param.name) for param in positional))


def _call_hook(fn: Callable, payload: Any, *, now: datetime, session_date: str) -> Any:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return fn(payload, now=now, session_date=session_date)
    params = sig.parameters
    has_kwargs = any(param.kind == inspect.Parameter.VAR_KEYWORD for param in params.values())
    kwargs: dict[str, Any] = {}
    if has_kwargs or "now" in params:
        kwargs["now"] = now
    if has_kwargs or "session_date" in params:
        kwargs["session_date"] = session_date
    return fn(payload, **kwargs)


def _unavailable(reason: str, *, source: Any = None, as_of: Any = None, delayed: Any = None) -> dict:
    return {
        "data": None,
        "unavailable_reason": reason,
        "source": source,
        "as_of": as_of,
        "delayed": delayed,
    }


def _section(
    deps: Mapping[str, Any],
    key: str,
    context: Mapping[str, Any],
    *,
    source: str,
    as_of: str,
    delayed: bool,
) -> dict:
    fn = deps.get(f"{key}_fn")
    if fn is None:
        return _unavailable(f"{key}_unavailable: provider not configured")
    try:
        data = _invoke_provider(fn, context=context)
    except Exception as exc:
        logger.warning("abnormal radar %s provider failed: %s", key, exc)
        return _unavailable(f"{key}_unavailable: {type(exc).__name__}: {exc}")
    if data is None or (isinstance(data, (list, tuple, dict)) and not data):
        return _unavailable(f"{key}_unavailable: no {key} data returned")
    if isinstance(data, Mapping) and data.get("unavailable_reason"):
        return _unavailable(
            str(data["unavailable_reason"]),
            source=data.get("source"),
            as_of=data.get("as_of"),
            delayed=data.get("delayed", delayed),
        )
    meta = data if isinstance(data, Mapping) else {}
    return {
        "data": data,
        "unavailable_reason": None,
        "source": meta.get("source") or source,
        "as_of": meta.get("as_of") or as_of,
        "delayed": meta["delayed"] if meta.get("delayed") is not None else delayed,
    }


def _unwrap_rows(data: Any, keys: Sequence[str]) -> Any:
    if isinstance(data, Mapping):
        for key in keys:
            if key in data:
                return data[key]
        return None
    return data


def _extract_candles(data: Any) -> tuple[Optional[list], Optional[float]]:
    rows = _unwrap_rows(data, ("candles_1m", "candles", "items", "rows", "data"))
    if not isinstance(rows, (list, tuple)) or not rows:
        return None, None
    candles = [list(row) if isinstance(row, (list, tuple)) else row for row in rows]
    avg = None
    if isinstance(data, Mapping):
        avg = _num(data.get("avg_minute_volume"))
    if avg is None:
        volumes = [_num(row[5]) for row in candles if isinstance(row, (list, tuple)) and len(row) >= 6]
        volumes = [volume for volume in volumes if volume is not None]
        if volumes:
            avg = sum(volumes) / len(volumes)
    return candles, avg


def _extract_chain(data: Any) -> tuple[Optional[list], Optional[str]]:
    rows = _unwrap_rows(data, ("chain_rows", "rows", "items", "data"))
    if not isinstance(rows, (list, tuple)) or not rows:
        return None, None
    expiry = None
    if isinstance(data, Mapping):
        expiry = data.get("chain_expiry") or data.get("expiry")
    return list(rows), expiry


def _extract_news(data: Any) -> Optional[list]:
    rows = _unwrap_rows(data, ("news", "items", "articles", "rows", "data"))
    return list(rows) if isinstance(rows, (list, tuple)) and rows else None


def _extract_linked(data: Any) -> Optional[list]:
    rows = _unwrap_rows(data, ("linked_names", "edges", "items", "links", "rows", "data"))
    return list(rows) if isinstance(rows, (list, tuple)) and rows else None


def _extract_benchmark(data: Any) -> Optional[float]:
    if isinstance(data, Mapping):
        return _num(data.get("benchmark_change_pct") or data.get("change_pct"))
    return _num(data)


def _default_resolve_instrument_key(symbol: str) -> Optional[str]:
    # api.options.get_instrument_key fabricates NSE_INDEX|<symbol> for unknown
    # underlyings, so cash-equity keys must come from the instrument master.
    try:
        from db.database import SessionLocal
        from db.models.broker import Instrument

        with SessionLocal() as db:
            row = (
                db.query(Instrument.instrument_key)
                .filter(Instrument.segment == "NSE_EQ", Instrument.trading_symbol == str(symbol).strip().upper())
                .first()
            )
        key = str(row[0]) if row else None
        return key if key and key.startswith("NSE_EQ|") else None
    except Exception:
        return None


def _resolve_instrument_key(symbol: str, deps: Mapping[str, Any]) -> Optional[str]:
    fn = deps.get("resolve_fn")
    if fn is None:
        return _default_resolve_instrument_key(symbol)
    try:
        key = fn(symbol)
        return str(key) if key else None
    except Exception as exc:
        logger.warning("abnormal radar resolve_fn failed for %s: %s", symbol, exc)
        return None


def _default_shortlist_fn(universe: str, now: datetime) -> list[dict]:
    from api.market_screen.snapshot import build_snapshot

    gate = float(THRESHOLDS["MIN_ABS_CHANGE_PCT"])
    rel_gate = float(THRESHOLDS["MIN_REL_VOLUME"])
    snapshot = build_snapshot(universe=universe)
    rows = snapshot.get("rows") if isinstance(snapshot, Mapping) else None
    shortlist: list[dict] = []
    for row in rows or []:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        change = _num(row.get("change") if row.get("change") is not None else row.get("change_pct"))
        rel_vol = _num(row.get("relative_volume"))
        if not symbol or change is None or abs(change) < gate:
            continue
        if abs(change) < _EXTREME_MOVE_PCT and (rel_vol is None or rel_vol < rel_gate):
            continue
        key = row.get("instrument_key") or _default_resolve_instrument_key(symbol)
        if not key:
            continue
        shortlist.append({
            "symbol": symbol,
            "instrument_key": str(key),
            "change_pct": change,
            "relative_volume": rel_vol,
        })
    shortlist.sort(key=lambda item: (-abs(item["change_pct"]), item["symbol"]))
    return shortlist[:_MAX_SHORTLIST]


def resolve_deps(deps: Optional[Mapping[str, Any]] = None) -> dict[str, Callable]:
    """Return the full dependency map with injectable callables and real defaults."""
    resolved: dict[str, Callable] = {
        "shortlist_fn": _default_shortlist_fn,
        "quotes_fn": fetch_quote_snapshots,
        "persist_fn": default_persist_fn,
        "emit_fn": default_emit_fn,
    }
    for key in _SECTIONS:
        resolved[f"{key}_fn"] = providers.DEFAULT_PROVIDERS.get(key)
    for key, fn in (deps or {}).items():
        if fn is not None:
            resolved[key] = fn
    return resolved


def _shortlist(deps: Mapping[str, Any], universe: str, now: datetime) -> list[dict]:
    fn = deps["shortlist_fn"]
    try:
        rows = _invoke_provider(fn, context={"universe": universe, "now": now})
    except AbnormalRadarUpstreamError:
        raise
    except Exception as exc:
        raise AbnormalRadarUpstreamError(f"Tier 0 shortlist failed: {exc}") from exc
    if rows is None or (isinstance(rows, (list, tuple, dict)) and not rows):
        return []
    if isinstance(rows, Mapping):
        rows = list(rows.values())
    normalized: list[dict] = []
    for row in rows:
        if not isinstance(row, Mapping):
            continue
        symbol = str(row.get("symbol") or "").strip().upper()
        key = row.get("instrument_key") or row.get("instrument_token")
        if not symbol or not key:
            logger.warning("abnormal radar shortlist row missing symbol or instrument_key")
            continue
        normalized.append({
            "symbol": symbol,
            "instrument_key": str(key),
            "change_pct": _num(row.get("change_pct")),
            "relative_volume": _num(row.get("relative_volume")),
        })
    if rows and not normalized:
        raise AbnormalRadarUpstreamError("Tier 0 shortlist returned no usable instrument keys")
    return normalized[:_MAX_SHORTLIST]


def _call_quotes(deps: Mapping[str, Any], keys: Sequence[str]) -> Any:
    if not keys:
        return {}
    try:
        return deps["quotes_fn"](list(keys))
    except AbnormalQuoteError as exc:
        raise AbnormalRadarUpstreamError(str(exc)) from exc
    except Exception as exc:
        raise AbnormalRadarUpstreamError(f"Tier 1 V3 quotes failed: {exc}") from exc


def _normalize_quotes(raw: Any) -> dict[str, dict]:
    if isinstance(raw, Mapping):
        pairs = list(raw.items())
    elif isinstance(raw, (list, tuple)):
        pairs = [(row.get("instrument_key") or row.get("symbol"), row)
                 for row in raw if isinstance(row, Mapping)]
    else:
        pairs = []
    quotes: dict[str, dict] = {}
    for key, quote in pairs:
        if isinstance(quote, Mapping) and quote:
            resolved = str(quote.get("instrument_key") or key or "")
            if resolved:
                row = dict(quote)
                row.setdefault("instrument_key", resolved)
                quotes[resolved] = row
    return quotes


def _fetch_quotes(deps: Mapping[str, Any], keys: Sequence[str]) -> dict[str, dict]:
    quotes = _normalize_quotes(_call_quotes(deps, keys))
    if not quotes:
        raise AbnormalRadarUpstreamError("Tier 1 V3 quotes returned no snapshots")
    return quotes


def _stamp(item: Any, *, source: str, as_of: str, delayed: bool) -> Any:
    if not isinstance(item, Mapping):
        return item
    out = dict(item)
    out.setdefault("source", source)
    out.setdefault("as_of", as_of)
    out.setdefault("delayed", delayed)
    return out


def _evaluate_symbol(
    quote: Mapping[str, Any],
    shortlist_row: Mapping[str, Any],
    deps: Mapping[str, Any],
    *,
    moment: datetime,
    as_of: str,
    session_date: str,
    market_state: str,
) -> dict:
    symbol = str(quote.get("symbol") or shortlist_row.get("symbol") or "").strip().upper()
    key = str(quote.get("instrument_key") or shortlist_row.get("instrument_key") or symbol)
    source = str(quote.get("source") or SOURCE)
    quote_as_of = str(quote.get("as_of") or as_of)
    delayed = bool(quote.get("delayed", market_state == "closed"))
    context = {
        "symbol": symbol,
        "instrument_key": key,
        "quote": dict(quote),
        "now": moment,
        "as_of": quote_as_of,
        "session_date": session_date,
        "market_state": market_state,
    }
    sections = {
        name: _section(
            deps, name, context,
            source=source, as_of=quote_as_of, delayed=delayed,
        )
        for name in _SECTIONS
    }
    candles, avg_volume = _extract_candles(sections["candles"]["data"])
    chain_rows, chain_expiry = _extract_chain(sections["chain"]["data"])
    futures = sections["futures"]["data"] if isinstance(sections["futures"]["data"], Mapping) else None
    positioning = sections["positioning"]["data"] if isinstance(sections["positioning"]["data"], Mapping) else None
    benchmark = _extract_benchmark(sections["benchmark"]["data"])

    result = detect_all(
        quote,
        avg_minute_volume=avg_volume,
        candles_1m=candles,
        prev_close=_num(quote.get("prev_close")),
        futures_quote=futures,
        chain_rows=chain_rows,
        positioning=positioning,
        benchmark_change_pct=benchmark,
    )
    candidates = list(result.get("candidates") or [])
    caveats = list(result.get("caveats") or [])

    buy = _num(quote.get("total_buy_quantity"))
    sell = _num(quote.get("total_sell_quantity"))
    buy_share = (buy / (buy + sell)) if (buy is not None and sell is not None and buy + sell > 0) else None
    top = max(candidates, key=lambda cand: _SEVERITY_RANK.get(str(cand.get("severity")), 0)) if candidates else None
    score = int(result["score"])
    severity = str(result["severity"])
    tags = [str(tag) for tag in result["tags"]]
    delayed = delayed or bool(result.get("delayed"))
    evidence = {
        "rule_evidence": {str(cand["rule_id"]): dict(cand["evidence"]) for cand in candidates},
        "candidates": candidates,
        "market_context": result.get("market_context"),
        "buy_share_ratio": buy_share,
        "relative_volume": _num(shortlist_row.get("relative_volume")),
        "avg_minute_volume": avg_volume,
        "chain_expiry": chain_expiry,
        "tier2": {
            name: {
                "available": section["data"] is not None,
                "unavailable_reason": section["unavailable_reason"],
                "source": section["source"],
                "as_of": section["as_of"],
                "delayed": section["delayed"],
            }
            for name, section in sections.items()
        },
        "source": str(result.get("source") or source),
        "as_of": str(result.get("as_of") or quote_as_of),
        "delayed": delayed,
        "latency_seconds": _num(quote.get("latency_seconds")),
        "session_date": session_date,
        "market_state": market_state,
    }
    item = {
        "symbol": symbol,
        "instrument_key": key,
        "score": score,
        "severity": severity,
        "state": "active" if candidates else "clear",
        "tags": tags,
        "title": str(top["title"]) if top else f"{symbol}: no abnormal activity detected",
        "change_pct": _num(quote.get("change_pct")),
        "ltp": _num(quote.get("ltp")),
        "circuit_status": quote.get("circuit_status"),
        "buy_share_ratio": buy_share,
        "evidence": evidence,
        "caveats": caveats,
        "source": str(result.get("source") or source),
        "as_of": str(result.get("as_of") or quote_as_of),
        "delayed": delayed,
    }
    return {
        "item": item,
        "result": result,
        "quote": quote,
        "sections": sections,
        "candles": candles,
        "chain_rows": chain_rows,
        "chain_expiry": chain_expiry,
        "futures": futures,
        "positioning": positioning,
        "news": _extract_news(sections["news"]["data"]),
        "linked": _extract_linked(sections["linked"]["data"]),
        "levels": sections["levels"]["data"] if isinstance(sections["levels"]["data"], Mapping) else None,
    }


def _run_tiers(
    shortlist: Sequence[Mapping[str, Any]],
    deps: Mapping[str, Any],
    *,
    moment: datetime,
    as_of: str,
    session_date: str,
    market_state: str,
) -> dict:
    by_key = {str(row["instrument_key"]): row for row in shortlist}
    if not by_key:
        return {"quotes": {}, "evaluations": {}}
    symbols = {str(row["symbol"]).upper() for row in shortlist}
    raw_quotes = _fetch_quotes(deps, list(by_key))
    quotes = {
        key: quote for key, quote in raw_quotes.items()
        if key in by_key or str(quote.get("symbol") or "").upper() in symbols
    }
    if not quotes:
        raise AbnormalRadarUpstreamError("Tier 1 V3 quotes returned no snapshots for the shortlist")
    evaluations: dict[str, dict] = {}
    for key, quote in quotes.items():
        row = by_key.get(key) or {"symbol": quote.get("symbol"), "instrument_key": key}
        evaluations[key] = _evaluate_symbol(
            quote, row, deps,
            moment=moment, as_of=as_of, session_date=session_date, market_state=market_state,
        )
    return {"quotes": quotes, "evaluations": evaluations}


def scan_abnormal(
    universe: str = "all_equity",
    *,
    severity: Optional[str] = None,
    state: Optional[str] = None,
    now: Optional[datetime] = None,
    deps: Optional[Mapping[str, Any]] = None,
) -> dict:
    """Run Tier 0/1/2 and return ranked abnormal-radar items with provenance."""
    moment, as_of, session_date, market_state = _clock(now)
    resolved = resolve_deps(deps)
    shortlist = _shortlist(resolved, universe, moment)
    tiers = _run_tiers(
        shortlist, resolved,
        moment=moment, as_of=as_of, session_date=session_date, market_state=market_state,
    )
    items = [evaluation["item"] for evaluation in tiers["evaluations"].values()]
    if severity is not None:
        items = [item for item in items if item["severity"] == str(severity).strip().lower()]
    if state is not None:
        items = [item for item in items if item["state"] == str(state).strip().lower()]
    items.sort(key=lambda item: (-item["score"], item["symbol"]))
    latencies = [
        latency for item in items
        for latency in (item["evidence"].get("latency_seconds"),)
        if latency is not None
    ]
    return {
        "status": "ok",
        "as_of": as_of,
        "session_date": session_date,
        "market_state": market_state,
        "source": SOURCE,
        "latency_seconds": max(latencies) if latencies else None,
        "delayed": any(item["delayed"] for item in items) or market_state == "closed",
        "count": len(items),
        "items": items,
    }


def get_events(
    symbol: Optional[str] = None,
    severity: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> dict:
    """Read persisted ``AbnormalEvent`` rows through a short-lived session."""
    from db.database import SessionLocal
    from db.models.abnormal_radar import AbnormalEvent

    limit = max(0, int(limit))
    offset = max(0, int(offset))
    try:
        with SessionLocal() as db:
            query = db.query(AbnormalEvent)
            if symbol:
                query = query.filter(AbnormalEvent.symbol == str(symbol).strip().upper())
            if severity:
                query = query.filter(AbnormalEvent.severity == str(severity).strip().lower())
            rows = (
                query.order_by(AbnormalEvent.occurred_at.desc(), AbnormalEvent.id.desc())
                .offset(offset)
                .limit(limit)
                .all()
            )
            items = [row.to_dict() for row in rows]
    except Exception as exc:
        raise AbnormalRadarUpstreamError(f"Abnormal event store unavailable: {exc}") from exc
    return {"status": "ok", "count": len(items), "items": items}


def get_playbook(
    symbol: str,
    *,
    now: Optional[datetime] = None,
    deps: Optional[Mapping[str, Any]] = None,
) -> dict:
    """Assemble all corroborating evidence for one symbol without faking gaps."""
    moment, as_of, session_date, market_state = _clock(now)
    resolved = resolve_deps(deps)
    sym = str(symbol or "").strip().upper()
    keys_to_try = list(dict.fromkeys(
        item for item in (_resolve_instrument_key(sym, resolved), sym) if item
    ))
    key = keys_to_try[0] if keys_to_try else sym
    quote: Optional[dict] = None
    for candidate_key in keys_to_try:
        raw_quotes = _normalize_quotes(_call_quotes(resolved, [candidate_key]))
        for found_key, found_quote in raw_quotes.items():
            if found_key == candidate_key or str(found_quote.get("symbol") or "").strip().upper() == sym:
                key, quote = found_key, found_quote
                break
        if quote is not None:
            break
    quote_missing_reason = f"quote_unavailable: no quote snapshot returned for {sym}" if quote is None else None
    evaluation = _evaluate_symbol(
        quote or {}, {"symbol": sym, "instrument_key": key}, resolved,
        moment=moment, as_of=as_of, session_date=session_date, market_state=market_state,
    )
    sections = evaluation["sections"]
    source = str((quote or {}).get("source") or SOURCE)
    quote_as_of = str((quote or {}).get("as_of") or as_of)
    delayed = bool((quote or {}).get("delayed", market_state == "closed"))
    unavailable_reasons = {
        name: section["unavailable_reason"]
        for name, section in sections.items()
        if section["unavailable_reason"]
    }
    if quote_missing_reason:
        unavailable_reasons["quote"] = quote_missing_reason

    timeline: list[dict] = []
    for candle in evaluation["candles"] or []:
        if isinstance(candle, (list, tuple)) and len(candle) >= 6:
            entry: dict[str, Any] = {
                "kind": "candle",
                "ts": candle[0],
                "open": _num(candle[1]),
                "high": _num(candle[2]),
                "low": _num(candle[3]),
                "close": _num(candle[4]),
                "volume": _num(candle[5]),
            }
        elif isinstance(candle, Mapping):
            entry = {"kind": "candle", **dict(candle)}
        else:
            continue
        timeline.append(_stamp(entry, source=source, as_of=quote_as_of, delayed=delayed))
    for cand in evaluation["result"]["candidates"]:
        timeline.append(_stamp({
            "kind": "signal",
            "ts": cand.get("occurred_at") or quote_as_of,
            "rule_id": cand.get("rule_id"),
            "severity": cand.get("severity"),
            "title": cand.get("title"),
            "dedupe_key": cand.get("dedupe_key"),
        }, source=source, as_of=quote_as_of, delayed=delayed))
    timeline.sort(key=lambda entry: str(entry.get("ts") or ""))
    if not timeline:
        unavailable_reasons["timeline"] = (
            "timeline_unavailable: no candle or signal data returned"
        )

    buy_levels = [
        _stamp(level, source=source, as_of=quote_as_of, delayed=delayed)
        for level in ((quote or {}).get("buy_levels") or []) if isinstance(level, Mapping)
    ]
    sell_levels = [
        _stamp(level, source=source, as_of=quote_as_of, delayed=delayed)
        for level in ((quote or {}).get("sell_levels") or []) if isinstance(level, Mapping)
    ]
    depth: dict[str, Any] = {
        "buy": buy_levels,
        "sell": sell_levels,
        "buy_share_ratio": evaluation["item"]["buy_share_ratio"],
        "source": source,
        "as_of": quote_as_of,
        "delayed": delayed,
    }
    if not buy_levels and not sell_levels:
        depth["unavailable_reason"] = "depth_unavailable: no order-book depth in quote snapshot"
        unavailable_reasons["depth"] = depth["unavailable_reason"]

    derivatives: dict[str, Any] = {
        "futures": evaluation["futures"],
        "chain_rows": evaluation["chain_rows"],
        "chain_expiry": evaluation["chain_expiry"],
        "positioning": evaluation["positioning"],
        "source": sections["chain"]["source"] or sections["futures"]["source"] or source,
        "as_of": sections["chain"]["as_of"] or sections["futures"]["as_of"] or quote_as_of,
        "delayed": sections["chain"]["delayed"] if sections["chain"]["data"] is not None else delayed,
    }
    if not any((evaluation["futures"], evaluation["chain_rows"], evaluation["positioning"])):
        derivatives["unavailable_reason"] = (
            "derivatives_unavailable: no futures, option chain or positioning data returned"
        )
        unavailable_reasons["derivatives"] = derivatives["unavailable_reason"]

    catalyst = [
        _stamp(item, source=sections["news"]["source"] or source,
               as_of=sections["news"]["as_of"] or quote_as_of,
               delayed=sections["news"]["delayed"])
        for item in (evaluation["news"] or []) if isinstance(item, Mapping)
    ]
    if not catalyst:
        unavailable_reasons["catalyst"] = sections["news"]["unavailable_reason"] or (
            "catalyst_unavailable: no news items returned"
        )

    linked_names = [
        _stamp(item, source=sections["linked"]["source"] or source,
               as_of=sections["linked"]["as_of"] or quote_as_of,
               delayed=sections["linked"]["delayed"])
        for item in (evaluation["linked"] or []) if isinstance(item, Mapping)
    ]
    if not linked_names:
        unavailable_reasons["linked_names"] = sections["linked"]["unavailable_reason"] or (
            "linked_names_unavailable: no linked names returned"
        )

    levels = evaluation["levels"]
    if levels is not None:
        levels = _stamp(levels, source=sections["levels"]["source"] or source,
                        as_of=sections["levels"]["as_of"] or quote_as_of,
                        delayed=sections["levels"]["delayed"])
    else:
        levels = {
            "unavailable_reason": sections["levels"]["unavailable_reason"]
            or "levels_unavailable: no levels data returned",
            "source": sections["levels"]["source"],
            "as_of": sections["levels"]["as_of"],
            "delayed": sections["levels"]["delayed"],
        }
        unavailable_reasons["levels"] = levels["unavailable_reason"]

    result = evaluation["result"]
    caveats = list(evaluation["item"]["caveats"])
    if quote_missing_reason and quote_missing_reason not in caveats:
        caveats.append(quote_missing_reason)
    assessment = {
        "score": result["score"],
        "severity": result["severity"],
        "tags": list(result["tags"]),
        "caveats": caveats,
        "candidates": list(result["candidates"]),
        "market_context": result["market_context"],
        "source": str(result.get("source") or source),
        "as_of": str(result.get("as_of") or quote_as_of),
        "delayed": evaluation["item"]["delayed"],
    }
    return {
        "status": "ok",
        "symbol": sym,
        "as_of": as_of,
        "session_date": session_date,
        "quote": dict(quote) if quote is not None else None,
        "timeline": timeline,
        "depth": depth,
        "derivatives": derivatives,
        "catalyst": catalyst,
        "linked_names": linked_names,
        "levels": levels,
        "assessment": assessment,
        "source": source,
        "delayed": delayed,
        "unavailable_reasons": unavailable_reasons,
    }


def default_persist_fn(
    payload: Mapping[str, Any],
    *,
    now: Optional[datetime] = None,
    session_date: Optional[str] = None,
) -> dict:
    """Write quote observations and deduplicated detector events in one short session."""
    from db.database import SessionLocal
    from db.models.abnormal_radar import AbnormalEvent, AbnormalQuoteSnapshot

    moment = _normalize_now(now)
    date_str = session_date or moment.date().isoformat()
    quotes = payload.get("quotes") or {}
    results = payload.get("results") or {}
    written_quotes = 0
    written_events = 0
    errors: list[str] = []
    with SessionLocal() as db:
        for key, quote in quotes.items():
            try:
                db.add(AbnormalQuoteSnapshot(
                    instrument_key=str(key),
                    symbol=str(quote.get("symbol") or key),
                    ts=_parse_ist(quote.get("as_of")) or moment,
                    source=str(quote.get("source") or SOURCE),
                    as_of=quote.get("as_of"),
                    latency_seconds=_num(quote.get("latency_seconds")),
                    delayed=bool(quote.get("delayed", False)),
                    ltp=_num(quote.get("ltp")),
                    prev_close=_num(quote.get("prev_close")),
                    open=_num(quote.get("open")),
                    high=_num(quote.get("high")),
                    low=_num(quote.get("low")),
                    close=_num(quote.get("close")),
                    volume=_num(quote.get("volume")),
                    vwap=_num(quote.get("vwap")),
                    net_change=_num(quote.get("net_change")),
                    change_pct=_num(quote.get("change_pct")),
                    lower_circuit_limit=_num(quote.get("lower_circuit_limit")),
                    upper_circuit_limit=_num(quote.get("upper_circuit_limit")),
                    circuit_status=quote.get("circuit_status"),
                    total_buy_quantity=_num(quote.get("total_buy_quantity")),
                    total_sell_quantity=_num(quote.get("total_sell_quantity")),
                    best_bid_qty=_num(quote.get("best_bid_qty")),
                    best_ask_qty=_num(quote.get("best_ask_qty")),
                    buy_levels_json=json.dumps(quote.get("buy_levels") or [], sort_keys=True),
                    sell_levels_json=json.dumps(quote.get("sell_levels") or [], sort_keys=True),
                    oi=_num(quote.get("oi")),
                    previous_oi=_num(quote.get("previous_oi")),
                    year_high=_num(quote.get("year_high")),
                    year_low=_num(quote.get("year_low")),
                    cas_eligible=quote.get("cas_eligible"),
                    indicative_imbalance_quantity_total=_num(
                        quote.get("indicative_imbalance_quantity_total")
                    ),
                ))
                written_quotes += 1
            except Exception as exc:
                errors.append(f"quote_persist:{key}:{type(exc).__name__}: {exc}")
        db.flush()
        existing = {row[0] for row in db.query(AbnormalEvent.dedupe_key).all()}
        for key, result in results.items():
            quote = quotes.get(key) or {}
            for cand in result.get("candidates") or []:
                dedupe_key = str(cand.get("dedupe_key") or "")[:160]
                if not dedupe_key or dedupe_key in existing:
                    continue
                try:
                    db.add(AbnormalEvent(
                        dedupe_key=dedupe_key,
                        symbol=str(cand.get("symbol") or quote.get("symbol") or key),
                        instrument_key=str(key),
                        rule_id=str(cand["rule_id"]),
                        severity=str(cand.get("severity") or "info"),
                        direction=cand.get("direction"),
                        state="active",
                        title=str(cand.get("title") or "")[:200],
                        body=str(cand.get("body") or "")[:2000] or None,
                        evidence_json=json.dumps(cand.get("evidence") or {}, sort_keys=True, default=str),
                        score=float(result.get("score") or 0.0),
                        session_date=date_str,
                        occurred_at=_parse_ist(cand.get("occurred_at")) or moment,
                    ))
                    existing.add(dedupe_key)
                    written_events += 1
                except Exception as exc:
                    errors.append(f"event_persist:{dedupe_key}:{type(exc).__name__}: {exc}")
        db.commit()
    return {"quotes": written_quotes, "events": written_events, "errors": errors}


def default_emit_fn(
    candidates: Sequence[Mapping[str, Any]],
    *,
    now: Optional[datetime] = None,
    session_date: Optional[str] = None,
) -> dict:
    """Emit notifier candidates typed against ``api.notifier.catalog`` ids."""
    from api.notifier.catalog import catalog_by_id
    from api.notifier.service import create_event
    from db.database import SessionLocal

    catalog = catalog_by_id()
    moment = _normalize_now(now)
    emitted = 0
    errors: list[str] = []
    with SessionLocal() as db:
        for cand in candidates or []:
            event_type = _RULE_TO_CATALOG_ID.get(str(cand.get("rule_id")))
            if event_type not in catalog:
                continue
            evidence = dict(cand.get("evidence") or {})
            dedupe_key = f"abnormal:{cand.get('dedupe_key')}"[:160]
            try:
                _, inserted = create_event(db, {
                    **dict(cand),
                    "event_type": event_type,
                    "entity_kind": "symbol",
                    "entity_id": str(cand.get("entity_id") or cand.get("symbol") or "unknown"),
                    "dedupe_key": dedupe_key,
                    "occurred_at": _parse_ist(cand.get("occurred_at")) or moment,
                    "payload": {
                        "rule_id": cand.get("rule_id"),
                        "evidence": evidence,
                        "caveats": list(cand.get("caveats") or []),
                        "source": evidence.get("source") or SOURCE,
                        "as_of": evidence.get("as_of"),
                        "delayed": evidence.get("delayed", False),
                        "latency_seconds": evidence.get("latency_seconds"),
                        "session_date": session_date,
                    },
                })
                if inserted:
                    emitted += 1
            except Exception as exc:
                errors.append(f"emit:{dedupe_key}:{type(exc).__name__}: {exc}")
        db.commit()
    return {"emitted": emitted, "errors": errors}


def run_abnormal_tick(
    *,
    now: Optional[datetime] = None,
    deps: Optional[Mapping[str, Any]] = None,
) -> dict:
    """One market-hours-gated, single-flight radar tick with persistence and emission."""
    moment, as_of, session_date, _ = _clock(now)
    summary = {"scanned": 0, "flagged": 0, "persisted": 0, "errors": [], "as_of": as_of}
    if not trading_utils.is_market_open(moment):
        return summary
    if not _TICK_LOCK.acquire(blocking=False):
        summary["errors"].append("single_flight_busy")
        return summary
    try:
        resolved = resolve_deps(deps)
        shortlist = _shortlist(resolved, "all_equity", moment)
        tiers = _run_tiers(
            shortlist, resolved,
            moment=moment, as_of=as_of, session_date=session_date, market_state="open",
        )
        evaluations = tiers["evaluations"]
        items = [evaluation["item"] for evaluation in evaluations.values()]
        summary["scanned"] = len(items)
        summary["flagged"] = sum(1 for item in items if item["tags"])
        payload = {
            "quotes": tiers["quotes"],
            "results": {key: evaluation["result"] for key, evaluation in evaluations.items()},
            "items": items,
            "as_of": as_of,
            "session_date": session_date,
            "source": SOURCE,
        }
        candidates = [
            cand for evaluation in evaluations.values()
            for cand in evaluation["result"]["candidates"]
        ]
        persist_result = _call_hook(
            resolved["persist_fn"], payload, now=moment, session_date=session_date
        )
        if isinstance(persist_result, Mapping):
            summary["persisted"] = int(persist_result.get("events") or 0)
            summary["errors"].extend(str(err) for err in (persist_result.get("errors") or []))
        else:
            summary["persisted"] = int(persist_result or 0)
        emit_result = _call_hook(
            resolved["emit_fn"], candidates, now=moment, session_date=session_date
        )
        if isinstance(emit_result, Mapping):
            summary["errors"].extend(str(err) for err in (emit_result.get("errors") or []))
    except Exception as exc:
        logger.exception("abnormal radar tick failed")
        summary["errors"].append(f"{type(exc).__name__}: {exc}")
    finally:
        _TICK_LOCK.release()
    return summary
