#!/usr/bin/env python
"""
Agent H — "KILL-ZONE timing + a simple trigger" on NQ/MNQ.

Question: does TIME alone carry edge? Restrict a simple first-signal to an ICT
kill zone (London 02:00-05:00 ET, NY AM 08:30-11:00, Silver Bullet 10:00-11:00,
Power Hour 15:00-16:00) and see whether it is positive in BOTH regimes.

Triggers inside each zone:
  (a) break  : first close beyond the zone-open price (+/- buffer*ATR)
  (b) fvg    : first 3-candle fair-value gap after the zone open (enter on close)
  (c) vwap   : first session-VWAP reclaim/reject in the zone
  (d) firstcandle : direction of the first candle of the zone

SL = atr_mult * ATR14 (small), TP = target_R * SL. ONE position, conservative
(stop checked before target). EOD flat. Controls = SAME trigger, anchored at the
09:30 RTH open but allowed ALL DAY (to isolate whether the kill zone adds edge).

Run:
  python agent_H_killzone.py --data /tmp/opencode/duka_nq_1m.pkl --all
  python agent_H_killzone.py --data /tmp/opencode/duka_nq_2022_2024.pkl --all
"""
import argparse
import json
import os

import numpy as np
import pandas as pd

BASE = dict(
    trigger="break",       # break | fvg | vwap | firstcandle
    window=None,           # (start,end) ET "HH:MM" or None = all day (control)
    anchor=None,           # anchor "HH:MM"; defaults to window start / 09:30
    buffer_atr=0.10,       # break buffer as fraction of ATR
    atr_mult=1.0,          # 1R = atr_mult * ATR14
    tf=1,                  # bar timeframe (minutes)
    target_R=2.0,          # TP = target_R * 1R
    eod="15:55",           # flat time ET
    entry_cutoff="15:45",  # no entries after
    max_per_day=1,
    cost_r=0.05,           # round-turn cost as fraction of 1R
    rth_open="09:30",
    rth_close="16:00",
    allow_longs=True,
    allow_shorts=True,
)

NYAM = ("08:30", "11:00")
SILVER = ("10:00", "11:00")
LONDON = ("02:00", "05:00")
POWER = ("15:00", "16:00")

VARIANTS = [
    # --- kill-zone conditioned ---
    ("kz_nyam_break",        dict(window=NYAM, trigger="break")),
    ("kz_nyam_break_atr5",   dict(window=NYAM, trigger="break", atr_mult=0.5)),
    ("kz_silver_break",      dict(window=SILVER, trigger="break")),
    ("kz_london_break",      dict(window=LONDON, trigger="break")),
    ("kz_power_break",       dict(window=POWER, trigger="break")),
    ("kz_nyam_break5m",      dict(window=NYAM, trigger="break", tf=5)),
    ("kz_nyam_fvg",          dict(window=NYAM, trigger="fvg")),
    ("kz_silver_fvg",        dict(window=SILVER, trigger="fvg")),
    ("kz_nyam_vwap",         dict(window=NYAM, trigger="vwap")),
    ("kz_nyam_firstcandle",  dict(window=NYAM, trigger="firstcandle")),
    # --- controls: same trigger, all day from the RTH open ---
    ("ctrl_break",           dict(window=None, trigger="break", anchor="09:30")),
    ("ctrl_fvg",             dict(window=None, trigger="fvg", anchor="09:30")),
    ("ctrl_vwap",            dict(window=None, trigger="vwap", anchor="09:30")),
    ("ctrl_firstcandle",     dict(window=None, trigger="firstcandle", anchor="09:30")),
    # --- refinement batch (direction / cost / target / frequency) ---
    ("r_nyam_break_long",    dict(window=NYAM, trigger="break", allow_shorts=False)),
    ("r_nyam_firstc_long",   dict(window=NYAM, trigger="firstcandle", allow_shorts=False)),
    ("r_london_break_long",  dict(window=LONDON, trigger="break", allow_shorts=False)),
    ("r_nyam_fvg_long",      dict(window=NYAM, trigger="fvg", allow_shorts=False)),
    ("r_nyam_break_nocost",  dict(window=NYAM, trigger="break", cost_r=0.0)),
    ("r_nyam_break_3R",      dict(window=NYAM, trigger="break", target_R=3.0)),
    ("r_nyam_break_2pd",     dict(window=NYAM, trigger="break", max_per_day=2)),
]

PROP = dict(size=50_000, target=3_000, trailing_dd=2_000,
            daily_loss=1_000, daily_breaker=800, max_horizon_days=60)


def to_min(hhmm):
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def load(path, tf=1):
    df = pd.read_pickle(path)
    df.index = pd.to_datetime(df.index, utc=True).tz_convert("America/New_York")
    df = df[~df.index.duplicated(keep="first")].sort_index()
    if tf > 1:
        df = (df.resample(f"{tf}min")
                .agg({"open": "first", "high": "max", "low": "min",
                      "close": "last", "volume": "sum"})
                .dropna())
    return df


def build(df):
    t = df.index
    mins = t.hour * 60 + t.minute
    # futures session anchored at 18:00 ET of the prior evening
    sess = (t - pd.Timedelta(hours=18)).normalize()
    tp = (df["high"] + df["low"] + df["close"]) / 3.0
    pv = (tp * df["volume"]).groupby(sess).cumsum()
    vv = df["volume"].groupby(sess).cumsum().replace(0, np.nan)
    pc = df["close"].shift(1)
    tr = pd.concat([df["high"] - df["low"],
                    (df["high"] - pc).abs(),
                    (df["low"] - pc).abs()], axis=1).max(axis=1)
    out = df.copy()
    out["sess"] = sess.values
    out["vwap"] = (pv / vv).values
    out["atr"] = tr.rolling(14, min_periods=14).mean().values
    out["mins"] = mins.values
    return out


def simulate(df, cfg):
    o = df["open"].to_numpy(); h = df["high"].to_numpy()
    l = df["low"].to_numpy(); c = df["close"].to_numpy()
    vwap = df["vwap"].to_numpy(); atr = df["atr"].to_numpy()
    mins = df["mins"].to_numpy(); sess = df["sess"].to_numpy()
    n = len(df)

    trig = cfg["trigger"]
    win = cfg["window"]
    if win is not None:
        ws, we = to_min(win[0]), to_min(win[1])
        active_from = ws
    else:
        # all-day control: anchor at the RTH open, run until the RTH close.
        # (a bare `m >= anchor` would wrongly include the evening of the same
        #  session, because the session starts at 18:00 ET and the clock wraps.)
        ws = None
        we = to_min(cfg["rth_close"])
        active_from = to_min(cfg["anchor"] or cfg["rth_open"])
    cutoff = to_min(cfg["entry_cutoff"]); eod = to_min(cfg["eod"])
    buf_atr = cfg["buffer_atr"]; am = cfg["atr_mult"]; tR = cfg["target_R"]
    cost_r = cfg["cost_r"]; maxpd = cfg["max_per_day"]
    allow_l = cfg["allow_longs"]; allow_s = cfg["allow_shorts"]

    trades = []
    cur = None
    day_trades = 0
    zone_open = None
    zone_started = False
    prev_side = 0
    fired = False

    i = 0
    while i < n:
        s = sess[i]
        if s != cur:
            cur = s; day_trades = 0; zone_open = None
            zone_started = False; prev_side = 0; fired = False

        m = mins[i]
        in_zone = (m >= active_from) and (we is None or m < we)
        ok_atr = np.isfinite(atr[i]) and atr[i] > 0
        ok_vwap = np.isfinite(vwap[i])

        # mark zone start / zone-open price + first candle direction
        side = 0
        if in_zone and not zone_started:
            zone_started = True
            zone_open = o[i]
            if trig == "firstcandle":
                if c[i] > o[i]:
                    side = 1
                elif c[i] < o[i]:
                    side = -1
                fired = True   # only one chance (the first candle)

        if in_zone and not fired and ok_atr:
            if trig == "break" and zone_open is not None:
                buf = buf_atr * atr[i]
                if c[i] > zone_open + buf:
                    side = 1
                elif c[i] < zone_open - buf:
                    side = -1
            elif trig == "fvg" and i >= 2:
                if l[i] > h[i - 2]:
                    side = 1
                elif h[i] < l[i - 2]:
                    side = -1
            elif trig == "vwap" and ok_vwap and prev_side != 0:
                now_side = 1 if c[i] > vwap[i] else (-1 if c[i] < vwap[i] else 0)
                if prev_side < 0 and now_side > 0:
                    side = 1
                elif prev_side > 0 and now_side < 0:
                    side = -1

        # update vwap side tracking (for next bar)
        if in_zone and ok_vwap:
            prev_side = 1 if c[i] > vwap[i] else (-1 if c[i] < vwap[i] else 0)

        if side == 1 and not allow_l:
            side = 0
        elif side == -1 and not allow_s:
            side = 0

        if side != 0 and day_trades < maxpd and m <= cutoff:
            fired = True
            entry = c[i]
            dist = am * atr[i]
            if np.isfinite(dist) and dist > 0:
                if side == 1:
                    stop = entry - dist; target = entry + tR * dist
                else:
                    stop = entry + dist; target = entry - tR * dist
                R = None
                j = i + 1
                while j < n and sess[j] == cur:
                    if mins[j] >= eod:
                        px = c[j]
                        R = (px - entry) / dist if side == 1 else (entry - px) / dist
                        break
                    if side == 1:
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
                    px = c[min(j, n - 1)]
                    R = (px - entry) / dist if side == 1 else (entry - px) / dist
                trades.append(dict(date=str(s)[:10], R=float(R - cost_r), grossR=float(R),
                                   side=int(side), minute=int(m),
                                   atr_pct=float(atr[i] / c[i])))
                day_trades += 1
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
    return dict(n=n, per_day=round(n / n_days, 2),
                win=round(100 * (R > 0).mean(), 1),
                avgR=round(float(R.mean()), 4), PF=round(float(pf), 3),
                Rmonth=round(float(R.sum() / months), 2))


def prop_eval(trades, risk_pct):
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
                if eq - max(peak, equity) <= -PROP["trailing_dd"]:
                    equity = eq; failed = "DD"; break
                equity = eq
                peak = max(peak, equity)
                day_pnl += R * per_trade
                if day_pnl <= -PROP["daily_breaker"]:
                    break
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
    return dict(risk=risk_pct, pass_rate=round(100 * npass / len(results), 1),
                median_days=(float(np.median(days_pass)) if days_pass else None),
                fail_dd=ndd, fail_daily=ndaily, starts=len(results))


def run_one(data_path, name, cfg):
    c = dict(BASE); c.update(cfg)
    df = build(load(data_path, c["tf"]))
    n_days = pd.Series(df["sess"]).nunique()
    trades = simulate(df, c)
    st = stats(trades, n_days)
    pe = [prop_eval(trades, r) for r in (0.25, 0.5, 0.75)]
    return dict(name=name, cfg={k: v for k, v in c.items()},
                metrics=st, prop=pe, n_days=int(n_days))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--only", default=None)
    args = ap.parse_args()
    label = os.path.basename(args.data)
    variants = VARIANTS if args.all else VARIANTS[:1]
    if args.only:
        variants = [v for v in VARIANTS if v[0] == args.only]
    out = {"data": label, "results": []}
    print(f"\n=== {label} ===")
    hdr = (f"{'variant':<22} {'n':>6} {'/day':>5} {'win%':>5} {'avgR':>7} {'PF':>6} {'R/mo':>8}"
           f" | pass% 0.25/0.5/0.75 (med d @0.5)")
    print(hdr); print("-" * len(hdr))
    for name, cfg in variants:
        r = run_one(args.data, name, cfg)
        m = r["metrics"]; p = r["prop"]
        print(f"{name:<22} {m['n']:>6} {m['per_day']:>5} {m['win']:>5} "
              f"{m['avgR']:>7} {m['PF']:>6} {m['Rmonth']:>8} | "
              f"{p[0]['pass_rate']:>5}/{p[1]['pass_rate']:>4}/{p[2]['pass_rate']:>4} "
              f"({str(p[1]['median_days']):>4})")
        out["results"].append(r)
    outfile = "/tmp/opencode/agent_H_result.json"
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
