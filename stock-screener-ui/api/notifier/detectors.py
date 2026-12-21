"""Pure notifier detectors (PLAN §1/§2.2/§5.1 MVP).

Every function is pure: ``(prev_state, current_inputs, now) -> (new_state,
[candidate events])`` with no I/O and no clock reads (``now`` is passed in).
Candidate events are plain dicts the service layer persists through
``service.create_event`` (insert-or-ignore on the unique ``dedupe_key``).

MVP scope per PLAN §5.1:
  #1 sector turn          -> detect_sector_turn
  #3 52W touch + EOD      -> detect_52w_touch / detect_52w_eod_reconcile
  #5 price move           -> detect_price_move
  #6 index move           -> detect_index_move (phase-2 emission; samples
                             market_ticker ``change_percent`` every tick)
  #7/#8 pattern failed / breakout -> detect_pattern_transitions
  #2 sector velocity      -> detect_sector_velocity_spike (pure; service
                             emission gated by VELOCITY_ENABLED)
  #4 volume spike         -> detect_volume_spike (India universes only;
                             the ₹ value gate is INR-denominated)
  #9/#10 S/R touch/break  -> detect_sr_levels (single entry; the
                             detect_sr_touch / detect_sr_break wrappers are
                             dispatch views that also advance state)
Not in MVP: #11 legacy cutover.

Universe parameterisation (V534 prep): the currency-denominated thresholds
and session clocks diverge per universe (india: INR/IST, us: USD/ET), so the
snapshot-driven detectors take an optional keyword-only ``universe="india"``
resolved through :data:`UNIVERSE_PARAMS`. The default preserves the original
INR behaviour exactly, so pre-existing callers and tests are untouched.
Velocity persistence (V532): emission needs 2 consecutive qualifying ticks
in the same direction, with pending reset on every non-confirming tick.
"""

from __future__ import annotations

import hashlib
import json
import math
import statistics
from dataclasses import dataclass
from datetime import datetime, timedelta, tzinfo
from typing import Any, Mapping, Optional
from zoneinfo import ZoneInfo

import config

IST = config.IST
# Mirrors market_data.providers.sessions.ET / OPEN_TIME (09:30 ET). Kept as a
# local stdlib constant so this pure module needs no cross-package import.
ET = ZoneInfo("America/New_York")

__all__ = [
    "UniverseParams",
    "UNIVERSE_PARAMS",
    "normalize_universe",
    "params_for_universe",
    "SECTOR_TURN_MIN_SIGNED_INR",
    "SECTOR_TURN_MIN_SIGNED_BY_UNIVERSE",
    "SECTOR_TURN_DEADBAND_EXIT_INR",
    "SECTOR_TURN_DEADBAND_EXIT_BY_UNIVERSE",
    "SECTOR_TURN_CONFIRM_TICKS",
    "SECTOR_TURN_LOCKOUT_SEC",
    "SECTOR_TURN_WARMUP_SAMPLES",
    "SECTOR_TURN_WARMUP_MIN_SEC",
    "SECTOR_TURN_HIGH_SIGNED_INR",
    "SECTOR_TURN_HIGH_SIGNED_BY_UNIVERSE",
    "SECTOR_TURN_HIGH_TURNOVER_INR",
    "SECTOR_TURN_HIGH_TURNOVER_BY_UNIVERSE",
    "SECTOR_MEDIAN_STRONG_PCT",
    "SECTOR_SAMPLE_CAP",
    "NIFTY500_MOVE_5M_PCT",
    "PRICE_MOVE_1M_PCT",
    "PRICE_MOVE_5M_PCT",
    "PRICE_MOVE_DAY_PCT",
    "PRICE_MOVE_RETREAT_FRACTION",
    "PRICE_MOVE_1M_COOLDOWN_SEC",
    "PRICE_MOVE_COOLDOWN_SEC",
    "PRICE_MOVE_DAY_EXEMPT_MIN",
    "PRICE_MOVE_MIN_VALUE_TRADED_INR",
    "PRICE_MOVE_MAX_EMITS_PER_DAY",
    "VOLUME_SPIKE_RELVOL_MIN",
    "VOLUME_SPIKE_REARM_RELVOL",
    "VOLUME_SPIKE_MIN_VALUE_TRADED_INR",
    "VOLUME_SPIKE_MIN_ABS_CHANGE_PCT",
    "VOLUME_SPIKE_COOLDOWN_SEC",
    "VOLUME_SPIKE_WARNING_RELVOL",
    "VOLUME_SPIKE_DEDUPE_BUCKET_SEC",
    "SESSION_OPEN_IST",
    "SESSION_OPEN_ET",
    "INDEX_MOVE_5M_PCT",
    "INDEX_MOVE_REARM_PCT",
    "INDEX_MOVE_DAY_PCT",
    "INDEX_MOVE_COOLDOWN_SEC",
    "INDEX_MOVE_DAY_EXEMPT_MIN",
    "INDEX_MOVE_CONFIRM_TICKS",
    "INDEX_MOVE_WINDOW_SEC",
    "INDEX_MOVE_BASELINE_TOLERANCE_SEC",
    "INDEX_MOVE_SAMPLE_CAP",
    "INDEX_SESSION_OPEN_IST",
    "INDEX_SESSION_CLOSE_IST",
    "VELOCITY_WINDOW_SEC",
    "VELOCITY_MIN_SAMPLES",
    "VELOCITY_MULT",
    "VELOCITY_REARM_MULT",
    "VELOCITY_MIN_DELTA_INR",
    "VELOCITY_MIN_DELTA_BY_UNIVERSE",
    "VELOCITY_HIGH_MIN_DELTA_INR",
    "VELOCITY_HIGH_MIN_DELTA_BY_UNIVERSE",
    "VELOCITY_TURNOVER_RELVOL_MIN",
    "VELOCITY_TURNOVER_RATIO_MIN",
    "VELOCITY_COOLDOWN_SEC",
    "VELOCITY_DISABLE_FIRST_SEC",
    "VELOCITY_CONFIRM_TICKS",
    "VELOCITY_PENDING_TTL_SEC",
    "VELOCITY_HIGH_MULT",
    "PATTERN_BREAKOUT_MIN_SCORE",
    "PATTERN_BREAKOUT_HIGH_SCORE",
    "PATTERN_VANISHED_MIN_COVERAGE",
    "SR_TOUCH_BAND_PCT",
    "SR_ZONE_EXPAND_PCT",
    "SR_MIN_STRENGTH",
    "SR_EXIT_WIDTH_PCT",
    "SR_TOUCH_COOLDOWN_SEC",
    "SR_WARNING_TOUCHES",
    "SR_BREAK_BEYOND_PCT",
    "SR_BREAK_CONFIRM_TICKS",
    "SR_BREAK_COOLDOWN_SEC",
    "SR_HIGH_MIN_STRENGTH",
    "SR_TIMEFRAME",
    "SR_NEAR_PCT",
    "SR_STALE_MAX_AGE_SEC",
    "level_key_of",
    "sr_state_key",
    "eligible_levels",
    "sr_is_near",
    "detect_sr_levels",
    "detect_sr_touch",
    "detect_sr_break",
    "detect_sector_turn",
    "detect_sector_velocity_spike",
    "detect_price_move",
    "detect_nifty500_move",
    "canonical_index_id",
    "detect_index_move",
    "detect_volume_spike",
    "detect_52w_touch",
    "detect_52w_eod_reconcile",
    "pattern_identity",
    "detect_pattern_transitions",
    "detect_pattern_trigger_cross",
    "WATCH_PRICE_COOLDOWN_SEC",
    "WATCH_SMA_COOLDOWN_SEC",
    "WATCH_PRICE_DEFAULT_SEVERITY",
    "WATCH_SMA_DEFAULT_SEVERITY",
    "WATCH_SMA_DEFAULT_PERIOD",
    "WATCH_SMA_DEFAULT_HYSTERESIS_PCT",
    "detect_watch_price",
    "detect_watch_pct_move",
    "detect_watch_sma_daily",
    "WATCH_SMA_COMPLETED_SOURCE",
    "WATCH_SMA_TIMEFRAME_MINUTES",
    "watch_sma_completed_bars",
    "detect_watch_sma_completed",
    "INDEX_LEVEL_COOLDOWN_SEC",
    "INDEX_LEVEL_DEFAULT_COOLDOWN_SEC",
    "INDEX_LEVEL_DEFAULT_SEVERITY",
    "detect_index_level_cross",
    "index_level_fingerprint",
    "CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT",
    "CONSTITUENT_MOVE_MAX_THRESHOLD_PCT",
    "CONSTITUENT_MOVE_WINDOW_MIN",
    "CONSTITUENT_MOVE_SUPPORTED_WINDOWS",
    "CONSTITUENT_MOVE_COOLDOWN_SEC",
    "CONSTITUENT_MOVE_MAX_EMITS_PER_TICK",
    "CONSTITUENT_MOVE_MAX_EVALUATED_PER_TICK",
    "CONSTITUENT_MOVE_DEFAULT_SEVERITY",
    "index_constituent_fingerprint",
    "detect_constituent_move",
]

# --------------------------------------------------------------------------- #
# Universe parameters (V534 prep; probe math in the V534 DESIGN artifact)
# --------------------------------------------------------------------------- #
# Canonical parameter keys are "india" and "us". Snapshot universe ids map
# onto them: every India ticker universe (all_equity, nifty50, ..., nse_fo)
# shares the india row, mirroring api/market_screen/config.py's tv_market
# split (india -> INR/IST, america -> USD/ET). "america" is the *TradingView
# market* name, not a snapshot universe (it 400s on /api/market/snapshot), so
# it is rejected here rather than silently accepted. An empty/None universe
# resolves to india: that is the backward-compatible default every
# pre-existing caller relies on. Any other unknown value raises ValueError —
# silently applying ₹50 cr numbers to USD data (or $150M to INR data) would
# under-/over-alert by ~3x with no signal.
_INDIA_UNIVERSES = frozenset(
    {
        "india",
        "all_equity",
        "nifty50",
        "nifty100",
        "nifty200",
        "nifty500",
        "banknifty",
        "sensex",
        "nse_fo",
    }
)
_US_UNIVERSES = frozenset({"us", "usa"})


@dataclass(frozen=True)
class UniverseParams:
    """Per-universe currency, session clock and currency-denominated gates."""

    key: str  # canonical: "india" | "us"
    currency: str  # "INR" | "USD"
    tz: tzinfo
    session_open_local: tuple[int, int]
    sector_turn_min_signed: float
    sector_turn_deadband_exit: float
    sector_turn_high_signed: float
    sector_turn_high_turnover: float
    velocity_min_delta: float
    velocity_high_min_delta: float
    # Explicit data-availability gates (today these are data-absence facts,
    # PROBE.md §2/§3: the 52W bulk carries India rows only and no US pattern
    # universe is registered). The flags make the no-op a stated decision in
    # the service instead of a silent reliance on empty reference sets.
    week52_enabled: bool
    patterns_enabled: bool


def normalize_universe(universe: Optional[str]) -> str:
    """Map a snapshot universe id onto its canonical parameter key."""
    raw = (universe or "india").strip().lower()
    if raw in _INDIA_UNIVERSES:
        return "india"
    if raw in _US_UNIVERSES:
        return "us"
    raise ValueError(
        f"unknown universe {universe!r}; expected an india universe "
        f"(e.g. 'all_equity') or 'us'"
    )


UNIVERSE_PARAMS: dict[str, UniverseParams] = {
    "india": UniverseParams(
        key="india",
        currency="INR",
        tz=IST,
        session_open_local=(9, 15),
        sector_turn_min_signed=500_000_000,  # ₹50 cr
        sector_turn_deadband_exit=250_000_000,  # ₹25 cr (0.5x entry)
        sector_turn_high_signed=5_000_000_000,  # ₹500 cr (10x entry)
        sector_turn_high_turnover=50_000_000_000,  # ₹5,000 cr (10x high signed)
        velocity_min_delta=250_000_000,  # ₹25 cr
        velocity_high_min_delta=1_000_000_000,  # ₹100 cr (4x min delta)
        week52_enabled=True,
        patterns_enabled=True,
    ),
    "us": UniverseParams(
        key="us",
        currency="USD",
        tz=ET,
        session_open_local=(9, 30),
        # $150M: inside the probe's $100-250M band, ~15% of the |$-0.97B|
        # signed median; keeps both near-zero probe candidates sub-threshold
        # (Miscellaneous +$13.3M, Process Industries -$115.6M).
        sector_turn_min_signed=150_000_000,
        sector_turn_deadband_exit=75_000_000,  # 0.5x entry, as india
        sector_turn_high_signed=1_500_000_000,  # 10x entry, as india
        sector_turn_high_turnover=15_000_000_000,  # 10x high signed, as india
        # $100M floor (PROBE-recommended minimum): ~2.8x the median 67 s
        # |delta| $35.2M; the 3x-median + turnover-relvol gates dominate for
        # typical sectors — this floor guards quiet sectors only.
        velocity_min_delta=100_000_000,
        velocity_high_min_delta=400_000_000,  # 4x min delta, as india
        week52_enabled=False,
        patterns_enabled=False,
    ),
}


def params_for_universe(universe: Optional[str] = "india") -> UniverseParams:
    """Resolve (and validate) the parameter row for a universe id."""
    return UNIVERSE_PARAMS[normalize_universe(universe)]


# Per-universe threshold maps; the *_INR scalars below are the india entries,
# kept under their original names for catalog.py and existing tests.
SECTOR_TURN_MIN_SIGNED_BY_UNIVERSE = {
    key: p.sector_turn_min_signed for key, p in UNIVERSE_PARAMS.items()
}
SECTOR_TURN_DEADBAND_EXIT_BY_UNIVERSE = {
    key: p.sector_turn_deadband_exit for key, p in UNIVERSE_PARAMS.items()
}
SECTOR_TURN_HIGH_SIGNED_BY_UNIVERSE = {
    key: p.sector_turn_high_signed for key, p in UNIVERSE_PARAMS.items()
}
SECTOR_TURN_HIGH_TURNOVER_BY_UNIVERSE = {
    key: p.sector_turn_high_turnover for key, p in UNIVERSE_PARAMS.items()
}
VELOCITY_MIN_DELTA_BY_UNIVERSE = {
    key: p.velocity_min_delta for key, p in UNIVERSE_PARAMS.items()
}
VELOCITY_HIGH_MIN_DELTA_BY_UNIVERSE = {
    key: p.velocity_high_min_delta for key, p in UNIVERSE_PARAMS.items()
}

# --- #1 sector turn (PLAN §1 row 1) -----------------------------------------
SECTOR_TURN_MIN_SIGNED_INR = SECTOR_TURN_MIN_SIGNED_BY_UNIVERSE["india"]  # ₹50 cr
SECTOR_TURN_DEADBAND_EXIT_INR = SECTOR_TURN_DEADBAND_EXIT_BY_UNIVERSE["india"]  # ₹25 cr
SECTOR_TURN_CONFIRM_TICKS = 3  # at a 30 s tick this is >= 90 s sustained
SECTOR_TURN_LOCKOUT_SEC = 600  # 10 min opposite-flip lockout after firing
SECTOR_TURN_WARMUP_SAMPLES = 20
SECTOR_TURN_WARMUP_MIN_SEC = 600  # 10 min of session data before any turn emits
SECTOR_TURN_HIGH_SIGNED_INR = SECTOR_TURN_HIGH_SIGNED_BY_UNIVERSE["india"]  # ₹500 cr
SECTOR_TURN_HIGH_TURNOVER_INR = SECTOR_TURN_HIGH_TURNOVER_BY_UNIVERSE["india"]  # ₹5,000 cr
SECTOR_MEDIAN_STRONG_PCT = 0.15
SECTOR_SAMPLE_CAP = 120  # ~60 min at a 30 s tick (PLAN §2.2)

# --- #5 price move (PLAN §1 row 5) ------------------------------------------
PRICE_MOVE_1M_PCT = 0.5  # watch-only leg (pct_move_1m); global detector stays 5m/day
PRICE_MOVE_5M_PCT = 3.0
PRICE_MOVE_DAY_PCT = 5.0
PRICE_MOVE_RETREAT_FRACTION = 0.6  # re-arm below 1.8% (5m) / 3.0% (day)
PRICE_MOVE_1M_COOLDOWN_SEC = 300  # 1m moves fast: 5 min, not the 5m/day 15 min
PRICE_MOVE_COOLDOWN_SEC = 900  # 15 min
PRICE_MOVE_DAY_EXEMPT_MIN = 30  # day-move threshold exempt in first 30 min
PRICE_MOVE_MIN_VALUE_TRADED_INR = 1_00_00_000  # ₹1 cr (5m-leg liquidity floor, india)
PRICE_MOVE_MAX_EMITS_PER_DAY = 3  # global price_move emits per symbol per day
NIFTY500_MOVE_5M_PCT = 0.3  # default; service env NOTIFIER_NIFTY500_MOVE_5M_PCT overrides
SESSION_OPEN_IST = (9, 15)
SESSION_OPEN_ET = (9, 30)  # mirrors market_data.providers.sessions.OPEN_TIME

# --- #6 index move (PLAN §1 row 6; phase-2 emission) -------------------------
INDEX_MOVE_5M_PCT = 0.40  # Δchange_percent (pp) over 5 min
INDEX_MOVE_REARM_PCT = 0.20  # |Δ5m| below this re-arms
INDEX_MOVE_DAY_PCT = 1.5  # |change_percent| first-cross-today threshold
INDEX_MOVE_COOLDOWN_SEC = 900  # 15 min (catalog cooldown_sec)
INDEX_MOVE_DAY_EXEMPT_MIN = 30  # day trigger exempt in first 30 min (price_move parity)
INDEX_MOVE_CONFIRM_TICKS = 2  # sustained ticks at a 30 s cadence ~= 60 s
INDEX_MOVE_WINDOW_SEC = 300  # 5 min lookback
INDEX_MOVE_BASELINE_TOLERANCE_SEC = 90  # baseline may be at most 3 ticks older than 300 s
INDEX_MOVE_SAMPLE_CAP = 40  # ~20 min at a 30 s tick; only the 5 min window is read
INDEX_SESSION_OPEN_IST = (9, 15)
INDEX_SESSION_CLOSE_IST = (15, 30)

_INDEX_ALIASES = {
    "NSEI": "NIFTY",
    "NSEBANK": "BANKNIFTY",
    "CNX500": "NIFTY500",
}

# --- #4 volume spike (PLAN §1 row 4) ----------------------------------------
VOLUME_SPIKE_RELVOL_MIN = 5.0
VOLUME_SPIKE_REARM_RELVOL = 3.0  # hysteresis exit: re-arm strictly below this
VOLUME_SPIKE_MIN_VALUE_TRADED_INR = 100_000_000  # ₹10 cr
VOLUME_SPIKE_MIN_ABS_CHANGE_PCT = 1.0
VOLUME_SPIKE_COOLDOWN_SEC = 1800  # 30 min
VOLUME_SPIKE_WARNING_RELVOL = 8.0  # info below this, warning at/above
VOLUME_SPIKE_DEDUPE_BUCKET_SEC = 300  # mirrors price_move's 5 min bucket

# --- #2 sector velocity (PLAN §1 row 2; service emission gated) ------------
VELOCITY_WINDOW_SEC = 300  # 5 min
VELOCITY_MIN_SAMPLES = 20
VELOCITY_MULT = 3.0
VELOCITY_REARM_MULT = 1.5
VELOCITY_MIN_DELTA_INR = VELOCITY_MIN_DELTA_BY_UNIVERSE["india"]  # ₹25 cr
VELOCITY_HIGH_MIN_DELTA_INR = VELOCITY_HIGH_MIN_DELTA_BY_UNIVERSE["india"]  # ₹100 cr
VELOCITY_TURNOVER_RELVOL_MIN = 1.0  # turnover pace at/above its trailing median (V702; was 2.0)
VELOCITY_TURNOVER_RATIO_MIN = 0.10  # turnover_delta5 / |delta5| floor: blocks signed level-steps with negligible turnover corroboration
VELOCITY_COOLDOWN_SEC = 1800  # 30 min
VELOCITY_DISABLE_FIRST_SEC = 1800  # first 30 min of session: no baseline
VELOCITY_CONFIRM_TICKS = 2  # consecutive qualifying 30 s ticks before emit (~60 s)
VELOCITY_PENDING_TTL_SEC = VELOCITY_WINDOW_SEC  # pending older than this cannot confirm
VELOCITY_HIGH_MULT = 5.0

# --- #7/#8 patterns (PLAN §1 rows 7-8) --------------------------------------
PATTERN_BREAKOUT_MIN_SCORE = 50
PATTERN_BREAKOUT_HIGH_SCORE = 70
PATTERN_VANISHED_MIN_COVERAGE = 0.95

# --- #9/#10 S/R touch/break (PLAN §1 rows 9-10; V509 draft, R1-R4 ratified) --
SR_TOUCH_BAND_PCT = 0.25  # horizontal band: +/-0.25% of level price
SR_ZONE_EXPAND_PCT = 0.1  # zone band: [bottom-0.1%, top+0.1%] (%-of-bound)
SR_MIN_STRENGTH = 0.5  # R1: PLAN-literal; strength=None excluded by default
SR_EXIT_WIDTH_PCT = 0.40  # R2: re-arm band expands outward 0.40%/side
SR_TOUCH_COOLDOWN_SEC = 3600
SR_WARNING_TOUCHES = 3
SR_BREAK_BEYOND_PCT = 0.25  # close beyond far edge by >= 0.25%
SR_BREAK_CONFIRM_TICKS = 2  # sustained 2 consecutive ticks
SR_BREAK_COOLDOWN_SEC = 3600
SR_HIGH_MIN_STRENGTH = 0.75
SR_TIMEFRAME = "1D"
SR_NEAR_PCT = 2.0  # service-side state-write prefilter only (see sr_is_near)
SR_STALE_MAX_AGE_SEC = 120  # mirrors service.STALE_MAX_AGE_SEC

_US_MARKETS = {"us", "usa", "america"}


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #
def _finite(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _sign(value: Optional[float]) -> int:
    if value is None or value == 0:
        return 0
    return 1 if value > 0 else -1


def _ist_dt(now: datetime) -> datetime:
    if now.tzinfo is None or now.utcoffset() is None:
        return now.replace(tzinfo=IST)
    return now.astimezone(IST)


def _iso(dt: datetime) -> str:
    return _ist_dt(dt).isoformat()


def _parse_iso(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return _ist_dt(parsed)


def _cr(inr: float) -> str:
    return f"{inr / 1e7:,.0f}"


def _local_dt(now: datetime, tz: tzinfo) -> datetime:
    """Express ``now`` in ``tz``; a naive input is wall time in ``tz``.

    The naive convention matches market_data.providers.sessions.now_et and
    the existing _ist_dt, generalised per universe.
    """
    if now.tzinfo is None or now.utcoffset() is None:
        return now.replace(tzinfo=tz)
    return now.astimezone(tz)


def _fmt_money(value: float, params: UniverseParams) -> str:
    """Human money text in the universe's own currency (body copy only)."""
    if params.currency == "INR":
        return f"₹{_cr(value)} cr"
    if abs(value) >= 1e9:
        return f"${value / 1e9:,.2f}B"
    return f"${value / 1e6:,.1f}M"


def _candidate(
    *,
    now: datetime,
    event_type: str,
    entity_kind: str,
    entity_id: str,
    direction: Optional[str],
    severity: str,
    title: str,
    body: str,
    payload: dict,
    dedupe_key: str,
    symbol: Optional[str] = None,
    sector: Optional[str] = None,
    source_job_id: Optional[str] = None,
) -> dict:
    return {
        "event_type": event_type,
        "entity_kind": entity_kind,
        "entity_id": entity_id,
        "symbol": symbol,
        "sector": sector,
        "direction": direction,
        "severity": severity,
        "title": title[:200],
        "body": body[:500],
        "payload": payload,
        "dedupe_key": dedupe_key,
        "source_job_id": source_job_id,
        "occurred_at": now,
    }


def _copy_sector_state(prev_state: Optional[Mapping[str, Any]], today: str) -> dict:
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if state.get("date") != today:
        state = {"date": today}
    samples = state.get("samples")
    state["samples"] = list(samples) if isinstance(samples, list) else []
    return state


# --------------------------------------------------------------------------- #
# #1 Sector turn
# --------------------------------------------------------------------------- #
def detect_sector_turn(
    prev_state: Optional[Mapping[str, Any]],
    sector_row: Mapping[str, Any],
    now: datetime,
    *,
    universe: str = "india",
) -> tuple[dict, list[dict]]:
    """Confirmed-sign state machine per sector (PLAN §1 #1).

    A flip fires only when a candidate sign opposite the last *confirmed*
    sign persists for 3 ticks beyond the per-universe deadband (₹50 cr
    india / $150M us, with a same-sign median), never against a 1-tick blip.
    First confirmation seeds silently; nothing emits before warm-up
    (20 samples / 10 min), and a sustained opposite candidate seen during
    warm-up or the 10 min lockout is discarded (it must re-sustain
    afterwards) rather than silently flipping the confirmed sign.
    """
    params = params_for_universe(universe)
    now_ist = _ist_dt(now)
    # Session-local date: an ET session spans IST midnight, so the IST date
    # would roll (and reset warm-up) mid-session for the us universe.
    today = _local_dt(now, params.tz).date().isoformat()
    state = _copy_sector_state(prev_state, today)
    sector = str(sector_row.get("sector") or "").strip()
    signed = _finite(sector_row.get("signed_turnover"))
    if not sector or signed is None:
        return state, []
    turnover = _finite(sector_row.get("turnover")) or 0.0
    median = _finite(sector_row.get("median_change"))

    samples = state["samples"]
    samples.append([_iso(now_ist), signed, turnover])
    if len(samples) > SECTOR_SAMPLE_CAP:
        del samples[: len(samples) - SECTOR_SAMPLE_CAP]

    first_at = _parse_iso(samples[0][0]) if samples else None
    span_sec = (now_ist - first_at).total_seconds() if first_at else 0.0
    warm = (
        len(samples) >= SECTOR_TURN_WARMUP_SAMPLES
        and span_sec >= SECTOR_TURN_WARMUP_MIN_SEC
    )

    candidate_sign = state.get("candidate_sign")
    candidate_count = int(state.get("candidate_count") or 0)
    candidate_since = state.get("candidate_since")

    if abs(signed) < params.sector_turn_deadband_exit:
        candidate_sign, candidate_count, candidate_since = None, 0, None
    else:
        raw_sign = _sign(signed)
        # Median must agree in sign. The |median| >= 0.15% strong-median
        # clause only ever confirms that same-sign read (an opposite-sign
        # strong median is evidence against the candidate, not for it).
        median_ok = (
            median is not None
            and _sign(median) == raw_sign
            and (abs(median) >= SECTOR_MEDIAN_STRONG_PCT or _sign(median) == raw_sign)
        )
        if abs(signed) >= params.sector_turn_min_signed and median_ok:
            if candidate_sign == raw_sign:
                candidate_count += 1
            else:
                candidate_sign, candidate_count, candidate_since = (
                    raw_sign,
                    1,
                    _iso(now_ist),
                )
        # Between the exit and entry deadbands, or median disagreement: hold
        # the candidate (PLAN resets the count only below the exit deadband).

    candidates: list[dict] = []
    confirmed_sign = state.get("confirmed_sign")
    if candidate_sign is not None and candidate_count >= SECTOR_TURN_CONFIRM_TICKS:
        since_iso = candidate_since or _iso(now_ist)
        if confirmed_sign is None:
            confirmed_sign = candidate_sign
            state["confirmed_sign"] = confirmed_sign
            state["confirmed_since"] = since_iso
            candidate_sign, candidate_count, candidate_since = None, 0, None
        elif candidate_sign == confirmed_sign:
            candidate_sign, candidate_count, candidate_since = None, 0, None
        else:
            lockout_until = _parse_iso(state.get("lockout_until"))
            if lockout_until is not None and now_ist < lockout_until:
                candidate_sign, candidate_count, candidate_since = None, 0, None
            elif not warm:
                candidate_sign, candidate_count, candidate_since = None, 0, None
            else:
                direction = "bullish" if candidate_sign > 0 else "bearish"
                epoch = int((_parse_iso(since_iso) or now_ist).timestamp())
                severity = (
                    "high"
                    if abs(signed) >= params.sector_turn_high_signed
                    and turnover >= params.sector_turn_high_turnover
                    else "warning"
                )
                candidates.append(
                    _candidate(
                        now=now_ist,
                        event_type=(
                            "sector_turn_bullish"
                            if candidate_sign > 0
                            else "sector_turn_bearish"
                        ),
                        entity_kind="sector",
                        entity_id=sector,
                        sector=sector,
                        direction=direction,
                        severity=severity,
                        title=f"{sector} turned {direction}",
                        body=(
                            f"{sector} signed turnover flipped {direction}: "
                            f"{_fmt_money(signed, params)} signed on "
                            f"{_fmt_money(turnover, params)} turnover "
                            f"(median {_finite(median) or 0:+.2f}%)."
                        ),
                        payload={
                            "signed_turnover": signed,
                            "turnover": turnover,
                            "median_change": median,
                            "previous_confirmed_sign": confirmed_sign,
                            "new_confirmed_sign": candidate_sign,
                            "candidate_since": since_iso,
                            "confirm_ticks": SECTOR_TURN_CONFIRM_TICKS,
                            "universe": params.key,
                            "currency": params.currency,
                            **(
                                {"deadband_inr": params.sector_turn_min_signed}
                                if params.currency == "INR"
                                else {"deadband_usd": params.sector_turn_min_signed}
                            ),
                            "samples": len(samples),
                        },
                        dedupe_key=(
                            f"sector_turn:{sector}:{direction}:{today}:{epoch}"
                        ),
                    )
                )
                state["confirmed_sign"] = candidate_sign
                state["confirmed_since"] = since_iso
                state["lockout_until"] = _iso(
                    now_ist + timedelta(seconds=SECTOR_TURN_LOCKOUT_SEC)
                )
                confirmed_sign = candidate_sign
                candidate_sign, candidate_count, candidate_since = None, 0, None

    state["candidate_sign"] = candidate_sign
    state["candidate_count"] = candidate_count
    state["candidate_since"] = candidate_since
    state["confirmed_sign"] = confirmed_sign
    return state, candidates


# --------------------------------------------------------------------------- #
# #2 Sector velocity (pure math; service emission gated by VELOCITY_ENABLED)
# --------------------------------------------------------------------------- #
def _sample_at_or_before(samples: list, when: datetime) -> Optional[tuple]:
    found = None
    for sample in samples:
        if not isinstance(sample, (list, tuple)) or len(sample) < 3:
            continue
        ts = _parse_iso(str(sample[0]))
        if ts is not None and ts <= when:
            found = (ts, _finite(sample[1]), _finite(sample[2]))
    return found


def _trailing_deltas(samples: list, *, index: int) -> tuple[Optional[float], ...]:
    """(signed, turnover) deltas over the trailing 5 min ending at samples[index]."""
    entry = samples[index]
    ts = _parse_iso(str(entry[0]))
    if ts is None:
        return None, None
    prior = _sample_at_or_before(samples[:index], ts - timedelta(seconds=VELOCITY_WINDOW_SEC))
    if prior is None:
        return None, None
    signed_now, turnover_now = _finite(entry[1]), _finite(entry[2])
    if signed_now is None or prior[1] is None:
        return None, None
    turnover_delta = None
    if turnover_now is not None and prior[2] is not None:
        turnover_delta = turnover_now - prior[2]
    return signed_now - prior[1], turnover_delta


def _reset_vel_pending(state: dict) -> None:
    state["vel_pending"] = {}


def _vel_pending(state: Mapping[str, Any]) -> dict:
    """Normalized pending candidate; corrupt/foreign shapes read as empty.

    Shape-valid counts are clamped to ``VELOCITY_CONFIRM_TICKS`` at read so a
    seeded ``count >= CONFIRM`` cannot inflate ``pending_count`` past the
    confirmation threshold (V546 minor).
    """
    pending = state.get("vel_pending")
    if not isinstance(pending, Mapping):
        return {}
    direction = pending.get("dir")
    count = pending.get("count")
    first_seen = _parse_iso(pending.get("first_seen"))
    if (
        direction not in ("bullish", "bearish")
        or isinstance(count, bool)
        or not isinstance(count, int)
        or count < 1
        or first_seen is None
    ):
        return {}
    return {
        "dir": direction,
        "count": min(count, VELOCITY_CONFIRM_TICKS),
        "first_seen": _iso(first_seen),
    }


def detect_sector_velocity_spike(
    prev_state: Optional[Mapping[str, Any]],
    sector_row: Mapping[str, Any],
    now: datetime,
    *,
    samples: Optional[list] = None,
    universe: str = "india",
) -> tuple[dict, list[dict]]:
    """Velocity spike over a trailing 5 min vs the trailing median (PLAN §1 #2).

    Emission needs ``VELOCITY_CONFIRM_TICKS`` consecutive qualifying ticks in
    the same direction (pending state in ``vel_pending``); a non-qualifying
    tick, a direction flip, stale pending, or a warm-up tick resets the
    count. The turnover relvol is the current 5 min turnover delta over the
    median prior 5 min turnover delta; qualifying also needs
    turnover_delta5 / |delta5| >= VELOCITY_TURNOVER_RATIO_MIN, so a signed
    level step with negligible turnover corroboration cannot confirm.
    Disabled for the first 30 min of the
    session and until >= 20 trailing 5 min deltas exist; pending counts
    only post-warm-up ticks. The absolute min-delta floor and high-severity
    floor resolve per universe (₹25 cr / ₹100 cr india, $100M / $400M us).
    """
    params = params_for_universe(universe)
    now_ist = _ist_dt(now)
    today = _local_dt(now, params.tz).date().isoformat()
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if state.get("date") != today:
        state = {"date": today}
    sector = str(sector_row.get("sector") or "").strip()
    signed = _finite(sector_row.get("signed_turnover"))
    if not sector or signed is None:
        _reset_vel_pending(state)
        return state, []
    turnover = _finite(sector_row.get("turnover")) or 0.0

    merged = list(samples) if samples is not None else list(state.get("samples") or [])
    if not merged or _parse_iso(str(merged[-1][0])) != now_ist:
        merged.append([_iso(now_ist), signed, turnover])
    state["samples"] = merged[-SECTOR_SAMPLE_CAP:]

    first_at = _parse_iso(str(merged[0][0])) if merged else None
    span_sec = (now_ist - first_at).total_seconds() if first_at else 0.0
    if span_sec < VELOCITY_DISABLE_FIRST_SEC:
        _reset_vel_pending(state)
        return state, []

    signed_deltas: list[float] = []
    turnover_deltas: list[float] = []
    for idx in range(len(merged) - 1):
        delta_signed, delta_turnover = _trailing_deltas(merged, index=idx)
        if delta_signed is not None:
            signed_deltas.append(abs(delta_signed))
        if delta_turnover is not None and delta_turnover > 0:
            turnover_deltas.append(delta_turnover)
    if len(signed_deltas) < VELOCITY_MIN_SAMPLES or not turnover_deltas:
        _reset_vel_pending(state)
        return state, []

    delta5, turnover_delta5 = _trailing_deltas(merged, index=len(merged) - 1)
    if delta5 is None or turnover_delta5 is None:
        _reset_vel_pending(state)
        return state, []
    median_abs = statistics.median(signed_deltas)
    if median_abs <= 0:
        _reset_vel_pending(state)
        return state, []
    turnover_relvol = turnover_delta5 / statistics.median(turnover_deltas)
    turnover_ratio = turnover_delta5 / abs(delta5) if delta5 else 0.0

    armed = bool(state.get("velocity_armed", True))
    if not armed and abs(delta5) < VELOCITY_REARM_MULT * median_abs:
        armed = True
    state["velocity_armed"] = armed

    cooldown_until = _parse_iso(state.get("velocity_cooldown_until"))
    if cooldown_until is not None and now_ist >= cooldown_until:
        armed = True
        state["velocity_armed"] = True
        cooldown_until = None

    qualifying = (
        armed
        and cooldown_until is None
        and abs(delta5) >= VELOCITY_MULT * median_abs
        and abs(delta5) >= params.velocity_min_delta
        and turnover_relvol >= VELOCITY_TURNOVER_RELVOL_MIN
        and turnover_ratio >= VELOCITY_TURNOVER_RATIO_MIN
    )
    if not qualifying:
        _reset_vel_pending(state)
        return state, []

    direction = "bullish" if delta5 > 0 else "bearish"
    pending = _vel_pending(state)
    count = 1
    first_seen_iso = _iso(now_ist)
    if pending.get("dir") == direction:
        pending_since = _parse_iso(pending.get("first_seen"))
        elapsed = (
            (now_ist - pending_since).total_seconds() if pending_since is not None else None
        )
        if elapsed is not None and 0 <= elapsed <= VELOCITY_PENDING_TTL_SEC:
            # Clamp the confirmed count too: a seeded count=5 (read-clamped
            # to CONFIRM) must surface pending_count == CONFIRM, not 6.
            count = min(int(pending["count"]) + 1, VELOCITY_CONFIRM_TICKS)
            first_seen_iso = str(pending["first_seen"])
    if count < VELOCITY_CONFIRM_TICKS:
        state["vel_pending"] = {
            "dir": direction,
            "count": count,
            "first_seen": first_seen_iso,
        }
        return state, []

    severity = (
        "high"
        if abs(delta5) >= VELOCITY_HIGH_MULT * median_abs
        and abs(delta5) >= params.velocity_high_min_delta
        else "warning"
    )
    bucket = int(now_ist.timestamp()) // VELOCITY_WINDOW_SEC
    candidates: list[dict] = [
        _candidate(
            now=now_ist,
            event_type="sector_velocity_spike",
            entity_kind="sector",
            entity_id=sector,
            sector=sector,
            direction=direction,
            severity=severity,
            title=f"{sector} {direction} velocity spike",
            body=(
                f"{sector} signed turnover moved {_fmt_money(delta5, params)} "
                f"in 5 min ({abs(delta5) / median_abs:.1f}x the trailing "
                f"median, turnover relvol {turnover_relvol:.1f}x)."
            ),
            payload={
                "delta_signed_5m": delta5,
                "median_abs_delta_5m": median_abs,
                "velocity_mult": abs(delta5) / median_abs,
                "turnover_relvol": turnover_relvol,
                "turnover_ratio": turnover_ratio,
                "signed_turnover": signed,
                "turnover": turnover,
                "universe": params.key,
                "currency": params.currency,
                "min_delta": params.velocity_min_delta,
                "confirm_ticks": VELOCITY_CONFIRM_TICKS,
                "pending_since": first_seen_iso,
                "pending_count": count,
            },
            dedupe_key=f"sector_vel:{sector}:{direction}:{today}:{bucket}",
        )
    ]
    state["velocity_armed"] = False
    state["velocity_cooldown_until"] = _iso(
        now_ist + timedelta(seconds=VELOCITY_COOLDOWN_SEC)
    )
    _reset_vel_pending(state)
    return state, candidates


# --------------------------------------------------------------------------- #
# #5 Price move
# --------------------------------------------------------------------------- #
def _session_elapsed_min(now: datetime, params: UniverseParams) -> float:
    """Minutes since the universe-local open (IST 09:15 india / ET 09:30 us)."""
    local = _local_dt(now, params.tz)
    open_at = local.replace(
        hour=params.session_open_local[0],
        minute=params.session_open_local[1],
        second=0,
        microsecond=0,
    )
    return (local - open_at).total_seconds() / 60.0


def detect_price_move(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    now: datetime,
    *,
    universe: str = "india",
    threshold_1m_pct: Optional[float] = None,
    threshold_5m_pct: Optional[float] = PRICE_MOVE_5M_PCT,
    threshold_day_pct: Optional[float] = PRICE_MOVE_DAY_PCT,
    cooldown_sec: Optional[float] = PRICE_MOVE_COOLDOWN_SEC,
    day_exempt_min: Optional[float] = PRICE_MOVE_DAY_EXEMPT_MIN,
    max_emits_per_day: Optional[int] = PRICE_MOVE_MAX_EMITS_PER_DAY,
) -> tuple[dict, list[dict]]:
    """|change_5m| >= 3% or (after the 30 min open exemption) |change| >= 5%.

    The percent thresholds are currency-invariant; only the 30 min
    open-exemption clock and the session-local state date resolve per
    universe. First sight of a symbol seeds prev-state and emits nothing
    (restart warm-up). Re-arm needs a retreat below 60% of threshold or the
    15 min cooldown expiring; the per-5-min dedupe bucket is the service
    backstop.

    Watch threading (V738 §2.3): the keyword-only overrides default to
    the catalog constants, so existing callers are byte-identical. ``None``
    (or a non-finite/non-positive) threshold disables that leg; retreat
    bands and the 2x severity tier derive from the effective thresholds.
    The 1m leg (``threshold_1m_pct``, watch-only ``pct_move_1m`` over the
    snapshot ``change_1m`` field) defaults to disabled, so the global
    ``price_move_spike`` emission is unchanged.

    Stale-close guard (V847): an emit records ``last_emit_close`` (finite
    close only). A later candidate at the identical close is suppressed
    with cooldown-blocked semantics -- not emitted, trigger not consumed
    (``armed``/``cooldown_until`` left exactly as retreat/cooldown-expiry
    set them, ``last_emit_close`` unchanged) -- so a frozen print whose
    snapshot ``change_5m`` degenerates to the day change cannot refire the
    same stale move every cooldown cycle; a changed close emits at once.
    Legacy state without the key leaves the guard inactive (first emit
    allowed, sets the key). The guard sits at the shared emit point, so it
    covers both legs; it resets with the per-day seed state.

    Liquidity floor (V847, 5m leg only, india/INR): the 5m leg requires
    ``value_traded`` >= :data:`PRICE_MOVE_MIN_VALUE_TRADED_INR` when that
    snapshot field is present and finite (shaping always sets it, ``None``
    on no TV coverage). Absent/``None``/non-finite fails open, mirroring
    rows that predate the field. A floor-blocked 5m leg does not consume
    the trigger and falls through to the (unfloored) day leg.

    Daily emit cap (V887): at most ``max_emits_per_day`` global emits per
    symbol per day (both legs, shared emit point), tracked as
    ``emit_date``/``emit_today`` and reset by the same per-day seed rollover
    as ``date``. An ``emit_date`` other than today restarts the count on the
    next emit; legacy state without the keys starts at 0. A cap-blocked
    candidate is unconsumed like a stale suppression (no cooldown, no
    ``last_emit_close`` advance, ``armed`` left as retreat set it).
    ``max_emits_per_day=None`` disables the cap (the watch pct-move path).
    """
    params = params_for_universe(universe)
    now_ist = _ist_dt(now)
    today = _local_dt(now, params.tz).date().isoformat()
    symbol = str(row.get("symbol") or "").strip().upper()
    if prev_state is None:
        return {
            "armed": True, "cooldown_until": None, "seen": True, "date": today,
            "emit_date": today, "emit_today": 0,
        }, []
    state = dict(prev_state)
    if not symbol:
        return state, []
    if state.get("date") != today:
        return {
            "armed": True, "cooldown_until": None, "seen": True, "date": today,
            "emit_date": today, "emit_today": 0,
        }, []

    def _leg_threshold(value: Optional[float]) -> Optional[float]:
        number = _finite(value)
        return number if number is not None and number > 0 else None

    thr_1m = _leg_threshold(threshold_1m_pct)
    thr_5m = _leg_threshold(threshold_5m_pct)
    thr_day = _leg_threshold(threshold_day_pct)
    cooldown_eff = _finite(cooldown_sec)
    if cooldown_eff is None:
        cooldown_eff = float(PRICE_MOVE_COOLDOWN_SEC)
    cooldown_eff = max(0.0, cooldown_eff)
    exempt_eff = _finite(day_exempt_min)
    if exempt_eff is None:
        exempt_eff = float(PRICE_MOVE_DAY_EXEMPT_MIN)
    exempt_eff = max(0.0, exempt_eff)
    cap_value = _finite(max_emits_per_day)
    cap_eff = (
        None
        if max_emits_per_day is None
        else int(cap_value)
        if cap_value is not None and cap_value > 0
        else 0
    )

    change_1m = _finite(row.get("change_1m"))
    change_5m = _finite(row.get("change_5m"))
    change = _finite(row.get("change"))
    close = _finite(row.get("close"))
    value_traded = _finite(row.get("value_traded"))
    retreat_conds = []
    if thr_1m is not None:
        retreat_conds.append(
            change_1m is None
            or abs(change_1m) < thr_1m * PRICE_MOVE_RETREAT_FRACTION
        )
    if thr_5m is not None:
        retreat_conds.append(
            change_5m is None
            or abs(change_5m) < thr_5m * PRICE_MOVE_RETREAT_FRACTION
        )
    if thr_day is not None:
        retreat_conds.append(
            change is None or abs(change) < thr_day * PRICE_MOVE_RETREAT_FRACTION
        )
    if retreat_conds and all(retreat_conds):
        state["armed"] = True

    cooldown_until = _parse_iso(state.get("cooldown_until"))
    if cooldown_until is not None and now_ist >= cooldown_until:
        state["armed"] = True
        state["cooldown_until"] = None
        cooldown_until = None

    # V847 liquidity floor: india/INR 5m leg only; fail-open when
    # value_traded is absent/None/non-finite (_finite -> None).
    liquidity_ok_5m = (
        params.key != "india"
        or value_traded is None
        or value_traded >= PRICE_MOVE_MIN_VALUE_TRADED_INR
    )
    # V847 stale-close guard: legacy state lacks the key -> _finite(None)
    # is None -> guard inactive; a missing/non-finite close never matches.
    last_emit_close = _finite(state.get("last_emit_close"))
    stale_close = (
        close is not None
        and last_emit_close is not None
        and close == last_emit_close
    )
    emit_number = _finite(state.get("emit_today"))
    emit_base = (
        int(emit_number)
        if state.get("emit_date") == today
        and emit_number is not None
        and emit_number > 0
        else 0
    )
    cap_blocked = cap_eff is not None and emit_base >= cap_eff

    trigger_kind = None
    trigger_value = None
    threshold = None
    if (
        thr_1m is not None
        and change_1m is not None
        and abs(change_1m) >= thr_1m
        and liquidity_ok_5m
    ):
        trigger_kind, trigger_value, threshold = "1m", change_1m, thr_1m
    elif (
        thr_5m is not None
        and change_5m is not None
        and abs(change_5m) >= thr_5m
        and liquidity_ok_5m
    ):
        trigger_kind, trigger_value, threshold = "5m", change_5m, thr_5m
    elif (
        thr_day is not None
        and change is not None
        and abs(change) >= thr_day
        and _session_elapsed_min(now, params) >= exempt_eff
    ):
        trigger_kind, trigger_value, threshold = "day", change, thr_day

    candidates: list[dict] = []
    # Stale-suppressed candidates fall through unconsumed (armed/cooldown
    # untouched, last_emit_close unchanged), exactly like cooldown-blocked.
    # Cap-blocked candidates share that unconsumed semantics.
    if (
        trigger_kind is not None
        and state.get("armed", True)
        and cooldown_until is None
        and not stale_close
        and not cap_blocked
    ):
        direction = "bullish" if trigger_value > 0 else "bearish"
        severity = (
            "high" if abs(trigger_value) >= 2 * threshold else "warning"
        )
        bucket = int(now_ist.timestamp()) // 300
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="price_move_spike",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction=direction,
                severity=severity,
                title=f"{symbol} {trigger_value:+.1f}% {trigger_kind} move",
                body=(
                    f"{symbol} moved {trigger_value:+.2f}% "
                    f"({'1m' if trigger_kind == '1m' else '5m' if trigger_kind == '5m' else 'today'}, "
                    f"threshold {threshold:g}%)."
                ),
                payload={
                    "change": change,
                    "change_1m": change_1m,
                    "change_5m": change_5m,
                    "trigger_kind": trigger_kind,
                    "trigger_move_pct": trigger_value,
                    "threshold_pct": threshold,
                    "close": close,
                    "value_traded": value_traded,
                    "min_value_traded_inr": (
                        PRICE_MOVE_MIN_VALUE_TRADED_INR
                        if trigger_kind in ("1m", "5m") and params.key == "india"
                        else None
                    ),
                    "universe": params.key,
                },
                dedupe_key=f"move:{symbol}:{direction}:{bucket}",
            )
        )
        state["armed"] = False
        state["cooldown_until"] = _iso(now_ist + timedelta(seconds=cooldown_eff))
        if close is not None:
            state["last_emit_close"] = close
        state["emit_date"] = today
        state["emit_today"] = emit_base + 1
    return state, candidates


# --------------------------------------------------------------------------- #
# NIFTY 500 5m move (global; membership is the service's gate, not this fn)
# --------------------------------------------------------------------------- #
def detect_nifty500_move(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    now: datetime,
    *,
    threshold_pct: Optional[float] = NIFTY500_MOVE_5M_PCT,
    cooldown_sec: Optional[float] = PRICE_MOVE_COOLDOWN_SEC,
) -> tuple[dict, list[dict]]:
    """``|change_5m| >= threshold_pct`` for a NIFTY 500 member row.

    Emits on first sight (no prev side), on a side flip, or same-side once
    the cooldown has elapsed AND a retreat tick (``|change_5m|`` below
    ``threshold_pct * PRICE_MOVE_RETREAT_FRACTION``) has been seen since the
    last emit. State is ``{side, last_emit_at_epoch, last_change_5m,
    retreated}``; a missing/non-finite ``change_5m`` never emits or advances.
    """
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    symbol = str(row.get("symbol") or "").strip().upper() if isinstance(row, Mapping) else ""
    if not symbol:
        return state, []
    thr = _finite(threshold_pct)
    if thr is None or thr <= 0:
        return state, []
    change_5m = _finite(row.get("change_5m"))
    if change_5m is None:
        return state, []
    cooldown_eff = _finite(cooldown_sec)
    if cooldown_eff is None:
        cooldown_eff = float(PRICE_MOVE_COOLDOWN_SEC)
    cooldown_eff = max(0.0, cooldown_eff)

    prev_side = state.get("side") if state.get("side") in ("bullish", "bearish") else None
    if prev_side is not None and abs(change_5m) < thr * PRICE_MOVE_RETREAT_FRACTION:
        state["retreated"] = True
    state["last_change_5m"] = change_5m

    cur_side = "bullish" if change_5m > 0 else "bearish"
    now_epoch = _ist_dt(now).timestamp()
    last_emit_epoch = _finite(state.get("last_emit_at_epoch"))
    cooldown_elapsed = last_emit_epoch is None or now_epoch - last_emit_epoch >= cooldown_eff
    emit = abs(change_5m) >= thr and (
        prev_side is None
        or cur_side != prev_side
        or (cooldown_elapsed and bool(state.get("retreated")))
    )
    if not emit:
        return state, []
    state["side"] = cur_side
    state["last_emit_at_epoch"] = now_epoch
    state["retreated"] = False
    bucket = int(now_epoch) // 300
    return state, [
        _candidate(
            now=_ist_dt(now),
            event_type="nifty500_move_5m",
            entity_kind="symbol",
            entity_id=symbol,
            symbol=symbol,
            sector=str(row.get("sector") or "").strip() or None,
            direction=cur_side,
            severity="info",
            title=f"{symbol} moved {change_5m:+.2f}% in 5m",
            body=f"{symbol} moved {change_5m:+.2f}% in 5m",
            payload={
                "symbol": symbol,
                "change_5m": change_5m,
                "threshold_pct": thr,
                "direction": cur_side,
                "market": "india",
                "universe": "NIFTY500",
            },
            dedupe_key=f"nifty500_move:{symbol}:{cur_side}:{bucket}",
        )
    ]


# --------------------------------------------------------------------------- #
# #4 Volume spike
# --------------------------------------------------------------------------- #
def detect_volume_spike(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    now: datetime,
    *,
    universe: str = "india",
) -> tuple[dict, list[dict]]:
    """``relative_volume >= 5.0`` + ``value_traded >= ₹10 cr`` + ``|change| >= 1%``.

    Row fields are the snapshot row contract verbatim
    (``api/market_screen/snapshot.py``): ``relative_volume``
    (= TV ``relative_volume_10d_calc``), ``value_traded`` (= TV
    ``Value.Traded``, INR for NSE), ``change`` (day %, signed), plus optional
    ``volume`` / ``avg_volume`` / ``close`` / ``sector`` payload evidence.
    All three trigger fields must be finite -- a missing value fails closed
    (never emits), mirroring the snapshot bounded-filter semantics.

    First sight of a symbol (or a new IST date, or a corrupt/non-mapping
    prev-state) seeds prev-state and emits nothing (restart warm-up), exactly
    as ``detect_price_move``. Re-arm needs a retreat below
    ``VOLUME_SPIKE_REARM_RELVOL`` (3.0) or the 30 min cooldown expiring
    (price-move OR semantics); the emit gate is armed AND cooldown expired,
    so a retreat during cooldown still waits out the cooldown. A
    missing/non-finite ``relative_volume`` neither emits nor re-arms (unlike
    price_move, where a missing move counts as a retreat -- a TV coverage
    null must not reset hysteresis).

    ``universe`` is the tick's TV market, not its tick-universe name: only
    ``"india"`` (the default) runs the ₹-denominated value gate; any other
    value is a no-op that preserves state. The service gate is authoritative
    (it skips the call for non-India tick universes); this is defence in
    depth. There is no open-of-session exemption (ratified): the seed tick
    plus the ₹10 cr / 1.0% gates are the open-window filter.

    A truthy row-level ``stale`` flag is a no-op (defence in depth only; the
    authoritative stale/closed gates are service-side envelope + session
    checks, as for price_move). Severity: catalog default ``info``, escalated
    to ``warning`` at ``relative_volume >= 8.0`` (no ``high`` tier is defined
    for this type in PLAN/catalog).
    """
    now_ist = _ist_dt(now)
    today = now_ist.date().isoformat()
    symbol = str(row.get("symbol") or "").strip().upper() if isinstance(row, Mapping) else ""
    if not isinstance(prev_state, Mapping):
        return {"vol_armed": True, "vol_cooldown_until": None, "seen": True, "date": today}, []
    state = dict(prev_state)
    if not symbol:
        return state, []
    if state.get("date") != today:
        return {"vol_armed": True, "vol_cooldown_until": None, "seen": True, "date": today}, []
    if row.get("stale"):
        return state, []
    if str(universe or "").strip().lower() != "india":
        return state, []

    relative_volume = _finite(row.get("relative_volume"))
    value_traded = _finite(row.get("value_traded"))
    change = _finite(row.get("change"))

    if relative_volume is not None and relative_volume < VOLUME_SPIKE_REARM_RELVOL:
        state["vol_armed"] = True

    cooldown_until = _parse_iso(state.get("vol_cooldown_until"))
    if cooldown_until is not None and now_ist >= cooldown_until:
        state["vol_armed"] = True
        state["vol_cooldown_until"] = None
        cooldown_until = None

    candidates: list[dict] = []
    if (
        state.get("vol_armed", True)
        and cooldown_until is None
        and relative_volume is not None
        and relative_volume >= VOLUME_SPIKE_RELVOL_MIN
        and value_traded is not None
        and value_traded >= VOLUME_SPIKE_MIN_VALUE_TRADED_INR
        and change is not None
        and abs(change) >= VOLUME_SPIKE_MIN_ABS_CHANGE_PCT
    ):
        direction = "bullish" if change > 0 else "bearish"
        severity = "warning" if relative_volume >= VOLUME_SPIKE_WARNING_RELVOL else "info"
        bucket = int(now_ist.timestamp()) // VOLUME_SPIKE_DEDUPE_BUCKET_SEC
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="volume_spike_symbol",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction=direction,
                severity=severity,
                title=f"{symbol} volume spike {relative_volume:.1f}x",
                body=(
                    f"{symbol} relative volume {relative_volume:.1f}x "
                    f"(threshold {VOLUME_SPIKE_RELVOL_MIN:.1f}x) on "
                    f"₹{_cr(value_traded)} cr value traded, "
                    f"{change:+.2f}% today."
                ),
                payload={
                    "relative_volume": relative_volume,
                    "rearm_relative_volume": VOLUME_SPIKE_REARM_RELVOL,
                    "threshold_relative_volume": VOLUME_SPIKE_RELVOL_MIN,
                    "value_traded": value_traded,
                    "min_value_traded_inr": VOLUME_SPIKE_MIN_VALUE_TRADED_INR,
                    "change": change,
                    "min_abs_change_pct": VOLUME_SPIKE_MIN_ABS_CHANGE_PCT,
                    "volume": _finite(row.get("volume")),
                    "avg_volume": _finite(row.get("avg_volume")),
                    "close": _finite(row.get("close")),
                },
                dedupe_key=f"vol_spike:{symbol}:{direction}:{bucket}",
            )
        )
        state["vol_armed"] = False
        state["vol_cooldown_until"] = _iso(
            now_ist + timedelta(seconds=VOLUME_SPIKE_COOLDOWN_SEC)
        )
    return state, candidates


# --------------------------------------------------------------------------- #
# #6 Index move (sampled change_percent; 5m delta vs own sampled baseline)
# --------------------------------------------------------------------------- #
def canonical_index_id(row: Mapping[str, Any]) -> Optional[str]:
    """First usable identity in ``index``/``symbol``/``entity_id``, alias-folded."""
    for key in ("index", "symbol", "entity_id"):
        raw = str(row.get(key) or "").strip().upper().lstrip("^")
        if raw:
            return _INDEX_ALIASES.get(raw, raw)
    return None


def _index_in_session(now_ist: datetime) -> bool:
    open_at = now_ist.replace(
        hour=INDEX_SESSION_OPEN_IST[0],
        minute=INDEX_SESSION_OPEN_IST[1],
        second=0,
        microsecond=0,
    )
    close_at = now_ist.replace(
        hour=INDEX_SESSION_CLOSE_IST[0],
        minute=INDEX_SESSION_CLOSE_IST[1],
        second=0,
        microsecond=0,
    )
    # Inclusive close mirrors trading.utils.is_market_open (<= close_time).
    return open_at <= now_ist <= close_at


def _fresh_index_state(today: str) -> dict:
    return {
        "date": today,
        "samples": [],
        "armed": True,
        "cooldown_until": None,
        "candidate_sign": None,
        "candidate_count": 0,
        "candidate_since": None,
        "day_latched": {"bullish": False, "bearish": False},
        "seen": True,
    }


def _copy_index_state(prev_state: Optional[Mapping[str, Any]], today: str) -> dict:
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if state.get("date") != today:
        return _fresh_index_state(today)
    samples = state.get("samples")
    state["samples"] = (
        [list(s) for s in samples if isinstance(s, (list, tuple)) and len(s) >= 3]
        if isinstance(samples, list)
        else []
    )
    latched = state.get("day_latched") if isinstance(state.get("day_latched"), Mapping) else {}
    state["day_latched"] = {
        "bullish": bool(latched.get("bullish")),
        "bearish": bool(latched.get("bearish")),
    }
    state.setdefault("armed", True)
    state.setdefault("cooldown_until", None)
    state.setdefault("candidate_sign", None)
    state.setdefault("candidate_count", 0)
    state.setdefault("candidate_since", None)
    state.setdefault("seen", True)
    return state


def _index_row_values(row: Mapping[str, Any]) -> tuple[Optional[float], Optional[float]]:
    price = None
    for key in ("price", "close", "last", "last_price", "last_close"):
        price = _finite(row.get(key))
        if price is not None:
            break
    # Only change_percent/change_pct are read for the trigger: market_ticker
    # ``change`` is points, and comparing points to a pp threshold would be
    # a units bug, so a mis-mapped row fails safe (no-op) instead.
    change_percent = _finite(row.get("change_percent"))
    if change_percent is None:
        change_percent = _finite(row.get("change_pct"))
    return price, change_percent


def detect_index_move(
    prev_state: Optional[Mapping[str, Any]],
    index_row: Mapping[str, Any],
    now: datetime,
) -> tuple[dict, list[dict]]:
    """|Δchange_percent over 5m| >= 0.40pp, or first |change_percent| >= 1.5 today.

    Pure: ``(prev_state, index_row, now) -> (new_state, [candidates])``,
    mirroring ``detect_price_move`` for thresholds / cooldown / re-arm and
    the sector sample idiom for the 5m window:

    - ``index_row`` is one current-values row per tick (adapter contract):
      ``price``, ``change_percent`` (or ``change_pct``), identity in
      ``index``/``symbol``/``entity_id``; ``prev_close``/``change``/``source``
      are payload passthrough only. Precomputed ``change_5m`` is ignored.
    - First sight (or a new IST date) seeds samples and emits nothing; no
      emit is possible until a baseline sample exists at or before
      ``now-300s`` (within 90 s tolerance), i.e. >= 5 min of sampled ticks.
      There is no in-process 5m index history, so the detector samples
      ``[ts, price, change_percent]`` into prev-state every tick.
    - A trigger must sustain for ``INDEX_MOVE_CONFIRM_TICKS`` (2) consecutive
      ticks of the same sign (60 s at the 30 s cadence) — never a 1-tick
      print, whose bad sample would strike again 5 min later as baseline.
      A candidate seen while disarmed / in cooldown is discarded, not
      carried (sector-turn lockout parity). Kind may switch between confirm
      ticks within the same sign (sign-sustained, not kind-sustained).
    - Re-arm: ``|Δ5m|`` retreats below 0.20pp, or the 15 min cooldown
      expires (price_move parity). Either alone is not sufficient to emit —
      both gates must be clear. The day trigger latches per direction per
      IST date on emit, so a flat day-crossed afternoon cannot refire.
    - Severity is fixed ``high`` (catalog ``default_severity``; no
      ``high_multiple`` threshold exists for this type).
    - Closed-session (outside 09:15-15:30 IST), stale/error rows, invalid
      values and out-of-order ticks are no-ops: state is returned unchanged
      (a same-date copy) and nothing is sampled. Duplicate timestamps
      refresh the sample in place without re-evaluating.
    """
    now_ist = _ist_dt(now)
    today = now_ist.date().isoformat()
    state = _copy_index_state(prev_state, today)

    # Hard no-ops first: never sample (or reset candidate state) on evidence
    # the service would refuse to alert on.
    if not _index_in_session(now_ist):
        return state, []
    if not isinstance(index_row, Mapping):
        return state, []
    if index_row.get("stale") or index_row.get("error"):
        return state, []
    index = canonical_index_id(index_row)
    price, change_percent = _index_row_values(index_row)
    if not index or price is None or price <= 0 or change_percent is None:
        return state, []

    samples = state["samples"]
    last_ts = _parse_iso(str(samples[-1][0])) if samples else None
    if last_ts is not None and now_ist < last_ts:
        return state, []  # out-of-order tick: samples must stay monotonic

    # Sample this tick (replace, never duplicate, an identical timestamp)
    # and keep only the recent window the 5m baseline can need.
    sample = [_iso(now_ist), price, change_percent]
    if last_ts is not None and last_ts == now_ist:
        # Duplicate delivery of the same tick (loop retry): refresh the
        # sample in place but never re-evaluate — re-counting the same
        # timestamp would manufacture a second confirm tick.
        samples[-1] = sample
        state["samples"] = samples
        return state, []
    samples.append(sample)
    if len(samples) > INDEX_MOVE_SAMPLE_CAP:
        del samples[: len(samples) - INDEX_MOVE_SAMPLE_CAP]
    state["samples"] = samples

    # Baseline: last sample at-or-before now-300s (excluding the tick just
    # appended), not older than the tolerance band. A gap (restart, missed
    # ticks) yields no delta rather than a delta over a stale window.
    baseline = _sample_at_or_before(samples[:-1], now_ist - timedelta(seconds=INDEX_MOVE_WINDOW_SEC))
    delta_pp = None
    price_move_pct = None
    points_move = None
    baseline_ts = None
    baseline_price = None
    if baseline is not None:
        baseline_ts, baseline_price, baseline_cp = baseline
        if baseline_ts.date().isoformat() == today and baseline_cp is not None:
            age_sec = (now_ist - baseline_ts).total_seconds()
            if age_sec <= INDEX_MOVE_WINDOW_SEC + INDEX_MOVE_BASELINE_TOLERANCE_SEC:
                delta_pp = change_percent - baseline_cp
                if baseline_price is not None and baseline_price > 0:
                    price_move_pct = (price - baseline_price) / baseline_price * 100.0
                    points_move = price - baseline_price

    # Re-arm (price_move parity: retreat first, then cooldown expiry).
    if delta_pp is not None and abs(delta_pp) < INDEX_MOVE_REARM_PCT:
        state["armed"] = True
    cooldown_until = _parse_iso(state.get("cooldown_until"))
    if cooldown_until is not None and now_ist >= cooldown_until:
        state["armed"] = True
        state["cooldown_until"] = None
        cooldown_until = None

    # Trigger selection: 5m first, then the latched day first-cross. This
    # detector is India-only, so the exemption clock is the india params row.
    trigger_kind = None
    trigger_value = None
    threshold = None
    if delta_pp is not None and abs(delta_pp) >= INDEX_MOVE_5M_PCT:
        trigger_kind, trigger_value, threshold = "5m", delta_pp, INDEX_MOVE_5M_PCT
    elif (
        abs(change_percent) >= INDEX_MOVE_DAY_PCT
        and _session_elapsed_min(now_ist, params_for_universe("india")) >= INDEX_MOVE_DAY_EXEMPT_MIN
    ):
        direction_probe = "bullish" if change_percent > 0 else "bearish"
        if not state["day_latched"].get(direction_probe):
            trigger_kind, trigger_value, threshold = "day", change_percent, INDEX_MOVE_DAY_PCT

    # Sustained-tick debounce. A candidate that cannot emit yet (disarmed or
    # cooling down) is discarded, not carried (sector-turn lockout parity).
    candidate_sign = state.get("candidate_sign")
    candidate_count = int(state.get("candidate_count") or 0)
    candidate_since = state.get("candidate_since")
    candidates: list[dict] = []
    if trigger_kind is not None:
        raw_sign = _sign(trigger_value)
        gates_open = bool(state.get("armed", True)) and cooldown_until is None
        if not gates_open:
            candidate_sign, candidate_count, candidate_since = None, 0, None
        else:
            if candidate_sign == raw_sign:
                candidate_count += 1
            else:
                candidate_sign, candidate_count, candidate_since = raw_sign, 1, _iso(now_ist)
            if candidate_count >= INDEX_MOVE_CONFIRM_TICKS:
                direction = "bullish" if raw_sign > 0 else "bearish"
                bucket = int(now_ist.timestamp()) // 300
                day_crossed = abs(change_percent) >= INDEX_MOVE_DAY_PCT
                candidates.append(
                    _candidate(
                        now=now_ist,
                        event_type="index_move_spike",
                        entity_kind="index",
                        entity_id=index,
                        direction=direction,
                        severity="high",
                        title=f"{index} {trigger_value:+.2f}% {trigger_kind} move",
                        body=(
                            f"{index} moved {trigger_value:+.2f}% "
                            f"({'5m' if trigger_kind == '5m' else 'today'}, "
                            f"threshold {threshold:.2f}%, "
                            f"day change {change_percent:+.2f}%)."
                        ),
                        payload={
                            "index": index,
                            "price": price,
                            "prev_close": _finite(index_row.get("prev_close")),
                            "change_percent": change_percent,
                            "change": _finite(index_row.get("change")),
                            "delta_change_percent_5m": delta_pp,
                            "price_move_5m_pct": price_move_pct,
                            "points_move_5m": points_move,
                            "baseline_price": baseline_price,
                            "baseline_at": _iso(baseline_ts) if baseline_ts else None,
                            "trigger_kind": trigger_kind,
                            "trigger_move_pct": trigger_value,
                            "threshold_pct": threshold,
                            "day_move_crossed": bool(day_crossed),
                            "candidate_since": candidate_since,
                            "confirm_ticks": INDEX_MOVE_CONFIRM_TICKS,
                            "source": str(index_row.get("source") or "") or None,
                            "samples": len(samples),
                        },
                        dedupe_key=f"index_move:{index}:{direction}:{bucket}",
                    )
                )
                state["armed"] = False
                state["cooldown_until"] = _iso(
                    now_ist + timedelta(seconds=INDEX_MOVE_COOLDOWN_SEC)
                )
                if day_crossed and _session_elapsed_min(
                    now_ist, params_for_universe("india")
                ) >= INDEX_MOVE_DAY_EXEMPT_MIN:
                    state["day_latched"][direction] = True
                candidate_sign, candidate_count, candidate_since = None, 0, None
    else:
        candidate_sign, candidate_count, candidate_since = None, 0, None

    state["candidate_sign"] = candidate_sign
    state["candidate_count"] = candidate_count
    state["candidate_since"] = candidate_since
    return state, candidates


# --------------------------------------------------------------------------- #
# #3 52W touch (EOD LevelBook reference + intraday day high/low)
# --------------------------------------------------------------------------- #
# No universe parameterisation here: the EOD bulk reference is India-only
# today (PROBE.md §2), and the service gates this detector explicitly via
# UniverseParams.week52_enabled instead of relying on reference-set absence.
# A future US 52W source must add ET session-local dating here.
def detect_52w_touch(
    row: Mapping[str, Any],
    reference: Optional[Mapping[str, Any]],
    now: datetime,
) -> list[dict]:
    """First touch of the *prior EOD* 52W extreme by today's day high/low.

    The reference is the EOD LevelBook high/low (stable all day), never the
    moving snapshot ``high_52w`` field and never the bulk ``last_touch``
    alone. Stateless by design: the service's unique ``dedupe_key`` (one per
    symbol/side/IST-date) is what makes this fire once per day.
    """
    if not isinstance(reference, Mapping) or not reference:
        return []
    now_ist = _ist_dt(now)
    today = now_ist.date().isoformat()
    symbol = str(row.get("symbol") or "").strip().upper()
    if not symbol:
        return []
    ref_high = _finite(reference.get("high"))
    ref_low = _finite(reference.get("low"))
    day_high = _finite(row.get("high"))
    day_low = _finite(row.get("low"))
    close = _finite(row.get("close"))

    candidates: list[dict] = []
    if ref_high is not None and ref_high > 0 and day_high is not None and day_high >= ref_high:
        broke = close is not None and close >= ref_high
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="stock_52w_high_touch",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction="bullish",
                severity="high" if broke else "warning",
                title=f"{symbol} touched 52W high",
                body=(
                    f"{symbol} day high {day_high:,.2f} reached the prior EOD "
                    f"52W high {ref_high:,.2f}"
                    + (" (close beyond it)." if broke else ".")
                ),
                payload={
                    "reference_high": ref_high,
                    "day_high": day_high,
                    "close": close,
                    "broke": broke,
                },
                dedupe_key=f"52w_touch:{symbol}:high:{today}",
            )
        )
    if ref_low is not None and ref_low > 0 and day_low is not None and day_low <= ref_low:
        broke = close is not None and close <= ref_low
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="stock_52w_low_touch",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction="bearish",
                severity="high" if broke else "warning",
                title=f"{symbol} touched 52W low",
                body=(
                    f"{symbol} day low {day_low:,.2f} reached the prior EOD "
                    f"52W low {ref_low:,.2f}"
                    + (" (close beyond it)." if broke else ".")
                ),
                payload={
                    "reference_low": ref_low,
                    "day_low": day_low,
                    "close": close,
                    "broke": broke,
                },
                dedupe_key=f"52w_touch:{symbol}:low:{today}",
            )
        )
    return candidates


def detect_52w_eod_reconcile(
    bulk_rows: Mapping[str, Any],
    now: datetime,
) -> list[dict]:
    """EOD backfill (PLAN §1 #3): bulk says touched today, no intraday row yet.

    Emits the same dedupe key the intraday detector uses, so the service's
    insert-or-ignore makes an already-emitted intraday touch win silently.
    """
    now_ist = _ist_dt(now)
    today = now_ist.date().isoformat()
    candidates: list[dict] = []
    for symbol in sorted(bulk_rows):
        reference = bulk_rows.get(symbol)
        if not isinstance(reference, Mapping):
            continue
        sym = str(symbol or "").strip().upper()
        if not sym:
            continue
        close = _finite(reference.get("close"))
        high_last = str(reference.get("high_last_touch") or "")[:10]
        low_last = str(reference.get("low_last_touch") or "")[:10]
        ref_high = _finite(reference.get("high"))
        ref_low = _finite(reference.get("low"))
        if high_last == today and ref_high is not None and ref_high > 0:
            broke = close is not None and close >= ref_high
            candidates.append(
                _candidate(
                    now=now_ist,
                    event_type="stock_52w_high_touch",
                    entity_kind="symbol",
                    entity_id=sym,
                    symbol=sym,
                    direction="bullish",
                    severity="high" if broke else "warning",
                    title=f"{sym} touched 52W high",
                    body=(
                        f"{sym} 52W high touch reconciled from EOD LevelBook "
                        f"data (reference {ref_high:,.2f})."
                    ),
                    payload={
                        "reference_high": ref_high,
                        "close": close,
                        "broke": broke,
                        "reconciled": True,
                        "high_last_touch": high_last,
                    },
                    dedupe_key=f"52w_touch:{sym}:high:{today}",
                )
            )
        if low_last == today and ref_low is not None and ref_low > 0:
            broke = close is not None and close <= ref_low
            candidates.append(
                _candidate(
                    now=now_ist,
                    event_type="stock_52w_low_touch",
                    entity_kind="symbol",
                    entity_id=sym,
                    symbol=sym,
                    direction="bearish",
                    severity="high" if broke else "warning",
                    title=f"{sym} touched 52W low",
                    body=(
                        f"{sym} 52W low touch reconciled from EOD LevelBook "
                        f"data (reference {ref_low:,.2f})."
                    ),
                    payload={
                        "reference_low": ref_low,
                        "close": close,
                        "broke": broke,
                        "reconciled": True,
                        "low_last_touch": low_last,
                    },
                    dedupe_key=f"52w_touch:{sym}:low:{today}",
                )
            )
    return candidates


# --------------------------------------------------------------------------- #
# #7/#8 Pattern transitions (stored job diff)
# --------------------------------------------------------------------------- #
_BREAKOUT_SCORE_FN = None
_PCT_TO_TRIGGER_FN = None


def _store_fn(name: str):
    global _BREAKOUT_SCORE_FN, _PCT_TO_TRIGGER_FN
    if name == "breakout_score":
        if _BREAKOUT_SCORE_FN is None:
            from chart_patterns.store import breakout_score

            _BREAKOUT_SCORE_FN = breakout_score
        return _BREAKOUT_SCORE_FN
    if _PCT_TO_TRIGGER_FN is None:
        from chart_patterns.store import pct_to_trigger

        _PCT_TO_TRIGGER_FN = pct_to_trigger
    return _PCT_TO_TRIGGER_FN


def _breakout_score_for(hit: Mapping[str, Any]) -> float:
    try:
        return float(_store_fn("breakout_score")(dict(hit)))
    except Exception:
        # Import of the canonical fn failed (minimal env): same formula as
        # chart_patterns/store.py:123-145, stored columns only.
        status_w = {"confirmed": 100.0, "forming": 60.0}.get(str(hit.get("status") or ""), 0.0)
        direction_w = {"bullish": 100.0, "neutral": 50.0, "bearish": 0.0}.get(
            str(hit.get("direction") or ""), 0.0
        )
        return round(
            0.45 * (_finite(hit.get("range_pos")) or 0.0)
            + 0.25 * (_finite(hit.get("confidence")) or 0.0)
            + 0.20 * status_w
            + 0.10 * direction_w,
            1,
        )


def _pct_to_trigger_readtime(hit: Mapping[str, Any]) -> Optional[float]:
    """Read-time pct_to_trigger: server ``last_close`` only, never end_price.

    ``display_status`` is never consulted: it is a read-time derivative for
    base hits (chart_patterns/store.py:453-467), not a stored field, and the
    breakout gate below already encodes the same close-crossing evidence via
    ``pct_to_trigger >= 0``.
    """
    if _finite(hit.get("last_close")) is not None:
        try:
            computed = _store_fn("pct_to_trigger")(dict(hit))
        except Exception:
            computed = None
        if computed is not None and math.isfinite(float(computed)):
            return float(computed)
    return _finite(hit.get("pct_to_trigger"))


def _breakout_bucket(level: Optional[float]) -> str:
    if level is None or level == 0 or not math.isfinite(level):
        return "none"
    # ~0.5% relative bucket on a decade-anchored grid (a level-proportional
    # step would collapse every level to the same index).
    decade = 10 ** math.floor(math.log10(abs(level)))
    step = decade * 0.005
    return f"{round(level / step) * step:.4f}"


def pattern_identity(hit: Mapping[str, Any]) -> str:
    """Stable identity hash (PLAN §1 #7): symbol|tf|pattern|direction|level|start."""
    level = _finite(hit.get("breakout_level"))
    if level is None:
        level = _finite(hit.get("trigger_upper"))
    canonical = "|".join(
        [
            str(hit.get("symbol") or "").strip().upper(),
            str(hit.get("timeframe") or ""),
            str(hit.get("pattern_id") or ""),
            str(hit.get("direction") or ""),
            _breakout_bucket(level),
            str(hit.get("start_date") or ""),
        ]
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _hit_summary(hit: Mapping[str, Any], was_confirmed: bool) -> dict:
    # breakout_score / last_close / trigger_emitted feed the snapshot-tick
    # trigger monitor (service._evaluate_pattern_trigger_crosses): the tick
    # gates on the job-time score and seeds its prev side from the job-time
    # server close; trigger_emitted is filled in by build_state (carried
    # from prev, or set when this job's transition emit fires).
    return {
        "status": str(hit.get("status") or ""),
        "was_confirmed": bool(was_confirmed),
        "symbol": str(hit.get("symbol") or "").strip().upper(),
        "timeframe": str(hit.get("timeframe") or ""),
        "pattern_id": str(hit.get("pattern_id") or ""),
        "pattern_name": str(hit.get("pattern_name") or ""),
        "direction": str(hit.get("direction") or ""),
        "breakout_level": _finite(hit.get("breakout_level")),
        "trigger_upper": _finite(hit.get("trigger_upper")),
        "breakout_score": _breakout_score_for(hit),
        "last_close": _finite(hit.get("last_close")),
        "trigger_emitted": False,
        "start_date": str(hit.get("start_date") or ""),
        "end_date": str(hit.get("end_date") or ""),
    }


def _coverage(job: Optional[Mapping[str, Any]]) -> Optional[float]:
    if not isinstance(job, Mapping):
        return None
    total = _finite(job.get("total"))
    done = _finite(job.get("done"))
    if total is None or done is None or total <= 0:
        return None
    return done / total


def _pattern_level_side(value: float, level: float) -> str:
    if value > level:
        return "above"
    if value < level:
        return "below"
    return "inside"


def detect_pattern_trigger_cross(
    prev_close: Any,
    close: Any,
    level: Any,
    direction: Any,
    *,
    already_emitted: bool = False,
    prev_side: Any = None,
) -> tuple[bool, Optional[str]]:
    """Pure trigger-cross check for one confirmed pattern identity.

    Returns ``(crossed, new_side)`` where ``new_side`` is the curr close's
    established side of ``level`` (``"above"``/``"below"``, the held prev
    side when the curr close is exactly on the level, or ``"inside"`` when
    seeding from equality with no established side; ``None`` when
    close/level are unusable). Side/equality conventions mirror
    :func:`_watch_flip` at zero hysteresis: a close exactly on the level is
    ``inside`` and never flips itself, and the prev side must be established
    (``prev_close`` strictly above/below, or a threaded ``prev_side`` when
    ``prev_close`` is exactly on the level) — an inside/missing prev with
    no established side seeds silently. Bullish/neutral patterns cross on
    below->above; bearish patterns cross on above->below (down through
    ``breakout_level``, the direction-aware distance in
    ``chart_patterns/detectors/common.py`` ``_status_from_close``). Note
    the store ``pct_to_trigger`` is direction-agnostic vs
    ``trigger_upper``, which is why this fn compares closes against the
    breakout level directly. ``already_emitted`` blocks any re-emission of
    the same identity's crossing.
    """
    level_f = _finite(level)
    close_f = _finite(close)
    if level_f is None or level_f <= 0 or close_f is None:
        return False, None
    curr_side = _pattern_level_side(close_f, level_f)
    prev_f = _finite(prev_close)
    if prev_f is None:
        return False, curr_side
    established_prev_side = _pattern_level_side(prev_f, level_f)
    if established_prev_side == "inside" and prev_side in ("above", "below"):
        established_prev_side = prev_side
    if close_f == level_f:
        # Exactly on the level: inside holds the established prev side.
        curr_side = (
            established_prev_side
            if established_prev_side in ("above", "below")
            else "inside"
        )
        return False, curr_side
    if already_emitted or established_prev_side not in ("above", "below"):
        return False, curr_side
    kind = str(direction or "").strip().lower()
    if kind == "bearish":
        crossed = established_prev_side == "above" and curr_side == "below"
    elif kind in ("bullish", "neutral"):
        crossed = established_prev_side == "below" and curr_side == "above"
    else:
        crossed = False
    return crossed, curr_side


def detect_pattern_transitions(
    prev_state: Optional[Mapping[str, Any]],
    curr_hits: list[Mapping[str, Any]],
    curr_job: Mapping[str, Any],
    now: datetime,
) -> tuple[dict, list[dict]]:
    """Diff the latest completed job against the tracked prev-state identities.

    First processed job (no prev-state) seeds the baseline and emits nothing.
    Breakout requires forming -> confirmed *and* ``breakout_score >= 50``
    *and* read-time ``pct_to_trigger >= 0`` (server last_close; never the
    stored end_price, never a stored display_status). Vanished-confirmed
    fires only when both jobs show >= 95% coverage. Each identity summary
    also persists breakout_score/last_close and carries trigger_emitted
    forward (set here when the transition emit fires, or by the snapshot
    tick on a continuous cross) so the tick monitor can gate on score and
    never double-emit a crossing this diff already alerted on.
    """
    now_ist = _ist_dt(now)
    curr_job_id = str(curr_job.get("job_id") or curr_job.get("id") or "")
    curr_coverage = _coverage(curr_job)

    curr_by_identity: dict[str, Mapping[str, Any]] = {}
    for hit in curr_hits or []:
        if isinstance(hit, Mapping):
            curr_by_identity[pattern_identity(hit)] = hit

    trigger_emitted_idents: set[str] = set()

    def build_state(prev_ids: Mapping[str, Any]) -> dict:
        identities = {}
        for ident, hit in curr_by_identity.items():
            prev = prev_ids.get(ident) or {}
            was = bool(
                prev.get("was_confirmed")
                or prev.get("status") == "confirmed"
                or hit.get("status") == "confirmed"
            )
            summary = _hit_summary(hit, was)
            # Marker lifecycle = identity lifecycle: rebuilt from curr hits
            # every job, so a vanished identity's flag is pruned with it.
            summary["trigger_emitted"] = bool(prev.get("trigger_emitted")) or (
                ident in trigger_emitted_idents
            )
            identities[ident] = summary
        return {
            "job_id": curr_job_id,
            "coverage": curr_coverage,
            "identities": identities,
        }

    if not isinstance(prev_state, Mapping) or not prev_state.get("job_id"):
        return build_state({}), []

    prev_ids = prev_state.get("identities") or {}
    if not isinstance(prev_ids, Mapping):
        prev_ids = {}
    prev_coverage = _finite(prev_state.get("coverage"))

    candidates: list[dict] = []
    for ident, hit in curr_by_identity.items():
        prev = prev_ids.get(ident)
        if not isinstance(prev, Mapping):
            continue
        prev_status = str(prev.get("status") or "")
        curr_status = str(hit.get("status") or "")
        symbol = str(hit.get("symbol") or prev.get("symbol") or "").strip().upper()
        pattern_name = str(hit.get("pattern_name") or prev.get("pattern_name") or "pattern")
        timeframe = str(hit.get("timeframe") or prev.get("timeframe") or "")
        if (
            curr_status == "failed"
            and prev_status != "failed"
            and (prev_status == "confirmed" or prev.get("was_confirmed"))
        ):
            candidates.append(
                _candidate(
                    now=now_ist,
                    event_type="pattern_failed",
                    entity_kind="pattern",
                    entity_id=symbol,
                    symbol=symbol,
                    direction=str(hit.get("direction") or prev.get("direction") or "") or None,
                    severity="high",
                    title=f"{symbol} {pattern_name} failed",
                    body=(
                        f"{symbol} {pattern_name} ({timeframe}) went "
                        f"{prev_status} -> failed."
                    ),
                    payload={
                        "identity_hash": ident,
                        "failure_kind": "transition",
                        "pattern_id": hit.get("pattern_id"),
                        "pattern_name": pattern_name,
                        "timeframe": timeframe,
                        "direction": hit.get("direction"),
                        "previous_status": prev_status,
                        "status": curr_status,
                        "breakout_level": _finite(hit.get("breakout_level")),
                        "start_date": hit.get("start_date"),
                        "breakout_score": _breakout_score_for(hit),
                        "pct_to_trigger": _pct_to_trigger_readtime(hit),
                        "previous_job_id": prev_state.get("job_id"),
                        "curr_job_id": curr_job_id,
                    },
                    dedupe_key=f"pattern_failed:{ident}:{curr_job_id}",
                    source_job_id=curr_job_id or None,
                )
            )
        elif prev_status == "forming" and curr_status == "confirmed":
            score = _breakout_score_for(hit)
            pct = _pct_to_trigger_readtime(hit)
            if (
                score >= PATTERN_BREAKOUT_MIN_SCORE
                and pct is not None
                and pct >= 0
                and not prev.get("trigger_emitted")
            ):
                trigger_emitted_idents.add(ident)
                candidates.append(
                    _candidate(
                        now=now_ist,
                        event_type="pattern_breakout",
                        entity_kind="pattern",
                        entity_id=symbol,
                        symbol=symbol,
                        direction=str(hit.get("direction") or "") or None,
                        severity="high" if score >= PATTERN_BREAKOUT_HIGH_SCORE else "warning",
                        title=f"{symbol} {pattern_name} breakout",
                        body=(
                            f"{symbol} {pattern_name} ({timeframe}) confirmed "
                            f"with breakout score {score:.1f} "
                            f"(pct_to_trigger {pct:+.2f}%)."
                        ),
                        payload={
                            "identity_hash": ident,
                            "pattern_id": hit.get("pattern_id"),
                            "pattern_name": pattern_name,
                            "timeframe": timeframe,
                            "direction": hit.get("direction"),
                            "previous_status": prev_status,
                            "status": curr_status,
                            "breakout_level": _finite(hit.get("breakout_level")),
                            "trigger_upper": _finite(hit.get("trigger_upper")),
                            "start_date": hit.get("start_date"),
                            "breakout_score": score,
                            "pct_to_trigger": pct,
                            "previous_job_id": prev_state.get("job_id"),
                            "curr_job_id": curr_job_id,
                        },
                        dedupe_key=f"pattern_breakout:{ident}:{curr_job_id}",
                        source_job_id=curr_job_id or None,
                    )
                )

    coverage_ok = (
        curr_coverage is not None
        and curr_coverage >= PATTERN_VANISHED_MIN_COVERAGE
        and (prev_coverage is None or prev_coverage >= PATTERN_VANISHED_MIN_COVERAGE)
    )
    if coverage_ok:
        for ident, prev in prev_ids.items():
            if ident in curr_by_identity or not isinstance(prev, Mapping):
                continue
            if prev.get("status") == "failed":
                continue  # failure already emitted at the ->failed transition
            if not (prev.get("status") == "confirmed" or prev.get("was_confirmed")):
                continue
            symbol = str(prev.get("symbol") or "").strip().upper()
            pattern_name = str(prev.get("pattern_name") or "pattern")
            timeframe = str(prev.get("timeframe") or "")
            candidates.append(
                _candidate(
                    now=now_ist,
                    event_type="pattern_failed",
                    entity_kind="pattern",
                    entity_id=symbol,
                    symbol=symbol,
                    direction=str(prev.get("direction") or "") or None,
                    severity="info",
                    title=f"{symbol} {pattern_name} vanished",
                    body=(
                        f"{symbol} {pattern_name} ({timeframe}) was confirmed "
                        f"earlier and is no longer detected in the latest scan."
                    ),
                    payload={
                        "identity_hash": ident,
                        "failure_kind": "vanished",
                        "pattern_id": prev.get("pattern_id"),
                        "pattern_name": pattern_name,
                        "timeframe": timeframe,
                        "direction": prev.get("direction"),
                        "previous_status": prev.get("status"),
                        "breakout_level": prev.get("breakout_level"),
                        "start_date": prev.get("start_date"),
                        "previous_job_id": prev_state.get("job_id"),
                        "curr_job_id": curr_job_id,
                    },
                    dedupe_key=f"pattern_failed:{ident}:{curr_job_id}",
                    source_job_id=curr_job_id or None,
                )
            )

    return build_state(prev_ids), candidates


# --------------------------------------------------------------------------- #
# #9/#10 S/R touch/break (snapshot-close semantics; R3: week52-sourced levels
# are NOT excluded — sr_touch/sr_break dedupe differs from 52w_touch, so both
# may fire the same tick and prefs filter delivery)
# --------------------------------------------------------------------------- #
def sr_state_key(symbol: Any) -> str:
    """Prev-state store key: one row per symbol (sub-state per level_key).

    Distinct from price-move state (``symbol:{SYM}``) so the two detectors
    never clobber each other. One get/put per symbol/tick.
    """
    return f"symbol:{str(symbol or '').strip().upper()}:sr"


def _round_key(value: Any) -> Optional[float]:
    number = _finite(value)
    return round(number, 6) if number is not None else None


def level_key_of(level: Mapping[str, Any]) -> str:
    """Cross-snapshot level identity.

    Projected LevelBook dicts carry ``level_key`` =
    ``market_levels.stable_level_key`` (excludes ``as_of``, so the same level
    keeps its key across EOD books). Fallback (unprojected dicts): same
    canonical fields hashed the same way, never the as_of-bearing ``id``.
    """
    key = level.get("level_key")
    if isinstance(key, str) and key.strip():
        return key.strip()
    evidence = level.get("evidence") if isinstance(level.get("evidence"), Mapping) else {}
    parts = [
        str(level.get("symbol") or "").strip().upper(),
        str(level.get("timeframe") or ""),
        str(level.get("source") or ""),
        str(level.get("kind") or ""),
        str(level.get("geometry") or ""),
        _round_key(level.get("price")),
        _round_key(level.get("bottom")),
        _round_key(level.get("top")),
        _round_key(level.get("start_price")),
        _round_key(level.get("end_price")),
        str(level.get("start_as_of") or "") or None,
        str(level.get("end_as_of") or "") or None,
        # role disambiguates same-price levels (e.g. session PDH vs pivot R1)
        str(level.get("role") or evidence.get("role") or evidence.get("pivot_key") or ""),
    ]
    canonical = json.dumps(parts, separators=(",", ":"), ensure_ascii=True, default=str)
    return hashlib.sha1(canonical.encode("utf-8")).hexdigest()[:12]


def _role_of(level: Mapping[str, Any]) -> str:
    evidence = level.get("evidence") if isinstance(level.get("evidence"), Mapping) else {}
    for key in ("role", "pivot_key"):
        value = level.get(key) or evidence.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _touch_count(level: Mapping[str, Any]) -> Optional[int]:
    touches = level.get("touches")
    if isinstance(touches, bool):
        touches = None
    if touches is None and isinstance(level.get("touch"), Mapping):
        touches = level["touch"].get("count")  # projected touch.count
    number = _finite(touches)
    return int(number) if number is not None and number >= 0 else None


def _as_of_date(level: Mapping[str, Any]) -> Optional[str]:
    raw = level.get("as_of")
    if isinstance(raw, datetime):
        return _ist_dt(raw).date().isoformat()
    if raw is None:
        return None
    text = str(raw).strip()[:10]
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return None
    return text


def _bounds(level: Mapping[str, Any]) -> Optional[dict[str, float]]:
    """Band geometry for one eligible-shaped level, or None if unusable.

    Horizontal: band +/-0.25% of price. Zone: [bottom-0.1%*, top+0.1%*]
    (*%-of-bound). Re-arm band expands the touch band outward by 0.40% per
    side (R2). Segment (trendline) geometry is ineligible in v1: its price
    varies with time and a snapshot close alone cannot place it. Stored
    ``side``/``distance_pct`` are NOT used (fusion stamps them from the
    book's spot, stale intraday).
    """
    geometry = str(level.get("geometry") or "horizontal")
    band_pct = SR_TOUCH_BAND_PCT / 100.0
    expand_pct = SR_ZONE_EXPAND_PCT / 100.0
    exit_pct = SR_EXIT_WIDTH_PCT / 100.0
    beyond_pct = SR_BREAK_BEYOND_PCT / 100.0
    if geometry == "horizontal":
        price = _finite(level.get("price"))
        if price is None or price <= 0:
            return None
        lo, hi, centre = price * (1 - band_pct), price * (1 + band_pct), price
        far_up, far_down = price, price
    elif geometry == "zone":
        bottom, top = _finite(level.get("bottom")), _finite(level.get("top"))
        if bottom is None or top is None or bottom <= 0 or top < bottom:
            return None
        lo, hi = bottom * (1 - expand_pct), top * (1 + expand_pct)
        centre = (bottom + top) / 2.0
        far_up, far_down = top, bottom
    else:  # segment / unknown
        return None
    return {
        "lo": lo,
        "hi": hi,
        "centre": centre,
        "far_up": far_up,
        "far_down": far_down,
        "beyond_up": far_up * (1 + beyond_pct),
        "beyond_down": far_down * (1 - beyond_pct),
        "rearm_lo": lo * (1 - exit_pct),
        "rearm_hi": hi * (1 + exit_pct),
    }


def _classify(close: float, bounds: Mapping[str, float]) -> str:
    """inside | outside_near | outside | beyond_up | beyond_down.

    Beyond is tested before inside, so at the exact horizontal boundary
    (close == price*1.0025 satisfies both PLAN wordings) the tick counts as
    a break candidate, not a touch. Documented tie-break.
    """
    if close >= bounds["beyond_up"]:
        return "beyond_up"
    if close <= bounds["beyond_down"]:
        return "beyond_down"
    if bounds["lo"] <= close <= bounds["hi"]:
        return "inside"
    if bounds["rearm_lo"] <= close <= bounds["rearm_hi"]:
        return "outside_near"
    return "outside"


def _kind_gate(level: Mapping[str, Any]) -> Optional[str]:
    """Break direction gate: 'resistance' (up only), 'support' (down only), None (either).

    Neutral kinds (pivot/sr/pdc/vwap/...) may break either way, direction by
    side crossed. Role (PDH/52W_HIGH/R1...) promos mirror projection.py:102-109.
    """
    role = _role_of(level).strip().upper().replace("-", "_")
    if role in {"PDH", "52W_HIGH", "52WHIGH"} or (role.startswith("R") and role[1:2].isdigit()):
        return "resistance"
    if role in {"PDL", "52W_LOW", "52WLOW"} or (role.startswith("S") and role[1:2].isdigit()):
        return "support"
    kind = str(level.get("kind") or "").strip().lower()
    if kind in {"resistance", "support"}:
        return kind
    return None


def eligible_levels(
    levels: Any,
    *,
    timeframe: str = SR_TIMEFRAME,
    today: Optional[str] = None,
    symbol: Optional[str] = None,
    allow_missing_strength: bool = False,
    min_strength: float = SR_MIN_STRENGTH,
) -> list[dict]:
    """PLAN §1 #9 eligibility: stored 1D book, strength >= 0.5, usable geometry.

    R1 (ratified): ``allow_missing_strength=False`` default — PLAN-literal
    ``strength >= 0.5``, so ``strength=None`` lanes (pivot/session/vwap/walls)
    are EXCLUDED. The param is an explicit escape hatch only. Future-dated
    books (level ``as_of`` > today IST) are ineligible. Duplicate level_keys
    keep the first occurrence.
    """
    out: list[dict] = []
    seen: set[str] = set()
    want_symbol = str(symbol or "").strip().upper() or None
    for level in levels or []:
        if not isinstance(level, Mapping):
            continue
        lvl_symbol = str(level.get("symbol") or "").strip().upper()
        if want_symbol and lvl_symbol and lvl_symbol != want_symbol:
            continue
        lvl_tf = str(level.get("timeframe") or "").strip()
        if lvl_tf and timeframe and lvl_tf != timeframe:
            continue
        if _bounds(level) is None:
            continue
        strength = _finite(level.get("strength"))
        if strength is None:
            if not allow_missing_strength:
                continue
        elif strength < min_strength:
            continue
        as_of = _as_of_date(level)
        if today and as_of and as_of > today:
            continue
        key = level_key_of(level)
        if key in seen:
            continue
        seen.add(key)
        out.append(dict(level))
    return out


def sr_is_near(
    close: Any,
    levels: Any,
    *,
    timeframe: str = SR_TIMEFRAME,
    today: Optional[str] = None,
    symbol: Optional[str] = None,
    near_pct: float = SR_NEAR_PCT,
    allow_missing_strength: bool = False,
) -> bool:
    """Service prefilter: close within ``near_pct`` outside any eligible band.

    Mirrors ``service._near_price_move``: symbols far from every level need
    no detector-state write. The pure detector itself does not gate on
    distance; the service uses this to bound state rows.
    """
    price = _finite(close)
    if price is None or price <= 0:
        return False
    pad = near_pct / 100.0
    for level in eligible_levels(
        levels, timeframe=timeframe, today=today, symbol=symbol,
        allow_missing_strength=allow_missing_strength,
    ):
        bounds = _bounds(level)
        if bounds and bounds["lo"] * (1 - pad) <= price <= bounds["hi"] * (1 + pad):
            return True
    return False


def _unchanged(prev_state: Any, today: str) -> dict:
    if isinstance(prev_state, Mapping):
        return dict(prev_state)
    return {"date": today, "seen": False, "levels": {}}


def _seed_entry(cls: str, close: float) -> dict:
    return {
        "inside": cls == "inside",
        "last_class": cls,
        "last_close": close,
        "seen_count": 1,
        # Seeded inside a band: not armed (no prev-outside evidence).
        # Seeded beyond a far edge: break not armed until it returns inside.
        "touch_armed": cls != "inside",
        "break_armed": cls not in ("beyond_up", "beyond_down"),
        "break_side": None,
        "break_count": 0,
        "break_from_inside": False,
        "touch_cooldown_until": None,
        "break_cooldown_until": None,
    }


def _cooldown_active(entry: Mapping[str, Any], field: str, now_ist: datetime) -> bool:
    until = _parse_iso(entry.get(field))
    return until is not None and now_ist < until


def _is_stale_or_closed(row: Mapping[str, Any]) -> bool:
    if row.get("stale") is True:
        return True
    age = _finite(row.get("age_sec"))
    if age is not None and age > SR_STALE_MAX_AGE_SEC:
        return True
    if row.get("market_open") is False or row.get("is_open") is False:
        return True
    # India-only in Phase 2 (no US candle/LevelBook source). The service
    # session gate is primary; this is a defensive pure-layer no-op for rows
    # that explicitly declare a US market/universe.
    market = str(row.get("market") or row.get("universe") or "").strip().lower()
    return market in _US_MARKETS


def _level_label(level: Mapping[str, Any]) -> str:
    return str(level.get("label") or _role_of(level) or level.get("kind") or "level")


def detect_sr_levels(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    levels: Any,
    now: datetime,
    *,
    timeframe: str = SR_TIMEFRAME,
    allow_missing_strength: bool = False,
) -> tuple[dict, list[dict]]:
    """One snapshot tick of S/R touch (#9) + break (#10) detection for a symbol.

    Single production entry point — call exactly once per symbol/tick (the
    wrappers below also advance state). ``row`` is a snapshot row (uses
    ``close`` only; ``high``/``low`` are deliberately NOT consulted —
    snapshot-close semantics). ``levels`` are projected LevelBook dicts for
    this symbol (stored EOD book, tf=1D). ``prev_state`` is the JSON dict
    persisted under ``symbol:{SYM}:sr``.

    First sight of the symbol, first tick of a new IST date, and first sight
    of a level_key all seed silently and emit nothing. Stale/closed/US rows
    and missing closes are no-ops returning prev_state unchanged. Dedupe
    keys are PLAN-literal ``sr_touch/sr_break:{symbol}:{level_key}:{ist_date}:{tf}``
    (R4: caps pure-layer refires at one row per type/symbol/level/IST day at
    the DB insert-or-ignore layer).
    """
    now_ist = _ist_dt(now)
    today = now_ist.date().isoformat()
    if not isinstance(row, Mapping):
        return _unchanged(prev_state, today), []
    symbol = str(row.get("symbol") or "").strip().upper()
    close = _finite(row.get("close"))
    if not symbol or close is None or close <= 0 or _is_stale_or_closed(row):
        return _unchanged(prev_state, today), []

    eligible = eligible_levels(
        levels, timeframe=timeframe, today=today, symbol=symbol,
        allow_missing_strength=allow_missing_strength,
    )

    seeding = (
        not isinstance(prev_state, Mapping)
        or prev_state.get("date") != today
        or not prev_state.get("seen")
        or not isinstance(prev_state.get("levels"), Mapping)
    )
    if seeding:
        entries: dict[str, dict] = {}
        for level in eligible:
            bounds = _bounds(level)
            if bounds is not None:
                entries[level_key_of(level)] = _seed_entry(_classify(close, bounds), close)
        return {"date": today, "seen": True, "levels": entries}, []

    prev_levels = prev_state.get("levels") or {}
    new_levels: dict[str, dict] = {}
    candidates: list[dict] = []

    for level in eligible:
        key = level_key_of(level)
        bounds = _bounds(level)
        if bounds is None:  # unreachable after eligible_levels, defensive
            continue
        cls = _classify(close, bounds)
        if key not in prev_levels or not isinstance(prev_levels.get(key), Mapping):
            new_levels[key] = _seed_entry(cls, close)  # unseen level: seed silently
            continue
        entry = dict(prev_levels[key])
        prev_class = str(entry.get("last_class") or "")
        prev_close = _finite(entry.get("last_close"))
        centre = bounds["centre"]
        distance_pct = round((close - centre) / centre * 100.0, 4) if centre else None
        role = _role_of(level)
        strength = _finite(level.get("strength"))
        touches = _touch_count(level)

        # Re-arms (disjoint classification classes, order vs firing immaterial).
        if cls in ("outside", "beyond_up", "beyond_down"):
            entry["touch_armed"] = True  # left band by >= exit width (PLAN #9)
        if cls == "inside":
            entry["break_armed"] = True  # returned inside band (PLAN #10)

        # ---- break candidate bookkeeping (before touch: mutually exclusive)
        gate = _kind_gate(level)
        side: Optional[str] = None
        if cls == "beyond_up" and gate in (None, "resistance"):
            side = "up"
        elif cls == "beyond_down" and gate in (None, "support"):
            side = "down"
        if side is not None:
            beyond_class = "beyond_up" if side == "up" else "beyond_down"
            if prev_class == beyond_class and entry.get("break_side") == side:
                entry["break_count"] = int(entry.get("break_count") or 0) + 1
                # break_from_inside preserved: a gap-through stays disqualified
            elif prev_class in ("inside", "outside_near"):
                entry["break_count"] = 1
                entry["break_from_inside"] = True
            else:
                entry["break_count"] = 1
                entry["break_from_inside"] = False
            entry["break_side"] = side
        else:
            entry["break_count"] = 0
            entry["break_side"] = None
            entry["break_from_inside"] = False

        if (
            side is not None
            and int(entry.get("break_count") or 0) >= SR_BREAK_CONFIRM_TICKS
            and entry.get("break_from_inside")
            and entry.get("break_armed", True)
            and not _cooldown_active(entry, "break_cooldown_until", now_ist)
        ):
            direction = "bullish" if side == "up" else "bearish"
            far_edge = bounds["far_up"] if side == "up" else bounds["far_down"]
            beyond_threshold = bounds["beyond_up"] if side == "up" else bounds["beyond_down"]
            severity = (
                "high"
                if strength is not None and strength >= SR_HIGH_MIN_STRENGTH
                else "warning"
            )
            candidates.append(
                _candidate(
                    now=now_ist,
                    event_type="sr_level_break",
                    entity_kind="level",
                    entity_id=symbol,
                    symbol=symbol,
                    sector=str(row.get("sector") or "").strip() or None,
                    direction=direction,
                    severity=severity,
                    title=f"{symbol} broke {_level_label(level)}",
                    body=(
                        f"{symbol} close {close:,.2f} crossed beyond "
                        f"{far_edge:,.2f} by >= {SR_BREAK_BEYOND_PCT:.2f}% "
                        f"for {SR_BREAK_CONFIRM_TICKS} ticks ({_level_label(level)})."
                    ),
                    payload={
                        "level_key": key,
                        "level_id": level.get("id"),
                        "kind": level.get("kind"),
                        "source": level.get("source"),
                        "role": role or None,
                        "geometry": level.get("geometry") or "horizontal",
                        "timeframe": timeframe,
                        "strength": strength,
                        "touches": touches,
                        "level_price": _finite(level.get("price")),
                        "bottom": _finite(level.get("bottom")),
                        "top": _finite(level.get("top")),
                        "band_lo": bounds["lo"],
                        "band_hi": bounds["hi"],
                        "far_edge": far_edge,
                        "beyond_threshold": beyond_threshold,
                        "side_crossed": side,
                        "close": close,
                        "previous_close": prev_close,
                        "distance_pct": distance_pct,
                        "confirm_ticks": SR_BREAK_CONFIRM_TICKS,
                        "beyond_pct": SR_BREAK_BEYOND_PCT,
                    },
                    dedupe_key=f"sr_break:{symbol}:{key}:{today}:{timeframe}",
                )
            )
            entry["break_armed"] = False
            entry["break_cooldown_until"] = _iso(
                now_ist + timedelta(seconds=SR_BREAK_COOLDOWN_SEC)
            )
            entry["break_count"] = 0
            entry["break_side"] = None
            entry["break_from_inside"] = False

        # ---- touch (crossing into band; only on the inside class)
        if cls == "inside":
            if (
                prev_class != "inside"
                and entry.get("touch_armed", True)
                and not _cooldown_active(entry, "touch_cooldown_until", now_ist)
            ):
                from_below = prev_close is not None and prev_close < centre
                severity = (
                    "warning"
                    if touches is not None and touches >= SR_WARNING_TOUCHES
                    else "info"
                )
                candidates.append(
                    _candidate(
                        now=now_ist,
                        event_type="sr_level_touch",
                        entity_kind="level",
                        entity_id=symbol,
                        symbol=symbol,
                        sector=str(row.get("sector") or "").strip() or None,
                        direction="up" if from_below else "down",
                        severity=severity,
                        title=f"{symbol} touched {_level_label(level)}",
                        body=(
                            f"{symbol} close {close:,.2f} entered the band "
                            f"[{bounds['lo']:,.2f}, {bounds['hi']:,.2f}] around "
                            f"{_level_label(level)}."
                        ),
                        payload={
                            "level_key": key,
                            "level_id": level.get("id"),
                            "kind": level.get("kind"),
                            "source": level.get("source"),
                            "role": role or None,
                            "geometry": level.get("geometry") or "horizontal",
                            "timeframe": timeframe,
                            "strength": strength,
                            "touches": touches,
                            "level_price": _finite(level.get("price")),
                            "bottom": _finite(level.get("bottom")),
                            "top": _finite(level.get("top")),
                            "band_lo": bounds["lo"],
                            "band_hi": bounds["hi"],
                            "entry_side": "from_below" if from_below else "from_above",
                            "close": close,
                            "previous_close": prev_close,
                            "distance_pct": distance_pct,
                            "band_pct": SR_TOUCH_BAND_PCT,
                            "exit_width_pct": SR_EXIT_WIDTH_PCT,
                        },
                        dedupe_key=f"sr_touch:{symbol}:{key}:{today}:{timeframe}",
                    )
                )
                entry["touch_cooldown_until"] = _iso(
                    now_ist + timedelta(seconds=SR_TOUCH_COOLDOWN_SEC)
                )
            entry["touch_armed"] = False  # inside band: disarmed until re-arm exit

        entry["inside"] = cls == "inside"
        entry["last_class"] = cls
        entry["last_close"] = close
        entry["seen_count"] = int(entry.get("seen_count") or 0) + 1
        new_levels[key] = entry

    # Levels absent/ineligible this tick are pruned: state stays bounded by
    # the current book, and a reappearing level reseeds silently.
    return {"date": today, "seen": True, "levels": new_levels}, candidates


def detect_sr_touch(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    levels: Any,
    now: datetime,
    **kwargs: Any,
) -> tuple[dict, list[dict]]:
    """Signature-compatible touch-only view of :func:`detect_sr_levels`.

    WARNING: advances state. Call exactly one of the three entry points per
    symbol/tick; production service calls ``detect_sr_levels`` only.
    """
    state, candidates = detect_sr_levels(prev_state, row, levels, now, **kwargs)
    return state, [c for c in candidates if c.get("event_type") == "sr_level_touch"]


def detect_sr_break(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    levels: Any,
    now: datetime,
    **kwargs: Any,
) -> tuple[dict, list[dict]]:
    """Signature-compatible break-only view of :func:`detect_sr_levels`.

    WARNING: advances state. See :func:`detect_sr_touch`.
    """
    state, candidates = detect_sr_levels(prev_state, row, levels, now, **kwargs)
    return state, [c for c in candidates if c.get("event_type") == "sr_level_break"]


# --------------------------------------------------------------------------- #
# Watchlist per-user rules (V738 §2.3/§2.4; pure — the service layer owns
# user-scoping, the dedupe rewrite, and severity-floor enforcement, so these
# functions never read a user id and never touch I/O)
# --------------------------------------------------------------------------- #
WATCH_PRICE_COOLDOWN_SEC = 900
WATCH_SMA_COOLDOWN_SEC = 900
WATCH_PRICE_DEFAULT_SEVERITY = "warning"
WATCH_SMA_DEFAULT_SEVERITY = "warning"
WATCH_SMA_DEFAULT_PERIOD = 20
WATCH_SMA_DEFAULT_HYSTERESIS_PCT = 0.1
# Completed-candle SMA (V737): the honest label for an SMA computed only over
# finished bars. Never reuse the daily snapshot source string for this path.
WATCH_SMA_COMPLETED_SOURCE = "completed_candles"
WATCH_SMA_TIMEFRAME_MINUTES = {"1m": 1, "5m": 5, "15m": 15, "1D": 1440}

_WATCH_SEVERITIES = frozenset({"info", "warning", "high", "critical"})
_WATCH_PRICE_KINDS = {
    "price_above": "price_above",
    "price_below": "price_below",
    "price_crosses": "price_crosses",
    "price_cross": "price_crosses",
    "crosses": "price_crosses",
}
_WATCH_PCT_KINDS = ("pct_move_1m", "pct_move_5m", "pct_move_day")
_WATCH_PCT_GLOBAL_THRESHOLD = {
    "pct_move_1m": PRICE_MOVE_1M_PCT,
    "pct_move_5m": PRICE_MOVE_5M_PCT,
    "pct_move_day": PRICE_MOVE_DAY_PCT,
}
_WATCH_PCT_DEFAULT_COOLDOWN = {
    "pct_move_1m": PRICE_MOVE_1M_COOLDOWN_SEC,
    "pct_move_5m": PRICE_MOVE_COOLDOWN_SEC,
    "pct_move_day": PRICE_MOVE_COOLDOWN_SEC,
}
_WATCH_SMA_KINDS = ("sma_cross", "sma_daily_cross", "watch_sma_cross")


def _rule_get(rule: Any, key: str, default: Any = None) -> Any:
    """Flat rule field first, then its nested ``params`` (both shapes work)."""
    if isinstance(rule, Mapping):
        if key in rule:
            return rule[key]
        params = rule.get("params")
        if isinstance(params, Mapping) and key in params:
            return params[key]
        return default
    if rule is not None and hasattr(rule, key):
        return getattr(rule, key)
    params = getattr(rule, "params", None) if rule is not None else None
    if isinstance(params, Mapping) and key in params:
        return params[key]
    if params is not None and hasattr(params, key):
        return getattr(params, key)
    return default


def _watch_kind(rule: Any) -> str:
    return str(_rule_get(rule, "kind") or "").strip().lower()


def _watch_alert_id(rule: Any) -> str:
    return str(_rule_get(rule, "id") or _rule_get(rule, "alert_id") or "").strip()


def _watch_symbol(row: Any, rule: Any) -> str:
    raw = ""
    if isinstance(row, Mapping):
        raw = str(row.get("symbol") or "").strip()
    if not raw:
        raw = str(_rule_get(rule, "symbol") or "").strip()
    return raw.upper()


def _watch_market(row: Any, rule: Any) -> str:
    raw = _rule_get(rule, "market")
    if not (isinstance(raw, str) and raw.strip()):
        raw = row.get("market") if isinstance(row, Mapping) else None
    return str(raw or "india").strip().lower() or "india"


def _watch_severity(rule: Any, default: Optional[str]) -> Optional[str]:
    # ``severity_floor`` is deliberately not read here: it is a service-side
    # emit gate, never the candidate severity.
    raw = _rule_get(rule, "severity")
    if isinstance(raw, str) and raw.strip().lower() in _WATCH_SEVERITIES:
        return raw.strip().lower()
    return default


def _watch_cooldown(rule: Any, default: float) -> float:
    value = _finite(_rule_get(rule, "cooldown_sec"))
    if value is None or value < 0:
        return float(default)
    return value


def _watch_enabled(rule: Any) -> bool:
    value = _rule_get(rule, "enabled", True)
    if value is False:
        return False
    if isinstance(value, str) and value.strip().lower() in ("false", "0", "no"):
        return False
    return True


def _watch_row_price(row: Mapping[str, Any]) -> Optional[float]:
    for key in ("close", "last", "last_close"):
        value = _finite(row.get(key))
        if value is not None and value > 0:
            return value
    return None


def _watch_row_as_of(row: Mapping[str, Any], now_ist: datetime) -> str:
    for key in ("as_of", "frame_as_of", "timestamp", "ts"):
        value = row.get(key)
        if isinstance(value, str) and value.strip():
            return value
        if isinstance(value, datetime):
            return _iso(value)
    return _iso(now_ist)


def _watch_rule_summary(
    rule: Any,
    *,
    alert_id: str,
    kind: str,
    symbol: str,
    market: str,
    cooldown_sec: float,
    effective_params: dict,
) -> dict:
    telegram = _rule_get(rule, "telegram", False)
    return {
        "id": alert_id,
        "alert_id": alert_id,
        "kind": kind,
        "symbol": symbol,
        "market": market,
        "enabled": _watch_enabled(rule),
        "cooldown_sec": cooldown_sec,
        "severity": _watch_severity(rule, None),
        "telegram": telegram is True,
        "params": dict(effective_params),
    }


def _watch_side_for(
    value: float, reference: float, hysteresis_pct: float, prev_side: Any
) -> tuple[str, float, float]:
    hi = reference * (1 + hysteresis_pct / 100.0)
    lo = reference * (1 - hysteresis_pct / 100.0)
    if value > hi:
        return "above", hi, lo
    if value < lo:
        return "below", hi, lo
    held = prev_side if prev_side in ("above", "below", "inside") else "inside"
    return held, hi, lo


def _watch_flip(prev_side: Any, side: str) -> tuple[bool, bool]:
    """(is_flip, is_up_flip); both sides must be established above/below."""
    if prev_side not in ("above", "below") or side not in ("above", "below"):
        return False, False
    if prev_side == side:
        return False, False
    return True, side == "above"


def _watch_emit_count(state: Mapping[str, Any]) -> int:
    raw = state.get("emit_count")
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
        return 0
    return raw


def _watch_cooldown_active(
    state: Mapping[str, Any], now_ist: datetime
) -> tuple[bool, Optional[datetime]]:
    until = _parse_iso(state.get("cooldown_until"))
    if until is not None and now_ist < until:
        return True, until
    return False, None


def detect_watch_price(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    rule: Any,
    now: datetime,
) -> tuple[dict, list[dict]]:
    """Price-level watch rule (``price_above``/``price_below``/``price_crosses``).

    ``rule`` is the alert dict (flat fields or nested ``params``):
    ``{id/alert_id, kind, threshold, hysteresis_pct=0, cooldown_sec=900,
    severity?, symbol?, market?}``. Side machine per V738 §2.3: ``hi/lo``
    are ``threshold*(1 +/- hysteresis_pct/100)``; inside the band the
    previous side holds (at ``h=0``, an exact-threshold print holds too).
    First sight — or a fingerprint change of symbol/kind/threshold/
    hysteresis — seeds the side silently. A flip during cooldown updates
    the side but emits nothing (consumed, never queued); ``emit_count``
    increments only on emitted flips. Missing/non-finite/non-positive
    prices and invalid rules fail closed without advancing state.
    """
    now_ist = _ist_dt(now)
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    kind = _WATCH_PRICE_KINDS.get(_watch_kind(rule))
    symbol = _watch_symbol(row, rule)
    if (
        kind is None
        or not symbol
        or not isinstance(row, Mapping)
        or not _watch_enabled(rule)
    ):
        return state, []
    threshold = _finite(_rule_get(rule, "threshold"))
    if threshold is None or threshold <= 0:
        return state, []
    hysteresis = _finite(_rule_get(rule, "hysteresis_pct"))
    if hysteresis is None:
        hysteresis = _finite(_rule_get(rule, "hysteresis"))
    if hysteresis is None or hysteresis < 0:
        hysteresis = 0.0
    price = _watch_row_price(row)
    if price is None:
        return state, []

    cooldown_sec = _watch_cooldown(rule, WATCH_PRICE_COOLDOWN_SEC)
    seeded = (
        state.get("symbol") == symbol
        and state.get("kind") == kind
        and _finite(state.get("threshold")) == threshold
        and _finite(state.get("hysteresis_pct")) == hysteresis
        and state.get("side") in ("above", "below", "inside")
    )
    if not seeded:
        side, _, _ = _watch_side_for(price, threshold, hysteresis, None)
        return (
            {
                "symbol": symbol,
                "kind": kind,
                "threshold": threshold,
                "hysteresis_pct": hysteresis,
                "side": side,
                "prev_side": None,
                "prev_price": None,
                "last_price": price,
                "last_close": price,
                "armed": True,
                "cooldown_until": None,
                "emit_count": 0,
                "seen": True,
            },
            [],
        )

    prev_side = state["side"]
    prev_price = _finite(state.get("last_price"))
    if prev_price is None:
        prev_price = _finite(state.get("last_close"))
    side, band_hi, band_lo = _watch_side_for(price, threshold, hysteresis, prev_side)
    in_cooldown, cooldown_until = _watch_cooldown_active(state, now_ist)
    emit_count = _watch_emit_count(state)
    flip, up_flip = _watch_flip(prev_side, side)
    matches = flip and (
        kind == "price_crosses"
        or (kind == "price_above" and up_flip)
        or (kind == "price_below" and not up_flip)
    )

    state.update(
        {
            "symbol": symbol,
            "kind": kind,
            "threshold": threshold,
            "hysteresis_pct": hysteresis,
            "side": side,
            "prev_side": prev_side,
            "prev_price": prev_price,
            "last_price": price,
            "last_close": price,
            "armed": not in_cooldown,
            "cooldown_until": _iso(cooldown_until) if cooldown_until else None,
            "emit_count": emit_count,
            "seen": True,
        }
    )

    candidates: list[dict] = []
    if matches and not in_cooldown:
        emit_count += 1
        state["emit_count"] = emit_count
        state["armed"] = False
        new_cooldown = now_ist + timedelta(seconds=cooldown_sec)
        state["cooldown_until"] = _iso(new_cooldown)
        direction = "bullish" if up_flip else "bearish"
        alert_id = _watch_alert_id(rule)
        market = _watch_market(row, rule)
        as_of = _watch_row_as_of(row, now_ist)
        distance_pct = (price - threshold) / threshold * 100.0
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="watch_price_cross",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction=direction,
                severity=_watch_severity(rule, WATCH_PRICE_DEFAULT_SEVERITY),
                title=(
                    f"{symbol} crossed {'above' if up_flip else 'below'} "
                    f"{threshold:,.2f}"
                ),
                body=(
                    f"{symbol} close {price:,.2f} crossed "
                    f"{'above' if up_flip else 'below'} the watch threshold "
                    f"{threshold:,.2f} ({distance_pct:+.2f}%)."
                ),
                payload={
                    "watch": True,
                    "watch_rule": _watch_rule_summary(
                        rule,
                        alert_id=alert_id,
                        kind=kind,
                        symbol=symbol,
                        market=market,
                        cooldown_sec=cooldown_sec,
                        effective_params={
                            "threshold": threshold,
                            "hysteresis_pct": hysteresis,
                        },
                    ),
                    "alert_id": alert_id,
                    "symbol": symbol,
                    "market": market,
                    "kind": kind,
                    "threshold": threshold,
                    "hysteresis_pct": hysteresis,
                    "band_hi": band_hi,
                    "band_lo": band_lo,
                    "side": side,
                    "prev_side": prev_side,
                    "cross_direction": "up" if up_flip else "down",
                    "price": price,
                    "close": price,
                    "prev_price": prev_price,
                    "last_price": price,
                    "distance_pct": distance_pct,
                    "emit_count": emit_count,
                    "cooldown_until": _iso(new_cooldown),
                    "as_of": as_of,
                    "frame_as_of": as_of,
                },
                dedupe_key=f"pcross:{symbol}:{direction}:{emit_count}",
            )
        )
    return state, candidates


def detect_watch_pct_move(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    rule: Any,
    now: datetime,
) -> tuple[dict, list[dict]]:
    """Per-rule pct-move watch rule over threaded :func:`detect_price_move`.

    ``rule``: ``{id/alert_id, kind: pct_move_1m|pct_move_5m|pct_move_day,
    threshold_pct (null/absent = catalog default for the leg),
    direction: any|up|down, cooldown_sec?, day_exempt_min?, severity?}``.
    The leg follows the kind: 1m reads ``change_1m``, 5m ``change_5m``,
    day ``change``. One call per alert with the other legs disabled
    (``None``); candidates keep the global ``price_move_spike`` type and
    inner dedupe key (payload ``trigger_kind`` is ``1m``/``5m``/``day``) —
    the service clone layer rewrites the key and stamps ``user_id`` using
    the ``alert_id`` carried in the payload. A direction mismatch drops the
    candidate after state has advanced (consumed, V738 §2.3 clone parity).
    The global per-day emit cap does not apply to per-rule watch paths.
    """
    kind = _watch_kind(rule)
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if (
        kind not in _WATCH_PCT_KINDS
        or not isinstance(row, Mapping)
        or not _watch_enabled(rule)
    ):
        return state, []
    symbol = _watch_symbol(row, rule)
    if not symbol:
        return state, []
    is_1m = kind == "pct_move_1m"
    is_5m = kind == "pct_move_5m"
    global_threshold = _WATCH_PCT_GLOBAL_THRESHOLD[kind]
    raw_threshold = _rule_get(rule, "threshold_pct")
    if raw_threshold is None:
        effective_threshold = global_threshold
    else:
        effective_threshold = _finite(raw_threshold)
        if effective_threshold is None or effective_threshold <= 0:
            return state, []
    direction_raw = str(_rule_get(rule, "direction") or "any").strip().lower()
    dir_map = {
        "any": "any",
        "both": "any",
        "up": "up",
        "bullish": "up",
        "down": "down",
        "bearish": "down",
    }
    dir_norm = dir_map.get(direction_raw)
    if dir_norm is None:
        return state, []
    cooldown_sec = _watch_cooldown(rule, _WATCH_PCT_DEFAULT_COOLDOWN[kind])
    exempt = _finite(_rule_get(rule, "day_exempt_min"))
    exempt_eff = float(PRICE_MOVE_DAY_EXEMPT_MIN) if exempt is None else max(0.0, exempt)
    universe_raw = _rule_get(rule, "universe")
    universe = (
        universe_raw.strip()
        if isinstance(universe_raw, str) and universe_raw.strip()
        else "india"
    )

    new_state, candidates = detect_price_move(
        prev_state,
        row,
        now,
        universe=universe,
        threshold_1m_pct=effective_threshold if is_1m else None,
        threshold_5m_pct=effective_threshold if is_5m else None,
        threshold_day_pct=None if (is_1m or is_5m) else effective_threshold,
        cooldown_sec=cooldown_sec,
        day_exempt_min=exempt_eff,
        max_emits_per_day=None,
    )

    alert_id = _watch_alert_id(rule)
    market = _watch_market(row, rule)
    summary = _watch_rule_summary(
        rule,
        alert_id=alert_id,
        kind=kind,
        symbol=symbol,
        market=market,
        cooldown_sec=cooldown_sec,
        effective_params={
            "threshold_pct": effective_threshold,
            "global_threshold_pct": global_threshold,
            "direction": dir_norm,
            "day_exempt_min": exempt_eff,
        },
    )
    severity_override = _watch_severity(rule, None)
    stamped: list[dict] = []
    for cand in candidates:
        if dir_norm == "up" and cand.get("direction") != "bullish":
            continue
        if dir_norm == "down" and cand.get("direction") != "bearish":
            continue
        cand = dict(cand)
        payload = dict(cand.get("payload") or {})
        payload.update(
            {
                "watch": True,
                "watch_rule": summary,
                "alert_id": alert_id,
                "symbol": symbol,
                "market": market,
                "kind": kind,
                "global_threshold_pct": global_threshold,
            }
        )
        payload.setdefault("threshold_pct", effective_threshold)
        cand["payload"] = payload
        if severity_override is not None:
            cand["severity"] = severity_override
        stamped.append(cand)
    return new_state, stamped


def detect_watch_sma_daily(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    rule: Any,
    now: datetime,
) -> tuple[dict, list[dict]]:
    """Daily-SMA cross watch rule over the snapshot ``sma{period}`` fields.

    ``rule``: ``{id/alert_id, kind: sma_cross, period=20,
    timeframe: 1D (only daily is evaluated here), direction:
    above|below|any, hysteresis_pct=0.1, cooldown_sec=900, severity?}``.
    (Write schema restricts direction to above|below and 1D periods to
    {20,50,200}; this detector also tolerates any/any-period and fails closed.)
    The side machine mirrors :func:`detect_watch_price` with the current
    SMA as the moving reference: a flip of the established side matching
    ``direction`` emits (``above`` = up-flip). State stores the previous
    tick's ``prev_close``/``prev_sma{period}``/``prev_above`` for evidence.
    Missing/invalid SMA or close, a non-daily timeframe, and invalid
    directions fail closed without advancing state.
    """
    now_ist = _ist_dt(now)
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if (
        _watch_kind(rule) not in _WATCH_SMA_KINDS
        or not isinstance(row, Mapping)
        or not _watch_enabled(rule)
    ):
        return state, []
    symbol = _watch_symbol(row, rule)
    if not symbol:
        return state, []
    timeframe_raw = _rule_get(rule, "timeframe")
    timeframe = "1D" if timeframe_raw is None else str(timeframe_raw).strip()
    if timeframe.lower() not in ("1d", "daily", "day", "1day"):
        return state, []
    period_value = _finite(_rule_get(rule, "period"))
    if period_value is None:
        period = WATCH_SMA_DEFAULT_PERIOD
    elif period_value <= 0 or period_value != int(period_value):
        return state, []
    else:
        period = int(period_value)
    direction_raw = str(_rule_get(rule, "direction") or "").strip().lower()
    dir_map = {
        "above": "above",
        "up": "above",
        "bullish": "above",
        "below": "below",
        "down": "below",
        "bearish": "below",
        "any": "any",
        "crosses": "any",
        "both": "any",
    }
    dir_norm = dir_map.get(direction_raw)
    if dir_norm is None:
        return state, []
    hysteresis = _finite(_rule_get(rule, "hysteresis_pct"))
    if hysteresis is None:
        hysteresis = float(WATCH_SMA_DEFAULT_HYSTERESIS_PCT)
    elif hysteresis < 0:
        hysteresis = 0.0

    sma_field = f"sma{period}"
    above_field = f"above_sma{period}"
    sma = _finite(row.get(sma_field))
    close = _watch_row_price(row)
    if sma is None or sma <= 0 or close is None:
        return state, []
    above_flag_raw = row.get(above_field)
    above_flag = (
        above_flag_raw
        if isinstance(above_flag_raw, bool)
        else close > sma
    )

    cooldown_sec = _watch_cooldown(rule, WATCH_SMA_COOLDOWN_SEC)
    seeded = (
        state.get("symbol") == symbol
        and state.get("kind") == "sma_cross"
        and state.get("period") == period
        and state.get("timeframe") == "1D"
        and state.get("direction") == dir_norm
        and _finite(state.get("hysteresis_pct")) == hysteresis
        and state.get("side") in ("above", "below", "inside")
    )
    if not seeded:
        side, _, _ = _watch_side_for(close, sma, hysteresis, None)
        fresh: dict[str, Any] = {
            "symbol": symbol,
            "kind": "sma_cross",
            "period": period,
            "timeframe": "1D",
            "direction": dir_norm,
            "hysteresis_pct": hysteresis,
            "side": side,
            "above": side == "above",
            "prev_above": None,
            "prev_close": None,
            f"prev_{sma_field}": None,
            "prev_sma": None,
            "last_close": close,
            "last_price": close,
            sma_field: sma,
            "last_sma": sma,
            "armed": True,
            "cooldown_until": None,
            "emit_count": 0,
            "seen": True,
        }
        if period == WATCH_SMA_DEFAULT_PERIOD:
            fresh["prev_sma20"] = None
            fresh["last_sma20"] = sma
        return fresh, []

    prev_side = state["side"]
    prev_close = _finite(state.get("last_close"))
    if prev_close is None:
        prev_close = _finite(state.get("prev_close"))
    prev_sma = _finite(state.get("last_sma"))
    if prev_sma is None:
        prev_sma = _finite(state.get(sma_field))
    if prev_sma is None:
        prev_sma = _finite(state.get("prev_sma"))
    side, band_hi, band_lo = _watch_side_for(close, sma, hysteresis, prev_side)
    in_cooldown, cooldown_until = _watch_cooldown_active(state, now_ist)
    emit_count = _watch_emit_count(state)
    flip, up_flip = _watch_flip(prev_side, side)
    matches = flip and (
        dir_norm == "any"
        or (dir_norm == "above" and up_flip)
        or (dir_norm == "below" and not up_flip)
    )
    prev_above = (
        prev_side == "above" if prev_side in ("above", "below") else None
    )

    state.update(
        {
            "symbol": symbol,
            "kind": "sma_cross",
            "period": period,
            "timeframe": "1D",
            "direction": dir_norm,
            "hysteresis_pct": hysteresis,
            "side": side,
            "above": side == "above",
            "prev_above": prev_above,
            "prev_close": prev_close,
            f"prev_{sma_field}": prev_sma,
            "prev_sma": prev_sma,
            "last_close": close,
            "last_price": close,
            sma_field: sma,
            "last_sma": sma,
            "armed": not in_cooldown,
            "cooldown_until": _iso(cooldown_until) if cooldown_until else None,
            "emit_count": emit_count,
            "seen": True,
        }
    )
    if period == WATCH_SMA_DEFAULT_PERIOD:
        state["prev_sma20"] = prev_sma
        state["last_sma20"] = sma

    candidates: list[dict] = []
    if matches and not in_cooldown:
        emit_count += 1
        state["emit_count"] = emit_count
        state["armed"] = False
        new_cooldown = now_ist + timedelta(seconds=cooldown_sec)
        state["cooldown_until"] = _iso(new_cooldown)
        direction = "bullish" if up_flip else "bearish"
        alert_id = _watch_alert_id(rule)
        market = _watch_market(row, rule)
        as_of = _watch_row_as_of(row, now_ist)
        distance_pct = (close - sma) / sma * 100.0
        payload: dict[str, Any] = {
            "watch": True,
            "watch_rule": _watch_rule_summary(
                rule,
                alert_id=alert_id,
                kind="sma_cross",
                symbol=symbol,
                market=market,
                cooldown_sec=cooldown_sec,
                effective_params={
                    "period": period,
                    "timeframe": "1D",
                    "direction": dir_norm,
                    "hysteresis_pct": hysteresis,
                },
            ),
            "alert_id": alert_id,
            "symbol": symbol,
            "market": market,
            "kind": "sma_cross",
            "period": period,
            "timeframe": "1D",
            "direction": dir_norm,
            "cross_direction": "up" if up_flip else "down",
            sma_field: sma,
            "sma": sma,
            "close": close,
            "prev_close": prev_close,
            f"prev_{sma_field}": prev_sma,
            "prev_sma": prev_sma,
            above_field: above_flag,
            "above": side == "above",
            "prev_above": prev_above,
            "side": side,
            "prev_side": prev_side,
            "band_hi": band_hi,
            "band_lo": band_lo,
            "distance_pct": distance_pct,
            "sma_source": "tv_snapshot_daily",
            "emit_count": emit_count,
            "cooldown_until": _iso(new_cooldown),
            "as_of": as_of,
            "frame_as_of": as_of,
        }
        if period == WATCH_SMA_DEFAULT_PERIOD:
            payload["sma20"] = sma
            payload["prev_sma20"] = prev_sma
            payload["above_sma20"] = above_flag
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="watch_sma_cross",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(row.get("sector") or "").strip() or None,
                direction=direction,
                severity=_watch_severity(rule, WATCH_SMA_DEFAULT_SEVERITY),
                title=(
                    f"{symbol} crossed {'above' if up_flip else 'below'} "
                    f"SMA{period}"
                ),
                body=(
                    f"{symbol} close {close:,.2f} crossed "
                    f"{'above' if up_flip else 'below'} daily SMA{period} "
                    f"{sma:,.2f} ({distance_pct:+.2f}%)."
                ),
                payload=payload,
                dedupe_key=f"smacross:{symbol}:1D:{direction}:{emit_count}",
            )
        )
    return state, candidates


# --------------------------------------------------------------------------- #
# Watchlist completed-candle SMA (V737 decision: FRESHNESS option B over
# BACKEND §2.4 snapshot-bucket synthesis D — see artifact README. The forming
# bar is dropped here, so a repainting intrabar cross can never emit.)
# --------------------------------------------------------------------------- #
_WATCH_SMA_TIME_KEYS = ("t", "time", "timestamp", "ts", "bar_time", "start", "datetime", "date", "index")
_WATCH_SMA_CLOSE_KEYS = ("c", "close", "Close", "last_close", "last")
_WATCH_SMA_PARTIAL_KEYS = ("is_partial", "partial", "is_forming", "forming")


def _watch_sma_tf_norm(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    if not text:
        return None
    low = text.lower()
    if low in ("1d", "daily", "day", "1day"):
        return "1D"
    return text if low in ("1m", "5m", "15m") else None


def _watch_sma_bar_dt(value: Any) -> Optional[datetime]:
    if value is None or isinstance(value, bool):
        return None
    to_pydatetime = getattr(value, "to_pydatetime", None)
    if callable(to_pydatetime):
        try:
            value = to_pydatetime()
        except Exception:
            return None
    if isinstance(value, datetime):
        return _ist_dt(value)
    # pandas Timestamp is a datetime subclass; a plain date is IST midnight.
    date_attr = getattr(value, "date", None)
    if not isinstance(value, str) and callable(date_attr) and not hasattr(value, "hour"):
        try:
            day = value.date()  # type: ignore[operator]
        except Exception:
            return None
        return datetime(day.year, day.month, day.day, tzinfo=IST)
    if isinstance(value, (int, float)):
        stamp = float(value)
        if stamp > 1e11:  # epoch milliseconds
            stamp /= 1000.0
        if stamp <= 1e9:
            return None
        try:
            return datetime.fromtimestamp(stamp, tz=IST)
        except (OverflowError, OSError, ValueError):
            return None
    if isinstance(value, str) and value.strip():
        text = value.strip()
        parsed = _parse_iso(text)
        if parsed is not None:
            return parsed
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
            try:
                return datetime.strptime(text, fmt).replace(tzinfo=IST)
            except ValueError:
                continue
    return None


def _watch_sma_partial_flag(value: Any) -> bool:
    if value is True:
        return True
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "partial", "forming")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return bool(value)
    return type(value).__name__ == "bool_" and bool(value)


def _watch_sma_candle_parts(item: Any) -> tuple[Any, Any, bool]:
    """(bar_time, close, partial) from a mapping / tuple / number / object."""
    if item is None or isinstance(item, bool):
        return None, None, False
    if isinstance(item, (int, float)):
        return None, item, False
    getter = item.get if isinstance(item, Mapping) or callable(getattr(item, "get", None)) else None
    if getter is not None:
        raw_time = next((getter(k) for k in _WATCH_SMA_TIME_KEYS if getter(k) is not None), None)
        raw_close = next((getter(k) for k in _WATCH_SMA_CLOSE_KEYS if getter(k) is not None), None)
        partial = any(_watch_sma_partial_flag(getter(k)) for k in _WATCH_SMA_PARTIAL_KEYS)
        return raw_time, raw_close, partial
    if isinstance(item, (tuple, list)):
        if len(item) == 2:
            return item[0], item[1], False
        if len(item) >= 5:  # (time, o, h, l, c, ...)
            return item[0], item[4], False
        if item:
            return item[0], item[-1], False
        return None, None, False
    raw_time = next(
        (getattr(item, k) for k in _WATCH_SMA_TIME_KEYS if getattr(item, k, None) is not None),
        None,
    )
    raw_close = next(
        (getattr(item, k) for k in _WATCH_SMA_CLOSE_KEYS if getattr(item, k, None) is not None),
        None,
    )
    partial = any(_watch_sma_partial_flag(getattr(item, k, None)) for k in _WATCH_SMA_PARTIAL_KEYS)
    return raw_time, raw_close, partial


def _watch_sma_completed_bars(
    candles: Any, timeframe: str, now: datetime
) -> list[tuple[Optional[datetime], Optional[str], float]]:
    """Completed bars only, deduped by bar_time (last wins), chronological.

    A bar is completed when it is not flagged partial/forming and its end
    (start + timeframe minutes; 15:30 IST same-day for 1D) is <= ``now``.
    Untimed closes keep input order with ``bar_time=None`` (direct-call
    convenience only — the service feeds timed frames)."""
    tf = _watch_sma_tf_norm(timeframe)
    if tf is None or candles is None:
        return []
    now_ist = _ist_dt(now)
    minutes = WATCH_SMA_TIMEFRAME_MINUTES[tf]

    raw_items = candles
    drop_last_partial_today = False
    iterrows = getattr(candles, "iterrows", None)
    columns = getattr(candles, "columns", None)
    if callable(iterrows) and columns is not None:
        raw_items = []
        try:
            attrs = getattr(candles, "attrs", {}) or {}
            drop_last_partial_today = bool(attrs.get("partial_today"))
        except Exception:
            drop_last_partial_today = False
        try:
            for idx, row in iterrows():
                raw_items.append((idx, row))
        except Exception:
            return []
    elif isinstance(candles, Mapping):
        raw_items = [candles]
    else:
        try:
            raw_items = list(candles)
        except TypeError:
            return []

    parsed: list[tuple[Optional[datetime], Optional[str], float]] = []
    for position, item in enumerate(raw_items):
        if isinstance(item, tuple) and len(item) == 2 and hasattr(item[1], "get"):
            bar_time, row, _partial = item
            raw_time, raw_close, partial = _watch_sma_candle_parts(row)
            if raw_time is None:
                raw_time = bar_time
        else:
            raw_time, raw_close, partial = _watch_sma_candle_parts(item)
        close = _finite(raw_close)
        if close is None or close <= 0 or partial:
            continue
        if drop_last_partial_today and position == len(raw_items) - 1:
            continue
        bar_dt = _watch_sma_bar_dt(raw_time)
        if bar_dt is not None:
            if tf == "1D":
                bar_date = bar_dt.date()
                today = now_ist.date()
                if bar_date > today:
                    continue
                if bar_date == today and (now_ist.hour, now_ist.minute) < (15, 30):
                    continue
            elif bar_dt + timedelta(minutes=minutes) > now_ist:
                continue
        parsed.append((bar_dt, _iso(bar_dt) if bar_dt is not None else None, close))

    timed = [bar for bar in parsed if bar[0] is not None]
    untimed = [bar for bar in parsed if bar[0] is None]
    by_time: dict[str, tuple[Optional[datetime], Optional[str], float]] = {}
    order: list[str] = []
    for bar in timed:
        key = bar[1] or ""
        if key not in by_time:
            order.append(key)
        by_time[key] = bar
    completed = [by_time[key] for key in order]
    completed.sort(key=lambda bar: bar[0] or datetime.min.replace(tzinfo=IST))
    return completed + untimed


def watch_sma_completed_bars(
    candles_completed: Any, timeframe: Any, now: datetime
) -> list[dict]:
    """Public completed-bar view for the service limb: ``[{bar_time, close}]``."""
    tf = _watch_sma_tf_norm(timeframe)
    if tf is None:
        return []
    return [
        {"bar_time": bar_time, "close": close}
        for _dt, bar_time, close in _watch_sma_completed_bars(candles_completed, tf, now)
    ]


def detect_watch_sma_completed(
    prev_state: Optional[Mapping[str, Any]],
    candles_completed: Any,
    rule: Any,
    now: datetime,
) -> tuple[dict, list[dict]]:
    """Completed-candle SMA cross watch rule (FRESHNESS option B).

    ``rule``: ``{id/alert_id, kind: sma_cross, period=20 (2..200),
    timeframe: 1m|5m|15m|1D (absent = 5m), direction: above|below|any
    (absent = above), hysteresis_pct=0.1, cooldown_sec=900, severity?,
    symbol?, market?}``. SMA is the mean of the last ``period`` *completed*
    closes (last close included); the prior-bar SMA (when ``period+1``
    bars exist) is evidence only — the cross decision is the shared
    ``_watch_side_for``/``_watch_flip`` side machine, so at ``h=0`` an
    up-cross is exactly ``prev_close <= prev_sma`` and ``close > sma``
    with an established ``below`` side. First sight / fingerprint change
    seeds silently (``emit_count`` is carried over, never reset, so dedupe
    suffixes stay monotonic across edits); a flip during cooldown advances
    the side but emits nothing (consumed); re-evaluating the same
    ``bar_time`` is a no-op.
    Insufficient history, a forming/partial trailing bar (dropped, never
    evaluated), and invalid rules fail closed without advancing state.
    """
    now_ist = _ist_dt(now)
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    if _watch_kind(rule) not in _WATCH_SMA_KINDS or not _watch_enabled(rule):
        return state, []
    symbol = _watch_symbol({}, rule)
    if not symbol and isinstance(candles_completed, (list, tuple)):
        for item in candles_completed:
            if isinstance(item, Mapping) and str(item.get("symbol") or "").strip():
                symbol = str(item["symbol"]).strip().upper()
                break
    if not symbol:
        return state, []
    timeframe_raw = _rule_get(rule, "timeframe")
    timeframe = "5m" if timeframe_raw is None else _watch_sma_tf_norm(timeframe_raw)
    if timeframe is None:
        return state, []
    period_value = _finite(_rule_get(rule, "period"))
    if period_value is None:
        period = WATCH_SMA_DEFAULT_PERIOD
    elif period_value < 2 or period_value > 200 or period_value != int(period_value):
        return state, []
    else:
        period = int(period_value)
    direction_raw = _rule_get(rule, "direction")
    if direction_raw is None or (isinstance(direction_raw, str) and not direction_raw.strip()):
        dir_norm = "above"
    else:
        dir_map = {
            "above": "above", "up": "above", "bullish": "above",
            "below": "below", "down": "below", "bearish": "below",
            "any": "any", "crosses": "any", "both": "any",
        }
        dir_norm = dir_map.get(str(direction_raw).strip().lower())
        if dir_norm is None:
            return state, []
    hysteresis = _finite(_rule_get(rule, "hysteresis_pct"))
    if hysteresis is None:
        hysteresis = float(WATCH_SMA_DEFAULT_HYSTERESIS_PCT)
    elif hysteresis < 0:
        hysteresis = 0.0

    bars = _watch_sma_completed_bars(candles_completed, timeframe, now_ist)
    if len(bars) < period:
        return state, []
    sma_field = f"sma{period}"
    above_field = f"above_sma{period}"
    curr_close = bars[-1][2]
    curr_bar_time = bars[-1][1]
    sma = sum(bar[2] for bar in bars[-period:]) / period
    prev_bar_close = bars[-2][2] if len(bars) >= 2 else None
    prev_bar_sma = (
        sum(bar[2] for bar in bars[-(period + 1):-1]) / period
        if len(bars) >= period + 1
        else None
    )

    cooldown_sec = _watch_cooldown(rule, WATCH_SMA_COOLDOWN_SEC)
    seeded = (
        state.get("symbol") == symbol
        and state.get("kind") == "sma_cross"
        and state.get("period") == period
        and state.get("timeframe") == timeframe
        and state.get("direction") == dir_norm
        and _finite(state.get("hysteresis_pct")) == hysteresis
        and state.get("side") in ("above", "below", "inside")
        and state.get("sma_source") == WATCH_SMA_COMPLETED_SOURCE
        and "last_bar_time" in state
    )
    if not seeded:
        side, _, _ = _watch_side_for(curr_close, sma, hysteresis, None)
        fresh: dict[str, Any] = {
            "symbol": symbol,
            "kind": "sma_cross",
            "period": period,
            "timeframe": timeframe,
            "direction": dir_norm,
            "hysteresis_pct": hysteresis,
            "side": side,
            "above": side == "above",
            "prev_above": None,
            "prev_close": prev_bar_close,
            f"prev_{sma_field}": prev_bar_sma,
            "prev_sma": prev_bar_sma,
            "last_close": curr_close,
            "last_price": curr_close,
            sma_field: sma,
            "sma": sma,
            "last_sma": sma,
            "last_bar_time": curr_bar_time,
            "bar_time": curr_bar_time,
            "sma_source": WATCH_SMA_COMPLETED_SOURCE,
            "evaluation": "completed_bar",
            "armed": True,
            "cooldown_until": None,
            # Preserve across a reseed (W4 service monotonicity, detector-side):
            # resetting to 0 would reuse the service dedupe suffix on the
            # next genuine cross and the DB would silently suppress it.
            "emit_count": _watch_emit_count(state),
            "seen": True,
        }
        if period == WATCH_SMA_DEFAULT_PERIOD:
            fresh["prev_sma20"] = prev_bar_sma
            fresh["last_sma20"] = sma
        return fresh, []

    if curr_bar_time is not None and state.get("last_bar_time") == curr_bar_time:
        return state, []

    prev_side = state["side"]
    prev_close = _finite(state.get("last_close"))
    if prev_close is None:
        prev_close = prev_bar_close
    prev_sma = _finite(state.get("last_sma"))
    if prev_sma is None:
        prev_sma = _finite(state.get(sma_field))
    if prev_sma is None:
        prev_sma = prev_bar_sma
    side, band_hi, band_lo = _watch_side_for(curr_close, sma, hysteresis, prev_side)
    in_cooldown, cooldown_until = _watch_cooldown_active(state, now_ist)
    emit_count = _watch_emit_count(state)
    flip, up_flip = _watch_flip(prev_side, side)
    matches = flip and (
        dir_norm == "any"
        or (dir_norm == "above" and up_flip)
        or (dir_norm == "below" and not up_flip)
    )
    prev_above = prev_side == "above" if prev_side in ("above", "below") else None

    state.update(
        {
            "symbol": symbol,
            "kind": "sma_cross",
            "period": period,
            "timeframe": timeframe,
            "direction": dir_norm,
            "hysteresis_pct": hysteresis,
            "side": side,
            "above": side == "above",
            "prev_above": prev_above,
            "prev_close": prev_close,
            f"prev_{sma_field}": prev_sma,
            "prev_sma": prev_sma,
            "last_close": curr_close,
            "last_price": curr_close,
            sma_field: sma,
            "sma": sma,
            "last_sma": sma,
            "last_bar_time": curr_bar_time,
            "bar_time": curr_bar_time,
            "sma_source": WATCH_SMA_COMPLETED_SOURCE,
            "evaluation": "completed_bar",
            "armed": not in_cooldown,
            "cooldown_until": _iso(cooldown_until) if cooldown_until else None,
            "emit_count": emit_count,
            "seen": True,
        }
    )
    if period == WATCH_SMA_DEFAULT_PERIOD:
        state["prev_sma20"] = prev_sma
        state["last_sma20"] = sma

    candidates: list[dict] = []
    if matches and not in_cooldown:
        emit_count += 1
        state["emit_count"] = emit_count
        state["armed"] = False
        new_cooldown = now_ist + timedelta(seconds=cooldown_sec)
        state["cooldown_until"] = _iso(new_cooldown)
        direction = "bullish" if up_flip else "bearish"
        alert_id = _watch_alert_id(rule)
        market = _watch_market({}, rule)
        sector_raw = _rule_get(rule, "sector")
        distance_pct = (curr_close - sma) / sma * 100.0 if sma else 0.0
        payload: dict[str, Any] = {
            "watch": True,
            "watch_rule": _watch_rule_summary(
                rule,
                alert_id=alert_id,
                kind="sma_cross",
                symbol=symbol,
                market=market,
                cooldown_sec=cooldown_sec,
                effective_params={
                    "period": period,
                    "timeframe": timeframe,
                    "direction": dir_norm,
                    "hysteresis_pct": hysteresis,
                },
            ),
            "alert_id": alert_id,
            "symbol": symbol,
            "market": market,
            "kind": "sma_cross",
            "period": period,
            "timeframe": timeframe,
            "direction": dir_norm,
            "cross_direction": "up" if up_flip else "down",
            sma_field: sma,
            "sma": sma,
            "close": curr_close,
            "prev_close": prev_close,
            f"prev_{sma_field}": prev_sma,
            "prev_sma": prev_sma,
            above_field: curr_close > sma,
            "above": side == "above",
            "prev_above": prev_above,
            "side": side,
            "prev_side": prev_side,
            "band_hi": band_hi,
            "band_lo": band_lo,
            "distance_pct": distance_pct,
            "sma_source": WATCH_SMA_COMPLETED_SOURCE,
            "evaluation": "completed_bar",
            "bar_time": curr_bar_time,
            "last_bar_time": curr_bar_time,
            "emit_count": emit_count,
            "cooldown_until": _iso(new_cooldown),
            "as_of": curr_bar_time or _iso(now_ist),
            "frame_as_of": curr_bar_time or _iso(now_ist),
        }
        if period == WATCH_SMA_DEFAULT_PERIOD:
            payload["sma20"] = sma
            payload["prev_sma20"] = prev_sma
            payload["above_sma20"] = curr_close > sma
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="watch_sma_cross",
                entity_kind="symbol",
                entity_id=symbol,
                symbol=symbol,
                sector=str(sector_raw).strip() or None if isinstance(sector_raw, str) else None,
                direction=direction,
                severity=_watch_severity(rule, WATCH_SMA_DEFAULT_SEVERITY),
                title=(
                    f"{symbol} crossed {'above' if up_flip else 'below'} "
                    f"SMA{period} ({timeframe} completed)"
                ),
                body=(
                    f"{symbol} completed {timeframe} close {curr_close:,.2f} crossed "
                    f"{'above' if up_flip else 'below'} SMA{period} "
                    f"{sma:,.2f} ({distance_pct:+.2f}%; bar {curr_bar_time})."
                ),
                payload=payload,
                dedupe_key=f"smacross:{symbol}:{timeframe}:{direction}:{emit_count}",
            )
        )
    return state, candidates


# --------------------------------------------------------------------------- #
# Index level cross (V854; pure — service owns user scoping/dedupe rewrite)
# Mirrors the watch-price side machine with no hysteresis: price > level is
# "above", price < level is "below", price == level is "inside" (never flips).
# --------------------------------------------------------------------------- #
INDEX_LEVEL_COOLDOWN_SEC = 900
INDEX_LEVEL_DEFAULT_COOLDOWN_SEC = INDEX_LEVEL_COOLDOWN_SEC
INDEX_LEVEL_DEFAULT_SEVERITY = "warning"

_INDEX_LEVEL_ALIASES = {"NSEI": "NIFTY", "NSEBANK": "BANKNIFTY"}
_INDEX_LEVEL_DIR_MAP = {
    "any": "any",
    "both": "any",
    "crosses": "any",
    "above": "above",
    "up": "above",
    "bullish": "above",
    "below": "below",
    "down": "below",
    "bearish": "below",
}


def _index_level_canonical(value: Any) -> str:
    raw = str(value or "").strip().upper().lstrip("^")
    return _INDEX_LEVEL_ALIASES.get(raw, raw)


def index_level_fingerprint(index: Any, level: Any, direction: Any) -> str:
    """sha256(index, level, direction)[:16] over a canonical JSON form."""
    lvl = _finite(level)
    canonical = json.dumps(
        {
            "index": _index_level_canonical(index),
            "level": lvl,
            "direction": str(direction or "any").strip().lower(),
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _index_level_side(price: float, level: float) -> str:
    if price > level:
        return "above"
    if price < level:
        return "below"
    return "inside"


def detect_index_level_cross(
    prev_state: Optional[Mapping[str, Any]],
    row: Any,
    rule: Any = None,
    now: Optional[datetime] = None,
    *,
    level: Optional[float] = None,
    direction: Optional[str] = None,
    index: Optional[str] = None,
    alert_id: Optional[str] = None,
    cooldown_sec: Optional[float] = None,
    price: Optional[float] = None,
) -> tuple[dict, list[dict]]:
    """One index tick against a per-user level alert (V854).

    Canonical call mirrors :func:`detect_watch_price`:
    ``(prev_state, index_row, rule, now)`` where ``rule`` carries
    ``{id/alert_id, index, level, direction: any|above|below,
    cooldown_sec (null = 900), enabled, severity?}`` (flat or nested
    ``params``). For convenience ``rule`` may be a bare numeric level and
    ``row`` a bare numeric price, with ``level=``/``direction=``/
    ``index=`` keyword overrides.

    First sight — or a fingerprint (index/level/direction) change — seeds
    the side silently and preserves ``emit_count``. A flip
    (``_watch_flip``: both sides above/below; ``inside`` never flips)
    matching the rule direction emits ``index_level_cross``; a flip during
    cooldown advances the side but is consumed. ``emit_count`` increments
    only on emitted flips. Stale/error rows and missing/non-finite/
    non-positive prices/levels fail closed without advancing state.
    """
    now_ist = _ist_dt(now) if now is not None else _ist_dt(datetime.now(IST))
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}

    # --- resolve level / direction / index / cooldown / alert id ---
    lvl = _finite(level)
    if lvl is None and isinstance(rule, (int, float)) and not isinstance(rule, bool):
        lvl = _finite(rule)
    if lvl is None:
        lvl = _finite(_rule_get(rule, "level"))
    if lvl is None:
        lvl = _finite(_rule_get(rule, "threshold"))
    if lvl is None or lvl <= 0:
        return state, []

    dir_raw = direction if direction is not None else _rule_get(rule, "direction", "any")
    dir_norm = _INDEX_LEVEL_DIR_MAP.get(str(dir_raw or "any").strip().lower())
    if dir_norm is None:
        return state, []

    if not _watch_enabled(rule):
        return state, []

    idx = ""
    if index:
        idx = _index_level_canonical(index)
    if not idx:
        idx = _index_level_canonical(_rule_get(rule, "index") or _rule_get(rule, "symbol"))
    if not idx and isinstance(row, Mapping):
        idx = canonical_index_id(row) or ""
    if not idx:
        idx = "NIFTY"

    aid = str(alert_id or _watch_alert_id(rule) or "").strip()
    cd_value = cooldown_sec if cooldown_sec is not None else _rule_get(rule, "cooldown_sec")
    cd = _finite(cd_value)
    cooldown_eff = float(INDEX_LEVEL_COOLDOWN_SEC) if cd is None or cd < 0 else float(cd)

    # --- resolve price ---
    px = _finite(price)
    if px is None and isinstance(row, (int, float)) and not isinstance(row, bool):
        px = _finite(row)
    if px is None and isinstance(row, Mapping):
        if row.get("stale") or row.get("error"):
            return state, []
        for key in ("price", "close", "last", "last_price", "last_close"):
            px = _finite(row.get(key))
            if px is not None:
                break
    if px is None or px <= 0:
        return state, []

    fingerprint = index_level_fingerprint(idx, lvl, dir_norm)
    prev_emit = _watch_emit_count(state)
    prev_price = _finite(state.get("last_price"))
    stored_fp = state.get("fingerprint") or state.get("index_fingerprint")
    fp_ok = stored_fp is None or stored_fp == fingerprint
    state_idx = _index_level_canonical(state.get("index")) if state.get("index") else ""
    fields_ok = (
        (not state_idx or state_idx == idx)
        and (_finite(state.get("level")) is None or _finite(state.get("level")) == lvl)
        and (not state.get("direction") or str(state.get("direction")).strip().lower() == dir_norm)
    )
    seeded = bool(
        fp_ok
        and fields_ok
        and state.get("side") in ("above", "below", "inside")
    )
    if not seeded:
        side = _index_level_side(px, lvl)
        return (
            {
                "index": idx,
                "level": lvl,
                "direction": dir_norm,
                "side": side,
                "prev_side": None,
                "prev_price": prev_price,
                "last_price": px,
                "alert_id": aid,
                "fingerprint": fingerprint,
                "index_fingerprint": fingerprint,
                "armed": True,
                "cooldown_until": None,
                # Preserved across reseeds: dedupe suffixes stay monotonic.
                "emit_count": prev_emit,
                "seen": True,
            },
            [],
        )

    prev_side = state["side"]
    side = _index_level_side(px, lvl)
    in_cooldown, cooldown_until = _watch_cooldown_active(state, now_ist)
    flip, up_flip = _watch_flip(prev_side, side)
    matches = flip and (
        dir_norm == "any"
        or (dir_norm == "above" and up_flip)
        or (dir_norm == "below" and not up_flip)
    )
    emit_count = prev_emit
    state.update(
        {
            "index": idx,
            "level": lvl,
            "direction": dir_norm,
            "side": side,
            "prev_side": prev_side,
            "prev_price": prev_price,
            "last_price": px,
            "alert_id": aid,
            "fingerprint": fingerprint,
            "index_fingerprint": fingerprint,
            "armed": not in_cooldown,
            "cooldown_until": _iso(cooldown_until) if cooldown_until else None,
            "emit_count": emit_count,
            "seen": True,
        }
    )

    candidates: list[dict] = []
    if matches and not in_cooldown:
        emit_count += 1
        state["emit_count"] = emit_count
        state["armed"] = False
        new_cooldown = now_ist + timedelta(seconds=cooldown_eff)
        state["cooldown_until"] = _iso(new_cooldown)
        crossing = "above" if up_flip else "below"
        candidates.append(
            _candidate(
                now=now_ist,
                event_type="index_level_cross",
                entity_kind="symbol",
                entity_id=idx,
                symbol=idx,
                direction="bullish" if up_flip else "bearish",
                severity=_watch_severity(rule, INDEX_LEVEL_DEFAULT_SEVERITY),
                title=f"{idx} crossed {crossing} {lvl:,.2f}",
                body=(
                    f"{idx} price {px:,.2f} crossed {crossing} the index level "
                    f"{lvl:,.2f}."
                ),
                payload={
                    "index": idx,
                    "level": lvl,
                    "direction": dir_norm,
                    "price": px,
                    "side": side,
                    "prev_side": prev_side,
                    "cross_direction": crossing,
                    "alert_id": aid,
                    "emit_count": emit_count,
                    "cooldown_until": _iso(new_cooldown),
                    "fingerprint": fingerprint,
                },
                dedupe_key=f"indexlevel:{aid or idx}:{emit_count}",
            )
        )
    return state, candidates


# --------------------------------------------------------------------------- #
# Index constituent move (per-user index alert kind; 5-min change)
# --------------------------------------------------------------------------- #
#: 0.02% (2 bps) is the requested default and is very noisy on live tape;
#: kept as one named constant plus a per-alert override so it stays tunable.
CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT = 0.02
CONSTITUENT_MOVE_MAX_THRESHOLD_PCT = 50.0
CONSTITUENT_MOVE_WINDOW_MIN = 5
CONSTITUENT_MOVE_SUPPORTED_WINDOWS = (5,)
CONSTITUENT_MOVE_COOLDOWN_SEC = INDEX_LEVEL_COOLDOWN_SEC
#: Defensive caps: an index alert fans out over every constituent.
CONSTITUENT_MOVE_MAX_EMITS_PER_TICK = 10
CONSTITUENT_MOVE_MAX_EVALUATED_PER_TICK = 1000
CONSTITUENT_MOVE_DEFAULT_SEVERITY = "warning"

_CONSTITUENT_DIRECTIONS = ("any", "up", "down")
_CONSTITUENT_DIRECTION_ALIASES = {"above": "up", "below": "down", "both": "any", "crosses": "any"}


def index_constituent_fingerprint(
    index: Any, direction: Any, threshold_pct: Any, window_min: Any
) -> str:
    """sha256(index, direction, threshold, window)[:16] canonical-JSON form."""
    canonical = json.dumps(
        {
            "index": _index_level_canonical(index),
            "direction": str(direction or "any").strip().lower(),
            "threshold_pct": _finite(threshold_pct),
            "window_min": _finite(window_min),
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def detect_constituent_move(
    prev_state: Optional[Mapping[str, Any]],
    row: Mapping[str, Any],
    rule: Any = None,
    now: Optional[datetime] = None,
    *,
    threshold_pct: Optional[float] = None,
    direction: Optional[str] = None,
    index: Optional[str] = None,
    alert_id: Optional[str] = None,
    cooldown_sec: Optional[float] = None,
    window_min: Optional[int] = None,
) -> tuple[dict, list[dict]]:
    """One constituent row against a per-user index constituent-move alert.

    Reads the same snapshot field the ``pct_move_5m`` watch kind does
    (``change_5m``). Emits at most one ``index_constituent_move`` candidate
    per call when ``|change_5m| >= threshold_pct`` matches the rule
    direction (``any|up|down``). State is per (alert, symbol):
    ``{side, last_emit_at_epoch, last_bucket, retreated, emit_count}``.

    Re-emit rules mirror :func:`detect_nifty500_move`: first crossing, a side
    flip, or the same side after the rule cooldown elapsed AND a retreat tick
    was seen. The 5-min bucket in the dedupe key is the hard same-bucket
    backstop; the service owns the final user/alert-prefixed dedupe key and
    the persisted state fingerprint. Missing/non-finite ``change_5m`` never
    emits or advances.
    """
    now_ist = _ist_dt(now) if now is not None else _ist_dt(datetime.now(IST))
    state = dict(prev_state) if isinstance(prev_state, Mapping) else {}
    symbol = str(row.get("symbol") or "").strip().upper() if isinstance(row, Mapping) else ""
    if not symbol:
        return state, []
    change_5m = _finite(row.get("change_5m"))
    if change_5m is None:
        return state, []

    thr = _finite(threshold_pct if threshold_pct is not None else _rule_get(rule, "threshold_pct"))
    if thr is None:
        thr = float(CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT)
    if thr <= 0 or thr > CONSTITUENT_MOVE_MAX_THRESHOLD_PCT:
        return state, []

    dir_raw = direction if direction is not None else _rule_get(rule, "direction", "any")
    dir_norm = _CONSTITUENT_DIRECTION_ALIASES.get(
        str(dir_raw or "any").strip().lower(), str(dir_raw or "any").strip().lower()
    )
    if dir_norm not in _CONSTITUENT_DIRECTIONS:
        return state, []

    window_raw = window_min if window_min is not None else _rule_get(rule, "window_min")
    window_eff = int(_finite(window_raw)) if _finite(window_raw) is not None else CONSTITUENT_MOVE_WINDOW_MIN
    if window_eff not in CONSTITUENT_MOVE_SUPPORTED_WINDOWS:
        return state, []

    if not _watch_enabled(rule):
        return state, []

    idx = _index_level_canonical(index or _rule_get(rule, "index") or _rule_get(rule, "symbol"))
    aid = str(alert_id or _watch_alert_id(rule) or "").strip()
    cooldown_eff = max(0.0, _watch_cooldown(rule, float(CONSTITUENT_MOVE_COOLDOWN_SEC)))
    if cooldown_sec is not None:
        explicit = _finite(cooldown_sec)
        if explicit is not None:
            cooldown_eff = max(0.0, explicit)

    now_epoch = now_ist.timestamp()
    bucket = int(now_epoch) // 300
    prev_side = state.get("side") if state.get("side") in ("bullish", "bearish") else None
    if prev_side is not None and abs(change_5m) < thr * PRICE_MOVE_RETREAT_FRACTION:
        state["retreated"] = True
    state["last_change_5m"] = change_5m

    cur_side = "bullish" if change_5m > 0 else "bearish"
    direction_ok = (
        dir_norm == "any"
        or (dir_norm == "up" and change_5m > 0)
        or (dir_norm == "down" and change_5m < 0)
    )
    last_emit = _finite(state.get("last_emit_at_epoch"))
    cooldown_elapsed = last_emit is None or now_epoch - last_emit >= cooldown_eff
    same_bucket = state.get("last_bucket") == bucket
    emit = (
        abs(change_5m) >= thr
        and direction_ok
        and not same_bucket
        and (
            prev_side is None
            or cur_side != prev_side
            or (cooldown_elapsed and bool(state.get("retreated")))
        )
    )
    if not emit:
        return state, []

    emit_count = int(_finite(state.get("emit_count")) or 0) + 1
    state.update(
        {
            "side": cur_side,
            "last_emit_at_epoch": now_epoch,
            "last_bucket": bucket,
            "retreated": False,
            "emit_count": emit_count,
        }
    )
    return state, [
        _candidate(
            now=now_ist,
            event_type="index_constituent_move",
            entity_kind="symbol",
            entity_id=symbol,
            symbol=symbol,
            sector=str(row.get("sector") or "").strip() or None,
            direction=cur_side,
            severity=_watch_severity(rule, CONSTITUENT_MOVE_DEFAULT_SEVERITY),
            title=f"{symbol} moved {change_5m:+.2f}% in 5m",
            body=(
                f"{symbol} moved {change_5m:+.2f}% in {window_eff}m"
                f"{f' ({idx} constituent)' if idx else ''}, threshold {thr:g}%."
            ),
            payload={
                "index": idx or None,
                "symbol": symbol,
                "change_5m": change_5m,
                "threshold_pct": thr,
                "direction": dir_norm,
                "move_direction": cur_side,
                "window_min": window_eff,
                "bucket": bucket,
                "alert_id": aid,
                "emit_count": emit_count,
                "constituent": True,
            },
            dedupe_key=f"indexconst:{aid or idx}:{symbol}:{bucket}",
        )
    ]
