"""
Chart API — helpers for resampling candles, ORB zones, pivot points, and chart preview.
"""

from datetime import datetime, timedelta

import config
from fastapi import APIRouter, Query

from api.screener import _to_float, _sanitize_for_json
from api.utils import _ensure_datetime_index, _make_empty_chart_response

router = APIRouter(tags=["chart"])


def _is_weekend(d: datetime) -> bool:
    """Check if a date is Saturday or Sunday."""
    return d.weekday() >= 5


def _get_last_trading_day() -> str:
    """
    Find the most recent trading day using:
    1. Weekend check (datetime.weekday)
    2. Trading holiday check from DB
    3. Fallback: Upstox data availability check
    Returns date string in YYYY-MM-DD format.
    """
    from db.database import SessionLocal
    from db.models.holiday import MarketHoliday, HolidayType

    today = datetime.now(config.IST).date()

    # Batch-load all trading holidays for the next 10 days in one query
    try:
        start = today - timedelta(days=10)
        with SessionLocal() as db:
            holidays = {
                h.date
                for h in db.query(MarketHoliday).filter(
                    MarketHoliday.date >= start,
                    MarketHoliday.date <= today,
                    MarketHoliday.type == HolidayType.TRADING
                ).all()
            }
    except Exception:
        holidays = set()

    # Look back up to 10 days to find a trading day
    for i in range(10):
        candidate = today - timedelta(days=i)

        # Weekend check
        if _is_weekend(candidate):
            continue

        # Holiday check (in-memory, no DB query per day)
        if candidate in holidays:
            continue

        return candidate.strftime('%Y-%m-%d')

    # All checks failed, fallback: use yesterday
    return (today - timedelta(days=1)).strftime('%Y-%m-%d')


def _aggregate_session_bin(chunk, columns):
    row = {}
    for name in columns:
        values = chunk[name]
        if name == 'open':
            row[name] = values.iloc[0]
        elif name == 'high':
            row[name] = values.max()
        elif name == 'low':
            row[name] = values.min()
        elif name == 'volume':
            row[name] = values.sum()
        else:
            row[name] = values.iloc[-1]
    return row


def _resample_session_binned(df, tf_minutes: int, columns):
    # Mirrors chart_patterns.candles._resample_session_binned.
    import pandas as pd

    orig_tz = df.index.tz
    if orig_tz is None:
        ist_index = df.index.tz_localize("UTC").tz_convert(config.IST)
    else:
        ist_index = df.index.tz_convert(config.IST)
    diffs = pd.Series(ist_index).diff().dropna()
    diffs = diffs[diffs > pd.Timedelta(0)]
    step = diffs.median() if not diffs.empty else None
    if step is not None and not (pd.notna(step) and step > pd.Timedelta(0)):
        step = None
    work = df.copy()
    work.index = ist_index
    width = pd.Timedelta(minutes=int(tf_minutes))
    timestamps = []
    rows = []
    for _session_date, group in work.groupby(ist_index.date):
        group = group.sort_index()
        if group.empty:
            continue
        first = group.index[0]
        last = group.index[-1]
        bins = [int(delta // width) for delta in (group.index - first)]
        bin_ids = sorted(set(bins))
        merge_last = False
        if len(bin_ids) > 1:
            final_start = first + width * bin_ids[-1]
            end = last + (step or width)
            session_close = None
            if 9 * 60 <= first.hour * 60 + first.minute <= 9 * 60 + 30:
                try:
                    from trading.utils import MARKET_CLOSE

                    close_hour, close_minute = MARKET_CLOSE
                except Exception:
                    close_hour, close_minute = 15, 30
                close = first.normalize() + pd.Timedelta(
                    hours=close_hour, minutes=close_minute
                )
                if last <= close + (step or pd.Timedelta(0)):
                    session_close = close
            if session_close is not None and end >= session_close:
                end = session_close
            merge_last = (end - final_start) < width * 0.25
        for position, bin_id in enumerate(bin_ids):
            if merge_last and position >= len(bin_ids) - 2:
                continue
            chunk = group[[b == bin_id for b in bins]]
            timestamps.append(first + width * bin_id)
            rows.append(_aggregate_session_bin(chunk, columns))
        if merge_last:
            chunk = group[[b >= bin_ids[-2] for b in bins]]
            timestamps.append(first + width * bin_ids[-2])
            rows.append(_aggregate_session_bin(chunk, columns))
    if not rows:
        return df
    out = pd.DataFrame(rows, index=pd.DatetimeIndex(timestamps), columns=columns)
    out = out.dropna()
    try:
        if orig_tz is None:
            out.index = out.index.tz_convert("UTC").tz_localize(None)
        else:
            out.index = out.index.tz_convert(orig_tz)
    except Exception:
        pass
    return out


def _resample_candles(df, tf_minutes: int):
    df = _ensure_datetime_index(df)
    if df is None or df.empty or tf_minutes <= 1:
        return df

    agg_dict = {
        'open': 'first',
        'high': 'max',
        'low': 'min',
        'close': 'last',
        'volume': 'sum',
    }

    available_cols = [c for c in agg_dict.keys() if c in df.columns]
    agg_dict = {k: v for k, v in agg_dict.items() if k in available_cols}

    if int(tf_minutes) < 1440:
        try:
            return _resample_session_binned(df, tf_minutes, available_cols)
        except Exception:
            pass

    resampled = df[available_cols].resample(f'{tf_minutes}min').agg(agg_dict).dropna()
    return resampled


def _calculate_orb_zones(df, or_minutes: int = 45):
    if df is None or df.empty:
        return []

    df = _ensure_datetime_index(df)

    zones = []

    market_open_minutes = 9 * 60 + 15
    or_end_minutes = market_open_minutes + or_minutes

    df_copy = df.copy()
    df_copy['date'] = df_copy.index.date

    for date, day_df in df_copy.groupby('date'):
        day_df_copy = day_df.copy()
        day_df_copy['minutes'] = day_df.index.hour * 60 + day_df.index.minute
        or_candles = day_df_copy[day_df_copy['minutes'] < or_end_minutes]

        if or_candles.empty:
            continue

        or_high = float(or_candles['high'].max())
        or_low = float(or_candles['low'].min())

        zones.append({
            'date': date.isoformat() if hasattr(date, 'isoformat') else str(date),
            'date_raw': date.isoformat() if hasattr(date, 'isoformat') else str(date),
            'or_high': round(or_high, 2),
            'or_low': round(or_low, 2),
            'or_end_time': f"{or_end_minutes // 60:02d}:{or_end_minutes % 60:02d}",
        })

    return zones


def _calculate_pivot_points(df):
    if df is None or df.empty:
        return []

    df = _ensure_datetime_index(df)

    pivots = []

    df_copy = df.copy()
    df_copy['date'] = df_copy.index.date

    daily_ohlc = df_copy.groupby('date').agg({
        'open': 'first',
        'high': 'max',
        'low': 'min',
        'close': 'last',
    })

    dates = list(daily_ohlc.index)

    for i, date in enumerate(dates[1:], 1):
        prev = daily_ohlc.iloc[i - 1]
        prev_high = float(prev['high'])
        prev_low = float(prev['low'])
        prev_close = float(prev['close'])
        # Single source of truth for pivot formulas.
        from trading.pivot_utils import calculate_pivot_points

        p = calculate_pivot_points(prev_high, prev_low, prev_close, "classic")
        pp, r1, s1, r2, s2 = p.pp, p.r1, p.s1, p.r2, p.s2

        pivots.append({
            'date': date.isoformat() if hasattr(date, 'isoformat') else str(date),
            'date_raw': date.isoformat() if hasattr(date, 'isoformat') else str(date),
            'pp': round(pp, 2),
            'r1': round(r1, 2),
            's1': round(s1, 2),
            'r2': round(r2, 2),
            's2': round(s2, 2),
        })

    return pivots




def _calculate_52w_high(df):
    """Calculate 52-week high from the full historical data."""
    df = _ensure_datetime_index(df)

    if df is None or df.empty:
        return None

    if 'high' not in df.columns:
        return None

    return round(float(df['high'].max()), 2)

def _format_candles_for_chart(df):
    if df is None or df.empty:
        return []

    candles = []
    for row in df.itertuples():
        time_str = row.Index.strftime('%Y-%m-%dT%H:%M') if hasattr(row.Index, 'strftime') else str(row.Index)
        date_str = row.Index.strftime('%Y-%m-%d') if hasattr(row.Index, 'strftime') else str(row.Index)[:10]
        time_display = row.Index.strftime('%H:%M') if hasattr(row.Index, 'strftime') else ''

        candles.append({
            'time': time_str,
            'date': date_str,
            'time_str': time_display,
            'open': _to_float(getattr(row, 'open', 0)),
            'high': _to_float(getattr(row, 'high', 0)),
            'low': _to_float(getattr(row, 'low', 0)),
            'close': _to_float(getattr(row, 'close', 0)),
            'volume': _to_float(getattr(row, 'volume', 0)),
        })

    return candles


def _filter_to_last_n_trading_days(df, n: int):
    """Filter DataFrame to include only the last N trading days."""
    if df is None or df.empty:
        return df

    df_copy = df.copy()
    df_copy['__date'] = df_copy.index.date
    unique_dates = sorted(df_copy['__date'].unique(), reverse=True)

    if len(unique_dates) <= n:
        return df

    cutoff_date = unique_dates[n - 1]
    return df[df.index.date >= cutoff_date]


def _to_exchange_time(df):
    """Render a UTC gateway frame with the exchange's IST wall clock.

    ORB buckets and candle labels are exchange-time values; the gateway
    contract is UTC, so converting here keeps the retired IST index semantics.
    """
    if df is None or getattr(df, "empty", True):
        return df
    index = getattr(df, "index", None)
    if getattr(index, "tz", None) is None:
        return df
    out = df.copy()
    out.index = index.tz_convert(config.IST)
    return out


def build_chart_payload(symbol: str, df, tf: int, or_minutes: int) -> dict:
    """Build the preview payload from an already-windowed exchange-time frame.

    Pure (no cache/network), so the parity verifier can compare the payload
    produced from the legacy fetch and the market_feed fetch. A raw gateway
    frame is UTC; call :func:`_to_exchange_time` first.
    """
    orb_zones = _calculate_orb_zones(df, or_minutes)
    pivot_levels = _calculate_pivot_points(df)
    df_tf = _resample_candles(df, tf)
    candles = _format_candles_for_chart(df_tf)

    high_52w = _calculate_52w_high(df)

    return _sanitize_for_json({
        'symbol': symbol,
        'candles': candles,
        'orb_zones': orb_zones,
        'pivot_levels': pivot_levels,
        'high_52w': high_52w,
        'timeframe': tf,
        'or_minutes': or_minutes,
        'total_candles': len(candles),
    })


@router.get("/api/chart/preview/{symbol}")
def get_chart_preview(
    symbol: str,
    tf: int = Query(15, ge=1, le=1440, description="Timeframe in minutes (1, 5, 15, 30, 60, 120, 240, 720, 1440)"),
    days: int = Query(1, ge=1, le=30, description="Days of history (default 1 for hover preview)"),
    or_minutes: int = Query(45, ge=15, le=240, description="Opening range period in minutes")
):
    from cache.redis_client import cache_get, cache_set, make_cache_key
    from market_feed import cache_namespace, frame as feed_frame

    namespace = cache_namespace("india")
    key_extra = {"source": namespace} if namespace else {}
    cache_key = make_cache_key(
        "chart",
        symbol.upper(),
        tf=tf,
        days=days,
        or_minutes=or_minutes,
        **key_extra,
    )
    cached = cache_get(cache_key)
    if cached is not None:
        cached["from_cache"] = True
        return cached

    try:
        # Compute the last trading day using weekend + holiday checks
        last_trading_day = _get_last_trading_day()

        # Fetch enough calendar days to cover N trading days (+ buffer for weekends/holidays)
        calendar_days_back = days * 3  # 3x buffer is plenty since we're starting from a known trading day
        from_date = (datetime.strptime(last_trading_day, '%Y-%m-%d') - timedelta(days=calendar_days_back)).strftime('%Y-%m-%d')
        to_date = last_trading_day

        # One provider-neutral read; the adapter owns history + intraday splicing.
        df = feed_frame(symbol, "1m", from_date=from_date, to_date=to_date)

        if df is None or not hasattr(df, 'empty') or df.empty:
            return _make_empty_chart_response(symbol, tf, or_minutes, high_52w=False)

        # The gateway returns UTC; ORB buckets and labels are exchange-time.
        df = _to_exchange_time(df)

        # Filter to the last N trading days
        df = _filter_to_last_n_trading_days(df, days)

        result = build_chart_payload(symbol, df, tf, or_minutes)

        cache_set(cache_key, result, ttl=60)
        return result

    except Exception as e:
        return _make_empty_chart_response(symbol, tf, or_minutes, error=str(e))
