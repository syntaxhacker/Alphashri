"""52W batch persistence: change-only updates on LevelBook, bounded commits."""

import sys
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from db.models.level_book import StockLevelBook
from scripts import compute_52w_ranges_upstox as batch
from trading.week52 import upsert as week52_upsert

pytestmark = pytest.mark.unit


@pytest.fixture
def batch_session(tmp_path, monkeypatch):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'batch.db'}",
        connect_args={"check_same_thread": False},
    )
    StockLevelBook.__table__.create(bind=engine)
    Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    monkeypatch.setattr(batch, "SessionLocal", Session)
    yield Session
    engine.dispose()


def _seed(Session, rows):
    session = Session()
    try:
        for row in rows:
            data = {"timeframe": "1D", "as_of": "2026-12-01"}
            data.update(row)
            session.add(StockLevelBook(**data))
        session.commit()
    finally:
        session.close()


def _load(Session, symbol):
    session = Session()
    try:
        return session.get(StockLevelBook, (symbol, "1D"))
    finally:
        session.close()


class TestChangeOnlyWrites:
    def test_unchanged_rows_keep_their_timestamp(self, batch_session):
        old = datetime(2026, 1, 2, 9, 15)
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                    "days_ago_52w": 3,
                    "updated_at": old,
                },
                {
                    "symbol": "BBB",
                    "high_52w": 200.0,
                    "low_52w": 100.0,
                    "close_52w": 150.0,
                    "days_ago_52w": 5,
                    "updated_at": old,
                },
            ],
        )

        added, updated = batch.persist_ranges(
            {
                "AAA": {"high": 100.0, "low": 50.0, "close": 75.0, "days_ago": 3},
                "BBB": {"high": 200.0, "low": 100.0, "close": 151.0, "days_ago": 5},
                "CCC": {"high": 10.0, "low": 5.0, "close": 7.0, "days_ago": 1},
            },
            redis=False,
        )

        # The helper reports updated rows in the old "added" slot; no inserts.
        assert (added, updated) == (1, 0)
        assert _load(batch_session, "AAA").updated_at == old
        bbb = _load(batch_session, "BBB")
        assert bbb.close_52w == 151.0
        assert bbb.updated_at > old
        assert _load(batch_session, "CCC") is None

    def test_days_ago_change_is_a_change(self, batch_session):
        old = datetime(2026, 1, 2, 9, 15)
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                    "days_ago_52w": 3,
                    "updated_at": old,
                }
            ],
        )

        added, updated = batch.persist_ranges(
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0, "days_ago": 4}},
            redis=False,
        )

        assert (added, updated) == (1, 0)
        assert _load(batch_session, "AAA").days_ago_52w == 4

    def test_identical_recompute_writes_nothing(self, batch_session):
        old = datetime(2026, 1, 2, 9, 15)
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                    "days_ago_52w": None,
                    "updated_at": old,
                }
            ],
        )

        assert batch.persist_ranges(
            {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0}}, redis=False
        ) == (0, 0)
        assert _load(batch_session, "AAA").updated_at == old

    def test_empty_payload_does_not_open_a_session(self, monkeypatch):
        monkeypatch.setattr(batch, "SessionLocal", MagicMock(side_effect=AssertionError))
        assert batch.persist_ranges({}, redis=False) == (0, 0)

    def test_persist_ranges_delegates_to_shared_helper(self, batch_session, monkeypatch):
        data = {"AAA": {"high": 10.0, "low": 5.0, "close": 7.0}}
        calls = []

        def fake_upsert(factory, symbols, **kwargs):
            calls.append((factory, symbols, kwargs))
            return 2, 3

        monkeypatch.setattr(batch, "upsert_52w_ranges", fake_upsert)
        assert batch.persist_ranges(data, redis=True) == (2, 3)
        assert calls == [(batch_session, data, {"as_of": None})]


class TestSharedUpsertHelper:
    def test_empty_symbols_do_not_open_a_session(self):
        factory = MagicMock(side_effect=AssertionError)
        assert week52_upsert.upsert_52w_ranges(factory, {}) == (0, 0)
        factory.assert_not_called()

    def test_rollback_and_close_on_query_failure(self):
        session = MagicMock()
        session.query.side_effect = RuntimeError("boom")
        factory = MagicMock(return_value=session)

        with pytest.raises(RuntimeError, match="boom"):
            week52_upsert.upsert_52w_ranges(
                factory, {"AAA": {"high": 10.0, "low": 5.0, "close": 7.0}}
            )

        session.rollback.assert_called_once_with()
        session.close.assert_called_once_with()

    def test_change_only_write_and_chunked_commits(self, batch_session):
        old = datetime(2026, 1, 2, 9, 15)
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                    "days_ago_52w": 3,
                    "updated_at": old,
                },
                {
                    "symbol": "BBB",
                    "high_52w": 20.0,
                    "low_52w": 10.0,
                    "close_52w": 15.0,
                    "days_ago_52w": 2,
                    "updated_at": old,
                },
            ],
        )
        data = {
            "AAA": {"high": 100.0, "low": 50.0, "close": 75.0, "days_ago": 3},
            "BBB": {"high": 20.0, "low": 10.0, "close": 16.0, "days_ago": 2},
            "CCC": {"high": 30.0, "low": 15.0, "close": 22.0, "days_ago": 1},
            "DDD": {"high": 40.0, "low": 20.0, "close": 30.0, "days_ago": None},
        }

        assert week52_upsert.upsert_52w_ranges(batch_session, data, chunk_size=2) == (1, 0)
        assert _load(batch_session, "AAA").updated_at == old
        assert _load(batch_session, "BBB").close_52w == 16.0
        assert _load(batch_session, "CCC") is None
        assert _load(batch_session, "DDD") is None
        assert week52_upsert.upsert_52w_ranges(batch_session, data, chunk_size=2) == (0, 0)


class TestChunkedFlush:
    def test_flush_pending_is_a_noop_when_empty(self, monkeypatch):
        persist = MagicMock()
        monkeypatch.setattr(batch, "persist_ranges", persist)
        assert batch.flush_pending({}) == (0, 0)
        persist.assert_not_called()

    def test_queue_flushes_at_the_configured_boundary(self, monkeypatch):
        chunks = []

        def fake_persist(data, redis, **_kwargs):
            chunks.append(len(data))
            return len(data), 0

        monkeypatch.setattr(batch, "persist_ranges", fake_persist)

        pending = {}
        added = 0
        for i in range(1200):
            a, _ = batch.queue_range(pending, f"S{i}", {"high": float(i)})
            added += a
        added += batch.flush_pending(pending)[0]

        assert chunks == [500, 500, 200]
        assert added == 1200
        assert pending == {}

    def test_remainder_is_not_flushed_twice(self, monkeypatch):
        calls = []
        monkeypatch.setattr(
            batch, "persist_ranges", lambda data, redis, **_: (calls.append(len(data)) or 0, 0)
        )

        pending = {}
        for i in range(600):
            batch.queue_range(
                pending, f"S{i}", {"high": float(i)},
                flush_every=batch.DB_FLUSH_EVERY,
            )
        batch.flush_pending(pending)

        assert calls == [500, 100]
        assert batch.flush_pending(pending) == (0, 0)
        assert calls == [500, 100]

    def test_default_chunk_size_is_bounded(self):
        assert batch.DB_FLUSH_EVERY == 500


class TestStalePayloadGuard:
    """A ranges payload older than the row's LevelBook snapshot must not
    roll the 52W columns back (GLENMARK: a 2026-11-27 legacy ranges asset
    overwrote the 2026-12-07 levels row's high_52w 2956.4 with 2737.0)."""

    def test_stale_payload_does_not_touch_newer_row(self, batch_session):
        old = datetime(2026, 12, 7, 22, 58)
        _seed(
            batch_session,
            [
                {
                    "symbol": "GLENMARK",
                    "as_of": "2026-12-07",
                    "high_52w": 2956.4,
                    "low_52w": 1842.0,
                    "close_52w": 3015.6,
                    "days_ago_52w": 0,
                    "updated_at": old,
                }
            ],
        )

        stale = {"GLENMARK": {"high": 2745.0, "low": 1825.1, "close": 2740.2, "days_ago": 0}}
        assert week52_upsert.upsert_52w_ranges(batch_session, stale, as_of="2026-11-27") == (0, 0)

        row = _load(batch_session, "GLENMARK")
        assert (row.high_52w, row.low_52w, row.close_52w) == (2956.4, 1842.0, 3015.6)
        assert row.updated_at == old

    def test_same_as_of_payload_still_applies(self, batch_session):
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "as_of": "2026-12-07",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                }
            ],
        )
        data = {"AAA": {"high": 110.0, "low": 50.0, "close": 80.0}}
        assert week52_upsert.upsert_52w_ranges(batch_session, data, as_of="2026-12-07") == (1, 0)
        assert _load(batch_session, "AAA").high_52w == 110.0

    def test_newer_payload_applies_to_older_row(self, batch_session):
        _seed(
            batch_session,
            [
                {
                    "symbol": "AAA",
                    "as_of": "2026-12-01",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                }
            ],
        )
        data = {"AAA": {"high": 110.0, "low": 50.0, "close": 80.0}}
        assert week52_upsert.upsert_52w_ranges(batch_session, data, as_of="2026-12-07") == (1, 0)
        assert _load(batch_session, "AAA").close_52w == 80.0


class TestPayloadValidation:
    """The write boundary re-checks the invariants the compute guarantees."""

    def _seed_one(self, Session):
        _seed(
            Session,
            [
                {
                    "symbol": "AAA",
                    "as_of": "2026-12-07",
                    "high_52w": 100.0,
                    "low_52w": 50.0,
                    "close_52w": 75.0,
                }
            ],
        )

    def test_session_mismatch_is_rejected(self, batch_session):
        self._seed_one(batch_session)

        with pytest.raises(ValueError, match="session 2026-12-04"):
            week52_upsert.upsert_52w_ranges(
                batch_session,
                {
                    "AAA": {
                        "high": 100.0,
                        "low": 50.0,
                        "close": 75.0,
                        "session": "2026-12-04",
                    }
                },
                as_of="2026-12-07",
            )

        assert _load(batch_session, "AAA").high_52w == 100.0

    def test_matching_session_applies(self, batch_session):
        self._seed_one(batch_session)

        assert (
            week52_upsert.upsert_52w_ranges(
                batch_session,
                {
                    "AAA": {
                        "high": 101.0,
                        "low": 50.0,
                        "close": 76.0,
                        "session": "2026-12-07",
                    }
                },
                as_of="2026-12-07",
            )
            == (1, 0)
        )
        assert _load(batch_session, "AAA").high_52w == 101.0

    @pytest.mark.parametrize(
        "entry, message",
        [
            ({"high": 70.0, "low": 50.0, "close": 80.0}, "high_52w"),
            ({"high": 100.0, "low": 80.0, "close": 75.0}, "low_52w"),
            ({"high": 100.0, "low": 100.0, "close": 100.0}, "high_52w"),
            ({"high": 100.0, "low": -5.0, "close": 75.0}, "non-positive"),
            ({"high": float("nan"), "low": 50.0, "close": 75.0}, "non-finite"),
            ({"high": 100.0, "low": 50.0, "close": 75.0, "days_ago": -1}, "days_ago"),
        ],
    )
    def test_bad_range_is_rejected(self, batch_session, entry, message):
        self._seed_one(batch_session)

        with pytest.raises(ValueError, match=message):
            week52_upsert.upsert_52w_ranges(
                batch_session, {"AAA": entry}, as_of="2026-12-07"
            )

        assert _load(batch_session, "AAA").high_52w == 100.0

    def test_future_as_of_is_rejected(self, batch_session):
        self._seed_one(batch_session)

        with pytest.raises(ValueError, match="is in the future"):
            week52_upsert.upsert_52w_ranges(
                batch_session,
                {"AAA": {"high": 100.0, "low": 50.0, "close": 75.0}},
                as_of="2999-01-01",
            )


class TestColumnDetectorCanonicalParity:
    """One fetched frame → range entry → detector level and DB column agree.

    Latest bar makes a new high. The pin is the triple equality (entry high
    == detector level price == stored column), not one window convention:
    exclude-current semantics for the canonical util are pinned separately
    in tests/test_week52_utils.py.
    """

    def test_latest_bar_new_high_parity(self, batch_session):
        import pandas as pd

        from market_levels.detectors.week52 import detect

        n = 260
        highs = [100.0] * n
        highs[-2] = 2956.4
        highs[-1] = 3041.0
        lows = [90.0] * n
        closes = [95.0] * n
        closes[-1] = 3015.6
        df = pd.DataFrame(
            {"open": closes, "high": highs, "low": lows, "close": closes, "volume": [1.0] * n},
            index=pd.date_range("2025-12-04", periods=n, freq="D", tz="UTC"),
        )
        last_date = df.index[-1].date().isoformat()

        entry = batch.range_from_frame(df)
        assert entry["close"] == 3015.6

        levels = detect(
            {
                "as_of": last_date,
                "symbol": "GLENMARK",
                "timeframe": "1D",
                "candles": df,
                "week52": entry,
            }
        )
        high_level = levels[0]
        assert high_level.evidence["role"] == "52w_high"
        assert high_level.price == entry["high"]
        assert high_level.evidence["days_ago"] == entry["days_ago"]
        assert high_level.evidence["touch_count"] >= 1

        _seed(
            batch_session,
            [
                {
                    "symbol": "GLENMARK",
                    "as_of": last_date,
                    "high_52w": 1.0,
                    "low_52w": 1.0,
                    "close_52w": 1.0,
                }
            ],
        )
        assert (
            week52_upsert.upsert_52w_ranges(
                batch_session, {"GLENMARK": entry}, as_of=last_date
            )
            == (1, 0)
        )
        row = _load(batch_session, "GLENMARK")
        assert row.high_52w == high_level.price == entry["high"]
        assert row.close_52w == entry["close"]
        assert row.days_ago_52w == entry["days_ago"]
