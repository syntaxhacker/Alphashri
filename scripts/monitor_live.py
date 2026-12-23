#!/usr/bin/env python3
"""Ops monitor for the live chart-pattern loop.

Polls ``GET /api/chart-patterns/live/status`` and ``GET /api/health`` every
``--interval`` seconds (default 60), prints one compact line per check, and
flags ``STALL`` when either probe fails or the live loop has not completed a
successful cycle for ``--stall-after`` seconds (default 600 = 10 min).

Poll freshness is judged on the poll cycle alone: ``last_poll_at`` plus
``last_poll_duration_s``. A fresh seed pass is reported separately and never
masks a dead poll loop inside the market-hours poll window (weekday
09:15-15:39 IST, mirroring the poll gate; trading holidays are not known to
this standalone monitor). Outside that window polling is gated off, so a
fresh seed pass there labels the check ``SEEDING`` instead of ``STALL`` -
seeding is what keeps running after 15:39 IST.

After ``--max-stalls`` consecutive stalled checks (default 3) the monitor
exits with code 1 so a supervisor can restart the API. ``--once`` runs a
single check (exit 1 when it is stalled), ``--until HH:MM`` stops the monitor
at that IST wall-clock time (exit 0 - the shift is over, not a failure).

Exit codes: 0 clean end, 1 stall threshold (or a stalled ``--once``),
130 on Ctrl-C.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

#: IST fixed offset - the repo's trading clock (no DST in India).
IST = timezone(timedelta(hours=5, minutes=30), name="IST")

STATUS_PATH = "/api/chart-patterns/live/status"
HEALTH_PATH = "/api/health"

DEFAULT_BASE_URL = os.environ.get("ALPHASHRI_API_URL", "http://127.0.0.1:8765")
DEFAULT_INTERVAL_S = 60.0
DEFAULT_STALL_AFTER_S = 600.0
DEFAULT_MAX_STALLS = 3
DEFAULT_TIMEOUT_S = 10.0

#: Poll window - the poll gate's market hours plus its 15:30-15:38 grace.
POLL_WINDOW_START = (9, 15)
POLL_WINDOW_END = (15, 39)


# --- clock / parsing -------------------------------------------------------

def now_ist() -> datetime:
    """Current time on the IST trading clock."""
    return datetime.now(IST)


def parse_until(text: str) -> tuple[int, int]:
    """``HH:MM`` (or ``HH:MM:SS``) -> ``(hour, minute)``; argparse type."""
    parts = str(text or "").strip().split(":")
    try:
        if len(parts) not in (2, 3):
            raise ValueError
        hour, minute = int(parts[0]), int(parts[1])
    except (TypeError, ValueError):
        raise argparse.ArgumentTypeError(f"expected HH:MM, got {text!r}") from None
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise argparse.ArgumentTypeError(f"time out of range: {text!r}")
    return hour, minute


def parse_duration(text: str) -> float:
    """``600``, ``60s``, ``10m`` or ``1h`` -> seconds; argparse type."""
    raw = str(text or "").strip().lower()
    factor = 1.0
    if raw.endswith(("s", "m", "h")):
        factor = {"s": 1.0, "m": 60.0, "h": 3600.0}[raw[-1]]
        raw = raw[:-1].strip()
    try:
        value = float(raw)
    except (TypeError, ValueError):
        raise argparse.ArgumentTypeError(f"expected seconds or 10m/1h, got {text!r}") from None
    if not value > 0:
        raise argparse.ArgumentTypeError("duration must be positive")
    return value * factor


def until_deadline(now: datetime, until: tuple[int, int]) -> datetime:
    """Today's IST wall-clock deadline for ``until`` (may already be past)."""
    hour, minute = until
    return now.astimezone(IST).replace(
        hour=hour, minute=minute, second=0, microsecond=0
    )


def _iso_to_dt(value) -> datetime | None:
    """Parse a status ISO stamp; naive means UTC (the registry writes UTC)."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError:
        return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp


def _seconds(value) -> float:
    """Finite, non-negative float or 0.0 (garbage durations count as 0)."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if math.isfinite(number) and number > 0 else 0.0


def poll_cycle_at(status: dict | None) -> datetime | None:
    """End of the last poll cycle: ``last_poll_at + last_poll_duration_s``."""
    if not isinstance(status, dict):
        return None
    stamp = _iso_to_dt(status.get("last_poll_at"))
    if stamp is None:
        return None
    return stamp + timedelta(seconds=_seconds(status.get("last_poll_duration_s")))


def seed_pass_at(status: dict | None) -> datetime | None:
    """Last completed seed pass, or None (reported separately from polls)."""
    if not isinstance(status, dict):
        return None
    return _iso_to_dt(status.get("seed_last_pass_at"))


def poll_window(now: datetime) -> tuple[datetime, datetime] | None:
    """The IST poll window (weekday 09:15-15:39), or None outside it.

    Mirrors the poll gate's market-hours + session-end grace. Trading
    holidays are not known here, so a holiday reads as a normal weekday.
    """
    moment = now.astimezone(IST)
    if moment.weekday() >= 5:
        return None
    start = moment.replace(
        hour=POLL_WINDOW_START[0], minute=POLL_WINDOW_START[1], second=0, microsecond=0
    )
    end = moment.replace(
        hour=POLL_WINDOW_END[0], minute=POLL_WINDOW_END[1], second=0, microsecond=0
    )
    return (start, end) if start <= moment <= end else None


def format_age(seconds: float | None) -> str:
    """Compact age: ``42s``, ``11m``, ``2h05m``; ``-`` when unknown."""
    if seconds is None:
        return "-"
    total = int(max(0.0, seconds))
    if total < 60:
        return f"{total}s"
    minutes = total // 60
    if minutes < 60:
        return f"{minutes}m"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h{minutes:02d}m"


# --- probes ----------------------------------------------------------------

def _get_json(base_url: str, path: str, timeout: float) -> tuple[bool, object]:
    """GET ``path`` -> ``(http_ok, parsed_json)``; never raises."""
    url = str(base_url).rstrip("/") + path
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            ok = 200 <= int(getattr(response, "status", 200)) < 300
            body = response.read()
    except (urllib.error.URLError, OSError, ValueError):
        return False, None
    if not ok:
        return False, None
    try:
        return True, json.loads(body or b"null")
    except (TypeError, ValueError):
        return False, None


def check_health(base_url: str, timeout: float) -> bool:
    """True when ``/api/health`` answers 2xx with ``status: ok``."""
    ok, payload = _get_json(base_url, HEALTH_PATH, timeout)
    return ok and isinstance(payload, dict) and str(payload.get("status", "")).lower() == "ok"


def fetch_status(base_url: str, timeout: float) -> dict | None:
    """Live status snapshot, or None when the endpoint is unavailable/empty."""
    ok, payload = _get_json(base_url, STATUS_PATH, timeout)
    if not ok or not isinstance(payload, dict) or not payload:
        return None
    return payload


# --- line + stall decision -------------------------------------------------

def _count(value) -> str:
    try:
        return str(int(value))
    except (TypeError, ValueError):
        return "-"


def _rate(value) -> str:
    try:
        return f"{float(value):.1f}/min"
    except (TypeError, ValueError):
        return "-"


def assess(
    *,
    now: datetime,
    status: dict | None,
    health_ok: bool,
    baseline: datetime,
    stall_after_s: float,
) -> tuple[str, str | None]:
    """Return ``(label, stall_reason)`` for one check.

    Inside the poll window, poll freshness is judged on its own - a fresh
    seed pass never hides a dead poll loop. Outside it, seeding is the
    liveness signal because polling is gated off.
    """
    if not health_ok:
        return "STALL health", "health"
    if status is None:
        return "STALL status", "status"

    poll_at = poll_cycle_at(status)
    seed_at = seed_pass_at(status)
    seed_fresh = seed_at is not None and (now - seed_at).total_seconds() < stall_after_s
    window = poll_window(now)

    if window is not None:
        # Grace only for a loop that has not polled yet (or whose last poll
        # predates today's window open): a poll stamp that is already stale is
        # never re-based on the monitor start.
        if poll_at is not None:
            reference = max(poll_at, window[0])
        else:
            reference = max(window[0], baseline)
        if (now - reference).total_seconds() >= stall_after_s:
            return "POLL-STALL", "poll"
        if poll_at is None and seed_fresh:
            return "SEEDING", None
        return "OK", None

    if seed_fresh:
        return "SEEDING", None
    reference = seed_at if seed_at is not None else baseline
    if (now - reference).total_seconds() >= stall_after_s:
        return "STALL no-cycle", "no-cycle"
    return "OK", None


def format_line(
    *,
    now: datetime,
    status: dict | None,
    stall_count: int,
    max_stalls: int,
    label: str,
) -> str:
    """One compact ops line: time, seed progress, rate, pause, ages, stalls."""
    body = status or {}
    seeded = f"{_count(body.get('seeded_symbols'))}/{_count(body.get('total_symbols'))}" if body else "-/-"
    detections = _rate(body.get("detections_per_min")) if body else "-"
    pause = str(body.get("seed_pause_reason") or "-")
    poll_at = poll_cycle_at(body)
    seed_at = seed_pass_at(body)
    poll_text = format_age((now - poll_at).total_seconds()) if poll_at is not None else "-"
    seed_text = format_age((now - seed_at).total_seconds()) if seed_at is not None else "-"
    return (
        f"{now.astimezone(IST):%H:%M:%S IST}  seeded {seeded}  det {detections}  "
        f"pause {pause}  poll {poll_text}  seed_last {seed_text}  "
        f"stalls {stall_count}/{max_stalls}  {label}"
    )


def check_once(
    base_url: str,
    *,
    timeout: float,
    stall_after_s: float,
    baseline: datetime,
    stall_count: int,
    max_stalls: int,
    now: datetime | None = None,
) -> tuple[str, bool, int]:
    """Run one probe round -> ``(line, stalled, consecutive_stall_count)``."""
    moment = now or now_ist()
    health_ok = check_health(base_url, timeout)
    status = fetch_status(base_url, timeout)
    label, reason = assess(
        now=moment,
        status=status,
        health_ok=health_ok,
        baseline=baseline,
        stall_after_s=stall_after_s,
    )
    stalled = reason is not None
    count = stall_count + 1 if stalled else 0
    line = format_line(
        now=moment,
        status=status,
        stall_count=count,
        max_stalls=max_stalls,
        label=label,
    )
    return line, stalled, count


# --- loop ------------------------------------------------------------------

def run(
    base_url: str,
    *,
    interval_s: float = DEFAULT_INTERVAL_S,
    stall_after_s: float = DEFAULT_STALL_AFTER_S,
    max_stalls: int = DEFAULT_MAX_STALLS,
    timeout_s: float = DEFAULT_TIMEOUT_S,
    once: bool = False,
    until: tuple[int, int] | None = None,
) -> int:
    """Monitor loop; returns the process exit code (see module docstring)."""
    started = now_ist()
    deadline = until_deadline(started, until) if until and not once else None
    if deadline is not None and deadline <= started:
        print(f"{started:%H:%M:%S IST}  monitor window already ended (until {until[0]:02d}:{until[1]:02d})")
        return 0

    stall_count = 0
    while True:
        line, stalled, stall_count = check_once(
            base_url,
            timeout=timeout_s,
            stall_after_s=stall_after_s,
            baseline=started,
            stall_count=stall_count,
            max_stalls=max_stalls,
        )
        print(line, flush=True)

        if once:
            return 1 if stalled else 0
        if stall_count >= max_stalls:
            print(
                f"{now_ist():%H:%M:%S IST}  {stall_count} consecutive stalls - "
                "exiting non-zero for supervisor restart",
                flush=True,
            )
            return 1

        sleep_s = interval_s
        if deadline is not None:
            left = (deadline - now_ist()).total_seconds()
            if left <= 0:
                return 0
            sleep_s = min(sleep_s, left)
        time.sleep(sleep_s)
        if deadline is not None and now_ist() >= deadline:
            return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Ops monitor for the live chart-pattern loop (STALL -> non-zero exit).",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--url", default=DEFAULT_BASE_URL, help="API base URL")
    parser.add_argument("--interval", type=parse_duration, default=DEFAULT_INTERVAL_S, help="seconds between checks (60 / 60s / 1m)")
    parser.add_argument("--stall-after", type=parse_duration, default=DEFAULT_STALL_AFTER_S, help="flag STALL after this long without a successful cycle")
    parser.add_argument("--max-stalls", type=int, default=DEFAULT_MAX_STALLS, help="consecutive stalled checks before exiting non-zero")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_S, help="per-request HTTP timeout in seconds")
    parser.add_argument("--once", action="store_true", help="one check, then exit (1 when stalled)")
    parser.add_argument("--until", type=parse_until, default=None, metavar="HH:MM", help="stop at this IST wall-clock time")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.max_stalls < 1:
        parser.error("--max-stalls must be >= 1")
    try:
        return run(
            args.url,
            interval_s=args.interval,
            stall_after_s=args.stall_after,
            max_stalls=args.max_stalls,
            timeout_s=args.timeout,
            once=args.once,
            until=args.until,
        )
    except KeyboardInterrupt:
        print(f"\n{now_ist():%H:%M:%S IST}  interrupted")
        return 130


if __name__ == "__main__":
    sys.exit(main())
