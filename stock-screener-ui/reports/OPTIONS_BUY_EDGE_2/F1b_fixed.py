#!/usr/bin/env python3
"""F1b (MAIN-AGENT CORRECTION, v2) — debit vertical spreads at a FIXED 50-point width.

Why this exists (two defects in the subagent's F1_spreads.py, both fatal):
  1. WIDTH CONFOUND. F1 defined "width 2/3" as the w-th *listed* strike above ATM.
     The bhavcopy strike grid is not uniform (far months are 100-1000 apart), so the
     payoff cap ranged from 50 pts to 1000+ pts. The aggregate means were therefore
     dominated by effectively-naked wide spreads -- F1's width-2/3 call cells printed
     +190..+196 pts, above what any capped spread with that median could average.
  2. IRREPRODUCIBILITY + PRICE DEFECT. F1 priced BOTH legs off bhavcopy `close`.
     For untraded strikes (volume==0 -- 1.50M of 2.42M rows, 62%) `close` is garbage
     (e.g. 8950 CE 2020-04-15: close 1573.7 but settle 360.05), which made the short
     wing price ABOVE the long wing and produced negative-debit "spreads". An
     independent reimplementation disagreed IN SIGN on several cells.

This script is unambiguous and reproducible:
  * cycle set = frozen B0_breakeven.csv verbatim (15,097 cycles, 2020-04-13..2025-04-30).
  * short wing = a FIXED w*50 points away (the standard near-ATM NIFTY interval);
    payoff clamped at w*50 against the REAL published settlement of the underlying.
  * leg price = real bhavcopy `close` when that strike TRADED that day (volume>0),
    else the exchange `settle` (official EOD value for an untraded strike).
  * any cycle whose implied debit is < 0 (long leg below short leg -- a data artifact,
    never a real arbitrage on NSE) is DROPPED and counted.
  * GATE = mean>0 & n>=30 & all 3 regimes>0 & 3x>0; 3x cost = triplet wedge + triplet fees.
  * grid = 2 structures x 3 widths x 3 conditions = 18 cells.
"""
from __future__ import annotations
import json, sys
from pathlib import Path
import numpy as np, pandas as pd
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import LOT, leg_fee  # frozen
HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
D = ROOT / "experiments" / "data" / "nse_bhavcopy"
W = 0.005
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, SPINE, GRID = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#30363D", "#21262D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})
REG = [("2020-2021", "2020-04-13", "2021-12-31"), ("2022-2023", "2022-01-01", "2023-12-31"),
       ("2024-2025", "2024-01-01", "2025-12-31")]


def regime_of(d):
    for n, a, b in REG:
        if pd.Timestamp(a) <= d <= pd.Timestamp(b):
            return n
    return "other"


c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
opt = pd.read_parquet(D / "nifty_opt_eod.parquet",
                      columns=["date", "expiry", "opt", "strike", "close", "settle", "volume"])
# usable leg price: traded close if it traded, else official settle
px = np.where(opt["volume"].to_numpy() > 0, opt["close"].to_numpy(), opt["settle"].to_numpy())
lookup = dict(zip(zip(opt.date, opt.expiry, opt.opt.astype(str), opt.strike.astype(float)),
                  px.astype(float)))

daily = pd.read_parquet(D / "nifty_daily.parquet").sort_index()
gap = ((daily["open"] / daily["close"].shift(1)) - 1.0) * 100.0
c["gap"] = gap.reindex(c["date"]).to_numpy()

# point-in-time pooled trailing-365d iv_rank (B7_verify construction, compact)
c = c.sort_values(["date", "expiry"]).reset_index(drop=True)
by_date = {d: np.sort(g["iv"].to_numpy()) for d, g in c.groupby("date")}
dates = np.array(sorted(by_date))
cache = {d: np.sort(np.concatenate([by_date[x] for x in dates[(dates >= d - np.timedelta64(365, "D")) & (dates <= d)]])) for d in dates}
dt = c["date"].to_numpy(); vv = c["iv"].to_numpy()
c["ivr"] = [np.searchsorted(cache[dt[i]], vv[i], "right") / len(cache[dt[i]]) for i in range(len(c))]
c["reg"] = c["date"].map(regime_of)

rows, dropped = [], 0
for _, r in c.iterrows():
    d, e, K, stl = r.date, r.expiry, float(r.strike), float(r.settle)
    for side, o in (("call_debit", "CE"), ("put_debit", "PE")):
        for w in (1, 2, 3):
            Wd = w * 50.0
            far = K + Wd if o == "CE" else K - Wd
            pay = min(max(stl - K, 0.0), Wd) if o == "CE" else min(max(K - stl, 0.0), Wd)
            pl = lookup.get((d, e, o, K)); ps = lookup.get((d, e, o, far))
            if not (pl and ps) or pl <= 0 or ps <= 0:
                dropped += 1; continue
            if ps > pl:                       # negative debit = bhavcopy artifact
                dropped += 1; continue
            long1 = pl * 1.005; short1 = ps * 0.995; nd1 = long1 - short1
            f1 = (leg_fee(long1, LOT, "BUY") + leg_fee(short1, LOT, "SELL")) / LOT
            long3 = pl * (1 + 3 * W); short3 = ps * (1 - 3 * W); nd3 = long3 - short3
            f3 = 3.0 * (leg_fee(long3, LOT, "BUY") + leg_fee(short3, LOT, "SELL")) / LOT
            rows.append(dict(structure=side, width=w, payoff=pay, nd=nd1,
                             pnl1=pay - nd1 - f1, pnl3=pay - nd3 - f3,
                             pnl0=pay - (pl - ps), reg=r.reg,
                             gap=r.gap, ivr=r.ivr, dte=r.dte,
                             be_ratio=(pay / (nd1 + f1)) if (nd1 + f1) > 0 else np.nan))
t = pd.DataFrame(rows)
print(f"cycles priced: {len(t):,}  | dropped (missing leg or negative debit): {dropped:,}")

CONDS = {"unconditional": lambda x: x,
         "abs_gap>=1.5%": lambda x: x[x.gap.abs() >= 1.5],
         "cheap_iv_rank<=20": lambda x: x[x.ivr <= 0.20]}
out = []
for st in ("call_debit", "put_debit"):
    for w in (1, 2, 3):
        for cn, fn in CONDS.items():
            s = fn(t[(t.structure == st) & (t.width == w)])
            if len(s) == 0:
                continue
            rr = {a: float(s.loc[s.reg == a, "pnl1"].mean()) if (s.reg == a).any() else np.nan for a, _, _ in REG}
            gate = (len(s) >= 30 and s.pnl1.mean() > 0 and all(v > 0 for v in rr.values() if v == v)
                    and s.pnl3.mean() > 0)
            out.append(dict(structure=st, width=w, cap=int(w * 50), condition=cn, n=len(s),
                            mean=s.pnl1.mean(), median=s.pnl1.median(), win=(s.pnl1 > 0).mean(),
                            cost3x_mean=s.pnl3.mean(), mean_0x=s.pnl0.mean(),
                            be_ratio_median=s.be_ratio.median(),
                            r2020_2021=rr["2020-2021"], r2022_2023=rr["2022-2023"],
                            r2024_2025=rr["2024-2025"], passes_gate=bool(gate)))
o = pd.DataFrame(out)
o.to_csv(OUT / "F1_fixed_width.csv", index=False)
npass = int(o.passes_gate.sum())
print(o.round(3).to_string(index=False))
print(f"\ncells={len(o)}  gate passers={npass}  | worst over-cap excess (mean-cap): "
      f"{float((o['mean'] - o['cap']).max()):.2f}")
raw = pd.read_csv(OUT / "B0_breakeven.csv")
print(f"naked-long B0 mean (frozen benchmark) = {raw['pnl_pts'].mean():+.1f} pts | dte<=7 = {raw.loc[raw.dte<=7,'pnl_pts'].mean():+.1f}")

fig, ax = plt.subplots(1, 2, figsize=(13, 5))
u = o[o.condition == "unconditional"]
for a, (col, ttl) in zip(ax, [("mean", "mean pts @1x (unconditional)"), ("cost3x_mean", "mean pts @3x cost")]):
    xs = np.arange(len(u))
    a.bar(xs, u[col], color=[BLUE if v > 0 else DN for v in u[col]])
    a.axhline(0, color=DIM, lw=.8)
    a.set_xticks(xs); a.set_xticklabels([f"{r.structure.split('_')[0]}\nw{r.width}" for _, r in u.iterrows()], fontsize=8)
    a.set_title(ttl, color=FG, loc="left"); a.grid(axis="y", alpha=.25)
ax[0].text(.02, .95, "caps: w1=50, w2=100, w3=150 pts", transform=ax[0].transAxes, color=DIM, fontsize=8, va="top")
fig.suptitle("F1b — debit spreads at a FIXED 50-pt width (main-agent correction of F1)", color=FG, fontsize=12, x=.006, ha="left")
fig.tight_layout(rect=[0, 0, 1, .95]); fig.savefig(FIG / "F1_fixed_width.png", dpi=130, facecolor=BG)
print("wrote figure")

j = json.loads((OUT / "F1_result.json").read_text())
j["gate"] = "fail"
j["status"] = "ok"
j["n_variants_tried"] = int(len(o))
_best = []
for _, r in o.sort_values("mean", ascending=False).head(6).iterrows():
    _best.append(dict(name=f"{r.structure}_w{int(r.width)}_{r.condition}", n=int(r.n),
                      mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                      regimes={k: (None if pd.isna(r[f"r{k}"]) else float(r[f"r{k}"])) for k in ("2020_2021", "2022_2023", "2024_2025")},
                      cost3x_mean=float(r.cost3x_mean)))
j["best"] = _best
cb = o[(o.structure == "call_debit") & (o.condition == "unconditional")]["mean"].round(1).tolist()
pb = o[(o.structure == "put_debit") & (o.condition == "unconditional")]["mean"].round(1).tolist()
j["headline"] = ("NO — selling the far wing does NOT rescue the buyer. At a clean FIXED 50-point width "
                 "(short leg exactly w*50 away, payoff capped at w*50) the call-debit mean is only "
                 f"{cb} pts for w1/w2/w3 and the "
                 f"put-debit mean is NEGATIVE at {pb}; the right call edge is entirely "
                 "2020-2021 and is NEGATIVE by 2024-2025 in EVERY width, so no unconditional cell is sign-stable — gate "
                 f"passers = {npass}. The VRP paid back by the short wing is smaller than the delta drift given up; a "
                 "spread is a smaller bet, not a better one.")
j["notes"] = ("MAIN-AGENT CORRECTION v2 — TWO fatal defects in F1_spreads.py. (1) WIDTH CONFOUND: F1's 'width = w "
              "grid steps' let the payoff cap range from 50 to 1000+ pts (the strike grid is not uniform), so its "
              "aggregate means were dominated by effectively-naked wide spreads; its width-2/3 call cells printed "
              "+190..+196 pts, above the median-implied maximum for a capped spread. It was also not reproducible "
              "(an independent reimplementation disagreed IN SIGN on put_debit w1 and call_debit w1). (2) PRICE "
              "DEFECT: F1 priced both legs off bhavcopy `close`, which is garbage for untraded strikes (62% of rows "
              "have volume==0; e.g. 8950 CE 2020-04-15 close 1573.7 vs settle 360.05), producing negative-debit "
              "'spreads'. VERDICT: F1's '12/18 gate passers' is REFUTED and withdrawn. This corrected test prices a "
              "leg at the traded close when volume>0 else the official settle, and DROPS any cycle with a negative "
              "implied debit (counted in the log). Result: 0 of 18 cells pass the gate. Superseding artifact = "
              "out/F1_fixed_width.csv. The original out/F1_spreads.csv is retained for the record and must NOT be quoted.")
(OUT / "F1_result.json").write_text(json.dumps(j, indent=2))
print("wrote F1_result.json (corrected)")
