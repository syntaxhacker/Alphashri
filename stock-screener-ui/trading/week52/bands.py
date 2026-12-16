"""Rolling 52W band-conversion panel: pure computation, no I/O.

Research-frozen definitions (C5 proximity bands, C6 regimes, C8 parity,
C9 downside confirmed the fall10 basis -- no schema change needed):

- Prior high ``H*_T`` = max intraday high over the 252 sessions strictly
  before ``T``; ``dist_T = (H*_T - close_T) / H*_T * 100``. Stock-days that
  close above ``H*_T`` (``dist < 0``, already tipped) are excluded.
- Eligibility per stock-day: >= 260 prior bars and >= 20 future bars in the
  symbol's own series.
- Outcomes over ``T+1..T+20``: touch = any ``high > H*_T``; close-through =
  any ``close > H*_T``; fall10 = any ``close <= 0.90 * close_T`` (close
  basis, from ``close_T``). Median days-to-touch is over converters only.
- Panel window: trailing 252 outcome-complete sessions. The outcome-complete
  end ``T_end`` is the shared (NIFTY) calendar session 20 sessions before the
  last calendar session, so labels are irreducibly ~20 sessions behind the
  cache by construction -- both dates ship in the payload.
- Screens: a symbol with any single-day ``|log close return| > 0.40`` is
  dropped whole (corporate-action break); a symbol whose last session is
  more than 5 sessions behind the modal last session is dropped as stale;
  non-positive/non-finite bars are dropped row-wise first and a symbol with
  > 1% invalid rows is dropped.
- Crash tier (C6): a session is crash-flagged when NIFTY ``ret20`` is at or
  below the trailing-window 20th-percentile cut, or ``ret60 <= -7%``. Fall10
  splits for the 0-10% bands use all available flagged stock-days.
- Publish gates: a band publishes iff ``n >= 500`` stock-days and
  ``symbols >= 30``; gated bands stay in the payload with
  ``published: False`` and a ``reason`` -- rates are never fabricated.

This module is pure (stdlib only, no clock, no filesystem) like ``math.py``;
the I/O shell lives in ``scripts/compute_band_labels.py``.
"""

from __future__ import annotations

import math
import statistics
from collections import Counter, deque
from dataclasses import dataclass, field
from typing import Iterator, Mapping, Optional, Sequence

__all__ = [
    "BANDS",
    "CRASH_BAND_IDS",
    "BandConfig",
    "clean_bars",
    "has_corporate_action_break",
    "screen_universe",
    "index_returns",
    "rolling_quantile_cut",
    "crash_flags_by_date",
    "iter_stock_day_rows",
    "build_panel_payload",
]

#: Conversion bands in percent-below-prior-high. The >35% tail is deliberately
#: absent: its C5 base rate (~0.16%) is arithmetic on noise.
BANDS = (
    ("0-2", 0.0, 2.0),
    ("2-5", 2.0, 5.0),
    ("5-10", 5.0, 10.0),
    ("10-20", 10.0, 20.0),
    ("20-35", 20.0, 35.0),
)

#: Bands carrying a crash-tier fall10 split (the near-high zone).
CRASH_BAND_IDS = ("0-2", "2-5", "5-10")

SCHEMA_VERSION = 1
BASIS = "prior252_strictly_before_close"


@dataclass(frozen=True)
class BandConfig:
    """Panel parameters. Production values are the C5/C6 frozen definitions;
    tests override the window/gate fields with small hand-computed fixtures."""

    prior_window: int = 252
    min_prior_bars: int = 260
    horizon: int = 20
    panel_window_sessions: int = 252
    min_window_sessions: int = 126
    min_universe_symbols: int = 100
    min_publish_n: int = 500
    min_publish_symbols: int = 30
    thin_n: int = 1000
    ca_log_return_max: float = 0.40
    stale_sessions: int = 5
    max_invalid_fraction: float = 0.01
    crash_short_sessions: int = 20
    crash_long_sessions: int = 60
    crash_long_threshold_pct: float = -7.0
    crash_quantile: float = 0.20
    crash_min_n: int = 500


def _band_for(dist_pct: float) -> Optional[tuple[str, float, float]]:
    for band_id, lo, hi in BANDS:
        if lo <= dist_pct < hi:
            return (band_id, lo, hi)
    return None


def clean_bars(
    dates: Sequence[str],
    highs: Sequence[float],
    closes: Sequence[float],
) -> tuple[list[str], list[float], list[float], int]:
    """Sort by session date, dedupe (keep last), drop invalid bars row-wise.

    A bar is invalid when its date is unusable or high/close is
    non-finite or non-positive. Returns (dates, highs, closes, dropped).
    """
    cleaned: dict[str, tuple[float, float]] = {}
    dropped = 0
    for raw_date, high, close in zip(dates, highs, closes):
        day = str(raw_date or "")[:10]
        try:
            high_f = float(high)
            close_f = float(close)
        except (TypeError, ValueError):
            dropped += 1
            continue
        if len(day) != 10 or not (
            math.isfinite(high_f) and math.isfinite(close_f)
        ) or high_f <= 0 or close_f <= 0:
            dropped += 1
            continue
        if day in cleaned:
            dropped += 1
        cleaned[day] = (high_f, close_f)
    ordered = sorted(cleaned.items())
    return (
        [day for day, _ in ordered],
        [values[0] for _, values in ordered],
        [values[1] for _, values in ordered],
        dropped,
    )


def has_corporate_action_break(closes: Sequence[float], threshold: float = 0.40) -> bool:
    """True when any single-day |log close-to-close return| exceeds the cap."""
    for prev, curr in zip(closes, closes[1:]):
        if prev > 0 and curr > 0 and abs(math.log(curr / prev)) > threshold:
            return True
    return False


def _modal_last_session(series_by_symbol: Mapping[str, Sequence[str]]) -> Optional[str]:
    lasts = Counter(
        dates[-1] for dates in series_by_symbol.values() if dates
    )
    if not lasts:
        return None
    # Most frequent last session; ties break to the latest date (deterministic).
    top = max(lasts.values())
    return max(day for day, count in lasts.items() if count == top)


def screen_universe(
    series_by_symbol: Mapping[str, tuple[Sequence[str], Sequence[float], Sequence[float]]],
    calendar: Sequence[str],
    config: BandConfig = BandConfig(),
) -> tuple[dict[str, tuple[list[str], list[float], list[float]]], dict]:
    """Clean bars and apply the CA-break / stale-file / invalid-row screens.

    ``series_by_symbol`` maps symbol -> (dates, highs, closes) raw rows;
    ``calendar`` is the shared trading calendar (index sessions) used for the
    stale threshold. Returns (kept series, exclusion counts for the payload).
    """
    counts = {
        "raw_files": len(series_by_symbol),
        "excluded_ca": 0,
        "excluded_stale": 0,
        "excluded_invalid": 0,
    }
    cleaned: dict[str, tuple[list[str], list[float], list[float]]] = {}
    for symbol, (dates, highs, closes) in series_by_symbol.items():
        c_dates, c_highs, c_closes, dropped = clean_bars(dates, highs, closes)
        total = max(len(dates), 1)
        if dropped / total > config.max_invalid_fraction:
            counts["excluded_invalid"] += 1
            continue
        if not c_dates:
            counts["excluded_invalid"] += 1
            continue
        cleaned[symbol] = (c_dates, c_highs, c_closes)

    modal_last = _modal_last_session({s: v[0] for s, v in cleaned.items()})
    stale_before: Optional[str] = None
    if modal_last is not None and calendar:
        ordered = list(calendar)
        if modal_last in ordered:
            idx = ordered.index(modal_last)
            stale_before = ordered[max(0, idx - config.stale_sessions)]
        else:
            # Modal date off-calendar: fall back to the latest calendar date
            # strictly before it, then step back stale_sessions.
            before = [d for d in ordered if d < modal_last]
            if before:
                idx = ordered.index(before[-1])
                stale_before = ordered[max(0, idx - config.stale_sessions)]

    kept: dict[str, tuple[list[str], list[float], list[float]]] = {}
    for symbol, (dates, highs, closes) in cleaned.items():
        if has_corporate_action_break(closes, config.ca_log_return_max):
            counts["excluded_ca"] += 1
            continue
        if stale_before is not None and dates[-1] < stale_before:
            counts["excluded_stale"] += 1
            continue
        kept[symbol] = (dates, highs, closes)
    return kept, counts


def _returns_by_date(
    dates: Sequence[str], closes: Sequence[float], sessions: int
) -> dict[str, float]:
    out: dict[str, float] = {}
    for i in range(sessions, len(closes)):
        base = closes[i - sessions]
        if base > 0:
            out[dates[i]] = (closes[i] / base - 1.0) * 100.0
    return out


def index_returns(
    dates: Sequence[str],
    closes: Sequence[float],
    config: BandConfig = BandConfig(),
) -> tuple[dict[str, float], dict[str, float]]:
    """Per-session NIFTY ret20 / ret60 (percent) from index closes."""
    return (
        _returns_by_date(dates, closes, config.crash_short_sessions),
        _returns_by_date(dates, closes, config.crash_long_sessions),
    )


def rolling_quantile_cut(values: Sequence[float], quantile: float = 0.20) -> Optional[float]:
    """Linear-interpolation quantile (the ``numpy.quantile`` default method)."""
    ordered = sorted(values)
    if not ordered:
        return None
    if len(ordered) == 1:
        return ordered[0]
    pos = quantile * (len(ordered) - 1)
    lo = math.floor(pos)
    hi = min(lo + 1, len(ordered) - 1)
    frac = pos - lo
    return ordered[lo] + frac * (ordered[hi] - ordered[lo])


def crash_flags_by_date(
    index_dates: Sequence[str],
    index_closes: Sequence[float],
    window_dates: Sequence[str],
    config: BandConfig = BandConfig(),
) -> tuple[dict[str, bool], dict]:
    """Crash flag per index session plus the regime inputs for the payload.

    Flagged(T) := ret20_T <= Q1_cut (20th percentile of ret20 over the
    trailing-window sessions) OR ret60_T <= -7%.
    """
    ret_short, ret_long = index_returns(index_dates, index_closes, config)
    window_rets = [ret_short[d] for d in window_dates if d in ret_short]
    cut = rolling_quantile_cut(window_rets, config.crash_quantile)
    flags: dict[str, bool] = {}
    for day in index_dates:
        flagged = False
        if cut is not None and day in ret_short and ret_short[day] <= cut:
            flagged = True
        if day in ret_long and ret_long[day] <= config.crash_long_threshold_pct:
            flagged = True
        flags[day] = flagged

    regime: dict = {
        "available": bool(index_dates),
        "asOf": index_dates[-1] if index_dates else None,
        "crashNow": False,
        "ret20Pct": None,
        "ret60Pct": None,
        "ret20Q1CutoffPct": round(cut, 2) if cut is not None else None,
        "indexBelow200dma": None,
        "indexVs200dmaPct": None,
    }
    if index_dates:
        last = index_dates[-1]
        regime["crashNow"] = bool(flags.get(last, False))
        if last in ret_short:
            regime["ret20Pct"] = round(ret_short[last], 2)
        if last in ret_long:
            regime["ret60Pct"] = round(ret_long[last], 2)
    if len(index_closes) >= 200:
        sma200 = sum(index_closes[-200:]) / 200.0
        last_close = index_closes[-1]
        if sma200 > 0:
            regime["indexBelow200dma"] = last_close < sma200
            regime["indexVs200dmaPct"] = round((last_close / sma200 - 1.0) * 100.0, 2)
    return flags, regime


@dataclass
class _BandAccumulator:
    n: int = 0
    symbols: set = field(default_factory=set)
    touch: int = 0
    close_through: int = 0
    fall10: int = 0
    days_to_touch: list = field(default_factory=list)


def _prior_highs(highs: Sequence[float], config: BandConfig) -> list[Optional[float]]:
    """Rolling max over the prior window strictly before each bar (deque)."""
    window = config.prior_window
    out: list[Optional[float]] = [None] * len(highs)
    mono: deque[int] = deque()
    for i, high in enumerate(highs):
        # Window for bar i is [i-window, i-1]; drop the bar that expired.
        while mono and mono[0] < i - window:
            mono.popleft()
        if mono:
            out[i] = highs[mono[0]]
        while mono and highs[mono[-1]] <= high:
            mono.pop()
        mono.append(i)
    return out


def iter_stock_day_rows(
    symbol: str,
    dates: Sequence[str],
    highs: Sequence[float],
    closes: Sequence[float],
    crash_flags: Mapping[str, bool],
    config: BandConfig = BandConfig(),
) -> Iterator[dict]:
    """Yield one eligible stock-day row per T (>=260 prior, >=20 future bars,
    dist >= 0). Already-tipped days (close above the prior high) never yield.
    """
    prior_highs = _prior_highs(highs, config)
    horizon = config.horizon
    last_eligible = len(dates) - horizon - 1
    for i in range(config.min_prior_bars, last_eligible + 1):
        prior_high = prior_highs[i]
        if prior_high is None or prior_high <= 0:
            continue
        close_t = closes[i]
        dist = (prior_high - close_t) / prior_high * 100.0
        if dist < 0:
            continue
        band = _band_for(dist)
        if band is None:
            continue
        touch_day = None
        close_through_day = None
        fall_day = None
        fall_line = 0.90 * close_t
        for k in range(1, horizon + 1):
            j = i + k
            if touch_day is None and highs[j] > prior_high:
                touch_day = k
            if close_through_day is None and closes[j] > prior_high:
                close_through_day = k
            if fall_day is None and closes[j] <= fall_line:
                fall_day = k
            if touch_day is not None and close_through_day is not None and fall_day is not None:
                break
        yield {
            "symbol": symbol,
            "date": dates[i],
            "band_id": band[0],
            "dist_pct": dist,
            "touch": touch_day is not None,
            "close_through": close_through_day is not None,
            "fall10": fall_day is not None,
            "days_to_touch": touch_day,
            "crash": bool(crash_flags.get(dates[i], False)),
        }


def _pct(part: int, total: int) -> Optional[float]:
    if total <= 0:
        return None
    return round(part / total * 100.0, 1)


def _median_days(days: list) -> Optional[float]:
    if not days:
        return None
    median = statistics.median(days)
    return int(median) if float(median).is_integer() else float(median)


def _gated_band_entry(
    band_id: str,
    lo: float,
    hi: float,
    acc: _BandAccumulator,
    config: BandConfig,
    reason: str,
) -> dict:
    return {
        "id": band_id,
        "minPct": lo,
        "maxPct": hi,
        "published": False,
        "reason": reason,
        "thin": False,
        "n": acc.n,
        "symbols": len(acc.symbols),
        "touchPct": None,
        "closeThroughPct": None,
        "fall10Pct": None,
        "medianDaysToTouch": None,
    }


def build_panel_payload(
    series_by_symbol: Mapping[str, tuple[Sequence[str], Sequence[float], Sequence[float]]],
    index_dates: Sequence[str],
    index_closes: Sequence[float],
    *,
    config: BandConfig = BandConfig(),
    generated_at: Optional[str] = None,
) -> dict:
    """Build the full band-labels payload (artifact schema v1).

    ``series_by_symbol`` maps symbol -> (dates, highs, closes) raw rows and
    ``index_dates``/``index_closes`` is the NIFTY series defining the shared
    calendar. Pure: callers own file reading and the clock (``generated_at``).
    """
    calendar = list(index_dates)
    if not calendar and series_by_symbol:
        # No index file: fall back to the modal symbol calendar span is not
        # knowable purely, so use the union of symbol dates as the calendar.
        union = sorted({d for dates, _, _ in series_by_symbol.values() for d in dates})
        calendar = union

    kept, counts = screen_universe(series_by_symbol, calendar, config)

    as_of_cache: Optional[str] = None
    if calendar:
        as_of_cache = calendar[-1]
    elif kept:
        as_of_cache = _modal_last_session({s: v[0] for s, v in kept.items()})

    base: dict = {
        "schemaVersion": SCHEMA_VERSION,
        "available": False,
        "basis": BASIS,
        "generatedAt": generated_at,
        "asOfCache": as_of_cache,
        "asOfOutcomesComplete": None,
        "window": {"sessions": 0, "from": None, "to": None},
        "universe": {
            "source": "lb500-cache",
            "symbols": len(kept),
            "stockDays": 0,
            "rawFiles": counts["raw_files"],
            "excludedStale": counts["excluded_stale"],
            "excludedCa": counts["excluded_ca"],
            "excludedInvalid": counts["excluded_invalid"],
        },
        "bands": [
            _gated_band_entry(band_id, lo, hi, _BandAccumulator(), config, "insufficient_history")
            for band_id, lo, hi in BANDS
        ],
        "crashTier": {"available": False, "bands": {}, "near5": None},
        "regime": {"available": False},
    }

    if not calendar or not kept:
        base["reason"] = "no_cache" if not series_by_symbol else "insufficient_history"
        return base

    t_end_idx = len(calendar) - 1 - config.horizon
    if t_end_idx < 0:
        base["reason"] = "insufficient_history"
        return base
    window_start_idx = max(0, t_end_idx + 1 - config.panel_window_sessions)
    window_dates = calendar[window_start_idx : t_end_idx + 1]
    if (
        len(window_dates) < config.min_window_sessions
        or len(kept) < config.min_universe_symbols
    ):
        base["reason"] = "insufficient_history"
        base["asOfOutcomesComplete"] = calendar[t_end_idx]
        base["window"] = {
            "sessions": len(window_dates),
            "from": window_dates[0] if window_dates else None,
            "to": calendar[t_end_idx],
        }
        return base

    window_set = set(window_dates)
    crash_flags, regime = crash_flags_by_date(calendar, list(index_closes), window_dates, config)

    accumulators = {band_id: _BandAccumulator() for band_id, _, _ in BANDS}
    crash_acc = {band_id: [0, 0] for band_id in CRASH_BAND_IDS}  # band -> [n, fall10]
    crash_unknown_dates = 0
    stock_days = 0

    for symbol, (dates, highs, closes) in kept.items():
        for row in iter_stock_day_rows(symbol, dates, highs, closes, crash_flags, config):
            if row["crash"]:
                slot = crash_acc.get(row["band_id"])
                if slot is not None:
                    slot[0] += 1
                    if row["fall10"]:
                        slot[1] += 1
            elif row["date"] not in crash_flags:
                crash_unknown_dates += 1
            if row["date"] not in window_set:
                continue
            acc = accumulators[row["band_id"]]
            acc.n += 1
            acc.symbols.add(symbol)
            stock_days += 1
            if row["touch"]:
                acc.touch += 1
                if row["days_to_touch"] is not None:
                    acc.days_to_touch.append(row["days_to_touch"])
            if row["close_through"]:
                acc.close_through += 1
            if row["fall10"]:
                acc.fall10 += 1

    bands_payload = []
    for band_id, lo, hi in BANDS:
        acc = accumulators[band_id]
        entry: dict = {
            "id": band_id,
            "minPct": lo,
            "maxPct": hi,
            "n": acc.n,
            "symbols": len(acc.symbols),
            "thin": config.min_publish_n <= acc.n < config.thin_n,
        }
        if acc.n < config.min_publish_n:
            entry.update(published=False, reason="insufficient_n")
            entry.update(
                touchPct=None, closeThroughPct=None, fall10Pct=None, medianDaysToTouch=None
            )
        elif len(acc.symbols) < config.min_publish_symbols:
            entry.update(published=False, reason="insufficient_symbols")
            entry.update(
                touchPct=None, closeThroughPct=None, fall10Pct=None, medianDaysToTouch=None
            )
        else:
            entry.update(
                published=True,
                reason=None,
                touchPct=_pct(acc.touch, acc.n),
                closeThroughPct=_pct(acc.close_through, acc.n),
                fall10Pct=_pct(acc.fall10, acc.n),
                medianDaysToTouch=_median_days(acc.days_to_touch),
            )
        if band_id in CRASH_BAND_IDS:
            crash_n, crash_fall = crash_acc[band_id]
            if crash_n >= config.crash_min_n:
                entry["crashFall10Pct"] = _pct(crash_fall, crash_n)
                entry["crashFall10N"] = crash_n
                entry["crashPublished"] = True
            else:
                entry["crashFall10Pct"] = None
                entry["crashFall10N"] = crash_n
                entry["crashPublished"] = False
        bands_payload.append(entry)

    near5_n = sum(crash_acc[b][0] for b in ("0-2", "2-5"))
    near5_fall = sum(crash_acc[b][1] for b in ("0-2", "2-5"))
    crash_tier = {
        "available": bool(regime.get("available")),
        "basis": "all_available_flagged_stock_days",
        "q1CutoffPct": regime.get("ret20Q1CutoffPct"),
        "unknownDateStockDays": crash_unknown_dates,
        "bands": {
            band_id: {
                "fall10Pct": _pct(crash_acc[band_id][1], crash_acc[band_id][0])
                if crash_acc[band_id][0] >= config.crash_min_n
                else None,
                "n": crash_acc[band_id][0],
                "published": crash_acc[band_id][0] >= config.crash_min_n,
            }
            for band_id in CRASH_BAND_IDS
        },
        "near5": {
            "fall10Pct": _pct(near5_fall, near5_n) if near5_n >= config.crash_min_n else None,
            "n": near5_n,
            "published": near5_n >= config.crash_min_n,
        },
    }

    base.update(
        available=True,
        reason=None,
        asOfOutcomesComplete=calendar[t_end_idx],
        window={
            "sessions": len(window_dates),
            "from": window_dates[0],
            "to": calendar[t_end_idx],
        },
        bands=bands_payload,
        crashTier=crash_tier,
        regime=regime,
    )
    base["universe"]["stockDays"] = stock_days
    return base
