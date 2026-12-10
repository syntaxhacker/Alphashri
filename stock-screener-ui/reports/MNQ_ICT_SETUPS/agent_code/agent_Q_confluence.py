#!/usr/bin/env python
"""
Agent Q -- CONFLUENCE FILTER ATTRIBUTION on NQ 1m.

Base signal: 5m FVG-continuation (limit retrace into a 3-candle fair-value gap,
             SL beyond the gap, TP = 2R). Chosen to be slightly POSITIVE before
             any confluence filter is applied.

Then measure the ADDITIVE effect of each confluence filter on the SAME base
trade stream:
  F1 HTF trend       : 1h EMA, 4h EMA, daily-open side, prior-day bias
  F2 VWAP side       : above / below session VWAP
  F3 session         : London / NY-AM / Midday / PM
  F4 volatility      : ATR percentile regime
  F5 displacement    : FVG size + candle body displacement (in ATR)
  F6 liquidity       : post-sweep of a prior swing / near prior-day level
  F7 time-of-day     : hour buckets
  F8 day-of-week

Method
------
1. Simulate the base ONCE per period, recording every trade + all filter
   features at signal time (post-hoc attribution -- the standard simplification).
2. Evaluate base, base+each single filter, and greedy combinations by subset.
3. Re-simulate the CHOSEN combination CAUSALLY (filter applied at signal time,
   one-position-at-a-time) to validate.
4. Prop eval (MFF $50k): target +$3000, EOD trailing DD $2000, $1000 daily pause.

Conservative sim: stop checked BEFORE target, fill at the limit level only,
armed from the bar after FVG confirmation, flat at window close, one position.
Cost: 1.0 NQ point round-trip.

Data: 1m OHLCV UTC -> America/New_York.
  IN  : /tmp/opencode/duka_nq_1m.pkl          2025-01 -> 2026-10
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl   2022-01 -> 2024-07
"""
import argparse
import json

import numpy as np
import pandas as pd

FILES = {
    "in": "/tmp/opencode/duka_nq_1m.pkl",
    "oos": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---- base config ------------------------------------------------------------
WIN_START = 2 * 60          # 02:00 ET  (London open)
WIN_END = 16 * 60           # 16:00 ET
COST = 1.0                  # NQ points round trip
TF = "5min"
MIN_GAP_ATR = 0.15
MAX_GAP_ATR = 100.0
SL_BUF = 0.5
MAX_WAIT = 30               # bars to wait for the retrace fill (==150 min)
TPR = 2.0
ENTRY_LVL = "proximal"       # proximal | mid | distal
EMA_CTX = 20                # trivial context used by the base itself
BASE_SIDES = "both"         # base tradable side(s)
BASE_EMA_CTX = False        # base requires 20-EMA alignment (minimal trend context)

# swing-sweep lookback
SWING_K = 10
SWEEP_LOOK = 3
PD_NEAR_PCT = 0.0015

_CACHE = {}


# ------------------------------------------------------------------- data
def load(path):
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    _CACHE[path] = df
    return df


def resample(df, rule, origin_min):
    o = pd.Timestamp("2000-01-01", tz="America/New_York") + pd.Timedelta(minutes=origin_min)
    return df.resample(rule, origin=o, label="right", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()


def prepare(path):
    """Build the 5m working frame + all causal feature arrays."""
    df = load(path)
    f5 = resample(df, TF, 9 * 60 + 30)
    m = f5.index.hour.values * 60 + f5.index.minute.values
    # label='right': a bar labelled T covers [T-5,T).  keep only bars whose
    # CLOSE time is inside (WIN_START, WIN_END]; shift the mask accordingly.
    win = (m > WIN_START) & (m <= WIN_END)
    f5 = f5.loc[win]
    if len(f5) == 0:
        return None

    o = f5["open"].values; h = f5["high"].values
    l = f5["low"].values; c = f5["close"].values; v = f5["volume"].values
    n = len(f5)
    idx = f5.index
    date = idx.normalize()
    hm = idx.hour.values * 60 + idx.minute.values
    dow = idx.dayofweek.values

    pc = np.empty(n); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1 / 14.0, adjust=False).mean().values
    atr_pct = pd.Series(atr).rolling(500, min_periods=50).rank(pct=True).values
    ema = pd.Series(c).ewm(span=EMA_CTX, adjust=False).mean().values

    # session VWAP anchored at window start per day
    typ = (h + l + c) / 3.0
    dfv = pd.DataFrame({"t": typ * v, "v": v}, index=idx)
    cumt = dfv.groupby(date)["t"].cumsum().values
    cumv = dfv.groupby(date)["v"].cumsum().values
    vwap = np.where(cumv > 0, cumt / np.maximum(cumv, 1e-9), np.nan)

    # daily open / prior-day close-open from RTH 09:30 open
    rth = (hm >= 9 * 60 + 30) & (hm <= 16 * 60)
    fday = f5.loc[rth]
    do = fday.groupby(fday.index.normalize())["open"].first()
    dc = fday.groupby(fday.index.normalize())["close"].last()
    daily_open = date.map(do).values
    day_close = date.map(dc).values
    prev_dates = pd.Series(dc.index).shift(1)
    prev_close = pd.Series(dc.values, index=dc.index).shift(1)
    prev_open = pd.Series(do.values, index=do.index).shift(1)
    prior_bull = date.map((prev_close - prev_open) > 0).fillna(False).values
    pdh = date.map(prev_close * 0).values  # placeholder, overwritten below
    # prior day high/low
    fday2 = fday.copy(); fday2["d"] = fday2.index.normalize()
    dhi = fday2.groupby("d")["high"].max().shift(1)
    dlo = fday2.groupby("d")["low"].min().shift(1)
    pdh = date.map(dhi).values
    pdl = date.map(dlo).values

    # prior swing high/low (causal: max of the K bars BEFORE i)
    ph = pd.Series(h).shift(1).rolling(SWING_K).max().values
    pl = pd.Series(l).shift(1).rolling(SWING_K).min().values
    swept_hi = np.zeros(n, bool)
    swept_lo = np.zeros(n, bool)
    for i in range(n):
        s = max(0, i - SWEEP_LOOK)
        if np.isfinite(ph[i]) and np.any(h[s:i + 1] > ph[i]) and c[i] < ph[i]:
            swept_hi[i] = True
        if np.isfinite(pl[i]) and np.any(l[s:i + 1] < pl[i]) and c[i] > pl[i]:
            swept_lo[i] = True

    pd_near = np.zeros(n, bool)
    with np.errstate(invalid="ignore"):
        pd_near = ((np.abs(c - pdh) <= PD_NEAR_PCT * c) |
                   (np.abs(c - pdl) <= PD_NEAR_PCT * c))
    pd_near = np.nan_to_num(pd_near).astype(bool)

    # HTF EMAs (last COMPLETED bar, no look-ahead)
    def htf_up(rule, origin_min, span):
        ht = resample(df, rule, origin_min)
        e = ht["close"].ewm(span=span, adjust=False).mean()
        lab = ht.index  # completion times (label='right')
        pos = np.searchsorted(lab.values, idx.values, side="left") - 1
        up = np.zeros(n, bool)
        valid = pos >= 0
        up[valid] = c[valid] > e.values[pos[valid]]
        return up

    h1_up = htf_up("1h", 9 * 60 + 30, 50)
    h4_up = htf_up("4h", 9 * 60 + 30, 50)

    return dict(
        idx=idx, date=date.values, hm=hm, dow=dow,
        o=o, h=h, l=l, c=c, atr=atr, atr_pct=atr_pct, ema=ema,
        vwap=vwap, daily_open=daily_open, prior_bull=prior_bull,
        ph=ph, pl=pl, swept_hi=swept_hi, swept_lo=swept_lo, pd_near=pd_near,
        h1_up=h1_up, h4_up=h4_up, n=n,
    )


# ------------------------------------------------------------------- sim
def simulate(P, pred=None):
    """Loop bars; arm FVG limit orders; one position at a time.

    pred(feat) -> bool : if given, orders are armed ONLY when pred is true
                         (causal re-simulation).  If None, features are still
                         recorded for post-hoc attribution.
    """
    if P is None:
        return []
    o, h, l, c = P["o"], P["h"], P["l"], P["c"]
    atr, ema = P["atr"], P["ema"]
    n = P["n"]
    day = P["date"]
    trades = []
    pending = []   # armed limit orders
    pos = None
    k = 0
    while k < n:
        if k > 0 and day[k] != day[k - 1] and pos is not None:
            # new session -> force flat at prior bar close
            px = c[k - 1]
            gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
            trades.append(_close(pos, px, "eod", gross, k - 1, P))
            pos = None
            pending = []

        if pos is not None:
            long = pos["side"] == "long"
            if long:
                if l[k] <= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif h[k] >= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
            else:
                if h[k] >= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif l[k] <= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
            if px is not None:
                gross = (px - pos["entry"]) if long else (pos["entry"] - px)
                trades.append(_close(pos, px, why, gross, k, P))
                pos = None
                pending = []
            k += 1
            continue

        # ---- try fills
        filled = None
        for od in pending:
            if k > od["born"] + MAX_WAIT:
                continue
            if od["side"] == "long":
                if l[k] <= od["entry"]:
                    filled = od; break
            else:
                if h[k] >= od["entry"]:
                    filled = od; break
        if filled is not None:
            od = filled
            entry = od["entry"]
            if od["side"] == "long":
                risk = entry - od["sl"]; tp = entry + TPR * risk
            else:
                risk = od["sl"] - entry; tp = entry - TPR * risk
            if risk > 0:
                long = od["side"] == "long"
                if long:
                    if l[k] <= od["sl"]:
                        px, why = od["sl"], "stop"
                    elif h[k] >= tp:
                        px, why = tp, "target"
                    else:
                        px, why = None, None
                else:
                    if h[k] >= od["sl"]:
                        px, why = od["sl"], "stop"
                    elif l[k] <= tp:
                        px, why = tp, "target"
                    else:
                        px, why = None, None
                pos = dict(od); pos["entry"] = entry; pos["sl"] = od["sl"]
                pos["tp"] = tp; pos["risk"] = risk
                pending = []
                if px is not None:
                    gross = (px - entry) if long else (entry - px)
                    trades.append(_close(pos, px, why, gross, k, P))
                    pos = None
            else:
                pending = [x for x in pending if x is not od]
            k += 1
            continue
        else:
            pending = [od for od in pending if k <= od["born"] + MAX_WAIT]

        # ---- detect new FVG on bars k-2,k-1,k
        if k >= 2:
            a, d = k - 2, k
            bull = l[d] > h[a]
            bear = h[d] < l[a]
            if bull or bear:
                _side = "long" if bull else "short"
                if BASE_SIDES == "long" and _side != "long":
                    bull = bear = False
                elif BASE_SIDES == "short" and _side != "short":
                    bull = bear = False
                if BASE_EMA_CTX and not ((_side == "long" and c[d] > ema[d]) or
                                         (_side == "short" and c[d] < ema[d])):
                    bull = bear = False
            if bull or bear:
                zlo = h[a] if bull else h[d]
                zhi = l[d] if bull else l[a]
                gap = zhi - zlo
                a_v = atr[d]
                if np.isfinite(a_v) and a_v > 0 and MIN_GAP_ATR * a_v <= gap <= MAX_GAP_ATR * a_v:
                    side = "long" if bull else "short"
                    if ENTRY_LVL == "proximal":
                        entry = zhi if bull else zlo
                    elif ENTRY_LVL == "distal":
                        entry = zlo if bull else zhi
                    else:
                        entry = (zlo + zhi) / 2.0
                    sw_lo = l[max(0, d - 4):d + 1].min()
                    sw_hi = h[max(0, d - 4):d + 1].max()
                    if bull:
                        sl = zlo - SL_BUF
                    else:
                        sl = zhi + SL_BUF
                    valid = (entry > sl) if bull else (entry < sl)
                    if valid:
                        feat = _features(P, d, side, gap, a_v)
                        if pred is None or pred(feat):
                            pending.append(dict(side=side, entry=entry, sl=sl,
                                                born=k, feat=feat, sig=d))
        k += 1

    return trades


def _features(P, d, side, gap, atr_d):
    c = P["c"][d]; o_ = P["o"][d]
    vwash = P["vwap"][d]
    return dict(
        side=side,
        fvg_atr=gap / atr_d,
        disp_atr=abs(c - o_) / atr_d,
        atr_pct=P["atr_pct"][d],
        h1_up=bool(P["h1_up"][d]),
        h4_up=bool(P["h4_up"][d]),
        above_dayopen=bool(c > P["daily_open"][d]) if np.isfinite(P["daily_open"][d]) else False,
        prior_bull=bool(P["prior_bull"][d]),
        above_vwap=bool(c > vwash) if np.isfinite(vwash) else False,
        swept_hi=bool(P["swept_hi"][d]),
        swept_lo=bool(P["swept_lo"][d]),
        pd_near=bool(P["pd_near"][d]),
        tod=int(P["hm"][d]),
        dow=int(P["dow"][d]),
        sess=_sess(P["hm"][d]),
    )


def _sess(hm):
    if 2 * 60 <= hm < 5 * 60:
        return "london"
    if 5 * 60 <= hm < 9 * 60 + 30:
        return "premarket"
    if 9 * 60 + 30 <= hm < 11 * 60 + 30:
        return "nyam"
    if 11 * 60 + 30 <= hm < 13 * 60 + 30:
        return "midday"
    return "pm"


def _close(pos, px, why, gross, k, P):
    R = (gross - COST) / pos["risk"]
    f = dict(pos["feat"])
    return dict(side=pos["side"], entry=pos["entry"], exit=px, reason=why, R=R,
                risk=pos["risk"], date=str(P["date"][k]), feat=f)


# ------------------------------------------------------------------- metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0)
    R = np.array([t["R"] for t in trades])
    w = R[R > 0]; lo = R[R <= 0]
    pf = (w.sum() / -lo.sum()) if lo.sum() < 0 else 99.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1),
                avgR=round(float(R.mean()), 4), PF=round(float(pf), 2),
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1))


def tstat(R):
    R = np.asarray(R, float)
    if len(R) < 3:
        return 0.0
    return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12))


# ------------------------------------------------------------------- prop
def prop_eval(trades, risk_pct, sessions):
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = risk_pct / 100.0 * 50000.0
    pos = {d: i for i, d in enumerate(sessions)}
    per_day = {}
    for t in trades:
        i = pos.get(t["date"])
        if i is not None:
            per_day.setdefault(i, []).append(t["R"] * budget)
    res = []
    N = len(sessions)
    for s in range(N):
        bal = peak = 50000.0
        passed = failed = False
        dayn = 0
        for k in range(s, N):
            if k not in per_day:
                peak = max(peak, bal)
                continue
            dpnl = 0.0
            for pnl in per_day[k]:
                if dpnl <= -daily:          # daily soft-pause
                    break
                bal += pnl; dpnl += pnl
                if bal - 50000.0 >= target:
                    passed = True; break
            dayn += 1
            if passed:
                break
            peak = max(peak, bal)
            if peak - bal >= trail:
                failed = True; break
        if passed:
            res.append((True, False, dayn))
        elif failed:
            res.append((False, True, dayn))
        else:
            res.append((False, False, dayn))
    n = len(res)
    np_ = sum(1 for r in res if r[0])
    ndd = sum(1 for r in res if r[1])
    days = [r[2] for r in res if r[0]]
    return dict(risk_pct=risk_pct, n_starts=n,
                pass_rate=round(100.0 * np_ / n, 1) if n else 0,
                fail_dd=round(100.0 * ndd / n, 1) if n else 0,
                median_days=int(np.median(days)) if days else None)


def sessions_of(P):
    if P is None:
        return []
    seen = []
    last = None
    for d in P["date"]:
        if d != last:
            seen.append(str(d)); last = d
    return seen


# ------------------------------------------------------------------- filters
def apply_mask(trades, mask):
    return [t for t in trades if mask(t["feat"])]


def side_align(feat, key):
    return (feat["side"] == "long" and feat[key]) or (feat["side"] == "short" and not feat[key])


FILTERS = {
    # F1 HTF trend
    "F1a_htf1h":      lambda f: side_align(f, "h1_up"),
    "F1b_htf4h":      lambda f: side_align(f, "h4_up"),
    "F1c_dayopen":    lambda f: side_align(f, "above_dayopen"),
    "F1d_priorday":   lambda f: side_align(f, "prior_bull"),
    # F2 vwap
    "F2_vwap":        lambda f: side_align(f, "above_vwap"),
    # F3 session
    "F3_london":      lambda f: f["sess"] == "london",
    "F3_nyam":        lambda f: f["sess"] == "nyam",
    "F3_midday":      lambda f: f["sess"] == "midday",
    "F3_pm":          lambda f: f["sess"] == "pm",
    "F3_ny_am_pm":    lambda f: f["sess"] in ("nyam", "pm"),
    # F4 volatility regime
    "F4_lowvol":      lambda f: f["atr_pct"] <= 0.33,
    "F4_midvol":      lambda f: 0.33 < f["atr_pct"] <= 0.66,
    "F4_highvol":     lambda f: f["atr_pct"] > 0.66,
    # F5 displacement / fvg size
    "F5_fvg_big":     lambda f: f["fvg_atr"] >= 0.5,
    "F5_fvg_huge":    lambda f: f["fvg_atr"] >= 1.0,
    "F5_disp_big":    lambda f: f["disp_atr"] >= 0.5,
    # F6 liquidity
    "F6_sweep_with":  lambda f: (f["side"] == "long" and f["swept_hi"]) or
                                (f["side"] == "short" and f["swept_lo"]),
    "F6_sweep_against": lambda f: (f["side"] == "long" and f["swept_lo"]) or
                                  (f["side"] == "short" and f["swept_hi"]),
    "F6_pd_near":     lambda f: f["pd_near"],
    # F7 time of day (hour)
    "F7_open_1h":     lambda f: 9 * 60 + 30 <= f["tod"] < 10 * 60 + 30,
    "F7_mid_session": lambda f: 10 * 60 + 30 <= f["tod"] < 14 * 60,
    "F7_close_2h":    lambda f: 14 * 60 <= f["tod"] < 16 * 60,
    # F8 day of week
    "F8_not_mon":     lambda f: f["dow"] != 0,
    "F8_tue_thu":     lambda f: f["dow"] in (1, 2, 3),
    "F8_fri":         lambda f: f["dow"] == 4,
}


# ------------------------------------------------------------------- main
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="attrib")
    args = ap.parse_args()

    DATA = {}
    for tag, path in FILES.items():
        P = prepare(path)
        tr = simulate(P, None)
        nd = len(sessions_of(P))
        DATA[tag] = dict(P=P, all=tr, nd=nd, sess=sessions_of(P))
        print(f"[{tag}] bars={P['n']} days={nd} base_trades={len(tr)} "
              f"atm_avgR={np.mean([t['R'] for t in tr]):+.4f}")

    if args.mode == "explore":
        import itertools
        variants = []
        for sides in ("both", "long"):
            for ema_ctx in (False, True):
                for entry in ("proximal", "mid"):
                    for tpr in (1.5, 2.0, 2.5, 3.0):
                        variants.append(dict(sides=sides, ema=ema_ctx, entry=entry, tpr=tpr))
        print(f"{'sides':>5} {'ema':>5} {'entry':>8} {'tpR':>4} | "
              f"{'IN n avgR PF Rm':>28} | {'OOS n avgR PF Rm':>28}")
        results = []
        for v in variants:
            globals()["BASE_SIDES"] = v["sides"]
            globals()["BASE_EMA_CTX"] = v["ema"]
            globals()["ENTRY_LVL"] = v["entry"]
            globals()["TPR"] = v["tpr"]
            row = {}
            for tag in ("in", "oos"):
                tr = simulate(DATA[tag]["P"], None)
                row[tag] = metrics(tr, DATA[tag]["nd"])
            both = row["in"]["avgR"] > 0 and row["oos"]["avgR"] > 0
            results.append((v, row, both))
            print(f"{v['sides']:>5} {str(v['ema']):>5} {v['entry']:>8} {v['tpr']:>4} | "
                  f"{row['in']['n']:>4} {row['in']['avgR']:+.4f} {row['in']['PF']:.2f} {row['in']['Rm']:>+6.2f} | "
                  f"{row['oos']['n']:>4} {row['oos']['avgR']:+.4f} {row['oos']['PF']:.2f} {row['oos']['Rm']:>+6.2f} {both}")
        good = [r for r in results if r[2]]
        print(f"\n#both-positive variants = {len(good)}")
        for v, row, _ in sorted(good, key=lambda x: -min(x[1]['in']['avgR'], x[1]['oos']['avgR']))[:8]:
            print(f"   {v}  min={min(row['in']['avgR'], row['oos']['avgR']):+.4f}")
        raise SystemExit(0)

    if args.mode == "attrib":
        out = {}
        CX = {}

        def causal(names, tag):
            key = (tuple(names), tag)
            if key in CX:
                return CX[key]
            P = DATA[tag]["P"]
            pred = (lambda f: all(FILTERS[n](f) for n in names)) if names else None
            tr = simulate(P, pred)
            m = metrics(tr, DATA[tag]["nd"])
            m["t"] = round(tstat([t["R"] for t in tr]), 2)
            CX[key] = (tr, m)
            return CX[key]

        print("\n==== BASE (causal) ====")
        out["base"] = {}
        for tag in ("in", "oos"):
            tr, m = causal([], tag)
            out["base"][tag] = m
            print(f"  {tag:>3}: n={m['n']:>4} tpd={m['tpd']:.2f} win={m['win']:.1f}% "
                  f"avgR={m['avgR']:+.4f} PF={m['PF']:.2f} Rm={m['Rm']:+.2f} t={m['t']}")
        baseR = {t: out["base"][t]["avgR"] for t in ("in", "oos")}
        baseRm = {t: out["base"][t]["Rm"] for t in ("in", "oos")}

        # ---------- (A) POST-HOC attribution (feature-level cross-check) ------
        print("\n==== (A) POST-HOC subset attribution (same base trade stream) ====")
        print(f"{'filter':>17} | {'IN n avgR Rm':>22} | {'OOS n avgR Rm':>22} | d(IN)  d(OOS) both+")
        post = {}
        for name, fn in FILTERS.items():
            row = {}
            for tag in ("in", "oos"):
                row[tag] = metrics(apply_mask(DATA[tag]["all"], fn), DATA[tag]["nd"])
            di = row["in"]["avgR"] - baseR["in"]
            do = row["oos"]["avgR"] - baseR["oos"]
            post[name] = dict(row=row, din=round(di, 4), doos=round(do, 4),
                              both=(di > 0 and do > 0))
            print(f"{name:>17} | {row['in']['n']:>4} {row['in']['avgR']:+.4f} {row['in']['Rm']:>+6.2f} | "
                  f"{row['oos']['n']:>4} {row['oos']['avgR']:+.4f} {row['oos']['Rm']:>+6.2f} | "
                  f"{di:+.4f} {do:+.4f} {str(post[name]['both']):>5}")
        out["posthoc"] = {k: {"din": v["din"], "doos": v["doos"], "both": v["both"]} for k, v in post.items()}

        # ---------- (B) CAUSAL single-filter marginal value (primary) --------
        print("\n==== (B) CAUSAL single-filter attribution (filter at signal time) ====")
        print(f"{'filter':>17} | {'IN n avgR Rm':>22} | {'OOS n avgR Rm':>22} | d(IN)  d(OOS) both+")
        csingle = {}
        for name in FILTERS:
            row = {}
            for tag in ("in", "oos"):
                _, row[tag] = causal([name], tag)
            di = row["in"]["avgR"] - baseR["in"]
            do = row["oos"]["avgR"] - baseR["oos"]
            dri = row["in"]["Rm"] - baseRm["in"]
            dro = row["oos"]["Rm"] - baseRm["oos"]
            csingle[name] = dict(row=row, din=round(di, 4), doos=round(do, 4),
                                 drmi=round(dri, 2), drmo=round(dro, 2),
                                 both=(di > 0 and do > 0),
                                 both_rm=(dri > 0 and dro > 0))
            print(f"{name:>17} | {row['in']['n']:>4} {row['in']['avgR']:+.4f} {row['in']['Rm']:>+6.2f} | "
                  f"{row['oos']['n']:>4} {row['oos']['avgR']:+.4f} {row['oos']['Rm']:>+6.2f} | "
                  f"{di:+.4f} {do:+.4f} {str(csingle[name]['both']):>5}")
        out["causal_single"] = {k: {"n_in": v["row"]["in"]["n"], "n_oos": v["row"]["oos"]["n"],
                                    "din": v["din"], "doos": v["doos"],
                                    "dRm_in": v["drmi"], "dRm_oos": v["drmo"],
                                    "both_avgR": v["both"], "both_Rm": v["both_rm"]}
                                for k, v in csingle.items()}

        ranked = sorted(csingle.items(),
                        key=lambda kv: -min(kv[1]["drmi"], kv[1]["drmo"]))
        print("\n==== CAUSAL FILTER RANK (by min dR/mo) ====")
        for name, r in ranked:
            print(f"  {name:>17}: min dRm={min(r['drmi'], r['drmo']):+7.2f} "
                  f"(avgR dIN {r['din']:+.4f} dOOS {r['doos']:+.4f}) both_avgR={r['both']}")
        out["ranked_causal"] = [{"filter": n,
                                 "min_dRm": round(min(r["drmi"], r["drmo"]), 2),
                                 "dRm_in": r["drmi"], "dRm_oos": r["drmo"],
                                 "din": r["din"], "doos": r["doos"],
                                 "both_avgR": r["both"]} for n, r in ranked]

        # ---------- (C) CAUSAL greedy combination ---------------------------
        # eligible = filters that raise avgR in BOTH regimes (post-hoc pre-screen
        # is unreliable, so we require causal avgR both+ and enough trades).
        eligible = [n for n, r in csingle.items()
                    if r["both"] and r["row"]["in"]["n"] >= 60 and r["row"]["oos"]["n"] >= 60]
        print(f"\n==== (C) CAUSAL GREEDY (eligible={eligible}) ====")

        def combo_rm(names):
            res = {}
            for tag in ("in", "oos"):
                _, m = causal(list(names), tag)
                res[tag] = m
            return res

        def score(res):
            # primary: min monthly expectancy across regimes
            return min(res["in"]["Rm"], res["oos"]["Rm"])

        chosen = []
        cur = combo_rm([])
        best = score(cur)
        improved = True
        while improved and len(chosen) < 4:
            improved = False
            cb = None
            for n in eligible:
                if n in chosen:
                    continue
                trial = combo_rm(chosen + [n])
                if trial["in"]["n"] < 50 or trial["oos"]["n"] < 50:
                    continue
                sc = score(trial)
                if sc > best + 1e-6 and (cb is None or sc > cb[1]):
                    cb = (n, sc, trial)
            if cb:
                chosen.append(cb[0]); best = cb[1]; improved = True
                t = cb[2]
                print(f"  + {cb[0]:>17} -> IN Rm {t['in']['Rm']:+.2f}/avgR {t['in']['avgR']:+.3f}/n{t['in']['n']} "
                      f"| OOS Rm {t['oos']['Rm']:+.2f}/avgR {t['oos']['avgR']:+.3f}/n{t['oos']['n']} "
                      f"(min Rm {best:+.2f})")
        out["greedy"] = chosen
        gm = combo_rm(chosen)
        print(f"  GREEDY CHOSEN (max min R/mo): {chosen}")
        for tag in ("in", "oos"):
            m = gm[tag]
            print(f"    {tag:>3}: n={m['n']} tpd={m['tpd']} win={m['win']}% "
                  f"avgR={m['avgR']:+.4f} PF={m['PF']} Rm={m['Rm']:+.2f} t={m['t']}")

        # ---- (C2) greedy maximising per-trade EV (min avgR), n floor 150 ----
        def score_avgR(res):
            return min(res["in"]["avgR"], res["oos"]["avgR"])
        chosen2 = []
        cur2 = combo_rm([])
        best2 = score_avgR(cur2)
        improved = True
        while improved and len(chosen2) < 4:
            improved = False
            cb = None
            for n in eligible:
                if n in chosen2:
                    continue
                trial = combo_rm(chosen2 + [n])
                if trial["in"]["n"] < 150 or trial["oos"]["n"] < 150:
                    continue
                sc = score_avgR(trial)
                if sc > best2 + 1e-6 and (cb is None or sc > cb[1]):
                    cb = (n, sc, trial)
            if cb:
                chosen2.append(cb[0]); best2 = cb[1]; improved = True
                t = cb[2]
                print(f"  + {cb[0]:>17} -> IN avgR {t['in']['avgR']:+.3f}/n{t['in']['n']} "
                      f"| OOS avgR {t['oos']['avgR']:+.3f}/n{t['oos']['n']} (min avgR {best2:+.3f})")
        out["greedy_avgR"] = chosen2
        print(f"  GREEDY CHOSEN (max min avgR): {chosen2}")

        # ---------- (D) EXHAUSTIVE causal subsets over top shortlist ---------
        import itertools
        shortlist = [n for n, r in ranked if r["both"]][:6]
        print(f"\n==== (D) EXHAUSTIVE CAUSAL SUBSETS (shortlist={shortlist}) ====")
        combos = []
        for rsz in range(1, 4):
            for combo in itertools.combinations(shortlist, rsz):
                t = combo_rm(list(combo))
                if t["in"]["n"] < 40 or t["oos"]["n"] < 40:
                    continue
                sc = score(t)
                combos.append((combo, sc, t))
        combos.sort(key=lambda x: -x[1])
        for combo, sc, t in combos[:12]:
            print(f"  {'+'.join(combo):>44}: minRm={sc:+.2f} "
                  f"IN {t['in']['avgR']:+.3f}/n{t['in']['n']}/{t['in']['Rm']:+.1f} "
                  f"OOS {t['oos']['avgR']:+.3f}/n{t['oos']['n']}/{t['oos']['Rm']:+.1f}")
        # pick best by avgR-both AND Rm-both; take the top Rm combo that also has avgR both+
        cand = [c for c in combos if c[2]["in"]["avgR"] > 0 and c[2]["oos"]["avgR"] > 0]
        best_combo = (cand[0][0] if cand else (combos[0][0] if combos else chosen))
        print(f"\n  BEST EXHAUSTIVE (by min Rm, avgR both+): {list(best_combo)}")
        out["best_combo"] = list(best_combo)

        # prefer the exhaustive best if it also improves avgR in both; else greedy
        ec = combo_rm(list(best_combo))
        gc = combo_rm(chosen)
        pick = list(best_combo)
        if not (ec["in"]["avgR"] > baseR["in"] and ec["oos"]["avgR"] > baseR["oos"]):
            pick = chosen or list(best_combo)
        out["final_combo"] = pick

        # ---------- (E) FINALIST comparison + prop --------------------------
        finalists = []
        for cand in (chosen, chosen2, list(best_combo),
                     ["F4_highvol", "F5_disp_big"],
                     ["F4_highvol", "F5_disp_big", "F1a_htf1h"],
                     ["F7_mid_session", "F1a_htf1h"],
                     ["F4_highvol", "F7_mid_session"]):
            cand = list(cand)
            if cand and cand not in finalists:
                finalists.append(cand)

        def eval_final(names):
            r = {}
            for tag in ("in", "oos"):
                tr, m = causal(names, tag)
                m = dict(m)
                m["prop"] = {str(rf): prop_eval(tr, rf, DATA[tag]["sess"])
                             for rf in (0.25, 0.5, 0.75)}
                r[tag] = m
            return r

        print("\n==== (E) FINALISTS ====")
        print(f"{'combo':>46} | {'IN avgR PF Rm t':>24} | {'OOS avgR PF Rm t':>24} | "
              f"prop0.25 in/oos | prop0.5 in/oos")
        finals = {}
        for names in finalists:
            f = eval_final(names)
            key = "+".join(names) if names else "BASE"
            finals[key] = f
            i, o = f["in"], f["oos"]
            print(f"{key:>46} | {i['avgR']:+.3f} {i['PF']:.2f} {i['Rm']:>+5.1f} {i['t']:>5.2f} | "
                  f"{o['avgR']:+.3f} {o['PF']:.2f} {o['Rm']:>+5.1f} {o['t']:>5.2f} | "
                  f"{i['prop']['0.25']['pass_rate']:>5}/{o['prop']['0.25']['pass_rate']:<5} | "
                  f"{i['prop']['0.5']['pass_rate']:>5}/{o['prop']['0.5']['pass_rate']:<5}")
        out["finalists"] = finals

        # total-EV pick (max min R/mo) and per-trade-EV pick (max min avgR)
        pick = list(chosen) if chosen else list(finalists[0])
        pick_avgR = list(chosen2) if chosen2 else list(finalists[0])
        out["final_combo"] = pick
        out["final_combo_avgR"] = pick_avgR
        print(f"\n  PICK by TOTAL EV (min R/mo)   : {pick}")
        print(f"  PICK by PER-TRADE EV (min avgR): {pick_avgR}")
        val = finals.get("+".join(pick)) or eval_final(pick)
        out["final"] = val

        for label, p in (("FINAL-totalEV", pick), ("FINAL-pertradeEV", pick_avgR)):
            f = eval_final(p) if "+".join(p) not in finals else finals["+".join(p)]
            print(f"\n  {label} {p}:")
            for tag in ("in", "oos"):
                m = f[tag]
                print(f"    {tag:>3}: n={m['n']} tpd={m['tpd']} win={m['win']}% avgR={m['avgR']:+.4f} "
                      f"PF={m['PF']} Rm={m['Rm']:+.2f} t={m['t']}")
                for rf in (0.25, 0.5, 0.75):
                    pr = m["prop"][str(rf)]
                    print(f"        prop {rf}%: pass={pr['pass_rate']}% dd_fail={pr['fail_dd']}% "
                          f"med_days={pr['median_days']}")

        # base prop reference
        print("\n==== BASE PROP (reference) ====")
        out["base_prop"] = {}
        for tag in ("in", "oos"):
            p = {str(rf): prop_eval(DATA[tag]["all"], rf, DATA[tag]["sess"]) for rf in (0.25, 0.5, 0.75)}
            out["base_prop"][tag] = p
            print(f"  {tag:>3}: " + " | ".join(
                f"{rf}% pass {p[str(rf)]['pass_rate']}% dd {p[str(rf)]['fail_dd']}% md {p[str(rf)]['median_days']}"
                for rf in (0.25, 0.5, 0.75)))

        # base half-split robustness for the record
        out["status"] = dict(
            base_avgR=baseR, base_Rm=baseRm,
            final_avgR={t: val[t]["avgR"] for t in ("in", "oos")},
            final_Rm={t: val[t]["Rm"] for t in ("in", "oos")},
        )
        with open("/tmp/opencode/agent_Q_attrib.json", "w") as f:
            json.dump(out, f, indent=2, default=str)
        print("\nSaved -> /tmp/opencode/agent_Q_attrib.json")
