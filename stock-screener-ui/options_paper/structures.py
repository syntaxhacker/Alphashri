"""Pure multi-leg option structure maths (no I/O, no market access).

A structure is a list of :class:`LegSpec` referencing strikes **by name**
(``ATM``, ``ATM+2``, or an absolute value). Resolution needs only the spot and
that minute's ladder, so the same spec can be priced on any recorded tick.

Payoff maths is deliberately **gross of costs**: the simulator charges the
round trip separately, per leg, and the two must not be mixed or a structure
would look cheaper than it is.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional, Sequence

#: An offset beyond this many ladder steps is a typo, not a strike request.
MAX_STRIKE_OFFSET = 12
#: Bounds qty = lots x lot_size so a UI ticket cannot overflow the DB Integer
#: column or turn the charge arithmetic into nonsense.
MAX_LOTS = 200

_ACTIONS = ("BUY", "SELL")
_OPTS = ("CE", "PE")


@dataclass(frozen=True)
class LegSpec:
    action: str          # "BUY" | "SELL"
    opt: str             # "CE" | "PE"
    strike: str          # "ATM" | "ATM+2" | "ATM-1" | "24900"
    lots: int = 1


@dataclass(frozen=True)
class ResolvedLeg:
    action: str
    opt: str
    strike: float
    lots: int
    qty: int
    entry_premium: float = 0.0


# --------------------------------------------------------------------------
# Parsing
# --------------------------------------------------------------------------
def _int_or_none(text: str) -> Optional[int]:
    text = text.strip()
    if not text or not text.isdigit():
        return None
    return int(text)


def _parse_ref(ref) -> Optional[tuple[str, float]]:
    """``(kind, value)`` for a strike reference; ``None`` when malformed.

    ``kind`` is ``"ATM"``, ``"OFFSET"`` (value = signed steps) or ``"ABS"``.
    """
    s = str(ref).strip().upper().replace(" ", "")
    if not s:
        return None
    if s == "ATM":
        return ("ATM", 0.0)
    if s.startswith("ATM+") or s.startswith("ATM-"):
        sign = 1 if s[3] == "+" else -1
        n = _int_or_none(s[4:])
        if n is None or not 0 <= n <= MAX_STRIKE_OFFSET:
            return None
        # "ATM-0" is not a thing; only an explicit positive step is valid.
        if sign < 0 and n == 0:
            return None
        return ("OFFSET", float(sign * n))
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v) or v <= 0:
        return None
    return ("ABS", v)


def parse_leg_spec(raw: dict) -> LegSpec:
    """Validate one raw leg dict into a :class:`LegSpec`.

    Raises ``ValueError`` with a message that names the offending field — the
    API surfaces it to the user, so "invalid leg" is not good enough.
    """
    if not isinstance(raw, dict):
        raise ValueError(f"leg must be an object, got {type(raw).__name__}")

    action = str(raw.get("action", "")).strip().upper()
    if action not in _ACTIONS:
        raise ValueError(f"leg action must be BUY or SELL, got {raw.get('action')!r}")

    opt = str(raw.get("opt", "")).strip().upper()
    if opt not in _OPTS:
        raise ValueError(f"leg opt must be CE or PE, got {raw.get('opt')!r}")

    strike = raw.get("strike")
    if strike is None or str(strike).strip() == "":
        raise ValueError("leg strike is required (ATM, ATM+n, ATM-n or a number)")
    if _parse_ref(strike) is None:
        raise ValueError(f"invalid leg strike {strike!r}")

    lots = raw.get("lots", 1)
    if isinstance(lots, bool):
        raise ValueError(f"leg lots must be a positive integer, got {lots!r}")
    if isinstance(lots, (int, float)) and not float(lots).is_integer():
        raise ValueError(f"leg lots must be a positive integer, got {lots!r}")
    try:
        lots_i = int(lots)
    except (TypeError, ValueError):
        raise ValueError(f"leg lots must be a positive integer, got {lots!r}") from None
    if lots_i < 1:
        raise ValueError(f"leg lots must be >= 1, got {lots!r}")
    if lots_i > MAX_LOTS:
        raise ValueError(f"leg lots must be <= {MAX_LOTS}, got {lots!r}")

    return LegSpec(action=action, opt=opt, strike=str(strike).strip(), lots=lots_i)


def leg_sign(action: str) -> int:
    """+1 for a bought leg, -1 for a sold one."""
    a = str(action).strip().upper()
    if a == "BUY":
        return 1
    if a == "SELL":
        return -1
    raise ValueError(f"leg action must be BUY or SELL, got {action!r}")


# --------------------------------------------------------------------------
# Strike resolution
# --------------------------------------------------------------------------
def _clean_ladder(ladder: Sequence[float]) -> list[float]:
    out: list[float] = []
    for k in ladder or []:
        try:
            v = float(k)
        except (TypeError, ValueError):
            continue
        if math.isfinite(v):
            out.append(v)
    return sorted(set(out))


def _atm_index(keys: list[float], spot: float) -> int:
    # A tie must go to the LOWER strike: rounding up would pick a different
    # contract than the exchange's own ATM when spot sits exactly between two.
    return min(range(len(keys)), key=lambda i: (abs(keys[i] - spot), keys[i]))


def resolve_strike(ref: str, spot: float,
                   ladder: Sequence[float]) -> Optional[float]:
    """Resolve a strike reference against this minute's real ladder.

    ``None`` means "this contract does not exist right now" — the caller must
    skip, never guess a nearby strike.
    """
    keys = _clean_ladder(ladder)
    if not keys:
        return None
    parsed = _parse_ref(ref)
    if parsed is None:
        return None
    kind, value = parsed
    try:
        spot_f = float(spot)
    except (TypeError, ValueError):
        return None

    if kind == "ATM":
        return keys[_atm_index(keys, spot_f)]
    if kind == "OFFSET":
        idx = _atm_index(keys, spot_f) + int(value)
        return keys[idx] if 0 <= idx < len(keys) else None
    for k in keys:
        if abs(k - value) < 1e-6:
            return k
    return None


def resolve_legs(specs, spot: float, ladder: Sequence[float],
                 lot_size: int) -> list[ResolvedLeg]:
    """Resolve every leg, raising when any strike is unavailable.

    Raising rather than dropping a leg is deliberate: a partially resolved
    structure is a different trade than the one the user asked for.
    """
    if lot_size <= 0:
        raise ValueError(f"lot_size must be positive, got {lot_size!r}")
    out: list[ResolvedLeg] = []
    for raw in specs or []:
        spec = parse_leg_spec(raw) if isinstance(raw, dict) else raw
        if not isinstance(spec, LegSpec):
            raise ValueError(f"leg must be a LegSpec or dict, got {type(spec).__name__}")
        strike = resolve_strike(spec.strike, spot, ladder)
        if strike is None:
            raise ValueError(
                f"strike {spec.strike!r} is not available at spot {spot:g}"
            )
        out.append(ResolvedLeg(
            action=spec.action, opt=spec.opt, strike=strike, lots=spec.lots,
            qty=spec.lots * lot_size,
        ))
    return out


# --------------------------------------------------------------------------
# Payoff
# --------------------------------------------------------------------------
def intrinsic(opt: str, strike: float, spot: float) -> float:
    """Expiry value of one option per unit."""
    o = str(opt).strip().upper()
    if o == "CE":
        return max(float(spot) - float(strike), 0.0)
    if o == "PE":
        return max(float(strike) - float(spot), 0.0)
    raise ValueError(f"opt must be CE or PE, got {opt!r}")


def payoff_at_expiry(legs: Sequence[ResolvedLeg], spot: float) -> float:
    """Structure P&L at ``spot`` in rupees, gross of costs."""
    total = 0.0
    for leg in legs or []:
        total += (leg_sign(leg.action)
                  * (intrinsic(leg.opt, leg.strike, spot) - leg.entry_premium)
                  * leg.qty)
    return total


def payoff_curve(legs: Sequence[ResolvedLeg],
                 spots: Sequence[float]) -> list[float]:
    return [payoff_at_expiry(legs, s) for s in spots or []]


def net_entry_cost(legs: Sequence[ResolvedLeg]) -> float:
    """Signed net premium in rupees: positive = debit, negative = credit."""
    return sum(leg_sign(leg.action) * leg.entry_premium * leg.qty
               for leg in legs or [])


def _linspace(lo: float, hi: float, n: int) -> list[float]:
    if n <= 1 or hi <= lo:
        return [lo]
    step = (hi - lo) / (n - 1)
    return [lo + step * i for i in range(n)]


def default_spot_range(legs: Sequence[ResolvedLeg], pct: float = 0.08,
                       n: int = 161) -> list[float]:
    """A payoff x-axis around the structure's strikes.

    The legs carry no spot, so the band is centred on the mid strike and is at
    least ``pct`` wide on each side — enough to show the wings of a condor
    without inventing a spot that was never traded.
    """
    if not legs:
        return []
    strikes = [leg.strike for leg in legs]
    lo_k, hi_k = min(strikes), max(strikes)
    mid = (lo_k + hi_k) / 2.0
    half = max((hi_k - lo_k) / 2.0, abs(float(pct)) * mid)
    lo = mid - half
    hi = mid + half
    if lo <= 0:
        # An axis cannot cross zero spot; keep the band on the positive side.
        lo = max(mid * 0.01, 0.01)
        hi = max(hi, mid * 1.5)
    return [round(x, 4) for x in _linspace(lo, hi, max(int(n), 2))]


def adaptive_spot_range(legs: Sequence[ResolvedLeg], pct: float = 0.08,
                        n: int = 161, max_expand: int = 4) -> list[float]:
    """Widen the payoff band until breakevens sit comfortably inside it.

    ``default_spot_range`` is strike-based. A 1:2 ratio spread can break even
    well beyond its strikes, so a strike-only band would silently omit that
    root from both the chart and ``breakevens()``. Expansion is bounded and
    keeps the same point count, so the payload size cannot grow.
    """
    best = default_spot_range(legs, pct=pct, n=n)
    if len(best) < 2:
        return best
    best_roots = breakevens(legs, best[0], best[-1])
    candidate = best
    for _ in range(max(0, max_expand)):
        lo, hi = candidate[0], candidate[-1]
        mid = (lo + hi) / 2.0
        half = (hi - lo) / 2.0 * 1.7
        candidate = [round(x, 4) for x in _linspace(mid - half, mid + half, n)]
        roots = breakevens(legs, candidate[0], candidate[-1])
        if len(roots) > len(best_roots):
            best, best_roots = candidate, roots
    return best


def tail_slope(legs: Sequence[ResolvedLeg]) -> float:
    """Right-tail slope d(payoff)/d(spot) as spot -> infinity (CE legs only)."""
    total = 0.0
    for leg in legs or []:
        if str(leg.opt).strip().upper() == "CE":
            total += leg_sign(leg.action) * float(leg.qty)
    return total


def _segment_roots(legs: Sequence[ResolvedLeg], kinks: Sequence[float],
                   flat_zero_endpoints: bool = True) -> list[float]:
    """Zero-crossings on the piecewise-linear payoff between sorted kinks.

    A flat-zero segment contributes its two endpoints (once, after the
    caller's dedup) instead of every sampled point inside it; the POP
    helper passes ``flat_zero_endpoints=False`` to keep its historical
    skip-flat node set (the kink nodes already mark those endpoints).
    """
    points = [float(k) for k in kinks]
    vals = [payoff_at_expiry(legs, k) for k in points]
    roots: list[float] = []
    for i in range(1, len(points)):
        a, b = points[i - 1], points[i]
        fa, fb = vals[i - 1], vals[i]
        if fa == 0.0 and fb == 0.0:
            if flat_zero_endpoints:
                roots.extend([a, b])
        elif fa == 0.0:
            roots.append(a)
        elif fb == 0.0:
            roots.append(b)
        elif (fa < 0) != (fb < 0):
            roots.append(a + ((b - a) * fa) / (fa - fb))
    return roots


def _right_edge(legs: Sequence[ResolvedLeg], spot: float) -> float:
    # Mirrors TS `analysePayoff` sentinel arithmetic exactly (optionsMath.ts):
    # finite unique strikes are the kink set; beyond the last strike the
    # payoff is `f(lastK) + tailSlope*(S-lastK)`, so the exact final-segment
    # root `rootBeyond` is known and the sentinel must sit past it — the
    # heuristic span falls short when gross CE units nearly cancel.
    legs = legs or []
    ks = sorted({float(leg.strike) for leg in legs
                 if math.isfinite(float(leg.strike))})
    last_k = ks[-1] if ks else float(spot)
    first_k = ks[0] if ks else float(spot)
    max_premium = 0.0
    max_strike = 0.0
    for leg in legs:
        if math.isfinite(float(leg.entry_premium)):
            max_premium = max(max_premium, abs(float(leg.entry_premium)))
        if math.isfinite(float(leg.strike)):
            max_strike = max(max_strike, abs(float(leg.strike)))
    span = max(last_k - first_k, max_strike, float(spot), max_premium * 2, 1.0)
    right_edge = max(last_k, float(spot), max_strike) + span
    slope = tail_slope(legs)
    if slope != 0.0 and ks:
        root_beyond = last_k - payoff_at_expiry(legs, last_k) / slope
        if math.isfinite(root_beyond) and root_beyond > last_k:
            right_edge = max(right_edge, root_beyond + span)
    return right_edge


def _push_root(roots: list[float], value: float) -> None:
    if not (value > 0) or not math.isfinite(value):
        return
    tol = 1e-9 * max(1.0, abs(value))
    if any(abs(r - value) <= tol for r in roots):
        return
    roots.append(value)


def analyse_payoff(legs: Sequence[ResolvedLeg],
                   spot: float) -> tuple[list[float], float, list[float]]:
    """(breakevens, tail slope, kink nodes) over [0, infinity) — analytic.

    Shared by ``breakevens`` callers and ``api.options_analytics`` POP: the
    kinks are spot 0, every strike and a far right sentinel (extended past
    the exact final-segment root, mirroring TS), and each segment between
    consecutive kinks is linear, so crossings are interpolated exactly
    rather than sampled. Roots are unrounded and > 0 here (POP integrates
    over them); ``breakevens`` rounds and clips to its band. BE=0 divergence
    vs TS: TS `pushRoot` drops a 0 root, while band ``breakevens`` may
    report 0.0 for a flat-zero segment reaching the band edge.
    """
    strikes: list[float] = []
    for leg in legs or []:
        strikes.append(float(leg.strike))
    ks = sorted({k for k in strikes if math.isfinite(k)})
    kinks = [0.0, *ks, _right_edge(legs, spot)]
    roots: list[float] = []
    for root in _segment_roots(legs, kinks, flat_zero_endpoints=False):
        _push_root(roots, root)
    roots.sort()
    return roots, tail_slope(legs), kinks


def breakevens(legs: Sequence[ResolvedLeg], lo: float, hi: float,
               steps: int = 800) -> list[float]:
    """Spots in ``[lo, hi]`` where the expiry payoff crosses zero, 2dp values.

    Analytic kink-segment interpolation: kinks are the band edges, spot 0
    (when inside the band) and every strike inside the band, so a narrow
    profitable band that a fixed sample grid would step over is still found.
    ``steps`` is retained for source compatibility and no longer controls
    sampling. Flat-zero segments report their endpoints once, and the list
    is capped at 8.
    """
    del steps  # analytic method has no sampling density to tune
    if not legs:
        return []
    try:
        lo_f, hi_f = float(lo), float(hi)
    except (TypeError, ValueError):
        return []
    if not (math.isfinite(lo_f) and math.isfinite(hi_f)) or hi_f <= lo_f:
        return []
    kink_set = {lo_f, hi_f}
    if lo_f < 0.0 <= hi_f:
        kink_set.add(0.0)
    for leg in legs:
        k = float(leg.strike)
        if math.isfinite(k) and lo_f <= k <= hi_f:
            kink_set.add(k)
    raw = _segment_roots(legs, sorted(kink_set))

    seen: set[float] = set()
    out: list[float] = []
    for root in sorted(raw):
        if not (lo_f <= root <= hi_f):
            continue
        r = round(float(root), 2)
        if r == 0:
            r = 0.0  # avoid -0.0 from a root an epsilon below zero
        if r in seen:
            continue
        seen.add(r)
        out.append(r)
        if len(out) >= 8:
            break
    return out


def max_profit_loss(legs: Sequence[ResolvedLeg], lo: Optional[float] = None,
                    hi: Optional[float] = None) -> tuple[Optional[float], Optional[float]]:
    """(max profit, max loss) computed analytically, ``None`` when unbounded.

    The payoff is piecewise linear with kinks at spot 0 and every strike, so
    finite extrema occur at kinks. ``lo``/``hi`` are retained for source
    compatibility and no longer clamp the answer to a sampled band. The
    right tail is unbounded exactly when its slope is non-zero: slope > 0
    makes profit unbounded (``None``), slope < 0 makes loss unbounded. The
    left tail is bounded because spot floors at 0, so a short PE's worst
    case is the finite payoff at spot 0, never ``None``.
    """
    del lo, hi  # global extrema over [0, infinity); a band edge is not an extremum
    if not legs:
        return (0.0, 0.0)
    kink_set = {0.0}
    for leg in legs:
        k = float(leg.strike)
        if math.isfinite(k):
            kink_set.add(k)
    values = [payoff_at_expiry(legs, k) for k in sorted(kink_set)]
    slope = tail_slope(legs)
    max_profit = None if slope > 0 else max(values)
    max_loss = None if slope < 0 else min(values)
    return (max_profit, max_loss)
