#!/usr/bin/env python3
"""Stress the real-premium premium-selling edge before believing it.

Checks, in order of how likely each is to break the result:
  1. COST SWEEP        - double and triple the half-spread + slippage.
  2. DROP-BEST         - remove the k most profitable cycles (luck check).
  3. REGIME LOCK       - every split must be positive on its own.
  4. BOOTSTRAP         - resample cycles for a 95% CI on the mean.
  5. TAIL              - worst cycle, worst 5, and the drawdown of the equity
                         curve of the best structure.
  6. SAMPLE-END NOTE   - the data starts 2020-04-13, i.e. AFTER the March-2020
                         crash, so the single worst short-vol event in the last
                         decade is NOT in this sample. Reported explicitly.

Writes reports/OPTIONS_REAL_5Y/out/robust.csv and robust.json.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from opteng import Panel  # noqa: E402
from run_real import REGIMES, cycles  # noqa: E402

OUT = Path(__file__).resolve().parent / "out"
FOCUS = [("sell_strangle_1s", 3), ("sell_strangle_2s", 3), ("sell_straddle", 3),
         ("sell_condor_1_2", 1), ("buy_straddle", 3), ("buy_call_atm", 5)]


def run(P: Panel, C: pd.DataFrame) -> list[dict]:
    rows = []
    for _, r in C.iterrows():
        st = P.structures(r["date"], r["expiry"])
        if not st:
            continue
        for name, legs in st.items():
            if legs is None:
                continue
            bl = P.build(r["date"], r["expiry"], legs)
            if bl is None:
                continue
            pnl = P.settle_pnl(r["expiry"], bl)
            if not np.isfinite(pnl):
                continue
            rows.append({"date": r["date"], "expiry": r["expiry"], "dte": r["dte"],
                         "target": r["target"], "regime": r["regime"],
                         "structure": name, "pnl": pnl})
    return rows


def boot(x: np.ndarray, n: int = 5000, seed: int = 11) -> tuple[float, float]:
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(x), size=(n, len(x)))
    m = x[idx].mean(axis=1)
    return float(np.quantile(m, 0.025)), float(np.quantile(m, 0.975))


def main() -> None:
    P = Panel()
    C = cycles(P)
    C["regime"] = C["date"].map(
        lambda d: next((n for n, a, b in REGIMES if pd.Timestamp(a) <= d <= pd.Timestamp(b)), "?"))
    base = pd.DataFrame(run(P, C))
    print(f"base trade rows {len(base)}")

    out, js = [], {"cost_sweep": {}, "focus": {}, "caveats": []}
    for mult in (1.0, 2.0, 3.0):
        P2 = Panel(half=0.0035 * mult, slip=0.0015 * mult)
        d = pd.DataFrame(run(P2, C))
        for (nm, tgt), g in d[(d.structure.isin([f[0] for f in FOCUS]))].groupby(
                ["structure", "target"]):
            out.append({"structure": nm, "target": tgt, "cost_mult": mult,
                        "n": len(g), "mean": g.pnl.mean(), "win": (g.pnl > 0).mean()})
        js["cost_sweep"][f"x{mult:g}"] = {
            nm: round(float(g[g.target == tgt].pnl.mean()), 2)
            for nm, tgt in FOCUS for g in [d[(d.structure == nm)]]
            if len(g[g.target == tgt])}

    print("\n=== 1. COST SWEEP (half-spread+slippage multiplier) ===")
    sw = pd.DataFrame(out)
    print(sw.pivot_table(index=["structure", "target"], columns="cost_mult",
                         values="mean").round(2).to_string())

    print("\n=== 2-4. FOCUS: drop-best, regime lock, bootstrap ===")
    for nm, tgt in FOCUS:
        g = base[(base.structure == nm) & (base.target == tgt)].sort_values("pnl")
        x = g.pnl.to_numpy()
        if not len(x):
            continue
        lo, hi = boot(x)
        drop2 = g.iloc[:len(x) - 2].pnl.mean()
        reg = {rn: round(float(g[g.regime == rn].pnl.mean()), 2) for rn, _, _ in REGIMES}
        rec = {"n": len(x), "mean": round(float(x.mean()), 2),
               "median": round(float(np.median(x)), 2),
               "win_pct": round(100 * float((x > 0).mean()), 1),
               "boot95": [round(lo, 2), round(hi, 2)],
               "mean_drop_best2": round(float(drop2), 2),
               "worst": round(float(x.min()), 2),
               "worst5_mean": round(float(np.sort(x)[:5].mean()), 2),
               "by_regime": reg,
               "all_regimes_positive": all(v > 0 for v in reg.values())}
        js["focus"][f"{nm}@{tgt}"] = rec
        print(f"{nm}@{tgt}: n={rec['n']} mean={rec['mean']:+.1f} "
              f"med={rec['median']:+.1f} win={rec['win_pct']}% "
              f"boot95={rec['boot95']} drop-best2={rec['mean_drop_best2']:+.1f} "
              f"worst={rec['worst']:.0f} worst5={rec['worst5_mean']:.0f} "
              f"regimes={reg} {'OK' if rec['all_regimes_positive'] else 'FAIL'}")

    # ---- 5. equity curve drawdown of the stable structure ----------------
    nm, tgt = "sell_strangle_1s", 3
    g = base[(base.structure == nm) & (base.target == tgt)].sort_values("date")
    eq = g.pnl.cumsum()
    dd = (eq - eq.cummax()).min()
    js["focus"]["equity_sell_strangle_1s@3"] = {
        "cycles": len(g), "total_pts": round(float(eq.iloc[-1]), 1),
        "max_dd_pts": round(float(dd), 1),
        "avg_pts_per_cycle": round(float(g.pnl.mean()), 2)}
    print(f"\n=== 5. equity {nm}@{tgt}: total {eq.iloc[-1]:+.0f} pts over "
          f"{len(g)} cycles, max drawdown {dd:.0f} pts ===")

    js["caveats"] = [
        "sample starts 2020-04-13: the March-2020 crash is OUT of sample, so the "
        "worst short-vol tail of the decade is not measured here",
        "settlement uses the bhavcopy SETTLE_PR of expiring rows, validated against "
        "intrinsic (median |last close - intrinsic| = 5.9 pts)",
        "entry is the real traded close shifted by a fixed 0.35%/side spread + "
        "0.15%/side slippage; no historical bid/ask series exists for these contracts",
        "held to expiry: no management, no stop, no gamma hedging",
    ]
    out_path = OUT / "robust.csv"
    pd.DataFrame(out).to_csv(out_path, index=False)
    (OUT / "robust.json").write_text(json.dumps(js, indent=2, default=str))
    print(f"\nwrote {out_path} and {OUT/'robust.json'}")


if __name__ == "__main__":
    sys.exit(main())
