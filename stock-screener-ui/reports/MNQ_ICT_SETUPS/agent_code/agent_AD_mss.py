#!/usr/bin/env python
"""
Agent AD -- ICT/SMC MARKET STRUCTURE SHIFT (BOS / CHoCH) + DISPLACEMENT,
PURE CONTINUATION, on NQ futures (Dukascopy 1m -> ET).

Concept
-------
Fractal swings (lookback L) define structure. A *close* beyond the most recent
confirmed swing in the SAME direction as the prevailing structure = BOS
(continuation). A close beyond the most recent OPPOSING swing = CHoCH
(structure reversal). Require DISPLACEMENT (breaking candle body >= k*ATR) and,
optionally, an FVG left by the displacement candle. Entry is a LIMIT into the
FVG (proximal edge or 50% CE) or the order block; SL beyond the origin
swing / FVG far edge; TP = fixed R / measured-move / next opposing swing.

Tests (per task):  (a) continuation after BOS  (b) reversal after CHoCH
(c) close-through vs wick-through  (d) with/without FVG  (e) with/without
displacement  (f) session gate.  CRITICAL ATTRIBUTION: does the structure label
add anything over a bare large-candle + FVG continuation at matched frequency?
Plus a same-frequency random-entry placebo.

Engine rules (STRICT):
  * NO look-ahead. Order armed at close of the arm bar; fills only on LATER
    bars. If the fill bar opened through the limit -> fill at OPEN.
  * Bar hits stop AND target -> STOP first.
  * One position at a time. Cost 1.0 pt round trip (report 0.5 / 2.0).
  * Flat at session close.
  * BOTH-REGIME GATE: positive IS AND OOS else FAILED.

Data:
  IS  : /tmp/opencode/duka_nq_1m.pkl            2025-01 -> 2026-10
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl     2022-01 -> 2024-07
"""
import argparse
import json
from collections import defaultdict, deque

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl",
         "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}
RTH_LO = 9 * 60 + 30   # 09:30 ET
RTH_HI = 16 * 60       # 16:00 ET
TF_RULE = {"1m": "1min", "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h"}

# ----------------------------------------------------------------- data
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
    key = ("rs", id(df), tf)
    if key in _CACHE:
        return _CACHE[key]
    r = TF_RULE[tf]
    out = pd.DataFrame({
        "open": df["open"].resample(r).first(),
        "high": df["high"].resample(r).max(),
        "low": df["low"].resample(r).min(),
        "close": df["close"].resample(r).last(),
        "volume": df["volume"].resample(r).sum(),
    }).dropna()
    _CACHE[key] = out
    return out


def atr_wilder(h, l, c, period=14):
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return pd.Series(tr).ewm(alpha=1.0 / period, adjust=False).mean().values


def find_pivots(h, l, L):
    n = len(h)
    ph = np.zeros(n, bool)
    pl = np.zeros(n, bool)
    if n < 2 * L + 1:
        return ph, pl
    wh = sliding_window_view(h, 2 * L + 1)
    ctr = wh[:, L]
    m = (ctr >= wh.max(axis=1)) & (ctr > wh[:, L - 1]) & (ctr > wh[:, L + 1])
    ph[L:n - L] = m
    wl = sliding_window_view(l, 2 * L + 1)
    ctl = wl[:, L]
    m2 = (ctl <= wl.min(axis=1)) & (ctl < wl[:, L - 1]) & (ctl < wl[:, L + 1])
    pl[L:n - L] = m2
    return ph, pl


class Feat:
    """Precomputed per (path, tf) features + a cached event bank per pivot L."""

    def __init__(self, path, tf, atr_period=14):
        df = resample(load(path), tf)
        self.tf = tf
        self.index = df.index
        self.o = df["open"].values.astype(float)
        self.h = df["high"].values.astype(float)
        self.l = df["low"].values.astype(float)
        self.c = df["close"].values.astype(float)
        self.atr = atr_wilder(self.h, self.l, self.c, atr_period)
        self.n = len(df)
        hm = self.index.hour.values * 60 + self.index.minute.values
        self.hm = hm
        dow = self.index.dayofweek.values
        self.is_rth = (hm >= RTH_LO) & (hm < RTH_HI) & (dow < 5)
        self.date = self.index.date
        # last tradable bar of each RTH day (for forced flat)
        self.last_rth = np.zeros(self.n, bool)
        for i in range(self.n - 1):
            if self.is_rth[i] and (not self.is_rth[i + 1] or self.date[i] != self.date[i + 1]):
                self.last_rth[i] = True
        if self.n and self.is_rth[self.n - 1]:
            self.last_rth[self.n - 1] = True
        # all-day last bar of date
        self.last_day = np.zeros(self.n, bool)
        for i in range(self.n - 1):
            if self.date[i] != self.date[i + 1]:
                self.last_day[i] = True
        if self.n:
            self.last_day[self.n - 1] = True
        self._events = {}
        self._ema = {}

    def ema(self, span):
        key = ("ema", span)
        if key not in self._ema:
            self._ema[key] = pd.Series(self.c).ewm(span=span, adjust=False).mean().values
        return self._ema[key]

    # ------- structure / BOS-CHoCH event detection (causal) --------
    def events(self, L):
        key = ("ev", L)
        if key in self._events:
            return self._events[key]
        o, h, l, c, atr, n = self.o, self.h, self.l, self.c, self.atr, self.n
        ph, pl = find_pivots(h, l, L)
        conf_hi = defaultdict(list)
        conf_lo = defaultdict(list)
        for i in np.where(ph)[0]:
            if i + L < n:
                conf_hi[i + L].append(i)
        for i in np.where(pl)[0]:
            if i + L < n:
                conf_lo[i + L].append(i)

        INF = 1e18
        ref_hi = -INF
        ref_hi_bar = -1
        ref_lo = INF
        ref_lo_bar = -1
        struct = None            # 'up' | 'down'
        last_hi_broken = -2
        last_lo_broken = -2
        piv_hi_hist = deque(maxlen=400)
        piv_lo_hist = deque(maxlen=400)
        prev_hi = -INF
        prev_lo = INF
        events = []

        for t in range(1, n):
            # ---- detect breaks with refs confirmed <= t-1
            up = dn = False
            up_close = dn_close = False
            if ref_hi > -INF / 2 and ref_hi_bar != last_hi_broken:
                if c[t] > ref_hi and c[t - 1] <= ref_hi:
                    up, up_close = True, True
                elif h[t] > ref_hi and h[t - 1] <= ref_hi:
                    up, up_close = True, False     # wick-through
            if ref_lo < INF / 2 and ref_lo_bar != last_lo_broken:
                if c[t] < ref_lo and c[t - 1] >= ref_lo:
                    dn, dn_close = True, True
                elif l[t] < ref_lo and l[t - 1] >= ref_lo:
                    dn, dn_close = True, False

            if up:
                label = ("BOS" if struct == "up" else
                         "CHoCH" if struct == "down" else "INIT")
                # nearest confirmed swing high above the break close (draw)
                tgt = min((p for p in piv_hi_hist if p > c[t]), default=None)
                events.append(dict(d=t, side="long", label=label,
                                   close_break=up_close,
                                   origin_lo=ref_lo, origin_hi=ref_hi,
                                   origin_lo_bar=ref_lo_bar,
                                   broken=ref_hi, break_close=c[t],
                                   swing_target=tgt))
                last_hi_broken = ref_hi_bar
                struct = "up"
                prev_hi = ref_hi
            if dn:
                label = ("BOS" if struct == "down" else
                         "CHoCH" if struct == "up" else "INIT")
                tgt = max((p for p in piv_lo_hist if p < c[t]), default=None)
                events.append(dict(d=t, side="short", label=label,
                                   close_break=dn_close,
                                   origin_lo=ref_lo, origin_hi=ref_hi,
                                   origin_hi_bar=ref_hi_bar,
                                   broken=ref_lo, break_close=c[t],
                                   swing_target=tgt))
                last_lo_broken = ref_lo_bar
                struct = "down"
                prev_lo = ref_lo

            # ---- now bring in pivots confirmed at t (usable from t+1)
            for i in conf_hi.get(t, ()):  # noqa
                ref_hi, ref_hi_bar = h[i], i
                piv_hi_hist.append(h[i])
            for i in conf_lo.get(t, ()):  # noqa
                ref_lo, ref_lo_bar = l[i], i
                piv_lo_hist.append(l[i])

        # ---- post-process: FVG / OB / displacement attributes (d+1 known)
        for e in events:
            d = e["d"]
            e["atr_d"] = atr[d]
            e["body_atr"] = abs(c[d] - o[d]) / atr[d] if atr[d] > 0 else 0.0
            e["range_atr"] = (h[d] - l[d]) / atr[d] if atr[d] > 0 else 0.0
            # FVG centred on break candle: (d-1, d, d+1)
            fvg = False
            if 0 <= d - 1 and d + 1 < n:
                if e["side"] == "long":
                    flo, fhi = h[d - 1], l[d + 1]
                else:
                    flo, fhi = h[d + 1], l[d - 1]
                if fhi > flo:
                    fvg = True
                    e["fvg_lo"], e["fvg_hi"] = flo, fhi
                    e["fvg_gap_atr"] = (fhi - flo) / atr[d] if atr[d] > 0 else 0.0
            e["fvg"] = fvg
            # order block = last opposite candle before the break (<=10 bars)
            ob = None
            for j in range(d - 1, max(0, d - 11) - 1, -1):
                if e["side"] == "long" and c[j] < o[j]:
                    ob = (l[j], h[j]); break
                if e["side"] == "short" and c[j] > o[j]:
                    ob = (l[j], h[j]); break
            e["ob"] = ob
        self._events[key] = events
        return events

    # ---- structure-agnostic control: bare candle body>=k*ATR + FVG ----
    def control_events(self, k):
        key = ("ctrl", round(k, 3))
        if key in self._events:
            return self._events[key]
        o, h, l, c, atr, n = self.o, self.h, self.l, self.c, self.atr, self.n
        out = []
        for d in range(1, n - 1):
            body = abs(c[d] - o[d])
            if atr[d] <= 0 or body < k * atr[d]:
                continue
            ad = atr[d]
            base = dict(d=d, label="CTRL", close_break=True, ob=None,
                        body_atr=body / ad, range_atr=(h[d] - l[d]) / ad, atr_d=ad)
            if c[d] > o[d]:  # bullish displacement candle -> bull FVG
                flo, fhi = h[d - 1], l[d + 1]
                if fhi > flo:
                    out.append(dict(base, side="long", fvg=True, fvg_lo=flo, fvg_hi=fhi,
                                    fvg_gap_atr=(fhi - flo) / ad,
                                    origin_lo=l[max(0, d - 5):d + 1].min(),
                                    origin_hi=h[max(0, d - 5):d + 1].max(),
                                    swing_target=None))
            else:            # bearish displacement candle -> bear FVG
                flo, fhi = h[d + 1], l[d - 1]
                if fhi > flo:
                    out.append(dict(base, side="short", fvg=True, fvg_lo=flo, fvg_hi=fhi,
                                    fvg_gap_atr=(fhi - flo) / ad,
                                    origin_lo=l[max(0, d - 5):d + 1].min(),
                                    origin_hi=h[max(0, d - 5):d + 1].max(),
                                    swing_target=None))
        self._events[key] = out
        return out


# ----------------------------------------------------------------- sim
def simulate(f: Feat, events, cfg):
    """Bar loop with limit-entry order management. Returns list of trades."""
    o, h, l, c, atr = f.o, f.h, f.l, f.c, f.atr
    n = f.n
    hm = f.hm
    is_rth = f.is_rth
    session = cfg["session"]           # rth | all
    cost = cfg["cost_points"]
    buf = cfg["sl_buf"]
    entry_lvl = cfg["entry_lvl"]       # prox | mid | distal | ob_prox
    sl_basis = cfg["sl_basis"]         # fvg | origin | min | ob
    tpR = cfg["tpR"]
    tp_mode = cfg["tp_mode"]           # fixed | mm | swing
    max_wait = cfg["max_wait"]
    min_risk_atr = cfg["min_risk_atr"]
    max_risk_atr = cfg["max_risk_atr"]
    max_per_day = cfg["max_per_day"]
    trail_atr = cfg["trail_atr"]       # 0 = off
    trail_trigger_R = cfg["trail_trigger_R"]

    if session == "rth":
        entry_ok = is_rth
        flat_at = f.last_rth
    else:
        entry_ok = np.ones(n, bool)
        flat_at = f.last_day

    req_fvg = cfg["require_fvg"]
    arm_by_bar = defaultdict(list)
    for e in events:
        if req_fvg and not e.get("fvg", False):
            continue
        if (not req_fvg) and (not e.get("fvg", False)) and e.get("ob") is None:
            continue
        ab = e["d"] + 1 if req_fvg else e["d"]
        if ab < n:
            arm_by_bar[ab].append(e)

    trades = []
    pending = None      # single active pending order
    pos = None
    used_day = defaultdict(int)
    day_of = f.date

    if not events:
        return trades
    all_arm_bars = sorted(arm_by_bar.keys())
    if not all_arm_bars:
        return trades
    t = all_arm_bars[0]
    max_bar = n - 1
    abi = [k for k in all_arm_bars]  # for jump scanning

    def next_relevant(cur):
        lo, hi = 0, len(abi) - 1
        ans = None
        while lo <= hi:
            mid = (lo + hi) // 2
            if abi[mid] >= cur:
                ans = abi[mid]; hi = mid - 1
            else:
                lo = mid + 1
        return ans

    while t <= max_bar:
        # ---------- arm new orders scheduled for this bar
        for e in arm_by_bar.get(t, ()):
            if pos is not None or pending is not None:
                continue
            if used_day[day_of[t]] >= max_per_day:
                continue
            # zone / entry / sl
            side = e["side"]
            if req_fvg:
                zlo, zhi = e["fvg_lo"], e["fvg_hi"]
            else:
                if e.get("ob") is None:
                    continue
                zlo, zhi = e["ob"]
            if entry_lvl == "prox":
                entry = zhi if side == "long" else zlo
            elif entry_lvl == "mid":
                entry = 0.5 * (zlo + zhi)
            elif entry_lvl == "distal":
                entry = zlo if side == "long" else zhi
            else:  # ob_prox
                if e.get("ob") is None:
                    continue
                oblo, obhi = e["ob"]
                entry = obhi if side == "long" else oblo
            # stop
            if side == "long":
                cand = []
                if sl_basis in ("fvg", "min") and e.get("fvg"):
                    cand.append(e["fvg_lo"] - buf)
                if sl_basis in ("origin", "min") and np.isfinite(e["origin_lo"]):
                    cand.append(e["origin_lo"] - buf)
                if sl_basis == "ob" and e.get("ob"):
                    cand.append(e["ob"][0] - buf)
                if not cand:
                    cand.append(entry - 1.0 * atr[t])
                sl = min(cand)
            else:
                cand = []
                if sl_basis in ("fvg", "min") and e.get("fvg"):
                    cand.append(e["fvg_hi"] + buf)
                if sl_basis in ("origin", "min") and np.isfinite(e["origin_hi"]):
                    cand.append(e["origin_hi"] + buf)
                if sl_basis == "ob" and e.get("ob"):
                    cand.append(e["ob"][1] + buf)
                if not cand:
                    cand.append(entry + 1.0 * atr[t])
                sl = max(cand)
            risk = (entry - sl) if side == "long" else (sl - entry)
            if risk <= 0:
                continue
            if min_risk_atr and risk < min_risk_atr * atr[t]:
                continue
            if max_risk_atr and risk > max_risk_atr * atr[t]:
                continue
            # target distance (points) measured from the entry LIMIT
            if tp_mode == "fixed":
                tp_dist = tpR * risk
            elif tp_mode == "mm":
                tp_dist = abs(e["break_close"] - (e["origin_lo"] if side == "long"
                                                  else e["origin_hi"]))
            else:  # swing draw (next opposing liquidity)
                st = e.get("swing_target")
                if st is None:
                    continue
                tp_dist = (st - entry) if side == "long" else (entry - st)
                if tp_dist <= 0:
                    continue
            pending = dict(e, side=side, entry=entry, sl=sl, R0=risk,
                           tp_dist=tp_dist, arm=t, expire=t + max_wait,
                           day=day_of[t], trail_on=trail_atr > 0, extreme=entry)
            break

        # ---------- manage open position
        if pos is not None:
            side = pos["side"]
            if side == "long":
                if l[t] <= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif h[t] >= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
                if px is None and pos.get("trail_on"):
                    if h[t] - pos["entry"] >= trail_trigger_R * pos["risk"]:
                        pos["extreme"] = max(pos["extreme"], h[t])
                        new_sl = pos["extreme"] - trail_atr * atr[t]
                        if new_sl > pos["sl"]:
                            pos["sl"] = new_sl
            else:
                if h[t] >= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif l[t] <= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
                if px is None and pos.get("trail_on"):
                    if pos["entry"] - l[t] >= trail_trigger_R * pos["risk"]:
                        pos["extreme"] = min(pos["extreme"], l[t])
                        new_sl = pos["extreme"] + trail_atr * atr[t]
                        if new_sl < pos["sl"]:
                            pos["sl"] = new_sl
            if px is not None:
                gross = (px - pos["entry"]) if side == "long" else (pos["entry"] - px)
                R = (gross - cost) / pos["risk"]
                trades.append(dict(R=R, side=side, why=why, date=str(pos["day"]),
                                   d=pos["d"], label=pos["label"],
                                   entry=pos["entry"], exit=px, risk=pos["risk"],
                                   close_break=pos.get("close_break"), fb=pos.get("fb", -1)))
                pos = None
            elif flat_at[t]:
                px = c[t]
                gross = (px - pos["entry"]) if side == "long" else (pos["entry"] - px)
                R = (gross - cost) / pos["risk"]
                trades.append(dict(R=R, side=side, why="eod", date=str(pos["day"]),
                                   d=pos["d"], label=pos["label"],
                                   entry=pos["entry"], exit=px, risk=pos["risk"],
                                   close_break=pos.get("close_break"), fb=pos.get("fb", -1)))
                pos = None

        # ---------- try to fill pending (only bars strictly after arm, during entry window)
        if pending is not None and pos is None:
            if t > pending["arm"] and t <= pending["expire"] and entry_ok[t]:
                side = pending["side"]
                E = pending["entry"]
                sl = pending["sl"]
                R0 = pending["R0"]
                px = None
                if side == "long":
                    if o[t] <= E:
                        px = o[t]
                    elif l[t] <= E:
                        px = E
                else:
                    if o[t] >= E:
                        px = o[t]
                    elif h[t] >= E:
                        px = E
                if px is not None:
                    # a limit that gaps clean through the stop is not a valid
                    # fill (the setup was invalidated) -> drop it
                    if (side == "long" and px <= sl) or (side == "short" and px >= sl):
                        pending = None
                    else:
                        pos = dict(pending)
                        pos["entry"] = px
                        pos["risk"] = R0
                        td = pending["tp_dist"]
                        pos["tp"] = px + td if side == "long" else px - td
                        pos["extreme"] = px
                        pos["fb"] = t
                        used_day[day_of[t]] += 1
                        pending = None
                        # same-bar exit check (conservative, stop first)
                        if side == "long":
                            if l[t] <= pos["sl"]:
                                ex, why = pos["sl"], "stop"
                            elif h[t] >= pos["tp"]:
                                ex, why = pos["tp"], "target"
                            else:
                                ex, why = None, None
                        else:
                            if h[t] >= pos["sl"]:
                                ex, why = pos["sl"], "stop"
                            elif l[t] <= pos["tp"]:
                                ex, why = pos["tp"], "target"
                            else:
                                ex, why = None, None
                        if ex is not None:
                            gross = (ex - pos["entry"]) if side == "long" else (pos["entry"] - ex)
                            R = (gross - cost) / R0
                            trades.append(dict(R=R, side=side, why=why, date=str(day_of[t]),
                                               d=pos["d"], label=pos["label"], entry=pos["entry"],
                                               exit=ex, risk=R0,
                                               close_break=pos.get("close_break"), fb=pos.get("fb", -1)))
                            pos = None
            if pending is not None and t > pending["expire"]:
                pending = None

        # ---------- jump to next bar with a relevant event (speed)
        t += 1
        if pos is None and pending is None:
            nxt = next_relevant(t)
            if nxt is not None and nxt > t:
                t = nxt

    return trades


# ----------------------------------------------------------------- metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades], float)
    wins = R[R > 0]
    losses = R[R <= 0]
    denom = -losses.sum()
    pf = (wins.sum() / denom) if denom > 0 else 99.0
    sd = R.std(ddof=1) if len(R) > 2 else 0.0
    t = float(R.mean() / (sd / np.sqrt(len(R)))) if sd > 0 else 0.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2),
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(t, 2))


def prop_eval(trades, sessions, risk_pct, target=3000.0, trail=2000.0, daily=1000.0):
    budget = (risk_pct / 100.0) * 50000.0
    idx = {d: i for i, d in enumerate(sessions)}
    pnl = np.zeros(len(sessions))
    for t in trades:
        i = idx.get(t["date"])
        if i is not None:
            pnl[i] += t["R"] * budget
    npass = ndd = ndaily = 0
    days_pass = []
    for s in range(len(sessions)):
        bal = peak = 50000.0
        passed = failed = False
        k = s
        while k < len(sessions):
            day = pnl[k]
            if day <= -daily:
                ndaily += 1
                failed = True
                break
            bal += day
            if bal - 50000.0 >= target:
                passed = True
                break
            if bal > peak:
                peak = bal
            if peak - bal >= trail:
                ndd += 1
                failed = True
                break
            k += 1
        if passed:
            npass += 1
            days_pass.append(k - s + 1)
    nstart = len(sessions)
    return dict(risk_pct=risk_pct, n_starts=nstart,
                pass_rate=round(100.0 * npass / nstart, 1) if nstart else 0.0,
                fail_dd=round(100.0 * ndd / nstart, 1) if nstart else 0.0,
                fail_daily=round(100.0 * ndaily / nstart, 1) if nstart else 0.0,
                timeout=round(100.0 * (nstart - npass - ndd - ndaily) / nstart, 1) if nstart else 0.0,
                med_days=int(np.median(days_pass)) if days_pass else None)


def sessions_of(f):
    seen = []
    prev = None
    for i in range(f.n):
        if f.is_rth[i]:
            d = str(f.date[i])
            if d != prev:
                seen.append(d)
                prev = d
    return seen


def tstat(R):
    R = np.asarray(R, float)
    if len(R) < 3:
        return 0.0
    sd = R.std(ddof=1)
    return float(R.mean() / (sd / np.sqrt(len(R)))) if sd > 0 else 0.0


# ----------------------------------------------------------------- run
DEFAULT = dict(
    tf="15m", L=8, require_fvg=True, require_disp=0.0,
    entry_lvl="prox", sl_basis="fvg", tpR=2.0, tp_mode="fixed",
    max_wait=40, min_risk_atr=0.15, max_risk_atr=100.0,
    session="rth", sl_buf=1.0, cost_points=1.0, max_per_day=99,
    label_filter="all",    # all | BOS | CHoCH
    break_type="close",    # close | wick | both
    trail_atr=0.0, trail_trigger_R=1.0,
    ctx="none", ema_span=50, min_gap_atr=0.0,
    use_control=False, ctrl_body=1.0,
)

_FEAT = {}


def feat(path, tf):
    key = (path, tf)
    if key not in _FEAT:
        _FEAT[key] = Feat(path, tf)
    return _FEAT[key]


def get_events(f, cfg):
    if cfg.get("use_control"):
        evs = f.control_events(cfg.get("ctrl_body", 1.0))
    else:
        evs = f.events(cfg["L"])
    lf = cfg["label_filter"]
    bt = cfg["break_type"]
    disp = cfg["require_disp"]
    ming = cfg["min_gap_atr"]
    ctx = cfg.get("ctx", "none")
    ema = f.ema(cfg["ema_span"]) if ctx != "none" else None
    out = []
    for e in evs:
        if (not cfg.get("use_control")) and lf != "all" and e["label"] != lf:
            continue
        if bt == "close" and not e["close_break"]:
            continue
        if bt == "wick" and e["close_break"]:
            continue
        if disp and e["body_atr"] < disp:
            continue
        if ming and (not e.get("fvg")) :
            continue
        if ming and e.get("fvg_gap_atr", 0.0) < ming:
            continue
        if ctx != "none" and ema is not None:
            d = e["d"]
            up = f.c[d] > ema[d]
            if ctx == "ema_with":
                if (e["side"] == "long") != up:
                    continue
            elif ctx == "ema_counter":
                if (e["side"] == "long") == up:
                    continue
        out.append(e)
    return out


def run(path, cfg):
    f = feat(path, cfg["tf"])
    evs = get_events(f, cfg)
    tr = simulate(f, evs, cfg)
    sess = sessions_of(f)
    m = metrics(tr, len(sess))
    m["t"] = round(tstat([t["R"] for t in tr]), 2)
    return m, tr, sess


def pair(cfg, with_prop=False):
    out = {}
    for tag, path in FILES.items():
        m, tr, sess = run(path, cfg)
        m["_trades"] = tr
        m["_sess"] = sess
        if with_prop:
            m["prop"] = {str(rf): prop_eval(tr, sess, rf) for rf in (0.25, 0.5, 0.75)}
        out[tag] = m
    return out


def fmt(m):
    return (f"n={m['n']:>4} tpd={m['tpd']:.2f} win={m['win']:>5.1f}% "
            f"avgR={m['avgR']:>7.4f} PF={m['PF']:>5.2f} Rm={m['Rm']:>6.2f} t={m['t']:>5.2f}")


def grid(rows, title):
    print(f"\n=== {title} ===")
    res = []
    for name, over in rows:
        cfg = dict(DEFAULT)
        cfg.update(over)
        r = pair(cfg)
        mi, mo = r["in"], r["oos"]
        both = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0) else "      "
        print(f"{name:>30} | {fmt(mi)} | {fmt(mo)} {both}")
        res.append((name, cfg, r))
    return res


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="probe")
    args = ap.parse_args()

    if args.mode == "probe":
        # sanity: one base config
        for tf in ("5m", "15m"):
            for L in (5, 8, 12):
                for disp in (0.0, 0.5, 1.0):
                    cfg = dict(DEFAULT, tf=tf, L=L, require_disp=disp)
                    r = pair(cfg)
                    mi, mo = r["in"], r["oos"]
                    both = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0) else ""
                    print(f"{tf} L{L} disp{disp} | {fmt(mi)} | {fmt(mo)} {both}")
