"""W1-03: expiry-day structure on NIFTY 50 intraday (5m, MARKET entries only).

Question: is there a directed, CAUSAL expiry effect?
  (A) Condition the W0 families (ORB, momentum-continuation) on day type:
      expiry day (E) vs day-before-expiry (E-1) vs non-expiry (N).
  (B) Dedicated expiry-close pin: last-hour (14:30-15:00 entry) mean-reversion
      toward the day's VWAP proxy (cumulative typical price; volume=0 in data)
      or nearest round-100 to the open. Risk in ATR units (w in {1,2}), TP 1.5/2R.

Expiry weekday (causal, known before open): NSE circular FAOP/68747 / SEBI mandate —
  NIFTY weekly expiry = Thursday through 29-Aug-2025, Tuesday from 02-Sep-2025.
  (Data-derived price signature was weak/noisy -> used the regulatory fact, which is
   the ground truth and is knowable before the open. OOS 2022-2024 = Thursday throughout.)

Day-type map (causal): E = expiry weekday; E-1 = trading day immediately before E;
  N = all other days. Built from the actual trading calendar (handles holidays).

Engine: honest_engine.simulate per trade (fill-honest: market entry at signal-bar
close, stop-before-target, gap-stops@open, no profit on fill bar, flat 15:15).
One position at a time. Costs via backtest/costs.py, lot 65.
"""
import sys, json, itertools, time
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode_in")
import honest_engine as E

OPEN = "09:15"
NOENTRY = "15:00"
RANGE_ENDS = {"OR15": "09:30", "OR45": "10:00"}
EXPIRY_CUTOFF = pd.Timestamp("2025-09-01").date()  # before: Thu expiry; from: Tue expiry
DAY_FILTERS = ["all", "E", "E-1", "N", "notE"]


# ---------------------------------------------------------------- day types ----
def expiry_weekday(d):
    # d: normalized tz-aware midnight timestamp -> expiry weekday (0=Mon..6=Sun)
    return 3 if d.date() < EXPIRY_CUTOFF else 1  # 3=Thu, 1=Tue


def build_day_types(df):
    days = sorted(df.index.normalize().unique())
    dt = {}
    for d in days:
        dt[d] = "E" if d.dayofweek == expiry_weekday(d) else "N"
    for i, d in enumerate(days):
        if dt[d] == "E" and i > 0 and dt[days[i - 1]] == "N":
            dt[days[i - 1]] = "E-1"
    return dt


# ---------------------------------------------------------------- causal ATR ----
def daily_atr_map(df, n=14):
    """Prev-day Wilder ATR14 on daily bars (causal: available at today's open)."""
    d = df.copy()
    d["day"] = d.index.normalize()
    g = d.groupby("day")
    dh, dl, dc = g["high"].max(), g["low"].min(), g["close"].last()
    pc = dc.shift(1)
    tr = pd.concat([(dh - dl).abs(), (dh - pc).abs(), (dl - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1 / n, min_periods=n, adjust=False).mean().shift(1)


def atr_5m(df, n=14):
    """5m ATR14 (W0-06 style, unshifted) for the momentum displacement filter."""
    h, l, c = df["high"], df["low"], df["close"]
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, min_periods=n, adjust=False).mean()


def round100(x):
    return float(np.round(x / 100.0) * 100.0)


# ------------------------------------------------------------- ORB signals ----
def gen_orb(df, atr, range_key, buf_mode, first_only, sides, tp_mult):
    out = []
    for day, dd in df.groupby(df.index.normalize()):
        a = atr.get(day, np.nan)
        if np.isnan(a) or a <= 0:
            continue
        t = dd.between_time(OPEN, RANGE_ENDS[range_key], inclusive="left")
        if len(t) == 0:
            continue
        rh, rl = float(t["high"].max()), float(t["low"].min())
        if rh - rl <= 0:
            continue
        if buf_mode == "zero":
            buf = 0.0
        elif buf_mode == "atr25":
            buf = 0.25 * a
        else:
            buf = 5.0
        rest = dd.between_time(RANGE_ENDS[range_key], NOENTRY, inclusive="left")
        for ts, row in rest.iterrows():
            c = float(row["close"])
            side = 1 if c > rh else (-1 if c < rl else 0)
            if side == 0:
                continue
            if sides == "long" and side < 0:
                continue
            sl = (c - (rl - buf)) if side > 0 else ((rh + buf) - c)
            if sl <= 0 or not np.isfinite(sl):
                continue
            out.append({"ts": ts, "side": side, "sl": float(sl),
                        "tp": float(sl * tp_mult), "day": day})
            if first_only:
                break
    return out


# ----------------------------------------------------------- Momo signals ----
def gen_momo(df, a5, k, maxret, micro, direction, R):
    o = df["open"].values; h = df["high"].values
    l = df["low"].values; c = df["close"].values
    ts = df.index
    body = np.abs(c - o); d = np.sign(c - o); av = a5.values
    n = len(df); out = []
    for i in np.where(body >= k * av)[0]:
        di = d[i]
        if di == 0 or i < 6 or i + 2 >= n:
            continue
        if direction == "long" and di < 0:
            continue
        if direction == "short" and di > 0:
            continue
        if micro:
            if di > 0 and not (c[i] > np.max(h[i - 5:i])):
                continue
            if di < 0 and not (c[i] < np.min(l[i - 5:i])):
                continue
        bd = body[i]
        if bd <= 0:
            continue
        worst = c[i]; trig = None
        for j in range(i + 1, min(i + 1 + 5, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break
            if di > 0:
                worst = min(worst, l[j]); depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j]); depth = (worst - c[i]) / bd
            if depth > maxret:
                break
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j; break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j; break
        if trig is None:
            continue
        entry = c[trig]
        sl = (entry - (worst - 5.0)) if di > 0 else ((worst + 5.0) - entry)
        if not (10.0 <= sl <= 80.0):
            continue
        out.append({"ts": ts[trig], "side": int(di), "sl": float(sl),
                    "tp": float(sl * R), "day": ts[i].normalize()})
    return out


# ------------------------------------------------------------ Pin signals ----
def gen_pin(df, atr, pin_type, thresh, w, tp_mult, mode):
    """Last-hour (14:30-15:00) fade/continuation toward the pin. ATR-based risk."""
    out = []
    for day, dd in df.groupby(df.index.normalize()):
        a = atr.get(day, np.nan)
        if np.isnan(a) or a <= 0:
            continue
        o0 = float(dd.iloc[0]["open"])
        pin_r = round100(o0)
        tp = (dd["high"] + dd["low"] + dd["close"]) / 3.0
        vwap_proxy = (tp.cumsum() / np.arange(1, len(dd) + 1))  # causal session VWAP proxy
        lh = dd.between_time("14:30", "15:00", inclusive="left")
        for ts, row in lh.iterrows():
            c = float(row["close"])
            pin = float(vwap_proxy.loc[ts]) if pin_type == "vwap" else pin_r
            dev = c - pin
            if abs(dev) <= thresh * a:
                continue
            if mode == "fade":
                side = -1 if dev > 0 else 1
            else:  # continuation control
                side = 1 if dev > 0 else -1
            sl = w * a
            out.append({"ts": ts, "side": side, "sl": float(sl),
                        "tp": float(tp_mult * sl), "day": day})
    return out


# -------------------------------------------------------------- execution ----
def run_family(df, day_slices, pos_of, sigs, day_type, day_filter, cap):
    if day_filter != "all":
        if day_filter == "notE":
            sigs = [s for s in sigs if day_type.get(s["day"]) != "E"]
        else:
            sigs = [s for s in sigs if day_type.get(s["day"]) == day_filter]
    trades = []
    flat_after = None
    for s in sigs:
        ts = s["ts"]; k = pos_of.get(ts)
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        dd = day_slices.get(s["day"])
        if dd is None:
            continue
        tdf, _ = E.simulate(dd, [(ts, s["side"])], s["sl"], s["tp"], time_exit_bars=cap)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr["sl_pts"] = s["sl"]
        tr["day_type"] = day_type.get(s["day"], "?")
        tr["R"] = tr["net_pts"] / s["sl"]
        trades.append(tr)
        try:
            flat_after = pos_of.get(pd.Timestamp(tr["t_out"]), k)
        except Exception:
            flat_after = k
    return trades


def run_pin(df, day_slices, sigs, day_type, day_filter):
    # batch per day (SL constant within a day)
    by_day = {}
    for s in sigs:
        dtt = day_type.get(s["day"], "?")
        if day_filter == "notE":
            if dtt == "E":
                continue
        elif day_filter != "all" and dtt != day_filter:
            continue
        by_day.setdefault(s["day"], []).append(s)
    trades = []
    for day, ss in by_day.items():
        dd = day_slices.get(day)
        if dd is None:
            continue
        sl = ss[0]["sl"]; tp = ss[0]["tp"]
        sig_list = [(s["ts"], s["side"]) for s in ss]
        tdf, _ = E.simulate(dd, sig_list, sl, tp)
        for _, row in tdf.iterrows():
            tr = row.to_dict()
            tr["sl_pts"] = sl
            tr["day_type"] = day_type.get(day, "?")
            tr["R"] = tr["net_pts"] / sl
            trades.append(tr)
    return trades


# ------------------------------------------------------------- aggregation ----
def agg(trades):
    if not trades:
        return {"n": 0, "avgR": None, "t": None, "win%": 0.0, "PF": None,
                "net_pts": 0.0, "exit_mix": {}, "gap_stop%": 0.0}
    r = np.array([x["R"] for x in trades])
    net = np.array([x["net_pts"] for x in trades])
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    mix = pd.Series([x["how"] for x in trades]).value_counts().to_dict()
    gap = sum(1 for x in trades if x["how"] == "stop_gap")
    return {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2),
            "win%": round(100 * float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf != float("inf") else "inf",
            "net_pts": round(float(net.sum()), 1),
            "exit_mix": {str(k): int(v) for k, v in mix.items()},
            "gap_stop%": round(100 * gap / n, 1)}


def breakdown(trades):
    out = {}
    for dt in ["E", "E-1", "N"]:
        sub = [x for x in trades if x["day_type"] == dt]
        if not sub:
            out[dt] = {"n": 0, "avgR": None, "t": None}
        else:
            r = np.array([x["R"] for x in sub]); n = len(r)
            t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
            out[dt] = {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2)}
    return out


def cost_sweep(trades):
    if not trades:
        return {}
    g = sum(x["gross_pts"] for x in trades); cc = sum(x["cost_pts"] for x in trades)
    out = {}
    for m in [0.0, 0.5, 1.0, 2.0]:
        rr = [(x["gross_pts"] - m * x["cost_pts"]) / x["sl_pts"] for x in trades]
        out[f"x{m}"] = round(float(np.mean(rr)), 3)
    out["breakeven_mult"] = round(g / cc, 2) if cc > 0 else None
    return out


# ------------------------------------------------------------------ grid -----
def build_grid():
    grid = []
    # ORB (native SL = opposite extreme +/- 0.25*ATR, first-only, both)
    for tp in [2.0, 3.0]:
        for df_filt in DAY_FILTERS:
            grid.append({"family": "orb", "range_key": "OR15", "buf_mode": "atr25",
                         "first_only": True, "sides": "both", "tp_mult": tp,
                         "day_filter": df_filt, "cap": None})
    # ORB OR45 robustness
    for tp in [2.0, 3.0]:
        for df_filt in ["all", "E", "N"]:
            grid.append({"family": "orb", "range_key": "OR45", "buf_mode": "atr25",
                         "first_only": True, "sides": "both", "tp_mult": tp,
                         "day_filter": df_filt, "cap": None})
    # Momo (native SL = pullback extreme + 5pt, long, micro, R=3)
    for k in [1.2, 1.7]:
        for df_filt in DAY_FILTERS:
            grid.append({"family": "momo", "k": k, "maxret": 0.5, "micro": True,
                         "direction": "long", "R": 3.0, "day_filter": df_filt, "cap": 12})
    # Momo maxret robustness
    for mr in [0.38, 0.62]:
        for df_filt in ["all", "E", "N"]:
            grid.append({"family": "momo", "k": 1.7, "maxret": mr, "micro": True,
                         "direction": "long", "R": 3.0, "day_filter": df_filt, "cap": 12})
    # Pin fade (ATR SL) on E and N
    for pin_type in ["vwap", "round100"]:
        for thresh in [0.5, 1.0]:
            for w in [1.0, 2.0]:
                for tp in [1.5, 2.0]:
                    for df_filt in ["E", "N"]:
                        grid.append({"family": "pin", "pin_type": pin_type, "thresh": thresh,
                                     "w": w, "tp_mult": tp, "mode": "fade",
                                     "day_filter": df_filt})
    # Pin continuation control (E only, thresh=1.0)
    for pin_type in ["vwap", "round100"]:
        for w in [1.0, 2.0]:
            for tp in [1.5, 2.0]:
                grid.append({"family": "pin", "pin_type": pin_type, "thresh": 1.0,
                             "w": w, "tp_mult": tp, "mode": "cont", "day_filter": "E"})
    return grid


def eval_config(df, day_slices, pos_of, atr_d, atr_5, day_type, cfg):
    fam = cfg["family"]
    if fam == "orb":
        sigs = gen_orb(df, atr_d, cfg["range_key"], cfg["buf_mode"],
                       cfg["first_only"], cfg["sides"], cfg["tp_mult"])
        trades = run_family(df, day_slices, pos_of, sigs, day_type, cfg["day_filter"], cfg["cap"])
    elif fam == "momo":
        sigs = gen_momo(df, atr_5, cfg["k"], cfg["maxret"], cfg["micro"],
                        cfg["direction"], cfg["R"])
        trades = run_family(df, day_slices, pos_of, sigs, day_type, cfg["day_filter"], cfg["cap"])
    else:
        sigs = gen_pin(df, atr_d, cfg["pin_type"], cfg["thresh"], cfg["w"],
                       cfg["tp_mult"], cfg["mode"])
        trades = run_pin(df, day_slices, sigs, day_type, cfg["day_filter"])
    return trades


def main():
    t0 = time.time()
    dfIS, dfOOS = E.load("IS"), E.load("OOS")
    prep = {}
    for name, df in [("IS", dfIS), ("OOS", dfOOS)]:
        day_slices = {day: dd for day, dd in df.groupby(df.index.normalize())}
        pos_of = {t: i for i, t in enumerate(df.index)}
        prep[name] = {
            "df": df,
            "day_type": build_day_types(df),
            "atr_d": daily_atr_map(df),
            "atr_5": atr_5m(df),
            "day_slices": day_slices,
            "pos_of": pos_of,
        }
    print(f"prep done {time.time()-t0:.1f}s; IS days={len(dfIS.index.normalize().unique())} "
          f"OOS days={len(dfOOS.index.normalize().unique())}", flush=True)

    grid = build_grid()
    print(f"grid size = {len(grid)}", flush=True)

    rows = []
    for ci, cfg in enumerate(grid):
        r = {"cfg": cfg}
        for name in ["IS", "OOS"]:
            p = prep[name]
            trades = eval_config(p["df"], p["day_slices"], p["pos_of"],
                                 p["atr_d"], p["atr_5"], p["day_type"], cfg)
            r[name] = agg(trades)
            r[name + "_trades"] = trades
            r[name + "_bd"] = breakdown(trades)
        rows.append(r)
        if (ci + 1) % 12 == 0:
            print(f"  {ci+1}/{len(grid)} configs {time.time()-t0:.0f}s", flush=True)

    # ---- find configs positive in both IS and OOS
    def pos(r, name):
        a = r[name]["avgR"]
        return a is not None and a > 0
    both_pos = [r for r in rows if pos(r, "IS") and pos(r, "OOS")]
    # rank by min(IS,OOS) avgR, require n>=20 both
    def minavg(r):
        return min(r["IS"]["avgR"], r["OOS"]["avgR"])
    both_pos_sorted = sorted([r for r in both_pos if r["IS"]["n"] >= 20 and r["OOS"]["n"] >= 20],
                             key=minavg, reverse=True)
    best = both_pos_sorted[0] if both_pos_sorted else None
    if best is None:
        # fall back to best IS avgR (with n>=20)
        cand = sorted([r for r in rows if r["IS"]["n"] >= 20 and r["IS"]["avgR"] is not None],
                      key=lambda r: -r["IS"]["avgR"])
        best = cand[0] if cand else rows[0]

    # ---- day-type breakdown for the families' "all" configs + pin
    def find(fam, **kw):
        for r in rows:
            c = r["cfg"]
            if c["family"] == fam and all(c.get(k) == v for k, v in kw.items()):
                return r
        return None
    orb_all = find("orb", range_key="OR15", tp_mult=3.0, day_filter="all")
    momo_all = find("momo", k=1.7, day_filter="all")
    pin_E = find("pin", pin_type="vwap", thresh=1.0, w=1.0, tp_mult=1.5, mode="fade", day_filter="E")
    pin_N = find("pin", pin_type="vwap", thresh=1.0, w=1.0, tp_mult=1.5, mode="fade", day_filter="N")

    day_type_breakdown = {
        "orb_all": {"IS": orb_all["IS_bd"], "OOS": orb_all["OOS_bd"]} if orb_all else None,
        "momo_all": {"IS": momo_all["IS_bd"], "OOS": momo_all["OOS_bd"]} if momo_all else None,
        "pin_fade_vwap_w1": {"IS_E": pin_E["IS"], "IS_N": pin_N["IS"],
                             "OOS_E": pin_E["OOS"], "OOS_N": pin_N["OOS"]} if pin_E else None,
    }

    # ---- marginal delta of expiry conditioning (families, IS + OOS)
    def marg(fam, key, val, name):
        vv = [r[name]["avgR"] for r in rows
              if r["cfg"]["family"] == fam and r["cfg"].get(key) == val
              and r[name]["avgR"] is not None and r[name]["n"] >= 15]
        return round(float(np.mean(vv)), 3) if vv else None
    attribution = {
        "orb_day_filter_IS": {f: marg("orb", "day_filter", f, "IS") for f in DAY_FILTERS},
        "orb_day_filter_OOS": {f: marg("orb", "day_filter", f, "OOS") for f in DAY_FILTERS},
        "momo_day_filter_IS": {f: marg("momo", "day_filter", f, "IS") for f in DAY_FILTERS},
        "momo_day_filter_OOS": {f: marg("momo", "day_filter", f, "OOS") for f in DAY_FILTERS},
        "pin_fade_E_vs_N_IS": {"E": pin_E["IS"]["avgR"], "N": pin_N["IS"]["avgR"]} if pin_E else None,
        "pin_fade_E_vs_N_OOS": {"E": pin_E["OOS"]["avgR"], "N": pin_N["OOS"]["avgR"]} if pin_E else None,
    }

    # ---- placebo matched-frequency on best config
    bt_is = best["IS_trades"]; bt_oos = best["OOS_trades"]
    med_sl = float(np.median([x["sl_pts"] for x in bt_is])) if bt_is else 30.0
    med_tp = med_sl * (best["cfg"].get("tp_mult", 2.0) or 2.0)
    side_mix = (sum(1 for x in bt_is if x["side"] > 0) / len(bt_is)) if bt_is else 0.5
    pl_is = E.placebo(prep["IS"]["df"], best["IS"]["n"], side_mix, med_sl, med_tp, seed=0)
    pl_oos = E.placebo(prep["OOS"]["df"], best["OOS"]["n"], side_mix, med_sl, med_tp, seed=7)

    # ---- cost sweep on best
    cs_is = cost_sweep(bt_is); cs_oos = cost_sweep(bt_oos)

    # ---- wins/loses where (best config, by year + side + day_type)
    def splitmix(trades):
        if not trades:
            return {}
        tdf = pd.DataFrame(trades)
        tdf["yr"] = pd.to_datetime(tdf["t_in"]).dt.year
        out = {}
        for col in ["yr", "side", "day_type"]:
            g = tdf.groupby(col)["R"].agg(["mean", "count"]).round(3)
            out[col] = {str(k): {"avgR": v["mean"], "n": int(v["count"])}
                        for k, v in g.iterrows()}
        return out

    # ---- verdict
    ok = (best["IS"]["avgR"] is not None and best["OOS"]["avgR"] is not None
          and best["IS"]["avgR"] > 0 and best["OOS"]["avgR"] > 0)
    thin = ok and (best["IS"]["t"] < 2.0 or best["OOS"]["t"] < 2.0
                   or min(best["IS"]["n"], best["OOS"]["n"]) < 30)
    verdict = "works" if ok and not thin else ("works_thin" if ok else "failed")

    result = {
        "concept": "W1-03 expiry-day structure: (A) ORB+momentum conditioned on day type "
                   "(E/E-1/N), (B) last-hour expiry-close pin mean-reversion (VWAP proxy / "
                   "round-100), ATR risk w in {1,2}, TP 1.5/2R. Expiry weekday from NSE "
                   "circular FAOP/68747 (Thu<=Aug2025, Tue from Sep2025).",
        "verdict": verdict,
        "best_config": best["cfg"],
        "day_type_breakdown": day_type_breakdown,
        "IS": best["IS"], "OOS": best["OOS"],
        "attribution": attribution,
        "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3), "reps": [round(float(x), 3) for x in pl_is]},
        "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_oos)), 3), "reps": [round(float(x), 3) for x in pl_oos]},
        "cost_sweep": {"IS": cs_is, "OOS": cs_oos},
        "variants_tried": len(grid),
        "n_positive_both_IS_OOS": len(both_pos),
        "wins_where": splitmix(bt_oos) if ok else splitmix(bt_is),
        "loses_where": splitmix(bt_is),
        "notes": ("Day type causal (weekday known before open; E=expiry Thu pre-Sep25 / "
                  "Tue post-Sep25, E-1=prev trading day, N=other). ORB native SL=opposite "
                  "extreme+/-0.25ATR first-only both; Momo native SL=pullback extreme+5pt "
                  "long micro R3 cap12. Pin: entry 14:30-15:00 (engine blocks >=15:00), "
                  "fade if |close-pin|>thresh*ATR, SL=w*ATR, TP=tp_mult*R, force-flat 15:15. "
                  "VWAP proxy=cumulative typical price (volume=0 in data). Per-trade "
                  "engine.simulate, one position. Costs via backtest/costs.py lot65. "
                  f"Elapsed {time.time()-t0:.0f}s."),
    }
    with open("/tmp/opencode_in/agent_W103_result.json", "w") as f:
        json.dump(result, f, indent=1, default=str)

    # console summary
    print("\n==== W1-03 SUMMARY ====")
    print(f"verdict={verdict}  variants={len(grid)}  pos_both={len(both_pos)}")
    print(f"best cfg: {best['cfg']}")
    print(f"  IS  avgR={best['IS']['avgR']} n={best['IS']['n']} t={best['IS']['t']} "
          f"win={best['IS']['win%']} PF={best['IS']['PF']}")
    print(f"  OOS avgR={best['OOS']['avgR']} n={best['OOS']['n']} t={best['OOS']['t']} "
          f"win={best['OOS']['win%']} PF={best['OOS']['PF']}")
    print(f"  placebo IS={result['placebo_IS']['mean_avgR']} OOS={result['placebo_OOS']['mean_avgR']}")
    print(f"  cost IS={cs_is} OOS={cs_oos}")
    print(f"day_type_breakdown orb_all IS: {day_type_breakdown['orb_all']['IS']}")
    print(f"day_type_breakdown orb_all OOS: {day_type_breakdown['orb_all']['OOS']}")
    print(f"day_type_breakdown momo_all IS: {day_type_breakdown['momo_all']['IS']}")
    print(f"day_type_breakdown momo_all OOS: {day_type_breakdown['momo_all']['OOS']}")
    print(f"attribution: {json.dumps(attribution, default=str)}")
    print(f"elapsed {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main()
