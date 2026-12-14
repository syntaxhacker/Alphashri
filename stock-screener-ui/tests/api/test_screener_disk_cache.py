import json
import time

import pytest

pytestmark = pytest.mark.unit


def _payload(symbol="RELIANCE", last_updated="2026-12-11T10:00:00+05:30"):
    return {
        "approaching": [{"symbol": symbol, "score": 50}],
        "touched": [],
        "last_updated": last_updated,
        "provider": "upstox",
        "mode": "intraday",
        "screener": "trending",
        "summary": [],
        "warning": None,
    }


@pytest.fixture
def disk_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("MARKET_SCREENER_DISK_CACHE", str(tmp_path))
    monkeypatch.delenv("MARKET_SCREENER_DISK_MAX_AGE_SEC", raising=False)
    from api.screener_api import disk_cache

    disk_cache._persisted.clear()
    yield tmp_path
    disk_cache._persisted.clear()


def _seed(disk_dir, key, payload, saved_at):
    from api.screener_api.disk_cache import _disk_path

    path = _disk_path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "cache_schema": 1,
                "cache_key": key,
                "saved_at": saved_at,
                "meta": {
                    "screener": payload.get("screener"),
                    "provider": payload.get("provider"),
                    "mode": payload.get("mode"),
                    "last_updated": payload.get("last_updated"),
                },
                "payload": payload,
            }
        ),
        encoding="utf-8",
    )
    return path


class TestDiskLayer:
    def test_persist_then_load_roundtrip(self, disk_dir):
        from api.screener_api.disk_cache import load_screener_disk, persist_screener_disk

        assert persist_screener_disk("screener:abc123", _payload()) is True
        loaded = load_screener_disk("screener:abc123")
        assert loaded["approaching"][0]["symbol"] == "RELIANCE"
        files = [p.name for p in disk_dir.iterdir()]
        assert files == ["screener_cache_screener_abc123.json"]

    def test_seed_served_within_max_age(self, disk_dir):
        from api.screener_api.disk_cache import load_screener_disk

        _seed(disk_dir, "screener:k1", _payload(), time.time() - 100)
        assert load_screener_disk("screener:k1")["screener"] == "trending"

    def test_age_expiry_never_serves_past_max_age(self, disk_dir, monkeypatch):
        from api.screener_api.disk_cache import load_screener_disk

        monkeypatch.setenv("MARKET_SCREENER_DISK_MAX_AGE_SEC", "60")
        _seed(disk_dir, "screener:k2", _payload(), time.time() - 61)
        assert load_screener_disk("screener:k2") is None
        _seed(disk_dir, "screener:k2", _payload(), time.time() - 59)
        assert load_screener_disk("screener:k2") is not None

    def test_default_max_age_is_3600(self, disk_dir, monkeypatch):
        from api.screener_api.disk_cache import _disk_max_age_sec, load_screener_disk

        assert _disk_max_age_sec() == 3600.0
        _seed(disk_dir, "screener:k3", _payload(), time.time() - 3601)
        assert load_screener_disk("screener:k3") is None

    def test_corrupt_and_missing_ignored(self, disk_dir):
        from api.screener_api.disk_cache import _disk_path, load_screener_disk

        assert load_screener_disk("screener:missing") is None
        path = _disk_path("screener:bad")
        path.write_text("{not json", encoding="utf-8")
        assert load_screener_disk("screener:bad") is None
        path.write_text(json.dumps({"cache_schema": 99, "payload": _payload()}), encoding="utf-8")
        assert load_screener_disk("screener:bad") is None
        path.write_text(
            json.dumps({"cache_schema": 1, "saved_at": time.time(), "payload": {"x": 1}}),
            encoding="utf-8",
        )
        assert load_screener_disk("screener:bad") is None

    def test_disabled_env(self, disk_dir, monkeypatch):
        from api.screener_api.disk_cache import load_screener_disk, persist_screener_disk

        _seed(disk_dir, "screener:k4", _payload(), time.time())
        monkeypatch.setenv("MARKET_SCREENER_DISK_CACHE", "0")
        assert load_screener_disk("screener:k4") is None
        assert persist_screener_disk("screener:k5", _payload()) is False

    def test_write_failure_non_fatal(self, disk_dir, monkeypatch):
        from api.screener_api import disk_cache

        def boom(*args, **kwargs):
            raise OSError("disk full")

        monkeypatch.setattr(disk_cache, "_disk_path", boom)
        assert disk_cache.persist_screener_disk("screener:k6", _payload()) is False

    def test_key_sanitized_no_traversal(self, disk_dir):
        from api.screener_api.disk_cache import persist_screener_disk

        assert persist_screener_disk("../../evil", _payload()) is True
        names = [p.name for p in disk_dir.iterdir()]
        assert names and all("/" not in n and ".." not in n for n in names)

    def test_non_real_payload_not_persisted(self, disk_dir):
        from api.screener_api.disk_cache import persist_screener_disk

        assert persist_screener_disk("screener:k7", {"approaching": []}) is False
        assert list(disk_dir.iterdir()) == []


class TestEndpointDiskFallback:
    @pytest.fixture
    def cold_client(self, auth_client, monkeypatch):
        import api_server_fastapi as server
        from cache.redis_client import make_cache_key

        monkeypatch.setattr(server, "_SCREENER_MEM", {})
        monkeypatch.setattr("cache.redis_client.get_redis_client", lambda: None)
        return auth_client, make_cache_key("screener", "upstox", "intraday", "trending")

    def test_cold_with_seed_serves_stale_no_sync_compute(self, disk_dir, cold_client, monkeypatch):
        import api_server_fastapi as server

        client, key = cold_client
        _seed(disk_dir, key, _payload(), time.time() - 10)

        computes = []
        warms = []

        def fake_compute(provider, mode, screener, profile_filters):
            computes.append(1)
            return _payload(symbol="COMPUTED")

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", fake_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)
        monkeypatch.setattr(
            server, "_ensure_screener_warm", lambda *a: warms.append(a) or True
        )

        started = time.monotonic()
        response = client.get("/api/screener", params={"screener": "trending"})
        elapsed = time.monotonic() - started

        assert response.status_code == 200, response.text
        data = response.json()
        assert data["cache_status"] == "stale"
        assert data["stale"] is True
        assert data["disk_cache"] is True
        assert data["refreshing"] is True
        assert data["served_from_cache"] is True
        assert data["approaching"][0]["symbol"] == "RELIANCE"
        assert computes == []
        assert len(warms) == 1
        # Indicative only: disk serve must not wait on a compute.
        assert elapsed < 2.0

    @pytest.mark.asyncio
    async def test_warm_recomputes_once_async(self, disk_dir, monkeypatch):
        import api_server_fastapi as server

        computes = []

        def fake_compute(provider, mode, screener, profile_filters):
            computes.append(1)
            return _payload(symbol="COMPUTED")

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", fake_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)
        monkeypatch.setattr(server, "_WARMING_SCREENERS", set())
        monkeypatch.setattr(server, "_WARM_TASKS", set())
        monkeypatch.setattr(server, "_SCREENER_MEM", {})

        assert server._ensure_screener_warm("screener:z", "upstox", "intraday", "trending", {}) is True
        assert server._ensure_screener_warm("screener:z", "upstox", "intraday", "trending", {}) is False
        for task in list(server._WARM_TASKS):
            await task
        assert len(computes) == 1

    def test_cold_without_seed_computes_and_persists(self, disk_dir, cold_client, monkeypatch):
        import api_server_fastapi as server
        from api.screener_api.disk_cache import load_screener_disk

        client, key = cold_client
        computes = []

        def fake_compute(provider, mode, screener, profile_filters):
            computes.append(1)
            payload = _payload(symbol="COMPUTED")
            payload["screener"] = screener
            return payload

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", fake_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)

        response = client.get("/api/screener", params={"screener": "trending"})
        assert response.status_code == 200, response.text
        assert response.json()["approaching"][0]["symbol"] == "COMPUTED"
        assert len(computes) == 1
        assert load_screener_disk(key)["approaching"][0]["symbol"] == "COMPUTED"

    def test_cold_with_expired_seed_computes(self, disk_dir, cold_client, monkeypatch):
        import api_server_fastapi as server

        client, key = cold_client
        monkeypatch.setenv("MARKET_SCREENER_DISK_MAX_AGE_SEC", "60")
        _seed(disk_dir, key, _payload(), time.time() - 3600)

        def fake_compute(provider, mode, screener, profile_filters):
            payload = _payload(symbol="COMPUTED")
            payload["screener"] = screener
            return payload

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", fake_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)

        response = client.get("/api/screener", params={"screener": "trending"})
        assert response.status_code == 200, response.text
        assert response.json()["approaching"][0]["symbol"] == "COMPUTED"
        assert response.json()["cache_status"] == "miss"

    def test_disabled_env_falls_through_to_compute(self, disk_dir, cold_client, monkeypatch):
        import api_server_fastapi as server

        client, key = cold_client
        _seed(disk_dir, key, _payload(), time.time())
        monkeypatch.setenv("MARKET_SCREENER_DISK_CACHE", "0")

        def fake_compute(provider, mode, screener, profile_filters):
            payload = _payload(symbol="COMPUTED")
            payload["screener"] = screener
            return payload

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", fake_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)

        response = client.get("/api/screener", params={"screener": "trending"})
        assert response.json()["approaching"][0]["symbol"] == "COMPUTED"

    def test_timing_seeded_faster_than_unseeded_slow_compute(
        self, disk_dir, cold_client, monkeypatch
    ):
        import api_server_fastapi as server

        client, key = cold_client

        def slow_compute(provider, mode, screener, profile_filters):
            time.sleep(0.5)
            payload = _payload(symbol="COMPUTED")
            payload["screener"] = screener
            return payload

        async def fake_swr(k, compute, **kwargs):
            return compute(), "miss"

        monkeypatch.setattr(server, "_compute_screener", slow_compute)
        monkeypatch.setattr("cache.redis_client.stale_while_revalidate", fake_swr)

        started = time.monotonic()
        unseeded = client.get("/api/screener", params={"screener": "trending"})
        unseeded_elapsed = time.monotonic() - started
        assert unseeded.status_code == 200, unseeded.text

        monkeypatch.setattr(server, "_SCREENER_MEM", {})
        monkeypatch.setattr(server, "_ensure_screener_warm", lambda *a: True)
        started = time.monotonic()
        seeded = client.get("/api/screener", params={"screener": "trending"})
        seeded_elapsed = time.monotonic() - started
        assert seeded.status_code == 200, seeded.text
        assert seeded.json()["disk_cache"] is True

        print(
            f"\nTIMING cold-unseeded={unseeded_elapsed:.3f}s cold-seeded={seeded_elapsed:.3f}s"
        )
        assert unseeded_elapsed >= 0.45
        assert seeded_elapsed < unseeded_elapsed
