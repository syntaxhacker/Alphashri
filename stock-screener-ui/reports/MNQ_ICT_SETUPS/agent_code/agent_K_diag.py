#!/usr/bin/env python
"""Diagnostics for Agent K iFVG winner: CI, entry-time clustering, outlier
dependence, and a random-zone PLACEBO control (same count, random entry)."""
import json
import numpy as np
import pandas as pd
import agent_K_ifvg as K

FILES = K.FILES
DATA = {}
for key, path in FILES.items():
    df = K.load_1m(path)
    DATA[key] = df
    tf = K.resample_tf(df, 1)
    K.DATA[key] = {"df": df, "tf": {1: tf}, "fvg": {1: {k2: K.detect_fvgs(tf, k2) for k2 in ("bull", "bear")}}}

CORE = K.Config("core", tf=1, gap_frac=0.0003, entry="limit", sl_mode="zone",
                sl_pad_frac=0.0002, tp_R=2.0, disp_mult=1.7, kz="ny")
PYR = K.Config("pyr", tf=1, gap_frac=0.0002, entry="limit", sl_mode="zone",
               sl_pad_frac=0.0002, tp_R=1.5, disp_mult=1.7, kz="ny",
               inv_pad_frac=0.0002, retest_wait=30, max_trades_day=5, cooldown_min=0)
PYREMA = K.Config("pyrema", tf=1, gap_frac=0.0002, entry="limit", sl_mode="zone",
                  sl_pad_frac=0.0002, tp_R=1.5, disp_mult=1.7, kz="ny",
                  inv_pad_frac=0.0002, retest_wait=30, max_trades_day=5,
                  cooldown_min=0, trend="ema200")

def bootstrap_ci(R, n=2000, seed=0):
    rng = np.random.default_rng(seed)
    R = np.asarray(R)
    means = [rng.choice(R, size=len(R), replace=True).mean() for _ in range(n)]
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))

def diag(cfg):
    print(f"\n##### {cfg.name} #####")
    for key in FILES:
        df = DATA[key]
        tf, fvgs = K.get_tf_and_fvgs(key, cfg.tf)
        tr = K.run(df, K.generate(df, tf, cfg, fvgs), cfg)
        m = K.metrics(tr)
        lo, hi = bootstrap_ci(tr["R"].values)
        hours = pd.to_datetime(tr["entry_time"]).dt.hour.value_counts().sort_index()
        print(f"[{key}] n={m['n']} avgR={m['avgR']:+.4f} PF={m['pf']} "
              f"win={m['win_pct']}% CI95=({lo:+.4f},{hi:+.4f})")
        print(f"    sides: {tr['side'].value_counts().to_dict()}  "
              f"median rdist={tr['rdist'].median():.1f}pt  "
              f"max win R={tr['R'].max():.2f}  max loss R={tr['R'].min():.2f}")
        print(f"    top5 R sum={tr['R'].nlargest(5).sum():.2f} of total {tr['R'].sum():.2f}")
        print(f"    entry hours ET: {hours.to_dict()}")
        # drop best 5% and recompute
        cut = tr["R"].quantile(0.95)
        print(f"    avgR ex-top5%: {tr.loc[tr['R']<cut,'R'].mean():+.4f}  "
              f"avgR ex-bottom5%: {tr.loc[tr['R']>tr['R'].quantile(0.05),'R'].mean():+.4f}")
    return

for cfg in (CORE, PYR, PYREMA):
    diag(cfg)

# ---- PLACEBO: random LONG/SHORT entries at random times, 2R target, 0.5% SL ----
print("\n##### PLACEBO (random entries, same freq) #####")
rng = np.random.default_rng(7)
for key in FILES:
    df = DATA[key]
    o1 = df["open"].values; h1 = df["high"].values; l1 = df["low"].values; c1 = df["close"].values
    n1 = len(df)
    idx = df.index
    mins = (idx.hour * 60 + idx.minute).values
    sday = np.array(K.session_day(idx))
    kzw = [(8 * 60 + 30, 11 * 60)]
    sample = np.where([any(a <= m < b for a, b in kzw) for m in mins])[0]
    pick = rng.choice(sample, size=2000, replace=False)
    Rs = []
    last = -10**9
    for p in sorted(pick):
        if p <= last:
            continue
        side = "long" if rng.random() < 0.5 else "short"
        entry = float(o1[p]); rd = 0.005 * entry
        stop = entry - rd if side == "long" else entry + rd
        target = entry + 2 * rd if side == "long" else entry - 2 * rd
        ex = None; exi = p
        for j in range(p, min(p + 240, n1)):
            if side == "long":
                if l1[j] <= stop: ex = stop; exi = j; break
                if h1[j] >= target: ex = target; exi = j; break
            else:
                if h1[j] >= stop: ex = stop; exi = j; break
                if l1[j] <= target: ex = target; exi = j; break
        if ex is None:
            exi = min(p + 239, n1 - 1); ex = float(c1[exi])
        raw = ((ex - entry) if side == "long" else (entry - ex)) / rd
        Rs.append(raw - 0.03); last = exi
    Rs = np.array(Rs)
    print(f"[{key}] placebo n={len(Rs)} avgR={Rs.mean():+.4f} "
          f"win={100*np.mean(Rs>0):.1f}% PF={Rs[Rs>0].sum()/-Rs[Rs<0].sum():.3f}")
