#!/usr/bin/env python3
"""B2 - buyer condition search v2: NEW dims never tested in buyer_cond.csv.

The earlier study (reports/OPTIONS_REAL_5Y/buyer_cond.py) tested iv_bucket,
rank_bucket, dte, mom_up, cheap, regime. This item tests TEN DIFFERENT dims,
all observable at the entry close (no look-ahead):

  vrp_vp         iv - rv20 (vol pts; rv20 = trailing 20-session realised vol,
                 annualised, from nifty_daily as of the entry date) -> quintiles
  weekday        Mon..Fri of the entry date
  iv_chg5        iv - iv 5 quoted sessions earlier WITHIN the same expiry
                 (point-in-time) -> quintiles
  trend_strength |spot/SMA20-1| / (ATR20/spot) -> quintiles
  breakout       +1 / -1 / 0 vs the prior-20-session close high / low
  gap_pct        spot/spot.shift(1)-1 -> fixed buckets
  term_structure iv5 (front) - iv(~30 dte) same date, vol pts -> quintiles
  skew           ~25-delta put IV - call IV (real closes inverted) -> quintiles
                 (dropped automatically if coverage is poor)
  month_end      entry in the last 3 trading sessions of its month
  expiry_week    dte <= 5 vs dte > 5

Entry grid: for every real expiry, the quoted session nearest each target dte
in [20, 10, 5, 3, 1] (the extra 20/10 targets give `expiry_week` variation and
roughly double the sample).  Structures (4): buy_call_atm, buy_put_atm,
buy_straddle, buy_strangle_1s -- priced by the frozen engine (opteng.Panel:
real closes, conservative fills, real NSE fees, real settlement).

Quintile buckets are CAUSAL: a cycle's bucket = its rank among strictly-earlier
cycles (expanding percentile, min 60 past cycles) -> no look-ahead anywhere.

Cells: every (structure, dim, bucket) actually evaluated is reported.
GATE: n>=30 AND all three regime means > 0 AND cost3x_mean > 0.

Writes out/B2_conds.csv, figures/B2_conds.png, out/B2_conds_result.json.
"""
from __future__ import annotations

import json
import math
import sys
from bisect import bisect_right, insort
from pathlib import Path

import numpy as np
import pandas as pd

REPO = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(REPO / "reports" / "OPTIONS_REAL_5Y"))

import matplotlib  # noqa: E402
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402
from scipy.optimize import brentq  # noqa: E402
from scipy.stats import norm  # noqa: E402

from opteng import Panel  # noqa: E402
from run_real import REGIMES  # noqa: E402

ITEM = "B2"
ITEM_DIR = REPO / "reports" / "OPTIONS_BUY_EDGE_2"
OUT = ITEM_DIR / "out"
FIG = ITEM_DIR / "figures"
D = REPO / "experiments" / "data" / "nse_bhavcopy"

BUYS = ["buy_call_atm", "buy_put_atm", "buy_straddle", "buy_strangle_1s"]
TARGETS = [20, 10, 5, 3, 1]          # entry dte targets per expiry
MIN_N = 30                            # GATE sample size
MIN_PAST = 60                         # past cycles before quintiles are used
FWD_TOL = 0.015                       # |fwd-spot|/spot sanity (stale-quote filter)
IV_LO, IV_HI = 0.02, 2.00            # sane engine-IV band

# house palette (BRIEF)
BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = ("#58A6FF", "#D29922", "#A371F7",
                                     "#39D2C0", "#21262D", "#30363D")
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

QLABELS = ["q1_low", "q2", "q3", "q4", "q5_high"]
QCAT = [-0.01, 0.2, 0.4, 0.6, 0.8, 1.01]


def regime(d: pd.Timestamp) -> str:
    for name, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return name
    return "?"


# --------------------------------------------------------------------------
# entry grid
# --------------------------------------------------------------------------
def entry_grid(P: Panel) -> pd.DataFrame:
    """Nearest quoted session to each target dte, per real expiry."""
    sub = P.O[["strike", "close"]].copy()
    sub = sub[sub["close"] > 0]
    nstrk = sub.groupby(["date", "expiry"])["strike"].nunique()
    dexp = sub.reset_index()[["date", "expiry"]].drop_duplicates()
    rows = []
    for e, g in dexp.groupby("expiry"):
        ds = pd.Series(sorted(g["date"].unique()))
        dte = (e - ds).dt.days
        picked: dict[pd.Timestamp, int] = {}
        for t in TARGETS:
            ok = ds[(dte >= 1) & (dte <= t + 12) & (dte <= 40)]
            if not len(ok):
                continue
            dd = ok.iloc[int((dte[(dte >= 1) & (dte <= t + 12) & (dte <= 40)]
                              - t).abs().argmin())]
            picked[dd] = min(picked.get(dd, 10**6), abs(int((e - dd).days) - t))
        for dd in picked:
            rows.append({"date": dd, "expiry": e, "dte": int((e - dd).days)})
    G = pd.DataFrame(rows)
    G = G[G.apply(lambda r: nstrk.get((r["date"], r["expiry"]), 0) >= 10, axis=1)]
    return G.sort_values(["date", "expiry"]).reset_index(drop=True)


# --------------------------------------------------------------------------
# skew: invert ~25-delta-ish real closes (strikes +/-2.5% around the forward)
# --------------------------------------------------------------------------
def _bs_call(f, k, t, s):
    d1 = (math.log(f / k) + 0.5 * s * s * t) / (s * math.sqrt(t))
    return f * norm.cdf(d1) - k * norm.cdf(d1 - s * math.sqrt(t))


def _bs_put(f, k, t, s):
    d1 = (math.log(f / k) + 0.5 * s * s * t) / (s * math.sqrt(t))
    return k * norm.cdf(-(d1 - s * math.sqrt(t))) - f * norm.cdf(-d1)


def _invert(price_fn, ref, f, k, t) -> float | None:
    lo, hi = 0.01, 2.5
    try:
        if ref <= price_fn(f, k, t, lo) or ref >= price_fn(f, k, t, hi):
            return None
        return float(brentq(lambda s: price_fn(f, k, t, s) - ref, lo, hi,
                            xtol=1e-6, maxiter=100))
    except Exception:
        return None


def skew_vp(P: Panel, d, e, f: float) -> float | None:
    g = P.day(d, e)
    g = g[(g.close > 0)]
    if not len(g):
        return None
    t = (e - d).days / 365.0
    if t <= 0:
        return None
    out = {}
    for opt, tgt, fn in (("PE", f * 0.975, _bs_put), ("CE", f * 1.025, _bs_call)):
        gg = g[g.opt == opt]
        if not len(gg):
            return None
        k = float(gg["strike"].iloc[int((gg["strike"] - tgt).abs().argmin())])
        if abs(k - tgt) > 0.005 * f:          # no real strike near the 25-delta
            return None
        ref = float(gg.loc[gg["strike"] == k, "close"].iloc[-1])
        if ref < 1.0:                          # degenerate/stale tiny premium
            return None
        iv = _invert(fn, ref, f, k, t)
        if iv is None or not (0.02 < iv < 2.0):
            return None
        out[opt] = iv
    sk = (out["PE"] - out["CE"]) * 100.0
    return sk if abs(sk) <= 20.0 else None


# --------------------------------------------------------------------------
# causal quintile bucketing (expanding percentile over strictly-past cycles)
# --------------------------------------------------------------------------
def causal_quintiles(values: list[float], dates: list[pd.Timestamp]) -> list[str | None]:
    order = sorted(range(len(values)), key=lambda i: dates[i])
    past: list[float] = []
    labels: list[str | None] = [None] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j < len(order) and dates[order[j]] == dates[order[i]]:
            j += 1
        grp = order[i:j]                        # all cycles on one date
        for idx in grp:
            v = values[idx]
            if v is not None and math.isfinite(v) and len(past) >= MIN_PAST:
                pct = bisect_right(past, v) / len(past)
                labels[idx] = str(pd.cut([pct], QCAT, labels=QLABELS)[0])
        for idx in grp:
            v = values[idx]
            if v is not None and math.isfinite(v):
                insort(past, v)
        i = j
    return labels


# --------------------------------------------------------------------------
def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    FIG.mkdir(parents=True, exist_ok=True)
    P = Panel()
    print(f"panel loaded: {len(P.O):,} rows", flush=True)

    # ---- daily indicators from nifty_daily (all as-of close, no look-ahead)
    nd = pd.read_parquet(D / "nifty_daily.parquet").sort_index()
    close, high, low = nd["close"], nd["high"], nd["low"]
    lr = np.log(close / close.shift(1))
    rv20 = lr.rolling(20).std() * np.sqrt(252)
    sma20 = close.rolling(20).mean()
    pc = close.shift(1)
    tr = pd.concat([high - low, (high - pc).abs(), (low - pc).abs()], axis=1).max(axis=1)
    atr20 = tr.rolling(20).mean()
    hi20 = close.rolling(20).max().shift(1)     # strictly PRIOR 20 sessions
    lo20 = close.rolling(20).min().shift(1)
    gapc = close / close.shift(1) - 1.0
    # last-3-trading-sessions-of-month flag (rank from month end)
    _ym = close.index.to_period("M")
    _tot = pd.Series(1, index=close.index).groupby(_ym).transform("size")
    _rank = pd.Series(np.arange(len(close)), index=close.index).groupby(_ym).cumcount()
    sess_left = (_tot - 1 - _rank).astype(int)   # sessions strictly after d

    # ---- term-structure inputs (brief: iv5.parquet + atm_iv.parquet)
    iv5 = pd.read_parquet(D / "iv5.parquet")["iv5"]
    atm = pd.read_parquet(D / "atm_iv.parquet")
    sp_ds = P.spot
    a30 = atm[atm["dte"].between(20, 45)].copy()
    a30["dist"] = (a30["dte"] - 30).abs()
    a30 = a30.sort_values("dist").drop_duplicates("date").set_index("date")
    ok30 = (a30["fwd"] - sp_ds.reindex(a30.index)).abs() / sp_ds.reindex(a30.index) <= FWD_TOL
    iv30 = a30["iv"].where(ok30)
    term_vp = ((iv5.reindex(iv30.index) - iv30) * 100.0).dropna()

    # ---- entry grid + per-entry pricing
    G = entry_grid(P)
    print(f"entry grid: {len(G)} cycles over {G.expiry.nunique()} expiries",
          flush=True)

    # per-expiry quoted-session series (for iv_chg5's 5-sessions-ago lookup)
    atm_iv = atm.set_index(["expiry", "date"]).sort_index()
    exp_dates = {e: g.index.get_level_values("date").tolist()
                 for e, g in atm_iv.groupby(level="expiry")}

    rows: list[dict] = []
    n_struct_skip = 0
    for pos, r in enumerate(G.itertuples(index=False)):
        d, e = pd.Timestamp(r.date), pd.Timestamp(r.expiry)
        s_settle = P.settle.get(e, np.nan)
        f = P.fwd(d, e)
        sp = P.spot.get(d, np.nan)
        iv = P.iv(d, e)
        if not (np.isfinite(s_settle) and f and np.isfinite(sp)
                and iv is not None and IV_LO < iv < IV_HI):
            continue
        if abs(f - sp) / sp > FWD_TOL:            # stale long-dated premiums
            continue
        st_map = P.structures(d, e)
        if not st_map:
            continue

        # ---- dims (all as of the entry close)
        c_d = close.get(d, np.nan)
        iv5ago = None
        edates = exp_dates.get(e, [])
        if d in edates:
            k = edates.index(d)
            if k >= 5:
                d5 = edates[k - 5]
                iv5ago = P.iv(d5, e)
        vrp = (iv - rv20.get(d, np.nan)) * 100.0
        ivch = ((iv - iv5ago) * 100.0) if iv5ago else np.nan
        ts = (abs(c_d / sma20.get(d, np.nan) - 1.0)
              / (atr20.get(d, np.nan) / c_d))
        h20, l20 = hi20.get(d, np.nan), lo20.get(d, np.nan)
        bo = ((1 if c_d > h20 else (-1 if c_d < l20 else 0))
              if (np.isfinite(h20) and np.isfinite(l20)) else None)
        gp = gapc.get(d, np.nan)
        tm = term_vp.get(d, np.nan)
        sk = skew_vp(P, d, e, f)

        common = {
            "date": d, "expiry": e, "dte": int(r.dte), "regime": regime(d),
            "vrp_vp": vrp if np.isfinite(vrp) else None,
            "weekday": d.day_name(),
            "iv_chg5": ivch if np.isfinite(ivch) else None,
            "trend_strength": ts if np.isfinite(ts) else None,
            "breakout": ({1: "break_up", 0: "inside", -1: "break_down"}[bo]
                         if bo is not None else None),
            "gap": str(pd.cut([gp], [-np.inf, -0.01, -0.003, 0.003, 0.01, np.inf],
                              labels=["down_hard", "down", "flat", "up",
                                      "up_hard"])[0]) if np.isfinite(gp) else None,
            "term_structure": tm if np.isfinite(tm) else None,
            "skew": sk if (sk is not None and np.isfinite(sk)) else None,
            "month_end": "last3" if sess_left.get(d, 99) <= 2 else "other",
            "expiry_week": "dte_le5" if r.dte <= 5 else "dte_gt5",
        }
        for nm in BUYS:
            legs = st_map.get(nm)
            if not legs:
                continue
            bl = P.build(d, e, legs)
            if bl is None:
                n_struct_skip += 1
                continue
            pnl1 = P.settle_pnl(e, bl)
            if not np.isfinite(pnl1):
                continue
            cost1 = 0.0                       # 1x cost in premium points
            for l in bl:
                ref = P.pick(d, e, l.strike, l.opt)
                cost1 += (l.entry - ref) + l.fees / P.lot
            row = dict(common)
            row["structure"] = nm
            row["pnl"] = pnl1
            row["pnl3"] = pnl1 - 2.0 * cost1  # 3x cost sweep
            rows.append(row)
        if (pos + 1) % 200 == 0:
            print(f"  priced {pos + 1}/{len(G)} cycles", flush=True)

    M = pd.DataFrame(rows)
    print(f"priced rows: {len(M)} (skipped structure-legs: {n_struct_skip})",
          flush=True)

    # ---- causal quintile buckets on the cycle population
    M = M.sort_values(["date", "expiry"]).reset_index(drop=True)
    for dim in ["vrp_vp", "iv_chg5", "trend_strength", "term_structure", "skew"]:
        vals = [None if v is None else float(v) for v in M[dim].tolist()]
        dates = M["date"].tolist()
        M[dim + "_b"] = causal_quintiles(vals, dates)

    BUCKETS = {
        "vrp_vp": "vrp_vp_b", "weekday": "weekday", "iv_chg5": "iv_chg5_b",
        "trend_strength": "trend_strength_b", "breakout": "breakout",
        "gap": "gap", "term_structure": "term_structure_b", "skew": "skew_b",
        "month_end": "month_end", "expiry_week": "expiry_week",
    }
    # drop a dim entirely if its bucket coverage is too thin (e.g. skew)
    kept_dims, skipped = [], []
    for dim, col in BUCKETS.items():
        cov = M[col].notna().mean() if col in M else 0.0
        (kept_dims if cov >= 0.6 else skipped).append((dim, col, cov))
    for dim, col, cov in skipped:
        print(f"  dim '{dim}' dropped: coverage {cov:.0%} < 60%", flush=True)

    # ---- cells
    out_rows = []
    for struct, g0 in M.groupby("structure"):
        for dim, col, _cov in kept_dims:
            sub = g0[g0[col].notna()]
            for val, g in sub.groupby(col, observed=True):
                r1 = g.loc[g.regime == "2020-2021", "pnl"]
                r2 = g.loc[g.regime == "2022-2023", "pnl"]
                r3 = g.loc[g.regime == "2024-2025", "pnl"]
                m1, m2, m3 = (r1.mean() if len(r1) else np.nan,
                              r2.mean() if len(r2) else np.nan,
                              r3.mean() if len(r3) else np.nan)
                c3 = g["pnl3"].mean()
                gate = (len(g) >= MIN_N and np.isfinite(m1) and m1 > 0
                        and np.isfinite(m2) and m2 > 0 and np.isfinite(m3)
                        and m3 > 0 and np.isfinite(c3) and c3 > 0)
                out_rows.append({
                    "structure": struct, "dim": dim, "bucket": str(val),
                    "n": int(len(g)), "mean": float(g["pnl"].mean()),
                    "median": float(g["pnl"].median()),
                    "win": float((g["pnl"] > 0).mean()),
                    "r2020_2021": m1, "r2022_2023": m2, "r2024_2025": m3,
                    "cost3x_mean": float(c3), "gate_pass": bool(gate)})
    R = pd.DataFrame(out_rows)
    R.to_csv(OUT / "B2_conds.csv", index=False)
    n_variants = len(R)
    n_pass = int(R["gate_pass"].sum())
    print(f"wrote {OUT/'B2_conds.csv'}: {n_variants} cells, {n_pass} gate-pass",
          flush=True)

    # ---- figure -----------------------------------------------------------
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13.5, 12), width_ratios=[1.15, 1],
                                   gridspec_kw={"wspace": 0.28})
    order = [(d, c) for d, c, _ in kept_dims]
    heat = []
    ytick = []
    for dim, col in order:
        g = R[R.dim == dim]
        for b in sorted(g["bucket"].unique(),
                        key=lambda x: ({"q1_low": 0, "q2": 1, "q3": 2, "q4": 3,
                                        "q5_high": 4}.get(x, 9), x)):
            heat.append([g[(g["bucket"] == b) & (g.structure == s)]["mean"].pipe(
                lambda s: s.iloc[0] if len(s) else np.nan) for s in BUYS])
            ytick.append(f"{dim}={b}")
    H = np.array(heat, dtype=float)
    cmap = LinearSegmentedColormap.from_list("pn", [DN, BG, UP])
    vmax = float(np.nanmax(np.abs(H))) or 1.0
    im = ax1.imshow(H, cmap=cmap, vmin=-vmax, vmax=vmax, aspect="auto")
    ax1.set_xticks(range(len(BUYS)), BUYS, rotation=20, ha="right")
    ax1.set_yticks(range(len(ytick)), ytick, fontsize=6.5)
    for i in range(H.shape[0]):
        for j in range(H.shape[1]):
            if np.isfinite(H[i, j]):
                ax1.text(j, i, f"{H[i, j]:+.0f}", ha="center", va="center",
                         fontsize=6, color=FG if abs(H[i, j]) < vmax * .6 else BG)
    ax1.set_xlabel("structure")
    ax1.set_ylabel("condition = dim = bucket")
    ax1.set_title(f"(a) mean P&L, premium pts/contract\n"
                  f"{n_variants} cells | {len(M)} cycles | grid colour = mean",
                  fontsize=10)
    ax1.tick_params(length=0)
    for s in ax1.spines.values():
        s.set_visible(False)

    passes = R[R.gate_pass].sort_values("mean")
    if len(passes):
        lab = [f"{r.structure} | {r.dim}={r.bucket}" for r in passes.itertuples()]
        ax2.barh(lab, passes["mean"], color=UP, edgecolor=SPINE)
        for i, (mval, nn) in enumerate(zip(passes["mean"], passes["n"])):
            ax2.text(mval, i, f"  n={nn}", va="center", fontsize=8, color=FG)
        ax2.set_xlabel("mean P&L, premium pts/contract")
        ax2.set_ylabel("gate-passing cell (structure | dim = bucket)")
        ax2.set_title(f"(b) cells passing the GATE: n\\u2265{MIN_N}, + in all 3 "
                      f"regimes, cost3x > 0\nn = {n_pass} of {n_variants}",
                      fontsize=10)
    else:
        best = R.sort_values("mean", ascending=False).head(12)
        lab = [f"{r.structure} | {r.dim}={r.bucket}" for r in best.itertuples()]
        ax2.barh(lab, best["mean"], color=DN, edgecolor=SPINE, alpha=0.85)
        for i, (mval, nn) in enumerate(zip(best["mean"], best["n"])):
            ax2.text(min(mval, 0), i, f"  n={nn}  (gate FAIL)",
                     va="center", fontsize=7, color=DIM)
        ax2.set_xlabel("mean P&L, premium pts/contract")
        ax2.set_ylabel("top-12 cells by mean (none passed the GATE)")
        ax2.set_title(f"(b) NO cell passed the GATE (n\\u2265{MIN_N}, + in all 3 "
                      f"regimes, cost3x > 0)\nshowing top-12 by mean, all fail",
                      fontsize=10)
    ax2.tick_params(labelsize=7.5)
    ax2.grid(axis="x", color=GRID, lw=0.6)
    fig.suptitle(f"B2 buyer conditions v2 - {n_variants} cells x 4 buy structures, "
                 f"real NSE premiums 2020-2025", color=FG, fontsize=12, y=0.995)
    fig.savefig(FIG / "B2_conds.png", dpi=150, bbox_inches="tight",
                facecolor=BG)
    plt.close(fig)
    print(f"wrote {FIG/'B2_conds.png'}", flush=True)

    # ---- result json ------------------------------------------------------
    per_dim_best = {}
    for dim, col in order:
        g = R[R.dim == dim]
        if not len(g):
            continue
        b = g.loc[g["mean"].idxmax()]
        per_dim_best[dim] = (f"{b['bucket']} mean {b['mean']:+.1f} "
                             f"(n={int(b['n'])}, gate={'PASS' if b['gate_pass'] else 'fail'})")
    nothing_pos = [dim for dim, _ in order
                   if len(R[(R.dim == dim) & (R["mean"] > 0)]) == 0]
    sign_flip = []
    for dim, col in order:
        g = R[R.dim == dim]
        for b, gb in g.groupby("bucket"):
            vals = [gb.r2020_2021.mean(), gb.r2022_2023.mean(), gb.r2024_2025.mean()]
            vals = [v for v in vals if np.isfinite(v)]
            if len(vals) == 3 and (min(vals) < 0 < max(vals)):
                sign_flip.append(f"{dim}={b}")

    if n_pass:
        bp = R[R.gate_pass].sort_values("mean", ascending=False).head(5)
        best = [{"name": f"{r.structure} | {r.dim}={r.bucket}",
                 "n": int(r.n), "mean": round(float(r.mean), 2),
                 "median": round(float(r.median), 2), "win": round(float(r.win), 3),
                 "regimes": {"2020-2021": round(float(r.r2020_2021), 2),
                             "2022-2023": round(float(r.r2022_2023), 2),
                             "2024-2025": round(float(r.r2024_2025), 2)},
                 "cost3x_mean": round(float(r.cost3x_mean), 2)}
                for r in bp.itertuples()]
        headline = (f"Best gate-passing cell: {best[0]['name']} "
                    f"mean {best[0]['mean']:+.1f} pts (n={best[0]['n']})")
        gate = "pass"
    else:
        best = []
        b = R.sort_values("mean", ascending=False).iloc[0]
        headline = (f"NO cell passed the GATE; best raw cell was "
                    f"{b.structure} | {b.dim}={b.bucket} mean {b['mean']:+.1f} pts "
                    f"(n={int(b.n)}) - not confirmed")
        gate = "fail"

    notes = (
        f"NEW dims only (old 6 not re-tested). Entry grid: nearest quoted session "
        f"to dte target in [20,10,5,3,1] per expiry (the 20/10 targets give "
        f"expiry_week variation); entries filtered by n_strikes>=10, "
        f"|fwd-spot|/spot<={FWD_TOL:.1%} (kills stale long-dated quotes), IV in "
        f"[{IV_LO},{IV_HI}]. "
        f"Quintile dims bucketed CAUSALLY: expanding percentile vs strictly-earlier "
        f"cycles (min {MIN_PAST} past), so the first ~{MIN_PAST} cycles are "
        f"unbucketed. vrp_vp/iv_chg5 in vol pts, iv from the frozen engine "
        f"(fwd-nearest ATM straddle); rv20/SMA20/ATR20 from nifty_daily as of the "
        f"entry close; gap buckets at -1%/-0.3%/+0.3%/+1%; term_structure = "
        f"iv5 - iv(20-45dte nearest 30, fwd-sane) per brief sources. "
        f"cost3x_mean = mean P&L re-priced with total per-leg cost (fill impact + "
        f"NSE fees) TRIPLED: pnl3x = pnl1x - 2x cost1x. "
        f"Dims with NOTHING positive in any cell: "
        f"{', '.join(nothing_pos) if nothing_pos else 'none'}. "
        f"Buckets whose mean sign flips between regimes: "
        f"{'; '.join(sign_flip[:12]) if sign_flip else 'none'}. "
        f"Per-dim best bucket (by mean): "
        + " | ".join(f"{k}: {v}" for k, v in per_dim_best.items()) + ". "
        + (f"Skew dim SKIPPED: coverage too low/unreliable - not faked."
           if any(d == "skew" for d, _, _ in skipped)
           else "skew dim computed from ~25d real closes (strikes +/-2.5% vs fwd, "
                f"premium>=1pt inverted Black-76).")
    )

    res = {"item": ITEM, "status": "ok", "n_variants_tried": int(n_variants),
           "headline": headline, "gate": gate, "best": best, "notes": notes,
           "files": ["reports/OPTIONS_BUY_EDGE_2/B2.py",
                     "reports/OPTIONS_BUY_EDGE_2/out/B2_conds.csv",
                     "reports/OPTIONS_BUY_EDGE_2/figures/B2_conds.png",
                     "reports/OPTIONS_BUY_EDGE_2/out/B2_conds_result.json"]}
    (OUT / "B2_conds_result.json").write_text(json.dumps(res, indent=1,
                                                         default=str))
    print(json.dumps(res, default=str), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
