"""Symbol taxonomy endpoint — mocked/local fixtures, no network, no git writes.

Covers: NIFTY 50 member + weight, non-member, theme membership (seed + DB
merge), missing snapshot -> null sector, unknown 404, cache/as-of, DB
unavailable fallback, and the "no TradingView per request" guard.

All upstream sources are patched at the module seams so the tests never touch
the instruments DB, Redis, disk cache or TradingView.
"""

import sys
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import config  # noqa: E402
import api.sector as sector_module  # noqa: E402
import api.symbol_taxonomy as tax  # noqa: E402
import cache.redis_client as redis_client  # noqa: E402


def _db_down(*args, **kwargs):
    raise RuntimeError("DB unavailable (test)")


@pytest.fixture(autouse=True)
def _isolate_sources(monkeypatch):
    """Deterministic, offline defaults: no DB, no Redis, no disk, no snapshot,
    no registry, no instrument catalog. Individual tests override as needed."""
    tax._clear_cache()
    monkeypatch.setattr(tax, "_read_cache", lambda key: None)
    monkeypatch.setattr(tax, "_write_cache", lambda key, data: None)
    monkeypatch.setattr(redis_client, "cache_get", lambda key: None)
    monkeypatch.setattr(redis_client, "cache_set", lambda key, value, ttl=None: False)
    monkeypatch.setattr(tax, "_load_index_registry", lambda: {"as_of": None, "source": None, "indices": []})
    monkeypatch.setattr(tax, "_load_sector_snapshot", lambda: None)
    monkeypatch.setattr(tax, "_load_instrument_catalog", lambda: ({}, frozenset()))
    # DB theme membership unavailable by default -> fail-soft to the seed.
    monkeypatch.setattr(sector_module, "_load_theme_membership", _db_down)
    yield
    tax._clear_cache()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(tax.router)
    with TestClient(app) as c:
        yield c


def _get(client, symbol, market="india"):
    return client.get(f"/api/symbols/{symbol}/taxonomy", params={"market": market})


# ===== NIFTY 50 =====


def test_nifty50_member_has_weight_and_as_of(client):
    r = _get(client, "HDFCBANK")
    assert r.status_code == 200
    data = r.json()
    assert data["symbol"] == "HDFCBANK"
    assert data["market"] == "india"
    assert data["indices"] == [
        {"id": "NIFTY50", "name": "NIFTY 50", "weight_pct": 10.73, "as_of": "2026-10-15"}
    ]
    assert data["universes"] == ["NIFTY50"]
    assert "NIFTY50_WEIGHTS" in data["source"]
    assert "2026-10-15" in data["source"]
    # as_of is an explicit IST build timestamp, not a bare host clock.
    parsed = datetime.fromisoformat(data["as_of"])
    assert parsed.tzinfo is not None
    assert parsed.utcoffset() == timedelta(hours=5, minutes=30)


def test_non_member_has_no_indices(client):
    r = _get(client, "HAL")  # in the curated defence theme, not NIFTY 50
    assert r.status_code == 200
    data = r.json()
    assert data["indices"] == []
    assert data["universes"] == []
    assert "defence" in {t["slug"] for t in data["themes"]}


# ===== Themes =====


def test_theme_membership_merges_seed_and_active_db(client, monkeypatch):
    monkeypatch.setattr(
        tax,
        "_load_theme_db",
        lambda: (
            {"defence-plus": {"name": "Defence Plus", "category": "Industrials"}},
            {"defence-plus": {"IDEAFORGE"}},
        ),
    )
    r = _get(client, "IDEAFORGE")
    assert r.status_code == 200
    slugs = {t["slug"] for t in r.json()["themes"]}
    assert "defence" in slugs          # from data/themes.json seed
    assert "drones-space" in slugs     # also in the seed (IDEAFORGE is in two)
    assert "defence-plus" in slugs     # from active DB Theme membership
    by_slug = {t["slug"]: t for t in r.json()["themes"]}
    assert by_slug["defence-plus"]["name"] == "Defence Plus"
    assert by_slug["defence-plus"]["category"] == "Industrials"


def test_db_unavailable_falls_back_to_seed_only(client):
    # autouse fixture makes _load_theme_membership raise; the endpoint must still
    # return 200 with the seed themes instead of 500.
    r = _get(client, "HAL")
    assert r.status_code == 200
    data = r.json()
    assert "defence" in {t["slug"] for t in data["themes"]}
    assert "db:Theme unavailable (seed only)" in data["source"]


# ===== Sector / industry snapshot =====


def test_missing_snapshot_yields_null_sector_industry(client):
    r = _get(client, "HDFCBANK")
    assert r.status_code == 200
    assert r.json()["sector"] is None
    assert r.json()["industry"] is None
    assert "sector/industry: absent (no snapshot)" in r.json()["source"]


def test_present_snapshot_populates_sector_industry(client, monkeypatch):
    monkeypatch.setattr(
        tax,
        "_load_sector_snapshot",
        lambda: {
            "as_of": "2026-12-01",
            "source": "TradingView scanner (india) — single scan",
            "symbols": {"HDFCBANK": {"sector": "Finance", "industry": "Banks"}},
        },
    )
    r = _get(client, "HDFCBANK")
    assert r.status_code == 200
    assert r.json()["sector"] == "Finance"
    assert r.json()["industry"] == "Banks"
    assert "TradingView scanner" in r.json()["source"]


# ===== Unknown / unsupported =====


def test_unknown_symbol_returns_404_with_clear_detail(client):
    r = _get(client, "ZZZZNOTREAL")
    assert r.status_code == 404
    assert "ZZZZNOTREAL" in r.json()["detail"]


def test_unsupported_market_returns_404(client):
    r = _get(client, "HDFCBANK", market="america")
    assert r.status_code == 404
    assert "america" in r.json()["detail"]


# ===== Cache / as_of =====


def test_cache_reuses_one_build_and_keeps_as_of(client, monkeypatch):
    calls = {"n": 0}
    real_load = tax._load_nifty50

    def counting_load():
        calls["n"] += 1
        return real_load()

    monkeypatch.setattr(tax, "_load_nifty50", counting_load)
    clock = [100.0]
    monkeypatch.setattr(tax, "_clock", lambda: clock[0])

    first = _get(client, "INFY")
    second = _get(client, "INFY")
    assert first.status_code == second.status_code == 200
    assert calls["n"] == 1, "second request should be served from the 24 h cache"
    assert first.json()["as_of"] == second.json()["as_of"]

    # Advancing past the TTL forces exactly one fresh build.
    clock[0] = 100.0 + tax.CACHE_TTL_SEC + 1
    third = _get(client, "INFY")
    assert third.status_code == 200
    assert calls["n"] == 2


def test_get_symbol_taxonomy_direct_signature():
    tax._clear_cache()
    record = tax.get_symbol_taxonomy("TCS", market="india")
    assert isinstance(record, dict)
    assert record["symbol"] == "TCS"
    assert record["market"] == "india"
    with pytest.raises(tax.TaxonomyNotFound):
        tax.get_symbol_taxonomy("QQQQUNKNOWN")
    tax._clear_cache()


# ===== Tradability (omitted, never guessed) =====


def test_tradability_flags_omitted_when_fno_source_unavailable(client):
    r = _get(client, "HDFCBANK")
    assert r.json()["tradability"] == {"fno": None, "options": None, "index": None}
    assert "tradability: unavailable (flags omitted)" in r.json()["source"]


def test_tradability_derived_when_fno_universe_is_loaded(client, monkeypatch):
    monkeypatch.setattr(
        tax,
        "_load_instrument_catalog",
        lambda: ({"HDFCBANK": {"name": "HDFC Bank", "exchange": "NSE"}}, frozenset({"HDFCBANK"})),
    )
    tax._clear_cache()
    r = _get(client, "HDFCBANK")
    assert r.json()["name"] == "HDFC Bank"
    assert r.json()["exchange"] == "NSE"
    assert r.json()["tradability"]["fno"] is True
    assert r.json()["tradability"]["options"] is True
    assert r.json()["tradability"]["index"] is None  # not derived in Phase 1


# ===== Optional index registry =====


def test_index_registry_extends_indices_and_universes(client, monkeypatch):
    monkeypatch.setattr(
        tax,
        "_load_index_registry",
        lambda: {
            "as_of": "2026-10-15",
            "source": "NSE Indices factsheet",
            "indices": [
                {
                    "id": "NIFTY100",
                    "name": "NIFTY 100",
                    "as_of": "2026-10-15",
                    "source": "NSE Indices factsheet",
                    "symbols": {"HAL", "HDFCBANK"},
                    "weights": {"HAL": 0.42},
                }
            ],
        },
    )
    tax._clear_cache()
    r = _get(client, "HAL")
    assert r.status_code == 200
    assert [i["id"] for i in r.json()["indices"]] == ["NIFTY100"]
    assert r.json()["indices"][0]["weight_pct"] == 0.42
    assert r.json()["universes"] == ["NIFTY100"]
    assert "NSE Indices factsheet" in r.json()["source"]


def test_absent_registry_still_normalises_to_empty():
    assert tax._load_index_registry()["indices"] == []
    assert tax._normalize_registry({"indices": [{"id": "X", "symbols": []}]})["indices"] == []
    assert tax._normalize_registry("garbage")["indices"] == []


# ===== No TradingView per request (the whole point of the cached API) =====


def test_endpoint_never_calls_tradingview(client, monkeypatch):
    import api.tv.cache as tv_cache
    import api.tv.client as tv_client
    import api.rotation as rotation

    def boom(*args, **kwargs):
        raise AssertionError("TradingView must not be called per request")

    monkeypatch.setattr(tv_client, "scan_raw", boom)
    monkeypatch.setattr(tv_client, "scan_frame", boom)
    monkeypatch.setattr(tv_cache, "scan_frame_cached", boom)
    monkeypatch.setattr(rotation, "_fetch_rotation_frame", boom)
    tax._clear_cache()
    r = _get(client, "HDFCBANK")
    assert r.status_code == 200


# ===== Offline build script: pure builder (no network) =====


def test_build_symbol_taxonomy_snapshot_pure():
    import importlib.util

    path = ROOT / "scripts" / "market" / "build_symbol_taxonomy.py"
    spec = importlib.util.spec_from_file_location("build_symbol_taxonomy_under_test", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    frame = pd.DataFrame(
        {
            "name": ["NSE:BAJAJ_AUTO", "HDFCBANK", "BLANKROW", None],
            "sector": ["Industrials", "Finance", "", None],
            "industry": ["Auto", "Banks", "nan", float("nan")],
        }
    )
    snap = mod.build_snapshot(frame, as_of="2026-12-01", source="unit-test")
    assert snap["as_of"] == "2026-12-01"
    assert snap["source"] == "unit-test"
    assert snap["symbols"]["BAJAJ-AUTO"] == {"sector": "Industrials", "industry": "Auto"}
    assert snap["symbols"]["HDFCBANK"] == {"sector": "Finance", "industry": "Banks"}
    assert "BLANKROW" not in snap["symbols"]  # blank classification never guessed
    assert len(snap["symbols"]) == 2
    # Empty frame never overwrites a good snapshot with a blank one.
    assert mod.build_snapshot(pd.DataFrame())["symbols"] == {}


def test_build_symbol_taxonomy_main_writes_snapshot(tmp_path, monkeypatch):
    import importlib.util

    path = ROOT / "scripts" / "market" / "build_symbol_taxonomy.py"
    spec = importlib.util.spec_from_file_location("build_symbol_taxonomy_main_under_test", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    frame = pd.DataFrame(
        {
            "name": ["HDFCBANK", "INFY"],
            "sector": ["Finance", "Technology"],
            "industry": ["Banks", "IT Services"],
        }
    )
    monkeypatch.setattr(mod, "_fetch_frame_once", lambda market: frame)
    out = tmp_path / "symbol_taxonomy.json"
    assert mod.main(["--output", str(out)]) == 0
    payload = __import__("json").loads(out.read_text(encoding="utf-8"))
    assert set(payload) == {"as_of", "source", "symbols"}
    assert payload["symbols"]["HDFCBANK"] == {"sector": "Finance", "industry": "Banks"}
    assert payload["symbols"]["INFY"] == {"sector": "Technology", "industry": "IT Services"}

    # An empty/failed frame exits non-zero and leaves the good file untouched.
    before = out.read_text(encoding="utf-8")
    monkeypatch.setattr(mod, "_fetch_frame_once", lambda market: pd.DataFrame())
    assert mod.main(["--output", str(out)]) == 1
    assert out.read_text(encoding="utf-8") == before
