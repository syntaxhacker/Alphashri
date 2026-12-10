"""Grid 3: robustness of the cross-regime survivors + controls + prop eval."""
import sys, json
sys.path.insert(0, "/tmp/opencode")
import numpy as np, pandas as pd
from agent_I_gaps import Book, PATHS, run, metrics, nmonths, one_per_session, prop_multi

Bs = {k: Book(v) for k, v in PATHS.items()}


def sig_mb(B, n=30, rr=2.0, min_dev_atr=0.0, sl_model="range", sl_atr=0.5,
           align=0, bias_mode="mo", max_tod=960):
    """Midnight-open bias + break of first n-min RTH range.
    align=1 -> only trade when break direction == bias (default).
    bias_mode 'none' -> take any break direction (control)."""
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.atr_d[s]):
            continue
        atr = B.atr_d[s]
        if bias_mode == "mo":
            if not np.isfinite(B.mo[s]):
                continue
            dev = B.rth_o[s] - B.mo[s]
            if abs(dev) < min_dev_atr * atr:
                continue
            bias = 1 if dev > 0 else -1
        elif bias_mode == "long":
            bias = 1
        elif bias_mode == "short":
            bias = -1
        else:
            bias = 0
        w_hi, w_lo = -np.inf, np.inf
        for t in range(a, b):
            if B.tod[t] >= 570 + n:
                break
            w_hi = max(w_hi, B.h[t]); w_lo = min(w_lo, B.l[t])
        trig = None
        for t in range(a, b):
            if B.tod[t] > max_tod:
                break
            if B.tod[t] < 570 + n:
                continue
            if bias == 1:
                if B.c[t] > w_hi:
                    trig = (t + 1, 1); break
            elif bias == -1:
                if B.c[t] < w_lo:
                    trig = (t + 1, -1); break
            else:
                if B.c[t] > w_hi:
                    trig = (t + 1, 1); break
                if B.c[t] < w_lo:
                    trig = (t + 1, -1); break
        if trig is None or trig[0] >= b:
            continue
        ti, d = trig
        entry = B.o[ti]
        if sl_model == "range":
            sl = (w_lo if d == 1 else w_hi)
        else:
            sl = entry - d * sl_atr * atr
        if (d == 1 and entry <= sl) or (d == -1 and entry >= sl):
            continue
        risk = abs(entry - sl)
        tp = entry + d * rr * risk
        out.append((ti, d, sl, tp, s))
    return out


def per_year(A):
    A = A.copy()
    A["yr"] = pd.to_datetime(A["ts"]).dt.year
    g = A.groupby("yr").R.agg(["count", "mean", "sum"])
    return g


def evaluate2(label, fn, Bs):
    m = {}
    for tag, B in Bs.items():
        A = run(B, fn(B))
        m[tag] = (metrics(A, nmonths(B)), A)
    line = f"{label:40s}"
    for tag in ("IS", "OOS"):
        mm = m[tag][0]
        line += f" | {tag} n={mm['n']:4d} win={mm['win']:4.1f} avgR={mm['avgR']:+.3f} PF={mm['PF']:.2f} R/mo={mm['Rmo']:+.1f}"
    print(line)
    return m


if __name__ == "__main__":
    # ---- varying n ----
    print("== B-mb range param n ==")
    for n in (20, 25, 30, 35, 45, 60):
        evaluate2(f"B-mb n{n} rr2", lambda B, nn=n: sig_mb(B, nn, 2.0), Bs)
    print()
    print("== B-mb rr grid (n=30) ==")
    for rr in (1.0, 1.25, 1.5, 2.0, 2.5, 3.0):
        evaluate2(f"B-mb n30 rr{rr}", lambda B, r=rr: sig_mb(B, 30, r), Bs)
    print()
    print("== controls (no midnight bias) ==")
    for n in (15, 30, 60):
        evaluate2(f"CTRL break-only n{n} rr2", lambda B, nn=n: sig_mb(B, nn, 2.0, bias_mode="none"), Bs)
    evaluate2("CTRL long-only n30 rr2", lambda B: sig_mb(B, 30, 2.0, bias_mode="long"), Bs)
    evaluate2("CTRL short-only n30 rr2", lambda B: sig_mb(B, 30, 2.0, bias_mode="short"), Bs)

    print("\n== B-mb n30 long/short split (bias) ==")
    for tag in ("IS", "OOS"):
        B = Bs[tag]
        A = run(B, sig_mb(B, 30, 2.0))
        for d in (1, -1):
            sub = A[A.d == d]
            R = sub.R.values
            gp = R[R > 0].sum(); gl = -R[R < 0].sum()
            print(f"  {tag} dir{d}: n={len(sub)} win={(R>0).mean()*100:.1f} avgR={R.mean():+.3f} PF={(gp/gl if gl else 99):.2f}")

    print("\n== per-year stability B-mb n30 rr2 ==")
    for tag in ("IS", "OOS"):
        print(tag)
        print(per_year(run(Bs[tag], sig_mb(Bs[tag], 30, 2.0))))

    # ---- prop eval for finalists ----
    print("\n== PROP EVAL (MFF 50k: +3k target, 2k trailing DD, 1k daily pause) ==")
    finalists = {
        "B-mb n30 rr2": lambda B: sig_mb(B, 30, 2.0),
        "B-mb n30 rr1.5": lambda B: sig_mb(B, 30, 1.5),
        "B-mb n30 rr3": lambda B: sig_mb(B, 30, 3.0),
        "B-mb n15 rr2": lambda B: sig_mb(B, 15, 2.0),
    }
    out = {}
    for lab, fn in finalists.items():
        out[lab] = {}
        for tag in ("IS", "OOS"):
            A = run(Bs[tag], fn(Bs[tag]))
            pm = prop_multi(A)
            out[lab][tag] = pm
            print(f"{lab:18s} {tag}: {json.dumps(pm)}")
    json.dump(out, open("/tmp/opencode/agent_I_prop.json", "w"), indent=1, default=str)
