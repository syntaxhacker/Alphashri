"""start.sh live log rotation: cap, keep-one policy and copytruncate safety."""

import os
import subprocess
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
START_SH = ROOT / "start.sh"
CAP = 1000


def _bash(script: str, *, timeout: float = 30) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    return subprocess.run(
        ["bash", "-c", script],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _setup(log: Path) -> str:
    """Source start.sh's helpers with a temp log and a small cap."""
    return f'source "{START_SH}"; API_LOG="{log}"; API_LOG_MAX_BYTES={CAP}'


def _rotated_files(tmp_path: Path) -> list[str]:
    return sorted(p.name for p in tmp_path.iterdir() if p.name.startswith("api.log."))


class TestRotateLogIfLarge:
    def test_under_cap_is_left_alone(self, tmp_path):
        log = tmp_path / "api.log"
        log.write_text("small line\n" * 10)
        before = log.read_text()

        result = _bash(f"{_setup(log)}; rotate_log_if_large")

        assert result.returncode == 0, result.stderr
        assert log.read_text() == before
        assert _rotated_files(tmp_path) == []

    def test_over_cap_keeps_one_copy_of_the_cap(self, tmp_path):
        log = tmp_path / "api.log"
        payload = "".join(f"{i:04d}-{'x' * 55}\n" for i in range(50))
        assert len(payload) > CAP
        log.write_text(payload)

        result = _bash(f"{_setup(log)}; rotate_log_if_large")

        assert result.returncode == 0, result.stderr
        rotated = tmp_path / "api.log.1"
        assert log.stat().st_size == 0
        assert rotated.stat().st_size == CAP
        assert rotated.read_text() == payload[-CAP:]
        assert _rotated_files(tmp_path) == ["api.log.1"]

    def test_writer_fd_survives_copytruncate(self, tmp_path):
        log = tmp_path / "api.log"
        script = f"""
{_setup(log)}
: > "$API_LOG"
exec 3>>"$API_LOG"
head -c 1500 /dev/zero | tr '\\0' 'x' >&3
printf '\\n' >&3
rotate_log_if_large
printf 'after-rotation\\n' >&3
exec 3>&-
"""
        result = _bash(script)

        assert result.returncode == 0, result.stderr
        rotated = tmp_path / "api.log.1"
        assert rotated.exists()
        assert "after-rotation" in log.read_text()
        assert "after-rotation" not in rotated.read_text()
        assert log.stat().st_size <= CAP

    def test_second_rotation_replaces_copy_and_stays_bounded(self, tmp_path):
        log = tmp_path / "api.log"
        first, second = "old-" + "A" * 2000, "new-" + "B" * 2000
        log.write_text(first)
        _bash(f"{_setup(log)}; rotate_log_if_large")
        rotated = tmp_path / "api.log.1"
        assert rotated.read_text() == first[-CAP:]

        log.write_text(second)
        result = _bash(f"{_setup(log)}; rotate_log_if_large")

        assert result.returncode == 0, result.stderr
        assert rotated.read_text() == second[-CAP:]
        assert rotated.stat().st_size == CAP
        assert _rotated_files(tmp_path) == ["api.log.1"]
        assert rotated.stat().st_size + log.stat().st_size <= 2 * CAP


class TestLogRotatorLoop:
    def test_rotator_caps_a_growing_log_and_stops_cleanly(self, tmp_path):
        log = tmp_path / "api.log"
        stop = tmp_path / "api.stop"
        pid_file = tmp_path / "rotator.pid"
        script = f"""
{_setup(log)}
API_LOG_ROTATE_INTERVAL=1
API_STOP_FILE="{stop}"
LOG_ROTATOR_PID="{pid_file}"
: > "$API_LOG"
start_log_rotator
for i in $(seq 1 30); do
  printf 'grow-%03d %s\\n' "$i" "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  sleep 0.05
done >> "$API_LOG"
for _ in $(seq 1 50); do [ -f "$API_LOG.1" ] && break; sleep 0.1; done
stop_log_rotator
"""
        result = _bash(script, timeout=30)

        assert result.returncode == 0, result.stderr
        rotated = tmp_path / "api.log.1"
        assert rotated.exists()
        assert not pid_file.exists()
        assert log.stat().st_size <= CAP
        assert rotated.stat().st_size <= CAP
