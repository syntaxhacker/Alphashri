"""Programmatic tests for the bounded backtest job queue (backtest/jobs.py)."""
import threading
import time
from types import SimpleNamespace
from unittest import mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from backtest import jobs
from db.models.backtest import BacktestComputeJob

pytestmark = pytest.mark.unit

_RUN_BODY = {"strategy": "orb", "symbols": ["SYNTH"], "days": 30}


def _wait_for(pred, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return pred()


@pytest.fixture
def btq(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    jobs.set_session_factory(factory)
    jobs.reset()
    try:
        yield factory
    finally:
        jobs.reset()
        jobs.reset_session_factory()


def _client(user_id=7):
    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    if user_id is not None:
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


def _db_row(factory, job_id):
    session = factory()
    try:
        return session.query(BacktestComputeJob).filter(
            BacktestComputeJob.id == job_id
        ).first()
    finally:
        session.close()


def _seed_job(factory, job_id, status="queued", result=None):
    session = factory()
    try:
        session.add(BacktestComputeJob(
            id=job_id, status=status, progress=0, user_id=7,
            request_json='{"symbols": ["SYNTH"]}',
            result_json=result,
        ))
        session.commit()
    finally:
        session.close()


def test_submit_lifecycle_persists_progress_result_and_mirror(btq):
    started = threading.Event()
    release = threading.Event()
    mirrors = []

    def runner(job_id):
        started.set()
        release.wait(5)
        jobs.update_state(job_id, progress=42, stage="running symbols")
        jobs.update_state(
            job_id, status="completed", progress=100, stage="completed",
            result={"totals": {"trades": 3}}, finished_at=jobs._now_iso(),
        )

    jobs.configure(max_workers=1, runner=runner)
    with mock.patch("cache.redis_client.cache_set", side_effect=lambda k, v, **kw: mirrors.append((k, v))):
        dto = jobs.submit(_RUN_BODY, requested_by=7, include_chart_data=True)
        assert dto["job_id"].startswith("btj_")
        assert dto["status"] in ("queued", "running")
        assert started.wait(5)
        assert jobs.get_job(dto["job_id"])["status"] == "running"
        row = _db_row(btq, dto["job_id"])
        assert row is not None and row.status == "running"
        release.set()
        assert _wait_for(lambda: jobs.get_job(dto["job_id"])["status"] == "completed")

    final = jobs.get_job(dto["job_id"])
    assert final["progress"] == 100
    assert final["result"] == {"totals": {"trades": 3}}
    assert final["include_chart_data"] is True
    assert final["requested_by"] == 7
    row = _db_row(btq, dto["job_id"])
    assert row.status == "completed" and row.progress == 100
    assert '"trades": 3' in row.result_json
    assert any(k == f"backtest_job:{dto['job_id']}" for k, _ in mirrors)


def test_failure_is_persisted_and_exposed(btq):
    def runner(job_id):
        raise RuntimeError("upstream provider exploded")

    jobs.configure(max_workers=1, runner=runner)
    dto = jobs.submit(_RUN_BODY, requested_by=7)
    assert _wait_for(lambda: jobs.get_job(dto["job_id"])["status"] == "failed")
    final = jobs.get_job(dto["job_id"])
    assert final["error"] == jobs.BACKTEST_FAILED_MESSAGE
    assert _db_row(btq, dto["job_id"]).status == "failed"

    resp = _client().get(f"/api/backtest/jobs/{dto['job_id']}")
    assert resp.status_code == 200
    assert resp.json()["status"] == "failed"
    assert resp.json()["error"] == final["error"]


def test_global_queue_limit_and_429(btq):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=1, max_workers=1, max_per_user=3, runner=runner)
    first = jobs.submit({"symbols": ["A"]}, requested_by=7)
    assert first["status"] == "running"
    with pytest.raises(jobs.QueueFullError):
        jobs.submit({"symbols": ["B"]}, requested_by=8)

    client = _client(user_id=8)
    resp = client.post("/api/backtest/jobs", json={"symbols": ["B"]})
    assert resp.status_code == 429
    assert resp.json()["code"] == "queue_full"
    assert resp.json()["max_queue"] == 1
    release.set()


def test_per_user_limit_and_429(btq):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=8, max_workers=1, max_per_user=2, runner=runner)
    jobs.submit({"symbols": ["A"]}, requested_by=7)
    jobs.submit({"symbols": ["B"]}, requested_by=7)
    with pytest.raises(jobs.UserQueueLimitError) as exc_info:
        jobs.submit({"symbols": ["C"]}, requested_by=7)
    assert exc_info.value.limit == 2
    assert jobs.submit({"symbols": ["D"]}, requested_by=8)["status"] == "queued"

    resp = _client(user_id=7).post("/api/backtest/jobs", json={"symbols": ["C"]})
    assert resp.status_code == 429
    assert resp.json()["code"] == "user_job_limit"
    assert resp.json()["max_in_flight"] == 2
    release.set()


def test_coalesces_identical_active_requests(btq):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=4, max_workers=1, runner=runner)
    first = jobs.submit(_RUN_BODY, requested_by=7)
    again = jobs.submit(_RUN_BODY, requested_by=7)
    assert again["job_id"] == first["job_id"]
    assert jobs.queue_size() == 1
    release.set()


def test_rehydrate_active_jobs(btq):
    _seed_job(btq, "btj_rehydrate_queued", "queued")
    _seed_job(btq, "btj_rehydrate_running", "running")
    release = threading.Event()

    def runner(job_id):
        release.wait(5)

    jobs.configure(max_queue=8, max_workers=1, runner=runner)
    assert jobs.rehydrate() == 2
    assert _wait_for(lambda: jobs.get_job("btj_rehydrate_queued")["status"] == "running")
    assert jobs.get_job("btj_rehydrate_running")["status"] == "queued"
    assert _db_row(btq, "btj_rehydrate_queued").status == "running"
    assert _db_row(btq, "btj_rehydrate_running").status == "queued"
    release.set()


def test_get_job_falls_back_to_db(btq):
    _seed_job(btq, "btj_dbonly", "completed", result='{"totals": {"trades": 1}}')
    dto = jobs.get_job("btj_dbonly")
    assert dto["status"] == "completed"
    assert dto["result"] == {"totals": {"trades": 1}}
    assert dto["requested_by"] == 7


def test_api_submit_status_and_list(btq):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)
        jobs.update_state(job_id, status="completed", progress=100, result={"strategy": "orb"})

    jobs.configure(max_workers=1, runner=runner)
    client = _client()
    resp = client.post("/api/backtest/jobs", json=_RUN_BODY, params={"include_chart_data": "true"})
    assert resp.status_code == 202, resp.text
    payload = resp.json()
    assert payload["status"] == "queued"
    assert payload["job_id"].startswith("btj_")
    assert resp.headers["location"] == f"/api/backtest/jobs/{payload['job_id']}"

    status = client.get(f"/api/backtest/jobs/{payload['job_id']}")
    assert status.status_code == 200
    assert status.json()["status"] in ("queued", "running")
    assert "progress" in status.json()

    release.set()
    assert _wait_for(lambda: client.get(f"/api/backtest/jobs/{payload['job_id']}").json()["status"] == "completed")
    done = client.get(f"/api/backtest/jobs/{payload['job_id']}").json()
    assert done["progress"] == 100
    assert done["result"] == {"strategy": "orb"}

    listed = client.get("/api/backtest/jobs")
    assert listed.status_code == 200
    assert any(j["job_id"] == payload["job_id"] for j in listed.json()["jobs"])
    assert all("result" not in j for j in listed.json()["jobs"])
    assert client.get("/api/backtest/jobs/btj_missing").status_code == 404


def test_api_routes_require_auth(btq):
    client = _client(user_id=None)
    assert client.post("/api/backtest/jobs", json=_RUN_BODY).status_code == 401
    assert client.get("/api/backtest/jobs").status_code == 401
    assert client.get("/api/backtest/jobs/btj_any").status_code == 401


def test_run_delegates_when_async_run_true(btq):
    release = threading.Event()

    def runner(job_id):
        release.wait(5)
        jobs.update_state(job_id, status="completed", progress=100, result={"strategy": "orb"})

    jobs.configure(max_workers=1, runner=runner)
    client = _client()
    with mock.patch("api.backtest_routes.get_upstox_token", return_value="tok"):
        resp = client.post(
            "/api/backtest/run",
            json=_RUN_BODY,
            params={"async_run": "true", "include_chart_data": "true"},
        )
    assert resp.status_code == 202, resp.text
    payload = resp.json()
    assert payload["status"] == "queued"
    assert payload["job_id"].startswith("btj_")
    assert resp.headers["location"] == f"/api/backtest/jobs/{payload['job_id']}"

    with mock.patch("api.backtest_routes.handle_run_backtest") as spy_handler:
        assert spy_handler.call_count == 0
    release.set()
    assert _wait_for(lambda: client.get(f"/api/backtest/jobs/{payload['job_id']}").json()["status"] == "completed")


def test_run_without_async_run_stays_synchronous(btq):
    canned = {
        "strategy": "orb", "variation_id": None, "config": {}, "results": [{"symbol": "SYNTH"}],
        "totals": {"trades": 1}, "stats": None, "skipped_stocks": [], "run_time": None,
        "saved_uuid": None,
    }
    client = _client()
    with mock.patch("api.backtest_routes.get_upstox_token", return_value="tok"), \
            mock.patch("cache.redis_client.is_cache_available", return_value=False), \
            mock.patch("api.backtest_routes.handle_run_backtest", return_value=dict(canned)) as spy_handler:
        resp = client.post("/api/backtest/run", json=_RUN_BODY)
    assert resp.status_code == 200, resp.text
    assert resp.json()["results"] == [{"symbol": "SYNTH"}]
    assert "from_cache" not in resp.json()
    assert spy_handler.call_count == 1
    assert jobs.queue_size() == 0


def test_execute_queued_run_reports_progress_and_builds_chart(btq):
    from api import backtest_routes

    candles = {"SYNTH": {"open": [1.0], "close": [2.0]}}
    chart_raw = {"SYNTH": {"trades": [{"side": "LONG"}], "visuals": None}}
    canned = {
        "strategy": "orb", "variation_id": None,
        "config": {"params": {"or_minutes": 45}},
        "results": [], "totals": {"trades": 1}, "stats": None,
        "skipped_stocks": [], "run_time": None, "saved_uuid": None,
        "candles": candles, "chart_data": chart_raw,
    }
    progress = []

    def spy_handler(body, progress_state=None):
        assert progress_state is not None
        if progress_state is not None:
            progress_state["current"] = 1
            progress_state["total"] = 1
            progress_state["message"] = "SYNTH"
        return dict(canned)

    with mock.patch("api.backtest_routes.get_upstox_token", return_value="tok"), \
            mock.patch("cache.redis_client.is_cache_available", return_value=False), \
            mock.patch("api.backtest_routes.handle_run_backtest", side_effect=spy_handler), \
            mock.patch("api.backtest_routes._build_full_chart_data", return_value={"SYNTH": {"trades": []}}):
        result = backtest_routes.execute_queued_run(
            {**_RUN_BODY, "user_id": 7},
            include_chart_data=True,
            progress_callback=lambda c, t, m: progress.append((c, t, m)),
        )
    assert result["candles"] == candles
    assert result["chart_data"] == {"SYNTH": {"trades": []}}
    assert progress[-1] == (1, 1, "completed")
