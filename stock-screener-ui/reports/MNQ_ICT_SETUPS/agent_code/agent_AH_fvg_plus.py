#!/usr/bin/env python
"""
Agent AH -- IMPROVE agent J's validated FVG-continuation on NQ.

Baseline (J): 15m both-sides with-trend FVG continuation, LIMIT at fresh FVG
midpoint on first retrace, gap>=0.35*ATR(14), SL=far edge-1pt, TP=2R, RTH,
flat at close, cost 1pt.  IS +0.444R PF1.85, OOS +0.370R PF1.67.

Levers tested (causal, applied at signal time):
  (a) TF            3m/5m/10m/15m/30m
  (b) VOL-REGIME    ATR(14) percentile > 0.66 (window = 10 sessions, causal)
  (c) MID-SESSION   signal 10:30-14:00 ET vs all-RTH
  (d) DISPLACEMENT  middle candle body >= 0.5*ATR
  (e) ENTRY LEVEL   proximal / mid(50%) / OTE(62%) / OTE(79%)
  (f) EXIT          fixed 1.5R/2R/2.5R, trail 1.5R-after-2R, time exit
  (g) DIRECTION     both / long-only
  (h) GAP           0.2 / 0.35 / 0.5 *ATR

Engine (STRICT, no look-ahead):
  * 3-bar FVG confirmed at close of bar k, order armed from bar k+1
  * fill on bars AFTER signal; if fill bar opened beyond the limit -> fill OPEN
  * within a bar: STOP checked before TARGET
  * one position at a time; pending orders cleared when a trade opens
  * flat at session close (RTH 09:30-16:00 ET); cost 1.0pt (report 0.5/2.0)
  * placebo = same-frequency random entries, same SL/TP mechanics
"""
import argparse
import json

import numpy as np
import pandas as pd

FILES = {
    "in": "/tmp/opencode/duka_nq_1m.pkl",
    "oos": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

RTH_LO = 9 * 60 + 30
RTH_HI = 16 * 60
TF_MIN = {"3m": 3, "5m": 5, "10m": 10, "15m": 15, "30m": 30}
RULES = {"3m": "3min", "5m": "5min", "10m": "10min", "15m": "15min", "30m": "30min"}


# ------------------------------------------------------------------ data
_CACHE = {}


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


def resample(df, tf):
    key = (id(df), tf)
    if key in _CACHE:
        return _CACHE[key]
    o = df["open"].resample(RULES[tf]).first()
    h = df["high"].resample(RULES[tf]).max()
    l = df["low"].resample(RULES[tf]).min()
    c = df["close"].resample(RULES[tf]).last()
    out = pd.DataFrame({"open": o, "high": h, "low": l, "close": c}).dropna()
    _CACHE[key] = out
    return out


def build_features(full, ema_span, vol_win, vol_q=0.66):
    o = full["open"].values
    h = full["high"].values
    l = full["low"].values
    c = full["close"].values
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1)
    atr_v = atr.values
    # causal ATR percentile gate: current ATR > rolling 0.66-quantile of PRIOR window
    q66 = atr.rolling(vol_win, min_periods=max(20, vol_win // 5)).quantile(vol_q).shift(1).values
    ema = pd.Series(c).ewm(span=ema_span, adjust=False).mean().values
    idx = full.index
    tod = (idx.hour.values * 60 + idx.minute.values)
    return o, h, l, c, atr_v, ema, q66, tod


def session_table(full):
    idx = full.index
    hm = idx.hour.values * 60 + idx.minute.values
    rth = (hm >= RTH_LO) & (hm < RTH_HI) & (idx.dayofweek.values < 5)
    sub = full.loc[rth]
    days = {}
    for date, g in sub.groupby(sub.index.date):
        if len(g) >= 4:
            days[date] = g
    return days


# ------------------------------------------------------------------ sim
def sim_day(g, o, h, l, c, atr, ema, q66, tod, cfg, rng=None):
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]
    cost = cfg["cost_points"]
    tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]
    entry_frac = cfg["entry_frac"]           # 0=proximal, .5=mid, .62/.79=OTE
    min_gap = cfg["min_gap_atr"]
    max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]
    context = cfg["context"]
    ctx_src = cfg["ctx_src"]
    use_vol = cfg["vol_gate"]
    mid = cfg["mid_session"]
    vol_lo, vol_hi = mid if mid is not None else (None, None)   # minutes, or None
    disp = cfg["disp_body"]
    exit_mode = cfg["exit_mode"]             # fixed | trail | time
    trail_trig = cfg["trail_trigger_R"]
    trail_lock = cfg["trail_lock_R"]
    time_bars = cfg["time_exit_bars"]
    max_trades = cfg["max_trades_day"]
    daily_stop_R = cfg["daily_stop_R"]
    consec_stop = cfg["consec_loss_stop"]
    max_wait = cfg["max_wait"]
    min_bars_left = cfg["min_bars_left"]
    random_entry = cfg.get("random_entry", False)
    rand_tpd = cfg.get("rand_tpd", 1.0)

    O, H, L, C = o[g], h[g], l[g], c[g]
    ATR, EMA, Q66, TOD = atr[g], ema[g], q66[g], tod[g]

    def ctx_up(k):
        if ctx_src == "ema":
            return C[k] > EMA[k]
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > EMA[k]) and (C[k] > day_open)

    trades = []
    pos = None
    pending = []

    if random_entry:
        # same-frequency placebo: random bars, random side, ATR risk, TP=tpR*risk
        kk = rng.choice(n, size=rng.poisson(rand_tpd), replace=False) if n > 0 else []
        kk = np.sort(kk)
        for k in kk:
            if k + 1 >= n:
                continue
            side = "long" if rng.random() < 0.5 else "short"
            entry = C[k]
            risk = ATR[k] if np.isfinite(ATR[k]) and ATR[k] > 0 else None
            if risk is None:
                continue
            if side == "long":
                sl, tp = entry - risk, entry + tpR * risk
            else:
                sl, tp = entry + risk, entry - tpR * risk
            # manage from k+1
            j = k + 1
            exitpx, why = None, None
            while j < n:
                if side == "long":
                    if L[j] <= sl:
                        exitpx, why = sl, "stop"
                    elif H[j] >= tp:
                        exitpx, why = tp, "target"
                else:
                    if H[j] >= sl:
                        exitpx, why = sl, "stop"
                    elif L[j] <= tp:
                        exitpx, why = tp, "target"
                if exitpx is not None:
                    break
                j += 1
            if exitpx is None:
                exitpx, why = C[n - 1], "eod"
                j = n - 1
            gross = (exitpx - entry) if side == "long" else (entry - exitpx)
            trades.append(dict(side=side, entry=entry, exit=exitpx, reason=why,
                               R=(gross - cost) / risk, bar=j))
        return trades

    k = 0
    halted = False
    while k < n:
        # ---- daily circuit-breaker (causal: only closed trades so far today)
        if not halted and daily_stop_R < 900:
            dayR = sum(t["R"] for t in trades)
            if dayR <= -daily_stop_R:
                halted = True
                pending = []
        if not halted and consec_stop < 900:
            cl = 0
            for t in reversed(trades):
                if t["R"] <= 0:
                    cl += 1
                else:
                    break
            if cl >= consec_stop:
                halted = True
                pending = []
        # ---- manage open position
        if pos is not None:
            px, why = None, None
            if pos["side"] == "long":
                if L[k] <= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif H[k] >= pos["tp"]:
                    px, why = pos["tp"], "target"
            else:
                if H[k] >= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif L[k] <= pos["tp"]:
                    px, why = pos["tp"], "target"
            if px is None and exit_mode == "time" and (k - pos["born"]) >= time_bars:
                px, why = C[k], "time"
            if px is None and exit_mode == "trail":
                if pos["side"] == "long" and H[k] >= pos["entry"] + trail_trig * pos["risk"]:
                    pos["sl"] = max(pos["sl"], pos["entry"] + trail_lock * pos["risk"])
                elif pos["side"] == "short" and L[k] <= pos["entry"] - trail_trig * pos["risk"]:
                    pos["sl"] = min(pos["sl"], pos["entry"] - trail_lock * pos["risk"])
            if px is not None:
                gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                trades.append({**pos, "exit": px, "reason": why,
                               "R": (gross - cost) / pos["risk"], "bar": k})
                pos = None
            k += 1
            continue

        # ---- update touch counters for pending orders
        for od in pending:
            if od["side"] == "long":
                inside = (L[k] <= od["zhi"]) and (H[k] >= od["zlo"])
                if inside and not od["_in"]:
                    od["touches"] += 1
                    od["_in"] = True
                elif not inside and od["_in"] and H[k] > od["zhi"]:
                    od["_in"] = False
            else:
                inside = (H[k] >= od["zlo"]) and (L[k] <= od["zhi"])
                if inside and not od["_in"]:
                    od["touches"] += 1
                    od["_in"] = True
                elif not inside and od["_in"] and L[k] < od["zlo"]:
                    od["_in"] = False

        # ---- fill pending orders (limit; gap-through fills at OPEN)
        filled = None
        for od in pending:
            if k > od["born"] + max_wait:
                continue
            if od["touches"] < od["min_touch"]:
                continue
            if od["side"] == "long":
                if L[k] <= od["entry"]:
                    fill = min(O[k], od["entry"]) if O[k] <= od["entry"] else od["entry"]
                    filled = (od, fill)
                    break
            else:
                if H[k] >= od["entry"]:
                    fill = max(O[k], od["entry"]) if O[k] >= od["entry"] else od["entry"]
                    filled = (od, fill)
                    break

        if filled is not None:
            od, entry = filled
            sl = od["sl"]
            if od["side"] == "long":
                risk, tp = entry - sl, entry + tpR * (entry - sl)
            else:
                risk, tp = sl - entry, entry - tpR * (sl - entry)
            if risk > 0:
                px, why = None, None
                if od["side"] == "long":
                    if L[k] <= sl:
                        px, why = sl, "stop"
                    elif H[k] >= tp:
                        px, why = tp, "target"
                else:
                    if H[k] >= sl:
                        px, why = sl, "stop"
                    elif L[k] <= tp:
                        px, why = tp, "target"
                pos = dict(od)
                pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending = []
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost) / risk, "bar": k})
                    pos = None
            k += 1
            continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]

        # ---- detect a new FVG using bars k-2,k-1,k
        if k >= 2 and (n - k) >= min_bars_left and len(trades) < max_trades and not halted:
            a, d = k - 2, k
            bull = L[d] > H[a]
            bear = H[d] < L[a]
            if bull or bear:
                side = "long" if bull else "short"
                if sides == "both" or sides == side:
                    zlo = H[a] if bull else H[d]
                    zhi = L[d] if bull else L[a]
                    gap = zhi - zlo
                    atr_v = ATR[d]
                    if (atr_v and np.isfinite(atr_v) and gap >= min_gap * atr_v
                            and gap <= max_gap * atr_v):
                        # ---- filters at signal time
                        ok = True
                        up = ctx_up(d)
                        if context == "with":
                            ok = ok and (up if side == "long" else (not up))
                        elif context == "counter":
                            ok = ok and ((not up) if side == "long" else up)
                        if ok and use_vol:
                            qv = Q66[d]
                            ok = ok and np.isfinite(qv) and atr_v > qv
                        if ok and vol_lo is not None:
                            t = TOD[d]
                            ok = ok and (vol_lo <= t < vol_hi)
                        if ok and disp > 0:
                            body = abs(C[d - 1] - O[d - 1])
                            ok = ok and body >= disp * atr_v
                        if ok:
                            entry = zhi - entry_frac * gap if bull else zlo + entry_frac * gap
                            sl = (zlo - sl_buf) if bull else (zhi + sl_buf)
                            if (entry > sl) if bull else (entry < sl):
                                pending.append(dict(
                                    side=side, entry=entry, sl=sl, zlo=zlo, zhi=zhi,
                                    born=k, touches=0, _in=False, min_touch=1))
        k += 1

    if pos is not None:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        trades.append({**pos, "exit": px, "reason": "eod",
                       "R": (gross - cost) / pos["risk"], "bar": n - 1})
    return trades


# ------------------------------------------------------------------ driver
def run(path, cfg):
    tf = cfg["tf"]
    df = load(path)
    full = resample(df, tf)
    vol_win = max(30, int(round(cfg["vol_win_sessions"] * 390.0 / TF_MIN[tf])))
    o, h, l, c, atr, ema, q66, tod = build_features(full, cfg["ema_span"], vol_win, cfg.get("vol_q", 0.66))
    days = session_table(full)
    pos = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    seed = cfg.get("seed", 12345)
    for date, g in days.items():
        idxs = np.array([pos[ts] for ts in g.index])
        c2 = dict(cfg)
        c2["_day_open"] = float(o[idxs[0]])
        rng = np.random.default_rng(seed + int(date.toordinal())) if cfg.get("random_entry") else None
        tr = sim_day(idxs, o, h, l, c, atr, ema, q66, tod, c2, rng)
        for t in tr:
            t["date"] = str(date)
        all_tr.extend(tr)
    return all_tr, len(days)


def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades])
    wins, losses = R[R > 0], R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12) if len(R) > 2 else 0.0
    return dict(
        n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
        win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
        PF=round(float(pf), 2), Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
        Rsum=round(float(R.sum()), 1), t=round(float(t), 2))


def prop_eval(trades, risk_pct, sessions):
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = (risk_pct / 100.0) * 50000.0
    p = {d: i for i, d in enumerate(sessions)}
    pnl = np.zeros(len(sessions))
    for t in trades:
        i = p.get(t["date"])
        if i is not None:
            pnl[i] += t["R"] * budget
    npass = ndd = ndaily = 0
    days = []
    last = None
    for s in range(len(sessions)):
        bal = peak = 50000.0
        for k in range(s, len(sessions)):
            d = pnl[k]
            bal += d
            last = k
            if d <= -daily:
                ndaily += 1
                break
            peak = max(peak, bal)
            if peak - bal >= trail:
                ndd += 1
                break
            if bal - 50000.0 >= target:
                npass += 1
                days.append(k - s + 1)
                break
    n = len(sessions)
    return dict(risk_pct=risk_pct, n_starts=n,
                pass_rate=round(100.0 * npass / n, 1) if n else 0,
                dd_fail=round(100.0 * ndd / n, 1) if n else 0,
                daily_fail=round(100.0 * ndaily / n, 1) if n else 0,
                med_days=int(np.median(days)) if days else None)


def sessions_list(path, tf):
    df = load(path)
    return [str(d) for d in session_table(resample(df, tf)).keys()]


def R_vals(trades):
    return [t["R"] for t in trades]


# ------------------------------------------------------------------ config
BASE = dict(
    tf="15m", ema_span=50, entry_frac=0.5, min_gap_atr=0.35, max_gap_atr=100.0,
    sl_buf=1.0, tpR=2.0, max_wait=9999, sides="both", context="with",
    ctx_src="ema", cost_points=1.0, min_bars_left=2, vol_gate=False,
    mid_session=None, disp_body=0.0, exit_mode="fixed", trail_trigger_R=2.0,
    trail_lock_R=1.5, time_exit_bars=12, max_trades_day=999, vol_win_sessions=10.0,
    random_entry=False, rand_tpd=1.0, daily_stop_R=999.0, consec_loss_stop=999,
    vol_q=0.66,
)


def pair(cfg):
    out = {}
    for tag, path in FILES.items():
        tr, nd = run(path, cfg)
        m = metrics(tr, nd)
        m["_trades"] = tr
        m["_days"] = nd
        out[tag] = m
    return out


def fmt(m):
    return (f"n={m['n']:>5} {m['tpd']:.2f}/d win{m['win']:>5.1f}% "
            f"avgR={m['avgR']:>7.4f} PF{m['PF']:>5.2f} Rm{m['Rm']:>7.2f} t{m['t']:>5.2f}")


def print_pair(name, r):
    mi, mo = r["in"], r["oos"]
    both = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0) else "     "
    print(f"{name:>34} | IN  {fmt(mi)}")
    print(f"{'':>34} | OOS {fmt(mo)}  {both}")


# ------------------------------------------------------------------ main
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid")
    args = ap.parse_args()

    if args.mode == "baseline":
        r = pair(dict(BASE))
        print("J baseline reproduction (15m, mid, g0.35, both, 2R):")
        print_pair("BASELINE", r)

    elif args.mode == "grid":
        # (a) TF sweep with J base
        print("\n=== (a) TF sweep (J base: mid, g0.35, both, with-EMA50, 2R) ===")
        for tf in ("3m", "5m", "10m", "15m", "30m"):
            cfg = dict(BASE); cfg["tf"] = tf
            print_pair(f"TF={tf}", pair(cfg))

        # (b-h) single-filter sweep on 5m and 15m
        print("\n=== (b-h) single levers (on 15m and on 5m) ===")
        LEVERS = [
            ("vol_gate", dict(vol_gate=True)),
            ("mid_1030-1400", dict(mid_session=(10 * 60 + 30, 14 * 60))),
            ("disp_body0.5", dict(disp_body=0.5)),
            ("gap0.20", dict(min_gap_atr=0.20)),
            ("gap0.50", dict(min_gap_atr=0.50)),
            ("long_only", dict(sides="long")),
            ("entry_proximal", dict(entry_frac=0.0)),
            ("entry_OTE0.62", dict(entry_frac=0.62)),
            ("entry_OTE0.79", dict(entry_frac=0.79)),
            ("TP1.5R", dict(tpR=1.5)),
            ("TP2.5R", dict(tpR=2.5)),
            ("trail_locked", dict(exit_mode="trail")),
            ("time_exit_6b", dict(exit_mode="time", time_exit_bars=6)),
        ]
        for tf in ("15m", "5m"):
            for nm, ov in LEVERS:
                cfg = dict(BASE); cfg["tf"] = tf; cfg.update(ov)
                print_pair(f"{tf} {nm}", pair(cfg))

        # (i) combos on 5m and 15m
        print("\n=== (i) combos of the strongest levers ===")
        COMBOS = [
            ("vol+mid", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60))),
            ("vol+disp", dict(vol_gate=True, disp_body=0.5)),
            ("mid+disp", dict(mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5)),
            ("vol+mid+disp", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5)),
            ("vol+mid+disp+g0.5", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5, min_gap_atr=0.5)),
            ("vol+mid+disp+TP2.5", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5, tpR=2.5)),
            ("vol+mid+disp+trail", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5, exit_mode="trail")),
            ("vol+disp+g0.5", dict(vol_gate=True, disp_body=0.5, min_gap_atr=0.5)),
            ("vol+OTE0.62", dict(vol_gate=True, entry_frac=0.62)),
            ("mid+OTE0.62", dict(mid_session=(10 * 60 + 30, 14 * 60), entry_frac=0.62)),
            ("vol+mid+OTE0.62", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), entry_frac=0.62)),
        ]
        for tf in ("15m", "5m"):
            for nm, ov in COMBOS:
                cfg = dict(BASE); cfg["tf"] = tf; cfg.update(ov)
                print_pair(f"{tf} {nm}", pair(cfg))

        # (j) placebo at 5m and 15m
        print("\n=== (j) random-entry placebo (same frequency) ===")
        for tf in ("15m", "5m"):
            for nm, ov in [("base", {}), ("base+vol+mid+disp", dict(vol_gate=True, mid_session=(10 * 60 + 30, 14 * 60), disp_body=0.5))]:
                cfg = dict(BASE); cfg["tf"] = tf; cfg.update(ov)
                tr, nd = run(FILES["in"], cfg)
                base_tpd = metrics(tr, nd)["tpd"]
                cfg2 = dict(cfg); cfg2["random_entry"] = True; cfg2["rand_tpd"] = base_tpd
                print_pair(f"{tf} placebo {nm}", pair(cfg2))

    elif args.mode == "final":
        # choose & fully evaluate the best robust both-regime config
        CANDS = json.load(open("/tmp/opencode/agent_AH_candidates.json"))
        best = CANDS["best_config"]
        cfg = dict(BASE); cfg.update(best)
        print(f"\n==== FULL EVAL of best: {CANDS['best_name']} ====")
        print(json.dumps(cfg, indent=1, default=str))
        rob = {}
        for tag, path in FILES.items():
            tr, nd = run(path, cfg)
            sess = sessions_list(path, cfg["tf"])
            mid = len(sess) // 2
            h1, h2 = set(sess[:mid]), set(sess[mid:])
            m = metrics(tr, nd)
            m1 = metrics([t for t in tr if t["date"] in h1], len(h1))
            m2 = metrics([t for t in tr if t["date"] in h2], len(h2))
            cost = {}
            for cc in (0.5, 1.0, 2.0):
                c2 = dict(cfg); c2["cost_points"] = cc
                trc, ndc = run(path, c2)
                cost[str(cc)] = metrics(trc, ndc)["avgR"]
            prop = {str(rf): prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
            # by-year
            years = {}
            for y in sorted({t["date"][:4] for t in tr}):
                ty = [t for t in tr if t["date"][:4] == y]
                years[y] = metrics(ty, max(1, len([d for d in sess if d[:4] == y])))
            rob[tag] = dict(m=m, h1=m1, h2=m2, cost=cost, prop=prop, years=years)
            print(f"\n[{tag}] {fmt(m)}")
            print(f"   H1 {fmt(m1)}")
            print(f"   H2 {fmt(m2)}")
            print(f"   cost .5/1/2 avgR = {cost['0.5']}/{cost['1.0']}/{cost['2.0']}")
            for y, mm in years.items():
                print(f"   {y}: n={mm['n']:>4} avgR={mm['avgR']:>7.3f} PF={mm['PF']}")
            for rf in ("0.25", "0.5", "0.75"):
                p = prop[rf]
                print(f"   prop {rf}%: pass={p['pass_rate']}% dd_fail={p['dd_fail']}% "
                      f"daily_fail={p['daily_fail']}% med_days={p['med_days']}")
        # placebo same-freq on best
        print("\n--- same-frequency random placebo on best ---")
        placebo = {}
        for tag, path in FILES.items():
            tr, nd = run(path, cfg)
            tpd = metrics(tr, nd)["tpd"]
            c2 = dict(cfg); c2["random_entry"] = True; c2["rand_tpd"] = tpd
            trp, ndp = run(path, c2)
            mp = metrics(trp, ndp)
            placebo[tag] = mp
            print(f"   [{tag}] {fmt(mp)}")
        json.dump(dict(rob=rob, placebo=placebo), open("/tmp/opencode/agent_AH_final_eval.json", "w"),
                  indent=2, default=str)
        print("\nSaved -> agent_AH_final_eval.json")
