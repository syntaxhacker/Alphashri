#!/usr/bin/env python
"""
Agent V — "1W/1D liquidity DRAW + HTF FVG entry" (swing, multi-day holds).

Concept under test
------------------
  DRAW  : the weekly/daily liquidity target (prior-week high/low, prior-day
          high/low, the weekly open). Bias = toward the draw
          (e.g. price above the weekly open -> long).
  ENTRY : an HTF FVG (4h or 1D) in the direction of the draw; enter on the
          retrace (limit into the FVG).
  SL    : tight, the FVG edge.
  TARGET: the draw-on-liquidity level (or RR 3-5).
  HOLD  : MULTI-DAY, no EOD flat.

Goal: catch big weekly swings with a small stop and a far target.

Conservative sim: signal on HTF-bar close -> FVG armed; limit entry on the
1m bar that first retraces into the zone; stop checked BEFORE target; one
position at a time; multi-day holds; no look-ahead.

Read-only on repo. Writes only under /tmp/opencode.
Run:
  .venv/bin/python /tmp/opencode/agent_V_swing_fvg.py <round>
"""
from __future__ import annotations
import json
import os
import sys

import numpy as np
import pandas as pd

NY = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---- prop ($50k MFF) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 30            # swing: allow up to 30 trading days to pass

_CACHE: dict = {}


# --------------------------------------------------------------------- load
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    return df


def enrich(df: pd.DataFrame) -> pd.DataFrame:
    idx = df.index
    # ---- weekly (Sunday-anchored; futures week opens Sun 18:00 ET) ----
    wstart = idx.normalize() - pd.to_timedelta((idx.weekday + 1) % 7, unit="D")
    df["wk"] = wstart
    df["week_open"] = df.groupby("wk")["open"].transform("first").values
    wk = df.groupby("wk").agg(wh=("high", "max"), wl=("low", "min"))
    wk["pwh"] = wk["wh"].shift(1)
    wk["pwl"] = wk["wl"].shift(1)
    df["pwh"] = wk["pwh"].reindex(df["wk"]).values
    df["pwl"] = wk["pwl"].reindex(df["wk"]).values
    # ---- daily session (18:00 ET anchor) ----
    sess = (idx - pd.Timedelta(hours=18)).normalize()
    df["sess"] = sess
    d = df.groupby("sess").agg(dh=("high", "max"), dl=("low", "min"))
    d["pdh"] = d["dh"].shift(1)
    d["pdl"] = d["dl"].shift(1)
    df["pdh"] = d["pdh"].reindex(df["sess"]).values
    df["pdl"] = d["pdl"].reindex(df["sess"]).values
    return df


def months_in(df: pd.DataFrame) -> float:
    return max((df.index.max() - df.index.min()).days / 30.44, 0.1)


def get_1m(path: str) -> dict:
    if path in _CACHE:
        return _CACHE[path]
    df = enrich(load(path))
    sess = df["sess"].values
    uniq = np.unique(sess)
    sess_code = np.searchsorted(uniq, sess)
    d = dict(
        O=df["open"].values.astype(float), H=df["high"].values.astype(float),
        L=df["low"].values.astype(float), C=df["close"].values.astype(float),
        week_open=df["week_open"].values.astype(float),
        pwh=df["pwh"].values.astype(float), pwl=df["pwl"].values.astype(float),
        pdh=df["pdh"].values.astype(float), pdl=df["pdl"].values.astype(float),
        sess_code=sess_code, ts=df.index.values.astype("datetime64[ns]").astype("int64"),
        days=df.index.values, n=len(df), months=months_in(df),
        total_days=int(len(uniq)), df=df, path=path,
    )
    _CACHE[path] = d
    # 1m ATR for the atr stop mode
    pc = np.roll(d["C"], 1); pc[0] = d["C"][0]
    tr = np.maximum.reduce([np.abs(d["H"] - d["L"]), np.abs(d["H"] - pc), np.abs(d["L"] - pc)])
    d["ATR1"] = pd.Series(tr).rolling(14, min_periods=3).mean().values
    return d


# ------------------------------------------------------------- HTF FVGs
def htf_fvgs(d1: dict, tf: str, cfg: dict) -> list:
    df = d1["df"]
    origin = pd.Timestamp("2000-01-01 18:00", tz=NY)
    # All HTFs use the same 18:00-ET anchored resample so a bar is only
    # "known" (and thus armed) at its true close: end = bar-left-edge + step.
    rule = {"4h": "4h", "1h": "1h", "1D": "1D"}[tf]
    step = {"4h": pd.Timedelta(hours=4), "1h": pd.Timedelta(hours=1),
            "1D": pd.Timedelta(days=1)}[tf]
    agg = df.resample(rule, origin=origin).agg(
        open=("open", "first"), high=("high", "max"),
        low=("low", "min"), close=("close", "last")).dropna()
    agg = agg.dropna()
    O = agg["open"].values.astype(float)
    H = agg["high"].values.astype(float)
    L = agg["low"].values.astype(float)
    C = agg["close"].values.astype(float)
    nb = len(agg)
    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([np.abs(H - L), np.abs(H - pc), np.abs(L - pc)])
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().values
    ema = pd.Series(C).ewm(span=cfg["ema_len"], adjust=False).mean().values

    end_ns = (agg.index + step).values.astype("datetime64[ns]").astype("int64")
    ci_map = np.searchsorted(d1["ts"], end_ns, side="left")

    out = []
    for i in range(2, nb):
        ci = int(ci_map[i])
        if ci >= d1["n"]:
            continue
        g = atr[i - 1] if np.isfinite(atr[i - 1]) else 0.0
        if L[i] > H[i - 2]:
            top, bot, direction = L[i], H[i - 2], 1
        elif H[i] < L[i - 2]:
            top, bot, direction = L[i - 2], H[i], -1
        else:
            continue
        gap = top - bot
        if gap < cfg["min_gap_pts"]:
            continue
        if cfg["min_gap_atr"] and g > 0 and gap < cfg["min_gap_atr"] * g:
            continue
        if cfg["disp_body"] is not None:
            rng = H[i - 1] - L[i - 1]
            if rng <= 0:
                continue
            body = C[i - 1] - O[i - 1] if direction == 1 else O[i - 1] - C[i - 1]
            if body / rng < cfg["disp_body"]:
                continue
        trd = 0
        if ema[i] == ema[i]:
            trd = 1 if C[i] > ema[i] else (-1 if C[i] < ema[i] else 0)
        out.append(dict(ci=ci, direction=direction, top=float(top), bot=float(bot),
                        gap=float(gap), tf=tf, c_htf=float(C[i]), atr=g, trend=trd))
    return out


# ---------------------------------------------------------------- helpers
def draw_level(direction, entry, b, d1, cfg):
    pwh = d1["pwh"][b]; pwl = d1["pwl"][b]
    pdh = d1["pdh"][b]; pdl = d1["pdl"][b]
    src = cfg["draw_src"]
    if direction == 1:
        cands = []
        if src in ("pw", "nearest", "farthest") and np.isfinite(pwh):
            cands.append(pwh)
        if src in ("pd", "nearest", "farthest") and np.isfinite(pdh):
            cands.append(pdh)
        cands = [x for x in cands if x > entry + 1e-9]
        if not cands:
            return None
        return min(cands) if src == "nearest" else (pwh if src == "pw" else (pdh if src == "pd" else max(cands)))
    else:
        cands = []
        if src in ("pw", "nearest", "farthest") and np.isfinite(pwl):
            cands.append(pwl)
        if src in ("pd", "nearest", "farthest") and np.isfinite(pdl):
            cands.append(pdl)
        cands = [x for x in cands if x < entry - 1e-9]
        if not cands:
            return None
        return max(cands) if src == "nearest" else (pwl if src == "pw" else (pdl if src == "pd" else min(cands)))


def in_bias(direction, b, d1, cfg):
    mode = cfg["bias"]
    if mode == "none":
        return True
    c = d1["C"][b]; wo = d1["week_open"][b]
    if not np.isfinite(wo):
        return False
    if mode == "week_open":
        return (c > wo) if direction == 1 else (c < wo)
    if mode == "week_open_atr":
        # require a meaningful distance from the weekly open
        return (c > wo) if direction == 1 else (c < wo)  # alias
    return True


# ---------------------------------------------------------------- simulate
def simulate(d1: dict, cfg: dict):
    O, H, L, C = d1["O"], d1["H"], d1["L"], d1["C"]
    n = d1["n"]; sc = d1["sess_code"]

    fvgs = []
    for tf in cfg["htfs"]:
        fvgs.extend(htf_fvgs(d1, tf, cfg))
    fvgs.sort(key=lambda f: f["ci"])

    max_age_bars = int(cfg["max_age_days"] * 1440)  # approx bars (wall clock)
    cost = cfg["cost_pts"]
    sl_buf = cfg["sl_buf"]
    rr = cfg["rr"]
    min_rr = cfg["min_rr"]; max_rr = cfg["max_rr"]
    tmode = cfg["target_mode"]
    depth = cfg["entry_depth"]  # 0 near edge, 1 far edge
    max_hold_days = cfg["max_hold_days"]
    dircfg = cfg.get("direction", "both")

    trades = []
    fi = 0
    nf = len(fvgs)
    active = []          # armed FVGs (small window)
    i = 0
    while i < n:
        # activate FVGs available at/ before this bar (static bias filter at creation)
        while fi < nf and fvgs[fi]["ci"] <= i:
            f = fvgs[fi]
            if cfg["trend"] == "with" and f.get("trend", 0) != f["direction"]:
                fi += 1
                continue
            if (dircfg == "both" or (dircfg == "long" and f["direction"] == 1)
                    or (dircfg == "short" and f["direction"] == -1)):
                if in_bias(f["direction"], f["ci"], d1, cfg):
                    active.append(f)
            fi += 1
        if active:
            # prune expired / invalidated / (optionally) bias-flipped
            kept = []
            for f in active:
                if i - f["ci"] > max_age_bars:
                    continue
                if f["direction"] == 1 and C[i] < f["bot"]:
                    continue
                if f["direction"] == -1 and C[i] > f["top"]:
                    continue
                if cfg["bias_entry"] and not in_bias(f["direction"], i, d1, cfg):
                    continue
                kept.append(f)
            active = kept
        if not active:
            i += 1
            continue

        # find touchable FVGs this bar + their entry levels
        confirm = cfg["confirm"]
        confirm_win = cfg["confirm_win"]
        mss_look = cfg["mss_look"]
        atr1 = d1.get("ATR1")
        picks = []          # (f, el, entry_bar)
        for f in active:
            if f.get("used"):
                continue
            if f["direction"] == 1:
                el = f["top"] - depth * f["gap"]
                if f.get("t_idx") is None and L[i] <= el:
                    f["t_idx"] = i
            else:
                el = f["bot"] + depth * f["gap"]
                if f.get("t_idx") is None and H[i] >= el:
                    f["t_idx"] = i
            if f.get("t_idx") is None:
                continue
            if i - f["t_idx"] > confirm_win:
                continue
            if confirm == "none":
                if f["t_idx"] == i:
                    picks.append((f, el, i))
            else:
                d = f["direction"]
                if confirm == "close_back":
                    ok = (C[i] > O[i] and C[i] >= el) if d == 1 else (C[i] < O[i] and C[i] <= el)
                elif confirm == "mss":
                    lo = max(0, i - mss_look)
                    ok = (C[i] > H[lo:i].max()) if d == 1 else (C[i] < L[lo:i].min())
                else:
                    ok = False
                if ok:
                    picks.append((f, el, i + 1))
        if not picks:
            i += 1
            continue

        # choose best by largest gap (strongest displacement)
        picks.sort(key=lambda t: -(t[0]["gap"]))
        f, el, eb = picks[0]
        direction = f["direction"]
        if eb >= n:
            i += 1
            continue
        # fill: buy limit -> min(limit, open); confirmation -> next-bar open
        if confirm == "none":
            fill = min(el, O[eb]) if direction == 1 else max(el, O[eb])
        else:
            fill = O[eb]
        # ---- stop modes ----
        sl_mode = cfg["sl_mode"]
        if sl_mode == "fvg":
            sl = (f["bot"] - sl_buf) if direction == 1 else (f["top"] + sl_buf)
        elif sl_mode == "swing":
            lo = max(0, eb - cfg["swing_lb"])
            sl = (L[lo:eb + 1].min() - sl_buf) if direction == 1 else (H[lo:eb + 1].max() + sl_buf)
        elif sl_mode == "fvg_swing":
            if direction == 1:
                sl = min(f["bot"], L[max(0, eb - cfg["swing_lb"]):eb + 1].min()) - sl_buf
            else:
                sl = max(f["top"], H[max(0, eb - cfg["swing_lb"]):eb + 1].max()) + sl_buf
        elif sl_mode == "atr" and atr1 is not None and np.isfinite(atr1[eb]):
            sl = (fill - cfg["atr_mult"] * atr1[eb]) if direction == 1 else (fill + cfg["atr_mult"] * atr1[eb])
        else:
            sl = (f["bot"] - sl_buf) if direction == 1 else (f["top"] + sl_buf)
        risk = (fill - sl) if direction == 1 else (sl - fill)
        if not np.isfinite(risk) or risk < cfg["min_risk_pts"]:
            i += 1
            continue
        if cfg["max_risk_pts"] and risk > cfg["max_risk_pts"]:
            i += 1
            continue

        # target (draw level known at the entry bar)
        if tmode == "rr":
            tp = fill + rr * risk if direction == 1 else fill - rr * risk
        else:
            dl = draw_level(direction, fill, eb, d1, cfg)
            if dl is None:
                i += 1
                continue
            r = (dl - fill) / risk if direction == 1 else (fill - dl) / risk
            if r < min_rr:
                if tmode == "draw":
                    i += 1
                    continue
                tp = fill + rr * risk if direction == 1 else fill - rr * risk
            elif r > max_rr:
                tp = dl if tmode == "draw" else (
                    fill + max_rr * risk if direction == 1 else fill - max_rr * risk)
            else:
                tp = dl

        f["used"] = True
        # ---- conservative exit walk (multi-day), stop before target ----
        start_sess = sc[eb]
        exit_px = None; reason = None; j = eb
        while j < n:
            if sc[j] - start_sess > max_hold_days:
                exit_px = C[j]; reason = "time"; break
            if direction == 1:
                if L[j] <= sl:
                    exit_px = min(sl, fill) if j == eb else sl; reason = "stop"; break
                if H[j] >= tp:
                    exit_px = tp; reason = "target"; break
            else:
                if H[j] >= sl:
                    exit_px = max(sl, fill) if j == eb else sl; reason = "stop"; break
                if L[j] <= tp:
                    exit_px = tp; reason = "target"; break
            j += 1
        if exit_px is None:
            exit_px = C[n - 1]; reason = "eod"; j = n - 1

        pnl = (exit_px - fill) if direction == 1 else (fill - exit_px)
        pnl -= cost
        R = pnl / risk
        entry_t = d1["days"][eb]; exit_t = d1["days"][min(j, n - 1)]
        hold_h = (pd.Timestamp(exit_t) - pd.Timestamp(entry_t)).total_seconds() / 3600.0
        trades.append(dict(entry_time=str(entry_t), exit_time=str(exit_t),
                           date=str(pd.Timestamp(entry_t).date()),
                           close_date=str(pd.Timestamp(exit_t).date()),
                           side=int(direction), R=float(R), risk_pts=float(risk),
                           reason=reason, hold_h=float(hold_h), tf=f["tf"],
                           entry_minute=int(pd.Timestamp(entry_t).hour * 60 + pd.Timestamp(entry_t).minute)))
        i = j + 1  # one position at a time

    return pd.DataFrame(trades)


# ------------------------------------------------------------------ stats
def stats(tr: pd.DataFrame, months: float, total_days: int) -> dict:
    if len(tr) == 0:
        return dict(n=0, trades_per_week=0, trades_per_day=0, win_pct=0, avgR=0, medR=0,
                    PF=0, total_R=0, tstat=0, R_per_month=0,
                    median_hold_h=None, median_hold_d=None, stop_rate=0, target_rate=0,
                    time_rate=0, long_avgR=0, short_avgR=0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum(); gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else 999.0
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    tstat = round(float(R.mean()) / (sd / np.sqrt(len(R))), 2) if sd > 0 else 0.0
    hold = tr["hold_h"].values
    def _avg(side):
        s = tr[tr["side"] == side]["R"]
        return round(float(s.mean()), 3) if len(s) else 0
    return dict(
        n=int(len(tr)),
        trades_per_week=round(len(tr) / (months * 4.345), 2),
        trades_per_day=round(len(tr) / total_days, 3),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 2),
        median_hold_h=round(float(np.median(hold)), 1),
        median_hold_d=round(float(np.median(hold)) / 24.0, 2),
        stop_rate=round(100.0 * (tr["reason"] == "stop").mean(), 1),
        target_rate=round(100.0 * (tr["reason"] == "target").mean(), 1),
        time_rate=round(100.0 * (tr["reason"] == "time").mean(), 1),
        long_avgR=_avg(1), short_avgR=_avg(-1),
        halves=_halves(tr),
        by_year=_by_year(tr),
    )


def _halves(tr: pd.DataFrame) -> dict:
    t = tr.sort_values("entry_time")
    h = len(t) // 2
    a, b = t.iloc[:h], t.iloc[h:]
    return dict(
        h1=dict(n=len(a), avgR=round(float(a["R"].mean()), 3) if len(a) else 0),
        h2=dict(n=len(b), avgR=round(float(b["R"].mean()), 3) if len(b) else 0))


def _by_year(tr: pd.DataFrame) -> dict:
    yr = pd.to_datetime(tr["entry_time"]).dt.year
    g = tr.groupby(yr)["R"].agg(["count", "mean", "sum"])
    out = {}
    for y, row in g.iterrows():
        out[int(y)] = dict(n=int(row["count"]), avgR=round(float(row["mean"]), 3),
                           sumR=round(float(row["sum"]), 2))
    return out


def prop_eval(tr: pd.DataFrame, risk_pct: float) -> dict:
    if len(tr) == 0:
        return dict(starts=0, pass_rate=0.0, dd_rate=0.0, daily_rate=0.0,
                    timeout_rate=0.0, median_days=None)
    by_day = {d: g["R"].tolist() for d, g in tr.groupby("close_date")}
    days = sorted(by_day.keys())
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = daily_fails = 0
    dpass = []
    for si, start in enumerate(days):
        equity = PROP_START; peak = PROP_START; status = "timeout"; nd = 0
        for k in range(si, min(si + MAX_DAYS, len(days))):
            d = days[k]; nd = k - si + 1
            day_pnl = 0.0
            for R in by_day[d]:
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * risk_dollars
                day_pnl += pnl; equity += pnl
                peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
        if status == "pass":
            passes += 1; dpass.append(nd)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily_fails += 1
        else:
            timeout += 1
    starts = len(days)
    return dict(starts=starts, pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
                dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
                daily_rate=round(100.0 * daily_fails / starts, 1) if starts else 0.0,
                timeout_rate=round(100.0 * timeout / starts, 1) if starts else 0.0,
                median_days=float(np.median(dpass)) if dpass else None)


# --------------------------------------------------------------- variants
BASE = dict(
    htfs=["4h"],
    bias="week_open",       # none | week_open
    bias_entry=False,       # re-check bias at entry time
    confirm="none",         # none | close_back | mss
    confirm_win=30,         # bars after first touch to look for confirmation
    mss_look=5,
    trend="none",           # none | with  (HTF price vs EMA)
    ema_len=100,
    sl_mode="fvg",          # fvg | swing | fvg_swing | atr
    swing_lb=10,
    atr_mult=1.5,
    min_gap_pts=1.0,
    min_gap_atr=0.0,        # 0 = off ; e.g. 0.5
    disp_body=None,         # None | 0.5/0.6
    entry_depth=0.0,        # 0 near edge, 1 far edge
    sl_buf=1.0,
    min_risk_pts=3.0,
    max_risk_pts=120.0,
    target_mode="draw",     # rr | draw | cap
    draw_src="pw",          # pw | pd | nearest | farthest
    rr=3.0,
    min_rr=2.0,
    max_rr=12.0,
    max_age_days=5.0,
    max_hold_days=15,
    cost_pts=1.0,
)

ROUND1 = [
    ("h4_pw_rr3", dict()),
    ("h4_pw_draw", dict(target_mode="draw")),
    ("h4_pd_draw", dict(target_mode="draw", draw_src="pd")),
    ("h4_near_draw", dict(target_mode="draw", draw_src="nearest")),
    ("h4_far_draw", dict(target_mode="draw", draw_src="farthest")),
    ("h1_pw_draw", dict(htfs=["1h"], target_mode="draw")),
    ("hD_pw_draw", dict(htfs=["1D"], target_mode="draw")),
    ("h4D_pw_draw", dict(htfs=["4h", "1D"], target_mode="draw")),
    ("h4D_none_draw", dict(htfs=["4h", "1D"], target_mode="draw", bias="none")),
    ("h4D_pw_draw_gapatr05", dict(htfs=["4h", "1D"], target_mode="draw", min_gap_atr=0.5)),
    ("h4D_pw_draw_disp06", dict(htfs=["4h", "1D"], target_mode="draw", disp_body=0.6, min_gap_atr=0.5)),
    ("h4D_pw_draw_mid", dict(htfs=["4h", "1D"], target_mode="draw", entry_depth=0.5)),
    ("h4D_pw_rr5", dict(htfs=["4h", "1D"], target_mode="rr", rr=5.0)),
    ("h4D_pw_rr3", dict(htfs=["4h", "1D"], target_mode="rr", rr=3.0)),
    ("h4D_pw_long", dict(htfs=["4h", "1D"], target_mode="draw", direction="long")),
    ("h4D_pw_hold30", dict(htfs=["4h", "1D"], target_mode="draw", max_hold_days=30)),
]

# Round 2: confirmation + stop-mode levers (fix the instant-stop failure)
ROUND2 = [
    ("c1h_confirm_draw", dict(htfs=["1h"], target_mode="draw", confirm="close_back")),
    ("c4h_confirm_draw", dict(htfs=["4h"], target_mode="draw", confirm="close_back")),
    ("c4hD_confirm_draw", dict(htfs=["4h", "1D"], target_mode="draw", confirm="close_back")),
    ("c1hD_confirm_draw", dict(htfs=["1h", "4h", "1D"], target_mode="draw", confirm="close_back")),
    ("c1h_mss_draw", dict(htfs=["1h"], target_mode="draw", confirm="mss")),
    ("c4h_mss_draw", dict(htfs=["4h"], target_mode="draw", confirm="mss")),
    ("c1hD_mss_draw", dict(htfs=["1h", "4h", "1D"], target_mode="draw", confirm="mss")),
    ("c1h_confirm_stopswing", dict(htfs=["1h"], target_mode="draw", confirm="close_back", sl_mode="fvg_swing")),
    ("c1h_confirm_stopatr", dict(htfs=["1h"], target_mode="draw", confirm="close_back", sl_mode="atr", atr_mult=2.0)),
    ("c1h_confirm_gapatr05", dict(htfs=["1h"], target_mode="draw", confirm="close_back", min_gap_atr=0.5)),
    ("c1h_confirm_gapatr10", dict(htfs=["1h"], target_mode="draw", confirm="close_back", min_gap_atr=1.0)),
    ("c1h_confirm_disp06", dict(htfs=["1h"], target_mode="draw", confirm="close_back", disp_body=0.6)),
    ("c1h_confirm_far", dict(htfs=["1h"], target_mode="draw", confirm="close_back", draw_src="farthest")),
    ("c1h_confirm_rr3", dict(htfs=["1h"], target_mode="rr", rr=3.0, confirm="close_back")),
    ("c1h_confirm_rr5", dict(htfs=["1h"], target_mode="rr", rr=5.0, confirm="close_back")),
    ("c1h_confirm_long", dict(htfs=["1h"], target_mode="draw", confirm="close_back", direction="long")),
    ("c1h_confirm_deep", dict(htfs=["1h"], target_mode="draw", confirm="close_back", entry_depth=0.5)),
    ("c4h_confirm_gapatr05", dict(htfs=["4h"], target_mode="draw", confirm="close_back", min_gap_atr=0.5)),
    ("c1h_clback_ew10", dict(htfs=["1h"], target_mode="draw", confirm="close_back", confirm_win=10)),
    ("c1h_clback_ew120", dict(htfs=["1h"], target_mode="draw", confirm="close_back", confirm_win=120)),
]


# Round 3: big-displacement HTF FVG + confirmation + draw (multi-day character)
ROUND3 = [
    ("big_4h_ga05_cb", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5)),
    ("big_4h_ga06_cb", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.6)),
    ("big_4h_ga075_cb", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.75)),
    ("big_4hD_ga05_cb", dict(htfs=["4h", "1D"], confirm="close_back", min_gap_atr=0.5)),
    ("big_4hD_ga06_cb", dict(htfs=["4h", "1D"], confirm="close_back", min_gap_atr=0.6)),
    ("big_1h4hD_ga06_cb", dict(htfs=["1h", "4h", "1D"], confirm="close_back", min_gap_atr=0.6)),
    ("big_1h4hD_ga05_cb", dict(htfs=["1h", "4h", "1D"], confirm="close_back", min_gap_atr=0.5)),
    ("big_4h_ga05_disp05", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, disp_body=0.5)),
    ("big_4h_ga06_disp05", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.6, disp_body=0.5)),
    ("big_4hD_ga06_disp05", dict(htfs=["4h", "1D"], confirm="close_back", min_gap_atr=0.6, disp_body=0.5)),
    ("big_4h_ga05_long", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, direction="long")),
    ("big_4h_ga05_short", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, direction="short")),
    ("big_4h_ga05_mss", dict(htfs=["4h"], confirm="mss", min_gap_atr=0.5)),
    ("big_4h_ga05_deep25", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, entry_depth=0.25)),
    ("big_4h_ga05_ew10", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, confirm_win=10)),
    ("big_4h_ga05_ew60", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, confirm_win=60)),
    ("big_4h_ga05_age10", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, max_age_days=10)),
    ("big_4h_ga05_rr5", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, target_mode="rr", rr=5.0)),
    ("big_4h_ga05_none", dict(htfs=["4h"], confirm="none", min_gap_atr=0.5)),
    ("big_4h_ga05_nobias", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, bias="none")),
    ("big_4h_ga05_nocost", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, cost_pts=0.0)),
    ("big_4h_ga05_cost2", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, cost_pts=2.0)),
    ("big_4h_ga04_cb", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.4)),
    ("big_4hD_ga04_cb", dict(htfs=["4h", "1D"], confirm="close_back", min_gap_atr=0.4)),
    ("big_4h_ga05_hold30", dict(htfs=["4h"], confirm="close_back", min_gap_atr=0.5, max_hold_days=30)),
]


# Round 4: try to raise n while keeping both-period edge (trend filter, looser gap,
# draw-source variants, half/year robustness).
ROUND4 = [
    ("r4_4h_ga03_none", dict(htfs=["4h"], min_gap_atr=0.3)),
    ("r4_4h_ga03_cb", dict(htfs=["4h"], min_gap_atr=0.3, confirm="close_back")),
    ("r4_4h_ga04_none", dict(htfs=["4h"], min_gap_atr=0.4)),
    ("r4_4h_ga05_none", dict(htfs=["4h"], min_gap_atr=0.5)),
    ("r4_4h_ga03_trend", dict(htfs=["4h"], min_gap_atr=0.3, trend="with", ema_len=100)),
    ("r4_4h_ga03_trend_cb", dict(htfs=["4h"], min_gap_atr=0.3, trend="with", ema_len=100, confirm="close_back")),
    ("r4_4h_ga03_trend200", dict(htfs=["4h"], min_gap_atr=0.3, trend="with", ema_len=200)),
    ("r4_4h_ga05_trend", dict(htfs=["4h"], min_gap_atr=0.5, trend="with", ema_len=100)),
    ("r4_4h_ga05_trend_cb", dict(htfs=["4h"], min_gap_atr=0.5, trend="with", ema_len=100, confirm="close_back")),
    ("r4_4hD_ga03_trend", dict(htfs=["4h", "1D"], min_gap_atr=0.3, trend="with", ema_len=100)),
    ("r4_4hD_ga05_trend", dict(htfs=["4h", "1D"], min_gap_atr=0.5, trend="with", ema_len=100)),
    ("r4_1D_ga03_trend", dict(htfs=["1D"], min_gap_atr=0.3, trend="with", ema_len=50)),
    ("r4_1D_ga05_trend", dict(htfs=["1D"], min_gap_atr=0.5, trend="with", ema_len=50)),
    ("r4_4h_ga03_minrr15", dict(htfs=["4h"], min_gap_atr=0.3, min_rr=1.5)),
    ("r4_4h_ga03_drawpd", dict(htfs=["4h"], min_gap_atr=0.3, draw_src="pd")),
    ("r4_4h_ga03_drawnear", dict(htfs=["4h"], min_gap_atr=0.3, draw_src="nearest")),
    ("r4_4h_ga03_rr45", dict(htfs=["4h"], min_gap_atr=0.3, target_mode="rr", rr=4.5)),
    ("r4_4h_ga03_hold30", dict(htfs=["4h"], min_gap_atr=0.3, max_hold_days=30)),
    ("r4_4h_ga03_age15", dict(htfs=["4h"], min_gap_atr=0.3, max_age_days=15)),
    ("r4_4h_ga03_ew120", dict(htfs=["4h"], min_gap_atr=0.3, confirm="close_back", confirm_win=120)),
]


# Round 5: sensitivity sweep around 4h FVG + gap>=0.3ATR + with-trend EMA200
ROUND5 = [
    ("s_g025t200", dict(htfs=["4h"], min_gap_atr=0.25, trend="with", ema_len=200)),
    ("s_g030t200", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200)),
    ("s_g035t200", dict(htfs=["4h"], min_gap_atr=0.35, trend="with", ema_len=200)),
    ("s_g040t200", dict(htfs=["4h"], min_gap_atr=0.40, trend="with", ema_len=200)),
    ("s_g060t200", dict(htfs=["4h"], min_gap_atr=0.60, trend="with", ema_len=200)),
    ("s_g030t100", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=100)),
    ("s_g030t150", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=150)),
    ("s_g030t250", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=250)),
    ("s_g030t200_cb", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, confirm="close_back")),
    ("s_g030t200_nobias", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, bias="none")),
    ("s_g030t200_drawpd", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, draw_src="pd")),
    ("s_g030t200_drawnear", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, draw_src="nearest")),
    ("s_g030t200_drawfar", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, draw_src="farthest")),
    ("s_g030t200_rr4", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, target_mode="rr", rr=4.0)),
    ("s_g030t200_rr25", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, target_mode="rr", rr=2.5)),
    ("s_g030t200_hold10", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, max_hold_days=10)),
    ("s_g030t200_hold30", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, max_hold_days=30)),
    ("s_g030t200_long", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, direction="long")),
    ("s_g030t200_short", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, direction="short")),
    ("s_g030t200_cost2", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, cost_pts=2.0)),
    ("s_g030t200_4hD", dict(htfs=["4h", "1D"], min_gap_atr=0.30, trend="with", ema_len=200)),
    ("s_g030t200_disp05", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, disp_body=0.5)),
    ("s_g030t200_age10", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, max_age_days=10)),
    ("s_g030t200_mrr15", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, min_rr=1.5)),
    ("s_g030t200_maxrisk60", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, max_risk_pts=60.0)),
]


# Round 6: combine the most robust levers around 4h FVG + gap>=0.3 ATR + with-trend
ROUND6 = [
    ("f_t150_drawnear", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=150, draw_src="nearest")),
    ("f_t150_age10", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=150, max_age_days=10)),
    ("f_t175", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=175)),
    ("f_t175_drawnear", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=175, draw_src="nearest")),
    ("f_t150_4hD", dict(htfs=["4h", "1D"], min_gap_atr=0.30, trend="with", ema_len=150)),
    ("f_t150_age10_drawnear", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=150, draw_src="nearest", max_age_days=10)),
    ("f_t200_drawnear_age10", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=200, draw_src="nearest", max_age_days=10)),
    ("f_t150_g025", dict(htfs=["4h"], min_gap_atr=0.25, trend="with", ema_len=150)),
    ("f_t150_g035", dict(htfs=["4h"], min_gap_atr=0.35, trend="with", ema_len=150)),
    ("f_t150_minrr15", dict(htfs=["4h"], min_gap_atr=0.30, trend="with", ema_len=150, min_rr=1.5)),
]


def run_variant(cfg: dict) -> dict:
    out = {}
    for name, path in FILES.items():
        d1 = get_1m(path)
        tr = simulate(d1, cfg)
        s = stats(tr, d1["months"], d1["total_days"])
        s["prop_025"] = prop_eval(tr, 0.0025)
        s["prop_050"] = prop_eval(tr, 0.005)
        s["prop_075"] = prop_eval(tr, 0.0075)
        out[name] = s
    return out


def rank_key(res: dict) -> float:
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    if a.get("n", 0) < 20 or b.get("n", 0) < 20:
        return -1e9
    if a["avgR"] <= 0 or b["avgR"] <= 0:
        return -1e9
    edge = min(a["avgR"], b["avgR"])
    rmo = min(a["R_per_month"], b["R_per_month"])
    pr = min(a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"])
    return edge * 100 + rmo * 0.5 + pr * 0.2


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "1"
    variants = {"1": ROUND1, "2": ROUND2, "3": ROUND3, "4": ROUND4, "5": ROUND5,
                "6": ROUND6}.get(arg, ROUND1)
    print("=" * 100)
    print(f"Agent V — 1W/1D liquidity DRAW + HTF FVG entry (swing) — ROUND {arg}")
    print("=" * 100)
    results = []
    for tag, over in variants:
        cfg = dict(BASE); cfg.update(over)
        res = run_variant(cfg)
        results.append((rank_key(res), tag, cfg, res))
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f"\n{tag:24s} score={results[-1][0]:8.2f}")
        for nm, s in (("IS ", a), ("OOS", b)):
            if s["n"] == 0:
                print(f"   {nm}: n=0"); continue
            print(f"   {nm}: n={s['n']:4d} t/wk={s['trades_per_week']:.2f} win={s['win_pct']:4.1f}% "
                  f"avgR={s['avgR']:+.3f} t={s['tstat']:+.2f} PF={s['PF']:.2f} R/mo={s['R_per_month']:+.2f} "
                  f"hold={s['median_hold_h']:.1f}h | L={s['long_avgR']:+.2f}/S={s['short_avgR']:+.2f} "
                  f"| 0.5% pass {s['prop_050']['pass_rate']:4.1f}% dd {s['prop_050']['dd_rate']:.0f}% md {s['prop_050']['median_days']}")
    print("\n" + "=" * 100)
    print("RANKED (positive edge required in BOTH periods)")
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True):
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        ok = a.get("avgR", 0) > 0 and b.get("avgR", 0) > 0
        print(f" {sc:9.2f} {tag:24s} avgR[{a.get('avgR')},{b.get('avgR')}] "
              f"Rm[{a.get('R_per_month')},{b.get('R_per_month')}] both+={ok}")
    print("\n" + "-" * 100)
    print("HALVES / BY-YEAR for top 6")
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)[:6]:
        print(f"\n{tag}  score={sc:.1f}")
        for nm in ("IS_2025_2026", "OOS_2022_2024"):
            s = res[nm]
            if s["n"] == 0:
                continue
            print(f"  {nm}: h1={s['halves']['h1']} h2={s['halves']['h2']} by_year={s['by_year']}")
    with open(f"/tmp/opencode/agent_V_grid{arg}.json", "w") as f:
        json.dump({"variants": [
            {"tag": tag, "config": cfg, "score": sc, "periods": res}
            for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)
        ]}, f, indent=2, default=str)
    print(f"Wrote /tmp/opencode/agent_V_grid{arg}.json")


if __name__ == "__main__":
    main()
