"""Registry regression tests for the notifier event-type catalog (PLAN §1).

The catalog is the single source the prefs matrix, the catalog endpoint
and detector defaults share. These tests pin its size, id order and
detector-backed thresholds so a taxonomy edit cannot silently drift
from the plan or restate a detector constant as a literal.
"""

import sys
from dataclasses import FrozenInstanceError, is_dataclass
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api.notifier import catalog as catalog_module  # noqa: E402
from api.notifier.catalog import (  # noqa: E402
    CATALOG,
    CATALOG_BY_ID,
    EVENT_TYPES,
    catalog_by_id,
    catalog_types,
    get_catalog,
    get_event_type,
)

pytestmark = pytest.mark.unit

# PLAN §1 order (paired rows expand to one entry each), plus the V738
# watchlist per-user types interleaved after their siblings
# (watch_price_cross after price_move_spike, watch_sma_cross after
# sr_level_break) and the 8 abnormal-radar types appended at the end:
# the sequence is part of the contract, not an implementation detail.
EXPECTED_IDS = [
    "sector_turn_bullish",
    "sector_turn_bearish",
    "sector_velocity_spike",
    "stock_52w_high_touch",
    "stock_52w_low_touch",
    "volume_spike_symbol",
    "price_move_spike",
    "nifty500_move_5m",
    "watch_price_cross",
    "index_move_spike",
    "index_level_cross",
    "index_constituent_move",
    "pattern_failed",
    "pattern_breakout",
    "sr_level_touch",
    "sr_level_break",
    "watch_sma_cross",
    "price_surge_legacy",
    "abnormal_circuit_lock",
    "abnormal_queue_imbalance",
    "abnormal_vwap_dislocation",
    "abnormal_circuit_steps",
    "abnormal_fno_debut",
    "abnormal_put_one_sided",
    "abnormal_call_write_wall",
    "abnormal_bearish_oi_flow",
]

LOADER_KEYS = {
    "id",
    "label",
    "entity_kind",
    "default_enabled",
    "default_severity",
    "description",
    "thresholds",
}


class TestNotifierCatalog:
    def test_event_types_len_unique_and_order(self):
        assert isinstance(EVENT_TYPES, tuple)
        assert len(EVENT_TYPES) == 26
        ids = [entry.id for entry in EVENT_TYPES]
        assert ids == EXPECTED_IDS
        assert len(set(ids)) == 26

    def test_event_type_entries_are_frozen_dataclasses(self):
        for entry in EVENT_TYPES:
            assert is_dataclass(entry)
            assert entry.__dataclass_params__.frozen is True
        with pytest.raises(FrozenInstanceError):
            EVENT_TYPES[0].default_enabled = False  # type: ignore[misc]

    def test_catalog_by_id_keys_match(self):
        assert CATALOG is EVENT_TYPES
        assert list(CATALOG_BY_ID) == EXPECTED_IDS
        assert set(CATALOG_BY_ID) == set(EXPECTED_IDS)
        for entry in EVENT_TYPES:
            assert CATALOG_BY_ID[entry.id] is entry
            assert get_event_type(entry.id) is entry
        assert get_event_type("not_a_real_type") is None
        assert catalog_by_id() == CATALOG_BY_ID
        assert catalog_by_id() is not CATALOG_BY_ID

    def test_get_catalog_and_catalog_types_shape(self):
        plain = get_catalog()
        assert plain == catalog_types()
        assert [entry["id"] for entry in plain] == EXPECTED_IDS
        for entry in plain:
            assert set(entry) == LOADER_KEYS
            assert isinstance(entry["thresholds"], dict)
            # watch_price_cross / index_level_cross are threshold-free:
            # per-user rules carry their own level/cooldown (see watch test).
            if entry["id"] not in ("watch_price_cross", "index_level_cross"):
                assert entry["thresholds"]
        # The plain view must be a copy: mutating it cannot corrupt the registry.
        plain[0]["thresholds"]["bogus"] = 1
        assert "bogus" not in EVENT_TYPES[0].thresholds

    def test_router_loader_consumes_catalog(self):
        from api.notifier.router import CatalogTypeOut, _catalog_by_id, _load_catalog_types

        # The attributes the loader prefers, in its lookup order's first hit.
        assert catalog_module.EVENT_TYPES is EVENT_TYPES
        loaded = _load_catalog_types()
        assert [entry["id"] for entry in loaded] == EXPECTED_IDS
        assert loaded == get_catalog()
        assert list(_catalog_by_id()) == EXPECTED_IDS
        for entry in loaded:
            assert set(entry) == LOADER_KEYS
            out = CatalogTypeOut(**entry)
            assert out.id == entry["id"]
            assert out.default_enabled == entry["default_enabled"]
            assert out.default_severity == entry["default_severity"]

    def test_thresholds_present_for_detector_backed_types(self):
        from api.notifier.detectors import (
            INDEX_MOVE_5M_PCT,
            INDEX_MOVE_CONFIRM_TICKS,
            INDEX_MOVE_COOLDOWN_SEC,
            INDEX_MOVE_DAY_PCT,
            INDEX_MOVE_REARM_PCT,
            PATTERN_BREAKOUT_HIGH_SCORE,
            PATTERN_BREAKOUT_MIN_SCORE,
            PATTERN_VANISHED_MIN_COVERAGE,
            PRICE_MOVE_1M_PCT,
            PRICE_MOVE_5M_PCT,
            PRICE_MOVE_COOLDOWN_SEC,
            PRICE_MOVE_DAY_PCT,
            PRICE_MOVE_RETREAT_FRACTION,
            SECTOR_TURN_CONFIRM_TICKS,
            SECTOR_TURN_DEADBAND_EXIT_INR,
            SECTOR_TURN_LOCKOUT_SEC,
            SECTOR_TURN_MIN_SIGNED_INR,
            VELOCITY_CONFIRM_TICKS,
            VELOCITY_COOLDOWN_SEC,
            VELOCITY_HIGH_MIN_DELTA_INR,
            VELOCITY_HIGH_MULT,
            VELOCITY_MIN_DELTA_INR,
            VELOCITY_MULT,
            VELOCITY_PENDING_TTL_SEC,
            VELOCITY_TURNOVER_RATIO_MIN,
            VELOCITY_TURNOVER_RELVOL_MIN,
            VELOCITY_WINDOW_SEC,
            VOLUME_SPIKE_COOLDOWN_SEC,
            VOLUME_SPIKE_MIN_ABS_CHANGE_PCT,
            VOLUME_SPIKE_MIN_VALUE_TRADED_INR,
            VOLUME_SPIKE_REARM_RELVOL,
            VOLUME_SPIKE_RELVOL_MIN,
            VOLUME_SPIKE_WARNING_RELVOL,
        )

        for type_id in (
            "sector_turn_bullish",
            "sector_turn_bearish",
            "sector_velocity_spike",
            "volume_spike_symbol",
            "price_move_spike",
            "index_move_spike",
            "pattern_failed",
            "pattern_breakout",
        ):
            assert CATALOG_BY_ID[type_id].thresholds

        for type_id in ("sector_turn_bullish", "sector_turn_bearish"):
            thresholds = CATALOG_BY_ID[type_id].thresholds
            assert thresholds["deadband_exit_inr"] == SECTOR_TURN_DEADBAND_EXIT_INR
            assert thresholds["confirm_ticks"] == SECTOR_TURN_CONFIRM_TICKS
            assert thresholds["min_signed_turnover_inr"] == SECTOR_TURN_MIN_SIGNED_INR
            assert thresholds["lockout_sec"] == SECTOR_TURN_LOCKOUT_SEC

        velocity = CATALOG_BY_ID["sector_velocity_spike"].thresholds
        assert velocity["window_sec"] == VELOCITY_WINDOW_SEC
        assert velocity["velocity_multiple"] == VELOCITY_MULT
        assert velocity["min_delta_signed_inr"] == VELOCITY_MIN_DELTA_INR
        assert velocity["turnover_relvol_min"] == VELOCITY_TURNOVER_RELVOL_MIN
        assert velocity["turnover_ratio_min"] == VELOCITY_TURNOVER_RATIO_MIN
        velocity_desc = CATALOG_BY_ID["sector_velocity_spike"].description
        assert "at least 1.0" in velocity_desc
        assert "turnover-to-signed-move ratio at least 0.10" in velocity_desc
        assert velocity["cooldown_sec"] == VELOCITY_COOLDOWN_SEC
        assert velocity["confirm_ticks"] == VELOCITY_CONFIRM_TICKS
        assert velocity["pending_ttl_sec"] == VELOCITY_PENDING_TTL_SEC
        assert velocity["high_multiple"] == VELOCITY_HIGH_MULT
        assert velocity["high_min_delta_inr"] == VELOCITY_HIGH_MIN_DELTA_INR
        assert CATALOG_BY_ID["sector_velocity_spike"].default_enabled is True

        vol_spike = CATALOG_BY_ID["volume_spike_symbol"].thresholds
        assert vol_spike["relative_volume_min"] == VOLUME_SPIKE_RELVOL_MIN
        assert vol_spike["rearm_relative_volume"] == VOLUME_SPIKE_REARM_RELVOL
        assert vol_spike["min_value_traded_inr"] == VOLUME_SPIKE_MIN_VALUE_TRADED_INR
        assert vol_spike["min_abs_change_pct"] == VOLUME_SPIKE_MIN_ABS_CHANGE_PCT
        assert vol_spike["cooldown_sec"] == VOLUME_SPIKE_COOLDOWN_SEC
        assert vol_spike["warning_relative_volume"] == VOLUME_SPIKE_WARNING_RELVOL
        assert type(vol_spike["relative_volume_min"]) is float
        assert type(vol_spike["rearm_relative_volume"]) is float
        assert type(vol_spike["min_abs_change_pct"]) is float
        assert type(vol_spike["warning_relative_volume"]) is float
        assert type(vol_spike["min_value_traded_inr"]) is int
        assert type(vol_spike["cooldown_sec"]) is int

        price_move = CATALOG_BY_ID["price_move_spike"].thresholds
        assert price_move["change_1m_pct"] == PRICE_MOVE_1M_PCT == 0.5
        assert price_move["change_5m_pct"] == PRICE_MOVE_5M_PCT
        assert price_move["day_change_pct"] == PRICE_MOVE_DAY_PCT
        assert price_move["retreat_fraction"] == PRICE_MOVE_RETREAT_FRACTION
        assert price_move["cooldown_sec"] == PRICE_MOVE_COOLDOWN_SEC

        index_move = CATALOG_BY_ID["index_move_spike"].thresholds
        assert index_move["move_5m_pct"] == INDEX_MOVE_5M_PCT == 0.40
        assert index_move["rearm_pct"] == INDEX_MOVE_REARM_PCT == 0.20
        assert index_move["cooldown_sec"] == INDEX_MOVE_COOLDOWN_SEC == 900
        assert index_move["day_move_pct"] == INDEX_MOVE_DAY_PCT == 1.5
        assert index_move["confirm_ticks"] == INDEX_MOVE_CONFIRM_TICKS == 2
        assert "window_sec" not in index_move

        assert (
            CATALOG_BY_ID["pattern_failed"].thresholds["vanished_min_coverage"]
            == PATTERN_VANISHED_MIN_COVERAGE
        )
        breakout = CATALOG_BY_ID["pattern_breakout"].thresholds
        assert breakout["min_breakout_score"] == PATTERN_BREAKOUT_MIN_SCORE
        assert breakout["high_breakout_score"] == PATTERN_BREAKOUT_HIGH_SCORE

    def test_sr_thresholds_bind_detector_constants(self):
        from api.notifier.detectors import (
            SR_BREAK_BEYOND_PCT,
            SR_BREAK_CONFIRM_TICKS,
            SR_BREAK_COOLDOWN_SEC,
            SR_EXIT_WIDTH_PCT,
            SR_HIGH_MIN_STRENGTH,
            SR_MIN_STRENGTH,
            SR_TIMEFRAME,
            SR_TOUCH_BAND_PCT,
            SR_TOUCH_COOLDOWN_SEC,
            SR_WARNING_TOUCHES,
            SR_ZONE_EXPAND_PCT,
        )

        touch_entry = CATALOG_BY_ID["sr_level_touch"]
        assert touch_entry.thresholds == {
            "band_pct": SR_TOUCH_BAND_PCT,
            "zone_expand_pct": SR_ZONE_EXPAND_PCT,
            "min_strength": SR_MIN_STRENGTH,
            "exit_width_pct": SR_EXIT_WIDTH_PCT,
            "cooldown_sec": SR_TOUCH_COOLDOWN_SEC,
            "timeframe": SR_TIMEFRAME,
            "warning_touches": SR_WARNING_TOUCHES,
        }
        break_entry = CATALOG_BY_ID["sr_level_break"]
        assert break_entry.thresholds == {
            "beyond_pct": SR_BREAK_BEYOND_PCT,
            "confirm_ticks": SR_BREAK_CONFIRM_TICKS,
            "cooldown_sec": SR_BREAK_COOLDOWN_SEC,
            "timeframe": SR_TIMEFRAME,
            "high_min_strength": SR_HIGH_MIN_STRENGTH,
        }
        # Distinct constants, same value: touch and break cooldowns bind
        # separately (a literal restatement in either entry would drift).
        assert SR_TOUCH_COOLDOWN_SEC == SR_BREAK_COOLDOWN_SEC == 3600
        assert "confirm_ticks" not in touch_entry.thresholds
        assert touch_entry.default_enabled is False
        assert break_entry.default_enabled is False

    def test_locked_defaults_spot_check(self):
        index_move = CATALOG_BY_ID["index_move_spike"]
        assert index_move.default_enabled is False
        assert index_move.default_severity == "high"

        sr_touch = CATALOG_BY_ID["sr_level_touch"]
        assert sr_touch.default_enabled is False
        assert sr_touch.default_severity == "info"

        sr_break = CATALOG_BY_ID["sr_level_break"]
        assert sr_break.default_enabled is False
        assert sr_break.default_severity == "warning"

    def test_watch_entries_and_prefs_defaults(self):
        from api.notifier.detectors import (
            WATCH_PRICE_DEFAULT_SEVERITY,
            WATCH_SMA_DEFAULT_HYSTERESIS_PCT,
            WATCH_SMA_DEFAULT_PERIOD,
            WATCH_SMA_DEFAULT_SEVERITY,
        )
        from api.notifier.router import _default_prefs

        price_cross = CATALOG_BY_ID["watch_price_cross"]
        assert price_cross is get_event_type("watch_price_cross")
        assert price_cross.label == "Watch price cross"
        assert price_cross.entity_kind == "symbol"
        assert price_cross.default_enabled is True
        assert price_cross.default_severity == WATCH_PRICE_DEFAULT_SEVERITY == "warning"
        assert price_cross.thresholds == {}
        assert "watchlist" in price_cross.description.lower()

        sma_cross = CATALOG_BY_ID["watch_sma_cross"]
        assert sma_cross is get_event_type("watch_sma_cross")
        assert sma_cross.label == "Watch SMA cross"
        assert sma_cross.entity_kind == "symbol"
        assert sma_cross.default_enabled is True
        assert sma_cross.default_severity == WATCH_SMA_DEFAULT_SEVERITY == "warning"
        assert sma_cross.thresholds == {
            "period": WATCH_SMA_DEFAULT_PERIOD,
            "hysteresis_pct": WATCH_SMA_DEFAULT_HYSTERESIS_PCT,
        }
        assert "daily sma" in sma_cross.description.lower()

        # Router prefs defaults derive from the catalog: the new types are
        # present, enabled, at the router-hardcoded "info" floor.
        prefs_types = _default_prefs()["types"]
        assert [tid for tid in prefs_types if tid.startswith("watch_")] == [
            "watch_price_cross",
            "watch_sma_cross",
        ]
        for type_id in ("watch_price_cross", "watch_sma_cross"):
            assert prefs_types[type_id]["enabled"] is True
            assert prefs_types[type_id]["min_severity"] == "info"

    def test_index_level_cross_entry(self):
        entry = CATALOG_BY_ID["index_level_cross"]
        assert entry is get_event_type("index_level_cross")
        assert entry.label == "Index level cross"
        assert entry.entity_kind == "symbol"
        assert entry.default_enabled is True
        assert entry.default_severity == "warning"
        assert entry.thresholds == {}

    def test_index_constituent_move_entry_binds_detector_defaults(self):
        from api.notifier.detectors import (
            CONSTITUENT_MOVE_COOLDOWN_SEC,
            CONSTITUENT_MOVE_DEFAULT_SEVERITY,
            CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
            CONSTITUENT_MOVE_MAX_EMITS_PER_TICK,
            CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
            CONSTITUENT_MOVE_WINDOW_MIN,
        )

        entry = CATALOG_BY_ID["index_constituent_move"]
        assert entry is get_event_type("index_constituent_move")
        assert entry.label == "Index constituent move"
        assert entry.entity_kind == "symbol"
        assert entry.default_enabled is True
        assert entry.default_severity == CONSTITUENT_MOVE_DEFAULT_SEVERITY == "warning"
        assert entry.thresholds == {
            "default_threshold_pct": CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
            "max_threshold_pct": CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
            "window_min": CONSTITUENT_MOVE_WINDOW_MIN,
            "cooldown_sec": CONSTITUENT_MOVE_COOLDOWN_SEC,
            "max_emits_per_tick": CONSTITUENT_MOVE_MAX_EMITS_PER_TICK,
        }
