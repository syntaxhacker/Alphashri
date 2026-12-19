"""
Backtest API Handlers

HTTP handlers for backtest endpoints.
"""

import hashlib
import json
from datetime import datetime
from http.server import BaseHTTPRequestHandler
from typing import Dict, Any, Optional, List

from .costs import get_cost_breakdown
from .chart_data import build_chart_data_for_symbol

from api.utils import _sanitize_for_json

# Matches the 10-year daily-candle provider window; kept in one place for
# handler validation and the Pydantic request schema.
MAX_BACKTEST_DAYS = 3650


def _get_journal():
    """Return the legacy trade journal.

    Behind a seam so tests can mock it. Raises when ``trading.journal`` is not
    installed; the caller records ``journal_error`` and continues rather than
    failing the whole backtest.
    """
    from trading.journal import get_journal
    return get_journal()


def _complete_week42_candles(strategy_id: str, result: Dict) -> None:
    """Replace week-42's compact close-only candle stub with full daily OHLCV.

    Week-42 strategies intentionally returned a 30-close sparkline stub for
    their research result; chart consumers need full OHLCV across the signal
    window. The strategy already populated the daily cache, so hydrating from
    the shared cache is local and keeps the strategy's native trade schema and
    parity goldens untouched.
    """
    try:
        from .adapters.week42 import WEEK42_STRATEGY_IDS
    except Exception:
        return
    if strategy_id not in WEEK42_STRATEGY_IDS:
        return
    candles = result.get('candles') if isinstance(result, dict) else None
    if not isinstance(candles, dict):
        return
    try:
        from chart_patterns import candles as chart_candles
        from .chart_data import candles_payload_from_frame
    except Exception:
        return
    required = ('open', 'high', 'low', 'close')
    for symbol, payload in list(candles.items()):
        if (
            isinstance(payload, dict)
            and all(
                isinstance(payload.get(key), list) and len(payload.get(key)) > 0
                for key in required
            )
        ):
            continue
        try:
            frame = chart_candles.fetch_for_timeframe(str(symbol).upper(), '1D')
        except Exception:
            frame = None
        full = candles_payload_from_frame(frame)
        if full is not None:
            candles[symbol] = full

# Re-export for backward compatibility (tests import from backtest.api directly)
# The implementation lives in api/utils.py to eliminate cross-file duplication.


def build_backtest_cache_key(user_id: int, strategy_id: str, symbols: List[str],
                             params: Dict, days: int, variation_id: Optional[str] = None,
                             include_costs: Optional[bool] = None) -> str:
    """Build a deterministic cache key for a backtest run.

    ``include_costs`` is the top-level request flag (authoritative over a
    stale ``params['include_costs']``, which handle_run_backtest overwrites).
    It is normalised into the hashed params so runs differing only by that
    flag cannot collide.
    """
    params_for_key = dict(params or {})
    effective_include_costs = bool(include_costs) if include_costs is not None else bool(params_for_key.get('include_costs', True))
    params_for_key['include_costs'] = effective_include_costs
    canonical = json.dumps({
        'strategy': strategy_id,
        'symbols': sorted(symbols),
        'params': params_for_key,
        'days': days,
        'variation_id': variation_id,
        'include_costs': effective_include_costs,
    }, sort_keys=True, default=str)
    hash_hex = hashlib.md5(canonical.encode()).hexdigest()[:16]
    return f"backtest:{user_id}:{strategy_id}:{hash_hex}"


def build_backtest_inmem_cache(result: Dict) -> Dict:
    """Build the standard in-memory backtest cache dict (candles/chart_data/config/results).

    Eliminates 7-9 line duplicated dict literals between backtest/api.py (legacy handler)
    and api/backtest_routes.py (FastAPI routes + redis cache handling).
    Accepts either a run result or a cached payload (both use .get).
    """
    return {
        'candles': result.get('candles', {}),
        'chart_data': result.get('chart_data', {}),
        'config': result.get('config', {}),
        'results': result.get('results', []),
    }


def handle_get_strategies() -> Dict:
    """Handle GET /api/backtest/strategies"""
    from .strategies import list_strategies
    return {
        'strategies': list_strategies(),
        'default': 'orb',
    }


def handle_get_costs() -> Dict:
    """Handle GET /api/backtest/costs"""
    return {
        'costs': get_cost_breakdown(),
        'updated': datetime.now().isoformat(),
    }


def save_backtest_result(user_id: int, result: Dict) -> Optional[str]:
    """Save backtest result to database."""
    from db.database import SessionLocal
    from db.models import BacktestResult
    import json

    db = SessionLocal()
    try:
        strategy_id = result.get('strategy', 'unknown')
        variation_id = result.get('variation_id')
        config = result.get('config', {})
        totals = result.get('totals', {})
        results = result.get('results', [])
        chart_data = result.get('chart_data', {})
        
        # Extract name from strategy registry if possible (targeted lookup; avoids listing all).
        from .strategies import get_strategy as _get_strategy
        strategy_name = strategy_id
        _strategy_class = _get_strategy(strategy_id)
        if _strategy_class is not None:
            try:
                strategy_name = _strategy_class.get_name()
            except Exception:
                strategy_name = strategy_id

        # Real persistence values: prefer totals computed by canonical stats;
        # fall back to recomputing pooled trade-level stats from chart_data only when needed.
        import math as _math

        def _finite(value):
            if value is None:
                return None
            try:
                out = float(value)
            except (TypeError, ValueError):
                return None
            return out if _math.isfinite(out) else None

        totals_eff = dict(totals) if isinstance(totals, dict) else {}
        _params = config.get('params', {}) if isinstance(config, dict) else {}
        _include_costs = bool((_params or {}).get('include_costs', result.get('include_costs', True)))

        _net_pnl_pct = _finite(totals_eff.get('net_pnl_pct', totals_eff.get('total_pnl_pct')))
        _sharpe = _finite(totals_eff.get('sharpe_ratio'))
        _maxdd_pct = _finite(totals_eff.get('max_drawdown_pct'))
        if _maxdd_pct is None and isinstance(totals_eff.get('max_drawdown'), dict):
            _maxdd_pct = _finite(totals_eff['max_drawdown'].get('pct'))

        _stats = None
        _needs_stats = (
            _net_pnl_pct is None
            or _sharpe is None
            or _maxdd_pct is None
            or 'max_drawdown' not in totals_eff
        )
        if _needs_stats and isinstance(chart_data, dict):
            _pooled: List[Dict] = []
            for _data in chart_data.values():
                if isinstance(_data, dict):
                    _pooled.extend(_data.get('trades') or [])
            if _pooled:
                from .stats import compute_stats
                _stats = compute_stats(_pooled, include_costs=_include_costs)

        if _net_pnl_pct is None and _stats is not None:
            _net_pnl_pct = _finite(_stats.get('net_pnl_pct'))
        if _net_pnl_pct is None:
            _net_pnl_pct = 0.0

        if _sharpe is None and _stats is not None:
            _sharpe = _finite(_stats.get('sharpe_ratio'))

        if _maxdd_pct is None and _stats is not None:
            _maxdd_pct = _finite(_stats['max_drawdown'].get('pct'))

        if _stats is not None:
            totals_eff.setdefault('net_pnl_pct', _net_pnl_pct)
            if totals_eff.get('net_pnl_pct') is None:
                totals_eff['net_pnl_pct'] = _net_pnl_pct
            if totals_eff.get('sharpe_ratio') is None and _sharpe is not None:
                totals_eff['sharpe_ratio'] = _sharpe
            if totals_eff.get('max_drawdown_pct') is None and _maxdd_pct is not None:
                totals_eff['max_drawdown_pct'] = _maxdd_pct
            if 'max_drawdown' not in totals_eff:
                totals_eff['max_drawdown'] = _stats['max_drawdown']

        backtest = BacktestResult(
            user_id=user_id,
            strategy_id=strategy_id,
            strategy_name=strategy_name,
            variation_id=variation_id,
            parameters=json.dumps({**config.get('params', {}), 'days': config.get('days', 90)}),
            symbols=json.dumps(config.get('symbols', [])),
            total_pnl=totals_eff.get('net_pnl', totals.get('net_pnl', 0.0) if isinstance(totals, dict) else 0.0),
            total_pnl_pct=_net_pnl_pct,
            win_rate=totals_eff.get('win_rate', 0.0),
            total_trades=totals_eff.get('trades', 0),
            sharpe_ratio=_sharpe,
            max_drawdown_pct=_maxdd_pct,
            results_json=json.dumps(results),
            totals_json=json.dumps(totals_eff),
            chart_data_json=json.dumps(chart_data)
        )
        db.add(backtest)
        db.commit()
        db.refresh(backtest)
        return backtest.uuid
    except Exception as e:
        print(f"Error saving backtest: {e}")
        db.rollback()
        return None
    finally:
        db.close()


def list_backtest_history(user_id: int) -> List[Dict]:
    """List backtest history for a user."""
    from db.database import SessionLocal
    from db.models import BacktestResult

    db = SessionLocal()
    try:
        history = db.query(BacktestResult).filter(BacktestResult.user_id == user_id).order_by(BacktestResult.created_at.desc()).all()
        return [b.to_dict() for b in history]
    finally:
        db.close()


def get_backtest_history_details(uuid: str, user_id: int) -> Optional[Dict]:
    """Get full details of a saved backtest owned by ``user_id``."""
    from db.database import SessionLocal
    from db.models import BacktestResult

    db = SessionLocal()
    try:
        backtest = db.query(BacktestResult).filter(
            BacktestResult.uuid == uuid, BacktestResult.user_id == user_id
        ).first()
        if backtest:
            return backtest.to_dict(include_details=True)
        return None
    finally:
        db.close()


def delete_backtest_history(uuid: str, user_id: int) -> bool:
    """Delete a saved backtest owned by ``user_id``."""
    from db.database import SessionLocal
    from db.models import BacktestResult

    db = SessionLocal()
    try:
        backtest = db.query(BacktestResult).filter(
            BacktestResult.uuid == uuid, BacktestResult.user_id == user_id
        ).first()
        if backtest:
            db.delete(backtest)
            db.commit()
            return True
        return False
    except Exception:
        db.rollback()
        return False
    finally:
        db.close()


def handle_run_backtest(body: Dict, progress_state: Dict = None) -> Dict:
    """
    Handle POST /api/backtest/run

    Args:
        body: Request body with strategy, symbols, params, days
        progress_state: Optional dict to store progress (for async polling)

    Returns:
        Backtest results
    """
    strategy_id = body.get('strategy', 'orb')
    symbols = body.get('symbols', [])
    params = body.get('params', {})
    days = body.get('days', 90)
    include_costs = body.get('include_costs', True)
    log_to_journal = body.get('log_to_journal', False)
    # Every successful backtest is persisted to history. ``save_to_history`` is
    # still accepted in request bodies for backwards compatibility but no longer
    # gates persistence.
    user_id = body.get('user_id', 1)  # Default to admin user for now
    variation_id = body.get('variation_id')

    params['include_costs'] = include_costs

    # Validate days at handler level (route model enforces 1..MAX_BACKTEST_DAYS
    # for HTTP, but the legacy handler/direct callers bypass it; mirrors
    # walkforward_api._parse_body). Integral floats are accepted as ints.
    if isinstance(days, bool) or not isinstance(days, int):
        if isinstance(days, float) and float(days).is_integer():
            days = int(days)
        else:
            return {'error': f'days must be between 1 and {MAX_BACKTEST_DAYS}'}
    if days < 1 or days > MAX_BACKTEST_DAYS:
        return {'error': f'days must be between 1 and {MAX_BACKTEST_DAYS}'}

    # Dedupe symbols preserving order (mirrors walkforward_api._parse_body):
    # results/chart_data are symbol-keyed, so duplicates otherwise produce
    # two result entries but only one pooled totals contribution.
    if isinstance(symbols, list):
        symbols = list(dict.fromkeys(symbols))

    # Mirror walkforward_api.MAX_SYMBOLS: bound symbols before any fetch so
    # direct/HTTP callers cannot amplify per-symbol upstream calls unbounded.
    if isinstance(symbols, list) and len(symbols) > 100:
        return {'error': 'Too many symbols (max 100)'}

    # Validate
    if not symbols:
        return {'error': 'No symbols provided'}

    # Get strategy
    from .strategies import get_strategy
    strategy_class = get_strategy(strategy_id)
    if not strategy_class:
        return {'error': f'Unknown strategy: {strategy_id}'}

    # Timeframe guards (before dispatch):
    # - a daily timeframe requested for an intraday-only strategy skips every
    #   symbol loudly (aggregated skipped shape) instead of silently
    #   producing a 0-trade success;
    # - a garbage timeframe for a daily strategy (which ignores cadence by
    #   design, e.g. week42 full-history) is rejected here, while any valid
    #   enum/numeric timeframe is accepted and ignored by that strategy.
    _tf = params.get('timeframe') if isinstance(params, dict) else None
    if _tf is not None:
        if isinstance(_tf, bool):
            return {'error': 'Invalid parameters', 'details': [f'Invalid timeframe: {_tf!r}']}
        _tf_token = str(_tf).strip().lower() if not isinstance(_tf, bool) else ''
        if _tf_token in {'1d', '1day', '1440', 'daily', 'd'} and strategy_id in {'orb', 'sr_breakout', 'ema_cross', 'smc'}:
            _skipped_tf = [{'symbol': s, 'error': f"daily timeframe {_tf!r} is not supported for intraday strategy {strategy_id!r}"} for s in symbols]
            _detail_tf = "; ".join(f"{s.get('symbol')}: {s.get('error')}" for s in _skipped_tf)
            return {'error': f'Backtest failed for all symbols: {_detail_tf}',
                    'skipped_stocks': _skipped_tf}
        _daily_strategy_ids = {'52w_chaser', '52w_target', 'accum_breakout', 'accum_adx_gated', 'gap_and_go', 'high52w_vol', 'failed_breakdown', 'ema_stack', 'ema_stack_nogate', 'adx_breakout', 'adx_breakout_nogate', 'rsi_thrust', 'base_20d', 'base_52w', 'pattern_trade'}
        if strategy_id in _daily_strategy_ids:
            _valid_tf_tokens = {'1m', '3m', '5m', '6m', '10m', '15m', '30m', '60m', '1h', '2h', '3h', '4h', '1d', '1w', '1y', '1min', '5min', '10min', '15min', '30min', '60min', '1minute', '5minute', '10minute', '15minute', '30minute', '60minute', '1440m', '1440min', '1440minute', '1day', 'daily', 'd'}
            _tf_valid = (
                (isinstance(_tf, (int, float)) and not isinstance(_tf, bool) and float(_tf).is_integer() and _tf > 0)
                or (isinstance(_tf, str) and (_tf_token in _valid_tf_tokens or (_tf_token.isdigit() and int(_tf_token) > 0)))
            )
            if not _tf_valid:
                return {'error': 'Invalid parameters', 'details': [f'Invalid timeframe: {_tf!r}']}

    # Validate params (some validate_params cast with int()/float() and raise
    # on non-numeric strings, e.g. ema_cross timeframe='5minute'; mirror
    # walkforward_api's wrap so that is an error dict, not an unhandled 500).
    strategy = strategy_class()
    try:
        errors = strategy.validate_params(params)
    except (TypeError, ValueError) as e:
        return {'error': 'Invalid parameters', 'details': [str(e)]}
    if errors:
        return {'error': 'Invalid parameters', 'details': errors}

    # Progress callback
    def progress_callback(current, total, message):
        if progress_state is not None:
            progress_state['current'] = current
            progress_state['total'] = total
            progress_state['message'] = message
            progress_state['updated'] = datetime.now().isoformat()

    # Run backtest
    try:
        # Server requests must not fork a process Pool (nested spawn hangs under
        # uvicorn --reload); run symbols sequentially in this worker thread.
        from .strategies.base import PROCESS_POOL_ENABLED
        token = PROCESS_POOL_ENABLED.set(False)
        try:
            result = strategy.run(symbols, days, params, progress_callback)
        finally:
            PROCESS_POOL_ENABLED.reset(token)
        _complete_week42_candles(strategy_id, result)
        # All-symbols-failed must surface as an aggregated error (routes turn
        # 'error' into HTTP 400), not a success-shaped 0-trade payload.
        # Partial failures keep the existing skipped_stocks success shape.
        _skipped = result.get('skipped_stocks') or []
        if symbols and len(_skipped) >= len(symbols):
            _detail = "; ".join(
                f"{s.get('symbol')}: {s.get('error')}" for s in _skipped if isinstance(s, dict))
            return {'error': f'Backtest failed for all symbols: {_detail}',
                    'skipped_stocks': _skipped}
        result['strategy'] = strategy_id
        result['variation_id'] = variation_id
        # Promote canonical stats (incl. edge) to top-level for legacy-path
        # callers; FastAPI routes' _base_backtest_response does the same and
        # strips the embedded totals copy there. Totals keep their stats too.
        if 'stats' not in result and isinstance(result.get('totals'), dict) and isinstance(result['totals'].get('stats'), dict):
            result['stats'] = result['totals']['stats']

        # Optionally log trades to journal
        if log_to_journal and result.get('chart_data'):
            total_logged = 0
            try:
                journal = _get_journal()
                for symbol, data in result['chart_data'].items():
                    if data.get('trades'):
                        count = journal.log_backtest_trades(
                            symbol=symbol,
                            trades=data['trades'],
                            strategy_name=strategy_id
                        )
                        total_logged += count

                result['journal_logged'] = total_logged
            except Exception as e:
                result['journal_error'] = str(e)

        # Persist every successful backtest to history.
        saved_uuid = save_backtest_result(user_id, result)
        if saved_uuid:
            result['saved_uuid'] = saved_uuid

        return _sanitize_for_json(result)
    except Exception:
        # Generic failures stay server-side: logger.exception keeps the
        # traceback in logs (subject to api.log_redaction handler filters),
        # the caller gets a generic message — never str(e), which leaks
        # internal detail onto the wire via the route's 400 conversion.
        # ``except Exception`` still lets KeyboardInterrupt/SystemExit
        # (BaseException) propagate. Logging/redaction imports stay local
        # so this branch is the only hunk in this file.
        import logging

        from api.log_redaction import redact_sensitive

        logging.getLogger(__name__).exception(
            "Backtest execution failed (strategy=%s)",
            redact_sensitive(strategy_id),
        )
        return {'error': 'Backtest execution failed'}


def handle_get_chart_data(symbol: str, backtest_cache: Dict) -> Dict:
    """
    Handle GET /api/backtest/chart/{symbol}

    Args:
        symbol: Stock symbol
        backtest_cache: Cache containing candles and trades from last run

    Returns:
        Chart data for the symbol
    """
    if symbol not in backtest_cache.get('candles', {}):
        return {'error': f'No chart data for {symbol}. Run backtest first.'}

    if symbol not in backtest_cache.get('chart_data', {}):
        return {'error': f'No trade data for {symbol}'}

    try:
        candles_df = backtest_cache['candles'][symbol]
        trades = backtest_cache['chart_data'][symbol]['trades']
        _cfg_params = backtest_cache.get('config', {}).get('params', {}) or {}
        or_minutes = _cfg_params.get('or_minutes', 45)
        _tf = _cfg_params.get('timeframe')
        if _tf is not None:
            chart_data = build_chart_data_for_symbol(symbol, candles_df, trades, or_minutes, timeframe=_tf)
        else:
            chart_data = build_chart_data_for_symbol(symbol, candles_df, trades, or_minutes)
        return _sanitize_for_json(chart_data)
    except Exception as e:
        return {'error': str(e)}


def register_backtest_routes(handler_class, backtest_cache: Dict, progress_state: Dict):
    """
    Register backtest routes with the HTTP handler.

    Usage:
        class MyHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                if parsed.path.startswith('/api/backtest'):
                    handle_backtest_request(self, 'GET', ...)
    """
    # Routes are handled in api_server.py
    pass


class BacktestRequestHandler:
    """Helper class to handle backtest requests."""

    def __init__(self):
        self.backtest_cache = {}  # Stores candles, chart_data, config
        self.progress_state = {
            'current': 0,
            'total': 0,
            'message': '',
            'updated': None,
            'running': False,
        }

    def reset_progress(self, total: int = 0) -> None:
        """Set progress state for start of a run (shared to DRY with api/backtest_routes.py)."""
        self.progress_state['running'] = True
        self.progress_state['current'] = 0
        self.progress_state['total'] = total
        self.progress_state['message'] = 'Starting...'

    def set_progress_done(self) -> None:
        """Mark progress as not running (shared)."""
        self.progress_state['running'] = False

    def apply_result_to_cache(self, result: Dict, user_id: int = 1) -> None:
        """If no error, set the in-mem cache from result using the shared builder."""
        if 'error' not in result:
            self.backtest_cache[user_id] = build_backtest_inmem_cache(result)

    def handle_request(self, method: str, path: str, query_params: Dict, body: Optional[Dict] = None) -> Dict:
        """
        Handle a backtest API request.

        Args:
            method: HTTP method (GET, POST)
            path: Request path
            query_params: Query parameters
            body: Request body (for POST)

        Returns:
            Response dict
        """
        parsed_path = path.rstrip('/')

        # GET /api/backtest/strategies
        if method == 'GET' and parsed_path == '/api/backtest/strategies':
            return handle_get_strategies()

        # GET /api/backtest/costs
        if method == 'GET' and parsed_path == '/api/backtest/costs':
            return handle_get_costs()

        # GET /api/backtest/progress
        if method == 'GET' and parsed_path == '/api/backtest/progress':
            return self.progress_state

        # POST /api/backtest/run
        if method == 'POST' and parsed_path == '/api/backtest/run':
            self.reset_progress(len(body.get('symbols', [])))

            result = handle_run_backtest(body, self.progress_state)
            user_id = body.get('user_id', 1)

            # Cache the result for chart data requests
            self.apply_result_to_cache(result, user_id)

            self.set_progress_done()
            return result

        # GET /api/backtest/chart/{symbol}
        if method == 'GET' and parsed_path.startswith('/api/backtest/chart/'):
            symbol = parsed_path.split('/')[-1]
            user_id = int(query_params.get('user_id', 1)) if query_params else 1
            return handle_get_chart_data(symbol, self.backtest_cache.get(user_id, {}))

        # GET /api/backtest/results
        if method == 'GET' and parsed_path == '/api/backtest/results':
            user_id = int(query_params.get('user_id', 1)) if query_params else 1
            cache = self.backtest_cache.get(user_id, {})
            return {
                'results': cache.get('results', []),
                'config': cache.get('config', {}),
            }

        return {'error': 'Not found', 'path': path}
