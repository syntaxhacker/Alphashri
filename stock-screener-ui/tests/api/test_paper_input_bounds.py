"""Input-bound tests for the paper API.

Each bound accepts the cap and rejects one past it (422), so a request can
never silently widen into an unbounded read or an absurd value.
"""

from unittest.mock import MagicMock, patch

import pytest
from pydantic import ValidationError

from api.paper.requests import (
    MAX_UPDATE_PRICE_SYMBOLS,
    ResetRequest,
    UpdatePricesRequest,
)

pytestmark = pytest.mark.unit


class TestTradesLimitBound:
    """GET /api/paper/trades: limit is 1..500 (negative LIMIT meant unlimited)."""

    def test_limit_at_cap_is_accepted(self, auth_client):
        with patch("api.paper.history._get_trades_from_db", return_value=[]) as query, \
             patch("api.paper.history._get_trades_from_journals", return_value=[]):
            response = auth_client.get("/api/paper/trades?limit=500")
        assert response.status_code == 200
        assert query.call_args.args[-1] == 500

    def test_default_limit_is_unchanged(self, auth_client):
        with patch("api.paper.history._get_trades_from_db", return_value=[]) as query, \
             patch("api.paper.history._get_trades_from_journals", return_value=[]):
            response = auth_client.get("/api/paper/trades")
        assert response.status_code == 200
        assert query.call_args.args[-1] == 50

    @pytest.mark.parametrize("limit", [0, -1, 501, 100000])
    def test_limit_out_of_range_is_rejected(self, auth_client, limit):
        with patch("api.paper.history._get_trades_from_db") as query:
            response = auth_client.get(f"/api/paper/trades?limit={limit}")
        assert response.status_code == 422
        query.assert_not_called()


class TestResetCapitalBound:
    """POST /api/paper/reset: capital must be > 0 and <= 1e12."""

    def test_capital_at_cap_is_accepted(self):
        assert ResetRequest(capital=1_000_000_000_000).capital == 1e12

    @pytest.mark.parametrize("capital", [0, -5, 1_000_000_000_001])
    def test_capital_out_of_range_is_rejected(self, capital):
        with pytest.raises(ValidationError):
            ResetRequest(capital=capital)

    def test_endpoint_rejects_bad_capital(self, auth_client):
        for capital in (0, -5, 1_000_000_000_001):
            response = auth_client.post("/api/paper/reset", json={"capital": capital})
            assert response.status_code == 422, capital


class TestUpdatePricesBound:
    """POST /api/paper/update-prices: typed dict, capped symbol count."""

    def test_symbols_at_cap_are_accepted_by_model(self):
        prices = {f"SYM{i}": 100.0 + i for i in range(MAX_UPDATE_PRICE_SYMBOLS)}
        assert len(UpdatePricesRequest(prices=prices).prices) == MAX_UPDATE_PRICE_SYMBOLS

    def test_too_many_symbols_is_rejected_by_model(self):
        prices = {f"SYM{i}": 100.0 for i in range(MAX_UPDATE_PRICE_SYMBOLS + 1)}
        with pytest.raises(ValidationError):
            UpdatePricesRequest(prices=prices)

    def test_non_numeric_price_is_rejected_by_model(self):
        with pytest.raises(ValidationError):
            UpdatePricesRequest(prices={"RELIANCE": "not-a-number"})

    def test_endpoint_accepts_cap_and_hands_every_symbol_to_trader(self, auth_client):
        trader = MagicMock()
        trader.get_portfolio_status.return_value = {"initial_capital": 1_000_000}
        trader.get_positions.return_value = []
        prices = {f"SYM{i}": 100.0 + i for i in range(MAX_UPDATE_PRICE_SYMBOLS)}

        with patch("api.paper.portfolio.get_paper_trader", return_value=trader):
            response = auth_client.post(
                "/api/paper/update-prices", json={"prices": prices}
            )

        assert response.status_code == 200
        handed = trader.update_prices.call_args.args[0]
        assert len(handed) == MAX_UPDATE_PRICE_SYMBOLS

    def test_endpoint_rejects_too_many_symbols(self, auth_client):
        trader = MagicMock()
        prices = {f"SYM{i}": 100.0 for i in range(MAX_UPDATE_PRICE_SYMBOLS + 1)}
        with patch("api.paper.portfolio.get_paper_trader", return_value=trader):
            response = auth_client.post(
                "/api/paper/update-prices", json={"prices": prices}
            )
        assert response.status_code == 422
        trader.update_prices.assert_not_called()
