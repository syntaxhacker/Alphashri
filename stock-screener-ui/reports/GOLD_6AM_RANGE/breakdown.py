"""Directional / structural breakdowns for the 6-7am ET sweep -> midpoint rule.

Answers: longs vs shorts, by year, by depth, by entry hour, and what happens if you
hold to the opposite side of the range instead of exiting at the midpoint.

    .venv/bin/python reports/GOLD_6AM_RANGE/breakdown.py
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_report as g          # noqa: E402
import dukascopy_check as dc         # noqa: E402

SPREAD = 0.30   # round-trip XAUUSD, USD


def net_stats(trades, spread=SPREAD):
    """Stats in R, gross and net of a fixed cost measured against each trade's own risk."""
    if not trades:
        return dict(n=0)
    r = np.array([x["r"] for x in trades])
    rk = np.array([x["risk"] for x in trades])
    net = r - spread / rk
    s = g.stats(trades)
    s["pfnet"] = (net[net > 0].sum() / -net[net <= 0].sum()) if (net <= 0).any() else float("inf")
    s["totnet"] = net.sum()
    s["medrisk"] = float(np.median(rk))
    return s


def hold_path(t):
    """Outcome of the same trade held to the opposite side instead of the midpoint.

    Returns (r_mid_reached, r_hold) where r_hold = +R to the opposite side, or -1 if
    the stop is taken first.
    """
    side, e, stop, mid = t["side"], t["entry"], t["stop"], t["mid"]
    opp = t["hi"] if side == "LONG" else t["lo"]
    risk = t["risk"]
    fwd = t["reg"][t["reg"].index > t["entry_ts"]]
    hit_mid = False
    for _, b in fwd.iterrows():
        h, l = float(b["High"]), float(b["Low"])
        if side == "LONG":
            if l <= stop:
                return hit_mid, -1.0, False
            if not hit_mid and h >= mid:
                hit_mid = True
            if h >= opp:
                return hit_mid, (opp - e) / risk, True
        else:
            if h >= stop:
                return hit_mid, -1.0, False
            if not hit_mid and l <= mid:
                hit_mid = True
            if l <= opp:
                return hit_mid, (e - opp) / risk, True
    return hit_mid, 0.0, False          # still open at the close -> flat


def report(tag, trades, show_trades=False):
    if not trades:
        print(f"\n{tag}: no trades")
        return
    print(f"\n{'='*96}\n{tag}   n={len(trades)}\n{'='*96}")
    print(f"{'bucket':26} {'n':>4} {'win':>6} {'PFgr':>6} {'PFnet':>6} {'totRnet':>8} {'avgR':>6} {'medRisk':>8}")
    for lbl, sub in [("ALL", trades),
                     ("LONG  (swept the low)", [x for x in trades if x["side"] == "LONG"]),
                     ("SHORT (swept the high)", [x for x in trades if x["side"] == "SHORT"])]:
        s = net_stats(sub)
        if not s["n"]:
            continue
        print(f"{lbl:26} {s['n']:4d} {s['win']:5.1f}% {s['pfr']:6.2f} {s['pfnet']:6.2f} "
              f"{s['totnet']:+8.1f} {s['avgr']:+6.2f} {s['medrisk']:8.2f}")

    print(f"\n  by direction x year:")
    years = sorted({x["date"][:4] for x in trades})
    for y in years:
        for sd in ("LONG", "SHORT"):
            sub = [x for x in trades if x["date"].startswith(y) and x["side"] == sd]
            if not sub:
                continue
            s = net_stats(sub)
            print(f"    {y} {sd:5s}            {s['n']:4d} {s['win']:5.1f}% {s['pfr']:6.2f} "
                  f"{s['pfnet']:6.2f} {s['totnet']:+8.1f} {s['avgr']:+6.2f}")

    print(f"\n  by entry hour (ET):")
    for h0 in range(7, 16, 2):
        sub = [x for x in trades if h0 <= x["entry_ts"].hour < h0 + 2]
        if len(sub) < 8:
            continue
        s = net_stats(sub)
        print(f"    {h0:02d}:00-{h0+2:02d}:00          {s['n']:4d} {s['win']:5.1f}% {s['pfr']:6.2f} "
              f"{s['pfnet']:6.2f} {s['totnet']:+8.1f} {s['avgr']:+6.2f}")

    print(f"\n  by sweep-depth tercile:")
    ds = sorted(trades, key=lambda x: x["depth_R"])
    for i, part in enumerate(np.array_split(ds, 3)):
        if len(part) == 0:
            continue
        s = net_stats(list(part))
        print(f"    T{i+1} depth {part[0]['depth_R']:.2f}-{part[-1]['depth_R']:.2f}R   {s['n']:4d} "
              f"{s['win']:5.1f}% {s['pfr']:6.2f} {s['pfnet']:6.2f} {s['totnet']:+8.1f} {s['avgr']:+6.2f}")

    # ---- hold to the opposite side ----
    mids, holds, reached_opp = [], [], []
    for t in trades:
        hm, rh, ro = hold_path(t)
        mids.append(hm)
        holds.append(rh)
        reached_opp.append(ro)
    mids, holds = np.array(mids), np.array(holds)
    risk = np.array([x["risk"] for x in trades])
    hold_net = holds - SPREAD / risk
    mid_net = np.array([x["r"] for x in trades]) - SPREAD / risk
    print(f"\n  exit comparison (same entries, same stops):")
    print(f"    exit at midpoint        total R net {mid_net.sum():+8.1f}   PF(R) net "
          f"{(mid_net[mid_net>0].sum()/-mid_net[mid_net<=0].sum()):5.2f}")
    print(f"    hold to opposite side   total R net {hold_net.sum():+8.1f}   PF(R) net "
          f"{(hold_net[hold_net>0].sum()/-hold_net[hold_net<=0].sum()):5.2f}")
    print(f"    of trades that reached the mid, {100*sum(1 for a,b in zip(mids,reached_opp) if a and b)/max(1,sum(mids)):.1f}% "
          f"went on to the opposite side")
    print(f"    stopped before mid: {100*(~mids).mean():.1f}% of trades")

    if show_trades:
        print(f"\n    {'date':12} {'side':5} {'entry@':>6} {'entry':>9} {'mid':>9} {'opp':>9} "
              f"{'R@mid':>7} {'R@opp':>7} {'outcome'}")
        for t, hm, rh, ro in zip(trades, mids, holds, reached_opp):
            opp = t["hi"] if t["side"] == "LONG" else t["lo"]
            print(f"    {t['date']:12} {t['side']:5} {t['entry_ts'].strftime('%H:%M')} "
                  f"{t['entry']:9.2f} {t['mid']:9.2f} {opp:9.2f} "
                  f"{(t['r'] if hm else -1.0):+7.2f} {rh:+7.2f}  "
                  f"{'mid hit' if hm else 'stopped'} / {'reached opp' if ro else ('stopped' if rh<0 else 'open')}")


if __name__ == "__main__":
    print("\n################ 3.8 YEARS, XAUUSD 1-MINUTE (Dukascopy) ################")
    d1 = dc.load_duka()
    report("ALL (reclaim >=10%)", g.backtest(d1, "NONE", None, "mid"))

    print("\n\n################ SAME 3.8 YEARS, reclaim >=15% ################")
    report("ALL (reclaim >=15%)", g.backtest(d1, "NONE", None, "mid", min_reclaim_R=0.15))

    print("\n\n################ OCTOBER 2026, GC=F 5-MINUTE ################")
    df5 = g.load()
    oct5 = df5[(df5.index >= "2026-10-01") & (df5.index < "2026-11-01")]
    report("OCTOBER (5m, your rule)", g.backtest(oct5, "NONE", None, "mid"), show_trades=True)

    print("\n\n################ FULL 60 DAYS, GC=F 5-MINUTE ################")
    report("60d 5m (your rule)", g.backtest(df5, "NONE", None, "mid"), show_trades=True)
