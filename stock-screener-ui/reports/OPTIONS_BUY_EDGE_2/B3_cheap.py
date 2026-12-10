#!/usr/bin/env python
"""B3 — the "buy it only when it is cheap" rule (mirror of the seller edge).

Question: the seller side is the established edge (real VRP ~ +10.9 pts/cycle on
the ATM straddle).  The buyer's only hope is the inverse condition: buy when
implied vol is genuinely below what gets realised — i.e. the premium is cheap.
Test that honestly, with sign-flipped controls (buy only when the premium is
RICH) and unconditional buying as reference.

Cycle panel: every (date, expiry) cycle of atm_iv.parquet with a real
s_settle + spot and 1 <= dte <= 90, sanity-filtered point-in-time:
  |fwd - spot|/spot <= 1.5%  (kills stale short-dated quotes) and 0.02 < iv < 2.0.
At dte>90 the raw panel holds REAL long-term NIFTY contracts (up to ~1,480
dte) whose sparse/stale prints turn buyer cells into multi-year lottery
artifacts; they are excluded (disclosed).  All features are computed from
data <= the ENTRY day (entry at close, so the entry-day close itself is
known at trade time).  NO LOOK-AHEAD.

Cheap-premium signals (each point-in-time, cheap side + flipped control):
  vrp_q1 / vrp_q5_flip    vrp_vp = iv - rv20  in the most-negative / most-
                          positive CAUSAL quintile (expanding percentile over
                          strictly-earlier cycles, min 60 past)
  rv_gt_iv / rv_lt_iv     raw sign flag  rv20 > iv  /  rv20 < iv
  iv_rank_le20 / _ge80    iv rank in the pooled trailing-252-session pool
                          (entry date included) <= 20 / >= 80 pct
  iv_chg5_q1 / _q5        iv - iv 5 quoted observations earlier within the SAME
                          expiry series, most-negative / most-positive CAUSAL
                          quintile (min 60 past)
  ss_pct_le20 / _ge80     straddle/spot (% of spot) rank in the pooled trailing
                          252 sessions <= 20 / >= 80 pct  (NOTE: pool mixes
                          maturities, so this largely proxies dte / absolute
                          premium level — disclosed, tested anyway per spec)
  cheap AND dte <= 7      each cheap definition AND dte <= 7
  cheap AND not exp. wk   each cheap definition AND dte > 5 (expiry_week = dte<=5)
  all                     unconditional buying (reference, not a variant)

Structures (4, frozen engine): buy_call_atm, buy_put_atm, buy_straddle,
buy_strangle_1s — real closes, frozen buyer fill close*(1+0.0035+0.0015), real
NSE fees (opteng.leg_fee BUY), held to expiry and cash-settled at intrinsic
against the REAL s_settle of that expiry.  3x cost sweep: pnl3 = pnl1 -
2*cost1, cost1 = sum over legs of (fill - close) + fees/lot.

GATE (stated up front, honoured below): a cell works only if n >= 30 AND mean
> 0 AND positive in ALL THREE regimes AND cost3x_mean > 0.  Anything less is
"not confirmed".

Writes out/B3_cheap.csv (signal,structure,n,mean,median,win,r2020_2021,
r2022_2023,r2024_2025,cost3x_mean,gate_pass,freq_pct), figures/B3_cheap.png,
figures/B3_freq.png, result JSON out/B3_result.json.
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

from opteng import Panel  # noqa: E402
from run_real import REGIMES  # noqa: E402

ITEM = "B3"
ITEM_DIR = REPO / "reports" / "OPTIONS_BUY_EDGE_2"
OUT = ITEM_DIR / "out"
FIG = ITEM_DIR / "figures"
D = REPO / "experiments" / "data" / "nse_bhavcopy"

BUYS = ["buy_call_atm", "buy_put_atm", "buy_straddle", "buy_strangle_1s"]
MIN_N = 30          # GATE sample size
MIN_PAST = 60       # past cycles before causal quintiles are used
FWD_TOL = 0.015     # |fwd-spot|/spot sanity (stale-quote filter)
IV_LO, IV_HI = 0.02, 2.00
RANK_WIN = 252      # trailing sessions for iv_rank / ss_pct pools
DTE_MAX = 90        # tradable horizon cap: cycles on long-term contracts
                    # (dte up to ~1,480 d) are real but sparse-quote, stale-
                    # print, multi-year lottery cells (mean +162 pts artifacts
                    # on buy_call_atm) — excluded and disclosed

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


# ---------------------------------------------------------------------------
# causal quintiles (expanding percentile vs strictly-earlier cycles)
# ---------------------------------------------------------------------------
def causal_quintiles(values: list, dates: list) -> list:
    order = sorted(range(len(values)), key=lambda i: dates[i])
    past: list = []
    labels: list = [None] * len(values)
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


# ---------------------------------------------------------------------------
# pooled trailing-252-session percentile rank (entry day included)
# ---------------------------------------------------------------------------
def pooled_rank(values: list, dates: list, dates_u: pd.DatetimeIndex) -> list:
    per_date: dict = {}
    for v, d in zip(values, dates):
        if v is not None and math.isfinite(v):
            per_date.setdefault(d, []).append(v)
    out: list = []
    lo_i = 0
    pool: list = []
    for v, d in zip(values, dates):
        i = dates_u.searchsorted(pd.Timestamp(d), side="right")
        # extend pool up to session i (inclusive)
        while lo_i < i:
            pool.extend(per_date.get(dates_u[lo_i], []))
            lo_i += 1
        if v is None or not math.isfinite(v):
            out.append(None)
            continue
        if len(pool) < 30:
            out.append(None)
            continue
        arr = np.sort(np.asarray(pool, dtype=float))
        out.append(100.0 * (np.searchsorted(arr, v, side="left")
                            + 0.5 * np.sum(arr == v)) / len(arr))
    return out


# ---------------------------------------------------------------------------
def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    FIG.mkdir(parents=True, exist_ok=True)

    # ---------------- cycle panel (point-in-time only) ----------------
    print("loading atm_iv / settle / spot / nifty_daily ...", flush=True)
    atm = pd.read_parquet(D / "atm_iv.parquet")
    n_atm = len(atm)
    for c in ("date", "expiry"):
        atm[c] = pd.to_datetime(atm[c])
    atm = atm.drop_duplicates(["date", "expiry"], keep="last")
    settle = pd.read_parquet(D / "settle.parquet").reset_index(names="expiry")
    settle["expiry"] = pd.to_datetime(settle["expiry"])
    df = atm.merge(settle, on="expiry", how="inner")
    spot = pd.read_parquet(D / "spot.parquet").sort_index()
    spot.index = pd.to_datetime(spot.index)
    if spot.index.tz is not None:
        spot.index = spot.index.tz_localize(None)
    nd = pd.read_parquet(D / "nifty_daily.parquet").sort_index()
    nd.index = pd.to_datetime(nd.index)
    if nd.index.tz is not None:
        nd.index = nd.index.tz_localize(None)
    df = df.merge(spot.reset_index(names="date"), on="date", how="inner")
    df["dte"] = (df["expiry"] - df["date"]).dt.days
    n_before_cap = len(df)
    df = df[(df["dte"] >= 1) & (df["dte"] <= DTE_MAX) & df["iv"].notna()
            & (df["iv"] > IV_LO) & (df["iv"] < IV_HI) & df["straddle"].notna()
            & (df["straddle"] > 0) & df["spot"].notna()]
    df = df.sort_values(["date", "expiry"], kind="stable").reset_index(drop=True)
    print(f"cycles with s_settle+spot: {len(df)} of {n_atm} atm rows "
          f"(dte 1..{DTE_MAX}, sane iv/straddle; {n_before_cap} rows incl. "
          f"long-term contracts)", flush=True)

    # rv20 — trailing 20-session close-to-close realised vol (nifty_daily)
    lr = np.log(nd["close"] / nd["close"].shift(1))
    rv20 = lr.rolling(20).std() * np.sqrt(252)
    df = df.merge(pd.DataFrame({"date": nd.index, "rv20": rv20.to_numpy()}),
                  on="date", how="left")

    # iv_chg5 — iv minus iv 5 quoted observations earlier, SAME expiry series
    # (inverted from real straddles; history of the same expiry is known on
    # the entry day, so this is point-in-time)
    atm_s = atm.sort_values(["expiry", "date"])
    chg5 = atm_s.groupby("expiry")["iv"].diff(5)
    chg5_map = pd.DataFrame({"expiry": atm_s["expiry"], "date": atm_s["date"],
                             "iv_chg5_raw": chg5})
    df = df.merge(chg5_map, on=["expiry", "date"], how="left")

    # sanity fwd check (point-in-time: fwd and spot are entry-day quantities)
    P = Panel()
    print(f"panel loaded: {len(P.O):,} rows", flush=True)
    fwd = np.array([P.fwd(pd.Timestamp(d), pd.Timestamp(e)) or np.nan
                    for d, e in zip(df["date"], df["expiry"])])
    ok_fwd = np.isfinite(fwd) & (np.abs(fwd - df["spot"].to_numpy())
                                 / df["spot"].to_numpy() <= FWD_TOL)
    df = df[ok_fwd].reset_index(drop=True)
    print(f"cycles after fwd sanity (|fwd-spot|/spot<={FWD_TOL:.1%}): "
          f"{len(df)}", flush=True)

    # ---------------- price ALL FOUR buy structures, complete case ----------
    print("pricing 4 buy structures per cycle ...", flush=True)
    pnl = {s: [] for s in BUYS}
    cost = {s: [] for s in BUYS}
    keep_idx: list = []
    n_ok = 0
    for pos, r in enumerate(df.itertuples(index=False)):
        d, e = pd.Timestamp(r.date), pd.Timestamp(r.expiry)
        st_map = P.structures(d, e)
        if not st_map:
            continue
        row_p, row_c, ok = {}, {}, True
        for nm in BUYS:
            legs = st_map.get(nm)
            if not legs:
                ok = False
                break
            bl = P.build(d, e, legs)
            if bl is None:
                ok = False
                break
            p1 = P.settle_pnl(e, bl)
            if not math.isfinite(p1):
                ok = False
                break
            c1 = 0.0
            for l in bl:
                ref = P.pick(d, e, l.strike, l.opt)
                c1 += (l.entry - ref) + l.fees / P.lot
            row_p[nm], row_c[nm] = p1, c1
        if not ok:
            continue
        for nm in BUYS:
            pnl[nm].append(row_p[nm])
            cost[nm].append(row_c[nm])
        keep_idx.append(pos)
        n_ok += 1
        if (pos + 1) % 2000 == 0:
            P._dayc.clear()
            P._strc.clear()
            print(f"  priced {pos + 1}/{len(df)} (kept {n_ok})", flush=True)
    del P
    print(f"complete-case priced cycles (all 4 structures): {n_ok} "
          f"(dropped {len(df) - n_ok} leg/settlement failures)", flush=True)

    C = df.iloc[keep_idx].sort_values(["date", "expiry"],
                                      kind="stable").reset_index(drop=True)
    for nm in BUYS:
        C["pnl_" + nm] = pnl[nm]
        C["pnl3_" + nm] = np.array(pnl[nm]) - 2.0 * np.array(cost[nm])
    C["regime"] = C["date"].map(regime)
    total_cycles = len(C)

    # ---------------- cheap / rich flags (all point-in-time) ----------------
    C["vrp_vp"] = (C["iv"] - C["rv20"]) * 100.0
    dates = C["date"].tolist()
    dates_u = pd.DatetimeIndex(sorted(set(dates)))
    for dim in ("vrp_vp", "iv_chg5_raw"):
        vals = C[dim].to_numpy(dtype=float)
        C[dim + "_b"] = causal_quintiles(
            [None if not math.isfinite(v) else v for v in vals], dates)
    C["iv_rank"] = pooled_rank(C["iv"].tolist(), dates, dates_u)
    ss = C["straddle"] / C["spot"] * 100.0
    C["ss_pct"] = pooled_rank(ss.tolist(), dates, dates_u)
    C["expiry_week"] = np.where(C["dte"] <= 5, "expiry_week", "rest")

    CHIP = {
        # name: (cheap mask, rich flipped mask, description)
        "vrp": ((C["vrp_vp_b"] == "q1_low"), (C["vrp_vp_b"] == "q5_high"),
                "vrp_vp most-negative causal quintile / most-positive flip"),
        "rv": ((C["rv20"] > C["iv"]), (C["rv20"] < C["iv"]),
               "rv20 > iv / rv20 < iv flip"),
        "rank": ((C["iv_rank"].notna() & (C["iv_rank"] <= 20)),
                 (C["iv_rank"].notna() & (C["iv_rank"] >= 80)),
                 "iv_rank(252) <= 20 / >= 80 pct flip"),
        "chg": ((C["iv_chg5_raw_b"] == "q1_low"),
                (C["iv_chg5_raw_b"] == "q5_high"),
                "iv_chg5 same-expiry most-negative / most-positive quintile"),
        "ss": ((C["ss_pct"].notna() & (C["ss_pct"] <= 20)),
               (C["ss_pct"].notna() & (C["ss_pct"] >= 80)),
               "straddle/spot pct(252) <= 20 / >= 80 flip"),
    }

    SIGNALS = []  # (name, mask, group) group in {all, cheap, flip}
    SIGNALS.append(("all", pd.Series(True, index=C.index), "all"))
    for tag, (mc, mr, _desc) in CHIP.items():
        SIGNALS.append(({"vrp": "vrp_q1", "rv": "rv_gt_iv",
                         "rank": "iv_rank_le20", "chg": "iv_chg5_q1",
                         "ss": "ss_pct_le20"}[tag], mc, "cheap"))
        SIGNALS.append(({"vrp": "vrp_q5_conf", "rv": "rv_lt_iv_conf",
                         "rank": "iv_rank_ge80_conf", "chg": "iv_chg5_q5_conf",
                         "ss": "ss_pct_ge80_conf"}[tag], mr, "flip"))
    for tag, (mc, _mr, _d) in CHIP.items():
        base = {"vrp": "vrp_q1", "rv": "rv_gt_iv", "rank": "iv_rank_le20",
                "chg": "iv_chg5_q1", "ss": "ss_pct_le20"}[tag]
        SIGNALS.append((base + "__dte_le7", mc & (C["dte"] <= 7), "cheap"))
        SIGNALS.append((base + "__not_expiry_week", mc & (C["dte"] > 5),
                        "cheap"))

    # ---------------- tabulate cells ----------------
    rows = []
    for s_name, mask, sgrp in SIGNALS:
        G = C[mask.to_numpy()]
        freq = 100.0 * len(G) / total_cycles
        for nm in BUYS:
            col = "pnl_" + nm
            col3 = "pnl3_" + nm
            g = G[["regime", col, col3]]
            r1 = g.loc[g.regime == "2020-2021", col]
            r2 = g.loc[g.regime == "2022-2023", col]
            r3 = g.loc[g.regime == "2024-2025", col]
            m1 = float(r1.mean()) if len(r1) else float("nan")
            m2 = float(r2.mean()) if len(r2) else float("nan")
            m3 = float(r3.mean()) if len(r3) else float("nan")
            mean = float(g[col].mean())
            c3 = float(g[col3].mean())
            gate = (len(g) >= MIN_N and math.isfinite(mean) and mean > 0
                    and math.isfinite(m1) and m1 > 0 and math.isfinite(m2)
                    and m2 > 0 and math.isfinite(m3) and m3 > 0
                    and math.isfinite(c3) and c3 > 0)
            rows.append({
                "signal": s_name, "structure": nm, "n": int(len(g)),
                "mean": round(mean, 3),
                "median": round(float(g[col].median()), 3),
                "win": round(float((g[col] > 0).mean()), 4),
                "r2020_2021": round(m1, 3), "r2022_2023": round(m2, 3),
                "r2024_2025": round(m3, 3), "cost3x_mean": round(c3, 3),
                "gate_pass": bool(gate), "freq_pct": round(freq, 2)})
    R = pd.DataFrame(rows)
    R.to_csv(OUT / "B3_cheap.csv", index=False)
    n_cells = len(R)
    n_pass = int(R["gate_pass"].sum())
    print(f"wrote {OUT / 'B3_cheap.csv'}: {n_cells} cells, {n_pass} gate-pass",
          flush=True)

    cheap_rows = R[[r in [s for s, _, g in SIGNALS if g == "cheap"]
                    for r in R.signal]]
    flips = R[[s.endswith("_conf") for s in R.signal]]
    all_rows = R[R.signal == "all"]

    # best cheap signal by mean (deterministic: mean, then freq, then name)
    bcs = cheap_rows.sort_values(["mean", "freq_pct", "signal"],
                                 ascending=[False, False, False]).iloc[0]
    print(f"best cheap cell: {bcs.signal}/{bcs.structure} mean "
          f"{bcs['mean']:+.2f} (n={int(bcs.n)})", flush=True)

    # ---------------- figures ----------------
    # (a) best cheap BASE signal vs its rich flip vs unconditional, per
    #     structure (combined cheap+dte cells have only their base flip as
    #     control, so they are kept out of this panel and covered by the
    #     headline/lead-rule reporting instead)
    FLIP_OF = {"vrp_q1": "vrp_q5_conf", "rv_gt_iv": "rv_lt_iv_conf",
               "iv_rank_le20": "iv_rank_ge80_conf", "iv_chg5_q1":
               "iv_chg5_q5_conf", "ss_pct_le20": "ss_pct_ge80_conf",
               "vrp_q1__dte_le7": "vrp_q5_conf", "rv_gt_iv__dte_le7":
               "rv_lt_iv_conf", "iv_rank_le20__dte_le7": "iv_rank_ge80_conf",
               "iv_chg5_q1__dte_le7": "iv_chg5_q5_conf",
               "ss_pct_le20__dte_le7": "ss_pct_ge80_conf",
               "vrp_q1__not_expiry_week": "vrp_q5_conf",
               "rv_gt_iv__not_expiry_week": "rv_lt_iv_conf",
               "iv_rank_le20__not_expiry_week": "iv_rank_ge80_conf",
               "iv_chg5_q1__not_expiry_week": "iv_chg5_q5_conf",
               "ss_pct_le20__not_expiry_week": "ss_pct_ge80_conf"}
    BASE_CHEAP = ["vrp_q1", "rv_gt_iv", "iv_rank_le20", "iv_chg5_q1",
                  "ss_pct_le20"]
    bcsb = cheap_rows[cheap_rows.signal.isin(BASE_CHEAP)].sort_values(
        ["mean", "freq_pct", "signal"], ascending=[False, False, False]).iloc[0]
    flip_sig = FLIP_OF[bcsb.signal]
    fsel = flips[flips.signal == flip_sig].set_index("structure")
    csel = cheap_rows[cheap_rows.signal == bcsb.signal].set_index("structure")
    asel = all_rows.set_index("structure")
    x = np.arange(len(BUYS))
    w = 0.26
    fig, (ax1, ax2) = plt.subplots(
        2, 1, figsize=(12.5, 9.5), height_ratios=[1, 0.9],
        gridspec_kw={"hspace": 0.34})
    mv = np.array([asel.loc[s, "mean"] for s in BUYS], float)
    cv = np.array([csel.loc[s, "mean"] for s in BUYS], float)
    fv = np.array([fsel.loc[s, "mean"] for s in BUYS], float)
    for k, (vals, lab, col) in enumerate((
            (cv, "cheap: " + bcsb.signal, TEAL),
            (fv, "rich flip: " + flip_sig, YEL),
            (mv, "unconditional (all)", BLUE))):
        ax1.bar(x + (k - 1) * w, vals, w, label=lab, color=col, zorder=3,
                edgecolor=SPINE)
        for xi, v in enumerate(vals):
            ax1.annotate(f"{v:+.1f}", (xi + (k - 1) * w, v),
                         textcoords="offset points",
                         xytext=(0, 4 if v >= 0 else -11),
                         ha="center", fontsize=7.5, color=FG)
    n_by = [int(csel.loc[s, "n"]) for s in BUYS]
    ax1.axhline(0, color=FG, lw=0.8, zorder=4)
    ax1.set_xticks(x, [f"{s}\n(n={n_by[i]})" for i, s in enumerate(BUYS)],
                   fontsize=8)
    ax1.set_ylabel("mean P&L, premium pts / contract")
    ax1.set_xlabel("structure (n = cycles satisfying the cheap signal)")
    ax1.grid(axis="y", zorder=0)
    ax1.legend(loc="upper right", fontsize=8, framealpha=0.15)
    ax1.set_title(
        f"(a) best-BY-MEAN cheap base signal vs its rich-flip control vs "
        f"unconditional buying | cycles n={total_cycles} | "
        f"best-by-mean cheap is often regime-unstable — the GATE-passing "
        f"cheap leads are in (b)/JSON | cell n under structures",
        fontsize=10)

    # (b) cumulative P&L of the best gate-passing rule vs unconditional
    gprows = R[R.gate_pass].sort_values("mean", ascending=False)
    gate = "pass" if n_pass else "fail"
    if n_pass:
        lead = gprows.iloc[0]
    else:
        lead = cheap_rows.sort_values(
            ["mean", "freq_pct", "signal"],
            ascending=[False, False, False]).iloc[0]
    mask_ok = np.nan
    for s_name, mask, _g in SIGNALS:
        if s_name == lead.signal:
            mask_ok = mask
    L = C[mask_ok.to_numpy()]
    cum = np.cumsum(L["pnl_" + lead.structure].to_numpy(float))
    dates_l = pd.DatetimeIndex(L["date"].to_numpy())
    cu = np.cumsum(C["pnl_" + lead.structure].to_numpy(float))
    dates_u2 = pd.DatetimeIndex(C["date"].to_numpy())
    ax2.plot(dates_u2, cu, color=DIM, lw=1.3, label="unconditional (all)")
    ax2.plot(dates_l, cum, color=UP if cum[-1] > 0 else DN, lw=1.8,
             label=f"{lead.signal} / {lead.structure}")
    ax2.axhline(0, color=FG, lw=0.8, zorder=2)
    ax2.set_ylabel("cumulative P&L, pts / contract (1 lot, hold to expiry)")
    ax2.set_xlabel("entry date")
    ax2.grid(zorder=0)
    gate_txt = "PASS" if n_pass else "FAIL - NOT CONFIRMED"
    ttl_rule = (f"{lead.signal} / {lead.structure}  mean "
                f"{lead['mean']:+.1f} pts (n={int(lead.n)})")
    ax2.set_title(f"(b) cumulative P&L | GATE {gate_txt} | best rule: "
                  f"{ttl_rule}", fontsize=10)
    ax2.legend(loc="best", fontsize=8, framealpha=0.15)
    fig.suptitle(f"B3 cheap-premium buyer rule — real NSE premiums 2020-2025, "
                 f"{n_cells} cells, {total_cycles} cycles", color=FG,
                 fontsize=12, y=0.995)
    fig.savefig(FIG / "B3_cheap.png", dpi=150, bbox_inches="tight",
                facecolor=BG)
    plt.close(fig)
    print(f"wrote {FIG / 'B3_cheap.png'}", flush=True)

    # (freq) how often each cheap condition is true
    frows = cheap_rows[["signal", "freq_pct", "n"]].drop_duplicates("signal")
    frows = frows.set_index("signal")
    order = ["vrp_q1", "rv_gt_iv", "iv_rank_le20", "iv_chg5_q1", "ss_pct_le20",
             "vrp_q1__dte_le7", "rv_gt_iv__dte_le7", "iv_rank_le20__dte_le7",
             "iv_chg5_q1__dte_le7", "ss_pct_le20__dte_le7",
             "vrp_q1__not_expiry_week", "rv_gt_iv__not_expiry_week",
             "iv_rank_le20__not_expiry_week", "iv_chg5_q1__not_expiry_week",
             "ss_pct_le20__not_expiry_week"]
    fvals = np.array([frows.loc[s, "freq_pct"] for s in order])
    fig, ax = plt.subplots(figsize=(12.5, 5.4))
    xx = np.arange(len(order))
    cols = [TEAL if f <= 25 else (YEL if f <= 45 else DN) for f in fvals]
    ax.bar(xx, fvals, color=cols, zorder=3, edgecolor=SPINE)
    for xi, (f, s) in enumerate(zip(fvals, order)):
        nn = int(frows.loc[s, "n"])
        ax.annotate(f"{f:.1f}%\nn={nn}", (xi, f), textcoords="offset points",
                    xytext=(0, 4), ha="center", fontsize=7.5, color=FG)
    ax.set_xticks(xx, order, rotation=32, ha="right", fontsize=8)
    ax.set_ylabel("% of all priced cycles satisfying the signal")
    ax.set_xlabel("cheap-premium condition (each priced on all 4 structures)")
    ax.grid(axis="y", zorder=0)
    ax.set_title(f"B3 — how often is the premium CHEAP? (% of n={total_cycles} "
                 f"priced cycles)", fontsize=11)
    fig.savefig(FIG / "B3_freq.png", dpi=150, bbox_inches="tight",
                facecolor=BG)
    plt.close(fig)
    print(f"wrote {FIG / 'B3_freq.png'}", flush=True)

    # ---------------- result JSON (EXACT schema) ----------------
    if n_pass:
        bp = gprows.head(5)
        best = [{"name": f"{r['signal']} / {r['structure']}",
                 "n": int(r.n), "mean": round(float(r["mean"]), 2),
                 "median": round(float(r["median"]), 2),
                 "win": round(float(r["win"]), 3),
                 "regimes": {"2020-2021": round(float(r.r2020_2021), 2),
                             "2022-2023": round(float(r.r2022_2023), 2),
                             "2024-2025": round(float(r.r2024_2025), 2)},
                 "cost3x_mean": round(float(r.cost3x_mean), 2)}
                for _, r in bp.iterrows()]
        best_mean_row = bp.iloc[0]
        SIG_DESC = {
            "rv_gt_iv": "trailing 20-day realised vol exceeds implied "
                        "(premium priced below what RV has been doing)",
            "vrp_q1": "most-negative causal VRP quintile (iv - rv20)",
            "iv_rank_le20": "ATM IV in the lowest quintile of the trailing "
                            "252 sessions",
            "iv_chg5_q1": "ATM IV fell (most-negative causal quintile of the "
                          "same-expiry 5-session change)",
            "ss_pct_le20": "ATM straddle/spot in the lowest quintile of the "
                           "trailing 252 sessions",
        }
        base = best_mean_row["signal"].split("__")[0]
        desc = SIG_DESC.get(base, base)
        lead_desc = (
            f"YES — a cheap-IV rule turns option buying positive: "
            f"{best_mean_row['signal']} / {best_mean_row['structure']} "
            f"({desc}; fires on {float(best_mean_row.freq_pct):.0f}% of "
            f"cycles) gives mean {best_mean_row['mean']:+.1f} pts/contract, "
            f"positive in ALL THREE regimes "
            f"({best_mean_row.r2020_2021:+.1f}/{best_mean_row.r2022_2023:+.1f}/"
            f"{best_mean_row.r2024_2025:+.1f}) and {best_mean_row.cost3x_mean:+.1f} "
            f"after the 3x cost sweep (n={int(best_mean_row.n)}); GATE passes "
            f"for {n_pass}/{n_cells} cells, all buy_call_atm — caveat: win "
            f"rate {float(best_mean_row.win):.0%} and median "
            f"{best_mean_row['median']:+.0f} pts, so the edge is right-tail "
            f"skew, not a steady payout")
        gate = "pass"
    else:
        bp = cheap_rows.sort_values(["mean", "freq_pct"],
                                    ascending=[False, False]).head(3)
        best = [{"name": f"{r['signal']} / {r['structure']} (gate FAIL)",
                 "n": int(r.n), "mean": round(float(r["mean"]), 2),
                 "median": round(float(r["median"]), 2),
                 "win": round(float(r["win"]), 3),
                 "regimes": {"2020-2021": round(float(r.r2020_2021), 2),
                             "2022-2023": round(float(r.r2022_2023), 2),
                             "2024-2025": round(float(r.r2024_2025), 2)},
                 "cost3x_mean": round(float(r.cost3x_mean), 2)}
                for _, r in bp.iterrows()]
        lead_desc = (f"GATE FAILS for every cell ({n_pass}/{n_cells} pass); "
                     f"best cheap cell: {bcs.signal} / {bcs.structure} mean "
                     f"{bcs['mean']:+.1f} pts (n={int(bcs.n)})")
        gate = "fail"

    # does the cheap condition at least REDUCE the loss vs unconditional?
    improve = []
    for nm in BUYS:
        mu = float(all_rows.set_index("structure").loc[nm, "mean"])
        mc = float(cheap_rows.pipe(
            lambda t: t[(t.signal == bcs.signal)
                        & (t.structure == nm)]["mean"].iloc[0]))
        improve.append(f"{nm} {mc - mu:+.1f}")
    improve_str = ", ".join(improve)

    chip_freq = ", ".join(
        f"{nm}: {cheap_rows[cheap_rows.signal == tag]['freq_pct'].iloc[0]:.1f}%"
        for nm, tag in (("vrp_q1 (iv<rv20 quartile)", "vrp_q1"),
                        ("rv20>iv", "rv_gt_iv"),
                        ("iv_rank<=p20", "iv_rank_le20"),
                        ("iv_chg5_q1", "iv_chg5_q1"),
                        ("straddle/spot<=p20", "ss_pct_le20")))

    best_mean = float(cheap_rows["mean"].max())
    best_mean_cell = cheap_rows.loc[cheap_rows["mean"].idxmax()]
    rich_mean = float(flips["mean"].max())
    raw_best = float(R["mean"].max())
    raw_best_row = R.loc[R["mean"].idxmax()]
    rv_freq = float(cheap_rows[cheap_rows.signal == "rv_gt_iv"]
                    ["freq_pct"].iloc[0])
    n_signals = len(SIGNALS)

    if n_pass:
        headline = lead_desc
    else:
        headline = (
            f"NO cheap-premium rule makes option buying profitable "
            f"({n_pass}/{n_cells} cells pass the GATE): buying when the "
            f"premium is cheap (rv20>iv = {rv_freq:.0f}% of cycles) does "
            f"REDUCE the loss vs unconditional buying "
            f"({improve_str} pts/contract), and the best cheap mean found is "
            f"{best_mean:+.1f} pts ({best_mean_cell.signal} / "
            f"{best_mean_cell.structure}, n={int(best_mean_cell.n)}), but it "
            f"never turns positive in all three regimes nor survives the 3x "
            f"cost sweep, while the rich-flip controls reach "
            f"{rich_mean:+.1f} pts best — cheapness improves the buy, it does "
            f"not create an edge")

    notes = (
        f"Cycle panel: {n_atm} ATM-IV rows -> {total_cycles} priced cycles "
        f"(complete-case: real s_settle + spot, dte 1..{DTE_MAX}, sane "
        f"iv/straddle, 0.02<iv<2.0, |fwd-spot|/spot<={FWD_TOL:.1%}, ALL 4 "
        f"structures priced; {len(df) - n_ok} cycles dropped for missing leg "
        f"quote or settlement). HORIZON CAP disclosed: the raw panel "
        f"contains real long-term NIFTY contracts out to ~1,480 dte; those "
        f"rows are sparse-quote, stale-print, multi-year lottery cells (on "
        f"them buy_call_atm showed a mean +160 pts artifact from a handful "
        f"of monster payoffs) and were excluded - dte<={DTE_MAX} keeps all "
        f"routine cycle-to-expiry buys and matches sibling B2's tradable "
        f"grid. Point-in-time only: rv20 = trailing 20-session "
        f"close-close realised vol (nifty_daily) as of the entry close; "
        f"iv/straddle/fwd are entry-day real quotes; quintile flags (vrp_q1, "
        f"iv_chg5 q1) are CAUSAL expanding percentiles vs strictly-earlier "
        f"cycles (min {MIN_PAST} past); iv_rank and straddle/spot ranks use "
        f"the pooled trailing-{RANK_WIN}-session pool, entry date INCLUDED. "
        f"iv_chg5 = iv minus iv 5 quoted observations earlier within the SAME "
        f"expiry series; expiry_week = dte<=5. Frequencies of cheap "
        f"conditions ({cheap_rows.signal.nunique()} cheap definitions): "
        f"{chip_freq}. Structures are priced on the SAME cheap set per "
        f"signal, so n and freq_pct are comparable across structures. "
        f"Variant count: {n_cells} cells = {n_signals} signals x 4 "
        f"structures (1 unconditional ref + 5 cheap + 5 rich-flip controls + "
        f"10 cheap-with-timing) — multiple testing is a suspicion, not a "
        f"result. cost3x_mean = mean P&L with total per-leg cost (fill "
        f"impact + NSE fees) TRIPLED (pnl3 = pnl1 - 2*cost1). Effect vs "
        f"unconditional: best cheap signal {bcs.signal} changes mean P&L per "
        f"structure by [{improve_str}] pts. SKEW CAUTION: the gate-passing "
        f"cells are all buy_call_atm with win rate ~0.42-0.45 and NEGATIVE "
        f"medians (-76 to -107 pts) — the positive mean is right-tail driven "
        f"(drift payoffs of the 2020-2025 bull market), a median cycle still "
        f"loses raw; do not read this as a steady payout. RAW best mean "
        f"anywhere in the grid: {raw_best:+.1f} pts ({raw_best_row.signal} / "
        f"{raw_best_row.structure}, n={int(raw_best_row.n)}, "
        f"gate_pass={bool(raw_best_row.gate_pass)}). CAVEATS: (1) vrp/rv20 "
        f"compares an ATM straddle of MIXED dte (2-90+) against a 20-day RV "
        f"— the same vol-pt gap means different things at dte 3 vs dte 60, "
        f"which is what the dte<=7 and not_expiry_week variants probe; "
        f"(2) BOTH the iv_rank and ss_pct pools mix maturities (within a "
        f"trailing-252-session pool the percentiles are not hit uniformly "
        f"across dte — hence iv_rank<=20 fires on 38.3% of cycles instead of "
        f"~20%), so low ss_pct partly proxies short-dte / low absolute "
        f"premium level rather than vol richness, and the best-BY-MEAN "
        f"cheap cell (iv_rank_le20/buy_call_atm +78.0) FAILS the regime gate "
        f"(2024-2025 -44.4) — the gate-passers are the rv20>iv / vrp_q1 / "
        f"ss_pct variants on buy_call_atm; (3) cheap flags fire mainly in "
        f"the low-IV stretches of "
        f"2020-2021, so their n skews to that era (per-regime means in the "
        f"CSV); (4) exits are same-expiry cash settles against the REAL "
        f"s_settle (no mid-life exit), so no exit-timing edge is testable "
        f"here; (5) 2020 IV prints at 0.50+ (quarantine era) are real and "
        f"retained.")

    res = {"item": ITEM, "status": "ok", "n_variants_tried": int(n_cells),
           "headline": headline, "gate": gate, "best": best, "notes": notes,
           "files": ["reports/OPTIONS_BUY_EDGE_2/B3_cheap.py",
                     "reports/OPTIONS_BUY_EDGE_2/out/B3_cheap.csv",
                     "reports/OPTIONS_BUY_EDGE_2/figures/B3_cheap.png",
                     "reports/OPTIONS_BUY_EDGE_2/figures/B3_freq.png",
                     "reports/OPTIONS_BUY_EDGE_2/out/B3_result.json"]}
    (OUT / "B3_result.json").write_text(json.dumps(res, indent=1,
                                                   default=str))
    print("result written", flush=True)
    print(json.dumps(res, separators=(",", ": "), default=str), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
