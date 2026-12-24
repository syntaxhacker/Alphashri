"""Resource bounds on request parameters: hostile values are a 422, not a 500.

Each case used to reach datetime arithmetic / SQL with an unbounded value.
"""

import pytest

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    "url",
    [
        "/api/paper/analytics?days_back=100000000",
        "/api/strategy-performance?days=100000000",
        "/api/bots/00000000-0000-0000-0000-000000000000/strategy-performance?days=100000000",
        "/api/bots/00000000-0000-0000-0000-000000000000/trades?limit=-1",
        "/api/strategies/1/trades?limit=1000000",
        "/api/paper/trades?days_back=100000000",
    ],
)
def test_unbounded_lookback_and_limit_rejected(client, auth_headers, url):
    response = client.get(url, headers=auth_headers)
    assert response.status_code == 422, response.text


def test_trading_dates_span_is_capped(client):
    response = client.get(
        "/api/holidays/trading-dates?from_date=0001-01-01&to_date=9999-12-31"
    )
    assert response.status_code == 422, response.text


def test_trading_dates_normal_span_still_works(client):
    response = client.get(
        "/api/holidays/trading-dates?from_date=2026-01-16&to_date=2026-01-21"
    )
    assert response.status_code == 200
    assert response.json()["total"] > 0
