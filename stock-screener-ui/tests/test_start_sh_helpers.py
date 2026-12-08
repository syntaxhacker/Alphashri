"""start.sh operational helpers: log retention and the API supervisor loop."""

import os
import subprocess
from pathlib import Path
import pytest

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
START_SH = ROOT / "start.sh"


def _bash(script: str, *, timeout: float = 15) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    return subprocess.run(
        ["bash", "-c", script],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


class TestSetupLog:
    def test_previous_run_is_rotated_not_truncated(self, tmp_path):
        log = tmp_path / "api.log"
        log.write_text("previous crash line\n")

        result = _bash(f'source "{START_SH}"; API_LOG="{log}"; setup_log')

        assert result.returncode == 0, result.stderr
        assert log.read_text() == ""
        assert (tmp_path / "api.log.1").read_text() == "previous crash line\n"

    def test_empty_log_is_not_rotated(self, tmp_path):
        log = tmp_path / "api.log"
        log.write_text("")

        result = _bash(f'source "{START_SH}"; API_LOG="{log}"; setup_log')

        assert result.returncode == 0, result.stderr
        assert not (tmp_path / "api.log.1").exists()


class TestApiSupervisor:
    def _stub_uvicorn(self, tmp_path: Path, body: str) -> Path:
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        stub = bin_dir / "uvicorn"
        stub.write_text(f"#!/usr/bin/env bash\n{body}\n")
        stub.chmod(0o755)
        return bin_dir

    def test_dead_api_is_restarted(self, tmp_path):
        log = tmp_path / "api.log"
        bin_dir = self._stub_uvicorn(tmp_path, "exit 7")
        # Integer backoff: the supervisor doubles it with shell arithmetic.
        # 1s then 2s means two restarts inside the 4s window.
        script = (
            f'source "{START_SH}"; API_LOG="{log}"; '
            f'API_STOP_FILE="{tmp_path}/api.stop"; API_RESTART_BACKOFF=1; '
            f'PATH="{bin_dir}:$PATH"; api_supervisor'
        )

        try:
            _bash(script, timeout=4)
        except subprocess.TimeoutExpired:
            pass  # the supervisor runs until stopped; 4s is enough for 2 restarts

        restarts = [line for line in log.read_text().splitlines() if "supervisor: API" in line]
        assert len(restarts) >= 2, restarts
        assert "rc=7" in restarts[0]

    def test_stop_file_prevents_a_restart(self, tmp_path):
        log = tmp_path / "api.log"
        bin_dir = self._stub_uvicorn(tmp_path, "exit 7")
        stop = tmp_path / "api.stop"
        stop.touch()
        script = (
            f'source "{START_SH}"; API_LOG="{log}"; '
            f'API_STOP_FILE="{stop}"; API_RESTART_BACKOFF=1; '
            f'PATH="{bin_dir}:$PATH"; api_supervisor'
        )

        result = _bash(script, timeout=10)

        assert result.returncode == 0, result.stderr
        assert not log.exists() or "supervisor: API" not in log.read_text()
