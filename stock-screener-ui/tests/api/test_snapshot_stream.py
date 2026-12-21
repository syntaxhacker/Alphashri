"""Tests for GET /api/market/snapshot/stream (version-notify SSE).

Shapes follow ``tests/notifier/test_sse.py``: finite HTTP streams via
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
from api.market_screen import snapshot as snapshot_mod  # noqa: E402
from api.market_screen import stream as market_stream  # noqa: E402
from api.market_screen.snapshot import MAX_LIMIT, _cache, _cache_lock, _inflight  # noqa: E402
from api_server_fastapi import app  # noqa: E402

SEEDED_AS_OF = "2026-12-11T10:00:00+05:30"


@pytest.fixture(autouse=True)
def _clean_state():
    market_stream.clear_subscribers()
    _cache.clear()
    _inflight.clear()
    yield
    market_stream.clear_subscribers()
    _cache.clear()
    _inflight.clear()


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
    monkeypatch.setattr(market_stream, "STREAM_MAX_SEC", 2.0)
    monkeypatch.setattr(market_stream, "HEARTBEAT_SEC", 0.03)
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)


def _seed_cache(universe="all_equity", as_of=SEEDED_AS_OF, stored_at=None, window=MAX_LIMIT):
    entry = {
        "stored_at": time.time() if stored_at is None else stored_at,
        "expires_at": time.time() + 60,
        "as_of": as_of,
        "update_mode": "streaming",
        "rows": [],
        "aggregates": None,
    }
    with _cache_lock:
        _cache[(universe, window)] = entry
    return entry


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
    assert market_stream.parse_sse_enabled(raw) is False
    monkeypatch.setenv("MARKET_SNAPSHOT_SSE_ENABLED", raw)
    assert market_stream.sse_enabled() is False


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", ""])
def test_sse_gate_enabled_values(raw):
    assert market_stream.parse_sse_enabled(raw) is True


def test_sse_gate_default_on(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    assert market_stream.parse_sse_enabled() is True
    assert market_stream.sse_enabled() is True


# --------------------------------------------------------------------------- #
# HTTP: auth / gate / universe pre-stream failures
# --------------------------------------------------------------------------- #
def test_stream_unauth_returns_401(anon_client, monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    response = anon_client.get("/api/market/snapshot/stream", params={"universe": "all_equity"})
    assert response.status_code == 401
    assert market_stream.subscriber_count() == 0


def test_stream_gate_off_returns_404(client, monkeypatch):
    monkeypatch.setenv("MARKET_SNAPSHOT_SSE_ENABLED", "0")
    response = client.get("/api/market/snapshot/stream", params={"universe": "all_equity"})
    assert response.status_code == 404
    detail = response.json()["detail"]
    assert detail["code"] == "market_stream_disabled"
    assert "Live market updates are turned off" in detail["message"]
    assert market_stream.subscriber_count() == 0


def test_stream_invalid_universe_returns_422(client, monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    response = client.get("/api/market/snapshot/stream", params={"universe": "forex"})
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "invalid_universe"
    assert "unknown universe 'forex'" in detail["message"]
    assert "all_equity" in detail["message"]
    assert "detail" not in detail
    assert market_stream.subscriber_count() == 0


def test_stream_connected_first_then_heartbeat_and_resync(client, finite_stream):
    _seed_cache()
    deadline = time.monotonic() + 10.0
    text = ""
    frames = []
    with client.stream(
        "GET", "/api/market/snapshot/stream", params={"universe": "all_equity"}
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-accel-buffering"] == "no"
        for line in response.iter_lines():
            if isinstance(line, bytes):
                line = line.decode("utf-8")
            text += line + "\n"
            if line:
                continue
            frames = _parse_frames(text)
            if frames and frames[-1][0] == "resync":
                break
            if time.monotonic() >= deadline:
                break

    assert frames[0] == (
        "connected",
        {
            "universe": "all_equity",
            "version": SEEDED_AS_OF,
            "as_of": SEEDED_AS_OF,
            "heartbeat_sec": 0.03,
        },
    )
    assert any(name == "heartbeat" for name, _ in frames)
    assert frames[-1] == (
        "resync",
        {
            "reason": "max_lifetime",
            "message": (
                "This live connection reached its maximum lifetime. "
                "Reconnecting to continue receiving updates."
            ),
            "reconnect": True,
        },
    )


def test_stream_connected_without_cached_frame_has_null_version(client, monkeypatch):
    monkeypatch.setattr(market_stream, "STREAM_MAX_SEC", 0.3)
    monkeypatch.setattr(market_stream, "HEARTBEAT_SEC", 0.05)
    response = client.get("/api/market/snapshot/stream", params={"universe": "us"})
    assert response.status_code == 200
    frames = _parse_frames(response.text)
    assert frames[0] == (
        "connected",
        {"universe": "us", "version": None, "as_of": None, "heartbeat_sec": 0.05},
    )
    assert frames[-1] == (
        "resync",
        {
            "reason": "max_lifetime",
            "message": (
                "This live connection reached its maximum lifetime. "
                "Reconnecting to continue receiving updates."
            ),
            "reconnect": True,
        },
    )


@pytest.mark.parametrize("universe", ["us_sp500", "us_nasdaq", "us_dow"])
def test_stream_accepts_us_index_slice_universes(client, monkeypatch, universe):
    monkeypatch.setattr(market_stream, "STREAM_MAX_SEC", 0.2)
    monkeypatch.setattr(market_stream, "HEARTBEAT_SEC", 0.05)
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    response = client.get("/api/market/snapshot/stream", params={"universe": universe})
    assert response.status_code == 200
    frames = _parse_frames(response.text)
    assert frames[0] == (
        "connected",
        {"universe": universe, "version": None, "as_of": None, "heartbeat_sec": 0.05},
    )


def test_current_version_picks_newest_window_per_universe():
    assert market_stream.current_version("all_equity") is None
    _seed_cache(as_of="2026-12-11T09:00:00+05:30", stored_at=100.0, window=50)
    _seed_cache(as_of=SEEDED_AS_OF, stored_at=200.0, window=MAX_LIMIT)
    _seed_cache(universe="us", as_of="2026-12-11T11:00:00+05:30", stored_at=300.0)
    assert market_stream.current_version("all_equity") == SEEDED_AS_OF
    assert market_stream.current_version("us") == "2026-12-11T11:00:00+05:30"
    assert market_stream.current_version("nifty50") is None


# --------------------------------------------------------------------------- #
# Registry / generator units
# --------------------------------------------------------------------------- #
def test_registry_subscribe_publish_unsubscribe_filters_universe(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        other = market_stream.subscribe("us")
        try:
            assert market_stream.subscriber_count() == 2
            assert market_stream.subscriber_count("all_equity") == 1
            assert market_stream.publish("all_equity", "v1") == 1
            assert market_stream.publish("us", "v-us") == 1
            assert market_stream.publish("nifty50", "v-none") == 0
            item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            # Legacy queue items now also carry the per-universe publish
            # sequence (stream.publish); the wire frame still omits it.
            assert item["universe"] == "all_equity"
            assert item["version"] == "v1"
            assert item["as_of"] == "v1"
            assert isinstance(item["sequence"], int)
            assert (await asyncio.wait_for(other.queue.get(), timeout=2))["version"] == "v-us"
            # Sequence is monotonic per universe across publishes.
            assert market_stream.publish("all_equity", "v1b") == 1
            next_item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert next_item["sequence"] > item["sequence"]
            market_stream.unsubscribe(sub)
            assert market_stream.subscriber_count() == 1
            assert market_stream.publish("all_equity", "v2") == 0
        finally:
            market_stream.unsubscribe(other)

    asyncio.run(_scenario())
    assert market_stream.subscriber_count() == 0


def test_publish_no_subscribers_and_gate_off_are_noops(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    assert market_stream.publish("all_equity", "v1") == 0

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        try:
            monkeypatch.setenv("MARKET_SNAPSHOT_SSE_ENABLED", "0")
            assert market_stream.publish("all_equity", "v1") == 0
            await asyncio.sleep(0.02)
            assert sub.queue.empty()
        finally:
            market_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_event_stream_live_publish_dedupes_and_heartbeats():
    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        gen = market_stream.event_stream(
            sub, initial_version="v0", heartbeat_sec=0.05, max_sec=0.6
        )

        async def _publisher():
            await asyncio.sleep(0.05)
            market_stream.publish("us", "v-other")  # wrong universe: not queued
            market_stream.publish("all_equity", "v0")  # already-connected version
            market_stream.publish("all_equity", "v1")
            market_stream.publish("all_equity", "v1")  # duplicate delivery

        task = asyncio.create_task(_publisher())
        frames = [frame async for frame in gen]
        await task
        return frames

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0] == (
        "connected",
        {"universe": "all_equity", "version": "v0", "as_of": "v0", "heartbeat_sec": 0.05},
    )
    snapshots = [data for name, data in frames if name == "snapshot"]
    assert snapshots == [{"universe": "all_equity", "version": "v1", "as_of": "v1"}]
    assert any(name == "heartbeat" for name, _ in frames)
    assert frames[-1] == (
        "resync",
        {
            "reason": "max_lifetime",
            "message": (
                "This live connection reached its maximum lifetime. "
                "Reconnecting to continue receiving updates."
            ),
            "reconnect": True,
        },
    )
    assert market_stream.subscriber_count() == 0


def test_registry_queue_overflow_marks_slow_consumer_resync():
    async def _scenario():
        sub = market_stream.subscribe("all_equity", maxsize=2)
        scheduled = sum(market_stream.publish("all_equity", f"v{i}") for i in range(5))
        await asyncio.sleep(0.05)
        assert scheduled == 5
        assert sub.overflowed is True
        assert sub.resync_reason == "slow_consumer"
        gen = market_stream.event_stream(
            sub, initial_version=None, heartbeat_sec=0.05, max_sec=5.0
        )
        return [frame async for frame in gen]

    frames = _parse_frames("".join(asyncio.run(_scenario())))
    assert frames[0][0] == "connected"
    assert frames[-1] == (
        "resync",
        {
            "reason": "slow_consumer",
            "message": (
                "This connection fell behind the live market stream. "
                "Reconnecting to resync."
            ),
            "reconnect": True,
        },
    )
    assert market_stream.subscriber_count() == 0


def test_event_stream_disconnect_aclose_unsubscribes():
    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        gen = market_stream.event_stream(
            sub, initial_version="v0", heartbeat_sec=5.0, max_sec=60.0
        )
        first = await anext(gen)
        assert _parse_frames(first)[0][0] == "connected"
        assert market_stream.subscriber_count() == 1
        await gen.aclose()
        assert market_stream.subscriber_count() == 0
        assert market_stream.publish("all_equity", "v1") == 0

    asyncio.run(_scenario())


# --------------------------------------------------------------------------- #
# Publish-on-store-completion (singleflight + background refresh)
# --------------------------------------------------------------------------- #
def _fake_compute(as_of):
    def _compute(universe, limit):
        return [], "streaming", as_of, time.time(), None

    return _compute


def _fake_compute_rows(rows, as_of):
    def _compute(universe, limit):
        return [dict(r) for r in rows], "streaming", as_of, time.time(), None

    return _compute


def test_singleflight_completion_publishes_to_subscriber(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    first_rows = [
        {"symbol": "AAA", "close": 100.0},
        {"symbol": "BBB", "close": 200.0},
    ]
    monkeypatch.setattr(
        snapshot_mod, "_compute_once", _fake_compute_rows(first_rows, "v-singleflight")
    )

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        try:
            # Sync completion on this loop thread; delivery lands via
            # call_soon_threadsafe on the subscriber's captured loop.
            # First compute (no previous frame): a full `snapshot` frame
            # envelope {event, payload} via publish_frame.
            snapshot_mod._run_singleflight(("all_equity", MAX_LIMIT), "all_equity", MAX_LIMIT)
            item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert item["event"] == "snapshot"
            payload = item["payload"]
            assert payload["version"] == "v-singleflight"
            assert payload["as_of"] == "v-singleflight"
            assert payload["rows"] == first_rows
            assert isinstance(payload["sequence"], int)

            # Second compute against the cached frame: 1 of 2 rows changed
            # (<=50% threshold) → snapshot_delta chained on the first version.
            monkeypatch.setattr(
                snapshot_mod,
                "_compute_once",
                _fake_compute_rows(
                    [{"symbol": "AAA", "close": 101.0}, {"symbol": "BBB", "close": 200.0}],
                    "v-second",
                ),
            )
            snapshot_mod._run_singleflight(("all_equity", MAX_LIMIT), "all_equity", MAX_LIMIT)
            delta_item = await asyncio.wait_for(sub.queue.get(), timeout=2)
            assert delta_item["event"] == "snapshot_delta"
            delta = delta_item["payload"]
            assert delta["version"] == "v-second"
            assert delta["base_version"] == "v-singleflight"
            assert [r["symbol"] for r in delta["upserts"]] == ["AAA"]
            assert delta["deletes"] == []
            assert delta["sequence"] > payload["sequence"]
        finally:
            market_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_us_index_slice_deltas_stay_on_their_own_cache_key(monkeypatch):
    """A delta for one US index slice chains on and publishes to its own key."""
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    seeded = {
        "us_sp500": [{"symbol": "AAA", "close": 100.0}, {"symbol": "BBB", "close": 200.0}],
        "us_dow": [{"symbol": "ZZZ", "close": 10.0}, {"symbol": "YYY", "close": 20.0}],
    }
    for universe, rows in seeded.items():
        _seed_cache(universe=universe, as_of=f"{universe}-v1")
        with _cache_lock:
            _cache[(universe, MAX_LIMIT)]["rows"] = rows

    def _compute(universe, limit):
        if universe == "us_sp500":
            rows = [
                {"symbol": "AAA", "close": 101.0},
                {"symbol": "BBB", "close": 200.0},
            ]
            return rows, "streaming", "us_sp500-v2", time.time(), None
        rows = [{"symbol": "ZZZ", "close": 11.0}, {"symbol": "YYY", "close": 20.0}]
        return rows, "streaming", "us_dow-v2", time.time(), None

    monkeypatch.setattr(snapshot_mod, "_compute_once", _compute)

    async def _scenario():
        sp500 = market_stream.subscribe("us_sp500")
        dow = market_stream.subscribe("us_dow")
        try:
            snapshot_mod._run_singleflight(
                ("us_sp500", MAX_LIMIT), "us_sp500", MAX_LIMIT
            )
            item = await asyncio.wait_for(sp500.queue.get(), timeout=2)
            assert item["event"] == "snapshot_delta"
            assert item["payload"]["base_version"] == "us_sp500-v1"
            assert [row["symbol"] for row in item["payload"]["upserts"]] == ["AAA"]
            await asyncio.sleep(0.02)
            assert dow.queue.empty()
            with _cache_lock:
                assert [
                    row["symbol"] for row in _cache[("us_dow", MAX_LIMIT)]["rows"]
                ] == ["ZZZ", "YYY"]

            snapshot_mod._run_singleflight(("us_dow", MAX_LIMIT), "us_dow", MAX_LIMIT)
            dow_item = await asyncio.wait_for(dow.queue.get(), timeout=2)
            assert dow_item["event"] == "snapshot_delta"
            assert dow_item["payload"]["base_version"] == "us_dow-v1"
            assert [row["symbol"] for row in dow_item["payload"]["upserts"]] == ["ZZZ"]
            await asyncio.sleep(0.02)
            assert sp500.queue.empty()
        finally:
            market_stream.unsubscribe(sp500)
            market_stream.unsubscribe(dow)

    asyncio.run(_scenario())


def test_background_refresh_completion_publishes_to_subscriber(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)
    monkeypatch.setattr(snapshot_mod, "_compute_once", _fake_compute("v-background"))

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        try:
            snapshot_mod._maybe_start_background_refresh(
                ("all_equity", MAX_LIMIT), "all_equity", MAX_LIMIT
            )
            item = await asyncio.wait_for(sub.queue.get(), timeout=5)
            # Data-frame envelope (publish_frame): event + payload; the
            # version lives under payload, not at the item's top level.
            assert item["event"] == "snapshot"
            payload = item["payload"]
            assert payload["version"] == "v-background"
            assert payload["as_of"] == "v-background"
            assert isinstance(payload["sequence"], int)
        finally:
            market_stream.unsubscribe(sub)

    asyncio.run(_scenario())


def test_failed_singleflight_does_not_publish(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)

    def _boom(universe, limit):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(snapshot_mod, "_compute_once", _boom)

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        try:
            with pytest.raises(RuntimeError, match="upstream down"):
                snapshot_mod._run_singleflight(
                    ("all_equity", MAX_LIMIT), "all_equity", MAX_LIMIT
                )
            await asyncio.sleep(0.05)
            assert sub.queue.empty()
        finally:
            market_stream.unsubscribe(sub)

    asyncio.run(_scenario())
