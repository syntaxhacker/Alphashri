"""Abnormal-radar catalog registration and Tier-0 snapshot shortlist hook."""

from __future__ import annotations

import math
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from api.abnormal_radar.config import THRESHOLDS  # noqa: E402
from api.notifier import catalog as catalog_module  # noqa: E402
from api.notifier.catalog import CATALOG_BY_ID, EVENT_TYPES, get_catalog  # noqa: E402
from api.notifier.router import (  # noqa: E402
    CatalogOut,
    CatalogTypeOut,
    _catalog_by_id,
    _default_prefs,
    _load_catalog_types,
    get_catalog as catalog_route,
)
from api.notifier import service as notifier_service  # noqa: E402
from api.notifier.service import (  # noqa: E402
    InMemoryDetectorStateStore,
    _abnormal_tier0_candidates,
    _session_state_expires_at,
    tick_snapshot_detectors,
)

pytestmark = pytest.mark.unit

IST = config.IST
ABNORMAL_SEVERITIES = {
    "abnormal_circuit_lock": "critical",
    "abnormal_queue_imbalance": "high",
    "abnormal_vwap_dislocation": "high",
    "abnormal_circuit_steps": "critical",
    "abnormal_fno_debut": "high",
    "abnormal_put_one_sided": "high",
    "abnormal_call_write_wall": "high",
    "abnormal_bearish_oi_flow": "high",
}
LOADER_KEYS = {
    "id",
    "label",
    "entity_kind",
    "default_enabled",
    "default_severity",
    "description",
    "thresholds",
}
GATE = float(THRESHOLDS["MIN_ABS_CHANGE_PCT"])
NOW = datetime(2026, 12, 30, 10, 0, tzinfo=IST)
RECOMMENDATION_RE = re.compile(r"\b(buy|sell)\b", re.IGNORECASE)


@pytest.fixture
def session(test_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    db = factory()
    try:
        yield db
    finally:
        db.close()


def _envelope(rows):
    return {"rows": rows, "aggregates": {"sector_flow": []}, "stale": False, "age_sec": 1}


def _row(symbol, change, **extra):
    row = {"symbol": symbol, "change": change, "change_5m": 0.0, "close": 100.0}
    row.update(extra)
    return row


def _tick(db, store, rows, now=NOW, **overrides):
    calls = []

    def snapshot_fn(_universe, _limit):
        calls.append(1)
        return _envelope(rows)

    kwargs = {
        "now": now,
        "snapshot_fn": snapshot_fn,
        "week52_refs": {},
        "session_open": True,
    }
    kwargs.update(overrides)
    summary = tick_snapshot_detectors(db, store, **kwargs)
    return summary, len(calls)


class TestAbnormalCatalog:
    def test_all_eight_ids_registered_via_canonical_loader(self):
        loaded = _load_catalog_types()
        by_id = _catalog_by_id()
        plain = get_catalog()
        assert catalog_module.EVENT_TYPES is EVENT_TYPES
        assert [entry["id"] for entry in loaded] == [entry["id"] for entry in plain]
        assert len(set(entry.id for entry in EVENT_TYPES)) == len(EVENT_TYPES)
        for event_id, severity in ABNORMAL_SEVERITIES.items():
            assert event_id in {entry.id for entry in EVENT_TYPES}
            assert event_id in CATALOG_BY_ID
            assert event_id in by_id
            entry = CATALOG_BY_ID[event_id]
            assert entry.entity_kind == "symbol"
            assert entry.default_enabled is True
            assert entry.default_severity == severity
            assert entry.thresholds
            assert by_id[event_id] == next(e for e in loaded if e["id"] == event_id)

    def test_thresholds_bind_abnormal_radar_config(self):
        expected_keys = {
            "abnormal_circuit_lock": ("min_abs_change_pct", "circuit_price_tolerance_pct"),
            "abnormal_queue_imbalance": ("min_abs_change_pct", "min_queue_shares"),
            "abnormal_vwap_dislocation": ("min_abs_change_pct", "min_vwap_dislocation_pct"),
            "abnormal_circuit_steps": ("min_abs_change_pct", "min_circuit_steps"),
            "abnormal_fno_debut": ("min_abs_change_pct", "lot_size_fno"),
            "abnormal_put_one_sided": ("min_pe_strikes", "min_pe_bid_lots"),
            "abnormal_call_write_wall": ("ce_oi_wall_ratio", "min_ce_wall_oi_lots"),
            "abnormal_bearish_oi_flow": ("min_bearish_lean_pct",),
        }
        for event_id, keys in expected_keys.items():
            thresholds = CATALOG_BY_ID[event_id].thresholds
            for key in keys:
                assert key in thresholds
                assert thresholds[key] == THRESHOLDS[key.upper()]

    def test_catalog_endpoint_shape_compatibility(self):
        loaded = _load_catalog_types()
        assert loaded == get_catalog()
        for entry in loaded:
            assert set(entry) == LOADER_KEYS
            assert CatalogTypeOut(**entry).id == entry["id"]
        out = CatalogOut(types=loaded)
        assert {item.id for item in out.types} >= set(ABNORMAL_SEVERITIES)
        # Same payload the GET /api/notifications/catalog route returns (router.py:2074).
        response = catalog_route(_user=object())
        assert CatalogOut(**response) == out
        prefs_types = _default_prefs()["types"]
        for event_id in ABNORMAL_SEVERITIES:
            assert prefs_types[event_id]["enabled"] is True
            assert prefs_types[event_id]["min_severity"] == "info"
            assert prefs_types[event_id]["toast"] is True

    def test_no_buy_sell_language_in_abnormal_catalog_entries(self):
        for event_id in ABNORMAL_SEVERITIES:
            entry = CATALOG_BY_ID[event_id]
            assert not RECOMMENDATION_RE.search(entry.label)
            assert not RECOMMENDATION_RE.search(entry.description)


class TestAbnormalTier0Prefilter:
    def test_gate_abs_change_threshold_is_inclusive(self, session):
        assert GATE == 8.0
        rows = [
            _row("HEALTHY", 2.0),
            _row("BELOW", 7.99),
            _row("NEG_BELOW", -7.99),
            _row("AT_POS", 8.0),
            _row("AT_NEG", -8.0),
            _row("ABOVE", -11.5),
            _row("NAN", float("nan")),
            _row("MISSING", None),
        ]
        store = InMemoryDetectorStateStore()
        summary, calls = _tick(session, store, rows)
        assert calls == 1
        shortlist = summary["abnormal_prefilter"]
        assert [c["symbol"] for c in shortlist] == ["AT_POS", "AT_NEG", "ABOVE"]
        for cand in shortlist:
            assert abs(cand["change"]) >= GATE
            assert cand["entity_kind"] == "symbol"
            assert cand["entity_id"] == cand["symbol"]
            assert cand["dedupe_key"] == f"abnormal_prefilter:{cand['symbol']}"
            assert not RECOMMENDATION_RE.search(str(cand))
            # Session-state expiry is derived from the tick's logical NOW; a
            # default wall-clock read would expire once CI passes NOW + 2 IST days.
            assert store.get(cand["dedupe_key"], now=NOW) is not None
        # Existing emit/dedupe/breaker path untouched.
        assert summary["emitted"] == 0
        assert summary["candidates"] == 0
        assert summary["duplicates"] == 0
        assert summary["suppressed"] == 0

    def test_prefilter_state_survives_wall_clock_past_synthetic_tick_expiry(
        self, session, monkeypatch
    ):
        """CI shard-4: wall clock past the synthetic tick's session expiry must
        not invalidate state asserted under the tick's own logical clock."""
        real_now_ist = notifier_service._now_ist
        after_expiry = _session_state_expires_at(NOW) + timedelta(hours=1)
        monkeypatch.setattr(
            notifier_service,
            "_now_ist",
            lambda now=None: after_expiry if now is None else real_now_ist(now),
        )
        TestAbnormalTier0Prefilter().test_gate_abs_change_threshold_is_inclusive(session)

    def test_dedupe_suppresses_repeats_and_rearms_on_change(self, session):
        store = InMemoryDetectorStateStore()
        rows = [_row("CUPID", -10.0), _row("OTHER", 8.5), _row("CALM", 1.0)]
        first, first_calls = _tick(session, store, rows)
        assert first_calls == 1
        assert [c["symbol"] for c in first["abnormal_prefilter"]] == ["CUPID", "OTHER"]

        repeat, repeat_calls = _tick(session, store, rows, now=NOW + timedelta(seconds=30))
        assert repeat_calls == 1
        assert repeat["abnormal_prefilter"] == []

        moved, moved_calls = _tick(
            session,
            store,
            [_row("CUPID", -14.0), _row("OTHER", 8.5)],
            now=NOW + timedelta(seconds=60),
        )
        assert moved_calls == 1
        assert [c["symbol"] for c in moved["abnormal_prefilter"]] == ["CUPID"]
        assert moved["abnormal_prefilter"][0]["change"] == -14.0
        # The shortlist never enters the notifier's emit/dedupe/breaker path.
        for summary in (first, repeat, moved):
            assert "abnormal_tier0" not in summary["by_type"]

    def test_healthy_rows_produce_zero_candidates(self, session):
        store = InMemoryDetectorStateStore()
        rows = [_row("A", 0.0), _row("B", 3.5), _row("C", -7.5)]
        summary, calls = _tick(session, store, rows)
        assert calls == 1
        assert summary["abnormal_prefilter"] == []
        assert summary["emitted"] == 0
        assert summary["candidates"] == 0
        assert not any(
            key.startswith("abnormal_prefilter:") for key in store._rows
        )

    def test_db_store_namespace_persists_dedupe_across_ticks(self, session):
        rows = [_row("CUPID", -9.2), _row("NORMAL", 4.0)]
        first, first_calls = _tick(session, None, rows)
        assert first_calls == 1
        assert [c["symbol"] for c in first["abnormal_prefilter"]] == ["CUPID"]
        assert first["emitted"] == 0

        from db.models.notifier import NotifierDetectorState

        keys = [
            str(row[0])
            for row in session.query(NotifierDetectorState.state_key).all()
            if str(row[0]).startswith("abnormal_prefilter:")
        ]
        assert keys == ["abnormal_prefilter:CUPID"]

        repeat, repeat_calls = _tick(session, None, rows, now=NOW + timedelta(seconds=30))
        assert repeat_calls == 1
        assert repeat["abnormal_prefilter"] == []
        assert "abnormal_tier0" not in repeat["by_type"]

    def test_pure_adapter_is_io_free(self):
        rows = [_row("CUPID", -12.0, close=88.0), _row("CALM", 1.0)]
        candidates = _abnormal_tier0_candidates(rows)
        assert len(candidates) == 1
        assert candidates[0]["symbol"] == "CUPID"
        assert candidates[0]["change"] == -12.0
        assert not math.isnan(candidates[0]["change"])
        assert rows[0]["symbol"] == "CUPID"
