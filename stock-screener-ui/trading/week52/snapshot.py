"""Canonical daily snapshot for the 52-week debug API and script.

Both ``api.debug_api`` and ``scripts.debug_52w`` expose the same derived
market data; keeping the fetch/aggregation here prevents the two callers from
drifting apart.
"""
from datetime import datetime, timedelta
from typing import Optional

import config

from trading.week52.config import WEEK52_LOOKBACK_DAYS
from trading.week52.math import calendar_days_between
from trading.week52_utils import calculate_52w_high


def build_52w_daily_snapshot(
    api,
    symbol: str,
    date_str: Optional[str] = None,
    *,
    include_extras: bool = False,
) -> Optional[dict]:
    """Fetch daily candles and build the shared 52-week snapshot.

    Returns ``None`` when the provider has no daily data.  ``include_extras``
    adds the fields only the debug script consumes (``daily_lows`` and
    ``df_length``); the API deliberately omits them from its envelope.
    """
    if date_str:
        from_date = (datetime.strptime(date_str, "%Y-%m-%d") - timedelta(days=WEEK52_LOOKBACK_DAYS)).strftime("%Y-%m-%d")
        to_date = date_str
    else:
        to_date = datetime.now(config.IST).strftime("%Y-%m-%d")
        from_date = (datetime.now(config.IST) - timedelta(days=WEEK52_LOOKBACK_DAYS)).strftime("%Y-%m-%d")

    df = api.fetch_historical_data_v3(
        symbol=symbol,
        unit="days",
        interval=1,
        to_date=to_date,
        from_date=from_date,
    )
    if df is None or df.empty:
        return None

    closes = df["close"].tolist()
    highs = df["high"].tolist()
    lows = df["low"].tolist()
    volumes = df["volume"].tolist() if "volume" in df.columns else []

    high_52w = calculate_52w_high(highs, period=252, exclude_current=True) or 0.0

    # Two units, never one field: ``days_since_52w_high`` is calendar days (the
    # LevelBook/UI contract), ``bars_since_52w_high`` is trading sessions (the
    # unit every 52W strategy gate was calibrated in).
    days_since_52w_high = 0
    bars_since_52w_high = 0
    if high_52w > 0 and len(highs) >= 2:
        past_highs = highs[:-1]
        window = past_highs[-252:] if len(past_highs) >= 252 else past_highs
        if len(window) >= 2:
            reversed_window = list(reversed(window))
            try:
                offset = reversed_window.index(high_52w)
            except ValueError:
                pass
            else:
                bars_since_52w_high = offset
                touch_idx = len(df) - 2 - offset
                days_since_52w_high = calendar_days_between(
                    df.index[touch_idx], df.index[len(df) - 1]
                ) or 0

    avg_volume_20d = 0.0
    if len(volumes) >= 20:
        avg_volume_20d = sum(volumes[-20:]) / 20

    ma50 = 0.0
    ma200 = 0.0
    if len(closes) >= 50:
        ma50 = sum(closes[-50:]) / 50
    if len(closes) >= 200:
        ma200 = sum(closes[-200:]) / 200

    current_price = closes[-1]
    try:
        intraday = api.fetch_intraday_data_v3(symbol=symbol, interval="1")
    except Exception:
        intraday = None

    if intraday is not None and not intraday.empty:
        current_price = float(intraday["close"].iloc[-1])

    snapshot = {
        "current_price": current_price,
        "high_52w": high_52w,
        "days_since_52w_high": days_since_52w_high,
        "bars_since_52w_high": bars_since_52w_high,
        "daily_highs": highs,
        "daily_closes": closes,
        "daily_lows": lows,
        "volume": volumes[-1] if volumes else 0.0,
        "avg_volume_20d": avg_volume_20d,
        "ma50": ma50,
        "ma200": ma200,
        "prev_high": highs[-2] if len(highs) >= 2 else highs[-1],
        "prev_low": lows[-2] if len(lows) >= 2 else lows[-1],
        "prev_close": closes[-2] if len(closes) >= 2 else closes[-1],
        "df_length": len(df),
    }
    if not include_extras:
        snapshot.pop("daily_lows", None)
        snapshot.pop("df_length", None)
    return snapshot
