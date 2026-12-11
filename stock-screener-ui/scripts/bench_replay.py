#!/usr/bin/env python3
"""In-process benchmark harness for the options-paper replay API (CI tier: unit).

Drives the real FastAPI app through ``fastapi.testclient.TestClient`` in this
interpreter (no listening port, no network) against a throwaway in-memory
SQLite database seeded exactly like ``tests/api/test_options_paper_api.py``
(``test_engine``/``auth_client`` pattern: ``StaticPool`` in-memory engine,
``get_db``/``get_current_user`` dependency overrides, user id 1). The real
``db/alphashri.db`` is never opened by a request.

Network is kept out by construction, not by flag trust alone:

* ``OPTIONS_PAPER_UPSTOX_HISTORY=0`` is forced before the app imports, so the
  composite replay provider's Upstox tier stays inert (snapshots/recorded
  files only);
* ``service.get_lot`` is pinned to 1000 and ``options_paper.spec._live_listing``
  to ``[]`` (the same seams the API tests patch), so lot resolution never
  reaches a live listing/master;
* every timed case uses ``source="replay"`` (backdated) payloads, never the
  live pricing path.

Run from the repo root with the project venv (fresh process = cold caches):

    .venv/bin/python scripts/bench_replay.py
    .venv/bin/python scripts/bench_replay.py --runs 5 --json-out /tmp/opencode/replay-bench.json
    .venv/bin/python scripts/bench_replay.py --enforce   # exit 1 if warm preview p50 > 300 ms

Each case reports one cold call (first call in the process after clearing the
sessions/file-rows caches) plus ``--runs`` warm calls (default 3), with ms
p50/max, response bytes and a count (frames / sessions / legs). Default exit
is always 0 (this is a report, not a gate); ``--enforce`` is the only path to
exit 1. Output always records git HEAD, dirty-tree state and sha256 of the
replay service files so a pre/post optimisation comparison is attributable.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import statistics
import subprocess
import sys
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Seeded session (mirrors tests/api/test_options_paper_api.py fixtures).
UNDERLYING = "IRFC"
EXPIRY = "2026-11-23"
SESSION = "2026-11-17"
ENTRY_TS = f"{SESSION}T09:47:00+05:30"
FROZEN_NOW = "2026-11-22T10:00:00+05:30"  # before EXPIRY, as in the test fixture
STRIKES = (82.5, 85.0)
SPOT = 83.0
SEED_MINUTES = 60  # 09:47..10:46, both strikes x CE/PE per minute
ENFORCE_THRESHOLD_MS = 300.0
KEY_FILES = (
    "api/options_paper/service.py",
    "api/options_paper/router.py",
    "options_paper/replay_data.py",
    "options_paper/multi_day_replay.py",
)


# --- pure helpers (no app import; the smoke test uses these) ---


def p50_ms(values: list[float]) -> float | None:
    return float(statistics.median(values)) if values else None


def max_ms(values: list[float]) -> float | None:
    return float(max(values)) if values else None


def extract_count(payload: Any, kind: str) -> int | None:
    """Count frames/sessions/legs in a replay-family payload, else None."""
    if not isinstance(payload, dict):
        return None
    if kind == "sessions":
        rows = payload.get("sessions")
        return len(rows) if isinstance(rows, list) else None
    if kind == "chain":
        rows = payload.get("legs")
        return len(rows) if isinstance(rows, list) else None
    # preview / replay: frames live under payload["replay"] or the payload.
    replay = payload.get("replay") if isinstance(payload.get("replay"), dict) else payload
    frames = replay.get("frames") if isinstance(replay, dict) else None
    return len(frames) if isinstance(frames, list) else None


def preview_enforce_failures(cases: list[dict], threshold_ms: float = ENFORCE_THRESHOLD_MS) -> list[str]:
    """Names of preview cases whose warm p50 exceeds the threshold."""
    failures = []
    for case in cases:
        if not str(case.get("name", "")).startswith("preview"):
            continue
        warm = case.get("warm_p50_ms")
        if case.get("status") == "ok" and isinstance(warm, (int, float)) and warm > threshold_ms:
            failures.append(str(case["name"]))
    return failures


def sha256_of(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def git_snapshot(root: Path = ROOT) -> dict[str, Any]:
    """HEAD + dirty state + key-file hashes; never raises."""
    snap: dict[str, Any] = {"head": None, "dirty_count": None, "relevant_dirty": [], "files": {}}
    for rel in KEY_FILES:
        snap["files"][rel] = sha256_of(root / rel)
    try:
        head = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=str(root),
            capture_output=True, text=True, timeout=30,
        )
        if head.returncode == 0:
            snap["head"] = head.stdout.strip() or None
        status = subprocess.run(
            ["git", "status", "--porcelain"], cwd=str(root),
            capture_output=True, text=True, timeout=60,
        )
        if status.returncode == 0:
            lines = [line for line in status.stdout.splitlines() if line.strip()]
            snap["dirty_count"] = len(lines)
            snap["relevant_dirty"] = [
                line.strip()[-160:] for line in lines
                if any(key in line for key in KEY_FILES)
            ]
    except Exception as exc:  # git absent/timeout: report, never fail the bench
        snap["error"] = f"{type(exc).__name__}: {exc}"
    return snap


def _fmt_ms(value: float | None) -> str:
    return "-" if value is None else f"{value:.2f}"


def render_table(cases: list[dict]) -> str:
    headers = ("CASE", "STATUS", "COLD(ms)", "WARM p50(ms)", "WARM max(ms)", "BYTES", "COUNT")
    rows = []
    for case in cases:
        count = case.get("count")
        count_cell = "-" if count is None else f"{count} ({case.get('count_kind') or 'frames'})"
        detail = "" if case.get("status") == "ok" else f"  {case.get('reason') or case.get('error') or ''}"
        rows.append((
            str(case.get("name")),
            str(case.get("status")),
            _fmt_ms(case.get("cold_ms")),
            _fmt_ms(case.get("warm_p50_ms")),
            _fmt_ms(case.get("warm_max_ms")),
            "-" if case.get("bytes") is None else str(case.get("bytes")),
            count_cell + detail,
        ))
    widths = [len(h) for h in headers]
    for row in rows:
        widths = [max(w, len(c)) for w, c in zip(widths, row)]
    lines = [
        "  ".join(h.ljust(w) for h, w in zip(headers, widths)),
        "  ".join("-" * w for w in widths),
    ]
    lines += ["  ".join(c.ljust(w) for c, w in zip(row, widths)) for row in rows]
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="In-process bench for /api/options-paper replay endpoints (no network)."
    )
    parser.add_argument("--runs", type=int, default=3,
                        help="Warm repetitions per case after one cold call (default 3).")
    parser.add_argument("--json-out", type=Path, default=None, metavar="PATH",
                        help="Also write machine-readable results to PATH.")
    parser.add_argument("--enforce", action="store_true",
                        help="Exit 1 if any preview case's warm p50 exceeds the threshold "
                             "(default off: always exit 0 with a report).")
    parser.add_argument("--threshold-ms", type=float, default=ENFORCE_THRESHOLD_MS,
                        help="--enforce threshold in ms (default 300).")
    return parser


def _order(legs: list[dict], **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "underlying": UNDERLYING,
        "expiry": EXPIRY,
        "source": "replay",
        "entryTs": ENTRY_TS,
        "legs": legs,
        "slippageTicks": 0,
        "name": "bench replay",
        "notes": "bench_replay seed",
    }
    body.update(overrides)
    return body


def _leg(action: str, opt: str, strike: float) -> dict[str, Any]:
    return {"action": action, "opt": opt, "strike": strike, "lots": 1}


# --- harness (lazy app import; keeps module import side-effect free) ---


def _seed(session) -> None:
    from datetime import datetime as _dt

    from db.models.option_snapshot import OptionChainSnapshot

    for offset in range(SEED_MINUTES):
        minute = 47 + offset
        hour = 9 + minute // 60
        ts = _dt.fromisoformat(f"{SESSION}T{hour:02d}:{minute % 60:02d}:00")
        for strike in STRIKES:
            ce = 2.5 if strike == 82.5 else 0.9
            pe = 0.7 if strike == 82.5 else 1.4
            drift = 1.0 + offset * 0.001  # tiny deterministic walk; prices stay fixed
            for side, ltp in (("CE", ce), ("PE", pe)):
                session.add(OptionChainSnapshot(
                    ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=strike,
                    side=side, ltp=ltp * drift, iv=18.0, oi=1200, volume=80,
                    spot=SPOT, session_date=SESSION, quotes_live=False,
                    iv_source="upstox",
                ))
    session.commit()


def run_bench(runs: int) -> dict[str, Any]:
    # Force the network-free configuration before any app module imports.
    os.environ["CI_MODE"] = "1"
    os.environ["SKIP_ALEMBIC"] = "1"
    os.environ["OPTIONS_PAPER_UPSTOX_HISTORY"] = "0"

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    from fastapi.testclient import TestClient

    from api_server_fastapi import app
    from api.auth import get_current_user
    from api.options_paper import service
    from db.database import Base, get_db
    from db.models import User
    from tests.helpers.db import import_all_models

    try:
        from options_paper import spec as paper_spec
    except Exception:
        paper_spec = None

    def clear_caches() -> None:
        try:
            service._clear_sessions_cache()
        except Exception:
            pass
        try:
            service._clear_replay_cache()
        except Exception:
            pass
        try:
            from options_paper.replay_data import _clear_file_rows_cache
            _clear_file_rows_cache()
        except Exception:
            pass

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    import_all_models()
    Base.metadata.create_all(bind=engine)
    SessionFactory = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    seed = SessionFactory()
    try:
        seed.add(User(
            email="test@example.com", hashed_password="bench",
            display_name="Bench User", is_active=True, id=1,
        ))
        seed.commit()
        _seed(seed)
    finally:
        seed.close()

    # Same seams tests/api/test_options_paper_api.py patches: no live listing,
    # no master lot lookup, clock pinned before the seeded expiry.
    service.get_lot = lambda symbol: 1000  # noqa: E731 - bench seam, test idiom
    if paper_spec is not None and hasattr(paper_spec, "_live_listing"):
        paper_spec._live_listing = lambda symbol: []  # noqa: E731
    service._now = lambda: datetime.fromisoformat(FROZEN_NOW)  # noqa: E731
    clear_caches()

    bench_user = User(
        email="test@example.com", hashed_password="bench",
        display_name="Bench User", is_active=True, id=1,
    )

    def override_get_db():
        session = SessionFactory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: bench_user
    # No `with`: entering the lifespan would start background/network tasks
    # (same reason tests/api conftest avoids it). raise_server_exceptions off
    # so an endpoint 500 is a reported row, not a harness crash.
    client = TestClient(app, raise_server_exceptions=False)

    def timed(method: str, path: str, **kwargs: Any):
        started = time.perf_counter()
        try:
            response = client.request(method, path, **kwargs)
        except Exception as exc:
            return (time.perf_counter() - started) * 1000.0, None, 0, None, f"{type(exc).__name__}: {exc}"
        elapsed = (time.perf_counter() - started) * 1000.0
        try:
            payload = response.json()
        except Exception:
            payload = None
        return elapsed, response.status_code, len(response.content), payload, None

    def measure(name: str, kind: str, call: Callable[[], tuple], *, clear_first: bool = False) -> dict[str, Any]:
        case: dict[str, Any] = {
            "name": name, "count_kind": kind, "status": "ok",
            "cold_ms": None, "warm_p50_ms": None, "warm_max_ms": None,
            "warm_samples_ms": [], "bytes": None, "count": None,
            "cold_status": None, "warm_statuses": [], "error": None,
        }
        if clear_first:
            clear_caches()
        cold_ms, cold_status, cold_bytes, cold_payload, cold_err = call()
        case["cold_ms"] = round(cold_ms, 3)
        case["cold_status"] = cold_status
        warm: list[float] = []
        errors: list[str] = []
        last_payload, last_bytes = cold_payload, cold_bytes
        if cold_err:
            errors.append(f"cold: {cold_err}")
        elif cold_status != 200:
            errors.append(f"cold: HTTP {cold_status}")
        for _ in range(runs):
            ms, status, nbytes, payload, err = call()
            warm.append(round(ms, 3))
            case["warm_statuses"].append(status)
            if err:
                errors.append(f"warm: {err}")
            elif status != 200:
                errors.append(f"warm: HTTP {status}")
            else:
                last_payload, last_bytes = payload, nbytes
        case["warm_samples_ms"] = warm
        case["warm_p50_ms"] = round(p50_ms(warm), 3) if p50_ms(warm) is not None else None
        case["warm_max_ms"] = round(max_ms(warm), 3) if max_ms(warm) is not None else None
        case["bytes"] = last_bytes if last_payload is not None else cold_bytes
        case["count"] = extract_count(last_payload, kind)
        if errors:
            case["status"] = "error"
            case["error"] = errors[0][:240]
        return case

    def skipped(name: str, kind: str, reason: str) -> dict[str, Any]:
        return {
            "name": name, "count_kind": kind, "status": "skipped",
            "cold_ms": None, "warm_p50_ms": None, "warm_max_ms": None,
            "warm_samples_ms": [], "bytes": None, "count": None,
            "cold_status": None, "warm_statuses": [], "error": None,
            "reason": reason,
        }

    cases: list[dict[str, Any]] = []
    try:
        # Untimed setup: place the replay position the frames case replays.
        position_id: int | None = None
        setup_reason: str | None = None
        setup_body = _order([_leg("BUY", "CE", 82.5), _leg("SELL", "CE", 85.0)])
        _, setup_status, _, setup_payload, setup_err = timed(
            "POST", "/api/options-paper/orders", json=setup_body
        )
        if setup_err or setup_status != 200:
            setup_reason = f"setup replay order failed (HTTP {setup_status}, {setup_err or ''})"
        else:
            position = (setup_payload or {}).get("position") or {}
            position_id = position.get("id")
            if not isinstance(position_id, int):
                setup_reason = "setup replay order returned no position id"
    except Exception as exc:
        position_id = None
        setup_reason = f"setup raised {type(exc).__name__}: {exc}"

    cases.append(measure(
        "sessions_filtered", "sessions",
        lambda: timed("GET", "/api/options-paper/replay/sessions",
                      params={"underlying": UNDERLYING}),
        clear_first=True,
    ))
    cases.append(measure(
        "sessions_full", "sessions",
        lambda: timed("GET", "/api/options-paper/replay/sessions"),
        clear_first=True,
    ))
    preview_1 = _order([_leg("BUY", "CE", 82.5)], dryRun=True, name="bench 1-leg")
    cases.append(measure(
        "preview_1leg", "frames",
        lambda: timed("POST", "/api/options-paper/orders", json=preview_1),
        clear_first=True,
    ))
    preview_4 = _order(
        [_leg("BUY", "CE", 82.5), _leg("SELL", "CE", 85.0),
         _leg("BUY", "PE", 82.5), _leg("SELL", "PE", 85.0)],
        dryRun=True, name="bench 4-leg",
    )
    cases.append(measure(
        "preview_4leg", "frames",
        lambda: timed("POST", "/api/options-paper/orders", json=preview_4),
        clear_first=True,
    ))
    if position_id is not None:
        cases.append(measure(
            "replay_frames", "frames",
            lambda: timed("GET", f"/api/options-paper/replay/{position_id}"),
            clear_first=True,
        ))
    else:
        cases.append(skipped(
            "replay_frames", "frames",
            setup_reason or "no seeded position (setup did not produce one)",
        ))
    cases.append(measure(
        "chain_at", "chain",
        lambda: timed("GET", "/api/options-paper/chain-at", params={
            "underlying": UNDERLYING, "date": SESSION, "time": "09:48",
        }),
        clear_first=True,
    ))

    try:
        client.close()
    finally:
        app.dependency_overrides.clear()
        engine.dispose()

    from options_paper.replay_data import upstox_history_enabled

    return {
        "schema": "bench_replay/v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "transport": "in-process TestClient (no port, no network)",
        "upstox_history_enabled": bool(upstox_history_enabled()),
        "git": git_snapshot(),
        "fixture": {
            "underlying": UNDERLYING, "expiry": EXPIRY, "session": SESSION,
            "entry_ts": ENTRY_TS, "seed_minutes": SEED_MINUTES,
            "strikes": list(STRIKES), "spot": SPOT,
            "seeded_position_id": position_id,
            "setup_reason": setup_reason,
            "note": "Synthetic DB-snapshot session mirroring "
                    "tests/api/test_options_paper_api.py; sessions_full additionally "
                    "walks the real recorded-tape tree (no file/provider patch).",
        },
        "runs": runs,
        "cases": cases,
        "threshold_ms": ENFORCE_THRESHOLD_MS,
    }


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.runs < 1:
        build_parser().error("--runs must be >= 1")
    report: dict[str, Any]
    try:
        report = run_bench(args.runs)
    except Exception as exc:  # a harness failure is a reported row, not a crash
        traceback.print_exc()
        report = {
            "schema": "bench_replay/v1",
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "transport": "in-process TestClient (no port, no network)",
            "git": git_snapshot(),
            "fixture": {"note": "harness failed before/during cases"},
            "runs": args.runs,
            "cases": [{
                "name": "harness", "count_kind": "frames", "status": "error",
                "cold_ms": None, "warm_p50_ms": None, "warm_max_ms": None,
                "warm_samples_ms": [], "bytes": None, "count": None,
                "cold_status": None, "warm_statuses": [],
                "error": f"{type(exc).__name__}: {exc}"[:240],
            }],
            "threshold_ms": args.threshold_ms,
        }
    report["threshold_ms"] = args.threshold_ms
    failures = preview_enforce_failures(report["cases"], args.threshold_ms)
    report["enforce_failures"] = failures

    git = report.get("git") or {}
    print(f"bench_replay  transport=in-process  runs(warm)={args.runs}")
    print(f"git HEAD={git.get('head')} dirty_count={git.get('dirty_count')}")
    for rel, digest in (git.get("files") or {}).items():
        print(f"  sha256 {rel} = {digest}")
    if git.get("relevant_dirty"):
        print(f"  relevant dirty: {git['relevant_dirty']}")
    fixture = report.get("fixture") or {}
    if fixture.get("note"):
        print(f"fixture: {fixture['note']}")
    print(render_table(report["cases"]))
    for case in report["cases"]:
        if case.get("status") != "ok":
            print(f"  {case['name']}: {case.get('reason') or case.get('error')}")
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote {args.json_out}")
    if args.enforce and failures:
        print(f"ENFORCE FAIL: warm preview p50 > {args.threshold_ms:g} ms: {', '.join(failures)}",
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
