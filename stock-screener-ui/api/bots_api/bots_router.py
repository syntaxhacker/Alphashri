import asyncio
import json
import logging
import signal
import sys
import os
import uuid as uuid_module
import threading
from pathlib import Path
from datetime import datetime
from typing import Optional, List, Dict

from fastapi import APIRouter, HTTPException, Depends
from sqlalchemy.orm import Session
from rich.console import Console

from config import IST

console = Console()
logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(Path(__file__).parent.parent.parent))

try:
    from db.database import SessionLocal, get_db
    from db.models import BotConfig, BotRuntimeState, StrategyConfig, bot_strategies, User
    _db_available = True
except ImportError:
    _db_available = False
    get_db = None

from api.auth import get_current_user
from api.watchlist_utils import parse_watchlist_json

router = APIRouter(prefix="/api/bots", tags=["Bots"])


def _require_admin(user=Depends(get_current_user)):
    """Allow only admin users through; 403 for everyone else."""
    if not getattr(user, "is_admin", False):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


_bot_processes: Dict[int, Dict[int, any]] = {}
_bot_logs: Dict[int, Path] = {}
_bot_processes_lock = threading.Lock()

# Last exit of a bot process this API started, keyed (user_id, bot_id):
# {"exit_code": int | None, "at": ISO-8601 IST}. Redis is the cross-process
# status store; when it is down this record is the only evidence that a bot
# crashed instead of being stopped. Entries are dropped on start and stop.
_bot_exits: Dict[tuple, Dict[str, object]] = {}
_BOT_EXITS_MAX = 256


def get_bot_log_path(user_id: int, bot_id: int) -> Path:
    """Return durable per-bot log path. Respects LOG_DIR env, defaults to logs/bots."""
    base = os.getenv("LOG_DIR") or os.getenv("BOT_LOG_DIR") or str(PROJECT_ROOT / "logs" / "bots")
    # Allow absolute or relative path
    p = Path(base)
    if not p.is_absolute():
        p = PROJECT_ROOT / p
    p.mkdir(parents=True, exist_ok=True)
    return p / f"bot-{user_id}-{bot_id}.log"


def _get_existing_bot_log_path(bot_id: int, user_id: Optional[int] = None) -> Optional[Path]:
    """Find existing log file — prefer new LOG_DIR location, fallback to /tmp for migration."""
    if bot_id in _bot_logs and _bot_logs[bot_id].exists():
        return _bot_logs[bot_id]
    if user_id is not None:
        new_path = get_bot_log_path(user_id, bot_id)
        if new_path.exists():
            return new_path
        # fallback legacy /tmp
        tmp_path = Path(f"/tmp/bot-{user_id}-{bot_id}.log")
        if tmp_path.exists():
            return tmp_path
    # scan LOG_DIR for any bot log
    return None


def get_user_id(user) -> int:
    if user is None:
        return 0
    return user.id


def validate_uuid(uuid_str: str) -> bool:
    try:
        uuid_module.UUID(uuid_str)
        return True
    except (ValueError, TypeError):
        return False


def resolve_bot_id(bot_id_str: str, db: Session) -> Optional[int]:
    """Convert a UUID or numeric string bot_id to the integer PK.

    Tries int() first (fast path for numeric IDs). Falls back to
    BotConfig.uuid lookup if that fails. Returns None if not found.
    """
    try:
        return int(bot_id_str)
    except ValueError:
        from db.models.bot import BotConfig
        bot = db.query(BotConfig).filter(BotConfig.uuid == bot_id_str).first()
        return bot.id if bot else None


def get_bot_by_uuid(bot_uuid: str, user_id: int, db: Session) -> BotConfig:
    bot_id = resolve_bot_id(bot_uuid, db)
    if bot_id is None:
        raise HTTPException(status_code=404, detail=f"Bot {bot_uuid} not found")
    bot = db.query(BotConfig).filter(
        BotConfig.id == bot_id,
        BotConfig.user_id == user_id
    ).first()
    if not bot:
        raise HTTPException(status_code=404, detail=f"Bot {bot_uuid} not found")
    return bot


def get_strategy_by_uuid(strategy_uuid: str, db: Session) -> StrategyConfig:
    is_numeric = str(strategy_uuid).isdigit()
    
    if is_numeric:
        strategy = db.query(StrategyConfig).filter(
            StrategyConfig.id == int(strategy_uuid)
        ).first()
    else:
        if not validate_uuid(strategy_uuid):
            raise HTTPException(status_code=400, detail=f"Invalid strategy UUID: {strategy_uuid}")
        strategy = db.query(StrategyConfig).filter(
            StrategyConfig.uuid == strategy_uuid
        ).first()
    
    if not strategy:
        raise HTTPException(status_code=404, detail=f"Strategy {strategy_uuid} not found")
    return strategy


def validate_bot_ownership(bot_id: int, user_id: int, db: Session) -> BotConfig:
    bot = db.query(BotConfig).filter(
        BotConfig.id == bot_id,
        BotConfig.user_id == user_id
    ).first()
    if not bot:
        raise HTTPException(status_code=404, detail=f"Bot {bot_id} not found")
    return bot


def get_bot_snapshot_path(bot_id: int, user_id: int) -> Path:
    return Path(f"/tmp/multi-strategy-bot-{user_id}-{bot_id}.json")


def load_bot_snapshot(bot_id: int, user_id: int) -> Optional[dict]:
    import json
    snapshot_path = get_bot_snapshot_path(bot_id, user_id)
    if snapshot_path.exists():
        try:
            return json.loads(snapshot_path.read_text())
        except Exception as exc:
            logger.warning(
                "bot snapshot unreadable (bot=%s user=%s path=%s): %s",
                bot_id, user_id, snapshot_path, exc,
            )
    return None


def _record_bot_exit_locked(user_id: int, bot_id: int, exit_code: Optional[int]) -> None:
    """Remember the exit of a tracked bot process (caller holds the lock)."""
    _bot_exits[(user_id, bot_id)] = {
        "exit_code": exit_code,
        "at": datetime.now(IST).isoformat(timespec="seconds"),
    }
    while len(_bot_exits) > _BOT_EXITS_MAX:
        _bot_exits.pop(next(iter(_bot_exits)))


def get_bot_last_exit(user_id: int, bot_id: int) -> Optional[Dict[str, object]]:
    with _bot_processes_lock:
        entry = _bot_exits.get((user_id, bot_id))
        return dict(entry) if entry else None


def bot_runtime_status(user_id: int, bot_id: int, running: Optional[bool]) -> tuple:
    """Return ``(status, error)`` from the running flag plus the last exit.

    A non-zero exit of a process this API started is authoritative even when
    ``running`` is None (Redis down): the bot crashed, it is not merely
    stopped, and the two must not collapse into UNKNOWN.
    """
    if running:
        return "RUNNING", None
    exit_entry = get_bot_last_exit(user_id, bot_id)
    exit_code = exit_entry.get("exit_code") if exit_entry else None
    if exit_code:
        return "CRASHED", f"Bot process exited with code {exit_code}"
    if running is None:
        return "UNKNOWN", "Redis unavailable — status may be inaccurate"
    return "STOPPED", None


def is_bot_running(user_id: int, bot_id: int) -> tuple:
    tracked_ended = False
    with _bot_processes_lock:
        if user_id in _bot_processes and bot_id in _bot_processes[user_id]:
            process = _bot_processes[user_id][bot_id]
            if process.poll() is None:
                return True, process.pid
            tracked_ended = True
            _record_bot_exit_locked(user_id, bot_id, process.returncode)
            del _bot_processes[user_id][bot_id]

    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is None:
            # Redis is the cross-process status store. Without it only a
            # tracked exit is authoritative: the process we started is gone.
            if tracked_ended:
                return False, None
            return None, None
        pid = get_bot_pid(user_id, bot_id)
        status_key = f"bot:{user_id}:{bot_id}:status"
        status_val = client.get(status_key)

        if pid and _is_pid_alive(pid):
            if not status_val:
                _set_bot_status_redis(user_id, bot_id, pid)
            return True, pid

        if pid or status_val:
            _clear_bot_process_state(user_id, bot_id)
        return False, None
    except Exception:
        # Redis unavailable — we can't tell if the bot is running from the
        # process table or Redis. Return "unknown" (None, None) so auto-recovery
        # does NOT mass-restart bots that may still be alive.
        return None, None


def _is_pid_alive(pid: int) -> bool:
    """Check if a PID is a live, running process (not just existing).

    os.kill(pid, 0) alone returns True for zombie/defunct processes, which
    would make auto-recovery believe a crashed bot is still running. Read
    /proc/<pid>/stat instead so zombies are treated as dead.
    """
    try:
        with open(f"/proc/{pid}/stat") as f:
            parts = f.read().split()
        # state is field 3 of /proc/<pid>/stat
        state = parts[2] if len(parts) > 2 else "?"
        # 'Z' = zombie/defunct
        return state != "Z"
    except (OSError, ProcessLookupError, FileNotFoundError, IndexError):
        return False


def get_bot_pid(user_id: int, bot_id: int) -> Optional[int]:
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client:
            pid_str = client.get(f"bot:{user_id}:{bot_id}:pid")
            if pid_str:
                return int(pid_str)
    except Exception:
        pass
    return None


def _clear_bot_process_state(user_id: int, bot_id: int):
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is not None:
            client.delete(
                f"bot:{user_id}:{bot_id}:status",
                f"bot:{user_id}:{bot_id}:pid",
                f"bot:{user_id}:{bot_id}:start_lock",
            )
    except Exception:
        pass


def _set_bot_status_redis(user_id: int, bot_id: int, pid: int, ttl: int = 90):
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is not None:
            client.setex(f"bot:{user_id}:{bot_id}:status", ttl, f"running:{pid}")
    except Exception:
        pass


def _clear_bot_status_redis(user_id: int, bot_id: int):
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is not None:
            client.delete(f"bot:{user_id}:{bot_id}:status")
    except Exception:
        pass


def _mark_bot_intentionally_stopped(user_id: int, bot_id: int, ttl: int = 120):
    """Mark a bot as cleanly stopped so auto-recovery won't restart it.

    The recovery task polls every 60s; a short TTL covers that window without
    permanently suppressing auto-restart (e.g. after a machine reboot).
    """
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is not None:
            client.setex(f"bot:{user_id}:{bot_id}:stopped", ttl, "1")
    except Exception:
        pass


def _is_bot_intentionally_stopped(user_id: int, bot_id: int) -> bool:
    try:
        from cache.redis_client import get_redis_client
        client = get_redis_client()
        if client is not None:
            return bool(client.get(f"bot:{user_id}:{bot_id}:stopped"))
    except Exception:
        pass
    return False


def bot_to_response(bot: BotConfig, user_id: int = 0, db: Optional[Session] = None) -> "BotResponse":
    from api.bots_api.requests import BotResponse

    running, pid = is_bot_running(user_id, bot.id)
    status, status_error = bot_runtime_status(user_id, bot.id, running)
    running = bool(running)

    strategies = []
    should_close = False
    if db is None:
        db = SessionLocal()
        should_close = True

    try:
        result = db.execute(
            bot_strategies.select().where(bot_strategies.c.bot_id == bot.id)
        ).fetchall()

        strategy_ids = [row.strategy_id for row in result]
        strategies_map = {
            s.id: s for s in db.query(StrategyConfig)
            .filter(StrategyConfig.id.in_(strategy_ids)).all()
        } if strategy_ids else {}

        for row in result:
            strategy = strategies_map.get(row.strategy_id)
            if strategy:
                strategies.append({
                    'id': strategy.uuid,
                    'strategy_id': strategy.uuid,
                    'name': strategy.name,
                    'strategy_type': strategy.strategy_type,
                    'max_positions': row.max_positions,
                    'capital_allocation_pct': row.capital_allocation_pct,
                    'enable_shorts': strategy.enable_shorts,
                })

        bot_runtime = db.query(BotRuntimeState).filter(BotRuntimeState.bot_id == bot.id).first()
        watchlist, strategy_watchlists = parse_watchlist_json(
            getattr(bot_runtime, "watchlist", None) if bot_runtime else None
        )
    finally:
        if should_close:
            db.close()

    return BotResponse(
        id=str(bot.uuid) if bot.uuid else str(bot.id),
        uuid=str(bot.uuid) if bot.uuid else "",
        name=bot.name,
        is_active=bot.is_active,
        max_total_positions=bot.max_total_positions,
        max_total_capital_pct=bot.max_total_capital_pct,
        max_daily_loss_pct=bot.max_daily_loss_pct if hasattr(bot, 'max_daily_loss_pct') and bot.max_daily_loss_pct is not None else 0.03,
        live_trading=bot.live_trading if hasattr(bot, 'live_trading') else False,
        strategies=strategies,
        created_at=bot.created_at.isoformat() if bot.created_at else None,
        updated_at=bot.updated_at.isoformat() if bot.updated_at else None,
        status=status,
        process_id=pid if pid else None,
        running=running,
        pid=pid if pid else None,
        error=status_error,
        watchlist=watchlist,
        strategy_watchlists=strategy_watchlists,
    )


# --------------------------------------------------------------------------
# Headless (options-paper) strategies
# --------------------------------------------------------------------------
# The options paper account (``options_paper/``) stores one BotConfig per
# strategy purely so the account keeps the usual bot/strategy shape. Those
# strategies (``OPT_*``) are executed by the **headless** ``options_paper.runner``
# — which writes completed trades straight into the DB — and are deliberately
# absent from ``SIGNAL_GENERATOR_REGISTRY``. Handing one to the equity
# ``trading.runner_cli`` raises ``ValueError: Unknown strategy type 'OPT_*'`` on
# startup, and because ``bot_auto_recovery_task`` rescans every 60s that turns
# into a restart storm. Every bot-start path funnels through this guard.
HEADLESS_STRATEGY_PREFIXES: tuple = ("OPT_",)


def equity_bots_enabled() -> bool:
    """Opt-in flag: equity bots start only when ``EQUITY_BOTS_ENABLED=1``."""
    return (os.environ.get("EQUITY_BOTS_ENABLED", "") or "").strip().lower() \
        in ("1", "true", "yes", "on")


def equity_bots_disabled() -> bool:
    """Kill-switch: equity bots are OFF unless explicitly enabled.

    Two flags, both honoured by auto-recovery, "Start all" and every
    ``start_bot_process`` call:
    - ``EQUITY_BOTS_ENABLED=1`` turns equity bots on (opt-in; default off).
    - ``EQUITY_BOTS_DISABLED=1`` always wins, even when enabled.
    The options-paper engine is unaffected.
    """
    if (os.environ.get("EQUITY_BOTS_DISABLED", "") or "").strip().lower() \
            in ("1", "true", "yes", "on"):
        return True
    return not equity_bots_enabled()


def is_headless_strategy(strategy_type: Optional[str]) -> bool:
    """True for strategies the equity runner must never launch (options paper)."""
    return (strategy_type or "").upper().startswith(HEADLESS_STRATEGY_PREFIXES)


def headless_strategy_types(db: Session, bot_id: int) -> list:
    """Headless strategy types attached to ``bot_id`` ([] when runnable)."""
    if db is None or not _db_available:
        return []
    try:
        rows = (
            db.query(StrategyConfig.strategy_type)
            .join(bot_strategies, StrategyConfig.id == bot_strategies.c.strategy_id)
            .filter(bot_strategies.c.bot_id == bot_id)
            .all()
        )
    except Exception:
        return []
    return [r[0] for r in rows if is_headless_strategy(r[0])]


def start_bot_process(user_id: int, bot_id: int, test_mode: bool = False, live_trading: bool = False):
    import subprocess

    # Guard: options-paper bots are headless — never spawn the equity runner.
    if _db_available:
        with SessionLocal() as _gdb:
            blocked = headless_strategy_types(_gdb, bot_id)
        if blocked:
            console.print(
                f"[yellow]Bot {bot_id} uses headless strategy {blocked[0]} — "
                f"not startable by the equity runner (options paper runs via "
                f"`python -m options_paper.runner`). Skipped.[/yellow]"
            )
            return None

    if equity_bots_disabled():
        console.print("[yellow]Equity bots are off — refusing to start any "
                      "equity bot. Set EQUITY_BOTS_ENABLED=1 to enable.[/yellow]")
        return None

    lock_key = f"bot:{user_id}:{bot_id}:start_lock"
    lock_token = str(uuid_module.uuid4())
    lock_acquired = False

    try:
        try:
            from cache.redis_client import get_redis_client
            client = get_redis_client()
            if client is not None:
                lock_acquired = bool(client.set(lock_key, lock_token, nx=True, ex=30))
                if not lock_acquired:
                    running, pid = is_bot_running(user_id, bot_id)
                    if running:
                        raise HTTPException(
                            status_code=409,
                            detail=f"Bot {bot_id} is already running (PID: {pid})",
                        )
        except HTTPException:
            raise
        except Exception:
            pass

        running, _ = is_bot_running(user_id, bot_id)
        if running:
            stop_bot_process(user_id, bot_id)

        log_path = get_bot_log_path(user_id, bot_id)
        runner_script = PROJECT_ROOT / "trading" / "runner_cli.py"

        if not runner_script.exists():
            console.print(f"[red]Bot runner script not found: {runner_script}[/red]")
            raise HTTPException(
                status_code=500,
                detail=f"Bot runner script not found at {runner_script}. "
                       f"PROJECT_ROOT={PROJECT_ROOT} — check file structure.",
            )

        # NOTE: run as a module (`-m`), never as a script path. Executing
        # `trading/runner_cli.py` directly puts `trading/` on sys.path[0],
        # where `trading/calendar.py` shadows stdlib `calendar` and crashes
        # `import pandas` (`AttributeError: module 'calendar' has no
        # attribute 'day_abbr'`) — killing every bot in a restart loop.
        cmd = [
            sys.executable,
            "-m",
            "trading.runner_cli",
            f"--bot-id={bot_id}",
            f"--user-id={user_id}",
        ]
        if test_mode:
            cmd.append("--test")
        if live_trading:
            cmd.append("--live")

        env = {**os.environ, "PYTHONPATH": f"{PROJECT_ROOT}:{PROJECT_ROOT.parent}"}

        log_file = open(log_path, 'a')
        process = subprocess.Popen(
            cmd,
            stdout=log_file,
            stderr=log_file,
            cwd=str(PROJECT_ROOT),
            start_new_session=True,
            env=env,
        )

        with _bot_processes_lock:
            _bot_exits.pop((user_id, bot_id), None)
            if user_id not in _bot_processes:
                _bot_processes[user_id] = {}
            _bot_processes[user_id][bot_id] = process
        _bot_logs[bot_id] = log_path
        _set_bot_status_redis(user_id, bot_id, process.pid)

        try:
            from cache.redis_client import get_redis_client
            client = get_redis_client()
            if client:
                client.setex(f"bot:{user_id}:{bot_id}:pid", 86400, str(process.pid))
        except Exception:
            pass

        console.print(f"[green]Started bot {bot_id} (PID: {process.pid})[/green]")
        return process
    finally:
        if lock_acquired:
            try:
                from cache.redis_client import _release_lock
                _release_lock(lock_key, lock_token)
            except Exception:
                pass


@router.get("/internal/status", include_in_schema=False)
async def bots_internal_status(_admin=Depends(_require_admin)):
    """Return running bot count. Admin-only — for start.sh status."""
    with _bot_processes_lock:
        snapshot = {
            uid: {bid: proc for bid, proc in bots.items()}
            for uid, bots in _bot_processes.items()
        }
    count = 0
    details = []
    for user_id, bots in snapshot.items():
        for bot_id, proc in bots.items():
            if proc.poll() is None:
                count += 1
                details.append({"user_id": user_id, "bot_id": bot_id, "pid": proc.pid})
    return {"running": count, "bots": details}


@router.post("/internal/stop-all", include_in_schema=False)
async def stop_all_bots_internal(_admin=Depends(_require_admin)):
    """Stop all running bot processes. Admin-only — for shutdown use only."""
    with _bot_processes_lock:
        entries = [(uid, bid) for uid, bots in _bot_processes.items() for bid in list(bots.keys())]
    stopped = []
    for user_id, bot_id in entries:
        try:
            stop_bot_process(user_id, bot_id)
            stopped.append({"user_id": user_id, "bot_id": bot_id})
        except Exception as e:
            console.print(f"[red]Error stopping bot {user_id}/{bot_id}: {e}[/red]")
    console.print(f"[yellow]Stopped {len(stopped)} bot(s) via internal shutdown[/yellow]")
    return {"stopped": len(stopped), "bots": stopped}



def stop_bot_process(user_id: int, bot_id: int):
    import subprocess

    _mark_bot_intentionally_stopped(user_id, bot_id)

    with _bot_processes_lock:
        _bot_exits.pop((user_id, bot_id), None)
        process = _bot_processes.get(user_id, {}).pop(bot_id, None) if user_id in _bot_processes else None
    if process is not None and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        _clear_bot_status_redis(user_id, bot_id)
        try:
            from cache.redis_client import get_redis_client
            client = get_redis_client()
            if client:
                client.delete(f"bot:{user_id}:{bot_id}:pid")
        except Exception:
            pass
        console.print(f"[yellow]Stopped bot {bot_id}[/yellow]")
    else:
        pid = get_bot_pid(user_id, bot_id)
        if pid:
            try:
                os.kill(pid, signal.SIGTERM)
            except (OSError, ProcessLookupError):
                pass
        _clear_bot_status_redis(user_id, bot_id)
        try:
            from cache.redis_client import get_redis_client
            client = get_redis_client()
            if client:
                client.delete(f"bot:{user_id}:{bot_id}:pid")
        except Exception:
            pass
