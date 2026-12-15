"""Live sink follow-up tests: identity dedupe, alerts, EOD outcomes/digest,
status recording/endpoint, and the provisional-WS start/stop seams.

Hermetic: store writes are recording fakes (plus real-store tests on the
in-memory ``test_db_engine`` fixture); the instruments name loader and the
telegram notifier are stubbed off; no network/DB-prod/redis.
"""

from __future__ import annotations

import json
import sys
import types
from datetime import datetime as _dt_real
from types import SimpleNamespace

import pytest

from chart_patterns import config as cp_config

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clean_sink_state(monkeypatch):
    monkeypatch.setenv("CI_MODE", "1")
    monkeypatch.delenv("PATTERN_LIVE_WATCHLIST", raising=False)
    import api_server_fastapi as srv

    srv._pattern_live_reset_sink_state()
    monkeypatch.setattr(srv, "_pattern_live_load_symbol_names", lambda: {})
    return srv


def _install_recording_store(monkeypatch, *, dedupe_error=None, save_job_error=None):
    events: list = []
    jobs: list = []
    batches: list = []
    prunes: list = []
    dedupes: list = []
    updates: list = []

    def save_job(job):
        events.append("save_job")
        if save_job_error is not None:
            raise save_job_error
        jobs.append(dict(job))
        return dict(job)

    def prune(universe, timeframe, keep_job_id=None):
        events.append("prune")
        prunes.append((universe, timeframe, keep_job_id))
        return 0

    def dedupe(job_id, identities):
        events.append("dedupe")
        dedupes.append((job_id, list(identities)))
        if dedupe_error is not None:
            raise dedupe_error
        return 0

    def batch(entries):
        events.append("batch")
        batches.append(entries)
        return sum(len(h) for _jid, h in entries)

    def update_payloads(upds):
        updates.append(dict(upds))
        return len(upds)

    monkeypatch.setattr("chart_patterns.store.save_job", save_job)
    monkeypatch.setattr("chart_patterns.store.delete_hits_for", prune)
    monkeypatch.setattr("chart_patterns.store.delete_hits_by_identity", dedupe)
    monkeypatch.setattr("chart_patterns.store.save_hits_batch", batch)
    monkeypatch.setattr("chart_patterns.store.update_hit_payloads", update_payloads)
    return SimpleNamespace(
        events=events, jobs=jobs, batches=batches, prunes=prunes,
        dedupes=dedupes, updates=updates,
    )


def _hit(sym, **extra):
    return {"symbol": sym, "pattern_id": "bull_flag", **extra}


ALERT_HIT = {
    "symbol": "AAA", "timeframe": "15m", "pattern_id": "bull_flag",
    "status": "confirmed", "confidence": 95.0, "target": 120.0, "stop": 95.0,
    "start_date": "2026-12-15", "direction": "bullish",
}


def _enable_alerts(monkeypatch, *, min_conf=90.0):
    monkeypatch.setattr(
        cp_config, "pattern_live_alerts_enabled", lambda: True, raising=False
    )
    monkeypatch.setattr(
        cp_config, "pattern_live_alert_min_confidence",
        lambda: min_conf, raising=False,
    )


def _stub_telegram(monkeypatch, *, available=True, send_error=None):
    """Stub ``trading.telegram_notifier`` in sys.modules; returns sent texts."""
    sent: list = []
    mod = types.ModuleType("trading.telegram_notifier")
    mod._is_available = lambda: available
    if send_error is not None:
        def fake_send(text, **_kw):
            sent.append(text)
            raise send_error
    else:
        def fake_send(text, **_kw):
            sent.append(text)
    mod.send_alert = fake_send
    monkeypatch.setitem(sys.modules, "trading.telegram_notifier", mod)
    return sent


# --- subtask 2: identity dedupe ---------------------------------------------

def test_saver_dedupes_by_identity_before_batch(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    rec = _install_recording_store(monkeypatch)
    hits = [
        _hit("AAA", timeframe="15m", start_date="2026-12-15"),
        _hit("AAA", timeframe="15m", start_date="2026-12-15"),  # dup identity
        _hit("BBB", timeframe="15m"),  # no start_date -> never dedupes
    ]
    assert srv._pattern_live_save_hits_sync("15m", hits, tmp_path) == 3

    assert rec.events == ["save_job", "prune", "dedupe", "batch"]
    job_id, identities = rec.dedupes[0]
    assert job_id == rec.jobs[0]["job_id"]
    assert identities == [("AAA", "15m", "bull_flag", "2026-12-15")]


def test_saver_dedupe_failure_still_saves(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    rec = _install_recording_store(
        monkeypatch, dedupe_error=RuntimeError("db down")
    )
    hits = [_hit("AAA", timeframe="15m", start_date="2026-12-15")]
    assert srv._pattern_live_save_hits_sync("15m", hits, tmp_path) == 1
    assert rec.events == ["save_job", "prune", "dedupe", "batch"]


@pytest.fixture
def live_store(test_db_engine):
    from sqlalchemy.orm import sessionmaker

    from chart_patterns import store

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


def _save_live_row(job_id, **hit_over):
    from chart_patterns import store

    base = _hit("AAA", timeframe="15m", start_date="2026-12-15", confidence=90.0)
    base.update(hit_over)
    store.save_hits_batch([(job_id, [base])])


def test_delete_hits_by_identity_real_store(live_store):
    from chart_patterns import store
    from db.models.chart_patterns import PatternHit

    store.save_job({
        "job_id": "cpj_live_test", "universe": "live", "timeframe": "15m",
        "status": "completed",
    })
    store.save_hits_batch([("cpj_live_test", [
        _hit("AAA", timeframe="15m", start_date="2026-12-15", confidence=90.0),
        _hit("AAA", timeframe="15m", start_date="2026-12-14", confidence=80.0),
        _hit("BBB", timeframe="15m", confidence=70.0),  # no start_date
    ])])

    deleted = store.delete_hits_by_identity(
        "cpj_live_test",
        [("AAA", "15m", "bull_flag", "2026-12-15"), ("BBB", "15m", "bull_flag", "")],
    )
    assert deleted == 1

    session = live_store()
    try:
        rows = (
            session.query(PatternHit)
            .filter_by(job_id="cpj_live_test")
            .order_by(PatternHit.confidence.desc())
            .all()
        )
        assert [(r.symbol, r.start_date) for r in rows] == [
            ("AAA", "2026-12-14"), ("BBB", None),
        ]
    finally:
        session.close()


def test_update_hit_payloads_merges_real_store(live_store):
    from chart_patterns import store
    from db.models.chart_patterns import PatternHit

    store.save_job({
        "job_id": "cpj_live_test2", "universe": "live", "timeframe": "15m",
        "status": "completed",
    })
    _save_live_row("cpj_live_test2")
    session = live_store()
    try:
        row = session.query(PatternHit).filter_by(job_id="cpj_live_test2").one()
        hit_id = row.id
    finally:
        session.close()

    assert store.update_hit_payloads({hit_id: {"outcome": "target_hit"}}) == 1

    session = live_store()
    try:
        row = session.query(PatternHit).filter_by(id=hit_id).one()
        payload = json.loads(row.payload_json)
    finally:
        session.close()
    assert payload["outcome"] == "target_hit"
    assert "trendlines" in payload  # existing keys preserved
    assert payload["provisional"] is False


def test_query_live_hit_rows_real_store(live_store):
    from chart_patterns import store

    store.save_job({
        "job_id": "cpj_live_rows", "universe": "live", "timeframe": "15m",
        "status": "completed",
    })
    store.save_job({
        "job_id": "cpj_scan_rows", "universe": "nifty500", "timeframe": "15m",
        "status": "completed",
    })
    _save_live_row("cpj_live_rows")
    _save_live_row("cpj_scan_rows", symbol="ZZZ")

    rows = store.query_live_hit_rows()
    assert [(r["symbol"], r["timeframe"]) for r in rows] == [("AAA", "15m")]
    assert rows[0]["start_date"] == "2026-12-15"
    assert rows[0]["created_at"]


# --- subtask 3 (addendum): alerts ---------------------------------------------

def test_alerts_written_and_delivered_once_across_polls(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    _enable_alerts(monkeypatch)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA")
    sent = _stub_telegram(monkeypatch)

    recs1 = srv._pattern_live_maybe_alert([dict(ALERT_HIT)], tmp_path)
    assert len(recs1) == 1
    recs2 = srv._pattern_live_maybe_alert([dict(ALERT_HIT)], tmp_path)
    assert recs2 == []  # deduped across polls (add-before-send seen set)

    files = list(tmp_path.glob("alerts-*.jsonl"))
    assert len(files) == 1
    lines = files[0].read_text().splitlines()
    assert len(lines) == 1
    row = json.loads(lines[0])
    assert row["symbol"] == "AAA" and row["tf"] == "15m"
    assert row["pattern"] == "bull_flag" and row["status"] == "confirmed"
    assert row["confidence"] == 95.0
    assert row["target"] == 120.0 and row["stop"] == 95.0
    assert len(sent) == 1 and "AAA" in sent[0]


def test_alerts_gates_status_confidence_watchlist(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    _enable_alerts(monkeypatch, min_conf=90.0)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA,BBB,CCC,DDD")
    sent = _stub_telegram(monkeypatch)

    hits = [
        {**ALERT_HIT, "symbol": "AAA"},  # qualifies
        {**ALERT_HIT, "symbol": "BBB", "status": "Confirmed"},  # case-insensitive
        {**ALERT_HIT, "symbol": "CCC", "status": "forming"},
        {**ALERT_HIT, "symbol": "DDD", "confidence": 50.0},
        {**ALERT_HIT, "symbol": "EEE"},  # not watchlisted
    ]
    recs = srv._pattern_live_maybe_alert(hits, tmp_path)
    assert [r["symbol"] for r in recs] == ["AAA", "BBB"]
    assert len(sent) == 2


def test_alerts_disabled_by_default_without_accessor(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    monkeypatch.delattr(cp_config, "pattern_live_alerts_enabled", raising=False)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA")
    sent = _stub_telegram(monkeypatch)

    assert srv._pattern_live_maybe_alert([dict(ALERT_HIT)], tmp_path) == []
    assert list(tmp_path.glob("alerts-*.jsonl")) == []
    assert sent == []


def test_alerts_jsonl_written_when_telegram_unavailable_or_raises(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    _enable_alerts(monkeypatch)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA")

    sent = _stub_telegram(monkeypatch, available=False)
    recs = srv._pattern_live_maybe_alert([dict(ALERT_HIT)], tmp_path)
    assert len(recs) == 1  # audit JSONL regardless of telegram availability
    assert sent == []

    sent2 = _stub_telegram(monkeypatch, send_error=RuntimeError("telegram down"))
    hit2 = {**ALERT_HIT, "start_date": "2026-12-16"}  # new identity
    recs2 = srv._pattern_live_maybe_alert([hit2], tmp_path)
    assert len(recs2) == 1  # send raising never breaks the alert path
    assert len(sent2) == 1  # attempted (stub records before raising)

    files = list(tmp_path.glob("alerts-*.jsonl"))
    lines = [json.loads(line) for line in files[0].read_text().splitlines()]
    assert [r["start_date"] if "start_date" in r else r["symbol"] for r in lines] == ["AAA", "AAA"]
    assert len(lines) == 2


def test_alert_text_sanitizes_markdown_metachars(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    _enable_alerts(monkeypatch)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AA_A")
    sent = _stub_telegram(monkeypatch)

    hit = {
        **ALERT_HIT, "symbol": "AA_A", "pattern_name": "bull_*flag[x]`",
    }
    recs = srv._pattern_live_maybe_alert([hit], tmp_path)
    assert len(recs) == 1
    assert recs[0]["pattern"] == "bull_flag"  # JSONL audit keeps raw identity
    assert len(sent) == 1
    text = sent[0]
    # Interpolated segments are stripped (the [PatternsLive] template prefix
    # is ours, not interpolated data).
    assert "_" not in text and "*" not in text and "`" not in text
    assert "bullflagx" in text  # pattern_name with _ * [ ] ` stripped
    assert "AAA" in text  # AA_A with metachars stripped


def test_saver_does_not_alert(monkeypatch, tmp_path):
    """Alerts are loop-driven from a pre-flush snapshot; the saver itself
    (and thus the finally-flush) never alerts."""
    import api_server_fastapi as srv

    _install_recording_store(monkeypatch)
    _enable_alerts(monkeypatch)
    monkeypatch.setenv("PATTERN_LIVE_WATCHLIST", "AAA")
    sent = _stub_telegram(monkeypatch)

    assert srv._pattern_live_save_hits_sync("15m", [dict(ALERT_HIT)], tmp_path) == 1
    assert list(tmp_path.glob("alerts-*.jsonl")) == []
    assert sent == []


# --- subtask 1: status recording + endpoint -----------------------------------

def test_record_status_calls_fn_and_swallows():
    import api_server_fastapi as srv

    calls: list = []

    def fake(stats, seeded_done_count, total_symbols, pool_workers, enabled=True):
        calls.append((stats, seeded_done_count, total_symbols, pool_workers, enabled))

    mod = SimpleNamespace(record_poll_stats=fake)
    srv._pattern_live_record_status(
        mod, {"appended": 1, "duration_s": 0.5}, seeded_done_count=3,
        total_symbols=10, pool_workers=2, enabled=True,
    )
    assert calls == [({"appended": 1, "duration_s": 0.5}, 3, 10, 2, True)]

    srv._pattern_live_record_status(
        SimpleNamespace(), {}, seeded_done_count=0, total_symbols=0,
        pool_workers=0, enabled=False,
    )  # missing fn: silent no-op

    def boom(*_a, **_k):
        raise RuntimeError("boom")

    srv._pattern_live_record_status(
        SimpleNamespace(record_poll_stats=boom), {}, seeded_done_count=0,
        total_symbols=0, pool_workers=0, enabled=True,
    )  # raising fn: swallowed


async def test_live_status_endpoint(monkeypatch):
    from api.chart_patterns import get_live_status

    # Patch the attribute on the real (already-imported) module: the endpoint's
    # ``from chart_patterns import live`` resolves the package attribute.
    monkeypatch.setattr(
        "chart_patterns.live.live_status_snapshot",
        lambda: {"seeded_done": 3, "enabled": True},
        raising=False,
    )
    resp = await get_live_status()
    assert json.loads(resp.body) == {"seeded_done": 3, "enabled": True}

    monkeypatch.delattr("chart_patterns.live.live_status_snapshot", raising=False)
    resp = await get_live_status()
    assert json.loads(resp.body) == {}


# --- subtask 4 (addendum 2): EOD outcomes + digest -----------------------------

class _FakeRing:
    def __init__(self, frame):
        self._frame = frame
        self.calls: list = []

    def frame(self, symbol, tf):
        self.calls.append((symbol, tf))
        return self._frame


def _bars_frame(times):
    import pandas as pd

    return pd.DataFrame(
        {"open": [1.0] * len(times), "high": [2.0] * len(times),
         "low": [0.5] * len(times), "close": [1.5] * len(times),
         "volume": [10.0] * len(times)},
        index=pd.DatetimeIndex(times, tz="UTC"),
    )


def test_eod_outcomes_identity_anchor_levels_and_digest(monkeypatch, tmp_path, capsys):
    """Latest row supplies levels; anchor is FIRST-SEEN created_at, so bars
    between the first and latest re-detection are graded too."""
    import api_server_fastapi as srv
    import config as app_config
    import pandas as pd

    # Fixed IST clock: the sync pass filters rows to "today" by its own
    # `datetime.now(IST)`, so an unpinned test races the IST-midnight roll.
    now = _dt_real(2026, 12, 15, 15, 35, tzinfo=app_config.IST)

    class FakeDateTime:
        @classmethod
        def now(cls, tz=None):
            return cls.fixed

    FakeDateTime.fixed = now
    monkeypatch.setattr(srv, "datetime", FakeDateTime)
    t_first = now - pd.Timedelta(minutes=30)
    t_latest = now - pd.Timedelta(minutes=5)
    rows = [
        {  # same identity, first seen (anchor), older levels
            "id": 1, "symbol": "AAA", "timeframe": "15m",
            "pattern_id": "bull_flag", "start_date": "2026-12-15",
            "status": "confirmed", "confidence": 80.0, "direction": "bullish",
            "end_price": 100.0, "target": 110.0, "stop": 95.0,
            "created_at": t_first.isoformat(),
        },
        {  # same identity, latest row -> levels + confidence from here
            "id": 2, "symbol": "AAA", "timeframe": "15m",
            "pattern_id": "bull_flag", "start_date": "2026-12-15",
            "status": "confirmed", "confidence": 95.0, "direction": "bullish",
            "end_price": 102.0, "target": 115.0, "stop": 96.0,
            "created_at": t_latest.isoformat(),
        },
        {
            "id": 3, "symbol": "BBB", "timeframe": "1D",
            "pattern_id": "double_top", "start_date": "2026-12-10",
            "status": "forming", "confidence": 60.0, "direction": "bearish",
            "end_price": 50.0, "target": 45.0, "stop": 55.0,
            "created_at": (now - pd.Timedelta(minutes=10)).isoformat(),
        },
    ]
    # Bars at -20m (after anchor, before latest) and -1m: grading from the
    # latest created_at would see only one bar; first-seen anchor sees both.
    frame = _bars_frame([now - pd.Timedelta(minutes=20), now - pd.Timedelta(minutes=1)])
    monkeypatch.setattr(
        "chart_patterns.store.query_live_hit_rows", lambda: rows
    )
    updates: list = []
    monkeypatch.setattr(
        "chart_patterns.store.update_hit_payloads",
        lambda upds: updates.append(dict(upds)) or len(upds),
    )
    graded: list = []

    def grader(hit, bars):
        graded.append((hit["id"], hit.get("target"), len(bars)))
        if hit["symbol"] == "AAA":
            return {"outcome": "target_hit", "mfe_pct": 4.2}
        return {"outcome": "invalid_levels"}

    live_mod = SimpleNamespace(grade_hit_outcome=grader)
    digest = srv._pattern_live_run_eod_outcomes_sync(
        live_mod, _FakeRing(frame), log_dir=tmp_path
    )

    today = now.strftime("%Y%m%d")
    # AAA: latest levels (id 2, target 115) + both bars after first-seen
    # anchor (-30m). BBB: anchor -10m excludes the -20m bar -> 1 bar.
    assert graded == [(2, 115.0, 2), (3, 45.0, 1)]
    assert digest["date"] == today
    assert digest["total_hits"] == 2  # distinct identities, not rows
    assert digest["distinct_symbols"] == 2
    assert digest["by_pattern"] == {"bull_flag": 1, "double_top": 1}
    assert digest["by_outcome"] == {"target_hit": 1, "invalid_levels": 1}
    assert digest["top_confirmed"][0]["symbol"] == "AAA"
    assert digest["top_confirmed"][0]["confidence"] == 95.0
    assert digest["top_confirmed"][0]["outcome"] == "target_hit"
    assert updates == [{2: {"outcome": "target_hit", "mfe_pct": 4.2},
                        3: {"outcome": "invalid_levels"}}]
    written = json.loads((tmp_path / f"digest-{today}.json").read_text())
    assert written == digest
    assert "[PatternsLive] digest" in capsys.readouterr().out


def test_eod_outcomes_fetch_fallback_when_ring_empty(monkeypatch, tmp_path):
    """No ring bars after the anchor -> full-day 1m fetch_candles fallback."""
    import api_server_fastapi as srv
    import config as app_config
    import pandas as pd

    # Fixed IST clock (see the identity-anchor test): pin both sides so the
    # "today" filter in the sync pass cannot roll past IST midnight.
    now = _dt_real(2026, 12, 15, 15, 35, tzinfo=app_config.IST)

    class FakeDateTime:
        @classmethod
        def now(cls, tz=None):
            return cls.fixed

    FakeDateTime.fixed = now
    monkeypatch.setattr(srv, "datetime", FakeDateTime)
    rows = [{
        "id": 9, "symbol": "CCC", "timeframe": "15m",
        "pattern_id": "bull_flag", "start_date": "2026-12-15",
        "status": "confirmed", "confidence": 92.0, "direction": "bullish",
        "end_price": 10.0, "target": 11.0, "stop": 9.0,
        "created_at": (now - pd.Timedelta(minutes=30)).isoformat(),
    }]
    monkeypatch.setattr("chart_patterns.store.query_live_hit_rows", lambda: rows)
    monkeypatch.setattr(
        "chart_patterns.store.update_hit_payloads", lambda upds: len(upds)
    )
    fetch_calls: list = []
    fetched_frame = _bars_frame([now - pd.Timedelta(minutes=10)])

    def fake_fetch(symbol, tf, from_date, to_date, **_kw):
        fetch_calls.append((symbol, tf, from_date, to_date))
        return fetched_frame

    monkeypatch.setattr("market_data.market_data.fetch_candles", fake_fetch)
    graded: list = []

    def grader(hit, bars):
        graded.append(len(bars))
        return {"outcome": "neither"}

    empty = _bars_frame([now - pd.Timedelta(hours=3)])  # before anchor only
    digest = srv._pattern_live_run_eod_outcomes_sync(
        SimpleNamespace(grade_hit_outcome=grader), _FakeRing(empty),
        log_dir=tmp_path,
    )
    assert fetch_calls == [("CCC", 1, now.strftime("%Y-%m-%d"), now.strftime("%Y-%m-%d"))]
    assert graded == [1]  # fetched bar after anchor reaches the grader
    assert digest["by_outcome"] == {"neither": 1}


def test_eod_outcomes_missing_grader_returns_none(monkeypatch, tmp_path):
    import api_server_fastapi as srv

    assert srv._pattern_live_run_eod_outcomes_sync(
        SimpleNamespace(), _FakeRing(None), log_dir=tmp_path
    ) is None
    assert list(tmp_path.glob("digest-*.json")) == []


async def test_maybe_eod_outcomes_due_once_per_day(monkeypatch, tmp_path):
    import api_server_fastapi as srv
    import config as app_config

    class FakeDateTime:
        fixed = None

        @classmethod
        def now(cls, tz=None):
            return cls.fixed

    monkeypatch.setattr(srv, "datetime", FakeDateTime)
    calls: list = []

    def fake_sync(live_mod, ring_store, *, log_dir):
        calls.append(1)
        return {"date": "20261214"}

    monkeypatch.setattr(srv, "_pattern_live_run_eod_outcomes_sync", fake_sync)
    live_mod = SimpleNamespace(grade_hit_outcome=lambda item, bars: {})
    state: dict = {"last_date": None}

    FakeDateTime.fixed = _dt_real(2026, 12, 14, 15, 30, tzinfo=app_config.IST)
    assert await srv._pattern_live_maybe_run_eod_outcomes(
        live_mod, object(), log_dir=tmp_path, state=state
    ) is False
    assert calls == []

    FakeDateTime.fixed = _dt_real(2026, 12, 14, 15, 31, tzinfo=app_config.IST)
    assert await srv._pattern_live_maybe_run_eod_outcomes(
        live_mod, object(), log_dir=tmp_path, state=state
    ) is True
    assert state["last_date"] == "20261214"
    assert len(calls) == 1

    assert await srv._pattern_live_maybe_run_eod_outcomes(
        live_mod, object(), log_dir=tmp_path, state=state
    ) is False
    assert len(calls) == 1  # once per day


# --- subtask 5: provisional WS helpers ------------------------------------------

def test_ws_start_stop_helpers(monkeypatch):
    import api_server_fastapi as srv

    def sink(hits):
        return None

    # Disabled by default (accessor absent -> fallback off): no factory call.
    monkeypatch.delattr(
        cp_config, "pattern_live_ws_provisional_enabled", raising=False
    )
    assert srv._pattern_live_start_ws({"AAA": "T0"}, object(), sink) is None

    monkeypatch.setattr(
        cp_config, "pattern_live_ws_provisional_enabled", lambda: True,
        raising=False,
    )
    seen: dict = {}

    class Handle:
        def __init__(self):
            self.stopped = False

        def stop(self):
            self.stopped = True

    handle = Handle()

    def factory(tiers, store, sink=None, enabled=False):
        seen.update(tiers=tiers, store=store, sink=sink, enabled=enabled)
        return handle

    ws_mod = types.ModuleType("chart_patterns.live_ws")
    ws_mod.live_ws_factory = factory
    monkeypatch.setitem(sys.modules, "chart_patterns.live_ws", ws_mod)

    ring = object()
    got = srv._pattern_live_start_ws({"AAA": "T0"}, ring, sink)
    assert got is handle
    assert seen == {
        "tiers": {"AAA": "T0"}, "store": ring, "sink": sink, "enabled": True,
    }
    srv._pattern_live_stop_ws(handle)
    assert handle.stopped is True

    def boom(*_a, **_k):
        raise RuntimeError("ws down")

    ws_mod.live_ws_factory = boom
    assert srv._pattern_live_start_ws({}, None, sink) is None
