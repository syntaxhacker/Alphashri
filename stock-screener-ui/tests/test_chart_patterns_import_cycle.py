"""Regression tests for the chart_patterns <- api package import cycle.

Fresh scan workers import chart_patterns.scan directly. An eager router import
in api/__init__.py pulled api.paper_trading -> api.paper.endpoints ->
chart_patterns.candles while candles was still initializing, so the worker
died with ImportError and surfaced as BrokenProcessPool. Each case runs in a
fresh interpreter because the cycle only shows on a cold import order.
"""

import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[1]


def _run_python(script: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(_UI_DIR),
        capture_output=True,
        text=True,
        timeout=15,
    )


def _assert_ok(proc: subprocess.CompletedProcess, label: str) -> None:
    assert proc.returncode == 0, (
        f"{label} child failed (rc={proc.returncode})\n"
        f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    )


def test_import_chart_patterns_scan_in_fresh_process():
    proc = _run_python("import chart_patterns.scan")
    _assert_ok(proc, "chart_patterns.scan import")


def test_import_api_upstox_token_does_not_load_routers():
    script = (
        "import sys\n"
        "import api.upstox_token\n"
        "forbidden = {\n"
        "    'api.paper_trading',\n"
        "    'api.options',\n"
        "    'api.holidays',\n"
        "    'api.paper.endpoints',\n"
        "}\n"
        "loaded = sorted(forbidden & set(sys.modules))\n"
        "assert not loaded, f'api.upstox_token eagerly imported: {loaded}'\n"
    )
    proc = _run_python(script)
    _assert_ok(proc, "eager router import check")


def test_api_router_reexports_still_resolve():
    script = (
        "from api import paper_trading_router, options_router, holidays_router\n"
        "assert paper_trading_router is not None\n"
        "assert options_router is not None\n"
        "assert holidays_router is not None\n"
    )
    proc = _run_python(script)
    _assert_ok(proc, "lazy router re-export")
