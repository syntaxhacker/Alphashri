#!/usr/bin/env python
"""Robustness stress-test for the one both-regime-positive variant (London long-break)."""
import numpy as np
import pandas as pd
import agent_H_killzone as H

LONDON = H.LONDON


def trades_for(path, cfg):
    c = dict(H.BASE); c.update(cfg)
    df = H.build(H.load(path, c["tf"]))
    return H.simulate(df, c)


def subperiod(trades, label):
    if not trades:
        print(f"  {label:<16} EMPTY"); return
    R = np.array([t["R"] for t in trades])
    gross = np.array([t["grossR"] for t in trades])
    print(f"  {label:<16} n={len(R):>4}  avgR_net={R.mean():+.4f}  gross={gross.mean():+.4f}  "
          f"win={100*(R>0).mean():.1f}%  PF={R[R>0].sum()/max(-R[R<0].sum(),1e-9):.3f}")


def by_year(trades):
    df = pd.DataFrame(trades)
    df["yr"] = pd.to_datetime(df["date"]).dt.year
    for yr, g in df.groupby("yr"):
        R = g["R"].to_numpy()
        print(f"  {yr}             n={len(R):>4}  avgR_net={R.mean():+.4f}  "
              f"win={100*(R>0).mean():.1f}%  PF={R[R>0].sum()/max(-R[R<0].sum(),1e-9):.3f}")


def main():
    base = dict(window=LONDON, trigger="break", allow_shorts=False)
    for path in ["/tmp/opencode/duka_nq_1m.pkl", "/tmp/opencode/duka_nq_2022_2024.pkl"]:
        print(f"\n### {path.split('/')[-1]}")
        tr = trades_for(path, base)
        d = pd.DataFrame(tr); d["d"] = pd.to_datetime(d["date"])
        mid = d["d"].quantile(0.5)
        print("-- halves --")
        subperiod([t for t in tr if pd.Timestamp(t['date']) < mid], "first half")
        subperiod([t for t in tr if pd.Timestamp(t['date']) >= mid], "second half")
        print("-- by year --")
        by_year(tr)
        print("-- cost sensitivity (avgR net) --")
        for cr in (0.0, 0.05, 0.10, 0.15):
            c = dict(base); c["cost_r"] = cr
            t2 = trades_for(path, c)
            R = np.array([t["R"] for t in t2])
            print(f"  cost_r={cr:<5} n={len(R):>4} avgR_net={R.mean():+.4f}")
        print("-- neighbor params (net @0.05R) --")
        for name, extra in [
            ("target1.5", dict(target_R=1.5)), ("target2.5", dict(target_R=2.5)),
            ("target3.0", dict(target_R=3.0)),
            ("atr0.75", dict(atr_mult=0.75)), ("atr1.25", dict(atr_mult=1.25)),
            ("buf0.0", dict(buffer_atr=0.0)), ("buf0.25", dict(buffer_atr=0.25)),
            ("tf5", dict(tf=5)), ("2perday", dict(max_per_day=2)),
        ]:
            c = dict(base); c.update(extra)
            t2 = trades_for(path, c)
            R = np.array([t["R"] for t in t2]) if t2 else np.array([0.0])
            print(f"  {name:<10} n={len(t2):>4} avgR_net={R.mean():+.4f}")


if __name__ == "__main__":
    main()
