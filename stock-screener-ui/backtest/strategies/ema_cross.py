"""
EMA Crossover Strategy using NautilusTrader

Backtest behavior:
- Calculate fast and slow EMA from close prices
- Enter long when fast EMA crosses above slow EMA
- Enter short when fast EMA crosses below slow EMA (if enabled)
- Manage with fixed SL/TP
- Exit at EOD; force flat when the IST date changes (EMA history resets there)
"""

import sys
import os
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional
from dataclasses import dataclass

import config
IST = config.IST

import pandas as pd

# Guarded for DRY.
try:
    from nautilus_trader.backtest.config import BacktestEngineConfig
    from nautilus_trader.backtest.engine import BacktestEngine
    from nautilus_trader.model import BarType, InstrumentId, Money, Symbol, TraderId, Venue
    from nautilus_trader.model.currencies import INR
    from nautilus_trader.model.enums import AccountType, OmsType, OrderSide
    from nautilus_trader.model.instruments import Equity
    from nautilus_trader.model.objects import Price, Quantity
    from nautilus_trader.persistence.wranglers import BarDataWrangler
    from nautilus_trader.trading.strategy import Strategy
    from nautilus_trader.config import StrategyConfig
    _NAUTILUS_AVAILABLE = True
except ImportError:
    BacktestEngineConfig = None  # type: ignore
    BacktestEngine = None  # type: ignore
    BarType = None  # type: ignore
    InstrumentId = None  # type: ignore
    Money = None  # type: ignore
    Symbol = None  # type: ignore
    TraderId = None  # type: ignore
    Venue = None  # type: ignore
    INR = None  # type: ignore
    AccountType = None  # type: ignore
    OmsType = None  # type: ignore
    OrderSide = None  # type: ignore
    Equity = None  # type: ignore
    Price = None  # type: ignore
    Quantity = None  # type: ignore
    BarDataWrangler = None  # type: ignore
    Strategy = object  # type: ignore
    StrategyConfig = object  # type: ignore
    _NAUTILUS_AVAILABLE = False

# An importable nautilus_trader whose StrategyConfig rejects kw_only
# subclassing (e.g. a partial test stub) must count as unavailable:
# otherwise the guarded *Config classes below fail module import.
if _NAUTILUS_AVAILABLE:
    try:
        class _StrategyConfigKwOnlyProbe(StrategyConfig, kw_only=True):
            pass
    except TypeError:
        _NAUTILUS_AVAILABLE = False
        StrategyConfig = object  # type: ignore
    else:
        del _StrategyConfigKwOnlyProbe

from .base import BaseStrategy, StrategyParam, get_ist_time
from ..costs import calculate_trading_costs
from ..stats import compute_stats
from trading.indicators import ema as _calculate_ema

from backtest.adapters import get_adapter, get_engine_name, register_adapter, validate_trades
from backtest.adapters.ema_cross import EmaCrossCandleAdapter

register_adapter("ema_cross", EmaCrossCandleAdapter())


def calculate_ema(prices: List[float], period: int) -> float:
    """Calculate Exponential Moving Average from a list of prices.
    Wrapper for backward compatibility. Delegates to shared utility.
    """
    return _calculate_ema(prices, period)


def _candle_engine_selected() -> bool:
    """True when BACKTEST_ENGINE=candle. A bogus value raises ValueError."""
    from backtest.adapters import get_engine_name

    return get_engine_name() == "candle"


def _max_eligible_bars_per_session(df: pd.DataFrame) -> int:
    """Largest count of EMA-eligible bars (09:15 <= IST time < 14:45) in one session.

    EMA history resets on every IST date, so a crossover can only be
    evaluated once a single session supplies at least ``ema_slow_period + 1``
    eligible bars. 60m NSE candles, for example, give 6 eligible bars per
    session (7 bars, the 15:15 one is past the EOD cutoff), which makes the
    slow period's minimum of 10 impossible to reach.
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
            segment = _calculate_ema([closes[i] for i in members], period, full=True)
            for pos, i in enumerate(members):
                out[i] = segment[pos]
        run_start = run_end
    if not any_eligible:
        return _calculate_ema(closes, period, full=True)
    return out


def _legacy_trades_on_frame(df_copy, symbol, ema_fast_period, ema_slow_period, sl_pct, tp_pct, trade_size, timeframe, enable_shorts, cooldown_bars):
    """Legacy nautilus/sim engine path, extracted verbatim from run_single_stock_backtest.

    Returns the trade list, or None when the wrangler produced no bars
    (the caller maps that to the historical 'No bars' error result).
    """
    venue = Venue("SIMULATED")
    instrument_id = InstrumentId.from_str(f"{symbol}.{venue}")
    instrument = Equity(
        instrument_id=instrument_id,
        raw_symbol=Symbol(symbol),
        currency=INR,
        price_precision=2,
        price_increment=Price.from_str("0.01"),
        lot_size=Quantity.from_str("1"),
        ts_event=0,
        ts_init=0,
        isin=None,
    )

    bar_type = BarType.from_str(f"{instrument_id}-{timeframe}-MINUTE-LAST-EXTERNAL")
    wrangler = BarDataWrangler(bar_type=bar_type, instrument=instrument)
    bars = wrangler.process(df_copy)
    if not bars:
        return None

    config = EMACrossConfig(
        instrument_id=instrument_id,
        bar_type=bar_type,
        ema_fast_period=ema_fast_period,
        ema_slow_period=ema_slow_period,
        sl_pct=sl_pct,
        tp_pct=tp_pct,
        trade_size=trade_size,
        enable_shorts=enable_shorts,
        cooldown_bars=cooldown_bars,
        historical_df=df_copy,
    )

    engine = BacktestEngine(config=BacktestEngineConfig(trader_id=TraderId("BACKTESTER-001")))
    account_type = AccountType.MARGIN if enable_shorts else AccountType.CASH
    engine.add_venue(
        venue=venue,
        oms_type=OmsType.NETTING,
        account_type=account_type,
        base_currency=INR,
        starting_balances=[Money(1_000_000, INR)],
    )
    engine.add_instrument(instrument)
    engine.add_data(bars)
    strategy = EMACrossNautilusStrategy(config=config)
    engine.add_strategy(strategy=strategy)
    engine.run()

    trades = strategy.trades
    engine.dispose()
    return trades


def run_single_stock_backtest(args):
    """Run backtest for a single stock in isolation."""
    symbol, params, days, access_token = args if len(args) == 4 else (*args, None)

    if not _NAUTILUS_AVAILABLE and not _candle_engine_selected():
        return {"symbol": symbol, "success": False, "error": "nautilus_trader not available (requires Rust toolchain per AGENTS.md)"}

    try:
        from backtest.utils import get_upstox_client_from_db, get_upstox_client_with_token

        ema_fast_period = int(params.get('ema_fast_period', 9))
        ema_slow_period = int(params.get('ema_slow_period', 21))
        sl_pct = float(params.get('stop_loss_pct', 0.5))
        tp_pct = float(params.get('take_profit_pct', 1.5))
        trade_size = int(params.get('trade_size', 100))
        timeframe = int(params.get('timeframe', 5))
        include_costs = bool(params.get('include_costs', True))
        enable_shorts = bool(params.get('enable_shorts', False))
        cooldown_bars = int(params.get('cooldown_bars', 3))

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
            return {'symbol': symbol, 'success': False, 'error': 'No data'}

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

        # A session that cannot hold slow+1 eligible bars can never produce a
        # crossover; without this the run ended as success=True/trades=0 and
        # the client saw only an empty result with no skip reason.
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

        if _candle_engine_selected():
            from ..candle_engine import CandleData

            trades = get_adapter("ema_cross").run_on_candles(
                CandleData.from_frame(df_copy),
                {
                    'ema_fast_period': ema_fast_period,
                    'ema_slow_period': ema_slow_period,
                    'stop_loss_pct': sl_pct,
                    'take_profit_pct': tp_pct,
                    'trade_size': trade_size,
                    'timeframe': timeframe,
                    'enable_shorts': enable_shorts,
                    'cooldown_bars': cooldown_bars,
                },
                symbol,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}
            trades = validate_trades(trades, context="ema_cross")
        else:
            trades = _legacy_trades_on_frame(
                df_copy, symbol,
                ema_fast_period=ema_fast_period, ema_slow_period=ema_slow_period,
                sl_pct=sl_pct, tp_pct=tp_pct, trade_size=trade_size,
                timeframe=timeframe, enable_shorts=enable_shorts,
                cooldown_bars=cooldown_bars,
            )
            if trades is None:
                return {'symbol': symbol, 'success': False, 'error': 'No bars'}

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


if _NAUTILUS_AVAILABLE:
    class EMACrossNautilusStrategy(Strategy):
        """EMA Crossover implementation using NautilusTrader."""

        def __init__(self, config: 'EMACrossConfig'):
            super().__init__(config)
            self._instrument_id = config.instrument_id
            self._bar_type = config.bar_type
            self._ema_fast_period = config.ema_fast_period
            self._ema_slow_period = config.ema_slow_period
            self._sl_pct = config.sl_pct
            self._tp_pct = config.tp_pct
            self._trade_size = config.trade_size
            self._enable_shorts = config.enable_shorts
            self._cooldown_bars = config.cooldown_bars
            self._historical_df = config.historical_df

            self._current_date = None
            self._entry_price = None
            self._position_side = None
            self._last_exit_bar = None
            self._bar_number = 0

            self.trades = []
            self._current_entry_time = None
            self._sl_price = None
            self._tp_price = None
            self._entry_ema_fast = None
            self._entry_ema_slow = None

            self._close_prices: List[float] = []
            self._prev_ema_fast = None
            self._prev_ema_slow = None

        def _clear_position_state(self):
            """Drop every per-position field (entry, SL/TP, entry EMAs)."""
            self._position_side = None
            self._entry_price = None
            self._current_entry_time = None
            self._sl_price = None
            self._tp_price = None
            self._entry_ema_fast = None
            self._entry_ema_slow = None

        def on_start(self):
            self.subscribe_bars(self._bar_type)

        def on_bar(self, bar):
            hour, minute, date = get_ist_time(bar.ts_event)
            cur_min = hour * 60 + minute
            close_f = float(bar.close)
            bar_time = datetime.fromtimestamp(bar.ts_event / 1_000_000_000, tz=timezone.utc)
            bar_time_ist = bar_time.astimezone(IST)

            self._bar_number += 1

            if self._current_date != date:
                if self._position_side is not None:
                    # No EOD bar on the previous session used to carry the
                    # position into a day whose EMA history restarts. Close it
                    # on the first bar we see, then force flat.
                    positions = self.cache.positions_open(instrument_id=self._instrument_id)
                    if positions:
                        ema_fast = calculate_ema(self._close_prices, self._ema_fast_period) if self._close_prices else 0.0
                        ema_slow = calculate_ema(self._close_prices, self._ema_slow_period) if self._close_prices else 0.0
                        self._exit(bar, positions[0], "EOD", bar_time_ist, ema_fast, ema_slow)
                self._clear_position_state()
                self._current_date = date
                self._last_exit_bar = None
                self._close_prices = []
                self._prev_ema_fast = None
                self._prev_ema_slow = None

            mkt_open = 9 * 60 + 15

            if cur_min < mkt_open:
                return

            if cur_min >= 14 * 60 + 45:
                positions = self.cache.positions_open(instrument_id=self._instrument_id)
                if positions:
                    ema_fast = calculate_ema(self._close_prices, self._ema_fast_period) if self._close_prices else 0.0
                    ema_slow = calculate_ema(self._close_prices, self._ema_slow_period) if self._close_prices else 0.0
                    self._exit(bar, positions[0], "EOD", bar_time_ist, ema_fast, ema_slow)
                return

            self._close_prices.append(close_f)

            if len(self._close_prices) < self._ema_slow_period:
                return

            ema_fast = calculate_ema(self._close_prices, self._ema_fast_period)
            ema_slow = calculate_ema(self._close_prices, self._ema_slow_period)

            positions = self.cache.positions_open(instrument_id=self._instrument_id)
            if positions:
                self._manage(bar, positions[0], bar_time_ist, ema_fast, ema_slow)
                return

            if self._prev_ema_fast is not None and self._prev_ema_slow is not None:
                bullish_cross = self._prev_ema_fast <= self._prev_ema_slow and ema_fast > ema_slow
                bearish_cross = self._prev_ema_fast >= self._prev_ema_slow and ema_fast < ema_slow

                if bullish_cross:
                    self._check_entry("LONG", close_f, bar_time_ist, ema_fast, ema_slow)
                elif bearish_cross and self._enable_shorts:
                    self._check_entry("SHORT", close_f, bar_time_ist, ema_fast, ema_slow)

            self._prev_ema_fast = ema_fast
            self._prev_ema_slow = ema_slow

        def _check_entry(self, side: str, close_f: float, bar_time_ist: datetime, ema_fast: float, ema_slow: float):
            if self._last_exit_bar is not None and self._cooldown_bars > 0:
                if (self._bar_number - self._last_exit_bar) < self._cooldown_bars:
                    return

            order_side = OrderSide.BUY if side == "LONG" else OrderSide.SELL
            order = self.order_factory.market(
                instrument_id=self._instrument_id,
                order_side=order_side,
                quantity=Quantity.from_str(str(self._trade_size)),
            )
            self.submit_order(order)
            self._position_side = side
            self._entry_price = close_f
            if side == "SHORT":
                self._sl_price = close_f * (1 + self._sl_pct / 100)
                self._tp_price = close_f * (1 - self._tp_pct / 100)
            else:
                self._sl_price = close_f * (1 - self._sl_pct / 100)
                self._tp_price = close_f * (1 + self._tp_pct / 100)
            self._current_entry_time = bar_time_ist
            self._entry_ema_fast = ema_fast
            self._entry_ema_slow = ema_slow

        def _manage(self, bar, position, bar_time_ist, ema_fast: float, ema_slow: float):
            cur_price = float(bar.close)

            if self._position_side == "SHORT":
                pnl_pct = ((self._entry_price - cur_price) / self._entry_price) * 100
            else:
                pnl_pct = ((cur_price - self._entry_price) / self._entry_price) * 100

            if pnl_pct >= self._tp_pct:
                self._exit(bar, position, "TP", bar_time_ist, ema_fast, ema_slow)
            elif pnl_pct <= -self._sl_pct:
                self._exit(bar, position, "SL", bar_time_ist, ema_fast, ema_slow)

        def _exit(self, bar, position, reason, bar_time_ist, ema_fast: float, ema_slow: float):
            cur_price = float(bar.close)
            pos_qty = int(float(position.quantity)) if position.quantity else 0

            if self._position_side == "SHORT":
                gross_pnl = (self._entry_price - cur_price) * abs(pos_qty)
                gross_pnl_pct = ((self._entry_price - cur_price) / self._entry_price) * 100
            else:
                gross_pnl = (cur_price - self._entry_price) * abs(pos_qty)
                gross_pnl_pct = ((cur_price - self._entry_price) / self._entry_price) * 100

            costs = calculate_trading_costs(
                self._entry_price, cur_price, abs(pos_qty), side=self._position_side or "LONG"
            )
            net_pnl = gross_pnl - costs['total_costs']
            net_pnl_pct = (net_pnl / (self._entry_price * abs(pos_qty))) * 100 if pos_qty != 0 else 0

            hold_minutes = 0
            if self._current_entry_time and bar_time_ist:
                hold_minutes = int((bar_time_ist - self._current_entry_time).total_seconds() / 60)

            entry_ema_fast = getattr(self, '_entry_ema_fast', None)
            entry_ema_slow = getattr(self, '_entry_ema_slow', None)
            if entry_ema_fast is None:
                entry_ema_fast = ema_fast
            if entry_ema_slow is None:
                entry_ema_slow = ema_slow
            _sl_price = getattr(self, '_sl_price', None)
            _tp_price = getattr(self, '_tp_price', None)
            if (_sl_price is None or _tp_price is None) and self._entry_price:
                _ep = float(self._entry_price)
                if self._position_side == "SHORT":
                    _sl_price = _ep * (1 + self._sl_pct / 100) if _sl_price is None else _sl_price
                    _tp_price = _ep * (1 - self._tp_pct / 100) if _tp_price is None else _tp_price
                else:
                    _sl_price = _ep * (1 - self._sl_pct / 100) if _sl_price is None else _sl_price
                    _tp_price = _ep * (1 + self._tp_pct / 100) if _tp_price is None else _tp_price

            self.trades.append({
                'entry_price': self._entry_price,
                'exit_price': cur_price,
                'entry_time': self._current_entry_time.strftime('%Y-%m-%dT%H:%M') if self._current_entry_time else None,
                'exit_time': bar_time_ist.strftime('%Y-%m-%dT%H:%M') if bar_time_ist else None,
                'quantity': abs(pos_qty),
                'gross_pnl': gross_pnl,
                'gross_pnl_pct': gross_pnl_pct,
                'trading_costs': costs['total_costs'],
                'net_pnl': net_pnl,
                'net_pnl_pct': net_pnl_pct,
                'exit_reason': reason,
                'hold_duration_minutes': hold_minutes,
                'date': self._current_entry_time.strftime('%Y-%m-%d') if self._current_entry_time else None,
                'side': self._position_side,
                'ema_fast': round(entry_ema_fast, 2),
                'ema_slow': round(entry_ema_slow, 2),
                'sl_price': round(_sl_price, 2) if isinstance(_sl_price, (int, float)) else None,
                'tp_price': round(_tp_price, 2) if isinstance(_tp_price, (int, float)) else None,
            })

            self.close_all_positions(self._instrument_id)
            self._clear_position_state()
            self._last_exit_bar = self._bar_number

        def on_stop(self):
            pass

        def on_reset(self):
            self._current_date = None
            self._last_exit_bar = None
            self._bar_number = 0
            self._clear_position_state()
            self._close_prices = []
            self._prev_ema_fast = None
            self._prev_ema_slow = None


    class EMACrossConfig(StrategyConfig, kw_only=True):
        """Configuration for EMA Crossover strategy."""
        instrument_id: InstrumentId
        bar_type: BarType
        ema_fast_period: int = 9
        ema_slow_period: int = 21
        sl_pct: float = 1.0
        tp_pct: float = 1.5
        trade_size: int = 100
        enable_shorts: bool = False
        cooldown_bars: int = 3
        historical_df: Optional[pd.DataFrame] = None
else:
    EMACrossNautilusStrategy = None
    EMACrossConfig = None
class EMACrossStrategy(BaseStrategy):
    """EMA Crossover Strategy - API wrapper."""

    @classmethod
    def get_name(cls) -> str:
        return "EMA Crossover"

    @classmethod
    def get_description(cls) -> str:
        return "EMA Crossover strategy. Long when fast EMA crosses above slow EMA, short when fast crosses below."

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
                default=0.5,
                min=0.1,
                max=3.0,
                step=0.1,
            ),
            StrategyParam(
                key='take_profit_pct',
                label='Take Profit %',
                type='number',
                default=1.5,
                min=0.3,
                max=5.0,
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
        ]

    def validate_params(self, params: Dict) -> List[str]:
        errors = []

        ema_fast = int(params.get('ema_fast_period', 9))
        ema_slow = int(params.get('ema_slow_period', 21))
        sl_pct = float(params.get('stop_loss_pct', 0.5))
        tp_pct = float(params.get('take_profit_pct', 1.5))
        try:
            timeframe = int(params.get('timeframe', 5))
        except (TypeError, ValueError):
            timeframe = -1  # fails the range check below instead of raising
        trade_size = int(params.get('trade_size', 100))
        cooldown_bars = int(params.get('cooldown_bars', 3))

        if ema_fast >= ema_slow:
            errors.append("Fast EMA Period must be less than Slow EMA Period")
        if ema_fast < 3 or ema_fast > 50:
            errors.append("Fast EMA Period must be between 3 and 50")
        if ema_slow < 10 or ema_slow > 200:
            errors.append("Slow EMA Period must be between 10 and 200")
        if sl_pct < 0.1 or sl_pct > 3.0:
            errors.append("Stop Loss % must be between 0.1 and 3.0")
        if tp_pct < 0.3 or tp_pct > 5.0:
            errors.append("Take Profit % must be between 0.3 and 5.0")
        if sl_pct >= tp_pct:
            errors.append("Stop Loss must be less than Take Profit")
        if timeframe < 1 or timeframe > 60:
            errors.append("Timeframe must be between 1 and 60 minutes")
        if trade_size < 1 or trade_size > 10000:
            errors.append("Trade Size must be between 1 and 10000")
        if cooldown_bars < 1 or cooldown_bars > 20:
            errors.append("Cooldown Bars must be between 1 and 20")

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
        # Same session reset and 09:15-14:45 eligibility as the signal path:
        # a continuous whole-frame EMA would leak warm-up across days and draw
        # pre-open/post-EOD bars the strategy never evaluates.
        ema_fast = [None if v is None else round(v, 2) for v in _session_ema_values(closes, ist_index, ema_fast_period)]
        ema_slow = [None if v is None else round(v, 2) for v in _session_ema_values(closes, ist_index, ema_slow_period)]

        return {
            'ema_series': [
                {'label': f'EMA {ema_fast_period}', 'color': '#10ac84', 'data': ema_fast},
                {'label': f'EMA {ema_slow_period}', 'color': '#ee5253', 'data': ema_slow},
            ]
        }

if not _NAUTILUS_AVAILABLE:
    EMACrossNautilusStrategy = None
    # EMACrossConfig may be guarded or not needed
