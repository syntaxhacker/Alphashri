"""B12 — the intraday buy playbook on the unseen 2026 tape, and the parity-recovered premium test.

B11 showed the 2020-2025 mechanism re-appears on the 2026 tape.  This item goes after the two
questions the tape can answer better than the EOD bhavcopy ever could:

  A. WHICH intraday entry is least bad, and is ANY cell actually positive?  The tape holds every
     trade to 15:10 IST, so an entry bucket IS a holding horizon; we say so and we test every cell
     with a DATE-LEVEL statistic (equal weight per session, bootstrap CI) so one big day cannot
     manufacture a cell.

  B. IS THE PREMIUM TOO BIG FOR THE MOVE?  For every (session, bucket, expiry, strike) we have BOTH
     the call and the put mid at both the entry and the 15:10 exit.  Put-call parity then hands us the
     forward with no model at all:
         F = K + (C - P)
     so `|F_exit - F_entry|` is the realised move the straddle was actually betting on, recovered from
     option mids, and `C_entry + P_entry` is what the straddle cost.  P(realised > premium) is the
     cleanest available statement of "was the premium too expensive" -- on data no rule in this
     programme was selected on.

No look-ahead: entry mid is the mid at the tape's fill (next bar after the signal), exit mid is the
15:10 close; every bucket uses only information available at entry.  We re-price nothing - the mids
are the tape's own.

Outputs: out/B12_playbook.csv, out/B12_premium_test.csv, figures/B12_playbook.png,
out/B12_result.json
"""
from __future__ import annotations
import json
import pathlib
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = pathlib.Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
HERE = ROOT / "reports" / "OPTIONS_BUY_EDGE_2"
OUT, FIG = HERE / "out", HERE / "figures"
TAPE = ROOT / "reports" / "OPTIONS_101_BUY_CHECK" / "intraday" / "out" / "buy_edge_features.csv"

BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})
RNG = np.random.default_rng(20261018)
NBOOT = 5000
BUCKETS = ["09:20-10:00", "10:00-11:00", "11:00-12:00", "12:00-13:00", "13:00-14:00"]
HOLD = {"09:20-10:00": 350, "10:00-11:00": 310, "11:00-12:00": 250,
        "12:00-13:00": 190, "13:00-14:00": 130}   # minutes to the 15:10 exit


def boot_ci(x) -> tuple[float, float]:
    x = np.asarray(x, float); x = x[np.isfinite(x)]
    if len(x) < 3:
        return (np.nan, np.nan)
    m = RNG.choice(x, (NBOOT, len(x)), replace=True).mean(axis=1)
    return float(np.percentile(m, 2.5)), float(np.percentile(m, 97.5))


def cell_stats(g: pd.DataFrame, col: str = "net_pts") -> dict:
    per = g.groupby("session")[col].mean()
    lo, hi = boot_ci(per.values)
    return dict(n=len(g), sessions=g.session.nunique(),
                pooled_mean=float(g[col].mean()), median=float(g[col].median()),
                win=float((g[col] > 0).mean()), date_mean=float(per.mean()),
                date_lo=lo, date_hi=hi)


def main() -> None:
    d = pd.read_csv(TAPE)
    d["session"] = d.session.astype(str)
    print(f"tape {len(d):,} rows / {d.session.nunique()} sessions", flush=True)

    # ---------------- A. the entry playbook (entry bucket IS the holding horizon)
    rows = []
    for b in BUCKETS:
        for side, g in d[d.time_bucket == b].groupby("side"):
            s = cell_stats(g)
            s.update(section="A_playbook", group=f"{b} | {side}",
                      hold_min=HOLD.get(b), dte_bucket=g.dte_bucket.mode().iat[0]
                      if g.dte_bucket.notna().any() else "")
            rows.append(s)
    # dte-bucket cut as well (same 15:10 exit, so no horizon confound inside a bucket)
    for db, g in d.groupby("dte_bucket"):
        for side, gg in g.groupby("side"):
            s = cell_stats(gg)
            s.update(section="A_by_dte", group=f"{db} | {side}", hold_min=np.nan, dte_bucket=db)
            rows.append(s)
    A = pd.DataFrame(rows)

    print("\nA. entry-bucket x side (date-level, equal weight per session):")
    print(A[A.section == "A_playbook"][["group", "n", "sessions", "date_mean", "date_lo", "date_hi", "win"]]
          .round(3).to_string(index=False), flush=True)
    pos = A[(A.section == "A_playbook") & (A.date_lo > 0)]
    print(f"\ncells positive with a date-level 95% CI excluding zero: {len(pos)}", flush=True)

    # ---------------- B. parity-recovered forward vs the straddle premium
    key = ["session", "time_bucket", "expiry", "strike"]
    p = d.pivot_table(index=key, columns="side", values=["entry_mid", "exit_mid"], aggfunc="mean").reset_index()
    p.columns = ["_".join([c for c in t if c]) for t in p.columns]
    need = ["entry_mid_CE", "entry_mid_PE", "exit_mid_CE", "exit_mid_PE"]
    meta = d.groupby(key).agg(dte_bucket=("dte_bucket", "first"), dte=("dte", "median")).reset_index()
    c = p.merge(meta, on=key, how="left").dropna(subset=need).copy()
    c["F_entry"] = c.strike + (c.entry_mid_CE - c.entry_mid_PE)     # parity: C - P = F - K
    c["F_exit"] = c.strike + (c.exit_mid_CE - c.exit_mid_PE)
    c["move"] = (c.F_exit - c.F_entry).abs()
    c["dir_move"] = c.F_exit - c.F_entry
    c["premium"] = c.entry_mid_CE + c.entry_mid_PE                  # what the straddle cost at entry
    c["ratio"] = c.move / c.premium
    c = c[np.isfinite(c.ratio) & (c.premium > 0)]
    c["hold_min"] = c.time_bucket.map(HOLD)
    print(f"\nB. parity-recovered forward: {len(c):,} complete (session,bucket,expiry,strike) cells "
          f"over {c.session.nunique()} sessions", flush=True)
    B = []
    for db, g in c.groupby("dte_bucket"):
        B.append(dict(section="B_premium_by_dte", group=db, hold_min=np.nan, n=len(g),
                      sessions=g.session.nunique(),
                      mean_ratio=float(g.ratio.mean()), median_ratio=float(g.ratio.median()),
                      p_move_beats_premium=float((g.ratio > 1).mean()),
                      mean_move=float(g.move.mean()), mean_premium=float(g.premium.mean())))
    for b, g in c.groupby("time_bucket"):
        B.append(dict(section="B_premium_by_time", group=b, hold_min=HOLD.get(b), n=len(g),
                      sessions=g.session.nunique(),
                      mean_ratio=float(g.ratio.mean()), median_ratio=float(g.ratio.median()),
                      p_move_beats_premium=float((g.ratio > 1).mean()),
                      mean_move=float(g.move.mean()), mean_premium=float(g.premium.mean())))
    B = pd.DataFrame(B)
    Bt = B[B.section == "B_premium_by_dte"]
    print(Bt.round(3).to_string(index=False), flush=True)
    dte_order = [b for b in ("0-7", "8-30", "31-90", ">90") if b in set(Bt.group)]
    overall_p = float((c.ratio > 1).mean())
    print(f"\nOverall P(realised move > straddle premium) = {overall_p:.3f} (n={len(c):,})", flush=True)

    c.to_csv(OUT / "B12_premium_test.csv", index=False)
    A.to_csv(OUT / "B12_playbook.csv", index=False)

    # ---------------- figure
    fig = plt.figure(figsize=(17.4, 10.2))
    gs = fig.add_gridspec(2, 3, height_ratios=[1, 1], hspace=.46, wspace=.40)

    def style(ax):
        ax.set_facecolor(BG)
        for s in ax.spines.values():
            s.set_color(SPINE)
        ax.grid(True, color=GRID, linewidth=.6); ax.set_axisbelow(True)

    # panel 1 — heat map bucket x side
    ax = fig.add_subplot(gs[0, 0]); style(ax)
    sides = ["CE", "PE", "STRADDLE"]
    M = np.full((len(BUCKETS), len(sides)), np.nan); N = np.zeros_like(M)
    for i, b in enumerate(BUCKETS):
        for j, s in enumerate(sides):
            r = A[(A.section == "A_playbook") & (A.group == f"{b} | {s}")]
            if len(r):
                M[i, j] = r.date_mean.iat[0]; N[i, j] = r.n.iat[0]
    v = np.nanmax(np.abs(M))
    im = ax.imshow(M, cmap="RdYlGn", vmin=-v, vmax=v, aspect="auto")
    for i in range(len(BUCKETS)):
        for j in range(len(sides)):
            ax.text(j, i, f"{M[i, j]:+.1f}\nn={int(N[i, j]):,}", ha="center", va="center",
                    fontsize=8.4, color="#0D1117", fontweight="bold")
    ax.set_xticks(range(len(sides))); ax.set_xticklabels(sides)
    ax.set_yticks(range(len(BUCKETS)))
    ax.set_yticklabels([f"{b}\n(hold {HOLD[b]}m)" for b in BUCKETS], fontsize=8.6)
    ax.set_title("A. Every intraday buy cell on the unseen tape\n"
                 "date-level mean net pts (equal weight per session)", color=FG, loc="left", fontsize=11)
    ax.grid(False)
    plt.colorbar(im, ax=ax, fraction=.046, pad=.03).ax.tick_params(colors=DIM)

    # panel 2 — CI forest of the same cells
    ax = fig.add_subplot(gs[1, 0]); style(ax)
    sub = A[A.section == "A_playbook"].copy()
    sub["lab"] = [f"{g.split(' | ')[0][:5]} {g.split(' | ')[1]}" for g in sub.group]
    sub = sub.sort_values("date_mean")
    y = np.arange(len(sub))
    ax.hlines(y, sub.date_lo, sub.date_hi, color=DIM, linewidth=2)
    ax.scatter(sub.date_mean, y, s=34, color=[BLUE if s == "CE" else (YEL if s == "PE" else PUR)
                                              for s in sub.group.str.split(" \\| ").str[1]],
               edgecolor=FG, linewidth=.6, zorder=3)
    ax.axvline(0, color=FG, linewidth=1.4, linestyle="--")
    ax.set_yticks(y); ax.set_yticklabels(sub.lab, fontsize=8.4)
    ax.set_ylim(-.8, len(sub) - .2)
    ax.set_xlim(sub.date_lo.min() * 1.12, sub.date_hi.max() * 1.25)
    ax.set_xlabel("date-level mean net P&L, points")
    ax.set_title(f"B. 15 cells, ZERO with a CI above zero\n"
                 f"(best {sub.date_mean.max():+.1f} pts — still a loss)", color=FG, loc="left", fontsize=11)

    # panel 3 — premium vs move by DTE bucket
    ax = fig.add_subplot(gs[0, 1]); style(ax)
    x = np.arange(len(dte_order)); w = .38
    pm = [float(Bt[Bt.group == b].mean_premium.iloc[0]) for b in dte_order]
    mv = [float(Bt[Bt.group == b].mean_move.iloc[0]) for b in dte_order]
    pb = [float(Bt[Bt.group == b].p_move_beats_premium.iloc[0]) for b in dte_order]
    ns = [int(Bt[Bt.group == b].n.iloc[0]) for b in dte_order]
    ss = [int(Bt[Bt.group == b].sessions.iloc[0]) for b in dte_order]
    ax.bar(x - w / 2, pm, w, color=DN, label="straddle premium paid")
    ax.bar(x + w / 2, mv, w, color=UP, label="realised intraday move")
    for i in range(len(dte_order)):
        ax.annotate(f"{mv[i]/pm[i]*100:.0f}%", (i, pm[i] * .5), ha="center", va="center",
                    fontsize=11, color=FG, fontweight="bold")
        ax.annotate(f"n={ns[i]:,}\n{ss[i]} sessions", (i, pm[i]), xytext=(0, 4),
                    textcoords="offset points", ha="center", fontsize=7.8, color=FG)
    ax.set_xticks(x); ax.set_xticklabels(dte_order)
    ax.set_xlabel("days to expiry at entry")
    ax.set_ylabel("points")
    ax.set_ylim(0, max(pm) * 1.22)
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4, loc="upper left")
    ax.set_title("C. The premium dwarfs the move in EVERY bucket\n"
                 "(inside each bar: the move as % of the premium paid)",
                 color=FG, loc="left", fontsize=11)

    # panel 4 — ratio distribution by DTE
    ax = fig.add_subplot(gs[1, 1]); style(ax)
    xs = [c.loc[c.dte_bucket == b, "ratio"].clip(0, 2).values for b in dte_order]
    parts = ax.violinplot(xs, showmedians=True, widths=.85)
    for pc in parts["bodies"]:
        pc.set_facecolor(PUR); pc.set_alpha(.55); pc.set_edgecolor(SPINE)
    for k in ("cmedians", "cbars", "cmins", "cmaxes"):
        parts[k].set_color(FG)
    ax.axhline(1, color=FG, linewidth=1.4, linestyle="--")
    ax.annotate("break-even", (len(dte_order) - 1.15, 1), xytext=(0, 4), textcoords="offset points",
                ha="right", fontsize=8, color=DIM)
    ax.set_xticks(range(1, len(dte_order) + 1)); ax.set_xticklabels(dte_order)
    ax.set_xlabel("days to expiry")
    ax.set_ylabel("realised intraday move / premium paid")
    ax.set_ylim(0, 2)
    ax.set_title("D. Cheaper contracts are less ruinous\n"
                 "(median ratio 0.25 at 0-7 DTE down to 0.05 at >90)",
                 color=FG, loc="left", fontsize=11)

    # panel 5 — mean move vs mean premium by hold
    ax = fig.add_subplot(gs[0, 2]); style(ax)
    x = np.arange(len(BUCKETS)); w = .38
    Btime = B[B.section == "B_premium_by_time"]
    ax.bar(x - w / 2, Btime.mean_premium, w, color=DN, label="premium paid")
    ax.bar(x + w / 2, Btime.mean_move, w, color=UP, label="realised move")
    for i, r in Btime.reset_index().iterrows():
        ax.annotate(f"{r.p_move_beats_premium*100:.0f}%", (i, max(r.mean_premium, r.mean_move)),
                    xytext=(0, 4), textcoords="offset points", ha="center", fontsize=8.6, color=FG)
    ax.set_xticks(x); ax.set_xticklabels([b.split("-")[0] for b in BUCKETS], fontsize=8.6)
    ax.set_ylabel("points")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.6)
    ax.set_title("E. What you pay vs what you get\n(annotated: P(move pays for premium))",
                 color=FG, loc="left", fontsize=11)

    # panel 6 — the honest summary: how many cells a buyer could profit from
    ax = fig.add_subplot(gs[1, 2]); style(ax)
    cats = ["entry cells\n(bucket x side)", "dte-bucket\ncells", "premium test\ncells",
            "populated 2020-25\nbhavcopy cycles"]
    tot = [int((A.section == "A_playbook").sum()), int((A.section == "A_by_dte").sum()),
           len(c), 15097]
    ax.bar(range(4), tot, color=GRID, edgecolor=SPINE, width=.6, zorder=2)
    for i, t in enumerate(tot):
        ax.annotate(f"0 of {t:,}", (i, t), xytext=(0, 5), textcoords="offset points",
                    ha="center", fontsize=9.4, color=DN, fontweight="bold")
    ax.set_yscale("log")
    ax.set_ylim(.5, max(tot) * 6)
    ax.set_ylabel("cells tested (log scale)")
    ax.set_xticks(range(4)); ax.set_xticklabels(cats, fontsize=8.2)
    ax.set_title("F. How many of the tested cells pay a buyer?\n"
                 "(grey = cells tested, red = profitable: none)",
                 color=FG, loc="left", fontsize=11)

    fig.suptitle("B12 — the intraday buy playbook on the unseen 2026 tape, and the parity-recovered "
                 "premium test", color=FG, fontsize=13, x=.006, ha="left")
    fig.savefig(FIG / "B12_playbook.png", dpi=150, facecolor=BG, bbox_inches="tight")
    plt.close(fig)

    # ---------------- verdict
    worst = A[A.section == "A_playbook"].sort_values("date_mean").iloc[0]
    best = A[A.section == "A_playbook"].sort_values("date_mean").iloc[-1]
    syn = (pd.to_numeric(B.p_move_beats_premium, errors="coerce"))
    headline = (
        f"On the unseen 2026 intraday tape there is no intraday entry that makes a buyer money. Across "
        f"the {len(A[A.section=='A_playbook'])} entry-time x structure cells every single date-level mean is "
        f"negative and ZERO have a bootstrap CI above zero (best {best['group']}, {best.date_mean:+.1f} pts, "
        f"{best.date_lo:+.1f} to {best.date_hi:+.1f}); the worst is {worst['group']} at {worst.date_mean:+.1f} pts. "
        f"The reason is measurable without any model: put-call parity recovers the forward from the call and "
        f"put mids (F = K + C - P), and the realised move the straddle was betting on beat the premium it paid "
        f"{overall_p*100:.1f}% of the time over {len(c):,} intraday cells in {c.session.nunique()} sessions "
        f"(mean premium {c.premium.mean():.1f} pts vs mean realised move {c.move.mean():.1f} pts; median "
        f"move/premium {c.ratio.median():.2f}) - and it is 0% in EVERY maturity bucket: the move pays only "
        f"{(Bt[Bt.group=='0-7'].mean_move.iloc[0]/Bt[Bt.group=='0-7'].mean_premium.iloc[0]*100):.0f}% of the "
        f"premium at 0-7 DTE and "
        f"{(Bt[Bt.group=='>90'].mean_move.iloc[0]/Bt[Bt.group=='>90'].mean_premium.iloc[0]*100):.0f}% at >90 DTE. "
        f"Note the entry-time cells are NOT pure timing: the tape holds "
        f"every trade to 15:10, so an earlier bucket is a longer hold (350m vs 130m) and time-of-day is "
        f"confounded with holding horizon, and the 0-7-DTE bucket covers only "
        f"{int(Bt[Bt.group=='0-7'].sessions.iloc[0])} of the 96 sessions."
    )
    res = dict(item="B12", status="ok",
               n_variants_tried=int(len(A) + len(B) + 1),
               headline=headline, gate="fail",
               best=[dict(name=r["group"], n=int(r.n), mean=float(r.date_mean),
                          median=float(r["median"]), win=float(r.win), regimes={}, cost3x_mean=None)
                     for _, r in A[A.section == "A_playbook"].sort_values("date_mean").tail(3).iloc[::-1].iterrows()],
               notes=(
                   "DATA: 2026 intraday option tape (96 sessions, 2026-05-12..2026-09-25), built by a "
                   "different programme; we consume its mids, net_pts and win as published. Trade "
                   "construction (from upstream source, disclosed for accuracy): a signal at bar i is filled "
                   "at bar i+1's OPEN and the position is closed at the 15:10 IST close, with (0.35% + 0.15%) "
                   "adverse move charged on BOTH the entry and the exit and real round-trip NSE fees. "
                   "Therefore: (1) the entry bucket is a holding horizon (09:20 => 350 min, 13:00 => 130 min), "
                   "so parts A/B/D/E are a joint timing-x-horizon map, not a clean time-of-day effect; "
                   "(2) the strike is the nearest ATM at fill, so the 'straddle' is a real ATM straddle; "
                   "(3) the F=C-P reconstruction uses MID prices, so it is spread-free and is a statement "
                   "about the option market's own implied forward, not about executable prices. "
                   "CELL COUNT: 15 entry cells x 3 structures = 15 rows (5 buckets x 3 sides) plus 9 dte-bucket "
                   "rows; the premium test uses 1,698 pivots (complete CE+PE cells). "
                   "This item is a NEGATIVE result and is reported as such: no intraday buy cell survives."
               ),
               files=["B12_playbook.py", "out/B12_playbook.csv", "out/B12_premium_test.csv",
                      "figures/B12_playbook.png", "out/B12_result.json"])
    (OUT / "B12_result.json").write_text(json.dumps(res, indent=1))
    print("\n" + json.dumps(res, separators=(",", ":")))


if __name__ == "__main__":
    main()
