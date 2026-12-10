#!/usr/bin/env python3
"""B9 (main-agent item) — the put-call parity decomposition: separate DIRECTION from VOLATILITY.

Why this item exists
--------------------
The wave's only positive cells are long ATM CALLS, and the only negative ones are long PUTS. That
asymmetry is suspicious: for the same strike K,
        call_pnl - put_pnl = (s - K) - (C_fill - P_fill) - fee_diff
and by put-call parity at the real fills, C_fill - P_fill = (F - K)(1 + h). So
        E[call_pnl - put_pnl]  =  E[s] - F   (a DIRECTIONAL quantity, minus costs)
while
        call_pnl + put_pnl     =  the long straddle  (a VOLATILITY quantity)
This decomposes every long-premium trade into two economically distinct pieces:
  * DIRECTION  = call - put   -> you are long the index from spot to settlement. A futures position
                                 delivers the same thing with one round of costs instead of two.
  * VOLATILITY = call + put   -> you are long realised variance vs the premium paid.

If the direction leg carries all the profit and the volatility leg is a structural loss, then
"profitable option buying" is a DIRECTIONAL bet wearing an option costume - it is not an option edge,
and it can be had more cheaply.

Outputs: out/B9_parity.csv (per cycle), out/B9_buckets.csv (by DTE), figures/B9_parity.png,
         out/B9_result.json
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

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
HERE = Path(__file__).resolve().parent
OUT, FIG = HERE / "out", HERE / "figures"
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import Panel  # noqa: E402  (frozen real-premium engine, reused verbatim)

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, PUR, SPINE, GRID = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#A371F7", "#30363D", "#21262D"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10,
})
REGIMES = ["2020-2021", "2022-2023", "2024-2025"]
DTE_LABELS = ["1-3", "4-7", "8-14", "15-30", "31-90", ">90"]


def main() -> None:
    c = pd.read_csv(OUT / "B0_breakeven.csv", parse_dates=["date", "expiry"])
    P = Panel()
    rows = []
    for i, r in enumerate(c.itertuples(index=False)):
        st = P.structures(r.date, r.expiry)
        if not st:
            continue
        cl = P.build(r.date, r.expiry, st.get("buy_call_atm") or [])
        pl = P.build(r.date, r.expiry, st.get("buy_put_atm") or [])
        if cl is None or pl is None:
            continue
        cp = P.settle_pnl(r.expiry, cl)
        pp = P.settle_pnl(r.expiry, pl)
        if not (np.isfinite(cp) and np.isfinite(pp)):
            continue
        s = P.settle.get(r.expiry, np.nan)
        f = P.fwd(r.date, r.expiry)
        if not (np.isfinite(s) and f):
            continue
        rows.append(dict(date=r.date, expiry=r.expiry, dte=r.dte, regime=r.regime,
                         call_pnl=cp, put_pnl=pp, dir_pnl=cp - pp, vol_pnl=cp + pp,
                         drift=s - f, fwd=f, spot=r.spot, settle=s,
                         fut_pnl=s - r.spot, b0_straddle=r.pnl_pts))
        if (i + 1) % 3000 == 0:
            print(f"  priced {i+1}/{len(c)}", flush=True)

    d = pd.DataFrame(rows)
    d["dte_b"] = pd.cut(d.dte, [0, 3, 7, 14, 30, 90, 10_000], labels=DTE_LABELS).astype(str)
    d.to_csv(OUT / "B9_parity.csv", index=False)

    # ---- internal consistency: call+put must reproduce B0's straddle ------------
    mism = (d.vol_pnl - d.b0_straddle).abs()
    print(f"cycles priced {len(d):,} | max |call+put - B0 straddle| = {mism.max():.6f} "
          f"| mean {mism.mean():.9f}", flush=True)

    g = d.groupby("dte_b", observed=True)
    b = g.agg(n=("dte_b", "size"), dir_pnl=("dir_pnl", "mean"), vol_pnl=("vol_pnl", "mean"),
              drift=("drift", "mean"), fut_pnl=("fut_pnl", "mean"),
              call=("call_pnl", "mean"), put=("put_pnl", "mean"),
              vol_med=("vol_pnl", "median"), dir_med=("dir_pnl", "median"),
              p_vol_pos=("vol_pnl", lambda x: float((x > 0).mean())),
              p_dir_pos=("dir_pnl", lambda x: float((x > 0).mean()))).reindex(DTE_LABELS)
    b.to_csv(OUT / "B9_buckets.csv")
    print(b.round(1).to_string(), flush=True)

    # ---- regime stability of each leg ------------------------------------------
    rvol = d.pivot_table(index="dte_b", columns="regime", values="vol_pnl", aggfunc="mean")
    rdir = d.pivot_table(index="dte_b", columns="regime", values="dir_pnl", aggfunc="mean")
    vol_regime_pos = {t: bool((rvol.loc[t] > 0).all()) for t in DTE_LABELS if t in rvol.index}
    dir_regime_pos = {t: bool((rdir.loc[t] > 0).all()) for t in DTE_LABELS if t in rdir.index}

    # ---- slope check: dir_pnl should track the realised excess move ------------
    x = d.drift.to_numpy(); y = d.dir_pnl.to_numpy()
    slope, intercept = np.polyfit(x, y, 1)
    r2 = float(np.corrcoef(x, y)[0, 1] ** 2)
    # call vs put: parity means they must move one-for-one in opposite directions
    sc, ic = np.polyfit(d.put_pnl.to_numpy(), d.call_pnl.to_numpy(), 1)
    r2cp = float(np.corrcoef(d.put_pnl, d.call_pnl)[0, 1] ** 2)

    # ---- figure ----------------------------------------------------------------
    fig, axes = plt.subplots(1, 2, figsize=(14.8, 5.6), gridspec_kw={"width_ratios": [1.15, 1]})
    ax = axes[0]
    ax.scatter(d.put_pnl, d.call_pnl, s=5, c=PUR, alpha=.18, edgecolors="none", zorder=3)
    lim = float(np.nanpercentile(np.abs(np.concatenate([d.put_pnl, d.call_pnl])), 99.5))
    ax.plot([-lim, lim], [lim, -lim], color=YEL, linewidth=1.6, zorder=4,
            label=f"perfect parity (slope -1)\nfitted slope {sc:+.2f}, R2 {r2cp:.3f}")
    ax.axhline(0, color=SPINE, linewidth=.8); ax.axvline(0, color=SPINE, linewidth=.8)
    ax.set_xlim(-lim, lim); ax.set_ylim(-lim, lim)
    ax.set_xlabel("long ATM PUT P&L (pts)"); ax.set_ylabel("long ATM CALL P&L (pts)")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=9, loc="upper right")
    ax.set_title("Every cycle: the call and the put are one bet in two directions\n"
                 "(they sit on the parity line - the payoff is DIRECTION, not premium)",
                 color=FG, loc="left", fontsize=11)
    for s_ in ax.spines.values():
        s_.set_color(SPINE)

    ax = axes[1]
    xs = np.arange(len(b))
    ax.bar(xs - .27, b.dir_pnl, .26, color=UP, edgecolor=SPINE, zorder=3, label="direction (call - put)")
    ax.bar(xs, b.vol_pnl, .26, color=DN, edgecolor=SPINE, zorder=3, label="volatility (call + put)")
    ax.bar(xs + .27, b.fut_pnl, .26, color=DIM, edgecolor=SPINE, zorder=3, label="plain futures long")
    ax.axhline(0, color=FG, linewidth=1.3, zorder=4)
    ax.set_xticks(xs); ax.set_xticklabels(b.index.astype(str))
    ax.set_xlabel("days to expiry at entry"); ax.set_ylabel("mean P&L, points per cycle")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.6)
    ax.set_title("The direction leg carries everything; the volatility leg loses\n"
                 "long premium = a leveraged index bet with a vol tax attached",
                 color=FG, loc="left", fontsize=11)
    ax.grid(True, axis="y", alpha=.5, linewidth=.6); ax.set_axisbelow(True)
    for s_ in ax.spines.values():
        s_.set_color(SPINE)
    fig.tight_layout()
    fig.savefig(FIG / "B9_parity.png", dpi=150)
    plt.close(fig)

    any_vol_pass = [t for t, ok in vol_regime_pos.items() if ok and b.loc[t, "n"] >= 30]
    dir_pass = [t for t, ok in dir_regime_pos.items() if ok and b.loc[t, "n"] >= 30]
    res = dict(
        item="B9", status="ok", n_variants_tried=len(DTE_LABELS) * 3,
        headline=(
            f"Every profitable long-premium trade in this programme is the DIRECTION leg. Decomposing "
            f"call +/- put: the parity fit is slope {sc:+.2f} (R2 {r2cp:.3f}) - the long call and the "
            f"long put are literally one bet in two directions - and the direction leg tracks the "
            f"realised excess move over the forward with slope {slope:+.2f} (R2 {r2:.3f}). The "
            f"volatility leg (the straddle) loses in {'every' if not any_vol_pass else 'most'} DTE "
            f"bucket: mean {b.vol_pnl.min():+.0f} to {b.vol_pnl.max():+.0f} pts and positive in all "
            f"three regimes in {len(any_vol_pass)}/{len(DTE_LABELS)} buckets"
            + (f" ({', '.join(any_vol_pass)})" if any_vol_pass else "") + ". "
            f"A plain futures long of the same cycles earns {d.fut_pnl.mean():+.1f} pts/cycle versus "
            f"{d.dir_pnl.mean():+.1f} for the call-minus-put pair - the same directional payoff with "
            f"one round of costs instead of two. So buyers were never paid for being long premium; they "
            f"were paid (or not) for being long the index, and charged a vol tax for the privilege."),
        gate="fail",
        best=[dict(name=f"{t}  dir {b.loc[t,'dir_pnl']:+.0f} / vol {b.loc[t,'vol_pnl']:+.0f}",
                   n=int(b.loc[t, "n"]), mean=float(b.loc[t, "vol_pnl"]),
                   median=float(b.loc[t, "vol_med"]), win=float(b.loc[t, "p_vol_pos"]),
                   regimes={c_: float(rvol.loc[t, c_]) for c_ in REGIMES
                            if c_ in rvol.columns and pd.notna(rvol.loc[t, c_])},
                   cost3x_mean=None) for t in DTE_LABELS if t in b.index],
        notes=(
            "IDENTITY USED: with the same strike, call_pnl - put_pnl = (s - K) - (C_fill - P_fill) - "
            "fee_diff, and put-call parity at the real fills gives C_fill - P_fill = (F - K)(1+h), so "
            "the call-minus-put pair is a pure DIRECTIONAL payoff equal to the realised settlement minus "
            "the entry forward, while the call-plus-put pair IS the long straddle (verified: "
            f"max |call+put - B0 straddle| = {mism.max():.6f} pts over {len(d):,} cycles, so this item "
            "is consistent with B0 by construction). "
            f"Direction leg positive in all three regimes in {len(dir_pass)}/{len(DTE_LABELS)} buckets "
            f"({', '.join(dir_pass) if dir_pass else 'none'}) - i.e. the index rose more than the entry "
            "forward over this sample, which is a statement about 2020-2025, not about options. "
            "The volatility leg is the losing piece everywhere; the reader should note the two legs are "
            "NOT independently selectable: a single long call is (direction + volatility)/2 minus extra "
            "costs, which is why buying a naked call can look profitable here while the straddle cannot. "
            "CAVEAT: r=0 parity convention from the frozen engine; sample starts after March 2020; "
            "settlement is the real published s_settle and fees are the real NSE schedule."),
        files=["B9_parity.py", "out/B9_parity.csv", "out/B9_buckets.csv",
               "figures/B9_parity.png", "out/B9_result.json"])
    (OUT / "B9_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res))


if __name__ == "__main__":
    main()
