"""Grid 2: refine the cross-regime survivors (C-breakout, B-break15, A-fade)."""
import sys, json
sys.path.insert(0, "/tmp/opencode")
import numpy as np, pandas as pd
from agent_I_gaps import (Book, PATHS, run, metrics, nmonths, one_per_session,
                          prop_multi, sig_midnight, sig_ndog, evaluate)

Bs = {k: Book(v) for k, v in PATHS.items()}


def sig_onrange2(B, mode="breakout", sl_model="opp", sl_atr=0.35, rr=2.0,
                 min_on_atr=0.0, max_tod=960, dir_filter=0, buf_atr=0.05):
    """Overnight range. sl_model: opp (opposite ON extreme) | atr (entry +- sl_atr*atr)."""
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.onh[s]) or not np.isfinite(B.atr_d[s]):
            continue
        onh, onl, atr = B.onh[s], B.onl[s], B.atr_d[s]
        if (onh - onl) < min_on_atr * atr:
            continue
        trig = None
        if mode == "breakout":
            for t in range(a, b):
                if B.tod[t] > max_tod:
                    break
                if B.c[t] > onh + buf_atr * atr:
                    trig = (t + 1, 1)
                    break
                if B.c[t] < onl - buf_atr * atr:
                    trig = (t + 1, -1)
                    break
        elif mode == "sweep_rev":
            for t in range(a, b):
                if B.tod[t] > max_tod:
                    break
                if B.h[t] > onh and B.c[t] < onh:
                    trig = (t + 1, -1)
                    break
                if B.l[t] < onl and B.c[t] > onl:
                    trig = (t + 1, 1)
                    break
        if trig is None:
            continue
        ti, d = trig
        if ti >= b:
            continue
        if dir_filter and d != dir_filter:
            continue
        entry = B.o[ti]
        if sl_model == "opp":
            sl = onl if d == 1 else onh
        else:
            sl = entry - d * sl_atr * atr
        if (d == 1 and entry <= sl) or (d == -1 and entry >= sl):
            continue
        risk = abs(entry - sl)
        tp = entry + d * rr * risk
        out.append((ti, d, sl, tp, s))
    return out


def sig_mb(B, n=15, rr=2.0, min_dev_atr=0.0, sl_model="range", sl_atr=0.5,
           require_mo_side=True):
    """Midnight open bias + break of first n-min RTH range."""
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.mo[s]) or not np.isfinite(B.atr_d[s]):
            continue
        atr = B.atr_d[s]
        dev = B.rth_o[s] - B.mo[s]
        if abs(dev) < min_dev_atr * atr:
            continue
        bias = 1 if dev > 0 else -1
        w_hi, w_lo = -np.inf, np.inf
        for t in range(a, b):
            if B.tod[t] >= 570 + n:
                break
            w_hi = max(w_hi, B.h[t]); w_lo = min(w_lo, B.l[t])
        trig = None
        for t in range(a, b):
            if B.tod[t] < 570 + n:
                continue
            if bias == 1 and B.c[t] > w_hi:
                trig = t + 1; break
            if bias == -1 and B.c[t] < w_lo:
                trig = t + 1; break
        if trig is None or trig >= b:
            continue
        entry = B.o[trig]
        if sl_model == "range":
            sl = w_lo if bias == 1 else w_hi
        else:
            sl = entry - bias * sl_atr * atr
        if require_mo_side:
            if bias == 1 and entry < B.mo[s]:
                pass
        if (bias == 1 and entry <= sl) or (bias == -1 and entry >= sl):
            continue
        risk = abs(entry - sl)
        tp = entry + bias * rr * risk
        out.append((trig, bias, sl, tp, s))
    return out


def sig_ndog2(B, mode="fade", min_gap_atr=0.25, risk_atr=0.35, rr=2.0,
              max_tod=600, target_gap=False, require_rth_dir=False):
    """NDOG with an entry-time window (gap often fills early)."""
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.atr_d[s]):
            continue
        prev = None
        for p in range(s - 1, -1, -1):
            if not np.isnan(B.rth_c[p]):
                prev = p; break
        if prev is None:
            continue
        gap = B.rth_o[s] - B.rth_c[prev]
        atr = B.atr_d[s]
        if abs(gap) < min_gap_atr * atr:
            continue
        d = (-1 if gap > 0 else 1) if mode == "fade" else (1 if gap > 0 else -1)
        entry = B.rth_o[s]
        sl = entry - d * risk_atr * atr
        if target_gap:
            tp = B.rth_c[prev]
        else:
            tp = entry + d * rr * risk_atr * atr
        if (d == 1 and tp <= entry) or (d == -1 and tp >= entry):
            continue
        out.append((a, d, sl, tp, s))
    return out


print("== C overnight-range breakout refinement ==")
for sl_model, sl_atr in (("opp", 0), ("atr", 0.35), ("atr", 0.5)):
    for rr in (1.0, 1.5, 2.0, 3.0):
        evaluate(f"C-breakout sl={sl_model}{sl_atr} rr{rr}",
                 lambda B, sm=sl_model, sa=sl_atr, r=rr: sig_onrange2(B, "breakout", sm, sa, r), Bs)

print("\n== C filters ==")
for mo in (0.0, 0.5, 1.0):
    evaluate(f"C-breakout opp rr2 minON>={mo}atr",
             lambda B, m=mo: sig_onrange2(B, "breakout", "opp", 0, 2.0, min_on_atr=m), Bs)
for mt in (660, 720, 780, 960):
    evaluate(f"C-breakout opp rr2 maxTOD{mt}",
             lambda B, m=mt: sig_onrange2(B, "breakout", "opp", 0, 2.0, max_tod=m), Bs)
for d in (1, -1):
    evaluate(f"C-breakout opp rr2 dir{d}",
             lambda B, dd=d: sig_onrange2(B, "breakout", "opp", 0, 2.0, dir_filter=dd), Bs)

print("\n== B midnight-break refinement ==")
for n in (5, 15, 30, 60):
    for rr in (1.5, 2.0, 3.0):
        evaluate(f"B-mb n{n} slrange rr{rr}",
                 lambda B, nn=n, r=rr: sig_mb(B, nn, r, 0.0, "range"), Bs)
print("\n== B-mb atr stop ==")
for n in (15, 30):
    for rr in (2.0, 3.0):
        evaluate(f"B-mb n{n} sl.5atr rr{rr}",
                 lambda B, nn=n, r=rr: sig_mb(B, nn, r, 0.0, "atr", 0.5), Bs)

print("\n== A NDOG fade refinement ==")
for mg in (0.25, 0.5, 0.75):
    for rr in (1.5, 2.0, 3.0):
        evaluate(f"A-fade gap{mg} rr{rr}",
                 lambda B, m=mg, r=rr: sig_ndog2(B, "fade", m, 0.35, r), Bs)
for mg in (0.25, 0.5):
    evaluate(f"A-fade gap{mg} targetGAP",
             lambda B, m=mg: sig_ndog2(B, "fade", m, 0.35, 2.0, target_gap=True), Bs)
