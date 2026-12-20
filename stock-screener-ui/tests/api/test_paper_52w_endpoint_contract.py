"""``GET /api/paper/52w/{symbol}``: auth and contract edges.

Cache TTL/read helpers are covered in ``tests/api/test_paper_52w_cache.py``.
This file pins the unauthenticated response and the exact 252-bar window
boundaries, plus the cache-hit passthrough shape.
"""

from __future__ import annotations

from unittest.mock import patch

import pandas as pd
import pytest
from fastapi import HTTPException

pytestmark = pytest.mark.unit


def test_52w_endpoint_requires_authentication(client):
    response = client.get("/api/paper/52w/RELIANCE")
    assert response.status_code == 401


def test_cache_hit_is_returned_verbatim_without_a_fetch(client, auth_headers):
    cached = {
        "symbol": "CACHED",
        "high_52w": 500.0,
        "low_52w": 200.0,
        "date": "2026-12-04",
        "cached_at": "2026-12-04T10:00:00+05:30",
    }
    with patch("api.paper.endpoints._read_52w_cache", return_value=cached), patch(
        "market_feed.frame",
        side_effect=AssertionError("cache hit must not fetch"),
    ):
        response = client.get("/api/paper/52w/CACHED", headers=auth_headers)

    assert response.status_code == 200
    assert response.json() == cached


@pytest.mark.parametrize("bars", [1, 251, 252])
def test_window_uses_every_available_bar_up_to_252(client, auth_headers, bars):
    highs = [100.0 + i for i in range(bars)]
    lows = [50.0 + i for i in range(bars)]
    frame = pd.DataFrame({"high": highs, "low": lows})

    with patch("api.paper.endpoints._read_52w_cache", return_value=None), patch(
        "api.paper.endpoints._write_52w_cache"
    ), patch("market_feed.frame", return_value=frame):
        response = client.get("/api/paper/52w/BOUNDARY", headers=auth_headers)

    assert response.status_code == 200
    payload = response.json()
    assert payload["high_52w"] == round(max(highs), 2)
    assert payload["low_52w"] == round(min(lows), 2)


def test_window_drops_the_oldest_bar_past_252(client, auth_headers):
    highs = [9999.0] + [100.0 + i for i in range(252)]
    lows = [1.0] + [50.0 + i for i in range(252)]
    frame = pd.DataFrame({"high": highs, "low": lows})

    with patch("api.paper.endpoints._read_52w_cache", return_value=None), patch(
        "api.paper.endpoints._write_52w_cache"
    ), patch("market_feed.frame", return_value=frame):
        response = client.get("/api/paper/52w/WINDOW", headers=auth_headers)

    payload = response.json()
    assert payload["high_52w"] == round(max(highs[1:]), 2)
    assert payload["low_52w"] == round(min(lows[1:]), 2)
    assert payload["high_52w"] != 9999.0


def test_symbol_is_normalised_in_the_fresh_response(client, auth_headers):
    frame = pd.DataFrame({"high": [120.0], "low": [80.0]})

    with patch("api.paper.endpoints._read_52w_cache", return_value=None), patch(
        "api.paper.endpoints._write_52w_cache"
    ) as write, patch("market_feed.frame", return_value=frame):
        response = client.get("/api/paper/52w/reliance", headers=auth_headers)

    assert response.status_code == 200
    assert response.json()["symbol"] == "RELIANCE"
    write.assert_called_once_with("reliance", 120.0, 80.0)


def test_prices_are_rounded_to_paise(client, auth_headers):
    frame = pd.DataFrame({"high": [123.456], "low": [98.7654]})

    with patch("api.paper.endpoints._read_52w_cache", return_value=None), patch(
        "api.paper.endpoints._write_52w_cache"
    ), patch("market_feed.frame", return_value=frame):
        response = client.get("/api/paper/52w/ROUND", headers=auth_headers)

    assert response.json() == {
        "symbol": "ROUND",
        "high_52w": 123.46,
        "low_52w": 98.77,
    }


def test_upstream_http_error_is_propagated_not_wrapped_as_500(client, auth_headers):
    with patch("api.paper.endpoints._read_52w_cache", return_value=None), patch(
        "market_feed.frame",
        side_effect=HTTPException(status_code=503, detail="upstream unavailable"),
    ):
        response = client.get("/api/paper/52w/DOWN", headers=auth_headers)

    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail
    if isinstance(detail, dict):
        # The app-wide error envelope normalizes 5xx text; the code is the
        # stable contract and the upstream text must not be replayed.
        assert detail.get("code")
        assert "upstream unavailable" not in response.text
    else:
        assert detail == "upstream unavailable"
