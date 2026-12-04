"""Parse the raw Upstox V3 daily/index candle payload once.

Both the sector correlation path and the sector-history path receive the same
``data.candles`` list. V3 may append a seventh open-interest column; declaring
six columns made every index fetch raise and silently fall back to yfinance.
Keeping the parser here means the two consumers cannot drift again.
"""

from __future__ import annotations

from typing import Any, Optional

import pandas as pd

_COLUMNS = ("timestamp", "open", "high", "low", "close", "volume")


def parse_daily_candles(candles: Any) -> Optional[pd.DataFrame]:
    """Return an OHLCV frame indexed by timestamp, or ``None``.

    Extra columns (the V3 open-interest trailing value) are ignored. The
    timestamp index keeps the provider timezone; callers normalize to the
    exchange session or date-only as their output requires.
    """
    try:
        frame = pd.DataFrame(candles)
    except Exception:
        return None
    if frame.empty or frame.shape[1] < 5:
        return None

    frame = frame.iloc[:, :6].copy()
    frame.columns = list(_COLUMNS[: frame.shape[1]])
    frame["timestamp"] = pd.to_datetime(frame["timestamp"], errors="coerce")
    frame = frame.dropna(subset=["timestamp"])
    if frame.empty:
        return None
    return frame.set_index("timestamp").sort_index()
