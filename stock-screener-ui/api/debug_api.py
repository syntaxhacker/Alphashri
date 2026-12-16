"""Debug API — 52-week high analysis endpoint."""
import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from api.auth import get_current_user
from api.upstox_token import get_upstox_token
from trading.week52.config import LEGACY_RECENT_TOUCH_BAND_MULTIPLIER
from trading.week52.math import gap_pct_from_price_to_52w_high, signed_gap_pct_to_52w_high
from trading.week52.snapshot import build_52w_daily_snapshot

router = APIRouter(tags=["debug"])


def _fetch_daily_data_for_debug(symbol: str, date_str: Optional[str] = None) -> dict:
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI
    import config as app_config

    api_key = app_config.UPSTOX_API_KEY
    api_secret = app_config.UPSTOX_API_SECRET
    if not api_key or not api_secret:
        raise HTTPException(status_code=503, detail="UPSTOX_API_KEY not configured")

    token = get_upstox_token()
    api = UpstoxAPI(api_key=api_key, api_secret=api_secret, quiet=True)
    api.auth_handler.access_token = token

    snapshot = build_52w_daily_snapshot(api, symbol, date_str)
    if snapshot is None:
        raise HTTPException(status_code=404, detail=f"No daily data for {symbol}")
    return snapshot


@router.get("/api/debug/52w/{symbol}")
async def debug_52w(
    symbol: str,
    date: Optional[str] = None,
    user=Depends(get_current_user),
):
    md = await asyncio.to_thread(_fetch_daily_data_for_debug, symbol, date)
    current_price = md["current_price"]
    high_52w = md["high_52w"]
    # Calendar days is the display contract; the strategy pre-checks below
    # mirror live gates and therefore read the trading-bar value.
    days_since = md["days_since_52w_high"]
    bars_since = md.get("bars_since_52w_high", 0)
    daily_highs = md["daily_highs"]

    pct_from_52w_high = gap_pct_from_price_to_52w_high(high_52w, current_price) if current_price > 0 else 0.0

    recent_touches = []
    threshold_52w = LEGACY_RECENT_TOUCH_BAND_MULTIPLIER * high_52w
    if high_52w > 0:
        for i in range(len(daily_highs) - 1, -1, -1):
            if len(recent_touches) >= 10:
                break
            h = daily_highs[i]
            if h >= threshold_52w:
                dist_pct = signed_gap_pct_to_52w_high(high_52w, h)
                recent_touches.append({
                    "date": None,
                    "price": round(h, 2),
                    "distance_pct": round(dist_pct, 2),
                })

    strategy_52w_chaser = _check_52w_chaser(md)
    strategy_52w_target = _check_52w_target(md)
    strategy_blind_52w = _check_blind_52w(md)

    return {
        "symbol": symbol.upper(),
        "current_price": round(current_price, 2),
        "high_52w": round(high_52w, 2),
        "days_since_52w_high": days_since,
        "bars_since_52w_high": bars_since,
        "pct_from_52w_high": round(pct_from_52w_high, 2),
        "total_daily_bars": len(daily_highs),
        "recent_touches": recent_touches,
        "strategy_checks": {
            "52W_CHASER": strategy_52w_chaser,
            "52W_TARGET": strategy_52w_target,
            "BLIND_52W": strategy_blind_52w,
        },
        "market_data": {k: v for k, v in md.items() if k not in ("daily_highs", "daily_closes")},
    }


def _check_52w_chaser(md: dict) -> dict:
    from trading.week52_chaser_signals import Week52ChaserSignalGenerator
    gen = Week52ChaserSignalGenerator({})
    conditions = []
    current_price = md.get("current_price")
    high_52w = md.get("high_52w")

    if not current_price or not high_52w or current_price <= 0 or high_52w <= 0:
        return {"would_enter": False, "conditions": [{"condition": "No market data", "passed": False, "value": None}]}

    pct_above = ((current_price - high_52w) / high_52w) * 100

    conditions.append({
        "condition": f"Price {pct_above:+.2f}% above 52W high (need {gen.min_breakout_pct}% to {gen.entry_threshold_pct}%)",
        "passed": gen.min_breakout_pct <= pct_above <= gen.entry_threshold_pct,
        "value": round(pct_above, 2),
    })

    sl = high_52w
    tp = current_price * (1 + gen.tp_pct / 100)
    conditions.append({
        "condition": f"SL @ 52W high ₹{sl:.2f}, TP {gen.tp_pct}% = ₹{tp:.2f}",
        "passed": True,
        "value": {"sl": round(sl, 2), "tp": round(tp, 2)},
    })

    would_enter = all(c["passed"] for c in conditions)
    return {"would_enter": would_enter, "conditions": conditions}


def _check_52w_target(md: dict) -> dict:
    from trading.week52_target_signals import Week52TargetSignalGenerator
    gen = Week52TargetSignalGenerator({})
    conditions = []
    current_price = md.get("current_price")
    high_52w = md.get("high_52w")
    bars_since = md.get("bars_since_52w_high", 99)

    if not current_price or current_price <= 0:
        return {"would_enter": False, "conditions": [{"condition": "No price data", "passed": False, "value": None}]}

    below_high = current_price < high_52w if high_52w else False
    conditions.append({
        "condition": f"Price ₹{current_price:.2f} {'<' if below_high else '>='} 52W high ₹{(high_52w or 0):.2f}",
        "passed": current_price < (high_52w or float("inf")),
        "value": round(current_price, 2),
    })

    entry_threshold_amount = (high_52w or 0) * (1 - gen.entry_threshold_pct / 100)
    within_threshold = current_price >= entry_threshold_amount if high_52w else False
    conditions.append({
        "condition": f"Price ₹{current_price:.2f} within {gen.entry_threshold_pct}% of high (threshold ₹{entry_threshold_amount:.2f})",
        "passed": within_threshold,
        "value": round(current_price, 2),
    })

    conditions.append({
        "condition": f"Bars since 52W high: {bars_since} >= {gen.recent_touch_bars}",
        "passed": bars_since >= gen.recent_touch_bars,
        "value": bars_since,
    })

    would_enter = all(c["passed"] for c in conditions)
    return {"would_enter": would_enter, "conditions": conditions}


def _check_blind_52w(md: dict) -> dict:
    from trading.blind_52w_signals import Blind52WSignalGenerator
    gen = Blind52WSignalGenerator({})
    conditions = []
    current_price = md.get("current_price")
    high_52w = md.get("high_52w")
    bars_since = md.get("bars_since_52w_high")

    if not current_price or not high_52w or bars_since is None:
        return {"would_enter": False, "conditions": [{"condition": "Insufficient data", "passed": False, "value": None}]}

    below_high = current_price < high_52w
    conditions.append({
        "condition": f"Price ₹{current_price:.2f} {'<' if below_high else '>='} 52W high ₹{high_52w:.2f}",
        "passed": below_high,
        "value": round(current_price, 2),
    })

    pct_from_high = (high_52w - current_price) / high_52w * 100
    conditions.append({
        "condition": f"{pct_from_high:.2f}% from 52W high (need ≤{gen.near_high_threshold_pct}%)",
        "passed": pct_from_high <= gen.near_high_threshold_pct,
        "value": round(pct_from_high, 2),
    })

    conditions.append({
        "condition": f"Bars since 52W high: {bars_since} >= {gen.min_bars_since_52w_high}",
        "passed": bars_since >= gen.min_bars_since_52w_high,
        "value": bars_since,
    })

    would_enter = all(c["passed"] for c in conditions)
    return {"would_enter": would_enter, "conditions": conditions}
