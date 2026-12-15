"""BACKTEST_ENGINE flag switch tests (post-flip converted draft).

Each case runs in its own interpreter: the shim swaps ``nautilus_trader`` modules
in ``sys.modules`` and ``backtest.strategies`` caches its engine choice at import,
so in-process resets cannot give the cases a clean slate. No network, no DB, no
market data — the imports never reach an Upstox client.

DRAFT CHANGES vs pre-flip file (flipcopy REPORT §7 step 2 +
normalize-dispatch Patches 6/8):
  - Default child (engine=None) now expects candle: NO shim installed,
    'nautilus_trader' absent from sys.modules, strategies list OK.
    (Was: default is sim and installs the shim.)
  - New explicit-candle child with the same no-shim expectation.
  - Explicit-sim child unchanged: sim still installs the shim.
  - test_invalid_engine_is_rejected: robust assert per Patch 6
    (prefix + all three quoted allowed values + exact got-'bogus',
    order-insensitive) instead of pinning one message wording.
"""

import importlib.machinery
import importlib.util
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[1]
_PYTHON = sys.executable


def _nautilus_installed() -> bool:
    """Detect the real package even if backtest.sim registered its shim first.

    Shim modules have ``__spec__ = None``, so ``find_spec`` raises ValueError on
    them. PathFinder searches sys.path directly and bypasses sys.modules.
    """
    if getattr(sys.modules.get("nautilus_trader"), "__spec__", "missing") is None:
        return importlib.machinery.PathFinder.find_spec("nautilus_trader") is not None
    try:
        return importlib.util.find_spec("nautilus_trader") is not None
    except ValueError:
        return importlib.machinery.PathFinder.find_spec("nautilus_trader") is not None


_NAUTILUS_INSTALLED = _nautilus_installed()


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


_SIM_CHILD = r'''
import backtest.sim as sim

assert not sim.is_installed(), "shim must start uninstalled in a fresh interpreter"
from backtest.strategies import list_strategies

assert sim.is_installed(), "the explicit sim engine must install the shim"
ids = [row["id"] for row in list_strategies()]
assert len(ids) >= 18, f"expected >=18 strategies, got {len(ids)}: {ids}"

import backtest.strategies.orb as orb

assert getattr(orb, "_NAUTILUS_AVAILABLE", False) is True, (
    "orb must see nautilus_trader available under the sim engine"
)
print("SIM_OK", len(ids))
'''

_CANDLE_CHILD = r'''
import sys

import backtest.sim as sim

assert not sim.is_installed(), "shim must start uninstalled in a fresh interpreter"
from backtest.strategies import list_strategies

assert not sim.is_installed(), "candle (default or explicit) must NOT install the shim"
assert 'nautilus_trader' not in sys.modules, "candle must not register nautilus_trader"
assert not [m for m in sys.modules if m.startswith('nautilus_trader')], "no nautilus modules"
ids = [row["id"] for row in list_strategies()]
assert len(ids) >= 18, f"expected >=18 strategies, got {len(ids)}: {ids}"

import backtest.strategies.orb as orb

assert getattr(orb, "_NAUTILUS_AVAILABLE", False) is False, (
    "orb must see nautilus_trader unavailable under candle (no shim)"
)
print("CANDLE_OK", len(ids))
'''

_NAUTILUS_CHILD = r'''
import backtest.sim as sim

from backtest.strategies import list_strategies

assert not sim.is_installed(), "the real engine must never install the shim"
ids = [row["id"] for row in list_strategies()]
assert len(ids) >= 18, f"expected >=18 strategies, got {len(ids)}: {ids}"
print("NAUTILUS_OK", len(ids))
'''


def test_default_engine_is_candle_without_shim():
    """No env var: candle is the default; it must install no shim and
    need no external package. (Renamed from test_default_engine_installs_shim.)"""
    proc = _run_child(_CANDLE_CHILD, engine=None)
    _assert_ok(proc, "default")
    assert "CANDLE_OK" in proc.stdout


def test_candle_engine_does_not_install_shim():
    proc = _run_child(_CANDLE_CHILD, engine="candle")
    _assert_ok(proc, "candle")
    assert "CANDLE_OK" in proc.stdout


def test_sim_engine_installs_shim_and_exposes_strategies():
    proc = _run_child(_SIM_CHILD, engine="sim")
    _assert_ok(proc, "sim")
    assert "SIM_OK" in proc.stdout


def test_invalid_engine_is_rejected():
    # Robust assert (normalize-dispatch Patch 6): prefix + all three quoted
    # allowed values + exact got-'bogus' suffix; order-insensitive between
    # values, so aligning the adapters-layer message (Patch 8) cannot break it.
    proc = _run_child("import backtest.strategies", engine="bogus")
    assert proc.returncode != 0, "bogus BACKTEST_ENGINE must fail the import"
    assert "BACKTEST_ENGINE must be" in proc.stderr, (
        f"expected BACKTEST_ENGINE validation error in stderr, got:\n{proc.stderr}"
    )
    for allowed in ("'candle'", "'sim'", "'nautilus'"):
        assert allowed in proc.stderr, (
            f"expected {allowed} among allowed engines in stderr, got:\n{proc.stderr}"
        )
    assert ", got 'bogus'" in proc.stderr, (
        f"expected exact got-'bogus' suffix in stderr, got:\n{proc.stderr}"
    )


def test_specless_shim_does_not_break_nautilus_detection(monkeypatch):
    """A pre-registered shim has no __spec__; detection must still pick the right branch."""
    shim = ModuleType("nautilus_trader")
    shim.__spec__ = None
    monkeypatch.setitem(sys.modules, "nautilus_trader", shim)
    assert _nautilus_installed() is _NAUTILUS_INSTALLED


@pytest.mark.skipif(not _NAUTILUS_INSTALLED, reason="nautilus_trader is not installed")
def test_nautilus_engine_uses_the_real_package_when_installed():
    proc = _run_child(_NAUTILUS_CHILD, engine="nautilus")
    _assert_ok(proc, "nautilus")
    assert "NAUTILUS_OK" in proc.stdout


@pytest.mark.skipif(_NAUTILUS_INSTALLED, reason="nautilus_trader is installed")
def test_nautilus_engine_fails_loudly_when_package_missing():
    """A missing package must be a named error, not silent unavailability."""
    proc = _run_child("import backtest.strategies", engine="nautilus")
    assert proc.returncode != 0, "nautilus engine without the package must fail"
    assert "requires nautilus_trader" in proc.stderr, (
        f"expected a named error in stderr, got:\n{proc.stderr}"
    )
