"""Grid 4: true CME-session NDOG, midnight retest, break-retest, sweep windows."""
import sys, json
sys.path.insert(0, "/tmp/opencode")
import numpy as np, pandas as pd
from agent_I_gaps import Book, PATHS, run, metrics, nmonths, prop_multi
from agent_I_grid3 import sig_mb, evaluate2, per_year

Bs = {k: Book(v) for k, v in PATHS.items()}


class Book2(Book):
    """Adds last pre-session close (16:59) and 18:00 session open for true NDOG."""
    def __init__(self, path):
        super().__init__(path)
        self.sess_open = np.full(self.S, np.nan)   # 18:00 open of session s
        self.prev_close = np.full(self.S, np.nan)  # 16:59 close of prior session
        for s in range(self.S):
            oi = np.where((self.sess == s) & (self.tod >= 1080))[0]   # >=18:00
            if len(oi):
                self.sess_open[s] = self.o[oi[0]]
            if s > 0:
                ci = np.where(self.sess == (s - 1))[0]
                if len(ci):
                    self.prev_close[s] = self.c[ci[-1]]


B2 = {k: Book2(v) for k, v in PATHS.items()}


def sig_true_ndog(B, mode="fade", min_gap_atr=0.1, rr=2.0, sl_atr=0.4,
                  target_gap=False):
    """ICT NDOG: prior session 16:59 close -> new session 18:00 open gap."""
    out = []
    for s in range(1, B.S):
        if not np.isfinite(B.sess_open[s]) or not np.isfinite(B.prev_close[s]):
            continue
        atr = B.atr_d[s]
        if not np.isfinite(atr) or atr <= 0:
            continue
        gap = B.sess_open[s] - B.prev_close[s]
        if abs(gap) < min_gap_atr * atr:
            continue
        d = (-1 if gap > 0 else 1) if mode == "fade" else (1 if gap > 0 else -1)
        # entry = first bar of session at 18:00
        oi = np.where((B.sess == s) & (B.tod >= 1080))[0]
        if len(oi) == 0:
            continue
        i = oi[0]
        entry = B.sess_open[s]
        sl = entry - d * sl_atr * atr
        tp = B.prev_close[s] if target_gap else entry + d * rr * sl_atr * atr
        if (d == 1 and tp <= entry) or (d == -1 and tp >= entry):
            continue
        # walk over the whole session (no RTH-only constraint) -> use generic walk
        out.append((i, d, sl, tp, s, gap))
    return out


def walk_full(B, i, d, sl, tp, exit_tod=955):
    """Enter at open[i], allow exit any time (incl. overnight) until next session."""
    o, h, l, c, tod, sess_arr = B.o, B.h, B.l, B.c, B.tod, B.sess
    entry = o[i]
    risk = abs(entry - sl)
    if risk <= 0:
        return None
    s = sess_arr[i]
    # end = last index of session s
    ii = np.where(sess_arr == s)[0]
    end = ii[-1]
    for t in range(i, end + 1):
        # time-based exit on next RTH day at 15:55 handled by session end
        if d == 1:
            if l[t] <= sl: return (sl - entry) / risk, t
            if h[t] >= tp: return (tp - entry) / risk, t
        else:
            if h[t] >= sl: return (entry - sl) / risk, t
            if l[t] <= tp: return (entry - tp) / risk, t
    return ((c[end] - entry) if d == 1 else (entry - c[end])) / risk, end


def run_full(B, sigs):
    best = {}
    for sg in sigs:
        s = sg[4]
        if s not in best or sg[0] < best[s][0]:
            best[s] = sg
    rows = []
    for sg in [best[s] for s in sorted(best)]:
        i, d, sl, tp, s = sg[0], sg[1], sg[2], sg[3], sg[4]
        r = walk_full(B, i, d, sl, tp)
        if r:
            rows.append(dict(ts=B.idx[i], date=B.idx[i].date(), R=float(r[0]), d=d, s=s))
    return pd.DataFrame(rows)


def ev_full(label, fn):
    line = f"{label:44s}"
    for tag in ("IS", "OOS"):
        B = B2[tag]
        A = run_full(B, fn(B))
        mm = metrics(A, nmonths(B))
        line += f" | {tag} n={mm['n']:4d} win={mm['win']:4.1f} avgR={mm['avgR']:+.3f} PF={mm['PF']:.2f} R/mo={mm['Rmo']:+.1f}"
    print(line)


print("== TRUE NDOG (16:59 close -> 18:00 open), fade/continue ==")
for mg in (0.05, 0.1, 0.2, 0.4):
    for mode in ("fade", "continue"):
        ev_full(f"NDOG {mode} gap{mg} rr2", lambda B, m=mg, mo=mode: sig_true_ndog(B, mo, m, 2.0))
print()
ev_full("NDOG fade gap.1 targetGAP", lambda B: sig_true_ndog(B, "fade", 0.1, 2.0, target_gap=True))
ev_full("NDOG fade gap.2 targetGAP", lambda B: sig_true_ndog(B, "fade", 0.2, 2.0, target_gap=True))


# --- midnight-open retest (break of MO then pullback to MO) ---
def sig_mo_retest(B, n=15, rr=2.0, buf_atr=0.05):
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.mo[s]) or not np.isfinite(B.atr_d[s]):
            continue
        atr = B.atr_d[s]; mo = B.mo[s]
        # break of MO in the first n min, direction of break
        brk = None
        for t in range(a, min(a + n, b)):
            if B.c[t] > mo + buf_atr * atr:
                brk = (t, 1); break
            if B.c[t] < mo - buf_atr * atr:
                brk = (t, -1); break
        if brk is None:
            continue
        tb, d = brk
        # wait for pullback to MO
        ent = None
        for t in range(tb + 1, b):
            if d == 1 and B.l[t] <= mo:
                ent = t; break
            if d == -1 and B.h[t] >= mo:
                ent = t; break
        if ent is None:
            continue
        entry = mo
        sl = mo - d * 0.35 * atr
        tp = entry + d * rr * 0.35 * atr
        out.append((ent, d, sl, tp, s))
    return out


print("\n== midnight-open break + retest ==")
for n in (15, 30, 60):
    for rr in (1.5, 2.0, 3.0):
        evaluate2(f"MO-retest n{n} rr{rr}", lambda B, nn=n, r=rr: sig_mo_retest(B, nn, r), Bs)


# --- break of the 30m range then retest (tighter stop) ---
def sig_brk_retest(B, n=30, rr=2.0, buf_atr=0.05):
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.atr_d[s]):
            continue
        atr = B.atr_d[s]
        w_hi, w_lo = -np.inf, np.inf
        for t in range(a, b):
            if B.tod[t] >= 570 + n:
                break
            w_hi = max(w_hi, B.h[t]); w_lo = min(w_lo, B.l[t])
        trig = None
        for t in range(a, b):
            if B.tod[t] < 570 + n:
                continue
            if B.c[t] > w_hi + buf_atr * atr:
                trig = (t, 1, w_hi); break
            if B.c[t] < w_lo - buf_atr * atr:
                trig = (t, -1, w_lo); break
        if trig is None:
            continue
        tb, d, lvl = trig
        ent = None
        for t in range(tb + 1, b):
            if d == 1 and B.l[t] <= lvl:
                ent = t; break
            if d == -1 and B.h[t] >= lvl:
                ent = t; break
        if ent is None:
            continue
        entry = lvl
        sl = entry - d * 0.3 * atr
        tp = entry + d * rr * 0.3 * atr
        out.append((ent, d, sl, tp, s))
    return out


print("\n== 30m-range break + retest ==")
for n in (15, 30, 60):
    for rr in (1.5, 2.0, 3.0):
        evaluate2(f"BRK-retest n{n} rr{rr}", lambda B, nn=n, r=rr: sig_brk_retest(B, nn, r), Bs)
