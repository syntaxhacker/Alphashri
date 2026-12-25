"""
EMA Crossover Strategy (candle engine, C04 rule set).

Backtest behavior:
- Fast/slow EMA on session-reset eligible closes (09:15 <= IST time < 14:45);
  bars 14:45..15:20 neither enter EMA history nor manage a position; the first
  bar >= 15:25 exits any open position at EOD (exact C04 harness contract)
- Long-only by default; shorts require explicit ``enable_shorts=True`` (no edge guarantee)
- Bullish-cross entry requires close >= ``min_day_return_pct`` above the
  session's first eligible close (default 1.0%)
- Fixed SL/TP (default 1.0% / 2.0%, RR 1:2), causal trailing stop
  (arm +0.2%, giveback 0.1%; ``trail_arm_pct <= 0`` disables trailing),
  reverse-cross exit off by default (``exit_on_reverse_cross`` opts back in)
- Optional ``no_entry_after_min`` blocks new entries at/after that IST minute
  (e.g. 840 = 14:00) while open positions still exit to SL/TP/TRAIL/EOD;
  default 925 (EOD) leaves entry times unrestricted
- Force flat when the IST date changes (EMA history resets there)
"""

from datetime import datetime, timedelta
from typing import Dict, List

import config
IST = config.IST

import pandas as pd

from .base import BaseStrategy, StrategyParam
from ..candle_engine import allows_equal_sl_tp, is_daily_bar_frame
from ..stats import compute_stats
from trading.indicators import ema as _calculate_ema
from trading.indicators import ema_sma_seed as _calculate_ema_sma_seed

from backtest.adapters import (
    DAILY_EMA_CROSS_ID,
    get_adapter,
    get_engine_name,
    register_adapter,
    validate_trades,
)
from backtest.adapters.ema_cross import EmaCrossCandleAdapter, parse_no_entry_after_min
from backtest.adapters.ema_cross_daily import (
    DAILY_COOLDOWN_BARS,
    DAILY_EMA_FAST_PERIOD,
    DAILY_EMA_SLOW_PERIOD,
    DAILY_MAX_HOLD_BARS,
    DAILY_MIN_DAY_RETURN_PCT,
    DAILY_SL_PCT,
    DAILY_TP_PCT,
    DAILY_TRAIL_ARM_PCT,
    DAILY_TRAIL_GIVEBACK_PCT,
    EmaCrossDailyCandleAdapter,
)

register_adapter("ema_cross", EmaCrossCandleAdapter())
register_adapter(DAILY_EMA_CROSS_ID, EmaCrossDailyCandleAdapter())

_DAILY_TIMEFRAME_TOKENS = frozenset({
    "1d", "1day", "1440", "1440m", "1440min", "1440minute", "daily", "d",
})


def is_daily_timeframe(raw) -> bool:
    """True for 1D / >=1440-minute timeframe tokens (never for booleans)."""
    if raw is None or isinstance(raw, bool):
        return False
    token = str(raw).strip().lower()
    if token in _DAILY_TIMEFRAME_TOKENS:
        return True
    try:
        return float(token) >= 1440
    except (TypeError, ValueError, OverflowError):
        return False


def calculate_ema(prices: List[float], period: int) -> float:
    """Calculate Exponential Moving Average from a list of prices.
    Wrapper for backward compatibility. Delegates to shared utility.
    """
    return _calculate_ema(prices, period)


def _max_eligible_bars_per_session(df: pd.DataFrame) -> int:
    """Largest count of EMA-eligible bars (09:15 <= IST time < 14:45) in one session.

    EMA history resets on every IST date, so a crossover can only be
    evaluated once a single session supplies at least ``ema_slow_period + 1``
    eligible bars. 60m NSE candles, for example, give 6 eligible bars per
    session (the 15:15 bar is past the 14:45 EMA cutoff), which makes the slow
    period's minimum of 10 impossible to reach.
    """
    if df is None or len(df) == 0:
        return 0
    index = df.index
    if not isinstance(index, pd.DatetimeIndex):
        index = pd.to_datetime(index)
    if index.tz is None:
        index = index.tz_localize('UTC')
    ist = index.tz_convert(IST)
    minutes = ist.hour * 60 + ist.minute
    eligible = (minutes >= 9 * 60 + 15) & (minutes < 14 * 60 + 45)
    if not eligible.any():
        return 0
    per_session = pd.Series(1, index=ist.date[eligible]).groupby(level=0).sum()
    return int(per_session.max())


_CHART_MKT_OPEN_MIN = 9 * 60 + 15
_CHART_EOD_MIN = 14 * 60 + 45


def _chart_inputs(candles_df):
    """Normalise a chart candle payload to ``(closes, IST DatetimeIndex)``.

    Accepts the shapes ``get_visuals`` has always accepted: a DataFrame, the
    ``candle_data`` dict built by ``run_single_stock_backtest`` or a list of
    candle dicts. Naive dict/DataFrame timestamps are treated as UTC, matching
    ``CandleData.from_frame`` and the frame normalisation above; offset-aware
    stamps keep their zone, and the documented IST list payload is tagged IST.
    """
    naive_is_ist = False
    if isinstance(candles_df, dict):
        closes = list(candles_df.get('close') or [])
        raw_index = candles_df.get('index')
        if raw_index is None:
            raw_index = candles_df.get('time')
    elif isinstance(candles_df, list):
        rows = [c for c in candles_df if isinstance(c, dict)]
        closes = [c.get('close') for c in rows]
        # format_candle_data emits IST wall times split into date/time_str.
        if rows and all(c.get('date') and c.get('time_str') for c in rows):
            naive_is_ist = True
            raw_index = [f"{c['date']}T{c['time_str']}:00" for c in rows]
        else:
            raw_index = [
                c.get('index', c.get('timestamp', c.get('time', c.get('date'))))
                for c in rows
            ]
    elif isinstance(candles_df, pd.DataFrame):
        closes = candles_df['close'].tolist()
        raw_index = candles_df.index
    else:
        # CandleData-like object: .close array + UTC .index.
        closes = [float(c) for c in candles_df.close]
        raw_index = candles_df.index

    raw_index = list(raw_index) if raw_index is not None else []
    if len(raw_index) != len(closes):
        raw_index = (raw_index + [None] * len(closes))[:len(closes)]

    index = pd.to_datetime(pd.Index(raw_index), errors='coerce')
    if isinstance(index, pd.DatetimeIndex) and index.tz is None:
        # Naive stamps are UTC by the frame normalisation above, except the
        # documented IST list payload. Aware stamps (offsets preserved by the
        # run payload) keep their own zone.
        index = index.tz_localize(IST if naive_is_ist else 'UTC')
    else:
        index = pd.to_datetime(pd.Index(raw_index), errors='coerce', utc=True)
    return closes, index.tz_convert(IST)


def _chart_eligible(ts) -> bool:
    if pd.isna(ts):
        return False
    minutes = ts.hour * 60 + ts.minute
    return _CHART_MKT_OPEN_MIN <= minutes < _CHART_EOD_MIN


def _session_ema_values(closes, ist_index, period: int):
    """EMA per consecutive IST-date run over eligible bars, null elsewhere.

    Mirrors the signal path: history resets on every IST date and only
    09:15-14:45 bars enter it, so the chart has no cross-session warm-up and no
    pre-open/post-EOD points. When the payload has no intraday timestamps at
    all (e.g. date-only candle data) there is no session information to use and
    the previous continuous series is kept.
    """
    n = len(closes)
    out = [None] * n
    any_eligible = False
    run_start = 0
    while run_start < n:
        day = None if pd.isna(ist_index[run_start]) else ist_index[run_start].date()
        run_end = run_start + 1
        while run_end < n:
            next_day = None if pd.isna(ist_index[run_end]) else ist_index[run_end].date()
            if next_day != day:
                break
            run_end += 1
        members = [i for i in range(run_start, run_end) if _chart_eligible(ist_index[i])]
        if members:
            any_eligible = True
            segment = [closes[i] for i in members]
            # Mirror the adapter: SMA-seeded recursion on clean closes, pandas-ta
            # fallback for NaN closes or a non-positive period.
            compute = (
                _calculate_ema_sma_seed
                if period >= 1 and all(v == v for v in segment)
                else _calculate_ema
            )
            values = compute(segment, period, full=True)
            for pos, i in enumerate(members):
                out[i] = values[pos]
        run_start = run_end
    if not any_eligible:
        return _calculate_ema(closes, period, full=True)
    return out


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    try:
        import time as _time
        from backtest.utils import (
            get_recent_fetch_error,
            get_upstox_client_from_db,
            get_upstox_client_with_token,
        )
        fetch_started = _time.monotonic() - 30.0

        ema_fast_period = int(params.get('ema_fast_period', 9))
        ema_slow_period = int(params.get('ema_slow_period', 21))
        sl_pct = float(params.get('stop_loss_pct', 1.0))
        tp_pct = float(params.get('take_profit_pct', 2.0))
        trade_size = int(params.get('trade_size', 100))
        raw_timeframe = params.get('timeframe', 5)
        daily_timeframe = is_daily_timeframe(raw_timeframe)
        timeframe = 1440 if daily_timeframe else int(raw_timeframe)
        include_costs = bool(params.get('include_costs', True))
        enable_shorts = bool(params.get('enable_shorts', False))
        cooldown_bars = int(params.get('cooldown_bars', 3))
        min_day_return_pct = float(params.get('min_day_return_pct', 1.0))
        exit_on_reverse_cross = bool(params.get('exit_on_reverse_cross', False))
        trail_arm_pct = float(params.get('trail_arm_pct', 0.2))
        trail_giveback_pct = float(params.get('trail_giveback_pct', 0.1))
        no_entry_after_min = parse_no_entry_after_min(params.get('no_entry_after_min'))

        today = datetime.now(IST)
        to_date = today.strftime('%Y-%m-%d')
        from_date = (today - timedelta(days=days + 30)).strftime('%Y-%m-%d')

        if access_token:
            upstox_api, error = get_upstox_client_with_token(access_token, quiet=True)
        else:
            upstox_api, error = get_upstox_client_from_db(quiet=True)

        if error or not upstox_api:
            return {'symbol': symbol, 'success': False, 'error': error or 'Failed to get Upstox client'}

        df = upstox_api.fetch_historical_data_v3(
            symbol=symbol, unit="minutes", interval=timeframe, to_date=to_date, from_date=from_date
        )

        if df is None or df.empty:
            detail = get_recent_fetch_error(symbol, fetch_started)
            return {'symbol': symbol, 'success': False,
                    'error': detail or 'No data'}

        try:
            df_intraday = upstox_api.fetch_intraday_data_v3(symbol=symbol, interval=str(timeframe))
            if df_intraday is not None and not df_intraday.empty:
                df = pd.concat([df, df_intraday]).drop_duplicates(keep='last').sort_index()
        except Exception:
            pass

        df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()
        if not isinstance(df_copy.index, pd.DatetimeIndex):
            df_copy.index = pd.to_datetime(df_copy.index)
        if df_copy.index.tz is None:
            df_copy.index = df_copy.index.tz_localize('UTC')
        else:
            df_copy.index = df_copy.index.tz_convert('UTC')

        from ..candle_engine import CandleData

        candles = CandleData.from_frame(df_copy)
        if daily_timeframe or is_daily_bar_frame(candles):
            daily_params = {
                'ema_fast_period': int(params.get('ema_fast_period', DAILY_EMA_FAST_PERIOD)),
                'ema_slow_period': int(params.get('ema_slow_period', DAILY_EMA_SLOW_PERIOD)),
                'stop_loss_pct': float(params.get('stop_loss_pct', DAILY_SL_PCT)),
                'take_profit_pct': float(params.get('take_profit_pct', DAILY_TP_PCT)),
                'trade_size': int(params.get('trade_size', 100)),
                'cooldown_bars': int(params.get('cooldown_bars', DAILY_COOLDOWN_BARS)),
                'min_day_return_pct': float(params.get('min_day_return_pct', DAILY_MIN_DAY_RETURN_PCT)),
                'exit_on_reverse_cross': bool(params.get('exit_on_reverse_cross', True)),
                'trail_arm_pct': float(params.get('trail_arm_pct', DAILY_TRAIL_ARM_PCT)),
                'trail_giveback_pct': float(params.get('trail_giveback_pct', DAILY_TRAIL_GIVEBACK_PCT)),
                'max_hold_bars': params.get('max_hold_bars', DAILY_MAX_HOLD_BARS),
                'timeframe': 1440,
            }
            trades = get_adapter(DAILY_EMA_CROSS_ID).run_on_candles(candles, daily_params, symbol)
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context=DAILY_EMA_CROSS_ID)
        else:
            # A session that cannot hold slow+1 eligible bars can never produce
            # a crossover; without this the run ended as success=True/trades=0
            # and the client saw only an empty result with no skip reason.
            max_session_bars = _max_eligible_bars_per_session(df_copy)
            if max_session_bars <= ema_slow_period:
                return {
                    'symbol': symbol,
                    'success': False,
                    'error': (
                        f"Insufficient bars for EMA crossover: {timeframe}m candles give at most "
                        f"{max_session_bars} eligible bars per session (09:15-14:45 IST) but the "
                        f"slow EMA period is {ema_slow_period}; use a smaller timeframe or shorter EMA periods"
                    ),
                }

            trades = get_adapter("ema_cross").run_on_candles(
                candles,
                {
                    'ema_fast_period': ema_fast_period,
                    'ema_slow_period': ema_slow_period,
                    'stop_loss_pct': sl_pct,
                    'take_profit_pct': tp_pct,
                    'trade_size': trade_size,
                    'timeframe': timeframe,
                    'enable_shorts': enable_shorts,
                    'cooldown_bars': cooldown_bars,
                    'min_day_return_pct': min_day_return_pct,
                    'exit_on_reverse_cross': exit_on_reverse_cross,
                    'trail_arm_pct': trail_arm_pct,
                    'trail_giveback_pct': trail_giveback_pct,
                    'no_entry_after_min': no_entry_after_min,
                },
                symbol,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context="ema_cross")

        candle_data = {
            # Keep a tz-aware index's offset: get_visuals needs it to know the
            # true IST session, and format_candle_data converts it to IST.
            # Naive stamps keep the historical format (run normalisation treats
            # them as UTC).
            'index': [
                idx.isoformat() if getattr(idx, 'tzinfo', None) is not None
                else (idx.strftime('%Y-%m-%dT%H:%M:%S') if hasattr(idx, 'strftime') else str(idx)[:19])
                for idx in df.index
            ],
            'open': df['open'].tolist(),
            'high': df['high'].tolist(),
            'low': df['low'].tolist(),
            'close': df['close'].tolist(),
            'volume': df['volume'].tolist() if 'volume' in df.columns else [0] * len(df),
        }

        if not trades:
            return {
                'symbol': symbol,
                'success': True,
                'trades': 0,
                'result': None,
                'candles': candle_data,
                'trade_list': [],
            }

        s = compute_stats(trades, include_costs=include_costs)
        pf = round(s['profit_factor'], 2) if s['profit_factor'] is not None else None
        total_trades = s['trades']

        result = {
            'symbol': symbol,
            'trades': total_trades,
            'wins': s['wins'],
            'losses': s['losses'],
            'breakeven': s['breakeven'],
            'win_rate': round(s['win_rate'], 1),
            'gross_pnl': s['gross_pnl'],
            'total_costs': s['total_costs'],
            'net_pnl': s['net_pnl'],
            'pf': pf,
            'profit_factor': pf,
            'expectancy': s['expectancy'],
            'avg_win': s['avg_win'],
            'avg_loss': s['avg_loss'],
            'gross_profit': s['gross_profit'],
            'gross_loss': s['gross_loss'],
            'max_drawdown': s['max_drawdown'],
            'maxdd': s['max_drawdown']['abs_inr'],
            'max_drawdown_pct': s['max_drawdown']['pct'],
            'sharpe_ratio': s['sharpe_ratio'],
            'net_pnl_pct': s['net_pnl_pct'],
            'stats': s,
            'tp_exits': s['exits'].get('TP', 0),
            'sl_exits': s['exits'].get('SL', 0),
            'eod_exits': s['exits'].get('EOD', 0),
            'trail_exits': s['exits'].get('TRAIL', 0),
        }

        return {
            'symbol': symbol,
            'success': True,
            'trades': total_trades,
            'result': result,
            'candles': candle_data,
            'trade_list': trades,
        }
    except Exception as e:
        return {'symbol': symbol, 'success': False, 'error': str(e)}


class EMACrossStrategy(BaseStrategy):
    """EMA Crossover Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "EMA Crossover"

    @classmethod
    def get_description(cls) -> str:
        return (
            "EMA 9/21 crossover (C04): long-only, >=1% day return gate, RR 1:2 SL/TP, "
            "15:25 EOD, causal trailing stop; reverse-cross exit and shorts opt-in only."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key='ema_fast_period',
                label='Fast EMA Period',
                type='number',
                default=9,
                min=3,
                max=50,
                step=1,
            ),
            StrategyParam(
                key='ema_slow_period',
                label='Slow EMA Period',
                type='number',
                default=21,
                min=10,
                max=200,
                step=1,
            ),
            StrategyParam(
                key='stop_loss_pct',
                label='Stop Loss %',
                type='number',
                default=1.0,
                min=0.1,
                max=3.0,
                step=0.1,
            ),
            StrategyParam(
                key='take_profit_pct',
                label='Take Profit %',
                type='number',
                default=2.0,
                min=0.3,
                max=10.0,
                step=0.1,
            ),
            StrategyParam(
                key='timeframe',
                label='Candle Timeframe (min)',
                type='number',
                default=5,
                min=1,
                max=60,
                step=1,
            ),
            StrategyParam(
                key='trade_size',
                label='Trade Size',
                type='number',
                default=100,
                min=1,
                max=10000,
                step=1,
            ),
            StrategyParam(
                key='enable_shorts',
                label='Enable Short Trades',
                type='boolean',
                default=False,
            ),
            StrategyParam(
                key='cooldown_bars',
                label='Cooldown Bars After Exit',
                type='number',
                default=3,
                min=1,
                max=20,
                step=1,
            ),
            StrategyParam(
                key='include_costs',
                label='Include Trading Costs',
                type='boolean',
                default=True,
            ),
            StrategyParam(
                key='min_day_return_pct',
                label='Min Day Return %',
                type='number',
                default=1.0,
                min=0.0,
                max=10.0,
                step=0.1,
            ),
            StrategyParam(
                key='exit_on_reverse_cross',
                label='Exit on Reverse Cross',
                type='boolean',
                default=False,
            ),
            StrategyParam(
                key='trail_arm_pct',
                label='Trailing Arm %',
                type='number',
                default=0.2,
                min=0.0,
                max=10.0,
                step=0.1,
            ),
            StrategyParam(
                key='trail_giveback_pct',
                label='Trailing Giveback %',
                type='number',
                default=0.1,
                min=0.0,
                max=10.0,
                step=0.1,
            ),
            StrategyParam(
                key='no_entry_after_min',
                label='No Entry After (IST Min)',
                type='number',
                default=925,
                min=555,
                max=925,
                step=5,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        errors = []

        ema_fast = int(params.get('ema_fast_period', 9))
        ema_slow = int(params.get('ema_slow_period', 21))
        sl_pct = float(params.get('stop_loss_pct', 1.0))
        tp_pct = float(params.get('take_profit_pct', 2.0))
        raw_timeframe = params.get('timeframe', 5)
        try:
            timeframe = int(raw_timeframe)
        except (TypeError, ValueError):
            timeframe = -1  # fails the range check below instead of raising
        trade_size = int(params.get('trade_size', 100))
        cooldown_bars = int(params.get('cooldown_bars', 3))
        min_day_return_pct = float(params.get('min_day_return_pct', 1.0))
        trail_arm_pct = float(params.get('trail_arm_pct', 0.2))
        trail_giveback_pct = float(params.get('trail_giveback_pct', 0.1))
        raw_no_entry_after_min = params.get('no_entry_after_min')
        no_entry_after_min = parse_no_entry_after_min(raw_no_entry_after_min)

        if ema_fast >= ema_slow:
            errors.append("Fast EMA Period must be less than Slow EMA Period")
        if ema_fast < 3 or ema_fast > 50:
            errors.append("Fast EMA Period must be between 3 and 50")
        if ema_slow < 10 or ema_slow > 200:
            errors.append("Slow EMA Period must be between 10 and 200")
        if sl_pct < 0.1 or sl_pct > 3.0:
            errors.append("Stop Loss % must be between 0.1 and 3.0")
        if tp_pct < 0.3 or tp_pct > 10.0:
            errors.append("Take Profit % must be between 0.3 and 10.0")
        if sl_pct > tp_pct or (sl_pct == tp_pct and not allows_equal_sl_tp(params)):
            errors.append("Stop Loss must be less than Take Profit")
        if not is_daily_timeframe(raw_timeframe) and (timeframe < 1 or timeframe > 60):
            errors.append("Timeframe must be between 1 and 60 minutes")
        if trade_size < 1 or trade_size > 10000:
            errors.append("Trade Size must be between 1 and 10000")
        if cooldown_bars < 1 or cooldown_bars > 20:
            errors.append("Cooldown Bars must be between 1 and 20")
        if min_day_return_pct < 0.0 or min_day_return_pct > 10.0:
            errors.append("Min Day Return % must be between 0.0 and 10.0")
        if trail_arm_pct < 0.0 or trail_arm_pct > 10.0:
            errors.append("Trailing Arm % must be between 0.0 and 10.0")
        if trail_giveback_pct < 0.0 or trail_giveback_pct > 10.0:
            errors.append("Trailing Giveback % must be between 0.0 and 10.0")
        if raw_no_entry_after_min is not None and raw_no_entry_after_min != '':
            if no_entry_after_min is None or not (555 <= no_entry_after_min <= 925):
                errors.append("No Entry After (IST min) must be between 555 and 925")

        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        results = []
        chart_data = {}
        all_candles = {}
        skipped_stocks = []
        # Tested means fetched + simulated: incremented on the success path
        # before the trades filter, so a zero-trade simulation counts even
        # though it appends no result; fetch failures `continue` into
        # skipped_stocks above and never reach the increment.
        tested_count = 0

        from multiprocessing import Pool, cpu_count

        worker_args = [(symbol, params, days) for symbol in symbols]
        total = len(symbols)
        completed = 0
        num_workers = min(4, cpu_count() or 4, max(1, total))
        from .base import PROCESS_POOL_ENABLED
        use_parallel = PROCESS_POOL_ENABLED.get() and total > 1 and num_workers > 1

        if use_parallel:
            if progress_callback:
                progress_callback(0, total, f"Starting parallel backtest with {num_workers} workers...")
            with Pool(processes=num_workers) as pool:
                for result in pool.imap_unordered(run_single_stock_backtest, worker_args, chunksize=2):
                    completed += 1
                    if progress_callback:
                        progress_callback(completed, total, f"Completed {result['symbol']}...")
                    if not result['success']:
                        skipped_stocks.append({'symbol': result['symbol'], 'error': result.get('error', 'Unknown')})
                        continue
                    if result.get('candles'):
                        all_candles[result['symbol']] = result['candles']
                    tested_count += 1
                    if result.get('result'):
                        results.append(result['result'])
                    if result.get('trade_list'):
                        chart_data[result['symbol']] = {
                            'trades': result['trade_list'],
                            'visuals': self.get_visuals(result['trade_list'], params, all_candles.get(result['symbol']))
                        }
        else:
            for args in worker_args:
                completed += 1
                result = run_single_stock_backtest(args)
                if progress_callback:
                    progress_callback(completed, total, f"Completed {result['symbol']}...")
                if not result['success']:
                    skipped_stocks.append({'symbol': result['symbol'], 'error': result.get('error', 'Unknown')})
                    continue
                if result.get('candles'):
                    all_candles[result['symbol']] = result['candles']
                tested_count += 1
                if result.get('result'):
                    results.append(result['result'])
                if result.get('trade_list'):
                    chart_data[result['symbol']] = {
                        'trades': result['trade_list'],
                        'visuals': self.get_visuals(result['trade_list'], params, all_candles.get(result['symbol']))
                    }

        pooled_trades: List[Dict] = []
        for _data in chart_data.values():
            pooled_trades.extend((_data or {}).get('trades') or [])
        pooled = compute_stats(pooled_trades, include_costs=bool(params.get('include_costs', True)) if isinstance(params, dict) else True)
        _pf = round(pooled['profit_factor'], 2) if pooled['profit_factor'] is not None else None

        return {
            'strategy': 'ema_cross',
            'config': {
                'symbols': symbols,
                'days': days,
                'params': params,
            },
            'results': results,
            'totals': {
                'gross_pnl': pooled['gross_pnl'],
                'total_costs': pooled['total_costs'],
                'net_pnl': pooled['net_pnl'],
                'trades': pooled['trades'],
                'win_rate': round(pooled['win_rate'], 1),
                'stocks_tested': tested_count,
                'wins': pooled['wins'],
                'losses': pooled['losses'],
                'breakeven': pooled['breakeven'],
                'gross_profit': pooled['gross_profit'],
                'gross_loss': pooled['gross_loss'],
                'profit_factor': _pf,
                'pf': _pf,
                'expectancy': pooled['expectancy'],
                'avg_win': pooled['avg_win'],
                'avg_loss': pooled['avg_loss'],
                'max_drawdown': pooled['max_drawdown'],
                'maxdd': pooled['max_drawdown']['abs_inr'],
                'max_drawdown_pct': pooled['max_drawdown']['pct'],
                'sharpe_ratio': pooled['sharpe_ratio'],
                'exits': pooled['exits'],
                'net_pnl_pct': pooled['net_pnl_pct'],
                'stats': pooled,
            },
            'chart_data': chart_data,
            'candles': all_candles,
            'skipped_stocks': skipped_stocks,
            'run_time': datetime.now().isoformat(),
        }

    def get_visuals(self, trades: List[Dict], params: Dict, candles_df=None) -> List[Dict]:
        if candles_df is None:
            return {}

        # candles_df may be a DataFrame, the build_candle_data dict, or a list of
        # candle dicts depending on the caller.
        closes, ist_index = _chart_inputs(candles_df)
        if not closes:
            return {}

        ema_fast_period = int(params.get('ema_fast_period', 9))
        ema_slow_period = int(params.get('ema_slow_period', 21))
        # Same session reset, 09:15-14:45 eligibility and raw unrounded EMA
        # values as the signal path: rounding plotted EMAs to 2dp can collapse
        # a near-tie cross into a visual tie that disagrees with the entry.
        ema_fast = _session_ema_values(closes, ist_index, ema_fast_period)
        ema_slow = _session_ema_values(closes, ist_index, ema_slow_period)

        return {
            'ema_series': [
                {'label': f'EMA {ema_fast_period}', 'color': '#10ac84', 'data': ema_fast},
                {'label': f'EMA {ema_slow_period}', 'color': '#ee5253', 'data': ema_slow},
            ]
        }
