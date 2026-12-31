"""Canonical notifier event-type registry (PLAN §1 taxonomy, §2.1).

Single source of truth for the event types the prefs matrix, the
``GET /api/notifications/catalog`` endpoint and detector defaults share,
so UI and backend cannot drift. The router loader
(``api/notifier/router.py:_load_catalog_types``) prefers ``EVENT_TYPES``
and normalises each entry to ``{id, label, entity_kind, default_enabled,
default_severity, description, thresholds}`` — keep that shape.

Thresholds for detector-backed types import the detector constants
instead of restating them; types whose detectors have not landed yet
(#11) carry the PLAN §1 literals.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from api.abnormal_radar.config import THRESHOLDS as ABNORMAL_THRESHOLDS

from .detectors import (
    CONSTITUENT_MOVE_COOLDOWN_SEC,
    CONSTITUENT_MOVE_DEFAULT_SEVERITY,
    CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
    CONSTITUENT_MOVE_MAX_EMITS_PER_TICK,
    CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
    CONSTITUENT_MOVE_WINDOW_MIN,
    INDEX_MOVE_5M_PCT,
    INDEX_MOVE_CONFIRM_TICKS,
    INDEX_MOVE_COOLDOWN_SEC,
    INDEX_MOVE_DAY_PCT,
    INDEX_MOVE_REARM_PCT,
    NIFTY500_MOVE_5M_PCT,
    PATTERN_BREAKOUT_HIGH_SCORE,
    PATTERN_BREAKOUT_MIN_SCORE,
    PATTERN_VANISHED_MIN_COVERAGE,
    PRICE_MOVE_1M_PCT,
    PRICE_MOVE_5M_PCT,
    PRICE_MOVE_COOLDOWN_SEC,
    PRICE_MOVE_DAY_EXEMPT_MIN,
    PRICE_MOVE_DAY_PCT,
    PRICE_MOVE_RETREAT_FRACTION,
    SECTOR_MEDIAN_STRONG_PCT,
    SECTOR_TURN_CONFIRM_TICKS,
    SECTOR_TURN_DEADBAND_EXIT_INR,
    SECTOR_TURN_HIGH_SIGNED_INR,
    SECTOR_TURN_HIGH_TURNOVER_INR,
    SECTOR_TURN_LOCKOUT_SEC,
    SECTOR_TURN_MIN_SIGNED_INR,
    SECTOR_TURN_WARMUP_MIN_SEC,
    SECTOR_TURN_WARMUP_SAMPLES,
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
    VELOCITY_CONFIRM_TICKS,
    VELOCITY_COOLDOWN_SEC,
    VELOCITY_DISABLE_FIRST_SEC,
    VELOCITY_HIGH_MIN_DELTA_INR,
    VELOCITY_HIGH_MULT,
    VELOCITY_MIN_DELTA_INR,
    VELOCITY_MIN_SAMPLES,
    VELOCITY_MULT,
    VELOCITY_PENDING_TTL_SEC,
    VELOCITY_REARM_MULT,
    VELOCITY_TURNOVER_RATIO_MIN,
    VELOCITY_TURNOVER_RELVOL_MIN,
    VELOCITY_WINDOW_SEC,
    VOLUME_SPIKE_COOLDOWN_SEC,
    VOLUME_SPIKE_MIN_ABS_CHANGE_PCT,
    VOLUME_SPIKE_MIN_VALUE_TRADED_INR,
    VOLUME_SPIKE_REARM_RELVOL,
    VOLUME_SPIKE_RELVOL_MIN,
    VOLUME_SPIKE_WARNING_RELVOL,
    WATCH_SMA_DEFAULT_HYSTERESIS_PCT,
    WATCH_SMA_DEFAULT_PERIOD,
)

__all__ = [
    "EventType",
    "EVENT_TYPES",
    "CATALOG",
    "CATALOG_BY_ID",
    "catalog_types",
    "get_catalog",
    "get_event_type",
    "catalog_by_id",
]


@dataclass(frozen=True)
class EventType:
    """One PLAN §1 taxonomy row (paired rows expand to one entry each)."""

    id: str
    label: str
    entity_kind: str  # sector|symbol|index|pattern|level (PLAN §2.3)
    default_enabled: bool
    default_severity: str  # info|warning|high|critical (PLAN §1 scale)
    description: str = ""
    thresholds: dict[str, Any] = field(default_factory=dict)


_SECTOR_TURN_THRESHOLDS: dict[str, Any] = {
    "confirm_ticks": SECTOR_TURN_CONFIRM_TICKS,
    "tick_sec": 30,
    "min_signed_turnover_inr": SECTOR_TURN_MIN_SIGNED_INR,
    "deadband_exit_inr": SECTOR_TURN_DEADBAND_EXIT_INR,
    "median_strong_abs_pct": SECTOR_MEDIAN_STRONG_PCT,
    "lockout_sec": SECTOR_TURN_LOCKOUT_SEC,
    "warmup_samples": SECTOR_TURN_WARMUP_SAMPLES,
    "warmup_min_sec": SECTOR_TURN_WARMUP_MIN_SEC,
    "high_signed_turnover_inr": SECTOR_TURN_HIGH_SIGNED_INR,
    "high_turnover_inr": SECTOR_TURN_HIGH_TURNOVER_INR,
}

EVENT_TYPES: tuple[EventType, ...] = (
    # PLAN §1 row 1 (paired bullish/bearish ids).
    EventType(
        id="sector_turn_bullish",
        label="Sector turned bullish",
        entity_kind="sector",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Sector signed turnover confirms a bullish sign for 3 consecutive "
            "30s ticks beyond the deadband with a same-sign median change."
        ),
        thresholds=dict(_SECTOR_TURN_THRESHOLDS),
    ),
    EventType(
        id="sector_turn_bearish",
        label="Sector turned bearish",
        entity_kind="sector",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Sector signed turnover confirms a bearish sign for 3 consecutive "
            "30s ticks beyond the deadband with a same-sign median change."
        ),
        thresholds=dict(_SECTOR_TURN_THRESHOLDS),
    ),
    # PLAN §1 row 2 (phase-2 emission; MVP collects samples only).
    EventType(
        id="sector_velocity_spike",
        label="Sector velocity spike",
        entity_kind="sector",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Sector signed-turnover velocity over 5 min spikes to at least 3x "
            "the trailing median with turnover relative volume at least 1.0 "
            "and turnover-to-signed-move ratio at least 0.10 "
            "on 2 consecutive 30s ticks."
        ),
        thresholds={
            "window_sec": VELOCITY_WINDOW_SEC,
            "min_samples": VELOCITY_MIN_SAMPLES,
            "velocity_multiple": VELOCITY_MULT,
            "rearm_multiple": VELOCITY_REARM_MULT,
            "min_delta_signed_inr": VELOCITY_MIN_DELTA_INR,
            "turnover_relvol_min": VELOCITY_TURNOVER_RELVOL_MIN,
            "turnover_ratio_min": VELOCITY_TURNOVER_RATIO_MIN,
            "cooldown_sec": VELOCITY_COOLDOWN_SEC,
            "disable_first_sec": VELOCITY_DISABLE_FIRST_SEC,
            "confirm_ticks": VELOCITY_CONFIRM_TICKS,
            "pending_ttl_sec": VELOCITY_PENDING_TTL_SEC,
            "high_multiple": VELOCITY_HIGH_MULT,
            "high_min_delta_inr": VELOCITY_HIGH_MIN_DELTA_INR,
        },
    ),
    # PLAN §1 row 3 (paired high/low ids).
    EventType(
        id="stock_52w_high_touch",
        label="Stock touched 52W high",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Intraday high reaches the prior EOD 52W high; first touch today "
            "only, with a broke flag when the close is at or beyond it."
        ),
        thresholds={
            "tolerance_pct": 0.0,
            "first_touch_only_per_day": True,
            "broke_when_close_crosses_reference": True,
            "eod_reconcile_backfill": True,
        },
    ),
    EventType(
        id="stock_52w_low_touch",
        label="Stock touched 52W low",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Intraday low reaches the prior EOD 52W low; first touch today "
            "only, with a broke flag when the close is at or beyond it."
        ),
        thresholds={
            "tolerance_pct": 0.0,
            "first_touch_only_per_day": True,
            "broke_when_close_crosses_reference": True,
            "eod_reconcile_backfill": True,
        },
    ),
    # PLAN §1 row 4.
    EventType(
        id="volume_spike_symbol",
        label="Volume spike",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="info",
        description=(
            "Relative volume at least 5.0 with traded value at least Rs 10 cr "
            "and an absolute day change of at least 1.0%."
        ),
        thresholds={
            "relative_volume_min": VOLUME_SPIKE_RELVOL_MIN,
            "rearm_relative_volume": VOLUME_SPIKE_REARM_RELVOL,
            "min_value_traded_inr": VOLUME_SPIKE_MIN_VALUE_TRADED_INR,
            "min_abs_change_pct": VOLUME_SPIKE_MIN_ABS_CHANGE_PCT,
            "cooldown_sec": VOLUME_SPIKE_COOLDOWN_SEC,
            "warning_relative_volume": VOLUME_SPIKE_WARNING_RELVOL,
        },
    ),
    # PLAN §1 row 5 (supersedes the client-side surge detector).
    EventType(
        id="price_move_spike",
        label="Price move spike",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Absolute 5-min move at least 3% or day move at least 5% "
            "(day threshold exempt in the first 30 min of the session)."
        ),
        thresholds={
            "change_1m_pct": PRICE_MOVE_1M_PCT,
            "change_5m_pct": PRICE_MOVE_5M_PCT,
            "day_change_pct": PRICE_MOVE_DAY_PCT,
            "retreat_fraction": PRICE_MOVE_RETREAT_FRACTION,
            "cooldown_sec": PRICE_MOVE_COOLDOWN_SEC,
            "day_exempt_first_min": PRICE_MOVE_DAY_EXEMPT_MIN,
            "high_multiple": 2.0,
        },
    ),
    EventType(
        id="nifty500_move_5m",
        label="NIFTY 500 · 5m move",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="info",
        description=(
            "A NIFTY 500 stock's absolute 5-min move reaches the threshold "
            "(default 0.3%, env-tunable); global alert."
        ),
        thresholds={
            "change_5m_pct": NIFTY500_MOVE_5M_PCT,
            "retreat_fraction": PRICE_MOVE_RETREAT_FRACTION,
            "cooldown_sec": PRICE_MOVE_COOLDOWN_SEC,
        },
    ),
    # Watchlist per-user price rules (V738; after their pct sibling):
    # rules carry their own threshold/cooldown, so no catalog thresholds.
    EventType(
        id="watch_price_cross",
        label="Watch price cross",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Watchlist price threshold cross; per-user events emitted when a "
            "user's own price rule's threshold is crossed."
        ),
        thresholds={},
    ),
    # PLAN §1 row 6 (OFF default; phase 2 recommended ON).
    EventType(
        id="index_move_spike",
        label="Index move spike",
        entity_kind="index",
        default_enabled=False,
        default_severity="high",
        description=(
            "Index change-percent moves at least 0.40% over 5 min "
            "(NSEI/NSEBANK tape sampled by the detector in phase 2)."
        ),
        thresholds={
            "move_5m_pct": INDEX_MOVE_5M_PCT,
            "rearm_pct": INDEX_MOVE_REARM_PCT,
            "cooldown_sec": INDEX_MOVE_COOLDOWN_SEC,
            "day_move_pct": INDEX_MOVE_DAY_PCT,
            "confirm_ticks": INDEX_MOVE_CONFIRM_TICKS,
        },
    ),
    # Per-user index level alerts (V854; after index_move_spike):
    # rules carry their own level/direction/cooldown, so no catalog thresholds.
    EventType(
        id="index_level_cross",
        label="Index level cross",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Per-user index level cross; emitted when a watched index "
            "price crosses the user's own level (direction any/above/below)."
        ),
        thresholds={},
    ),
    # Per-user index constituent-move alerts (same scope as the level kind):
    # rules carry threshold/window/direction/cooldown; the catalog pins the
    # detector defaults the UI can show.
    EventType(
        id="index_constituent_move",
        label="Index constituent move",
        entity_kind="symbol",
        default_enabled=True,
        default_severity=CONSTITUENT_MOVE_DEFAULT_SEVERITY,
        description=(
            "Per-user index constituent move; emitted when a stock inside "
            "the watched index moves past the user's 5-min threshold in the "
            "requested direction."
        ),
        thresholds={
            "default_threshold_pct": CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
            "max_threshold_pct": CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
            "window_min": CONSTITUENT_MOVE_WINDOW_MIN,
            "cooldown_sec": CONSTITUENT_MOVE_COOLDOWN_SEC,
            "max_emits_per_tick": CONSTITUENT_MOVE_MAX_EMITS_PER_TICK,
        },
    ),
    # PLAN §1 row 7.
    EventType(
        id="pattern_failed",
        label="Pattern failed",
        entity_kind="pattern",
        default_enabled=True,
        default_severity="high",
        description=(
            "A previously confirmed pattern transitions to failed in the "
            "latest completed scan; a vanished hit fires at info severity."
        ),
        thresholds={
            "vanished_min_coverage": PATTERN_VANISHED_MIN_COVERAGE,
            "vanished_severity": "info",
        },
    ),
    # PLAN §1 row 8 (high only when breakout_score >= 70, else warning).
    EventType(
        id="pattern_breakout",
        label="Pattern breakout",
        entity_kind="pattern",
        default_enabled=True,
        default_severity="warning",
        description=(
            "A forming pattern confirms with the close beyond its trigger "
            "and a breakout score of at least 50."
        ),
        thresholds={
            "min_breakout_score": PATTERN_BREAKOUT_MIN_SCORE,
            "high_breakout_score": PATTERN_BREAKOUT_HIGH_SCORE,
            "pct_to_trigger_min": 0.0,
        },
    ),
    # PLAN §1 row 9 (OFF default, phase 2 watchlist opt-in).
    EventType(
        id="sr_level_touch",
        label="S/R level touch",
        entity_kind="level",
        default_enabled=False,
        default_severity="info",
        description=(
            "Snapshot close enters the band around an eligible S/R level "
            "(strength at least 0.5, 1D) having been outside at the last tick."
        ),
        thresholds={
            "band_pct": SR_TOUCH_BAND_PCT,
            "zone_expand_pct": SR_ZONE_EXPAND_PCT,
            "min_strength": SR_MIN_STRENGTH,
            "exit_width_pct": SR_EXIT_WIDTH_PCT,
            "cooldown_sec": SR_TOUCH_COOLDOWN_SEC,
            "timeframe": SR_TIMEFRAME,
            "warning_touches": SR_WARNING_TOUCHES,
        },
    ),
    # PLAN §1 row 10 (OFF default, phase 2).
    EventType(
        id="sr_level_break",
        label="S/R level break",
        entity_kind="level",
        default_enabled=False,
        default_severity="warning",
        description=(
            "Snapshot close crosses beyond the far edge of an S/R level by "
            "at least 0.25% for 2 consecutive ticks."
        ),
        thresholds={
            "beyond_pct": SR_BREAK_BEYOND_PCT,
            "confirm_ticks": SR_BREAK_CONFIRM_TICKS,
            "cooldown_sec": SR_BREAK_COOLDOWN_SEC,
            "timeframe": SR_TIMEFRAME,
            "high_min_strength": SR_HIGH_MIN_STRENGTH,
        },
    ),
    # Watchlist per-user daily + intraday SMA rules (V738/V850; after S/R rows).
    EventType(
        id="watch_sma_cross",
        label="Watch SMA cross",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Watchlist daily SMA cross from snapshot fields; per-user events "
            "when the close crosses the rule's daily SMA (default SMA20 "
            "with 0.1% hysteresis). (default SMA20; rules may use SMA50/200 daily fields). "
            "Intraday rules (1m/5m/15m, any period 2..200) evaluate the SMA "
            "over completed candles only — e.g. SMA20 · completed 5m candles, "
            "with the last completed bar stamped on the event; forming bars "
            "never fire."
        ),
        thresholds={
            "period": WATCH_SMA_DEFAULT_PERIOD,
            "hysteresis_pct": WATCH_SMA_DEFAULT_HYSTERESIS_PCT,
        },
    ),
    # PLAN §1 row 11 (compat until the phase-2 client cutover).
    EventType(
        id="price_surge_legacy",
        label="Price surge (legacy)",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="warning",
        description=(
            "Legacy client-recorded surge events (5-min DB dedupe), kept "
            "until the frontend stops recording them in phase 2."
        ),
        thresholds={
            "dedupe_window_sec": 300,
        },
    ),
    # Abnormal-radar event types (pure evidence classifiers; descriptive only).
    EventType(
        id="abnormal_circuit_lock",
        label="Abnormal circuit lock",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="critical",
        description=(
            "Cash equity price sits at the exchange circuit limit with "
            "corroborating absolute day change and queue context; derived "
            "from snapshot evidence, not an exchange confirmation."
        ),
        thresholds={
            "min_abs_change_pct": ABNORMAL_THRESHOLDS["MIN_ABS_CHANGE_PCT"],
            "circuit_price_tolerance_pct": ABNORMAL_THRESHOLDS["CIRCUIT_PRICE_TOLERANCE_PCT"],
            "severe_drop_pct": ABNORMAL_THRESHOLDS["CIRCUIT_LOCK_SEVERE_DROP_PCT"],
            "critical_drop_pct": ABNORMAL_THRESHOLDS["CIRCUIT_LOCK_CRITICAL_DROP_PCT"],
        },
    ),
    EventType(
        id="abnormal_queue_imbalance",
        label="Abnormal queue imbalance",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "Resting cash order-book queue is skewed past the calibrated share "
            "and average-minute-volume ratios while absolute day change clears "
            "the abnormal gate; describes cash book state, not derivative positioning."
        ),
        thresholds={
            "min_abs_change_pct": ABNORMAL_THRESHOLDS["MIN_ABS_CHANGE_PCT"],
            "min_rel_volume": ABNORMAL_THRESHOLDS["MIN_REL_VOLUME"],
            "max_buy_share_ratio": ABNORMAL_THRESHOLDS["MAX_BUY_SHARE_RATIO"],
            "min_queue_vs_avg_min_vol": ABNORMAL_THRESHOLDS["MIN_QUEUE_VS_AVG_MIN_VOL"],
            "min_queue_shares": ABNORMAL_THRESHOLDS["MIN_QUEUE_SHARES"],
            "queue_critical_shares": ABNORMAL_THRESHOLDS["QUEUE_CRITICAL_SHARES"],
            "queue_high_share_ratio": ABNORMAL_THRESHOLDS["QUEUE_HIGH_SHARE_RATIO"],
        },
    ),
    EventType(
        id="abnormal_vwap_dislocation",
        label="Abnormal VWAP dislocation",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "Price is dislocated below VWAP beyond the calibrated percentage "
            "threshold with absolute day change clearing the abnormal gate; "
            "dislocation magnitude tiers the severity."
        ),
        thresholds={
            "min_abs_change_pct": ABNORMAL_THRESHOLDS["MIN_ABS_CHANGE_PCT"],
            "min_vwap_dislocation_pct": ABNORMAL_THRESHOLDS["MIN_VWAP_DISLOCATION_PCT"],
            "vwap_critical_multiple": ABNORMAL_THRESHOLDS["VWAP_CRITICAL_MULTIPLE"],
        },
    ),
    EventType(
        id="abnormal_circuit_steps",
        label="Abnormal circuit steps",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="critical",
        description=(
            "Sequential flat one-minute price plateaus align with calibrated "
            "circuit bands after a drop from the previous close; plateaus are "
            "consistent with lower bands, not confirmed exchange circuit limits."
        ),
        thresholds={
            "min_abs_change_pct": ABNORMAL_THRESHOLDS["MIN_ABS_CHANGE_PCT"],
            "min_circuit_steps": ABNORMAL_THRESHOLDS["MIN_CIRCUIT_STEPS"],
            "circuit_band_pcts": ABNORMAL_THRESHOLDS["CIRCUIT_BAND_PCTS"],
            "step_flat_range_pct": ABNORMAL_THRESHOLDS["STEP_FLAT_RANGE_PCT"],
            "step_cluster_tol_pct": ABNORMAL_THRESHOLDS["STEP_CLUSTER_TOL_PCT"],
            "step_min_gap_pct": ABNORMAL_THRESHOLDS["STEP_MIN_GAP_PCT"],
            "step_min_drop_from_prev_close_pct": ABNORMAL_THRESHOLDS[
                "STEP_MIN_DROP_FROM_PREV_CLOSE_PCT"
            ],
            "step_critical_count": ABNORMAL_THRESHOLDS["STEP_CRITICAL_COUNT"],
        },
    ),
    EventType(
        id="abnormal_fno_debut",
        label="Abnormal F&O debut",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "First-session derivatives contract with zero prior open interest; "
            "all open interest is fresh, not pre-existing short buildup."
        ),
        thresholds={
            "min_abs_change_pct": ABNORMAL_THRESHOLDS["MIN_ABS_CHANGE_PCT"],
            "lot_size_fno": ABNORMAL_THRESHOLDS["LOT_SIZE_FNO"],
            "min_rel_volume": ABNORMAL_THRESHOLDS["MIN_REL_VOLUME"],
        },
    ),
    EventType(
        id="abnormal_put_one_sided",
        label="Abnormal put one-sided quotes",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "Multiple put strikes carry bid-only or zero-ask quotes with "
            "elevated bid lots and last-traded-price multiples; an absent ask "
            "quote does not confirm an option circuit lock."
        ),
        thresholds={
            "min_pe_strikes": ABNORMAL_THRESHOLDS["MIN_PE_STRIKES"],
            "min_pe_bid_lots": ABNORMAL_THRESHOLDS["MIN_PE_BID_LOTS"],
            "min_pe_ltp_multiple": ABNORMAL_THRESHOLDS["MIN_PE_LTP_MULTIPLE"],
            "pe_zero_ask_tolerance": ABNORMAL_THRESHOLDS["PE_ZERO_ASK_TOLERANCE"],
            "pe_onesided_critical_strikes": ABNORMAL_THRESHOLDS[
                "PE_ONESIDED_CRITICAL_STRIKES"
            ],
        },
    ),
    EventType(
        id="abnormal_call_write_wall",
        label="Abnormal call OI wall",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "Call open interest at a strike exceeds the calibrated ratio over "
            "neighbouring strikes with enough resting lots; resting OI does not "
            "confirm writer identity."
        ),
        thresholds={
            "ce_oi_wall_ratio": ABNORMAL_THRESHOLDS["CE_OI_WALL_RATIO"],
            "min_ce_wall_oi_lots": ABNORMAL_THRESHOLDS["MIN_CE_WALL_OI_LOTS"],
        },
    ),
    EventType(
        id="abnormal_bearish_oi_flow",
        label="Abnormal bearish OI flow",
        entity_kind="symbol",
        default_enabled=True,
        default_severity="high",
        description=(
            "Bearish-initiated option flow dominates the calibrated lean "
            "percentage and notional threshold on the observed chain; reflects "
            "recorded flow, not a directional instruction."
        ),
        thresholds={
            "min_bearish_lean_pct": ABNORMAL_THRESHOLDS["MIN_BEARISH_LEAN_PCT"],
            "bearish_initiated_critical_cr": ABNORMAL_THRESHOLDS[
                "BEARISH_INITIATED_CRITICAL_CR"
            ],
        },
    ),
)

#: Alias for consumers that look the registry up as ``CATALOG``.
CATALOG = EVENT_TYPES

CATALOG_BY_ID: dict[str, EventType] = {entry.id: entry for entry in EVENT_TYPES}


def catalog_types() -> list[dict[str, Any]]:
    """Plain-dict view of the registry (the router loader's normal form)."""
    return [
        {
            "id": entry.id,
            "label": entry.label,
            "entity_kind": entry.entity_kind,
            "default_enabled": entry.default_enabled,
            "default_severity": entry.default_severity,
            "description": entry.description,
            "thresholds": dict(entry.thresholds),
        }
        for entry in EVENT_TYPES
    ]


def get_catalog() -> list[dict[str, Any]]:
    return catalog_types()


def catalog_by_id() -> dict[str, EventType]:
    return dict(CATALOG_BY_ID)


def get_event_type(event_type_id: str) -> EventType | None:
    return CATALOG_BY_ID.get(event_type_id)
