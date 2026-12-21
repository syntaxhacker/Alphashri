"""Pure-detector fixture-series tests (PLAN §5: fixture series per detector)."""

import copy
import inspect
import sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from api.notifier.detectors import (  # noqa: E402
    INDEX_MOVE_CONFIRM_TICKS,
    INDEX_MOVE_SAMPLE_CAP,
    PRICE_MOVE_MAX_EMITS_PER_DAY,
    PRICE_MOVE_MIN_VALUE_TRADED_INR,
    VELOCITY_CONFIRM_TICKS,
    VELOCITY_TURNOVER_RATIO_MIN,
    VELOCITY_TURNOVER_RELVOL_MIN,
    WATCH_PRICE_COOLDOWN_SEC,
    WATCH_SMA_COOLDOWN_SEC,
    canonical_index_id,
    detect_52w_eod_reconcile,
    detect_52w_touch,
    detect_index_move,
    detect_index_level_cross,
    detect_constituent_move,
    detect_pattern_transitions,
    detect_pattern_trigger_cross,
    detect_price_move,
    detect_watch_pct_move,
    detect_watch_price,
    detect_watch_sma_completed,
    detect_watch_sma_daily,
    detect_sr_break,
    detect_sr_levels,
    detect_sr_touch,
    eligible_levels,
    level_key_of,
    sr_is_near,
    sr_state_key,
    detect_sector_turn,
    detect_sector_velocity_spike,
    detect_volume_spike,
    normalize_universe,
    params_for_universe,
    pattern_identity,
)

pytestmark = pytest.mark.unit

IST = config.IST
ET = ZoneInfo("America/New_York")
CR = 10_000_000  # 1 crore in INR
M = 1_000_000  # 1 million USD


def at(hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(2026, 12, 9, hour, minute, second, tzinfo=IST)


def at_et(hour: int, minute: int, second: int = 0) -> datetime:
    return datetime(2026, 12, 9, hour, minute, second, tzinfo=ET)


def sr_at(seconds: int = 0, *, day: int = 9) -> datetime:
    return datetime(2026, 12, day, 9, 15, tzinfo=IST) + timedelta(seconds=seconds)


def sr_row(close, **overrides):
    row = {"symbol": "RELIANCE", "sector": "ENERGY", "close": close}
    row.update(overrides)
    return row


def sr_resistance_level(**overrides):
    level = {"level_key": "lvlR100", "id": "r100id", "symbol": "RELIANCE",
             "timeframe": "1D", "as_of": "2026-12-08", "kind": "resistance",
             "source": "price_action", "geometry": "horizontal", "side": "above",
             "price": 100.0, "strength": 0.8, "touches": 2, "label": "Resistance"}
    level.update(overrides)
    return level


def sr_zone_level(**overrides):
    level = {"level_key": "lvlSzone", "symbol": "RELIANCE", "timeframe": "1D",
             "as_of": "2026-12-08", "kind": "support", "source": "price_action",
             "geometry": "zone", "bottom": 98.0, "top": 99.0, "strength": 0.6,
             "touches": 1, "label": "Support"}
    level.update(overrides)
    return level


SR_RES = sr_resistance_level()
SR_ZONE_SUP = sr_zone_level()


def run_sr(state, steps, levels, **kwargs):
    """steps: list of (close|row, when). Returns (state, events)."""
    events = []
    for payload, when in steps:
        r = payload if isinstance(payload, dict) else sr_row(payload)
        state, found = detect_sr_levels(state, r, levels, when, **kwargs)
        events.extend(found)
    return state, events


def seeded_sr(close=99.5, when=None, levels=(SR_RES,)):
    state, events = detect_sr_levels(None, sr_row(close), list(levels), when or sr_at(0))
    assert events == []
    return state


def sector(signed_cr: float, turnover_cr: float = 6000.0, median: float = 0.3) -> dict:
    median_signed = median if signed_cr >= 0 else -abs(median)
    return {
        "sector": "BANKING",
        "signed_turnover": signed_cr * CR,
        "turnover": turnover_cr * CR,
        "median_change": median_signed,
    }


def run_sector(state, rows_with_times):
    events = []
    for row, when in rows_with_times:
        state, found = detect_sector_turn(state, row, when)
        events.extend(found)
    return state, events


def confirmed_sector_state(sign: int = -1):
    """21 negative 30 s ticks from 09:15: confirmed seeded, warm-up satisfied."""
    start = at(9, 15)
    rows = [(sector(sign * 60), start + timedelta(seconds=30 * i)) for i in range(21)]
    state, events = run_sector(None, rows)
    assert events == []  # seeding never emits
    assert state["confirmed_sign"] == sign
    return state, start + timedelta(seconds=30 * 21)


def test_sector_first_tick_seeds_and_flap_never_flips():
    state, events = run_sector(None, [(sector(-60), at(9, 15))])
    assert events == []
    assert state["samples"] and state["confirmed_sign"] is None

    # One isolated opposite tick (1-tick blip) then back: no flip.
    state, nxt = confirmed_sector_state(sign=-1)
    state, events = run_sector(
        state,
        [
            (sector(60), nxt),
            (sector(-60), nxt + timedelta(seconds=30)),
            (sector(-60), nxt + timedelta(seconds=60)),
        ],
    )
    assert events == []
    assert state["confirmed_sign"] == -1


def test_sector_sign_flip_sustained_emits_once_then_lockout_blocks_reverse():
    state, nxt = confirmed_sector_state(sign=-1)
    flip_at = nxt
    state, events = run_sector(
        state,
        [(sector(60), flip_at + timedelta(seconds=30 * i)) for i in range(3)],
    )
    assert len(events) == 1
    event = events[0]
    assert event["event_type"] == "sector_turn_bullish"
    assert event["direction"] == "bullish"
    assert event["severity"] == "warning"
    assert event["dedupe_key"].startswith("sector_turn:BANKING:bullish:2026-12-09:")
    assert event["payload"]["previous_confirmed_sign"] == -1

    # Opposite sustained flip inside the 10 min lockout is ignored.
    back = flip_at + timedelta(seconds=90)
    state, events = run_sector(
        state,
        [(sector(-60), back + timedelta(seconds=30 * i)) for i in range(3)],
    )
    assert events == []
    assert state["confirmed_sign"] == 1

    # After the lockout a sustained reverse flip fires as a new event.
    later = flip_at + timedelta(minutes=11)
    state, events = run_sector(
        state,
        [(sector(-60), later + timedelta(seconds=30 * i)) for i in range(3)],
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "sector_turn_bearish"
    assert events[0]["dedupe_key"] != event["dedupe_key"]


def test_sector_deadband_dithering_and_below_deadband_reset():
    state, nxt = confirmed_sector_state(sign=-1)
    # +60cr candidate x2, then ₹10cr (< ₹25cr exit) resets the count.
    state, events = run_sector(
        state,
        [
            (sector(60), nxt),
            (sector(60), nxt + timedelta(seconds=30)),
            (sector(10), nxt + timedelta(seconds=60)),
            (sector(60), nxt + timedelta(seconds=90)),
        ],
    )
    assert events == []  # never reached 3 sustained ticks
    assert state["candidate_count"] == 1


def test_sector_below_deadband_and_opposite_median_do_not_advance():
    state, nxt = confirmed_sector_state(sign=-1)
    row = sector(60)
    row["median_change"] = -0.4  # median disagrees with signed sign
    state, events = run_sector(
        state,
        [(row, nxt + timedelta(seconds=30 * i)) for i in range(3)],
    )
    assert events == []
    assert state["candidate_count"] == 0


def test_sector_warmup_suppresses_flip_until_20_samples_and_10_minutes():
    start = at(9, 15)
    state, events = run_sector(
        None, [(sector(-60), start + timedelta(seconds=30 * i)) for i in range(3)]
    )
    assert events == [] and state["confirmed_sign"] == -1
    # Sustained opposite sign before warm-up: discarded, not a silent flip.
    state, events = run_sector(
        state,
        [(sector(60), start + timedelta(seconds=90 + 30 * i)) for i in range(3)],
    )
    assert events == []
    assert state["confirmed_sign"] == -1


def velocity_samples(count: int = 60):
    samples = []
    start = at(9, 15)
    for i in range(count):
        samples.append(
            [
                (start + timedelta(seconds=30 * i)).isoformat(),
                (100 + i) * CR,
                (1000 + 10 * i) * CR,
            ]
        )
    return samples


def vel_row(samples, ref_index_from_end, delta_cr, turnover_delta_cr, *, sector="BANKING"):
    ref = samples[ref_index_from_end]
    return {
        "sector": sector,
        "signed_turnover": ref[1] + delta_cr * CR,
        "turnover": ref[2] + turnover_delta_cr * CR,
        "median_change": 0.5,
    }


def test_sector_velocity_spike_threshold_emits():
    # Trailing 5m signed delta is ₹10cr/tick-window; spike adds ₹120cr.
    # Persistence: tick 1 only arms pending, tick 2 emits, tick 3 cooldown.
    samples = velocity_samples()
    spike_time = at(9, 15) + timedelta(seconds=30 * 60)  # 09:45:00
    row = vel_row(samples, -10, 120, 300)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, row, spike_time
    )
    assert events == []
    assert state["vel_pending"] == {
        "dir": "bullish",
        "count": 1,
        "first_seen": spike_time.isoformat(),
    }

    tick2 = spike_time + timedelta(seconds=30)
    row2 = vel_row(samples, -9, 120, 300)  # ref i=51: 151cr/1510cr -> 271/1810
    state, events = detect_sector_velocity_spike(state, row2, tick2)
    assert len(events) == 1
    assert events[0]["event_type"] == "sector_velocity_spike"
    assert events[0]["severity"] == "high"  # 120cr >= 100cr and 12x >= 5x
    assert events[0]["payload"]["delta_signed_5m"] == pytest.approx(120 * CR)
    assert events[0]["payload"]["turnover_relvol"] == pytest.approx(3.0)
    assert events[0]["payload"]["turnover_ratio"] == pytest.approx(2.5)
    assert events[0]["payload"]["confirm_ticks"] == VELOCITY_CONFIRM_TICKS == 2
    assert events[0]["payload"]["pending_count"] == 2
    assert events[0]["payload"]["pending_since"] == spike_time.isoformat()
    assert events[0]["payload"]["universe"] == "india"
    assert events[0]["payload"]["currency"] == "INR"
    assert events[0]["payload"]["min_delta"] == 250_000_000
    bucket = int(tick2.timestamp()) // 300
    assert events[0]["dedupe_key"] == f"sector_vel:BANKING:bullish:2026-12-09:{bucket}"
    assert state["vel_pending"] == {}
    assert state["velocity_armed"] is False
    assert state["velocity_cooldown_until"] == (tick2 + timedelta(seconds=1800)).isoformat()

    # Tick 3 arithmetically qualifies but cooldown suppresses and builds none.
    tick3 = tick2 + timedelta(seconds=30)
    row3 = vel_row(samples, -8, 120, 300)
    state, events3 = detect_sector_velocity_spike(state, row3, tick3)
    assert events3 == []
    assert state["vel_pending"] == {}


def test_sector_velocity_first_30_minutes_disabled():
    samples = velocity_samples(10)  # 09:15..09:19:30
    row = {
        "sector": "BANKING",
        "signed_turnover": samples[-1][1] + 500 * CR,
        "turnover": samples[-1][2] + 500 * CR,
        "median_change": 0.5,
    }
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples},
        row,
        at(9, 15) + timedelta(seconds=30 * 10),
    )
    assert events == []
    assert state["vel_pending"] == {}  # warm-up ticks never count


def test_sector_velocity_direction_flip_resets_pending():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    assert events == [] and state["vel_pending"]["dir"] == "bullish"

    t2 = t1 + timedelta(seconds=30)
    bear = vel_row(samples, -9, -120, 300)  # ref i=51 151cr -> 31cr, turnover +300cr
    state, events = detect_sector_velocity_spike(state, bear, t2)
    assert events == []
    assert state["vel_pending"] == {
        "dir": "bearish",
        "count": 1,
        "first_seen": t2.isoformat(),
    }

    t3 = t2 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -8, -120, 300), t3)
    assert len(events) == 1
    assert events[0]["direction"] == "bearish"
    assert events[0]["payload"]["pending_count"] == 2
    assert events[0]["payload"]["pending_since"] == t2.isoformat()


def test_sector_velocity_nonqualifying_tick_resets_pending():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    assert events == [] and state["vel_pending"]["count"] == 1

    t2 = t1 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -9, 1, 10), t2)
    assert events == [] and state["vel_pending"] == {}

    t3 = t2 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -8, 120, 300), t3)
    assert events == [] and state["vel_pending"]["count"] == 1  # proves the reset

    t4 = t3 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -7, 120, 300), t4)
    assert len(events) == 1


def test_sector_velocity_stale_pending_expires():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    assert events == [] and state["vel_pending"]["count"] == 1

    # 360s later: vs tick-1 sample (270/1800) -> 390/2100 still qualifies
    # arithmetically, but pending is older than the 300s TTL, so it restarts.
    t2 = at(9, 51)
    row2 = {
        "sector": "BANKING",
        "signed_turnover": 390 * CR,
        "turnover": 2100 * CR,
        "median_change": 0.5,
    }
    state, events = detect_sector_velocity_spike(state, row2, t2)
    assert events == []
    assert state["vel_pending"] == {"dir": "bullish", "count": 1, "first_seen": t2.isoformat()}

    state, events = detect_sector_velocity_spike(state, row2, t2 + timedelta(seconds=30))
    assert len(events) == 1 and events[0]["payload"]["pending_count"] == 2


def test_sector_velocity_pending_ttl_exact_300_boundary_confirms():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, _events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    t2 = t1 + timedelta(seconds=300)  # exactly VELOCITY_PENDING_TTL_SEC later
    row2 = {
        "sector": "BANKING",
        "signed_turnover": 390 * CR,
        "turnover": 2100 * CR,
        "median_change": 0.5,
    }
    state, events = detect_sector_velocity_spike(state, row2, t2)
    assert len(events) == 1  # 0 <= elapsed <= TTL is inclusive
    assert events[0]["payload"]["pending_count"] == 2
    assert events[0]["payload"]["pending_since"] == t1.isoformat()
    bucket = int(t2.timestamp()) // 300
    assert events[0]["dedupe_key"] == f"sector_vel:BANKING:bullish:2026-12-09:{bucket}"


def test_sector_velocity_corrupt_pending_treated_as_empty():
    samples = velocity_samples()
    prev = {
        "date": "2026-12-09",
        "samples": velocity_samples(),
        "vel_pending": {"dir": "sideways", "count": "x", "first_seen": "junk"},
    }
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(prev, vel_row(samples, -10, 120, 300), t1)
    assert events == []
    assert state["vel_pending"] == {
        "dir": "bullish",
        "count": 1,
        "first_seen": t1.isoformat(),
    }


def test_sector_velocity_high_severity_requires_100cr():
    # 50cr = 5x median (10cr) and >= 25cr floor, but < VELOCITY_HIGH_MIN_DELTA_INR.
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 50, 300), t1
    )
    assert events == []
    t2 = t1 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -9, 50, 300), t2)
    assert len(events) == 1
    assert events[0]["severity"] == "warning"  # D12: pre-patch literal would say high


def test_sector_velocity_date_rollover_clears_pending():
    prev = {
        "date": "2026-12-09",
        "samples": velocity_samples(),
        "vel_pending": {"dir": "bullish", "count": 1, "first_seen": at(9, 45).isoformat()},
        "velocity_cooldown_until": at(10, 15).isoformat(),
    }
    next_day = datetime(2026, 12, 10, 9, 45, tzinfo=IST)
    row = {"sector": "BANKING", "signed_turnover": 270 * CR, "turnover": 1800 * CR}
    state, events = detect_sector_velocity_spike(prev, row, next_day)
    assert events == []
    assert state["date"] == "2026-12-10"
    assert state["vel_pending"] == {}
    assert "velocity_cooldown_until" not in state
    assert len(state["samples"]) == 1  # prior-day samples wiped with the state


def test_sector_velocity_seeded_count_clamped_to_confirm_ticks():
    samples = velocity_samples()
    t1 = at(9, 45)
    prev = {
        "date": "2026-12-09",
        "samples": velocity_samples(),
        "vel_pending": {"dir": "bullish", "count": 5, "first_seen": t1.isoformat()},
    }
    t2 = t1 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(prev, vel_row(samples, -9, 120, 300), t2)
    assert len(events) == 1  # clamped seeded count emits on this qualifying tick
    assert events[0]["payload"]["pending_count"] == VELOCITY_CONFIRM_TICKS == 2
    assert events[0]["payload"]["pending_since"] == t1.isoformat()
    assert state["vel_pending"] == {}


def test_sector_velocity_warmup_sparse_samples_do_not_count():
    samples = []
    start = at(9, 15)
    for i in range(8):  # every 300s: span >= 1800s but < 20 trailing deltas
        samples.append(
            [
                (start + timedelta(seconds=300 * i)).isoformat(),
                (100 + i) * CR,
                (1000 + 10 * i) * CR,
            ]
        )
    row = {
        "sector": "BANKING",
        "signed_turnover": samples[-1][1] + 500 * CR,
        "turnover": samples[-1][2] + 500 * CR,
        "median_change": 0.5,
    }
    spike_t = start + timedelta(seconds=300 * 8)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, row, spike_t
    )
    assert events == []
    assert state["vel_pending"] == {}


def test_sector_velocity_missing_signed_resets_pending():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, _events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    assert state["vel_pending"]["count"] == 1
    row = {"sector": "BANKING", "signed_turnover": None, "turnover": 1800 * CR}
    state, events = detect_sector_velocity_spike(state, row, t1 + timedelta(seconds=30))
    assert events == []
    assert state["vel_pending"] == {}


def us_sector(signed_usd: float, turnover_usd: float = 6000 * M, median: float = 0.3) -> dict:
    return {
        "sector": "Finance",
        "signed_turnover": signed_usd,
        "turnover": turnover_usd,
        "median_change": median if signed_usd >= 0 else -abs(median),
    }


def run_us_sector(state, rows_with_times):
    events = []
    for row, when in rows_with_times:
        state, found = detect_sector_turn(state, row, when, universe="us")
        events.extend(found)
    return state, events


def confirmed_us_sector_state(sign: int = -1):
    start = at_et(9, 30)
    rows = [(us_sector(sign * 200 * M, median=-0.3 if sign < 0 else 0.3), start + timedelta(seconds=30 * i)) for i in range(21)]
    state, events = run_us_sector(None, rows)
    assert events == [] and state["confirmed_sign"] == sign
    return state, start + timedelta(seconds=30 * 21)


def test_us_sector_deadband_no_arm():
    # US-1: +$80M is below the $150M entry deadband (above $75M exit: held).
    state, nxt = confirmed_us_sector_state(sign=-1)
    state, events = run_us_sector(
        state, [(us_sector(80 * M), nxt + timedelta(seconds=30 * i)) for i in range(3)]
    )
    assert events == []
    assert state["candidate_count"] == 0


def test_us_sector_exit_band_hold():
    # US-2: +$115.6M (Process-Industries magnitude) is in the exit/entry hold band.
    state, nxt = confirmed_us_sector_state(sign=-1)
    state, events = run_us_sector(
        state, [(us_sector(115.6 * M), nxt + timedelta(seconds=30 * i)) for i in range(3)]
    )
    assert events == []
    assert state["candidate_count"] == 0


def test_us_sector_deadband_arms_and_fires():
    # US-3
    state, nxt = confirmed_us_sector_state(sign=-1)
    state, events = run_us_sector(
        state, [(us_sector(160 * M), nxt + timedelta(seconds=30 * i)) for i in range(3)]
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "sector_turn_bullish"
    assert events[0]["payload"]["deadband_usd"] == 150_000_000
    assert "deadband_inr" not in events[0]["payload"]
    assert events[0]["payload"]["universe"] == "us"
    assert events[0]["payload"]["currency"] == "USD"
    assert "$160.0M" in events[0]["body"] and "₹" not in events[0]["body"]


def test_us_sector_exit_reset_in_usd():
    # US-4: a $50M tick (< $75M exit) restarts the candidate count.
    state, nxt = confirmed_us_sector_state(sign=-1)
    state, events = run_us_sector(
        state, [(us_sector(160 * M), nxt + timedelta(seconds=30 * i)) for i in range(2)]
    )
    assert events == [] and state["candidate_count"] == 2
    state, _ = run_us_sector(state, [(us_sector(50 * M), nxt + timedelta(seconds=60))])
    assert state["candidate_count"] == 0
    state, events = run_us_sector(
        state, [(us_sector(160 * M), nxt + timedelta(seconds=90 + 30 * i)) for i in range(2)]
    )
    assert events == []  # needs a third consecutive $160M tick
    state, events = run_us_sector(state, [(us_sector(160 * M), nxt + timedelta(seconds=150))])
    assert len(events) == 1


def test_us_price_move_et_exemption():
    # US-5
    row = {"symbol": "AAPL", "change": 6.0, "change_5m": 0.5, "close": 300.0}
    state, ev = detect_price_move(
        None, {"symbol": "AAPL", "change": 0.0, "change_5m": 0.0}, at_et(9, 31), universe="us"
    )
    assert ev == []
    state, ev = detect_price_move(state, row, at_et(9, 45), universe="us")
    assert ev == []  # 15 min after ET open: day move still exempt
    state, ev = detect_price_move(state, row, at_et(10, 5), universe="us")
    assert len(ev) == 1
    assert ev[0]["payload"]["trigger_kind"] == "day"
    assert ev[0]["payload"]["universe"] == "us"


def test_us_exemption_clock_really_switched():
    # US-6: same instants under default (india) params fire at ET 09:45.
    row = {"symbol": "AAPL", "change": 6.0, "change_5m": 0.5, "close": 300.0}
    state, _ = detect_price_move(
        None, {"symbol": "AAPL", "change": 0.0, "change_5m": 0.0}, at_et(9, 31)
    )
    _state, ev = detect_price_move(state, row, at_et(9, 45))  # ET 09:45 = IST 19:15
    assert len(ev) == 1


def us_velocity_samples(count: int = 60):
    samples = []
    start = at_et(9, 30)
    for i in range(count):
        samples.append(
            [
                (start + timedelta(seconds=30 * i)).isoformat(),
                (1000 + i) * M,  # $1M/tick signed drift -> 5m median $10M
                (10_000 + 100 * i) * M,  # $100M/tick turnover drift
            ]
        )
    return samples


def _us_vel_sequence(delta_m: float, turnover_delta_m: float):
    """Two consecutive US velocity ticks; returns (events_at_tick2, state)."""
    samples = us_velocity_samples()
    t1 = at_et(9, 30) + timedelta(seconds=30 * 60)
    events_all = []
    state = {"date": "2026-12-09", "samples": samples}
    for offset, ref_from_end in ((0, -10), (30, -9)):
        ref = samples[ref_from_end]
        row = {
            "sector": "Finance",
            "signed_turnover": ref[1] + delta_m * M,
            "turnover": ref[2] + turnover_delta_m * M,
            "median_change": 0.5,
        }
        state, found = detect_sector_velocity_spike(
            state, row, t1 + timedelta(seconds=offset), universe="us"
        )
        events_all.extend(found)
    return state, events_all


def test_us_velocity_floor_blocks():
    # US-7 adapted: $50M passes 5x median + relvol but is below the $100M floor.
    state, events = _us_vel_sequence(50, 3000)
    assert events == []
    assert state["vel_pending"] == {}


def test_us_velocity_floors_and_severity_tiers():
    # US-8 adapted for 2-tick persistence: each scenario gets two qualifying ticks.
    _state, events = _us_vel_sequence(120, 3000)
    assert len(events) == 1
    assert events[0]["severity"] == "warning"
    assert events[0]["payload"]["min_delta"] == 100_000_000
    assert events[0]["payload"]["currency"] == "USD"
    assert events[0]["payload"]["universe"] == "us"
    assert events[0]["payload"]["confirm_ticks"] == 2
    assert events[0]["payload"]["pending_count"] == 2
    assert "$120.0M" in events[0]["body"]

    _state, events = _us_vel_sequence(500, 3000)
    assert len(events) == 1 and events[0]["severity"] == "high"  # >=5x median, >=$400M

    state, events = _us_vel_sequence(500, 900)  # turnover relvol 0.9 < 1.0: co-gate blocks
    assert events == []
    assert state["vel_pending"] == {}


def test_sector_velocity_ratio_floor_blocks_step_profile():
    # Step candidate: |delta5|=2000cr, td5=100cr -> relvol 1.0 passes the
    # lowered gate, but ratio 100/2000=0.05 < 0.10 blocks both ticks.
    assert VELOCITY_TURNOVER_RELVOL_MIN == 1.0
    assert VELOCITY_TURNOVER_RATIO_MIN == 0.10
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 2000, 100), t1
    )
    assert events == [] and state["vel_pending"] == {}
    t2 = t1 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -9, 2000, 100), t2)
    assert events == [] and state["vel_pending"] == {}


def test_sector_velocity_genuine_ratio_fires_at_relvol_1_2():
    # Genuine-shaped: |delta5|=250cr, td5=120cr -> relvol 1.2, ratio 0.48.
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 250, 120), t1
    )
    assert events == [] and state["vel_pending"]["count"] == 1
    t2 = t1 + timedelta(seconds=30)
    state, events = detect_sector_velocity_spike(state, vel_row(samples, -9, 250, 120), t2)
    assert len(events) == 1
    assert events[0]["payload"]["turnover_relvol"] == pytest.approx(1.2)
    assert events[0]["payload"]["turnover_ratio"] == pytest.approx(0.48)


def test_us_resolver_failsafe():
    # US-9
    assert normalize_universe(None) == "india"
    assert normalize_universe("All_Equity") == "india"
    assert normalize_universe("usa") == "us"
    for bad in ("america", "mars"):
        with pytest.raises(ValueError):
            params_for_universe(bad)
    with pytest.raises(ValueError):
        detect_sector_turn(None, us_sector(-200 * M), at_et(9, 30), universe="mars")


def test_us_session_local_date():
    # US-10: ET 13:00 -> 14:00 crosses IST midnight (18:30Z) within one ET session.
    state, ev1 = run_us_sector(None, [(us_sector(-200 * M, median=-0.3), at_et(13, 0))])
    assert ev1 == [] and state["date"] == "2026-12-09"
    state, ev2 = run_us_sector(state, [(us_sector(-200 * M, median=-0.3), at_et(14, 0))])
    assert ev2 == []
    assert state["date"] == "2026-12-09"  # ET date, not the flipped IST date
    assert len(state["samples"]) == 2  # warm-up/sample state was not reset


def test_price_move_first_sight_seeds_then_emits_once_in_cooldown():
    row = {"symbol": "RELIANCE", "change": 2.0, "change_5m": 4.0, "close": 2600.0}
    state, events = detect_price_move(None, row, at(10, 0))
    assert events == []  # warm-up seed

    state, events = detect_price_move(state, row, at(10, 0, 30))
    assert len(events) == 1
    assert events[0]["event_type"] == "price_move_spike"
    assert events[0]["direction"] == "bullish"
    assert events[0]["dedupe_key"].startswith("move:RELIANCE:bullish:")

    state, events = detect_price_move(state, row, at(10, 1))
    assert events == []  # cooldown + disarmed

    # Retreat re-arms, but the 15 min cooldown still gates.
    state, _ = detect_price_move(
        state, {"symbol": "RELIANCE", "change": 0.5, "change_5m": 0.5}, at(10, 2)
    )
    state, events = detect_price_move(state, row, at(10, 5))
    assert events == []

    # Same frozen close after cooldown expiry is stale-suppressed (V847).
    state, events = detect_price_move(state, row, at(10, 16))
    assert events == []

    # After cooldown expiry a moved close fires again (new 5 min bucket).
    state, events = detect_price_move(state, {**row, "close": 2601.0}, at(10, 17))
    assert len(events) == 1


def test_price_move_day_threshold_exempt_first_30_minutes_and_severity():
    state, _ = detect_price_move(None, {"symbol": "INFY", "change": 0.0, "change_5m": 0.0}, at(9, 16))
    _s, events = detect_price_move(
        state, {"symbol": "INFY", "change": 6.0, "change_5m": 0.5}, at(9, 20)
    )
    assert events == []  # day move exempt in first 30 min

    _s, events = detect_price_move(
        state, {"symbol": "INFY", "change": 11.0, "change_5m": 0.5}, at(9, 50)
    )
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "day"
    assert events[0]["severity"] == "high"  # >= 2x the 5% threshold


def test_price_move_stale_close_suppresses_refire_until_close_moves():
    # V847: ONYX evidence — frozen close 36.0 with the snapshot's degenerate
    # change_5m == change == -4.8877...% refired every cooldown cycle.
    hot = {
        "symbol": "ONYX",
        "change": -4.887714663143993,
        "change_5m": -4.887714663143993,
        "close": 36.0,
        "value_traded": 2 * CR,  # above the 5m liquidity floor: isolate the stale guard
    }
    state, _ = detect_price_move(
        None, {"symbol": "ONYX", "change": 0.0, "change_5m": 0.0, "close": 36.0}, at(12, 0)
    )
    state, events = detect_price_move(state, hot, at(12, 1))
    assert len(events) == 1
    assert state["last_emit_close"] == 36.0

    # Retreat tick re-arms (|chg| below 60% of both thresholds).
    state, _ = detect_price_move(
        state,
        {"symbol": "ONYX", "change": 0.5, "change_5m": 0.5, "close": 36.0,
         "value_traded": 2 * CR},
        at(12, 2),
    )
    # Past the 900s cooldown the identical frozen close/move is suppressed.
    state, events = detect_price_move(state, hot, at(12, 20))
    assert events == []
    assert state["last_emit_close"] == 36.0
    # Suppression is cooldown-blocked semantics: not consumed, no new cooldown.
    assert state["armed"] is True
    assert state["cooldown_until"] is None

    # A changed close releases the guard and emits immediately.
    moved = {**hot, "close": 35.9, "change": -5.1, "change_5m": -5.1}
    state, events = detect_price_move(state, moved, at(12, 21))
    assert len(events) == 1
    assert state["last_emit_close"] == 35.9


def test_price_move_5m_leg_requires_crore_value_traded_fail_open_when_absent():
    assert PRICE_MOVE_MIN_VALUE_TRADED_INR == 1_00_00_000 == CR
    illiquid = {
        "symbol": "MRIL", "change": -4.0, "change_5m": -4.0, "close": 50.3,
        "value_traded": 72_000.0,  # ONYX/MRIL-scale traded value (₹72k)
    }
    state, _ = detect_price_move(
        None, {"symbol": "MRIL", "change": 0.0, "change_5m": 0.0, "close": 50.3}, at(10, 0)
    )
    state, events = detect_price_move(state, illiquid, at(10, 1))
    assert events == []  # 5m leg blocked by the liquidity floor...
    assert state["cooldown_until"] is None  # ...and not consumed

    liquid = {**illiquid, "value_traded": 2 * CR}
    state, events = detect_price_move(state, liquid, at(10, 2))
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "5m"
    assert events[0]["payload"]["value_traded"] == pytest.approx(2 * CR)
    assert events[0]["payload"]["min_value_traded_inr"] == PRICE_MOVE_MIN_VALUE_TRADED_INR

    # Fail-open: rows lacking value_traded (pre-floor shaping/tests) still emit.
    state, _ = detect_price_move(
        None, {"symbol": "MRIL", "change": 0.0, "change_5m": 0.0, "close": 50.3}, at(10, 0)
    )
    _s, events = detect_price_move(
        state, {"symbol": "MRIL", "change": -4.0, "change_5m": -4.0, "close": 50.3}, at(10, 1)
    )
    assert len(events) == 1

    # Day leg is unchanged by the floor: a low-value day move still emits.
    state, _ = detect_price_move(
        None, {"symbol": "MRIL", "change": 0.0, "change_5m": 0.0, "close": 50.3}, at(9, 16)
    )
    _s, events = detect_price_move(
        state,
        {"symbol": "MRIL", "change": -6.0, "change_5m": -4.0, "close": 50.3,
         "value_traded": 72_000.0},
        at(10, 0),
    )
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "day"


def test_price_move_legacy_state_without_last_emit_close_emits_first():
    legacy = {"armed": True, "cooldown_until": None, "seen": True, "date": "2026-12-09"}
    assert "last_emit_close" not in legacy
    state, events = detect_price_move(
        legacy,
        {"symbol": "ONYX", "change": -4.9, "change_5m": -4.9, "close": 36.0,
         "value_traded": 2 * CR},
        at(10, 0),
    )
    assert len(events) == 1  # guard inactive on legacy state: first emit allowed
    assert state["last_emit_close"] == 36.0


def test_price_move_day_leg_stale_close_suppressed():
    hot_day = {
        "symbol": "INFY", "change": -6.0, "change_5m": 0.0, "close": 100.0,
        "value_traded": 72_000.0,  # day leg has no liquidity floor
    }
    state, _ = detect_price_move(
        None, {"symbol": "INFY", "change": 0.0, "change_5m": 0.0, "close": 100.0}, at(9, 16)
    )
    state, events = detect_price_move(state, hot_day, at(10, 0))
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "day"
    assert state["last_emit_close"] == 100.0

    state, _ = detect_price_move(
        state,
        {"symbol": "INFY", "change": 0.5, "change_5m": 0.5, "close": 100.0},
        at(10, 1),
    )
    state, events = detect_price_move(state, hot_day, at(10, 20))  # past cooldown
    assert events == []  # same close, same day move: stale-suppressed

    moved = {**hot_day, "close": 99.0, "change": -6.5}
    state, events = detect_price_move(state, moved, at(10, 21))
    assert len(events) == 1
    assert state["last_emit_close"] == 99.0


def spike_row(relvol: float = 6.0, value_cr: float = 50.0, change: float = 2.0, **kw) -> dict:
    row = {
        "symbol": "RELIANCE",
        "sector": "ENERGY",
        "close": 2600.0,
        "volume": 1_000_000.0,
        "avg_volume": 150_000.0,
        "relative_volume": relvol,
        "value_traded": value_cr * CR,
        "change": change,
    }
    row.update(kw)
    return row


def seed_volume_spike(row=None, when=None):
    state, events = detect_volume_spike(None, row or spike_row(), when or at(10, 0))
    assert events == []
    return state


def test_volume_spike_seed_first_sight_never_emits_even_above_threshold():
    state, events = detect_volume_spike(None, spike_row(relvol=20.0), at(10, 0))
    assert events == []
    assert state == {
        "vol_armed": True,
        "vol_cooldown_until": None,
        "seen": True,
        "date": "2026-12-09",
    }


def test_volume_spike_sustained_spike_emits_once_then_disarms():
    state = seed_volume_spike()
    state, events = detect_volume_spike(state, spike_row(), at(10, 0, 30))
    assert len(events) == 1
    event = events[0]
    assert event["event_type"] == "volume_spike_symbol"
    assert event["entity_kind"] == "symbol" and event["entity_id"] == "RELIANCE"
    assert event["symbol"] == "RELIANCE" and event["sector"] == "ENERGY"
    assert event["direction"] == "bullish"
    assert event["severity"] == "info"  # 6.0x < warning tier 8.0x
    assert event["dedupe_key"].startswith("vol_spike:RELIANCE:bullish:")
    assert "₹50 cr value traded" in event["body"]
    assert event["payload"]["relative_volume"] == pytest.approx(6.0)
    assert event["payload"]["value_traded"] == pytest.approx(50 * CR)
    assert event["payload"]["change"] == pytest.approx(2.0)

    for tick in (at(10, 1), at(10, 1, 30), at(10, 2)):
        state, events = detect_volume_spike(state, spike_row(relvol=9.0), tick)
        assert events == []


def test_volume_spike_cooldown_suppresses_refire_after_retreat_until_expiry():
    state = seed_volume_spike()
    state, events = detect_volume_spike(state, spike_row(), at(10, 0, 30))
    assert len(events) == 1
    first_key = events[0]["dedupe_key"]

    state, events = detect_volume_spike(state, spike_row(relvol=1.0), at(10, 2))
    assert events == [] and state["vol_armed"] is True
    state, events = detect_volume_spike(state, spike_row(relvol=7.0), at(10, 5))
    assert events == []  # inside cooldown

    state, events = detect_volume_spike(state, spike_row(relvol=7.0), at(10, 31))
    assert len(events) == 1
    assert events[0]["dedupe_key"] != first_key


def test_volume_spike_rearm_after_cooldown_expiry_emits_again_without_retreat():
    # price_move OR-semantics (ratified V540)
    state = seed_volume_spike()
    state, events = detect_volume_spike(state, spike_row(), at(10, 0, 30))
    assert len(events) == 1
    state, events = detect_volume_spike(state, spike_row(relvol=6.0), at(10, 31))
    assert len(events) == 1


def test_volume_spike_rearm_boundary_strictly_below_3():
    state = seed_volume_spike()
    state, events = detect_volume_spike(state, spike_row(), at(10, 0, 30))
    assert len(events) == 1
    state, _ = detect_volume_spike(state, spike_row(relvol=3.0), at(10, 2))
    assert state["vol_armed"] is False
    state, _ = detect_volume_spike(state, spike_row(relvol=2.9), at(10, 2, 30))
    assert state["vol_armed"] is True


@pytest.mark.parametrize(
    "row_kwargs",
    [
        {"relvol": 4.9},
        {"value_cr": 9.0},
        {"change": 0.9},
        {"change": -0.5},
    ],
)
def test_volume_spike_below_any_threshold_never_emits(row_kwargs):
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    state, events = detect_volume_spike(state, spike_row(**row_kwargs), at(10, 5))
    assert events == []


def test_volume_spike_exact_thresholds_emit_and_bearish_direction():
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    state, events = detect_volume_spike(
        state, spike_row(relvol=5.0, value_cr=10.0, change=-1.0), at(10, 5)
    )
    assert len(events) == 1
    assert events[0]["direction"] == "bearish"
    assert ":bearish:" in events[0]["dedupe_key"]


def test_volume_spike_warning_severity_at_8x_not_high():
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    state, events = detect_volume_spike(state, spike_row(relvol=8.0), at(10, 5))
    assert len(events) == 1
    assert events[0]["severity"] == "warning"
    state2 = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    _s, events2 = detect_volume_spike(state2, spike_row(relvol=40.0), at(10, 5))
    assert events2[0]["severity"] == "warning"


def test_volume_spike_stale_row_flag_is_noop_and_preserves_state():
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    before = dict(state)
    state, events = detect_volume_spike(state, spike_row(stale=True), at(10, 5))
    assert events == []
    assert state == before


def test_volume_spike_missing_or_nonfinite_fields_fail_closed():
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    for bad in (
        spike_row(relative_volume=None),
        spike_row(value_traded=None),
        spike_row(change=None),
        spike_row(relvol=float("nan")),
        spike_row(relvol=True),
    ):
        _s, events = detect_volume_spike(state, bad, at(10, 5))
        assert events == []
    # Missing relvol must not count as a retreat/re-arm.
    state, events = detect_volume_spike(
        {"vol_armed": False, "vol_cooldown_until": None, "seen": True, "date": "2026-12-09"},
        spike_row(relative_volume=None),
        at(10, 5),
    )
    assert events == []
    assert state["vol_armed"] is False


def test_volume_spike_new_ist_date_reseeds_without_emitting():
    state = seed_volume_spike()
    state, events = detect_volume_spike(state, spike_row(), at(10, 0, 30) + timedelta(days=1))
    assert events == []
    assert state["date"] == "2026-12-10" and state["vol_armed"] is True
    state, events = detect_volume_spike(state, spike_row(), at(10, 1) + timedelta(days=1))
    assert len(events) == 1


def test_volume_spike_empty_symbol_and_corrupt_prev_state():
    state = {"vol_armed": True, "vol_cooldown_until": None, "seen": True, "date": "2026-12-09"}
    _s, events = detect_volume_spike(state, spike_row(symbol="  "), at(10, 5))
    assert events == []
    # Relies on the retained isinstance(prev_state, Mapping) guard.
    seeded, events = detect_volume_spike("not-a-mapping", spike_row(), at(10, 5))  # type: ignore[arg-type]
    assert events == [] and seeded["seen"] is True


@pytest.mark.parametrize("universe", ["india", " INDIA "])
def test_volume_spike_india_universe_emits(universe):
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    _s, events = detect_volume_spike(state, spike_row(), at(10, 5), universe=universe)
    assert len(events) == 1
    assert events[0]["payload"]["threshold_relative_volume"] == pytest.approx(5.0)


@pytest.mark.parametrize("universe", ["america", "us"])
def test_volume_spike_non_india_universe_never_emits_and_preserves_state(universe):
    # Kwarg domain is tv_market values; service translates tick -> params.key.
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    before = dict(state)
    state, events = detect_volume_spike(state, spike_row(), at(10, 5), universe=universe)
    assert events == []
    assert state == before


@pytest.mark.parametrize("universe", ["all_equity"])
def test_volume_spike_tick_universe_name_fails_closed_at_detector(universe):
    # Tick names are not tv_market values: the service passes params.key,
    # so "all_equity" must fail closed here rather than emit in USD.
    state = seed_volume_spike(spike_row(relvol=1.0, change=0.1))
    _s, events = detect_volume_spike(state, spike_row(), at(10, 5), universe=universe)
    assert events == []


def test_volume_spike_universe_kwarg_defaults_to_india_keyword_only():
    param = inspect.signature(detect_volume_spike).parameters["universe"]
    assert param.default == "india"
    assert param.kind is inspect.Parameter.KEYWORD_ONLY


def test_52w_touch_high_and_low_same_day_and_broke_severity():
    reference = {"high": 2500.0, "low": 2000.0}
    row = {"symbol": "RELIANCE", "high": 2550.0, "low": 1990.0, "close": 2540.0}
    events = detect_52w_touch(row, reference, at(11, 0))
    assert [e["event_type"] for e in events] == [
        "stock_52w_high_touch",
        "stock_52w_low_touch",
    ]
    assert events[0]["payload"]["broke"] is True
    assert events[0]["severity"] == "high"
    assert events[0]["dedupe_key"] == "52w_touch:RELIANCE:high:2026-12-09"
    assert events[1]["payload"]["broke"] is False  # close 2540 is above ref low
    assert events[1]["severity"] == "warning"


def test_52w_touch_noop_below_reference_and_empty_bulk():
    row = {"symbol": "RELIANCE", "high": 2499.0, "low": 2001.0, "close": 2400.0}
    assert detect_52w_touch(row, {"high": 2500.0, "low": 2000.0}, at(11, 0)) == []
    assert detect_52w_touch(row, None, at(11, 0)) == []
    assert detect_52w_touch(row, {}, at(11, 0)) == []


def test_52w_eod_reconcile_backfills_today_only():
    bulk = {
        "RELIANCE": {
            "high": 2500.0,
            "low": 2000.0,
            "close": 2520.0,
            "high_last_touch": "2026-12-09",
            "low_last_touch": "2026-12-08",
        },
        "INFY": {
            "high": 1800.0,
            "low": 1400.0,
            "close": 1500.0,
            "high_last_touch": "2026-12-08",
            "low_last_touch": "2026-12-08",
        },
    }
    events = detect_52w_eod_reconcile(bulk, at(16, 30))
    assert len(events) == 1
    assert events[0]["symbol"] == "RELIANCE"
    assert events[0]["payload"]["reconciled"] is True
    assert events[0]["payload"]["broke"] is True  # close 2520 >= ref high 2500
    assert events[0]["severity"] == "high"
    assert events[0]["dedupe_key"] == "52w_touch:RELIANCE:high:2026-12-09"


def test_52w_eod_reconcile_severity_high_only_when_broke():
    bulk = {
        "AAA": {  # high broke: close beyond ref high
            "high": 2500.0, "low": 2000.0, "close": 2520.0,
            "high_last_touch": "2026-12-09", "low_last_touch": "2026-12-08",
        },
        "BBB": {  # high touch only: close below ref high
            "high": 2500.0, "low": 2000.0, "close": 2400.0,
            "high_last_touch": "2026-12-09", "low_last_touch": "2026-12-08",
        },
        "CCC": {  # low broke: close beyond ref low
            "high": 2500.0, "low": 2000.0, "close": 1900.0,
            "high_last_touch": "2026-12-08", "low_last_touch": "2026-12-09",
        },
        "DDD": {  # low touch only: close above ref low
            "high": 2500.0, "low": 2000.0, "close": 2100.0,
            "high_last_touch": "2026-12-08", "low_last_touch": "2026-12-09",
        },
    }
    events = detect_52w_eod_reconcile(bulk, at(16, 30))
    by_symbol = {e["symbol"]: e for e in events}
    assert set(by_symbol) == {"AAA", "BBB", "CCC", "DDD"}
    assert by_symbol["AAA"]["payload"]["broke"] is True
    assert by_symbol["AAA"]["severity"] == "high"
    assert by_symbol["BBB"]["payload"]["broke"] is False
    assert by_symbol["BBB"]["severity"] == "warning"
    assert by_symbol["CCC"]["payload"]["broke"] is True
    assert by_symbol["CCC"]["severity"] == "high"
    assert by_symbol["DDD"]["payload"]["broke"] is False
    assert by_symbol["DDD"]["severity"] == "warning"


def pattern_hit(status: str, **overrides):
    hit = {
        "symbol": "RELIANCE",
        "timeframe": "1D",
        "pattern_id": "double_bottom",
        "pattern_name": "Double Bottom",
        "direction": "bullish",
        "status": status,
        "breakout_level": 2500.0,
        "start_date": "2026-11-03",
        "end_date": "2026-12-09",
        "confidence": 80.0,
        "range_pos": 90.0,
    }
    hit.update(overrides)
    return hit


def seed_pattern_state(hit, job_id="job1"):
    state, events = detect_pattern_transitions(
        None, [hit], {"job_id": job_id, "total": 100, "done": 100}, at(10, 0)
    )
    assert events == []  # first job seeds the baseline
    return state


def test_pattern_confirmed_to_failed_emits_once_per_transition():
    state = seed_pattern_state(pattern_hit("confirmed"))
    state, events = detect_pattern_transitions(
        state,
        [pattern_hit("failed")],
        {"job_id": "job2", "total": 100, "done": 100},
        at(10, 15),
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "pattern_failed"
    assert events[0]["severity"] == "high"
    assert events[0]["payload"]["failure_kind"] == "transition"
    assert events[0]["source_job_id"] == "job2"
    assert "display_status" not in events[0]["payload"]
    assert events[0]["payload"]["breakout_score"] >= 50

    # failed -> failed is not a new transition.
    _s, events = detect_pattern_transitions(
        state,
        [pattern_hit("failed")],
        {"job_id": "job3", "total": 100, "done": 100},
        at(10, 30),
    )
    assert events == []


def test_pattern_breakout_gate_uses_score_and_readtime_pct_not_display_status():
    state = seed_pattern_state(pattern_hit("forming"))

    breakout = pattern_hit(
        "confirmed",
        pct_to_trigger=1.2,
        confidence=80.0,
        range_pos=90.0,
    )
    _s, events = detect_pattern_transitions(
        state, [breakout], {"job_id": "job2", "total": 100, "done": 100}, at(10, 15)
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "pattern_breakout"
    assert events[0]["payload"]["pct_to_trigger"] == pytest.approx(1.2)
    assert events[0]["payload"]["breakout_score"] >= 70
    assert events[0]["severity"] == "high"

    # A stored-looking display_status must not rescue a negative read-time pct.
    blocked = pattern_hit("confirmed", pct_to_trigger=-1.5, display_status="breakout")
    _s, events = detect_pattern_transitions(
        state, [blocked], {"job_id": "job3", "total": 100, "done": 100}, at(10, 30)
    )
    assert events == []

    # And pct alone cannot rescue a weak breakout score (< 50).
    weak = pattern_hit(
        "confirmed", pct_to_trigger=2.0, confidence=0.0, range_pos=0.0
    )
    _s, events = detect_pattern_transitions(
        state, [weak], {"job_id": "job4", "total": 100, "done": 100}, at(10, 45)
    )
    assert events == []


def test_pattern_vanished_needs_95pct_coverage_on_both_jobs():
    state = seed_pattern_state(pattern_hit("confirmed"))
    _s, events = detect_pattern_transitions(
        state, [], {"job_id": "job2", "total": 100, "done": 97}, at(10, 15)
    )
    assert len(events) == 1
    assert events[0]["payload"]["failure_kind"] == "vanished"
    assert events[0]["severity"] == "info"

    _s, events = detect_pattern_transitions(
        state, [], {"job_id": "job3", "total": 100, "done": 50}, at(10, 30)
    )
    assert events == []


def test_pattern_failed_bodies_hide_internal_job_ids():
    # Transition body carries no job id; payload/dedupe keep the internal ids.
    state = seed_pattern_state(pattern_hit("confirmed"), job_id="cpj_seed")
    _s, events = detect_pattern_transitions(
        state,
        [pattern_hit("failed")],
        {"job_id": "cpj_curr", "total": 100, "done": 100},
        at(10, 15),
    )
    assert len(events) == 1
    assert events[0]["body"] == (
        "RELIANCE Double Bottom (1D) went confirmed -> failed."
    )
    assert "cpj_" not in events[0]["body"]
    assert "job " not in events[0]["body"]
    assert "cpj_" not in events[0]["title"]
    assert events[0]["payload"]["previous_job_id"] == "cpj_seed"
    assert events[0]["payload"]["curr_job_id"] == "cpj_curr"
    assert events[0]["source_job_id"] == "cpj_curr"
    assert "cpj_curr" in events[0]["dedupe_key"]

    # Vanished body carries no job ids / coverage jargon; payload keeps ids.
    state = seed_pattern_state(pattern_hit("confirmed"), job_id="cpj_seed")
    _s, events = detect_pattern_transitions(
        state, [], {"job_id": "cpj_curr", "total": 100, "done": 97}, at(10, 15)
    )
    assert len(events) == 1
    assert events[0]["body"] == (
        "RELIANCE Double Bottom (1D) was confirmed earlier and is no longer "
        "detected in the latest scan."
    )
    assert "cpj_" not in events[0]["body"]
    assert "job " not in events[0]["body"]
    assert "coverage" not in events[0]["body"]
    assert "cpj_" not in events[0]["title"]
    assert events[0]["payload"]["previous_job_id"] == "cpj_seed"
    assert events[0]["payload"]["curr_job_id"] == "cpj_curr"
    assert events[0]["source_job_id"] == "cpj_curr"
    assert "cpj_curr" in events[0]["dedupe_key"]


def test_pattern_identity_fuzz_band_and_new_confirmed_no_emit():
    base = pattern_identity(pattern_hit("forming", breakout_level=2500.0))
    drifted = pattern_identity(pattern_hit("forming", breakout_level=2502.0))
    far = pattern_identity(pattern_hit("forming", breakout_level=2600.0))
    assert base == drifted  # within the 0.5% identity band
    assert base != far

    state = seed_pattern_state(pattern_hit("forming"))
    seen = pattern_identity(pattern_hit("confirmed", pct_to_trigger=1.0))
    _s, events = detect_pattern_transitions(
        state,
        [pattern_hit("confirmed", pattern_id="cup_handle", pct_to_trigger=1.0)],
        {"job_id": "job2", "total": 100, "done": 100},
        at(10, 15),
    )
    assert events == []  # brand-new identity: no transition baseline
    assert pattern_identity(pattern_hit("confirmed", pct_to_trigger=1.0)) == seen


def test_pattern_trigger_cross_directions_and_equality():
    # Bullish: only a below -> above flip crosses.
    assert detect_pattern_trigger_cross(2490.0, 2510.0, 2500.0, "bullish") == (True, "above")
    assert detect_pattern_trigger_cross(2510.0, 2520.0, 2500.0, "bullish") == (False, "above")
    assert detect_pattern_trigger_cross(2490.0, 2480.0, 2500.0, "bullish") == (False, "below")
    assert detect_pattern_trigger_cross(2510.0, 2490.0, 2500.0, "bullish") == (False, "below")
    # Bearish mirror: only above -> below crosses (down through the level).
    assert detect_pattern_trigger_cross(2510.0, 2490.0, 2500.0, "bearish") == (True, "below")
    assert detect_pattern_trigger_cross(2490.0, 2510.0, 2500.0, "bearish") == (False, "above")
    assert detect_pattern_trigger_cross(2510.0, 2520.0, 2500.0, "bearish") == (False, "above")
    # Neutral is treated as the bullish upper-edge breakout
    # (chart_patterns/detectors/common.py _status_from_close else-branch).
    assert detect_pattern_trigger_cross(2490.0, 2510.0, 2500.0, "neutral") == (True, "above")
    # Equality is "inside" and never flips (_watch_flip convention): a prev
    # side must be established, and landing exactly on the level holds it.
    assert detect_pattern_trigger_cross(2500.0, 2510.0, 2500.0, "bullish") == (False, "above")
    assert detect_pattern_trigger_cross(2490.0, 2500.0, 2500.0, "bullish") == (False, "below")
    assert detect_pattern_trigger_cross(2510.0, 2500.0, 2500.0, "bearish") == (False, "above")
    assert detect_pattern_trigger_cross(2500.0, 2500.0, 2500.0, "bullish") == (False, "inside")


def test_pattern_trigger_cross_emitted_and_invalid_inputs():
    # already_emitted blocks re-emission of the same crossing.
    assert detect_pattern_trigger_cross(
        2490.0, 2510.0, 2500.0, "bullish", already_emitted=True
    ) == (False, "above")
    # No prev close seeds silently from the curr side.
    assert detect_pattern_trigger_cross(None, 2510.0, 2500.0, "bullish") == (False, "above")
    assert detect_pattern_trigger_cross(None, 2500.0, 2500.0, "bearish") == (False, "inside")
    assert detect_pattern_trigger_cross(float("nan"), 2490.0, 2500.0, "bullish") == (
        False,
        "below",
    )
    # Invalid curr close / level fail closed.
    assert detect_pattern_trigger_cross(2490.0, None, 2500.0, "bullish") == (False, None)
    assert detect_pattern_trigger_cross(2490.0, 2510.0, None, "bullish") == (False, None)
    assert detect_pattern_trigger_cross(2490.0, 2510.0, 0.0, "bullish") == (False, None)
    # Unknown direction never crosses.
    assert detect_pattern_trigger_cross(2490.0, 2510.0, 2500.0, "sideways") == (False, "above")


def test_pattern_trigger_cross_prev_side_through_exact_level():
    # below -> equal (held below) -> above emits when side is threaded.
    assert detect_pattern_trigger_cross(2490.0, 2500.0, 2500.0, "bullish") == (False, "below")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side="below"
    ) == (True, "above")
    # above -> equal (held above) -> below emits for bearish.
    assert detect_pattern_trigger_cross(2510.0, 2500.0, 2500.0, "bearish") == (False, "above")
    assert detect_pattern_trigger_cross(
        2500.0, 2490.0, 2500.0, "bearish", prev_side="above"
    ) == (True, "below")
    # No established side at equality: seeding semantics unchanged.
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side=None
    ) == (False, "above")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side="inside"
    ) == (False, "above")
    # Equal -> equal holds the threaded established side.
    assert detect_pattern_trigger_cross(
        2500.0, 2500.0, 2500.0, "bullish", prev_side="below"
    ) == (False, "below")
    # Threaded side does not invent a wrong-direction cross.
    assert detect_pattern_trigger_cross(
        2500.0, 2490.0, 2500.0, "bullish", prev_side="above"
    ) == (False, "below")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bearish", prev_side="below"
    ) == (False, "above")
    # already_emitted still blocks a threaded-side cross.
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", already_emitted=True, prev_side="below"
    ) == (False, "above")


def test_pattern_job_state_persists_score_last_close_and_trigger_flag():
    # The snapshot-tick trigger monitor needs score/last_close/level per
    # identity; the job diff persists them at job time (option (a)).
    hit = pattern_hit("confirmed", last_close=2480.0, trigger_upper=2500.0)
    state = seed_pattern_state(hit)
    rec = state["identities"][pattern_identity(hit)]
    assert rec["breakout_score"] >= 70
    assert rec["last_close"] == pytest.approx(2480.0)
    assert rec["trigger_upper"] == pytest.approx(2500.0)
    assert rec["trigger_emitted"] is False

    forming = pattern_hit("forming")
    state = seed_pattern_state(forming)
    rec = state["identities"][pattern_identity(forming)]
    assert rec["last_close"] is None
    assert rec["trigger_emitted"] is False


def test_pattern_transition_emit_marks_trigger_emitted_and_prunes_on_vanish():
    # Existing forming -> confirmed emit is unchanged (no tick-trigger key),
    # but it marks the identity so the snapshot tick never re-fires it.
    state = seed_pattern_state(pattern_hit("forming", last_close=2490.0))
    ident = pattern_identity(pattern_hit("forming"))
    state, events = detect_pattern_transitions(
        state,
        [pattern_hit("confirmed", pct_to_trigger=1.2, last_close=2510.0)],
        {"job_id": "job2", "total": 100, "done": 100},
        at(10, 15),
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "pattern_breakout"
    assert "trigger" not in events[0]["payload"]
    assert events[0]["payload"]["pct_to_trigger"] == pytest.approx(1.2)
    assert state["identities"][ident]["trigger_emitted"] is True
    assert state["identities"][ident]["last_close"] == pytest.approx(2510.0)

    # Flag + last_close carry forward on the next job rebuild.
    state, events = detect_pattern_transitions(
        state,
        [pattern_hit("confirmed", pct_to_trigger=1.5, last_close=2520.0)],
        {"job_id": "job3", "total": 100, "done": 100},
        at(10, 30),
    )
    assert events == []
    assert state["identities"][ident]["trigger_emitted"] is True
    assert state["identities"][ident]["last_close"] == pytest.approx(2520.0)

    # Vanishing prunes flag/last_close with the identity (rebuild from curr).
    state, events = detect_pattern_transitions(
        state, [], {"job_id": "job4", "total": 100, "done": 100}, at(10, 45)
    )
    assert len(events) == 1
    assert events[0]["payload"]["failure_kind"] == "vanished"
    assert ident not in state["identities"]


def test_pattern_transition_skipped_when_trigger_already_emitted():
    # A tick-emitted identity (flag persisted into the DB job state by the
    # snapshot limb) must not double-emit when the job diff later sees it.
    state = seed_pattern_state(pattern_hit("forming"))
    ident = pattern_identity(pattern_hit("forming"))
    state["identities"][ident]["trigger_emitted"] = True
    state, events = detect_pattern_transitions(
        state,
        [pattern_hit("confirmed", pct_to_trigger=1.2)],
        {"job_id": "job2", "total": 100, "done": 100},
        at(10, 15),
    )
    assert events == []
    assert state["identities"][ident]["trigger_emitted"] is True


# --------------------------------------------------------------------------- #
# #6 index move (ported V522 draft cases; prod helper reuse)
# --------------------------------------------------------------------------- #
def index_row(cp, *, symbol="^NSEI", price=None, **extra):
    row = {
        "symbol": symbol,
        "price": price if price is not None else round(25000 * (1 + cp / 100.0), 2),
        "change_percent": cp,
        "prev_close": 25000.0,
        "source": "yahoo",
    }
    row.update(extra)
    return row


def index_feed(state, points, **row_kw):
    out = []
    for when, cp in points:
        state, events = detect_index_move(state, index_row(cp, **row_kw), when)
        out.append((when, events))
    return state, out


def index_flat(start, minutes, cp):
    steps = int(minutes * 60 / 30) + 1
    return [(start + timedelta(seconds=30 * i), cp) for i in range(steps)]


def index_spike_timeline(sign=1.0, **row_kw):
    pts = []
    t = at(10, 0)
    while t < at(10, 5):
        pts.append((t, 0.0))
        t += timedelta(seconds=30)
    pts.append((at(10, 5), sign * 0.10))
    pts.append((at(10, 5, 30), sign * 0.45))
    pts.append((at(10, 6), sign * 0.50))
    return index_feed(None, pts, **row_kw)


def index_all_events(feed_out):
    return [(when, ev) for when, events in feed_out for ev in events]


def test_seed_no_emit_and_warmup_blocks_until_baseline():
    state, events = detect_index_move(None, index_row(0.60), at(10, 0))
    assert events == []
    assert state["samples"] == [[state["samples"][0][0], 25150.0, 0.60]]
    assert state["armed"] is True

    state, events = detect_index_move(state, index_row(0.60), at(10, 0, 30))
    assert events == []
    assert len(state["samples"]) == 2
    assert state["candidate_count"] == 0


def test_no_emit_before_five_minutes_even_if_day_move_huge_after_open_exempt():
    state, out = index_feed(None, index_flat(at(9, 15), 20, 1.60))
    assert index_all_events(out) == []
    assert state["day_latched"] == {"bullish": False, "bearish": False}


def test_spike_emits_once_high_after_two_sustained_ticks():
    state, out = index_spike_timeline()
    emitted = index_all_events(out)
    assert [w for w, _ in emitted] == [at(10, 6)]

    (when, ev), = emitted
    assert ev["event_type"] == "index_move_spike"
    assert ev["entity_kind"] == "index"
    assert ev["entity_id"] == "NIFTY"
    assert ev["symbol"] is None and ev["sector"] is None
    assert ev["direction"] == "bullish"
    assert ev["severity"] == "high"
    assert ev["dedupe_key"] == f"index_move:NIFTY:bullish:{int(when.timestamp()) // 300}"
    assert ev["occurred_at"] == when

    payload = ev["payload"]
    assert payload["trigger_kind"] == "5m"
    assert payload["delta_change_percent_5m"] == 0.50
    assert payload["trigger_move_pct"] == 0.50
    assert payload["threshold_pct"] == 0.40
    assert payload["day_move_crossed"] is False
    assert payload["prev_close"] == 25000.0
    assert payload["price"] == 25125.0
    assert payload["points_move_5m"] == 125.0
    assert payload["source"] == "yahoo"
    assert payload["confirm_ticks"] == INDEX_MOVE_CONFIRM_TICKS == 2

    assert state["armed"] is False
    assert state["cooldown_until"] is not None
    assert state["candidate_count"] == 0


def test_single_tick_blip_never_emits_including_baseline_echo():
    pts = [(at(10, 0) + timedelta(seconds=30 * i), 0.0) for i in range(10)]
    pts.append((at(10, 5), 0.50))
    pts += [(at(10, 5, 30) + timedelta(seconds=30 * i), 0.0) for i in range(14)]
    _state, out = index_feed(None, pts)
    assert index_all_events(out) == []


def test_bearish_spike_mirrors_with_banknifty_alias():
    _state, out = index_spike_timeline(sign=-1.0, symbol="^NSEBANK")
    (_when, ev), = index_all_events(out)
    assert ev["entity_id"] == "BANKNIFTY"
    assert ev["direction"] == "bearish"
    assert ev["dedupe_key"].startswith("index_move:BANKNIFTY:bearish:")
    assert ev["payload"]["delta_change_percent_5m"] == -0.50


def test_canonical_index_id_aliases():
    assert canonical_index_id({"symbol": "^NSEI"}) == "NIFTY"
    assert canonical_index_id({"symbol": "nsei"}) == "NIFTY"
    assert canonical_index_id({"index": "NIFTY"}) == "NIFTY"
    assert canonical_index_id({"symbol": "^NSEBANK"}) == "BANKNIFTY"
    assert canonical_index_id({"entity_id": "^BSESN"}) == "BSESN"
    assert canonical_index_id({}) is None


def test_duplicate_timestamp_tick_does_not_manufacture_confirm():
    pts = [(at(10, 0) + timedelta(seconds=30 * i), 0.0) for i in range(11)]
    state, _out = index_feed(None, pts)
    state, events = detect_index_move(state, index_row(0.45), at(10, 5, 30))
    assert events == [] and state["candidate_count"] == 1
    n_samples = len(state["samples"])
    state, events = detect_index_move(state, index_row(0.45), at(10, 5, 30))
    assert events == []
    assert len(state["samples"]) == n_samples
    assert state["candidate_count"] == 1
    state, events = detect_index_move(state, index_row(0.50), at(10, 6))
    assert len(events) == 1


def test_cooldown_suppresses_and_retreat_alone_does_not_refire():
    state, out = index_spike_timeline()
    assert [w for w, _ in index_all_events(out)] == [at(10, 6)]

    state, out = index_feed(state, [(at(10, 6, 30), 0.50), (at(10, 7), 0.50)])
    assert index_all_events(out) == []
    assert state["candidate_count"] == 0

    state, _ = index_feed(state, [(at(10, 7, 30), 0.05)])
    assert state["armed"] is True
    assert state["cooldown_until"] is not None
    state, out = index_feed(state, [(at(10, 8), 0.55), (at(10, 8, 30), 0.55)])
    assert index_all_events(out) == []
    assert state["candidate_count"] == 0

    state, _ = index_feed(state, index_flat(at(10, 9), 11.5, 0.05))
    state, out = index_feed(state, [(at(10, 21), 0.50), (at(10, 21, 30), 0.50)])
    emitted = index_all_events(out)
    assert [w for w, _ in emitted] == [at(10, 21, 30)]
    assert emitted[0][1]["dedupe_key"].endswith(f":{int(at(10, 21, 30).timestamp()) // 300}")


def test_rearm_requires_retreat_below_rearm_pct_not_just_below_trigger():
    state, _out = index_spike_timeline()
    assert state["armed"] is False
    state, events = detect_index_move(state, index_row(0.30), at(10, 7, 30))
    assert events == []
    assert state["armed"] is False
    state, _events = detect_index_move(state, index_row(0.10), at(10, 8))
    assert state["armed"] is True


def test_day_trigger_first_cross_after_exemption_and_latch_suppresses_refire():
    start = at(9, 15)
    pts = []
    for i in range(62):
        when = start + timedelta(seconds=30 * i)
        elapsed_min = (when - start).total_seconds() / 60.0
        pts.append((when, round(1.30 + 0.01 * elapsed_min, 4)))
    state, out = index_feed(None, pts)
    emitted = index_all_events(out)
    assert [w for w, _ in emitted] == [at(9, 45, 30)]
    ev = emitted[0][1]
    assert ev["payload"]["trigger_kind"] == "day"
    assert ev["payload"]["day_move_crossed"] is True
    assert ev["payload"]["threshold_pct"] == 1.5
    assert state["day_latched"]["bullish"] is True

    flat_pts = [(at(9, 46) + timedelta(seconds=30 * i), 1.65) for i in range(31)]
    state, out = index_feed(state, flat_pts)
    assert index_all_events(out) == []
    assert state["day_latched"]["bullish"] is True


def test_closed_session_is_noop_and_samples_nothing():
    state, events = detect_index_move(None, index_row(0.9), at(8, 0))
    assert events == [] and state["samples"] == []

    state, _out = index_feed(None, index_flat(at(10, 0), 2, 0.0))
    before = [list(s) for s in state["samples"]]
    state, events = detect_index_move(state, index_row(0.9), at(16, 0))
    assert events == []
    assert state["samples"] == before


def test_us_session_time_is_closed_for_this_detector():
    state, events = detect_index_move(None, index_row(1.0, symbol="^GSPC"), at(21, 30))
    assert events == []
    assert state["samples"] == []


def test_stale_error_and_invalid_rows_are_noops():
    state, _out = index_feed(None, index_flat(at(10, 0), 2, 0.0))
    n = len(state["samples"])
    bad_rows = [
        index_row(0.9, stale=True),
        index_row(0.0, price=0.0, error="Could not fetch price for ^NSEI"),
        {"symbol": "^NSEI", "price": None, "change_percent": 0.9},
        {"symbol": "^NSEI", "price": 25100.0},
        {"price": 25100.0, "change_percent": 0.9},
    ]
    t = at(10, 2, 30)
    for bad in bad_rows:
        state, events = detect_index_move(state, bad, t)
        assert events == []
        assert len(state["samples"]) == n
        t += timedelta(seconds=30)


def test_out_of_order_tick_is_noop():
    state, _out = index_feed(None, index_flat(at(10, 0), 5, 0.0))
    before = [list(s) for s in state["samples"]]
    state, events = detect_index_move(state, index_row(0.9), at(10, 4))
    assert events == []
    assert state["samples"] == before


def test_stale_baseline_gap_yields_no_delta():
    state, _out = index_feed(None, [(at(10, 0), 0.0), (at(10, 4, 30), 0.0)])
    state, events = detect_index_move(state, index_row(0.9), at(10, 20))
    assert events == []
    assert len(state["samples"]) == 3


def test_sample_cap_bounds_state():
    state, _out = index_feed(None, index_flat(at(10, 0), 50, 0.0))
    assert len(state["samples"]) == INDEX_MOVE_SAMPLE_CAP


def test_new_ist_date_resets_samples_and_latch():
    state, out = index_spike_timeline()
    assert len(index_all_events(out)) == 1
    nxt = datetime(2026, 12, 10, 10, 0, tzinfo=IST)
    state, events = detect_index_move(state, index_row(0.9), nxt)
    assert events == []
    assert state["date"] == "2026-12-10"
    assert len(state["samples"]) == 1
    assert state["day_latched"] == {"bullish": False, "bearish": False}
    assert state["armed"] is True and state["cooldown_until"] is None


def test_index_points_change_never_triggers_only_change_percent():
    # market_ticker ``change`` is points; a 900-point print at cp=+0.10 is a
    # 0.10pp 5m delta (< 0.40) and must never trigger on its own.
    pts = [(at(11, 0) + timedelta(seconds=30 * i), 0.0) for i in range(10)]  # ..11:04:30
    state, out = index_feed(None, pts, change=0.0)
    assert index_all_events(out) == []
    n = len(state["samples"])

    # Points-only row (no change_percent/change_pct): no sample appended.
    state, events = detect_index_move(
        state,
        {"symbol": "^NSEI", "price": 25900.0, "change": 900.0, "prev_close": 25000.0},
        at(11, 5),
    )
    assert events == []
    assert len(state["samples"]) == n

    for when in (at(11, 5, 30), at(11, 6)):
        state, events = detect_index_move(
            state,
            index_row(0.10, price=25900.0, change=900.0),
            when,
        )
        assert events == []
    assert state["candidate_count"] == 0

    # Reverse: a +0.50pp change_percent step still emits when points are 0.
    _state, out = index_spike_timeline(change=0.0)
    assert [w for w, _ in index_all_events(out)] == [at(10, 6)]


# --------------------------------------------------------------------------- #
# #9/#10 S/R touch/break (V509 draft port, TEST_PLAN §A): 22 cases
# --------------------------------------------------------------------------- #
def test_sr_first_tick_seeds_silently_even_inside_band():
    state, events = detect_sr_levels(None, sr_row(100.0), [SR_RES], sr_at(0))
    assert events == []
    assert state["seen"] is True and state["date"] == "2026-12-09"
    entry = state["levels"]["lvlR100"]
    assert entry["inside"] is True and entry["touch_armed"] is False
    # Horizontal levels have no outside_near gap (band edge == beyond
    # threshold), so a dip to 99.0 is beyond_down and fully re-arms: the
    # re-entry legitimately fires. (Zone outside_near hysteresis is covered
    # by test_flap_within_band_and_near_zone_never_refires.)
    state, events = run_sr(state, [(99.0, sr_at(30)), (100.0, sr_at(60))], [SR_RES])
    assert len(events) == 1 and events[0]["event_type"] == "sr_level_touch"


def test_sr_touch_emits_once_on_crossing_into_band():
    state = seeded_sr(99.5)  # outside_near below
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30))
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "sr_level_touch"
    assert ev["entity_kind"] == "level" and ev["symbol"] == "RELIANCE"
    assert ev["direction"] == "up" and ev["severity"] == "info"  # touches=2 < 3
    assert ev["dedupe_key"] == "sr_touch:RELIANCE:lvlR100:2026-12-09:1D"
    assert ev["payload"]["entry_side"] == "from_below"
    assert ev["payload"]["band_lo"] == 99.75 and ev["payload"]["band_hi"] == 100.25
    assert ev["payload"]["previous_close"] == 99.5
    # Staying inside next tick: no repeat.
    state, events = detect_sr_levels(state, sr_row(100.1), [SR_RES], sr_at(60))
    assert events == []


def test_sr_touch_severity_warning_when_touches_at_least_3():
    lvl = dict(SR_RES, touches=None, touch={"count": 3})  # projected nested shape
    state = seeded_sr(99.5, levels=[lvl])
    state, events = detect_sr_levels(state, sr_row(100.0), [lvl], sr_at(30))
    assert len(events) == 1 and events[0]["severity"] == "warning"
    assert events[0]["payload"]["touches"] == 3


def test_sr_flap_within_band_and_near_zone_never_refires():
    # Zone support: band [97.902, 99.099], outside_near gap (97.755, 97.902)
    # exists between beyond_down threshold and band lo.
    state = seeded_sr(100.0, levels=[SR_ZONE_SUP])
    state, events = detect_sr_levels(state, sr_row(98.5), [SR_ZONE_SUP], sr_at(30))
    assert len(events) == 1  # touch fires, cooldown until t+3630
    # After cooldown expiry: dip only into outside_near (97.85) — never
    # leaves the re-arm band — then re-enter. Hysteresis (not cooldown)
    # must suppress the refire.
    state, events = run_sr(
        state,
        [(97.85, sr_at(3630)), (98.5, sr_at(3660))],
        [SR_ZONE_SUP],
    )
    assert events == []
    assert state["levels"]["lvlSzone"]["touch_armed"] is False
    # Full retreat beyond the re-arm band (97.4 < 97.510) re-arms; re-entry fires.
    state, events = run_sr(state, [(97.4, sr_at(3690)), (98.5, sr_at(3720))], [SR_ZONE_SUP])
    assert len(events) == 1 and events[0]["event_type"] == "sr_level_touch"


def test_sr_rearm_after_full_retreat_then_cooldown_then_refire_pure_layer():
    state = seeded_sr(99.5)
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30))
    assert len(events) == 1  # touch at t+30, cooldown_until t+3630
    # Full retreat below re-arm lo (99.0 < 99.351) rearms; re-enter inside
    # within cooldown -> suppressed by cooldown (not hysteresis).
    state, events = run_sr(state, [(99.0, sr_at(60)), (100.0, sr_at(90))], [SR_RES])
    assert events == []
    assert state["levels"]["lvlR100"]["touch_armed"] is False
    # After cooldown expiry + retreat + re-enter, pure layer emits a new
    # candidate. (DB dedupe_key includes ist_date, so service insert-or-ignore
    # caps same-day rows at one — see DESIGN.md risk R4.)
    state, events = run_sr(
        state,
        [(99.0, sr_at(3630)), (100.0, sr_at(3660))],
        [SR_RES],
    )
    assert len(events) == 1 and events[0]["event_type"] == "sr_level_touch"


def test_sr_break_vs_touch_distinction_and_high_severity():
    state = seeded_sr(99.5)
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30))
    assert [e["event_type"] for e in events] == ["sr_level_touch"]
    # One beyond tick: no break yet (needs 2 consecutive).
    state, events = detect_sr_levels(state, sr_row(100.3), [SR_RES], sr_at(60))
    assert events == []
    # Second consecutive beyond tick: break, strength 0.8 >= 0.75 -> high.
    state, events = detect_sr_levels(state, sr_row(100.4), [SR_RES], sr_at(90))
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "sr_level_break"
    assert ev["direction"] == "bullish" and ev["severity"] == "high"
    assert ev["dedupe_key"] == "sr_break:RELIANCE:lvlR100:2026-12-09:1D"
    assert ev["payload"]["side_crossed"] == "up"
    assert ev["payload"]["far_edge"] == 100.0 and ev["payload"]["beyond_threshold"] == 100.25


def test_sr_break_needs_two_consecutive_ticks_inside_resets():
    state = seeded_sr(99.5)
    state, _ = run_sr(state, [(100.0, sr_at(30))], [SR_RES])  # inside (touch)
    state, events = run_sr(
        state,
        [(100.3, sr_at(60)), (100.0, sr_at(90)), (100.3, sr_at(120))],  # beyond, back inside, beyond
        [SR_RES],
    )
    assert [e for e in events if e["event_type"] == "sr_level_break"] == []
    state, events = detect_sr_levels(state, sr_row(100.4), [SR_RES], sr_at(150))
    assert len(events) == 1 and events[0]["event_type"] == "sr_level_break"


def test_sr_break_rearm_requires_return_inside_band():
    state = seeded_sr(99.5)
    state, _ = run_sr(state, [(100.0, sr_at(30)), (100.3, sr_at(60)), (100.4, sr_at(90))], [SR_RES])
    # break fired (armed=False). Retreat to outside_near/above-gap then beyond
    # again (cooldown also blocks): no second break.
    state, events = run_sr(state, [(100.6, sr_at(120)), (100.3, sr_at(150)), (100.4, sr_at(180))], [SR_RES])
    assert events == []
    # Return inside rearms; beyond x2 after cooldown could fire at pure layer.
    inside_at = sr_at(90 + 3600)
    state, events = run_sr(
        state,
        [(100.0, inside_at), (100.3, inside_at + timedelta(seconds=30)), (100.4, inside_at + timedelta(seconds=60))],
        [SR_RES],
    )
    breaks = [e for e in events if e["event_type"] == "sr_level_break"]
    assert len(breaks) == 1


def test_sr_gap_through_without_inside_tick_never_breaks():
    # Seed far below, jump straight beyond resistance and stay: prev-inside
    # requirement (PLAN #10) disqualifies the candidate entirely.
    state = seeded_sr(95.0)
    state, events = run_sr(state, [(100.3, sr_at(30)), (100.4, sr_at(60)), (100.5, sr_at(90))], [SR_RES])
    assert [e for e in events if e["event_type"] == "sr_level_break"] == []
    # Recovery: visit inside (touch may fire), then beyond x2 -> break fires.
    state, events = run_sr(state, [(100.0, sr_at(120)), (100.3, sr_at(150)), (100.4, sr_at(180))], [SR_RES])
    breaks = [e for e in events if e["event_type"] == "sr_level_break"]
    assert len(breaks) == 1


def test_sr_support_zone_touch_then_breakdown_mirror():
    state = seeded_sr(100.0, levels=[SR_ZONE_SUP])  # outside (above zone)
    state, events = detect_sr_levels(state, sr_row(98.5), [SR_ZONE_SUP], sr_at(30))
    assert len(events) == 1
    assert events[0]["event_type"] == "sr_level_touch"
    assert events[0]["direction"] == "down"
    assert events[0]["payload"]["entry_side"] == "from_above"
    # Zone band: [98*0.999, 99*1.001]; breakdown threshold 98*0.9975=97.755.
    state, events = run_sr(state, [(97.7, sr_at(60))], [SR_ZONE_SUP])
    assert events == []  # first beyond tick only
    state, events = detect_sr_levels(state, sr_row(97.6), [SR_ZONE_SUP], sr_at(90))
    assert len(events) == 1
    assert events[0]["event_type"] == "sr_level_break"
    assert events[0]["direction"] == "bearish"
    assert events[0]["severity"] == "warning"  # strength 0.6 < 0.75
    assert events[0]["dedupe_key"] == "sr_break:RELIANCE:lvlSzone:2026-12-09:1D"
    assert abs(events[0]["payload"]["beyond_threshold"] - 97.755) < 1e-9


def test_sr_resistance_level_never_breaks_downward_kind_gate():
    state = seeded_sr(99.5)
    state, _ = run_sr(state, [(100.0, sr_at(30))], [SR_RES])  # inside
    state, events = run_sr(state, [(99.6, sr_at(60)), (99.5, sr_at(90))], [SR_RES])  # beyond_down x2
    assert [e for e in events if e["event_type"] == "sr_level_break"] == []


def test_sr_strength_gate_and_missing_strength_escape_hatch():
    weak = dict(SR_RES, level_key="lvlWeak", strength=0.4)
    state = seeded_sr(99.5, levels=[weak])
    state, events = run_sr(state, [(100.0, sr_at(30)), (100.3, sr_at(60)), (100.4, sr_at(90))], [weak])
    assert events == [] and state["levels"] == {}  # never tracked

    # PDH-style level: session detector emits strength=None (session.py:73).
    pdh = {
        "level_key": "lvlPDH", "symbol": "RELIANCE", "timeframe": "1D",
        "kind": "resistance", "source": "session", "geometry": "horizontal",
        "price": 100.0, "strength": None, "evidence": {"role": "PDH"},
    }
    assert eligible_levels([pdh], today="2026-12-09") == []
    assert len(eligible_levels([pdh], today="2026-12-09", allow_missing_strength=True)) == 1
    state, _ = detect_sr_levels(None, sr_row(99.5), [pdh], sr_at(0), allow_missing_strength=True)
    state, events = detect_sr_levels(state, sr_row(100.0), [pdh], sr_at(30), allow_missing_strength=True)
    assert len(events) == 1 and events[0]["event_type"] == "sr_level_touch"


def test_sr_segment_future_and_wrong_tf_levels_ineligible():
    segment = dict(SR_RES, level_key="lvlSeg", geometry="segment", kind="trendline",
                   price=None, start_price=95.0, end_price=105.0, strength=0.9)
    future = dict(SR_RES, level_key="lvlFut", as_of="2026-12-10")
    wrong_tf = dict(SR_RES, level_key="lvl15m", timeframe="15m")
    other_sym = dict(SR_RES, level_key="lvlOther", symbol="TCS")
    got = eligible_levels([segment, future, wrong_tf, other_sym, SR_RES], today="2026-12-09", symbol="RELIANCE")
    assert [lvl["level_key"] for lvl in got] == ["lvlR100"]


def test_sr_stale_closed_us_and_missing_close_are_noops():
    state = seeded_sr(99.5)
    snapshot_before = {k: dict(v) if isinstance(v, dict) else v for k, v in state.items()}
    snapshot_before["levels"] = {k: dict(v) for k, v in state["levels"].items()}
    for bad_row in [
        sr_row(100.0, stale=True),
        sr_row(100.0, age_sec=999),
        sr_row(100.0, market_open=False),
        sr_row(100.0, is_open=False),
        sr_row(100.0, market="us"),
        sr_row(100.0, universe="america"),
        sr_row(None),
        {"symbol": "RELIANCE"},  # no close at all
    ]:
        new_state, events = detect_sr_levels(state, bad_row, [SR_RES], sr_at(30))
        assert events == []
        assert new_state == snapshot_before


def test_sr_date_rollover_reseeds_silently():
    state = seeded_sr(99.5)
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30, day=10))
    assert events == []
    assert state["date"] == "2026-12-10"
    assert state["levels"]["lvlR100"]["touch_armed"] is False  # seeded inside


def test_sr_unseen_level_mid_session_seeds_silently():
    state = seeded_sr(99.5, levels=[SR_RES])
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES, SR_ZONE_SUP], sr_at(30))
    # SR_RES touch fires; SR_ZONE_SUP first seen inside its band? 100.0 is above zone
    # hi 99.099 -> outside_near... re-arm hi = 99.099*1.004=99.495 -> outside.
    # Either way: no event for the newly seen level this tick.
    assert {e["payload"]["level_key"] for e in events} == {"lvlR100"}
    assert "lvlSzone" in state["levels"]


def test_sr_vanished_level_pruned_from_state():
    state = seeded_sr(99.5)
    state, events = detect_sr_levels(state, sr_row(99.6), [], sr_at(30))
    assert events == [] and state["levels"] == {}


def test_sr_multiple_levels_can_fire_same_tick():
    state, _ = detect_sr_levels(None, sr_row(99.5), [SR_RES, SR_ZONE_SUP], sr_at(0))
    # 98.5 is inside the zone and outside_near for SR_RES (99.351..99.75? no:
    # 98.5 < rearm_lo -> outside for SR_RES) -> only zone touch. Use 99.9:
    # inside SR_RES band; zone hi=99.099, rearm_hi=99.495 -> outside for zone.
    # So craft overlap: zone 99..101 overlaps SR_RES band.
    zone2 = dict(SR_ZONE_SUP, level_key="lvlOverlap", bottom=99.0, top=101.0)
    state, _ = detect_sr_levels(None, sr_row(99.5), [SR_RES, zone2], sr_at(0))
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES, zone2], sr_at(30))
    # SR_RES: prev outside_near(99.5) -> inside fires. zone2: 99.5 inside
    # [98.901,101.101] at seed -> seeded inside/disamed -> no fire. Just
    # assert SR_RES fired and both levels tracked.
    assert [e["payload"]["level_key"] for e in events] == ["lvlR100"]
    # True same-tick double: seed both outside below, jump into overlap band.
    state, _ = detect_sr_levels(None, sr_row(98.0), [SR_RES, zone2], sr_at(0))
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES, zone2], sr_at(30))
    assert sorted(e["payload"]["level_key"] for e in events) == ["lvlOverlap", "lvlR100"]


def test_sr_touch_and_break_wrappers_dispatch_single_event_type():
    # Touch wrapper run
    state = seeded_sr(99.5)
    state, events = detect_sr_touch(state, sr_row(100.0), [SR_RES], sr_at(30))
    assert [e["event_type"] for e in events] == ["sr_level_touch"]
    # Break wrapper run_sr(independent state lineage — wrappers advance state)
    state = seeded_sr(99.5)
    state, _ = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30))
    state, _ = detect_sr_levels(state, sr_row(100.3), [SR_RES], sr_at(60))
    state, events = detect_sr_break(state, sr_row(100.4), [SR_RES], sr_at(90))
    assert [e["event_type"] for e in events] == ["sr_level_break"]


def test_sr_state_key_and_level_key_fallback_stability():
    assert sr_state_key("reliance ") == "symbol:RELIANCE:sr"
    base = {
        "symbol": "RELIANCE", "timeframe": "1D", "source": "session",
        "kind": "resistance", "geometry": "horizontal", "price": 100.0,
        "as_of": "2026-12-08", "evidence": {"role": "PDH"},
    }
    later = dict(base, as_of="2026-12-09", id="some-other-id")
    assert level_key_of(base) == level_key_of(later)  # as_of/id excluded
    assert level_key_of(base) != level_key_of(dict(base, price=101.0))


def test_sr_is_near_prefilter():
    assert sr_is_near(100.0, [SR_RES], today="2026-12-09") is True   # inside
    assert sr_is_near(101.5, [SR_RES], today="2026-12-09") is True   # within 2% above hi
    assert sr_is_near(110.0, [SR_RES], today="2026-12-09") is False  # far away
    assert sr_is_near(None, [SR_RES], today="2026-12-09") is False
    assert sr_is_near(100.0, [dict(SR_RES, strength=0.4)], today="2026-12-09") is False


def test_sr_candidate_shape_matches_service_contract():
    state = seeded_sr(99.5)
    state, events = detect_sr_levels(state, sr_row(100.0), [SR_RES], sr_at(30))
    ev = events[0]
    assert set(ev) == {
        "event_type", "entity_kind", "entity_id", "symbol", "sector",
        "direction", "severity", "title", "body", "payload", "dedupe_key",
        "source_job_id", "occurred_at",
    }
    assert ev["occurred_at"] == sr_at(30)
    assert len(ev["title"]) <= 200 and len(ev["body"]) <= 500
    assert ev["payload"]["level_key"] == "lvlR100"


# --------------------------------------------------------------------------- #
# Watchlist pure detectors (V738 §2.3/§2.4)
# --------------------------------------------------------------------------- #
def w_at(seconds: int = 0) -> datetime:
    return datetime(2026, 12, 9, 10, 0, tzinfo=IST) + timedelta(seconds=seconds)


def w_price_rule(kind="price_crosses", threshold=100.0, **overrides):
    rule = {
        "id": "alert-price-1",
        "kind": kind,
        "symbol": "RELIANCE",
        "market": "india",
        "cooldown_sec": 60,
        "params": {"threshold": threshold, "hysteresis_pct": 0.0},
    }
    rule.update(overrides)
    return rule


def w_row(close, **overrides):
    row = {"symbol": "RELIANCE", "sector": "ENERGY", "close": close}
    row.update(overrides)
    return row


def run_watch_price(state, steps, rule):
    """steps: list of (close|row, when). Returns (state, events)."""
    events = []
    for payload, when in steps:
        r = payload if isinstance(payload, dict) else w_row(payload)
        state, found = detect_watch_price(state, r, rule, when)
        events.extend(found)
    return state, events


def seeded_watch_price(close=99.0, rule=None):
    rule = rule or w_price_rule()
    state, events = detect_watch_price(None, w_row(close), rule, w_at(0))
    assert events == []  # first sight seeds silently
    return state, rule


def test_watch_price_seed_no_emit_then_cross_emits_once():
    state, rule = seeded_watch_price(99.0)
    assert state["side"] == "below" and state["emit_count"] == 0
    state, events = run_watch_price(
        state, [(99.5, w_at(30)), (101.0, w_at(60)), (102.0, w_at(90))], rule
    )
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "watch_price_cross"
    assert ev["direction"] == "bullish"
    assert ev["dedupe_key"] == "pcross:RELIANCE:bullish:1"
    assert state["side"] == "above" and state["emit_count"] == 1


def test_watch_price_above_and_below_kinds_fire_only_their_direction():
    rule = w_price_rule(kind="price_above")
    state, _ = seeded_watch_price(99.0, rule)
    state, events = run_watch_price(state, [(101.0, w_at(30))], rule)
    assert [e["direction"] for e in events] == ["bullish"]
    # Down-flip does not fire a price_above rule (and starts no cooldown).
    state, events = run_watch_price(state, [(99.0, w_at(120))], rule)
    assert events == [] and state["side"] == "below"

    rule = w_price_rule(kind="price_below")
    state, _ = seeded_watch_price(101.0, rule)
    state, events = run_watch_price(state, [(99.0, w_at(30))], rule)
    assert [e["direction"] for e in events] == ["bearish"]
    state, events = run_watch_price(state, [(101.0, w_at(120))], rule)
    assert events == [] and state["side"] == "above"


def test_watch_price_cooldown_consumes_reflip_and_recross_after_emits():
    # cooldown_sec=60 in w_price_rule.
    state, rule = seeded_watch_price(99.0)
    state, events = run_watch_price(state, [(101.0, w_at(30))], rule)
    assert len(events) == 1  # up-cross emits; cooldown until w_at(90)
    # Flips during cooldown update the side but emit nothing (consumed).
    state, events = run_watch_price(
        state, [(99.0, w_at(60)), (101.0, w_at(80))], rule
    )
    assert events == [] and state["side"] == "above"
    assert state["emit_count"] == 1  # consumed flips never increment
    # After cooldown expiry a flat tick emits nothing; a fresh cross does.
    state, events = run_watch_price(
        state,
        [(101.0, w_at(100)), (99.0, w_at(110)), (101.0, w_at(180))],
        rule,
    )
    assert [e["direction"] for e in events] == ["bearish", "bullish"]
    assert events[1]["dedupe_key"] == "pcross:RELIANCE:bullish:3"  # per-rule emit_count
    assert state["emit_count"] == 3


def test_watch_price_hysteresis_band_holds_side_no_flap():
    rule = w_price_rule()
    rule["cooldown_sec"] = 30
    rule["params"]["hysteresis_pct"] = 1.0  # band [99, 101] at threshold 100
    state, _ = seeded_watch_price(98.0, rule)
    state, events = run_watch_price(
        state,
        [
            (100.5, w_at(30)),  # inside band: side holds below, no emit
            (101.5, w_at(60)),  # band exit up: emit
            (100.2, w_at(120)),  # inside band: side holds above
            (99.5, w_at(150)),  # still inside band: holds above
            (98.5, w_at(180)),  # band exit down: emit
        ],
        rule,
    )
    assert [e["direction"] for e in events] == ["bullish", "bearish"]
    assert state["side"] == "below"


def test_watch_price_exact_threshold_holds_side_at_zero_hysteresis():
    state, rule = seeded_watch_price(99.0)
    state, events = run_watch_price(state, [(100.0, w_at(30))], rule)
    assert events == [] and state["side"] == "below"  # == threshold holds
    state, events = run_watch_price(state, [(100.5, w_at(60))], rule)
    assert len(events) == 1 and events[0]["direction"] == "bullish"


def test_watch_price_missing_or_nan_close_fails_closed_without_advancing():
    state, rule = seeded_watch_price(99.0)
    before = dict(state)
    for bad in [
        w_row(float("nan")),
        w_row(None),
        w_row("abc"),
        w_row(-5.0),
        {"symbol": "RELIANCE"},  # no close/last/last_close at all
    ]:
        new_state, events = detect_watch_price(state, bad, rule, w_at(30))
        assert events == []
        assert new_state == before
    # State was not advanced by the bad ticks: the real cross still fires.
    state, events = run_watch_price(state, [(101.0, w_at(60))], rule)
    assert len(events) == 1


def test_watch_price_threshold_edit_reseeds_silently():
    state, rule = seeded_watch_price(99.0)
    edited = w_price_rule(threshold=90.0)  # 99 is now above the threshold
    state, events = run_watch_price(state, [(99.0, w_at(30))], edited)
    assert events == [] and state["side"] == "above"
    state, events = run_watch_price(state, [(89.0, w_at(60))], edited)
    assert [e["direction"] for e in events] == ["bearish"]


def test_watch_price_disabled_and_invalid_rules_fail_closed():
    state, rule = seeded_watch_price(99.0)
    disabled = w_price_rule(enabled=False)
    new_state, events = detect_watch_price(state, w_row(101.0), disabled, w_at(30))
    assert events == [] and new_state == state  # no advance for a disabled rule

    bogus = w_price_rule(threshold=float("nan"))
    new_state, events = detect_watch_price(state, w_row(101.0), bogus, w_at(30))
    assert events == [] and new_state == state
    bogus_kind = w_price_rule(kind="volume_spike")
    new_state, events = detect_watch_price(state, w_row(101.0), bogus_kind, w_at(30))
    assert events == [] and new_state == state


def test_watch_price_candidate_payload_shape_and_severity_from_rule():
    rule = w_price_rule(severity="high")
    rule["params"] = {"threshold": 100.0}  # hysteresis absent -> 0.0
    state, _ = seeded_watch_price(99.0, rule)
    state, events = run_watch_price(
        state, [(w_row(101.0, as_of="2026-12-09T10:01:00+05:30"), w_at(60))], rule
    )
    assert len(events) == 1
    ev = events[0]
    assert set(ev) == {
        "event_type", "entity_kind", "entity_id", "symbol", "sector",
        "direction", "severity", "title", "body", "payload", "dedupe_key",
        "source_job_id", "occurred_at",
    }
    assert ev["entity_kind"] == "symbol" and ev["entity_id"] == "RELIANCE"
    assert ev["symbol"] == "RELIANCE" and ev["sector"] == "ENERGY"
    assert ev["severity"] == "high"  # explicit rule severity wins
    assert ev["occurred_at"] == w_at(60)
    assert WATCH_PRICE_COOLDOWN_SEC == 900
    p = ev["payload"]
    assert p["watch"] is True and p["alert_id"] == "alert-price-1"
    assert p["symbol"] == "RELIANCE" and p["market"] == "india"
    assert p["kind"] == "price_crosses" and p["threshold"] == 100.0
    assert p["hysteresis_pct"] == 0.0
    assert p["prev_side"] == "below" and p["side"] == "above"
    assert p["prev_price"] == 99.0 and p["price"] == 101.0 and p["close"] == 101.0
    assert p["distance_pct"] == pytest.approx(1.0)
    assert p["emit_count"] == 1 and p["cooldown_until"]
    assert p["as_of"] == "2026-12-09T10:01:00+05:30"
    assert p["frame_as_of"] == p["as_of"]
    assert p["watch_rule"]["id"] == "alert-price-1"
    assert p["watch_rule"]["kind"] == "price_crosses"
    assert p["watch_rule"]["params"] == {"threshold": 100.0, "hysteresis_pct": 0.0}


def test_watch_price_default_severity_is_warning():
    state, rule = seeded_watch_price(99.0)
    state, events = run_watch_price(state, [(101.0, w_at(30))], rule)
    assert events[0]["severity"] == "warning"


def test_price_move_threaded_thresholds_emit_where_default_would_not():
    seed_row = {"symbol": "RELIANCE", "change": 0.0, "change_5m": 0.0, "close": 100.0}
    hot_row = {"symbol": "RELIANCE", "change": 0.5, "change_5m": 1.5, "close": 100.0}
    # Default 3% 5m threshold: 1.5% never fires.
    state, _ = detect_price_move(None, seed_row, w_at(0))
    _, events = detect_price_move(state, hot_row, w_at(30))
    assert events == []
    # Threaded 1%: same series fires with the effective threshold in payload.
    state, _ = detect_price_move(None, seed_row, w_at(0))
    _, events = detect_price_move(
        state, hot_row, w_at(30), threshold_5m_pct=1.0, threshold_day_pct=None
    )
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "5m"
    assert events[0]["payload"]["threshold_pct"] == 1.0


def test_price_move_none_leg_disables_and_custom_cooldown_applies():
    hot_row = {"symbol": "RELIANCE", "change": 9.0, "change_5m": 9.0, "close": 100.0}
    state, _ = detect_price_move(
        None, {"symbol": "RELIANCE", "change": 0.0, "change_5m": 0.0}, w_at(0)
    )
    _, events = detect_price_move(
        state, hot_row, w_at(3600), threshold_5m_pct=None, threshold_day_pct=None
    )
    assert events == []  # both legs disabled: never fires

    # Custom 60s cooldown (vs 900s default): retreat + re-cross after 60s refires.
    rule_kwargs = {"threshold_5m_pct": 1.0, "threshold_day_pct": None, "cooldown_sec": 60}
    state, _ = detect_price_move(None, {"symbol": "RELIANCE", "change_5m": 0.0}, w_at(0), **rule_kwargs)
    state, events = detect_price_move(
        state, {"symbol": "RELIANCE", "change_5m": 1.5}, w_at(30), **rule_kwargs
    )
    assert len(events) == 1
    state, _ = detect_price_move(
        state, {"symbol": "RELIANCE", "change_5m": 0.1}, w_at(60), **rule_kwargs
    )
    state, events = detect_price_move(
        state, {"symbol": "RELIANCE", "change_5m": 1.5}, w_at(120), **rule_kwargs
    )
    assert len(events) == 1  # would still be cooling down under the 900s default


def test_price_move_day_exempt_overridable_via_kwargs():
    state, _ = detect_price_move(
        None, {"symbol": "INFY", "change": 0.0, "change_5m": 0.0}, at(9, 16)
    )
    row = {"symbol": "INFY", "change": 2.5, "change_5m": 0.0}
    _, events = detect_price_move(
        state, row, at(9, 20), threshold_day_pct=2.0, threshold_5m_pct=None
    )
    assert events == []  # default 30 min exemption still applies
    _, events = detect_price_move(
        state, row, at(9, 20), threshold_day_pct=2.0, threshold_5m_pct=None,
        day_exempt_min=0,
    )
    assert len(events) == 1 and events[0]["payload"]["trigger_kind"] == "day"
    assert events[0]["payload"]["threshold_pct"] == 2.0


def w_pct_rule(kind="pct_move_5m", **overrides):
    rule = {
        "id": "alert-pct-1",
        "kind": kind,
        "symbol": "RELIANCE",
        "market": "india",
        "cooldown_sec": 60,
        "params": {"threshold_pct": 1.0, "direction": "any"},
    }
    rule.update(overrides)
    return rule


def test_watch_pct_move_wrapper_stamps_watch_payload():
    rule = w_pct_rule()
    state, events = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_5m": 0.0, "change": 0.0}, rule, w_at(0)
    )
    assert events == []
    state, events = detect_watch_pct_move(
        state,
        {"symbol": "RELIANCE", "change_5m": 1.5, "change": 0.5, "close": 101.0},
        rule, w_at(30),
    )
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "price_move_spike"  # pct rules reuse the global type
    assert ev["dedupe_key"].startswith("move:RELIANCE:bullish:")
    p = ev["payload"]
    assert p["watch"] is True and p["alert_id"] == "alert-pct-1"
    assert p["kind"] == "pct_move_5m" and p["symbol"] == "RELIANCE"
    assert p["market"] == "india"
    assert p["threshold_pct"] == 1.0  # effective per-rule threshold
    assert p["global_threshold_pct"] == 3.0  # catalog default recorded too
    assert p["watch_rule"]["params"]["threshold_pct"] == 1.0


def test_watch_pct_move_null_threshold_uses_catalog_default():
    rule = w_pct_rule()
    rule["params"] = {"threshold_pct": None}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_5m": 0.0}, rule, w_at(0)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_5m": 2.0}, rule, w_at(30)
    )
    assert events == []  # below the 3% catalog default
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_5m": 3.5}, rule, w_at(120)
    )
    assert len(events) == 1 and events[0]["payload"]["threshold_pct"] == 3.0


def test_watch_pct_move_1m_fires_at_0_6_not_0_4_and_trigger_kind_1m():
    rule = w_pct_rule(kind="pct_move_1m")
    rule["params"] = {"threshold_pct": 0.5, "direction": "any"}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_1m": 0.0, "close": 100.0}, rule, w_at(0)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.4, "close": 100.4}, rule, w_at(30)
    )
    assert events == []
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.6, "close": 100.6}, rule, w_at(60)
    )
    assert len(events) == 1
    p = events[0]["payload"]
    assert events[0]["event_type"] == "price_move_spike"
    assert p["trigger_kind"] == "1m" and p["kind"] == "pct_move_1m"
    assert p["change_1m"] == 0.6 and p["threshold_pct"] == 0.5


def test_watch_pct_move_1m_null_threshold_defaults_to_0_5():
    rule = w_pct_rule(kind="pct_move_1m")
    rule["params"] = {"threshold_pct": None, "direction": "any"}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_1m": 0.0}, rule, w_at(0)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.4}, rule, w_at(30)
    )
    assert events == []
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.6}, rule, w_at(60)
    )
    assert len(events) == 1 and events[0]["payload"]["threshold_pct"] == 0.5
    assert events[0]["payload"]["global_threshold_pct"] == 0.5


def test_watch_pct_move_1m_direction_up_blocks_negative_move():
    rule = w_pct_rule(kind="pct_move_1m")
    rule["params"] = {"threshold_pct": 0.5, "direction": "up"}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_1m": 0.0}, rule, w_at(0)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_1m": -0.8}, rule, w_at(30)
    )
    assert events == []


def test_watch_pct_move_direction_filter_down_only_drops_bullish_consumed():
    rule = w_pct_rule()
    rule["params"] = {"threshold_pct": 1.0, "direction": "down"}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change_5m": 0.0}, rule, w_at(0)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_5m": 1.5}, rule, w_at(30)
    )
    assert events == []  # bullish dropped by the direction filter
    # The drop consumed the trigger: the same move cannot refire next tick.
    _s, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change_5m": 1.5}, rule, w_at(300)
    )
    assert events == []


def test_watch_pct_move_day_leg_inherits_open_exemption():
    rule = w_pct_rule(kind="pct_move_day")
    rule["params"] = {"threshold_pct": 2.0, "direction": "any"}
    state, _ = detect_watch_pct_move(
        None, {"symbol": "RELIANCE", "change": 0.0, "change_5m": 0.0}, rule, at(9, 16)
    )
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change": 2.5, "change_5m": 0.0}, rule, at(9, 20)
    )
    assert events == []  # first-30-min exempt, inherited from the global detector
    state, events = detect_watch_pct_move(
        state, {"symbol": "RELIANCE", "change": 2.5, "change_5m": 0.0}, rule, at(9, 50)
    )
    assert len(events) == 1
    assert events[0]["payload"]["trigger_kind"] == "day"
    assert events[0]["payload"]["global_threshold_pct"] == 5.0


def w_sma_rule(direction="above", **params_overrides):
    params = {"period": 20, "timeframe": "1D", "direction": direction,
              "hysteresis_pct": 0.0}
    params.update(params_overrides)
    return {
        "id": "alert-sma-1",
        "kind": "sma_cross",
        "symbol": "RELIANCE",
        "market": "india",
        "cooldown_sec": 60,
        "params": params,
    }


def w_sma_row(close, sma20=100.0, above=None, **overrides):
    if above is None:
        above = (
            close > sma20
            if isinstance(sma20, (int, float)) and sma20 == sma20
            else None
        )
    row = {
        "symbol": "RELIANCE",
        "sector": "ENERGY",
        "close": close,
        "sma20": sma20,
        "above_sma20": above,
    }
    row.update(overrides)
    return row


def run_watch_sma(state, steps, rule):
    events = []
    for payload, when in steps:
        r = payload if isinstance(payload, dict) else w_sma_row(payload)
        state, found = detect_watch_sma_daily(state, r, rule, when)
        events.extend(found)
    return state, events


def seeded_watch_sma(close=99.0, rule=None):
    rule = rule or w_sma_rule()
    state, events = detect_watch_sma_daily(None, w_sma_row(close), rule, w_at(0))
    assert events == []  # first sight seeds silently
    return state, rule


def test_watch_sma_daily_cross_up_emits_and_stores_prev_fields():
    state, rule = seeded_watch_sma(99.0)
    assert state["side"] == "below" and state["above"] is False
    state, events = run_watch_sma(
        state,
        [(99.5, w_at(30)), (101.0, w_at(60)), (102.0, w_at(90))],
        rule,
    )
    assert len(events) == 1
    ev = events[0]
    assert ev["event_type"] == "watch_sma_cross"
    assert ev["entity_kind"] == "symbol" and ev["entity_id"] == "RELIANCE"
    assert ev["direction"] == "bullish" and ev["severity"] == "warning"
    assert ev["dedupe_key"] == "smacross:RELIANCE:1D:bullish:1"
    p = ev["payload"]
    assert p["watch"] is True and p["alert_id"] == "alert-sma-1"
    assert p["sma20"] == 100.0 and p["close"] == 101.0
    assert p["prev_close"] == 99.5 and p["prev_sma20"] == 100.0
    assert p["prev_above"] is False and p["above_sma20"] is True
    assert p["period"] == 20 and p["timeframe"] == "1D"
    assert p["sma_source"] == "tv_snapshot_daily"
    assert p["distance_pct"] == pytest.approx(1.0)
    assert WATCH_SMA_COOLDOWN_SEC == 900


def test_watch_sma_daily_cross_down_and_direction_mismatch():
    rule = w_sma_rule(direction="below")
    state, _ = seeded_watch_sma(101.0, rule)
    state, events = run_watch_sma(state, [(99.0, w_at(30))], rule)
    assert len(events) == 1 and events[0]["direction"] == "bearish"
    assert events[0]["payload"]["prev_above"] is True

    # An up-flip does not fire a direction=below rule.
    rule = w_sma_rule(direction="below")
    state, _ = seeded_watch_sma(99.0, rule)
    state, events = run_watch_sma(state, [(101.0, w_at(30))], rule)
    assert events == [] and state["side"] == "above"


def test_watch_sma_daily_no_cross_no_emit():
    state, rule = seeded_watch_sma(99.0)
    state, events = run_watch_sma(state, [(98.0, w_at(30)), (97.0, w_at(60))], rule)
    assert events == [] and state["side"] == "below"


def test_watch_sma_daily_missing_sma20_fails_closed_without_advancing():
    state, rule = seeded_watch_sma(99.0)
    before = dict(state)
    for bad in [
        w_sma_row(150.0, sma20=None, above=None),
        {"symbol": "RELIANCE", "close": 150.0},  # no sma20 field at all
        w_sma_row(float("nan")),
        w_sma_row(150.0, sma20=float("nan"), above=None),
    ]:
        new_state, events = detect_watch_sma_daily(state, bad, rule, w_at(30))
        assert events == []
        assert new_state == before
    # The valid cross still fires afterwards (bad ticks did not consume it).
    state, events = run_watch_sma(state, [(101.0, w_at(60))], rule)
    assert len(events) == 1 and events[0]["direction"] == "bullish"


def test_watch_sma_daily_generic_sma_only_fails_closed_without_advancing():
    state, rule = seeded_watch_sma(99.0)
    before = copy.deepcopy(state)
    # Only generic "sma" (would cross up if used as sma20) — no sma20 field.
    generic_only = {"symbol": "RELIANCE", "close": 101.0, "sma": 100.0}
    new_state, events = detect_watch_sma_daily(state, generic_only, rule, w_at(30))
    assert events == []
    assert new_state == before
    # Unseeded: generic-only row must not seed state either.
    new_state, events = detect_watch_sma_daily(None, generic_only, rule, w_at(30))
    assert events == []
    assert new_state == {}
    # Valid sma20 cross still fires afterwards (generic tick did not consume it).
    state, events = run_watch_sma(state, [(101.0, w_at(60))], rule)
    assert len(events) == 1 and events[0]["direction"] == "bullish"


def test_watch_sma_daily_hysteresis_holds_until_band_exit():
    rule = w_sma_rule(hysteresis_pct=1.0)  # band [99, 101] around SMA20=100
    state, _ = seeded_watch_sma(98.0, rule)
    state, events = run_watch_sma(
        state,
        [
            (100.5, w_at(30)),  # above flag flips, but inside the band: no emit
            (101.5, w_at(60)),  # band exit up: emit
        ],
        rule,
    )
    assert len(events) == 1 and events[0]["direction"] == "bullish"
    assert events[0]["payload"]["above_sma20"] is True


def test_watch_sma_daily_period_50_reads_sma50_field():
    rule = w_sma_rule(period=50)
    seed = {"symbol": "RELIANCE", "close": 99.0, "sma50": 100.0, "above_sma50": False}
    state, events = detect_watch_sma_daily(None, seed, rule, w_at(0))
    assert events == [] and state["side"] == "below"
    hot = {"symbol": "RELIANCE", "close": 101.0, "sma50": 100.0, "above_sma50": True}
    state, events = detect_watch_sma_daily(state, hot, rule, w_at(30))
    assert len(events) == 1
    assert events[0]["payload"]["sma50"] == 100.0
    assert events[0]["payload"]["period"] == 50


def test_watch_sma_daily_non_daily_timeframe_and_bad_direction_fail_closed():
    state, rule = seeded_watch_sma(99.0)
    intraday = w_sma_rule(timeframe="5m")
    new_state, events = detect_watch_sma_daily(state, w_sma_row(150.0), intraday, w_at(30))
    assert events == [] and new_state == state
    bad_dir = w_sma_rule(direction="sideways")
    new_state, events = detect_watch_sma_daily(state, w_sma_row(150.0), bad_dir, w_at(30))
    assert events == [] and new_state == state


# --------------------------------------------------------------------------- #
# Watchlist completed-candle SMA (V850 Phase B; scenarios ported from the
# V737/V763 validate.py replay — fake bars only, never a live fetch)
# --------------------------------------------------------------------------- #
def _sma_completed_at(hour: int, minute: int) -> datetime:
    return datetime(2026, 12, 9, hour, minute, tzinfo=IST)


def _sma_completed_bars(closes, tf_min=5):
    start = _sma_completed_at(9, 15)
    return [
        {"t": (start + timedelta(minutes=tf_min * i)).isoformat(), "c": float(c)}
        for i, c in enumerate(closes)
    ]


def _sma_completed_rule(period=3, direction="above", cooldown_sec=900, hysteresis_pct=0.0):
    return {
        "id": "alert-sma-completed-1",
        "kind": "sma_cross",
        "symbol": "RELIANCE",
        "market": "india",
        "cooldown_sec": cooldown_sec,
        "params": {
            "period": period,
            "timeframe": "5m",
            "direction": direction,
            "hysteresis_pct": hysteresis_pct,
        },
    }


def test_watch_sma_completed_seed_then_cross_once_same_bar_idempotent():
    rule = _sma_completed_rule()
    state, events = detect_watch_sma_completed(
        None, _sma_completed_bars([10, 10, 10]), rule, _sma_completed_at(9, 30)
    )
    assert events == [] and state["side"] == "inside"  # silent seed at SMA
    assert state["sma_source"] == "completed_candles"
    state, events = detect_watch_sma_completed(
        state, _sma_completed_bars([10, 10, 10, 9]), rule, _sma_completed_at(9, 35)
    )
    assert events == [] and state["side"] == "below"
    state2, events = detect_watch_sma_completed(
        state, _sma_completed_bars([10, 10, 10, 9, 12]), rule, _sma_completed_at(9, 40)
    )
    assert len(events) == 1 and events[0]["direction"] == "bullish"
    payload = events[0]["payload"]
    assert payload["sma_source"] == "completed_candles"
    assert payload["evaluation"] == "completed_bar"
    assert payload["timeframe"] == "5m" and payload["close"] == 12.0
    assert payload["bar_time"] == "2026-12-09T09:35:00+05:30"
    assert abs(payload["sma"] - 31 / 3) < 1e-9
    assert abs(payload["prev_sma"] - 29 / 3) < 1e-9
    assert events[0]["dedupe_key"] == "smacross:RELIANCE:5m:bullish:1"
    state3, events3 = detect_watch_sma_completed(
        state2, _sma_completed_bars([10, 10, 10, 9, 12]), rule, _sma_completed_at(9, 40)
    )
    assert events3 == [] and state3 == state2  # same-bar re-evaluation is a no-op


def test_watch_sma_completed_forming_and_partial_never_emit_or_consume():
    rule = _sma_completed_rule()
    state, _ = detect_watch_sma_completed(
        None, _sma_completed_bars([10, 10, 9]), rule, _sma_completed_at(9, 30)
    )
    assert state["side"] == "below"
    forming = _sma_completed_bars([10, 10, 9]) + [
        {"t": _sma_completed_at(9, 30).isoformat(), "c": 999.0}
    ]
    state_b, events = detect_watch_sma_completed(state, forming, rule, _sma_completed_at(9, 32))
    assert events == [] and state_b == state  # bar end > now: dropped, not consumed
    partial = _sma_completed_bars([10, 10, 9]) + [
        {"t": _sma_completed_at(9, 30).isoformat(), "c": 999.0, "is_partial": True}
    ]
    state_b, events = detect_watch_sma_completed(state, partial, rule, _sma_completed_at(9, 40))
    assert events == [] and state_b == state  # partial flag wins over the clock
    state_c, events = detect_watch_sma_completed(
        state, _sma_completed_bars([10, 10, 9, 12]), rule, _sma_completed_at(9, 35)
    )
    assert len(events) == 1  # the completed version of the same bar fires


def test_watch_sma_completed_insufficient_bars_fail_closed():
    rule = _sma_completed_rule(period=20)
    state, events = detect_watch_sma_completed(
        None, _sma_completed_bars([100.0] * 19), rule, _sma_completed_at(11, 0)
    )
    assert events == [] and state == {}
    prev = {"side": "below", "custom": 1}
    state, events = detect_watch_sma_completed(
        prev, _sma_completed_bars([100.0] * 19), rule, _sma_completed_at(11, 0)
    )
    assert events == [] and state == prev


def test_watch_sma_completed_period_edit_reseed_preserves_emit_count():
    # V763-D1: a fingerprint (period) edit reseeds silently but must keep
    # emit_count so the service dedupe suffix stays monotonic (:1 -> :2).
    closes = [100.0] * 20
    rule20 = _sma_completed_rule(period=20)
    state, events = detect_watch_sma_completed(
        None, _sma_completed_bars(closes), rule20, _sma_completed_at(11, 0)
    )
    assert events == [] and state["emit_count"] == 0
    state, _ = detect_watch_sma_completed(
        state, _sma_completed_bars(closes + [99.0]), rule20, _sma_completed_at(11, 5)
    )
    assert state["side"] == "below"
    state, events = detect_watch_sma_completed(
        state, _sma_completed_bars(closes + [99.0, 110.0]), rule20, _sma_completed_at(11, 10)
    )
    assert len(events) == 1 and events[0]["dedupe_key"] == "smacross:RELIANCE:5m:bullish:1"
    assert abs(events[0]["payload"]["sma20"] - 100.45) < 1e-9
    rule21 = _sma_completed_rule(period=21)
    state, events = detect_watch_sma_completed(
        state, _sma_completed_bars(closes + [99.0, 110.0, 90.0]), rule21, _sma_completed_at(11, 15)
    )
    assert events == [] and state["period"] == 21 and state["side"] == "below"
    assert state["emit_count"] == 1  # preserved across the reseed, not reset
    state, events = detect_watch_sma_completed(
        state,
        _sma_completed_bars(closes + [99.0, 110.0, 90.0, 120.0]),
        rule21,
        _sma_completed_at(11, 20),
    )
    assert len(events) == 1
    assert events[0]["payload"]["emit_count"] == 2
    assert events[0]["dedupe_key"] == "smacross:RELIANCE:5m:bullish:2"


def test_watch_sma_completed_cooldown_consumes_flip_then_recross_emits():
    rule = _sma_completed_rule(period=2)  # cooldown 900s = 15 min
    steps = [
        ([10, 10], _sma_completed_at(9, 25), 0),
        ([10, 10, 8], _sma_completed_at(9, 30), 0),
        ([10, 10, 8, 12], _sma_completed_at(9, 35), 1),  # emit 1, cooldown to 09:50
        ([10, 10, 8, 12, 8], _sma_completed_at(9, 40), 0),  # flip consumed
        ([10, 10, 8, 12, 8, 12], _sma_completed_at(9, 45), 0),  # flip consumed
        ([10, 10, 8, 12, 8, 12, 8], _sma_completed_at(9, 50), 0),  # at expiry, wrong dir
        ([10, 10, 8, 12, 8, 12, 8, 12], _sma_completed_at(9, 55), 1),  # emit 2
    ]
    state = None
    for closes, when, expect in steps:
        state, events = detect_watch_sma_completed(
            state, _sma_completed_bars(closes), rule, when
        )
        assert len(events) == expect, (when, events)
    assert state["emit_count"] == 2


def test_watch_sma_completed_below_direction_down_cross():
    rule = _sma_completed_rule(direction="below")
    state, _ = detect_watch_sma_completed(
        None, _sma_completed_bars([10, 10, 11]), rule, _sma_completed_at(9, 30)
    )
    assert state["side"] == "above"
    state, events = detect_watch_sma_completed(
        state, _sma_completed_bars([10, 10, 11, 9]), rule, _sma_completed_at(9, 35)
    )
    assert len(events) == 1 and events[0]["direction"] == "bearish"


# --------------------------------------------------------------------------- #
# Index level cross (V854): pure side-machine mirroring watch price
# --------------------------------------------------------------------------- #
def _index_level_rule(level=25790.0, direction="any", alert_id="idx-alert-1", **overrides):
    rule = {
        "id": alert_id,
        "alert_id": alert_id,
        "index": "NIFTY",
        "level": level,
        "direction": direction,
        "enabled": True,
        "cooldown_sec": 60,
    }
    rule.update(overrides)
    return rule


def _index_level_row(price, **overrides):
    row = {"symbol": "^NSEI", "index": "NIFTY", "price": price, "change_percent": 0.0}
    row.update(overrides)
    return row


def _run_index_level(state, steps, rule):
    events = []
    for price, when in steps:
        state, found = detect_index_level_cross(state, _index_level_row(price), rule, when)
        events.extend(found)
    return state, events


def test_index_level_seed_silent_both_sides():
    rule = _index_level_rule()
    below_state, events = detect_index_level_cross(None, _index_level_row(25797.0 - 20), rule, w_at(0))
    # 25777 is below 25790; a rule seeded above also stays silent.
    assert events == [] and below_state["side"] == "below"
    above_state, events = detect_index_level_cross(None, _index_level_row(25797.0), rule, w_at(0))
    assert events == [] and above_state["side"] == "above"
    assert below_state["emit_count"] == 0 and above_state["emit_count"] == 0


def test_index_level_any_crosses_up_and_down():
    rule = _index_level_rule()
    state, _ = detect_index_level_cross(None, _index_level_row(25780.0), rule, w_at(0))
    state, events = _run_index_level(state, [(25800.0, w_at(30)), (25780.0, w_at(120))], rule)
    assert [e["direction"] for e in events] == ["bullish", "bearish"]
    assert all(e["event_type"] == "index_level_cross" for e in events)
    assert events[0]["payload"]["index"] == "NIFTY"
    assert events[0]["payload"]["level"] == 25790.0
    assert events[0]["payload"]["direction"] == "any"
    assert events[0]["payload"]["price"] == 25800.0
    assert events[0]["payload"]["side"] == "above"
    assert events[1]["payload"]["side"] == "below"
    assert state["emit_count"] == 2


def test_index_level_direction_filters():
    above_rule = _index_level_rule(direction="above")
    state, _ = detect_index_level_cross(None, _index_level_row(25780.0), above_rule, w_at(0))
    state, events = _run_index_level(state, [(25800.0, w_at(30)), (25780.0, w_at(120))], above_rule)
    assert [e["direction"] for e in events] == ["bullish"]
    assert state["side"] == "below" and state["emit_count"] == 1

    below_rule = _index_level_rule(direction="below")
    state, _ = detect_index_level_cross(None, _index_level_row(25800.0), below_rule, w_at(0))
    state, events = _run_index_level(state, [(25780.0, w_at(30)), (25800.0, w_at(120))], below_rule)
    assert [e["direction"] for e in events] == ["bearish"]
    assert state["side"] == "above" and state["emit_count"] == 1


def test_index_level_cooldown_consumes_flip_and_recross_emits():
    rule = _index_level_rule()  # cooldown 60s
    state, _ = detect_index_level_cross(None, _index_level_row(25780.0), rule, w_at(0))
    state, events = _run_index_level(state, [(25800.0, w_at(30))], rule)
    assert len(events) == 1  # up-cross emits, cooldown until w_at(90)
    # Flips inside cooldown advance side but are consumed.
    state, events = _run_index_level(state, [(25780.0, w_at(60)), (25800.0, w_at(80))], rule)
    assert events == [] and state["side"] == "above" and state["emit_count"] == 1
    # After expiry a fresh cross emits with the next monotonic count.
    state, events = _run_index_level(state, [(25780.0, w_at(100))], rule)
    assert [e["direction"] for e in events] == ["bearish"]
    assert events[0]["payload"]["emit_count"] == 2
    assert state["emit_count"] == 2


def test_index_level_fingerprint_reseed_preserves_emit_count():
    rule = _index_level_rule()
    state, _ = detect_index_level_cross(None, _index_level_row(25780.0), rule, w_at(0))
    state, events = _run_index_level(state, [(25800.0, w_at(30))], rule)
    assert len(events) == 1 and state["emit_count"] == 1
    # Level edit (fingerprint change) reseeds silently at the new level.
    edited = _index_level_rule(level=25700.0)
    state, events = _run_index_level(state, [(25800.0, w_at(120))], edited)
    assert events == [] and state["side"] == "above" and state["emit_count"] == 1
    # The next genuine cross uses emit_count 2 (never reuses dedupe suffix 1).
    state, events = _run_index_level(state, [(25650.0, w_at(150))], edited)
    assert len(events) == 1 and events[0]["payload"]["emit_count"] == 2
    assert events[0]["dedupe_key"] != "indexlevel:NIFTY:1"
    assert events[0]["dedupe_key"].endswith(":2")


def test_index_level_equality_is_inside_and_never_flips():
    rule = _index_level_rule()
    state, _ = detect_index_level_cross(None, _index_level_row(25780.0), rule, w_at(0))
    state, events = _run_index_level(state, [(25790.0, w_at(30))], rule)
    assert events == [] and state["side"] == "inside"
    # Inside -> above is not a flip (both sides must be above/below).
    state, events = _run_index_level(state, [(25800.0, w_at(60))], rule)
    assert events == [] and state["side"] == "above" and state["emit_count"] == 0
    # Seeded exactly at the level: inside, then above emits nothing either.
    state2, _ = detect_index_level_cross(None, _index_level_row(25790.0), rule, w_at(0))
    assert state2["side"] == "inside"
    state2, events2 = _run_index_level(state2, [(25800.0, w_at(30))], rule)
    assert events2 == []


def test_index_level_two_alerts_same_index_evaluate_independently():
    # Band seeded post-merge by main: 25790 / 25810, NIFTY between them.
    low_rule = _index_level_rule(level=25790.0, alert_id="nifty-25790")
    high_rule = _index_level_rule(level=25810.0, alert_id="nifty-25810")
    low_state, _ = detect_index_level_cross(None, _index_level_row(25797.0), low_rule, w_at(0))
    high_state, _ = detect_index_level_cross(None, _index_level_row(25797.0), high_rule, w_at(0))
    assert low_state["side"] == "above" and high_state["side"] == "below"
    # Fall through the low level only: low alert emits, high stays silent.
    low_state, low_events = _run_index_level(low_state, [(25785.0, w_at(30))], low_rule)
    high_state, high_events = _run_index_level(high_state, [(25785.0, w_at(30))], high_rule)
    assert len(low_events) == 1 and low_events[0]["direction"] == "bearish"
    assert low_events[0]["payload"]["side"] == "below"
    assert high_events == []
    # Rise through both: each alert emits on its own namespace/count.
    low_state, low_events = _run_index_level(low_state, [(25815.0, w_at(120))], low_rule)
    high_state, high_events = _run_index_level(high_state, [(25815.0, w_at(120))], high_rule)
    assert len(low_events) == 1 and low_events[0]["direction"] == "bullish"
    assert len(high_events) == 1 and high_events[0]["direction"] == "bullish"
    assert low_events[0]["dedupe_key"] != high_events[0]["dedupe_key"]
    assert low_state["emit_count"] == 2 and high_state["emit_count"] == 1


# V877 gap additions: exact-boundary, rearm, and dedupe branches with no prior test.
def test_sector_velocity_ratio_exactly_at_floor_fires():
    # |delta5|=1000cr with turnover delta 100cr: ratio == 0.10 and relvol == 1.0
    # (both median turnover deltas are 100cr) — both gates are inclusive (>=).
    samples = velocity_samples()
    t1 = at(9, 45)
    state, events = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 1000, 100), t1
    )
    assert events == [] and state["vel_pending"]["count"] == 1
    state, events = detect_sector_velocity_spike(
        state, vel_row(samples, -9, 1000, 100), t1 + timedelta(seconds=30)
    )
    assert len(events) == 1
    assert events[0]["payload"]["turnover_ratio"] == pytest.approx(VELOCITY_TURNOVER_RATIO_MIN)
    assert events[0]["payload"]["turnover_relvol"] == pytest.approx(VELOCITY_TURNOVER_RELVOL_MIN)


def test_sector_velocity_rearm_on_retreat_still_cooldown_blocked():
    samples = velocity_samples()
    t1 = at(9, 45)
    state, _ = detect_sector_velocity_spike(
        {"date": "2026-12-09", "samples": samples}, vel_row(samples, -10, 120, 300), t1
    )
    state, events = detect_sector_velocity_spike(
        state, vel_row(samples, -9, 120, 300), t1 + timedelta(seconds=30)
    )
    assert len(events) == 1 and state["velocity_armed"] is False
    cooldown_until = state["velocity_cooldown_until"]
    # A retreat tick (1cr < 1.5x median) re-arms but does not clear cooldown.
    state, events = detect_sector_velocity_spike(
        state, vel_row(samples, -8, 1, 10), t1 + timedelta(seconds=60)
    )
    assert events == []
    assert state["velocity_armed"] is True
    assert state["velocity_cooldown_until"] == cooldown_until
    # A qualifying spike inside cooldown is still blocked and builds no pending.
    state, events = detect_sector_velocity_spike(
        state, vel_row(samples, -7, 120, 300), t1 + timedelta(seconds=90)
    )
    assert events == [] and state["vel_pending"] == {}


def test_sector_turn_high_severity_at_high_thresholds():
    state, nxt = confirmed_sector_state(sign=-1)
    state, events = run_sector(
        state, [(sector(600), nxt + timedelta(seconds=30 * i)) for i in range(3)]
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "sector_turn_bullish"
    # 600cr >= 500cr high-signed and 6000cr turnover >= 5000cr high-turnover.
    assert events[0]["severity"] == "high"


def test_price_move_stale_close_int_float_equality_and_missing_close():
    legacy = {
        "armed": True, "cooldown_until": None, "seen": True,
        "date": "2026-12-09", "last_emit_close": 36,  # stored as int
    }
    hot = {"symbol": "ONYX", "change": -4.9, "change_5m": -4.9, "close": 36.0,
           "value_traded": 2 * CR}
    state, events = detect_price_move(legacy, hot, at(10, 0))
    assert events == []  # float 36.0 == int 36: stale guard suppresses
    assert state["armed"] is True and state["cooldown_until"] is None
    assert state["last_emit_close"] == 36
    # A missing close never matches the guard and does not overwrite the key.
    no_close = {"symbol": "ONYX", "change": -4.9, "change_5m": -4.9, "value_traded": 2 * CR}
    state, events = detect_price_move(state, no_close, at(10, 1))
    assert len(events) == 1
    assert state["last_emit_close"] == 36
    # Emitting with no close at all leaves a legacy state without the key.
    legacy2 = {"armed": True, "cooldown_until": None, "seen": True, "date": "2026-12-09"}
    state2, events2 = detect_price_move(legacy2, no_close, at(10, 0))
    assert len(events2) == 1 and "last_emit_close" not in state2


def test_price_move_1m_leg_retreat_blocks_rearm():
    # With only the 1m leg enabled, re-arm needs the 1m itself below
    # 0.6 * 0.5% = 0.3%; a 0.4% print is under trigger but not a retreat.
    kw = {"threshold_1m_pct": 0.5, "threshold_5m_pct": None,
          "threshold_day_pct": None, "cooldown_sec": 120}
    state, _ = detect_price_move(
        None, {"symbol": "RELIANCE", "change_1m": 0.0, "close": 100.0}, at(10, 0), **kw
    )
    state, events = detect_price_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.6, "close": 100.1}, at(10, 0, 30), **kw
    )
    assert len(events) == 1 and events[0]["payload"]["trigger_kind"] == "1m"
    assert state["armed"] is False
    state, _ = detect_price_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.4, "close": 100.2}, at(10, 1), **kw
    )
    assert state["armed"] is False  # 0.4 >= 0.3: not a retreat
    state, _ = detect_price_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.29, "close": 100.2}, at(10, 1, 30), **kw
    )
    assert state["armed"] is True  # 0.29 < 0.3: retreat complete
    state, events = detect_price_move(
        state, {"symbol": "RELIANCE", "change_1m": 0.6, "close": 100.6}, at(10, 3), **kw
    )
    assert len(events) == 1  # re-armed and past the 120s cooldown


def _pm_hot(symbol, pct, close):
    return {"symbol": symbol, "change": pct, "change_5m": pct,
            "close": close, "value_traded": 2 * CR}


def _pm_calm(symbol, close):
    return {"symbol": symbol, "change": 0.5, "change_5m": 0.5,
            "close": close, "value_traded": 2 * CR}


def _pm_whipsaw(state, symbol, pct, close, when):
    state, events = detect_price_move(state, _pm_hot(symbol, pct, close), when)
    state, _ = detect_price_move(state, _pm_calm(symbol, close), when + timedelta(minutes=1))
    return state, events


def test_price_move_daily_cap_whipsaw_emits_three_then_suppresses():
    assert PRICE_MOVE_MAX_EMITS_PER_DAY == 3
    state, _ = detect_price_move(None, _pm_calm("SEPC", 100.0), at(10, 0))
    assert state["emit_date"] == "2026-12-09" and state["emit_today"] == 0
    attempts = [
        (4.0, 100.0, at(10, 1)), (-4.0, 101.0, at(10, 18)),
        (4.0, 102.0, at(10, 35)), (-4.0, 103.0, at(10, 52)),
        (4.0, 104.0, at(11, 9)),
    ]
    lengths, counts = [], []
    for pct, close, when in attempts:
        state, events = _pm_whipsaw(state, "SEPC", pct, close, when)
        lengths.append(len(events))
        counts.append(state["emit_today"])
    assert lengths == [1, 1, 1, 0, 0]
    assert counts == [1, 2, 3, 3, 3]
    assert state["emit_date"] == "2026-12-09"
    assert state["last_emit_close"] == 102.0
    assert state["armed"] is True and state["cooldown_until"] is None


def test_price_move_daily_cap_resets_next_day():
    state, _ = detect_price_move(None, _pm_calm("SEPC", 100.0), at(10, 0))
    for pct, close, when in [
        (4.0, 100.0, at(10, 1)), (-4.0, 101.0, at(10, 18)),
        (4.0, 102.0, at(10, 35)), (-4.0, 103.0, at(10, 52)),
    ]:
        state, _ = _pm_whipsaw(state, "SEPC", pct, close, when)
    assert state["emit_today"] == 3
    day2 = datetime(2026, 12, 10, 10, 0, tzinfo=IST)
    state, events = detect_price_move(state, _pm_hot("SEPC", 4.0, 105.0), day2)
    assert events == []  # date-rollover seed tick
    assert state["date"] == "2026-12-10"
    assert state["emit_date"] == "2026-12-10" and state["emit_today"] == 0
    state, events = detect_price_move(
        state, _pm_hot("SEPC", -4.0, 106.0), day2 + timedelta(minutes=1)
    )
    assert len(events) == 1
    assert state["emit_date"] == "2026-12-10" and state["emit_today"] == 1


def test_price_move_daily_cap_legacy_state_without_emit_keys():
    legacy = {"armed": True, "cooldown_until": None, "seen": True, "date": "2026-12-09"}
    assert "emit_today" not in legacy and "emit_date" not in legacy
    attempts = [
        (4.0, 50.0, at(10, 0)), (-4.0, 51.0, at(10, 17)),
        (4.0, 52.0, at(10, 34)), (-4.0, 53.0, at(10, 51)),
    ]
    lengths = []
    state = legacy
    for pct, close, when in attempts:
        state, events = _pm_whipsaw(state, "VMARCIND", pct, close, when)
        lengths.append(len(events))
        if len(lengths) == 1:
            assert state["emit_today"] == 1 and state["emit_date"] == "2026-12-09"
    assert lengths == [1, 1, 1, 0]
    assert state["emit_today"] == 3 and state["last_emit_close"] == 52.0
    assert state["armed"] is True and state["cooldown_until"] is None


def test_price_move_daily_cap_emit_date_mismatch_resets_on_emit():
    state = {
        "armed": True, "cooldown_until": None, "seen": True, "date": "2026-12-09",
        "emit_date": "2026-12-08", "emit_today": 3, "last_emit_close": 100.0,
    }
    state, events = detect_price_move(state, _pm_hot("EMAMIREAL", 4.0, 101.0), at(10, 0))
    assert len(events) == 1
    assert state["emit_date"] == "2026-12-09" and state["emit_today"] == 1


def test_price_move_stale_suppression_does_not_consume_daily_cap():
    state = {
        "armed": True, "cooldown_until": None, "seen": True, "date": "2026-12-09",
        "emit_date": "2026-12-09", "emit_today": 0, "last_emit_close": 100.0,
    }
    for minute in (0, 1):
        state, events = detect_price_move(state, _pm_hot("SEPC", 4.0, 100.0), at(10, minute))
        assert events == []
        assert state["emit_today"] == 0 and state["last_emit_close"] == 100.0
        assert state["armed"] is True and state["cooldown_until"] is None
    attempts = [
        (4.0, 101.0, at(10, 2)), (-4.0, 102.0, at(10, 19)),
        (4.0, 103.0, at(10, 36)), (-4.0, 104.0, at(10, 53)),
    ]
    lengths = []
    for pct, close, when in attempts:
        state, events = _pm_whipsaw(state, "SEPC", pct, close, when)
        lengths.append(len(events))
    assert lengths == [1, 1, 1, 0]
    assert state["emit_today"] == 3 and state["last_emit_close"] == 103.0


def test_watch_pct_move_not_capped_by_global_daily_cap():
    rule = w_pct_rule()
    state, _ = detect_watch_pct_move(
        None,
        {"symbol": "RELIANCE", "change_5m": 0.0, "change": 0.0, "close": 100.0},
        rule, w_at(0),
    )
    lengths = []
    for i, pct in enumerate([1.5, -1.5, 1.5, -1.5]):
        state, events = detect_watch_pct_move(
            state,
            {"symbol": "RELIANCE", "change": pct, "change_5m": pct,
             "close": 101.0 + i, "value_traded": 2 * CR},
            rule, w_at(30 + i * 120),
        )
        lengths.append(len(events))
    assert lengths == [1, 1, 1, 1]


def test_52w_exact_equality_touch_and_nonpositive_refs():
    ref = {"high": 2500.0, "low": 2000.0}
    # Day high exactly at the reference (and close exactly there) is a broke touch.
    events = detect_52w_touch(
        {"symbol": "AAA", "high": 2500.0, "low": 2100.0, "close": 2500.0}, ref, at(11, 0)
    )
    assert len(events) == 1
    assert events[0]["payload"]["broke"] is True and events[0]["severity"] == "high"
    # Mirror for the low reference.
    events = detect_52w_touch(
        {"symbol": "AAA", "high": 2400.0, "low": 2000.0, "close": 2000.0}, ref, at(11, 0)
    )
    assert len(events) == 1
    assert events[0]["payload"]["broke"] is True and events[0]["severity"] == "high"
    # Exact touch with no close: warning, not broke.
    events = detect_52w_touch(
        {"symbol": "AAA", "high": 2500.0, "low": 3000.0, "close": None}, ref, at(11, 0)
    )
    assert len(events) == 1 and events[0]["payload"]["broke"] is False
    assert events[0]["severity"] == "warning"
    # Non-positive references never fire, however extreme the day range.
    assert detect_52w_touch(
        {"symbol": "AAA", "high": 10.0, "low": 1.0, "close": 5.0},
        {"high": 0.0, "low": -5.0}, at(11, 0),
    ) == []


def test_index_move_baseline_tolerance_exact_boundary():
    # Baseline age <= 300s window + 90s tolerance is inclusive: a sample
    # exactly 390s old yields a delta; 391s yields none (no candidate).
    for age_sec, expected_count in ((390, 1), (391, 0)):
        state, _ = detect_index_move(None, index_row(0.0), at(10, 0))
        state, events = detect_index_move(
            state, index_row(0.5), at(10, 0) + timedelta(seconds=age_sec)
        )
        assert events == []
        assert state["candidate_count"] == expected_count


def test_pattern_breakout_exact_score_and_pct_gate():
    state = seed_pattern_state(pattern_hit("forming"))
    # Score = 0.45*0 + 0.25*80 + 0.20*100 (confirmed) + 0.10*100 (bullish) == 50,
    # and pct_to_trigger == 0: both breakout gates are inclusive (>=).
    hit = pattern_hit("confirmed", pct_to_trigger=0.0, confidence=80.0, range_pos=0.0)
    _state, events = detect_pattern_transitions(
        state, [hit], {"job_id": "job2", "total": 100, "done": 100}, at(10, 15)
    )
    assert len(events) == 1
    assert events[0]["event_type"] == "pattern_breakout"
    assert events[0]["payload"]["breakout_score"] == pytest.approx(50.0)
    assert events[0]["payload"]["pct_to_trigger"] == pytest.approx(0.0)
    assert events[0]["severity"] == "warning"  # below the 70 high tier


def test_sr_break_from_outside_near_origin():
    # Neutral-kind zone (either-direction break gate): band [97.902, 99.099],
    # beyond_up at 99.2475. A beyond tick whose prev class is outside_near
    # (not inside) still qualifies as break_from_inside.
    zone = dict(SR_ZONE_SUP, level_key="lvlZonePivot", kind="pivot", label="Pivot")
    state = seeded_sr(98.5, levels=[zone])  # seeded inside the band
    state, events = run_sr(state, [(99.2, sr_at(30))], [zone])
    assert events == []
    entry = state["levels"]["lvlZonePivot"]
    assert entry["last_class"] == "outside_near"
    state, events = run_sr(state, [(99.3, sr_at(60))], [zone])
    assert events == []  # first beyond tick: count 1 of 2
    entry = state["levels"]["lvlZonePivot"]
    assert entry["break_count"] == 1 and entry["break_from_inside"] is True
    state, events = run_sr(state, [(99.4, sr_at(90))], [zone])
    assert len(events) == 1
    assert events[0]["event_type"] == "sr_level_break"
    assert events[0]["direction"] == "bullish"
    assert events[0]["payload"]["side_crossed"] == "up"


def test_watch_sma_completed_duplicate_bar_time_last_wins():
    rule = _sma_completed_rule(period=3)
    state, _ = detect_watch_sma_completed(
        None, _sma_completed_bars([10, 10, 9]), rule, _sma_completed_at(9, 30)
    )
    assert state["side"] == "below"
    # The 09:30 bar arrives twice; the later close (8) replaces the earlier
    # (12). First-wins would cross above SMA3 and emit; last-wins must not.
    dup_t = _sma_completed_at(9, 30).isoformat()
    bars = _sma_completed_bars([10, 10, 9]) + [
        {"t": dup_t, "c": 12.0},
        {"t": dup_t, "c": 8.0},
    ]
    state, events = detect_watch_sma_completed(state, bars, rule, _sma_completed_at(9, 35))
    assert events == []
    assert state["last_close"] == 8.0
    assert state["sma3"] == pytest.approx(9.0)  # (10 + 9 + 8) / 3, deduped
    assert state["side"] == "below"
    # The next completed bar crosses from the deduped state and emits once.
    state, events = detect_watch_sma_completed(
        state, bars + [{"t": _sma_completed_at(9, 35).isoformat(), "c": 15.0}],
        rule, _sma_completed_at(9, 40),
    )
    assert len(events) == 1 and events[0]["direction"] == "bullish"
    assert events[0]["dedupe_key"] == "smacross:RELIANCE:5m:bullish:1"

def test_pattern_trigger_cross_prev_side_through_exact_level():
    # below -> equal (held below) -> above emits when side is threaded.
    assert detect_pattern_trigger_cross(2490.0, 2500.0, 2500.0, "bullish") == (False, "below")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side="below"
    ) == (True, "above")
    # above -> equal (held above) -> below emits for bearish.
    assert detect_pattern_trigger_cross(2510.0, 2500.0, 2500.0, "bearish") == (False, "above")
    assert detect_pattern_trigger_cross(
        2500.0, 2490.0, 2500.0, "bearish", prev_side="above"
    ) == (True, "below")
    # No established side at equality: seeding semantics unchanged.
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side=None
    ) == (False, "above")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", prev_side="inside"
    ) == (False, "above")
    # Equal -> equal holds the threaded established side.
    assert detect_pattern_trigger_cross(
        2500.0, 2500.0, 2500.0, "bullish", prev_side="below"
    ) == (False, "below")
    # Threaded side does not invent a wrong-direction cross.
    assert detect_pattern_trigger_cross(
        2500.0, 2490.0, 2500.0, "bullish", prev_side="above"
    ) == (False, "below")
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bearish", prev_side="below"
    ) == (False, "above")
    # already_emitted still blocks a threaded-side cross.
    assert detect_pattern_trigger_cross(
        2500.0, 2510.0, 2500.0, "bullish", already_emitted=True, prev_side="below"
    ) == (False, "above")




# --------------------------------------------------------------------------- #
# Index constituent move (per-user index alert kind; 5-min change)
# --------------------------------------------------------------------------- #
def constituent_rule(**overrides):
    rule = {
        "id": "mv-1",
        "alert_id": "mv-1",
        "index": "NIFTY",
        "kind": "constituent_move",
        "threshold_pct": 0.5,
        "direction": "any",
        "window_min": 5,
        "cooldown_sec": 900,
        "enabled": True,
    }
    rule.update(overrides)
    return rule


def constituent_row(change_5m, symbol="RELIANCE"):
    return {"symbol": symbol, "change_5m": change_5m}


def test_constituent_move_threshold_edge_and_direction():
    # Exactly at threshold emits (>=); one basis point below does not.
    _, at_edge = detect_constituent_move(
        None, constituent_row(0.5), constituent_rule(), w_at(0)
    )
    assert len(at_edge) == 1
    _, below = detect_constituent_move(
        None, constituent_row(0.499), constituent_rule(), w_at(0)
    )
    assert below == []
    _, down = detect_constituent_move(
        None, constituent_row(-0.6), constituent_rule(direction="down"), w_at(0)
    )
    assert len(down) == 1 and down[0]["direction"] == "bearish"
    _, wrong_side = detect_constituent_move(
        None, constituent_row(-0.6), constituent_rule(direction="up"), w_at(0)
    )
    assert wrong_side == []
    _, any_down = detect_constituent_move(
        None, constituent_row(-0.6), constituent_rule(direction="any"), w_at(0)
    )
    assert len(any_down) == 1
    # above/below fold onto up/down for this kind.
    _, alias = detect_constituent_move(
        None, constituent_row(0.6), constituent_rule(direction="above"), w_at(0)
    )
    assert len(alias) == 1


def test_constituent_move_missing_change_never_emits_or_advances():
    prev = {"side": "bullish", "last_emit_at_epoch": 1.0}
    state, found = detect_constituent_move(
        prev, constituent_row(None), constituent_rule(), w_at(0)
    )
    assert found == []
    assert state == prev


def test_constituent_move_cooldown_bucket_and_retreat_rearm():
    rule = constituent_rule(cooldown_sec=900)
    state, first = detect_constituent_move(None, constituent_row(0.8), rule, w_at(0))
    assert len(first) == 1
    bucket = first[0]["payload"]["bucket"]
    assert first[0]["dedupe_key"] == f"indexconst:mv-1:RELIANCE:{bucket}"
    # Same 5-min bucket: hard backstop, even while still above threshold.
    state, same = detect_constituent_move(state, constituent_row(0.9), rule, w_at(60))
    assert same == []
    # New bucket but still above and no retreat tick: side/cooldown hold it.
    state, no_retreat = detect_constituent_move(
        state, constituent_row(0.9), rule, w_at(360)
    )
    assert no_retreat == []
    # Retreat below the re-arm band, then a fresh crossing after cooldown.
    state, retreat = detect_constituent_move(
        state, constituent_row(0.1), rule, w_at(390)
    )
    assert retreat == [] and state["retreated"] is True
    state, rearm = detect_constituent_move(state, constituent_row(0.8), rule, w_at(960))
    assert len(rearm) == 1
    assert rearm[0]["payload"]["emit_count"] == 2


def test_constituent_move_direction_filter_and_param_guards():
    _, wrong_side = detect_constituent_move(
        None, constituent_row(0.6), constituent_rule(direction="down"), w_at(0)
    )
    assert wrong_side == []
    _, bad_window = detect_constituent_move(
        None, constituent_row(0.6), constituent_rule(window_min=15), w_at(0)
    )
    assert bad_window == []
    _, bad_threshold = detect_constituent_move(
        None, constituent_row(0.6), constituent_rule(threshold_pct=0), w_at(0)
    )
    assert bad_threshold == []
