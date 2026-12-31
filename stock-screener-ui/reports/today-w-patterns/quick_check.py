#!/usr/bin/env python3
"""One unified, causal quick-check for W / Inverse-W (M) setups.

Canonical quality scorer: ``chart_patterns.local_wm._scan_raw`` +
``_enrich_one`` with the MNQ report's exact settings
(``min_span=4``, ``neckline_tol='auto'``, ``conf_delay_grace=2``,
``outer_pct_max=0.35``), emitting ``QUALITY_TIERS`` score / grade / tier.
``chart_patterns.detectors.structure.enumerate_structural_patterns`` is merged
into the SAME ranked table; structural-only rows carry the exact gate failure
from the canonical scorer's gate predicates (reason explainer only, never a
second quality scorer).

Usage:
    .venv/bin/python reports/today-w-patterns/quick_check.py \\
        [--universe {us,india,all}] [SYMBOL ...] \\
        [--tfs 1m,5m,15m,30m,1h,4h,1D] [--lookback 12] [--last-hours N] [--sr] [--json-out PATH] \\
        [--as-of "30 Dec 2026, 1:20 PM ET"] [--event-guard-minutes 60] \\
        [--telegram] [--telegram-charts] [--loop SECONDS] [--until "30 Dec 2026, 11:00 PM IST"]

GET-only market data. No orders, no DB writes, no secrets printed.
M6E1 has no causal OHLC in this environment: it emits a QUOTE ONLY — NO CANDLE FEED row
and never fabricates candles or W/M patterns.
"""

from __future__ import annotations

import argparse
import bisect
import json
import math
import re
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yfinance as yf

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ALPHASHRI = ROOT.parent
for p in (str(ROOT), str(ALPHASHRI), str(HERE)):
    if p not in sys.path:
        sys.path.insert(0, p)

from dotenv import load_dotenv

load_dotenv(ROOT / ".env")
import config  # noqa: E402

from chart_patterns import features as F  # noqa: E402
from chart_patterns.detectors import structure as ST  # noqa: E402
from chart_patterns.detectors.common import get_swings  # noqa: E402
from chart_patterns.detectors.reversal import _min_depth_floor  # noqa: E402
from chart_patterns.indices import INDEX_KEYS  # noqa: E402
from chart_patterns.local_wm import (  # noqa: E402
    QUALITY_TIERS,
    _CONFIRM_MIN_BARS,
    _CONFIRM_SPAN_MULT,
    _MAX_WAIT,
    _MIN_SIDE_FRAC,
    _OUTER_MIN_BARS,
    _OUTER_SPAN_MULT,
    _SIM_MAX_PCT,
    _SparseExtreme,
    _RightmostGT,
    _atr_prefix,
    _compact_gate_pass,
    _enrich_one,
    _nearest_pivot,
    _outer_gate_pass,
    _prefix_window,
    _scan_raw,
    _window_mean,
)

IST = ZoneInfo("Asia/Kolkata")
ET = ZoneInfo("America/New_York")
UTC = ZoneInfo("UTC")

UNIVERSE_SYMBOLS = {
    "us": ["MNQ=F", "MGC=F", "CL=F", "MES=F", "M6E1"],
    "india": ["NIFTY", "SENSEX"],
}
def _setup_display(grade) -> str:
    """A+/A/B/C/D setup labels (display only; internal research tiers unchanged)."""
    import sys as _sys
    from pathlib import Path as _P
    _here = str(Path(__file__).resolve().parent)
    if _here not in _sys.path:
        _sys.path.insert(0, _here)
    from live_nifty_sensex import setup_label
    return setup_label(grade)

DEFAULT_TFS = "1m,5m,15m,30m,1h,4h,1D"
MODE_FULL = "0.5R/1.5R (full size)"
MODE_PARTIAL = "50%@0.5R + 50%@1.5R"
MODE_14 = "1:4"
OUTCOME_MODES = (MODE_FULL, MODE_PARTIAL, MODE_14)
QUALITY_SETTINGS = dict(
    min_span=4, neckline_tol="auto", conf_delay_grace=2, outer_pct_max=0.35
)
SHORT_NAMES = {
    "IST": "IST", "Asia/Kolkata": "IST",
    "ET": "ET", "America/New_York": "ET",
    "UTC": "UTC",
}
ZONES = {"IST": IST, "ET": ET, "UTC": UTC}

# (USD multiplier per 1.00 quote unit, stated round-turn fee USD/contract).
FUTURES_SPECS = {
    "NQ=F": (20.0, 4.0),
    "MNQ=F": (2.0, 2.0),
    "ES=F": (50.0, 4.0),
    "MES=F": (5.0, 4.0),
    "YM=F": (5.0, 4.0),
    "RTY=F": (5.0, 4.0),
    "MGC=F": (1.0, 6.0),
    "GC=F": (100.0, 6.0),
    "CL=F": (1000.0, 12.0),
    # Micro EUR/USD (CME_MINI:M6E1!): EUR 12,500 contract -> $12,500 per 1.0000 move.
    "M6E1": (12500.0, 2.40),
}
FUTURES_FEE_ESTIMATED = {"M6E1"}

# Proven quote-only facts: TradingView CME_MINI:M6E1! = Micro EUR/USD Futures.
# Live quote is fetched GET-only from the TV futures scanner using gitignored .env
# cookies; 1.0622 (30 Dec 2026) is only the static fallback snapshot. No causal
# OHLC exists for M6E=F, 6E=F, EUR=F or M6E1 in yfinance; never synthesize candles.
M6E1_TV_SYMBOL = "CME_MINI:M6E1!"
M6E1_QUOTE = 1.0622
M6E1_QUOTE_DATE = "30 Dec 2026"
M6E1_TICK = 0.00005
M6E1_TICK_USD = 0.625
M6E1_STATIC_DELAY_LABEL = (
    "TradingView streaming (delayed/streaming as reported) fallback: "
    "static observed snapshot 1.0622 (30 Dec 2026), not a live tick"
)
M6E1_DELAY_LABEL = M6E1_STATIC_DELAY_LABEL
M6E1_NO_OHLC_NOTE = (
    "no causal OHLC: yfinance has no candles for M6E=F / 6E=F / EUR=F / M6E1; "
    "no candles or W/M patterns fabricated"
)
QUOTE_ONLY_SYMBOLS = {
    "M6E1": {
        "tv_symbol": M6E1_TV_SYMBOL, "quote": M6E1_QUOTE, "quote_date": M6E1_QUOTE_DATE,
        "update_mode": "unavailable", "live": False,
        "description": "Micro EUR/USD Futures", "change": None, "volume": None,
        "mult": FUTURES_SPECS["M6E1"][0], "fee": FUTURES_SPECS["M6E1"][1],
        "contract_size": "EUR 12,500", "tick": M6E1_TICK, "tick_usd": M6E1_TICK_USD,
        "provider": "TradingView quote only", "delay_label": M6E1_STATIC_DELAY_LABEL,
        "note": M6E1_NO_OHLC_NOTE,
    }
}


class NoCandleFeed(RuntimeError):
    """Raised for a verified quote-only symbol with no causal OHLC feed."""

YF_PLAN = {
    "1m": ("1m", "7d"),
    "3m": ("1m", "7d"),
    "5m": ("5m", "1mo"),
    "10m": ("5m", "1mo"),
    "15m": ("15m", "59d"),
    "30m": ("30m", "59d"),
    "1h": ("60m", "3mo"),
    "2h": ("60m", "3mo"),
    "3h": ("60m", "3mo"),
    "4h": ("60m", "3mo"),
    "1D": ("1d", "2y"),
    "1W": ("1wk", "5y"),
}
RESAMPLE_RULE = {"3m": "3min", "10m": "10min", "2h": "2h", "3h": "3h", "4h": "4h"}
UPSTOX_PLAN = {
    "1m": ("minutes", 1, "1minute"),
    "3m": ("minutes", 3, "3minute"),
    "5m": ("minutes", 5, "5minute"),
    "10m": ("minutes", 10, "10minute"),
    "15m": ("minutes", 15, "15minute"),
    "30m": ("minutes", 30, "30minute"),
    "1h": ("hours", 1, "1hour"),
    "4h": ("hours", 4, "4hour"),
    "1D": ("days", 1, "1day"),
}

INDIA_YF_FALLBACK = {
    "NIFTY": "^NSEI",
    "SENSEX": "^BSESN",
    "BANKNIFTY": "^NSEBANK",
    "INDIAVIX": "^INDIAVIX",
}
UPSTOX_LABEL = "Upstox V3 (GET-only Analytics Token; historical+intraday; feed delay unspecified / non-streaming)"
YF_LABEL = "yfinance (Yahoo delayed, non-real-time)"
YF_US_LABEL = "yfinance (Yahoo delayed ~10 min, non-real-time; CME futures)"
TELEGRAM_STATE = Path(
    "/workspaces/test-rag/.agent-artifacts/w-m-research/quick_check_telegram_seen.json"
)
CHART_TELEGRAM_STATE = Path(
    "/workspaces/test-rag/.agent-artifacts/w-m-research/quick_check_chart_seen.json"
)
# 31 Dec 2026 geometry audit: STANDARD is the worst executable geometry tier
# and is discarded from alerting (see standard-grade-audit.md). One-shot research
# rows remain visible.
QUALIFYING_QUALITY_TIERS = {"PLATINUM", "GOLD"}
QUALIFYING_STRUCTURAL_GRADES = {"PLATINUM", "GOLD", "EDGE", "APEX"}
# 31 Dec 2026 11-symbol geometry audit: genuine breakouts >= 1.0xATR(14 at decision),
# STANDARD/WEAK noise clustered at 1.2-2.0xATR but failed local_wm (0/11).
GEOMETRY_MIN_DEPTH_ATR = 1.0
telegram_chart = None  # lazily imported (or injected by tests); no secret or network at import

# Static, causal pre-event calendar: only published release times known ahead of time.
# Never infer event times from market data; extend only with verifiable published schedules.
DEFAULT_EVENT_GUARD_MINUTES = 60
EVENT_GUARD_POST_MINUTES = 15
HIGH_IMPACT_EVENTS = (
    {
        "name": "Fed December FOMC minutes",
        "utc": "2026-12-30T19:00:00Z",
        "et": "30 Dec 2026, 2:00 PM ET",
        "ist": "31 Dec 2026, 12:30 AM IST",
        "source": "Reuters (published schedule, confirmed 30 Dec 2026)",
    },
    {
        "name": "US weekly jobless claims",
        "utc": "2026-12-31T13:30:00Z",
        "et": "31 Dec 2026, 8:30 AM ET",
        "ist": "31 Dec 2026, 7:00 PM IST",
        "source": "30 Dec 2026 market wrap (published schedule)",
    },
)


@dataclass(frozen=True)
class MarketSpec:
    raw: str
    yf_symbol: str
    zone: ZoneInfo
    zone_label: str
    mult: float | None
    fee: float | None
    unit: str
    provider: str
    delay_label: str
    upstox_symbol: str | None = None
    upstox_exchange: str = "NSE_EQ"
    upstox_inst_type: str = "EQ"
    universe: str = "us"


def zone_name(z: ZoneInfo) -> str:
    return SHORT_NAMES.get(str(z), str(z))


def human_dt(ts, zone: ZoneInfo) -> str:
    t = pd.Timestamp(ts)
    if t.tz is None:
        t = t.tz_localize(UTC)
    t = t.tz_convert(zone)
    h = t.strftime("%I").lstrip("0") or "12"
    return f"{t.strftime('%d %b %Y')}, {h}:{t.strftime('%M %p')} {zone_name(zone)}"


def human_both(ts, primary: ZoneInfo) -> str:
    t = pd.Timestamp(ts)
    if t.tz is None:
        t = t.tz_localize(UTC)
    other = ET if primary is IST else IST
    a = human_dt(t, primary)
    b = human_dt(t, other)
    b_day, _, b_clock = b.partition(", ")
    a_day, _, a_clock = a.partition(", ")
    return f"{a} / {b_clock}" if a_day == b_day else f"{a} / {b}"


def parse_when(text: str, default_zone: ZoneInfo) -> pd.Timestamp:
    s = text.strip()
    try:
        t = pd.Timestamp(s)
        if t.tz is None:
            t = t.tz_localize(default_zone)
        return t.tz_convert(UTC)
    except ValueError:
        pass
    for label, z in (("IST", IST), ("ET", ET), ("UTC", UTC)):
        if s.endswith(" " + label):
            body = s[: -len(label)].strip()
            for fmt in ("%d %b %Y, %I:%M %p", "%d %b %Y %I:%M %p", "%d %b %Y, %H:%M"):
                try:
                    return pd.Timestamp(datetime.strptime(body, fmt)).tz_localize(z).tz_convert(UTC)
                except ValueError:
                    continue
    raise ValueError(f"cannot parse date-time {text!r}; use e.g. '30 Dec 2026, 3:53 PM IST'")


def event_guard_status(as_of=None, guard_minutes: int = DEFAULT_EVENT_GUARD_MINUTES) -> dict:
    """Evaluate the causal pre-event guard from published times only (no look-ahead).

    Active window: [-EVENT_GUARD_POST_MINUTES, +guard_minutes] minutes relative to a
    listed release, where positive minutes-to-event means before the release.
    """
    if as_of is None:
        now = pd.Timestamp(datetime.now(UTC))
    elif isinstance(as_of, str):
        now = parse_when(as_of, UTC)
    else:
        now = pd.Timestamp(as_of)
        now = now.tz_localize(UTC) if now.tz is None else now.tz_convert(UTC)
    base = {
        "active": False, "guard_minutes": int(guard_minutes),
        "post_minutes": EVENT_GUARD_POST_MINUTES,
        "as_of": human_both(now, IST), "as_of_utc": now.isoformat(),
        "event": None, "minutes_to_event": None, "banner": "",
    }
    if guard_minutes <= 0:
        return base
    hits = []
    for ev in HIGH_IMPACT_EVENTS:
        mins = round((pd.Timestamp(ev["utc"]) - now).total_seconds() / 60.0, 2)
        if -EVENT_GUARD_POST_MINUTES <= mins <= guard_minutes:
            hits.append((mins, ev))
    if not hits:
        return base
    mins, ev = min(hits, key=lambda pair: pair[0])
    minutes_label = f"{mins:g}"
    timing = (f"{minutes_label} min to release" if mins >= 0
              else f"T+{abs(mins):g} min after release "
                   f"(minutes-to-event {minutes_label}; spread/liquidity window)")
    banner = "\n".join([
        "EVENT GUARD: FLATTEN / NO NEW POSITIONS",
        f"  Event: {ev['name']}",
        f"  Published time: {ev['et']} / {ev['ist']} ({ev['source']})",
        f"  Minutes to event: {timing}",
        f"  As-of: {human_both(now, IST)} · guard window {guard_minutes} min before / "
        f"{EVENT_GUARD_POST_MINUTES} min after release",
        "  Action: flatten / no new positions; new entry alerts suppressed in --telegram/--loop mode.",
    ])
    return {**base, "active": True, "event": ev, "minutes_to_event": mins, "banner": banner}


def fmt_price(v: float, spec: MarketSpec | None = None) -> str:
    if v is None or not math.isfinite(float(v)):
        return "n/a"
    return f"{float(v):,.2f}"


def fmt_signed(v: float, unit: str = "pts") -> str:
    if v is None or not math.isfinite(float(v)):
        return "n/a"
    return f"{v:+.2f} {unit}"


_upstox_api = None


def upstox_client():
    global _upstox_api
    if _upstox_api is not None:
        return _upstox_api
    token = getattr(config, "UPSTOX_ANALYTICS_TOKEN", "") or ""
    if not token:
        return None
    try:
        from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

        api = UpstoxAPI(
            api_key=config.UPSTOX_API_KEY or "",
            api_secret=config.UPSTOX_API_SECRET or "",
            quiet=True,
        )
        api.auth_handler.access_token = token
        _upstox_api = api
    except Exception:
        _upstox_api = None
    return _upstox_api


def classify_symbol(raw: str) -> MarketSpec:
    sym = raw.strip().upper()
    if sym in QUOTE_ONLY_SYMBOLS:
        q = QUOTE_ONLY_SYMBOLS[sym]
        return MarketSpec(sym, "", ET, "ET", q["mult"], q["fee"], "USD/contract",
                          q["provider"], q["delay_label"], universe="us")
    if sym in FUTURES_SPECS:
        mult, fee = FUTURES_SPECS[sym]
        return MarketSpec(sym, sym, ET, "ET", mult, fee, "USD/contract", "yfinance",
                          YF_US_LABEL, universe="us")
    if "=" in sym:
        raise ValueError(f"unsupported future {sym!r}: no verified multiplier / round-turn fee")
    if sym in INDEX_KEYS:
        yf_sym = INDIA_YF_FALLBACK.get(sym)
        return MarketSpec(
            sym, yf_sym or sym, IST, "IST", None, None, "index points",
            "Upstox V3" if upstox_client() else "yfinance",
            UPSTOX_LABEL if upstox_client() else YF_LABEL,
            upstox_symbol=sym,
            upstox_exchange="NSE_INDEX" if INDEX_KEYS[sym].startswith("NSE_") else "BSE_INDEX",
            upstox_inst_type="INDEX", universe="india",
        )
    if sym.startswith("^"):
        return MarketSpec(sym, sym, ET, "ET", None, None, "index points", "yfinance",
                          YF_LABEL, universe="us")
    if sym.endswith(".NS") or sym.endswith(".BO"):
        exch = "BSE_EQ" if sym.endswith(".BO") else "NSE_EQ"
        base = sym.rsplit(".", 1)[0]
        has_up = upstox_client() is not None
        return MarketSpec(
            sym, sym, IST, "IST", None, None, "stock points",
            "Upstox V3" if has_up else "yfinance",
            UPSTOX_LABEL if has_up else YF_LABEL,
            upstox_symbol=base, upstox_exchange=exch, upstox_inst_type="EQ",
            universe="india",
        )
    # Plain symbol: Upstox NSE_EQ first when the Analytics Token is present,
    # otherwise yfinance US equity. A failed Upstox NSE lookup falls back below.
    if upstox_client() is not None:
        return MarketSpec(
            sym, sym, IST, "IST", None, None, "stock points",
            "Upstox V3 -> yfinance fallback", UPSTOX_LABEL,
            upstox_symbol=sym, upstox_exchange="NSE_EQ", upstox_inst_type="EQ",
            universe="india",
        )
    return MarketSpec(sym, sym, ET, "ET", None, None, "stock points", "yfinance",
                      YF_LABEL, universe="us")


def _upstox_frame(api, spec: MarketSpec, tf: str) -> pd.DataFrame | None:
    if tf not in UPSTOX_PLAN or not spec.upstox_symbol:
        return None
    unit, interval, intra_interval = UPSTOX_PLAN[tf]
    today = datetime.now(IST)
    days = 400 if unit == "days" else (90 if unit == "hours" else 30)
    try:
        hist = api.fetch_historical_data_v3(
            symbol=spec.upstox_symbol, unit=unit, interval=interval,
            from_date=(today - timedelta(days=days)).strftime("%Y-%m-%d"),
            to_date=(today + timedelta(days=1)).strftime("%Y-%m-%d"),
            instrument_type=spec.upstox_inst_type, exchange=spec.upstox_exchange,
        )
        live = None
        if unit == "minutes":
            live = api.fetch_intraday_data_v3(
                symbol=spec.upstox_symbol, interval=intra_interval,
                instrument_type=spec.upstox_inst_type, exchange=spec.upstox_exchange,
            )
        parts = []
        for part in (hist, live):
            if part is None or part.empty:
                continue
            p = part[["open", "high", "low", "close", "volume"]].copy()
            p.index = pd.to_datetime(p.index, utc=True)
            parts.append(p)
        if not parts:
            return None
        d = pd.concat(parts).sort_index()
        d = d[~d.index.duplicated(keep="last")]
        return F.normalize_ohlcv(d)
    except Exception:
        return None


def _yf_frame(spec: MarketSpec, tf: str) -> pd.DataFrame | None:
    if tf not in YF_PLAN or not spec.yf_symbol:
        return None
    interval, period = YF_PLAN[tf]
    try:
        raw = yf.download(
            spec.yf_symbol, period=period, interval=interval, progress=False,
            auto_adjust=False, prepost=False, threads=False,
        )
    except Exception:
        return None
    if raw is None or raw.empty:
        return None
    if isinstance(raw.columns, pd.MultiIndex):
        raw.columns = [str(c[0]) for c in raw.columns]
    raw = raw.rename(columns=str.lower)
    if "volume" not in raw.columns:
        raw["volume"] = 0.0
    raw = raw[["open", "high", "low", "close", "volume"]].apply(
        pd.to_numeric, errors="coerce"
    ).dropna(subset=["open", "high", "low", "close"])
    if raw.empty:
        return None
    if raw.index.tz is None:
        raw.index = raw.index.tz_localize(UTC)
    else:
        raw.index = raw.index.tz_convert(UTC)
    if tf in RESAMPLE_RULE:
        agg = {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
        raw = raw.resample(RESAMPLE_RULE[tf], label="left", closed="left").agg(agg).dropna(subset=["close"])
    return F.normalize_ohlcv(raw)


def fetch_m6e1_quote() -> dict:
    """GET-only fresh TradingView futures quote for M6E1; never print or log cookies."""
    base = QUOTE_ONLY_SYMBOLS["M6E1"]
    fallback = {
        "quote": base["quote"], "quote_date": base["quote_date"],
        "update_mode": base["update_mode"], "live": False,
        "description": base["description"], "change": None, "volume": None,
        "provider": base["provider"], "delay_label": base["delay_label"],
    }
    try:
        load_dotenv(ROOT / ".env")
        from api.tv import auth
        import requests

        ck = auth.get_tv_cookies()
        if not ck:
            return fallback
        resp = requests.post(
            "https://scanner.tradingview.com/futures/scan",
            json={"symbols": {"tickers": [M6E1_TV_SYMBOL]},
                  "columns": ["close", "change", "update_mode", "volume", "description"]},
            cookies=ck if isinstance(ck, dict) else None,
            timeout=15,
        )
        if resp.status_code != 200:
            return fallback
        rows = (resp.json() or {}).get("data") or []
        if not rows or not isinstance(rows[0], dict):
            return fallback
        d = rows[0].get("d")
        if not isinstance(d, list) or len(d) < 5:
            return fallback
        close, change, mode, volume, desc = d[:5]
        close = float(close)
        if not math.isfinite(close) or close <= 0:
            return fallback
        mode = str(mode or "unknown")
        return {
            "quote": close, "quote_date": human_both(datetime.now(UTC), ET),
            "update_mode": mode, "live": True,
            "description": str(desc or base["description"]),
            "change": change, "volume": volume,
            "provider": base["provider"],
            "delay_label": (
                f"TradingView streaming (delayed/streaming as reported: update_mode={mode}); "
                f"fresh GET-only quote ({human_both(datetime.now(UTC), ET)})"
            ),
        }
    except Exception:
        return fallback


def quote_only_record(spec: MarketSpec, quote_info: dict | None = None) -> dict:
    """Verified quote-only row for M6E1: live TV quote + delay label, zero candles."""
    q = QUOTE_ONLY_SYMBOLS[spec.raw]
    info = quote_info or q
    return {
        "symbol": spec.raw, "tv_symbol": q["tv_symbol"], "quote": info["quote"],
        "quote_date": info["quote_date"], "update_mode": info.get("update_mode", "unavailable"),
        "live_streaming": bool(info.get("live", False)),
        "description": info.get("description", q["description"]),
        "change": info.get("change"), "volume": info.get("volume"),
        "contract_size": q["contract_size"],
        "mult_usd_per_1.0000": q["mult"], "tick": q["tick"], "tick_usd": q["tick_usd"],
        "fee_round_turn_usd": q["fee"], "fee_estimated": spec.raw in FUTURES_FEE_ESTIMATED,
        "gross_note": "gross P&L shown separately from $2.40 estimated round-turn fee/contract",
        "provider": info["provider"], "delay_label": info["delay_label"],
        "candle_feed": q["note"], "status": "QUOTE ONLY — NO CANDLE FEED",
        "patterns_generated": 0, "unit": spec.unit, "universe": spec.universe,
    }


def fetch_frame(spec: MarketSpec, tf: str) -> tuple[pd.DataFrame, MarketSpec]:
    if spec.raw in QUOTE_ONLY_SYMBOLS:
        raise NoCandleFeed(f"{spec.raw} {tf}: {QUOTE_ONLY_SYMBOLS[spec.raw]['note']}")
    api = upstox_client()
    if api is not None and spec.provider.startswith("Upstox"):
        d = _upstox_frame(api, spec, tf)
        if d is not None and not d.empty:
            return d, MarketSpec(
                spec.raw, spec.yf_symbol, spec.zone, spec.zone_label, spec.mult, spec.fee,
                spec.unit, "Upstox V3", UPSTOX_LABEL,
                spec.upstox_symbol, spec.upstox_exchange, spec.upstox_inst_type,
                universe=spec.universe,
            )
        if spec.provider == "Upstox V3 -> yfinance fallback":
            candidates = [spec.raw]
            if not spec.raw.endswith(".NS"):
                candidates.append(spec.raw + ".NS")
            for yf_sym in candidates:
                fb = MarketSpec(spec.raw, yf_sym, spec.zone, spec.zone_label,
                                None, None, spec.unit, "yfinance", YF_LABEL,
                                universe=spec.universe)
                d = _yf_frame(fb, tf)
                if d is not None and not d.empty:
                    if yf_sym.endswith(".NS"):
                        fb = MarketSpec(spec.raw, yf_sym, IST, "IST", None, None,
                                        spec.unit, "yfinance", YF_LABEL,
                                        universe=spec.universe)
                    return d, fb
    d = _yf_frame(spec, tf)
    if d is None or d.empty:
        raise RuntimeError(f"no candles for {spec.raw} {tf} (Upstox/yfinance)")
    used = MarketSpec(
        spec.raw, spec.yf_symbol, spec.zone, spec.zone_label, spec.mult, spec.fee,
        spec.unit, "yfinance", spec.delay_label,
        spec.upstox_symbol, spec.upstox_exchange, spec.upstox_inst_type,
        universe=spec.universe,
    )
    return d, used


def scan_quality(frame: pd.DataFrame, tf: str) -> list[dict]:
    """Canonical local W/M scorer: _scan_raw + _enrich_one, exact MNQ settings."""
    h = frame["high"].to_numpy(float)
    l = frame["low"].to_numpy(float)
    atr_arr = _atr_prefix(frame)
    raw = _scan_raw(frame, tf, QUALITY_SETTINGS["min_span"], QUALITY_SETTINGS["neckline_tol"], atr_arr)
    if not raw:
        return []
    extremes = (_RightmostGT(h), _RightmostGT(-l), _SparseExtreme(h), _SparseExtreme(l))
    try:
        time_strs = [_ist_str(ts) for ts in frame.index]
    except Exception:
        time_strs = None
    out = []
    for r in raw:
        rec = _enrich_one(
            frame, r, QUALITY_SETTINGS["conf_delay_grace"],
            QUALITY_SETTINGS["outer_pct_max"], atr_arr, extremes, time_strs,
        )
        if rec is not None:
            rec["conf_ts"] = frame.index[rec["conf_idx"]]
            out.append(rec)
    return out


def _ist_str(ts) -> str:
    stamp = pd.Timestamp(ts)
    if stamp.tzinfo is None:
        stamp = stamp.tz_localize(UTC)
    return str(stamp.tz_convert(IST))


def diagnose_candidate(frame: pd.DataFrame, tf: str, kind: str, b1: int, p: int, b2: int, conf: int) -> list[dict]:
    """Explain every canonical gate for one candidate (never a second scorer)."""
    h = frame["high"].to_numpy(float)
    l = frame["low"].to_numpy(float)
    c = frame["close"].to_numpy(float)
    atr_arr = _atr_prefix(frame)
    ph_all, pl_all = get_swings(frame, {})
    ph = [i for i, _ in ph_all]
    pl = [i for i, _ in pl_all]
    direction = 1 if kind == "W" else -1
    gates: list[dict] = []

    def add(name: str, ok: bool, pass_detail: str, fail_detail: str | None = None,
            applicable: bool = True) -> None:
        gates.append({"gate": name, "status": "PASS" if ok else "FAIL",
                      "detail": pass_detail if ok else (fail_detail or pass_detail),
                      "applicable": applicable})

    def cmp_le(ok: bool) -> str:
        return "<=" if ok else ">"

    def cmp_ge(ok: bool) -> str:
        return ">=" if ok else "<"

    paired = b2 - b1
    add("min_span", paired >= QUALITY_SETTINGS["min_span"],
        f"paired_span={paired} >= 4", f"paired_span={paired} < 4")
    pivs = ph if direction == 1 else pl
    ext = l if direction == 1 else h
    plo = bisect.bisect_left(pivs, b1 + 2)
    phi = bisect.bisect_left(pivs, b2 - 1)
    central_ok = plo < phi and p in pivs[plo:phi]
    add("central_pivot", central_ok,
        f"{kind} mid pivot bar {p} is in local_wm swing {'highs' if direction == 1 else 'lows'}",
        f"{kind} mid pivot bar {p} is NOT in local_wm swing {'highs' if direction == 1 else 'lows'} "
        f"[{pivs[plo] if plo < len(pivs) else 'n/a'}..{pivs[phi - 1] if phi > 0 else 'n/a'}]")
    st, en = _prefix_window(conf)
    mp = _window_mean(c, st, en)
    atr = float(atr_arr[conf])
    tol = max(0.0005 * mp, 0.1 * atr)
    neck = float(h[p] if direction == 1 else l[p])
    span_ext = float(h[b1:b2 + 1].max() if direction == 1 else l[b1:b2 + 1].min())
    overshoot = max(0.0, span_ext - neck) if direction == 1 else max(0.0, neck - span_ext)
    ntol = max(0.0005 * mp, 0.1 * atr)
    add("neckline_tol_auto", overshoot <= ntol,
        f"neck_overshoot={overshoot:.3f} <= auto tol={ntol:.3f} (neck={neck:.2f})",
        f"neck_overshoot={overshoot:.3f} > auto tol={ntol:.3f} (neck={neck:.2f})")
    base = float(min(l[b1], l[b2]) if direction == 1 else max(h[b1], h[b2]))
    lo_span = float(l[b1:b2 + 1].min() if direction == 1 else -h[b1:b2 + 1].min())
    base_ok = (lo_span >= base * (1 - 1e-4)) if direction == 1 else (-lo_span <= base * (1 + 1e-4))
    add("base_integrity", base_ok,
        f"base={base:.2f} is the extreme of the paired span",
        f"base={base:.2f} is undercut inside the paired span (extreme={lo_span if direction == 1 else -lo_span:.2f})")
    conf_horizon = max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * paired)
    j0, j1 = b2 + 2, min(len(frame), b2 + 2 + _MAX_WAIT, b2 + conf_horizon + 1)
    crossed = (c[j0:j1] > neck) if direction == 1 else (c[j0:j1] < neck)
    first = j0 + int(np.argmax(crossed)) if crossed.any() else None
    add("confirmation", first == conf,
        f"first close through neck={first} == candidate={conf}; delay={conf - b2} bars "
        f"(horizon={conf_horizon}, max_wait={_MAX_WAIT})",
        f"first close through neck={first} != candidate={conf} (delay={conf - b2} bars, horizon={conf_horizon})")
    add("window_lookback", b1 >= st,
        f"b1={b1} >= window_start={st} (conf+1-180)", f"b1={b1} < window_start={st}")
    outer_span = max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * paired)
    anchor = _RightmostGT(h if direction == 1 else -l).rightmost_gt(
        b1, neck if direction == 1 else -neck
    )
    add("outer_anchor", 0 <= anchor and anchor >= b1 - outer_span,
        f"prior swing extreme bar={anchor} within {outer_span} bars before b1={b1}",
        f"no prior swing extreme beyond neck within {outer_span} bars before b1={b1} (found {anchor})")
    sim = abs(ext[b1] - ext[b2]) / mp * 100
    add("similarity", sim <= _SIM_MAX_PCT,
        f"sim_pct={sim:.4f}% <= {_SIM_MAX_PCT}%", f"sim_pct={sim:.4f}% > {_SIM_MAX_PCT}%")
    depth = (neck - base) if direction == 1 else (base - neck)
    floor = _min_depth_floor({"timeframe": tf}, atr, mp)
    floor_note = (f"0.002×mean_price / 0.5-ATR scaled; mean={mp:.2f}, ATR={atr:.2f}")
    add("depth_floor", depth > floor,
        f"depth={depth:.2f} pts > _min_depth_floor={floor:.2f} pts ({floor_note})",
        f"depth={depth:.2f} pts <= _min_depth_floor={floor:.2f} pts ({floor_note})")
    side_frac = ((neck - max(float(l[b1]), float(l[b2]))) if direction == 1
                 else (min(float(h[b1]), float(h[b2])) - neck)) / depth if depth > 0 else 0.0
    add("min_side_frac", side_frac >= _MIN_SIDE_FRAC,
        f"min_side_frac={side_frac:.3f} >= {_MIN_SIDE_FRAC}",
        f"min_side_frac={side_frac:.3f} < {_MIN_SIDE_FRAC}")
    pre = (h[st:b1 + 1].max() if direction == 1 else -l[st:b1 + 1].min())
    prior_ok = (b1 - st <= 2) or (pre >= (base + 0.45 * depth if direction == 1 else -(base - 0.45 * depth)))
    add("prior_leg", bool(prior_ok),
        f"prior extreme covers >= 45% of depth ({depth:.2f} pts)",
        f"prior extreme does not cover 45% of depth ({depth:.2f} pts)")
    left_ok = (anchor >= 0 and (
        (l[anchor:b1 + 1].min() >= l[b1] - tol) if direction == 1
        else (h[anchor:b1 + 1].max() <= h[b1] + tol)))
    right_ok = (l[b2:conf + 1].min() >= l[b2] - tol) if direction == 1 else (h[b2:conf + 1].max() <= h[b2] + tol)
    add("support_hold", bool(left_ok and right_ok),
        f"no undercut beyond tol={tol:.3f}",
        f"left undercut={bool(not left_ok)}, post-B2 undercut={bool(not right_ok)}; tol={tol:.3f}")

    # Enrichment stage: exact local L/R selection, envelope, compact, outer gates.
    right_cands = list(range(b2 + 1, conf + 1))
    ri = (max(right_cands, key=lambda i: h[i]) if direction == 1
          else min(right_cands, key=lambda i: l[i]))
    rp = float(h[ri] if direction == 1 else l[ri])
    cross = None
    for j in range(b1 - 1, max(0, b1 - outer_span) - 1, -1):
        if direction == 1:
            if j > 0 and c[j] < neck <= c[j - 1] and h[j] > neck:
                cross = j
                break
        else:
            if j > 0 and c[j] > neck >= c[j - 1] and l[j] < neck:
                cross = j
                break
    cands = ([cross] if cross is not None else []) + ([anchor] if anchor != cross else [])
    l_h_ext = _SparseExtreme(l)
    h_h_ext = _SparseExtreme(h)

    def compact_for(cd: int) -> tuple[bool, float]:
        seg_ns = frame.index[cd:conf + 1].asi8
        gap_h = float(int(np.diff(seg_ns).max()) / 1e9 / 3600.0) if seg_ns.size > 1 else 0.0
        ok = _compact_gate_pass({
            "outer_leg": b1 - cd, "paired_span": paired, "conf_delay": conf - b2,
            "max_gap_hours": gap_h,
        }, QUALITY_SETTINGS["conf_delay_grace"])
        return bool(ok), gap_h

    def outer_for(cd: int) -> tuple[bool, float, float, float]:
        if cd < 0:
            return False, 0.0, 0.0, float("inf")
        lp = float(l[cd] if direction == 1 else h[cd])
        lf = (lp - neck) / depth if direction == 1 else (neck - lp) / depth if depth > 0 else 0.0
        rf = (rp - neck) / depth if direction == 1 else (neck - rp) / depth if depth > 0 else 0.0
        opct = abs(lp - rp) / ((lp + rp) / 2) * 100 if (lp + rp) > 0 else float("inf")
        ok = _outer_gate_pass({"L_frac": lf, "R_frac": rf, "outer_pct": opct,
                               "direction": direction, "variant": "W" if direction == 1 else "Inverse W"},
                              QUALITY_SETTINGS["outer_pct_max"])
        return bool(ok), lf, rf, opct

    def env_for(cd: int) -> bool:
        if cd < 0 or cd > b1:
            return False
        return (bool(l_h_ext.min(cd, b1) >= l[b1] - tol) if direction == 1
                else bool(h_h_ext.max(cd, b1) <= h[b1] + tol))

    li = cands[0] if cands else -1
    env_ok = env_for(li) if li >= 0 else False
    for cd in cands:
        env = env_for(cd)
        comp, _ = compact_for(cd)
        og, _, _, _ = outer_for(cd) if direction == -1 else (True, 0.0, 0.0, 0.0)
        if env and comp and (direction == 1 or og):
            li, env_ok = cd, True
            break
    mono = 0 <= li < b1 < p < b2 < ri <= conf
    add("outer_monotonic", mono,
        f"L={li} < b1={b1} < p={p} < b2={b2} < R={ri} <= conf={conf}",
        f"non-monotonic pivot order: L={li}, b1={b1}, p={p}, b2={b2}, R={ri}, conf={conf} "
        f"(L candidates={cands})")
    add("envelope", env_ok,
        f"outer leg envelope from L={li} to b1={b1} holds (tol={tol:.3f})",
        f"outer leg envelope from L={li} to b1={b1} broken (tol={tol:.3f}; candidates={cands})")
    compact, gap_h = compact_for(li) if li >= 0 else (False, 0.0)
    cd_lim = max(12, paired) + QUALITY_SETTINGS["conf_delay_grace"]
    c_detail = (f"outer_leg={b1 - li}{cmp_le(b1 - li <= 24)}24, paired={paired}{cmp_le(paired <= 20)}20, "
                f"conf_delay={conf - b2}{cmp_le(conf - b2 <= cd_lim)}{cd_lim}, "
                f"span={conf - li}{cmp_le(conf - li <= 48)}48, gap={gap_h:.2f}h{cmp_le(gap_h <= 4.0)}4h")
    add("compact_gate", compact, c_detail, c_detail)
    if direction == -1:
        outer_ok, lf, rf, opct = outer_for(li) if li >= 0 else (False, 0.0, 0.0, float("inf"))
        min_frac = 0.02 if (direction == -1) else 0.01
        o_detail = (f"L_frac={lf:.3f}, R_frac={rf:.3f}, outer_pct={opct:.3f}% "
                    f"{cmp_le(opct <= QUALITY_SETTINGS['outer_pct_max'])}{QUALITY_SETTINGS['outer_pct_max']}% "
                    f"(shoulders {cmp_ge(lf >= min_frac)}={min_frac} of depth)")
        add("outer_gate_inverse_w", outer_ok, o_detail, o_detail)
    else:
        gates.append({"gate": "outer_gate_inverse_w", "status": "n/a",
                      "detail": "W exempt (Inverse-W outer M-symmetry only)", "applicable": False})
    return gates


def structural_to_indices(frame: pd.DataFrame, sp) -> tuple[int, int, int, int] | None:
    try:
        b1 = int(frame.index.get_loc(pd.Timestamp(sp.t1)))
        b2 = int(frame.index.get_loc(pd.Timestamp(sp.t2)))
        p = int(sp.ip)
        conf = int(frame.index.get_loc(pd.Timestamp(sp.t_breakout)))
        return b1, p, b2, conf
    except (KeyError, ValueError):
        return None


def compute_sr(frame: pd.DataFrame, decision_idx: int, spec: MarketSpec) -> dict:
    """Causal S/R levels: only bars <= decision_idx."""
    f = frame.iloc[: decision_idx + 1]
    h, l, c = f["high"].to_numpy(float), f["low"].to_numpy(float), f["close"].to_numpy(float)
    last = float(c[decision_idx])
    idx = f.index
    zone = spec.zone
    sess = pd.DatetimeIndex(idx).tz_convert(zone)
    dates = sess.date
    cur_date = dates[decision_idx]
    cur_week = sess[decision_idx].isocalendar()[:2]
    levels: list[dict] = []

    def emit(name: str, price: float, when=None, tag: str = "") -> None:
        if price is None or not math.isfinite(float(price)):
            return
        dist = float(price) - last
        levels.append({
            "name": name, "price": round(float(price), 2), "dist": round(dist, 2),
            "abs_dist": round(abs(dist), 2), "side": "above" if dist > 0 else ("below" if dist < 0 else "at"),
            "when": human_dt(when, zone) if when is not None else "n/a", "tag": tag,
        })

    prev_dates = sorted({d for d in dates if d < cur_date})
    pdh = pdl = pp_h = pp_l = pp_c = None
    prev_day_when = None
    if prev_dates:
        pd_last = prev_dates[-1]
        mask = np.array([d == pd_last for d in dates])
        pdh, pdl = float(h[mask].max()), float(l[mask].min())
        pp_h, pp_l, pp_c = pdh, pdl, float(c[mask][-1])
        prev_day_when = idx[int(np.flatnonzero(mask)[-1])]
        emit("PDH", pdh, prev_day_when, "prior completed day high")
        emit("PDL", pdl, prev_day_when, "prior completed day low")
        P = (pp_h + pp_l + pp_c) / 3
        emit("P", P, prev_day_when, "classic pivot")
        emit("R1", 2 * P - pp_l, prev_day_when, "classic pivot")
        emit("R2", P + (pp_h - pp_l), prev_day_when, "classic pivot")
        emit("S1", 2 * P - pp_h, prev_day_when, "classic pivot")
        emit("S2", P - (pp_h - pp_l), prev_day_when, "classic pivot")
    else:
        for nm in ("PDH", "PDL", "P", "R1", "R2", "S1", "S2"):
            levels.append({"name": nm, "price": None, "dist": None, "abs_dist": None,
                           "side": "n/a", "when": "n/a", "tag": "no prior completed day in frame"})

    prev_weeks = [w for w in sorted({(int(s.isocalendar()[0]), int(s.isocalendar()[1])) for s in sess})
                  if w < cur_week]
    if prev_weeks:
        wk = prev_weeks[-1]
        wmask = np.array([(int(s.isocalendar()[0]), int(s.isocalendar()[1])) == wk for s in sess])
        wh, wl = float(h[wmask].max()), float(l[wmask].min())
        emit("Prior-week high", wh, idx[int(np.flatnonzero(wmask)[-1])], "prior completed ISO week high")
        emit("Prior-week low", wl, idx[int(np.flatnonzero(wmask)[-1])], "prior completed ISO week low")
    else:
        for nm in ("Prior-week high", "Prior-week low"):
            levels.append({"name": nm, "price": None, "dist": None, "abs_dist": None,
                           "side": "n/a", "when": "n/a", "tag": "no prior completed ISO week in frame"})

    ph_all, pl_all = get_swings(f, {})
    recent_hi = [(i, v) for i, v in ph_all if i < decision_idx][-3:]
    recent_lo = [(i, v) for i, v in pl_all if i < decision_idx][-3:]
    for i, v in recent_hi:
        emit("Swing high", v, idx[i], "recent causal swing high")
    for i, v in recent_lo:
        emit("Swing low", v, idx[i], "recent causal swing low")

    fvgs = [z for z in ST.fvg_zones(f) if z["i"] + 2 <= decision_idx]
    fvg_summary = {}
    for d in ("BULL", "BEAR"):
        side_z = [z for z in fvgs if z["dir"] == d]
        if side_z:
            nearest = min(side_z, key=lambda z: min(
                abs(z["edge_lo"] - last), abs(z["edge_hi"] - last)
            ))
            fvg_summary[d] = {
                "edge_lo": round(float(nearest["edge_lo"]), 2),
                "edge_hi": round(float(nearest["edge_hi"]), 2),
                "dist_lo": round(float(nearest["edge_lo"]) - last, 2),
                "dist_hi": round(float(nearest["edge_hi"]) - last, 2),
                "confirmed": human_dt(idx[nearest["i"] + 2], zone),
                "gap_atr": round(float(nearest["gap"]), 2),
            }
        else:
            fvg_summary[d] = None

    return {
        "last_close": round(last, 2),
        "last_time": human_both(idx[decision_idx], zone),
        "levels": levels,
        "fvg": fvg_summary,
        "confirmed_fvg_count": len(fvgs),
    }


def sr_context(sr: dict, side: int) -> str:
    aligned = "BULL" if side == 1 else "BEAR"
    fvg = sr["fvg"].get(aligned)
    parts = []
    if fvg:
        nearest_edge = min((fvg["edge_lo"], fvg["edge_hi"]), key=lambda v: abs(v - sr["last_close"]))
        parts.append(f"nearest {aligned} FVG {fmt_price(nearest_edge)} ({fmt_signed(nearest_edge - sr['last_close'])})")
    else:
        parts.append(f"no confirmed {aligned} FVG")
    piv = next((lv for lv in sr["levels"] if lv["name"] == "P" and lv["price"] is not None), None)
    if piv:
        parts.append(f"P {fmt_price(piv['price'])} ({fmt_signed(piv['dist'])})")
    pdh = next((lv for lv in sr["levels"] if lv["name"] == "PDH" and lv["price"] is not None), None)
    pdl = next((lv for lv in sr["levels"] if lv["name"] == "PDL" and lv["price"] is not None), None)
    if pdh and pdl:
        parts.append(f"PDH/PDL {fmt_price(pdh['price'])}/{fmt_price(pdl['price'])}")
    return "; ".join(parts)


def simulate_outcome(frame: pd.DataFrame, dec_idx: int, side: int, depth: float,
                     spec: MarketSpec, mode: str) -> dict:
    """Next-bar-open fill, stop-first; costs only where real & stated.

    ``MODE_PARTIAL`` mirrors ``simulate_nifty_sensex.py:refined_partial_edges``:
    50% banked at 0.5R, 50% runner to 1.5R or stop, blended 0.5*(leg1+leg2).
    """
    atr = float(F.atr(frame, 14).to_numpy(float)[dec_idx])
    entry_idx = dec_idx + 1
    if entry_idx >= len(frame):
        return {"mode": mode, "status": "NO NEXT BAR", "entry": None, "stop": None,
                "target": None, "exit": None, "points": None, "gross": None, "net": None,
                "cost": "n/a", "sizing": mode}
    entry = float(frame["open"].iloc[entry_idx])
    partial = mode == MODE_PARTIAL
    if mode in (MODE_FULL, MODE_PARTIAL):
        risk, reward = 0.5 * depth, 1.5 * depth
    elif mode == MODE_14:
        risk, reward = 1.0 * atr, 4.0 * atr
    else:
        raise ValueError(mode)
    stop = entry - side * risk
    target = entry + side * reward
    partial_target = entry + side * (0.5 * depth) if partial else None
    h = frame["high"].to_numpy(float)
    l = frame["low"].to_numpy(float)
    c = frame["close"].to_numpy(float)
    result, exit_i, exit_px = "OPEN", len(frame) - 1, float(c[-1])
    leg1_done, leg1_pts, leg1_time = False, 0.0, None
    for j in range(entry_idx, len(frame)):
        hit_stop = (l[j] <= stop) if side == 1 else (h[j] >= stop)
        hit_target = (h[j] >= target) if side == 1 else (l[j] <= target)
        if hit_stop:
            exit_i, exit_px = j, stop
            result = "PARTIAL→STOP" if (partial and leg1_done) else "STOP"
            break
        if partial and not leg1_done and (
            (h[j] >= partial_target) if side == 1 else (l[j] <= partial_target)
        ):
            leg1_done, leg1_pts, leg1_time = True, side * (partial_target - entry), frame.index[j]
        if hit_target:
            exit_i, exit_px = j, target
            result = "PARTIAL→TARGET" if partial else "TARGET"
            break
    leg2_pts = side * (exit_px - entry)
    pts = 0.5 * (leg1_pts + leg2_pts) if partial else leg2_pts
    blended_exit = entry + side * pts
    gross = spec.mult * pts if spec.mult is not None else None
    net = gross - spec.fee if gross is not None else None
    est = (" ESTIMATE (not verified; gross shown separately)"
           if spec.raw in FUTURES_FEE_ESTIMATED else "")
    cost = (f"${spec.fee:.2f}/contract round-turn fee{est} deducted"
            f"{' once on blended 0.5+0.5 contract' if partial else ''} "
            f"(multiplier ${spec.mult:.0f}/pt; no slippage)"
            if spec.mult is not None else "0 costs modelled (index/stock points; no slippage or option premium)")
    return {
        "mode": mode, "status": result, "sizing": mode,
        "entry": round(entry, 2), "entry_time": human_both(frame.index[entry_idx], spec.zone),
        "stop": round(stop, 3), "target": round(target, 3),
        "partial_target": None if not partial else round(partial_target, 3),
        "exit": round(blended_exit, 3), "runner_exit": round(exit_px, 3),
        "exit_time": human_both(frame.index[exit_i], spec.zone),
        "exit_time_short": human_dt(frame.index[exit_i], spec.zone),
        "leg1_pts": None if not partial else round(leg1_pts, 3),
        "leg2_pts": None if not partial else round(leg2_pts, 3),
        "leg1_done": None if not partial else leg1_done,
        "leg1_time": None if (not partial or leg1_time is None) else human_dt(leg1_time, spec.zone),
        "bars_held": exit_i - entry_idx, "points": round(pts, 3),
        "gross": None if gross is None else round(gross, 2),
        "net": None if net is None else round(net, 2), "cost": cost,
        "atr_at_decision": round(atr, 3),
    }


def outcome_text(res: dict) -> str:
    if res["status"] == "NO NEXT BAR":
        return "NO NEXT BAR"
    money = (f" → {'-' if res['net'] < 0 else '+'}${abs(res['net']):,.2f} net"
             if res["net"] is not None else "")
    unit = f"{res['points']:+.2f} pts" + (" blended" if res.get("partial_target") is not None else "") + money
    leg = ""
    if res.get("partial_target") is not None:
        bank = f"50% banked @ {res['partial_target']:.2f} ({res['leg1_time']})" if res["leg1_done"] else "50% partial not hit"
        leg = f" [{bank}; leg1 {res['leg1_pts']:+.2f}, leg2 {res['leg2_pts']:+.2f}]"
    return (f"{res['status']} @ {res['runner_exit']:.2f} ({res['exit_time_short']}); "
            f"stop {res['stop']:.2f} / tgt {res['target']:.2f}; {unit}{leg}")


def causal_prefix_check(frame: pd.DataFrame, tf: str, decision_idx: int,
                        q_all: list[dict], s_all: list) -> dict:
    """Prove features/gates never read bars past the decision bar."""
    prefix = frame.iloc[: decision_idx + 1]
    q_pre = scan_quality(prefix, tf)
    ids = lambda recs: sorted((r["conf_idx"], r["variant"], round(float(r.get("depth", 0.0)), 3)) for r in recs)
    q_ok = ids([r for r in q_all if r["conf_idx"] <= decision_idx]) == ids(q_pre)
    s_pre = ST.enumerate_structural_patterns(prefix, timeframe=tf)
    s_ids = lambda recs: sorted((r.breakout, r.kind, round(float(r.depth), 3)) for r in recs)
    s_ok = s_ids([r for r in s_all if r.breakout <= decision_idx]) == s_ids(s_pre)
    return {"status": "PASS" if (q_ok and s_ok) else "FAIL",
            "quality_match": q_ok, "structural_match": s_ok,
            "prefix_bars": decision_idx + 1, "full_bars": len(frame)}


def real_chain_premium(spec: MarketSpec, side: int, spot: float, cache: dict) -> dict | None:
    """Real GET-only Upstox chain quote for the nearest 1-step ITM option leg."""
    if spec.universe != "india" or spec.raw not in ("NIFTY", "SENSEX") or not upstox_client():
        return None
    if spec.raw not in cache:
        try:
            import live_nifty_sensex as vg
            cache[spec.raw] = vg.fetch_chain_quotes(spec.raw)
        except Exception as exc:
            print(f"CHAIN: {spec.raw} unavailable ({type(exc).__name__})")
            cache[spec.raw] = {}
    quotes = cache[spec.raw]
    if not quotes:
        return None
    step = 50 if spec.raw == "NIFTY" else 100
    opt = "CE" if side == 1 else "PE"
    strike = (math.floor(spot / step) * step - step if side == 1
              else math.ceil(spot / step) * step + step)
    q = quotes.get((opt, strike))
    if not q or q.get("ask") is None:
        return None
    return {
        "option": f"{spec.raw} {int(strike)} {opt}",
        "expiry": q.get("expiry"), "ask": round(float(q["ask"]), 2),
        "bid": None if q.get("bid") is None else round(float(q["bid"]), 2),
        "delta": q.get("delta"), "iv": q.get("iv"), "oi": q.get("oi"),
        "ts_ist": q.get("ts_ist"),
        "source": q.get("source", "upstox /v2/option/chain"),
        "note": "real order-book snapshot only; NOT used in point outcomes; no Δ0.70 proxy, no assumed ₹ P&L",
    }


def telegram_ready() -> bool:
    return (bool(config.TELEGRAM_CONFIG.get("enabled", True))
            and bool(config.TELEGRAM_CONFIG.get("bot_token"))
            and bool(config.TELEGRAM_CONFIG.get("chat_id")))


def load_seen(path: Path = TELEGRAM_STATE) -> set[str]:
    if not path.is_file():
        return set()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return set(data.get("seen", [])) if isinstance(data, dict) else set()
    except Exception as exc:
        print(f"TELEGRAM: state read failed ({type(exc).__name__})")
        return set()


def save_seen(seen: set[str], path: Path = TELEGRAM_STATE) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"seen": sorted(seen)[-500:]}, indent=2) + "\n", encoding="utf-8")
        tmp.replace(path)
    except Exception as exc:
        print(f"TELEGRAM: state write failed ({type(exc).__name__})")


def adapt_signal_for_alert(row: dict, out: dict) -> dict:
    """Map a quick_check row to the canonical live_nifty_sensex.format_signal_alert dict."""
    q, st = row.get("quality"), row.get("structural")
    partial = row.get("outcomes", {}).get(MODE_PARTIAL, {})
    chain = row.get("chain")
    if chain:
        parts = chain["option"].split()
        option = {
            "type": parts[-1], "strike": float(parts[1]),
            "lot": 65 if row["symbol"] == "NIFTY" else 20,
            "moneyness": "1-step ITM",
        }
        premium = {"entry": {
            "ask": chain["ask"], "bid": chain["bid"], "delta": chain["delta"],
            "iv": chain.get("iv"), "oi": chain.get("oi"),
            "expiry": chain.get("expiry"), "ts_ist": chain.get("ts_ist"),
        }}
    else:
        option = {"type": "FUT" if row.get("unit") == "USD/contract" else "IDX",
                  "strike": None, "lot": 1, "moneyness": "n/a (no assumed premium)"}
        premium = {}
    sr = out.get("sr", {}).get(f"{row['symbol']}|{row['tf']}", {})
    levels = sr.get("levels", [])
    pivot = next((lv["price"] for lv in levels if lv["name"] == "P"), None)
    pdh = next((lv["price"] for lv in levels if lv["name"] == "PDH"), None)
    pdl = next((lv["price"] for lv in levels if lv["name"] == "PDL"), None)
    aligned = "BULL" if row.get("side") == 1 else "BEAR"
    fvg = sr.get("fvg", {}).get(aligned)
    if fvg:
        fvg = {"dir": aligned, "edge_lo": fvg["edge_lo"], "edge_hi": fvg["edge_hi"]}
    provider = next((s["provider"] for s in out.get("sources", [])
                     if s["symbol"] == row["symbol"] and s["tf"] == row["tf"]), "n/a")
    return {
        "symbol": row["symbol"], "tf": row["tf"], "kind": row["kind"],
        "grade": q["grade"] if q else (st["grade"] if st else "n/a"),
        "quality_tier": q["tier"] if q else "structural-only",
        "quality_score": q["score"] if q else None,
        "t_breakout": pd.Timestamp(row["decision_ts"]),
        "source": f"{row.get('universe', 'us').upper()} · {row.get('time', 'n/a')} · {provider}",
        "option": option, "premium": premium,
        "spot": partial.get("entry"), "stop": partial.get("stop"),
        "partial": partial.get("partial_target"), "runner": partial.get("target"),
        "pivot": pivot, "pdh": pdh, "pdl": pdl, "fvg": fvg,
        "live_pnl_rs": None,
    }


def telegram_send_qualifying(out: dict) -> dict:
    """One canonical-format alert per newly discovered qualifying row; deduped in JSON state."""
    if not telegram_ready():
        return {"status": "disabled (credentials empty) — no-op", "sent": 0, "skipped": 0}
    try:
        from trading.telegram_notifier import send_alert
        from live_nifty_sensex import format_signal_alert
    except Exception as exc:
        return {"status": f"import failed ({type(exc).__name__})", "sent": 0, "skipped": 0}
    seen = load_seen()
    sent = skipped = 0
    for r in out["rows"]:
        if not row_qualifies(r):
            continue
        q, st = r["quality"], r["structural"]
        st_grade = ((st["grade"] if st else None)
                    or ("APEX" if st and st.get("apex_confluence") else None)
                    or ("EDGE" if st and st.get("edge_confluence") else None))
        key = (f"{r['symbol']}|{r['tf']}|{r['kind']}|{r['decision_idx']}|"
               f"{q['tier'] if q else 'structural-only'}|{st_grade or 'n/a'}")
        if key in seen:
            skipped += 1
            continue
        try:
            msg = format_signal_alert(adapt_signal_for_alert(r, out))
        except Exception as exc:
            print(f"TELEGRAM: format failed ({type(exc).__name__})")
            continue
        try:
            ok = send_alert(msg, cooldown_key="quick_check:" + key)
        except Exception as exc:
            print(f"TELEGRAM: send failed ({type(exc).__name__})")
            continue
        if ok:
            seen.add(key)
            sent += 1
    if sent:
        save_seen(seen)
    return {"status": "ok", "sent": sent, "skipped": skipped,
            "formatter": "live_nifty_sensex.format_signal_alert"}


def _row_depth_atr(r: dict) -> float | None:
    """Causal depth / ATR(14 at decision); None when no verified causal ATR exists."""
    for cand in (r.get("depth_atr"), (r.get("structural") or {}).get("depth_atr")):
        if cand is not None:
            try:
                val = float(cand)
                if math.isfinite(val) and val > 0:
                    return val
            except (TypeError, ValueError):
                continue
    depth = r.get("depth")
    outcomes = r.get("outcomes") or {}
    atr = next((o.get("atr_at_decision") for o in outcomes.values()
                if isinstance(o, dict) and o.get("atr_at_decision") is not None), None)
    if depth is not None and atr is not None:
        try:
            val = float(depth) / float(atr)
            if math.isfinite(val) and val > 0:
                return val
        except (TypeError, ValueError, ZeroDivisionError):
            return None
    return None


def row_qualifies(r: dict) -> bool:
    """Alert-qualifying formed/confirmed row: kept grades AND causal depth >= 1.0xATR."""
    q, st = r.get("quality"), r.get("structural")
    q_ok = bool(q and q.get("tier") in QUALIFYING_QUALITY_TIERS)
    st_ok = bool(st and (st.get("grade") in QUALIFYING_STRUCTURAL_GRADES
                         or st.get("edge_confluence") or st.get("apex_confluence")))
    depth_atr = _row_depth_atr(r)
    return bool((q_ok or st_ok) and depth_atr is not None
                and depth_atr >= GEOMETRY_MIN_DEPTH_ATR)


def chart_row_key(r: dict) -> str:
    q, st = r.get("quality"), r.get("structural")
    return (f"chart|{r['symbol']}|{r['tf']}|{r['kind']}|{r['decision_idx']}|"
            f"{r['decision_ts']}|{q['tier'] if q else 'structural-only'}|"
            f"{(st or {}).get('grade') or 'n/a'}")


def chart_caption_for_row(row: dict, out: dict | None = None) -> str:
    """v3 caption adapted to one quick_check row; no Δ/IV/OI/S/R clutter.

    Reuses live_nifty_sensex.format_signal_alert for the exact v3 hierarchy, then
    swaps its Indian-premium line for the row's stated USD/point cost basis.
    """
    from live_nifty_sensex import format_signal_alert

    text = format_signal_alert(adapt_signal_for_alert(row, out or {}))
    partial = row.get("outcomes", {}).get(MODE_PARTIAL, {})
    if row.get("unit") == "USD/contract" and partial.get("gross") is not None:
        mult, fee = FUTURES_SPECS.get(row["symbol"], (None, None))
        est = (" ESTIMATE, not verified; gross shown separately"
               if row["symbol"] in FUTURES_FEE_ESTIMATED else "")
        fee_txt = (f"${fee:.2f}/contract round-turn{est}" if fee is not None else "fee n/a")
        mult_txt = f"${mult:.0f}/pt" if mult is not None else "multiplier n/a"
        pts = partial.get("points")
        pts_txt = f"{pts:+.2f} pts" if pts is not None else "n/a"
        cost_line = (f"USD/contract ({mult_txt} − {fee_txt}) · "
                     f"gross {'+' if partial['gross'] >= 0 else '-'}${abs(partial['gross']):,.2f} / "
                     f"net {'+' if partial['net'] >= 0 else '-'}${abs(partial['net']):,.2f} "
                     f"({pts_txt} blended)")
    else:
        pts = partial.get("points")
        pts_txt = f"{pts:+.2f} pts" if pts is not None else "n/a"
        cost_line = f"{row.get('unit', 'points')} · {pts_txt} blended (0 costs modelled)"
    lines = text.split("\n")
    for i, ln in enumerate(lines):
        if ln.startswith("REAL ₹") or ln == "REAL PREMIUM UNAVAILABLE":
            lines[i] = cost_line
            return "\n".join(lines)
    return text.replace("REAL PREMIUM UNAVAILABLE", cost_line)


def telegram_send_charts(out: dict) -> dict:
    """Send v3 chart photos for newly discovered qualifying W/M rows; deduped in JSON state."""
    if not telegram_ready():
        return {"status": "disabled (credentials empty) — no-op", "sent": 0, "skipped": 0,
                "state": str(CHART_TELEGRAM_STATE)}
    tc = globals().get("telegram_chart")
    if tc is None:
        try:
            import telegram_chart as tc
        except Exception as exc:
            return {"status": f"import failed ({type(exc).__name__})", "sent": 0, "skipped": 0,
                    "state": str(CHART_TELEGRAM_STATE)}
    seen = load_seen(CHART_TELEGRAM_STATE)
    frames = out.get("_frames") or {}
    sent = skipped = 0
    for r in out.get("rows", []):
        if not row_qualifies(r):
            continue
        key = chart_row_key(r)
        if key in seen:
            skipped += 1
            continue
        frame = frames.get(f"{r['symbol']}|{r['tf']}")
        if frame is None or getattr(frame, "empty", True):
            continue
        try:
            caption = chart_caption_for_row(r, out)
            ok = tc.send_for_row(r, frame, caption)
        except Exception as exc:
            print(f"TELEGRAM CHARTS: send failed ({type(exc).__name__})")
            continue
        if ok:
            seen.add(key)
            sent += 1
    if sent:
        save_seen(seen, CHART_TELEGRAM_STATE)
    return {"status": "ok", "sent": sent, "skipped": skipped,
            "state": str(CHART_TELEGRAM_STATE), "formatter": "v3 (format_signal_alert adapted)"}


def parse_until(text: str) -> pd.Timestamp:
    s = text.strip()
    m = re.fullmatch(r"(\d{1,2}:\d{2})\s+(IST|ET|UTC)", s)
    if m:
        zone = ZONES[m.group(2)]
        h, minute = (int(v) for v in m.group(1).split(":"))
        now = datetime.now(zone)
        return pd.Timestamp(now.replace(hour=h, minute=minute, second=0, microsecond=0)).tz_convert(UTC)
    return parse_when(s, IST)


def run(args) -> dict:
    tfs = [t.strip() for t in args.tfs.split(",") if t.strip()]
    out = {
        "cli": " ".join(sys.argv),
        "universe": args.universe,
        "symbols": args.symbols,
        "quality_settings": QUALITY_SETTINGS,
        "quality_tiers": QUALITY_TIERS,
        "lookback": args.lookback,
        "last_hours": args.last_hours,
        "decision_window": {},
        "sources": [],
        "quote_only": [],
        "causal_checks": [],
        "focus_candles": {},
        "sr": {},
        "rows": [],
        "real_chain_quotes": {},
        "event_guard": event_guard_status(args.as_of, args.event_guard_minutes),
        "_frames": {},
    }
    chain_cache: dict = {}
    specs = [classify_symbol(s) for s in args.symbols]
    focus_window = None
    if args.focus:
        left, sep, right = args.focus.partition(" -> ")
        if not sep:
            raise ValueError("--focus requires 'START -> END' (e.g. '30 Dec 2026, 3:45 PM IST -> 30 Dec 2026, 3:53 PM IST')")
        focus_window = (parse_when(left, IST), parse_when(right, IST))

    fresh_m6e1_quote = fetch_m6e1_quote() if "M6E1" in args.symbols else None
    for spec in specs:
        if spec.raw in QUOTE_ONLY_SYMBOLS:
            qo = quote_only_record(spec, fresh_m6e1_quote if spec.raw == "M6E1" else None)
            out["quote_only"].append(qo)
            out["sources"].append({
                "symbol": spec.raw, "tf": "n/a", "universe": spec.universe,
                "provider": qo["provider"], "delay_label": qo["delay_label"],
                "unit": spec.unit, "bars": 0, "first": "n/a", "last": qo["quote_date"],
                "decision_start": "n/a", "decision_end": "n/a", "outcome_through": "n/a",
                "last_hours": args.last_hours, "quote_only": True, "status": qo["status"],
            })
            continue
        for tf in tfs:
            frame, used = fetch_frame(spec, tf)
            dec_idx = len(frame) - 1
            as_of_utc = None
            if args.as_of is not None:
                as_of_utc = parse_when(args.as_of, used.zone)
                dec_idx = int(frame.index.searchsorted(as_of_utc, side="right")) - 1
                if dec_idx < 0:
                    raise RuntimeError(f"--as-of {args.as_of} precedes first bar for {spec.raw} {tf}")
            if args.last_hours is not None:
                anchor = as_of_utc if as_of_utc is not None else pd.Timestamp(frame.index[dec_idx])
                floor = anchor - pd.Timedelta(hours=args.last_hours)
                start_idx = max(0, int(frame.index.searchsorted(floor, side="left")))
            else:
                start_idx = max(0, dec_idx - args.lookback + 1)
            out["_frames"][f"{spec.raw}|{tf}"] = frame
            out["sources"].append({
                "symbol": spec.raw, "tf": tf, "universe": used.universe,
                "provider": used.provider,
                "delay_label": used.delay_label, "unit": used.unit,
                "bars": len(frame), "first": human_both(frame.index[0], used.zone),
                "last": human_both(frame.index[-1], used.zone),
                "decision_end": human_both(frame.index[dec_idx], used.zone),
                "decision_start": human_both(frame.index[start_idx], used.zone),
                "outcome_through": human_both(frame.index[-1], used.zone),
                "last_hours": args.last_hours,
            })
            out["decision_window"][f"{spec.raw}|{tf}"] = {
                "start_idx": start_idx, "end_idx": dec_idx,
                "start": human_both(frame.index[start_idx], used.zone),
                "end": human_both(frame.index[dec_idx], used.zone),
                "outcome_through": human_both(frame.index[-1], used.zone),
                "last_hours": args.last_hours,
            }

            q_all = scan_quality(frame, tf)
            s_all = ST.enumerate_structural_patterns(frame, timeframe=tf)
            cc = causal_prefix_check(frame, tf, dec_idx, q_all, s_all)
            out["causal_checks"].append({"symbol": spec.raw, "tf": tf, **cc})
            if cc["status"] != "PASS":
                raise RuntimeError(f"causality check failed for {spec.raw} {tf}: {cc}")

            key = f"{spec.raw}|{tf}"
            if args.sr:
                out["sr"][key] = compute_sr(frame, dec_idx, used)

            if focus_window is not None:
                lo, hi = focus_window
                mask = (frame.index >= lo) & (frame.index <= hi)
                sub = frame.loc[mask]
                if not sub.empty:
                    out["focus_candles"][key] = [
                        {
                            "ist": human_dt(ts, IST), "et": human_dt(ts, ET),
                            "open": round(float(r["open"]), 2), "high": round(float(r["high"]), 2),
                            "low": round(float(r["low"]), 2), "close": round(float(r["close"]), 2),
                            "volume": float(r["volume"]),
                        }
                        for ts, r in sub.iterrows()
                    ]

            q_win = [r for r in q_all if start_idx <= r["conf_idx"] <= dec_idx]
            s_win = []
            for sp in s_all:
                if not (start_idx <= sp.breakout <= dec_idx):
                    continue
                ix = structural_to_indices(frame, sp)
                if ix is None:
                    continue
                s_win.append((sp, ix))

            q_by_key = {(r["conf_idx"], int(r["direction"])): r for r in q_win}
            s_by_key = {(ix[3], 1 if sp.kind == "W" else -1): (sp, ix) for sp, ix in s_win}
            all_keys = sorted(set(q_by_key) | set(s_by_key), key=lambda k: (-k[0], k[0]))
            for conf_idx, side in all_keys:
                q = q_by_key.get((conf_idx, side))
                sp_pair = s_by_key.get((conf_idx, side))
                sp, ix = sp_pair if sp_pair else (None, None)
                if q is not None:
                    b1, p, b2 = int(q["b1"]), int(q["p"]), int(q["b2"])
                    kind = "W" if int(q["direction"]) == 1 else "M"
                    depth = float(q["depth"])
                    gates = diagnose_candidate(frame, tf, kind, b1, p, b2, conf_idx)
                else:
                    b1, p, b2, conf_idx = ix
                    kind = sp.kind
                    depth = float(sp.depth)
                    gates = diagnose_candidate(frame, tf, kind, b1, p, b2, conf_idx)
                    first_fail = next((g for g in gates if g["status"] == "FAIL"), None)
                    if first_fail is None:
                        gates.append({"gate": "cooldown_dedup", "status": "FAIL",
                                      "detail": "no canonical enriched record at this decision bar "
                                                "(suppressed by local_wm 10-bar per-variant cooldown)",
                                      "applicable": True})
                o_by_mode = {m: simulate_outcome(frame, conf_idx, side, depth, used, m)
                             for m in OUTCOME_MODES}
                sr = out["sr"].get(key)
                row = {
                    "symbol": spec.raw, "tf": tf, "universe": used.universe,
                    "zone": used.zone_label, "unit": used.unit,
                    "decision_idx": conf_idx,
                    "decision_ts": frame.index[conf_idx].isoformat(),
                    "time": human_both(frame.index[conf_idx], used.zone),
                    "kind": kind, "side": side,
                    "quality": None if q is None else {
                        "score": int(q["quality_score"]), "grade": q["quality_grade"],
                        "tier": q["quality_tier"], "label": q["quality_label"],
                        "badge": f"{_setup_display(q['quality_tier'])} · {q['quality_score']}/100 ({_setup_display(q['quality_grade'])})",
                        "chart_gate_pass": bool(q["chart_gate_pass"]),
                        "neck": q["neck"], "conf_close": q["conf_close"],
                        "sim_pct": q["sim_pct"], "min_side_frac": q["min_side_frac"],
                        "outer_pct": q["outer_pct"], "span_bars": q["span_bars"],
                        "avg_wick": q["avg_wick"], "max_wick": q["max_wick"],
                        "wick_dominated": q["wick_dominated"],
                    },
                    "structural": None if sp is None else {
                        "grade": sp.grade, "depth": round(float(sp.depth), 3),
                        "depth_atr": round(float(sp.depth_atr), 3),
                        "depth_pct": round(float(sp.depth_pct), 4),
                        "similarity_pct": round(float(sp.similarity_pct), 4),
                        "neckline": round(float(sp.neckline), 2),
                        "base": round(float(sp.base), 2),
                        "gap_bars": sp.gap_bars,
                        "aligned_fvg_count": sp.aligned_fvg_count,
                        "edge_confluence": sp.edge_confluence, "apex_confluence": sp.apex_confluence,
                        "reasons": list(sp.reasons),
                    },
                    "depth": round(depth, 3),
                    "depth_atr": (round(depth / atr_dec, 4)
                                  if (atr_dec := float(F.atr(frame, 14).to_numpy(float)[conf_idx]))
                                  and math.isfinite(atr_dec) and atr_dec > 0 else None),
                    "sr_context": sr_context(sr, side) if sr else "n/a (--no-sr)",
                    "outcomes": o_by_mode,
                    "gates": gates,
                    "rejection": None if q is not None else next(
                        (f"{g['gate']} FAIL: {g['detail']}" for g in gates if g["status"] == "FAIL"),
                        "quality absent",
                    ),
                }
                qualifies = row_qualifies(row)
                if qualifies and used.universe == "india" and spec.raw in ("NIFTY", "SENSEX"):
                    ch = real_chain_premium(used, side, float(frame["close"].iloc[conf_idx]), chain_cache)
                    if ch:
                        row["chain"] = ch
                        out["real_chain_quotes"].setdefault(spec.raw, ch)
                out["rows"].append(row)

    # Sort: quality_score desc (None last), then decision bar recency desc (UTC).
    out["rows"].sort(key=lambda r: (
        r["quality"] is None,
        -(r["quality"]["score"] if r["quality"] else 0),
        -r["decision_idx"],
        r["symbol"], r["tf"],
    ))
    return out


def render(out: dict, sr_on: bool) -> str:
    L: list[str] = []
    a = L.append
    a("=" * 118)
    a("UNIFIED QUICK CHECK — one table, two columns (quality shape | structural executable)")
    a("=" * 118)
    guard = out.get("event_guard")
    if guard and guard.get("active"):
        a(guard["banner"])
        a("")
    a("LEGEND: Quality (_scan_raw + _enrich_one, min_span=4 / neckline_tol=auto / conf_delay_grace=2 /")
    a("        outer_pct_max=0.35) is the ONE canonical shape scorer: score 0-100, A+/A/B/C/D and")
    a("        PLATINUM/GOLD/STANDARD/WEAK/REJECT from QUALITY_TIERS. Structural")
    a("        (enumerate_structural_patterns) is the executable column (grade, depth/ATR, outcomes).")
    a("        No competing unexplained grades: A+/B/C come only from quality. A structural-only row")
    a("        is labelled 'structural-only / quality n/a' with the exact canonical gate failure.")
    a("CAUSALITY: all features, gates and S/R use bars <= decision bar; next-bar-open outcomes use")
    a("           later bars strictly as forward simulation. stop-first; no invented slippage/premium.")
    a("OUTCOMES (next-bar-open, stop-first; exact sizing per mode):")
    a("  0.5R/1.5R (full size) = 100% unit: stop entry -+ 0.5*depth, target entry +- 1.5*depth.")
    a("  50%@0.5R + 50%@1.5R (live/bracket) = 50% banked at entry +- 0.5*depth + 50% runner to")
    a("      entry +- 1.5*depth, stop entry -+ 0.5*depth on both legs; blended = 0.5*(leg1+leg2)")
    a("      (partial then stop = 0.00 pts; stop before partial = -0.5*depth).")
    a("  1:4 = 100% unit: stop 1*ATR(14 at decision), target 4*R = 4*ATR.")
    a("UNITS: equities/indices in points; US futures in USD/contract = multiplier * points - stated")
    a("       round-turn fee (MNQ $2/pt − $2, MGC $1/pt − $6, CL $1000/pt − $12, MES $5/pt − $4,")
    a("       NQ $20/pt − $4, ES $50/pt − $4). No Δ0.70 proxy, no assumed ₹, no invented slippage.")
    a("       M6E1 (CME_MINI:M6E1!, Micro EUR/USD): EUR 12,500 → $12,500 per 1.0000 move")
    a("       (tick 0.00005 = $0.625); $2.40/contract round-turn ESTIMATE, not verified —")
    a("       gross shown separately; QUOTE ONLY — NO CANDLE FEED (no W/M patterns fabricated).")
    a(f"UNIVERSE SYMBOLS: us={UNIVERSE_SYMBOLS['us']} · india={UNIVERSE_SYMBOLS['india']} "
      f"(selected={out['universe']})")
    if out.get("last_hours") is not None:
        a(f"LAST-HOURS FILTER: {out['last_hours']:g} h decision window (formed/confirmed W/M rows only)")
    a("")
    a("SOURCE + DELAY LABELS")
    for s in out["sources"]:
        a(f"  {s['symbol']:<10} {s['universe']:<6} {s['tf']:<4} {s['provider']:<24} | {s['delay_label']}")
        a(f"             unit={s['unit']} · bars={s['bars']} · {s['first']} → {s['last']}")
        window_note = (f"last_hours={s['last_hours']:g}" if s.get("last_hours") is not None
                       else f"lookback={out['lookback']} bars")
        a(f"             decision window={s['decision_start']} → {s['decision_end']} "
          f"({window_note}); forward outcomes evaluated through {s['outcome_through']}")
    causal = {c["status"] for c in out["causal_checks"]}
    a(f"CAUSAL PREFIX CHECK: {'PASS' if causal == {'PASS'} else 'FAIL'} "
      f"({len(out['causal_checks'])} symbol/TF frames; full-frame records == prefix-frame records)")
    if out.get("quote_only"):
        a("")
        a("QUOTE ONLY — NO CANDLE FEED")
        for q in out["quote_only"]:
            a(f"  {q['status']} | {q['symbol']} ({q['tv_symbol']}, {q['description']}) · "
              f"quote {q['quote']:.4f} ({q['quote_date']}; update_mode={q['update_mode']}, "
              f"live={q['live_streaming']}) | {q['provider']} | {q['delay_label']}")
            a(f"    {q['contract_size']} → ${q['mult_usd_per_1.0000']:,.0f} per 1.0000 move "
              f"(tick {q['tick']:.5f} = ${q['tick_usd']:.3f}); "
              f"${q['fee_round_turn_usd']:.2f}/contract round-turn ESTIMATE (not verified; "
              f"{q['gross_note']})")
            a(f"    {q['candle_feed']} → patterns_generated={q['patterns_generated']}")
    if "telegram" in out:
        t = out["telegram"]
        a(f"TELEGRAM: {t['status']} (sent={t.get('sent', 0)}, deduped={t.get('skipped', 0)}); "
          f"state={TELEGRAM_STATE}")
    if "telegram_charts" in out:
        t = out["telegram_charts"]
        a(f"TELEGRAM CHARTS: {t['status']} (sent={t.get('sent', 0)}, deduped={t.get('skipped', 0)}); "
          f"state={CHART_TELEGRAM_STATE}")
    a("")

    if out["focus_candles"]:
        a("EXACT CANDLES — FOCUS WINDOW")
        for key, candles in out["focus_candles"].items():
            a(f"  {key} ({len(candles)} bars)")
            a(f"    {'IST':<27} {'ET':<27} {'Open':>10} {'High':>10} {'Low':>10} {'Close':>10} {'Volume':>9}")
            for r in candles:
                a(f"    {r['ist']:<27} {r['et']:<27} {r['open']:>10.2f} {r['high']:>10.2f} "
                  f"{r['low']:>10.2f} {r['close']:>10.2f} {r['volume']:>9.0f}")
        a("")

    if sr_on and out["sr"]:
        a("CAUSAL SUPPORT / RESISTANCE (bars <= decision bar; last-close distance in points)")
        for key, sr in out["sr"].items():
            a(f"  {key} · last close {fmt_price(sr['last_close'])} at {sr['last_time']}")
            line = "    "
            for nm in ("PDH", "PDL", "Prior-week high", "Prior-week low", "P", "R1", "R2", "S1", "S2"):
                lv = next((x for x in sr["levels"] if x["name"] == nm), None)
                if lv and lv["price"] is not None:
                    line += f"{nm}={lv['price']:,.2f} ({lv['dist']:+.2f}) · "
                else:
                    line += f"{nm}=n/a · "
            a(line.rstrip(" · "))
            swings_h = [x for x in sr["levels"] if x["name"] == "Swing high"]
            swings_l = [x for x in sr["levels"] if x["name"] == "Swing low"]
            a("    Recent causal swing highs: " + (
                "; ".join(f"{x['price']:,.2f} ({x['dist']:+.2f}, {x['when']})" for x in swings_h) or "n/a"))
            a("    Recent causal swing lows:  " + (
                "; ".join(f"{x['price']:,.2f} ({x['dist']:+.2f}, {x['when']})" for x in swings_l) or "n/a"))
            for d in ("BULL", "BEAR"):
                f = sr["fvg"].get(d)
                a(f"    Nearest confirmed {d} FVG: " + (
                    f"edges {f['edge_lo']:,.2f} / {f['edge_hi']:,.2f} "
                    f"(distance {f['dist_lo']:+.2f} / {f['dist_hi']:+.2f}, confirmed {f['confirmed']}, "
                    f"gap {f['gap_atr']:,.2f} pts)" if f else "n/a (no confirmed 3-candle FVG <= decision bar)"))
        a("")

    if out.get("real_chain_quotes"):
        a("REAL GET-ONLY CHAIN PREMIUMS (informational; NOT used in point outcomes)")
        for sym, ch in out["real_chain_quotes"].items():
            a(f"  {sym}: {ch['option']} expiry {ch['expiry']} · ask {ch['ask']:.2f} / "
              f"bid {ch['bid'] if ch['bid'] is not None else 'n/a'} / Δ "
              f"{ch['delta'] if ch['delta'] is not None else 'n/a'} · {ch['source']} @ {ch['ts_ist']}")
            a(f"    {ch['note']}")
        a("")

    a("UNIFIED RANKED TABLE — sorted by quality_score desc, then decision recency")
    a("-" * 118)
    hdr = (f"{'#':>2} {'Symbol':<9} {'TF':<4} {'Time (IST / ET)':<54} {'Kind':<4} "
           f"{'Setup quality (A+/A/B/C/D)':<29} {'Structural setup (A+/A/B/C/D · depth/ATR)':<34}")
    a(hdr)
    a("-" * 118)
    for n, r in enumerate(out["rows"], 1):
        q = r["quality"]
        st = r["structural"]
        q_txt = q["badge"] if q else "structural-only / quality n/a"
        st_txt = (f"{_setup_display(st['grade'])} · {st['depth']:.2f} pts / {st['depth_atr']:.2f} ATR" if st else "n/a")
        a(f"{n:>2} {r['symbol']:<9} {r['tf']:<4} {r['time']:<54} {r['kind']:<4} {q_txt:<29} {st_txt:<34}")
        a(f"   S/R: {r['sr_context']}")
        for mode in OUTCOME_MODES:
            a(f"   {mode:<24}: {outcome_text(r['outcomes'][mode])}")
        if q is None:
            a(f"   REJECT: {r['rejection']}")
        if r.get("chain"):
            ch = r["chain"]
            a(f"   REAL CHAIN: {ch['option']} ask {ch['ask']:.2f} / bid "
              f"{ch['bid'] if ch['bid'] is not None else 'n/a'} / Δ "
              f"{ch['delta'] if ch['delta'] is not None else 'n/a'} "
              f"({ch['source']}; informational only, no Δ0.70 proxy)")
        a("-" * 118)

    rej = [r for r in out["rows"] if r["quality"] is None]
    if rej:
        a("GEOMETRY GATE LEDGER — explicit pass/fail for every canonical gate (structural-only rows)")
        for n, r in enumerate(out["rows"], 1):
            if r["quality"] is not None:
                continue
            a(f"  Row #{n} · {r['symbol']} {r['tf']} {r['kind']} @ {r['time']}")
            for g in r["gates"]:
                mark = {"PASS": "PASS", "FAIL": "FAIL", "n/a": " n/a"}[g["status"]]
                a(f"    [{mark}] {g['gate']:<22} {g['detail']}")
        a("")
    acc = [r for r in out["rows"] if r["quality"] is not None]
    if acc:
        a("GEOMETRY GATE LEDGER — accepted quality rows")
        for n, r in enumerate(out["rows"], 1):
            if r["quality"] is None:
                continue
            chart_note = "" if r["quality"]["chart_gate_pass"] else (
                " · chart_gate_pass=False (quality score still emitted; "
                + next((f"first failing gate: {g['gate']}" for g in r["gates"] if g["status"] == "FAIL"),
                       "no failed gate") + ")")
            a(f"  Row #{n} · {r['symbol']} {r['tf']} {r['kind']} @ {r['time']} · "
              f"{r['quality']['badge']}{chart_note}")
            for g in r["gates"]:
                mark = {"PASS": "PASS", "FAIL": "FAIL", "n/a": " n/a"}[g["status"]]
                a(f"    [{mark}] {g['gate']:<22} {g['detail']}")
        a("")
    return "\n".join(L)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("symbols", nargs="*", help="optional explicit symbols; overrides --universe expansion")
    p.add_argument("--universe", choices=("us", "india", "all"), default="all",
                   help="canonical symbol array when no positional symbols are given (default all)")
    p.add_argument("--tfs", default=DEFAULT_TFS, help=f"comma-separated timeframes (default {DEFAULT_TFS})")
    p.add_argument("--lookback", type=int, default=12, help="recent bars per TF used as the decision window (default 12)")
    p.add_argument("--last-hours", type=float, metavar="N", default=None,
                   help="limit the decision window to the last N hours of formed/confirmed W/M patterns "
                        "(overrides --lookback; anchored to --as-of or the last bar)")
    p.add_argument("--sr", action=argparse.BooleanOptionalAction, default=True,
                   help="print causal S/R levels (on by default; --no-sr to disable)")
    p.add_argument("--json-out", type=Path, help="write full structured output to PATH")
    p.add_argument("--as-of", help="right edge of decision window and event-guard clock, e.g. '30 Dec 2026, 3:53 PM IST'")
    p.add_argument("--event-guard-minutes", type=int, default=DEFAULT_EVENT_GUARD_MINUTES, metavar="N",
                   help=f"causal pre-event flatten/no-new-positions window in minutes before a "
                        f"published release (default {DEFAULT_EVENT_GUARD_MINUTES}; 0 disables)")
    p.add_argument("--focus", help="print exact candles in 'START -> END' (IST/ET human or ISO)")
    p.add_argument("--telegram", action="store_true",
                   help="send ONE canonical-format alert per newly discovered qualifying signal")
    p.add_argument("--telegram-charts", action="store_true",
                   help="send v3 chart photos for qualifying formed/confirmed W/M rows via "
                        "telegram_chart.send_for_row (deduped in quick_check_chart_seen.json)")
    p.add_argument("--loop", type=float, metavar="SECONDS",
                   help="optional on-demand repeat interval; one-shot by default")
    p.add_argument("--until", help="optional clock stop for --loop, e.g. '23:00 IST' or full date-time")
    args = p.parse_args()
    if args.lookback < 1:
        p.error("--lookback must be >= 1")
    if args.last_hours is not None and args.last_hours <= 0:
        p.error("--last-hours must be > 0 hours")
    if args.event_guard_minutes < 0:
        p.error("--event-guard-minutes must be >= 0")
    if args.loop is not None and args.loop <= 0:
        p.error("--loop must be > 0 seconds")
    if args.until and args.loop is None:
        p.error("--until requires --loop")
    until_utc = parse_until(args.until) if args.until else None
    if not args.symbols:
        keys = ("us", "india") if args.universe == "all" else (args.universe,)
        args.symbols = [s for k in keys for s in UNIVERSE_SYMBOLS[k]]
    if args.focus:
        left, sep, right = args.focus.partition(" -> ")
        if not sep:
            p.error("--focus requires 'START -> END'")
        parse_when(left, IST)
        parse_when(right, IST)
    while True:
        started = time.monotonic()
        result = run(args)
        guard = result.get("event_guard") or {}
        alert_flags = args.telegram or args.telegram_charts or args.loop
        if guard.get("active"):
            guard["entry_alerts_suppressed"] = bool(alert_flags)
        suppressed = guard.get("active") and bool(args.telegram or args.telegram_charts)
        if args.telegram:
            result["telegram"] = (
                {"status": "suppressed by EVENT GUARD — no new entry alerts", "sent": 0, "skipped": 0}
                if suppressed else telegram_send_qualifying(result)
            )
        if args.telegram_charts:
            result["telegram_charts"] = (
                {"status": "suppressed by EVENT GUARD — no new chart alerts", "sent": 0, "skipped": 0,
                 "state": str(CHART_TELEGRAM_STATE)}
                if suppressed else telegram_send_charts(result)
            )
        print(render(result, args.sr))
        if args.json_out:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            payload = {k: v for k, v in result.items() if not k.startswith("_")}
            args.json_out.write_text(json.dumps(payload, indent=2, default=str) + "\n", encoding="utf-8")
            print(f"JSON written: {args.json_out}")
        if args.loop is None:
            return 0
        if until_utc is not None and pd.Timestamp(datetime.now(UTC)) >= until_utc:
            return 0
        wait = max(0.0, args.loop - (time.monotonic() - started))
        if until_utc is not None:
            remain = (until_utc - pd.Timestamp(datetime.now(UTC))).total_seconds()
            if remain <= 0:
                return 0
            wait = min(wait, remain)
        time.sleep(wait)


if __name__ == "__main__":
    raise SystemExit(main())
