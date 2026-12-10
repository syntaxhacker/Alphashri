"""
MUSE agent I -- ICT "Opening gaps / midnight open bias" on NQ/MNQ.
Variants:
  (a) NDOG  : prior RTH close -> today's RTH open gap. FADE or CONTINUE.
  (b) Midnight-open (True Day Open 00:00 ET) bias: long above / short below,
      enter on first 5m break or on pullback to the MO level.
  (c) Overnight (Globex) range high/low sweep / breakout.

CONSERVATIVE sim: signal on bar close -> entry next bar open, stop checked
BEFORE target within a bar, one position at a time, EOD flat.
"""
import pickle, json, sys, itertools
import pandas as pd, numpy as np

PATHS = {
    "IS": "/tmp/opencode/duka_nq_1m.pkl",              # 2025-01 -> 2026-10
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",      # 2022-01 -> 2024-06
}


def load(path):
    df = pd.read_pickle(path)
    df = df.rename(columns={c: c.lower() for c in df.columns})
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    return df[["open", "high", "low", "close", "volume"]].astype(float)


class Book:
    """Pre-computed day / session structure on the 1m series."""

    def __init__(self, path):
        df = load(path)
        self.df = df
        self.o = df.open.values
        self.h = df.high.values
        self.l = df.low.values
        self.c = df.close.values
        idx = df.index
        self.idx = idx
        self.N = len(df)
        self.tod = idx.hour.values * 60 + idx.minute.values
        date = idx.normalize()
        # session = date rolled forward for bars >= 18:00 ET
        roll = (idx.hour.values >= 18).astype("timedelta64[D]")
        sess_ts = date + roll
        uniq = pd.Index(pd.unique(sess_ts)).sort_values()
        smap = {t: i for i, t in enumerate(uniq)}
        self.sess = np.array([smap[t] for t in sess_ts])
        self.sessions = list(uniq)
        self.S = len(uniq)

        rth = (self.tod >= 570) & (self.tod < 960)
        self.rth = rth
        # per-session rth first/last
        self.rth_start = np.full(self.S, -1, dtype=int)
        self.rth_end = np.full(self.S, -1, dtype=int)  # exclusive
        for s in range(self.S):
            ii = np.where((self.sess == s) & rth)[0]
            if len(ii) == 0:
                continue
            self.rth_start[s] = ii[0]
            self.rth_end[s] = ii[-1] + 1

        self.rth_o = np.full(self.S, np.nan)
        self.rth_c = np.full(self.S, np.nan)
        self.rth_h = np.full(self.S, np.nan)
        self.rth_l = np.full(self.S, np.nan)
        self.mo = np.full(self.S, np.nan)      # midnight open 00:00 ET
        self.onh = np.full(self.S, np.nan)     # overnight (18:00 prev -> 09:30) high
        self.onl = np.full(self.S, np.nan)
        for s in range(self.S):
            a, b = self.rth_start[s], self.rth_end[s]
            if a < 0:
                continue
            self.rth_o[s] = self.o[a]
            self.rth_c[s] = self.c[b - 1]
            self.rth_h[s] = self.h[a:b].max()
            self.rth_l[s] = self.l[a:b].min()
            # midnight open
            mi = np.where((self.sess == s) & (self.tod == 0))[0]
            if len(mi):
                self.mo[s] = self.o[mi[0]]
            # overnight range: bars of session s before 09:30
            oi = np.where((self.sess == s) & (self.tod < 570))[0]
            if len(oi):
                self.onh[s] = self.h[oi].max()
                self.onl[s] = self.l[oi].min()

        self.rth_range = self.rth_h - self.rth_l
        # rolling 14 session ATR of RTH range, shifted (only past data)
        rr = pd.Series(self.rth_range)
        self.atr_d = rr.rolling(14, min_periods=5).mean().shift(1).values
        # intraday 14m ATR
        self.atr_m = pd.Series(self.h - self.l).rolling(14).mean().values

    def walk(self, i, d, sl, tp, exit_tod=955, sess=None):
        """Enter at open[i], direction d, return (R, exit_index). Stop before target."""
        o, h, l, c, tod, sess_arr = self.o, self.h, self.l, self.c, self.tod, self.sess
        entry = o[i]
        risk = abs(entry - sl)
        if risk <= 0:
            return None
        s = sess_arr[i]
        end = self.rth_end[s]
        if end < 0:
            return None
        for t in range(i, end):
            if tod[t] > exit_tod:
                return ((c[t] - entry) if d == 1 else (entry - c[t])) / risk, t
            if d == 1:
                if l[t] <= sl:
                    return (sl - entry) / risk, t
                if h[t] >= tp:
                    return (tp - entry) / risk, t
            else:
                if h[t] >= sl:
                    return (entry - sl) / risk, t
                if l[t] <= tp:
                    return (entry - tp) / risk, t
        return ((c[end - 1] - entry) if d == 1 else (entry - c[end - 1])) / risk, end - 1


# ---------------------------------------------------------------- strategies
def sig_ndog(B, mode="fade", min_gap_atr=0.2, risk_atr=0.35, rr=2.0,
             entry_tod=None, target_gap=False):
    """(a) NDOG: prior RTH close -> RTH open. mode fade|continue.
    risk_atr = SL distance as multiple of prior 14-day RTH ATR. rr = TP multiple.
    target_gap: TP at gap fill instead of rr."""
    out = []
    for s in range(1, B.S):
        a = B.rth_start[s]
        if a < 0:
            continue
        prev = None
        for p in range(s - 1, -1, -1):
            if not np.isnan(B.rth_c[p]):
                prev = p
                break
        if prev is None:
            continue
        gap = B.rth_o[s] - B.rth_c[prev]
        atr = B.atr_d[s]
        if not np.isfinite(atr) or atr <= 0:
            continue
        if abs(gap) < min_gap_atr * atr:
            continue
        d = (-1 if gap > 0 else 1) if mode == "fade" else (1 if gap > 0 else -1)
        entry = B.rth_o[s]
        sl = entry - d * risk_atr * atr
        if target_gap:
            tp = B.rth_c[prev]
            if (d == 1 and tp <= entry) or (d == -1 and tp >= entry):
                continue
        else:
            tp = entry + d * rr * risk_atr * atr
        out.append((a, d, sl, tp, s))
    return out


def sig_midnight(B, mode="open", min_dev_atr=0.0, risk_atr=0.35, rr=2.0,
                 pullback_buf=0.05, trig_tod=575):
    """(b) Midnight-open bias. mode:
       open     : at RTH open take bias direction (rth_o vs MO).
       pullback : bias dir; wait for first RTH pullback touch of MO level.
       break5   : bias dir; entry on first 5m candle that breaks the 09:30 5m range high/low.
    """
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
        if mode == "open":
            entry = B.rth_o[s]
            sl = entry - bias * risk_atr * atr
            tp = entry + bias * rr * risk_atr * atr
            out.append((a, bias, sl, tp, s))
        elif mode == "pullback":
            lvl = B.mo[s]
            hit = None
            for t in range(a, b):
                if B.l[t] <= lvl <= B.h[t]:
                    hit = t
                    break
            if hit is None:
                continue
            entry = lvl
            sl = lvl - bias * (pullback_buf * atr + risk_atr * atr)
            tp = entry + bias * rr * (pullback_buf * atr + risk_atr * atr)
            out.append((hit, bias, sl, tp, s))
        elif mode in ("break5", "break15"):
            n = 5 if mode == "break5" else 15
            # first n-min window after open
            o0 = B.rth_o[s]
            w_hi = -np.inf
            w_lo = np.inf
            trig = None
            for t in range(a, b):
                if B.tod[t] >= (570 + n):
                    break
                w_hi = max(w_hi, B.h[t])
                w_lo = min(w_lo, B.l[t])
            for t in range(a, b):
                if B.tod[t] < (570 + n):
                    continue
                if bias == 1 and B.c[t] > w_hi:
                    trig = t + 1
                    break
                if bias == -1 and B.c[t] < w_lo:
                    trig = t + 1
                    break
            if trig is None or trig >= b:
                continue
            entry = B.o[trig]
            if bias == 1:
                sl = w_lo
                tp = entry + rr * (entry - sl)
            else:
                sl = w_hi
                tp = entry - rr * (sl - entry)
            if (bias == 1 and entry <= sl) or (bias == -1 and entry >= sl):
                continue
            out.append((trig, bias, sl, tp, s))
    return out


def sig_onrange(B, mode="sweep_rev", risk_atr=0.35, rr=2.0,
                confirm_close=True, buf_atr=0.1):
    """(c) Overnight range high/low.
       sweep_rev : take out ONH/ONL then close back inside -> reversal.
       breakout  : close beyond ONH/ONL -> continuation.
    """
    out = []
    for s in range(1, B.S):
        a, b = B.rth_start[s], B.rth_end[s]
        if a < 0 or not np.isfinite(B.onh[s]) or not np.isfinite(B.atr_d[s]):
            continue
        onh, onl, atr = B.onh[s], B.onl[s], B.atr_d[s]
        trig = None
        if mode == "sweep_rev":
            for t in range(a, b):
                if B.h[t] > onh and B.c[t] < onh:
                    trig = (t + 1, -1, B.h[t] + buf_atr * atr)
                    break
                if B.l[t] < onl and B.c[t] > onl:
                    trig = (t + 1, 1, B.l[t] - buf_atr * atr)
                    break
        elif mode == "breakout":
            for t in range(a, b):
                if B.c[t] > onh:
                    trig = (t + 1, 1, onl)
                    break
                if B.c[t] < onl:
                    trig = (t + 1, -1, onh)
                    break
        if trig is None:
            continue
        ti, d, sl = trig
        if ti >= b:
            continue
        entry = B.o[ti]
        if (d == 1 and entry <= sl) or (d == -1 and entry >= sl):
            continue
        risk = abs(entry - sl)
        tp = entry + d * rr * risk
        out.append((ti, d, sl, tp, s))
    return out


# ---------------------------------------------------------------- engine
def one_per_session(signals):
    best = {}
    for sig in signals:
        s = sig[4]
        if s not in best or sig[0] < best[s][0]:
            best[s] = sig
    return [best[s] for s in sorted(best)]


def run(B, signals, max_hold_min=None):
    sigs = one_per_session(signals)
    rows = []
    for (i, d, sl, tp, s) in sigs:
        r = B.walk(i, d, sl, tp)
        if r is None:
            continue
        R, x = r
        rows.append(dict(ts=B.idx[i], date=B.idx[i].date(), R=float(R), d=d, s=s))
    return pd.DataFrame(rows)


def metrics(A, months):
    if len(A) == 0:
        return dict(n=0, tpd=0, win=0, avgR=0, PF=0, Rmo=0)
    R = A.R.values
    gp = R[R > 0].sum()
    gl = -R[R < 0].sum()
    return dict(n=len(A), tpd=len(A) / max(1, months * 21),
                win=(R > 0).mean() * 100, avgR=R.mean(),
                PF=(gp / gl) if gl > 0 else 99.0, Rmo=R.sum() / max(1, months))


def nmonths(B):
    return len(set(pd.to_datetime(B.idx[[B.rth_start[s] for s in range(B.S) if B.rth_start[s] >= 0]]).normalize().to_period("M")))


# ---------------------------------------------------------------- prop sim
def prop(A, rp, target=3000., mll=2000., dll=1000., cost=4.):
    risk0 = 50000 * rp
    eq = 50000.; hwm = 50000.; cur = None; day = 0.; dn = 0
    for k in range(len(A)):
        r = A.iloc[k]
        if r["date"] != cur:
            if cur is not None:
                hwm = max(hwm, eq)
                if eq < hwm - mll:
                    return ("FAIL_DD", dn)
            cur = r["date"]; day = 0.; dn += 1
        if day <= -dll:
            continue
        net = r["R"] * risk0 - cost
        eq += net; day += net
        if eq - 50000 >= target:
            return ("PASS", dn)
    hwm = max(hwm, eq)
    if eq < hwm - mll:
        return ("FAIL_DD", dn)
    return ("NO_END", dn)


def prop_multi(A, rps=(0.0025, 0.005, 0.0075)):
    A = A.sort_values("ts").reset_index(drop=True)
    res = {}
    for rp in rps:
        outs = [prop(A.iloc[i:].reset_index(drop=True), rp) for i in range(0, max(1, len(A) - 10), 2)]
        p = sum(1 for r, _ in outs if r == "PASS")
        f = sum(1 for r, _ in outs if r == "FAIL_DD")
        dd = [d for r, d in outs if r == "PASS"]
        res[f"{rp*100:.2f}%"] = dict(pass_=p, fail_dd=f, n=len(outs),
                                     median_days=int(np.median(dd)) if dd else None)
    return res


# ---------------------------------------------------------------- main
def evaluate(label, make_signals, Bs, rr_log=True):
    res = {}
    for tag, B in Bs.items():
        sigs = make_signals(B)
        A = run(B, sigs)
        m = metrics(A, nmonths(B))
        res[tag] = m
        res[tag]["_trades"] = A
    line = f"{label:52s}"
    for tag in ("IS", "OOS"):
        m = res[tag]
        line += f" | {tag}: n={m['n']:4d} win={m['win']:4.1f} avgR={m['avgR']:+.3f} PF={m['PF']:.2f} R/mo={m['Rmo']:+.1f}"
    print(line)
    return res


if __name__ == "__main__":
    Bs = {k: Book(v) for k, v in PATHS.items()}
    for k, B in Bs.items():
        print(k, "sessions", B.S, "RTH days", int(np.isfinite(B.rth_o).sum()), "months", nmonths(B))
    print()
    grid = [
        ("A-fade gap>=0.1atr sl.35 rr2", lambda B: sig_ndog(B, "fade", 0.1, 0.35, 2.0)),
        ("A-cont gap>=0.1atr sl.35 rr2", lambda B: sig_ndog(B, "continue", 0.1, 0.35, 2.0)),
        ("A-fade gap>=0.25 sl.35 rr2", lambda B: sig_ndog(B, "fade", 0.25, 0.35, 2.0)),
        ("A-cont gap>=0.25 sl.35 rr2", lambda B: sig_ndog(B, "continue", 0.25, 0.35, 2.0)),
        ("A-fade gap>=0.5 sl.35 rr2", lambda B: sig_ndog(B, "fade", 0.5, 0.35, 2.0)),
        ("A-cont gap>=0.5 sl.35 rr2", lambda B: sig_ndog(B, "continue", 0.5, 0.35, 2.0)),
        ("A-fade targetGAP sl.35", lambda B: sig_ndog(B, "fade", 0.25, 0.35, 2.0, target_gap=True)),
        ("A-cont targetGAP sl.35", lambda B: sig_ndog(B, "continue", 0.25, 0.35, 2.0, target_gap=True)),
        ("B-open bias sl.35 rr2", lambda B: sig_midnight(B, "open", 0.0, 0.35, 2.0)),
        ("B-open bias dev>=.2 sl.35 rr2", lambda B: sig_midnight(B, "open", 0.2, 0.35, 2.0)),
        ("B-pullback bias sl.35 rr2", lambda B: sig_midnight(B, "pullback", 0.0, 0.35, 2.0)),
        ("B-break5 bias sl.range rr2", lambda B: sig_midnight(B, "break5", 0.0, 0.35, 2.0)),
        ("B-break15 bias sl.range rr2", lambda B: sig_midnight(B, "break15", 0.0, 0.35, 2.0)),
        ("C-sweep_rev sl.35 rr2", lambda B: sig_onrange(B, "sweep_rev", 0.35, 2.0)),
        ("C-breakout sl.35 rr2", lambda B: sig_onrange(B, "breakout", 0.35, 2.0)),
    ]
    allres = {}
    for label, fn in grid:
        allres[label] = evaluate(label, fn, Bs)
    json.dump({k: {t: {kk: vv for kk, vv in v.items() if kk != "_trades"} for t, v in d.items()}
               for k, d in allres.items()}, open("/tmp/opencode/agent_I_grid1.json", "w"), indent=1, default=str)
    print("\nwrote agent_I_grid1.json")
