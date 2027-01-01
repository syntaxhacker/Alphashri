"""Unit tests for the admin pattern-params API (catalog, overrides, causal preview)."""
from __future__ import annotations

import math
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
import pandas as pd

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


def test_meta_returns_canonical_symbols_and_timeframes(admin_client):
    resp = admin_client.get("/api/admin/pattern-params/meta")
    assert resp.status_code == 200, resp.text
    data = resp.json()
    symbols, tfs = data["symbols"], data["timeframes"]
    assert {"NIFTY", "SENSEX", "HDFCBANK", "MNQ=F", "MGC=F"} <= set(symbols)
    assert {"1m", "5m", "15m"} <= {tf["id"] for tf in tfs}
    assert all(tf["minutes"] > 0 for tf in tfs)
    assert len(data["symbol_details"]) == len(symbols)


def test_meta_admin_gated(admin_client):
    from api.auth import get_current_user
    from api_server_fastapi import app
    app.dependency_overrides[get_current_user] = lambda: {"id": 2, "is_admin": False}
    try:
        assert admin_client.get("/api/admin/pattern-params/meta").status_code == 403
    finally:
        app.dependency_overrides[get_current_user] = lambda: {
            "id": 1, "email": "admin@test.local", "is_admin": True,
        }


def test_preview_includes_candles(admin_client):
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "5m", "pattern_key": "wm_structure",
        "overrides": {},
    })
    assert resp.status_code == 200, resp.text
    candles = resp.json()["candles"]
    assert isinstance(candles, list) and len(candles) > 0
    assert all({"t", "open", "high", "low", "close"} <= set(c) for c in candles)
    assert "Asia/Kolkata" in candles[-1]["t"] or "+05:30" in candles[-1]["t"]


def test_preview_includes_shape_and_levels(admin_client):
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "5m", "pattern_key": "wm_structure",
        "overrides": {},
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    n = len(data["candles"])
    assert isinstance(data["levels"], list)
    if data["hits"] and data["shape"] is not None:
        shape = data["shape"]
        for key in ("l", "b1", "p", "b2", "r"):
            assert 0 <= shape[key] < n
        for key in ("l_y", "b1_y", "p_y", "b2_y", "r_y"):
            assert isinstance(shape[key], (int, float))
        labels = {lvl["label"] for lvl in data["levels"]}
        assert labels >= {"NECKLINE", "ENTRY", "STOP", "TGT 1R"}
        assert "0.5R" not in labels
        values = {lvl["label"]: lvl["value"] for lvl in data["levels"]}
        assert math.isclose(
            values["TGT 1R"] - values["ENTRY"],
            2.0 * (values["ENTRY"] - values["STOP"]),
            rel_tol=1e-9,
            abs_tol=1e-9,
        )


def test_preview_causality_as_of(admin_client):
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "5m", "pattern_key": "wm_structure",
        "overrides": {}, "as_of": "2026-12-31T12:00:00+05:30",
    })
    assert resp.status_code == 200, resp.text
    as_of_pd = pd.Timestamp("2026-12-31T12:00:00+05:30").tz_convert("Asia/Kolkata")
    for c in resp.json()["candles"]:
        assert pd.Timestamp(c["t"]).tz_convert("Asia/Kolkata") <= as_of_pd


def test_preview_levels_marker_only(admin_client):
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "5m", "pattern_key": "wm_structure",
        "overrides": {},
    })
    assert resp.status_code == 200, resp.text
    for lvl in resp.json()["levels"]:
        assert {"label", "value"} <= set(lvl)
        assert not {"line", "start", "end", "x", "y"} & set(lvl)


def _fake_telegram_adapter():
    alerts = [
        {"symbol": sym, "tf": "1m", "kind": "W", "grade": "GOLD",
         "decision_ts": "2026-12-31T09:25:00+05:30"}
        for sym in ("NIFTY", "SENSEX")
    ]

    def load(symbols, since=None, until=None):
        allowed = {symbols.upper()} if isinstance(symbols, str) else {
            str(s).upper() for s in (symbols or ())
        }
        return [dict(a) for a in alerts if a["symbol"] in allowed]

    def to_hits(rows):
        return [{
            "symbol": r["symbol"], "tf": "1m", "kind": "W", "grade": "GOLD",
            "time": "2026-12-31T09:25:00+05:30", "price": 100.0, "neckline": 100.5,
            "alert_ts_ist": "2026-12-31T09:25:09+05:30", "pre_ref": None,
            "source": "telegram",
        } for r in rows]

    return SimpleNamespace(
        load_telegram_alerts=load,
        to_preview_hits=to_hits,
    )


def _assert_1to2_levels(levels):
    labels = {lvl["label"] for lvl in levels}
    assert labels == {"NECKLINE", "ENTRY", "STOP", "TGT 1R"}
    values = {lvl["label"]: lvl["value"] for lvl in levels}
    assert math.isclose(
        values["TGT 1R"] - values["ENTRY"],
        2.0 * (values["ENTRY"] - values["STOP"]),
        rel_tol=1e-9,
        abs_tol=1e-9,
    )


def test_preview_telegram_source(admin_client, monkeypatch):
    import api.admin_pattern_params as mod

    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    monkeypatch.setattr(mod, "_fetch_1m_candles", lambda symbol, as_of=None: (frame, "unit-test"))
    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", _fake_telegram_adapter)

    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "telegram",
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["source"] == "telegram-wm-alerts"
    assert data["params_used"] == {}
    assert data["count"] == 1
    assert data["hits"][0]["source"] == "telegram"
    assert 0 < len(data["candles"]) <= 60
    shape = data["shape"]
    assert shape is not None
    for key in ("l", "b1", "p", "b2", "r"):
        assert 0 <= shape[key] < len(data["candles"])
    for key in ("l_y", "b1_y", "p_y", "b2_y", "r_y"):
        assert isinstance(shape[key], (int, float))
    assert shape["p_y"] == 100.5
    assert shape["r_y"] == 100.0
    _assert_1to2_levels(data["levels"])

    bad_symbol = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "RELIANCE", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "telegram",
    })
    assert bad_symbol.status_code == 400
    bad_source = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "bogus",
    })
    assert bad_source.status_code == 400


def test_preview_telegram_source_sensex(admin_client, monkeypatch):
    import api.admin_pattern_params as mod

    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    monkeypatch.setattr(mod, "_fetch_1m_candles", lambda symbol, as_of=None: (frame, "unit-test"))
    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", _fake_telegram_adapter)

    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "SENSEX", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "telegram",
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["source"] == "telegram-wm-alerts"
    assert data["count"] == 1
    assert data["hits"][0]["symbol"] == "SENSEX"
    assert data["shape"] is not None
    _assert_1to2_levels(data["levels"])


def test_preview_telegram_as_of_excludes_future_hits(admin_client, monkeypatch):
    import api.admin_pattern_params as mod

    as_of = "2026-12-31T09:30:30+05:30"
    alerts = [
        {
            "symbol": "NIFTY", "tf": "1m", "kind": "W", "grade": grade,
            "decision_ts": decision, "alert_ts_ist": alert_ts,
            "telegram_sent_ts_ist": sent_ts,
            "quality": {"neck": 100.5, "conf_close": 100.0},
        }
        for grade, decision, alert_ts, sent_ts in (
            (
                "BEFORE",
                "2026-12-31T09:20:00+05:30",
                "2026-12-31T09:20:09+05:30",
                "2026-12-31T09:20:09+05:30",
            ),
            (
                "FUTURE_DECISION",
                "2026-12-31T09:31:00+05:30",
                "2026-12-31T09:31:09+05:30",
                "2026-12-31T09:31:09+05:30",
            ),
            (
                "FUTURE_SEND",
                "2026-12-31T09:30:00+05:30",
                "2026-12-31T09:30:45+05:30",
                "2026-12-31T09:30:45+05:30",
            ),
        )
    ]
    captured = {}

    def load(symbols, since=None, until=None):
        captured.update(symbols=symbols, since=since, until=until)
        # Exercise the preview's own causal guard independently of ledger filtering.
        return [dict(alert) for alert in alerts]

    real_adapter = mod._load_telegram_wm_adapter()
    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", lambda: SimpleNamespace(
        load_telegram_alerts=load,
        to_preview_hits=real_adapter.to_preview_hits,
    ))
    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    monkeypatch.setattr(mod, "_fetch_1m_candles", lambda symbol, as_of=None: (frame, "unit-test"))

    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "telegram", "as_of": as_of,
    })

    assert resp.status_code == 200, resp.text
    assert captured == {"symbols": ["NIFTY"], "since": None, "until": as_of}
    data = resp.json()
    assert [hit["grade"] for hit in data["hits"]] == ["BEFORE"]
    assert data["count"] == 1
    for hit in data["hits"]:
        assert pd.Timestamp(hit["time"]) <= pd.Timestamp(as_of)
        assert pd.Timestamp(hit["alert_ts_ist"]) <= pd.Timestamp(as_of)


def test_telegram_preview_chart_rejects_future_decision():
    import api.admin_pattern_params as mod

    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    hits = [{
        "symbol": "NIFTY", "tf": "1m", "kind": "W", "grade": "FUTURE",
        "time": "2026-12-31T09:45:00+05:30", "price": 100.5, "neckline": 100.5,
        "alert_ts_ist": "2026-12-31T09:45:09+05:30", "source": "telegram",
    }]

    chart_frame, chart_hits = mod._telegram_preview_chart(frame, hits)

    assert chart_frame.index.equals(frame.index)
    assert chart_hits == hits
    assert "breakout" not in chart_hits[0]


def test_preview_telegram_derives_neckline_when_absent(admin_client, monkeypatch):
    import api.admin_pattern_params as mod

    base = _fake_telegram_adapter()
    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", lambda: SimpleNamespace(
        load_telegram_alerts=base.load_telegram_alerts,
        to_preview_hits=lambda rows: [
            {k: v for k, v in h.items() if k != "neckline"}
            for h in base.to_preview_hits(rows)
        ],
    ))
    dates = pd.date_range("2026-12-31 09:15", periods=30, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0] * 30, "high": [101.0] * 30,
        "low": [99.0] * 30, "close": [100.0] * 30, "volume": [1000.0] * 30,
    }, index=dates)
    monkeypatch.setattr(mod, "_fetch_1m_candles", lambda symbol, as_of=None: (frame, "unit-test"))

    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
        "source": "telegram",
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["shape"] is not None
    assert data["shape"]["p_y"] == 101.0
    _assert_1to2_levels(data["levels"])


def test_telegram_alerts_endpoint(admin_client, monkeypatch):
    import api.admin_pattern_params as mod

    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", _fake_telegram_adapter)
    for symbol in ("NIFTY", "SENSEX"):
        resp = admin_client.get(f"/api/admin/pattern-params/telegram-alerts?symbol={symbol}")
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["symbol"] == symbol
        assert data["count"] == 1
        assert data["hits"][0]["symbol"] == symbol
        assert data["hits"][0]["source"] == "telegram"
    assert admin_client.get("/api/admin/pattern-params/telegram-alerts?symbol=RELIANCE").status_code == 400
