#!/usr/bin/env python
"""
Agent X — ICT "ORDER BLOCK (OB) mitigation / retest" on NQ/MNQ.

Concept
-------
A bullish Order Block = the last DOWN-close candle (with a real body) immediately
before an impulsive UP move that BREAKS a prior swing high (structure break).
Optionally require displacement (impulse body >= k*ATR) and/or an FVG left by the
impulse. The OB candle defines a ZONE (full range / body / 50% mean threshold).
Hold the zone until price returns; ENTER on the retrace into the zone
(proximal edge / mid / CE). Stop beyond the zone (+buffer).
Target: fixed 2R/3R or the next opposing swing (liquidity draw). Mirror bearish.

CRITICAL ATTRIBUTION
--------------------
 (a) OB geometry vs the bare displacement bar (same setups, entry/stop drawn on
     the DISPLACEMENT bar instead of the OB candle).
 (b) true displacement-only control: any strong impulse that breaks structure,
     NO OB candle required.
 (c) OB-with-FVG vs OB-alone.
 (d) random-entry placebo at matched frequency.

Sim (CONSERVATIVE):
  * no look-ahead; order armed on the bar AFTER the signal bar
  * fill at the limit level; if the fill bar opened beyond the limit -> fill at OPEN
  * stop checked BEFORE target within a bar
  * one position at a time; cost = `cost_points` per round trip
  * optional session gate (rth / nyam) -> flat at 16:00 ET

Data: 1m OHLCV UTC -> America/New_York.
  IN-SAMPLE : /tmp/opencode/duka_nq_1m.pkl         2025-01 -> 2026-10
  OUT-REGIME: /tmp/opencode/duka_nq_2022_2024.pkl  2022-01 -> 2024-07
"""
import argparse
import json
import numpy as np
import pandas as pd

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl",
         "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}

RULES = {"1m": "1min", "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h"}
SESS = {"rth": (9 * 60 + 30, 16 * 60), "nyam": (9 * 60 + 30, 11 * 60 + 30),
        "all": (0, 24 * 60)}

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


def features(path, tf):
    key = ("feat", path, tf)
    if key in _CACHE:
        return _CACHE[key]
    df = load(path)
    agg = df.resample(RULES[tf]).agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    o = agg["open"].values.astype(float)
    h = agg["high"].values.astype(float)
    l = agg["low"].values.astype(float)
    c = agg["close"].values.astype(float)
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1).values
    idx = agg.index
    hm = (idx.hour * 60 + idx.minute).values
    dayid_series = pd.factorize(idx.normalize())[0]
    F = dict(o=o, h=h, l=l, c=c, atr=atr, hm=hm, dayid=dayid_series,
             idx=idx, n=len(c))
    _CACHE[key] = F
    return F


def day_list(path, tf):
    """RTH trading days only (Mon-Fri, >=4 RTH bars) — matches prior convention."""
    key = ("days", path, tf)
    if key in _CACHE:
        return _CACHE[key]
    F = features(path, tf)
    idx = F["idx"]
    hm = F["hm"]
    rth = (hm >= 9 * 60 + 30) & (hm < 16 * 60) & (idx.dayofweek.values < 5)
    sub = idx[rth]
    cnt = pd.Series(1, index=sub).groupby(sub.normalize()).sum()
    days = [str(d.date()) for d, k in cnt.items() if k >= 4]
    _CACHE[key] = days
    return days


# ------------------------------------------------------------- detection
def swings(F, sw):
    """Return (is_sh, is_sl, prior_sh, prior_sl) confirmed at each bar."""
    h, l, N = F["h"], F["l"], F["n"]
    is_sh = np.zeros(N, dtype=bool)
    is_sl = np.zeros(N, dtype=bool)
    for i in range(sw, N - sw):
        if h[i] == h[i - sw:i + sw + 1].max():
            is_sh[i] = True
        if l[i] == l[i - sw:i + sw + 1].min():
            is_sl[i] = True
    prior_sh = np.full(N, np.nan)
    prior_sl = np.full(N, np.nan)
    lsh = np.nan
    lsl = np.nan
    for i in range(N):
        j = i - sw
        if j >= 0:
            if is_sh[j]:
                lsh = h[j]
            if is_sl[j]:
                lsl = l[j]
        prior_sh[i] = lsh
        prior_sl[i] = lsl
    return is_sh, is_sl, prior_sh, prior_sl


def detect(F, p):
    """Detect all candidate OBs (superset). Returns list of setup dicts."""
    key = ("det", id(F), p["sw"], p["ob_body_atr"], p["break_mode"], p["liq_look"])
    if key in _CACHE:
        return _CACHE[key]
    o, h, l, c, atr, N = F["o"], F["h"], F["l"], F["c"], F["atr"], F["n"]
    is_sh, is_sl, prior_sh, prior_sl = swings(F, p["sw"])
    sh_flat = np.where(is_sh)[0]
    sl_flat = np.where(is_sl)[0]
    out = []
    for i in range(1, N - 3):
        a = atr[i]
        if not np.isfinite(a) or a <= 0:
            continue
        body = abs(c[i] - o[i])
        if body < p["ob_body_atr"] * a:
            continue
        imp = i + 1
        # ---- bullish OB: down candle then up impulse breaking prior swing high
        if c[i] < o[i] and c[imp] > o[imp] and c[imp] > h[i]:
            if p["break_mode"] == "none":
                brk = True
            elif p["break_mode"] == "close":
                brk = np.isfinite(prior_sh[i]) and c[imp] > prior_sh[i]
            else:
                brk = np.isfinite(prior_sh[i]) and h[imp] > prior_sh[i]
            if brk:
                # liquidity target = nearest prior swing high above impulse high
                lo_b = max(0, i - p["liq_look"])
                cand = [h[j] for j in sh_flat if lo_b <= j <= i and h[j] > h[imp]]
                tgt = min(cand) if cand else np.nan
                # control: nearest prior DOWN candle before the OB (alt zone)
                alt = None
                for j in range(i - 1, max(i - 4, -1), -1):
                    if c[j] < o[j] and abs(c[j] - o[j]) >= p["ob_body_atr"] * atr[j]:
                        alt = (h[j], l[j], max(o[j], c[j]), min(o[j], c[j]),
                               (h[j] + l[j]) / 2.0)
                        break
                has_fvg = False
                gap = 0.0
                if i + 3 <= N - 1:
                    if l[i + 2] > h[i]:
                        has_fvg = True
                        gap = l[i + 2] - h[i]
                out.append(dict(
                    side=1, ob_i=i, tg=i + 1, tg_fvg=i + 2, atr=a,
                    ob_hi=h[i], ob_lo=l[i],
                    ob_bhi=max(o[i], c[i]), ob_blo=min(o[i], c[i]),
                    ob_mid=(h[i] + l[i]) / 2.0,
                    alt_hi=alt[0] if alt else np.nan, alt_lo=alt[1] if alt else np.nan,
                    alt_bhi=alt[2] if alt else np.nan, alt_blo=alt[3] if alt else np.nan,
                    alt_mid=alt[4] if alt else np.nan,
                    dis_hi=h[imp], dis_lo=l[imp],
                    dis_bhi=max(o[imp], c[imp]), dis_blo=min(o[imp], c[imp]),
                    dis_mid=(h[imp] + l[imp]) / 2.0,
                    ob_body=body, disp_body=c[imp] - o[imp],
                    disp_body_atr=(c[imp] - o[imp]) / a,
                    imp_close=c[imp], imp_hi=h[imp], imp_lo=l[imp],
                    has_fvg=has_fvg, fvg_gap=gap, liq=tgt,
                    prev_struct=prior_sh[i]))
        # ---- bearish OB: up candle then down impulse breaking prior swing low
        if c[i] > o[i] and c[imp] < o[imp] and c[imp] < l[i]:
            if p["break_mode"] == "none":
                brk = True
            elif p["break_mode"] == "close":
                brk = np.isfinite(prior_sl[i]) and c[imp] < prior_sl[i]
            else:
                brk = np.isfinite(prior_sl[i]) and l[imp] < prior_sl[i]
            if brk:
                lo_b = max(0, i - p["liq_look"])
                cand = [l[j] for j in sl_flat if lo_b <= j <= i and l[j] < l[imp]]
                tgt = max(cand) if cand else np.nan
                alt = None
                for j in range(i - 1, max(i - 4, -1), -1):
                    if c[j] > o[j] and abs(c[j] - o[j]) >= p["ob_body_atr"] * atr[j]:
                        alt = (h[j], l[j], max(o[j], c[j]), min(o[j], c[j]),
                               (h[j] + l[j]) / 2.0)
                        break
                has_fvg = False
                gap = 0.0
                if i + 3 <= N - 1:
                    if h[i + 2] < l[i]:
                        has_fvg = True
                        gap = l[i] - h[i + 2]
                out.append(dict(
                    side=-1, ob_i=i, tg=i + 1, tg_fvg=i + 2, atr=a,
                    ob_hi=h[i], ob_lo=l[i],
                    ob_bhi=max(o[i], c[i]), ob_blo=min(o[i], c[i]),
                    ob_mid=(h[i] + l[i]) / 2.0,
                    alt_hi=alt[0] if alt else np.nan, alt_lo=alt[1] if alt else np.nan,
                    alt_bhi=alt[2] if alt else np.nan, alt_blo=alt[3] if alt else np.nan,
                    alt_mid=alt[4] if alt else np.nan,
                    dis_hi=h[imp], dis_lo=l[imp],
                    dis_bhi=max(o[imp], c[imp]), dis_blo=min(o[imp], c[imp]),
                    dis_mid=(h[imp] + l[imp]) / 2.0,
                    ob_body=body, disp_body=o[imp] - c[imp],
                    disp_body_atr=(o[imp] - c[imp]) / a,
                    imp_close=c[imp], imp_hi=h[imp], imp_lo=l[imp],
                    has_fvg=has_fvg, fvg_gap=gap, liq=tgt,
                    prev_struct=prior_sl[i]))
    _CACHE[key] = out
    return out


def detect_disp(F, p):
    """Displacement-only control: any strong impulse breaking structure, NO OB."""
    key = ("detd", id(F), p["sw"], p["disp_min_atr"], p["break_mode"], p["liq_look"])
    if key in _CACHE:
        return _CACHE[key]
    o, h, l, c, atr, N = F["o"], F["h"], F["l"], F["c"], F["atr"], F["n"]
    is_sh, is_sl, prior_sh, prior_sl = swings(F, p["sw"])
    sh_flat = np.where(is_sh)[0]
    sl_flat = np.where(is_sl)[0]
    out = []
    dm = p["disp_min_atr"]
    for i in range(1, N - 3):
        a = atr[i]
        if not np.isfinite(a) or a <= 0:
            continue
        if c[i] > o[i] and (c[i] - o[i]) >= dm * a and c[i] > prior_sh[i - 1]:
            lo_b = max(0, i - p["liq_look"])
            cand = [h[j] for j in sh_flat if lo_b <= j <= i and h[j] > h[i]]
            out.append(dict(side=1, tg=i, tg_fvg=i + 1, atr=a, has_fvg=False,
                            dis_hi=h[i], dis_lo=l[i],
                            dis_bhi=max(o[i], c[i]), dis_blo=min(o[i], c[i]),
                            dis_mid=(h[i] + l[i]) / 2.0, imp_hi=h[i], imp_lo=l[i],
                            disp_body_atr=(c[i] - o[i]) / a,
                            liq=min(cand) if cand else np.nan))
        if c[i] < o[i] and (o[i] - c[i]) >= dm * a and c[i] < prior_sl[i - 1]:
            lo_b = max(0, i - p["liq_look"])
            cand = [l[j] for j in sl_flat if lo_b <= j <= i and l[j] < l[i]]
            out.append(dict(side=-1, tg=i, tg_fvg=i + 1, atr=a, has_fvg=False,
                            dis_hi=h[i], dis_lo=l[i],
                            dis_bhi=max(o[i], c[i]), dis_blo=min(o[i], c[i]),
                            dis_mid=(h[i] + l[i]) / 2.0, imp_hi=h[i], imp_lo=l[i],
                            disp_body_atr=(o[i] - c[i]) / a,
                            liq=max(cand) if cand else np.nan))
    _CACHE[key] = out
    return out


# ------------------------------------------------------------- simulation
def zone_levels(s, cfg):
    """Return (proximal, distal, stop_base) absolute prices for the setup."""
    geo = cfg["geometry"]
    if geo == "ob":
        hi, lo = s["ob_hi"], s["ob_lo"]
        bhi, blo = s["ob_bhi"], s["ob_blo"]
        mid = s["ob_mid"]
    elif geo == "alt":
        hi, lo, bhi, blo, mid = (s["alt_hi"], s["alt_lo"], s["alt_bhi"],
                                 s["alt_blo"], s["alt_mid"])
    else:  # disp geometry
        hi, lo = s["dis_hi"], s["dis_lo"]
        bhi, blo = s["dis_bhi"], s["dis_blo"]
        mid = s["dis_mid"]
    zm = cfg["zone"]
    if zm == "body":
        return bhi, blo, lo if s["side"] == 1 else hi
    if zm == "ce":
        return mid, mid, lo if s["side"] == 1 else hi
    return hi, lo, lo if s["side"] == 1 else hi


def simulate(setups, F, cfg, days):
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = SESS[cfg["sess"]]
    cost = cfg["cost_points"]
    buf = cfg["sl_buf"]
    buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]
    min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]
    req_disp = cfg["disp_min_atr"]
    sides = cfg["sides"]
    tmode = cfg["target"]
    tpR = cfg["tpR"]
    gated = cfg["sess"] != "all"
    mgmt_end = SESS["rth"][1]
    maxday = cfg["max_per_day"]

    perday = {}
    trades = []
    busy = -1
    # keep setups in signal order
    setups = sorted(setups, key=lambda z: z["tg"])
    for s in setups:
        if req_fvg and not s.get("has_fvg"):
            continue
        if s.get("disp_body_atr", 0) < req_disp:
            continue
        if sides == "long" and s["side"] != 1:
            continue
        if sides == "short" and s["side"] != -1:
            continue
        tg = s["tg_fvg"] if req_fvg else s["tg"]
        if tg <= busy or tg + 1 >= N:
            continue
        if not (s0 <= hm[tg] < s1):
            continue
        d = dayid[tg]
        if perday.get(d, 0) >= maxday:
            continue

        # ---- entry / stop arithmetic
        market_fill = (cfg["geometry"] == "disp_market")
        if market_fill:
            fill_i = tg + 1
            entry = o[fill_i]
            base_stop = s["dis_lo"] if s["side"] == 1 else s["dis_hi"]
        else:
            P, D, base_stop = zone_levels(s, cfg)
            if not (np.isfinite(P) and np.isfinite(D) and np.isfinite(base_stop)):
                continue
            Le = P + cfg["entry_frac"] * (D - P)
            entry = None
            fill_i = None
        S = (base_stop - (buf + buf_atr * s["atr"])) if s["side"] == 1 \
            else (base_stop + (buf + buf_atr * s["atr"]))
        if not market_fill and ((s["side"] == 1 and Le <= S) or
                                (s["side"] == -1 and Le >= S)):
            continue

        def set_target(en):
            rk = (en - S) if s["side"] == 1 else (S - en)
            if rk <= 0:
                return None, None
            if tmode == "fixed":
                tgp = en + tpR * rk if s["side"] == 1 else en - tpR * rk
            else:
                lq = s.get("liq", np.nan)
                if not np.isfinite(lq):
                    return None, None
                rr = (lq - en) / rk if s["side"] == 1 else (en - lq) / rk
                if rr < min_rr:
                    return None, None
                tgp = float(lq)
            return rk, tgp

        # ---- walk forward
        risk = None
        tp = None
        d0 = d
        filled = market_fill
        if market_fill:
            risk, tp = set_target(entry)
            if risk is None:
                continue
        outcome = None
        exit_px = None
        exit_i = None
        for t in range(tg + 1, min(N, tg + max_wait + max_hold + 3)):
            if gated and (dayid[t] != d0 or hm[t] >= mgmt_end):
                if filled:
                    outcome = "eod"
                    exit_px = c[t - 1]
                    exit_i = t - 1
                break
            if not filled:
                if t - tg > max_wait:
                    break
                # fill logic (limit entry)
                if s["side"] == 1:
                    if o[t] < Le:
                        entry, fill_i = o[t], t
                    elif l[t] <= Le:
                        entry, fill_i = Le, t
                else:
                    if o[t] > Le:
                        entry, fill_i = o[t], t
                    elif h[t] >= Le:
                        entry, fill_i = Le, t
                if entry is not None and fill_i is not None:
                    filled = True
                    risk, tp = set_target(entry)
                    if risk is None:
                        break
            if not filled:
                continue
            # manage (stop first)
            if s["side"] == 1:
                if l[t] <= S:
                    outcome, exit_px, exit_i, stop_hit = "stop", S, t, True
                elif h[t] >= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            else:
                if h[t] >= S:
                    outcome, exit_px, exit_i, stop_hit = "stop", S, t, True
                elif l[t] <= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            if outcome is not None:
                break
            if t - (fill_i if fill_i is not None else tg) > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None:
            continue
        if risk is None or risk <= 0:
            continue
        gross = (exit_px - entry) if s["side"] == 1 else (entry - exit_px)
        R = (gross - cost) / risk
        trades.append(dict(date=str(F["idx"][fill_i].date()), side=s["side"],
                           R=float(R), reason=outcome, risk=float(risk),
                           entry=float(entry), exit=float(exit_px),
                           bar=int(fill_i)))
        busy = exit_i
        perday[d] = perday.get(d, 0) + 1
    return trades, len(days)


def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0)
    R = np.array([t["R"] for t in trades], float)
    wins, losses = R[R > 0], R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2),
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1))


def tstat(R):
    R = np.asarray(R, float)
    if len(R) < 3:
        return 0.0
    return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12))


def prop_eval(trades, risk_pct, days):
    """MFF $50k Builder: target +$3k, $2k EOD-trailing DD, $1k daily loss."""
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = (risk_pct / 100.0) * 50000.0
    p = {str(d): i for i, d in enumerate(days)}
    pnl = np.zeros(len(days))
    for t in trades:
        i = p.get(str(t["date"]))
        if i is not None:
            pnl[i] += t["R"] * budget
    res = []
    for s in range(len(days)):
        bal = 50000.0
        peak = 50000.0
        passed = failed = False
        for k in range(s, len(days)):
            day_start_bal = bal
            bal += pnl[k]
            if day_start_bal - bal >= daily:
                failed = True
                break
            if peak - bal >= trail:
                failed = True
                break
            if bal > peak:
                peak = bal
            if bal - 50000.0 >= target:
                passed = True
                break
        res.append((passed, failed, k - s + 1))
    n = len(res)
    npass = sum(1 for r in res if r[0])
    ndd = sum(1 for r in res if r[1])
    dd_days = [r[2] for r in res if r[0]]
    return dict(risk_pct=risk_pct, n_starts=n,
                pass_rate=round(100.0 * npass / n, 1) if n else 0,
                fail_dd=round(100.0 * ndd / n, 1) if n else 0,
                med_days=int(np.median(dd_days)) if dd_days else None)


def run(path, tf, cfg, use_disp_only=False):
    F = features(path, tf)
    days = day_list(path, tf)
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"],
             break_mode=cfg["break_mode"], liq_look=cfg["liq_look"],
             disp_min_atr=cfg["disp_min_atr"])
    setups = detect_disp(F, p) if use_disp_only else detect(F, p)
    tr, nd = simulate(setups, F, cfg, days)
    return tr, nd


def evaluate(path, tf, cfg, use_disp_only=False):
    tr, nd = run(path, tf, cfg, use_disp_only)
    m = metrics(tr, nd)
    m["t"] = round(tstat([t["R"] for t in tr]), 2)
    m["_trades"] = tr
    m["_nd"] = nd
    return m


def placebo(F, days, cfg, n_draws=200, seed=0, n_real=200, risk_pts=0.0):
    """Random-entry placebo at matched frequency/session. Market entry at tg+1
    open, random side, stop = max(0.25*ATR, risk_pts), TP = tpR. Returns list of
    per-draw avgR / PF / n."""
    o, h, l, c, atr, hm, dayid, N = (F["o"], F["h"], F["l"], F["c"],
                                     F["atr"], F["hm"], F["dayid"], F["n"])
    s0, s1 = SESS[cfg["sess"]]
    gated = cfg["sess"] != "all"
    mgmt_end = SESS["rth"][1]
    mh = cfg["max_hold"]
    tpR = cfg["tpR"]
    cost = cfg["cost_points"]
    allowed = np.where((hm >= s0) & (hm < s1))[0]
    allowed = allowed[(allowed >= 1) & (allowed < N - mh - 3)]
    rng = np.random.default_rng(seed)
    k = min(n_real, len(allowed))
    out = []
    for _ in range(n_draws):
        trades = []
        busy = -1
        bars = np.sort(rng.choice(allowed, size=k, replace=False))
        for tg in bars:
            if tg <= busy:
                continue
            side = 1 if rng.random() < 0.5 else -1
            entry = o[tg + 1]
            riskp = max(0.25 * atr[tg], risk_pts)
            if not np.isfinite(riskp) or riskp <= 0:
                continue
            S = entry - riskp if side == 1 else entry + riskp
            tp = entry + tpR * riskp if side == 1 else entry - tpR * riskp
            d0 = dayid[tg]
            outcome = exit_i = None
            for t in range(tg + 1, min(N, tg + mh + 3)):
                if gated and (dayid[t] != d0 or hm[t] >= mgmt_end):
                    outcome, exit_i = "eod", t - 1
                    break
                if side == 1 and l[t] <= S:
                    outcome, exit_i = "stop", t; break
                if side == 1 and h[t] >= tp:
                    outcome, exit_i = "target", t; break
                if side == -1 and h[t] >= S:
                    outcome, exit_i = "stop", t; break
                if side == -1 and l[t] <= tp:
                    outcome, exit_i = "target", t; break
            if outcome is None or exit_i is None:
                continue
            exit_px = S if outcome == "stop" else (tp if outcome == "target" else c[exit_i])
            gross = (exit_px - entry) if side == 1 else (entry - exit_px)
            trades.append((gross - cost) / riskp)
            busy = exit_i
        if trades:
            R = np.array(trades)
            win = R[R > 0]; los = R[R <= 0]
            pf = (win.sum() / -los.sum()) if los.sum() < 0 else 99.0
            out.append(dict(n=len(R), avgR=round(float(R.mean()), 4),
                            PF=round(float(pf), 2),
                            win=round(100.0 * (R > 0).mean(), 1)))
    return out


DEFAULT = dict(
    tf="15m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
    disp_min_atr=0.0, require_fvg=False,
    geometry="ob", zone="full", entry_frac=0.0,
    sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0, min_rr=1.5,
    sess="rth", max_wait=40, max_hold=60, max_per_day=2,
    sides="both", cost_points=1.0,
)


def cfg(**over):
    d = dict(DEFAULT)
    d.update(over)
    return d


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    a = ap.parse_args()
    if a.probe:
        for tf in ("5m", "15m"):
            F = features(FILES["in"], tf)
            base = cfg(tf=tf)
            p = dict(sw=base["sw"], ob_body_atr=base["ob_body_atr"],
                     break_mode=base["break_mode"], liq_look=base["liq_look"],
                     disp_min_atr=base["disp_min_atr"])
            ob = detect(F, p)
            dd = detect_disp(F, p)
            nfvg = sum(1 for s in ob if s["has_fvg"])
            print(f"{tf}: bars={F['n']} days={len(day_list(FILES['in'],tf))} "
                  f"OB={len(ob)} (fvg={nfvg}) disp_only={len(dd)} "
                  f"long={sum(1 for s in ob if s['side']==1)}")
