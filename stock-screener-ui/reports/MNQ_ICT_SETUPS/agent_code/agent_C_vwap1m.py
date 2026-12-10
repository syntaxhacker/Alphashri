#!/usr/bin/env python
"""
Agent C prototype: 1-minute VWAP / EMA9 pullback continuation on NQ/MNQ.

Goal: high-frequency intraday strategy to pass a $50k prop eval
(target +$3,000, trailing DD $2,000, daily loss $1,000) in a few days.

Run:
  python agent_C_vwap1m.py --data /tmp/opencode/duka_nq_1m.pkl
  python agent_C_vwap1m.py --data /tmp/opencode/duka_nq_2022_2024.pkl --all
"""
import argparse
import json
import os

import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------
# Config / variants
# ----------------------------------------------------------------------------
BASE = dict(
    pull_level="ema",      # 'ema' | 'vwap' | 'either'
    bias_on="both",        # 'both' (vwap+ema) | 'vwap' | 'ema'
    stop_basis="atr",      # 'atr' | 'swing'
    atr_mult=1.0,          # 1R distance when stop_basis=atr
    swing_lookback=5,      # micro-swing stop lookback (swing basis)
    target_R=2.0,          # fixed target multiple of 1R
    max_per_day=6,
    touch_expire=5,        # bars a pullback touch stays "armed"
    session_start="09:30",
    session_end="16:00",
    entry_cutoff="15:45",  # no new entries after
    eod_exit="15:55",
    require_resume=True,   # close back beyond ema9 to trigger
    # --- quality filters (no-ops by default) ---
    slope_bars=0,          # require EMA9 slope aligned over N bars
    resume_atr=0.0,        # decisive resume: close must clear ema by this * ATR
    atr_pct_floor=0.0,     # skip if ATR / close < this (dead tape)
    atr_pct_cap=1e9,       # skip if ATR / close > this (too wild)
    tod_windows=None,      # list of ("HH:MM","HH:MM") entry windows
    cost_r=0.05,           # round-turn cost expressed as fraction of 1R
    daily_bias=False,      # only trade in direction of (close - prev session close)
    entry_mode="resume",   # 'resume' (close beyond ema) | 'touch' (limit at level)
    day_trend_min=0.0,     # require |close-day_open|/day_open >= this, aligned with bias
)

VARIANTS = [
    ("F01_vwap_resume_2R",     dict(pull_level="vwap")),
    ("F02_vwap_touch_2R",      dict(pull_level="vwap", entry_mode="touch")),
    ("F03_vwap_touch_1.5R",    dict(pull_level="vwap", entry_mode="touch", target_R=1.5)),
    ("F04_vwap_touch_1R",      dict(pull_level="vwap", entry_mode="touch", target_R=1.0)),
    ("F05_ema_touch_2R",       dict(pull_level="ema", entry_mode="touch")),
    ("F06_touch_2R_dailybias", dict(pull_level="vwap", entry_mode="touch", daily_bias=True)),
    ("F07_touch_2R_midday",    dict(pull_level="vwap", entry_mode="touch",
                                    tod_windows=[("11:00", "14:00")])),
    ("F08_touch_2R_trend15",   dict(pull_level="vwap", entry_mode="touch", day_trend_min=0.0015)),
    ("F09_touch_2R_trend15_open", dict(pull_level="vwap", entry_mode="touch",
                                       day_trend_min=0.0015,
                                       tod_windows=[("09:35", "11:00")])),
    ("F10_ema_touch_2R_trend15", dict(pull_level="ema", entry_mode="touch", day_trend_min=0.0015)),
    ("F11_touch_2R_trend15_nocost", dict(pull_level="vwap", entry_mode="touch",
                                         day_trend_min=0.0015, cost_r=0.0)),
    ("F12_touch_2R_swingstop", dict(pull_level="vwap", entry_mode="touch",
                                    stop_basis="swing", swing_lookback=5)),
    ("F13_touch_2R_trend15_midday", dict(pull_level="vwap", entry_mode="touch",
                                         day_trend_min=0.0015,
                                         tod_windows=[("11:00", "14:00")])),
]

# ----------------------------------------------------------------------------
# Prop eval params
# ----------------------------------------------------------------------------
PROP = dict(size=50_000, target=3_000, trailing_dd=2_000,
            daily_loss=1_000, daily_breaker=800, max_horizon_days=60)


def load(path):
    df = pd.read_pickle(path)
    df.index = pd.to_datetime(df.index, utc=True).tz_convert("America/New_York")
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def session_features(df, cfg):
    t = df.index
    mins = t.hour * 60 + t.minute
    ss = int(cfg["session_start"][:2]) * 60 + int(cfg["session_start"][3:])
    se = int(cfg["session_end"][:2]) * 60 + int(cfg["session_end"][3:])
    rth = (mins >= ss) & (mins < se)
    d = df[rth].copy()
    day = d.index.normalize()
    d["day"] = day

    # session VWAP (cumulative within day, weighted by volume)
    tp = (d["high"] + d["low"] + d["close"]) / 3.0
    pv = (tp * d["volume"]).groupby(d["day"]).cumsum()
    vv = d["volume"].groupby(d["day"]).cumsum().replace(0, np.nan)
    d["vwap"] = pv / vv

    # EMA9 on 1m close
    d["ema9"] = d["close"].ewm(span=9, adjust=False).mean()

    # ATR14 (Wilder-ish via rolling mean of true range)
    pc = d["close"].shift(1)
    tr = pd.concat([d["high"] - d["low"],
                    (d["high"] - pc).abs(),
                    (d["low"] - pc).abs()], axis=1).max(axis=1)
    d["atr"] = tr.rolling(14, min_periods=14).mean()
    d["mins"] = mins[rth]
    d["date"] = day
    # previous session close, mapped onto every row of the current day
    day_last = d.groupby("day")["close"].last()
    prev_close = day_last.shift(1)
    d["prev_close"] = d["day"].map(prev_close)
    day_open = d.groupby("day")["open"].first()
    d["day_open"] = d["day"].map(day_open)
    return d


def simulate(d, cfg):
    """Return list of dicts: date, R, entry_price, side."""
    o = d["open"].values; h = d["high"].values; l = d["low"].values
    c = d["close"].values; vwap = d["vwap"].values; ema = d["ema9"].values
    atr = d["atr"].values; mins = d["mins"].values
    dates = d["date"].values
    prevc = d["prev_close"].values
    dopen = d["day_open"].values
    n = len(d)

    cutoff = int(cfg["entry_cutoff"][:2]) * 60 + int(cfg["entry_cutoff"][3:])
    eod = int(cfg["eod_exit"][:2]) * 60 + int(cfg["eod_exit"][3:])
    maxpd = cfg["max_per_day"]
    expire = cfg["touch_expire"]
    tR = cfg["target_R"]
    sb = cfg["stop_basis"]; atr_mult = cfg["atr_mult"]; lb = cfg["swing_lookback"]
    pull = cfg["pull_level"]; bias_on = cfg["bias_on"]
    slope_bars = cfg["slope_bars"]; resume_atr = cfg["resume_atr"]
    atr_floor = cfg["atr_pct_floor"]; cost_r = cfg["cost_r"]
    windows = None
    if cfg["tod_windows"]:
        windows = [(int(a[:2]) * 60 + int(a[3:]), int(b[:2]) * 60 + int(b[3:]))
                   for a, b in cfg["tod_windows"]]

    trades = []
    bias = 0; touched = 0; touch_dir = 0; since_touch = 0
    trades_today = 0
    cur_day = None
    i = 0
    while i < n:
        day = dates[i]
        if day != cur_day:
            cur_day = day; bias = 0; touched = 0; since_touch = 0; trades_today = 0
        if not np.isfinite(vwap[i]) or not np.isfinite(ema[i]) or not np.isfinite(atr[i]):
            i += 1; continue
        close = c[i]; vw = vwap[i]; em = ema[i]

        # --- bias update (persistent, flips on confirmation) ---
        above_b = (close > vw) and (close > em)
        below_b = (close < vw) and (close < em)
        if bias_on == "vwap":
            above_b = close > vw; below_b = close < vw
        elif bias_on == "ema":
            above_b = close > em; below_b = close < em
        if above_b:
            bias = 1
        elif below_b:
            bias = -1

        # --- pullback touch detection ---
        if pull == "ema":
            touched_now = (bias == 1 and l[i] <= em) or (bias == -1 and h[i] >= em)
        elif pull == "vwap":
            touched_now = (bias == 1 and l[i] <= vw) or (bias == -1 and h[i] >= vw)
        else:  # either
            lo = min(vw, em); hi = max(vw, em)
            touched_now = (bias == 1 and l[i] <= lo) or (bias == -1 and h[i] >= hi)
        if touched_now and bias != 0:
            touched = 1; touch_dir = bias; since_touch = 0
        elif touched:
            since_touch += 1
            if since_touch > expire:
                touched = 0
        if touched and touch_dir != bias:
            touched = 0

        # --- entry trigger: resume beyond EMA9 in bias direction ---
        entry_side = 0
        if (mins[i] < cutoff and trades_today < maxpd and bias != 0):
            ok = touched and touch_dir == bias
            if ok and windows is not None:
                ok = any(a <= mins[i] < b for a, b in windows)
            if ok and slope_bars > 0:
                if i < slope_bars or not np.isfinite(ema[i - slope_bars]):
                    ok = False
                elif bias == 1 and ema[i] <= ema[i - slope_bars]:
                    ok = False
                elif bias == -1 and ema[i] >= ema[i - slope_bars]:
                    ok = False
            if ok and (atr[i] / close) < atr_floor:
                ok = False
            if ok and (atr[i] / close) > cfg["atr_pct_cap"]:
                ok = False
            if ok and cfg["daily_bias"] and np.isfinite(prevc[i]):
                if bias == 1 and close <= prevc[i]:
                    ok = False
                elif bias == -1 and close >= prevc[i]:
                    ok = False
            if ok and cfg["day_trend_min"] > 0 and np.isfinite(dopen[i]) and dopen[i] > 0:
                tmin = cfg["day_trend_min"] * dopen[i]
                if bias == 1 and (close - dopen[i]) < tmin:
                    ok = False
                elif bias == -1 and (dopen[i] - close) < tmin:
                    ok = False
            if ok:
                if cfg["entry_mode"] == "touch":
                    entry_side = bias
                elif cfg["require_resume"] or resume_atr > 0:
                    need = resume_atr * atr[i]
                    if bias == 1 and close > em + need:
                        entry_side = 1
                    elif bias == -1 and close < em - need:
                        entry_side = -1
                else:
                    entry_side = bias

        if entry_side != 0:
            entry = close
            if sb == "atr":
                dist = atr_mult * atr[i]
            else:
                lo_i = max(0, i - lb)
                if bias == 1:
                    dist = entry - np.nanmin(l[lo_i:i + 1])
                else:
                    dist = np.nanmax(h[lo_i:i + 1]) - entry
            if not np.isfinite(dist) or dist <= 0:
                i += 1; continue
            if entry_side == 1:
                stop = entry - dist; target = entry + tR * dist
            else:
                stop = entry + dist; target = entry - tR * dist

            # forward sim same day, conservative (stop before target)
            R = None
            j = i + 1
            while j < n and dates[j] == day:
                if mins[j] >= eod:
                    # exit at close
                    px = c[j]
                    R = (px - entry) / dist if entry_side == 1 else (entry - px) / dist
                    break
                if entry_side == 1:
                    if l[j] <= stop:
                        R = -1.0; break
                    if h[j] >= target:
                        R = tR; break
                else:
                    if h[j] >= stop:
                        R = -1.0; break
                    if l[j] <= target:
                        R = tR; break
                j += 1
            if R is None:
                # ran out of day
                px = c[min(j, n - 1)]
                R = (px - entry) / dist if entry_side == 1 else (entry - px) / dist
            trades.append(dict(date=str(day)[:10], R=float(R - cost_r), side=int(entry_side),
                               entry=float(entry), stop=float(stop),
                               target=float(target), dist=float(dist),
                               minute=int(mins[i]), atr_pct=float(atr[i] / close),
                               grossR=float(R)))
            trades_today += 1
            touched = 0
            # skip ahead past the trade horizon
            i = j
            continue
        i += 1
    return trades


def stats(trades, n_days):
    if not trades:
        return dict(n=0, per_day=0.0, win=0.0, avgR=0.0, PF=0.0, Rmonth=0.0)
    R = np.array([t["R"] for t in trades])
    n = len(R)
    wins = R[R > 0].sum(); losses = -R[R < 0].sum()
    pf = wins / losses if losses > 0 else float("inf")
    months = max(n_days / 21.0, 1e-9)
    return dict(
        n=n,
        per_day=round(n / n_days, 2),
        win=round(100 * (R > 0).mean(), 1),
        avgR=round(float(R.mean()), 4),
        PF=round(float(pf), 3),
        Rmonth=round(float(R.sum() / months), 2),
    )


def prop_eval(trades, risk_pct):
    """Rolling prop eval starting at each trading day. Returns pass rate, median days."""
    if not trades:
        return dict(risk=risk_pct, pass_rate=0.0, median_days=None,
                    fail_dd=0, fail_daily=0, starts=0)
    df = pd.DataFrame(trades)
    df["date"] = pd.to_datetime(df["date"])
    day_R = df.groupby("date")["R"].apply(list).sort_index()
    days = list(day_R.index)
    per_trade = PROP["size"] * risk_pct / 100.0
    results = []
    for s in range(len(days)):
        equity = 0.0; peak = 0.0; passed = False; failed = None; nd = 0
        for k in range(s, min(len(days), s + PROP["max_horizon_days"])):
            day_pnl = 0.0
            for R in day_R.iloc[k]:
                eq = equity + R * per_trade
                # trailing DD from peak (intraday)
                if eq - max(peak, equity) <= -PROP["trailing_dd"]:
                    equity = eq; failed = "DD"; break
                equity = eq
                peak = max(peak, equity)
                day_pnl += R * per_trade
                if day_pnl <= -PROP["daily_breaker"]:
                    break  # stop trading for the day (breaker)
                if equity >= PROP["target"]:
                    passed = True; break
            if passed:
                nd = k - s + 1; break
            if failed:
                nd = k - s + 1; break
            if day_pnl <= -PROP["daily_loss"]:
                failed = "DAILY"; nd = k - s + 1; break
        results.append((passed, failed, nd))
    npass = sum(1 for p, f, d in results if p)
    ndd = sum(1 for p, f, d in results if f == "DD")
    ndaily = sum(1 for p, f, d in results if f == "DAILY")
    days_pass = [d for p, f, d in results if p]
    return dict(
        risk=risk_pct,
        pass_rate=round(100 * npass / len(results), 1),
        median_days=(float(np.median(days_pass)) if days_pass else None),
        fail_dd=ndd, fail_daily=ndaily, starts=len(results),
    )


def run_one(data_path, name, cfg):
    df = load(data_path)
    c = dict(BASE); c.update(cfg)
    d = session_features(df, c)
    n_days = d["day"].nunique()
    trades = simulate(d, c)
    st = stats(trades, n_days)
    pe = [prop_eval(trades, r) for r in (0.25, 0.5, 1.0)]
    return dict(name=name, cfg={k: v for k, v in c.items()},
                metrics=st, prop=pe, n_days=n_days)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    label = os.path.basename(args.data)
    variants = VARIANTS if args.all else VARIANTS[:1]
    out = {"data": label, "results": []}
    print(f"\n=== {label} ===")
    hdr = (f"{'variant':<26} {'n':>6} {'/day':>5} {'win%':>5} {'avgR':>7} {'PF':>6} {'R/mo':>8}"
           f" | pass% 0.25/0.5/1.0 (med days @0.5)")
    print(hdr); print("-" * len(hdr))
    for name, cfg in variants:
        r = run_one(args.data, name, cfg)
        m = r["metrics"]; p = r["prop"]
        print(f"{name:<26} {m['n']:>6} {m['per_day']:>5} {m['win']:>5} "
              f"{m['avgR']:>7} {m['PF']:>6} {m['Rmonth']:>8} | "
              f"{p[0]['pass_rate']:>4}/{p[1]['pass_rate']:>4}/{p[2]['pass_rate']:>4} "
              f"({str(p[1]['median_days']):>4})")
        out["results"].append(r)
    outfile = "/tmp/opencode/agent_C_result.json"
    existing = {}
    if os.path.exists(outfile):
        try:
            existing = json.load(open(outfile))
        except Exception:
            existing = {}
    existing[label] = out
    json.dump(existing, open(outfile, "w"), indent=2)
    print(f"\nsaved -> {outfile}")


if __name__ == "__main__":
    main()
