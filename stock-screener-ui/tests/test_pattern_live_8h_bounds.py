"""End-to-end bound check for an 8-hour live session (fast-forwarded, no sleeps).

Simulates 8h x ~40 hits/min across several symbols/timeframes, with repeats
inside the dedupe window and graded/ungraded mixes, flushing every 10 minutes
through the real live sink (``_pattern_live_save_hits_sync`` -> store
save/prune) and through the real size-bounded JSONL fallback during a forced
DB-failure segment. Hermetic: in-memory SQLite, no network/redis.

At the end it asserts the daily row cap, the JSONL rotation bound, accurate
job totals, and that ungraded rows are only pruned after graded ones (and
oldest-first) -- the documented pruning policy.
"""

from __future__ import annotations

import pytest

from chart_patterns import store
from db.models.chart_patterns import PatternComputeJob, PatternHit

pytestmark = pytest.mark.unit

_TFS = ("15m", "1h", "1D", "5m")
_SYMBOLS = tuple(f"SYM{i:02d}" for i in range(20))
_PATTERNS = tuple(f"p{i}" for i in range(5))
_DIRECTIONS = ("bullish", "bearish")
_MINUTES = 8 * 60
_HITS_PER_MIN = 40
_BATCH_MINUTES = 10
_CAP = 500
_DEDUPE_SEC = 600
_JSONL_CAP = 8192
_FAIL_FROM, _FAIL_TO = 120, 160  # 40 minutes of "DB down" inside the session


@pytest.fixture
def live_store(test_db_engine):
    from sqlalchemy.orm import sessionmaker

    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    try:
        yield factory
    finally:
        store.reset_session_factory()


@pytest.fixture(autouse=True)
def _clean_sink_state(monkeypatch):
    monkeypatch.setenv("CI_MODE", "1")
    import api_server_fastapi as srv

    srv._pattern_live_reset_sink_state()
    monkeypatch.setattr(srv, "_pattern_live_load_symbol_names", lambda: {})
    return srv


def _key(minute: int, index: int) -> tuple[str, str, str, str]:
    """Deterministic identity for the ``index//2``-th pair of ``minute``.

    Strides cover the full 20*4*5*2 = 800 identity space before cycling, so the
    session keeps producing distinct keys instead of collapsing onto a few.
    """
    n = minute * 10 + index // 2
    return (
        _SYMBOLS[n % len(_SYMBOLS)],
        _TFS[(n // 20) % len(_TFS)],
        _PATTERNS[(n // 80) % len(_PATTERNS)],
        _DIRECTIONS[(n // 400) % len(_DIRECTIONS)],
    )


def _minute_hits(minute: int) -> list[dict]:
    out = []
    for index in range(_HITS_PER_MIN):
        # Even index: repeat a key seen in the last 9 minutes (dedupe window).
        # Odd index: a genuinely new key.
        source = minute - 1 - (index // 2) % 9 if index % 2 == 0 and minute >= 9 else minute
        symbol, tf, pattern_id, direction = _key(source, index)
        out.append(
            {
                "symbol": symbol,
                "timeframe": tf,
                "pattern_id": pattern_id,
                "direction": direction,
                "status": "confirmed",
                "confidence": 50 + index % 50,
            }
        )
    return out


def _rows_by_id(factory) -> list[tuple[int, str]]:
    """``(id, uuid)`` oldest-first: SQLite reuses deleted ids, uuids never."""
    session = factory()
    try:
        return list(
            session.query(PatternHit.id, PatternHit.uuid)
            .order_by(PatternHit.id.asc())
            .all()
        )
    finally:
        session.close()


def _grade_newest(factory, graded_uuids: set[str], count: int = 10) -> None:
    session = factory()
    try:
        rows = (
            session.query(PatternHit.id, PatternHit.uuid)
            .order_by(PatternHit.id.desc())
            .limit(count)
            .all()
        )
    finally:
        session.close()
    fresh = [(row_id, uid) for row_id, uid in rows if uid not in graded_uuids]
    if fresh:
        store.update_hit_payloads(
            {row_id: {"outcome": "target_hit"} for row_id, _uid in fresh}
        )
        graded_uuids.update(uid for _row_id, uid in fresh)


def test_eight_hour_live_session_stays_bounded(live_store, monkeypatch, tmp_path):
    import api_server_fastapi as srv

    monkeypatch.setenv(store.LIVE_HIT_DEDUPE_ENV, str(_DEDUPE_SEC))
    monkeypatch.setenv(store.LIVE_HIT_DAILY_CAP_ENV, str(_CAP))
    monkeypatch.setattr(srv, "_PATTERN_LIVE_JSONL_MAX_BYTES", _JSONL_CAP)

    real_save_job = store.save_job
    fail = {"on": False}

    def flaky_save_job(job):
        if fail["on"]:
            raise RuntimeError("db down")
        return real_save_job(job)

    monkeypatch.setattr(store, "save_job", flaky_save_job)

    graded_uuids: set[str] = set()
    previous_uuids: set[str] = set()
    arrival: dict[str, int] = {}  # uuid -> arrival order (ids get reused)
    for batch_start in range(0, _MINUTES, _BATCH_MINUTES):
        by_tf: dict[str, list[dict]] = {}
        for minute in range(batch_start, batch_start + _BATCH_MINUTES):
            for hit in _minute_hits(minute):
                by_tf.setdefault(hit["timeframe"], []).append(hit)
        fail["on"] = _FAIL_FROM <= batch_start < _FAIL_TO

        for tf, hits in by_tf.items():
            saved = srv._pattern_live_save_hits_sync(tf, hits, tmp_path)
            if fail["on"]:
                assert saved == 0  # fallback path, never raises

        current_rows = _rows_by_id(live_store)
        current_uuids = {uid for _row_id, uid in current_rows}
        for _row_id, uid in current_rows:
            if uid not in arrival:
                arrival[uid] = len(arrival)
        vanished_ungraded = (previous_uuids - current_uuids) - graded_uuids
        if vanished_ungraded:
            # Policy: ungraded rows are pruned only after every graded row.
            assert not (current_uuids & graded_uuids), (
                f"ungraded pruned while graded rows remained: {sorted(vanished_ungraded)}"
            )
            ungraded_left = current_uuids - graded_uuids
            if ungraded_left:
                # ... and oldest-first: every pruned ungraded row arrived before
                # every kept ungraded row.
                assert max(arrival[uid] for uid in vanished_ungraded) < min(
                    arrival[uid] for uid in ungraded_left
                )
        previous_uuids = current_uuids
        if not fail["on"] and batch_start % 10 == 0:
            _grade_newest(live_store, graded_uuids)  # for the next batch

    session = live_store()
    try:
        rows = session.query(
            PatternHit.id, PatternHit.job_id, PatternHit.symbol,
            PatternHit.timeframe, PatternHit.pattern_id, PatternHit.direction,
        ).all()
        jobs = session.query(PatternComputeJob).all()
        job_state = [(job.id, job.total, job.done) for job in jobs]
    finally:
        session.close()

    # 1. Daily cap holds across every timeframe.
    assert len(rows) <= _CAP
    # 2. JSONL fallback stayed inside the rotation bound.
    segments = list(tmp_path.glob("hits-*.jsonl*"))
    assert segments, "forced DB failure must have written the fallback"
    bound = (srv._PATTERN_LIVE_JSONL_BACKUPS + 1) * _JSONL_CAP
    assert sum(path.stat().st_size for path in segments) <= bound
    assert all(path.stat().st_size <= _JSONL_CAP for path in segments)
    # 3. Job totals are exactly the remaining rows' distinct symbols.
    for job_id, total, done in job_state:
        distinct = len({row.symbol for row in rows if row.job_id == job_id})
        assert (total, done) == (distinct, distinct), job_id
    # 4. Distinct ungraded keys from the newest batch are still stored.
    stored_keys = {
        (row.symbol, row.timeframe, row.pattern_id, row.direction or "")
        for row in rows
    }
    newest_keys = {
        _key(minute, index)
        for minute in range(_MINUTES - _BATCH_MINUTES, _MINUTES)
        for index in range(_HITS_PER_MIN)
        if index % 2 == 1  # new keys: never deduped away
    }
    assert newest_keys <= stored_keys
