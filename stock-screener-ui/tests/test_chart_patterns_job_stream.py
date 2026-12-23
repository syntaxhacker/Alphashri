"""Tests for GET /api/chart-patterns/jobs/stream (scan job-status SSE)."""
import asyncio
import json
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns_job_stream as job_stream
from api.auth import get_current_user
from api.chart_patterns import router as chart_patterns_router
from chart_patterns import jobs, store
from db.database import get_db

pytestmark = pytest.mark.unit


def _wait_for(pred, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    job_stream.clear_subscribers()
    job_stream.clear_publish_state()
    try:
        yield factory
    finally:
        job_stream.clear_subscribers()
        job_stream.clear_publish_state()
        jobs.reset()
        store.reset_session_factory()


def _make_app():
    app = FastAPI()
    # Production order: api.chart_patterns is mounted immediately while the
    # job-stream router is included with defer=True, so /jobs/{job_id} is
    # registered BEFORE /jobs/stream. An unconstrained dynamic segment
    # therefore swallows the static SSE path (it used to answer 404 "job not
    # found"); the job-id path converter in api.chart_patterns must keep the
    # two apart.
    app.include_router(chart_patterns_router)
    app.include_router(job_stream.router)
    return app


@pytest.fixture
def client(cp_store):
    app = _make_app()
    factory = cp_store
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1, email="qa@test.com")

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def anon_client(cp_store):
    app = _make_app()
    app.dependency_overrides.pop(get_current_user, None)
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def _parse_frames(text: str):
    frames = []
    for block in text.strip().split("\n\n") if text.strip() else []:
        name, data = None, None
        for line in block.splitlines():
            if line.startswith("event:"):
                name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data = json.loads(line.split(":", 1)[1].strip())
        frames.append((name, data))
    return frames


def _seed_running_job():
    started = threading.Event()
    release = threading.Event()

    def runner(job_id):
        started.set()
        release.wait(10)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    dto = jobs.submit("nifty50", "1D")
    assert started.wait(5)
    assert jobs.get_job(dto["job_id"])["status"] == "running"
    return dto["job_id"], release


# --------------------------------------------------------------------------- #
# Gate (unit)
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("raw", ["0", "false", "no", "off", " FALSE ", "No"])
def test_sse_gate_disabled_values(monkeypatch, raw):
    assert job_stream.parse_sse_enabled(raw) is False
    monkeypatch.setenv("PATTERN_JOB_SSE_ENABLED", raw)
    assert job_stream.sse_enabled() is False


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", ""])
def test_sse_gate_enabled_values(raw):
    assert job_stream.parse_sse_enabled(raw) is True


def test_sse_gate_default_on(monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    assert job_stream.parse_sse_enabled() is True
    assert job_stream.sse_enabled() is True


def test_status_payload_shape():
    payload = job_stream.status_payload({
        "job_id": "cpj_1", "status": "queued", "queue_position": 2,
        "done": 3, "total": 10, "error": None,
    })
    assert payload == {
        "job_id": "cpj_1", "status": "queued", "queue_position": 2, "done": 3, "total": 10,
    }
    failed = job_stream.status_payload({
        "job_id": "cpj_2", "status": "failed", "queue_position": None,
        "done": 1, "total": 4, "error": "boom",
    })
    assert failed == {
        "job_id": "cpj_2", "status": "failed", "done": 1, "total": 4, "error": "boom",
    }


def test_status_payload_carries_error_code_and_retryable():
    payload = job_stream.status_payload({
        "job_id": "cpj_err", "status": "failed", "done": 1, "total": 4,
        "error": "The scan could not finish.",
        "error_code": "scan_failed", "retryable": True,
    })
    assert payload["error"] == "The scan could not finish."
    assert payload["error_code"] == "scan_failed"
    assert payload["retryable"] is True


def test_status_payload_omits_absent_error_extras():
    payload = job_stream.status_payload({
        "job_id": "cpj_ok", "status": "completed", "done": 4, "total": 4,
    })
    assert "error_code" not in payload
    assert "retryable" not in payload


def test_status_payload_carries_reuse_markers():
    payload = job_stream.status_payload({
        "job_id": "cpj_3", "status": "completed", "done": 10, "total": 10,
        "reused": True, "reused_from": "cpj_0", "reused_age_sec": 42,
        "reused_finished_at": "2026-12-12T10:00:00+00:00",
    })
    assert payload["reused"] is True
    assert payload["reused_from"] == "cpj_0"
    assert payload["reused_age_sec"] == 42
    assert payload["reused_finished_at"] == "2026-12-12T10:00:00+00:00"


def test_status_payload_per_symbol_reuse_count_is_not_short_circuit():
    """Normal completion with reused_hits=2 must not emit ``reused``."""
    payload = job_stream.status_payload({
        "job_id": "cpj_4", "status": "completed", "done": 10, "total": 10,
        "reused_hits": 2,
    })
    assert payload.get("reused") is not True
    assert "reused" not in payload
    assert payload["reused_hits"] == 2


def test_status_payload_legacy_int_reused_is_not_short_circuit():
    """Legacy persisted jobs carried the count as an int under ``reused``."""
    payload = job_stream.status_payload({
        "job_id": "cpj_5", "status": "completed", "done": 10, "total": 10,
        "reused": 2,
    })
    assert "reused" not in payload


def test_status_payload_reused_from_alone_marks_short_circuit():
    payload = job_stream.status_payload({
        "job_id": "cpj_6", "status": "completed", "done": 10, "total": 10,
        "reused_from": "cpj_0",
    })
    assert payload["reused"] is True
    assert payload["reused_from"] == "cpj_0"


# --------------------------------------------------------------------------- #
# Registry / publisher (unit)
# --------------------------------------------------------------------------- #
def test_registry_publish_filters_by_job_and_dedupes(monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = job_stream.subscribe("cpj_a")
        other = job_stream.subscribe("cpj_b")
        try:
            assert job_stream.publish_status({
                "job_id": "cpj_a", "status": "running", "done": 1, "total": 10,
            }) == 1
            assert job_stream.publish_status({
                "job_id": "cpj_b", "status": "queued", "queue_position": 0, "done": 0, "total": 0,
            }) == 1
            assert job_stream.publish_status({
                "job_id": "cpj_none", "status": "running", "done": 0, "total": 1,
            }) == 0
            # Identical payload is deduped.
            assert job_stream.publish_status({
                "job_id": "cpj_a", "status": "running", "done": 1, "total": 10,
            }) == 0
            item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert item == {"job_id": "cpj_a", "status": "running", "done": 1, "total": 10}
            assert (await asyncio.wait_for(other.queue.get(), timeout=2))["job_id"] == "cpj_b"
        finally:
            job_stream.unsubscribe(sub)
            job_stream.unsubscribe(other)

    asyncio.run(_scenario())
    assert job_stream.subscriber_count() == 0


def test_publish_throttles_progress_but_flushes_status_and_terminal(monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = job_stream.subscribe("cpj_t")
        try:
            base = {"job_id": "cpj_t", "status": "running", "total": 1000}
            assert job_stream.publish_status({**base, "done": 0}) == 1
            # 0.1 percentage point inside 1s: throttled.
            assert job_stream.publish_status({**base, "done": 1}) == 0
            # 1.0 percentage point: published despite the interval.
            assert job_stream.publish_status({**base, "done": 10}) == 1
            # Status change: always published.
            assert job_stream.publish_status({
                "job_id": "cpj_t", "status": "queued", "queue_position": 1, "done": 10, "total": 1000,
            }) == 1
            # Terminal: always published (and clears throttle state).
            assert job_stream.publish_status({
                "job_id": "cpj_t", "status": "completed", "done": 1000, "total": 1000,
            }) == 1
            await asyncio.sleep(0.05)
            got = []
            while not sub.queue.empty():
                got.append(sub.queue.get_nowait())
            assert [g["status"] for g in got] == ["running", "running", "queued", "completed"]
            assert got[1]["done"] == 10
        finally:
            job_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_publish_gate_off_is_noop(monkeypatch):
    monkeypatch.setenv("PATTERN_JOB_SSE_ENABLED", "0")

    async def _scenario():
        sub = job_stream.subscribe("cpj_g")
        try:
            assert job_stream.publish_status({
                "job_id": "cpj_g", "status": "running", "done": 1, "total": 2,
            }) == 0
            await asyncio.sleep(0.02)
            assert sub.queue.empty()
        finally:
            job_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_event_stream_terminal_initial_closes_after_status():
    async def _scenario():
        sub = job_stream.subscribe("cpj_done")
        gen = job_stream.event_stream(
            sub, {"job_id": "cpj_done", "status": "completed", "done": 5, "total": 5},
            heartbeat_sec=0.05, max_sec=5.0,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames == [
        ("connected", {"job_id": "cpj_done", "status": "completed", "heartbeat_sec": 0.05}),
        ("status", {"job_id": "cpj_done", "status": "completed", "done": 5, "total": 5}),
    ]
    assert job_stream.subscriber_count() == 0


def test_registry_overflow_resyncs_slow_consumer(monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = job_stream.subscribe("cpj_slow", maxsize=2)
        for i in range(5):
            job_stream.publish_status({
                "job_id": "cpj_slow", "status": "running",
                "done": i * 100, "total": 1000,
            })
        await asyncio.sleep(0.05)
        assert sub.overflowed is True
        gen = job_stream.event_stream(
            sub, {"job_id": "cpj_slow", "status": "running", "done": 0, "total": 1000},
            heartbeat_sec=0.05, max_sec=5.0,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert frames[-1] == ("resync", {"reason": "slow_consumer"})
    assert job_stream.subscriber_count() == 0


def test_event_stream_max_lifetime_resyncs():
    async def _scenario():
        sub = job_stream.subscribe("cpj_life")
        gen = job_stream.event_stream(
            sub, {"job_id": "cpj_life", "status": "running", "done": 0, "total": 10},
            heartbeat_sec=0.05, max_sec=0.2,
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert any(name == "heartbeat" for name, _ in frames)
    assert frames[-1] == ("resync", {"reason": "max_lifetime"})
    assert job_stream.subscriber_count() == 0


# --------------------------------------------------------------------------- #
# Job-store publish hook
# --------------------------------------------------------------------------- #
def test_update_state_publishes_progress_and_terminal(cp_store, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    try:
        async def _scenario():
            sub = job_stream.subscribe(job_id)
            try:
                jobs.update_state(job_id, status="running", done=1, total=10)
                item = await asyncio.wait_for(sub.queue.get(), timeout=5)
                assert item == {
                    "job_id": job_id, "status": "running", "done": 1, "total": 10,
                }
                jobs.update_state(job_id, status="completed", done=10, total=10)
                item = await asyncio.wait_for(sub.queue.get(), timeout=5)
                assert item["status"] == "completed"
                assert item["done"] == 10 and item["total"] == 10
            finally:
                job_stream.unsubscribe(sub)

        asyncio.run(_scenario())
    finally:
        release.set()


def test_cancel_publishes_terminal(cp_store, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    try:
        async def _scenario():
            sub = job_stream.subscribe(job_id)
            try:
                jobs.cancel(job_id)
                item = await asyncio.wait_for(sub.queue.get(), timeout=5)
                assert item["job_id"] == job_id
                assert item["status"] == "cancelled"
            finally:
                job_stream.unsubscribe(sub)

        asyncio.run(_scenario())
    finally:
        release.set()


def test_maybe_start_publishes_running_for_queued_job(cp_store, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    first_id, release = _seed_running_job()
    try:
        second = jobs.submit("nifty500", "1D")
        assert jobs.get_job(second["job_id"])["status"] == "queued"

        async def _scenario():
            sub = job_stream.subscribe(second["job_id"])
            try:
                release.set()
                item = await asyncio.wait_for(sub.queue.get(), timeout=5)
                assert item["job_id"] == second["job_id"]
                assert item["status"] == "running"
            finally:
                job_stream.unsubscribe(sub)

        asyncio.run(_scenario())
    finally:
        release.set()


# --------------------------------------------------------------------------- #
# HTTP: auth / gate / unknown job / live frames
# --------------------------------------------------------------------------- #
def test_stream_unauth_returns_401(anon_client, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    response = anon_client.get("/api/chart-patterns/jobs/stream", params={"job_id": "cpj_any"})
    assert response.status_code == 401
    assert job_stream.subscriber_count() == 0


def test_stream_gate_off_returns_404(client, monkeypatch):
    monkeypatch.setenv("PATTERN_JOB_SSE_ENABLED", "0")
    response = client.get("/api/chart-patterns/jobs/stream", params={"job_id": "cpj_any"})
    assert response.status_code == 404
    assert response.json() == {"detail": "pattern_job_sse_disabled"}
    assert job_stream.subscriber_count() == 0


def test_stream_unknown_job_returns_404(client, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    response = client.get(
        "/api/chart-patterns/jobs/stream", params={"job_id": "cpj_nope_missing"},
    )
    assert response.status_code == 404
    assert response.json() == {"detail": "job not found"}
    assert job_stream.subscriber_count() == 0


def test_stream_terminal_job_connected_then_status_then_close(client, cp_store, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    try:
        jobs.update_state(job_id, status="completed", done=5, total=5)
        response = client.get("/api/chart-patterns/jobs/stream", params={"job_id": job_id})
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-accel-buffering"] == "no"
        frames = _parse_frames(response.text)
        assert frames == [
            (
                "connected",
                {"job_id": job_id, "status": "completed", "heartbeat_sec": 15.0},
            ),
            ("status", {"job_id": job_id, "status": "completed", "done": 5, "total": 5}),
        ]
    finally:
        release.set()


def test_stream_live_transition_publishes_status_frame(client, cp_store, monkeypatch):
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    frames = []
    text = ""
    try:
        with client.stream(
            "GET", "/api/chart-patterns/jobs/stream", params={"job_id": job_id},
        ) as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            transitioned = False
            for line in response.iter_lines():
                if isinstance(line, bytes):
                    line = line.decode("utf-8")
                text += line + "\n"
                if line:
                    continue
                frames = _parse_frames(text)
                if not transitioned and frames and frames[0][0] == "connected":
                    jobs.update_state(job_id, status="failed", error="boom", done=2, total=5)
                    transitioned = True
                statuses = [data for name, data in frames if name == "status"]
                if statuses and statuses[-1]["status"] == "failed":
                    break
    finally:
        release.set()

    assert frames[0] == (
        "connected",
        {"job_id": job_id, "status": "running", "heartbeat_sec": 15.0},
    )
    statuses = [data for name, data in frames if name == "status"]
    assert statuses == [{
        "job_id": job_id, "status": "failed", "done": 2, "total": 5, "error": "boom",
    }]
    assert _wait_for(lambda: job_stream.subscriber_count(job_id) == 0)


# --------------------------------------------------------------------------- #
# Route resolution: /jobs/stream must not be swallowed by /jobs/{job_id}
# --------------------------------------------------------------------------- #
def test_jobs_stream_reaches_stream_handler_and_job_lookup_still_works(
    client, cp_store, monkeypatch,
):
    """Pins the three route outcomes under the production registration order.

    ``/jobs/stream`` is static but registered after ``/jobs/{job_id}``; only a
    job-id-constrained dynamic segment lets the SSE path through. Real ids keep
    the job lookup, and anything else stays a 404.
    """
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    try:
        jobs.update_state(job_id, status="completed", done=5, total=5)

        stream = client.get("/api/chart-patterns/jobs/stream", params={"job_id": job_id})
        assert stream.status_code == 200
        assert stream.headers["content-type"].startswith("text/event-stream")
        assert [name for name, _ in _parse_frames(stream.text)] == ["connected", "status"]

        detail = client.get(f"/api/chart-patterns/jobs/{job_id}")
        assert detail.status_code == 200
        assert detail.json()["job_id"] == job_id

        assert client.get("/api/chart-patterns/jobs/unknown").status_code == 404
    finally:
        release.set()


# --------------------------------------------------------------------------- #
# Lifecycle: disconnect mid-stream, concurrent streams
# --------------------------------------------------------------------------- #
def test_stream_early_client_disconnect_unsubscribes(cp_store, monkeypatch):
    """A disconnect mid-stream cancels the generator and drops the subscriber.

    Drives the response with real ASGI semantics (uvicorn advertises spec
    2.3, so Starlette races the stream against ``http.disconnect`` and
    cancels it). The generator's ``finally`` is the only cleanup for the
    registry entry; a leaked subscriber would keep consuming publishes.
    """
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)
    job_id, release = _seed_running_job()
    try:
        async def _scenario():
            response = await job_stream.job_status_stream(job_id=job_id)
            assert job_stream.subscriber_count(job_id) == 1
            disconnected = asyncio.Event()
            sent: list[str] = []

            async def receive():
                await disconnected.wait()
                return {"type": "http.disconnect"}

            async def send(message):
                sent.append(message["type"])

            scope = {
                "type": "http", "method": "GET", "path": "/api/chart-patterns/jobs/stream",
                "headers": [], "query_string": b"job_id=" + job_id.encode(),
                "asgi": {"version": "3.0", "spec_version": "2.3"},
            }
            task = asyncio.create_task(response(scope, receive, send))
            # The connected frame is sent, then the generator waits for events.
            for _ in range(50):
                if sent:
                    break
                await asyncio.sleep(0.01)
            assert sent
            disconnected.set()  # client gone mid-stream, no terminal status
            await asyncio.wait_for(task, timeout=5)
            assert job_stream.subscriber_count(job_id) == 0

        asyncio.run(_scenario())
    finally:
        release.set()


def test_many_concurrent_streams_fan_out_and_cleanup(monkeypatch):
    """25 streams for one job each get the terminal frame, then unregister."""
    monkeypatch.delenv("PATTERN_JOB_SSE_ENABLED", raising=False)

    async def _scenario():
        subs = [job_stream.subscribe("cpj_many") for _ in range(25)]
        gens = [
            job_stream.event_stream(
                sub,
                {"job_id": "cpj_many", "status": "running", "done": 0, "total": 10},
                heartbeat_sec=1.0, max_sec=5.0,
            )
            for sub in subs
        ]
        first = await asyncio.gather(*(anext(gen) for gen in gens))
        assert all("event: connected" in frame for frame in first)
        job_stream.publish_status({
            "job_id": "cpj_many", "status": "completed", "done": 10, "total": 10,
        })
        rest = await asyncio.wait_for(
            asyncio.gather(*(anext(gen) for gen in gens)), timeout=5,
        )
        assert all('"status": "completed"' in frame for frame in rest)
        # The next iteration returns; every generator runs its finally.
        for gen in gens:
            with pytest.raises(StopAsyncIteration):
                await gen.__anext__()
        assert job_stream.subscriber_count("cpj_many") == 0

    asyncio.run(_scenario())
