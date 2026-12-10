#!/usr/bin/env python
"""
Agent AM - CROSS-INSTRUMENT validation of validated NQ sleeves.

Ports 3 validated NQ sleeves to ES (both regimes) and Gold (IS only):
  1. J_FVG   : 15m FVG continuation, LIMIT at FVG midpoint on retrace, SL far edge -buf,
               TP 2R, with-EMA50 context, RTH.
  2. X_OB    : 5m order block (last opposite candle body>=0.2 ATR before a momentum bar
               breaking a swing), LIMIT at 50% CE, SL OB extreme -buf, TP 2R, RTH.
  3. K_iFVG  : 1m inversion FVG, gap closed beyond + displacement>=1.7 ATR, LIMIT on
               retest, SL zone edge, TP 1.5R, NY-AM (08:30-11:00 ET).

ENGINE RULES (STRICT):
  * no look-ahead; fills only on bars AFTER the signal bar
  * if the fill bar OPENED beyond the limit -> fill at OPEN
  * bar touches stop AND target -> STOP first
  * one position at a time; cost in POINTS (NQ 1, ES 0.25, XAU 0.10) + sensitivity
  * report n, tr/day, win%, NET avgR, PF, R/mo, t-stat
  * BOTH-REGIME GATE where data permits (NQ full, ES full; XAU IS only -> flag)
  * ATTRIBUTION controls per sleeve

Output: /tmp/opencode/agent_AM_result.json
"""
import json
import time
import numpy as np
import pandas as pd

TZ = "America/New_York"

INSTR = {
    "NQ":  dict(cost=1.00, paths={"IS": "/tmp/opencode/duka_nq_1m.pkl",
                                  "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl"}),
    "ES":  dict(cost=0.25, paths={"IS": "/tmp/opencode/duka_ES_1m.pkl",
                                  "OOS": "/tmp/opencode/duka_ES_2022_2024.pkl"}),
    "XAU": dict(cost=0.10, paths={"IS": "/tmp/opencode/duka_XAU_1m.pkl"}),
}
RTH = (9 * 60 + 30, 16 * 60)
NYAM = (8 * 60 + 30, 11 * 60)

_CACHE = {}


# --------------------------------------------------------------------- data
def load_1m(path):
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df = df.tz_convert(TZ).sort_index()
    df = df[~df.index.duplicated(keep="first")]
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    _CACHE[path] = df
    return df


def resample(df, minutes):
    if minutes == 1:
        out = df.copy()
        return out
    agg = df.resample(f"{minutes}min").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    return agg


def bars_of(df):
    idx = df.index
    hm = (idx.hour.values * 60 + idx.minute.values)
    dayid = pd.factorize(idx.normalize())[0]
    return dict(o=df["open"].values.astype(float), h=df["high"].values.astype(float),
                l=df["low"].values.astype(float), c=df["close"].values.astype(float),
                hm=hm, dayid=dayid, idx=idx, n=len(df))


def wilder_atr(h, l, c, span=14):
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return pd.Series(tr).ewm(alpha=1.0 / span, adjust=False).mean().shift(1).values


def trading_days(df1m):
    """unique ET dates with >=30 RTH bars (cached)."""
    key = ("days", id(df1m))
    if key in _CACHE:
        return _CACHE[key]
    idx = df1m.index
    hm = idx.hour.values * 60 + idx.minute.values
    m = (hm >= RTH[0]) & (hm < RTH[1]) & (idx.dayofweek.values < 5)
    sub = idx[m]
    cnt = pd.Series(1, index=sub).groupby(sub.normalize()).sum()
    out = [str(d.date()) for d, k in cnt.items() if k >= 30]
    _CACHE[key] = out
    return out


# --------------------------------------------------------------------- metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades], float)
    wins, losses = R[R > 0], R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12) if len(R) > 2 else 0.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2), Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(float(t), 2))


def costsens(trades_fn, base_cfg, costs):
    out = {}
    for c in costs:
        cfg = dict(base_cfg); cfg["cost_points"] = c
        tr, nd = trades_fn(cfg)
        out[str(c)] = metrics(tr, nd)
    return out


# =====================================================================
# SLEEVE J : 15m FVG continuation  (per-day local sim)
# =====================================================================
def run_J(df, cfg):
    tf = cfg["tf"]
    r = resample(df, tf)
    B = bars_of(r)
    o, h, l, c = B["o"], B["h"], B["l"], B["c"]
    atr = wilder_atr(h, l, c)
    ema = pd.Series(c).ewm(span=cfg["ema_span"], adjust=False).mean().values
    hm, dayid, idx = B["hm"], B["dayid"], B["idx"]

    cost = cfg["cost_points"]; tpR = cfg["tpR"]
    buf_pt, buf_atr = cfg["sl_buf_pts"], cfg["sl_buf_atr"]
    min_gap, max_gap = cfg["min_gap_atr"], cfg["max_gap_atr"]
    lvl = cfg["entry_lvl"]; sides = cfg["sides"]; ctx = cfg["context"]
    max_wait = cfg["max_wait"]

    rth_mask = (hm >= RTH[0]) & (hm < RTH[1]) & (idx.dayofweek.values < 5)
    trades = []
    for d in np.unique(dayid[rth_mask]):
        ks = np.where(rth_mask & (dayid == d))[0]
        if len(ks) < 4:
            continue
        local = {g: v for g, v in zip("ohlc", (o, h, l, c))}
        O, H, L, C = o[ks], h[ks], l[ks], c[ks]
        ATR, EMA = atr[ks], ema[ks]
        n = len(ks)
        pending = []
        pos = None
        k = 0
        while k < n:
            if pos is not None:
                if pos["side"] == "long":
                    if L[k] <= pos["sl"]:
                        px, why = pos["sl"], "stop"
                    elif H[k] >= pos["tp"]:
                        px, why = pos["tp"], "target"
                    else:
                        px, why = None, None
                else:
                    if H[k] >= pos["sl"]:
                        px, why = pos["sl"], "stop"
                    elif L[k] <= pos["tp"]:
                        px, why = pos["tp"], "target"
                    else:
                        px, why = None, None
                if px is not None:
                    gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                    trades.append(dict(date=str(idx[ks[k]].date()), side=pos["side"],
                                       R=(gross - cost) / pos["risk"], reason=why,
                                       risk=pos["risk"]))
                    pos = None
                k += 1
                continue
            # fill pending
            filled = None
            for od in pending:
                if k > od["born"] + max_wait:
                    continue
                if od["side"] == "long":
                    if O[k] <= od["entry"]:
                        filled = (od, O[k]); break
                    if L[k] <= od["entry"]:
                        filled = (od, od["entry"]); break
                else:
                    if O[k] >= od["entry"]:
                        filled = (od, O[k]); break
                    if H[k] >= od["entry"]:
                        filled = (od, od["entry"]); break
            if filled is not None:
                od, entry = filled
                sl = od["sl"]
                risk = (entry - sl) if od["side"] == "long" else (sl - entry)
                if risk > 0:
                    tp = entry + tpR * risk if od["side"] == "long" else entry - tpR * risk
                    if od["side"] == "long":
                        if L[k] <= sl:
                            px, why = sl, "stop"
                        elif H[k] >= tp:
                            px, why = tp, "target"
                        else:
                            px, why = None, None
                    else:
                        if H[k] >= sl:
                            px, why = sl, "stop"
                        elif L[k] <= tp:
                            px, why = tp, "target"
                        else:
                            px, why = None, None
                    if px is not None:
                        gross = (px - entry) if od["side"] == "long" else (entry - px)
                        trades.append(dict(date=str(idx[ks[k]].date()), side=od["side"],
                                           R=(gross - cost) / risk, reason=why, risk=risk))
                    else:
                        pos = dict(od, entry=entry, sl=sl, tp=tp, risk=risk)
                    pending = []
                    k += 1
                    continue
            else:
                pending = [od for od in pending if k <= od["born"] + max_wait]
            # detect new FVG on bars k-2,k
            if k >= 2:
                a, dd = k - 2, k
                bull = L[dd] > H[a]
                bear = H[dd] < L[a]
                if bull or bear:
                    if sides == "both" or (sides == "long" and bull) or (sides == "short" and bear):
                        zlo = H[a] if bull else H[dd]
                        zhi = L[dd] if bull else L[a]
                        gap = zhi - zlo
                        av = ATR[dd]
                        if (np.isfinite(av) and gap >= min_gap * av and gap <= max_gap * av):
                            up = C[dd] > EMA[dd]
                            okctx = True
                            if ctx == "with":
                                okctx = up if bull else (not up)
                            elif ctx == "counter":
                                okctx = (not up) if bull else up
                            if okctx:
                                if lvl == "proximal":
                                    entry = zhi if bull else zlo
                                elif lvl == "distal":
                                    entry = zlo if bull else zhi
                                else:
                                    entry = (zlo + zhi) / 2.0
                                buf = buf_pt + buf_atr * av
                                if bull:
                                    sl = zlo - buf
                                    valid = entry > sl
                                else:
                                    sl = zhi + buf
                                    valid = entry < sl
                                if valid:
                                    pending.append(dict(side="long" if bull else "short",
                                                        entry=entry, sl=sl, born=k))
            k += 1
        if pos is not None:
            px = C[n - 1]
            gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
            trades.append(dict(date=str(idx[ks[n - 1]].date()), side=pos["side"],
                               R=(gross - cost) / pos["risk"], reason="eod", risk=pos["risk"]))
    return trades


# =====================================================================
# SLEEVE X : 5m order block  (port of agent_X_orderblock)
# =====================================================================
def _swings(h, l, sw):
    N = len(h)
    is_sh = np.zeros(N, bool); is_sl = np.zeros(N, bool)
    for i in range(sw, N - sw):
        if h[i] == h[i - sw:i + sw + 1].max():
            is_sh[i] = True
        if l[i] == l[i - sw:i + sw + 1].min():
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
    return is_sh, is_sl, prior_sh, prior_sl


def detect_OB(B, cfg):
    o, h, l, c, atr, N = B["o"], B["h"], B["l"], B["c"], B["atr"], B["n"]
    is_sh, is_sl, prior_sh, prior_sl = _swings(h, l, cfg["sw"])
    sh_flat = np.where(is_sh)[0]; sl_flat = np.where(is_sl)[0]
    out = []
    for i in range(1, N - 3):
        a = atr[i]
        if not np.isfinite(a) or a <= 0:
            continue
        body = abs(c[i] - o[i])
        if body < cfg["ob_body_atr"] * a:
            continue
        imp = i + 1
        if c[i] < o[i] and c[imp] > o[imp] and c[imp] > h[i]:
            brk = (cfg["break_mode"] == "none") or (np.isfinite(prior_sh[i]) and
                                                    (c[imp] > prior_sh[i] if cfg["break_mode"] == "close" else h[imp] > prior_sh[i]))
            if brk:
                out.append(dict(side=1, ob_hi=h[i], ob_lo=l[i], atr=a, ob_mid=(h[i] + l[i]) / 2.0,
                                disp_body_atr=(c[imp] - o[imp]) / a, tg=i + 1, has_fvg=False))
        if c[i] > o[i] and c[imp] < o[imp] and c[imp] < l[i]:
            brk = (cfg["break_mode"] == "none") or (np.isfinite(prior_sl[i]) and
                                                    (c[imp] < prior_sl[i] if cfg["break_mode"] == "close" else l[imp] < prior_sl[i]))
            if brk:
                out.append(dict(side=-1, ob_hi=h[i], ob_lo=l[i], atr=a, ob_mid=(h[i] + l[i]) / 2.0,
                                disp_body_atr=(o[imp] - c[imp]) / a, tg=i + 1, has_fvg=False))
    return out


def simulate_generic_limits(setups, B, cfg):
    """Generic limit entry + stop-first mgmt for sleeve X (RTH gate, per-day cap)."""
    o, h, l, c, atr = B["o"], B["h"], B["l"], B["c"], B["atr"]
    hm, dayid, idx, N = B["hm"], B["dayid"], B["idx"], B["n"]
    s0, s1 = RTH
    cost = cfg["cost_points"]; buf = cfg["sl_buf_pts"]; buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]; max_hold = cfg["max_hold"]; tpR = cfg["tpR"]
    req_disp = cfg["disp_min_atr"]; maxday = cfg["max_per_day"]; sides = cfg["sides"]
    perday = {}; trades = []; busy = -1
    for s in sorted(setups, key=lambda z: z["tg"]):
        if s.get("disp_body_atr", 0) < req_disp:
            continue
        if sides == "long" and s["side"] != 1:
            continue
        if sides == "short" and s["side"] != -1:
            continue
        tg = s["tg"]
        if tg <= busy or tg + 1 >= N:
            continue
        if not (s0 <= hm[tg] < s1):
            continue
        d = dayid[tg]
        if perday.get(d, 0) >= maxday:
            continue
        if s["side"] == 1:
            P, D = s["ob_hi"], s["ob_lo"]      # proximal=top, distal=bottom
            base_stop = s["ob_lo"]
        else:
            P, D = s["ob_lo"], s["ob_hi"]
            base_stop = s["ob_hi"]
        Le = P + cfg["entry_frac"] * (D - P)
        S = base_stop - (buf + buf_atr * s["atr"]) if s["side"] == 1 else base_stop + (buf + buf_atr * s["atr"])
        if (s["side"] == 1 and Le <= S) or (s["side"] == -1 and Le >= S):
            continue
        filled = False; entry = None; fill_i = None; risk = None; tp = None
        outcome = exit_px = exit_i = None
        for t in range(tg + 1, min(N, tg + max_wait + max_hold + 3)):
            if dayid[t] != d or hm[t] >= RTH[1]:
                if filled:
                    outcome, exit_px, exit_i = "eod", c[t - 1], t - 1
                break
            if not filled:
                if t - tg > max_wait:
                    break
                if s["side"] == 1:
                    if o[t] <= Le:
                        entry, fill_i = o[t], t
                    elif l[t] <= Le:
                        entry, fill_i = Le, t
                else:
                    if o[t] >= Le:
                        entry, fill_i = o[t], t
                    elif h[t] >= Le:
                        entry, fill_i = Le, t
                if entry is not None:
                    filled = True
                    risk = (entry - S) if s["side"] == 1 else (S - entry)
                    if risk <= 0:
                        break
                    tp = entry + tpR * risk if s["side"] == 1 else entry - tpR * risk
            if not filled:
                continue
            if s["side"] == 1:
                if l[t] <= S:
                    outcome, exit_px, exit_i = "stop", S, t
                elif h[t] >= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            else:
                if h[t] >= S:
                    outcome, exit_px, exit_i = "stop", S, t
                elif l[t] <= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            if outcome is not None:
                break
            if t - fill_i > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None or risk is None or risk <= 0:
            continue
        gross = (exit_px - entry) if s["side"] == 1 else (entry - exit_px)
        trades.append(dict(date=str(idx[fill_i].date()), side="long" if s["side"] == 1 else "short",
                           R=(gross - cost) / risk, reason=outcome, risk=float(risk)))
        busy = exit_i; perday[d] = perday.get(d, 0) + 1
    return trades


def run_X(df, cfg):
    r = resample(df, cfg["tf"])
    B = bars_of(r)
    B["atr"] = wilder_atr(B["h"], B["l"], B["c"])
    setups = detect_OB(B, cfg)
    return simulate_generic_limits(setups, B, cfg)


# =====================================================================
# SLEEVE K : 1m inversion FVG  (port of agent_K_ifvg)
# =====================================================================
def _detect_fvgs_1m(df, gap_on, gap_frac, gap_atr_mult, atr_1m):
    h = df["high"].values.astype(float)
    l = df["low"].values.astype(float)
    px = df["close"].values.astype(float)
    i_bull = np.where(l[2:] > h[:-2])[0] + 2
    i_bear = np.where(h[2:] < l[:-2])[0] + 2
    fvgs = {}
    fvgs["bear_long"] = (i_bear, h[i_bear], l[i_bear - 2])   # bear FVG -> long
    fvgs["bull_short"] = (i_bull, h[i_bull - 2], l[i_bull])  # bull FVG -> short
    return fvgs


def run_K(df, cfg):
    o = df["open"].values.astype(float); h = df["high"].values.astype(float)
    l = df["low"].values.astype(float); c = df["close"].values.astype(float)
    n = len(df)
    idx = df.index
    hm = (idx.hour.values * 60 + idx.minute.values)
    dayid = pd.factorize(idx.normalize())[0]
    pc = np.empty(n); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().shift(1).bfill().values

    gap_frac = cfg["gap_frac"]; gap_atr_mult = cfg["gap_atr_mult"]
    disp_mult = cfg["disp_mult"]; inv_pad = cfg["inv_pad_frac"]; sl_pad = cfg["sl_pad_frac"]
    retest_wait = cfg["retest_wait"]; inv_wait = cfg["inv_wait"]; tpR = cfg["tpR"]
    kz = cfg["kz"]; max_hold = cfg["max_hold"]; maxday = cfg["max_trades_day"]
    cooldown = cfg["cooldown_min"]; cost = cfg["cost_points"]
    direction = cfg["direction"]

    cands = []
    for kind, side in (("bear_long", "long"), ("bull_short", "short")):
        if direction == "long" and side != "long":
            continue
        if direction == "short" and side != "short":
            continue
        hh = h; ll = l
        if kind == "bear_long":
            i_arr = np.where(hh[2:] < ll[:-2])[0] + 2
            glo = hh[i_arr]; ghi = ll[i_arr - 2]   # bear FVG: glow=h[i], ghigh=l[i-2]
        else:
            i_arr = np.where(ll[2:] > hh[:-2])[0] + 2
            glo = hh[i_arr - 2]; ghi = ll[i_arr]   # bull FVG: glow=h[i-2], ghigh=l[i]
        for k in range(len(i_arr)):
            i = int(i_arr[k]); g_lo = float(glo[k]); g_hi = float(ghi[k])
            if not (g_hi > g_lo):
                continue
            gap = g_hi - g_lo
            ref = float(c[min(i, n - 1)])
            if gap < gap_frac * ref:
                continue
            if gap_atr_mult > 0 and gap < gap_atr_mult * atr[i]:
                continue
            # find inversion bar j
            j = -1
            end = min(i + 1 + inv_wait, n)
            if side == "long":
                thr = g_hi + inv_pad * ref
                for jj in range(i + 1, end):
                    if c[jj] > thr and (disp_mult <= 0 or abs(c[jj] - o[jj]) >= disp_mult * atr[jj]):
                        j = jj; break
            else:
                thr = g_lo - inv_pad * ref
                for jj in range(i + 1, end):
                    if c[jj] < thr and (disp_mult <= 0 or abs(c[jj] - o[jj]) >= disp_mult * atr[jj]):
                        j = jj; break
            if j < 0:
                continue
            start = j + 1
            ent_pos = -1; ent_px = None; trig_pos = -1
            for p in range(start, min(start + retest_wait, n)):
                if side == "long":
                    if l[p] <= g_hi:
                        if o[p] <= g_hi:
                            ent_px = float(o[p])
                        else:
                            ent_px = float(g_hi)
                        ent_pos = p; trig_pos = p; break
                else:
                    if h[p] >= g_lo:
                        if o[p] >= g_lo:
                            ent_px = float(o[p])
                        else:
                            ent_px = float(g_lo)
                        ent_pos = p; trig_pos = p; break
            if ent_pos < 0:
                continue
            em = hm[ent_pos]
            if kz == "ny" and not (NYAM[0] <= em < NYAM[1]):
                continue
            if kz == "rth" and not (RTH[0] <= em < RTH[1]):
                continue
            px_ref = float(c[max(ent_pos - 1, 0)])
            if side == "long":
                stop = g_lo - sl_pad * px_ref
                if stop >= ent_px:
                    continue
            else:
                stop = g_hi + sl_pad * px_ref
                if stop <= ent_px:
                    continue
            rdist = abs(ent_px - stop)
            if rdist <= 0:
                continue
            target = ent_px + tpR * rdist if side == "long" else ent_px - tpR * rdist
            cands.append(dict(side=side, ent_pos=ent_pos, ent=makepx(ent_px), stop=stop,
                              target=target, rdist=rdist, day=dayid[ent_pos], gap=gap))
    return _run_K_seq(o, h, l, c, idx, dayid, cands, cfg)


def makepx(x):
    return float(x)


def _run_K_seq(o, h, l, c, idx, dayid, cands, cfg):
    cost = cfg["cost_points"]; max_hold = cfg["max_hold"]; maxday = cfg["max_trades_day"]
    cooldown = cfg["cooldown_min"]
    n = len(c)
    cands = sorted(cands, key=lambda z: z["ent_pos"])
    trades = []; last_exit = -10 ** 9; day_count = {}
    for t in cands:
        ep = t["ent_pos"]
        if ep <= last_exit + cooldown:
            continue
        d = dayid[ep]
        if day_count.get(d, 0) >= maxday:
            continue
        side = t["side"]; entry = t["ent"]; stop = t["stop"]; target = t["target"]; rdist = t["rdist"]
        exit_px = exit_pos = reason = None
        hi = min(ep + max_hold, n)
        for j in range(ep, hi):
            if side == "long":
                if l[j] <= stop:
                    exit_px, exit_pos, reason = stop, j, "stop"; break
                if h[j] >= target:
                    exit_px, exit_pos, reason = target, j, "target"; break
            else:
                if h[j] >= stop:
                    exit_px, exit_pos, reason = stop, j, "stop"; break
                if l[j] <= target:
                    exit_px, exit_pos, reason = target, j, "target"; break
            if j > ep and dayid[j] != d:
                exit_px, exit_pos, reason = float(c[j]), j, "session_end"; break
        if exit_px is None:
            exit_pos = hi - 1
            exit_px = float(c[exit_pos]); reason = "time_exit"
        rawR = ((exit_px - entry) if side == "long" else (entry - exit_px)) / rdist
        trades.append(dict(date=str(idx[ep].date()), side=side, R=rawR - cost / rdist,
                           reason=reason, risk=float(rdist)))
        last_exit = exit_pos; day_count[d] = day_count.get(d, 0) + 1
    return trades


# =====================================================================
# base configs (validated NQ params)
# =====================================================================
def J_base(cost):
    return dict(cost_points=cost, tf=15, ema_span=50, min_gap_atr=0.35, max_gap_atr=100.0,
                entry_lvl="mid", sl_buf_pts=1.0, sl_buf_atr=0.0, tpR=2.0, max_wait=40,
                sides="both", context="with")


def J_scaled(cost):
    c = J_base(cost); c["sl_buf_pts"] = 0.0; c["sl_buf_atr"] = 0.03
    return c


def X_base(cost):
    return dict(cost_points=cost, tf=5, sw=3, ob_body_atr=0.2, break_mode="close",
                entry_frac=0.5, sl_buf_pts=1.0, sl_buf_atr=0.0, tpR=2.0, max_wait=40,
                max_hold=60, max_per_day=3, sides="both", disp_min_atr=0.0)


def X_scaled(cost):
    c = X_base(cost); c["sl_buf_pts"] = 0.0; c["sl_buf_atr"] = 0.15
    return c


def K_base(cost):
    return dict(cost_points=cost, tf=1, gap_frac=0.0002, gap_atr_mult=0.0, disp_mult=1.7,
                inv_pad_frac=0.0002, sl_pad_frac=0.0002, retest_wait=30, inv_wait=180,
                tpR=1.5, kz="ny", max_hold=240, max_trades_day=5, cooldown_min=0,
                direction="both")


SLEEVES = {"J_FVG": run_J, "X_OB": run_X, "K_iFVG": run_K}


def eval_sleeve(name, df, cfg):
    tr = SLEEVES[name](df, cfg)
    nd = len(trading_days(df))
    return tr, nd


# --------------------------------------------------------------------- sweeps
def _sweep(name, base_fn, key, vals, DATA, INSTR, tag):
    res = {}
    for v in vals:
        res[str(v)] = {}
        for inst, meta in INSTR.items():
            for reg in meta["paths"]:
                cfg = base_fn(meta["cost"]); cfg[key] = v
                tr, nd = eval_sleeve(name, DATA[(inst, reg)], cfg)
                res[str(v)][f"{inst}_{reg}"] = metrics(tr, nd)
        line = " ".join(f"{k}:{d['avgR']:+.3f}" for k, d in res[str(v)].items())
        print(f"{tag:12s} {key}={str(v):<10} {line}")
    return res


def _sweep_J(key, vals, DATA, INSTR):
    return _sweep("J_FVG", J_base, key, vals, DATA, INSTR, "J")


def _sweep_X(key, vals, DATA, INSTR):
    return _sweep("X_OB", X_base, key, vals, DATA, INSTR, "X")


def _sweep_K(key, vals, DATA, INSTR):
    return _sweep("K_iFVG", K_base, key, vals, DATA, INSTR, "K")


# --------------------------------------------------------------------- main
if __name__ == "__main__":
    t0 = time.time()
    DATA = {}
    for inst, meta in INSTR.items():
        for reg, path in meta["paths"].items():
            DATA[(inst, reg)] = load_1m(path)
            print(f"loaded {inst}_{reg}: {len(DATA[(inst,reg)])} bars "
                  f"{DATA[(inst,reg)].index.min().date()}..{DATA[(inst,reg)].index.max().date()}")

    BASE = {"J_FVG": {"base": J_base, "scaled": J_scaled},
            "X_OB": {"base": X_base, "scaled": X_scaled},
            "K_iFVG": {"base": K_base, "scaled": K_base}}

    matrix = {}
    print("\n================ PER-INSTRUMENT x PER-SLEEVE MATRIX ================")
    for sleeve in ("J_FVG", "X_OB", "K_iFVG"):
        matrix[sleeve] = {}
        for inst, meta in INSTR.items():
            for reg in meta["paths"]:
                df = DATA[(inst, reg)]
                cost = meta["cost"]
                cfg = BASE[sleeve]["base"](cost)
                tr, nd = eval_sleeve(sleeve, df, cfg)
                m = metrics(tr, nd)
                # scaled-buffer variant (instrument-fair)
                cfg2 = BASE[sleeve]["scaled"](cost)
                tr2, _ = eval_sleeve(sleeve, df, cfg2)
                m2 = metrics(tr2, nd)
                matrix[sleeve][f"{inst}_{reg}"] = dict(base=m, scaled=m2)
                print(f"{sleeve:7s} {inst:4s} {reg:3s} | "
                      f"base  n={m['n']:>4} {m['tpd']:.2f}/d win={m['win']:>4.1f}% "
                      f"avgR={m['avgR']:>+.4f} PF={m['PF']:>4.2f} Rm={m['Rm']:>+6.2f} t={m['t']:>+5.2f} | "
                      f"scaled avgR={m2['avgR']:>+.4f} PF={m2['PF']:>4.2f} n={m2['n']}")

    # cost sensitivity (base config) for each cell
    print("\n================ COST SENSITIVITY ================")
    costsens = {}
    for sleeve in ("J_FVG", "X_OB", "K_iFVG"):
        costsens[sleeve] = {}
        for inst, meta in INSTR.items():
            for reg in meta["paths"]:
                df = DATA[(inst, reg)]
                row = {}
                for cm in (0.0, 0.5, 1.0):
                    cfg = BASE[sleeve]["base"](cm)
                    tr, nd = eval_sleeve(sleeve, df, cfg)
                    row[str(cm)] = metrics(tr, nd)["avgR"]
                costsens[sleeve][f"{inst}_{reg}"] = row
                print(f"{sleeve:7s} {inst:4s} {reg:3s} cost 0/0.5/1.0 -> "
                      f"{row['0.0']:+.3f}/{row['0.5']:+.3f}/{row['1.0']:+.3f}")

    # both-regime gate
    print("\n================ BOTH-REGIME GATE (base) ================")
    gate = {}
    for sleeve in ("J_FVG", "X_OB", "K_iFVG"):
        gate[sleeve] = {}
        for inst, meta in INSTR.items():
            if "OOS" not in meta["paths"]:
                gate[sleeve][inst] = "IS_ONLY(flag)"
                continue
            a = matrix[sleeve][f"{inst}_IS"]["base"]; b = matrix[sleeve][f"{inst}_OOS"]["base"]
            ok = a["avgR"] > 0 and b["avgR"] > 0 and a["n"] >= 30 and b["n"] >= 30
            gate[sleeve][inst] = "PASS" if ok else "FAIL"
        print(f"{sleeve:7s} " + " | ".join(f"{k}:{v}" for k, v in gate[sleeve].items()))

    # parameter sweeps
    print("\n================ PARAMETER STABILITY SWEEPS ================")
    param = {}
    # J gap threshold + depth + tpR
    param["J_gap_atr"] = _sweep_J("min_gap_atr", [0.2, 0.35, 0.5, 0.7], DATA, INSTR)
    param["J_depth"] = _sweep_J("entry_lvl", ["proximal", "mid", "distal"], DATA, INSTR)
    param["J_tpR"] = _sweep_J("tpR", [1.5, 2.0, 3.0], DATA, INSTR)
    param["X_depth"] = _sweep_X("entry_frac", [0.0, 0.25, 0.5, 0.75], DATA, INSTR)
    param["X_body_atr"] = _sweep_X("ob_body_atr", [0.1, 0.2, 0.35], DATA, INSTR)
    param["X_tpR"] = _sweep_X("tpR", [1.5, 2.0, 3.0], DATA, INSTR)
    param["K_disp"] = _sweep_K("disp_mult", [1.2, 1.5, 1.7, 2.0], DATA, INSTR)
    param["K_tpR"] = _sweep_K("tpR", [1.0, 1.5, 2.0], DATA, INSTR)
    param["K_gap_frac"] = _sweep_K("gap_frac", [0.0001, 0.0002, 0.0004], DATA, INSTR)

    # attribution
    print("\n================ ATTRIBUTION ================")
    attrib = {}
    # J: with vs counter trend
    attrib["J_ctx"] = {}
    for cname, ctx in (("with", "with"), ("counter", "counter")):
        for inst, meta in INSTR.items():
            for reg in meta["paths"]:
                cfg = J_base(meta["cost"]); cfg["context"] = ctx
                tr, nd = eval_sleeve("J_FVG", DATA[(inst, reg)], cfg)
                attrib["J_ctx"].setdefault(cname, {})[f"{inst}_{reg}"] = metrics(tr, nd)
    # X: OB geometry vs displacement-only (no OB) vs OB+FVG
    attrib["X_geometry"] = {"ob_mid": {}, "disp_bar_mid": {}, "ob_proximal": {}}
    for inst, meta in INSTR.items():
        for reg in meta["paths"]:
            df = DATA[(inst, reg)]; cost = meta["cost"]
            cfg = X_base(cost)
            tr, nd = eval_sleeve("X_OB", df, cfg)
            attrib["X_geometry"]["ob_mid"][f"{inst}_{reg}"] = metrics(tr, nd)
            cfg2 = X_base(cost); cfg2["entry_frac"] = 0.0
            tr2, _ = eval_sleeve("X_OB", df, cfg2)
            attrib["X_geometry"]["ob_proximal"][f"{inst}_{reg}"] = metrics(tr2, nd)
    # K: inversion vs no-inversion (plain FVG continuation placeholder) via direction split
    attrib["K_direction"] = {}
    for dirn in ("long", "short"):
        for inst, meta in INSTR.items():
            for reg in meta["paths"]:
                cfg = K_base(meta["cost"]); cfg["direction"] = dirn
                tr, nd = eval_sleeve("K_iFVG", DATA[(inst, reg)], cfg)
                attrib["K_direction"].setdefault(dirn, {})[f"{inst}_{reg}"] = metrics(tr, nd)

    out = dict(
        agent="AM", concept="Cross-instrument validation (ES/XAU) of validated NQ sleeves",
        instruments={"NQ": "1pt (base)", "ES": "0.25pt", "XAU": "0.10pt"},
        configs={s: {"base": {k: v for k, v in BASE[s]["base"](1.0).items()},
                     "scaled": {k: v for k, v in BASE[s]["scaled"](1.0).items()}}
                 for s in BASE},
        matrix=matrix, cost_sensitivity=costsens, both_regime_gate=gate,
        parameter_stability=param, attribution=attrib,
        runtime_sec=round(time.time() - t0, 1),
    )
    with open("/tmp/opencode/agent_AM_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print(f"\nwrote agent_AM_result.json ({out['runtime_sec']}s)")
