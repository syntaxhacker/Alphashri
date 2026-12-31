"""Shared local W / Inverse-W scanner.

Extracted from the validated MNQ report scanner
(``reports/MNQ_W_PATTERN/generate_mnq_w_report.py``) so other features can
reuse the same geometry instead of copying it:

* the scanner stage (``scan_tf``) enumerates **all ordered pivot pairs**,
  takes the central pivot as the neckline, and keeps a pair only when the two
  inner pivots are similar (<=4% of the window mean price), clear the
  timeframe-aware depth floor, sit >=55% of the depth inside the neckline,
  hold support/resistance after the second pivot, and confirm within
  ``max(25, 3 * paired_span)`` bars. A 10-bar per-variant cooldown keeps the
  best geometry (``_quality_key``).
* the enrichment stage (``enrich``) picks the local outer anchor L (nearest
  neckline close-crossing bar, else the last bar beyond the neckline), the
  right extreme R, and computes the leg envelope, compactness and Inverse-W
  outer M-symmetry gates plus the geometry-only quality grade/tier. The
  post-confirmation hold is reported as a causal quality flag (breakout
  clearance at the confirmation close), never as a gate: the bar after
  confirmation is not known when the record is emitted.

``include_gates=False`` returns the raw scanner events (the report's
``scan_tf`` output); the default ``True`` returns enriched records (the
report's ``enrich`` output minus its report-specific START filter, bracket
exit bookkeeping and MFE/MAE fields).
"""

from __future__ import annotations

import bisect
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from . import features as F
from .detectors.common import get_swings
from .detectors.reversal import _min_depth_floor

__all__ = ["scan_local_wm", "_quality_key", "QUALITY_TIERS", "quality_tier_for"]

IST = ZoneInfo("Asia/Kolkata")

# Single-source registry for the geometry-only quality classification.
# ``quality_grade`` is kept for pinned tests/API/DB consumers; ``quality_tier``
# names what the score actually measures and ``quality_label`` explains it.
QUALITY_TIERS = {
    "A+": {"tier": "PLATINUM", "meaning": "tight, symmetric, clean-wick", "min_score": 90},
    "A": {"tier": "GOLD", "meaning": "strong geometry", "min_score": 80},
    "B": {"tier": "STANDARD", "meaning": "clean tradable structure", "min_score": 65},
    "C": {"tier": "WEAK", "meaning": "loose/marginal", "min_score": 50},
    "D": {"tier": "REJECT", "meaning": "wick-dominated or poor geometry", "min_score": 0},
}


def quality_tier_for(score: int, wick_dominated: bool = False) -> dict:
    """Map a geometry score and wick override to the grade/tier fields."""
    q_score = min(int(score), 49) if wick_dominated else int(score)
    grade = "D" if wick_dominated else next(
        (g for g, spec in QUALITY_TIERS.items() if q_score >= spec["min_score"]), "D"
    )
    spec = QUALITY_TIERS[grade]
    return {
        "quality_score": q_score,
        "quality_grade": grade,
        "quality_tier": spec["tier"],
        "quality_label": spec["meaning"],
        "quality_badge": f"{spec['tier']} · {q_score}/100 ({grade})",
    }


# Scanner constants, mirrored from the report scanner (which mirrors
# chart_patterns.detectors.reversal).
_PAIR_SPAN_CAP = 180
_MAX_WAIT = 179
_WINDOW_LOOKBACK = 180
_WINDOW_MIN_BARS = 40
_OUTER_MIN_BARS = 20
_OUTER_SPAN_MULT = 2
_CONFIRM_MIN_BARS = 25
_CONFIRM_SPAN_MULT = 3
_SIM_MAX_PCT = 4.0
_MIN_SIDE_FRAC = 0.55
_COOLDOWN_BARS = 10


def _capped_pairs(pivots: list[int], cap: int):
    """Yield ``(pivots[i], pivots[j])`` with ``pivots[j] - pivots[i] <= cap``.

    Same pairs in the same order as the double comprehension, but the
    (sorted) pivot list lets the inner scan stop at the first pair past the
    cap, so the work is O(number of pairs) instead of O(len(pivots) ** 2).
    """
    m = len(pivots)
    for i in range(m):
        a = pivots[i]
        for j in range(i + 1, m):
            b = pivots[j]
            if b - a > cap:
                break
            yield a, b


def _pair_arrays(pivots: list[int], cap: int):
    """All capped pivot pairs as arrays, in the same order as _capped_pairs."""
    piv = np.asarray(pivots, dtype=np.int64)
    m = piv.size
    if m < 2:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.int64)
    ends = np.searchsorted(piv, piv + cap, side="right")
    counts = ends - np.arange(m) - 1
    counts[counts < 0] = 0
    total = int(counts.sum())
    starts = np.repeat(np.arange(m), counts)
    offsets = np.arange(total) - np.repeat(np.cumsum(counts) - counts, counts)
    return piv[starts], piv[starts + 1 + offsets]


def _vmax(mx, log, lo, hi):
    """Vectorised sparse-table max over inclusive arrays ``[lo, hi]``."""
    k = log[hi - lo + 1]
    a = mx[k, lo]
    b = mx[k, hi - (1 << k) + 1]
    return np.maximum(a, b)


def _vmin(mn, log, lo, hi):
    """Vectorised sparse-table min over inclusive arrays ``[lo, hi]``."""
    k = log[hi - lo + 1]
    a = mn[k, lo]
    b = mn[k, hi - (1 << k) + 1]
    return np.minimum(a, b)


def _prefilter_pairs(
    pivots: list[int],
    mids: list[int],
    prices: np.ndarray,
    close: np.ndarray,
    price_ext: "_SparseExtreme",
    close_ext: "_SparseExtreme",
    mids_ext: "_SparseExtreme",
    *,
    cap: int,
    min_span: int,
    n: int,
    tol_neckline: bool,
    breakout_gt: bool,
) -> list[tuple[int, int]]:
    """Capped pairs that can still yield an event, in enumeration order.

    Applies, vectorised: the span floor, a usable central pivot, the neckline,
    and the existence of a confirmation bar. Every condition is necessary for
    the scalar scan to append an event, so filtering here is exact while
    shrinking the Python loop by ~5x.
    """
    b1, b2 = _pair_arrays(pivots, cap)
    if b1.size == 0:
        return []
    keep = (b2 - b1) >= min_span
    b1, b2 = b1[keep], b2[keep]
    mids_a = np.asarray(mids, dtype=np.int64)
    plo = np.searchsorted(mids_a, b1 + 2, side="left")
    phi = np.searchsorted(mids_a, b2 - 1, side="left")
    keep = plo < phi
    b1, b2, plo, phi = b1[keep], b2[keep], plo[keep], phi[keep]
    if b1.size == 0:
        return []
    plog = price_ext._log
    if breakout_gt:
        span_ext = _vmax(price_ext._max, plog, b1, b2)
    else:
        span_ext = _vmin(price_ext._min, plog, b1, b2)
    if tol_neckline:
        mid = (b1 + b2) / 2
        k = np.searchsorted(mids_a, mid).clip(plo, phi)
        left = np.clip(k - 1, plo, phi - 1)
        right = np.clip(k, plo, phi - 1)
        choose_left = (mid - mids_a[left]) <= (mids_a[right] - mid)
        neck = prices[mids_a[np.where(choose_left, left, right)]]
    else:
        neck = span_ext
    j0 = b2 + 2
    horizon = np.maximum(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * (b2 - b1))
    j1 = np.minimum(np.minimum(n, j0 + _MAX_WAIT), b2 + horizon + 1)
    lo = j0.astype(np.int64, copy=True)
    hi = j1.astype(np.int64, copy=True)
    active = lo < hi
    clog = close_ext._log
    cmx, cmn = close_ext._max, close_ext._min
    while active.any():
        mid_i = (lo + hi) >> 1
        qlo = np.minimum(lo, n - 1)
        qhi = np.minimum(mid_i, n - 1)
        if breakout_gt:
            cond = _vmax(cmx, clog, qlo, qhi) > neck
        else:
            cond = _vmin(cmn, clog, qlo, qhi) < neck
        cond &= active
        take = active & cond
        hi = np.where(take, mid_i, hi)
        lo = np.where(active & ~cond, mid_i + 1, lo)
        active = lo < hi
    found = lo < j1
    if not found.any():
        return []
    b1, b2, neck, conf = b1[found], b2[found], neck[found], lo[found]
    # Trailing window must still contain B1/T1.
    keep = b1 >= np.maximum(0, conf + 1 - _WINDOW_LOOKBACK)
    # No intervening extreme beyond the neckline between B2/T2 and the breakout.
    if breakout_gt:
        keep &= _vmax(price_ext._max, plog, b2 + 1, conf) > neck
    else:
        keep &= _vmin(price_ext._min, plog, b2 + 1, conf) < neck
    # A local outer anchor must exist within outer_span before B1/T1.
    outer = np.maximum(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * (b2 - b1))
    rlo = np.searchsorted(mids_a, b1 - outer, side="left")
    rhi = np.searchsorted(mids_a, b1, side="left")
    has_room = rlo < rhi
    anchor_ok = np.zeros(b1.size, dtype=bool)
    if has_room.any():
        qlo = rlo[has_room]
        qhi = rhi[has_room] - 1
        mlog = mids_ext._log
        if breakout_gt:
            anchor_ok[has_room] = _vmax(mids_ext._max, mlog, qlo, qhi) > neck[has_room]
        else:
            anchor_ok[has_room] = _vmin(mids_ext._min, mlog, qlo, qhi) < neck[has_room]
    keep &= anchor_ok
    return list(zip(b1[keep].tolist(), b2[keep].tolist()))


class _SparseExtreme:
    """O(1) inclusive range max and min over a fixed array (sparse table).

    Replaces the per-pair ``h[b1:b2 + 1].max()`` / ``l[...].min()`` numpy
    reductions with a table lookup, keeping the exact float values.
    """

    __slots__ = ("_log", "_max", "_min")

    def __init__(self, values) -> None:
        v = np.asarray(values, dtype=float)
        n = v.size
        log = np.zeros(n + 1, dtype=np.intp)
        if n:
            # floor(log2(i)) exactly: frexp(i) = (m, e) with 2**(e-1) <= i < 2**e
            log[1:] = np.frexp(np.arange(1, n + 1, dtype=float))[1] - 1
        levels = int(log[n]) + 1 if n else 1
        mx = np.empty((levels, n))
        mn = np.empty((levels, n))
        mx[0] = v
        mn[0] = v
        for k in range(1, levels):
            half = 1 << (k - 1)
            m = n - (1 << k) + 1
            if m <= 0:
                break
            np.maximum(mx[k - 1, :m], mx[k - 1, half:half + m], out=mx[k, :m])
            np.minimum(mn[k - 1, :m], mn[k - 1, half:half + m], out=mn[k, :m])
        self._log = log
        self._max = mx
        self._min = mn

    def max(self, lo: int, hi: int):
        """Max over inclusive ``[lo, hi]`` (``-inf`` when empty)."""
        if lo > hi:
            return -np.inf
        k = self._log[hi - lo + 1]
        a = self._max[k, lo]
        b = self._max[k, hi - (1 << k) + 1]
        return a if a >= b else b

    def min(self, lo: int, hi: int):
        """Min over inclusive ``[lo, hi]`` (``+inf`` when empty)."""
        if lo > hi:
            return np.inf
        k = self._log[hi - lo + 1]
        a = self._min[k, lo]
        b = self._min[k, hi - (1 << k) + 1]
        return a if a <= b else b


class _RightmostGT:
    """Segment tree answering: rightmost index in ``[0, end)`` with value > x.

    Replaces the per-event ``np.flatnonzero(h[:b1] > neck)[-1]`` prefix scan
    with an O(log n) query after one O(n) build.
    """

    __slots__ = ("_size", "_tree")

    def __init__(self, values) -> None:
        v = np.asarray(values, dtype=float)
        size = 1
        while size < v.size:
            size <<= 1
        tree = np.full(2 * size, -np.inf)
        tree[size:size + v.size] = v
        level = size
        while level > 1:
            parent = level >> 1
            np.maximum(
                tree[2 * parent:2 * level:2],
                tree[2 * parent + 1:2 * level:2],
                out=tree[parent:level],
            )
            level = parent
        self._size = size
        self._tree = tree

    def rightmost_gt(self, end: int, threshold: float) -> int:
        """Rightmost ``i < end`` with ``values[i] > threshold``, or ``-1``."""
        if end <= 0:
            return -1
        tree = self._tree
        size = self._size
        i = end - 1 + size
        if tree[i] > threshold:
            return end - 1
        # Climb from the last leaf; each left sibling covers the range
        # immediately to the left of the current node.
        while i > 1:
            if i & 1:
                node = i - 1
                if tree[node] > threshold:
                    while node < size:
                        node <<= 1
                        if tree[node + 1] > threshold:
                            node += 1
                    return node - size
            i >>= 1
        return -1


def _atr_prefix(df: pd.DataFrame, period: int = 14) -> np.ndarray:
    """ATR at every bar: ``out[i] == F.atr_value(df.iloc[:i + 1], period)``.

    The ATR is a causal Wilder EWM seeded at bar 0, so the value at bar ``i``
    is identical on the full frame and on the prefix. The fallback branch
    (non-finite / non-positive ATR) is reproduced from the prefix's trailing
    high-low range exactly. Computing it once removes the O(n) prefix ATR
    recomputation that dominated the scan.
    """
    n = len(df)
    if n == 0:
        return np.empty(0, dtype=float)
    values = np.asarray(F.atr(df, period), dtype=float)
    out = values.copy()
    bad = ~np.isfinite(out) | (out <= 0)
    if bad.any():
        rng = df["high"].to_numpy(float) - df["low"].to_numpy(float)
        for i in np.flatnonzero(bad):
            val = float(rng[max(0, i + 1 - period):i + 1].mean())
            out[i] = val if np.isfinite(val) and val >= 0 else 0.0
    return out


def _window_mean(close: np.ndarray, start: int, end: int) -> float:
    """``F.window_mean`` for a normalised frame, without the pandas round-trip."""
    values = close[start:end + 1]
    value = float(values.mean())
    if not np.isfinite(value) and bool(np.isnan(values).any()):
        value = float(np.nanmean(values))
    return value


def _nearest_pivot(
    pivots: list[int], lo: int, hi: int, mid: float, prices: np.ndarray,
    target: float | None = None,
) -> int | None:
    """Pivot in ``pivots[lo:hi]`` closest to ``mid`` (ties keep the lower one).

    Equivalent to ``max(candidates, key=symmetry)`` over the ascending list,
    optionally restricted to ``abs(prices[p] - target) <= 1e-6``. The symmetry
    key rises monotonically towards the midpoint on each side, so the closest
    candidate wins.
    """
    k = bisect.bisect_left(pivots, mid, lo, hi)
    i, j = k - 1, k
    while i >= lo or j < hi:
        if j >= hi or (i >= lo and mid - pivots[i] <= pivots[j] - mid):
            cand = pivots[i]
            i -= 1
        else:
            cand = pivots[j]
            j += 1
        if target is None or abs(float(prices[cand]) - target) <= 1e-6:
            return cand
    return None


def _prefix_window(conf: int) -> tuple[int, int] | None:
    """``window_slice(df.iloc[:conf + 1], _WINDOW_LOOKBACK, _WINDOW_MIN_BARS)``."""
    n = conf + 1
    start = max(0, n - _WINDOW_LOOKBACK)
    end = n - 1
    if end - start + 1 < _WINDOW_MIN_BARS:
        return None
    return start, end


def _ist_str(ts) -> str:
    """Timestamp as an IST string, whatever tz the input frame carried."""
    stamp = ts if isinstance(ts, pd.Timestamp) else pd.Timestamp(ts)
    if stamp.tzinfo is not None and stamp.tzinfo is not IST:
        stamp = stamp.tz_convert(IST)
    return str(stamp)


def _ist_strings(index) -> list[str] | None:
    """``[_ist_str(ts) for ts in index]`` in one vectorised pass, or None.

    Per-element Timestamp boxing is unusually expensive, so the enrichment
    stage formats the whole index once. Returns None for anything the fast
    path cannot reproduce exactly (sub-second stamps, non-datetime index).
    """
    if not isinstance(index, pd.DatetimeIndex):
        return None
    try:
        aware = index.tz is not None
        conv = index.tz_convert(IST) if aware else index
        mult = {"ns": 1, "us": 1000, "ms": 1000000, "s": 1000000000}.get(
            str(getattr(conv, "unit", "ns")), 1
        )
        if conv.size and bool((conv.asi8 % (1000000000 // mult)).any()):
            return None
        raw = np.datetime_as_string(conv.tz_localize(None).to_numpy(), unit="s")
        suffix = "+05:30" if aware else ""
        return [s.replace("T", " ") + suffix for s in raw]
    except Exception:
        return None


def _quality_key(r: dict):
    """Geometry quality, higher is better: primarily min_side_frac (both
    legs deep/high relative to neckline), then tighter sim_pct, then leg
    symmetry, then larger depth. Used for the scanner cooldown."""
    return (
        float(r.get("min_side_frac", 0.0)),
        -float(r.get("sim_pct", float("inf"))),
        float(r.get("leg_symmetry", 0.0)),
        float(r.get("depth", 0.0)),
    )


def _compact_gate_pass(r: dict, conf_delay_grace: int = 0) -> bool:
    """Compact/local geometry gate (both directions; bar-based, per
    timeframe): outer leg <=24 bars, paired span <=20 bars, confirmation
    delay <= max(12, paired_span) + grace bars, total span <=48, and no gap
    >4.0h between consecutive bars from L to confirmation.

    ``conf_delay_grace=0`` is the legacy report policy; the improved policy
    uses 2 so a breakout one or two bars past the cap still charts.
    """
    try:
        ol = int(r["outer_leg"])
        ps = int(r["paired_span"])
        cd = int(r["conf_delay"])
        gap_h = float(r.get("max_gap_hours", 0.0))
    except (KeyError, TypeError, ValueError):
        return False
    return (ol <= 24 and ps <= 20 and cd <= max(12, ps) + int(conf_delay_grace)
            and (ol + ps + cd) <= 48 and gap_h <= 4.0)


def _outer_gate_pass(r: dict, outer_pct_max: float = 0.20) -> bool:
    """Outer-shoulder symmetry gate (Inverse-W charting; raw confirmed
    events are kept regardless): outer price levels within ``outer_pct_max``
    percent of each other (outer_pct), and each shoulder beyond the neckline
    by 1-100% of pattern depth for W peaks / 2-100% for Inverse-W troughs
    (L_frac/R_frac). 0.20 is the legacy report value; the improved policy
    uses 0.35.
    """
    try:
        lf = float(r["L_frac"])
        rf = float(r["R_frac"])
        if "outer_pct" in r:
            op = float(r["outer_pct"])
        else:
            _lp = float(r["L_price"])
            _rp = float(r["R_price"])
            op = abs(_lp - _rp) / ((_lp + _rp) / 2) * 100 if (_lp + _rp) > 0 else float("inf")
    except (KeyError, TypeError, ValueError):
        return False
    _min_frac = 0.01 if (r.get("direction") == 1 or r.get("variant") == "W") else 0.02
    return _min_frac <= lf <= 1.00 and _min_frac <= rf <= 1.00 and op <= float(outer_pct_max)


def _scan_raw(
    df: pd.DataFrame,
    tf: str,
    min_span: int,
    neckline_tol: float | str | None = None,
    atr_arr: np.ndarray | None = None,
) -> list[dict]:
    """Structural causal detector mirroring the report's ``scan_tf``.

    ``min_span`` is the minimum B1->B2 span (the report uses 6; the default 4
    is two 2-bar inner legs). The cooldown at the end is per variant.

    ``neckline_tol=None`` keeps the legacy rule: the neckline is the span
    extreme and the central pivot must equal it exactly. A number (or
    ``"auto"`` = ``max(0.0005*mean_price, 0.1*ATR)``) instead makes the
    central pivot itself the neckline and lets the span extreme overshoot it
    by at most that tolerance (exported as ``neck_overshoot``).
    """
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    ph_all, pl_all = get_swings(df, {})
    ph = [i for i, _ in ph_all]
    pl = [i for i, _ in pl_all]
    n = len(df)
    events: list[dict] = []
    if atr_arr is None:
        atr_arr = _atr_prefix(df)
    _h_ext = _SparseExtreme(h)
    _l_ext = _SparseExtreme(l)
    _c_ext = _SparseExtreme(c)
    # Pivot-restricted extremes: rightmost swing high above / swing low below.
    _hp = np.full(n, -np.inf)
    _hp[ph] = h[ph]
    _lp = np.full(n, np.inf)
    _lp[pl] = l[pl]
    _hp_gt = _RightmostGT(_hp)
    _lp_gt = _RightmostGT(-_lp)
    _ph_h_ext = _SparseExtreme(h[ph])
    _pl_l_ext = _SparseExtreme(l[pl])
    # Local O(1) range queries: closure lookups are much cheaper than the
    # method dispatch these replace in the hot pair loops.
    _h_lg, _h_mx = _h_ext._log, _h_ext._max
    _l_lg, _l_mn = _l_ext._log, _l_ext._min
    _c_lg, _c_mx, _c_mn = _c_ext._log, _c_ext._max, _c_ext._min
    _ph_lg, _ph_mx = _ph_h_ext._log, _ph_h_ext._max
    _pl_lg, _pl_mn = _pl_l_ext._log, _pl_l_ext._min

    def _hmax(lo, hi):
        k = _h_lg[hi - lo + 1]
        a = _h_mx[k, lo]
        b = _h_mx[k, hi - (1 << k) + 1]
        return a if a >= b else b

    def _lmin(lo, hi):
        k = _l_lg[hi - lo + 1]
        a = _l_mn[k, lo]
        b = _l_mn[k, hi - (1 << k) + 1]
        return a if a <= b else b

    def _cmax(lo, hi):
        k = _c_lg[hi - lo + 1]
        a = _c_mx[k, lo]
        b = _c_mx[k, hi - (1 << k) + 1]
        return a if a >= b else b

    def _cmin(lo, hi):
        k = _c_lg[hi - lo + 1]
        a = _c_mn[k, lo]
        b = _c_mn[k, hi - (1 << k) + 1]
        return a if a <= b else b

    def _phmax(lo, hi):
        k = _ph_lg[hi - lo + 1]
        a = _ph_mx[k, lo]
        b = _ph_mx[k, hi - (1 << k) + 1]
        return a if a >= b else b

    def _plmin(lo, hi):
        k = _pl_lg[hi - lo + 1]
        a = _pl_mn[k, lo]
        b = _pl_mn[k, hi - (1 << k) + 1]
        return a if a <= b else b

    # ---- W: two swing lows, central swing high -------------------------
    for b1, b2 in _prefilter_pairs(
        pl, ph, h, c, _h_ext, _c_ext, _ph_h_ext,
        cap=_PAIR_SPAN_CAP, min_span=min_span, n=n,
        tol_neckline=neckline_tol is not None, breakout_gt=True,
    ):
        if b2 - b1 < min_span:
            continue
        _mid = (b1 + b2) / 2
        _plo = bisect.bisect_left(ph, b1 + 2)
        _phi = bisect.bisect_left(ph, b2 - 1)
        if _plo >= _phi:
            continue
        _span_hi = _hmax(b1, b2)
        if neckline_tol is None:
            neck = _span_hi
            if _phmax(_plo, _phi - 1) < neck - 1e-6:
                continue
            # p only shapes the recorded event under the legacy neckline, so
            # it is resolved lazily at the append below.
            p = None
        else:
            # Central pivot itself sets the neckline; among candidates prefer
            # the most leg-symmetric one (nearest the midpoint).
            p = _nearest_pivot(ph, _plo, _phi, _mid, h)
            neck = float(h[p])
        neck_overshoot = _span_hi - neck
        base = min(l[b1], l[b2])
        if _lmin(b1, b2) < base * (1 - 1e-4):
            continue
        paired_span = b2 - b1
        outer_span = max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * paired_span)
        conf_horizon = max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * paired_span)
        # B2 is only knowable after two right-hand pivot bars; a first
        # breakout after the horizon is expired, not a confirmation.
        _j0 = b2 + 2
        _j1 = min(n, b2 + 2 + _MAX_WAIT, b2 + conf_horizon + 1)
        if _j1 <= _j0 or _cmax(_j0, _j1 - 1) <= neck:
            continue
        _seg = c[_j0:_j1]
        conf = _j0 + int(np.argmax(_seg > neck))
        win = _prefix_window(conf)
        if win is None:
            continue
        st, en = win
        if b1 < st:
            continue
        # Local left anchor: nearest swing high beyond the neckline within
        # outer_span before B1.
        li = _hp_gt.rightmost_gt(b1, neck)
        if li < 0 or li < b1 - outer_span:
            continue
        if _hmax(b2 + 1, conf) <= neck:
            continue
        mp = _window_mean(c, st, en)
        atr = float(atr_arr[conf])
        if neckline_tol is not None:
            _ntol = max(0.0005 * mp, 0.1 * atr) if neckline_tol == "auto" else float(neckline_tol)
            if neck_overshoot > _ntol:
                continue
        sim = abs(l[b1] - l[b2]) / mp * 100
        if sim > _SIM_MAX_PCT:
            continue
        depth = neck - base
        if depth <= _min_depth_floor({"timeframe": tf}, atr, mp):
            continue
        if depth <= 0:
            continue
        # Geometry guard: the higher bottom must also sit deep (pair
        # difference <= 0.45*depth), otherwise the legs are not similar.
        min_side_frac = (neck - max(float(l[b1]), float(l[b2]))) / depth
        if min_side_frac < _MIN_SIDE_FRAC:
            continue
        diff_depth = abs(float(l[b1]) - float(l[b2])) / depth
        if b1 - st > 2 and _hmax(st, b1) < base + 0.45 * depth:
            continue
        # Support must hold after B2 until breakout, measured from B2 itself
        # (not min(B1,B2)): allow only small noise.
        tol = max(0.0005 * mp, 0.1 * atr)
        # Left leg must not undercut B1: B1 is that leg's bottom.
        if _lmin(li, b1) < float(l[b1]) - tol:
            continue
        if _lmin(b2, conf) < float(l[b2]) - tol:
            continue
        if p is None:
            p = _nearest_pivot(ph, _plo, _phi, _mid, h, neck)
        events.append({
            "tf": tf, "variant": "W", "direction": 1,
            "b1": b1, "p": p, "b2": b2, "conf": conf, "L_idx": li,
            "neck": neck, "neck_overshoot": neck_overshoot, "base": base,
            "depth": depth, "sim_pct": sim,
            "min_side_frac": min_side_frac, "diff_depth": diff_depth,
            "paired_span": paired_span, "outer_span": outer_span,
            "conf_horizon": conf_horizon, "conf_delay": conf - b2,
            "leg_l": p - b1, "leg_r": b2 - p,
            "leg_symmetry": min(p - b1, b2 - p) / max(p - b1, b2 - p),
        })

    # ---- Inverse W: two swing highs, central swing low -----------------
    for t1, t2 in _prefilter_pairs(
        ph, pl, l, c, _l_ext, _c_ext, _pl_l_ext,
        cap=_PAIR_SPAN_CAP, min_span=min_span, n=n,
        tol_neckline=neckline_tol is not None, breakout_gt=False,
    ):
        if t2 - t1 < min_span:
            continue
        _mid = (t1 + t2) / 2
        _plo = bisect.bisect_left(pl, t1 + 2)
        _phi = bisect.bisect_left(pl, t2 - 1)
        if _plo >= _phi:
            continue
        _span_lo = _lmin(t1, t2)
        if neckline_tol is None:
            neck = _span_lo
            if _plmin(_plo, _phi - 1) > neck + 1e-6:
                continue
            p = None
        else:
            p = _nearest_pivot(pl, _plo, _phi, _mid, l)
            neck = float(l[p])
        neck_overshoot = neck - _span_lo
        top = max(h[t1], h[t2])
        if _hmax(t1, t2) > top * (1 + 1e-4):
            continue
        paired_span = t2 - t1
        outer_span = max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * paired_span)
        conf_horizon = max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * paired_span)
        _j0 = t2 + 2
        _j1 = min(n, t2 + 2 + _MAX_WAIT, t2 + conf_horizon + 1)
        if _j1 <= _j0 or _cmin(_j0, _j1 - 1) >= neck:
            continue
        _seg = c[_j0:_j1]
        conf = _j0 + int(np.argmax(_seg < neck))
        win = _prefix_window(conf)
        if win is None:
            continue
        st, en = win
        if t1 < st:
            continue
        # Local left anchor: nearest swing low below the neckline within
        # outer_span before T1.
        li = _lp_gt.rightmost_gt(t1, -neck)
        if li < 0 or li < t1 - outer_span:
            continue
        if _lmin(t2 + 1, conf) >= neck:
            continue
        mp = _window_mean(c, st, en)
        atr = float(atr_arr[conf])
        if neckline_tol is not None:
            _ntol = max(0.0005 * mp, 0.1 * atr) if neckline_tol == "auto" else float(neckline_tol)
            if neck_overshoot > _ntol:
                continue
        sim = abs(h[t1] - h[t2]) / mp * 100
        if sim > _SIM_MAX_PCT:
            continue
        depth = top - neck
        if depth <= _min_depth_floor({"timeframe": tf}, atr, mp):
            continue
        if depth <= 0:
            continue
        # Geometry guard: the lower top must also sit high (pair difference
        # <= 0.45*depth), otherwise the legs are not similar.
        min_side_frac = (min(float(h[t1]), float(h[t2])) - neck) / depth
        if min_side_frac < _MIN_SIDE_FRAC:
            continue
        diff_depth = abs(float(h[t1]) - float(h[t2])) / depth
        if t1 - st > 2 and _lmin(st, t1) > top - 0.45 * depth:
            continue
        # Resistance must hold after T2 until breakdown, measured from T2
        # itself (not max(T1,T2)): a higher high after T2 kills the M.
        tol = max(0.0005 * mp, 0.1 * atr)
        # Left leg must not exceed T1: T1 is that leg's top.
        if _hmax(li, t1) > float(h[t1]) + tol:
            continue
        if _hmax(t2, conf) > float(h[t2]) + tol:
            continue
        if p is None:
            p = _nearest_pivot(pl, _plo, _phi, _mid, l, neck)
        events.append({
            "tf": tf, "variant": "Inverse W", "direction": -1,
            "b1": t1, "p": p, "b2": t2, "conf": conf, "L_idx": li,
            "neck": neck, "neck_overshoot": neck_overshoot, "base": top,
            "depth": depth, "sim_pct": sim,
            "min_side_frac": min_side_frac, "diff_depth": diff_depth,
            "paired_span": paired_span, "outer_span": outer_span,
            "conf_horizon": conf_horizon, "conf_delay": conf - t2,
            "leg_l": p - t1, "leg_r": t2 - p,
            "leg_symmetry": min(p - t1, t2 - p) / max(p - t1, t2 - p),
        })

    # 10-bar cooldown per variant. Within the window keep the best GEOMETRY
    # (not merely the largest depth): a later/better candidate replaces the
    # kept one, a worse one is dropped.
    kept: list[dict] = []
    by_variant: dict[str, list[dict]] = {"W": [], "Inverse W": []}
    for r in sorted(events, key=lambda x: x["conf"]):
        lst = by_variant[r["variant"]]
        if lst and r["conf"] < lst[-1]["conf"] + _COOLDOWN_BARS:
            if _quality_key(r) > _quality_key(lst[-1]):
                lst[-1] = r
            continue
        lst.append(r)
    for lst in by_variant.values():
        kept.extend(lst)
    kept.sort(key=lambda r: r["conf"])
    return kept


def _enrich_one(
    df: pd.DataFrame,
    r: dict,
    conf_delay_grace: int = 0,
    outer_pct_max: float = 0.20,
    atr_arr: np.ndarray | None = None,
    extremes: tuple["_RightmostGT", "_RightmostGT", "_SparseExtreme", "_SparseExtreme"]
    | None = None,
    time_strs: list[str] | None = None,
) -> dict | None:
    """One raw event -> enriched record (report ``enrich`` geometry/gates).

    Returns ``None`` for events the report drops before recording: no outer
    candidate, no right extreme, or a non-monotonic L < B1 < P < B2 < R.
    """
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    o = df["open"].to_numpy(float)
    _idx_ns = df.index.asi8
    # asi8 is in the index's resolution (ns/us/ms/s); scale to nanoseconds so
    # the gap matches Timedelta.total_seconds() exactly.
    _idx_mult = {"ns": 1, "us": 1000, "ms": 1000000, "s": 1000000000}.get(
        str(getattr(df.index, "unit", "ns")), 1
    )
    conf = r["conf"]
    direction = r["direction"]
    b1, p, b2 = r["b1"], r["p"], r["b2"]
    if time_strs is None:
        time_strs = [_ist_str(ts) for ts in df.index]
    conf_time = time_strs[conf]
    if atr_arr is None:
        atr_arr = _atr_prefix(df)
    if extremes is None:
        extremes = (_RightmostGT(h), _RightmostGT(-l),
                    _SparseExtreme(h), _SparseExtreme(l))
    _high_gt, _low_gt, _h_ext, _l_ext = extremes
    # Local left shoulder: nearest neckline close-crossing bar before
    # B1/T1 within outer_span (W: close back below neck, high > neck; IW
    # mirror), else fallback to the last bar beyond the neckline.
    _outer_span = int(r.get("outer_span", max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * (b2 - b1))))
    _win = _prefix_window(conf)
    _tol = max(0.0005 * float(h[b1]), 0.5)
    if _win is not None:
        _st, _en = _win
        _tol = max(0.0005 * _window_mean(c, _st, _en),
                   0.1 * float(atr_arr[conf]))
    _pp0 = float(h[p]) if direction == 1 else float(l[p])
    _depth0 = float(r["depth"])

    def _cand_ok(_li_c, _rp_c):
        """(envelope_pass, chartable) for a candidate local L."""
        if direction == 1:
            _lp_c = float(h[_li_c])
            _env = bool(_l_ext.min(_li_c, b1) >= float(l[b1]) - _tol)
            _lf = (_lp_c - _pp0) / _depth0 if _depth0 > 0 else 0.0
            _rf = (_rp_c - _pp0) / _depth0 if _depth0 > 0 else 0.0
        else:
            _lp_c = float(l[_li_c])
            _env = bool(_h_ext.max(_li_c, b1) <= float(h[b1]) + _tol)
            _lf = (_pp0 - _lp_c) / _depth0 if _depth0 > 0 else 0.0
            _rf = (_pp0 - _rp_c) / _depth0 if _depth0 > 0 else 0.0
        _op_c = abs(_lp_c - _rp_c) / ((_lp_c + _rp_c) / 2) * 100 if (_lp_c + _rp_c) > 0 else float("inf")
        _ogp_c = _outer_gate_pass({"L_frac": _lf, "R_frac": _rf, "outer_pct": _op_c,
                                   "direction": direction, "variant": r.get("variant")},
                                  outer_pct_max)
        _raw = _idx_ns[_li_c:conf + 1]
        _gap_c = (float(int(np.diff(_raw).max()) * _idx_mult) / 1e9 / 3600.0
                  if _raw.size > 1 else 0.0)
        _comp_c = _compact_gate_pass({"outer_leg": int(b1 - _li_c),
                                      "paired_span": int(b2 - b1),
                                      "conf_delay": int(conf - b2),
                                      "max_gap_hours": _gap_c}, conf_delay_grace)
        return _env, bool(_env and _comp_c and (direction == 1 or _ogp_c))

    if direction == 1:
        b1p, pp, b2p = float(l[b1]), float(h[p]), float(l[b2])
        right_cands = list(range(b2 + 1, conf + 1))
        _last = _high_gt.rightmost_gt(b1, r["neck"])
        if _last < 0 or not right_cands:
            return None
        _cross = None
        for _j in range(b1 - 1, max(0, b1 - _outer_span) - 1, -1):
            if _j > 0 and c[_j] < r["neck"] <= c[_j - 1] and h[_j] > r["neck"]:
                _cross = int(_j)
                break
        _cands = ([_cross] if _cross is not None else []) + ([_last] if _last != _cross else [])
        ri = max(right_cands, key=lambda i: float(h[i]))
        rp = float(h[ri])
        li = _cands[0]
        _envelope_pass = False
        for _cnd in _cands:
            _env_c, _ok_c = _cand_ok(_cnd, rp)
            if _cnd == li:
                _envelope_pass = _env_c
            if _ok_c:
                li = _cnd
                _envelope_pass = True
                break
        lp = float(h[li])
        if not (li < b1 < p < b2 < ri <= conf):
            return None
    else:
        b1p, pp, b2p = float(h[b1]), float(l[p]), float(h[b2])
        right_cands = list(range(b2 + 1, conf + 1))
        _last = _low_gt.rightmost_gt(b1, -r["neck"])
        if _last < 0 or not right_cands:
            return None
        _cross = None
        for _j in range(b1 - 1, max(0, b1 - _outer_span) - 1, -1):
            if _j > 0 and c[_j] > r["neck"] >= c[_j - 1] and l[_j] < r["neck"]:
                _cross = int(_j)
                break
        _cands = ([_cross] if _cross is not None else []) + ([_last] if _last != _cross else [])
        ri = min(right_cands, key=lambda i: float(l[i]))
        rp = float(l[ri])
        li = _cands[0]
        _envelope_pass = False
        for _cnd in _cands:
            _env_c, _ok_c = _cand_ok(_cnd, rp)
            if _cnd == li:
                _envelope_pass = _env_c
            if _ok_c:
                li = _cnd
                _envelope_pass = True
                break
        lp = float(l[li])
        if not (li < b1 < p < b2 < ri <= conf):
            return None

    # Fixed 1:2 bracket plan: entry = confirmation close, stop = B2/T2 pivot,
    # target = entry +/- 2*risk.
    close_conf = float(c[conf])
    stop_price = float(b2p)
    risk_points = abs(close_conf - stop_price)
    target = close_conf + 2 * risk_points if direction == 1 else close_conf - 2 * risk_points
    # Outer shoulder fractions of pattern depth (display gate inputs).
    _depth_r = float(r["depth"])
    if direction == 1:
        _l_frac = (lp - pp) / _depth_r if _depth_r > 0 else 0.0
        _r_frac = (rp - pp) / _depth_r if _depth_r > 0 else 0.0
    else:
        _l_frac = (pp - lp) / _depth_r if _depth_r > 0 else 0.0
        _r_frac = (pp - rp) / _depth_r if _depth_r > 0 else 0.0
    _outer_diff = abs(_l_frac - _r_frac)
    _outer_pct = abs(lp - rp) / ((lp + rp) / 2) * 100 if (lp + rp) > 0 else float("inf")
    _ogp = _outer_gate_pass({"L_frac": _l_frac, "R_frac": _r_frac, "outer_pct": _outer_pct,
                             "direction": direction, "variant": r.get("variant")},
                            outer_pct_max)
    # Charting rule: compact/local structure (both directions) AND
    # (every confirmed W | Inverse-W outer M-symmetry gate _ogp).
    _seg_ns = _idx_ns[li:conf + 1]
    _max_gap_h = (float(int(np.diff(_seg_ns).max()) * _idx_mult) / 1e9 / 3600.0
                  if _seg_ns.size > 1 else 0.0)
    _compact = _compact_gate_pass({"outer_leg": int(b1 - li),
                                   "paired_span": int(b2 - b1),
                                   "conf_delay": int(conf - b2),
                                   "max_gap_hours": _max_gap_h}, conf_delay_grace)
    # Hold at the decision bar (causal): when the record is emitted at the
    # confirmation close the next bar is unknown, so the only hold evidence is
    # that this close cleared the neckline by the tolerance. The next-bar
    # crossback check belongs to the entry path, where the fill bar is known.
    _hold_tol = max(0.0005 * float(r["neck"]), 0.1 * float(atr_arr[conf]))
    _post_close = close_conf
    _post_hold = bool(
        (_post_close - float(r["neck"]) >= _hold_tol) if direction == 1
        else (float(r["neck"]) - _post_close >= _hold_tol))
    _chart_gate_pass = bool(_compact and _envelope_pass and (direction == 1 or _ogp))
    # Geometry-only quality score (no returns/target-hit inputs).
    _span_bars = int((b1 - li) + (b2 - b1) + (conf - b2))
    _side_sc = min(1.0, float(r.get("min_side_frac", 0.0)) / 0.80)
    _tight_sc = max(0.0, 1.0 - min(float(r.get("sim_pct", 999.0)), 1.0))
    _compact_sc = max(0.0, 1.0 - _span_bars / 60.0)
    _outer_sc = 1.0 if direction == 1 else max(0.0, 1.0 - min(1.0, _outer_pct / 0.5))
    # Wick quality of the 5 pivot bars: extreme wick beyond the body as a
    # fraction of range (high-type: upper wick; low-type: lower wick).
    _piv_types = (["high", "low", "high", "low", "high"] if direction == 1
                  else ["low", "high", "low", "high", "low"])
    _wicks = []
    for _pidx, _ptype in zip([li, b1, p, b2, ri], _piv_types):
        _rng = float(h[_pidx] - l[_pidx])
        if _rng <= 0:
            _wicks.append(0.0)
        elif _ptype == "high":
            _wicks.append(max(0.0, (float(h[_pidx]) - max(float(o[_pidx]), float(c[_pidx]))) / _rng))
        else:
            _wicks.append(max(0.0, (min(float(o[_pidx]), float(c[_pidx])) - float(l[_pidx])) / _rng))
    _avg_wick = float(sum(_wicks) / len(_wicks)) if _wicks else 0.0
    _max_wick = float(max(_wicks)) if _wicks else 0.0
    _wick_sc = max(0.0, 1.0 - min(1.0, _avg_wick / 0.50))
    _q_raw = 100 * (0.35 * _side_sc + 0.30 * _tight_sc
                    + 0.10 * _compact_sc + 0.10 * _outer_sc
                    + 0.15 * _wick_sc)
    _q_raw_score = int(round(max(0.0, min(100.0, _q_raw))))
    _wick_dom = bool(_avg_wick >= 0.40 and _max_wick >= 0.65)
    _qt = quality_tier_for(_q_raw_score, _wick_dom)

    idx = df.index
    return {
        "variant": r["variant"],
        "direction": direction,
        "tf": r["tf"],
        "L_idx": li, "b1": b1, "p": p, "b2": b2, "R_idx": ri,
        "conf": conf, "conf_idx": conf,
        "L_time": time_strs[li],
        "b1_time": time_strs[b1],
        "p_time": time_strs[p],
        "b2_time": time_strs[b2],
        "R_time": time_strs[ri],
        "conf_time": conf_time,
        "L_price": round(lp, 2),
        "b1_price": round(b1p, 2),
        "p_price": round(pp, 2),
        "b2_price": round(b2p, 2),
        "R_price": round(rp, 2),
        "conf_close": round(close_conf, 2),
        "neck": round(float(r["neck"]), 2),
        "neck_overshoot": round(float(r.get("neck_overshoot", 0.0)), 3),
        "base": float(r["base"]),
        "depth": float(r["depth"]),
        "depth_pct": round(r["depth"] / float(r["base"]) * 100, 3),
        "sim_pct": round(float(r["sim_pct"]), 3),
        "min_side_frac": round(float(r.get("min_side_frac", 0.0)), 3),
        "diff_depth": round(float(r.get("diff_depth", 0.0)), 3),
        "leg_l": int(r.get("leg_l", p - b1)),
        "leg_r": int(r.get("leg_r", b2 - p)),
        "leg_symmetry": round(float(r.get("leg_symmetry", 0.0)), 3),
        "paired_span": int(b2 - b1),
        "outer_span": int(_outer_span),
        "outer_leg": int(b1 - li),
        "conf_horizon": int(r.get("conf_horizon", max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * (b2 - b1)))),
        "conf_delay": int(conf - b2),
        "L_frac": round(float(_l_frac), 3),
        "R_frac": round(float(_r_frac), 3),
        "outer_diff": round(float(_outer_diff), 3),
        "outer_pct": round(float(_outer_pct), 3),
        "outer_gate_pass": bool(_ogp),
        "compact_gate_pass": bool(_compact),
        "max_gap_hours": round(float(_max_gap_h), 3),
        "span_bars": int(_span_bars),
        "post_confirm_close": round(float(_post_close), 2),
        "post_hold_pass": bool(_post_hold),
        "envelope_pass": bool(_envelope_pass),
        "chart_gate_pass": bool(_chart_gate_pass),
        "quality_score": int(_qt["quality_score"]),
        "quality_grade": _qt["quality_grade"],
        "quality_tier": _qt["quality_tier"],
        "quality_label": _qt["quality_label"],
        "quality_raw_score": int(_q_raw_score),
        "avg_wick": round(float(_avg_wick), 3),
        "max_wick": round(float(_max_wick), 3),
        "wick_dominated": bool(_wick_dom),
        "target": round(float(target), 2),
    }


def _raw_record(df: pd.DataFrame, r: dict) -> dict:
    """Scanner-stage record with IST times and display prices."""
    idx = df.index
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    li = r["L_idx"]
    lp = float(h[li]) if r["direction"] == 1 else float(l[li])
    b1p = float(l[r["b1"]]) if r["direction"] == 1 else float(h[r["b1"]])
    pp = float(h[r["p"]]) if r["direction"] == 1 else float(l[r["p"]])
    b2p = float(l[r["b2"]]) if r["direction"] == 1 else float(h[r["b2"]])
    return {
        "variant": r["variant"],
        "direction": r["direction"],
        "tf": r["tf"],
        "L_idx": li, "b1": r["b1"], "p": r["p"], "b2": r["b2"],
        "conf": r["conf"], "conf_idx": r["conf"],
        "L_time": _ist_str(idx[li]),
        "b1_time": _ist_str(idx[r["b1"]]),
        "p_time": _ist_str(idx[r["p"]]),
        "b2_time": _ist_str(idx[r["b2"]]),
        "conf_time": _ist_str(idx[r["conf"]]),
        "L_price": round(lp, 2),
        "b1_price": round(b1p, 2),
        "p_price": round(pp, 2),
        "b2_price": round(b2p, 2),
        "conf_close": round(float(c[r["conf"]]), 2),
        "neck": round(float(r["neck"]), 2),
        "neck_overshoot": round(float(r.get("neck_overshoot", 0.0)), 3),
        "base": float(r["base"]),
        "depth": float(r["depth"]),
        "depth_pct": round(r["depth"] / float(r["base"]) * 100, 3),
        "sim_pct": round(float(r["sim_pct"]), 3),
        "min_side_frac": round(float(r["min_side_frac"]), 3),
        "diff_depth": round(float(r["diff_depth"]), 3),
        "leg_l": int(r["leg_l"]),
        "leg_r": int(r["leg_r"]),
        "leg_symmetry": round(float(r["leg_symmetry"]), 3),
        "paired_span": int(r["paired_span"]),
        "outer_span": int(r["outer_span"]),
        "conf_horizon": int(r["conf_horizon"]),
        "conf_delay": int(r["conf_delay"]),
    }


def _variant_ok(r: dict, direction, variant) -> bool:
    if direction is not None and int(direction) != int(r["direction"]):
        return False
    if variant is not None:
        want = str(variant).strip().lower().replace("_", " ").replace("-", " ")
        if want == "iw":
            want = "inverse w"
        if want != r["variant"].lower():
            return False
    return True


def scan_local_wm(
    df: pd.DataFrame,
    tf: str,
    *,
    direction: int | None = None,
    variant: str | None = None,
    min_span: int = 4,
    include_gates: bool = True,
    neckline_tol: float | str | None = None,
    conf_delay_grace: int = 0,
    outer_pct_max: float = 0.20,
) -> list[dict]:
    """Scan an OHLCV frame for local W / Inverse-W patterns.

    ``direction``: ``+1`` for W, ``-1`` for Inverse W, ``None`` for both.
    ``variant``: optional ``"W"`` / ``"Inverse W"`` filter.
    ``min_span``: minimum B1->B2 span in bars (4 = two 2-bar inner legs; the
    report generator uses 6).
    ``include_gates``: run the enrichment stage (local L/R, envelope,
    compact and outer-symmetry gates, the causal post-hold flag, quality
    grade). ``False`` returns the raw scanner events instead.
    ``neckline_tol``: ``None`` keeps the legacy exact-equality neckline;
    ``"auto"`` (or a price tolerance) lets the span extreme overshoot the
    central pivot P by ``max(0.0005*mean_price, 0.1*ATR)`` (or the given
    value) with ``neck = h[P]`` / ``l[P]``.
    ``conf_delay_grace``: extra bars allowed on the compact gate's
    confirmation-delay cap (0 = legacy, 2 = improved policy).
    ``outer_pct_max``: Inverse-W outer-shoulder price symmetry cap in percent
    (0.20 = legacy, 0.35 = improved policy).

    Times are IST strings. The input frame may carry any timezone; it is
    normalised with :func:`chart_patterns.features.normalize_ohlcv` first.
    """
    if direction is not None and int(direction) not in (-1, 1):
        raise ValueError("direction must be +1 (W), -1 (Inverse W) or None")
    if neckline_tol is not None and neckline_tol != "auto":
        try:
            neckline_tol = float(neckline_tol)
        except (TypeError, ValueError) as exc:
            raise ValueError("neckline_tol must be None, 'auto' or a non-negative number") from exc
        if neckline_tol < 0:
            raise ValueError("neckline_tol must be None, 'auto' or a non-negative number")
    if int(conf_delay_grace) < 0:
        raise ValueError("conf_delay_grace must be >= 0")
    if float(outer_pct_max) < 0:
        raise ValueError("outer_pct_max must be >= 0")
    frame = F.normalize_ohlcv(df)
    if frame is None or frame.empty or len(frame) < _WINDOW_MIN_BARS:
        return []
    atr_arr = _atr_prefix(frame)
    raw = [
        r
        for r in _scan_raw(frame, tf, int(min_span), neckline_tol, atr_arr)
        if _variant_ok(r, direction, variant)
    ]
    if not include_gates:
        return [_raw_record(frame, r) for r in raw]
    _h = frame["high"].to_numpy(float)
    _l = frame["low"].to_numpy(float)
    extremes = (_RightmostGT(_h), _RightmostGT(-_l),
                _SparseExtreme(_h), _SparseExtreme(_l))
    time_strs = _ist_strings(frame.index)
    if time_strs is None:
        time_strs = [_ist_str(ts) for ts in frame.index]
    out: list[dict] = []
    for r in raw:
        rec = _enrich_one(
            frame, r, int(conf_delay_grace), float(outer_pct_max), atr_arr, extremes,
            time_strs,
        )
        if rec is not None:
            out.append(rec)
    return out
