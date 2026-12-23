"""
Tests for GET /api/market/snapshot (one-page NSE market snapshot).

The endpoint is exercised through ``TestClient(app)`` per the contract rule --
the app is never introspected via ``app.routes``. ``api.tv.scan_frame`` is
mocked so no network call is made.
"""

import json
import os
import re
import shutil
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from sys import path as sys_path
from time import time
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pandas as pd
import pytest
import requests
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys_path:
    sys_path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api_server_fastapi import app  # noqa: E402
from api.auth import get_current_user  # noqa: E402
from db.database import get_db  # noqa: E402
from api.market_screen import snapshot as snapshot_mod  # noqa: E402
from api.market_screen.router import _COOKIES_RETRY_AFTER_SEC, _reset_encoded_cache  # noqa: E402
from api.market_screen.config import (  # noqa: E402
    ALL_CAP_TIERS,
    TYPE_STOCK_FILTER,
    UNIVERSES,
    UNSERVABLE_UNIVERSES,
    US_COLUMNS,
    US_EXCLUDE_NAME_PATTERN,
    US_EXCLUDE_SYMBOL_PATTERN,
)
from api.market_screen.fields import EXTRA_FIELDS  # noqa: E402
from api.market_screen.snapshot import (  # noqa: E402
    ALLOWED_UNIVERSES,
    FETCH_LIMIT_LADDER,
    FORCE_COOLDOWN_SEC,
    LIVE_TTL_SECONDS,
    MAX_LIMIT,
    OFF_TTL_SECONDS,
    _cache,
    _force_last_at,
    _inflight,
    _STALE_DIR,
    _STALE_MAX_AGE_SEC,
    _stale_path,
    _save_stale_snapshot,
    SnapshotFilters,
    build_snapshot,
    COLUMNS,
)
from api.tv.client import TvCookiesUnavailable, coerce_numeric  # noqa: E402

#: The autouse index guard below patches ``snapshot_mod._us_index_rows``; tests
#: that exercise the real preference/fallback orchestration call this original.
_real_us_index_rows = snapshot_mod._us_index_rows

ALL_EQUITY_FILTERS = [
    {"left": "type", "operation": "in_range", "right": ["stock", "fund"]},
    {"left": "exchange", "operation": "equal", "right": "NSE"},
]

RELIANCE_ROW = {
    "name": "NSE:RELIANCE", "description": "Reliance Industries",
    "sector": "Energy", "exchange": "NSE",
    "close": 2946.0, "change": 0.82,
    "change|1": 0.11, "change|5": 0.42,
    "relative_volume_10d_calc": 1.4, "market_cap_basic": 1990000000000.0,
    "RSI": 61.2, "ADX": 24.1,
    "SMA20": 2880.0, "SMA50": 2800.0, "SMA200": 2600.0,
    "Perf.W": 2.1, "Perf.1M": 4.6,
    "price_52_week_high": 3000.0, "price_52_week_low": 1800.0,
    "price_earnings_ttm": 22.1,
    "price_book_fq": 1.92,
    "dividend_yield_recent": 0.35,
    "return_on_equity": 9.01,
    "volume": 12345678.0,
    "average_volume_10d_calc": 10500000.5,
    "gap": 0.82,
    "ATR": 42.5,
    "high": 2975.0,
    "low": 2910.0,
    "Value.Traded": 12345.67,
    "update_mode": "streaming",
}


def _etf_row(symbol: str, description: str, close: float):
    """An NSE ETF row as TV shapes it: no cap and no fundamentals."""
    return dict(
        RELIANCE_ROW,
        name=f"NSE:{symbol}",
        description=description,
        close=close,
        market_cap_basic=None,
        price_earnings_ttm=None,
        price_book_fq=None,
        dividend_yield_recent=None,
        return_on_equity=None,
    )


GOLDBEES_ROW = _etf_row("GOLDBEES", "Nippon India ETF Gold BeES", 107.85)
NIFTYBEES_ROW = _etf_row("NIFTYBEES", "Nippon India ETF Nifty 50 BeES", 287.89)


EXPECTED_RELIANCE_ROW = {
    "symbol": "RELIANCE", "name": "Reliance Industries", "sector": "Energy", "exchange": "NSE",
    "logoid": None,
    "close": 2946.0, "change": 0.82,
    "change_1m": 0.11, "change_5m": 0.42,
    "relative_volume": 1.4, "market_cap_cr": 199000.0, "cap_tier": "large",
    "rsi": 61.2, "adx": 24.1,
    "sma20": 2880.0, "sma50": 2800.0, "sma200": 2600.0,
    "above_sma20": True, "above_sma50": True, "above_sma200": True,
    "sma_count": 3,
    "perf_w": 2.1, "perf_1m": 4.6,
    **{key: None for key in EXTRA_FIELDS},
    "high_52w": 3000.0, "low_52w": 1800.0, "pos_52w": 95.5,
    "volume": 12345678.0, "avg_volume": 10500000.5,
    "gap": 0.82, "atr": 42.5, "high": 2975.0, "low": 2910.0,
    "value_traded": 12345.67,
    "to_52w_high_pct": -1.7999999999999998,
    "from_52w_low_pct": 63.66666666666667,
    "range_vs_atr": 1.5294117647058822,
    "pe_ratio": 22.1, "pb_ratio": 1.92,
    "dividend_yield": 0.35, "roe": 9.01,
    # Value fields are emitted as null because this fixture carries no value
    # coverage columns; the exact-dict contract must list them.
    "ps_ratio": None, "fcf_yield": None, "revenue": None, "net_income": None,
    "debt_to_equity": None, "current_ratio": None, "gross_margin": None,
    "operating_margin": None, "rev_yoy": None, "eps_yoy": None,
    "fno": True, "etf": False, "currency": "INR",
    # Sector percentiles over the single-row pre-gate frame (bucket Energy):
    # a present metric ranks 1/1 = 1.0; an absent metric stays None. Avail
    # mirrors value_scan score_row.available(): a coverage rate is present
    # only for metrics with values (→ True at 1/1 here); an absent rate is
    # also True (assume usable), never False.
    "pct_pe": 1.0, "pct_avail_pe": True,
    "pct_ps": None, "pct_avail_ps": True,
    "pct_pb": 1.0, "pct_avail_pb": True,
    "pct_roe": 1.0, "pct_avail_roe": True,
    "pct_fcf_yield": None, "pct_avail_fcf_yield": True,
    "pct_rev_yoy": None, "pct_avail_rev_yoy": True,
    "pct_eps_yoy": None, "pct_avail_eps_yoy": True,
    "pct_de": None, "pct_avail_de": True,
    "pct_off_52w_high": 1.0, "pct_avail_off_52w_high": True,
}


def _frame(records) -> pd.DataFrame:
    """One TV-style frame (numeric columns coerced like scan_frame does)."""
    df = pd.DataFrame(records, columns=COLUMNS)
    return coerce_numeric(df)


def _clear_disk_stale() -> None:
    """Wipe the market-screen disk-stale directory (test isolation)."""
    if _STALE_DIR.exists():
        shutil.rmtree(_STALE_DIR)
    _STALE_DIR.mkdir(parents=True, exist_ok=True)


@pytest.fixture(scope="module", autouse=True)
def _worker_stale_dir(tmp_path_factory):
    """Give each worker its own disk-stale snapshot directory.

    ``snapshot._STALE_DIR`` is a fixed repo path. Under xdist every worker
    clears it around each test while other workers write/read snapshots there,
    so one worker deletes or contaminates another's cache. Patching both module
    bindings to a worker-private temp dir removes the shared state without
    changing production code; ``tmp_path_factory`` also cleans it up.
    """
    global _STALE_DIR
    original = snapshot_mod._STALE_DIR
    worker = os.environ.get("PYTEST_XDIST_WORKER", "master")
    _STALE_DIR = tmp_path_factory.mktemp(f"market_screen_stale_{worker}")
    snapshot_mod._STALE_DIR = _STALE_DIR
    try:
        yield _STALE_DIR
    finally:
        snapshot_mod._STALE_DIR = original
        _STALE_DIR = original


@pytest.fixture
def client(db):
    # /api/market/snapshot is now protected; override the dependency so the
    # existing (authenticated) calls keep working. Cleared in teardown so the
    # override does not leak into other test modules sharing this app object.
    def override_get_db():
        yield db

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id=1, email="qa@test.com", uuid="00000000-0000-0000-0000-000000000001"
    )
    # Route DB access to the per-test in-memory schema clone. Without this the
    # app used the process-wide file-backed engine (CI: sqlite:///./test.db) --
    # the same scratch file other xdist workers create/migrate concurrently.
    app.dependency_overrides[get_db] = override_get_db
    # No `with`: entering the lifespan starts the background stack (notifier,
    # recorders, prewarms) against that shared file DB. This module tests the
    # route, not startup; a background limb failing on a half-created schema
    # used to land its traceback in caplog (notifier_detector_states).
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        test_client.close()
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_db, None)


@pytest.fixture(autouse=True)
def clear_state():
    # A background refresh started by the previous test can still be running
    # and write the memory cache after this fixture clears it (observed once in
    # CI as a spurious warm hit). Drain it through its completion event: the
    # refresh writes the cache before setting the event, so after the wait no
    # late write can repopulate what we clear. A stuck refresh fails the test
    # with the key named instead of being silently cleared after a 2 s cap.
    _drain_inflight()
    _cache.clear()
    _inflight.clear()
    _force_last_at.clear()
    _clear_disk_stale()
    _reset_encoded_cache()
    yield
    _drain_inflight()
    _cache.clear()
    _inflight.clear()
    _force_last_at.clear()
    _clear_disk_stale()
    _reset_encoded_cache()


@pytest.fixture(autouse=True)
def _closed_market_session(monkeypatch):
    """Default every test to a closed market: the 60s TTL is deterministic.

    The live-TTL tests flip these predicates (or ``_universe_is_live``)
    themselves; without this default, running the suite during market hours
    would silently switch every existing test onto the 5s window.
    """
    import market_data.providers.sessions as sessions_mod
    import trading.utils as trading_utils

    monkeypatch.setattr(
        trading_utils, "is_market_open", lambda *args, **kwargs: False
    )
    monkeypatch.setattr(sessions_mod, "is_us_open", lambda *args, **kwargs: False)


@pytest.fixture(autouse=True)
def _no_live_us_index_sources(monkeypatch):
    """Keep every test off the real US index sources.

    US snapshot tests would otherwise reach for Upstox (absent here) and then
    the TradingView fallback, adding a scan some call-count assertions do not
    expect. Index tests re-patch the source seams themselves or call the
    captured ``_real_us_index_rows``.
    """
    monkeypatch.setattr(snapshot_mod, "_us_index_rows", lambda: [])
    snapshot_mod._index_cache["stored_at"] = 0.0
    snapshot_mod._index_cache["rows"] = []
    yield
    snapshot_mod._index_cache["stored_at"] = 0.0
    snapshot_mod._index_cache["rows"] = []


@pytest.fixture
def mock_tv():
    with patch("api.market_screen.snapshot.scan_frame") as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        yield scan


def test_snapshot_default_universe(client, mock_tv, monkeypatch):
    # The NSE tag sets are loaded at import from a generated file that CI lacks.
    monkeypatch.setattr(snapshot_mod, "_FNO_SYMBOLS", frozenset({"RELIANCE"}))
    monkeypatch.setattr(snapshot_mod, "_ETF_SYMBOLS", frozenset({"NIFTYBEES"}))
    mock_tv.return_value = _frame([RELIANCE_ROW])
    resp = client.get("/api/market/snapshot")
    assert resp.status_code == 200
    body = resp.json()
    assert body["universe"] == "all_equity"
    assert body["total"] == 1
    assert body["update_mode"] == "streaming"
    assert body["cached"] is False
    assert body["stale"] is False
    assert body["age_sec"] >= 0
    datetime.fromisoformat(body["as_of"])
    assert body["as_of"].endswith("+05:30")
    assert body["rows"] == [EXPECTED_RELIANCE_ROW]
    args, kw = mock_tv.call_args
    assert args[0] == "india"
    assert kw["columns"] == COLUMNS
    assert kw["filters"] == ALL_EQUITY_FILTERS
    assert kw["sort"] == "market_cap_basic"
    assert kw["order"] == "desc"
    assert kw["limit"] == MAX_LIMIT
    assert kw.get("tickers", []) == []


def test_extra_technical_fields_are_shaped_and_requested():
    raw = dict(
        RELIANCE_ROW,
        EMA20=2870.5,
        EMA50=2810.25,
        VWAP=2940.1,
        **{"BB.upper": 3010.0, "BB.lower": 2870.0},
        **{"MACD.macd": 12.5, "MACD.signal": 9.8, "MACD.hist": 2.7},
        **{"Stoch.K": 78.4, "Stoch.D": 71.2},
        CCI20=112.4,
        **{"ADX+DI": 31.2, "ADX-DI": 18.4},
        **{"Perf.3M": 8.4, "Perf.6M": 15.1, "Perf.YTD": 12.0, "Perf.Y": 24.6},
        **{"Recommend.All": 0.42},
    )
    row = snapshot_mod._shape_rows([raw], universe="all_equity")[0]
    assert row["ema20"] == 2870.5
    assert row["vwap"] == 2940.1
    assert row["bb_upper"] == 3010.0
    assert row["macd_hist"] == 2.7
    assert row["stoch_k"] == 78.4
    assert row["adx_plus"] == 31.2
    assert row["perf_3m"] == 8.4
    assert row["recommend_all"] == 0.42
    requested = set(COLUMNS)
    for tv_name in ("EMA20", "EMA50", "VWAP", "BB.upper", "BB.lower",
                    "MACD.macd", "Stoch.K", "CCI20", "Perf.3M",
                    "Recommend.All"):
        assert tv_name in requested, tv_name


def _peer_row(symbol: str, sector: str, **overrides):
    """A raw TV row carrying every percentile-distributed fundamental."""
    base = dict(
        RELIANCE_ROW,
        name=f"NSE:{symbol}",
        sector=sector,
        price_earnings_ttm=10.0,
        price_sales_ratio=2.0,
        price_book_fq=1.0,
        return_on_equity=10.0,
        debt_to_equity_fq=0.5,
        free_cash_flow_ttm=1e9,
        market_cap_basic=1e11,
        total_revenue_yoy_growth_ttm=5.0,
        earnings_per_share_diluted_yoy_growth_ttm=5.0,
        close=100.0,
        price_52_week_high=200.0,
        price_52_week_low=50.0,
    )
    base.update(overrides)
    return base


def test_shape_rows_carries_sector_percentiles_for_all_dist_metrics():
    rows = [
        _peer_row(f"P{i}", "Energy", price_earnings_ttm=10.0 * (i + 1))
        for i in range(8)
    ]
    shaped = snapshot_mod._shape_rows(rows, universe="all_equity")
    assert len(shaped) == 8
    for row in shaped:
        for metric in ("pe", "ps", "pb", "roe", "fcf_yield", "rev_yoy",
                       "eps_yoy", "de", "off_52w_high"):
            assert f"pct_{metric}" in row, metric
            assert f"pct_avail_{metric}" in row, metric
            assert row[f"pct_avail_{metric}"] is True, metric
    # Ascending rank count(v <= value)/n over the pre-gate Energy bucket.
    assert shaped[0]["pct_pe"] == 1 / 8
    assert shaped[-1]["pct_pe"] == 1.0


def test_shape_rows_percentiles_merge_alias_sectors():
    # value_scan sector_bucket maps both spellings to "Financials": one
    # merged 8-member bucket, so pe=10 ranks 1/8 (unmerged it would be 1/2).
    rows = [
        _peer_row("FIN0", "Financial", price_earnings_ttm=10.0),
        _peer_row("FIN1", "Financial", price_earnings_ttm=100.0),
        *(_peer_row(f"FS{i}", "Financial Services", price_earnings_ttm=pe)
          for i, pe in enumerate((20.0, 30.0, 40.0, 50.0, 60.0, 70.0))),
    ]
    shaped = snapshot_mod._shape_rows(rows, universe="all_equity")
    by_symbol = {row["symbol"]: row for row in shaped}
    assert by_symbol["FIN0"]["pct_pe"] == 1 / 8
    assert by_symbol["FIN1"]["pct_pe"] == 1.0


def test_shape_rows_percentile_avail_false_below_coverage():
    # Only 1 of 8 Technology rows carries P/S (12.5% < MIN_METRIC_COVERAGE
    # 25%): the metric is UNAVAILABLE for the bucket, so avail ships False
    # and the frontend gate must skip rather than fail the row.
    rows = [
        _peer_row(f"T{i}", "Technology",
                  price_sales_ratio=2.0 if i == 0 else None)
        for i in range(8)
    ]
    shaped = snapshot_mod._shape_rows(rows, universe="all_equity")
    assert all(row["pct_avail_ps"] is False for row in shaped)
    assert all(row["pct_avail_pe"] is True for row in shaped)
    assert shaped[0]["pct_ps"] == 1.0
    assert shaped[1]["pct_ps"] is None


def test_dropped_fields_absent_from_response(client, mock_tv):
    """Unused TV fields stay out; the mover fields (incl. volume/atr) ride along."""
    mock_tv.return_value = _frame([RELIANCE_ROW])
    body = client.get("/api/market/snapshot").json()
    assert len(body["rows"]) == 1
    row = body["rows"][0]
    for field in ("industry", "market_cap"):
        assert field not in row, field
    assert "market_cap_cr" in row
    for field in ("volume", "avg_volume", "gap", "atr", "high", "low",
                  "value_traded", "to_52w_high_pct", "from_52w_low_pct",
                  "range_vs_atr", "ema20", "macd", "perf_3m",
                  "recommend_all", "avg_volume_30d"):
        assert field in row, field
    assert len(row) == len(EXPECTED_RELIANCE_ROW)


@pytest.mark.parametrize(
    "universe", ["nifty50", "nifty100", "nifty200", "nifty500", "nse_fo"]
)
def test_other_universes_route_to_tickers(client, mock_tv, universe):
    from chart_patterns.universes import get_universe
    from api.tv import to_tv_ticker

    mock_tv.return_value = _frame([])
    expected_tickers = [to_tv_ticker(s) for s in get_universe(universe)]
    resp = client.get(f"/api/market/snapshot?universe={universe}")
    assert resp.status_code == 200
    assert resp.json()["universe"] == universe
    assert resp.json()["total"] == 0
    kw = mock_tv.call_args.kwargs
    assert kw["tickers"] == expected_tickers
    assert kw.get("filters") is None


@pytest.mark.parametrize("universe", ["forex", "nifty_midcap_999"])
def test_invalid_universe_400(client, mock_tv, universe):
    resp = client.get(f"/api/market/snapshot?universe={universe}")
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert detail["code"] == "invalid_universe"
    assert "unknown universe" in detail["message"]
    assert "detail" not in detail  # one normalized envelope, no nested legacy field


@pytest.mark.parametrize(
    ("universe", "index_id"),
    [
        ("nifty_midcap_150", "NIFTYMIDCAP150"),
        ("nifty_midcap_100", "NIFTYMIDCAP100"),
        ("nifty_smallcap_250", "NIFTYSMLCAP250"),
        ("nifty_smallcap_100", "NIFTYSMLCAP100"),
    ],
)
def test_midcap_smallcap_universes_scan_only_index_members(
    client, mock_tv, monkeypatch, universe, index_id
):
    """The friendly screener id resolves the NSE index and scans its members."""
    from api.tv import to_tv_ticker

    requested: list[str] = []
    members = ["AAA", "BBB"]

    def _members(key):
        requested.append(key)
        return list(members)

    monkeypatch.setattr("chart_patterns.index_members.members_for_index", _members)
    # TV only quotes what it knows: every row belongs to a member, and one
    # member (BBB) is absent from the frame -- the snapshot must not invent it.
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:AAA")])

    resp = client.get(f"/api/market/snapshot?universe={universe}")

    assert resp.status_code == 200, resp.text
    assert requested == [index_id]
    assert mock_tv.call_args.kwargs["tickers"] == [to_tv_ticker(s) for s in members]
    assert [row["symbol"] for row in resp.json()["rows"]] == ["AAA"]


def test_midcap_universe_unavailable_membership_is_400(client, mock_tv, monkeypatch):
    """No NSE/TV constituents -> refuse the universe, never claim an empty one."""
    monkeypatch.setattr(
        "chart_patterns.index_members.members_for_index", lambda key: None
    )
    resp = client.get("/api/market/snapshot?universe=nifty_midcap_150")
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "invalid_universe"
    assert mock_tv.call_count == 0  # no TradingView call for an unresolvable index


def _frontend_descriptor_ids() -> set[str]:
    """Parse the `value:` literals out of the frontend universe registry.

    The dropdown is derived from MARKET_UNIVERSE_DESCRIPTORS, so a backend id the
    frontend never shipped (or a frontend id the backend rejects) is exactly the
    drift this guard exists to catch.
    """
    source = (ROOT / "src/config/marketUniverses.ts").read_text(encoding="utf-8")
    block = source.split("MARKET_UNIVERSE_DESCRIPTORS", 1)[1].split("const BY_VALUE", 1)[0]
    return set(re.findall(r'value:\s*"([a-z0-9_]+)"', block))


def test_frontend_universe_ids_match_backend_allowlist():
    frontend_ids = _frontend_descriptor_ids()
    new_ids = {
        "nifty100", "nifty200", "banknifty", "sensex",
        "nifty_midcap_150", "nifty_midcap_100",
        "nifty_smallcap_250", "nifty_smallcap_100",
    }
    assert new_ids <= frontend_ids, f"frontend registry missing {new_ids - frontend_ids}"
    assert frontend_ids <= set(ALLOWED_UNIVERSES), (
        f"frontend ids rejected by backend: {frontend_ids - set(ALLOWED_UNIVERSES)}"
    )
    assert new_ids <= set(ALLOWED_UNIVERSES)
    # US index slices now ship in the frontend registry too (descriptors added
    # with the multi-select selector), so the two registries must match exactly:
    # any id on one side only is drift.
    backend_ids = set(ALLOWED_UNIVERSES)
    assert frontend_ids == backend_ids, (
        "frontend descriptors and backend allowlist drifted: "
        f"only frontend={frontend_ids - backend_ids}, "
        f"only backend={backend_ids - frontend_ids}"
    )


def test_banknifty_and_sensex_reuse_the_india_spec():
    from api.market_screen.config import UNIVERSES

    for uid in ("banknifty", "sensex"):
        assert UNIVERSES[uid] == UNIVERSES["nifty50"]
        assert UNIVERSES[uid].tickers
        assert UNIVERSES[uid].currency == "INR"
        assert UNIVERSES[uid].mcap_outputs == (("market_cap_cr", 1e7),)


def test_indices_is_excluded_from_market_screener_with_reason():
    """Chart patterns resolve indices; the equity snapshot cannot shape them."""
    reason = UNSERVABLE_UNIVERSES["indices"].lower()
    assert "index" in reason and "equity" in reason
    assert "indices" not in ALLOWED_UNIVERSES
    assert "indices" not in _frontend_descriptor_ids()

    from chart_patterns.universes import get_universe

    assert get_universe("indices"), "the pattern universe still resolves its members"


def test_documented_universe_ids_match_backend_allowlist(client):
    """Swagger's `universe` description must list every registry id.

    Read the served OpenAPI schema, not a private router constant, so this
    guards the artifact users actually see when the registry gains a universe.
    """
    schema = client.get("/openapi.json").json()
    params = schema["paths"]["/api/market/snapshot"]["get"]["parameters"]
    universe = next(p for p in params if p["name"] == "universe")
    description = universe["description"]

    for uid in ALLOWED_UNIVERSES:
        assert re.search(rf"\b{re.escape(uid)}\b", description), (
            f"universe {uid!r} missing from documented description: {description!r}"
        )
    for unservable in UNSERVABLE_UNIVERSES:
        assert re.search(rf"\b{re.escape(unservable)}\b", description)
        assert "unsupported" in description.lower()
    assert "UNSERVABLE_UNIVERSES" in description


def test_limit_bounds(client, mock_tv):
    mock_tv.return_value = _frame([])
    assert client.get("/api/market/snapshot?limit=0").status_code == 422
    assert client.get("/api/market/snapshot?limit=4001").status_code == 422
    five = [dict(RELIANCE_ROW, name=f"NSE:SYM{i}") for i in range(5)]
    mock_tv.return_value = _frame(five)
    resp = client.get("/api/market/snapshot?limit=5")
    assert resp.status_code == 200
    assert resp.json()["total"] == 5
    # India's scan window is quantized: limit=5 shares the 50-row ladder rung.
    assert mock_tv.call_args.kwargs["limit"] == 50


def test_snapshot_requires_auth(client):
    """An anonymous GET must be rejected: /api/market/snapshot is protected."""
    app.dependency_overrides.pop(get_current_user, None)
    try:
        resp = client.get("/api/market/snapshot")
        assert resp.status_code == 401, resp.text
        detail = resp.json().get("detail", "")
        assert "auth" in detail.lower() or "authenticate" in detail.lower(), detail
    finally:
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
            id=1, email="qa@test.com", uuid="00000000-0000-0000-0000-000000000001"
        )


def test_cap_tier_ranking(client, mock_tv):
    rows = [
        dict(RELIANCE_ROW, name=f"NSE:SYM{i:04d}",
             market_cap_basic=(300 - i) * 1e9)
        for i in range(300)
    ]
    rows.append(dict(RELIANCE_ROW, name="NSE:NOCAP", market_cap_basic=None))
    mock_tv.return_value = _frame(rows)
    tiers = [r["cap_tier"] for r in client.get("/api/market/snapshot").json()["rows"]]
    assert tiers[:100] == ["large"] * 100
    assert tiers[100:250] == ["mid"] * 150
    assert tiers[250:300] == ["small"] * 50
    assert tiers[300] == "micro"
    assert client.get("/api/market/snapshot").json()["rows"][300]["symbol"] == "NOCAP"


def test_pos_52w_nulls(client, mock_tv):
    base = dict(RELIANCE_ROW)
    rows = [
        dict(base, name="NSE:NOHIGH", price_52_week_high=None),
        dict(base, name="NSE:NOLOW", price_52_week_low=None),
        dict(base, name="NSE:SAME", close=100.0,
             price_52_week_high=100.0, price_52_week_low=100.0),
        dict(base, name="NSE:NOCLOSE", close=None,
             price_52_week_high=200.0, price_52_week_low=100.0),
    ]
    mock_tv.return_value = _frame(rows)
    assert all(r["pos_52w"] is None
               for r in client.get("/api/market/snapshot").json()["rows"])

    normal = dict(base, name="NSE:NORMAL", close=250.0,
                  price_52_week_high=300.0, price_52_week_low=100.0)
    mock_tv.return_value = _frame([normal])
    assert client.get("/api/market/snapshot?force=true").json()["rows"][0]["pos_52w"] == 75.0


def _tv_type_aware_scan(typed_rows):
    """Mock scan_frame that applies the outgoing `type` filter server-side.

    The real scanner types NSE ETFs as `fund`, so a `type == stock` filter never
    returns them. Emulating that here keeps the test honest: a frame with the
    ETF rows hard-coded would pass even with the exclusion filter restored.
    """
    def _scan(*args, **kwargs):
        type_filter = next(
            (f for f in (kwargs.get("filters") or []) if f.get("left") == "type"),
            None,
        )
        allowed = None
        if type_filter is not None:
            right = type_filter.get("right")
            if type_filter.get("operation") == "equal":
                allowed = {right} if isinstance(right, str) else set(right)
            elif type_filter.get("operation") == "in_range":
                allowed = set(right)
        return _frame([
            row for row, tv_type in typed_rows
            if allowed is None or tv_type in allowed
        ])
    return _scan


def test_all_nse_includes_goldbees_and_etf_control(client, mock_tv):
    """GOLDBEES and NIFTYBEES must survive the All NSE build as ETF rows."""
    mock_tv.side_effect = _tv_type_aware_scan([
        (RELIANCE_ROW, "stock"),
        (GOLDBEES_ROW, "fund"),
        (NIFTYBEES_ROW, "fund"),
    ])
    with patch("api.market_screen.snapshot._ETF_SYMBOLS", {"GOLDBEES", "NIFTYBEES"}):
        body = client.get("/api/market/snapshot?universe=all_equity&limit=4000").json()

    by_symbol = {row["symbol"]: row for row in body["rows"]}
    assert {"RELIANCE", "GOLDBEES", "NIFTYBEES"} <= by_symbol.keys()
    assert by_symbol["GOLDBEES"]["etf"] is True
    assert by_symbol["NIFTYBEES"]["etf"] is True
    assert by_symbol["GOLDBEES"]["close"] == 107.85


def test_etf_rows_are_not_micro_cap(client, mock_tv):
    """An ETF's missing market cap is not a small company's market cap.

    The ETF is reclassified out of the size ranking; a capped equity ranked
    past 500 still earns ``micro``. Without this, the rail's Micro filter returns
    every ETF alongside genuine micro caps.
    """
    equities = [
        dict(RELIANCE_ROW, name=f"NSE:SYM{i:04d}", market_cap_basic=(1000 - i) * 1e9)
        for i in range(501)
    ]
    mock_tv.return_value = _frame([*equities, GOLDBEES_ROW])
    with patch("api.market_screen.snapshot._ETF_SYMBOLS", {"GOLDBEES"}):
        body = client.get("/api/market/snapshot?limit=4000").json()

    by_symbol = {row["symbol"]: row for row in body["rows"]}
    etf = by_symbol["GOLDBEES"]
    assert etf["etf"] is True
    assert etf["market_cap_cr"] is None
    assert etf["cap_tier"] == "etf"
    assert etf["cap_tier"] != "micro"

    micro = by_symbol["SYM0500"]
    assert micro["etf"] is False
    assert micro["market_cap_cr"] is not None
    assert micro["cap_tier"] == "micro"


def test_fno_etf_tags_use_hoisted_sets(client):
    """F&O/ETF membership comes from the hoisted sets, not per-row tags_for."""
    with patch("api.market_screen.snapshot.scan_frame") as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}), \
            patch("api.market_screen.snapshot._FNO_SYMBOLS", {"RELIANCE"}), \
            patch("api.market_screen.snapshot._ETF_SYMBOLS", {"RELIANCE", "NIFTYBEES"}):
        scan.return_value = _frame([
            dict(RELIANCE_ROW, name="NSE:RELIANCE"),
            dict(RELIANCE_ROW, name="NSE:TCS"),
            dict(RELIANCE_ROW, name="NSE:NIFTYBEES"),
        ])
        body = client.get("/api/market/snapshot").json()
        assert scan.call_count == 1
        flags = {r["symbol"]: (r["fno"], r["etf"]) for r in body["rows"]}
        assert flags["RELIANCE"] == (True, True)
        assert flags["TCS"] == (False, False)
        assert flags["NIFTYBEES"] == (False, True)


def test_missing_numerics_are_null(client, mock_tv):
    row = {col: None for col in COLUMNS}
    row["name"] = "NSE:NODATA"
    row["description"] = "No Data"
    row["exchange"] = "NSE"
    row["update_mode"] = "streaming"
    mock_tv.return_value = _frame([row])
    r = client.get("/api/market/snapshot").json()["rows"][0]
    assert r["symbol"] == "NODATA"
    assert r["name"] == "No Data"
    assert r["sector"] is None
    for key in ("close", "change", "change_1m", "change_5m",
                "relative_volume", "market_cap_cr",
                "rsi", "adx", "sma20", "sma50",
                "sma200", "perf_w", "perf_1m", "high_52w",
                "above_sma20", "above_sma50", "above_sma200",
                "low_52w", "pos_52w", "volume", "avg_volume", "gap", "atr",
                "high", "low", "value_traded", "to_52w_high_pct",
                "from_52w_low_pct", "range_vs_atr"):
        assert r[key] is None, key
    assert r["cap_tier"] == "micro"
    assert r["fno"] is False and r["etf"] is False
    assert r["sma_count"] == 0


def test_cache_hit_avoids_refetch(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])
    first = client.get("/api/market/snapshot").json()
    second = client.get("/api/market/snapshot").json()
    assert first["rows"] == second["rows"]
    assert mock_tv.call_count == 1
    assert first["cached"] is False and first["stale"] is False
    assert second["cached"] is True and second["stale"] is False
    assert second["age_sec"] >= 0


def test_force_bypasses_cache(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])
    first = client.get("/api/market/snapshot").json()
    second = client.get("/api/market/snapshot?force=true").json()
    assert mock_tv.call_count == 2
    assert first["cached"] is False and second["cached"] is False
    assert first["stale"] is False and second["stale"] is False



def test_force_cooldown_two_immediate_calls_one_scan(client, mock_tv):
    """Two back-to-back forces: the second reuses the first scan's cached frame."""
    mock_tv.return_value = _frame([RELIANCE_ROW])
    clock = {"t": 1000.0}
    with patch("api.market_screen.snapshot.time.monotonic", lambda: clock["t"]):
        first = client.get("/api/market/snapshot?force=true").json()
        second = client.get("/api/market/snapshot?force=true").json()

    assert mock_tv.call_count == 1
    assert first["cached"] is False and second["cached"] is True
    assert first["stale"] is False and second["stale"] is False
    assert second["rows"] == first["rows"]
    assert ("all_equity", MAX_LIMIT) in _force_last_at


def test_force_cooldown_allows_new_scan_after_window(client, mock_tv):
    """Once the cooldown elapses, a forced scan runs again."""
    mock_tv.return_value = _frame([RELIANCE_ROW])
    clock = {"t": 1000.0}
    with patch("api.market_screen.snapshot.time.monotonic", lambda: clock["t"]):
        first = client.get("/api/market/snapshot?force=true").json()
        clock["t"] += FORCE_COOLDOWN_SEC + 1.0
        second = client.get("/api/market/snapshot?force=true").json()

    assert mock_tv.call_count == 2
    assert first["cached"] is False and second["cached"] is False
    assert second["stale"] is False


def test_force_cooldown_is_per_bucket(client, mock_tv):
    """A force in a different scan bucket has its own cooldown key."""
    rows = [dict(RELIANCE_ROW, name=f"NSE:SYM{i:04d}") for i in range(600)]
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])
    clock = {"t": 1000.0}
    with patch("api.market_screen.snapshot.time.monotonic", lambda: clock["t"]):
        small = client.get("/api/market/snapshot?force=true&limit=12").json()
        # Same 50-rung bucket, still inside cooldown -> cached, no new scan.
        small_again = client.get("/api/market/snapshot?force=true&limit=50").json()
        # Different 500-rung bucket -> its own scan.
        large = client.get("/api/market/snapshot?force=true&limit=300").json()

    assert mock_tv.call_count == 2
    assert [kw["limit"] for _, kw in mock_tv.call_args_list] == [50, 500]
    assert small["cached"] is False
    assert small_again["cached"] is True
    assert large["cached"] is False
    assert set(_force_last_at) == {("all_equity", 50), ("all_equity", 500)}


def test_non_force_still_uses_ttl_not_force_cooldown(client, mock_tv):
    """Advancing the monotonic clock past the force cooldown leaves non-force
    requests on the normal TTL path (still a cache hit, still one scan)."""
    mock_tv.return_value = _frame([RELIANCE_ROW])
    clock = {"t": 1000.0}
    with patch("api.market_screen.snapshot.time.monotonic", lambda: clock["t"]):
        first = client.get("/api/market/snapshot").json()
        clock["t"] += FORCE_COOLDOWN_SEC + 1.0
        second = client.get("/api/market/snapshot").json()

    assert mock_tv.call_count == 1
    assert first["cached"] is False and second["cached"] is True
    assert _force_last_at == {}  # non-force never arms the force cooldown



def _seed_entry(key, age_sec: float, *, expires_in: float = 60.0, symbol="SEEDED"):
    """Seed a memory entry whose ``stored_at`` is ``age_sec`` in the past."""
    stored_at = time() - age_sec
    _cache[key] = {
        "stored_at": stored_at,
        "expires_at": stored_at + expires_in,
        "as_of": "2026-01-05T00:00:00+05:30",
        "update_mode": "streaming",
        "rows": [dict(EXPECTED_RELIANCE_ROW, symbol=symbol)],
    }
    return _cache[key]


def _drain_inflight(timeout: float = 5.0) -> None:
    """Wait for background refreshes through their completion events.

    ``_complete_inflight`` removes the slot and sets ``event`` only after the
    refresh has written the cache, so a successful wait guarantees no late
    write can land after the caller clears state. Polling ``_inflight`` with a
    silent 2 s cap used to give up mid-refresh and let that write surface as a
    warm hit in an unrelated test; a refresh that really cannot finish is now
    a failure naming the stuck keys.
    """
    deadline = time() + timeout
    for key, inf in list(_inflight.items()):
        event = inf.get("event")
        remaining = max(0.0, deadline - time())
        if event is not None and event.wait(timeout=remaining):
            continue
        stuck = sorted(
            str(k) for k, v in _inflight.items()
            if not (v.get("event") and v["event"].is_set())
        )
        pytest.fail(
            f"background snapshot refresh did not finish within {timeout}s: {stuck}"
        )


def _join_refresh(key, timeout: float = 5.0) -> None:
    """Wait on ``key``'s refresh event (if running), then assert it drained."""
    inf = _inflight.get(key)
    if inf is not None:
        event = inf.get("event")
        assert event is not None and event.wait(timeout=timeout), (
            f"background refresh for {key} never finished"
        )
    assert key not in _inflight


def test_ttl_constants_and_predicate_mapping(monkeypatch):
    assert OFF_TTL_SECONDS == 60.0
    assert LIVE_TTL_SECONDS == 5.0

    import market_data.providers.sessions as sessions_mod
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    monkeypatch.setattr(sessions_mod, "is_us_open", lambda *a, **k: False)
    assert snapshot_mod._universe_is_live("all_equity") is True
    assert snapshot_mod._universe_is_live("nifty50") is True
    assert snapshot_mod._universe_is_live("us") is False
    assert snapshot_mod._ttl_seconds("all_equity") == LIVE_TTL_SECONDS

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(sessions_mod, "is_us_open", lambda *a, **k: True)
    assert snapshot_mod._universe_is_live("all_equity") is False
    assert snapshot_mod._universe_is_live("us") is True
    assert snapshot_mod._ttl_seconds("all_equity") == OFF_TTL_SECONDS
    assert snapshot_mod._ttl_seconds("us") == LIVE_TTL_SECONDS


def test_universe_is_live_fails_safe_to_closed(monkeypatch):
    import trading.utils as trading_utils

    def boom(*args, **kwargs):
        raise RuntimeError("calendar unavailable")

    monkeypatch.setattr(trading_utils, "is_market_open", boom)
    assert snapshot_mod._universe_is_live("all_equity") is False
    assert snapshot_mod._ttl_seconds("all_equity") == OFF_TTL_SECONDS


def test_live_age_4s_is_warm_hit(client, mock_tv, monkeypatch):
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, 4.0)

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert mock_tv.call_count == 0
    assert body["cached"] is True and body["stale"] is False
    assert body["age_sec"] >= 4.0


def test_live_age_just_under_ttl_is_warm_hit(client, mock_tv, monkeypatch):
    """A live frame just under the 5s TTL is fresh: hit, no scan."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    age = LIVE_TTL_SECONDS - 1.0
    _seed_entry(key, age)

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert mock_tv.call_count == 0
    assert body["cached"] is True and body["stale"] is False
    assert body["rows"][0]["symbol"] == "SEEDED"
    assert body["age_sec"] >= age
    assert key not in _inflight


def test_live_age_past_ttl_serves_stale_and_refreshes_in_background(client, mock_tv, monkeypatch):
    """An expired live frame is served stale while a background refresh runs."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, LIVE_TTL_SECONDS + 1.0)
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:LIVE")])

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert body["cached"] is True and body["stale"] is True
    assert body["rows"][0]["symbol"] == "SEEDED"
    assert body["as_of"] == "2026-01-05T00:00:00+05:30"
    _join_refresh(key)
    assert mock_tv.call_count == 1
    assert _cache[key]["rows"][0]["symbol"] == "LIVE"


def test_live_transition_ignores_pre_open_expires_at(client, mock_tv, monkeypatch):
    """An entry cached pre-open (60s ``expires_at``) is stale on the live 5s TTL."""
    key = ("all_equity", MAX_LIMIT)
    entry = _seed_entry(key, LIVE_TTL_SECONDS + 1.0)
    assert entry["expires_at"] > time()  # the stored diagnostic still says fresh

    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:OPEN")])

    body = build_snapshot("all_equity", MAX_LIMIT)

    # Not a warm hit: read-time freshness used the live TTL, not expires_at.
    assert body["cached"] is True and body["stale"] is True
    assert body["rows"][0]["symbol"] == "SEEDED"
    _join_refresh(key)
    assert mock_tv.call_count == 1
    assert _cache[key]["rows"][0]["symbol"] == "OPEN"


def test_force_with_expired_live_frame_still_scans(client, mock_tv, monkeypatch):
    """force=1 never takes the live stale path, even inside the window."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, 2.0)  # inside the 5s live TTL
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:FORCED")])

    body = build_snapshot("all_equity", MAX_LIMIT, force=True)

    assert mock_tv.call_count == 1
    assert body["cached"] is False and body["stale"] is False
    assert body["rows"][0]["symbol"] == "FORCED"
    assert key in _force_last_at


def test_closed_age_30s_is_warm_hit(client, mock_tv):
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, 30.0)

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert mock_tv.call_count == 0
    assert body["cached"] is True and body["stale"] is False
    assert body["age_sec"] >= 30.0


def test_closed_age_61s_serves_stale_and_refreshes(client, mock_tv):
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, 61.0)
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:BG")])

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert body["cached"] is True and body["stale"] is True
    assert body["rows"][0]["symbol"] == "SEEDED"
    _join_refresh(key)
    assert mock_tv.call_count == 1
    assert _cache[key]["rows"][0]["symbol"] == "BG"


def test_force_bypasses_live_ttl_then_cooldown_caches(client, mock_tv, monkeypatch):
    """force=1 scans despite a fresh live frame; a second force within 1s does not."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, 0.5)  # fresh under the live TTL
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:FORCED")])

    clock = {"t": 1000.0}
    with patch("api.market_screen.snapshot.time.monotonic", lambda: clock["t"]):
        first = build_snapshot("all_equity", MAX_LIMIT, force=True)
        second = build_snapshot("all_equity", MAX_LIMIT, force=True)

    assert mock_tv.call_count == 1
    assert first["cached"] is False and first["stale"] is False
    assert first["rows"][0]["symbol"] == "FORCED"
    assert second["cached"] is True and second["stale"] is False
    assert key in _force_last_at


def test_force_cooldown_scales_with_market_state(monkeypatch):
    key = ("all_equity", MAX_LIMIT)
    _force_last_at[key] = 100.0

    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    assert snapshot_mod._force_in_cooldown(key, 100.5, "all_equity") is True
    assert snapshot_mod._force_in_cooldown(key, 101.5, "all_equity") is False

    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: False)
    assert snapshot_mod._force_in_cooldown(key, 102.0, "all_equity") is True
    assert snapshot_mod._force_in_cooldown(key, 105.5, "all_equity") is False


def test_live_upstream_failure_falls_back_to_memory_stale(client, mock_tv, monkeypatch):
    """A failed live background refresh still serves the memory frame stale."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, LIVE_TTL_SECONDS + 1.0)
    mock_tv.side_effect = RuntimeError("TV down")

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert body["cached"] is True and body["stale"] is True
    assert body["rows"][0]["symbol"] == "SEEDED"
    _join_refresh(key)
    assert mock_tv.call_count == 1


def test_live_expired_entry_with_filters_serves_stale_without_blocking_singleflight(client, mock_tv, monkeypatch):
    """Expired live frame + active filters: stale serve now, bg refresh scheduled."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    key = ("us", MAX_LIMIT)
    stored_at = time() - (LIVE_TTL_SECONDS + 1.0)
    _cache[key] = {
        "stored_at": stored_at,
        "expires_at": stored_at + 60.0,
        "as_of": "2026-01-05T00:00:00+05:30",
        "update_mode": "streaming",
        "rows": [
            dict(EXPECTED_RELIANCE_ROW, symbol="AAPL", cap_tier="mega"),
            dict(EXPECTED_RELIANCE_ROW, symbol="TINY", cap_tier="micro"),
        ],
    }
    fresh = {
        "stored_at": time(), "as_of": "2026-01-05T00:00:00+05:30",
        "update_mode": "streaming",
        "rows": [dict(EXPECTED_RELIANCE_ROW, symbol="FRESH", cap_tier="mega")],
        "aggregates": None,
    }
    with patch.object(snapshot_mod, "_run_singleflight", return_value=fresh) as singleflight, \
            patch.object(snapshot_mod, "_maybe_start_background_refresh") as bg_refresh:
        body = build_snapshot(
            "us", MAX_LIMIT, filters=SnapshotFilters(cap_tiers=("mega",))
        )

    assert singleflight.call_count == 0
    assert bg_refresh.call_count == 1
    assert bg_refresh.call_args.args == (key, "us", MAX_LIMIT)
    assert mock_tv.call_count == 0
    assert body["cached"] is True and body["stale"] is True
    assert [r["symbol"] for r in body["rows"]] == ["AAPL"]
    assert body["total"] == 1


def test_live_no_memory_entry_blocks_on_scan_ignoring_disk_stale(client, mock_tv, monkeypatch):
    """Live cold miss (no memory entry): blocking scan, disk stale not served."""
    monkeypatch.setattr(snapshot_mod, "_universe_is_live", lambda universe: True)
    _save_stale_snapshot("all_equity", MAX_LIMIT,
                         time() - 120, "2026-01-05T00:00:00+05:30",
                         "streaming", [EXPECTED_RELIANCE_ROW])
    mock_tv.return_value = _frame([dict(RELIANCE_ROW, name="NSE:FRESH")])

    body = build_snapshot("all_equity", MAX_LIMIT)

    assert mock_tv.call_count == 1
    assert body["cached"] is False and body["stale"] is False
    assert body["rows"][0]["symbol"] == "FRESH"
    assert body["age_sec"] < 1.0



def test_symbols_filter_returns_exact_requested_rows_case_insensitive(client, mock_tv):
    rows = [
        RELIANCE_ROW,
        dict(RELIANCE_ROW, name="NSE:TCS"),
        dict(RELIANCE_ROW, name="NSE:INFY"),
    ]
    mock_tv.return_value = _frame(rows)
    body = client.get("/api/market/snapshot?symbols=reliance,InFY").json()
    assert [r["symbol"] for r in body["rows"]] == ["RELIANCE", "INFY"]
    assert body["total"] == 2


def test_symbols_filter_unknown_symbols_are_absent(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])
    body = client.get("/api/market/snapshot?symbols=NOPE,ALSO_MISSING").json()
    assert body["rows"] == []
    assert body["total"] == 0


def test_symbols_filter_empty_is_no_filter(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW, dict(RELIANCE_ROW, name="NSE:TCS")])
    for value in ("", ",,,", "  ,  "):
        body = client.get(f"/api/market/snapshot?symbols={value}").json()
        assert [r["symbol"] for r in body["rows"]] == ["RELIANCE", "TCS"]
        assert body["total"] == 2


def test_symbols_filter_more_than_20_is_400(client, mock_tv):
    symbols = ",".join(f"S{i}" for i in range(21))
    resp = client.get(f"/api/market/snapshot?symbols={symbols}")
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert detail["code"] == "too_many_symbols"
    assert "at most 20" in detail["message"]
    assert "detail" not in detail  # one normalized envelope, no nested legacy field
    assert mock_tv.call_count == 0


def test_symbols_filter_repeated_entries_collapse_under_cap(client, mock_tv):
    """Dedupe happens before the cap check: 21 repeats of one symbol -> 1 -> accepted."""
    mock_tv.return_value = _frame([RELIANCE_ROW])
    symbols = ",".join(["RELIANCE"] * 21)
    resp = client.get(f"/api/market/snapshot?symbols={symbols}")
    assert resp.status_code == 200, resp.text
    assert [r["symbol"] for r in resp.json()["rows"]] == ["RELIANCE"]
    assert resp.json()["total"] == 1
    assert mock_tv.call_count == 1


def test_symbols_filter_exactly_20_is_allowed(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])
    symbols = ",".join(f"S{i}" for i in range(19)) + ",RELIANCE"
    resp = client.get(f"/api/market/snapshot?symbols={symbols}")
    assert resp.status_code == 200
    assert [r["symbol"] for r in resp.json()["rows"]] == ["RELIANCE"]


def test_symbols_filter_still_serves_cache_without_force(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW, dict(RELIANCE_ROW, name="NSE:TCS")])
    first = client.get("/api/market/snapshot").json()
    assert first["cached"] is False

    filtered = client.get("/api/market/snapshot?symbols=tcs").json()
    assert [r["symbol"] for r in filtered["rows"]] == ["TCS"]
    assert filtered["total"] == 1
    assert mock_tv.call_count == 1  # no refetch: filter runs after the cached build
    assert filtered["cached"] is True


def test_symbols_filter_applies_before_limit(client, mock_tv):
    """Regression: the filter must see the full frame, not the truncated head.

    With ``limit=12`` the old code filtered a 12-row response, so a symbol at
    rank 40 returned ``total: 0`` even though it exists. The scan is now built
    at MAX_LIMIT and the cap is applied after the filter.
    """
    rows = [dict(RELIANCE_ROW, name=f"NSE:SYM{i:02d}") for i in range(40)]
    rows.append(dict(RELIANCE_ROW, name="NSE:KAYNES"))
    mock_tv.return_value = _frame(rows)

    body = client.get("/api/market/snapshot?limit=12&symbols=KAYNES").json()
    assert [r["symbol"] for r in body["rows"]] == ["KAYNES"]
    assert body["total"] == 1
    # The scan itself is not chopped to 12 rows: the filter needs the universe.
    assert mock_tv.call_args.kwargs["limit"] == MAX_LIMIT


def test_limit_without_symbols_still_truncates(client, mock_tv):
    rows = [dict(RELIANCE_ROW, name=f"NSE:SYM{i:02d}") for i in range(20)]
    # A real TV scan honours `limit`; the stub must too or the cap is untested.
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    body = client.get("/api/market/snapshot?limit=12").json()
    assert body["total"] == 12
    assert len(body["rows"]) == 12
    assert [r["symbol"] for r in body["rows"]] == [f"SYM{i:02d}" for i in range(12)]
    # Scan the ceiling rung; the 12-row cap is applied to the response.
    assert mock_tv.call_args.kwargs["limit"] == 50


def test_symbols_filter_total_matches_and_respects_limit(client, mock_tv):
    rows = [dict(RELIANCE_ROW, name="NSE:NOPE0") for _ in range(3)]
    rows += [dict(RELIANCE_ROW, name=f"NSE:PICK{i}") for i in range(5)]
    rows += [dict(RELIANCE_ROW, name="NSE:OTHER")]
    mock_tv.return_value = _frame(rows)

    body = client.get("/api/market/snapshot?symbols=pick0,PICK4").json()
    assert [r["symbol"] for r in body["rows"]] == ["PICK0", "PICK4"]
    assert body["total"] == 2

    # ``limit`` caps the returned rows but ``total`` still counts all matches.
    capped = client.get("/api/market/snapshot?symbols=PICK0,PICK1,PICK2&limit=2").json()
    assert [r["symbol"] for r in capped["rows"]] == ["PICK0", "PICK1"]
    assert capped["total"] == 3


def test_upstream_failure_502_without_cache(client, mock_tv, caplog):
    mock_tv.side_effect = RuntimeError("TV scanner blew up secret")
    with caplog.at_level("ERROR", logger="api.market_screen.router"):
        resp = client.get("/api/market/snapshot?limit=123")
    assert resp.status_code == 502
    detail = resp.json()["detail"]
    assert detail["code"] == "market_source_unavailable"
    assert detail["message"]
    assert "detail" not in detail  # one normalized envelope, no nested legacy field
    # Fixed client detail; upstream text only in the server-side log.
    assert "TV scanner blew up secret" not in resp.text
    assert "market snapshot upstream failure" in caplog.text
    assert "TV scanner blew up secret" in caplog.text


def test_upstream_failure_serves_stale_memory_entry(client, mock_tv):
    """Upstream down + expired memory entry -> serve stale, cached=true, stale=true."""
    two = [RELIANCE_ROW, dict(RELIANCE_ROW, name="NSE:TCS", market_cap_basic=1.4e12)]
    mock_tv.return_value = _frame(two)
    first = client.get("/api/market/snapshot").json()
    # Expire the in-memory entry (freshness reads stored_at), then make the
    # upstream fail.
    key = ("all_equity", MAX_LIMIT)
    _cache[key]["stored_at"] = time() - 120
    _cache[key]["expires_at"] = time() - 1
    mock_tv.side_effect = RuntimeError("gone")
    resp = client.get("/api/market/snapshot")
    assert resp.status_code == 200
    got = resp.json()
    assert got["rows"] == first["rows"]
    assert got["update_mode"] == first["update_mode"]
    assert got["cached"] is True and got["stale"] is True


def test_cookies_unavailable_without_cache_is_503(client, mock_tv, caplog, monkeypatch):
    """Missing TV cookies + nothing cached: clean retryable 503, not a 502."""
    monkeypatch.setattr(snapshot_mod, "_TV_COOKIES_WARNED", False)
    mock_tv.side_effect = TvCookiesUnavailable("no cookies configured")
    with caplog.at_level("WARNING"):
        resp = client.get("/api/market/snapshot")
    assert resp.status_code == 503
    assert resp.headers.get("retry-after") == str(_COOKIES_RETRY_AFTER_SEC)
    detail = resp.json()["detail"]
    assert detail["code"] == "tradingview_unavailable"
    assert detail["message"]
    assert detail["retryable"] is True
    # Exception text is server-side only.
    assert "no cookies configured" not in resp.text
    assert "Traceback" not in caplog.text


def test_cookies_unavailable_with_disk_stale_serves_stale(client, mock_tv, caplog, monkeypatch):
    """Missing TV cookies but a disk frame exists: serve it stale, no 503."""
    monkeypatch.setattr(snapshot_mod, "_TV_COOKIES_WARNED", False)
    stored_rows = [EXPECTED_RELIANCE_ROW]
    _save_stale_snapshot("all_equity", MAX_LIMIT,
                         time() - 120, "2026-01-05T00:00:00+05:30",
                         "streaming", stored_rows)
    mock_tv.side_effect = TvCookiesUnavailable("no cookies configured")
    with caplog.at_level("WARNING"):
        resp = client.get("/api/market/snapshot?force=true")
    assert resp.status_code == 200
    body = resp.json()
    assert body["stale"] is True and body["cached"] is False
    assert body["rows"] == stored_rows
    assert mock_tv.call_count == 1
    assert "Traceback" not in caplog.text


def test_cookies_unavailable_warns_once_across_polls(client, mock_tv, caplog, monkeypatch):
    """Repeated failed polls log one warning, never a traceback each time."""
    monkeypatch.setattr(snapshot_mod, "_TV_COOKIES_WARNED", False)
    mock_tv.side_effect = TvCookiesUnavailable("no cookies configured")
    with caplog.at_level("WARNING"):
        assert client.get("/api/market/snapshot").status_code == 503
        assert client.get("/api/market/snapshot").status_code == 503
    # Two polls, one shared one-shot warning, and no exc_info anywhere.
    cookie_warnings = [
        r for r in caplog.records
        if "TradingView cookies unavailable" in r.getMessage()
    ]
    assert len(cookie_warnings) == 1
    assert all(r.exc_info is None for r in caplog.records)


def test_build_snapshot_rejects_bad_universe():
    with pytest.raises(ValueError, match="unknown universe"):
        build_snapshot("forex")



@contextmanager
def _gated_singleflight_scan(expected_joiners: int):
    """TV scan stub that cannot finish until every concurrent caller joins.

    Replaces the old ``sleep(0.25)`` race: the winner stays inside the scan
    until ``expected_joiners`` other callers have been handed its in-flight
    entry, so every caller deterministically shares the winner's result
    instead of depending on thread scheduling under CI load.
    """
    real_claim = snapshot_mod._claim_slot
    joined = {"n": 0}
    all_joined = threading.Event()
    lock = threading.Lock()

    def counting_claim(key):
        inf, winner = real_claim(key)
        if not winner:
            with lock:
                joined["n"] += 1
                if joined["n"] >= expected_joiners:
                    all_joined.set()
        return inf, winner

    def scan(*args, **kwargs):
        if not all_joined.wait(timeout=5):
            raise AssertionError(
                f"only {joined['n']}/{expected_joiners} callers joined the scan"
            )
        return _frame([RELIANCE_ROW])

    with patch.object(snapshot_mod, "_claim_slot", counting_claim), \
            patch("api.market_screen.snapshot.scan_frame", side_effect=scan) as scan_mock, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        yield scan_mock


def test_singleflight_concurrent_misses_are_one_scan():
    """8 concurrent cold misses for the same key produce exactly 1 TV scan."""
    _cache.clear()
    _inflight.clear()

    with _gated_singleflight_scan(expected_joiners=7) as scan:
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(
                lambda _: build_snapshot("all_equity", MAX_LIMIT), range(8)))

    assert scan.call_count == 1
    for result in results:
        assert result["cached"] is False and result["stale"] is False
        assert result["rows"] == results[0]["rows"]


def test_singleflight_force_requests_are_one_scan():
    """8 concurrent force requests for the same key produce exactly 1 TV scan."""
    _cache.clear()
    _inflight.clear()

    with _gated_singleflight_scan(expected_joiners=7) as scan:
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(
                lambda _: build_snapshot("all_equity", MAX_LIMIT, True), range(8)))

    assert scan.call_count == 1
    assert all(r["cached"] is False and r["stale"] is False for r in results)


def test_concurrent_stale_reads_launch_one_refresh():
    """5 concurrent stale reads -> 1 background refresh.

    Every caller gets the stale body immediately; once the refresh finishes
    the next read is fresh. This is the per-key in-flight join in
    ``_maybe_start_background_refresh``, counted at the upstream.
    """
    _cache.clear()
    _inflight.clear()
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, age_sec=OFF_TTL_SECONDS + 30)  # expired in live and closed markets
    stale_rows = [dict(row) for row in _cache[key]["rows"]]

    with _gated_tv_scan() as (scan, started, release, _outcome):
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(
                lambda _: build_snapshot("all_equity", MAX_LIMIT), range(5)))
        assert started.wait(timeout=5)
        entry = _inflight[key]

        assert scan.call_count == 1  # N stale serves, one upstream refresh
        for result in results:
            assert result["stale"] is True and result["cached"] is True
            assert result["rows"] == stale_rows  # stale body, served immediately

        release.set()
        assert entry["event"].wait(timeout=5), "refresh never signalled"

        fresh = build_snapshot("all_equity", MAX_LIMIT)
        assert fresh["stale"] is False and fresh["cached"] is True
        assert fresh["rows"][0]["symbol"] == "RELIANCE"
        assert scan.call_count == 1


def test_failed_background_refresh_retries_next_time():
    """A failed refresh releases its slot: the next stale read retries it."""
    _cache.clear()
    _inflight.clear()
    key = ("all_equity", MAX_LIMIT)
    _seed_entry(key, age_sec=OFF_TTL_SECONDS + 30)  # expired in live and closed markets

    calls = {"n": 0}

    def flaky_scan(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("upstream down")
        return _frame([RELIANCE_ROW])

    with patch("api.market_screen.snapshot.scan_frame", side_effect=flaky_scan), \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        first = build_snapshot("all_equity", MAX_LIMIT)
        assert first["stale"] is True
        _join_refresh(key)  # failed refresh cleared its slot

        second = build_snapshot("all_equity", MAX_LIMIT)  # retries, not poisoned
        assert second["stale"] is True
        _join_refresh(key)

        assert calls["n"] == 2  # one failed + one retried upstream call
        fresh = build_snapshot("all_equity", MAX_LIMIT)
        assert fresh["stale"] is False and fresh["rows"][0]["symbol"] == "RELIANCE"



def test_cold_start_serves_disk_stale_snapshot():
    """No memory cache + disk snapshot -> immediate stale serve from disk,
    background refresh does exactly one scan."""
    _cache.clear()
    _inflight.clear()
    _clear_disk_stale()

    stored_rows = [EXPECTED_RELIANCE_ROW]
    _save_stale_snapshot("all_equity", MAX_LIMIT,
                         time() - 120, "2026-01-05T00:00:00+05:30",
                         "streaming", stored_rows)

    with _gated_tv_scan() as (scan, started, release, outcome):
        out = build_snapshot("all_equity", MAX_LIMIT)
        assert started.wait(timeout=5)
        key = ("all_equity", MAX_LIMIT)
        assert key in _inflight  # background refresh was started
        inflight_entry = _inflight[key]

        # Served from disk immediately: no synchronous scan, rows are the disk
        # payload (symbol RELIANCE), not a fresh TATA scan.
        assert out["stale"] is True and out["cached"] is False
        assert out["rows"][0]["symbol"] == "RELIANCE"
        assert out["rows"] == stored_rows
        assert out["age_sec"] > 60

        outcome["rows"] = _frame([dict(RELIANCE_ROW, name="NSE:TATA")])
        release.set()
        assert inflight_entry["event"].wait(timeout=5)
        assert scan.call_count == 1
        assert key not in _inflight  # the finished refresh releases its slot

        # Cache is now warm: next request is a fresh hit with the scanned rows.
        out2 = build_snapshot("all_equity", MAX_LIMIT)
        assert out2["cached"] is True and out2["stale"] is False
        assert out2["rows"][0]["symbol"] == "TATA"
        assert scan.call_count == 1


def test_disk_stale_too_old_is_not_served():
    _cache.clear()
    _inflight.clear()
    _clear_disk_stale()

    _save_stale_snapshot("all_equity", MAX_LIMIT,
                         time(), "2026-01-05T00:00:00+05:30",
                         "streaming", [EXPECTED_RELIANCE_ROW])
    # Make the file look ancient so it must be ignored.
    path = _stale_path("all_equity", MAX_LIMIT)
    old = time() - 2 * _STALE_MAX_AGE_SEC
    os.utime(path, (old, old))

    with patch("api.market_screen.snapshot.scan_frame") as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        scan.return_value = _frame([dict(RELIANCE_ROW, name="NSE:FRESH")])
        out = build_snapshot("all_equity", MAX_LIMIT)

    assert out["stale"] is False and out["cached"] is False
    assert out["rows"][0]["symbol"] == "FRESH"  # fresh scan, not the ancient disk payload
    assert scan.call_count == 1



def test_stale_path_is_json():
    """The stale path keeps its <universe>_<limit> shape, now with .json."""
    assert _stale_path("all_equity", 17) == (
        _STALE_DIR / "snapshot_stale_all_equity_17.json"
    )


def test_stale_snapshot_json_round_trip():
    """write -> read yields the same envelope, stored as plain JSON."""
    stored_rows = [EXPECTED_RELIANCE_ROW]
    _save_stale_snapshot(
        "all_equity", MAX_LIMIT, 1234.5, "2026-01-05T00:00:00+05:30",
        "streaming", stored_rows,
    )
    path = _stale_path("all_equity", MAX_LIMIT)
    assert path.suffix == ".json"

    # The bytes on disk are JSON, decodable without any pickle machinery.
    on_disk = json.loads(path.read_text(encoding="utf-8"))
    assert on_disk["as_of"] == "2026-01-05T00:00:00+05:30"
    assert on_disk["update_mode"] == "streaming"
    assert on_disk["rows"] == stored_rows

    loaded = snapshot_mod._load_stale_snapshot("all_equity", MAX_LIMIT)
    assert loaded == on_disk


def test_stale_snapshot_coerces_non_json_safe_values():
    """Odd field values are coerced (NaN -> None, object -> str) on write."""
    row = dict(EXPECTED_RELIANCE_ROW, close=float("nan"), weird=object())
    _save_stale_snapshot(
        "all_equity", MAX_LIMIT, time(), "asof", "streaming", [row]
    )
    loaded = snapshot_mod._load_stale_snapshot("all_equity", MAX_LIMIT)
    assert loaded["rows"][0]["close"] is None
    assert isinstance(loaded["rows"][0]["weird"], str)


def test_malformed_json_stale_is_ignored():
    """Malformed or wrong-shape JSON is treated as no stale cache."""
    path = _stale_path("all_equity", MAX_LIMIT)
    path.write_text("{not valid json", encoding="utf-8")
    assert snapshot_mod._load_stale_snapshot("all_equity", MAX_LIMIT) is None

    path.write_text("[1, 2, 3]", encoding="utf-8")  # parses, wrong shape
    assert snapshot_mod._load_stale_snapshot("all_equity", MAX_LIMIT) is None


def test_old_pickle_stale_file_is_ignored():
    """A legacy .pkl stale file is not read -- the read path is JSON-only."""
    pkl = _stale_path("all_equity", MAX_LIMIT).with_suffix(".pkl")
    pkl.write_bytes(b"\x80\x04N.")  # a valid pickle stream, never decoded
    assert pkl.exists()
    assert snapshot_mod._load_stale_snapshot("all_equity", MAX_LIMIT) is None


def test_stale_snapshot_envelope_identifies_key_and_schema(tmp_path, monkeypatch):
    """The disk envelope is versioned and self-identifying."""
    monkeypatch.setattr(snapshot_mod, "_STALE_DIR", tmp_path)
    stored = time()
    _save_stale_snapshot(
        "all_equity", 17, stored, "2026-01-05T00:00:00+05:30", "streaming",
        [EXPECTED_RELIANCE_ROW],
    )
    path = _stale_path("all_equity", 17)
    on_disk = json.loads(path.read_text(encoding="utf-8"))
    assert on_disk["schema"] == snapshot_mod._DISK_SCHEMA
    assert on_disk["universe"] == "all_equity"
    assert on_disk["limit"] == 17
    assert on_disk["stored_at"] == stored
    assert on_disk["as_of"] == "2026-01-05T00:00:00+05:30"
    assert on_disk["update_mode"] == "streaming"
    assert snapshot_mod._load_stale_snapshot("all_equity", 17) == on_disk


def test_stale_snapshot_wrong_schema_is_ignored(tmp_path, monkeypatch):
    """A file from another envelope version is never misread."""
    monkeypatch.setattr(snapshot_mod, "_STALE_DIR", tmp_path)
    _save_stale_snapshot(
        "all_equity", 17, time(), "asof", "streaming", [EXPECTED_RELIANCE_ROW]
    )
    path = _stale_path("all_equity", 17)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["schema"] = snapshot_mod._DISK_SCHEMA + 1
    path.write_text(json.dumps(data), encoding="utf-8")
    assert snapshot_mod._load_stale_snapshot("all_equity", 17) is None


def test_stale_snapshot_misplaced_key_is_ignored(tmp_path, monkeypatch):
    """An envelope copied under another universe/limit key is not served."""
    monkeypatch.setattr(snapshot_mod, "_STALE_DIR", tmp_path)
    _save_stale_snapshot(
        "all_equity", 17, time(), "asof", "streaming", [EXPECTED_RELIANCE_ROW]
    )
    _stale_path("nifty50", 17).write_text(
        _stale_path("all_equity", 17).read_text(encoding="utf-8"), encoding="utf-8"
    )
    assert snapshot_mod._load_stale_snapshot("nifty50", 17) is None
    assert snapshot_mod._load_stale_snapshot("all_equity", 17) is not None


def test_stale_snapshot_prune_bounds_entries(tmp_path, monkeypatch):
    """Expired snapshots and the file cap are pruned; shared-dir files are not."""
    monkeypatch.setattr(snapshot_mod, "_STALE_DIR", tmp_path)
    monkeypatch.setattr(snapshot_mod, "_DISK_MAX_FILES", 2)
    old = time() - 2 * _STALE_MAX_AGE_SEC
    expired = tmp_path / "snapshot_stale_old_1.json"
    expired.write_text("{}", encoding="utf-8")
    os.utime(expired, (old, old))
    foreign = tmp_path / "screener_cache_screener_abc.json"  # another subsystem
    foreign.write_text("{}", encoding="utf-8")
    os.utime(foreign, (old, old))

    _save_stale_snapshot("all_equity", 17, time(), "asof", "streaming", [EXPECTED_RELIANCE_ROW])
    assert not expired.exists()  # expired snapshot pruned
    assert foreign.exists()  # never touch files owned by the other caches
    assert _stale_path("all_equity", 17).exists()
    assert len(list(tmp_path.glob("snapshot_stale_*.json"))) <= 2


def test_snapshot_source_has_no_pickle():
    """Security guard: snapshot.py contains no pickle import or use."""
    source = Path(snapshot_mod.__file__).read_text(encoding="utf-8")
    assert "pickle" not in source



def test_401_self_heal_refreshes_cookies_and_retries_once():
    err = requests.HTTPError("401 Unauthorized")
    err.response = Mock(status_code=401)
    with patch("api.market_screen.snapshot.scan_frame",
               side_effect=[err, _frame([RELIANCE_ROW])]) as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}), \
            patch("api.market_screen.snapshot.refresh_tv_cookies") as refresh:
        out = build_snapshot("all_equity", MAX_LIMIT)

    assert scan.call_count == 2
    assert refresh.call_count == 1
    assert out["cached"] is False and out["stale"] is False
    assert out["rows"][0]["symbol"] == "RELIANCE"


def test_delayed_feed_self_heal_retries_once():
    """Genuinely delayed surfaced frame -> refresh once + retry once."""
    delayed_row = dict(RELIANCE_ROW, update_mode="delayed_streaming_900")
    with patch("api.market_screen.snapshot.scan_frame",
               return_value=_frame([delayed_row])) as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "delayed_streaming_900"}), \
            patch("api.market_screen.snapshot.refresh_tv_cookies") as refresh:
        out = build_snapshot("all_equity", MAX_LIMIT)

    assert scan.call_count == 2
    assert refresh.call_count == 1
    assert out["update_mode"] == "delayed_streaming_900"
    assert out["stale"] is False


def test_transport_retried_401_is_not_refreshed_again():
    """A 401 the transport already retried must not be healed a second time."""
    err = requests.HTTPError("401 Unauthorized")
    err.response = Mock(status_code=401)
    err._tv_auth_retried = True
    with patch("api.market_screen.snapshot.scan_frame", side_effect=err) as scan, \
            patch("api.market_screen.snapshot.refresh_tv_cookies") as refresh:
        with pytest.raises(requests.HTTPError):
            build_snapshot("all_equity", MAX_LIMIT)

    assert scan.call_count == 1
    assert refresh.call_count == 0


def test_delayed_feed_unchanged_cookie_jar_does_not_rescan():
    """Refreshing cookies must only spend a second scan when the jar changed."""
    delayed_row = dict(RELIANCE_ROW, update_mode="delayed_streaming_900")
    jar = object()
    with patch("api.market_screen.snapshot.scan_frame",
               return_value=_frame([delayed_row])) as scan, \
            patch("api.market_screen.snapshot.get_tv_cookies", return_value=jar), \
            patch("api.market_screen.snapshot.refresh_tv_cookies",
                  return_value=jar) as refresh:
        out = build_snapshot("all_equity", MAX_LIMIT)

    assert scan.call_count == 1
    assert refresh.call_count == 1
    assert out["update_mode"] == "delayed_streaming_900"


def test_streaming_feed_triggers_no_cookie_heal():
    with patch("api.market_screen.snapshot.scan_frame") as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}), \
            patch("api.market_screen.snapshot.refresh_tv_cookies") as refresh:
        out = build_snapshot("all_equity", MAX_LIMIT)

    assert scan.call_count == 1
    assert refresh.call_count == 0
    assert out["cached"] is False and out["stale"] is False


def test_us_surfaced_streaming_mode_ignores_dropped_otc_delayed_rows():
    """OTC delayed rows dropped by US hygiene must not poison update_mode.

    The raw america frame mixes OTC ``delayed_streaming_900`` with NASDAQ/NYSE
    ``streaming``, so the global feed status is the mixed string. The surfaced
    (post-filter) frame is all streaming, so the snapshot reports ``streaming``
    and no cookie heal / rescan fires.
    """
    raw = _us_frame([
        dict(_us_row("OTCCO", "OTC", 1e10), update_mode="delayed_streaming_900"),
        _us_row("AAPL", "NASDAQ", 2e12),
        _us_row("MSFT", "NYSE", 1e12),
    ])
    with patch("api.market_screen.snapshot.scan_frame",
               return_value=raw) as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "delayed_streaming_900,streaming"}), \
            patch("api.market_screen.snapshot.refresh_tv_cookies") as refresh:
        out = build_snapshot("us", MAX_LIMIT)

    assert scan.call_count == 1
    assert refresh.call_count == 0
    assert out["update_mode"] == "streaming"
    assert [r["symbol"] for r in out["rows"]] == ["AAPL", "MSFT"]


def test_frame_update_mode_derives_from_surfaced_frame():
    """Helper joins a genuinely mixed surfaced frame; empty/missing -> None."""
    streaming = dict(RELIANCE_ROW)
    delayed = dict(RELIANCE_ROW, update_mode="delayed_streaming_900")
    assert snapshot_mod._frame_update_mode(_frame([streaming])) == "streaming"
    assert snapshot_mod._frame_update_mode(_frame([delayed])) == "delayed_streaming_900"
    assert snapshot_mod._frame_update_mode(
        _frame([streaming, delayed])
    ) == "delayed_streaming_900,streaming"
    assert snapshot_mod._frame_update_mode(
        pd.DataFrame({"update_mode": [None, float("nan")]})
    ) is None
    assert snapshot_mod._frame_update_mode(
        pd.DataFrame({"update_mode": []})
    ) is None
    assert snapshot_mod._frame_update_mode(
        pd.DataFrame({"close": [1.0]})
    ) is None



@contextmanager
def _gated_tv_scan():
    """TV scan stub that blocks until the test releases it.

    Because the stub cannot return before the test allows it, the background
    worker is provably still inside ``_compute_once`` when the request returns
    -- so the inflight entry can be inspected without a sleep-based race.
    """
    started = threading.Event()
    release = threading.Event()
    outcome = {"exc": None, "rows": _frame([RELIANCE_ROW])}

    def scan(*args, **kwargs):
        started.set()
        if not release.wait(timeout=5):
            raise AssertionError("scan gate never released")
        if outcome["exc"] is not None:
            raise outcome["exc"]
        return outcome["rows"]

    with patch("api.market_screen.snapshot.scan_frame", side_effect=scan) as scan_mock, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        yield scan_mock, started, release, outcome


def _seed_expired_entry(key) -> None:
    """Expire a warm memory entry so the next request stale-serves + refreshes."""
    _cache[key] = {
        "stored_at": time() - 120,
        "expires_at": time() - 1,
        "as_of": "2026-01-05T00:00:00+05:30",
        "update_mode": "streaming",
        "rows": [EXPECTED_RELIANCE_ROW],
    }


def test_background_refresh_success_clears_inflight_and_warms_cache():
    """A finished background refresh publishes rows and frees the slot."""
    key = ("all_equity", MAX_LIMIT)
    _seed_expired_entry(key)

    with _gated_tv_scan() as (scan, started, release, outcome):
        served = build_snapshot("all_equity", MAX_LIMIT)
        assert served["stale"] is True
        assert started.wait(timeout=5)
        entry = _inflight[key]
        outcome["rows"] = _frame([dict(RELIANCE_ROW, name="NSE:FRESH932")])
        release.set()
        assert entry["event"].wait(timeout=5), "refresh never signalled"

    assert key not in _inflight
    assert scan.call_count == 1
    assert _cache[key]["rows"][0]["symbol"] == "FRESH932"
    assert _cache[key]["as_of"] == entry["as_of"]


def test_background_refresh_failure_clears_inflight():
    """Regression: a failed background refresh must not leave a poisoned slot.

    Before the fix ``_refresh`` only set the event, so the entry (with ``exc``
    set on it) stayed in ``_inflight`` for the life of the process.
    """
    key = ("all_equity", MAX_LIMIT)
    _seed_expired_entry(key)

    with _gated_tv_scan() as (scan, started, release, outcome):
        served = build_snapshot("all_equity", MAX_LIMIT)
        assert served["stale"] is True  # stale-serve while the refresh runs
        assert started.wait(timeout=5)
        entry = _inflight[key]
        outcome["exc"] = RuntimeError("broker token dead")
        release.set()
        assert entry["event"].wait(timeout=5), "refresh never signalled"

    assert entry["exc"] is not None
    assert key not in _inflight, "failed refresh leaked its slot"
    assert scan.call_count == 1


def test_force_after_failed_background_refresh_rescans():
    """force=true must not inherit a dead slot: it scans again and is fresh."""
    key = ("all_equity", MAX_LIMIT)
    _seed_expired_entry(key)

    with _gated_tv_scan() as (scan, started, release, outcome):
        build_snapshot("all_equity", MAX_LIMIT)
        assert started.wait(timeout=5)
        entry = _inflight[key]
        outcome["exc"] = RuntimeError("broker token dead")
        release.set()
        assert entry["event"].wait(timeout=5)
        assert key not in _inflight  # the poisoning condition is gone

        started.clear()
        outcome["exc"] = None
        outcome["rows"] = _frame([dict(RELIANCE_ROW, name="NSE:RECOVERED")])
        out = build_snapshot("all_equity", MAX_LIMIT, True)

    assert scan.call_count == 2, "force did not rescan after the failure"
    assert out["stale"] is False and out["cached"] is False
    assert out["as_of"] != "2026-01-05T00:00:00+05:30"
    assert out["rows"][0]["symbol"] == "RECOVERED"
    assert key not in _inflight


def test_force_singleflight_collapses_after_poisoned_slot():
    """A dead slot is discarded once, and the retry is still single-flighted."""
    key = ("all_equity", MAX_LIMIT)
    dead_event = threading.Event()
    dead_event.set()
    _inflight[key] = {
        "event": dead_event, "stored_at": None, "as_of": None,
        "update_mode": None, "rows": None, "exc": RuntimeError("dead"),
    }

    with _gated_singleflight_scan(expected_joiners=7) as scan:
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(
                lambda _: build_snapshot("all_equity", MAX_LIMIT, True), range(8)))

    assert scan.call_count == 1
    assert all(r["stale"] is False and r["cached"] is False for r in results)
    assert key not in _inflight


@pytest.mark.parametrize("force", [False, True])
def test_no_inflight_leak_on_upstream_failure(force):
    """Every path leaves ``_inflight`` empty, even when the scan raises."""
    key = ("all_equity", MAX_LIMIT)
    with patch("api.market_screen.snapshot.scan_frame",
               side_effect=RuntimeError("boom")) as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}):
        with pytest.raises(RuntimeError, match="boom"):
            build_snapshot("all_equity", MAX_LIMIT, force)
        assert scan.call_count == 1

    assert _inflight == {}


def test_thread_start_failure_leaks_no_slot_and_still_serves_stale():
    """A refresh thread that never starts must not claim the slot forever."""
    key = ("all_equity", MAX_LIMIT)
    _seed_expired_entry(key)

    with patch("api.market_screen.snapshot.threading.Thread.start",
               side_effect=RuntimeError("cannot start new thread")):
        served = build_snapshot("all_equity", MAX_LIMIT)

    assert served["stale"] is True  # stale serve still succeeds
    assert _inflight == {}



AAPL_ROW = {
    "name": "NASDAQ:AAPL", "description": "Apple Inc",
    "sector": "Technology", "exchange": "NASDAQ",
    "type": "stock", "currency": "USD",
    "close": 220.0, "change": 1.2,
    "relative_volume_10d_calc": 1.1, "market_cap_basic": 2_500_000_000_000,
    "RSI": 55.0, "ADX": 20.0,
    "SMA20": 215.0, "SMA50": 210.0, "SMA200": 190.0,
    "Perf.W": 1.5, "Perf.1M": 3.2,
    "price_52_week_high": 240.0, "price_52_week_low": 160.0,
    "price_earnings_ttm": 34.0,
    "price_book_fq": 45.0,
    "dividend_yield_recent": 0.5,
    "return_on_equity": 150.0,
    "update_mode": "streaming",
}


def _us_row(symbol: str, exchange: str, mcap, type_: str = "stock") -> dict:
    return dict(
        AAPL_ROW,
        name=f"{exchange}:{symbol}",
        exchange=exchange,
        type=type_,
        market_cap_basic=mcap,
    )


def _us_frame(records) -> pd.DataFrame:
    """US frame includes the extra ``type`` column the scan requests."""
    return coerce_numeric(pd.DataFrame(records, columns=US_COLUMNS))


def test_us_universe_uses_america_scanner(client, mock_tv):
    assert "us" in ALLOWED_UNIVERSES
    mock_tv.return_value = _us_frame([_us_row("AAPL", "NASDAQ", 2.5e12)])
    resp = client.get("/api/market/snapshot?universe=us")
    assert resp.status_code == 200
    body = resp.json()
    assert body["universe"] == "us"
    assert body["total"] == 1
    assert body["update_mode"] == "streaming"
    assert body["cached"] is False and body["stale"] is False
    args, kw = mock_tv.call_args
    assert args[0] == "america"
    assert kw["columns"] == US_COLUMNS
    assert kw["filters"] == [TYPE_STOCK_FILTER]
    assert kw["sort"] == "market_cap_basic"
    assert kw["order"] == "desc"
    assert kw["limit"] == MAX_LIMIT


def test_us_rows_are_usd_with_absolute_cap_tiers(client, mock_tv):
    rows = [
        _us_row("MSFT", "NASDAQ", 3_000_000_000_000),  # $3000B
        _us_row("JPM", "NYSE", 500_000_000_000),       # $500B
        _us_row("BA", "NYSE", 5_000_000_000),          # $5B
        _us_row("ACME", "AMEX", 800_000_000),          # $0.8B
        _us_row("TINY", "NASDAQ", 100_000_000),        # $0.1B
        _us_row("NOCAP", "NASDAQ", None),
    ]
    mock_tv.return_value = _us_frame(rows)
    got = client.get("/api/market/snapshot?universe=us").json()
    out = got["rows"]
    assert [r["symbol"] for r in out] == ["MSFT", "JPM", "BA", "ACME", "TINY", "NOCAP"]
    assert [(r["cap_tier"], r["marketCapUsdB"]) for r in out] == [
        ("mega", 3000.0), ("mega", 500.0), ("mid", 5.0),
        ("small", 0.8), ("micro", 0.1), ("micro", None),
    ]
    assert all(r["currency"] == "USD" for r in out)
    assert all(r["market_cap_cr"] is None for r in out)
    assert all(r["fno"] is False and r["etf"] is False for r in out)
    assert got["total"] == 6


def test_us_cap_tier_boundaries(client, mock_tv):
    """Absolute thresholds are inclusive; a cap below the lowest one takes the
    spec's fallback. Tiers, boundaries and the weakest tier all come from the
    registry, so adding a tier needs no test edit.
    """
    spec = UNIVERSES["us"].cap_tiers
    thresholds = spec.absolute  # ((minimum_billions, tier), ...) descending
    assert thresholds, "US spec must declare absolute cap tiers"

    # One row exactly at every boundary plus one deliberately below the lowest
    # boundary, which exercises the fallback ("weakest") tier.
    below = thresholds[-1][0] * 0.997
    caps_b = [minimum for minimum, _ in thresholds] + [below]
    rows = [
        _us_row(f"BOUND{i:02d}", "NASDAQ", cap * 1e9)
        for i, cap in enumerate(caps_b)
    ]
    mock_tv.return_value = _us_frame(rows)
    out = client.get("/api/market/snapshot?universe=us").json()["rows"]
    got_caps = [r["marketCapUsdB"] for r in out]
    got_tiers = [r["cap_tier"] for r in out]

    def expected_tier(cap_b):
        for minimum, tier in thresholds:
            if cap_b >= minimum:
                return tier
        return spec.fallback

    # Boundary behaviour: each threshold is inclusive and the lowest cap falls
    # back. Derived from the spec, not a frozen tier list.
    assert got_tiers == [expected_tier(cap) for cap in got_caps]
    # Registry membership: no emitted tier is made up.
    assert set(got_tiers) <= set(ALL_CAP_TIERS)
    # Descending size order: tiers follow the registry's threshold order, not
    # the row order, so an inverted pair fails here.
    rank = {tier: i for i, (_, tier) in enumerate(thresholds)}
    rank[spec.fallback] = len(thresholds)
    assert [rank[tier] for tier in got_tiers] == sorted(rank[tier] for tier in got_tiers)
    # The deliberately weak tier is still exercised by the below-threshold row.
    assert got_tiers[-1] == spec.fallback
    assert got_caps[-1] < thresholds[-1][0]


def test_us_drops_otc_foreign_and_funds(client, mock_tv):
    rows = [
        _us_row("AAPL", "NASDAQ", 2e12),
        _us_row("MSFT", "NYSE", 1e12),
        _us_row("BA", "AMEX", 5e10),
        _us_row("OTCCO", "OTC", 1e10),
        _us_row("LSECO", "LSE", 1e10),
        _us_row("TSECO", "TSE", 1e10),
        _us_row("QQQF", "NASDAQ", 1e10, type_="fund"),
        _us_row("ETFF", "NYSE", 1e10, type_="etf"),
        _us_row("DRCO", "NYSE", 1e10, type_="dr"),
    ]
    mock_tv.return_value = _us_frame(rows)
    out = client.get("/api/market/snapshot?universe=us").json()["rows"]
    assert [r["symbol"] for r in out] == ["AAPL", "MSFT", "BA"]


def test_us_never_inherits_nse_fno_etf_flags(client):
    with patch("api.market_screen.snapshot.scan_frame") as scan, \
            patch("api.market_screen.snapshot.tv_feed_status",
                  return_value={"mode": "streaming"}), \
            patch("api.market_screen.snapshot._FNO_SYMBOLS", {"AAPL"}), \
            patch("api.market_screen.snapshot._ETF_SYMBOLS", {"AAPL"}):
        scan.return_value = _us_frame([_us_row("AAPL", "NASDAQ", 2e12)])
        body = client.get("/api/market/snapshot?universe=us").json()
    row = body["rows"][0]
    assert row["fno"] is False and row["etf"] is False


def test_india_rows_keep_inr_and_have_no_usd_field(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])
    row = client.get("/api/market/snapshot").json()["rows"][0]
    assert row["currency"] == "INR"
    assert "marketCapUsdB" not in row
    assert row["market_cap_cr"] == 199000.0


def test_cache_is_keyed_by_universe(client, mock_tv):
    def scan(market, **kwargs):
        if market == "america":
            return _us_frame([_us_row("AAPL", "NASDAQ", 2e12)])
        return _frame([RELIANCE_ROW])

    mock_tv.side_effect = scan
    india = client.get("/api/market/snapshot").json()
    us = client.get("/api/market/snapshot?universe=us").json()
    assert india["rows"][0]["symbol"] == "RELIANCE"
    assert us["rows"][0]["symbol"] == "AAPL"
    assert mock_tv.call_count == 2

    india_again = client.get("/api/market/snapshot").json()
    us_again = client.get("/api/market/snapshot?universe=us").json()
    assert india_again["cached"] is True and us_again["cached"] is True
    assert mock_tv.call_count == 2  # each universe reused its own cached frame


def test_us_cache_hit_and_force(client, mock_tv):
    mock_tv.return_value = _us_frame([_us_row("AAPL", "NASDAQ", 2e12)])
    first = client.get("/api/market/snapshot?universe=us").json()
    second = client.get("/api/market/snapshot?universe=us").json()
    assert mock_tv.call_count == 1
    assert first["cached"] is False and second["cached"] is True
    third = client.get("/api/market/snapshot?universe=us&force=true").json()
    assert mock_tv.call_count == 2 and third["cached"] is False


def test_us_cold_start_serves_disk_stale_and_refreshes(client, mock_tv):
    _save_stale_snapshot(
        "us", MAX_LIMIT, time() - 120, "2026-01-05T00:00:00+05:30",
        "streaming", [{"symbol": "STALE", "currency": "USD"}],
    )
    key = ("us", MAX_LIMIT)
    with _gated_tv_scan() as (scan, started, release, outcome):
        outcome["rows"] = _us_frame([_us_row("AAPL", "NASDAQ", 2e12)])
        out = build_snapshot("us", MAX_LIMIT)
        assert out["stale"] is True and out["cached"] is False
        assert out["rows"][0]["symbol"] == "STALE"

        assert started.wait(timeout=5)
        assert key in _inflight
        entry = _inflight[key]
        release.set()
        assert entry["event"].wait(timeout=5), "refresh never signalled"

    assert key not in _inflight

    fresh = build_snapshot("us", MAX_LIMIT)
    assert fresh["cached"] is True and fresh["stale"] is False
    assert fresh["rows"][0]["symbol"] == "AAPL"
    assert fresh["rows"][0]["currency"] == "USD"


def test_us_symbols_filter(client, mock_tv):
    mock_tv.return_value = _us_frame([
        _us_row("AAPL", "NASDAQ", 2e12),
        _us_row("MSFT", "NASDAQ", 1e12),
        _us_row("JPM", "NYSE", 5e11),
    ])
    body = client.get("/api/market/snapshot?universe=us&symbols=aapl,jpm").json()
    assert body["universe"] == "us"
    assert [r["symbol"] for r in body["rows"]] == ["AAPL", "JPM"]
    assert body["total"] == 2
    assert body["rows"][0]["currency"] == "USD"
    assert body["rows"][0]["market_cap_cr"] is None



#: The 12 live-offender lines: the first three have no slash in the ticker and
#: are caught by the description token; the rest are caught by the slash.
US_PREFERRED_LINES = [
    ("GOOGN", "NASDAQ", "Alphabet Inc Depositary Shs Repr 1/20th"),
    ("GOOGM", "NASDAQ", "Alphabet Inc Depository Shares Series A"),
    ("METAM", "NASDAQ", "Meta Platforms Inc Cum Conv Pfd"),
    ("JPM/PK", "NYSE", "JPMorgan Chase & Co Pfd Series K"),
    ("JPM/PM", "NYSE", "JPMorgan Chase & Co Pfd Series M"),
    ("JPM/PL", "NYSE", "JPMorgan Chase & Co Pfd Series L"),
    ("JPM/PJ", "NYSE", "JPMorgan Chase & Co Pfd Series J"),
    ("JPM/PD", "NYSE", "JPMorgan Chase & Co Pfd Series D"),
    ("JPM/PC", "NYSE", "JPMorgan Chase & Co Pfd Series C"),
    ("ORCL/PD", "NYSE", "Oracle Corp Pfd Series D"),
    ("BAC/PN", "NYSE", "Bank of America Corp Pfd Series N"),
    ("BML/PL", "NYSE", "Bank of America Corp Pfd Series L"),
]

#: Ordinary class shares that must survive: dots in the ticker and the word
#: "Class" in the description are deliberately absent from the patterns.
US_KEPT_LINES = [
    ("GOOG", "NASDAQ", "Alphabet Inc Class C"),
    ("JPM", "NYSE", "JPMorgan Chase & Co"),
    ("BRK.B", "NYSE", "Berkshire Hathaway Inc Class B"),
    ("BF.B", "NYSE", "Brown-Forman Corp Class B"),
]


def _us_hygiene_row(sym, exchange, description) -> dict:
    return dict(_us_row(sym, exchange, 1.5e12), description=description)


def test_us_drops_preferred_and_depositary_lines(client, mock_tv):
    """All 12 mislabelled lines are dropped; GOOG/JPM/BRK.B/BF.B survive."""
    rows = [_us_hygiene_row(*line) for line in US_PREFERRED_LINES]
    rows += [_us_hygiene_row(*line) for line in US_KEPT_LINES]
    mock_tv.return_value = _us_frame(rows)

    out = client.get("/api/market/snapshot?universe=us").json()["rows"]
    # Brk.B/BF.B lose their dot in tv_name_to_symbol -> BRKB/BFB.
    assert {r["symbol"] for r in out} == {"GOOG", "JPM", "BRKB", "BFB"}
    assert len(out) == len(US_KEPT_LINES)
    assert not any("/" in r["symbol"] for r in out)


def test_us_hygiene_does_not_empty_universe(client, mock_tv):
    """Sanity count: dropping the 12 lines never empties a populated universe."""
    rows = [_us_hygiene_row(*line) for line in US_PREFERRED_LINES]
    rows += [
        dict(_us_row(f"N{i}", "NASDAQ", 1e12), description=f"Normal Co {i}")
        for i in range(20)
    ]
    mock_tv.return_value = _us_frame(rows)

    out = client.get("/api/market/snapshot?universe=us").json()
    assert out["total"] == 20
    assert len(out["rows"]) == 20


@pytest.mark.parametrize(
    "token",
    [
        "Depositary", "Depository", "Pfd", "Preferred Shs",
        "Preferred Shares", "Preferred Stock",
        "Repr 1/", "Cum Conv", "Dep Shs",
    ],
)
def test_us_name_exclusion_tokens_match_case_insensitively(token):
    assert re.search(US_EXCLUDE_NAME_PATTERN, f"Acme {token} Series A", re.I)
    assert re.search(US_EXCLUDE_NAME_PATTERN, f"Acme {token.lower()} Series A", re.I)


@pytest.mark.parametrize(
    "name",
    [
        "BRK.B", "BF.B", "Berkshire Hathaway Inc Class B",
        "Preferred Bank", "PFBC",
    ],
)
def test_us_hygiene_spares_dots_class_and_legit_names(name):
    """A bare 'Preferred' in a company name must not trip the token."""
    assert not re.search(US_EXCLUDE_SYMBOL_PATTERN, name, re.I)
    assert not re.search(US_EXCLUDE_NAME_PATTERN, name, re.I)


def test_us_keeps_preferred_bank_and_drops_preferred_shares(client, mock_tv):
    """Operating company 'Preferred Bank' survives; share instruments do not."""
    rows = [
        _us_hygiene_row("PFBC", "NASDAQ", "Preferred Bank"),
        _us_hygiene_row("JPM", "NYSE", "JPMorgan Chase & Co Preferred Shs Series K"),
        _us_hygiene_row("XYZ", "NYSE", "XYZ Corp Pfd"),
        _us_hygiene_row("GOOGN", "NASDAQ", "Alphabet Inc Depositary Shs"),
    ]
    mock_tv.return_value = _us_frame(rows)

    out = client.get("/api/market/snapshot?universe=us").json()["rows"]
    assert [r["symbol"] for r in out] == ["PFBC"]


#: Observed on the live america frame (2026-11-16): coupon notes, bonds and OP
#: LP units typed ``stock`` with the parent's cap, none carrying an old token.
US_DEBT_AND_OP_LINES = [
    ("SOJD", "NYSE", "Southern Company 4.95 % Notes 2020-30.01.80 Global Series 2020A"),
    ("SOJE", "NYSE", "Southern Co 4.2 % Notes 2020-15.10.60 Global Series 2020C Deferrable"),
    ("XELLL", "NASDAQ", "Xcel Energy Inc. 6.25 % Notes 2025-15.10.85"),
    ("PFH", "NYSE", "Prudential Financial, Inc. 4.125 % Notes 2020-01.09.60 Global"),
    ("PRS", "NYSE", "Prudential Financial, Inc. 5.625 % Bonds 2018-15.08.58"),
    ("KMPB", "NYSE", "Kemper Corp 5.875 % Bonds 2022-15.03.62 Global"),
    ("FISK", "AMEX", "Empire State Realty OP LP Series 250"),
    ("OGCP", "AMEX", "Empire State Realty OP LP Series 60"),
]

#: Issuers whose legal name contains an instrument word but which are common
#: equity; these must survive the extended name pattern.
US_ISSUERS_WITH_INSTRUMENT_WORDS = [
    ("OBAI", "NASDAQ", "Our Bond, Inc."),
    ("CBNT", "NASDAQ", "C-Bond Systems, Inc."),
    ("UNTC", "NASDAQ", "Unit Corporation"),
    ("RTON", "NASDAQ", "Right On Brands Inc"),
    ("FWONA", "NASDAQ", "Liberty Media Corporation Series A"),
    ("UHAL.B", "NYSE", "U-Haul Holding Company Series N Non-Voting"),
    ("ESRT", "NYSE", "Empire State Realty Trust, Inc."),
    ("PFBC", "NASDAQ", "Preferred Bank"),
]


@pytest.mark.parametrize(
    "description", [line[2] for line in US_DEBT_AND_OP_LINES]
    + ["Allstate Corporation Debentures 2013-15.1.53 Subord",
       "Empire State Realty OP, LP Series ES"]
)
def test_us_name_exclusion_debt_and_op_tokens_match(description):
    assert re.search(US_EXCLUDE_NAME_PATTERN, description, re.I)
    assert re.search(US_EXCLUDE_NAME_PATTERN, description.lower(), re.I)


@pytest.mark.parametrize(
    "name", [line[2] for line in US_ISSUERS_WITH_INSTRUMENT_WORDS]
    + ["BRK.B", "BF.B", "MKC.V", "Berkshire Hathaway Inc Class B"]
)
def test_us_hygiene_spares_issuers_with_instrument_words(name):
    assert not re.search(US_EXCLUDE_SYMBOL_PATTERN, name, re.I)
    assert not re.search(US_EXCLUDE_NAME_PATTERN, name, re.I)


def test_us_drops_debt_and_op_lines_keeps_issuers(client, mock_tv):
    """Integration: the new tokens drop debt/OP units, not common issuers."""
    rows = [_us_hygiene_row(*line) for line in US_DEBT_AND_OP_LINES]
    rows += [_us_hygiene_row(*line) for line in US_ISSUERS_WITH_INSTRUMENT_WORDS]
    rows += [_us_hygiene_row("BRK.B", "NYSE", "Berkshire Hathaway Inc Class B")]
    mock_tv.return_value = _us_frame(rows)

    out = client.get("/api/market/snapshot?universe=us").json()["rows"]
    # tv_name_to_symbol strips the dot from BRK.B -> BRKB.
    assert {r["symbol"] for r in out} == {
        "OBAI", "CBNT", "UNTC", "RTON", "FWONA", "UHALB", "ESRT", "PFBC", "BRKB",
    }
    assert not any(re.search(US_EXCLUDE_NAME_PATTERN, r["name"] or "", re.I) for r in out)


def test_india_unaffected_by_us_hygiene_patterns(client, mock_tv):
    """The depositary/name patterns live only on the US descriptor."""
    row = dict(
        RELIANCE_ROW,
        name="NSE:RELIANCE",
        description="Reliance Industries Depositary Shs Pfd",
    )
    mock_tv.return_value = _frame([row])

    out = client.get("/api/market/snapshot").json()["rows"]
    assert [r["symbol"] for r in out] == ["RELIANCE"]



def test_us_small_limit_fetches_full_frame_then_hygienizes(client, mock_tv):
    """Hygiene runs on the full frame, then the response is capped.

    Regression: scanning ``limit=5`` and hygienizing that truncated frame let
    leading OTC/preferred rows under-fill the response even though valid
    NASDAQ names sat just below the cutoff.
    """
    bad = [
        _us_row("OTCCO", "OTC", 9e12),
        _us_row("LSECO", "LSE", 8e12),
        _us_hygiene_row("JPM/PK", "NYSE", "JPMorgan Chase & Co Pfd Series K"),
        _us_row("QQQF", "NASDAQ", 6e12, type_="fund"),
    ]
    good = [_us_row(f"GOOD{i}", "NASDAQ", (5 - i) * 1e12) for i in range(10)]
    mock_tv.return_value = _us_frame(bad + good)

    body = client.get("/api/market/snapshot?universe=us&limit=5").json()
    assert [r["symbol"] for r in body["rows"]] == [f"GOOD{i}" for i in range(5)]
    assert body["total"] == 5
    # Whole window scanned; hygiene + cap happen afterwards.
    assert mock_tv.call_args.kwargs["limit"] == MAX_LIMIT


def test_india_small_limit_scans_smallest_ladder_rung(client, mock_tv):
    """India has no local hygiene: a small cap scans the smallest rung, not 4000."""
    rows = [dict(RELIANCE_ROW, name=f"NSE:SYM{i:02d}") for i in range(20)]
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])
    body = client.get("/api/market/snapshot?limit=5").json()
    assert [r["symbol"] for r in body["rows"]] == [f"SYM{i:02d}" for i in range(5)]
    assert body["total"] == 5
    assert mock_tv.call_args.kwargs["limit"] == 50


def test_us_two_limits_share_one_full_scan(client, mock_tv):
    """Two requested limits for one hygiene universe = one TV scan.

    The cache is keyed by the fetch window (MAX_LIMIT for US) and sliced per
    request, so differing caps cannot multiply full scans.
    """
    rows = [_us_row(f"GOOD{i}", "NASDAQ", (20 - i) * 1e12) for i in range(20)]
    mock_tv.return_value = _us_frame(rows)

    five = client.get("/api/market/snapshot?universe=us&limit=5").json()
    ten = client.get("/api/market/snapshot?universe=us&limit=10").json()

    assert mock_tv.call_count == 1
    assert [r["symbol"] for r in five["rows"]] == [f"GOOD{i}" for i in range(5)]
    assert [r["symbol"] for r in ten["rows"]] == [f"GOOD{i}" for i in range(10)]
    assert five["total"] == 5 and ten["total"] == 10
    assert five["cached"] is False and ten["cached"] is True


def test_us_symbols_filter_with_small_limit_filters_before_cap(client, mock_tv):
    """symbols stays a response transform: filter the full frame, then cap."""
    rows = [_us_row(f"GOOD{i}", "NASDAQ", (20 - i) * 1e12) for i in range(20)]
    mock_tv.return_value = _us_frame(rows)

    body = client.get(
        "/api/market/snapshot?universe=us&symbols=GOOD0,GOOD7,GOOD19&limit=2"
    ).json()
    assert [r["symbol"] for r in body["rows"]] == ["GOOD0", "GOOD7"]
    assert body["total"] == 3  # matched before the cap
    assert mock_tv.call_args.kwargs["limit"] == MAX_LIMIT



def _india_rows(n: int) -> list[dict]:
    return [dict(RELIANCE_ROW, name=f"NSE:SYM{i:04d}") for i in range(n)]


def test_fetch_limit_ladder_is_small_sorted_and_covers_max():
    ladder = FETCH_LIMIT_LADDER
    assert list(ladder) == sorted(ladder)
    assert ladder[0] > 0
    assert ladder[-1] == MAX_LIMIT
    assert len(ladder) <= 10  # bounded set of rungs, not one per client limit


@pytest.mark.parametrize(
    ("universe", "limit", "expected"),
    [
        ("all_equity", 1, 50),
        ("all_equity", 12, 50),
        ("all_equity", 50, 50),
        ("all_equity", 51, 100),
        ("all_equity", 100, 100),
        ("all_equity", 101, 250),
        ("all_equity", 250, 250),
        ("all_equity", 251, 500),
        ("all_equity", 500, 500),
        ("all_equity", 501, 1000),
        ("all_equity", 1000, 1000),
        ("all_equity", 1001, 2000),
        ("all_equity", 2000, 2000),
        ("all_equity", 2001, MAX_LIMIT),
        ("all_equity", MAX_LIMIT, MAX_LIMIT),
        ("us", 1, MAX_LIMIT),   # hygiene universe: unchanged full-frame path
        ("us", 12, MAX_LIMIT),
        ("us", MAX_LIMIT, MAX_LIMIT),
    ],
)
def test_scan_window_buckets(universe, limit, expected):
    assert snapshot_mod._scan_window(universe, limit) == expected


@pytest.mark.parametrize(
    ("limit", "expected_rung"),
    [(1, 50), (12, 50), (300, 500), (4000, MAX_LIMIT)],
)
def test_india_fetch_limit_maps_to_ladder_rung(client, mock_tv, limit, expected_rung):
    """Cap is ceiling-mapped to a rung; the response keeps the exact cap."""
    rows = _india_rows(4000)
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    body = client.get(f"/api/market/snapshot?limit={limit}").json()

    assert mock_tv.call_args.kwargs["limit"] == expected_rung
    assert len(body["rows"]) == limit
    assert body["total"] == limit
    assert ("all_equity", expected_rung) in _cache


def test_india_two_limits_same_rung_share_one_scan(client, mock_tv):
    """limit=12 and limit=50 both map to the 50 rung: one scan, two caps."""
    rows = _india_rows(60)
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    twelve = client.get("/api/market/snapshot?limit=12").json()
    fifty = client.get("/api/market/snapshot?limit=50").json()

    assert mock_tv.call_count == 1
    assert [kw["limit"] for _, kw in mock_tv.call_args_list] == [50]
    assert len(twelve["rows"]) == 12 and twelve["total"] == 12
    assert len(fifty["rows"]) == 50 and fifty["total"] == 50
    assert twelve["cached"] is False and fifty["cached"] is True
    assert list(_cache) == [("all_equity", 50)]


def test_india_different_rungs_scan_twice(client, mock_tv):
    """limit=12 (50 rung) and limit=300 (500 rung) are distinct scans/entries."""
    rows = _india_rows(500)
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    small = client.get("/api/market/snapshot?limit=12").json()
    large = client.get("/api/market/snapshot?limit=300").json()

    assert mock_tv.call_count == 2
    assert [kw["limit"] for _, kw in mock_tv.call_args_list] == [50, 500]
    assert len(small["rows"]) == 12 and small["total"] == 12
    assert len(large["rows"]) == 300 and large["total"] == 300
    assert set(_cache) == {("all_equity", 50), ("all_equity", 500)}


def test_india_symbols_filter_uses_full_window_bucket(client, mock_tv):
    """symbols sees the full 4000-row window, not the small response cap."""
    rows = _india_rows(60) + [dict(RELIANCE_ROW, name="NSE:KAYNES")]
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    body = client.get("/api/market/snapshot?limit=12&symbols=KAYNES").json()

    assert [r["symbol"] for r in body["rows"]] == ["KAYNES"]
    assert body["total"] == 1
    assert mock_tv.call_args.kwargs["limit"] == MAX_LIMIT


class TestCacheBound:
    def test_inserting_more_than_cap_evicts_oldest(self):
        with snapshot_mod._cache_lock:
            snapshot_mod._cache.clear()
        try:
            for i in range(40):
                snapshot_mod._cache[("all_equity", i)] = {"rows": [i]}

            assert len(snapshot_mod._cache) == snapshot_mod.MAX_CACHE_ENTRIES
            assert ("all_equity", 0) not in snapshot_mod._cache
            assert ("all_equity", 39) in snapshot_mod._cache
            assert snapshot_mod._cache[("all_equity", 39)]["rows"] == [39]
        finally:
            with snapshot_mod._cache_lock:
                snapshot_mod._cache.clear()

    def test_touched_entry_is_not_the_one_evicted(self):
        with snapshot_mod._cache_lock:
            snapshot_mod._cache.clear()
        try:
            for i in range(snapshot_mod.MAX_CACHE_ENTRIES):
                snapshot_mod._cache[("all_equity", i)] = {"rows": [i]}

            snapshot_mod._cache.get(("all_equity", 0))  # make it newest
            snapshot_mod._cache[("all_equity", 999)] = {"rows": [999]}

            assert ("all_equity", 0) in snapshot_mod._cache
            assert ("all_equity", 1) not in snapshot_mod._cache
            assert len(snapshot_mod._cache) == snapshot_mod.MAX_CACHE_ENTRIES
        finally:
            with snapshot_mod._cache_lock:
                snapshot_mod._cache.clear()


def test_shape_rows_converts_pandas_nan_text_to_null():
    from api.market_screen.snapshot import _shape_rows

    rows = _shape_rows(
        [
            {
                "name": "NSE:TEST",
                "description": float("nan"),
                "sector": float("nan"),
                "exchange": "NSE",
            }
        ],
        universe="all_equity",
    )

    assert rows[0]["symbol"] == "TEST"
    assert rows[0]["name"] is None
    assert rows[0]["sector"] is None
    assert rows[0]["exchange"] == "NSE"


def test_shape_rows_logoid_normalized_for_stdlib_json():
    """Missing/NaN/non-string logoid -> None; valid slug byte-identical.

    Regression: the raw pass-through leaked pandas NaN, which orjson maps
    to null but stdlib json emits as bare ``NaN`` (invalid JSON).
    """
    rows = [
        dict(RELIANCE_ROW, name="NSE:NOLOGO"),
        dict(RELIANCE_ROW, name="NSE:NANLOGO", logoid=float("nan")),
        dict(RELIANCE_ROW, name="NSE:NUMLOGO", logoid=12345),
        dict(RELIANCE_ROW, name="NSE:LOGO", logoid="reliance-industries"),
    ]
    shaped = {r["symbol"]: r for r in snapshot_mod._shape_rows(rows, universe="all_equity")}
    assert shaped["NOLOGO"]["logoid"] is None
    assert shaped["NANLOGO"]["logoid"] is None
    assert shaped["NUMLOGO"]["logoid"] is None
    assert shaped["LOGO"]["logoid"] == "reliance-industries"
    for row in shaped.values():  # must not raise / emit bare NaN
        assert "NaN" not in json.dumps(row, allow_nan=False)


def test_build_snapshot_warms_symbol_logoids_on_fresh_frame(client, mock_tv, monkeypatch):
    calls: list[list[tuple[str, str]]] = []

    def fake_warm(pairs, db=None):
        calls.append(list(pairs))
        return len(pairs)

    monkeypatch.setattr(snapshot_mod, "warm_symbol_logoids", fake_warm)
    mock_tv.return_value = _frame([
        dict(RELIANCE_ROW, name="NSE:RELIANCE",
             logoid="reliance-industrial-infrastructure"),
        dict(RELIANCE_ROW, name="NSE:TCS", logoid="tcs"),
        dict(RELIANCE_ROW, name="NSE:NOLOGO"),
    ])

    body = client.get("/api/market/snapshot").json()
    assert [row["symbol"] for row in body["rows"]] == ["RELIANCE", "TCS", "NOLOGO"]
    assert calls == [[
        ("RELIANCE", "reliance-industrial-infrastructure"),
        ("TCS", "tcs"),
    ]]

    # Warm cache hit: no fresh frame is built, so warming must not fire again.
    body2 = client.get("/api/market/snapshot").json()
    assert body2["cached"] is True
    assert calls == [[
        ("RELIANCE", "reliance-industrial-infrastructure"),
        ("TCS", "tcs"),
    ]]


def test_build_snapshot_survives_warm_failure(client, mock_tv, monkeypatch):
    def boom(pairs, db=None):
        raise RuntimeError("warm boom")

    monkeypatch.setattr(snapshot_mod, "warm_symbol_logoids", boom)
    mock_tv.return_value = _frame([
        dict(RELIANCE_ROW, name="NSE:RELIANCE", logoid="reliance-industries"),
    ])

    resp = client.get("/api/market/snapshot")
    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert row["symbol"] == "RELIANCE"
    assert row["logoid"] == "reliance-industries"


# --------------------------------------------------------------------------- #
# Snapshot filters, facets and aggregates (lane18/lane27)
# --------------------------------------------------------------------------- #


def test_shape_rows_sma_flags_and_count():
    rows = [
        dict(RELIANCE_ROW, name="NSE:ABOVE", close=100.0,
             SMA20=90.0, SMA50=110.0, SMA200=None),
        dict(RELIANCE_ROW, name="NSE:FLAT", close=100.0,
             SMA20=100.0, SMA50=100.0, SMA200=100.0),
        dict(RELIANCE_ROW, name="NSE:MISS", close=None,
             SMA20=90.0, SMA50=90.0, SMA200=90.0),
    ]
    shaped = {r["symbol"]: r for r in snapshot_mod._shape_rows(rows, universe="all_equity")}
    above = shaped["ABOVE"]
    assert (above["above_sma20"], above["above_sma50"], above["above_sma200"]) == (True, False, None)
    assert above["sma_count"] == 1
    flat = shaped["FLAT"]  # strict >: close == sma is not above
    assert (flat["above_sma20"], flat["above_sma50"], flat["above_sma200"]) == (False, False, False)
    assert flat["sma_count"] == 0
    miss = shaped["MISS"]
    assert (miss["above_sma20"], miss["above_sma50"], miss["above_sma200"]) == (None, None, None)
    assert miss["sma_count"] == 0


def _filter_raw_rows():
    aaa = dict(
        RELIANCE_ROW, name="NSE:AAA", description="Alpha Energy", sector="Energy",
        close=100.0, change=2.0, market_cap_basic=1e11, RSI=70.0,
        relative_volume_10d_calc=3.0, gap=4.0, high=110.0, low=100.0, ATR=10.0,
        volume=100000.0, **{"Value.Traded": 50000.0},
        price_earnings_ttm=10.0, price_sales_ratio=2.0, price_book_fq=1.5,
        return_on_equity=20.0, dividend_yield_recent=1.2, free_cash_flow_ttm=5e9,
        debt_to_equity_fq=0.4, total_revenue_yoy_growth_ttm=10.0,
        earnings_per_share_diluted_yoy_growth_ttm=12.0,
        price_52_week_high=200.0, price_52_week_low=50.0,
    )
    bbb = dict(
        RELIANCE_ROW, name="NSE:BBB", description="Beta Tech", sector="Technology",
        close=300.0, change=-3.0, market_cap_basic=2e12, RSI=40.0,
        relative_volume_10d_calc=0.5, gap=-2.0, high=310.0, low=290.0, ATR=10.0,
        volume=5000.0, **{"Value.Traded": 1000.0},
        price_earnings_ttm=30.0, price_sales_ratio=5.0, price_book_fq=3.0,
        return_on_equity=5.0, dividend_yield_recent=0.2, free_cash_flow_ttm=1e9,
        debt_to_equity_fq=1.2, total_revenue_yoy_growth_ttm=-5.0,
        earnings_per_share_diluted_yoy_growth_ttm=-2.0,
        price_52_week_high=320.0, price_52_week_low=100.0,
    )
    ccc = dict(
        RELIANCE_ROW, name="NSE:CCC", description="Gamma Tech", sector="Technology",
        close=150.0, change=0.5, market_cap_basic=1e10, RSI=45.0,
        relative_volume_10d_calc=1.5, gap=1.0, high=160.0, low=140.0, ATR=10.0,
        volume=50000.0, **{"Value.Traded": 20000.0},
        price_earnings_ttm=None, price_sales_ratio=4.0, price_book_fq=2.5,
        return_on_equity=8.0, dividend_yield_recent=0.5, free_cash_flow_ttm=1e8,
        debt_to_equity_fq=0.3, total_revenue_yoy_growth_ttm=3.0,
        earnings_per_share_diluted_yoy_growth_ttm=4.0,
        price_52_week_high=160.0, price_52_week_low=100.0,
    )
    ddd = dict(
        RELIANCE_ROW, name="NSE:DDD", description="Delta Missing", sector="Technology",
        close=None, change=-99.0, market_cap_basic=None, RSI=None,
        relative_volume_10d_calc=None, gap=None, high=None, low=None, ATR=None,
        volume=None, **{"Value.Traded": None},
        price_earnings_ttm=None, price_sales_ratio=None, price_book_fq=None,
        return_on_equity=None, dividend_yield_recent=None,
        free_cash_flow_ttm=None, debt_to_equity_fq=None,
        total_revenue_yoy_growth_ttm=None,
        earnings_per_share_diluted_yoy_growth_ttm=None,
        price_52_week_high=None, price_52_week_low=None,
    )
    return [aaa, bbb, ccc, ddd]


def test_snapshot_filters_bounded_gates_fail_closed(client, mock_tv):
    mock_tv.return_value = _frame(_filter_raw_rows())
    cases = [
        ("price_min=50&price_max=200", ["AAA", "CCC"]),
        ("change_min=0", ["AAA", "CCC"]),
        ("mcap_min=15000", ["BBB"]),  # INR crore: BBB = 200000 Cr
        ("mcap_max=5000", ["CCC"]),
        ("rsi_min=50&rsi_max=80", ["AAA"]),
        ("relvol_min=2", ["AAA"]),
        ("relvol_max=1", ["BBB"]),
        ("gap_min=0", ["AAA", "CCC"]),
        ("gap_max=0", ["BBB"]),
        ("range_vs_atr_min=1.5", ["BBB", "CCC"]),
        ("volume_min=10000", ["AAA", "CCC"]),
        ("value_traded_min=10000", ["AAA", "CCC"]),
        ("pe_max=15", ["AAA"]),  # CCC/DDD missing P/E fail closed
        ("ps_max=3", ["AAA"]),
        ("pb_max=2", ["AAA"]),
        ("roe_min=10", ["AAA"]),
        ("div_yield_min=1", ["AAA"]),
        ("fcf_yield_min=0.02", ["AAA"]),  # shipped ratio: AAA 0.05, CCC 0.01
        ("debt_to_equity_max=0.5", ["AAA", "CCC"]),
        ("rev_yoy_min=0", ["AAA", "CCC"]),
        ("eps_yoy_min=0", ["AAA", "CCC"]),
        ("to_52w_high_min=-10", ["BBB", "CCC"]),
        ("to_52w_high_max=-20", ["AAA"]),
        ("from_52w_low_min=150", ["BBB"]),
        ("from_52w_low_max=75", ["CCC"]),
    ]
    for query, expected in cases:
        body = client.get(f"/api/market/snapshot?{query}").json()
        symbols = [r["symbol"] for r in body["rows"]]
        assert symbols == expected, query
        assert body["total"] == len(expected), query
        assert body["total_before_filter"] == 4, query


def test_snapshot_fcf_yield_ratio_and_filter(client, mock_tv):
    """Shipped fcf_yield is the ratio fcf/mcap with _fcf_yield_from guards.

    Zero FCF is a true 0.0 reading (passes fcf_yield_min=0, no dash);
    missing FCF or mcap<=0 is None and fails closed; negative FCF keeps
    its negative ratio.
    """
    aaa, _bbb, ccc, _ddd = _filter_raw_rows()
    rows = [
        aaa,  # 5e9 / 1e11 = 0.05
        ccc,  # 1e8 / 1e10 = 0.01
        dict(RELIANCE_ROW, name="NSE:ZERO", free_cash_flow_ttm=0.0,
             market_cap_basic=1e11),
        dict(RELIANCE_ROW, name="NSE:NEGFCF", free_cash_flow_ttm=-1e9,
             market_cap_basic=1e11),
        dict(RELIANCE_ROW, name="NSE:NOFCF", free_cash_flow_ttm=None,
             market_cap_basic=1e11),
        dict(RELIANCE_ROW, name="NSE:NEGMCAP", free_cash_flow_ttm=1e9,
             market_cap_basic=-1e11),
        dict(RELIANCE_ROW, name="NSE:NOMCAP", free_cash_flow_ttm=1e9,
             market_cap_basic=None),
    ]
    mock_tv.return_value = _frame(rows)

    body = client.get("/api/market/snapshot").json()
    by_symbol = {r["symbol"]: r for r in body["rows"]}
    assert by_symbol["AAA"]["fcf_yield"] == pytest.approx(0.05)
    assert by_symbol["CCC"]["fcf_yield"] == pytest.approx(0.01)
    assert by_symbol["ZERO"]["fcf_yield"] == 0.0
    assert by_symbol["NEGFCF"]["fcf_yield"] == pytest.approx(-0.01)
    assert by_symbol["NOFCF"]["fcf_yield"] is None
    assert by_symbol["NEGMCAP"]["fcf_yield"] is None
    assert by_symbol["NOMCAP"]["fcf_yield"] is None

    filtered = client.get("/api/market/snapshot?fcf_yield_min=0.02").json()
    assert [r["symbol"] for r in filtered["rows"]] == ["AAA"]

    # Zero passes an inclusive 0 bound; None/negative fail closed below 0.
    zero_bound = client.get("/api/market/snapshot?fcf_yield_min=0").json()
    assert [r["symbol"] for r in zero_bound["rows"]] == ["AAA", "CCC", "ZERO"]


def test_snapshot_fcf_yield_min_inclusive_at_nonzero_bound(client, mock_tv):
    """fcf_yield_min is inclusive at a non-zero bound (>=, not >).

    The exact-bound row ships fcf/mcap == float("0.02") bit-for-bit:
    2e9 / 1e11 has real quotient 0.02, so its correctly-rounded IEEE754
    division equals float("0.02") (the same construction the backend
    uses and FastAPI parses the query bound with). A > gate would drop
    ATBOUND; a >= gate keeps it while 0.0199 and None fail closed.
    """
    assert 2e9 / 1e11 == float("0.02")
    assert 1.99e9 / 1e11 == float("0.0199")
    assert 1.99e9 / 1e11 < float("0.02")

    rows = [
        dict(RELIANCE_ROW, name="NSE:ATBOUND", free_cash_flow_ttm=2e9,
             market_cap_basic=1e11),  # 2e9 / 1e11 == 0.02 exactly
        dict(RELIANCE_ROW, name="NSE:BELOW", free_cash_flow_ttm=1.99e9,
             market_cap_basic=1e11),  # 1.99e9 / 1e11 == 0.0199
        dict(RELIANCE_ROW, name="NSE:NOFCF", free_cash_flow_ttm=None,
             market_cap_basic=1e11),
    ]
    mock_tv.return_value = _frame(rows)

    body = client.get("/api/market/snapshot").json()
    by_symbol = {r["symbol"]: r for r in body["rows"]}
    assert by_symbol["ATBOUND"]["fcf_yield"] == float("0.02")  # exact, not approx
    assert by_symbol["BELOW"]["fcf_yield"] == float("0.0199")
    assert by_symbol["BELOW"]["fcf_yield"] < float("0.02")
    assert by_symbol["NOFCF"]["fcf_yield"] is None

    filtered = client.get("/api/market/snapshot?fcf_yield_min=0.02").json()
    assert [r["symbol"] for r in filtered["rows"]] == ["ATBOUND"]
    assert filtered["total"] == 1
    assert filtered["total_before_filter"] == 3


def test_snapshot_pct_gates(client, mock_tv):
    rows = [
        _peer_row(f"P{i}", "Energy", price_earnings_ttm=10.0 * (i + 1),
                  return_on_equity=10.0 * (i + 1),
                  debt_to_equity_fq=0.1 * (i + 1))
        for i in range(8)
    ]
    mock_tv.return_value = _frame(rows)
    body = client.get("/api/market/snapshot?pe_pct_max=0.25").json()
    assert [r["symbol"] for r in body["rows"]] == ["P0", "P1"]
    body = client.get("/api/market/snapshot?roe_pct_min=0.8").json()
    assert [r["symbol"] for r in body["rows"]] == ["P6", "P7"]
    body = client.get("/api/market/snapshot?de_pct_max=0.25").json()
    assert [r["symbol"] for r in body["rows"]] == ["P0", "P1"]


def test_snapshot_off_52w_high_pct_gate(client, mock_tv):
    # Closest to its high (smallest high) ranks highest on pct_off_52w_high.
    rows = [
        _peer_row(f"P{i}", "Energy", close=100.0,
                  price_52_week_high=100.0 + 10.0 * i)
        for i in range(8)
    ]
    mock_tv.return_value = _frame(rows)
    body = client.get("/api/market/snapshot?off_52w_high_pct_min=0.8").json()
    assert [r["symbol"] for r in body["rows"]] == ["P0", "P1"]


def test_snapshot_pct_gate_skipped_when_avail_false(client, mock_tv):
    rows = [
        _peer_row(f"T{i}", "Technology",
                  price_sales_ratio=2.0 if i == 0 else None)
        for i in range(8)
    ]
    mock_tv.return_value = _frame(rows)
    body = client.get("/api/market/snapshot?ps_pct_max=0.1").json()
    assert [r["symbol"] for r in body["rows"]] == [f"T{i}" for i in range(8)]


def test_snapshot_pct_gate_missing_rank_fails_when_avail_true(client, mock_tv):
    rows = [
        _peer_row(f"P{i}", "Energy",
                  price_earnings_ttm=None if i == 7 else 10.0 * (i + 1))
        for i in range(8)
    ]
    mock_tv.return_value = _frame(rows)
    body = client.get("/api/market/snapshot?pe_pct_max=1").json()
    assert [r["symbol"] for r in body["rows"]] == [f"P{i}" for i in range(7)]


def test_snapshot_sma_fno_sector_cap_and_search_filters(client, mock_tv, monkeypatch):
    monkeypatch.setattr(snapshot_mod, "_FNO_SYMBOLS", frozenset({"RELIANCE"}))
    rows = [
        RELIANCE_ROW,
        dict(RELIANCE_ROW, name="NSE:TCS", description="Tata Consultancy",
             sector="Technology", close=100.0, SMA20=90.0, SMA50=110.0,
             SMA200=120.0, market_cap_basic=1e11),
        dict(RELIANCE_ROW, name="NSE:INFY", description="Infosys",
             sector="Technology", close=100.0, SMA20=100.0, SMA50=100.0,
             SMA200=100.0, market_cap_basic=None),
    ]
    mock_tv.return_value = _frame(rows)
    cases = [
        ("above_sma200=true", ["RELIANCE"]),
        ("above_sma20=true", ["RELIANCE", "TCS"]),
        ("above_sma20=true&above_sma50=true", ["RELIANCE"]),
        ("fno_only=true", ["RELIANCE"]),
        ("sectors=Technology", ["TCS", "INFY"]),
        ("sectors=Energy,Technology", ["RELIANCE", "TCS", "INFY"]),
        ("cap_tiers=LARGE", ["RELIANCE", "TCS"]),
        ("cap_tiers=micro", ["INFY"]),
        ("q=reliance", ["RELIANCE"]),
        ("q=TECH", ["TCS", "INFY"]),
        ("q=infosys", ["INFY"]),
    ]
    for query, expected in cases:
        body = client.get(f"/api/market/snapshot?{query}").json()
        assert [r["symbol"] for r in body["rows"]] == expected, query


def test_snapshot_facets_are_pre_filter(client, mock_tv, monkeypatch):
    monkeypatch.setattr(snapshot_mod, "_ETF_SYMBOLS", frozenset({"GOLDBEES"}))
    rows = [
        RELIANCE_ROW,
        dict(RELIANCE_ROW, name="NSE:TCS", sector="Technology",
             market_cap_basic=1.4e12),
        GOLDBEES_ROW,
        dict(RELIANCE_ROW, name="NSE:INFY", sector=None, market_cap_basic=None),
    ]
    mock_tv.return_value = _frame(rows)

    body = client.get("/api/market/snapshot").json()
    assert body["total_before_filter"] == 4
    assert body["sectors"] == ["Energy", "Technology"]
    assert body["cap_tier_counts"] == {"etf": 1, "large": 2, "micro": 1}

    filtered = client.get("/api/market/snapshot?sectors=Energy").json()
    assert [r["symbol"] for r in filtered["rows"]] == ["RELIANCE", "GOLDBEES"]
    assert filtered["total"] == 2
    assert filtered["total_before_filter"] == 4
    assert filtered["sectors"] == ["Energy", "Technology"]
    assert filtered["cap_tier_counts"] == {"etf": 1, "large": 2, "micro": 1}

    limited = client.get("/api/market/snapshot?limit=2").json()
    assert len(limited["rows"]) == 2
    assert limited["total_before_filter"] == 4


def test_snapshot_mcap_filter_uses_usd_billions_for_us(client, mock_tv):
    mock_tv.return_value = _us_frame([
        _us_row("MSFT", "NASDAQ", 3_000_000_000_000),
        _us_row("BA", "NYSE", 5_000_000_000),
        _us_row("TINY", "NASDAQ", 100_000_000),
    ])
    body = client.get("/api/market/snapshot?universe=us&mcap_min=100").json()
    assert [r["symbol"] for r in body["rows"]] == ["MSFT"]
    body = client.get("/api/market/snapshot?universe=us&mcap_max=10").json()
    assert [r["symbol"] for r in body["rows"]] == ["BA", "TINY"]


def test_snapshot_filter_applies_before_limit(client, mock_tv):
    rows = [dict(RELIANCE_ROW, name=f"NSE:SYM{i:02d}", close=100.0) for i in range(40)]
    rows.append(dict(RELIANCE_ROW, name="NSE:KAYNES", close=9999.0))
    mock_tv.side_effect = lambda *a, **kw: _frame(rows[: kw["limit"]])

    body = client.get("/api/market/snapshot?limit=2&price_min=5000").json()
    assert [r["symbol"] for r in body["rows"]] == ["KAYNES"]
    assert body["total"] == 1
    assert body["total_before_filter"] == 41
    assert mock_tv.call_args.kwargs["limit"] == MAX_LIMIT


def _agg_raw_rows():
    def row(symbol, sector, **overrides):
        base = dict(
            RELIANCE_ROW, name=f"NSE:{symbol}", description=symbol, sector=sector,
            SMA20=1.0, SMA50=1.0, SMA200=1.0,
        )
        base.update(overrides)
        return base

    return [
        row("E1", "Energy", close=100.0, change=-4.0, high=100.0, low=90.0, **{"Perf.W": -2.0, "Perf.1M": -6.0},
            price_52_week_high=100.0, price_52_week_low=50.0,
            **{"Value.Traded": 1000.0}, volume=10.0, average_volume_10d_calc=10.0,
            market_cap_basic=3e11),
        row("E2", "Energy", close=90.0, change=-2.0, high=95.0, low=85.0, **{"Perf.W": 0.0, "Perf.1M": -2.0},
            price_52_week_high=100.0, price_52_week_low=50.0,
            **{"Value.Traded": 2000.0}, volume=5.0, average_volume_10d_calc=10.0,
            market_cap_basic=2e11),
        row("E3", "Energy", close=80.0, change=0.0, high=90.0, low=80.0, **{"Perf.W": 2.0, "Perf.1M": 0.0},
            price_52_week_high=100.0, price_52_week_low=76.0,
            **{"Value.Traded": None}, volume=50.0, average_volume_10d_calc=10.0,
            market_cap_basic=1e11),
        row("T1", "Technology", close=200.0, change=2.0, high=210.0, low=190.0, **{"Perf.W": 4.0, "Perf.1M": 3.0},
            price_52_week_high=400.0, price_52_week_low=100.0,
            **{"Value.Traded": 3000.0}, volume=20.0, average_volume_10d_calc=10.0,
            market_cap_basic=4e11),
        row("T2", "Technology", close=200.0, change=100.0, high=210.0, low=190.0, **{"Perf.W": 10.0, "Perf.1M": 20.0},
            price_52_week_high=400.0, price_52_week_low=100.0,
            **{"Value.Traded": None}, volume=0.0, average_volume_10d_calc=10.0,
            market_cap_basic=5e11),
    ]


def test_snapshot_aggregates_over_pre_gate_frame(client, mock_tv):
    mock_tv.return_value = _frame(_agg_raw_rows())
    body = client.get("/api/market/snapshot").json()
    agg = body["aggregates"]
    assert set(agg) == {"color_domains", "sector_period", "sector_flow",
                        "sector_52w", "breadth"}
    assert set(agg["color_domains"]) == {
        "change_pct", "relative_volume", "rsi", "pos_52w", "market_cap",
        "adx", "perf_w", "perf_1m", "pe_ratio", "pb_ratio", "roe",
        "dividend_yield",
    }
    # changes [-4,-2,0,2,100]: median 0, MAD-spread 1.4826*2, half 11.8608.
    change_domain = agg["color_domains"]["change_pct"]
    assert change_domain["min"] == -4.0
    assert change_domain["max"] == pytest.approx(11.8608)
    assert change_domain["clamped_low"] is False
    assert change_domain["clamped_high"] is True
    perf_domain = agg["color_domains"]["perf_w"]
    assert (perf_domain["min"], perf_domain["max"]) == (-2.0, 10.0)
    assert perf_domain["clamped_low"] is False and perf_domain["clamped_high"] is False

    period = agg["sector_period"]
    assert period["extent"] == 51.0
    assert [r["sector"] for r in period["rows"]] == ["Technology", "Energy"]
    tech, energy = period["rows"]
    assert tech["n"] == 2
    assert [(c["period"], c["median"], c["n"]) for c in tech["cells"]] == [
        ("1D", 51.0, 2), ("1W", 7.0, 2), ("1M", 11.5, 2),
    ]
    assert [(c["period"], c["median"], c["n"]) for c in energy["cells"]] == [
        ("1D", -2.0, 3), ("1W", 0.0, 3), ("1M", -2.0, 3),
    ]

    flow = {g["sector"]: g for g in agg["sector_flow"]}
    assert [g["sector"] for g in agg["sector_flow"]] == ["Energy", "Technology"]
    assert flow["Energy"]["turnover"] == 7000.0  # 1000+2000+50*80 fallback
    assert flow["Energy"]["signed_turnover"] == -3000.0
    # Zero-change E3 fallback (4000) is in turnover but in neither leg.
    assert flow["Energy"]["positive_turnover"] == 0.0
    assert flow["Energy"]["negative_turnover"] == 3000.0
    assert flow["Energy"]["missing_turnover"] == 0
    assert flow["Technology"]["signed_turnover"] == 3000.0
    assert flow["Technology"]["positive_turnover"] == 3000.0
    assert flow["Technology"]["negative_turnover"] == 0.0
    # FE sectorFlowFromAggregates reads median_change only (no `change` key).
    assert flow["Energy"]["median_change"] == -2.0
    assert flow["Technology"]["median_change"] == 51.0
    assert "change" not in flow["Energy"]

    s52 = {g["sector"]: g for g in agg["sector_52w"]}
    assert s52["Energy"]["n"] == 3
    assert s52["Energy"]["near_high_pct"] == pytest.approx(100 / 3)
    assert s52["Energy"]["near_low_pct"] == pytest.approx(100 / 3)
    assert s52["Energy"]["median_change"] == -2.0
    assert s52["Technology"]["near_high_pct"] == 0.0

    breadth = agg["breadth"]
    assert breadth["total"] == 5 and breadth["loaded_rows"] == 5
    assert breadth["etfs_excluded"] == 0
    assert (breadth["advances"], breadth["declines"], breadth["unchanged"]) == (2, 2, 1)
    assert breadth["avg_change"] == 19.2
    assert breadth["median_change"] == 0.0
    assert breadth["new_highs"] == 1 and breadth["new_lows"] == 0
    assert breadth["up_volume_count"] == 1 and breadth["down_volume_count"] == 1
    assert breadth["change_coverage"]["reliable"] is True

    # Aggregates are universe-level: filtering rows must not recompute them.
    filtered = client.get("/api/market/snapshot?price_min=150").json()
    assert [r["symbol"] for r in filtered["rows"]] == ["T1", "T2"]
    assert filtered["aggregates"] == agg


def test_compute_aggregates_sector_flow_skips_and_fallbacks():
    rows = [
        {"sector": "Energy", "change": 2.0, "value_traded": 100.0,
         "volume": 999.0, "close": 999.0},
        {"sector": "Energy", "change": None, "value_traded": 50.0,
         "volume": 1.0, "close": 1.0},
        {"sector": "  ", "change": -1.0, "value_traded": None,
         "volume": 10.0, "close": 5.0},
        {"sector": "Energy", "change": 1.0, "value_traded": None,
         "volume": None, "close": None},
    ]
    flow = snapshot_mod.compute_aggregates(rows)["sector_flow"]
    assert [g["sector"] for g in flow] == ["Energy", "Unclassified"]
    assert flow[0]["members"] == 2
    assert flow[0]["turnover"] == 100.0 and flow[0]["signed_turnover"] == 100.0
    assert flow[0]["positive_turnover"] == 100.0 and flow[0]["negative_turnover"] == 0.0
    assert flow[0]["missing_turnover"] == 1
    assert flow[0]["median_change"] == 1.5
    assert "change" not in flow[0] and "change" not in flow[1]
    assert flow[1]["median_change"] == -1.0
    assert flow[1]["turnover"] == 50.0 and flow[1]["signed_turnover"] == -50.0
    assert flow[1]["positive_turnover"] == 0.0 and flow[1]["negative_turnover"] == 50.0


def test_compute_aggregates_sector_flow_legs_zero_change_and_missing():
    rows = [
        {"sector": "Alpha", "change": 1.0, "value_traded": 100.0, "volume": None, "close": None},
        {"sector": "Alpha", "change": -1.0, "value_traded": 40.0, "volume": None, "close": None},
        # Zero-change traded value: turnover only, neither leg, signed contribution 0.
        {"sector": "Alpha", "change": 0.0, "value_traded": 70.0, "volume": None, "close": None},
        # Missing traded value: counted missing, contributes to no leg.
        {"sector": "Alpha", "change": 2.0, "value_traded": None, "volume": None, "close": None},
        # Non-finite change: skipped entirely.
        {"sector": "Alpha", "change": None, "value_traded": 999.0, "volume": None, "close": None},
    ]
    flow = snapshot_mod.compute_aggregates(rows)["sector_flow"]
    assert len(flow) == 1
    assert flow[0]["members"] == 4
    assert flow[0]["turnover"] == 210.0
    assert flow[0]["signed_turnover"] == 60.0
    assert flow[0]["positive_turnover"] == 100.0
    assert flow[0]["negative_turnover"] == 40.0
    assert flow[0]["missing_turnover"] == 1
    assert flow[0]["advances"] == 2 and flow[0]["declines"] == 1


def test_compute_aggregates_breadth_unreliable_coverage_is_null():
    rows = [
        {"change": 1.0, "etf": False},
        {"change": None, "etf": False},
        {"change": -2.0, "etf": True},
    ]
    breadth = snapshot_mod.compute_aggregates(rows)["breadth"]
    assert breadth["total"] == 2 and breadth["loaded_rows"] == 3
    assert breadth["etfs_excluded"] == 1
    assert breadth["change_coverage"] == {
        "covered": 1, "total": 2, "ratio": 0.5, "reliable": False,
    }
    assert breadth["advances"] is None and breadth["declines"] is None
    assert breadth["unchanged"] is None
    assert breadth["avg_change"] is None and breadth["median_change"] is None


def test_compute_aggregates_color_domain_degenerate_and_empty():
    agg = snapshot_mod.compute_aggregates([{"change": 5.0}, {"change": 5.0}])
    domain = agg["color_domains"]["change_pct"]
    assert domain["min"] == pytest.approx(4.75)
    assert domain["max"] == pytest.approx(5.25)
    assert domain["clamped_low"] is False and domain["clamped_high"] is False
    empty = snapshot_mod.compute_aggregates([])
    assert empty["color_domains"]["change_pct"] == {
        "min": 0.0, "max": 1.0, "clamped_low": False, "clamped_high": False,
    }
    assert empty["breadth"]["total"] == 0 and empty["breadth"]["advances"] == 0


def test_compute_aggregates_market_cap_domain_uses_treemap_units():
    # FE toTreemapRow scales native cap by mcapScale (INR Cr x1e7, USD B x1e9):
    # 100000 Cr -> 1e12 INR, 200000 Cr -> 2e12 INR. A Cr-unit domain (~1e5)
    # would mismatch every treemap tile value by 1e7.
    india = snapshot_mod.compute_aggregates([
        {"market_cap_cr": 100000.0, "currency": "INR"},
        {"market_cap_cr": 200000.0, "currency": "INR"},
    ])
    domain = india["color_domains"]["market_cap"]
    assert domain["min"] == pytest.approx(1e12)
    assert domain["max"] == pytest.approx(2e12)
    us = snapshot_mod.compute_aggregates([
        {"marketCapUsdB": 3000.0, "currency": "USD"},
        {"marketCapUsdB": 5.0, "currency": "USD"},
    ])
    us_domain = us["color_domains"]["market_cap"]
    assert us_domain["min"] == pytest.approx(5e9)
    assert us_domain["max"] == pytest.approx(3e12)


def test_snapshot_filter_key_separates_etag_and_columns_carry_facets(client, mock_tv):
    _reset_encoded_cache()
    mock_tv.return_value = _frame([
        RELIANCE_ROW,
        dict(RELIANCE_ROW, name="NSE:TCS"),
        dict(RELIANCE_ROW, name="NSE:INFY"),
    ])
    etag_plain = _etag_of(client.get("/api/market/snapshot"))
    # Same rows/total/as_of, different filter identity -> different validator.
    etag_filtered = _etag_of(client.get("/api/market/snapshot?price_min=0"))
    assert etag_filtered != etag_plain

    columns = client.get("/api/market/snapshot?format=columns&price_min=0").json()
    for key in ("total_before_filter", "sectors", "cap_tier_counts", "aggregates"):
        assert key in columns["meta"], key


# --------------------------------------------------------------------------- #
# ETag / If-None-Match (304 short-circuit for unchanged polls)
# --------------------------------------------------------------------------- #

def _etag_of(resp) -> str:
    etag = resp.headers.get("ETag")
    assert etag, "snapshot response must carry an ETag header"
    # Strong validator: quoted opaque tag, never the weak W/ form.
    assert etag.startswith('"') and etag.endswith('"') and not etag.startswith("W/")
    return etag


def test_snapshot_etag_round_trip(client, mock_tv):
    """(a)+(b): first GET is 200 + ETag + body; a matching If-None-Match is a
    304 with an empty body and the same ETag; a non-matching tag is a 200."""
    _reset_encoded_cache()
    mock_tv.return_value = _frame([RELIANCE_ROW])

    first = client.get("/api/market/snapshot")
    assert first.status_code == 200
    etag = _etag_of(first)
    assert first.json()["total"] == 1

    second = client.get("/api/market/snapshot", headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""
    assert second.headers.get("ETag") == etag

    stale_tag = client.get(
        "/api/market/snapshot", headers={"If-None-Match": '"not-the-current-tag"'}
    )
    assert stale_tag.status_code == 200
    assert stale_tag.headers.get("ETag") == etag
    assert stale_tag.json()["total"] == 1


def test_snapshot_etag_changes_when_frame_changes(client, mock_tv):
    """(c): a new frame version (changed rows) yields a new ETag and a 200
    even when the client sends the previous tag."""
    _reset_encoded_cache()
    mock_tv.return_value = _frame([RELIANCE_ROW])
    first = client.get("/api/market/snapshot")
    etag1 = _etag_of(first)

    changed = dict(RELIANCE_ROW, close=3000.0)
    mock_tv.return_value = _frame([changed])
    _cache.clear()  # expire the snapshot frame so the next GET rescans
    _clear_disk_stale()
    import api.tv.cache as tv_cache_mod

    tv_cache_mod.clear()  # ...and the shared TV frame beneath it

    second = client.get(
        "/api/market/snapshot", headers={"If-None-Match": etag1}
    )
    assert second.status_code == 200
    etag2 = _etag_of(second)
    assert etag2 != etag1
    assert second.json()["rows"][0]["close"] == 3000.0


def test_snapshot_force_bypasses_if_none_match(client, mock_tv):
    """(d): force=true always returns the full 200 body (still with ETag),
    even when If-None-Match matches the current tag."""
    _reset_encoded_cache()
    mock_tv.return_value = _frame([RELIANCE_ROW])
    first = client.get("/api/market/snapshot")
    etag = _etag_of(first)

    forced = client.get(
        "/api/market/snapshot?force=true", headers={"If-None-Match": etag}
    )
    assert forced.status_code == 200
    _etag_of(forced)  # a forced 200 still carries a current strong ETag
    assert forced.json()["total"] == 1


def test_snapshot_unknown_universe_error_carries_no_etag(client, mock_tv):
    """(e): validation errors stay structured 400s — no ETag/304 games."""
    resp = client.get(
        "/api/market/snapshot?universe=forex",
        headers={"If-None-Match": '"anything"'},
    )
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "invalid_universe"
    assert "ETag" not in resp.headers


# --------------------------------------------------------------------------- #
# US index quotes: Upstox global preferred, TradingView per-row fallback
# --------------------------------------------------------------------------- #

_FETCHED_AT = "2026-12-19T20:00:00+05:30"

#: Global instruments records as the Upstox file stores them: the S&P is named
#: "S&P" with trading symbol "^GSPC", "US 30" is Dow *futures* while "^DJI" is
#: the Dow cash index, and the US feeds advertise 20 s (GIFT NIFTY 120 s).
_GLOBAL_RECORDS = {
    "^DJI": {
        "instrument_key": "GLOBAL_INDEX|^DJI", "name": "DOW JONES",
        "trading_symbol": "^DJI", "latency": "20 Seconds",
    },
    "^GSPC": {
        "instrument_key": "GLOBAL_INDEX|^GSPC", "name": "S&P",
        "trading_symbol": "^GSPC", "latency": "20 Seconds",
    },
    "IXIX": {
        "instrument_key": "GLOBAL_INDEX|IXIX", "name": "NASDAQ COMPOSITE",
        "vendor_name": "US Tech 100",
        "trading_symbol": "IXIX", "latency": "20 Seconds",
    },
    "US 30": {
        "instrument_key": "GLOBAL_INDEX|DOW FUTURES", "name": "US 30",
        "trading_symbol": "DOW FUTURES", "latency": "20 Seconds",
    },
    "GIFT NIFTY": {
        "instrument_key": "GLOBAL_INDEX|SGX NIFTY", "name": "GIFT NIFTY",
        "trading_symbol": "GIFT NIFTY", "latency": "120 Seconds",
    },
}


def _index_row(name, symbol, source, close=1.0, latency=20.0):
    return {
        "symbol": symbol, "name": name, "kind": "index", "currency": "USD",
        "close": close, "change": 0.0, "source": source, "as_of": _FETCHED_AT,
        "latency_seconds": latency, "delayed": True,
    }


_ALL_UPSTOX_ROWS = [
    _index_row(name, symbol, "upstox_global")
    for name, symbol, _aliases in snapshot_mod.US_INDEX_ROWS
]
_TV_INDEX_ROW = _index_row("S&P 500", "SPX", "tradingview", close=6000.0, latency=900)


def _stub_global_sources(monkeypatch, *, records=None, quotes_fn=None):
    """Stub the Upstox instruments table and quote fetch on the real modules.

    Keeps the snapshot tests hermetic while pinning the interface it codes
    against (``global_instrument_key``/``global_instrument`` and
    ``fetch_global_quotes``). ``records`` is keyed by lookup token, like the
    vendor file's name/trading-symbol index.
    """
    import market_data.global_instruments as instruments
    import market_data.providers.upstox_global as provider

    table = dict(_GLOBAL_RECORDS if records is None else records)

    def record_for(name):
        record = table.get(name)
        return dict(record) if record is not None else None

    monkeypatch.setattr(instruments, "global_instrument", record_for)
    monkeypatch.setattr(
        instruments,
        "global_instrument_key",
        lambda name: (record_for(name) or {}).get("instrument_key"),
    )
    monkeypatch.setattr(
        provider, "fetch_global_quotes", quotes_fn or (lambda keys: {})
    )


def test_us_index_sp500_resolves_through_vendor_symbol(monkeypatch):
    """D1: the S&P record is "S&P"/^GSPC, so "S&P 500" must resolve by alias."""
    requested: list[str] = []

    def fetch(keys):
        requested.extend(keys)
        return {"GLOBAL_INDEX|^GSPC": {"last_price": 6000.0, "change_pct": 0.5}}

    _stub_global_sources(monkeypatch, quotes_fn=fetch)

    rows = snapshot_mod._upstox_global_index_rows(_FETCHED_AT)

    by_name = {row["name"]: row for row in rows}
    assert "S&P 500" in by_name, "the S&P row disappeared"
    assert by_name["S&P 500"]["close"] == 6000.0
    assert "GLOBAL_INDEX|^GSPC" in requested


def test_us_index_us30_uses_dow_cash_not_futures(monkeypatch):
    """D2: US 30 is the Dow cash index, the instrument its TV fallback shows."""
    requested: list[str] = []

    def fetch(keys):
        requested.extend(keys)
        return {
            "GLOBAL_INDEX|^DJI": {"last_price": 44000.0},
            "GLOBAL_INDEX|DOW FUTURES": {"last_price": 44100.0},
        }

    _stub_global_sources(monkeypatch, quotes_fn=fetch)

    by_name = {
        row["name"]: row
        for row in snapshot_mod._upstox_global_index_rows(_FETCHED_AT)
    }

    assert by_name["US 30"]["close"] == 44000.0
    assert "GLOBAL_INDEX|DOW FUTURES" not in requested


def test_us_index_latency_is_the_vendor_record(monkeypatch):
    """D7: rows report the record's advertised delay, with no 120 s floor."""
    records = dict(_GLOBAL_RECORDS)
    records["IXIX"] = {**_GLOBAL_RECORDS["IXIX"], "latency": "120 Seconds"}

    def fetch(keys):
        return {
            # A payload claiming 5 s must not shorten the record's 20 s.
            "GLOBAL_INDEX|^GSPC": {"last_price": 6000.0, "latency_seconds": 5},
            "GLOBAL_INDEX|IXIX": {"last_price": 21000.0},
        }

    _stub_global_sources(monkeypatch, records=records, quotes_fn=fetch)

    by_name = {
        row["name"]: row
        for row in snapshot_mod._upstox_global_index_rows(_FETCHED_AT)
    }

    assert by_name["S&P 500"]["latency_seconds"] == 20.0
    # A 120 s instrument is not flattened to the US indices' 20 s.
    assert by_name["NASDAQ COMPOSITE"]["latency_seconds"] == 120.0
    assert all(row["delayed"] is True for row in by_name.values())
    assert snapshot_mod._record_latency_seconds(_GLOBAL_RECORDS["GIFT NIFTY"]) == 120.0


def test_us_index_nasdaq_row_is_composite_not_ndx(monkeypatch):
    """IXIX tracks the Nasdaq Composite; the row must not claim Nasdaq-100."""
    def fetch(keys):
        return {"GLOBAL_INDEX|IXIX": {"last_price": 24811.59}}

    _stub_global_sources(monkeypatch, quotes_fn=fetch)

    by_name = {
        row["name"]: row
        for row in snapshot_mod._upstox_global_index_rows(_FETCHED_AT)
    }

    assert "NASDAQ COMPOSITE" in by_name
    assert "US Tech 100" not in by_name
    assert "NASDAQ 100" not in by_name
    assert by_name["NASDAQ COMPOSITE"]["close"] == 24811.59


def test_us_index_upstox_rows_unwrap_provider_envelope(monkeypatch):
    """Enveloped ``{source, latency_seconds, as_of, quote}`` payloads parse."""

    def fetch(keys):
        return {
            "GLOBAL_INDEX|^DJI": {
                "source": "upstox",
                "latency_seconds": 20,
                "as_of": "2026-12-19T15:29:00Z",
                "quote": {
                    "last_price": 44100.0,
                    "ohlc": {"close": 44000.0},
                    "volume": 1234,
                    "timestamp": 1_767_000_000_000,
                },
            },
            # Flat payload stays supported for forward/backward compatibility.
            "GLOBAL_INDEX|^GSPC": {"last_price": 6000.0, "change_pct": 0.5},
        }

    _stub_global_sources(monkeypatch, quotes_fn=fetch)

    by_name = {
        row["name"]: row
        for row in snapshot_mod._upstox_global_index_rows(_FETCHED_AT)
    }

    # Dow Jones and US 30 share the ^DJI record; S&P resolves via ^GSPC.
    assert set(by_name) == {"Dow Jones", "S&P 500", "US 30"}
    dow = by_name["Dow Jones"]
    assert dow["close"] == 44100.0
    assert dow["latency_seconds"] == 20.0
    assert dow["as_of"] == "2026-12-19T20:59:00+05:30"
    assert dow["change"] == pytest.approx((44100.0 / 44000.0 - 1) * 100)
    assert by_name["S&P 500"]["close"] == 6000.0


def test_us_index_rows_prefer_upstox_global(monkeypatch):
    """Every Upstox row present means the fallback source is never consulted."""
    monkeypatch.setattr(
        snapshot_mod,
        "_upstox_global_index_rows",
        lambda fetched_at: list(_ALL_UPSTOX_ROWS),
    )
    monkeypatch.setattr(
        snapshot_mod,
        "_tv_us_index_rows",
        lambda fetched_at: pytest.fail("fallback ran despite every Upstox row"),
    )

    assert _real_us_index_rows() == _ALL_UPSTOX_ROWS


def test_us_index_rows_fill_only_the_missing_row(monkeypatch):
    """One unresolved row falls back alone; the others stay on Upstox."""
    present = _index_row("S&P 500", "SPX", "upstox_global", close=6001.0)
    missing = _index_row("US 30", "US30", "tradingview", close=44000.0, latency=900)
    monkeypatch.setattr(
        snapshot_mod, "_upstox_global_index_rows", lambda fetched_at: [present]
    )
    monkeypatch.setattr(
        snapshot_mod, "_tv_us_index_rows", lambda fetched_at: [missing]
    )

    assert _real_us_index_rows() == [present, missing]


@pytest.mark.parametrize("failure", ["missing_modules", "fetch_raises", "empty_payload"])
def test_us_index_rows_fall_back_to_tradingview(monkeypatch, failure):
    """Any Upstox failure hands the rows to the existing TradingView source."""
    if failure == "missing_modules":
        # None in sys.modules makes the import raise ImportError.
        monkeypatch.setitem(sys.modules, "market_data.global_instruments", None)
        monkeypatch.setitem(sys.modules, "market_data.providers.upstox_global", None)
    elif failure == "fetch_raises":
        def boom(keys):
            raise RuntimeError("upstox down")

        _stub_global_sources(monkeypatch, quotes_fn=boom)
    else:
        _stub_global_sources(monkeypatch, quotes_fn=lambda keys: {})
    monkeypatch.setattr(
        snapshot_mod, "_tv_us_index_rows", lambda fetched_at: [_TV_INDEX_ROW]
    )

    assert _real_us_index_rows() == [_TV_INDEX_ROW]


def test_us_index_rows_empty_when_every_source_fails(monkeypatch):
    monkeypatch.setitem(sys.modules, "market_data.global_instruments", None)
    monkeypatch.setitem(sys.modules, "market_data.providers.upstox_global", None)
    monkeypatch.setattr(snapshot_mod, "_tv_us_index_rows", lambda fetched_at: [])

    assert _real_us_index_rows() == []


def test_us_index_rows_cached_for_the_source_delay(monkeypatch):
    calls: list[str] = []

    def upstox(fetched_at):
        calls.append(fetched_at)
        return list(_ALL_UPSTOX_ROWS)

    monkeypatch.setattr(snapshot_mod, "_upstox_global_index_rows", upstox)

    assert _real_us_index_rows() == _ALL_UPSTOX_ROWS
    assert _real_us_index_rows() == _ALL_UPSTOX_ROWS
    assert len(calls) == 1


def test_us_index_tv_fallback_labels_from_update_mode(mock_tv):
    """The fallback keeps TV's own declared delay and never guesses live."""
    mock_tv.return_value = pd.DataFrame(
        [
            {"name": "TVC:DJI", "close": 44000.0, "change": 0.4,
             "update_mode": "delayed_streaming_900"},
            {"name": "TVC:SPX", "close": 6000.0, "change": -0.2,
             "update_mode": "streaming"},
            {"name": "TVC:IXIC", "close": 21000.0, "change": 0.1,
             "update_mode": "delayed"},
        ]
    )

    rows = snapshot_mod._tv_us_index_rows(_FETCHED_AT)

    assert [row["name"] for row in rows] == [
        "Dow Jones", "S&P 500", "NASDAQ COMPOSITE", "US 30",
    ]
    by_name = {row["name"]: row for row in rows}
    assert {row["source"] for row in rows} == {"tradingview"}
    assert by_name["Dow Jones"]["latency_seconds"] == 900
    # TV serves one Dow series; US 30 reuses it instead of inventing a level.
    assert by_name["US 30"]["latency_seconds"] == 900
    assert by_name["S&P 500"]["latency_seconds"] == 0
    assert by_name["S&P 500"]["delayed"] is False
    # A bare "delayed" declares no amount: latency stays unknown, never live.
    assert by_name["NASDAQ COMPOSITE"]["latency_seconds"] is None
    assert by_name["NASDAQ COMPOSITE"]["delayed"] is True
    # The composite fallback is IXIC, never the Nasdaq-100 (NDX).
    assert mock_tv.call_args.kwargs["tickers"] == ["TVC:DJI", "TVC:SPX", "TVC:IXIC"]


def test_us_index_tv_fallback_returns_empty_on_scan_failure(mock_tv):
    mock_tv.side_effect = RuntimeError("TV down")

    assert snapshot_mod._tv_us_index_rows(_FETCHED_AT) == []


def test_us_snapshot_envelope_carries_index_rows(client, mock_tv, monkeypatch):
    """Indices ride beside the US stock rows, which keep their own source."""
    monkeypatch.setattr(
        snapshot_mod, "_us_index_rows", lambda: [_TV_INDEX_ROW]
    )
    mock_tv.return_value = _us_frame([_us_row("AAPL", "NASDAQ", 2e12)])

    body = client.get("/api/market/snapshot?universe=us").json()

    assert body["indices"] == [_TV_INDEX_ROW]
    assert [row["symbol"] for row in body["rows"]] == ["AAPL"]


def test_india_snapshot_envelope_has_no_index_rows(client, mock_tv):
    mock_tv.return_value = _frame([RELIANCE_ROW])

    body = client.get("/api/market/snapshot").json()

    assert "indices" not in body
