"""
Backtest API — routes for running, viewing, and managing backtests.
"""

from typing import Optional, Dict, Any, List
from collections import OrderedDict
import asyncio
import logging
import threading
import time

from fastapi import APIRouter, Query, HTTPException, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.screener import _sanitize_for_json
from api.auth import get_current_user
from api.rate_limit import InFlightLimiter
from api.upstox_token import get_upstox_token
from common.async_utils import to_thread_guarded as _to_thread
from backtest import jobs as backtest_jobs

router = APIRouter(prefix="/api/backtest", tags=["backtest"])

from backtest.api import (
    BacktestRequestHandler, MAX_BACKTEST_DAYS, handle_get_strategies, handle_get_costs,
    handle_run_backtest, list_backtest_history, get_backtest_history_details,
    delete_backtest_history, build_backtest_inmem_cache, save_backtest_result,
    paginate_backtest_history, HISTORY_MAX_PAGE_SIZE,
    reconstruct_history_chart_data, get_latest_history_details_for_symbol,
)
from backtest.walkforward_api import (
    handle_run_walkforward, build_walkforward_cache_key, build_walkforward_inmem_cache,
    resolve_warmup_for_cache, _canonical_strategy_id,
)
from backtest.monte_carlo import simulate_monte_carlo

_backtest_handler = BacktestRequestHandler()
logger = logging.getLogger(__name__)

# Identical concurrent /run requests share one execution: the first owns the
# task, later ones await it. Without this, both threads fetch the same candles,
# spend the same Upstox budget and race the same cache key.
_inflight_runs: Dict[Any, "asyncio.Task"] = {}
_inflight_runs_lock = threading.Lock()


def _discard_inflight_run(key: Any, task: "asyncio.Task") -> None:
    with _inflight_runs_lock:
        if _inflight_runs.get(key) is task:
            _inflight_runs.pop(key, None)
    # Retrieve the exception so a run no request awaits any more does not log
    # "Task exception was never retrieved"; awaiting the task still re-raises.
    if not task.cancelled():
        task.exception()


async def _execute_tracked(run_fn, body: dict) -> dict:
    """Run one backtest on a worker thread, owning the progress lifecycle.

    Progress is cleared in ``finally``, so a worker exception or a cancelled
    request cannot leave the shared state stuck at ``running``.
    """
    _backtest_handler.reset_progress(len(body.get('symbols') or []))
    try:
        return await _to_thread(
            run_fn, body, _backtest_handler.progress_state)
    finally:
        _backtest_handler.set_progress_done()


async def _run_shared(dedupe_key: Any, factory):
    """Run ``factory()`` once per identical in-flight key; every caller awaits it.

    Shield: cancelling one requesting HTTP task must not cancel a run that
    another identical request is waiting on (its worker thread cannot be
    stopped).
    """
    with _inflight_runs_lock:
        task = _inflight_runs.get(dedupe_key)
        if task is None or task.done():
            task = asyncio.ensure_future(factory())
            _inflight_runs[dedupe_key] = task
            task.add_done_callback(
                lambda done: _discard_inflight_run(dedupe_key, done))
    return await asyncio.shield(task)


async def _execute_deduped(dedupe_key: Any, body: dict, run_fn) -> dict:
    """``_run_shared`` with the BacktestRequestHandler progress lifecycle."""
    return await _run_shared(
        dedupe_key, lambda: _execute_tracked(run_fn, body))


def _execution_failed(code: str) -> HTTPException:
    """Structured 500 for an unexpected worker failure (never str(exc) on the wire)."""
    return HTTPException(status_code=500, detail={
        'code': code,
        'detail': (
            'The backtest run failed unexpectedly. Retry once; '
            'if it persists, contact support.'
        ),
    })

#: One account may have this many backtest-family runs in flight at once. Each
#: run is a multi-minute CPU + upstream-fetch burst; before this cap a single
#: client could post an arbitrary burst and every request was accepted onto the
#: default executor (20/20 concurrent runs measured). Two keeps a side-by-side
#: comparison possible while bounding one account's footprint.
BACKTEST_MAX_IN_FLIGHT = 2
_backtest_in_flight = InFlightLimiter(BACKTEST_MAX_IN_FLIGHT)
BACKTEST_BUSY_DETAIL = (
    "Too many backtests are already running for this account. "
    "Wait for one to finish and retry."
)


def _backtest_run_slot(user=Depends(get_current_user)) -> None:
    """Admission for one expensive backtest-family run.

    Reuses the route's resolved user (FastAPI caches ``get_current_user``), so
    the slot is keyed per account. A yield dependency runs its teardown after
    the response is sent, so the slot covers the whole route - handler, cache
    write and chart build - not just the handler call. These routes have no
    queue, so a refusal is immediate and structured rather than a wait.
    """
    key = str(user.id)
    if not _backtest_in_flight.try_acquire(key):
        raise HTTPException(
            status_code=429,
            detail={
                "code": "too_many_runs",
                "detail": BACKTEST_BUSY_DETAIL,
                "max_in_flight": BACKTEST_MAX_IN_FLIGHT,
            },
            headers={"Retry-After": "10"},
        )
    try:
        yield
    finally:
        _backtest_in_flight.release(key)


_BOOL_PARAM_TOKENS = {'true': True, 'false': False, '1': True, '0': False}


def _coerce_boolean_params(strategy_id: str, params: dict) -> dict:
    """Normalise declared boolean params before cache key and engine dispatch.

    Strategies/adapters use ``bool(params.get(...))``, which treats ``"false"``
    as True; walk-forward validation accepts those string tokens as booleans.
    """
    if not isinstance(params, dict) or not params:
        return params
    from backtest.strategies import get_strategy

    strategy_cls = get_strategy(strategy_id)
    if strategy_cls is None:
        return params
    boolean_keys = {p.key for p in strategy_cls.get_params() if p.type == 'boolean'}
    if not boolean_keys:
        return params
    out = dict(params)
    for key in boolean_keys.intersection(out):
        value = out[key]
        if isinstance(value, bool):
            continue
        if isinstance(value, int) and value in (0, 1):
            out[key] = bool(value)
        elif isinstance(value, str) and value.strip().lower() in _BOOL_PARAM_TOKENS:
            out[key] = _BOOL_PARAM_TOKENS[value.strip().lower()]
    return out


def _base_backtest_response(data: dict) -> dict:
    """Common dict builder for backtest run responses (and cache payloads).

    Eliminates the 9-line duplicated literal for strategy/variation/config/results/totals/etc.
    between the cache-save path and the final response construction.

    Canonical stats (incl. ``edge`` buckets) travel inside ``totals['stats']``
    from run_backtests-based producers; promote them to the response
    top-level ``stats`` key (FE ``BacktestResponse.stats``) and strip the
    embedded copy from totals. The promoted stats also carry a ``totals``
    alias holding the same canonical dict. Works on cache payloads too
    (top-level ``stats`` already present there).
    """
    totals = dict(data.get('totals') or {})
    stats = data.get('stats')
    if stats is None:
        stats = totals.pop('stats', None)
    else:
        totals.pop('stats', None)
    if isinstance(stats, dict) and stats:
        stats = {**stats, 'totals': {k: v for k, v in stats.items() if k not in ('totals', 'stats')}}
    elif not isinstance(stats, dict):
        stats = None
    return {
        'strategy': data.get('strategy'),
        'variation_id': data.get('variation_id'),
        'config': data.get('config'),
        'results': data.get('results'),
        'totals': totals,
        'stats': stats,
        'skipped_stocks': data.get('skipped_stocks', []),
        'run_time': data.get('run_time'),
        'saved_uuid': data.get('saved_uuid'),
    }


def _parse_stored_json(value):
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        try:
            import json
            return json.loads(value)
        except (TypeError, ValueError):
            return None
    return None


def _history_ist_timestamp(value):
    """Convert a naive-UTC DB created_at into an ISO string stamped in IST."""
    if not value:
        return None
    text = str(value)
    try:
        from datetime import datetime, timezone
        import config as app_config

        dt = datetime.fromisoformat(text.replace('Z', '+00:00'))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(app_config.IST).isoformat()
    except (TypeError, ValueError):
        return text


def _build_history_response(row: dict, *, details: bool = False) -> dict:
    """Normalize a DB history row (or cached response) to the frontend DTO.

    Legacy DB rows without persisted candles can still rebuild their chart
    payload from the saved raw trades + candles when available; nothing is
    fabricated. Partial rows from older caches/tests pass through unchanged.
    """
    if not isinstance(row, dict) or not isinstance(row.get('metrics'), dict):
        return row
    out = dict(row)
    params = dict(out.get('parameters') or {})
    metrics = dict(out.get('metrics') or {})
    saved_at = _history_ist_timestamp(out.get('created_at'))
    if saved_at:
        out['saved_at'] = saved_at
        out['created_at'] = saved_at
    out['saved_uuid'] = out.get('saved_uuid') or out.get('id')
    out['id'] = out['saved_uuid']
    out['strategy'] = out.get('strategy') or out.get('strategy_id')
    out['params'] = {k: v for k, v in params.items() if k != 'days'}
    out['days'] = params.get('days')
    out['net_pnl'] = metrics.get('total_pnl')
    out['net_pnl_pct'] = metrics.get('total_pnl_pct')
    out['win_rate'] = metrics.get('win_rate')
    out['total_trades'] = metrics.get('total_trades')
    out['sharpe_ratio'] = metrics.get('sharpe_ratio')
    out['max_drawdown_pct'] = metrics.get('max_drawdown_pct')
    if not details:
        return out

    results = out.get('results') or []
    totals = dict(out.get('totals') or {})
    extra = _parse_stored_json(out.get('run_meta_json'))
    if isinstance(extra, dict):
        for key in ('stats', 'buy_hold', 'config', 'run_time', 'skipped_stocks'):
            if key in extra and key not in out:
                out[key] = extra[key]
    stats = out.get('stats') if out.get('stats') is not None else totals.get('stats')
    buy_hold = out.get('buy_hold') if out.get('buy_hold') is not None else totals.get('buy_hold')
    if isinstance(stats, dict):
        out['stats'] = stats
        totals['stats'] = stats
    if isinstance(buy_hold, dict):
        out['buy_hold'] = buy_hold
        totals['buy_hold'] = buy_hold
    out['totals'] = totals

    raw_chart = out.get('raw_chart_data') or out.get('chart_data') or {}
    if not isinstance(raw_chart, dict):
        raw_chart = {}
    candles = _parse_stored_json(out.get('candles')) if isinstance(out.get('candles'), str) else (out.get('candles') or {})
    if not isinstance(candles, dict):
        candles = {}
    if isinstance(results, list):
        for entry in results:
            if isinstance(entry, dict) and not entry.get('trade_list'):
                raw_trades = (raw_chart.get(entry.get('symbol')) or {}).get('trades')
                if raw_trades:
                    entry['trade_list'] = raw_trades
    out['results'] = results
    out['candles'] = candles
    if raw_chart:
        out['raw_chart_data'] = raw_chart
    built = out.get('built_chart_data') or {}
    if isinstance(built, str):
        built = _parse_stored_json(built) or {}
    if not built and isinstance(out.get('chart_data'), dict) and 'candles' in out['chart_data']:
        built = out['chart_data']
    out['chart_data'] = reconstruct_history_chart_data({
        'candles': candles,
        'raw_chart_data': raw_chart,
        'built_chart_data': built,
        'config': out.get('config') or {},
        'strategy': out.get('strategy') or '',
    })
    out.pop('built_chart_data', None)
    out.pop('run_meta_json', None)
    return out


# Per-symbol worker errors mix parameter validation (e.g. "cooldown_bars must
# be >= 0, got -3") with runtime/data failures (e.g. "No data") because the
# strategies raise both through the same per-symbol try/except. Runtime markers
# win, so an unavailable provider/client never reads as a bad parameter.
_RUNTIME_ERROR_MARKERS = (
    'no data', 'short history', 'no bars', 'not available', 'unavailable',
    'failed to', 'timeout', 'timed out', 'connection', 'upstream',
    'api client', 'rate limit', 'too many requests', 'http ',
)
_PARAM_ERROR_MARKERS = (
    'must be', 'invalid', 'unsupported', 'not supported', 'out of range',
    'at least', 'at most', 'cannot be', 'greater than', 'less than',
    'between ', 'unknown strategy',
)


def _is_param_error(message) -> bool:
    """True when a per-symbol error message is a parameter/validation failure."""
    text = str(message or '').strip().lower()
    if not text:
        return False
    if any(marker in text for marker in _RUNTIME_ERROR_MARKERS):
        return False
    return any(marker in text for marker in _PARAM_ERROR_MARKERS)


def _error_detail(result: dict) -> str:
    """One 400 envelope for handler errors.

    Validation failures (from ``validate_params`` or per-symbol strategy
    errors such as an out-of-range ``cooldown_bars``) use
    ``Invalid parameters: <message>``. The aggregated
    ``Backtest failed for all symbols`` message is reserved for runtime/data
    failures; a mixed failure keeps it because a genuine runtime failure is
    present.
    """
    error = str(result.get('error') or 'Backtest failed')
    details = result.get('details')
    if details:
        message = (
            '; '.join(str(d) for d in details)
            if isinstance(details, (list, tuple))
            else str(details)
        )
        return f"Invalid parameters: {message}"
    if error.startswith('Invalid parameters'):
        return error
    if error.startswith('Backtest failed for all symbols'):
        skipped = [
            item for item in (result.get('skipped_stocks') or [])
            if isinstance(item, dict)
        ]
        if skipped and all(_is_param_error(item.get('error')) for item in skipped):
            message = '; '.join(
                f"{item.get('symbol')}: {item.get('error')}" for item in skipped
            )
            return f"Invalid parameters: {message}"
        return error
    if _is_param_error(error):
        return f"Invalid parameters: {error}"
    return error


def _build_full_chart_data(candles: dict, chart_data_raw: dict, or_minutes: int, include_52w_line: bool, timeframe=None) -> dict:
    """Enrich per-symbol raw trades into the full chart payload the UI expects.

    Used by both the fresh and cached response paths so a cache hit returns the
    same candles/levels as the first run (otherwise the UI falls back to the
    legacy frontend builder, which cannot parse daily candles).
    """
    from backtest.chart_data import build_chart_data_for_symbol

    full: dict = {}
    for symbol, trades_data in (chart_data_raw or {}).items():
        if symbol in (candles or {}) and (trades_data or {}).get('trades'):
            full[symbol] = build_chart_data_for_symbol(
                symbol, candles[symbol], trades_data['trades'], or_minutes,
                include_52w_line=include_52w_line,
                visuals=(trades_data or {}).get('visuals'),
                timeframe=timeframe,
            )
    return full


class _BoundedTTLCache:
    """Tiny in-process TTL + LRU cache for expensive, reproducible payload builds.

    Entries expire after ``ttl_seconds`` and the cache keeps at most
    ``max_entries`` (least-recently-used evicted first), so a long-lived
    process cannot accumulate unbounded chart payloads.
    """

    def __init__(self, max_entries: int, ttl_seconds: float):
        self._max_entries = max_entries
        self._ttl = ttl_seconds
        self._entries: "OrderedDict[Any, tuple]" = OrderedDict()

    def get(self, key: Any) -> Optional[Any]:
        entry = self._entries.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        if time.monotonic() >= expires_at:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return value

    def put(self, key: Any, value: Any) -> None:
        self._entries[key] = (time.monotonic() + self._ttl, value)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def clear(self) -> None:
        self._entries.clear()

    def __len__(self) -> int:
        return len(self._entries)


# Formatted chart payloads for /run cache hits, keyed by
# (backtest cache key, chart options). The Redis/in-mem backtest cache only
# stores raw candles + trades, so without this every cache hit re-runs
# _build_full_chart_data (per-symbol candle formatting, ORB zones, markers,
# RSI) for an identical request. A TTL bounds staleness if the raw cache
# entry is overwritten.
_formatted_chart_cache = _BoundedTTLCache(max_entries=8, ttl_seconds=300)

# Per-timeframe chart payloads for /chart/{symbol}?tf=..., keyed by
# (user, symbol, tf, date range, chart options). Toggling the timeframe used
# to refetch Upstox and rebuild the whole payload every time; a short TTL
# keeps toggles cheap while still picking up new trades/candles quickly.
_chart_tf_cache = _BoundedTTLCache(max_entries=32, ttl_seconds=60)


def _clear_chart_caches() -> None:
    """Drop the in-memory chart payload caches (memory valve / operator reset)."""
    _formatted_chart_cache.clear()
    _chart_tf_cache.clear()


def _chart_cache_stats() -> dict:
    """Entry counts of the chart payload caches (read by the memory valve)."""
    return {"entries": len(_formatted_chart_cache) + len(_chart_tf_cache)}


_BACKTEST_TF_MINUTES_TO_ID = {
    1: "1m", 5: "5m", 15: "15m", 30: "30m", 60: "1h",
    240: "4h", 1440: "1D", 10080: "1W", 43200: "1M",
}


def _read_cached_tf_candles(symbol: str, tf_id: str):
    """Best local disk cache frame for a symbol/timeframe (stale-tolerant).

    Used only as a fallback when the live provider fetch fails, so switching
    the Backtest chart timeframe still shows the requested interval instead of
    silently returning daily bars labelled as another timeframe.
    """
    try:
        from chart_patterns import candles as chart_candles

        cache_dir = chart_candles.CACHE_DIR / str(tf_id)
        if not cache_dir.exists():
            return None
        safe_symbol = "".join(
            c if c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789&._-" else "_"
            for c in str(symbol).upper()
        )
        prefix = f"{safe_symbol}."
        paths = sorted(
            (
                p
                for p in cache_dir.glob(f"{safe_symbol}*.v3.pkl")
                if p.name.startswith(prefix)
            ),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for path in paths:
            df = chart_candles._read_pickle_any(path)
            if df is not None and not getattr(df, "empty", True):
                return df
    except Exception:
        return None
    return None


def _resample_daily_cached(symbol: str, tf_id: str):
    """Network-free 1W/1M fallback resampled from the cached 1D frame."""
    try:
        from chart_patterns import candles as chart_candles
        from api.chart_patterns import _drop_resampled_after

        daily = chart_candles.fetch_for_timeframe(symbol, "1D")
        if daily is None or getattr(daily, "empty", True):
            return None
        rule = "W-FRI" if tf_id == "1W" else "ME"
        out = chart_candles._resample_ohlcv(daily, rule)
        if out is None or getattr(out, "empty", True):
            return None
        as_of = chart_candles.frame_last_date(daily)
        if as_of:
            out = _drop_resampled_after(out, as_of)
        return out if out is not None and not getattr(out, "empty", True) else None
    except Exception:
        return None


def _fallback_tf_candles(symbol: str, tf_id: str, tf_minutes: Optional[int] = None):
    """Fetch the requested timeframe via the shared chart-pattern provider.

    Falls back to a disk-cached frame (or daily resample for 1W/1M) when the
    provider is unavailable. Returns None when no honest frame exists.
    """
    if tf_id in ("1W", "1M"):
        try:
            from chart_patterns import candles as chart_candles

            df = chart_candles.fetch_for_timeframe(symbol, tf_id)
            if df is not None and not getattr(df, "empty", True):
                return df
        except Exception:
            pass
        resampled = _resample_daily_cached(symbol, tf_id)
        if resampled is not None:
            return resampled
        return _read_cached_tf_candles(symbol, tf_id)
    try:
        from chart_patterns import candles as chart_candles

        df = chart_candles.fetch_for_timeframe(symbol, tf_id)
        if df is not None and not getattr(df, "empty", True):
            return df
        minutes = tf_minutes
        if minutes is None:
            for mins, tid in _BACKTEST_TF_MINUTES_TO_ID.items():
                if tid == tf_id:
                    minutes = mins
                    break
        # No native frame/file: derive from a smaller cached timeframe
        # (e.g. 30m from 15m, 4h from 1h) so every selector option can work
        # locally while the provider is down.
        source_tfs = {
            30: ("15m", "5m", "1m"),
            240: ("1h",),
        }.get(minutes, ())
        for source_tf in source_tfs:
            src = _read_cached_tf_candles(symbol, source_tf)
            if src is None or getattr(src, "empty", True):
                continue
            resampled = chart_candles._resample(src, int(minutes))
            if resampled is not None and not getattr(resampled, "empty", True):
                return resampled
    except Exception:
        logger.debug(
            "backtest candles: resample fallback failed for %s %s; using direct cached read",
            symbol, tf_id, exc_info=True,
        )
    return _read_cached_tf_candles(symbol, tf_id)


def _clip_frame_to_window(df, start, end):
    """Keep only bars whose calendar date lies inside the backtest window.

    The provider fetch deliberately pads the request by ±2 days so indicators
    have warm-up context, but the padded sessions must not reach the chart:
    they add ORB zones for days with no trades and widen ``date_range`` beyond
    what the backtest covered. Date-level (not timestamp-level) clipping keeps
    the full first/last session. Non-frames and unparseable indexes pass
    through unchanged.
    """
    if df is None or getattr(df, "empty", True) or start is None or end is None:
        return df
    try:
        import pandas as pd

        index = df.index
        if not isinstance(index, pd.DatetimeIndex):
            index = pd.to_datetime(index)
        start_date = pd.Timestamp(start).date()
        end_date = pd.Timestamp(end).date()
        keep = [
            d is not None and start_date <= d <= end_date
            for d in index.date
        ]
        return df.loc[keep]
    except Exception:
        return df


def _fetch_tf_frame(symbol: str, tf_minutes: int, date_range_start, date_range_end):
    """Provider frame for ``tf``; None on any failure so the route falls back.

    Blocking (Upstox HTTP + pandas index work) - the async route calls this
    through a thread, never directly on the event loop.
    """
    from datetime import datetime, timedelta

    import config as app_config

    try:
        from upstox_trader.config_and_utils.upstox_api import UpstoxAPI
        upstox_api = UpstoxAPI(
            api_key=app_config.UPSTOX_API_KEY or "",
            api_secret=app_config.UPSTOX_API_SECRET or "",
            quiet=True,
        )
        try:
            upstox_api.auth_handler.access_token = get_upstox_token()
        except Exception:
            upstox_api.auth_handler.access_token = None
        from_date = (date_range_start - timedelta(days=2)).strftime('%Y-%m-%d')
        to_date = (date_range_end + timedelta(days=2)).strftime('%Y-%m-%d')
        use_intraday = (
            tf_minutes <= 60
            and date_range_end.date() == datetime.now(app_config.IST).date()
        )
        tf_map = {1: ('minutes', 1), 5: ('minutes', 5), 15: ('minutes', 15), 30: ('minutes', 30), 60: ('hours', 1), 240: ('hours', 4), 10080: ('weeks', 1), 43200: ('months', 1)}
        unit, interval = tf_map.get(tf_minutes, ('minutes', 1))
        sym = symbol.upper()
        if use_intraday:
            df_tf = upstox_api.fetch_intraday_data_v3(sym, interval=str(interval))
        else:
            df_tf = upstox_api.fetch_historical_data_v3(
                sym, unit=unit, interval=interval,
                to_date=to_date, from_date=from_date,
            )
        if df_tf is not None and not df_tf.empty and df_tf.index.tz is not None:
            df_tf.index = df_tf.index.tz_convert(app_config.IST).tz_localize(None)
        return df_tf
    except Exception:
        return None


def _daily_candles_from_native(candles):
    """Aggregate native intraday candles to one bar per session date.

    ``tf=1440`` used to hand the native frame (5m for ORB) to the builder while
    labelling it daily. Grouping the formatted rows by date produces honest
    daily OHLCV for both DataFrame and array-dict inputs; already-daily input
    is returned unchanged. Returns None when there is nothing to aggregate.
    """
    try:
        from backtest.chart_data import format_candle_data

        rows = format_candle_data(candles)
    except Exception:
        return None
    if not rows:
        return None
    by_date = OrderedDict()
    for row in rows:
        day = row.get('date')
        if not day:
            continue
        bucket = by_date.get(day)
        if bucket is None:
            by_date[day] = {
                'open': row['open'],
                'high': row['high'],
                'low': row['low'],
                'close': row['close'],
                'volume': row.get('volume', 0),
            }
        else:
            bucket['high'] = max(bucket['high'], row['high'])
            bucket['low'] = min(bucket['low'], row['low'])
            bucket['close'] = row['close']
            bucket['volume'] += row.get('volume', 0)
    if not by_date:
        return None
    if len(by_date) == len(rows):
        # One bar per session already: keep the original object untouched.
        return candles
    days = sorted(by_date)
    return {
        'index': [f'{day}T00:00:00' for day in days],
        'open': [by_date[day]['open'] for day in days],
        'high': [by_date[day]['high'] for day in days],
        'low': [by_date[day]['low'] for day in days],
        'close': [by_date[day]['close'] for day in days],
        'volume': [by_date[day]['volume'] for day in days],
    }


class BacktestRunRequest(BaseModel):
    strategy: str = 'orb'
    variation_id: Optional[str] = None
    symbols: List[str]
    params: Dict[str, Any] = {}
    days: int = Field(default=MAX_BACKTEST_DAYS, ge=1, le=MAX_BACKTEST_DAYS)
    include_costs: bool = True
    save_to_history: bool = False
    log_to_journal: bool = False


class PortfolioRunRequest(BaseModel):
    strategy: str = Field(..., description="Validated portfolio strategy id")
    symbols: List[str] = Field(..., min_length=1, description="Universe symbols")
    days: int = Field(default=MAX_BACKTEST_DAYS, ge=1, le=MAX_BACKTEST_DAYS)
    params: Dict[str, Any] = Field(default_factory=dict)


class WalkForwardRequest(BaseModel):
    strategy_id: str = 'orb'
    strategy: Optional[str] = None
    variation_id: Optional[str] = None
    symbols: List[str]
    params: Dict[str, Any] = {}
    param_grid: List[Dict[str, Any]] = Field(default_factory=lambda: [{}])
    days: int = Field(default=90, ge=1, le=365)
    start: Optional[str] = None
    end: Optional[str] = None
    train_bars: Optional[int] = Field(default=None, ge=1)
    test_bars: Optional[int] = Field(default=None, ge=1)
    step_bars: Optional[int] = Field(default=None, ge=1)
    train_days: Optional[int] = Field(default=None, ge=1)
    test_days: Optional[int] = Field(default=None, ge=1)
    step_days: Optional[int] = Field(default=None, ge=1)
    warmup_bars: Optional[int] = Field(default=None, ge=0)
    warmup_days: Optional[int] = Field(default=None, ge=0)
    include_costs: bool = True
    score: str = 'net_pnl'
    score_preset: Optional[str] = None
    save_to_history: bool = False
    log_to_journal: bool = False


# Route-level caps for Monte Carlo: the engine owns semantic validation, these
# keep one request from allocating an unbounded (sims x horizon) matrix.
MAX_MONTE_CARLO_TRADES = 10_000
MAX_MONTE_CARLO_HORIZON = 10_000
MAX_MONTE_CARLO_SIMS = 10_000


class MonteCarloRequest(BaseModel):
    # Deliberately untyped elements: simulate_monte_carlo owns element
    # validation (booleans/strings/non-finite values), so the route must not
    # coerce them into floats first. Only the list length is bounded here.
    trade_pnl: List[Any] = Field(..., min_length=1, max_length=MAX_MONTE_CARLO_TRADES)
    n_sims: int = Field(default=1000, ge=1, le=MAX_MONTE_CARLO_SIMS)
    method: str = 'bootstrap'
    seed: int = Field(default=42, ge=0)
    initial_equity: float = Field(default=100_000.0, gt=0)
    ruin_threshold: float = Field(default=0.5, ge=0)
    horizon: Optional[int] = Field(default=None, ge=1, le=MAX_MONTE_CARLO_HORIZON)


# The STRATEGIES registry is static per process (strategy modules are
# loaded at import; list_strategies only reads class metadata), so the
# listing is cached for 60s instead of rebuilt per call. Cold misses run
# in a thread so lazy strategy imports cannot stall the event loop.
_strategies_cache: Optional[dict] = None
_strategies_cache_expires_at: float = 0.0


@router.get("/strategies")
async def get_strategies():
    global _strategies_cache, _strategies_cache_expires_at
    now = time.monotonic()
    if _strategies_cache is not None and now < _strategies_cache_expires_at:
        return _strategies_cache
    result = await _to_thread(handle_get_strategies)
    _strategies_cache = result
    _strategies_cache_expires_at = now + 60
    return result


@router.get("/costs")
async def get_costs():
    return handle_get_costs()


@router.get("/progress")
async def get_progress(current_user=Depends(get_current_user)):
    return _backtest_handler.progress_state


def _enqueue_backtest(body: dict, user_id, include_chart_data: bool) -> JSONResponse:
    """Submit one bounded queue job and render its 202 / 429 response."""
    try:
        dto = backtest_jobs.submit(
            dict(body), requested_by=user_id, include_chart_data=include_chart_data
        )
    except backtest_jobs.QueueFullError:
        return JSONResponse(
            status_code=429,
            content={
                "detail": "backtest job queue is full",
                "code": "queue_full",
                "queue_size": backtest_jobs.queue_size(),
                "max_queue": backtest_jobs.BACKTEST_JOB_MAX_QUEUE,
            },
            headers={"Retry-After": "10"},
        )
    except backtest_jobs.UserQueueLimitError as exc:
        return JSONResponse(
            status_code=429,
            content={
                "detail": "too many concurrent backtest jobs for this user",
                "code": "user_job_limit",
                "in_flight": exc.in_flight,
                "max_in_flight": exc.limit,
            },
            headers={"Retry-After": "10"},
        )
    job_id = dto["job_id"]
    return JSONResponse(
        status_code=202,
        content={
            "job_id": job_id,
            "status": "queued",
            "queue_position": dto.get("queue_position"),
            "queue_size": backtest_jobs.queue_size(),
        },
        headers={"Location": f"/api/backtest/jobs/{job_id}"},
    )


def _complete_queued_response(
    result: dict, *, include_chart_data: bool, save_to_history: bool, user_id,
    cache_key: str | None = None, cached: dict | None = None,
) -> dict:
    """Shared finalization for the queued runner (cache + chart payload + sanitize)."""
    from cache.redis_client import cache_get, cache_set, is_cache_available
    from backtest.api import build_backtest_cache_key

    if cached is not None:
        _backtest_handler.backtest_cache[user_id] = build_backtest_inmem_cache(cached)
    else:
        _backtest_handler.apply_result_to_cache(result, user_id)
        if is_cache_available() and (result.get('totals') or {}).get('trades', 0) > 0:
            cache_data = _base_backtest_response(result)
            cache_data['candles'] = result.get('candles', {})
            cache_data['chart_data'] = result.get('chart_data', {})
            cache_set(cache_key, cache_data, ttl=86400)

    source = cached if cached is not None else result
    response = _base_backtest_response(source)
    if cached is not None:
        response['from_cache'] = True
        response['saved_uuid'] = None
    if save_to_history:
        saved_uuid = save_backtest_result(user_id, source)
        response['saved_uuid'] = saved_uuid
        if saved_uuid:
            from cache.redis_client import cache_delete_pattern
            cache_delete_pattern(f"backtest:{user_id}:history:list")
    if include_chart_data:
        candles = source.get('candles', {}) or {}
        chart_data_raw = source.get('chart_data', {}) or {}
        cfg = source.get('config', {}) or {}
        params = cfg.get('params') or {}
        or_minutes = params.get('or_minutes', 45)
        timeframe = params.get('timeframe')
        include_52w_line = source.get('strategy') == '52w_chaser'
        response['candles'] = candles
        full_chart_data = None
        if cached is not None:
            chart_cache_key = (cache_key, or_minutes, include_52w_line, timeframe)
            full_chart_data = _formatted_chart_cache.get(chart_cache_key)
        if full_chart_data is None:
            full_chart_data = _build_full_chart_data(
                candles, chart_data_raw, or_minutes, include_52w_line, timeframe=timeframe
            )
            if cached is not None:
                _formatted_chart_cache.put(chart_cache_key, full_chart_data)
        response['chart_data'] = full_chart_data
    return _sanitize_for_json(response)


def execute_queued_run(
    body: dict,
    *,
    include_chart_data: bool = False,
    progress_callback=None,
) -> dict:
    """Synchronous execution path for a worker thread of the bounded job queue.

    Mirrors ``POST /api/backtest/run`` (cache hits, deduped-free single execution,
    cache write and chart building) while reporting progress to ``progress_callback``.
    """
    from cache.redis_client import cache_get, is_cache_available
    from backtest.api import build_backtest_cache_key
    from backtest.candle_engine import INCLUDE_TRADE_METRICS_FLAG

    body = dict(body or {})
    user_id = body.get('user_id')
    body['params'] = _coerce_boolean_params(body.get('strategy', 'orb'), body.get('params'))
    if not isinstance(body.get('params'), dict):
        body['params'] = {}
    body['params'][INCLUDE_TRADE_METRICS_FLAG] = True
    save_to_history = bool(body.get('save_to_history', False))

    cache_key = build_backtest_cache_key(
        user_id=user_id,
        strategy_id=body.get('strategy', 'orb'),
        symbols=body.get('symbols', []),
        params=body.get('params', {}),
        days=body.get('days', MAX_BACKTEST_DAYS),
        variation_id=body.get('variation_id'),
        include_costs=body.get('include_costs', True),
    )
    cached = cache_get(cache_key) if is_cache_available() else None
    if cached is not None:
        if progress_callback is not None:
            progress_callback(len(body.get('symbols') or []), len(body.get('symbols') or []), 'from_cache')
        return _complete_queued_response(
            cached, include_chart_data=include_chart_data,
            save_to_history=save_to_history, user_id=user_id,
            cache_key=cache_key, cached=cached,
        )

    # Only a real candle fetch needs the credential; cached runs stay secret-free.
    get_upstox_token()

    progress_state: dict = {'running': True, 'current': 0, 'total': len(body.get('symbols') or []), 'message': 'Starting...'}
    stop = threading.Event()

    def _report_progress():
        while not stop.wait(0.4):
            if progress_callback is None:
                continue
            progress_callback(progress_state.get('current', 0), progress_state.get('total', 0), progress_state.get('message'))

    monitor = threading.Thread(target=_report_progress, daemon=True) if progress_callback is not None else None
    if monitor is not None:
        monitor.start()
    try:
        result = handle_run_backtest(body, progress_state)
    finally:
        stop.set()
        if monitor is not None:
            monitor.join(timeout=1.0)
    if progress_callback is not None:
        progress_callback(progress_state.get('total', 0), progress_state.get('total', 0), 'completed')
    if not isinstance(result, dict):
        raise _execution_failed('backtest_execution_failed')
    if result.get('error'):
        raise ValueError(_error_detail(result))
    return _complete_queued_response(
        result, include_chart_data=include_chart_data,
        save_to_history=save_to_history, user_id=user_id, cache_key=cache_key,
    )


@router.post("/jobs", status_code=202, tags=["backtest"], summary="Submit an asynchronous backtest job")
async def submit_backtest_job(
    request: BacktestRunRequest,
    include_chart_data: bool = Query(False, description="Include candle/chart data in the completed job result"),
    current_user=Depends(get_current_user),
):
    """Enqueue a bounded backtest run and return immediately (202)."""
    body = request.model_dump()
    body['user_id'] = current_user.id
    body['params'] = _coerce_boolean_params(body.get('strategy', 'orb'), body.get('params'))
    return await _to_thread(_enqueue_backtest, body, current_user.id, include_chart_data)


@router.get("/jobs", tags=["backtest"], summary="List recent backtest jobs")
async def list_backtest_jobs(
    limit: int = Query(50, ge=1, le=200, description="Maximum number of recent jobs"),
    active: bool = Query(False, description="Return only queued/running jobs"),
    current_user=Depends(get_current_user),
):
    return await _to_thread(
        lambda: {"jobs": backtest_jobs.list_jobs(limit=limit, active_only=active)}
    )


@router.get("/jobs/{job_id}", tags=["backtest"], summary="Get backtest job status and result")
async def get_backtest_job(job_id: str, current_user=Depends(get_current_user)):
    dto = await _to_thread(backtest_jobs.get_job, job_id)
    if not dto:
        raise HTTPException(status_code=404, detail="backtest job not found")
    return dto


@router.post(
    "/run",
    responses={202: {"description": "Run queued asynchronously; poll GET /api/backtest/jobs/{job_id}"}},
)
async def run_backtest(
    request: BacktestRunRequest,
    include_chart_data: bool = Query(False, description="Include candle/chart data in response (default: False for smaller responses)"),
    async_run: bool = Query(False, description="Delegate to the bounded job queue and return 202 with a job_id instead of blocking"),
    current_user=Depends(get_current_user),
    _slot: None = Depends(_backtest_run_slot),
):
    # Direct Python callers bypass FastAPI's default resolution and receive
    # the Query FieldInfo object (truthy), so match the strict boolean only.
    if async_run is True:
        body = request.model_dump()
        body['user_id'] = current_user.id
        body['params'] = _coerce_boolean_params(body.get('strategy', 'orb'), body.get('params'))
        return await _to_thread(_enqueue_backtest, body, current_user.id, include_chart_data)

    from cache.redis_client import cache_get, cache_set, is_cache_available
    from backtest.api import build_backtest_cache_key

    body = request.model_dump()
    user_id = body['user_id'] = current_user.id
    body['params'] = _coerce_boolean_params(body.get('strategy', 'orb'), body.get('params'))
    from backtest.candle_engine import INCLUDE_TRADE_METRICS_FLAG
    if not isinstance(body.get('params'), dict):
        body['params'] = {}
    body['params'][INCLUDE_TRADE_METRICS_FLAG] = True
    save_to_history = bool(body.get('save_to_history', False))

    cache_key = build_backtest_cache_key(
        user_id=user_id,
        strategy_id=body.get('strategy', 'orb'),
        symbols=body.get('symbols', []),
        params=body.get('params', {}),
        days=body.get('days', MAX_BACKTEST_DAYS),
        variation_id=body.get('variation_id'),
        include_costs=body.get('include_costs', True),
    )

    # Sync Redis (get + JSON/gzip deserialize of a large payload) must not
    # run on the event loop; is_cache_available() is a cheap flag read.
    cached = await _to_thread(cache_get, cache_key) if is_cache_available() else None
    if cached is not None:
        _backtest_handler.backtest_cache[user_id] = build_backtest_inmem_cache(cached)
        response = _base_backtest_response(cached)
        response['from_cache'] = True
        # A cache hit is still a user-initiated run, but history is written
        # only when asked (same gate as handle_run_backtest); never leak the
        # cached payload's saved_uuid into an unsaved response.
        if save_to_history:
            saved_uuid = await _to_thread(save_backtest_result, user_id, cached)
            response['saved_uuid'] = saved_uuid
            if saved_uuid:
                from cache.redis_client import cache_delete_pattern
                await _to_thread(cache_delete_pattern, f"backtest:{user_id}:history:list")
        else:
            response['saved_uuid'] = None
        if include_chart_data:
            candles = cached.get('candles', {}) or {}
            chart_data_raw = cached.get('chart_data', {}) or {}
            cfg = cached.get('config', {}) or {}
            or_minutes = (cfg.get('params') or {}).get('or_minutes', 45)
            timeframe = (cfg.get('params') or {}).get('timeframe')
            include_52w_line = cached.get('strategy') == '52w_chaser'
            response['candles'] = candles
            chart_cache_key = (cache_key, or_minutes, include_52w_line, timeframe)
            full_chart_data = _formatted_chart_cache.get(chart_cache_key)
            if full_chart_data is None:
                full_chart_data = await _to_thread(
                    _build_full_chart_data,
                    candles, chart_data_raw, or_minutes, include_52w_line,
                    timeframe=timeframe,
                )
                _formatted_chart_cache.put(chart_cache_key, full_chart_data)
            response['chart_data'] = full_chart_data
        return await _to_thread(_sanitize_for_json, response)

    # Read-only analytics token is the only credential; a cached run needs none.
    get_upstox_token()

    dedupe_key = (
        cache_key,
        save_to_history,
        bool(body.get('log_to_journal', False)),
    )
    try:
        result = await _execute_deduped(dedupe_key, body, handle_run_backtest)
    except Exception:
        logger.exception(
            'Backtest run failed (strategy=%s)', body.get('strategy'))
        raise _execution_failed('backtest_execution_failed') from None

    if not isinstance(result, dict):
        logger.error(
            'Backtest run returned %s instead of a result dict',
            type(result).__name__)
        raise _execution_failed('backtest_execution_failed')

    # Surface run failures instead of returning a 200 with an all-null payload
    # (which left the UI stuck in the running state).
    if result.get('error'):
        raise HTTPException(status_code=400, detail=_error_detail(result))

    _backtest_handler.apply_result_to_cache(result, user_id)

    if 'error' not in result:
        totals = result.get('totals', {})
        has_trades = totals.get('trades', 0) > 0

        if is_cache_available() and has_trades:
            cache_data = _base_backtest_response(result)
            cache_data['candles'] = result.get('candles', {})
            cache_data['chart_data'] = result.get('chart_data', {})
            # Serialize (JSON+gzip of candles) off the event loop.
            await _to_thread(cache_set, cache_key, cache_data, ttl=86400)

        if result.get('saved_uuid'):
            from cache.redis_client import cache_delete_pattern
            await _to_thread(cache_delete_pattern, f"backtest:{user_id}:history:list")

    response = _base_backtest_response(result)

    if include_chart_data:
        candles = result.get('candles', {})
        chart_data_raw = result.get('chart_data', {})
        or_minutes = result.get('config', {}).get('params', {}).get('or_minutes', 45)
        include_52w_line = result.get('strategy', '') == '52w_chaser'

        response['candles'] = candles
        # Chart building is per-symbol CPU work; keep it off the loop.
        response['chart_data'] = await _to_thread(
            _build_full_chart_data,
            candles, chart_data_raw, or_minutes, include_52w_line,
            timeframe=(result.get('config', {}).get('params', {}) or {}).get('timeframe'),
        )

    return await _to_thread(_sanitize_for_json, response)


@router.post("/portfolio/run", tags=["backtest"],
             summary="Run a first-class portfolio-level alpha backtest")
async def run_portfolio(
    request: PortfolioRunRequest,
    current_user=Depends(get_current_user),
    _slot: None = Depends(_backtest_run_slot),
):
    """Run one validated portfolio strategy on shared cached candles, costs ON."""
    get_upstox_token()
    from backtest.portfolio import run_portfolio_backtest as _run_portfolio_backtest

    try:
        result = await _to_thread(
            _run_portfolio_backtest,
            request.strategy,
            request.symbols,
            request.days,
            request.params,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception:
        logger.exception('Portfolio backtest failed (strategy=%s)', request.strategy)
        raise _execution_failed('portfolio_execution_failed') from None
    return await _to_thread(_sanitize_for_json, result)


@router.post("/walkforward")
async def run_walkforward(
    request: WalkForwardRequest,
    current_user=Depends(get_current_user),
    _slot: None = Depends(_backtest_run_slot),
):
    from cache.redis_client import cache_get, cache_set, is_cache_available

    body = request.model_dump()
    # model_dump() materialises defaults (strategy_id='orb', score='net_pnl'),
    # which would shadow the handler's `strategy`/`score_preset` alias
    # fallbacks. Restore alias precedence only when the alias was explicitly
    # sent and the canonical field was not (handler semantics: canonical wins
    # when both are explicit).
    fields_set = request.model_fields_set
    if "strategy" in fields_set and "strategy_id" not in fields_set and request.strategy is not None:
        body['strategy_id'] = request.strategy
    if "score_preset" in fields_set and "score" not in fields_set and request.score_preset is not None:
        body['score'] = request.score_preset
    user_id = body['user_id'] = current_user.id
    canonical_strategy = _canonical_strategy_id(
        body.get('strategy_id') or body.get('strategy') or 'orb')
    body['params'] = _coerce_boolean_params(canonical_strategy, body.get('params'))
    body['param_grid'] = [
        _coerce_boolean_params(canonical_strategy, entry)
        for entry in (body.get('param_grid') or [])
    ]
    # The handler deliberately rejects these flags, but the cache key below
    # excludes both — a repeat request must not leak a cached 200 past the
    # rejection, so mirror the handler check (same flag order/message)
    # before any cache lookup.
    for _flag in ("save_to_history", "log_to_journal"):
        if getattr(request, _flag, False):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"{_flag}=true is not supported for walk-forward v1 "
                    "(re-selected hypothetical trades are not saved/journaled)"
                ),
            )
    _merged_grid = [
        {**body.get('params', {}), **e, 'include_costs': body.get('include_costs', True)}
        for e in body.get('param_grid') or [{}]
    ]
    # The handler resolves the per-strategy/timeframe warmup default before it
    # builds its cache_key; resolve it the same way here or the lookup key can
    # never identify the stored payload (e.g. 5m default warmup_bars=150).
    _warmup_bars, _warmup_days = resolve_warmup_for_cache(body)
    cache_key = build_walkforward_cache_key(
        user_id=user_id,
        strategy_id=body.get('strategy_id') or body.get('strategy') or 'orb',
        symbols=body.get('symbols', []),
        params=body.get('params', {}),
        param_grid=_merged_grid,
        days=body.get('days', 90),
        start=body.get('start'), end=body.get('end'),
        train_bars=body.get('train_bars'), test_bars=body.get('test_bars'),
        step_bars=body.get('step_bars'),
        train_days=body.get('train_days'), test_days=body.get('test_days'),
        step_days=body.get('step_days'),
        warmup_bars=_warmup_bars, warmup_days=_warmup_days,
        include_costs=body.get('include_costs', True),
        score=body.get('score', 'net_pnl'),
        variation_id=body.get('variation_id'),
    )

    cached = await _to_thread(cache_get, cache_key) if is_cache_available() else None
    if cached is not None:
        _backtest_handler.backtest_cache[f'walkforward:{user_id}'] = build_walkforward_inmem_cache(cached)
        response = await _to_thread(_sanitize_for_json, cached)
        response['from_cache'] = True
        return response

    # Read-only analytics token is the only credential; no order scope.
    get_upstox_token()

    try:
        # Same in-flight sharing as /run: identical concurrent requests fetch
        # the same candles and run the same adapter calls only once.
        result = await _execute_deduped(cache_key, body, handle_run_walkforward)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    except Exception:
        logger.exception(
            'Walk-forward run failed (strategy=%s)', body.get('strategy_id'))
        raise _execution_failed('walkforward_execution_failed') from None

    _backtest_handler.backtest_cache[f'walkforward:{user_id}'] = build_walkforward_inmem_cache(result)

    if is_cache_available() and result.get('totals', {}).get('oos_trades', 0) > 0:
        await _to_thread(cache_set, cache_key, result, ttl=86400)

    return await _to_thread(_sanitize_for_json, result)


@router.post("/montecarlo")
async def run_monte_carlo(
    request: MonteCarloRequest,
    current_user=Depends(get_current_user),
    _slot: None = Depends(_backtest_run_slot),
):
    """Simulate per-trade P&L paths. Pure analytics: no market data needed."""
    # The simulation is a pure function of the request, so identical
    # concurrent requests share one O(sims x horizon) numpy run. No progress
    # tracking: MC has no symbols/windows and the UI never polls /progress
    # for it, so there is no running flag to strand.
    dedupe_key = ('montecarlo', request.model_dump_json())
    try:
        return await _run_shared(
            dedupe_key,
            lambda: _to_thread(
                simulate_monte_carlo,
                list(request.trade_pnl),
                n_sims=request.n_sims,
                method=request.method,
                seed=request.seed,
                initial_equity=request.initial_equity,
                ruin_threshold=request.ruin_threshold,
                horizon=request.horizon,
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception:
        logger.exception('Monte Carlo run failed')
        raise _execution_failed('montecarlo_execution_failed') from None


def _recompute_ema_visuals_for_tf(candles_df, cached_visuals, bt_config, chart_timeframe):
    """Align cached ``ema_series`` with ``candles_df`` after a timeframe switch.

    Cached EMA points belong to the native run candles, so replaying them on a
    resampled frame leaves the x-axis and indicator lengths disagreeing.
    Recompute on the displayed closes with the same SMA-seeded, session-aware EMA
    used by ``ema_cross.py`` / ``ema_cross_daily.py``; on any failure return
    ``(None, True)`` so the route drops visuals instead of emitting bad lengths.
    """
    if not isinstance(cached_visuals, dict) or not cached_visuals.get('ema_series'):
        return cached_visuals, False
    try:
        import re

        import pandas as pd
        import config as app_config
        from backtest.chart_data import format_candle_data, _index_is_intraday
        from backtest.strategies.ema_cross import _session_ema_values
        from trading.indicators import ema_sma_seed

        rows = format_candle_data(candles_df)
        closes = [float(r['close']) for r in rows]
        if not closes or any(not (v == v) for v in closes):
            raise ValueError('no usable closes for EMA recomputation')
        ist_index = pd.DatetimeIndex(
            [f"{r['date']}T{r['time_str']}:00" for r in rows], tz=app_config.IST
        )
        periodic = (
            (chart_timeframe is not None and int(chart_timeframe) >= 1440)
            or (chart_timeframe is None and not _index_is_intraday(ist_index))
        )
        params = (bt_config or {}).get('params') or {}
        default_periods = (
            int(params.get('ema_fast_period', 9)),
            int(params.get('ema_slow_period', 21)),
        )
        recomputed = []
        for idx, spec in enumerate(cached_visuals['ema_series']):
            if not isinstance(spec, dict):
                raise ValueError('malformed ema_series entry')
            label = spec.get('label')
            match = re.search(r'(\d+)', str(label or ''))
            period = int(match.group(1)) if match else default_periods[min(idx, 1)]
            if period < 1:
                raise ValueError('invalid EMA period')
            values = (
                ema_sma_seed(closes, period, full=True)
                if periodic
                else _session_ema_values(closes, ist_index, period)
            )
            if len(values) != len(closes):
                raise ValueError('recomputed EMA length does not match candles')
            recomputed.append({
                'label': label or f'EMA {period}',
                'color': spec.get('color') or ('#10ac84' if idx == 0 else '#ee5253'),
                'data': values,
            })
        return {**cached_visuals, 'ema_series': recomputed}, False
    except Exception:
        logger.warning('Chart EMA visuals incompatible with requested timeframe', exc_info=True)
        return None, True


@router.get("/chart/{symbol}")
async def get_chart_data(
    symbol: str,
    tf: Optional[str] = Query(None, description="Timeframe: 1,5,15,30,60,240,1440,10080,43200 (minutes)"),
    current_user=Depends(get_current_user),
):
    import pandas as pd
    from backtest.chart_data import build_chart_data_for_symbol

    cache = _backtest_handler.backtest_cache.get(current_user.id, {})

    if symbol not in cache.get('candles', {}) or symbol not in cache.get('chart_data', {}):
        # After an API restart the in-memory cache is empty; restore the newest
        # saved run containing this symbol from history rather than 404ing.
        try:
            saved = await _to_thread(
                get_latest_history_details_for_symbol, current_user.id, symbol
            )
        except Exception:
            # History restore is best-effort; an unavailable history DB must
            # surface as the honest 404 below, not a 500 on a missing chart.
            logger.warning('History restore failed for %s', symbol, exc_info=True)
            saved = None
        if saved:
            details = _build_history_response(saved, details=True)
            saved_candles = details.get('candles') or {}
            raw_chart = details.get('raw_chart_data') or {}
            symbol_raw = raw_chart.get(symbol) or {}
            if saved_candles.get(symbol) and symbol_raw.get('trades'):
                cache = _backtest_handler.backtest_cache.setdefault(current_user.id, {})
                cache.setdefault('candles', {})[symbol] = saved_candles[symbol]
                cache.setdefault('chart_data', {})[symbol] = symbol_raw
                if not cache.get('config') and details.get('config'):
                    cache['config'] = details['config']
                if not cache.get('strategy') and details.get('strategy'):
                    cache['strategy'] = details['strategy']

    if symbol not in cache.get('candles', {}):
        raise HTTPException(status_code=404, detail=f'No chart data for {symbol}')

    if symbol not in cache.get('chart_data', {}):
        raise HTTPException(status_code=404, detail=f'No trade data for {symbol}')

    try:
        native_candles_df = cache['candles'][symbol]
        trades = cache['chart_data'][symbol]['trades']
        cached_visuals = cache['chart_data'][symbol].get('visuals')
        bt_config = cache.get('config', {})
        or_minutes = bt_config.get('params', {}).get('or_minutes', 45)
        # The standard run config is only {symbols, days, params}; the strategy
        # lives at the cache root (same place /run reads it from).
        strategy = cache.get('strategy', '')

        include_52w_line = strategy == '52w_chaser'
        visuals = cached_visuals
        visuals_incompatible_tf = False
        chart_cache_key = None
        tf_minutes = None
        tf_id = None
        chart_timeframe = (bt_config.get('params', {}) or {}).get('timeframe')

        if tf is not None:
            try:
                tf_minutes = int(str(tf).strip())
            except (TypeError, ValueError):
                raise HTTPException(
                    status_code=422,
                    detail=f"Invalid timeframe {tf!r}; expected minutes one of 1,5,15,30,60,240,1440,10080,43200",
                ) from None
            tf_id = _BACKTEST_TF_MINUTES_TO_ID.get(tf_minutes)
            if tf_id is None:
                raise HTTPException(
                    status_code=422,
                    detail=f"Unsupported timeframe {tf!r}; expected one of 1,5,15,30,60,240,1440,10080,43200",
                )

            if isinstance(native_candles_df, dict):
                dates = native_candles_df.get('index', [])
                if not dates:
                    date_range_start = None
                    date_range_end = None
                else:
                    parsed = pd.to_datetime(dates)
                    date_range_start = parsed.min()
                    date_range_end = parsed.max()
            else:
                if isinstance(native_candles_df.index, pd.DatetimeIndex):
                    date_range_start = native_candles_df.index.min()
                    date_range_end = native_candles_df.index.max()
                else:
                    date_range_start = pd.to_datetime(native_candles_df.index).min()
                    date_range_end = pd.to_datetime(native_candles_df.index).max()

            # Run identity: a rerun with different trades inside the TTL must
            # not replay the previous run's markers.
            try:
                trades_fp = hash(repr(trades))
            except Exception:
                trades_fp = id(trades)
            try:
                visuals_fp = hash(repr(cached_visuals))
            except Exception:
                visuals_fp = id(cached_visuals)
            chart_cache_key = (
                current_user.id, symbol.upper(), tf_minutes,
                str(date_range_start), str(date_range_end),
                or_minutes, include_52w_line, strategy, trades_fp, visuals_fp,
            )
            cached_chart = _chart_tf_cache.get(chart_cache_key)
            if cached_chart is not None:
                return await _to_thread(_sanitize_for_json, cached_chart)

            # 1D may be coarser than the native frame (ORB runs on 5m):
            # aggregate to one bar per session instead of relabelling 5m bars
            # as daily. If aggregation is impossible, let the builder infer the
            # honest native step (timeframe=None) rather than claim 1440.
            if tf_id == "1D":
                daily_candles = _daily_candles_from_native(native_candles_df)
                if daily_candles is not None:
                    candles_df = daily_candles
                    chart_timeframe = 1440
                else:
                    candles_df = native_candles_df
                    chart_timeframe = None
            else:
                df_tf = None
                # Preferred live path (kept for environments with a working
                # Upstox client); any failure falls through to the shared
                # chart-pattern provider + cached-frame fallback below.
                if date_range_start is not None and isinstance(native_candles_df, dict) is False:
                    df_tf = await _to_thread(
                        _fetch_tf_frame,
                        symbol, tf_minutes, date_range_start, date_range_end,
                    )

                if df_tf is None or df_tf.empty:
                    df_tf = await _to_thread(
                        _fallback_tf_candles, symbol.upper(), tf_id, tf_minutes
                    )

                if df_tf is None or df_tf.empty:
                    raise HTTPException(
                        status_code=503,
                        detail=f"No {tf_id} chart data available for {symbol.upper()}",
                    )
                # The provider request is padded ±2 days for context; clip the
                # frame back to the backtest window before building so ORB
                # zones/date_range cover only sessions the run actually saw.
                # Weekly/monthly bars are resampled labels that can sit outside
                # the window, so they keep the provider's own range.
                if tf_minutes < 10080:
                    df_tf = _clip_frame_to_window(df_tf, date_range_start, date_range_end)
                if df_tf is None or df_tf.empty:
                    raise HTTPException(
                        status_code=503,
                        detail=f"No {tf_id} chart data available for {symbol.upper()}",
                    )
                candles_df = df_tf
                chart_timeframe = tf_minutes
            visuals, visuals_incompatible_tf = _recompute_ema_visuals_for_tf(
                candles_df, cached_visuals, bt_config, chart_timeframe
            )
        else:
            candles_df = native_candles_df

        chart_data = await _to_thread(
            build_chart_data_for_symbol,
            symbol, candles_df, trades, or_minutes,
            include_52w_line=include_52w_line,
            visuals=visuals,
            timeframe=chart_timeframe,
        )
        built_visuals = chart_data.get('visuals')
        built_ema = (
            built_visuals.get('ema_series')
            if isinstance(built_visuals, dict) else None
        )
        if built_ema and any(
            not isinstance(s, dict) or len(s.get('data') or []) != len(chart_data['candles'])
            for s in built_ema
        ):
            chart_data['visuals'] = None
            visuals_incompatible_tf = True
        if visuals_incompatible_tf:
            chart_data['visuals_incompatible_tf'] = True
        if chart_cache_key is not None:
            _chart_tf_cache.put(chart_cache_key, chart_data)
        return await _to_thread(_sanitize_for_json, chart_data)
    except HTTPException:
        raise
    except Exception:
        # Internal failure text stays server-side (logger.exception keeps the
        # traceback, redacted by api.log_redaction where installed); the client
        # gets a stable code plus retry guidance, never str(e).
        import logging

        try:
            from api.log_redaction import redact_sensitive
        except Exception:  # pragma: no cover - redaction is optional
            redact_sensitive = str

        logging.getLogger(__name__).exception(
            "Chart data build failed for %s", redact_sensitive(symbol)
        )
        raise HTTPException(
            status_code=500,
            detail={
                "code": "chart_data_build_failed",
                "detail": (
                    f"Chart data for {symbol} could not be built. "
                    "Retry once; if it persists, choose another timeframe or symbol."
                ),
            },
        ) from None


@router.get("/results")
async def get_results(current_user=Depends(get_current_user)):
    cache = _backtest_handler.backtest_cache.get(current_user.id, {})
    return {
        'results': cache.get('results', []),
        'config': cache.get('config', {}),
    }


@router.get("/history")
async def list_history(
    limit: Optional[int] = Query(
        None, ge=1, le=HISTORY_MAX_PAGE_SIZE,
        description="Optional page size (1-500); omit to keep the full history",
    ),
    offset: int = Query(
        0, ge=0, description="Newest-first rows to skip before the page"),
    current_user=Depends(get_current_user),
):
    user_id = current_user.id
    from cache.redis_client import cache_get, cache_set
    _bh_key = f"backtest:{user_id}:history:list"
    _cached = await _to_thread(cache_get, _bh_key)
    if _cached is not None:
        result = _cached
        rows = result.get('history') if isinstance(result, dict) else result
        if isinstance(rows, list):
            result = {**result, 'history': [_build_history_response(r) for r in rows]} if isinstance(result, dict) else [_build_history_response(r) for r in rows]
    else:
        history = await _to_thread(list_backtest_history, user_id)
        result = _sanitize_for_json({'history': [_build_history_response(r) for r in history]})
        await _to_thread(cache_set, _bh_key, result, 30)
    if limit is None and offset == 0:
        return result
    # Slice the full cached/DB list rather than caching a page, so a later
    # unbounded request can never be served a truncated history.
    rows = result.get('history') if isinstance(result, dict) else result
    page = paginate_backtest_history(rows, limit=limit, offset=offset)
    return {'history': page} if isinstance(result, dict) else page


@router.get("/history/{uuid}")
async def get_backtest_details(uuid: str, current_user=Depends(get_current_user)):
    from cache.redis_client import cache_get, cache_set
    _bd_key = f"backtest:{current_user.id}:history:detail:{uuid}"
    _cached = await _to_thread(cache_get, _bd_key)
    if _cached is not None:
        return _build_history_response(_cached, details=True)
    details = await _to_thread(get_backtest_history_details, uuid, current_user.id)
    if not details:
        raise HTTPException(status_code=404, detail="Backtest not found")
    result = _sanitize_for_json(_build_history_response(details, details=True))
    await _to_thread(cache_set, _bd_key, result, 300)
    return result


@router.delete("/history/{uuid}")
async def delete_backtest(uuid: str, current_user=Depends(get_current_user)):
    success = await _to_thread(delete_backtest_history, uuid, current_user.id)
    if not success:
        raise HTTPException(status_code=404, detail="Backtest not found or could not be deleted")
    from cache.redis_client import cache_delete
    await _to_thread(cache_delete, f"backtest:{current_user.id}:history:detail:{uuid}")
    await _to_thread(cache_delete, f"backtest:detail:{uuid}")
    await _to_thread(cache_delete, f"backtest:{current_user.id}:history:list")
    return {'status': 'success'}