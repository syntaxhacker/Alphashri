"""VWAP as a LevelBook level, using the chart VWAP math where it applies.

Intraday frames call the same ``chart_patterns.indicators.compute_vwap`` the
chart uses. Daily/weekly/monthly frames cannot carry a true intraday VWAP, so
the opt-in daily basis is an explicitly labelled anchored typical-price VWAP;
it never pretends to be the chart's session line.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

from market_levels import VWAP, DetectorSpec, Level, level_id, register

SPEC = DetectorSpec(
    id="vwap",
    version="1",
    kind="vwap",
    required_inputs=("candles", "vwap_config"),
    params_schema={"basis": "session|daily", "window": "int"},
)

_INTRADAY = {"1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"}


def _last_finite(values: Any) -> float | None:
    if values is None:
        return None
    try:
        array = np.asarray(values, dtype=float)
    except (TypeError, ValueError):
        return None
    finite = array[np.isfinite(array)]
    if finite.size == 0:
        return None
    value = float(finite[-1])
    return value if value > 0 else None


def _session_vwap(candles: Any, timeframe: str | None) -> float | None:
    if timeframe not in _INTRADAY:
        return None
    from chart_patterns.indicators import compute_vwap

    return _last_finite(compute_vwap(candles, timeframe=timeframe))


def _daily_vwap(candles: Any, window: int) -> float | None:
    if candles is None or not hasattr(candles, "empty") or candles.empty:
        return None
    if not {"high", "low", "close", "volume"}.issubset(set(candles.columns)):
        return None
    frame = candles.tail(max(1, int(window)))
    if frame.empty:
        return None
    high = pd.to_numeric(frame["high"], errors="coerce").to_numpy(dtype=float)
    low = pd.to_numeric(frame["low"], errors="coerce").to_numpy(dtype=float)
    close = pd.to_numeric(frame["close"], errors="coerce").to_numpy(dtype=float)
    volume = pd.to_numeric(frame["volume"], errors="coerce").to_numpy(dtype=float)
    valid = np.isfinite(high) & np.isfinite(low) & np.isfinite(close) & np.isfinite(volume)
    valid &= (high > 0) & (low > 0) & (close > 0) & (volume > 0)
    if not valid.any():
        return None
    typical = (high[valid] + low[valid] + close[valid]) / 3.0
    total = float(volume[valid].sum())
    if total <= 0:
        return None
    value = float((typical * volume[valid]).sum() / total)
    return value if math.isfinite(value) and value > 0 else None


def detect(ctx: dict[str, Any]) -> list[Level]:
    config = ctx.get("vwap_config")
    if not isinstance(config, dict):
        return []
    basis = str(config.get("basis") or "session")
    timeframe = str(ctx.get("timeframe") or "1D")
    candles = ctx.get("candles")
    window = int(config.get("window") or 20)

    if basis == "daily":
        value = _daily_vwap(candles, window)
    else:
        value = _session_vwap(candles, timeframe)
    if value is None:
        return []

    as_of = str(ctx["as_of"])
    evidence = {
        "role": "vwap",
        "basis": "daily_typical_price" if basis == "daily" else "session",
        "window": window if basis == "daily" else None,
    }
    return [
        Level(
            id=level_id(VWAP, "vwap", as_of, price=value, extra=evidence["basis"]),
            symbol=ctx["symbol"],
            timeframe=timeframe,
            as_of=as_of,
            kind="vwap",
            source=VWAP,
            geometry="horizontal",
            price=value,
            strength=None,
            touches=None,
            evidence=evidence,
            detector_version=SPEC.version,
        )
    ]


register(SPEC, detect)
