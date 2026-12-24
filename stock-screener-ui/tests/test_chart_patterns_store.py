"""Store-level tests for chart-pattern persistence (chart_patterns/store.py).

Covers the save/query round-trip (including the ``source_sig`` reuse key),
cross-job dedupe, LIKE escaping, and job helpers.
Uses the in-memory ``test_db_engine`` fixture — no ``*.db`` files.
"""
import math
import warnings
from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.exc import SAWarning
from sqlalchemy.orm import sessionmaker

from chart_patterns import store
from db.models.chart_patterns import PatternHit

pytestmark = pytest.mark.unit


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


def test_active_pattern_symbols_excludes_stale_old_live_hits(
    cp_store, monkeypatch
):
    now = datetime(2026, 12, 24, 12, 0)
    monkeypatch.setattr(store, "_utc_naive", lambda: now)
    job_id = "cpj_active_priority_recency"
    store.save_job(
        {
            "job_id": job_id,
            "universe": "live",
            "timeframe": "15m",
            "status": "completed",
        }
    )
    store.save_hits(
        job_id,
        [
            _hit("TATACONSUM", timeframe="15m"),
            _hit("AAA", timeframe="15m", status="forming"),
            _hit("BBB", timeframe="15m", status="failed"),
        ],
    )
    created = {
        "TATACONSUM": now - timedelta(hours=24, minutes=1),
        "AAA": now - timedelta(hours=1),
        "BBB": now,
    }
    session = cp_store()
    try:
        rows = session.query(PatternHit).filter(PatternHit.job_id == job_id).all()
        for row in rows:
            row.created_at = created[row.symbol]
        session.commit()
    finally:
        session.close()

    # A historical live hit cannot keep a symbol ahead of the current queue;
    # recent active hits remain eligible and recent failed hits do not.
    assert store.active_pattern_symbols() == ["AAA"]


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


def test_deduped_query_does_not_implicitly_coerce_subqueries(cp_store):
    """IN() receives scalar selects, so SQLAlchemy never emits an SAWarning.

    The old ``.subquery()`` form was implicitly coerced for IN()
    ("Coercing Subquery object into a select()"). Escalating SAWarning to an
    error inside the test keeps that regression caught even when the suite is
    run without ``-W error::sqlalchemy.exc.SAWarning``.
    """
    store.save_job({"job_id": "cpj_w1", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_w1", [_hit("AAA"), _hit("BBB", start_date=None)])

    with warnings.catch_warnings():
        warnings.simplefilter("error", SAWarning)
        items, total, _ = store.query_results({})

    assert total == 2
    assert {item["symbol"] for item in items} == {"AAA", "BBB"}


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


def test_unscoped_read_excludes_non_completed_job_hits(cp_store):
    """Cancelled/running/failed hits never shadow the completed scan."""
    store.save_job({"job_id": "cpj_done", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_done", [_hit()])  # AAA falling_wedge, confidence 78.4
    store.save_job({"job_id": "cpj_cancelled", "universe": "nifty50", "timeframe": "1D", "status": "cancelled"})
    store.save_hits("cpj_cancelled", [_hit(confidence=99.0)])
    store.save_job({"job_id": "cpj_failed", "universe": "nifty50", "timeframe": "1D", "status": "failed"})
    store.save_hits("cpj_failed", [_hit("ZZZ", confidence=98.0)])
    store.save_job({"job_id": "cpj_running", "universe": "nifty50", "timeframe": "1D", "status": "running"})
    store.save_hits("cpj_running", [_hit("YYY", confidence=97.0)])

    items, total, summary = store.query_results({})

    assert total == 1
    assert items[0]["job_id"] == "cpj_done"
    assert summary["patterns"] == 1
    # Explicit job scope still returns that job's own rows.
    _, total_cancelled, _ = store.query_results({"job_id": "cpj_cancelled"})
    assert total_cancelled == 1


def test_symbol_detail_excludes_non_completed_job_hits(cp_store):
    store.save_job({"job_id": "cpj_sd_done", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_sd_done", [_hit("AAA", confidence=50.0)])
    store.save_job({"job_id": "cpj_sd_cancelled", "universe": "nifty50", "timeframe": "1D", "status": "cancelled"})
    store.save_hits("cpj_sd_cancelled", [_hit("AAA", confidence=99.0)])

    detail = store.get_symbol_detail("AAA", "1D")

    assert detail["patterns_total"] == 1
    assert detail["patterns"][0]["job_id"] == "cpj_sd_done"
    assert detail["patterns"][0]["confidence"] == 50.0


def test_reused_job_id_aliases_to_reused_from_hits(cp_store):
    """?job_id=<short-circuit job> returns the hits it reused, not zero."""
    store.save_job({"job_id": "cpj_alias_prev", "universe": "nifty50", "timeframe": "1D", "status": "completed", "total": 1, "done": 1})
    store.save_hits("cpj_alias_prev", [_hit()])
    store.save_job({
        "job_id": "cpj_alias_reused", "universe": "nifty50", "timeframe": "1D",
        "status": "completed", "total": 1, "done": 1,
        "params": {"reused": True, "reused_from": "cpj_alias_prev"},
    })

    items, total, _ = store.query_results({"job_id": "cpj_alias_reused"})

    assert total == 1
    assert items[0]["job_id"] == "cpj_alias_prev"


def test_delete_hits_for_job_only_deletes_that_job(cp_store):
    store.save_job({"job_id": "cpj_del_keep", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_del_keep", [_hit("AAA")])
    store.save_job({"job_id": "cpj_del_me", "universe": "nifty50", "timeframe": "1D", "status": "cancelled"})
    store.save_hits("cpj_del_me", [_hit("BBB")])

    assert store.delete_hits_for_job("cpj_del_me") == 1

    _, total_keep, _ = store.query_results({"job_id": "cpj_del_keep"})
    _, total_me, _ = store.query_results({"job_id": "cpj_del_me"})
    assert total_keep == 1
    assert total_me == 0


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

    # total count + one GROUP BY + one UNION ALL + scanned + the explicit
    # job_id reused_from alias lookup; a regression to per-status/direction/
    # max/per-column queries would run ~9 here.
    assert len(statements) <= 5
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


# --- Setup-state filtering is client-authoritative --------------------------
# The server must ignore display_statuses: the LevelBook close it can see
# disagrees with the card pill's enriched live close intraday, so the client
# mirrors the derivation and filters the fetched page itself.


def test_display_statuses_param_does_not_filter_results_or_summary(cp_store):
    store.save_job({"job_id": "cpj_disp_pin", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_disp_pin", [
        _hit("A1", status="confirmed", direction="bullish"),
        _hit("A2", status="forming", direction="bearish"),
        _hit("EXT", status="confirmed", direction="bullish"),
    ])

    items, total, summary = store.query_results(
        {"job_id": "cpj_disp_pin", "display_statuses": ["armed"]}
    )
    computed = store.compute_summary({"job_id": "cpj_disp_pin", "display_statuses": ["armed"]})

    assert total == 3
    assert {item["symbol"] for item in items} == {"A1", "A2", "EXT"}
    assert summary["patterns"] == 3
    assert summary["in_view"] == 3
    assert summary["confirmed"] == 2
    assert summary["forming"] == 1
    assert summary["bullish"] == 2
    assert summary["bearish"] == 1
    assert computed["patterns"] == 3
    assert computed["confirmed"] == 2
    assert computed["forming"] == 1
    assert computed["bullish"] == 2
    assert computed["bearish"] == 1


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


def test_symbol_detail_universe_scopes_dedupe_to_results_row(cp_store):
    """Same identity stored per universe: a scoped detail returns that
    universe's row (the /results row), unscoped keeps the newest overall."""
    store.save_job({"job_id": "cpj_ud50", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_job({"job_id": "cpj_ud100", "universe": "nifty100", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_ud50", [_hit("AAA", confidence=55.1, pivots=[{"price": 1.0}])])
    store.save_hits("cpj_ud100", [_hit("AAA", confidence=55.1, pivots=[{"price": 2.0}])])

    scoped = store.get_symbol_detail("AAA", "1D", universe="nifty50")
    assert scoped["patterns_total"] == 1
    assert scoped["patterns"][0]["job_id"] == "cpj_ud50"
    assert scoped["patterns"][0]["pivots"] == [{"price": 1.0}]

    # Cross-check against the universe-scoped /results row for the symbol.
    items, total, _ = store.query_results({"universe": "nifty50", "timeframe": "1D", "symbol": "AAA"})
    assert total == 1
    assert scoped["patterns"][0]["id"] == items[0]["id"]

    unscoped = store.get_symbol_detail("AAA", "1D")
    assert unscoped["patterns_total"] == 1
    assert unscoped["patterns"][0]["job_id"] == "cpj_ud100"


def test_symbol_detail_unknown_universe_returns_no_patterns(cp_store):
    store.save_job({"job_id": "cpj_uu50", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_uu50", [_hit("AAA")])

    detail = store.get_symbol_detail("AAA", "1D", universe="nifty500")

    assert detail["patterns"] == []
    assert detail["patterns_total"] == 0


def test_symbol_detail_raises_on_payload_failure(cp_store, monkeypatch):
    """Fail-loud contract: store raises; API callers map to 503/empty."""
    store.save_job({"job_id": "cpj_err", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_err", [_hit("AAA")])

    def boom(_raw):
        raise RuntimeError("payload boom")

    monkeypatch.setattr(store, "_payload_dict", boom)
    with pytest.raises(RuntimeError, match="payload boom"):
        store.get_symbol_detail("AAA", "1D")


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


# --- Read-time derived fields (lane13): key_points / trigger / pct / status -

_HS_PIVOTS = [
    {"t": "2026-05-04", "price": 234.4, "kind": "high"},
    {"t": "2026-05-11", "price": 208.03, "kind": "low"},
    {"t": "2026-05-14", "price": 229.0, "kind": "high"},
    {"t": "2026-05-19", "price": 216.19, "kind": "low"},
    {"t": "2026-05-28", "price": 254.2, "kind": "high"},
    {"t": "2026-06-01", "price": 227.41, "kind": "low"},
    {"t": "2026-06-10", "price": 214.8, "kind": "low"},
    {"t": "2026-06-14", "price": 227.0, "kind": "high"},
    {"t": "2026-06-22", "price": 235.5, "kind": "high"},
]


def _derived_hit(**overrides):
    hit = {
        "pattern_id": "consolidation",
        "base_days": 80,
        "trendlines": [
            [{"t": "2026-01-01", "price": 130.0}],
            [{"t": "2026-01-01", "price": 100.0}],
        ],
        "pivots": [],
        "end_price": 115.0,
    }
    hit.update(overrides)
    return hit


def test_query_results_attaches_head_shoulders_key_points(cp_store):
    store.save_job({"job_id": "cpj_kp", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_kp", [
        _hit("AAA", pattern_id="head_shoulders", pattern_name="Head & Shoulders",
             pivots=_HS_PIVOTS, trendlines=[]),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_kp"})

    assert total == 1
    points = items[0]["key_points"]
    by_label = {p["label"]: p for p in points}
    assert by_label["LS"]["price"] == 234.4
    assert by_label["H"]["price"] == 254.2
    assert by_label["RS"]["price"] == 235.5
    assert by_label["N1"]["price"] == 208.03
    assert by_label["N2"]["price"] == 214.8
    # FE tone/kind mapping: shoulders+head bearish highs, necklines neutral lows.
    assert by_label["H"]["tone"] == "bear" and by_label["H"]["kind"] == "high"
    assert by_label["LS"]["tone"] == "bear" and by_label["RS"]["tone"] == "bear"
    assert by_label["N1"]["tone"] == "neutral" and by_label["N1"]["kind"] == "low"
    assert by_label["N2"]["tone"] == "neutral" and by_label["N2"]["kind"] == "low"
    # Time-ordered, exactly as the FE emitted them.
    assert [p["label"] for p in points] == ["LS", "N1", "H", "N2", "RS"]


def test_build_key_points_cup_handle_and_generic_labels():
    cup = store.build_key_points({
        "pattern_id": "cup_handle",
        "pivots": [
            {"t": "2026-01-02", "price": 110, "kind": "high"},
            {"t": "2026-01-10", "price": 90, "kind": "low"},
            {"t": "2026-01-20", "price": 108, "kind": "high"},
            {"t": "2026-01-25", "price": 96, "kind": "low"},
        ],
    })
    assert {p["label"]: p["price"] for p in cup} == {
        "C": 90.0, "R1": 110.0, "R2": 108.0, "H": 96.0,
    }
    generic = store.build_key_points({
        "pattern_id": "falling_wedge",
        "pivots": [
            {"t": "2026-01-02", "price": 120, "kind": "high"},
            {"t": "2026-01-05", "price": 95, "kind": "low"},
            {"t": "2026-01-10", "price": 115, "kind": "high"},
            {"t": "2026-01-15", "price": 90, "kind": "low"},
        ],
    })
    assert [p["label"] for p in generic] == ["H1", "L1", "H2", "L2"]
    assert store.build_key_points({"pattern_id": "head_shoulders", "pivots": []}) == []
    assert store.build_key_points({}) == []


def test_trigger_levels_fall_back_to_pivot_extremes(cp_store):
    store.save_job({"job_id": "cpj_trg", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_trg", [
        _hit("AAA", trendlines=[], pivots=[
            {"t": "2026-01-01", "price": 130, "kind": "high"},
            {"t": "2026-01-02", "price": 120, "kind": "high"},
            {"t": "2026-01-03", "price": 110, "kind": "low"},
            {"t": "2026-01-04", "price": 100, "kind": "low"},
        ]),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_trg"})

    assert total == 1
    # No trendlines: box falls back to pivot extremes (FE triggerLevels port).
    assert items[0]["trigger_upper"] == 130.0
    assert items[0]["trigger_lower"] == 100.0
    # Trendline first-points win when present.
    upper, lower = store.trigger_levels(_derived_hit())
    assert (upper, lower) == (130.0, 100.0)


def test_pct_to_trigger_null_without_last_close_no_end_price_fallback(cp_store):
    # Pure helper: end_price alone must never produce a distance.
    assert store.pct_to_trigger(_derived_hit(last_close=None)) is None
    assert store.pct_to_trigger(_derived_hit()) is None  # no last_close key at all
    assert store.pct_to_trigger(_derived_hit(last_close=115.0)) == pytest.approx(
        ((115.0 - 130.0) / 130.0) * 100.0
    )
    # Store read (pre-enrichment) therefore carries pct/display as None while
    # trigger geometry is already derived.
    store.save_job({"job_id": "cpj_pct", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_pct", [
        _hit("AAA", pattern_id="consolidation", base_days=80, end_price=115.0,
             trendlines=[
                 [{"t": "2026-01-01", "price": 130.0}],
                 [{"t": "2026-01-01", "price": 100.0}],
             ], pivots=[]),
    ])
    items, _, _ = store.query_results({"job_id": "cpj_pct"})
    assert items[0]["trigger_upper"] == 130.0
    assert items[0]["pct_to_trigger"] is None
    assert items[0]["display_status"] is None


@pytest.mark.parametrize(
    "last_close,expected",
    [
        (90.0, "invalid"),     # below the box bottom (100)
        (100.0, "armed"),      # at the lower edge
        (120.0, "armed"),      # inside the box, below the trigger
        (130.0, "breakout"),   # exactly on the trigger
        (136.5, "breakout"),   # exactly +5% is not "extended"
        (140.0, "extended"),   # > +5% above the trigger
    ],
)
def test_display_status_transitions_for_base_hit(last_close, expected):
    dto = store.attach_derived_fields(_derived_hit(last_close=last_close))
    assert dto["display_status"] == expected


@pytest.mark.parametrize(
    "last_close,expected",
    [
        (90.0, None),        # below the box bottom: genuinely dead, suppressed
        (120.0, "armed"),    # intact in-box base: geometry wins over raw failed
        (130.0, "breakout"),
        (140.0, "extended"),
    ],
)
def test_display_status_for_raw_failed_base_follows_box_geometry(last_close, expected):
    # An intact in-box base is not suppressed just because the raw status says
    # failed; only a base that lost its box falls back to the raw FAILED state.
    dto = store.attach_derived_fields(
        _derived_hit(status="failed", last_close=last_close)
    )
    assert dto["display_status"] == expected
    assert dto["pct_to_trigger"] == pytest.approx(
        ((last_close - 130.0) / 130.0) * 100.0
    )
    # Both raw status spellings derive the same geometry for a live base.
    assert store.display_status_for_hit(
        _derived_hit(status="forming", last_close=120.0)
    ) == "armed"
    assert store.display_status_for_hit(
        _derived_hit(status="FAILED", last_close=120.0)
    ) == "armed"


def test_display_status_not_suppressed_for_sensex_in_box_base():
    """SENSEX 1D sat at 84.7% of its box but was labelled failed at 2% under
    the top; an intact in-box base must still show its geometric state."""
    dto = store.attach_derived_fields(
        _derived_hit(
            status="failed",
            last_close=83654.4,
            trendlines=[
                [{"t": "2025-12-15", "price": 85883.5}],
                [{"t": "2025-12-15", "price": 71292.88}],
            ],
        )
    )
    assert dto["trigger_upper"] == 85883.5
    assert dto["trigger_lower"] == 71292.88
    assert dto["display_status"] == "armed"


def test_display_status_none_for_non_base_and_missing_close():
    # Non-base hits never get a setup state, even with a live close.
    wedge = _derived_hit(
        pattern_id="falling_wedge", base_days=None, last_close=120.0,
    )
    assert store.attach_derived_fields(dict(wedge))["display_status"] is None
    # Base hits without a positive enrichment close stay None (no end_price).
    assert store.display_status_for_hit(_derived_hit(last_close=None)) is None
    assert store.display_status_for_hit(_derived_hit(last_close=0.0)) is None
    # base_days>0 also qualifies as a base (FE isBaseHit), not just consolidation.
    rectangle = _derived_hit(pattern_id="rectangle", base_days=45, last_close=120.0)
    assert store.display_status_for_hit(rectangle) == "armed"


def test_symbol_detail_attaches_derived_fields(cp_store):
    store.save_job({"job_id": "cpj_sd_derived", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_sd_derived", [
        _hit("AAA", pattern_id="head_shoulders", pivots=_HS_PIVOTS, trendlines=[]),
    ])

    detail = store.get_symbol_detail("AAA", "1D")

    pattern = detail["patterns"][0]
    assert pattern["key_points"][1]["label"] == "N1"
    assert pattern["trigger_upper"] == 254.2  # pivot fallback: highest high
    assert pattern["pct_to_trigger"] is None
    assert pattern["display_status"] is None


def test_newest_sort_places_null_bars_ago_last(cp_store):
    """NULL bars_ago must not win ``sort=newest`` (SQLite asc puts NULLs first)."""
    store.save_job({"job_id": "cpj_newest_null", "universe": "nifty50", "timeframe": "1D", "status": "completed"})
    store.save_hits("cpj_newest_null", [
        _hit("OLD", bars_ago=50, confidence=99.0),
        _hit("NULLCO", bars_ago=None, confidence=100.0),
        _hit("FRESH", bars_ago=1, confidence=10.0),
        _hit("MID", bars_ago=5, confidence=50.0),
    ])

    items, total, _ = store.query_results({"job_id": "cpj_newest_null", "sort": "newest"})

    assert total == 4
    assert [i["symbol"] for i in items] == ["FRESH", "MID", "OLD", "NULLCO"]
    assert [i["bars_ago"] for i in items] == [1, 5, 50, None]


def test_store_reads_propagate_db_failure_instead_of_empty(cp_store):
    """A broken DB is a 503 upstream, never a fake empty result set."""
    from sqlalchemy import create_engine

    store.set_session_factory(sessionmaker(bind=create_engine("sqlite://")))
    with pytest.raises(Exception):
        store.query_results({})
    with pytest.raises(Exception):
        store.compute_summary({})
    with pytest.raises(Exception):
        store.get_symbol_detail("AAA", "1D")


def test_lookup_activity_stamp_is_monotonic_and_any_status(cp_store):
    store.save_job({"job_id": "cpj_act1", "universe": "nifty50", "timeframe": "1D",
                    "status": "completed", "finished_at": "2026-11-16T09:00:00"})
    store.save_hits("cpj_act1", [_hit("AAA")])

    session = store._new_session()
    try:
        first = store._lookup_activity_stamp(session, "nifty50", "1D", ["AAA"])
    finally:
        session.close()
    assert first[0] is not None and first[1] is not None

    # A still-running job inserting more hits moves the stamp even though no
    # job has completed since the first read.
    store.save_job({"job_id": "cpj_act2", "universe": "nifty50", "timeframe": "1D",
                    "status": "running", "started_at": "2026-11-16T11:00:00"})
    store.save_hits("cpj_act2", [_hit("AAA", pattern_id="rectangle")])

    session = store._new_session()
    try:
        second = store._lookup_activity_stamp(session, "nifty50", "1D", ["AAA"])
    finally:
        session.close()
    assert second[0] > first[0]
    assert second[1] > first[1]
