#!/usr/bin/env python3
"""Low-latency Upstox WebSocket W/M alert engine: NIFTY, SENSEX + NIFTY50 heavyweights.

Advisory only: read-only GET/WS, no orders, no DB writes, no ``signals.json`` or
``nifty-sensex-tomorrow.html`` writes, credentials never logged.

Symbol selection rationale (static, NOT a contribution model): the high-weight
NIFTY50 names below are taken from the repo's cached
``api/reports_api.movers.NIFTY50_WEIGHTS`` (Tickertape 2026-10-15 snapshot,
renormalised to 100%). Their exact NSE_EQ keys are resolved from the shared
``upstox_trader/config_and_utils/nse_instruments.json`` master — never hardcoded.
NSE_EQ is canonical for equities (better liquidity, no duplicate BSE_EQ issuer
signals). Weights only choose which stocks to watch; no attribution math.

Reuses the existing stack instead of duplicating it:
* ``api/paper/live_stream.py`` / ``chart_patterns/live_ws.py`` — Upstox
  ``MarketDataStreamerV3`` in ``ltpc`` mode, bounded tick queue, forming IST 1m
  bar aggregator, tick heartbeat, duplicate-frame guard and exponential backoff.
* ``live_nifty_sensex.py`` — canonical v3 ``format_signal_alert``, REST
  ``fetch_1m`` history, ``itm_option``, ``_premium_leg``, ``tier`` /
  ``vg_time_ok`` (09:30-15:30 IST guard) and GET-only ``fetch_chain_quotes``.
* ``chart_patterns.detectors.structure.enumerate_structural_patterns`` — causal
  completed-bar W/M structure (neckline, base, depth, ATR, grade).
* ``telegram_chart.send_for_row`` — compact IST chart photo with v3 caption;
  ``trading.telegram_notifier.send_alert`` is the text-only fallback.

Two alert paths for EVERY subscribed symbol, deduped on
``(symbol, tf, kind, t_breakout)`` in
``/workspaces/test-rag/.agent-artifacts/w-m-research/live_ws_wm_seen.json``:
* forming bar (sub-second): detector over completed + forming 1m bar, gated by
  ``max(0.0005*neck, 0.1*ATR)`` neckline tolerance → FORMING alert + chart.
* completed bar (<=60 s): minute rollover commits the bar → CONFIRMED alert + chart.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import queue
import re
import sys
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
REPO_ROOT = ROOT.parent
for _p in (str(REPO_ROOT), str(ROOT), str(HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

import config  # noqa: E402
from api.reports_api.movers import NIFTY50_WEIGHTS  # noqa: E402
from api.upstox_token import get_upstox_token  # noqa: E402
from chart_patterns import features as F  # noqa: E402
from chart_patterns.detectors.structure import (  # noqa: E402
    _swing_pivots,
    enumerate_structural_patterns,
)
from chart_patterns.live_ws import (  # noqa: E402
    IST,
    ProvisionalAggregator,
    _is_recognized_feed,
    _reconnect_delay,
    normalize_ticks,
)
import live_nifty_sensex as base  # noqa: E402
from live_nifty_sensex import (  # noqa: E402
    _premium_leg,
    fetch_1m,
    fetch_chain_quotes,
    format_signal_alert,
    itm_option,
    tier,
    vg_time_ok,
)
import quick_check as qc  # noqa: E402
import telegram_chart  # noqa: E402
from trading.telegram_notifier import send_alert  # noqa: E402
from utils import instrument_master  # noqa: E402

logger = logging.getLogger(__name__)

from _artifact_paths import wm_artifact_root  # noqa: E402

ARTIFACT_ROOT = wm_artifact_root()
SEEN_PATH = ARTIFACT_ROOT / "live_ws_wm_seen.json"
ALERT_LEDGER_PATH = ARTIFACT_ROOT / "live_ws_wm_alerts.jsonl"
CHART_OUT_DIR = ARTIFACT_ROOT / "ws_charts"
PRE_MSG_PATH = ARTIFACT_ROOT / "telegram_pre_messages.json"

# Static NIFTY50 heavyweight rationale (NOT a contribution model): weights only
# choose which NSE_EQ stocks to watch, from the repo's cached Tickertape
# 2026-10-15 snapshot. NSE_EQ is canonical for equities (better liquidity and
# no duplicate issuer signals vs BSE_EQ); both indices are distinct and kept.
HIGH_WEIGHT_SYMBOLS = tuple(
    sorted(
        ("HDFCBANK", "ICICIBANK", "RELIANCE", "BHARTIARTL", "LT",
         "AXISBANK", "SBIN", "INFY", "KOTAKBANK"),
        key=lambda s: -NIFTY50_WEIGHTS.get(s, 0.0),
    )
)
INDEX_SYMBOLS = ("NIFTY", "SENSEX")
SYMBOLS = INDEX_SYMBOLS + HIGH_WEIGHT_SYMBOLS
INDEX_KEYS = {"NIFTY": "NSE_INDEX|Nifty 50", "SENSEX": "BSE_INDEX|SENSEX"}
INSTRUMENTS_FILE = REPO_ROOT / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
MASTER_SOURCE_LABEL = "nse_instruments.json"


# Portable NSE_EQ fallback for CI / fresh clones where the local instrument
# master (gitignored) is absent; same exact ISINs as the validated master.
FALLBACK_STOCK_KEYS = {
    "HDFCBANK": "NSE_EQ|INE040A01034",
    "ICICIBANK": "NSE_EQ|INE090A01021",
    "RELIANCE": "NSE_EQ|INE002A01018",
    "BHARTIARTL": "NSE_EQ|INE397D01024",
    "LT": "NSE_EQ|INE018A01030",
    "AXISBANK": "NSE_EQ|INE238A01034",
    "SBIN": "NSE_EQ|INE062A01020",
    "INFY": "NSE_EQ|INE009A01021",
    "KOTAKBANK": "NSE_EQ|INE237A01036",
}


def resolve_symbol_keys() -> dict[str, str]:
    """Resolve high-weight stock symbols to exact NSE_EQ keys from the master."""
    by_sym = (instrument_master.symbol_to_instrument_key(INSTRUMENTS_FILE)
              if INSTRUMENTS_FILE.exists() else FALLBACK_STOCK_KEYS)
    if not by_sym:
        by_sym = FALLBACK_STOCK_KEYS
    out = {sym: by_sym[sym] for sym in HIGH_WEIGHT_SYMBOLS if sym in by_sym}
    missing = [s for s in HIGH_WEIGHT_SYMBOLS if s not in out]
    if missing:
        logger.warning("no NSE_EQ instrument key in master for: %s", ",".join(missing))
    return out


STOCK_KEYS = resolve_symbol_keys()
SYMBOL_TO_KEY = {**INDEX_KEYS, **STOCK_KEYS}

# STANDARD excluded after geometry proofing (31 Dec India book: n=20, WR 20%,
# PF 0.62; 10-month NQ 1h n=97, PF 0.59). Keep APEX/EDGE/PLATINUM/GOLD only.
QUALIFYING_GRADES = ("APEX", "EDGE", "PLATINUM", "GOLD")
# 11-symbol geometry audit (31 Dec 2026, 13:00-14:00 IST): STANDARD/WEAK noise
# clustered at 1.2-2.0xATR while every genuine PLATINUM/GOLD had >=1.0xATR depth.
MIN_DEPTH_ATR = 1.0
TF = "1m"
OHLCV = ("open", "high", "low", "close", "volume")
FEED_LABEL = "upstox WS ltpc (~151ms)"
REST_LABEL = "REST poll (~30 s mean lag)"

MAX_FRAME_BARS = 120          # ~2h of completed 1m bars; keeps per-tick detection ~15 ms
QUEUE_MAXSIZE = 512
HEARTBEAT_SEC = 10.0
REST_POLL_SEC = 60.0
EXCHANGE_TICK_SKEW_SEC = 2.0  # small exchange/local-clock skew; never a session-date allowance
CHAIN_QUOTE_TTL_SEC = 60.0
CHAIN_DAILY_TTL_SEC = 300.0
NECK_TOL_PCT = 0.0005
NECK_TOL_ATR = 0.1
# Causal pre-formation watch parameters (bars <= decision bar only; compact geometry)
PRE_LOOKBACK_BARS = 20
PRE_SIM_TOL = 0.18          # |B1 - B2| <= 0.18 * depth
PRE_DEPTH_ATR = 0.8         # depth >= 0.8 * ATR(14)
PRE_APPROACH_ATR = 1.0      # LTP within 1.0 * ATR of neckline, not crossed
PRE_FLIP_BUFFER_ATR = 0.15  # real breach beyond this ATR fraction before opposite-kind PRE
PRE_COOLDOWN_SEC = 900.0    # one PRE watch per symbol per 15 min
POST_SIGNAL_PRE_QUIET_SEC = 180.0  # brief quiet after a real signal; new formations can still PRE


@dataclass(frozen=True)
class ActiveStructure:
    """Last confirmed W/M structure seeded from causal completed bars."""

    symbol: str
    kind: str
    grade: str
    t_breakout: str
    neckline: float
    base: float
    depth: float
    atr: float


@dataclass(frozen=True)
class PreFormation:
    """Causal pre-formation double bottom (W) / double top (M) watch."""

    kind: str
    b1_idx: int
    ip_idx: int
    b2_idx: int
    l_idx: int    # prior trend extreme (high for W, low for M) before B1
    b1_ts: pd.Timestamp
    b1: float
    p: float      # neckline
    b2: float
    l: float      # value of that prior extreme; must be beyond P
    depth: float
    atr: float
    ltp: float


def _shape_from_rec(
    frame: pd.DataFrame, rec: Any, decision_idx: int, r_y: float,
) -> dict[str, Any]:
    """Exact canonical W/M geometry for the chart polyline (same source as alert).

    PRE uses ``shape_override`` from ``PreFormation``; confirmed/forming alerts
    must equally pin P to ``rec.neckline`` so the caption NECKLINE and drawn
    polyline never disagree.
    """
    up = str(rec.kind).upper() == "W"
    i1, i2, ip = int(rec.i1), int(rec.i2), int(rec.ip)
    outer_col = "low" if up else "high"
    prior_col = "high" if up else "low"
    b1_y = float(frame[outer_col].iloc[i1])
    b2_y = float(frame[outer_col].iloc[i2])
    p_y = float(rec.neckline)
    tol = NECK_TOL_ATR * (_last_atr(frame) or 0.0)
    # L must be an IMMEDIATE reversal extreme: <=6 real minutes before B1 and
    # leg <=2x the W/M depth, at/beyond P within 0.1 ATR. Otherwise omit L
    # rather than drawing a far-away diagonal trend line.
    near_tol = max(tol, 0.3 * max(float(rec.depth), 1e-9))
    l_idx, l_y = i1, b1_y
    for k in range(i1 - 1, max(-1, i1 - 7), -1):
        if (frame.index[i1] - frame.index[k]).total_seconds() > 360:
            break
        v = float(frame[prior_col].iloc[k])
        beyond = (v >= p_y - near_tol) if up else (v <= p_y + near_tol)
        short_leg = abs(v - b1_y) <= 2.0 * max(float(rec.depth), 1e-9)
        if beyond and short_leg:
            l_idx, l_y = k, v
            break
    return {
        "l": l_idx, "b1": i1, "p": ip, "b2": i2, "r": int(decision_idx),
        "l_y": l_y, "b1_y": b1_y, "p_y": p_y, "b2_y": b2_y, "r_y": float(r_y),
        "depth": float(rec.depth),
        "sim_pct": abs(b1_y - b2_y) / max(float(rec.depth), 1e-9),
        "span_bars": i2 - i1,
    }


def _ist_human(ts: Any) -> str:
    """Human-readable IST timestamp with explicit zone, second precision."""
    t = pd.Timestamp(ts)
    if t.tz is None:
        t = t.tz_localize("UTC")
    ist = t.tz_convert(IST)
    hour = ist.strftime("%I").lstrip("0") or "12"
    return f"{ist.strftime('%d %b %Y')}, {hour}:{ist.strftime('%M:%S %p')} IST"


def _ist_log_time(sec: float):
    """Struct-time in IST for ``logging.Formatter.converter`` (fixed +05:30)."""
    return datetime.fromtimestamp(sec, IST).timetuple()


def configure_ist_logging() -> None:
    """Make stdlib log asctime human-readable IST, matching user-facing timestamps."""
    logging.Formatter.converter = staticmethod(_ist_log_time)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s IST %(levelname)s %(name)s: %(message)s",
        datefmt="%d %b %Y, %I:%M:%S %p",
    )


def _safe_err(exc: BaseException) -> str:
    """Log exception types only: SDK/requests strings can embed bearer tokens."""
    return type(exc).__name__


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _sig_key(symbol: str, tf: str, kind: str, t_breakout: str) -> str:
    ts = pd.Timestamp(t_breakout)
    if ts.tz is None:
        ts = ts.tz_localize(IST)
    return f"{symbol}|{tf}|{kind}|{ts.tz_convert(IST).isoformat()}"


def _last_atr(frame: pd.DataFrame) -> float | None:
    if frame is None or len(frame) < 15:
        return None
    try:
        value = float(F.atr(frame, 14).iloc[-1])
    except Exception:
        return None
    return value if math.isfinite(value) and value > 0 else None


def qualifies_structure(rec: Any) -> bool:
    """Causal FORMING/CONFIRMED qualification: grade + >=1.0xATR(14) depth."""
    depth_atr = _num(getattr(rec, "depth_atr", None))
    return (
        tier(rec) in QUALIFYING_GRADES
        and depth_atr is not None
        and depth_atr >= MIN_DEPTH_ATR
    )


def neckline_tolerance(neck: float, atr: float | None) -> float:
    """Causal neckline cross tolerance: max(0.0005 * neck, 0.1 * ATR)."""
    base_tol = NECK_TOL_PCT * neck
    if atr is not None and math.isfinite(atr) and atr > 0:
        return max(base_tol, NECK_TOL_ATR * atr)
    return base_tol


def detect_pre_formation(
    frame: pd.DataFrame,
    ltp: float,
    *,
    lookback: int = PRE_LOOKBACK_BARS,
) -> PreFormation | None:
    """Causal two-leg W/M watch from completed bars <= decision bar.

    Genuine reversal from a prior trend extreme L (higher high for W, lower low
    for M) into B1, then two similar outer pivots B1/B2 with neckline pivot P
    strictly BETWEEN them (P lower than L for W / higher than L for M),
    ``|B1-B2| <= PRE_SIM_TOL * depth`` (``PRE_SIM_TOL = 0.18``),
    ``depth >= 0.8 * ATR(14)``, no causal close beyond P after max(B2, P), and
    LTP within ``PRE_APPROACH_ATR * ATR`` (``PRE_APPROACH_ATR = 1.0``) of P
    without crossing. No lookahead. A two-bar pullback inside an ongoing trend is not
    a W/M.
    """
    if frame is None or len(frame) < 15 or ltp <= 0:
        return None
    atr = _last_atr(frame)
    if atr is None or atr <= 0:
        return None
    window = frame.iloc[-lookback:]
    offset = len(frame) - len(window)
    # right=0 keeps the decision bar eligible as B2 without reading future bars.
    lows, highs = _swing_pivots(window, left=2, right=0)
    best: PreFormation | None = None
    for kind in ("W", "M"):
        outer = lows if kind == "W" else highs
        middle = highs if kind == "W" else lows
        prior = highs if kind == "W" else lows
        for ai, (i1, v1) in enumerate(outer):
            near_prior = sorted(
                [(i, v) for i, v in prior
                 if i < i1
                 and (window.index[i1] - window.index[i]).total_seconds() <= 900],
                key=lambda x: -x[0],
            )
            tf_mins = int(round((window.index[1] - window.index[0]).total_seconds() / 60)) if len(window) > 1 else 1
            b2_cap = max(600.0, 2 * tf_mins * 60.0)
            b1_cap = max(1800.0, 6 * tf_mins * 60.0)
            for i2, v2 in outer[ai + 1:]:
                if i2 - i1 < 3 or i2 > len(window) - 2:
                    continue
                if ((window.index[-1] - window.index[i2]).total_seconds() > b2_cap
                        or (window.index[-1] - window.index[i1]).total_seconds() > b1_cap):
                    continue
                # Compact W/M: B1..B2 within 15 real minutes; otherwise the
                # P->B2 leg stretches across a trend, not a forming double bottom.
                if (window.index[i2] - window.index[i1]).total_seconds() > 900:
                    continue
                base = min(v1, v2) if kind == "W" else max(v1, v2)
                for ip, p in middle:
                    # P must sit strictly BETWEEN B1 and B2, and B2 must be
                    # close to P (<=6 bars), not a far-later reversal low.
                    if not (i1 < ip < i2) or i2 - ip > 6:
                        continue
                    depth = (p - base) if kind == "W" else (base - p)
                    if depth < PRE_DEPTH_ATR * atr or depth <= 0:
                        continue
                    # Genuine reversal: prior high L > P (W) / prior low L < P
                    # (M), and the incoming leg into B1 is at least the W/M
                    # depth. Otherwise P is a new trend extreme, not a neckline.
                    neck_tol = NECK_TOL_ATR * atr
                    li, l0 = None, None
                    for i, v in near_prior:
                        beyond = (v > p + neck_tol) if kind == "W" else (v < p - neck_tol)
                        leg = (v - v1) if kind == "W" else (v1 - v)
                        if beyond and leg >= depth and leg <= 3.0 * depth:
                            li, l0 = i, v
                            break
                    if li is None:
                        continue
                    if abs(v1 - v2) > PRE_SIM_TOL * depth:
                        continue
                    # Any close through P after the neckline pivot invalidates
                    # the watch, including a break between P and B2.
                    tol = max(0.0005 * p, NECK_TOL_ATR * atr)
                    after_start = ip + 1
                    closed_after = window["close"].iloc[after_start:] if after_start < len(window) else None
                    if closed_after is not None and (
                        (closed_after > p + tol).any() if kind == "W" else (closed_after < p - tol).any()
                    ):
                        continue
                    gap = (p - ltp) if kind == "W" else (ltp - p)
                    if gap < PRE_FLIP_BUFFER_ATR * atr or gap > PRE_APPROACH_ATR * atr:
                        continue
                    cand = PreFormation(
                        kind=kind, b1_idx=offset + i1, ip_idx=offset + ip,
                        b2_idx=offset + i2, l_idx=offset + li,
                        b1_ts=frame.index[offset + i1],
                        b1=v1, p=p, b2=v2, l=l0,
                        depth=depth, atr=atr, ltp=ltp,
                    )
                    score = (-abs(gap) / atr, cand.b2_idx, -abs(v1 - v2) / depth)
                    best_score = (
                        (-abs(best.ltp - best.p) / best.atr, best.b2_idx,
                         -abs(best.b1 - best.b2) / best.depth) if best else None
                    )
                    if best_score is None or score > best_score:
                        best = cand
    return best


def format_pre_alert(pre: PreFormation, sym: str, *, tf: str = TF) -> str:
    """v3-styled Markdown-safe PRE-FORMING watch caption (no entry/stop/target)."""
    import re

    def md(value) -> str:
        return re.sub(r"([_*\[\]`])", r"\\\1", str(value))

    head = f"PRE-FORMING · WATCH (not confirmed) · {md(sym)} {tf} · {pre.kind}"
    dt = md(_ist_human(datetime.now(IST)))
    levels = (f"NECKLINE *{pre.p:.2f}*   B1 {pre.b1:.2f} · B2 {pre.b2:.2f}   "
              f"DEPTH {pre.depth:.2f}")
    lines = [f"*{head}*", dt, "", levels,
             "────────────────────", "_Advisory · watch only, no orders_"]
    text = "\n".join(lines)
    return text if len(text) <= 400 else text[:400].rstrip("\\")


def _make_streamer(
    token: str,
    keys: list[str],
    *,
    on_frame: Callable[[Any], None] | None = None,
    on_open: Callable[[], None] | None = None,
    on_error: Callable[[BaseException], None] | None = None,
    on_close: Callable[[], None] | None = None,
):
    """Construct the Upstox V3 ltpc streamer (live_stream.py pattern).

    The SDK is imported lazily so importing this module (and unit tests) never
    touches ``upstox_client``. ``on_open`` subscribes the exact key set, as in
    ``api/paper/live_stream.py``.
    """
    import upstox_client
    from upstox_client import MarketDataStreamerV3

    cfg = upstox_client.Configuration()
    cfg.access_token = str(token)
    client = upstox_client.ApiClient(cfg)
    streamer = MarketDataStreamerV3(client, [], mode="ltpc")
    # Must precede handler registration: auto_reconnect(False) emits
    # AUTO_RECONNECT_STOPPED synchronously, which would look like a disconnect.
    try:
        streamer.auto_reconnect(False)
    except Exception:
        pass

    def _report_callback_error(exc: BaseException) -> None:
        if on_error is not None:
            try:
                on_error(exc)
            except Exception as callback_exc:
                logger.warning("upstox WS error callback failed (%s)", _safe_err(callback_exc))
        else:
            logger.warning("upstox WS callback failed (%s)", _safe_err(exc))

    def _mark_close() -> None:
        if on_close is not None:
            try:
                on_close()
            except Exception as exc:
                logger.warning("upstox WS close callback failed (%s)", _safe_err(exc))

    def _on_message(data):
        if on_frame is not None:
            try:
                on_frame(data)
            except Exception as exc:
                _report_callback_error(exc)

    def _on_open():
        try:
            streamer.subscribe(list(keys), "ltpc")
        except Exception as exc:
            _report_callback_error(exc)
            _mark_close()
            return
        logger.info("subscribed %d instrument keys · feed=%s", len(keys), FEED_LABEL)
        if on_open is not None:
            try:
                on_open()
            except Exception as exc:
                _report_callback_error(exc)
                _mark_close()

    def _on_error(err):
        _report_callback_error(err)

    def _on_close(*_a, **_k):
        _mark_close()

    streamer.on("message", _on_message)
    streamer.on("open", _on_open)
    streamer.on("error", _on_error)
    for event in ("close", "autoReconnectStopped"):
        streamer.on(event, _on_close)
    return streamer


class WsSupervisor:
    """Owns one ltpc socket with tick heartbeat and exponential reconnect."""

    def __init__(
        self,
        keys: list[str],
        key_to_sym: dict[str, str],
        token_provider: Callable[[], str],
        on_frame: Callable[[Any], None],
    ) -> None:
        self.keys = list(keys)
        self.key_to_sym = dict(key_to_sym)
        self._token_provider = token_provider
        self._on_frame = on_frame
        self._closed = threading.Event()
        self._disconnected = threading.Event()
        self._connected = threading.Event()
        self._streamer: Any = None
        self._queue: queue.Queue = queue.Queue(maxsize=QUEUE_MAXSIZE)
        self._lock = threading.Lock()
        self._last_message_mono: float | None = None
        self.reconnect_attempts = 0
        self.thread = threading.Thread(target=self._run, name="wm-ws-supervisor", daemon=True)

    def start(self) -> None:
        if not self.thread.is_alive():
            self._closed.clear()
            self.thread.start()

    def stop(self) -> None:
        self._closed.set()
        self._disconnected.set()
        self._connected.clear()
        self._drop_streamer()
        if self.thread.is_alive() and self.thread is not threading.current_thread():
            self.thread.join(timeout=2)

    def _drop_streamer(self) -> None:
        with self._lock:
            streamer, self._streamer = self._streamer, None
        if streamer is not None:
            try:
                streamer.disconnect()
            except Exception as exc:
                logger.debug("ws disconnect failed (%s)", _safe_err(exc))

    @property
    def connected(self) -> bool:
        return self._connected.is_set()

    @property
    def last_message_mono(self) -> float | None:
        with self._lock:
            return self._last_message_mono

    def set_keys(self, keys: list[str], key_to_sym: dict[str, str]) -> None:
        """Apply refreshed daily chain keys on the next reconnect."""
        with self._lock:
            changed = list(keys) != self.keys
            self.keys = list(keys)
            self.key_to_sym = dict(key_to_sym)
        if changed:
            self._disconnected.set()
            self._drop_streamer()

    def force_reconnect(self) -> None:
        self._connected.clear()
        self._disconnected.set()
        self._drop_streamer()

    def _run(self) -> None:
        while not self._closed.is_set():
            self._disconnected.clear()
            self._connected.clear()
            try:
                token = self._token_provider()
                if not token or not str(token).strip():
                    logger.warning("Upstox credentials empty; WS no-op")
                    self._disconnected.set()
                    if self._closed.wait(timeout=REST_POLL_SEC):
                        break
                    continue
                with self._lock:
                    keys = list(self.keys)
                streamer = _make_streamer(
                    token,
                    keys,
                    on_frame=self._on_message,
                    on_error=lambda err: logger.warning("upstox WS error (%s)", _safe_err(err)),
                    on_close=self._mark_disconnected,
                )
                with self._lock:
                    self._streamer = streamer
                streamer.on("open", self._mark_connected)
                streamer.connect()
            except Exception as exc:
                logger.warning("upstox WS connect failed (%s)", _safe_err(exc))
                self._mark_disconnected()
            # Wait for disconnect / close; heartbeat staleness is enforced by the
            # loop owner, which calls force_reconnect().
            while not self._closed.is_set() and not self._disconnected.wait(timeout=0.5):
                pass
            if self._closed.is_set():
                break
            self._drop_streamer()
            self.reconnect_attempts += 1
            delay = _reconnect_delay(self.reconnect_attempts)
            logger.warning(
                "WS disconnected -> REST fallback; reconnecting in %.1fs (attempt %d)",
                delay,
                self.reconnect_attempts,
            )
            if self._closed.wait(timeout=delay):
                break

    def _mark_connected(self) -> None:
        if self._closed.is_set() or self._disconnected.is_set():
            return
        self.reconnect_attempts = 0
        with self._lock:
            self._last_message_mono = None
        self._connected.set()

    def _mark_disconnected(self, *_a, **_k) -> None:
        self._connected.clear()
        self._disconnected.set()

    def _on_message(self, data: Any) -> None:
        if self._closed.is_set():
            return
        try:
            with self._lock:
                key_to_sym = dict(self.key_to_sym)
                tick_queue = self._queue
            recognized = _is_recognized_feed(data)
            ticks = normalize_ticks(data, key_to_sym)
            if not (recognized or ticks):
                return
            with self._lock:
                self._last_message_mono = time.monotonic()
            for tick in ticks:
                try:
                    if tick_queue.full():
                        tick_queue.get_nowait()  # drop-oldest, never block WS thread
                    tick_queue.put_nowait(tick)
                except queue.Empty:
                    pass
                except queue.Full:
                    pass
        except Exception as exc:
            logger.warning("upstox WS message failed (%s)", _safe_err(exc))

    def bind_queue(self, tick_queue: queue.Queue) -> None:
        with self._lock:
            self._queue = tick_queue


def _one_row_frame(ts: pd.Timestamp, bar: dict[str, Any]) -> pd.DataFrame:
    return pd.DataFrame(
        [{col: float(bar[col]) for col in OHLCV}], index=pd.DatetimeIndex([ts])
    )[list(OHLCV)]


def _ist_minute(ts: Any) -> pd.Timestamp:
    return pd.Timestamp(ts).tz_convert(IST).replace(second=0, microsecond=0)


def _tf_minutes(tf: str) -> int:
    m = re.fullmatch(r"(\d+)m", str(tf))
    if not m:
        raise ValueError(f"unsupported timeframe: {tf}")
    return int(m.group(1))


def _completed_bar_time_ok(ts: Any, tf: str) -> bool:
    start = pd.Timestamp(ts)
    start = start.tz_localize(IST) if start.tz is None else start.tz_convert(IST)
    close = start + pd.Timedelta(minutes=_tf_minutes(tf))
    return vg_time_ok(start) and vg_time_ok(close)


def _bar_close_causal(ts: Any, tick_dt: Any, tf: str) -> bool:
    if tick_dt is None:
        return True
    start = pd.Timestamp(ts)
    tick = pd.Timestamp(tick_dt)
    if pd.isna(start) or pd.isna(tick):
        return False
    start = start.tz_localize(IST) if start.tz is None else start.tz_convert(IST)
    tick = tick.tz_localize(IST) if tick.tz is None else tick.tz_convert(IST)
    close = start + pd.Timedelta(minutes=_tf_minutes(tf))
    return start.date() == tick.date() and close <= tick


def _resample_1m(frame: pd.DataFrame, tf: str) -> pd.DataFrame:
    """Causal IST-aligned higher-timeframe bars from completed 1m bars only."""
    if tf == "1m":
        return frame.copy()
    mins = _tf_minutes(tf)
    agg = {"open": "first", "high": "max", "low": "min",
           "close": "last", "volume": "sum"}
    out = frame.resample(f"{mins}min", label="left", closed="left",
                         origin="start_day").agg(agg).dropna(subset=OHLCV)
    return out[list(OHLCV)]


def _completed_htf(frame1: pd.DataFrame, tf: str) -> pd.DataFrame:
    """Only fully completed higher-TF buckets (never a 1m stub of an open bucket)."""
    htf = _resample_1m(frame1, tf)
    if htf.empty or frame1.empty:
        return htf
    last_end = frame1.index[-1] + pd.Timedelta(minutes=1)
    return htf[htf.index + pd.Timedelta(minutes=_tf_minutes(tf)) <= last_end]


def _bucket_start(ts: Any, tf: str) -> pd.Timestamp:
    t = _ist_minute(ts)
    if tf == "1m":
        return t
    mins = _tf_minutes(tf)
    return t - pd.Timedelta(minutes=t.minute % mins)


class WmWsEngine:
    """Tick-driven forming + completed W/M alert engine (in-memory bars only)."""

    def __init__(
        self,
        *,
        token_provider: Callable[[], str] | None = None,
        fetch_bars: Callable[[str], tuple[pd.DataFrame, str]] | None = None,
        fetch_quotes: Callable[[str], dict] | None = None,
        detect: Callable[..., list] | None = None,
        seen_path: Path | None = None,
        ledger_path: Path | None = None,
        chart_out_dir: Path | None = None,
        supervisor_factory: Callable[..., WsSupervisor] | None = None,
        tfs: tuple[str, ...] | list[str] = ("1m",),
        exchange_clock: Any = None,
    ) -> None:
        self._tfs = tuple(dict.fromkeys(str(t) for t in tfs)) or ("1m",)
        # Fixed IST timestamp or callable returning one; naive values are IST.
        self.exchange_clock = exchange_clock
        # Resolve module globals at call time so tests can patch the canonical helpers.
        self._token_provider = token_provider or get_upstox_token
        self._fetch_bars = fetch_bars or fetch_1m
        self._fetch_quotes = fetch_quotes or fetch_chain_quotes
        self._detect = detect or enumerate_structural_patterns
        seen_path = SEEN_PATH if seen_path is None else seen_path
        chart_out_dir = CHART_OUT_DIR if chart_out_dir is None else chart_out_dir
        supervisor_factory = supervisor_factory or WsSupervisor
        self._seen_path = Path(seen_path)
        self._ledger_path = Path(ALERT_LEDGER_PATH if ledger_path is None else ledger_path)
        self._chart_out_dir = Path(chart_out_dir)
        self._supervisor_factory = supervisor_factory
        self._aggregator = ProvisionalAggregator()
        self._queue: queue.Queue = queue.Queue(maxsize=QUEUE_MAXSIZE)
        self._frames_by_tf: dict[str, dict[str, pd.DataFrame]] = {
            tf: {} for tf in self._tfs
        }
        self._frames: dict[str, pd.DataFrame] = self._frames_by_tf["1m"]
        self._active: dict[str, ActiveStructure] = {}
        self._chain: dict[str, dict[tuple[str, float], dict]] = {}
        self._chain_at: dict[str, float] = {}
        self._chain_lot: dict[str, float] = {}
        self._chain_date: datetime | None = None
        self._keys: list[str] = []
        self._key_to_sym: dict[str, str] = {}
        self._alert_lock = threading.RLock()
        self._ledger_lock = threading.Lock()
        self._inflight: set[str] = set()
        self._seen: set[str] = set()
        self._pre_msgs: dict[str, dict] = {}
        try:
            if PRE_MSG_PATH.is_file():
                self._pre_msgs = json.loads(PRE_MSG_PATH.read_text()) or {}
        except Exception:
            self._pre_msgs = {}
        self._last_pre_ts: dict[str, datetime] = {}
        self._last_signal_ts: dict[str, datetime] = {}
        self._pre_suppressed_logged: set[str] = set()
        self._supervisor: WsSupervisor | None = None
        self._last_rest_poll = 0.0
        self._last_ltp: dict[str, float] = {}
        self.poll_interval = 0.05
        self.alerts = 0
        self.ticks = 0

    def _exchange_now(self) -> pd.Timestamp:
        value = self.exchange_clock() if callable(self.exchange_clock) else self.exchange_clock
        if value is None:
            value = datetime.now(IST)
        stamp = pd.Timestamp(value)
        if pd.isna(stamp):
            raise ValueError("invalid exchange clock")
        return stamp.tz_localize(IST) if stamp.tz is None else stamp.tz_convert(IST)

    def _tick_admissible(self, tick_dt: Any) -> bool:
        tick = pd.Timestamp(tick_dt)
        tick = tick.tz_localize(IST) if tick.tz is None else tick.tz_convert(IST)
        now = self._exchange_now()
        if tick.date() != now.date() or not vg_time_ok(tick):
            return False
        return bool(tick <= now + pd.Timedelta(seconds=EXCHANGE_TICK_SKEW_SEC))

    # -- startup / chain keys ------------------------------------------------

    def _token(self) -> str:
        try:
            token = self._token_provider()
        except Exception as exc:
            logger.warning("Upstox credentials unavailable (%s); safe no-op", _safe_err(exc))
            return ""
        if not token or not str(token).strip():
            logger.warning("Upstox credentials empty; safe no-op")
            return ""
        return str(token).strip()

    def seed_rest(self, sym: str) -> float | None:
        """Seed completed 1m bars and active W/M structure from REST history."""
        try:
            d, src = self._fetch_bars(sym)
        except Exception as exc:
            logger.warning("REST seed failed for %s (%s)", sym, _safe_err(exc))
            return None
        if d is None or d.empty:
            return None
        frame = d.copy()
        if frame.index.tz is None:
            frame.index = frame.index.tz_localize(IST)
        else:
            frame.index = frame.index.tz_convert(IST)
        now_min = _ist_minute(self._exchange_now())
        frame = frame[frame.index < now_min].tail(MAX_FRAME_BARS)
        if frame.empty:
            return None
        frame = frame[~frame.index.duplicated(keep="last")].sort_index()
        self._frames[sym] = frame
        self._seed_active(sym, frame, tf="1m")
        for tf in self._tfs:
            if tf == "1m":
                continue
            htf = _completed_htf(frame, tf)
            self._frames_by_tf[tf][sym] = htf
            self._seed_active(sym, htf, tf=tf)
        logger.info("seeded %s: %d completed 1m bars · tfs=%s · source=%s",
                    sym, len(frame), ",".join(self._tfs), src)
        return float(frame["close"].iloc[-1])

    def _seed_active(self, sym: str, frame: pd.DataFrame, *, tf: str = TF) -> None:
        try:
            recs = self._detect(frame, timeframe=tf)
        except Exception as exc:
            logger.warning("seed detection failed for %s (%s)", sym, _safe_err(exc))
            return
        atr = _last_atr(frame) or 0.0
        good = [
            r for r in recs
            if qualifies_structure(r) and _completed_bar_time_ok(r.t_breakout, tf)
        ]
        if not good:
            return
        r = good[-1]
        if tf == "1m":
            self._active[sym] = ActiveStructure(
                symbol=sym, kind=r.kind, grade=tier(r),
                t_breakout=pd.Timestamp(r.t_breakout).tz_convert(IST).isoformat(),
                neckline=float(r.neckline), base=float(r.base), depth=float(r.depth), atr=atr,
            )

    def active_structure(self, sym: str) -> ActiveStructure | None:
        return self._active.get(sym)

    def _stock_chain(self, sym: str, *, force: bool = False) -> dict[tuple[str, float], dict]:
        """GET-only /option/contract + /option/chain for a high-weight NSE_EQ stock."""
        now = time.monotonic()
        cached = self._chain.get(sym)
        ttl = CHAIN_QUOTE_TTL_SEC if force else CHAIN_DAILY_TTL_SEC
        if cached and now - self._chain_at.get(sym, 0.0) < ttl:
            return cached
        key = STOCK_KEYS.get(sym)
        if not key:
            return cached or {}
        try:
            contracts_payload = base._upstox_get("/option/contract", {"instrument_key": key})
            contracts = [c for c in (contracts_payload.get("data") or [])
                         if isinstance(c, dict) and c.get("expiry")]
            today = datetime.now(IST).date().isoformat()
            dates = sorted({c["expiry"] for c in contracts if c["expiry"] >= today})
            if not dates:
                return cached or {}
            expiry = dates[0]
            lots = [_num(c.get("lot_size")) for c in contracts
                    if c.get("expiry") == expiry and _num(c.get("lot_size"))]
            if lots:
                self._chain_lot[sym] = float(sorted(lots)[len(lots) // 2])
            chain_payload = base._upstox_get(
                "/option/chain", {"instrument_key": key, "expiry_date": expiry}
            )
        except Exception as exc:
            logger.warning("option chain GET failed for %s (%s)", sym, _safe_err(exc))
            return cached or {}
        out: dict[tuple[str, float], dict] = {}
        ts_ist = base.hdt(datetime.now(IST))
        for row in (chain_payload.get("data") or []):
            strike = _num(row.get("strike_price"))
            if strike is None:
                continue
            for typ, field in (("CE", "call_options"), ("PE", "put_options")):
                leg = row.get(field) or {}
                if not leg:
                    continue
                md = leg.get("market_data") or {}
                gk = leg.get("option_greeks") or {}
                out[(typ, strike)] = {
                    "ltp": _num(md.get("ltp")), "bid": _num(md.get("bid_price")),
                    "ask": _num(md.get("ask_price")), "delta": _num(gk.get("delta")),
                    "iv": _num(gk.get("iv")), "oi": _num(md.get("oi")),
                    "volume": _num(md.get("volume")), "expiry": expiry,
                    "instrument_key": leg.get("instrument_key"),
                    "trading_symbol": leg.get("trading_symbol"),
                    "ts_ist": ts_ist, "source": "upstox /v2/option/chain",
                }
        if out:
            self._chain[sym] = out
            self._chain_at[sym] = now
            self._chain_date = datetime.now(IST).date()
        return self._chain.get(sym, {})

    def _quotes_for(self, sym: str, *, force: bool = False) -> dict[tuple[str, float], dict]:
        if sym in INDEX_SYMBOLS:
            now = time.monotonic()
            cached = self._chain.get(sym)
            ttl = CHAIN_QUOTE_TTL_SEC if force else CHAIN_DAILY_TTL_SEC
            if cached and now - self._chain_at.get(sym, 0.0) < ttl:
                return cached
            try:
                quotes = self._fetch_quotes(sym)
            except Exception as exc:
                logger.warning("option chain GET failed for %s (%s)", sym, _safe_err(exc))
                return cached or {}
            if isinstance(quotes, dict) and quotes:
                self._chain[sym] = quotes
                self._chain_at[sym] = now
                self._chain_date = datetime.now(IST).date()
            return self._chain.get(sym, {})
        return self._stock_chain(sym, force=force)

    def _option_for(
        self, sym: str, spot: float, kind: str, quotes: dict[tuple[str, float], dict]
    ) -> dict[str, Any] | None:
        """Real 1-step ITM CE/PE: step grid for indices, listed strike for stocks."""
        if sym in INDEX_SYMBOLS:
            return itm_option(sym, spot, kind)
        opt_type = "CE" if kind == "W" else "PE"
        strikes = sorted({s for (t, s) in quotes if t == opt_type})
        if not strikes:
            return None
        candidates = [s for s in strikes if s < spot] if opt_type == "CE" else [s for s in strikes if s > spot]
        if not candidates:
            return None
        strike = max(candidates) if opt_type == "CE" else min(candidates)
        step = min((b - a for a, b in zip(strikes, strikes[1:]) if b > a), default=0.0)
        return {
            "type": opt_type, "strike": strike, "lot": self._chain_lot.get(sym, 0),
            "step": step, "moneyness": "ITM (1 step, listed strike)",
            "note": "Nearest real listed strike ITM; confirm live premium/expiry >=7 DTE before any trade.",
        }

    def resolve_keys(self, spot_by_sym: dict[str, float | None], *, force: bool = False) -> tuple[list[str], dict[str, str]]:
        """All W/M symbols + real 1-step ITM CE/PE index option keys in one socket."""
        today = datetime.now(IST).date()
        if not force and self._keys and self._chain_date == today:
            return self._keys, self._key_to_sym
        keys = [SYMBOL_TO_KEY[s] for s in SYMBOLS if s in SYMBOL_TO_KEY]
        key_to_sym = {SYMBOL_TO_KEY[s]: s for s in SYMBOLS if s in SYMBOL_TO_KEY}
        option_keys = 0
        for sym in INDEX_SYMBOLS:
            spot = spot_by_sym.get(sym) or (
                float(self._frames[sym]["close"].iloc[-1]) if sym in self._frames and not self._frames[sym].empty else None
            )
            if spot is None:
                continue
            quotes = self._quotes_for(sym, force=force)
            for kind in ("W", "M"):
                opt = self._option_for(sym, spot, kind, quotes)
                if opt is None:
                    continue
                quote = quotes.get((opt["type"], opt["strike"])) or {}
                opt_key = quote.get("instrument_key")
                if opt_key:
                    keys.append(str(opt_key))
                    key_to_sym[str(opt_key)] = f"{sym}_{opt['type']}_{opt['strike']:.0f}"
                    option_keys += 1
        self._keys = list(dict.fromkeys(keys))
        self._key_to_sym = key_to_sym
        self._chain_date = today
        logger.info("resolved %d instrument keys (%d W/M symbols + %d ITM index options)",
                    len(self._keys), len(keys) - option_keys, option_keys)
        return self._keys, self._key_to_sym

    # -- detection / alert paths ---------------------------------------------

    def _candidate(
        self,
        sym: str,
        rec: Any,
        frame: pd.DataFrame,
        ltp: float,
        badge: str,
        decision_idx: int,
        conf_close: float,
        *,
        force_chain: bool = False,
        tick_dt: datetime | None = None,
        feed: str = FEED_LABEL,
        tf: str = TF,
    ) -> bool:
        t_breakout = pd.Timestamp(rec.t_breakout).tz_convert(IST).isoformat()
        key = _sig_key(sym, tf, rec.kind, t_breakout)
        with self._alert_lock:
            if key in self._seen or key in self._inflight:
                return False
        # Geometry gate: every live W/M alert must show a simple compact W/M
        # polyline (no "SWING STRUCTURE (non-compact)" fallback on a trend).
        shape_override = _shape_from_rec(frame, rec, decision_idx, conf_close)
        # End-to-end compactness: the breakout must follow the second outer
        # pivot promptly, otherwise B2->R stretches into a long diagonal trend
        # line rather than a simple W/M formation. Scaled by timeframe.
        tf_mins = _tf_minutes(tf)
        b2_cap = max(600.0, 2 * tf_mins * 60.0)
        b1_cap = max(1800.0, 6 * tf_mins * 60.0)
        t_dec = frame.index[decision_idx]
        b2_age = (t_dec - frame.index[shape_override["b2"]]).total_seconds()
        b1_age = (t_dec - frame.index[shape_override["b1"]]).total_seconds()
        if (b2_age > b2_cap or b1_age > b1_cap
                or telegram_chart._compact_shape(
                    {}, frame, decision_idx, rec.kind, float(rec.neckline)
                ) is None):
            logger.info("suppressed non-compact %s %s %s %s (b2_age=%.0fs b1_age=%.0fs)",
                        badge, sym, tf, rec.kind, b2_age, b1_age)
            return False
        quote_map = self._quotes_for(sym, force=force_chain)
        opt = self._option_for(sym, ltp, rec.kind, quote_map)
        if opt is None:
            logger.warning("no real 1-step ITM option for %s; skipping alert", sym)
            return False
        with self._alert_lock:
            if key in self._seen or key in self._inflight:
                return False
            self._inflight.add(key)
        try:
            return self._candidate_reserved(
                sym, rec, frame, ltp, badge, decision_idx, conf_close,
                tick_dt=tick_dt, feed=feed, tf=tf, key=key, t_breakout=t_breakout,
                shape_override=shape_override, quote_map=quote_map, opt=opt,
            )
        finally:
            with self._alert_lock:
                self._inflight.discard(key)

    def _candidate_reserved(
        self,
        sym: str,
        rec: Any,
        frame: pd.DataFrame,
        ltp: float,
        badge: str,
        decision_idx: int,
        conf_close: float,
        *,
        tick_dt: datetime | None,
        feed: str,
        tf: str,
        key: str,
        t_breakout: str,
        shape_override: dict[str, Any],
        quote_map: dict[tuple[str, float], dict],
        opt: dict[str, Any],
    ) -> bool:
        sig: dict[str, Any] = {
            "symbol": sym, "tf": tf, "kind": rec.kind, "grade": tier(rec),
            "t_breakout": t_breakout, "source": feed,
            "neckline": float(rec.neckline), "base": float(rec.base),
            "depth": float(rec.depth), "depth_atr": float(rec.depth_atr),
            "body_atr": float(getattr(rec, "breakout_body_atr", 0.0)),
            "margin_atr": float(getattr(rec, "breakout_margin_atr", 0.0)),
            "impulse": float(getattr(rec, "breakout_impulse_ratio", 0.0)),
            "range_atr": float(getattr(rec, "breakout_range_atr", 0.0)),
            "edge_confluence": bool(getattr(rec, "edge_confluence", False)),
            "apex_confluence": bool(getattr(rec, "apex_confluence", False)),
        }
        live_frame = frame.copy()
        last = len(live_frame) - 1
        live_frame.iloc[last, live_frame.columns.get_loc("open")] = ltp
        live_frame.iloc[last, live_frame.columns.get_loc("close")] = ltp
        live_frame.iloc[last, live_frame.columns.get_loc("high")] = max(
            float(live_frame["high"].iloc[last]), ltp
        )
        live_frame.iloc[last, live_frame.columns.get_loc("low")] = min(
            float(live_frame["low"].iloc[last]), ltp
        )
        sig_spot = float(live_frame["open"].iloc[last])
        depth = float(sig["depth"])
        dirn = 1 if sig["kind"] == "W" else -1
        r_unit = 0.5 * depth
        sig.update(
            spot=sig_spot, entry_idx=last, entry_t=live_frame.index[last].isoformat(),
            target=sig_spot + dirn * 2.0 * r_unit, stop=sig_spot - dirn * r_unit,
            option=opt,
        )
        q = quote_map.get((opt["type"], opt["strike"]))
        sig["premium"] = {"entry": _premium_leg(q, "ask"), "exit": None, "real_net_rs": None}

        row = {
            "symbol": sym, "tf": tf, "universe": "india", "kind": rec.kind,
            "decision_idx": decision_idx,
            "decision_ts": frame.index[decision_idx].isoformat(),
            "quality": {
                "neck": float(rec.neckline), "conf_close": float(conf_close),
                "tier": tier(rec), "grade": rec.grade, "score": None,
            },
            "structural": {
                "grade": rec.grade, "depth": float(rec.depth),
                "depth_atr": float(rec.depth_atr), "neckline": float(rec.neckline),
                "base": float(rec.base), "edge_confluence": sig["edge_confluence"],
                "reasons": list(getattr(rec, "reasons", ())),
            },
            "outcomes": {"100%@1.0R (1:2)": {
                "entry": sig["spot"], "stop": sig["stop"],
                "target": sig["target"],
            }},
            "rejection": None,
            "shape_override": {**shape_override,
                               "r_y": ltp if badge == "FORMING" else conf_close},
        }
        caption = format_signal_alert(sig)
        ref_id, ref_when = self._pre_ref_for(sym, tf, rec.kind, datetime.now(IST))
        if ref_id is not None and ref_when:
            parts = ref_when.split(", ")[-1].split()
            ref_short = f"{parts[0][:5]} {' '.join(parts[1:])}" if parts else ref_when
            lines = caption.split("\n")
            pos = next((i for i, ln in enumerate(lines) if ln.startswith("────")),
                       len(lines) - 1)
            lines.insert(pos, f"↳ Ref PRE {ref_short}")
            caption = "\n".join(lines)
        bt = pd.Timestamp(sig["t_breakout"]).strftime("%Y%m%d%H%M")
        cooldown_key = f"wm_ws_{badge.lower()}_{sym}_{tf}_{rec.kind}_{bt}"
        try:
            ok = telegram_chart.send_for_row(
                row, frame, caption, out_dir=self._chart_out_dir, wait=True,
                reply_to_message_id=ref_id,
            )
        except Exception as exc:
            logger.warning("chart send failed for %s %s (%s)", sym, badge, _safe_err(exc))
            ok = False
        accepted = bool(ok)
        if not ok:
            try:
                accepted = bool(send_alert(caption, cooldown_key=cooldown_key))
            except Exception as exc:
                logger.warning("alert send failed for %s %s (%s)", sym, badge, _safe_err(exc))
                accepted = False
        alert_dt = datetime.now(IST)
        ref_dt = tick_dt or alert_dt
        entry = sig["premium"]["entry"] if isinstance(sig["premium"], dict) else None
        self._append_ledger({
            "tick_ts_ist": _ist_human(ref_dt),
            "decision_ts_ist": _ist_human(frame.index[decision_idx]),
            "alert_ts_ist": _ist_human(alert_dt),
            "telegram_sent_ts_ist": _ist_human(datetime.now(IST)) if ok else None,
            "telegram_failed": not ok,
            "latency_ms": max(0.0, round((alert_dt - ref_dt).total_seconds() * 1000.0, 1)),
            "path": badge, "symbol": sym, "tf": tf, "kind": rec.kind,
            "grade": tier(rec),
            "quality": {
                "neck": float(rec.neckline), "conf_close": float(conf_close),
                "tier": tier(rec), "grade": rec.grade, "score": None,
            },
            "neckline": float(rec.neckline),
            "breakout_ts_ist": _ist_human(t_breakout),
            "feed": feed,
            "ask": entry.get("ask") if entry else None,
            "bid": entry.get("bid") if entry else None,
        })
        if accepted:
            with self._alert_lock:
                self._seen.add(key)
                self._last_signal_ts[sym] = alert_dt
                qc.save_seen(self._seen, self._seen_path)
                self.alerts += 1
            logger.info("W/M alert %s %s %s %s · %s · %s", badge, sym, tf, rec.kind,
                        tier(rec), t_breakout)
        return accepted

    def _store_pre_msg(self, key: str, message_id: int, neck: float) -> None:
        """Persist PRE Telegram message_id so later signals can reply to it."""
        self._pre_msgs[key] = {"message_id": int(message_id),
                               "ts_ist": _ist_human(datetime.now(IST)),
                               "neck": float(neck)}
        try:
            PRE_MSG_PATH.parent.mkdir(parents=True, exist_ok=True)
            PRE_MSG_PATH.write_text(json.dumps(self._pre_msgs, indent=2))
        except Exception as exc:
            logger.warning("PRE message-id store failed (%s)", _safe_err(exc))

    def _pre_ref_for(
        self, sym: str, tf: str, kind: str, ts_ist: datetime,
    ) -> tuple[int | None, str | None]:
        """Recent PRE watch for the same symbol/TF/kind (within 2 hours)."""
        prefix = f"PRE|{sym}|{tf}|{kind}|"
        cands = [(k, v) for k, v in self._pre_msgs.items()
                 if k.startswith(prefix) and isinstance(v, dict)
                 and isinstance(v.get("message_id"), int)]
        if not cands:
            return None, None
        newest = max(cands, key=lambda kv: str(kv[0]))
        when = str(newest[1].get("ts_ist") or "")
        if when:
            try:
                age = (ts_ist - pd.Timestamp(when.replace(" IST", ""), tz=IST)).total_seconds()
                if age < 0 or age > 7200:
                    return None, None
            except Exception:
                pass
        return int(newest[1]["message_id"]), when

    def _append_ledger(self, record: dict[str, Any]) -> None:
        """Append one durable JSON line per dispatched alert (never credentials)."""
        try:
            line = json.dumps(record, ensure_ascii=False) + "\n"
            with self._ledger_lock:
                self._ledger_path.parent.mkdir(parents=True, exist_ok=True)
                with self._ledger_path.open("a", encoding="utf-8") as fh:
                    fh.write(line)
        except Exception as exc:
            logger.warning("alert ledger append failed (%s)", _safe_err(exc))

    def _check_pre_formation(
        self, sym: str, ltp: float, tick_dt: datetime, *, tf: str = TF,
        frame: pd.DataFrame | None = None,
    ) -> int:
        """One PRE-FORMING watch per symbol per 15 min; 180s quiet after a real signal (``POST_SIGNAL_PRE_QUIET_SEC``)."""
        frame = frame if frame is not None else (
            self._frames_by_tf[tf].get(sym) if tf in self._frames_by_tf else None
        )
        if frame is None or len(frame) < 15 or not vg_time_ok(pd.Timestamp(tick_dt)):
            return 0
        try:
            pre = detect_pre_formation(frame, ltp)
        except Exception as exc:
            logger.warning("pre-formation detection failed for %s (%s)", sym, _safe_err(exc))
            return 0
        if pre is None:
            return 0
        b1_iso = pd.Timestamp(pre.b1_ts).tz_convert(IST).isoformat()
        # Kind-agnostic dedupe: one PRE watch per formation, never W->M flip on a neckline tick.
        key = f"PRE|{sym}|{tf}|{b1_iso}"
        active_key = f"PRE_ACTIVE|{sym}"
        if key in self._seen or key in self._inflight or active_key in self._inflight:
            return 0
        now = datetime.now(IST)
        with self._alert_lock:
            sig_stamp = self._last_signal_ts.get(sym)
            if sig_stamp is not None and (now - sig_stamp).total_seconds() < POST_SIGNAL_PRE_QUIET_SEC:
                if key not in self._pre_suppressed_logged:
                    self._pre_suppressed_logged.add(key)
                    logger.info("PRE suppressed by post-signal quiet %s %s %s (%.0fs)",
                                sym, tf, pre.kind, (now - sig_stamp).total_seconds())
                return 0
            pre_stamp = self._last_pre_ts.get(sym)
            if pre_stamp is not None and (now - pre_stamp).total_seconds() < PRE_COOLDOWN_SEC:
                if key not in self._pre_suppressed_logged:
                    self._pre_suppressed_logged.add(key)
                    logger.info("PRE suppressed by 15m throttle %s %s %s (%.0fs)",
                                sym, tf, pre.kind, (now - pre_stamp).total_seconds())
                return 0
            if (key in self._seen or key in self._inflight
                    or active_key in self._inflight):
                return 0
            self._inflight.update((key, active_key))
        try:
            return self._dispatch_pre_formation(
                sym, tick_dt, tf=tf, frame=frame, pre=pre, key=key, b1_iso=b1_iso
            )
        finally:
            with self._alert_lock:
                self._inflight.difference_update((key, active_key))

    def _dispatch_pre_formation(
        self, sym: str, tick_dt: datetime, *, tf: str, frame: pd.DataFrame,
        pre: PreFormation, key: str, b1_iso: str,
    ) -> int:
        decision_idx = len(frame) - 1
        row = {
            "symbol": sym, "tf": tf, "universe": "india", "kind": pre.kind,
            "decision_idx": decision_idx,
            "decision_ts": frame.index[decision_idx].isoformat(),
            "badge_override": "PRE-FORMING",
            "quality": {"neck": pre.p, "conf_close": pre.ltp,
                        "tier": "WATCH", "grade": "WATCH", "score": None},
            "structural": {"grade": "WATCH", "neckline": pre.p,
                           "base": min(pre.b1, pre.b2) if pre.kind == "W" else max(pre.b1, pre.b2),
                           "depth": pre.depth, "reasons": ()},
            "outcomes": {},
            "rejection": None,
            "shape_override": {
                "l": int(pre.l_idx),
                "b1": int(pre.b1_idx), "p": int(pre.ip_idx),
                "b2": int(pre.b2_idx), "r": decision_idx,
                "l_y": float(pre.l),
                "b1_y": float(pre.b1), "p_y": float(pre.p),
                "b2_y": float(pre.b2), "r_y": float(pre.ltp),
                "depth": float(pre.depth),
                "sim_pct": abs(pre.b1 - pre.b2) / max(float(pre.depth), 1e-9),
                "span_bars": int(pre.b2_idx) - int(pre.b1_idx),
            },
        }
        caption = format_pre_alert(pre, sym, tf=tf)
        cooldown_key = f"wm_ws_pre_{sym}_{tf}_{pre.kind}_{b1_iso[:16].replace(':', '')}"
        pre_key = f"PRE|{sym}|{tf}|{pre.kind}|{b1_iso}"

        def _save_pre_mid(mid: int) -> None:
            self._store_pre_msg(pre_key, mid, pre.p)

        try:
            ok = telegram_chart.send_for_row(
                row, frame, caption, out_dir=self._chart_out_dir, wait=True,
                on_message_id=_save_pre_mid,
            )
        except Exception as exc:
            logger.warning("PRE chart send failed for %s (%s)", sym, _safe_err(exc))
            ok = False
        accepted = bool(ok)
        if not ok:
            try:
                accepted = bool(send_alert(caption, cooldown_key=cooldown_key))
            except Exception as exc:
                logger.warning("PRE alert send failed for %s (%s)", sym, _safe_err(exc))
                accepted = False
        alert_dt = datetime.now(IST)
        self._append_ledger({
            "tick_ts_ist": _ist_human(tick_dt),
            "decision_ts_ist": _ist_human(frame.index[decision_idx]),
            "alert_ts_ist": _ist_human(alert_dt),
            "telegram_sent_ts_ist": _ist_human(datetime.now(IST)) if ok else None,
            "telegram_failed": not ok,
            "latency_ms": max(0.0, round((alert_dt - tick_dt).total_seconds() * 1000.0, 1)),
            "path": "PRE-FORMING", "symbol": sym, "tf": tf, "kind": pre.kind,
            "grade": "WATCH",
            "quality": {
                "neck": float(pre.p), "conf_close": float(pre.ltp),
                "tier": "WATCH", "grade": "WATCH", "score": None,
            },
            "neckline": float(pre.p),
            "breakout_ts_ist": None, "feed": FEED_LABEL,
            "ask": None, "bid": None,
            "watch_only": True, "note": "WATCH_ONLY",
        })
        if accepted:
            with self._alert_lock:
                self._seen.add(key)
                self._last_pre_ts[sym] = alert_dt
                qc.save_seen(self._seen, self._seen_path)
            logger.info("W/M alert PRE-FORMING %s %s %s %s · neckline %.2f · B1 %s",
                        sym, tf, pre.kind, b1_iso, pre.p, b1_iso)
            return 1
        return 0

    def _handle_forming(
        self, sym: str, forming: dict[str, Any], ltp: float,
        tick_dt: datetime | None = None, *, tf: str = TF,
    ) -> int:
        """Every-tick causal neckline cross on completed + forming bars."""
        f_ts = _bucket_start(forming["ts"], tf)
        if not vg_time_ok(f_ts):
            return 0
        completed = self._frames_by_tf[tf].get(sym) if tf in self._frames_by_tf else None
        if completed is None or completed.empty or len(completed) < 12:
            return 0
        base = completed if completed.index[-1] < f_ts else completed[completed.index < f_ts]
        if len(base) < 12:
            return 0
        f_row = _one_row_frame(f_ts, forming)
        combined = pd.concat([base, f_row]).sort_index()
        try:
            recs = self._detect(combined, timeframe=tf)
        except Exception as exc:
            logger.warning("forming detection failed for %s (%s)", sym, _safe_err(exc))
            return 0
        atr = _last_atr(combined)
        emitted = 0
        for r in recs:
            if _ist_minute(r.t_breakout) != f_ts:
                continue
            if not qualifies_structure(r):
                continue
            neck = float(r.neckline)
            rec_atr = atr or (float(r.depth) / max(float(getattr(r, "depth_atr", 0.0)), 1e-9))
            tol = neckline_tolerance(neck, rec_atr)
            crossed = (ltp > neck + tol) if r.kind == "W" else (ltp < neck - tol)
            if not crossed:
                continue
            self._active[sym] = ActiveStructure(
                symbol=sym, kind=r.kind, grade=tier(r),
                t_breakout=pd.Timestamp(r.t_breakout).tz_convert(IST).isoformat(),
                neckline=neck, base=float(r.base), depth=float(r.depth), atr=rec_atr or 0.0,
            )
            decision_idx = len(combined) - 1
            conf_close = float(base["close"].iloc[-1])
            if self._candidate(sym, r, combined, ltp, "FORMING", decision_idx, conf_close,
                               tick_dt=tick_dt, tf=tf):
                emitted += 1
        return emitted

    def _emit_confirmed(
        self, sym: str, frame: pd.DataFrame, target_ts: pd.Timestamp, ltp: float,
        *, force_chain: bool = True,
        tick_dt: datetime | None = None,
        feed: str = FEED_LABEL,
        tf: str = TF,
    ) -> int:
        if (not _completed_bar_time_ok(target_ts, tf)
                or not _bar_close_causal(target_ts, tick_dt, tf)):
            return 0
        try:
            recs = self._detect(frame, timeframe=tf)
        except Exception as exc:
            logger.warning("completed detection failed for %s (%s)", sym, _safe_err(exc))
            return 0
        atr = _last_atr(frame) or 0.0
        emitted = 0
        for r in recs:
            if _ist_minute(r.t_breakout) != target_ts:
                continue
            if not qualifies_structure(r):
                continue
            self._active[sym] = ActiveStructure(
                symbol=sym, kind=r.kind, grade=tier(r),
                t_breakout=pd.Timestamp(r.t_breakout).tz_convert(IST).isoformat(),
                neckline=float(r.neckline), base=float(r.base),
                depth=float(r.depth), atr=atr,
            )
            decision_idx = int(frame.index.get_loc(target_ts))
            conf_close = float(frame["close"].iloc[decision_idx])
            if self._candidate(sym, r, frame, ltp, "CONFIRMED", decision_idx, conf_close,
                               force_chain=force_chain, tick_dt=tick_dt, feed=feed, tf=tf):
                emitted += 1
        return emitted

    def _handle_completed(
        self, sym: str, bar: dict[str, Any], tick_dt: datetime | None = None,
    ) -> int:
        """Commit a rolled-over 1m bar and detect completed W/M structures."""
        bar_ts = _ist_minute(bar["ts"])
        if not _bar_close_causal(bar_ts, tick_dt, "1m"):
            return 0
        frame = self._frames.get(sym)
        if frame is not None and not frame.empty and frame.index[-1] >= bar_ts:
            return 0
        new = pd.concat([frame, _one_row_frame(bar_ts, bar)]).sort_index().tail(MAX_FRAME_BARS)
        new = new[~new.index.duplicated(keep="last")]
        self._frames[sym] = new
        ltp = float(bar["close"])
        return self._emit_confirmed(sym, new, bar_ts, ltp, force_chain=True, tick_dt=tick_dt)

    def _sync_higher_tfs(
        self, sym: str, ltp: float, tick_dt: datetime,
    ) -> int:
        """Commit newly closed higher-TF bars from causal completed 1m bars."""
        frame1 = self._frames.get(sym)
        if frame1 is None or frame1.empty:
            return 0
        emitted = 0
        for tf in self._tfs:
            if tf == "1m":
                continue
            htf = _completed_htf(frame1, tf)
            prev = self._frames_by_tf[tf].get(sym)
            self._frames_by_tf[tf][sym] = htf
            if prev is None or prev.empty or htf.empty:
                continue
            new_ts = htf.index[htf.index > prev.index[-1]]
            for ts in new_ts:
                sub = htf.loc[:ts]
                emitted += self._emit_confirmed(
                    sym, sub, ts, float(sub["close"].iloc[-1]),
                    force_chain=False, tick_dt=tick_dt, tf=tf,
                )
        return emitted

    def _htf_forming(
        self, sym: str, tf: str, ltp: float, *, as_of: datetime | None = None
    ) -> pd.DataFrame | None:
        """Causal forming higher-TF frame: completed bars + live provisional bucket."""
        frame1 = self._frames.get(sym)
        if frame1 is None or frame1.empty:
            return None
        bucket = _bucket_start(as_of if as_of is not None else self._exchange_now(), tf)
        part = frame1[frame1.index >= bucket]
        if part.empty:
            return None
        completed = self._frames_by_tf[tf].get(sym)
        base = (completed[completed.index < bucket]
                if completed is not None and not completed.empty else None)
        row = _one_row_frame(bucket, {
            "open": float(part["open"].iloc[0]),
            "high": max(float(part["high"].max()), ltp),
            "low": min(float(part["low"].min()), ltp),
            "close": ltp,
            "volume": float(part["volume"].sum()),
        })
        return pd.concat([base, row]) if base is not None and not base.empty else row

    def process_tick(self, tick: dict[str, Any]) -> int:
        sym = str(tick.get("symbol") or "").upper() if isinstance(tick, dict) else ""
        try:
            normalized = normalize_ticks(tick)
            if len(normalized) != 1:
                return 0
            tick_norm = normalized[0]
            sym = str(tick_norm["symbol"]).upper()
            ltp = _num(tick_norm.get("ltp"))
            if sym not in SYMBOLS or ltp is None or ltp <= 0:
                return 0
            dt = tick_norm.get("dt")
            if dt is None or pd.isna(dt):
                return 0
            stamp = pd.Timestamp(dt)
            stamp = stamp.tz_localize(IST) if stamp.tz is None else stamp.tz_convert(IST)
            tick_dt = stamp.to_pydatetime()
            if not self._tick_admissible(tick_dt):
                return 0
            self.ticks += 1
            self._last_ltp[sym] = ltp
            closed = self._aggregator.update(tick_norm)
            emitted = 0
            if closed is not None and _bar_close_causal(closed["ts"], tick_dt, "1m"):
                emitted = max(
                    self._handle_completed(sym, closed, tick_dt=tick_dt),
                    self._sync_higher_tfs(sym, ltp, tick_dt),
                )
            for tf in self._tfs:
                if tf == "1m":
                    frame = self._frames.get(sym)
                    forming = self._aggregator.forming_1m(sym)
                else:
                    frame = self._htf_forming(sym, tf, ltp, as_of=tick_dt)
                    forming = None if frame is None else {
                        "ts": frame.index[-1],
                        "open": float(frame["open"].iloc[-1]),
                        "high": float(frame["high"].iloc[-1]),
                        "low": float(frame["low"].iloc[-1]),
                        "close": float(frame["close"].iloc[-1]),
                        "volume": float(frame["volume"].iloc[-1]),
                    }
                if frame is None:
                    continue
                pre = self._check_pre_formation(sym, ltp, tick_dt, tf=tf, frame=frame)
                fm = self._handle_forming(sym, forming, ltp, tick_dt=tick_dt, tf=tf) if forming else 0
                emitted = max(emitted, pre, fm)
            return emitted
        except Exception as exc:
            logger.warning("tick processing failed for %s (%s)", sym, _safe_err(exc))
        return 0

    def poll_rest(self, *, seed: bool = False) -> int:
        """REST fallback polling (60 s) for newly completed 1m bars."""
        poll_dt = self._exchange_now()
        now_min = _ist_minute(poll_dt)
        emitted = 0
        for sym in SYMBOLS:
            try:
                d, src = self._fetch_bars(sym)
            except Exception as exc:
                logger.warning("REST fallback failed for %s (%s)", sym, _safe_err(exc))
                continue
            if d is None or d.empty:
                continue
            frame = d.copy()
            frame.index = (frame.index.tz_localize(IST) if frame.index.tz is None
                           else frame.index.tz_convert(IST))
            completed = frame[frame.index < now_min].tail(MAX_FRAME_BARS)
            completed = completed[~completed.index.duplicated(keep="last")].sort_index()
            if completed.empty:
                continue
            prev = self._frames.get(sym)
            new_ts = (
                completed.index[completed.index > prev.index[-1]]
                if prev is not None and not prev.empty and not seed
                else pd.DatetimeIndex([])
            )
            self._frames[sym] = completed
            self._seed_active(sym, completed, tf="1m")
            emitted += self._sync_higher_tfs(sym, float(completed["close"].iloc[-1]),
                                             poll_dt.to_pydatetime())
            for ts in new_ts:
                sub = completed.loc[:ts]
                ltp = float(sub["close"].iloc[-1])
                emitted += self._emit_confirmed(
                    sym, sub, ts, ltp, force_chain=True,
                    tick_dt=poll_dt.to_pydatetime(), feed=REST_LABEL,
                )
            if not self._active.get(sym):
                logger.debug("REST fallback %s: no qualifying active structure (source=%s)", sym, src)
        return emitted

    # -- lifecycle / CLI -----------------------------------------------------

    def start(self) -> bool:
        token = self._token()
        if not token:
            return False
        self._seen = qc.load_seen(self._seen_path)
        spot = {sym: self.seed_rest(sym) for sym in SYMBOLS}
        keys, key_to_sym = self.resolve_keys(spot, force=True)
        self._supervisor = self._supervisor_factory(
            keys, key_to_sym, self._token_provider, None
        )
        self._supervisor.bind_queue(self._queue)
        self._supervisor.start()
        return True

    def _drain(self) -> int:
        n = 0
        while True:
            try:
                tick = self._queue.get_nowait()
            except queue.Empty:
                return n
            self.process_tick(tick)
            n += 1

    def stop(self) -> None:
        if self._supervisor is not None:
            self._supervisor.stop()
            self._supervisor = None

    def run(
        self,
        *,
        until: pd.Timestamp | datetime | None = None,
        once: bool = False,
        duration_sec: float | None = None,
    ) -> dict[str, Any]:
        if not self.start():
            return {"status": "no credentials (safe no-op)", "alerts": 0, "ticks": 0}
        try:
            if once:
                deadline = time.monotonic() + 1.0
                while time.monotonic() < deadline:
                    try:
                        tick = self._queue.get(timeout=min(0.2, max(0.01, deadline - time.monotonic())))
                    except queue.Empty:
                        continue
                    self.process_tick(tick)
                self.poll_rest(seed=False)
                return self._summary("once")
            if duration_sec is not None:
                deadline = time.monotonic() + float(duration_sec)
            elif until is not None:
                target = pd.Timestamp(until)
                if target.tz is None:
                    target = target.tz_localize(IST)
                target = target.tz_convert("UTC")
                deadline = time.monotonic() + max(0.0, (target - pd.Timestamp.now("UTC")).total_seconds())
            else:
                deadline = None
            while deadline is None or time.monotonic() < deadline:
                try:
                    # Daily / expiry-roll key refresh.
                    if self._chain_date != datetime.now(IST).date():
                        keys, key_to_sym = self.resolve_keys({}, force=True)
                        if self._supervisor is not None:
                            self._supervisor.set_keys(keys, key_to_sym)
                    supervisor = self._supervisor
                    now = time.monotonic()
                    last_msg = supervisor.last_message_mono if supervisor else None
                    if (
                        supervisor is not None
                        and supervisor.connected
                        and last_msg is not None
                        and now - last_msg > HEARTBEAT_SEC
                    ):
                        logger.warning("WS disconnected -> REST fallback (stale heartbeat)")
                        supervisor.force_reconnect()
                    self._drain()
                    if supervisor is not None and not supervisor.connected:
                        if now - self._last_rest_poll >= REST_POLL_SEC:
                            logger.warning("WS disconnected -> REST fallback")
                            self.poll_rest(seed=False)
                            keys, key_to_sym = self.resolve_keys({})
                            supervisor.set_keys(keys, key_to_sym)
                            self._last_rest_poll = now
                    time.sleep(self.poll_interval)
                except Exception as exc:
                    logger.warning("loop iteration recovered (%s)", _safe_err(exc))
                    time.sleep(0.2)
            return self._summary("loop")
        finally:
            self.stop()

    def _summary(self, mode: str) -> dict[str, Any]:
        return {
            "status": "ok", "mode": mode, "keys": len(self._keys),
            "feed": FEED_LABEL, "ticks": self.ticks, "alerts": self.alerts,
            "active": {s: getattr(self._active.get(s), "grade", None) for s in SYMBOLS},
        }


def run_benchmark(token: str, keys: list[str], duration: float) -> dict[str, Any]:
    """15 s WS V3 benchmark on the exact subscribed keys."""
    if not token or not keys:
        logger.warning("Upstox credentials or instrument keys empty; benchmark no-op")
        return {}
    frames: list[float] = []
    first_tick_ref: list[float] = []
    errors: list[str] = []
    live_times: list[float] = []
    market_info = 0

    def on_frame(data):
        now = time.perf_counter()
        if isinstance(data, dict) and data.get("type") == "live_feed":
            live_times.append(now)
            if first_tick_ref and first_tick_ref[0] > 0:
                frames.append(now - first_tick_ref[0])
        elif isinstance(data, dict) and data.get("type") == "market_info":
            nonlocal market_info
            market_info += 1

    def on_open():
        first_tick_ref.append(time.perf_counter())

    def on_error(err):
        errors.append(_safe_err(err))

    streamer = _make_streamer(token, keys, on_frame=on_frame, on_open=on_open, on_error=on_error)
    connect_start = time.perf_counter()
    streamer.connect()
    connect_ms = (time.perf_counter() - connect_start) * 1000.0
    time.sleep(duration)
    try:
        streamer.disconnect()
    except Exception as exc:
        logger.debug("benchmark disconnect failed (%s)", _safe_err(exc))

    result: dict[str, Any] = {
        "keys": len(keys), "feed": FEED_LABEL,
        "connect_ms": connect_ms, "messages": len(live_times) + market_info,
        "live_feed": len(live_times), "market_info": market_info,
        "first_tick_ms": frames[0] * 1000.0 if frames else None,
        "ticks_per_sec": len(live_times) / duration if duration > 0 else 0.0,
        "avg_interval_ms": None, "min_interval_ms": None, "max_interval_ms": None,
        "errors": errors,
    }
    if len(live_times) >= 2:
        intervals = [(live_times[i] - live_times[i - 1]) * 1000.0
                     for i in range(1, len(live_times))]
        result["avg_interval_ms"] = sum(intervals) / len(intervals)
        result["min_interval_ms"] = min(intervals)
        result["max_interval_ms"] = max(intervals)
    return result


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--benchmark", type=float, default=None, metavar="SECONDS",
                    help="run the real WS benchmark for SECONDS (default 15 when flag has no value)")
    ap.add_argument("--loop", action="store_true", help="run the continuous alert loop")
    ap.add_argument("--until", default=None, help="stop time for --loop (e.g. '31 Dec 2026, 1:30 PM IST')")
    ap.add_argument("--once", action="store_true", help="run one cycle and exit")
    ap.add_argument("--tfs", default="1m,5m,15m",
                    help="comma-separated alert timeframes (default 1m,5m,15m)")
    args = ap.parse_args(argv)

    configure_ist_logging()
    tfs = tuple(dict.fromkeys(t.strip() for t in args.tfs.split(",") if t.strip()))
    engine = WmWsEngine(tfs=tfs)
    if args.benchmark is not None:
        token = engine._token()
        if not token:
            print("no credentials (safe no-op)")
            return 0
        spot = {sym: engine.seed_rest(sym) for sym in SYMBOLS}
        keys, _ = engine.resolve_keys(spot, force=True)
        r = run_benchmark(token, keys, args.benchmark)
        if not r:
            print("benchmark no-op")
            return 0
        print(f"feed: {r['feed']} · subscribed {r['keys']} instrument keys")
        print(f"connect: {r['connect_ms']:.1f}ms")
        print(f"first tick: {r['first_tick_ms']:.1f}ms" if r["first_tick_ms"] is not None else "first tick: n/a")
        print(f"ticks/sec: {r['ticks_per_sec']:.2f}")
        if r["avg_interval_ms"] is not None:
            print(f"avg interval: {r['avg_interval_ms']:.1f}ms "
                  f"(min {r['min_interval_ms']:.1f}ms, max {r['max_interval_ms']:.1f}ms)")
        print(f"messages: {r['messages']} (live_feed={r['live_feed']}, market_info={r['market_info']})")
        if r["errors"]:
            print(f"errors: {', '.join(r['errors'])}")
        return 0

    until = qc.parse_until(args.until) if args.until else None
    summary = engine.run(until=until, once=args.once)
    print(summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
