"""
Tests for the DB-backed themes taxonomy.

Covers (all against in-memory SQLite — never touches db/alphashri.db):
- seed upsert idempotency + unknown-symbol drop (+ prune + dry-run)
- classify=theme aggregation: market-cap weighting, counts, sort desc
- GET /api/sector/themes list + GET /api/sector/themes/{slug} detail (+404)
- migration revision chain (validate_migrations.py covers the file)
"""

import importlib.util
import json
import sys
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from api import sector as sector_module  # noqa: E402
from api.sector import router  # noqa: E402
from db.models.taxonomy import Theme, ThemeConstituent  # noqa: E402

# PR tier: these must run on develop/main PRs, not only the nightly sweep.
pytestmark = pytest.mark.unit


def _load_seed_module():
    path = ROOT / "scripts" / "seed_themes.py"
    spec = importlib.util.spec_from_file_location("seed_themes_under_test", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


seed_mod = _load_seed_module()

SEED_ITEMS = [
    {
        "slug": "defence",
        "name": "Defence",
        "category": "Industrials",
        "description": "Defence makers",
        "source": "curated",
        "symbols": ["HAL", "BEL", "BOGUS1"],
    },
    {
        "slug": "railways",
        "name": "Railways",
        "category": "Industrials",
        "description": "",
        "source": "curated",
        "symbols": ["RVNL", "IRFC", "HAL"],  # HAL in two themes (many-to-many)
    },
]

VALID = {"HAL", "BEL", "RVNL", "IRFC"}

EXPECTED_PSU_SYMBOLS = {
    "BANKINDIA", "SBIN", "BANKBARODA", "PNB", "CANBK", "UNIONBANK",
    "INDIANB", "MAHABANK", "CENTRALBK", "IOB", "UCOBANK", "PSB",
}


def _psu_theme_from_seed():
    items = seed_mod.load_theme_file(ROOT / "data" / "themes.json")
    found = [i for i in items if i.get("slug") == "psu-banks"]
    assert len(found) == 1
    return found[0]



def test_seed_upsert_creates_themes_and_drops_unknown(test_db):
    summary = seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    assert summary["themes_upserted"] == 2
    assert summary["themes_created"] == 2
    assert summary["themes_updated"] == 0
    # BOGUS1 dropped: 2 + 3 constituents
    assert summary["constituents_inserted"] == 5
    assert summary["unknown_symbols"] == ["BOGUS1"]

    assert test_db.query(Theme).count() == 2
    assert test_db.query(ThemeConstituent).count() == 5
    defence = test_db.query(Theme).filter(Theme.slug == "defence").one()
    assert defence.version == 1
    assert defence.is_active is True
    syms = sorted(
        r.symbol for r in test_db.query(ThemeConstituent)
        .filter(ThemeConstituent.theme_id == defence.id).all()
    )
    assert syms == ["BEL", "HAL"]


def test_seed_upsert_is_idempotent_and_bumps_version(test_db):
    seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    summary = seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    assert summary["themes_created"] == 0
    assert summary["themes_updated"] == 2
    assert test_db.query(Theme).count() == 2
    assert test_db.query(ThemeConstituent).count() == 5
    versions = sorted(t.version for t in test_db.query(Theme).all())
    assert versions == [2, 2]


def test_seed_replaces_constituents_on_reseed(test_db):
    seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    changed = [dict(SEED_ITEMS[0], symbols=["BEL"])]
    summary = seed_mod.upsert_themes(test_db, changed, valid_symbols=VALID)
    assert summary["constituents_inserted"] == 1
    defence = test_db.query(Theme).filter(Theme.slug == "defence").one()
    syms = [
        r.symbol for r in test_db.query(ThemeConstituent)
        .filter(ThemeConstituent.theme_id == defence.id).all()
    ]
    assert syms == ["BEL"]
    # untouched theme keeps its members
    assert test_db.query(ThemeConstituent).count() == 1 + 3


def test_seed_prune_deactivates_missing_themes(test_db):
    seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    summary = seed_mod.upsert_themes(
        test_db, SEED_ITEMS[:1], valid_symbols=VALID, prune=True
    )
    assert summary["pruned"] == ["railways"]
    railways = test_db.query(Theme).filter(Theme.slug == "railways").one()
    assert railways.is_active is False


def test_seed_dry_run_writes_nothing(test_db):
    summary = seed_mod.upsert_themes(
        test_db, SEED_ITEMS, valid_symbols=VALID, dry_run=True
    )
    assert summary["dry_run"] is True
    assert summary["themes_upserted"] == 2
    assert test_db.query(Theme).count() == 0
    assert test_db.query(ThemeConstituent).count() == 0


def test_psu_banks_theme_in_seed_file():
    theme = _psu_theme_from_seed()
    assert theme["name"] == "PSU Banks"
    assert theme["category"] == "Financial"
    assert theme["source"] == "curated"
    assert set(theme["symbols"]) == EXPECTED_PSU_SYMBOLS
    assert len(theme["symbols"]) == 12
    assert "J&KBANK" not in theme["symbols"]


def test_psu_banks_round_trip(test_db):
    summary = seed_mod.upsert_themes(
        test_db, [_psu_theme_from_seed()], valid_symbols=set(EXPECTED_PSU_SYMBOLS)
    )
    assert summary["themes_created"] == 1
    assert summary["constituents_inserted"] == 12
    assert summary["unknown_symbols"] == []
    theme = test_db.query(Theme).filter(Theme.slug == "psu-banks").one()
    syms = {
        r.symbol for r in test_db.query(ThemeConstituent)
        .filter(ThemeConstituent.theme_id == theme.id).all()
    }
    assert syms == EXPECTED_PSU_SYMBOLS


def test_load_valid_symbols_falls_back_to_instruments_json_when_db_empty(
    test_db, tmp_path, monkeypatch, capsys
):
    # Fresh-DB trap: instrument cache and instruments table both empty, so the
    # curated symbols must come from nse_instruments.json (segment NSE_EQ only —
    # a mapped BE symbol such as TBZ is valid, matching the DB-path behaviour).
    instruments = tmp_path / "nse_instruments.json"
    instruments.write_text(json.dumps([
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "hal"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "BEL"},
        {"segment": "NSE_EQ", "instrument_type": "BE", "trading_symbol": "TBZ"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "RVNL"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "IRFC"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "hal"},
        {"segment": "NSE_FO", "instrument_type": "CE", "trading_symbol": "NOPE"},
        {"segment": "NSE_EQ", "instrument_type": "EQ"},
        "not-a-dict",
    ]), encoding="utf-8")
    monkeypatch.setattr("api.symbols._load_instruments", lambda: [])
    valid = seed_mod.load_valid_symbols(test_db, instruments_json_path=instruments)
    assert valid == {"HAL", "BEL", "TBZ", "RVNL", "IRFC"}
    assert "nse_instruments.json" in capsys.readouterr().out
    summary = seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=valid)
    assert summary["constituents_inserted"] == 5
    assert summary["unknown_symbols"] == ["BOGUS1"]


def test_load_valid_symbols_prefers_instrument_cache_over_json_fallback(
    tmp_path, monkeypatch
):
    instruments = tmp_path / "nse_instruments.json"
    instruments.write_text(json.dumps([
        {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "RVNL"},
    ]), encoding="utf-8")
    monkeypatch.setattr(
        "api.symbols._load_instruments",
        lambda: [{"segment": "NSE_EQ", "trading_symbol": "HAL"}],
    )
    assert seed_mod.load_valid_symbols(instruments_json_path=instruments) == {"HAL"}


def _theme_df() -> pd.DataFrame:
    return pd.DataFrame({
        'name': ['HAL', 'BEL', 'RVNL', 'IRFC', 'TCS'],
        'sector': ['Ind', 'Ind', 'Ind', 'Ind', 'Tech'],
        'industry': ['Def', 'Def', 'Rail', 'Rail', 'IT'],
        'change': [4.0, 2.0, -1.0, 1.0, 10.0],
        'Perf.W': [0.0, 0.0, 0.0, 0.0, 0.0],
        'Perf.1M': [0.0, 0.0, 0.0, 0.0, 0.0],
        'Perf.3M': [0.0, 0.0, 0.0, 0.0, 0.0],
        'Perf.6M': [0.0, 0.0, 0.0, 0.0, 0.0],
        'Perf.YTD': [0.0, 0.0, 0.0, 0.0, 0.0],
        'Perf.Y': [0.0, 0.0, 0.0, 0.0, 0.0],
        'market_cap_basic': [300.0, 100.0, 200.0, 200.0, 9999.0],
    })


def test_aggregate_theme_groups_weighting_counts_sort():
    mapping = {
        "defence": {"HAL", "BEL"},
        "railways": {"RVNL", "IRFC", "HAL"},  # HAL shared across themes
    }
    items = sector_module._aggregate_theme_groups(_theme_df(), "change", mapping)
    by_name = {g.name: g for g in items}
    # defence: (4*300 + 2*100)/400 = 3.5 ; railways: (-1*200 + 1*200 + 4*300)/700 = 1.71
    assert by_name["defence"].change == 3.5
    assert by_name["defence"].stock_count == 2
    assert (by_name["defence"].advances, by_name["defence"].declines) == (2, 0)
    assert by_name["railways"].change == round(1200 / 700, 2)
    assert by_name["railways"].stock_count == 3
    assert (by_name["railways"].advances, by_name["railways"].declines) == (2, 1)
    # TCS (not in any theme) contributes nowhere; sorted desc
    assert [g.name for g in items] == ["defence", "railways"]


def test_aggregate_theme_groups_skips_uncovered_and_empty():
    mapping = {"ghost": {"NOPE"}, "empty": set()}
    assert sector_module._aggregate_theme_groups(_theme_df(), "change", mapping) == []
    assert sector_module._aggregate_theme_groups(pd.DataFrame(), "change", {"a": {"HAL"}}) == []
    assert sector_module._aggregate_theme_groups(_theme_df(), "change", {}) == []


def test_aggregate_theme_groups_exact_parity_edge_cases():
    """Shared members, NaN weight, uncovered/empty theme and ties: exact JSON."""
    df = pd.DataFrame({
        'name': ['SHARED', 'A', 'B', 'C', 'D', 'NANW', 'TIE1', 'TIE2', 'UNC', 'SHARED'],
        'change': [4.0, 2.0, -1.0, 1.0, 3.0, 5.0, 2.5, 2.5, 99.0, -50.0],
        'market_cap_basic': [300.0, 100.0, 200.0, 200.0, 200.0, None,
                             100.0, 100.0, 9999.0, 1.0],
    })
    mapping = {
        't_shared1': {' shared ', 'A'},
        't_shared2': {'SHARED', 'C', 'D'},
        't_nanw': {'NANW'},
        't_tie1': {'TIE1'},
        't_tie2': {'TIE2'},
        't_uncovered': {'MISSING'},
        't_empty': set(),
    }
    info = {slug: {'name': f'Name {slug}'} for slug in mapping}
    items = sector_module._aggregate_theme_groups(df, 'change', mapping, info)
    assert json.dumps([g.model_dump() for g in items]) == json.dumps([
        {'name': 'Name t_shared1', 'change': 3.5, 'stock_count': 2,
         'advances': 2, 'declines': 0, 'slug': 't_shared1',
         'near_high_pct': None, 'near_low_pct': None, 'median_pos_52w': None},
        {'name': 'Name t_shared2', 'change': 2.86, 'stock_count': 3,
         'advances': 3, 'declines': 0, 'slug': 't_shared2',
         'near_high_pct': None, 'near_low_pct': None, 'median_pos_52w': None},
        {'name': 'Name t_tie1', 'change': 2.5, 'stock_count': 1,
         'advances': 1, 'declines': 0, 'slug': 't_tie1',
         'near_high_pct': None, 'near_low_pct': None, 'median_pos_52w': None},
        {'name': 'Name t_tie2', 'change': 2.5, 'stock_count': 1,
         'advances': 1, 'declines': 0, 'slug': 't_tie2',
         'near_high_pct': None, 'near_low_pct': None, 'median_pos_52w': None},
        {'name': 'Name t_nanw', 'change': 0.0, 'stock_count': 1,
         'advances': 1, 'declines': 0, 'slug': 't_nanw',
         'near_high_pct': None, 'near_low_pct': None, 'median_pos_52w': None},
    ])



@pytest.fixture
def theme_client(test_db_engine, test_db):
    """TestClient with sector router + SessionLocal bound to the in-memory engine."""
    seed_mod.upsert_themes(test_db, SEED_ITEMS, valid_symbols=VALID)
    sector_module._group_cache.clear()
    TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    with patch.object(sector_module, "SessionLocal", TestSession):
        app = FastAPI()
        app.include_router(router)
        with TestClient(app) as c:
            yield c
    sector_module._group_cache.clear()


def test_groups_classify_theme_end_to_end(theme_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_theme_df()):
        resp = theme_client.get("/api/sector/groups", params={"classify": "theme", "period": "1D"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["classify"] == "theme"
    by_name = {g["name"]: g for g in data["groups"]}
    assert set(by_name) == {"Defence", "Railways"}
    assert by_name["Defence"]["change"] == 3.5
    assert by_name["Defence"]["slug"] == "defence"
    assert by_name["Railways"]["stock_count"] == 3
    changes = [g["change"] for g in data["groups"]]
    assert changes == sorted(changes, reverse=True)


def test_groups_classify_theme_india_unchanged(theme_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_theme_df()):
        resp = theme_client.get(
            "/api/sector/groups",
            params={"classify": "theme", "period": "1D", "market": "india"},
        )
    assert resp.status_code == 200
    data = resp.json()
    assert data["market"] == "india"
    assert {g["name"] for g in data["groups"]} == {"Defence", "Railways"}


def test_groups_classify_theme_uses_wide_fetch_limit(theme_client):
    seen = {}

    def fake_fetch(market, limit):
        seen["limit"] = limit
        return _theme_df()

    with patch.object(sector_module, "_fetch_group_data", side_effect=fake_fetch):
        resp = theme_client.get("/api/sector/groups", params={"classify": "theme"})
    assert resp.status_code == 200
    assert seen["limit"] == sector_module.THEME_FETCH_LIMIT >= 3000


def test_groups_classify_theme_empty_when_no_themes(test_db_engine):
    # fresh engine, no theme rows seeded
    sector_module._group_cache.clear()
    TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    with patch.object(sector_module, "SessionLocal", TestSession):
        app = FastAPI()
        app.include_router(router)
        with TestClient(app) as c:
            with patch.object(sector_module, "_fetch_group_data", return_value=_theme_df()):
                resp = c.get("/api/sector/groups", params={"classify": "theme"})
    sector_module._group_cache.clear()
    assert resp.status_code == 200
    assert resp.json()["groups"] == []


def test_themes_list(theme_client):
    resp = theme_client.get("/api/sector/themes")
    assert resp.status_code == 200
    themes = resp.json()["themes"]
    assert [t["slug"] for t in themes] == ["defence", "railways"]  # sorted by name
    by_slug = {t["slug"]: t for t in themes}
    assert by_slug["defence"]["member_count"] == 2
    assert by_slug["railways"]["member_count"] == 3
    assert by_slug["defence"]["category"] == "Industrials"
    assert by_slug["defence"]["description"] == "Defence makers"


def test_theme_members_bulk(theme_client):
    # The heatmap's Group by theme reads the whole symbol -> themes map in one
    # request. "members" must not be parsed as a slug (route order).
    resp = theme_client.get("/api/sector/themes/members")
    assert resp.status_code == 200
    themes = resp.json()["themes"]
    assert [t["slug"] for t in themes] == ["defence", "railways"]
    by_slug = {t["slug"]: t for t in themes}
    assert by_slug["defence"]["name"] == "Defence"
    assert by_slug["defence"]["symbols"] == ["BEL", "HAL"]  # sorted
    assert by_slug["railways"]["symbols"] == sorted(by_slug["railways"]["symbols"])


def test_theme_detail_and_404(theme_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=pd.DataFrame()):
        resp = theme_client.get("/api/sector/themes/defence")
    assert resp.status_code == 200
    data = resp.json()
    assert data["theme"]["slug"] == "defence"
    assert data["theme"]["name"] == "Defence"
    assert data["constituents"] == ["BEL", "HAL"]  # sorted
    # Empty frame: members still listed (back-compat shape), quotes null.
    assert [m["symbol"] for m in data["members"]] == ["BEL", "HAL"]
    assert all(m["price"] is None and m["change"] is None for m in data["members"])

    resp = theme_client.get("/api/sector/themes/no-such-theme")
    assert resp.status_code == 404


def test_theme_detail_members_enriched_from_group_frame(theme_client):
    df = _theme_df()
    df["close"] = [5400.0, 330.5, 650.0, 210.0, 4100.0]
    df["relative_volume"] = [1.8, 0.7, 1.2, 2.4, 1.0]
    df["description"] = [
        "Hindustan Aeronautics Ltd", "Bharat Electronics Ltd", "Rail Vikas Nigam Ltd",
        "Indian Railway Finance Corp Ltd", "Tata Consultancy Services Ltd",
    ]
    df["logoid"] = ["hal", "bel", "rvnl", "irfc", "tcs"]
    df = df[df["name"] != "BEL"]  # BEL member absent from frame -> null quote, not dropped
    seen = {}

    def fake_fetch(market, limit):
        seen["market"] = market
        seen["limit"] = limit
        return df

    with patch.object(sector_module, "_fetch_group_data", side_effect=fake_fetch):
        resp = theme_client.get("/api/sector/themes/defence")
    assert resp.status_code == 200
    assert seen == {"market": "india", "limit": sector_module.THEME_FETCH_LIMIT}
    data = resp.json()
    assert data["constituents"] == ["BEL", "HAL"]
    by_symbol = {m["symbol"]: m for m in data["members"]}
    assert set(by_symbol) == {"BEL", "HAL"}
    assert by_symbol["HAL"]["price"] == 5400.0
    assert by_symbol["HAL"]["change"] == 4.0
    assert by_symbol["HAL"]["relative_volume"] == 1.8
    assert by_symbol["HAL"]["name"] == "Hindustan Aeronautics Ltd"
    assert by_symbol["HAL"]["logoid"] == "hal"
    # The shared frame must carry the snapshot's name/logo fields, else
    # enrichment above is structurally always null.
    assert {"description", "logoid"} <= set(sector_module.GROUP_COLUMNS)
    assert by_symbol["BEL"]["price"] is None
    assert by_symbol["BEL"]["change"] is None
    assert by_symbol["BEL"]["relative_volume"] is None
    assert by_symbol["BEL"]["name"] is None
    assert by_symbol["BEL"]["logoid"] is None


@pytest.fixture
def psu_theme_client(test_db_engine, test_db):
    """TestClient with only the real psu-banks seed theme in the test DB."""
    seed_mod.upsert_themes(
        test_db, [_psu_theme_from_seed()], valid_symbols=set(EXPECTED_PSU_SYMBOLS)
    )
    sector_module._group_cache.clear()
    TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    with patch.object(sector_module, "SessionLocal", TestSession):
        app = FastAPI()
        app.include_router(router)
        with TestClient(app) as c:
            yield c
    sector_module._group_cache.clear()


def test_psu_banks_theme_endpoints(psu_theme_client):
    resp = psu_theme_client.get("/api/sector/themes")
    assert resp.status_code == 200
    themes = resp.json()["themes"]
    by_slug = {t["slug"]: t for t in themes}
    assert by_slug["psu-banks"]["member_count"] == 12

    with patch.object(sector_module, "_fetch_group_data", return_value=pd.DataFrame()):
        detail = psu_theme_client.get("/api/sector/themes/psu-banks")
    assert detail.status_code == 200
    data = detail.json()
    assert data["theme"]["name"] == "PSU Banks"
    assert len(data["constituents"]) == 12
    assert set(data["constituents"]) == EXPECTED_PSU_SYMBOLS
    assert {m["symbol"] for m in data["members"]} == EXPECTED_PSU_SYMBOLS



def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_migration_revision_chain():
    versions_dir = ROOT / "db" / "migrations" / "versions"
    mig = _load_module(
        "mig_add_themes",
        versions_dir / "2026_10_07_1200-th1a2b3c4d5e_add_themes.py",
    )
    assert mig.revision == "th1a2b3c4d5e"
    assert mig.down_revision == "pi1a2b3c4d5e"  # current head
    assert callable(mig.upgrade) and callable(mig.downgrade)

    vm = _load_module("validate_migrations", ROOT / "scripts" / "validate_migrations.py")
    assert vm.validate_migrations(versions_dir) is True


# ===== US themes taxonomy (data/us_themes.json, frame-validated) =====

US_MEMBERSHIP = (
    {"us-ai": {"name": "US AI"}, "us-banks": {"name": "US Banks"}},
    {"us-ai": {"AAPL", "MSFT", "GHOST"}, "us-banks": {"JPM", "BRK-B"}},
)


def _us_theme_df() -> pd.DataFrame:
    """America-shaped frame: bare TV names, class shares dotted."""
    return pd.DataFrame({
        'name': ['AAPL', 'MSFT', 'NVDA', 'BRK.B', 'JPM', 'UNRELATED'],
        'sector': ['Tech', 'Tech', 'Tech', 'Fin', 'Fin', 'Tech'],
        'industry': ['HW', 'SW', 'HW', 'Bank', 'Bank', 'SW'],
        'change': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.W': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.1M': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.3M': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.6M': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.YTD': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'Perf.Y': [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        'market_cap_basic': [100.0, 200.0, 300.0, 50.0, 400.0, 999.0],
        'close': [10.0, 20.0, 30.0, 40.0, 50.0, 60.0],
        'price_52_week_high': [12.0, 22.0, 32.0, 42.0, 52.0, 62.0],
        'price_52_week_low': [8.0, 18.0, 28.0, 38.0, 48.0, 58.0],
    })


def _clear_us_taxonomy_cache():
    sector_module._clear_us_theme_cache()


def test_us_theme_file_shape():
    raw = json.loads((ROOT / "data" / "us_themes.json").read_text(encoding="utf-8"))
    assert isinstance(raw, list)
    assert 12 <= len(raw) <= 18
    slugs = [t["slug"] for t in raw]
    assert len(slugs) == len(set(slugs))
    for theme in raw:
        assert theme["slug"] and theme["name"] and theme["category"]
        assert isinstance(theme["description"], str)
        assert theme["source"], theme["slug"]
        symbols = theme["symbols"]
        assert 5 <= len(symbols) <= 30, theme["slug"]
        assert len(symbols) == len(set(symbols)), theme["slug"]
        for symbol in symbols:
            # US-listed bare tickers only: no exchange prefix, no lowercase.
            assert symbol == symbol.strip().upper(), (theme["slug"], symbol)
            assert ":" not in symbol, (theme["slug"], symbol)


def test_parse_us_themes_normalizes_dedupes_and_skips_junk():
    info, members = sector_module._parse_us_themes([
        {"slug": "s", "name": "S", "symbols": ["aapl", "AAPL", "BRK.B", "brk/b", " "]},
        {"slug": "", "name": "No slug", "symbols": ["X"]},
        {"slug": "empty", "symbols": []},
        "junk",
    ])
    assert set(info) == {"s"}
    assert info["s"]["name"] == "S"
    # Case-insensitive dedupe and class-share spelling variants collapse.
    assert members["s"] == {"AAPL", "BRKB"}


def test_load_us_theme_membership_is_cached_and_fail_soft(tmp_path, monkeypatch):
    _clear_us_taxonomy_cache()
    try:
        info, members = sector_module._load_us_theme_membership()
        assert info and members
        # Cached: pointing the path at a missing file keeps serving the load.
        monkeypatch.setattr(sector_module, "US_THEMES_PATH", tmp_path / "missing.json")
        assert sector_module._load_us_theme_membership() == (info, members)
        # After a cache clear the missing file is fail-soft, not a 500.
        _clear_us_taxonomy_cache()
        assert sector_module._load_us_theme_membership() == ({}, {})
    finally:
        _clear_us_taxonomy_cache()


def test_groups_classify_theme_america_aggregates_us_membership(theme_client, caplog):
    with patch.object(
        sector_module, "_fetch_group_data", return_value=_us_theme_df()
    ) as fetch, patch.object(
        sector_module, "_load_us_theme_membership", return_value=US_MEMBERSHIP
    ):
        resp = theme_client.get(
            "/api/sector/groups",
            params={"classify": "theme", "period": "1D", "market": "america"},
        )
    fetch.assert_called_once_with("america", sector_module.THEME_FETCH_LIMIT)
    assert resp.status_code == 200
    data = resp.json()
    assert data["classify"] == "theme"
    assert data["market"] == "america"
    by_name = {g["name"]: g for g in data["groups"]}
    assert set(by_name) == {"US AI", "US Banks"}
    # US AI: (1*100 + 2*200)/300 = 1.67 ; GHOST is not in the frame.
    assert by_name["US AI"]["change"] == 1.67
    assert by_name["US AI"]["stock_count"] == 2
    assert by_name["US AI"]["advances"] == 2
    # BRK-B joins the frame's BRK.B via the shared class-share key.
    assert by_name["US Banks"]["stock_count"] == 2
    assert by_name["US Banks"]["change"] == round((5 * 400 + 4 * 50) / 450, 2)
    # Unknown symbols are dropped with a log, never silently aggregated.
    assert "GHOST" in caplog.text
    assert [g["change"] for g in data["groups"]] == sorted(
        [g["change"] for g in data["groups"]], reverse=True
    )


def test_groups_classify_theme_america_empty_when_us_taxonomy_unavailable(theme_client):
    with patch.object(sector_module, "_fetch_group_data") as fetch, patch.object(
        sector_module, "_load_us_theme_membership", return_value=({}, {})
    ):
        resp = theme_client.get(
            "/api/sector/groups",
            params={"classify": "theme", "period": "1D", "market": "america"},
        )
    fetch.assert_not_called()
    assert resp.status_code == 200
    assert resp.json()["groups"] == []


def test_groups_classify_theme_america_multi_period_uses_us_membership(theme_client):
    with patch.object(
        sector_module, "_fetch_group_data", return_value=_us_theme_df()
    ) as fetch, patch.object(
        sector_module, "_load_us_theme_membership", return_value=US_MEMBERSHIP
    ) as load:
        resp = theme_client.get(
            "/api/sector/groups",
            params={
                "classify": "theme", "market": "america", "periods": "1D,1W",
            },
        )
    assert resp.status_code == 200
    assert fetch.call_count == 1
    assert load.call_count == 1
    groups = resp.json()["groups_by_period"]
    # 1D and 1W carry the same mocked values here, but both periods aggregate.
    assert {g["name"] for g in groups["1D"]} == {"US AI", "US Banks"}
    assert {g["name"] for g in groups["1W"]} == {"US AI", "US Banks"}


def test_theme_members_market_param_default_vs_us(theme_client):
    default = theme_client.get("/api/sector/themes/members")
    assert default.status_code == 200
    assert [t["slug"] for t in default.json()["themes"]] == ["defence", "railways"]

    us = theme_client.get("/api/sector/themes/members", params={"market": "us"})
    assert us.status_code == 200
    us_themes = us.json()["themes"]
    by_slug = {t["slug"]: t for t in us_themes}
    assert "magnificent-seven" in by_slug
    assert by_slug["magnificent-seven"]["name"] == "Magnificent Seven"
    assert "AAPL" in by_slug["magnificent-seven"]["symbols"]
    assert by_slug["magnificent-seven"]["symbols"] == sorted(
        by_slug["magnificent-seven"]["symbols"]
    )
    # ``america`` is an accepted alias for the same US membership.
    alias = theme_client.get("/api/sector/themes/members", params={"market": "america"})
    assert alias.json() == us.json()


def test_theme_members_market_param_rejects_unknown_market(theme_client):
    resp = theme_client.get("/api/sector/themes/members", params={"market": "europe"})
    assert resp.status_code == 422


def test_us_theme_detail_falls_back_to_us_taxonomy(theme_client):
    frame = _us_theme_df()
    with patch.object(sector_module, "_fetch_group_data", return_value=frame) as fetch:
        resp = theme_client.get("/api/sector/themes/magnificent-seven")
    fetch.assert_called_once_with("america", sector_module.THEME_FETCH_LIMIT)
    assert resp.status_code == 200
    data = resp.json()
    assert data["theme"]["slug"] == "magnificent-seven"
    assert data["theme"]["name"] == "Magnificent Seven"
    assert data["theme"]["member_count"] == len(data["constituents"])
    assert "AAPL" in data["constituents"]
    by_symbol = {m["symbol"]: m for m in data["members"]}
    assert by_symbol["AAPL"]["price"] == 10.0
    assert by_symbol["AAPL"]["change"] == 1.0
    # Members outside the frame stay listed with null quotes.
    assert by_symbol["TSLA"]["price"] is None
