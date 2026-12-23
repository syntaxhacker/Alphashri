"""BACKTEST_ENGINE retirement tests.

Each case runs in its own interpreter: ``backtest.strategies`` validates the env
at import, so in-process resets cannot give the cases a clean slate. No network,
no DB, no market data — the imports never reach an Upstox client.

- Default child (engine=None) and explicit candle both run the candle path and
  register zero ``nautilus_trader`` modules.
- ``sim`` is retired and must fail loudly.
- Any bogus value fails loudly.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[1]
_PYTHON = sys.executable


def _run_child(script: str, *, engine: str | None) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env.pop("BACKTEST_ENGINE", None)
    if engine is not None:
        env["BACKTEST_ENGINE"] = engine
    return subprocess.run(
        [_PYTHON, "-c", script],
        env=env,
        cwd=str(_UI_DIR),
        capture_output=True,
        text=True,
        timeout=30,
    )


def _assert_ok(proc: subprocess.CompletedProcess, label: str) -> None:
    assert proc.returncode == 0, (
        f"{label} child failed (rc={proc.returncode})\n"
        f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    )


_CANDLE_CHILD = r'''
import sys

from backtest.strategies import list_strategies

assert 'nautilus_trader' not in sys.modules, "candle must not register nautilus_trader"
assert not [m for m in sys.modules if m.startswith('nautilus_trader')], "no nautilus modules"
ids = [row["id"] for row in list_strategies()]
assert len(ids) >= 18, f"expected >=18 strategies, got {len(ids)}: {ids}"
print("CANDLE_OK", len(ids))
'''

def test_default_engine_is_candle():
    """No env var: candle is the default and needs no external package."""
    proc = _run_child(_CANDLE_CHILD, engine=None)
    _assert_ok(proc, "default")
    assert "CANDLE_OK" in proc.stdout


def test_explicit_candle_is_accepted():
    proc = _run_child(_CANDLE_CHILD, engine="candle")
    _assert_ok(proc, "candle")
    assert "CANDLE_OK" in proc.stdout


def test_sim_engine_is_rejected():
    proc = _run_child("import backtest.strategies", engine="sim")
    assert proc.returncode != 0, "retired sim BACKTEST_ENGINE must fail the import"
    assert "BACKTEST_ENGINE must be" in proc.stderr
    assert "got 'sim'" in proc.stderr


def test_invalid_engine_is_rejected():
    proc = _run_child("import backtest.strategies", engine="bogus")
    assert proc.returncode != 0, "bogus BACKTEST_ENGINE must fail the import"
    assert "BACKTEST_ENGINE must be" in proc.stderr, (
        f"expected BACKTEST_ENGINE validation error in stderr, got:\n{proc.stderr}"
    )
    assert "'candle'" in proc.stderr, (
        f"expected 'candle' among allowed engines in stderr, got:\n{proc.stderr}"
    )
    assert ", got 'bogus'" in proc.stderr, (
        f"expected exact got-'bogus' suffix in stderr, got:\n{proc.stderr}"
    )
