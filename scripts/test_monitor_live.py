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


def _fresh_status(**overrides) -> dict:
    now = datetime.now(timezone.utc)
    status = {
        "enabled": True,
        "last_poll_at": _iso(now - timedelta(seconds=5)),
        "seed_last_pass_at": _iso(now - timedelta(seconds=3)),
        "seeded_symbols": 1200,
        "total_symbols": 3637,
        "detections_per_min": 2.4,
        "seed_pause_reason": "api_budget_reserve",
    }
    status.update(overrides)
    return status


@pytest.fixture
def api():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    server.state = {"health_ok": True, "status": _fresh_status()}  # type: ignore[attr-defined]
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


# --- line + exit codes against the mocked server ---------------------------

def test_healthy_once_prints_compact_line_and_exits_zero(api, capsys):
    assert mon.main(["--url", _url(api), "--once"]) == 0
    line = capsys.readouterr().out.strip().splitlines()[-1]

    assert line.endswith(" OK")
    assert "IST" in line
    assert "seed 1200/3637" in line
    assert "det 2.4/min" in line
    assert "pause api_budget_reserve" in line
    assert "stalls 0/3" in line


def test_stale_cycle_flags_stall_and_once_exits_nonzero(api, capsys):
    old = _iso(datetime.now(timezone.utc) - timedelta(minutes=15))
    api.state["status"].update(last_poll_at=old, seed_last_pass_at=old)

    assert mon.main(["--url", _url(api), "--once"]) == 1
    out = capsys.readouterr().out

    assert "STALL no-cycle" in out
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
    assert "seed -/-" in out


def test_loop_exits_nonzero_after_max_consecutive_stalls(api, capsys):
    old = _iso(datetime.now(timezone.utc) - timedelta(minutes=15))
    api.state["status"].update(last_poll_at=old, seed_last_pass_at=old)

    code = mon.main(
        ["--url", _url(api), "--interval", "0.05", "--max-stalls", "2"]
    )
    stalls = [ln for ln in capsys.readouterr().out.splitlines() if "STALL" in ln]

    assert code == 1
    assert len(stalls) == 2
    assert "stalls 2/2" in stalls[-1]


# --- pure helpers ----------------------------------------------------------

def test_last_success_at_picks_newest_cycle_signal():
    now = datetime.now(timezone.utc)
    status = {
        "last_poll_at": _iso(now - timedelta(minutes=20)),
        "seed_last_pass_at": _iso(now - timedelta(minutes=1)),
    }
    assert mon.last_success_at(status) == now - timedelta(minutes=1)


def test_last_success_at_ignores_garbage():
    assert mon.last_success_at({"last_poll_at": "junk", "seed_last_pass_at": None}) is None
    assert mon.last_success_at(None) is None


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
