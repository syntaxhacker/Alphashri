"""Contract tests for the heatmap JSON: NaN-padded TradingView cells must encode.

TradingView pads a short row with ``float('nan')`` (api/tv/client.py), and
Starlette's JSON encoder rejects NaN, so one missing optional metric used to
turn both heatmap routes into a 500. The frame is fed through a minimal app
mounting only this router; no TradingView scan runs.
"""

from __future__ import annotations

from pathlib import Path
import sys

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import heatmap  # noqa: E402

pytestmark = pytest.mark.unit


NAN = float("nan")


@pytest.fixture(autouse=True)
def _reset_heatmap_cache():
    heatmap._heatmap_cache = {"data": None, "timestamp": None}
    yield
    heatmap._heatmap_cache = {"data": None, "timestamp": None}


@pytest.fixture()
def client():
    app = FastAPI()
    app.include_router(heatmap.router)
    with TestClient(app) as test_client:
        yield test_client


def _padded_frame() -> pd.DataFrame:
    """One row where every optional metric arrived as TradingView's NaN pad."""
    return pd.DataFrame(
        [
            {
                "name": "NSE:INFY",
                "close": NAN,
                "change": NAN,
                "sector": "Technology",
                "market_cap_basic": NAN,
                "price_earnings_ttm": 22.5,
                "price_book_ratio": NAN,
                "dividend_yield_recent": NAN,
                "Perf.Y": NAN,
                "return_on_equity": NAN,
                "price_52_week_high": NAN,
                "price_52_week_low": NAN,
                "logoid": NAN,
            }
        ]
    )


def _serve_frame(monkeypatch, frame: pd.DataFrame) -> None:
    monkeypatch.setattr(heatmap, "scan_frame_cached", lambda *args, **kwargs: frame)


def test_pe_heatmap_encodes_nan_metrics_as_null(client, monkeypatch):
    _serve_frame(monkeypatch, _padded_frame())

    response = client.get("/api/heatmap/pe")

    assert response.status_code == 200
    assert "NaN" not in response.text
    stock = response.json()["stocks"][0]
    assert stock["symbol"] == "INFY"
    assert stock["sector"] == "Technology"
    assert stock["pe_ratio"] == 22.5
    for field in (
        "market_cap",
        "pb_ratio",
        "dividend_yield",
        "perf_1y",
        "roe",
        "high_52w",
        "low_52w",
        "price",
        "change_pct",
    ):
        assert stock[field] is None, field
    # The route's `-> dict` response model already turns NaN into JSON null, so
    # also pin the rows every other consumer (/sectors, fallback cache) reads.
    cached = heatmap._heatmap_cache["data"][0]
    for field in (
        "market_cap",
        "pb_ratio",
        "dividend_yield",
        "perf_1y",
        "roe",
        "high_52w",
        "low_52w",
        "price",
        "change_pct",
    ):
        assert cached[field] is None, field


def test_sectors_encodes_nan_frame(client, monkeypatch):
    _serve_frame(monkeypatch, _padded_frame())

    response = client.get("/api/heatmap/sectors")

    assert response.status_code == 200
    assert "NaN" not in response.text
    assert response.json()["sectors"] == [
        {"name": "Technology", "count": 1, "avg_pe": 22.5}
    ]


def test_all_nan_pe_row_still_encodes(client, monkeypatch):
    frame = _padded_frame()
    frame.loc[0, "price_earnings_ttm"] = NAN
    _serve_frame(monkeypatch, frame)

    pe_response = client.get("/api/heatmap/pe")
    sector_response = client.get("/api/heatmap/sectors")

    assert pe_response.status_code == 200
    assert pe_response.json()["stocks"][0]["pe_ratio"] is None
    assert sector_response.status_code == 200
    assert sector_response.json()["sectors"] == [
        {"name": "Technology", "count": 1, "avg_pe": 0}
    ]
