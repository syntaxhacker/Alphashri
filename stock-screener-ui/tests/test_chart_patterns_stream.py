"""SSE streaming tests for /api/chart-patterns results/watch streams.

Parses the SSE body (``event: <name>`` / ``data: <json>`` frames), asserting:
meta arrives before any item, streamed items match the batch endpoint shape
(byte-identical per card), and ``done`` is last. A gated candle fetch proves
results items stream progressively (fast cards arrive while a slow fetch is
still blocked) rather than all at the end.
"""
import asyncio
import contextlib
import json
import queue
import threading
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router
from chart_patterns import jobs, store
from db.database import get_db

pytestmark = pytest.mark.unit


class _FakeUser:
    id = 1
    email = "qa@test.com"


def _make_df(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    base = np.linspace(100.0, 130.0, n)
    return pd.DataFrame(
        {"open": base, "high": base + 1.0, "low": base - 1.0, "close": base, "volume": 1000.0},
        index=idx,
    )


def _hit(symbol: str, name: str = "Test Co") -> dict:
    return {
        "symbol": symbol,
        "name": name,
        "timeframe": "1D",
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 78.4,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 129.8,
        "end_price": 112.6,
        "breakout_level": 112.6,
        "target": 129.6,
        "stop": 102.5,
        "rr": 1.7,
        "bars_ago": 1,
        "volume_confirmed": True,
        "trendlines": [[{"t": "2026-04-26", "price": 129.8}, {"t": "2026-09-26", "price": 112.6}]],
        "notes": "synthetic",
    }


def _armed_row(symbol: str) -> dict:
    return {
        "symbol": symbol,
        "setup_id": "breakout",
        "trigger_level": 100.0,
        "invalidate_level": 90.0,
        "base_days": 70,
        "range_pct": 10.0,
        "confidence": 80.0,
        "status": "forming",
        "end_date": "2026-09-26",
        "fresh": False,
    }


@pytest.fixture
def cp_client(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


def _parse_sse(body: str) -> list:
    """Split an SSE body into ``(event, data)`` frames (heartbeats kept)."""
    events = []
    for chunk in body.split("\n\n"):
        chunk = chunk.strip()
        if not chunk:
            continue
        name, data = None, None
        for line in chunk.splitlines():
            if line.startswith("event:"):
                name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data = line.split(":", 1)[1].strip()
        events.append((name, json.loads(data) if data else None))
    return events


def _parse_one(frame: str):
    parsed = _parse_sse(frame)
    assert len(parsed) == 1, f"expected one SSE frame, got: {frame!r}"
    return parsed[0]


def _no_heartbeat(events: list) -> list:
    return [(name, data) for name, data in events if name != "heartbeat"]




def test_results_stream_meta_items_done_match_batch(cp_client, monkeypatch):
    store.save_job({
        "job_id": "cpj_stream", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 500, "done": 500,
    })
    store.save_hits("cpj_stream", [_hit("AAA"), _hit("BBB", name="B Co"), _hit("CCC")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    batch = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_stream"})
    assert batch.status_code == 200
    batch_items = {item["symbol"]: item for item in batch.json()["items"]}

    resp = cp_client.get("/api/chart-patterns/results/stream", params={"job_id": "cpj_stream"})
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events, "expected SSE frames"

    # meta arrives before any item.
    assert events[0][0] == "meta"
    meta = events[0][1]
    assert meta["total"] == batch.json()["total"] == 3
    assert meta["summary"] == batch.json()["summary"]
    assert meta["data_through"] == batch.json()["data_through"]

    # done is last; every card streams exactly once.
    assert events[-1] == ("done", {})
    streamed = [data for name, data in events[1:-1]]
    assert all(name == "item" for name, _ in events[1:-1])
    assert {item["symbol"] for item in streamed} == {"AAA", "BBB", "CCC"}

    # Streamed cards are byte-identical (same dict) to the batch items.
    for item in streamed:
        assert item == batch_items[item["symbol"]]

    # Well-formed card shape.
    for item in streamed:
        assert item["candles"] and item["last_close"] is not None


def test_results_stream_items_arrive_progressively(monkeypatch):
    """Fast cards stream while a slow candle fetch is still blocked."""
    gate = threading.Event()

    def _fetch(symbol, timeframe, **kwargs):
        if symbol == "SLOW":
            assert gate.wait(timeout=10), "SLOW fetch must be released by the test"
        return _make_df(80)

    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", _fetch)
    items = [_hit("SLOW"), _hit("FAST"), _hit("MID")]

    async def _main():
        gen = cp_api._results_sse_events(
            [dict(it) for it in items], default_timeframe="1D", lookback_bars=None,
            total=3, summary={}, data_through=None, request=None,
        )
        events = [_parse_one(await gen.__anext__())]
        # SLOW is still blocked on the gate: the next frame must already be a
        # fast card, proving items stream as each enrichment completes.
        nxt = _parse_one(await asyncio.wait_for(gen.__anext__(), timeout=10))
        events.append(nxt)
        assert nxt[0] == "item" and nxt[1]["symbol"] in ("FAST", "MID")
        gate.set()
        async for frame in gen:
            events.append(_parse_one(frame))
        return events

    events = asyncio.run(_main())
    try:
        assert events[0][0] == "meta"
        assert events[-1] == ("done", {})
        assert {data["symbol"] for name, data in events if name == "item"} == {"SLOW", "FAST", "MID"}
        assert not [e for e in events if e[0] == "error"]
    finally:
        gate.set()


def test_results_stream_empty_results_meta_then_done(cp_client, monkeypatch):
    store.save_job({
        "job_id": "cpj_stream_empty", "universe": "nifty500", "timeframe": "1D",
        "status": "completed",
    })
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    resp = cp_client.get(
        "/api/chart-patterns/results/stream",
        params={"job_id": "cpj_stream_empty", "pattern_id": "does_not_exist"},
    )
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0][0] == "meta"
    assert events[0][1]["total"] == 0
    assert events[-1] == ("done", {})


def test_results_stream_store_failure_emits_error(cp_client, monkeypatch):
    def _boom(*args, **kwargs):
        raise RuntimeError("store exploded")

    monkeypatch.setattr(store, "query_results", _boom)

    resp = cp_client.get("/api/chart-patterns/results/stream", params={"job_id": "cpj_any"})
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert len(events) == 1
    assert events[0][0] == "error"
    assert events[0][1]["message"] == "enrichment failed"
    assert "store exploded" not in resp.text
    # The batch twin maps the same store failure to a fixed-detail 503
    # instead of propagating (or faking an empty 200).
    batch = cp_client.get("/api/chart-patterns/results", params={"job_id": "cpj_any"})
    assert batch.status_code == 503
    assert batch.json()["detail"] == "Failed to load pattern results"




def test_results_stream_cap_follows_results_max_limit(monkeypatch):
    """The stream cap tracks ``RESULTS_MAX_LIMIT`` instead of a hard-coded 1000."""
    monkeypatch.setattr(cp_api, "_item_fetch_key", lambda *a, **k: None)
    monkeypatch.setattr(cp_api, "_finalize_item", lambda item, df, **kw: item)
    items = [_hit(f"S{i}") for i in range(1005)]

    def _item_count() -> int:
        async def _main():
            frames = [
                frame
                async for frame in cp_api._results_sse_events(
                    items, default_timeframe="1D", lookback_bars=None,
                    total=len(items), summary={}, data_through=None, request=None,
                )
                if frame.startswith("event: item")
            ]
            return len(frames)

        return asyncio.run(_main())

    assert _item_count() == 1000
    monkeypatch.setattr(cp_api.config, "RESULTS_MAX_LIMIT", 2000)
    assert _item_count() == 1005


def test_watch_stream_live_rows(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", lambda *a, **k: None)
    monkeypatch.setattr(
        cp_api.watch_mod, "arm",
        lambda setup_id, **kw: [_armed_row("AAA"), _armed_row("BBB")],
    )

    def _live(rows, min_rel_volume=0.7):
        return [dict(r, state="triggered", ltp=101.0, rel_volume=1.2, vol_adj=1.1,
                     pct_to_trigger=1.0) for r in rows]

    monkeypatch.setattr(cp_api.watch_mod, "live", _live)

    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout"})
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]
    events = _no_heartbeat(_parse_sse(resp.text))

    # First meta is immediate and unchanged.
    assert events[0] == ("meta", {"setup": "breakout", "min_rel_volume": 0.7})
    # A second meta arrives after arm, carrying the expected total.
    metas = [data for name, data in events if name == "meta"]
    assert metas[1] == {"setup": "breakout", "min_rel_volume": 0.7, "total": 2}
    assert events[-1] == ("done", {})
    items = [data for name, data in events if name == "item"]
    assert len(items) == 2
    assert {row["symbol"] for row in items} == {"AAA", "BBB"}
    for row in items:
        assert row["state"] == "triggered"
        assert row["ltp"] == 101.0
        assert row["trigger_level"] == 100.0


def test_watch_stream_chunks_live_calls(cp_client, monkeypatch):
    """150 armed rows → ``watch.live`` called ceil(150/50) == 3 times (not 150),
    exactly 150 items stream, then done. The second meta carries ``total``."""
    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", lambda *a, **k: None)
    rows = [_armed_row(f"S{i:03d}") for i in range(150)]
    calls = {"n": 0}
    sizes = []

    def _live(rows, min_rel_volume=0.7):
        calls["n"] += 1
        sizes.append(len(rows))
        return [dict(r, state="triggered", ltp=101.0, rel_volume=1.2, vol_adj=1.1,
                     pct_to_trigger=1.0) for r in rows]

    monkeypatch.setattr(cp_api.watch_mod, "arm", lambda setup_id, **kw: rows)
    monkeypatch.setattr(cp_api.watch_mod, "live", _live)

    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout"})
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0] == ("meta", {"setup": "breakout", "min_rel_volume": 0.7})
    metas = [data for name, data in events if name == "meta"]
    assert metas[1] == {"setup": "breakout", "min_rel_volume": 0.7, "total": 150}
    items = [data for name, data in events if name == "item"]
    assert len(items) == 150
    assert {r["symbol"] for r in items} == {f"S{i:03d}" for i in range(150)}
    assert events[-1] == ("done", {})
    assert calls["n"] == 3
    assert sorted(sizes) == [50, 50, 50]


def test_watch_stream_stop_ends_stream(monkeypatch):
    """Client stop mid-stream halts production: with ``live`` blocked, stopping
    before any chunk completes yields ``end`` with no items, and releasing
    ``live`` lets the pool drain and the worker exit (no deadlock)."""
    rows = [_armed_row(f"S{i:03d}") for i in range(60)]  # 2 chunks: 50 + 10
    started = threading.Event()
    release = threading.Event()

    def _live(rows, min_rel_volume=0.7):
        started.set()
        release.wait(timeout=5)
        return [dict(r, state="triggered") for r in rows]

    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", lambda *a, **k: None)
    monkeypatch.setattr(cp_api.watch_mod, "arm", lambda setup_id, **kw: rows)
    monkeypatch.setattr(cp_api.watch_mod, "live", _live)

    out: queue.Queue = queue.Queue()
    stop = threading.Event()
    worker = threading.Thread(
        target=cp_api._stream_watch_live_worker,
        kwargs={"rows": rows, "min_rel_volume": 0.7, "out": out, "stop": stop},
        daemon=True,
    )
    worker.start()
    assert started.wait(timeout=5), "both chunked live() calls should be in flight"
    stop.set()  # stop before either chunk completes
    release.set()  # unblock live so the pool can drain
    kind, payload = out.get(timeout=5)
    assert kind == "end", f"expected terminator after stop, got {kind!r}"
    assert out.qsize() == 0  # no items emitted once stopped
    worker.join(timeout=5)
    assert not worker.is_alive()


def test_watch_stream_snapshot_path_skips_arm_live(cp_client, monkeypatch):
    snap_rows = [dict(_armed_row("AAA"), state="armed", ltp=None, pct_to_trigger=None)]

    def _snap(*args, **kwargs):
        return {"items": [dict(r) for r in snap_rows]}

    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", _snap)

    def _boom(*args, **kwargs):
        raise AssertionError("arm/live must not run when a snapshot exists")

    monkeypatch.setattr(cp_api.watch_mod, "arm", _boom)
    monkeypatch.setattr(cp_api.watch_mod, "live", _boom)

    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout"})
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0][0] == "meta"
    assert events[-1] == ("done", {})
    assert [data for name, data in events[1:-1] if name == "item"] == snap_rows


def test_watch_stream_unknown_setup_404(cp_client):
    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "nope"})
    assert resp.status_code == 404


def test_watch_stream_live_failure_emits_error(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", lambda *a, **k: None)
    monkeypatch.setattr(cp_api.watch_mod, "arm", lambda setup_id, **kw: [_armed_row("AAA")])

    def _boom(rows, min_rel_volume=0.7):
        raise RuntimeError("live exploded")

    monkeypatch.setattr(cp_api.watch_mod, "live", _boom)

    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout"})
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0][0] == "meta"
    assert events[-1][0] == "error"
    assert events[-1][1]["message"] == "enrichment failed"
    assert "live exploded" not in resp.text
    assert not [e for e in events if e[0] == "done"]


def test_watch_stream_empty_arm_meta_then_done(cp_client, monkeypatch):
    monkeypatch.setattr(cp_api.watch_mod, "get_snapshot", lambda *a, **k: None)
    monkeypatch.setattr(cp_api.watch_mod, "arm", lambda setup_id, **kw: [])

    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout"})
    assert resp.status_code == 200
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0][0] == "meta"
    assert events[-1] == ("done", {})




@pytest.fixture
def gz_stream_client(test_db_engine):
    """Router app with the production gzip wiring; streams stay uncompressed."""
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()

    app = FastAPI()
    app.include_router(router)
    app.add_middleware(
        GZipMiddleware,
        minimum_size=1024,
        exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
    )

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


async def test_drain_never_pins_the_default_executor():
    """An open SSE drain must not consume a shared executor worker.

    It used to await ``run_in_executor(None, out.get(timeout=15))``; one worker
    per open stream starved every unrelated ``asyncio.to_thread`` caller.
    """
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=1))
    out: queue.Queue = queue.Queue()
    stop = threading.Event()
    agen = cp_api._drain_stream_queue(out, None, stop)
    pending = asyncio.ensure_future(agen.__anext__())
    try:
        await asyncio.sleep(0.05)  # let the drain enter its wait
        assert await asyncio.wait_for(
            asyncio.to_thread(lambda: "free"), timeout=1.0
        ) == "free"
    finally:
        out.put(("end", None))
        with contextlib.suppress(Exception):
            await asyncio.wait_for(pending, timeout=2.0)
        await agen.aclose()


def test_stream_is_excluded_from_gzip_and_delivers_events(gz_stream_client, monkeypatch):
    """``text/event-stream`` is pinned in the excluded types: no compression,
    no buffering — events arrive as before even when gzip is advertised."""
    store.save_job({
        "job_id": "cpj_gz_stream", "universe": "nifty500", "timeframe": "1D",
        "status": "completed", "total": 500, "done": 500,
    })
    store.save_hits("cpj_gz_stream", [_hit("AAA"), _hit("BBB", name="B Co")])
    monkeypatch.setattr(cp_api.candles, "fetch_for_timeframe", lambda *a, **k: _make_df(80))

    resp = gz_stream_client.get(
        "/api/chart-patterns/results/stream",
        params={"job_id": "cpj_gz_stream"},
        headers={"Accept-Encoding": "gzip"},
    )
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]
    assert "content-encoding" not in resp.headers
    events = _no_heartbeat(_parse_sse(resp.text))
    assert events[0][0] == "meta"
    assert events[-1] == ("done", {})
    assert {data["symbol"] for name, data in events[1:-1]} == {"AAA", "BBB"}
