"""Nifty OI-burst detection and mechanical option signal.

Server-side twin of ``src/pages/report/niftyOiBursts.ts`` — the tape's
``call_doi``/``put_doi`` are SIGNED changes from the day's first recorded row
(``ce_oi - first.ce_oi`` in ``derive_tape_rows``), so they go negative on an
unwind; they are not a running cumulative total. A burst is the FIRST
DIFFERENCE between adjacent rows, not the headline number.

Having this on the backend means bursts survive with the stored tape: the
history is recomputable for any recorded day even when no browser was open.

Rules:
  - baseline = max(``min_abs``, ``OI_BURST_REL_FLOOR`` * peak |cumDoi| so far,
    median of the previous ``window`` per-side |delta| values). The absolute
    floor is scaled to the underlying's OI magnitude so a million-contract
    tape does not score every move 500x against a fixed 2,000-contract floor,
    while a quiet NIFTY tape keeps the old ``min_abs`` floor. The PEAK (not the
    instantaneous) cumDoi is the scale: a large unwind brings the signed value
    back toward zero, which must not re-arm the fixed floor mid-session;
  - score = |delta| / baseline;
  - severity: >= 8 critical, >= 5 alert, >= 3 watch;
  - requires ``warmup`` prior minutes, |delta| >= ``min_abs``, and the two
    rows at most one tape interval apart (exact seconds — a 66-second gap
    floors to 1 minute but is not a one-minute move).
  - OI events also carry ``flow``/``bearish`` (buyer vs writer, read from OI +
    premium together) when the tape has the premium. Squeezes and premium
    impulses are momentum events whose direction is the leg that moved, so they
    are deliberately not flow-classified.

This is a heuristic, not advice, and it never places orders.
"""

from __future__ import annotations

import statistics
from typing import Any, Iterable, Optional

import config
from api.options_underlying import index_lot_size
from api.reports_api._numeric import safe_float
from api.reports_api._time import minutes_between as _gap_minutes
from api.reports_api._time import seconds_between as _gap_seconds
from api.reports_api.nifty_fuel import fuel_state, plan_allowed

OI_BURST_WINDOW = 10
OI_BURST_MIN_ABS = 2_000
OI_BURST_WARMUP = 3
OI_BURST_TIERS = {"watch": 3.0, "alert": 5.0, "critical": 8.0}
#: Adaptive baseline floor as a fraction of the side's peak |cumulative DOI|.
#: 0.5% leaves NIFTY's ~1-2K minute deltas on the ``min_abs`` floor, but scales
#: the floor for a high-OI underlying: on the live 2026-11-26 SENSEX tape the
#: fixed 2,000-contract floor produced a median score of 343.8 and 101/119
#: criticals. Peak, not current, because an unwind drags signed cumDoi toward
#: zero exactly when the floor is most needed.
OI_BURST_REL_FLOOR = 0.005

OI_SIGNAL_RISK_BUDGET = 5_000.0
OI_SIGNAL_SL_PCT = 25.0
OI_SIGNAL_TP_PCT = 50.0
OI_SIGNAL_MIN_PREMIUM = 10.0
# NIFTY contract lot size, aliased from the canonical index contract registry.
# The registry's 65 was corrected from 75 after 23 consecutive real exchange
# prints (a Dhan time & sales capture) were every one an exact multiple of 65 —
# GCD of all 23 sizes == 65, and the same user's 1-lot position showed qty 65.
# With 75 the suggested qty was not a tradeable size at all.
NIFTY_LOT_SIZE = index_lot_size("NIFTY")

#: Headlines within ±this many minutes of a burst are attached as candidates.
NEWS_WINDOW_MIN = 10.0


# Backwards-compatible alias: safe_float with default=0.0 matches the old
# semantics (None/unparseable/NaN/inf -> 0.0).
def _f(value: Any, default: float = 0.0) -> float:
    return safe_float(value, default)


def severity_for_score(score: float) -> str:
    if score >= OI_BURST_TIERS["critical"]:
        return "critical"
    if score >= OI_BURST_TIERS["alert"]:
        return "alert"
    if score >= OI_BURST_TIERS["watch"]:
        return "watch"
    return "info"


#: Severity ordering for picking a group's representative burst.
_SEVERITY_RANK = {"info": 0, "watch": 1, "alert": 2, "critical": 3}


def coalesce_bursts(bursts: Iterable[dict]) -> list[dict]:
    """One alert per (minute, side), keeping the strongest.

    A single directional minute lights up several strikes and can trip more
    than one detector, so the raw feed carries an index burst *plus* a burst
    per strike (e.g. 4 alerts at 10:01:35 on 2026-10-16: one index + 23000 +
    22950 + 23100). They describe the same event, so they are merged into one:
    the highest severity (then score) wins and the fired strikes are recorded
    on ``strikes`` / ``coalesced`` so nothing is lost.
    """
    groups: dict[tuple[str, Any], list[dict]] = {}
    order: list[tuple[str, Any]] = []
    for b in bursts or []:
        key = (str(b.get("t") or "")[:16], b.get("side"))
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(b)

    out: list[dict] = []
    for key in order:
        group = groups[key]
        # A squeeze is the most actionable event in the group (momentum, not a
        # fade), so it represents the minute; otherwise severity then score.
        primary = max(
            group,
            key=lambda b: (
                1 if b.get("type") == "squeeze" else 0,
                _SEVERITY_RANK.get(str(b.get("severity")), 0),
                _f(b.get("score")),
            ),
        )
        merged = dict(primary)
        if len(group) > 1:
            merged["coalesced"] = len(group)
            merged["strikes"] = sorted(
                {_f(b.get("strike")) for b in group if b.get("strike")}
            )
            types = sorted({str(b.get("type")) for b in group if b.get("type")})
            if types:
                merged["types"] = types
        out.append(merged)
    return out


#: A burst is by definition a ONE-minute OI move, so only rows at most one
#: tape interval apart qualify (the recorder cadence is 60 s). Compare EXACT
#: seconds, not floored minutes: 09:54:03 -> 09:55:09 is 66 s, which ``// 60``
#: reports as 1 and used to sail through the old whole-minute budget. Longer
#: outages (2026-10-14's 12-minute gap scored 1037/1324, a 2-minute gap scored
#: 1141) are the gap, not the market — report nothing, not a fabricated burst.
MAX_BURST_GAP_SEC = 60.0


def _ordered_rows(rows: Iterable[dict]) -> list[dict]:
    """Tape rows deduped by timestamp, chronological."""
    by_t: dict[str, dict] = {}
    for r in rows or []:
        if not isinstance(r, dict):
            continue
        t = r.get("t")
        if isinstance(t, str) and t:
            by_t[t] = r
    return [by_t[k] for k in sorted(by_t)]



def _is_contiguous(a: dict, b: dict, max_gap_sec: float = MAX_BURST_GAP_SEC) -> bool:
    """True when ``b`` is a real next-minute row after ``a``.

    Guards every detector that differences two rows: a recorder gap turns the
    whole missing span into one enormous "one-minute" delta, which then scores
    as a CRITICAL burst even though nothing happened in a minute. Uses exact
    seconds — ``minutes_between`` floors a 66-second gap to 1.
    """
    gap = _gap_seconds(a, b)
    return gap is not None and 0 < gap <= max_gap_sec


# ΔOI alone does not say WHO traded. The same put build is bullish when writers
# sold it (premium fell) and bearish when buyers paid up (premium rose), and the
# old "put build -> writers -> bullish" assumption got the live chain backwards:
# on 2026-10-21 the chain labelled the put builds "Long Buildup" (buyers) while
# CE was "Short Buildup" (writers), yet a +640K put build still scored bullish.
# Premium direction over the same window is the missing half of the reading.

FLOW_BUYERS = "buyers"
FLOW_WRITERS = "writers"
FLOW_COVERING = "covering"
FLOW_LIQUIDATION = "liquidation"


def classify_flow(side: Any, delta: Any, premium_change: Any = None) -> dict[str, Any]:
    """``{"flow", "bearish"}`` for one leg, or ``{}`` when undecidable.

    ``delta`` is the OI change and ``premium_change`` the same-leg premium change
    (rupees, not %) over the same window. The four combinations per side:

      build  + premium up   -> buyers       put: bearish | call: bullish
      build  + premium down -> writers      put: bullish | call: bearish
      unwind + premium up   -> covering     both: bullish (shorts bought back)
      unwind + premium down -> liquidation  both: bearish (longs sold out)

    Returns ``{}`` (no fields at all) when the premium is missing/flat or the
    OI change is zero — a guess is worse than no label, and callers fall back to
    the old OI-only rule.
    """
    s = str(side or "").strip().lower()
    if s not in ("call", "put"):
        return {}
    d = _f(delta)
    if d == 0:
        return {}
    try:
        p = float(premium_change)  # None -> TypeError
    except (TypeError, ValueError):
        return {}
    if p != p or p == 0:  # NaN or a flat premium: no direction to read
        return {}

    rising = p > 0
    if d > 0:
        flow = FLOW_BUYERS if rising else FLOW_WRITERS
        bearish = (not rising) if s == "call" else rising
    else:
        flow = FLOW_COVERING if rising else FLOW_LIQUIDATION
        bearish = not rising
    return {"flow": flow, "bearish": bearish}


def _premium_change(prev: dict, cur: dict, key: str) -> Optional[float]:
    """Change in a premium field between two rows, or None if incomparable.

    The ATM strike rolls when spot crosses it; ``atm_*_ltp`` then refers to a
    DIFFERENT contract, so the change is a strike artefact rather than a trade.
    """
    a = _f(prev.get(key))
    b = _f(cur.get(key))
    if a <= 0 or b <= 0:
        return None
    pa = _f(prev.get("atm_strike"))
    pb = _f(cur.get("atm_strike"))
    if pa and pb and pa != pb:
        return None
    return b - a


def minute_doi_series(rows: Iterable[dict]) -> list[dict]:
    """Chronological per-minute OI deltas.

    Duplicate timestamps keep the LAST occurrence (the recorder feed is
    ascending, so that is the most recent write). The first row is the
    baseline, not a delta.
    """
    ordered = _ordered_rows(rows)

    out: list[dict] = []
    for prev, cur in zip(ordered, ordered[1:]):
        out.append({
            "t": cur["t"],
            "gapMinutes": _gap_minutes(prev, cur),
            "gapSeconds": _gap_seconds(prev, cur),
            "dCall": _f(cur.get("call_doi")) - _f(prev.get("call_doi")),
            "dPut": _f(cur.get("put_doi")) - _f(prev.get("put_doi")),
            "callDoi": _f(cur.get("call_doi")),
            "putDoi": _f(cur.get("put_doi")),
            "spot": _f(cur.get("spot")),
            "callTick": _f(cur.get("call_tick")),
            "putTick": _f(cur.get("put_tick")),
            # ATM premium change per leg, for buyer/writer classification.
            "dAtmCe": _premium_change(prev, cur, "atm_ce_ltp"),
            "dAtmPe": _premium_change(prev, cur, "atm_pe_ltp"),
        })
    return out


def detect_oi_bursts(
    rows: list[dict],
    window: int = OI_BURST_WINDOW,
    min_abs: float = OI_BURST_MIN_ABS,
    warmup: int = OI_BURST_WARMUP,
) -> list[dict[str, Any]]:
    """Bursts across the tape, one entry per (minute, side), chronological."""
    history: dict[str, list[float]] = {"call": [], "put": []}
    # Stable OI-magnitude proxy. Instantaneous |cumDoi| collapses when a big
    # unwind pulls the signed value back toward zero, re-arming the fixed floor
    # at the worst moment; the session peak does not.
    oi_scale: dict[str, float] = {"call": 0.0, "put": 0.0}
    out: list[dict[str, Any]] = []

    for m in minute_doi_series(rows):
        # A gap is not a burst: the delta spans time we never recorded.
        # Compare exact seconds — a 66 s gap floors to "1 minute" and used to
        # pass the old whole-minute budget.
        gap = m.get("gapSeconds")
        if gap is None or gap <= 0 or gap > MAX_BURST_GAP_SEC:
            continue
        sides = (
            ("call", m["dCall"], m["callDoi"], m["callTick"], m.get("dAtmCe")),
            ("put", m["dPut"], m["putDoi"], m["putTick"], m.get("dAtmPe")),
        )
        for side, delta, cum, tick, prem_chg in sides:
            magnitude = abs(delta)
            oi_scale[side] = max(oi_scale[side], abs(cum))
            hist = history[side]
            if len(hist) >= warmup:
                # Scale the absolute floor to the underlying's OI magnitude:
                # a fixed 2,000-contract floor scored every SENSEX move 100s of
                # times, while a quiet NIFTY tape keeps the same min_abs floor.
                baseline = max(
                    float(min_abs),
                    OI_BURST_REL_FLOOR * oi_scale[side],
                    statistics.median(hist[-window:]),
                )
                score = magnitude / baseline if baseline > 0 else 0.0
                if magnitude >= min_abs and score >= OI_BURST_TIERS["watch"]:
                    out.append({
                        "id": f"{m['t']}-{side}",
                        "side": side,
                        "t": m["t"],
                        "delta": delta,
                        "baseline": baseline,
                        "score": round(score, 6),
                        "severity": severity_for_score(score),
                        "cumDoi": cum,
                        "spot": m["spot"],
                        "tickVol": tick,
                        # Same-side ATM premium change over the burst minute —
                        # the premium direction half of the fuel 2×2.
                        "premChg": prem_chg,
                        # Side bursts are index totals, so the ATM leg is the
                        # closest thing to "the premium for this flow".
                        **classify_flow(side, delta, prem_chg),
                    })
            hist.append(magnitude)

    return out


#: EMA span (minutes) used to define the session trend for the alignment gate.
TREND_EMA_SPAN = 20


def session_trend(rows: list[dict], at_time: Any = None) -> Optional[str]:
    """``"up"``/``"down"`` from spot vs its EMA over the tape, or ``None``.

    A burst is only actionable *with* the trend: on 2026-10-13 every
    trend-aligned plan worked (10/12, avg +81.7 pts) while every counter-trend
    one failed (1/9, avg −94.4 pts). `at_time` picks the EMA up to that minute;
    without it the EMA at the last row is used.
    """
    spots: list[float] = []
    for r in rows or []:
        t = r.get("t")
        s = _f(r.get("spot"))
        if not s:
            continue
        spots.append(s)
        if at_time is not None and t == at_time:
            break
    if len(spots) < 2:
        return None

    alpha = 2.0 / (TREND_EMA_SPAN + 1.0)
    ema = spots[0]
    for s in spots[1:]:
        ema = alpha * s + (1 - alpha) * ema
    last = spots[-1]
    if last > ema:
        return "up"
    if last < ema:
        return "down"
    return None


#: |OI unwind| needed for a wall break to count as a squeeze, in UNITS
#: (shares) - Upstox reports option OI in units, so 2,000,000 is 2,000,000
#: units of open interest, NOT 2,000,000 contracts. The labels below say
#: "units" for the same reason.
SQUEEZE_MIN_UNWIND = 2_000_000.0
SQUEEZE_TIERS = {"watch": 2_000_000.0, "alert": 4_000_000.0, "critical": 8_000_000.0}


def severity_for_unwind(unwind: float) -> str:
    if unwind >= SQUEEZE_TIERS["critical"]:
        return "critical"
    if unwind >= SQUEEZE_TIERS["alert"]:
        return "alert"
    if unwind >= SQUEEZE_TIERS["watch"]:
        return "watch"
    return "info"


def _top_wall(row: dict, side: str) -> Optional[float]:
    """Highest-OI strike on `side` ("calls"/"puts") for one tape row."""
    walls = row.get("walls") or {}
    if not isinstance(walls, dict):
        return None
    best = None
    best_oi = -1.0
    for w in (walls.get(side) or []):
        if not isinstance(w, dict):
            continue
        oi = _f(w.get("oi"))
        strike = _f(w.get("strike"))
        if strike and oi > best_oi:
            best_oi, best = oi, strike
    return best


def detect_squeezes(
    rows: list[dict],
    min_unwind: float = SQUEEZE_MIN_UNWIND,
    window_min: int = 2,
) -> list[dict[str, Any]]:
    """Short-covering squeezes: spot breaks a wall while that side unwinds.

    This is the shape of 2026-10-13's money move - spot crossed the call wall
    at 14:21 while 16.5M call UNITS of open interest were bought back at
    14:20 (Upstox reports OI in units/shares, not contracts). A burst says
    "writers moved"; a squeeze says "writers are being run over", which is a
    momentum trade (buy the broken side), not a fade.

      call squeeze: spot crosses ABOVE the top call wall + call OI unwinds
      put  squeeze: spot crosses BELOW the top put wall  + put OI unwinds

    The unwind and the cross do NOT have to land on the same minute (they were
    a minute apart in the real case), so the strongest unwind within
    +/-``window_min`` of the cross is what qualifies - emitted AT the cross.

    Only ADJACENT minutes count inside that window: a recorder gap turns the
    missing span into one enormous "one-minute" unwind, which then scores as
    a CRITICAL squeeze. The window scan therefore applies the same
    :func:`_is_contiguous` guard as the cross itself.
    """
    by_t: dict[str, dict] = {}
    for r in rows or []:
        t = r.get("t")
        if isinstance(t, str) and t:
            by_t[t] = r
    ordered = [by_t[k] for k in sorted(by_t)]

    def delta_at(i: int, key: str) -> float:
        """First difference of `key` at index i (i >= 1)."""
        return _f(ordered[i].get(key)) - _f(ordered[i - 1].get(key))

    out: list[dict[str, Any]] = []
    for i in range(1, len(ordered)):
        prev, cur = ordered[i - 1], ordered[i]
        if not _is_contiguous(prev, cur):
            continue
        spot_now = _f(cur.get("spot"))
        spot_prev = _f(prev.get("spot"))

        for side, walls_key, doi_key, tick_key in (
            ("call", "calls", "call_doi", "call_tick"),
            ("put", "puts", "put_doi", "put_tick"),
        ):
            wall = _top_wall(cur, walls_key)
            if wall is None:
                wall = _top_wall(prev, walls_key)
            if not wall:
                continue

            broke = (spot_prev <= wall < spot_now) if side == "call" else (spot_now < wall <= spot_prev)
            if not broke:
                continue

            # Strongest unwind for this side inside the +/- window. Only
            # adjacent minutes are eligible: a gap in the tape would turn the
            # whole missing span into one "one-minute" unwind.
            best = 0.0
            best_t = None
            lo = max(1, i - window_min)
            hi = min(len(ordered), i + window_min + 1)
            for j in range(lo, hi):
                if j >= 1 and not _is_contiguous(ordered[j - 1], ordered[j]):
                    continue
                d = delta_at(j, doi_key)
                if d < best:
                    best, best_t = d, ordered[j].get("t")

            unwind = abs(best)
            if unwind < min_unwind:
                continue

            out.append({
                "id": f"{cur['t']}-squeeze-{side}",
                "type": "squeeze",
                "side": side,
                "t": cur["t"],
                "delta": best,
                "unwind_t": best_t,
                "baseline": min_unwind,
                "score": round(unwind / min_unwind, 3),
                "severity": severity_for_unwind(unwind),
                "cumDoi": _f(cur.get(doi_key)),
                "spot": spot_now,
                "tickVol": _f(cur.get(tick_key)),
                "wall": wall,
            })
    return out


#: A single strike must move at least this much OI to be worth an alert —
#: higher than the index threshold because one strike is a much sharper event.
# Was 1_000_000 — an impossible bar. Measured over 1507 genuine 1-minute
# per-strike deltas on 2026-10-14: p50 21K, p90 98K, p99 265K, and the DAY'S
# MAXIMUM was 757K. A 1M floor could therefore never fire (0 detections, ever).
# 300K sits at ~p99.3 and yields ~11 strike-level alerts a day.
STRIKE_BURST_MIN_ABS = 300_000.0
#: Per-strike alerts are stricter than index ones (score >= alert tier).
STRIKE_BURST_MIN_SCORE = 4.0


def _leg_premium(row: dict, strike: float, leg: str) -> Optional[float]:
    """One (strike, leg) premium from a tape row, or None.

    ``chain`` is the only per-strike price on the tape (``strikes_top`` carries
    OI only). When the strike IS the row's ATM, fall back to the ATM snapshot so
    tapes recorded before ``chain`` existed can still rate their ATM strike.
    """
    want = int(round(_f(strike)))
    chain = row.get("chain")
    if want and isinstance(chain, dict):
        series = chain.get(str(want))
        if isinstance(series, (list, tuple)) and len(series) >= 2:
            v = _f(series[0] if leg == "ce" else series[1])
            if v > 0:
                return v
    if want and int(round(_f(row.get("atm_strike")))) == want:
        v = _f(row.get("atm_ce_ltp" if leg == "ce" else "atm_pe_ltp"))
        if v > 0:
            return v
    return None


def _strike_premium_change(prev: dict, cur: dict, strike: float, leg: str) -> Optional[float]:
    """Premium change for one strike/leg across two adjacent rows, or None."""
    a = _leg_premium(prev, strike, leg)
    b = _leg_premium(cur, strike, leg)
    if a is None or b is None:
        return None
    return b - a


def detect_strike_bursts(
    rows: list[dict],
    min_abs: float = STRIKE_BURST_MIN_ABS,
    window: int = 10,
    warmup: int = 3,
) -> list[dict[str, Any]]:
    """Single-strike OI explosions — names the exact strike and leg.

    Index totals dilute a strike: 16M UNITS of OI at one strike is invisible
    against a 300M total. Every series is (strike, leg), so the alert can say
    "22,750 CE +6.2M" instead of only "call OI burst". Needs the tape's
    ``strikes_top`` field, so it is a no-op on tapes recorded before it.
    """
    by_t: dict[str, dict] = {}
    for r in rows or []:
        t = r.get("t")
        if isinstance(t, str) and t:
            by_t[t] = r
    ordered = [by_t[k] for k in sorted(by_t)]

    def oi_map(row: dict) -> dict[tuple[float, str], float]:
        out: dict[tuple[float, str], float] = {}
        for s in (row.get("strikes_top") or []):
            if not isinstance(s, dict):
                continue
            strike = _f(s.get("strike"))
            if not strike:
                continue
            out[(strike, "ce")] = _f(s.get("ce_oi"))
            out[(strike, "pe")] = _f(s.get("pe_oi"))
        return out

    history: dict[tuple[float, str], list[float]] = {}
    out: list[dict[str, Any]] = []

    for i in range(1, len(ordered)):
        if not _is_contiguous(ordered[i - 1], ordered[i]):
            continue
        prev_oi = oi_map(ordered[i - 1])
        cur_row = ordered[i]
        cur_oi = oi_map(cur_row)
        if not prev_oi or not cur_oi:
            continue

        for key, cur in cur_oi.items():
            if key not in prev_oi:
                continue
            strike, leg = key
            d = cur - prev_oi[key]
            magnitude = abs(d)
            hist = history.setdefault(key, [])
            if len(hist) >= warmup:
                baseline = max(min_abs / 3.0, statistics.median(hist[-window:]))
                score = magnitude / baseline if baseline > 0 else 0.0
                if magnitude >= min_abs and score >= STRIKE_BURST_MIN_SCORE:
                    out.append({
                        "id": f"{cur_row['t']}-strike-{strike:.0f}-{leg}",
                        "type": "strike",
                        "side": "call" if leg == "ce" else "put",
                        "leg": leg.upper(),
                        "strike": strike,
                        "t": cur_row["t"],
                        "delta": d,
                        "baseline": baseline,
                        "score": round(score, 3),
                        "severity": severity_for_score(score),
                        "cumDoi": _f(cur_row.get(f"{'call' if leg == 'ce' else 'put'}_doi")),
                        "spot": _f(cur_row.get("spot")),
                        "tickVol": 0.0,
                        # That strike's OWN premium, not the ATM's: the whole
                        # point of a strike alert is that this contract moved.
                        **classify_flow(
                            "call" if leg == "ce" else "put", d,
                            _strike_premium_change(ordered[i - 1], cur_row, strike, leg),
                        ),
                    })
            hist.append(magnitude)
    return out


#: ATM premium % move over the window that counts as a tradeable impulse.
PREMIUM_MOVE_MIN_PCT = 15.0
PREMIUM_MOVE_WINDOW_MIN = 3


def detect_premium_moves(
    rows: list[dict],
    min_pct: float = PREMIUM_MOVE_MIN_PCT,
    window_min: int = PREMIUM_MOVE_WINDOW_MIN,
) -> list[dict[str, Any]]:
    """ATM premium velocity — OI says writers moved, premium says it's tradeable.

    Needs the tape's ``atm_ce_ltp``/``atm_pe_ltp`` (recorded from 2026-10-14 on).

    Correctness guard: when spot drifts, the ATM strike rolls, so consecutive
    ``atm_*_ltp`` values can refer to DIFFERENT strikes and produce a fake
    "premium spike". A move only counts when ``atm_strike`` is unchanged across
    the whole window.

    The reported leg is gated on the SIGN of the premium move, not on which
    leg happened to move:

      * premium UP   -> ``CE`` / "call"
      * premium DOWN -> ``PE`` / "put"

    i.e. CE up -> CE, CE down -> PE, PE up -> CE, PE down -> PE. Labelling
    the event with the leg that moved (the old behaviour) put 54 of 97 events
    on the wrong side: a collapsing call premium was published as a "call"
    event when the tape was pointing at the put side. The leg that actually
    moved is still reported, as ``moved_leg``.
    """
    by_t: dict[str, dict] = {}
    for r in rows or []:
        t = r.get("t")
        if isinstance(t, str) and t:
            by_t[t] = r
    ordered = [by_t[k] for k in sorted(by_t)]

    out: list[dict[str, Any]] = []
    step = max(1, int(window_min))
    for i in range(step, len(ordered)):
        cur = ordered[i]
        ref = ordered[i - step]

        # Same ATM strike required — otherwise this is a strike roll, not a move.
        if _f(cur.get("atm_strike")) != _f(ref.get("atm_strike")):
            continue

        for leg, key in (("CE", "atm_ce_ltp"), ("PE", "atm_pe_ltp")):
            a = _f(ref.get(key))
            b = _f(cur.get(key))
            if a <= 0 or b <= 0:
                continue
            pct = (b - a) / a * 100.0
            if abs(pct) < min_pct:
                continue
            # The reported leg follows the SIGN of the move (premium up -> CE,
            # premium down -> PE); the leg that actually moved is kept
            # separately as ``moved_leg``.
            reported_leg = "CE" if pct > 0 else "PE"
            side = "call" if reported_leg == "CE" else "put"
            out.append({
                "id": f"{cur['t']}-premium-{leg}",
                "type": "premium",
                "side": side,
                "leg": reported_leg,
                "moved_leg": leg,
                "strike": _f(cur.get("atm_strike")),
                "t": cur["t"],
                "delta": round(b - a, 2),
                "baseline": a,
                "score": round(abs(pct), 3),
                "severity": ("critical" if abs(pct) >= min_pct * 2.5
                             else "alert" if abs(pct) >= min_pct * 1.6
                             else "watch"),
                "pct": round(pct, 2),
                "cumDoi": _f(cur.get(f"{side}_doi")),
                "spot": _f(cur.get("spot")),
                "tickVol": _f(cur.get(f"{side}_tick")),
            })
    return out


#: Spot range over the window, as % of spot, that counts as "tight".
COIL_MAX_RANGE_PCT = 0.08
#: Minimum range that still counts — a flat 0.000% range is a stale chain
#: (the tape repeats the last spot after feeds stop), not a coiled spring.
COIL_MIN_RANGE_PCT = 0.005
#: How close (as % of spot) spot must sit to a wall to count as pressing it.
COIL_WALL_PROXIMITY_PCT = 0.12


def detect_coiling(
    rows: list[dict],
    window_min: int = 10,
    max_range_pct: float = COIL_MAX_RANGE_PCT,
    wall_proximity_pct: float = COIL_WALL_PROXIMITY_PCT,
) -> list[dict[str, Any]]:
    """Pre-move heads-up: a tight range pressed against a wall.

    Every other trigger here is confirmation (it fires after the move). This is
    the only anticipatory one: an unusually tight window while spot sits on a
    wall is a coiled spring. Severity stays low (watch) because it is a
    heads-up, not a signal.

    Fires on **onset only** — a coil that persists for 10 minutes is one event,
    not ten — and ignores a dead-flat 0.000% range, which is a stale chain.
    """
    by_t: dict[str, dict] = {}
    for r in rows or []:
        t = r.get("t")
        if isinstance(t, str) and t:
            by_t[t] = r
    ordered = [by_t[k] for k in sorted(by_t)]
    if len(ordered) < window_min + 1:
        return []

    def qualifies(i: int) -> list[tuple[str, float, float, float]]:
        """(side, wall, range_pct, dist_pct) for every wall this minute presses."""
        window = ordered[i - window_min:i + 1]
        spots = [s for s in (_f(r.get("spot")) for r in window) if s > 0]
        if len(spots) < window_min:
            return []
        spot = spots[-1]
        if spot <= 0:
            return []
        hi, lo = max(spots), min(spots)
        range_pct = (hi - lo) / spot * 100.0
        if range_pct > max_range_pct or range_pct < COIL_MIN_RANGE_PCT:
            return []
        hits = []
        for side, walls_key in (("call", "calls"), ("put", "puts")):
            wall = _top_wall(ordered[i], walls_key)
            if not wall:
                continue
            dist_pct = abs(wall - spot) / spot * 100.0
            if dist_pct <= wall_proximity_pct:
                hits.append((side, wall, range_pct, dist_pct))
        return hits

    out: list[dict[str, Any]] = []
    for i in range(window_min, len(ordered)):
        current = qualifies(i)
        if not current:
            continue
        previous = qualifies(i - 1) if i - 1 >= window_min else []
        prev_sides = {p[0] for p in previous}
        for side, wall, range_pct, dist_pct in current:
            if side in prev_sides:
                continue  # onset only — this coil was already reported
            out.append({
                "id": f"{ordered[i]['t']}-coil-{side}",
                "type": "coil",
                "side": side,
                "t": ordered[i]["t"],
                "delta": 0.0,
                "baseline": 0.0,
                "score": round(range_pct, 4),
                "severity": "watch",
                "wall": wall,
                "range_pct": round(range_pct, 4),
                "dist_pct": round(dist_pct, 4),
                "cumDoi": _f(ordered[i].get(f"{side}_doi")),
                "spot": _f(ordered[i].get("spot")),
                "tickVol": 0.0,
            })
    return out


def _round2(v: float) -> float:
    return round(v, 2)


def _parse_ts(value: Any) -> Optional[float]:
    """Epoch seconds from an ISO string / datetime / epoch-ms number. None on fail.

    Naive inputs are anchored to IST, not UTC: ``news_articles.published_at``
    is stored as naive IST digits (a ``DateTime`` column; the V609 probe found
    published-minus-fetched median +5.34h) and legacy tape ``t`` strings are
    likewise IST digits. Anchoring those to UTC shifted them +5:30, outside
    the ±10-minute burst-news window. Aware and epoch inputs are unchanged.
    """
    from datetime import datetime

    if value is None:
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        # Heuristic: ms vs s.
        return v / 1000.0 if v > 1e11 else v
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=config.IST)
        return dt.timestamp()
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return None
        try:
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
        dt = dt if dt.tzinfo else dt.replace(tzinfo=config.IST)
        return dt.timestamp()
    return None


#: Words that make a headline plausibly market-moving for an index burst.
NEWS_KEYWORDS = (
    "sitharaman", "finance minister", "finance ministry", "ltcg", "stt",
    "sebi", "rbi", "gst", "budget", "nifty", "sensex", "fii", "dii",
    "repo", "inflation", "tariff", "crude", "fed", "earnings", "results",
)


def attach_news(
    bursts: list[dict[str, Any]],
    articles: list[dict[str, Any]],
    window_min: float = 10.0,
) -> list[dict[str, Any]]:
    """Attach headlines near each burst, in place, and return `bursts`.

    A headline qualifies when its publish time is within ±``window_min`` of the
    burst. Keyword-relevant headlines inside the window are kept first; if none
    match a keyword, the nearest headline in the window is still attached (an
    unexplained burst is more useful with a candidate catalyst than without).

    Pure: no DB, no network. `articles` items need `heading` plus one of
    `published_at` / `published_time` / `ts`.
    """
    if not bursts:
        return bursts
    if not articles:
        for b in bursts:
            b.setdefault("news", [])
        return bursts

    prepared: list[dict[str, Any]] = []
    for a in articles:
        ts = _parse_ts(a.get("published_at", a.get("published_time", a.get("ts"))))
        heading = a.get("heading") or a.get("headline") or a.get("title")
        if ts is None or not heading:
            continue
        prepared.append({
            "heading": str(heading),
            "link": a.get("article_link") or a.get("url") or a.get("link") or "",
            "source": a.get("source") or "",
            "ts": ts,
            "relevant": any(k in str(heading).lower() for k in NEWS_KEYWORDS),
        })

    window = window_min * 60.0
    for b in bursts:
        bts = _parse_ts(b.get("t"))
        if bts is None:
            b["news"] = []
            continue
        near = [a for a in prepared if abs(a["ts"] - bts) <= window]
        near.sort(key=lambda a: (not a["relevant"], abs(a["ts"] - bts)))
        b["news"] = [
            {
                "heading": a["heading"],
                "link": a["link"],
                "source": a["source"],
                "minutes_away": round((a["ts"] - bts) / 60.0, 1),
            }
            for a in near[:3]
        ]
    return bursts


def _flow_leg(burst: dict[str, Any], call: bool, building: bool) -> str:
    """Which option leg the burst implies — from WHO traded, not the OI arrow.

    ``call``/``put`` says *which side* moved; the premium direction says *who*
    did it (``classify_flow``): an unwind with a falling premium is a long
    liquidation (bearish), an unwind with a rising premium is writer covering
    (bullish). The legacy rule only read the side, so 2026-10-23 11:19 printed
    "LONGS LIQUIDATING" next to "BUY CE". Mirrors the web ``resolveOiDirection``.

    Precedence: explicit ``bearish`` verdict → ``flow`` label → legacy OI rule
    (kept for replayed bursts recorded before the flow label existed).
    """
    bearish = burst.get("bearish")
    if isinstance(bearish, bool):
        return "PE" if bearish else "CE"
    flow = str(burst.get("flow") or "").strip().lower()
    if flow == "covering":          # shorts bought back → upside
        return "CE"
    if flow == "liquidation":       # longs sold out → downside
        return "PE"
    if flow == "buyers":            # paid up: puts bought / calls lifted
        return "PE" if not call else "CE"
    if flow == "writers":           # sold premium: calls capped / puts floored
        return "CE" if not call else "PE"
    return "PE" if call == building else "CE"


def derive_oi_signal(
    burst: dict[str, Any],
    strikes: Optional[list[dict]],
    spot: float,
    risk_budget: float = OI_SIGNAL_RISK_BUDGET,
    sl_pct: float = OI_SIGNAL_SL_PCT,
    tp_pct: float = OI_SIGNAL_TP_PCT,
    min_premium: float = OI_SIGNAL_MIN_PREMIUM,
    trend: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    """Mechanical option suggestion for a burst (heuristic, not advice).

    Direction follows WHO traded when the flow label is present: the side says
    which leg moved, the premium direction says whether it was writers covering
    (bullish) or longs liquidating (bearish). Legacy fallback (no flow):
      call build  → ceiling  → buy PE     call unwind → covering → buy CE
      put  build  → floor    → buy CE     put  unwind → support  → buy PE

    `trend` ("up"/"down") gates the plan: a leg that disagrees with the session
    trend gets NO plan (returns None) — counter-trend plans were the entire loss
    side on 2026-10-13 (1/9) and again on 2026-10-15 (resolved 0.32 vs 0.80 aligned).

    The FUEL gate (playbook §3.1): a burst whose fuel is spent (writers
    covering / longs liquidating) carries NO plan unless the underlying closed
    beyond a level in the same direction — `burst["structure"]`. Without that
    evidence there is no trade, because a premium rising on an unwind is a
    liquidity event, not accumulation (2026-10-22 11:13: writers covering at
    the day's high, the market topped two minutes later).
    """
    if not strikes or not spot:
        return None

    call = burst.get("side") == "call"
    building = _f(burst.get("delta")) > 0
    is_squeeze = burst.get("type") == "squeeze"
    # A burst is a FADE (writers moved). A squeeze is MOMENTUM: the broken side
    # is being run over, so buy the break.
    if burst.get("type") == "coil":
        # A coil is a heads-up, not a trade — no plan.
        return None
    if is_squeeze or burst.get("type") == "premium":
        # Both are momentum: buy the side that moved.
        leg = str(burst.get("leg") or ("CE" if call else "PE")).upper()
        leg = "CE" if leg == "CE" else "PE"
    else:
        leg = _flow_leg(burst, call, building)

    fuel = burst.get("fuel_state")
    if fuel is None:
        prem = burst.get("premChg")
        fuel = fuel_state(building, None if prem is None else float(prem))
    if not (is_squeeze or burst.get("type") == "premium"):
        if not plan_allowed(fuel, burst.get("structure"), burst.get("side") or "call"):
            return None

    candidates = []
    for s in strikes:
        side = s.get("ce" if leg == "CE" else "pe") or {}
        ltp = _f(side.get("ltp"))
        strike = _f(s.get("strike"))
        if strike and ltp >= min_premium:
            candidates.append((abs(strike - spot), strike, ltp))
    if not candidates:
        return None

    # A per-strike burst names its own strike — use it instead of nearest-to-spot.
    want_strike = _f(burst.get("strike"))
    exact = [c for c in candidates if want_strike and c[1] == want_strike]
    if exact:
        _, strike, entry = exact[0]
    else:
        candidates.sort(key=lambda c: c[0])
        _, strike, entry = candidates[0]
    entry = _round2(entry)
    sl = _round2(entry * (1 - sl_pct / 100.0))
    target = _round2(entry * (1 + tp_pct / 100.0))
    risk_per_unit = max(0.05, entry - sl)
    units = int(risk_budget // risk_per_unit)
    lots = units // NIFTY_LOT_SIZE
    qty = lots * NIFTY_LOT_SIZE

    if burst.get("type") == "premium":
        basis = (f"ATM premium impulse {burst.get('pct', 0):+.2f}% "
                 f"({leg} {burst.get('strike', 0):,.0f})")
    elif is_squeeze:
        wall = burst.get("wall")
        wall_txt = f"{wall:,.0f}" if isinstance(wall, (int, float)) else "?"
        # The unwind is in UNITS (shares) — Upstox reports option OI in units,
        # so the label says so instead of leaving the reader to guess whether
        # "16,500,000" is contracts or shares.
        basis = (f"short-covering squeeze — {burst.get('side')} wall {wall_txt} "
                 f"broken while that side unwound "
                 f"{abs(_f(burst.get('delta'))):,.0f} units")
    else:
        side_txt = "call" if call else "put"
        flow_txt = str(burst.get("flow") or "").strip().lower()
        if flow_txt == "covering":
            basis = (f"{side_txt} OI unwind + covering — shorts bought back "
                     f"→ upside fuel → buy calls")
        elif flow_txt == "liquidation":
            basis = (f"{side_txt} OI unwind + liquidation — longs sold out "
                     f"→ downside fuel → buy puts")
        elif flow_txt == "buyers":
            basis = (f"{side_txt} OI build + buyers — "
                     + ("buyers paid up → downside fuel → buy puts"
                        if leg == "PE" else
                        "buyers lifting offers → upside fuel → buy calls"))
        elif flow_txt == "writers":
            basis = (f"{side_txt} OI build + writers — "
                     + ("writers adding ceiling → fade with puts"
                        if leg == "PE" else
                        "writers adding floor → fade with calls"))
        elif call:
            basis = ("call OI build — writers adding ceiling → fade with puts"
                     if building else
                     "call OI unwind — writers covering → upside fuel → buy calls")
        else:
            basis = ("put OI build — writers adding floor → fade with calls"
                     if building else
                     "put OI unwind — support removed → downside fuel → buy puts")

    # Trend gate: a counter-trend plan is the wrong side of the tape — emit
    # nothing instead of a plan that says "skip". A squeeze is with the break
    # by construction, so it is always aligned.
    aligned: Optional[bool] = None
    if is_squeeze or burst.get("type") == "premium":
        aligned = True
    elif trend in ("up", "down"):
        aligned = (leg == "CE" and trend == "up") or (leg == "PE" and trend == "down")
        if not aligned:
            return None

    return {"leg": leg, "strike": strike, "entry": entry, "sl": sl,
            "target": target, "qty": qty, "lots": lots, "basis": basis,
            "trend": trend, "aligned": aligned}
