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
from backtest.costs import calculate_option_costs  # noqa: E402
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
MAX_BYTES = 100 * 1024  # exclusive: encoded output must be strictly smaller
MIN_WRITE_INTERVAL = 0.25  # <=4 atomic JSON writes/sec
MAX_TICK_SKEW_SECONDS = 30.0
POSITION_REFRESH_INTERVAL = 1.0
QUEUE_MAXSIZE = 1024
REST_TIMEOUT_SEC = 3.0
REST_LTP_URL = "https://api.upstox.com/v2/market-quote/ltp"
WARNING_CODES = (
    "closed_position",
    "invalid_exit_t",
    "invalid_position",
    "duplicate_position",
    "instrument_key_mismatch",
    "invalid_ltp",
    "invalid_timestamp",
    "stale_tick",
    "out_of_order_tick",
    "cost_calculation_failed",
    "inactive_position",
    "pruned_position",
    "invalid_existing_row",
    "inactive_tick",
)
ROW_FIELDS = (
    "symbol", "t_breakout", "ltp", "entry_ask", "lot", "gross_rs",
    "costs_rs", "tick_ltp_pnl_rs", "roi_pct", "ts_ist", "tick_ts", "source",
)


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return out if math.isfinite(out) else None


def _option_costs_for_position(
    position: Mapping[str, Any], entry_price: float, exit_price: float, quantity: float,
) -> Mapping[str, Any]:
    exchange = str(position.get("instrument_key") or "").partition("_")[0].upper()
    if exchange not in ("NSE", "BSE"):
        raise ValueError("unsupported option instrument_key exchange")
    return calculate_option_costs(entry_price, exit_price, quantity, exchange=exchange)


def _new_warning_counts() -> dict[str, int]:
    return {code: 0 for code in WARNING_CODES}


def _count_warning(counts: dict[str, int] | None, code: str, amount: int = 1) -> None:
    if counts is not None:
        counts[code] = counts.get(code, 0) + amount


def _compact_warning_counts(counts: Mapping[str, int]) -> dict[str, int]:
    return {code: counts.get(code, 0) for code in WARNING_CODES if counts.get(code, 0)}


def _log_warning_counts(counts: Mapping[str, int]) -> None:
    compact = _compact_warning_counts(counts)
    if compact:
        logger.warning("tick P&L warning counts: %s",
                       json.dumps(compact, sort_keys=True))


def _epoch_seconds(value: Any) -> float | None:
    """Convert feed epoch seconds/ms/us/ns or an IST/ISO timestamp to epoch seconds."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, (int, float)):
        sec = float(value)
        if not math.isfinite(sec):
            return None
        magnitude = abs(sec)
        if magnitude >= 1e17:
            sec /= 1e9
        elif magnitude >= 1e14:
            sec /= 1e6
        elif magnitude >= 1e11:
            sec /= 1e3
        return sec
    else:
        text = str(value).strip()
        if not text:
            return None
        try:
            return _epoch_seconds(float(text))
        except ValueError:
            pass
        normalized = text.replace(" IST", "").strip()
        try:
            dt = datetime.fromisoformat(normalized[:-1] + "+00:00" if normalized.endswith("Z")
                                        else normalized)
        except ValueError:
            import pandas as pd

            try:
                parsed = pd.Timestamp(normalized)
            except (ValueError, TypeError):
                return None
            if pd.isna(parsed):
                return None
            dt = parsed.to_pydatetime()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    try:
        return dt.timestamp()
    except (OverflowError, OSError, ValueError):
        return None


def _now_epoch(now_fn: Callable[[], Any] | None = None) -> float:
    value = now_fn() if now_fn is not None else time.time()
    parsed = _epoch_seconds(value)
    if parsed is None:
        raise ValueError("now_fn returned an invalid timestamp")
    return parsed


def _exit_value(position: Mapping[str, Any]) -> Any:
    if position.get("exit_t") is not None:
        return position.get("exit_t")
    premium = position.get("premium")
    if not isinstance(premium, Mapping):
        return None
    exit_leg = premium.get("exit")
    if not isinstance(exit_leg, Mapping):
        return None
    for key in ("exit_t", "ts_ist", "ts", "timestamp"):
        if exit_leg.get(key) is not None:
            return exit_leg.get(key)
    return None


def _position_is_active(
    position: Mapping[str, Any],
    now_epoch: float,
    warning_counts: dict[str, int] | None = None,
) -> bool:
    if str(position.get("status", "")).upper() != "LIVE":
        _count_warning(warning_counts, "closed_position")
        return False
    raw_exit = _exit_value(position)
    if raw_exit is None:
        return True
    exit_epoch = _epoch_seconds(raw_exit)
    if exit_epoch is None:
        _count_warning(warning_counts, "invalid_exit_t")
        return False
    if exit_epoch <= now_epoch:
        _count_warning(warning_counts, "closed_position")
        return False
    return True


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


def load_live_positions(
    signals_path: str | Path,
    *,
    now_fn: Callable[[], Any] | None = None,
    warning_counts: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """Load currently LIVE rows; an elapsed or invalid exit fails closed."""
    counts = warning_counts if warning_counts is not None else _new_warning_counts()
    before = dict(counts)
    now_epoch = _now_epoch(now_fn)
    raw = json.loads(Path(signals_path).read_text(encoding="utf-8"))
    signals = raw.get("signals", []) if isinstance(raw, Mapping) else raw
    positions: list[dict[str, Any]] = []
    seen: set[str] = set()
    if not isinstance(signals, list):
        _count_warning(counts, "invalid_position")
        _log_warning_counts({code: counts.get(code, 0) - before.get(code, 0)
                             for code in WARNING_CODES})
        return positions
    for sig in signals:
        if not isinstance(sig, Mapping):
            _count_warning(counts, "invalid_position")
            continue
        if not _position_is_active(sig, now_epoch, counts):
            continue
        if any(sig.get(field) is None or not str(sig.get(field)).strip()
               for field in ("symbol", "tf", "kind", "t_breakout")):
            _count_warning(counts, "invalid_position")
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
            _count_warning(counts, "invalid_position")
            continue
        pos = {
            "status": "LIVE",
            "exit_t": _exit_value(sig),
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
            _count_warning(counts, "duplicate_position")
            continue
        seen.add(pos["key"])
        positions.append(pos)
    _log_warning_counts({code: counts.get(code, 0) - before.get(code, 0)
                         for code in WARNING_CODES})
    return positions


def _validated_tick(
    position: Mapping[str, Any],
    tick_ltp: Any,
    *,
    instrument_key: str | None,
    ts_ist: Any,
    now_epoch: float,
    warning_counts: dict[str, int] | None,
) -> tuple[float, float] | None:
    tick_ik = None
    raw_ts = ts_ist
    if isinstance(tick_ltp, Mapping):
        tick_ik = tick_ltp.get("instrument_key")
        ltp = _num(tick_ltp.get("ltp"))
        if raw_ts is None:
            for key in ("tick_ts", "ts_ist", "ltt", "ts", "timestamp"):
                if tick_ltp.get(key) is not None:
                    raw_ts = tick_ltp.get(key)
                    break
    else:
        ltp = _num(tick_ltp)

    instrument_keys = {
        str(value) for value in (position.get("instrument_key"), instrument_key, tick_ik)
        if value is not None
    }
    if len(instrument_keys) > 1:
        _count_warning(warning_counts, "instrument_key_mismatch")
        return None
    if ltp is None or ltp <= 0:
        _count_warning(warning_counts, "invalid_ltp")
        return None

    tick_epoch = now_epoch if raw_ts is None else _epoch_seconds(raw_ts)
    if tick_epoch is None:
        _count_warning(warning_counts, "invalid_timestamp")
        return None
    if abs(tick_epoch - now_epoch) > MAX_TICK_SKEW_SECONDS:
        _count_warning(warning_counts, "stale_tick")
        return None
    return ltp, tick_epoch


def compute_tick_pnl(
    position: Mapping[str, Any],
    tick_ltp: Any,
    cost_fn: Callable[[float, float, float], Mapping[str, Any]] | None = None,
    *,
    instrument_key: str | None = None,
    ts_ist: Any = None,
    now_fn: Callable[[], Any] | None = None,
    warning_counts: dict[str, int] | None = None,
    previous_tick_ts: Any = None,
) -> dict[str, Any] | None:
    """Mark-to-market LTP P&L estimate; ``None`` on closed/stale/invalid input."""
    now_epoch = _now_epoch(now_fn)
    if not _position_is_active(position, now_epoch, warning_counts):
        return None
    validated = _validated_tick(
        position, tick_ltp, instrument_key=instrument_key, ts_ist=ts_ist,
        now_epoch=now_epoch, warning_counts=warning_counts,
    )
    if validated is None:
        return None
    ltp, tick_epoch = validated
    if previous_tick_ts is not None:
        previous_epoch = _epoch_seconds(previous_tick_ts)
        if previous_epoch is not None and tick_epoch < previous_epoch:
            _count_warning(warning_counts, "out_of_order_tick")
            return None

    entry_ask = _num(position.get("entry_ask"))
    lot = _num(position.get("lot"))
    if entry_ask is None or entry_ask <= 0 or lot is None or lot <= 0:
        _count_warning(warning_counts, "invalid_position")
        return None
    try:
        cost_result = (cost_fn(entry_ask, ltp, lot) if cost_fn is not None
                       else _option_costs_for_position(position, entry_ask, ltp, lot))
        costs = _num(cost_result["total_costs"])
    except Exception as exc:
        _count_warning(warning_counts, "cost_calculation_failed")
        logger.warning("cost calculation failed (%s)", _safe_err(exc))
        return None
    if costs is None:
        _count_warning(warning_counts, "cost_calculation_failed")
        return None

    gross = round((ltp - entry_ask) * lot, 2)
    costs = round(costs, 2)
    net = round(gross - costs, 2)
    margin = _num(position.get("margin_used_rs"))
    if margin is None or margin <= 0:
        margin = entry_ask * lot
    roi = round(net / margin * 100, 2) if margin > 0 else None
    if (not all(math.isfinite(value) for value in (gross, costs, net))
            or (roi is not None and not math.isfinite(roi))):
        _count_warning(warning_counts, "invalid_position")
        return None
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
        "ts_ist": _ist_human(tick_epoch),
        "tick_ts": tick_epoch,
        "source": SOURCE,
    }


def write_ticks(
    out_path: str | Path,
    positions: list[Mapping[str, Any]],
    tick_map: Mapping[str, Any],
    *,
    cost_fn: Callable[[float, float, float], Mapping[str, Any]] | None = None,
    now_fn: Callable[[], Any] | None = None,
    max_bytes: int = MAX_BYTES,
    dry_run: bool = False,
    warning_counts: dict[str, int] | None = None,
) -> dict[str, Any]:
    """Build an active-only bounded snapshot and atomically replace the file."""
    counts = warning_counts if warning_counts is not None else _new_warning_counts()
    before = dict(counts)
    now_epoch = _now_epoch(now_fn)
    budget = min(int(max_bytes), MAX_BYTES)
    if budget <= 0:
        raise ValueError("max_bytes must be positive")
    path = Path(out_path)

    active: dict[str, Mapping[str, Any]] = {}
    for pos in positions:
        if not _position_is_active(pos, now_epoch, counts):
            continue
        try:
            key = str(pos.get("key") or position_key(pos))
        except (KeyError, TypeError):
            _count_warning(counts, "invalid_position")
            continue
        if key in active:
            _count_warning(counts, "duplicate_position")
            continue
        active[key] = pos

    rows: dict[str, dict[str, Any]] = {}
    if path.exists():
        try:
            previous_payload = json.loads(path.read_text(encoding="utf-8"))
            previous_rows = (previous_payload.get("positions", {})
                             if isinstance(previous_payload, Mapping) else {})
            if not isinstance(previous_rows, Mapping):
                raise ValueError("invalid positions")
            for key, previous in previous_rows.items():
                key = str(key)
                if key not in active:
                    _count_warning(counts, "inactive_position")
                    continue
                if not isinstance(previous, Mapping):
                    _count_warning(counts, "invalid_existing_row")
                    continue
                tick_epoch = _epoch_seconds(previous.get("tick_ts"))
                if tick_epoch is None:
                    tick_epoch = _epoch_seconds(previous.get("ts_ist"))
                if tick_epoch is None:
                    _count_warning(counts, "invalid_existing_row")
                    continue
                if abs(tick_epoch - now_epoch) > MAX_TICK_SKEW_SECONDS:
                    _count_warning(counts, "stale_tick")
                    continue
                row = {field: previous[field] for field in ROW_FIELDS if field in previous}
                row["tick_ts"] = tick_epoch
                rows[key] = row
        except (OSError, ValueError, TypeError):
            _count_warning(counts, "invalid_existing_row")

    for key, pos in active.items():
        ik = pos.get("instrument_key")
        if ik is None or str(ik) not in tick_map:
            continue
        previous = rows.get(key)
        row = compute_tick_pnl(
            pos, tick_map[str(ik)], cost_fn,
            instrument_key=str(ik),
            now_fn=lambda: now_epoch,
            warning_counts=counts,
            previous_tick_ts=previous.get("tick_ts") if previous else None,
        )
        if row is not None:
            rows[key] = row

    payload: dict[str, Any] = {
        "generated_at_ist": _ist_human(now_epoch),
        "source": SOURCE,
        "label": LABEL,
        "positions": rows,
        "warnings": _compact_warning_counts(counts),
    }

    def encode() -> bytes:
        payload["positions"] = rows
        payload["warnings"] = _compact_warning_counts(counts)
        return json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")

    encoded = encode()
    ordered_keys = sorted(rows, key=lambda key: (rows[key]["tick_ts"], key))
    pruned = 0
    while len(encoded) >= budget and rows:
        del rows[ordered_keys[pruned]]
        pruned += 1
        _count_warning(counts, "pruned_position")
        encoded = encode()
    if len(encoded) >= budget:
        raise ValueError(f"max_bytes={budget} is too small for an empty tick snapshot")
    if pruned:
        rows = {key: rows[key] for key in ordered_keys[pruned:]}
        encoded = encode()

    _log_warning_counts({code: counts.get(code, 0) - before.get(code, 0)
                         for code in WARNING_CODES})
    if not dry_run:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.parent / f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
        try:
            with tmp.open("wb") as handle:
                handle.write(encoded)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, path)
        finally:
            if tmp.exists():
                tmp.unlink(missing_ok=True)
    return payload


def _parse_ws_frame(
    data: Any,
    *,
    warning_counts: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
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
        inner_ik = ltpc.get("instrument_key") or feed.get("instrument_key")
        if inner_ik is not None and str(inner_ik) != str(ik):
            _count_warning(warning_counts, "instrument_key_mismatch")
            continue
        ltp = _num(ltpc.get("ltp"))
        if ltp is None or ltp <= 0:
            _count_warning(warning_counts, "invalid_ltp")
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
    now_fn: Callable[[], Any] | None = None,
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
    received_epoch = _now_epoch(now_fn)
    out: dict[str, Any] = {}
    for ik in keys:
        feed = data.get(ik)
        if not isinstance(feed, Mapping):
            continue
        ltpc = feed.get("ltpc") if isinstance(feed.get("ltpc"), Mapping) else feed
        ltp = _num(ltpc.get("ltp"))
        if ltp is not None and ltp > 0:
            ts = next((ltpc.get(key) for key in ("ltt", "ts", "timestamp")
                       if ltpc.get(key) is not None), received_epoch)
            out[ik] = {"instrument_key": ik, "ltp": ltp, "ts": ts}
    return out


class TickPnlLoop:
    """Owns one ltpc socket, bounded tick queue, throttled writer, reconnect backoff."""

    def __init__(
        self,
        *,
        signals_path: str | Path = DEFAULT_SIGNALS,
        out_path: str | Path = DEFAULT_OUT,
        cost_fn: Callable[[float, float, float], Mapping[str, Any]] | None = None,
        stop_event: threading.Event | None = None,
        write_interval: float = MIN_WRITE_INTERVAL,
        token_provider: Callable[[], str] = get_upstox_token,
        streamer_factory: Callable[..., Any] = _make_streamer,
        monotonic_fn: Callable[[], float] | None = None,
        now_fn: Callable[[], Any] | None = None,
        dry_run: bool = False,
    ) -> None:
        self.signals_path = Path(signals_path)
        self.out_path = Path(out_path)
        self.cost_fn = cost_fn
        interval = float(write_interval)
        self.write_interval = (max(MIN_WRITE_INTERVAL, interval)
                               if math.isfinite(interval) else MIN_WRITE_INTERVAL)
        self._token_provider = token_provider
        self._streamer_factory = streamer_factory
        self._monotonic = monotonic_fn or time.monotonic
        self._now_fn = now_fn
        self.dry_run = dry_run
        self._stop = stop_event or threading.Event()
        self._disconnected = threading.Event()
        self._queue: queue.Queue = queue.Queue(maxsize=QUEUE_MAXSIZE)
        self._lock = threading.Lock()
        self._streamer: Any = None
        self._streamer_keys: list[str] | None = None
        self._positions: list[dict[str, Any]] = []
        self._tick_map: dict[str, dict[str, Any]] = {}
        self._warning_counts = _new_warning_counts()
        self._last_write: float | None = None
        self._thread = threading.Thread(target=self._run, name="tick-pnl-ws", daemon=True)

    def refresh_positions(self) -> list[dict[str, Any]]:
        try:
            positions = load_live_positions(
                self.signals_path, now_fn=self._now_fn,
                warning_counts=self._warning_counts,
            )
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            logger.warning("signals read failed (%s); failing closed", _safe_err(exc))
            positions = []
        with self._lock:
            self._positions = positions
            active = {str(p["instrument_key"]) for p in positions}
            self._tick_map = {k: v for k, v in self._tick_map.items() if k in active}
            if (self._streamer is not None and self._streamer_keys is not None
                    and active != set(self._streamer_keys)):
                self._disconnected.set()
        return positions

    def subscribed_keys(self) -> list[str]:
        with self._lock:
            return list(dict.fromkeys(str(p["instrument_key"]) for p in self._positions))

    def _drop_streamer(self) -> None:
        with self._lock:
            streamer, self._streamer = self._streamer, None
            self._streamer_keys = None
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
        for tick in _parse_ws_frame(data, warning_counts=self._warning_counts):
            if tick["instrument_key"] not in active:
                _count_warning(self._warning_counts, "inactive_tick")
                continue
            try:
                if self._queue.full():
                    self._queue.get_nowait()
                self._queue.put_nowait(tick)
            except queue.Empty:
                pass
            except queue.Full:
                pass

    def _store_tick(self, tick: Mapping[str, Any]) -> bool:
        ik = str(tick.get("instrument_key", ""))
        with self._lock:
            candidates = [p for p in self._positions
                          if str(p.get("instrument_key")) == ik]
            if not candidates:
                _count_warning(self._warning_counts, "inactive_tick")
                return False
            now_epoch = _now_epoch(self._now_fn)
            position = next((p for p in candidates
                             if _position_is_active(p, now_epoch, self._warning_counts)), None)
            if position is None:
                return False
            validated = _validated_tick(
                position, tick, instrument_key=ik, ts_ist=None,
                now_epoch=now_epoch, warning_counts=self._warning_counts,
            )
            if validated is None:
                return False
            ltp, tick_epoch = validated
            previous = self._tick_map.get(ik)
            previous_epoch = None
            if previous is not None:
                for key in ("tick_ts", "ts_ist", "ltt", "ts", "timestamp"):
                    if previous.get(key) is not None:
                        previous_epoch = _epoch_seconds(previous.get(key))
                        break
            if previous_epoch is not None and tick_epoch < previous_epoch:
                _count_warning(self._warning_counts, "out_of_order_tick")
                return False
            normalized = dict(tick)
            normalized.update(instrument_key=ik, ltp=ltp, tick_ts=tick_epoch)
            self._tick_map[ik] = normalized
            return True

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
                    self._streamer_keys = list(keys)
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
        now = self._monotonic()
        with self._lock:
            if (self._last_write is not None
                    and now - self._last_write < self.write_interval):
                return None
            payload = write_ticks(
                self.out_path,
                list(self._positions),
                dict(self._tick_map),
                cost_fn=self.cost_fn,
                now_fn=self._now_fn,
                dry_run=self.dry_run,
                warning_counts=self._warning_counts,
            )
            self._last_write = now
            return payload

    def run(self) -> None:
        self.refresh_positions()
        if not self._thread.is_alive():
            self._thread.start()
        last_refresh = self._monotonic()
        try:
            while not self._stop.is_set():
                if self._monotonic() - last_refresh >= POSITION_REFRESH_INTERVAL:
                    self.refresh_positions()
                    last_refresh = self._monotonic()
                    if self.out_path.exists():
                        self._maybe_write()
                try:
                    tick = self._queue.get(timeout=min(0.25, self.write_interval))
                except queue.Empty:
                    continue
                self._store_tick(tick)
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


def main(
    argv: list[str] | None = None,
    *,
    now_fn: Callable[[], Any] | None = None,
) -> int:
    parser = argparse.ArgumentParser(
        description="Write LTP mark-to-market P&L ticks for LIVE W/M option rows (no orders)."
    )
    parser.add_argument("--once", action="store_true",
                        help="write one snapshot from load_once_ticks() and exit")
    parser.add_argument("--once-ticks", type=Path, default=None,
                        help="JSON file mapping instrument_key -> ltp (or tick dict) for --once")
    parser.add_argument("--signals", type=Path, default=DEFAULT_SIGNALS)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--dry-run", action="store_true",
                        help="compute snapshots without writing; combine with --once for one shot")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    warning_counts = _new_warning_counts()
    positions = load_live_positions(
        args.signals, now_fn=now_fn, warning_counts=warning_counts,
    )
    if args.once:
        tick_map = load_once_ticks(
            positions, ticks_path=args.once_ticks, now_fn=now_fn,
        )
        payload = write_ticks(
            args.out, positions, tick_map, now_fn=now_fn,
            dry_run=args.dry_run, warning_counts=warning_counts,
        )
        if args.dry_run:
            logger.info("dry-run computed %d tick LTP P&L rows; no file written",
                        len(payload["positions"]))
        else:
            logger.info("wrote %d tick LTP P&L rows -> %s",
                        len(payload["positions"]), args.out)
        return 0

    loop = TickPnlLoop(
        signals_path=args.signals, out_path=args.out,
        now_fn=now_fn, dry_run=args.dry_run,
    )

    def _on_sigterm(_signum, _frame):
        loop._stop.set()

    signal.signal(signal.SIGTERM, _on_sigterm)
    try:
        signal.signal(signal.SIGINT, _on_sigterm)
    except ValueError:
        pass
    loop.run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
