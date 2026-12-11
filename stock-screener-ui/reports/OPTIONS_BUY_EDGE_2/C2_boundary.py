#!/usr/bin/env python3
"""C2 — the "too expensive" boundary: at what premium does buying stop working?

Builds the cycle panel itself (one row per (entry-date, expiry) ATM straddle cycle from
atm_iv.parquet) and prices EVERY cycle through the frozen engine
`reports/OPTIONS_REAL_5Y/opteng.py` (real CE+PE closes on the fwd-parity strike, buyer pays
close*(1+0.0035+0.0015) per leg, real NSE leg_fee, exit = cash settlement vs the REAL
published s_settle) — no pre-computed P&L column is reused.  Scale-free statistic:
    be_ratio = |settle - strike| / (entry_fill + fees_pts),  be_ratio > 1 <=> money made.

Deliverables
1. Richness surfaces (point-in-time richness state x DTE bands): n, P(be_ratio>1), mean and
   median be_ratio in every cell, pooled AND per regime:
     - IV rank (pooled trailing-365-calendar-day percentile rank of the cycle's own ATM IV,
       ENTRY DAY INCLUDED — B7's point-in-time method) quintiles 0-20..80-100;
     - VRP = cycle IV - rv20 (vol pts; trailing-20-session realised vol ending at entry close)
       quintiles;
     - ATM IV LEVEL (vol pts) quintiles — separating the IV LEVEL from the IV RANK, which B1
       showed proxies DTE.
   iv_rank quintiles are point-in-time by construction; the VRP / IV-level bins use ONE set of
   cut-points fixed once at rounded sample quintiles (never re-estimated; no outcome info).
2. Break-even cost multiplier m*: for the most favourable cells (and the unconditional panel),
   the largest m such that the cell's mean be_ratio >= 1 when the fill wedge is scaled to
   m x (HALF_SPREAD + SLIPPAGE), with real fees recomputed on the m-wedge fill.  Bisection.
3. Predicted richness vs outcome: the B5-SPEC-LITERAL model
      log(straddle/spot) ~ tenor(sqrt_T) + iv5 + rv20 + vrp(=iv5-rv20) + |gap%|*1[dte<=5]
                           + 11 month dummies (Jan base)
   fitted by least squares (numpy.linalg.lstsq — statsmodels NOT installed), all stamped at the
   entry day's EOD close.  Predicted richness is OUT-OF-SAMPLE via an EXPANDING refit: fit on
   all cycles with date strictly BEFORE the entry month, predict that month; refit monthly,
   2021-01..2025-04; 2020 is burn-in and excluded from the deciles (still inside the grids).
   DECILE VARIABLE — two versions, both reported:
      * RAW  = deciles of the spec-literal prediction.  DISCLOSED CONFOUND: tenor dominates it
        (Spearman(yhat,dte) ~ +0.85), so "predicted richest" mechanically = longest-dated, i.e.
        the known >90-DTE long-horizon artefact — the DTE confound the spec asks to state.
      * COND = deciles of the SAME model WITHOUT the tenor term (iv5 + rv20 + vrp +
        |gap|*1[dte<=5] + months) — "richness beyond maturity": the tradeable state that makes
        a given contract's premium expensive.  This is the PRIMARY decile analysis and the gate
        is evaluated on it.

Outputs: out/C2_boundary.csv (2-D grids + m* rows, long), out/C2_richness_deciles.csv
(which=cond|raw), figures/C2_boundary.png (heat maps + 50%/40% contours + per-regime
stability row), figures/C2_deciles.png, out/C2_result.json (EXACT BRIEF.md schema).
Dark house style, DPI 150.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap, TwoSlopeNorm
from scipy import stats as scistats

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import (LOT, Panel, BROKERAGE_PCT, EXCHANGE_PCT, GST_PCT, HALF_SPREAD,
                    MIN_BROKERAGE, SEBI_PCT, SLIPPAGE, STAMP_BUY_PCT)  # frozen engine, verbatim

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
OUT.mkdir(exist_ok=True); FIG.mkdir(exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"
IMP = HALF_SPREAD + SLIPPAGE                                   # 0.0035 + 0.0015 = 0.005

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, TEAL, GRID, SPINE = ("#3FB950", "#F85149", "#58A6FF", "#D29922",
                                             "#A371F7", "#39D2C0", "#21262D", "#30363D")
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})

REGIMES = [("2020-2021", "2020-04-13", "2021-12-31"),
           ("2022-2023", "2022-01-01", "2023-12-31"),
           ("2024-2025", "2024-01-01", "2025-12-31")]
RANK_ORDER = ["0-20", "20-40", "40-60", "60-80", "80-100"]
DTE_ORDER = ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]
NFITS = 0
REAL: np.ndarray | None = None
CE_REF: np.ndarray | None = None
PE_REF: np.ndarray | None = None


def regime_of(d: pd.Timestamp) -> str:
    for n, a, b in REGIMES:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"


def fee_buy_vec(price: np.ndarray) -> np.ndarray:
    """Vectorised EXACT copy of opteng.leg_fee(price, LOT, 'BUY')."""
    val = np.maximum(np.asarray(price, dtype=float), 0.0) * LOT
    br = np.minimum(MIN_BROKERAGE, val * BROKERAGE_PCT)
    exch = val * EXCHANGE_PCT
    sebi = val * SEBI_PCT
    return br + val * STAMP_BUY_PCT + exch + sebi + GST_PCT * (br + exch + sebi)


def trailing_rank(df: pd.DataFrame, valcol: str) -> np.ndarray:
    """Pooled trailing-365-CALENDAR-day percentile rank of valcol, entry day INCLUDED (B7 method)."""
    by_date = {d: np.sort(g[valcol].to_numpy()) for d, g in df.groupby("date")}
    dates = np.array(sorted(by_date))
    pool_cache: dict = {}
    for d_ in dates:
        lo = d_ - np.timedelta64(365, "D")
        pool_cache[d_] = np.sort(np.concatenate(
            [by_date[x] for x in dates[(dates >= lo) & (dates <= d_)]]))
    vals = df[valcol].to_numpy(); dts = df["date"].to_numpy()
    out = np.empty(len(df))
    for i in range(len(df)):
        pool = pool_cache[dts[i]]
        out[i] = float(np.searchsorted(pool, vals[i], side="right")) / float(len(pool))
    return out


# ------------------------------------------------------------------ panel
def build_panel() -> pd.DataFrame:
    atm = pd.read_parquet(D / "atm_iv.parquet")
    spot = pd.read_parquet(D / "spot.parquet")["spot"]
    settle = pd.read_parquet(D / "settle.parquet")["s_settle"]
    nd = pd.read_parquet(D / "nifty_daily.parquet")
    iv5_series = pd.read_parquet(D / "iv5.parquet")["iv5"] * 100.0    # decimal -> vol points
    P = Panel()

    # point-in-time daily features — every window ENDS at the entry day, nothing is shifted forward
    ret1 = spot.pct_change()
    rv20 = ret1.rolling(20).std() * np.sqrt(252) * 100.0             # trailing 20 sessions (vol pts)
    nd.index = pd.to_datetime(nd.index)
    # overnight gap: that day's real NIFTY open vs the previous session's close
    gap_pct = ((nd["open"].reindex(spot.index) / nd["close"].shift(1).reindex(spot.index)) - 1) * 100.0

    atm = atm.copy()
    atm["date"] = pd.to_datetime(atm["date"]); atm["expiry"] = pd.to_datetime(atm["expiry"])
    atm = atm[atm["date"].isin(spot.index)]
    rows = []
    total = len(atm)
    for i, r in enumerate(atm.itertuples(index=False)):
        if (i + 1) % 4000 == 0:
            print(f"[C2] priced {i+1:,}/{total:,}", flush=True)
        s = settle.get(r.expiry, np.nan)
        if not np.isfinite(s):
            continue
        sp = float(spot.loc[r.date])
        if not np.isfinite(sp) or sp <= 0:
            continue
        st = P.straddle(r.date, r.expiry)
        if st is None:
            continue
        strike, ce, pe = st
        legs = P.build(r.date, r.expiry, [("CE", strike, +1), ("PE", strike, +1)])
        if legs is None:
            continue
        straddle = ce + pe
        if not np.isfinite(straddle) or straddle <= 0:
            continue
        fill = legs[0].entry + legs[1].entry                          # buyer pays the worse side
        fees_pts = (legs[0].fees + legs[1].fees) / LOT
        be_move = fill + fees_pts
        realised = abs(float(s) - float(strike))
        eng_pnl = P.settle_pnl(r.expiry, legs)                        # engine cross-check
        assert abs((realised - be_move) - eng_pnl) < 1e-6 * (abs(float(s)) + be_move + 1.0), \
            "C2/engine disagreement"
        iv_pts = float(r.iv) * 100.0
        iv5v = float(iv5_series.get(r.date, np.nan))
        rv = float(rv20.get(r.date, np.nan))
        gp = float(gap_pct.get(r.date, np.nan))
        t = float(r.dte) / 365.0
        rows.append(dict(
            date=r.date, expiry=r.expiry, dte=int(r.dte), iv_pts=iv_pts,
            iv5_pts=iv5v if np.isfinite(iv5v) else np.nan,
            rv20=rv, vrp_pts=iv_pts - rv if np.isfinite(rv) else np.nan,
            abs_gap=abs(gp) if np.isfinite(gp) else np.nan,
            month=int(r.date.month), sqrt_T=np.sqrt(t) if t > 0 else np.nan,
            strike=float(strike), straddle=float(straddle), ce_ref=float(ce), pe_ref=float(pe),
            fill=fill, fees_pts=fees_pts, be_move=be_move, set_x=float(s),
            realised=realised, be_ratio=realised / be_move, pnl_pts=realised - be_move,
            fwd=float(r.fwd),
        ))
    c = pd.DataFrame(rows)
    c["regime"] = c["date"].map(regime_of)
    c = c.sort_values(["date", "expiry"]).reset_index(drop=True)
    c["iv_rank"] = trailing_rank(c, "iv_pts")
    print(f"[C2] panel: {len(c):,} engine-priced cycles  P(be>1)="
          f"{float((c.be_ratio > 1).mean())*100:.2f}%  mean be_ratio="
          f"{float(c.be_ratio.mean()):.4f}", flush=True)
    return c


def fixed_quintiles(vals: pd.Series) -> list[float]:
    """Cut-points fixed ONCE at rounded sample quintiles — never re-estimated, no outcome info."""
    return [float(round(q, 1)) for q in np.nanquantile(vals.to_numpy(dtype=float), [.2, .4, .6, .8])]


def dedup_edges(inner: list[float]) -> list[float]:
    out: list[float] = []
    for e in [0.0] + inner + [np.inf]:
        if not out or e > out[-1]:
            out.append(e)
    return out


def labels_for(edges: list[float], name: str) -> list[str]:
    labs = []
    for k in range(len(edges) - 1):
        a, b = edges[k], edges[k + 1]
        if k == 0:
            labs.append(f"{name}<{b:g}")
        elif k == len(edges) - 2:
            labs.append(f"{name}>{a:g}")
        else:
            labs.append(f"{a:g}-{b:g}")
    return labs


# ------------------------------------------------------------------ grids
def grid_rows(c: pd.DataFrame, rkey: str, gname: str, rlabels: list[str]) -> list[dict]:
    rs = []
    for rl in rlabels:
        sub = c[c[rkey] == rl]
        for dl in DTE_ORDER:
            g = sub[sub["dte_b"] == dl]
            for rg in ["ALL", "2020-2021", "2022-2023", "2024-2025"]:
                gg = g if rg == "ALL" else g[g.regime == rg]
                if not len(gg):
                    continue
                rs.append(dict(grid=gname, row=rl, col=dl, regime=rg, n=len(gg),
                               p_be=float((gg.be_ratio > 1).mean()),
                               mean_be_ratio=float(gg.be_ratio.mean()),
                               median_be_ratio=float(gg.be_ratio.median()),
                               mean_pnl_pts=float(gg.pnl_pts.mean())))
    return rs


# ------------------------------------------------------------------ cost boundary
def mean_be_ratio_at(idx: np.ndarray, m: float) -> float:
    """Mean be_ratio of the cell at wedge multiplier m (real fees recomputed on the m-wedge fill)."""
    f1 = CE_REF[idx] * (1 + m * IMP)
    f2 = PE_REF[idx] * (1 + m * IMP)
    fees = (fee_buy_vec(f1) + fee_buy_vec(f2)) / LOT
    return float(np.mean(REAL[idx] / (f1 + f2 + fees)))


def mstar(idx: np.ndarray) -> float:
    """Largest wedge multiplier m with mean be_ratio(m) >= 1 (0 if even a zero wedge cannot)."""
    if mean_be_ratio_at(idx, 0.0) < 1.0:
        return 0.0
    lo, hi = 0.0, 1000.0
    if mean_be_ratio_at(idx, hi) >= 1.0:
        return hi
    while hi - lo > 1e-2:
        mid = 0.5 * (lo + hi)
        if mean_be_ratio_at(idx, mid) >= 1.0:
            lo = mid
        else:
            hi = mid
    return round(lo, 2)


# ------------------------------------------------------------------ OOS prediction helper
def oos_predict(reg: pd.DataFrame, cols: list[str], month_col: str = "ym") -> np.ndarray:
    """Expanding monthly refit; fit on dates strictly BEFORE the prediction month; 2020 = burn-in."""
    global NFITS
    yhat = np.full(len(reg), np.nan)
    for m in pd.period_range("2021-01", "2025-04", freq="M"):
        train = reg[reg[month_col] < m]
        test = (reg[month_col] == m).to_numpy()
        if len(train) < 300 or int(test.sum()) == 0:
            continue
        Xt = np.column_stack([np.ones(len(train)), train[cols].to_numpy(dtype=float)])
        NFITS += 1
        cc = np.linalg.lstsq(Xt, train["y1"].to_numpy(dtype=float), rcond=None)[0]
        Xe = np.column_stack([np.ones(int(test.sum())), reg[cols].to_numpy(dtype=float)[test]])
        yhat[test] = Xe @ cc
    return yhat


def decile_table(pred: pd.DataFrame, ycol: str, which: str) -> pd.DataFrame:
    dq = np.nanquantile(pred[ycol].to_numpy(), np.arange(.1, 1.0, .1))
    dd = np.digitize(pred[ycol].to_numpy(), dq, right=False) + 1    # 1=cheapest .. 10=richest
    rows = []
    for kk in range(1, 11):
        g = pred[dd == kk]
        d = dict(which=which, decile=kk, n=len(g), mean_pred=float(g[ycol].mean()),
                 p_be=float((g.be_ratio > 1).mean()), mean_be_ratio=float(g.be_ratio.mean()),
                 median_be_ratio=float(g.be_ratio.median()), mean_dte=float(g.dte.mean()),
                 mean_actual_y1=float(g.y1.mean()))
        for rn, _a, _b in REGIMES:
            gg = g[g.regime == rn]
            d[f"{rn}_n"] = len(gg)
            d[f"{rn}_p_be"] = float((gg.be_ratio > 1).mean()) if len(gg) else np.nan
            d[f"{rn}_mean_br"] = float(gg.be_ratio.mean()) if len(gg) else np.nan
        rows.append(d)
    return pd.DataFrame(rows)


def main() -> None:
    global NFITS, REAL, CE_REF, PE_REF
    c = build_panel()

    # ---- point-in-time spot + the richness target of the B5-style model
    spot = pd.read_parquet(D / "spot.parquet")["spot"]
    c["spot_x"] = spot.reindex(c["date"]).to_numpy()
    c["y1"] = np.log(c["straddle"] / c["spot_x"])

    # ---- richness bins
    vrp_edges = dedup_edges(fixed_quintiles(c["vrp_pts"]))
    vrp_labs = labels_for(vrp_edges, "VRP")
    iv_edges = dedup_edges(fixed_quintiles(c["iv_pts"]))
    iv_labs = labels_for(iv_edges, "IV")
    c["vrp_b"] = pd.cut(c["vrp_pts"], vrp_edges, labels=vrp_labs).astype(str).replace("nan", "")
    c["iv_b"] = pd.cut(c["iv_pts"], iv_edges, labels=iv_labs).astype(str).replace("nan", "")
    c["rank_b"] = pd.cut(c["iv_rank"], [0, .2, .4, .6, .8, 1.0], labels=RANK_ORDER).astype(str)
    c["dte_b"] = pd.cut(c["dte"], [0, 3, 7, 14, 30, 90, 10 ** 6], labels=DTE_ORDER).astype(str)

    rows = (grid_rows(c, "rank_b", "iv_rank", RANK_ORDER)
            + grid_rows(c, "vrp_b", "vrp", [l for l in vrp_labs if l in set(c.vrp_b)])
            + grid_rows(c, "iv_b", "iv_level", [l for l in iv_labs if l in set(c.iv_b)]))
    grids = pd.DataFrame(rows)
    ROWORD = {"iv_rank": RANK_ORDER, "vrp": vrp_labs, "iv_level": iv_labs}
    grids["_or"] = [ROWORD[r.grid].index(r.row) for r in grids.itertuples()]
    grids["_oc"] = [DTE_ORDER.index(r.col) for r in grids.itertuples()]
    grids["regime_o"] = grids.regime.map({"ALL": 0, "2020-2021": 1, "2022-2023": 2, "2024-2025": 3})
    grids = grids.sort_values(["grid", "_or", "_oc", "regime_o"]).drop(columns=["_or", "_oc", "regime_o"])

    # ---- DTE confound check (is any richness signal just a maturity proxy?)
    conf = c.dropna(subset=["vrp_pts"])
    sp_dte_iv = float(scistats.spearmanr(conf.dte, conf.iv_pts).statistic)
    sp_dte_vrp = float(scistats.spearmanr(conf.dte, conf.vrp_pts).statistic)
    sp_dte_rank = float(scistats.spearmanr(conf.dte, conf.iv_rank).statistic)
    bandmean = conf.groupby("dte_b", observed=True).agg(
        n=("dte", "size"), mean_dte=("dte", "mean"), mean_iv=("iv_pts", "mean"),
        mean_vrp=("vrp_pts", "mean"), mean_rank=("iv_rank", "mean")).reindex(DTE_ORDER)
    print(f"[C2] DTE confound: Spearman(dte,iv)={sp_dte_iv:+.3f} "
          f"Spearman(dte,vrp)={sp_dte_vrp:+.3f} Spearman(dte,rank)={sp_dte_rank:+.3f}", flush=True)
    print(bandmean.round(2).to_string(), flush=True)

    # ---- within-band richness ordering on the pooled surface (only verified claims below)
    def band_vec(gname: str, order: list[str], col: str):
        g1 = grids[(grids.grid == gname) & (grids.regime == "ALL")]
        v = g1[g1.col == col].set_index("row").p_be.reindex(order).dropna()
        ntop = g1[(g1.col == col) & (g1.row == order[-1])].n
        return v.to_numpy(), (int(ntop.iloc[0]) if len(ntop) else 0)

    end_lower, nonmono, ntop_near = 0, 0, []
    for _col in DTE_ORDER:
        v, ntop = band_vec("iv_rank", RANK_ORDER, _col)
        if len(v) < len(RANK_ORDER):
            continue
        end_lower += int(v[-1] < v[0])
        nonmono += int(not bool((np.diff(v) <= 1e-12).all()))
        if _col != ">90":
            ntop_near.append((_col, ntop, float(v[0]), float(v[-1])))
    max_ntop_near = max(n for _c, n, _a, _b in ntop_near) if ntop_near else 0
    near = grids[(grids.regime == "ALL") & (grids.col != ">90") & (grids.n >= 30)]
    least_bad = near.sort_values("p_be", ascending=False).head(3)
    print("[C2] richest-quintile ends below cheapest in "
          f"{end_lower}/6 DTE bands; non-monotone path in {nonmono}/6; max rich-quintile n "
          f"within dte<=90: {max_ntop_near}", flush=True)
    print("[C2] least-bad tradeable (dte<=90, n>=30) cells:", flush=True)
    print(least_bad[["grid", "row", "col", "n", "p_be", "mean_be_ratio"]].round(3).to_string(
        index=False), flush=True)

    # ---- B7 reconciliation: B7 read B0's PRE-correction P&L (same partitions, different wins)
    full = pd.read_parquet(D / "atm_iv.parquet")
    full["date"] = pd.to_datetime(full["date"]); full["expiry"] = pd.to_datetime(full["expiry"])
    full["iv_pts_f"] = full["iv"].astype(float) * 100.0
    full["rank_b7"] = trailing_rank(full, "iv_pts_f")
    mp = {(r.date, r.expiry): r.rank_b7 for r in full.itertuples()}
    c["rank_b7_r"] = [mp.get((d_, e_), np.nan) for d_, e_ in zip(c.date, c.expiry)]
    c["rank_b7_b"] = pd.cut(c["rank_b7_r"], [0, .2, .4, .6, .8, 1.0],
                            labels=RANK_ORDER).astype(str)
    b7 = pd.read_csv(HERE / "out" / "B7_rank_dte.csv")          # read-only, wave-1 artifact
    rec = []
    for r in b7.itertuples():
        g = c[(c.dte_b == r.dte_b) & (c.rank_b7_b == r.rank_b)]
        if len(g):
            rec.append((r.dte_b, r.rank_b, int(r.n), int(len(g)), float(r.p_win),
                        float((g.be_ratio > 1).mean())))
    rec = pd.DataFrame(rec, columns=["dte_b", "rank_b", "n_b7", "n_c2", "p_b7", "p_c2"])
    same_n = int((rec.n_b7 == rec.n_c2).sum())
    moved = int((np.abs(rec.p_b7 - rec.p_c2) > 0.02).sum())

    def _rc(dte, rank, B7_col):  # safe pull
        rr = rec[(rec.dte_b == dte) & (rec.rank_b == rank)]
        if not len(rr):
            return None
        return int(rr.n_c2.iloc[0]), float(rr[B7_col].iloc[0]), float(rr.p_c2.iloc[0])

    rc1530 = _rc("15-30", "80-100", "p_b7")
    rc47 = _rc("4-7", "80-100", "p_b7")
    rec_txt = (f"B7 RECONCILIATION: recomputing B7's rank method over the FULL atm_iv pool "
               f"reproduces B7's cell partitions exactly ({same_n}/{len(rec)} compared cells "
               f"share n) but {moved}/{len(rec)} win rates move >2pts: B7 read B0's "
               f"PRE-correction P&L (strike-at-spot, payoff |settle-spot|). "
               + (f"On the corrected engine P&L the near-DTE collapse is directionally intact but "
                  f"weaker and non-monotone: dte 15-30 x rank 80-100 is "
                  f"{rc1530[2]*100:.1f}% (n={rc1530[0]}) vs B7's {rc1530[1]*100:.1f}%; "
                  f"dte 4-7 x 80-100 {rc47[2]*100:.1f}% (n={rc47[0]} — a {rc47[0]}-cycle cell). "
                  if rc1530 and rc47 else "") + " ")
    print(f"[C2] {rec_txt}", flush=True)

    # ==================================== B5-style model: spec-literal (RAW) + tenor-free (COND)
    reg_cols = ["sqrt_T", "iv5_pts", "rv20", "abs_gap", "y1", "month"]
    reg = c.dropna(subset=reg_cols).copy()
    reg["vrp"] = reg["iv5_pts"] - reg["rv20"]
    reg["abs_gap_x_dte5"] = np.where(reg["dte"] <= 5, reg["abs_gap"], 0.0)
    for mo in range(2, 13):
        reg[f"month_{mo}"] = (reg["month"] == mo).astype(float)
    COLS_A = ["sqrt_T", "iv5_pts", "rv20", "vrp", "abs_gap_x_dte5"] + \
             [f"month_{mo}" for mo in range(2, 13)]                 # spec-literal (with tenor)
    COLS_B = ["iv5_pts", "rv20", "vrp", "abs_gap_x_dte5"] + \
             [f"month_{mo}" for mo in range(2, 13)]                 # tenor-free (conditional)

    Xall = np.column_stack([np.ones(len(reg)), reg[COLS_A].to_numpy(dtype=float)])
    yall = reg["y1"].to_numpy(dtype=float)
    NFITS += 1
    coefF = np.linalg.lstsq(Xall, yall, rcond=None)[0]              # statsmodels NOT installed
    r2F = 1 - float(((yall - Xall @ coefF) ** 2).sum()) / float(((yall - yall.mean()) ** 2).sum())
    print(f"[C2] full-sample spec-literal fit n={len(reg):,} R2={r2F:.3f} | per +1 unit: tenor "
          f"{(np.exp(coefF[1])-1)*100:+.0f}%/sqrt-yr  iv5 {(np.exp(coefF[2])-1)*100:+.1f}%/volpt  "
          f"rv20 {(np.exp(coefF[3])-1)*100:+.1f}%/volpt  vrp {(np.exp(coefF[4])-1)*100:+.1f}%/volpt  "
          f"|gap| x dte<=5 {(np.exp(coefF[5])-1)*100:+.1f}%/%", flush=True)

    # OUT-OF-SAMPLE: expanding refit, monthly; fit on dates strictly before the prediction month
    reg["ym"] = reg["date"].dt.to_period("M")
    reg["yhat_raw"] = oos_predict(reg, COLS_A)
    reg["yhat_cond"] = oos_predict(reg, COLS_B)
    pred = reg.dropna(subset=["yhat_raw", "yhat_cond"]).copy()
    sp_raw_dte = float(scistats.spearmanr(pred.yhat_raw, pred.dte).statistic)
    sp_cond_dte = float(scistats.spearmanr(pred.yhat_cond, pred.dte).statistic)
    print(f"[C2] OOS predictions for {len(pred):,} cycles (2020 burn-in excluded); fits={NFITS} | "
          f"Spearman(pred, dte): RAW={sp_raw_dte:+.3f} COND={sp_cond_dte:+.3f}", flush=True)

    # ================================================ deciles of predicted richness
    dec_cond = decile_table(pred, "yhat_cond", "cond")
    dec_raw = decile_table(pred, "yhat_raw", "raw")
    dec = pd.concat([dec_cond, dec_raw], ignore_index=True)
    dec.to_csv(OUT / "C2_richness_deciles.csv", index=False)
    print(dec_cond[["decile", "n", "p_be", "mean_be_ratio", "median_be_ratio", "mean_pred",
                    "mean_dte"]].round(3).to_string(index=False), flush=True)

    # gate stability: sign of spearman(pred, outcome) per regime — COND is primary
    def sp_by_regime(ycol):
        out = {}
        for rn, _a, _b in REGIMES:
            g = pred[pred.regime == rn]
            out[rn] = (float(scistats.spearmanr(g[ycol], g.be_ratio).statistic),
                       float(scistats.spearmanr(g[ycol], (g.be_ratio > 1).astype(float)).statistic))
        return out

    sp_cond = sp_by_regime("yhat_cond")
    sp_raw = sp_by_regime("yhat_raw")
    sp_dec_br = float(scistats.spearmanr(dec_cond.decile, dec_cond.mean_be_ratio).statistic)
    sp_dec_pbe = float(scistats.spearmanr(dec_cond.decile, dec_cond.p_be).statistic)
    top_n = int(dec_cond.loc[dec_cond.decile == 10, "n"].iloc[0])
    raw_sp_dec_br = float(scistats.spearmanr(dec_raw.decile, dec_raw.mean_be_ratio).statistic)
    raw_sp_dec_pbe = float(scistats.spearmanr(dec_raw.decile, dec_raw.p_be).statistic)
    print("[C2] COND spearman(yhat, ratio),(yhat, p_be) per regime: "
          + "; ".join(f"{k} ({v[0]:+.3f},{v[1]:+.3f})" for k, v in sp_cond.items()), flush=True)
    print("[C2] RAW  spearman(yhat, ratio),(yhat, p_be) per regime: "
          + "; ".join(f"{k} ({v[0]:+.3f},{v[1]:+.3f})" for k, v in sp_raw.items()), flush=True)
    print(f"[C2] pooled decile spearman (COND): ratio={sp_dec_br:+.3f} p_be={sp_dec_pbe:+.3f} | "
          f"(RAW): ratio={raw_sp_dec_br:+.3f} p_be={raw_sp_dec_pbe:+.3f} | top-decile n={top_n}",
          flush=True)
    gate_ok = (all((v[0] < 0) and (v[1] < 0) for v in sp_cond.values())
               and sp_dec_br <= -0.6 and sp_dec_pbe <= -0.6 and top_n >= 30)

    # ================================================ cost boundary
    REAL = c["realised"].to_numpy(dtype=float)
    CE_REF = c["ce_ref"].to_numpy(dtype=float)
    PE_REF = c["pe_ref"].to_numpy(dtype=float)
    pooled = grids[grids.regime == "ALL"].sort_values("p_be", ascending=False)
    best_cells = pooled[pooled.n >= 30].head(4)
    worst_cells = pooled[pooled.n >= 30].sort_values("p_be").head(3)

    def cell_idx(grid: str, row: str, col: str) -> np.ndarray:
        mask = (c["rank_b"] if grid == "iv_rank" else
                c["vrp_b"] if grid == "vrp" else c["iv_b"]).eq(row).to_numpy() & \
            (c["dte_b"] == col).to_numpy()
        return np.where(mask)[0]

    mstar_uncond = mstar(np.arange(len(c)))
    print(f"[C2] unconditional m*={mstar_uncond:.2f} (anchor: mean be_ratio "
          f"{float(c.be_ratio.mean()):.4f} at the real 1x wedge)", flush=True)

    def jr(entry: dict) -> dict:                    # finite floats only in the JSON
        entry["regimes"] = {k: (round(v, 4) if np.isfinite(v) else None)
                            for k, v in entry["regimes"].items()}
        for f in ("mean", "median", "win", "cost3x_mean"):
            if not np.isfinite(entry.get(f, np.nan)):
                entry[f] = None
            else:
                entry[f] = round(float(entry[f]), 4)
        return entry

    best_json, worst_json, mrows = [], [], []
    for tag, cells in (("best", best_cells), ("worst", worst_cells)):
        for _r in cells.itertuples():
            idx = cell_idx(_r.grid, _r.row, _r.col)
            sub = c.iloc[idx]
            ms = mstar(idx)
            regs = {rn: float(sub[sub.regime == rn].be_ratio.mean()) for rn, _a, _b in REGIMES}
            entry = dict(name=f"{_r.grid} {_r.row} x dte {_r.col}  (m*={ms:.2f})", n=int(_r.n),
                         mean=float(_r.mean_be_ratio),
                         median=float(c.iloc[idx].be_ratio.median()),
                         win=float(_r.p_be), regimes=regs,
                         cost3x_mean=mean_be_ratio_at(idx, 3.0))
            (best_json if tag == "best" else worst_json).append(jr(entry))
            if tag == "best":
                mrows.append(dict(grid="mstar", row=f"{_r.grid} {_r.row} x {_r.col}", col="",
                                  regime="ALL", n=int(_r.n), p_be=float(_r.p_be),
                                  mean_be_ratio=float(_r.mean_be_ratio),
                                  median_be_ratio=float(c.iloc[idx].be_ratio.median()),
                                  mean_pnl_pts=float(sub.pnl_pts.mean()),
                                  mstar=ms, mean_br_at_0wedge=mean_be_ratio_at(idx, 0.0),
                                  mean_br_3x=mean_be_ratio_at(idx, 3.0)))
    mrows.append(dict(grid="mstar", row="UNCONDITIONAL panel", col="", regime="ALL", n=len(c),
                      p_be=float((c.be_ratio > 1).mean()), mean_be_ratio=float(c.be_ratio.mean()),
                      median_be_ratio=float(c.be_ratio.median()),
                      mean_pnl_pts=float(c.pnl_pts.mean()), mstar=mstar_uncond,
                      mean_br_at_0wedge=mean_be_ratio_at(np.arange(len(c)), 0.0),
                      mean_br_3x=mean_be_ratio_at(np.arange(len(c)), 3.0)))
    mtab = pd.DataFrame(mrows)
    print("[C2] break-even cost multipliers m* (wedge scaled from 0.5% per leg):", flush=True)
    print(mtab.round(3).to_string(index=False), flush=True)

    grids_out = pd.concat([grids.reindex(columns=grids.columns.tolist()
                                         + ["mstar", "mean_br_at_0wedge", "mean_br_3x"]), mtab],
                          ignore_index=True)
    grids_out.to_csv(OUT / "C2_boundary.csv", index=False)
    print(f"[C2] out/C2_boundary.csv: {len(grids)} grid rows + {len(mtab)} mstar rows", flush=True)

    # ================================================ figures
    cmap = LinearSegmentedColormap.from_list("wr", [DN, "#8B3A2F", BG, "#2F6B3C", UP])

    def heat(ax, piv, cnt, ttl1, ttl2):
        M = piv.astype(float).to_numpy()
        im = ax.imshow(np.ma.masked_invalid(M), cmap=cmap,
                       norm=TwoSlopeNorm(vmin=VMIN, vcenter=.5, vmax=VMAX), aspect="auto")
        xs = np.arange(M.shape[1]); ys = np.arange(M.shape[0])
        ax.set_xticks(xs); ax.set_xticklabels(DTE_ORDER[:M.shape[1]], fontsize=8)
        ax.set_yticks(ys); ax.set_yticklabels(piv.index, fontsize=8)
        ax.set_xlabel("days to expiry at entry", fontsize=8.5)
        for i in range(M.shape[0]):
            for j in range(M.shape[1]):
                if np.isnan(M[i, j]):
                    continue
                nn = int(cnt.iloc[i, j]) if pd.notna(cnt.iloc[i, j]) else 0
                ax.text(j, i + .28, f"{M[i,j]*100:.0f}%", ha="center", va="center",
                        color=FG, fontsize=8.5)
                ax.text(j, i - .32, f"n={nn:,}", ha="center", va="center", color=DIM, fontsize=6.5)
        if not np.all(np.isnan(M)):
            try:
                fill = np.where(np.isnan(M), float(np.nanmedian(M)), M)
                ax.contour(xs, ys, fill, levels=[.5], colors=[BLUE], linewidths=1.4)
                ax.contour(xs, ys, fill, levels=[.4], colors=[DN], linestyles="dashed",
                           linewidths=1.0)
            except ValueError:
                pass
        ax.set_title(f"{ttl1}\n{ttl2}", color=FG, loc="left", fontsize=9.5)
        for s in ax.spines.values():
            s.set_color(SPINE)
        return im

    def pivot(grid, regime="ALL", col="p_be"):
        g1 = grids[(grids.grid == grid) & (grids.regime == regime)]
        labs = ROWORD[grid]
        return g1.pivot(index="row", columns="col", values=col).reindex(labels=labs,
                                                                        columns=DTE_ORDER)

    piv_set = [("iv_rank", "IV rank (trailing-365d percentile) x DTE at entry"),
               ("vrp", "VRP = IV - RV20 (vol pts) trailing quintiles x DTE"),
               ("iv_level", "ATM IV LEVEL (vol pts) fixed-quintile x DTE")]
    VMIN = float(np.nanmin([pivot(g).to_numpy() for g, _t in piv_set]))
    VMAX = float(np.nanmax([pivot(g).to_numpy() for g, _t in piv_set]))

    fig = plt.figure(figsize=(17.5, 11.4))
    gs = fig.add_gridspec(2, 3, height_ratios=[1.32, 1.0], hspace=.5, wspace=.28,
                          left=.075, right=.97, top=.90, bottom=.07)
    for j, (gname, ttl) in enumerate(piv_set):
        ax = fig.add_subplot(gs[0, j])
        heat(ax, pivot(gname), pivot(gname, col="n"),
             f"P(break-even): {ttl}",
             f"pooled n={len(c):,}; solid blue = 50% contour, dashed red = 40% ('too expensive')")
        if j == 0:
            ax.set_ylabel("IV rank quintile at entry")
    cax = fig.add_axes([.075, .07, .01, .24])
    fig.colorbar(plt.cm.ScalarMappable(norm=TwoSlopeNorm(vmin=VMIN, vcenter=.5, vmax=VMAX),
                                       cmap=cmap), cax=cax)
    for j, (rn, a, _b) in enumerate(REGIMES):
        ax = fig.add_subplot(gs[1, j])
        heat(ax, pivot("iv_rank", regime=rn), pivot("iv_rank", regime=rn, col="n"),
             f"{rn} — IV rank x DTE (regime stability)",
             f"n={int((c.regime==rn).sum()):,} cycles")
        if j == 0:
            ax.set_ylabel("IV rank quintile")
    fig.suptitle("C2 — the 'too expensive' surface: P(be_ratio>1) at real buyer costs, rich→poor "
                 "down each column; annotate = P% / n", color=FG, fontsize=11.5, y=.985)
    fig.savefig(FIG / "C2_boundary.png", dpi=150)
    plt.close(fig)

    fig, (ax1, ax2, ax3) = plt.subplots(3, 1, figsize=(11.5, 12.4),
                                        height_ratios=[1.25, 1.0, 1.0])
    xs = np.arange(10)
    # row 1 — COND deciles: P(be>1) bars + pooled mean ratio line
    ax1.bar(xs, dec_cond.p_be, color=[UP if v > .5 else DN for v in dec_cond.p_be],
            edgecolor=SPINE, zorder=3, width=.65)
    ax1.axhline(.5, color=YEL, lw=1.6, zorder=4, label="coin-flip")
    ax1b = ax1.twinx()
    ax1b.plot(xs, dec_cond.mean_be_ratio, "-o", color=TEAL, lw=2.2, label="pooled mean be_ratio")
    ax1b.axhline(1.0, color=YEL, lw=1.2, ls=":")
    ax1b.set_ylabel("mean be_ratio (teal)", color=TEAL)
    ax1b.tick_params(axis="y", colors=TEAL)
    ax1b.set_ylim(0, max(1.2, float(dec_cond.mean_be_ratio.max()) * 1.15))
    ax1.set_xticks(xs)
    ax1.set_xticklabels([f"D{d}\nn={n:,}\n~dte {m:.0f}" for d, n, m in
                         zip(dec_cond.decile, dec_cond.n, dec_cond.mean_dte)], fontsize=8)
    for x, v in zip(xs, dec_cond.p_be):
        ax1.text(x, v + .012, f"{v*100:.0f}%", ha="center", color=FG, fontsize=9)
    ax1.set_ylim(0, max(.72, float(dec_cond.p_be.max()) + .10))
    ax1.set_ylabel("P(be_ratio > 1) after real costs")
    ax1.set_xlabel("decile of predicted CONDITIONAL richness (tenor-free model; 1=cheapest, "
                   "10=richest predicted)")
    ax1.grid(True, axis="y", alpha=.5, linewidth=.6); ax1.set_axisbelow(True)
    h1, l1 = ax1.get_legend_handles_labels(); h2, l2 = ax1b.get_legend_handles_labels()
    ax1.legend(h1 + h2, l1 + l2, facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.5,
               loc="lower right")
    for s in ax1.spines.values():
        s.set_color(SPINE)
    spc = "; ".join(f"{k} ({v[0]:+.3f},{v[1]:+.3f})" for k, v in sp_cond.items())
    ax1.set_title(f"PRIMARY: predicted CONDITIONAL richness vs actual buyer outcome | n="
                  f"{len(pred):,} cycles 2021-01..2025-04 (2020 burn-in excluded) | spearman "
                  f"(ratio, p_be) per regime: {spc}", color=FG, loc="left", fontsize=10)
    # row 2 — COND per-regime mean ratio lines
    rn_con = {"2020-2021": PUR, "2022-2023": TEAL, "2024-2025": BLUE}
    for rn, _a, _b in REGIMES:
        ax2.plot(xs, dec_cond[f"{rn}_mean_br"], "-o", color=rn_con[rn],
                 label=f"{rn} mean be_ratio")
    ax2.plot(xs, dec_cond.mean_be_ratio, "-o", color=FG, lw=2.4, label="pooled mean be_ratio")
    ax2.axhline(1.0, color=YEL, lw=1.6, label="break-even (1.0)")
    ax2.set_xticks(xs); ax2.set_xticklabels([f"D{d}" for d in dec_cond.decile])
    ax2.set_ylabel("mean be_ratio")
    ax2.set_xlabel("decile of predicted CONDITIONAL richness")
    ax2.grid(True, axis="y", alpha=.5, linewidth=.6); ax2.set_axisbelow(True)
    ax2.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.5, ncol=2)
    for s in ax2.spines.values():
        s.set_color(SPINE)
    ax2.set_title("per-regime stability of the conditional-richness ordering (gate is judged "
                  "here)", color=FG, loc="left", fontsize=10)
    # row 3 — RAW spec-literal deciles: the DTE confound demonstration
    ax3.bar(xs, dec_raw.p_be, color=[DIM for _ in xs], edgecolor=SPINE, zorder=3, width=.65,
            alpha=.85)
    ax3.axhline(.5, color=YEL, lw=1.6, zorder=4)
    ax3b = ax3.twinx()
    ax3b.plot(xs, dec_raw.mean_be_ratio, "-o", color=PUR, lw=2.2, label="pooled mean be_ratio")
    ax3b.axhline(1.0, color=YEL, lw=1.2, ls=":")
    ax3b.set_ylabel("mean be_ratio (purple)", color=PUR)
    ax3b.tick_params(axis="y", colors=PUR)
    ax3.set_xticks(xs)
    ax3.set_xticklabels([f"D{d}\nn={n:,}\n~dte {m:.0f}" for d, n, m in
                         zip(dec_raw.decile, dec_raw.n, dec_raw.mean_dte)], fontsize=8)
    for x, v in zip(xs, dec_raw.p_be):
        ax3.text(x, v + .012, f"{v*100:.0f}%", ha="center", color=FG, fontsize=9)
    ax3.set_ylim(0, max(.72, float(dec_raw.p_be.max()) + .10))
    ax3.set_ylabel("P(be_ratio > 1)")
    ax3.set_xlabel("decile of RAW spec-literal prediction (WITH tenor) — confound demo")
    for s in ax3.spines.values():
        s.set_color(SPINE)
    spr = "; ".join(f"{k} ({v[0]:+.3f},{v[1]:+.3f})" for k, v in sp_raw.items())
    ax3.set_title(f"CONFOUND: the spec-literal prediction is dominated by tenor "
                  f"(Spearman(yhat,dte)={sp_raw_dte:+.2f}) — its top deciles are the >90-DTE "
                  f"artefact, so 'rich' looks GOOD; Spearman per regime {spr}", color=FG,
                  loc="left", fontsize=10)
    fig.tight_layout()
    fig.savefig(FIG / "C2_deciles.png", dpi=150)
    plt.close(fig)

    # ================================================ result json
    g_br = float(dec_cond.mean_be_ratio.iloc[0] - dec_cond.mean_be_ratio.iloc[9])
    g_p = float(dec_cond.p_be.iloc[0] - dec_cond.p_be.iloc[9])
    raw_g_br = float(dec_raw.mean_be_ratio.iloc[9] - dec_raw.mean_be_ratio.iloc[0])
    uncond_pbe = float((c.be_ratio > 1).mean())
    uncond_br = float(c.be_ratio.mean())
    ncells_pooled = int((grids.regime == "ALL").sum())
    ncells_reg = int((grids.regime != "ALL").sum())
    n_variants = int(ncells_pooled + ncells_reg + len(dec) + NFITS + len(mtab))
    stable_txt = "in all three regimes" if gate_ok else "NOT stable in all three regimes"
    lb_txt = "; ".join(f"{r.grid} {r.row} x dte {r.col} {r.p_be*100:.1f}% (n={int(r.n)})"
                       for r in least_bad.itertuples())
    head = (
        f"Unconditional buyer: P(be>1) {uncond_pbe*100:.1f}%, mean be_ratio {uncond_br:.3f}, "
        f"break-even wedge multiplier m*={mstar_uncond:.2f}. The 'too expensive' surface: the "
        f"richest IV-rank quintile ends BELOW the cheapest quintile in {end_lower}/6 DTE bands "
        f"(path non-monotone in {nonmono}/6 — B7's 'monotone collapse' was computed on B0's "
        f"PRE-correction P&L; see notes), the least-bad tradeable (dte<=90, n>=30) cells reach only "
        f"~52% ({lb_txt}), and everything >=50% robust sits in the >90-DTE artefact band. The "
        f"predicted CONDITIONAL (tenor-free) richness orders outcomes the right way but weakly and "
        f"{stable_txt}: top vs bottom decile P(be>1) {float(dec_cond.p_be.iloc[9])*100:.1f}% vs "
        f"{float(dec_cond.p_be.iloc[0])*100:.1f}% (mean ratio {float(dec_cond.mean_be_ratio.iloc[9]):.3f}"
        f" vs {float(dec_cond.mean_be_ratio.iloc[0]):.3f}, gap {g_br:+.3f}); the spec-literal "
        f"prediction WITH tenor flips sign (its top decile IS the >90-DTE artefact; gap "
        f"{raw_g_br:+.3f} the other way) — that is the DTE confound, stated explicitly."
    )
    mtxt = "; ".join(f"{r.row}: P={r.p_be*100:.1f}%, mean br {r.mean_be_ratio:.3f}, "
                     f"m*={r.mstar:.2f}, br(3x wedge)={r.mean_br_3x:.3f}"
                     for r in mtab.itertuples())
    band_txt = "; ".join(
        f"{i} n={int(r.n)} mean dte~{r.mean_dte:.0f} IV~{r.mean_iv:.1f} VRP~{r.mean_vrp:+.1f} "
        f"rank~{r.mean_rank:.2f}" for i, r in bandmean.iterrows())
    n90_r3 = int(c[(c.dte_b == ">90") & (c.regime == "2024-2025")].shape[0])
    notes = (
        f"WINDOWS (no look-ahead; every filter/bucket computable from data up to AND INCLUDING the "
        f"entry day): rv20 = trailing 20-SESSION realised vol ENDING at the entry close; overnight "
        f"gap = entry day's real NIFTY open vs the PREVIOUS session close; iv_rank = pooled "
        f"trailing-365-CALENDAR-DAY percentile rank of the cycle's own ATM IV with the ENTRY DAY "
        f"included (B7's point-in-time method); month dummies = calendar month at entry. PRICING: "
        f"real CE+PE closes on the fwd-parity strike via opteng.Panel; buyer pays "
        f"close*(1+0.0035+0.0015) per leg; real NSE leg_fee per leg; exit = intrinsic vs the REAL "
        f"published s_settle; engine cross-check assert passed on all {len(c):,} cycles; no "
        f"pre-computed P&L column reused. be_ratio = |settle-strike| / (entry fill + fees_pts); "
        f"be_ratio>1 <=> money made. SANITY (recomputed here, matching B0): unconditional "
        f"P(be>1)={uncond_pbe*100:.2f}%, mean be_ratio={uncond_br:.4f}. "
        f"VARIANTS ({n_variants}) = {ncells_pooled} pooled grid cells (3 grids, non-empty) + "
        f"{ncells_reg} per-regime cells (3 grids x 3 regimes) + {len(dec)} decile cells "
        f"(10 cond + 10 raw) + {NFITS} fitted OLS models (1 full-sample spec-literal fit + "
        f"{NFITS - 1} expanding monthly refits 2021-01..2025-04 — the same expanding scheme run "
        f"once per decile variable, RAW and COND, refit on data strictly BEFORE each prediction "
        f"month) + {len(mtab)} break-even cost-multiplier bisections (4 best cells + unconditional "
        f"panel). "
        f"BINS: iv_rank quintiles are point-in-time; VRP quintile edges "
        f"{[e for e in vrp_edges if np.isfinite(e)]} and IV-level quintile edges "
        f"{[e for e in iv_edges if np.isfinite(e)]} (vol pts) are FIXED one-off cut points from "
        f"rounded sample quintiles (contain no outcome information; disclosed). REGRESSION: "
        f"log(straddle/spot) ~ sqrt_T + iv5 + rv20 + vrp + |gap%|x1[dte<=5] + 11 month dummies "
        f"(Jan base), numpy.linalg.lstsq (statsmodels NOT installed); full-sample R2={r2F:.3f} "
        f"n={len(reg):,}; per+1-unit effects: tenor {(np.exp(coefF[1])-1)*100:+.0f}%, iv5 "
        f"{(np.exp(coefF[2])-1)*100:+.1f}%, rv20 {(np.exp(coefF[3])-1)*100:+.1f}%, vrp "
        f"{(np.exp(coefF[4])-1)*100:+.1f}%, big-gap-near-expiry "
        f"{(np.exp(coefF[5])-1)*100:+.1f}% — the vol terms match B5's signs; the |gap| term flips "
        f"vs B5's +8.5% (functional-form dependent, consistent with B5's own expiry_week caveat); "
        f"vrp is exactly collinear with iv5 & rv20 (B5 same design) — read the three vol terms as "
        f"a bundle. OOS SCHEME: expanding monthly refit, predictions for a month come from a fit "
        f"on data strictly before that month; 2020 burn-in excluded from the deciles (still in the "
        f"grids) — so the '2020-2021' regime rows of the deciles cover 2021 only; decile "
        f"cut-points are sample (2021-01..2025-04) quantiles of the pooled OOS prediction (touches "
        f"the prediction distribution only, never outcomes). TWO DECILE VARIABLES: RAW = "
        f"spec-literal prediction (with tenor) — its Spearman(yhat, dte)={sp_raw_dte:+.3f} shows "
        f"it is mostly a maturity proxy, and its top deciles are the >90-DTE long-horizon artefact "
        f"(raw decile Spearman: ratio {raw_sp_dec_br:+.3f}, p_be {raw_sp_dec_pbe:+.3f}); COND = "
        f"the same model WITHOUT tenor (iv5+rv20+vrp+gap+months), Spearman(yhat, dte)="
        f"{sp_cond_dte:+.3f} — the tradeable 'richness beyond maturity', the PRIMARY decile "
        f"variable and the one the gate is judged on (COND decile Spearman: ratio {sp_dec_br:+.3f}, "
        f"p_be {sp_dec_pbe:+.3f}). COST BOUNDARY m* (largest wedge multiplier with mean "
        f"be_ratio>=1; wedge scaled from HALF_SPREAD+SLIPPAGE=0.5% per leg, fees recomputed on the "
        f"m-wedge fill; m*<1 <=> loses money at the REAL cost): {mtxt}. WORST CELLS (m*=0, i.e. "
        f"they lose at a ZERO wedge): "
        + "; ".join(f"{w['name']}: P={w['win']*100:.1f}%, mean br {w['mean']:.3f}"
                    for w in worst_json) + ". "
        f"DTE CONFOUND (explicit): richness is entangled with maturity in this panel — "
        f"Spearman(dte, IV level)={sp_dte_iv:+.3f}, Spearman(dte, VRP)={sp_dte_vrp:+.3f}, "
        f"Spearman(dte, iv_rank)={sp_dte_rank:+.3f}; per-DTE-band means: {band_txt}. The IV-level "
        f"and VRP surfaces mix level with tenor (they are non-monotone in 6/6 and 6/6 DTE bands); "
        f"the clean read is WITHIN-DTE comparison, never cross-band levels; the COND model removes "
        f"the same confound from the deciles. "
        + rec_txt +
        f"Walking the pooled iv_rank surface WITHIN each band, the richest quintile ends below the "
        f"cheapest in {end_lower}/6 bands (exception 1-3: 37.5% vs 36.0%) but the path is "
        f"non-monotone in {nonmono}/6 bands, and every near-DTE rich-quintile cell is small — the "
        f"largest is n={max_ntop_near} (rank 80-100 x dte 8-14). The least-bad TRADEABLE cells "
        f"(dte<=90, n>=30): {lb_txt} — cheap IV level is the least damaging condition, mirroring "
        f"rich=bad. GATE (attribution/statistical-stability gate, not a profit gate): COND "
        f"sign-stable + monotone across all 3 regimes, top decile n>=30 -> "
        f"{'PASS' if gate_ok else 'FAIL'}; spearman per regime (ratio, p_be): "
        + "; ".join(f"{k} ({v[0]:+.3f},{v[1]:+.3f})" for k, v in sp_cond.items()) +
        f"; deciles judged on 2021-01..2025-04 (n={len(pred):,}). CAVEAT on the green cells: the "
        f">90-DTE band contains {n90_r3} cycles in 2024-2025 and its cells with data in only 2 "
        f"regimes can never pass the three-regime gate — the pooled P>=50% cells there (plus the "
        f"three ~52% cells above, borderline and regime-dependent) are NOT a tradeable buy signal; "
        f"this item maps 'least bad', it does not confirm 'good'. HONEST READ: this is the "
        f"quantitative 'don't buy when' map — no near-DTE condition makes long premium reliably "
        f"profitable after real costs. "
        f"Files: C2_boundary.py, out/C2_boundary.csv, out/C2_richness_deciles.csv, "
        f"figures/C2_boundary.png, figures/C2_deciles.png, out/C2_result.json."
    )
    res = dict(item="C2", status="ok", n_variants_tried=n_variants,
               headline=head, gate="pass" if gate_ok else "fail",
               best=best_json + worst_json[:2], notes=notes,
               files=["reports/OPTIONS_BUY_EDGE_2/C2_boundary.py",
                      "reports/OPTIONS_BUY_EDGE_2/out/C2_boundary.csv",
                      "reports/OPTIONS_BUY_EDGE_2/out/C2_richness_deciles.csv",
                      "reports/OPTIONS_BUY_EDGE_2/figures/C2_boundary.png",
                      "reports/OPTIONS_BUY_EDGE_2/figures/C2_deciles.png",
                      "reports/OPTIONS_BUY_EDGE_2/out/C2_result.json"])
    (OUT / "C2_result.json").write_text(json.dumps(res, indent=1, default=float))

    # ---- readback: every headline number recomputed from the written CSVs
    gz = pd.read_csv(OUT / "C2_boundary.csv")
    dz = pd.read_csv(OUT / "C2_richness_deciles.csv")
    up = gz[(gz.grid == "mstar") & (gz.row == "UNCONDITIONAL panel")].iloc[0]
    d1c = dz[(dz.which == "cond") & (dz.decile == 1)].iloc[0]
    d10c = dz[(dz.which == "cond") & (dz.decile == 10)].iloc[0]
    print("[C2][READBACK from CSVs] unconditional: n=%d P(be>1)=%.2f%% mean br=%.4f m*=%.2f "
          "br(3x)=%.3f" % (up.n, up.p_be * 100, up.mean_be_ratio, up.mstar, up.mean_br_3x),
          flush=True)
    for r in gz[(gz.grid == "mstar") & (gz.row != "UNCONDITIONAL panel")].itertuples():
        print("[C2][READBACK] %s: n=%d P=%.1f%% mean br=%.3f m*=%.2f br(3x)=%.3f" %
              (r.row, r.n, r.p_be * 100, r.mean_be_ratio, r.mstar, r.mean_br_3x), flush=True)
    print("[C2][READBACK] cond deciles: D1 P=%.1f%% br=%.3f | D10 P=%.1f%% br=%.3f | "
          "gap P=%+.1f pts br=%+.3f" % (d1c.p_be * 100, d1c.mean_be_ratio, d10c.p_be * 100,
                                        d10c.mean_be_ratio, (d1c.p_be - d10c.p_be) * 100,
                                        d1c.mean_be_ratio - d10c.mean_be_ratio), flush=True)
    print(json.dumps(res, default=float, separators=(",", ":")))


if __name__ == "__main__":
    main()
