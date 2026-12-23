"""
Tests for Options API endpoints.

Tests the /api/options endpoints which provide option chain data,
quantitative analysis (Max Pain, Expected Move), and sentiment.

Test cases cover:
- Quantitative utility logic (Sentiment, Expected Move, Max Pain)
- Option chain transformation
- API endpoint structure and responses
"""

import sys
from pathlib import Path
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api.options import (
    fractional_years_until_expiry,
    get_option_sentiment,
    calculate_expected_move,
    calculate_max_pain,
    transform_option_contract
)

# PR tier: these must run on develop/main PRs, not only the nightly sweep.
pytestmark = pytest.mark.unit


class TestOptionsQuantLogic:
    """
    Test suite for server-side quantitative logic.
    """

    def test_sentiment_logic_all_cases(self):
        """
        Test that sentiment is correctly identified for all Price/OI combinations.
        """
        # Long Buildup: Price Up, OI Up
        assert get_option_sentiment(10.5, 500)["label"] == "LB"
        # Short Buildup: Price Down, OI Up
        assert get_option_sentiment(-5.2, 1000)["label"] == "SB"
        # Short Covering: Price Up, OI Down
        assert get_option_sentiment(8.0, -2000)["label"] == "SC"
        # Long Unwinding: Price Down, OI Down
        assert get_option_sentiment(-3.5, -1500)["label"] == "LU"
        # Neutral: OI change below threshold
        assert get_option_sentiment(100.0, 50)["label"] == "Neutral"

    def test_expected_move_calculation(self):
        """Fractional-years basis: 20000 * 0.20 * sqrt(7/365) ~= 553."""
        import math

        spot = 20000
        result = calculate_expected_move(spot, 20, 7 / 365)

        assert result is not None
        assert result["upper"] > spot
        assert result["lower"] < spot
        assert result["range"] == pytest.approx(
            round(spot * 0.20 * math.sqrt(7 / 365), 2)
        )
        assert result["upper"] == pytest.approx(spot + result["range"], abs=0.01)
        assert result["lower"] == pytest.approx(spot - result["range"], abs=0.01)

    def test_expected_move_fractional_and_floor(self):
        """Sub-day T is honoured (not rounded up to 1 day); T floors at 15 min."""
        import math
        from datetime import datetime, timedelta

        import config

        half_day = calculate_expected_move(20000, 20, 0.5 / 365)
        assert half_day["range"] == pytest.approx(
            round(20000 * 0.20 * math.sqrt(0.5 / 365), 2)
        )
        # The integer-day basis would have given the 1-day move here.
        assert half_day["range"] < 20000 * 0.20 * math.sqrt(1 / 365)

        now = datetime(2026, 3, 10, 10, 30, tzinfo=config.IST)
        expiry = now + timedelta(days=7)
        assert fractional_years_until_expiry(expiry, now) == pytest.approx(7 / 365)
        # Past expiry -> floored to 15 minutes, never zero/negative.
        floor_years = fractional_years_until_expiry(now - timedelta(days=1), now)
        assert floor_years == pytest.approx((15 * 60) / (365 * 24 * 3600))
        floored = calculate_expected_move(20000, 20, 0)
        assert floored["range"] == pytest.approx(
            round(20000 * 0.20 * math.sqrt(floor_years), 2)
        )
        assert floored["range"] > 0

    def test_expected_move_none_without_usable_inputs(self):
        assert calculate_expected_move(20000, None, 7 / 365) is None
        assert calculate_expected_move(20000, 0, 7 / 365) is None
        assert calculate_expected_move(0, 20, 7 / 365) is None
        assert calculate_expected_move(None, 20, 7 / 365) is None
        assert calculate_expected_move(20000, 20, None) is None

    def test_max_pain_calculation(self):
        """
        Test that Max Pain correctly identifies the strike with minimum loss.
        """
        # Symmetrical distribution: Max Pain should be the middle strike
        strike_matrix = [
            {"strike": 100, "ce": {"market_data": {"oi": 1000}}},
            {"strike": 110, "pe": {"market_data": {"oi": 1000}}}
        ]
        max_pain = calculate_max_pain(strike_matrix)
        assert max_pain in [100, 110]

    def test_max_pain_none_without_oi(self):
        """No strikes / no OI -> None, never the 0 sentinel."""
        assert calculate_max_pain([]) is None
        assert calculate_max_pain([
            {"strike": 100, "ce": {"market_data": {"oi": 0}},
             "pe": {"market_data": {"oi": 0}}},
        ]) is None

    def test_contract_transformation(self):
        """
        Test that raw data is transformed into the enriched flattened structure.
        """
        raw_data = {
            "instrument_key": "NSE_FO|123",
            "trading_symbol": "NIFTY26MAR20000CE",
            "market_data": {
                "ltp": 150,
                "oi": 5000,
                "prev_oi": 4000,
                "bid_price": 145
            }
        }
        transformed = transform_option_contract(raw_data, 20000, "CE")

        assert transformed["instrument_type"] == "CE"
        assert transformed["sentiment"]["label"] == "LB"
        assert transformed["strike_price"] == 20000


class TestOptionsChainFieldPassthrough:
    """
    Test that every field Upstox's /option/chain returns is passed through
    (quote depth, prev close, PoP, per-strike PCR).
    """

    def test_transform_passes_quote_depth_fields(self):
        raw_data = {
            "instrument_key": "NSE_FO|123",
            "trading_symbol": "NIFTY26MAR25000CE",
            "expiry": "2026-03-17",
            "market_data": {
                "ltp": 100,
                "volume": 1000,
                "oi": 5000,
                "close_price": 95.5,
                "bid_price": 99,
                "bid_qty": 1125,
                "ask_price": 101,
                "ask_qty": 2150,
                "prev_oi": 4000,
            },
            "option_greeks": {
                "delta": 0.5, "gamma": 0.01, "vega": 10,
                "theta": -2, "iv": 15, "pop": 40.56,
            },
        }
        transformed = transform_option_contract(raw_data, 25000, "CE")

        md = transformed["market_data"]
        assert md["close_price"] == 95.5
        assert md["bid_qty"] == 1125
        assert md["ask_qty"] == 2150
        assert transformed["option_greeks"]["pop"] == 40.56

    def test_transform_defaults_missing_quote_fields(self):
        """Old/cached payloads without the new fields default to 0 (backward compatible)."""
        raw_data = {
            "instrument_key": "NSE_FO|123",
            "trading_symbol": "NIFTY26MAR25000CE",
            "market_data": {"ltp": 100, "oi": 1000, "prev_oi": 500},
            "option_greeks": {"delta": 0.5, "iv": 15},
        }
        transformed = transform_option_contract(raw_data, 25000, "CE")

        md = transformed["market_data"]
        assert md["close_price"] == 0
        assert md["bid_qty"] == 0
        assert md["ask_qty"] == 0
        assert transformed["option_greeks"]["pop"] == 0

    def test_transform_oi_change_and_pct(self):
        raw = {
            "instrument_key": "NSE_FO|123",
            "trading_symbol": "NIFTY26MAR25000CE",
            "market_data": {"ltp": 100, "oi": 5000, "prev_oi": 4000},
            "option_greeks": {"delta": 0.5, "iv": 15},
        }
        out = transform_option_contract(raw, 25000, "CE")
        assert out["oi_change"] == 1000
        assert out["oi_change_pct"] == pytest.approx(25.0)
        assert out["market_data"]["oi_change"] == 1000
        assert out["market_data"]["oi_change_pct"] == pytest.approx(25.0)

    def test_transform_oi_change_nullable_when_prev_missing(self):
        """Missing/None prev_oi -> both None; prev_oi=0 -> change only."""
        base = {
            "instrument_key": "NSE_FO|123",
            "trading_symbol": "NIFTY26MAR25000CE",
            "option_greeks": {"delta": 0.5, "iv": 15},
        }
        for md in (
            {"ltp": 100, "oi": 5000},                       # prev_oi absent
            {"ltp": 100, "oi": 5000, "prev_oi": None},      # prev_oi None
        ):
            out = transform_option_contract(
                {**base, "market_data": md}, 25000, "CE"
            )
            assert out["oi_change"] is None
            assert out["oi_change_pct"] is None
            assert out["market_data"]["oi_change"] is None
            assert out["market_data"]["oi_change_pct"] is None

        out = transform_option_contract(
            {**base, "market_data": {"ltp": 100, "oi": 5000, "prev_oi": 0}},
            25000, "CE",
        )
        assert out["oi_change"] == 5000
        assert out["oi_change_pct"] is None

    def test_chain_row_carries_per_strike_pcr(self, client: TestClient):
        """Per-strike PCR from Upstox is exposed on each chain row."""
        from unittest.mock import patch, AsyncMock
        mock_data = {
            "status": "success",
            "underlying_spot_price": 25000,
            "data": [
                {
                    "strike_price": 25000,
                    "pcr": 1.25,
                    "call_options": {
                        "instrument_key": "NSE_FO|123",
                        "trading_symbol": "NIFTY26MAR25000CE",
                        "expiry": "2026-03-17",
                        "market_data": {
                            "ltp": 100, "oi": 1000, "prev_oi": 500, "volume": 1000,
                            "bid_price": 99, "bid_qty": 50, "ask_price": 101,
                            "ask_qty": 60, "close_price": 98,
                        },
                        "option_greeks": {"delta": 0.5, "gamma": 0.01, "vega": 10, "theta": -2, "iv": 15, "pop": 40.0},
                    },
                    "put_options": {
                        "instrument_key": "NSE_FO|124",
                        "trading_symbol": "NIFTY26MAR25000PE",
                        "expiry": "2026-03-17",
                        "market_data": {"ltp": 100, "oi": 1250, "prev_oi": 500, "volume": 1000, "bid_price": 99, "ask_price": 101},
                        "option_greeks": {"delta": -0.5, "gamma": 0.01, "vega": 10, "theta": -2, "iv": 15},
                    },
                }
            ],
        }
        with patch("api.options.fetch_upstox", new_callable=AsyncMock, return_value=mock_data):
            response = client.get("/api/options/chain/NIFTY?expiry=2026-03-17")
            assert response.status_code == 200
            data = response.json()
            assert data["chain"][0]["pcr"] == 1.25
            ce_md = data["chain"][0]["ce"]["market_data"]
            assert ce_md["close_price"] == 98
            assert ce_md["bid_qty"] == 50
            assert ce_md["ask_qty"] == 60
            assert data["chain"][0]["ce"]["option_greeks"]["pop"] == 40.0
            assert ce_md["ltp"] == 100
            assert ce_md["oi"] == 1000


class TestOptionsEndpoints:
    """
    Test suite for Options API endpoints (Integration).
    """

    def test_get_underlyings(self, client: TestClient):
        """
        Test retrieving list of available indices.
        """
        response = client.get("/api/options/underlyings")
        assert response.status_code == 200
        data = response.json()
        assert "underlyings" in data
        assert any(u["symbol"] == "NIFTY" for u in data["underlyings"])

    def test_get_expiries(self, client: TestClient, monkeypatch):
        """
        Test retrieving expiry dates for NIFTY (mocked upstream, no live call).
        """
        from datetime import datetime, timedelta
        from unittest.mock import AsyncMock, patch

        import config

        base = datetime.now(config.IST).date()
        dates = [(base + timedelta(days=n)).isoformat() for n in (10, 30)]
        mock_data = {
            "status": "success",
            "data": [
                {"expiry": d, "weekly": i == 0, "instrument_type": "CE"}
                for i, d in enumerate(dates)
            ],
        }
        # Avoid the instrument-master load; the contract shape is what matters.
        monkeypatch.setattr(
            "api.options.get_instrument_key", lambda s: "NSE_INDEX|Nifty 50"
        )
        with patch("api.options.fetch_upstox", new_callable=AsyncMock, return_value=mock_data):
            response = client.get("/api/options/expiries/NIFTY")
        assert response.status_code == 200
        data = response.json()
        assert data["underlying"] == "NIFTY"
        assert [e["date"] for e in data["expiries"]] == dates

    def test_get_expiries_resolves_instrument_key_off_the_event_loop(
        self, client: TestClient, monkeypatch
    ):
        """The stock-level key lookup can decode the 48 MB master: never inline."""
        import threading
        from unittest.mock import patch

        threads = {}

        def fake_key(underlying):
            threads["key"] = threading.current_thread()
            return "NSE_INDEX|Nifty 50"

        async def fake_fetch(*args, **kwargs):
            threads["loop"] = threading.current_thread()
            return {"status": "success", "data": []}

        monkeypatch.setattr("api.options.get_instrument_key", fake_key)
        with patch("api.options.fetch_upstox", new=fake_fetch):
            response = client.get("/api/options/expiries/OFFLOOP")

        assert response.status_code == 200
        assert threads["key"] is not threads["loop"]

    def test_get_expiries_missing_token_is_503(self, client: TestClient, monkeypatch):
        """
        No UPSTOX_ANALYTICS_TOKEN and no cached listing -> structured 503.
        """
        # Distinct underlying so a listing cached by an earlier test cannot mask it.
        monkeypatch.setattr(
            "api.options.get_instrument_key", lambda s: "NSE_INDEX|Nifty 50"
        )
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
        response = client.get("/api/options/expiries/ZZZNOTOKEN")
        assert response.status_code == 503
        detail = response.json()["detail"]
        assert detail["code"] == "upstox_credential_missing"
        assert detail["message"] == "Upstox isn't connected, so live market data can't load."
        assert detail["hint"] == "Reconnect Upstox in Settings → Brokers, then retry."
        assert "UPSTOX_ANALYTICS_TOKEN" not in str(detail)

    def test_get_positions_requires_auth(self, auth_client: TestClient):
        """Real-account CE/PE positions: unauthenticated callers get 401 and
        the broker layer is never touched; authenticated shape is preserved."""
        from unittest.mock import AsyncMock, patch

        from api.auth import get_current_user

        mock_data = {
            "status": "success",
            "data": [
                {"instrument_type": "CE", "trading_symbol": "NIFTY CE"},
                {"instrument_type": "PE", "trading_symbol": "NIFTY PE"},
                {"instrument_type": "EQ", "trading_symbol": "RELIANCE"},
            ],
        }
        with patch(
            "api.options.fetch_upstox", new_callable=AsyncMock, return_value=mock_data
        ) as mock_fetch:
            override = auth_client.app.dependency_overrides.pop(get_current_user, None)
            try:
                resp = auth_client.get("/api/options/positions")
                assert resp.status_code == 401
                mock_fetch.assert_not_called()
            finally:
                if override is not None:
                    auth_client.app.dependency_overrides[get_current_user] = override

            resp = auth_client.get("/api/options/positions")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert [p["instrument_type"] for p in body["positions"]] == ["CE", "PE"]

    def test_get_option_chain_structure(self, client: TestClient):
        """
        Test that the option chain response has the correct summary fields.
        Uses mocked Upstox response — no live API or pytest.skip.
        """
        from unittest.mock import patch, AsyncMock
        mock_data = {
            "status": "success",
            "underlying_spot_price": 25000,
            "data": [
                {
                    "strike_price": 25000,
                    "call_options": {
                        "instrument_key": "NSE_FO|123",
                        "trading_symbol": "NIFTY26MAR25000CE",
                        "expiry": "2026-03-17",
                        "market_data": {"ltp": 100, "oi": 1000, "prev_oi": 500, "volume": 1000, "bid_price": 99, "ask_price": 101},
                        "option_greeks": {"delta": 0.5, "gamma": 0.01, "vega": 10, "theta": -2, "iv": 15}
                    },
                    "put_options": {
                        "instrument_key": "NSE_FO|124",
                        "trading_symbol": "NIFTY26MAR25000PE",
                        "expiry": "2026-03-17",
                        "market_data": {"ltp": 100, "oi": 1000, "prev_oi": 500, "volume": 1000, "bid_price": 99, "ask_price": 101},
                        "option_greeks": {"delta": -0.5, "gamma": 0.01, "vega": 10, "theta": -2, "iv": 15}
                    }
                }
            ]
        }
        with patch("api.options.fetch_upstox", new_callable=AsyncMock, return_value=mock_data):
            response = client.get("/api/options/chain/NIFTY?expiry=2026-03-17")
            assert response.status_code == 200
            data = response.json()
            assert "summary" in data
            summary = data["summary"]
            assert "pcr" in summary
            assert "max_pain" in summary
            assert "expected_move" in summary


class TestChainSummarySentinels:
    """Frozen chain-summary contract: absent data is null, never 0."""

    @staticmethod
    def _leg(side: str, iv: float, oi: int) -> dict:
        return {
            "instrument_key": f"NSE_FO|{side}{oi}",
            "trading_symbol": f"NIFTY26MAR25000{side}",
            "expiry": "2026-03-17",
            "market_data": {
                "ltp": 100.0, "oi": oi, "prev_oi": oi // 2, "volume": 1000,
                "bid_price": 99.0, "ask_price": 101.0,
            },
            "option_greeks": {
                "delta": 0.5 if side == "CE" else -0.5,
                "gamma": 0.01, "vega": 10.0, "theta": -2.0, "iv": iv,
            },
        }

    @classmethod
    def _payload(cls, *, ce_iv: float, pe_iv: float,
                 ce_oi: int = 1000, pe_oi: int = 1000) -> dict:
        return {
            "status": "success",
            "underlying_spot_price": 25000,
            "data": [{
                "strike_price": 25000,
                "call_options": cls._leg("CE", ce_iv, ce_oi),
                "put_options": cls._leg("PE", pe_iv, pe_oi),
            }],
        }

    def _chain(self, client: TestClient, payload: dict, expiry: str) -> dict:
        from unittest.mock import AsyncMock, patch

        with patch("api.options.fetch_upstox", new_callable=AsyncMock,
                   return_value=payload):
            response = client.get(
                f"/api/options/chain/NIFTY?expiry={expiry}&refresh=true"
            )
        assert response.status_code == 200
        return response.json()

    def test_null_sentinels_no_ce_oi_no_oi_no_usable_iv(
        self, client: TestClient
    ):
        from datetime import datetime, timedelta

        import config

        expiry = (datetime.now(config.IST).date() + timedelta(days=10)).isoformat()
        # CE OI 0 -> pcr None; no OI anywhere -> max_pain None; IVs 117/0
        # are both unusable -> atm_iv/expected_move None (never 0).
        data = self._chain(
            client,
            self._payload(ce_iv=117.0, pe_iv=0.0, ce_oi=0, pe_oi=0),
            expiry,
        )
        summary = data["summary"]
        for key in ("pcr", "max_pain", "expected_move", "atm_iv"):
            assert key in summary
            assert summary[key] is None, key
        assert data["levels"]["max_pain"] is None
        # Explicit unknown: no underlying prev close in the chain payload.
        assert "spot_change_pct" in data
        assert data["spot_change_pct"] is None

    def test_atm_iv_averages_ce_and_pe_atm_strike(self, client: TestClient):
        from datetime import datetime, timedelta

        import config

        expiry = (datetime.now(config.IST).date() + timedelta(days=10)).isoformat()
        data = self._chain(
            client, self._payload(ce_iv=16.0, pe_iv=14.0), expiry
        )
        # CE+PE average at the ATM strike, not the CE-first nearest scan.
        assert data["summary"]["atm_iv"] == pytest.approx(15.0)
        assert data["summary"]["pcr"] == pytest.approx(1.0)
        assert data["summary"]["max_pain"] == 25000
        assert data["summary"]["expected_move"] is not None
        assert data["spot_change_pct"] is None

    def test_atm_iv_capped_drops_over_100(self, client: TestClient):
        from datetime import datetime, timedelta

        import config

        expiry = (datetime.now(config.IST).date() + timedelta(days=10)).isoformat()
        data = self._chain(
            client, self._payload(ce_iv=117.0, pe_iv=20.0), expiry
        )
        # The 117 CE print is capped out entirely; only the usable PE remains.
        assert data["summary"]["atm_iv"] == pytest.approx(20.0)

    def test_expected_move_uses_fractional_years(self, client: TestClient):
        """Endpoint T is (expiry_ts - now)/365d, floored 15 min — not dte days."""
        import math
        from datetime import datetime, timedelta

        import config

        expiry = (datetime.now(config.IST).date() + timedelta(days=10)).isoformat()
        data = self._chain(
            client, self._payload(ce_iv=16.0, pe_iv=14.0), expiry
        )
        assert data["summary"]["atm_iv"] == pytest.approx(15.0)
        now = datetime.fromisoformat(data["timestamp"])
        expiry_dt = datetime.strptime(expiry, "%Y-%m-%d").replace(tzinfo=config.IST)
        seconds = max((expiry_dt - now).total_seconds(), 15 * 60)
        expected_range = round(
            25000 * 0.15 * math.sqrt(seconds / (365 * 24 * 3600)), 2
        )
        move = data["summary"]["expected_move"]
        assert move is not None
        assert set(move) == {"upper", "lower", "range"}
        assert move["range"] == pytest.approx(expected_range, abs=0.01)
        assert move["upper"] == pytest.approx(25000 + expected_range, abs=0.02)
        assert move["lower"] == pytest.approx(25000 - expected_range, abs=0.02)


class TestChainResponseContract:
    """Key/type guard for the dock's fresh chain payload.

    A stale API process served ``/chain`` without the freshness fields or the
    ``levels`` block. Asserting the shape (never live numbers) makes such a
    regression fail CI with no network or live Upstox data involved.
    """

    @staticmethod
    def _mock_chain(expiry: str) -> dict:
        """Upstox /option/chain-shaped payload; one leg has an invalid IV."""

        def leg(iv: float, oi: int, suffix: str) -> dict:
            return {
                "instrument_key": f"NSE_FO|{suffix}",
                "trading_symbol": f"INOXWIND{suffix}",
                "expiry": expiry,
                "market_data": {
                    "ltp": 100.0, "oi": oi, "prev_oi": oi, "volume": 1_000,
                    "bid_price": 99.0, "ask_price": 101.0, "close_price": 99.5,
                },
                "option_greeks": {
                    "delta": 0.5, "gamma": 0.001, "vega": 10.0,
                    "theta": -2.0, "iv": iv, "pop": 40.0,
                },
            }

        rows = []
        for strike, ce_oi, pe_oi, ce_iv, pe_iv in (
            (24900, 1_000, 1_500, 15.0, 14.0),
            (25000, 2_000, 2_500, 16.0, 0.0),
            (25100, 1_500, 1_800, 17.0, 13.0),
        ):
            rows.append({
                "strike_price": strike,
                "pcr": 1.0,
                "call_options": leg(ce_iv, ce_oi, f"{strike}CE"),
                "put_options": leg(pe_iv, pe_oi, f"{strike}PE"),
            })
        return {"status": "success", "underlying_spot_price": 25_000, "data": rows}

    def test_chain_response_freshness_levels_iv_valid_and_max_pain_source(
        self, client: TestClient, monkeypatch
    ):
        from datetime import datetime, timedelta
        from unittest.mock import AsyncMock, patch

        import config

        expiry = (datetime.now(config.IST).date() + timedelta(days=10)).isoformat()
        # Avoid the 56 MB instrument master load; the stale incident used this symbol.
        monkeypatch.setattr("api.options.get_instrument_key", lambda s: "NSE_EQ|INE0STUB")
        with patch("api.options.fetch_upstox", new_callable=AsyncMock,
                   return_value=self._mock_chain(expiry)):
            response = client.get(
                f"/api/options/chain/INOXWIND?expiry={expiry}&refresh=true"
            )

        assert response.status_code == 200
        data = response.json()

        # Freshness fields the stale process dropped.
        assert data.get("market_state") in {"open", "closed", "pre_open"}
        assert isinstance(data.get("quotes_live"), bool)
        assert isinstance(data.get("session_date"), str) and len(data["session_date"]) == 10
        assert isinstance(data.get("data_as_of"), str) and bool(data["data_as_of"])

        # Levels block — snake_case on the wire; the dock maps it to camelCase.
        levels = data.get("levels")
        assert isinstance(levels, dict)
        assert {"spot", "step", "thin", "call_wall", "put_wall", "call_walls",
                "put_walls", "max_pain", "gex"} <= levels.keys()
        gex = levels["gex"]
        assert isinstance(gex, dict)
        assert {"support", "resistance", "fuel_down", "fuel_up", "flip",
                "regime", "degraded"} <= gex.keys()
        # A level is either a labelled dict or null — never 0/{} (null allowed).
        for key in ("call_wall", "put_wall", "max_pain"):
            assert levels[key] is None or isinstance(levels[key], dict)
        for key in ("support", "resistance"):
            assert gex[key] is None or isinstance(gex[key], dict)

        # Per-leg IV validity: present on every leg, and computed (both values
        # occur in the mocked chain) rather than hardcoded true.
        flags = []
        for row in data["chain"]:
            for side in ("ce", "pe"):
                leg = row[side]
                assert isinstance(leg.get("iv_valid"), bool), (row["strike"], side)
                flags.append(leg["iv_valid"])
                greeks = leg.get("option_greeks")
                if greeks is not None:
                    assert isinstance(greeks.get("iv_valid"), bool)
        assert True in flags and False in flags

        # summary.max_pain is sourced from levels.max_pain.strike, never
        # recomputed with a different convention (rounding, abs, ...).
        pain = levels["max_pain"]
        assert pain is not None and "strike" in pain
        assert data["summary"]["max_pain"] == pain["strike"]

    def test_dock_expiry_list_contract(self, auth_client: TestClient, monkeypatch):
        """The dock's expiry selector reads /api/options/underlying/{symbol}.expiries.

        The chain response itself has no expiry list; E1 owns it. Each entry must
        carry date/weekly/dte_days/lot_size/tick_size — a stale build returning
        bare date strings would fail this.
        """
        from datetime import datetime, timedelta

        from api import options_underlying as ou

        base = datetime.now(ou.config.IST).date()
        dates = [(base + timedelta(days=n)).isoformat() for n in (10, 30)]

        async def fake_fetch(endpoint, params=None):
            if endpoint == "/option/contract":
                return {
                    "status": "success",
                    "data": [
                        {"expiry": d, "weekly": i == 0, "lot_size": 65,
                         "tick_size": 5.0, "instrument_type": "CE"}
                        for i, d in enumerate(dates)
                    ],
                }
            if endpoint == "/market-quote/ltp":
                return {"status": "success", "data": {
                    "NSE_INDEX|Nifty 50": {
                        "last_price": 25_000,
                        "instrument_token": "NSE_INDEX|Nifty 50",
                    }
                }}
            raise AssertionError(f"unexpected endpoint {endpoint}")

        monkeypatch.setattr(ou, "fetch_upstox", fake_fetch)
        response = auth_client.get("/api/options/underlying/NIFTY")

        assert response.status_code == 200
        expiries = response.json()["expiries"]
        assert isinstance(expiries, list) and expiries
        for entry in expiries:
            assert isinstance(entry["date"], str)
            assert isinstance(entry["weekly"], bool)
            assert isinstance(entry["dte_days"], int)
            assert isinstance(entry["lot_size"], int)
            assert isinstance(entry["tick_size"], (int, float))


class TestSpotHistoryErrorContract:
    def test_empty_history_returns_404_not_200_error_body(self, client, monkeypatch):
        """An empty upstream history must be an HTTP error, not a 200 payload."""
        monkeypatch.setattr("api.options._fetch_spot_history_sync", lambda underlying: None)

        response = client.get("/api/options/spot-history/NIFTY")

        assert response.status_code == 404
        detail = response.json()["detail"]
        assert detail["code"] == "spot_history_unavailable"
        assert "NIFTY" in detail["message"]

    def test_successful_history_returns_payload(self, client, monkeypatch):
        payload = {"status": "ok", "underlying": "NIFTY", "history": [{"time": "t", "price": 1.0}]}
        monkeypatch.setattr("api.options._fetch_spot_history_sync", lambda underlying: payload)

        response = client.get("/api/options/spot-history/NIFTY")

        assert response.status_code == 200
        assert response.json() == payload
