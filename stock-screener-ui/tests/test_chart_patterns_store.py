"""Store-level tests for chart-pattern persistence (chart_patterns/store.py).

Covers the save/query round-trip (including the ``source_sig`` reuse key),
cross-job dedupe, LIKE escaping, and job helpers.
Uses the in-memory ``test_db_engine`` fixture — no ``*.db`` files.
"""
import math
from decimal import Decimal

import pytest
from sqlalchemy.orm import sessionmaker

from chart_patterns import store


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _hit(symbol="AAA", **overrides):
    hit = {
        "symbol": symbol,
        "name": f"{symbol} Co",
        "timeframe": "1D",
        "pattern_id": "falling_wedge",
        "pattern_name": "Falling Wedge",
        "family": "reversal",
        "direction": "bullish",
        "status": "confirmed",
        "quality": "strong",
        "confidence": 78.4,
        "start_date": "2026-04-26",
        "end_date": "2026-09-26",
        "start_price": 129.8,
        "end_price": 112.6,
        "breakout_level": 112.6,
        "target": 129.6,
        "stop": 102.5,
        "rr": 1.7,
        "bars_ago": 1,
        "volume_confirmed": True,
        "trendlines": [],
        "notes": "synthetic",
    }
    hit.update(overrides)
    return hit


def test_save_query_round_trip_fields(cp_store):
    store.save_job({"job_id": "cpj_s1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    assert store.save_hits("cpj_s1", [_hit()]) == 1

    items, total, summary = store.query_results({"job_id": "cpj_s1"})

    assert total == 1
    item = items[0]
    assert item["symbol"] == "AAA"
    assert item["pattern_id"] == "falling_wedge"
    assert item["confidence"] == 78.4
    assert item["job_id"] == "cpj_s1"
    assert summary["patterns"] == 1
    assert summary["confirmed"] == 1


def test_dedupe_across_jobs_unfiltered(cp_store):
    store.save_job({"job_id": "cpj_d1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_d1", [_hit()])
    store.save_job({"job_id": "cpj_d2", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_d2", [_hit()])

    items, total, summary = store.query_results({})

    assert total == 1
    assert items[0]["job_id"] == "cpj_d2"
    assert summary["patterns"] == 1


def test_dedupe_collapses_pattern_redetected_with_new_end(cp_store):
    """The same pattern re-detected a bar later (different end_date) is one row."""
    store.save_job({"job_id": "cpj_e1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_e1", [_hit("AAA", end_date="2026-09-25")])
    store.save_job({"job_id": "cpj_e2", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_e2", [_hit("AAA", end_date="2026-09-26")])

    items, total, summary = store.query_results({})

    assert total == 1
    assert items[0]["end_date"] == "2026-09-26"  # newest instance wins
    assert items[0]["job_id"] == "cpj_e2"
    assert summary["patterns"] == 1


def test_explicit_job_filter_keeps_both_rows(cp_store):
    store.save_job({"job_id": "cpj_d3", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_d3", [_hit()])
    store.save_job({"job_id": "cpj_d4", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_d4", [_hit()])

    _, total_d3, _ = store.query_results({"job_id": "cpj_d3"})
    _, total_d4, _ = store.query_results({"job_id": "cpj_d4"})
    assert total_d3 == 1
    assert total_d4 == 1


def test_like_escaping_percent_underscore_backslash(cp_store):
    store.save_job({"job_id": "cpj_q", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_q", [
        _hit("AAA"),
        _hit("A%B"),
        _hit("A_B"),
        _hit("A\\B"),
    ])

    _, total_pct, _ = store.query_results({"job_id": "cpj_q", "q": "%"})
    assert total_pct == 1
    _, total_us, _ = store.query_results({"job_id": "cpj_q", "q": "_"})
    assert total_us == 1
    _, total_bs, _ = store.query_results({"job_id": "cpj_q", "q": "\\"})
    assert total_bs == 1

    items, total, _ = store.query_results({"job_id": "cpj_q", "q": "A%B"})
    assert total == 1
    assert items[0]["symbol"] == "A%B"


def test_delete_hits_for_keeps_current_job(cp_store):
    store.save_job({"job_id": "cpj_old", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_old", [_hit("AAA")])
    store.save_job({"job_id": "cpj_new", "universe": "nifty50", "timeframe": "1D", "status": "running"})
    store.save_hits("cpj_new", [_hit("BBB")])

    assert store.delete_hits_for("nifty50", "1D", keep_job_id="cpj_new") == 1

    _, total_old, _ = store.query_results({"job_id": "cpj_old"})
    _, total_new, _ = store.query_results({"job_id": "cpj_new"})
    assert total_old == 0
    assert total_new == 1


def test_delete_hits_for_isolates_universes_same_timeframe(cp_store):
    """Superseding one universe must never wipe another scope's results."""
    store.save_job({"job_id": "cpj_n50_old", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_n50_old", [_hit("AAA")])
    store.save_job({"job_id": "cpj_n50_keep", "universe": "nifty50", "timeframe": "1D", "status": "running"})
    store.save_hits("cpj_n50_keep", [_hit("BBB")])
    store.save_job({"job_id": "cpj_n500", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_n500", [_hit("CCC")])
    store.save_job({"job_id": "cpj_custom", "universe": "custom", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_custom", [_hit("DDD")])

    assert store.delete_hits_for("nifty50", "1D", keep_job_id="cpj_n50_keep") == 1

    _, total_old, _ = store.query_results({"job_id": "cpj_n50_old"})
    _, total_keep, _ = store.query_results({"job_id": "cpj_n50_keep"})
    _, total_n500, _ = store.query_results({"job_id": "cpj_n500"})
    _, total_custom, _ = store.query_results({"job_id": "cpj_custom"})
    assert total_old == 0
    assert total_keep == 1
    assert total_n500 == 1
    assert total_custom == 1


def test_delete_hits_for_isolates_timeframes_same_universe(cp_store):
    """A 1D supersede must leave the same universe's 15m rows intact."""
    store.save_job({"job_id": "cpj_n50_1d", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_n50_1d", [_hit("AAA")])
    store.save_job({"job_id": "cpj_n50_15m", "universe": "nifty50", "timeframe": "15m", "status": "completed"})
    store.save_hits("cpj_n50_15m", [_hit("BBB", timeframe="15m")])

    assert store.delete_hits_for("nifty50", "1D") == 1

    _, total_1d, _ = store.query_results({"job_id": "cpj_n50_1d"})
    _, total_15m, _ = store.query_results({"job_id": "cpj_n50_15m"})
    assert total_1d == 0
    assert total_15m == 1


def test_delete_hits_for_no_matching_jobs_is_noop(cp_store):
    store.save_job({"job_id": "cpj_keep", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_keep", [_hit("AAA")])

    assert store.delete_hits_for("nope_universe", "1D") == 0
    assert store.delete_hits_for("nifty50", "15m") == 0

    _, total, _ = store.query_results({"job_id": "cpj_keep"})
    assert total == 1


def test_latest_completed_job_returns_newest(cp_store):
    store.save_job({
        "job_id": "cpj_old_c", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "finished_at": "2026-09-20T10:00:00",
    })
    store.save_job({
        "job_id": "cpj_new_c", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "finished_at": "2026-09-30T10:00:00",
    })

    latest = store.latest_completed_job("nifty50", "1D")

    assert latest is not None
    assert latest["job_id"] == "cpj_new_c"
    assert store.latest_completed_job("nifty50", "15m") is None


def test_job_scan_stamps_serialize_with_utc_offset(cp_store):
    """Naive DB timestamps must reach the client with an explicit UTC offset."""
    store.save_job({
        "job_id": "cpj_stamp", "universe": "nifty50", "timeframe": "1D",
        "status": "completed",
        "started_at": "2026-09-30T09:00:00",
        "finished_at": "2026-09-30T10:00:00",
    })

    row = store.get_job("cpj_stamp")
    assert row is not None
    assert row["started_at"].endswith("+00:00")
    assert row["finished_at"].endswith("+00:00")
    assert row["finished_at"].startswith("2026-09-30T10:00:00")

    session = cp_store()
    try:
        stamp = store._last_scan_at(
            session, {"universe": "nifty50", "timeframe": "1D"}
        )
        many = store._last_scan_at_many(session, "nifty50", ["1D"])
    finally:
        session.close()
    assert stamp is not None and stamp.endswith("+00:00")
    assert many["1D"] is not None and many["1D"].endswith("+00:00")


def test_save_job_round_trip_params(cp_store):
    dto = store.save_job({
        "job_id": "cpj_p", "universe": "nifty50", "timeframe": "1D",
        "status": "queued", "params": {"force": True, "lookback_bars": 250},
    })
    assert dto["params"] == {"force": True, "lookback_bars": 250}

    row = store.get_job("cpj_p")
    assert row["params"] == {"force": True, "lookback_bars": 250}


def _seed_52w_ranges(cp_store, rows):
    """Seed LevelBook 52W columns: ``[(symbol, high_52w, close), ...]``."""
    from db.models.level_book import StockLevelBook

    session = cp_store()
    try:
        for symbol, high, close in rows:
            session.merge(StockLevelBook(
                symbol=symbol, timeframe="1D", as_of="2026-12-01",
                high_52w=high, low_52w=close, close_52w=close,
            ))
        session.commit()
    finally:
        session.close()


def test_max_52w_gap_filters_to_near_high(cp_store):
    # NEAR gap = (100-98)/100*100 = 2.0; FAR gap = (100-50)/100*100 = 50.0.
    _seed_52w_ranges(cp_store, [("NEAR", 100.0, 98.0), ("FAR", 100.0, 50.0)])
    store.save_job({"job_id": "cpj_52w", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_52w", [_hit("NEAR"), _hit("FAR")])

    items, total, summary = store.query_results({"job_id": "cpj_52w", "max_52w_gap": 3})

    assert total == 1
    assert items[0]["symbol"] == "NEAR"
    assert items[0]["to_52w_high"] == 2.0
    assert summary["patterns"] == 1


def test_max_52w_gap_absent_returns_both_with_gaps(cp_store):
    _seed_52w_ranges(cp_store, [("NEAR", 100.0, 98.0), ("FAR", 100.0, 50.0)])
    store.save_job({"job_id": "cpj_52w2", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_52w2", [_hit("NEAR"), _hit("FAR")])

    items, total, _ = store.query_results({"job_id": "cpj_52w2"})

    assert total == 2
    gaps = {item["symbol"]: item["to_52w_high"] for item in items}
    assert gaps == {"NEAR": 2.0, "FAR": 50.0}


def test_symbol_without_52w_row_has_none_gap_and_is_excluded(cp_store):
    _seed_52w_ranges(cp_store, [("NEAR", 100.0, 98.0)])
    store.save_job({"job_id": "cpj_52w3", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_52w3", [_hit("NEAR"), _hit("NOROW")])

    items, total, _ = store.query_results({"job_id": "cpj_52w3"})
    assert total == 2
    assert next(i for i in items if i["symbol"] == "NOROW")["to_52w_high"] is None

    filtered, filtered_total, _ = store.query_results({"job_id": "cpj_52w3", "max_52w_gap": 3})
    assert filtered_total == 1
    assert filtered[0]["symbol"] == "NEAR"


def test_min_range_pos_filters_and_excludes_null(cp_store):
    store.save_job({"job_id": "cpj_rp", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_rp", [
        _hit("HIGH", range_pos=90.0),
        _hit("LOW", range_pos=40.0),
        _hit("NULLRP"),  # range_pos None
    ])

    items, total, summary = store.query_results({"job_id": "cpj_rp", "min_range_pos": 80})

    assert total == 1
    assert items[0]["symbol"] == "HIGH"
    assert items[0]["range_pos"] == 90.0
    assert summary["patterns"] == 1


def test_min_range_pos_absent_returns_all(cp_store):
    store.save_job({"job_id": "cpj_rp2", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_rp2", [
        _hit("HIGH", range_pos=90.0),
        _hit("LOW", range_pos=40.0),
        _hit("NULLRP"),
    ])

    _, total, _ = store.query_results({"job_id": "cpj_rp2"})

    assert total == 3


def test_from_date_respects_intraday_time(cp_store):
    """A from_date with a time must exclude same-day hits formed earlier."""
    store.save_job({"job_id": "cpj_date_from", "universe": "nifty500", "timeframe": "5m", "status": "completed"})
    store.save_hits("cpj_date_from", [
        _hit("EARLY", timeframe="5m", end_date="2026-11-06 09:20"),
        _hit("LATE", timeframe="5m", end_date="2026-11-06 10:20"),
    ])

    items, total, summary = store.query_results({
        "job_id": "cpj_date_from", "from_date": "2026-11-06T09:30",
    })

    assert total == 1
    assert items[0]["symbol"] == "LATE"
    assert summary["patterns"] == 1


def test_to_date_includes_same_day_intraday_hit(cp_store):
    """A date-only to_date must include intraday hits on that same day."""
    store.save_job({"job_id": "cpj_date_to", "universe": "nifty500", "timeframe": "5m", "status": "completed"})
    store.save_hits("cpj_date_to", [
        _hit("PREV", timeframe="5m", end_date="2026-11-05 15:20"),
        _hit("SAME", timeframe="5m", end_date="2026-11-06 09:20"),
        _hit("NEXT", timeframe="5m", end_date="2026-11-07 09:20"),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_date_to", "to_date": "2026-11-06"})

    assert total == 2
    assert {item["symbol"] for item in items} == {"PREV", "SAME"}


def test_to_date_with_time_respects_intraday_time(cp_store):
    """A to_date with a time must exclude same-day hits formed later."""
    store.save_job({"job_id": "cpj_date_to_t", "universe": "nifty500", "timeframe": "5m", "status": "completed"})
    store.save_hits("cpj_date_to_t", [
        _hit("EARLY", timeframe="5m", end_date="2026-11-06 09:20"),
        _hit("LATE", timeframe="5m", end_date="2026-11-06 10:20"),
    ])

    items, total, _ = store.query_results({
        "job_id": "cpj_date_to_t", "to_date": "2026-11-06T09:30",
    })

    assert total == 1
    assert items[0]["symbol"] == "EARLY"


def test_date_bounds_keep_daily_rows(cp_store):
    """Date-only bounds must keep working for daily rows (no time component)."""
    store.save_job({"job_id": "cpj_date_daily", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_date_daily", [
        _hit("BEFORE", end_date="2026-11-05"),
        _hit("ON", end_date="2026-11-06"),
        _hit("AFTER", end_date="2026-11-07"),
    ])

    lower, lower_total, _ = store.query_results({
        "job_id": "cpj_date_daily", "from_date": "2026-11-06",
    })
    assert lower_total == 2
    assert {item["symbol"] for item in lower} == {"ON", "AFTER"}

    upper, upper_total, _ = store.query_results({
        "job_id": "cpj_date_daily", "to_date": "2026-11-06",
    })
    assert upper_total == 2
    assert {item["symbol"] for item in upper} == {"BEFORE", "ON"}


def test_min_breakout_score_filters_results_and_summary(cp_store):
    """Server-side Breakout ≥ floor filters the page and the summary alike.

    ``range_pos``/``confidence`` NULLs coalesce to 0 (never excluded) in the
    score expression, so a scored-but-sparse row still participates.
    """
    store.save_job({"job_id": "cpj_mb", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_mb", [
        # 0.45*90 + 0.25*80 + 0.20*100 + 0.10*100 = 90.5
        _hit("STRONG", range_pos=90.0, confidence=80.0, status="confirmed", direction="bullish"),
        # 0.45*10 + 0.25*20 + 0.20*60 + 0.10*0 = 21.5
        _hit("WEAK", range_pos=10.0, confidence=20.0, status="forming", direction="bearish"),
        # NULLs coalesce to 0: 0 + 0 + 20 + 10 = 30.0
        _hit("NULLS", range_pos=None, confidence=None, status="confirmed", direction="bullish"),
    ])

    items, total, summary = store.query_results({
        "job_id": "cpj_mb", "min_breakout_score": 60,
    })

    assert total == 1
    assert items[0]["symbol"] == "STRONG"
    assert summary["patterns"] == 1

    mid_items, mid_total, _ = store.query_results({
        "job_id": "cpj_mb", "min_breakout_score": 30,
    })
    assert mid_total == 2
    assert {item["symbol"] for item in mid_items} == {"STRONG", "NULLS"}


def test_sort_range_pos_orders_desc(cp_store):
    """`sort="range_pos"` orders by range_pos desc, not confidence."""
    store.save_job({"job_id": "cpj_rps", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_rps", [
        _hit("LOWC", range_pos=40.0, confidence=99.0),
        _hit("HIGHC", range_pos=90.0, confidence=10.0),
        _hit("NULLC", confidence=95.0),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_rps", "sort": "range_pos"})

    assert total == 3
    assert [item["symbol"] for item in items] == ["HIGHC", "LOWC", "NULLC"]


def test_breakout_score_formula():
    """Breakout score: 0.45*range_pos + 0.25*confidence + 0.20*status_w + 0.10*direction_w."""
    # 0.45*90 + 0.25*80 + 0.20*100 + 0.10*100 = 40.5 + 20 + 20 + 10 = 90.5
    assert store.breakout_score({
        "range_pos": 90.0, "confidence": 80.0,
        "status": "confirmed", "direction": "bullish",
    }) == 90.5
    # 0.45*50 + 0.25*60 + 0.20*60 + 0.10*50 = 22.5 + 15 + 12 + 5 = 54.5
    assert store.breakout_score({
        "range_pos": 50.0, "confidence": 60.0,
        "status": "forming", "direction": "neutral",
    }) == 54.5
    # bearish/other statuses contribute 0; Nones coalesce to 0.
    assert store.breakout_score({
        "range_pos": None, "confidence": None,
        "status": "failed", "direction": "bearish",
    }) == 0.0
    assert store.breakout_score({}) == 0.0


def test_query_results_attach_breakout_score(cp_store):
    store.save_job({"job_id": "cpj_bs", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_bs", [_hit("AAA", range_pos=90.0, confidence=80.0)])

    items, total, _ = store.query_results({"job_id": "cpj_bs"})

    assert total == 1
    assert items[0]["breakout_score"] == 90.5


def test_sort_breakout_orders_by_conviction(cp_store):
    """`sort="breakout"` ranks confirmed/bullish/high-range_pos first, not confidence."""
    store.save_job({"job_id": "cpj_bo", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_bo", [
        # High confidence but weak conviction: forming/bearish/low range_pos.
        _hit("WEAK", range_pos=10.0, confidence=99.0, status="forming", direction="bearish"),
        # Lower confidence but strong conviction: confirmed/bullish/high range_pos.
        _hit("STRONG", range_pos=90.0, confidence=10.0, status="confirmed", direction="bullish"),
        _hit("MID", range_pos=50.0, confidence=50.0, status="forming", direction="neutral"),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_bo", "sort": "breakout"})

    assert total == 3
    assert [item["symbol"] for item in items] == ["STRONG", "MID", "WEAK"]
    scores = [item["breakout_score"] for item in items]
    assert scores == sorted(scores, reverse=True)


def test_symbol_detail_attaches_breakout_score(cp_store):
    store.save_job({"job_id": "cpj_bsd", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_bsd", [_hit("AAA", range_pos=90.0, confidence=80.0)])

    detail = store.get_symbol_detail("AAA", "1D")

    assert detail["patterns"][0]["breakout_score"] == 90.5


def test_delete_hits_for_scopes_custom_scans_by_symbol(cp_store):
    store.save_job({"job_id": "cpj_old", "universe": "custom", "timeframe": "1D",
                    "status": "completed", "total": 2, "done": 2})
    store.save_job({"job_id": "cpj_new", "universe": "custom", "timeframe": "1D",
                    "status": "completed", "total": 1, "done": 1})
    store.save_hits("cpj_old", [_hit("INFY"), _hit("BSE")])
    store.save_hits("cpj_new", [_hit("BSE")])

    deleted = store.delete_hits_for("custom", "1D", keep_job_id="cpj_new", symbols=["BSE"])

    assert deleted == 1
    items, _, _ = store.query_results({"universe": "custom", "timeframe": "1D"})
    assert sorted(row["symbol"] for row in items) == ["BSE", "INFY"]


def test_save_hits_payload_keeps_source_sig_and_query_results_exposes_it(cp_store):
    store.save_job({"job_id": "cpj_ss1", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed"})
    assert store.save_hits("cpj_ss1", [_hit(source_sig="sig-abc-123")]) == 1

    # The raw payload_json column carries the field (no schema change).
    session = cp_store()
    try:
        from db.models.chart_patterns import PatternHit

        raw = (
            session.query(PatternHit.payload_json)
            .filter(PatternHit.job_id == "cpj_ss1")
            .scalar()
        )
    finally:
        session.close()
    assert raw is not None and "source_sig" in raw and "sig-abc-123" in raw

    # query_results exposes it on the read path.
    items, total, _ = store.query_results({"job_id": "cpj_ss1"})
    assert total == 1
    assert items[0]["source_sig"] == "sig-abc-123"


def test_save_hits_without_source_sig_exposes_none(cp_store):
    """Legacy hits (no source_sig) expose None rather than blowing up."""
    store.save_job({"job_id": "cpj_ss2", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed"})
    store.save_hits("cpj_ss2", [_hit()])

    items, total, _ = store.query_results({"job_id": "cpj_ss2"})
    assert total == 1
    assert items[0]["source_sig"] is None


def test_latest_hits_by_symbol_promotes_source_sig(cp_store):
    store.save_job({"job_id": "cpj_lhs1", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed"})
    store.save_hits("cpj_lhs1", [_hit("AAA", source_sig="sig-1"), _hit("BBB")])

    by_symbol = store.latest_hits_by_symbol("nifty50", "1D")

    assert set(by_symbol) == {"AAA", "BBB"}
    assert by_symbol["AAA"]["source_sig"] == "sig-1"
    assert by_symbol["BBB"]["source_sig"] is None


def test_latest_hits_by_symbol_is_scoped_and_excludes_current(cp_store):
    store.save_job({"job_id": "cpj_x1", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed"})
    store.save_job({"job_id": "cpj_x2", "universe": "nifty500", "timeframe": "1D",
                    "status": "completed"})
    store.save_hits("cpj_x1", [_hit("AAA", source_sig="s1")])
    store.save_hits("cpj_x2", [_hit("AAA", source_sig="s2")])

    # nifty500 scope returns only its own row.
    assert store.latest_hits_by_symbol("nifty500", "1D")["AAA"]["source_sig"] == "s2"
    # Excluding the current job falls back to the older job's hit.
    assert store.latest_hits_by_symbol("nifty50", "1D", exclude_job_id="cpj_x1") == {}
    assert store.latest_hits_by_symbol("nope", "1D") == {}


def test_summary_mixed_status_direction_and_counts(cp_store):
    store.save_job({"job_id": "cpj_mix", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 5, "done": 5})
    store.save_hits("cpj_mix", [
        _hit("AAA", pattern_id="pw", family="rev", direction="bullish", status="confirmed", end_date="2026-01-02"),
        _hit("BBB", pattern_id="pw", family="rev", direction="bearish", status="forming", end_date="2026-01-03"),
        _hit("CCC", pattern_id="db", family="cont", direction="bullish", status="forming", end_date="2026-01-04"),
        _hit("DDD", pattern_id="db", family="cont", direction="bearish", status="confirmed", end_date="2026-01-01"),
        _hit("EEE", pattern_id="db", family="cont", direction="neutral", status="failed", end_date="2026-01-05"),
    ])

    summary = store.compute_summary({"job_id": "cpj_mix"})

    assert summary["patterns"] == 5
    assert summary["in_view"] == 5
    assert summary["confirmed"] == 2
    assert summary["forming"] == 2
    assert summary["bullish"] == 2
    assert summary["bearish"] == 2
    assert summary["data_through"] == "2026-01-05"
    assert summary["pattern_counts"] == {"pw": 2, "db": 3}
    assert summary["family_counts"] == {"rev": 2, "cont": 3}
    _, _, qr_summary = store.query_results({"job_id": "cpj_mix"})
    assert qr_summary == summary


def test_summary_excludes_empty_keys_and_ignores_null_end_date(cp_store):
    store.save_job({"job_id": "cpj_null", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 2, "done": 2})
    store.save_hits("cpj_null", [
        _hit("AAA", pattern_id="pw", family="rev", direction="bullish", status="confirmed", end_date="2026-01-02"),
        _hit("BBB", pattern_id="", family="", direction="", status="", end_date=None),
    ])

    summary = store.compute_summary({"job_id": "cpj_null"})

    assert summary["patterns"] == 2
    assert summary["confirmed"] == 1
    assert summary["forming"] == 0
    assert summary["bullish"] == 1
    assert summary["bearish"] == 0
    assert summary["data_through"] == "2026-01-02"
    assert summary["pattern_counts"] == {"pw": 1}
    assert summary["family_counts"] == {"rev": 1}


def test_summary_all_null_end_dates_data_through_none(cp_store):
    store.save_job({"job_id": "cpj_allnull", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 2, "done": 2})
    store.save_hits("cpj_allnull", [
        _hit("AAA", end_date=None),
        _hit("BBB", end_date=None, status="forming", direction="bearish"),
    ])

    summary = store.compute_summary({"job_id": "cpj_allnull"})

    assert summary["patterns"] == 2
    assert summary["data_through"] is None
    assert summary["confirmed"] == 1
    assert summary["forming"] == 1


def test_summary_empty_result_set(cp_store):
    store.save_job({"job_id": "cpj_empty", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 7, "done": 7})

    summary = store.compute_summary({"job_id": "cpj_empty"})

    assert summary["patterns"] == 0
    assert summary["in_view"] == 0
    assert summary["confirmed"] == 0
    assert summary["forming"] == 0
    assert summary["bullish"] == 0
    assert summary["bearish"] == 0
    assert summary["data_through"] is None
    assert summary["pattern_counts"] == {}
    assert summary["family_counts"] == {}
    assert store.compute_summary({"job_id": "nope"})["patterns"] == 0
    assert store.compute_summary({})["patterns"] == 0


def test_summary_respects_filters(cp_store):
    store.save_job({"job_id": "cpj_flt", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 3, "done": 3})
    store.save_hits("cpj_flt", [
        _hit("AAA", pattern_id="pw", family="rev", direction="bullish", status="confirmed", end_date="2026-01-02"),
        _hit("BBB", pattern_id="db", family="cont", direction="bearish", status="forming", end_date="2026-01-03"),
        _hit("CCC", pattern_id="pw", family="rev", direction="bullish", status="forming", end_date="2026-01-04"),
    ])

    bullish = store.compute_summary({"job_id": "cpj_flt", "direction": ["bullish"]})

    assert bullish["patterns"] == 2
    assert bullish["confirmed"] == 1
    assert bullish["forming"] == 1
    assert bullish["bullish"] == 2
    assert bullish["bearish"] == 0
    assert bullish["data_through"] == "2026-01-04"
    assert bullish["pattern_counts"] == {"pw": 2}
    assert bullish["family_counts"] == {"rev": 2}

    via_join = store.compute_summary({"universe": "nifty50", "timeframe": "1D"})

    assert via_join["patterns"] == 3
    assert via_join["confirmed"] == 1
    assert via_join["forming"] == 2
    assert via_join["bullish"] == 2
    assert via_join["bearish"] == 1
    assert via_join["pattern_counts"] == {"pw": 2, "db": 1}
    assert via_join["family_counts"] == {"rev": 2, "cont": 1}


def test_summary_query_count_guard(cp_store, test_db_engine):
    from sqlalchemy import event

    store.save_job({"job_id": "cpj_qc", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "total": 1, "done": 1})
    store.save_hits("cpj_qc", [_hit("AAA")])

    statements: list[str] = []

    @event.listens_for(test_db_engine, "before_cursor_execute")
    def _count(_conn, _cursor, statement, _params, _ctx, _em):
        statements.append(statement)

    try:
        summary = store.compute_summary({"job_id": "cpj_qc"})
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _count)

    # total count + one GROUP BY + one UNION ALL + scanned; a regression to
    # per-status/direction/max/per-column queries would run ~9 here.
    assert len(statements) <= 4
    assert summary["patterns"] == 1
    assert summary["confirmed"] == 1


# --- Regression pins for the extracted _finite_or_none coercion helper ---
# store.py:68-85 defines _finite_or_none and _coalesce_num; store.py:1052-1053
# defines _num as a thin delegate. The extraction must stay behaviour-preserving
# for every input class below, including signed zero.


def test_coalesce_num_and_num_delegate_to_finite_or_none(monkeypatch):
    """Both helpers must route coercion through the one shared helper."""
    calls = []

    def sentinel(value):
        calls.append(value)
        return 2.5

    monkeypatch.setattr(store, "_finite_or_none", sentinel)

    assert store._coalesce_num("raw-a") == 2.5
    assert store._num("raw-b") == 2.5
    assert calls == ["raw-a", "raw-b"]


def test_finite_or_none_keeps_zero_as_a_value():
    """Zero is a real number here, never None/"missing"."""
    assert store._finite_or_none(0) == 0.0
    assert store._finite_or_none(0.0) == 0.0
    assert store._finite_or_none(0) is not None
    assert store._finite_or_none(0.0) is not None
    assert store._finite_or_none(None) is None


def test_coalesce_num_zero_and_invalid_inputs_return_positive_zero():
    """0/0.0/"0"/False are valid zeros; garbage and non-finite values coalesce."""
    for raw in (
        0, 0.0, "0", False,              # valid inputs whose value is zero
        None, "abc", float("nan"), float("inf"), float("-inf"),
        Decimal("NaN"), "", [], {},      # missing / garbage / non-finite
    ):
        result = store._coalesce_num(raw)
        assert result == 0.0, f"_coalesce_num({raw!r}) -> {result!r}"
        assert math.copysign(1.0, result) == 1.0


def test_coalesce_num_nonzero_inputs_are_unchanged():
    for raw, expected in ((True, 1.0), ("  7 ", 7.0), (Decimal("1.5"), 1.5)):
        assert store._coalesce_num(raw) == expected


def test_num_returns_none_for_missing_and_non_finite():
    for raw in (
        None, "abc", float("nan"), float("inf"), float("-inf"),
        Decimal("NaN"), "", [], {},
    ):
        assert store._num(raw) is None, f"_num({raw!r}) -> {store._num(raw)!r}"


def test_num_returns_floats_for_valid_inputs():
    for raw, expected in (
        (0, 0.0), (0.0, 0.0), ("0", 0.0), (False, 0.0),
        (True, 1.0), ("  7 ", 7.0), (Decimal("1.5"), 1.5),
    ):
        result = store._num(raw)
        assert result == expected
        assert isinstance(result, float)


def test_zero_is_a_value_not_missing_for_both_helpers():
    # MOST IMPORTANT PIN: zero is a value, not "missing". A truthiness check
    # (`if not out:` / `return out or 0.0` / `return out or None`) still passes
    # every non-zero case and breaks only these zero cases, so both helpers
    # must assert it explicitly.
    assert store._coalesce_num(0) == 0.0
    assert store._num(0) == 0.0
    assert store._finite_or_none(0) == 0.0
    for raw in (0.0, "0", False):
        assert store._coalesce_num(raw) == 0.0
        assert store._num(raw) == 0.0


def test_negative_zero_sign_survives_both_helpers():
    # -0.0 == 0.0 is True, so a plain equality assert cannot detect sign loss.
    # `if not out:` treats -0.0 as missing and returns +0.0; copysign catches it.
    for helper in (store._finite_or_none, store._coalesce_num, store._num):
        result = helper(-0.0)
        assert math.copysign(1.0, result) == -1.0, (
            f"{helper.__name__}(-0.0) lost its sign: {result!r}"
        )


# --- Server-side Setup-state (display status) filter -------------------------

_BOX = (
    [{"t": "2026-01-01", "price": 130.0}],
    [{"t": "2026-01-01", "price": 100.0}],
)


def _seed_level_close(cp_store, rows, timeframe="1D"):
    """Seed LevelBook ``spot`` (the stored daily close) per symbol."""
    from db.models.level_book import StockLevelBook

    session = cp_store()
    try:
        for symbol, close in rows:
            session.merge(StockLevelBook(
                symbol=symbol, timeframe=timeframe, as_of="2026-12-01", spot=close,
            ))
        session.commit()
    finally:
        session.close()


def _box_hit(symbol, **overrides):
    hit = _hit(
        symbol,
        pattern_id="consolidation",
        pattern_name="Consolidation",
        family="continuation",
        base_days=30,
        trendlines=list(_BOX),
    )
    hit.update(overrides)
    return hit


def _display_dto(close=120.0, **overrides):
    dto = {
        "pattern_id": "consolidation",
        "base_days": 30,
        "status": "forming",
        "trendlines": [list(line) for line in _BOX],
        "pivots": [],
    }
    dto.update(overrides)
    return store.display_status_for_hit(dto, close)


def test_display_status_matches_frontend_parity_cases():
    assert _display_dto(120.0) == "armed"          # inside the box
    assert _display_dto(130.0) == "breakout"       # at the trigger
    assert _display_dto(136.5) == "breakout"       # exactly +5%
    assert _display_dto(140.0) == "extended"       # > 5%
    assert _display_dto(90.0) == "invalid"         # below the box
    assert _display_dto(90.0, trendlines=[[{"price": 130.0}]]) == "armed"  # no lower edge
    assert _display_dto(None) == "forming"         # missing close -> raw
    assert _display_dto(120.0, trendlines=[], pivots=[]) == "forming"  # missing upper -> raw
    assert _display_dto(120.0, pattern_id="falling_wedge", base_days=0) == "forming"


def test_display_status_uses_pivot_fallback_for_box_edges():
    pivots = [{"kind": "high", "price": 130.0}, {"kind": "low", "price": 100.0}]
    assert _display_dto(120.0, trendlines=[], pivots=pivots) == "armed"
    assert _display_dto(90.0, trendlines=[], pivots=pivots) == "invalid"


def test_display_filter_armed_inside_box(cp_store):
    _seed_level_close(cp_store, [("ARMED", 120.0), ("BREAKOUT", 134.0)])
    store.save_job({"job_id": "cpj_disp", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp", [_box_hit("ARMED"), _box_hit("BREAKOUT")])

    items, total, _ = store.query_results({"job_id": "cpj_disp", "display_statuses": ["armed"]})

    assert total == 1
    assert items[0]["symbol"] == "ARMED"


def test_display_filter_breakout_extended_invalid(cp_store):
    _seed_level_close(cp_store, [("ARMED", 120.0), ("BREAKOUT", 136.5), ("EXT", 140.0), ("BAD", 90.0)])
    store.save_job({"job_id": "cpj_disp2", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp2", [_box_hit("ARMED"), _box_hit("BREAKOUT"), _box_hit("EXT"), _box_hit("BAD")])

    for label, symbol in (("breakout", "BREAKOUT"), ("extended", "EXT"), ("invalid", "BAD")):
        items, total, _ = store.query_results({"job_id": "cpj_disp2", "display_statuses": [label]})
        assert total == 1, label
        assert items[0]["symbol"] == symbol


def test_display_filter_never_relabels_non_base(cp_store):
    _seed_level_close(cp_store, [("NONBASE", 120.0)])
    store.save_job({"job_id": "cpj_disp3", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp3", [
        _box_hit("NONBASE", pattern_id="falling_wedge", base_days=0, status="confirmed"),
    ])

    _, armed_total, _ = store.query_results({"job_id": "cpj_disp3", "display_statuses": ["armed"]})
    raw_items, raw_total, _ = store.query_results({"job_id": "cpj_disp3", "display_statuses": ["confirmed"]})

    assert armed_total == 0
    assert raw_total == 1 and raw_items[0]["symbol"] == "NONBASE"


def test_display_filter_missing_close_or_upper_passes_raw_label(cp_store):
    _seed_level_close(cp_store, [("NOUPPER", 120.0)])
    store.save_job({"job_id": "cpj_disp4", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp4", [
        _box_hit("NOCLOSE", status="forming"),                       # no LevelBook row
        _box_hit("NOUPPER", status="forming", trendlines=[], pivots=[]),
    ])

    _, armed_total, _ = store.query_results({"job_id": "cpj_disp4", "display_statuses": ["armed"]})
    items, raw_total, summary = store.query_results({"job_id": "cpj_disp4", "display_statuses": ["forming"]})

    assert armed_total == 0
    assert raw_total == 2
    assert {item["symbol"] for item in items} == {"NOCLOSE", "NOUPPER"}
    assert summary["patterns"] == 2
    assert summary["forming"] == 2


def test_display_filter_does_not_borrow_a_daily_close_for_intraday(cp_store):
    _seed_level_close(cp_store, [("FIVE", 120.0)], timeframe="1D")
    store.save_job({"job_id": "cpj_disp5", "universe": "nifty50", "timeframe": "5m", "status": "completed"})
    store.save_hits("cpj_disp5", [
        _box_hit("FIVE", timeframe="5m", status="confirmed"),
    ])

    _, armed_total, _ = store.query_results({"job_id": "cpj_disp5", "display_statuses": ["armed"]})
    items, raw_total, _ = store.query_results({"job_id": "cpj_disp5", "display_statuses": ["confirmed"]})

    assert armed_total == 0
    assert raw_total == 1 and items[0]["symbol"] == "FIVE"


def test_display_filter_applies_before_pagination(cp_store):
    _seed_level_close(cp_store, [
        ("N1", 140.0), ("N2", 90.0), ("A1", 120.0), ("N3", 140.0), ("A2", 125.0),
    ])
    store.save_job({"job_id": "cpj_disp6", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp6", [
        _box_hit("N1", confidence=99.0),
        _box_hit("N2", confidence=98.0),
        _box_hit("A1", confidence=50.0),
        _box_hit("N3", confidence=45.0),
        _box_hit("A2", confidence=40.0),
    ])

    page, total, _ = store.query_results({"job_id": "cpj_disp6", "display_statuses": ["armed"]}, limit=2, offset=0)
    second, second_total, _ = store.query_results({"job_id": "cpj_disp6", "display_statuses": ["armed"]}, limit=1, offset=1)

    assert total == 2
    assert [item["symbol"] for item in page] == ["A1", "A2"]
    assert second_total == 2
    assert [item["symbol"] for item in second] == ["A2"]


def test_display_filter_summary_counts_only_the_filtered_set(cp_store):
    _seed_level_close(cp_store, [("A1", 120.0), ("A2", 120.0), ("EXT", 140.0)])
    store.save_job({"job_id": "cpj_disp7", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp7", [
        _box_hit("A1", status="confirmed", direction="bullish", end_date="2026-09-20"),
        _box_hit("A2", status="forming", direction="bearish", end_date="2026-09-25"),
        _box_hit("EXT", status="confirmed", direction="bullish", end_date="2026-09-26"),
    ])

    _, total, summary = store.query_results({"job_id": "cpj_disp7", "display_statuses": ["armed"]})

    assert total == 2
    assert summary["patterns"] == 2
    assert summary["in_view"] == 2
    assert summary["confirmed"] == 1
    assert summary["forming"] == 1
    assert summary["bullish"] == 1
    assert summary["bearish"] == 1
    assert summary["data_through"] == "2026-09-25"
    assert summary["pattern_counts"] == {"consolidation": 2}
    assert summary["family_counts"] == {"continuation": 2}


def test_display_filter_summary_endpoint_matches_results_summary(cp_store):
    _seed_level_close(cp_store, [("A1", 120.0), ("EXT", 140.0)])
    store.save_job({"job_id": "cpj_disp8", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp8", [
        _box_hit("A1", status="confirmed", direction="bullish"),
        _box_hit("EXT", status="confirmed", direction="bullish"),
    ])
    filters = {"job_id": "cpj_disp8", "display_statuses": ["armed"]}

    _, _, query_summary = store.query_results(filters)
    computed = store.compute_summary(filters)

    assert computed["patterns"] == 1
    assert computed["confirmed"] == 1
    assert computed["bullish"] == 1
    assert computed["data_through"] == query_summary["data_through"]


def test_display_filter_absent_keeps_unfiltered_path(cp_store):
    store.save_job({"job_id": "cpj_disp9", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp9", [_box_hit("A1"), _box_hit("EXT")])

    items, total, summary = store.query_results({"job_id": "cpj_disp9"})

    assert total == 2
    assert len(items) == 2
    assert summary["patterns"] == 2


# ---------------------------------------------------------------------------
# Cycle-2 audit: P2-2 universe dedupe, P2-3 NULL start_date, P2-5 1D-only
# display closes, P2-9/P2-11/P2-16.
# ---------------------------------------------------------------------------

def test_dedupe_applies_to_universe_scoped_query(cp_store):
    store.save_job({"job_id": "cpj_uni1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_uni1", [_hit("AAA")])
    store.save_job({"job_id": "cpj_uni2", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_uni2", [_hit("AAA", end_date="2026-09-27")])

    items, total, _ = store.query_results({"universe": "nifty50", "timeframe": "1D"})

    assert total == 1
    assert items[0]["job_id"] == "cpj_uni2"


def test_null_start_date_rows_not_collapsed_in_results(cp_store):
    store.save_job({"job_id": "cpj_null1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_null1", [
        _hit("AAA", start_date=None, confidence=90.0),
        _hit("AAA", start_date="", confidence=80.0),
        _hit("AAA", start_date="2026-04-26", confidence=70.0),
    ])
    store.save_job({"job_id": "cpj_null2", "universe": "nifty500", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_null2", [_hit("AAA", start_date=None, confidence=60.0)])

    items, total, _ = store.query_results({})

    # NULL/empty start_date rows are distinct rows, never collapsed;
    # the dated row dedupes normally (only one such row here).
    assert total == 4
    assert {i["confidence"] for i in items} == {90.0, 80.0, 70.0, 60.0}


def test_null_start_date_rows_not_collapsed_in_symbol_detail(cp_store):
    store.save_job({"job_id": "cpj_nulld", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_nulld", [
        _hit("AAA", start_date=None, confidence=90.0),
        _hit("AAA", start_date=None, confidence=80.0),
        _hit("AAA", start_date="", confidence=70.0),
    ])

    detail = store.get_symbol_detail("AAA", "1D")

    assert detail["patterns_total"] == 3
    assert len(detail["patterns"]) == 3


def test_display_closes_ignored_for_non_daily_timeframe(cp_store):
    # A 5m LevelBook row must never price a 5m hit either: the code-level
    # contract records closes only for timeframe == "1D".
    _seed_level_close(cp_store, [("FIVEM", 120.0)], timeframe="5m")
    store.save_job({"job_id": "cpj_disp5m", "universe": "nifty50", "timeframe": "5m", "status": "completed"})
    store.save_hits("cpj_disp5m", [_box_hit("FIVEM", timeframe="5m", status="confirmed")])

    _, armed_total, _ = store.query_results({"job_id": "cpj_disp5m", "display_statuses": ["armed"]})
    items, raw_total, _ = store.query_results({"job_id": "cpj_disp5m", "display_statuses": ["confirmed"]})

    assert armed_total == 0
    assert raw_total == 1 and items[0]["symbol"] == "FIVEM"


def test_symbol_detail_counts_are_pre_limit(cp_store):
    store.save_job({"job_id": "cpj_prelimit", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_prelimit", [
        _hit("AAA", pattern_id="falling_wedge", status="confirmed", start_date="2026-01-01"),
        _hit("AAA", pattern_id="rising_wedge", status="forming", start_date="2026-02-01"),
        _hit("AAA", pattern_id="double_bottom", status="confirmed", start_date="2026-03-01"),
    ])

    detail = store.get_symbol_detail("AAA", "1D", limit=1)

    assert len(detail["patterns"]) == 1
    assert detail["patterns_total"] == 3
    assert detail["counts"] == {"confirmed": 2, "forming": 1}


def test_symbol_detail_error_dict_has_patterns_total(cp_store, monkeypatch):
    store.save_job({"job_id": "cpj_err", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_err", [_hit("AAA")])

    def boom(_raw):
        raise RuntimeError("payload boom")

    monkeypatch.setattr(store, "_payload_dict", boom)
    detail = store.get_symbol_detail("AAA", "1D")

    assert detail["patterns"] == []
    assert detail["patterns_total"] == 0


def test_hit_to_dict_coerces_payload_shapes():
    import json

    from db.models.chart_patterns import PatternHit

    row = PatternHit(
        job_id="cpj_shape", symbol="AAA", timeframe="1D",
        pattern_id="falling_wedge", pattern_name="Falling Wedge",
        family="reversal", direction="bullish", status="confirmed",
    )
    row.payload_json = json.dumps({
        "trendlines": {"not": "a list"}, "pivots": "nope", "notes": 123,
    })

    dto = row.to_dict()

    assert dto["trendlines"] == []
    assert dto["pivots"] == []
    assert dto["notes"] == ""

    row.payload_json = json.dumps({
        "trendlines": [[{"price": 1.0}]], "pivots": [{"price": 2.0}], "notes": "ok",
    })
    dto = row.to_dict()
    assert dto["trendlines"] == [[{"price": 1.0}]]
    assert dto["pivots"] == [{"price": 2.0}]
    assert dto["notes"] == "ok"


def test_min_breakout_score_filter_uses_rounded_score(cp_store):
    store.save_job({"job_id": "cpj_score", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    # Raw score: 20 (confirmed) + 10 (bullish) + 0.45*44.4 = 49.98, which
    # displays as 50.0. The SQL filter must match the displayed score.
    store.save_hits("cpj_score", [
        _hit("EDGE", status="confirmed", direction="bullish", confidence=0.0, range_pos=44.4),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_score"})
    assert items[0]["breakout_score"] == 50.0

    items, total, _ = store.query_results(
        {"job_id": "cpj_score", "min_breakout_score": 50.0}
    )
    assert total == 1
