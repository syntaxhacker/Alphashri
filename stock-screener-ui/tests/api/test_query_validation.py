"""Shared finite-float query validation (api/query_validation.py).

NaN/Infinity used to parse as floats, and every comparison against them is
false, so a screener filter silently returned an empty result instead of a
422. These pin the shared ``FiniteFloat`` annotation at the HTTP boundary.
"""

import pytest

pytestmark = pytest.mark.unit


@pytest.mark.parametrize("param", ["min_rsi", "max_52w_gap", "score_range_max", "min_score"])
@pytest.mark.parametrize("value", ["nan", "inf", "-inf"])
def test_non_finite_screener_filter_is_422(auth_client, param, value):
    response = auth_client.get("/api/screener", params={param: value})

    assert response.status_code == 422, response.text


def test_finite_screener_filter_passes_validation(auth_client):
    response = auth_client.get("/api/screener", params={"min_rsi": "55.5"})

    assert response.status_code != 422
