"""Previous-session levels (PDH / PDL / PDC) from the daily frame.

The caller passes the completed session's HLC explicitly, so the detector
never has to guess whether the last bar is today's partial session. This keeps
the same numbers the chart/pivot code would use for the next session.
"""

from __future__ import annotations

import math
from typing import Any

from market_levels import RESISTANCE, SESSION, SUPPORT, DetectorSpec, Level, level_id, register
from market_levels.touches import touch_stats

SPEC = DetectorSpec(
    id="session",
    version="1",
    kind="session",
    required_inputs=("session_hlc",),
    params_schema={},
)


def _finite_positive(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def detect(ctx: dict[str, Any]) -> list[Level]:
    hlc = ctx.get("session_hlc")
    if not isinstance(hlc, dict):
        return []

    high = _finite_positive(hlc.get("high"))
    low = _finite_positive(hlc.get("low"))
    close = _finite_positive(hlc.get("close"))
    if high is None or low is None or high < low:
        return []

    as_of = str(ctx["as_of"])
    symbol = ctx["symbol"]
    timeframe = ctx["timeframe"]
    candles = ctx.get("candles")
    levels: list[Level] = []

    for price, kind, role in (
        (high, RESISTANCE, "PDH"),
        (low, SUPPORT, "PDL"),
        (close, "pdc", "PDC"),
    ):
        if price is None:
            continue
        stats = touch_stats(candles, price=price) if candles is not None else {
            "count": 0,
            "first_as_of": None,
            "last_as_of": None,
            "bars_since": None,
        }
        levels.append(
            Level(
                id=level_id(SESSION, kind, as_of, price=price, extra=role),
                symbol=symbol,
                timeframe=timeframe,
                as_of=as_of,
                kind=kind,
                source=SESSION,
                geometry="horizontal",
                price=price,
                strength=None,
                touches=int(stats.get("count") or 0),
                evidence={
                    "role": role,
                    "session_as_of": hlc.get("as_of"),
                    "last_touch_as_of": stats.get("last_as_of"),
                    "bars_since_touch": stats.get("bars_since"),
                },
                detector_version=SPEC.version,
            )
        )
    return levels


register(SPEC, detect)
