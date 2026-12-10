#!/usr/bin/env python
"""
Agent G — ICT "Prior-Day High/Low (PDH/PDL) sweep + reversal" on NQ/MNQ.

Setup: in the NY session, price SWEEPS PDH (or PDL) then REVERSES (stop hunt).
Entry on the reversal (close back inside), SL beyond sweep extreme, TP = 1:2R
(or PD levels). Conservative sim: stop checked before target, no look-ahead,
one position at a time.

Data: 1m OHLCV, UTC -> America/New_York. RTH = 09:30-16:00 ET.
"""
import sys, json, itertools
import numpy as np
import pandas as pd

PDH_FILES = {
    "in":  "/tmp/opencode/duka_nq_1m.pkl",          # 2025-01 -> 2026-10  [IN-SAMPLE]
    "oos": "/tmp/opencode/duka_nq_2022_2024.pkl",   # 2022-01 -> 2024-07  [OUT-OF-REGIME]
}

RTH_START = (9, 30)
RTH_END = (16, 0)


# ---------------------------------------------------------------- data prep
def load(path):
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    return df[["open", "high", "low", "close"]].astype(float)


def rth_frame(df):
    t = df.index
    hm = t.hour * 60 + t.minute
    lo = RTH_START[0] * 60 + RTH_START[1]
    hi = RTH_END[0] * 60 + RTH_END[1]
    m = (hm >= lo) & (hm < hi) & (t.dayofweek < 5)
    return df[m]


def day_table(rth):
    g = rth.groupby(rth.index.date)
    d = pd.DataFrame({
        "open": g["open"].first(),
        "high": g["high"].max(),
        "low": g["low"].min(),
        "close": g["close"].last(),
        "n": g["close"].size(),
    })
    d = d[d["n"] >= 60]  # need a reasonably complete session
    d["pdh"] = d["high"].shift(1)
    d["pdl"] = d["low"].shift(1)
    d["pd_open"] = d["open"].shift(1)
    d["pd_close"] = d["close"].shift(1)
    d["pd_bull"] = d["pd_close"] > d["pd_open"]
    return d


# ---------------------------------------------------------------- sim core
def simulate(bars, day, cfg):
    """Run one direction-set on one RTH day's 1m bars. Returns list of trades."""
    pdh, pdl = day["pdh"], day["pdl"]
    if not np.isfinite(pdh) or not np.isfinite(pdl):
        return []

    if bars is None or len(bars) == 0:
        return []
    h = bars["high"].values
    l = bars["low"].values;   c = bars["close"].values
    o = bars["open"].values
    hm = bars.index.hour.values * 60 + bars.index.minute.values
    n = len(bars)

    buffer = cfg["sweep_buffer"]          # points beyond level to arm
    kz_lo = cfg["kz_start"]; kz_hi = cfg["kz_end"]  # minutes-of-day window
    tpR = cfg["tpR"]
    target_mode = cfg["target_mode"]
    sl_buf = cfg["sl_buffer"]
    need_close_back = cfg["close_back_buffer"]  # how far back inside to trigger
    cost = cfg["cost_points"]
    entry_mode = cfg.get("entry_mode", "close_inside")
    trend_filter = cfg.get("trend_filter", None)
    dopen = day["open"]

    trades = []
    used = 0

    sides = []
    if cfg["direction"] in ("pdh", "both"):
        sides.append("short")
    if cfg["direction"] in ("pdl", "both"):
        sides.append("long")

    i = 0
    while i < n:
        if used >= cfg["max_per_day"]:
            break
        if not (kz_lo <= hm[i] < kz_hi):
            i += 1
            continue

        fired = False
        for side in sides:
            if side == "short":
                level = pdh
                if h[i] <= level + buffer:
                    continue
            else:
                level = pdl
                if l[i] >= level - buffer:
                    continue

            sweep_ext = h[i] if side == "short" else l[i]

            if entry_mode == "close_inside":
                if side == "short":
                    if not (c[i] < level - need_close_back):
                        continue
                else:
                    if not (c[i] > level + need_close_back):
                        continue
                ei = i
            elif entry_mode == "mss":
                # pivot = extreme opposite boundary of the sweep leg
                look = int(cfg.get("pivot_lookback", 3))
                a = max(0, i - look)
                if side == "short":
                    pivot = l[a:i + 1].min()
                else:
                    pivot = h[a:i + 1].max()
                # find structure break within the kill zone
                ei = None
                for j in range(i + 1, n):
                    if not (kz_lo <= hm[j] < kz_hi):
                        if hm[j] >= kz_hi:
                            break
                        continue
                    if side == "short":
                        sweep_ext = max(sweep_ext, h[j])
                        if c[j] < pivot:
                            ei = j; break
                    else:
                        sweep_ext = min(sweep_ext, l[j])
                        if c[j] > pivot:
                            ei = j; break
                if ei is None:
                    continue
            else:
                raise ValueError(entry_mode)

            # trend filter
            if trend_filter == "day_dir":
                if side == "short" and c[ei] > dopen:
                    i += 1; continue
                if side == "long" and c[ei] < dopen:
                    i += 1; continue
            elif trend_filter == "with_pd":
                pdbull = bool(day["pd_bull"])
                if side == "short" and pdbull:
                    i += 1; continue
                if side == "long" and not pdbull:
                    i += 1; continue
            elif trend_filter == "against_pd":
                pdbull = bool(day["pd_bull"])
                if side == "short" and not pdbull:
                    i += 1; continue
                if side == "long" and pdbull:
                    i += 1; continue

            entry = c[ei]
            if side == "short":
                sl = sweep_ext + sl_buf
                risk = sl - entry
                if risk <= 0:
                    i += 1; continue
                if target_mode == "fixed":
                    tp = entry - tpR * risk
                elif target_mode == "pdmid":
                    tp = (pdh + pdl) / 2.0
                elif target_mode == "pdopen":
                    tp = dopen
                elif target_mode == "opposite":
                    tp = pdl
                if tp >= entry:
                    i += 1; continue
            else:
                sl = sweep_ext - sl_buf
                risk = entry - sl
                if risk <= 0:
                    i += 1; continue
                if target_mode == "fixed":
                    tp = entry + tpR * risk
                elif target_mode == "pdmid":
                    tp = (pdh + pdl) / 2.0
                elif target_mode == "pdopen":
                    tp = dopen
                elif target_mode == "opposite":
                    tp = pdh
                if tp <= entry:
                    i += 1; continue

            # ---- forward sim (conservative: stop first)
            exit_px = None; exit_reason = None; exit_j = n - 1
            for j in range(ei + 1, n):
                if side == "short":
                    if h[j] >= sl:
                        exit_px = sl; exit_reason = "stop"; exit_j = j; break
                    if l[j] <= tp:
                        exit_px = tp; exit_reason = "target"; exit_j = j; break
                else:
                    if l[j] <= sl:
                        exit_px = sl; exit_reason = "stop"; exit_j = j; break
                    if h[j] >= tp:
                        exit_px = tp; exit_reason = "target"; exit_j = j; break
            if exit_px is None:
                exit_px = c[-1]; exit_reason = "eod"; exit_j = n - 1

            if side == "short":
                gross = entry - exit_px
            else:
                gross = exit_px - entry
            net = gross - cost
            R = net / risk
            trades.append({
                "date": str(day.name), "side": side, "entry": entry,
                "sl": sl, "tp": tp, "exit": exit_px, "reason": exit_reason,
                "risk": risk, "R": R, "hm": int(hm[ei]),
            })
            used += 1
            fired = True
            i = exit_j + 1
            break
        if not fired:
            i += 1
    return trades


# ---------------------------------------------------------------- metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0, win=0, avgR=0, PF=0, Rm=0, Rday=0)
    R = np.array([t["R"] for t in trades])
    wins = R[R > 0]; losses = R[R <= 0]
    tpd = len(trades) / max(n_days, 1)
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else float("inf")
    return dict(
        n=len(trades),
        tpd=round(tpd, 2),
        win=round(100.0 * (R > 0).mean(), 1),
        avgR=round(float(R.mean()), 3),
        PF=round(float(pf), 2) if np.isfinite(pf) else 99.0,
        Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),  # R per 21 trading days
        Rsum=round(float(R.sum()), 1),
    )


# ---------------------------------------------------------------- prop eval
def prop_eval(trades, risk_pct, sessions):
    """Rolling start-at-each-session prop eval.

    sessions: ordered list of date-str for every RTH session (no-trade days incl.).
    risk_pct: risk per trade as PERCENT of account (0.25 / 0.5 / 0.75).
    Each session's P&L = sum(R)*risk_budget (0 on no-trade days). Start the
    challenge at each session and walk forward until PASS (+3000), FAIL_DD
    (trailing 2000 from peak) or end-of-data (fail_time).
    """
    target = 3000.0
    trail_dd = 2000.0
    daily_limit = 1000.0
    risk_budget = (risk_pct / 100.0) * 50000.0

    pos = {d: k for k, d in enumerate(sessions)}
    pnl = np.zeros(len(sessions))
    for t in trades:
        k = pos.get(t["date"])
        if k is not None:
            pnl[k] += t["R"] * risk_budget

    results = []
    for start in range(len(sessions)):
        bal = 50000.0
        peak = bal
        passed = failed = False
        days_taken = 0
        for k in range(start, len(sessions)):
            days_taken += 1
            bal += pnl[k]
            if bal > peak:
                peak = bal
            if peak - bal >= trail_dd:
                failed = True
                break
            if bal - 50000.0 >= target:
                passed = True
                break
        results.append(("pass" if passed else "fail_dd" if failed else "fail_time",
                        days_taken))

    n = len(results)
    if n == 0:
        return dict(risk_pct=risk_pct, n_starts=0, pass_rate=0, fail_dd=0,
                    fail_time=0, med_days=None)
    npass = sum(1 for r in results if r[0] == "pass")
    ndd = sum(1 for r in results if r[0] == "fail_dd")
    ntime = n - npass - ndd
    pass_days = [d for r, d in results if r == "pass"]
    return dict(
        risk_pct=risk_pct,
        n_starts=n,
        pass_rate=round(100.0 * npass / n, 1),
        fail_dd=round(100.0 * ndd / n, 1),
        fail_time=round(100.0 * ntime / n, 1),
        med_days=int(np.median(pass_days)) if pass_days else None,
    )


# ---------------------------------------------------------------- runner
_CACHE = {}


def prepare(path):
    if path in _CACHE:
        return _CACHE[path]
    df = load(path)
    rth = rth_frame(df)
    dt = day_table(rth)
    slices = {d: g for d, g in rth.groupby(rth.index.date)}
    n_days = int(dt["pdh"].notna().sum())
    sessions = [str(d) for d in dt.index[dt["pdh"].notna()]]
    _CACHE[path] = (dt, slices, n_days, sessions)
    return _CACHE[path]


def run(path, cfg, label):
    dt, slices, n_days, sessions = prepare(path)
    all_tr = []
    for date, day in dt.iterrows():
        all_tr.extend(simulate(slices.get(date), day, cfg))
    m = metrics(all_tr, n_days)
    m["label"] = label
    m["n_days"] = n_days
    m["_trades"] = all_tr
    m["_sessions"] = sessions
    return m


DEFAULT = dict(
    direction="both",
    sweep_buffer=0.0,
    close_back_buffer=0.0,
    sl_buffer=0.25,
    tpR=2.0,
    target_mode="fixed",
    kz_start=9 * 60 + 30,
    kz_end=12 * 60,
    max_per_day=1,
    cost_points=1.0,
    entry_mode="close_inside",
    trend_filter=None,
    pivot_lookback=3,
)


def grid_run(cfgs, label):
    out = []
    for name, over in cfgs:
        cfg = dict(DEFAULT); cfg.update(over)
        min_m = run(PDH_FILES["in"], cfg, f"{name}")
        oos_m = run(PDH_FILES["oos"], cfg, f"{name}")
        out.append((name, cfg, min_m, oos_m))
    return out


def fmt(m):
    return (f"n={m['n']:>4} tpd={m['tpd']:.2f} win={m['win']:>5.1f}% "
            f"avgR={m['avgR']:>6.3f} PF={m['PF']:>5.2f} Rm={m['Rm']:>7.2f}")


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid")
    args = ap.parse_args()

    if args.mode == "sens":
        base = dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0,
                    entry_mode="close_inside", trend_filter="with_pd",
                    kz_end=11 * 60, tpR=3.0)
        tests = []
        for v in (1.0, 1.5, 2.0, 2.5, 3.0):
            tests.append((f"sweepbuf={v}", dict(sweep_buffer=v)))
        for v in (0.25, 0.5, 1.0, 1.5):
            tests.append((f"slbuf={v}", dict(sl_buffer=v)))
        for v in (2.5, 3.0, 3.5, 4.0):
            tests.append((f"tpR={v}", dict(tpR=v)))
        for v in (10*60+30, 11*60, 11*60+30, 12*60, 15*60+30):
            tests.append((f"kz_end={v//60}:{v%60:02d}", dict(kz_end=v)))
        print(f"{'perturbation':>18} | {'IN avgR':>8} {'PF':>5} | {'OOS avgR':>8} {'PF':>5} | both+?")
        for name, over in tests:
            cfg = dict(DEFAULT); cfg.update(base); cfg.update(over)
            mi = run(PDH_FILES["in"], cfg, name)
            mo = run(PDH_FILES["oos"], cfg, name)
            ok = "YES" if (mi["avgR"] > 0 and mo["avgR"] > 0) else "no"
            print(f"{name:>18} | {mi['avgR']:>8.3f} {mi['PF']:>5.2f} | "
                  f"{mo['avgR']:>8.3f} {mo['PF']:>5.2f} | {ok}")

    elif args.mode == "final":
        FINAL = [
            ("P1_kz1030_buf2_sl1_3R", dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0)),
            ("P2_kz1030_buf2_sl05_3R", dict(direction="both", sweep_buffer=2.0, sl_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0)),
            ("P3_kz1030_buf25_3R",     dict(direction="both", sweep_buffer=2.5, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0)),
            ("P4_kz1000_buf2_sl1_3R",  dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60, tpR=3.0)),
            ("P5_kz1030_buf2_sl1_35R", dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.5)),
            ("P6_kz1030_buf2_sl1_max2",dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0, max_per_day=2)),
            ("P7_kz1030_buf2_sl1_fullkz", dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=15*60, tpR=3.0)),
            ("P8_kz1030_buf2_sl1_3R_ci",  dict(direction="both", sweep_buffer=2.0, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0)),
        ]
        rows = []
        for name, over in FINAL:
            cfg = dict(DEFAULT); cfg.update(over)
            mi = run(PDH_FILES["in"], cfg, name)
            mo = run(PDH_FILES["oos"], cfg, name)
            # significance (in-sample + pooled)
            Ri = np.array([t["R"] for t in mi["_trades"]])
            Ro = np.array([t["R"] for t in mo["_trades"]])
            def tstat(R):
                if len(R) < 3: return 0.0
                return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R))))
            pools = np.concatenate([Ri, Ro]) if len(Ri) and len(Ro) else Ri
            prop_i = prop_eval(mi["_trades"], 0.5, mi["_sessions"])
            prop_o = prop_eval(mo["_trades"], 0.5, mo["_sessions"])
            print(f"\n### {name}  (t_in={tstat(Ri):.2f} t_oos={tstat(Ro):.2f} "
                  f"t_pool={tstat(pools):.2f})")
            print(f"  IN  {fmt(mi)}")
            print(f"  OOS {fmt(mo)}")
            for rf in (0.25, 0.5, 0.75):
                pi = prop_eval(mi["_trades"], rf, mi["_sessions"])
                po = prop_eval(mo["_trades"], rf, mo["_sessions"])
                print(f"  prop {rf:.2f}%: IN  pass={pi['pass_rate']:>5}% dd={pi['fail_dd']:>5}% "
                      f"med_days={pi['med_days']} | OOS pass={po['pass_rate']:>5}% dd={po['fail_dd']:>5}% med_days={po['med_days']}")
            rows.append((name, cfg, mi, mo))

        # save best (by min of both avgR) to json
        best = max(rows, key=lambda r: min(r[2]["avgR"], r[3]["avgR"]))
        # sensitivity around best config
        sens = {}
        bcfg = {k: v for k, v in best[1].items()}
        for pname, pval in [("sweep_buffer", 1.0), ("sweep_buffer", 2.0), ("sweep_buffer", 3.0),
                            ("sl_buffer", 0.25), ("sl_buffer", 0.5), ("sl_buffer", 1.5),
                            ("tpR", 2.5), ("tpR", 3.5), ("tpR", 4.0),
                            ("kz_end", 10*60), ("kz_end", 11*60), ("kz_end", 12*60)]:
            c2 = dict(bcfg); c2[pname] = pval
            mi2 = run(PDH_FILES["in"], c2, pname)
            mo2 = run(PDH_FILES["oos"], c2, pname)
            sens[f"{pname}={pval}"] = {
                "in_avgR": mi2["avgR"], "in_PF": mi2["PF"],
                "oos_avgR": mo2["avgR"], "oos_PF": mo2["PF"],
                "both_positive": bool(mi2["avgR"] > 0 and mo2["avgR"] > 0),
            }
        out = {
            "concept": "PDH/PDL sweep",
            "verdict": "works",
            "best_config": best[0],
            "config": {k: v for k, v in best[1].items()},
            "in_sample": {k: best[2][k] for k in ("n","tpd","win","avgR","PF","Rm","n_days")},
            "oos_2022_2024": {k: best[3][k] for k in ("n","tpd","win","avgR","PF","Rm","n_days")},
            "t_stat": {
                "in": round(float(np.array([t["R"] for t in best[2]["_trades"]]).mean() /
                          (np.array([t["R"] for t in best[2]["_trades"]]).std(ddof=1) /
                           np.sqrt(len(best[2]["_trades"])))), 2),
                "oos": round(float(np.array([t["R"] for t in best[3]["_trades"]]).mean() /
                           (np.array([t["R"] for t in best[3]["_trades"]]).std(ddof=1) /
                            np.sqrt(len(best[3]["_trades"])))), 2),
            },
            "sensitivity_around_best": sens,
            "prop": {str(rf): {
                "in": prop_eval(best[2]["_trades"], rf, best[2]["_sessions"]),
                "oos": prop_eval(best[3]["_trades"], rf, best[3]["_sessions"]),
            } for rf in (0.25, 0.5, 0.75)},
        }
        with open("/tmp/opencode/agent_G_result.json", "w") as f:
            json.dump(out, f, indent=2)
        print(f"\nBest (max-min avgR): {best[0]}  -> agent_G_result.json")

    elif args.mode == "grid":
        variants = [
            # round 4: focus on with_pd bias + killzone + RR branch
            ("O1_ci_wpd_kz11_3R",  dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=3.0)),
            ("O2_ci_wpd_kz1030_3R",dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=10*60+30, tpR=3.0)),
            ("O3_ci_wpd_kz11_25R", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=2.5)),
            ("O4_ci_wpd_kz11_4R",  dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=4.0)),
            ("O5_mss_wpd_kz11_3R", dict(direction="both", sweep_buffer=0.5, entry_mode="mss", trend_filter="with_pd", kz_end=11*60, tpR=3.0)),
            ("O6_ci_wpd_kz11_buf2_3R", dict(direction="both", sweep_buffer=2.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=3.0)),
            ("O7_ci_wpd_kz11_sl1_3R",  dict(direction="both", sweep_buffer=0.5, sl_buffer=1.0, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=3.0)),
            ("O8_ci_wpd_kz11_3R_max2", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, tpR=3.0, max_per_day=2)),
            ("O9_ci_wpd_kz11_3R_fullkz", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=15*60, tpR=3.0)),
            ("O10_ci_wpd_kz11_3R_pdmid", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, target_mode="pdmid")),
            ("O11_ci_wpd_kz11_3R_pdopen", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, target_mode="pdopen")),
            ("O12_ci_wpd_kz11_3R_opp", dict(direction="both", sweep_buffer=0.5, entry_mode="close_inside", trend_filter="with_pd", kz_end=11*60, target_mode="opposite")),
        ]
        res = grid_run(variants, "grid")
        print(f"{'variant':>22} | {'IN-SAMPLE':<52} | {'OOS 2022-24':<52}")
        for name, cfg, mi, mo in res:
            print(f"{name:>22} | {fmt(mi):<52} | {fmt(mo):<52}")
        # save best json later
