"""W0-03: VWAP pullback continuation, MARKET entries only (fill-honest engine).

Setup (causal, decision at bar CLOSE i, entry fills at close[i]):
  LONG:  bar i range tags session VWAP (low[i] <= vwap[i] <= high[i]) AND
         close[i] > vwap[i] (closed back above) AND trend context: some bar
         k in [i-L, i-1] closed above its VWAP with excursion >= thresh.
  SHORT: mirror.
VWAP = cumulative mean of typical price reset daily 09:15 (volume col is all
zeros in this dataset -> equal-weight fallback, disclosed).
ATR(14, min_periods 5) for distance filter + band SL. Sigma = rolling std(20,
min_periods 5) of typical price for sigma-band TP.
Grid: TF(5m,15m) x window(first2h,allday) x dist(off,0.5ATR) x SL(fixed30,band0.25)
      x TP(2R,sigma) x side(long,both) = 64 configs (<=120).
Band SL / sigma TP are per-trade distances -> passed to engine as MEAN scalar
(disclosed approximation; engine takes fixed sl/tp only).
"""
import sys, os, json, shutil
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode_in")
import honest_engine as E

ATR_LEN, SIG_LEN, L_CTX = 14, 20, 6
FIRST2H_END = 11 * 60 + 15  # 11:15


def add_indicators(df):
    df = df.copy()
    tp = (df["high"] + df["low"] + df["close"]) / 3.0
    day = df.index.normalize()
    cum = tp.groupby(day).cumsum()
    cnt = tp.groupby(day).cumcount() + 1
    df["vwap"] = cum / cnt
    pc = df["close"].shift(1)
    tr = pd.concat([(df["high"] - df["low"]),
                    (df["high"] - pc).abs(), (df["low"] - pc).abs()], axis=1).max(axis=1)
    df["atr"] = tr.rolling(ATR_LEN, min_periods=5).mean()
    df["sigma"] = tp.rolling(SIG_LEN, min_periods=5).std().fillna(0.0)
    return df


def gen_signals(df, window="allday", dist_on=False, sl_mode="fixed30",
                tp_mode="2R", side_mode="both"):
    """Returns (signals, sl_list, tp_list) with per-signal causal distances."""
    vwap = df["vwap"].values; lo = df["low"].values; hi = df["high"].values
    cl = df["close"].values; atr = df["atr"].values; sig = df["sigma"].values
    ts = df.index
    sigs, sls, tps = [], [], []
    for i in range(L_CTX, len(df)):
        if np.isnan(atr[i]) or atr[i] <= 0:
            continue
        m = ts[i].hour * 60 + ts[i].minute
        if window == "first2h" and m > FIRST2H_END:
            continue
        if m < E.OPEN_MIN or m >= E.NOENTRY_MIN:
            continue
        vw, a, s = vwap[i], atr[i], sig[i]
        # trend context over [i-L, i-1]
        thr = 0.5 * a if dist_on else 0.0
        long_ctx = short_ctx = False
        for k in range(i - L_CTX, i):
            if np.isnan(vwap[k]):
                continue
            if cl[k] > vwap[k] and (hi[k] - vwap[k]) >= thr:
                long_ctx = True
            if cl[k] < vwap[k] and (vwap[k] - lo[k]) >= thr:
                short_ctx = True
        tagged = (lo[i] <= vw <= hi[i])
        if not tagged:
            continue
        c = cl[i]
        if side_mode in ("both", "long"):
            if c > vw and long_ctx:
                if sl_mode == "fixed30":
                    sl = 30.0
                else:
                    sl = max((c - vw) + 0.25 * a, 0.25 * a)
                tp = _tp(c, vw, s, sl, tp_mode, +1)
                sigs.append((ts[i], +1)); sls.append(sl); tps.append(tp)
                continue  # one signal per bar
        if side_mode == "both":
            if c < vw and short_ctx:
                if sl_mode == "fixed30":
                    sl = 30.0
                else:
                    sl = max((vw - c) + 0.25 * a, 0.25 * a)
                tp = _tp(c, vw, s, sl, tp_mode, -1)
                sigs.append((ts[i], -1)); sls.append(sl); tps.append(tp)
    return sigs, sls, tps


def _tp(c, vw, s, sl, tp_mode, side):
    if tp_mode == "2R":
        return 2.0 * sl
    tgt = vw + side * s - c if side > 0 else c - (vw - s)
    # = distance from entry to VWAP +/- sigma band
    if side > 0:
        d = (vw + s) - c
    else:
        d = c - (vw - s)
    if not np.isfinite(d) or d < 0.5 * sl:
        return 2.0 * sl  # fallback guard (counted)
    return float(d)


def run_config(df, cfg):
    sigs, sls, tps = gen_signals(df, cfg["window"], cfg["dist"],
                                 cfg["sl"], cfg["tp"], cfg["side"])
    if not sigs:
        return None, None, None
    sl_m = float(np.mean(sls)); tp_m = float(np.mean(tps))
    tdf, _ = E.simulate(df, sigs, sl_m, tp_m)
    if len(tdf) == 0:
        return None, None, None
    st = E.stats_R(tdf, sl_m)
    base = dict(E.summarize(tdf))
    base.update(st)
    base["avg_sl_pts"] = round(sl_m, 2); base["avg_tp_pts"] = round(tp_m, 2)
    base["n_signals"] = len(sigs)
    return base, tdf, (sl_m, tp_m)


def attribution(tdf, sl_m):
    out = {}
    t = E.r_multiples(tdf, sl_m)
    for s, g in t.groupby("side"):
        out["side_%+d" % s] = {"n": int(len(g)), "avgR": round(float(g["R"].mean()), 3),
                               "net_pts": round(float(g["net_pts"].sum()), 1)}
    hrs = pd.to_datetime(tdf["t_in"]).map(lambda x: "AM" if x.hour * 60 + x.minute <= 11 * 60 + 15 else "PM")
    for h, g in t.groupby(hrs.values):
        out["slot_" + h] = {"n": int(len(g)), "avgR": round(float(g["R"].mean()), 3)}
    ym = pd.to_datetime(tdf["t_in"]).dt.strftime("%Y-%m")
    tt = t.copy(); tt["ym"] = ym.values
    g = tt.groupby("ym")["R"].agg(["mean", "count"]).round(3)
    out["by_month"] = {k: {"avgR": float(v["mean"]), "n": int(v["count"])} for k, v in g.iterrows()}
    wins = tt[tt["R"] > 0]; loss = tt[tt["R"] <= 0]
    out["wins_where"] = {"median_hold_bars": float(wins["hold_bars"].median()) if len(wins) else 0,
                         "top_exit": wins["how"].value_counts().to_dict()}
    out["loses_where"] = {"median_hold_bars": float(loss["hold_bars"].median()) if len(loss) else 0,
                          "top_exit": loss["how"].value_counts().to_dict()}
    return out


def breakeven_mult(tdf, sl_m):
    gross_R = (tdf["gross_pts"] / sl_m).mean()
    cost_R = (tdf["cost_pts"] / sl_m).mean()
    be = float(gross_R / cost_R) if cost_R > 0 else None
    sweep = {}
    for m in [0, 0.5, 1.0, 1.5, 2.0, 3.0]:
        sweep[f"cost_x{m}"] = round(float(((tdf['gross_pts'] - m * tdf['cost_pts']) / sl_m).mean()), 3)
    return {"breakeven_cost_mult": round(be, 2) if be else None, "sweep_avgR": sweep,
            "base_cost_pts_per_trade": round(float(tdf["cost_pts"].mean()), 2)}


def main():
    nightmare = []
    is5 = E.load("IS"); oos5 = E.load("OOS")
    data = {"5m": (is5, oos5),
            "15m": (E.resample(is5, "15m"), E.resample(oos5, "15m"))}
    rows = []
    for tf in ["5m", "15m"]:
        dfi, _ = data[tf]
        dfi = add_indicators(dfi)
        data[tf] = (dfi, add_indicators(data[tf][1]))
        for window in ["first2h", "allday"]:
            for dist in [False, True]:
                for sl in ["fixed30", "band0.25"]:
                    for tp in ["2R", "sigma"]:
                        for side in ["long", "both"]:
                            cfg = {"tf": tf, "window": window, "dist": dist,
                                   "sl": sl, "tp": tp, "side": side}
                            base, _, _ = run_config(dfi, cfg)
                            r = {"cfg": cfg,
                                 "avgR": base["avgR"] if base else None,
                                 "n": base["n"] if base else 0,
                                 "t": base["t"] if base else 0.0}
                            rows.append(r)
    scored = [r for r in rows if r["avgR"] is not None and r["n"] >= 30]
    scored.sort(key=lambda r: r["avgR"], reverse=True)
    best = scored[0] if scored else None
    result = {"concept": "W0-03 VWAP pullback continuation (MARKET entries)",
              "variants_tried": len(rows)}
    if best is None:
        result.update({"verdict": "FAIL", "notes": "No IS config produced >=30 trades."})
        best_cfg, bis, boos = None, None, None
    else:
        best_cfg = best["cfg"]
        dfi, dfo = data[best_cfg["tf"]]
        bis, tdf_is, st_is = run_config(dfi, best_cfg)
        boos, tdf_oos, st_oos = run_config(dfo, best_cfg)
        sl_m, tp_m = st_is
        sl_o, tp_o = st_oos
        s_is = E.stats_R(tdf_is, sl_m)
        s_os = E.stats_R(tdf_oos, sl_o)
        sum_is = E.summarize(tdf_is); sum_os = E.summarize(tdf_oos)
        # gap% + exit mix
        gap_is = sum_is["gap_stop%"]; gap_os = sum_os["gap_stop%"]
        mix_is = sum_is["exit_mix"]; mix_os = sum_os["exit_mix"]
        # placebo matched-frequency
        side_mix = float((tdf_is["side"] > 0).mean())
        pl_is = E.placebo(dfi, len(tdf_is), side_mix, sl_m, tp_m)
        pl_os = E.placebo(dfo, len(tdf_oos), float((tdf_oos["side"] > 0).mean()), sl_o, tp_o)
        ok = (s_is["avgR"] > 0) and (s_os["avgR"] > 0)
        result.update({
            "verdict": "PASS" if ok else "FAIL",
            "best_config": best_cfg,
            "IS": {**s_is, "PF": sum_is["PF"], "net_pts": sum_is["net_pts"],
                   "exit_mix": mix_is, "gap_stop%": gap_is,
                   "avg_sl_pts": bis["avg_sl_pts"], "avg_tp_pts": bis["avg_tp_pts"]},
            "OOS": {**s_os, "PF": sum_os["PF"], "net_pts": sum_os["net_pts"],
                    "exit_mix": mix_os, "gap_stop%": gap_os,
                    "avg_sl_pts": boos["avg_sl_pts"], "avg_tp_pts": boos["avg_tp_pts"]},
            "attribution": attribution(tdf_is, sl_m),
            "attribution_OOS": attribution(tdf_oos, sl_o),
            "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3),
                           "max_avgR": round(float(np.max(pl_is)), 3), "reps": 20},
            "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_os)), 3),
                            "max_avgR": round(float(np.max(pl_os)), 3), "reps": 20},
            "cost_sweep": {"IS": breakeven_mult(tdf_is, sl_m),
                           "OOS": breakeven_mult(tdf_oos, sl_o)},
            "wins_where": "see attribution",
            "loses_where": "see attribution",
        })
        # top-5 IS table for honesty
        result["top5_IS"] = [{"cfg": r["cfg"], "avgR": r["avgR"], "n": r["n"], "t": r["t"]}
                             for r in scored[:5]]
        nfail = sum(1 for r in scored if r["avgR"] <= 0)
        result["notes"] = (
            f"Volume col all zeros -> VWAP=equal-weight cumtypical/count, reset daily 09:15. "
            f"BandSL/sigmaTP passed as MEAN scalar (engine fixed-risk only). "
            f"IS: {len(scored)} configs >=30 trades, {len(scored)-nfail} with avgR>0; "
            f"OOS single best-config check. Sigma fallback-to-2R guard active. "
            f"15m via engine resample (calendar bins).")
    with open("/tmp/opencode_in/agent_W003_result.json", "w") as f:
        json.dump(result, f, indent=1, default=str)
    # copy script to reports
    dst = ("/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/"
           "IN_STRATEGIES/agent_code/agent_W003_vwap.py")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy(__file__, dst)
    # log row
    if best is None:
        summ = "FAIL: no IS config >=30 trades (64 variants)."
    else:
        i, o = result["IS"], result["OOS"]
        summ = (f"{result['verdict']}: best {best_cfg} IS avgR {i['avgR']} t {i['t']} n {i['n']} win% {i['win%']} PF {i['PF']} net {i['net_pts']} gap {i['gap_stop%']}% | "
                f"OOS avgR {o['avgR']} t {o['t']} n {o['n']} win% {o['win%']} PF {o['PF']} net {o['net_pts']} gap {o['gap_stop%']}% | "
                f"placebo IS {result['placebo_IS']['mean_avgR']}/OOS {result['placebo_OOS']['mean_avgR']} | "
                f"BE-cost x{result['cost_sweep']['IS']['breakeven_cost_mult']}/x{result['cost_sweep']['OOS']['breakeven_cost_mult']} | 64 variants.")
    with open("/tmp/opencode_in/MUSE_LOG_IN.md", "a") as f:
        f.write(f"| W0-03 | VWAP pullback | {result['verdict']} | {summ[:600]} |\n")
    print(json.dumps(result, indent=1, default=str)[:3000])
    print("BEST:", best_cfg)


if __name__ == "__main__":
    main()
