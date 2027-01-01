#!/usr/bin/env python3
"""Decoupled real-time tick P&L writer for LIVE W/M option rows.

Read-only advisory feed: subscribes to Upstox WS ``ltpc`` ticks for the option
``instrument_key`` of each LIVE signal in ``signals.json`` and writes an LTP
mark-to-market estimate (``tick_ltp_pnl``) to
``live_data/live_pnl_ticks.json``. ``ltpc`` carries LTP only, never bid/ask, so
this is distinct from the settled ``real_net_rs`` (ask entry -> bid exit).
No orders, no DB writes, no ``signals.json`` or HTML writes, no new credentials.

Reuses ``chart_patterns.live_ws`` (IST, backoff, tick normalisation) and the
``live_ws_wm.py`` ``MarketDataStreamerV3`` ltpc setup with
``api.upstox_token.get_upstox_token``.
"""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import queue
import signal
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Mapping

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
REPO_ROOT = ROOT.parent
for _p in (str(REPO_ROOT), str(ROOT), str(HERE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

from api.upstox_token import get_upstox_token  # noqa: E402
from backtest.costs import calculate_trading_costs  # noqa: E402
from chart_patterns.live_ws import (  # noqa: E402
    IST,
    _is_recognized_feed,
    _reconnect_delay,
    normalize_ticks,
)

logger = logging.getLogger(__name__)

DEFAULT_SIGNALS = HERE / "signals.json"
DEFAULT_OUT = HERE / "live_data" / "live_pnl_ticks.json"
SOURCE = "upstox_ws_ltpc"
LABEL = "LIVE TICK LTP P&L (mark-to-market, not bid fill)"
MAX_BYTES = 100 * 1024
MIN_WRITE_INTERVAL = 0.25  # <=4 atomic JSON writes/sec
QUEUE_MAXSIZE = 1024
REST_TIMEOUT_SEC = 3.0
REST_LTP_URL = "https://api.upstox.com/v2/market-quote/ltp"


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _safe_err(exc: BaseException) -> str:
    """SDK/requests exception strings can embed tokens; log the type only."""
    return type(exc).__name__


def _ist_human(ts: Any = None) -> str:
    """Human-readable IST timestamp with explicit zone (never a bare ISO)."""
    if ts is None:
        dt = datetime.now(IST)
    elif isinstance(ts, datetime):
        dt = ts
    elif isinstance(ts, (int, float)):
        sec = float(ts)
        if sec > 1e11:  # epoch milliseconds
            sec /= 1000.0
        dt = datetime.fromtimestamp(sec, IST)
    else:
        import pandas as pd

        text = str(ts).replace(" IST", "").strip()
        try:
            parsed = pd.Timestamp(text)
        except (ValueError, TypeError):
            parsed = pd.NaT
        dt = parsed.to_pydatetime() if not pd.isna(parsed) else datetime.now(IST)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    else:
        dt = dt.astimezone(IST)
    hour = dt.strftime("%I").lstrip("0") or "12"
    return f"{dt.strftime('%d %b %Y')}, {hour}:{dt.strftime('%M:%S %p')} IST"


def position_key(position: Mapping[str, Any]) -> str:
    """Stable composite key (a symbol can have several LIVE W/M signals)."""
    return (
        f"{position['symbol']}|{position['tf']}|{position['kind']}|"
        f"{position['t_breakout']}"
    )


def load_live_positions(signals_path: str | Path) -> list[dict[str, Any]]:
    """Load LIVE rows with their entry ask, lot and option instrument key."""
    raw = json.loads(Path(signals_path).read_text(encoding="utf-8"))
    signals = raw.get("signals", []) if isinstance(raw, Mapping) else raw
    positions: list[dict[str, Any]] = []
    seen: set[str] = set()
    for sig in signals:
        if not isinstance(sig, Mapping) or str(sig.get("status", "")).upper() != "LIVE":
            continue
        prem = sig.get("premium") if isinstance(sig.get("premium"), Mapping) else {}
        entry = prem.get("entry") if isinstance(prem.get("entry"), Mapping) else {}
        opt = sig.get("option") if isinstance(sig.get("option"), Mapping) else {}
        instrument_key = entry.get("instrument_key")
        entry_ask = _num(entry.get("ask"))
        if entry_ask is None:
            entry_ask = _num(entry.get("fill"))
        lot = _num(opt.get("lot"))
        if not instrument_key or entry_ask is None or entry_ask <= 0 or lot is None or lot <= 0:
            logger.warning("skipping LIVE signal without usable option leg: %s %s",
                           sig.get("symbol"), sig.get("t_breakout"))
            continue
        pos = {
            "symbol": sig.get("symbol"),
            "tf": sig.get("tf"),
            "kind": sig.get("kind"),
            "t_breakout": sig.get("t_breakout"),
            "option_type": opt.get("type"),
            "strike": opt.get("strike"),
            "lot": int(lot) if float(lot).is_integer() else lot,
            "entry_ask": entry_ask,
            "instrument_key": str(instrument_key),
            "costs_rs": _num(prem.get("costs_rs")),
            "margin_used_rs": _num(prem.get("margin_used_rs")),
            "entry_ts_ist": entry.get("ts_ist"),
        }
        pos["key"] = position_key(pos)
        if pos["key"] in seen:
            continue
        seen.add(pos["key"])
        positions.append(pos)
    return positions


def compute_tick_pnl(
    position: Mapping[str, Any],
    tick_ltp: Any,
    cost_fn: Callable[[float, float, float], Mapping[str, Any]] = calculate_trading_costs,
    *,
    instrument_key: str | None = None,
    ts_ist: Any = None,
) -> dict[str, Any] | None:
    """Mark-to-market LTP P&L estimate; ``None`` on mismatched/invalid ticks.

    ``ltpc`` provides LTP only: the result is labelled ``tick_ltp_pnl_rs`` and
    must never be presented as a bid-fill settlement (``real_net_rs``).
    """
    tick_ik: str | None = None
    tick_ts = ts_ist
    if isinstance(tick_ltp, Mapping):
        tick_ik = tick_ltp.get("instrument_key")
        ltp = _num(tick_ltp.get("ltp"))
        if tick_ts is None:
            tick_ts = (
                tick_ltp.get("ts_ist") or tick_ltp.get("ltt")
                or tick_ltp.get("ts") or tick_ltp.get("timestamp")
            )
    else:
        ltp = _num(tick_ltp)

    guard_ik = instrument_key if instrument_key is not None else tick_ik
    pos_ik = position.get("instrument_key")
    if guard_ik is not None and pos_ik is not None and str(guard_ik) != str(pos_ik):
        return None
    if ltp is None or ltp <= 0:
        return None

    entry_ask = _num(position.get("entry_ask"))
    lot = _num(position.get("lot"))
    if entry_ask is None or entry_ask <= 0 or lot is None or lot <= 0:
        return None
    try:
        costs = _num(cost_fn(entry_ask, ltp, lot)["total_costs"])
    except (KeyError, TypeError, ValueError) as exc:
        logger.warning("cost calculation failed (%s)", _safe_err(exc))
        return None
    if costs is None:
        return None

    gross = round((ltp - entry_ask) * lot, 2)
    costs = round(costs, 2)
    net = round(gross - costs, 2)
    margin = _num(position.get("margin_used_rs"))
    if margin is None or margin <= 0:
        margin = entry_ask * lot
    roi = round(net / margin * 100, 2) if margin > 0 else None
    lot_out: int | float = int(lot) if float(lot).is_integer() else lot
    return {
        "symbol": position.get("symbol"),
        "t_breakout": position.get("t_breakout"),
        "ltp": ltp,
        "entry_ask": entry_ask,
        "lot": lot_out,
        "gross_rs": gross,
        "costs_rs": costs,
        "tick_ltp_pnl_rs": net,
        "roi_pct": roi,
        "ts_ist": _ist_human(tick_ts),
        "source": SOURCE,
    }


def write_ticks(
    out_path: str | Path,
    positions: list[Mapping[str, Any]],
    tick_map: Mapping[str, Any],
    *,
    cost_fn: Callable[[float, float, float], Mapping[str, Any]] = calculate_trading_costs,
    now_fn: Callable[[], Any] | None = None,
    max_bytes: int = MAX_BYTES,
) -> dict[str, Any]:
    """Atomically write the bounded LTP P&L snapshot JSON."""
    rows: dict[str, dict[str, Any]] = {}
    for pos in positions:
        ik = pos.get("instrument_key")
        if ik is None or ik not in tick_map:
            continue
        row = compute_tick_pnl(pos, tick_map[ik], cost_fn)
        if row is not None:
            rows[str(pos.get("key") or position_key(pos))] = row

    payload = {
        "generated_at_ist": _ist_human(now_fn() if now_fn is not None else None),
        "source": SOURCE,
        "label": LABEL,
        "positions": rows,
    }
    encoded = json.dumps(payload, ensure_ascii=False)
    truncated = False
    while len(encoded.encode("utf-8")) >= max_bytes and rows:
        rows.pop(max(rows))
        payload["positions"] = rows
        encoded = json.dumps(payload, ensure_ascii=False)
        truncated = True
    if truncated:
        logger.warning("tick P&L payload exceeded %d bytes; trimmed to %d rows",
                       max_bytes, len(rows))

    path = Path(out_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.{os.getpid()}.tmp"
    try:
        tmp.write_text(encoded, encoding="utf-8")
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
    return payload


def _parse_ws_frame(data: Any) -> list[dict[str, Any]]:
    """Extract ``instrument_key`` + LTP from an Upstox v3 ltpc ``feeds`` frame."""
    if not isinstance(data, Mapping):
        return []
    feeds = data.get("feeds")
    if isinstance(feeds, Mapping):
        envelope_ts = data.get("currentTs") or data.get("current_ts")
        items = list(feeds.items())
    elif data.get("instrument_key"):
        envelope_ts = data.get("currentTs") or data.get("current_ts")
        items = [(data["instrument_key"], data)]
    else:
        return []
    out: list[dict[str, Any]] = []
    for ik, feed in items:
        if not isinstance(feed, Mapping):
            continue
        ltpc = feed.get("ltpc") if isinstance(feed.get("ltpc"), Mapping) else feed
        ltp = _num(ltpc.get("ltp"))
        if ltp is None or ltp <= 0:
            continue
        ts = ltpc.get("ltt") or ltpc.get("ts") or feed.get("ltt") or envelope_ts
        out.append({"instrument_key": str(ik), "ltp": ltp, "ts": ts})
    return out


def _make_streamer(
    token: str,
    keys: list[str],
    on_frame: Callable[[Any], None],
    on_close: Callable[[], None],
):
    """Upstox V3 ltpc streamer (same setup as ``live_ws_wm.py``)."""
    import upstox_client
    from upstox_client import MarketDataStreamerV3

    cfg = upstox_client.Configuration()
    cfg.access_token = str(token)
    client = upstox_client.ApiClient(cfg)
    streamer = MarketDataStreamerV3(client, [], mode="ltpc")
    try:
        streamer.auto_reconnect(False)
    except Exception:
        pass

    def _on_message(data):
        on_frame(data)

    def _on_open():
        streamer.subscribe(list(keys), "ltpc")
        logger.info("subscribed %d LIVE option instrument keys (ltpc)", len(keys))

    streamer.on("message", _on_message)
    streamer.on("open", _on_open)
    for event in ("close", "autoReconnectStopped"):
        streamer.on(event, lambda *_a, **_k: on_close())
    return streamer


def load_once_ticks(
    positions: list[Mapping[str, Any]],
    *,
    ticks_path: str | Path | None = None,
    token_provider: Callable[[], str] = get_upstox_token,
) -> dict[str, Any]:
    """One-shot LTP snapshot for ``--once`` (offline file or GET-only REST)."""
    keys = list(dict.fromkeys(str(p["instrument_key"]) for p in positions))
    if not keys:
        return {}
    if ticks_path is not None:
        raw = json.loads(Path(ticks_path).read_text(encoding="utf-8"))
        if not isinstance(raw, Mapping):
            raise ValueError("--once-ticks must be a JSON object keyed by instrument_key")
        return {ik: raw[ik] for ik in keys if ik in raw}

    import requests

    token = token_provider()
    if not token or not str(token).strip():
        logger.warning("Upstox token empty; --once tick snapshot is empty")
        return {}
    resp = requests.get(
        REST_LTP_URL,
        params={"instrument_key": ",".join(keys)},
        headers={"Authorization": f"Bearer {str(token).strip()}"},
        timeout=REST_TIMEOUT_SEC,
    )
    resp.raise_for_status()
    data = (resp.json() or {}).get("data") or {}
    out: dict[str, Any] = {}
    for ik in keys:
        feed = data.get(ik)
        if not isinstance(feed, Mapping):
            continue
        ltpc = feed.get("ltpc") if isinstance(feed.get("ltpc"), Mapping) else feed
        ltp = _num(ltpc.get("ltp"))
        if ltp is not None and ltp > 0:
            out[ik] = {"instrument_key": ik, "ltp": ltp, "ts_ist": _ist_human()}
    return out


class TickPnlLoop:
    """Owns one ltpc socket, bounded tick queue, throttled writer, reconnect backoff."""

    def __init__(
        self,
        *,
        signals_path: str | Path = DEFAULT_SIGNALS,
        out_path: str | Path = DEFAULT_OUT,
        cost_fn: Callable[[float, float, float], Mapping[str, Any]] = calculate_trading_costs,
        stop_event: threading.Event | None = None,
        write_interval: float = MIN_WRITE_INTERVAL,
        token_provider: Callable[[], str] = get_upstox_token,
        streamer_factory: Callable[..., Any] = _make_streamer,
    ) -> None:
        self.signals_path = Path(signals_path)
        self.out_path = Path(out_path)
        self.cost_fn = cost_fn
        self.write_interval = max(0.0, float(write_interval))
        self._token_provider = token_provider
        self._streamer_factory = streamer_factory
        self._stop = stop_event or threading.Event()
        self._disconnected = threading.Event()
        self._queue: queue.Queue = queue.Queue(maxsize=QUEUE_MAXSIZE)
        self._lock = threading.Lock()
        self._streamer: Any = None
        self._positions: list[dict[str, Any]] = []
        self._tick_map: dict[str, dict[str, Any]] = {}
        self._last_write = 0.0
        self._thread = threading.Thread(target=self._run, name="tick-pnl-ws", daemon=True)

    def refresh_positions(self) -> list[dict[str, Any]]:
        try:
            positions = load_live_positions(self.signals_path)
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            logger.warning("signals read failed (%s); keeping previous positions", _safe_err(exc))
            return self._positions
        with self._lock:
            self._positions = positions
            active = {str(p["instrument_key"]) for p in positions}
            self._tick_map = {k: v for k, v in self._tick_map.items() if k in active}
        return positions

    def subscribed_keys(self) -> list[str]:
        with self._lock:
            return list(dict.fromkeys(str(p["instrument_key"]) for p in self._positions))

    def _drop_streamer(self) -> None:
        with self._lock:
            streamer, self._streamer = self._streamer, None
        if streamer is not None:
            try:
                streamer.disconnect()
            except Exception as exc:
                logger.debug("ws disconnect failed (%s)", _safe_err(exc))

    def _mark_disconnected(self, *_a, **_k) -> None:
        self._disconnected.set()

    def _on_message(self, data: Any) -> None:
        if self._stop.is_set():
            return
        if not (_is_recognized_feed(data) or normalize_ticks(data)):
            return
        active = set(self.subscribed_keys())
        for tick in _parse_ws_frame(data):
            if tick["instrument_key"] not in active:
                continue
            try:
                if self._queue.full():
                    self._queue.get_nowait()
                self._queue.put_nowait(tick)
            except queue.Empty:
                pass
            except queue.Full:
                pass

    def _token(self) -> str:
        try:
            token = self._token_provider()
        except Exception as exc:
            logger.warning("Upstox token unavailable (%s); WS no-op", _safe_err(exc))
            return ""
        if not token or not str(token).strip():
            logger.warning("Upstox token empty; WS no-op")
            return ""
        return str(token).strip()

    def _run(self) -> None:
        attempt = 0
        while not self._stop.is_set():
            self.refresh_positions()
            keys = self.subscribed_keys()
            if not keys:
                logger.info("no LIVE option instrument keys; idle until refresh")
                if self._stop.wait(timeout=10.0):
                    break
                continue
            self._disconnected.clear()
            try:
                streamer = self._streamer_factory(
                    self._token(), keys, self._on_message, self._mark_disconnected
                )
                with self._lock:
                    self._streamer = streamer
                streamer.connect()
                attempt = 0
            except Exception as exc:
                logger.warning("Upstox WS connect failed (%s)", _safe_err(exc))
                self._mark_disconnected()
            while not self._stop.is_set() and not self._disconnected.wait(timeout=0.5):
                pass
            self._drop_streamer()
            if self._stop.is_set():
                break
            attempt += 1
            delay = _reconnect_delay(attempt)
            logger.warning("WS disconnected; reconnecting in %.1fs (attempt %d)",
                           delay, attempt)
            self.refresh_positions()
            if self._stop.wait(timeout=delay):
                break

    def _maybe_write(self, *, force: bool = False) -> dict[str, Any] | None:
        now = time.monotonic()
        with self._lock:
            if not force and now - self._last_write < self.write_interval:
                return None
            self._last_write = now
            return write_ticks(
                self.out_path,
                list(self._positions),
                dict(self._tick_map),
                cost_fn=self.cost_fn,
            )

    def run(self) -> None:
        self.refresh_positions()
        if not self._thread.is_alive():
            self._thread.start()
        try:
            while not self._stop.is_set():
                try:
                    tick = self._queue.get(timeout=min(0.25, self.write_interval or 0.25))
                except queue.Empty:
                    continue
                with self._lock:
                    self._tick_map[tick["instrument_key"]] = tick
                self._maybe_write()
        finally:
            self._stop.set()
            self._drop_streamer()
            if self._thread.is_alive() and self._thread is not threading.current_thread():
                self._thread.join(timeout=2)
            with self._lock:
                has_ticks = bool(self._tick_map)
            if has_ticks:
                self._maybe_write(force=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Write LTP mark-to-market P&L ticks for LIVE W/M option rows (no orders)."
    )
    parser.add_argument("--once", action="store_true",
                        help="write one snapshot from load_once_ticks() and exit")
    parser.add_argument("--once-ticks", type=Path, default=None,
                        help="JSON file mapping instrument_key -> ltp (or tick dict) for --once")
    parser.add_argument("--signals", type=Path, default=DEFAULT_SIGNALS)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    positions = load_live_positions(args.signals)
    if args.once:
        tick_map = load_once_ticks(positions, ticks_path=args.once_ticks)
        payload = write_ticks(args.out, positions, tick_map)
        logger.info("wrote %d tick LTP P&L rows -> %s",
                    len(payload["positions"]), args.out)
        return 0

    def _on_sigterm(_signum, _frame):
        loop.stop.set()

    signal.signal(signal.SIGTERM, _on_sigterm)
    try:
        signal.signal(signal.SIGINT, _on_sigterm)
    except ValueError:
        pass
    loop = TickPnlLoop(signals_path=args.signals, out_path=args.out)
    loop.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
