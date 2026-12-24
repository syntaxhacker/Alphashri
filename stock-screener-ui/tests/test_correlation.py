"""
Correlation API Tests.

Tests for api.correlation — _compute_correlation, cache helpers, and endpoint validation.
"""

import json
import sys
import time
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent))

import api.correlation as mod
from api.correlation import (
    _compute_correlation,
    _make_cache_key,
)


@pytest.fixture(autouse=True)
def analytics_token(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-for-tests")


@pytest.fixture
def isolated_cache(tmp_path, monkeypatch):
    """Bind all four cache helpers to tmp_path so tests never touch experiments/."""
    helpers = mod.make_cache_helpers(tmp_path, mod.CACHE_TTL_SECONDS)
    monkeypatch.setattr(mod, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(mod, "_get_cache_path", helpers[0])
    monkeypatch.setattr(mod, "_get_cache_meta_path", helpers[1])
    monkeypatch.setattr(mod, "_read_cache", helpers[2])
    monkeypatch.setattr(mod, "_write_cache", helpers[3])
    return tmp_path


@pytest.mark.unit
class TestComputeCorrelation:

    def test_correlation_frames_are_returned_in_ist(self):
        idx = pd.date_range("2026-04-01 18:30", periods=2, freq="D", tz="UTC")
        df = pd.DataFrame({"close": [100.0, 101.0]}, index=idx)
        out = mod._to_ist_frame(df)
        assert out is not None
        assert out.index[0].hour == 0
        assert out.index[0].date().isoformat() == "2026-04-02"

    def test_perfectly_correlated_series(self):
        idx = pd.date_range("2026-04-01", periods=20, freq="1D")
        base = np.array([100.0] * 20) * np.cumprod(1 + np.array([0.01, -0.005, 0.02, -0.01, 0.015, -0.008, 0.012, -0.003, 0.018, -0.007, 0.009, -0.011, 0.014, -0.006, 0.01, -0.004, 0.016, -0.009, 0.011, -0.002]))
        df1 = pd.DataFrame({"close": base}, index=idx)
        df2 = pd.DataFrame({"close": base * 3.5}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is not None
        assert symbols == ["A", "B"]
        assert len(matrix) == 2
        assert len(matrix[0]) == 2
        assert abs(matrix[0][1] - 1.0) < 1e-6
        assert abs(matrix[1][0] - 1.0) < 1e-6
        assert matrix[0][0] == 1.0
        assert matrix[1][1] == 1.0

    def test_perfectly_anti_correlated_series(self):
        idx = pd.date_range("2026-04-01", periods=20, freq="1D")
        np.random.seed(123)
        returns = np.random.randn(19) * 0.02
        prices_a = 100.0 * np.cumprod(np.concatenate([[1.0], 1 + returns]))
        prices_b = 10000.0 / prices_a
        df1 = pd.DataFrame({"close": prices_a}, index=idx)
        df2 = pd.DataFrame({"close": prices_b}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is not None
        assert abs(matrix[0][1] - (-1.0)) < 1e-6

    def test_independent_random_series_near_zero(self):
        np.random.seed(42)
        idx = pd.date_range("2026-04-01", periods=500, freq="1D")
        df1 = pd.DataFrame({"close": np.random.randn(500).cumsum() + 100}, index=idx)
        df2 = pd.DataFrame({"close": np.random.randn(500).cumsum() + 100}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is not None
        assert abs(matrix[0][1]) < 0.15

    def test_single_symbol_returns_identity(self):
        idx = pd.date_range("2026-04-01", periods=10, freq="1D")
        df = pd.DataFrame({"close": np.arange(100.0, 110.0)}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"RELIANCE": df})

        assert matrix == [[1.0]]
        assert symbols == ["RELIANCE"]
        assert "RELIANCE" in normalized
        assert meta["data_points"] == 10

    def test_empty_dict_returns_none(self):
        matrix, symbols, normalized, meta = _compute_correlation({})

        assert matrix is None
        assert symbols is None
        assert normalized is None
        assert meta is None

    def test_single_symbol_normalized_start_at_zero(self):
        idx = pd.date_range("2026-04-01", periods=5, freq="1D")
        df = pd.DataFrame({"close": [100.0, 105.0, 110.0, 108.0, 112.0]}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"TCS": df})

        assert normalized["TCS"][0]["value"] == 0.0
        assert abs(normalized["TCS"][1]["value"] - 5.0) < 0.01
        assert abs(normalized["TCS"][2]["value"] - 10.0) < 0.01

    def test_missing_close_column_excluded(self):
        idx = pd.date_range("2026-04-01", periods=10, freq="1D")
        df1 = pd.DataFrame({"close": np.arange(100.0, 110.0)}, index=idx)
        df2 = pd.DataFrame({"open": np.arange(200.0, 210.0)}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix == [[1.0]]
        assert symbols == ["A"]

    def test_no_overlapping_index_returns_none(self):
        idx1 = pd.date_range("2026-04-01", periods=10, freq="1D")
        idx2 = pd.date_range("2026-05-01", periods=10, freq="1D")
        df1 = pd.DataFrame({"close": np.arange(100.0, 110.0)}, index=idx1)
        df2 = pd.DataFrame({"close": np.arange(200.0, 210.0)}, index=idx2)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is None

    def test_three_symbols_matrix_shape(self):
        idx = pd.date_range("2026-04-01", periods=30, freq="1D")
        np.random.seed(99)
        dfs = {
            "A": pd.DataFrame({"close": np.random.randn(30).cumsum() + 100}, index=idx),
            "B": pd.DataFrame({"close": np.random.randn(30).cumsum() + 100}, index=idx),
            "C": pd.DataFrame({"close": np.random.randn(30).cumsum() + 100}, index=idx),
        }

        matrix, symbols, normalized, meta = _compute_correlation(dfs)

        assert matrix is not None
        assert len(matrix) == 3
        assert all(len(row) == 3 for row in matrix)
        assert len(symbols) == 3
        assert meta["data_points"] == 30

    def test_constant_series_produces_null_cells_not_zero(self):
        # Constant close -> zero-variance log-returns -> correlation undefined.
        idx = pd.date_range("2026-04-01", periods=10, freq="1D")
        df1 = pd.DataFrame({"close": [100.0] * 10}, index=idx)
        df2 = pd.DataFrame({"close": np.arange(100.0, 110.0)}, index=idx)

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is not None
        assert len(matrix) == 2
        # Constant series: whole row/column (incl. diagonal) is null, not 0.0.
        assert matrix[0] == [None, None]
        assert matrix[1][0] is None
        assert matrix[1][1] == 1.0
        assert meta["timeframe"] == "daily"

    def test_nonpositive_close_produces_null_row_and_column(self):
        idx = pd.date_range("2026-04-01", periods=10, freq="1D")
        df1 = pd.DataFrame({"close": np.arange(100.0, 110.0)}, index=idx)
        df2 = pd.DataFrame(
            {"close": [100.0, 101.0, 0.0, 103.0, 104.0, 105.0, 106.0, 107.0, 108.0, 109.0]},
            index=idx,
        )

        matrix, symbols, normalized, meta = _compute_correlation({"A": df1, "B": df2})

        assert matrix is not None
        assert matrix[0][0] == 1.0
        assert matrix[0][1] is None
        assert matrix[1][0] is None
        assert matrix[1][1] is None

    def test_pair_counts_are_per_pair_intersection_lengths(self):
        idx_a = pd.date_range("2026-04-01", periods=20, freq="1D")
        idx_b = pd.date_range("2026-04-11", periods=20, freq="1D")
        df_a = pd.DataFrame({"close": np.arange(100.0, 120.0)}, index=idx_a)
        df_b = pd.DataFrame({"close": np.arange(200.0, 220.0)}, index=idx_b)

        # Overlap Apr 11..20 = 10 observations; diagonals are each series' own length.
        assert mod._pair_counts({"A": df_a, "B": df_b}, ["A", "B"]) == [[20, 10], [10, 20]]
        assert mod._pair_counts({"A": df_a}, ["A"]) == [[20]]



@pytest.mark.unit
class TestMakeCacheKey:

    def test_same_inputs_same_key(self):
        key1 = _make_cache_key(["RELIANCE", "TCS"], "daily", 30, "days")
        key2 = _make_cache_key(["TCS", "RELIANCE"], "daily", 30, "days")
        assert key1 == key2

    def test_normalizes_to_uppercase(self):
        key1 = _make_cache_key(["reliance", "tcs"], "daily", 30, "days")
        key2 = _make_cache_key(["RELIANCE", "TCS"], "daily", 30, "days")
        assert key1 == key2

    def test_different_timeframe_different_key(self):
        key1 = _make_cache_key(["RELIANCE"], "daily", 30, "days")
        key2 = _make_cache_key(["RELIANCE"], "intraday", 30, "days")
        assert key1 != key2

    def test_different_period_different_key(self):
        key1 = _make_cache_key(["RELIANCE"], "daily", 30, "days")
        key2 = _make_cache_key(["RELIANCE"], "daily", 60, "days")
        assert key1 != key2

    def test_key_format(self):
        key = _make_cache_key(["RELIANCE", "TCS"], "daily", 30, "days")
        assert key == "RELIANCE_TCS_daily_30_days"



@pytest.mark.unit
class TestCacheRoundtrip:

    def test_write_and_read_within_ttl(self, isolated_cache):
        data = {"matrix": [[1.0, 0.5], [0.5, 1.0]], "symbols": ["A", "B"], "cached": False}
        mod._write_cache("test_key", data)
        result = mod._read_cache("test_key")
        assert result is not None
        assert result["matrix"] == [[1.0, 0.5], [0.5, 1.0]]
        assert result["symbols"] == ["A", "B"]

    def test_read_returns_none_for_missing_key(self, isolated_cache):
        result = mod._read_cache("nonexistent_key")
        assert result is None

    def test_read_returns_none_after_ttl_expiry(self, isolated_cache):
        import api.utils as utils_mod
        data = {"matrix": [[1.0]], "symbols": ["A"]}
        mod._write_cache("expiry_key", data)

        with patch.object(utils_mod, "time") as mock_time:
            mock_time.time.return_value = time.time() + mod.CACHE_TTL_SECONDS + 1
            result = mod._read_cache("expiry_key")
            assert result is None

    def test_cache_files_created(self, isolated_cache):
        mod._write_cache("files_key", {"data": 1})
        assert mod._get_cache_path("files_key").exists()
        assert mod._get_cache_meta_path("files_key").exists()

    def test_cache_json_content(self, isolated_cache):
        data = {"matrix": [[0.95]], "symbols": ["X"], "meta": {"data_points": 50}}
        mod._write_cache("json_key", data)
        with open(mod._get_cache_path("json_key"), "r") as f:
            loaded = json.load(f)
        assert loaded == data

    def test_corrupt_meta_doesnt_crash(self, isolated_cache):
        data = {"matrix": [[1.0]], "symbols": ["A"]}
        mod._write_cache("corrupt_key", data)
        mod._get_cache_meta_path("corrupt_key").write_text("not valid json")
        result = mod._read_cache("corrupt_key")
        assert result is None

    def test_corrupt_data_doesnt_crash(self, isolated_cache):
        mod._get_cache_path("bad_data_key").write_text("not json")
        mod._get_cache_meta_path("bad_data_key").write_text(json.dumps({"ts": time.time()}))
        result = mod._read_cache("bad_data_key")
        assert result is None



@pytest.mark.unit
class TestCorrelationEndpoint:

    @pytest.fixture
    def client(self):
        from types import SimpleNamespace

        from fastapi.testclient import TestClient
        from api.auth import get_current_user
        from api.correlation import router
        from fastapi import FastAPI
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1)
        return TestClient(app)

    def test_endpoint_requires_auth(self):
        """Unauthenticated correlation must 401 before handler validation."""
        from fastapi.testclient import TestClient
        from api.correlation import router
        from fastapi import FastAPI

        app = FastAPI()
        app.include_router(router)
        response = TestClient(app).post("/api/correlation/", json={"symbols": []})
        assert response.status_code == 401

    def test_endpoint_requires_auth_for_valid_body(self):
        """Unauthenticated correlation with a valid body must 401, not 200/400."""
        from fastapi.testclient import TestClient
        from api.correlation import router
        from fastapi import FastAPI

        app = FastAPI()
        app.include_router(router)
        response = TestClient(app).post(
            "/api/correlation/", json={"symbols": ["RELIANCE"], "period": -5}
        )
        assert response.status_code == 401

    def test_empty_symbols_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": []})
        assert response.status_code == 400

    def test_whitespace_only_symbols_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": ["  ", ""]})
        assert response.status_code == 400

    def test_invalid_timeframe_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": ["RELIANCE"], "timeframe": "weekly"})
        assert response.status_code == 400

    def test_invalid_period_unit_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": ["RELIANCE"], "period_unit": "weeks"})
        assert response.status_code == 400

    def test_negative_period_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": ["RELIANCE"], "period": -5})
        assert response.status_code == 400

    def test_zero_period_returns_400(self, client):
        response = client.post("/api/correlation/", json={"symbols": ["RELIANCE"], "period": 0})
        assert response.status_code == 400

    def test_valid_request_with_mocked_api(self, client, monkeypatch, isolated_cache):
        idx = pd.date_range("2026-04-01", periods=30, freq="1D")
        df = pd.DataFrame({
            "open": np.arange(100.0, 130.0),
            "high": np.arange(101.0, 131.0),
            "low": np.arange(99.0, 129.0),
            "close": np.arange(100.0, 130.0),
            "volume": [1000] * 30,
        }, index=idx)

        with patch(
            "market_data.market_data.fetch_candles_for_timeframe", return_value=df
        ):
            response = client.post("/api/correlation/", json={
                "symbols": ["RELIANCE", "TCS"],
                "timeframe": "daily",
                "period": 30,
                "period_unit": "days",
            })

        assert response.status_code == 200
        body = response.json()
        assert "matrix" in body
        assert "symbols" in body
        assert "normalized" in body
        assert "cached" in body
        assert body["symbols"] == ["RELIANCE", "TCS"]
        assert body["dropped_symbols"] == []
        assert body["pair_counts"] == [[30, 30], [30, 30]]
        assert body["method"] == "log-returns"
        assert body["cached"] is False
        assert body["warning"] is None
        assert body["meta"]["timeframe"] == "daily"
        assert body["meta"]["data_points"] == 30

    def test_endpoint_constant_series_returns_null_cells(self, client, monkeypatch, isolated_cache):
        idx = pd.date_range("2026-04-01", periods=30, freq="1D")
        df = pd.DataFrame({
            "open": [100.0] * 30,
            "high": [100.0] * 30,
            "low": [100.0] * 30,
            "close": [100.0] * 30,
            "volume": [1000] * 30,
        }, index=idx)

        with patch(
            "market_data.market_data.fetch_candles_for_timeframe", return_value=df
        ):
            response = client.post("/api/correlation/", json={
                "symbols": ["RELIANCE", "TCS"],
                "timeframe": "daily",
                "period": 30,
                "period_unit": "days",
            })

        assert response.status_code == 200
        body = response.json()
        assert body["symbols"] == ["RELIANCE", "TCS"]
        assert body["dropped_symbols"] == []
        assert body["pair_counts"] == [[30, 30], [30, 30]]
        assert len(body["matrix"]) == 2
        assert all(len(row) == 2 for row in body["matrix"])
        # JSON null on the wire parses to None — undefined, not 0.0.
        for row in body["matrix"]:
            for cell in row:
                assert cell is None

    def test_more_than_twenty_symbols_returns_400(self, client):
        symbols = [f"SYM{i}" for i in range(21)]
        response = client.post("/api/correlation/", json={"symbols": symbols})
        assert response.status_code == 400

    def test_exactly_twenty_symbols_is_not_capped(self, client, isolated_cache):
        with patch(
            "market_data.market_data.fetch_candles_for_timeframe", return_value=None
        ):
            response = client.post(
                "/api/correlation/",
                json={"symbols": [f"SYM{i}" for i in range(20)]},
            )
        assert response.status_code == 200
        body = response.json()
        assert body["symbols"] == []
        assert len(body["dropped_symbols"]) == 20

    def test_dropped_symbol_is_reported(self, client, monkeypatch, isolated_cache):
        idx = pd.date_range("2026-04-01", periods=30, freq="1D")
        df = pd.DataFrame({"close": np.arange(100.0, 130.0)}, index=idx)

        def fake_fetch(symbol, timeframe, **kwargs):
            return df if symbol == "RELIANCE" else None

        with patch("market_data.market_data.fetch_candles_for_timeframe", fake_fetch):
            response = client.post("/api/correlation/", json={
                "symbols": ["RELIANCE", "TCS"],
                "timeframe": "daily",
                "period": 30,
                "period_unit": "days",
            })

        assert response.status_code == 200
        body = response.json()
        assert body["symbols"] == ["RELIANCE"]
        assert body["dropped_symbols"] == ["TCS"]
        assert body["matrix"] == [[1.0]]
        assert body["pair_counts"] == [[30]]
        assert body["method"] == "log-returns"
        assert list(body["normalized"].keys()) == ["RELIANCE"]

    def test_cache_hit_returns_cached_true(self, client, monkeypatch, isolated_cache):
        cached_data = {
            "matrix": [[1.0, 0.8], [0.8, 1.0]],
            "symbols": ["RELIANCE", "TCS"],
            "dropped_symbols": [],
            "pair_counts": [[30, 30], [30, 30]],
            "normalized": {},
            "method": "log-returns",
            "warning": None,
            "meta": {"start_date": "2026-04-01", "end_date": "2026-04-30", "data_points": 30, "timeframe": "daily"},
            "cached": False,
        }
        mod._write_cache("RELIANCE_TCS_daily_30_days", cached_data)

        response = client.post("/api/correlation/", json={
            "symbols": ["RELIANCE", "TCS"],
            "timeframe": "daily",
            "period": 30,
            "period_unit": "days",
        })

        assert response.status_code == 200
        body = response.json()
        assert body["cached"] is True
        assert body["matrix"] == [[1.0, 0.8], [0.8, 1.0]]
        assert body["pair_counts"] == [[30, 30], [30, 30]]
        assert body["method"] == "log-returns"
        assert body["meta"]["timeframe"] == "daily"

    def test_cache_hit_reorders_matrix_to_requested_order(self, client, isolated_cache):
        # Stored under sorted key in RELIANCE/TCS/INFY order; request a
        # different order of the same set — rows/cols must follow the request.
        point = [{"timestamp": "2026-04-01", "value": 0.0}]
        cached_data = {
            "matrix": [[1.0, 0.1, 0.2], [0.1, 1.0, 0.3], [0.2, 0.3, 1.0]],
            "symbols": ["RELIANCE", "TCS", "INFY"],
            "dropped_symbols": [],
            "pair_counts": [[30, 29, 28], [29, 30, 27], [28, 27, 30]],
            "normalized": {"RELIANCE": point, "TCS": point, "INFY": point},
            "method": "log-returns",
            "warning": None,
            "meta": {"start_date": "2026-04-01", "end_date": "2026-04-30", "data_points": 30, "timeframe": "daily"},
            "cached": False,
        }
        mod._write_cache("INFY_RELIANCE_TCS_daily_30_days", cached_data)

        response = client.post("/api/correlation/", json={
            "symbols": ["INFY", "RELIANCE", "TCS"],
            "timeframe": "daily",
            "period": 30,
            "period_unit": "days",
        })

        assert response.status_code == 200
        body = response.json()
        assert body["cached"] is True
        assert body["symbols"] == ["INFY", "RELIANCE", "TCS"]
        assert body["dropped_symbols"] == []
        assert body["matrix"] == [[1.0, 0.2, 0.3], [0.2, 1.0, 0.1], [0.3, 0.1, 1.0]]
        assert body["pair_counts"] == [[30, 28, 27], [28, 30, 29], [27, 29, 30]]
        assert list(body["normalized"].keys()) == ["INFY", "RELIANCE", "TCS"]

    def test_insufficient_data_returns_warning(self, client, monkeypatch, isolated_cache):
        with patch(
            "market_data.market_data.fetch_candles_for_timeframe", return_value=None
        ):
            response = client.post("/api/correlation/", json={
                "symbols": ["RELIANCE", "TCS"],
                "timeframe": "daily",
                "period": 30,
                "period_unit": "days",
            })

        assert response.status_code == 200
        body = response.json()
        assert "warning" in body
        assert body["matrix"] == []
        assert body["symbols"] == []
        assert body["dropped_symbols"] == ["RELIANCE", "TCS"]
        assert body["pair_counts"] == []
        assert body["method"] == "log-returns"
        assert body["meta"] == {
            "start_date": None, "end_date": None, "data_points": 0, "timeframe": "daily",
        }

    def test_gateway_resolves_the_client(self, client, monkeypatch, isolated_cache):
        seen = {}

        def fake_fetch(symbol, timeframe, **kwargs):
            seen["api_client"] = kwargs.get("api_client")
            return None

        with patch("market_data.market_data.fetch_candles_for_timeframe", fake_fetch):
            response = client.post("/api/correlation/", json={"symbols": ["RELIANCE"]})

        assert response.status_code == 200
        assert seen["api_client"] is None

    def test_missing_analytics_token_returns_503(self, auth_client, monkeypatch, isolated_cache):
        # Full-app client (root conftest): the structured shape comes from the
        # app-level handler in api_server_fastapi.py, which the isolated
        # router-only app above does not carry.
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)

        response = auth_client.post("/api/correlation/", json={"symbols": ["RELIANCE"]})
        assert response.status_code == 503
        # Structured 503: stable code + human guidance, no operator env var.
        detail = response.json()["detail"]
        assert detail["code"] == "upstox_credential_missing"
        assert detail["message"]
        assert detail["hint"]
        assert "UPSTOX_ANALYTICS_TOKEN" not in response.text


@pytest.mark.unit
class TestEventLoopOffload:
    """The endpoint's cache file I/O must not run on the event loop."""

    def test_blocking_cache_read_does_not_starve_loop(self, isolated_cache, monkeypatch):
        import asyncio
        from types import SimpleNamespace

        def blocking_read(key):
            time.sleep(0.5)
            return None

        async def fake_fetch(*args, **kwargs):
            return None

        monkeypatch.setattr(mod, "_read_cache", blocking_read)
        monkeypatch.setattr(mod, "_fetch_symbol_data", fake_fetch)
        body = mod.CorrelationRequest(
            symbols=["RELIANCE", "TCS"], timeframe="daily",
            period=30, period_unit="days",
        )

        async def go():
            return await mod.compute_correlation(body, user=SimpleNamespace(id=1))

        async def run():
            order = []
            task = asyncio.ensure_future(go())

            async def watch():
                await task
                order.append("run")

            watcher = asyncio.ensure_future(watch())
            await asyncio.sleep(0.05)
            for _ in range(5):
                await asyncio.sleep(0)
            order.append("probe")
            await watcher
            return order

        assert asyncio.run(run()) == ["probe", "run"]
