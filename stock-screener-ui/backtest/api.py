"""
Backtest API Handlers

HTTP handlers for backtest endpoints.
"""

import hashlib
import json
import math
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler
from typing import Dict, Any, Optional, List

from .adapters import INTRADAY_ONLY_IDS
from .costs import calculate_trading_costs, get_cost_breakdown
from .chart_data import build_chart_data_for_symbol

from api.utils import _sanitize_for_json

# Standing default and cap: maximum available Upstox history up to 6 years
# (2190 days); kept in one place for handler validation and the Pydantic
# request schema.
MAX_BACKTEST_DAYS = 2190


def _nonfinite_number_errors(value: Any, path: str) -> List[str]:
    """Field-path messages for non-finite numbers nested in a request value.

    JSON's ``Infinity``/``-Infinity``/``NaN`` extensions (and overflow
    literals like ``1e999``) parse to non-finite floats, which no strategy can
    consume: ``int()`` raises ``OverflowError`` and arithmetic silently
    poisons every indicator downstream. Walks dicts/lists iteratively (no
    recursion limit), follows JSON-encoded string params (``pattern_rules``)
    so embedded non-finite numbers are caught too, and flags strings that
    parse as a non-finite number so a later ``float()`` cannot resurrect one.
    Ordinary strings (symbols, pattern ids) are left untouched.
    """
    errors: List[str] = []
    stack: List[Any] = [(path, value)]
    # id -> object keeps visited containers alive, so an id cannot be reused
    # by a later parsed container and mistaken for a cycle.
    seen: Dict[int, Any] = {}
    while stack:
        current_path, current = stack.pop()
        if isinstance(current, dict):
            if id(current) in seen:
                continue
            seen[id(current)] = current
            stack.extend((f"{current_path}.{k}", v) for k, v in current.items())
        elif isinstance(current, (list, tuple, set, frozenset)):
            if id(current) in seen:
                continue
            seen[id(current)] = current
            stack.extend(
                (f"{current_path}[{i}]", v) for i, v in enumerate(current)
            )
        elif isinstance(current, bool) or current is None:
            continue
        elif isinstance(current, float):
            if not math.isfinite(current):
                errors.append(
                    f"{current_path} must be a finite number, got {current!r}")
        elif isinstance(current, int):
            continue
        elif isinstance(current, str):
            text = current.strip()
            try:
                number = float(text)
            except (TypeError, ValueError):
                number = None
            if number is not None:
                if not math.isfinite(number):
                    errors.append(
                        f"{current_path} must be a finite number, got {current!r}")
                continue
            if text.startswith(('[', '{')):
                try:
                    parsed = json.loads(text)
                except (TypeError, ValueError):
                    parsed = None
                if isinstance(parsed, (dict, list)):
                    stack.append((current_path, parsed))
        else:
            # numpy scalars / Decimal and other numeric wrappers.
            try:
                number = float(current)
            except (TypeError, ValueError, OverflowError):
                continue
            if not math.isfinite(number):
                errors.append(
                    f"{current_path} must be a finite number, got {current!r}")
    return errors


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
        # Chart consumers (/chart) read the strategy from the cache root, the
        # same place /run's cache-hit path does; the standard config dict only
        # carries {symbols, days, params}.
        'strategy': result.get('strategy', ''),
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


# Bound saved chart/candle payloads so a long multi-symbol run cannot grow the
# history table without limit. Trimming keeps the most recent bars (and never
# invents prices or trades); a symbol dropped by the byte budget still keeps its
# full trade rows in results_json.
HISTORY_CANDLE_BAR_CAP = 2000
HISTORY_PAYLOAD_BYTE_CAP = 4 * 1024 * 1024


def _bound_candle_payload(payload: Any, cap: int = HISTORY_CANDLE_BAR_CAP) -> Any:
    if not isinstance(payload, dict):
        return payload
    n = len(payload.get('index') or [])
    if n <= cap:
        return payload
    return {
        key: value[-cap:] if isinstance(value, list) and len(value) == n else value
        for key, value in payload.items()
    }


def _bound_candles_map(candles: Dict, cap: int = HISTORY_CANDLE_BAR_CAP) -> Dict:
    if not isinstance(candles, dict):
        return {}
    return {symbol: _bound_candle_payload(payload, cap) for symbol, payload in candles.items()}


def _bound_built_chart_payload(payload: Dict, cap: int = HISTORY_CANDLE_BAR_CAP) -> Dict:
    out = dict(payload)
    candles = out.get('candles')
    if isinstance(candles, list) and len(candles) > cap:
        out['candles'] = candles[-cap:]
        rsi = out.get('rsi')
        if isinstance(rsi, dict) and isinstance(rsi.get('data'), list):
            out['rsi'] = {**rsi, 'data': rsi['data'][-cap:]}
    return out


def _bounded_json(value: Any, max_bytes: int = HISTORY_PAYLOAD_BYTE_CAP) -> str:
    text = json.dumps(value, default=str, ensure_ascii=False)
    if len(text) <= max_bytes or not isinstance(value, dict):
        return text
    keys = list(value.keys())
    while keys:
        text = json.dumps({k: value[k] for k in keys}, default=str, ensure_ascii=False)
        if len(text) <= max_bytes:
            return text
        keys.pop()
    return '{}'


def _build_history_chart_data(candles: Dict, chart_data_raw: Dict, params: Dict,
                              strategy_id: str) -> Dict:
    """Build SymbolChartData for every symbol with saved candles + raw trades."""
    from backtest.chart_data import build_chart_data_for_symbol

    built: Dict = {}
    or_minutes = (params or {}).get('or_minutes', 45)
    timeframe = (params or {}).get('timeframe')
    include_52w_line = strategy_id == '52w_chaser'
    for symbol, raw in (chart_data_raw or {}).items():
        candles_for_symbol = (candles or {}).get(symbol)
        trades = raw.get('trades') if isinstance(raw, dict) else None
        if candles_for_symbol is None or not trades:
            continue
        try:
            built[symbol] = _bound_built_chart_payload(build_chart_data_for_symbol(
                symbol, candles_for_symbol, trades, or_minutes,
                include_52w_line=include_52w_line,
                visuals=raw.get('visuals'),
                timeframe=timeframe,
            ))
        except Exception:
            # One unbuildable symbol must not discard the rest of the run.
            continue
    return built


def reconstruct_history_chart_data(details: Dict) -> Dict:
    """Return built chart_data for a saved detail dict, rebuilding from saved candles when needed."""
    if not isinstance(details, dict):
        return {}
    candles = details.get('candles') or {}
    raw_chart = details.get('raw_chart_data') or details.get('chart_data') or {}
    built = details.get('built_chart_data') or {}
    if built and candles:
        return built
    if isinstance(raw_chart, dict) and any(
        isinstance(v, dict) and v.get('trades') for v in raw_chart.values()
    ):
        cfg = details.get('config') or {}
        rebuilt = _build_history_chart_data(
            candles, raw_chart, cfg.get('params') or {},
            details.get('strategy') or details.get('strategy_id') or '',
        )
        if rebuilt:
            return rebuilt
    return built or raw_chart


def get_latest_history_details_for_symbol(user_id: int, symbol: str, max_rows: int = 20) -> Optional[Dict]:
    """Newest saved detail containing ``symbol`` with persisted candles and trades."""
    from db.database import SessionLocal
    from db.models import BacktestResult

    target = str(symbol).upper()
    db = SessionLocal()
    try:
        rows = db.query(BacktestResult).filter(
            BacktestResult.user_id == user_id
        ).order_by(BacktestResult.created_at.desc()).limit(max_rows).all()
        for row in rows:
            try:
                symbols = json.loads(row.symbols or '[]')
            except (TypeError, ValueError):
                symbols = []
            if target not in [str(s).upper() for s in symbols]:
                continue
            details = row.to_dict(include_details=True)
            raw = details.get('raw_chart_data') or details.get('chart_data') or {}
            has_trades = bool(
                (isinstance(raw, dict) and (raw.get(target) or {}).get('trades'))
                or any(
                    r.get('symbol', '').upper() == target and r.get('trade_list')
                    for r in (details.get('results') or [])
                    if isinstance(r, dict)
                )
            )
            candles = details.get('candles') or {}
            if candles.get(target) and has_trades:
                return details
        return None
    finally:
        db.close()


def save_backtest_result(user_id: int, result: Dict) -> Optional[str]:
    """Save backtest result to database."""
    from db.database import SessionLocal
    from db.models import BacktestResult
    import json

    db = SessionLocal()
    try:
        strategy_id = result.get('strategy', 'unknown')
        variation_id = result.get('variation_id')
        config = result.get('config') or {}
        totals = result.get('totals') or {}
        results = result.get('results') or []
        chart_data = result.get('chart_data') or {}
        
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

        candles = _bound_candles_map(result.get('candles') or {})
        built_chart_data = _build_history_chart_data(
            candles, chart_data, config.get('params') or {}, strategy_id
        )
        run_meta = {
            key: result.get(key)
            for key in ('stats', 'buy_hold', 'config', 'run_time', 'skipped_stocks')
            if key in result
        }

        backtest = BacktestResult(
            user_id=user_id,
            strategy_id=strategy_id,
            strategy_name=strategy_name,
            variation_id=variation_id,
            parameters=json.dumps({**config.get('params', {}), 'days': config.get('days', MAX_BACKTEST_DAYS)}),
            symbols=json.dumps(config.get('symbols', [])),
            total_pnl=totals_eff.get('net_pnl', totals.get('net_pnl', 0.0) if isinstance(totals, dict) else 0.0),
            total_pnl_pct=_net_pnl_pct,
            win_rate=totals_eff.get('win_rate', 0.0),
            total_trades=totals_eff.get('trades', 0),
            sharpe_ratio=_sharpe,
            max_drawdown_pct=_maxdd_pct,
            results_json=_bounded_json(results),
            totals_json=_bounded_json(totals_eff),
            chart_data_json=_bounded_json(chart_data),
            candles_json=_bounded_json(candles),
            built_chart_data_json=_bounded_json(built_chart_data),
            run_meta_json=_bounded_json(run_meta),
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


HISTORY_MAX_PAGE_SIZE = 500


def paginate_backtest_history(history: List[Dict], limit: Optional[int] = None,
                              offset: int = 0) -> List[Dict]:
    """Window an already newest-first history list.

    ``limit=None`` keeps the historical unbounded response; ``offset`` always
    applies. The HTTP layer enforces limit 1..HISTORY_MAX_PAGE_SIZE and
    offset >= 0; direct callers get a clamped slice (never Python's negative
    indexing) instead of an exception.
    """
    rows = list(history) if isinstance(history, (list, tuple)) else []
    start = max(int(offset or 0), 0)
    if limit is None:
        return rows[start:]
    return rows[start:start + max(int(limit), 0)]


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
            details = backtest.to_dict(include_details=True)
            raw_chart = details.get('chart_data') or {}
            built = details.pop('built_chart_data', None) or {}
            if raw_chart:
                details['raw_chart_data'] = raw_chart
            chart_data = reconstruct_history_chart_data({
                'candles': details.get('candles') or {},
                'raw_chart_data': raw_chart,
                'built_chart_data': built,
                'config': details.get('config') or {},
                'strategy': details.get('strategy') or details.get('strategy_id') or '',
            })
            if chart_data:
                details['chart_data'] = chart_data
                details['built_chart_data'] = chart_data
            return details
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


def _zero_trade_result(symbol: str, include_costs: bool = True) -> Dict:
    """One ``results`` row for a symbol that ran but produced no trades.

    Uses the canonical empty-trade stats so table/detail consumers read the
    same keys as a traded row. ``success``/``result``/``trade_list`` keep the
    per-symbol run envelope fields: ran successfully, no result payload, no
    trades.
    """
    from .stats import compute_stats

    stats = compute_stats([], include_costs=include_costs)
    return {
        'symbol': symbol,
        'trades': 0,
        'success': True,
        'result': None,
        'trade_list': [],
        'wins': stats['wins'],
        'losses': stats['losses'],
        'breakeven': stats['breakeven'],
        'win_rate': stats['win_rate'],
        'gross_pnl': stats['gross_pnl'],
        'total_costs': stats['total_costs'],
        'net_pnl': stats['net_pnl'],
        'pf': stats['profit_factor'],
        'profit_factor': stats['profit_factor'],
        'expectancy': stats['expectancy'],
        'avg_win': stats['avg_win'],
        'avg_loss': stats['avg_loss'],
        'net_pnl_pct': stats['net_pnl_pct'],
        'max_drawdown': stats['max_drawdown'],
        'maxdd': stats['max_drawdown']['abs_inr'],
        'max_drawdown_pct': stats['max_drawdown']['pct'],
        'sharpe_ratio': stats['sharpe_ratio'],
        'tp_exits': 0,
        'sl_exits': 0,
        'eod_exits': 0,
        'stats': stats,
    }


def _fill_zero_trade_results(result: Dict, requested_symbols: List[str]) -> None:
    """Keep one ``results`` row per attempted symbol, including zero-trade runs.

    Strategy loops only append a row when the simulation produced trades, so a
    successful zero-trade symbol vanished from ``results`` while
    ``totals.stocks_tested`` still counted it; clients could not tell
    "ran, 0 trades" from "not run". Skipped symbols stay out (their error is in
    ``skipped_stocks``) and symbols with chart data keep their real row.
    Aggregate totals are deliberately untouched.
    """
    results = result.get('results')
    if not isinstance(results, list) or not isinstance(result.get('totals'), dict):
        return
    skipped_symbols = {
        str(item.get('symbol') or '').strip().upper()
        for item in (result.get('skipped_stocks') or [])
        if isinstance(item, dict)
    }
    charted_symbols = {
        str(symbol).strip().upper() for symbol in (result.get('chart_data') or {})
    }
    present_symbols = {
        str(row.get('symbol') or '').strip().upper()
        for row in results
        if isinstance(row, dict)
    }
    config = result.get('config')
    attempted = config.get('symbols') if isinstance(config, dict) else None
    if not isinstance(attempted, list) or not attempted:
        attempted = requested_symbols
    params = config.get('params') if isinstance(config, dict) else None
    include_costs = (
        bool(params.get('include_costs', True)) if isinstance(params, dict) else True
    )
    for symbol in attempted:
        key = str(symbol or '').strip().upper()
        if not key or key in skipped_symbols or key in charted_symbols or key in present_symbols:
            continue
        results.append(_zero_trade_result(key, include_costs=include_costs))
        present_symbols.add(key)


DEFAULT_BUY_HOLD_TRADE_SIZE = 100


def _buy_hold_closes(frame: Any) -> List[float]:
    """Finite, positive closes in candle order (DataFrame or array-dict frame)."""
    if frame is None:
        return []
    if hasattr(frame, "columns"):
        if "close" not in frame.columns:
            return []
        raw = frame["close"].tolist()
    elif isinstance(frame, dict):
        raw = frame.get("close") or []
    else:
        return []
    closes: List[float] = []
    for value in raw:
        try:
            price = float(value)
        except (TypeError, ValueError, OverflowError):
            continue
        if math.isfinite(price) and price > 0:
            closes.append(price)
    return closes


def _buy_hold_trade_size(params: Dict) -> int:
    raw = (params or {}).get("trade_size")
    if raw is None:
        return DEFAULT_BUY_HOLD_TRADE_SIZE
    try:
        size = int(float(raw))
    except (TypeError, ValueError, OverflowError):
        return DEFAULT_BUY_HOLD_TRADE_SIZE
    return size if size > 0 else DEFAULT_BUY_HOLD_TRADE_SIZE


def _compute_buy_hold_benchmark(result: Dict, params: Dict, include_costs: bool,
                                strategy_id: str) -> Optional[Dict]:
    """Buy at first eligible close, sell at last close of each symbol's run window.

    Fixed-qty basis: ``trade_size`` shares per symbol (default 100, the strategy
    fixed-size default), matching the strategy trade cost model. Raises on bad
    frames so the caller can log and omit the benchmark instead of emitting
    silent zeros.
    """
    candles = result.get('candles') or {}
    config = result.get('config') or {}
    symbols = config.get('symbols') or list(candles)
    qty = _buy_hold_trade_size(params)
    per_symbol: List[Dict] = []
    skipped_symbols: List[str] = []
    exact_nets: List[float] = []
    exact_costs: List[float] = []
    exact_notionals: List[float] = []

    for symbol in dict.fromkeys(symbols):
        closes = _buy_hold_closes(candles.get(symbol))
        if len(closes) < 2:
            skipped_symbols.append(str(symbol))
            continue
        entry, exit_ = closes[0], closes[-1]
        gross = (exit_ - entry) * qty
        costs = (
            calculate_trading_costs(entry, exit_, qty)['total_costs']
            if include_costs else 0.0
        )
        net = gross - costs
        notional = entry * qty
        exact_nets.append(net)
        exact_costs.append(costs)
        exact_notionals.append(notional)
        per_symbol.append({
            'symbol': str(symbol),
            'entry_price': entry,
            'exit_price': exit_,
            'net_pnl': round(net, 2),
            'pct_return': round((net / notional) * 100, 2) if notional > 0 else 0.0,
        })

    if not per_symbol:
        return None
    total_net = sum(exact_nets)
    total_notional = sum(exact_notionals)
    cost_note = (
        f"costs via calculate_trading_costs ({qty} shares/symbol, "
        f"params.trade_size, default {DEFAULT_BUY_HOLD_TRADE_SIZE})"
        if include_costs else f"include_costs=false (no costs deducted, {qty} shares/symbol)"
    )
    return {
        'net_pnl': round(total_net, 2),
        'pct_return': round((total_net / total_notional) * 100, 2) if total_notional > 0 else 0.0,
        'total_costs': round(sum(exact_costs), 2),
        'positive_symbols': sum(1 for net in exact_nets if net > 0),
        'total_symbols': len(per_symbol),
        'quantity': qty,
        'per_symbol': per_symbol,
        'skipped_symbols': skipped_symbols,
        'capital_basis': (
            f"Buy & Hold: fixed {qty} shares per symbol, first to last close "
            f"in the run window; {cost_note}; strategy={strategy_id}"
        ),
    }


def _attach_buy_hold_benchmark(result: Dict, params: Dict, include_costs: bool,
                               strategy_id: str) -> None:
    try:
        benchmark = _compute_buy_hold_benchmark(result, params, include_costs, strategy_id)
    except Exception:
        import logging

        from api.log_redaction import redact_sensitive

        logging.getLogger(__name__).exception(
            "Buy & Hold benchmark failed (strategy=%s)",
            redact_sensitive(strategy_id),
        )
        return
    if benchmark is None:
        return
    result['buy_hold'] = benchmark
    # api/backtest_routes.py:_base_backtest_response whitelists top-level keys;
    # totals is the additive carrier that reaches /run, /jobs/{id} and the FE
    # normaliser (src/api/backtest.ts spreads totals into the store).
    if isinstance(result.get('totals'), dict):
        result['totals']['buy_hold'] = benchmark


_WEEK42_IDS = frozenset({
    'accum_breakout', 'accum_adx_gated', 'gap_and_go', 'high52w_vol',
    'failed_breakdown', 'ema_stack', 'ema_stack_nogate', 'adx_breakout',
    'adx_breakout_nogate', 'rsi_thrust', 'base_20d', 'base_52w',
})
_DAILY_STRATEGY_IDS = frozenset({
    '52w_chaser', '52w_target', 'ema_cross_daily',
})


def _prefetch_backtest_candles(symbols: List[str], strategy_id: str,
                               params: Dict, days: int) -> float:
    """Warm the shared disk candle cache in bounded parallel before strategy.run().

    Returns the monotonic timestamp marking the start of the fetch window so
    provider failure details can be attributed to this run.
    """
    from datetime import timedelta
    import time as _time

    import config as _config
    from .utils import get_52w_backtest_dates, prefetch_candles

    started = _time.monotonic()
    if strategy_id in _WEEK42_IDS or strategy_id == 'pattern_trade':
        # Week42 reads chart_patterns.candles, not backtest.utils' client.
        return started
    today = datetime.now(_config.IST)
    to_date = today.strftime('%Y-%m-%d')
    raw_tf = (params or {}).get('timeframe', 5)
    try:
        tf_int = int(raw_tf)
    except (TypeError, ValueError, OverflowError):
        tf_int = 5
    if strategy_id in _DAILY_STRATEGY_IDS or tf_int >= 1440:
        unit, interval = 'days', 1
        include_intraday = False
        if strategy_id in ('52w_chaser', '52w_target'):
            _, from_date, _ = get_52w_backtest_dates(days)
        else:
            from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')
    else:
        unit, interval = 'minutes', tf_int
        include_intraday = True
        from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')
    try:
        prefetch_candles(symbols, unit, interval, to_date, from_date,
                         include_intraday=include_intraday)
    except Exception:
        # Prefetch is an optimization; strategy.run still handles every symbol.
        pass
    return started


def _rewrite_provider_errors(result: Dict, since_mono: float) -> None:
    """Replace bare 'No data' skip errors with the typed provider failure detail."""
    from .utils import get_recent_fetch_error

    for item in (result.get('skipped_stocks') or []):
        if not isinstance(item, dict) or str(item.get('error') or '') != 'No data':
            continue
        detail = get_recent_fetch_error(str(item.get('symbol') or ''), since_mono)
        if detail:
            item['error'] = detail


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
    days = body.get('days', MAX_BACKTEST_DAYS)
    include_costs = body.get('include_costs', True)
    log_to_journal = body.get('log_to_journal', False)
    save_to_history = bool(body.get('save_to_history', False))
    user_id = body.get('user_id', 1)  # Default to admin user for now
    variation_id = body.get('variation_id')

    if params is None:
        params = {}
    if not isinstance(params, dict):
        return {'error': 'Invalid parameters',
                'details': ['params must be an object of parameter overrides']}
    _param_errors = _nonfinite_number_errors(params, 'params')
    if _param_errors:
        return {'error': 'Invalid parameters', 'details': _param_errors}

    params['include_costs'] = include_costs
    # Live /api/backtest/run trade records carry additive capital/quantity/
    # points/ticks metrics; parity-focused direct adapter calls omit the flag.
    from .candle_engine import INCLUDE_TRADE_METRICS_FLAG
    params[INCLUDE_TRADE_METRICS_FLAG] = True

    # Validate days at handler level (route model enforces 1..MAX_BACKTEST_DAYS
    # for HTTP, but the legacy handler/direct callers bypass it; mirrors
    # walkforward_api._parse_body). Integral floats are accepted as ints;
    # non-finite floats are rejected before any int() coercion.
    if isinstance(days, bool) or not isinstance(days, (int, float)):
        return {'error': f'days must be between 1 and {MAX_BACKTEST_DAYS}'}
    if isinstance(days, float):
        if not math.isfinite(days):
            return {'error': 'Invalid parameters',
                    'details': [f'days must be a finite integer, got {days!r}']}
        if not days.is_integer():
            return {'error': f'days must be between 1 and {MAX_BACKTEST_DAYS}'}
        days = int(days)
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
        if _tf_token in {'1d', '1day', '1440', 'daily', 'd'} and strategy_id in INTRADAY_ONLY_IDS:
            _skipped_tf = [{'symbol': s, 'error': f"daily timeframe {_tf!r} is not supported for intraday strategy {strategy_id!r}"} for s in symbols]
            _detail_tf = "; ".join(f"{s.get('symbol')}: {s.get('error')}" for s in _skipped_tf)
            return {'error': f'Backtest failed for all symbols: {_detail_tf}',
                    'skipped_stocks': _skipped_tf}
        _daily_strategy_ids = {'52w_chaser', '52w_target', 'accum_breakout', 'accum_adx_gated', 'gap_and_go', 'high52w_vol', 'failed_breakdown', 'ema_stack', 'ema_stack_nogate', 'adx_breakout', 'adx_breakout_nogate', 'rsi_thrust', 'base_20d', 'base_52w', 'pattern_trade'}
        if strategy_id in _daily_strategy_ids:
            _valid_tf_tokens = {'1m', '3m', '5m', '6m', '10m', '15m', '30m', '60m', '1h', '2h', '3h', '4h', '1d', '1w', '1y', '1min', '5min', '10min', '15min', '30min', '60min', '1minute', '5minute', '10minute', '15minute', '30minute', '60minute', '1440m', '1440min', '1440minute', '1day', 'daily', 'd'}
            # float(huge_int) raises OverflowError; non-finite floats are not
            # valid candle minutes -- both must read as "invalid", not crash.
            _tf_numeric_valid = False
            if isinstance(_tf, (int, float)) and not isinstance(_tf, bool):
                try:
                    _tf_float = float(_tf)
                except (OverflowError, ValueError):
                    _tf_float = None
                _tf_numeric_valid = (
                    _tf_float is not None
                    and math.isfinite(_tf_float)
                    and _tf_float.is_integer()
                    and _tf_float > 0
                )
            _tf_valid = (
                _tf_numeric_valid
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
    except (TypeError, ValueError, OverflowError) as e:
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
        from .candle_engine import (
            DEFAULT_CAPITAL,
            INCLUDE_TRADE_METRICS_FLAG,
            LIVE_TRADE_METRICS,
        )
        _live_metrics = {INCLUDE_TRADE_METRICS_FLAG: True, "capital": params.get("capital") or DEFAULT_CAPITAL}
        if params.get("risk_reward") is not None:
            _live_metrics["risk_reward"] = params["risk_reward"]
        token = PROCESS_POOL_ENABLED.set(False)
        metrics_token = LIVE_TRADE_METRICS.set(_live_metrics)
        fetch_since = _prefetch_backtest_candles(symbols, strategy_id, params, days)
        try:
            result = strategy.run(symbols, days, params, progress_callback)
        finally:
            LIVE_TRADE_METRICS.reset(metrics_token)
            PROCESS_POOL_ENABLED.reset(token)
        _rewrite_provider_errors(result, fetch_since)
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
        _fill_zero_trade_results(result, symbols)
        _attach_buy_hold_benchmark(result, params, include_costs, strategy_id)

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
            except Exception:
                # Journal failures are non-fatal for the run: log the detail
                # server-side and keep a generic, user-facing note on the wire.
                import logging

                from api.log_redaction import redact_sensitive

                logging.getLogger(__name__).exception(
                    "Journal logging failed for backtest (strategy=%s)",
                    redact_sensitive(strategy_id),
                )
                result['journal_error'] = (
                    "Trades ran, but journal logging failed. "
                    "Check the journal connection and retry."
                )

        # Persist only when requested; the default is off so a run does not
        # silently grow the history table (and saved_uuid stays None).
        if save_to_history:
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


class BacktestResponse(dict):
    """Legacy-handler payload that also carries the HTTP status.

    ``BacktestRequestHandler`` predates the FastAPI router and returns plain
    dicts, so an error body used to be indistinguishable from a 200. Keeping
    the status on the payload lets an adapter send the right code (404 for a
    missing chart, mirroring the FastAPI route) without changing the dict
    contract existing callers rely on.
    """

    def __init__(self, payload: Optional[Dict] = None, status_code: int = 200):
        super().__init__(payload or {})
        self.status_code = status_code


def handle_get_chart_data(symbol: str, backtest_cache: Dict) -> Dict:
    """
    Handle GET /api/backtest/chart/{symbol}

    Mirrors the FastAPI route: missing data is a 404 (carried on the returned
    ``BacktestResponse``), and the same chart flags (include_52w_line,
    visuals, timeframe) reach the builder.

    Args:
        symbol: Stock symbol
        backtest_cache: Cache containing candles and trades from last run

    Returns:
        Chart data for the symbol
    """
    if symbol not in backtest_cache.get('candles', {}):
        return BacktestResponse(
            {'error': f'No chart data for {symbol}. Run backtest first.'}, 404)

    if symbol not in backtest_cache.get('chart_data', {}):
        return BacktestResponse({'error': f'No trade data for {symbol}'}, 404)

    try:
        candles_df = backtest_cache['candles'][symbol]
        symbol_chart_data = backtest_cache['chart_data'][symbol]
        trades = symbol_chart_data['trades']
        visuals = symbol_chart_data.get('visuals')
        _cfg_params = backtest_cache.get('config', {}).get('params', {}) or {}
        or_minutes = _cfg_params.get('or_minutes', 45)
        _tf = _cfg_params.get('timeframe')
        # Same source as the FastAPI route and /run: the cache root.
        include_52w_line = backtest_cache.get('strategy') == '52w_chaser'
        chart_data = build_chart_data_for_symbol(
            symbol, candles_df, trades, or_minutes,
            include_52w_line=include_52w_line,
            visuals=visuals,
            timeframe=_tf,
        )
        return _sanitize_for_json(chart_data)
    except Exception:
        # Never echo str(e) to the caller: log the traceback server-side and
        # return a generic, actionable message.
        import logging

        from api.log_redaction import redact_sensitive

        logging.getLogger(__name__).exception(
            "Chart data build failed for %s", redact_sensitive(symbol)
        )
        return BacktestResponse({'error': (
            f"Chart data for {symbol} could not be built. "
            "Retry once; if it persists, choose another timeframe or symbol."
        )}, 500)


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
        # Runs in flight. ``running`` is derived from this count, so one run
        # finishing cannot clear progress while another is still executing.
        self._runs_lock = threading.Lock()
        self._active_runs = 0

    def reset_progress(self, total: int = 0) -> None:
        """Set progress state for start of a run (shared to DRY with api/backtest_routes.py)."""
        with self._runs_lock:
            self._active_runs += 1
        self.progress_state['running'] = True
        self.progress_state['current'] = 0
        self.progress_state['total'] = total
        self.progress_state['message'] = 'Starting...'

    def set_progress_done(self) -> None:
        """Mark one run finished; progress stays running while others remain."""
        with self._runs_lock:
            self._active_runs = max(0, self._active_runs - 1)
            active = self._active_runs
        self.progress_state['running'] = active > 0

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
            try:
                result = handle_run_backtest(body, self.progress_state)
                user_id = body.get('user_id', 1)

                # Cache the result for chart data requests
                self.apply_result_to_cache(result, user_id)

                return result
            finally:
                self.set_progress_done()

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
