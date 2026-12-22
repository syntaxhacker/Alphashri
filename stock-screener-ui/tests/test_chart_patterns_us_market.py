"""US-capable pattern scans: registry, adapter, dating and end-to-end flow.

The US stack (provider + cache + session clock) is faked locally: these tests
never touch yfinance, Upstox, the NSE instruments file or the network. India
behaviour is asserted alongside so the US branch can never leak into it.
"""

from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router
from chart_patterns import engine, jobs, scan, store, universes, us_cache, us_candles
from chart_patterns._ist_date import session_date
from chart_patterns.candles import frame_last_date
from chart_patterns.detectors.common import fmt_date, reset_market, set_market
from db.database import get_db

pytestmark = pytest.mark.unit


# ---------------------------------------------------------------------------
# Frames / fake US provider
# ---------------------------------------------------------------------------

_ANCHORS = [(0, 112), (10, 100), (20, 115), (30, 100), (45, 115), (52, 100), (65, 118)]


def _pattern_frame(idx: pd.DatetimeIndex) -> pd.DataFrame:
    """OHLCV with triple-bottom geometry over whatever index is supplied."""
    n = len(idx)
    close = np.interp(
        np.arange(n), [a[0] for a in _ANCHORS], [a[1] for a in _ANCHORS]
    )
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + 0.5,
            "low": close - 0.5,
            "close": close,
            "volume": np.full(n, 1000, dtype=np.int64),
        },
        index=idx,
    )


def _us_daily_frame(periods: int = 70, end: str = "2026-12-15") -> pd.DataFrame:
    """Daily bars stamped at ET midnight (converted to UTC), like Yahoo's."""
    idx = pd.date_range(
        end=end, periods=periods, freq="D", tz="America/New_York"
    ).tz_convert("UTC")
    return _pattern_frame(idx)


def _us_hourly_frame(periods: int = 80, end: str = "2026-12-15 20:00") -> pd.DataFrame:
    idx = pd.date_range(end=end, periods=periods, freq="h", tz="UTC")
    return _pattern_frame(idx)


class FakeUSProvider:
    market = "usa"
    feed = "fake"
    delay_label = "fake"

    def __init__(self, frames=None, timeframes=None):
        self.frames = dict(frames or {})
        self.calls: list = []
        if timeframes is not None:
            self.TIMEFRAMES = dict(timeframes)

    def candles(self, symbol, timeframe):
        self.calls.append((symbol, timeframe))
        frame = self.frames.get((symbol, timeframe))
        if isinstance(frame, Exception):
            raise frame
        if frame is None:
            return pd.DataFrame()
        return frame.copy()

    def quote(self, symbol):
        return None


@pytest.fixture
def us_provider(monkeypatch, tmp_path):
    """Register a fake US provider and isolate the US disk cache + clock."""
    from market_data.providers import registry

    provider = FakeUSProvider(
        {("AAPL", "1D"): _us_daily_frame()},
        timeframes={"1D": ("1d", "1y")},
    )
    registry.register_provider("usa", provider)
    monkeypatch.setattr(us_cache, "CACHE_DIR", tmp_path / "us_cache")
    monkeypatch.setattr(us_cache, "is_us_open", lambda: False)
    monkeypatch.setattr(us_cache, "session_date", lambda now=None: "2026-12-15")
    try:
        yield provider
    finally:
        registry.reset_providers()


@pytest.fixture
def members(monkeypatch):
    table = {
        "SP500": ["AAPL", "MSFT"],
        "NASDAQ100": ["INFY"],
        "DOW30": ["JPM"],
    }
    monkeypatch.setattr(
        "api.us_index_members.members_for_us_index",
        lambda index_id: table.get(str(index_id).upper()),
    )
    return table


# ---------------------------------------------------------------------------
# Dating
# ---------------------------------------------------------------------------


def test_us_session_date_is_et_not_ist():
    # 20:00Z is 15:00 ET on the 15th but 01:30 IST on the 16th.
    stamp = pd.Timestamp("2026-12-15T20:00:00Z")
    assert session_date(stamp, "usa").isoformat() == "2026-12-15"
    assert session_date(stamp, "india").isoformat() == "2026-12-16"
    # Daily US bars carry ET midnight (05:00Z in December): same date in ET.
    assert session_date(pd.Timestamp("2026-12-15T05:00:00Z"), "usa").isoformat() == "2026-12-15"
    # Invalid input never raises.
    assert session_date("not-a-timestamp", "usa") is None


def test_frame_last_date_market_aware():
    df = _us_hourly_frame()
    assert df.index[-1] == pd.Timestamp("2026-12-15T20:00:00Z")
    assert frame_last_date(df, market="usa") == "2026-12-15"
    assert frame_last_date(df) == "2026-12-16"  # IST, unchanged default
    assert frame_last_date(df, market="india") == "2026-12-16"


def test_fmt_date_follows_detection_market():
    stamp = pd.Timestamp("2026-12-15T20:00:00Z")
    assert fmt_date(stamp) == "2026-12-16 01:30"  # IST default
    token = set_market("usa")
    try:
        assert fmt_date(stamp) == "2026-12-15 15:00"
        # ET midnight is the daily-bar convention -> date only.
        assert fmt_date(pd.Timestamp("2026-12-15T05:00:00Z")) == "2026-12-15"
    finally:
        reset_market(token)
    assert fmt_date(stamp) == "2026-12-16 01:30"  # binding restored


def test_engine_binds_market_for_detectors(monkeypatch):
    seen: list = []

    def fake_detector(df, ctx):
        seen.append(fmt_date(df.index[-1]))
        return []

    monkeypatch.setattr(engine, "DETECTORS", [("fake", fake_detector)])
    frame = _us_hourly_frame()

    assert engine.detect_patterns(frame, "1h", "AAPL", market="usa") == []
    assert seen[-1] == "2026-12-15 15:00"
    assert engine.detect_patterns(frame, "1h", "AAPL") == []
    assert seen[-1] == "2026-12-16 01:30"
    # The binding never leaks past the call.
    assert fmt_date(frame.index[-1]) == "2026-12-16 01:30"


def test_real_engine_hits_are_dated_in_et():
    frame = _us_hourly_frame()
    us_hits = engine.detect_patterns(frame, "1h", "AAPL", market="usa")
    in_hits = engine.detect_patterns(frame, "1h", "AAPL")
    assert us_hits and in_hits
    us_end = {hit.end_date for hit in us_hits}
    in_end = {hit.end_date for hit in in_hits}
    assert all(not value.startswith("2026-12-16") for value in us_end)
    assert any(value.startswith("2026-12-16") for value in in_end)


def test_is_fresh_follows_the_us_session_clock(monkeypatch):
    from datetime import datetime, timedelta, timezone

    import market_data.providers.sessions as sessions

    finished = datetime(2026, 12, 15, 21, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(sessions, "is_us_open", lambda: False)
    monkeypatch.setattr(
        sessions, "session_date", lambda now=None: "2026-12-15"
    )
    assert scan._is_fresh(finished, market="usa") is True

    # A new US session makes the old scan stale (the IST calendar is not used).
    monkeypatch.setattr(
        sessions, "session_date",
        lambda now=None: "2026-12-16" if now is None else "2026-12-15",
    )
    assert scan._is_fresh(finished, market="usa") is False

    # While open, the short TTL applies.
    monkeypatch.setattr(sessions, "is_us_open", lambda: True)
    assert scan._is_fresh(
        datetime.now(timezone.utc) - timedelta(seconds=5), market="usa"
    ) is True
    assert scan._is_fresh(
        datetime.now(timezone.utc) - timedelta(hours=1), market="usa"
    ) is False


# ---------------------------------------------------------------------------
# US candle adapter
# ---------------------------------------------------------------------------


def test_us_adapter_fetches_then_serves_from_us_cache(us_provider):
    prov: dict = {}
    frame = us_candles.fetch_for_timeframe("AAPL", "1D", provenance=prov)
    assert frame is not None and len(frame) == 70
    assert prov["from_cache"] is False
    assert us_provider.calls == [("AAPL", "1D")]

    prov = {}
    again = us_candles.fetch_for_timeframe("aapl", "1D", provenance=prov)
    assert again is not None
    assert prov["from_cache"] is True
    assert us_provider.calls == [("AAPL", "1D")]  # cache hit, no second call


def test_us_adapter_rejects_unsupported_timeframe(us_provider):
    # The fake provider only advertises 1D.
    assert us_candles.is_supported_timeframe("1D") is True
    assert us_candles.is_supported_timeframe("1h") is False
    with pytest.raises(us_candles.UnsupportedTimeframeError) as exc:
        us_candles.fetch_for_timeframe("AAPL", "1h")
    assert "unsupported US timeframe" in str(exc.value)
    assert us_provider.calls == []


def test_us_adapter_falls_back_to_expected_set_without_provider_mapping(us_provider):
    provider = FakeUSProvider()
    assert us_candles.supported_timeframes(provider) == us_candles.US_TIMEFRAMES
    assert "1D" in us_candles.supported_timeframes(provider)


# ---------------------------------------------------------------------------
# Scan wiring (market provenance, unsupported TF, cross-market isolation)
# ---------------------------------------------------------------------------


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    try:
        yield factory
    finally:
        jobs.reset()
        store.reset_session_factory()


def _hit(symbol: str, end_date: str):
    from chart_patterns.detectors.common import PatternHit

    return PatternHit(
        pattern_id="double_bottom",
        pattern_name="Double Bottom",
        family="reversal",
        direction="bullish",
        status="confirmed",
        quality="strong",
        confidence=70.0,
        start_date="2026-01-01",
        end_date=end_date,
        start_price=100.0,
        end_price=110.0,
        breakout_level=110.0,
        target=120.0,
        stop=95.0,
        rr=2.0,
        bars_ago=1,
        volume_confirmed=True,
        symbol=symbol,
        timeframe="1D",
    )


def _india_frame() -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=80, freq="D", tz="UTC")
    base = np.linspace(100.0, 120.0, len(idx))
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.0,
            "low": base - 1.0,
            "close": base,
            "volume": np.full(len(idx), 1000.0),
        },
        index=idx,
    )


def test_process_symbol_us_uses_us_stack_and_et_data_through(us_provider, cp_store):
    store.save_job({
        "job_id": "cpj_us_proc", "universe": "us_sp500", "timeframe": "1h",
        "status": "queued",
    })
    us_provider.frames[("AAPL", "1h")] = _us_hourly_frame()
    us_provider.TIMEFRAMES = {"1h": ("1h", "3mo")}

    result = scan._process_symbol("AAPL", "1h", "cpj_us_proc", market="usa")

    assert result["status"] == "ok"
    assert result["data_through"] == "2026-12-15"  # ET, not 2026-12-16 IST
    assert result["hits"]
    assert all(
        not str(hit.get("end_date", "")).startswith("2026-12-16")
        for hit in result["hits"]
    )


def test_process_symbol_us_unsupported_timeframe_is_a_clear_failure(us_provider, cp_store):
    result = scan._process_symbol("AAPL", "30m", "cpj_us_bad_tf", market="usa")
    assert result["status"] == "failed"
    assert "unsupported US timeframe" in result["error"]


def test_india_scan_is_unchanged_by_market_plumbing(cp_store, monkeypatch):
    seen = {}

    def fake_fetch(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _india_frame()

    monkeypatch.setattr(scan.candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(
        scan, "engine_mod",
        SimpleNamespace(detect_patterns=lambda df, tf, s: [_hit(s, "2026-03-10 15:30")]),
    )
    monkeypatch.setattr(
        scan, "universes_mod", SimpleNamespace(get_universe=lambda uid: ["INFY"])
    )
    store.save_job({
        "job_id": "cpj_in_proc", "universe": "nifty50", "timeframe": "1D",
        "status": "queued",
    })

    result = scan._process_symbol("INFY", "1D", "cpj_in_proc")

    assert result["status"] == "ok"
    assert result["data_through"] == "2026-03-21"  # IST date of the last (UTC) bar
    assert seen.get("include_partial_today") is True
    assert "max_lag_sessions" in seen


def test_same_ticker_is_isolated_between_us_and_india_universes(
    us_provider, cp_store, monkeypatch, members
):
    # No bulk quote batch: this test is about stored-hit scoping, not partial bars.
    monkeypatch.setattr(scan.candles, "_today_is_session", lambda: False)
    # India scope: nifty50, one symbol, an India-dated hit.
    monkeypatch.setattr(scan.candles, "fetch_for_timeframe", lambda *a, **k: _india_frame())
    monkeypatch.setattr(
        scan, "engine_mod",
        SimpleNamespace(detect_patterns=lambda df, tf, s: [_hit(s, "2026-03-10 15:30")]),
    )
    store.save_job({
        "job_id": "cpj_inf_india", "universe": "nifty50", "timeframe": "1D",
        "status": "queued", "params": {"symbols": ["INFY"]},
    })
    scan.run_job("cpj_inf_india")

    # US scope: same ticker, US stack, ET-dated hit. Restore the real engine:
    # the India fake above must not leak into the US detection.
    monkeypatch.setattr(scan, "engine_mod", engine)
    us_provider.frames[("INFY", "1D")] = _us_daily_frame()
    us_provider.TIMEFRAMES = {"1D": ("1d", "1y")}
    store.save_job({
        "job_id": "cpj_inf_us", "universe": "us_nasdaq", "timeframe": "1D",
        "status": "queued", "params": {"symbols": ["INFY"], "market": "usa", "force": True},
    })
    scan.run_job("cpj_inf_us")

    india_items, india_total, _ = store.query_results(
        {"universe": "nifty50", "timeframe": "1D"}
    )
    us_items, us_total, _ = store.query_results(
        {"universe": "us_nasdaq", "timeframe": "1D"}
    )
    assert india_total >= 1 and us_total >= 1
    assert {item["symbol"] for item in india_items} == {"INFY"}
    assert {item["symbol"] for item in us_items} == {"INFY"}
    assert all(item["end_date"] == "2026-03-10 15:30" for item in india_items)
    assert all(item["end_date"] != "2026-03-10 15:30" for item in us_items)
    assert {item["job_id"] for item in india_items} == {"cpj_inf_india"}
    assert {item["job_id"] for item in us_items} == {"cpj_inf_us"}


# ---------------------------------------------------------------------------
# End-to-end: /scan -> run_job -> /results -> /matrix -> /summary
# ---------------------------------------------------------------------------


@pytest.fixture
def cp_client(test_db_engine, tmp_path, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    # Queue the job but never let the background runner race the test: the
    # test itself calls scan.run_job for a deterministic flow.
    jobs.configure(runner=lambda job_id: None)
    monkeypatch.setattr(cp_api.candles, "CACHE_DIR", tmp_path / "india_cache")
    clear_empty = getattr(cp_api.candles, "clear_empty_cache", None)
    if callable(clear_empty):
        clear_empty()
    cp_api._clear_chart_caches()

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1)

    try:
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        if callable(clear_empty):
            clear_empty()
        cp_api._clear_chart_caches()
        app.dependency_overrides.clear()
        jobs.reset()
        store.reset_session_factory()


def test_us_scan_end_to_end(cp_client, us_provider, members):
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "us_sp500", "timeframe": "1D", "force": True},
    )
    assert resp.status_code == 200, resp.text
    job_id = resp.json()["job_id"]

    job = jobs.get_job(job_id)
    assert job["params"]["market"] == "usa"
    assert job["universe"] == "us_sp500"

    scan.run_job(job_id)
    finished = jobs.get_job(job_id)
    assert finished["status"] == "completed"
    assert finished["data_through"] == "2026-12-15"  # ET session of the last bar

    results = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "us_sp500", "timeframe": "1D"},
    ).json()
    assert results["total"] >= 1
    item = results["items"][0]
    assert item["symbol"] == "AAPL"
    # ET daily dating: plain dates, never the IST intraday label.
    for field in ("start_date", "end_date"):
        assert len(str(item[field])) == 10, item[field]
    assert item["candles"], "US hit must enrich from the US candle stack"
    assert item["candles"][-1]["t"].endswith("+00:00")
    assert item["close_bar_date"] == "2026-12-15"

    # The single-hit dock read and the symbol detail read use the same US
    # candle stack (never an NSE fetch for a US-scoped hit).
    hit = cp_client.get(f"/api/chart-patterns/hit/{item['id']}").json()
    assert hit["symbol"] == "AAPL"
    assert hit["close_bar_date"] == "2026-12-15"
    assert hit["candles"]

    detail = cp_client.get(
        "/api/chart-patterns/symbol/AAPL",
        params={"universe": "us_sp500", "timeframe": "1D"},
    ).json()
    assert detail["symbol"] == "AAPL"
    assert detail["close_bar_date"] == "2026-12-15"
    assert detail["patterns"] and all(
        pattern["candles"] for pattern in detail["patterns"]
    )

    matrix = cp_client.get(
        "/api/chart-patterns/matrix", params={"universe": "us_sp500"}
    ).json()
    assert matrix["universe"] == "us_sp500"
    assert "AAPL" in {row["symbol"] for row in matrix["rows"]}

    summary = cp_client.get(
        "/api/chart-patterns/summary",
        params={"universe": "us_sp500", "timeframe": "1D"},
    ).json()
    assert summary["scanned"] >= 1
    assert summary["patterns"] >= 1

    # India scope stays empty: US hits never leak into an India universe.
    india = cp_client.get(
        "/api/chart-patterns/results",
        params={"universe": "nifty50", "timeframe": "1D"},
    ).json()
    assert india["total"] == 0


def test_us_scan_rejects_unsupported_timeframe_and_replay(cp_client, us_provider):
    bad_tf = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "us_sp500", "timeframe": "30m"},
    )
    assert bad_tf.status_code == 422
    assert "unsupported US timeframe" in bad_tf.json()["detail"]

    replay = cp_client.post(
        "/api/chart-patterns/scan",
        json={"universe": "us_sp500", "timeframe": "1D", "as_of_date": "2026-12-01"},
    )
    assert replay.status_code == 422
    assert "not supported for US" in replay.json()["detail"]


def test_custom_us_scan_records_market_hint(cp_client, us_provider, monkeypatch):
    captured = {}

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        captured.update({"universe": universe, "params": params or {}})
        return {
            "job_id": "cpj_custom_us", "universe": universe, "timeframe": timeframe,
            "status": "queued", "queue_position": 0,
        }

    monkeypatch.setattr(cp_api.jobs, "submit", fake_submit)
    resp = cp_client.post(
        "/api/chart-patterns/scan",
        json={
            "universe": "us_nasdaq", "timeframe": "1D",
            "symbols": ["AAPL", "MSFT"],
        },
    )
    assert resp.status_code == 200, resp.text
    # Custom symbol scopes still share the reserved universe, but the US hint
    # rides along in params so the scan picks the US stack (residual risk:
    # the same ticker under an India custom scan shares that namespace).
    assert captured["universe"] == "custom"
    assert captured["params"]["market"] == "usa"
