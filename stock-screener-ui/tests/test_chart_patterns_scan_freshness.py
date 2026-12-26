"""Regression guards for chart-patterns scan freshness and reuse provenance."""
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from chart_patterns import scan

pytestmark = pytest.mark.unit


def _frame(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    close = np.linspace(100.0, 120.0, n)
    return pd.DataFrame(
        {
            "open": close,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


@pytest.fixture
def harness(monkeypatch):
    """Hermetic scan harness: no DB, no network, cached candles by default."""
    state = {"prev": None, "current_id": None}
    jobs: dict[str, dict] = {}
    fetches: list[tuple[str, str]] = []
    detects: list[str] = []

    def get_job(job_id):
        state["current_id"] = job_id
        return dict(jobs.get(job_id) or {})

    def update_state(job_id, **kwargs):
        kwargs.pop("persist", None)
        row = jobs.setdefault(job_id, {"job_id": job_id})
        row.update(kwargs)
        return dict(row)

    def latest_completed_job(universe, timeframe):
        prev = state["prev"]
        if prev and prev.get("job_id") != state["current_id"]:
            return dict(prev)
        return None

    def fake_fetch(symbol, timeframe, **kwargs):
        fetches.append((symbol, timeframe))
        prov = kwargs.get("provenance")
        if isinstance(prov, dict):
            prov["from_cache"] = True
        return _frame()

    monkeypatch.setattr(scan.jobs_mod, "get_job", get_job)
    monkeypatch.setattr(scan.jobs_mod, "update_state", update_state)
    monkeypatch.setattr(scan.jobs_mod, "is_cancelled", lambda job_id: False)
    monkeypatch.setattr(scan.store, "latest_completed_job", latest_completed_job)
    monkeypatch.setattr(scan.store, "latest_hits_by_symbol", lambda *a, **k: {})
    monkeypatch.setattr(scan.store, "save_hits_batch", lambda entries: 0)
    monkeypatch.setattr(scan.store, "delete_hits_for", lambda *a, **k: 0)
    monkeypatch.setattr(scan, "SYMBOL_WORKERS", 1)
    monkeypatch.setattr(scan, "_use_processes_for", lambda n, params: False)
    monkeypatch.setattr(scan.candles, "_today_is_session", lambda: False)
    monkeypatch.setattr(scan.candles, "fetch_for_timeframe", fake_fetch)
    monkeypatch.setattr(
        scan, "engine_mod",
        SimpleNamespace(detect_patterns=lambda df, tf, sym, market="india": detects.append(sym) or []),
    )
    monkeypatch.setattr(
        scan, "universes_mod",
        SimpleNamespace(
            get_universe=lambda uid: ["AAA", "BBB"],
            market_for=lambda uid: "usa" if uid == "us_sp500" else "india",
        ),
    )
    monkeypatch.setattr(
        scan, "us_candles_mod",
        SimpleNamespace(
            UnsupportedTimeframeError=type("UnsupportedTimeframeError", (Exception,), {}),
            fetch_for_timeframe=fake_fetch,
        ),
    )
    return SimpleNamespace(
        state=state, jobs=jobs, fetches=fetches, detects=detects,
        finished_at=lambda: datetime.now(timezone.utc).isoformat(),
    )


def _market_open(monkeypatch, open_now: bool):
    monkeypatch.setattr(scan, "_market_mod", SimpleNamespace(is_market_open=lambda *a, **k: open_now))


def test_is_fresh_open_market_accepts_fresh_rejects_stale(monkeypatch):
    _market_open(monkeypatch, True)
    now = datetime.now(timezone.utc)
    assert scan._is_fresh((now - timedelta(seconds=30)).isoformat()) is True
    assert scan._is_fresh((now - timedelta(seconds=scan.SCAN_FRESH_SECONDS + 30)).isoformat()) is False
    assert scan._is_fresh((now + timedelta(seconds=60)).isoformat()) is False
    assert scan._is_fresh(now.isoformat(), ttl_seconds=0) is False
    assert scan._is_fresh(None) is False
    assert scan._is_fresh("not-a-date") is False


def test_is_fresh_closed_market_uses_completed_session_pin(monkeypatch):
    _market_open(monkeypatch, False)
    finished = datetime(2026, 9, 25, 10, 0, tzinfo=timezone.utc).astimezone(scan._IST)

    monkeypatch.setattr(
        scan, "_calendar_mod",
        SimpleNamespace(last_completed_session=lambda ts=None: date(2026, 9, 24)),
    )
    assert scan._is_fresh(finished.isoformat()) is True
    monkeypatch.setattr(
        scan, "_calendar_mod",
        SimpleNamespace(last_completed_session=lambda ts=None: date(2026, 9, 24) if ts is not None and ts.date() == date(2026, 9, 25) else date(2026, 9, 25)),
    )
    assert scan._is_fresh(finished.isoformat()) is False
    monkeypatch.setattr(scan, "_calendar_mod", None)
    assert scan._is_fresh(finished.isoformat()) is False


def test_is_fresh_us_uses_et_session_clock(monkeypatch):
    import market_data.providers.sessions as us_sessions

    finished = datetime(2026, 12, 15, 21, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(us_sessions, "is_us_open", lambda: False)
    monkeypatch.setattr(us_sessions, "session_date", lambda now=None: "2026-12-15")
    assert scan._is_fresh(finished, market="usa") is True
    monkeypatch.setattr(
        us_sessions, "session_date",
        lambda now=None: "2026-12-16" if now is None else "2026-12-15",
    )
    assert scan._is_fresh(finished, market="usa") is False
    monkeypatch.setattr(us_sessions, "is_us_open", lambda: True)
    assert scan._is_fresh(datetime.now(timezone.utc) - timedelta(seconds=10), market="usa") is True
    assert scan._is_fresh(datetime.now(timezone.utc) - timedelta(hours=1), market="usa") is False


def test_signature_matches_rejects_cross_market_prefix():
    us_sig = f"{scan._detector_signature()}|market:usa|data:2026-12-24"
    assert scan._signature_matches({"scan_signature": us_sig}) is False
    assert scan._signature_matches(
        {"scan_signature": us_sig}, current=f"{scan._detector_signature()}|market:usa",
    ) is True
    assert scan._signature_matches({"scan_signature": "v0|data:2026-12-24"}) is False
    assert scan._signature_matches({}) is False


def test_fresh_scan_short_circuits_with_zero_candle_fetches(harness, monkeypatch):
    _market_open(monkeypatch, True)
    finished = harness.finished_at()
    harness.state["prev"] = {
        "job_id": "cpj_fresh_prev", "universe": "nifty200", "timeframe": "1D",
        "status": "completed", "total": 200, "done": 200,
        "finished_at": finished, "data_through": "2026-12-24",
        "params": {"market": "india", "scan_signature": scan._detector_signature()},
    }
    harness.jobs["cpj_fresh_new"] = {
        "job_id": "cpj_fresh_new", "universe": "nifty200", "timeframe": "1D",
        "status": "queued", "params": {"market": "india"},
    }

    scan.run_job("cpj_fresh_new")

    assert harness.fetches == []
    assert harness.detects == []
    row = harness.jobs["cpj_fresh_new"]
    assert row["status"] == "completed"
    assert row["reused"] is True
    assert row["reused_from"] == "cpj_fresh_prev"
    assert row["finished_at"] == finished
    assert row["provenance"] == {
        "scan_reused": True,
        "candles_cached": 0,
        "candles_fetched": 0,
        "prefilter_dropped": None,
        "detector_version": scan.SCAN_DETECTOR_VERSION,
        "data_through": "2026-12-24",
        "reused": 0,
    }


@pytest.mark.parametrize("param,value", [("force", True), ("refresh", True)])
def test_force_or_refresh_recomputes_fresh_scan(harness, monkeypatch, param, value):
    _market_open(monkeypatch, True)
    harness.state["prev"] = {
        "job_id": "cpj_force_prev", "universe": "nifty200", "timeframe": "1D",
        "status": "completed", "total": 2, "done": 2,
        "finished_at": harness.finished_at(),
        "params": {"market": "india", "scan_signature": scan._detector_signature()},
    }
    harness.jobs["cpj_force_new"] = {
        "job_id": "cpj_force_new", "universe": "nifty200", "timeframe": "1D",
        "status": "queued", "params": {"market": "india", param: value},
    }

    scan.run_job("cpj_force_new")

    assert len(harness.fetches) == 2
    assert len(harness.detects) == 2
    prov = harness.jobs["cpj_force_new"]["provenance"]
    assert prov["scan_reused"] is False
    assert prov["candles_cached"] == 2
    assert prov["candles_fetched"] == 0


def test_stale_finished_at_recomputes(harness, monkeypatch):
    _market_open(monkeypatch, True)
    stale = (datetime.now(timezone.utc) - timedelta(seconds=scan.SCAN_FRESH_SECONDS + 60)).isoformat()
    harness.state["prev"] = {
        "job_id": "cpj_stale_prev", "universe": "nifty200", "timeframe": "1D",
        "status": "completed", "total": 2, "done": 2, "finished_at": stale,
        "params": {"market": "india", "scan_signature": scan._detector_signature()},
    }
    harness.jobs["cpj_stale_new"] = {
        "job_id": "cpj_stale_new", "universe": "nifty200", "timeframe": "1D",
        "status": "queued", "params": {"market": "india"},
    }

    scan.run_job("cpj_stale_new")

    assert len(harness.fetches) == 2
    assert harness.jobs["cpj_stale_new"]["provenance"]["scan_reused"] is False


@pytest.mark.parametrize("signature", [None, "v0|data:2026-12-24"])
def test_signature_mismatch_recomputes(harness, monkeypatch, signature):
    _market_open(monkeypatch, True)
    params = {"market": "india"}
    if signature is not None:
        params["scan_signature"] = signature
    harness.state["prev"] = {
        "job_id": "cpj_sig_prev", "universe": "nifty200", "timeframe": "1D",
        "status": "completed", "total": 2, "done": 2,
        "finished_at": harness.finished_at(), "params": params,
    }
    harness.jobs["cpj_sig_new"] = {
        "job_id": "cpj_sig_new", "universe": "nifty200", "timeframe": "1D",
        "status": "queued", "params": {"market": "india"},
    }

    scan.run_job("cpj_sig_new")

    assert len(harness.fetches) == 2
    assert harness.jobs["cpj_sig_new"]["provenance"]["scan_reused"] is False


def test_us_fresh_scan_reuses_market_signature(harness, monkeypatch):
    """A completed US job's stored signature must satisfy the next US reuse gate."""
    import market_data.providers.sessions as us_sessions

    monkeypatch.setattr(us_sessions, "is_us_open", lambda: False)
    monkeypatch.setattr(us_sessions, "session_date", lambda now=None: "2026-12-24")
    harness.jobs["cpj_us_first"] = {
        "job_id": "cpj_us_first", "universe": "us_sp500", "timeframe": "1D",
        "status": "queued", "params": {"market": "usa"},
    }
    scan.run_job("cpj_us_first")
    first = harness.jobs["cpj_us_first"]
    assert first["status"] == "completed"
    assert "|market:usa" in first["scan_signature"]
    harness.state["prev"] = first
    harness.fetches.clear()
    harness.detects.clear()

    harness.jobs["cpj_us_new"] = {
        "job_id": "cpj_us_new", "universe": "us_sp500", "timeframe": "1D",
        "status": "queued", "params": {"market": "usa"},
    }
    scan.run_job("cpj_us_new")

    assert harness.fetches == []
    assert harness.detects == []
    row = harness.jobs["cpj_us_new"]
    assert row["status"] == "completed"
    assert row["reused"] is True
    assert row["reused_from"] == "cpj_us_first"
    assert row["provenance"]["scan_reused"] is True
    assert row["provenance"]["candles_cached"] == 0
    assert row["provenance"]["candles_fetched"] == 0
