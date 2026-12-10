#!/usr/bin/env python
"""
Agent AE — Session-VWAP standard-deviation bands on NQ 1m.

Concept: anchor VWAP at 09:30 ET each RTH day, compute volume-weighted running
std-dev bands (+/-1,2,3 sigma). Test two opposing theses as separate arms:
  (A) MEAN-REVERSION / fade  : close at/beyond +/-2sigma (or +/-3sigma) with a
      rejection candle -> enter back toward VWAP; SL beyond the extreme; target
      VWAP / +/-1sigma / fixed 1-2R.
  (B) TREND / continuation   : close beyond +/-1sigma while VWAP slopes, enter in
      the band direction on a pullback to the band or VWAP.

ENGINE (strict): no look-ahead; fills only on bars AFTER the signal bar; if the
fill bar opened beyond a limit, fill at OPEN; bar hits stop+target => STOP first;
one position at a time; round-turn cost 1.0 NQ pt (report 0.5 / 2.0).

Outputs: /tmp/opencode/agent_AE_result.json  + one row in MUSE_LOG.md
Run: python agent_AE_vwapbands.py            (full grid, both regimes)
     python agent_AE_vwapbands.py --quick    (smoke test, few variants)
"""
import argparse
import json
import os
import time

import numpy as np
import pandas as pd

FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}
OUT_JSON = "/tmp/opencode/agent_AE_result.json"
MUSE_LOG = "/tmp/opencode/MUSE_LOG.md"

PROP = dict(size=50_000, target=3_000, trailing_dd=2_000,
            daily_loss=1_000, daily_breaker=1_000, max_horizon_days=60)

# ----------------------------------------------------------------------------
# Data prep — RTH only, session VWAP + volume-weighted sigma bands
# ----------------------------------------------------------------------------
_CACHE = {}


def load_feat(path):
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    else:
        df.index = df.index.tz_convert("America/New_York")
    df = df[~df.index.duplicated(keep="first")].sort_index()
    cols = {c.lower(): c for c in df.columns}
    df = df.rename(columns=cols)
    mins = df.index.hour * 60 + df.index.minute
    df = df[(mins >= 570) & (mins < 960)]          # 09:30 - 16:00 ET
    mins = df.index.hour * 60 + df.index.minute
    o = df["open"].to_numpy(float); h = df["high"].to_numpy(float)
    l = df["low"].to_numpy(float);  c = df["close"].to_numpy(float)
    v = df["volume"].to_numpy(float)
    day_ts = df.index.normalize()
    day_codes = pd.factorize(day_ts)[0].astype(np.int64)
    n = len(df)

    tp = (h + l + c) / 3.0
    out = {}
    # cumulative-within-day sums via a simple loop over day boundaries
    cv = np.zeros(n); cpv = np.zeros(n); cvar = np.zeros(n)
    vwap = np.full(n, np.nan); sd = np.full(n, np.nan)
    # segment starts
    starts = np.where(np.diff(day_codes, prepend=-1) != 0)[0]
    for s in starts:
        e = s
        while e < n and day_codes[e] == day_codes[s]:
            e += 1
        cv[s:e] = np.cumsum(v[s:e])
        cpv[s:e] = np.cumsum(v[s:e] * tp[s:e])
        w = cpv[s:e] / np.where(cv[s:e] == 0, np.nan, cv[s:e])
        vwap[s:e] = w
        # running volume-weighted variance about the running VWAP
        cvar[s:e] = np.cumsum(v[s:e] * (tp[s:e] - w) ** 2)
        var = cvar[s:e] / np.where(cv[s:e] == 0, np.nan, cv[s:e])
        sd[s:e] = np.sqrt(np.maximum(var, 0.0))

    # ATR(14) over RTH bars
    pc = np.concatenate([[np.nan], c[:-1]])
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=14).mean().to_numpy()

    # day open + day last index
    dopen = np.full(n, np.nan)
    day_last = np.zeros(n, dtype=np.int64)
    for s in starts:
        e = s
        while e < n and day_codes[e] == day_codes[s]:
            e += 1
        dopen[s:e] = o[s]
        day_last[s:e] = e - 1

    z = (c - vwap) / np.where(sd == 0, np.nan, sd)
    feat = dict(n=n, o=o, h=h, l=l, c=c, v=v, mins=mins.astype(np.int64),
                day=day_codes, vwap=vwap, sd=sd, z=z, atr=atr, dopen=dopen,
                day_last=day_last,
                dates=[str(x)[:10] for x in day_ts.date],
                n_days=int(day_codes.max() + 1),
                months=max(len(set(pd.Series(day_ts).dt.to_period("M"))), 1))
    for k in ("o", "h", "l", "c", "v", "vwap", "sd", "z", "atr", "dopen"):
        feat[k] = feat[k].tolist()
    feat["mins"] = feat["mins"].tolist()
    feat["day"] = feat["day"].tolist()
    feat["day_last"] = feat["day_last"].tolist()
    _CACHE[path] = feat
    return feat


# ----------------------------------------------------------------------------
# Engine
# ----------------------------------------------------------------------------
BASE = dict(
    arm="fade",               # 'fade' | 'cont'
    sigma=2.0,
    signal_style="reject",    # fade: 'plain' | 'reject' | 'engulf'
    slope_mode="any",         # 'any' | 'aligned' | 'opposed'
    slope_bars=10,
    tod=None,                 # (start_min, end_min) ET minutes
    entry="open",             # 'open' (market next open) | 'limit'
    wait_bars=10,
    stop_mode="bar_extreme",  # 'bar_extreme' | 'atr' | 'band'
    atr_mult=1.0,
    sl_buffer=2.0,
    target_mode="vwap",       # fade: 'vwap'|'band1'|'fixed' ; cont: 'fixed'|'band'|'vwap'
    target_R=2.0,
    max_per_day=3,
    max_hold=240,
    eod_min=955,
    consolidation_bars=0,
    cons_atr=1.0,
    day_open_filter=False,
    cost_pts=1.0,
    signal_mode="vwap",       # 'vwap' | 'random' | 'atr_open'
    atr_open_k=1.0,
    require_consolidation=False,
    min_risk_atr=0.25,
    min_risk_pts=2.0,
)


def _plan(feat, i, cfg):
    """Return dict plan for a signal at bar i (or None)."""
    o, h, l, c = feat["o"], feat["h"], feat["l"], feat["c"]
    vw, sd, z = feat["vwap"][i], feat["sd"][i], feat["z"][i]
    atr = feat["atr"][i]
    if not (np.isfinite(vw) and np.isfinite(sd) and sd > 0):
        return None
    if not np.isfinite(atr) or atr <= 0:
        return None
    sigma = cfg["sigma"]
    up = vw + sigma * sd
    dn = vw - sigma * sd
    arm = cfg["arm"]

    # slope
    k = cfg["slope_bars"]
    sl = 0.0
    if k > 0 and i - k >= 0:
        sl = vw - feat["vwap"][i - k]

    side = 0
    if arm == "fade":
        style = cfg["signal_style"]
        if cfg["signal_mode"] == "atr_open":
            thr = cfg["atr_open_k"] * atr
            if c[i] - feat["dopen"][i] >= thr:
                side = -1
            elif feat["dopen"][i] - c[i] >= thr:
                side = 1
        elif style == "plain":
            # close beyond the band
            if z >= sigma:
                side = -1
            elif z <= -sigma:
                side = 1
        else:
            # tagged the band intrabar, closed back inside (rejection)
            if h[i] >= up and c[i] < up:
                side = -1
            elif l[i] <= dn and c[i] > dn:
                side = 1
            if side != 0 and style == "reject":
                if side == -1 and not (c[i] < o[i]):
                    side = 0                      # bearish body
                if side == 1 and not (c[i] > o[i]):
                    side = 0                      # bullish body
            elif side != 0 and style == "engulf":
                if i < 1:
                    side = 0
                elif side == -1:
                    if not (c[i] < o[i] and c[i] < o[i - 1] and o[i] > c[i - 1]):
                        side = 0
                else:
                    if not (c[i] > o[i] and c[i] > o[i - 1] and o[i] < c[i - 1]):
                        side = 0
    else:  # cont
        if z >= sigma:
            side = 1
        elif z <= -sigma:
            side = -1
        if side != 0:
            if cfg["require_consolidation"] and cfg["consolidation_bars"] > 0:
                nb = cfg["consolidation_bars"]
                if i - nb < 0:
                    side = 0
                else:
                    rng = max(h[i - nb:i + 1]) - min(l[i - nb:i + 1])
                    if rng > cfg["cons_atr"] * atr:
                        side = 0

    if side == 0:
        return None

    # slope filter
    sm = cfg["slope_mode"]
    if sm == "aligned":
        if k <= 0 or (side == 1 and sl <= 0) or (side == -1 and sl >= 0):
            return None
    elif sm == "opposed":
        if k <= 0 or (side == 1 and sl >= 0) or (side == -1 and sl <= 0):
            return None

    # day-open side filter
    if cfg["day_open_filter"]:
        dopen = feat["dopen"][i]
        if np.isfinite(dopen):
            if side == 1 and c[i] < dopen:
                return None
            if side == -1 and c[i] > dopen:
                return None

    # time-of-day gate
    if cfg["tod"] is not None:
        a, b = cfg["tod"]
        if not (a <= feat["mins"][i] < b):
            return None

    # stop level
    buf = cfg["sl_buffer"]
    if cfg["stop_mode"] == "bar_extreme":
        stop_level = h[i] + buf if side == -1 else l[i] - buf
    elif cfg["stop_mode"] == "band":
        stop_level = (up + buf) if side == -1 else (dn - buf)
    else:  # atr (resolved after fill)
        stop_level = None

    # entry
    if cfg["entry"] == "open":
        return dict(side=side, i=i, kind="market", limit=None,
                    stop_level=stop_level, atr=atr)
    else:
        # limit: cont -> pullback to band ; fade -> limit at close
        if arm == "cont":
            limit = up if side == 1 else dn
        else:
            limit = c[i]
        return dict(side=side, i=i, kind="limit", limit=limit,
                    stop_level=stop_level, atr=atr)


def _fill(feat, plan, cfg):
    """Resolve fill bar/price. Returns (fill_idx, entry) or None."""
    i = plan["i"]; side = plan["side"]
    o, h, l = feat["o"], feat["h"], feat["l"]
    day = feat["day"]
    if plan["kind"] == "market":
        j = i + 1
        if j >= feat["n"] or day[j] != day[i]:
            return None
        return j, o[j]
    L = plan["limit"]
    wait = cfg["wait_bars"]
    j = i + 1
    end = min(i + wait, feat["n"] - 1)
    while j <= end and day[j] == day[i]:
        if side == 1:
            if o[j] <= L:
                return j, o[j]
            if l[j] <= L:
                return j, L
        else:
            if o[j] >= L:
                return j, o[j]
            if h[j] >= L:
                return j, L
        j += 1
    return None


def _manage(feat, fill_idx, entry, side, stop_level, atr_i, cfg):
    h, l, c = feat["h"], feat["l"], feat["c"]
    day = feat["day"]; mins = feat["mins"]; day_last = feat["day_last"]
    eod = cfg["eod_min"]; maxh = cfg["max_hold"]

    if stop_level is None:
        stop = entry - cfg["atr_mult"] * atr_i if side == 1 else entry + cfg["atr_mult"] * atr_i
    else:
        stop = stop_level
    if (side == 1 and entry <= stop) or (side == -1 and entry >= stop):
        return None
    risk = abs(entry - stop)

    # target
    tm = cfg["target_mode"]
    i = fill_idx
    if tm == "vwap":
        target = feat["vwap"][fill_idx - 1]
    elif tm == "band1":
        vw = feat["vwap"][fill_idx - 1]; sd = feat["sd"][fill_idx - 1]
        target = vw - side * 1.0 * sd if sd > 0 else vw
    elif tm == "band":
        vw = feat["vwap"][fill_idx - 1]; sd = feat["sd"][fill_idx - 1]
        tgt_band = cfg["sigma"] + 1.0
        target = vw + tgt_band * sd * (-side) if sd > 0 else vw
    else:  # fixed
        target = entry + side * cfg["target_R"] * risk
    if (side == 1 and target <= entry) or (side == -1 and target >= entry):
        target = None

    last = day_last[fill_idx]
    t = fill_idx + 1
    while t <= last:
        if mins[t] >= eod or (t - fill_idx) >= maxh:
            return (c[t] - entry) * side / risk, t, risk
        if side == 1:
            if feat["o"][t] <= stop:
                return (feat["o"][t] - entry) / risk, t, risk
            if l[t] <= stop:
                return (stop - entry) / risk, t, risk
            if target is not None:
                if feat["o"][t] >= target:
                    return (feat["o"][t] - entry) / risk, t, risk
                if h[t] >= target:
                    return (target - entry) / risk, t, risk
        else:
            if feat["o"][t] >= stop:
                return (entry - feat["o"][t]) / risk, t, risk
            if h[t] >= stop:
                return (entry - stop) / risk, t, risk
            if target is not None:
                if feat["o"][t] <= target:
                    return (entry - feat["o"][t]) / risk, t, risk
                if l[t] <= target:
                    return (entry - target) / risk, t, risk
        t += 1
    return (c[last] - entry) * side / risk, last, risk


def simulate(feat, cfg):
    n = feat["n"]; day = feat["day"]
    trades = []
    i = 0
    cur_day = -1
    per_day = 0
    while i < n - 1:
        if day[i] != cur_day:
            cur_day = day[i]; per_day = 0
        if per_day >= cfg["max_per_day"]:
            i += 1
            continue
        plan = _plan(feat, i, cfg)
        if plan is None:
            i += 1
            continue
        filled = _fill(feat, plan, cfg)
        if filled is None:
            i += 1
            continue
        fill_idx, entry = filled
        # minimum-risk guard (kills degenerate tiny-stop R explosions)
        stop_level = plan["stop_level"]; atr_i = plan["atr"]; side = plan["side"]
        if stop_level is None:
            stop0 = entry - cfg["atr_mult"] * atr_i if side == 1 else entry + cfg["atr_mult"] * atr_i
        else:
            stop0 = stop_level
        risk0 = abs(entry - stop0)
        if risk0 < cfg["min_risk_pts"] or risk0 < cfg["min_risk_atr"] * atr_i:
            i = fill_idx + 1
            continue
        res = _manage(feat, fill_idx, entry, plan["side"], plan["stop_level"],
                      plan["atr"], cfg)
        if res is None:
            i += 1
            continue
        grossR, exit_idx, risk = res
        cost_r = cfg["cost_pts"] / risk if risk > 0 else 0.0
        trades.append(dict(date=feat["dates"][fill_idx], R=float(grossR - cost_r),
                           grossR=float(grossR), side=int(plan["side"]),
                           risk=float(risk), minute=int(feat["mins"][i]),
                           day_code=int(cur_day)))
        per_day += 1
        i = max(exit_idx, fill_idx) + 1
    return trades


def simulate_random(feat, cfg, day_sides, seed):
    """Same-frequency placebo: random entry bars, market next open, same
    bar-extreme stop + same target construction as cfg."""
    rng = np.random.default_rng(seed)
    n = feat["n"]; day = feat["day"]; mins = feat["mins"]
    # index bars by day
    by_day = {}
    for idx in range(n - 1):
        by_day.setdefault(day[idx], []).append(idx)
    trades = []
    for dc, sides in day_sides.items():
        bars = by_day.get(dc, [])
        if not bars:
            continue
        lo, hi = bars[0], bars[-1]
        # restrict to tod window if present
        cand = bars
        if cfg["tod"] is not None:
            a, b = cfg["tod"]
            cand = [x for x in bars if a <= mins[x] < b]
        if not cand:
            continue
        for sd_ in sides:
            i = cand[rng.integers(0, len(cand))]
            plan = dict(side=sd_, i=i, kind="market", limit=None, atr=feat["atr"][i])
            buf = cfg["sl_buffer"]
            if cfg["stop_mode"] == "band":
                vw = feat["vwap"][i]; sdv = feat["sd"][i]
                if not (np.isfinite(vw) and np.isfinite(sdv) and sdv > 0):
                    continue
                up = vw + cfg["sigma"] * sdv; dn = vw - cfg["sigma"] * sdv
                plan["stop_level"] = (up + buf) if sd_ == -1 else (dn - buf)
            elif cfg["stop_mode"] == "atr":
                plan["stop_level"] = None
            else:
                plan["stop_level"] = feat["h"][i] + buf if sd_ == -1 else feat["l"][i] - buf
            filled = _fill(feat, plan, cfg)
            if filled is None:
                continue
            fill_idx, entry = filled
            if plan["stop_level"] is None:
                stop0 = (entry - cfg["atr_mult"] * plan["atr"] if sd_ == 1
                         else entry + cfg["atr_mult"] * plan["atr"])
            else:
                stop0 = plan["stop_level"]
            risk0 = abs(entry - stop0)
            if risk0 < cfg["min_risk_pts"] or risk0 < cfg["min_risk_atr"] * plan["atr"]:
                continue
            res = _manage(feat, fill_idx, entry, sd_, plan["stop_level"],
                          plan["atr"], cfg)
            if res is None:
                continue
            grossR, exit_idx, risk = res
            cost_r = cfg["cost_pts"] / risk if risk > 0 else 0.0
            trades.append(dict(date=feat["dates"][fill_idx], R=float(grossR - cost_r),
                               grossR=float(grossR), side=int(sd_), risk=float(risk),
                               minute=int(feat["mins"][i]), day_code=int(dc)))
    return trades


# ----------------------------------------------------------------------------
# Stats / prop
# ----------------------------------------------------------------------------
def stats(trades, n_days, months):
    if not trades:
        return dict(n=0, tr_day=0.0, win=0.0, avgR=0.0, PF=0.0, Rmonth=0.0, tstat=0.0,
                    medR=0.0, long_avgR=0.0, short_avgR=0.0)
    R = np.array([t["R"] for t in trades], float)
    n = len(R)
    wins = R[R > 0].sum(); losses = -R[R < 0].sum()
    pf = wins / losses if losses > 0 else float("inf")
    t = R.mean() / (R.std(ddof=1) / np.sqrt(n)) if n > 1 and R.std(ddof=1) > 0 else 0.0
    L = R[np.array([t_["side"] for t_ in trades]) == 1]
    S = R[np.array([t_["side"] for t_ in trades]) == -1]
    return dict(n=n, tr_day=round(n / n_days, 2), win=round(100 * (R > 0).mean(), 1),
                avgR=round(float(R.mean()), 4), PF=round(float(pf), 3),
                Rmonth=round(float(R.sum() / months), 2), tstat=round(float(t), 2),
                medR=round(float(np.median(R)), 3),
                long_avgR=round(float(L.mean()), 3) if len(L) else 0.0,
                short_avgR=round(float(S.mean()), 3) if len(S) else 0.0)


def prop_eval(trades, rp, cfg):
    """MFF $50k Builder: target +$3k, EOD-trailing DD $2k, daily soft-stop $1k."""
    if not trades:
        return dict(risk=rp, pass_rate=0.0, dd_rate=0.0, med_days=None, starts=0)
    risk0 = PROP["size"] * rp
    by_day = {}
    for t in trades:
        by_day.setdefault(t["day_code"], []).append(t["R"])
    days = sorted(by_day)
    res = []
    for s in range(len(days)):
        eq = 50_000.0; hwm = 50_000.0; passed = False; failed = None; nd = 0
        for k in range(s, min(len(days), s + PROP["max_horizon_days"])):
            day_pnl = 0.0
            for R in by_day[days[k]]:
                if day_pnl <= -PROP["daily_breaker"]:
                    break
                net = R * risk0
                eq += net; day_pnl += net
                if eq - 50_000.0 >= PROP["target"]:
                    passed = True; break
            if passed:
                nd = k - s + 1; break
            # EOD trailing DD update
            hwm = max(hwm, eq)
            if eq < hwm - PROP["trailing_dd"]:
                failed = "DD"; nd = k - s + 1; break
            if day_pnl <= -PROP["daily_loss"]:
                failed = "DAILY"; nd = k - s + 1; break
        if not passed and failed is None:
            nd = min(len(days), s + PROP["max_horizon_days"]) - s
        res.append((passed, failed, nd))
    npass = sum(1 for p, f, d in res if p)
    ndd = sum(1 for p, f, d in res if f == "DD")
    days_pass = [d for p, f, d in res if p]
    return dict(risk=rp, pass_rate=round(100 * npass / len(res), 1),
                dd_rate=round(100 * ndd / len(res), 1),
                med_days=(float(np.median(days_pass)) if days_pass else None),
                starts=len(res))


def halves_years(trades, feat):
    if not trades:
        return {}, {}
    df = pd.DataFrame([dict(date=t["date"], R=t["R"]) for t in trades])
    df["dt"] = pd.to_datetime(df["date"])
    span = (df["dt"].max() - df["dt"].min()).days
    mid = df["dt"].min() + pd.Timedelta(days=span / 2)
    a = df[df["dt"] < mid]["R"]; b = df[df["dt"] >= mid]["R"]
    halves = dict(h1=round(float(a.mean()), 3) if len(a) else 0.0,
                  h2=round(float(b.mean()), 3) if len(b) else 0.0)
    yrs = {str(y): round(float(g.mean()), 3)
           for y, g in df.groupby(df["dt"].dt.year)["R"]}
    return halves, yrs


# ----------------------------------------------------------------------------
# Variant grid
# ----------------------------------------------------------------------------
def grid():
    V = []

    def add(name, **kw):
        c = dict(BASE); c.update(kw); V.append((name, c))

    # ---------------- Arm A: mean-reversion / fade ----------------
    for sig in (2.0, 2.5, 3.0):
        for style in ("reject", "engulf"):
            for tgt, tr in (("vwap", None), ("band1", None),
                            ("fixed", 1.0), ("fixed", 2.0)):
                tg = tgt if tgt != "fixed" else f"fixed{int(tr)}R"
                kw = dict(arm="fade", sigma=sig, signal_style=style, target_mode=tgt)
                if tr:
                    kw["target_R"] = tr
                add(f"A_fade_{sig}s_{style}_{tg}", **kw)
        add(f"A_fade_{sig}s_rej_vwaptgt_atrstop", arm="fade", sigma=sig,
            signal_style="reject", stop_mode="atr", target_mode="vwap")
        add(f"A_fade_{sig}s_rej_vwaptgt_bandstop", arm="fade", sigma=sig,
            signal_style="reject", stop_mode="band", target_mode="vwap")
        add(f"A_fade_{sig}s_rej_vwaptgt_firsthour", arm="fade", sigma=sig,
            signal_style="reject", target_mode="vwap", tod=(570, 630))
        add(f"A_fade_{sig}s_rej_vwaptgt_mid", arm="fade", sigma=sig,
            signal_style="reject", target_mode="vwap", tod=(630, 840))
        add(f"A_fade_{sig}s_rej_vwaptgt_pm", arm="fade", sigma=sig,
            signal_style="reject", target_mode="vwap", tod=(840, 955))
        add(f"A_fade_{sig}s_rej_vwaptgt_slopeopp", arm="fade", sigma=sig,
            signal_style="reject", target_mode="vwap", slope_mode="opposed")
        add(f"A_fade_{sig}s_rej_vwaptgt_entrypt", arm="fade", sigma=sig,
            signal_style="reject", target_mode="vwap", stop_mode="atr", atr_mult=0.5)

    # ---------------- Arm B: trend / continuation ----------------
    for sig in (0.5, 1.0, 1.5, 2.0):
        for ent, lim in (("limit", "band"), ("limit", "vwap")):
            add(f"B_cont_{sig}s_{lim}touch_fixed2R", arm="cont", sigma=sig,
                entry=ent, target_mode="fixed", target_R=2.0)
            add(f"B_cont_{sig}s_{lim}touch_fixed2R_slope", arm="cont", sigma=sig,
                entry=ent, target_mode="fixed", target_R=2.0, slope_mode="aligned")
        add(f"B_cont_{sig}s_bandtouch_fixed1R_slope", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=1.0, slope_mode="aligned")
        add(f"B_cont_{sig}s_bandtouch_fixed3R_slope", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=3.0, slope_mode="aligned")
        add(f"B_cont_{sig}s_bandtouch_bandtgt_slope", arm="cont", sigma=sig,
            entry="limit", target_mode="band", slope_mode="aligned")
        add(f"B_cont_{sig}s_bandtouch_fixed2R_slope_dof", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=2.0, slope_mode="aligned",
            day_open_filter=True)
        add(f"B_cont_{sig}s_bandtouch_fixed2R_slope_cons", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=2.0, slope_mode="aligned",
            require_consolidation=True, consolidation_bars=30, cons_atr=1.0)
        add(f"B_cont_{sig}s_marketclose_fixed2R_slope", arm="cont", sigma=sig,
            entry="open", target_mode="fixed", target_R=2.0, slope_mode="aligned")
        add(f"B_cont_{sig}s_bandtouch_fixed2R_slope_firsthour", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=2.0, slope_mode="aligned",
            tod=(570, 630))
        add(f"B_cont_{sig}s_bandtouch_fixed2R_slope_pm", arm="cont", sigma=sig,
            entry="limit", target_mode="fixed", target_R=2.0, slope_mode="aligned",
            tod=(840, 955))
    return V


def run_grid(variants):
    feats = {k: load_feat(v) for k, v in FILES.items()}
    out = {}
    for name, cfg in variants:
        row = {}
        for reg, feat in feats.items():
            tr = simulate(feat, cfg)
            s = stats(tr, feat["n_days"], feat["months"])
            row[reg] = s
        out[name] = row
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()
    t0 = time.time()
    variants = grid()
    if args.quick:
        variants = variants[:3]
    res = run_grid(variants)
    print(f"ran {len(variants)} variants in {time.time()-t0:.0f}s")
    # rank by both-regime positivity
    rows = []
    for name, r in res.items():
        a = r["IS_2025_2026"]; b = r["OOS_2022_2024"]
        both = a["avgR"] > 0 and b["avgR"] > 0
        rows.append((both, min(a["avgR"], b["avgR"]), name, a, b))
    rows.sort(key=lambda x: (not x[0], -x[1]))
    print(f"{'variant':<42}{'IS n':>6}{'/d':>5}{'win':>6}{'avgR':>8}{'PF':>6}{'Rm':>7}{'t':>6}"
          f" | {'OOS n':>6}{'/d':>5}{'win':>6}{'avgR':>8}{'PF':>6}{'Rm':>7}{'t':>6}  both")
    for both, _, name, a, b in rows:
        print(f"{name:<42}{a['n']:>6}{a['tr_day']:>5}{a['win']:>6}{a['avgR']:>8}"
              f"{a['PF']:>6}{a['Rmonth']:>7}{a['tstat']:>6} | "
              f"{b['n']:>6}{b['tr_day']:>5}{b['win']:>6}{b['avgR']:>8}"
              f"{b['PF']:>6}{b['Rmonth']:>7}{b['tstat']:>6}  {both}")
    json.dump({"grid": res, "n_variants": len(variants)},
              open("/tmp/opencode/ae_grid.json", "w"), indent=1, default=str)
    print("saved -> /tmp/opencode/ae_grid.json")


if __name__ == "__main__":
    main()
