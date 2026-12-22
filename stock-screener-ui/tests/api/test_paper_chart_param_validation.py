"""Route-level validation of /api/paper/chart date params.

The chart cache used to build a filesystem path straight from `date` /
`from_date`, so a traversal payload could read and write pickles outside the
cache dir. The route must reject malformed dates with a 422 envelope before the
cache (or Upstox) is ever touched.
"""

from unittest.mock import MagicMock, patch

import pandas as pd
import pytest


@pytest.fixture
def sample_1min_df():
    index = pd.date_range("2026-04-15 09:15:00", periods=75, freq="1min", tz="Asia/Kolkata")
    return pd.DataFrame({
        "open": [282.0 + i * 0.1 for i in range(75)],
        "high": [284.0 + i * 0.1 for i in range(75)],
        "low": [281.0 + i * 0.1 for i in range(75)],
        "close": [283.0 + i * 0.1 for i in range(75)],
        "volume": [10000] * 75,
    }, index=index)


@pytest.mark.unit
class TestChartDateParamValidation:
    @pytest.mark.parametrize("field", ["date", "from_date"])
    @pytest.mark.parametrize("payload", [
        "../../../../../../../tmp/opencode/audit_trav/x",
        "../escape",
        "/tmp/absolute",
        "2026-01-01/../x",
        "2026-02-30",
        "2026-1-1",
        "20260101",
        "2026-01-01\x00",
        "\u0662\u0660\u0662\u0666-\u0660\u0661-\u0660\u0661",
    ])
    def test_malicious_date_rejected_before_cache(self, auth_client, field, payload):
        with patch("api.paper.endpoints.get_cached_candles") as get_cache, \
             patch("api.paper.endpoints.save_cached_candles") as save_cache, \
             patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI") as api_cls:
            response = auth_client.get(
                "/api/paper/chart/RELIANCE", params={field: payload},
            )

        assert response.status_code == 422
        detail = response.json()["detail"]
        assert detail["code"] == "invalid_date"
        assert detail["details"]["field"] == field
        get_cache.assert_not_called()
        save_cache.assert_not_called()
        api_cls.assert_not_called()

    def test_valid_date_still_reaches_cache(self, auth_client, sample_1min_df):
        trader = MagicMock()
        trader.positions = {}
        with patch("upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=MagicMock()), \
             patch("api.paper.endpoints.get_paper_trader", return_value=trader), \
             patch("api.paper.endpoints._get_symbol_trades_from_db", return_value=[]), \
             patch("api.paper.endpoints.get_cached_candles", return_value=(sample_1min_df, True)) as get_cache:
            response = auth_client.get(
                "/api/paper/chart/RELIANCE", params={"date": "2026-04-15"},
            )

        assert response.status_code == 200, response.text
        assert response.json()["symbol"] == "RELIANCE"
        assert get_cache.called
