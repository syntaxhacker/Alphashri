#!/usr/bin/env python
"""Agent AA exploration: focused grid over the CRT variant space."""
import itertools
import json
import sys
import time

import numpy as np
import pandas as pd

import agent_AA_crt as A

D = {}
for key, path in A.FILES.items():
    D[key] = A.DataCache(path)


def ev(cfg):
    r = A.eval_variant(D, cfg, {})
    a = r["periods"]["IS_2025_2026"]
    b = r["periods"]["OOS_2022_2024"]
    return r, a, b


def stage1():
    """reference x invert x target x pen (market entry)."""
    rows = []
    refs = ["london", "asia", "prevday_rth", "4h", "1h"]
    for ref, pen, tgt, inv in itertools.product(refs, [0.5, 1.0, 2.0],
                                                ["opp", "half", "2r"], [False, True]):
        cfg = A.Config(f"{ref}_p{pen}_{tgt}_{int(inv)}", ref=ref, min_pen_atr=pen,
                       target=tgt, invert=inv)
        r, a, b = ev(cfg)
        rows.append(dict(cfg=cfg.name, inv=inv, ref=ref, pen=pen, tgt=tgt,
                         IS_n=a["n"], IS_avgR=a["avgR"], IS_pf=a["pf"], IS_t=a["t_stat"],
                         OOS_n=b["n"], OOS_avgR=b["avgR"], OOS_pf=b["pf"], OOS_t=b["t_stat"],
                         both=r["both_positive"], minR=r["min_avgR"]))
    df = pd.DataFrame(rows)
    df = df[(df.IS_n >= 40) & (df.OOS_n >= 40)]
    df = df.sort_values("minR", ascending=False)
    print(df.head(25).to_string())
    print("\nboth+:")
    print(df[df.both].to_string())
    df.to_csv("/tmp/opencode/agent_AA_stage1.csv", index=False)
    return df


def stage2():
    """session-ref refine: pen/disp/mss/target/entry."""
    rows = []
    for ref, pen, disp, mss, tgt, entry in itertools.product(
            ["london", "asia", "prevday_rth"],
            [1.0, 2.0], [0.0, 0.6], [0, 5],
            ["opp", "half", "2r"], ["market", "ce"]):
        cfg = A.Config(f"{ref}_p{pen}_d{disp}_m{mss}_{tgt}_{entry}", ref=ref,
                       min_pen_atr=pen, disp_mult=disp, mss_lb=mss, target=tgt,
                       entry=entry)
        r, a, b = ev(cfg)
        rows.append(dict(cfg=cfg.name, ref=ref, pen=pen, disp=disp, mss=mss, tgt=tgt,
                         entry=entry, IS_n=a["n"], IS_avgR=a["avgR"], IS_pf=a["pf"], IS_t=a["t_stat"],
                         OOS_n=b["n"], OOS_avgR=b["avgR"], OOS_pf=b["pf"], OOS_t=b["t_stat"],
                         both=r["both_positive"], minR=r["min_avgR"]))
    df = pd.DataFrame(rows)
    df = df[(df.IS_n >= 40) & (df.OOS_n >= 40)]
    df = df.sort_values("minR", ascending=False)
    print(df.head(30).to_string())
    print("\nboth+:")
    print(df[df.both].to_string())
    df.to_csv("/tmp/opencode/agent_AA_stage2.csv", index=False)
    return df


def stage3():
    """HTF ref refine incl invert + mss + pen + target."""
    rows = []
    for ref, pen, disp, mss, tgt, entry, inv in itertools.product(
            ["4h", "1h"],
            [1.0, 2.0], [0.0, 0.6], [0, 5],
            ["opp", "2r"], ["market"], [False, True]):
        cfg = A.Config(f"{ref}_p{pen}_d{disp}_m{mss}_{tgt}_{entry}_{int(inv)}", ref=ref,
                       min_pen_atr=pen, disp_mult=disp, mss_lb=mss, target=tgt,
                       entry=entry, invert=inv)
        r, a, b = ev(cfg)
        rows.append(dict(cfg=cfg.name, ref=ref, pen=pen, disp=disp, mss=mss, tgt=tgt,
                         inv=inv, IS_n=a["n"], IS_avgR=a["avgR"], IS_pf=a["pf"], IS_t=a["t_stat"],
                         OOS_n=b["n"], OOS_avgR=b["avgR"], OOS_pf=b["pf"], OOS_t=b["t_stat"],
                         both=r["both_positive"], minR=r["min_avgR"]))
    df = pd.DataFrame(rows)
    df = df[(df.IS_n >= 40) & (df.OOS_n >= 40)]
    df = df.sort_values("minR", ascending=False)
    print(df.head(30).to_string())
    print("\nboth+:")
    print(df[df.both].to_string())
    df.to_csv("/tmp/opencode/agent_AA_stage3.csv", index=False)
    return df


if __name__ == "__main__":
    t0 = time.time()
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    if which in ("all", "1"):
        print("===== STAGE 1 =====")
        stage1()
    if which in ("all", "2"):
        print("\n===== STAGE 2 =====")
        stage2()
    if which in ("all", "3"):
        print("\n===== STAGE 3 =====")
        stage3()
    print(f"\ndone {time.time()-t0:.0f}s")
