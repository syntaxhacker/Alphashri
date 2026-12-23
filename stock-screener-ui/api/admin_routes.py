"""
Admin API — LLM stats, cache stats, LevelBook refresh status, and cache invalidation.
"""

import asyncio
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional, List

from fastapi import APIRouter, Query, HTTPException, Depends
from pydantic import BaseModel

from api.auth import get_current_user
from config import IST

router = APIRouter(tags=["admin"])

# Serialises "is a 52W batch running?" + spawn. The running status is written
# by the child process after Popen, so without this two concurrent admin
# requests both see idle and both start a batch.
_52W_START_LOCK = asyncio.Lock()

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
_EXPECTED_NSE_EQ = 2466
_IST = IST


def _require_admin(current_user):
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin access required")


def _52w_range_db_stats() -> dict:
    from db.database import SessionLocal
    from db.models.level_book import StockLevelBook
    from sqlalchemy import func

    db = SessionLocal()
    try:
        populated = (
            StockLevelBook.timeframe == "1D",
            StockLevelBook.high_52w.isnot(None),
            StockLevelBook.low_52w.isnot(None),
            StockLevelBook.close_52w.isnot(None),
        )
        row_count = db.query(StockLevelBook).filter(*populated).count()
        latest = db.query(
            func.max(func.coalesce(StockLevelBook.computed_at, StockLevelBook.updated_at))
        ).filter(*populated).scalar()
        # The published universe can grow past the old constant; never show
        # >100% coverage when a release contains more symbols than expected.
        expected = max(_EXPECTED_NSE_EQ, row_count)
        return {
            "db_row_count": row_count,
            "db_latest_updated_at": latest.isoformat() if latest else None,
            "expected_universe": expected,
            "coverage_pct": round(100.0 * row_count / expected, 1) if expected else 0,
        }
    finally:
        db.close()


class Run52wRangeRequest(BaseModel):
    skip_existing: bool = True
    redis: bool = True
    limit: int = 0
    full_refresh: bool = False


class ReleaseSyncRequest(BaseModel):
    levels_only: bool = False


def run_release_sync(*, levels_only: bool = False) -> dict:
    """Apply the newest published agri/52W assets and the LevelBook snapshot.

    This is the same path as the 15-minute release-sync watcher; the admin
    button exists so a fresh publish can be pulled immediately. A busy lock is
    reported as ``busy`` rather than queued so the UI can retry.
    """
    from scripts.import_levels_asset import sync_latest_levels
    from scripts.sync_refresh_assets import SyncBusy, run_sync

    token = os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or None
    result: dict = {
        "status": "ok",
        "release": None,
        "levels": None,
        "errors": [],
    }
    summary = None
    if not levels_only:
        try:
            from scripts.sync_refresh_assets import run_sync as _run_sync

            summary = _run_sync(mode="latest", allow_empty=True, token=token, state_file=None)
            result["release"] = summary.as_dict()
        except SyncBusy as exc:
            result["status"] = "busy"
            result["errors"].append(f"release sync busy: {exc}")
            return result
        except Exception as exc:
            result["errors"].append(f"release sync: {type(exc).__name__}: {exc}")
    try:
        result["levels"] = sync_latest_levels(token=token)
    except Exception as exc:
        result["errors"].append(f"levels sync: {type(exc).__name__}: {exc}")
    if result["errors"]:
        release_ok = isinstance(result["release"], dict)
        levels_ok = isinstance(result["levels"], dict) and result["levels"].get(
            "status"
        ) in {"applied", "current", "none"}
        result["status"] = "partial" if (release_ok or levels_ok) else "failed"

    # Persist a combined ledger entry so the admin status can show what was
    # applied (LevelBook as_of + symbols, 52W/agri dates) after a reload.
    try:
        from scripts.sync_refresh_assets import append_state
        from pathlib import Path

        state_file = Path(__file__).resolve().parents[1] / "reports" / "refresh_runs.json"
        record = {
            "timestamp": datetime.now(_IST).isoformat(timespec="seconds"),
            "status": result["status"],
            "errors": list(result["errors"]),
            "levels_status": (result["levels"] or {}).get("status") if isinstance(result["levels"], dict) else None,
            "levels_as_of": (result["levels"] or {}).get("as_of") if isinstance(result["levels"], dict) else None,
            "levels_symbols": (result["levels"] or {}).get("symbols") if isinstance(result["levels"], dict) else None,
            "levels": result["levels"],
        }
        if summary is not None:
            record.update(summary.as_dict())
        # If levels_only, still record a levels-only entry.
        append_state(state_file, record)
    except Exception:
        pass

    return result


def clear_52w_range_data(*, clear_db: bool) -> dict:
    """Clear Redis 52W cache; optionally null the 52W columns on stock_level_book.

    The physical ``stock_52w_range`` compatibility object is gone, so a full
    refresh clears the four ``*_52w`` columns on the LevelBook rows instead of
    deleting rows. ``db_rows_deleted`` counts the rows cleared for backwards
    compatibility with the admin response.
    """
    from cache.redis_client import invalidate_52w_range_cache, invalidate_screener_cache
    from trading.week52.job import JOB_STATUS_KEY
    from cache.redis_client import cache_delete

    redis_deleted = invalidate_52w_range_cache()
    cache_delete(JOB_STATUS_KEY)

    db_deleted = 0
    if clear_db:
        from sqlalchemy import or_

        from db.database import SessionLocal
        from db.models.level_book import StockLevelBook

        db = SessionLocal()
        try:
            populated = or_(
                StockLevelBook.high_52w.isnot(None),
                StockLevelBook.low_52w.isnot(None),
                StockLevelBook.close_52w.isnot(None),
                StockLevelBook.days_ago_52w.isnot(None),
            )
            # The update's rowcount is the number of rows cleared, so no
            # separate count() query is needed.
            db_deleted = db.query(StockLevelBook).filter(populated).update(
                {
                    StockLevelBook.high_52w: None,
                    StockLevelBook.low_52w: None,
                    StockLevelBook.close_52w: None,
                    StockLevelBook.days_ago_52w: None,
                },
                synchronize_session=False,
            )
            db.commit()
        finally:
            db.close()

    screener_deleted = invalidate_screener_cache()
    return {
        "redis_keys_deleted": redis_deleted,
        "db_rows_deleted": db_deleted,
        "screener_cache_keys_deleted": screener_deleted,
        "clear_db": clear_db,
    }


@router.get("/api/admin/levels/status")
async def get_52w_range_status(current_user=Depends(get_current_user)):
    """LevelBook refresh progress + DB coverage (admin only)."""
    _require_admin(current_user)
    from trading.week52 import config
    from trading.week52.job import get_job_status, is_job_stale, job_age_sec

    raw = get_job_status() or {"status": "idle", "message": "No batch job recorded yet"}
    job = dict(raw) if isinstance(raw, dict) else {"status": "idle"}
    age = job_age_sec(job) if isinstance(raw, dict) else None
    job["age_sec"] = round(age, 1) if age is not None else None
    try:
        job["stale"] = bool(is_job_stale(raw, config.job_stale_sec()))
    except Exception:
        job["stale"] = False
    interval = config.batch_interval_sec()
    try:
        from scripts.sync_refresh_assets import read_release_sync_status

        next_poll = 900
        try:
            next_poll = int(float(os.getenv("RELEASE_SYNC_POLL_SEC", "900")))
        except (TypeError, ValueError):
            next_poll = 900
        release_sync = read_release_sync_status(next_poll_sec=next_poll)
    except Exception:
        release_sync = {
            "last_synced_at": None,
            "status": "never",
            "levels_as_of": None,
            "levels_symbols": None,
            "symbols": None,
            "week52_dates": [],
            "agri_dates": [],
            "errors": [],
            "next_poll_sec": 900,
        }
    return {
        "job": job,
        "database": _52w_range_db_stats(),
        "fetched_at": datetime.now(_IST).isoformat(),
        "schedule": {
            "interval_sec": interval,
            "mode": "manual",
            "description": (
                "No in-process scheduler runs. Start the LevelBook refresh on "
                "demand via POST /api/admin/levels/run; published release assets "
                "are applied by the release-sync watcher."
            ),
        },
        "run_hint": "python scripts/compute_52w_ranges_upstox.py --redis",
        "release_sync": release_sync,
    }


@router.delete("/api/admin/levels/cache")
async def delete_52w_range_cache(
    clear_db: bool = Query(
        False,
        description=(
            "Also null the 52W columns on stock_level_book so the next batch "
            "processes the full EQ universe"
        ),
    ),
    current_user=Depends(get_current_user),
):
    """Clear LevelBook 52W cache; optionally wipe DB for a full refresh."""
    _require_admin(current_user)
    blocking = _blocking_52w_job()
    if blocking is not None:
        raise HTTPException(status_code=409, detail="Stop or wait for the running LevelBook refresh first")

    result = await asyncio.to_thread(clear_52w_range_data, clear_db=clear_db)
    return {
        "status": "ok",
        **result,
        "message": (
            "LevelBook 52W fields + Redis cleared; use LevelBook refresh with Full refresh for all ~2466 EQ."
            if clear_db
            else "LevelBook Redis cache cleared; DB rows kept (skip-existing still applies)."
        ),
    }


def _blocking_52w_job() -> dict | None:
    """Return the job dict if a *fresh* batch is running, else None.

    A 'running' job older than SCREENER_52W_STALE_SEC is reset to failed
    (fail_job) so a crashed/hung subprocess cannot block the admin endpoints
    forever. Pure-stale jobs return None (not blocking).
    """
    from trading.week52 import config
    from trading.week52.job import fail_job, get_job_status, is_job_stale, job_age_sec

    job = get_job_status()
    if not job or job.get("status") != "running":
        return None
    try:
        stale = is_job_stale(job, config.job_stale_sec())
    except Exception:
        stale = False
    if not stale:
        return job
    age = job_age_sec(job)
    age_str = f"{age:.0f}s" if age is not None else "unknown age"
    print(f"[52W Range] Stale running job detected (age={age_str}) — resetting")
    try:
        fail_job("stale — reset")
    except Exception as e:
        print(f"[52W Range] Stale reset failed: {e}")
    return None


def _log_tail(path: Path, limit: int = 600) -> str:
    """Last ``limit`` characters of a batch log, for crash diagnostics."""
    try:
        data = path.read_bytes()
    except OSError:
        return ""
    return data[-limit:].decode("utf-8", errors="replace").strip()


def _watch_52w_batch_subprocess(proc: "subprocess.Popen", log_path: Path | None = None) -> None:
    """Wait for a detached 52W batch process; write a terminal status if it
    exits without one (crash/hang-kill), so 'running' can never stick forever."""
    import threading

    def _wait() -> None:
        try:
            rc = proc.wait()
        except Exception as e:
            try:
                from trading.week52.job import fail_job

                fail_job(f"batch watcher error: {e}")
            except Exception:
                pass
            return
        try:
            from trading.week52.job import fail_job, get_job_status

            job = get_job_status() or {}
            if job.get("status") == "running":
                if rc != 0:
                    tail = _log_tail(log_path) if log_path is not None else ""
                    detail = f"batch subprocess exited (code={rc}) without terminal status"
                    fail_job(f"{detail}: {tail}" if tail else detail)
                else:
                    fail_job("batch subprocess exited without terminal status")
        except Exception:
            pass

    t = threading.Thread(target=_wait, daemon=True, name="52w-batch-watcher")
    t.start()


def _run_52w_batch_subprocess(skip_existing: bool, redis: bool, limit: int, skip_updated_today: bool = False) -> None:
    script = _PROJECT_ROOT / "scripts" / "compute_52w_ranges_upstox.py"
    cmd = [sys.executable, str(script)]
    # Upstox's historical-candle quota is 2000/30min (~66/min). The script's
    # defaults (3 workers x 0.35s ~= 514/min) exhaust it in ~4 minutes and
    # starve the report charts/pivots for the next 30 minutes. Throttle from
    # the environment so the daily 52W refresh cannot starve interactive data.
    from trading.week52 import config

    cmd.extend(["--workers", str(config.batch_workers())])
    cmd.extend(["--delay", str(config.batch_delay_sec())])
    if skip_updated_today:
        cmd.append("--skip-updated-today")
    elif skip_existing:
        cmd.append("--skip-existing")
    if redis:
        cmd.append("--redis")
    if limit > 0:
        cmd.extend(["--limit", str(limit)])
    # Keep the batch off the interactive `api` slice: its ~60/min would otherwise
    # consume half of api's 120/min and leave the screener cold path starved.
    child_env = os.environ.copy()
    child_env["UPSTOX_RL_CONSUMER"] = os.environ.get("UPSTOX_52W_RL_CONSUMER", "scan52w")
    child_env.setdefault("UPSTOX_RL_CAP_SCAN52W", "60")
    log_path = _PROJECT_ROOT / "logs" / "52w-batch.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with open(log_path, "ab", buffering=0) as log_handle:
            proc = subprocess.Popen(
                cmd,
                cwd=str(_PROJECT_ROOT),
                stdout=log_handle,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                env=child_env,
            )
    except Exception as e:
        # Launch failure must not leave a stale "running" status behind.
        try:
            from trading.week52.job import fail_job

            fail_job(f"batch failed to start: {e}")
        except Exception:
            pass
        raise
    try:
        _watch_52w_batch_subprocess(proc, log_path)
    except Exception:
        pass


@router.post("/api/admin/levels/run")
async def run_52w_range_batch(
    body: Run52wRangeRequest = Run52wRangeRequest(),
    current_user=Depends(get_current_user),
):
    """Start the LevelBook refresh batch in background (admin only)."""
    _require_admin(current_user)
    async with _52W_START_LOCK:
        blocking = _blocking_52w_job()
        if blocking is not None:
            raise HTTPException(status_code=409, detail="LevelBook refresh is already running")

        skip_existing = body.skip_existing and not body.full_refresh
        await asyncio.to_thread(
            _run_52w_batch_subprocess,
            skip_existing,
            body.redis,
            body.limit,
        )
    return {
        "status": "started",
        "message": "LevelBook refresh started in background. Poll GET /api/admin/levels/status for progress.",
        "options": body.model_dump(),
    }


@router.post("/api/admin/release-sync")
async def sync_release_assets(
    body: ReleaseSyncRequest = ReleaseSyncRequest(),
    current_user=Depends(get_current_user),
):
    """Apply the latest published release assets + LevelBook snapshot (admin only)."""
    _require_admin(current_user)
    result = await asyncio.to_thread(run_release_sync, levels_only=body.levels_only)
    if result["status"] == "busy":
        raise HTTPException(status_code=409, detail=result["errors"][0])
    result["synced_at"] = datetime.now(_IST).isoformat(timespec="seconds")
    return result


@router.get("/api/admin/llm-stats")
async def get_llm_stats(
    limit: int = Query(default=100, ge=1, le=1000),
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    from api.news.news_poller import get_llm_runtime

    _llm_available, article_analyzer = get_llm_runtime()
    if not _llm_available or article_analyzer is None:
        raise HTTPException(status_code=503, detail="LLM Analyzer not available")

    try:
        from datetime import datetime
        recent_runs = article_analyzer.get_llm_stats(limit=limit)
        aggregate_stats = article_analyzer.get_llm_aggregate_stats()

        return {
            "recent_runs": recent_runs,
            "aggregate": aggregate_stats,
            "fetched_at": datetime.now(_IST).isoformat()
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/admin/llm-stats/reset")
async def reset_llm_stats_endpoint(
    current_user=Depends(get_current_user)
):
    """Clear LLM stats log data (recent runs table). Admin only. Does not clear analysis cache."""
    _require_admin(current_user)

    try:
        from api.news.news_poller import get_llm_runtime
        _llm_available, article_analyzer = get_llm_runtime()
        if not _llm_available or article_analyzer is None:
            raise HTTPException(status_code=503, detail="LLM Analyzer not available")

        deleted = article_analyzer.clear_llm_stats()
        return {
            "status": "ok",
            "deleted": deleted,
            "message": f"Cleared {deleted} LLM run log entries",
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/admin/cache-stats")
async def get_cache_stats_endpoint(
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import get_cache_stats
        payload = get_cache_stats()
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    if isinstance(payload, dict):
        # Pattern candle disk cache footprint (bounded by CACHE_MAX_* in
        # chart_patterns.candles): small JSON-safe counters only, never file
        # contents. Best effort - a broken cache dir must not fail the endpoint.
        try:
            from chart_patterns import candles
            footprint = candles.cache_stats()
            payload["pattern_candles"] = {
                "files": int(footprint["files"]),
                "bytes": int(footprint["bytes"]),
                "oldest_age_seconds": footprint["oldest_age_seconds"],
                "newest_age_seconds": footprint["newest_age_seconds"],
                "max_age_days": float(candles.CACHE_MAX_AGE_DAYS),
                "max_bytes": int(candles.CACHE_MAX_BYTES),
            }
        except Exception:
            payload["pattern_candles"] = None
    return payload


@router.post("/api/admin/cache-stats/reset")
async def reset_cache_stats_endpoint(
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import reset_stats
        reset_stats()
        return {"status": "ok", "message": "Cache stats reset"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/admin/cache-keys")
async def get_cache_keys_endpoint(
    prefix: Optional[str] = Query(default=None, description="Filter by key prefix (e.g. backtest, news, screener, chart)"),
    top: int = Query(default=20, ge=1, le=100, description="Number of top keys by memory usage"),
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import get_cache_keys
        return {"keys": get_cache_keys(prefix=prefix, top=top)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/api/cache/backtest")
async def invalidate_all_backtest_cache(
    user_id: int = Query(default=1, description="User ID to invalidate cache for"),
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import invalidate_backtest_cache
        deleted = invalidate_backtest_cache(user_id)
        return {"deleted": deleted, "message": f"Invalidated {deleted} backtest cache entries"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/api/cache/backtest/{strategy_id}")
async def invalidate_strategy_backtest_cache(
    strategy_id: str,
    user_id: int = Query(default=1, description="User ID to invalidate cache for"),
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import invalidate_backtest_cache
        deleted = invalidate_backtest_cache(user_id, strategy_id)
        return {"deleted": deleted, "message": f"Invalidated {deleted} backtest cache entries for strategy {strategy_id}"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/api/cache/news")
async def invalidate_news_cache_endpoint(
    current_user=Depends(get_current_user)
):
    _require_admin(current_user)

    try:
        from cache.redis_client import invalidate_news_cache
        deleted = invalidate_news_cache()
        return {"deleted": deleted, "message": f"Invalidated {deleted} news cache entries"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/api/cache/screener")
async def invalidate_screener_cache_endpoint(
    refresh_52w: bool = Query(
        False,
        description="If true, also start an on-demand 52W Upstox batch when no batch is running",
    ),
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)

    try:
        from cache.redis_client import invalidate_screener_cache
        deleted = invalidate_screener_cache()
        batch_started = False
        if refresh_52w:
            async with _52W_START_LOCK:
                if _blocking_52w_job() is None:
                    await asyncio.to_thread(_run_52w_batch_subprocess, True, True, 0)
                    batch_started = True
        msg = f"Invalidated {deleted} screener cache entries"
        if batch_started:
            msg += "; 52W Upstox batch started"
        return {"deleted": deleted, "batch_started": batch_started, "message": msg}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── News Analysis Queue ────────────────────────────────────────────────


def _news_queue_stats() -> dict:
    empty = {
        "queue": {"pending": 0, "processing": 0, "done": 0, "failed": 0, "total": 0},
        "needs_analysis": {"broken_summary": 0, "null_analysis": 0},
        "recent_failures": [],
    }
    try:
        from sqlalchemy import text
        from db.database import engine as _eng
        with _eng.connect() as conn:
            status_counts = conn.execute(text("""
                SELECT status, COUNT(*) as cnt FROM news_analysis_queue GROUP BY status
            """)).fetchall()
            recent_failed = []
            try:
                recent_failed = conn.execute(text("""
                    SELECT q.id, q.article_id, COALESCE(a.headline, ''), q.error, q.updated_at
                    FROM news_analysis_queue q
                    LEFT JOIN news_articles a ON a.id = q.article_id
                    WHERE q.status = 'failed'
                    ORDER BY q.updated_at DESC LIMIT 10
                """)).fetchall()
            except Exception:
                recent_failed = conn.execute(text("""
                    SELECT q.id, q.article_id, '', q.error, q.updated_at
                    FROM news_analysis_queue q
                    WHERE q.status = 'failed'
                    ORDER BY q.updated_at DESC LIMIT 10
                """)).fetchall()
            total_broken = 0
            null_with_content = 0
            # news_articles table may not exist yet
            try:
                total_broken = conn.execute(text("""
                    SELECT COUNT(*) FROM news_articles
                    WHERE analysis_json IS NOT NULL
                    AND (analysis_json LIKE '%Failed to analyze%' OR analysis_json LIKE '%Summary unavailable%' OR analysis_json LIKE '%summaries%')
                """)).scalar() or 0
                null_with_content = conn.execute(text("""
                    SELECT COUNT(*) FROM news_articles
                    WHERE analysis_json IS NULL AND content IS NOT NULL AND content != ''
                """)).scalar() or 0
            except Exception:
                pass

        counts = {r[0]: r[1] for r in status_counts}
        return {
            "queue": {
                "pending": counts.get("pending", 0),
                "processing": counts.get("processing", 0),
                "done": counts.get("done", 0),
                "failed": counts.get("failed", 0),
                "total": sum(counts.values()),
            },
            "needs_analysis": {
                "broken_summary": total_broken,
                "null_analysis": null_with_content,
            },
            "recent_failures": [
                {
                    "queue_id": r[0],
                    "article_id": r[1],
                    "headline": (r[2] or "") if len(r) > 2 else "",
                    "error": (r[3] or "") if len(r) > 3 else "",
                    "updated_at": (r[4].isoformat() if r[4] else None) if len(r) > 4 else None,
                }
                for r in recent_failed
            ],
        }
    except Exception:
        return empty


@router.get("/api/admin/news-queue/status")
async def get_news_queue_status(current_user=Depends(get_current_user)):
    _require_admin(current_user)
    try:
        # Polled every few seconds by the admin panel; the stats helper runs
        # several SQL queries, so keep the event loop free.
        return await asyncio.to_thread(_news_queue_stats)
    except Exception as e:
        return {
            "queue": {"pending": 0, "processing": 0, "done": 0, "failed": 0, "total": 0},
            "needs_analysis": {"broken_summary": 0, "null_analysis": 0},
            "recent_failures": [],
            "error": str(e),
        }


NEWS_QUEUE_ENQUEUE_DEFAULT_LIMIT = 500
NEWS_QUEUE_ENQUEUE_MAX_LIMIT = 5000


class NewsQueueEnqueueRequest(BaseModel):
    limit: int = 0
    force: bool = False


@router.post("/api/admin/news-queue/enqueue")
async def enqueue_news_analysis(body: NewsQueueEnqueueRequest, current_user=Depends(get_current_user)):
    _require_admin(current_user)

    from sqlalchemy import text
    from db.database import engine as _eng

    requested_limit = body.limit
    effective_limit = requested_limit if requested_limit > 0 else NEWS_QUEUE_ENQUEUE_DEFAULT_LIMIT
    effective_limit = max(1, min(effective_limit, NEWS_QUEUE_ENQUEUE_MAX_LIMIT))

    if body.force:
        where_clause = """
            a.content IS NOT NULL AND a.content != ''
            AND (
                a.analysis_json IS NULL
                OR a.sentiment IS NULL
                OR a.impact_score IS NULL
                OR a.analysis_json LIKE '%Failed to analyze%'
                OR a.analysis_json LIKE '%Summary unavailable%'
                OR a.analysis_json LIKE '%summaries%'
            )
        """
    else:
        where_clause = """
            a.content IS NOT NULL AND a.content != ''
            AND (
                a.analysis_json IS NULL
                OR a.analysis_json LIKE '%Failed to analyze%'
                OR a.analysis_json LIKE '%Summary unavailable%'
                OR a.analysis_json LIKE '%summaries%'
            )
        """

    insert_sql = text(
        f"""
        INSERT OR IGNORE INTO news_analysis_queue (article_id, status)
        SELECT a.id, 'pending'
        FROM news_articles a
        WHERE {where_clause}
        ORDER BY a.fetched_at ASC
        LIMIT :limit
        """
    )

    def _enqueue() -> int:
        # Sync DB work (write transaction) runs in a worker thread: it must not
        # stall the event loop while the SQLite writer is busy with a
        # background recorder.
        with _eng.connect() as conn:
            conn.execute(text("DELETE FROM news_analysis_queue WHERE status = 'pending'"))
            conn.execute(insert_sql, {"limit": effective_limit})
            enqueued_row = conn.execute(
                text("SELECT COUNT(*) FROM news_analysis_queue WHERE status = 'pending'")
            ).scalar()
            conn.commit()
        return int(enqueued_row or 0)

    enqueued = await asyncio.to_thread(_enqueue)
    return {"enqueued": enqueued, "limit": requested_limit}


class NewsQueueProcessRequest(BaseModel):
    max: int = 0


@router.post("/api/admin/news-queue/process")
async def process_news_queue(body: NewsQueueProcessRequest, current_user=Depends(get_current_user)):
    _require_admin(current_user)

    from sqlalchemy import text
    from db.database import engine as _eng
    from llm_analyzer import article_analyzer
    import json

    max_items = body.max if body.max > 0 else 1

    result_data = {"status": "ok", "processed": 0, "failed": 0, "error": None}

    # pick 1 pending item
    with _eng.connect() as conn:
        row = conn.execute(
            text("""
                SELECT q.id, q.article_id, a.headline, a.url, a.content
                FROM news_analysis_queue q
                JOIN news_articles a ON a.id = q.article_id
                WHERE q.status = 'pending'
                ORDER BY q.id ASC
                LIMIT 1
            """),
        ).fetchone()

    if not row:
        return {**result_data, "queue": _news_queue_stats()["queue"], "message": "Queue empty"}

    qid, aid, headline, url, content = row

    try:
        with _eng.connect() as conn:
            conn.execute(
                text("UPDATE news_analysis_queue SET status='processing', updated_at=CURRENT_TIMESTAMP WHERE id=:qid"),
                {"qid": qid},
            )
            conn.commit()

        result = await asyncio.to_thread(article_analyzer.analyze_article, url or "", headline or "", content or "")
        summary = result.get("summary", "")

        if not summary or "Summary unavailable" in summary or "Failed to analyze" in summary:
            raise Exception(summary[:200])

        with _eng.connect() as conn:
            conn.execute(
                text("""
                    UPDATE news_articles
                    SET analysis_json=:aj, sentiment=:s, impact_score=:imp
                    WHERE id=:aid
                """),
                {"aj": json.dumps(result), "s": result.get("sentiment", "NEUTRAL").upper(), "imp": int(result.get("impact_score", 0)), "aid": aid},
            )
            conn.execute(
                text("UPDATE news_analysis_queue SET status='done', attempt=attempt+1, updated_at=CURRENT_TIMESTAMP WHERE id=:qid"),
                {"qid": qid},
            )
            conn.commit()
        from cache.redis_client import invalidate_news_cache
        invalidate_news_cache()
        result_data["processed"] = 1
        result_data["article_id"] = aid
        result_data["headline"] = (headline or "")[:80]
        result_data["summary"] = summary[:120]
        result_data["sentiment"] = result.get("sentiment", "NEUTRAL").upper()
        result_data["impact_score"] = int(result.get("impact_score", 0))
    except Exception as e:
        with _eng.connect() as conn:
            conn.execute(
                text("UPDATE news_analysis_queue SET status='failed', error=:err, attempt=attempt+1, updated_at=CURRENT_TIMESTAMP WHERE id=:qid"),
                {"qid": qid, "err": str(e)[:500]},
            )
            conn.commit()
        result_data["failed"] = 1
        result_data["error"] = str(e)[:200]
        result_data["article_id"] = aid
        result_data["headline"] = (headline or "")[:80]

    result_data["queue"] = _news_queue_stats()["queue"]
    return result_data


class PatternTimeframeToggleRequest(BaseModel):
    enabled: bool


class PatternTimeframeOrderRequest(BaseModel):
    ids: List[str]


class PatternTimeframeCreateRequest(BaseModel):
    id: str
    minutes: int
    label: Optional[str] = None
    source_tf: Optional[str] = None
    max_lookback_days: Optional[int] = None
    min_bars: Optional[int] = None


@router.get("/api/admin/pattern-timeframes")
async def get_pattern_timeframes(current_user=Depends(get_current_user)):
    _require_admin(current_user)
    from chart_patterns import timeframe_config

    return {"timeframes": timeframe_config.get_configs()}


@router.post("/api/admin/pattern-timeframes")
async def create_pattern_timeframe(
    body: PatternTimeframeCreateRequest,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    from chart_patterns import timeframe_config
    from sqlalchemy.exc import IntegrityError

    try:
        row = timeframe_config.add_timeframe(body.model_dump())
    except timeframe_config.TimeframeExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except IntegrityError:
        # Lost a concurrent-create race: the row landed between the
        # existence check and the insert/commit.
        raise HTTPException(
            status_code=409, detail=f"Timeframe {body.id!r} already exists"
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"timeframe": row}


@router.delete("/api/admin/pattern-timeframes/{tf_id}")
async def delete_pattern_timeframe(
    tf_id: str,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    from chart_patterns import timeframe_config

    try:
        deleted = timeframe_config.delete_timeframe(tf_id)
    except timeframe_config.TimeframeInUseError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"deleted": deleted}


@router.put("/api/admin/pattern-timeframes/order")
async def reorder_pattern_timeframes(
    body: PatternTimeframeOrderRequest,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    from chart_patterns import timeframe_config

    try:
        rows = timeframe_config.set_order(body.ids)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"timeframes": rows}


@router.patch("/api/admin/pattern-timeframes/{tf_id}")
async def update_pattern_timeframe(
    tf_id: str,
    body: PatternTimeframeToggleRequest,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    from chart_patterns import timeframe_config

    known = [row["id"] for row in timeframe_config.get_configs()]
    if tf_id not in known:
        raise HTTPException(status_code=404, detail=f"unknown timeframe {tf_id!r}")
    try:
        row = timeframe_config.set_enabled(tf_id, body.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"timeframe": row}


def read_release_sync_status(*args, **kwargs):
    from scripts.sync_refresh_assets import read_release_sync_status as _fn

    return _fn(*args, **kwargs)


def get_release_sync_status(*args, **kwargs):
    return read_release_sync_status(*args, **kwargs)


def parse_release_sync_ledger(*args, **kwargs):
    return read_release_sync_status(*args, **kwargs)


_release_sync_status = read_release_sync_status
