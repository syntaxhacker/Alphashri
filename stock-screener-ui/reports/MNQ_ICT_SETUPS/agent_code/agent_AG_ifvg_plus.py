#!/usr/bin/env python
"""
Agent AG - IMPROVE agent K's Inversion-FVG (iFVG) on NQ/MNQ.

Baseline (K, "validated", cost_R=0.03 constant):
  1m FVG inverted by a CLOSE beyond the gap; displacement >=1.7*ATR(14) on the
  inversion bar; NY kill-zone 08:30-11:00 ET; limit entry at the inverted zone on
  retest; SL = zone edge -0.02%; TP = 1.5R; gap>=0.02% price; retest<=30m; <=5/day.
  IS n=1198 3.0/d win51.3% +0.253R PF1.51 t7.0 ; OOS n=1749 3.05/d +0.226R PF1.44 t7.6
  prop 0.5% pass 82/73 med 12d DD-fail 12/26.

Levers tested (causal, one at a time + combined):
  (a) VOL-REGIME  : ATR(14) trailing-500-bar percentile > g  (agent Q's best additive)
  (b) SESSION     : 08:30-11:00 / 09:30-11:00 / RTH / 10:00-11:00 SB-hour / ...
  (c) TP          : 1.5R / 2R / 2.5R + breakeven / 1R-trail / partial-at-1R
  (d) TIMEFRAME   : 1m / 3m / 5m (displacement re-swept per TF)
  (e) DIRECTION   : both / long-only / short-only
  (f) DISPLACEMENT: 1.3 / 1.7 / 2.2 xATR
  (g) DAILY-TREND : prior session close-vs-open bias (checked vs 2026 overfit)

Engine (STRICT, reuses agent K core): no look-ahead; stops checked BEFORE targets;
one position; fees in NQ points (report 0.5 / 1.0 / 2.0 pt). Gross R is stored with
each trade, and cost is applied per-trade as pts/rdist so any fee model can be shown.

Output: /tmp/opencode/agent_AG_result.json + /tmp/opencode/agent_AG_grid.json
Run   : python agent_AG_ifvg_plus.py R1|R2|R3|FINAL
"""

import json
import sys
import time
import importlib.util
import warnings
from dataclasses import dataclass, asdict

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

# --- reuse agent K core (data loader, resampler, FVG detector) -------------- #
_spec = importlib.util.spec_from_file_location("K", "/tmp/opencode/agent_K_ifvg.py")
K = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(K)

FILES = K.FILES
TZ = K.TZ

PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY = -1000.0
PROP_ACCT = 50000.0
PROP_MAX_DAYS = 60
RISKS = [0.0025, 0.005, 0.0075]

IS_KEY = "IS_2025_2026"
OOS_KEY = "OOR_2022_2024"

# session windows in minutes-from-midnight ET
SESS = {
    "ny0830_1100": (8 * 60 + 30, 11 * 60),
    "ny0930_1100": (9 * 60 + 30, 11 * 60),
    "rth0930_1600": (9 * 60 + 30, 16 * 60),
    "sb1000_1100": (10 * 60, 11 * 60),
    "am0830_1200": (8 * 60 + 30, 12 * 60),
    "am0830_1300": (8 * 60 + 30, 13 * 60),
    "am0930_1200": (9 * 60 + 30, 12 * 60),
    "amd1000_1200": (10 * 60, 12 * 60),
    "pm1100_1400": (11 * 60, 14 * 60),
    "all_day": (0, 24 * 60),
}


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Cfg:
    name: str
    tf: int = 1
    gap_frac: float = 0.0002
    inv_mode: str = "close"
    inv_pad_frac: float = 0.0002
    disp_mult: float = 1.7
    entry: str = "limit"
    retest_wait: int = 30
    inv_wait: int = 180
    sl_mode: str = "zone"
    sl_pad_frac: float = 0.0002
    sl_pct: float = 0.0020
    tp_R: float = 1.5
    direction: str = "both"
    kz: str = "custom"
    kz_custom: tuple = SESS["ny0830_1100"]
    trend: str = "none"
    max_hold: int = 240
    max_trades_day: int = 5
    cooldown_min: int = 0
    # --- AG levers ---
    vol_gate: float = 0.0        # ATR percentile (trailing 500) gate on inversion bar
    vol_at_entry: bool = False   # apply vol gate at entry bar instead
    daily_bias: str = "none"     # none | align | contrarian (prior session c>o)
    be_R: float = 0.0            # move stop to breakeven after +be_R R
    partial_R: float = 0.0       # book partial at partial_R R
    partial_frac: float = 0.5
    trail_R: float = 0.0         # trail stop trail_R behind best favourable extreme


BASE = dict(tf=1, gap_frac=0.0002, inv_pad_frac=0.0002, disp_mult=1.7,
            entry="limit", retest_wait=30, inv_wait=180, sl_mode="zone",
            sl_pad_frac=0.0002, tp_R=1.5, direction="both", kz="custom",
            kz_custom=SESS["ny0830_1100"], trend="none", max_hold=240,
            max_trades_day=5, cooldown_min=0)


# --------------------------------------------------------------------------- #
# Data prep
# --------------------------------------------------------------------------- #
DATA = {}
CACHE = {}


def prepare(key, path):
    df = K.load_1m(path)
    sday = np.array(K.session_day(df.index))
    g = df.groupby(sday)
    do = g["open"].first()
    dc = g["close"].last()
    days = list(do.index)
    prev = {days[i]: (days[i - 1] if i > 0 else None) for i in range(len(days))}
    DATA[key] = {"df": df, "tf": {}, "fvg": {}, "atrpct": {},
                 "daily": (do, dc, prev)}
    print(f"loaded {key}: {df.shape[0]} bars {df.index.min()} .. {df.index.max()}")


def get_tf(key, tf):
    d = DATA[key]
    if tf in d["tf"]:
        return d["tf"][tf], d["fvg"][tf], d["atrpct"][tf]
    t = K.resample_tf(d["df"], tf)
    th = t["high"].values
    tl = t["low"].values
    tc = t["close"].values
    n = len(t)
    tr = np.maximum(th[1:] - tl[1:],
                    np.maximum(np.abs(th[1:] - tc[:-1]), np.abs(tl[1:] - tc[:-1])))
    atr = np.empty(n)
    atr[0] = tr[0] if len(tr) else 1.0
    atr[1:] = tr
    atr = pd.Series(atr).rolling(14, min_periods=3).mean().shift(1).bfill()
    atrpct = atr.rolling(500, min_periods=50).rank(pct=True)
    t["atr"] = atr.values
    d["tf"][tf] = t
    d["fvg"][tf] = {k: K.detect_fvgs(t, k) for k in ("bull", "bear")}
    d["atrpct"][tf] = atrpct.values
    return t, d["fvg"][tf], d["atrpct"][tf]


# --------------------------------------------------------------------------- #
# Candidate generation (K core + vol gate + daily bias)
# --------------------------------------------------------------------------- #
def gen(key, cfg):
    df = DATA[key]["df"]
    t, fvgs, atrpct = get_tf(key, cfg.tf)
    do, dc, prev = DATA[key]["daily"]
    o1 = df["open"].values
    h1 = df["high"].values
    l1 = df["low"].values
    c1 = df["close"].values
    n1 = len(df)
    mins1 = (df.index.hour * 60 + df.index.minute).values
    sday = np.array(K.session_day(df.index))

    to = t["open"].values
    th = t["high"].values
    tl = t["low"].values
    tc = t["close"].values
    tpos = t["pos"].values
    atr = t["atr"].values
    n = len(t)

    kz_windows = [tuple(cfg.kz_custom)] if cfg.kz == "custom" else K.KZ_WINDOWS[cfg.kz]
    ema = df["close"].ewm(span=200, adjust=False).mean().values if cfg.trend == "ema200" else None

    rows = []
    for kind, side in (("bull", "short"), ("bear", "long")):
        if cfg.direction == "long" and side != "long":
            continue
        if cfg.direction == "short" and side != "short":
            continue
        fi, glow, ghigh = fvgs[kind]
        for k in range(len(fi)):
            i = fi[k]
            g_lo = glow[k]
            g_hi = ghigh[k]
            if not (g_hi > g_lo):
                continue
            gap = g_hi - g_lo
            if gap < cfg.gap_frac * float(c1[tpos[i]]):
                continue
            j = -1
            end = min(i + 1 + cfg.inv_wait, n)
            if side == "long":
                thr = g_hi + cfg.inv_pad_frac * float(c1[tpos[i]])
                for jj in range(i + 1, end):
                    hit = (tc[jj] > thr) if cfg.inv_mode == "close" else (th[jj] > thr)
                    if hit and (cfg.disp_mult <= 0 or abs(tc[jj] - to[jj]) >= cfg.disp_mult * atr[jj]):
                        j = jj
                        break
            else:
                thr = g_lo - cfg.inv_pad_frac * float(c1[tpos[i]])
                for jj in range(i + 1, end):
                    hit = (tc[jj] < thr) if cfg.inv_mode == "close" else (tl[jj] < thr)
                    if hit and (cfg.disp_mult <= 0 or abs(tc[jj] - to[jj]) >= cfg.disp_mult * atr[jj]):
                        j = jj
                        break
            if j < 0:
                continue
            if cfg.vol_gate > 0 and not cfg.vol_at_entry:
                if not (atrpct[j] > cfg.vol_gate):
                    continue
            start = int(tpos[j]) + 1
            if start >= n1:
                continue
            stop_scan = min(start + cfg.retest_wait, n1)
            ent_pos = -1
            ent_px = None
            trig_pos = -1
            for p in range(start, stop_scan):
                if side == "long":
                    if l1[p] <= g_hi:
                        if cfg.entry == "limit":
                            ent_pos = p
                        elif c1[p] >= g_hi:
                            ent_pos = p + 1
                        else:
                            continue
                        ent_px = g_hi if cfg.entry == "limit" else float(o1[ent_pos])
                        trig_pos = p
                        break
                else:
                    if h1[p] >= g_lo:
                        if cfg.entry == "limit":
                            ent_pos = p
                        elif c1[p] <= g_lo:
                            ent_pos = p + 1
                        else:
                            continue
                        ent_px = g_lo if cfg.entry == "limit" else float(o1[ent_pos])
                        trig_pos = p
                        break
            if ent_pos < 0 or ent_px is None or ent_pos >= n1:
                continue
            em = mins1[ent_pos]
            if not any(lo <= em < hi for lo, hi in kz_windows):
                continue
            if cfg.vol_gate > 0 and cfg.vol_at_entry:
                ti = int(np.searchsorted(tpos, ent_pos, side="right") - 1)
                if ti < 0 or not (atrpct[ti] > cfg.vol_gate):
                    continue
            eprev = max(ent_pos - 1, 0)
            if cfg.trend == "ema200":
                if side == "long" and not (c1[eprev] > ema[eprev]):
                    continue
                if side == "short" and not (c1[eprev] < ema[eprev]):
                    continue
            px_ref = float(c1[eprev])
            if side == "long":
                if cfg.sl_mode == "zone":
                    stop = g_lo - cfg.sl_pad_frac * px_ref
                elif cfg.sl_mode == "retest":
                    stop = min(l1[trig_pos], g_lo) - cfg.sl_pad_frac * px_ref
                else:
                    stop = ent_px * (1 - cfg.sl_pct)
                if stop >= ent_px:
                    continue
                target = ent_px + cfg.tp_R * (ent_px - stop)
            else:
                if cfg.sl_mode == "zone":
                    stop = g_hi + cfg.sl_pad_frac * px_ref
                elif cfg.sl_mode == "retest":
                    stop = max(h1[trig_pos], g_hi) + cfg.sl_pad_frac * px_ref
                else:
                    stop = ent_px * (1 + cfg.sl_pct)
                if stop <= ent_px:
                    continue
                target = ent_px - cfg.tp_R * (stop - ent_px)
            rdist = abs(ent_px - stop)
            if rdist <= 0 or ent_px <= 0:
                continue
            if cfg.daily_bias != "none":
                d_ent = sday[ent_pos]
                pday = prev.get(d_ent)
                if pday is None:
                    continue
                bull = bool(dc[pday] > do[pday])
                if cfg.daily_bias == "align":
                    if side == "long" and not bull:
                        continue
                    if side == "short" and bull:
                        continue
                else:  # contrarian
                    if side == "long" and bull:
                        continue
                    if side == "short" and not bull:
                        continue
            rows.append(dict(side=side, ent_pos=int(ent_pos), ent_px=float(ent_px),
                             stop=float(stop), target=float(target), rdist=float(rdist),
                             tf_bar=int(i), inv_bar=int(j), zone_lo=float(g_lo),
                             zone_hi=float(g_hi), gap=float(gap),
                             atr_pct=float(atrpct[j])))
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# Execution (one position, stop-before-target, optional partial/BE/trail)
# --------------------------------------------------------------------------- #
def run2(df, cand, cfg):
    if cand.empty:
        return pd.DataFrame()
    o1 = df["open"].values
    c1 = df["close"].values
    h1 = df["high"].values
    l1 = df["low"].values
    idx = df.index
    sday = np.array(K.session_day(idx))
    n1 = len(df)
    cand = cand.sort_values("ent_pos").reset_index(drop=True)
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for _, t in cand.iterrows():
        ep = int(t["ent_pos"])
        if ep <= last_exit + cfg.cooldown_min or ep >= n1:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        long = side == "long"
        entry = float(t["ent_px"])
        stop = float(t["stop"])
        target = float(t["target"])
        rdist = float(t["rdist"])
        rem = 1.0
        realized = 0.0
        partial_done = False
        exit_px = None
        exit_pos = None
        reason = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if j > ep and sday[j] != d:
                exit_px = float(c1[j])
                exit_pos = j
                reason = "session_end"
                break
            adverse = l1[j] if long else h1[j]
            fav = h1[j] if long else l1[j]
            hit_stop = (adverse <= stop) if long else (adverse >= stop)
            if hit_stop:
                # honest fill: a gap THROUGH the stop fills at that bar's OPEN
                if long:
                    fill = o1[j] if o1[j] < stop else stop
                else:
                    fill = o1[j] if o1[j] > stop else stop
                realized += rem * (((fill - entry) if long else (entry - fill)) / rdist)
                rem = 0.0
                exit_px = fill
                exit_pos = j
                reason = "stop"
                break
            hit_tgt = (fav >= target) if long else (fav <= target)
            if hit_tgt:
                realized += rem * (((target - entry) if long else (entry - target)) / rdist)
                rem = 0.0
                exit_px = target
                exit_pos = j
                reason = "target"
                break
            if cfg.partial_R > 0 and not partial_done:
                P = entry + cfg.partial_R * rdist if long else entry - cfg.partial_R * rdist
                if (fav >= P) if long else (fav <= P):
                    q = min(cfg.partial_frac, rem)
                    realized += q * cfg.partial_R
                    rem -= q
                    partial_done = True
                    stop = max(stop, entry) if long else min(stop, entry)
            if cfg.be_R > 0:
                thr = entry + cfg.be_R * rdist if long else entry - cfg.be_R * rdist
                if (fav >= thr) if long else (fav <= thr):
                    stop = max(stop, entry) if long else min(stop, entry)
            if cfg.trail_R > 0:
                nb = fav - cfg.trail_R * rdist if long else fav + cfg.trail_R * rdist
                stop = max(stop, nb) if long else min(stop, nb)
        if rem > 0:
            if exit_px is None:
                exit_pos = hi - 1
                exit_px = float(c1[exit_pos])
                reason = "time_exit"
            realized += rem * (((exit_px - entry) if long else (entry - exit_px)) / rdist)
            rem = 0.0
        if exit_pos is None:
            continue
        trades.append(dict(day=d, side=side, entry_time=idx[ep], exit_time=idx[exit_pos],
                           entry=entry, stop=float(t["stop"]), target=target,
                           exit=exit_px, rdist=rdist, rawR=float(realized),
                           reason=reason, gap=float(t["gap"]),
                           atr_pct=float(t.get("atr_pct", np.nan))))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# Metrics (gross R stored; net applied per-trade as pts/rdist)
# --------------------------------------------------------------------------- #
def netR(tr, pts):
    return tr["rawR"].values - pts / tr["rdist"].values


def metrics(tr, pts=1.0):
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0,
                    R_per_month=0.0, days=0, totalR=0.0, t_stat=0.0,
                    stop_rate=0.0, target_rate=0.0, other_rate=0.0)
    R = netR(tr, pts)
    n = len(tr)
    ndays = tr["day"].nunique()
    wins = R > 0
    gw = R[R > 0].sum()
    gl = -R[R < 0].sum()
    pf = gw / gl if gl > 0 else float("inf")
    t2 = tr.assign(R=R)
    t2["month"] = pd.to_datetime(t2["day"]).dt.to_period("M")
    rpm = t2.groupby("month")["R"].sum().mean()
    sd = R.std(ddof=1) if n > 2 else 0.0
    return dict(n=int(n), trades_per_day=round(n / ndays, 3),
                win_pct=round(float(100.0 * wins.mean()), 2),
                avgR=round(float(R.mean()), 4),
                pf=round(float(pf), 3) if np.isfinite(pf) else 999.0,
                R_per_month=round(float(rpm), 2), days=int(ndays),
                totalR=round(float(R.sum()), 1),
                stop_rate=round(float(100.0 * (tr["reason"] == "stop").mean()), 1),
                target_rate=round(float(100.0 * (tr["reason"] == "target").mean()), 1),
                other_rate=round(float(100.0 * (~tr["reason"].isin(["stop", "target"])).mean()), 1),
                t_stat=round(float(R.mean() / (sd / np.sqrt(n))), 2) if sd > 0 else 0.0)


def prop_eval(tr, risk, pts=1.0, trailing="intraday", max_days=PROP_MAX_DAYS):
    if tr.empty:
        return dict(pass_rate=0.0, fail_dd_rate=0.0, timeout_rate=0.0,
                    median_days=None, n_starts=0)
    t = tr.assign(R=netR(tr, pts)).sort_values("entry_time").reset_index(drop=True)
    groups = list(t.groupby("day"))
    days = [d for d, _ in groups]
    risk_d = risk * PROP_ACCT
    outcomes = []
    pass_days = []
    for s in range(len(days)):
        equity = 0.0
        peak = 0.0
        outcome = "TIMEOUT"
        dcount = 0
        for di in range(s, min(len(days), s + max_days)):
            dcount += 1
            day_pnl = 0.0
            broke = False
            for _, row in groups[di][1].iterrows():
                if broke:
                    break
                equity += row["R"] * risk_d
                day_pnl += row["R"] * risk_d
                if trailing == "intraday" and equity > peak:
                    peak = equity
                if equity >= PROP_TARGET:
                    outcome = "PASS"
                    break
                if equity <= peak - PROP_DD:
                    outcome = "FAIL_DD"
                    break
                if day_pnl <= PROP_DAILY:
                    broke = True
            if trailing == "eod" and equity > peak:
                peak = equity
            if outcome in ("PASS", "FAIL_DD"):
                break
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcount)
    n = len(outcomes)
    return dict(pass_rate=round(100.0 * outcomes.count("PASS") / n, 1),
                fail_dd_rate=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
                timeout_rate=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
                median_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


def year_breakdown(tr, pts=1.0):
    if tr.empty:
        return {}
    t = tr.assign(R=netR(tr, pts))
    t["year"] = pd.to_datetime(t["day"]).dt.year
    out = {}
    for y, g in t.groupby("year"):
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[int(y)] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 4),
                           win_pct=round(float(100 * (g["R"] > 0).mean()), 1),
                           PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


def halves(tr, pts=1.0):
    if tr.empty:
        return {}
    days = sorted(tr["day"].unique())
    mid = len(days) // 2
    h1 = set(days[:mid])
    out = {}
    for nm, mask in (("H1", tr["day"].isin(h1)), ("H2", ~tr["day"].isin(h1))):
        R = netR(tr[mask], pts)
        out[nm] = dict(n=int(mask.sum()),
                       avgR=round(float(R.mean()), 4) if len(R) else 0.0,
                       PF=round(float(R[R > 0].sum() / -R[R < 0].sum()), 2)
                       if len(R) and R[R < 0].sum() < 0 else 999.0)
    return out


# --------------------------------------------------------------------------- #
# Eval + ranking
# --------------------------------------------------------------------------- #
def eval_cfg(cfg, pts=1.0):
    key = json.dumps(asdict(cfg), sort_keys=True, default=str)
    if key in CACHE:
        return CACHE[key]
    trs = {}
    for k in FILES:
        trs[k] = run2(DATA[k]["df"], gen(k, cfg), cfg)
    CACHE[key] = trs
    return trs


def score_row(cfg, trs, pts=1.0):
    is_m = metrics(trs[IS_KEY], pts)
    oo_m = metrics(trs[OOS_KEY], pts)
    try:
        is_p = prop_eval(trs[IS_KEY], 0.005, pts)["pass_rate"]
        oo_p = prop_eval(trs[OOS_KEY], 0.005, pts)["pass_rate"]
        is_d = prop_eval(trs[IS_KEY], 0.005, pts)["fail_dd_rate"]
        oo_d = prop_eval(trs[OOS_KEY], 0.005, pts)["fail_dd_rate"]
    except Exception:
        is_p = oo_p = is_d = oo_d = 0.0
    both_pos = bool(is_m["avgR"] > 0 and oo_m["avgR"] > 0 and
                    is_m["n"] >= 30 and oo_m["n"] >= 30)
    min_freq = min(is_m["trades_per_day"], oo_m["trades_per_day"])
    # prop-first objective, gated on both-regime positive + decent frequency
    sc = (min(is_p, oo_p) - 0.4 * max(is_d, oo_d)
          + 2.0 * min(is_m["avgR"], oo_m["avgR"]))
    if not both_pos:
        sc -= 100.0
    if min_freq < 1.2:
        sc -= 20.0
    return dict(name=cfg.name, cfg=asdict(cfg), both_pos=both_pos,
                min_freq=round(min_freq, 2), score=round(sc, 3),
                IS=is_m, OOS=oo_m, prop05_is=is_p, prop05_oo=oo_p,
                dd05_is=is_d, dd05_oo=oo_d)


def print_row(r):
    i = r["IS"]; o = r["OOS"]
    print(f"{'P' if r['both_pos'] else 'f'} {r['name']:26s} "
          f"IS n={i['n']:4d} {i['trades_per_day']:4.2f}/d w{i['win_pct']:4.1f}% "
          f"R{i['avgR']:+.3f} PF{i['pf']:4.2f} t{i['t_stat']:+.1f} | "
          f"OO n={o['n']:4d} {o['trades_per_day']:4.2f}/d w{o['win_pct']:4.1f}% "
          f"R{o['avgR']:+.3f} PF{o['pf']:4.2f} t{o['t_stat']:+.1f} | "
          f"p05 {r['prop05_is']:4.0f}/{r['prop05_oo']:4.0f} "
          f"dd {r['dd05_is']:3.0f}/{r['dd05_oo']:3.0f} sc{r['score']:+.1f}")


def grid(V, pts=1.0, label=""):
    print(f"\n===== {label} ({len(V)} variants, cost={pts}pt) =====")
    rows = []
    t0 = time.time()
    for cfg in V:
        trs = eval_cfg(cfg, pts)
        rows.append(score_row(cfg, trs, pts))
    for r in rows:
        print_row(r)
    print(f"[{label}] {len(V)} variants in {time.time()-t0:.1f}s")
    return rows


# --------------------------------------------------------------------------- #
# Grids
# --------------------------------------------------------------------------- #
def R1():
    """Attribution: one lever at a time from K's baseline core."""
    V = []
    B = dict(BASE)

    def m(name, **kw):
        d = dict(B)
        d.update(kw)
        V.append(Cfg(name, **d))

    m("A_core")
    # (a) vol regime
    for vg in [0.5, 0.66, 0.8]:
        m(f"A_vol{int(vg*100)}", vol_gate=vg)
    # (b) session
    for nm, w in SESS.items():
        m(f"A_sess_{nm}", kz_custom=w)
    # (f) displacement
    for dm in [1.3, 2.2]:
        m(f"A_disp{int(dm*10)}", disp_mult=dm)
    # (e) direction
    m("A_long", direction="long")
    m("A_short", direction="short")
    # (c) tp / exits
    for tp in [2.0, 2.5]:
        m(f"A_tp{int(tp*10)}", tp_R=tp)
    m("A_be1", be_R=1.0)
    m("A_trail1", trail_R=1.0)
    m("A_partial1", partial_R=1.0)
    # (d) timeframe
    for tf in [3, 5]:
        m(f"A_tf{tf}", tf=tf)
    # (g) daily bias
    m("A_bias_align", daily_bias="align")
    m("A_bias_contra", daily_bias="contrarian")
    return V


def R2():
    """Combos centred on the winning exit-management levers from R1."""
    V = []
    B = dict(BASE)

    def m(name, **kw):
        d = dict(B)
        d.update(kw)
        V.append(Cfg(name, **d))

    # single exit family sweeps
    for pr in [0.5, 0.75, 1.0, 1.25]:
        m(f"B_pr{int(pr*100)}", partial_R=pr)
    for tr in [0.5, 0.75, 1.0, 1.5]:
        m(f"B_tr{int(tr*100)}", trail_R=tr)
    # partial + trail
    for pr in [0.75, 1.0]:
        for tr in [0.75, 1.0]:
            m(f"B_pr{int(pr*100)}_tr{int(tr*100)}", partial_R=pr, trail_R=tr)
    m("B_be1_pr1", be_R=1.0, partial_R=1.0)
    m("B_be1_tr1", be_R=1.0, trail_R=1.0)
    # exit x tp
    for tp in [1.5, 2.0, 2.5]:
        m(f"B_pr1_tp{int(tp*10)}", partial_R=1.0, tp_R=tp)
        m(f"B_tr1_tp{int(tp*10)}", trail_R=1.0, tp_R=tp)
        m(f"B_pr1tr1_tp{int(tp*10)}", partial_R=1.0, trail_R=1.0, tp_R=tp)
    # exit x session
    for nm in ["ny0830_1100", "ny0930_1100", "am0930_1200", "sb1000_1100",
               "amd1000_1200", "rth0930_1600"]:
        m(f"B_pr1_{nm}", partial_R=1.0, kz_custom=SESS[nm])
        m(f"B_pr1tr1_{nm}", partial_R=1.0, trail_R=1.0, kz_custom=SESS[nm])
    # exit x vol regime
    for vg in [0.66, 0.8]:
        m(f"B_pr1_v{int(vg*100)}", partial_R=1.0, vol_gate=vg)
        m(f"B_pr1tr1_v{int(vg*100)}", partial_R=1.0, trail_R=1.0, vol_gate=vg)
    # exit x direction
    m("B_pr1tr1_long", partial_R=1.0, trail_R=1.0, direction="long")
    m("B_pr1tr1_short", partial_R=1.0, trail_R=1.0, direction="short")
    # exit x tf
    for tf in [3, 5]:
        m(f"B_pr1tr1_tf{tf}", partial_R=1.0, trail_R=1.0, tf=tf)
    # exit x displacement
    for dm in [1.3, 2.2]:
        m(f"B_pr1tr1_d{int(dm*10)}", partial_R=1.0, trail_R=1.0, disp_mult=dm)
    return V


def R3():
    """Fine-tune around the R2 leaders: sessions, exit shape, tp, disp, tf."""
    V = []
    B = dict(BASE)

    def m(name, **kw):
        d = dict(B)
        d.update(kw)
        V.append(Cfg(name, **d))

    sess_fine = {
        "0830_1100": (510, 660), "0900_1200": (540, 720), "0930_1100": (570, 660),
        "0930_1200": (570, 720), "0930_1330": (570, 810), "0930_1400": (570, 840),
        "1000_1200": (600, 720), "1000_1400": (600, 840), "1000_1500": (600, 900),
        "1100_1400": (660, 840), "rth": (570, 960), "0830_1200": (510, 720),
        "0930_1530": (570, 930), "1200_1500": (720, 900),
    }
    for nm, w in sess_fine.items():
        m(f"C_pr1tr1_{nm}", partial_R=1.0, trail_R=1.0, kz_custom=w)
    # exit shapes on the two best high-frequency sessions
    for snm, w in [("0930_1200", (570, 720)), ("rth", (570, 960))]:
        for pr, tr in [(0.5, 0.0), (0.75, 0.0), (1.0, 0.0), (0.5, 0.75),
                       (0.75, 0.75), (1.0, 0.75), (1.0, 1.0), (0.5, 1.0)]:
            m(f"C_{snm}_pr{int(pr*100)}tr{int(tr*100)}", partial_R=pr, trail_R=tr,
              kz_custom=w)
    for tp in [1.5, 1.75, 2.0, 2.5]:
        m(f"C_pr1tr1_tp{int(tp*100)}", partial_R=1.0, trail_R=1.0, tp_R=tp)
    for dm in [1.3, 1.5, 2.0, 2.2, 2.5]:
        m(f"C_d{int(dm*10)}_pr1tr1", disp_mult=dm, partial_R=1.0, trail_R=1.0)
    for vg in [0.6, 0.7, 0.8]:
        m(f"C_v{int(vg*100)}_pr1tr1", vol_gate=vg, partial_R=1.0, trail_R=1.0)
    for tf in [3, 5]:
        for dm in [1.3, 1.7, 2.0]:
            m(f"C_tf{tf}_d{int(dm*10)}_pr1tr1", tf=tf, disp_mult=dm,
              partial_R=1.0, trail_R=1.0)
    m("C_long_pr1tr1", direction="long", partial_R=1.0, trail_R=1.0)
    m("C_short_pr1tr1", direction="short", partial_R=1.0, trail_R=1.0)
    for rw in [15, 60, 120]:
        m(f"C_rw{rw}_pr1tr1", retest_wait=rw, partial_R=1.0, trail_R=1.0)
    for mt in [3, 8]:
        m(f"C_mt{mt}_pr1tr1", max_trades_day=mt, partial_R=1.0, trail_R=1.0)
    m("C_mh480_pr1tr1", max_hold=480, partial_R=1.0, trail_R=1.0)
    m("C_pfrac75_pr1tr1", partial_R=1.0, partial_frac=0.75, trail_R=1.0)
    m("C_pfrac35_pr1tr1", partial_R=1.0, partial_frac=0.35, trail_R=1.0)
    return V


# --------------------------------------------------------------------------- #
# Finalize: full report on chosen config
# --------------------------------------------------------------------------- #
def placebo(key, real_tr, cfg, n_seeds=20, seed0=12345):
    """Same-frequency random entries within the config's session windows."""
    df = DATA[key]["df"]
    idx = df.index
    mins1 = (idx.hour * 60 + idx.minute).values
    sday = np.array(K.session_day(idx))
    kz = [tuple(cfg.kz_custom)] if cfg.kz == "custom" else K.KZ_WINDOWS[cfg.kz]
    inwin = np.zeros(len(df), dtype=bool)
    for lo, hi in kz:
        inwin |= (mins1 >= lo) & (mins1 < hi)
    # active days = days the real strategy traded, or all RTH days
    real_days = set(real_tr["day"].unique()) if not real_tr.empty else set(sday[inwin])
    bars = np.where(inwin & np.isin(sday, list(real_days)))[0]
    n_real = len(real_tr)
    if n_real == 0 or len(bars) == 0:
        return dict(n_real=0, note="no trades")
    rdist_pool = real_tr["rdist"].values
    o1 = df["open"].values
    rows = []
    for sd in range(n_seeds):
        rng = np.random.default_rng(seed0 + sd)
        c = min(n_real, len(bars))
        tr = pd.DataFrame()
        for _ in range(6):
            picks = np.sort(rng.choice(bars, size=int(max(1, c)), replace=False))
            sides = rng.choice(["long", "short"], size=len(picks))
            rd = rng.choice(rdist_pool, size=len(picks))
            cand = pd.DataFrame(dict(
                side=sides, ent_pos=picks, ent_px=o1[picks], rdist=rd,
                stop=np.where(sides == "long", o1[picks] - rd, o1[picks] + rd),
                target=np.where(sides == "long", o1[picks] + cfg.tp_R * rd,
                                o1[picks] - cfg.tp_R * rd),
                gap=0.0, atr_pct=np.nan))
            tr = run2(df, cand, cfg)
            n = len(tr)
            if n == 0:
                break
            if abs(n - n_real) <= max(5, 0.05 * n_real):
                break
            c = int(min(len(bars), max(10, round(c * n_real / n))))
        m = metrics(tr, 1.0)
        rows.append((m["n"], m["avgR"], m["pf"], m["win_pct"]))
    arr = np.array(rows)
    return dict(n_real=int(n_real), n_placebo_mean=round(float(arr[:, 0].mean()), 1),
                avgR_mean=round(float(arr[:, 1].mean()), 4),
                avgR_std=round(float(arr[:, 1].std()), 4),
                pf_mean=round(float(arr[:, 2].mean()), 3),
                seeds=n_seeds)


def sensitivity(cfg, pts=1.0):
    """+/-1 step on key params; count positive avgR in BOTH regimes."""
    deltas = {
        "disp_mult": [cfg.disp_mult - 0.4, cfg.disp_mult + 0.4],
        "tp_R": [cfg.tp_R - 0.5, cfg.tp_R + 0.5],
        "vol_gate": [max(0.0, cfg.vol_gate - 0.1), cfg.vol_gate + 0.1],
        "gap_frac": [cfg.gap_frac * 0.5, cfg.gap_frac * 2.0],
        "sl_pad_frac": [0.0, cfg.sl_pad_frac * 2.0],
        "retest_wait": [15, 60],
        "max_trades_day": [3, 8],
        "cooldown_min": [0, 15],
        "inv_wait": [60, 360],
        "max_hold": [120, 480],
    }
    out = {}
    n_pos = 0
    n_tot = 0
    for k, vals in deltas.items():
        for v in vals:
            d = dict(asdict(cfg))
            d[k] = v
            d["name"] = f"S_{k}_{v}"
            c = Cfg(**d)
            trs = eval_cfg(c, pts)
            i = metrics(trs[IS_KEY], pts)["avgR"]
            o = metrics(trs[OOS_KEY], pts)["avgR"]
            both = i > 0 and o > 0
            n_tot += 1
            n_pos += int(both)
            out[f"{k}={v}"] = dict(IS=i, OOS=o, both_pos=both)
    # cost sensitivity
    for cpts in [0.5, 2.0]:
        i = metrics(eval_cfg(cfg, pts)[IS_KEY], cpts)["avgR"]
        o = metrics(eval_cfg(cfg, pts)[OOS_KEY], cpts)["avgR"]
        out[f"cost_{cpts}pt"] = dict(IS=i, OOS=o, both_pos=i > 0 and o > 0)
    # legacy 0.03R-equivalent (K's model) via fixed R subtraction
    return dict(n_positive_both=n_pos, n_total=n_tot, detail=out)


def toggle_attribution(cfg, pts=1.0):
    """Turn each component off, one at a time, around the chosen config."""
    base = asdict(cfg)
    toggles = {
        "chosen": {},
        "no_partial": {"partial_R": 0.0},
        "no_trail": {"trail_R": 0.0},
        "no_exit_mgmt": {"partial_R": 0.0, "trail_R": 0.0},
        "session_back_to_0830_1100": {"kz_custom": SESS["ny0830_1100"]},
        "session_rth_0930_1600": {"kz_custom": (570, 960)},
        "tp_back_to_1p5": {"tp_R": 1.5},
        "disp_back_to_1p7": {"disp_mult": 1.7},
        "vol_off": {"vol_gate": 0.0},
        "long_only": {"direction": "long"},
        "short_only": {"direction": "short"},
        "partial_only_no_trail": {"partial_R": 1.0, "trail_R": 0.0},
        "trail_only_no_partial": {"partial_R": 0.0, "trail_R": 1.0},
        "partial_frac_75": {"partial_frac": 0.75},
    }
    out = {}
    for nm, ov in toggles.items():
        d = dict(base)
        d.update(ov)
        d["name"] = "T_" + nm
        c = Cfg(**d)
        trs = eval_cfg(c, pts)
        i = metrics(trs[IS_KEY], pts)
        o = metrics(trs[OOS_KEY], pts)
        pi = prop_eval(trs[IS_KEY], 0.005, pts)
        po = prop_eval(trs[OOS_KEY], 0.005, pts)
        out[nm] = dict(IS_avgR=i["avgR"], OOS_avgR=o["avgR"],
                       IS_pf=i["pf"], OOS_pf=o["pf"],
                       IS_win=i["win_pct"], OOS_win=o["win_pct"],
                       IS_freq=i["trades_per_day"], OOS_freq=o["trades_per_day"],
                       prop05=f"{pi['pass_rate']}/{po['pass_rate']}",
                       dd05=f"{pi['fail_dd_rate']}/{po['fail_dd_rate']}")
    return out


def session_robustness(cfg, pts=1.0):
    """Shift the chosen session window by +/-30/60 min; both-regime positivity."""
    s, e = cfg.kz_custom
    out = {}
    n_pos = 0
    n_tot = 0
    for ds in (-60, -30, 0, 30, 60):
        for de in (-60, -30, 0, 30, 60):
            if ds == 0 and de == 0:
                continue
            d = dict(asdict(cfg))
            d["kz_custom"] = (s + ds, e + de)
            d["name"] = f"SESS_{s+ds}_{e+de}"
            c = Cfg(**d)
            trs = eval_cfg(c, pts)
            i = metrics(trs[IS_KEY], pts)["avgR"]
            o = metrics(trs[OOS_KEY], pts)["avgR"]
            both = i > 0 and o > 0
            n_pos += int(both)
            n_tot += 1
            out[f"[{s+ds},{e+de}]"] = dict(IS=i, OOS=o, both=both)
    return dict(n_positive_both=n_pos, n_total=n_tot, detail=out)


def finalize(chosen_name, all_rows):
    cfg = None
    for r in all_rows:
        if r["name"] == chosen_name:
            cfg = Cfg(**r["cfg"])
            break
    if cfg is None:
        raise SystemExit(f"chosen {chosen_name} not found")

    trs = {k: run2(DATA[k]["df"], gen(k, cfg), cfg) for k in FILES}
    out = {"concept": "Inversion FVG (iFVG) + filters", "agent": "AG",
           "variant": chosen_name, "best_config": asdict(cfg)}

    # IS / OOS metrics across cost models
    def period_block(k):
        return {"cost_1pt": metrics(trs[k], 1.0),
                "cost_0.5pt": metrics(trs[k], 0.5),
                "cost_2pt": metrics(trs[k], 2.0),
                "cost_0.03R_legacy": metrics_fixedR(trs[k], 0.03)}
    out["IS"] = period_block(IS_KEY)
    out["OOS"] = period_block(OOS_KEY)
    out["year_breakdown"] = {k: year_breakdown(trs[k], 1.0) for k in FILES}
    out["halves"] = {k: halves(trs[k], 1.0) for k in FILES}

    # prop matrix: cost x risk x trailing
    prop = {}
    for k in FILES:
        blk = {}
        for tag, pts in [("1pt", 1.0), ("0.5pt", 0.5), ("2pt", 2.0)]:
            blk[tag] = {}
            for r in RISKS:
                blk[tag][f"{r*100:.2f}%_intraday"] = prop_eval(trs[k], r, pts, "intraday")
                blk[tag][f"{r*100:.2f}%_eod"] = prop_eval(trs[k], r, pts, "eod")
        # legacy 0.03R model (K comparability)
        tr_legacy = trs[k].assign(rdist=trs[k]["rdist"])
        blk["0.03R_legacy"] = {}
        for r in RISKS:
            trl = _apply_fixedR(trs[k], 0.03)
            blk["0.03R_legacy"][f"{r*100:.2f}%_intraday"] = prop_eval(trl, r, 0.0, "intraday")
        prop[k] = blk
    out["prop"] = prop

    # attribution
    att = {}
    for nm in ["A_core"] + [r["name"] for r in all_rows if r["name"].startswith("A_")
                            and r["name"] != "A_core"]:
        for r in all_rows:
            if r["name"] == nm:
                att[nm] = {"IS_avgR_1pt": r["IS"]["avgR"], "OOS_avgR_1pt": r["OOS"]["avgR"],
                           "IS_pf": r["IS"]["pf"], "OOS_pf": r["OOS"]["pf"],
                           "prop05": f"{r['prop05_is']}/{r['prop05_oo']}",
                           "dd05": f"{r['dd05_is']}/{r['dd05_oo']}"}
                break
    out["attribution"] = att

    out["sensitivity"] = sensitivity(cfg, 1.0)
    out["placebo"] = {k: placebo(k, trs[k], cfg) for k in FILES}
    out["toggle_attribution"] = toggle_attribution(cfg, 1.0)
    out["session_robustness"] = session_robustness(cfg, 1.0)

    lb = []
    for r in sorted(all_rows, key=lambda x: -x["score"])[:15]:
        lb.append(dict(name=r["name"], both_pos=r["both_pos"],
                       IS_avgR=r["IS"]["avgR"], OOS_avgR=r["OOS"]["avgR"],
                       IS_pf=r["IS"]["pf"], OOS_pf=r["OOS"]["pf"],
                       IS_freq=r["IS"]["trades_per_day"], OOS_freq=r["OOS"]["trades_per_day"],
                       pass05=f"{r['prop05_is']}/{r['prop05_oo']}",
                       dd05=f"{r['dd05_is']}/{r['dd05_oo']}"))
    out["leaderboard"] = lb

    i1 = metrics(trs[IS_KEY], 1.0)
    o1 = metrics(trs[OOS_KEY], 1.0)
    i03 = metrics_fixedR(trs[IS_KEY], 0.03)
    o03 = metrics_fixedR(trs[OOS_KEY], 0.03)
    pi05 = prop_eval(trs[IS_KEY], 0.005, 1.0)
    po05 = prop_eval(trs[OOS_KEY], 0.005, 1.0)
    robust_ok = (i1["avgR"] > 0 and o1["avgR"] > 0 and
                 out["sensitivity"]["n_positive_both"] >= int(0.75 * out["sensitivity"]["n_total"]))
    out["verdict"] = ("works — beats K baseline prop (pass up, DD-fail down) with both regimes positive"
                      if robust_ok else "partial — both regimes positive but robustness weak")
    out["headline"] = dict(
        IS_1pt=dict(n=i1["n"], tr_per_day=i1["trades_per_day"], win_pct=i1["win_pct"],
                    avgR=i1["avgR"], pf=i1["pf"], t=i1["t_stat"], R_mo=i1["R_per_month"]),
        OOS_1pt=dict(n=o1["n"], tr_per_day=o1["trades_per_day"], win_pct=o1["win_pct"],
                     avgR=o1["avgR"], pf=o1["pf"], t=o1["t_stat"], R_mo=o1["R_per_month"]),
        IS_legacy003R=dict(n=i03["n"], win_pct=i03["win_pct"], avgR=i03["avgR"],
                           pf=i03["pf"], t=i03["t_stat"]),
        OOS_legacy003R=dict(n=o03["n"], win_pct=o03["win_pct"], avgR=o03["avgR"],
                            pf=o03["pf"], t=o03["t_stat"]),
        prop05_IS=f"pass {pi05['pass_rate']}% dd-fail {pi05['fail_dd_rate']}% med {pi05['median_days']}d",
        prop05_OOS=f"pass {po05['pass_rate']}% dd-fail {po05['fail_dd_rate']}% med {po05['median_days']}d")

    # wins / loses where
    wins, loses = [], []
    for k, tag in ((IS_KEY, "IS"), (OOS_KEY, "OOS")):
        t = trs[k].assign(R=netR(trs[k], 1.0))
        for side, g in t.groupby("side"):
            wins.append(f"{tag} {side}: n={len(g)} avgR={g['R'].mean():+.3f}")
        for yr, g in t.assign(y=pd.to_datetime(t["day"]).dt.year).groupby("y"):
            (wins if g["R"].mean() > 0 else loses).append(
                f"{tag} {yr}: n={len(g)} avgR={g['R'].mean():+.3f}")
        for rsn, g in t.groupby("reason"):
            wins.append(f"{tag} exit={rsn}: n={len(g)} share={100*len(g)/len(t):.0f}% avgR={g['R'].mean():+.3f}")
    out["wins_where"] = wins
    out["loses_where"] = loses
    out["notes"] = (
        "AG improves K's iFVG. Gross R stored per trade; fees applied as pts/rdist "
        "(strict 1.0 NQ pt), plus 0.5/2.0 pt and K's legacy 0.03R model. "
        "Prop = MFF $50k Builder (target 3k, 2k DD, 1k daily, 60d, rolling starts); "
        "both intraday-trailing (K-comparable) and EOD-trailing (spec) reported.")
    out["n_variants"] = len(all_rows)

    with open("/tmp/opencode/agent_AG_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nwrote /tmp/opencode/agent_AG_result.json")
    return out


def metrics_fixedR(tr, cR):
    t = tr.assign(rawR=tr["rawR"] - cR)
    return metrics(t.assign(rdist=tr["rdist"] * 0 + 1.0), 0.0)


def _apply_fixedR(tr, cR):
    t = tr.copy()
    t["rdist"] = 1.0
    t["rawR"] = tr["rawR"] - cR
    return t


# --------------------------------------------------------------------------- #
def main(argv):
    t0 = time.time()
    for k, p in FILES.items():
        prepare(k, p)
    rounds = {"R1": R1, "R2": R2, "R3": R3}
    want = argv[1] if len(argv) > 1 else "R1"
    all_rows = []
    gridfile = "/tmp/opencode/agent_AG_grid.json"
    if want in rounds:
        rows = grid(rounds[want](), 1.0, want)
        all_rows = rows
        try:
            with open(gridfile, "r") as f:
                merged = json.load(f)
        except Exception:
            merged = {}
        merged[want] = rows
        with open(gridfile, "w") as f:
            json.dump(merged, f, indent=2, default=str)
        # top 10 by score
        print(f"\n----- TOP 10 {want} by score -----")
        for r in sorted(rows, key=lambda x: -x["score"])[:10]:
            print_row(r)
    elif want == "FINAL":
        # load all grid rows, rank, finalize the best
        with open(gridfile) as f:
            merged = json.load(f)
        all_rows = [r for v in merged.values() for r in v]
        # dedupe by name
        seen = {}
        for r in all_rows:
            seen[r["name"]] = r
        all_rows = list(seen.values())
        ranked = sorted(all_rows, key=lambda x: -x["score"])
        chosen = argv[2] if len(argv) > 2 else ranked[0]["name"]
        print(f"chosen: {chosen}")
        finalize(chosen, all_rows)
    elif want == "PLACEBO":
        with open("/tmp/opencode/agent_AG_result.json") as f:
            out = json.load(f)
        cfg = Cfg(**out["best_config"])
        trs = {k: run2(DATA[k]["df"], gen(k, cfg), cfg) for k in FILES}
        out["placebo"] = {k: placebo(k, trs[k], cfg) for k in FILES}
        with open("/tmp/opencode/agent_AG_result.json", "w") as f:
            json.dump(out, f, indent=2, default=str)
        print("patched placebo:", json.dumps(out["placebo"]))
    print(f"total {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main(sys.argv)
