"""
Backtest API — routes for running, viewing, and managing backtests.
"""

from typing import Optional, Dict, Any, List
from collections import OrderedDict
import asyncio
import time

from fastapi import APIRouter, Query, HTTPException, Depends
from pydantic import BaseModel, Field

from api.screener import _sanitize_for_json
from api.auth import get_current_user
from api.upstox_token import get_upstox_token

router = APIRouter(prefix="/api/backtest", tags=["backtest"])

from backtest.api import (
    BacktestRequestHandler, handle_get_strategies, handle_get_costs, handle_run_backtest,
    list_backtest_history, get_backtest_history_details, delete_backtest_history,
    build_backtest_inmem_cache, save_backtest_result,
)
from backtest.walkforward_api import (
    handle_run_walkforward, build_walkforward_cache_key, build_walkforward_inmem_cache,
)

_backtest_handler = BacktestRequestHandler()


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


class BacktestRunRequest(BaseModel):
    strategy: str = 'orb'
    variation_id: Optional[str] = None
    symbols: List[str]
    params: Dict[str, Any] = {}
    days: int = Field(default=90, ge=1, le=365)
    include_costs: bool = True
    save_to_history: bool = False
    log_to_journal: bool = False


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
    result = await asyncio.to_thread(handle_get_strategies)
    _strategies_cache = result
    _strategies_cache_expires_at = now + 60
    return result


@router.get("/costs")
async def get_costs():
    return handle_get_costs()


@router.get("/progress")
async def get_progress(current_user=Depends(get_current_user)):
    return _backtest_handler.progress_state


@router.post("/run")
async def run_backtest(
    request: BacktestRunRequest,
    include_chart_data: bool = Query(False, description="Include candle/chart data in response (default: False for smaller responses)"),
    current_user=Depends(get_current_user),
):
    import config as app_config
    from api.upstox_token import get_upstox_token

    # Read-only analytics token is the only credential; no order scope.
    get_upstox_token()

    from cache.redis_client import cache_get, cache_set, is_cache_available
    from backtest.api import build_backtest_cache_key

    body = request.model_dump()
    user_id = body['user_id'] = current_user.id

    cache_key = build_backtest_cache_key(
        user_id=user_id,
        strategy_id=body.get('strategy', 'orb'),
        symbols=body.get('symbols', []),
        params=body.get('params', {}),
        days=body.get('days', 90),
        variation_id=body.get('variation_id'),
        include_costs=body.get('include_costs', True),
    )

    # Sync Redis (get + JSON/gzip deserialize of a large payload) must not
    # run on the event loop; is_cache_available() is a cheap flag read.
    cached = await asyncio.to_thread(cache_get, cache_key) if is_cache_available() else None
    if cached is not None:
        _backtest_handler.backtest_cache[user_id] = build_backtest_inmem_cache(cached)
        _backtest_handler.set_progress_done()
        response = _base_backtest_response(cached)
        response['from_cache'] = True
        # A cache hit is still a user-initiated backtest run: persist a fresh
        # history row for this run and invalidate the history-list cache.
        saved_uuid = await asyncio.to_thread(save_backtest_result, user_id, cached)
        response['saved_uuid'] = saved_uuid
        if saved_uuid:
            from cache.redis_client import cache_delete_pattern
            await asyncio.to_thread(cache_delete_pattern, f"backtest:{user_id}:history:list")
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
                full_chart_data = await asyncio.to_thread(
                    _build_full_chart_data,
                    candles, chart_data_raw, or_minutes, include_52w_line,
                    timeframe=timeframe,
                )
                _formatted_chart_cache.put(chart_cache_key, full_chart_data)
            response['chart_data'] = full_chart_data
        return await asyncio.to_thread(_sanitize_for_json, response)

    _backtest_handler.reset_progress(len(body.get('symbols', [])))

    result = await asyncio.to_thread(handle_run_backtest, body, _backtest_handler.progress_state)

    # Surface run failures instead of returning a 200 with an all-null payload
    # (which left the UI stuck in the running state).
    if isinstance(result, dict) and result.get('error'):
        detail = result['error']
        details = result.get('details')
        if details:
            # Handler `details` is a list of messages; join cleanly (mirrors
            # walkforward_api's invalid-params join) instead of rendering
            # the Python list repr into the wire string. A single string
            # keeps the previous pass-through rendering.
            if isinstance(details, (list, tuple)):
                detail = f"{detail}: {'; '.join(str(d) for d in details)}"
            else:
                detail = f"{detail}: {details}"
        _backtest_handler.set_progress_done()
        raise HTTPException(status_code=400, detail=detail)

    _backtest_handler.apply_result_to_cache(result, user_id)

    if 'error' not in result:
        totals = result.get('totals', {})
        has_trades = totals.get('trades', 0) > 0

        if is_cache_available() and has_trades:
            cache_data = _base_backtest_response(result)
            cache_data['candles'] = result.get('candles', {})
            cache_data['chart_data'] = result.get('chart_data', {})
            # Serialize (JSON+gzip of candles) off the event loop.
            await asyncio.to_thread(cache_set, cache_key, cache_data, ttl=86400)

        if result.get('saved_uuid'):
            from cache.redis_client import cache_delete_pattern
            await asyncio.to_thread(cache_delete_pattern, f"backtest:{user_id}:history:list")

    _backtest_handler.set_progress_done()

    response = _base_backtest_response(result)

    if include_chart_data:
        candles = result.get('candles', {})
        chart_data_raw = result.get('chart_data', {})
        or_minutes = result.get('config', {}).get('params', {}).get('or_minutes', 45)
        include_52w_line = result.get('strategy', '') == '52w_chaser'

        response['candles'] = candles
        # Chart building is per-symbol CPU work; keep it off the loop.
        response['chart_data'] = await asyncio.to_thread(
            _build_full_chart_data,
            candles, chart_data_raw, or_minutes, include_52w_line,
            timeframe=(result.get('config', {}).get('params', {}) or {}).get('timeframe'),
        )

    return await asyncio.to_thread(_sanitize_for_json, response)


@router.post("/walkforward")
async def run_walkforward(
    request: WalkForwardRequest,
    current_user=Depends(get_current_user),
):
    # Read-only analytics token is the only credential; no order scope.
    get_upstox_token()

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
        warmup_bars=body.get('warmup_bars'), warmup_days=body.get('warmup_days'),
        include_costs=body.get('include_costs', True),
        score=body.get('score', 'net_pnl'),
        variation_id=body.get('variation_id'),
    )

    cached = await asyncio.to_thread(cache_get, cache_key) if is_cache_available() else None
    if cached is not None:
        _backtest_handler.backtest_cache[f'walkforward:{user_id}'] = build_walkforward_inmem_cache(cached)
        _backtest_handler.set_progress_done()
        response = await asyncio.to_thread(_sanitize_for_json, cached)
        response['from_cache'] = True
        return response

    _backtest_handler.reset_progress(len(body.get('symbols', [])))
    try:
        result = await asyncio.to_thread(handle_run_walkforward, body, _backtest_handler.progress_state)
    except ValueError as e:
        _backtest_handler.set_progress_done()
        raise HTTPException(status_code=400, detail=str(e))

    _backtest_handler.backtest_cache[f'walkforward:{user_id}'] = build_walkforward_inmem_cache(result)

    if is_cache_available() and result.get('totals', {}).get('oos_trades', 0) > 0:
        await asyncio.to_thread(cache_set, cache_key, result, ttl=86400)

    _backtest_handler.set_progress_done()
    return await asyncio.to_thread(_sanitize_for_json, result)


@router.get("/chart/{symbol}")
async def get_chart_data(
    symbol: str,
    tf: Optional[str] = Query(None, description="Timeframe: 1,5,15,30,60,240,1440,10080,43200 (minutes)"),
    current_user=Depends(get_current_user),
):
    import pandas as pd
    from datetime import datetime, timedelta
    import config as app_config
    from backtest.chart_data import build_chart_data_for_symbol

    cache = _backtest_handler.backtest_cache.get(current_user.id, {})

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
        strategy = bt_config.get('strategy', '')

        include_52w_line = strategy == '52w_chaser'
        chart_cache_key = None

        if tf is not None:
            tf_minutes = int(tf)

            if isinstance(native_candles_df, dict):
                dates = native_candles_df.get('index', [])
                if not dates:
                    candles_df = native_candles_df
                    date_range_start = None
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

            if date_range_start is not None:
                from_date = (date_range_start - timedelta(days=2)).strftime('%Y-%m-%d')
                to_date = (date_range_end + timedelta(days=2)).strftime('%Y-%m-%d')

                sym = symbol.upper()
                # Intraday vs historical depends on the calendar day, so it is
                # part of the key (a cached intraday frame must not be served
                # after midnight for the same date range).
                use_intraday = (
                    tf_minutes <= 60
                    and date_range_end.date() == datetime.now(app_config.IST).date()
                )
                chart_cache_key = (
                    current_user.id, sym, tf_minutes, from_date, to_date,
                    use_intraday, or_minutes, include_52w_line,
                )
                cached_chart = _chart_tf_cache.get(chart_cache_key)
                if cached_chart is not None:
                    return _sanitize_for_json(cached_chart)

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

                tf_map = {1: ('minutes', 1), 5: ('minutes', 5), 15: ('minutes', 15), 30: ('minutes', 30), 60: ('hours', 1), 240: ('hours', 4), 1440: ('days', 1), 10080: ('weeks', 1), 43200: ('months', 1)}
                unit, interval = tf_map.get(tf_minutes, ('minutes', 1))

                if use_intraday:
                    df_tf = upstox_api.fetch_intraday_data_v3(sym, interval=str(interval))
                else:
                    df_tf = upstox_api.fetch_historical_data_v3(
                        sym, unit=unit, interval=interval,
                        to_date=to_date, from_date=from_date,
                    )

                if df_tf is not None and not df_tf.empty:
                    if df_tf.index.tz is not None:
                        df_tf.index = df_tf.index.tz_convert(app_config.IST).tz_localize(None)
                    candles_df = df_tf
                else:
                    candles_df = native_candles_df
            else:
                candles_df = native_candles_df
        else:
            candles_df = native_candles_df

        chart_data = build_chart_data_for_symbol(
            symbol, candles_df, trades, or_minutes,
            include_52w_line=include_52w_line,
            visuals=cached_visuals,
            timeframe=(int(tf) if tf is not None else (bt_config.get('params', {}) or {}).get('timeframe')),
        )
        if chart_cache_key is not None:
            _chart_tf_cache.put(chart_cache_key, chart_data)
        return _sanitize_for_json(chart_data)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/results")
async def get_results(current_user=Depends(get_current_user)):
    cache = _backtest_handler.backtest_cache.get(current_user.id, {})
    return {
        'results': cache.get('results', []),
        'config': cache.get('config', {}),
    }


@router.get("/history")
async def list_history(current_user=Depends(get_current_user)):
    user_id = current_user.id
    from cache.redis_client import cache_get, cache_set
    _bh_key = f"backtest:{user_id}:history:list"
    _cached = await asyncio.to_thread(cache_get, _bh_key)
    if _cached is not None:
        return _cached
    history = await asyncio.to_thread(list_backtest_history, user_id)
    result = _sanitize_for_json({'history': history})
    await asyncio.to_thread(cache_set, _bh_key, result, 30)
    return result


@router.get("/history/{uuid}")
async def get_backtest_details(uuid: str, current_user=Depends(get_current_user)):
    from cache.redis_client import cache_get, cache_set
    _bd_key = f"backtest:{current_user.id}:history:detail:{uuid}"
    _cached = await asyncio.to_thread(cache_get, _bd_key)
    if _cached is not None:
        return _cached
    details = await asyncio.to_thread(get_backtest_history_details, uuid, current_user.id)
    if not details:
        raise HTTPException(status_code=404, detail="Backtest not found")
    result = _sanitize_for_json(details)
    await asyncio.to_thread(cache_set, _bd_key, result, 300)
    return result


@router.delete("/history/{uuid}")
async def delete_backtest(uuid: str, current_user=Depends(get_current_user)):
    success = await asyncio.to_thread(delete_backtest_history, uuid, current_user.id)
    if not success:
        raise HTTPException(status_code=404, detail="Backtest not found or could not be deleted")
    from cache.redis_client import cache_delete
    await asyncio.to_thread(cache_delete, f"backtest:{current_user.id}:history:detail:{uuid}")
    await asyncio.to_thread(cache_delete, f"backtest:detail:{uuid}")
    await asyncio.to_thread(cache_delete, f"backtest:{current_user.id}:history:list")
    return {'status': 'success'}
