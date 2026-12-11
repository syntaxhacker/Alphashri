"""52W bar-count field names over HTTP: legacy accepted, canonical emitted."""
import pytest

pytestmark = pytest.mark.unit


def _create(auth_client, payload):
    response = auth_client.post("/api/strategies", json=payload)
    assert response.status_code == 200, response.text
    return response.json()["strategy"]


def test_create_with_legacy_key_emits_canonical(auth_client):
    strategy = _create(auth_client, {
        "name": "Blind Legacy Bars",
        "strategy_type": "BLIND_52W",
        "min_days_since_52w_high": 21,
    })
    assert strategy["min_bars_since_52w_high"] == 21
    assert "min_days_since_52w_high" not in strategy


def test_create_with_canonical_key_emits_canonical(auth_client):
    strategy = _create(auth_client, {
        "name": "Blind Canonical Bars",
        "strategy_type": "BLIND_52W",
        "min_bars_since_52w_high": 22,
    })
    assert strategy["min_bars_since_52w_high"] == 22
    assert "min_days_since_52w_high" not in strategy


def test_update_with_legacy_key_emits_canonical(auth_client, sample_strategy):
    response = auth_client.put(
        f"/api/strategies/{sample_strategy.id}",
        json={"min_days_since_52w_high": 25},
    )
    assert response.status_code == 200, response.text
    strategy = response.json()["strategy"]
    assert strategy["min_bars_since_52w_high"] == 25
    assert "min_days_since_52w_high" not in strategy

    fetched = auth_client.get(f"/api/strategies/{sample_strategy.id}").json()
    assert fetched["strategy"]["min_bars_since_52w_high"] == 25


def test_update_with_canonical_key(auth_client, sample_strategy):
    response = auth_client.put(
        f"/api/strategies/{sample_strategy.id}",
        json={"min_bars_since_52w_high": 26},
    )
    assert response.status_code == 200, response.text
    assert response.json()["strategy"]["min_bars_since_52w_high"] == 26
