"""US index slice universes: the US scan frame intersected with index membership.

Membership comes from ``api/us_index_members`` (never a hardcoded list), so
these tests patch ``members_for_us_index`` with a small fixture and assert the
snapshot behaves exactly like a normal universe over the resulting row set.
"""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api.auth import get_current_user  # noqa: E402
from api.market_screen import snapshot as snapshot_mod  # noqa: E402
from api.market_screen.config import (  # noqa: E402
    ALLOWED_UNIVERSES,
    TYPE_STOCK_FILTER,
    UNIVERSES,
    UNSERVABLE_UNIVERSES,
    US_COLUMNS,
    US_INDEX_UNIVERSES,
)
from api.market_screen.snapshot import (  # noqa: E402
    MAX_LIMIT,
    _cache,
    _force_last_at,
    _inflight,
)
from api.tv.client import coerce_numeric  # noqa: E402
from api_server_fastapi import app  # noqa: E402

BASE_ROW = {
    "name": "NASDAQ:AAPL",
    "description": "Apple Inc",
    "sector": "Technology",
    "exchange": "NASDAQ",
    "type": "stock",
    "close": 220.0,
    "change": 1.2,
    "relative_volume_10d_calc": 1.1,
    "market_cap_basic": 2_500_000_000_000,
    "RSI": 55.0,
    "ADX": 20.0,
    "SMA20": 215.0,
    "SMA50": 210.0,
    "SMA200": 190.0,
    "Perf.W": 1.5,
    "Perf.1M": 3.2,
    "price_52_week_high": 240.0,
    "price_52_week_low": 160.0,
    "price_earnings_ttm": 34.0,
    "price_book_fq": 45.0,
    "dividend_yield_recent": 0.5,
    "return_on_equity": 150.0,
    "update_mode": "streaming",
}


def _us_row(
    symbol: str,
    exchange: str,
    mcap,
    *,
    sector: str = "Technology",
    type_: str = "stock",
) -> dict:
    return dict(
        BASE_ROW,
        name=f"{exchange}:{symbol}",
        exchange=exchange,
        sector=sector,
        type=type_,
        market_cap_basic=mcap,
    )


def _us_frame(records) -> pd.DataFrame:
    return coerce_numeric(pd.DataFrame(records, columns=US_COLUMNS))


@pytest.fixture(autouse=True)
def _clean_state(tmp_path, monkeypatch):
    _cache.clear()
    _inflight.clear()
    _force_last_at.clear()
    stale = tmp_path / "market_screen_stale"
    stale.mkdir()
    monkeypatch.setattr(snapshot_mod, "_STALE_DIR", stale)
    monkeypatch.setattr(snapshot_mod, "_us_index_rows", lambda: [])
    snapshot_mod._index_cache["stored_at"] = 0.0
    snapshot_mod._index_cache["rows"] = []
    yield
    _cache.clear()
    _inflight.clear()
    _force_last_at.clear()
    snapshot_mod._index_cache["stored_at"] = 0.0
    snapshot_mod._index_cache["rows"] = []


@pytest.fixture(autouse=True)
def _closed_market_session(monkeypatch):
    import market_data.providers.sessions as sessions_mod
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(sessions_mod, "is_us_open", lambda *a, **k: False)


@pytest.fixture
def client():
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id=1, email="qa@test.com", uuid="00000000-0000-0000-0000-000000000001"
    )
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def mock_tv():
    with patch("api.market_screen.snapshot.scan_frame") as scan, patch(
        "api.market_screen.snapshot.tv_feed_status",
        return_value={"mode": "streaming"},
    ):
        yield scan


@pytest.fixture
def membership(monkeypatch):
    members = {
        "SP500": ["aapl", "MSFT", "BRK.B"],
        "NASDAQ100": ["AAPL", "MSFT"],
        "DOW30": ["JPM"],
    }
    monkeypatch.setattr(
        "api.us_index_members.members_for_us_index",
        lambda index_id: members.get(str(index_id).upper()),
    )
    return members


def test_us_index_universes_are_registered_us_slices():
    assert set(US_INDEX_UNIVERSES) == {"us_sp500", "us_nasdaq", "us_dow"}
    for universe_id, index_id in US_INDEX_UNIVERSES.items():
        spec = UNIVERSES[universe_id]
        assert universe_id in ALLOWED_UNIVERSES
        assert universe_id not in UNSERVABLE_UNIVERSES
        assert spec.us_index_id == index_id
        assert spec.label
        assert spec.tv_market == "america"
        assert spec.currency == "USD"


@pytest.mark.parametrize(
    ("universe", "expected"),
    [
        ("us_sp500", {"AAPL", "MSFT", "BRKB"}),
        ("us_nasdaq", {"AAPL", "MSFT"}),
        ("us_dow", {"JPM"}),
    ],
)
def test_snapshot_returns_only_index_members(
    client, mock_tv, membership, universe, expected
):
    mock_tv.return_value = _us_frame(
        [
            _us_row("AAPL", "NASDAQ", 2.5e12),
            _us_row("MSFT", "NASDAQ", 3.0e12),
            _us_row("JPM", "NYSE", 5.0e11, sector="Financials"),
            _us_row("TSLA", "NASDAQ", 8.0e11, sector="Consumer Cyclical"),
            _us_row("BRK.B", "NYSE", 9.0e11, sector="Financials"),
        ]
    )
    body = client.get(f"/api/market/snapshot?universe={universe}").json()
    assert body["universe"] == universe
    assert {row["symbol"] for row in body["rows"]} == expected
    assert body["total"] == len(expected)
    assert "indices" not in body  # index quotes stay on the plain US universe
    args, kwargs = mock_tv.call_args
    assert args[0] == "america"
    assert kwargs["columns"] == US_COLUMNS
    # The index is the authority on its constituents: no stock-only server
    # filter, or ADR members (type "dr") would never reach the membership gate.
    assert kwargs["filters"] == []
    assert kwargs["limit"] == MAX_LIMIT


def test_us_universe_is_unchanged_by_index_slices(client, mock_tv, membership):
    mock_tv.return_value = _us_frame(
        [
            _us_row("AAPL", "NASDAQ", 2.5e12),
            _us_row("JPM", "NYSE", 5.0e11),
            _us_row("TSLA", "NASDAQ", 8.0e11),
        ]
    )
    body = client.get("/api/market/snapshot?universe=us").json()
    assert body["universe"] == "us"
    assert [row["symbol"] for row in body["rows"]] == ["AAPL", "JPM", "TSLA"]
    assert body["total"] == 3
    assert body["indices"] == []


def test_facets_aggregates_and_tiers_use_the_member_subset(
    client, mock_tv, membership
):
    mock_tv.return_value = _us_frame(
        [
            _us_row("AAPL", "NASDAQ", 3.0e12, sector="Technology"),
            _us_row("BRK.B", "NYSE", 5.0e10, sector="Financials"),
            _us_row("JPM", "NYSE", 5.0e11, sector="Financials"),
        ]
    )
    body = client.get("/api/market/snapshot?universe=us_sp500").json()
    assert body["total_before_filter"] == 2
    assert body["sectors"] == ["Financials", "Technology"]
    assert body["cap_tier_counts"] == {"large": 1, "mega": 1}
    assert body["aggregates"]["breadth"]["total"] == 2
    assert sum(item["members"] for item in body["aggregates"]["sector_flow"]) == 2

    filtered = client.get(
        "/api/market/snapshot?universe=us_sp500&sectors=Technology"
    ).json()
    assert [row["symbol"] for row in filtered["rows"]] == ["AAPL"]
    assert filtered["total"] == 1
    # Facets stay pre-filter, like every other universe.
    assert filtered["total_before_filter"] == 2


def test_membership_is_applied_before_the_response_cap(client, mock_tv, membership):
    rows = [_us_row(f"NO{i}", "NASDAQ", 1e9) for i in range(10)]
    rows.append(_us_row("AAPL", "NASDAQ", 2.0e12))
    mock_tv.return_value = _us_frame(rows)
    body = client.get("/api/market/snapshot?universe=us_sp500&limit=1").json()
    assert [row["symbol"] for row in body["rows"]] == ["AAPL"]


def test_us_and_index_slice_cache_separately(client, mock_tv, membership):
    mock_tv.return_value = _us_frame(
        [_us_row("AAPL", "NASDAQ", 2.5e12), _us_row("JPM", "NYSE", 5.0e11)]
    )
    us = client.get("/api/market/snapshot?universe=us").json()
    sp500 = client.get("/api/market/snapshot?universe=us_sp500").json()
    assert us["cached"] is False and sp500["cached"] is False
    assert mock_tv.call_count == 2

    assert client.get("/api/market/snapshot?universe=us").json()["cached"] is True
    assert client.get("/api/market/snapshot?universe=us_sp500").json()["cached"] is True
    assert mock_tv.call_count == 2


def test_unresolvable_membership_is_a_400_not_a_500(
    client, mock_tv, monkeypatch
):
    monkeypatch.setattr(
        "api.us_index_members.members_for_us_index", lambda index_id: None
    )
    response = client.get("/api/market/snapshot?universe=us_sp500")
    assert response.status_code == 400
    detail = response.json()["detail"]
    assert detail["code"] == "invalid_universe"
    assert "us_sp500" in detail["message"]
    assert "SP500" in detail["message"]
    mock_tv.assert_not_called()


def test_unknown_universe_still_400(client, mock_tv):
    response = client.get("/api/market/snapshot?universe=us_russell")
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "invalid_universe"


def test_index_slice_keeps_adr_members_the_us_hygiene_would_drop(
    client, mock_tv, monkeypatch
):
    # ASML/ARM/PDD are TV type "dr": the stock-only hygiene excludes them from
    # the plain US universe, but an index is the authority on its constituents.
    monkeypatch.setattr(
        "api.us_index_members.members_for_us_index",
        lambda index_id: ["AAPL", "ASML"],
    )
    mock_tv.return_value = _us_frame(
        [
            _us_row("AAPL", "NASDAQ", 2.5e12),
            _us_row("ASML", "NASDAQ", 3.0e11, type_="dr"),
        ]
    )

    slice_resp = client.get(
        "/api/market/snapshot", params={"universe": "us_nasdaq", "limit": 100}
    )
    assert slice_resp.status_code == 200
    assert {r["symbol"] for r in slice_resp.json()["rows"]} == {"AAPL", "ASML"}
    # The scan itself must not ask TV for stocks only, or ADRs never arrive.
    assert mock_tv.call_args.kwargs["filters"] == []

    _cache.clear()
    us_resp = client.get("/api/market/snapshot", params={"universe": "us", "limit": 100})
    assert us_resp.status_code == 200
    assert {r["symbol"] for r in us_resp.json()["rows"]} == {"AAPL"}
