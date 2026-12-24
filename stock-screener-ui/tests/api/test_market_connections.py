"""GET /api/market/connections — in-memory loader fixtures, no network/DB."""

import copy
import json
import logging
import sys
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

import api.market_connections as mc  # noqa: E402

ROWS = [
    {"symbol": "TCS", "sector": "Technology Services", "market_cap_cr": 100.0, "etf": False},
    {"symbol": "HDFCBANK", "sector": "Finance", "market_cap_cr": 200.0, "etf": False},
    {"symbol": "RELIANCE", "sector": "Finance", "market_cap_cr": 300.0, "etf": False},
    {"symbol": "GOLDBEES", "sector": "Miscellaneous", "market_cap_cr": None, "etf": True},
]
INDEX_DEFS = [
    {"id": "NIFTY", "label": "NIFTY 50"},
    {"id": "BANKNIFTY", "label": "BANK NIFTY"},
    {"id": "INDIAVIX", "label": "INDIA VIX"},
]
INDEX_MEMBERS = {
    "NIFTY": ["TCS", "RELIANCE", "HDFCBANK"],
    "BANKNIFTY": ["HDFCBANK", "RELIANCE", "SBIN"],
    "INDIAVIX": [],
}
THEME_INFO = {"psu-banks": {"name": "PSU Banks", "category": "Banks"}}
THEME_MEMBERS = {"psu-banks": {"HDFCBANK", "SBIN"}}
US_ROWS = [
    {"symbol": "AAPL", "sector": "Technology", "exchange": "NASDAQ", "marketCapUsdB": 3000.0, "etf": False},
    {"symbol": "MSFT", "sector": "Technology", "exchange": "NASDAQ", "marketCapUsdB": 2500.0, "etf": False},
    {"symbol": "NVDA", "sector": "Technology", "exchange": "NASDAQ", "marketCapUsdB": 2000.0, "etf": False},
    {"symbol": "UNH", "sector": "Healthcare", "exchange": "NYSE", "marketCapUsdB": 500.0, "etf": False},
    {"symbol": "JNJ", "sector": "Healthcare", "exchange": "NYSE", "marketCapUsdB": 400.0, "etf": False},
    {"symbol": "XOM", "sector": "Energy", "exchange": "NYSE", "marketCapUsdB": 450.0, "etf": False},
]
US_INDEX_DEFS = [
    {"id": "SP500", "label": "S&P 500"},
    {"id": "NASDAQ100", "label": "Nasdaq-100"},
    {"id": "DOW30", "label": "Dow Jones Industrial Average"},
]
US_MEMBERS = {
    "SP500": ["AAPL", "MSFT", "NVDA", "UNH", "JNJ", "XOM"],
    "NASDAQ100": ["AAPL", "MSFT", "NVDA"],
    "DOW30": ["AAPL", "UNH", "JNJ"],
}


@pytest.fixture(autouse=True)
def mock_loaders(monkeypatch):
    counters = {"snapshot": 0, "index": 0, "theme": 0}

    def fake_snapshot(universe="all_equity"):
        counters["snapshot"] += 1
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(ROWS),
            "stale": False,
            "rows": copy.deepcopy(ROWS),
        }

    def fake_index(index_id, universe="all_equity"):
        counters["index"] += 1
        return list(INDEX_MEMBERS.get(index_id, []))

    def fake_themes():
        counters["theme"] += 1
        return copy.deepcopy(THEME_INFO), {k: set(v) for k, v in THEME_MEMBERS.items()}

    mc._clear_cache()
    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", "0")
    monkeypatch.delenv("MARKET_CONNECTIONS_DISK_MAX_AGE_SEC", raising=False)
    monkeypatch.setattr(mc, "_load_snapshot", fake_snapshot)
    monkeypatch.setattr(mc, "_load_index_defs", lambda universe="all_equity": copy.deepcopy(INDEX_DEFS))
    monkeypatch.setattr(mc, "_load_index_members", fake_index)
    monkeypatch.setattr(mc, "_load_theme_membership", fake_themes)
    yield counters
    mc._clear_cache()


def _node(body, nid):
    return next(n for n in body["nodes"] if n["id"] == nid)


def _edge(body, source, target):
    return next(
        e for e in body["edges"] if e["source"] == source and e["target"] == target
    )


def _expire_cache():
    with mc._cache_lock:
        mc._cache["built_at_monotonic"] = time.monotonic() - 10_000


def _wait_for_building_false(timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with mc._cache_lock:
            if not mc._cache.get("building"):
                return True
        time.sleep(0.01)
    return False


def _enable_disk(monkeypatch, tmp_path):
    path = tmp_path / "market_connections_cache.json"
    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", str(path))
    return path


def _install_us(monkeypatch):
    calls = {"theme": 0, "snapshot_universes": []}

    def snap(universe="all_equity"):
        calls["snapshot_universes"].append(universe)
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(US_ROWS),
            "stale": False,
            "rows": copy.deepcopy(US_ROWS),
        }

    def themes():
        calls["theme"] += 1
        return copy.deepcopy(THEME_INFO), {k: set(v) for k, v in THEME_MEMBERS.items()}

    monkeypatch.setattr(mc, "_load_snapshot", snap)
    monkeypatch.setattr(mc, "_load_index_defs", lambda universe="all_equity": copy.deepcopy(US_INDEX_DEFS))
    monkeypatch.setattr(
        mc, "_load_index_members",
        lambda index_id, universe="all_equity": list(US_MEMBERS.get(index_id, [])),
    )
    monkeypatch.setattr(mc, "_load_theme_membership", themes)
    return calls


def _wait_for_fresh(auth_client, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        body = auth_client.get("/api/market/connections").json()
        if not body["meta"].get("stale"):
            return body
        time.sleep(0.02)
    return None


def test_nodes_kinds_counts_meta_and_empty_index(auth_client, mock_loaders):
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    kinds = {}
    for node in body["nodes"]:
        kinds[node["kind"]] = kinds.get(node["kind"], 0) + 1
        assert {"id", "label", "kind", "members_count", "in_snapshot_count",
                "mcap_cr", "mcap_coverage", "empty", "members"} <= set(node)
        for member in node["members"]:
            assert set(member) == {"symbol", "mcap_cr", "mcap_usd_b", "sector"}
            assert member["mcap_usd_b"] is None
    assert kinds == {"index": 3, "sector": 2, "theme": 1}
    assert len(body["nodes"]) == 6
    assert all(n["id"] != "Miscellaneous" for n in body["nodes"])
    vix = _node(body, "INDIAVIX")
    assert vix["empty"] is True
    assert vix["members"] == [] and vix["members_count"] == 0
    assert "Volatility" in vix.get("note", "")
    meta = body["meta"]
    assert meta["universe"] == "all_equity"
    assert datetime.fromisoformat(meta["generated_at"]).utcoffset() == timedelta(hours=5, minutes=30)
    assert meta["snapshot_as_of"] == "2026-12-11T01:35:09+05:30"
    assert meta["coverage"]["snapshot_as_of"] == meta["snapshot_as_of"]
    assert meta["coverage"]["equity_rows"] == 3
    assert meta["coverage"]["etf_rows_excluded"] == 1
    assert meta["failures"] == []


def test_banknifty_finance_edge_shared_two(auth_client, mock_loaders):
    body = auth_client.get("/api/market/connections").json()
    edge = _edge(body, "BANKNIFTY", "Finance")
    assert edge["pair"] == "index-sector"
    assert edge["shared_symbols"] == 2
    assert edge["shared_raw"] == 2
    assert edge["shared_mcap_cr"] == 500.0
    assert edge["top_symbols"] == ["RELIANCE", "HDFCBANK"]
    bank = _node(body, "BANKNIFTY")
    assert bank["members_count"] == 3
    assert bank["in_snapshot_count"] == 2


def test_no_sector_sector_edges(auth_client, mock_loaders):
    body = auth_client.get("/api/market/connections").json()
    kind_of = {n["id"]: n["kind"] for n in body["nodes"]}
    assert body["edges"], "expected cross-kind edges"
    for edge in body["edges"]:
        assert edge["pair"] in {"index-sector", "index-theme", "sector-theme"}, edge
        assert kind_of[edge["source"]] != kind_of[edge["target"]], edge
    assert {(e["source"], e["target"]) for e in body["edges"]} == {
        ("NIFTY", "Finance"), ("NIFTY", "Technology Services"), ("BANKNIFTY", "Finance"),
        ("NIFTY", "psu-banks"), ("BANKNIFTY", "psu-banks"), ("Finance", "psu-banks"),
    }


def test_members_sorted_mcap_desc(auth_client, mock_loaders):
    body = auth_client.get("/api/market/connections").json()
    assert [m["symbol"] for m in _node(body, "NIFTY")["members"]] == [
        "RELIANCE", "HDFCBANK", "TCS",
    ]
    assert [m["mcap_cr"] for m in _node(body, "Finance")["members"]] == [300.0, 200.0]
    assert _node(body, "Finance")["members"][0]["sector"] == "Finance"
    assert _node(body, "NIFTY")["members"][0]["sector"] == "Finance"


def test_min_shared_filters_weak_edges(auth_client, mock_loaders):
    body = auth_client.get("/api/market/connections?min_shared=2").json()
    assert body["meta"]["min_shared"] == 2
    assert {(e["source"], e["target"]) for e in body["edges"]} == {
        ("NIFTY", "Finance"), ("BANKNIFTY", "Finance"),
    }


def test_cache_second_call_does_not_rebuild(auth_client, mock_loaders):
    assert auth_client.get("/api/market/connections").status_code == 200
    assert mock_loaders == {"snapshot": 1, "index": 3, "theme": 1}
    assert auth_client.get("/api/market/connections?min_shared=2").status_code == 200
    assert auth_client.get("/api/market/connections").status_code == 200
    assert mock_loaders == {"snapshot": 1, "index": 3, "theme": 1}


def test_unauthenticated_401(client, mock_loaders):
    resp = client.get("/api/market/connections")
    assert resp.status_code == 401, resp.text
    assert mock_loaders["snapshot"] == 0


def test_min_shared_bounds_422(auth_client, mock_loaders):
    assert auth_client.get("/api/market/connections?min_shared=0").status_code == 422
    assert auth_client.get("/api/market/connections?min_shared=51").status_code == 422


def test_snapshot_unavailable_503_no_secret(auth_client, mock_loaders, monkeypatch):
    def boom(universe="all_equity"):
        raise RuntimeError("boom-secret")

    monkeypatch.setattr(mc, "_load_snapshot", boom)
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 503, resp.text
    assert "boom-secret" not in resp.text
    assert "unavailable" in resp.text.lower()


def test_single_index_failure_recorded_not_500(auth_client, mock_loaders, monkeypatch):
    def flaky(index_id, universe="all_equity"):
        if index_id == "BANKNIFTY":
            raise RuntimeError("csv down")
        return list(INDEX_MEMBERS.get(index_id, []))

    monkeypatch.setattr(mc, "_load_index_members", flaky)
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert _node(body, "BANKNIFTY")["empty"] is True
    assert any(
        f["kind"] == "index" and f["id"] == "BANKNIFTY" for f in body["meta"]["failures"]
    )
    assert _edge(body, "NIFTY", "Finance")["shared_symbols"] == 2


def test_theme_failure_recorded_not_500(auth_client, mock_loaders, monkeypatch):
    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(mc, "_load_theme_membership", boom)
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert any(f["kind"] == "theme" for f in body["meta"]["failures"])
    assert all(n["kind"] != "theme" for n in body["nodes"])
    assert _edge(body, "NIFTY", "Finance")["shared_symbols"] == 2


def test_cache_ttl_env_clamped(monkeypatch):
    monkeypatch.setenv("MARKET_CONNECTIONS_TTL_SEC", "5")
    assert mc._cache_ttl_seconds() == 30.0
    monkeypatch.setenv("MARKET_CONNECTIONS_TTL_SEC", "600")
    assert mc._cache_ttl_seconds() == 600.0
    monkeypatch.setenv("MARKET_CONNECTIONS_TTL_SEC", "junk")
    assert mc._cache_ttl_seconds() == 300.0
    monkeypatch.delenv("MARKET_CONNECTIONS_TTL_SEC", raising=False)
    assert mc._cache_ttl_seconds() == 300.0


def test_alias_resolved_only_when_raw_absent(auth_client, mock_loaders, monkeypatch):
    def snapshot_with(rows):
        return lambda universe="all_equity": {"as_of": "2026-12-11T01:35:09+05:30", "rows": copy.deepcopy(rows)}

    monkeypatch.setattr(mc, "_load_index_members", lambda _id, universe="all_equity": ["M_M"])
    monkeypatch.setattr(mc, "_load_snapshot", snapshot_with([
        {"symbol": "M&M", "sector": "Finance", "market_cap_cr": 50.0, "etf": False},
    ]))
    body = auth_client.get("/api/market/connections").json()
    assert [m["symbol"] for m in _node(body, "NIFTY")["members"]] == ["M&M"]

    mc._clear_cache()
    monkeypatch.setattr(mc, "_load_snapshot", snapshot_with([
        {"symbol": "M&M", "sector": "Finance", "market_cap_cr": 50.0, "etf": False},
        {"symbol": "M_M", "sector": "Finance", "market_cap_cr": 60.0, "etf": False},
    ]))
    body = auth_client.get("/api/market/connections").json()
    assert [m["symbol"] for m in _node(body, "NIFTY")["members"]] == ["M_M"]


def test_expired_cache_serves_stale_then_rebuilds_async(auth_client, mock_loaders, monkeypatch):
    first = auth_client.get("/api/market/connections").json()
    assert not first["meta"].get("stale")
    assert mock_loaders["snapshot"] == 1
    _expire_cache()

    entered = threading.Event()
    release = threading.Event()
    entries = {"n": 0}

    def gated_snapshot(universe="all_equity"):
        entries["n"] += 1
        entered.set()
        release.wait(timeout=10)
        mock_loaders["snapshot"] += 1
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(ROWS),
            "stale": False,
            "rows": copy.deepcopy(ROWS),
        }

    monkeypatch.setattr(mc, "_load_snapshot", gated_snapshot)
    try:
        resp = auth_client.get("/api/market/connections?min_shared=2")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["meta"].get("stale") is True
        assert body["meta"]["generated_at"] == first["meta"]["generated_at"]
        assert {(e["source"], e["target"]) for e in body["edges"]} == {
            ("NIFTY", "Finance"), ("BANKNIFTY", "Finance"),
        }
        assert mock_loaders["snapshot"] == 1
        assert entered.wait(timeout=5), "background rebuild should have started"
        assert entries["n"] == 1
        resp2 = auth_client.get("/api/market/connections")
        assert resp2.json()["meta"].get("stale") is True
        assert entries["n"] == 1
        assert mock_loaders["snapshot"] == 1
    finally:
        release.set()

    fresh = None
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        body = auth_client.get("/api/market/connections").json()
        if not body["meta"].get("stale"):
            fresh = body
            break
        time.sleep(0.02)
    assert fresh is not None, "background rebuild should store a fresh payload"
    assert mock_loaders["snapshot"] == 2
    assert entries["n"] == 1


def test_stale_served_when_background_rebuild_raises(auth_client, mock_loaders, monkeypatch):
    first = auth_client.get("/api/market/connections").json()
    _expire_cache()

    entered = threading.Event()
    calls = {"n": 0}

    def boom(universe="all_equity"):
        calls["n"] += 1
        entered.set()
        raise RuntimeError("boom-secret")

    monkeypatch.setattr(mc, "_load_snapshot", boom)
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    assert "boom-secret" not in resp.text
    body = resp.json()
    assert body["meta"].get("stale") is True
    assert body["meta"]["generated_at"] == first["meta"]["generated_at"]
    assert entered.wait(timeout=5), "background rebuild should have attempted the load"
    assert _wait_for_building_false()
    assert mc._cache["payload"] is not None
    assert mc._cache["payload"]["meta"]["generated_at"] == first["meta"]["generated_at"]

    resp2 = auth_client.get("/api/market/connections")
    assert resp2.status_code == 200, resp2.text
    assert resp2.json()["meta"]["generated_at"] == first["meta"]["generated_at"]
    deadline = time.monotonic() + 5
    while calls["n"] < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert calls["n"] == 2
    assert _wait_for_building_false()


def test_prebuild_flag_off_schedules_no_thread_and_on_schedules_one(monkeypatch, mock_loaders):
    import api_server_fastapi as srv

    created = []

    class FakeThread:
        def __init__(self, target=None, name=None, daemon=None):
            self.record = {"target": target, "name": name, "daemon": daemon, "started": False}
            created.append(self.record)

        def start(self):
            self.record["started"] = True

    get_calls = []
    monkeypatch.setattr(mc.threading, "Thread", FakeThread)
    monkeypatch.setattr(mc, "_get_payload", lambda min_shared=1: get_calls.append(min_shared) or {})

    monkeypatch.setenv("MARKET_CONNECTIONS_PREBUILD", "0")
    assert mc._maybe_prebuild_connections() is False
    assert srv._maybe_prebuild_connections() is False
    assert created == []
    assert get_calls == []
    assert mock_loaders["snapshot"] == 0

    monkeypatch.setenv("MARKET_CONNECTIONS_PREBUILD", "1")
    assert mc._maybe_prebuild_connections() is True
    assert len(created) == 1
    assert created[0]["started"] is True
    assert created[0]["daemon"] is True
    assert get_calls == []
    created[0]["target"]()
    assert get_calls == [1]


def test_prebuild_bg_failure_logged_not_raised(monkeypatch, caplog):
    def boom(min_shared=1):
        raise RuntimeError("prebuild-secret")

    monkeypatch.setattr(mc, "_get_payload", boom)
    with caplog.at_level(logging.WARNING, logger="api.market_connections"):
        mc._prebuild_connections_bg()
    assert "prebuild failed" in caplog.text
    assert "RuntimeError" in caplog.text
    assert "prebuild-secret" not in caplog.text


def test_prebuild_is_opt_in_and_first_request_builds_lazily(auth_client, mock_loaders, monkeypatch):
    """Default boot schedules no prebuild; the first request builds the graph."""
    monkeypatch.delenv("MARKET_CONNECTIONS_PREBUILD", raising=False)
    assert mc._maybe_prebuild_connections() is False
    assert mock_loaders["snapshot"] == 0

    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    assert mock_loaders["snapshot"] == 1


def test_prebuild_warm_path_serves_same_payload_without_rebuild(
    auth_client, mock_loaders, monkeypatch
):
    """When the prebuild is opted in, its consumer gets the cached graph back."""
    monkeypatch.setenv("MARKET_CONNECTIONS_PREBUILD", "1")
    mc._prebuild_connections_bg()  # exactly what the prebuild thread runs
    assert mock_loaders["snapshot"] == 1
    with mc._cache_lock:
        warmed = mc._cache["payload"]

    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert mock_loaders["snapshot"] == 1
    assert body["meta"]["generated_at"] == warmed["meta"]["generated_at"]
    assert body["nodes"] == warmed["nodes"]
    assert body["edges"] == warmed["edges"]


def test_disk_seed_served_stale_on_cold_and_rebuild_triggered(auth_client, mock_loaders, monkeypatch, tmp_path):
    path = _enable_disk(monkeypatch, tmp_path)
    first = auth_client.get("/api/market/connections").json()
    assert not first["meta"].get("stale")
    assert path.exists()
    assert mock_loaders["snapshot"] == 1

    mc._clear_cache()
    mc._seed_from_disk_if_cold()
    assert mc._cache["built_at_monotonic"] == float("-inf")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(mc.time, "monotonic", lambda: 120.0)
        assert mc.time.monotonic() - mc._cache["built_at_monotonic"] >= mc._cache_ttl_seconds()
    entered = threading.Event()
    release = threading.Event()
    entries = {"n": 0}

    def gated_snapshot(universe="all_equity"):
        entries["n"] += 1
        entered.set()
        release.wait(timeout=10)
        mock_loaders["snapshot"] += 1
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(ROWS),
            "stale": False,
            "rows": copy.deepcopy(ROWS),
        }

    monkeypatch.setattr(mc, "_load_snapshot", gated_snapshot)
    try:
        resp = auth_client.get("/api/market/connections?min_shared=2")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["meta"].get("stale") is True
        assert body["meta"]["generated_at"] == first["meta"]["generated_at"]
        assert len(body["nodes"]) == len(first["nodes"])
        assert {(e["source"], e["target"]) for e in body["edges"]} == {
            ("NIFTY", "Finance"), ("BANKNIFTY", "Finance"),
        }
        assert entered.wait(timeout=5), "seeded stale must trigger one background rebuild"
        assert entries["n"] == 1
        assert auth_client.get("/api/market/connections").json()["meta"].get("stale") is True
        assert entries["n"] == 1
    finally:
        release.set()
    fresh = _wait_for_fresh(auth_client)
    assert fresh is not None
    assert mock_loaders["snapshot"] == 2


def test_corrupt_disk_file_ignored_blocking_build(auth_client, mock_loaders, monkeypatch, tmp_path):
    path = _enable_disk(monkeypatch, tmp_path)
    path.write_text("not json{{{", encoding="utf-8")
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert not body["meta"].get("stale")
    assert len(body["nodes"]) == 6
    assert mock_loaders["snapshot"] == 1
    assert json.loads(path.read_text(encoding="utf-8"))["cache_schema"] == 1


def test_too_old_disk_seed_ignored(auth_client, mock_loaders, monkeypatch, tmp_path):
    path = _enable_disk(monkeypatch, tmp_path)
    first = auth_client.get("/api/market/connections").json()
    data = json.loads(path.read_text(encoding="utf-8"))
    data["saved_at"] = time.time() - 90_000
    path.write_text(json.dumps(data), encoding="utf-8")
    mc._clear_cache()
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert not body["meta"].get("stale")
    assert len(body["nodes"]) == len(first["nodes"])
    assert len(body["edges"]) == len(first["edges"])
    assert mock_loaders["snapshot"] == 2


def test_disk_write_failure_does_not_break_build(auth_client, mock_loaders, monkeypatch, tmp_path, caplog):
    blocker = tmp_path / "blocker"
    blocker.write_text("x", encoding="utf-8")
    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", str(blocker / "cache.json"))
    with caplog.at_level(logging.WARNING, logger="api.market_connections"):
        resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert len(body["nodes"]) == 6
    assert mock_loaders["snapshot"] == 1
    assert "disk cache write failed" in caplog.text


def test_resolved_disk_path_absolute_root_anchored_and_seed_roundtrip(auth_client, mock_loaders, monkeypatch, tmp_path):
    monkeypatch.delenv("MARKET_CONNECTIONS_DISK_CACHE", raising=False)
    default = mc._resolved_disk_cache_path()
    assert default == (mc._ROOT / "experiments" / "data" / "market_screen" / "market_connections_cache.json").resolve()
    assert default.is_absolute()

    # Relative override anchors at _ROOT, never the process cwd.
    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", "relative/cache.json")
    monkeypatch.chdir(tmp_path)
    assert mc._resolved_disk_cache_path() == (mc._ROOT / "relative" / "cache.json").resolve()

    path = _enable_disk(monkeypatch, tmp_path)
    resolved = mc._resolved_disk_cache_path()
    assert resolved == path.resolve()
    assert mc._disk_cache_path() == resolved
    resp = auth_client.get("/api/market/connections")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert resolved.exists()
    mc._clear_cache()
    mc._seed_from_disk_if_cold()
    assert mc._cache["payload"] is not None
    assert mc._cache["payload"]["nodes"] == body["nodes"]
    assert mc._cache["payload"]["edges"] == body["edges"]


def test_disk_roundtrip_equality(auth_client, mock_loaders, monkeypatch, tmp_path):
    path = _enable_disk(monkeypatch, tmp_path)
    before = time.time()
    body = auth_client.get("/api/market/connections").json()
    data = json.loads(path.read_text(encoding="utf-8"))
    assert data["cache_schema"] == 1
    assert before <= data["saved_at"] <= time.time()
    assert data["payload"]["meta"]["min_shared"] == 1
    assert data["payload"]["nodes"] == body["nodes"]
    assert data["payload"]["edges"] == body["edges"]
    mc._clear_cache()
    loaded = mc._load_disk_payload()
    assert loaded is not None
    assert len(loaded["nodes"]) == len(body["nodes"])
    assert len(loaded["edges"]) == len(body["edges"])
    assert loaded["nodes"] == body["nodes"]
    assert loaded["edges"] == body["edges"]


def test_us_universe_payload(auth_client, mock_loaders, monkeypatch):
    calls = _install_us(monkeypatch)
    resp = auth_client.get("/api/market/connections?universe=us")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["meta"]["universe"] == "us"
    assert body["meta"]["sources"]["snapshot"] == "build_snapshot(universe=us)"
    assert "us_index_members" in body["meta"]["sources"]["indices"]
    assert calls["snapshot_universes"] == ["us"]
    assert calls["theme"] == 0
    kinds = {}
    for node in body["nodes"]:
        kinds[node["kind"]] = kinds.get(node["kind"], 0) + 1
    assert kinds == {"index": 3, "sector": 3}
    assert all(n["kind"] != "theme" for n in body["nodes"])
    assert {n["id"] for n in body["nodes"] if n["kind"] == "index"} == {"SP500", "NASDAQ100", "DOW30"}
    assert {n["id"] for n in body["nodes"] if n["kind"] == "sector"} == {"Technology", "Healthcare", "Energy"}
    for nid, expected_in in (("SP500", 6), ("NASDAQ100", 3), ("DOW30", 3)):
        node = _node(body, nid)
        assert node["in_snapshot_count"] == expected_in > 0
        assert all(m["mcap_cr"] is None for m in node["members"])
        assert all(m["mcap_usd_b"] is not None for m in node["members"])
    assert _edge(body, "SP500", "Technology")["shared_symbols"] == 3
    assert _edge(body, "DOW30", "Healthcare")["shared_symbols"] == 2
    assert _edge(body, "NASDAQ100", "Technology")["shared_symbols"] == 3
    assert all(e["pair"] == "index-sector" for e in body["edges"])
    kind_of = {n["id"]: n["kind"] for n in body["nodes"]}
    for edge in body["edges"]:
        assert kind_of[edge["source"]] != kind_of[edge["target"]], edge
        assert edge["shared_symbols"] > 0
        assert edge["shared_mcap_cr"] == 0.0
        assert edge["shared_usd_b"] is not None
    assert body["meta"]["failures"] == []
    assert body["meta"]["coverage"]["theme_members_total"] == 0


def test_us_universe_bogus_422(auth_client, mock_loaders):
    assert auth_client.get("/api/market/connections?universe=bogus").status_code == 422
    assert mock_loaders["snapshot"] == 0


def test_caches_are_per_universe(auth_client, mock_loaders, monkeypatch):
    india = auth_client.get("/api/market/connections").json()
    assert india["meta"]["universe"] == "all_equity"
    assert mock_loaders["snapshot"] == 1
    _install_us(monkeypatch)
    us = auth_client.get("/api/market/connections?universe=us").json()
    assert us["meta"]["universe"] == "us"
    india2 = auth_client.get("/api/market/connections").json()
    assert india2["meta"]["universe"] == "all_equity"
    assert india2["nodes"] == india["nodes"]
    assert mock_loaders["snapshot"] == 1
    us2 = auth_client.get("/api/market/connections?universe=us").json()
    assert us2["nodes"] == us["nodes"]


def test_disk_cache_path_per_universe_and_disabled_values(monkeypatch, tmp_path):
    monkeypatch.delenv("MARKET_CONNECTIONS_DISK_CACHE", raising=False)
    default = mc._resolved_disk_cache_path()
    us_default = mc._resolved_disk_cache_path("us")
    assert default.name == "market_connections_cache.json"
    assert us_default.name == "market_connections_cache_us.json"
    assert default.parent == us_default.parent

    path = tmp_path / "cache.json"
    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", str(path))
    assert mc._resolved_disk_cache_path() == path.resolve()
    assert mc._resolved_disk_cache_path("us") == (tmp_path / "cache_us.json").resolve()
    assert mc._disk_cache_path("us") == (tmp_path / "cache_us.json").resolve()

    monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", "relative/cache.json")
    assert mc._resolved_disk_cache_path("us") == (mc._ROOT / "relative" / "cache_us.json").resolve()

    for value in ("0", "off", "false", "no", "FALSE", " No "):
        monkeypatch.setenv("MARKET_CONNECTIONS_DISK_CACHE", value)
        assert mc._resolved_disk_cache_path() is None
        assert mc._resolved_disk_cache_path("us") is None


def test_us_disk_roundtrip_and_universe_mismatch(auth_client, mock_loaders, monkeypatch, tmp_path):
    default_path = _enable_disk(monkeypatch, tmp_path)
    us_path = mc._resolved_disk_cache_path("us")
    assert us_path == (tmp_path / "market_connections_cache_us.json").resolve()
    _install_us(monkeypatch)
    body = auth_client.get("/api/market/connections?universe=us").json()
    assert body["meta"]["universe"] == "us"
    assert us_path.exists()
    assert not default_path.exists()
    data = json.loads(us_path.read_text(encoding="utf-8"))
    assert data["cache_schema"] == 1
    assert data["payload"]["meta"]["universe"] == "us"
    loaded = mc._load_disk_payload("us")
    assert loaded is not None
    assert loaded["nodes"] == body["nodes"]
    assert mc._load_disk_payload() is None
    # A US payload sitting at the default path must not seed the India cache.
    default_path.write_text(json.dumps(data), encoding="utf-8")
    assert mc._load_disk_payload() is None
    assert mc._load_disk_payload("all_equity") is None


def test_us_index_members_loader_normalization_and_unknown(tmp_path, monkeypatch):
    import api.us_index_members as us_members

    assert us_members._normalize_symbol(" brk/b ") == "BRK.B"
    assert us_members._normalize_symbol("BF/B") == "BF.B"
    assert us_members.members_for_us_index("NOPE") is None
    assert us_members.members_for_us_index("") is None
    sp500 = us_members.members_for_us_index("SP500")
    assert sp500 is not None and len(sp500) >= 500
    for sym in ("AAPL", "MSFT", "NVDA", "BRK.B", "BF.B"):
        assert sym in sp500
    assert all("/" not in s for s in sp500)
    assert sp500 == sorted(sp500)
    ndx = us_members.members_for_us_index("NASDAQ100")
    assert ndx is not None and len(ndx) >= 100
    for sym in ("AAPL", "MSFT", "NVDA"):
        assert sym in ndx
    dow = us_members.members_for_us_index("DOW30")
    assert dow is not None and len(dow) == 30
    for sym in ("AAPL", "UNH", "JNJ"):
        assert sym in dow

    fake = tmp_path / "us_index_members.json"
    fake.write_text(
        json.dumps({"indices": {"TEST": [" brk/b ", "aapl", "BF/B"]}}), encoding="utf-8"
    )
    monkeypatch.setattr(us_members, "_DATA_PATH", fake)
    us_members._clear_cache()
    try:
        assert us_members.members_for_us_index("test") == ["AAPL", "BF.B", "BRK.B"]
        assert us_members.members_for_us_index("UNKNOWN") is None
    finally:
        us_members._clear_cache()


def test_usd_b_of_guard():
    assert mc._usd_b_of({"marketCapUsdB": 12.5}) == 12.5
    assert mc._usd_b_of({"marketCapUsdB": 3000}) == 3000.0
    assert mc._usd_b_of({"marketCapUsdB": 0}) is None
    assert mc._usd_b_of({"marketCapUsdB": -1.0}) is None
    assert mc._usd_b_of({"marketCapUsdB": float("nan")}) is None
    assert mc._usd_b_of({"marketCapUsdB": float("inf")}) is None
    assert mc._usd_b_of({"marketCapUsdB": True}) is None
    assert mc._usd_b_of({"marketCapUsdB": "12.5"}) is None
    assert mc._usd_b_of({"marketCapUsdB": None}) is None
    assert mc._usd_b_of({}) is None
    # INR key must not leak into the USD helper.
    assert mc._usd_b_of({"market_cap_cr": 100.0}) is None


def test_us_members_and_edges_carry_usd_b(auth_client, mock_loaders, monkeypatch):
    _install_us(monkeypatch)
    body = auth_client.get("/api/market/connections?universe=us").json()
    sp500 = {m["symbol"]: m for m in _node(body, "SP500")["members"]}
    assert sp500["AAPL"] == {
        "symbol": "AAPL",
        "mcap_cr": None,
        "mcap_usd_b": 3000.0,
        "sector": "Technology",
    }
    assert sp500["MSFT"]["mcap_usd_b"] == 2500.0
    assert sp500["NVDA"]["mcap_usd_b"] == 2000.0
    assert sp500["UNH"]["mcap_usd_b"] == 500.0
    assert sp500["JNJ"]["mcap_usd_b"] == 400.0
    assert sp500["XOM"]["mcap_usd_b"] == 450.0
    assert all(m["mcap_cr"] is None for node in body["nodes"] for m in node["members"])
    # 3000 + 2500 + 2000 / 500 + 400 / 450 (USD billions, skipping no members here)
    assert _edge(body, "SP500", "Technology")["shared_usd_b"] == 7500.0
    assert _edge(body, "NASDAQ100", "Technology")["shared_usd_b"] == 7500.0
    assert _edge(body, "DOW30", "Healthcare")["shared_usd_b"] == 900.0
    assert _edge(body, "SP500", "Healthcare")["shared_usd_b"] == 900.0
    assert _edge(body, "SP500", "Energy")["shared_usd_b"] == 450.0
    # India fields keep today's US shape exactly: sums over no INR caps are 0.0.
    for edge in body["edges"]:
        assert edge["shared_mcap_cr"] == 0.0
        assert edge["shared_usd_b"] is not None and edge["shared_usd_b"] > 0
    assert body["meta"]["universe"] == "us"
    assert any("USD billions" in n for n in body["meta"]["notes"])
    assert "USD billions" in str(body["meta"]["sources"])
    assert "marketCapUsdB" in str(body["meta"]["sources"])


def test_us_missing_usd_caps_are_null_not_zero(auth_client, mock_loaders, monkeypatch):
    rows_no_usd = [
        {k: v for k, v in row.items() if k != "marketCapUsdB"} for row in US_ROWS
    ]

    def snap(universe="all_equity"):
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(rows_no_usd),
            "stale": False,
            "rows": copy.deepcopy(rows_no_usd),
        }

    monkeypatch.setattr(mc, "_load_snapshot", snap)
    monkeypatch.setattr(mc, "_load_index_defs", lambda universe="all_equity": copy.deepcopy(US_INDEX_DEFS))
    monkeypatch.setattr(
        mc, "_load_index_members",
        lambda index_id, universe="all_equity": list(US_MEMBERS.get(index_id, [])),
    )
    body = auth_client.get("/api/market/connections?universe=us").json()
    assert body["edges"], "expected US edges even without USD caps"
    for node in body["nodes"]:
        for member in node["members"]:
            assert member["mcap_usd_b"] is None
            assert member["mcap_cr"] is None
    for edge in body["edges"]:
        assert edge["shared_usd_b"] is None
        assert edge["shared_mcap_cr"] == 0.0


def test_us_partial_usd_caps_edge_sums_known_members_only(auth_client, mock_loaders, monkeypatch):
    rows = copy.deepcopy(US_ROWS)
    for row in rows:
        if row["symbol"] == "AAPL":
            del row["marketCapUsdB"]

    def snap(universe="all_equity"):
        return {
            "as_of": "2026-12-11T01:35:09+05:30",
            "total": len(rows),
            "stale": False,
            "rows": copy.deepcopy(rows),
        }

    monkeypatch.setattr(mc, "_load_snapshot", snap)
    monkeypatch.setattr(mc, "_load_index_defs", lambda universe="all_equity": copy.deepcopy(US_INDEX_DEFS))
    monkeypatch.setattr(
        mc, "_load_index_members",
        lambda index_id, universe="all_equity": list(US_MEMBERS.get(index_id, [])),
    )
    body = auth_client.get("/api/market/connections?universe=us").json()
    sp500 = {m["symbol"]: m for m in _node(body, "SP500")["members"]}
    assert sp500["AAPL"]["mcap_usd_b"] is None
    assert sp500["MSFT"]["mcap_usd_b"] == 2500.0
    # Mirror shared_mcap_cr: sum skips null caps, null only when none are known.
    assert _edge(body, "NASDAQ100", "Technology")["shared_usd_b"] == 4500.0
    assert _edge(body, "DOW30", "Healthcare")["shared_usd_b"] == 900.0


def test_india_payload_usd_fields_null_everywhere(auth_client, mock_loaders):
    body = auth_client.get("/api/market/connections").json()
    assert body["meta"]["universe"] == "all_equity"
    for node in body["nodes"]:
        for member in node["members"]:
            assert member["mcap_usd_b"] is None
    for edge in body["edges"]:
        assert edge["shared_usd_b"] is None
    assert _edge(body, "BANKNIFTY", "Finance")["shared_mcap_cr"] == 500.0
    finance = {m["symbol"]: m for m in _node(body, "Finance")["members"]}
    assert finance["RELIANCE"]["mcap_cr"] == 300.0
    assert finance["RELIANCE"]["mcap_usd_b"] is None


def test_legacy_disk_payload_without_usd_fields_not_rejected(auth_client, mock_loaders, monkeypatch, tmp_path):
    path = _enable_disk(monkeypatch, tmp_path)
    body = auth_client.get("/api/market/connections").json()
    # Strip the additive fields to mimic a schema=1 payload written before they existed.
    legacy = copy.deepcopy(body)
    for node in legacy["nodes"]:
        for member in node["members"]:
            member.pop("mcap_usd_b", None)
    for edge in legacy["edges"]:
        edge.pop("shared_usd_b", None)
    data = {"cache_schema": 1, "saved_at": time.time(), "payload": legacy}
    path.write_text(json.dumps(data), encoding="utf-8")
    mc._clear_cache()
    loaded = mc._load_disk_payload()
    assert loaded is not None
    assert loaded["nodes"] == legacy["nodes"]
    assert loaded["edges"] == legacy["edges"]
    assert all("mcap_usd_b" not in m for n in loaded["nodes"] for m in n["members"])
