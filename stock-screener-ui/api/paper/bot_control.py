"""
Bot control endpoints for Paper Trading API.
"""

import asyncio
import logging
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from fastapi import HTTPException, Depends

from api.auth import get_current_user
from db.models import User

from .paper_api import (
    router,
    _get_user_id,
    _get_bot_status,
    _get_log_file,
    _read_runner_pid_file,
    _write_runner_pid_file,
    _clear_runner_pid_file,
    _is_pid_alive,
    _runner_state_lock,
    _paper_bot_processes,
    _paper_bot_log_handles,
    _bot_state_lock,
)

logger = logging.getLogger(__name__)

_RUNNER_SCRIPT_NAME = "run_daily_trading.py"


def _public_bot_status(status: dict) -> dict:
    """Strip server filesystem paths from runner status before returning it.

    ``_get_bot_status`` reports absolute log/pid paths. The UI only needs to
    know whether a log exists, so expose the log file name (not its directory)
    and drop the pid file path entirely.
    """
    public = dict(status)
    log_file = public.pop("log_file", None)
    public.pop("pid_file", None)
    public["log_file"] = Path(log_file).name if log_file else None
    return public


def _runner_script_path() -> Path:
    return Path(__file__).parent.parent.parent / _RUNNER_SCRIPT_NAME


def _pid_is_runner(pid: int) -> bool:
    """True when /proc/<pid> really is our trading runner.

    A pid file can outlive its process, and PIDs get reused. Only signal a
    process whose command line identifies it as the runner.
    """
    try:
        cmdline = Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return False
    return _RUNNER_SCRIPT_NAME.encode() in cmdline


def _terminate_runner(pid: int) -> bool:
    """Terminate the runner and its process group; True once it is gone.

    The runner is launched with ``start_new_session=True`` so it leads its
    own process group (pgid == pid). If it somehow does not, only that PID
    is signalled - never an unrelated group.
    """
    try:
        pgid = os.getpgid(pid)
    except ProcessLookupError:
        return True

    def _signal(sig: int) -> None:
        if pgid == pid:
            os.killpg(pgid, sig)
        else:
            os.kill(pid, sig)

    try:
        _signal(signal.SIGTERM)
    except ProcessLookupError:
        return True

    for _ in range(10):
        if not _is_pid_alive(pid):
            return True
        time.sleep(0.2)

    try:
        _signal(signal.SIGKILL)
    except ProcessLookupError:
        return True
    time.sleep(0.1)
    return not _is_pid_alive(pid)


def _close_log_handle(user_id: int) -> None:
    with _bot_state_lock:
        handle = _paper_bot_log_handles.pop(user_id, None)
    if handle is not None:
        try:
            handle.close()
        except Exception:
            pass


def _start_runner_locked(user_id: int) -> dict:
    """Check-then-Popen for one user, serialized by the pid-file flock."""
    with _runner_state_lock(user_id):
        status = _get_bot_status(user_id)
        if status["running"]:
            return {
                "status": "already_running",
                "message": f"Paper trading runner is already running (pids={status.get('runner_pids', [])})",
                **_public_bot_status(status),
            }

        script_path = _runner_script_path()
        if not script_path.exists():
            logger.error("Runner script not found: %s", script_path)
            raise HTTPException(
                status_code=500,
                detail="The trading runner isn't available on this server. Contact the administrator.",
            )

        log_file = _get_log_file(user_id)
        log_file.parent.mkdir(parents=True, exist_ok=True)
        log_handle = open(log_file, "a", buffering=1)

        cmd = [sys.executable, "-u", str(script_path)]
        try:
            process = subprocess.Popen(
                cmd,
                cwd=str(script_path.parent),
                stdout=log_handle,
                stderr=log_handle,
                start_new_session=True,
            )
        except Exception:
            log_handle.close()
            raise

        with _bot_state_lock:
            _paper_bot_processes[user_id] = process
            _paper_bot_log_handles[user_id] = log_handle
        _write_runner_pid_file(process.pid, user_id)

        new_status = _get_bot_status(user_id)
        return {
            "status": "started",
            "message": "Paper trading runner started",
            **_public_bot_status(new_status),
        }


def _stop_runner_locked(user_id: int) -> dict:
    """Stop only the runner recorded for this user, under the pid-file flock."""
    with _runner_state_lock(user_id):
        with _bot_state_lock:
            process = _paper_bot_processes.get(user_id)

        pid_from_file = _read_runner_pid_file(user_id)
        pid = None
        if process is not None and process.poll() is None:
            pid = process.pid
        elif pid_from_file is not None:
            pid = pid_from_file

        stopped = []
        still_running = []

        if pid is not None and _is_pid_alive(pid):
            if _pid_is_runner(pid):
                try:
                    if _terminate_runner(pid):
                        stopped.append(pid)
                    else:
                        still_running.append(pid)
                except Exception:
                    logger.exception("Failed to stop runner pid %s for user %s", pid, user_id)
                    still_running.append(pid)
            else:
                logger.warning(
                    "Not stopping pid %s for user %s: it is not the paper runner (stale pid file?)",
                    pid, user_id,
                )

        if still_running:
            # Keep the ownership record so a retry can find the process.
            _write_runner_pid_file(still_running[0], user_id)
        else:
            _clear_runner_pid_file(user_id)
            with _bot_state_lock:
                _paper_bot_processes.pop(user_id, None)
            _close_log_handle(user_id)

        new_status = _get_bot_status(user_id)

        if not stopped and not still_running:
            return {
                "status": "not_running",
                "message": "Paper trading runner is not running",
                **_public_bot_status(new_status),
            }

        return {
            "status": "stopped",
            "message": (
                f"Stopped runner(s): {stopped}"
                + (f"; still running: {still_running}" if still_running else "")
            ),
            "stopped_pids": stopped,
            "still_running_pids": still_running,
            **_public_bot_status(new_status),
        }


@router.get("/bot/status")
async def get_paper_bot_status(user: "User" = Depends(get_current_user)):
    """Get background paper trading runner status for the current user."""
    # _get_bot_status stats/reads the pid file, reads /proc/<pid> and may take
    # a flock - keep that off the event loop like start/stop already are.
    status = await asyncio.to_thread(_get_bot_status, _get_user_id(user))
    return _public_bot_status(status)


@router.post("/bot/start")
async def start_paper_bot(user: "User" = Depends(get_current_user)):
    """Start the current user's background paper trading runner."""
    return await asyncio.to_thread(_start_runner_locked, _get_user_id(user))


@router.post("/bot/stop")
async def stop_paper_bot(user: "User" = Depends(get_current_user)):
    """Stop the current user's background paper trading runner."""
    return await asyncio.to_thread(_stop_runner_locked, _get_user_id(user))
