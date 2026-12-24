"""Regression tests for the chart_patterns <- api package import cycle.

Fresh scan workers import chart_patterns.scan directly. An eager router import
in api/__init__.py pulled api.paper_trading -> api.paper.endpoints ->
chart_patterns.candles while candles was still initializing, so the worker
died with ImportError and surfaced as BrokenProcessPool. Each case runs in a
fresh interpreter because the cycle only shows on a cold import order.
"""

import subprocess
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[1]

# A cold import of the app package is CPU-heavy (chart_patterns.scan alone is
# ~2s of CPU when idle) and a CI shard running `-n4` can stretch it well past
# 15s of wall time (42s measured under `-n4` on a loaded 4-vCPU host). A fixed
# 15s cap flaked there, so derive the child's timeout from the same import
# measured in this process: 10x the parent's cost, with a 60s floor for when
# the module is already cached (measurement ~0). The check itself is unchanged
# - a real import cycle still raises ImportError in the child immediately; the
# timeout only guards against a hung import.
_IMPORT_TIMEOUT_FLOOR = 60.0
_IMPORT_TIMEOUT_FACTOR = 10


def _parent_import_seconds(script: str) -> float:
    """Time running ``script`` in this process (cold the first time it runs)."""
    start = time.perf_counter()
    try:
        exec(compile(script, "<import-cost>", "exec"), {})
    except Exception:  # a genuinely broken import is the child's job to report
        pass
    return time.perf_counter() - start


def _timeout_for(script: str) -> float:
    return max(
        _IMPORT_TIMEOUT_FLOOR,
        _IMPORT_TIMEOUT_FACTOR * _parent_import_seconds(script),
    )


def _run_python(script: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(_UI_DIR),
        capture_output=True,
        text=True,
        timeout=_timeout_for(script),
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
