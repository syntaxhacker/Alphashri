"""API tests for POST /api/chart-patterns/patterns/lookup.

The endpoint must answer from STORED hits only — the Market table polls it while
rendering rows, so one candle fetch or one detector run per row would make the
table unusable. Tests seed ``PatternHit`` rows exactly like a completed scan
does (``store.save_job`` + ``store.save_hits``) and never mock the store, so the
real query path (symbol filter, timeframe filter, dedupe) is exercised.
"""
import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router
from chart_patterns import candles, store
from chart_patterns import engine as engine_mod
from db.database import get_db

pytestmark = pytest.mark.unit

PATH = "/api/chart-patterns/patterns/lookup"

_ERROR = "lookup must never touch this path"


class _FakeUser:
    id = 1
    email = "qa@test.com"


@pytest.fixture
def lookup_client(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: _FakeUser()

    try:
        store.set_session_factory(factory)
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        store.reset_session_factory()


@pytest.fixture
def anon_client(test_db_engine):
    """Same app, no auth override — the real bearer dependency runs."""
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)

    app = FastAPI()
    app.include_router(router)

    def override_get_db():
        session = factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db

    try:
        store.set_session_factory(factory)
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        store.reset_session_factory()


def _hit(symbol, hit_id, *, timeframe="1D", pattern_id="bull_flag",
         pattern_name="Bull Flag", direction="bullish", status="confirmed",
         quality="strong", confidence=70.0, bars_ago=2, end_date="2026-11-14"):
    return {
        "id": hit_id,
        "symbol": symbol,
        "name": f"{symbol} Ltd",
        "timeframe": timeframe,
        "pattern_id": pattern_id,
        "pattern_name": pattern_name,
        "family": "continuation",
        "direction": direction,
        "status": status,
        "quality": quality,
        "confidence": confidence,
        "start_date": "2026-10-01",
        "end_date": end_date,
        "start_price": 100.0,
        "end_price": 112.0,
        "bars_ago": bars_ago,
        "volume_confirmed": True,
        "range_pos": 61.0,
    }


def _seed(hits, *, universe="all_equity", timeframe="1D", job_id="cpj_lookup",
          finished_at="2026-11-16T10:00:00"):
    """Persist hits the way a completed scan does."""
    store.save_job({
        "job_id": job_id,
        "universe": universe,
        "timeframe": timeframe,
        "status": "completed",
        "total": len(hits),
        "done": len(hits),
        "data_through": "2026-11-14",
        "finished_at": finished_at,
    })
    store.save_hits(job_id, hits)


def _post(client, symbols, timeframe="1D"):
    return client.post(PATH, json={"symbols": symbols, "timeframe": timeframe})



def test_lookup_requires_auth(anon_client):
    resp = _post(anon_client, ["RELIANCE"])

    assert resp.status_code == 401
    assert resp.json()["detail"] == "Not authenticated"



def test_lookup_returns_stored_patterns(lookup_client):
    _seed([
        _hit("RELIANCE", 1, confidence=80.0),
        _hit(
            "RELIANCE", 2, pattern_id="cup_handle", pattern_name="Cup & Handle",
            direction="bullish", status="forming", quality="moderate", confidence=55.0,
        ),
    ])

    resp = _post(lookup_client, ["RELIANCE"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["timeframe"] == "1D"
    assert body["source"] == "stored"
    assert body["session"] == cp_api._ist_session_date()
    assert body["data_through"] == "2026-11-14"

    assert len(body["items"]) == 1
    item = body["items"][0]
    assert item["symbol"] == "RELIANCE"
    assert item["count"] == 2
    # Confidence order comes from the store query.
    assert [p["name"] for p in item["patterns"]] == ["Bull Flag", "Cup & Handle"]
    first = item["patterns"][0]
    assert first["direction"] == "bullish"
    assert first["status"] == "confirmed"
    assert first["quality"] == "strong"
    assert first["confidence"] == 80.0
    assert first["pattern_id"] == "bull_flag"


def test_lookup_omits_symbols_without_stored_hits(lookup_client):
    _seed([_hit("RELIANCE", 1)])

    resp = _post(lookup_client, ["RELIANCE", "NOSUCHNAME"])

    assert resp.status_code == 200
    body = resp.json()
    assert [item["symbol"] for item in body["items"]] == ["RELIANCE"]


def test_lookup_cold_store_returns_empty_items(lookup_client):
    """No scan has ever run: 200 with no items, never a fabricated entry."""
    resp = _post(lookup_client, ["RELIANCE", "TCS"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["items"] == []
    assert body["data_through"] is None
    assert body["source"] == "stored"



def test_lookup_only_returns_requested_symbols(lookup_client):
    _seed([
        _hit("RELIANCE", 1),
        _hit("TCS", 2),
        _hit("INFY", 3),
    ])

    resp = _post(lookup_client, ["TCS", "RELIANCE"])

    assert resp.status_code == 200
    assert [item["symbol"] for item in resp.json()["items"]] == ["RELIANCE", "TCS"]


def test_lookup_ignores_other_timeframes(lookup_client):
    _seed([_hit("RELIANCE", 1)], timeframe="1D")
    store.save_job({
        "job_id": "cpj_lookup_5m",
        "universe": "all_equity",
        "timeframe": "5m",
        "status": "completed",
        "total": 1,
        "done": 1,
        "finished_at": "2026-11-16T10:05:00",
    })
    store.save_hits("cpj_lookup_5m", [
        _hit("RELIANCE", 9, timeframe="5m", pattern_id="rectangle",
             pattern_name="Rectangle", direction="neutral", status="forming"),
    ])

    resp = _post(lookup_client, ["RELIANCE"], timeframe="1D")

    assert resp.status_code == 200
    patterns = resp.json()["items"][0]["patterns"]
    assert [p["pattern_id"] for p in patterns] == ["bull_flag"]


def test_lookup_dedupes_and_folds_case(lookup_client):
    _seed([_hit("RELIANCE", 1)])

    resp = _post(lookup_client, ["  reliance ", "RELIANCE", "Reliance", ""])

    assert resp.status_code == 200
    items = resp.json()["items"]
    assert [item["symbol"] for item in items] == ["RELIANCE"]
    assert items[0]["count"] == 1


def test_lookup_emits_items_in_sorted_order(lookup_client):
    """Order is canonical, not request order: one cache entry serves any order."""
    _seed([
        _hit("TCS", 1, confidence=90.0),
        _hit("RELIANCE", 2, confidence=10.0),
    ])

    forward = _post(lookup_client, ["RELIANCE", "TCS"])
    reversed_ = _post(lookup_client, ["TCS", "RELIANCE"])

    assert [item["symbol"] for item in forward.json()["items"]] == ["RELIANCE", "TCS"]
    assert forward.json() == reversed_.json()


def test_lookup_universe_scope_matches_matrix(lookup_client):
    _seed([_hit("RELIANCE", 1)], universe="all_equity", job_id="cpj_wide")
    store.save_job({
        "job_id": "cpj_custom",
        "universe": "custom",
        "timeframe": "1D",
        "status": "completed",
        "total": 1,
        "done": 1,
        "finished_at": "2026-11-16T10:05:00",
    })
    store.save_hits("cpj_custom", [
        _hit("TCS", 5, pattern_id="rectangle", pattern_name="Rectangle", direction="neutral"),
    ])

    scoped = lookup_client.post(
        PATH, json={"symbols": ["RELIANCE", "TCS"], "timeframe": "1D", "universe": "all_equity"}
    )
    unscoped = _post(lookup_client, ["RELIANCE", "TCS"])

    assert scoped.status_code == 200
    assert [item["symbol"] for item in scoped.json()["items"]] == ["RELIANCE"]
    assert [item["symbol"] for item in unscoped.json()["items"]] == ["RELIANCE", "TCS"]


def test_lookup_rejects_unknown_universe(lookup_client):
    resp = lookup_client.post(
        PATH, json={"symbols": ["RELIANCE"], "universe": "nope"}
    )

    assert resp.status_code == 422
    assert "unknown universe" in resp.json()["detail"]


def test_lookup_accepts_usa_universe_with_bare_symbols(lookup_client):
    """The Market table sends its market universe verbatim; for USA that is
    ``us`` with bare tickers. No USA scan exists, so the answer is an empty
    200 (a dash in the column), never the 422 that flooded the console."""
    resp = lookup_client.post(
        PATH,
        json={
            "symbols": ["AAPL", "MSFT", "NVDA", "BRKB"],
            "timeframe": "1D",
            "universe": "us",
        },
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "stored"
    assert body["items"] == []
    assert body["data_through"] is None


def test_lookup_usa_scope_returns_only_us_job_hits(lookup_client):
    """Scoped, not unscoped: a same-ticker India hit must not surface on a
    USA row, and a hit stored under a ``us`` job must be returned."""
    _seed(
        [_hit("AAPL", 1, pattern_id="bull_flag", pattern_name="Bull Flag")],
        universe="all_equity",
        job_id="cpj_india",
    )
    _seed(
        [_hit("AAPL", 2, pattern_id="cup_handle", pattern_name="Cup & Handle")],
        universe="us",
        job_id="cpj_us",
    )

    resp = lookup_client.post(
        PATH, json={"symbols": ["AAPL"], "timeframe": "1D", "universe": "us"}
    )

    assert resp.status_code == 200
    items = resp.json()["items"]
    assert [item["symbol"] for item in items] == ["AAPL"]
    assert [p["pattern_id"] for p in items[0]["patterns"]] == ["cup_handle"]


def test_lookup_usa_vocab_universe_rejected(lookup_client):
    """The unscanned-universe allowance is the FE market wire id `us` only
    (see test_lookup_accepts_usa_universe_with_bare_symbols). `usa` is the
    chart-market vocabulary (`?market=usa`), not a universe id, so it stays
    an unknown-universe 422 like every other non-registry id."""
    resp = lookup_client.post(
        PATH,
        json={
            "symbols": ["AAPL", "MSFT"],
            "timeframe": "1D",
            "universe": "usa",
        },
    )

    assert resp.status_code == 422
    assert "unknown universe" in resp.json()["detail"]


def test_lookup_rejects_more_than_500_symbols(lookup_client):
    symbols = [f"SYM{i}" for i in range(501)]

    resp = _post(lookup_client, symbols)

    assert resp.status_code == 422


def test_lookup_accepts_exactly_500_symbols(lookup_client):
    symbols = [f"SYM{i}" for i in range(500)]

    resp = _post(lookup_client, symbols)

    assert resp.status_code == 200
    assert resp.json()["items"] == []


def test_lookup_rejects_unknown_timeframe(lookup_client):
    """422 like /detect and /scan — a bad timeframe is a request error, not a
    missing resource, so the client sees the same status as every sibling."""
    resp = _post(lookup_client, ["RELIANCE"], timeframe="7m")

    assert resp.status_code == 422
    assert "unknown timeframe" in resp.json()["detail"]



def test_lookup_never_fetches_candles_or_runs_detection(lookup_client, monkeypatch):
    _seed([_hit("RELIANCE", 1)])
    calls = []

    def _boom(*args, **kwargs):
        calls.append(args)
        raise AssertionError(_ERROR)

    # Both layers of the candle path: the chart-patterns wrapper and the
    # unified market-data core it delegates to.
    monkeypatch.setattr(candles, "fetch_for_timeframe", _boom)
    monkeypatch.setattr(
        "market_data.market_data.fetch_candles_for_timeframe", _boom
    )
    monkeypatch.setattr(engine_mod, "detect_patterns", _boom)
    monkeypatch.setattr(cp_api.scan_mod, "_detect", _boom)
    monkeypatch.setattr(cp_api, "_enrich_with_candles", _boom)

    resp = _post(lookup_client, ["RELIANCE", "TCS"])

    assert calls == []
    assert resp.status_code == 200
    assert resp.json()["items"][0]["symbol"] == "RELIANCE"



def test_lookup_second_identical_request_is_cached(lookup_client, monkeypatch):
    _seed([_hit("RELIANCE", 1)])
    queries = []
    real = store.query_results

    def counting(filters, limit=100, offset=0, **kwargs):
        queries.append(dict(filters))
        return real(filters, limit=limit, offset=offset, **kwargs)

    monkeypatch.setattr(store, "query_results", counting)

    first = _post(lookup_client, ["RELIANCE", "TCS"])
    second = _post(lookup_client, ["RELIANCE", "TCS"])

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json()
    assert len(queries) == 1


def test_lookup_uses_lite_read_without_discarded_aggregates(lookup_client, monkeypatch):
    """Lookup consumes only data_through + the slim hit keys, so it must not
    pay for the full summary aggregates or the per-hit 52W attach."""
    _seed([_hit("RELIANCE", 1)])
    seen_kwargs = []
    real = store.query_results

    def recording(filters, limit=100, offset=0, **kwargs):
        seen_kwargs.append(kwargs)
        return real(filters, limit=limit, offset=offset, **kwargs)

    monkeypatch.setattr(store, "query_results", recording)

    resp = _post(lookup_client, ["RELIANCE"])

    assert resp.status_code == 200
    assert seen_kwargs == [{"include_summary": False, "include_52w": False}]
    body = resp.json()
    assert body["data_through"] == "2026-11-14"
    assert body["items"][0]["patterns"][0]["pattern_id"] == "bull_flag"


def test_lookup_cache_is_reused_across_request_order(lookup_client, monkeypatch):
    _seed([_hit("RELIANCE", 1), _hit("TCS", 2)])
    queries = []
    real = store.query_results

    def counting(filters, limit=100, offset=0, **kwargs):
        queries.append(dict(filters))
        return real(filters, limit=limit, offset=offset, **kwargs)

    monkeypatch.setattr(store, "query_results", counting)

    first = _post(lookup_client, ["RELIANCE", "TCS"])
    second = _post(lookup_client, ["TCS", "RELIANCE"])

    assert first.json() == second.json()
    assert len(queries) == 1


def test_lookup_single_store_query_for_many_symbols(lookup_client, monkeypatch):
    _seed([_hit("RELIANCE", 1), _hit("TCS", 2), _hit("INFY", 3)])
    queries = []
    real = store.query_results

    def counting(filters, limit=100, offset=0, **kwargs):
        queries.append(dict(filters))
        return real(filters, limit=limit, offset=offset, **kwargs)

    monkeypatch.setattr(store, "query_results", counting)

    resp = _post(lookup_client, ["RELIANCE", "TCS", "INFY"])

    assert resp.status_code == 200
    assert len(resp.json()["items"]) == 3
    assert len(queries) == 1
    assert queries[0]["symbol"] == ["RELIANCE", "TCS", "INFY"]
    assert queries[0]["timeframe"] == "1D"




def _volume_hits(symbol, count, *, base_id, first_confidence):
    """Distinct pattern identities so the store's dedupe keeps every row."""
    return [
        _hit(
            symbol,
            base_id + i,
            pattern_id=f"pattern_{symbol}_{i}",
            pattern_name=f"Pattern {i}",
            confidence=first_confidence - i,
        )
        for i in range(count)
    ]


def test_lookup_caps_each_symbol_and_keeps_low_volume(lookup_client):
    """25 hits for A and 1 for B: both appear, A is capped per symbol, B is not lost."""
    _seed(
        _volume_hits("AAA", 25, base_id=1, first_confidence=90.0)
        + _volume_hits("ZZZ", 1, base_id=100, first_confidence=10.0)
    )

    resp = _post(lookup_client, ["AAA", "ZZZ"])

    assert resp.status_code == 200
    items = {item["symbol"]: item for item in resp.json()["items"]}
    assert set(items) == {"AAA", "ZZZ"}
    # Patterns stay capped per symbol, but count reports the uncapped
    # group size (already fetched, so reporting it is cheap).
    assert items["AAA"]["count"] == 25
    assert len(items["AAA"]["patterns"]) == cp_api._LOOKUP_HITS_PER_SYMBOL
    assert items["ZZZ"]["count"] == 1
    # Confidence ordering within a symbol is preserved (top-N by confidence).
    confidences = [p["confidence"] for p in items["AAA"]["patterns"]]
    assert confidences == sorted(confidences, reverse=True)
    assert confidences[0] == 90.0


def test_lookup_fetches_all_rows_before_capping(lookup_client):
    """Total hits above the old `len(symbols) * cap` budget must not starve B."""
    _seed(
        _volume_hits("AAA", 45, base_id=1, first_confidence=90.0)
        + _volume_hits("ZZZ", 1, base_id=200, first_confidence=10.0)
    )

    resp = _post(lookup_client, ["AAA", "ZZZ"])

    assert resp.status_code == 200
    items = {item["symbol"]: item for item in resp.json()["items"]}
    assert set(items) == {"AAA", "ZZZ"}
    assert items["AAA"]["count"] == 45
    assert items["ZZZ"]["count"] == 1


def test_lookup_store_failure_logs_warning_and_is_not_cached(
    lookup_client, monkeypatch, caplog
):
    """A store exception degrades to a pinned empty 200 (the Market column
    shows a dash, never a 500), but it is logged at WARNING and the failed
    payload is NOT cached: the next request retries the store instead of
    serving the transient failure for the lookup TTL."""
    _seed([_hit("RELIANCE", 1)])
    real_query = store.query_results
    boom_calls = []

    def _boom(filters, **kwargs):
        boom_calls.append(dict(filters))
        raise RuntimeError("db down")

    monkeypatch.setattr(store, "query_results", _boom)
    with caplog.at_level(logging.WARNING, logger="api.chart_patterns"):
        resp = _post(lookup_client, ["RELIANCE"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["items"] == []
    assert body["data_through"] is None
    assert body["source"] == "stored"
    assert body["timeframe"] == "1D"
    assert "patterns lookup store query failed" in caplog.text
    assert "db down" in caplog.text
    assert "timeframe=1D" in caplog.text

    monkeypatch.setattr(store, "query_results", real_query)
    retry = _post(lookup_client, ["RELIANCE"])

    assert retry.status_code == 200
    assert [item["symbol"] for item in retry.json()["items"]] == ["RELIANCE"]
    assert len(boom_calls) == 1


def test_lookup_name_falls_back_to_pattern_id_never_company(lookup_client):
    """A hit with an empty pattern_name labels itself by pattern_id —
    never by the company name carried on the hit."""
    _seed([_hit("AAA", 1, pattern_id="bull_flag", pattern_name="")])

    resp = _post(lookup_client, ["AAA"])

    assert resp.status_code == 200
    item = resp.json()["items"][0]
    assert item["patterns"][0]["name"] == "bull_flag"
    assert item["patterns"][0]["name"] != "AAA Ltd"
