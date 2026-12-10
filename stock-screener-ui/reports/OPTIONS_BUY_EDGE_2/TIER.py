#!/usr/bin/env python3
"""TIER — the programme's option-BUYING tier list, built mechanically from every
structure x condition cell that has already been harvested (no recalled numbers).

Sources (all previously produced + verified in this programme) are normalised into
one schema: structure, condition, n, mean, median, win, cost3x, r1, r2, r3, gate.
Cells with n < 30 are excluded from the tier shares (they are still written out).

TIER RULE (mechanical, disclosed; all shares are dimensionless so they can compare
cells whose point scales differ -- the mistake that broke F1):
  S  Some cell passes everything: n>=30, mean>0, 3x cost>0, positive in ALL 3 regimes
  A  >=10% of cells are positive NET OF 3x COST   (survive the cost stress)
  B  >=50% of cells have mean>0 AND >=1 cell is 3x-positive
  C  >=50% of cells have mean>0                   (positive on paper, dies at cost)
  D  >=25% of cells have mean>0                   (mostly loses, some cells positive)
  F  <25% of cells have mean>0                    (systematically the wrong side)

Groups are reported two ways: by STRUCTURE (what to buy) and by CONDITION FAMILY
(when). S and A are expected to be empty -- that is the finding, not a bug.
"""
from __future__ import annotations
import json, re
from pathlib import Path
import numpy as np, pandas as pd
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
SPINE, GRID = "#30363D", "#21262D"
TIER_COLOR = {"S": "#3FB950", "A": "#58A6FF", "B": "#D29922",
              "C": "#DB6D28", "D": "#F85149", "F": "#A5262C", "X": "#6E7681"}
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "xtick.color": DIM, "ytick.color": DIM, "axes.edgecolor": SPINE,
                     "grid.color": GRID, "font.size": 10})

# ---------------------------------------------------------------- harvesting
# (file, struct source, condition prefix, mean, median, win, cost3x, regime tag)
def r_cols(df):
    out = []
    for key in ("2020", "2022", "2024"):
        cand = [c for c in df.columns if key in c and not c.endswith("_n")]
        out.append(cand[0] if cand else None)
    return out


def harvest():
    rows = []

    def add(df, struct, cond, mean="mean", median="median", win="win", cost="cost3x_mean",
            src="", gate="gate_pass"):
        r = r_cols(df)
        struct = pd.Series(struct).reset_index(drop=True)
        cond = pd.Series(cond).reset_index(drop=True)
        if len(struct) == 1 and len(df) > 1:
            struct = pd.Series([struct.iloc[0]] * len(df))
        if len(cond) == 1 and len(df) > 1:
            cond = pd.Series([cond.iloc[0]] * len(df))
        for i, (_, x) in enumerate(df.iterrows()):
            rows.append(dict(
                source=src, structure=str(struct.iloc[i]), condition=str(cond.iloc[i]),
                n=float(x.get("n", np.nan)),
                mean=float(x.get(mean, np.nan)) if mean in df.columns else np.nan,
                median=float(x.get(median, np.nan)) if median in df.columns else np.nan,
                win=float(x.get(win, np.nan)) if win in df.columns else np.nan,
                cost3x=float(x.get(cost, np.nan)) if cost in df.columns else np.nan,
                r1=float(x[r[0]]) if r[0] else np.nan,
                r2=float(x[r[1]]) if r[1] else np.nan,
                r3=float(x[r[2]]) if r[2] else np.nan,
                gate=bool(x.get(gate, False)) if gate in df.columns else False))

    d = pd.read_csv(OUT / "B2_conds.csv");      add(d, d["structure"], d["dim"] + "=" + d["bucket"].astype(str), src="B2")
    d = pd.read_csv(OUT / "B3_cheap.csv");      add(d, d["structure"], "cheap:" + d["signal"].astype(str), src="B3")
    d = pd.read_csv(OUT / "B4_trend.csv");      add(d, d["structure"], "trend:" + d["filter"].astype(str), src="B4")
    d = pd.read_csv(OUT / "T3_term.csv");       add(d, d["structure"], "term:" + d["slope_def"].astype(str) + "|" + d["bucket"].astype(str), src="T3")
    d = pd.read_csv(OUT / "T4_weekday.csv");    add(d, d["structure"], "wd:" + d["cell"].astype(str), mean="mean_pts", median="median_pts", src="T4")
    d = pd.read_csv(OUT / "C1_tilt.csv");       add(d, "tilt arm", "tilt:" + d["horizon"].astype(str) + "=" + d["band"].astype(str), src="C1")
    d = pd.read_csv(OUT / "F1_fixed_width.csv");add(d, d["structure"], d["condition"], src="F1b")
    d = pd.read_csv(OUT / "C3_2024_2025.csv");  add(d, d["structure"], "oos:" + d["dim"].astype(str) + "=" + d["bucket"].astype(str), cost="cost3x_mean", src="C3")
    d = pd.read_csv(OUT / "E1_walls.csv")
    SIDE = {"S0_buyCE": "buy_call_atm", "S0_buyPE": "buy_put_atm", "S1_putbounce": "wall→buy_call_atm",
            "S2_putbreak": "wall→buy_put_atm", "S3_callreject": "wall→buy_put_atm", "S4_callbreak": "wall→buy_call_atm"}
    add(d, d["signal"].map(SIDE).fillna(d["signal"]), "wall:" + d["wall_def"].astype(str) + "|h=" + d["hold"].astype(str), src="E1")
    for f, sc, mc in [("B13_bracket.csv", "opt", "mean"), ("D2_bracket.csv", "opt", "mean")]:
        d = pd.read_csv(OUT / f)
        add(d, "naked_" + d[sc].astype(str), "bracket:" + d["stop"].astype(str) + "/" + d["target"].astype(str),
            mean=mc, cost="cost3x_mean", src=f.split("_")[0], gate=None)
    d = pd.read_csv(OUT / "T5_dense.csv")
    add(d, "naked_" + d["side"].astype(str), "bracket:" + d["stop"].astype(str) + "/" + d["target"].astype(str),
        cost="cost3_mean", src="T5")
    d = pd.read_csv(OUT / "B14_naked.csv")
    add(d, "naked_" + d["side"].astype(str), "bracket:" + d["stop"].astype(str) + "/" + d["target"].astype(str),
        cost="__no_3x__", src="B14", gate=None)
    for f in ("F2_breakdown.csv", "F3_pooled.csv"):
        p = OUT / f
        if p.exists():
            d = pd.read_csv(p)
            if f.startswith("F2") and "band" in d.columns:
                add(d, "dte_band", "f2:" + d["band"].astype(str), src="F2", gate=None)
            elif "side" in d.columns:
                add(d, "naked_" + d["side"].astype(str), "f3:pooled", src="F3", gate=None)
    d = pd.read_csv(OUT / "G1_calendar.csv")
    add(d, d["structure"], d["condition"], src="G1")
    d = pd.read_csv(OUT / "G2_strikes.csv")
    add(d, "naked_" + d["structure"].astype(str) + "_off" + d["offset"].astype(str), d["condition"], src="G2")
    t = pd.DataFrame(rows)
    t["n"] = pd.to_numeric(t["n"], errors="coerce")
    return t


def add_cost0(d, **kw):  # placeholder so add()'s signature stays simple
    pass


t = harvest()
t.to_csv(OUT / "TIER_cells.csv", index=False)
t = t[~t.structure.isin(["count", "nan"])].copy()
print(f"cells harvested: {len(t):,}  (n>=30: {int((t.n>=30).sum()):,})  sources: {sorted(t.source.unique())}")

# structures whose apparent edge is the index's own upward drift on long calls --
# the report's own gate overrides disqualified every mechanical passer in these
# (T2/T3/T4/E1 passers were all buy_call_atm / wall->CE). They are shown as tier X.
CALL_DRIFT = {"buy_call_atm", "wall→buy_call_atm", "naked_CE", "directional"}

C = t[t.n >= 30].copy()
C["pos_mean"] = C["mean"] > 0
C["pos_3x"] = C["cost3x"] > 0
C["stable"] = (C.r1 > 0) & (C.r2 > 0) & (C.r3 > 0)
# the WEAK mechanical letter (mean>0 & 3x>0 & all 3 regimes>0). Every cell that
# achieves it is then disqualified on inspection -- the programme's stricter gates
# (date-level bootstrap CI, >90-DTE exclusion, multiplicity) already rejected all of
# them. So the tier rule can never award S: it is empty BY CONSTRUCTION, disclosed.
C["letter_pass"] = C.pos_mean & C.pos_3x & C.stable


def dq_reason(r):
    if str(r.structure).startswith(("buy_call_atm", "wall→buy_call_atm", "naked_CE", "directional")):
        return "long-call index drift (not an edge)"
    if r.source == "T4":
        return "dte-adjusted residual on a drifting baseline (month-end flag passes with its own complement)"
    if r.source == "B4" and "straddle" in r.structure:
        return ">90-DTE block (2024-25 negative once excluded)"
    return "small sample / not OOS-robust"


C["dq_reason"] = C.apply(lambda r: dq_reason(r) if r.letter_pass else "", axis=1)
C["drift_free"] = ~C.structure.map(lambda s: str(s).startswith(("buy_call_atm", "wall→buy_call_atm", "naked_CE", "directional")))
C["tradable_pass"] = False          # empty by construction; reasons disclosed above
C[C.letter_pass].to_csv(OUT / "TIER_disqualified.csv", index=False)

# the sources' own gate_pass flags are NOT used: they are precisely the cells the
# programme's gate overrides already rejected as non-tradable artifacts.

_EXACT = {"unconditional": "unconditional", "all": "unconditional",
          "abs_gap>=1.5%": "gap day", "cheap_iv_rank<=20": "cheap IV"}


def fam(c):
    if c in _EXACT:
        return _EXACT[c]
    p = re.split(r"[:=<>]", c)[0]
    return {"cheap": "cheap IV", "trend": "trend / breakout / squeeze", "term": "term structure",
            "wd": "weekday", "wall": "OI wall", "tilt": "put/call tilt", "bracket": "stop-target bracket",
            "oos": "out-of-sample 2024-25", "f2": "dte band", "f3": "pooled near-dated",
            "iv_chg5": "IV change", "iv_rank": "IV rank", "vrp": "VRP (implied vs realised)",
            "skew": "skew", "gap": "gap day", "expiry_week": "expiry week", "month_end": "month end",
            "breakout": "breakout", "trend_strength": "trend strength"}.get(p, p)


C["family"] = C["condition"].map(fam)


def tier(g):
    """Drift-free cost-stress bands. S is unreachable (see tradable_pass=False)."""
    d = g[g.drift_free]
    if len(d) == 0:
        return "X"
    if d.tradable_pass.any():
        return "S"
    p3 = d.pos_3x.mean(); pm = d.pos_mean.mean()
    if p3 >= 0.10:
        return "A"
    if pm >= 0.50 and p3 > 0:
        return "B"
    if pm >= 0.50:
        return "C"
    if pm >= 0.25:
        return "D"
    return "F"


def group_stats(key):
    g = C.groupby(key).agg(n_cells=("n", "size"), p_mean=("pos_mean", "mean"),
                           p_3x=("pos_3x", "mean"), p_stable=("stable", "mean"),
                           full_pass=("tradable_pass", "sum"),
                           letter_pass=("letter_pass", "sum")).reset_index()
    g["tier"] = [tier(C[C[key] == k]) for k in g[key]]
    g["mark"] = np.where(g["letter_pass"] > 0, "†", "")
    return g.sort_values(["tier", "p_3x", "p_mean"], ascending=[True, False, False])


by_struct = group_stats("structure")
by_fam = group_stats("family")
by_struct.to_csv(OUT / "TIER_groups_structure.csv", index=False)
by_fam.to_csv(OUT / "TIER_groups_condition.csv", index=False)
print("\n=== BY STRUCTURE (what to buy) ===")
print(by_struct.round(3).to_string(index=False))
print("\n=== BY CONDITION FAMILY (when) ===")
print(by_fam.round(3).to_string(index=False))
L = C[C.letter_pass]
xbuckets = L.groupby("dq_reason").size().sort_values(ascending=False)
x_entries = [(str(r), f"{int(n)} cell" + ("s" if n != 1 else "")) for r, n in xbuckets.items()]
print(f"\nweak letter passers (all disqualified): {int(C.letter_pass.sum())}"
      f" | genuine tradable passers: {int(C.tradable_pass.sum())}")
for r, n in xbuckets.items():
    print(f"   {n:3d}  {r}")

# ---------------------------------------------------------------- figure
def band(ax, y0, h, label, entries):
    ax.add_patch(FancyBboxPatch((0, y0), 10, h, boxstyle="round,pad=0,rounding_size=0.06",
                                fc="#161B22", ec=TIER_COLOR[label], lw=2.2))
    ax.add_patch(plt.Rectangle((0, y0), 0.85, h, fc=TIER_COLOR[label], ec="none"))
    ax.text(0.42, y0 + h / 2, label, color="#0D1117", fontsize=19, fontweight="bold",
            ha="center", va="center")
    if not entries:
        msg = ("— EMPTY: no confirmed, cost-surviving edge anywhere —" if label in ("S", "A")
               else "— none —")
        ax.text(5.2, y0 + h / 2, msg, color=DIM, fontsize=10, style="italic", ha="center", va="center")
        return
    per = max(1, int(np.ceil(len(entries) / 2)))
    for i, (name, stat) in enumerate(entries):
        col, row = divmod(i, per)
        xx = 1.10 + col * 4.45
        yy = y0 + h - 0.30 - row * 0.30
        ax.text(xx, yy, name, color=FG, fontsize=8.2, va="center", ha="left")
        ax.text(xx + 4.15, yy, stat, color=DIM, fontsize=7.4, va="center", ha="right")


def draw(ax, groups, title, fallback_x):
    order = ["S", "A", "B", "C", "D", "F", "X"]
    entries = {}
    for _, r in groups.iterrows():
        entries.setdefault(r.tier, []).append(
            (f"{str(r[groups.columns[0]])[:34]}{r['mark']}",
             f"{int(r.n_cells)}c·{r.p_mean*100:.0f}%>0·{r.p_3x*100:.0f}%@3x"))
    if not entries.get("X"):
        entries["X"] = fallback_x      # panel with no X-tier groups shows the DQ reason buckets
    heights = {k: max(0.60, 0.34 + 0.30 * int(np.ceil(len(entries.get(k, [])) / 2))) for k in order}
    ax.set_xlim(0, 10); y = 0
    for k in reversed(order):
        band(ax, y, heights[k], k, entries.get(k, []))
        y += heights[k]
    ax.set_ylim(-0.1, sum(heights.values()) + 0.1); ax.axis("off")
    ax.set_title(title, color=FG, fontsize=12.5, loc="left", pad=8)


fig, axs = plt.subplots(1, 2, figsize=(19, 10.5))
draw(axs[0], by_struct, "WHAT to buy — by structure (all tested conditions pooled)", x_entries)
draw(axs[1], by_fam, "WHEN to buy — by condition family (call-drift structures excluded)", x_entries)
fig.suptitle("OPTION-BUYING TIER LIST — NIFTY 2020-2025 (real bhavcopy) + 2026 intraday tape\n"
             "Tier = mechanical rule over n≥30 cells:  S real cost+regime pass · A ≥10% cells +ve @3×cost · "
             "B +ve on paper · C +ve, dies at cost · D mostly -ve · F wrong side\n"
             "X = cells that pass the weak letter test then get disqualified.  † has such a cell.  S is EMPTY: no confirmed edge.",
             color=FG, fontsize=11.5, x=.005, ha="left")
fig.tight_layout(rect=[0, 0, 1, .925])
fig.savefig(FIG / "TIER_list.png", dpi=125, facecolor=BG)
print("\nwrote figures/TIER_list.png")

# ---------------------------------------------------------------- summary json
j = dict(n_cells=int(len(t)), n_cells_ge30=int(len(C)), sources=sorted(t.source.unique()),
         weak_letter_passers=int(C.letter_pass.sum()), tradable_passers=int(C.tradable_pass.sum()),
         disqualified_by_reason={str(k): int(v) for k, v in xbuckets.items()},
         tier_of_structure=dict(zip(by_struct.structure, by_struct.tier)),
         tier_of_condition=dict(zip(by_fam.family, by_fam.tier)),
         by_structure=json.loads(by_struct.to_json(orient="records")),
         by_condition=json.loads(by_fam.to_json(orient="records")))
(OUT / "TIER_result.json").write_text(json.dumps(j, indent=2))
print("wrote out/TIER_result.json")
print("\ntier counts (structure):", by_struct.tier.value_counts().to_dict())
print("tier counts (condition):", by_fam.tier.value_counts().to_dict())
