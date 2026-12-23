"""
Paper API - Main router and shared logic.
"""

import sys
import fcntl
import os
import subprocess
import json
import threading
import time
import asyncio
import logging
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime
from typing import Dict, Optional, List

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from fastapi import APIRouter, HTTPException, Depends
from rich.console import Console

from trading.paper_trader import get_paper_trader
from api.auth import get_current_user
from db.models import User
import config

console = Console()
logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/paper", tags=["Paper Trading"])

_paper_bot_process: Optional[subprocess.Popen] = None
_paper_bot_log_file = Path("/tmp/alphashri-runner.log")
_paper_bot_log_handle = None
_paper_bot_pid_file = Path("/tmp/alphashri-runner.pid")

# Per-user runner ownership. The pid file is the durable record (it survives
# a server restart); the process/log handles are just this worker's view.
_paper_bot_processes: Dict[int, subprocess.Popen] = {}
_paper_bot_log_handles: Dict[int, object] = {}

_user_pid_files: dict = {}
_user_log_files: dict = {}
_bot_state_lock = threading.RLock()


def _get_user_id(user: "User") -> int:
    return user.id


def _get_pid_file(user_id: Optional[int] = None) -> Path:
    if user_id is None:
        return _paper_bot_pid_file
    with _bot_state_lock:
        if user_id not in _user_pid_files:
            _user_pid_files[user_id] = Path(f"/tmp/alphashri-{user_id}-runner.pid")
        return _user_pid_files[user_id]


def _get_log_file(user_id: Optional[int] = None) -> Path:
    if user_id is None:
        return _paper_bot_log_file
    with _bot_state_lock:
        if user_id not in _user_log_files:
            _user_log_files[user_id] = Path(f"/tmp/alphashri-{user_id}-runner.log")
        return _user_log_files[user_id]


@contextmanager
def _runner_state_lock(user_id: Optional[int] = None):
    """Hold an exclusive OS-level lock for one user's runner.

    The lock is an ``flock`` on that user's pid file, so it also serializes
    start/stop across worker processes (and across two threads of one worker,
    since separate opens of the same file conflict even in one process).

    The pid file is never unlinked while the lock is held - ``_clear``
    truncates it instead - otherwise a waiter could end up locking an
    unlinked inode while a third caller locks the freshly created file.
    """
    pid_file = _get_pid_file(user_id)
    pid_file.parent.mkdir(parents=True, exist_ok=True)
    handle = open(pid_file, "a+")
    try:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield handle
    finally:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()


def _read_runner_pid_file(user_id: Optional[int] = None) -> Optional[int]:
    pid_file = _get_pid_file(user_id)
    try:
        if not pid_file.exists():
            return None
        return int(pid_file.read_text().strip())
    except Exception:
        return None


def _write_runner_pid_file(pid: int, user_id: Optional[int] = None) -> None:
    pid_file = _get_pid_file(user_id)
    try:
        pid_file.write_text(str(pid))
    except Exception:
        pass


def _clear_runner_pid_file(user_id: Optional[int] = None) -> None:
    """Empty the pid file without unlinking it.

    Unlinking would invalidate the flock inode that start/stop serialize on;
    a truncated file reads back as "no pid" just the same.
    """
    pid_file = _get_pid_file(user_id)
    try:
        if pid_file.exists():
            with open(pid_file, "w"):
                pass
    except Exception:
        pass


def _clear_runner_pid_file_if_unowned(user_id: Optional[int] = None) -> None:
    """Clear a stale pid file only when no start/stop currently owns it.

    Status reads are lock-free; taking a non-blocking flock first means a
    concurrent start that is about to write the new pid can never have its
    record truncated underneath it.
    """
    pid_file = _get_pid_file(user_id)
    try:
        handle = open(pid_file, "a+")
    except OSError:
        return
    try:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return
        try:
            _clear_runner_pid_file(user_id)
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()


def _is_pid_alive(pid: int) -> bool:
    """Check if a PID is a live, running process (not just existing).

    ``kill -0`` alone returns success for zombie/defunct processes, which
    would make bot recovery believe a crashed process is still running.
    Read /proc/<pid>/stat instead so zombies are treated as dead.
    """
    try:
        with open(f"/proc/{pid}/stat") as f:
            parts = f.read().split()
        state = parts[2] if len(parts) > 2 else "?"
        return state != "Z"
    except (OSError, ProcessLookupError, FileNotFoundError, IndexError):
        return False


def _get_user_bot_status(user_id: int) -> dict:
    """Status of exactly the runner this user owns.

    No pgrep sweep: ownership comes from the per-user pid file (durable) and
    this worker's process handle (reaps the child). That is what makes one
    user's Stop unable to see, let alone kill, another user's runner.
    """
    with _bot_state_lock:
        process = _paper_bot_processes.get(user_id)

    running = False
    pid = None
    return_code = None

    if process is not None:
        return_code = process.poll()
        if return_code is None:
            running = True
            pid = process.pid
        else:
            with _bot_state_lock:
                _paper_bot_processes.pop(user_id, None)

    runner_pids: List[int] = []
    pid_from_file = _read_runner_pid_file(user_id)
    if pid_from_file is not None:
        if _is_pid_alive(pid_from_file):
            runner_pids = [pid_from_file]
            if not running:
                running = True
                pid = pid_from_file
                return_code = None
        else:
            _clear_runner_pid_file_if_unowned(user_id)

    return {
        "running": running,
        "pid": pid,
        "runner_pids": runner_pids,
        "return_code": return_code,
        "log_file": str(_get_log_file(user_id)),
        "pid_file": str(_get_pid_file(user_id)),
    }


def _get_bot_status(user_id: Optional[int] = None) -> dict:
    if user_id is not None:
        return _get_user_bot_status(user_id)

    global _paper_bot_process

    def _runner_script_path() -> Path:
        return Path(__file__).parent.parent / "run_daily_trading.py"

    def _list_runner_pids() -> List[int]:
        script_name = _runner_script_path().name
        try:
            out = subprocess.check_output(["pgrep", "-f", script_name], text=True)
        except Exception:
            return []
        pids: List[int] = []
        for line in out.splitlines():
            try:
                pid = int(line.strip())
            except Exception:
                continue
            if pid != os.getpid():
                pids.append(pid)
        return sorted(set(pids))

    running = False
    pid = None
    return_code = None

    if _paper_bot_process is not None:
        return_code = _paper_bot_process.poll()
        if return_code is None:
            running = True
            pid = _paper_bot_process.pid
        else:
            _paper_bot_process = None

    runner_pids = _list_runner_pids()
    pid_from_file = _read_runner_pid_file()
    if pid_from_file is not None:
        if _is_pid_alive(pid_from_file):
            if pid_from_file not in runner_pids:
                runner_pids.append(pid_from_file)
                runner_pids = sorted(set(runner_pids))
        else:
            _clear_runner_pid_file()

    if not running and runner_pids:
        running = True
        if pid_from_file in runner_pids:
            pid = pid_from_file
        else:
            pid = runner_pids[0]
        return_code = None
        if pid is not None:
            _write_runner_pid_file(pid)

    return {
        "running": running,
        "pid": pid,
        "runner_pids": runner_pids,
        "return_code": return_code,
        "log_file": str(_paper_bot_log_file),
        "pid_file": str(_paper_bot_pid_file),
    }


def _get_symbol_trades_from_db(user_id: int, symbol: str, date: str) -> list:
    import pandas as pd

    from db.database import SessionLocal
    from db.models import Trade as TradeModel

    try:
        db = SessionLocal()
        date_start = pd.Timestamp(date, tz=config.IST).to_pydatetime()
        date_end = date_start.replace(hour=23, minute=59, second=59)
        query = db.query(TradeModel).filter(
            TradeModel.user_id == user_id,
            TradeModel.symbol == symbol.upper(),
            TradeModel.is_test == False,
        )
        if date:
            query = query.filter(TradeModel.exit_time >= date_start, TradeModel.exit_time <= date_end)
        # Bound result set: one symbol/day should be small, but guard against unbounded scans.
        limited = query.order_by(TradeModel.exit_time.asc()).limit(500)
        rows = limited.all()
        if not isinstance(rows, list):
            # Compatibility: some tests mock query.all() on the pre-order_by query object.
            rows = query.all()
        trades = []
        for t in rows:
            d = t.to_dict()
            if d.get("entry_time") and d["entry_time"] != "":
                try:
                    dt = datetime.fromisoformat(d["entry_time"])
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=config.IST)
                    ist_time = dt.astimezone(config.IST)
                    d["entry_time"] = ist_time.strftime("%Y-%m-%dT%H:%M:%S")
                except (ValueError, TypeError):
                    pass
            if d.get("exit_time") and d["exit_time"] != "":
                try:
                    dt = datetime.fromisoformat(d["exit_time"])
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=config.IST)
                    ist_time = dt.astimezone(config.IST)
                    d["exit_time"] = ist_time.strftime("%Y-%m-%dT%H:%M:%S")
                except (ValueError, TypeError):
                    pass
            trades.append(d)
        return trades
    except Exception:
        # Returning [] here silently stripped trade markers from the chart.
        logger.exception("failed to load paper trades for %s on %s", symbol, date)
        raise HTTPException(
            status_code=503,
            detail={
                "code": "trade_history_unavailable",
                "message": "Trade history is unavailable right now. Retry shortly.",
                "symbol": symbol.upper(),
                "date": date,
            },
        )
    finally:
        try:
            db.close()
        except Exception:
            pass


__all__ = [
    "router", "_get_user_id", "_get_bot_status", "_get_user_bot_status",
    "_get_symbol_trades_from_db", "_get_pid_file", "_get_log_file",
    "_read_runner_pid_file", "_write_runner_pid_file", "_clear_runner_pid_file",
    "_runner_state_lock",
]
