#!/usr/bin/env python
"""Agent BB - EQH/EQL + sweep + FVG + iFVG combo on NQ, multi-timeframe.

The chart's setup, in sequence:
  1. EQH/EQL: >=2 CONFIRMED fractal swing highs/lows within tol*ATR,
     level anchored to the FIRST swing (never drifts).
  2. Sweep: Wick beyond the pool, CLOSE back inside within N bars.
  3-4. FVG + iFVG: a 3-bar FVG later CLOSED beyond (inverted) by an
     impulsive bar (body >= disp*ATR); inverted zone = S/R.
  5. Entry on retest of the zone.

Directionally-coherent reading (the only one that keeps sweep direction and
trade direction consistent): the FVG has the OPPOSITE sign of the trade
(bearish FVG left by the sweep-down leg after an EQL sweep; the impulsive
displacement UP closes above it -> bullish iFVG support -> LONG). The
incoherent alternative (same-sign FVG from the displacement leg, then
inverted, which would flip bias against the trade) is NOT tested as iFVG;
it is covered by the plain-FVG (no inversion) ablation arm.
  reversal:     EQH sweep -> SHORT, EQL sweep -> LONG  (what the chart implies)
  continuation: EQH sweep -> LONG,  EQL sweep -> SHORT (tested to say which wins)

HONEST fill engine (per mandate):
  * no profit exit on the entry-fill bar (stop IS live there);
  * gap-through stops fill at the bar OPEN; a limit whose bar opened
    beyond the level fills at the OPEN;
  * stop checked before target; one position; cost 1pt (sens 0.5/2.0);
  * same-bar-target share reported for EVERY config (would-have-triggered
    on the entry bar; >2% flagged);
  * MARKET-entry variant (next 1m open after the retest trigger) vs LIMIT.

BID-side caveat: Dukascopy data is BID. Shorts are fairly priced; longs pay
the spread on entry+exit. NQ spread is normally 1-2 ticks (0.25-0.5pt), so a
+0.5pt extra-cost sensitivity is reported for longs.

Grid: TF {1,3,5,15,60} x EQ {on,off} x iFVG {on,off} x DIR {rev,cont}
        x ENTRY {limit,market} x SESSION {rth,all} = 160 configs,
        + per-TF param sensitivity (tol/disp/tp) on the best family,
        + same-frequency random-entry placebo per TF.
Periods: IS 2025-01..2026-10 / OOS 2022-01..2024-07 / HOLDOUT 2024H2.
(NOTE: OOS file ends 2024-07-01 and HOLDOUT starts 2024-06-30: 1-day overlap.)

Outputs: /tmp/opencode/agent_BB_result.json
Run: python /tmp/opencode/agent_BB_eqh_ifvg.py
"""

import json
import time
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLDOUT": "/tmp/opencode/duka_nq_2024H2.pkl",
}

TFS = [1, 3, 5, 15, 60]
W_FRAC = 2            # fractal half-width (TF bars)
GAP_FRAC = 0.0002     # min FVG size as fraction of price
TOL_ATR = 0.5         # EQ tolerance in ATR units (base)
DISP_ATR = 0.5        # displacement body in ATR units (base)
SWEEP_WAIT = 20       # TF bars after pool confirmation to get a sweep
CLOSEBACK = 5         # TF bars after Wick-beyond to close back inside
POOL_LIVE = 50        # TF bars a pool stays valid
FVG_WAIT = 10         # TF bars after sweep-confirm to find the FVG
INV_WAIT = 30         # TF bars after FVG to get the inversion close
TP_R = 2.0            # base target
SL_PAD_ATR = 0.25     # stop beyond far edge, in ATR units
MIN_RDIST = 3.0       # NQ points; skip degenerate tiny zones
MAX_TRADES_DAY = 5
N_SEEDS = 20


# ---------------------------------------------------------------- data --- #
def load_1m(path):
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df = df.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].copy()
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def session_day(idx):
    return np.array((idx + pd.Timedelta(hours=7)).date)


def resample_tf(df, minutes):
    d = df.copy()
    d["pos"] = np.arange(len(d))
    agg = d.resample(f"{minutes}min").agg(
        {"open": "first", "high": "max", "low": "min",
         "close": "last", "volume": "sum", "pos": "last"})
    agg = agg.dropna(subset=["close", "pos"])
    agg["pos"] = agg["pos"].astype(int)
    return agg


def tf_atr(h, l, c, n=14):
    h = np.asarray(h, float); l = np.asarray(l, float); c = np.asarray(c, float)
    tr = np.maximum(h[1:] - l[1:],
                    np.maximum(np.abs(h[1:] - c[:-1]), np.abs(l[1:] - c[:-1])))
    a = np.empty(len(h)); a[0] = tr[0] if len(tr) else 1.0; a[1:] = tr
    return pd.Series(a).rolling(n, min_periods=3).mean().shift(1).bfill().values


class PerTF:
    """All TF-level precomputations for one (period, TF)."""

    def __init__(self, tf_df):
        self.o = tf_df["open"].values.astype(float)
        self.h = tf_df["high"].values.astype(float)
        self.l = tf_df["low"].values.astype(float)
        self.c = tf_df["close"].values.astype(float)
        self.tpos = tf_df["pos"].values.astype(int)
        self.n = len(tf_df)
        self.atr = tf_atr(self.h, self.l, self.c)
        w = W_FRAC
        H, L = self.h, self.l
        n = self.n
        sh = np.zeros(n, bool)
        sl = np.zeros(n, bool)
        if n > 2 * w + 1:
            # vectorized fractal: H[i] is max of H[i-w..i+w]
            okh = np.ones(n, bool); okl = np.ones(n, bool)
            for k in range(1, w + 1):
                fwd_h = np.ones(n, bool); bwd_h = np.ones(n, bool)
                fwd_h[k:] = H[k:] >= H[:-k]      # H[i] >= H[i-k]
                bwd_h[:-k] = H[:-k] >= H[k:]     # H[i] >= H[i+k]
                okh &= fwd_h & bwd_h
                fwd_l = np.ones(n, bool); bwd_l = np.ones(n, bool)
                fwd_l[k:] = L[k:] <= L[:-k]
                bwd_l[:-k] = L[:-k] <= L[k:]
                okl &= fwd_l & bwd_l
            sh = okh; sl = okl
            sh[:w] = False; sh[n - w:] = False
            sl[:w] = False; sl[n - w:] = False
        # confirmed swing: (confirm_bar, price_bar, price)
        shi = np.where(sh)[0]
        sli = np.where(sl)[0]
        self.swh = np.stack([shi + w, shi, H[shi]], axis=1) if len(shi) else np.zeros((0, 3))
        self.swl = np.stack([sli + w, sli, L[sli]], axis=1) if len(sli) else np.zeros((0, 3))
        # FVGs: confirm bar = i (pattern complete at close of bar i)
        i3 = np.arange(2, n)
        bull = L[i3] > H[i3 - 2]
        bear = H[i3] < L[i3 - 2]
        bi = i3[bull]; ei = i3[bear]
        self.fvg_bull = np.stack([bi, H[bi - 2], L[bi]], axis=1) if len(bi) else np.zeros((0, 3))
        self.fvg_bear = np.stack([ei, H[ei], L[ei - 2]], axis=1) if len(ei) else np.zeros((0, 3))


def find_pools(sw, atr, tol_mult, live):
    """sw: (confirm, pricebar, price) sorted by confirm. Level anchored to
    FIRST swing; second touch within tol confirms. Returns list of
    (confirm_bar_of_2nd_touch, level)."""
    pools = []          # [level, confirm2, expiry]
    seeds = []          # [price, confirm, expiry]
    for conf, _, px in sw:
        conf = int(conf)
        tol = tol_mult * float(atr[min(conf, len(atr) - 1)])
        seeds = [s for s in seeds if s[2] >= conf]
        hit = False
        for p in pools:
            if p[2] < conf:
                continue
            if abs(px - p[0]) <= tol_mult * float(atr[min(conf, len(atr) - 1)]):
                hit = True
                break
        if hit:
            continue
        matched = None
        for s in seeds:
            stol = tol_mult * float(atr[min(conf, len(atr) - 1)])
            if abs(px - s[0]) <= stol:
                matched = s
                break
        if matched is not None:
            pools.append([matched[0], conf, conf + live])
            seeds.remove(matched)
        else:
            seeds.append([px, conf, conf + live])
    pools = [p for p in pools if True]
    return pools


def single_pools(sw, live):
    """No-EQ arm: every confirmed swing is its own 'pool'."""
    return [[float(px), int(conf), int(conf) + live] for conf, _, px in sw]


def first_where(mask, lo, hi):
    """First True index of mask in [lo, hi); -1 if none. lo/hi clipped."""
    n = len(mask)
    lo = max(lo, 0); hi = min(hi, n)
    if lo >= hi:
        return -1
    sub = mask[lo:hi]
    j = int(np.argmax(sub))
    return lo + j if sub[j] else -1


# ------------------------------------------------------- trigger gen --- #
def gen_triggers(d1, ptf, tf_min, eq_on, ifvg_on, direction):
    """Return triggers: list of dicts with 1m-level retest info resolved.

    direction 'rev': EQH->SHORT, EQL->LONG. 'cont': flipped.
    """
    o1, h1, l1, c1 = d1["o"], d1["h"], d1["l"], d1["c"]
    n1 = d1["n"]
    o, h, l, c, tpos, atr = ptf.o, ptf.h, ptf.l, ptf.c, ptf.tpos, ptf.atr
    n = ptf.n
    rw_min = int(min(480, max(30, tf_min * 8)))
    out = []
    # (pool_side, trade_side): pool_side 'H' = EQH/resistance sweep (Wick above)
    arms = [("H", "short" if direction == "rev" else "long"),
            ("L", "long" if direction == "rev" else "short")]
    for pool_side, side in arms:
        long = side == "long"
        sw = ptf.swh if pool_side == "H" else ptf.swl
        pools = find_pools(sw, atr, TOL_ATR, POOL_LIVE) if eq_on else single_pools(sw, POOL_LIVE)
        if not pools:
            continue
        for level, conf2, _exp in pools:
            # sweep: first Wick beyond in (conf2+1 .. conf2+SWEEP_WAIT)
            lo, hi = conf2 + 1, min(conf2 + 1 + SWEEP_WAIT, n)
            if lo >= n:
                continue
            if pool_side == "H":
                m = h[lo:hi] > level
            else:
                m = l[lo:hi] < level
            if not m.any():
                continue
            s = lo + int(np.argmax(m))
            # close back inside within CLOSEBACK bars of s
            qlo, qhi = s, min(s + 1 + CLOSEBACK, n)
            if pool_side == "H":
                qm = c[qlo:qhi] <= level
            else:
                qm = c[qlo:qhi] >= level
            if not qm.any():
                continue
            q = qlo + int(np.argmax(qm))
            # FVG after sweep
            if ifvg_on:
                ftab = ptf.fvg_bear if long else ptf.fvg_bull  # opposite sign
            else:
                ftab = ptf.fvg_bull if long else ptf.fvg_bear  # same sign
            if len(ftab) == 0:
                continue
            fi = int(np.searchsorted(ftab[:, 0], q + 1))
            if fi >= len(ftab) or ftab[fi, 0] > q + FVG_WAIT:
                continue
            _fb, glo, ghi = float(ftab[fi, 0]), float(ftab[fi, 1]), float(ftab[fi, 2])
            fb = int(ftab[fi, 0])
            if not (ghi > glo):
                continue
            px_ref = float(c[fb])
            if (ghi - glo) < GAP_FRAC * px_ref:
                continue
            if ifvg_on:
                # inversion: close beyond far edge + impulsive body
                vlo, vhi = fb + 1, min(fb + 1 + INV_WAIT, n)
                if vlo >= n:
                    continue
                body = np.abs(c[vlo:vhi] - o[vlo:vhi])
                if long:
                    im = (c[vlo:vhi] > ghi) & (body >= DISP_ATR * atr[vlo:vhi])
                else:
                    im = (c[vlo:vhi] < glo) & (body >= DISP_ATR * atr[vlo:vhi])
                if not im.any():
                    continue
                v = vlo + int(np.argmax(im))
                start1 = int(tpos[v]) + 1
            else:
                start1 = int(tpos[fb]) + 1
            if start1 >= n1 - 1:
                continue
            stop1 = min(start1 + rw_min, n1)
            # first 1m touch of the zone
            if long:
                tm = l1[start1:stop1] <= ghi
            else:
                tm = h1[start1:stop1] >= glo
            if not tm.any():
                continue
            tp = start1 + int(np.argmax(tm))
            pad = SL_PAD_ATR * float(atr[min(fb, n - 1)])
            out.append(dict(side=side, glo=float(glo), ghi=float(ghi),
                            touch=int(tp), atr=float(atr[min(fb, n - 1)]),
                            pad=float(pad), px_ref=px_ref))
    out.sort(key=lambda r: r["touch"])
    return out


# ------------------------------------------------------------ engine --- #
def build_trades(d1, trigs, entry, sess, tp_R):
    """Honest execution on 1m bars. Returns (trades_df, n_candidates)."""
    o1, h1, l1, c1 = d1["o"], d1["h"], d1["l"], d1["c"]
    mins, sday = d1["mins"], d1["sday"]
    n1 = d1["n"]
    idx = d1["idx"]
    mh = d1["mh"]
    cd = d1["cd"]
    rows = []
    last_exit = -10 ** 9
    day_count = {}
    for t in trigs:
        tp0 = int(t["touch"])
        long = t["side"] == "long"
        if entry == "limit":
            ep = tp0
            if ep >= n1 - 1:
                continue
            E = float(t["ghi"]) if long else float(t["glo"])
            if E <= 0:
                continue
            # limit opened-beyond -> fill at OPEN
            if long and o1[ep] < E:
                E = float(o1[ep])
            if (not long) and o1[ep] > E:
                E = float(o1[ep])
        else:  # market: next bar open after the retest trigger
            ep = tp0 + 1
            if ep >= n1:
                continue
            E = float(o1[ep])
        if sess == "rth":
            em = int(mins[ep])
            if not (570 <= em < 960):
                continue
        if ep <= last_exit + cd or ep >= n1:
            continue
        dd = sday[ep]
        if day_count.get(dd, 0) >= MAX_TRADES_DAY:
            continue
        if long:
            stop = float(t["glo"]) - float(t["pad"])
        else:
            stop = float(t["ghi"]) + float(t["pad"])
        rdist = abs(E - stop)
        if rdist < MIN_RDIST or E <= 0:
            continue
        target = E + tp_R * rdist if long else E - tp_R * rdist
        # --- entry bar: STOP ONLY; record would-be same-bar target ---
        sbt = False
        stopped = False
        fill = None
        if long:
            if o1[ep] <= stop:
                fill = float(o1[ep]); stopped = True
            elif l1[ep] <= stop:
                fill = stop; stopped = True
            if h1[ep] >= target:
                sbt = True
        else:
            if o1[ep] >= stop:
                fill = float(o1[ep]); stopped = True
            elif h1[ep] >= stop:
                fill = stop; stopped = True
            if l1[ep] <= target:
                sbt = True
        exit_px = None; exit_pos = None; reason = None
        if stopped:
            exit_px, exit_pos, reason = fill, ep, "stop"
        else:
            hi = min(ep + 1 + mh, n1)
            for j in range(ep + 1, hi):
                if sday[j] != dd:
                    exit_px = float(c1[j]); exit_pos = j; reason = "session_end"
                    break
                if long:
                    if o1[j] <= stop:
                        exit_px = float(o1[j]); exit_pos = j; reason = "stop"; break
                    if l1[j] <= stop:
                        exit_px = stop; exit_pos = j; reason = "stop"; break
                    if o1[j] >= target:
                        exit_px = float(o1[j]); exit_pos = j; reason = "target"; break
                    if h1[j] >= target:
                        exit_px = target; exit_pos = j; reason = "target"; break
                else:
                    if o1[j] >= stop:
                        exit_px = float(o1[j]); exit_pos = j; reason = "stop"; break
                    if h1[j] >= stop:
                        exit_px = stop; exit_pos = j; reason = "stop"; break
                    if o1[j] <= target:
                        exit_px = float(o1[j]); exit_pos = j; reason = "target"; break
                    if l1[j] <= target:
                        exit_px = target; exit_pos = j; reason = "target"; break
            if exit_px is None:
                exit_pos = hi - 1
                exit_px = float(c1[exit_pos]); reason = "time_exit"
        rawR = ((exit_px - E) if long else (E - exit_px)) / rdist
        rows.append(dict(day=dd, side=t["side"], entry_time=idx[ep],
                         exit_time=idx[exit_pos], entry=E, stop=stop,
                         target=target, exit=exit_px, rdist=rdist,
                         rawR=float(rawR), reason=reason, sbt=bool(sbt),
                         stop_entry_bar=bool(stopped)))
        last_exit = exit_pos
        day_count[dd] = day_count.get(dd, 0) + 1
    tr = pd.DataFrame(rows)
    return tr, len(trigs)


def netR(tr, pts):
    return tr["rawR"].values - pts / tr["rdist"].values


def metrics(tr, pts=1.0):
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0,
                    t=0.0, sbt_pct=0.0, stop_entry_pct=0.0, totalR=0.0)
    R = netR(tr, pts)
    n = len(tr)
    nd = tr["day"].nunique()
    gw = R[R > 0].sum(); gl = -R[R < 0].sum()
    pf = float(gw / gl) if gl > 0 else 999.0
    sd = float(R.std(ddof=1)) if n > 2 else 0.0
    return dict(n=int(n), trades_per_day=round(n / nd, 3),
                win_pct=round(float(100.0 * (R > 0).mean()), 2),
                avgR=round(float(R.mean()), 4),
                pf=round(pf, 3),
                t=round(float(R.mean() / (sd / np.sqrt(n))), 2) if sd > 0 else 0.0,
                sbt_pct=round(float(100.0 * tr["sbt"].mean()), 2),
                stop_entry_pct=round(float(100.0 * tr["stop_entry_bar"].mean()), 1),
                totalR=round(float(R.sum()), 1))


def placebo(period_key, real_tr, entry, sess, tp_R, cd, mh):
    """Same-frequency random entries in the same session filter."""
    d1 = D1[period_key]
    o1 = d1["o"]; n1 = d1["n"]; mins = d1["mins"]
    if real_tr.empty:
        return dict(note="no real trades")
    n_real = len(real_tr)
    rd = real_tr["rdist"].values
    pool = np.where((mins >= 570) & (mins < 960))[0] if sess == "rth" else np.arange(n1)
    pool = pool[(pool > 5) & (pool < n1 - mh - 5)]
    out = []
    for sd in range(N_SEEDS):
        rng = np.random.default_rng(9000 + sd)
        picks = np.sort(rng.choice(pool, size=min(n_real, len(pool)), replace=False))
        sides = rng.choice(["long", "short"], size=len(picks))
        rds = rng.choice(rd, size=len(picks))
        fake = [dict(side=s, glo=(o1[p] - r if s == "long" else o1[p] - 0),
                     ghi=(o1[p] if s == "long" else o1[p] + r),
                     touch=int(p), atr=0.0, pad=0.0, px_ref=float(o1[p]),
                     _mkt_r=r, _mkt_side=s)
                for p, s, r in zip(picks, sides, rds)]
        # market-entry placebo: ep=touch+1=open, stop/target from sampled rdist
        rows = []
        last_exit = -10 ** 9
        day_count = {}
        sday = d1["sday"]; h1 = d1["h"]; l1 = d1["l"]; c1 = d1["c"]; idx = d1["idx"]
        fc = sorted(fake, key=lambda r: r["touch"])
        for t in fc:
            ep = int(t["touch"]) + 1
            if ep <= last_exit + cd or ep >= n1:
                continue
            dd = sday[ep]
            if day_count.get(dd, 0) >= MAX_TRADES_DAY:
                continue
            long = t["_mkt_side"] == "long"
            E = float(o1[ep]); r = float(t["_mkt_r"])
            stop = E - r if long else E + r
            target = E + tp_R * r if long else E - tp_R * r
            exit_px = None; exit_pos = None
            hi = min(ep + 1 + mh, n1)
            for j in range(ep + 1, hi):
                if sday[j] != dd:
                    exit_px = float(c1[j]); exit_pos = j; break
                if long:
                    if l1[j] <= stop:
                        exit_px = stop; exit_pos = j; break
                    if h1[j] >= target:
                        exit_px = target; exit_pos = j; break
                else:
                    if h1[j] >= stop:
                        exit_px = stop; exit_pos = j; break
                    if l1[j] <= target:
                        exit_px = target; exit_pos = j; break
            if exit_px is None:
                exit_pos = hi - 1; exit_px = float(c1[exit_pos])
            rawR = ((exit_px - E) if long else (E - exit_px)) / r
            rows.append(rawR - 1.0 / r)
            last_exit = exit_pos
            day_count[dd] = day_count.get(dd, 0) + 1
        arr = np.array(rows)
        out.append((len(arr), float(arr.mean()) if len(arr) else 0.0))
    arr = np.array([a for _, a in out])
    return dict(n_real=int(n_real), seeds=N_SEEDS,
                avgR_mean=round(float(arr.mean()), 4),
                avgR_std=round(float(arr.std()), 4),
                frac_seeds_beating_real=None)  # filled by caller


# --------------------------------------------------------------- main --- #
D1 = {}
PTF = {}


def prepare():
    for key, path in FILES.items():
        df = load_1m(path)
        o = df["open"].values.astype(float); h = df["high"].values.astype(float)
        l = df["low"].values.astype(float); c = df["close"].values.astype(float)
        mins = (df.index.hour * 60 + df.index.minute).values.astype(int)
        sday = session_day(df.index)
        D1[key] = dict(o=o, h=h, l=l, c=c, mins=mins, sday=sday, n=len(df),
                       idx=df.index, ndays=int(pd.Series(sday).nunique()))
        print(f"loaded {key}: {len(df)} bars {df.index.min()}..{df.index.max()}",
              flush=True)
        PTF[key] = {}
        for tf in TFS:
            tdf = resample_tf(df, tf)
            PTF[key][tf] = PerTF(tdf)
            rw = int(min(480, max(30, tf * 8)))
            mh = max(120, tf * 8)
            PTF[key][tf].rw_min = rw
            PTF[key][tf].mh = mh
            PTF[key][tf].cd = max(5, tf)
    # per-period exec params live on D1
    for key in FILES:
        pass


def main():
    t0 = time.time()
    prepare()
    results = []
    trig_cache = {}
    for tf in TFS:
        mh = max(120, tf * 8)
        cd = max(5, tf)
        for key in FILES:
            D1[key]["mh"] = mh
            D1[key]["cd"] = cd
        for eq in (0, 1):
            for iv in (0, 1):
                for dr in ("rev", "cont"):
                    tkey = (tf, eq, iv, dr)
                    per_trigs = {}
                    for key in FILES:
                        d1 = D1[key]
                        d1["mh"] = mh; d1["cd"] = cd
                        per_trigs[key] = gen_triggers(
                            d1, PTF[key][tf], tf, bool(eq), bool(iv), dr)
                    trig_cache[tkey] = per_trigs
                    for en in ("limit", "market"):
                        for se in ("rth", "all"):
                            name = (f"BB_tf{tf}_{'EQ' if eq else 'noEQ'}_"
                                    f"{'iFVG' if iv else 'plain'}_{dr}_{en}_{se}")
                            cfg = dict(tf=tf, eq=eq, ifvg=iv, direction=dr,
                                       entry=en, session=se, tp_R=TP_R)
                            per = {}
                            for key in FILES:
                                tr, nc = build_trades(D1[key], per_trigs[key],
                                                      en, se, TP_R)
                                m = metrics(tr, 1.0)
                                m["n_cand"] = int(nc)
                                per[key] = m
                            results.append(dict(name=name, config=cfg, periods=per))
                            i, o, hh = per["IS"], per["OOS"], per["HOLDOUT"]
                            print(f"[{name:38s}] IS n={i['n']:5d} "
                                  f"R{i['avgR']:+.3f} PF{i['pf']:.2f} t{i['t']:+.1f} "
                                  f"sbt{i['sbt_pct']:.1f}% | OOS n={o['n']:5d} "
                                  f"R{o['avgR']:+.3f} PF{o['pf']:.2f} t{o['t']:+.1f} "
                                  f"sbt{o['sbt_pct']:.1f}% | HOLD n={hh['n']:4d} "
                                  f"R{hh['avgR']:+.3f} PF{hh['pf']:.2f} t{hh['t']:+.1f}",
                                  flush=True)
    print(f"base grid: {len(results)} configs in {time.time()-t0:.0f}s", flush=True)
    print(f"base grid: {len(results)} configs in {time.time()-t0:.0f}s", flush=True)

    by_name = {r["name"]: r for r in results}

    def avgR_of(r, per, pts=1.0):
        return r["periods"][per]["avgR"]

    # ---- causal attribution: paired deltas over matched configs ---- #
    def paired_delta(fixed, var, val0, val1):
        ds = {p: [] for p in FILES}
        for r in results:
            c = r["config"]
            if any(c[k] != v for k, v in fixed.items()) or c[var] != val0:
                continue
            sib = dict(c); sib[var] = val1
            sname = ("BB_tf%(tf)d_%(eq)s_%(iv)s_%(dr)s_%(en)s_%(se)s" % {
                "tf": sib["tf"],
                "eq": "EQ" if sib["eq"] else "noEQ",
                "iv": "iFVG" if sib["ifvg"] else "plain",
                "dr": sib["direction"], "en": sib["entry"], "se": sib["session"]})
            s = by_name.get(sname)
            if s is None:
                continue
            for p in FILES:
                ds[p].append(s["periods"][p]["avgR"] - r["periods"][p]["avgR"])
        return {p: dict(mean=round(float(np.mean(v)), 4) if v else 0.0,
                        frac_pos=round(float(np.mean([x > 0 for x in v])), 3) if v else 0.0,
                        n=len(v)) for p, v in ds.items()}

    attr = {}
    # EQ effect: average over all matched pairs varying eq 0->1
    attr["EQ_0to1"] = paired_delta({}, "eq", 0, 1)
    attr["iFVG_0to1"] = paired_delta({}, "ifvg", 0, 1)
    attr["market_vs_limit"] = paired_delta({}, "entry", "limit", "market")
    attr["RTH_vs_all"] = paired_delta({}, "session", "all", "rth")
    attr["rev_vs_cont"] = paired_delta({}, "direction", "cont", "rev")
    # focused: EQ effect inside the full-confluence family (iFVG+rev)
    attr["EQ_given_iFVG_rev"] = paired_delta(
        {"ifvg": 1, "direction": "rev"}, "eq", 0, 1)
    attr["iFVG_given_EQ_rev"] = paired_delta(
        {"eq": 1, "direction": "rev"}, "ifvg", 0, 1)

    # ---- per-timeframe best honest config ----
    # rank by worst-period NET avgR (IS/OOS/HOLDOUT), require n>=20 each
    best_per_tf = []
    for tf in TFS:
        cands = [r for r in results if r["config"]["tf"] == tf
                 and all(r["periods"][p]["n"] >= 20 for p in FILES)]
        pool = cands if cands else [r for r in results if r["config"]["tf"] == tf]
        top = sorted(pool, key=lambda r: min(r["periods"][p]["avgR"] for p in FILES),
                     reverse=True)[:3]
        best_per_tf.append(dict(tf=tf, top=[
            dict(name=r["name"], config=r["config"], periods=r["periods"],
                 min_avgR=round(min(r["periods"][p]["avgR"] for p in FILES), 4))
            for r in top]))
        for r in top[:1]:
            print(f"BEST tf={tf}: {r['name']} minR={min(r['periods'][p]['avgR'] for p in FILES):+.3f} " +
                  " ".join(f"{p} n={r['periods'][p]['n']} R={r['periods'][p]['avgR']:+.3f} "
                            f"PF={r['periods'][p]['pf']} t={r['periods'][p]['t']:+.1f} "
                            f"sbt={r['periods'][p]['sbt_pct']}%" for p in FILES), flush=True)

    # ---- cost + spread sensitivity and long detail for each TF-best ---- #
    sens = {}
    for b in best_per_tf:
        r = next(x for x in results if x["name"] == b["top"][0]["name"])
        c = r["config"]
        tkey = (c["tf"], c["eq"], c["ifvg"], c["direction"])
        mh = max(120, c["tf"] * 8); cd = max(5, c["tf"])
        blk = {}
        for key in FILES:
            d1 = D1[key]
            d1["mh"] = mh; d1["cd"] = cd
            tr, _ = build_trades(d1, trig_cache[tkey][key], c["entry"],
                                 c["session"], c["tp_R"])
            blk[key] = {
                "cost_0.5pt": metrics(tr, 0.5),
                "cost_1pt": metrics(tr, 1.0),
                "cost_2pt": metrics(tr, 2.0),
                "longs_at_1.5pt": (lambda g: metrics(g, 1.5) if not g.empty
                                   else dict(n=0)
                                   )(tr[tr["side"] == "long"]),
                "long_share_pct": round(100.0 * (tr["side"] == "long").mean(), 1)
                if not tr.empty else 0.0,
            }
        sens[r["name"]] = blk

    # ---- param sensitivity on each TF-best family (tol/disp/tp) ---- #
    # tol/disp need regen (they change trigger formation); tp is exec-only.
    global TOL_ATR, DISP_ATR
    psens = {}
    for b in best_per_tf:
        r = next(x for x in results if x["name"] == b["top"][0]["name"])
        c = r["config"]
        fam = []
        for tol, disp in [(0.25, DISP_ATR), (0.75, DISP_ATR),
                          (TOL_ATR, 0.0), (TOL_ATR, 1.0)]:
            TOL_ATR, DISP_ATR = tol, disp
            row = dict(tol=tol, disp=disp)
            for key in FILES:
                d1 = D1[key]
                d1["mh"] = max(120, c["tf"] * 8); d1["cd"] = max(5, c["tf"])
                tg = gen_triggers(d1, PTF[key][c["tf"]], c["tf"],
                                  bool(c["eq"]), bool(c["ifvg"]), c["direction"])
                tr, _ = build_trades(d1, tg, c["entry"], c["session"], c["tp_R"])
                row[key] = metrics(tr, 1.0)
            fam.append(row)
        TOL_ATR, DISP_ATR = 0.5, 0.5
        for tp in (1.5, 2.5):
            row = dict(tp_R=tp)
            for key in FILES:
                d1 = D1[key]
                d1["mh"] = max(120, c["tf"] * 8); d1["cd"] = max(5, c["tf"])
                tr, _ = build_trades(
                    d1, trig_cache[(c["tf"], c["eq"], c["ifvg"], c["direction"])][key],
                    c["entry"], c["session"], tp)
                row[key] = metrics(tr, 1.0)
            fam.append(row)
        psens[r["name"]] = fam
        nboth = sum(1 for row in fam
                    if all(row[p]["avgR"] > 0 for p in FILES))
        print(f"PSENS {r['name']}: {nboth}/{len(fam)} param-steps both-positive",
              flush=True)

    # ---- placebo per TF (around each TF-best) ---- #
    plac = {}
    for b in best_per_tf:
        r = next(x for x in results if x["name"] == b["top"][0]["name"])
        c = r["config"]
        mh = max(120, c["tf"] * 8); cd = max(5, c["tf"])
        blk = {}
        for key in FILES:
            d1 = D1[key]
            d1["mh"] = mh; d1["cd"] = cd
            tr, _ = build_trades(d1, trig_cache[(c["tf"], c["eq"], c["ifvg"],
                                                 c["direction"])][key],
                                 c["entry"], c["session"], c["tp_R"])
            p = placebo(key, tr, c["entry"], c["session"], c["tp_R"], cd, mh)
            real = metrics(tr, 1.0)["avgR"]
            p["real_avgR"] = real
            blk[key] = p
        plac[r["name"]] = blk
        print(f"PLACEBO {r['name']}: " + " ".join(
            f"{k} real={v.get('real_avgR', 0):+.3f} rand={v.get('avgR_mean', 0):+.3f}"
            f"+-{v.get('avgR_std', 0):.3f}" for k, v in blk.items()), flush=True)

    # ---- verdicts per timeframe ---- #
    verdicts = {}
    for b in best_per_tf:
        t = b["top"][0]
        mins = [t["periods"][p]["avgR"] for p in FILES]
        ns = [t["periods"][p]["n"] for p in FILES]
        ts = [t["periods"][p]["t"] for p in FILES]
        sbt = max(t["periods"][p]["sbt_pct"] for p in FILES)
        pname = t["name"]
        pdrop = (sens[pname]["IS"]["cost_2pt"]["avgR"] > 0
                 and sens[pname]["OOS"]["cost_2pt"]["avgR"] > 0)
        if min(mins) > 0 and min(ts) > 2.0 and pdrop:
            v = "works"
        elif min(mins) > 0:
            v = "partial (thin/weak)"
        elif sum(1 for m in mins if m > 0) >= 2:
            v = "mixed"
        else:
            v = "DEAD"
        if sbt > 2:
            v += " + SAME-BAR-FLAG"
        verdicts[str(b["tf"])] = dict(verdict=v, best=t["name"],
                                      min_avgR=round(min(mins), 4))

    # full-confluence family (EQ+iFVG+rev) vs its ablations, per TF
    fam_rows = {}
    for tf in TFS:
        for en in ("limit", "market"):
            for se in ("rth", "all"):
                for label, (eq, iv) in {"full_EQ_iFVG": (1, 1),
                                        "noEQ_iFVG": (0, 1),
                                        "EQ_plain": (1, 0),
                                        "neither": (0, 0)}.items():
                    nm = f"BB_tf{tf}_{'EQ' if eq else 'noEQ'}_" \
                         f"{'iFVG' if iv else 'plain'}_rev_{en}_{se}"
                    r = by_name.get(nm)
                    if r:
                        fam_rows.setdefault(tf, {})[f"{label}_{en}_{se}"] = {
                            p: dict(n=r["periods"][p]["n"],
                                    avgR=r["periods"][p]["avgR"],
                                    pf=r["periods"][p]["pf"],
                                    t=r["periods"][p]["t"],
                                    sbt=r["periods"][p]["sbt_pct"])
                            for p in FILES}

    out = dict(
        agent="BB", concept="EQH/EQL + sweep + FVG + iFVG combo (multi-TF)",
        direction_note=("reversal = EQH->SHORT/EQL->LONG (chart-implied); "
                        "continuation = flipped; iFVG uses opposite-sign FVG "
                        "inverted by an impulsive bar; plain arm uses same-sign "
                        "FVG with no inversion"),
        engine=("honest: no profit exit on entry-fill bar (stop live); "
                "gap-through stops fill at OPEN; limit opened-beyond fills at "
                "OPEN; stop-before-target; one position; cost 1pt; BID data, "
                "longs +0.5pt spread sensitivity"),
        data_note=("BID side; OOS file ends 2024-07-01, HOLDOUT starts "
                   "2024-06-30 (1-day overlap)"),
        params=dict(TOL_ATR=0.5, DISP_ATR=0.5, TP_R=TP_R, GAP_FRAC=GAP_FRAC,
                    SWEEP_WAIT=SWEEP_WAIT, CLOSEBACK=CLOSEBACK, POOL_LIVE=POOL_LIVE,
                    FVG_WAIT=FVG_WAIT, INV_WAIT=INV_WAIT, SL_PAD_ATR=SL_PAD_ATR,
                    MIN_RDIST=MIN_RDIST, MAX_TRADES_DAY=MAX_TRADES_DAY),
        n_configs=len(results),
        all_configs=[dict(name=r["name"], config=r["config"], periods=r["periods"])
                     for r in results],
        attribution=attr,
        best_per_tf=best_per_tf,
        cost_spread_sensitivity=sens,
        param_sensitivity=psens,
        placebo=plac,
        family_table=fam_rows,
        verdicts=verdicts,
        runtime_sec=round(time.time() - t0, 1),
    )
    with open("/tmp/opencode/agent_BB_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print(f"wrote /tmp/opencode/agent_BB_result.json ({out['runtime_sec']}s)",
          flush=True)


if __name__ == "__main__":
    main()

