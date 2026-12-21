"""Tests for GET /api/screeners/stream (screener freshness SSE).

Shapes follow ``tests/api/test_snapshot_stream.py``: finite HTTP streams via
monkeypatched heartbeat/max-lifetime, live behaviour by driving
``event_stream`` directly under ``asyncio.run``.
"""

import asyncio
import json
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api.auth import get_current_user  # noqa: E402
from api.screener_api import screener_52w, screener_scan  # noqa: E402
from api.screener_api import stream as screener_stream  # noqa: E402
from api_server_fastapi import app  # noqa: E402

SEEDED_AT = "2026-12-11T10:00:00+05:30"


@pytest.fixture(autouse=True)
def _clean_state():
    screener_stream.clear_subscribers()
    yield
    screener_stream.clear_subscribers()


@pytest.fixture
def client():
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id=1, email="qa@test.com", uuid="00000000-0000-0000-0000-000000000001"
    )
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        test_client.close()
        app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def anon_client():
    app.dependency_overrides.pop(get_current_user, None)
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        test_client.close()


@pytest.fixture
def finite_stream(monkeypatch):
    monkeypatch.setattr(screener_stream, "STREAM_MAX_SEC", 0.3)
    monkeypatch.setattr(screener_stream, "HEARTBEAT_SEC", 0.05)
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)


def _seed_latest(screener="trending", last_updated=SEEDED_AT, provider="upstox", mode="intraday"):
    screener_stream.publish(screener, last_updated, provider=provider, mode=mode)
    return {
        "screener": screener_stream._norm_screener(screener),
        "provider": provider,
        "mode": mode,
        "last_updated": last_updated,
    }


def _parse_frames(text: str):
    frames = []
    for block in text.strip().split("\n\n") if text.strip() else []:
        name = None
        data_lines = []
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                data_lines.append(line[len("data: "):])
        frames.append((name, json.loads("\n".join(data_lines)) if data_lines else None))
    return frames


# --------------------------------------------------------------------------- #
# Gate (unit)
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("raw", ["0", "false", "no", "off", " FALSE ", "No"])
def test_sse_gate_disabled_values(monkeypatch, raw):
    assert screener_stream.parse_sse_enabled(raw) is False
    monkeypatch.setenv("SCREENER_SSE_ENABLED", raw)
    assert screener_stream.sse_enabled() is False


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", ""])
def test_sse_gate_enabled_values(raw):
    assert screener_stream.parse_sse_enabled(raw) is True


def test_sse_gate_default_on(monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)
    assert screener_stream.parse_sse_enabled() is True
    assert screener_stream.sse_enabled() is True


# --------------------------------------------------------------------------- #
# HTTP: auth / gate / connected pre-stream behaviour
# --------------------------------------------------------------------------- #
def test_stream_unauth_returns_401(anon_client, monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)
    response = anon_client.get("/api/screeners/stream", params={"screener": "trending"})
    assert response.status_code == 401
    assert screener_stream.subscriber_count() == 0


def test_stream_gate_off_returns_404(client, monkeypatch):
    monkeypatch.setenv("SCREENER_SSE_ENABLED", "0")
    response = client.get("/api/screeners/stream", params={"screener": "trending"})
    assert response.status_code == 404
    assert response.json() == {
        "detail": {
            "code": "screener_stream_disabled",
            "message": (
                "Live updates aren't enabled. Use Refresh, or ask an "
                "administrator to enable live updates."
            ),
        },
    }
    assert screener_stream.subscriber_count() == 0


def test_stream_connected_scoped_carries_latest_last_updated(client, finite_stream):
    _seed_latest()
    _seed_latest("52w_high", "2026-12-11T09:00:00+05:30")
    response = client.get("/api/screeners/stream", params={"screener": "builtin:trending"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"
    frames = _parse_frames(response.text)
    assert frames[0] == (
        "connected",
        {"screener": "trending", "last_updated": SEEDED_AT, "heartbeat_sec": 0.05},
    )
    assert any(name == "heartbeat" for name, _ in frames)
    assert frames[-1] == ("resync", {"reason": "max_lifetime"})


def test_stream_connected_unscoped_carries_last_updated_map(client, finite_stream):
    _seed_latest()
    _seed_latest("52w_high", "2026-12-11T09:00:00+05:30")
    response = client.get("/api/screeners/stream")
    assert response.status_code == 200
    frames = _parse_frames(response.text)
    assert frames[0] == (
        "connected",
        {
            "screener": None,
            "last_updated": {"52w_high": "2026-12-11T09:00:00+05:30", "trending": SEEDED_AT},
            "heartbeat_sec": 0.05,
        },
    )
    assert frames[-1] == ("resync", {"reason": "max_lifetime"})


def test_stream_connected_without_latest_has_null_or_empty(client, finite_stream):
    scoped = client.get("/api/screeners/stream", params={"screener": "trending"})
    assert _parse_frames(scoped.text)[0] == (
        "connected",
        {"screener": "trending", "last_updated": None, "heartbeat_sec": 0.05},
    )
    unscoped = client.get("/api/screeners/stream")
    assert _parse_frames(unscoped.text)[0] == (
        "connected",
        {"screener": None, "last_updated": {}, "heartbeat_sec": 0.05},
    )


# --------------------------------------------------------------------------- #
# Registry / generator units
# --------------------------------------------------------------------------- #
def test_registry_subscribe_publish_filters_by_screener(monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)

    async def _scenario():
        scoped = screener_stream.subscribe("trending")
        other = screener_stream.subscribe("52w_high")
        unscoped = screener_stream.subscribe()
        try:
            assert screener_stream.subscriber_count() == 3
            assert screener_stream.subscriber_count("trending") == 1
            assert screener_stream.subscriber_count("builtin:trending") == 1
            assert screener_stream.subscriber_count("52w_high") == 1

            assert screener_stream.publish("builtin:trending", "v1", provider="upstox", mode="intraday") == 2
            assert screener_stream.publish("52w_high", "v-52w", provider="upstox", mode="historical") == 2
            assert screener_stream.publish("nifty_movers", "v-none", provider="upstox", mode="intraday") == 1

            assert await asyncio.wait_for(scoped.queue.get(), timeout=2) == {
                "screener": "trending",
                "provider": "upstox",
                "mode": "intraday",
                "last_updated": "v1",
            }
            assert (await asyncio.wait_for(other.queue.get(), timeout=2))["last_updated"] == "v-52w"
            assert (await asyncio.wait_for(unscoped.queue.get(), timeout=2))["screener"] == "trending"
            assert (await asyncio.wait_for(unscoped.queue.get(), timeout=2))["screener"] == "52w_high"
            assert (await asyncio.wait_for(unscoped.queue.get(), timeout=2))["screener"] == "nifty_movers"

            assert screener_stream.latest_freshness("trending")["trending"]["last_updated"] == "v1"
            screener_stream.unsubscribe(scoped)
            assert screener_stream.subscriber_count() == 2
            assert screener_stream.publish("trending", "v2", provider="upstox", mode="intraday") == 1
        finally:
            screener_stream.unsubscribe(other)
            screener_stream.unsubscribe(unscoped)

    asyncio.run(_scenario())
    assert screener_stream.subscriber_count() == 0


def test_publish_payload_extracts_fields_and_rejects_incomplete(monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = screener_stream.subscribe("trending")
        try:
            assert screener_stream.publish_payload({"screener": "trending"}) == 0
            assert screener_stream.publish_payload({"last_updated": "v1"}) == 0
            assert screener_stream.publish_payload(None) == 0
            scheduled = screener_stream.publish_payload(
                {
                    "screener": "trending",
                    "provider": "upstox",
                    "mode": "historical",
                    "last_updated": "v1",
                    "approaching": [{"symbol": "RELIANCE"}],
                }
            )
            assert scheduled == 1
            assert await asyncio.wait_for(sub.queue.get(), timeout=2) == {
                "screener": "trending",
                "provider": "upstox",
                "mode": "historical",
                "last_updated": "v1",
            }
        finally:
            screener_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_publish_no_subscribers_and_gate_off_are_noops(monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)
    assert screener_stream.publish("trending", "v1") == 0
    assert screener_stream.latest_freshness("trending")["trending"]["last_updated"] == "v1"

    async def _scenario():
        sub = screener_stream.subscribe("trending")
        try:
            monkeypatch.setenv("SCREENER_SSE_ENABLED", "0")
            assert screener_stream.publish("trending", "v-gated") == 0
            await asyncio.sleep(0.02)
            assert sub.queue.empty()
            assert screener_stream.latest_freshness("trending")["trending"]["last_updated"] == "v-gated"
        finally:
            screener_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_event_stream_live_publish_dedupes_and_heartbeats():
    async def _scenario():
        sub = screener_stream.subscribe("trending")
        gen = screener_stream.event_stream(
            sub,
            initial_latest={"trending": {"screener": "trending", "last_updated": "v0"}},
            heartbeat_sec=0.05,
            max_sec=0.6,
        )

        async def _publisher():
            await asyncio.sleep(0.05)
            screener_stream.publish("52w_high", "v-other", provider="upstox", mode="intraday")
            screener_stream.publish("trending", "v0", provider="upstox", mode="intraday")
            screener_stream.publish("trending", "v1", provider="upstox", mode="intraday")
            screener_stream.publish("trending", "v1", provider="upstox", mode="intraday")

        task = asyncio.create_task(_publisher())
        frames = [frame async for frame in gen]
        await task
        return frames

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0] == (
        "connected",
        {"screener": "trending", "last_updated": "v0", "heartbeat_sec": 0.05},
    )
    freshness = [data for name, data in frames if name == "snapshot-freshness"]
    assert freshness == [
        {"screener": "trending", "provider": "upstox", "mode": "intraday", "last_updated": "v1"}
    ]
    assert any(name == "heartbeat" for name, _ in frames)
    assert frames[-1] == ("resync", {"reason": "max_lifetime"})
    assert screener_stream.subscriber_count() == 0


def test_registry_queue_overflow_marks_slow_consumer_resync():
    async def _scenario():
        sub = screener_stream.subscribe("trending", maxsize=2)
        scheduled = sum(screener_stream.publish("trending", f"v{i}") for i in range(5))
        await asyncio.sleep(0.05)
        assert scheduled == 5
        assert sub.overflowed is True
        assert sub.resync_reason == "slow_consumer"
        gen = screener_stream.event_stream(
            sub, initial_latest={}, heartbeat_sec=0.05, max_sec=5.0
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert frames[-1] == ("resync", {"reason": "slow_consumer"})
    assert screener_stream.subscriber_count() == 0


def test_event_stream_disconnect_aclose_unsubscribes():
    async def _scenario():
        sub = screener_stream.subscribe("trending")
        gen = screener_stream.event_stream(
            sub, initial_latest={}, heartbeat_sec=5.0, max_sec=60.0
        )
        first = await anext(gen)
        assert _parse_frames(first)[0][0] == "connected"
        assert screener_stream.subscriber_count() == 1
        await gen.aclose()
        assert screener_stream.subscriber_count() == 0
        assert screener_stream.publish("trending", "v1") == 0

    asyncio.run(_scenario())


# --------------------------------------------------------------------------- #
# Publish-on-recompute (mocked compute completions)
# --------------------------------------------------------------------------- #
def test_fetch_screener_data_empty_result_publishes(monkeypatch):
    import pandas as pd

    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)
    monkeypatch.setattr(
        "trending_upside.fetch_trending_stocks",
        lambda **_kw: pd.DataFrame(columns=["name", "close"]),
    )

    async def _scenario():
        sub = screener_stream.subscribe("trending")
        try:
            data = screener_scan.fetch_screener_data(
                provider="upstox", mode="historical", screener="trending", _retry_api=False
            )
            item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert item == {
                "screener": "trending",
                "provider": "upstox",
                "mode": "historical",
                "last_updated": data["last_updated"],
            }
        finally:
            screener_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_fetch_screener_data_result_publishes(monkeypatch):
    import pandas as pd

    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)
    monkeypatch.setattr(
        "trending_upside.fetch_trending_stocks",
        lambda **_kw: pd.DataFrame([{"name": "RELIANCE", "close": 2500.0}]),
    )
    monkeypatch.setattr(
        screener_scan,
        "_process_single_stock",
        lambda *_args: ({"symbol": "RELIANCE"}, "approaching"),
    )

    async def _scenario():
        sub = screener_stream.subscribe("trending")
        try:
            data = screener_scan.fetch_screener_data(
                provider="upstox", mode="intraday", screener="trending", _retry_api=False
            )
            assert data["approaching"] == [{"symbol": "RELIANCE"}]
            item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert item == {
                "screener": "trending",
                "provider": "upstox",
                "mode": "intraday",
                "last_updated": data["last_updated"],
            }
        finally:
            screener_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_fetch_52w_high_delegation_publishes(monkeypatch):
    monkeypatch.delenv("SCREENER_SSE_ENABLED", raising=False)

    def _fake_fetch(provider, mode, profile_filters):
        return {
            "approaching": [],
            "touched": [],
            "last_updated": SEEDED_AT,
            "provider": provider,
            "mode": mode,
            "screener": "52w_high",
            "profile_meta": {},
            "summary": [],
            "warning": None,
        }

    monkeypatch.setattr(screener_52w, "fetch_52w_high_data", _fake_fetch)

    async def _scenario():
        sub = screener_stream.subscribe("52w_high")
        try:
            data = screener_scan.fetch_screener_data(
                provider="upstox", mode="intraday", screener="builtin:52w_high"
            )
            assert data["last_updated"] == SEEDED_AT
            assert await asyncio.wait_for(sub.queue.get(), timeout=2) == {
                "screener": "52w_high",
                "provider": "upstox",
                "mode": "intraday",
                "last_updated": SEEDED_AT,
            }
            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline and not sub.queue.empty():
                await asyncio.sleep(0.01)
            assert sub.queue.empty()
        finally:
            screener_stream.unsubscribe(sub)

    asyncio.run(_scenario())
