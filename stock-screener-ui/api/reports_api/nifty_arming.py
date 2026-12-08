"""Historical NIFTY pre-move arming events (backend-only, read path).

The Index Report's "setup arming" score is computed in the browser from the
10-second chain summary plus the 1-minute tape. This module ports that exact
score to Python so a recorded session can be re-derived after the day ends:

* :func:`score_pre_move` mirrors ``src/pages/report/niftyPreMove.ts``
  (0-11, ``armed`` at 6, ``watch`` at 3, same component keys and reasons).
* :func:`score_pre_move_down` mirrors ``scorePreMoveDown`` (the downside
  fuel mirror, no penalty component); events carry ``side`` = ``up``/``down``
  and share the per-date JSONL, sorted by ``(t, side)``.
* :func:`read_flow` / :func:`rolling_read` / :func:`index_ago` /
  :func:`premium_residual` mirror ``niftyFlowRead.ts`` (noise floor 100,000).
* :func:`build_pressure` mirrors ``niftyPressure.ts`` (20-row window, fixed
  reference strike = median spot rounded to the 50-pt ladder).
* :func:`arming_events` mirrors the live trigger in
  ``niftyReportStore.effectsReplay.ts`` (T4): armed points form *spells*
  (gaps of up to 3 below-threshold points merge), an event fires once per
  spell at its first point with ≥2 armed points and ≥10 minutes since the
  last event, and the 2m-delta components use hysteresis (enter ≤−500k,
  exit >−250k). Events carry a display-only ``ignition`` flag.

Events are written to ``experiments/data/nifty_arming/{date}.jsonl``. This is
a historical record only: nothing here is wired into live notifications,
WebSockets or the UI.
"""

from __future__ import annotations

import bisect
import json
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from api.reports_api import chain10s
from api.reports_api.report_io import read_jsonl

#: Score thresholds, identical to ``niftyPreMove.ts``.
PREMOVE_ARMED = 6
PREMOVE_WATCH = 3
PREMOVE_MAX = 11
#: Rolling put-writing streak window/threshold (5 minutes at 10 s samples).
STREAK_SAMPLES = 30
STREAK_MIN = 8
#: ``niftyFlowRead.ts`` absolute noise floor for NIFTY (contracts).
FLOW_NOISE = 100_000
#: ``niftyPressure.ts`` window and burst ratios.
PRESSURE_WINDOW = 20
PRESSURE_BURST_RATIO = 2
PRESSURE_CLIMAX_RATIO = 4
PRESSURE_ATM_DELTA = 0.5
PRESSURE_FLOW_EPS = 0.005
#: ``niftyReportStore.types.ts`` PREMOVE_ALERT_COOLDOWN_MS = 10 minutes.
COOLDOWN_MS = 10 * 60 * 1000
#: Spell trigger (T4): gaps of at most this many below-threshold points merge
#: into one armed spell; a 4th consecutive below-threshold point splits it.
SPELL_DIP_TOL = 3
#: 2m-delta hysteresis band (T4): enter at ≤-500k, exit above -250k.
HYST_ENTER_OI = -500_000
HYST_EXIT_OI = -250_000
#: Ignition flag (display escalation only, never a filter): spot velocity
#: over 3 minutes at the event point.
IGNITION_WINDOW_SEC = 180
IGNITION_MIN_PTS = 10
#: IST cash session for the index. Chain10s keeps polling through the F&O
#: close (15:40) but an arming event is a cash-session read.
SESSION_START_MIN = 9 * 60 + 15
SESSION_END_MIN = 15 * 60 + 30

DATA_ROOT = Path(__file__).resolve().parent.parent.parent / "experiments" / "data"
ARMING_DIR = DATA_ROOT / "nifty_arming"
REPORT_DIR = DATA_ROOT / "nifty_reports"


# ---------------------------------------------------------------------------
# small numeric helpers (JS semantics)
# ---------------------------------------------------------------------------

def safe_num(value: Any) -> float:
    """``niftyPressure.safeNum``: finite number, else 0."""
    if value is None or value == "" or isinstance(value, bool):
        return 0.0
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return number if number == number and abs(number) != float("inf") else 0.0


def median(values: list[float]) -> float:
    """``reportParsers.median``: 0 for empty, mean of the middle pair when even."""
    if not values:
        return 0.0
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2 == 0:
        return (ordered[mid - 1] + ordered[mid]) / 2
    return ordered[mid]


def _finite(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or abs(number) == float("inf"):
        return None
    return number


def _parse_dt(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _parse_ms(value: Any) -> Optional[float]:
    dt = _parse_dt(value)
    if dt is None:
        return None
    try:
        return dt.timestamp() * 1000.0
    except (OverflowError, OSError, ValueError):
        return None


def _js_number_str(value: float) -> str:
    """``String(n)``: integral floats lose the trailing ``.0``."""
    if float(value).is_integer():
        return str(int(value))
    return repr(float(value))


def _js_round(value: float) -> int:
    """``Math.round``: halves go up, not to even."""
    return int(value + 0.5) if value >= 0 else -int(-value + 0.5)


def _in_session(t: Any) -> bool:
    dt = _parse_dt(t)
    if dt is None:
        return False
    minutes = dt.hour * 60 + dt.minute
    return SESSION_START_MIN <= minutes <= SESSION_END_MIN


def _clock(t: Any) -> Optional[str]:
    dt = _parse_dt(t)
    if dt is None:
        return None
    return f"{dt.hour:02d}:{dt.minute:02d}:{dt.second:02d}"


# ---------------------------------------------------------------------------
# niftyFlowRead.ts port
# ---------------------------------------------------------------------------

def read_flow(
    d: dict,
    d_prem_ce: Optional[float],
    d_prem_pe: Optional[float],
    noise: float = FLOW_NOISE,
) -> Optional[dict]:
    """Classify one OI move with premium as the tiebreaker."""
    ce_moved = abs(d["ce"]) >= noise
    pe_moved = abs(d["pe"]) >= noise
    if not ce_moved and not pe_moved:
        return None
    side = "ce" if ce_moved and (not pe_moved or abs(d["ce"]) >= abs(d["pe"])) else "pe"
    doi = d["ce"] if side == "ce" else d["pe"]
    dprem = d_prem_ce if side == "ce" else d_prem_pe

    if dprem is None:
        if side == "ce":
            return ({"reason": "calls unwound", "bias": "bull"} if doi < 0
                    else {"reason": "calls added", "bias": "bear"})
        return ({"reason": "puts added", "bias": "bull"} if doi > 0
                else {"reason": "puts unwound", "bias": "bear"})

    up = doi > 0
    prem_up = dprem > 0
    if side == "ce":
        if up and prem_up:
            return {"reason": "calls bought", "bias": "bull"}
        if up and not prem_up:
            return {"reason": "calls sold", "bias": "bear"}
        if not up and prem_up:
            return {"reason": "calls bought back", "bias": "bull"}
        return {"reason": "calls closed", "bias": "bear"}
    if up and prem_up:
        return {"reason": "puts bought", "bias": "bear"}
    if up and not prem_up:
        return {"reason": "puts sold", "bias": "bull"}
    if not up and prem_up:
        return {"reason": "puts bought back", "bias": "bear"}
    return {"reason": "puts closed", "bias": "bull"}


def index_ago(points: list[dict], i: int, sec: float) -> int:
    """Index of the point at least ``sec`` seconds before ``points[i]``."""
    t = _parse_ms(points[i].get("t"))
    if t is None:
        return i
    j = i
    while j > 0:
        back = _parse_ms(points[j].get("t"))
        if back is not None and t - back < sec * 1000:
            j -= 1
            continue
        break
    return j


def rolling_read(
    points: list[dict], i: int, noise: float = FLOW_NOISE
) -> Optional[dict]:
    """One-minute rolling OI read at ``points[i]``."""
    j = index_ago(points, i, 60)
    d = {
        "ce": safe_num(points[i].get("ce")) - safe_num(points[j].get("ce")),
        "pe": safe_num(points[i].get("pe")) - safe_num(points[j].get("pe")),
    }
    ce_prem = _finite(points[i].get("cePrem"))
    base_ce = _finite(points[j].get("cePrem"))
    pe_prem = _finite(points[i].get("pePrem"))
    base_pe = _finite(points[j].get("pePrem"))
    return read_flow(
        d,
        ce_prem - base_ce if ce_prem is not None and base_ce is not None else None,
        pe_prem - base_pe if pe_prem is not None and base_pe is not None else None,
        noise,
    )


def premium_residual(
    prem_now: Optional[float],
    prem_prev: Optional[float],
    spot_now: Optional[float],
    spot_prev: Optional[float],
    side: str,
    atm_delta: float = 0.5,
) -> Optional[float]:
    """Premium move net of the delta-implied move, as a fraction of the base."""
    if None in (prem_now, prem_prev, spot_now, spot_prev):
        return None
    now = float(prem_now)  # type: ignore[arg-type]
    prev = float(prem_prev)  # type: ignore[arg-type]
    spot = float(spot_now)  # type: ignore[arg-type]
    base_spot = float(spot_prev)  # type: ignore[arg-type]
    if not now > 0 or not prev > 0:
        return None
    implied = (1 if side == "ce" else -1) * atm_delta * (spot - base_spot)
    return (now - prev - implied) / prev


# ---------------------------------------------------------------------------
# niftyPressure.ts port
# ---------------------------------------------------------------------------

def _chain_leg(chain: Any, strike: float) -> dict[str, Optional[float]]:
    """``chainLeg`` — exact strike key, then its rounded spelling."""
    empty = {"ce_ltp": None, "pe_ltp": None, "ce_oi": None, "pe_oi": None,
             "ce_vol": None, "pe_vol": None}
    if not isinstance(chain, dict):
        return empty
    tuple_row = chain.get(_js_number_str(strike))
    if tuple_row is None:
        tuple_row = chain.get(_js_number_str(float(_js_round(strike))))
    if not isinstance(tuple_row, (list, tuple)):
        return empty
    def at(index: int) -> Optional[float]:
        if index >= len(tuple_row):
            return None
        return _finite(tuple_row[index])
    return {"ce_ltp": at(0), "pe_ltp": at(1), "ce_oi": at(2), "pe_oi": at(3),
            "ce_vol": at(4), "pe_vol": at(5)}


def _chain_volume(row: dict, side: str) -> float:
    chain = row.get("chain")
    if not isinstance(chain, dict):
        return 0.0
    idx = 4 if side == "ce" else 5
    total = 0.0
    for tuple_row in chain.values():
        if not isinstance(tuple_row, (list, tuple)) or idx >= len(tuple_row):
            continue
        value = _finite(tuple_row[idx])
        if value is not None:
            total += abs(value)
    return total


def _chain_premiums(row: dict, ref_strike: float) -> tuple[Optional[float], Optional[float]]:
    chain = row.get("chain")
    if not isinstance(chain, dict) or not ref_strike > 0:
        return None, None
    leg = _chain_leg(chain, ref_strike)
    return leg["ce_ltp"], leg["pe_ltp"]


def _leg_flow(
    prem_now: Optional[float],
    prem_prev: Optional[float],
    spot_now: Optional[float],
    spot_prev: Optional[float],
    side: str,
) -> Optional[str]:
    if None in (prem_now, prem_prev, spot_now, spot_prev):
        return None
    now = float(prem_now)  # type: ignore[arg-type]
    prev = float(prem_prev)  # type: ignore[arg-type]
    spot = float(spot_now)  # type: ignore[arg-type]
    base_spot = float(spot_prev)  # type: ignore[arg-type]
    if not now > 0 or not prev > 0:
        return None
    implied = (1 if side == "ce" else -1) * PRESSURE_ATM_DELTA * (spot - base_spot)
    rel = (now - prev - implied) / prev
    if rel > PRESSURE_FLOW_EPS:
        return "buy"
    if rel < -PRESSURE_FLOW_EPS:
        return "sell"
    return None


def build_pressure(rows: Optional[list[dict]], window: int = PRESSURE_WINDOW) -> dict:
    """Per-minute volume deltas, ratios vs the prior 20-row median, and flows."""
    asc = [r for r in (rows or [])
           if isinstance(r, dict) and isinstance(r.get("t"), str) and r.get("t")]
    asc.sort(key=lambda r: str(r.get("t")))

    spots = [safe_num(r.get("spot")) for r in asc]
    spots = [v for v in spots if v > 0]
    ref_spot = (sorted(spots)[len(spots) // 2] if spots else 0.0)
    ref_strike = float(_js_round(ref_spot / 50) * 50) if ref_spot > 0 else 0.0

    deltas: list[dict] = []
    prev_ce = 0.0
    prev_pe = 0.0
    prev_spot: Optional[float] = None
    prev_ce_prem: Optional[float] = None
    prev_pe_prem: Optional[float] = None
    for row in asc:
        ce_cum = safe_num(row.get("ce_vol")) or _chain_volume(row, "ce")
        pe_cum = safe_num(row.get("pe_vol")) or _chain_volume(row, "pe")
        ce = max(0.0, ce_cum - prev_ce) if prev_ce > 0 else max(0.0, ce_cum)
        pe = max(0.0, pe_cum - prev_pe) if prev_pe > 0 else max(0.0, pe_cum)
        prev_ce = ce_cum
        prev_pe = pe_cum

        spot_value = safe_num(row.get("spot"))
        spot = spot_value if spot_value > 0 else None
        ce_prem, pe_prem = _chain_premiums(row, ref_strike)
        ce_flow = _leg_flow(ce_prem, prev_ce_prem, spot, prev_spot, "ce")
        pe_flow = _leg_flow(pe_prem, prev_pe_prem, spot, prev_spot, "pe")
        prev_spot = spot
        prev_ce_prem = ce_prem
        prev_pe_prem = pe_prem

        deltas.append({"t": str(row.get("t"))[11:16], "ce": ce, "pe": pe,
                       "total": ce + pe, "ceFlow": ce_flow, "peFlow": pe_flow})

    points: list[dict] = []
    for i, delta in enumerate(deltas):
        prior = [d["total"] for d in deltas[max(0, i - window):i]]
        base = median(prior) if prior else 0.0
        ratio = delta["total"] / base if base > 0 else 0.0
        state = ("climax" if ratio >= PRESSURE_CLIMAX_RATIO
                 else "burst" if ratio >= PRESSURE_BURST_RATIO else "normal")
        points.append({**delta, "base": base, "ratio": ratio, "state": state})

    totals = [d["total"] for d in deltas]
    last3 = [p["ratio"] for p in points[-3:] if p["ratio"] > 0]
    flow = {"ceBuy": 0.0, "ceSell": 0.0, "peBuy": 0.0, "peSell": 0.0}
    for delta in deltas:
        if delta["ceFlow"] == "buy":
            flow["ceBuy"] += delta["ce"]
        elif delta["ceFlow"] == "sell":
            flow["ceSell"] += delta["ce"]
        if delta["peFlow"] == "buy":
            flow["peBuy"] += delta["pe"]
        elif delta["peFlow"] == "sell":
            flow["peSell"] += delta["pe"]

    return {
        "points": points,
        "median": median(totals),
        "maxRatio": max((p["ratio"] for p in points), default=0.0),
        "bursts": len([p for p in points if p["state"] != "normal"]),
        "last3Ratio": (sum(last3) / len(last3)) if last3 else 0.0,
        "lastRatio": points[-1]["ratio"] if points else 0.0,
        "flow": flow,
    }


# ---------------------------------------------------------------------------
# niftyPreMove.ts port
# ---------------------------------------------------------------------------

def _hysteresis_active(points: list[dict], oi_key: str, prem_key: str, prem_sign: int) -> bool:
    """Active state of a 2m-delta component at the last point (T4).

    Backward scan: the first decisive enter/exit at or before the last point
    wins, which matches the forward state machine without carrying state
    between the stateless per-point score calls.
    """
    for k in range(len(points) - 1, -1, -1):
        j = index_ago(points, k, 120)
        d_oi = safe_num(points[k].get(oi_key)) - safe_num(points[j].get(oi_key))
        if d_oi > HYST_EXIT_OI:
            return False
        if d_oi <= HYST_ENTER_OI:
            prem_now = _finite(points[k].get(prem_key))
            prem_prev = _finite(points[j].get(prem_key))
            if prem_now is not None and prem_prev is not None:
                d_prem = prem_now - prem_prev
                if (prem_sign > 0 and d_prem >= 1) or (prem_sign < 0 and d_prem <= -1):
                    return True
    return False


def _ignition(points: list[dict], i: int, side: str) -> bool:
    """Spot moved ≥10 pts over the prior 3m at point ``i`` (display only)."""
    j = index_ago(points, i, IGNITION_WINDOW_SEC)
    now = _finite(points[i].get("spot"))
    prev = _finite(points[j].get("spot"))
    if now is None or prev is None:
        return False
    velocity = now - prev
    return velocity >= IGNITION_MIN_PTS if side == "up" else velocity <= -IGNITION_MIN_PTS


def score_pre_move(
    points: Optional[list[dict]] = None,
    rows: Optional[list[dict]] = None,
    pressure: Optional[dict] = None,
    regime: Optional[dict] = None,
) -> dict:
    """The 0-11 pre-move score, identical to the frontend implementation."""
    clean = [p for p in (points or []) if isinstance(p, dict) and isinstance(p.get("t"), str)]
    components: list[dict] = []
    if len(clean) < 8:
        return {"score": 0, "max": PREMOVE_MAX, "state": "quiet",
                "components": components, "reasons": []}

    last = len(clean) - 1

    put_sold = 0
    samples = 0
    for i in range(max(0, last - STREAK_SAMPLES + 1), last + 1):
        samples += 1
        read = rolling_read(clean, i)
        if read is not None and read["reason"] == "puts sold":
            put_sold += 1
    if samples > 0 and put_sold >= STREAK_MIN:
        components.append({"key": "put-writing", "label": "puts sold", "points": 2,
                           "detail": f"{put_sold}/{samples} of the last 5 min"})

    i2m = index_ago(clean, last, 120)
    d_ce = safe_num(clean[last].get("ce")) - safe_num(clean[i2m].get("ce"))
    if d_ce >= 500_000:
        components.append({"key": "call-build", "label": "calls bought", "points": 2,
                           "detail": f"CE OI +{d_ce / 1e6:.2f}M / 2m"})

    ce_prem_now = _finite(clean[last].get("cePrem"))
    ce_prem_prev = _finite(clean[i2m].get("cePrem"))
    if _hysteresis_active(clean, "ce", "cePrem", 1):
        components.append({"key": "call-cover", "label": "calls covered", "points": 2,
                           "detail": f"CE OI {d_ce / 1e6:.2f}M / 2m, premium bid"})

    d_pe = safe_num(clean[last].get("pe")) - safe_num(clean[i2m].get("pe"))
    if _hysteresis_active(clean, "pe", "pePrem", -1):
        components.append({"key": "put-unwind", "label": "puts unwound", "points": 2,
                            "detail": f"PE OI {d_pe / 1e6:.2f}M / 2m, premium fell"})
    ce_residual = premium_residual(
        ce_prem_now, ce_prem_prev,
        _finite(clean[last].get("spot")), _finite(clean[i2m].get("spot")), "ce",
    )
    if ce_residual is not None and ce_residual > 0.01:
        components.append({"key": "call-premium", "label": "calls bid", "points": 1,
                           "detail": f"premium {ce_residual * 100:.1f}% over implied"})

    # Fresh-flip only: the arming-outcomes backtest (559 events) found a
    # plain GEX rise worse than its absence at 15m (49.4% vs 55.1%), so
    # the "GEX rising" path is dropped (frontend parity, niftyPreMove.ts).
    gex_rows = [r for r in (rows or [])
                if isinstance(r, dict) and _finite(r.get("net_gex")) is not None]
    if len(gex_rows) >= 3:
        gex_last = _finite(gex_rows[-1].get("net_gex")) or 0.0
        gex_prev = _finite(gex_rows[max(0, len(gex_rows) - 6)].get("net_gex")) or 0.0
        flipped = gex_last > 0 and any(
            (_finite(r.get("net_gex")) or 0.0) < 0 for r in gex_rows[-6:])
        if flipped:
            components.append({
                "key": "gex",
                "label": "GEX flipped positive",
                "points": 1,
                "detail": f"net GEX {gex_last:.1f} (was {gex_prev:.1f})",
            })

    rvol = max(safe_num((pressure or {}).get("last3Ratio")),
               safe_num((pressure or {}).get("lastRatio")))
    if rvol >= 1.8:
        components.append({"key": "rvol", "label": "volume expanding", "points": 1,
                           "detail": f"{rvol:.1f}× the 20-min median"})

    # Chase-risk badge: kept for the reason/tooltip but never subtracted (see score).
    iv = _finite((regime or {}).get("iv"))
    rv = _finite((regime or {}).get("rv"))
    if iv is not None and rv is not None and rv > 0 and iv / rv > 1.2:
        components.append({"key": "iv-rich", "label": "IV rich", "points": -2,
                           "detail": f"IV/RV {iv / rv:.2f}"})

    score = sum(c["points"] for c in components if c["points"] > 0)
    state = ("armed" if score >= PREMOVE_ARMED
             else "watch" if score >= PREMOVE_WATCH else "quiet")
    return {
        "score": score,
        "max": PREMOVE_MAX,
        "state": state,
        "components": components,
        "reasons": [c["label"] for c in components if c["points"] > 0],
    }


def score_pre_move_down(
    points: Optional[list[dict]] = None,
    rows: Optional[list[dict]] = None,
    pressure: Optional[dict] = None,
    regime: Optional[dict] = None,
) -> dict:
    """Downside mirror of :func:`score_pre_move` (fuel only, no penalty).

    ``regime`` is accepted for symmetry with the upside score and ignored:
    the mirror has no IV-rich badge, so nothing is ever subtracted.
    """
    clean = [p for p in (points or []) if isinstance(p, dict) and isinstance(p.get("t"), str)]
    components: list[dict] = []
    if len(clean) < 8:
        return {"score": 0, "max": PREMOVE_MAX, "state": "quiet",
                "components": components, "reasons": []}

    last = len(clean) - 1

    put_bought = 0
    samples = 0
    for i in range(max(0, last - STREAK_SAMPLES + 1), last + 1):
        samples += 1
        read = rolling_read(clean, i)
        if read is not None and read["reason"] == "puts bought":
            put_bought += 1
    if samples > 0 and put_bought >= STREAK_MIN:
        components.append({"key": "put-buying", "label": "puts bought", "points": 2,
                           "detail": f"{put_bought}/{samples} of the last 5 min"})

    i2m = index_ago(clean, last, 120)
    d_ce = safe_num(clean[last].get("ce")) - safe_num(clean[i2m].get("ce"))
    ce_prem_now = _finite(clean[last].get("cePrem"))
    ce_prem_prev = _finite(clean[i2m].get("cePrem"))
    if (d_ce >= 500_000 and ce_prem_now is not None and ce_prem_prev is not None
            and ce_prem_now - ce_prem_prev < 0):
        components.append({"key": "calls-sold", "label": "calls sold", "points": 2,
                           "detail": f"CE OI +{d_ce / 1e6:.2f}M / 2m, premium fell"})
    if _hysteresis_active(clean, "ce", "cePrem", -1):
        components.append({"key": "calls-unwound", "label": "calls unwound", "points": 2,
                           "detail": f"CE OI {d_ce / 1e6:.2f}M / 2m, premium fell"})

    pe_residual = premium_residual(
        _finite(clean[last].get("pePrem")), _finite(clean[i2m].get("pePrem")),
        _finite(clean[last].get("spot")), _finite(clean[i2m].get("spot")), "pe",
    )
    if pe_residual is not None and pe_residual > 0.01:
        components.append({"key": "puts-bid", "label": "puts bid", "points": 1,
                           "detail": f"premium {pe_residual * 100:.1f}% over implied"})

    # Fresh-flip only: a plain GEX fall on down events was a negative
    # predictor in the backtest (42.3% 15m hit, -1.51 mean); dropped.
    gex_rows = [r for r in (rows or [])
                if isinstance(r, dict) and _finite(r.get("net_gex")) is not None]
    if len(gex_rows) >= 3:
        gex_last = _finite(gex_rows[-1].get("net_gex")) or 0.0
        gex_prev = _finite(gex_rows[max(0, len(gex_rows) - 6)].get("net_gex")) or 0.0
        flipped = gex_last < 0 and any(
            (_finite(r.get("net_gex")) or 0.0) > 0 for r in gex_rows[-6:])
        if flipped:
            components.append({
                "key": "gex",
                "label": "GEX flipped negative",
                "points": 1,
                "detail": f"net GEX {gex_last:.1f} (was {gex_prev:.1f})",
            })

    rvol = max(safe_num((pressure or {}).get("last3Ratio")),
               safe_num((pressure or {}).get("lastRatio")))
    if rvol >= 1.8:
        components.append({"key": "rvol", "label": "volume expanding", "points": 1,
                           "detail": f"{rvol:.1f}× the 20-min median"})

    score = sum(c["points"] for c in components if c["points"] > 0)
    state = ("armed" if score >= PREMOVE_ARMED
             else "watch" if score >= PREMOVE_WATCH else "quiet")
    return {
        "score": score,
        "max": PREMOVE_MAX,
        "state": state,
        "components": components,
        "reasons": [c["label"] for c in components if c["points"] > 0],
    }


# ---------------------------------------------------------------------------
# recorded-session loading + event derivation
# ---------------------------------------------------------------------------

def points_for_date(date_str: str, *, data_root: Any = None) -> list[dict]:
    """10-second chain summary points for ``date_str`` (frontend OiPoint shape)."""
    if data_root is None:
        snapshots = chain10s._read_day(date_str)
    else:
        root = Path(data_root)
        live = read_jsonl(root / "nifty_chain10s" / f"{date_str}.jsonl")
        extra = read_jsonl(root / "nifty_chain10s_backfill" / f"{date_str}.jsonl")
        # Mirrors ``chain10s._read_day``: a reconstructed row is merged only
        # when it falls strictly before the first live row, so a stale
        # backfill can never duplicate or shadow live data.
        if extra:
            first_live = min((str(row.get("t") or "") for row in live), default="")
            if first_live:
                extra = [row for row in extra if str(row.get("t") or "") < first_live]
            snapshots = (sorted(live + extra, key=lambda row: str(row.get("t") or ""))
                         if extra else live)
        else:
            snapshots = live
    if not snapshots:
        return []
    summary = chain10s.summarise_snapshots(snapshots)
    points: list[dict] = []
    for row in summary:
        if not isinstance(row, dict) or not isinstance(row.get("t"), str):
            continue
        points.append({
            "t": row["t"],
            "ce": safe_num(row.get("ce_oi")),
            "pe": safe_num(row.get("pe_oi")),
            "spot": _finite(row.get("spot")),
            "cePrem": _finite(row.get("ce_prem")),
            "pePrem": _finite(row.get("pe_prem")),
        })
    return points


def load_tape(date_str: str, *, data_root: Any = None) -> list[dict]:
    """Raw tape rows for ``date_str`` via the canonical NIFTY reader."""
    if data_root is not None:
        return read_jsonl(Path(data_root) / "nifty_tape" / f"{date_str}.jsonl")
    from api.reports_api.nifty import read_tape

    return read_tape(date_str)


def read_regime(date_str: str, *, data_root: Any = None) -> Optional[dict]:
    """The recorded report's ``regime`` block (IV/RV), or ``None``."""
    root = Path(data_root) / "nifty_reports" if data_root is not None else REPORT_DIR
    path = root / f"{date_str}.json"
    try:
        with open(path) as fh:
            data = json.load(fh)
    except (OSError, ValueError, TypeError):
        return None
    regime = data.get("regime") if isinstance(data, dict) else None
    return regime if isinstance(regime, dict) else None


def _derive_events(
    points: Optional[list[dict]],
    tape_rows: Optional[list[dict]],
    regime: Optional[dict],
    score_fn: Any,
    side: str,
) -> list[dict]:
    """Spell-based derivation (T4) shared by both sides.

    Armed points form spells; gaps of up to ``SPELL_DIP_TOL`` below-threshold
    points merge into one spell. Each spell fires once, at its first point
    with ≥2 armed points and ≥``COOLDOWN_MS`` since the previous event — so a
    spell that qualifies inside the cooldown still fires at the first point
    at/after expiry while it remains armed, instead of being discarded.
    """
    clean = [p for p in (points or [])
             if isinstance(p, dict) and isinstance(p.get("t"), str) and _in_session(p["t"])]
    clean.sort(key=lambda p: str(p["t"]))

    tape = [r for r in (tape_rows or [])
            if isinstance(r, dict) and isinstance(r.get("t"), str) and _parse_ms(r["t"]) is not None]
    tape.sort(key=lambda r: str(r["t"]))
    tape_ms = [float(_parse_ms(r["t"])) for r in tape]

    prefix_cache: dict[int, tuple[list[dict], dict]] = {}
    in_spell = False
    spell_armed = 0
    spell_gap = 0
    spell_fired = False
    last_alert_ms: Optional[float] = None
    events: list[dict] = []

    for i, point in enumerate(clean):
        point_ms = _parse_ms(point["t"])
        if point_ms is None:
            continue
        count = bisect.bisect_right(tape_ms, point_ms)
        cached = prefix_cache.get(count)
        if cached is None:
            prefix = tape[:count]
            cached = (prefix, build_pressure(prefix))
            prefix_cache[count] = cached
        prefix_rows, pressure = cached

        score = score_fn(clean[:i + 1], prefix_rows, pressure, regime)
        if score["state"] != "armed":
            if in_spell:
                spell_gap += 1
                if spell_gap > SPELL_DIP_TOL:
                    in_spell = False
                    spell_armed = 0
                    spell_gap = 0
                    spell_fired = False
            continue
        if not in_spell:
            in_spell = True
            spell_armed = 0
            spell_gap = 0
            spell_fired = False
        spell_armed += 1
        spell_gap = 0
        if spell_fired or spell_armed < 2:
            continue
        if last_alert_ms is not None and point_ms - last_alert_ms < COOLDOWN_MS:
            continue
        clock = _clock(point["t"])
        if clock is None:
            continue
        spell_fired = True
        last_alert_ms = point_ms
        suffix = ":down" if side == "down" else ""
        events.append({
            "id": f"arm:{str(point['t'])[:10]}:{clock}{suffix}",
            "date": str(point["t"])[:10],
            "t": point["t"],
            "score": score["score"],
            "max": score["max"],
            "reasons": list(score["reasons"]),
            "spot": point.get("spot"),
            "phase": "historical",
            "side": side,
            "ignition": _ignition(clean, i, side),
        })

    return events


def arming_events(
    points: Optional[list[dict]],
    tape_rows: Optional[list[dict]],
    regime: Optional[dict] = None,
) -> list[dict]:
    """Derive historical upside arming events (spell trigger + cooldown).

    Points outside the 09:15-15:30 IST cash session are ignored, and the tape
    prefix used for a point only contains rows stamped at or before it.
    """
    return _derive_events(points, tape_rows, regime, score_pre_move, "up")


def arming_events_down(
    points: Optional[list[dict]],
    tape_rows: Optional[list[dict]],
    regime: Optional[dict] = None,
) -> list[dict]:
    """Derive historical downside-mirror arming events (same trigger rule).

    ``regime`` is accepted for symmetry with :func:`arming_events` and is
    ignored by the mirror score (it has no penalty component).
    """
    return _derive_events(points, tape_rows, regime, score_pre_move_down, "down")


# ---------------------------------------------------------------------------
# persistence
# ---------------------------------------------------------------------------

def events_path(date_str: str, *, data_root: Any = None) -> Path:
    base = Path(data_root) / "nifty_arming" if data_root is not None else ARMING_DIR
    return base / f"{date_str}.jsonl"


def write_events(date_str: str, events: list[dict], *, data_root: Any = None) -> Path:
    """Overwrite the day's file atomically; other dates are untouched."""
    path = events_path(date_str, data_root=data_root)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    with open(tmp, "w") as fh:
        for event in events:
            fh.write(json.dumps(event, separators=(",", ":")) + "\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)
    return path


def read_events(date_str: str, *, data_root: Any = None) -> list[dict]:
    """Parsed events for ``date_str``; corrupt lines are skipped, never raised."""
    try:
        return read_jsonl(events_path(date_str, data_root=data_root))
    except Exception:
        return []


def _same_events(left: list[dict], right: list[dict]) -> bool:
    """Content equality independent of dict key order or JSON float spelling.

    A missing ``side`` reads as ``"up"`` (legacy files predate the field), so
    an unchanged legacy day is not rewritten merely to add the field; any
    real content change — including new downside events — still rewrites.
    """
    def _canon(event: dict) -> str:
        return json.dumps({**event, "side": event.get("side", "up")},
                          sort_keys=True, separators=(",", ":"))

    return ([_canon(event) for event in left] == [_canon(event) for event in right])


def persist_arming_for_date(
    date_str: str, *, data_root: Any = None
) -> Optional[int]:
    """Recompute today's arming events and persist them if they changed.

    NOT prefix-stable: :func:`points_for_date` summarises the whole snapshot
    list via ``chain10s.summarise_snapshots`` (reference strike from the
    newest snapshot, strike set = intersection over all snapshots,
    per-strike median-of-3 peeking at *i+1*), so appending a snapshot can
    change earlier points and the events derived from them. Intraday writes
    may therefore churn — events can appear, move, change score, or
    disappear — and the EOD writer's overwrite is the final full-day
    derivation, not a guaranteed superset/prefix of an intraday file. (The
    event derivation *given* points is still prefix-shaped: point *i* scores
    ``clean[:i+1]`` against the tape prefix at or before it.)

    Returns the event count (``int``, possibly ``0``) when events were
    computed, or ``None`` when nothing was computed — chain/tape file
    missing, or no usable points — in which case any existing file is left
    untouched and callers must not treat the chain mtime as done. A computed
    empty result (points present, no events) clears a stale non-empty file:
    under the non-causal summary every earlier event can legitimately vanish.
    Raises ``RuntimeError`` on validation failure.
    """
    root = Path(data_root) if data_root is not None else DATA_ROOT
    chain_path = root / "nifty_chain10s" / f"{date_str}.jsonl"
    tape_path = root / "nifty_tape" / f"{date_str}.jsonl"
    if not (chain_path.exists() and tape_path.exists()):
        return None

    points = points_for_date(date_str, data_root=data_root)
    if not points:
        # Truncated/absent input, not a computed empty day: keep any
        # existing file and let the caller retry on the next poll.
        return None
    tape = load_tape(date_str, data_root=data_root)
    regime = read_regime(date_str, data_root=data_root)
    events = arming_events(points, tape, regime) + arming_events_down(points, tape, regime)
    events.sort(key=lambda event: (str(event.get("t") or ""), str(event.get("side") or "up")))
    errors = validate_events(events, date_str)
    if errors:
        raise RuntimeError(f"arming persist validation failed: {errors}")

    existing = read_events(date_str, data_root=data_root)
    # No empty-events guard here: points were present, so [] is a computed
    # result. The non-causal summary can legitimately un-arm every earlier
    # spell, and freezing the old file would keep events the final full-day
    # derivation no longer emits. (Truncated input is handled above by the
    # no-points None return, which never reaches this write.)
    if _same_events(events, existing):
        return len(events)
    write_events(date_str, events, data_root=data_root)
    return len(events)


def validate_events(events: list[dict], date_str: str) -> list[str]:
    """Structural checks for a written day: session, ids, score, ordering."""
    errors: list[str] = []
    seen: set[str] = set()
    prev_ms: Optional[float] = None
    for index, event in enumerate(events):
        if not isinstance(event, dict):
            errors.append(f"[{index}] not an object")
            continue
        event_id = event.get("id")
        if not isinstance(event_id, str) or not event_id.startswith(f"arm:{date_str}:"):
            errors.append(f"[{index}] bad id: {event_id!r}")
        elif event_id in seen:
            errors.append(f"[{index}] duplicate id: {event_id}")
        else:
            seen.add(event_id)
        t = event.get("t")
        if not _in_session(t):
            errors.append(f"[{index}] outside 09:15-15:30 IST: {t!r}")
        score = event.get("score")
        if not isinstance(score, int) or isinstance(score, bool) or not 0 <= score <= PREMOVE_MAX:
            errors.append(f"[{index}] score outside 0..{PREMOVE_MAX}: {score!r}")
        side = event.get("side", "up")
        if side not in ("up", "down"):
            errors.append(f"[{index}] bad side: {side!r}")
        if "ignition" in event and not isinstance(event.get("ignition"), bool):
            errors.append(f"[{index}] bad ignition: {event.get('ignition')!r}")
        ms = _parse_ms(t)
        if ms is None:
            errors.append(f"[{index}] unparseable t: {t!r}")
        elif prev_ms is not None and ms < prev_ms:
            errors.append(f"[{index}] out of chronological order")
        else:
            prev_ms = ms
    return errors
