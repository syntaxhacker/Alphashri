"""
Tests for GET /api/sector/groups?periods=... (multi-period mode).

Contract: ONE shared TradingView frame fetch serves every requested period,
each aggregated exactly like the single-period path (same values), and the
whole set is cached as one response entry.
"""

import sys
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api import sector as sector_module  # noqa: E402
from api.sector import router  # noqa: E402

pytestmark = pytest.mark.unit

MULTI_PERIODS = ["1D", "1W", "1M", "3M", "6M", "1Y"]


def _sample_df() -> pd.DataFrame:
    """Every period column carries distinct values, so a cross-period mixup fails."""
    return pd.DataFrame({
        'name': ['A', 'B', 'C', 'D', 'E'],
        'sector': ['Tech', 'Tech', 'Bank', 'Bank', 'Bank'],
        'industry': ['Software', 'Software', 'Banks', 'Banks', 'Insurance'],
        'change': [2.0, -1.0, 4.0, 1.0, -2.0],
        'Perf.W': [1.0, 2.0, 3.0, 4.0, 5.0],
        'Perf.1M': [10.0, 20.0, 5.0, 5.0, 5.0],
        'Perf.3M': [-1.0, -2.0, -3.0, -4.0, -5.0],
        'Perf.6M': [0.5, 1.5, 2.5, 3.5, 4.5],
        'Perf.YTD': [7.0, 8.0, 9.0, 10.0, 11.0],
        'Perf.Y': [100.0, 50.0, 25.0, 12.5, 6.25],
        'market_cap_basic': [300.0, 100.0, 200.0, 200.0, 100.0],
    })


@pytest.fixture
def groups_client():
    sector_module._group_cache.clear()
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as c:
        yield c
    sector_module._group_cache.clear()


def _multi(client, periods=",".join(MULTI_PERIODS), **params):
    return client.get(
        "/api/sector/groups",
        params={"classify": "sector", "market": "india", "periods": periods, **params},
    )


def test_multi_period_fetches_one_frame_for_all_periods(groups_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()) as fetch:
        resp = _multi(groups_client)
    assert resp.status_code == 200
    data = resp.json()
    assert data["periods"] == MULTI_PERIODS
    assert list(data["groups_by_period"]) == MULTI_PERIODS
    assert fetch.call_count == 1


def test_multi_period_values_match_single_period_calls(groups_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()):
        multi = _multi(groups_client).json()

    for period in MULTI_PERIODS:
        sector_module._group_cache.clear()
        with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()):
            single = groups_client.get(
                "/api/sector/groups",
                params={"classify": "sector", "market": "india", "period": period},
            ).json()
        assert single["period"] == period
        assert single["groups"] == multi["groups_by_period"][period], period


def test_multi_period_is_cached_as_one_response_entry(groups_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()) as fetch:
        first = _multi(groups_client)
        second = _multi(groups_client)
    assert fetch.call_count == 1
    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()


def test_multi_period_normalizes_case_and_dedupes(groups_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()):
        resp = _multi(groups_client, periods="1d, 1D,1w")
    assert resp.status_code == 200
    data = resp.json()
    assert data["periods"] == ["1D", "1W"]
    assert list(data["groups_by_period"]) == ["1D", "1W"]


@pytest.mark.parametrize("periods", ["1D,5Y", "bogus", ""])
def test_unknown_or_empty_period_is_structured_422(groups_client, periods):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()) as fetch:
        resp = _multi(groups_client, periods=periods)
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert detail["code"] == "invalid_period"
    assert isinstance(detail["detail"], str) and detail["detail"]
    fetch.assert_not_called()


def test_multi_period_fetch_failure_is_fail_soft(groups_client):
    with patch.object(
        sector_module, "_fetch_group_data", side_effect=RuntimeError("tv down")
    ):
        resp = _multi(groups_client, periods="1D,1W")
    assert resp.status_code == 200
    data = resp.json()
    assert data["groups_by_period"] == {"1D": [], "1W": []}
    assert data["periods"] == ["1D", "1W"]


def test_single_period_response_shape_is_unchanged(groups_client):
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()):
        resp = groups_client.get(
            "/api/sector/groups",
            params={"classify": "sector", "market": "india", "period": "1M"},
        )
    assert resp.status_code == 200
    assert list(resp.json()) == ["classify", "period", "market", "last_updated", "groups"]


def test_multi_period_theme_loads_membership_once(groups_client):
    membership = (
        {"defence": {"name": "Defence"}},
        {"defence": {"A", "C"}},
    )
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()) as fetch, \
            patch.object(
                sector_module, "_load_theme_membership", return_value=membership
            ) as load:
        resp = groups_client.get(
            "/api/sector/groups",
            params={"classify": "theme", "periods": "1D,1W,1M"},
        )
    assert resp.status_code == 200
    assert set(resp.json()["groups_by_period"]) == {"1D", "1W", "1M"}
    assert fetch.call_count == 1
    assert load.call_count == 1


def test_multi_period_theme_america_aggregates_us_themes(groups_client):
    # The US taxonomy is file-backed (data/us_themes.json): america themes are
    # no longer short-circuited to empty, so the frame is fetched and each
    # requested period gets its own aggregate list.
    with patch.object(sector_module, "_fetch_group_data", return_value=_sample_df()) as fetch:
        resp = groups_client.get(
            "/api/sector/groups",
            params={"classify": "theme", "market": "america", "periods": "1D,1W"},
        )
    assert resp.status_code == 200
    body = resp.json()["groups_by_period"]
    assert set(body) == {"1D", "1W"}
    assert fetch.called
