"""Calibrated thresholds for pure abnormal-market-event detectors.

All numeric and textual policy lives here so ``detectors.py`` stays I/O-free
and free of scattered literals. Values are calibrated against NSE cash, F&O
and option-chain captures (including the 30 Dec 2026 CUPID session).
"""

from __future__ import annotations

THRESHOLDS: dict[str, object] = {
    # Core calibrated thresholds (contract).
    "MIN_ABS_CHANGE_PCT": 8.0,
    "MIN_REL_VOLUME": 3.0,
    "MAX_BUY_SHARE_RATIO": 0.02,
    "MIN_QUEUE_VS_AVG_MIN_VOL": 10.0,
    "MIN_QUEUE_SHARES": 500000,
    "MIN_CIRCUIT_STEPS": 2,
    "MIN_PE_STRIKES": 2,
    "MIN_PE_BID_LOTS": 50,
    "MIN_PE_LTP_MULTIPLE": 5.0,
    "CE_OI_WALL_RATIO": 3.0,
    "MIN_VWAP_DISLOCATION_PCT": -10.0,
    "LOT_SIZE_FNO": 1200,
    "MAX_LATENCY_SEC": 30,
    # Circuit lock corroboration.
    "CIRCUIT_PRICE_TOLERANCE_PCT": 0.5,
    "CIRCUIT_LOCK_SEVERE_DROP_PCT": 20.0,
    "CIRCUIT_LOCK_CRITICAL_DROP_PCT": 10.0,
    # Queue imbalance severity tiers.
    "QUEUE_CRITICAL_SHARES": 10000000,
    "QUEUE_HIGH_SHARE_RATIO": 0.995,
    # VWAP dislocation severity tier.
    "VWAP_CRITICAL_MULTIPLE": 2.0,
    # 1m candle plateau / circuit-step detection.
    "CIRCUIT_BAND_PCTS": (5, 10, 15, 20, 28),
    "STEP_FLAT_RANGE_PCT": 2.0,
    "STEP_CLUSTER_TOL_PCT": 0.5,
    "STEP_MIN_GAP_PCT": 1.0,
    "STEP_MIN_DROP_FROM_PREV_CLOSE_PCT": 5.0,
    "STEP_CRITICAL_COUNT": 4,
    # Option chain walls / one-sided quotes.
    "MIN_CE_WALL_OI_LOTS": 100,
    "PE_ZERO_ASK_TOLERANCE": 0.0,
    "PE_ONESIDED_CRITICAL_STRIKES": 3,
    # Positioning flow.
    "MIN_BEARISH_LEAN_PCT": 60.0,
    "BEARISH_INITIATED_CRITICAL_CR": -100.0,
    # Market-context isolation.
    "BENCHMARK_STRONG_UP_PCT": 0.5,
    # Anomaly scoring.
    "SCORE_SEVERITY_POINTS": {
        "info": 5,
        "warning": 15,
        "high": 30,
        "critical": 50,
    },
    "SCORE_REL_VOLUME_BONUS": 5,
    "SCORE_CAP": 100,
    "SCORE_CRITICAL_MIN": 70,
    "SCORE_HIGH_MIN": 45,
    "SCORE_WARNING_MIN": 10,
    # Mandatory caveats (honest-provenance contract).
    "DEBUT_BASELINE_CAVEAT": (
        "debut_baseline: prev_oi=0 means all OI is fresh, "
        "not pre-existing short buildup"
    ),
    "ZERO_ASK_CAVEAT": (
        "zero_ask_unconfirmed: absent ask quote is not a circuit lock; "
        "option circuit limits were not confirmed"
    ),
    "STEP_INFERENCE_CAVEAT": (
        "step_inference: flat 1m price plateaus are consistent with lower "
        "bands, not confirmed exchange circuit limits"
    ),
    "OI_RATIO_CAVEAT": (
        "oi_ratio_only: CE/PE open-interest ratio describes resting option "
        "OI, not confirmed writer identity"
    ),
    "CASH_BOOK_CAVEAT": (
        "cash_book_only: resting cash order-book imbalance is not derivative "
        "positioning"
    ),
    "DELAYED_FEED_CAVEAT": "delayed_feed: source marks this snapshot as delayed",
    "STALE_LATENCY_CAVEAT": "stale_latency: latency_seconds exceeds MAX_LATENCY_SEC",
    "MISSING_PROVENANCE_CAVEAT": (
        "provenance_incomplete: source or as_of is missing from the quote"
    ),
    "NO_AVG_VOLUME_CAVEAT": (
        "avg_minute_volume_unavailable: queue versus average minute volume "
        "could not be verified"
    ),
    "MARKET_CONTEXT_CAVEAT_PREFIX": "market_context:",
}

__all__ = ["THRESHOLDS"]
