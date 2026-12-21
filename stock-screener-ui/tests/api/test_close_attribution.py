"""Tests for the close-attribution endpoint (``GET /api/reports/close-attribution``).

All upstream candle fetches are stubbed at ``close_attribution.get`` and the
clock at ``close_attribution._now_ist`` — no network, no sleeps.
"""

from __future__ import annotations

import re
import sys
from contextlib import ExitStack, contextmanager
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from urllib.parse import unquote

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

import config
from api.reports_api import close_attribution as ca
from api.reports_api.movers import (
    NIFTY50_SYMBOLS,
    NIFTY50_WEIGHTS,
    _select_index_constituents,
)

pytestmark = pytest.mark.unit

IST = config.IST
TODAY = "2026-12-18"
PAST = "2026-12-17"
PRIOR = "2026-12-16"
NOW_AFTER_CLOSE = datetime(2026, 12, 18, 16, 5, tzinfo=IST)
NOW_BEFORE_CLOSE = datetime(2026, 12, 18, 10, 0, tzinfo=IST)
PENDING_MESSAGE = "Close attribution is available after the final close (15:39 IST)."
INDEX_MINUTES = {"15:15": 24950.0, "15:29": 25000.0, "15:39": 25100.0}
INDEX_REF = 25000.0

EXPECTED_KEYS = {
    "index", "date", "window", "window_label", "from_time", "to_time", "as_of",
    "status", "message", "stale", "source", "weights_source", "weights_available",
    "index_ref", "index_close", "index_points", "index_change_pct",
    "attributed_points", "residual_points", "weight_coverage_pct", "coverage", "rows",
}
EXPECTED_ROW_KEYS = {
    "symbol", "ref_price", "close_price", "change_pct", "weight_pct",
    "contribution_points",
}
NULLABLE_POINT_FIELDS = (
    "index_ref", "index_close", "index_points", "index_change_pct",
    "attributed_points", "residual_points", "weight_coverage_pct",
)


@pytest.fixture(scope="module")
def client():
    from api_server_fastapi import app

    return TestClient(app)


@pytest.fixture(autouse=True)
def _clean_cache():
    ca._clear_cache()
    yield
    ca._clear_cache()


def _candles_payload(session_date: str, minutes: dict[str, float]) -> dict:
    rows = [
        [f"{session_date}T{hhmm}:00+05:30", close, close, close, close, 1000, 0]
        for hhmm, close in minutes.items()
    ]
    return {"data": {"candles": rows}}


def _session_date_for_path(path: str) -> str:
    if "/intraday/" in path:
        return TODAY
    return path.rstrip("/").split("/")[-1]


def _symbol_from_path(path: str):
    match = re.search(r"NSE_EQ\|([^/]+)", unquote(path))
    return match.group(1) if match else None


def _default_constituent_minutes(index: str) -> dict[str, dict[str, float]]:
    symbols, _, _ = _select_index_constituents(index)
    minutes: dict[str, dict[str, float]] = {}
    for i, sym in enumerate(symbols):
        ref = 100.0 + i * 0.5
        minutes[sym] = {
            "15:15": ref - 0.5,
            "15:29": ref,
            "15:39": ref + ((i % 7) - 3),
        }
    return minutes


def _make_fake_get(
    index_minutes: dict[str, float] | None = None,
    constituent_minutes: dict[str, dict[str, float]] | None = None,
    *,
    raise_for_index: bool = False,
    index_session_date: str | None = None,
    constituent_session_date: str | None = None,
    omit_symbols: tuple[str, ...] = (),
):
    calls: list[str] = []

    def fake_get(path: str, **kwargs):
        calls.append(path)
        session = _session_date_for_path(path)
        if "NSE_INDEX" in path or "BSE_INDEX" in path:
            if raise_for_index:
                raise RuntimeError("upstream down")
            return _candles_payload(
                index_session_date or session, dict(index_minutes or {})
            )
        sym = _symbol_from_path(path)
        if sym is None or sym in omit_symbols:
            return {"data": {"candles": []}}
        minutes = (constituent_minutes or {}).get(sym) or {}
        return _candles_payload(constituent_session_date or session, minutes)

    return fake_get, calls


@contextmanager
def _mock_upstream(fake_get, now: datetime):
    with ExitStack() as stack:
        stack.enter_context(patch.object(ca, "get", fake_get))
        stack.enter_context(
            patch.object(
                ca,
                "_resolve_instrument_keys",
                lambda syms: {s: f"NSE_EQ|{s}" for s in syms},
            )
        )
        stack.enter_context(patch.object(ca, "_now_ist", return_value=now))
        yield


def _expected_change_and_contribution(symbol, minutes_by_symbol, ref_key="15:29"):
    minutes = minutes_by_symbol[symbol]
    ref = minutes[ref_key]
    raw = (minutes["15:39"] - ref) / ref * 100.0
    contribution = round(
        INDEX_REF * (NIFTY50_WEIGHTS[symbol] / 100.0) * (raw / 100.0), 2
    )
    return round(raw, 2), contribution


class TestPureHelpers:
    def test_pick_price_exact(self):
        minutes = {"15:29": 100.0, "15:39": 101.0}
        assert ca._pick_price(minutes, "15:29") == 100.0

    def test_pick_price_fallback_latest_before_target(self):
        minutes = {"15:27": 99.0, "15:29": 100.0}
        assert ca._pick_price(minutes, "15:39") == 100.0

    def test_pick_price_missing_and_empty(self):
        assert ca._pick_price({"15:40": 102.0}, "15:39") is None
        assert ca._pick_price({}, "15:39") is None

    def test_parse_candles_filters_date_and_bad_closes(self):
        payload = {
            "data": {
                "candles": [
                    [f"{TODAY}T15:29:00+05:30", 100, 100, 100, 100.0, 1, 0],
                    [f"{PRIOR}T15:29:00+05:30", 999, 999, 999, 999.0, 1, 0],
                    ["2026-12-18T10:09:00+00:00", 101, 101, 101, 101.0, 1, 0],
                    [f"{TODAY}T15:30:00+05:30", 0, 0, 0, 0.0, 1, 0],
                    [f"{TODAY}T15:31:00+05:30", 1, 1, 1, float("nan"), 1, 0],
                    [f"{TODAY}T15:29:45+05:30", 100.5, 100.5, 100.5, 100.5, 1, 0],
                    [f"{TODAY}T15:29:10+05:30", 111, 111, 111, 111.0, 1, 0],
                ]
            }
        }
        # 10:09 UTC is 15:39 IST; the 15:29 duplicate prefers the newest second.
        assert ca._parse_candles(payload, TODAY) == {"15:29": 100.5, "15:39": 101.0}
        assert ca._parse_candles(payload, PAST) == {}

    def test_math_helpers(self):
        assert ca._compute_change_pct(100.0, 101.0) == (1.0, 1.0)
        assert ca._compute_change_pct(200.0, 190.0) == (-5.0, -5.0)
        assert ca._compute_points(25000.0, 25100.0) == (100.0, 0.4)
        assert ca._compute_contribution_points(25000.0, 10.0, 2.0) == 50.0
        assert ca._compute_contribution_points(25000.0, 10.0, -1.0) == -25.0
        rows = [{"contribution_points": 30.25}, {"contribution_points": -10.5}]
        assert ca._compute_attribution(100.0, rows) == (19.75, 80.25)
        assert ca._weight_coverage_pct(["A", "B"], {"A": 25.0, "B": 75.0}, ["A"]) == 25.0
        assert ca._weight_coverage_pct(["A"], {}, ["A"]) is None
        assert ca._coverage_ok(25, 50) is True
        assert ca._coverage_ok(24, 50) is False
        assert ca._coverage_ok(0, 50) is False

    def test_safe_float_finite_only(self):
        assert ca._safe_float("12.5") == 12.5
        assert ca._safe_float("nan") is None
        assert ca._safe_float(float("inf")) is None
        assert ca._safe_float(None) is None
        assert ca._safe_float("abc") is None

    def test_candle_path_encoding(self):
        assert (
            ca._candle_path("NSE_INDEX|Nifty 50", TODAY, True)
            == "/historical-candle/intraday/NSE_INDEX%7CNifty%2050/minutes/1"
        )
        assert (
            ca._candle_path("BSE_INDEX|SENSEX", PAST, False)
            == f"/historical-candle/BSE_INDEX%7CSENSEX/minutes/1/{PAST}/{PAST}"
        )


class TestValidation:
    def test_invalid_index(self, client):
        def no_network(path, **kwargs):  # pragma: no cover - guard only
            raise AssertionError("network must not be called")

        with _mock_upstream(no_network, NOW_AFTER_CLOSE):
            resp = client.get("/api/reports/close-attribution?index=BANKNIFTY")
        assert resp.status_code == 400
        assert resp.json()["detail"] == "Invalid index: BANKNIFTY. Use NIFTY or SENSEX."

    def test_missing_index_is_422(self, client):
        resp = client.get("/api/reports/close-attribution")
        assert resp.status_code == 422

    def test_invalid_window(self, client):
        def no_network(path, **kwargs):  # pragma: no cover - guard only
            raise AssertionError("network must not be called")

        with _mock_upstream(no_network, NOW_AFTER_CLOSE):
            resp = client.get(
                "/api/reports/close-attribution?index=NIFTY&window=5m"
            )
        assert resp.status_code == 400
        assert "Invalid window" in resp.json()["detail"]

    @pytest.mark.parametrize("bad_date", ["18-12-2026", "2026-13-40", "20261218"])
    def test_invalid_date_format(self, client, bad_date):
        def no_network(path, **kwargs):  # pragma: no cover - guard only
            raise AssertionError("network must not be called")

        with _mock_upstream(no_network, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={bad_date}"
            )
        assert resp.status_code == 400
        assert "Invalid date" in resp.json()["detail"]

    def test_future_date_rejected(self, client):
        def no_network(path, **kwargs):  # pragma: no cover - guard only
            raise AssertionError("network must not be called")

        with _mock_upstream(no_network, NOW_AFTER_CLOSE):
            resp = client.get(
                "/api/reports/close-attribution?index=NIFTY&date=2026-12-19"
            )
        assert resp.status_code == 400
        assert "future" in resp.json()["detail"]


class TestAvailable:
    def test_nifty_available_cas(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=nifty&date={TODAY}&window=cas"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert set(data.keys()) == EXPECTED_KEYS
        assert data["index"] == "NIFTY"
        assert data["date"] == TODAY
        assert data["window"] == "cas"
        assert data["window_label"] == "CAS"
        assert data["from_time"] == "15:29"
        assert data["to_time"] == "15:39"
        assert data["as_of"] == NOW_AFTER_CLOSE.isoformat()
        assert data["status"] == "available"
        assert data["message"] is None
        assert data["stale"] is False
        assert data["source"] == (
            "Upstox V3 minutes/1 (constituents + NIFTY 50) · "
            "NIFTY50_WEIGHTS (Tickertape 2026-10-15)"
        )
        assert data["weights_source"] == "NIFTY50_WEIGHTS (Tickertape 2026-10-15)"
        assert data["weights_available"] is True
        assert data["index_ref"] == 25000.0
        assert data["index_close"] == 25100.0
        assert data["index_points"] == 100.0
        assert data["index_change_pct"] == 0.4
        assert data["coverage"] == {"requested": 50, "with_data": 50, "missing": []}

        rows = data["rows"]
        assert len(rows) == 50
        expected_contrib = {}
        for row in rows:
            assert set(row.keys()) == EXPECTED_ROW_KEYS
            exp_change, exp_contrib = _expected_change_and_contribution(
                row["symbol"], minutes
            )
            expected_contrib[row["symbol"]] = exp_contrib
            assert row["ref_price"] == minutes[row["symbol"]]["15:29"]
            assert row["close_price"] == minutes[row["symbol"]]["15:39"]
            assert row["change_pct"] == exp_change
            assert row["weight_pct"] == round(NIFTY50_WEIGHTS[row["symbol"]], 2)
            assert row["contribution_points"] == exp_contrib

        contributions = [row["contribution_points"] for row in rows]
        assert contributions == sorted(contributions)
        attributed = round(sum(expected_contrib.values()), 2)
        assert data["attributed_points"] == attributed
        assert data["residual_points"] == round(100.0 - attributed, 2)
        assert data["weight_coverage_pct"] == 100.0

        assert len(calls) == 51
        assert any("NSE_INDEX%7CNifty%2050" in p for p in calls)
        assert all("/intraday/" in p for p in calls)
        fetched = {_symbol_from_path(p) for p in calls if "NSE_EQ" in unquote(p)}
        assert fetched == set(NIFTY50_SYMBOLS)

    def test_defaults_to_today_and_cas_window(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get("/api/reports/close-attribution?index=NIFTY")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["date"] == TODAY
        assert data["window"] == "cas"
        assert data["from_time"] == "15:29"

    def test_nifty_available_15m_window(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=15m"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["window"] == "15m"
        assert data["window_label"] == "15M"
        assert data["from_time"] == "15:15"
        assert data["index_ref"] == 24950.0
        assert data["index_points"] == 150.0
        assert data["index_change_pct"] == 0.6
        for row in data["rows"]:
            assert row["ref_price"] == minutes[row["symbol"]]["15:15"]

    def test_sensex_weights_unavailable_rows_still_populated(self, client):
        minutes = _default_constituent_minutes("SENSEX")
        fake_get, _calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=SENSEX&date={TODAY}&window=cas"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == "available"
        assert data["weights_available"] is False
        assert data["weights_source"] is None
        assert data["source"] == (
            "Upstox V3 minutes/1 (constituents + SENSEX 30) · "
            "SENSEX 30 names only (no verified weights)"
        )
        assert data["index_points"] == 100.0
        assert data["attributed_points"] is None
        assert data["residual_points"] is None
        assert data["weight_coverage_pct"] is None
        assert data["coverage"] == {"requested": 30, "with_data": 30, "missing": []}
        assert len(data["rows"]) == 30
        changes = []
        for row in data["rows"]:
            assert row["weight_pct"] is None
            assert row["contribution_points"] is None
            assert row["ref_price"] == minutes[row["symbol"]]["15:29"]
            assert row["close_price"] == minutes[row["symbol"]]["15:39"]
            changes.append(row["change_pct"])
        assert changes == sorted(changes)

    def test_partial_coverage_minority_missing(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        omit = ("HDFCBANK", "TCS")
        fake_get, _calls = _make_fake_get(
            INDEX_MINUTES, minutes, omit_symbols=omit
        )
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        expected_missing = [s for s in NIFTY50_SYMBOLS if s in omit]
        assert data["coverage"] == {
            "requested": 50,
            "with_data": 48,
            "missing": expected_missing,
        }
        assert len(data["rows"]) == 48
        total_weight = sum(NIFTY50_WEIGHTS.values())
        covered = total_weight - sum(NIFTY50_WEIGHTS[s] for s in omit)
        assert data["weight_coverage_pct"] == round(100.0 * covered / total_weight, 1)


class TestPendingAndEmpty:
    def test_pending_before_close_empty_index(self, client):
        fake_get, _calls = _make_fake_get({}, {})
        with _mock_upstream(fake_get, NOW_BEFORE_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == "pending"
        assert data["message"] == PENDING_MESSAGE
        assert data["rows"] == []
        assert data["stale"] is False
        assert data["as_of"] == NOW_BEFORE_CLOSE.isoformat()
        for field in NULLABLE_POINT_FIELDS:
            assert data[field] is None
        assert data["coverage"]["requested"] == 50
        assert data["coverage"]["with_data"] == 0

    def test_pending_before_close_even_with_partial_data(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_BEFORE_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=15m"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == "pending"
        assert data["message"] == PENDING_MESSAGE
        assert data["rows"] == []

    def test_empty_past_date(self, client):
        fake_get, _calls = _make_fake_get({}, {})
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["status"] == "empty"
        assert data["message"] == f"No session data for {PAST}."
        assert data["rows"] == []
        for field in NULLABLE_POINT_FIELDS:
            assert data[field] is None


class TestUnavailable:
    def test_503_when_index_fetch_raises(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(
            INDEX_MINUTES, minutes, raise_for_index=True
        )
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
        assert resp.status_code == 503
        detail = resp.json()["detail"]
        assert detail["code"] == "close_attribution_unavailable"
        assert detail["message"]

    def test_503_when_coverage_below_threshold(self, client):
        fake_get, _calls = _make_fake_get(INDEX_MINUTES, {})
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
        assert resp.status_code == 503
        assert resp.json()["detail"]["code"] == "close_attribution_unavailable"

    def test_503_when_index_ref_and_close_missing_past(self, client):
        fake_get, _calls = _make_fake_get({"15:45": 25000.0}, {})
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
        assert resp.status_code == 503
        assert resp.json()["detail"]["code"] == "close_attribution_unavailable"


class TestCache:
    def test_cache_keyed_by_index_date_window(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, calls = _make_fake_get(INDEX_MINUTES, minutes)
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            first = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
            assert first.status_code == 200, first.text
            assert len(calls) == 51

            second = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
            assert second.status_code == 200
            assert second.json() == first.json()
            assert len(calls) == 51

            other_window = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=15m"
            )
            assert other_window.status_code == 200
            assert other_window.json()["from_time"] == "15:15"
            assert len(calls) == 102

            past = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
            assert past.status_code == 200
            assert len(calls) == 153
            assert any(f"/minutes/1/{PAST}/{PAST}" in p for p in calls)

            past_again = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={PAST}&window=cas"
            )
            assert past_again.status_code == 200
            assert len(calls) == 153


class TestNoCrossDateLeakage:
    def test_index_prior_date_only_never_available(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(
            INDEX_MINUTES, minutes, index_session_date=PRIOR
        )
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            after = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
        assert after.status_code == 200, after.text
        assert after.json()["status"] == "empty"
        assert after.json()["message"] == f"No session data for {TODAY}."
        assert after.json()["rows"] == []

        with _mock_upstream(fake_get, NOW_BEFORE_CLOSE):
            before = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=15m"
            )
        assert before.status_code == 200, before.text
        assert before.json()["status"] == "pending"
        assert before.json()["rows"] == []

    def test_constituent_prior_date_only_is_unavailable(self, client):
        minutes = _default_constituent_minutes("NIFTY")
        fake_get, _calls = _make_fake_get(
            INDEX_MINUTES, minutes, constituent_session_date=PRIOR
        )
        with _mock_upstream(fake_get, NOW_AFTER_CLOSE):
            resp = client.get(
                f"/api/reports/close-attribution?index=NIFTY&date={TODAY}&window=cas"
            )
        assert resp.status_code == 503
        assert resp.json()["detail"]["code"] == "close_attribution_unavailable"
