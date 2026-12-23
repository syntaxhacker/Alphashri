#!/usr/bin/env python3
"""Dev-only in-app live simulation: replay real 1m bars through the live loop.

No standalone demo page: this drives the REAL live pieces of the app
(``chart_patterns.live.RingStore`` / ``LiveEngine`` / ``assign_tiers`` /
``collect_closed`` / ``dispatch_jobs``, the live loop's hit sink and its
``save_hits_batch`` persistence) against a PRIVATE API instance, so the normal
UI (Live Intraday universe, results stream, chart dock) updates exactly as it
does when the market feed delivers bars.

Why a launcher: the private API must never call Upstox/TV or drain the seed
queue. ``serve`` installs fake upstream candle fetchers (serving the same
replay bars from memory) before the app is imported, points the app at a
scratch SQLite DB and runs with ``CI_MODE=1`` (no background market tasks).

Subcommands
-----------
``serve``  run the private API (default 127.0.0.1:8899) with fake upstreams
``feed``   feed bars through the real live engine and persist hits via the
           live loop's own sink

Typical session (all paths private; never the shared dev app on 8765/5173)::

    # terminal 1: private API on :8899 with its own DB
    stock-screener-ui/.venv/bin/python scripts/dev/simulate_live_feed.py serve \
        --port 8899 \
        --db /workspaces/live-patterns-inapp/scratch/sim.db \
        --bars JIOFIN=/workspaces/live-patterns-1m/bars-JIOFIN.json

    # terminal 2: private Vite on :5299, proxying same-origin to :8899
    cd stock-screener-ui
    VITE_PROXY_TARGET=http://127.0.0.1:8899 bun run dev -- --host 127.0.0.1 --port 5299

    # open http://127.0.0.1:5299/patterns?universe=live&tf=5m&view=grid
    # (login qa@test.com / qa123)

    # terminal 3: feed the bars (400 bars: first 300 without delay so the
    # rings are warm, then the last 100 at 0.5s/bar so hits arrive visibly)
    stock-screener-ui/.venv/bin/python scripts/dev/simulate_live_feed.py feed \
        --db /workspaces/live-patterns-inapp/scratch/sim.db \
        --bars JIOFIN=/workspaces/live-patterns-1m/bars-JIOFIN.json \
        --warmup-bars 300 --interval 0.5

The ``--bars`` spec is ``SYMBOL=PATH`` (repeatable; bare ``PATH`` takes the
symbol from the payload). The payload is ``{"candles": [{t,o,h,l,c,v}]}`` or
a plain candle list; timestamps may be ISO strings or epoch seconds.

Each 1-minute timestamp is one tick: every symbol's bar for that minute is
appended through ``LiveEngine.collect_closed`` first, then the collected
``(symbol, timeframe)`` jobs are dispatched once through
``LiveEngine.dispatch_jobs`` -- the same phase-1/phase-2 split as
``chart_patterns.live.poll_i1_once``. Buffered hits are flushed after the
dispatch through the live loop's own sink (``_pattern_live_save_hits_sync``
from ``api_server_fastapi``, which owns the daily ``cpj_live_*`` job, the
identity upsert, retention and ``save_hits_batch``), exactly like
``pattern_live_task`` does once per poll cycle.

Safety: ``serve``/``feed`` refuse to point at the shared dev database
(``stock-screener-ui/db/alphashri.db``) and ``serve`` never starts the live
loop's own poller (``PATTERN_LIVE_ENABLED=0``) -- this script is the feed.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Sequence

APP_DIR = Path(__file__).resolve().parents[2]
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

#: The shared dev database. Never a target: the shared dev app reads it.
SHARED_DEV_DB = APP_DIR / "db" / "alphashri.db"

#: Default replay payload (the real 1m bars shipped with the dev harness).
DEFAULT_BARS_FILE = Path("/workspaces/live-patterns-1m/bars-JIOFIN.json")

#: Default QA login the dev seed creates (qa@test.com/qa123).
QA_EMAIL = "qa@test.com"
QA_PASSWORD = "qa123"

#: One 1m tick per timestamp; ``--warmup-bars`` counts these ticks.
Tick = list[tuple[str, dict]]


# ---------------------------------------------------------------------------
# Bar loading / tick grouping (pure, no app imports)
# ---------------------------------------------------------------------------


def _parse_ts(value: Any) -> datetime:
    """ISO string / epoch seconds / datetime -> tz-aware UTC datetime."""
    if isinstance(value, datetime):
        ts = value
    elif isinstance(value, (int, float)):
        ts = datetime.fromtimestamp(float(value), tz=timezone.utc)
    else:
        raw = str(value).strip()
        if raw.isdigit():
            ts = datetime.fromtimestamp(float(raw), tz=timezone.utc)
        else:
            ts = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(timezone.utc)


def load_bar_file(path: Path | str) -> tuple[str | None, list[dict]]:
    """Read one replay payload -> (symbol from payload or None, sorted bars).

    Each bar is ``{ts, open, high, low, close, volume}`` with a UTC datetime
    ``ts``; duplicates are dropped keeping the last and bars are time-sorted
    (the live append path requires strictly increasing timestamps).
    """
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    symbol = None
    if isinstance(payload, dict):
        symbol = payload.get("symbol")
        rows = payload.get("candles")
        if rows is None:
            rows = payload.get("bars")
    else:
        rows = payload
    if not isinstance(rows, list):
        raise ValueError(f"{path}: payload has no candle list")
    bars: dict[datetime, dict] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        ts = _parse_ts(row.get("t", row.get("ts", row.get("timestamp"))))
        bars[ts] = {
            "ts": ts,
            "open": float(row["o"] if "o" in row else row["open"]),
            "high": float(row["h"] if "h" in row else row["high"]),
            "low": float(row["l"] if "l" in row else row["low"]),
            "close": float(row["c"] if "c" in row else row["close"]),
            "volume": float(row.get("v", row.get("volume", 0.0)) or 0.0),
        }
    ordered = [bars[ts] for ts in sorted(bars)]
    return (str(symbol).strip().upper() if symbol else None), ordered


def parse_bars_spec(spec: str) -> tuple[str | None, Path]:
    """``SYMBOL=PATH`` or ``PATH`` -> (explicit symbol or None, path)."""
    if "=" in spec:
        symbol, _, raw_path = spec.partition("=")
        symbol = symbol.strip().upper()
        if symbol and raw_path.strip():
            return symbol, Path(raw_path.strip())
    return None, Path(spec)


def load_bars_series(specs: Sequence[str]) -> dict[str, list[dict]]:
    """Load every ``--bars`` spec -> ``{symbol: [bars]}`` (symbol upper-cased).

    A bare path uses the payload's ``symbol`` (file stem fallback so a
    symbol-less payload still gets a usable name).
    """
    series: dict[str, list[dict]] = {}
    for spec in specs:
        explicit, path = parse_bars_spec(spec)
        payload_symbol, bars = load_bar_file(path)
        symbol = explicit or payload_symbol or path.stem.upper()
        series.setdefault(symbol, []).extend(bars)
    for symbol, bars in series.items():
        series[symbol] = sorted(bars, key=lambda bar: bar["ts"])
    return series


def merge_ticks(series: dict[str, list[dict]]) -> list[Tick]:
    """Merge per-symbol bars into per-timestamp ticks, symbols in name order.

    One tick is what the live poll sees in one minute: every symbol's closed
    1m bar for that timestamp, appended before the shared detection dispatch.
    """
    events: list[tuple[datetime, str, dict]] = [
        (bar["ts"], symbol, bar)
        for symbol, bars in series.items()
        for bar in bars
    ]
    events.sort(key=lambda event: (event[0], event[1]))
    ticks: list[Tick] = []
    current_ts: datetime | None = None
    for ts, symbol, bar in events:
        if ts != current_ts:
            ticks.append([])
            current_ts = ts
        ticks[-1].append((symbol, bar))
    return ticks


def tail_ticks(ticks: Sequence[Tick], limit: int | None) -> list[Tick]:
    """Last ``limit`` ticks (None/<=0 keeps everything)."""
    if limit is None or int(limit) <= 0:
        return list(ticks)
    return list(ticks)[-int(limit):]


# ---------------------------------------------------------------------------
# Real engine + real dispatch/sink feed (app imports happen lazily)
# ---------------------------------------------------------------------------


def build_tiers(symbols: Iterable[str], tier: str = "T0") -> dict[str, str]:
    """Assign symbols to ``tier`` through the real ``live.assign_tiers``.

    ``TIER_TIMEFRAMES`` decides which timeframes may detect for a tier
    (T0/T1/T2: 5m/15m/1h/1D; T3: 15m/1h/1D; T4: 1h/1D), so a T0 symbol can
    detect on every closed timeframe the replay produces.
    """
    from chart_patterns.live import TIER_TIMEFRAMES, assign_tiers

    tier = str(tier or "T0").strip().upper()
    if tier not in TIER_TIMEFRAMES:
        raise ValueError(f"unknown tier {tier!r}; known: {sorted(TIER_TIMEFRAMES)}")
    slot = {
        "T0": "custom",
        "T1": "fo",
        "T2": "priority",
        "T3": "core",
        "T4": "fallback",
    }[tier]
    return dict(assign_tiers(**{slot: sorted({s.upper() for s in symbols})}))


def make_hit_sink(buffer: list):
    """The live loop's own buffering hit sink (local fallback if unavailable)."""
    try:
        from api_server_fastapi import _pattern_live_make_hit_sink

        return _pattern_live_make_hit_sink(buffer)
    except Exception:
        def _sink(*args, **kwargs):
            for candidate in args:
                if isinstance(candidate, dict):
                    buffer.append(candidate)
                elif isinstance(candidate, (list, tuple)):
                    buffer.extend(h for h in candidate if isinstance(h, dict))

        return _sink


def default_persist() -> Callable[[str, list[dict], Any], int]:
    """The live loop's hit-persistence function (DB first, JSONL fallback)."""
    from api_server_fastapi import _pattern_live_save_hits_sync

    return _pattern_live_save_hits_sync


def flush_hits(
    buffer: list,
    *,
    persist: Callable[[str, list[dict], Any], int] | None = None,
    log_dir: Path | str | None = None,
) -> int:
    """Persist buffered hits grouped by timeframe, like the live flush.

    Returns the number of rows saved by the sink. The buffer is cleared even
    when the sink fails (the real flush also never re-raises into the loop).
    """
    if not buffer:
        return 0
    hits = [hit for hit in buffer if isinstance(hit, dict)]
    buffer.clear()
    if not hits:
        return 0
    if persist is None:
        persist = default_persist()
    grouped: dict[str, list[dict]] = {}
    for hit in hits:
        tf = str(hit.get("timeframe") or hit.get("tf") or "1m")[:8]
        grouped.setdefault(tf, []).append(hit)
    saved = 0
    for tf, group in grouped.items():
        try:
            saved += int(persist(tf, group, log_dir) or 0)
        except Exception as exc:  # noqa: BLE001 - the live flush never re-raises
            print(f"[sim] hit flush failed tf={tf}: {exc}")
    return saved


@dataclass
class TickReport:
    """What one tick did: appended bars, closed TFs, detections, saved rows."""

    tick: int
    symbols: list[str] = field(default_factory=list)
    closed: list[tuple[str, str]] = field(default_factory=list)
    detected: int = 0
    saved: int = 0
    hits: list[dict] = field(default_factory=list)


def feed_tick(
    engine,
    buffer: list,
    bars_at_ts: Tick,
    *,
    tick: int = 0,
    persist: Callable[[str, list[dict], Any], int] | None = None,
    log_dir: Path | str | None = None,
) -> TickReport:
    """Append one minute across symbols, dispatch once, flush the sink.

    Mirrors ``poll_i1_once``: phase 1 collects closed TFs from every symbol
    (no detection yet), phase 2 dispatches them in one batch (the engine's
    ``hit_sink`` buffers), then the buffer is persisted through the real
    sink. Unknown (untiered) symbols still append to the store, as in the
    live poll.
    """
    report = TickReport(tick=tick)
    for symbol, bar in bars_at_ts:
        report.symbols.append(symbol)
        closed = engine.collect_closed(symbol, bar["ts"], bar) or []
        report.closed.extend((symbol, tf) for tf in closed)
    if report.closed:
        results, _stats = engine.dispatch_jobs(report.closed)
        if isinstance(results, dict):
            # Same "detections" meaning as poll_i1_once: hit dicts, not jobs.
            report.detected = sum(
                len(value) for value in results.values() if value is not None
            )
        report.hits = [hit for hit in buffer if isinstance(hit, dict)]
        report.saved = flush_hits(buffer, persist=persist, log_dir=log_dir)
    return report


def feed_bars(
    engine,
    buffer: list,
    ticks: Sequence[Tick],
    *,
    interval: float = 0.0,
    warmup_bars: int = 0,
    persist: Callable[[str, list[dict], Any], int] | None = None,
    log_dir: Path | str | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    on_tick: Callable[[TickReport], None] | None = None,
) -> list[TickReport]:
    """Feed ticks through ``feed_tick``; ``interval`` sleeps after each tick.

    ``warmup_bars`` ticks are fed back-to-back first (the market having been
    open for hours before the demo starts), so the rings reach a detectable
    state quickly. The sleep is injected (``sleep_fn``) so tests never sleep.
    """
    reports: list[TickReport] = []
    warmup = max(0, int(warmup_bars or 0))
    interval = max(0.0, float(interval or 0.0))
    for index, tick in enumerate(ticks):
        report = feed_tick(
            engine,
            buffer,
            tick,
            tick=index,
            persist=persist,
            log_dir=log_dir,
        )
        reports.append(report)
        if on_tick is not None:
            on_tick(report)
        if interval > 0 and index >= warmup:
            sleep_fn(interval)
    return reports


def build_engine(
    symbols: Iterable[str],
    *,
    tier: str = "T0",
    detect_fn: Callable | None = None,
    hit_sink: Callable | None = None,
    log_dir: Path | str | None = None,
):
    """Real ``RingStore`` + ``LiveEngine`` for the replay symbols."""
    from chart_patterns.live import LiveEngine, RingStore

    store = RingStore(log_dir=log_dir)
    tiers = build_tiers(symbols, tier)
    engine = LiveEngine(store, tiers, detect_fn=detect_fn, hit_sink=hit_sink)
    return engine, store, tiers


# ---------------------------------------------------------------------------
# Private-instance plumbing (env + fake upstreams)
# ---------------------------------------------------------------------------


def resolve_db_url(db: str | None) -> str:
    """SQLite URL for the private DB; refuses the shared dev database.

    ``--db`` wins over the ambient ``DATABASE_URL``; both are validated so a
    copy/pasted shared URL can never turn the simulation into a writer on the
    database the shared dev app reads.
    """
    raw = str(db or os.environ.get("DATABASE_URL") or "").strip()
    if not raw:
        raise SystemExit(
            "no private database: pass --db PATH (or set DATABASE_URL)"
        )
    if raw.startswith("sqlite:///"):
        path = Path(raw[len("sqlite:///"):])
    else:
        path = Path(raw)
    path = path.expanduser().resolve()
    try:
        shared = SHARED_DEV_DB.resolve()
    except OSError:  # pragma: no cover - path is a constant
        shared = SHARED_DEV_DB
    if path == shared:
        raise SystemExit(
            f"refusing to use the shared dev database {shared}; "
            "pass a scratch --db path"
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{path}"


def configure_app_env(db_url: str, *, log_dir: Path | str, port: int | None = None) -> None:
    """Point the app at the private DB and quiet dev defaults.

    Must run before any app import (config reads the environment at import).
    ``CI_MODE=1`` keeps the private API free of background market tasks, so
    no upstream websocket/recorder can start; ``PATTERN_LIVE_ENABLED=0``
    keeps the app's own live poller off even if CI_MODE is dropped -- the
    simulation is the feed.
    """
    os.environ["DATABASE_URL"] = db_url
    os.environ.setdefault("ENVIRONMENT", "local")
    os.environ.setdefault("CI_MODE", "1")
    os.environ.setdefault("SKIP_ALEMBIC", "1")
    os.environ["PATTERN_LIVE_ENABLED"] = "0"
    os.environ["PATTERN_LIVE_LOG_DIR"] = str(log_dir)
    if port is not None:
        os.environ["PORT"] = str(port)


def prepare_database() -> None:
    """Create the private schema if the scratch DB is empty."""
    import db.models  # noqa: F401 - register every table on Base.metadata
    from db.database import Base, engine

    Base.metadata.create_all(bind=engine)


def ensure_qa_user(email: str = QA_EMAIL, password: str = QA_PASSWORD) -> bool:
    """Create the dev QA login in the private DB when missing; True if added."""
    from api.auth import hash_password
    from db.database import SessionLocal
    from db.models import User

    session = SessionLocal()
    try:
        if session.query(User).filter(User.email == email).first() is not None:
            return False
        session.add(
            User(
                email=email,
                hashed_password=hash_password(password),
                display_name="QA Test User",
                is_active=True,
                is_admin=True,
            )
        )
        session.commit()
        return True
    finally:
        session.close()


def _bars_frame(bars: Sequence[dict]):
    """Replay bars as a tz-aware UTC OHLCV DataFrame."""
    import pandas as pd

    frame = pd.DataFrame(
        [
            {
                "open": bar["open"],
                "high": bar["high"],
                "low": bar["low"],
                "close": bar["close"],
                "volume": bar["volume"],
            }
            for bar in bars
        ],
        index=pd.DatetimeIndex([bar["ts"] for bar in bars]),
    )
    return frame.sort_index()


def _timeframe_minutes(tf: str) -> int | None:
    """Registered width in minutes for ``tf`` (None when unresolvable)."""
    try:
        from chart_patterns.timeframes import get_timeframe

        return int(get_timeframe(tf).minutes)
    except Exception:
        return None


def install_fake_upstreams(series: dict[str, list[dict]]) -> None:
    """Replace upstream candle fetchers with in-memory replay frames.

    The private API must never touch Upstox/TV: chart/card/detail reads get
    the replay bars resampled to the requested timeframe, and the batched 1m
    live snapshot returns nothing (no seed drain, no live poll input -- the
    separate ``feed`` process is the feed). Installed before
    ``api_server_fastapi`` is imported so no call site can capture the real
    functions first.
    """
    import pandas as pd

    import chart_patterns.candles as candles

    frames = {symbol: _bars_frame(bars) for symbol, bars in series.items()}

    def _frame_for(symbol: str, tf_id: str):
        frame = frames.get(str(symbol).strip().upper())
        if frame is None or frame.empty:
            return None
        tf = candles._canonical_timeframe(tf_id)
        minutes = _timeframe_minutes(tf)
        if tf == "1m" or not minutes:
            return frame
        if tf == "1D":
            ist = frame.index.tz_convert("Asia/Kolkata")
            daily = frame.groupby(ist.date).agg(
                {
                    "open": "first",
                    "high": "max",
                    "low": "min",
                    "close": "last",
                    "volume": "sum",
                }
            )
            index = pd.DatetimeIndex(
                [
                    pd.Timestamp(day.year, day.month, day.day, tz="Asia/Kolkata")
                    for day in daily.index
                ]
            ).tz_convert("UTC")
            daily.index = index
            return daily
        return candles._resample_session_binned(frame, minutes)

    def fake_fetch_for_timeframe(symbol, tf_id, *args, **kwargs):
        frame = _frame_for(symbol, tf_id)
        lookback = kwargs.get("lookback_bars")
        if frame is not None and lookback:
            frame = frame.tail(int(lookback))
        return frame

    candles.fetch_for_timeframe = fake_fetch_for_timeframe  # type: ignore[assignment]

    try:
        import market_data.market_data as market_data

        market_data.fetch_ohlc_batch_i1 = lambda symbols: {}  # type: ignore[assignment]
        market_data.fetch_candles = lambda *args, **kwargs: None  # type: ignore[assignment]
        market_data.fetch_candles_for_timeframe = (  # type: ignore[assignment]
            lambda symbol, tf_id, *args, **kwargs: _frame_for(symbol, str(tf_id))
        )
    except Exception as exc:  # pragma: no cover - defensive
        print(f"[sim] market_data stub skipped: {exc}")
    try:
        import chart_patterns.tail_refresh as tail_refresh

        tail_refresh.fetch_live_tail = (  # type: ignore[assignment]
            lambda *args, **kwargs: None
        )
    except Exception:  # pragma: no cover - optional module
        pass
    print(
        "[sim] fake upstreams installed (no Upstox/TV calls): "
        f"{', '.join(sorted(frames)) or 'no symbols'}"
    )


# ---------------------------------------------------------------------------
# Subcommands
# ---------------------------------------------------------------------------


def cmd_serve(args: argparse.Namespace) -> int:
    db_url = resolve_db_url(args.db)
    log_dir = Path(
        args.log_dir or (Path(db_url[len("sqlite:///"):]).parent / "live")
    ).expanduser().resolve()
    log_dir.mkdir(parents=True, exist_ok=True)
    configure_app_env(db_url, log_dir=log_dir, port=args.port)
    series = load_bars_series(args.bars)
    prepare_database()
    if not args.no_user and ensure_qa_user(args.email, args.password):
        print(f"[sim] created QA login {args.email}/{args.password}")
    install_fake_upstreams(series)

    import uvicorn

    print(
        f"[sim] private API on http://127.0.0.1:{args.port} db={db_url} "
        f"bars={len(series)} symbol(s)"
    )
    uvicorn.run(
        "api_server_fastapi:app",
        host="127.0.0.1",
        port=int(args.port),
        log_level=args.log_level,
    )
    return 0


def cmd_feed(args: argparse.Namespace) -> int:
    db_url = resolve_db_url(args.db)
    log_dir = Path(args.log_dir or (Path(db_url[len("sqlite:///"):]).parent / "live")).expanduser()
    log_dir.mkdir(parents=True, exist_ok=True)
    configure_app_env(db_url, log_dir=log_dir)
    if not args.verbose:
        # The real RingStore logs every incomplete forming bin it honestly
        # drops when a replay starts mid-session; that is expected here and
        # would drown the per-tick progress lines.
        import logging

        logging.getLogger("chart_patterns.live").setLevel(logging.ERROR)
    series = load_bars_series(args.bars)
    if not series:
        raise SystemExit("no bars: pass --bars SYMBOL=PATH")
    symbols = sorted(series)
    ticks = tail_ticks(merge_ticks(series), args.limit)

    buffer: list = []
    sink = make_hit_sink(buffer)
    engine, _store, tiers = build_engine(
        symbols, tier=args.tier, hit_sink=sink, log_dir=None
    )

    persist: Callable[[str, list[dict], Any], int] | None
    if args.no_save:
        persist = lambda tf, hits, log: 0  # noqa: E731 - dry run keeps the rest real
    else:
        prepare_database()
        persist = default_persist()

    print(
        f"[sim] symbols={symbols} tiers={tiers} ticks={len(ticks)} "
        f"interval={args.interval}s warmup={args.warmup_bars} db={db_url}"
    )

    totals = {"closed": 0, "detected": 0, "saved": 0}

    def _print_tick(report: TickReport) -> None:
        totals["closed"] += len(report.closed)
        totals["detected"] += report.detected
        totals["saved"] += report.saved
        if not report.closed:
            return
        closed = ", ".join(f"{sym}/{tf}" for sym, tf in report.closed)
        names = sorted(
            {
                str(hit.get("pattern_name") or hit.get("pattern_id") or "?")
                for hit in report.hits
            }
        )
        print(
            f"[sim] tick {report.tick:4d} closed=[{closed}] "
            f"detected={report.detected} saved={report.saved}"
            + (f" patterns={names}" if names else "")
        )

    started = time.monotonic()
    feed_bars(
        engine,
        buffer,
        ticks,
        interval=args.interval,
        warmup_bars=args.warmup_bars,
        persist=persist,
        log_dir=log_dir,
        on_tick=_print_tick,
    )
    elapsed = time.monotonic() - started
    print(
        f"[sim] done: ticks={len(ticks)} closed={totals['closed']} "
        f"detected={totals['detected']} saved={totals['saved']} "
        f"elapsed={elapsed:.1f}s log_dir={log_dir}"
    )
    return 0


def _add_common(parser: argparse.ArgumentParser, *, require_db: bool) -> None:
    parser.add_argument(
        "--db",
        required=require_db,
        help="private SQLite DB path or sqlite:/// URL (never the shared dev DB)",
    )
    parser.add_argument(
        "--bars",
        action="append",
        default=None,
        metavar="SYMBOL=PATH",
        help="replay payload (repeatable); default JIOFIN from the dev data dir",
    )
    parser.add_argument(
        "--log-dir",
        default=None,
        help="live log/hit-fallback dir (default: <db dir>/live)",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Dev-only in-app live simulation over the real live loop.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    serve = sub.add_parser(
        "serve", help="run a private API instance with fake upstreams"
    )
    _add_common(serve, require_db=True)
    serve.add_argument("--port", type=int, default=8899)
    serve.add_argument("--log-level", default="info")
    serve.add_argument("--email", default=QA_EMAIL)
    serve.add_argument("--password", default=QA_PASSWORD)
    serve.add_argument("--no-user", action="store_true", help="skip QA user seeding")
    serve.set_defaults(func=cmd_serve)

    feed = sub.add_parser(
        "feed", help="feed replay bars through the real live engine + sink"
    )
    _add_common(feed, require_db=True)
    feed.add_argument(
        "--tier", default="T0", help="live tier for the symbols (default T0)"
    )
    feed.add_argument(
        "--interval",
        type=float,
        default=0.5,
        help="seconds between ticks after warmup (default 0.5)",
    )
    feed.add_argument(
        "--warmup-bars",
        type=int,
        default=0,
        help="ticks fed back-to-back before pacing starts (default 0)",
    )
    feed.add_argument(
        "--limit",
        type=int,
        default=None,
        help="only the last N ticks (default: all)",
    )
    feed.add_argument(
        "--no-save",
        action="store_true",
        help="run detection but skip persistence (prints hits)",
    )
    feed.add_argument(
        "--verbose", action="store_true", help="keep the live store's warnings"
    )
    feed.set_defaults(func=cmd_feed)
    return parser


def _default_bars(value: list[str] | None) -> list[str]:
    if value:
        return value
    return [str(DEFAULT_BARS_FILE)]


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    args.bars = _default_bars(args.bars)
    return int(args.func(args) or 0)


if __name__ == "__main__":
    raise SystemExit(main())
