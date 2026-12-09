"""52-week high/low levels from the existing daily 52W snapshot.

The 52W math is owned by ``trading/week52`` and the EOD release. This adapter
does not recompute the range; it projects the already-computed high/low (and
optional touch count/day-age) into the LevelBook contract. Batch callers pass
the trailing-252-including-latest entry from
``trading.week52.math.build_trailing_52w_range``, so this level's price equals
the ``high_52w``/``low_52w`` columns written from the same entry; the live
levels path passes those columns instead.
"""

from __future__ import annotations

import math
from typing import Any

from market_levels import (
    RESISTANCE,
    SUPPORT,
    WEEK52,
    DetectorSpec,
    Level,
    level_id,
    register,
)
from market_levels.touches import touch_stats
from trading.week52.math import calendar_days_between

SPEC = DetectorSpec(
    id="week52",
    version="1",
    kind="week52",
    required_inputs=("week52",),
    params_schema={},
)


def _finite_positive(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def _non_negative_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return int(number) if math.isfinite(number) and number >= 0 else None


def _strength(days_ago: Any, touches: int) -> float:
    try:
        days = max(0.0, float(days_ago))
    except (TypeError, ValueError):
        days = 365.0
    recency = max(0.0, min(1.0, 1.0 - days / 365.0))
    count = max(0, int(touches))
    touch_weight = min(1.0, count / 3.0)
    return round(0.6 * recency + 0.4 * touch_weight, 4)


def detect(ctx: dict[str, Any]) -> list[Level]:
    data = ctx.get("week52")
    if not isinstance(data, dict):
        return []

    high = _finite_positive(data.get("high", data.get("high_52w")))
    low = _finite_positive(data.get("low", data.get("low_52w")))
    if high is None and low is None:
        return []

    as_of = str(ctx["as_of"])
    symbol = ctx["symbol"]
    timeframe = ctx["timeframe"]
    candles = ctx.get("candles")
    levels: list[Level] = []

    for price, kind, role in (
        (high, RESISTANCE, "52w_high"),
        (low, SUPPORT, "52w_low"),
    ):
        if price is None:
            continue
        stats = touch_stats(candles, price=price) if candles is not None else {
            "count": 0,
            "first_as_of": None,
            "last_as_of": None,
            "bars_since": None,
            "last_close": None,
        }
        touches = int(stats.get("count") or 0)
        # One unit for every 52W age: calendar days. The published 98%-band age
        # wins when present (the documented contract); the delivered touch date
        # fills the gap in the same unit. Trading bars are never substituted.
        days_ago = _non_negative_int(
            data.get("days_ago" if role == "52w_high" else "low_days_ago")
        )
        if days_ago is None:
            days_ago = calendar_days_between(stats.get("last_as_of"), as_of)
        evidence = {
            "role": role,
            "days_ago": days_ago,
            "touch_count": touches,
            "first_touch_as_of": stats.get("first_as_of"),
            "last_touch_as_of": stats.get("last_as_of"),
            "bars_since_touch": stats.get("bars_since"),
        }
        levels.append(
            Level(
                id=level_id(WEEK52, kind, as_of, price=price, extra=role),
                symbol=symbol,
                timeframe=timeframe,
                as_of=as_of,
                kind=kind,
                source=WEEK52,
                geometry="horizontal",
                price=price,
                strength=_strength(days_ago, touches),
                touches=touches,
                evidence=evidence,
                detector_version=SPEC.version,
            )
        )
    return levels


register(SPEC, detect)
