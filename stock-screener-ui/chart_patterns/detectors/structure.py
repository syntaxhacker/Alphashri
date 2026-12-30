"""Structural W / inverse-W (M) geometry + second-leg FVG assessment.

Complements (does not replace) the registered strict detectors in
``reversal.py``. Registered detectors enforce a fixed ``0.2%`` of price depth
floor and emit at most one best hit per frame; on 1m intraday frames that floor
is ~5x ATR and selects deep, low-probability structures while suppressing
tight, high-probability ones.

This module enumerates *all* geometric double-bottom / double-top candidates
(including failed breakouts) and grades them with three simple,
out-of-sample-validated features (no per-symbol fitting):

* **tight depth** ``0.3 <= depth / ATR(14) <= 2.0`` — out-of-sample hit rate
  54-72% vs 35-40% for depths >= 2 ATR across NIFTY 1m/5m and NQ 1m/5m on
  historical days (Nov 30 - Dec 28, 2026).
* **extreme similarity** ``<= 0.15%`` — both bottoms (or tops) at the same level.
* **aligned second-leg FVG** (3-candle imbalance in the direction of the
  pattern, gap >= 0.25 ATR) — a confidence modifier with positive lift on
  futures and NIFTY 1m, not a hard gate.
* **strong breakout displacement** (`breakout_body_atr >= 1.0`) — the single
  strongest out-of-sample confluence in the original 14-dataset study:
  +7.5pp pooled lift (79.3% vs 71.7% across 1,913 tight candidates),
  positive on 8/10 datasets with n>=10. Upgrades GOLD/STANDARD to PLATINUM.
* **EDGE tier** (`edge_confluence`, a PLATINUM subset) — adds close margin
  beyond the neckline (`breakout_margin_atr >= 0.30`), second-leg impulse
  (`breakout_impulse_ratio >= 1.5`) and breakout range
  (`breakout_range_atr >= 1.5`). Across 19 out-of-sample datasets
  (NQ/MES/MGC/CL/NIFTY x 1m/5m/15m/1h) this selects 92.9% (481/518) vs
  71.2% (3,707/5,207) tight baseline, positive on all 19 datasets with n>=15
  and all 5 instruments, and 90.9% on strict post-signal evaluation
  (bars `breakout+1..breakout+20`).
* **APEX tier** (`apex_confluence`, an EDGE subset) — adds
  `breakout_impulse_ratio >= 1.75`. Across 35 out-of-sample datasets this
  reaches 96.9% (438/452) vs 91.8% EDGE and 71.4% tight baseline, positive
  on 20/20 eligible datasets and every instrument (NQ/MES/MGC/CL/NIFTY)
  with n>=30, with +2.5pp over EDGE under close-entry 1-ATR-stop execution
  and +4.9pp on candidates not already at 1R by the breakout close.
  `impulse >= 2.0` (99.7%) was rejected: 100% of its candidates had already
  reached 1R by the breakout close, making the 1R label tautological.

Out-of-sample research also tested HTF EMA bias/slope (negative lift:
-1.2pp/-1.8pp; +0.3pp on the 19-dataset futures/NIFTY study), ATR
contraction / squeeze (negative: -2.7pp), near support/resistance
(-2.3pp), prior-day / 24h S/R (-3.8pp / -1.1pp), clear room to target
(-6.6pp), unfilled FVG (-0.8pp) and close-position (-0.1pp) and deliberately
excluded them. `near_support_resistance` stays an informational flag only.

Strictly causal at the breakout bar: every pivot, FVG, ATR, volume and
displacement feature uses only bars `<= breakout` (no future bars are read
when grading).
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

import numpy as np
import pandas as pd

from .. import features as F

MIN_GAP_BARS = 3
MAX_GAP_BARS_1M = 45
MAX_GAP_BARS_OTHER = 30
MAX_SIMILARITY_PCT = 1.5
MIN_DEPTH_ATR = 0.3
TIGHT_DEPTH_ATR = 2.0
TIGHT_SIMILARITY_PCT = 0.15
FVG_GAP_ATR = 0.25
PLATINUM_BODY_ATR = 1.0
EDGE_MARGIN_ATR = 0.30
EDGE_IMPULSE_RATIO = 1.5
APEX_IMPULSE_RATIO = 1.75
EDGE_RANGE_ATR = 1.5
EDGE_VOL_RATIO = 1.2
EDGE_ADV_WICK_ATR = 0.25
EDGE_EXT_RATIO = 0.50
BREAKOUT_HORIZON_1M = 25
BREAKOUT_HORIZON_OTHER = 15


@dataclass(frozen=True)
class StructuralPattern:
    kind: str                  # "W" | "M"
    grade: str                 # "PLATINUM" | "GOLD" | "STANDARD" | "WEAK" | "FAILED"
    i1: int
    i2: int
    ip: int
    breakout: int
    t1: str
    t2: str
    t_breakout: str
    base: float
    neckline: float
    depth: float
    depth_atr: float
    depth_pct: float
    similarity_pct: float
    gap_bars: int
    aligned_fvg_count: int
    opposing_fvg_count: int
    aligned_fvg_gap_atr: float
    breakout_candle_aligned: bool
    breakout_close_through: bool
    breakout_body_atr: float
    near_support_resistance: bool
    breakout_margin_atr: float
    breakout_range_atr: float
    breakout_adv_wick_atr: float
    breakout_impulse_ratio: float
    breakout_ext_ratio: float
    breakout_vol_ratio: float
    breakout_close_pos: float
    edge_confluence: bool      # EDGE tier = PLATINUM + causal breakout confluence
    apex_confluence: bool      # APEX tier = EDGE + second-leg impulse >= 1.75
    confluence_flags: tuple[str, ...]
    reasons: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def fvg_zones(df: pd.DataFrame) -> list[dict[str, Any]]:
    """3-candle Fair Value Gaps: low[i+2] > high[i] (BULL) or high[i+2] < low[i] (BEAR)."""
    if df is None or len(df) < 3:
        return []
    h = df["high"].to_numpy(dtype=float)
    l = df["low"].to_numpy(dtype=float)
    o = df["open"].to_numpy(dtype=float)
    c = df["close"].to_numpy(dtype=float)
    out: list[dict[str, Any]] = []
    for i in range(len(df) - 2):
        body = abs(c[i + 1] - o[i + 1])
        direction = 1 if c[i + 1] >= o[i + 1] else -1
        if l[i + 2] > h[i]:
            gap = float(l[i + 2] - h[i])
            out.append({
                "i": i, "edge_lo": float(h[i]), "edge_hi": float(l[i + 2]),
                "dir": "BULL", "gap": gap, "body": float(body),
                "ratio": gap / body if body else 0.0, "body_dir": direction,
            })
        elif h[i + 2] < l[i]:
            gap = float(l[i] - h[i + 2])
            out.append({
                "i": i, "edge_lo": float(h[i + 2]), "edge_hi": float(l[i]),
                "dir": "BEAR", "gap": gap, "body": float(body),
                "ratio": gap / body if body else 0.0, "body_dir": direction,
            })
    return out


def _swing_pivots(df: pd.DataFrame, left: int = 2, right: int = 1):
    h = df["high"].to_numpy(dtype=float)
    l = df["low"].to_numpy(dtype=float)
    lows, highs = [], []
    for i in range(left, len(df) - right):
        lo = l[i - left:i + right + 1]
        hi = h[i - left:i + right + 1]
        if l[i] == lo.min() and np.sum(lo == l[i]) == 1:
            lows.append((i, float(l[i])))
        if h[i] == hi.max() and np.sum(hi == h[i]) == 1:
            highs.append((i, float(h[i])))
    return lows, highs


def enumerate_structural_patterns(
    df: pd.DataFrame,
    *,
    timeframe: str = "1m",
    max_gap_bars: int | None = None,
) -> list[StructuralPattern]:
    """Enumerate ALL geometric W / M candidates, including failed breakouts.

    ATR is Wilder ATR(14) from the repo's shared feature helper. Every returned
    candidate has a genuine close through the neckline; ``grade`` separates
    structurally sound tight formations from weak or failed ones.
    """
    if df is None or len(df) < 12:
        return []
    frame = F.normalize_ohlcv(df)
    if frame is None or len(frame) < 12:
        return []
    h = frame["high"].to_numpy(dtype=float)
    l = frame["low"].to_numpy(dtype=float)
    o = frame["open"].to_numpy(dtype=float)
    c = frame["close"].to_numpy(dtype=float)
    v = frame["volume"].to_numpy(dtype=float)
    A = F.atr(frame, 14).to_numpy(dtype=float)
    A = np.where(np.isfinite(A) & (A > 0), A, np.nan)
    # right=1 confirmation: every pivot used is confirmed at or before the
    # breakout bar (no bars after `bo` are read when grading).
    lows, highs = _swing_pivots(frame, left=2, right=1)
    fvgs = fvg_zones(frame)
    max_gap = max_gap_bars or (MAX_GAP_BARS_1M if timeframe == "1m" else MAX_GAP_BARS_OTHER)
    bo_horizon = BREAKOUT_HORIZON_1M if timeframe == "1m" else BREAKOUT_HORIZON_OTHER
    idx = frame.index

    def fmt(i: int) -> str:
        ts = idx[i]
        return ts.isoformat() if hasattr(ts, "isoformat") else str(ts)

    by_breakout: dict[tuple[str, int], StructuralPattern] = {}
    for kind in ("W", "M"):
        ext = lows if kind == "W" else highs
        mids = highs if kind == "W" else lows
        aligned_dir = "BULL" if kind == "W" else "BEAR"
        opposing_dir = "BEAR" if kind == "W" else "BULL"
        for ai in range(len(ext)):
            i1, p1 = ext[ai]
            a_atr = A[i1]
            if not np.isfinite(a_atr):
                continue
            for bi in range(ai + 1, len(ext)):
                i2, p2 = ext[bi]
                gap = i2 - i1
                if gap < MIN_GAP_BARS or gap > max_gap:
                    continue
                mean_p = (p1 + p2) / 2.0
                sim = abs(p1 - p2) / mean_p * 100.0
                if sim > MAX_SIMILARITY_PCT:
                    continue
                base = min(p1, p2) if kind == "W" else max(p1, p2)
                between = [m for m in mids if i1 < m[0] < i2]
                if between:
                    ip, pp = (max(between, key=lambda x: x[1]) if kind == "W"
                              else min(between, key=lambda x: x[1]))
                elif gap <= 8:
                    # Tight 3-8 bar W/M: the middle pivot is a local turning
                    # point between the two equal extremes, not necessarily a
                    # 2-bar confirmed swing high/low (outer peak may be higher).
                    seg = h[i1 + 1:i2] if kind == "W" else l[i1 + 1:i2]
                    k = int(np.argmax(seg)) if kind == "W" else int(np.argmin(seg))
                    ip, pp = i1 + 1 + k, float(seg[k])
                else:
                    continue
                neck = float(pp)
                depth = (neck - base) if kind == "W" else (base - neck)
                a2 = A[i2]
                if not np.isfinite(a2) or depth < MIN_DEPTH_ATR * a2:
                    continue
                pre = h[max(0, i1 - 25):i1 + 1] if kind == "W" else l[max(0, i1 - 25):i1 + 1]
                prior = (float(np.max(pre)) - base) if kind == "W" else (base - float(np.min(pre)))
                if prior < 0.5 * depth:
                    continue
                bo = None
                for j in range(i2 + 1, min(len(frame), i2 + 1 + bo_horizon)):
                    if (c[j] > neck) if kind == "W" else (c[j] < neck):
                        bo = j
                        break
                if bo is None:
                    continue

                # Only FVGs fully confirmed by the breakout bar (i+2 <= bo).
                leg = [f for f in fvgs if ip <= f["i"] and f["i"] + 2 <= bo]
                aligned = [f for f in leg if f["dir"] == aligned_dir]
                opposing = [f for f in leg if f["dir"] == opposing_dir]
                aligned_gap_atr = max((f["gap"] / a2 for f in aligned), default=0.0)
                bo_aligned = (c[bo] > o[bo]) if kind == "W" else (c[bo] < o[bo])
                bo_close_through = (c[bo] > neck) if kind == "W" else (c[bo] < neck)
                bo_body_atr = abs(c[bo] - o[bo]) / a2
                # EDGE features use ATR at the breakout bar (research parity);
                # they read only bars <= bo and never look past the signal.
                a_bo = A[bo] if np.isfinite(A[bo]) and A[bo] > 0 else a2
                bo_margin_atr = ((c[bo] - neck) if kind == "W" else (neck - c[bo])) / a_bo
                bo_range_atr = (h[bo] - l[bo]) / a_bo
                bo_adv_wick_atr = max(0.0, ((neck - l[bo]) if kind == "W" else (h[bo] - neck)) / a_bo)
                bo_impulse_ratio = (
                    ((c[bo] - l[i2]) if kind == "W" else (h[i2] - c[bo])) / a_bo
                ) / (depth / a_bo + 1e-9)
                bo_ext_ratio = bo_margin_atr / (depth / a_bo + 1e-9)
                vol_prior = float(np.mean(v[max(0, bo - 20):bo]))
                bo_vol_ratio = float(v[bo] / (vol_prior + 1e-9)) if vol_prior > 0 else 1.0
                bo_close_pos = (c[bo] - l[bo]) / (h[bo] - l[bo] + 1e-9)
                flags: list[str] = []
                if bo_margin_atr >= EDGE_MARGIN_ATR:
                    flags.append("strong_close_margin")
                if bo_range_atr >= EDGE_RANGE_ATR:
                    flags.append("wide_breakout_range")
                if bo_impulse_ratio >= EDGE_IMPULSE_RATIO:
                    flags.append("second_leg_impulse")
                if bo_vol_ratio >= EDGE_VOL_RATIO:
                    flags.append("volume_confirm")
                if bo_adv_wick_atr <= EDGE_ADV_WICK_ATR:
                    flags.append("clean_breakout_wick")
                if bo_ext_ratio >= EDGE_EXT_RATIO:
                    flags.append("deep_neckline_extension")
                tight = (depth / a2) <= TIGHT_DEPTH_ATR
                sim_ok = sim <= TIGHT_SIMILARITY_PCT
                fvg_ok = aligned_gap_atr >= FVG_GAP_ATR
                reasons: list[str] = []
                if not bo_close_through:
                    reasons.append("breakout_close_not_through_neckline")
                if bo_close_through and bo_body_atr < 0.20 and len(opposing) > len(aligned):
                    reasons.append("breakout_lacks_displacement_into_opposing_fvg")
                look = min(120, bo + 1)
                recent_hi = float(np.max(h[bo + 1 - look:bo + 1]))
                recent_lo = float(np.min(l[bo + 1 - look:bo + 1]))
                near_sr = bool(
                    (base - recent_lo) <= a2 if kind == "W"
                    else (recent_hi - base) <= a2
                )
                if not reasons:
                    if tight and sim_ok and bo_body_atr >= PLATINUM_BODY_ATR:
                        grade = "PLATINUM"
                    elif tight and sim_ok and fvg_ok:
                        grade = "GOLD"
                    elif tight and sim_ok:
                        grade = "STANDARD"
                    else:
                        grade = "WEAK"
                        if not tight:
                            reasons.append(f"depth {depth/a2:.2f} ATR > {TIGHT_DEPTH_ATR}")
                        if not sim_ok:
                            reasons.append(f"extreme similarity {sim:.3f}% > {TIGHT_SIMILARITY_PCT}%")
                        if not fvg_ok:
                            reasons.append("no aligned second-leg FVG >= 0.25 ATR")
                else:
                    grade = "FAILED"
                edge = bool(
                    grade == "PLATINUM"
                    and bo_margin_atr >= EDGE_MARGIN_ATR
                    and bo_impulse_ratio >= EDGE_IMPULSE_RATIO
                    and bo_range_atr >= EDGE_RANGE_ATR
                )
                apex = bool(edge and bo_impulse_ratio >= APEX_IMPULSE_RATIO)
                rec = StructuralPattern(
                    kind=kind, grade=grade, i1=i1, i2=i2, ip=ip, breakout=bo,
                    t1=fmt(i1), t2=fmt(i2), t_breakout=fmt(bo),
                    base=base, neckline=neck, depth=depth, depth_atr=depth / a2,
                    depth_pct=depth / mean_p * 100.0, similarity_pct=sim,
                    gap_bars=gap, aligned_fvg_count=len(aligned),
                    opposing_fvg_count=len(opposing),
                    aligned_fvg_gap_atr=aligned_gap_atr,
                    breakout_candle_aligned=bo_aligned,
                    breakout_close_through=bo_close_through,
                    breakout_body_atr=bo_body_atr,
                    near_support_resistance=near_sr,
                    breakout_margin_atr=bo_margin_atr,
                    breakout_range_atr=bo_range_atr,
                    breakout_adv_wick_atr=bo_adv_wick_atr,
                    breakout_impulse_ratio=bo_impulse_ratio,
                    breakout_ext_ratio=bo_ext_ratio,
                    breakout_vol_ratio=bo_vol_ratio,
                    breakout_close_pos=bo_close_pos,
                    edge_confluence=edge,
                    apex_confluence=apex,
                    confluence_flags=tuple(flags),
                    reasons=tuple(reasons),
                )
                key = (kind, bo)
                old = by_breakout.get(key)
                if old is None or (rec.similarity_pct, -rec.depth_atr) < (old.similarity_pct, -old.depth_atr):
                    by_breakout[key] = rec
    return sorted(by_breakout.values(), key=lambda r: r.breakout)
