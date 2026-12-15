"""Multi-day, no-lookahead replay of a resolved option structure.

This is the swing-hold sibling of :mod:`options_paper.structure_engine`: there
is no EOD exit and no stop/target, because the position is meant to survive to
expiry. The honesty contract is the same:

* the signal bar is the first provider bar at/after ``entry_ts``; the fill is
  the **next** bar, and nothing on the signal bar can set the entry premium.
  A leg may carry its own ``entry_time``: it then gets its own signal/fill pair
  and contributes nothing (P&L *and* costs) until that fill;
* every mark is for the held ``(strike, opt)`` — never the drifting ATM;
* a leg without a print carries its last known premium and ``priced`` is
  cleared, so gaps are visible instead of papered over;
* weekends and holidays are absent from the bar grid, never interpolated;
* costs come from :mod:`options_paper.costs`, payoff from
  :mod:`options_paper.structures`; neither formula is restated here;
* an IST-aware timestamp is used throughout;
* every frame carries an ``active`` map (same keys as ``marks``) so a staggered
  leg's join bar is visible to the UI.

Anything that would require invented data produces a ``skipped`` reason on the
result instead of raising.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from statistics import median
from typing import Optional, Sequence

import config

from . import structures
from .costs import COSTS_VERSION, option_entry_cost
from .replay_data import MAX_WINDOW, _CANDLE_INTERVAL_MIN, ChainProvider, _bucket_bars

IST = config.IST

# Leg-candle bucket for spans of at most a day: at the multi-day 5-minute
# bucket a same-day position fetched minutes after entry has only a handful
# of bars and its mini-chart reads as empty; 1-minute buckets of the same
# real prints stay honest (snapshot marks bucket to flat-ish 1m bars).
_INTRADAY_CANDLE_INTERVAL_MIN = 1
_INTRADAY_CANDLE_SPAN = timedelta(days=1)


def _candle_interval_min(fill_at: datetime, end: datetime) -> int:
    """1-minute buckets for a fill-to-end span of ≤1 day, else the 5-minute bucket."""
    if end - fill_at <= _INTRADAY_CANDLE_SPAN:
        return _INTRADAY_CANDLE_INTERVAL_MIN
    return _CANDLE_INTERVAL_MIN


def _r2(value: float) -> float:
    out = round(float(value), 2)
    return 0.0 if out == 0 else out


def _r2_or_none(value) -> Optional[float]:
    """``None`` stays ``None`` (unbounded payoff side); anything else rounds."""
    return None if value is None else _r2(float(value))


_ENTRY_COST_KEYS = (
    "brokerage", "txn", "sebi", "ipft", "gst", "stamp", "stt", "total",
)


def _entry_cost_breakdown(breakdown) -> dict:
    """Money-rounded entry-cost breakdown in the frozen wire key order."""
    source = breakdown or {}
    return {key: _r2(source.get(key, 0.0) or 0.0) for key in _ENTRY_COST_KEYS}


def _candle_payload(candle: dict) -> dict:
    """JSON-safe ``{t, o, h, l, c}`` leg candle; the bucket start is the bar open."""
    return {
        "t": candle["t"].isoformat() if hasattr(candle.get("t"), "isoformat") else candle.get("t"),
        "o": float(candle.get("o") or 0.0),
        "h": float(candle.get("h") or 0.0),
        "l": float(candle.get("l") or 0.0),
        "c": float(candle.get("c") or 0.0),
    }


def _as_ist(ts: datetime) -> datetime:
    if ts.tzinfo is None:
        return ts.replace(tzinfo=IST)
    return ts.astimezone(IST)


def _leg_key(leg) -> str:
    """Base identity used in refusal messages: ``STRIKE-OPT``."""
    return (f"{float(getattr(leg, 'strike', 0.0) or 0.0):g}-"
            f"{str(getattr(leg, 'opt', '') or '').upper()}")


def _frame_keys(legs) -> list[str]:
    """Unique ``marks``/``active`` keys, one per leg, in leg order.

    Two legs of the same contract (a same-strike backspread, or a staggered
    buy/sell of the same strike) used to overwrite each other in the maps: the
    second leg's mark and join flag silently replaced the first's. Unique legs
    keep the historical ``STRIKE-OPT`` key; only colliding pairs get a suffix.
    """
    base = [_leg_key(leg) for leg in legs]
    counts = Counter(base)
    keys = []
    for index, (leg, key) in enumerate(zip(legs, base)):
        if counts[key] == 1:
            keys.append(key)
            continue
        action = str(getattr(leg, "action", "") or "LEG").upper()
        keys.append(f"{key}-{action}-{index}")
    return keys


def _leg_entry_time(leg, entry: datetime) -> datetime:
    """A leg's own entry time, falling back to the shared ``entry_ts``."""
    raw = getattr(leg, "entry_time", None)
    return entry if raw is None else _as_ist(raw)


def _skipped_code_for(reason: Optional[str]) -> Optional[str]:
    """Stable snake_case code for a human ``skipped`` reason (text unchanged)."""
    if not reason:
        return None
    text = str(reason)
    for prefix, code in (
        ("no legs", "no_legs"),
        ("mixed expiries", "mixed_expiries"),
        ("provider unavailable", "provider_unavailable"),
        ("replay unavailable", "provider_unavailable"),
        ("no chain snapshot", "no_chain_snapshot"),
        ("no fill bar", "no_fill_bar"),
        ("leg unpriced at entry", "leg_unpriced_at_entry"),
        ("no marks after entry", "no_marks_after_entry"),
    ):
        if text.startswith(prefix):
            return code
    return None


def _market_state(last: datetime) -> str:
    # Session-clock label from frame timestamps only (weekday + 09:15-15:30
    # IST). It deliberately does not consult the holiday calendar in
    # ``trading.utils.is_market_open``: importing that into this pure engine
    # would add a DB-backed cache read to a deterministic replay, and a
    # holiday weekday inside session hours therefore reads "open" here.
    t = _as_ist(last)
    if t.weekday() >= 5:
        return "weekend"
    tod = (t.hour, t.minute, t.second, t.microsecond)
    if tod < (9, 15, 0, 0):
        return "before-hours"
    if tod > (15, 30, 0, 0):
        return "after-hours"
    return "open"


def _is_session_day(day) -> bool:
    """Weekday and not an exchange holiday (calendar via trading.utils
    when it answers; the engine stays deterministic if it cannot)."""
    if day.weekday() >= 5:
        return False
    try:
        from trading.utils import is_trading_holiday

        stamp = datetime(day.year, day.month, day.day, 12, 0, tzinfo=IST)
        return not is_trading_holiday(stamp)
    except Exception:
        return True


def _coverage(frame_times, gap_list, source, unfilled_legs=None) -> dict:
    """Coverage truth fields derived only from the emitted frame grid."""
    times = sorted(_as_ist(t) for t in frame_times or [])
    gaps = list(gap_list or [])
    unfilled = list(unfilled_legs or [])
    if not times:
        return {
            "frames": 0, "first": None, "last": None, "gaps": len(gaps),
            "gapList": gaps[:50], "expectedFrames": None, "cadenceSec": None,
            "distinctDays": 0, "marketState": None, "source": source or "",
            "spanDays": 0, "perDay": {}, "unfilledLegs": unfilled,
        }
    deltas = [(b - a).total_seconds() for a, b in zip(times, times[1:])]
    cadence_raw = float(median(deltas)) if deltas else None
    cadence_sec = int(round(cadence_raw)) if cadence_raw is not None else None
    distinct_days = sorted({t.date() for t in times})
    expected = None
    if len(times) >= 3 and cadence_raw is not None and cadence_raw <= 90:
        first, last = times[0], times[-1]
        total = 0
        for day in distinct_days:
            session_start = datetime(day.year, day.month, day.day, 9, 15, tzinfo=IST)
            session_end = datetime(day.year, day.month, day.day, 15, 30, tzinfo=IST)
            lo, hi = max(first, session_start), min(last, session_end)
            if hi >= lo:
                total += int((hi - lo).total_seconds() // 60) + 1
        expected = total
    # Honest per-day coverage: expected session minutes inside the span
    # each present day actually covers; missing minutes are gaps even
    # though no unpriced frame was emitted for them.
    per_day: dict[str, dict] = {}
    for day in distinct_days:
        day_times = [t for t in times if t.date() == day]
        day_expected = 0
        if day_times and _is_session_day(day):
            session_start = datetime(day.year, day.month, day.day, 9, 15, tzinfo=IST)
            session_end = datetime(day.year, day.month, day.day, 15, 30, tzinfo=IST)
            lo, hi = max(day_times[0], session_start), min(day_times[-1], session_end)
            if hi >= lo:
                day_expected = int((hi - lo).total_seconds() // 60) + 1
        per_day[day.isoformat()] = {
            "frames": len(day_times),
            "expected": day_expected,
            "gaps": max(day_expected - len(day_times), 0),
        }
    return {
        "frames": len(times),
        "first": times[0].isoformat(),
        "last": times[-1].isoformat(),
        "gaps": len(gaps),
        "gapList": gaps[:50],
        "expectedFrames": expected,
        "cadenceSec": cadence_sec,
        "distinctDays": len(distinct_days),
        "marketState": _market_state(times[-1]),
        "source": source or "",
        "spanDays": len(distinct_days),
        "perDay": per_day,
        "unfilledLegs": unfilled,
    }


@dataclass
class ReplayResult:
    """Frames, summary, payoff and coverage for one replayed structure."""

    underlying: str = ""
    expiry: str = ""
    entry_time: Optional[datetime] = None
    fill_time: Optional[datetime] = None
    # Bound actually replayed to: build_replay clamps a requested end past
    # the last recorded frame to that frame. Deliberately not in as_dict —
    # the wire shape is unchanged; the service derives closedAt/endTs from it.
    effective_end: Optional[datetime] = None
    legs: list[dict] = field(default_factory=list)
    frames: list[dict] = field(default_factory=list)
    path: list[dict] = field(default_factory=list)
    net_debit: float = 0.0
    # ``None`` = unbounded on that side (analytic payoff, lane B4); the wire
    # shape carries both the null value and an explicit unbounded flag.
    max_profit: Optional[float] = 0.0
    max_loss: Optional[float] = 0.0
    breakevens: list = field(default_factory=list)
    costs_total: float = 0.0
    costs_version: str = COSTS_VERSION
    realized: float = 0.0
    unrealized: float = 0.0
    total: float = 0.0
    coverage: dict = field(default_factory=dict)
    payoff: dict = field(default_factory=lambda: {"spots": [], "expiry": []})
    leg_candles: dict = field(default_factory=dict)
    skipped: Optional[str] = None
    skipped_code: Optional[str] = None
    source: str = ""

    def as_dict(self) -> dict:
        """CamelCase, JSON-safe payload; mirrors ``StrategyResult.as_dict``."""
        peak = 0.0
        drawdown = 0.0
        for point in self.path:
            pnl = float(point["pnl"])
            peak = max(peak, pnl)
            drawdown = max(drawdown, peak - pnl)
        return {
            "underlying": self.underlying,
            "expiry": self.expiry,
            "entryTime": self.entry_time.isoformat() if self.entry_time else None,
            "fillTime": self.fill_time.isoformat() if self.fill_time else None,
            "legs": self.legs,
            "frames": self.frames,
            "legCandles": self.leg_candles,
            "path": self.path,
            "netDebit": _r2(self.net_debit),
            "maxProfit": _r2_or_none(self.max_profit),
            "maxLoss": _r2_or_none(self.max_loss),
            "maxProfitUnbounded": self.max_profit is None,
            "maxLossUnbounded": self.max_loss is None,
            "breakevens": self.breakevens,
            "costsTotal": _r2(self.costs_total),
            "realized": _r2(self.realized),
            "unrealized": _r2(self.unrealized),
            "total": _r2(self.total),
            "coverage": self.coverage,
            "summary": {
                "realized": _r2(self.realized),
                "unrealized": _r2(self.unrealized),
                "total": _r2(self.total),
                "maxDrawdown": _r2(drawdown),
                "costsTotal": _r2(self.costs_total),
                "entryCosts": _r2(self.costs_total),
                "costsVersion": self.costs_version or COSTS_VERSION,
                "coverage": self.coverage,
            },
            "stats": {"maxDrawdown": _r2(drawdown), "frames": len(self.frames)},
            "payoff": self.payoff,
            "skipped": self.skipped,
            "skippedCode": self.skipped_code or _skipped_code_for(self.skipped),
            "source": self.source,
        }


def _shell(legs, underlying, expiry, entry_ts, skipped, source="",
           skipped_code=None) -> ReplayResult:
    """A refused replay still returns a well-shaped result."""
    shell_legs = list(legs or [])
    shell_keys = _frame_keys(shell_legs)
    return ReplayResult(
        underlying=underlying, expiry=expiry, entry_time=entry_ts,
        legs=[{"key": shell_keys[i], "action": getattr(l, "action", ""),
               "opt": getattr(l, "opt", ""),
               "strike": _r2(getattr(l, "strike", 0.0)),
               "lots": getattr(l, "lots", 0), "qty": getattr(l, "qty", 0),
               "entryPremium": 0.0, "entryCosts": 0.0,
               "entryCostBreakdown": _entry_cost_breakdown(None),
               "costsVersion": COSTS_VERSION}
              for i, l in enumerate(shell_legs)],
        coverage=_coverage([], [], source),
        skipped=skipped,
        skipped_code=skipped_code or _skipped_code_for(skipped),
        source=source,
    )


def _infer_meta(legs, underlying, expiry):
    exps = {str(getattr(l, "expiry")) for l in legs if getattr(l, "expiry", None)}
    unds = {str(getattr(l, "underlying")).upper()
            for l in legs if getattr(l, "underlying", None)}
    if underlying:
        unds.add(str(underlying).upper())
    if expiry:
        exps.add(str(expiry))
    return ((next(iter(unds)) if len(unds) == 1 else ""),
            (next(iter(exps)) if len(exps) == 1 else ""), exps)


def _series_map(provider: ChainProvider, underlying: str, expiry: str,
                legs, from_ts: datetime, to_ts: datetime):
    """Per-leg minute-collapsed series plus per-timestamp winning sources.

    Providers that record ``last_series_sources`` (the real snapshot/file/
    upstox tiers and the composite merge) attribute each observation;
    anything else leaves the source ``None`` rather than inventing one.
    """
    out = []
    sources = []
    for leg in legs:
        rows = provider.premium_series(underlying, expiry, float(leg.strike),
                                       str(leg.opt).upper(), from_ts, to_ts)
        by_ts = {}
        for ts, premium, priced in rows or []:
            by_ts[_as_ist(ts).replace(second=0, microsecond=0)] = (
                float(premium) if premium is not None else 0.0, bool(priced))
        out.append(by_ts)
        recorded = getattr(provider, "last_series_sources", None)
        recorded = recorded if isinstance(recorded, dict) else {}
        sources.append({
            _as_ist(ts).replace(second=0, microsecond=0): str(src or "") or None
            for ts, src in recorded.items()
        })
    return out, sources


def _spot_at(provider: ChainProvider, underlying: str, expiry: str,
             ts: datetime, cache: dict, carry: list,
             carry_obs: list | None = None) -> tuple[float, Optional[datetime]]:
    """Carried spot plus the observation time that produced it.

    ``carry_obs`` (when supplied) holds the last usable quote's ``t``; a
    carried spot keeps its older observed-at, and a provider that cannot
    supply a quote at/before ``ts`` leaves it ``None`` rather than inventing
    one. The return value is always ``(spot, observed_at)`` now — callers
    that only want the (unchanged) carried spot read the first element.

    Providers may expose a spot-only ``spot_at`` (``(spot|None, t)`` for the
    latest observation, or ``None`` when there is none): reading the spot
    must not materialise a whole ladder dict per frame. Providers without
    one fall back to ``chain_at`` exactly as before.
    """
    key = ts.replace(second=0, microsecond=0)
    if key not in cache:
        spot_val = None
        obs = None
        handled = False
        spot_fn = getattr(provider, "spot_at", None)
        if callable(spot_fn):
            try:
                result = spot_fn(underlying, expiry, ts)
            except NotImplementedError:
                result = None
            else:
                handled = True
                if result is not None:
                    raw_spot, raw_t = result
                    if raw_spot is not None and raw_spot > 0:
                        spot_val = float(raw_spot)
                    if spot_val is not None and raw_t is not None:
                        try:
                            quote_t = _as_ist(raw_t)
                        except Exception:
                            quote_t = None
                        if quote_t is not None and quote_t <= _as_ist(ts):
                            obs = quote_t
        if not handled:
            try:
                quote = provider.chain_at(underlying, expiry, ts)
            except NotImplementedError:
                quote = None
            spot_val = (float(quote.spot) if quote is not None
                        and quote.spot and quote.spot > 0 else None)
            if spot_val is not None:
                raw_t = getattr(quote, "t", None)
                if raw_t is not None:
                    try:
                        quote_t = _as_ist(raw_t)
                    except Exception:
                        quote_t = None
                    if quote_t is not None and quote_t <= _as_ist(ts):
                        obs = quote_t
        cache[key] = (spot_val, obs)
    spot, obs = cache[key]
    if spot is not None:
        carry[0] = spot
        if carry_obs is not None:
            carry_obs[0] = obs
    if carry_obs is not None:
        return carry[0], carry_obs[0]
    return carry[0], obs if spot is not None else None


def _bar_time(bar) -> Optional[datetime]:
    raw = bar.get("t") if isinstance(bar, dict) else (
        bar[0] if isinstance(bar, (list, tuple)) and bar else None)
    return _as_ist(raw) if isinstance(raw, datetime) else None


def _leg_meta(legs) -> list[tuple[Optional[float], str]]:
    """``(strike, opt)`` per leg; a non-numeric strike can never match a row."""
    meta = []
    for leg in legs:
        try:
            strike = float(getattr(leg, "strike", 0.0) or 0.0)
        except (TypeError, ValueError):
            strike = None
        meta.append((strike, str(getattr(leg, "opt", "") or "").upper()))
    return meta


def _walk_recorded_days(entries_for_day, leg_count: int, earliest: datetime,
                        end: datetime) -> tuple[Optional[datetime], bool, set]:
    """(last frame in ``[earliest, end]``, frame past ``end`` that day, legs seen).

    ``entries_for_day(day)`` yields ``(ts, leg_indexes)`` for every recorded
    frame that day (leg indexes whose series would include that timestamp).
    Days are walked back from ``end`` until every leg has been seen, so the
    common post-close case (end hours past today's last frame) probes one
    day — the same cached day rows the series fetch is about to read. The
    floor mirrors the providers' own window clamp: frames older than
    ``end - MAX_WINDOW`` can never enter the grid, so looking for them
    would only cost queries. ``after`` is True only when the end day
    itself carries a frame past ``end`` (the bound is inside the recorded
    range); later days are not scanned.
    """
    floor_day = max(earliest.date(), (end - MAX_WINDOW).date())
    after = False
    bound: Optional[datetime] = None
    covered: set = set()
    day = end.date()
    while day >= floor_day and len(covered) < leg_count:
        entries = entries_for_day(day)
        if day == end.date():
            after = any(t > end for t, _idx in entries)
        within = [(t, idx) for t, idx in entries if earliest <= t <= end]
        if within and bound is None:
            # Walking back, the first day with a frame holds the maximum.
            bound = max(t for t, _idx in within)
        for _t, idx in within:
            covered.update(idx)
        day -= timedelta(days=1)
    return bound, after, covered


def _single_recorded_bounds(provider, underlying: str, expiry: str, leg_meta,
                            earliest: datetime, end: datetime
                            ) -> tuple[Optional[datetime], bool, set]:
    """Cheap recorded-frame bounds from one provider, never a series fetch.

    Probing through ``premium_series`` would trigger exactly the network
    fallthrough the clamp exists to avoid, so only already-loaded local
    state is read: snapshot day rows, cached chain-file rows, or an
    in-memory provider's own bars. Anything else (e.g. the Upstox
    adapter) reports no bound and no leg coverage.
    """
    try:
        day_rows = getattr(provider, "_day_rows", None)
        if callable(day_rows) and underlying and expiry:
            def snap_entries(day):
                entries = []
                for row in day_rows(underlying, expiry, day) or ():
                    raw = getattr(row, "ts", None)
                    if not isinstance(raw, datetime):
                        continue
                    try:
                        strike = float(row.strike)
                    except (TypeError, ValueError, AttributeError):
                        strike = None
                    side = str(getattr(row, "side", "") or "").upper()
                    idx = tuple(i for i, (want, opt) in enumerate(leg_meta)
                                if strike is not None and want is not None
                                and abs(strike - want) < 1e-6 and side == opt)
                    entries.append((_as_ist(raw), idx))
                return entries

            return _walk_recorded_days(snap_entries, len(leg_meta), earliest, end)
        read_rows = getattr(provider, "_read", None)
        if callable(read_rows) and underlying and expiry:
            ce_idx = int(getattr(provider, "CE_LTP", 1) or 1)
            pe_idx = int(getattr(provider, "PE_LTP", 4) or 4)

            def file_entries(day):
                entries = []
                for row in read_rows(underlying, day) or ():
                    if not isinstance(row, dict) or row.get("expiry") != expiry \
                            or not isinstance(row.get("t"), datetime):
                        continue
                    idx = set()
                    for entry in row.get("rows") or ():
                        if not isinstance(entry, (list, tuple)) or len(entry) < 2:
                            continue
                        try:
                            strike = float(entry[0])
                        except (TypeError, ValueError):
                            continue
                        for i, (want, opt) in enumerate(leg_meta):
                            want_idx = ce_idx if opt == "CE" else pe_idx
                            if want is not None and abs(strike - want) < 1e-6 \
                                    and len(entry) > want_idx:
                                idx.add(i)
                    entries.append((_as_ist(row["t"]), tuple(idx)))
                return entries

            return _walk_recorded_days(file_entries, len(leg_meta), earliest, end)
        bars = getattr(provider, "bars", None)
        if bars:
            stamps = [t for t in (_bar_time(bar) for bar in bars) if t is not None]
            within = [t for t in stamps if earliest <= t <= end]
            # An in-memory provider's series includes every bar's timestamp
            # for every leg, so any in-range bar covers all legs; any later
            # bar means the bound sits inside the recorded range.
            covered = set(range(len(leg_meta))) if within else set()
            return (max(within) if within else None,
                    any(t > end for t in stamps), covered)
    except Exception:
        return None, False, set()
    return None, False, set()


def _recorded_bounds(provider, underlying: str, expiry: str, leg_meta,
                     earliest: datetime, end: datetime
                     ) -> tuple[Optional[datetime], bool]:
    """Aggregate ``_single_recorded_bounds`` over a composite's sources.

    No bound is reported unless every leg has a local series frame: a leg
    without one is served by network fallthrough whose last frame is
    unknowable without fetching, and clamping to a local frame (e.g. a
    spot-only snapshot row) would truncate that leg's real history.
    """
    candidates = getattr(provider, "providers", None) or [provider]
    last: Optional[datetime] = None
    after = False
    covered: set = set()
    for candidate in candidates:
        found, has_after, seen = _single_recorded_bounds(
            candidate, underlying, expiry, leg_meta, earliest, end)
        after = after or has_after
        covered |= seen
        if found is not None and (last is None or found > last):
            last = found
    if len(covered) < len(leg_meta):
        return None, after
    return last, after


def build_replay(
    legs: Sequence[structures.ResolvedLeg],
    entry_ts: datetime,
    end_ts: datetime,
    provider: ChainProvider,
    lot_size: int,
    slippage_ticks: float = 0.0,
    costs: bool = True,
    *,
    underlying: str = "",
    expiry: str = "",
    use_booked_entry_premiums: bool = False,
) -> ReplayResult:
    """Precompute replay frames for a held structure, with staggered entries.

    ``underlying``/``expiry`` are optional because a :class:`ResolvedLeg` has no
    contract identity; when omitted they are inferred from ``leg.underlying`` /
    ``leg.expiry`` attributes on duck-typed legs. Passing two different leg
    expiries is refused instead of silently marking one contract's premiums
    against another's.

    A leg may carry an ``entry_time`` (IST-aware or naive). When it does, that
    leg's signal bar is the first grid bar at/after that time and its fill is
    the NEXT bar; it contributes no P&L and no entry cost before that fill.
    Legs without ``entry_time`` all use the shared ``entry_ts`` — the original
    single-entry behaviour, including its refusal reasons.

    ``use_booked_entry_premiums`` is for replaying a SAVED position: a leg
    carrying a stored ``entry_premium`` keeps that booked price (the price
    the position actually filled at, which may predate the tape's next
    session) instead of repricing to the fill-bar mark. Fill timing,
    marks and the charges model are unchanged — entry costs are computed
    from the booked premium. Preview/order pricing must leave it off so a
    preset premium can never bypass the real-print check.
    """
    entry = _as_ist(entry_ts)
    end = _as_ist(end_ts)
    legs = list(legs or [])
    und, exp, exps = _infer_meta(legs, underlying, expiry)
    source = getattr(provider, "source", "")

    if not legs:
        return _shell(legs, und, exp, entry, "no legs", source,
                      skipped_code="no_legs")
    if len(exps) > 1:
        return _shell(legs, und, exp, entry, "mixed expiries", source,
                      skipped_code="mixed_expiries")

    leg_entries = [_leg_entry_time(leg, entry) for leg in legs]
    # Only the presence of an explicit per-leg entry changes the refusal text;
    # callers that never set it keep the original, well-known reasons.
    leg_reasons = any(getattr(leg, "entry_time", None) is not None
                      for leg in legs)
    earliest = min(leg_entries)

    # Post-close guard, at the engine entry so every caller is protected
    # (position replay, order preview/place): a bound past the last recorded
    # frame — the frontend's now-clock hours after the close — must not be
    # carried into per-leg series/candle fetches, where each call past the
    # tape falls through Snapshot -> File -> the Upstox bridge. A bound
    # inside the recorded range (a frame exists after it on its day) and a
    # provider with no recorded frames at all keep the requested end.
    if end >= earliest:
        last_frame, has_after_end = _recorded_bounds(
            provider, und, exp, _leg_meta(legs), earliest, end)
        if last_frame is not None and not has_after_end and last_frame < end:
            end = last_frame

    try:
        series, series_sources = _series_map(
            provider, und, exp, legs, earliest, end)
    except (NotImplementedError, ConnectionError):
        return _shell(legs, und, exp, entry, "provider unavailable", source,
                      skipped_code="provider_unavailable")

    # The composite records which provider actually served premium_series;
    # that (not a static provider label) is the honest coverage source.
    _last_sources = getattr(provider, "last_sources", None)
    _served = (str(_last_sources.get("premium_series") or "")
               if isinstance(_last_sources, dict) else "")
    coverage_source = _served or str(source or "")

    grid = sorted({ts for s in series for ts in s})

    def _booked_px(leg) -> float:
        if not use_booked_entry_premiums:
            return 0.0
        try:
            return float(getattr(leg, "entry_premium", 0.0) or 0.0)
        except (TypeError, ValueError):
            return 0.0

    # Fill-gap bound: a leg whose first priced print after its signal bar
    # lands more than one distinct grid session-day later never fills in
    # this replay — it is reported unfilled (fillTime null, excluded from
    # gross/costs/payoff) instead of silently filling days later or
    # refusing the whole structure. Booked legs are exempt: they filled
    # at booking, whatever the tape does next.
    distinct_days = sorted({t.date() for t in grid})
    day_index = {day: idx for idx, day in enumerate(distinct_days)}
    signal_i: list[int] = []
    fill_i: list[int] = []
    fill_ok: list[bool] = []
    unfilled: list[tuple[int, str]] = []
    for i, entry_at in enumerate(leg_entries):
        si = next((idx for idx, t in enumerate(grid) if t >= entry_at), None)
        if si is None or si + 1 >= len(grid):
            signal_i.append(si if si is not None else len(grid))
            fill_i.append(len(grid))
            fill_ok.append(False)
            unfilled.append((i, "no_fill_bar"))
            continue
        if _booked_px(legs[i]) > 0:
            signal_i.append(si)
            fill_i.append(si + 1)
            fill_ok.append(True)
            continue
        cand = next(
            (j for j in range(si + 1, len(grid))
             if (raw := series[i].get(grid[j])) is not None
             and raw[1] and raw[0] > 0),
            None)
        if cand is not None and (
                day_index[grid[cand].date()]
                > day_index[grid[si].date()] + 1):
            signal_i.append(si)
            fill_i.append(len(grid))
            fill_ok.append(False)
            unfilled.append((i, "fill_gap_too_far"))
            continue
        if cand is None:
            signal_i.append(si)
            fill_i.append(len(grid))
            fill_ok.append(False)
            unfilled.append((i, "no_fill_bar"))
            continue
        signal_i.append(si)
        fill_i.append(si + 1)
        fill_ok.append(True)
    if not any(fill_ok):
        first_bad_i, first_bad_reason = unfilled[0]
        reason = ("no fill bar for leg " + _leg_key(legs[first_bad_i])
                  if leg_reasons and first_bad_reason == "no_fill_bar"
                  else "no fill bar")
        return _shell(legs, und, exp, entry, reason, source,
                      skipped_code="no_fill_bar")

    first = min(s for s in signal_i if s < len(grid))
    slip = max(float(slippage_ticks or 0.0), 0.0)

    # Each leg's premium comes from ITS OWN fill bar. A preset entry_premium is
    # never trusted to bypass the real-print check (backdated/live orders) —
    # except saved-position replay (``use_booked_entry_premiums``), where the
    # stored premium IS the fill the position booked and the tape's next
    # fill bar (possibly the next session) must not reprice it.
    entry_legs: list = []
    for i, leg in enumerate(legs):
        qty = int(leg.qty) if int(getattr(leg, "qty", 0) or 0) > 0 else (
            int(getattr(leg, "lots", 1) or 1) * max(int(lot_size or 0), 1))
        if not fill_ok[i]:
            entry_legs.append(replace(leg, entry_premium=0.0, qty=qty))
            continue
        booked_px = _booked_px(leg)
        if booked_px > 0:
            fill_px = booked_px
        else:
            raw = series[i].get(grid[fill_i[i]])
            if raw is None or not raw[1] or not raw[0] > 0:
                reason = ("leg unpriced at entry " + _leg_key(legs[i])
                          if leg_reasons else "leg unpriced at entry")
                return _shell(legs, und, exp, entry, reason, source,
                              skipped_code="leg_unpriced_at_entry")
            sign = structures.leg_sign(leg.action)
            fill_px = max(raw[0] + sign * slip, 0.0)
        entry_legs.append(replace(leg, entry_premium=fill_px, qty=qty))

    filled_legs = [leg for leg, ok in zip(entry_legs, fill_ok) if ok]
    net_debit = structures.net_entry_cost(filled_legs)

    # Per-leg OHLC candles bucketed in-memory from the already-fetched
    # premium series (``series[i]`` over the grid from this leg's fill) —
    # asking the provider again rescanned every source per leg. The series
    # is minute-collapsed, so a 1-minute bucket is that minute's priced
    # print and wider buckets aggregate the priced minute prints; unpriced
    # carries never open a bar. A provider whose series yields nothing for
    # a leg still gets its ``premium_candles`` asked, so a candles-only
    # source keeps working.
    leg_candles: dict[str, list[dict]] = {}
    candles_for = getattr(provider, "premium_candles", None)
    for i, leg in enumerate(entry_legs):
        if not fill_ok[i]:
            continue
        fill_at = grid[fill_i[i]]
        interval_min = _candle_interval_min(fill_at, end)
        bars = []
        leg_series = series[i]
        for j in range(fill_i[i], len(grid)):
            raw = leg_series.get(grid[j])
            if raw is not None and raw[1] and raw[0] > 0:
                bars.append((grid[j], float(raw[0]), float(raw[0]),
                             float(raw[0]), float(raw[0])))
        candles = _bucket_bars(bars, interval_min) if bars else []
        if not candles and candles_for is not None:
            try:
                candles = candles_for(
                    und, exp, float(leg.strike), str(leg.opt).upper(), fill_at, end,
                    interval_min=interval_min,
                ) or []
            except NotImplementedError:
                candles = []
        if not candles:
            continue
        leg_candles[_leg_key(leg)] = [_candle_payload(c) for c in candles]

    # Entry-side cost per leg, computed from that leg's own fill premium —
    # never from a later mark. Booked when the leg fills, not at frame zero.
    leg_cost_details: list[dict] = []
    for i, leg in enumerate(entry_legs):
        if costs and fill_ok[i]:
            detail = option_entry_cost(
                leg.entry_premium, leg.qty, is_short=(leg.action == "SELL"))
            leg_cost_details.append({
                "total": float(detail["costs"]),
                "entryCostBreakdown": _entry_cost_breakdown(
                    detail.get("breakdown")),
                "costsVersion": str(detail.get("costs_version")
                                    or COSTS_VERSION),
            })
        else:
            leg_cost_details.append({
                "total": 0.0,
                "entryCostBreakdown": _entry_cost_breakdown(None),
                "costsVersion": COSTS_VERSION,
            })
    leg_costs = [detail["total"] for detail in leg_cost_details]
    costs_total = sum(leg_costs)

    def leg_values_at(prices: list[float], j: int) -> list[tuple[float, float, float]]:
        """Per-leg ``(gross, entryCostsBooked, net)`` at grid index ``j``.

        The lookahead asymmetry is per leg: gross is strictly after the leg's
        own fill (``j > fill`` — the fill frame itself is flat) while its entry
        cost is booked at the fill frame (``j >= fill``).
        """
        values = []
        for i, leg in enumerate(entry_legs):
            gross = (structures.leg_sign(leg.action)
                     * (prices[i] - leg.entry_premium) * leg.qty
                     if j > fill_i[i] else 0.0)
            booked = leg_costs[i] if j >= fill_i[i] else 0.0
            values.append((gross, booked, gross - booked))
        return values

    # First pass: marks, join flags and last known premiums. A leg that has not
    # filled is excluded from ``priced`` so its own data gap cannot unprice a
    # frame the structure does not yet hold.
    marks_by_frame: list[dict] = []
    frame_keys = _frame_keys(entry_legs)
    last = [leg.entry_premium for leg in entry_legs]
    # Origin of each carried mark: the last priced merged observation at or
    # before the frame that updated ``last``. ``None`` until such an
    # observation has been seen in this loop (never invented, never future).
    last_obs: list[Optional[datetime]] = [None] * len(entry_legs)
    last_src: list[Optional[str]] = [None] * len(entry_legs)
    spot_cache: dict = {}
    spot_carry = [0.0]
    spot_carry_obs: list[Optional[datetime]] = [None]
    priced_after_fill = False
    for j in range(first, len(grid)):
        t = grid[j]
        spot, spot_obs = _spot_at(provider, und, exp, t, spot_cache,
                                  spot_carry, spot_carry_obs)
        marks, active, leg_priced, prices = {}, {}, [], []
        mark_obs: dict[str, Optional[str]] = {}
        mark_src: dict[str, Optional[str]] = {}
        for i, leg in enumerate(entry_legs):
            raw = series[i].get(t)
            if fill_ok[i] and raw is not None and raw[1] and raw[0] > 0:
                last[i] = raw[0]
                last_obs[i] = t
                last_src[i] = series_sources[i].get(t)
                leg_priced.append(True)
            else:
                leg_priced.append(False)
            key = frame_keys[i]
            marks[key] = _r2(last[i])
            mark_obs[key] = last_obs[i].isoformat() if last_obs[i] else None
            mark_src[key] = last_src[i] if fill_ok[i] else None
            active[key] = j >= fill_i[i]
            prices.append(last[i])
        active_flags = [j >= fi for fi in fill_i]
        priced = all(leg_priced[i] for i in range(len(entry_legs))
                     if active_flags[i])
        if priced and any(active_flags[i] and j > fill_i[i]
                          for i in range(len(entry_legs))):
            priced_after_fill = True
        marks_by_frame.append({
            "j": j, "t": t, "spot": spot, "marks": marks, "active": active,
            "prices": prices, "priced": priced,
            "spotObservedAt": spot_obs.isoformat() if spot_obs else None,
            "markObservedAt": mark_obs,
            "markSource": mark_src,
        })
    if not priced_after_fill:
        return _shell(legs, und, exp, entry, "no marks after entry", source,
                      skipped_code="no_marks_after_entry")

    frames, path, gap_list = [], [], []
    # Running drawdown of the (rounded) equity series, peak seeded at 0.0 —
    # the same convention ``as_dict`` uses for the summary figure.
    dd_peak = 0.0
    dd_running = 0.0
    for item in marks_by_frame:
        j = item["j"]
        values = leg_values_at(item["prices"], j)
        # Aggregates are sums of the raw per-leg values, rounded once here.
        gross = sum(value[0] for value in values)
        charges_booked = sum(value[1] for value in values)
        net = sum(value[2] for value in values)
        net_r = _r2(net)
        dd_peak = max(dd_peak, net_r)
        dd_running = max(dd_running, dd_peak - net_r)
        if not item["priced"] and any(item["active"].values()):
            gap_list.append(item["t"].isoformat())
        frames.append({
            "t": item["t"].isoformat(),
            "spot": _r2(item["spot"]),
            "marks": item["marks"],
            "active": item["active"],
            "priced": item["priced"],
            "spotObservedAt": item.get("spotObservedAt"),
            "markObservedAt": item.get("markObservedAt") or {},
            "markSource": item.get("markSource") or {},
            "grossPnl": _r2(gross),
            "chargesBooked": _r2(charges_booked),
            "netPnl": net_r,
            "netDebit": _r2(net_debit),
            "equity": net_r,
            "maxDrawdown": _r2(dd_running),
            "legs": {
                frame_keys[i]: {
                    "grossPnl": _r2(value[0]),
                    "entryCostsBooked": _r2(value[1]),
                    "netPnl": _r2(value[2]),
                }
                for i, value in enumerate(values)
            },
        })
        path.append({"t": item["t"].isoformat(), "pnl": net_r})

    # Payoff describes the final (filled) structure: every filled leg at
    # its own fill premium, even though the P&L path above respects the
    # staggered entries. Unfilled legs are excluded.
    spots = structures.adaptive_spot_range(filled_legs)
    payoff = structures.payoff_curve(filled_legs, spots) if spots else []
    if spots:
        max_profit, max_loss = structures.max_profit_loss(
            filled_legs, spots[0], spots[-1])
        bes = structures.breakevens(filled_legs, spots[0], spots[-1])
    else:
        max_profit = max_loss = 0.0
        bes = []

    unrealized = frames[-1]["netPnl"] if frames else 0.0
    return ReplayResult(
        underlying=und, expiry=exp, entry_time=entry,
        fill_time=grid[min(fill_i[i] for i, ok in enumerate(fill_ok) if ok)],
        effective_end=end,
        legs=[{
            "key": frame_keys[i],
            "action": leg.action, "opt": leg.opt, "strike": _r2(leg.strike),
            "lots": leg.lots, "qty": leg.qty,
            "entryPremium": _r2(leg.entry_premium),
            "entryCosts": _r2(leg_cost_details[i]["total"]),
            "entryCostBreakdown": leg_cost_details[i]["entryCostBreakdown"],
            "costsVersion": leg_cost_details[i]["costsVersion"],
            "entryTime": leg_entries[i].isoformat(),
            "fillTime": grid[fill_i[i]].isoformat() if fill_ok[i] else None,
        } for i, leg in enumerate(entry_legs)],
        frames=frames, path=path,
        net_debit=_r2(net_debit), max_profit=_r2_or_none(max_profit),
        max_loss=_r2_or_none(max_loss), breakevens=bes,
        costs_total=_r2(costs_total),
        realized=0.0, unrealized=_r2(unrealized), total=_r2(unrealized),
        coverage=_coverage(
            [item["t"] for item in marks_by_frame], gap_list, coverage_source,
            unfilled_legs=[
                {"key": frame_keys[i], "reason": reason}
                for i, reason in unfilled]),
        payoff={"spots": spots, "expiry": payoff},
        leg_candles=leg_candles,
        skipped=None, skipped_code=None, source=source,
    )


__all__ = ["ReplayResult", "build_replay"]
