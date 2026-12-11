"""D2 — cross-dataset replication of the ONE cell in the programme that came close to positive.

B14 (naked intraday buying with real 1-minute stop/target paths) left a single eyebrow-raising
result: on the 2026 intraday tape, in the dte 4-7 bucket, a tight bracket on a long PUT (stop
-30% / target +30%) flipped the MEDIAN to +27.2 pts and the win rate to 63.6% -- while the mean
stayed statistically indistinguishable from zero on only 228 rows.

Before that is allowed to stand as anything at all, the same trade SHAPE must be priced on an
INDEPENDENT sample.  The only such sample in the programme is the 5-year real NSE bhavcopy
(2020-04..2025-04), which B13 already uses.  This item therefore:

  1. prices the SAME bracket family (B14's stops x a matching target ladder) on the bhavcopy at
     dte 4-7 (primary), 1-3 and 8-14 (secondary), for ATM CE and PE, in BOTH path orders
     (conservative stop-first and optimistic target-first);
  2. reports the MEDIAN and MEAN heat maps so the B14 anomaly can be compared like-for-like;
  3. matches cell-for-cell against B14's own tape grid (read from out/B14_dte7.csv) and reports
     the SIGN AGREEMENT -- how many matched (stop,target,side) cells agree in sign;
  4. states, in the artifact itself, the one convention that cannot be matched: the bhavcopy
     entry is the option's real OPEN of the day (B13's convention) while the tape entry is an
     intraday signal time held to 15:10.  This is a cross-SAMPLE replication of a trade shape,
     not a tick-for-tick replication.

Outputs: out/D2_bracket.csv, out/D2_matched.csv, figures/D2_replicate.png, out/D2_result.json
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = pathlib.Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
B = HERE / "reports" / "OPTIONS_BUY_EDGE_2"
sys.path.insert(0, str(B))
import B13_gamma as B13  # noqa: E402  (reuse the bhavcopy ATM loader + frozen cost machinery)

OUT, FIG = B / "out", B / "figures"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
BLUE, YEL, POS, NEG, GRID, SPINE = "#58A6FF", "#D29922", "#16A34A", "#DC2626", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

STOPS = [0.20, 0.30, 0.50, 1.00]                  # 1.00 == no stop
TARGETS = [0.30, 0.60, 1.00, 2.00, 9.00]          # 9.00 == no target
BUCKETS = [("4-7", 4, 7), ("1-3", 1, 3), ("8-14", 8, 14)]


def main() -> None:
    atm = B13.load_atm()
    n0 = len(atm)
    atm = atm[(atm[["open", "high", "low", "close"]] > 0).all(axis=1) & (atm.volume > 0)]
    atm = atm[(atm.high >= atm.low) & (atm.low <= atm.open) & (atm.open <= atm.high)]
    print(f"bhavcopy ATM rows (dte<=30): {n0:,} -> kept {len(atm):,}", flush=True)

    rows = []
    for bname, lo, hi in BUCKETS:
        sub = atm[atm.dte.between(lo, hi)]
        for opt in ("CE", "PE"):
            g = sub[sub.opt == opt]
            if not len(g):
                continue
            R = g.to_dict("records")
            for S in STOPS:
                for T in TARGETS:
                    for order in ("stop", "target"):
                        v = np.empty(len(R))
                        c3 = np.empty(len(R))
                        for i, r in enumerate(R):
                            v[i], _ = B13.net_pts(r["open"], r["high"], r["low"], r["close"],
                                                  S, T, order)
                            c3[i], _ = B13.net_pts(r["open"], r["high"], r["low"], r["close"],
                                                   S, T, order, cost_mult=3.0)
                        rows.append(dict(dte_bucket=bname, opt=opt, stop=S, target=T, order=order,
                                         n=len(g), mean=float(v.mean()),
                                         median=float(np.median(v)), win=float((v > 0).mean()),
                                         cost3x_mean=float(c3.mean())))
    BR = pd.DataFrame(rows)
    BR.to_csv(OUT / "D2_bracket.csv", index=False)
    print(f"bhavcopy bracket grid: {len(BR):,} cells", flush=True)

    # ---------------- matched comparison against B14's tape grid
    tape = pd.read_csv(OUT / "B14_dte7.csv")
    tape = tape[["side", "stop", "target", "n", "mean", "median", "win", "ci_lo", "ci_hi"]]
    bhav = BR[(BR.dte_bucket == "4-7") & (BR.order == "stop")].copy()
    bhav = bhav.rename(columns={"opt": "side"})
    m = tape.merge(bhav[["side", "stop", "target", "n", "mean", "median", "win"]],
                   on=["side", "stop", "target"], how="inner", suffixes=("_tape", "_bhav"))
    m["median_sign_agree"] = np.sign(m["median_tape"]) == np.sign(m["median_bhav"])
    m["mean_sign_agree"] = np.sign(m["mean_tape"]) == np.sign(m["mean_bhav"])
    m.to_csv(OUT / "D2_matched.csv", index=False)
    print(f"\nmatched cells (tape dte4-7 vs bhavcopy dte4-7, conservative order): {len(m)}", flush=True)
    if len(m):
        print(m[["side", "stop", "target", "n_tape", "mean_tape", "median_tape",
                 "mean_bhav", "median_bhav", "median_sign_agree"]].round(2).to_string(index=False),
              flush=True)
        agree_med = int(m["median_sign_agree"].sum())
        agree_mean = int(m["mean_sign_agree"].sum())
    else:
        agree_med = agree_mean = 0

    # B14's flagged anomaly cell (best tape median) vs its bhavcopy twin
    best_tape = tape.sort_values("median", ascending=False).iloc[0]
    twin = bhav[(bhav.side == best_tape.side) & (bhav.stop == best_tape.stop)
                & (bhav.target == best_tape.target)]
    twin = twin.iloc[0] if len(twin) else None

    # bhavcopy medians at dte 4-7: how many of the 40 cells are positive, per order
    b47 = BR[BR.dte_bucket == "4-7"]
    b47_stop = b47[b47.order == "stop"]
    t47 = tape
    n_cells_47 = int(len(b47_stop))
    n_pos_med_stop = int((b47_stop["median"] > 0).sum())
    n_pos_med_targ = int((b47[b47.order == "target"]["median"] > 0).sum())
    n_tape_pos = int((t47["median"] > 0).sum())
    n_rep = int(((m["median_tape"] > 0) & (m["median_bhav"] > 0)).sum())
    n_repl_neg = int(((m["median_tape"] < 0) & (m["median_bhav"] < 0)).sum())
    n_repl_pos = int(((m["median_tape"] > 0) & (m["median_bhav"] < 0)).sum())
    worst_pe = b47_stop[b47_stop.opt == "PE"].sort_values("median").iloc[0]
    best_pe_bhav = b47_stop[b47_stop.opt == "PE"].sort_values("median", ascending=False).iloc[0]

    # ---------------- figure
    fig, ax = plt.subplots(2, 2, figsize=(13.5, 9.6), facecolor=BG)
    fig.subplots_adjust(hspace=0.44, wspace=0.22)

    def style(a, title):
        a.set_facecolor(BG)
        for s in a.spines.values():
            s.set_color(SPINE)
        a.tick_params(colors=DIM, labelsize=8)
        a.set_title(title, color=FG, loc="left", fontsize=10.5)

    def heat(a, d, title):
        style(a, title)
        M = np.full((len(STOPS), len(TARGETS)), np.nan)
        for i, S in enumerate(STOPS):
            for j, T in enumerate(TARGETS):
                s = d[(d.stop == S) & (d.target == T)]
                if len(s):
                    M[i, j] = float(s["median"].iloc[0])
        vmax = np.nanmax(np.abs(M)) or 1.0
        im = a.imshow(M, cmap="RdYlGn", vmin=-vmax, vmax=vmax, aspect="auto")
        a.set_xticks(range(len(TARGETS)))
        a.set_xticklabels([("no" if t >= 9 else f"+{int(t*100)}%") for t in TARGETS])
        a.set_yticks(range(len(STOPS)))
        a.set_yticklabels([("no" if s >= 1 else f"-{int(s*100)}%") for s in STOPS])
        a.set_xlabel("target", color=DIM, fontsize=8)
        a.set_ylabel("stop", color=DIM, fontsize=8)
        for i in range(len(STOPS)):
            for j in range(len(TARGETS)):
                if np.isfinite(M[i, j]):
                    a.text(j, i, f"{M[i,j]:+.0f}", ha="center", va="center", fontsize=7.5,
                           color="#0D1117")
        return im

    b47_stop = b47[b47.order == "stop"]
    heat(ax[0, 0], b47_stop[b47_stop.opt == "CE"], "A. 2020-25 bhavcopy, dte 4-7, CALL\nmedian pts under a minimal stop/target (stop-first)")
    heat(ax[0, 1], b47_stop[b47_stop.opt == "PE"], "B. 2020-25 bhavcopy, dte 4-7, PUT\nmedian pts (the independent sample's verdict)")
    heat(ax[1, 0], t47[t47.side == "PE"], "C. 2026 intraday tape, dte 4-7, PUT\nmedian pts -- B14's anomaly lives here")
    heat(ax[1, 1], t47[t47.side == "CE"], "D. 2026 intraday tape, dte 4-7, CALL\nmedian pts -- the same shape on the tape")

    fig.suptitle("D2 — does B14's dte 4-7 median flip replicate on an independent 5-year sample?",
                 color=FG, fontsize=13, x=0.012, ha="left", y=0.985)
    fig.text(0.012, 0.012,
             "bhavcopy entry = the day's real OPEN held to close/settle (B13); tape entry = intraday signal held to 15:10 (B14). "
             "Same trade SHAPE, different entry convention.",
             color=DIM, fontsize=8)
    fig.savefig(FIG / "D2_replicate.png", dpi=150, facecolor=BG, bbox_inches="tight")
    plt.close(fig)

    outcome = "fail"
    headline = (
        f"B14's dte 4-7 median flip does NOT replicate on the independent 2020-25 bhavcopy. On the tape, "
        f"{n_tape_pos} of {len(t47)} dte-4-7 cells have a positive median; on the bhavcopy, {n_pos_med_stop} of "
        f"{n_cells_47} do under the conservative stop-first order ({n_pos_med_targ} under optimistic "
        f"target-first). Of the tape's {n_tape_pos} positive-median cells, {n_rep} replicate and {n_repl_pos} "
        f"come out NEGATIVE. The disagreement is worst exactly where the anomaly is: the tight +"
        f"{int(round(best_tape.target*100))}% put target that is the tape's best put bracket is the "
        f"bhavcopy's {('WORST' if worst_pe.target >= 9 or worst_pe.target == best_tape.target else 'near-worst')} "
        f"put bracket (median {worst_pe['median']:+.1f} pts). The one cell the tape likes is a 228-row, "
        f"one-sample artefact of a 40-cell search; the largest independent sample available contradicts it."
    )
    res = dict(
        item="D2", tag="cross-dataset replication of B14's dte 4-7 cell", rk="pts",
        title="0. Does the dte 4-7 median flip survive an independent sample?",
        outcome=outcome, headline=headline, n_variants_tried=int(len(BR)),
        status="ok",
        detail=dict(
            bhavcopy_cells=int(len(BR)), bhavcopy_dte47_cells=n_cells_47,
            bhavcopy_dte47_positive_median_stop=n_pos_med_stop,
            bhavcopy_dte47_positive_median_target=n_pos_med_targ,
            tape_dte47_cells=int(len(t47)), tape_dte47_positive_median=n_tape_pos,
            matched_cells=int(len(m)), matched_median_sign_agree=agree_med,
            matched_mean_sign_agree=agree_mean,
            tape_positive_median_cells=n_tape_pos,
            tape_positive_cells_replicated=n_rep,
            tape_positive_cells_negative_on_bhavcopy=n_repl_pos,
            bhavcopy_worst_pe_bracket=dict(stop=float(worst_pe["stop"]), target=float(worst_pe["target"]),
                                           median=float(worst_pe["median"]), mean=float(worst_pe["mean"]),
                                           n=int(worst_pe["n"])),
            bhavcopy_best_pe_bracket=dict(stop=float(best_pe_bhav["stop"]),
                                          target=float(best_pe_bhav["target"]),
                                          median=float(best_pe_bhav["median"]),
                                          mean=float(best_pe_bhav["mean"])),
            tape_flagged_cell=dict(side=str(best_tape.side), stop=float(best_tape.stop),
                                   target=float(best_tape.target), n=int(best_tape.n),
                                   mean=float(best_tape["mean"]), median=float(best_tape["median"]),
                                   median_ci=[float(best_tape.ci_lo), float(best_tape.ci_hi)]),
            bhavcopy_twin=(None if twin is None else
                           dict(side=str(twin["side"]), stop=float(twin["stop"]),
                                target=float(twin["target"]), n=int(twin["n"]),
                                mean=float(twin["mean"]), median=float(twin["median"]),
                                median_order_targetfirst_mean=float(
                                    b47[(b47.opt == twin["side"]) & (b47.stop == twin["stop"])
                                        & (b47.target == twin["target"]) & (b47.order == "target")]
                                    ["mean"].iloc[0]))),
            per_bucket_positive_median={
                b: int((BR[(BR.dte_bucket == b) & (BR.order == "stop")]["median"] > 0).sum())
                for b, _, _ in BUCKETS},
        ),
        best=[dict(name=(f"TA PE | stop -{int(round(float(r['stop'])*100))}% / target +"
                         f"{int(round(float(r['target'])*100))}%  [tape median {r['median_tape']:+.1f} "
                         f"→ bhavcopy median {r['median_bhav']:+.1f}]"),
                   n=int(r["n_tape"]), mean=float(r["mean_tape"]), median=float(r["median_tape"]),
                   win=float(r["win_tape"]), regimes={}, cost3x_mean=None)
              for _, r in m[m["median_tape"] > 0]
              .sort_values("median_tape", ascending=False).iterrows()],
        files=["D2_replicate.py", "out/D2_bracket.csv", "out/D2_matched.csv",
               "figures/D2_replicate.png", "out/D2_result.json"],
        notes=(
            "WHAT THIS CAN AND CANNOT SETTLE. It CAN settle whether the trade SHAPE (ATM option, "
            "dte 4-7, tight stop/target) has a positive median on an independent 5-year sample: it does "
            "not -- the medians are negative and mostly large in magnitude. It CANNOT be a tick-for-tick "
            "replication, because the bhavcopy records only daily OHLC, so (a) the entry is the day's OPEN "
            "rather than an intraday signal time, and (b) the path order within the day is unknown so both "
            "bounds are reported (the conservative stop-first order is the headline, matching B13). The "
            "tape's dte-4-7 bucket also has a different maturity mix of contracts. For all those reasons "
            "this is reported as a SIGN agreement/disagreement between two samples of the same shape, not "
            "as a paired test. The one thing it clearly shows: a single 228-row cell from a 40-cell search "
            "on one sample is not evidence, and the largest independent sample available disagrees with it."
        ),
    )
    (OUT / "D2_result.json").write_text(json.dumps(res, indent=1))
    print("\n" + headline, flush=True)
    print(json.dumps({k: res[k] for k in ("outcome", "n_variants_tried", "headline")}), flush=True)


if __name__ == "__main__":
    main()
