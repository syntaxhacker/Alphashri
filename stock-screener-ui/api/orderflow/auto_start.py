"""Automatic market-hours startup/close for the V1 order-flow recorder.

A background task started from the FastAPI lifespan (skipped in ``CI_MODE``)
keeps today's NIFTY session in step with the market:

* market open + recorder idle → start ``get_recorder()`` (default underlying
  NIFTY, feed fyers) via ``asyncio.to_thread`` so the blocking ``start()``
  never stalls the event loop;
* market closed + recorder running because *this task* auto-started it today
  → stop it so the day file is finalized;
* recorder left running overnight (``status.date`` is not today) → stop and
  start today's session;
* ``RecorderUnavailable`` (token expired/missing/contract unavailable) is
  logged once per 5 minutes and retried; the task never crashes;
* recorder running but no tick for ``ORDERFLOW_STALE_TICK_SEC`` seconds during
  market hours → stop and start a fresh socket. A dead SDK socket can report
  ``running: true`` while ``last_tick`` is frozen (Fyers "Connection to remote
  host was lost"), and its own ``reconnect=True`` does not always recover.

Env overrides
-------------
``ORDERFLOW_AUTOSTART_UNDERLYING``   underlying to record (default ``NIFTY``)
``ORDERFLOW_AUTOSTART_FEED``        feed to use (default ``fyers``)
``ORDERFLOW_AUTOSTART_ENABLED``     set ``0``/``false``/``no`` to disable
``ORDERFLOW_STALE_TICK_SEC``        no-tick reconnect threshold (default ``90``)
``ARMING_PERSIST_ENABLED``          set ``0``/``false``/``no`` to disable the
                                    intraday arming-event writer (default on)

Manual-stop guard
-----------------
``POST /api/orderflow/stop`` (wired in ``api.orderflow.router``) marks a
module-level ``manual_stop_date`` for today; the task does not restart the
recorder that day after a manual Stop. A successful explicit
``POST /api/orderflow/start`` clears the marker. The marker resets when the
date changes and on API restart.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Any, Optional

import config
from api.orderflow.recorder import (
    OrderFlowRecorder,
    RecorderUnavailable,
    get_recorder,
)

logger = logging.getLogger("orderflow.autostart")

POLL_SEC = 60
_UNAVAILABLE_LOG_SEC = 5 * 60  # log RecorderUnavailable once per 5 minutes


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


STALE_TICK_SEC = _env_int("ORDERFLOW_STALE_TICK_SEC", 90)
UNDERLYING = os.getenv("ORDERFLOW_AUTOSTART_UNDERLYING", "NIFTY").strip().upper() or "NIFTY"
FEED = os.getenv("ORDERFLOW_AUTOSTART_FEED", "fyers").strip().lower() or "fyers"
ENABLED = os.getenv("ORDERFLOW_AUTOSTART_ENABLED", "1").lower() not in ("0", "false", "no")
ARMING_PERSIST_ENABLED = os.getenv("ARMING_PERSIST_ENABLED", "1").lower() not in (
    "0", "false", "no")

#: Today's ISO date when a manual Stop was applied; blocks auto-restart today.
manual_stop_date: Optional[str] = None
#: Today's ISO date when *this task* auto-started the recorder; gates the
#: close-time stop so a manually-started recorder is never stopped by the task.
auto_started_date: Optional[str] = None
#: Today's ISO date for which the EOD arming backfill already ran.
backfilled_date: Optional[str] = None
#: ``(date, chain10s mtime_ns)`` of the last successful intraday arming write.
_arming_persist_mtime: Optional[tuple[str, int]] = None
_last_unavailable_log: Optional[float] = None
_last_backfill_log: Optional[float] = None
_last_arming_persist_log: Optional[float] = None
#: Injectable EOD backfill hook (defaults to None; production uses _run_eod_backfill).
_backfill_today: Optional[Any] = None
backfill_today: Optional[Any] = None
_eod_backfill: Optional[Any] = None
eod_backfill: Optional[Any] = None
backfill_fn: Optional[Any] = None
BACKFILL_FN: Optional[Any] = None
#: Injectable intraday arming-persist hook (production uses _persist_today_arming).
_arming_persist_today: Optional[Any] = None
arming_persist_today: Optional[Any] = None
arming_persist_fn: Optional[Any] = None
ARMING_PERSIST_FN: Optional[Any] = None


def _today() -> str:
    return datetime.now(config.IST).date().isoformat()


def _retire_stale_markers(today: str) -> None:
    """Date changed: a manual stop or an auto-start belongs to an old day."""
    global manual_stop_date, auto_started_date, backfilled_date, _last_backfill_log
    global _arming_persist_mtime, _last_arming_persist_log
    if manual_stop_date is not None and manual_stop_date != today:
        manual_stop_date = None
    if auto_started_date is not None and auto_started_date != today:
        auto_started_date = None
    if backfilled_date is not None and backfilled_date != today:
        backfilled_date = None
        _last_backfill_log = None
    if _arming_persist_mtime is not None and _arming_persist_mtime[0] != today:
        _arming_persist_mtime = None
        _last_arming_persist_log = None


def mark_manual_stop(today: Optional[str] = None) -> None:
    """Called by ``POST /api/orderflow/stop``: no auto-restart today."""
    global manual_stop_date
    manual_stop_date = today or _today()


def clear_manual_stop() -> None:
    """Called by ``POST /api/orderflow/start`` on success: user chose to start."""
    global manual_stop_date
    manual_stop_date = None


def is_manually_stopped(today: str) -> bool:
    return manual_stop_date == today


def mark_auto_started(today: str) -> None:
    global auto_started_date
    auto_started_date = today


def clear_auto_started() -> None:
    global auto_started_date
    auto_started_date = None


def _log_unavailable_once(exc: RecorderUnavailable) -> None:
    global _last_unavailable_log
    now = time.monotonic()
    if _last_unavailable_log is None or now - _last_unavailable_log >= _UNAVAILABLE_LOG_SEC:
        _last_unavailable_log = now
        logger.warning("order flow autostart: recorder unavailable — retrying: %s", exc)


def _is_market_open() -> bool:
    try:
        from trading.utils import is_market_open

        return bool(is_market_open())
    except Exception:  # noqa: BLE001 - the poll must never raise
        return False


def _log_backfill_error_once(exc: BaseException) -> None:
    global _last_backfill_log
    now = time.monotonic()
    if _last_backfill_log is None or now - _last_backfill_log >= _UNAVAILABLE_LOG_SEC:
        _last_backfill_log = now
        logger.exception("order flow autostart: EOD arming backfill failed: %s", exc)


def _resolve_backfill(backfill: Any = None) -> Optional[Any]:
    """Resolve the injectable EOD backfill hook (None when unavailable)."""
    if callable(backfill):
        return backfill
    for name in ("_backfill_today", "backfill_today", "_eod_backfill",
                 "eod_backfill", "backfill_fn", "BACKFILL_FN"):
        candidate = globals().get(name)
        if callable(candidate):
            return candidate
    return None


def _resolve_arming_persist(hook: Any = None) -> Optional[Any]:
    """Resolve the injectable intraday arming writer (None when unavailable)."""
    if callable(hook):
        return hook
    for name in ("_arming_persist_today", "arming_persist_today",
                 "arming_persist_fn", "ARMING_PERSIST_FN"):
        candidate = globals().get(name)
        if callable(candidate):
            return candidate
    return None


def _arming_chain_mtime(date_str: str) -> Optional[int]:
    """``mtime_ns`` of the day's chain10s file, or ``None`` before it exists."""
    try:
        from api.reports_api import nifty_arming
    except Exception:  # noqa: BLE001 - a bad import must not crash the poll
        return None
    path = nifty_arming.DATA_ROOT / "nifty_chain10s" / f"{date_str}.jsonl"
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


def _resolve_arming_mtime(mtime: Any = None) -> Any:
    """Resolve the injectable chain-mtime reader."""
    if callable(mtime):
        return mtime
    return _arming_chain_mtime


def _log_arming_persist_error_once(exc: BaseException) -> None:
    global _last_arming_persist_log
    now = time.monotonic()
    if (_last_arming_persist_log is None
            or now - _last_arming_persist_log >= _UNAVAILABLE_LOG_SEC):
        _last_arming_persist_log = now
        logger.exception("order flow autostart: intraday arming persist failed: %s", exc)


def _persist_today_arming(date_str: str) -> Optional[int]:
    """Recompute + write today's arming events (used during market hours).

    ``None`` means nothing was computed (tape/chain not recorded yet); an
    ``int`` (including ``0``) means the day was computed.
    """
    from api.reports_api import nifty_arming

    return nifty_arming.persist_arming_for_date(date_str)


def _run_eod_backfill(date_str: str) -> bool:
    """Write today's historical arming events after the close.

    Returns ``True`` when a file was written (or there was nothing to do
    because the data is genuinely absent — in which case it returns ``False``
    so the caller retries on the next poll). Never raises on missing data;
    raises on a real compute/write failure so the task can retry.
    """
    try:
        from api.reports_api import nifty_arming
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"nifty_arming import failed: {exc}") from exc

    chain_path = nifty_arming.DATA_ROOT / "nifty_chain10s" / f"{date_str}.jsonl"
    tape_path = nifty_arming.DATA_ROOT / "nifty_tape" / f"{date_str}.jsonl"
    report_path = nifty_arming.REPORT_DIR / f"{date_str}.json"
    if not (chain_path.exists() and tape_path.exists() and report_path.exists()):
        logger.debug(
            "order flow autostart: arming backfill skipped, no recorded data for %s",
            date_str,
        )
        return False

    points = nifty_arming.points_for_date(date_str)
    if not points:
        return False
    tape = nifty_arming.load_tape(date_str)
    regime = nifty_arming.read_regime(date_str)
    # Combined up+down, sorted as in persist_arming_for_date: an up-only
    # overwrite here would truncate downside events the intraday writer
    # already persisted during the session.
    events = nifty_arming.arming_events(points, tape, regime) \
        + nifty_arming.arming_events_down(points, tape, regime)
    events.sort(key=lambda event: (str(event.get("t") or ""), str(event.get("side") or "up")))
    errors = nifty_arming.validate_events(events, date_str)
    if errors:
        raise RuntimeError(f"arming backfill validation failed: {errors}")
    nifty_arming.write_events(date_str, events)
    logger.info(
        "order flow autostart: arming backfill wrote %d events for %s",
        len(events), date_str,
    )
    return True


def _parse_ts(raw: Any) -> Optional[datetime]:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=config.IST)
    return parsed


def _is_stale_tick(
    status: dict[str, Any], now: datetime, threshold: Optional[int] = None
) -> bool:
    """No tick for longer than the threshold (falling back to ``started_at``).

    A frozen ``last_tick`` while ``running`` is true means the socket is up but
    dead; the SDK's own reconnect has not recovered it. Unparseable or absent
    references are treated as "not stale" so a malformed status never triggers
    a restart loop.
    """
    limit = STALE_TICK_SEC if threshold is None else threshold
    reference = _parse_ts(status.get("last_tick")) or _parse_ts(status.get("started_at"))
    if reference is None:
        return False
    return (now - reference).total_seconds() > limit


def _start_recorder(recorder: OrderFlowRecorder, today: str, actions: list[str]) -> None:
    """Attempt a start, recording the outcome; never raises."""
    try:
        recorder.start(underlying=UNDERLYING, feed=FEED)
    except RecorderUnavailable as exc:
        _log_unavailable_once(exc)
        actions.append("retry")
    except Exception:  # noqa: BLE001 - never crash the task on a bad start
        logger.exception("order flow autostart: start failed")
        actions.append("retry")
    else:
        mark_auto_started(today)
        actions.append("start")


def decide(
    recorder: OrderFlowRecorder,
    *,
    is_open: bool,
    today: str,
    now: Optional[datetime] = None,
    backfill: Any = None,
    arming_persist: Any = None,
    arming_mtime: Any = None,
) -> list[str]:
    """One poll's stop/start decision.

    Pure in its inputs apart from the module-level stop/start markers; the
    blocking ``recorder.start()``/``stop()`` calls are made synchronously so
    the async task can ship them to ``asyncio.to_thread``. Returns the actions
    taken (for tests). ``now`` is injectable so the stale-tick branch is
    deterministic; ``arming_mtime`` is injectable so the intraday persist
    throttle is deterministic.
    """
    global backfilled_date, _arming_persist_mtime
    _retire_stale_markers(today)
    clock = now or datetime.now(config.IST)
    actions: list[str] = []
    status = recorder.status()
    running = bool(status.get("running"))
    status_date = status.get("date")

    if is_open:
        if running and status_date != today:
            # Left running overnight (API never restarted): finalize
            # yesterday's session file, then start today's.
            try:
                recorder.stop()
            except Exception:  # noqa: BLE001 - a failed stop must not block today
                logger.exception("order flow autostart: stop at date roll failed")
            running = False
            clear_auto_started()
            actions.append("stop")
        if running and _is_stale_tick(status, clock):
            # Socket is up but not delivering data. Restart regardless of who
            # started it (auto or manual) — a dead feed is not a running feed.
            logger.warning(
                "order flow autostart: no tick for >%ss (last_tick=%s, started_at=%s) — reconnecting",
                STALE_TICK_SEC,
                status.get("last_tick"),
                status.get("started_at"),
            )
            try:
                recorder.stop()
            except Exception:  # noqa: BLE001 - a failed stop must not block the reconnect
                logger.exception("order flow autostart: stop before stale restart failed")
            clear_auto_started()
            actions.append("stop")
            _start_recorder(recorder, today, actions)
        elif not running and not is_manually_stopped(today):
            _start_recorder(recorder, today, actions)
    elif running and auto_started_date == today:
        # Market close: finalize the day file we started this morning.
        try:
            recorder.stop()
        except Exception:  # noqa: BLE001 - best effort
            logger.exception("order flow autostart: close stop failed")
        clear_auto_started()
        actions.append("stop")

    # EOD arming backfill: only after the cash close, never during market
    # hours. Runs once per day (tracked by ``backfilled_date``); a raised
    # error leaves it unset so the next poll retries.
    if not is_open and backfilled_date != today:
        hook = _resolve_backfill(backfill)
        if hook is not None:
            try:
                result = hook(today)
            except Exception as exc:  # noqa: BLE001 - never crash the task
                _log_backfill_error_once(exc)
            else:
                if result is not False:
                    backfilled_date = today
                actions.append("backfill")

    # Intraday arming persistence: the 60 s poll recomputes today's events
    # whenever the recorder has appended to the chain10s day file. The mtime
    # guard is the real throttle — re-parsing a multi-megabyte day file while
    # the recorder is idle buys nothing. Only an ``int`` result (computed,
    # including 0 events) marks the mtime done; ``None`` ("not computed",
    # e.g. tape missing yet) leaves it uncached so the next poll retries
    # even if the chain mtime has not moved.
    if is_open and ARMING_PERSIST_ENABLED:
        hook = _resolve_arming_persist(arming_persist)
        if hook is not None:
            mtime = _resolve_arming_mtime(arming_mtime)(today)
            cached = _arming_persist_mtime
            unchanged = (mtime is not None and cached is not None
                         and cached[0] == today and cached[1] == mtime)
            if mtime is not None and not unchanged:
                try:
                    result = hook(today)
                except Exception as exc:  # noqa: BLE001 - never crash the task
                    _log_arming_persist_error_once(exc)
                else:
                    if isinstance(result, int) and not isinstance(result, bool):
                        _arming_persist_mtime = (today, mtime)
                        actions.append("arming-persist")

    return actions


async def orderflow_auto_start_task(poll_sec: int = POLL_SEC) -> None:
    """Background loop: keep today's recording in step with market hours.

    Each poll runs ``decide`` off the event loop (``start()`` is blocking).
    Only ends on cancellation; a bad poll is logged and retried.
    """
    if not ENABLED:
        logger.info(
            "order flow autostart: disabled (ORDERFLOW_AUTOSTART_ENABLED=0)"
        )
        return
    logger.info(
        "order flow autostart: loop started (underlying=%s, feed=%s, poll=%ss)",
        UNDERLYING, FEED, poll_sec,
    )
    while True:
        try:
            now = datetime.now(config.IST)
            recorder = get_recorder()
            hook = _resolve_backfill(None)
            if hook is None:
                hook = _run_eod_backfill
            arming_hook = _resolve_arming_persist(None)
            if arming_hook is None:
                arming_hook = _persist_today_arming
            await asyncio.to_thread(
                decide,
                recorder,
                is_open=_is_market_open(),
                today=now.date().isoformat(),
                now=now,
                backfill=hook,
                arming_persist=arming_hook,
            )
        except asyncio.CancelledError:
            logger.info("order flow autostart: cancelled")
            raise
        except Exception:  # noqa: BLE001 - the task must survive a bad poll
            logger.exception("order flow autostart: poll failed")
        await asyncio.sleep(poll_sec)
