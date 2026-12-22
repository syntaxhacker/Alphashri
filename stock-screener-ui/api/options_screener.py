"""F&O momentum screener: OTM call and put picks across the NSE stock F&O universe.

The screener builds one raw snapshot per expiry (momentum + chain candidates)
and applies presets/user filters on top of it, so a preset switch is a pure
in-memory pass. Chain and daily momentum are cached separately because they
change on very different timescales.

All upstream access goes through :func:`api.options.fetch_upstox`, so the same
token resolution / timeout policy applies here as everywhere else.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import time
import urllib.parse
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, Query

import config
from api.options import fetch_upstox, get_instrument_key
from api.options_levels import compute_max_pain
from common.numbers import strict_float
from trading.symbol_aliases import alias_map

logger = logging.getLogger("options_screener")

router = APIRouter(prefix="/api/options", tags=["options-screener"])

INSTRUMENTS_TTL_SEC = 3600.0
CHAIN_TTL_SEC = 300.0
MOMENTUM_TTL_SEC = 3600.0
SNAPSHOT_TTL_SEC = 120.0

CHAIN_CONCURRENCY = 6
CANDLE_CONCURRENCY = 8

DAILY_LOOKBACK_DAYS = 92
MAX_LOT_COST = 15_000.0
MIN_PREMIUM = 0.02
MIN_OI = 50_000.0
MIN_OPTION_VOLUME = 10_000.0
MAX_SPREAD_PCT = 8.0
MIN_DELTA = 0.03
MIN_POP = 3.0

_SIDES = ("call", "put")

#: Presets define the inclusion rules; explicit request params replace the
#: matching preset value (so `max_cost=4000` can loosen cheap_momentum's 3000
#: cap instead of being silently clipped by it).
PRESETS: dict[str, dict] = {
    "cheap_momentum": {
        "max_cost": 3000.0,
        "min_pop": 8.0,
        "d1_min": 0.0,
        "d5_min": 4.0,
        "vol_ratio_min": 1.1,
        "exclude_setups": ("WEAK",),
        "sort": (("move_2pct_est", True),),
    },
    "max_torque": {
        "max_cost": 5000.0,
        "min_pop": 5.0,
        "d1_strict": True,
        "d5_strict": True,
        "sort": (("move_2pct_est", True),),
    },
    "balanced": {
        "max_cost": 10_000.0,
        "min_pop": 12.0,
        "d1_strict": True,
        "d5_strict": True,
        "sort": (("pop", True), ("move_2pct_est", True)),
    },
    "high_pop": {
        "max_cost": 15_000.0,
        "min_pop": 20.0,
        "sort": (("pop", True),),
    },
    "breakout": {
        "max_cost": 10_000.0,
        "min_pop": 0.0,
        "d1_strict": True,
        "vol_ratio_min": 1.1,
        "near_high": True,
        "sort": (("move_2pct_est", True),),
    },
    # Put presets sit on the same candidate gates as calls (MIN_OI,
    # MIN_OPTION_VOLUME, MAX_SPREAD_PCT, abs(delta)>=MIN_DELTA, MIN_POP), which
    # build_candidates applies before any preset sees a row. Their cost/pop/vol
    # defaults restate those gates so explicit request overrides cannot drop them.
    "put_momentum": {
        "side": "put",
        "max_cost": MAX_LOT_COST,
        "min_pop": MIN_POP,
        "volume_min": MIN_OPTION_VOLUME,
        "d1_lt": 0.0,
        "d5_lt": 0.0,
        "vol_ratio_min": 1.0,
        "sort": (("move_2pct_est", True),),
    },
    "put_breakdown": {
        "side": "put",
        "max_cost": MAX_LOT_COST,
        "min_pop": MIN_POP,
        "volume_min": MIN_OPTION_VOLUME,
        "above20_lt": 0.0,
        "d5_le": -2.0,
        "setup_in": ("WEAK",),
        "sort": (("d5", False),),
    },
    "put_value": {
        "side": "put",
        "max_cost": MAX_LOT_COST,
        "min_pop": MIN_POP,
        "volume_min": MIN_OPTION_VOLUME,
        "iv_le": 35.0,
        "sort": (("iv", False),),
    },
    "put_high_pop": {
        "side": "put",
        "max_cost": MAX_LOT_COST,
        "min_pop": 25.0,
        "volume_min": MIN_OPTION_VOLUME,
        "sort": (("pop", True),),
    },
}

_INSTRUMENTS_CACHE: dict = {"ts": 0.0, "data": None}
_CHAIN_CACHE: dict[tuple[str, str], tuple[float, dict]] = {}
_MOMENTUM_CACHE: dict[str, tuple[float, dict]] = {}
_SNAPSHOT_CACHE: dict[str, tuple[float, dict]] = {}


_f = strict_float


def _today() -> date:
    return datetime.now(config.IST).date()


def _instruments_path():
    from pathlib import Path

    return (
        Path(config.BASE_DIR).parent
        / "upstox_trader"
        / "config_and_utils"
        / "nse_instruments.json"
    )


def _expiry_from_ms(value) -> str | None:
    try:
        ms = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(ms) or ms <= 0:
        return None
    try:
        return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def parse_instruments(raw) -> list[dict]:
    """Keep the NSE_FO equity CE contracts we need (universe, expiries, lots)."""
    out: list[dict] = []
    for item in raw or []:
        if not isinstance(item, dict):
            continue
        if item.get("segment") != "NSE_FO":
            continue
        if item.get("asset_type") != "EQUITY":
            continue
        if item.get("instrument_type") != "CE":
            continue
        expiry = _expiry_from_ms(item.get("expiry"))
        if not expiry:
            continue
        symbol = str(
            item.get("underlying_symbol") or item.get("asset_symbol") or ""
        ).strip().upper()
        if not symbol:
            continue
        out.append(
            {
                "symbol": symbol,
                "underlying_key": item.get("underlying_key") or item.get("asset_key"),
                "expiry": expiry,
                "lot_size": int(_f(item.get("lot_size"))),
                "strike": _f(item.get("strike_price")),
                "instrument_type": "CE",
            }
        )
    return out


def load_contracts(force: bool = False) -> list[dict]:
    """Project NSE_FO equity CE contracts from the shared master (hourly cache)."""
    now = time.monotonic()
    cached = _INSTRUMENTS_CACHE.get("data")
    if (
        not force
        and cached is not None
        and now - _INSTRUMENTS_CACHE.get("ts", 0.0) < INSTRUMENTS_TTL_SEC
    ):
        return cached
    from utils import instrument_master

    raw = instrument_master.load_instruments(_instruments_path())
    parsed = parse_instruments(raw)
    _INSTRUMENTS_CACHE["data"] = parsed
    _INSTRUMENTS_CACHE["ts"] = now
    return parsed


def list_expiries(contracts: list[dict], today: date) -> list[str]:
    floor = today.isoformat()
    dates = {
        c["expiry"]
        for c in contracts
        if c.get("expiry") and c["expiry"] >= floor
    }
    return sorted(dates)


def universe_for_expiry(contracts: list[dict], expiry: str) -> dict[str, dict]:
    """symbol -> {underlying_key, lot_size} for one expiry."""
    universe: dict[str, dict] = {}
    for c in contracts:
        if c.get("expiry") != expiry:
            continue
        symbol = c.get("symbol")
        if not symbol:
            continue
        entry = universe.get(symbol)
        if entry is None:
            universe[symbol] = {
                "underlying_key": c.get("underlying_key"),
                "lot_size": c.get("lot_size") or 0,
            }
        elif not entry.get("lot_size") and c.get("lot_size"):
            entry["lot_size"] = c["lot_size"]
    return universe


#: Human-readable setup labels, verbatim from the frontend setupLabel()
#: (fnoColumns.tsx); unknown tokens fall back to the raw setup string.
SETUP_LABELS: dict[str, str] = {
    "BREAKOUT": "BREAKOUT — at/above 20-day high with volume ≥1.1× average",
    "NEAR HIGH": "NEAR HIGH — within 2% of the 20-day high",
    "EXTENDED": "EXTENDED — 5D >12% or >15% above the 20-DMA",
    "BASE": "BASE — within ±3% of the 20-DMA, volume <1.1×",
    "WEAK": "WEAK — 1D and 5D both negative",
    "WATCH": "WATCH — mixed momentum",
}

SETUP_RANKS: dict[str, int] = {
    "BREAKOUT": 0,
    "NEAR HIGH": 1,
    "WATCH": 2,
    "BASE": 3,
    "EXTENDED": 4,
    "WEAK": 5,
}


def classify_setup(
    last: float,
    hi20: float,
    vol_ratio: float,
    d5: float,
    above20: float,
    d1: float | None = None,
) -> str:
    if hi20 > 0 and last >= 0.995 * hi20 and vol_ratio >= 1.1:
        return "BREAKOUT"
    if hi20 > 0 and last >= 0.98 * hi20:
        return "NEAR HIGH"
    if d5 > 12.0 or above20 > 15.0:
        return "EXTENDED"
    if abs(above20) <= 3.0 and vol_ratio < 1.1:
        return "BASE"
    if d1 is not None and d1 < 0 and d5 < 0:
        return "WEAK"
    return "WATCH"


def momentum_from_candles(candles) -> dict | None:
    """Momentum block from chronological daily candles [ts,o,h,l,c,v,...]."""
    rows: list[tuple[float, float, float]] = []
    for candle in candles or []:
        if not isinstance(candle, (list, tuple)) or len(candle) < 5:
            continue
        high = _f(candle[2])
        close = _f(candle[4])
        volume = _f(candle[5]) if len(candle) > 5 else 0.0
        if close <= 0:
            continue
        rows.append((high if high > 0 else close, close, max(volume, 0.0)))
    if len(rows) < 2:
        return None

    closes = [r[1] for r in rows]
    highs = [r[0] for r in rows]
    volumes = [r[2] for r in rows]
    last = closes[-1]

    d1 = (last / closes[-2] - 1.0) * 100.0
    if len(closes) >= 6:
        d5 = (last / closes[-6] - 1.0) * 100.0
    else:
        d5 = (last / closes[0] - 1.0) * 100.0

    window = closes[-20:]
    hi20 = max(highs[-20:])
    sma20 = sum(window) / len(window)
    previous_volumes = volumes[-21:-1] or volumes[:-1]
    avg_volume = (
        sum(previous_volumes) / len(previous_volumes) if previous_volumes else 0.0
    )
    vol_ratio = volumes[-1] / avg_volume if avg_volume > 0 else 0.0
    above20 = (last / sma20 - 1.0) * 100.0 if sma20 > 0 else 0.0

    d1 = 0.0 if not math.isfinite(d1) else d1
    d5 = 0.0 if not math.isfinite(d5) else d5
    above20 = 0.0 if not math.isfinite(above20) else above20

    setup = classify_setup(last, hi20, vol_ratio, d5, above20, d1)

    return {
        "last": last,
        "d1": d1,
        "d5": d5,
        "hi20": hi20,
        "sma20": sma20,
        "avg_volume": avg_volume,
        "vol_ratio": vol_ratio,
        "above20": above20,
        "setup": setup,
    }


def move_2pct_est(delta: float, gamma: float, spot: float, premium: float) -> float:
    if premium <= 0:
        return 0.0
    move = 0.02 * spot
    est = (delta * move + 0.5 * gamma * move * move) / premium * 100.0
    if not math.isfinite(est):
        return 0.0
    return max(0.0, min(500.0, est))


def spread_pct(bid: float, ask: float) -> float | None:
    mid = (bid + ask) / 2.0
    if mid <= 0:
        return None
    return (ask - bid) / mid * 100.0


def _parse_leg(leg) -> dict:
    """Parse one CE/PE leg; both sides share exactly the same field set."""
    leg = leg or {}
    market = leg.get("market_data") or {}
    greeks = leg.get("option_greeks") or {}
    return {
        "ltp": _f(market.get("ltp")),
        "bid": _f(market.get("bid_price")),
        "ask": _f(market.get("ask_price")),
        "oi": _f(market.get("oi")),
        # Upstox prev_oi is the prior-session close, used for chain-level dOI.
        "prev_oi": _f(market.get("prev_oi")),
        "volume": _f(market.get("volume")),
        "delta": _f(greeks.get("delta")),
        "gamma": _f(greeks.get("gamma")),
        "theta": _f(greeks.get("theta")),
        "vega": _f(greeks.get("vega")),
        "iv": _f(greeks.get("iv")),
        "pop": _f(greeks.get("pop")),
    }


def parse_chain(payload) -> dict:
    """Flatten an Upstox /option/chain payload to {spot, calls, puts}."""
    data = payload or {}
    contracts = data.get("data") or []
    spot = _f(data.get("underlying_spot_price"))
    if spot <= 0 and contracts:
        spot = _f((contracts[0] or {}).get("underlying_spot_price"))

    calls: list[dict] = []
    puts: list[dict] = []
    for item in contracts:
        if not isinstance(item, dict):
            continue
        strike = _f(item.get("strike_price"))
        if strike <= 0:
            continue
        call = _parse_leg(item.get("call_options"))
        call["strike"] = strike
        calls.append(call)
        put = _parse_leg(item.get("put_options"))
        put["strike"] = strike
        puts.append(put)
    return {"spot": spot, "calls": calls, "puts": puts}


def _chain_metrics(chain: dict) -> dict:
    """Chain-wide OI / volume / wall / max-pain fields shared by both sides."""
    calls = chain.get("calls") or []
    puts = chain.get("puts") or []
    ce_oi = sum(_f(c.get("oi")) for c in calls)
    pe_oi = sum(_f(p.get("oi")) for p in puts)
    ce_doi = sum(_f(c.get("oi")) - _f(c.get("prev_oi")) for c in calls)
    pe_doi = sum(_f(p.get("oi")) - _f(p.get("prev_oi")) for p in puts)
    ce_vol = sum(_f(c.get("volume")) for c in calls)
    pe_vol = sum(_f(p.get("volume")) for p in puts)
    vol_total = ce_vol + pe_vol

    # Max pain needs one strike per row, so merge the two legs by strike.
    by_strike: dict[float, dict] = {}
    for key, entries in (("ce_oi", calls), ("pe_oi", puts)):
        for entry in entries:
            strike = _f(entry.get("strike"))
            if strike <= 0:
                continue
            merged = by_strike.setdefault(
                strike, {"strike": strike, "ce_oi": 0, "pe_oi": 0}
            )
            merged[key] += int(_f(entry.get("oi")))
    pain = compute_max_pain(list(by_strike.values()))

    def wall(entries: list[dict]) -> float:
        # Highest OI wins; lowest strike breaks ties so the value is stable.
        best = max(
            entries,
            key=lambda e: (_f(e.get("oi")), -_f(e.get("strike"))),
            default=None,
        )
        return round(_f(best.get("strike")), 2) if best and _f(best.get("oi")) > 0 else 0.0

    return {
        "pcr": round(pe_oi / ce_oi, 4) if ce_oi > 0 else 0.0,
        "pe_oi": int(pe_oi),
        "ce_oi": int(ce_oi),
        "pe_oi_doi": int(pe_doi),
        "ce_oi_doi": int(ce_doi),
        "pe_vol_share": round(pe_vol / vol_total, 4) if vol_total > 0 else 0.0,
        "max_pain": round(pain, 2) if pain is not None else 0.0,
        "put_wall": wall(puts),
        "call_wall": wall(calls),
    }


def build_candidates(
    symbol: str,
    momentum: dict,
    chain: dict,
    lot_size: int,
    *,
    otm_min: float = 2.0,
    otm_max: float = 10.0,
    max_cost: float = MAX_LOT_COST,
) -> list[dict]:
    spot = _f(chain.get("spot")) or _f(momentum.get("last"))
    lot = int(lot_size or 0)
    if spot <= 0 or lot <= 0:
        return []

    metrics = _chain_metrics(chain)
    rows: list[dict] = []
    # One pass over the full parsed chain: a second side costs no upstream call.
    for side, entries, suffix in (
        ("call", chain.get("calls") or [], "CE"),
        ("put", chain.get("puts") or [], "PE"),
    ):
        for entry in entries:
            strike = _f(entry.get("strike"))
            if strike <= 0:
                continue
            otm = ((strike - spot) if side == "call" else (spot - strike)) / spot * 100.0
            if otm < otm_min or otm > otm_max:
                continue

            premium = _f(entry.get("ltp"))
            if premium <= MIN_PREMIUM:
                continue
            cost = premium * lot
            if cost > max_cost:
                continue

            oi = _f(entry.get("oi"))
            volume = _f(entry.get("volume"))
            if oi < MIN_OI or volume < MIN_OPTION_VOLUME:
                continue

            bid = _f(entry.get("bid"))
            ask = _f(entry.get("ask"))
            spread = spread_pct(bid, ask)
            if spread is None or spread > MAX_SPREAD_PCT:
                continue

            delta = _f(entry.get("delta"))
            gamma = _f(entry.get("gamma"))
            pop = _f(entry.get("pop"))
            if abs(delta) < MIN_DELTA or pop < MIN_POP:
                continue

            contract = f"{strike:g} {suffix}"
            rows.append(
                {
                    "symbol": symbol,
                    "side": side,
                    "contract": contract,
                    "spot": round(spot, 2),
                    "d1": round(_f(momentum.get("d1")), 2),
                    "d5": round(_f(momentum.get("d5")), 2),
                    "vol_ratio": round(_f(momentum.get("vol_ratio")), 2),
                    "above20": round(_f(momentum.get("above20")), 2),
                    "setup": momentum.get("setup") or "WATCH",
                    # Kept for call-only clients; identical to `contract`.
                    "call": contract,
                    "strike": round(strike, 2),
                    "otm_pct": round(otm, 2),
                    "premium": round(premium, 2),
                    "cost_lot": int(round(cost)),
                    "lot_size": int(lot),
                    "breakeven": round(
                        strike + premium if side == "call" else strike - premium, 2
                    ),
                    "pop": round(pop, 1),
                    # Signed on the wire for puts; filters use abs() below.
                    "delta": round(delta, 3),
                    "gamma": round(gamma, 3),
                    "theta": round(_f(entry.get("theta")), 3),
                    "vega": round(_f(entry.get("vega")), 3),
                    "iv": round(_f(entry.get("iv")), 1),
                    "oi": int(oi),
                    "volume": int(volume),
                    "spread_pct": round(spread, 1),
                    "move_2pct_est": round(
                        move_2pct_est(abs(delta), gamma, spot, premium), 1
                    ),
                    **metrics,
                    # Internal only: breakout preset compares spot against hi20.
                    "_hi20": _f(momentum.get("hi20")),
                }
            )
    return rows


def apply_preset(
    rows: list[dict],
    preset: str,
    *,
    side: str = "call",
    max_cost: float | None = None,
    min_pop: float | None = None,
    min_volume: float | None = None,
    min_cost: float | None = None,
    max_pop: float | None = None,
) -> list[dict]:
    if side not in _SIDES:
        raise HTTPException(
            status_code=400,
            detail="Side must be 'call' or 'put'.",
        )
    cfg = PRESETS[preset]
    preset_side = cfg.get("side", "call")
    if preset_side != side:
        raise HTTPException(
            status_code=400,
            detail=f"preset {preset!r} is for side {preset_side!r}, not {side!r}",
        )
    cost_cap = cfg.get("max_cost", MAX_LOT_COST) if max_cost is None else max_cost
    pop_floor = cfg.get("min_pop", 0.0) if min_pop is None else min_pop
    volume_floor = cfg.get("volume_min", 0.0) if min_volume is None else min_volume
    # Additive bounds only: no preset entry, so a preset switch can never
    # silently reset a caller-supplied range.
    cost_floor = 0.0 if min_cost is None else _f(min_cost)
    pop_cap = math.inf if max_pop is None else _f(max_pop)

    kept: list[dict] = []
    for row in rows:
        if _f(row.get("cost_lot")) > cost_cap:
            continue
        if _f(row.get("cost_lot")) < cost_floor:
            continue
        if _f(row.get("pop")) < pop_floor:
            continue
        if _f(row.get("pop")) > pop_cap:
            continue
        if _f(row.get("volume")) < volume_floor:
            continue
        if "d1_min" in cfg and _f(row.get("d1")) < cfg["d1_min"]:
            continue
        if cfg.get("d1_strict") and _f(row.get("d1")) <= 0:
            continue
        if "d5_min" in cfg and _f(row.get("d5")) < cfg["d5_min"]:
            continue
        if cfg.get("d5_strict") and _f(row.get("d5")) <= 0:
            continue
        if "vol_ratio_min" in cfg and _f(row.get("vol_ratio")) < cfg["vol_ratio_min"]:
            continue
        if cfg.get("exclude_setups") and row.get("setup") in cfg["exclude_setups"]:
            continue
        if cfg.get("setup_in") and row.get("setup") not in cfg["setup_in"]:
            continue
        if "d1_lt" in cfg and _f(row.get("d1")) >= cfg["d1_lt"]:
            continue
        if "d5_lt" in cfg and _f(row.get("d5")) >= cfg["d5_lt"]:
            continue
        if "d5_le" in cfg and _f(row.get("d5")) > cfg["d5_le"]:
            continue
        if "above20_lt" in cfg and _f(row.get("above20")) >= cfg["above20_lt"]:
            continue
        if "iv_le" in cfg and _f(row.get("iv")) > cfg["iv_le"]:
            continue
        if cfg.get("near_high"):
            hi20 = _f(row.get("_hi20"))
            if hi20 <= 0 or _f(row.get("spot")) < 0.98 * hi20:
                continue
        kept.append(row)

    # Stable least-significant-key-first passes allow mixed sort directions;
    # all-descending call presets keep their previous ordering.
    for key, descending in reversed(cfg.get("sort") or ()):
        kept.sort(key=lambda r, k=key: _f(r.get(k)), reverse=bool(descending))
    return kept


def public_row(row: dict) -> dict:
    public = {k: v for k, v in row.items() if not k.startswith("_")}
    setup = public.get("setup") or "WATCH"
    public["setup_label"] = SETUP_LABELS.get(setup, setup)
    public["setup_rank"] = SETUP_RANKS.get(setup, 6)
    return public


_GENERIC_UPSTREAM_ERROR = "Market data request failed"


def _human_error(value, *, fallback: str = _GENERIC_UPSTREAM_ERROR) -> str:
    """Return a short human sentence for a user-facing error field.

    ``value`` may be an exception, an ``HTTPException.detail`` (dict or
    string) or any other detail. Dicts are mined for their message/detail/code;
    exceptions and anything that would render as a Python repr are replaced by
    ``fallback`` so a response never carries ``{'code': ...}``.
    """
    if isinstance(value, dict):
        for key in ("message", "detail", "code"):
            candidate = value.get(key)
            if isinstance(candidate, str) and candidate.strip():
                value = candidate
                break
        else:
            return fallback
    elif isinstance(value, BaseException):
        detail = (
            getattr(value, "detail", None)
            if isinstance(value, HTTPException)
            else None
        )
        if detail is None:
            return fallback
        return _human_error(detail, fallback=fallback)
    if not isinstance(value, str):
        return fallback
    text = value.strip()
    if not text or text.startswith(("{", "[")):
        return fallback
    return text


def _empty_response(
    side: str,
    expiry: str | None,
    expiries: list[dict],
    preset: str,
    errors: list,
    warnings: list,
) -> dict:
    return {
        "status": "ok",
        "as_of": datetime.now(config.IST).isoformat(),
        "side": side,
        "expiry": expiry or "",
        "expiries": expiries,
        "preset": preset,
        "scanned": 0,
        "matched": 0,
        "stale": False,
        "warnings": warnings,
        "rows": [],
        "errors": errors,
    }


async def _get_chain(
    symbol: str,
    instrument_key: str,
    expiry: str,
    *,
    force: bool,
    sem: asyncio.Semaphore,
) -> dict:
    cache_key = (symbol, expiry)
    now = time.monotonic()
    if not force:
        cached = _CHAIN_CACHE.get(cache_key)
        if cached and now - cached[0] < CHAIN_TTL_SEC:
            return cached[1]

    async with sem:
        payload = await fetch_upstox(
            "/option/chain",
            {"instrument_key": instrument_key, "expiry_date": expiry},
        )
    parsed = parse_chain(payload)
    _CHAIN_CACHE[cache_key] = (time.monotonic(), parsed)
    return parsed


def _daily_candle_endpoint(instrument_key: str, today: date) -> str:
    encoded = urllib.parse.quote(instrument_key, safe="")
    start = today - timedelta(days=DAILY_LOOKBACK_DAYS)
    return (
        f"/historical-candle/{encoded}/day/{today.isoformat()}/{start.isoformat()}"
    )


async def _get_momentum(
    symbol: str,
    instrument_key: str,
    *,
    force: bool,
    sem: asyncio.Semaphore,
) -> dict | None:
    now = time.monotonic()
    if not force:
        cached = _MOMENTUM_CACHE.get(symbol)
        if cached and now - cached[0] < MOMENTUM_TTL_SEC:
            return cached[1]

    endpoint = _daily_candle_endpoint(instrument_key, _today())
    async with sem:
        payload = await fetch_upstox(endpoint)

    data = (payload or {}).get("data") or {}
    candles = data.get("candles") or []
    # Upstox v2 returns newest-first; momentum reads chronological.
    if isinstance(candles, list):
        candles = list(reversed(candles))
    momentum = momentum_from_candles(candles)
    if momentum is None:
        return None
    _MOMENTUM_CACHE[symbol] = (time.monotonic(), momentum)
    return momentum


async def _build_snapshot(
    expiry: str,
    contracts: list[dict],
    *,
    force: bool,
) -> dict:
    universe = universe_for_expiry(contracts, expiry)
    symbols = list(universe)
    chain_sem = asyncio.Semaphore(CHAIN_CONCURRENCY)
    candle_sem = asyncio.Semaphore(CANDLE_CONCURRENCY)
    errors: list[dict] = []
    error_lock = asyncio.Lock()

    # A dead token must fail once, not fan out into 200+ upstream 401s.
    if symbols:
        first = symbols[0]
        first_info = universe.get(first) or {}
        first_key = first_info.get("underlying_key")
        if first_key:
            try:
                await _get_chain(
                    first, first_key, expiry, force=force, sem=chain_sem
                )
            except HTTPException as exc:
                _detail = exc.detail if isinstance(exc.detail, dict) else {}
                _credential_missing = _detail.get("code") == "upstox_credential_missing" or (
                    "credential not configured" in str(exc.detail).lower()
                )
                if exc.status_code in (401, 403) or _credential_missing:
                    _warning = (
                        "Upstox credential not configured — reconnect Upstox in Settings"
                        if _credential_missing
                        else "Upstox token expired or invalid — reconnect the broker"
                    )
                    logger.warning(
                        "options screener: chain auth failed for %s: %s",
                        first,
                        exc.detail,
                        exc_info=True,
                    )
                    return {
                        "as_of": datetime.now(config.IST).isoformat(),
                        "scanned": len(symbols),
                        "rows": [],
                        "errors": [
                            {
                                "symbol": "",
                                "stage": "auth",
                                "error": _human_error(
                                    exc.detail, fallback=_warning
                                )[:160],
                            }
                        ],
                        "warnings": [_warning],
                    }
                raise

    async def one(symbol: str) -> list[dict]:
        info = universe.get(symbol) or {}
        instrument_key = info.get("underlying_key")
        if not instrument_key:
            instrument_key = await asyncio.to_thread(get_instrument_key, symbol)
        try:
            chain, momentum = await asyncio.gather(
                _get_chain(
                    symbol, instrument_key, expiry, force=force, sem=chain_sem
                ),
                _get_momentum(symbol, instrument_key, force=force, sem=candle_sem),
            )
        except Exception as exc:  # noqa: BLE001 - one bad symbol must not kill the scan
            logger.warning(
                "options screener: fetch failed for %s", symbol, exc_info=True
            )
            async with error_lock:
                errors.append(
                    {
                        "symbol": symbol,
                        "stage": "fetch",
                        "error": _human_error(exc)[:160],
                    }
                )
            return []
        if not chain or not momentum:
            return []
        # Snapshot keeps every OTM call; the request's otm_min/otm_max are
        # applied per request so widening them does not force a rebuild.
        return build_candidates(
            symbol,
            momentum,
            chain,
            int(info.get("lot_size") or 0),
            otm_min=0.0,
            otm_max=100.0,
        )

    results = await asyncio.gather(*(one(symbol) for symbol in symbols))
    rows = [row for part in results for row in part]
    warnings: list[str] = []
    if errors:
        warnings.append(f"{len(errors)} of {len(symbols)} symbols failed to fetch")

    return {
        "as_of": datetime.now(config.IST).isoformat(),
        "scanned": len(symbols),
        "rows": rows,
        "errors": errors[:50],
        "warnings": warnings,
    }


@router.get("/screener")
async def get_options_screener(
    expiry: str | None = Query(None, description="Expiry YYYY-MM-DD (nearest by default)"),
    symbol: str | None = Query(None, description="Restrict scan to one F&O symbol"),
    side: str = Query("call", description="call|put"),
    preset: str | None = Query(None, description="|".join(PRESETS)),
    limit: int = Query(100, ge=1, le=500),
    max_cost: float | None = Query(None, ge=0, description="Max cost per lot (₹)"),
    min_cost: float | None = Query(None, ge=0, description="Min cost per lot (₹)"),
    min_pop: float | None = Query(None, description="Min probability of profit (%)"),
    max_pop: float | None = Query(None, ge=0, le=100, description="Max probability of profit (%)"),
    min_volume: float | None = Query(None, ge=0, description="Min option volume"),
    otm_min: float = Query(2.0, ge=0, description="Min OTM %"),
    otm_max: float = Query(10.0, ge=0, description="Max OTM %"),
    refresh: bool = Query(False, description="Bypass snapshot/chain/momentum caches"),
):
    """Rank OTM calls or puts on the NSE stock F&O universe by momentum and torque."""
    if side not in _SIDES:
        raise HTTPException(
            status_code=400,
            detail="Side must be 'call' or 'put'.",
        )
    # Only an omitted preset gets a side-aware default; an explicit one is
    # always validated below, so a cross-side pairing still fails loudly.
    preset = preset or ("put_momentum" if side == "put" else "cheap_momentum")
    if preset not in PRESETS:
        raise HTTPException(
            status_code=400,
            detail="Unknown preset. Pick one from the preset menu.",
        )
    if otm_min > otm_max:
        raise HTTPException(
            status_code=400, detail="otm_min must be <= otm_max"
        )
    # Ranges are only cross-checked when both ends are explicit; a lone end
    # against a preset default just filters (possibly to empty), never 400s.
    if min_cost is not None and max_cost is not None and min_cost > max_cost:
        raise HTTPException(
            status_code=400, detail="min_cost must be <= max_cost"
        )
    if min_pop is not None and max_pop is not None and min_pop > max_pop:
        raise HTTPException(
            status_code=400, detail="min_pop must be <= max_pop"
        )

    today = _today()
    if expiry:
        try:
            expiry = datetime.strptime(expiry, "%Y-%m-%d").date().isoformat()
        except (TypeError, ValueError):
            raise HTTPException(
                status_code=400,
                detail="Expiry must be a date like 2026-03-27.",
            )

    try:
        contracts = await asyncio.to_thread(load_contracts)
    except Exception as exc:  # noqa: BLE001 - missing file must not 500
        logger.warning("options screener: instruments unavailable", exc_info=True)
        return _empty_response(
            side,
            expiry,
            [],
            preset,
            [
                {
                    "symbol": "",
                    "stage": "instruments",
                    "error": _human_error(
                        exc, fallback="F&O instrument file unavailable"
                    )[:160],
                }
            ],
            ["F&O instrument file unavailable"],
        )

    expiry_dates = list_expiries(contracts, today)
    expiries = [
        {
            "date": d,
            "days_to_expiry": (date.fromisoformat(d) - today).days,
        }
        for d in expiry_dates
    ]
    if not expiry_dates:
        return _empty_response(
            side, expiry, expiries, preset, [], ["no listed F&O expiries"]
        )

    if expiry is None:
        expiry = expiry_dates[0]
    elif expiry not in expiry_dates:
        raise HTTPException(
            status_code=400,
            detail="That expiry isn't listed. Choose one of the available expiries.",
        )

    requested_symbol = (symbol or "").strip().upper() or None
    if requested_symbol is not None:
        requested_symbol = alias_map().get(requested_symbol, requested_symbol)
    if requested_symbol is not None and requested_symbol not in universe_for_expiry(
        contracts, expiry
    ):
        return _empty_response(
            side,
            expiry,
            expiries,
            preset,
            [],
            [f"symbol {requested_symbol!r} is not in the F&O universe"],
        )

    cached = _SNAPSHOT_CACHE.get(expiry)
    stale = False
    warnings: list[str] = []
    fresh_cache = (
        not refresh
        and cached is not None
        and time.monotonic() - cached[0] < SNAPSHOT_TTL_SEC
    )

    if requested_symbol is not None:
        # Scan only the requested symbol; bypass the expiry-keyed snapshot
        # cache so a restricted scan can never poison full-universe reads.
        try:
            snapshot = await _build_snapshot(
                expiry,
                [c for c in contracts if c.get("symbol") == requested_symbol],
                force=refresh,
            )
        except Exception as exc:  # noqa: BLE001 - transient upstream failure
            logger.warning("options screener: snapshot build failed", exc_info=True)
            return _empty_response(
                side,
                expiry,
                expiries,
                preset,
                [
                    {
                        "symbol": requested_symbol,
                        "stage": "snapshot",
                        "error": _human_error(
                            exc, fallback="Snapshot build failed"
                        )[:160],
                    }
                ],
                ["snapshot build failed"],
            )
    elif fresh_cache:
        snapshot = cached[1]
    else:
        try:
            built = await _build_snapshot(expiry, contracts, force=refresh)
            # An empty rebuild with an older snapshot is a refresh failure, not
            # a real market state — keep the last good scan.
            if not built["rows"] and cached is not None and built["errors"]:
                raise RuntimeError("refresh returned no rows")
            snapshot = built
            _SNAPSHOT_CACHE[expiry] = (time.monotonic(), snapshot)
        except Exception as exc:  # noqa: BLE001 - transient upstream failure
            logger.warning("options screener: snapshot build failed", exc_info=True)
            if cached is not None:
                snapshot = cached[1]
                stale = True
                warnings.append(
                    "refresh failed "
                    f"({_human_error(exc)}); serving cached snapshot"
                )
            else:
                return _empty_response(
                    side,
                    expiry,
                    expiries,
                    preset,
                    [
                        {
                            "symbol": "",
                            "stage": "snapshot",
                            "error": _human_error(
                                exc, fallback="Snapshot build failed"
                            )[:160],
                        }
                    ],
                    ["snapshot build failed"],
                )

    # Older cached snapshots predate `side`; those rows are calls.
    matched_rows = apply_preset(
        [
            row
            for row in snapshot["rows"]
            if (row.get("side") or "call") == side
            and otm_min <= _f(row.get("otm_pct")) <= otm_max
        ],
        preset,
        side=side,
        max_cost=max_cost,
        min_pop=min_pop,
        min_volume=min_volume,
        min_cost=min_cost,
        max_pop=max_pop,
    )
    matched = len(matched_rows)
    rows = [
        {**public_row(r), "rank": i} for i, r in enumerate(matched_rows[:limit])
    ]

    return {
        "status": "ok",
        "as_of": snapshot["as_of"],
        "side": side,
        "expiry": expiry,
        "expiries": expiries,
        "preset": preset,
        "scanned": snapshot["scanned"],
        "matched": matched,
        "stale": stale,
        "warnings": list(snapshot.get("warnings") or []) + warnings,
        "rows": rows,
        "errors": snapshot.get("errors") or [],
    }
