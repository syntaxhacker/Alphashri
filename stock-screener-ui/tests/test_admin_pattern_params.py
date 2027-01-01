"""Unit tests for the admin pattern-params API (catalog, overrides, causal preview)."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit


@pytest.fixture
def admin_client(monkeypatch, tmp_path):
    """TestClient with admin auth override and isolated overrides file."""
    from fastapi.testclient import TestClient
    import api.admin_pattern_params as mod
    from api.auth import get_current_user
    from api_server_fastapi import app

    monkeypatch.setattr(mod, "_overrides_path", lambda: tmp_path / "overrides.json")
    app.dependency_overrides[get_current_user] = lambda: {
        "id": 1, "email": "admin@test.local", "is_admin": True,
    }
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_catalog_exact_defaults(admin_client):
    resp = admin_client.get("/api/admin/pattern-params")
    assert resp.status_code == 200
    data = resp.json()
    assert "catalog" in data and "overrides" in data
    cat = data["catalog"]
    assert isinstance(cat, dict) and len(cat) >= 10
    assert cat["wm_structure"]["params"]["TIGHT_DEPTH_ATR"]["current"] == 3.0
    assert cat["pre_market"]["params"]["PRE_DEPTH_ATR"]["current"] == 0.8


def test_put_valid_override_persists_and_delete_clears(admin_client):
    put = admin_client.put("/api/admin/pattern-params",
                           json={"overrides": {"wm_structure": {"TIGHT_DEPTH_ATR": 3.5}}})
    assert put.status_code == 200
    assert put.json()["ok"] is True
    assert put.json()["overrides"]["wm_structure"]["TIGHT_DEPTH_ATR"] == 3.5
    assert admin_client.get("/api/admin/pattern-params").json()["overrides"]["wm_structure"]["TIGHT_DEPTH_ATR"] == 3.5
    dele = admin_client.delete("/api/admin/pattern-params")
    assert dele.status_code == 200 and dele.json()["overrides"] == {}


def test_put_rejects_unknown_and_out_of_range(admin_client):
    r1 = admin_client.put("/api/admin/pattern-params",
                          json={"overrides": {"wm_structure": {"UNKNOWN_KEY": 1}}})
    assert r1.status_code in (400, 422)
    r2 = admin_client.put("/api/admin/pattern-params",
                          json={"overrides": {"wm_structure": {"TIGHT_DEPTH_ATR": 99.0}}})
    assert r2.status_code in (400, 422)


def test_non_admin_is_rejected(admin_client):
    from api.auth import get_current_user
    from api_server_fastapi import app
    app.dependency_overrides[get_current_user] = lambda: {"id": 2, "is_admin": False}
    assert admin_client.get("/api/admin/pattern-params").status_code == 403


def test_preview_returns_expected_fields(admin_client):
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "5m", "pattern_key": "wm_structure", "overrides": {},
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert set(("count", "hits", "params_used", "source")) <= data.keys()
    assert isinstance(data["count"], int) and isinstance(data["hits"], list)
    assert isinstance(data["params_used"], dict)


def test_preview_causal_prefix(admin_client, monkeypatch):
    """Preview on a truncated causal frame must not see future bars."""
    import pandas as pd
    import api.admin_pattern_params as mod

    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    full = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    truncated = full.iloc[:15].copy()
    captured = {}

    def fake_candles(symbol, timeframe, *args, **kwargs):
        captured["frame"] = truncated
        return truncated, "unit-test"

    monkeypatch.setattr(mod, "_fetch_1m_candles", fake_candles)
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure", "overrides": {},
    })
    assert resp.status_code == 200, resp.text
    # Any returned hit breakout timestamp must be <= last causal bar
    last_ts = truncated.index[-1]
    for hit in resp.json()["hits"]:
        tb = hit.get("t_breakout")
        if tb:
            assert pd.Timestamp(tb).tz_convert("Asia/Kolkata") <= last_ts
