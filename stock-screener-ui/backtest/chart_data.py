"""
Chart Data Formatter

Converts backtest results to ECharts-compatible format for visualization.
"""

from bisect import bisect_right
from collections import OrderedDict
from copy import deepcopy
from dataclasses import asdict, is_dataclass
from datetime import datetime
import logging
import math
from typing import Dict, List, Optional, Union
from pathlib import Path
import sys
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent))
import config
from backtest.candle_engine import TRADE_METRIC_KEYS

logger = logging.getLogger(__name__)

# Cap for chart-detected pattern overlays: keep only the latest few hits so a
# long backtest window cannot bloat the chart payload.
_DETECTED_OVERLAY_CAP = 3
# Detector input cap: long 5m frames (~4.5k bars) spend ~1.5s per symbol in
# detect_patterns. Overlays are computed on the newest 800 bars only and the
# chart payload's ``patterns_truncated`` flag names that window honestly.
_DETECT_BARS_CAP = 800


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


def _index_is_intraday(index) -> bool:
    """True when the bars are spaced closer than a day (5m/1h, not 1D/1W).

    Uses the smallest positive gap so a short frame spanning an overnight or
    weekend break is still recognised as intraday.
    """
    idx = pd.DatetimeIndex(index)
    if len(idx) < 2:
        return False
    deltas = pd.Series(idx).diff().dropna()
    positive = deltas[deltas > pd.Timedelta(0)]
    if positive.empty:
        return False
    return bool(positive.min() < pd.Timedelta(days=1))


def format_chart_index_times(index) -> List[str]:
    """IST ISO timestamps for a chart payload index, in bar order.

    Intraday frames keep every bar's real clock time (a 5m series must not
    collapse to one midnight stamp per session); daily and coarser frames keep
    the session-date midnight form the trade markers align on.
    """
    idx = pd.DatetimeIndex(index)
    if len(idx) == 0:
        return []
    if idx.tz is None:
        idx_ist = idx.tz_localize("UTC").tz_convert(config.IST)
    else:
        idx_ist = idx.tz_convert(config.IST)
    if _index_is_intraday(idx):
        return [ts.strftime('%Y-%m-%dT%H:%M:%S') for ts in idx_ist]
    return [f"{ts.date().isoformat()}T00:00:00" for ts in idx_ist]


def _trade_window_date(trade: Dict, keys) -> Optional[str]:
    for key in keys:
        value = trade.get(key)
        if value in (None, ''):
            continue
        text = str(value)
        if len(text) >= 10:
            return text[:10]
    return None


def clip_trades_to_window(trades: List[Dict], candle_index) -> List[Dict]:
    """Keep only trades whose entry and exit dates sit inside the candle window.

    A trimmed chart payload has no bar to draw a marker on for a trade outside
    it, so the trade is dropped instead of emitting a marker at a timestamp the
    axis does not contain. Trades without any usable timestamp are kept
    unchanged (nothing to judge them by).
    """
    if not trades:
        return []
    stamps = [str(stamp) for stamp in (candle_index or []) if stamp]
    if not stamps:
        return list(trades)
    start, end = stamps[0][:10], stamps[-1][:10]
    kept: List[Dict] = []
    for trade in trades:
        if not isinstance(trade, dict):
            kept.append(trade)
            continue
        entry = _trade_window_date(
            trade, ('entry_time', 'entry_date', 'date', 'signal_date')
        )
        exit_ = _trade_window_date(trade, ('exit_time', 'exit_date')) or entry
        if entry is None or (start <= entry <= end and start <= exit_ <= end):
            kept.append(trade)
    return kept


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


def candles_payload_from_frame(candles_df: pd.DataFrame) -> Optional[Dict]:
    """Serialize an OHLCV frame to the array-dict shape backtest responses carry.

    Week-42 strategies return only a compact 30-close stub for their result;
    the API hydrates that stub from the same cached daily frame so chart data
    has real OHLCV and covers the signal window. Timestamps use IST wall time
    so daily bars read back at their session date, matching marker dates.
    """
    if not isinstance(candles_df, pd.DataFrame) or candles_df.empty:
        return None
    required = ('open', 'high', 'low', 'close')
    if any(col not in candles_df.columns for col in required):
        return None
    times, _, _ = _format_index_times(candles_df.index)
    volume = candles_df['volume'] if 'volume' in candles_df.columns else None
    count = len(candles_df)
    return {
        'index': [str(t)[:19] for t in times],
        'open': [float(v) for v in candles_df['open'].tolist()],
        'high': [float(v) for v in candles_df['high'].tolist()],
        'low': [float(v) for v in candles_df['low'].tolist()],
        'close': [float(v) for v in candles_df['close'].tolist()],
        'volume': [float(v) for v in volume.tolist()] if volume is not None else [0.0] * count,
    }


def calculate_rsi_series(candles: List[Dict], period: int = 14) -> Dict:
    """RSI(period) aligned to ``candles`` — delegates to the canonical indicator."""
    from trading.indicators import rsi

    closes = [c["close"] for c in candles]
    if not closes:
        return {"period": period, "data": []}
    return {"period": period, "data": rsi(closes, period, full=True)}


MARKET_OPEN_MINUTES = 9 * 60 + 15  # 9:15 AM IST


def _time_str_minutes(candle: Dict) -> Optional[int]:
    """Minutes since midnight for a candle's ``time_str`` (None if invalid)."""
    try:
        hh, mm = candle['time_str'].split(':')[:2]
        return int(hh) * 60 + int(mm)
    except (KeyError, ValueError, AttributeError, TypeError):
        return None


def _infer_bar_spacing_minutes(candles: List[Dict]) -> Optional[int]:
    """Smallest positive gap between consecutive candles on the same day."""
    spacing = None
    prev_date = None
    prev_minutes = None
    for candle in candles:
        date = candle.get('date')
        minutes = _time_str_minutes(candle)
        if minutes is None:
            prev_date, prev_minutes = date, None
            continue
        if date == prev_date and prev_minutes is not None:
            gap = minutes - prev_minutes
            if gap > 0 and (spacing is None or gap < spacing):
                spacing = gap
        prev_date, prev_minutes = date, minutes
    return spacing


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
    if not candles:
        return zones

    # A bar that spans the whole opening range cannot be split into
    # "inside OR" / "after OR" price action, so no honest zone can be derived.
    spacing = _infer_bar_spacing_minutes(candles)
    if spacing is not None and spacing >= or_minutes:
        return zones

    current_date = None
    or_candles = []

    or_end_minutes = MARKET_OPEN_MINUTES + or_minutes

    for candle in candles:
        candle_date = candle['date']
        candle_minutes = _time_str_minutes(candle)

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

        # Collect OR candles: real session bars only. Daily bars report
        # time_str "00:00" and must not be treated as an opening-range bar.
        if candle_minutes is not None and MARKET_OPEN_MINUTES <= candle_minutes < or_end_minutes:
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


def _session_date(trade: Dict) -> Optional[str]:
    """Best-effort session date for a trade record."""
    return (
        trade.get('date')
        or trade.get('entry_date')
        or ((trade.get('entry_time') or '')[:10] or None)
    )


def build_session_or_map(trades: List[Dict], candles: List[Dict],
                         or_minutes: int = 45) -> Dict[str, Dict]:
    """One opening range per session, shared by ORB zones and trade markers.

    The strategy's recorded ``or_high``/``or_low`` win over values re-derived
    from the display candles, so the zone does not drift with timeframe or
    candle trimming.
    """
    sessions = {z['date']: z for z in format_orb_zones(candles, or_minutes)}
    or_end = MARKET_OPEN_MINUTES + or_minutes
    or_end_time = f"{or_end // 60:02d}:{or_end % 60:02d}"

    for trade in trades or []:
        date = _session_date(trade)
        or_high = trade.get('or_high')
        or_low = trade.get('or_low')
        if not date or or_high is None or or_low is None:
            continue
        sessions[date] = {
            'date': date,
            'or_high': round(float(or_high), 2),
            'or_low': round(float(or_low), 2),
            'or_end_time': or_end_time,
        }
    return sessions


def _optional_trade_metrics(trade: Dict) -> Dict:
    """Additive risk/capital/points/ticks fields, present only when recorded."""
    return {key: trade[key] for key in TRADE_METRIC_KEYS if key in trade}


def format_trade_markers(trades: List[Dict], candles: Optional[List[Dict]] = None,
                         or_by_date: Optional[Dict[str, Dict]] = None) -> List[Dict]:
    markers = []

    candle_time_map: Dict[str, int] = {}
    candle_time_by_date: Dict[str, str] = {}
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
            candle_time_by_date.setdefault(date, time)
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
        key = str(time_val)
        # Trade timestamps are minute-precision; candle stamps carry seconds.
        if len(key) == 16:
            key = f"{key}:00"
        key = key[:19]
        if key in candle_time_map:
            return candle_time_map[key]
        if not use_bisect:
            return _linear_find_idx(key)
        trade_date = key[:10]
        times = times_by_date.get(trade_date)
        if not times:
            return None
        position = bisect_right(times, key) - 1
        if position < 0:
            return None
        return indices_by_date[trade_date][position]

    def _resolve_trade_time(value) -> Optional[str]:
        if value in (None, ''):
            return None
        raw = str(value)
        if len(raw) == 10:
            # Date-only trades land on the session's first real candle; never
            # fabricate a midnight stamp the axis may not contain.
            return candle_time_by_date.get(raw) or raw
        return raw

    def _resolve_net_pnl_pct(trade: Dict):
        value = trade.get('net_pnl_pct')
        if value is not None:
            return value
        try:
            entry_price = float(trade.get('entry_price') or 0)
            quantity = abs(float(trade.get('quantity') or 0))
            net_pnl = float(trade.get('net_pnl') or 0)
        except (TypeError, ValueError):
            return 0.0
        if entry_price <= 0 or quantity <= 0:
            return 0.0
        return round(net_pnl / (entry_price * quantity) * 100, 2)

    def _resolve_hold_minutes(trade: Dict):
        value = trade.get('hold_duration_minutes')
        if value is not None:
            return value
        hold_days = trade.get('hold_days')
        if hold_days is not None:
            try:
                return int(round(float(hold_days) * 1440))
            except (TypeError, ValueError):
                return 0
        return 0

    for idx, trade in enumerate(trades):
        # Week-42 trades are date-only (entry_date/exit_date); legacy records
        # carry hold_days instead of hold_duration_minutes. Resolve them
        # against the daily candles so markers land on the right bars.
        entry_time = _resolve_trade_time(
            trade.get('entry_time') or trade.get('entry_date')
        )
        exit_time = _resolve_trade_time(
            trade.get('exit_time') or trade.get('exit_date')
        )
        entry_idx = _find_idx(entry_time or '')
        exit_idx = _find_idx(exit_time or '')
        entry_date = (
            trade.get('date')
            or trade.get('entry_date')
            or (entry_time[:10] if entry_time else None)
        )
        exit_date = (
            trade.get('exit_date')
            or (exit_time[:10] if exit_time else None)
            or trade.get('date', '')
        )
        net_pnl_pct = _resolve_net_pnl_pct(trade)
        hold_minutes = _resolve_hold_minutes(trade)
        session_or = (or_by_date or {}).get(entry_date) or {}
        or_high = session_or.get('or_high', trade.get('or_high'))
        or_low = session_or.get('or_low', trade.get('or_low'))

        markers.append({
            'trade_id': idx + 1,
            'type': 'entry',
            'time': entry_time,
            'date': entry_date,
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
                'entry_time': entry_time,
                'exit_time': exit_time,
                'quantity': trade['quantity'],
                'gross_pnl': trade['gross_pnl'],
                'gross_pnl_pct': trade.get('gross_pnl_pct'),
                'trading_costs': trade['trading_costs'],
                'net_pnl': trade['net_pnl'],
                'net_pnl_pct': net_pnl_pct,
                'exit_reason': trade['exit_reason'],
                'hold_duration_minutes': hold_minutes,
                'or_high': or_high,
                'or_low': or_low,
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
                'pattern_id': trade.get('pattern_id'),
                'pattern_name': trade.get('pattern_name'),
                'matched_patterns': trade.get('matched_patterns'),
                'matched_pattern_names': trade.get('matched_pattern_names'),
                'match_mode': trade.get('match_mode'),
                'signal_date': trade.get('signal_date'),
                **_optional_trade_metrics(trade),
            }
        })

        exit_color = {
            'TP': '#4CAF50',
            'TARGET': '#4CAF50',
            'SL': '#F44336',
            'EOD': '#FFC107',
            'WEEK_END': '#FFC107',
            'TRAILING_STOP': '#9C27B0',
            'MAX_HOLDING': '#FF9800',
            'VOL_FAIL': '#FF9800',
            'NEW_52W_HIGH': '#00BCD4',
        }.get(trade['exit_reason'], '#FFC107')

        markers.append({
            'trade_id': idx + 1,
            'type': 'exit',
            'time': exit_time,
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
                'entry_time': entry_time,
                'exit_time': exit_time,
                'quantity': trade['quantity'],
                'gross_pnl': trade['gross_pnl'],
                'gross_pnl_pct': trade.get('gross_pnl_pct'),
                'trading_costs': trade['trading_costs'],
                'net_pnl': trade['net_pnl'],
                'net_pnl_pct': net_pnl_pct,
                'exit_reason': trade['exit_reason'],
                'hold_duration_minutes': hold_minutes,
                'or_high': or_high,
                'or_low': or_low,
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
                'pattern_id': trade.get('pattern_id'),
                'pattern_name': trade.get('pattern_name'),
                'matched_patterns': trade.get('matched_patterns'),
                'matched_pattern_names': trade.get('matched_pattern_names'),
                'match_mode': trade.get('match_mode'),
                'signal_date': trade.get('signal_date'),
                **_optional_trade_metrics(trade),
            }
        })

    return markers


def _normalize_pattern_geometry(raw: Dict) -> Optional[Dict]:
    """Flatten one detector hit / ``pattern_geometry`` dict to chart overlay shape."""
    if not isinstance(raw, dict):
        return None
    pid = str(raw.get("pattern_id") or "").strip()
    if not pid:
        return None
    trendlines: List[List[Dict]] = []
    raw_lines = raw.get("trendlines")
    if isinstance(raw_lines, (list, tuple)):
        for line in raw_lines:
            if not isinstance(line, (list, tuple)):
                continue
            points = []
            for point in line:
                if not isinstance(point, dict):
                    continue
                stamp = point.get("t")
                try:
                    price = float(point.get("price"))
                except (TypeError, ValueError):
                    continue
                if stamp is None or not math.isfinite(price):
                    continue
                points.append({"t": str(stamp), "price": price})
            if len(points) >= 2:
                trendlines.append(points)
    pivots: List[Dict] = []
    raw_pivots = raw.get("pivots")
    if isinstance(raw_pivots, (list, tuple)):
        for point in raw_pivots:
            if not isinstance(point, dict):
                continue
            stamp = point.get("t")
            try:
                price = float(point.get("price"))
            except (TypeError, ValueError):
                continue
            if stamp is None or not math.isfinite(price):
                continue
            item = {"t": str(stamp), "price": price}
            if point.get("kind") in ("high", "low"):
                item["kind"] = point["kind"]
            pivots.append(item)
    pattern: Dict = {
        "pattern_id": pid,
        "pattern_name": str(raw.get("pattern_name") or pid),
        "trendlines": trendlines,
        "pivots": pivots,
    }
    for key in ("direction", "status", "quality", "start_date", "end_date", "notes"):
        value = raw.get(key)
        if value not in (None, ""):
            pattern[key] = str(value)
    for key in (
        "confidence", "start_price", "end_price", "breakout_level",
        "target", "stop", "rr",
    ):
        value = raw.get(key)
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(number):
            pattern[key] = number
    return pattern


def extract_pattern_overlays(trades: List[Dict]) -> List[Dict]:
    """Pattern boundary geometry for each trade, keyed by 1-based trade_id.

    The pattern backtest adapter stores the full detector hit geometry
    (trendlines/pivots/levels) on each trade as ``pattern_geometry``. This
    flattens it into a chart-friendly list so the frontend can draw the same
    pattern shapes shown on the Patterns chart dock. Legacy trades without
    geometry are skipped (no invented lines).
    """
    overlays: List[Dict] = []
    if not isinstance(trades, list):
        return overlays
    for idx, trade in enumerate(trades):
        if not isinstance(trade, dict):
            continue
        raw_patterns = trade.get("pattern_geometry")
        if isinstance(raw_patterns, dict):
            raw_patterns = [raw_patterns]
        if not isinstance(raw_patterns, (list, tuple)):
            continue
        patterns: List[Dict] = []
        for raw in raw_patterns:
            pattern = _normalize_pattern_geometry(raw)
            if pattern is not None:
                patterns.append(pattern)
        if not patterns:
            continue
        overlays.append({
            "trade_id": idx + 1,
            "pattern_id": trade.get("pattern_id"),
            "pattern_name": trade.get("pattern_name"),
            "signal_date": trade.get("signal_date"),
            "match_mode": trade.get("match_mode"),
            "patterns": patterns,
        })
    return overlays


def _pattern_timeframe_for_backtest(timeframe, candles_df=None) -> Optional[str]:
    """Map a backtest timeframe (minutes, float or id) to a chart_patterns tf id."""
    try:
        from chart_patterns.timeframes import TIMEFRAMES, get_timeframe, resolve_timeframe_id
    except Exception:
        return None

    candidate = timeframe
    if candidate is None and candles_df is not None and getattr(candles_df, "empty", True) is False:
        try:
            index = pd.DatetimeIndex(candles_df.index)
            if len(index) >= 2:
                delta_min = (index[1] - index[0]).total_seconds() / 60
                if float(delta_min).is_integer() and delta_min > 0:
                    candidate = int(delta_min)
        except Exception:
            candidate = None
    if candidate is None or isinstance(candidate, bool):
        return None

    minutes_to_id = {spec.minutes: spec.id for spec in TIMEFRAMES}
    minutes: Optional[int] = None
    if isinstance(candidate, (int, float)):
        if float(candidate).is_integer():
            minutes = int(candidate)
    elif isinstance(candidate, str):
        text = candidate.strip()
        if text.lower() in ("daily", "day", "1d", "d"):
            return "1D"
        try:
            minutes = int(float(text))
        except ValueError:
            try:
                tf_id = resolve_timeframe_id(text)
                get_timeframe(tf_id)
                return tf_id
            except ValueError:
                return None
    else:
        return None

    tf_id = minutes_to_id.get(minutes) if minutes is not None else None
    if tf_id is None:
        return None
    try:
        get_timeframe(tf_id)
        return tf_id
    except ValueError:
        return None


def _candles_frame_from_payload(candles: Dict) -> Optional[pd.DataFrame]:
    """Reconstruct a UTC-indexed OHLCV frame from an array-dict candle payload.

    Array-dict indexes hold IST wall-clock stamps (``candles_payload_from_frame``),
    so localizing to IST before converting to UTC preserves the session dates
    ``fmt_date`` reports on detector hits.
    """
    if not isinstance(candles, dict):
        return None
    required = ("index", "open", "high", "low", "close")
    if any(key not in candles for key in required):
        return None
    try:
        index = pd.DatetimeIndex(pd.to_datetime(candles["index"], errors="coerce"))
        if index.empty or index.isna().any():
            return None
        if index.tz is None:
            index = index.tz_localize(config.IST).tz_convert("UTC")
        else:
            index = index.tz_convert("UTC")
        data = {col: candles[col] for col in ("open", "high", "low", "close")}
        if "volume" in candles:
            data["volume"] = candles["volume"]
        return pd.DataFrame(data, index=index)
    except Exception:
        return None


def _detected_pattern_key(pattern: Dict) -> tuple:
    lines = pattern.get("trendlines") or []
    first_point = lines[0][0] if lines and lines[0] else {}
    return (
        pattern.get("pattern_id"),
        pattern.get("start_date"),
        pattern.get("end_date"),
        first_point.get("t"),
        first_point.get("price"),
    )


def extract_detected_pattern_overlays(
    candles_df,
    timeframe,
    symbol: str,
    trade_overlays: Optional[List[Dict]] = None,
) -> List[Dict]:
    """Detect chart patterns on backtest candles, in the trade-overlay shape.

    Returns one bundle with ``trade_id: None`` holding at most
    ``_DETECTED_OVERLAY_CAP`` newest detected hits (sorted by ``end_date``),
    excluding hits already carried by trade ``pattern_geometry``. When the frame
    exceeds ``_DETECT_BARS_CAP`` bars, detection runs on the newest
    ``_DETECT_BARS_CAP`` bars only and the bundle carries
    ``detection_window_bars`` so the narrower detection window is explicit.
    Unknown timeframes, short frames and detector errors return ``[]`` so
    pattern detection can never break a backtest chart.
    """
    if isinstance(candles_df, dict):
        candles_df = _candles_frame_from_payload(candles_df)
    if candles_df is None or not isinstance(candles_df, pd.DataFrame) or candles_df.empty:
        return []
    tf_str = _pattern_timeframe_for_backtest(timeframe, candles_df)
    if tf_str is None:
        return []
    detection_frame = (
        candles_df.tail(_DETECT_BARS_CAP)
        if len(candles_df) > _DETECT_BARS_CAP else candles_df
    )
    try:
        from chart_patterns.engine import detect_patterns

        hits = detect_patterns(detection_frame, tf_str, str(symbol or ""))
    except Exception:
        logger.debug(
            "backtest chart pattern detection skipped (symbol=%s timeframe=%s)",
            symbol, tf_str, exc_info=True,
        )
        return []
    if not hits:
        return []

    seen = {
        _detected_pattern_key(pattern)
        for overlay in (trade_overlays or [])
        if isinstance(overlay, dict)
        for pattern in (overlay.get("patterns") or [])
        if isinstance(pattern, dict)
    }
    patterns: List[Dict] = []
    for hit in hits:
        raw = (
            hit if isinstance(hit, dict)
            else asdict(hit) if is_dataclass(hit)
            else None
        )
        pattern = _normalize_pattern_geometry(raw)
        if pattern is None:
            continue
        key = _detected_pattern_key(pattern)
        if key in seen:
            continue
        seen.add(key)
        patterns.append(pattern)
    if not patterns:
        return []
    patterns.sort(
        key=lambda p: (str(p.get("end_date") or ""), float(p.get("confidence") or 0.0)),
        reverse=True,
    )
    bundle = {
        "trade_id": None,
        "pattern_id": None,
        "pattern_name": None,
        "signal_date": None,
        "match_mode": None,
        "patterns": patterns[:_DETECTED_OVERLAY_CAP],
    }
    if len(detection_frame) < len(candles_df):
        bundle['detection_window_bars'] = len(detection_frame)
    return [bundle]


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

    The 52W level is a day-level structure, so trades sharing a date collapse
    into a single entry (the first trade's entry-time level wins, matching
    ``extract_pivot_levels``). ``trailing_active`` is per-trade exit state and
    is deliberately not promoted into the level entry.

    Args:
        trades: List of trade dicts from backtest

    Returns:
        List of 52W level dicts, one per date
    """
    levels_by_date = {}

    for trade in trades:
        date = trade.get('date')
        high_52w = trade.get('52w_high') or trade.get('52w_high_entry')

        if date and high_52w is not None and date not in levels_by_date:
            levels_by_date[date] = {
                'date': date,
                'date_raw': date,
                '52w_high': round(high_52w, 2),
            }

    return list(levels_by_date.values())


def _causal_rolling_high(highs, period: int) -> pd.Series:
    """Rolling max over the *prior* bars only (current bar excluded).

    Mirrors ``trading.week52_utils.calculate_52w_high(exclude_current=True)``,
    the level the 52W strategies actually see when bar ``i`` opens. Including
    the current candle would let the chart line sit above the level that
    triggered entry.
    """
    return pd.Series(highs).shift(1).rolling(window=period, min_periods=1).max()


def _round_level(value) -> Optional[float]:
    """Round a level for the chart, mapping missing warm-up values to None."""
    if value is None or pd.isna(value):
        return None
    return round(float(value), 2)


def calculate_52w_high_series(candles_df: pd.DataFrame, period: int = 252) -> List[Dict]:
    """
    Calculate rolling 52-week high for each candle.

    Causal by construction: the value on bar ``i`` is the max of the prior
    ``period`` bars only (bar ``i`` excluded), matching
    ``trading.week52_utils.Week52HighTracker``. The first bar has no prior
    history and yields ``52w_high: None``.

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

        # Convert to series for rolling calculation (current bar excluded)
        rolling_high = _causal_rolling_high(highs, period).to_numpy()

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
                    '52w_high': _round_level(rolling_high[i]),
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
                    '52w_high': _round_level(rolling_high[i]),
                })
            except:
                continue
        return levels

    # Handle DataFrame format
    if candles_df.empty:
        return []

    rolling_high = _causal_rolling_high(candles_df['high'], period).to_numpy()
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
            '52w_high': _round_level(rolling_high[i]),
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
# Bumped when the derived payload gains fields (e.g. detected pattern
# overlays), so an older cached payload cannot be served after an in-process
# code refresh.
_CHART_MEMO_VERSION = 3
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
        {**marker, 'marker': deepcopy(marker['marker']), 'trade': deepcopy(marker['trade'])}
        for marker in value['trades']
    ]
    out['pattern_overlays'] = deepcopy(value.get('pattern_overlays') or [])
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
            _CHART_MEMO_VERSION,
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
    if timeframe is None and len(candles) >= 2:
        try:
            _t0 = datetime.fromisoformat(candles[0]['time'])
            _t1 = datetime.fromisoformat(candles[1]['time'])
            _delta_min = (_t1 - _t0).total_seconds() / 60
            timeframe = int(_delta_min) if float(_delta_min).is_integer() and _delta_min > 0 else (_delta_min if _delta_min > 0 else None)
        except Exception:
            timeframe = None

    # The candle window is the chart's x-axis; a trade outside it cannot be
    # drawn, so markers/overlays/levels all come from the same clipped list.
    trades = clip_trades_to_window(trades, [c['time'] for c in candles])
    # One OR per session feeds both the drawn zones and the trade payloads, so
    # the two can never disagree (trade-recorded OR wins over derived).
    or_sessions = build_session_or_map(trades, candles, or_minutes)
    orb_zones = [or_sessions[date] for date in sorted(or_sessions)]
    trade_markers = format_trade_markers(trades, candles, or_sessions)
    pattern_overlays = extract_pattern_overlays(trades)
    detected = extract_detected_pattern_overlays(
        candles_df, timeframe, symbol, pattern_overlays
    )
    if detected:
        pattern_overlays = [*pattern_overlays, *detected]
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

    result = {
        'symbol': symbol,
        'timeframe': timeframe,
        'candles': candles,
        'orb_zones': orb_zones,
        'pivot_levels': pivot_levels,
        'week52_levels': week52_levels,
        'trades': trade_markers,
        'pattern_overlays': pattern_overlays,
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
