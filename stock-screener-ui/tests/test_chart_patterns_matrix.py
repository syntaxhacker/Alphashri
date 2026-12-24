"""API tests for GET /api/chart-patterns/matrix (mocked store)."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

import api.chart_patterns as cp_api
from api.auth import get_current_user
from api.chart_patterns import router
from chart_patterns import store
from db.database import get_db

pytestmark = pytest.mark.unit

_ALLOWED = {
    "id", "symbol", "name", "timeframe", "pattern_id", "pattern_name",
    "family", "direction", "status", "quality", "confidence", "start_date",
    "end_date", "start_price", "end_price", "bars_ago", "volume_confirmed",
    "range_pos", "to_52w_high", "tags",
    "trigger_upper", "trigger_lower", "pct_to_trigger", "display_status",
}


class _FakeUser:
    id = 1
    email = "qa@test.com"


@pytest.fixture
def matrix_client(test_db_engine):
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
        # Per-test store factory: the read cache keys on it, so mocked
        # matrix bodies never collide across tests (and the
        # last_scan_at probe stays on the isolated engine, not the real DB).
        store.set_session_factory(factory)
        cp_api._clear_read_caches()
        with TestClient(app) as client:
            yield client
    finally:
        cp_api._clear_read_caches()
        app.dependency_overrides.clear()
        store.reset_session_factory()


def _hit(
    symbol,
    timeframe,
    hit_id,
    score,
    confidence,
    bars_ago=1,
    pattern_id="falling_wedge",
    pattern_name="Falling Wedge",
    **overrides,
):
    hit = {
        "id": hit_id,
        "symbol": symbol,
        "name": f"{symbol} Co",
        "timeframe": timeframe,
        "pattern_id": pattern_id,
        "pattern_name": pattern_name,
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": confidence,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 100.0,
        "end_price": 110.0 + hit_id,
        "breakout_level": 110.0,
        "target": 120.0,
        "stop": 95.0,
        "rr": 1.7,
        "bars_ago": bars_ago,
        "volume_confirmed": True,
        "range_pos": 60.0,
        "breakout_score": score,
    }
    hit.update(overrides)
    return hit


def _fake_store(monkeypatch, data, through=None):
    calls = []
    through = through or {}

    def fake_query(filters, limit=100, offset=0, **_lite):
        calls.append({"filters": dict(filters), "limit": limit, "offset": offset})
        items = list(data.get(filters.get("timeframe"), []))
        summary = {
            "data_through": through.get(filters.get("timeframe")),
            "patterns": len(items),
        }
        return items, len(items), summary

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)
    return calls


def _get(client, timeframes=None, universe="nifty50", limit=400):
    params = {"universe": universe, "limit": limit}
    if timeframes is not None:
        params["timeframes"] = timeframes
    return client.get("/api/chart-patterns/matrix", params=params)


def test_matrix_groups_symbol_across_timeframes(matrix_client, monkeypatch):
    data = {
        "1D": [
            _hit("AAA", "1D", 1, 50.0, 60.0, bars_ago=3),
            _hit(
                "AAA", "1D", 2, 90.0, 70.0, bars_ago=1,
                pattern_id="cup_handle", pattern_name="Cup & Handle",
            ),
            _hit("BBB", "1D", 3, 20.0, 30.0, bars_ago=5),
        ],
        "5m": [
            _hit(
                "AAA", "5m", 4, 70.0, 80.0, bars_ago=2,
                pattern_id="rectangle", pattern_name="Rectangle",
                last_close=155.5, day_change_pct=1.25, close_bar_date="2026-09-26",
            ),
        ],
    }
    _fake_store(monkeypatch, data)

    resp = _get(matrix_client, ["1D", "5m"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["universe"] == "nifty50"
    assert body["timeframes"] == ["1D", "5m"]
    assert [row["symbol"] for row in body["rows"]] == ["AAA", "BBB"]

    aaa = body["rows"][0]
    assert aaa["hit_count"] == 3
    assert set(aaa["timeframes"]) == {"1D", "5m"}
    cell = aaa["timeframes"]["1D"]
    assert cell["count"] == 2
    assert cell["best_id"] == 2
    assert cell["confidence"] == 70.0
    assert cell["direction"] == "bullish"
    assert cell["status"] == "confirmed"
    assert cell["patterns"] == ["Cup & Handle"]
    assert aaa["timeframes"]["5m"]["count"] == 1
    assert len(aaa["hits"]) == 2
    assert aaa["best"]["id"] == 4
    assert aaa["ltp"] == 155.5
    assert aaa["day_change_pct"] == 1.25

    bbb = body["rows"][1]
    assert bbb["hit_count"] == 1
    assert bbb["best"]["id"] == 3
    # No dated frame: the stale end_price (113.0) must never be fabricated
    # into an LTP.
    assert bbb["ltp"] is None
    assert bbb["day_change_pct"] is None


def test_matrix_orders_rows_by_confidence(matrix_client, monkeypatch):
    data = {
        "1D": [
            _hit("AAA", "1D", 1, 90.0, 70.0),
            _hit("ZZZ", "1D", 2, 90.0, 80.0),
            _hit("ABC", "1D", 3, 90.0, 80.0),
            _hit("MMM", "1D", 4, 95.0, 50.0),
        ]
    }
    _fake_store(monkeypatch, data)

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    symbols = [row["symbol"] for row in resp.json()["rows"]]
    assert symbols == ["ABC", "ZZZ", "AAA", "MMM"]


def test_matrix_timeframe_filter_order_and_validation(matrix_client, monkeypatch):
    calls = _fake_store(monkeypatch, {"5m": [], "1D": []})

    resp = _get(matrix_client, ["5m", "bogus", "1D"])

    assert resp.status_code == 200
    assert resp.json()["timeframes"] == ["5m", "1D"]
    assert [call["filters"]["timeframe"] for call in calls] == ["5m", "1D"]


def test_matrix_hits_and_best_are_slim(matrix_client, monkeypatch):
    noisy = _hit(
        "AAA", "1D", 1, 80.0, 70.0,
        candles=[{"t": "2026-09-26", "o": 1, "h": 2, "l": 1, "c": 2, "v": 10}],
        trendlines=[[{"t": "2026-04-26", "price": 100.0}]],
        pivots=[{"t": "2026-04-26", "price": 100.0}],
        notes="synthetic",
        payload_json='{"notes": "synthetic"}',
    )
    _fake_store(monkeypatch, {"1D": [noisy]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert set(row["hits"][0]) == _ALLOWED
    assert set(row["best"]) == _ALLOWED
    for banned in ("candles", "trendlines", "pivots", "notes", "payload_json",
                   "key_points"):
        assert banned not in row["hits"][0]
        assert banned not in row["best"]


def test_matrix_slim_carries_derived_trigger_scalars(matrix_client, monkeypatch):
    """Trigger scalars travel in the slim payload; key_points does not.

    The fixture goes through store.attach_derived_fields exactly as the real
    store.query_results does (no last_close enrichment in the matrix path),
    so trigger levels derive from the pivots while pct/display honestly
    stay None — the row LTP is a separate candidate, never spliced back
    into the hit to fake a close."""
    hit = _hit(
        "AAA", "1D", 1, 80.0, 70.0,
        pattern_id="consolidation", pattern_name="Consolidation",
        base_days=80, trendlines=[],
        pivots=[
            {"t": "2026-01-01", "price": 130.0, "kind": "high"},
            {"t": "2026-01-02", "price": 120.0, "kind": "high"},
            {"t": "2026-01-03", "price": 110.0, "kind": "low"},
            {"t": "2026-01-04", "price": 100.0, "kind": "low"},
        ],
    )
    store.attach_derived_fields(hit)
    assert hit["trigger_upper"] == 130.0  # pivot-extreme fallback, no trendlines
    assert hit["key_points"]  # attached by the store, excluded by the slim
    _fake_store(monkeypatch, {"1D": [hit]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    for slim in (row["hits"][0], row["best"]):
        assert set(slim) == _ALLOWED
        assert slim["trigger_upper"] == 130.0
        assert slim["trigger_lower"] == 100.0
        assert slim["pct_to_trigger"] is None
        assert slim["display_status"] is None
        assert "key_points" not in slim
        assert "trendlines" not in slim
        assert "pivots" not in slim


def test_matrix_slim_keeps_tags_for_fno_icon(matrix_client, monkeypatch):
    _fake_store(monkeypatch, {"1D": [
        _hit("AAA", "1D", 1, 80.0, 70.0, tags=["F&O"]),
    ]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert row["hits"][0]["tags"] == ["F&O"]
    assert row["best"]["tags"] == ["F&O"]


def test_matrix_fills_tags_when_the_stored_hit_lacks_them(matrix_client, monkeypatch):
    monkeypatch.setattr(cp_api, "tags_for", lambda symbol: ["F&O"] if symbol == "AAA" else [])
    _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert row["best"]["tags"] == ["F&O"]


def test_matrix_empty_store(matrix_client, monkeypatch):
    _fake_store(monkeypatch, {})

    resp = _get(matrix_client, ["1D", "5m"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["rows"] == []
    assert body["timeframes"] == ["1D", "5m"]
    assert body["data_through"] is None


def test_matrix_per_tf_store_failure_surfaces_error(matrix_client, monkeypatch):
    """One timeframe's store failure degrades only that timeframe: the 200
    keeps the healthy rows + data_through and names the failed timeframe in
    `errors`, so the client can tell a DB fault from "no patterns"."""
    def fake_query(filters, limit=100, offset=0, **_lite):
        if filters.get("timeframe") == "5m":
            raise RuntimeError("db down")
        return [_hit("AAA", "1D", 1, 80.0, 70.0)], 1, {
            "data_through": "2026-09-26", "patterns": 1,
        }

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)

    resp = _get(matrix_client, ["1D", "5m"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["errors"] == {"5m": "unavailable"}
    assert [row["symbol"] for row in body["rows"]] == ["AAA"]
    assert set(body["rows"][0]["timeframes"]) == {"1D"}
    assert body["rows"][0]["timeframes"]["1D"]["count"] == 1
    assert body["data_through"] == "2026-09-26"
    assert body["truncated"] is False


def test_matrix_all_tf_store_failures_surface_errors_for_all(matrix_client, monkeypatch):
    def fake_query(filters, limit=100, offset=0, **_lite):
        raise RuntimeError("db down")

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)

    resp = _get(matrix_client, ["1D", "5m", "15m"])

    assert resp.status_code == 200
    body = resp.json()
    assert body["rows"] == []
    assert set(body["errors"]) == {"1D", "5m", "15m"}
    assert set(body["errors"].values()) == {"unavailable"}
    assert body["data_through"] is None


def test_matrix_healthy_payload_has_no_errors_key(matrix_client, monkeypatch):
    """Success path is unchanged: no `errors` key on a healthy payload."""
    _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    assert "errors" not in resp.json()


def test_matrix_one_query_per_timeframe(matrix_client, monkeypatch):
    calls = _fake_store(
        monkeypatch,
        {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)], "5m": []},
        through={"1D": "2026-09-26", "5m": "2026-09-25"},
    )

    resp = _get(matrix_client, ["1D", "5m"], limit=123)

    assert resp.status_code == 200
    assert len(calls) == 2
    assert calls[0]["filters"] == {
        "universe": "nifty50", "timeframe": "1D", "sort": "confidence",
    }
    assert calls[1]["filters"] == {
        "universe": "nifty50", "timeframe": "5m", "sort": "confidence",
    }
    assert all(call["limit"] == 123 and call["offset"] == 0 for call in calls)
    assert resp.json()["data_through"] == "2026-09-26"


def test_matrix_defaults_to_registry_timeframes(matrix_client, monkeypatch):
    calls = _fake_store(monkeypatch, {})
    expected = [spec["id"] for spec in cp_api._timeframes_payload()]

    resp = _get(matrix_client)

    assert resp.status_code == 200
    assert resp.json()["timeframes"] == expected
    assert [call["filters"]["timeframe"] for call in calls] == expected


def test_matrix_dated_close_without_day_change_still_sets_ltp(matrix_client, monkeypatch):
    """The dated gate is date+close: a frame with no day-change still dates
    its close (day_change stays None, never fabricated)."""
    data = {"1D": [_hit(
        "AAA", "1D", 1, 80.0, 70.0,
        last_close=141.25, day_change_pct=None, close_bar_date="2026-09-26",
    )]}
    _fake_store(monkeypatch, data)

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert row["ltp"] == 141.25
    assert row["close_bar_date"] == "2026-09-26"
    assert row["day_change_pct"] is None


def test_matrix_truncated_flag_when_total_exceeds_limit(matrix_client, monkeypatch):
    items = [_hit("AAA", "1D", 1, 80.0, 70.0)]

    def fake_query(filters, limit=100, offset=0, **_lite):
        return list(items), 999, {"data_through": None, "patterns": 999}

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)

    resp = _get(matrix_client, ["1D"], limit=10)

    assert resp.status_code == 200
    assert resp.json()["truncated"] is True


def test_matrix_uses_lite_reads_and_one_52w_attach(matrix_client, monkeypatch):
    """Multi-TF matrix skips per-TF summary aggregates and attaches 52W gaps
    once over the union instead of once per timeframe."""
    seen_kwargs = []

    def fake_query(filters, limit=100, offset=0, **kwargs):
        seen_kwargs.append(kwargs)
        tf = filters.get("timeframe")
        return [_hit("AAA", tf, 1, 80.0, 70.0)], 1, {"data_through": "2026-11-10"}

    monkeypatch.setattr(cp_api.store, "query_results", fake_query)
    attach_calls = []

    def fake_attach(items):
        attach_calls.append(list(items))
        for item in items:
            item["to_52w_high"] = -3.5
        return items

    monkeypatch.setattr(cp_api.store, "attach_52w_gaps", fake_attach)

    resp = _get(matrix_client, ["1D", "5m"])
    assert resp.status_code == 200
    assert seen_kwargs == [
        {"include_summary": False, "include_52w": False, "job_ids": []},
        {"include_summary": False, "include_52w": False, "job_ids": []},
    ]
    assert len(attach_calls) == 1
    assert len(attach_calls[0]) == 2
    row = resp.json()["rows"][0]
    assert row["best"]["to_52w_high"] == -3.5


def test_matrix_not_truncated_when_total_within_limit(matrix_client, monkeypatch):
    _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})

    resp = _get(matrix_client, ["1D"], limit=400)

    assert resp.status_code == 200
    assert resp.json().get("truncated") is False


def test_matrix_unknown_universe_rejected(matrix_client, monkeypatch):
    _fake_store(monkeypatch, {})

    resp = _get(matrix_client, ["1D"], universe="bogus_universe")

    assert resp.status_code == 422


def test_matrix_known_frame_close_without_day_change(matrix_client, monkeypatch):
    """A remembered frame with date+close but no day-change still dates its
    close (the known-frame gate relaxes to date+close)."""
    with cp_api._enrichment_lock:
        cp_api._known_frame[("AAA", "1D")] = ("fid", 141.0, None, "2026-09-26")
    try:
        _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})
        resp = _get(matrix_client, ["1D"])
    finally:
        with cp_api._enrichment_lock:
            cp_api._known_frame.pop(("AAA", "1D"), None)

    assert resp.status_code == 200
    row = resp.json()["rows"][0]
    assert row["ltp"] == 141.0
    assert row["close_bar_date"] == "2026-09-26"
    assert row["day_change_pct"] is None


def test_matrix_custom_universe_allowed(matrix_client, monkeypatch):
    calls = _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})

    resp = _get(matrix_client, ["1D"], universe="custom")

    assert resp.status_code == 200
    assert resp.json()["universe"] == "custom"
    assert calls and calls[0]["filters"]["universe"] == "custom"


# --- Contract parity pins (FE types: src/types/chartPatterns.ts) -----------


def test_matrix_response_field_presence_and_types(matrix_client, monkeypatch):
    """Envelope/row/cell shapes and types the FE PatternMatrixResponse,
    PatternMatrixRow and PatternMatrixCell declare. `truncated` and the
    row's `close_bar_date` are backend extras the FE tolerates (undeclared,
    ignored); the slim hit key set itself is pinned above via _ALLOWED."""
    _fake_store(monkeypatch, {"1D": [_hit("AAA", "1D", 1, 80.0, 70.0)]})

    resp = _get(matrix_client, ["1D"])

    assert resp.status_code == 200
    body = resp.json()
    assert {"universe", "timeframes", "rows", "data_through"} <= set(body)
    assert isinstance(body["universe"], str)
    assert isinstance(body["timeframes"], list)
    assert all(isinstance(tf, str) for tf in body["timeframes"])
    assert body["data_through"] is None or isinstance(body["data_through"], str)
    assert isinstance(body.get("truncated"), bool)

    row = body["rows"][0]
    assert {"symbol", "name", "ltp", "day_change_pct", "timeframes", "hits", "best", "hit_count"} <= set(row)
    assert isinstance(row["symbol"], str)
    assert row["name"] is None or isinstance(row["name"], str)
    assert row["ltp"] is None or type(row["ltp"]) in (int, float)
    assert row["day_change_pct"] is None or type(row["day_change_pct"]) in (int, float)
    assert isinstance(row["timeframes"], dict)
    assert isinstance(row["hits"], list)
    assert row["best"] is None or isinstance(row["best"], dict)
    assert type(row["hit_count"]) is int

    cell = row["timeframes"]["1D"]
    assert set(cell) == {"direction", "status", "count", "confidence", "patterns", "best_id"}
    assert isinstance(cell["direction"], str)
    assert isinstance(cell["status"], str)
    assert type(cell["count"]) is int
    assert cell["confidence"] is None or type(cell["confidence"]) in (int, float)
    assert isinstance(cell["patterns"], list)
    assert all(isinstance(name, str) for name in cell["patterns"])
    assert cell["best_id"] is None or type(cell["best_id"]) is int


def test_matrix_all_invalid_timeframes_rejected_422(matrix_client, monkeypatch):
    """A request naming ONLY unknown/disabled timeframes is a request error
    (422, like /scan, /detect, /symbol and /patterns/lookup), not an empty
    200 indistinguishable from "no patterns on a valid timeframe". A mixed
    list still drops the bogus ids (test above) — only zero-valid rejects."""
    monkeypatch.setattr(cp_api, "_valid_timeframe_ids", lambda: {"1D", "5m"})
    _fake_store(monkeypatch, {})

    for requested in (["banana"], ["banana", "nope"], ["3m"]):
        resp = _get(matrix_client, requested)

        assert resp.status_code == 422, requested
        assert set(resp.json()) == {"detail"}
        detail = resp.json()["detail"]
        assert "unknown timeframe" in detail
        assert requested[0] in detail


@pytest.mark.parametrize(
    "requested,expected_status,expected_tfs",
    [
        (["banana"], 422, None),
        ([""], 422, None),
        ([" "], 422, None),
        ([" ", ""], 422, None),
        (["", "1D"], 200, ["1D"]),
        ([" ", "1D"], 200, ["1D"]),
    ],
)
def test_matrix_blank_timeframe_tokens(
    matrix_client, monkeypatch, requested, expected_status, expected_tfs
):
    """Explicit blank token(s) are named-but-invalid (422 like all-bogus),
    while a blank mixed with a valid id is dropped leniently. No param at
    all is the separate default-all path (pinned by the defaults test)."""
    monkeypatch.setattr(cp_api, "_valid_timeframe_ids", lambda: {"1D", "5m"})
    calls = _fake_store(monkeypatch, {"1D": []})

    resp = _get(matrix_client, requested)

    assert resp.status_code == expected_status, requested
    if expected_status == 422:
        assert set(resp.json()) == {"detail"}
        assert "unknown timeframe(s)" in resp.json()["detail"]
        assert calls == []
    else:
        assert resp.json()["timeframes"] == expected_tfs
        assert [call["filters"]["timeframe"] for call in calls] == expected_tfs


def test_matrix_timeframes_absent_defaults_explicit_blank_rejects(monkeypatch):
    """Unit pin: None/[] (absent) -> registry defaults; [""] -> 422."""
    monkeypatch.setattr(cp_api, "_valid_timeframe_ids", lambda: {"1D", "5m"})
    expected_default = [
        str(spec["id"]) for spec in cp_api._timeframes_payload() if spec.get("id")
    ]
    assert cp_api._matrix_timeframes(None) == expected_default
    assert cp_api._matrix_timeframes([]) == expected_default
    with pytest.raises(cp_api.HTTPException) as excinfo:
        cp_api._matrix_timeframes([""])
    assert excinfo.value.status_code == 422


def test_matrix_usa_universe_rejected(matrix_client, monkeypatch):
    """USA is not a matrix universe in either wire spelling: the Market USA
    lane reads patterns via /patterns/lookup (empty 200 for universe `us`),
    never via /matrix."""
    _fake_store(monkeypatch, {})

    for universe in ("us", "usa"):
        resp = _get(matrix_client, ["1D"], universe=universe)

        assert resp.status_code == 422, universe
        assert resp.json()["detail"].startswith(f"unknown universe '{universe}'")


def _seed_matrix_rows(engine, tf_ids):
    """Two completed jobs per timeframe with identical dedupe identities."""
    from db.models.chart_patterns import PatternComputeJob, PatternHit

    session = sessionmaker(bind=engine)()
    try:
        for job in ("job-a", "job-b"):
            for tf in tf_ids:
                session.add(PatternComputeJob(
                    id=f"{job}-{tf}", universe="nifty50", timeframe=tf,
                    status="completed", total=6, done=6, failed=0, skipped=0,
                ))
        hit_id = 0
        for tf in tf_ids:
            for k in range(6):
                for job in ("job-a", "job-b"):
                    hit_id += 1
                    session.add(PatternHit(
                        id=hit_id, job_id=f"{job}-{tf}", symbol=f"SYM{k:03d}",
                        timeframe=tf, pattern_id=f"pat-{k % 3}",
                        pattern_name=f"Pattern {k % 3}", family="family-a",
                        direction="bullish" if k % 2 else "bearish",
                        status="confirmed" if k % 3 else "forming",
                        confidence=float(100 - k),
                        start_date=f"2026-0{(k % 9) + 1}-01",
                        end_date=f"2026-10-{(k % 9) + 1:02d}",
                        bars_ago=k, range_pos=0.5, payload_json="{}",
                        volume_confirmed=False,
                    ))
        session.commit()
    finally:
        session.close()


def _legacy_matrix_payload(universe, tf_ids, limit):
    """The pre-change payload shape: per-TF count + page + data-through.

    ``include_summary=True`` runs the untouched multi-statement path, whose
    page/total/data_through equal the old lite read's, so this reproduces the
    old /matrix answer without a second copy of the store.
    """
    pairs, through, truncated, all_items = [], [], False, []
    for tf in tf_ids:
        items, total, summary = store.query_results(
            {"universe": universe, "timeframe": tf, "sort": "confidence"},
            limit=limit, offset=0, include_summary=True, include_52w=False,
        )
        if int(total) > int(limit):
            truncated = True
        if summary.get("data_through") is not None:
            through.append(summary["data_through"])
        pairs.append((tf, items))
        all_items.extend(items)
    store.attach_52w_gaps(all_items)
    return {
        "universe": universe,
        "timeframes": tf_ids,
        "rows": cp_api._matrix_rows(pairs),
        "truncated": truncated,
        "data_through": max(through, key=str) if through else None,
    }


def test_matrix_statement_count_drops_and_payload_is_identical(
    matrix_client, test_db_engine,
):
    """Probe: one page statement per TF (plus key/job/52W reads), not three.

    The payload must stay byte-identical to the old count+page+summary path.
    """
    from sqlalchemy import event

    tf_ids = [spec["id"] for spec in cp_api._timeframes_payload()]
    _seed_matrix_rows(test_db_engine, tf_ids)

    statements = []

    def _record(conn, cursor, statement, params, context, executemany):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(test_db_engine, "before_cursor_execute", _record)
    try:
        resp = _get(matrix_client, tf_ids, limit=2)
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _record)

    assert resp.status_code == 200
    assert resp.json() == _legacy_matrix_payload("nifty50", tf_ids, 2)
    # 1 scan-stamp key read + 1 job-id resolve + 1 page per TF + 1 52W attach.
    assert len(statements) <= len(tf_ids) + 3
    assert len(statements) <= 15
