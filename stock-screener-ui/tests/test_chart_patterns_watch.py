"""Breakout Watch backend tests (``chart_patterns/watch.py`` + ``/watch`` endpoints).

Store-backed ``arm`` tests use the in-memory ``test_db_engine`` fixture —
no ``*.db`` files. ``live`` price/TV seams are monkeypatched (no network).
"""

from __future__ import annotations

import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from api.chart_patterns import router
from chart_patterns import store
from chart_patterns import watch as watch_mod
from chart_patterns.tags import tags_for

pytestmark = pytest.mark.unit




def test_registry_breakout_shape():
    setup = watch_mod.SETUPS["breakout"]
    assert setup == {
        "id": "breakout",
        "label": "Long-base breakout",
        "description": "Long tight base; trigger = box high, invalidate = box low",
        "kind": "pattern",
        "source_pattern": "consolidation",
        "statuses": ["forming", "failed", "marginal"],
        "min_base_days": 60,
        "max_range_pct": 20.0,
        "trigger": "breakout_level",
        "invalidate": "base_low",
        "default_min_rel_volume": 0.7,
    }


def test_registry_near_52w_shape():
    setup = watch_mod.SETUPS["near_52w"]
    assert setup == {
        "id": "near_52w",
        "label": "Near 52W high + accumulation",
        "description": "Within ~5% of the prior 52W high with volume accumulation (OBV, up/down volume, rising volume/lows)",
        "kind": "computed",
        "max_gap": 5.0,
        "trigger": "prior_52w_high",
        "invalidate": "recent_low",
        "default_min_rel_volume": 0.7,
    }


def test_public_setups_hides_internals():
    payload = watch_mod.public_setups()
    assert payload == [
        {
            "id": "breakout",
            "label": "Long-base breakout",
            "description": "Long tight base; trigger = box high, invalidate = box low",
            "default_min_rel_volume": 0.7,
        },
        {
            "id": "near_52w",
            "label": "Near 52W high + accumulation",
            "description": "Within ~5% of the prior 52W high with volume accumulation (OBV, up/down volume, rising volume/lows)",
            "default_min_rel_volume": 0.7,
        },
    ]




def _hit(symbol: str, **overrides) -> dict:
    hit = {
        "symbol": symbol,
        "name": symbol,
        "timeframe": "1D",
        "pattern_id": "consolidation",
        "pattern_name": "Consolidation",
        "family": "continuation",
        "direction": "neutral",
        "status": "forming",
        "quality": "fair",
        "confidence": 60.0,
        "start_date": "2026-01-01",
        "end_date": "2026-06-01",
        "start_price": 100.0,
        "end_price": 102.0,
        "breakout_level": 105.0,
        "target": 110.0,
        "stop": 98.0,
        "rr": 2.0,
        "bars_ago": 0,
        "volume_confirmed": False,
        "base_days": 120,
        "range_pct": 10.0,
        "range_pos": 60.0,
        "trendlines": [
            [{"t": "2026-01-01", "price": 105.0}, {"t": "2026-06-01", "price": 105.0}],
            [{"t": "2026-01-01", "price": 95.0}, {"t": "2026-06-01", "price": 95.0}],
        ],
        "notes": "synthetic",
    }
    hit.update(overrides)
    return hit


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _seed(job_id: str = "cpj_watch", hits=()) -> None:
    store.save_job({"job_id": job_id, "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    if hits:
        store.save_hits(job_id, list(hits))


@pytest.fixture
def tag_instruments(tmp_path):
    """Pin F&O/ETF membership locally: the canonical instruments file is
    gitignored and absent in CI, which otherwise silently yields empty tags."""
    from chart_patterns import universes
    import chart_patterns.tags as tags_mod

    path = tmp_path / "instruments.json"
    path.write_text(json.dumps([
        {"segment": "NSE_FO", "underlying_type": "EQUITY", "underlying_symbol": "RELIANCE"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "isin": "INF204KB14I2", "trading_symbol": "NIFTYBEES"},
        {"segment": "NSE_EQ", "instrument_type": "EQ", "isin": "INE982V01025", "trading_symbol": "JETFREIGHT"},
    ]), encoding="utf-8")
    universes.set_instruments_path(path)
    tags_mod._membership.cache_clear()
    yield
    universes.set_instruments_path(None)
    tags_mod._membership.cache_clear()


def test_arm_empty_store_returns_empty(cp_store):
    assert watch_mod.arm("breakout") == []


def test_arm_unknown_setup_raises(cp_store):
    with pytest.raises(ValueError):
        watch_mod.arm("nope")


def test_arm_row_shape_and_levels(cp_store):
    _seed(hits=[_hit("AAA")])
    rows = watch_mod.arm("breakout")
    assert len(rows) == 1
    assert rows[0] == {
        "symbol": "AAA",
        "setup_id": "breakout",
        "trigger_level": pytest.approx(105.0),
        "invalidate_level": pytest.approx(95.0),
        "base_days": 120,
        "range_pct": pytest.approx(10.0),
        "confidence": pytest.approx(60.0),
        "status": "forming",
        "end_date": "2026-06-01",
        "fresh": False,
    }


def test_arm_falls_back_to_range_derived_low(cp_store):
    hit = _hit("AAA", trendlines=[])
    _seed(hits=[hit])
    rows = watch_mod.arm("breakout")
    assert len(rows) == 1
    assert rows[0]["invalidate_level"] == pytest.approx(105.0 * (1 - 10.0 / 100.0))


def test_arm_filters_status_base_days_and_range(cp_store):
    _seed(hits=[
        _hit("KEEP", status="forming", base_days=90, range_pct=12.0),
        # Stale ``confirmed`` (+18% above its box) -> still excluded.
        _hit("BROKE", status="confirmed", base_days=90, range_pct=12.0,
             breakout_level=100.0, end_price=118.0, range_pos=280.0,
             trendlines=[
                 [{"t": "2026-01-01", "price": 100.0}, {"t": "2026-06-01", "price": 100.0}],
                 [{"t": "2026-01-01", "price": 90.0}, {"t": "2026-06-01", "price": 90.0}],
             ]),
        _hit("BADSTATUS", status="cancelled", base_days=90, range_pct=12.0),
        _hit("SHORT", status="forming", base_days=30, range_pct=12.0),
        _hit("WIDE", status="forming", base_days=90, range_pct=25.0),
    ])
    rows = watch_mod.arm("breakout")
    # ``confirmed`` far above the box (stale breakout) -> not a candidate.
    assert [r["symbol"] for r in rows] == ["KEEP"]


def test_arm_includes_fresh_confirmed_but_not_stale(cp_store):
    """DEVX case: stored ``confirmed`` ~0.5% above its box is armed with
    ``fresh=True``; a stale ``confirmed`` ~18% above is excluded."""
    devx_top = [
        {"t": "2026-01-01", "price": 36.95},
        {"t": "2026-06-01", "price": 36.95},
    ]
    devx_low = [
        {"t": "2026-01-01", "price": 33.50},
        {"t": "2026-06-01", "price": 33.50},
    ]
    _seed(hits=[
        _hit("DEVX", status="confirmed", base_days=90, range_pct=10.3,
             breakout_level=36.95, end_price=37.15, range_pos=105.8,
             trendlines=[devx_top, devx_low]),
        _hit("STALE", status="confirmed", base_days=90, range_pct=10.0,
             breakout_level=100.0, end_price=118.0, range_pos=280.0,
             trendlines=[
                 [{"t": "2026-01-01", "price": 100.0}, {"t": "2026-06-01", "price": 100.0}],
                 [{"t": "2026-01-01", "price": 90.0}, {"t": "2026-06-01", "price": 90.0}],
             ]),
    ])
    rows = watch_mod.arm("breakout")
    assert [r["symbol"] for r in rows] == ["DEVX"]
    devx = rows[0]
    assert devx["fresh"] is True
    assert devx["trigger_level"] == pytest.approx(36.95)
    assert devx["status"] == "confirmed"


def test_arm_confirmed_without_range_pos_falls_back_to_end_price(cp_store):
    """No usable ``range_pos``: freshness comes from the stored close's gap
    to ``breakout_level`` (small gap armed, large gap excluded)."""
    _seed(hits=[
        _hit("FRESH", status="confirmed", base_days=90, range_pct=12.0,
             breakout_level=105.0, end_price=105.5, range_pos=None),
        _hit("STALE", status="confirmed", base_days=90, range_pct=12.0,
             breakout_level=105.0, end_price=125.0, range_pos=None),
    ])
    rows = watch_mod.arm("breakout")
    assert [r["symbol"] for r in rows] == ["FRESH"]
    assert rows[0]["fresh"] is True


def test_arm_respects_overrides(cp_store):
    _seed(hits=[_hit("AAA", base_days=90, range_pct=12.0)])
    assert watch_mod.arm("breakout", min_base_days=100) == []
    assert watch_mod.arm("breakout", max_range_pct=10.0) == []
    assert len(watch_mod.arm("breakout", min_base_days=60, max_range_pct=15.0)) == 1


def test_arm_dedupes_by_symbol_highest_confidence(cp_store):
    _seed(hits=[
        _hit("AAA", confidence=55.0, start_date="2026-01-01", breakout_level=105.0),
        _hit("AAA", confidence=80.0, start_date="2026-02-01", breakout_level=107.0),
        _hit("BBB", confidence=70.0, start_date="2026-01-01"),
    ])
    rows = watch_mod.arm("breakout")
    assert sorted(r["symbol"] for r in rows) == ["AAA", "BBB"]
    aaa = next(r for r in rows if r["symbol"] == "AAA")
    assert aaa["confidence"] == pytest.approx(80.0)
    assert aaa["trigger_level"] == pytest.approx(107.0)


def test_arm_symbol_and_timeframe_scope(cp_store):
    _seed(job_id="cpj_w1", hits=[_hit("AAA")])
    assert [r["symbol"] for r in watch_mod.arm("breakout", symbol="aaa")] == ["AAA"]
    assert watch_mod.arm("breakout", symbol="ZZZ") == []
    assert watch_mod.arm("breakout", timeframe="1W") == []




def _row(symbol: str, trigger: float = 105.0, low: float = 95.0, fresh: bool = False) -> dict:
    return {
        "symbol": symbol,
        "setup_id": "breakout",
        "trigger_level": trigger,
        "invalidate_level": low,
        "base_days": 120,
        "range_pct": 10.0,
        "confidence": 60.0,
        "status": "forming",
        "end_date": "2026-06-01",
        "fresh": fresh,
    }


@pytest.fixture
def mock_quotes(monkeypatch):
    """Seed LTP + TV rel-vol + vol_adj: ``{symbol: (ltp, vol)}`` (None = missing).

    The ``vol`` leg doubles as TV ``rel_volume`` (daily context) and as the
    time-adjusted ``vol_adj`` gate, so gate tests read plainly; tests that
    need the two to differ stub ``vol_adj_map`` (or the candle fetch)
    directly.
    """
    state: dict = {}

    def fake_ltp(symbols):
        return {s: px for s, (px, _rel) in state.items() if s in symbols and px is not None}

    def fake_tape(symbol, timeframe="1m"):
        return None  # missing stays missing

    def fake_tv(symbols):
        return {s: {"rel_volume": rel} for s, (_px, rel) in state.items() if s in symbols}

    def fake_vol(symbols, now=None):
        return {s: rel for s, (_px, rel) in state.items() if s in symbols and rel is not None}

    monkeypatch.setattr(watch_mod, "_ltp_prices", fake_ltp)
    monkeypatch.setattr(watch_mod, "_tape_price", fake_tape)
    monkeypatch.setattr(watch_mod, "vol_adj_map", fake_vol)
    import chart_patterns.tv_prefilter as tv

    monkeypatch.setattr(tv, "fetch_tv_volume_metrics", fake_tv)
    return state


def test_live_triggered(mock_quotes):
    mock_quotes["AAA"] = (110.0, 2.0)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["ltp"] == pytest.approx(110.0)
    assert row["rel_volume"] == pytest.approx(2.0)
    assert row["vol_adj"] == pytest.approx(2.0)
    assert row["pct_to_trigger"] == pytest.approx(4.76, abs=0.01)
    assert row["state"] == "triggered"


def test_live_armed_below_trigger(mock_quotes):
    mock_quotes["AAA"] = (103.0, 2.5)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["state"] == "armed"
    assert row["pct_to_trigger"] < 0


def test_live_armed_when_volume_light(mock_quotes):
    mock_quotes["AAA"] = (106.0, 0.5)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["state"] == "armed"


def test_live_invalidated(mock_quotes):
    mock_quotes["AAA"] = (93.0, 0.8)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["state"] == "invalidated"


def test_live_missing_price_stays_armed(mock_quotes):
    mock_quotes["AAA"] = (None, 2.0)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["ltp"] is None
    assert row["pct_to_trigger"] is None
    assert row["state"] == "armed"


def test_tape_fallback_parallel_and_cached(monkeypatch):
    """Empty LTP falls back to one 1m tape fetch per missing symbol, fanned
    out over a bounded pool and memoised, so a repeat poll refetches nothing."""
    import threading
    import time

    import pandas as pd

    import chart_patterns.candles as candles
    import chart_patterns.tv_prefilter as tv

    watch_mod._TAPE_CACHE.clear()
    calls: list = []
    active = {"n": 0, "peak": 0}
    lock = threading.Lock()

    def fake_fetch(symbol, tf_id, **kwargs):
        with lock:
            calls.append(symbol)
            active["n"] += 1
            active["peak"] = max(active["peak"], active["n"])
        try:
            time.sleep(0.05)
        finally:
            with lock:
                active["n"] -= 1
        return pd.DataFrame({"close": [100.0, 101.5]})

    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(watch_mod, "_ltp_prices", lambda symbols: {})
    monkeypatch.setattr(watch_mod, "vol_adj_map", lambda symbols, now=None: {s: 2.0 for s in symbols})
    monkeypatch.setattr(
        tv, "fetch_tv_volume_metrics",
        lambda symbols: {s: {"rel_volume": 2.0} for s in symbols},
    )
    try:
        assert 4 <= watch_mod._TAPE_WORKERS <= 6  # bounded fan-out
        rows = [_row(s) for s in ("A1", "A2", "A3", "A4")]
        out = watch_mod.live(rows)
        assert [r["ltp"] for r in out] == pytest.approx([101.5] * 4)
        assert sorted(calls) == ["A1", "A2", "A3", "A4"]  # missing-only
        assert active["peak"] > 1  # genuinely parallel, not serial

        out2 = watch_mod.live(rows)
        assert [r["ltp"] for r in out2] == pytest.approx([101.5] * 4)
        assert len(calls) == 4  # second poll served from the TTL cache
    finally:
        watch_mod._TAPE_CACHE.clear()


def test_tape_fallback_total_failure_stays_armed(monkeypatch):
    """LTP empty + tape empty: rows stay ``armed`` with ``ltp=None``."""
    import chart_patterns.tv_prefilter as tv

    watch_mod._TAPE_CACHE.clear()
    monkeypatch.setattr(watch_mod, "_ltp_prices", lambda symbols: {})
    monkeypatch.setattr(watch_mod, "_tape_price", lambda symbol, timeframe="1m": None)
    monkeypatch.setattr(watch_mod, "vol_adj_map", lambda symbols, now=None: {})
    monkeypatch.setattr(tv, "fetch_tv_volume_metrics", lambda symbols: {})
    try:
        (row,) = watch_mod.live([_row("AAA")])
        assert row["ltp"] is None
        assert row["state"] == "armed"
    finally:
        watch_mod._TAPE_CACHE.clear()


def test_token_reads_only_the_analytics_env(monkeypatch):
    """The watch resolver has no OAuth DB/file/env fallback."""
    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", "legacy_should_be_ignored")
    monkeypatch.setattr(
        "db.models.get_shared_broker_token",
        lambda name: {"access_token": "db_should_be_ignored"},
    )
    with pytest.raises(HTTPException) as exc:
        watch_mod._token()
    assert exc.value.status_code == 503

    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", " analytics_token ")
    assert watch_mod._token() == "analytics_token"


def test_legacy_oauth_refresh_helpers_are_gone():
    for name in ("_broker_token_data", "_upstox_token_expired", "_try_refresh_upstox_token"):
        assert not hasattr(watch_mod, name)


def test_ltp_uses_the_analytics_token_once(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics_token")
    monkeypatch.setattr(
        watch_mod, "_instrument_keys", lambda symbols: {s: f"KEY:{s}" for s in symbols}
    )

    import requests

    used: list = []

    class _Resp:
        status_code = 200

        def json(self):
            return {"data": {"KEY:AAA": {"last_price": 111.0}}}

    def fake_get(url, params=None, headers=None, timeout=None):
        used.append(headers["Authorization"])
        return _Resp()

    monkeypatch.setattr(requests, "get", fake_get)
    assert watch_mod._ltp_prices(["AAA"]) == {"AAA": 111.0}
    assert used == ["Bearer analytics_token"]


def test_ltp_401_returns_empty_without_refresh(monkeypatch):
    """A rejected token ends the batch; there is no OAuth refresh to retry."""
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics_token")
    monkeypatch.setattr(
        watch_mod, "_instrument_keys", lambda symbols: {s: f"KEY:{s}" for s in symbols}
    )

    import requests

    used: list = []

    class _Resp:
        status_code = 401

        def json(self):
            return {"data": {}}

    def fake_get(url, params=None, headers=None, timeout=None):
        used.append(headers["Authorization"])
        return _Resp()

    monkeypatch.setattr(requests, "get", fake_get)
    assert watch_mod._ltp_prices(["AAA"]) == {}
    assert used == ["Bearer analytics_token"]


def test_live_honours_min_rel_volume(mock_quotes):
    mock_quotes["AAA"] = (110.0, 2.0)
    (row,) = watch_mod.live([_row("AAA")], min_rel_volume=3.0)
    assert row["state"] == "armed"


def test_live_fresh_cross_triggered(mock_quotes):
    """A fresh-cross row (armed from a fresh ``confirmed`` break) with the
    live price above the trigger and confirming volume is ``triggered`` —
    even though the last completed bar was already above the box."""
    mock_quotes["AAA"] = (37.40, 2.0)
    (row,) = watch_mod.live([_row("AAA", trigger=36.95, low=33.50, fresh=True)])
    assert row["ltp"] == pytest.approx(37.40)
    assert row["state"] == "triggered"


def test_live_fresh_cross_unknown_volume_triggered(mock_quotes):
    """Fresh cross holding above the trigger with no volume measurement is
    ``triggered``; the same bar on a non-fresh row stays ``armed``."""
    mock_quotes["AAA"] = (110.0, None)
    mock_quotes["BBB"] = (110.0, None)
    fresh_row, plain_row = watch_mod.live([
        _row("AAA", fresh=True),
        _row("BBB", fresh=False),
    ])
    assert fresh_row["state"] == "triggered"
    assert plain_row["state"] == "armed"




@pytest.fixture
def cp_client(test_db_engine, mock_quotes):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    app = FastAPI()
    app.include_router(router)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        store.reset_session_factory()


def test_watch_setups_contract(cp_client):
    resp = cp_client.get("/api/chart-patterns/watch/setups")
    assert resp.status_code == 200
    assert resp.json() == {
        "setups": [
            {
                "id": "breakout",
                "label": "Long-base breakout",
                "description": "Long tight base; trigger = box high, invalidate = box low",
                "default_min_rel_volume": 0.7,
            },
            {
                "id": "near_52w",
                "label": "Near 52W high + accumulation",
                "description": "Within ~5% of the prior 52W high with volume accumulation (OBV, up/down volume, rising volume/lows)",
                "default_min_rel_volume": 0.7,
            },
        ]
    }


def test_watch_contract(cp_client, mock_quotes):
    _seed(hits=[_hit("AAA")])
    mock_quotes["AAA"] = (110.0, 2.0)
    resp = cp_client.get("/api/chart-patterns/watch?setup=breakout")
    assert resp.status_code == 200
    data = resp.json()
    assert data["setup"] == "breakout"
    assert data["min_rel_volume"] == pytest.approx(0.7)
    assert data["updated_at"]
    assert len(data["items"]) == 1
    item = data["items"][0]
    assert set(item) == {
        "symbol", "setup_id", "trigger_level", "invalidate_level", "base_days",
        "range_pct", "confidence", "status", "end_date", "fresh",
        "ltp", "rel_volume", "vol_adj", "pct_to_trigger", "state", "tags",
    }
    assert item["state"] == "triggered"
    assert item["tags"] == tags_for("AAA")


def test_watch_row_tags_etf(cp_client, mock_quotes, tag_instruments):
    """NIFTYBEES carries an INF ISIN -> ``["ETF"]`` on every watch row."""
    _seed(hits=[_hit("NIFTYBEES", base_days=90, range_pct=10.0)])
    mock_quotes["NIFTYBEES"] = (400.0, 2.0)
    resp = cp_client.get("/api/chart-patterns/watch?setup=breakout")
    assert resp.status_code == 200
    assert resp.json()["items"][0]["tags"] == ["ETF"]


def test_watch_row_tags_fno(cp_client, mock_quotes, tag_instruments):
    """RELIANCE is an F&O underlying with an INE ISIN -> ``["F&O"]``."""
    _seed(hits=[_hit("RELIANCE", base_days=90, range_pct=10.0)])
    mock_quotes["RELIANCE"] = (2600.0, 2.0)
    resp = cp_client.get("/api/chart-patterns/watch?setup=breakout")
    assert resp.status_code == 200
    assert resp.json()["items"][0]["tags"] == ["F&O"]


def test_watch_row_tags_plain(cp_client, mock_quotes, tag_instruments):
    """JETFREIGHT is an INE company not in F&O -> ``[]``."""
    _seed(hits=[_hit("JETFREIGHT", base_days=90, range_pct=10.0)])
    mock_quotes["JETFREIGHT"] = (150.0, 2.0)
    resp = cp_client.get("/api/chart-patterns/watch?setup=breakout")
    assert resp.status_code == 200
    assert resp.json()["items"][0]["tags"] == []


def test_watch_unknown_setup_404(cp_client):
    resp = cp_client.get("/api/chart-patterns/watch?setup=nope")
    assert resp.status_code == 404


def test_watch_empty_store(cp_client):
    resp = cp_client.get("/api/chart-patterns/watch?setup=breakout")
    assert resp.status_code == 200
    assert resp.json()["items"] == []


def test_watch_normalizes_universe_spellings(cp_client, mock_quotes):
    """ALL/all resolve to all_equity, matching the /results read posture."""
    store.save_job({
        "job_id": "cpj_watch_all", "universe": "all_equity", "timeframe": "1D",
        "status": "completed",
    })
    store.save_hits("cpj_watch_all", [_hit("AAA")])
    mock_quotes["AAA"] = (110.0, 2.0)

    for spelling in ("ALL", "all"):
        resp = cp_client.get(
            "/api/chart-patterns/watch",
            params={"setup": "breakout", "universe": spelling},
        )
        assert resp.status_code == 200, spelling
        assert [r["symbol"] for r in resp.json()["items"]] == ["AAA"]


def test_watch_unknown_timeframe_is_empty_200_not_422(cp_client, mock_quotes):
    """Pinned with /results: unknown TF = empty filter. Watch is an arm()
    polling consumer, so a stale TF degrades to no rows, never an error."""
    _seed(hits=[_hit("AAA")])
    mock_quotes["AAA"] = (110.0, 2.0)

    resp = cp_client.get(
        "/api/chart-patterns/watch",
        params={"setup": "breakout", "timeframe": "banana"},
    )
    assert resp.status_code == 200
    assert resp.json()["items"] == []

    stream = cp_client.get(
        "/api/chart-patterns/watch/stream",
        params={"setup": "breakout", "timeframe": "banana"},
    )
    assert stream.status_code == 200
    assert "event: meta" in stream.text
    assert "event: done" in stream.text
    assert "event: item" not in stream.text




def _near52w_frame(n=30, start=90.0, step=0.3, vol_start=1000.0, vol_step=100.0):
    """Rising 1D frame: prior high = high[-2], latest bar spikes through it."""
    import pandas as pd

    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    close = [start + i * step for i in range(n)]
    return pd.DataFrame(
        {
            "open": [c - 0.1 for c in close],
            "high": [c + 0.5 for c in close],
            "low": [c - 0.5 for c in close],
            "close": close,
            "volume": [vol_start + i * vol_step for i in range(n)],
        },
        index=idx,
    )


def _recording_near52w_fetch(calls):
    """Fetch seam that records requested symbols and serves a rising frame."""

    def fake_fetch(sym, tf, **kwargs):
        calls.append(sym)
        return _near52w_frame()

    return fake_fetch


@pytest.fixture
def near52w_env(monkeypatch, tmp_path):
    """Isolated computed arm: tmp disk cache, fixed session, fake universe."""
    from chart_patterns import universes

    monkeypatch.setattr(watch_mod, "_NEAR52W_CACHE_DIR", tmp_path / "watch")
    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-09-30")
    monkeypatch.setattr(universes, "get_universe", lambda uid: ["AAA"])
    return tmp_path


def test_near52w_row_fields():
    """Prior high excludes the latest bar; gaps + accumulation are exact."""
    row = watch_mod._near52w_row("aaa", _near52w_frame())
    assert row["symbol"] == "AAA"
    assert row["setup_id"] == "near_52w"
    # Prior high = max high of the first 29 bars = 90 + 28*0.3 + 0.5,
    # set on 2026-01-29; latest bar (2026-01-30) touches it.
    assert row["trigger_level"] == pytest.approx(98.9)
    assert row["last_high"] == pytest.approx(99.2)
    assert row["close"] == pytest.approx(98.7)
    assert row["trigger_date"] == "2026-01-29"
    assert row["last_touch_date"] == "2026-01-30"
    assert row["touched"] is True
    assert row["high_gap"] == pytest.approx((98.9 - 99.2) / 98.9 * 100.0)
    assert row["close_gap"] == pytest.approx((98.9 - 98.7) / 98.9 * 100.0)
    # Invalidate = min low of the last 10 bars = close[20] - 0.5.
    assert row["invalidate_level"] == pytest.approx(95.5)
    # Accumulation: rising prices on rising volume.
    assert row["obv_slope"] > 0
    assert row["updown"] == pytest.approx(34500.0)  # all 10 up, no down volume
    assert row["vol_ratio"] == pytest.approx(3700.0 / 2950.0)
    assert row["rising_lows"] is True
    assert row["base_days"] is None
    assert row["range_pct"] is None
    assert row["status"] == ""
    assert row["confidence"] == 0


def test_near52w_row_short_frame_skipped():
    import pandas as pd

    assert watch_mod._near52w_row("AAA", None) is None
    assert watch_mod._near52w_row("AAA", pd.DataFrame()) is None
    assert watch_mod._near52w_row("AAA", _near52w_frame(n=10)) is None


def test_near52w_daily_fetch_has_zero_session_lag(monkeypatch):
    """Armed rows screen the latest close; a lagged cache misclassifies them."""
    import chart_patterns.candles as candles

    seen: dict = {}

    def fake_fetch(sym, tf, **kwargs):
        seen.update(kwargs)
        return _near52w_frame()

    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)
    row = watch_mod._near52w_fetch_detect("AAA")
    assert row is not None
    assert seen.get("max_lag_sessions") == 0


def test_near52w_row_latest_bar_equals_prior_high():
    """Latest bar re-touches the prior 52W high exactly: touched=True,
    last_touch_date = latest session, trigger_date = bar that set prior high."""
    import pandas as pd

    idx = pd.date_range("2026-01-01", periods=30, freq="D", tz="UTC")
    high = [90.0 + i * 0.1 for i in range(30)]
    high[25] = 100.0  # 2026-01-26 sets the prior high
    high[29] = 100.0  # latest bar re-touches it exactly
    close = [h - 1.0 for h in high]
    low = [h - 2.0 for h in high]
    df = pd.DataFrame(
        {
            "open": close,
            "high": high,
            "low": low,
            "close": close,
            "volume": [1000.0] * 30,
        },
        index=idx,
    )
    row = watch_mod._near52w_row("AAA", df)
    assert row is not None
    assert row["trigger_level"] == pytest.approx(100.0)
    assert row["last_high"] == pytest.approx(100.0)
    assert row["touched"] is True
    assert row["trigger_date"] == "2026-01-26"  # bar that set prior_high
    assert row["last_touch_date"] == "2026-01-30"  # latest bar re-touched
    assert row["high_gap"] == pytest.approx(0.0)


def test_near52w_row_utc_1830_ist_next_day():
    """A bar stamped 18:30 UTC belongs to the next IST session date, so
    trigger_date/last_touch_date use the IST date, not the raw UTC date."""
    import pandas as pd

    idx = pd.DatetimeIndex(
        [pd.Timestamp(f"2026-01-{d:02d} 18:30", tz="UTC") for d in range(1, 26)]
    )
    high = [90.0] * 25
    high[23] = 100.0  # 2026-01-24 18:30 UTC -> IST 2026-01-25
    close = [h - 1.0 for h in high]
    low = [h - 2.0 for h in high]
    df = pd.DataFrame(
        {
            "open": close,
            "high": high,
            "low": low,
            "close": close,
            "volume": [1000.0] * 25,
        },
        index=idx,
    )
    row = watch_mod._near52w_row("AAA", df)
    assert row is not None
    assert row["trigger_level"] == pytest.approx(100.0)
    assert row["trigger_date"] == "2026-01-25"  # IST next day from 18:30 UTC
    assert row["last_touch_date"] == "2026-01-25"
    assert row["touched"] is False  # latest bar (90) never reaches 100


def test_near52w_accumulation_helpers():
    """Extracted pure accumulation helpers reproduce _near52w_row math."""
    # Rising closes on flat volume -> positive OBV slope of exactly 1.0.
    assert watch_mod._obv_slope([10.0, 11.0, 12.0], [10.0, 10.0, 10.0], 9.0) == pytest.approx(
        1.0
    )
    assert watch_mod._obv_slope([], [], 0.0) == pytest.approx(0.0)
    # All up -> up volume itself (30.0); all down -> 0.0; all flat -> neutral 1.0.
    assert watch_mod._updown_ratio([10.0, 11.0, 12.0], [10.0, 10.0, 10.0], 9.0) == pytest.approx(
        30.0
    )
    assert watch_mod._updown_ratio([12.0, 11.0, 10.0], [10.0, 10.0, 10.0], 13.0) == pytest.approx(
        0.0
    )
    assert watch_mod._updown_ratio([10.0, 10.0, 10.0], [10.0, 10.0, 10.0], 10.0) == pytest.approx(
        1.0
    )
    # Mean vol last 5 (200) / mean vol last 20 (125).
    vols = [100.0] * 15 + [200.0] * 5
    assert watch_mod._vol_ratio(vols, 5, 20) == pytest.approx(1.6)
    assert watch_mod._vol_ratio([], 5, 20) == pytest.approx(1.0)
    assert watch_mod._vol_ratio([0.0] * 20, 5, 20) == pytest.approx(1.0)
    # min(low,5) > min(low,10) > min(low,20).
    assert watch_mod._rising_lows([1.0] * 10 + [2.0] * 5 + [3.0] * 5) is True
    assert watch_mod._rising_lows([3.0] * 20) is False
    assert watch_mod._rising_lows([1.0, 2.0]) is False


def test_cache_read_rejects_stale_and_corrupt(tmp_path):
    """Shared cache read rejects corrupt payloads, wrong session, and wrong
    version; serves a valid one. Covers both cache levels' validation."""
    import pickle

    from chart_patterns.watch import _cache_read, _cache_write, DETECTOR_VERSION

    path = tmp_path / "cache.pkl"

    path.write_bytes(b"not a pickle at all")
    assert _cache_read(path, "2026-01-01") is None

    _cache_write(path, "2026-01-01", {"rows": [{"a": 1}]}, sibling_glob="*.pkl")
    assert _cache_read(path, "2026-02-02") is None  # wrong session
    path.write_bytes(pickle.dumps({"session": "2026-01-01", "version": 999, "rows": []}))
    assert _cache_read(path, "2026-01-01") is None  # wrong version

    payload = _cache_read(path, "2026-01-01")
    assert payload is None  # still wrong version

    _cache_write(path, "2026-01-01", {"rows": [{"a": 1}]}, sibling_glob="*.pkl")
    payload = _cache_read(path, "2026-01-01")
    assert payload is not None
    assert payload["session"] == "2026-01-01"
    assert payload["version"] == DETECTOR_VERSION
    assert payload["rows"] == [{"a": 1}]


def test_near52w_old_high_ignored_aplltd():
    """APLLTD regression: a 367-day-old 998 high sits inside tail(252) (only
    28 bars total) so the old 252-bar lookback wrongly made it prior_high and
    kept the screen un-touched. The calendar 52W window excludes it (>365
    days), so the recent 963.35 high becomes the trigger and the latest bar
    (985) touches it."""
    import numpy as np
    import pandas as pd

    recent = pd.bdate_range("2026-10-01", "2026-11-06", tz="UTC")
    n_recent = len(recent)
    high = np.full(n_recent, 950.0)
    close = np.full(n_recent, 940.0)
    high[recent.get_loc(pd.Timestamp("2026-11-04", tz="UTC"))] = 963.35
    high[recent.get_loc(pd.Timestamp("2026-11-06", tz="UTC"))] = 985.00  # latest bar

    idx = pd.DatetimeIndex([pd.Timestamp("2025-11-04", tz="UTC")]).append(recent)
    df = pd.DataFrame(
        {
            "open": np.concatenate([[988.0], close]),
            "high": np.concatenate([[998.0], high]),
            "low": np.concatenate([[980.0], close - 10.0]),
            "close": np.concatenate([[990.0], close]),
            "volume": np.full(1 + n_recent, 1000.0),
        },
        index=idx,
    )

    row = watch_mod._near52w_row("APLLTD", df)
    assert row is not None
    # Old 998 (>365 days old) excluded -> prior high is the recent 963.35.
    assert row["trigger_level"] == pytest.approx(963.35)
    assert row["trigger_date"] == "2026-11-04"
    # Latest bar 985 >= 963.35 -> touched; last touch = latest session.
    assert row["touched"] is True
    assert row["last_touch_date"] == "2026-11-06"
    assert row["last_high"] == pytest.approx(985.00)
    assert row["close_gap"] == pytest.approx((963.35 - 940.0) / 963.35 * 100.0)


def test_near52w_recent_new_high_touches():
    """A recent bar printing a new high within the window -> touched=True and
    last_touch_date = that session; trigger_date still points at the prior
    high bar (not the touching bar)."""
    row = watch_mod._near52w_row("AAA", _near52w_frame())
    assert row["touched"] is True
    assert row["trigger_date"] == "2026-01-29"  # bar that set prior_high 98.9
    assert row["last_touch_date"] == "2026-01-30"  # latest bar touched it


def test_near52w_short_history_fallback():
    """21 bars (all within 365 days): only 20 in-window bars < MIN_BARS, so
    the tail(252) fallback runs and a row is still returned."""
    row = watch_mod._near52w_row("AAA", _near52w_frame(n=21))
    assert row is not None
    assert row["trigger_level"] == pytest.approx(96.2)  # high of 2026-01-20
    assert row["trigger_date"] == "2026-01-20"
    assert row["touched"] is True
    assert row["last_touch_date"] == "2026-01-21"  # latest bar touched it


def test_near52w_arm_filter_gap_or_touched(monkeypatch, near52w_env):
    """close_gap <= 5 armed; far-below excluded; touched-with-weak-close armed."""
    import pandas as pd

    from chart_patterns import candles

    near = _near52w_frame()  # close_gap ~0.2% -> armed
    near.loc[near.index[-1], ["high", "low", "close"]] = [98.8, 97.5, 98.7]  # just shy: not touched
    far = _near52w_frame()
    far.loc[far.index[-1], ["high", "low", "close"]] = [86.0, 84.0, 85.0]
    dip = _near52w_frame()
    dip.loc[dip.index[-1], ["high", "low", "close"]] = [99.5, 83.0, 84.0]
    frames = {"NEAR": near, "FAR": far, "DIP": dip}

    from chart_patterns import universes

    monkeypatch.setattr(universes, "get_universe", lambda uid: list(frames))
    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda sym, tf, **kwargs: frames[sym])

    rows = watch_mod.arm("near_52w", universe="nifty500")
    assert sorted(r["symbol"] for r in rows) == ["DIP", "NEAR"]
    dip_row = next(r for r in rows if r["symbol"] == "DIP")
    assert dip_row["touched"] is True
    assert dip_row["close_gap"] == pytest.approx((98.9 - 84.0) / 98.9 * 100.0)
    # Ordered by close_gap ascending: NEAR (~0.2%) before DIP (~15%).
    assert [r["symbol"] for r in rows] == ["NEAR", "DIP"]
    # Gap override tightens the screen but never drops a touched name.
    assert [r["symbol"] for r in watch_mod.arm("near_52w", universe="nifty500", max_gap=0.1)] == ["DIP"]
    assert [r["symbol"] for r in watch_mod.arm("near_52w", universe="nifty500", max_gap=0.3)] == ["NEAR", "DIP"]


def test_near52w_arm_cache_reused_and_session_invalidates(monkeypatch, near52w_env):
    """Second call serves the disk cache (no fetches); a session roll
    recomputes. Fetch failures never raise (``[]``)."""
    from chart_patterns import candles

    calls: list = []

    monkeypatch.setattr(
        candles, "fetch_for_timeframe", _recording_near52w_fetch(calls)
    )

    first = watch_mod.arm("near_52w", universe="nifty500")
    assert [r["symbol"] for r in first] == ["AAA"]
    assert calls == ["AAA"]

    second = watch_mod.arm("near_52w", universe="nifty500")
    assert second == first
    assert calls == ["AAA"]  # cache hit: no refetch

    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-10-01")
    third = watch_mod.arm("near_52w", universe="nifty500")
    assert [r["symbol"] for r in third] == ["AAA"]
    assert calls == ["AAA", "AAA"]  # new session: recomputed
    assert len(list((near52w_env / "watch").glob("*.pkl"))) == 1  # old session pruned

    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda sym, tf, **kwargs: None)
    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-10-02")
    assert watch_mod.arm("near_52w", universe="nifty500") == []

    def _boom(sym, tf, **kwargs):
        raise RuntimeError("tape down")

    monkeypatch.setattr(candles, "fetch_for_timeframe", _boom)
    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-10-03")
    assert watch_mod.arm("near_52w", universe="nifty500") == []


def test_near52w_arm_symbol_scope_and_unknown_universe(monkeypatch, near52w_env):
    from chart_patterns import candles

    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda sym, tf, **kwargs: _near52w_frame())
    rows = watch_mod.arm("near_52w", symbol="aaa")
    assert [r["symbol"] for r in rows] == ["AAA"]
    assert watch_mod.arm("near_52w") == []

    from chart_patterns import universes

    def _boom(uid):
        raise ValueError(f"Unknown universe {uid!r}")

    monkeypatch.setattr(universes, "get_universe", _boom)
    assert watch_mod.arm("near_52w", universe="nope") == []


def test_near52w_live_passthrough(mock_quotes):
    """live() classifies computed rows and keeps the extra keys untouched."""
    row = watch_mod._near52w_row("AAA", _near52w_frame())
    mock_quotes["AAA"] = (105.0, 2.0)  # above the 98.9 prior high, heavy volume
    (out,) = watch_mod.live([row])
    assert out["state"] == "triggered"
    assert out["ltp"] == pytest.approx(105.0)
    assert out["pct_to_trigger"] == pytest.approx(round((105.0 - 98.9) / 98.9 * 100.0, 2))
    assert out["tags"] == tags_for("AAA")
    for key in ("touched", "trigger_date", "last_touch_date", "high_gap",
                "close_gap", "obv_slope", "updown", "vol_ratio",
                "rising_lows", "close", "last_high"):
        assert out[key] == row[key]


def test_live_attaches_tags(mock_quotes, tag_instruments):
    """live() stamps every row with ``tags_for(symbol)`` even when armed rows
    carry none."""
    mock_quotes["AAA"] = (110.0, 2.0)
    (row,) = watch_mod.live([_row("AAA")])
    assert row["tags"] == tags_for("AAA")
    mock_quotes["NIFTYBEES"] = (400.0, 2.0)
    (row,) = watch_mod.live([_row("NIFTYBEES")])
    assert row["tags"] == ["ETF"]


def test_watch_near52w_contract(cp_client, mock_quotes, monkeypatch, tmp_path):
    """GET /watch?setup=near_52w: computed item shape + live keys."""
    from chart_patterns import candles, universes

    # universe=nifty500 is a snapshot scope: force a fast-path miss so the
    # endpoint takes arm + live instead of serving Redis-mirrored rows written
    # by the background job (external state, unrelated to this contract).
    monkeypatch.setattr(watch_mod, "get_snapshot", lambda *args, **kwargs: None)
    monkeypatch.setattr(watch_mod, "_NEAR52W_CACHE_DIR", tmp_path / "watch")
    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-09-30")
    monkeypatch.setattr(universes, "get_universe", lambda uid: ["AAA"])
    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda sym, tf, **kwargs: _near52w_frame())
    mock_quotes["AAA"] = (105.0, 2.0)

    resp = cp_client.get("/api/chart-patterns/watch?setup=near_52w&universe=nifty500")
    assert resp.status_code == 200
    data = resp.json()
    assert data["setup"] == "near_52w"
    assert len(data["items"]) == 1
    item = data["items"][0]
    assert set(item) == {
        "symbol", "setup_id", "trigger_level", "invalidate_level", "close",
        "last_high", "trigger_date", "last_touch_date", "touched",
        "high_gap", "close_gap", "obv_slope", "updown", "vol_ratio",
        "rising_lows", "base_days", "range_pct", "status", "confidence",
        "ltp", "rel_volume", "vol_adj", "pct_to_trigger", "state", "tags",
    }
    assert item["state"] == "triggered"
    assert item["setup_id"] == "near_52w"
    assert item["tags"] == tags_for("AAA")




def test_near52w_detect_cache_reused_across_scopes(monkeypatch, near52w_env):
    """Whole-screen miss + per-symbol hit: a symbol-scoped re-screen of the
    same session performs zero fetches (detection cache, no re-detection)."""
    from chart_patterns import candles, universes

    calls: list = []

    monkeypatch.setattr(
        candles, "fetch_for_timeframe", _recording_near52w_fetch(calls)
    )
    monkeypatch.setattr(universes, "get_universe", lambda uid: ["AAA"])

    first = watch_mod.arm("near_52w", universe="nifty500")
    assert [r["symbol"] for r in first] == ["AAA"]
    assert calls == ["AAA"]
    assert len(list((near52w_env / "watch" / "detect").glob("*.pkl"))) == 1

    second = watch_mod.arm("near_52w", symbol="aaa")  # new screen key, same session
    assert second == first
    assert calls == ["AAA"]  # no refetch: per-symbol detection cache hit


def test_near52w_detect_cache_version_bump_recomputes(monkeypatch, near52w_env):
    """A ``DETECTOR_VERSION`` bump invalidates both cache levels (re-detect)."""
    from chart_patterns import candles, universes

    calls: list = []

    monkeypatch.setattr(
        candles, "fetch_for_timeframe", _recording_near52w_fetch(calls)
    )
    monkeypatch.setattr(universes, "get_universe", lambda uid: ["AAA"])

    watch_mod.arm("near_52w", universe="nifty500")
    assert calls == ["AAA"]
    watch_mod.arm("near_52w", universe="nifty500")
    assert calls == ["AAA"]  # screen hit: no refetch

    monkeypatch.setattr(watch_mod, "DETECTOR_VERSION", 999)
    rows = watch_mod.arm("near_52w", universe="nifty500")
    assert [r["symbol"] for r in rows] == ["AAA"]
    assert calls == ["AAA", "AAA"]  # version mismatch: recomputed


def test_near52w_arm_passes_use_processes_through(monkeypatch, near52w_env):
    """``arm(..., use_processes=True)`` reaches ``run_symbols``; the default
    stays ``False`` so the API path never forks a web worker."""
    from chart_patterns import candles, universes

    monkeypatch.setattr(universes, "get_universe", lambda uid: ["AAA"])
    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda sym, tf, **kwargs: _near52w_frame())

    seen: dict = {}
    real = watch_mod.run_symbols

    def spy(fn, symbols, *, workers=None, use_processes=None):
        seen["use_processes"] = use_processes
        # Stay in-process under test (no fork); the recorded flag is the point.
        return real(fn, list(symbols), workers=workers, use_processes=False)

    monkeypatch.setattr(watch_mod, "run_symbols", spy)
    watch_mod.arm("near_52w", universe="nifty500")
    assert seen["use_processes"] is False

    # New session forces a re-screen so run_symbols is entered again.
    monkeypatch.setattr(watch_mod, "_near52w_session", lambda: "2026-10-01")
    watch_mod.arm("near_52w", universe="nifty500", use_processes=True)
    assert seen["use_processes"] is True




def _vol_adj_frames(today_vols=(100.0, 100.0, 100.0, 100.0), avg_vol=1000.0):
    """(1m tape, 1D frame) pair: today's IST-session tape sums to
    ``sum(today_vols)``; the daily frame's last-10 mean is ``avg_vol``."""
    import pandas as pd

    from datetime import datetime

    import config

    now = datetime.now(config.IST)
    day = now.date()
    open_ist = datetime(day.year, day.month, day.day, 9, 15, tzinfo=config.IST)
    idx_utc = pd.date_range(start=open_ist, periods=len(today_vols), freq="min").tz_convert("UTC")
    tape = pd.DataFrame(
        {"close": [100.0] * len(today_vols), "volume": list(today_vols)},
        index=idx_utc,
    )
    daily = pd.DataFrame(
        {"close": [100.0] * 15, "volume": [avg_vol] * 15},
        index=pd.date_range("2026-01-01", periods=15, freq="D", tz="UTC"),
    )
    return tape, daily, now


def test_vol_adj_formula(monkeypatch):
    """400 shares by 09:18 on a 1000/day name at fraction 0.16 → 2.5×."""
    from chart_patterns import candles

    tape, daily, now = _vol_adj_frames()

    def fake_fetch(symbol, tf_id, **kwargs):
        return tape if tf_id == "1m" else daily

    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(watch_mod, "_vol_adj_session_fraction", lambda now=None: 0.16)
    assert watch_mod._vol_adj_one("AAA", now) == pytest.approx(400.0 / (1000.0 * 0.16))


def test_vol_adj_session_fraction_clamps():
    """Pre-open pins at 0.05, mid-session is proportional, close pins at 1.0."""
    from datetime import datetime

    import config

    def at(hour: int, minute: int):
        return datetime(2026, 10, 6, hour, minute, tzinfo=config.IST)

    assert watch_mod._vol_adj_session_fraction(at(8, 0)) == pytest.approx(0.05)
    assert watch_mod._vol_adj_session_fraction(at(9, 15)) == pytest.approx(0.05)
    assert watch_mod._vol_adj_session_fraction(at(12, 22)) == pytest.approx(187.0 / 375.0)
    assert watch_mod._vol_adj_session_fraction(at(15, 30)) == pytest.approx(1.0)
    assert watch_mod._vol_adj_session_fraction(at(18, 0)) == pytest.approx(1.0)


def test_vol_adj_none_on_missing_or_zero_inputs(monkeypatch):
    """Empty tape, missing volume column, zero 10d average, or a down fetcher
    all yield ``None`` — never raise."""
    import pandas as pd

    from chart_patterns import candles

    tape, daily, now = _vol_adj_frames()
    monkeypatch.setattr(watch_mod, "_vol_adj_session_fraction", lambda now=None: 0.5)

    def fake_fetch(symbol, tf_id, **kwargs):
        if tf_id == "1m":
            return tape
        return daily

    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)
    assert watch_mod._vol_adj_one("AAA", now) == pytest.approx(400.0 / (1000.0 * 0.5))

    monkeypatch.setattr(candles, "fetch_for_timeframe", lambda *a, **k: pd.DataFrame())
    assert watch_mod._vol_adj_one("AAA", now) is None

    no_vol = tape.drop(columns=["volume"])
    monkeypatch.setattr(
        candles, "fetch_for_timeframe",
        lambda sym, tf, **k: no_vol if tf == "1m" else daily,
    )
    assert watch_mod._vol_adj_one("AAA", now) is None

    flat = daily.assign(volume=0.0)
    monkeypatch.setattr(
        candles, "fetch_for_timeframe",
        lambda sym, tf, **k: tape if tf == "1m" else flat,
    )
    assert watch_mod._vol_adj_one("AAA", now) is None

    def _boom(*a, **k):
        raise RuntimeError("tape down")

    monkeypatch.setattr(candles, "fetch_for_timeframe", _boom)
    assert watch_mod._vol_adj_one("AAA", now) is None
    assert watch_mod.vol_adj_map(["AAA", "BBB"]) == {}


def test_vol_adj_map_memoised(monkeypatch):
    """A repeat poll serves the TTL cache: no refetch of tape/daily."""
    from chart_patterns import candles

    tape, daily, _now = _vol_adj_frames()
    calls: list = []

    def fake_fetch(symbol, tf_id, **kwargs):
        calls.append((symbol, tf_id))
        return tape if tf_id == "1m" else daily

    watch_mod._VOL_ADJ_CACHE.clear()
    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(watch_mod, "_vol_adj_session_fraction", lambda now=None: 0.5)
    try:
        first = watch_mod.vol_adj_map(["AAA"])
        second = watch_mod.vol_adj_map(["AAA"])
        assert first == second
        assert first["AAA"] == pytest.approx(400.0 / (1000.0 * 0.5))
        assert sorted(calls) == [("AAA", "1D"), ("AAA", "1m")]
    finally:
        watch_mod._VOL_ADJ_CACHE.clear()


def test_live_gate_uses_vol_adj_not_tv_rel(mock_quotes, monkeypatch):
    """Above the trigger with a hot TV rel-vol but cold vol_adj stays armed —
    the gate no longer reads TradingView's full-day-average field."""
    mock_quotes["AAA"] = (110.0, 5.0)
    monkeypatch.setattr(watch_mod, "vol_adj_map", lambda symbols, now=None: {"AAA": 0.3})
    (row,) = watch_mod.live([_row("AAA")])
    assert row["rel_volume"] == pytest.approx(5.0)
    assert row["vol_adj"] == pytest.approx(0.3)
    assert row["state"] == "armed"

    monkeypatch.setattr(watch_mod, "vol_adj_map", lambda symbols, now=None: {"AAA": 2.5})
    (row,) = watch_mod.live([_row("AAA")])
    assert row["vol_adj"] == pytest.approx(2.5)
    assert row["state"] == "triggered"


def test_live_vol_adj_none_stays_armed(mock_quotes, monkeypatch):
    """Tape failure (``vol_adj=None``) on a non-fresh row above the trigger
    stays ``armed`` — never raises, even with a hot TV rel-vol."""
    mock_quotes["AAA"] = (110.0, 5.0)
    monkeypatch.setattr(watch_mod, "vol_adj_map", lambda symbols, now=None: {})
    (row,) = watch_mod.live([_row("AAA")])
    assert row["vol_adj"] is None
    assert row["state"] == "armed"


# ---------------------------------------------------------------------------
# Cycle-2 audit: P1-4 snapshot param gate + rank parity, P2-4 finite trigger,
# P2-13 watch Query bounds.
# ---------------------------------------------------------------------------

def _snap_payload(items, min_rel_volume=0.7):
    return {
        "setup": "breakout", "min_rel_volume": min_rel_volume,
        "updated_at": "2026-12-07T10:00:00+05:30", "items": items,
    }


def test_watch_snapshot_bypassed_on_relvol_mismatch(cp_client, monkeypatch):
    snap_row = {**_row("SNAP"), "ltp": 999.0, "state": "triggered",
                "pct_to_trigger": 1.0, "rel_volume": 0.7, "vol_adj": 0.7, "tags": []}
    monkeypatch.setattr(
        watch_mod, "get_snapshot",
        lambda *a, **k: _snap_payload([snap_row], min_rel_volume=0.7),
    )
    arm_calls: list = []

    def fake_arm(setup_id, **kw):
        arm_calls.append((setup_id, kw))
        return [_row("LIVE")]

    monkeypatch.setattr(watch_mod, "arm", fake_arm)
    monkeypatch.setattr(
        watch_mod, "live",
        lambda rows, min_rel_volume=0.7: [
            {**r, "ltp": 100.0, "state": "armed", "pct_to_trigger": 3.0,
             "rel_volume": None, "vol_adj": None, "tags": []} for r in rows
        ],
    )

    resp = cp_client.get("/api/chart-patterns/watch", params={
        "setup": "breakout", "min_rel_volume": 2.0,
    })

    assert resp.status_code == 200
    assert arm_calls, "relvol mismatch must fall through to the live arm path"
    assert [i["symbol"] for i in resp.json()["items"]] == ["LIVE"]


def test_watch_snapshot_bypassed_on_base_or_range_override(cp_client, monkeypatch):
    monkeypatch.setattr(
        watch_mod, "get_snapshot",
        lambda *a, **k: _snap_payload([{**_row("SNAP"), "state": "armed", "pct_to_trigger": 1.0}]),
    )
    arm_calls: list = []
    monkeypatch.setattr(watch_mod, "arm", lambda sid, **kw: arm_calls.append(kw) or [_row("LIVE")])
    monkeypatch.setattr(
        watch_mod, "live",
        lambda rows, min_rel_volume=0.7: [
            {**r, "state": "armed", "pct_to_trigger": 1.0} for r in rows
        ],
    )

    resp = cp_client.get("/api/chart-patterns/watch", params={
        "setup": "breakout", "min_base_days": 90,
    })
    assert resp.status_code == 200
    assert arm_calls and arm_calls[-1].get("min_base_days") == 90
    assert [i["symbol"] for i in resp.json()["items"]] == ["LIVE"]

    arm_calls.clear()
    resp = cp_client.get("/api/chart-patterns/watch", params={
        "setup": "near_52w", "max_range_pct": 3.0,
    })
    assert resp.status_code == 200
    assert arm_calls, "near_52w max_range_pct override must bypass the snapshot"


def test_watch_snapshot_items_sorted_by_live_rank(cp_client, monkeypatch):
    rows = [
        {**_row("FAR"), "state": "armed", "pct_to_trigger": 9.0},
        {**_row("HIT"), "state": "triggered", "pct_to_trigger": 8.0},
        {**_row("NEAR"), "state": "armed", "pct_to_trigger": 1.0},
        {**_row("DEAD"), "state": "invalidated", "pct_to_trigger": 0.1},
    ]
    monkeypatch.setattr(watch_mod, "get_snapshot", lambda *a, **k: _snap_payload(rows))

    def boom(*a, **k):
        raise AssertionError("snapshot hit must not arm/live")

    monkeypatch.setattr(watch_mod, "arm", boom)
    monkeypatch.setattr(watch_mod, "live", boom)

    resp = cp_client.get("/api/chart-patterns/watch", params={"setup": "breakout"})

    assert resp.status_code == 200
    assert [i["symbol"] for i in resp.json()["items"]] == ["HIT", "NEAR", "FAR", "DEAD"]


def test_live_requires_finite_positive_trigger(mock_quotes):
    mock_quotes["AAA"] = (110.0, 2.0)
    mock_quotes["BBB"] = (110.0, 2.0)
    mock_quotes["CCC"] = (110.0, 2.0)
    mock_quotes["DDD"] = (110.0, 2.0)
    rows = watch_mod.live([
        _row("AAA", trigger=0.0),
        _row("BBB", trigger=-5.0),
        _row("CCC", trigger=float("inf")),
        _row("DDD", trigger=float("nan")),
    ])
    assert [r["state"] for r in rows] == ["armed"] * 4


def test_arm_excludes_non_positive_trigger(cp_store):
    _seed(hits=[
        _hit("ZERO", breakout_level=0.0),
        _hit("NEG", breakout_level=-10.0),
        _hit("GOOD"),
    ])

    rows = watch_mod.arm("breakout")

    assert [r["symbol"] for r in rows] == ["GOOD"]


@pytest.mark.parametrize("param", ["min_rel_volume=-1", "max_range_pct=-5", "min_base_days=-1"])
def test_watch_negative_params_rejected(cp_client, param):
    key, value = param.split("=")
    resp = cp_client.get("/api/chart-patterns/watch", params={"setup": "breakout", key: value})
    assert resp.status_code == 422
    resp = cp_client.get("/api/chart-patterns/watch/stream", params={"setup": "breakout", key: value})
    assert resp.status_code == 422
