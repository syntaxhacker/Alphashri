"""Nifty report WebSocket push (replaces HTTP polling + SSE).

Endpoints (no prefix, paths are exact):
  - ``/ws/nifty/report`` — full live report on connect, then a re-push every
    1s tick only when the report's ``fetched_at`` changes (the computation is
    5s-cached upstream); otherwise a ``heartbeat`` every 10s. Optional
    ``?tf=1m|5m|15m`` (absent = ``1m``, byte-identical): wider grids serve
    ``intraday``/``candles`` resampled session-anchored from 09:15 IST with
    ``emas`` realigned to the served candles and a top-level ``timeframe``
    echo inside the report payload, mirroring REST ``GET /nifty/live?tf=``;
    an unsupported ``tf`` is rejected with an ``error`` frame + close 1008
    before any compute. An ``aux``
    frame (``{"type": "aux", "tape": ..., "sensex": ...}``) carries the OI
    tape (same shape as ``GET /api/reports/nifty/tape``) and the live
    Sensex block: once on connect, then on change (plus a resend ≥ every
    10s so late joiners converge). A ``tick`` frame
    (``{"type": "tick", "spot": ..., "ts": ..., "change_pct": ...}``)
    carries the live Nifty SPOT price: at most once per second, and only
    when the spot actually changed since the last tick sent to that
    client. The spot comes from ``NIFTY_SPOT_SOURCE`` (default ``v3``): the
    pooled ``nifty_md`` ``ltpc`` feed when set to ``ws`` and live, otherwise
    REST via ``api.options.get_spot_price`` — never a second Upstox
    WebSocket (Upstox allows only ~2 WS connections, already used
    by the paper live stream + orderflow).
  - ``/ws/nifty/bursts`` — snapshot of recent burst events on connect, then
    each live event forwarded; a ``heartbeat`` after 25s of quiet.

Auth: a valid app JWT is required via the ``token`` query param (the same
mechanism the frontend nifty streams already use,
:func:`api.auth.decode_token` + access-type check, mirroring
``get_current_user``). A missing/invalid/non-access token is rejected at
the handshake with HTTP 401 before ``accept()`` — never degraded to
anonymous. Both streams carry per-connection compute (report recomputes
on a 1s loop; bursts subscribes per client) and ``/bursts`` mirrors the
gated REST feed, so neither qualifies as anonymous-public.

Everything is best-effort: per-tick failures send an ``error`` frame and the
loop survives; ``WebSocketDisconnect`` returns cleanly.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

import config
from api.reports_api._time import now_iso as _ist_now_iso, today_str as _ist_today
from api.reports_api import nifty as nifty_report
from api.reports_api import nifty_stream
from api.reports_api.nifty_verdicts import resolve_report_tf

logger = logging.getLogger(__name__)

router = APIRouter()

#: Recompute cadence for /ws/nifty/report (upstream _compute_live is cached).
REPORT_INTERVAL_SEC = 1.0
#: Send a heartbeat when no fresh report was pushed for this long.
REPORT_HEARTBEAT_SEC = 10.0
#: Resend the aux frame at least this often even when unchanged.
AUX_RESEND_SEC = 10.0
#: Quiet period before a heartbeat on /ws/nifty/bursts.
BURST_QUIET_SEC = 25.0
#: Minimum gap between two ``tick`` frames to the same client.
TICK_MIN_INTERVAL_SEC = 1.0
#: REST poll cadence for the shared Nifty SPOT price.
SPOT_POLL_INTERVAL_SEC = 1.0
#: Sleep between market-open checks when the market is closed.
SPOT_CLOSED_SLEEP_SEC = 60.0

#: Active SPOT source, logged once per change (``ws`` or the REST version).
_spot_source_logged: Optional[str] = None

#: Keep the breadth strip (and its history file) warm from the report's own
#: background loop. The endpoint alone only refreshes while a report tab is
#: open, so a desk that never loads the page lost the whole session. The
#: breadth cache is shared, so this adds no quote call inside its 60s window.
BREADTH_KEEPWARM_SEC = 60.0


def _breadth_keepwarm_enabled() -> bool:
    """Breadth keep-warm switch: ``NIFTY_BREADTH_HISTORY=0`` off, off in CI."""
    try:
        if os.getenv("CI_MODE") == "1":
            return False
        return os.getenv("NIFTY_BREADTH_HISTORY", "1") != "0"
    except Exception:
        return False


def _spot_source() -> str:
    """Configured SPOT source (``ws`` | ``v3`` | ``v2``; default ``v3``).

    REST reads go through ``api.options.get_spot_price``, so this poller and
    the direct REST route share one v3 404 negative cache — there is no
    second v3 attempt path here.
    """
    try:
        from api.options import spot_source

        return spot_source()
    except Exception:
        return "v3"


def _log_spot_source(source: str) -> None:
    """Say which source is feeding the 1s tick (once per change)."""
    global _spot_source_logged
    if _spot_source_logged == source:
        return
    _spot_source_logged = source
    if source == "ws":
        logger.info("nifty spot source: ws (nifty_md ltpc)")
    elif source == "v2":
        logger.warning("nifty spot source: v2 (/v2/market-quote/ohlc is deprecated)")
    else:
        logger.info("nifty spot source: %s", source)


def _ws_spot() -> float:
    """Nifty spot from the pooled ``nifty_md`` feed, or ``0.0`` when not live.

    Uses the same module handle the report already reads (``nifty._nifty_md``)
    so the socket is never duplicated — Upstox allows ~2 WS connections and
    both are already spoken for.
    """
    try:
        md = nifty_report._nifty_md()
        if md is None or not bool(md.is_live()):
            return 0.0
        value = (md.snapshot() or {}).get("spot")
        return float(value) if value is not None else 0.0
    except Exception:
        return 0.0


# Shared live SPOT state (REST-polled, read by every /ws/nifty/report client).
_spot_lock = threading.Lock()

#: Last known Nifty SPOT: ``{"spot": float|None, "ts": iso|None,
#: "change_pct": float|None}``. ``change_pct`` is measured vs the first spot
#: seen by the poller (day-open proxy).
_last_spot: dict = {"spot": None, "ts": None, "change_pct": None}

#: First spot observed by the poller; baseline for ``change_pct``.
_day_open: Optional[float] = None

#: IST date the ``_day_open`` baseline belongs to. The poller runs for the
#: life of the process, so without this the baseline survived the overnight
#: gap: on the second trading day ``change_pct`` silently became the change
#: since YESTERDAY's open while the UI labelled it "today".
_day_open_date: Optional[str] = None

#: Handle of the running poller (for idempotent startup); never awaited here.
_spot_tick_task: Optional[asyncio.Task] = None


def latest_spot() -> dict:
    """Return a copy of the last known SPOT (never raises)."""
    try:
        with _spot_lock:
            return dict(_last_spot)
    except Exception:
        return {"spot": None, "ts": None, "change_pct": None}


def _set_spot(spot: float, ts: Optional[str], change_pct: Optional[float]) -> None:
    """Store a fresh SPOT reading (never raises)."""
    try:
        with _spot_lock:
            _last_spot["spot"] = spot
            _last_spot["ts"] = ts
            _last_spot["change_pct"] = change_pct
    except Exception:
        pass


def _reset_spot_state_for_tests() -> None:
    """Reset shared SPOT state (tests only)."""
    global _day_open, _day_open_date
    try:
        with _spot_lock:
            _last_spot["spot"] = None
            _last_spot["ts"] = None
            _last_spot["change_pct"] = None
    except Exception:
        pass
    _day_open = None
    _day_open_date = None


async def nifty_spot_tick_task(interval_sec: float = SPOT_POLL_INTERVAL_SEC) -> None:
    """Poll Nifty SPOT via REST and publish it to :data:`_last_spot`.

    Market-hours gated (sleeps 60s when closed). Never raises: every
    failure keeps the previous value. ``CancelledError`` is re-raised so
    the lifespan shutdown can cancel the task.
    """
    try:
        interval = float(interval_sec)
    except Exception:
        interval = SPOT_POLL_INTERVAL_SEC
    if interval <= 0:
        interval = SPOT_POLL_INTERVAL_SEC
    next_breadth_at = time.monotonic() + BREADTH_KEEPWARM_SEC
    while True:
        try:
            try:
                from trading.utils import is_derivatives_open

                market_open = bool(is_derivatives_open())
            except asyncio.CancelledError:
                raise
            except Exception:
                market_open = True
            if not market_open:
                await asyncio.sleep(SPOT_CLOSED_SLEEP_SEC)
                continue
            spot_value = 0.0
            configured = _spot_source()
            if configured == "ws":
                spot_value = _ws_spot()
                if spot_value > 0:
                    _log_spot_source("ws")
                else:
                    logger.debug(
                        "nifty spot tick: nifty_md is not live; falling back to REST"
                    )
            if spot_value <= 0:
                try:
                    from api.options import get_spot_price

                    data = await get_spot_price("NIFTY")
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    logger.debug("nifty spot tick: poll failed: %s", e)
                    data = None
                if isinstance(data, dict):
                    try:
                        spot_value = float(data.get("spot") or 0)
                    except (TypeError, ValueError):
                        spot_value = 0.0
                    _log_spot_source(str(data.get("source") or configured))
            try:
                spot = spot_value
                if spot > 0:
                    global _day_open, _day_open_date
                    today = _ist_today()
                    if _day_open_date != today:
                        # New IST day: yesterday's baseline is stale, so
                        # the first reading of today becomes the new
                        # baseline (otherwise change_pct would be a
                        # two-day change dressed up as today's).
                        _day_open = None
                        _day_open_date = today
                    if _day_open is None:
                        _day_open = spot
                    try:
                        change_pct = (
                            ((spot - _day_open) / _day_open * 100.0)
                            if _day_open
                            else None
                        )
                    except Exception:
                        change_pct = None
                    _set_spot(spot, _ist_now_iso(), change_pct)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.debug("nifty spot tick: store failed: %s", e)
            if _breadth_keepwarm_enabled() and time.monotonic() >= next_breadth_at:
                next_breadth_at = time.monotonic() + BREADTH_KEEPWARM_SEC
                try:
                    from api.reports_api import breadth as breadth_mod

                    # The quote call is blocking; keep it off the event loop.
                    asyncio.create_task(asyncio.to_thread(breadth_mod.refresh))
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    logger.debug("nifty spot tick: breadth refresh failed: %s", e)
            await asyncio.sleep(interval)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.debug("nifty spot tick loop error: %s", e)
            try:
                await asyncio.sleep(interval)
            except asyncio.CancelledError:
                raise


def start_nifty_spot_tick_task(
    interval_sec: float = SPOT_POLL_INTERVAL_SEC,
) -> asyncio.Task:
    """Start :func:`nifty_spot_tick_task` unless already running (idempotent)."""
    global _spot_tick_task
    try:
        if _spot_tick_task is not None and not _spot_tick_task.done():
            return _spot_tick_task
    except Exception:
        pass
    _spot_tick_task = asyncio.create_task(
        nifty_spot_tick_task(interval_sec=interval_sec)
    )
    return _spot_tick_task


def _require_ws_auth(token: Optional[str]) -> None:
    """Require a valid access JWT, else raise 401 before ``accept()``.

    Raising ``HTTPException(401)`` pre-accept makes Starlette deny the
    upgrade with a real HTTP 401 handshake response. Mirrors the checks in
    ``api.auth.get_current_user`` that are expressible without a DB user
    lookup (signature/expiry via ``decode_token``, plus access type).
    """
    payload = None
    if token:
        try:
            from api.auth import decode_token

            payload = decode_token(token)
        except Exception:
            payload = None
    if not payload or payload.get("type") != "access":
        raise HTTPException(
            status_code=401,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )


async def _resolve_ws_tf(websocket: WebSocket, tf: Optional[str]) -> Optional[str]:
    """Canonical ``?tf=`` grid, or ``None`` after rejecting the socket.

    Mirrors the REST 400 (``resolve_report_tf``) in the file's WS idiom: an
    ``error`` frame, then close 1008 — the same connection-level rejection
    as a bad token, and it happens before any upstream compute.
    """
    try:
        return resolve_report_tf(tf)
    except HTTPException as e:
        try:
            await websocket.send_json(
                {"type": "error", "message": str(e.detail)[:200]}
            )
        except Exception:
            pass
        try:
            await websocket.close(code=1008)
        except Exception:
            pass
        return None


def _build_tape_payload() -> Optional[dict]:
    """Build the aux ``tape`` object (same shape as GET /nifty/tape).

    Returns ``None`` when there is no tape; never raises.
    """
    try:
        date_str = nifty_report._today_str()
    except Exception:
        return None
    try:
        raw = nifty_report.read_tape(date_str)
    except Exception:
        return None
    if not raw:
        return None
    try:
        rows = nifty_report.derive_tape_rows(raw)
    except Exception:
        return None
    try:
        # Same served shape as GET /nifty/tape — an untrimmed aux frame would
        # reintroduce the 2.3 MB payload on the WebSocket path.
        rows = nifty_report._trim_tape_chains(rows)
    except Exception:
        pass
    try:
        baseline_t = rows[0].get("t") if rows else None
    except Exception:
        baseline_t = None
    try:
        interval_sec = int(nifty_report.TAPE_INTERVAL_SEC)
    except Exception:
        interval_sec = 60
    return {
        "date": date_str,
        "interval_sec": interval_sec,
        "baseline_t": baseline_t,
        "rows": rows,
    }


async def _get_sensex_cached() -> Optional[dict]:
    """Return the live Sensex block, honouring the 5s upstream cache.

    Returns ``None`` on failure; never raises.
    """
    try:
        cache = nifty_report._sensex_cache
        ttl = float(nifty_report._LIVE_TTL)
    except Exception:
        cache, ttl = {}, 30.0
    try:
        now = time.time()
        hit = cache.get("default") if isinstance(cache, dict) else None
        if isinstance(hit, dict) and (now - float(hit.get("ts", 0))) < ttl:
            data = hit.get("data")
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    try:
        data = await nifty_report._compute_sensex_live()
    except Exception:
        return None
    try:
        if isinstance(cache, dict):
            cache["default"] = {"ts": time.time(), "data": data}
    except Exception:
        pass
    return data if isinstance(data, dict) else None


def _aux_signature(tape: Optional[dict], sensex: Optional[dict]) -> tuple:
    """Shallow change signature: tape's last row ``t`` + (spot, expiry)."""
    try:
        if isinstance(tape, dict):
            rows = tape.get("rows") or []
            last_t = None
            try:
                if rows:
                    last = rows[-1]
                    last_t = last.get("t") if isinstance(last, dict) else None
            except Exception:
                last_t = None
            tape_sig = (tape.get("date"), last_t, len(rows))
        else:
            tape_sig = (None, None, 0)
    except Exception:
        tape_sig = (None, None, 0)
    try:
        if isinstance(sensex, dict):
            sensex_sig = (sensex.get("spot"), sensex.get("expiry"))
        else:
            sensex_sig = (None, None)
    except Exception:
        sensex_sig = (None, None)
    return (tape_sig, sensex_sig)


@router.websocket("/ws/nifty/report")
async def ws_nifty_report(
    websocket: WebSocket,
    expiry: Optional[str] = None,
    tf: Optional[str] = None,
    token: Optional[str] = None,
):
    _require_ws_auth(token)
    await websocket.accept()
    try:
        canonical_tf = await _resolve_ws_tf(websocket, tf)
        if canonical_tf is None:
            return

        last_fetched: Optional[str] = None
        try:
            # ``_apply_report_tf`` is the REST B15 projection (build_emas_block
            # over the 1m grid): a no-op copy for 1m, resampled candles +
            # aligned emas + ``timeframe`` echo for wider grids.
            report = nifty_report._apply_report_tf(
                await nifty_report.get_live_report(expiry), canonical_tf
            )
            last_fetched = report.get("fetched_at") if isinstance(report, dict) else None
            await websocket.send_json({"type": "report", "data": report})
        except WebSocketDisconnect:
            return
        except Exception as e:
            logger.debug("nifty ws report: initial compute failed: %s", e)
            try:
                await websocket.send_json({"type": "error", "message": str(e)[:200]})
            except WebSocketDisconnect:
                return
            except Exception:
                pass

        # Aux frame (OI tape + Sensex): once immediately on connect.
        last_aux_sig: Optional[tuple] = None
        last_aux_send = time.monotonic()
        try:
            tape = _build_tape_payload()
            try:
                sensex = await _get_sensex_cached()
            except Exception:
                sensex = None
            last_aux_sig = _aux_signature(tape, sensex)
            last_aux_send = time.monotonic()
            await websocket.send_json({"type": "aux", "tape": tape, "sensex": sensex})
        except WebSocketDisconnect:
            return
        except Exception as e:
            logger.debug("nifty ws report: initial aux failed: %s", e)

        last_heartbeat = time.monotonic()
        last_tick_spot: Optional[float] = None
        last_tick_send = 0.0
        while True:
            try:
                await asyncio.sleep(REPORT_INTERVAL_SEC)
                try:
                    report = nifty_report._apply_report_tf(
                        await nifty_report.get_live_report(expiry), canonical_tf
                    )
                except Exception as e:
                    logger.debug("nifty ws report: recompute failed: %s", e)
                    try:
                        await websocket.send_json({"type": "error", "message": str(e)[:200]})
                    except WebSocketDisconnect:
                        return
                    except Exception:
                        pass
                    continue
                fetched = report.get("fetched_at") if isinstance(report, dict) else None
                if fetched != last_fetched:
                    last_fetched = fetched
                    last_heartbeat = time.monotonic()
                    await websocket.send_json({"type": "report", "data": report})
                elif time.monotonic() - last_heartbeat >= REPORT_HEARTBEAT_SEC:
                    last_heartbeat = time.monotonic()
                    await websocket.send_json({"type": "heartbeat", "ts": _ist_now_iso()})
                # Aux refresh on the same tick: resend only on change,
                # plus a periodic resend so late joiners converge.
                try:
                    tape = _build_tape_payload()
                    try:
                        sensex = await _get_sensex_cached()
                    except Exception:
                        sensex = None
                    sig = _aux_signature(tape, sensex)
                    now_m = time.monotonic()
                    if sig != last_aux_sig or (now_m - last_aux_send) >= AUX_RESEND_SEC:
                        last_aux_sig = sig
                        last_aux_send = now_m
                        await websocket.send_json(
                            {"type": "aux", "tape": tape, "sensex": sensex}
                        )
                except WebSocketDisconnect:
                    return
                except Exception as e:
                    logger.debug("nifty ws report: aux refresh failed: %s", e)
                # Live SPOT tick: at most once per second, only on change.
                # Never breaks the report/aux/heartbeat flow above.
                try:
                    snap = latest_spot()
                    spot = snap.get("spot") if isinstance(snap, dict) else None
                    # Prefer the WS snapshot's spot when nifty_md is live
                    # (guarded: a missing/empty module keeps the REST value).
                    try:
                        md = nifty_report._nifty_md()
                        if md is not None and bool(md.is_live()):
                            ws_spot = (md.snapshot() or {}).get("spot")
                            ws_spot = float(ws_spot) if ws_spot is not None else 0.0
                            if ws_spot > 0:
                                spot = ws_spot
                    except Exception:
                        pass
                    now_m = time.monotonic()
                    if (
                        spot is not None
                        and spot != last_tick_spot
                        and (now_m - last_tick_send) >= TICK_MIN_INTERVAL_SEC
                    ):
                        last_tick_spot = spot
                        last_tick_send = now_m
                        await websocket.send_json(
                            {
                                "type": "tick",
                                "spot": spot,
                                "ts": snap.get("ts"),
                                "change_pct": snap.get("change_pct"),
                            }
                        )
                except WebSocketDisconnect:
                    return
                except Exception as e:
                    logger.debug("nifty ws report: tick push failed: %s", e)
            except WebSocketDisconnect:
                return
            except Exception as e:
                logger.debug("nifty ws report loop error: %s", e)
    except WebSocketDisconnect:
        return
    except Exception as e:
        logger.debug("nifty ws report fatal: %s", e)
        return


@router.websocket("/ws/nifty/bursts")
async def ws_nifty_bursts(
    websocket: WebSocket,
    token: Optional[str] = None,
):
    _require_ws_auth(token)
    await websocket.accept()
    try:
        queue = nifty_stream.subscribe()
        try:
            await websocket.send_json(
                {"type": "snapshot", "data": nifty_stream.recent_events(limit=20)}
            )
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=BURST_QUIET_SEC)
                    await websocket.send_json({"type": "burst", "data": event})
                except asyncio.TimeoutError:
                    await websocket.send_json({"type": "heartbeat"})
        except WebSocketDisconnect:
            return
        except Exception as e:
            logger.debug("nifty ws bursts loop error: %s", e)
            return
        finally:
            try:
                nifty_stream.unsubscribe(queue)
            except Exception:
                pass
    except WebSocketDisconnect:
        return
    except Exception as e:
        logger.debug("nifty ws bursts fatal: %s", e)
        return
