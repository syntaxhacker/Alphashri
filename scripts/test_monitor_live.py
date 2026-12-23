"""Tests for scripts/monitor_live.py - mocked HTTP server, no network.

Run from the repo root:
    stock-screener-ui/.venv/bin/python -m pytest scripts/test_monitor_live.py -q
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import monitor_live as mon  # noqa: E402

# Wednesday 11:00 IST - inside the poll window (today's date in the repo clock).
WED_11 = datetime(2026, 12, 23, 11, 0, tzinfo=mon.IST)


# --- mocked API server -----------------------------------------------------

class _Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - http.server API
        state = self.server.state  # type: ignore[attr-defined]
        if self.path == mon.HEALTH_PATH:
            if state["health_ok"]:
                self._send(200, {"status": "ok"})
            else:
                self._send(503, {"status": "down"})
        elif self.path == mon.STATUS_PATH:
            self._send(200, state["status"])
        else:
            self._send(404, {"detail": "not found"})

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # silence the test server
        pass


def _iso(stamp: datetime) -> str:
    return stamp.astimezone(timezone.utc).isoformat()


def _status_at(now: datetime, *, poll_age=None, poll_duration=0, seed_age=None, **overrides) -> dict:
    """Status payload whose stamps are ages relative to ``now``."""
    status = {
        "enabled": True,
        "last_poll_at": _iso(now - timedelta(seconds=poll_age)) if poll_age is not None else None,
        "last_poll_duration_s": poll_duration,
        "seed_last_pass_at": _iso(now - timedelta(seconds=seed_age)) if seed_age is not None else None,
        "seeded_symbols": 1200,
        "total_symbols": 3637,
        "detections_per_min": 2.4,
        "seed_pause_reason": None,
    }
    status.update(overrides)
    return status


@pytest.fixture
def api():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    now = datetime.now(timezone.utc)
    server.state = {  # type: ignore[attr-defined]
        "health_ok": True,
        "status": _status_at(now, poll_age=5, seed_age=3, seed_pause_reason="api_budget_reserve"),
    }
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def _url(server) -> str:
    host, port = server.server_address[:2]
    return f"http://{host}:{port}"


def _check(server, now: datetime, *, stall_after=600.0, baseline=None, stall_count=0):
    return mon.check_once(
        _url(server),
        timeout=5.0,
        stall_after_s=stall_after,
        baseline=baseline or (now - timedelta(minutes=30)),
        stall_count=stall_count,
        max_stalls=3,
        now=now,
    )


# --- the masking rule: poll freshness is judged on polls alone -------------

def test_seed_progress_does_not_mask_a_stale_poll(api):
    api.state["status"] = _status_at(
        WED_11, poll_age=20 * 60, seed_age=30, seed_pause_reason=None
    )

    line, stalled, count = _check(api, WED_11)

    assert stalled is True
    assert count == 1
    assert "POLL-STALL" in line
    assert "seed_last 30s" in line
    assert "poll 20m" in line


def test_poll_progress_is_healthy_even_with_a_stale_seed(api):
    api.state["status"] = _status_at(
        WED_11, poll_age=2 * 60, poll_duration=30, seed_age=45 * 60
    )

    line, stalled, count = _check(api, WED_11)

    assert stalled is False
    assert count == 0
    assert line.endswith(" OK")


@pytest.mark.parametrize("duration,stalled", [(0, True), (120, False)])
def test_poll_freshness_includes_last_poll_duration(api, duration, stalled):
    # 11 min since the stamp; a 2 min cycle brings the cycle end under 10 min.
    api.state["status"] = _status_at(WED_11, poll_age=11 * 60, poll_duration=duration, seed_age=30)

    _line, observed, _count = _check(api, WED_11)

    assert observed is stalled


def test_seeding_label_before_the_first_poll(api):
    api.state["status"] = _status_at(WED_11, poll_age=None, seed_age=30)

    line, stalled, _count = _check(api, WED_11, baseline=WED_11 - timedelta(minutes=1))

    assert stalled is False
    assert "SEEDING" in line
    assert "poll -" in line


def test_after_hours_seeding_is_not_a_stall(api):
    after_hours = WED_11.replace(hour=18)
    api.state["status"] = _status_at(after_hours, poll_age=2 * 60 * 60, seed_age=30)

    line, stalled, _count = _check(api, after_hours)

    assert stalled is False
    assert "SEEDING" in line


def test_after_hours_dead_loop_is_a_stall(api):
    after_hours = WED_11.replace(hour=18)
    api.state["status"] = _status_at(after_hours, poll_age=2 * 60 * 60, seed_age=20 * 60)

    line, stalled, _count = _check(api, after_hours)

    assert stalled is True
    assert "STALL no-cycle" in line


# --- line + exit codes against the mocked server ---------------------------

def test_healthy_once_prints_compact_line_and_exits_zero(api, capsys):
    assert mon.main(["--url", _url(api), "--once"]) == 0
    line = capsys.readouterr().out.strip().splitlines()[-1]

    assert "IST" in line
    assert "seeded 1200/3637" in line
    assert "det 2.4/min" in line
    assert "pause api_budget_reserve" in line
    assert "poll " in line and "seed_last " in line
    assert "stalls 0/3" in line
    assert "STALL" not in line


def test_stale_cycle_flags_stall_and_once_exits_nonzero(api, capsys):
    old = _iso(datetime.now(timezone.utc) - timedelta(minutes=15))
    api.state["status"].update(last_poll_at=old, seed_last_pass_at=old)

    assert mon.main(["--url", _url(api), "--once"]) == 1
    out = capsys.readouterr().out

    assert "STALL" in out
    assert "stalls 1/3" in out


def test_health_failure_flags_stall_even_with_fresh_status(api, capsys):
    api.state["health_ok"] = False

    assert mon.main(["--url", _url(api), "--once"]) == 1
    assert "STALL health" in capsys.readouterr().out


def test_empty_status_payload_is_a_status_stall(api, capsys):
    api.state["status"] = {}

    assert mon.main(["--url", _url(api), "--once"]) == 1
    out = capsys.readouterr().out

    assert "STALL status" in out
    assert "seeded -/-" in out


def test_loop_exits_nonzero_after_max_consecutive_stalls(api, capsys):
    old = _iso(datetime.now(timezone.utc) - timedelta(minutes=15))
    api.state["status"].update(last_poll_at=old, seed_last_pass_at=old)

    code = mon.main(["--url", _url(api), "--interval", "0.05", "--max-stalls", "2"])
    stalls = [ln for ln in capsys.readouterr().out.splitlines() if "STALL" in ln]

    assert code == 1
    assert len(stalls) == 2
    assert "stalls 2/2" in stalls[-1]


# --- pure helpers ----------------------------------------------------------

def test_poll_cycle_at_adds_the_recorded_duration():
    stamp = datetime.now(timezone.utc) - timedelta(minutes=5)
    status = {"last_poll_at": _iso(stamp), "last_poll_duration_s": 90}
    assert mon.poll_cycle_at(status) == stamp + timedelta(seconds=90)


def test_poll_cycle_at_ignores_garbage():
    assert mon.poll_cycle_at(None) is None
    assert mon.poll_cycle_at({"last_poll_at": "junk"}) is None
    stamp = datetime.now(timezone.utc) - timedelta(minutes=5)
    status = {"last_poll_at": _iso(stamp), "last_poll_duration_s": "junk"}
    assert mon.poll_cycle_at(status) == stamp


def test_poll_window_is_weekday_market_hours_only():
    assert mon.poll_window(WED_11) is not None
    assert mon.poll_window(WED_11.replace(hour=20)) is None
    saturday = datetime(2026, 12, 26, 11, 0, tzinfo=mon.IST)
    assert mon.poll_window(saturday) is None


@pytest.mark.parametrize(
    "text,expected",
    [("20:00", (20, 0)), ("09:05", (9, 5)), ("20:00:30", (20, 0))],
)
def test_parse_until_accepts_hh_mm(text, expected):
    assert mon.parse_until(text) == expected


@pytest.mark.parametrize("text", ["25:00", "20:61", "2000", "aa:bb"])
def test_parse_until_rejects_bad_times(text):
    with pytest.raises(argparse.ArgumentTypeError):
        mon.parse_until(text)


@pytest.mark.parametrize(
    "text,expected", [("600", 600.0), ("10m", 600.0), ("60s", 60.0), ("1h", 3600.0)]
)
def test_parse_duration(text, expected):
    assert mon.parse_duration(text) == expected


def test_until_deadline_is_today_on_the_ist_clock():
    now = datetime(2026, 12, 23, 19, 0, tzinfo=mon.IST)
    assert mon.until_deadline(now, (20, 0)) == datetime(2026, 12, 23, 20, 0, tzinfo=mon.IST)


@pytest.mark.parametrize(
    "seconds,expected", [(None, "-"), (42, "42s"), (660, "11m"), (7500, "2h05m")]
)
def test_format_age(seconds, expected):
    assert mon.format_age(seconds) == expected
