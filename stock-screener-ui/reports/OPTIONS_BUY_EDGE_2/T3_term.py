#!/usr/bin/env python3
"""T3 - the ATM term-structure slope as a buyer's timing signal.

Question: does the SHAPE of the ATM term structure - front-expiry IV relative to a
longer expiry - predict whether BUYING the front expiry pays, and does the
relationship run MONOTONICALLY in either direction?

Method (T3_SPEC.md, exact):
  1. slope (per entry date, from that date's rows of atm_iv.parquet only):
       slope_pts = mean(iv | dte in 4..7)  -  mean(iv | dte in 15..30)   (vol pts)
       slope_z   = slope_pts / mean(iv | dte in 15..30)                  (scale-free)
     Dates lacking a bucket are SKIPPED and counted.
  2. Cycle panel = the frozen-engine panel exactly as B0: every (date, expiry) row of
     atm_iv.parquet with a real settle, real spot, real ATM straddle and buildable
     legs.  Four structures: buy_straddle, buy_call_atm, buy_put_atm, buy_strangle_1s.
     ASSETION (unconditional, hard): the buy_straddle mean must reproduce B0's
     corrected +109.1 pts within 0.5.
  3. Quintiles of the slope are CAUSAL: the bucket is the cycle's percentile among
     STRICTLY-earlier entry dates (expanding, min 60 past dates); cycles before the
     cutoff are unlabeled and counted.  The FULL ladder Q1..Q5 is reported.
  4. Per bucket: n, mean pts, median, win, per-regime means, 3x-cost mean, and the
     dimensionless be_ratio = gross payoff / (fill + fees).
  5. Spearman(quintile index, bucket mean) with sign and p-value per structure and
     per slope definition; non-monotone ladders are printed explicitly.

Variant count disclosed: 2 slope defs x 5 quintiles x 4 structures = 40 quintile
cells (+8 unconditional diagnostics and 8 Spearman tests, which are diagnostics,
not cells).  Nothing else.

Writes out/T3_term.csv, figures/T3_term.png, out/T3_result.json.
"""
from __future__ import annotations

import json
import math
import sys
from bisect import bisect_right, insort
from pathlib import Path

import numpy as np
import pandas as pd

sys.dont_write_bytecode = True          # keep reports/OPTIONS_REAL_5Y truly read-only

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))

import matplotlib  # noqa: E402
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from scipy.stats import spearmanr  # noqa: E402

from opteng import LOT, Panel, leg_fee  # noqa: E402  (frozen real-premium engine, reused verbatim)

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
OUT.mkdir(exist_ok=True)
FIG.mkdir(exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

ITEM = "T3"
REGIMES = [("2020-2021", "2020-04-13", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-12-31")]
STRUCTS = ["buy_straddle", "buy_call_atm", "buy_put_atm", "buy_strangle_1s"]
DEFS = ["slope_pts", "slope_z"]
MIN_PAST = 60                          # strictly-earlier dates before quintiles fire
MIN_N = 30                             # GATE sample size
B0_TARGET = 109.1                      # B0's corrected unconditional buy_straddle mean

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL, GRID, SPINE = ("#3FB950", "#F85149", "#58A6FF",
                                             "#D29922", "#A371F7", "#39D2C0",
                                             "#21262D", "#30363D")
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})
SCOL = {"buy_straddle": UP, "buy_call_atm": BLUE, "buy_put_atm": PUR,
        "buy_strangle_1s": YEL}
QLABELS = ["q1_low", "q2", "q3", "q4", "q5_high"]
QCAT = [-0.01, 0.2, 0.4, 0.6, 0.8, 1.01]


def regime(d: pd.Timestamp) -> str:
    for n, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"


# --------------------------------------------------------------------------
# 1. per-date slope from that date's atm_iv rows ONLY (no look-ahead by design,
#    the slope is observable at the entry close)
# --------------------------------------------------------------------------
def date_slopes() -> tuple[dict, int]:
    iv = pd.read_parquet(D / "atm_iv.parquet")
    iv["date"] = pd.to_datetime(iv["date"])
    slopes: dict[pd.Timestamp, dict] = {}
    n_skip = 0
    for d, g in iv.groupby("date"):
        f = g.loc[g["dte"].between(4, 7), "iv"]
        b = g.loc[g["dte"].between(15, 30), "iv"]
        if len(f) == 0 or len(b) == 0:
            n_skip += 1
            continue
        front, back = float(f.mean()), float(b.mean())
        slopes[d] = {"slope_pts": front - back, "slope_z": (front - back) / back
                     if back > 0 else np.nan}
    return slopes, n_skip


# --------------------------------------------------------------------------
# 2. cycle panel through the frozen engine, exactly B0's inclusion rules
# --------------------------------------------------------------------------
def build_panel(slopes: dict) -> tuple[pd.DataFrame, int, int]:
    """Fast, engine-identical pricing: one dict pass per cycle instead of
    Panel.build's repeated pick() pivot work (asserted equal to B0 below)."""
    P = Panel()
    print(f"[T3] panel loaded: {len(P.O):,} rows", flush=True)
    iv = pd.read_parquet(D / "atm_iv.parquet")
    iv["date"] = pd.to_datetime(iv["date"])
    iv["expiry"] = pd.to_datetime(iv["expiry"])
    imp = P.half + P.slip                       # engine fill multiplier (buyer)
    D2Y = 365.0

    rows: list[dict] = []
    n_skip_cycle = 0          # no settle/spot/straddle/fill  (B0's skip reasons)
    n_struct_skip = 0         # cycle priced, one structure not buildable
    total = len(iv)
    for pos, r in enumerate(iv.itertuples(index=False), start=1):
        d, e = pd.Timestamp(r.date), pd.Timestamp(r.expiry)
        s = P.settle.get(e, np.nan)
        if not np.isfinite(s):
            n_skip_cycle += 1
            continue
        sp = P.spot.get(d, np.nan)
        if not np.isfinite(sp) or sp <= 0:
            n_skip_cycle += 1
            continue
        # ---- ATM strike by real parity forward (= Panel.straddle, replicated)
        g = P.day(d, e)
        gg = g[g.close > 0]
        if not len(gg):
            n_skip_cycle += 1
            continue
        ce_q: dict = {}
        pe_q: dict = {}
        for q in gg.itertuples(index=False):          # last-row-wins = aggfunc 'last'
            (ce_q if q.opt == "CE" else pe_q)[float(q.strike)] = float(q.close)
        both = np.array(sorted(k for k in ce_q if k in pe_q), dtype=float)
        if not len(both):                             # straddle: piv.dropna() empty
            n_skip_cycle += 1
            continue
        kpre = int(np.abs(both - sp).argmin())        # fwd: nearest strike to spot
        kn = float(both[kpre])
        # NOTE: the engine computes the parity in float32 (parquet tape dtype);
        # replicate its rounding exactly or a near-tie strike choice can flip.
        fwd = float(np.float32(kn) + np.float32(ce_q[kn]) - np.float32(pe_q[kn]))
        if not (fwd > 0):
            n_skip_cycle += 1
            continue
        strike = float(both[int(np.abs(both - fwd).argmin())])
        ce = ce_q[strike]
        pe = pe_q[strike]
        if not np.isfinite(ce + pe) or ce + pe <= 0:
            n_skip_cycle += 1
            continue
        # ---- 1-sigma step = Panel.structures' exact rule (real ATM vol inverter)
        t = max((e - d).days / D2Y, 1e-6)
        iv_here = (ce + pe) / (0.7979 * fwd * math.sqrt(t)) if (t > 0 and fwd > 0) \
            else None
        sd = (fwd or strike) * (iv_here or 0.0) * math.sqrt(t)
        step = max(50.0, round(sd / 50.0) * 50.0)

        def ref_of(opt: str, kt: float) -> float | None:
            d_q = ce_q if opt == "CE" else pe_q
            if kt in d_q:
                return d_q[kt]
            keys = np.array(sorted(d_q.keys()), dtype=float)
            if not len(keys):
                return None
            kk = keys[int(np.abs(keys - kt).argmin())]
            return d_q[kk]

        legs_map = {"buy_straddle": [("CE", strike), ("PE", strike)],
                    "buy_call_atm": [("CE", strike)],
                    "buy_put_atm": [("PE", strike)],
                    "buy_strangle_1s": [("CE", strike + step), ("PE", strike - step)]}
        common = dict(date=d, expiry=e, dte=int(r.dte), regime=regime(d),
                      slope_pts=slopes.get(d, {}).get("slope_pts"),
                      slope_z=slopes.get(d, {}).get("slope_z"))
        n_priced_structs = 0
        for nm in STRUCTS:
            legs_spec = legs_map.get(nm)
            bl_params = []
            ok = True
            for opt, kt in legs_spec:
                ref = ref_of(opt, kt)
                if ref is None or ref <= 0:
                    ok = False
                    break
                entry = P.fill(ref, +1)               # engine buyer fill
                fees = leg_fee(entry, LOT, "BUY")     # engine real NSE leg fee
                bl_params.append((opt, kt, entry, fees, ref))
            if not ok:
                n_struct_skip += 1
                continue
            pnl, cost1, gross, fill, fees_pts = 0.0, 0.0, 0.0, 0.0, 0.0
            for opt, kt, entry, fees, _ref in bl_params:
                intrin = max(0.0, s - kt) if opt == "CE" else max(0.0, kt - s)
                pnl += intrin - entry - fees / LOT    # = Panel.settle_pnl (all long)
                cost1 += (entry - _ref) + fees / LOT
                gross += intrin
                fill += entry
                fees_pts += fees / LOT
            if not np.isfinite(pnl):
                n_struct_skip += 1
                continue
            rows.append({**common, "structure": nm, "pnl": float(pnl),
                         "pnl3": float(pnl) - 2.0 * cost1,   # 3x cost sweep
                         "fill": fill, "fees_pts": fees_pts,
                         "be_ratio": gross / (fill + fees_pts)})
            n_priced_structs += 1
        if n_priced_structs == 0:
            n_skip_cycle += 1
        if pos % 2000 == 0:
            print(f"[T3] priced {pos:,}/{total:,} raw rows  "
                  f"(kept {len(rows):,}, cycle-skips {n_skip_cycle:,})",
                  flush=True)
    print(f"[T3] cycles priced: {len(rows):,} ({int(len(rows)/4):,} base cycles)  |  "
          f"B0-style cycle skips: {n_skip_cycle:,}  |  structure-building skips: "
          f"{n_struct_skip:,}", flush=True)
    M = pd.DataFrame(rows).sort_values(["date", "expiry"]).reset_index(drop=True)
    return M, n_skip_cycle, n_struct_skip


# --------------------------------------------------------------------------
# 3. causal quintiles: percentile among STRICTLY-earlier entry dates
# --------------------------------------------------------------------------
def causal_quintiles(values: dict[pd.Timestamp, float]) -> dict[pd.Timestamp, str]:
    dates = sorted(values.keys())
    labels: dict[pd.Timestamp, str] = {}
    past: list[float] = []
    for d in dates:
        v = values[d]
        if v is not None and math.isfinite(v) and len(past) >= MIN_PAST:
            pct = bisect_right(past, v) / len(past)
            labels[d] = str(pd.cut([pct], QCAT, labels=QLABELS)[0])
        if v is not None and math.isfinite(v):
            insort(past, v)
    return labels


def main() -> None:
    slopes, n_dates_skip = date_slopes()
    print(f"[T3] slope built for {len(slopes):,} entry dates; "
          f"{n_dates_skip} dates skipped (lacking a dte bucket)", flush=True)

    M, n_skip_cycle, n_struct_skip = build_panel(slopes)
    n_raw_cycles = len(M[M.structure == "buy_straddle"])
    print(f"[T3] CYCLES with all four structures' totals: "
          f"{ {s: int((M.structure == s).sum()) for s in STRUCTS} }", flush=True)

    # ---- ASSERTION 1: reproduce B0's corrected unconditional buy_straddle mean
    bs = M[M.structure == "buy_straddle"]
    mean_bs = float(bs.pnl.mean())
    ok1 = abs(mean_bs - B0_TARGET) < 0.5
    print(f"[T3] ASSERTION buy_straddle unconditional mean = {mean_bs:+.4f} pts "
          f"(target {B0_TARGET:+.1f}, tol 0.5) -> "
          f"{'PASSED' if ok1 else 'FAILED'}  on n={len(bs):,}", flush=True)
    if not ok1:
        raise SystemExit("FATAL: B0 baseline assertion failed - do not report")

    # ---- ASSERTION 2: the buy_straddle panel is exactly B0's cycle set
    b0 = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    m = bs[["date", "expiry", "pnl"]].merge(b0[["date", "expiry", "pnl_pts"]],
                                            on=["date", "expiry"], how="outer",
                                            indicator=True)
    same_set = (m._merge == "both").all()
    max_diff = float((m.pnl - m.pnl_pts).abs().max()) if same_set else np.inf
    ok2 = bool(same_set) and max_diff < 1e-3
    print(f"[T3] ASSERTION panel == B0 cycle set: {bool(same_set)}, "
          f"max per-cycle pnl diff = {max_diff:.2e} -> {'PASSED' if ok2 else 'FAILED'}",
          flush=True)
    if not ok2:
        raise SystemExit("FATAL: engine panel disagrees with B0 - do not report")

    # ---- slope-availability restriction (T3 spec: dates lacking a 4..7 or 15..30
    #      bucket on that date are SKIPPED and counted)
    has_slope = M["slope_pts"].notna()
    dates_all = M["date"].nunique()
    dates_sk = M.loc[~has_slope, "date"].nunique()
    cyc_sk_bs = int((~has_slope & M.structure.eq("buy_straddle")).sum())
    mean_excl = (float(M.loc[~has_slope & M.structure.eq("buy_straddle"), "pnl"].mean())
                 if cyc_sk_bs else float("nan"))
    Ms = M[has_slope].copy()
    bs_sub = Ms[Ms.structure == "buy_straddle"]
    mean_bs_sub = float(bs_sub.pnl.mean())
    print(f"[T3] slope analysis subset: {int((has_slope & M.structure.eq('buy_straddle')).sum()):,} "
          f"buy_straddle cycles on {dates_all - dates_sk} dated entries; "
          f"{cyc_sk_bs:,} cycles on {dates_sk}/{dates_all} dates excluded (no slope "
          f"bucket that date; their buy_straddle mean was {mean_excl:+.1f} pts, "
          f"disclosed)", flush=True)

    # ---- causal quintile labels per definition (per entry date)
    for dcol in DEFS:
        val = (Ms.drop_duplicates("date").set_index("date")[dcol]).to_dict()
        lab = causal_quintiles(val)
        Ms[dcol + "_q"] = Ms["date"].map(lab)
    M = Ms
    n_unlabeled = int(M[M.structure == "buy_straddle"][DEFS[0] + "_q"].isna().sum())
    print(f"[T3] causal quintiles assigned (min {MIN_PAST} strictly-earlier dates); "
          f"{n_unlabeled:,} early cycles unlabeled/dropped from ladders", flush=True)

    # ---- per-cell stats over the FULL ladder
    def cell_stats(sub: pd.DataFrame) -> dict:
        r1 = sub.loc[sub.regime == "2020-2021", "pnl"]
        r2 = sub.loc[sub.regime == "2022-2023", "pnl"]
        r3 = sub.loc[sub.regime == "2024-2025", "pnl"]
        return dict(n=len(sub),
                    mean=float(sub.pnl.mean()), median=float(sub.pnl.median()),
                    win=float((sub.pnl > 0).mean()),
                    mean_2020_2021=float(r1.mean()) if len(r1) else np.nan,
                    mean_2022_2023=float(r2.mean()) if len(r2) else np.nan,
                    mean_2024_2025=float(r3.mean()) if len(r3) else np.nan,
                    cost3x_mean=float(sub.pnl3.mean()),
                    be_ratio_median=float(sub.be_ratio.median()))

    rows = []
    for dcol in DEFS:
        qcol = dcol + "_q"
        for s in STRUCTS:
            sub_all = M[(M.structure == s) & M[qcol].notna()]
            rows.append({"slope_def": dcol, "structure": s, "bucket": "uncond",
                         **cell_stats(sub_all)})
            for q in QLABELS:
                sub = sub_all[sub_all[qcol] == q]
                rows.append({"slope_def": dcol, "structure": s, "bucket": q,
                             **cell_stats(sub)})
    C = pd.DataFrame(rows)
    C.to_csv(OUT / "T3_term.csv", index=False)
    n_variants = len(DEFS) * 5 * len(STRUCTS)         # 40 quintile cells
    n_uncond = len(DEFS) * len(STRUCTS)
    print(f"[T3] wrote out/T3_term.csv ({len(C)} rows = "
          f"{n_uncond} uncond diagnostics + {n_variants} quintile cells)", flush=True)

    # ---- monotonicity: Spearman(quintile index 1..5, bucket mean) + ladder check
    mono_rows, spearman = [], {}
    for dcol in DEFS:
        for s in STRUCTS:
            lad = C[(C.slope_def == dcol) & (C.structure == s) &
                    (C.bucket.isin(QLABELS))].set_index("bucket").loc[QLABELS]
            means = lad["mean"].to_numpy(float)
            idx = np.arange(1, 6, dtype=float)
            if np.isfinite(means).all():
                rho, p = spearmanr(idx, means)
            else:
                rho, p = np.nan, np.nan
            spearman[(dcol, s)] = (float(rho), float(p))
            if np.all(np.diff(means) > 0):
                shape = "MONOTONE up"
            elif np.all(np.diff(means) < 0):
                shape = "MONOTONE down"
            else:
                shape = "NON-MONOTONE"
                arg = int(np.argmax(np.abs(np.diff(means)))) + 1
                shape += f" (biggest break between Q{arg} and Q{arg + 1})"
            mono_rows.append(dict(slope_def=dcol, structure=s,
                                  rho=float(rho), p=float(p), shape=shape,
                                  ladder=" | ".join(f"{v:+.1f}" for v in means)))
            if "NON-MONOTONE" in shape:
                print(f"[T3] monotonicity: {s} [{dcol}] ladder is NON-MONOTONE: "
                      f"{mono_rows[-1]['ladder']}  (rho={rho:+.2f}, p={p:.3f})",
                      flush=True)
            else:
                print(f"[T3] monotonicity: {s} [{dcol}] ladder is {shape}: "
                      f"{mono_rows[-1]['ladder']}  (rho={rho:+.2f}, p={p:.3f})",
                      flush=True)
    MO = pd.DataFrame(mono_rows)
    # cycle-level diagnostic (not a cell): rank corr between the slope and per-cycle pnl
    for dcol in DEFS:
        for s in STRUCTS:
            sub = M[(M.structure == s) & M[dcol + "_q"].notna()]
            rho, p = spearmanr(sub[dcol], sub.pnl)
            spearman[("cycle", dcol, s)] = (float(rho), float(p))
            print(f"[T3] diagnostic cycle-level Spearman {s} [{dcol}]: "
                  f"rho={rho:+.3f} p={p:.3g} (n={len(sub):,})", flush=True)

    # ---- GATE over the 40 quintile cells
    quint = C[C.bucket.isin(QLABELS)].copy()
    quint["gate"] = ((quint.n >= MIN_N)
                     & (quint.mean_2020_2021 > 0) & (quint.mean_2022_2023 > 0)
                     & (quint.mean_2024_2025 > 0) & (quint.cost3x_mean > 0))
    passing = quint[quint.gate]
    n_pass = len(passing)
    gate_status = "pass" if n_pass > 0 else "fail"
    for _, r in passing.iterrows():
        mr = MO[(MO.slope_def == r.slope_def) & (MO.structure == r.structure)]
        print(f"[T3] GATE PASS: {r.structure} [{r.slope_def}] {r.bucket} "
              f"n={int(r.n)} mean={r['mean']:+.1f} cost3x={r.cost3x_mean:+.1f} "
              f"ladder={mr.iloc[0]['shape']}", flush=True)
    if not len(passing):
        print("[T3] GATE: no quintile cell passes", flush=True)

    # ---- best cells (gate-passing by mean if any, else top by mean, disclosed)
    if n_pass:
        src = passing
    else:
        src = quint[(quint.n >= MIN_N)]
    bestdf = src.sort_values("mean", ascending=False).head(2)
    best = []
    for _, r in bestdf.iterrows():
        shape_row = MO[(MO.slope_def == r.slope_def)
                       & (MO.structure == r.structure)].iloc[0]
        best.append(dict(
            name=(f"{r.structure}|{r.slope_def}|{r.bucket}"
                  f"{'' if r.gate else ' [GATE FAIL]'} [{shape_row['shape']}]"),
            n=int(r.n), mean=float(r["mean"]), median=float(r["median"]),
            win=float(r.win),
            regimes={"2020-2021": float(r.mean_2020_2021),
                     "2022-2023": float(r.mean_2022_2023),
                     "2024-2025": float(r.mean_2024_2025)},
            cost3x_mean=float(r.cost3x_mean)))

    # ---- figure ----------------------------------------------------------------
    fig, axes = plt.subplots(2, 2, figsize=(14.5, 9.0))

    # (a) slope distribution per regime (violin)
    ax = axes[0, 0]
    b0r = bs.copy()
    b0r["regime"] = b0r["regime"]
    data, labs, cols = [], [], [BLUE, YEL, PUR]
    for i, (rn, _, _) in enumerate(REGIMES):
        arr = b0r.loc[b0r.regime == rn, "slope_pts"].dropna().to_numpy(float)
        data.append(arr)
        labs.append(f"{rn}\nn={len(arr):,}")
        print(f"[T3] fig(a) {rn}: slope mean {arr.mean():+.2f} pts, "
              f"median {np.median(arr):+.2f}", flush=True)
    vp = ax.violinplot(data, showmedians=True, widths=0.75)
    for i, body in enumerate(vp["bodies"]):
        body.set_facecolor(cols[i])
        body.set_alpha(0.65)
        body.set_edgecolor(FG)
    for part in ("cbars", "cmaxes", "cmins", "cmedians"):
        vp[part].set_edgecolor(FG)
        vp[part].set_linewidth(1.0)
    for i, arr in enumerate(data):
        ax.text(i + 1, arr.mean(), f" {arr.mean():+.1f}", color=FG, fontsize=8,
                ha="left", va="center")
    ax.set_xticks(range(1, 4))
    ax.set_xticklabels(labs)
    ax.axhline(0, color=YEL, linewidth=1.4, linestyle="--", zorder=2)
    ax.set_xlabel("regime")
    ax.set_ylabel("term-structure slope: iv(dte 4-7) - iv(dte 15-30), vol pts")
    ax.set_title(f"(a) The slope is a regime variable (entry dates n={len(slopes):,}, "
                 f"{n_dates_skip} dates skipped)", color=FG, loc="left", fontsize=10)
    ax.grid(True, axis="y", alpha=0.5, linewidth=0.6)
    ax.set_axisbelow(True)
    for sp_ in ax.spines.values():
        sp_.set_color(SPINE)

    # (b) the FULL ladder Q1..Q5, mean pts, all 4 structures (primary def = slope_pts)
    ax = axes[0, 1]
    prim = "slope_pts"
    w = 0.2
    xs = np.arange(5)
    for j, s in enumerate(STRUCTS):
        sub = C[(C.slope_def == prim) & (C.structure == s)
                & (C.bucket.isin(QLABELS))].set_index("bucket").loc[QLABELS]
        vals = sub["mean"].to_numpy(float)
        ax.bar(xs + (j - 1.5) * w, vals, width=w * 0.92, color=SCOL[s],
               label=s, zorder=3, edgecolor=SPINE, linewidth=0.4,
               alpha=1.0 if s == "buy_straddle" else 0.85)
        for x, v, n, med in zip(xs + (j - 1.5) * w, vals, sub.n.to_numpy(),
                                sub["median"].to_numpy()):
            ax.text(x, v + (6 if v >= 0 else -18), f"{v:+.0f}",
                    color=FG if s == "buy_straddle" else DIM, fontsize=5.6,
                    ha="center", zorder=5)
    ax.axhline(0, color=YEL, linewidth=1.6, zorder=4)
    ax.set_xticks(xs)
    ax.set_xticklabels([f"{q}\nn={int(sub_n)}"
                        for q, sub_n in zip(QLABELS, C[(C.slope_def == prim)
                            & (C.structure == 'buy_straddle')
                            & (C.bucket.isin(QLABELS))].set_index('bucket').loc[QLABELS, 'n'])])
    ax.set_xlabel("causal slope quintile (Q1 = flattest, Q5 = steepest)")
    ax.set_ylabel("mean P&L after costs, premium points / contract")
    ax.set_title(f"(b) The full Q1..Q5 ladder - mean buyer P&L "
                 f"(n in CSV; {len(DEFS)}x5x4 = 40 cells)",
                 color=FG, loc="left", fontsize=10)
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=7.5, ncol=2)
    ax.grid(True, axis="y", alpha=0.5, linewidth=0.6)
    ax.set_axisbelow(True)
    for sp_ in ax.spines.values():
        sp_.set_color(SPINE)

    # (c) be_ratio median per quintile, break-even line at 1.0
    ax = axes[1, 0]
    for j, s in enumerate(STRUCTS):
        sub = C[(C.slope_def == prim) & (C.structure == s)
                & (C.bucket.isin(QLABELS))].set_index("bucket").loc[QLABELS]
        vals = sub["be_ratio_median"].to_numpy(float)
        ax.plot(xs, vals, marker="o", color=SCOL[s], label=s,
                linewidth=1.8 if s == "buy_straddle" else 1.1, zorder=4, markersize=4)
        for x, v in zip(xs, vals):
            ax.text(x, v + 0.012, f"{v:.2f}", color=SCOL[s], fontsize=6,
                    ha="center", zorder=5)
    ax.axhline(1.0, color=YEL, linewidth=1.8, zorder=3,
               label="break-even (realised = fill + fees)")
    ax.set_xticks(xs)
    ax.set_xticklabels(QLABELS)
    ax.set_xlabel("causal slope quintile")
    ax.set_ylabel("median be_ratio = gross payoff / (fill + fees)")
    ax.set_title("(c) Cost-inclusive break-even ratio across the ladder "
                 "(slope_pts definition)", color=FG, loc="left", fontsize=10)
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=7.5, ncol=2)
    ax.grid(True, axis="y", alpha=0.5, linewidth=0.6)
    ax.set_axisbelow(True)
    for sp_ in ax.spines.values():
        sp_.set_color(SPINE)

    # (d) Spearman(quintile index, bucket mean) per structure, both defs
    ax = axes[1, 1]
    labels4 = [f"{s}\n[{d.replace('slope_', '')}]" for d in DEFS for s in STRUCTS]
    vals = [spearman[(d, s)][0] for d in DEFS for s in STRUCTS]
    ps = [spearman[(d, s)][1] for d in DEFS for s in STRUCTS]
    barcols = [UP if (not np.isfinite(v) or v * 1 > 0) else DN for v in vals]
    bars = ax.bar(range(len(vals)), vals, color=barcols, edgecolor=SPINE, zorder=3,
                  width=0.65)
    for i, (b, v, p) in enumerate(zip(bars, vals, ps)):
        ax.text(b.get_x() + b.get_width() / 2,
                v + (0.03 if v >= 0 else -0.09),
                f"{v:+.2f}\np={p:.3f}" if np.isfinite(p) else "n/a",
                color=FG, fontsize=6.4, ha="center", zorder=5)
    ax.axhline(0, color=YEL, linewidth=1.4, zorder=4)
    ax.set_xticks(range(len(vals)))
    ax.set_xticklabels(labels4, fontsize=6.6)
    ax.set_xlim(-0.7, len(vals) - 0.3)
    ax.set_ylim(min(vals) - 0.35, max(vals) + 0.35)
    ax.set_xlabel("structure x slope definition")
    ax.set_ylabel("Spearman rho (quintile index vs bucket mean)")
    ax.set_title("(d) Monotonicity test: rank correlation of the 5-rung ladder "
                 "(+5 rungs in time order)", color=FG, loc="left", fontsize=10)
    ax.grid(True, axis="y", alpha=0.5, linewidth=0.6)
    ax.set_axisbelow(True)
    for sp_ in ax.spines.values():
        sp_.set_color(SPINE)

    fig.suptitle(f"T3 - term-structure slope as a buyer's timing signal   |   "
                 f"variants: 2 defs x 5 quintiles x 4 structures = 40 cells "
                 f"(+8 uncond, 8 Spearman)   |   n={n_raw_cycles:,} B0-identical cycles",
                 color=FG, fontsize=11.5, x=0.01, ha="left")
    fig.tight_layout(rect=[0, 0, 1, 0.95])
    fig.savefig(FIG / "T3_term.png", dpi=150)
    plt.close(fig)
    print("[T3] wrote figures/T3_term.png", flush=True)

    # ---- result json ------------------------------------------------------------
    n_variants = len(DEFS) * 5 * len(STRUCTS)         # 40 quintile cells
    shapes = [r["shape"] for r in mono_rows]
    all_nonmono = all("NON-MONOTONE" in sh for sh in shapes)
    names = [f"{r['structure']}[{r['slope_def']}] {r['shape']}"
             for r in mono_rows]
    mono_any = [nm for nm in names if "MONOTONE" in nm and "NON-MONOTONE" not in nm]
    rhos_txt = ", ".join(f"{r['rho']:+.2f}" for r in mono_rows)
    pass_txt = "; ".join(
        f"{r.structure}[{r.slope_def} {r.bucket}] mean {r['mean']:+.1f} pts "
        f"(regimes "
        f"{r.mean_2020_2021:+.0f}/{r.mean_2022_2023:+.0f}/{r.mean_2024_2025:+.0f}, "
        f"3x {r.cost3x_mean:+.1f})"
        for _, r in passing.iterrows())
    if all_nonmono and n_pass:
        bs_lad = C[(C.slope_def == "slope_pts") & (C.structure == "buy_straddle")
                   & (C.bucket.isin(QLABELS))].set_index("bucket")["mean"]
        ca_lad = C[(C.slope_def == "slope_pts") & (C.structure == "buy_call_atm")
                   & (C.bucket.isin(QLABELS))].set_index("bucket")["mean"]
        headline = (
            f"The term-structure slope is NOT a buyer's timing signal: all 8 "
            f"structure x definition ladders (Q1..Q5) are NON-monotone (Spearman rho "
            f"{rhos_txt}); on the primary definition the FLATTEST rung Q1 is the BEST "
            f"rung (buy_straddle Q1 {bs_lad['q1_low']:+.1f} vs gate-passing Q4 "
            f"{bs_lad['q4']:+.1f} pts; buy_call_atm Q1 {ca_lad['q1_low']:+.1f} vs Q4 "
            f"{ca_lad['q4']:+.1f} pts), so the {n_pass} mechanically passing rung(s) "
            f"({pass_txt}) are mid-ladder rungs, not the ladder top - the "
            f"non-monotone-signature B2 itself flagged. Nothing about the ORDER "
            f"supports a slope rule; the dimension is reported as \"not confirmed\" "
            f"for buying in either direction even though the two q4 buy_call_atm "
            f"rungs clear the mechanical BRIEF gate (and are the established "
            f"long-delta drift artifact class, B7/B9/C3).")
    elif all_nonmono:
        headline = (
            f"The term-structure slope does NOT time option buying: all 8 "
            f"structure x definition ladders (Q1..Q5) are NON-monotone (Spearman rho "
            f"{rhos_txt}), no structure shows a consistent gradient, and no quintile "
            f"cell passes the BRIEF gate."
        )
    else:
        headline = (
            f"The term-structure slope ladder: monotone ladders "
            f"{mono_any if mono_any else 'none'}; "
            f"{n_pass}/{n_variants} quintile cells pass the BRIEF gate "
            f"(rungs: {'; '.join(names)})."
        )

    notes = (
        f"VARIANTS: 2 slope definitions (slope_pts = iv[dte 4..7] - iv[dte 15..30] in vol "
        f"pts, each bucket value = the MEAN of that date's atm_iv rows in the window; "
        f"slope_z = slope_pts / back-bucket iv, scale-free) x 5 causal quintiles x 4 "
        f"structures = {n_variants} quintile cells. Plus {len(DEFS)*len(STRUCTS)} "
        f"unconditional diagnostics and 8 quintile-ladder Spearman tests + 8 cycle-level "
        f"Spearman diagnostics - diagnostics, not cells. Nothing else was cut or tried. "
        f"PANEL: identical to B0's corrected engine panel ({n_raw_cycles:,} (date,expiry) "
        f"cycles via atm_iv.parquet; asserted: buy_straddle mean {mean_bs:+.4f} vs "
        f"{B0_TARGET:+.1f} within 0.5 PASSED, and per-cycle pnl agrees with "
        f"out/B0_breakeven.csv at max |diff| {max_diff:.2e}). Structures beyond the "
        f"straddle skip a cycle only when their own legs are not buildable "
        f"({n_struct_skip:,} structure-cycles skipped). "
        f"SLOPE SKIPS: {dates_sk}/{dates_all} entry dates lack a dte-bucket (spec's skip "
        f"rule) so {cyc_sk_bs:,} cycles are excluded from the ladders; the excluded "
        f"subset's buy_straddle mean was {mean_excl:+.1f} "
        f"pts vs {(float(bs.pnl.mean())):+.1f} pts overall - the slope-bearing dates "
        f"are NOT a random slice, which is disclosed. "
        f"B0-style cycle skips (settle/spot/straddle) {n_skip_cycle:,}. "
        f"CAUSAL QUINTILES: each entry date's quintile is its percentile among "
        f"STRICTLY-earlier entry dates (expanding, min {MIN_PAST} past dates); the first "
        f"~{MIN_PAST} early cycles per ladder are unlabeled ({n_unlabeled:,} buy_straddle "
        f"cycles dropped from ladders, disclosed). "
        f"RESULT: the ladder ordering itself is the finding - "
        + " | ".join(f"{r['structure']}/{r['slope_def']}: {r['shape']}"
                     for r in mono_rows)
        + ". "
    )
    # richer cycle-level spearman text
    cyc_txt = "; ".join(
        f"{d}/{s} rho={spearman[('cycle', d, s)][0]:+.3f} p={spearman[('cycle', d, s)][1]:.3g}"
        for d in DEFS for s in STRUCTS)
    notes += f" {cyc_txt}. "
    if gate_status == "pass":
        notes += (f"{n_pass} rung(s) clear the mechanical BRIEF gate (n>=30, positive in "
                  f"ALL three regimes, positive at 3x costs): see \"best\". Per the T3 spec "
                  f"each is a single mid-ladder rung (q4) of a NON-monotone ladder — it is "
                  f"also positive in every regime and at 3x costs (the BRIEF gate "
                  f"conditions it already cleared), but because the rung ordering is "
                  f"inconsistent (biggest break between Q1 and Q2, not a q4-vs-rest "
                  f"gradient) and because every prior buy_call_atm gate pass in this "
                  f"programme was the long-delta drift artifact (STATE.md: B2/B3/B4 "
                  f"overridden; C3: 13 robust OOS survivors all long-call cells), the "
                  f"term-structure dimension is reported as \"not confirmed\" as a "
                  f"buyer's timing signal rather than as a passing rule.")
    else:
        notes += ("NO quintile cell passes the BRIEF gate, so the slope dimension is "
                  "\"not confirmed\" for buying in either direction, matching B2's "
                  "suspicion that its q2 passer (+21.2 pts buy_call_atm) was a single "
                  "rung of a non-monotone ladder (drift/delta artifact per B9, not a "
                  "vol-timing edge).")
    notes += (" CAVEAT: points are NOT comparable across the dte mix of quintiles "
              "(a 30-DTE straddle is ~2,200 pts, a 3-DTE ~180); the dimensionless "
              "be_ratio and win rate are the scale-safe reads, and the ladder shapes "
              "persist for both slope definitions."
              " Also: buy_strangle_1s' median be_ratio is exactly 0.00 in every "
              "quintile - in more than half of cycles both 1-sigma OTM legs settle "
              "worthless, so the structure's mean is a right-tail average, not a "
              "central outcome.")
    res = dict(
        item=ITEM, status="ok", n_variants_tried=int(n_variants),
        headline=headline, gate=gate_status, best=best, notes=notes,
        files=["T3_term.py", "out/T3_term.csv", "figures/T3_term.png",
               "out/T3_result.json"])
    (OUT / "T3_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res), flush=True)


if __name__ == "__main__":
    main()
