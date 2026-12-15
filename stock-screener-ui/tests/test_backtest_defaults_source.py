"""Generated TS mirror is reproducible from backend strategies.

Byte-compare guard mirroring test_preset_source.py: regenerate
backtestDefaults.generated.ts and require an exact match with the
checked-in artifact.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

REPO_ROOT = Path(__file__).resolve().parents[1]
GENERATOR = REPO_ROOT / "scripts/gen_backtest_defaults.py"
GENERATED_TS = REPO_ROOT / "src/config/backtestDefaults.generated.ts"


def test_generated_ts_is_current(tmp_path: Path):
    target = tmp_path / "backtestDefaults.generated.ts"
    env = os.environ.copy()
    # backtest.strategies reads BACKTEST_ENGINE at import; pin candle so inherited env cannot break/stall the child
    env["BACKTEST_ENGINE"] = "candle"
    result = subprocess.run(
        [sys.executable, str(GENERATOR), "--out", str(target)],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
        env=env,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr or result.stdout
    assert GENERATED_TS.exists(), f"generated artifact missing: {GENERATED_TS}"
    assert target.read_bytes() == GENERATED_TS.read_bytes(), (
        "backtestDefaults.generated.ts is stale — regenerate: "
        ".venv/bin/python scripts/gen_backtest_defaults.py")
