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


_PREVIEW_SESSION_START = pd.Timestamp("2026-12-31 09:15", tz="Asia/Kolkata")

# 5m OHLC anchors for a causal W double-bottom breakout (09:15 IST start).
# B1 low 25100 at bar 47, neckline 25148 at bar 51, B2 low 25102 at bar 55,
# breakout close 25174 at bar 59 — all inside the final 60 5m bars of the day.
_PREVIEW_W_BARS = {
    41: (25170.0, 25190.0, 25165.0, 25180.0),
    42: (25180.0, 25188.0, 25155.0, 25158.0),
    43: (25158.0, 25162.0, 25135.0, 25140.0),
    44: (25140.0, 25145.0, 25120.0, 25122.0),
    45: (25122.0, 25128.0, 25106.0, 25110.0),
    46: (25110.0, 25118.0, 25102.0, 25106.0),
    47: (25106.0, 25120.0, 25100.0, 25116.0),
    48: (25116.0, 25130.0, 25104.0, 25126.0),
    49: (25126.0, 25142.0, 25122.0, 25138.0),
    50: (25138.0, 25142.0, 25132.0, 25140.0),
    51: (25140.0, 25148.0, 25138.0, 25144.0),
    52: (25144.0, 25145.0, 25130.0, 25134.0),
    53: (25134.0, 25138.0, 25120.0, 25124.0),
    54: (25124.0, 25128.0, 25110.0, 25112.0),
    55: (25112.0, 25116.0, 25102.0, 25108.0),
    56: (25108.0, 25120.0, 25104.0, 25116.0),
    57: (25116.0, 25130.0, 25114.0, 25128.0),
    58: (25128.0, 25140.0, 25126.0, 25138.0),
    59: (25138.0, 25178.0, 25134.0, 25174.0),
    60: (25174.0, 25192.0, 25170.0, 25188.0),
    61: (25188.0, 25198.0, 25182.0, 25192.0),
}


def _synthetic_preview_candles(symbol: str = "NIFTY") -> pd.DataFrame:
    """Deterministic IST-indexed 1m candles with a causal 5m W breakout.

    No Upstox credential is required, while the real resample/detector/chart
    payload path runs on realistic OHLCV data.
    """
    offset = 0.0 if str(symbol or "").upper() == "NIFTY" else 5000.0
    bars: list[tuple[float, float, float, float]] = []
    price = 25000.0
    for k in range(75):
        if k < 41:
            step = 4.2 + 2.0 * math.sin(k * 0.42 + 0.3)
        elif k > 61:
            step = 2.2 + 2.0 * math.sin(k * 0.42 + 0.3)
        else:
            step = 0.0
        o = price
        c = o + step
        rng = 6.0 + 2.0 * abs(math.sin(k * 0.71))
        bars.append((o, max(o, c) + 0.6 * rng, min(o, c) - 0.6 * rng, c))
        price = c
    for k, ohlc in _PREVIEW_W_BARS.items():
        bars[k] = ohlc
    # Keep the post-W drift continuous from the breakout close.
    price = _PREVIEW_W_BARS[61][3]
    for k in range(62, 75):
        step = 2.2 + 2.0 * math.sin(k * 0.42 + 0.3)
        o = price
        c = o + step
        rng = 6.0 + 2.0 * abs(math.sin(k * 0.71))
        bars[k] = (o, max(o, c) + 0.6 * rng, min(o, c) - 0.6 * rng, c)
        price = c

    rows = []
    for k, (o, h, l, c) in enumerate(bars):
        o, h, l, c = o + offset, h + offset, l + offset, c + offset
        prev = rows[-1][3] if rows else o
        for j in range(5):
            m = 5 * k + j
            bo = prev if j == 0 else rows[-1][3]
            bc = bo + (c - bo) * ((j + 1) / 5.0)
            bh = min(h, max(bo, bc) + 0.2 * (h - max(o, c)))
            bl = max(l, min(bo, bc) - 0.2 * (max(o, c) - l))
            if j == 2:
                bh = h
            if j == 1:
                bl = l
            rows.append((
                _PREVIEW_SESSION_START + pd.Timedelta(minutes=m),
                bo, bh, bl, bc, 1000.0 + 120.0 * (m % 7) + (500.0 if j == 4 else 0.0),
            ))
    frame = pd.DataFrame(rows, columns=["timestamp", "open", "high", "low", "close", "volume"])
    return frame.set_index("timestamp")


@pytest.fixture
def admin_client(monkeypatch, tmp_path):
    """TestClient with admin auth override, isolated overrides and offline candles."""
    from fastapi.testclient import TestClient
    import api.admin_pattern_params as mod
    from api.auth import get_current_user
    from api_server_fastapi import app

    monkeypatch.setattr(mod, "_overrides_path", lambda: tmp_path / "overrides.json")
    monkeypatch.setattr(
        mod,
        "_fetch_1m_candles",
        lambda symbol, as_of=None: (_synthetic_preview_candles(symbol), "unit-test-fixture"),
    )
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
    assert data["hits"] and data["shape"] is not None
    assert isinstance(data["levels"], list)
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
    levels = resp.json()["levels"]
    assert levels
    for lvl in levels:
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


def test_preview_naive_as_of_uses_one_aware_instant_end_to_end(admin_client, monkeypatch):
    """A naive cutoff must have one aware meaning at the fetch and filter boundaries."""
    from contextlib import nullcontext
    import api.admin_pattern_params as mod

    naive = "2026-12-31T12:00:00"
    fetched_as_of = []

    def fake_fetch(symbol, as_of=None):
        fetched_as_of.append(as_of)
        return _synthetic_preview_candles(symbol), "unit-test-fixture"

    monkeypatch.setattr(mod, "_fetch_1m_candles", fake_fetch)
    monkeypatch.setattr(mod, "_detect_preview", lambda *args, **kwargs: [])
    monkeypatch.setattr(mod, "_apply_overrides", lambda *args, **kwargs: nullcontext())

    def preview(as_of):
        return admin_client.post("/api/admin/pattern-params/preview", json={
            "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
            "overrides": {}, "as_of": as_of,
        })

    naive_response = preview(naive)
    assert naive_response.status_code == 200, naive_response.text
    assert len(fetched_as_of) == 1
    canonical_value = fetched_as_of[0]
    assert isinstance(canonical_value, str)
    canonical_timestamp = pd.Timestamp(canonical_value)
    assert canonical_timestamp.tzinfo is not None, canonical_value

    # Replaying the fetch boundary's aware value must produce the same causal response.
    explicit_response = preview(canonical_timestamp.isoformat())
    assert explicit_response.status_code == 200, explicit_response.text
    assert len(fetched_as_of) == 2
    for value in fetched_as_of:
        timestamp = pd.Timestamp(value)
        assert timestamp.tzinfo is not None, value
        assert timestamp == canonical_timestamp
    assert naive_response.json() == explicit_response.json()


def test_preview_explicit_cutoff_excludes_future_hit_shape_and_levels(admin_client, monkeypatch):
    """A detector cannot reintroduce context later than the requested causal prefix."""
    from contextlib import nullcontext
    import api.admin_pattern_params as mod

    dates = pd.date_range("2026-12-31 09:15", periods=3, freq="1min", tz="Asia/Kolkata")
    frame = pd.DataFrame({
        "open": [100.0, 101.0, 102.0],
        "high": [101.0, 102.0, 103.0],
        "low": [99.0, 100.0, 101.0],
        "close": [100.5, 101.5, 102.5],
        "volume": [1000.0, 1000.0, 1000.0],
    }, index=dates)
    future_hit = {
        "symbol": "NIFTY",
        "time": "2026-12-31T09:17:00+05:30",
        "price": 101.5,
        "kind": "W",
        "i1": 0,
        "i2": 0,
        "ip": 1,
        "breakout": 1,
        "neckline": 101.0,
        "depth": 2.0,
    }
    monkeypatch.setattr(mod, "_fetch_1m_candles", lambda symbol, as_of=None: (frame, "unit-test"))
    monkeypatch.setattr(mod, "_detect_preview", lambda *args, **kwargs: [future_hit])
    monkeypatch.setattr(mod, "_apply_overrides", lambda *args, **kwargs: nullcontext())

    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": "wm_structure",
        "overrides": {}, "as_of": "2026-12-31T09:16:00+05:30",
    })
    assert resp.status_code == 200, resp.text
    data = resp.json()
    cutoff = pd.Timestamp("2026-12-31T09:16:00+05:30")
    assert all(pd.Timestamp(candle["t"]) <= cutoff for candle in data["candles"])
    assert data["count"] == 0
    assert data["hits"] == []
    assert data["shape"] is None
    assert data["levels"] == []


@pytest.mark.parametrize("pattern_key", ["reversal", "not_a_pattern"])
def test_preview_telegram_rejects_unrelated_pattern_before_loading_alerts(
    admin_client, monkeypatch, pattern_key
):
    """Telegram is a W/M alert source, not a bypass around pattern resolution."""
    import api.admin_pattern_params as mod

    adapter_calls = []

    class FakeAdapter:
        def load_telegram_alerts(self, *args, **kwargs):
            adapter_calls.append((args, kwargs))
            return []

        def to_preview_hits(self, rows):
            return []

    monkeypatch.setattr(mod, "_load_telegram_wm_adapter", lambda: FakeAdapter())
    resp = admin_client.post("/api/admin/pattern-params/preview", json={
        "symbol": "NIFTY", "timeframe": "1m", "pattern_key": pattern_key,
        "source": "telegram",
    })

    assert resp.status_code in (400, 422), resp.text
    detail = str(resp.json().get("detail", "")).lower()
    assert any(token in detail for token in ("pattern", "telegram", "w/m", "wm_structure"))
    assert adapter_calls == []
