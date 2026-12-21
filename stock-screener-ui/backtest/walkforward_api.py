"""Production walk-forward endpoint draft (artifact lane, NOT wired to routes).

Drop-in target: a sibling ``handle_run_walkforward`` next to
``handle_run_backtest`` in ``backtest/api.py``. Wave-4 minimal edits are:
copy this module's handler + helpers into ``backtest/api.py`` (or a new
``backtest/walkforward_api.py``), keep the existing
``from api.utils import _sanitize_for_json`` import instead of the lazy
fallback below, and add the FastAPI route sketched in DESIGN_APPLIED.md.
No other repo code is needed. The harness core (slicing / filtering /
selection) is adapted from the wfo-prototype lane
(``.agent-artifacts/backtest-verification/wfo-prototype/wfo.py``) so this
file stays self-contained; prototype leakage rules are preserved verbatim.

Request body schema (mirrors ``handle_run_backtest`` body fields where they
exist: ``strategy``/``symbols``/``params``/``days``/``include_costs``/
``user_id``/``variation_id``):

    strategy_id    str, required-ish (default 'orb'). ``strategy`` accepted
                   as alias (the existing /run key); strategy_id wins.
    symbols        list[str], required, non-empty.
    days           int 1..365 (default 90), fetch lookback like /run.
                   Week42 exception (wfo-week42-days, option B): ``days`` is
                   ignored for week42 ids -- parity with week42 ``run()``,
                   which never uses ``days`` (fetch_daily has no window arg;
                   the full chart-patterns 1D cache frame is the universe).
                   The handler instead mirrors run()'s per-class
                   ``lookback_min`` gate. Explicit ``start``/``end`` still pin
                   the universe via ``_frame_to_candles`` for every family.
    start, end     "YYYY-MM-DD" strings; both-or-neither. When given they
                   override ``days`` for fetching and the fetched frame is
                   sliced to IST dates in [start, end] inclusive.
    params         dict (default {}), base params merged under every grid entry.
    param_grid     list[dict] (default [params]). Each entry is an override
                   dict merged over ``params``: {**params, **entry}. A
                   dict-of-lists grid is REJECTED (see DESIGN_APPLIED.md).
    train_bars, test_bars, step_bars        bar-based windows (all three).
    train_days, test_days, step_days        IST-session-based windows (all three).
                   Exactly one complete set must be supplied.
    warmup_bars    int >= 0, optional. Default per timeframe (see
                   _default_warmup_bars). In day mode, bars before window start.
    warmup_days    int >= 0, optional, day mode only; aligns warmup start to
                   the first bar of that many sessions earlier (wins over
                   warmup_bars when both are given in day mode).
    include_costs  bool (default True), top-level authoritative like /run:
                   stamped into merged params. NOTE candle adapters always
                   book costs into trade net_pnl (week42 excepted: it reads
                   this flag), so False does NOT make scores gross -- see
                   DESIGN_APPLIED.md deviations.
    timeframe      inside params (int minutes for intraday strategies, as in
                   /run); grid entries may not vary it (fetch is once).
    score          "net_pnl" (default, only supported preset v1).
    variation_id   optional passthrough echo (like /run).
    user_id        int (default 1), cache-key component (like /run).
    access_token   optional; passthrough to _fetch_frame client factory
                   (mirrors run_single_stock_backtest arg), never cached.
    save_to_history / log_to_journal: accepted keys, but True raises
                   ValueError in v1 (WFO results do not fit the /run
                   persistence shape; deliberate, not silent).

Validation errors raise ValueError with house-style messages (the /run
handler returns {'error': ...} dicts instead; the proposed FastAPI route
maps ValueError -> HTTP 400, documented in DESIGN_APPLIED.md). Runtime
per-symbol failures (fetch error, too-short frame, adapter exception) are
recorded in ``skipped_symbols`` like /run's ``skipped_stocks``; if EVERY
symbol fails, handle_run_walkforward raises a single ValueError.

Test seams (module-level, monkeypatchable):
    _fetch_frame(symbol, *, strategy_id, timeframe, days, start, end,
                 access_token) -> DataFrame|CandleData fetched ONCE per symbol.
    _resolve_adapter(canonical_strategy_id) -> StrategyPort adapter.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from datetime import date, datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .api import _nonfinite_number_errors

__all__ = [
    "handle_run_walkforward",
    "build_walkforward_cache_key",
    "build_walkforward_inmem_cache",
    "resolve_warmup_for_cache",
    "_fetch_frame",
    "_resolve_adapter",
    "_canonical_strategy_id",
    "_adapter_id_for",
    "_validator_context",
    "_validated_adapter_trades",
    "_default_warmup_bars",
    "_resolve_adapter_params",
    "WEEK42_STRATEGY_IDS",
    "MAX_ADAPTER_CALLS",
    "MAX_PARAM_GRID",
    "MAX_SPAN_DAYS",
    "MAX_SPAN_DAYS_DAILY",
    "MAX_PLANNED_WINDOWS",
    "MAX_TIMEFRAME_MINUTES",
    "MAX_SYMBOLS",
]

MAX_ADAPTER_CALLS = 10000
MAX_PARAM_GRID = 50
MAX_SYMBOLS = 100
# Security caps: 400d explicit span covers the largest universe the days
# path itself fetches intraday (days<=365 + 30d fetch expansion in
# _fetch_frame = 395d); the 52w 500d+ lookback is internal fetch expansion
# (backtest.utils.get_52w_backtest_dates), not a user span. At tf<=15 the
# 30-day Upstox chunk loop makes 400d ~14 chunks/symbol, in line with the
# already-accepted days=365 fetch. Planned-window cap is cumulative across
# symbols and checked by arithmetic before any window dicts are built.
MAX_SPAN_DAYS = 400
# Daily families fetch in 3650d chunks, so the intraday chunk-amplification
# rationale behind the 400d cap does not apply; the planned-window cap
# downstream still bounds the work an explicit long daily span can create.
MAX_SPAN_DAYS_DAILY = 4000
MAX_PLANNED_WINDOWS = 10000
MAX_TIMEFRAME_MINUTES = 10080  # 7 * 1440; loose absurdity bound only

# User-facing STRATEGIES id (backtest/strategies/__init__.py) -> same id.
# Adapter registry (backtest/adapters) uses week52_* for the two 52w
# strategies whose STRATEGIES ids are 52w_*; week42 ids are direct.
_STRATEGY_ALIASES = {
    "week52_chaser": "52w_chaser",
    "week52_target": "52w_target",
}
_ADAPTER_ID_BY_STRATEGY = {
    "52w_chaser": "week52_chaser",
    "52w_target": "week52_target",
}
# Keep in lockstep with backtest/adapters/week42.py WEEK42_STRATEGY_CLASSES.
WEEK42_STRATEGY_IDS = (
    "accum_breakout",
    "accum_adx_gated",
    "gap_and_go",
    "high52w_vol",
    "failed_breakdown",
    "ema_stack",
    "ema_stack_nogate",
    "adx_breakout",
    "adx_breakout_nogate",
    "rsi_thrust",
    "base_20d",
    "base_52w",
)
_DAILY_52W_IDS = frozenset({"52w_chaser", "52w_target"})
_DAILY_PATTERN_IDS = frozenset({"pattern_trade"})
_STRATEGY_MODULES = {
    "orb": "backtest.strategies.orb",
    "sr_breakout": "backtest.strategies.sr_breakout",
    "52w_chaser": "backtest.strategies.week52_chaser",
    "52w_target": "backtest.strategies.week52_target",
    "ema_cross": "backtest.strategies.ema_cross",
    "smc": "backtest.strategies.smc",
    "pattern_trade": "backtest.strategies.pattern_trade",
}
# Adapter-id -> (module, class) for adapters that dispatch registers lazily
# inside run_single (ema_cross, smc, week52_chaser) or at strategy import
# (orb, sr_breakout, week52_target). Week42 registers all 12 on import of
# backtest.adapters.week42.
_ADAPTER_IMPORTS = {
    "orb": ("backtest.adapters.orb", "OrbCandleAdapter"),
    "sr_breakout": ("backtest.adapters.sr_breakout", "SrBreakoutCandleAdapter"),
    "ema_cross": ("backtest.adapters.ema_cross", "EmaCrossCandleAdapter"),
    "smc": ("backtest.adapters.smc", "SmcCandleAdapter"),
    "week52_chaser": ("backtest.adapters.week52_chaser", "Week52ChaserCandleAdapter"),
    "week52_target": ("backtest.adapters.week52_target", "Week52TargetCandleAdapter"),
}

_IST = None


def _ist_tz():
    global _IST
    if _IST is None:
        from zoneinfo import ZoneInfo

        _IST = ZoneInfo("Asia/Kolkata")
    return _IST


def _now_iso() -> str:
    try:
        return datetime.now(_ist_tz()).isoformat()
    except Exception:
        return datetime.now(timezone.utc).isoformat()


# --------------------------------------------------------------------------
# Regime-dependent helpers: ids, warmup defaults, adapter params
# --------------------------------------------------------------------------

def _canonical_strategy_id(strategy_id: str) -> str:
    """User/adapter id -> STRATEGIES registry id (week52_* -> 52w_*)."""
    return _STRATEGY_ALIASES.get(strategy_id, strategy_id)


def _adapter_id_for(canonical_strategy_id: str) -> str:
    """STRATEGIES id -> candle-adapter registry id (52w_* -> week52_*)."""
    return _ADAPTER_ID_BY_STRATEGY.get(canonical_strategy_id, canonical_strategy_id)


# Validator contexts (backtest.adapters.validate_trades) use the long
# 52w profile ids; STRATEGIES/registry canonical ids are 52w_*. Passing
# 52w_* verbatim would raise unknown-context, so map explicitly.
_VALIDATOR_CONTEXT_BY_STRATEGY_ID = {
    "52w_chaser": "week52_chaser",
    "52w_target": "week52_target",
}


def _validator_context(canonical_strategy_id: str) -> str:
    """Strategy id -> validate_trades context (52w_* -> week52_*; rest unchanged)."""
    canonical = _canonical_strategy_id(canonical_strategy_id or "")
    return _VALIDATOR_CONTEXT_BY_STRATEGY_ID.get(canonical, canonical)


def _is_daily_strategy(canonical_strategy_id: str) -> bool:
    return (
        canonical_strategy_id in _DAILY_52W_IDS
        or canonical_strategy_id in WEEK42_STRATEGY_IDS
        or canonical_strategy_id in _DAILY_PATTERN_IDS
    )


def _default_warmup_bars(*, daily: bool, timeframe_minutes: Optional[int]) -> int:
    """Default warmup when warmup_bars is omitted.

    Daily strategies: 250 bars (~1 trading year; the 52w family looks back
    up to 252 sessions). Intraday: ~2 sessions of bars (750 minutes' worth
    of bars), clamped to [20, 750]: tf=1 -> 750, tf=5 -> 150, tf=15 -> 50,
    tf=30 -> 25, tf=60 -> 20. Session-reset adapters (e.g. EmaCross) are
    unaffected by cross-session warmup; cross-session indicators get the
    history they need, and window-0 warmup is clipped at bar 0 regardless.
    """
    if daily:
        return 250
    tf = max(1, int(timeframe_minutes or 5))
    return max(20, min(750, math.ceil(750 / tf)))


def _resolve_adapter_params(canonical_strategy_id: str, merged: Dict[str, Any]) -> Dict[str, Any]:
    """Resolved params handed to the adapter (mirrors run_single dispatch).

    Most adapters read canonical get_params keys directly with .get
    defaults (verified in backtest/adapters/*), so merged params pass
    through. The one wrapper-side resolution v1 must repeat is ORB's
    cooldown_minutes -> cooldown_bars conversion (strategies/orb.py
    resolve_cooldown_bars, which its run_single applies before dispatch;
    the ORB adapter itself only reads cooldown_bars).
    """
    resolved = dict(merged)
    if canonical_strategy_id == "orb":
        try:
            from backtest.strategies.orb import resolve_cooldown_bars

            tf = int(resolved.get("timeframe", 5))
            resolved["cooldown_bars"] = resolve_cooldown_bars(resolved, tf)
        except Exception:
            pass  # adapter default (3) applies; grid echo stays as supplied
    return resolved


# --------------------------------------------------------------------------
# Cache (mirrors build_backtest_cache_key / build_backtest_inmem_cache)
# --------------------------------------------------------------------------

def resolve_warmup_for_cache(body: Dict[str, Any]) -> tuple[Optional[int], Optional[int]]:
    """Warmup values the handler will actually use, for the route cache key.

    The route hashes a request before the handler runs, but the handler
    defaults ``warmup_bars`` per strategy/timeframe (``_default_warmup_bars``).
    Hashing the raw body would never match the payload stored under the
    handler's key. Resolve through ``_parse_body`` so both keys agree by
    construction; invalid bodies fall back to the raw values because the
    handler rejects them before anything is cached.
    """
    try:
        spec = _parse_body(body)
    except ValueError:
        return body.get("warmup_bars"), body.get("warmup_days")
    return spec["warmup_bars"], spec["warmup_days"]


def build_walkforward_cache_key(
    user_id: int,
    strategy_id: str,
    symbols: Sequence[str],
    params: Optional[Dict] = None,
    param_grid: Optional[Sequence[Dict]] = None,
    days: Optional[int] = None,
    start: Optional[str] = None,
    end: Optional[str] = None,
    train_bars: Optional[int] = None,
    test_bars: Optional[int] = None,
    step_bars: Optional[int] = None,
    train_days: Optional[int] = None,
    test_days: Optional[int] = None,
    step_days: Optional[int] = None,
    warmup_bars: Optional[int] = None,
    warmup_days: Optional[int] = None,
    include_costs: Optional[bool] = None,
    score: str = "net_pnl",
    variation_id: Optional[str] = None,
) -> str:
    """Deterministic walk-forward cache key (dedicated builder, by design).

    NOT build_backtest_cache_key: that hashes only strategy/symbols/params/
    days/variation/include_costs, so distinct grids/windows would collide.
    The "walkforward:" prefix also keeps these entries disjoint from /run.
    ``param_grid`` should be the MERGED grid (base+overrides) so equivalent
    requests hash identically regardless of how overrides were split.
    """
    canonical = _canonical_strategy_id(strategy_id)
    params_for_key = dict(params or {})
    effective_include_costs = (
        bool(include_costs) if include_costs is not None
        else bool(params_for_key.get("include_costs", True))
    )
    params_for_key["include_costs"] = effective_include_costs
    payload = {
        "strategy": canonical,
        "symbols": sorted(symbols or []),
        "params": params_for_key,
        "param_grid": [dict(p) for p in (param_grid or [])],
        "days": days,
        "start": start,
        "end": end,
        "train_bars": train_bars,
        "test_bars": test_bars,
        "step_bars": step_bars,
        "train_days": train_days,
        "test_days": test_days,
        "step_days": step_days,
        "warmup_bars": warmup_bars,
        "warmup_days": warmup_days,
        "include_costs": effective_include_costs,
        "score": score,
        "variation_id": variation_id,
    }
    canonical_json = json.dumps(payload, sort_keys=True, default=str)
    hash_hex = hashlib.md5(canonical_json.encode()).hexdigest()[:16]
    return f"walkforward:{user_id}:{canonical}:{hash_hex}"


def build_walkforward_inmem_cache(result: Dict) -> Dict:
    """In-memory cache dict for a walk-forward result.

    Mirrors build_backtest_inmem_cache's pattern (section dict via .get
    defaults) but with WFO sections. Deliberately NOT the run shape: there
    is no candles/chart_data here, and feeding WFO results through
    build_backtest_inmem_cache would silently fabricate empty sections.
    """
    return {
        "config": result.get("config", {}),
        "per_symbol": result.get("per_symbol", {}),
        "oos_trades": result.get("oos_trades", []),
        "totals": result.get("totals", {}),
        "skipped_symbols": result.get("skipped_symbols", []),
    }


# --------------------------------------------------------------------------
# Harness core (adapted from wfo-prototype wfo.py; leakage rules unchanged)
# --------------------------------------------------------------------------

def _plain(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {str(k): _plain(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_plain(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return _plain(obj.tolist())
    if isinstance(obj, np.generic):
        return _plain(obj.item())
    if isinstance(obj, datetime):
        return obj.isoformat()
    return obj


def _sanitize_for_json(obj: Any) -> Any:
    """House sanitizer (api.utils._sanitize_for_json) with local fallback.

    On drop-in, backtest/api.py already imports the house one; this lazy
    import keeps the artifact importable standalone.
    """
    try:
        from api.utils import _sanitize_for_json as _house

        return _house(obj)
    except Exception:
        pass

    def _rec(o: Any) -> Any:
        if o is None or isinstance(o, (str, bool, int)):
            return o
        if isinstance(o, float):
            return o if math.isfinite(o) else None
        if isinstance(o, dict):
            return {str(k): _rec(v) for k, v in o.items()}
        if isinstance(o, (list, tuple, set, frozenset)):
            return [_rec(v) for v in o]
        if isinstance(o, np.generic):
            return _rec(o.item())
        if isinstance(o, datetime):
            return o.isoformat()
        return _plain(o)

    return _rec(obj)


def _default_score(trades: List[Dict[str, Any]]) -> float:
    total = 0.0
    for t in trades:
        v = t.get("net_pnl") if isinstance(t, dict) else None
        if v is None:
            continue
        try:
            total += float(v)
        except (TypeError, ValueError):
            continue
    return float(total)


def _to_ist(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=_ist_tz())
    return dt.astimezone(_ist_tz())


def _parse_trade_time(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return _to_ist(value)
    if isinstance(value, np.datetime64):
        try:
            return _to_ist(value.astype("datetime64[us]").item())
        except Exception:
            return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float, np.integer, np.floating)):
        v = float(value)
        if not math.isfinite(v):
            return None
        if abs(v) >= 1e17:
            secs = v / 1e9
        elif abs(v) >= 1e14:
            secs = v / 1e6
        elif abs(v) >= 1e11:
            secs = v / 1e3
        elif abs(v) >= 1e9:
            secs = v
        else:
            return None
        try:
            return datetime.fromtimestamp(secs, tz=timezone.utc).astimezone(_ist_tz())
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        if s.endswith(("Z", "z")):
            s = s[:-1] + "+00:00"
        try:
            return _to_ist(datetime.fromisoformat(s))
        except ValueError:
            pass
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S",
                    "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                return _to_ist(datetime.strptime(s, fmt))
            except ValueError:
                continue
        return None
    return None


def _bar_ist_datetime(candles, idx: int) -> datetime:
    fn = getattr(candles, "ist_datetime", None)
    if callable(fn):
        return _to_ist(fn(idx))
    ts = int(candles.ts_ns[idx])
    return datetime.fromtimestamp(ts / 1e9, tz=timezone.utc).astimezone(_ist_tz())


def _bar_utc_datetime(candles, idx: int) -> datetime:
    ts = int(candles.ts_ns[idx])
    return datetime.fromtimestamp(ts / 1e9, tz=timezone.utc)


def _trade_time_convention(canonical_strategy_id: str) -> str:
    """Naive trade-time wall convention of the producing adapter family.

    Intraday adapters (orb/sr/ema/smc via build_trade_record) stamp IST wall
    times; the 52w adapters stamp UTC wall times (get_date_from_ns /
    fromtimestamp(tz=utc)); week42 trades carry entry_date/exit_date only
    (no entry_time) and are resolved via the date index in
    _filter_trades_in_window, not the time index. Used only to break
    genuine IST/UTC string collisions (see _trade_entry_index).
    """
    if _canonical_strategy_id(canonical_strategy_id or "") in _DAILY_52W_IDS:
        return "utc"
    return "ist"


_TRADE_TIME_FMT = "%Y-%m-%dT%H:%M"


def _trade_date_key(value: Any) -> Optional[str]:
    """ISO ``YYYY-MM-DD`` key for a date/datetime/date-string, or None.

    Week42 native trades stamp ``entry_date``/``exit_date`` as ISO date
    strings (``str(date)``); accept ``date``/``datetime`` (incl. pandas
    Timestamp), ``numpy.datetime64`` and date/datetime strings defensively
    so a future adapter variant returning real date objects still resolves.
    Aware datetimes convert to IST first; naive values use their own date.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        dt = value.astimezone(_ist_tz()) if value.tzinfo is not None else value
        return dt.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, np.datetime64):
        try:
            if np.isnat(value):
                return None
            return str(value.astype("datetime64[D]"))
        except Exception:
            return None
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        try:
            return date.fromisoformat(s).isoformat()
        except ValueError:
            pass
        t = s[:-1] + "+00:00" if s.endswith(("Z", "z")) else s
        try:
            dt = datetime.fromisoformat(t)
        except ValueError:
            dt = None
        if dt is not None:
            if dt.tzinfo is not None:
                dt = dt.astimezone(_ist_tz())
            return dt.date().isoformat()
        if len(s) >= 10:
            try:
                return date.fromisoformat(s[:10]).isoformat()
            except ValueError:
                return None
        return None
    return None


def _build_trade_date_index(candles) -> Dict[str, int]:
    """{IST date ISO string: first bar index with that ist_date} (O(bars)).

    First bar wins so duplicate sessions / repeated dates stay
    deterministic. Week42 entries occur at a session bar (base variants:
    next-session open, signal_date is the prior bar; gap_and_go: same-day
    open), so the first bar of the entry IST date is the entry bar.
    """
    date_index: Dict[str, int] = {}
    ist_dates = getattr(candles, "ist_date", None)
    if ist_dates is not None:
        for i, raw in enumerate(np.asarray(ist_dates)):
            key = _trade_date_key(raw)
            if key is not None and key not in date_index:
                date_index[key] = i
        return date_index
    for i in range(len(candles)):
        key = _bar_ist_datetime(candles, i).date().isoformat()
        if key not in date_index:
            date_index[key] = i
    return date_index


def _build_trade_time_index(candles):
    """{(IST-wall, UTC-wall) minute string: first bar index} for all bars.

    Built once per symbol (O(bars)); duplicate formatted strings keep the
    first bar so duplicate timestamps stay deterministic. Returns a
    3-tuple ``(ist_index, utc_index, date_index)`` where ``date_index``
    maps IST date ISO strings to their first bar (see
    _build_trade_date_index) for date-only (week42) trades.
    """
    ist_index: Dict[str, int] = {}
    utc_index: Dict[str, int] = {}
    for i in range(len(candles)):
        ist_key = _bar_ist_datetime(candles, i).strftime(_TRADE_TIME_FMT)
        if ist_key not in ist_index:
            ist_index[ist_key] = i
        utc_key = _bar_utc_datetime(candles, i).strftime(_TRADE_TIME_FMT)
        if utc_key not in utc_index:
            utc_index[utc_key] = i
    return (ist_index, utc_index, _build_trade_date_index(candles))


def _trade_naive_wall(value: Any):
    """(naive wall datetime, forced convention or None) for str/datetime times.

    Aware values force their convention (offset 0 -> UTC wall, any other
    offset -> IST wall); naive values force nothing. Other types return
    (None, None) so the caller falls back to the legacy time parse.
    """
    dt: Optional[datetime] = None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str):
        s = value.strip()
        if not s:
            return None, None
        if s.endswith(("Z", "z")):
            s = s[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(s)
        except ValueError:
            for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M",
                        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
                try:
                    dt = datetime.strptime(s, fmt)
                    break
                except ValueError:
                    continue
            if dt is None:
                return None, None
    else:
        return None, None
    if dt.tzinfo is not None and dt.utcoffset() is not None:
        if dt.utcoffset().total_seconds() == 0:
            return dt.replace(tzinfo=None), "utc"
        return dt.astimezone(_ist_tz()).replace(tzinfo=None), "ist"
    return dt, None


def _trade_entry_index(time_index, value: Any, preferred_convention: str = "ist") -> Optional[int]:
    """Bar index whose IST-wall or UTC-wall minute string equals ``value``.

    Both conventions are tried against the real bars, so the tagging of the
    naive string never matters. If both match *different* bars (only possible
    for intraday overlap times, e.g. "09:30" = 09:30 IST session open vs the
    bar at 15:00 IST / 09:30 UTC) the preferred convention decides; the
    handler passes the producing strategy's convention, direct callers
    default to IST (every current intraday adapter stamps IST, and UTC
    daily stamps 18:30 never collide with IST-midnight daily stamps).
    Non-minute-aligned or unparseable values return None (legacy fallback).
    Accepts both the current 3-tuple index and a legacy 2-tuple
    ``(ist_index, utc_index)``; date-only trades are resolved separately
    via _trade_date_entry_index.
    """
    ist_index, utc_index = time_index[0], time_index[1]
    wall, forced = _trade_naive_wall(value)
    if wall is None or wall.second or wall.microsecond:
        return None
    key = wall.strftime(_TRADE_TIME_FMT)
    ist_idx = ist_index.get(key)
    utc_idx = utc_index.get(key)
    if forced == "utc":
        return utc_idx
    if forced == "ist":
        return ist_idx
    if ist_idx is not None and utc_idx is not None and ist_idx != utc_idx:
        return utc_idx if preferred_convention == "utc" else ist_idx
    return ist_idx if ist_idx is not None else utc_idx


def _trade_date_entry_index(date_index, value: Any) -> Optional[int]:
    """First bar index whose IST date equals a date-only trade date value."""
    if not date_index:
        return None
    key = _trade_date_key(value)
    if key is None:
        return None
    return date_index.get(key)


def _filter_trades_in_window(trades, candles_full, start_idx: int, end_idx: int,
                             *, _time_index=None, _preferred_convention: str = "ist"):
    """Keep trades entered in [start, end) bars and exited before end.

    Attribution is by bar index: entry/exit timestamps are mapped back to
    bars via _trade_entry_index (IST-wall and UTC-wall tried, so the 52w
    UTC stamps land on their real bars instead of shifting -5:30). Trades
    that do not resolve to real bars (numeric or non-bar-aligned times)
    keep the legacy IST time comparison verbatim.

    Date-only deviation (wfo-datefix): trades with no ``entry_time`` but
    with ``entry_date`` (the 12 week42 ids; ``new_patterns_week42`` stamps
    ISO date strings, entry bar = session of ``entry_date``) are resolved
    via the date index (first bar whose ``ist_date`` equals the date) and
    then go through the same index-in-window logic, exit via ``exit_date``
    when ``exit_time`` is absent. The wfo-live-fix draft deliberately kept
    its predecessor's drop-all-week42 behaviour; the wfo-resolver smoke
    proved that makes every week42 train score 0.0 and OOS count 0 despite
    successful payloads, so this branch intentionally changes that.
    """
    n = len(candles_full)
    if not (0 <= start_idx < end_idx <= n):
        raise ValueError(f"invalid window [{start_idx}, {end_idx}) for {n} bars")
    if _time_index is None:
        try:
            _time_index = _build_trade_time_index(candles_full)
        except Exception:
            _time_index = None
    low = _bar_ist_datetime(candles_full, start_idx)
    high_exclusive = _bar_ist_datetime(candles_full, end_idx) if end_idx < n else None
    # Date index: third element of a freshly built index; a legacy 2-tuple
    # (or a failed time-index build) gets one built lazily exactly once.
    _date_index = None
    _date_index_tried = False
    if _time_index is not None:
        try:
            if len(_time_index) > 2:
                _date_index = _time_index[2]
        except Exception:
            _date_index = None
    kept: List[Dict[str, Any]] = []
    dropped = 0
    for t in trades or []:
        if not isinstance(t, dict):
            dropped += 1
            continue
        entry_idx = exit_idx = None
        if _time_index is not None:
            entry_idx = _trade_entry_index(
                _time_index, t.get("entry_time"), _preferred_convention)
            exit_idx = _trade_entry_index(
                _time_index, t.get("exit_time"), _preferred_convention)
        # Date-only branch: only when entry_time is missing (absent/None/"").
        _entry_time_val = t.get("entry_time")
        if (entry_idx is None
                and (_entry_time_val is None
                     or (isinstance(_entry_time_val, str)
                         and not _entry_time_val.strip()))
                and t.get("entry_date") is not None):
            if _date_index is None and not _date_index_tried:
                _date_index_tried = True
                try:
                    _date_index = _build_trade_date_index(candles_full)
                except Exception:
                    _date_index = None
            if _date_index is not None:
                entry_idx = _trade_date_entry_index(
                    _date_index, t.get("entry_date"))
                if exit_idx is None and t.get("exit_date") is not None:
                    exit_idx = _trade_date_entry_index(
                        _date_index, t.get("exit_date"))
        if entry_idx is not None and exit_idx is not None:
            if (entry_idx < start_idx or entry_idx >= end_idx
                    or exit_idx < entry_idx or exit_idx >= end_idx):
                dropped += 1
                continue
            kept.append(_plain(dict(t)))
            continue
        entry_dt = _parse_trade_time(t.get("entry_time"))
        exit_dt = _parse_trade_time(t.get("exit_time"))
        if entry_dt is None or exit_dt is None:
            dropped += 1
            continue
        if entry_dt < low:
            dropped += 1
            continue
        if high_exclusive is not None and entry_dt >= high_exclusive:
            dropped += 1
            continue
        if exit_dt < entry_dt:
            dropped += 1
            continue
        if high_exclusive is not None and exit_dt >= high_exclusive:
            dropped += 1
            continue
        kept.append(_plain(dict(t)))
    return kept, dropped


_ARRAY_FIELDS = ("ts_ns", "open", "high", "low", "close", "volume",
                 "ist_hour", "ist_minute", "ist_date")


def _slice_candles(candles, start: int, end: int):
    """Zero-copy window slice of a CandleData (views into the parent arrays).

    The only consumers are the candle adapters via
    ``_walk_forward_symbol`` (train/test ``run_on_candles`` calls), and every
    registered adapter family (orb, sr_breakout, ema_cross, smc,
    week52_chaser, week52_target, week42) only READS the OHLCV/IST fields --
    week42's frame reconstruction is copied by ``_add_indicators`` before any
    mutation. Slices are built per train/test window, so copying 9 numpy
    arrays here was pure memory churn. ``CandleData.__post_init__``
    re-wraps with ``np.asarray(dtype=...)``, a no-op for these already
    correct dtypes, so the views survive. A future adapter that mutates its
    input must copy the fields it writes first.
    """
    kwargs: Dict[str, Any] = {}
    for name in _ARRAY_FIELDS:
        kwargs[name] = np.asarray(getattr(candles, name))[start:end]
    kwargs["index"] = candles.index[start:end]
    return type(candles)(**kwargs)


def _session_starts(candles) -> Tuple[List[int], int]:
    """Bar positions of each IST session's first bar + session count."""
    ist_date = np.asarray(candles.ist_date)
    if len(ist_date) == 0:
        return [], 0
    starts = [0]
    starts.extend(int(i) for i in np.nonzero(ist_date[1:] != ist_date[:-1])[0] + 1)
    return starts, len(starts)


# --------------------------------------------------------------------------
# Adapter resolution (mirrors per-strategy dispatch registration)
# --------------------------------------------------------------------------

def _resolve_adapter(canonical_strategy_id: str):
    """Return the candle adapter for a canonical STRATEGIES id, or None.

    Mirrors dispatch: importing the strategy module registers orb /
    sr_breakout / week52_target at import; ema_cross / smc / week52_chaser
    register only inside their run_single, so fall back to importing the
    adapter class directly (exactly as those run_single blocks do);
    week42 registers all 12 Parametrized adapters on import of
    backtest.adapters.week42.
    """
    import importlib

    canonical = _canonical_strategy_id(canonical_strategy_id)
    adapter_id = _adapter_id_for(canonical)

    def _registered():
        try:
            from backtest.adapters import get_adapter

            return get_adapter(adapter_id)
        except Exception:
            return None

    module_name = _STRATEGY_MODULES.get(canonical)
    if module_name is None and canonical in WEEK42_STRATEGY_IDS:
        module_name = "backtest.strategies.new_patterns_week42"
    if module_name is not None:
        try:
            importlib.import_module(module_name)
        except Exception:
            pass
    adapter = _registered()
    if adapter is not None:
        return adapter

    if canonical in WEEK42_STRATEGY_IDS or adapter_id in WEEK42_STRATEGY_IDS:
        try:
            importlib.import_module("backtest.adapters.week42")
        except Exception:
            pass
        return _registered()

    spec = _ADAPTER_IMPORTS.get(adapter_id)
    if spec is None:
        return None
    try:
        mod = importlib.import_module(spec[0])
        cls = getattr(mod, spec[1])
        from backtest.adapters import register_adapter

        register_adapter(adapter_id, cls())
    except Exception:
        return None
    return _registered()


# --------------------------------------------------------------------------
# Data path: fetch ONCE per symbol -> CandleData once
# --------------------------------------------------------------------------

def _fetch_frame(symbol, *, strategy_id, timeframe, days, start=None, end=None,
                 access_token=None):
    """Fetch one symbol's OHLCV frame through the strategies' client seam.

    Mirrors the per-strategy run_single fetch blocks:
    * intraday (orb/sr_breakout/ema_cross/smc): historical minutes at
      ``timeframe`` over [today-(days+30), today] (or [start, end]), plus
      the intraday merge for today when available;
    * 52w daily (52w_chaser/52w_target): historical days via
      get_52w_backtest_dates(days) (days+400 lookback), or [start, end];
    * week42 daily: chart_patterns candles fetch_for_timeframe("1D")
      (the week42 dispatch path; no Upstox client involved). ``days``,
      ``start`` and ``end`` are NOT passed to ``fetch_daily`` (it takes only
      a symbol): the returned frame is the full cached 1D history, exactly
      as ``_DailyBreakoutBase.run`` fetches it. An explicit start/end pair
      still pins the universe downstream in ``_frame_to_candles``.
    Clients come from backtest.utils get_upstox_client_from_db /
    get_upstox_client_with_token imported at call time -- the same
    monkeypatchable seam the strategies use. Returns a DataFrame; the
    handler normalizes/slices it exactly once. Raises on failure (the
    handler records it per-symbol in skipped_symbols).
    """
    canonical = _canonical_strategy_id(strategy_id)

    if canonical in WEEK42_STRATEGY_IDS:
        # Option B (parity with week42 run()): days/start/end/timeframe/
        # access_token are deliberately not forwarded -- fetch_daily(symbol)
        # is the whole fetch contract, and run() ignores days entirely
        # (echoed in its config only). Do NOT truncate to last `days` here:
        # that would change indicator warmup vs run() (252d variants cannot
        # fire at all on a <=365-calendar-day universe). The lookback_min
        # gate lives in the handler, mirroring run()'s caller-side skip.
        from backtest.strategies.new_patterns_week42 import fetch_daily

        df = fetch_daily(symbol)
        if df is None or getattr(df, "empty", True):
            raise ValueError("No data")
        return df

    if canonical in _DAILY_PATTERN_IDS:
        # Daily chart-pattern strategy reads the same cached 1D frame as the
        # Patterns page.  Explicit start/end pinning happens downstream in
        # _frame_to_candles; day-mode windows plan over the available history.
        from chart_patterns import candles as chart_candles

        df = chart_candles.fetch_for_timeframe(symbol, "1D")
        if df is None or getattr(df, "empty", True):
            raise ValueError("No data")
        return df

    from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token

    if access_token:
        api, error = get_upstox_client_with_token(access_token, quiet=True)
    else:
        api, error = get_upstox_client_from_db(quiet=True)
    if error or not api:
        raise RuntimeError(error or "Failed to get Upstox client")

    today = datetime.now(_ist_tz())
    to_date = end or today.strftime("%Y-%m-%d")

    if canonical in _DAILY_52W_IDS:
        if start and end:
            from_date = start
        else:
            from backtest.utils import get_52w_backtest_dates

            _to, from_date, _fetch_days = get_52w_backtest_dates(int(days))
            to_date = _to
        df = api.fetch_historical_data_v3(
            symbol=symbol, unit="days", interval=1, to_date=to_date, from_date=from_date
        )
        if df is None or getattr(df, "empty", True):
            raise ValueError("No data")
        return df

    # Intraday family.
    tf = int(timeframe or 5)
    if start and end:
        from_date = start
    else:
        from datetime import timedelta

        from_date = (today - timedelta(days=int(days) + 30)).strftime("%Y-%m-%d")
    df = api.fetch_historical_data_v3(
        symbol=symbol, unit="minutes", interval=tf, to_date=to_date, from_date=from_date
    )
    if df is None or getattr(df, "empty", True):
        raise ValueError("No data")
    try:
        df_intraday = api.fetch_intraday_data_v3(symbol=symbol, interval=str(tf))
        if df_intraday is not None and not getattr(df_intraday, "empty", True):
            import pandas as pd

            df = pd.concat([df, df_intraday]).drop_duplicates(keep="last").sort_index()
    except Exception:
        pass
    return df


def _frame_to_candles(frame, symbol: str, start: Optional[date], end: Optional[date]):
    """Normalize a fetched frame and build CandleData exactly once.

    Accepts a DataFrame (production) or a ready CandleData (test stubs).
    Frame handling mirrors the strategies: keep open/high/low/close/volume,
    naive index tagged UTC, aware converted to UTC, sorted, deduped. When
    explicit start/end were given, bars are sliced to IST dates in
    [start, end] inclusive -- this is what pins the walk-forward universe.
    """
    if frame is not None and hasattr(frame, "ts_ns") and hasattr(frame, "ist_date"):
        return frame  # already CandleData (validator stub)

    import pandas as pd

    if frame is None or getattr(frame, "empty", True):
        raise ValueError("No data")
    df = frame.copy()
    df.columns = [str(c).lower() for c in df.columns]
    missing = [c for c in ("open", "high", "low", "close") if c not in df.columns]
    if missing:
        raise ValueError(f"frame for {symbol} missing columns: {missing}")
    if "volume" not in df.columns:
        df["volume"] = 0.0
    # Single working frame: prune non-OHLCV columns in place instead of
    # re-selecting them into a second full-frame copy.
    _keep = ("open", "high", "low", "close", "volume")
    _drop = [c for c in dict.fromkeys(df.columns) if c not in _keep]
    if _drop:
        df.drop(columns=_drop, inplace=True)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.DatetimeIndex(pd.to_datetime(df.index))
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    else:
        df.index = df.index.tz_convert("UTC")
    if df.index.has_duplicates:
        df = df[~df.index.duplicated(keep="last")]
    df.sort_index(inplace=True)

    if start is not None and end is not None:
        ist_dates = df.index.tz_convert("Asia/Kolkata").date
        mask = np.array([(start <= d <= end) for d in ist_dates], dtype=bool)
        df = df[mask]
        if df.empty:
            raise ValueError(f"No data in requested range for {symbol}")

    from backtest.candle_engine import CandleData

    return CandleData.from_frame(df)


# --------------------------------------------------------------------------
# Body parsing / validation (ValueError, house-style messages)
# --------------------------------------------------------------------------

def _as_int(value: Any, name: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f"{name} must be an integer, got {value!r}")
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(
                f"Invalid parameters: {name} must be a finite integer, got {value!r}")
        if value.is_integer():
            return int(value)
    raise ValueError(f"{name} must be an integer, got {value!r}")


def _opt_int(body: Dict, name: str) -> Optional[int]:
    v = body.get(name)
    if v is None:
        return None
    return _as_int(v, name)


def _parse_date(value: Any, name: str) -> date:
    if not isinstance(value, str):
        raise ValueError(f"{name} must be a YYYY-MM-DD string, got {value!r}")
    try:
        return datetime.strptime(value.strip(), "%Y-%m-%d").date()
    except ValueError:
        raise ValueError(f"{name} must be a YYYY-MM-DD string, got {value!r}") from None


def _parse_body(body: Dict) -> Dict[str, Any]:
    if not isinstance(body, dict):
        raise ValueError("request body must be a JSON object")

    raw_strategy = body.get("strategy_id") or body.get("strategy") or "orb"
    if not isinstance(raw_strategy, str) or not raw_strategy.strip():
        raise ValueError(f"strategy_id must be a non-empty string, got {raw_strategy!r}")
    raw_strategy = raw_strategy.strip()
    canonical = _canonical_strategy_id(raw_strategy)

    symbols = body.get("symbols")
    if not isinstance(symbols, list) or not symbols:
        raise ValueError("No symbols provided")
    clean_symbols: List[str] = []
    for s in symbols:
        if not isinstance(s, str) or not s.strip():
            raise ValueError(f"symbols must be non-empty strings, got {s!r}")
        s = s.strip()
        if s not in clean_symbols:
            clean_symbols.append(s)
    if len(clean_symbols) > MAX_SYMBOLS:
        raise ValueError(f"symbols exceeds cap of {MAX_SYMBOLS} (got {len(clean_symbols)})")

    params = body.get("params", {})
    if params is None:
        params = {}
    if not isinstance(params, dict):
        raise ValueError("params must be an object of parameter overrides")
    base_params = {str(k): v for k, v in dict(params).items()}
    _param_errors = _nonfinite_number_errors(base_params, "params")
    if _param_errors:
        raise ValueError("Invalid parameters: " + "; ".join(_param_errors))

    include_costs = body.get("include_costs", True)
    if not isinstance(include_costs, bool):
        raise ValueError(f"include_costs must be a boolean, got {include_costs!r}")

    for flag in ("save_to_history", "log_to_journal"):
        if body.get(flag):
            raise ValueError(
                f"{flag}=true is not supported for walk-forward v1 "
                "(re-selected hypothetical trades are not saved/journaled)"
            )

    score = body.get("score", body.get("score_preset", "net_pnl"))
    if score != "net_pnl":
        raise ValueError(f"Unknown score preset: {score!r} (supported: 'net_pnl')")

    # days OR explicit start/end (mirrors /run: days default 90, 1..365).
    start_raw, end_raw = body.get("start"), body.get("end")
    if (start_raw is None) != (end_raw is None):
        raise ValueError("start and end must be provided together (or neither)")
    start_d = _parse_date(start_raw, "start") if start_raw is not None else None
    end_d = _parse_date(end_raw, "end") if end_raw is not None else None
    if start_d is not None and end_d is not None and start_d > end_d:
        raise ValueError(f"start ({start_d}) must be on or before end ({end_d})")
    # Per-family span cap: `daily` (canonical family, as computed for the
    # timeframe handling below) decides which cap applies.
    daily = _is_daily_strategy(canonical)
    _max_span_days = MAX_SPAN_DAYS_DAILY if daily else MAX_SPAN_DAYS
    if start_d is not None and end_d is not None and (end_d - start_d).days > _max_span_days:
        raise ValueError(
            f"start/end span {(end_d - start_d).days} days exceeds maximum span of {_max_span_days} days"
        )

    if body.get("days") is None:
        days = 90
    else:
        days = _as_int(body["days"], "days")
        if days < 1 or days > 365:
            raise ValueError("days must be between 1 and 365")

    # param_grid: list[dict] overrides over base params (prototype choice).
    grid_raw = body.get("param_grid")
    if grid_raw is None:
        grid_raw = [{}]
    if isinstance(grid_raw, dict):
        raise ValueError(
            "param_grid must be a list of parameter objects "
            "([{...}, {...}]), not an object of lists; expand value lists "
            "into override dicts client-side"
        )
    if not isinstance(grid_raw, list):
        raise ValueError("param_grid must be a non-empty list of parameter objects")
    if not grid_raw:
        raise ValueError("param_grid must be a non-empty list of parameter objects")
    if len(grid_raw) > MAX_PARAM_GRID:
        raise ValueError(f"param_grid exceeds cap of {MAX_PARAM_GRID} entries (got {len(grid_raw)})")

    base_params["include_costs"] = include_costs
    merged_grid: List[Dict[str, Any]] = []
    for i, entry in enumerate(grid_raw):
        if not isinstance(entry, dict):
            raise ValueError(f"param_grid[{i}] must be a parameter object, got {entry!r}")
        entry_params = {str(k): v for k, v in entry.items()}
        _grid_errors = _nonfinite_number_errors(entry_params, f"param_grid[{i}]")
        if _grid_errors:
            raise ValueError("Invalid parameters: " + "; ".join(_grid_errors))
        merged = {**base_params, **entry_params}
        merged["include_costs"] = include_costs
        merged_grid.append(merged)

    # timeframe is fetch-side and fixed for the whole request.
    # (`daily` was computed above, before the span check.)
    timeframes = {str(e.get("timeframe")) for e in merged_grid if e.get("timeframe") is not None}
    if len(timeframes) > 1:
        raise ValueError(
            "param_grid entries must not vary 'timeframe' "
            f"(fetch timeframe is fixed per request, got {sorted(timeframes)})"
        )
    tf_raw = merged_grid[0].get("timeframe") if merged_grid else None
    if isinstance(tf_raw, bool):
        raise ValueError(f"timeframe must be candle minutes (e.g. 5, 15), got {tf_raw!r}")
    if daily:
        timeframe_minutes = None
        timeframe_echo: Any = tf_raw if tf_raw is not None else "1D"
    else:
        if tf_raw is None:
            timeframe_minutes = 5
        else:
            try:
                timeframe_minutes = int(tf_raw)
            except (TypeError, ValueError, OverflowError):
                raise ValueError(
                    f"timeframe must be candle minutes (e.g. 5, 15), got {tf_raw!r}"
                ) from None
            if timeframe_minutes <= 0:
                raise ValueError(f"timeframe must be > 0 minutes, got {tf_raw!r}")
            if timeframe_minutes > MAX_TIMEFRAME_MINUTES:
                raise ValueError(
                    f"timeframe must be at most {MAX_TIMEFRAME_MINUTES} minutes, got {tf_raw!r}"
                )
        timeframe_echo = timeframe_minutes

    # Window spec: exactly one complete set (bars XOR days).
    bar_fields = ("train_bars", "test_bars", "step_bars")
    day_fields = ("train_days", "test_days", "step_days")
    bar_present = [f for f in bar_fields if body.get(f) is not None]
    day_present = [f for f in day_fields if body.get(f) is not None]
    if bar_present and day_present:
        raise ValueError(
            "provide either bar-based windows (train_bars/test_bars/step_bars) "
            "or day-based windows (train_days/test_days/step_days), not both"
        )
    if bar_present and len(bar_present) < len(bar_fields):
        missing = [f for f in bar_fields if f not in bar_present]
        raise ValueError(f"bar-based windows require all of {list(bar_fields)}; missing {missing}")
    if day_present and len(day_present) < len(day_fields):
        missing = [f for f in day_fields if f not in day_present]
        raise ValueError(f"day-based windows require all of {list(day_fields)}; missing {missing}")
    if not bar_present and not day_present:
        raise ValueError(
            "window spec required: provide train_bars/test_bars/step_bars "
            "or train_days/test_days/step_days"
        )
    window_mode = "bars" if bar_present else "days"
    fields = bar_fields if window_mode == "bars" else day_fields
    windows_spec = {}
    for f in fields:
        v = _as_int(body[f], f)
        if v <= 0:
            raise ValueError(f"{f} must be > 0, got {v}")
        windows_spec[f] = v

    warmup_bars = _opt_int(body, "warmup_bars")
    warmup_days = _opt_int(body, "warmup_days")
    if warmup_bars is not None and warmup_bars < 0:
        raise ValueError(f"warmup_bars must be >= 0, got {warmup_bars}")
    if warmup_days is not None:
        if warmup_days < 0:
            raise ValueError(f"warmup_days must be >= 0, got {warmup_days}")
        if window_mode != "days":
            raise ValueError("warmup_days is only valid with day-based windows; use warmup_bars")
    if warmup_bars is None:
        warmup_bars = _default_warmup_bars(daily=daily, timeframe_minutes=timeframe_minutes)

    access_token = body.get("access_token")
    if access_token is not None and not isinstance(access_token, str):
        raise ValueError("access_token must be a string")

    user_id_raw = body.get("user_id", 1)
    if isinstance(user_id_raw, bool) or not isinstance(user_id_raw, int):
        raise ValueError(f"user_id must be an integer, got {user_id_raw!r}")

    return {
        "raw_strategy": raw_strategy,
        "canonical_strategy": canonical,
        "symbols": clean_symbols,
        "base_params": base_params,
        "merged_grid": merged_grid,
        "days": days,
        "start": start_d,
        "end": end_d,
        "include_costs": include_costs,
        "score": score,
        "window_mode": window_mode,
        "windows_spec": windows_spec,
        "warmup_bars": warmup_bars,
        "warmup_days": warmup_days,
        "timeframe_minutes": timeframe_minutes,
        "timeframe_echo": timeframe_echo,
        "daily": daily,
        "variation_id": body.get("variation_id"),
        "user_id": user_id_raw,
        "access_token": access_token,
    }


# Params the WFO wrapper injects or resolves outside a strategy's declared
# schema. ``timeframe`` is fetch-side: _parse_body caps it at
# MAX_TIMEFRAME_MINUTES, while a strategy's own max can legitimately be lower.
_WFO_INTERNAL_PARAM_KEYS = frozenset({"include_costs", "timeframe"})
# Legacy aliases the strategy wrappers still resolve to canonical keys.
_WFO_LEGACY_PARAM_ALIASES = frozenset({
    "tp_pct", "sl_pct", "cooldown_minutes", "pattern_rules", "min_confidence",
})


def _is_registered_adapter(canonical_strategy_id: str, adapter) -> bool:
    """True when ``adapter`` is the registry-owned adapter for the strategy.

    Unknown-key rejection only applies to the strategy's own adapter:
    ad-hoc/custom adapter objects (tests, third-party extensions passed
    directly) may legitimately consume params outside the strategy schema.
    """
    try:
        from backtest.adapters import get_adapter

        return get_adapter(_adapter_id_for(canonical_strategy_id)) is adapter
    except Exception:
        return False


def _schema_param_errors(strategy, params: Dict[str, Any], *,
                         strict_unknown: bool) -> List[str]:
    """Errors for params outside the strategy's declared get_params() schema.

    Enforces the metadata the UI schema declares (numeric min/max, select
    options, boolean-ish types) and, for the registry-owned adapter, rejects
    unknown keys so a typo cannot silently run folds with defaults. Strategies
    with no declared schema (week42) keep the validate_params-only contract.
    """
    declared = {p.key: p for p in strategy.get_params()}
    errors: List[str] = []
    if strict_unknown and declared:
        allowed = set(declared) | _WFO_INTERNAL_PARAM_KEYS | _WFO_LEGACY_PARAM_ALIASES
        errors.extend(
            f"unknown parameter {key!r}={value!r}"
            for key, value in params.items() if key not in allowed
        )
    for key, meta in declared.items():
        if key not in params or key in _WFO_INTERNAL_PARAM_KEYS:
            continue
        value = params[key]
        if value is None:
            continue
        if meta.type == 'number':
            if isinstance(value, bool):
                errors.append(f"{key} must be a number, got {value!r}")
                continue
            try:
                number = float(value)
            except (TypeError, ValueError, OverflowError):
                errors.append(f"{key} must be a number, got {value!r}")
                continue
            if not math.isfinite(number):
                errors.append(f"{key} must be a finite number, got {value!r}")
                continue
            if meta.min is not None and number < meta.min:
                errors.append(f"{key}={value!r} is below minimum {meta.min}")
            if meta.max is not None and number > meta.max:
                errors.append(f"{key}={value!r} is above maximum {meta.max}")
        elif meta.type == 'select':
            options = {str(option) for option in (meta.options or [])}
            if not options:
                continue
            if isinstance(value, (list, tuple)):
                values = list(value)
            elif isinstance(value, str):
                values = [part.strip() for part in value.split(',')]
            else:
                values = [value]
            if not all(str(v) in options for v in values):
                errors.append(
                    f"{key}={value!r} is not one of {sorted(options)}")
        elif meta.type == 'boolean':
            if isinstance(value, bool):
                continue
            if isinstance(value, int) and value in (0, 1):
                continue
            if isinstance(value, str) and value.strip().lower() in {
                    'true', 'false', '0', '1'}:
                continue
            errors.append(f"{key} must be a boolean, got {value!r}")
    return errors


# --------------------------------------------------------------------------
# Window planning
# --------------------------------------------------------------------------

def _plan_windows(candles, symbol: str, spec: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Half-open [train_start, train_end) / [test_start, test_end) windows.

    Bar mode mirrors the prototype exactly (window k starts at k*step_bars).
    Day mode steps in IST sessions: train/test/sessions are aligned to the
    first bar of an IST session in this symbol's own frame, so intraday
    windows never start mid-session regardless of bars-per-day drift.
    Raises ValueError when the frame cannot fit even one whole window.
    """
    n = len(candles)
    ws = spec["windows_spec"]
    windows: List[Dict[str, Any]] = []

    if spec["window_mode"] == "bars":
        train_bars, test_bars, step_bars = ws["train_bars"], ws["test_bars"], ws["step_bars"]
        if n < train_bars + test_bars:
            raise ValueError(
                f"need at least train_bars+test_bars={train_bars + test_bars} bars, got {n} for {symbol}"
            )
        warmup = spec["warmup_bars"]
        train_start = 0
        while train_start + train_bars + test_bars <= n:
            train_end = train_start + train_bars
            test_end = train_end + test_bars
            windows.append({
                "train_start": train_start, "train_end": train_end,
                "test_start": train_end, "test_end": test_end,
                "warmup_train_start": max(0, train_start - warmup),
                "warmup_test_start": max(0, train_end - warmup),
            })
            train_start += step_bars
        return windows

    # Day mode.
    starts, n_sessions = _session_starts(candles)
    train_days, test_days, step_days = ws["train_days"], ws["test_days"], ws["step_days"]
    if n_sessions < train_days + test_days:
        raise ValueError(
            f"need at least train_days+test_days={train_days + test_days} IST sessions, "
            f"got {n_sessions} for {symbol}"
        )
    warmup_bars = spec["warmup_bars"]
    warmup_days = spec["warmup_days"]
    sess = 0
    while sess + train_days + test_days <= n_sessions:
        train_start = starts[sess]
        train_end = starts[sess + train_days]
        test_sess_end = sess + train_days + test_days
        test_end = starts[test_sess_end] if test_sess_end < n_sessions else n
        if warmup_days is not None:
            warm_train = starts[max(0, sess - warmup_days)]
            warm_test = starts[max(0, sess + train_days - warmup_days)]
        else:
            warm_train = max(0, train_start - warmup_bars)
            warm_test = max(0, train_end - warmup_bars)
        windows.append({
            "train_start": train_start, "train_end": train_end,
            "test_start": train_end, "test_end": test_end,
            "warmup_train_start": warm_train,
            "warmup_test_start": warm_test,
            "train_session": sess,
            "test_session": sess + train_days,
        })
        sess += step_days
    return windows


def _planned_window_count(candles, spec: Dict[str, Any]) -> int:
    """Window count _plan_windows would build, computed arithmetically.

    Returns 0 when the frame cannot fit one window (_plan_windows then
    raises its per-symbol ValueError as before). Lets the handler enforce
    MAX_PLANNED_WINDOWS before any window dicts are materialised.
    """
    ws = spec["windows_spec"]
    if spec["window_mode"] == "bars":
        n = len(candles)
        need = ws["train_bars"] + ws["test_bars"]
        if n < need:
            return 0
        return (n - need) // ws["step_bars"] + 1
    _starts, n_sessions = _session_starts(candles)
    need = ws["train_days"] + ws["test_days"]
    if n_sessions < need:
        return 0
    return (n_sessions - need) // ws["step_days"] + 1


# --------------------------------------------------------------------------
# Per-symbol walk-forward execution
# --------------------------------------------------------------------------

def _validated_adapter_trades(raw, validator_context: str):
    """Validate one direct ``run_on_candles`` result (validator bypass gap).

    WFO calls adapters directly, bypassing the dispatch-site
    ``validate_trades`` the validator commit adds to each ``run_single``.
    ``None`` is mapped explicitly to ``[]`` (WFO empty-window semantics:
    0 trades / train score 0 for that call, symbol NOT skipped -- NOT the
    dispatch ``"No bars"`` error dict, which has no shape here, and NOT
    ``raw or []``, which also masked malformed falsy/non-list returns).
    Any other return goes through ``validate_trades`` unchanged
    (strict-raise); a raise propagates to the handler's per-symbol
    ``try`` around ``_walk_forward_symbol`` -> ``skipped_symbols`` entry
    for that symbol only, mirroring existing adapter-failure handling.
    Requires the validator commit landed first (runbook order).
    """
    if raw is None:
        return []
    from backtest.adapters import validate_trades

    return validate_trades(raw, context=validator_context)


def _walk_forward_symbol(adapter, candles, symbol: str, windows, echo_grid,
                         adapter_grid, score_fn, on_window=None,
                         trade_time_convention: str = "ist",
                         validator_context: str = "") -> Dict[str, Any]:
    oos_trades: List[Dict[str, Any]] = []
    summaries: List[Dict[str, Any]] = []
    total_oos = 0.0
    total_gross = 0.0
    try:
        time_index = _build_trade_time_index(candles)
    except Exception:
        time_index = None

    for w_idx, w in enumerate(windows):
        # Train: every grid entry sees ONLY [warmup_train_start, train_end].
        train_slice = _slice_candles(candles, w["warmup_train_start"], w["train_end"])
        best_i = 0
        best_score = -math.inf
        for gi, aparams in enumerate(adapter_grid):
            raw = adapter.run_on_candles(train_slice, dict(aparams), symbol)
            raw = _validated_adapter_trades(raw, validator_context)
            attributed, _dropped = _filter_trades_in_window(
                raw, candles, w["train_start"], w["train_end"],
                _time_index=time_index, _preferred_convention=trade_time_convention)
            s = float(score_fn(attributed))
            key = s if math.isfinite(s) else -math.inf
            if gi == 0 or key > best_score:
                best_i, best_score = gi, s

        # Test: chosen params fixed BEFORE this run; sees ONLY
        # [warmup_test_start, test_end]. Test trades cannot affect the pick.
        test_slice = _slice_candles(candles, w["warmup_test_start"], w["test_end"])
        raw_test = adapter.run_on_candles(test_slice, dict(adapter_grid[best_i]), symbol)
        raw_test = _validated_adapter_trades(raw_test, validator_context)
        test_attributed, test_dropped = _filter_trades_in_window(
            raw_test, candles, w["test_start"], w["test_end"],
            _time_index=time_index, _preferred_convention=trade_time_convention)
        test_pnl = _default_score(test_attributed)

        summary = {
            "window_idx": w_idx,
            "train_start": int(w["train_start"]),
            "train_end": int(w["train_end"]),
            "test_start": int(w["test_start"]),
            "test_end": int(w["test_end"]),
            "train_start_time": _bar_ist_datetime(candles, w["train_start"]).isoformat(),
            "test_start_time": _bar_ist_datetime(candles, w["test_start"]).isoformat(),
            "chosen_params": _plain(dict(echo_grid[best_i])),
            "train_score": float(best_score),
            "test_trade_count": len(test_attributed),
            "test_net_pnl": float(test_pnl),
            "test_dropped_count": int(test_dropped),
        }
        if "train_session" in w:
            summary["train_session"] = int(w["train_session"])
            summary["test_session"] = int(w["test_session"])
        summaries.append(summary)

        for t in test_attributed:
            annotated = dict(t)
            annotated["symbol"] = symbol
            annotated["wfo_window_idx"] = w_idx
            oos_trades.append(annotated)
            try:
                total_gross += float(t.get("gross_pnl"))
            except (TypeError, ValueError):
                pass
        total_oos += float(test_pnl)
        if on_window is not None:
            on_window(w_idx)

    _starts, n_sessions = _session_starts(candles)
    return {
        "windows": summaries,
        "oos_trades": oos_trades,
        "oos_trade_count": len(oos_trades),
        "total_oos_net_pnl": float(total_oos),
        "oos_gross_pnl": float(total_gross),
        "window_count": len(summaries),
        "bars": int(len(candles)),
        "sessions": int(n_sessions),
    }


# --------------------------------------------------------------------------
# Handler
# --------------------------------------------------------------------------

def handle_run_walkforward(body: Dict, progress_state: Optional[dict] = None) -> Dict:
    """Handle POST /api/backtest/walkforward (draft; not yet routed).

    Mirrors handle_run_backtest conventions: reads strategy/symbols/params/
    days/include_costs/user_id/variation_id, stamps include_costs into
    params as the authoritative top-level flag, validates every merged
    grid entry against the strategy's declared get_params() schema and
    its validate_params, and reports progress
    through progress_state {current, total, message, updated} (units here
    are planned windows across all symbols; /run counts symbols).
    Validation failures raise ValueError; per-symbol runtime failures land
    in skipped_symbols unless every symbol fails (then ValueError).
    Returns the JSON-sanitized payload documented in DESIGN_APPLIED.md.
    """
    spec = _parse_body(body)
    canonical = spec["canonical_strategy"]

    from backtest.strategies import get_strategy

    strategy_class = get_strategy(canonical)
    if not strategy_class:
        raise ValueError(f"Unknown strategy: {spec['raw_strategy']}")
    strategy = strategy_class()

    adapter = _resolve_adapter(canonical)
    if adapter is None or not callable(getattr(adapter, "run_on_candles", None)):
        raise ValueError(
            f"No candle adapter registered for strategy: {canonical} "
            f"(adapter id: {_adapter_id_for(canonical)})"
        )
    strict_schema = _is_registered_adapter(canonical, adapter)

    # Validate every candidate before fetching or planning a single fold:
    # the schema metadata catches out-of-range/unknown params that a
    # strategy's validate_params may forget, and validate_params keeps its
    # cross-field checks (e.g. fast < slow).
    for i, merged in enumerate(spec["merged_grid"]):
        errors = _schema_param_errors(
            strategy, merged, strict_unknown=strict_schema)
        try:
            errors.extend(strategy.validate_params(dict(merged)) or [])
        except (TypeError, ValueError, OverflowError) as e:
            errors.append(str(e))
        if errors:
            raise ValueError(
                f"Invalid parameters for param_grid[{i}] "
                f"(strategy {canonical!r}): {'; '.join(str(e) for e in errors)}"
            )

    def progress_callback(current, total, message):
        if progress_state is not None:
            progress_state["current"] = current
            progress_state["total"] = total
            progress_state["message"] = message
            progress_state["updated"] = _now_iso()

    adapter_grid = [
        _resolve_adapter_params(canonical, e) for e in spec["merged_grid"]
    ]
    score_fn: Callable[[List[Dict[str, Any]]], float] = _default_score

    # Fetch + build CandleData ONCE per symbol; plan windows up front so
    # progress totals and the adapter-call cap are exact before any run.
    planned = []  # (symbol, candles, windows)
    skipped: List[Dict[str, Any]] = []
    cumulative_windows = 0
    for s_idx, symbol in enumerate(spec["symbols"]):
        progress_callback(s_idx, len(spec["symbols"]), f"Starting {symbol}...")
        try:
            frame = _fetch_frame(
                symbol,
                strategy_id=canonical,
                timeframe=spec["timeframe_minutes"] if not spec["daily"] else spec["timeframe_echo"],
                days=spec["days"],
                start=spec["start"].isoformat() if spec["start"] else None,
                end=spec["end"].isoformat() if spec["end"] else None,
                access_token=spec["access_token"],
            )
            if canonical in WEEK42_STRATEGY_IDS:
                # Mirror run() caller-side gate (new_patterns_week42 run):
                # short-history symbols are skipped, never zero-scored.
                # Gated on the FETCHED frame length, exactly as run() gates
                # len(fetch_daily(...)) before dispatch -- i.e. before the
                # WFO start/end pinning in _frame_to_candles (pinning is
                # universe selection, like window planning, not history
                # availability). Per-slice warmup shortfall stays WFO
                # window semantics.
                _lookback_min = int(getattr(strategy, "lookback_min", 60) or 60)
                if frame is None or len(frame) < _lookback_min:
                    raise ValueError("no data / short history")
            candles = _frame_to_candles(frame, symbol, spec["start"], spec["end"])
        except Exception as e:  # per-symbol failure -> skipped (house pattern)
            skipped.append({"symbol": symbol, "error": str(e)})
            continue
        # Count before building any dicts for this symbol: exceeding the
        # cumulative planned-window cap is a whole-request ValueError (the
        # same outcome as the estimated-calls cap below, raised earlier so
        # unbounded window dicts are never retained).
        this_count = _planned_window_count(candles, spec)
        if cumulative_windows + this_count > MAX_PLANNED_WINDOWS:
            raise ValueError(
                f"planned windows {cumulative_windows + this_count} exceeds cap {MAX_PLANNED_WINDOWS} "
                f"(already planned {cumulative_windows} for {len(planned)} symbols, "
                f"next symbol {symbol} would add {this_count}); reduce symbols, windows, or step size"
            )
        try:
            windows = _plan_windows(candles, symbol, spec)
        except Exception as e:  # per-symbol failure -> skipped (house pattern)
            skipped.append({"symbol": symbol, "error": str(e)})
            continue
        cumulative_windows += len(windows)
        planned.append((symbol, candles, windows))

    total_windows = sum(len(w) for _s, _c, w in planned)
    estimated_calls = total_windows * (len(adapter_grid) + 1)
    if planned and estimated_calls > MAX_ADAPTER_CALLS:
        raise ValueError(
            f"estimated adapter calls {estimated_calls} exceeds cap {MAX_ADAPTER_CALLS} "
            f"(windows={total_windows}, param_grid={len(adapter_grid)}, "
            f"symbols={len(planned)}); reduce grid, windows, or symbols"
        )

    per_symbol: Dict[str, Any] = {}
    all_oos: List[Dict[str, Any]] = []
    done_windows = 0
    progress_callback(0, total_windows, "Starting walk-forward...")
    for symbol, candles, windows in planned:
        def _on_window(_wi, _sym=symbol, _n=len(windows)):
            nonlocal done_windows
            done_windows += 1
            progress_callback(done_windows, total_windows, f"{_sym} window {_wi + 1}/{_n}...")

        try:
            result = _walk_forward_symbol(
                adapter, candles, symbol, windows,
                spec["merged_grid"], adapter_grid, score_fn, on_window=_on_window,
                trade_time_convention=_trade_time_convention(canonical),
                validator_context=_validator_context(canonical),
            )
        except Exception as e:  # adapter failure: symbol-level skip, never -inf
            skipped.append({"symbol": symbol, "error": str(e)})
            continue
        per_symbol[symbol] = result
        all_oos.extend(result["oos_trades"])

    if not per_symbol:
        detail = "; ".join(f"{s['symbol']}: {s['error']}" for s in skipped) or "no symbols succeeded"
        raise ValueError(f"Walk-forward failed for all symbols: {detail}")

    config = {
        "strategy": canonical,
        "requested_strategy": spec["raw_strategy"],
        "symbols": list(spec["symbols"]),
        "days": spec["days"],
        **({"days_semantics": "ignored_week42_full_cached_history"}
           if canonical in WEEK42_STRATEGY_IDS else {}),
        "start": spec["start"].isoformat() if spec["start"] else None,
        "end": spec["end"].isoformat() if spec["end"] else None,
        "params": _plain(dict(spec["base_params"])),
        "param_grid": _plain([dict(e) for e in spec["merged_grid"]]),
        "window_mode": spec["window_mode"],
        **{k: int(v) for k, v in spec["windows_spec"].items()},
        "warmup_bars": int(spec["warmup_bars"]),
        "warmup_days": spec["warmup_days"],
        "include_costs": bool(spec["include_costs"]),
        "timeframe": spec["timeframe_echo"],
        "score": spec["score"],
    }
    totals = {
        "oos_net_pnl": float(sum(r["total_oos_net_pnl"] for r in per_symbol.values())),
        "oos_gross_pnl": float(sum(r["oos_gross_pnl"] for r in per_symbol.values())),
        "oos_trades": int(len(all_oos)),
        "windows": int(sum(r["window_count"] for r in per_symbol.values())),
        "symbols_tested": int(len(spec["symbols"])),
        "symbols_succeeded": int(len(per_symbol)),
        "symbols_skipped": int(len(skipped)),
    }
    cache_key = build_walkforward_cache_key(
        user_id=spec["user_id"],
        strategy_id=canonical,
        symbols=spec["symbols"],
        params=spec["base_params"],
        param_grid=spec["merged_grid"],
        days=spec["days"],
        start=config["start"],
        end=config["end"],
        train_bars=spec["windows_spec"].get("train_bars"),
        test_bars=spec["windows_spec"].get("test_bars"),
        step_bars=spec["windows_spec"].get("step_bars"),
        train_days=spec["windows_spec"].get("train_days"),
        test_days=spec["windows_spec"].get("test_days"),
        step_days=spec["windows_spec"].get("step_days"),
        warmup_bars=spec["warmup_bars"],
        warmup_days=spec["warmup_days"],
        include_costs=spec["include_costs"],
        score=spec["score"],
        variation_id=spec["variation_id"],
    )
    progress_callback(total_windows, total_windows, "Walk-forward complete")

    result = {
        "strategy": canonical,
        "requested_strategy": spec["raw_strategy"],
        "variation_id": spec["variation_id"],
        "config": config,
        "per_symbol": per_symbol,
        "oos_trades": all_oos,
        "totals": totals,
        "skipped_symbols": skipped,
        "cache_key": cache_key,
        "run_time": _now_iso(),
    }
    return _sanitize_for_json(result)
