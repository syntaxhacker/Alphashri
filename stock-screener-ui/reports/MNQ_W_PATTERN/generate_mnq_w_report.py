#!/usr/bin/env python3
"""MNQ W / Inverse-W December 2026 day-by-day report (v2 full-pattern gallery).

V2 fixes the visual defect in v1: each chart now shows the COMPLETE five-point
pattern with both outer peaks/troughs and all legs:

  W:          L (left peak) -> B1 low -> P (middle peak) -> B2 low -> R (right/breakout peak)
  Inverse W:  L (left trough) -> T1 high -> P (middle trough) -> T2 high -> R (right/breakdown trough)

Rules: middle peak/trough is lower/higher than BOTH outer peaks/troughs; two
similar bottoms/tops (paired span >=4 bars: 2-bar inner legs are the minimum);
the central pivot sets the neckline, and other highs/lows inside the pair may
overshoot it only by a small wick tolerance; breakout close confirms;
W ends up / Inverse W ends down; timeframe-aware depth floor; causal pivot
confirmation (B2/T2 only known after two right bars). The scanner evaluates
ALL ordered pivot pairs (not just adjacent ones), mirroring
``chart_patterns/detectors/reversal.py``, plus a structural geometry guard:
the higher bottom (W) / lower top (Inverse W) must sit at least 55% of the
pattern depth from the neckline, and support/resistance after the second
pivot is measured from that pivot itself. The displayed left outer anchor
L is the nearest neckline close-crossing bar before B1/T1 (W: first close
back below P with high > P; Inverse W mirror; if that bar fails the
leg-envelope/compact checks, the last bar beyond P is tried instead)
low < P) — the adjacent local shoulder — and its leg must not undercut
(W) / exceed (Inverse W) the first pivot; confirmation must arrive within
max(25, 3x paired span) bars after the second pivot or the candidate is
expired. Charting requires a compact local structure for both directions
(outer leg <=24 bars, paired span <=20 bars, confirmation delay
<=max(12, paired span)+2 bars, total L-to-breakout span <=48 bars, and no
>4h gap between consecutive bars inside the pattern), and the breakout
must hold on the next bar's close (no immediate crossback beyond tol).
Every
compact deduped confirmed W is charted individually (its validity rests
on the inner structure); Inverse Ws additionally must pass an
outer-shoulder M-symmetry display gate (outer price levels within 0.35%
of each other; each outer fraction within 2-100% of depth); raw events
failing these gates remain exported. Counts in the HTML are computed
from the run. All raw events are exported to events.csv / events.json.
"""
from __future__ import annotations

import bisect
import datetime as dt
import html
import json
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle
import numpy as np
import pandas as pd
import yfinance as yf

from chart_patterns import features as F
from chart_patterns.detectors.common import get_swings, mean_price, window_slice
from chart_patterns.detectors.reversal import _min_depth_floor
from chart_patterns.local_wm import QUALITY_TIERS, quality_tier_for

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
FIG_ROOT = ROOT / "figures"
FIG = FIG_ROOT / "patterns"
FIG.mkdir(parents=True, exist_ok=True)
DATA.mkdir(parents=True, exist_ok=True)

IST = ZoneInfo("Asia/Kolkata")
SYMBOL = "MNQ=F"
TFS = ("5m", "15m", "30m", "60m")
TF_RANK = {tf: i for i, tf in enumerate(TFS)}
TF_MINUTES = {"5m": 5, "15m": 15, "30m": 30, "60m": 60}
START = pd.Timestamp("2026-12-01 00:00", tz=IST)

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
YEL, BLUE, TEAL = "#D29922", "#58A6FF", "#39D2C0"
GRID = "#21262D"

# Colours and display text derive from the shared quality tier registry.
QUALITY_COLORS = dict(zip(QUALITY_TIERS, (TEAL, UP, BLUE, YEL, DN)))


def _quality_display(e: dict) -> tuple[str, str]:
    """Return the badge text and colour for a report event."""
    grade = e.get("quality_grade", "C")
    tier = e.get("quality_tier") or QUALITY_TIERS.get(grade, QUALITY_TIERS["C"])["tier"]
    score = int(e.get("quality_score", 0))
    return f"{tier} · {score}/100 ({grade})", QUALITY_COLORS.get(grade, YEL)

plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "savefig.facecolor": BG,
    "text.color": FG, "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": "#30363D", "font.size": 8,
})


def fetch_if_needed() -> dict:
    manifest = {}
    for tf in TFS:
        fp = DATA / f"MNQ_{tf}_UTC.csv"
        if not fp.exists() or fp.stat().st_size < 1000:
            df = yf.download(
                SYMBOL, period="60d", interval=tf, progress=False,
                auto_adjust=False, prepost=False, threads=False,
            )
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = [c[0] for c in df.columns]
            df = df[["Open", "High", "Low", "Close", "Volume"]].apply(
                pd.to_numeric, errors="coerce"
            ).dropna(subset=["Open", "High", "Low", "Close"])
            df.index = pd.to_datetime(df.index, utc=True)
            df.to_csv(fp, index_label="datetime")
        df = pd.read_csv(fp, usecols=["datetime"])
        if len(df):
            t0 = pd.Timestamp(df["datetime"].iloc[0]).tz_convert(IST)
            t1 = pd.Timestamp(df["datetime"].iloc[-1]).tz_convert(IST)
            manifest[tf] = {"bars": len(df), "first_ist": str(t0), "last_ist": str(t1)}
    (DATA / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


def load(tf: str) -> pd.DataFrame:
    df = pd.read_csv(DATA / f"MNQ_{tf}_UTC.csv", index_col=0, parse_dates=True)
    df.index = pd.to_datetime(df.index, utc=True).tz_convert(IST)
    df = df.rename(columns=str.lower)
    return F.normalize_ohlcv(df)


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


def _compact_gate_pass(r: dict) -> bool:
    """Compact/local geometry gate for charting (both directions; bar-based,
    per timeframe): outer leg <=24 bars, paired span <=20 bars,
    confirmation delay <= max(12, paired_span) + 2 bars (two-bar grace:
    B2/T2 needs two right bars and the scanner's own confirmation horizon
    is max(25, 3*span)), total span
    (outer_leg + paired_span + conf_delay = L->confirmation span) <=48,
    and no gap >4.0h between consecutive bars from L to confirmation
    (session continuity: no weekend/holiday breaks inside the pattern)."""
    try:
        ol = int(r["outer_leg"]); ps = int(r["paired_span"]); cd = int(r["conf_delay"])
        gap_h = float(r.get("max_gap_hours", 0.0))
    except (KeyError, TypeError, ValueError):
        return False
    return ol <= 24 and ps <= 20 and cd <= max(12, ps) + 2 and (ol + ps + cd) <= 48 and gap_h <= 4.0


def _outer_gate_pass(r: dict) -> bool:
    """Outer-shoulder symmetry gate (Inverse-W charting only; raw
    confirmed events are exported regardless): outer price levels within
    0.35% of each other (outer_pct; no natural gap at 0.20%, and 0.35 still
    rejects clearly lopsided Ms at >=0.418%), and each shoulder beyond the
    neckline by 1-100% of pattern depth for W peaks / 2-100% for
    Inverse-W troughs (L_frac/R_frac)."""
    try:
        lf = float(r["L_frac"]); rf = float(r["R_frac"])
        if "outer_pct" in r:
            op = float(r["outer_pct"])
        else:
            _lp = float(r["L_price"]); _rp = float(r["R_price"])
            op = abs(_lp - _rp) / ((_lp + _rp) / 2) * 100 if (_lp + _rp) > 0 else float("inf")
    except (KeyError, TypeError, ValueError):
        return False
    _min_frac = 0.01 if (r.get("direction") == 1 or r.get("variant") == "W") else 0.02
    return _min_frac <= lf <= 1.00 and _min_frac <= rf <= 1.00 and op <= 0.35


def scan_tf(tf: str, df: pd.DataFrame, max_wait: int = 179) -> list[dict]:
    """Structural causal detector mirroring chart_patterns.detectors.reversal."""
    h = df.high.to_numpy(float)
    l = df.low.to_numpy(float)
    c = df.close.to_numpy(float)
    ph, pl = get_swings(df, {})
    ph = [i for i, _ in ph]
    pl = [i for i, _ in pl]
    n = len(df)
    events: list[dict] = []

    # ---- W: two swing lows, central swing high -------------------------
    # ALL ordered pairs (not just adjacent): a real B2 need not be the next
    # swing low after B1. Span <=180 is safe: the 180-bar causal window below
    # requires b1 inside it at confirmation, so wider spans are rejected there.
    for b1, b2 in ((pl[i], pl[j]) for i in range(len(pl)) for j in range(i + 1, len(pl)) if pl[j] - pl[i] <= 180):
        # Inner legs are allowed 2 bars each, so 4 is the true minimum span.
        if b2 - b1 < 4:
            continue
        mids = [p for p in ph if b1 < p < b2]
        if not mids:
            continue
        cand_ps = [p for p in mids if p - b1 >= 2 and b2 - p >= 2]
        if not cand_ps:
            continue
        # Central pivot itself sets the neckline; prefer the most
        # leg-symmetric pivot (detector scoring tie-break). Other highs in
        # the pair may only overshoot it by a small wick tolerance, checked
        # below once mean price and ATR are known.
        p = max(cand_ps, key=lambda x: min(x - b1, b2 - x) / max(x - b1, b2 - x))
        neck = float(h[p])
        base = min(l[b1], l[b2])
        if float(l[b1:b2 + 1].min()) < base * (1 - 1e-4):
            continue
        paired_span = b2 - b1
        outer_span = max(20, 2 * paired_span)
        conf_horizon = max(25, 3 * paired_span)
        conf = None
        # B2 is only knowable after two right-hand pivot bars; a first
        # breakout after the horizon is expired, not a confirmation.
        for j in range(b2 + 2, min(n, b2 + 2 + max_wait, b2 + conf_horizon + 1)):
            if c[j] > neck:
                conf = j
                break
        if conf is None:
            continue
        win = window_slice(df.iloc[:conf + 1], 180, 40)
        if win is None:
            continue
        st, en = win
        if b1 < st:
            continue
        # Local left anchor: nearest swing high beyond the neckline within
        # outer_span before B1 (replaces the old any-high-in-window check).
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
        sim = abs(l[b1] - l[b2]) / mp * 100
        if sim > 4.0:
            continue
        depth = neck - base
        if depth <= _min_depth_floor({"timeframe": tf}, atr, mp):
            continue
        if depth <= 0:
            continue
        # Geometry guard: the higher bottom must also sit deep (pair
        # difference <= 0.45*depth), otherwise the legs are not similar.
        min_side_frac = (neck - max(float(l[b1]), float(l[b2]))) / depth
        if min_side_frac < 0.55:
            continue
        diff_depth = abs(float(l[b1]) - float(l[b2])) / depth
        if b1 - st > 2 and float(h[st:b1 + 1].max()) < base + 0.45 * depth:
            continue
        # Support must hold after B2 until breakout, measured from B2 itself
        # (not min(B1,B2)): allow only small noise.
        tol = max(0.0005 * mp, 0.1 * atr)
        # P sets the neckline; a wick on another bar inside [B1..B2] may
        # overshoot it only by the same small tolerance (a true spike fails).
        neck_overshoot = max(0.0, float(h[b1:b2 + 1].max()) - neck)
        if neck_overshoot > tol:
            continue
        # Left leg must not undercut B1: B1 is that leg's bottom.
        if float(l[li:b1 + 1].min()) < float(l[b1]) - tol:
            continue
        if float(l[b2:conf + 1].min()) < float(l[b2]) - tol:
            continue
        events.append({
            "tf": tf, "variant": "W", "direction": 1,
            "b1": b1, "p": p, "b2": b2, "conf": conf, "L_idx": li,
            "neck": neck, "base": base, "depth": depth, "sim_pct": sim,
            "min_side_frac": min_side_frac, "diff_depth": diff_depth,
            "neck_overshoot": neck_overshoot,
            "paired_span": paired_span, "outer_span": outer_span,
            "conf_horizon": conf_horizon, "conf_delay": conf - b2,
            "leg_l": p - b1, "leg_r": b2 - p,
            "leg_symmetry": min(p - b1, b2 - p) / max(p - b1, b2 - p),
        })

    # ---- Inverse W: two swing highs, central swing low -----------------
    # ALL ordered pairs (not just adjacent), span <=180 as for W above.
    for t1, t2 in ((ph[i], ph[j]) for i in range(len(ph)) for j in range(i + 1, len(ph)) if ph[j] - ph[i] <= 180):
        # Inner legs are allowed 2 bars each, so 4 is the true minimum span.
        if t2 - t1 < 4:
            continue
        mids = [p for p in pl if t1 < p < t2]
        if not mids:
            continue
        cand_ps = [p for p in mids if p - t1 >= 2 and t2 - p >= 2]
        if not cand_ps:
            continue
        # Mirror of W: central pivot sets the neckline (prefer most
        # leg-symmetric); other lows may only undershoot by a small wick
        # tolerance, checked below once mean price and ATR are known.
        p = max(cand_ps, key=lambda x: min(x - t1, t2 - x) / max(x - t1, t2 - x))
        neck = float(l[p])
        top = max(h[t1], h[t2])
        if float(h[t1:t2 + 1].max()) > top * (1 + 1e-4):
            continue
        paired_span = t2 - t1
        outer_span = max(20, 2 * paired_span)
        conf_horizon = max(25, 3 * paired_span)
        conf = None
        for j in range(t2 + 2, min(n, t2 + 2 + max_wait, t2 + conf_horizon + 1)):
            if c[j] < neck:
                conf = j
                break
        if conf is None:
            continue
        win = window_slice(df.iloc[:conf + 1], 180, 40)
        if win is None:
            continue
        st, en = win
        if t1 < st:
            continue
        # Local left anchor: nearest swing low below the neckline within
        # outer_span before T1 (replaces the old any-low-in-window check).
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
        sim = abs(h[t1] - h[t2]) / mp * 100
        if sim > 4.0:
            continue
        depth = top - neck
        if depth <= _min_depth_floor({"timeframe": tf}, atr, mp):
            continue
        if depth <= 0:
            continue
        # Geometry guard: the lower top must also sit high (pair difference
        # <= 0.45*depth), otherwise the legs are not similar.
        min_side_frac = (min(float(h[t1]), float(h[t2])) - neck) / depth
        if min_side_frac < 0.55:
            continue
        diff_depth = abs(float(h[t1]) - float(h[t2])) / depth
        if t1 - st > 2 and float(l[st:t1 + 1].min()) > top - 0.45 * depth:
            continue
        # Resistance must hold after T2 until breakdown, measured from T2
        # itself (not max(T1,T2)): a higher high after T2 kills the M.
        tol = max(0.0005 * mp, 0.1 * atr)
        # Mirror of W: P sets the neckline; a wick on another bar inside
        # [T1..T2] may undershoot it only by the same small tolerance.
        neck_overshoot = max(0.0, neck - float(l[t1:t2 + 1].min()))
        if neck_overshoot > tol:
            continue
        # Left leg must not exceed T1: T1 is that leg's top.
        if float(h[li:t1 + 1].max()) > float(h[t1]) + tol:
            continue
        if float(h[t2:conf + 1].max()) > float(h[t2]) + tol:
            continue
        events.append({
            "tf": tf, "variant": "Inverse W", "direction": -1,
            "b1": t1, "p": p, "b2": t2, "conf": conf, "L_idx": li,
            "neck": neck, "base": top, "depth": depth, "sim_pct": sim,
            "min_side_frac": min_side_frac, "diff_depth": diff_depth,
            "neck_overshoot": neck_overshoot,
            "paired_span": paired_span, "outer_span": outer_span,
            "conf_horizon": conf_horizon, "conf_delay": conf - t2,
            "leg_l": p - t1, "leg_r": t2 - p,
            "leg_symmetry": min(p - t1, t2 - p) / max(p - t1, t2 - p),
        })

    # 10-bar cooldown per direction/TF. Within the window keep the best
    # GEOMETRY (not merely the largest depth): a later/better candidate
    # replaces the kept one, a worse one is dropped.
    kept: list[dict] = []
    by_variant: dict[str, list[dict]] = {"W": [], "Inverse W": []}
    for r in sorted(events, key=lambda x: x["conf"]):
        lst = by_variant[r["variant"]]
        if lst and r["conf"] < lst[-1]["conf"] + 10:
            if _quality_key(r) > _quality_key(lst[-1]):
                lst[-1] = r
            continue
        lst.append(r)
    for lst in by_variant.values():
        kept.extend(lst)
    kept.sort(key=lambda r: r["conf"])
    return kept


def enrich(df: pd.DataFrame, tf: str, raw: list[dict], pivots) -> list[dict]:
    H, L = pivots
    h = df.high.to_numpy(float)
    l = df.low.to_numpy(float)
    c = df.close.to_numpy(float)
    o = df.open.to_numpy(float)
    n = len(df)
    out: list[dict] = []
    for r in raw:
        conf = r["conf"]
        direction = r["direction"]
        b1, p, b2 = r["b1"], r["p"], r["b2"]
        conf_time = df.index[conf]
        if conf_time < START:
            continue
        # Local left shoulder: nearest neckline close-crossing bar before
        # B1/T1 within outer_span (W: close back below neck, high > neck;
        # IW mirror), else fallback to the last bar beyond the neckline
        # (W: high > neck; IW: low < neck) — the adjacent boundary peak/
        # trough, not a pivot list. Charting additionally requires the
        # leg-envelope check (flagged in rec; no distant-pivot fallback).
        _outer_span = int(r.get("outer_span", max(20, 2 * (b2 - b1))))
        _win = window_slice(df.iloc[:conf + 1], 180, 40)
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
                                       "direction": direction, "variant": r.get("variant")})
            _seg = df.index[_li_c:conf + 1]
            _gap_c = float((_seg[1:] - _seg[:-1]).max().total_seconds() / 3600.0) if len(_seg) > 1 else 0.0
            _comp_c = _compact_gate_pass({"outer_leg": int(b1 - _li_c), "paired_span": int(b2 - b1),
                                          "conf_delay": int(conf - b2), "max_gap_hours": _gap_c})
            return _env, bool(_env and _comp_c and (direction == 1 or _ogp_c))

        if direction == 1:
            b1p, pp, b2p = float(l[b1]), float(h[p]), float(l[b2])
            _cand = np.flatnonzero(h[:b1] > r["neck"])
            right_cands = list(range(b2 + 1, conf + 1))
            if len(_cand) == 0 or not right_cands:
                continue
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
            # midline/outer legs: L -> B1 -> P -> B2 -> R
            points = [
                (li, lp, "L"),
                (b1, b1p, "B1"),
                (p, pp, "P"),
                (b2, b2p, "B2"),
                (ri, rp, "R"),
            ]
            if not (li < b1 < p < b2 < ri <= conf):
                continue
        else:
            b1p, pp, b2p = float(h[b1]), float(l[p]), float(h[b2])
            _cand = np.flatnonzero(l[:b1] < r["neck"])
            right_cands = list(range(b2 + 1, conf + 1))
            if len(_cand) == 0 or not right_cands:
                continue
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
            points = [
                (li, lp, "L"),
                (b1, b1p, "T1"),
                (p, pp, "P"),
                (b2, b2p, "T2"),
                (ri, rp, "R"),
            ]
            if not (li < b1 < p < b2 < ri <= conf):
                continue
        # Fixed 1:2 bracket plan: entry = confirmation close, stop = B2/T2
        # structural pivot, target = entry +/- 2*risk. Exit scan from the
        # next bar through the end of the same IST day; if stop and target
        # are both touched on the same bar, stop is assumed first.
        close_conf = float(c[conf])
        stop_price = float(b2p)
        risk_points = abs(close_conf - stop_price)
        target = close_conf + 2 * risk_points if direction == 1 else close_conf - 2 * risk_points
        last_same_day = int(
            df.index.searchsorted(
                pd.Timestamp(conf_time.date().isoformat() + " 23:59:59", tz=IST),
                side="right",
            )
            - 1
        )
        last_same_day = min(last_same_day, n - 1)
        exit_i = None
        exit_kind = "open"
        exit_price = None
        outcome_r = 0.0
        for j in range(conf + 1, last_same_day + 1):
            if direction == 1:
                _stop_touch = float(l[j]) <= stop_price
                _tgt_touch = float(h[j]) >= target
            else:
                _stop_touch = float(h[j]) >= stop_price
                _tgt_touch = float(l[j]) <= target
            if _stop_touch:
                exit_i, exit_kind, exit_price, outcome_r = j, "stop", stop_price, -1.0
                break
            if _tgt_touch:
                exit_i, exit_kind, exit_price, outcome_r = j, "target", target, 2.0
                break
        hit_i = exit_i if exit_kind == "target" else None
        partial_day = conf_time.date() == df.index[-1].date()
        partial = partial_day and exit_i is None
        end = min(n, conf + 21)
        if conf + 1 < end:
            hi = float(h[conf + 1:end].max())
            lo = float(l[conf + 1:end].min())
            mfe = (hi / close_conf - 1) * 100 if direction == 1 else (close_conf / lo - 1) * 100
            mae = (lo / close_conf - 1) * 100 if direction == 1 else (close_conf / hi - 1) * 100
        else:
            mfe = mae = None
        if conf + 5 < n:
            after5 = (
                (float(c[conf + 5]) / close_conf - 1) * 100
                if direction == 1
                else (close_conf / float(c[conf + 5]) - 1) * 100
            )
            after5_partial = False
        else:
            after5 = None
            after5_partial = True
        # Outer shoulder fractions of pattern depth (display gate inputs):
        # W depth=P-min(B1,B2); Inverse W depth=max(T1,T2)-P (= r["depth"]).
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
                                 "direction": direction, "variant": r.get("variant")})
        # Charting rule: compact/local structure (both directions) AND
        # (every confirmed W | Inverse-W outer M-symmetry gate _ogp).
        _seg_ts = df.index[li:conf + 1]
        _max_gap_h = (float((_seg_ts[1:] - _seg_ts[:-1]).max().total_seconds() / 3600.0)
                      if len(_seg_ts) > 1 else 0.0)
        _compact = _compact_gate_pass({"outer_leg": int(b1 - li), "paired_span": int(b2 - b1),
                                       "conf_delay": int(conf - b2),
                                       "max_gap_hours": _max_gap_h})
        # Post-confirmation hold: the bar after confirmation must not close
        # back beyond the neckline by more than tol (immediate crossback =
        # failed breakout, raw-only). No next bar -> unverified, fail.
        _post_close = float(c[conf + 1]) if conf + 1 < n else None
        _hold_tol = max(0.0005 * float(r["neck"]), 0.1 * F.atr_value(df.iloc[:conf + 1]))
        _post_hold = bool(
            _post_close is not None
            and ((_post_close >= float(r["neck"]) - _hold_tol) if direction == 1
                 else (_post_close <= float(r["neck"]) + _hold_tol)))
        # 3-bar neckline hold (export only, not a chart gate): all of the next
        # three closes must stay on the breakout side within the same
        # tolerance. A failure in any available bar is False; fewer than
        # three bars without a failure is None (insufficient evidence).
        _hold3 = None
        _seen3 = 0
        for _j3 in range(conf + 1, min(n, conf + 4)):
            _seen3 += 1
            _ok3 = (float(c[_j3]) >= float(r["neck"]) - _hold_tol if direction == 1
                    else float(c[_j3]) <= float(r["neck"]) + _hold_tol)
            if not _ok3:
                _hold3 = False
                break
        else:
            if _seen3 == 3:
                _hold3 = True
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
        _qt = quality_tier_for(_q_raw_score, _wick_dom)
        rec = {
            **r,
            "conf_time": str(conf_time),
            "day": conf_time.strftime("%Y-%m-%d"),
            "b1_time": str(df.index[b1]), "p_time": str(df.index[p]), "b2_time": str(df.index[b2]),
            "b1_price": round(b1p, 2), "p_price": round(pp, 2), "b2_price": round(b2p, 2),
            "L_idx": li, "L_time": str(df.index[li]), "L_price": round(lp, 2),
            "R_idx": ri, "R_time": str(df.index[ri]), "R_price": round(rp, 2),
            "points": [(int(i), round(float(pr), 2), lab) for i, pr, lab in points],
            "neck": round(float(r["neck"]), 2),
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
            "conf_horizon": int(r.get("conf_horizon", max(25, 3 * (b2 - b1)))),
            "conf_delay": int(conf - b2),
            "L_frac": round(float(_l_frac), 3),
            "R_frac": round(float(_r_frac), 3),
            "outer_diff": round(float(_outer_diff), 3),
            "outer_pct": round(float(_outer_pct), 3),
            "outer_gate_pass": bool(_ogp),
            "compact_gate_pass": bool(_compact),
            "max_gap_hours": round(float(_max_gap_h), 3),
            "span_bars": int(_span_bars),
            "quality_score": int(_qt["quality_score"]),
            "quality_grade": _qt["quality_grade"],
            "quality_tier": _qt["quality_tier"],
            "quality_label": _qt["quality_label"],
            "quality_raw_score": int(_q_raw_score),
            "avg_wick": round(float(_avg_wick), 3),
            "max_wick": round(float(_max_wick), 3),
            "wick_dominated": bool(_wick_dom),
            "chart_gate_pass": bool(_chart_gate_pass),
            "post_confirm_close": round(float(_post_close), 2) if _post_close is not None else None,
            "post_hold_pass": bool(_post_hold),
            "hold3_pass": _hold3,
            "envelope_pass": bool(_envelope_pass),
            "conf_close": round(close_conf, 2),
            "entry": round(close_conf, 2),
            "stop_price": round(float(stop_price), 2),
            "risk_points": round(float(risk_points), 2),
            "plan_rr": 2.0,
            "target": round(target, 2),
            "exit_idx": exit_i,
            "exit_time": str(df.index[exit_i]) if exit_i is not None else None,
            "exit_price": round(float(exit_price), 2) if exit_price is not None else None,
            "exit_kind": exit_kind,
            "outcome_r": float(outcome_r),
            "stop_hit": exit_kind == "stop",
            "target_hit": exit_kind == "target",
            "target_hit_idx": hit_i,
            "target_hit_time": str(df.index[hit_i]) if hit_i is not None else None,
            "partial": bool(partial),
            "mfe_pct": round(float(mfe), 3) if mfe is not None else None,
            "mae_pct": round(float(mae), 3) if mae is not None else None,
            "after5_pct": round(float(after5), 3) if after5 is not None else None,
            "after5_partial": bool(after5_partial),
        }
        out.append(rec)
    return out


def plot_pattern(day: str, e: dict, df: pd.DataFrame) -> str:
    n = len(df)
    direction = e["direction"]
    col = UP if direction == 1 else DN
    l_idx = e["L_idx"]
    c_idx = e["conf"]
    start = max(0, l_idx - 6)
    follow_bars = max(8, int(round(240 / TF_MINUTES[e["tf"]])))  # ~4 hours after confirmation
    exit_idx = e.get("exit_idx")
    exit_kind = e.get("exit_kind", "open")
    end = max(c_idx + follow_bars, e["R_idx"] + 4)
    if exit_idx is not None:
        end = max(end, exit_idx + 3)
    end = min(n - 1, end)
    sub = df.iloc[start:end + 1]
    xs = np.arange(len(sub))
    high = sub["high"].to_numpy(float)
    low = sub["low"].to_numpy(float)
    open_ = sub["open"].to_numpy(float)
    close = sub["close"].to_numpy(float)
    up = close >= open_
    colors = np.where(up, UP, DN)
    # Adaptive height: longer plotted windows grow taller (not squeezed);
    # 4.7in up to 50 bars, +0.05in per extra bar, capped at 10.5in.
    _fig_h = round(min(10.5, 4.7 + 0.05 * max(0, len(sub) - 50)), 2)
    fig, ax = plt.subplots(figsize=(11.5, _fig_h))
    ax.vlines(xs, low, high, color=colors, lw=0.75, alpha=0.9, zorder=2)
    body_bottom = np.minimum(open_, close)
    body_h = np.maximum(np.abs(close - open_), np.maximum((high - low) * 0.015, 0.01))
    for x, y, hgt, cc in zip(xs, body_bottom, body_h, colors):
        ax.add_patch(Rectangle((x - 0.32, y), 0.64, hgt, facecolor=cc,
                               edgecolor=cc, lw=0, alpha=0.95, zorder=3))

    pts = e["points"]
    px = [p[0] - start for p in pts]
    py = [p[1] for p in pts]
    ax.axvspan(px[0], px[-1], color=col, alpha=0.045, zorder=0, linewidth=0)
    ax.plot(px, py, color=col, lw=2.0, alpha=0.95, zorder=6)
    ax.scatter(px, py, s=30, color=col, edgecolor=BG, linewidth=0.8, zorder=7)
    # Limits first (12% y padding) so every annotation can be placed with
    # real rendered-bbox collision avoidance against already-placed labels.
    _all_y = np.concatenate([low, high, py, np.array([e["target"], e["neck"], e.get("stop_price", e["b2_price"])])])
    lo_v, hi_v = float(_all_y.min()), float(_all_y.max())
    ypad = max((hi_v - lo_v) * 0.12, 1.0)
    ax.set_ylim(lo_v - ypad, hi_v + ypad)
    ax.set_xlim(-0.8, len(sub) - 0.2)
    fig.subplots_adjust(left=0.062, right=0.988, top=0.79, bottom=0.12)
    fig.canvas.draw()
    # Opaque dark boxes on every label: bright candle bodies/wicks behind a
    # label must not bleed through and obscure the text.
    _LAB_BBOX = dict(boxstyle="round,pad=0.22", fc=BG, ec="#30363D", lw=0.6, alpha=1.0)
    _placed: list[tuple[float, float, float, float]] = []

    def _place_label(text, cand_list, fontsize, color, zorder=12, arrow=False,
                     bbox_style=None, fontweight="bold", extra_obstacles=None,
                     soft_obstacles=None, leader_target=None):
        """Try (xy,dx,dy,ha,va) candidates in order; accept first whose
        rendered bbox neither overlaps a placed label (or an extra hard
        obstacle, e.g. the hit marker) nor leaves the axes. When
        soft_obstacles are given, all candidates are scored and the one
        with least soft overlap (e.g. crossing the target line) wins.
        leader_target (data xy) adds a hard penalty for candidates whose
        leader segment (box centre -> target) crosses a placed label bbox.
        Fall back to the least-bad candidate. Returns the annotation."""
        if bbox_style is None:
            bbox_style = _LAB_BBOX
        _ax0, _ay0, _aw, _ah = ax.bbox.bounds
        _axes_rect = (_ax0, _ay0, _ax0 + _aw, _ay0 + _ah)

        def _make(cand):
            (xy, dx, dy, ha, va) = cand
            kw = dict(xytext=(dx, dy), textcoords="offset points", ha=ha, va=va,
                      fontsize=fontsize, color=color, zorder=zorder,
                      annotation_clip=False, bbox=bbox_style)
            if fontweight:
                kw["fontweight"] = fontweight
            if arrow:
                kw["arrowprops"] = dict(arrowstyle="-", color=col, lw=0.9, alpha=0.8)
            return ax.annotate(text, xy, **kw)

        def _rect_of(ann):
            fig.canvas.draw()
            _r = fig.canvas.get_renderer()
            # Bbox-patch extent includes the background pad, so labels that
            # merely touch (3px gap) are still detected as colliding.
            try:
                bb = ann.get_bbox_patch().get_window_extent(renderer=_r)
            except Exception:
                bb = ann.get_window_extent(renderer=_r)
            return (float(bb.x0), float(bb.y0), float(bb.x1), float(bb.y1))

        def _ov(a, b):
            return (max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
                    * max(0.0, min(a[3], b[3]) - max(a[1], b[1])))

        def _outside(r):
            _ix = max(0.0, min(r[2], _axes_rect[2]) - max(r[0], _axes_rect[0]))
            _iy = max(0.0, min(r[3], _axes_rect[3]) - max(r[1], _axes_rect[1]))
            return (r[2] - r[0]) * (r[3] - r[1]) - _ix * _iy

        def _seg_hits(x1, y1, x2, y2, rect):
            # Liang-Barsky: does segment (x1,y1)-(x2,y2) intersect rect?
            _dx, _dy = x2 - x1, y2 - y1
            _t0, _t1 = 0.0, 1.0
            for _p, _q in ((-_dx, x1 - rect[0]), (_dx, rect[2] - x1),
                           (-_dy, y1 - rect[1]), (_dy, rect[3] - y1)):
                if _p == 0:
                    if _q < 0:
                        return False
                else:
                    _r = _q / _p
                    if _p < 0:
                        _t0 = max(_t0, _r)
                    else:
                        _t1 = min(_t1, _r)
                    if _t0 > _t1:
                        return False
            return True

        _leader_disp = None
        _best = None
        for _ci, _cand in enumerate(cand_list):
            _ann = _make(_cand)
            _rect = _rect_of(_ann)
            _ov_total = sum(_ov(_rect, (p[0] - 5, p[1] - 5, p[2] + 5, p[3] + 5)) for p in _placed)
            _ov_total += sum(_ov(_rect, (o[0] - 3, o[1] - 3, o[2] + 3, o[3] + 3))
                             for o in (extra_obstacles or []))
            _out = _outside(_rect)
            if leader_target is not None:
                if _leader_disp is None:
                    _leader_disp = ax.transData.transform(leader_target)
                _cx = 0.5 * (_rect[0] + _rect[2]); _cy = 0.5 * (_rect[1] + _rect[3])
                if any(_seg_hits(_cx, _cy, float(_leader_disp[0]), float(_leader_disp[1]),
                                 (p[0] - 3, p[1] - 3, p[2] + 3, p[3] + 3)) for p in _placed):
                    _ov_total += 1e7
            if soft_obstacles is None and leader_target is None and _ov_total <= 0 and _out <= 0:
                _placed.append(_rect)
                return _ann
            _soft = sum(_ov(_rect, _s) for _s in (soft_obstacles or []))
            _score = (_ov_total + _out, _soft, _ci)
            if _best is None or _score < _best[0]:
                _best = (_score, _cand)
            _ann.remove()
        _ann = _make(_best[1])
        _placed.append(_rect_of(_ann))
        return _ann

    # point labels: highs above / lows below (mirrored for Inverse W), with
    # candidate offsets tried in order against placed label bboxes. When
    # points are close (e.g. P and R at near-equal prices), later labels
    # shift sideways or stack instead of colliding into one string.
    def _pt_candidates(x, y, dy, va, base_dx, base_ha):
        _flip_dy = -12 if dy > 0 else 12
        _flip_va = "top" if va == "bottom" else "bottom"
        _stack_dy = 26 if dy > 0 else -26
        return [
            ((x, y), base_dx, dy, base_ha, va),
            ((x, y), 34, dy, "left", va),
            ((x, y), -34, dy, "right", va),
            ((x, y), 0, _stack_dy, "center", va),
            ((x, y), 34, _stack_dy, "left", va),
            ((x, y), -34, _stack_dy, "right", va),
            ((x, y), 0, _flip_dy, "center", _flip_va),
            ((x, y), 34, _flip_dy, "left", _flip_va),
            ((x, y), -34, _flip_dy, "right", _flip_va),
        ]

    _labels = [p[2] for p in pts]
    for k, (x, y, lab) in enumerate(zip(px, py, _labels)):
        # L/P/R are highs for W and lows for Inverse W; B1/B2 (T1/T2) opposite.
        is_high_pt = (direction == 1) if lab in ("L", "P", "R") else (direction == -1)
        dy, va = (10, "bottom") if is_high_pt else (-10, "top")
        if x < 0.08 * len(sub):
            ha, dx = "left", 2
        elif x > 0.92 * len(sub):
            ha, dx = "right", -2
        else:
            ha, dx = "center", 0
        if lab == "R":
            ha, dx = "right", -6
        _place_label(f"{lab} {y:,.2f}", _pt_candidates(x, y, dy, va, dx, ha),
                     fontsize=6.8, color=col)
    # neckline horizontal through B1..R
    neck_x0 = e["b1"] - start
    neck_x1 = e["R_idx"] - start
    ax.plot([neck_x0, max(neck_x1, c_idx - start)], [e["neck"], e["neck"]],
            color=col, lw=1.0, ls="--", alpha=0.75, zorder=5)
    # No separate neck text label: the P point label already shows the
    # neckline price (P sits on the neckline) and the legend identifies the
    # dashed line. A floating "Neck ..." text was repeatedly struck through
    # by the B2/T2->R leg or collided with the R label in testing.
    # Fixed 1:2 bracket plan: both horizontal levels span confirmation ->
    # right edge so the whole scan window is visible.
    target = e["target"]
    stop = float(e.get("stop_price", e["b2_price"]))
    _line_x0 = c_idx - start
    _line_x1 = len(sub) - 1
    ax.plot([_line_x0, _line_x1], [target, target], color=YEL,
            lw=0.9, ls=":", alpha=0.75, zorder=4)
    ax.plot([_line_x0, _line_x1], [stop, stop], color=DN,
            lw=0.9, ls="--", alpha=0.75, zorder=4)
    # Exit X marker drawn before the labels so its bbox is a hard obstacle.
    _exit_xy = None
    if exit_kind in ("target", "stop") and exit_idx is not None and start <= exit_idx <= end:
        _ex = exit_idx - start
        _ey = target if exit_kind == "target" else stop
        _ex_col = YEL if exit_kind == "target" else DN
        _exit_xy = (float(_ex), float(_ey))
        ax.scatter([_ex], [_ey], marker="X", s=85, color=_ex_col,
                   edgecolor=BG, linewidth=0.8, zorder=11)
    fig.canvas.draw()
    _exit_obstacle: list[tuple[float, float, float, float]] = []
    if _exit_xy is not None:
        _hx_d, _hy_d = ax.transData.transform(_exit_xy)
        _exit_obstacle.append((float(_hx_d) - 16, float(_hy_d) - 16,
                               float(_hx_d) + 16, float(_hy_d) + 16))
    # TP/SL labels: interior side of the line first, then outside, near the
    # right end then the left end, with extra vertical offsets when the two
    # levels are close together.
    _tgt_dy, _tgt_va = (-5, "top") if direction == 1 else (5, "bottom")
    _tgt_out_dy, _tgt_out_va = (5, "bottom") if direction == 1 else (-5, "top")
    _sl_dy, _sl_va = (5, "bottom") if direction == 1 else (-5, "top")
    _sl_out_dy, _sl_out_va = (-5, "top") if direction == 1 else (5, "bottom")

    def _line_cands(y, dy, va, out_dy, out_va):
        _cands = []
        for _x, _ha, _hdx in ((_line_x1, "right", -4), (_line_x0, "left", 4)):
            for _d, _v in ((dy, va), (out_dy, out_va), (2 * dy, va),
                           (2 * out_dy, out_va), (3 * dy, va), (3 * out_dy, out_va)):
                _cands.append(((float(_x), y), _hdx, _d, _ha, _v))
        _mx = 0.5 * (_line_x0 + _line_x1)
        for _d, _v in ((dy, va), (out_dy, out_va), (2 * dy, va), (2 * out_dy, out_va)):
            _cands.append(((_mx, y), 0, _d, "center", _v))
        return _cands

    _place_label(f"TP {target:,.2f} (+2R)",
                 _line_cands(target, _tgt_dy, _tgt_va, _tgt_out_dy, _tgt_out_va),
                 fontsize=6.5, color=YEL, extra_obstacles=_exit_obstacle)
    _place_label(f"SL {stop:,.2f} (-1R)",
                 _line_cands(stop, _sl_dy, _sl_va, _sl_out_dy, _sl_out_va),
                 fontsize=6.5, color=DN, extra_obstacles=_exit_obstacle)
    # Actual exit label, anchored on the X marker.
    if _exit_xy is not None and exit_idx is not None:
        _ex_time = df.index[exit_idx].strftime("%H:%M")
        _ehdy = 14 if direction == 1 else -14
        _ehva = "bottom" if direction == 1 else "top"
        _ehva_opp = "top" if direction == 1 else "bottom"
        _ehha, _ehdx = (("right", -6) if _ex > 0.9 * len(sub)
                        else (("left", 6) if _ex < 0.08 * len(sub) else ("center", 0)))
        _ex_txt = (f"TP hit {_ex_time} (+2R)" if exit_kind == "target"
                   else f"SL hit {_ex_time} (-1R)")
        _ex_cands = [
            ((_ex, _ey), _ehdx, _ehdy, _ehha, _ehva),
            ((_ex, _ey), -34, _ehdy, "right", _ehva),
            ((_ex, _ey), 34, _ehdy, "left", _ehva),
            ((_ex, _ey), -58, _ehdy, "right", _ehva),
            ((_ex, _ey), 58, _ehdy, "left", _ehva),
            ((_ex, _ey), 0, 2 * _ehdy, "center", _ehva),
            ((_ex, _ey), -48, 2 * _ehdy, "right", _ehva),
            ((_ex, _ey), 48, 2 * _ehdy, "left", _ehva),
            ((_ex, _ey), 0, -_ehdy, "center", _ehva_opp),
            ((_ex, _ey), -34, -_ehdy, "right", _ehva_opp),
            ((_ex, _ey), 34, -_ehdy, "left", _ehva_opp),
            ((_ex, _ey), -58, -2 * _ehdy, "right", _ehva_opp),
            ((_ex, _ey), 58, -2 * _ehdy, "left", _ehva_opp),
        ]
        _place_label(_ex_txt, _ex_cands, fontsize=6.6, color=_ex_col, zorder=13)
    # entry marker at the confirmation close
    bx = c_idx - start
    ax.scatter([bx], [e["conf_close"]], marker="^" if direction == 1 else "v",
               s=95, color=col, edgecolor=BG, linewidth=1.0, zorder=10)
    # ENTRY callout: candidate offsets (direction-outside first, then inside,
    # right then left) checked against the actually placed point/TP/SL/exit
    # label bboxes; first non-overlapping, in-axes candidate wins.
    _entry_cands = ([(90, 36), (90, -40), (-90, 36), (-90, -40), (0, 48), (0, -48)] if direction == 1
                    else [(90, -36), (90, 40), (-90, -36), (-90, 40), (0, -48), (0, 48)])
    _entry_far = [(140, 36), (140, -40), (-140, 36), (-140, -40), (0, 72), (0, -72),
                  (70, 64), (-70, 64), (70, -68), (-70, -68)]
    if direction == -1:
        _entry_far = [(_dx, -_dy) for _dx, _dy in _entry_far]
    _entry_cands = _entry_cands + _entry_far
    # Hard obstacle: padded bbox around the exit X marker (never cover it).
    # Soft obstacles: the stop and 2R target lines (prefer an ENTRY box that
    # does not sit across either when a label-clear alternative exists).
    _entry_soft: list[tuple[float, float, float, float]] = []
    for _ly in (target, stop):
        _tx0_d, _ty_d = ax.transData.transform((_line_x0, _ly))
        _tx1_d, _ = ax.transData.transform((_line_x1, _ly))
        _entry_soft.append((min(float(_tx0_d), float(_tx1_d)), float(_ty_d) - 3,
                            max(float(_tx0_d), float(_tx1_d)), float(_ty_d) + 3))
    _entry_ann = _place_label(
        f"ENTRY {df.index[c_idx].strftime('%H:%M')} {e['conf_close']:,.2f}",
        [((bx, e["conf_close"]), _dx, _dy, "center", "center") for _dx, _dy in _entry_cands],
        fontsize=6.8, color=FG, zorder=13, arrow=False,
        bbox_style=dict(boxstyle="round,pad=0.22", fc="#161B22", ec=col, lw=0.7, alpha=1.0),
        extra_obstacles=_exit_obstacle, soft_obstacles=_entry_soft,
        leader_target=(bx, e["conf_close"]),
    )
    # Leader as a separate low-zorder annotation (zorder 7, below the opaque
    # point-label boxes at 12/13): the ENTRY annotation's own arrow patch
    # inherits its zorder 13 at draw time, so set_zorder on it does not hide
    # the line under label boxes. The geometric check above already prefers
    # a path that crosses no placed label; this layering covers fallbacks.
    fig.canvas.draw()
    _entry_bb = _entry_ann.get_bbox_patch().get_window_extent(renderer=fig.canvas.get_renderer())
    _entry_cx = 0.5 * (float(_entry_bb.x0) + float(_entry_bb.x1))
    _entry_cy = 0.5 * (float(_entry_bb.y0) + float(_entry_bb.y1))
    _entry_cx_d, _entry_cy_d = ax.transData.inverted().transform((_entry_cx, _entry_cy))
    _leader = ax.annotate(
        "", (bx, e["conf_close"]), xytext=(float(_entry_cx_d), float(_entry_cy_d)),
        textcoords="data", annotation_clip=False, zorder=7,
        arrowprops=dict(arrowstyle="-", color=col, lw=0.9, alpha=0.8))
    fig.canvas.draw()
    if getattr(_leader, "arrow_patch", None) is not None:
        _leader.arrow_patch.set_zorder(7)
    # limits (12% y padding so top/bottom point labels are never clipped)
    ax.set_ylim(lo_v - ypad, hi_v + ypad)
    ax.set_xlim(-0.8, len(sub) - 0.2)
    # ~8 evenly spaced ticks; never append a last tick too close to previous
    _nt = min(8, len(sub))
    ticks = sorted({int(round(v)) for v in np.linspace(0, len(sub) - 1, _nt)})
    labs = []
    _prev_date = None
    for _ti, t in enumerate(ticks):
        ts = sub.index[t]
        _d = ts.strftime("%Y-%m-%d")
        if _ti == 0 and _d != day:
            labs.append(ts.strftime("%d %H:%M"))
        elif _prev_date is not None and _d != _prev_date:
            labs.append(ts.strftime("%d %H:%M"))
        else:
            labs.append(ts.strftime("%H:%M"))
        _prev_date = _d
    ax.set_xticks(ticks)
    # Edge ticks align outward so long date labels never clip at figure edges.
    _tick_lbls = ax.set_xticklabels(labs, fontsize=6.8)
    if _tick_lbls:
        _tick_lbls[0].set_ha("left")
        _tick_lbls[-1].set_ha("right")
    ax.yaxis.set_major_formatter(lambda v, _: f"{v:,.0f}")
    ax.tick_params(axis="y", labelsize=6.8)
    ax.grid(color=GRID, lw=0.45, alpha=0.65, zorder=0)
    for spine in ax.spines.values():
        spine.set_color("#30363D")
    if exit_kind in ("target", "stop") and exit_idx is not None:
        _suffix = (f"TP hit {df.index[exit_idx].strftime('%H:%M')} (+2R)" if exit_kind == "target"
                   else f"SL hit {df.index[exit_idx].strftime('%H:%M')} (-1R)")
    elif e["partial"]:
        _suffix = "open / no exit yet (0R)"
    else:
        _suffix = "open at day end (0R)"
    title_lab = "L -> B1 -> P -> B2 -> R" if direction == 1 else "L -> T1 -> P -> T2 -> R"
    ax.set_title(
        f"{day} · {e['tf']} · #{e['num']} {e['variant']} · {title_lab} · {_suffix}",
        fontsize=10.6, color=FG, loc="left", fontweight="bold", pad=30,
    )
    # Quality badge in the title strip, top-right (clear of the left-aligned
    # title text and of the legend row below it).
    _q_badge, _q_color = _quality_display(e)
    ax.text(0.995, 1.17, f"Quality {_q_badge}",
            transform=ax.transAxes, ha="right", va="center", fontsize=8.5,
            fontweight="bold", color=BG, zorder=20,
            bbox=dict(boxstyle="round,pad=0.35", fc=_q_color, ec="none", alpha=1.0))
    # Legend OUTSIDE the plot area (above axes, below title) so it can never
    # cover candles or point labels; top margin reserved in subplots_adjust.
    ax.legend(
        handles=[
            plt.Line2D([], [], color=col, lw=2.0, label=e["variant"] + " full 5-point structure"),
            plt.Line2D([], [], color=col, lw=1.0, ls="--", label="neckline (middle P)"),
            plt.Line2D([], [], color=DN, lw=1.0, ls="--", label="stop B2/T2 (-1R)"),
            plt.Line2D([], [], color=YEL, lw=1.0, ls=":", label="1:2 target (+2R)"),
            plt.Line2D([], [], marker="^" if direction == 1 else "v", color=col, lw=0,
                       markersize=7, label="Entry"),
            plt.Line2D([], [], marker="X", color=FG, lw=0, markersize=7, label="exit X"),
        ],
        loc="lower left", bbox_to_anchor=(0, 1.005), fontsize=6.4, ncol=6,
        framealpha=0.9, handlelength=1.5, columnspacing=1.0, borderaxespad=0,
        facecolor="#161B22", edgecolor="#30363D", labelcolor=FG,
    )
    fig.subplots_adjust(left=0.062, right=0.988, top=0.79, bottom=0.12)
    slug = e["variant"].replace(" ", "_")
    fn = f"MNQ_{day}_{e['num']:02d}_{e['tf']}_{slug}.png"
    fig.savefig(FIG / fn, dpi=110)
    plt.close(fig)
    return f"patterns/{fn}"


CSS = (
    "body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;"
    "max-width:1180px;margin:0 auto;padding:24px;line-height:1.5}"
    "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
    "h2{border-left:4px solid #1F6FEB;padding-left:10px;margin-top:28px}"
    "table{border-collapse:collapse;width:100%;margin:10px 0 16px;font-size:11.5px}"
    "th,td{border:1px solid #30363D;padding:4px 5px;text-align:right;"
    "font-variant-numeric:tabular-nums;vertical-align:top}"
    "th:first-child,td:first-child{text-align:left}th{background:#161B22;color:#E6EDF3}"
    "img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px;"
    "margin:8px 0 18px;display:block}"
    ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#B1BAC4}"
    ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
    ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}"
    ".example{background:#161B22;border-left:3px solid #58A6FF;padding:8px 12px;margin:12px 0}"
    ".rr-cards{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 14px}"
    ".rr-card{background:#161B22;border:1px solid #30363D;border-radius:8px;padding:10px 12px;min-width:150px;flex:1}"
    ".rr-card-lab{font-size:10px;color:#8B949E;text-transform:uppercase;letter-spacing:.04em}"
    ".rr-card-val{font-size:20px;font-weight:700;color:#E6EDF3;line-height:1.25}"
    ".rr-card-sub{font-size:10.5px;color:#B1BAC4}"
    "table.rr-cal{border-collapse:separate;border-spacing:4px}"
    "table.rr-cal th{border:none;background:transparent;color:#8B949E;font-size:11px}"
    "table.rr-cal td{border:1px solid #30363D;background:#161B22;border-radius:8px;padding:7px 8px;vertical-align:top;width:12.5%;text-align:left}"
    "table.rr-cal td.rr-strong{background:rgba(63,185,80,.16);border-color:#3FB950}"
    "table.rr-cal td.rr-mid{background:rgba(210,153,34,.15);border-color:#D29922}"
    "table.rr-cal td.rr-weak{background:rgba(248,81,73,.13);border-color:#F85149}"
    "table.rr-cal td.rr-flat{background:rgba(139,148,158,.12);border-color:#8B949E}"
    "table.rr-cal td.rr-blank{background:transparent;border-color:transparent}"
    "table.rr-cal td.rr-week{background:#161B22;text-align:center}"
    ".rr-date{font-size:11px;font-weight:700;color:#E6EDF3}"
    ".rr-val{font-size:17px;font-weight:700;line-height:1.2}"
    ".rr-strong .rr-val{color:#3FB950}.rr-mid .rr-val{color:#D29922}.rr-weak .rr-val{color:#F85149}.rr-flat .rr-val{color:#B1BAC4}.rr-none .rr-val{color:#8B949E}"
    ".rr-sub{font-size:10px;color:#B1BAC4;line-height:1.35}"
    ".rr-week-lab{font-size:10px;color:#8B949E;text-transform:uppercase;letter-spacing:.04em}"
    ".rr-legend{font-size:11px;color:#B1BAC4;margin:6px 0 2px}"
    ".rr-chip{display:inline-block;padding:1px 8px;border-radius:8px;border:1px solid #30363D;margin-right:4px;color:#E6EDF3}"
    ".qAplus,.qA,.qB,.qC,.qD{display:inline-block;padding:1px 7px;border-radius:8px;color:#0D1117;font-weight:700}"
    ".qAplus{background:#39D2C0}.qA{background:#3FB950}.qB{background:#58A6FF}.qC{background:#D29922}.qD{background:#F85149}"
    "td.pos{color:#3FB950;font-weight:600}td.neg{color:#F85149;font-weight:600}"
    "td.wrow{color:#3FB950;font-weight:600}td.irow{color:#F85149;font-weight:600}"
    ".pills a{display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;"
    "border:1px solid #30363D;border-radius:4px;color:#E6EDF3;text-decoration:none;font-size:12px}"
    ".pills a:hover{background:#161B22;border-color:#58A6FF}"
    ".small{font-size:11px}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}"
    ".table-scroll{overflow-x:auto}"
    "figure{margin:16px 0 24px}figcaption{font-size:11px;color:#B1BAC4;margin-top:2px}"
)


def fmt_time(v: str | None) -> str:
    if not v:
        return "—"
    try:
        ts = pd.Timestamp(str(v))
        if ts.tzinfo is None:
            ts = ts.tz_localize(IST)
        return ts.tz_convert(IST).strftime("%d %b %H:%M IST")
    except Exception:
        return html.escape(str(v))


def fmt_price(v, decimals=2) -> str:
    try:
        return f"{float(v):,.{decimals}f}"
    except Exception:
        return "—"


def pct_cls(v):
    if v is None or not np.isfinite(v):
        return "", "—"
    return ("pos" if v > 0 else "neg"), f"{v:+.2f}%"


def fmt_r(v) -> str:
    _v = float(v)
    return "0.00R" if abs(_v) < 1e-9 else f"{_v:+.2f}R"


def r_cls(v) -> str:
    _v = float(v)
    return "pos" if _v > 0 else ("neg" if _v < 0 else "dim")


def plural(n: int, word: str) -> str:
    return f"{int(n)} {word}{'' if int(n) == 1 else 's'}"


def hhmm(v) -> str:
    if not v:
        return "—"
    try:
        return pd.Timestamp(str(v)).tz_convert(IST).strftime("%H:%M")
    except Exception:
        return html.escape(str(v))


def main():
    manifest = fetch_if_needed()
    frames = {tf: load(tf) for tf in TFS}
    pivots_by_tf = {}
    raw_all: dict[str, list[dict]] = {}
    all_events: list[dict] = []
    for tf in TFS:
        df = frames[tf]
        hh, ll = get_swings(df, {})
        H = [i for i, _ in hh]
        L = [i for i, _ in ll]
        pivots_by_tf[tf] = (H, L)
        raw = scan_tf(tf, df)
        enriched = enrich(df, tf, raw, (H, L))
        raw_all[tf] = enriched
        all_events.extend(enriched)
        print(tf, "raw enriched", len(enriched))

    # Chart EVERY valid event individually (no one-primary-per-group
    # selection): an event is charted iff chart_gate_pass (enrich):
    # compact/local gate for BOTH directions (outer_leg<=24, paired_span
    # <=20, conf_delay<=max(12,paired_span)+2, total span<=48 bars) AND
    # (any confirmed W | Inverse W passing the outer-shoulder M gate).
    # Non-charted raw events remain in events.csv/json flagged
    # chart_gate_pass=false. `selected` is retained as the charted set
    # (selected_primary/charted in exports).
    selected: list[dict] = [e for e in all_events if e.get("chart_gate_pass")]
    sel_ids = {id(e) for e in selected}
    for e in all_events:
        e["selected"] = id(e) in sel_ids
        e["charted"] = id(e) in sel_ids
    selected.sort(key=lambda e: (e["conf_time"], TF_RANK[e["tf"]], e["direction"]))
    by_day: dict[str, list[dict]] = {}
    for e in selected:
        by_day.setdefault(e["day"], []).append(e)
    for d in by_day:
        by_day[d].sort(key=lambda e: (e["conf_time"], TF_RANK[e["tf"]], e["direction"]))
        for i, e in enumerate(by_day[d], 1):
            e["num"] = i
            e["chart"] = plot_pattern(d, e, frames[e["tf"]])

    dec_dates = sorted({
        ts.strftime("%Y-%m-%d") for ts in frames["5m"].index
        if START <= ts <= pd.Timestamp(frames["5m"].index[-1])
    })
    latest = frames["5m"].index[-1]

    # Monthly outcome summary on displayed charted signals
    def outcome_row(label: str, sub: list[dict]) -> str:
        if not sub:
            return f"<tr><td>{label}</td><td>0</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>"
        n = len(sub)
        after = [e["after5_pct"] for e in sub if e["after5_pct"] is not None]
        mfe = [e["mfe_pct"] for e in sub if e["mfe_pct"] is not None]
        mae = [e["mae_pct"] for e in sub if e["mae_pct"] is not None]
        hit = sum(1 for e in sub if e["exit_kind"] == "target")
        net_r = float(sum(e["outcome_r"] for e in sub))
        win = sum(1 for v in after if v > 0)
        avg = float(np.mean(after)) if after else None
        return (
            f"<tr><td>{label}</td><td>{n}</td>"
            f"<td>{win}/{len(after)} ({win/len(after)*100:.1f}%)</td>"
            f"<td class=\"{'pos' if avg and avg > 0 else 'neg'}\">{avg:+.3f}%</td>"
            f"<td>{hit}/{n} ({hit/n*100:.1f}%)</td>"
            f"<td class=\"{r_cls(net_r)}\">{fmt_r(net_r)}</td>"
            f"<td class=\"pos\">+{float(np.mean(mfe)):.2f}%</td>"
            f"<td class=\"neg\">{float(np.mean(mae)):.2f}%</td>"
            f"<td class=\"dim\">signed +5 vs MFE / MAE</td></tr>"
        )

    summary_rows = []
    for tf in TFS:
        for variant in ("W", "Inverse W"):
            sub = [e for e in selected if e["tf"] == tf and e["variant"] == variant]
            summary_rows.append(outcome_row(f"{tf} · {variant}", sub))
    summary_rows.append(outcome_row("ALL TF · W", [e for e in selected if e["variant"] == "W"]))
    summary_rows.append(outcome_row("ALL TF · Inverse W", [e for e in selected if e["variant"] == "Inverse W"]))

    def wr(tf: str, variant: str) -> str:
        vals = [e["after5_pct"] for e in selected if e["tf"] == tf and e["variant"] == variant and e["after5_pct"] is not None]
        if not vals:
            return "n/a"
        return f"{sum(v > 0 for v in vals)}/{len(vals)} ({sum(v > 0 for v in vals)/len(vals)*100:.1f}%)"
    w_desc = " · ".join(f"{tf} {wr(tf, 'W')}" for tf in TFS)
    iw_desc = " · ".join(f"{tf} {wr(tf, 'Inverse W')}" for tf in TFS)

    # day pills
    pills = []
    for d in dec_dates:
        evs = by_day.get(d, [])
        w = sum(e["variant"] == "W" for e in evs)
        iw = len(evs) - w
        pills.append(f'<a href="#day-{d}">{d[5:]} <span class="up">W{w}</span> <span class="dn">IW{iw}</span></a>')
    pills_html = "".join(pills)

    sections = []
    for d in dec_dates:
        evs = by_day.get(d, [])
        weekday = dt.date.fromisoformat(d).strftime("%A")
        partial_note = (
            ' · <span class="warn" style="padding:2px 5px;margin:0">PARTIAL / latest data</span>'
            if d == latest.strftime("%Y-%m-%d") else ""
        )
        counts = []
        for tf in TFS:
            w = sum(e["tf"] == tf and e["variant"] == "W" for e in evs)
            iw = sum(e["tf"] == tf and e["variant"] == "Inverse W" for e in evs)
            if w or iw:
                counts.append(f"{tf}: <span class=\"up\">{w} W</span> / <span class=\"dn\">{iw} IW</span>")
        counts_html = " · ".join(counts) if counts else '<span class="dim">no confirmed W / Inverse W</span>'
        rows = []
        figures = []
        for e in evs:
            is_w = e["variant"] == "W"
            pat_cls = "wrow" if is_w else "irow"
            v5, t5 = pct_cls(e["after5_pct"])
            if e["after5_partial"]:
                t5 += "*"
            if e["exit_kind"] == "target":
                exit_txt, exit_cls = f"TP {hhmm(e['exit_time'])} (+2R)", "pos"
            elif e["exit_kind"] == "stop":
                exit_txt, exit_cls = f"SL {hhmm(e['exit_time'])} (-1R)", "neg"
            else:
                exit_txt, exit_cls = "Open (0R)", "dim"
            r_txt, r_cls_ = fmt_r(e["outcome_r"]), r_cls(e["outcome_r"])
            def cell(time_v, price_v):
                return f'<span class="dim">{fmt_time(time_v)}</span><br>{fmt_price(price_v)}'
            q_badge, _ = _quality_display(e)
            q_cls = "q" + str(e.get("quality_grade", "C")).replace("+", "plus")
            rows.append(
                "<tr>"
                f"<td>#{e['num']}</td><td>{e['tf']}</td>"
                f"<td class=\"{pat_cls}\">{e['variant']}</td>"
                f"<td><span class=\"{q_cls}\">{q_badge}</span></td>"
                f"<td>{float(e.get('avg_wick', 0)):.2f} / {float(e.get('max_wick', 0)):.2f}</td>"
                f"<td class=\"{'pos' if e.get('hold3_pass') is True else ('neg' if e.get('hold3_pass') is False else 'dim')}\">"
                f"{'✓' if e.get('hold3_pass') is True else ('✗' if e.get('hold3_pass') is False else '–')}</td>"
                f"<td>{cell(e['L_time'], e['L_price'])}</td>"
                f"<td>{cell(e['b1_time'], e['b1_price'])}</td>"
                f"<td>{cell(e['p_time'], e['p_price'])}</td>"
                f"<td>{cell(e['b2_time'], e['b2_price'])}</td>"
                f"<td>{cell(e['R_time'], e['R_price'])}</td>"
                f"<td>{fmt_price(e['neck'])}</td>"
                f"<td>{fmt_price(e['depth_pct'])}%</td>"
                f"<td>{e.get('sim_pct', 0):.2f}%</td>"
                f"<td>{e.get('min_side_frac', 0):.3f}</td>"
                f"<td>{e.get('L_frac', 0):.2f}/{e.get('R_frac', 0):.2f} ({e.get('outer_pct', 0):.3f}%)</td>"
                f"<td>{cell(e['conf_time'], e['conf_close'])}</td>"
                f"<td>{fmt_price(e['stop_price'])}</td>"
                f"<td>{float(e['risk_points']):.2f}</td>"
                f"<td>{fmt_price(e['target'])}</td>"
                f"<td class=\"{exit_cls}\">{exit_txt}</td>"
                f"<td class=\"{r_cls_}\">{r_txt}</td>"
                f"<td class=\"{v5}\">{t5}</td>"
                "</tr>"
            )
            figures.append(
                f'<figure><img loading="lazy" src="figures/{e["chart"]}" '
                f'alt="MNQ {d} #{e["num"]} {e["tf"]} {e["variant"]} full pattern chart"/>'
                f'<figcaption>Quality {q_badge} · #{e["num"]} · {e["tf"]} · {e["variant"]} · full 5-point '
                f'{"L → B1 → P → B2 → R" if is_w else "L → T1 → P → T2 → R"} · '
                f'B1/T1 {fmt_time(e["b1_time"])} → P {fmt_time(e["p_time"])} → B2/T2 {fmt_time(e["b2_time"])} → '
                f'entry {fmt_time(e["conf_time"])} @ {fmt_price(e["conf_close"])} · '
                f'stop {fmt_price(e["stop_price"])} · risk {float(e["risk_points"]):.2f} pts · '
                f'2R target {fmt_price(e["target"])} · exit {exit_txt} · outcome {r_txt}</figcaption></figure>'
            )
        if evs:
            table_html = (
                '<div class="table-scroll"><table>'
                '<tr><th>#</th><th>TF</th><th>Pattern</th><th>Quality</th><th>Wick avg/max</th><th>Hold 3</th><th>L — outer peak/trough</th>'
                '<th>B1/T1 — first bottom/top</th><th>P — middle peak/trough (neckline)</th><th>B2/T2 — second bottom/top (stop)</th>'
                '<th>R — outer peak/trough</th><th>Neck</th><th>Depth</th>'
                '<th>Sim %</th><th>Side frac</th><th>Outer L/R frac (Δ%)</th>'
                '<th>Entry close</th><th>Stop</th><th>Risk pts</th><th>2R target</th>'
                '<th>Exit (same IST day)</th><th>R outcome</th><th>Signed +5 bars*</th></tr>'
                + "".join(rows) + "</table></div>"
            )
        else:
            table_html = '<p class="dim">No confirmed W or Inverse W on this IST day.</p>'
        sections.append(
            f'<section id="day-{d}"><h2>{d} · {weekday}{partial_note}</h2>'
            f'<p class="small">{counts_html}</p>{table_html}{"".join(figures)}</section>'
        )

    howto_html = """<div class="good"><b>How to read this report (all times are India IST, with explicit dates):</b><br>
• <b>Each day section</b> = patterns whose breakout confirmation happened on that IST calendar date. MNQ trades almost around the clock, so a pattern under e.g. “2 Dec” may have started on 30 Nov or 1 Dec IST — that is the previous US afternoon/evening session. Always check the date in each time cell.<br>
• <b>Each table cell shows two lines:</b> the date/time on top (e.g. “02 Dec 00:00 IST”) and the price below it.<br>
• <b>W (green, bullish):</b> L (left outer peak) → B1 (first bottom low) → P (middle peak = neckline) → B2 (second bottom low) → R (right outer/breakout peak). Confirmed when a candle <i>closes above</i> P after B2.<br>
• <b>Inverse W (red, bearish):</b> L (left outer trough) → T1 (first top high) → P (middle trough = neckline) → T2 (second top high) → R (right outer/breakdown trough). Confirmed when a candle <i>closes below</i> P after T2.<br>
• <b>Columns:</b> Neck = the P price (central pivot: W high / Inverse W low; other highs/lows inside the pair may overshoot it only by max(0.05% of mean price, 0.1×ATR)) · Depth = pattern height from P to the bottoms/tops · Entry close = closing price of the confirming candle (the entry) · Stop = B2/T2 structural pivot (B2 low for W, T2 high for Inverse W) · Risk pts = |entry − stop| · 2R target = entry ± 2×risk · Exit (same IST day) = first bracket touch after confirmation, shown as TP HH:MM (+2R) green, SL HH:MM (−1R) red or Open (0R) dim · R outcome = +2R / −1R / 0R · Hold 3 = the next three closes all stay on the breakout side of the neckline within the post-hold tolerance (✓ hold, ✗ failure, – fewer than 3 bars available) · Signed +5 bars* = move 5 bars after breakout in the pattern's direction (+ = favourable for that pattern; * = fewer than 5 bars available).<br>
• <b>Fixed 1:2 bracket plan (paper geometry only):</b> entry = confirmation close; stop = B2/T2 pivot; risk = |entry − stop|; target = entry + 2×risk for W / entry − 2×risk for Inverse W. Bars after confirmation (conf+1) through the end of that same IST calendar day are scanned for a stop touch (W low ≤ stop / Inverse W high ≥ stop) and a target touch (W high ≥ target / Inverse W low ≤ target). If both are touched on one bar the stop is assumed first (conservative). Target only = +2R, stop only = −1R, neither = open 0R. This is not realised P&amp;L and not a trade recommendation.<br>
• <b>Charts</b> draw exactly L → B1/T1 → P → B2/T2 → R (solid zigzag); dashed = neckline, dotted yellow = 1:2 target (+2R), dashed red = B2/T2 stop (−1R), triangle = entry, X = actual exit (yellow TP, red SL; no X when open). Chart height grows dynamically with the number of plotted bars (4.7in up to 50 bars, +0.05in per extra bar, capped at 10.5in) so longer time spans are not vertically squeezed.<br>
• <b>Display rule:</b> only compact, local structures are charted — L is the nearest neckline close-crossing bar before B1/T1 (W: first close back below P; Inverse W: first close back above P; if that bar fails the leg-envelope/compact checks, the last bar beyond P is tried instead), and for both W and Inverse W the outer leg (L to first pivot) is at most 24 bars, the first-to-second pivot span is 4–20 bars (2-bar inner legs each are the minimum), confirmation within max(12, that span)+2 bars (two-bar grace: B2/T2 needs two right bars and the scanner's confirmation horizon is max(25, 3×span)), and the whole pattern at most 48 bars from L to breakout (bar counts on that chart's timeframe, so no multi-day stretched shapes), with no gap over 4 hours between consecutive bars inside the pattern (no weekend/holiday-session breaks), and the breakout must hold on the very next bar (its close must stay within a small tolerance of the neckline — an immediate crossback back through the neckline is a failed breakout and is not charted). Inverse Ws must additionally have outer shoulders at similar price levels (within 0.35% of each other, each 2–100% of pattern depth beyond the neckline) so the drawn M is symmetric; the old 0.20% cut had no natural gap in the audited distribution, while 0.35% covers the clean cluster and still rejects clearly lopsided Ms at ≥0.418%. Every raw confirmed signal — charted or not — is in <code>events.csv</code> / <code>events.json</code> (see <code>chart_gate_pass</code>/<code>charted</code>).<br>
• <b>Quality badge (on each chart and in the table):</b> a geometry-only score 0–100 = 100×(0.35·side_score + 0.30·tight_score + 0.10·compact_score + 0.10·outer_score + 0.15·wick_score), where side_score = min(1, min_side_frac/0.80) (paired bottom/top balance, full credit at ≥80%), tight_score = 1−min(sim%,1) (paired price tightness), compact_score = 1−span_bars/60, outer_score = 1 for W (outer-peak price symmetry is not a W requirement) or 1−min(1, outer_pct/0.5) for Inverse W (outer-trough symmetry matters for the M shape), and wick_score = 1−min(1, avg_wick/0.50) (avg pivot wick fraction 0→1, ≥0.50→0). Tiers (legacy grade → descriptive tier + meaning): <b>A+</b> ≥90 → <b>PLATINUM</b> (tight, symmetric, clean-wick), <b>A</b> ≥80 → <b>GOLD</b> (strong geometry), <b>B</b> ≥65 → <b>STANDARD</b> (clean tradable structure), <b>C</b> ≥50 → <b>WEAK</b> (loose/marginal), else <b>D</b> → <b>REJECT</b> (wick-dominated or poor geometry). Wick override: for each of the five pivot bars the extreme wick beyond the candle body is measured as a fraction of the bar range (upper wick for high pivots, lower wick for low pivots); if the average wick fraction is ≥0.40 and the maximum is ≥0.65 the pattern is wick-dominated (the pivots are mostly wick, not body) and its grade/tier is forced to <b>D / REJECT</b> with the displayed score capped at 49, regardless of the formula score (see avg_wick/max_wick/wick_dominated in events.csv). This grades only how clean the drawn shape is (similar inner pivots, compact span, bodies rather than wicks at the pivots; balanced outer shoulders for Inverse W) — it is <b>not</b> a probability of profit and not a trade recommendation.</div>"""

    # Worked example: the Dec 2 15m Inverse W confirming 07:30 IST (L 00:00).
    _ex_cands = [e for e in selected if e["day"] == "2026-12-02" and e["tf"] == "15m"
                 and e["variant"] == "Inverse W"]
    _ex = next((e for e in _ex_cands if str(e["conf_time"]).startswith("2026-12-02 07:30")), None)
    if _ex is None:
        _ex = next((e for e in _ex_cands if e.get("num") == 3), None) or (_ex_cands[0] if _ex_cands else None)
    example_html = ""
    if _ex is not None:
        _ex_exit = (
            f'the 2R target was hit at {fmt_time(_ex["exit_time"])} (+2R)'
            if _ex["exit_kind"] == "target" else
            f'the B2/T2 stop was hit at {fmt_time(_ex["exit_time"])} (−1R)'
            if _ex["exit_kind"] == "stop" else
            'neither level was touched by the end of that IST day (open, 0R)')
        example_html = (
            f'<div class="example"><b>Worked example — 2 Dec, 15m Inverse W #{_ex["num"]} '
            f'(this is the row that used to read confusingly as “02 00:00 …”):</b><br>'
            f'L {fmt_time(_ex["L_time"])} {fmt_price(_ex["L_price"])} → '
            f'T1 {fmt_time(_ex["b1_time"])} {fmt_price(_ex["b1_price"])} → '
            f'P {fmt_time(_ex["p_time"])} {fmt_price(_ex["p_price"])} → '
            f'T2 {fmt_time(_ex["b2_time"])} {fmt_price(_ex["b2_price"])} → '
            f'R {fmt_time(_ex["R_time"])} {fmt_price(_ex["R_price"])}<br>'
            f'Entry: a 15m candle closed at {fmt_price(_ex["conf_close"])} at {fmt_time(_ex["conf_time"])}, '
            f'below the neckline (P) at {fmt_price(_ex["neck"])}. Stop = T2 {fmt_price(_ex["stop_price"])}, '
            f'risk {float(_ex["risk_points"]):.2f} pts, 2R target {fmt_price(_ex["target"])} — and {_ex_exit}.<br>'
            f'In plain words: price made two similar tops, dipped to the middle trough P between them, '
            f'then closed below P — that close confirms the bearish M. The 00:00–07:30 IST window on 2 Dec '
            f'is 1 Dec afternoon/evening in New York, because MNQ trades overnight and day sections are '
            f'grouped by IST confirmation date.</div>'
        )

    # Daily RR calendar (December 2026): each charted pattern carries its
    # fixed 1:2 plan outcome (+2R target / -1R stop / 0R open); a day's value
    # is the sum of those R outcomes, not an average RR.
    _rr_rows = []
    _charted_by_day: dict[str, list[dict]] = {}
    for e in selected:
        _rr_rows.append({
            "day": e["day"], "num": e.get("num"), "tf": e["tf"], "variant": e["variant"],
            "entry": e["entry"], "stop": e["stop_price"],
            "risk_points": e["risk_points"], "target_2r": e["target"],
            "exit_kind": e["exit_kind"], "exit_time": e["exit_time"],
            "exit_price": e["exit_price"], "outcome_r": e["outcome_r"],
            "quality_grade": e.get("quality_grade"), "quality_tier": e.get("quality_tier"),
            "quality_score": e.get("quality_score"),
        })
        _charted_by_day.setdefault(e["day"], []).append(e)
    _raw_by_day: dict[str, int] = {}
    for e in all_events:
        _raw_by_day[e["day"]] = _raw_by_day.get(e["day"], 0) + 1
    _w_total = sum(1 for e in selected if e["variant"] == "W")
    _iw_total = len(selected) - _w_total
    _total_tp = sum(1 for e in selected if e["exit_kind"] == "target")
    _total_sl = sum(1 for e in selected if e["exit_kind"] == "stop")
    _total_open = len(selected) - _total_tp - _total_sl
    _month_net_r = float(sum(e["outcome_r"] for e in selected))
    _latest_day = latest.date()
    _dec_days = [dt.date(2026, 12, d) for d in range(1, 32)]
    _day_stats = []
    for _d in _dec_days:
        _iso = _d.isoformat()
        _evs = _charted_by_day.get(_iso, [])
        _tp = sum(1 for e in _evs if e["exit_kind"] == "target")
        _sl = sum(1 for e in _evs if e["exit_kind"] == "stop")
        _net_r = float(sum(e["outcome_r"] for e in _evs))
        _avg_r = float(np.mean([e["outcome_r"] for e in _evs])) if _evs else None
        _avg_q = round(float(np.mean([e.get("quality_score", 0) for e in _evs]))) if _evs else None
        _day_stats.append({
            "day": _iso, "weekday": _d.strftime("%a"), "charted_n": len(_evs),
            "tp_n": _tp, "sl_n": _sl, "open_n": len(_evs) - _tp - _sl,
            "net_r": round(_net_r, 2),
            "avg_r": round(_avg_r, 4) if _avg_r is not None else None,
            "avg_quality": _avg_q,
            "raw_only_n": _raw_by_day.get(_iso, 0) - len(_evs),
            "_date": _d, "_net_r_raw": _net_r,
        })
    _charted_day_stats = [s for s in _day_stats if s["charted_n"] > 0]
    _best_day = (max(_charted_day_stats, key=lambda s: (s["_net_r_raw"], -s["_date"].toordinal()))
                 if _charted_day_stats else None)
    _worst_day = (min(_charted_day_stats, key=lambda s: (s["_net_r_raw"], s["_date"].toordinal()))
                  if _charted_day_stats else None)
    _best_ties = ([s for s in _charted_day_stats
                   if _best_day and s["day"] != _best_day["day"]
                   and abs(s["_net_r_raw"] - _best_day["_net_r_raw"]) < 1e-9]
                  if _best_day else [])
    _wd_names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    _mondays = [dt.date(2026, 11, 30) + dt.timedelta(days=7 * i) for i in range(5)]
    _rr_cal_rows = []
    _week_rows_html = []
    _stats_by_iso = {s["day"]: s for s in _day_stats}
    for _wi, _mon in enumerate(_mondays, 1):
        _week_label = f"Week {_wi}"
        _week_days = [_mon + dt.timedelta(days=i) for i in range(7)]
        _dec_in_week = [d for d in _week_days if d.month == 12]
        for _d in _dec_in_week:
            _s = _stats_by_iso[_d.isoformat()]
            _rr_cal_rows.append({
                "day": _s["day"], "weekday": _wd_names[_d.weekday()],
                "week_label": _week_label, "charted_n": _s["charted_n"],
                "tp_n": _s["tp_n"], "sl_n": _s["sl_n"], "open_n": _s["open_n"],
                "net_r": _s["net_r"], "avg_r": _s["avg_r"],
                "avg_quality": _s["avg_quality"], "raw_only_n": _s["raw_only_n"],
            })
        _week_evs = [e for d in _dec_in_week for e in _charted_by_day.get(d.isoformat(), [])]
        _week_net = float(sum(e["outcome_r"] for e in _week_evs))
        _week_tp = sum(1 for e in _week_evs if e["exit_kind"] == "target")
        _week_sl = sum(1 for e in _week_evs if e["exit_kind"] == "stop")
        _week_open = len(_week_evs) - _week_tp - _week_sl
        _week_active = len({e["day"] for e in _week_evs})
        _range_lab = f"{_dec_in_week[0].day}–{_dec_in_week[-1].day} Dec"
        if not _week_evs:
            _week_cell = (f'<td class="rr-week rr-none"><div class="rr-week-lab">{_week_label} · {_range_lab}</div>'
                          f'<div class="rr-val">—</div><div class="rr-sub">{"no data" if _dec_in_week[-1] > _latest_day else "no charted patterns"}</div></td>')
        else:
            _wcls = "rr-strong" if _week_net > 0 else ("rr-weak" if _week_net < 0 else "rr-flat")
            _week_cell = (f'<td class="rr-week {_wcls}"><div class="rr-week-lab">{_week_label} · {_range_lab}</div>'
                          f'<div class="rr-val">{fmt_r(_week_net)}</div>'
                          f'<div class="rr-sub">{plural(len(_week_evs), "pattern")} · {plural(_week_active, "day")}</div>'
                          f'<div class="rr-sub">{_week_tp} TP · {_week_sl} SL · {_week_open} open</div></td>')
        _cells = []
        for _d in _week_days:
            if _d.month != 12:
                _cells.append('<td class="rr-cell rr-blank"></td>')
                continue
            _s = _stats_by_iso[_d.isoformat()]
            if _s["charted_n"] > 0:
                _cls = "rr-strong" if _s["_net_r_raw"] > 0 else ("rr-weak" if _s["_net_r_raw"] < 0 else "rr-flat")
                _cells.append(
                    f'<td class="rr-cell {_cls}" title="{_d.strftime("%a %d %b %Y")}"><div class="rr-date">{_d.day}</div>'
                    f'<div class="rr-val">{fmt_r(_s["_net_r_raw"])}</div>'
                    f'<div class="rr-sub">{plural(_s["charted_n"], "pattern")}</div>'
                    f'<div class="rr-sub">{_s["tp_n"]} TP · {_s["sl_n"]} SL · {_s["open_n"]} open</div>'
                    f'<div class="rr-sub">avg quality {_s["avg_quality"]}</div></td>')
            elif _d > _latest_day:
                _cells.append(f'<td class="rr-cell rr-none"><div class="rr-date">{_d.day}</div><div class="rr-val">—</div><div class="rr-sub">no data</div></td>')
            elif _s["raw_only_n"] > 0:
                _cells.append(f'<td class="rr-cell rr-none"><div class="rr-date">{_d.day}</div><div class="rr-val">no charted</div><div class="rr-sub">{_s["raw_only_n"]} raw only</div></td>')
            else:
                _cells.append(f'<td class="rr-cell rr-none"><div class="rr-date">{_d.day}</div><div class="rr-val">—</div><div class="rr-sub">no signals</div></td>')
        _week_rows_html.append("<tr>" + "".join(_cells) + _week_cell + "</tr>")
    _best_lab = fmt_r(_best_day["_net_r_raw"]) if _best_day else "—"
    _best_sub = (f'{_best_day["_date"].strftime("%d %b")} · {plural(_best_day["charted_n"], "pattern")}'
                 + (" · tie with " + ", ".join(s["_date"].strftime("%d %b") for s in _best_ties)
                    if _best_ties else "") if _best_day else "")
    _worst_lab = fmt_r(_worst_day["_net_r_raw"]) if _worst_day else "—"
    _worst_sub = (f'{_worst_day["_date"].strftime("%d %b")} · {plural(_worst_day["charted_n"], "pattern")}'
                  if _worst_day else "")
    rr_html = (
        '<section id="rr-calendar"><h2>December 2026 · Daily RR calendar (1:2 plan outcomes)</h2>'
        '<p class="small dim">Fixed 1:2 bracket plan per charted pattern: entry = confirmation close, stop = B2/T2 structural pivot, '
        'risk = |entry − stop|, target = entry ± 2×risk. Bars after confirmation through the end of that same IST day are scanned; '
        'if one bar touches both stop and target the stop is assumed first (conservative). '
        'Day cells sum the R outcomes of that IST day\'s charted patterns (+2R TP, −1R SL, 0R open); week cards sum the week. '
        'Geometry paper plan only — <b>not</b> realised P&amp;L, a hit rate, or a trade recommendation.</p>'
        '<div class="rr-cards">'
        f'<div class="rr-card"><div class="rr-card-lab">Monthly net RR</div><div class="rr-card-val">{fmt_r(_month_net_r)}</div><div class="rr-card-sub">{plural(len(_rr_rows), "pattern")} · {_w_total}W / {_iw_total}IW</div></div>'
        f'<div class="rr-card"><div class="rr-card-lab">Charted days</div><div class="rr-card-val">{len(_charted_day_stats)}</div><div class="rr-card-sub">of 31 days · data to {_latest_day.strftime("%d %b")}</div></div>'
        f'<div class="rr-card"><div class="rr-card-lab">Outcome record</div><div class="rr-card-val">{_total_tp} TP / {_total_sl} SL</div><div class="rr-card-sub">+{_total_open} open · {plural(len(_rr_rows), "pattern")}</div></div>'
        f'<div class="rr-card"><div class="rr-card-lab">Best day</div><div class="rr-card-val">{_best_lab}</div><div class="rr-card-sub">{_best_sub}</div></div>'
        f'<div class="rr-card"><div class="rr-card-lab">Weakest day</div><div class="rr-card-val">{_worst_lab}</div><div class="rr-card-sub">{_worst_sub}</div></div>'
        '</div>'
        '<div class="table-scroll"><table class="rr-cal">'
        '<tr><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th><th>Sat</th><th>Sun</th><th>Week</th></tr>'
        + "".join(_week_rows_html) +
        '</table></div>'
        '<div class="rr-legend"><span class="rr-chip rr-strong">Net R &gt; 0 (green)</span>'
        '<span class="rr-chip rr-flat">Net R = 0 (neutral)</span><span class="rr-chip rr-weak">Net R &lt; 0 (red)</span>'
        '<span class="rr-chip rr-none">No charted patterns that day</span></div>'
        '</section>'
    )

    generated_at = dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M IST")
    html_doc = f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>MNQ W / Inverse W — December 2026 day-by-day</title><style>{CSS}</style></head><body>
<h1>MNQ W / Inverse W — December 2026 day-by-day</h1>
<p class="dim">Symbol: <b>MNQ=F</b> (Micro E-mini Nasdaq-100 futures, Yahoo Finance intraday; Dukascopy direct fetch returns HTTP 403).
Day sections group by <b>IST calendar day of breakout confirmation</b> · timeframes: 5m, 15m, 30m, 1h · generated {generated_at}.
Latest 5m bar: {latest.strftime('%Y-%m-%d %H:%M IST')} ({latest.strftime('%b %d')} is partial/latest data).</p>
<div class="warn"><b>Complete five-point pattern shown on every chart:</b><br>
<b>W (green):</b> L left outer peak → B1 first bottom low → P middle peak/neckline → B2 second bottom low → R right/breakout peak. The middle peak P is lower than both outer peaks L and R, B1/B2 are similar lows, and confirmation is the first close above P after B2.<br>
<b>Inverse W (red):</b> L left outer trough → T1 first top high → P middle trough/neckline → T2 second top high → R right/breakdown trough. The middle trough P is higher than both outer troughs L and R, T1/T2 are similar tops, and confirmation is the first close below P after T2.<br>
Only patterns with both outer peaks/troughs and complete geometry are shown. Depth must clear max(0.5×ATR, 0.2% of price) intraday; pivot confirmation is causal (B2/T2 known after two right bars); W ends upward / Inverse W ends downward. Geometry guard: the higher bottom / lower top must sit at least 55% of the pattern depth from the neckline (pair difference ≤45% of depth), and after B2/T2 price must not make a new low below B2 / high above T2 (beyond a small tolerance) before breakout. Neckline = the central pivot P (W: its high; Inverse W: its low); any other high/low inside [B1..B2]/[T1..T2] may overshoot it only by max(0.05% of mean price, 0.1×ATR), so a small wick cannot kill a valid pattern but a true spike still fails. The scanner evaluates all ordered pivot pairs, not just adjacent ones. Local outer leg: displayed L is the nearest neckline close-crossing bar before B1/T1 within the outer window (W: close back below P with high above P; Inverse W: close back above P with low below P), falling back to the last bar beyond the neckline when no crossing exists there or when the crossing bar fails the envelope/compact checks — the adjacent local outer shoulder, not a distant pivot — and no bar between L and B1/T1 may undercut B1 / exceed T1 (beyond the same small tolerance), otherwise the event is not charted (no older-pivot fallback). Confirmation horizon: the first close beyond the neckline must arrive within max(25, 3× paired span) bars after B2/T2; a later breakout is expired and does not confirm the pattern. Charting rule: both W and Inverse W must be compact local structures — outer leg ≤24 bars, first-to-second pivot span 4–20 bars (2-bar inner legs each are the minimum), confirmation ≤max(12, that span)+2 bars after the second pivot (two-bar grace: B2/T2 needs two right bars and the scanner's confirmation horizon is max(25, 3×span)), total L-to-breakout span ≤48 bars (bar counts on the chart's timeframe; see compact_gate_pass/span_bars in events.csv), and no gap over 4 hours between consecutive bars from L to confirmation (session continuity — no weekend/holiday breaks inside a charted pattern; see max_gap_hours); and the breakout must hold on the next bar (post_hold_pass: next close must stay within max(0.05% of neckline, 0.1×ATR) of the neckline on the breakout side — immediate crossbacks are failed breakouts and remain raw-only); hold3_pass additionally exports whether all of the next three closes hold the same tolerance (not a chart gate). Every deduped confirmed W passing the compact gate is charted individually (W validity rests on its inner structure — similar bottoms, middle peak P below both outer peaks, confirmed breakout). Inverse Ws additionally must pass the outer-shoulder M-symmetry gate: outer troughs at similar price levels — within 0.35% of each other (outer_pct in events.csv; the audited distribution has no natural gap at 0.20%, and 0.35% covers the clean cluster while clearly lopsided Ms at ≥0.418% are still rejected) — each 2–100% of pattern depth beyond the neckline P; raw events failing these charting gates (long/stretched structures, lopsided Inverse Ws, or a local shoulder whose leg undercuts/exceeds the first pivot) remain listed in events.csv/events.json (chart_gate_pass=false) but are not charted. Quality label: each chart/table row shows a geometry-only quality score/tier (PLATINUM/A+ ≥90, GOLD/A ≥80, STANDARD/B ≥65, WEAK/C ≥50, else REJECT/D) computed solely from min_side_frac (scaled to 0.80), sim_pct, span_bars, avg pivot wick and — for Inverse W only — outer_pct (weights and formula in “How to read this report”); patterns whose five pivot bars are wick-dominated (avg wick ≥0.40 of range and max wick ≥0.65) are forced to grade D with the displayed score capped at 49 regardless of formula score; it is not a probability of profit or a trade recommendation.</div>
<div class="warn"><b>Gallery scope:</b> {len(selected)} charted full setups shown — every compact deduped confirmed W charted individually, plus every compact Inverse W passing the outer-shoulder M-symmetry gate (compact = outer leg ≤24 bars, paired span 4–20 bars, confirmation ≤max(12, span)+2 bars, total ≤48 bars, no >4h bar gap inside the pattern; a 10-bar cooldown per timeframe/direction in the scanner prefers better geometry over depth) — out of {len(all_events)} raw confirmed signals (all raw signals are in <code>events.csv</code> / <code>events.json</code>; uncharted events are flagged <code>chart_gate_pass=false</code> there). Each chart shows its own full pattern with enough left context before L and right follow-through (~4 hours) after breakout, and no other pattern lines are overlaid. “Signed +5 bars*” is the move 5 bars after breakout close in the pattern direction (+ = pump for W / dump for Inverse W); * = partial (fewer than 5 bars available). The fixed 1:2 plan uses entry = confirmation close, stop = B2/T2, target = entry ± 2×risk, scans bars after confirmation through the end of that same IST day, assumes the stop first when one bar touches both, and scores TP +2R / SL −1R / open 0R; MFE/MAE are over the next 20 bars after breakout (the coded window).</div>
<div class="warn"><b>Research context:</b> Across the {len(selected)} displayed charted signals, +5-bar directional win rates are mixed by timeframe: W — {w_desc}; Inverse W — {iw_desc}. This gallery documents where the complete W / Inverse W geometry occurred; it is not a guarantee that every W pumps or every Inverse W dumps.</div>
{howto_html}
{example_html}
{rr_html}
<h2>December at a glance</h2>
<p class="pills">{pills_html}</p>
<table><tr><th>Scope</th><th>Signals</th><th>+5 bar win</th><th>Avg signed +5</th><th>2R TP hit (day)</th><th>Net R</th><th>Avg MFE</th><th>Avg MAE</th><th>Note</th></tr>
{''.join(summary_rows)}</table>
<h2>How to read a day section</h2>
<p class="small dim">Each day lists its selected complete W (green) and Inverse W (red) patterns from 5m, 15m, 30m and 1h whose breakout confirmation falls on that IST date. L = outer left peak/trough, P = middle peak/trough (neckline), R = outer right peak/trough; solid zigzag = the full five-point pattern; dashed horizontal = neckline; dotted yellow = 1:2 target (+2R); dashed red = B2/T2 stop (−1R); triangle = entry at the confirmation close; X = actual exit (yellow TP, red SL; no X when open). # matches the table row and chart title.</p>
<h2>December 2026 day by day</h2>
{''.join(sections)}
<p class="dim small">Generated by <code>generate_mnq_w_report.py</code> · raw data cache: <code>data/</code> · raw events: <code>events.json</code> / <code>events.csv</code> · figures: <code>figures/patterns/</code>. Yahoo intraday bars cover ~60 days; IST days before {latest.strftime('%Y-%m-%d')} are complete calendar days in the cache, {latest.strftime('%Y-%m-%d')} is partial up to the latest fetched bar. No costs/slippage or live-fill assumptions are modeled.</p>
</body></html>"""
    (ROOT / "MNQ_W_PATTERN_report.html").write_text(html_doc)
    (ROOT / "events.json").write_text(json.dumps(all_events, indent=2, default=str))
    pd.DataFrame([
        {
            "selected_primary": e["selected"], "charted": e.get("charted"),
            "chart_gate_pass": e.get("chart_gate_pass"), "envelope_pass": e.get("envelope_pass"),
            "post_confirm_close": e.get("post_confirm_close"), "post_hold_pass": e.get("post_hold_pass"),
            "hold3_pass": e.get("hold3_pass"),
            "day": e["day"], "num": e.get("num"), "tf": e["tf"], "variant": e["variant"],
            "L_time": e["L_time"], "L_price": e["L_price"],
            "b1_time": e["b1_time"], "b1_price": e["b1_price"],
            "p_time": e["p_time"], "p_price": e["p_price"],
            "b2_time": e["b2_time"], "b2_price": e["b2_price"],
            "R_time": e["R_time"], "R_price": e["R_price"],
            "neck": e["neck"], "neck_overshoot": e.get("neck_overshoot"),
            "depth_pct": e["depth_pct"], "depth": e.get("depth"),
            "sim_pct": e.get("sim_pct"), "min_side_frac": e.get("min_side_frac"),
            "diff_depth": e.get("diff_depth"), "leg_l": e.get("leg_l"),
            "leg_r": e.get("leg_r"), "leg_symmetry": e.get("leg_symmetry"),
            "paired_span": e.get("paired_span"), "outer_span": e.get("outer_span"),
            "outer_leg": e.get("outer_leg"), "conf_horizon": e.get("conf_horizon"),
            "conf_delay": e.get("conf_delay"),
            "L_frac": e.get("L_frac"), "R_frac": e.get("R_frac"),
            "outer_diff": e.get("outer_diff"), "outer_pct": e.get("outer_pct"),
            "outer_gate_pass": e.get("outer_gate_pass"),
            "compact_gate_pass": e.get("compact_gate_pass"), "span_bars": e.get("span_bars"),
            "quality_score": e.get("quality_score"), "quality_grade": e.get("quality_grade"),
            "quality_tier": e.get("quality_tier"), "quality_label": e.get("quality_label"),
            "quality_raw_score": e.get("quality_raw_score"), "avg_wick": e.get("avg_wick"),
            "max_wick": e.get("max_wick"), "wick_dominated": e.get("wick_dominated"),
            "max_gap_hours": e.get("max_gap_hours"),
            "conf_time": e["conf_time"], "conf_close": e["conf_close"],
            "entry": e.get("entry"), "stop_price": e.get("stop_price"),
            "risk_points": e.get("risk_points"), "plan_rr": e.get("plan_rr"),
            "target": e["target"], "target_hit": e["target_hit"],
            "target_hit_time": e["target_hit_time"],
            "exit_idx": e.get("exit_idx"), "exit_time": e.get("exit_time"),
            "exit_price": e.get("exit_price"), "exit_kind": e.get("exit_kind"),
            "outcome_r": e.get("outcome_r"), "stop_hit": e.get("stop_hit"),
            "after5_pct": e["after5_pct"], "mfe_pct": e["mfe_pct"], "mae_pct": e["mae_pct"],
        }
        for e in all_events
    ]).to_csv(ROOT / "events.csv", index=False)
    pd.DataFrame(_rr_cal_rows).to_csv(ROOT / "rr_calendar.csv", index=False)
    pd.DataFrame(_rr_rows).to_csv(ROOT / "rr_by_event.csv", index=False)
    print(f"wrote {ROOT / 'MNQ_W_PATTERN_report.html'} ({len(html_doc)//1024} KB), "
          f"raw={len(all_events)}, charted={len(selected)}, data_days={len(dec_dates)}, "
          f"charted_days={len(_charted_day_stats)}, "
          f"figs={sum(1 for e in selected if e.get('chart'))}, "
          f"outcomes={_total_tp}TP/{_total_sl}SL/{_total_open}open, "
          f"netR={_month_net_r:+.2f}")


if __name__ == "__main__":
    main()
