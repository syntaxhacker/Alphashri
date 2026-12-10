"""W0-01: Opening-Range Breakout (ORB), MARKET entries only. NIFTY 5m.

Method: opening range (09:15-09:30 or 09:15-10:00) high/low from CLOSED bars.
Signal: first (or every) 5m bar CLOSE beyond the range extreme -> market entry
at that bar close via honest_engine.simulate. SL at OPPOSITE range extreme
minus/plus buffer. TP = mult*sl_dist. Optional 20-bar time cap.
One position at a time (sequential resolution via per-trade engine calls,
each with its own causal sl/tp). R per trade = net_pts / own sl_dist.

Grid: range(2) x buffer(3) x TP(3) x cap(2) x sides(2) = 72 configs (IS),
best by avgR -> OOS. Attribution toggles: width filter, first-only vs all,
long-only vs both, 15m TF. Placebo matched-frequency. Cost sweep 0.5x/1x/2x.
"""
import sys, json, itertools
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode_in")
import honest_engine as E

OPEN = "09:15"
RANGE_ENDS = {"OR15": "09:30", "OR45": "10:00"}  # window = [09:15, end)
NOENTRY = "15:00"

# ---------------- causal daily ATR (Wilder, shifted: uses data up to prev day) ---
def daily_atr_map(df, n=14):
    d = df.copy()
    d["day"] = d.index.normalize()
    g = d.groupby("day")
    dh = g["high"].max(); dl = g["low"].min(); dc = g["close"].last(); pc = g["close"].first()
    # prev close = prior day's last close
    prev_close = dc.shift(1)
    tr = pd.concat([(dh - dl).abs(), (dh - prev_close).abs(),
                    (dl - prev_close).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1 / n, min_periods=n, adjust=False).mean().shift(1)  # causal: prev-day ATR
    return atr  # indexed by day -> ATR available at today's open


# ---------------- signal generation (all decisions at/before signal bar close) ---
def gen_signals(df, atr, cfg):
    """cfg: range_key, buf_mode, sides, width_filter, first_only.
    Returns list of dicts {ts, side, sl_pts, tp_pts} in chrono order (may overlap;
    resolved sequentially at simulate time)."""
    out = []
    days = df.groupby(df.index.normalize())
    for day, dd in days:
        a = atr.get(day, np.nan)
        if np.isnan(a) or a <= 0:
            continue
        t = dd.between_time(OPEN, RANGE_ENDS[cfg["range_key"]], inclusive="left")
        if len(t) == 0:
            continue
        rh, rl = float(t["high"].max()), float(t["low"].min())
        rng = rh - rl
        if rng <= 0:
            continue
        if cfg["width_filter"] and rng < 0.5 * a:
            continue
        if cfg["buf_mode"] == "zero":
            buf = 0.0
        elif cfg["buf_mode"] == "atr25":
            buf = 0.25 * a
        else:
            buf = 5.0
        rest = dd.between_time(RANGE_ENDS[cfg["range_key"]], NOENTRY, inclusive="left")
        # exclude the exact window-end boundary bar duplicates: only bars strictly after window
        for ts, row in rest.iterrows():
            c = float(row["close"])
            side = 0
            if c > rh:
                side = +1
            elif c < rl:
                side = -1
            if side == 0:
                continue
            if cfg["sides"] == "long" and side < 0:
                continue
            sl_dist = (c - (rl - buf)) if side > 0 else ((rh + buf) - c)
            if sl_dist <= 0 or not np.isfinite(sl_dist):
                continue
            out.append({"ts": ts, "side": side, "sl": float(sl_dist),
                        "tp": float(sl_dist * cfg["tp_mult"])})
            if cfg["first_only"]:
                break
    return out


# ---------------- sequential honest execution (one position at a time) -----------
def run_config(df, sigs, cap):
    """Per-signal E.simulate on the signal-day slice; skip signals while in a
    position (engine-equivalent: resume at exit_bar+1). Returns trades list."""
    if not sigs:
        return []
    day_slices = {}
    for day, dd in df.groupby(df.index.normalize()):
        day_slices[day] = dd
    trades = []
    flat_after = None  # positional index (global) after which new entries allowed
    pos_of = {ts: k for k, ts in enumerate(df.index)}
    for s in sigs:
        ts = s["ts"]
        k = pos_of.get(ts, None)
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        day = ts.normalize()
        dd = day_slices.get(day)
        if dd is None:
            continue
        tdf, _ = E.simulate(dd, [(ts, s["side"])], s["sl"], s["tp"],
                             time_exit_bars=cap)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr["sl_pts"] = s["sl"]
        tr["R"] = tr["net_pts"] / s["sl"]
        trades.append(tr)
        # resume after exit bar (engine: i = j+1)
        try:
            flat_after = pos_of.get(pd.Timestamp(tr["t_out"]), k)
        except Exception:
            flat_after = k
    return trades


def agg(trades):
    if not trades:
        return {"n": 0, "avgR": 0.0, "t": 0.0, "win_pct": 0.0, "PF": 0.0,
                "exit_mix": {}, "gap_stop_pct": 0.0, "net_pts": 0.0}
    r = np.array([x["R"] for x in trades])
    net = np.array([x["net_pts"] for x in trades])
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    mix = pd.Series([x["how"] for x in trades]).value_counts().to_dict()
    gap = sum(1 for x in trades if x["how"] == "stop_gap")
    return {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2),
            "win_pct": round(100 * float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf != float("inf") else "inf",
            "exit_mix": mix, "gap_stop_pct": round(100 * gap / n, 1),
            "net_pts": round(float(net.sum()), 1)}


def cost_sweep(trades):
    """Recompute avgR scaling each trade's own cost. Returns {half, x1, double, breakeven}."""
    if not trades:
        return {"half": 0, "x1": 0, "double": 0, "breakeven": None}
    out = {}
    for key, m in (("half", 0.5), ("x1", 1.0), ("double", 2.0)):
        rr = [((x["gross_pts"] - m * x["cost_pts"]) / x["sl_pts"]) for x in trades]
        out[key] = round(float(np.mean(rr)), 3)
    # breakeven multiplier: mean(gross - m*cost)=0 -> m = sum(gross)/sum(cost)
    sg = sum(x["gross_pts"] for x in trades); sc = sum(x["cost_pts"] for x in trades)
    out["breakeven"] = round(float(sg / sc), 2) if sc > 0 else None
    return out


def main():
    dfIS, dfOOS = E.load("IS"), E.load("OOS")
    atrIS, atrOOS = daily_atr_map(dfIS), daily_atr_map(dfOOS)

    grid = []
    for rk, bm, tpm, cap, sides in itertools.product(
            ["OR15", "OR45"], ["zero", "atr25", "fix5"],
            [1.5, 2.0, 3.0], [None, 20], ["both", "long"]):
        grid.append({"range_key": rk, "buf_mode": bm, "tp_mult": tpm,
                     "cap": cap, "sides": sides,
                     "width_filter": False, "first_only": True})
    assert len(grid) == 72, len(grid)

    rows = []
    for cfg in grid:
        sigs = gen_signals(dfIS, atrIS, cfg)
        tr = run_config(dfIS, sigs, cfg["cap"])
        s = agg(tr)
        rows.append((s["avgR"], cfg, tr, s, len(sigs)))
    rows.sort(key=lambda r: (r[0] if r[0] is not None else -9), reverse=True)
    best_avgR, best_cfg, best_tr, best_s, best_nsig = rows[0]

    res = pd.DataFrame(rows)
    # OOS eval of best config
    sigs_o = gen_signals(dfOOS, atrOOS, best_cfg)
    tr_o = run_config(dfOOS, sigs_o, best_cfg["cap"])
    s_o = agg(tr_o)

    # ---- attribution: toggle each causal variant on best base, report IS+OOS delta
    base = dict(best_cfg)
    attr = {}
    toggles = {
        "width_filter": (not base["width_filter"]),
        "first_only": (not base["first_only"]),
        "sides": ("long" if base["sides"] == "both" else "both"),
    }
    for name, val in toggles.items():
        c = dict(base); c[name] = val
        s_is = agg(run_config(dfIS, gen_signals(dfIS, atrIS, c), c["cap"]))
        s_os = agg(run_config(dfOOS, gen_signals(dfOOS, atrOOS, c), c["cap"]))
        attr[name] = {"alt_value": val,
                      "IS_avgR": s_is["avgR"], "dIS_avgR": round(s_is["avgR"] - best_s["avgR"], 3),
                      "OOS_avgR": s_os["avgR"], "dOOS_avgR": round(s_os["avgR"] - s_o["avgR"], 3),
                      "IS_n": s_is["n"], "OOS_n": s_os["n"]}
    # TF dimension: best base on 15m resample
    dfIS15, dfOOS15 = E.resample(dfIS, "15m"), E.resample(dfOOS, "15m")
    atrIS15, atrOOS15 = daily_atr_map(dfIS15), daily_atr_map(dfOOS15)
    s15_is = agg(run_config(dfIS15, gen_signals(dfIS15, atrIS15, base), base["cap"]))
    s15_os = agg(run_config(dfOOS15, gen_signals(dfOOS15, atrOOS15, base), base["cap"]))
    attr["tf_15m"] = {"IS_avgR": s15_is["avgR"], "dIS_avgR": round(s15_is["avgR"] - best_s["avgR"], 3),
                      "OOS_avgR": s15_os["avgR"], "dOOS_avgR": round(s15_os["avgR"] - s_o["avgR"], 3),
                      "IS_n": s15_is["n"], "OOS_n": s15_os["n"]}

    # ---- placebo: matched-frequency random entries, median sl/tp of best IS
    med_sl = float(np.median([x["sl_pts"] for x in best_tr])) if best_tr else 30.0
    med_tp = med_sl * best_cfg["tp_mult"]
    side_mix = sum(1 for x in best_tr if x["side"] > 0) / max(1, len(best_tr))
    pl_is = E.placebo(dfIS, best_s["n"], side_mix, med_sl, med_tp)
    pl_os = E.placebo(dfOOS, s_o["n"], side_mix, med_sl, med_tp)

    # ---- top-5 IS configs for context + where it wins/loses (exit mix by side)
    top5 = [{"cfg": r[1], "IS_avgR": r[3]["avgR"], "IS_n": r[3]["n"],
             "IS_win": r[3]["win_pct"], "IS_PF": r[3]["PF"]} for r in rows[:5]]
    by_side = {}
    for side, lbl in ((1, "LONG"), (-1, "SHORT")):
        sub = [x for x in best_tr if x["side"] == side]
        by_side[lbl] = agg(sub) if sub else {"n": 0}
    by_side_o = {}
    for side, lbl in ((1, "LONG"), (-1, "SHORT")):
        sub = [x for x in tr_o if x["side"] == side]
        by_side_o[lbl] = agg(sub) if sub else {"n": 0}

    variants = len(grid) + len(toggles) + 1  # 72 grid + 3 toggles + 15m TF
    ok = best_s["avgR"] > 0 and s_o["avgR"] > 0
    thin = ok and (best_s["t"] < 2.0 or s_o["t"] < 2.0 or min(best_s["n"], s_o["n"]) < 100)
    verdict = "works" if ok and not thin else ("works_thin" if ok else "failed")

    result = {
        "concept": "W0-01 opening-range breakout, market entry at breakout bar close, SL opposite extreme +/- buffer, TP fixed R",
        "verdict": verdict,
        "best_config": {**best_cfg, "cap": best_cfg["cap"], "median_sl_pts": round(med_sl, 1)},
        "IS": best_s, "OOS": s_o,
        "IS_by_side": by_side, "OOS_by_side": by_side_o,
        "attribution": attr,
        "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3), "reps": pl_is},
        "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_os)), 3), "reps": pl_os},
        "cost_sweep": {"IS": cost_sweep(best_tr), "OOS": cost_sweep(tr_o)},
        "variants_tried": variants,
        "grid_size": len(grid),
        "top5_IS": top5,
        "wins_where": "see IS_by_side/OOS_by_side + exit_mix",
        "loses_where": "see attribution + exit_mix (stop share)",
        "notes": ("Entry: bar CLOSE beyond OR extreme (no entry buffer); SL at opposite "
                  "extreme -/+ buffer(buf 0|0.25*ATR14 causal|5pts); TP mult*R; cap bars|None; "
                  f"OR windows 09:15-09:30/10:00. Per-trade engine calls, sequential one-position. "
                  f"Costs ~{best_tr[0]['cost_pts']:.1f}pts/round-trip(via backtest/costs.py, lot 65). "
                  "Widths/ATR use causal prev-day ATR14.") if best_tr else "no trades",
    }
    with open("/tmp/opencode_in/agent_W001_result.json", "w") as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({"verdict": verdict, "best": best_cfg, "IS": best_s, "OOS": s_o,
                      "attr": attr, "placebo": [round(float(np.mean(pl_is)), 3),
                                                round(float(np.mean(pl_os)), 3)],
                      "cost": {"IS": cost_sweep(best_tr), "OOS": cost_sweep(tr_o)},
                      "top5": top5}, indent=1, default=str))


if __name__ == "__main__":
    main()
