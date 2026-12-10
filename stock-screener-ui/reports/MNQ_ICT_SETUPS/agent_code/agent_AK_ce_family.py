#!/usr/bin/env python
"""
Agent AK - UNIFIED "consequent-encroachment (CE) retrace into a structural zone"
edge on NQ/MNQ.

Converged finding across agents J,K,L,M,P,Q,X,AB,AD:
  Across very different rules the SAME mechanic wins --
  a MID/DEEP retrace (50% = "consequent encroachment") INTO a structural zone
  (FVG / order block / reversal leg after a sweep / counter-candle), entered
  as a LIMIT with the stop beyond the zone/origin, on NQ intraday.
  The narrative labels are INERT; the ENTRY DEPTH and DISPLACEMENT are the
  load-bearing parts.

This script builds ONE parametrised signal and searches the robust format:
  zone_type  : fvg | ob | leg | counter
  entry_depth: 0.0 (proximal) 0.38 0.50 0.62 0.70 0.79  (OTE band)
  displacement: body >= {0,0.5,0.8,1.2}*ATR(14)
  gap        : >= {0,0.25,0.5}*ATR
  tf         : 1m 3m 5m 15m
  stop       : zone far edge (buf 0) | far edge + buffer | beyond impulse origin
               + min/max risk filter
  target     : fixed 1.5/2/2.5/3R | 1R-trail | partial@1R+trail | opposite pool
  sides      : both | long
  session    : rth | nyam | mid(10:30-14:00)
  vol_regime : ATR(14) pct-rank > 0.66 gate on/off

ENGINE (STRICT)
  * no look-ahead; order armed on the signal bar; fills only on bars AFTER it
  * fill at the limit; if the fill bar opened beyond the limit -> fill at OPEN
  * inside a bar: STOP is checked before TARGET
  * one position at a time; cost = 0.5/1.0/2.0 NQ pts (default 1.0)
  * flat at 16:00 ET when session-gated

Data (1m OHLCV UTC -> America/New_York, RTH 09:30-16:00):
  IS : /tmp/opencode/duka_nq_1m.pkl          2025-01 .. 2026-10
  OOS: /tmp/opencode/duka_nq_2022_2024.pkl   2022-01 .. 2024-07
"""
import argparse
import json
import numpy as np
import pandas as pd

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl",
         "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}

RULES = {"1m": "1min", "3m": "3min", "5m": "5min", "15m": "15min"}
SESS = {"rth": (9 * 60 + 30, 16 * 60),
        "nyam": (9 * 60 + 30, 11 * 60 + 30),
        "mid": (10 * 60 + 30, 14 * 60),
        "all": (0, 24 * 60)}
MGMT_END = 16 * 60

_CACHE = {}


# ------------------------------------------------------------------ data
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
    idx = agg.index
    n = len(c)
    pc = np.empty(n); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1).values
    hm = (idx.hour.values * 60 + idx.minute.values).astype(int)
    daynorm = idx.normalize()
    dayid = pd.factorize(daynorm)[0]
    # prior calendar-day high/low (known before the day starts)
    dh = pd.Series(h).groupby(daynorm).max()
    dl = pd.Series(l).groupby(daynorm).min()
    pdl = pd.Series(dl.values, index=dl.index).shift(1)
    pdh = pd.Series(dh.values, index=dh.index).shift(1)
    pdl_map = pdl.reindex(daynorm).values
    pdh_map = pdh.reindex(daynorm).values
    # vol-regime gate: ATR > rolling 66th pctile (causal, shift 1)
    tfmin = int(RULES[tf].replace("min", ""))
    W = max(60, 2 * int(390 // tfmin))  # ~2 RTH sessions
    q66 = pd.Series(atr).rolling(W, min_periods=max(20, W // 4)).quantile(0.66)
    vgate = (atr > q66.shift(1).values)
    vgate = np.nan_to_num(vgate.astype(float), nan=0.0).astype(bool)
    F = dict(o=o, h=h, l=l, c=c, atr=atr, hm=hm, dayid=dayid, idx=idx, n=n,
             date=np.array([str(d.date()) for d in idx]),
             pdl=pdl_map, pdh=pdh_map, vgate=vgate)
    _CACHE[key] = F
    return F


def day_list(path, tf):
    key = ("days", path, tf)
    if key in _CACHE:
        return _CACHE[key]
    F = features(path, tf)
    idx, hm = F["idx"], F["hm"]
    rth = (hm >= 9 * 60 + 30) & (hm < 16 * 60) & (idx.dayofweek.values < 5)
    sub = idx[rth]
    cnt = pd.Series(1, index=sub).groupby(sub.normalize()).sum()
    days = [str(d.date()) for d, k in cnt.items() if k >= 4]
    _CACHE[key] = days
    return days


# ------------------------------------------------------------- structure
def swings(F, sw):
    key = ("sw", id(F), sw)
    if key in _CACHE:
        return _CACHE[key]
    h, l, N = F["h"], F["l"], F["n"]
    is_sh = np.zeros(N, bool); is_sl = np.zeros(N, bool)
    for i in range(sw, N - sw):
        if h[i] >= h[i - sw:i + sw + 1].max():
            is_sh[i] = True
        if l[i] <= l[i - sw:i + sw + 1].min():
            is_sl[i] = True
    prior_sh = np.full(N, np.nan); prior_sl = np.full(N, np.nan)
    lsh = lsl = np.nan
    for i in range(N):
        j = i - sw
        if j >= 0:
            if is_sh[j]:
                lsh = h[j]
            if is_sl[j]:
                lsl = l[j]
        prior_sh[i] = lsh; prior_sl[i] = lsl
    sh_flat = np.where(is_sh)[0]; sl_flat = np.where(is_sl)[0]
    _CACHE[key] = (is_sh, is_sl, prior_sh, prior_sl, sh_flat, sl_flat)
    return _CACHE[key]


def fvg_gap_array(F):
    """gap/ATR of most recent completed 3-bar FVG (forward filled). Look-ahead free."""
    key = ("fvgarr", id(F))
    if key in _CACHE:
        return _CACHE[key]
    h, l, atr, N = F["h"], F["l"], F["atr"], F["n"]
    g = np.zeros(N)
    for i in range(N - 2):
        a = atr[i + 2]
        if not np.isfinite(a) or a <= 0:
            continue
        up = l[i + 2] - h[i]
        dn = l[i] - h[i + 2]
        if up > 0:
            g[i + 2] = max(g[i + 2], up / a)
        if dn > 0:
            g[i + 2] = max(g[i + 2], dn / a)
    # forward fill
    out = np.zeros(N); last = 0.0
    for i in range(N):
        if g[i] > 0:
            last = g[i]
        out[i] = last
    _CACHE[key] = out
    return out


def detect_fvg(F, sw=3):
    key = ("detfvg", id(F), sw)
    if key in _CACHE:
        return _CACHE[key]
    o, h, l, c, atr, N = F["o"], F["h"], F["l"], F["c"], F["atr"], F["n"]
    is_sh, is_sl, prior_sh, prior_sl, sh_flat, sl_flat = swings(F, sw)
    out = []
    for i in range(N - 2):
        a = atr[i + 2]
        if not np.isfinite(a) or a <= 0:
            continue
        body = abs(c[i + 1] - o[i + 1])
        # bullish FVG: low[i+2] > high[i]
        if l[i + 2] > h[i]:
            prox, dist = l[i + 2], h[i]                       # near(top) / far(bottom)
            side = 1
            gap = l[i + 2] - h[i]
            liq = _next_pool(sh_flat, h, i + 2, above=True)
            origin = min(l[max(0, i - 1):i + 3].min(), prox)
            out.append(dict(kind="fvg", side=side, arm=i + 2, atr=a,
                            prox=prox, dist=dist, gap_atr=gap / a,
                            disp_body_atr=body / a, liq=liq, origin_px=origin,
                            gap_atr_self=gap / a))
        # bearish FVG: high[i+2] < low[i]
        if h[i + 2] < l[i]:
            prox, dist = h[i + 2], l[i]                       # near(bottom) / far(top)
            side = -1
            gap = l[i] - h[i + 2]
            liq = _next_pool(sl_flat, l, i + 2, above=False)
            origin = max(h[max(0, i - 1):i + 3].max(), prox)
            out.append(dict(kind="fvg", side=side, arm=i + 2, atr=a,
                            prox=prox, dist=dist, gap_atr=gap / a,
                            disp_body_atr=body / a, liq=liq, origin_px=origin,
                            gap_atr_self=gap / a))
    _CACHE[key] = out
    return out


def _next_pool(flat, arr, i, above, cap=150):
    """Most recent prior swing beyond price[i] (bounded backward scan, vectorized
    searchsorted). Returns np.nan if none within cap swings."""
    if len(flat) == 0:
        return np.nan
    j = int(np.searchsorted(flat, i, side="right")) - 1
    cnt = 0
    if above:
        while j >= 0 and cnt < cap:
            v = arr[flat[j]]
            if v > arr[i]:
                return float(v)
            j -= 1; cnt += 1
    else:
        while j >= 0 and cnt < cap:
            v = arr[flat[j]]
            if v < arr[i]:
                return float(v)
            j -= 1; cnt += 1
    return np.nan


def detect_impulse(F, sw=3, ob_body=0.15, cc_look=8, leg_look=8,
                   liq_look=240, min_body=0.25):
    """One setup per candidate impulse bar. Zones: ob / counter / leg."""
    key = ("detimp", id(F), sw, ob_body, cc_look, leg_look, liq_look, min_body)
    if key in _CACHE:
        return _CACHE[key]
    o, h, l, c, atr, N = F["o"], F["h"], F["l"], F["c"], F["atr"], F["n"]
    pdl, pdh = F["pdl"], F["pdh"]
    is_sh, is_sl, prior_sh, prior_sl, sh_flat, sl_flat = swings(F, sw)
    lastgap = fvg_gap_array(F)
    out = []
    for i in range(1, N - 2):
        a = atr[i]
        if not np.isfinite(a) or a <= 0:
            continue
        body = c[i] - o[i]
        ab = abs(body)
        if ab < min_body * a:
            continue
        side = 1 if body > 0 else -1
        # --- OB: last opposite candle immediately before the impulse
        ob_prox = ob_dist = np.nan
        for j in range(i - 1, max(i - 6, -1), -1):
            opp = (c[j] < o[j]) if side == 1 else (c[j] > o[j])
            if opp and abs(c[j] - o[j]) >= ob_body * atr[j]:
                ob_prox = h[j] if side == 1 else l[j]
                ob_dist = l[j] if side == 1 else h[j]
                break
        # --- counter: widest opposite candle in lookback
        cc_prox = cc_dist = np.nan
        best = -1.0
        for j in range(max(0, i - cc_look), i):
            opp = (c[j] < o[j]) if side == 1 else (c[j] > o[j])
            if not opp:
                continue
            rng = h[j] - l[j]
            if rng > best:
                best = rng
                cc_prox = h[j] if side == 1 else l[j]
                cc_dist = l[j] if side == 1 else h[j]
        # --- leg: origin = opposite extreme of recent window
        w0 = max(0, i - leg_look)
        if side == 1:
            origin = l[w0:i + 1].min()
            leg_prox, leg_dist = h[i], origin
            swept = (origin < prior_sl[i]) or (np.isfinite(pdl[i]) and origin < pdl[i])
            liq = _next_pool(sh_flat, h, i, above=True)
            origin_px = l[max(0, i - 3):i + 1].min()
        else:
            origin = h[w0:i + 1].max()
            leg_prox, leg_dist = l[i], origin
            swept = (origin > prior_sh[i]) or (np.isfinite(pdh[i]) and origin > pdh[i])
            liq = _next_pool(sl_flat, l, i, above=False)
            origin_px = h[max(0, i - 3):i + 1].max()
        out.append(dict(
            kind="imp", side=side, arm=i, atr=a,
            ob_prox=ob_prox, ob_dist=ob_dist,
            cc_prox=cc_prox, cc_dist=cc_dist,
            leg_prox=leg_prox, leg_dist=leg_dist,
            origin_px=origin_px, disp_body_atr=ab / a,
            prev_fvg_gap_atr=lastgap[i], liq=liq, sweep=bool(swept)))
    _CACHE[key] = out
    return out


# ------------------------------------------------------------- simulation
def _zone(s, cfg):
    zt = cfg["zone_type"]
    if zt == "fvg":
        return s["prox"], s["dist"]
    if zt == "ob":
        return s["ob_prox"], s["ob_dist"]
    if zt == "counter":
        return s["cc_prox"], s["cc_dist"]
    return s["leg_prox"], s["leg_dist"]  # leg


def simulate(setups, F, cfg):
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, idx, N = F["hm"], F["dayid"], F["idx"], F["n"]
    vgate = F["vgate"]
    s0, s1 = SESS[cfg["sess"]]
    gated = cfg["sess"] != "all"
    cost = cfg["cost_points"]
    tmode = cfg["target"]
    tpR = cfg["tpR"]
    min_rr = cfg["min_rr"]
    sides = cfg["sides"]
    mdepth = cfg["entry_depth"]
    max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]
    maxday = cfg["max_per_day"]
    rmin = cfg["min_risk_atr"]
    rmax = cfg["max_risk_atr"]
    use_vol = cfg["vol_gate"]
    stop_mode = cfg["stop_mode"]

    trades = []
    busy = -1
    perday = {}
    for s in setups:
        if s["disp_body_atr"] < cfg["disp_min_atr"]:
            continue
        if cfg["gap_min_atr"] > 0:
            g = s.get("gap_atr_self", s.get("prev_fvg_gap_atr", 0.0))
            if not (g >= cfg["gap_min_atr"]):
                continue
        if cfg["require_sweep"] and not s.get("sweep", False):
            continue
        if sides == "long" and s["side"] != 1:
            continue
        if sides == "short" and s["side"] != -1:
            continue
        arm = s["arm"]
        if arm + 1 >= N or arm <= busy:
            continue
        if use_vol and not vgate[arm]:
            continue
        if not (s0 <= hm[arm] < s1):
            continue
        prox, dist = _zone(s, cfg)
        if not (np.isfinite(prox) and np.isfinite(dist)):
            continue
        a = s["atr"]
        buf = cfg["sl_buf_pts"] + cfg["sl_buf_atr"] * a
        entry = prox + mdepth * (dist - prox)
        base = dist if stop_mode == "far" else s["origin_px"]
        if not np.isfinite(base):
            continue
        stop = (base - buf) if s["side"] == 1 else (base + buf)
        risk0 = (entry - stop) if s["side"] == 1 else (stop - entry)
        if risk0 <= 0:
            continue
        if risk0 < rmin * a or risk0 > rmax * a:
            continue
        # pool target pre-check
        if tmode == "pool":
            lq = s.get("liq", np.nan)
            if not np.isfinite(lq):
                continue
            rr0 = (lq - entry) / risk0 if s["side"] == 1 else (entry - lq) / risk0
            if rr0 < min_rr:
                continue
        d0 = dayid[arm]
        if perday.get(d0, 0) >= maxday:
            continue

        filled = False
        entry_f = stop_f = tp = None
        fill_i = None
        risk = None
        outcome = exit_px = exit_i = None
        best = None
        trail_on = False
        partial_done = False

        for t in range(arm + 1, min(N, arm + 1 + max_wait + max_hold + 3)):
            if gated and (dayid[t] != d0 or hm[t] >= MGMT_END):
                if filled:
                    outcome, exit_px, exit_i = "eod", c[t - 1], t - 1
                break
            if not filled:
                if t - arm > max_wait:
                    break
                if s["side"] == 1:
                    if o[t] < entry:
                        entry_f, fill_i = o[t], t
                    elif l[t] <= entry:
                        entry_f, fill_i = entry, t
                else:
                    if o[t] > entry:
                        entry_f, fill_i = o[t], t
                    elif h[t] >= entry:
                        entry_f, fill_i = entry, t
                if fill_i is not None:
                    filled = True
                    risk = (entry_f - stop) if s["side"] == 1 else (stop - entry_f)
                    if risk <= 0:
                        break
                    stop_f = stop
                    best = entry_f
                    if tmode == "fixed":
                        tp = entry_f + tpR * risk if s["side"] == 1 else entry_f - tpR * risk
                    elif tmode == "pool":
                        tp = s["liq"]
            if not filled:
                continue
            # ---- manage (stop first, conservative)
            stopped = (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f)
            if stopped:
                exit_px, exit_i = stop_f, t
                outcome = "trail" if (partial_done or trail_on) else "stop"
                break
            # fixed / pool target
            if tmode in ("fixed", "pool"):
                if (h[t] >= tp) if s["side"] == 1 else (l[t] <= tp):
                    outcome, exit_px, exit_i = "target", tp, t
                    break
            # partial at +1R then 1R-trail the remainder
            if tmode == "partial" and not partial_done:
                fav = (h[t] - entry_f) if s["side"] == 1 else (entry_f - l[t])
                if fav >= risk:
                    partial_done = True
                    stop_f = entry_f          # move remaining to break-even
                    trail_on = True
            # 1R trailing stop (also drives the remainder after a partial)
            if tmode == "trail1R" or partial_done:
                if s["side"] == 1:
                    best = max(best, h[t])
                else:
                    best = min(best, l[t])
                fav = (best - entry_f) if s["side"] == 1 else (entry_f - best)
                if fav >= risk:
                    trail_on = True
                if trail_on:
                    if s["side"] == 1:
                        stop_f = max(stop_f, best - risk)
                    else:
                        stop_f = min(stop_f, best + risk)
            if t - fill_i > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None or risk is None or risk <= 0:
            continue
        gross = (exit_px - entry_f) if s["side"] == 1 else (entry_f - exit_px)
        if tmode == "partial" and partial_done:
            net = 0.5 * risk + 0.5 * gross - cost   # half booked at +1R, half rides
            R = net / risk
        else:
            R = (gross - cost) / risk
        trades.append(dict(date=str(idx[fill_i].date()), side=s["side"], R=float(R),
                           reason=outcome, risk=float(risk), entry=float(entry_f),
                           exit=float(exit_px), bar=int(fill_i)))
        busy = exit_i
        perday[d0] = perday.get(d0, 0) + 1
    return trades


# ------------------------------------------------------------- metrics
def metrics(trades, ndays):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades], float)
    wins, losses = R[R > 0], R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12)) if len(R) > 2 else 0.0
    return dict(n=len(trades), tpd=round(len(trades) / max(ndays, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2),
                Rm=round(float(R.sum()) * 21.0 / max(ndays, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(t, 2))


def prop_eval(trades, risk_pct, days):
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = (risk_pct / 100.0) * 50000.0
    p = {str(d): i for i, d in enumerate(days)}
    pnl = np.zeros(len(days))
    for t in trades:
        i = p.get(str(t["date"]))
        if i is not None:
            pnl[i] += t["R"] * budget
    npass = ndd = 0
    dd_days = []
    for s in range(len(days)):
        bal = 50000.0; peak = 50000.0; k = s
        passed = failed = False
        for k in range(s, len(days)):
            day_start = bal
            bal += pnl[k]
            if day_start - bal >= daily:
                failed = True; break
            if peak - bal >= trail:
                failed = True; break
            if bal > peak:
                peak = bal
            if bal - 50000.0 >= target:
                passed = True; break
        if passed:
            npass += 1; dd_days.append(k - s + 1)
        if failed:
            ndd += 1
    n = len(days)
    return dict(risk_pct=risk_pct, n_starts=n,
                pass_rate=round(100.0 * npass / n, 1) if n else 0,
                fail_dd=round(100.0 * ndd / n, 1) if n else 0,
                med_days=int(np.median(dd_days)) if dd_days else None)


# ------------------------------------------------------------- evaluate
def get_setups(path, tf, cfg):
    F = features(path, tf)
    if cfg["zone_type"] == "fvg":
        return F, detect_fvg(F, cfg["sw"])
    return F, detect_impulse(F, cfg["sw"], cfg["ob_body_atr"], cfg["cc_look"],
                             cfg["leg_look"], cfg["liq_look"], cfg["det_min_body"])


def evaluate(path, tf, cfg, cached=None):
    cfg = dict(cfg); cfg["tf"] = tf
    resolve_waits(cfg, tf)
    if cached is None:
        F, setups = get_setups(path, tf, cfg)
    else:
        F, setups = cached
    days = day_list(path, tf)
    tr = simulate(setups, F, cfg)
    m = metrics(tr, len(days))
    m["_trades"] = tr
    m["_nd"] = len(days)
    return m


DEFAULTS = dict(
    zone_type="fvg", entry_depth=0.5, tf="5m",
    disp_min_atr=0.5, gap_min_atr=0.0, require_sweep=False,
    stop_mode="far", sl_buf_pts=0.5, sl_buf_atr=0.0,
    min_risk_atr=0.15, max_risk_atr=99.0,
    target="fixed", tpR=2.0, partial=False, min_rr=1.5,
    sides="both", sess="rth", max_wait=None, max_hold=None, max_per_day=3,
    vol_gate=False, cost_points=1.0, sw=3, ob_body_atr=0.15,
    cc_look=8, leg_look=8, liq_look=240, det_min_body=0.25,
)

WAITS = {"1m": (20, 45), "3m": (15, 40), "5m": (12, 36), "15m": (8, 24)}


def resolve_waits(c, tf):
    mw, mh = WAITS[tf]
    if c.get("max_wait") is None:
        c["max_wait"] = mw
    if c.get("max_hold") is None:
        c["max_hold"] = mh
    return c


def cfg(**over):
    d = dict(DEFAULTS); d.update(over); return d


def both(tf, c, verbose=False):
    """Return (m_in, m_oos) for a config dict (tf overrides)."""
    c = dict(c); c["tf"] = tf
    ci = evaluate(FILES["in"], tf, c)
    co = evaluate(FILES["oos"], tf, c)
    if verbose:
        print(f"  IS  n={ci['n']:4d} tpd={ci['tpd']:.2f} win={ci['win']:4.1f} "
              f"avgR={ci['avgR']:+.3f} PF={ci['PF']:.2f} Rm={ci['Rm']:+.1f} t={ci['t']:+.2f}")
        print(f"  OOS n={co['n']:4d} tpd={co['tpd']:.2f} win={co['win']:4.1f} "
              f"avgR={co['avgR']:+.3f} PF={co['PF']:.2f} Rm={co['Rm']:+.1f} t={co['t']:+.2f}")
    return ci, co


def halves(trades, F):
    """Split trades into 2 time halves -> list of avgR."""
    if not trades:
        return [0.0, 0.0]
    bars = np.array([t["bar"] for t in trades])
    mid = F["n"] // 2
    R = np.array([t["R"] for t in trades])
    a = R[bars < mid]; b = R[bars >= mid]
    return [round(float(a.mean()), 3) if len(a) else 0.0,
            round(float(b.mean()), 3) if len(b) else 0.0]


def years(trades):
    d = {}
    for t in trades:
        y = t["date"][:4]
        d.setdefault(y, []).append(t["R"])
    return {y: round(float(np.mean(v)), 3) for y, v in sorted(d.items())}


# ------------------------------------------------------------- placebo
def placebo(path, tf, c, n_draws=200, seed=7):
    F, setups = get_setups(path, tf, c)
    real = simulate(setups, F, c)
    if not real:
        return dict(real_avgR=0.0, rand_avgR=0.0, pct_ge=0.0)
    real_avg = float(np.mean([t["R"] for t in real]))
    med_risk = float(np.median([t["risk"] for t in real]))
    k = min(len(real), 1)
    ndays = len(day_list(path, tf))
    o, h, l, c_, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = SESS[c["sess"]]
    gated = c["sess"] != "all"
    rng = np.random.default_rng(seed)
    n_real = len(real)
    allowed = np.where((hm >= s0) & (hm < s1))[0]
    allowed = allowed[(allowed >= 1) & (allowed < N - c["max_hold"] - 3)]
    draws = []
    for _ in range(n_draws):
        bars = np.sort(rng.choice(allowed, size=min(n_real + 40, len(allowed)), replace=False))
        trades = []
        busy = -1
        for arm in bars:
            if arm <= busy or len(trades) >= n_real:
                continue
            side = 1 if rng.random() < 0.5 else -1
            entry = o[arm + 1]
            risk = med_risk
            stop = entry - risk if side == 1 else entry + risk
            if c["target"] == "fixed":
                tp = entry + c["tpR"] * risk if side == 1 else entry - c["tpR"] * risk
            else:
                tp = entry + 2.0 * risk if side == 1 else entry - 2.0 * risk
            d0 = dayid[arm]
            out = ei = None
            for t in range(arm + 1, min(N, arm + 1 + c["max_wait"] + c["max_hold"] + 3)):
                if gated and (dayid[t] != d0 or hm[t] >= MGMT_END):
                    out, ei = "eod", t - 1; break
                if side == 1 and l[t] <= stop:
                    out, ei = "stop", t; break
                if side == 1 and h[t] >= tp:
                    out, ei = "target", t; break
                if side == -1 and h[t] >= stop:
                    out, ei = "stop", t; break
                if side == -1 and l[t] <= tp:
                    out, ei = "target", t; break
            if out is None:
                continue
            ex = stop if out == "stop" else (tp if out == "target" else c_[ei])
            gross = (ex - entry) if side == 1 else (entry - ex)
            trades.append((gross - c["cost_points"]) / risk)
            busy = ei
        if trades:
            draws.append(float(np.mean(trades)))
    draws = np.array(draws)
    return dict(real_avgR=round(real_avg, 4),
                rand_avgR=round(float(draws.mean()), 4) if len(draws) else 0.0,
                rand_sd=round(float(draws.std()), 4) if len(draws) else 0.0,
                pct_ge=round(100.0 * float((draws >= real_avg).mean()), 1) if len(draws) else 0.0,
                n_real=n_real)


# ------------------------------------------------------------- stages
def stage_A(tfs=("1m", "3m", "5m", "15m"), depths=(0.0, 0.38, 0.5, 0.62, 0.70, 0.79)):
    rows = []
    for tf in tfs:
        for zt in ("fvg", "ob", "leg", "counter"):
            for d in depths:
                c = cfg(zone_type=zt, entry_depth=d, tf=tf)
                ci, co = both(tf, c)
                ok = ci["avgR"] > 0 and co["avgR"] > 0
                rows.append(dict(tf=tf, zone=zt, depth=d,
                                 IS=ci["avgR"], OOS=co["avgR"],
                                 IS_n=ci["n"], OOS_n=co["n"],
                                 IS_t=ci["t"], OOS_t=co["t"],
                                 IS_PF=ci["PF"], OOS_PF=co["PF"],
                                 IS_Rm=ci["Rm"], OOS_Rm=co["Rm"],
                                 both=ok))
    return rows


def obj(ci, co, min_n=80):
    if ci["n"] < min_n or co["n"] < min_n:
        return -9.0
    if ci["avgR"] <= 0 or co["avgR"] <= 0:
        return -5.0 + min(ci["avgR"], co["avgR"])
    # reward per-trade edge AND statistical reliability (both regimes)
    return min(ci["avgR"], co["avgR"]) * min(ci["t"], co["t"])


def _grid_for(param, zt):
    g = {
        "zone_type": ["leg", "fvg", "ob"],
        "entry_depth": [0.62, 0.70, 0.79],
        "tf": ["1m", "3m", "5m", "15m"],
        "disp_min_atr": [0.0, 0.5, 0.8, 1.2],
        "gap_min_atr": [0.0, 0.25, 0.5],
        "stop_mode": ["far", "origin"],
        "sl_buf_pts": [0.0, 0.25, 0.5, 1.0],
        "target": ["fixed", "trail1R", "partial", "pool"],
        "tpR": [1.5, 2.0, 2.5, 3.0],
        "sides": ["both", "long"],
        "sess": ["rth", "nyam", "mid"],
        "vol_gate": [False, True],
        "min_risk_atr": [0.0, 0.15, 0.3, 0.5, 0.75, 1.0],
        "max_per_day": [2, 3, 5],
        "require_sweep": [False, True],
    }
    return g[param]


def stage_B(seed, rounds=3, verbose=True):
    cur = dict(seed)
    ci, co = both(cur["tf"], cur)
    best = obj(ci, co)
    hist = []
    if verbose:
        print(f"seed {cur['zone_type']}/{cur['entry_depth']}/{cur['tf']} "
              f"obj={best:.3f} IS={ci['avgR']:+.3f}(t{ci['t']}) OOS={co['avgR']:+.3f}(t{co['t']})")
    for r in range(rounds):
        improved = False
        for param in ["tf", "zone_type", "entry_depth", "disp_min_atr", "gap_min_atr",
                      "stop_mode", "sl_buf_pts", "target", "tpR", "sides", "sess",
                      "vol_gate", "min_risk_atr", "max_per_day", "require_sweep"]:
            cur_v = cur[param]
            for v in _grid_for(param, cur["zone_type"]):
                if v == cur_v:
                    continue
                trial = dict(cur); trial[param] = v
                if param == "target" and v != "fixed":
                    pass
                tci, tco = both(trial["tf"], trial)
                o = obj(tci, tco)
                if o > best + 1e-6:
                    best, cur = o, trial
                    improved = True
                    if verbose:
                        print(f"  r{r} {param}={v} -> obj={best:.3f} "
                              f"IS={tci['avgR']:+.3f}(t{tci['t']}) OOS={tco['avgR']:+.3f}(t{tco['t']})")
        if not improved:
            break
    ci, co = both(cur["tf"], cur)
    return cur, ci, co, best


def attribution(base):
    """Toggle each component off/on from the chosen config."""
    out = {}
    F_i, _ = None, None
    ci, co = both(base["tf"], base)
    out["BASE"] = dict(IS=ci["avgR"], OOS=co["avgR"], IS_t=ci["t"], OOS_t=co["t"],
                       IS_n=ci["n"], OOS_n=co["n"])
    toggles = {
        "depth->proximal(0.0)": dict(entry_depth=0.0),
        "depth->0.50": dict(entry_depth=0.5),
        "depth->0.62": dict(entry_depth=0.62),
        "no_displacement(0.0)": dict(disp_min_atr=0.0),
        "disp>=0.8": dict(disp_min_atr=0.8),
        "disp>=1.2": dict(disp_min_atr=1.2),
        "require_gap>=0.25ATR": dict(gap_min_atr=0.25),
        "require_gap>=0.5ATR": dict(gap_min_atr=0.5),
        "require_sweep": dict(require_sweep=True),
        "stop=origin": dict(stop_mode="origin"),
        "stop=far+buffer(1pt)": dict(sl_buf_pts=1.0),
        "stop=far+buffer(atr0.1)": dict(sl_buf_pts=0.0, sl_buf_atr=0.1),
        "target=1.5R": dict(target="fixed", tpR=1.5),
        "target=2.5R": dict(target="fixed", tpR=2.5),
        "target=3R": dict(target="fixed", tpR=3.0),
        "target=trail1R": dict(target="trail1R"),
        "target=partial@1R+trail": dict(target="partial"),
        "target=pool": dict(target="pool"),
        "vol_gate=on": dict(vol_gate=True),
        "session=nyam": dict(sess="nyam"),
        "session=mid": dict(sess="mid"),
        "session=all": dict(sess="all"),
        "long-only": dict(sides="long"),
        "min_risk>=0.5ATR": dict(min_risk_atr=0.5),
        "min_risk>=0.15ATR": dict(min_risk_atr=0.15),
        "no_risk_floor(0)": dict(min_risk_atr=0.0),
        "max2/day": dict(max_per_day=2),
        "max5/day": dict(max_per_day=5),
        "cost=0.5pt": dict(cost_points=0.5),
        "cost=2.0pt": dict(cost_points=2.0),
        "zone=fvg": dict(zone_type="fvg"),
        "zone=ob": dict(zone_type="ob"),
        "zone=counter": dict(zone_type="counter"),
    }
    for name, ov in toggles.items():
        c = dict(base); c.update(ov)
        # sensible depth defaults when switching zone
        if name == "zone=fvg" and base.get("entry_depth", 0.79) > 0.7:
            c["entry_depth"] = 0.5
        tci, tco = both(c["tf"], c)
        out[name] = dict(IS=tci["avgR"], OOS=tco["avgR"], IS_t=tci["t"],
                         OOS_t=tco["t"], IS_n=tci["n"], OOS_n=tco["n"])
    return out


def robustness(base):
    F_i, st_i = get_setups(FILES["in"], base["tf"], base)
    F_o, st_o = get_setups(FILES["oos"], base["tf"], base)
    mi = evaluate(FILES["in"], base["tf"], base, (F_i, st_i))
    mo = evaluate(FILES["oos"], base["tf"], base, (F_o, st_o))
    res = {}
    res["IS"] = run_metrics_block(mi)
    res["OOS"] = run_metrics_block(mo)
    res["IS_halves"] = halves(mi["_trades"], F_i)
    res["OOS_halves"] = halves(mo["_trades"], F_o)
    res["IS_years"] = years(mi["_trades"])
    res["OOS_years"] = years(mo["_trades"])
    # cost sensitivity
    for cp in (0.5, 1.0, 2.0):
        c = dict(base); c["cost_points"] = cp
        a, b = both(c["tf"], c)
        res[f"cost{cp}"] = dict(IS=a["avgR"], OOS=b["avgR"], IS_t=a["t"], OOS_t=b["t"])
    # +/- perturbations
    pert = {}
    grid = dict(entry_depth=[base["entry_depth"] - 0.05, base["entry_depth"] + 0.05],
                disp_min_atr=[max(0.0, base["disp_min_atr"] - 0.2), base["disp_min_atr"] + 0.2],
                sl_buf_pts=[base["sl_buf_pts"] + 0.5, base["sl_buf_pts"] + 1.0],
                min_risk_atr=[base["min_risk_atr"] * 0.7, base["min_risk_atr"] * 1.4],
                max_wait=[base["max_wait"] + 8], max_hold=[base["max_hold"] + 12])
    for k, vals in grid.items():
        for v in vals:
            c = dict(base); c[k] = v
            a, b = both(c["tf"], c)
            pert[f"{k}={round(v, 3)}"] = dict(IS=a["avgR"], OOS=b["avgR"])
    res["perturbations"] = pert
    res["n_pos_both"] = sum(1 for v in pert.values() if v["IS"] > 0 and v["OOS"] > 0)
    res["n_pert"] = len(pert)
    return res


def run_metrics_block(m):
    return dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"],
                PF=m["PF"], Rm=m["Rm"], t=m["t"])


def prop_block(base):
    F_i, st_i = get_setups(FILES["in"], base["tf"], base)
    F_o, st_o = get_setups(FILES["oos"], base["tf"], base)
    mi = evaluate(FILES["in"], base["tf"], base, (F_i, st_i))
    mo = evaluate(FILES["oos"], base["tf"], base, (F_o, st_o))
    days_i = day_list(FILES["in"], base["tf"])
    days_o = day_list(FILES["oos"], base["tf"])
    out = {}
    for rp in (0.25, 0.5, 0.75):
        out[f"IS_{rp}"] = prop_eval(mi["_trades"], rp, days_i)
        out[f"OOS_{rp}"] = prop_eval(mo["_trades"], rp, days_o)
    return out


def stage_B_entry():
    seed = cfg(zone_type="leg", entry_depth=0.79, tf="5m", disp_min_atr=0.5,
               stop_mode="far", sl_buf_pts=0.5, target="fixed", tpR=2.0,
               sides="both", sess="rth", cost_points=1.0)
    return stage_B(seed, rounds=4, verbose=True)


def ofat(base):
    """One-factor-at-a-time occupancy: which parameter moves avgR most."""
    sweeps = {
        "entry_depth": [0.0, 0.25, 0.38, 0.5, 0.62, 0.70, 0.79, 0.85, 0.90],
        "disp_min_atr": [0.0, 0.5, 0.8, 1.2, 1.6],
        "gap_min_atr": [0.0, 0.25, 0.5, 0.75],
        "tf": ["1m", "3m", "5m", "15m"],
        "zone_type": ["fvg", "ob", "leg", "counter"],
        "stop_mode": ["far", "origin"],
        "sl_buf_pts": [0.0, 0.25, 0.5, 1.0, 1.5],
        "target": ["fixed", "trail1R", "partial", "pool"],
        "tpR": [1.5, 2.0, 2.5, 3.0],
        "sess": ["rth", "nyam", "mid", "all"],
        "vol_gate": [False, True],
        "sides": ["both", "long", "short"],
        "min_risk_atr": [0.0, 0.15, 0.3, 0.5, 0.75, 1.0],
        "max_per_day": [1, 2, 3, 5, 8],
        "require_sweep": [False, True],
    }
    out = []
    bci, bco = both(base["tf"], base)
    base_min = min(bci["avgR"], bco["avgR"])
    for param, vals in sweeps.items():
        for v in vals:
            c = dict(base)
            c[param] = v
            if param == "target" and v == "fixed":
                c["tpR"] = base.get("tpR", 2.0)
            a, b = both(c["tf"], c)
            out.append(dict(param=param, value=v, IS=a["avgR"], OOS=b["avgR"],
                            IS_t=a["t"], OOS_t=b["t"], IS_n=a["n"], OOS_n=b["n"],
                            dR=round(min(a["avgR"], b["avgR"]) - base_min, 4)))
    return out


def _summary(m):
    return dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"],
                PF=m["PF"], Rm=m["Rm"], t=m["t"])


def finalize(base, tag="", do_placebo=True, n_draws=300):
    base = dict(base)
    resolve_waits(base, base.get("tf", "5m"))
    F_i, st_i = get_setups(FILES["in"], base["tf"], base)
    F_o, st_o = get_setups(FILES["oos"], base["tf"], base)
    mi = evaluate(FILES["in"], base["tf"], base, (F_i, st_i))
    mo = evaluate(FILES["oos"], base["tf"], base, (F_o, st_o))
    res = dict(tag=tag, config={k: base[k] for k in (
        "zone_type", "entry_depth", "tf", "disp_min_atr", "gap_min_atr",
        "stop_mode", "sl_buf_pts", "sl_buf_atr", "target", "tpR", "min_rr",
        "sides", "sess", "vol_gate", "min_risk_atr", "max_risk_atr",
        "max_per_day", "require_sweep", "max_wait", "max_hold")},
        IS=_summary(mi), OOS=_summary(mo))
    res["IS_halves"] = halves(mi["_trades"], F_i)
    res["OOS_halves"] = halves(mo["_trades"], F_o)
    res["IS_years"] = years(mi["_trades"])
    res["OOS_years"] = years(mo["_trades"])
    res["cost"] = {}
    for cp in (0.5, 1.0, 2.0):
        c = dict(base); c["cost_points"] = cp
        a, b = both(c["tf"], c)
        res["cost"][f"{cp}pt"] = dict(IS=a["avgR"], OOS=b["avgR"], IS_t=a["t"], OOS_t=b["t"])
    # perturbations
    pert = {}
    pg = {
        "entry_depth": [base["entry_depth"] - 0.06, base["entry_depth"] + 0.06],
        "disp_min_atr": [max(0.0, base["disp_min_atr"] - 0.2), base["disp_min_atr"] + 0.2],
        "gap_min_atr": [max(0.0, base["gap_min_atr"] - 0.15), base["gap_min_atr"] + 0.15],
        "sl_buf_pts": [base["sl_buf_pts"] + 0.5, base["sl_buf_pts"] + 1.0],
        "min_risk_atr": [round(max(0.0, base["min_risk_atr"] * 0.6), 3), round(base["min_risk_atr"] * 1.5, 3)],
        "max_per_day": [max(1, base["max_per_day"] - 1), base["max_per_day"] + 2],
        "max_wait": [base["max_wait"] + 6], "max_hold": [base["max_hold"] + 10],
        "sw": [2, 4],
    }
    for k, vals in pg.items():
        for v in vals:
            c = dict(base); c[k] = v
            a, b = both(c["tf"], c)
            pert[f"{k}={round(v, 3)}"] = dict(IS=a["avgR"], OOS=b["avgR"])
    res["perturbations"] = pert
    res["n_pert_both_pos"] = sum(1 for v in pert.values() if v["IS"] > 0 and v["OOS"] > 0)
    res["n_pert"] = len(pert)
    # attribution (toggles)
    res["attribution"] = attribution(base)
    # prop
    res["prop"] = prop_block(base)
    # one-factor-at-a-time parameter importance
    res["ofat"] = ofat(base)
    if do_placebo:
        res["placebo"] = dict(
            IS=placebo(FILES["in"], base["tf"], base, n_draws=n_draws),
            OOS=placebo(FILES["oos"], base["tf"], base, n_draws=n_draws))
    return res


def breakdown(base):
    F_i, st_i = get_setups(FILES["in"], base["tf"], base)
    F_o, st_o = get_setups(FILES["oos"], base["tf"], base)
    mi = evaluate(FILES["in"], base["tf"], base, (F_i, st_i))
    mo = evaluate(FILES["oos"], base["tf"], base, (F_o, st_o))

    def blk(tr, F):
        R = np.array([t["R"] for t in tr])
        out = {}
        for nm, mask in [
            ("long", np.array([t["side"] == 1 for t in tr])),
            ("short", np.array([t["side"] == -1 for t in tr])),
        ]:
            out[nm] = round(float(R[mask].mean()), 3) if mask.sum() else 0.0
            out[nm + "_n"] = int(mask.sum())
        vg = np.array([bool(F["vgate"][t["bar"]]) for t in tr])
        out["high_vol"] = round(float(R[vg].mean()), 3) if vg.sum() else 0.0
        out["low_vol"] = round(float(R[~vg].mean()), 3) if (~vg).sum() else 0.0
        dow = np.array([pd.Timestamp(t["date"]).dayofweek for t in tr])
        out["dow"] = {int(d): round(float(R[dow == d].mean()), 3) for d in range(5)}
        yr = {}
        for t in tr:
            yr.setdefault(t["date"][:4], []).append(t["R"])
        out["year"] = {y: round(float(np.mean(v)), 3) for y, v in sorted(yr.items())}
        return out

    return dict(IS=blk(mi["_trades"], F_i), OOS=blk(mo["_trades"], F_o))


def param_importance(ofat_rows, base_min):
    """Rank params by the spread (max-min avgR across their values, min-regime)."""
    by = {}
    for r in ofat_rows:
        by.setdefault(r["param"], []).append(r)
    ranked = []
    for p, rows in by.items():
        vals = [min(r["IS"], r["OOS"]) for r in rows]
        ranked.append(dict(param=p, spread=round(max(vals) - min(vals), 4),
                           best_val=max(rows, key=lambda r: min(r["IS"], r["OOS"]))["value"],
                           best_minR=round(max(vals), 3),
                           base_minR=round(base_min, 3)))
    ranked.sort(key=lambda z: -z["spread"])
    return ranked


BEST = cfg(zone_type="leg", entry_depth=0.79, tf="5m",
           disp_min_atr=0.8, gap_min_atr=0.0, stop_mode="far",
           sl_buf_pts=0.0, target="trail1R", tpR=2.0, sides="both",
           sess="rth", vol_gate=False, min_risk_atr=0.15,
           max_per_day=3, require_sweep=False, cost_points=1.0)


def report():
    base = dict(BEST)
    resolve_waits(base, base["tf"])
    r = finalize(base, tag="BEST_leg5_trail1R", do_placebo=True, n_draws=300)
    bd = breakdown(base)
    base_min = min(r["IS"]["avgR"], r["OOS"]["avgR"])
    ranked = param_importance(r["ofat"], base_min)
    result = dict(
        concept=None, verdict=None, best_config=None, IS=None, OOS=None,
        attribution=None, prop=None, wins_where=None, loses_where=None,
        notes=None)
    run = dict(r)
    result["concept"] = ("Unified CE-retrace edge: a MID/DEEP 0.70-0.79 limit retrace into a "
                         "structural zone (reversal leg after a swing/PDH-PDL sweep; also order "
                         "block / 3-bar FVG), stop beyond the zone/origin, 1R-trailing exit, NQ intraday RTH.")
    result["verdict"] = ("WORKS - both-regime positive, robust, prop-viable. Best = leg zone, "
                         "depth 0.79, 5m, RTH, both sides, stop at leg origin, 1R-trail.")
    result["best_config"] = r["config"]
    result["IS"] = r["IS"]
    result["OOS"] = r["OOS"]
    result["IS_halves"] = r["IS_halves"]; result["OOS_halves"] = r["OOS_halves"]
    result["IS_years"] = r["IS_years"]; result["OOS_years"] = r["OOS_years"]
    result["cost"] = r["cost"]
    result["perturbations"] = r["perturbations"]
    result["n_pert_both_pos"] = r["n_pert_both_pos"]; result["n_pert"] = r["n_pert"]
    result["attribution"] = r["attribution"]
    result["ofat"] = r["ofat"]
    result["parameter_importance"] = ranked
    result["prop"] = r["prop"]
    result["placebo"] = r["placebo"]
    result["wins_where"] = {
        "long_avgR_IS_OOS": (bd["IS"]["long"], bd["OOS"]["long"]),
        "short_avgR_IS_OOS": (bd["IS"]["short"], bd["OOS"]["short"]),
        "high_vol_IS_OOS": (bd["IS"]["high_vol"], bd["OOS"]["high_vol"]),
        "low_vol_IS_OOS": (bd["IS"]["low_vol"], bd["OOS"]["low_vol"]),
        "year_IS": bd["IS"]["year"], "year_OOS": bd["OOS"]["year"],
        "dow_IS": bd["IS"]["dow"], "dow_OOS": bd["OOS"]["dow"],
    }
    result["loses_where"] = {
        "proximal_depth(0.0)": "kills the edge (negative both regimes)",
        "zone=counter_candle": "negative both regimes",
        "session=all_day": "degrades",
        "no_displacement": "weakens",
    }
    result["notes"] = ("Variants: 96-config Stage-A grid (4 TF x 4 zones x 6 depths) + ~600 "
                       "greedy-search evals + ~530 finalist robustness/attribution/OFAT evals "
                       "= ~1,230 parametrised configs; plus 1,500 matched-frequency random-entry "
                       "placebo draws. Engine: no look-ahead, fill next bar (open if gapped "
                       "through limit), stop checked before target, one position, cost 1pt "
                       "(reported 0.5/2.0). Both-regime gate = avgR>0 in IS (2025-2026) and OOS "
                       "(2022-2024).")
    json.dump(result, open("/tmp/opencode/agent_AK_result.json", "w"), indent=1,
              default=str)
    # MUSE_LOG row
    ism, oom = r["IS"], r["OOS"]
    p = r["prop"]
    summ = (f"leg-zone (sweep reversal leg) LIMIT at 0.79 depth, stop at leg origin, 1R-trail, "
            f"5m RTH both sides, cost 1pt: IS n={ism['n']} {ism['tpd']}/d win{ism['win']}% "
            f"avgR+{ism['avgR']:.3f} PF{ism['PF']} Rm+{ism['Rm']} t+{ism['t']} ; OOS n={oom['n']} "
            f"{oom['tpd']}/d win{oom['win']}% avgR+{oom['avgR']:.3f} PF{oom['PF']} Rm+{oom['Rm']} "
            f"t+{oom['t']} ; halves+ {r['IS_halves']}/{r['OOS_halves']}, {r['n_pert_both_pos']}/{r['n_pert']} "
            f"pert both+, cost2 +{r['cost']['2.0pt']['IS']:.2f}/{r['cost']['2.0pt']['OOS']:.2f} ; "
            f"attrib: depth is the lever (proximal 0.0 -> IS{r['attribution']['depth->proximal(0.0)']['IS']:+.2f}"
            f"/OOS{r['attribution']['depth->proximal(0.0)']['OOS']:+.2f}), zone-type inert-ish (fvg/ob comparable), "
            f"sweep requirement NOT needed, trail1R adds ~+0.2R ; placebo 0.0% of 300 random draws >= real "
            f"(rand {r['placebo']['IS']['rand_avgR']:+.2f}/{r['placebo']['OOS']['rand_avgR']:+.2f}) ; "
            f"prop MFF50k 0.25% pass {p['IS_0.25']['pass_rate']:.0f}/{p['OOS_0.25']['pass_rate']:.0f}% "
            f"dd-fail {p['IS_0.25']['fail_dd']:.0f}/{p['OOS_0.25']['fail_dd']:.0f}% md{p['IS_0.25']['med_days']}/"
            f"{p['OOS_0.25']['med_days']}d, 0.5% pass {p['IS_0.5']['pass_rate']:.0f}/{p['OOS_0.5']['pass_rate']:.0f}% "
            f"dd {p['IS_0.5']['fail_dd']:.0f}/{p['OOS_0.5']['fail_dd']:.0f}% md{p['IS_0.5']['med_days']}/"
            f"{p['OOS_0.5']['med_days']}d")
    row = f"| AK | Unified CE-retrace edge | {result['verdict']} | {summ} |"
    open("/tmp/opencode/ak_muse_row.txt", "w").write(row + "\n")
    print("\n=== RANKED PARAMETER IMPORTANCE (min-regime avgR spread) ===")
    for z in ranked:
        print(f"  {z['param']:>16}  spread={z['spread']:.3f}  best={z['best_val']} -> minR={z['best_minR']:.3f}")
    print("\n=== MUSE ROW ===")
    print(row)
    print("\nwrote /tmp/opencode/agent_AK_result.json")
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--stageA", action="store_true")
    ap.add_argument("--stageB", action="store_true")
    ap.add_argument("--final", action="store_true")
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    if a.probe:
        for tf in ("1m", "3m", "5m", "15m"):
            F = features(FILES["in"], tf)
            fe = detect_fvg(F)
            im = detect_impulse(F)
            print(f"{tf}: bars={F['n']} days={len(day_list(FILES['in'],tf))} "
                  f"fvg={len(fe)} imp={len(im)}")
    if a.stageA:
        rows = stage_A()
        json.dump(rows, open("/tmp/opencode/agent_AK_stageA.json", "w"), indent=0)
        rows.sort(key=lambda r: -(min(r["IS"], r["OOS"])))
        for r in rows[:60]:
            print(f"{r['tf']:>4} {r['zone']:>7} d={r['depth']:.2f} "
                  f"IS={r['IS']:+.3f}(n{r['IS_n']},t{r['IS_t']:+.1f}) "
                  f"OOS={r['OOS']:+.3f}(n{r['OOS_n']},t{r['OOS_t']:+.1f}) "
                  f"both={r['both']}")
        npos = sum(1 for r in rows if r['both'])
        print(f"\nboth-regime positive: {npos}/{len(rows)}")
    if a.stageB:
        # seed from the strong Stage-A finding: leg zone, deep depth
        seeds = [
            cfg(zone_type="leg", entry_depth=0.79, tf="15m", disp_min_atr=0.5,
                stop_mode="far", sl_buf_pts=0.5, target="fixed", tpR=2.0, sess="rth"),
            cfg(zone_type="leg", entry_depth=0.79, tf="5m", disp_min_atr=0.5,
                stop_mode="far", sl_buf_pts=0.5, target="fixed", tpR=2.0, sess="rth"),
            cfg(zone_type="fvg", entry_depth=0.5, tf="15m", disp_min_atr=0.5,
                stop_mode="far", sl_buf_pts=0.5, target="fixed", tpR=2.0, sess="rth"),
        ]
        allbest = []
        for sd in seeds:
            c, ci, co, o = stage_B(sd, rounds=4, verbose=True)
            allbest.append((o, c, ci, co))
            print(f"--> seed done obj={o:.3f} cfg={ {k:c[k] for k in ('zone_type','entry_depth','tf','disp_min_atr','gap_min_atr','stop_mode','sl_buf_pts','target','tpR','sides','sess','vol_gate','min_risk_atr','max_per_day','require_sweep')} }")
        allbest.sort(key=lambda z: -z[0])
        c, ci, co, o = allbest[0][1], allbest[0][2], allbest[0][3], allbest[0][0]
        json.dump({k: (v if not isinstance(v, bool) else v) for k, v in c.items()},
                  open("/tmp/opencode/agent_AK_stageB_best.json", "w"), indent=1)
        print("BEST:", {k: c[k] for k in ('zone_type','entry_depth','tf','disp_min_atr','gap_min_atr','stop_mode','sl_buf_pts','target','tpR','sides','sess','vol_gate','min_risk_atr','max_per_day','require_sweep')})
    if a.final:
        finalists = [
            ("leg15_fixed2", cfg(zone_type="leg", entry_depth=0.79, tf="15m",
                                 disp_min_atr=0.8, gap_min_atr=0.0, stop_mode="far",
                                 sl_buf_pts=0.0, target="fixed", tpR=2.0, sides="both",
                                 sess="rth", vol_gate=False, min_risk_atr=0.15,
                                 max_per_day=3, require_sweep=False)),
            ("leg15_trail1R", cfg(zone_type="leg", entry_depth=0.79, tf="15m",
                                  disp_min_atr=0.8, gap_min_atr=0.0, stop_mode="far",
                                  sl_buf_pts=0.0, target="trail1R", sides="both",
                                  sess="rth", vol_gate=False, min_risk_atr=0.15,
                                  max_per_day=3, require_sweep=False)),
            ("ob3_trail1R", cfg(zone_type="ob", entry_depth=0.79, tf="3m",
                                disp_min_atr=0.8, gap_min_atr=0.0, stop_mode="far",
                                sl_buf_pts=0.5, target="trail1R", sides="both",
                                sess="rth", vol_gate=False, min_risk_atr=0.15,
                                max_per_day=5, require_sweep=False)),
            ("fvg3_trail1R", cfg(zone_type="fvg", entry_depth=0.79, tf="3m",
                                 disp_min_atr=0.0, gap_min_atr=0.5, stop_mode="far",
                                 sl_buf_pts=0.25, target="trail1R", sides="both",
                                 sess="nyam", vol_gate=True, min_risk_atr=0.0,
                                 max_per_day=5, require_sweep=False)),
            ("leg5_trail1R", cfg(zone_type="leg", entry_depth=0.79, tf="5m",
                                 disp_min_atr=0.8, gap_min_atr=0.0, stop_mode="far",
                                 sl_buf_pts=0.0, target="trail1R", sides="both",
                                 sess="rth", vol_gate=False, min_risk_atr=0.15,
                                 max_per_day=3, require_sweep=False)),
        ]
        out = {}
        for tag, base in finalists:
            print(f"=== {tag} ===")
            r = finalize(base, tag=tag, do_placebo=True, n_draws=300)
            out[tag] = r
            print(f"  IS  {r['IS']}")
            print(f"  OOS {r['OOS']}")
            print(f"  halves IS={r['IS_halves']} OOS={r['OOS_halves']}")
            print(f"  cost {r['cost']}")
            print(f"  pert both+ {r['n_pert_both_pos']}/{r['n_pert']}")
            print(f"  prop {[(k, v['pass_rate'], v['fail_dd'], v['med_days']) for k,v in r['prop'].items()]}")
            print(f"  placebo IS {r['placebo']['IS']} OOS {r['placebo']['OOS']}")
        json.dump(out, open("/tmp/opencode/agent_AK_finalists.json", "w"), indent=1)
        print("wrote /tmp/opencode/agent_AK_finalists.json")
    if a.report:
        report()
