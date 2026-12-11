#!/usr/bin/env python
"""
Agent AS -- TRUE OUT-OF-SAMPLE HOLDOUT on NQ (2024-07 .. 2025-01).

The IS set (2025-01..2026-10) and the "OOS" set (2022-01..2024-07) were BOTH
used by prior agents to search/tune.  The window 2024-07..2025-01 was never
touched by anyone -> it is the only true holdout.

This script re-runs FOUR already-validated strategies with their FROZEN configs
(no re-optimisation whatsoever) on IS / OOS / HOLDOUT and reports:
  n, tr/day, win%, NET avgR, PF, R/mo, t  (+ halves, months, cost 0.5/1/2)
plus the holdout period's character (trend-vs-chop, ATR vol proxy).

Strategies (AS-IS):
  AH : 3m FVG-continuation + vol-regime gate + daily brake
  J  : 15m FVG-continuation
  X  : 5m order block, 50% CE, TP 2R
  v3 : 1h 40-bar range breakout (long bias), SL bar-extreme-0.2ATR, trail 2R, max 20 bars
"""
import json
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode")
import agent_AH_fvg_plus as AHm  # noqa: E402
import agent_J_fvg as Jm          # noqa: E402
import agent_X_orderblock as Xm   # noqa: E402
import agent_AJ_portfolio as AJm  # noqa: E402

RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
PATHS = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLDOUT_2024H2": "/tmp/opencode/duka_nq_2024H2.pkl",
}


# ------------------------------------------------------------------ data meta
def load_1m(path):
    return AJm.load_1m(path)  # UTC -> America/New_York, ohlcv float


def rth_days(path):
    """Canonical RTH trading days (Mon-Fri, >=4 RTH bars)."""
    df = load_1m(path)
    hm = df.index.hour * 60 + df.index.minute
    m = (hm >= RTH_LO) & (hm < RTH_HI) & (df.index.dayofweek < 5)
    sub = df.index[m]
    cnt = pd.Series(1, index=sub.normalize()).groupby(level=0).sum()
    return sorted(str(d.date()) for d, k in cnt.items() if k >= 4)


def period_char(path):
    """Trend-vs-chop + vol profile of a period (RTH only)."""
    df = load_1m(path)
    hm = df.index.hour * 60 + df.index.minute
    rth = df[(hm >= RTH_LO) & (hm < RTH_HI) & (df.index.dayofweek < 5)]
    d = rth.resample("1D").agg(open=("open", "first"), high=("high", "max"),
                               low=("low", "min"), close=("close", "last")).dropna()
    c = d["close"].values
    ret = pd.Series(c).pct_change().dropna()
    # daily true range / ATR14
    pc = np.empty_like(c); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(d["high"].values - d["low"].values,
                    np.maximum(np.abs(d["high"].values - pc), np.abs(d["low"].values - pc)))
    atr_d = pd.Series(tr).ewm(alpha=1 / 14.0, adjust=False).mean()
    # 15m ATR14
    tf15 = (rth.resample("15min").agg(open=("open", "first"), high=("high", "max"),
                                      low=("low", "min"), close=("close", "last")).dropna())
    h15, l15, c15 = tf15["high"].values, tf15["low"].values, tf15["close"].values
    pc15 = np.empty_like(c15); pc15[0] = c15[0]; pc15[1:] = c15[:-1]
    tr15 = np.maximum(h15 - l15, np.maximum(np.abs(h15 - pc15), np.abs(l15 - pc15)))
    atr15 = pd.Series(tr15).ewm(alpha=1 / 14.0, adjust=False).mean()
    # efficiency ratio: net move / sum abs move (1=trend, 0=chop)
    diff = np.diff(c)
    er = abs(c[-1] - c[0]) / (np.abs(diff).sum() + 1e-12)
    # lag-1 autocorr of daily returns
    ac1 = float(pd.Series(ret.values).autocorr(1)) if len(ret) > 3 else 0.0
    rets = ret.values
    ann_vol = float(np.std(rets) * np.sqrt(252) * 100)
    px = float(np.mean(c))
    return dict(
        n_days=int(len(d)),
        price_mean=round(px, 1),
        mean_daily_atr14_pts=round(float(atr_d.mean()), 1),
        mean_daily_atr14_pct=round(100.0 * float(atr_d.mean()) / px, 3),
        mean_daily_range_pts=round(float(d["high"].sub(d["low"]).mean()), 1),
        mean_daily_range_pct=round(100.0 * float(d["high"].sub(d["low"]).mean()) / px, 3),
        mean_15m_atr14_pts=round(float(atr15.mean()), 2),
        mean_15m_atr14_pct=round(100.0 * float(atr15.mean()) / px, 3),
        ann_vol_pct=round(ann_vol, 1),
        pct_up_days=round(100.0 * float((rets > 0).mean()), 1),
        efficiency_ratio=round(float(er), 3),
        daily_ret_autocorr1=round(ac1, 3),
        net_move_pts=round(float(c[-1] - c[0]), 0),
        trend_vs_chop=("trend" if er > 0.20 else ("chop" if er < 0.10 else "mixed")),
    )


# ------------------------------------------------------------------ metrics
def metrics(R, n_days):
    R = np.asarray(R, float)
    if len(R) == 0:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    wins, losses = R[R > 0], R[R <= 0]
    pf = float(wins.sum() / -losses.sum()) if losses.sum() < 0 else float("inf")
    t = float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12)) if len(R) > 2 else 0.0
    return dict(n=int(len(R)), tpd=round(len(R) / max(n_days, 1), 3),
                win=round(100.0 * float((R > 0).mean()), 1),
                avgR=round(float(R.mean()), 4), PF=round(pf, 2) if np.isfinite(pf) else None,
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(t, 2))


def halves(trades, days):
    days = sorted(days)
    mid = len(days) // 2
    h1, h2 = set(days[:mid]), set(days[mid:])
    t1 = [t for t in trades if t["date"] in h1]
    t2 = [t for t in trades if t["date"] in h2]
    return {"H1": metrics([t["R"] for t in t1], len(h1)),
            "H2": metrics([t["R"] for t in t2], len(h2))}


def months(trades):
    bym = {}
    for t in trades:
        bym.setdefault(t["date"][:7], []).append(t["R"])
    out = {}
    for m, R in sorted(bym.items()):
        out[m] = metrics(R, 21)
    pos = sum(1 for m, mm in out.items() if mm["avgR"] > 0)
    return {"n_months": len(out), "n_positive": pos, "by_month": out}


# ------------------------------------------------------------------ strategies
def cfg_ah():
    c = dict(AHm.BASE)
    try:
        d = json.load(open("/tmp/opencode/agent_AH_result.json"))
        c.update(d["best_config"])
    except Exception:
        c.update(dict(tf="3m", vol_gate=True, daily_stop_R=2.5))
    return c


def cfg_j():
    c = dict(Jm.DEFAULT)
    try:
        d = json.load(open("/tmp/opencode/agent_J_result.json"))
        c.update(d["config"])
    except Exception:
        c.update(dict(tf="15m", entry_lvl="mid", min_gap_atr=0.35))
    return c


X_CFG = Xm.cfg(tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
               disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
               entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
               sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
               cost_points=1.0)


def trades_ah(path):
    tr, _ = AHm.run(path, cfg_ah())
    return [dict(date=t["date"], R=float(t["R"])) for t in tr]


def trades_j(path):
    tr, _ = Jm.run(path, cfg_j()["tf"], cfg_j())
    return [dict(date=t["date"], R=float(t["R"])) for t in tr]


def trades_x(path):
    tr, _ = Xm.run(path, X_CFG["tf"], X_CFG)
    return [dict(date=t["date"], R=float(t["R"])) for t in tr]


def trades_v3(path):
    d = AJm.sleeve_v3(load_1m(path))
    return [dict(date=str(pd.Timestamp(ts).date()), R=float(r))
            for ts, r in zip(d["entry_ts"], d["R"])]


def cost_avgR(name, path, cost):
    """Re-run at a given cost (points)."""
    if name == "AH":
        c = cfg_ah(); c["cost_points"] = cost
        tr, _ = AHm.run(path, c)
        return round(float(np.mean([t["R"] for t in tr])), 4), len(tr)
    if name == "J":
        c = cfg_j(); c["cost_points"] = cost
        tr, _ = Jm.run(path, c["tf"], c)
        return round(float(np.mean([t["R"] for t in tr])), 4), len(tr)
    if name == "X":
        c = dict(X_CFG); c["cost_points"] = cost
        tr, _ = Xm.run(path, c["tf"], c)
        return round(float(np.mean([t["R"] for t in tr])), 4), len(tr)
    if name == "v3":
        d = AJm.sleeve_v3(load_1m(path))
        rc = AJm.reapply_cost(d, cost)
        return round(float(rc["R"].mean()), 4), len(rc)
    raise ValueError(name)


STRATS = {"AH": trades_ah, "J": trades_j, "X": trades_x, "v3": trades_v3}


# ------------------------------------------------------------------ main
def main():
    t0 = time.time()
    result = {"generated": pd.Timestamp.utcnow().isoformat(),
              "holdout_file": PATHS["HOLDOUT_2024H2"],
              "engine": ("no look-ahead; fills on bars AFTER signal; gap-through "
                         "fills at OPEN; bar hits stop+target => STOP first; one "
                         "position at a time (except v3 as-validated); cost 1.0 NQ pt "
                         "(0.5/2.0 reported); RTH 09:30-16:00 ET."),
              "design": ("IS set and 'OOS' set were both used for search by prior "
                         "agents -> neither is truly out-of-sample. The window "
                         "2024-07..2025-01 was never tested by anyone = TRUE HOLDOUT."),
              "periods": {}, "strategies": {}, "period_character": {}}

    print("Computing period character ...", flush=True)
    for pname, path in PATHS.items():
        result["period_character"][pname] = period_char(path)
        print(f"  {pname}: {result['period_character'][pname]}", flush=True)

    days_by_period = {p: rth_days(path) for p, path in PATHS.items()}
    print("\nRTH days:", {p: len(d) for p, d in days_by_period.items()}, flush=True)
    result["rth_days"] = {p: len(d) for p, d in days_by_period.items()}

    for name, fn in STRATS.items():
        entry = {}
        print(f"\n===== {name} =====", flush=True)
        for pname, path in PATHS.items():
            days = days_by_period[pname]
            tr = fn(path)
            while len(tr) and tr[0]["date"] is None:
                tr.pop(0)
            R = [t["R"] for t in tr]
            m = metrics(R, len(days))
            h = halves(tr, days)
            mo = months(tr)
            costs = {}
            for cc in (0.5, 1.0, 2.0):
                a, n = cost_avgR(name, path, cc)
                costs[str(cc)] = dict(avgR=a, n=n)
            entry[pname] = dict(full=m, halves=h, months=mo, cost=costs)
            print(f"  [{pname:16}] n={m['n']:>4} {m['tpd']:.2f}/d win{m['win']:>5.1f}% "
                  f"avgR={m['avgR']:>7.4f} PF={m['PF']} Rm={m['Rm']:>7.2f} t={m['t']:>5.2f} | "
                  f"H1={h['H1']['avgR']:>7.3f} H2={h['H2']['avgR']:>7.3f} | "
                  f"posmonths={mo['n_positive']}/{mo['n_months']} | "
                  f"cost .5/1/2={costs['0.5']['avgR']}/{costs['1.0']['avgR']}/{costs['2.0']['avgR']}",
                  flush=True)
        result["strategies"][name] = entry

    # ---- verdicts
    def g(name, p, k):
        return result["strategies"][name][p]["full"][k]

    verdicts = {}
    for name in STRATS:
        isr, oosr, hol = g(name, "IS_2025_2026", "avgR"), g(name, "OOS_2022_2024", "avgR"), g(name, "HOLDOUT_2024H2", "avgR")
        ispf, oospf, holpf = g(name, "IS_2025_2026", "PF"), g(name, "OOS_2022_2024", "PF"), g(name, "HOLDOUT_2024H2", "PF")
        holt = g(name, "HOLDOUT_2024H2", "t")
        if hol <= 0:
            v = "COLLAPSE/SIGN-FLIP"
        elif hol < 0.05:
            v = "collapsed-to-noise"
        elif hol < 0.5 * min(isr, oosr):
            v = "degraded (>50% drop)"
        else:
            v = "holds"
        verdicts[name] = dict(IS_avgR=isr, OOS_avgR=oosr, HOLDOUT_avgR=hol,
                              IS_PF=ispf, OOS_PF=oospf, HOLDOUT_PF=holpf,
                              HOLDOUT_t=holt, verdict=v)
        print(f"\nVERDICT {name}: IS {isr} -> OOS {oosr} -> HOLDOUT {hol}  => {v}")

    result["verdicts"] = verdicts
    result["runtime_sec"] = round(time.time() - t0, 1)
    with open("/tmp/opencode/agent_AS_result.json", "w") as f:
        json.dump(result, f, indent=2, default=lambda o: o.item() if hasattr(o, "item") else str(o))
    print(f"\nSaved -> /tmp/opencode/agent_AS_result.json  ({result['runtime_sec']}s)")


if __name__ == "__main__":
    main()
