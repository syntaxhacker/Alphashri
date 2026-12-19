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
  right extreme R, and computes the leg envelope, compactness, post-hold and
  Inverse-W outer M-symmetry gates plus the geometry-only quality grade.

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
from .detectors.common import get_swings, mean_price, window_slice
from .detectors.reversal import _min_depth_floor

__all__ = ["scan_local_wm", "_quality_key"]

IST = ZoneInfo("Asia/Kolkata")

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


def _ist_str(ts) -> str:
    """Timestamp as an IST string, whatever tz the input frame carried."""
    stamp = pd.Timestamp(ts)
    if stamp.tzinfo is not None:
        stamp = stamp.tz_convert(IST)
    return str(stamp)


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

    # ---- W: two swing lows, central swing high -------------------------
    for b1, b2 in (
        (pl[i], pl[j])
        for i in range(len(pl))
        for j in range(i + 1, len(pl))
        if pl[j] - pl[i] <= _PAIR_SPAN_CAP
    ):
        if b2 - b1 < min_span:
            continue
        mids = [p for p in ph if b1 < p < b2]
        if not mids:
            continue
        _span_hi = float(h[b1:b2 + 1].max())
        if neckline_tol is None:
            neck = _span_hi
            cand_ps = [p for p in mids if p - b1 >= 2 and b2 - p >= 2 and abs(h[p] - neck) <= 1e-6]
        else:
            cand_ps = [p for p in mids if p - b1 >= 2 and b2 - p >= 2]
        if not cand_ps:
            continue
        # Central pivot itself sets the neckline; among neck-attaining pivots
        # prefer the most leg-symmetric one.
        p = max(cand_ps, key=lambda x: min(x - b1, b2 - x) / max(x - b1, b2 - x))
        if neckline_tol is not None:
            neck = float(h[p])
        neck_overshoot = _span_hi - neck
        base = min(l[b1], l[b2])
        if float(l[b1:b2 + 1].min()) < base * (1 - 1e-4):
            continue
        paired_span = b2 - b1
        outer_span = max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * paired_span)
        conf_horizon = max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * paired_span)
        conf = None
        # B2 is only knowable after two right-hand pivot bars; a first
        # breakout after the horizon is expired, not a confirmation.
        for j in range(b2 + 2, min(n, b2 + 2 + _MAX_WAIT, b2 + conf_horizon + 1)):
            if c[j] > neck:
                conf = j
                break
        if conf is None:
            continue
        win = window_slice(df.iloc[:conf + 1], _WINDOW_LOOKBACK, _WINDOW_MIN_BARS)
        if win is None:
            continue
        st, en = win
        if b1 < st:
            continue
        # Local left anchor: nearest swing high beyond the neckline within
        # outer_span before B1.
        _lo = bisect.bisect_left(ph, b1 - outer_span)
        _hi = bisect.bisect_left(ph, b1)
        left_cands = [i for i in ph[_lo:_hi] if float(h[i]) > neck]
        if not left_cands:
            continue
        li = left_cands[-1]
        if float(h[b2 + 1:conf + 1].max(initial=-np.inf)) <= neck:
            continue
        mp = mean_price(df.iloc[:conf + 1], st, en)
        atr = F.atr_value(df.iloc[:conf + 1])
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
        if b1 - st > 2 and float(h[st:b1 + 1].max()) < base + 0.45 * depth:
            continue
        # Support must hold after B2 until breakout, measured from B2 itself
        # (not min(B1,B2)): allow only small noise.
        tol = max(0.0005 * mp, 0.1 * atr)
        # Left leg must not undercut B1: B1 is that leg's bottom.
        if float(l[li:b1 + 1].min()) < float(l[b1]) - tol:
            continue
        if float(l[b2:conf + 1].min()) < float(l[b2]) - tol:
            continue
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
    for t1, t2 in (
        (ph[i], ph[j])
        for i in range(len(ph))
        for j in range(i + 1, len(ph))
        if ph[j] - ph[i] <= _PAIR_SPAN_CAP
    ):
        if t2 - t1 < min_span:
            continue
        mids = [p for p in pl if t1 < p < t2]
        if not mids:
            continue
        _span_lo = float(l[t1:t2 + 1].min())
        if neckline_tol is None:
            neck = _span_lo
            cand_ps = [p for p in mids if p - t1 >= 2 and t2 - p >= 2 and abs(l[p] - neck) <= 1e-6]
        else:
            cand_ps = [p for p in mids if p - t1 >= 2 and t2 - p >= 2]
        if not cand_ps:
            continue
        p = max(cand_ps, key=lambda x: min(x - t1, t2 - x) / max(x - t1, t2 - x))
        if neckline_tol is not None:
            neck = float(l[p])
        neck_overshoot = neck - _span_lo
        top = max(h[t1], h[t2])
        if float(h[t1:t2 + 1].max()) > top * (1 + 1e-4):
            continue
        paired_span = t2 - t1
        outer_span = max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * paired_span)
        conf_horizon = max(_CONFIRM_MIN_BARS, _CONFIRM_SPAN_MULT * paired_span)
        conf = None
        for j in range(t2 + 2, min(n, t2 + 2 + _MAX_WAIT, t2 + conf_horizon + 1)):
            if c[j] < neck:
                conf = j
                break
        if conf is None:
            continue
        win = window_slice(df.iloc[:conf + 1], _WINDOW_LOOKBACK, _WINDOW_MIN_BARS)
        if win is None:
            continue
        st, en = win
        if t1 < st:
            continue
        # Local left anchor: nearest swing low below the neckline within
        # outer_span before T1.
        _lo = bisect.bisect_left(pl, t1 - outer_span)
        _hi = bisect.bisect_left(pl, t1)
        left_cands = [i for i in pl[_lo:_hi] if float(l[i]) < neck]
        if not left_cands:
            continue
        li = left_cands[-1]
        if float(l[t2 + 1:conf + 1].min(initial=np.inf)) >= neck:
            continue
        mp = mean_price(df.iloc[:conf + 1], st, en)
        atr = F.atr_value(df.iloc[:conf + 1])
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
        if t1 - st > 2 and float(l[st:t1 + 1].min()) > top - 0.45 * depth:
            continue
        # Resistance must hold after T2 until breakdown, measured from T2
        # itself (not max(T1,T2)): a higher high after T2 kills the M.
        tol = max(0.0005 * mp, 0.1 * atr)
        # Left leg must not exceed T1: T1 is that leg's top.
        if float(h[li:t1 + 1].max()) > float(h[t1]) + tol:
            continue
        if float(h[t2:conf + 1].max()) > float(h[t2]) + tol:
            continue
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
) -> dict | None:
    """One raw event -> enriched record (report ``enrich`` geometry/gates).

    Returns ``None`` for events the report drops before recording: no outer
    candidate, no right extreme, or a non-monotonic L < B1 < P < B2 < R.
    """
    h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)
    o = df["open"].to_numpy(float)
    n = len(df)
    conf = r["conf"]
    direction = r["direction"]
    b1, p, b2 = r["b1"], r["p"], r["b2"]
    conf_time = df.index[conf]
    # Local left shoulder: nearest neckline close-crossing bar before
    # B1/T1 within outer_span (W: close back below neck, high > neck; IW
    # mirror), else fallback to the last bar beyond the neckline.
    _outer_span = int(r.get("outer_span", max(_OUTER_MIN_BARS, _OUTER_SPAN_MULT * (b2 - b1))))
    _win = window_slice(df.iloc[:conf + 1], _WINDOW_LOOKBACK, _WINDOW_MIN_BARS)
    _tol = max(0.0005 * float(h[b1]), 0.5)
    if _win is not None:
        _st, _en = _win
        _tol = max(0.0005 * mean_price(df.iloc[:conf + 1], _st, _en),
                   0.1 * F.atr_value(df.iloc[:conf + 1]))
    _pp0 = float(h[p]) if direction == 1 else float(l[p])
    _depth0 = float(r["depth"])

    def _cand_ok(_li_c, _rp_c):
        """(envelope_pass, chartable) for a candidate local L."""
        if direction == 1:
            _lp_c = float(h[_li_c])
            _env = bool(float(l[_li_c:b1 + 1].min()) >= float(l[b1]) - _tol)
            _lf = (_lp_c - _pp0) / _depth0 if _depth0 > 0 else 0.0
            _rf = (_rp_c - _pp0) / _depth0 if _depth0 > 0 else 0.0
        else:
            _lp_c = float(l[_li_c])
            _env = bool(float(h[_li_c:b1 + 1].max()) <= float(h[b1]) + _tol)
            _lf = (_pp0 - _lp_c) / _depth0 if _depth0 > 0 else 0.0
            _rf = (_pp0 - _rp_c) / _depth0 if _depth0 > 0 else 0.0
        _op_c = abs(_lp_c - _rp_c) / ((_lp_c + _rp_c) / 2) * 100 if (_lp_c + _rp_c) > 0 else float("inf")
        _ogp_c = _outer_gate_pass({"L_frac": _lf, "R_frac": _rf, "outer_pct": _op_c,
                                   "direction": direction, "variant": r.get("variant")},
                                  outer_pct_max)
        _seg = df.index[_li_c:conf + 1]
        _gap_c = float((_seg[1:] - _seg[:-1]).max().total_seconds() / 3600.0) if len(_seg) > 1 else 0.0
        _comp_c = _compact_gate_pass({"outer_leg": int(b1 - _li_c),
                                      "paired_span": int(b2 - b1),
                                      "conf_delay": int(conf - b2),
                                      "max_gap_hours": _gap_c}, conf_delay_grace)
        return _env, bool(_env and _comp_c and (direction == 1 or _ogp_c))

    if direction == 1:
        b1p, pp, b2p = float(l[b1]), float(h[p]), float(l[b2])
        _cand = np.flatnonzero(h[:b1] > r["neck"])
        right_cands = list(range(b2 + 1, conf + 1))
        if len(_cand) == 0 or not right_cands:
            return None
        _last = int(_cand[-1])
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
        _cand = np.flatnonzero(l[:b1] < r["neck"])
        right_cands = list(range(b2 + 1, conf + 1))
        if len(_cand) == 0 or not right_cands:
            return None
        _last = int(_cand[-1])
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
    _seg_ts = df.index[li:conf + 1]
    _max_gap_h = (float((_seg_ts[1:] - _seg_ts[:-1]).max().total_seconds() / 3600.0)
                  if len(_seg_ts) > 1 else 0.0)
    _compact = _compact_gate_pass({"outer_leg": int(b1 - li),
                                   "paired_span": int(b2 - b1),
                                   "conf_delay": int(conf - b2),
                                   "max_gap_hours": _max_gap_h}, conf_delay_grace)
    # Post-confirmation hold: the bar after confirmation must not close back
    # beyond the neckline by more than tol. No next bar -> unverified, fail.
    _post_close = float(c[conf + 1]) if conf + 1 < n else None
    _hold_tol = max(0.0005 * float(r["neck"]), 0.1 * F.atr_value(df.iloc[:conf + 1]))
    _post_hold = bool(
        _post_close is not None
        and ((_post_close >= float(r["neck"]) - _hold_tol) if direction == 1
             else (_post_close <= float(r["neck"]) + _hold_tol)))
    _chart_gate_pass = bool(_compact and _envelope_pass and _post_hold
                            and (direction == 1 or _ogp))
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
    if _wick_dom:
        _q_score = min(_q_raw_score, 49)
        _q_grade = "D"
    else:
        _q_score = _q_raw_score
        _q_grade = ("A+" if _q_score >= 90 else "A" if _q_score >= 80
                    else "B" if _q_score >= 65 else "C" if _q_score >= 50 else "D")

    idx = df.index
    return {
        "variant": r["variant"],
        "direction": direction,
        "tf": r["tf"],
        "L_idx": li, "b1": b1, "p": p, "b2": b2, "R_idx": ri,
        "conf": conf, "conf_idx": conf,
        "L_time": _ist_str(idx[li]),
        "b1_time": _ist_str(idx[b1]),
        "p_time": _ist_str(idx[p]),
        "b2_time": _ist_str(idx[b2]),
        "R_time": _ist_str(idx[ri]),
        "conf_time": _ist_str(conf_time),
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
        "post_confirm_close": round(float(_post_close), 2) if _post_close is not None else None,
        "post_hold_pass": bool(_post_hold),
        "envelope_pass": bool(_envelope_pass),
        "chart_gate_pass": bool(_chart_gate_pass),
        "quality_score": int(_q_score),
        "quality_grade": _q_grade,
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
    compact, post-hold and outer-symmetry gates, quality grade). ``False``
    returns the raw scanner events instead.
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
    raw = [
        r
        for r in _scan_raw(frame, tf, int(min_span), neckline_tol)
        if _variant_ok(r, direction, variant)
    ]
    if not include_gates:
        return [_raw_record(frame, r) for r in raw]
    out: list[dict] = []
    for r in raw:
        rec = _enrich_one(frame, r, int(conf_delay_grace), float(outer_pct_max))
        if rec is not None:
            out.append(rec)
    return out
