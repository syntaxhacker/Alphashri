"""
Chart Data Formatter

Converts backtest results to ECharts-compatible format for visualization.
"""

from bisect import bisect_right
from collections import OrderedDict
from datetime import datetime
from typing import Dict, List, Optional, Union
from pathlib import Path
import sys
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent))
import config


def _format_index_times(index) -> tuple[list[str], list[str], list[str]]:
    """Batch-format an index into (iso_times, dates, hhmm) lists.

    Handles DatetimeIndex (tz-aware/naive) with vectorized strftime and
    falls back to the original per-element behavior for generic indices.
    """
    if isinstance(index, pd.DatetimeIndex):
        idx = index
        if idx.tz is not None:
            idx = idx.tz_convert(config.IST).tz_localize(None)
        times = idx.strftime('%Y-%m-%dT%H:%M:%S').tolist()
        # Preserve sub-second precision when present (isoformat includes it).
        if len(idx) > 0 and ((idx.nanosecond % 1_000_000_000) != 0).any():
            times = [ts.isoformat() for ts in idx]
        dates = idx.strftime('%Y-%m-%d').tolist()
        time_strs = idx.strftime('%H:%M').tolist()
        return times, dates, time_strs

    times: list[str] = []
    dates: list[str] = []
    time_strs: list[str] = []
    for dt in index:
        if hasattr(dt, 'tz_convert') and getattr(dt, 'tz', None) is not None:
            dt = dt.tz_convert(config.IST).replace(tzinfo=None)
        times.append(dt.isoformat() if hasattr(dt, 'isoformat') else str(dt))
        dates.append(dt.strftime('%Y-%m-%d') if hasattr(dt, 'strftime') else str(dt)[:10])
        time_strs.append(dt.strftime('%H:%M') if hasattr(dt, 'strftime') else '00:00')
    return times, dates, time_strs


def format_candle_data(candle_data: Union[pd.DataFrame, Dict]) -> List[Dict]:
    """
    Convert DataFrame or dict to ECharts candlestick format.

    Args:
        candle_data: Either a DataFrame with open, high, low, close, volume columns,
                     or a dict with 'index', 'open', 'high', 'low', 'close', 'volume' lists

    Returns:
        List of candle data dicts

    Note: All times are in IST, no conversion needed.
    """
    candles = []

    # Handle dict format (from JSON serialization)
    if isinstance(candle_data, dict):
        indices = candle_data.get('index', [])
        opens = candle_data.get('open', [])
        highs = candle_data.get('high', [])
        lows = candle_data.get('low', [])
        closes = candle_data.get('close', [])
        volumes = candle_data.get('volume', [])
        n = len(indices)
        if n == 0:
            return candles

        # Fast path: batch-parse uniform, valid ISO timestamps.
        parsed = None
        try:
            parsed_candidate = pd.DatetimeIndex(pd.to_datetime(indices, errors='coerce'))
            if len(parsed_candidate) == n and not parsed_candidate.isna().any():
                parsed = parsed_candidate
        except Exception:
            parsed = None

        if parsed is not None:
            times, dates, time_strs = _format_index_times(parsed)
            for i in range(n):
                candles.append({
                    'time': times[i],
                    'date': dates[i],
                    'time_str': time_strs[i],
                    'open': float(opens[i]) if i < len(opens) else 0,
                    'high': float(highs[i]) if i < len(highs) else 0,
                    'low': float(lows[i]) if i < len(lows) else 0,
                    'close': float(closes[i]) if i < len(closes) else 0,
                    'volume': int(volumes[i]) if i < len(volumes) else 0,
                })
            return candles

        # Fallback: preserve original per-row behavior (skips invalid rows).
        for i in range(n):
            try:
                time_str = indices[i]
                dt = datetime.fromisoformat(time_str)
                if dt.tzinfo is not None:
                    dt = dt.astimezone(config.IST).replace(tzinfo=None)

                candles.append({
                    'time': dt.isoformat(),
                    'date': dt.strftime('%Y-%m-%d'),
                    'time_str': dt.strftime('%H:%M'),
                    'open': float(opens[i]) if i < len(opens) else 0,
                    'high': float(highs[i]) if i < len(highs) else 0,
                    'low': float(lows[i]) if i < len(lows) else 0,
                    'close': float(closes[i]) if i < len(closes) else 0,
                    'volume': int(volumes[i]) if i < len(volumes) else 0,
                })
            except:
                continue

        return candles

    # Handle DataFrame format with column arrays instead of one Series per row
    if candle_data.empty:
        return candles

    index = candle_data.index
    opens = candle_data['open'].to_numpy()
    highs = candle_data['high'].to_numpy()
    lows = candle_data['low'].to_numpy()
    closes = candle_data['close'].to_numpy()
    volumes = candle_data['volume'].to_numpy() if 'volume' in candle_data.columns else None

    times, dates, time_strs = _format_index_times(index)
    n = len(index)
    vol_arr = volumes

    for i in range(n):
        candles.append({
            'time': times[i],
            'date': dates[i],
            'time_str': time_strs[i],
            'open': float(opens[i]),
            'high': float(highs[i]),
            'low': float(lows[i]),
            'close': float(closes[i]),
            'volume': int(vol_arr[i]) if vol_arr is not None else 0,
        })

    return candles


def calculate_rsi_series(candles: List[Dict], period: int = 14) -> Dict:
    """RSI(period) aligned to ``candles`` — delegates to the canonical indicator."""
    from trading.indicators import rsi

    closes = [c["close"] for c in candles]
    if not closes:
        return {"period": period, "data": []}
    return {"period": period, "data": rsi(closes, period, full=True)}


def format_orb_zones(candles: List[Dict], or_minutes: int = 45) -> List[Dict]:
    """
    Calculate ORB zones for each trading day.

    Args:
        candles: List of candle data
        or_minutes: Opening range period in minutes

    Returns:
        List of ORB zone dicts per day
    """
    zones = []
    current_date = None
    or_candles = []

    market_open_minutes = 9 * 60 + 15  # 9:15 AM
    or_end_minutes = market_open_minutes + or_minutes

    for candle in candles:
        candle_date = candle['date']
        time_parts = candle['time_str'].split(':')
        candle_minutes = int(time_parts[0]) * 60 + int(time_parts[1])

        # New day
        if candle_date != current_date:
            # Process previous day's OR
            if or_candles and current_date:
                or_high = max(c['high'] for c in or_candles)
                or_low = min(c['low'] for c in or_candles)
                zones.append({
                    'date': current_date,
                    'or_high': round(or_high, 2),
                    'or_low': round(or_low, 2),
                    'or_end_time': f"{or_end_minutes // 60:02d}:{or_end_minutes % 60:02d}",
                })

            # Reset for new day
            current_date = candle_date
            or_candles = []

        # Collect OR candles
        if candle_minutes < or_end_minutes:
            or_candles.append(candle)

    # Process last day
    if or_candles and current_date:
        or_high = max(c['high'] for c in or_candles)
        or_low = min(c['low'] for c in or_candles)
        zones.append({
            'date': current_date,
            'or_high': round(or_high, 2),
            'or_low': round(or_low, 2),
            'or_end_time': f"{or_end_minutes // 60:02d}:{or_end_minutes % 60:02d}",
        })

    return zones


def format_trade_markers(trades: List[Dict], candles: Optional[List[Dict]] = None) -> List[Dict]:
    markers = []

    candle_time_map: Dict[str, int] = {}
    times_by_date: Dict[str, List[str]] = {}
    indices_by_date: Dict[str, List[int]] = {}
    contiguous_dates = True
    sorted_times = True
    last_date = None
    if candles:
        previous_time = None
        for i, c in enumerate(candles):
            candle_time_map[c['time'][:19]] = i
            time = c['time']
            date = c['date']
            if previous_time is not None and time < previous_time:
                sorted_times = False
            previous_time = time
            if date != last_date:
                if date in times_by_date:
                    contiguous_dates = False
                times_by_date[date] = []
                indices_by_date[date] = []
                last_date = date
            times_by_date[date].append(time)
            indices_by_date[date].append(i)
    use_bisect = sorted_times and contiguous_dates

    def _linear_find_idx(time_val: str) -> Optional[int]:
        trade_date = time_val[:10]
        best = -1
        for i, c in enumerate(candles):
            if c['date'] != trade_date:
                if best >= 0:
                    break
                continue
            if c['time'] <= time_val:
                best = i
            else:
                break
        return best if best >= 0 else None

    def _find_idx(time_val: str) -> Optional[int]:
        if not time_val:
            return None
        if candles is None:
            return None
        key = time_val[:19]
        if key in candle_time_map:
            return candle_time_map[key]
        if not use_bisect:
            return _linear_find_idx(time_val)
        trade_date = time_val[:10]
        times = times_by_date.get(trade_date)
        if not times:
            return None
        position = bisect_right(times, time_val) - 1
        if position < 0:
            return None
        return indices_by_date[trade_date][position]

    for idx, trade in enumerate(trades):
        entry_idx = _find_idx(trade.get('entry_time', ''))
        exit_idx = _find_idx(trade.get('exit_time', ''))

        markers.append({
            'trade_id': idx + 1,
            'type': 'entry',
            'time': trade.get('entry_time'),
            'date': trade.get('date'),
            'price': trade['entry_price'],
            'candle_idx': entry_idx,
            'marker': {
                'symbol': 'triangle',
                'color': '#2196F3',
                'size': 12,
            },
            'trade': {
                'entry_price': trade['entry_price'],
                'exit_price': trade['exit_price'],
                'entry_time': trade.get('entry_time'),
                'exit_time': trade.get('exit_time'),
                'quantity': trade['quantity'],
                'gross_pnl': trade['gross_pnl'],
                'trading_costs': trade['trading_costs'],
                'net_pnl': trade['net_pnl'],
                'net_pnl_pct': trade['net_pnl_pct'],
                'exit_reason': trade['exit_reason'],
                'hold_duration_minutes': trade.get('hold_duration_minutes', 0),
                'or_high': trade.get('or_high'),
                'or_low': trade.get('or_low'),
                'pp': trade.get('pp'),
                'r1': trade.get('r1'),
                's1': trade.get('s1'),
                'r2': trade.get('r2'),
                's2': trade.get('s2'),
                '52w_high': trade.get('52w_high') or trade.get('52w_high_entry'),
                'trailing_active': trade.get('trailing_active'),
                'side': trade.get('side'),
                'sl_price': trade.get('sl_price'),
                'tp_price': trade.get('tp_price'),
            }
        })

        exit_color = {
            'TP': '#4CAF50',
            'SL': '#F44336',
            'EOD': '#FFC107',
            'TRAILING_STOP': '#9C27B0',
            'MAX_HOLDING': '#FF9800',
            'NEW_52W_HIGH': '#00BCD4',
        }.get(trade['exit_reason'], '#FFC107')

        exit_date = trade.get('exit_time', '')[:10] if trade.get('exit_time') else trade.get('date', '')

        markers.append({
            'trade_id': idx + 1,
            'type': 'exit',
            'time': trade.get('exit_time'),
            'date': exit_date,
            'price': trade['exit_price'],
            'candle_idx': exit_idx,
            'marker': {
                'symbol': 'circle',
                'color': exit_color,
                'size': 10,
            },
            'trade': {
                'entry_price': trade['entry_price'],
                'exit_price': trade['exit_price'],
                'entry_time': trade.get('entry_time'),
                'exit_time': trade.get('exit_time'),
                'quantity': trade['quantity'],
                'gross_pnl': trade['gross_pnl'],
                'trading_costs': trade['trading_costs'],
                'net_pnl': trade['net_pnl'],
                'net_pnl_pct': trade['net_pnl_pct'],
                'exit_reason': trade['exit_reason'],
                'hold_duration_minutes': trade.get('hold_duration_minutes', 0),
                'or_high': trade.get('or_high'),
                'or_low': trade.get('or_low'),
                'pp': trade.get('pp'),
                'r1': trade.get('r1'),
                's1': trade.get('s1'),
                'r2': trade.get('r2'),
                's2': trade.get('s2'),
                '52w_high': trade.get('52w_high') or trade.get('52w_high_entry'),
                'trailing_active': trade.get('trailing_active'),
                'side': trade.get('side'),
                'sl_price': trade.get('sl_price'),
                'tp_price': trade.get('tp_price'),
            }
        })

    return markers


def extract_pivot_levels(trades: List[Dict]) -> List[Dict]:
    """
    Extract pivot levels from trades (for S/R Breakout strategy).
    Pivot levels are the same for all trades on the same day.

    Args:
        trades: List of trade dicts from backtest

    Returns:
        List of pivot level dicts per day
    """
    levels_by_date = {}

    for trade in trades:
        date = trade.get('date')
        pp = trade.get('pp')
        r1 = trade.get('r1')
        s1 = trade.get('s1')

        # Only process if pivot data exists
        if date and pp is not None and r1 is not None and s1 is not None:
            if date not in levels_by_date:
                levels_by_date[date] = {
                    'date': date,
                    'date_raw': date,
                    'pp': round(pp, 2),
                    'r1': round(r1, 2),
                    's1': round(s1, 2),
                    'r2': round(trade.get('r2'), 2) if trade.get('r2') else None,
                    's2': round(trade.get('s2'), 2) if trade.get('s2') else None,
                }

    return list(levels_by_date.values())


def extract_52w_levels(trades: List[Dict]) -> List[Dict]:
    """
    Extract 52W high levels from trades (for 52W Chaser strategy).

    Args:
        trades: List of trade dicts from backtest

    Returns:
        List of 52W level dicts per trade
    """
    levels = []

    for trade in trades:
        date = trade.get('date')
        high_52w = trade.get('52w_high')

        if date and high_52w is not None:
            levels.append({
                'date': date,
                'date_raw': date,
                '52w_high': round(high_52w, 2),
                'trailing_active': trade.get('trailing_active', False),
            })

    return levels


def calculate_52w_high_series(candles_df: pd.DataFrame, period: int = 252) -> List[Dict]:
    """
    Calculate rolling 52-week high for each candle.

    Args:
        candles_df: DataFrame with OHLCV data (indexed by time) or dict format
        period: Rolling period in days (default 252 trading days = ~1 year)

    Returns:
        List of dicts with date and 52w_high for each candle
    """
    if candles_df is None:
        return []

    # Handle dict format first (before checking .empty which fails on dict)
    if isinstance(candles_df, dict):
        highs = candles_df.get('high', [])
        indices = candles_df.get('index', [])
        if not highs or not indices:
            return []

        # Convert to series for rolling calculation
        rolling_high = pd.Series(highs).rolling(window=period, min_periods=1).max().to_numpy()

        n = len(indices)
        parsed = None
        try:
            parsed_candidate = pd.DatetimeIndex(pd.to_datetime(indices, errors='coerce'))
            if len(parsed_candidate) == n and not parsed_candidate.isna().any():
                parsed = parsed_candidate
        except Exception:
            parsed = None

        if parsed is not None:
            _, dates, _ = _format_index_times(parsed)
            return [
                {
                    'date': dates[i],
                    'date_raw': dates[i],
                    '52w_high': round(float(rolling_high[i]), 2),
                }
                for i in range(n)
            ]

        # Fallback: preserve original per-row behavior (skips invalid rows).
        levels = []
        for i, idx in enumerate(indices):
            try:
                dt = datetime.fromisoformat(str(idx))
                if dt.tzinfo is not None:
                    dt = dt.astimezone(config.IST).replace(tzinfo=None)
                date_str = dt.strftime('%Y-%m-%d')
                levels.append({
                    'date': date_str,
                    'date_raw': date_str,
                    '52w_high': round(float(rolling_high[i]), 2),
                })
            except:
                continue
        return levels

    # Handle DataFrame format
    if candles_df.empty:
        return []

    rolling_high = candles_df['high'].rolling(window=period, min_periods=1).max().to_numpy()
    index = candles_df.index

    if isinstance(index, pd.DatetimeIndex):
        idx = index
        if idx.tz is not None:
            idx = idx.tz_convert(config.IST).tz_localize(None)
        dates = idx.strftime('%Y-%m-%d').tolist()
    else:
        dates = []
        for dt in index:
            if hasattr(dt, 'tz_convert') and getattr(dt, 'tz', None) is not None:
                dt = dt.tz_convert(config.IST).replace(tzinfo=None)
            dates.append(dt.strftime('%Y-%m-%d') if hasattr(dt, 'strftime') else str(dt)[:10])

    return [
        {
            'date': dates[i],
            'date_raw': dates[i],
            '52w_high': round(float(rolling_high[i]), 2),
        }
        for i in range(len(dates))
    ]


# --- Bounded memo for the per-symbol chart payload ---------------------------
# ``build_chart_data_for_symbol`` is called repeatedly with unchanged inputs
# (a fresh backtest run and then the cached response path, plus per-symbol
# chart requests), while candle formatting, ORB zones, trade markers, 52W
# levels and RSI are pure functions of those inputs. Entries are keyed by a
# content fingerprint, so an in-place edit of the candles/trades (or a
# recycled ``id``) misses instead of serving stale data; ``visuals`` is a
# pass-through and therefore never part of the key. Hits return a one-level
# copy, so a caller mutating the payload it received cannot poison the memo.
# Bounded because every entry holds a full per-symbol payload.
_CHART_MEMO_MAX = 4
_CHART_MEMO: "OrderedDict[tuple, Dict]" = OrderedDict()


def _sequence_fingerprint(values) -> Optional[int]:
    """Hash of one candle array; falls back to ``repr`` for unhashable rows."""
    try:
        return hash(tuple(values))
    except TypeError:
        try:
            return hash(repr(values))
        except Exception:
            return None


def _candles_fingerprint(candles_df) -> Optional[tuple]:
    """Content fingerprint of the candle input, or ``None`` to skip the memo.

    A DataFrame is fingerprinted on everything the derivations read: column
    names, length, index instants + tz-awareness and the float values. A dict
    is fingerprinted on its six parallel arrays. Equal fingerprints mean equal
    chart output, so this is safe even when an object id is recycled.
    """
    try:
        if isinstance(candles_df, dict):
            parts = []
            for name in ('index', 'open', 'high', 'low', 'close', 'volume'):
                digest = _sequence_fingerprint(candles_df.get(name, []))
                if digest is None:
                    return None
                parts.append(digest)
            return ('dict', *parts)

        if not isinstance(candles_df, pd.DataFrame):
            return None
        index = candles_df.index
        if not isinstance(index, pd.DatetimeIndex):
            return None
        values = candles_df.to_numpy(dtype='float64', copy=False)
        return (
            'frame',
            tuple(str(c) for c in candles_df.columns),
            len(candles_df),
            # tz-aware indexes format by instant; naive ones by wall time.
            index.tz is not None,
            hash(index.asi8.tobytes()),
            hash(values.tobytes()),
        )
    except Exception:
        return None


def _trades_fingerprint(trades) -> Optional[int]:
    """Content fingerprint of the trades list (list identity alone is unsafe)."""
    try:
        return hash(repr(trades))
    except Exception:
        return None


def _chart_memo_get(key: tuple) -> Optional[Dict]:
    try:
        value = _CHART_MEMO.get(key)
        if value is not None:
            _CHART_MEMO.move_to_end(key)
        return value
    except Exception:
        return None


def _chart_memo_put(key: tuple, value: Dict) -> None:
    try:
        _CHART_MEMO[key] = value
        _CHART_MEMO.move_to_end(key)
        while len(_CHART_MEMO) > _CHART_MEMO_MAX:
            _CHART_MEMO.popitem(last=False)
    except Exception:
        pass


def _copy_chart_payload(value: Dict) -> Dict:
    """One-level copy of a memoized payload: containers and every entry dict.

    Leaf values are immutable (str/int/float/None), so the caller never shares
    a mutable structure with the memo.
    """
    out = dict(value)
    out['candles'] = [dict(c) for c in value['candles']]
    out['orb_zones'] = [dict(zone) for zone in value['orb_zones']]
    out['pivot_levels'] = [dict(level) for level in value['pivot_levels']]
    out['week52_levels'] = [dict(level) for level in value['week52_levels']]
    out['trades'] = [
        {**marker, 'marker': dict(marker['marker']), 'trade': dict(marker['trade'])}
        for marker in value['trades']
    ]
    rsi = value['rsi']
    out['rsi'] = {'period': rsi['period'], 'data': list(rsi['data'])}
    out['date_range'] = dict(value['date_range'])
    return out


def build_chart_data_for_symbol(
    symbol: str,
    candles_df: pd.DataFrame,
    trades: List[Dict],
    or_minutes: int = 45,
    include_52w_line: bool = False,
    visuals=None,
    timeframe=None
) -> Dict:
    memo_key = None
    candles_fp = _candles_fingerprint(candles_df)
    trades_fp = _trades_fingerprint(trades)
    if candles_fp is not None and trades_fp is not None:
        memo_key = (
            symbol,
            candles_fp,
            trades_fp,
            or_minutes,
            include_52w_line,
            timeframe,
            # formatting depends on config.IST; keep a runtime change a miss
            str(getattr(config, 'IST', None)),
        )
        cached = _chart_memo_get(memo_key)
        if cached is not None:
            result = _copy_chart_payload(cached)
            result['visuals'] = visuals
            return result

    candles = format_candle_data(candles_df)
    orb_zones = format_orb_zones(candles, or_minutes)
    trade_markers = format_trade_markers(trades, candles)
    pivot_levels = extract_pivot_levels(trades)

    if include_52w_line and len(candles) >= 252:
        week52_levels = calculate_52w_high_series(candles_df, period=252)
    else:
        week52_levels = extract_52w_levels(trades)

    if candles:
        start_date = candles[0]['date']
        end_date = candles[-1]['date']
    else:
        start_date = None
        end_date = None

    if timeframe is None and len(candles) >= 2:
        try:
            _t0 = datetime.fromisoformat(candles[0]['time'])
            _t1 = datetime.fromisoformat(candles[1]['time'])
            _delta_min = (_t1 - _t0).total_seconds() / 60
            timeframe = int(_delta_min) if float(_delta_min).is_integer() and _delta_min > 0 else (_delta_min if _delta_min > 0 else None)
        except Exception:
            timeframe = None

    result = {
        'symbol': symbol,
        'timeframe': timeframe,
        'candles': candles,
        'orb_zones': orb_zones,
        'pivot_levels': pivot_levels,
        'week52_levels': week52_levels,
        'trades': trade_markers,
        'date_range': {
            'start': start_date,
            'end': end_date,
        },
        'total_candles': len(candles),
        'total_trades': len(trades),
        'visuals': visuals,
        'rsi': calculate_rsi_series(candles, period=14),
    }

    if memo_key is not None:
        # Store a detached copy: the caller owns (and may mutate) ``result``.
        stored = _copy_chart_payload(result)
        stored['visuals'] = None
        _chart_memo_put(memo_key, stored)

    return result


def build_echarts_series(chart_data: Dict) -> Dict:
    """
    Build ECharts series configuration from chart data.

    Args:
        chart_data: Output from build_chart_data_for_symbol

    Returns:
        Dict with series configuration for ECharts
    """
    candles = chart_data['candles']
    orb_zones = chart_data['orb_zones']
    trades = chart_data['trades']

    # Candlestick data [open, close, low, high]
    candlestick_data = [
        [c['open'], c['close'], c['low'], c['high']]
        for c in candles
    ]

    # Time axis data
    time_data = [c['time'] for c in candles]

    # Entry markers
    entry_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'entry'
    ]

    # Exit markers by type
    tp_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'exit' and t['trade']['exit_reason'] == 'TP'
    ]

    sl_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'exit' and t['trade']['exit_reason'] == 'SL'
    ]

    eod_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'exit' and t['trade']['exit_reason'] == 'EOD'
    ]

    # 52W Chaser exit markers
    trailing_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'exit' and t['trade']['exit_reason'] == 'TRAILING_STOP'
    ]

    max_hold_markers = [
        {
            'value': [t['time'], t['price']],
            'itemStyle': {'color': t['marker']['color']},
            'symbol': t['marker']['symbol'],
            'symbolSize': t['marker']['size'],
            'trade': t['trade'],
        }
        for t in trades if t['type'] == 'exit' and t['trade']['exit_reason'] == 'MAX_HOLDING'
    ]

    # ORB zone lines (markLine data)
    orb_high_lines = []
    orb_low_lines = []
    first_candle_by_date = {}
    for candle in candles:
        first_candle_by_date.setdefault(candle['date'], candle)

    for zone in orb_zones:
        day_candle = first_candle_by_date.get(zone['date'])
        if day_candle is not None:
            # ORB High line from OR end to last candle of day
            orb_high_lines.append({
                'coord': [day_candle['time'], zone['or_high']],
                'lineStyle': {'type': 'dashed', 'color': '#4CAF50', 'width': 1},
            })
            # ORB Low line
            orb_low_lines.append({
                'coord': [day_candle['time'], zone['or_low']],
                'lineStyle': {'type': 'dashed', 'color': '#F44336', 'width': 1},
            })

    return {
        'xAxisData': time_data,
        'candlestick': candlestick_data,
        'series': {
            'candlestick': {
                'name': 'Price',
                'type': 'candlestick',
                'data': candlestick_data,
                'itemStyle': {
                    'color': '#4CAF50',
                    'color0': '#F44336',
                    'borderColor': '#4CAF50',
                    'borderColor0': '#F44336',
                }
            },
            'entry': {
                'name': 'Entry',
                'type': 'scatter',
                'data': entry_markers,
            },
            'tp_exit': {
                'name': 'TP Exit',
                'type': 'scatter',
                'data': tp_markers,
            },
            'sl_exit': {
                'name': 'SL Exit',
                'type': 'scatter',
                'data': sl_markers,
            },
            'eod_exit': {
                'name': 'EOD Exit',
                'type': 'scatter',
                'data': eod_markers,
            },
            'trailing_exit': {
                'name': 'Trailing Stop',
                'type': 'scatter',
                'data': trailing_markers,
            },
            'max_hold_exit': {
                'name': 'Max Holding',
                'type': 'scatter',
                'data': max_hold_markers,
            },
        },
        'orb_zones': orb_zones,
    }
