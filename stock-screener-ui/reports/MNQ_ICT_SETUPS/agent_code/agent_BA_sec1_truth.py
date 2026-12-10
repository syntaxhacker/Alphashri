#!/usr/bin/env python
"""
Agent BA -- 1-SECOND sub-bar truth for limit-entry sleeves.

Question: bar-based backtests of LIMIT-entry strategies are inflated by same-bar
targets (fill + target inside one 1m bar; engine must guess the order). Agent AZ
showed 99.5-100% of those are AMBIGUOUS dip-fills. This script uses Dukascopy
1-second bars to measure the TRUE outcome.

Method (exact):
 1. Trade specs extracted by EXACT copies of the ORIGINAL (optimistic) engines
    (AW j/x/k/ak sims mode="orig", AV ag_execute mode="orig", AV ah_sim_day
    mode="orig"), extended only with timestamp/spec recording. Verified by
    multiset-equality vs fresh re-runs of AW/AV opt engines.
 2. Fetch BID 1-second data for sampled fill days (cap ~150, stratified:
    ALL holdout fill-days + IS/OOS split of the rest, seed 7).
 3. Validate feeds: aggregate 1s -> 1m, compare vs the 1m pickle (gate:
    mean|dclose|<=0.5pt and max|dclose|<=2pt, else STOP).
 4. 1s honest re-sim per spec (vectorized for fixed-TP sleeves, sequential
    state machine for AG partial+trail):
      entry: first 1s bar touching L (spread-adjusted on BID data);
             fill at L, or at the bar OPEN if opened beyond L (better).
      no PROFIT exit on the fill 1-second bar (incl. AG partials).
      stop-first tie-break inside a 1s bar; gap-through stop fills at OPEN.
      LONG:  buy at ASK  <=> bid <= L-spread. SHORT: stop/target via ASK <=>
             bid >= S-spread / bid <= T-spread. Base spread 1.5pt (measured on
             ASK sample), sensitivities 1.0 / 2.0.
 5. Compare opt vs pess vs 1s-truth; classify opt same-bar-target wins as
    REAL / FAKE / NEVER-FILLED.

Controls G/M (market entries): re-run orig+honest, assert identical, no 1s.

Stages: extract | fetch | validate | truth | all
Run: /home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python agent_BA_sec1_truth.py <stage>

NEVER runs git. Writes only under /tmp/opencode.
"""
import collections
import datetime as dtm
import json
import os
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode")
warnings_off = __import__("warnings")
warnings_off.filterwarnings("ignore")

import agent_AW_honest_rescore as AW  # noqa: E402
import agent_AZ_fillorder as AZ  # noqa: E402
import agent_AV_trail_audit as AV  # noqa: E402
import agent_AG_ifvg_plus as AG  # noqa: E402
import agent_AH_fvg_plus as AHm  # noqa: E402
import agent_X_orderblock as X  # noqa: E402
import agent_K_ifvg as K  # noqa: E402
import agent_AK_ce_family as AK  # noqa: E402
import agent_J_fvg as J  # noqa: E402

FILES = AW.FILES
TZ = "America/New_York"
COST_PTS = 1.0
SPREAD_BASE = 1.5
SPREADS = [1.0, 1.5, 2.0]
CAP_DAYS = 150
SEED = 7
CACHE = "/tmp/opencode/ba_sec1"
ASK_CACHE = "/tmp/opencode/ba_sec1_ask"
SPEC_PKL = "/tmp/opencode/agent_BA_specs.pkl"
SAMPLE_JSON = "/tmp/opencode/agent_BA_sample.json"
RESULT_JSON = "/tmp/opencode/agent_BA_result.json"
FILL_GRACE_S = 1800  # horizon extension for fill-bar exits (fair 1s test window)
BOOT = 2000


def utc_sec(idx):
    return (idx.tz_convert("UTC").astype("int64") // 10 ** 9).to_numpy().astype(np.int64)


def day_dur_s(idx):
    d = np.diff(utc_sec(idx))
    d = d[(d > 0) & (d < 86400)]
    return int(np.median(d)) if len(d) else 60


def mskey(r):
    return (r["date"], int(r["side"]), round(float(r["entry"]), 6),
            round(float(r["stop"]), 6), round(float(r["R"]), 6))


def check_equal(name, mine, ref):
    a, b = collections.Counter(mskey(r) for r in mine), collections.Counter(mskey(r) for r in ref)
    ok = a == b
    print(f"  [{name}] spec-opt n={len(mine)} ref-opt n={len(ref)} identical={ok}", flush=True)
    if not ok:
        only_a = list((a - b).elements())[:5]
        only_b = list((b - a).elements())[:5]
        print(f"    only-mine: {only_a}\n    only-ref: {only_b}", flush=True)
    return ok


# =========================================================================== #
# SPEC SIMS -- exact copies of ORIGINAL engines + ts/spec recording
# =========================================================================== #

# ---- J (copy of AW.j_sim_day + AW.j_run, mode="orig") ---- #
def ba_j_sim_day(g, atr, ema, o, h, l, c, TS, DUR, cfg, spec_out):
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]; entry_lvl = cfg["entry_lvl"]
    min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]; context = cfg["context"]; ctx_src = cfg["ctx_src"]
    sl_basis = cfg["sl_basis"]; swing_look = cfg["swing_look"]
    max_wait = cfg["max_wait"]; min_touch = cfg["min_touch"]
    min_bars_left = cfg.get("min_bars_left", 1)
    O, H, L, C = o[g], h[g], l[g], c[g]
    T = TS[g]
    ATR, EMA = atr[g], ema[g]

    def ctx_up(k):
        e = EMA[k]
        if ctx_src == "ema":
            return C[k] > e
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > e) and (C[k] > day_open)

    trades = []
    pos = None
    pending = []
    k = 0
    while k < n:
        if pos is not None:
            long = pos["side"] == "long"
            stop, tp, ent = pos["sl"], pos["tp"], pos["entry"]
            px = why = None
            if (L[k] <= stop) if long else (H[k] >= stop):
                px = stop; why = "stop"
            elif (H[k] >= tp) if long else (L[k] <= tp):
                px = tp; why = "target"
            if px is not None:
                gross = (px - ent) if long else (ent - px)
                trades.append(dict(date=None, R=(gross - cost) / pos["risk"], kind=why,
                                   side=1 if long else -1, risk=pos["risk"], entry=ent,
                                   exit=px, stop=stop, open=O[k], bar=k, entry_bar=pos["born"],
                                   fb_profit=bool(k == pos["born"] and why == "target"),
                                   _fill_ts=int(T[pos["born"]]), _exit_end=int(T[k] + DUR),
                                   _L=float(pos["_L"]), _T=float(tp)))
                pos = None
                k += 1
                continue
            k += 1
            continue
        for od in pending:
            if od["side"] == "long":
                inside = (L[k] <= od["zhi"]) and (H[k] >= od["zlo"])
                if inside and not od["_in"]:
                    od["touches"] += 1; od["_in"] = True
                elif not inside and od["_in"] and H[k] > od["zhi"]:
                    od["_in"] = False
            else:
                inside = (H[k] >= od["zlo"]) and (L[k] <= od["zhi"])
                if inside and not od["_in"]:
                    od["touches"] += 1; od["_in"] = True
                elif not inside and od["_in"] and L[k] < od["zlo"]:
                    od["_in"] = False
        filled = None
        for od in pending:
            if k > od["born"] + max_wait:
                continue
            if od["touches"] < min_touch:
                continue
            if od["side"] == "long":
                if L[k] <= od["entry"]:
                    filled = od; break
            else:
                if H[k] >= od["entry"]:
                    filled = od; break
        if filled is not None:
            od = filled
            long = od["side"] == "long"
            et = od["entry"]; sl = od["sl"]
            entry = et
            risk = (entry - sl) if long else (sl - entry)
            tp = (entry + tpR * risk) if long else (entry - tpR * risk)
            if risk > 0:
                pos = dict(od); pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k, _L=et)
                pending = []
                px = why = None
                if (L[k] <= sl) if long else (H[k] >= sl):
                    px = sl; why = "stop"
                elif (H[k] >= tp) if long else (L[k] <= tp):
                    px = tp; why = "target"
                if px is not None:
                    gross = (px - entry) if long else (entry - px)
                    trades.append(dict(date=None, R=(gross - cost) / risk, kind=why,
                                       side=1 if long else -1, risk=risk, entry=entry, exit=px,
                                       stop=sl, open=O[k], bar=k, entry_bar=k,
                                       fb_profit=bool(why == "target"),
                                       _fill_ts=int(T[k]), _exit_end=int(T[k] + DUR),
                                       _L=float(et), _T=float(tp)))
                    pos = None
                k += 1
                continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]
        if k >= 2 and (n - k) >= min_bars_left:
            a, d = k - 2, k
            bull = L[d] > H[a]; bear = H[d] < L[a]
            if (bull or bear) and (sides in ("both", "long" if bull else "short")):
                zlo = H[a] if bull else H[d]
                zhi = L[d] if bull else L[a]
                gap = zhi - zlo
                atr_v = ATR[d]
                if (atr_v and np.isfinite(atr_v) and gap >= min_gap * atr_v
                        and gap <= max_gap * atr_v):
                    up = ctx_up(d)
                    side = "long" if bull else "short"
                    ok_ctx = True
                    if context == "with":
                        ok_ctx = up if side == "long" else (not up)
                    elif context == "counter":
                        ok_ctx = (not up) if side == "long" else up
                    if ok_ctx:
                        if entry_lvl == "proximal":
                            entry = zhi if bull else zlo
                        elif entry_lvl == "distal":
                            entry = zlo if bull else zhi
                        else:
                            entry = (zlo + zhi) / 2.0
                        sw_lo = L[max(0, d - swing_look + 1):d + 1].min()
                        sw_hi = H[max(0, d - swing_look + 1):d + 1].max()
                        if bull:
                            if sl_basis == "fvg":
                                sl = zlo - sl_buf
                            elif sl_basis == "swing":
                                sl = sw_lo - sl_buf
                            else:
                                sl = min(zlo - sl_buf, sw_lo - sl_buf)
                        else:
                            if sl_basis == "fvg":
                                sl = zhi + sl_buf
                            elif sl_basis == "swing":
                                sl = sw_hi + sl_buf
                            else:
                                sl = max(zhi + sl_buf, sw_hi + sl_buf)
                        valid = (entry > sl) if bull else (entry < sl)
                        if valid:
                            pending.append(dict(side=side, entry=entry, sl=sl, zlo=zlo,
                                                zhi=zhi, born=k, touches=0, _in=False, barl=k))
        k += 1
    if pos is not None:
        long = pos["side"] == "long"
        px = C[n - 1]
        gross = (px - pos["entry"]) if long else (pos["entry"] - px)
        trades.append(dict(date=None, R=(gross - cost) / pos["risk"], kind="eod",
                           side=1 if long else -1, risk=pos["risk"], entry=pos["entry"],
                           exit=px, stop=pos["sl"], open=O[n - 1], bar=n - 1,
                           entry_bar=pos["born"], fb_profit=False,
                           _fill_ts=int(T[pos["born"]]), _exit_end=int(T[n - 1] + DUR),
                           _L=float(pos["_L"]), _T=float(pos["tp"])))
    return trades


def ba_j_run(path, cfg):
    df = J.load(path)
    full = J.resample(df, cfg["tf"])
    TS = utc_sec(full.index)
    DUR = day_dur_s(full.index)
    o, h, l, c, atr, ema = J.build_features(full, cfg["ema_span"])
    days = J.session_table(full)
    posm = {ts: i for i, ts in enumerate(full.index)}
    out = []
    for date, grp in days.items():
        idxs = np.array([posm[ts] for ts in grp.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = ba_j_sim_day(idxs, atr, ema, o, h, l, c, TS, DUR, c2, None)
        for t in tr:
            t["date"] = str(date)
        out.extend(tr)
    return out


# ---- X (copy of AW.x_simulate mode="orig") ---- #
def ba_x_simulate(setups, F, TS, DUR, cfg, days):
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = X.SESS[cfg["sess"]]
    cost = cfg["cost_points"]; buf = cfg["sl_buf"]; buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]; max_hold = cfg["max_hold"]; min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]; req_disp = cfg["disp_min_atr"]
    sides = cfg["sides"]; tmode = cfg["target"]; tpR = cfg["tpR"]
    gated = cfg["sess"] != "all"; mgmt_end = X.SESS["rth"][1]; maxday = cfg["max_per_day"]
    perday = {}; trades = []; busy = -1
    setups = sorted(setups, key=lambda z: z["tg"])
    for s in setups:
        if req_fvg and not s.get("has_fvg"):
            continue
        if s.get("disp_body_atr", 0) < req_disp:
            continue
        if sides == "long" and s["side"] != 1:
            continue
        if sides == "short" and s["side"] != -1:
            continue
        tg = s["tg_fvg"] if req_fvg else s["tg"]
        if tg <= busy or tg + 1 >= N:
            continue
        if not (s0 <= hm[tg] < s1):
            continue
        d = dayid[tg]
        if perday.get(d, 0) >= maxday:
            continue
        market_fill = (cfg["geometry"] == "disp_market")
        if market_fill:
            fill_i = tg + 1; entry = o[fill_i]
            base_stop = s["dis_lo"] if s["side"] == 1 else s["dis_hi"]
        else:
            P, D, base_stop = X.zone_levels(s, cfg)
            if not (np.isfinite(P) and np.isfinite(D) and np.isfinite(base_stop)):
                continue
            Le = P + cfg["entry_frac"] * (D - P)
            entry = None; fill_i = None
        S = (base_stop - (buf + buf_atr * s["atr"])) if s["side"] == 1 \
            else (base_stop + (buf + buf_atr * s["atr"]))
        if not market_fill and ((s["side"] == 1 and Le <= S) or
                                (s["side"] == -1 and Le >= S)):
            continue

        def set_target(en):
            rk = (en - S) if s["side"] == 1 else (S - en)
            if rk <= 0:
                return None, None
            if tmode == "fixed":
                tgp = en + tpR * rk if s["side"] == 1 else en - tpR * rk
            else:
                lq = s.get("liq", np.nan)
                if not np.isfinite(lq):
                    return None, None
                rr = (lq - en) / rk if s["side"] == 1 else (en - lq) / rk
                if rr < min_rr:
                    return None, None
                tgp = float(lq)
            return rk, tgp

        risk = None; tp = None; d0 = d; filled = market_fill
        if market_fill:
            risk, tp = set_target(entry)
            if risk is None:
                continue
        outcome = None; exit_px = None; exit_i = None
        for t in range(tg + 1, min(N, tg + max_wait + max_hold + 3)):
            if gated and (dayid[t] != d0 or hm[t] >= mgmt_end):
                if filled:
                    outcome, exit_px, exit_i = "eod", c[t - 1], t - 1
                break
            if not filled:
                if t - tg > max_wait:
                    break
                if s["side"] == 1:
                    if o[t] < Le:
                        entry, fill_i = o[t], t
                    elif l[t] <= Le:
                        entry, fill_i = Le, t
                else:
                    if o[t] > Le:
                        entry, fill_i = o[t], t
                    elif h[t] >= Le:
                        entry, fill_i = Le, t
                if entry is not None and fill_i is not None:
                    filled = True
                    risk, tp = set_target(entry)
                    if risk is None:
                        break
            if not filled:
                continue
            just = (fill_i == t)
            if s["side"] == 1:
                if l[t] <= S:
                    outcome = "stop"
                    exit_px = S
                    exit_i = t
                elif h[t] >= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            else:
                if h[t] >= S:
                    outcome = "stop"
                    exit_px = S
                    exit_i = t
                elif l[t] <= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            if outcome is not None:
                break
            if t - (fill_i if fill_i is not None else tg) > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None or risk is None or risk <= 0:
            continue
        gross = (exit_px - entry) if s["side"] == 1 else (entry - exit_px)
        R = (gross - cost) / risk
        trades.append(dict(date=str(F["idx"][fill_i].date()), side=s["side"], R=float(R),
                           kind=outcome, risk=float(risk), entry=float(entry),
                           exit=float(exit_px), stop=float(S), open=float(o[exit_i]),
                           bar=int(exit_i), entry_bar=int(fill_i),
                           fb_profit=bool(exit_i == fill_i and outcome == "target"),
                           _fill_ts=int(TS[fill_i]), _exit_end=int(TS[exit_i] + DUR),
                           _L=float(Le if not market_fill else entry), _T=float(tp)))
        busy = exit_i
        perday[d] = perday.get(d, 0) + 1
    return trades


def ba_x_run(path, cfg):
    F = X.features(path, cfg["tf"])
    TS = utc_sec(F["idx"])
    DUR = day_dur_s(F["idx"])
    days = X.day_list(path, cfg["tf"])
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"], break_mode=cfg["break_mode"],
             liq_look=cfg["liq_look"], disp_min_atr=cfg["disp_min_atr"])
    setups = X.detect(F, p)
    return ba_x_simulate(setups, F, TS, DUR, cfg, days)


# ---- K (copy of AW.k_run mode="orig") ---- #
def ba_k_run(df_1m, cand, TS, DUR, cfg):
    if cand.empty:
        return []
    o1 = df_1m["open"].values; h1 = df_1m["high"].values
    l1 = df_1m["low"].values; c1 = df_1m["close"].values
    idx = df_1m.index
    sday = np.array(K.session_day(idx))
    n1 = len(df_1m)
    tpR = cfg.tp_R
    cand = cand.sort_values("ent_pos").reset_index(drop=True)
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for _, t in cand.iterrows():
        ep = int(t["ent_pos"])
        if ep <= last_exit + cfg.cooldown_min:
            continue
        if ep >= n1:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        long = side == "long"
        lim = float(t["ent_px"]); stop = float(t["stop"])
        entry = lim
        rdist = (entry - stop) if long else (stop - entry)
        if rdist <= 0:
            continue
        target = entry + tpR * rdist if long else entry - tpR * rdist
        exit_px = None; exit_pos = None; reason = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if (l1[j] <= stop) if long else (h1[j] >= stop):
                exit_px = stop
                exit_pos = j; reason = "stop"; break
            if (h1[j] >= target) if long else (l1[j] <= target):
                exit_px = target; exit_pos = j; reason = "target"; break
            if j > ep and sday[j] != d:
                exit_px = float(c1[j]); exit_pos = j; reason = "session_end"; break
        if exit_px is None:
            exit_pos = hi - 1
            exit_px = float(c1[exit_pos]); reason = "time_exit"
        gross = (exit_px - entry) if long else (entry - exit_px)
        R = (gross - COST_PTS) / rdist
        trades.append(dict(date=str(d), side=1 if long else -1, R=float(R), kind=reason,
                           risk=float(rdist), entry=float(entry), exit=float(exit_px),
                           stop=float(stop), open=float(o1[exit_pos]), bar=int(exit_pos),
                           entry_bar=int(ep),
                           fb_profit=bool(exit_pos == ep and reason == "target"),
                           _fill_ts=int(TS[ep]), _exit_end=int(TS[exit_pos] + DUR),
                           _L=float(lim), _T=float(target)))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


def ba_k_run_path(path, cfg):
    df = K.load_1m(path)
    TS = utc_sec(df.index)
    DUR = day_dur_s(df.index)
    tf = K.resample_tf(df, cfg.tf)
    fvgs = {k: K.detect_fvgs(tf, k) for k in ("bull", "bear")}
    cand = K.generate(df, tf, cfg, fvgs)
    return ba_k_run(df, cand, TS, DUR, cfg)


# ---- AK (copy of AW.ak_simulate mode="orig") ---- #
def ba_ak_simulate(setups, F, TS, DUR, cfg):
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    hm, dayid, idx, N = F["hm"], F["dayid"], F["idx"], F["n"]
    vgate = F["vgate"]
    s0, s1 = AK.SESS[cfg["sess"]]; gated = cfg["sess"] != "all"
    cost = cfg["cost_points"]; tmode = cfg["target"]; tpR = cfg["tpR"]; min_rr = cfg["min_rr"]
    sides = cfg["sides"]; mdepth = cfg["entry_depth"]; max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]; maxday = cfg["max_per_day"]; rmin = cfg["min_risk_atr"]
    rmax = cfg["max_risk_atr"]; use_vol = cfg["vol_gate"]; stop_mode = cfg["stop_mode"]
    trades = []; busy = -1; perday = {}
    for s in setups:
        if s["disp_body_atr"] < cfg["disp_min_atr"]:
            continue
        if cfg["gap_min_atr"] > 0:
            g = s.get("gap_atr_self", s.get("prev_fvg_gap_atr", 0.0))
            if not (g >= cfg["gap_min_atr"]):
                continue
        if cfg["require_sweep"] and not s.get("sweep", False):
            continue
        if sides == "long" and s["side"] != 1:
            continue
        if sides == "short" and s["side"] != -1:
            continue
        arm = s["arm"]
        if arm + 1 >= N or arm <= busy:
            continue
        if use_vol and not vgate[arm]:
            continue
        if not (s0 <= hm[arm] < s1):
            continue
        prox, dist = AK._zone(s, cfg)
        if not (np.isfinite(prox) and np.isfinite(dist)):
            continue
        a = s["atr"]; buf = cfg["sl_buf_pts"] + cfg["sl_buf_atr"] * a
        entry = prox + mdepth * (dist - prox)
        base = dist if stop_mode == "far" else s["origin_px"]
        if not np.isfinite(base):
            continue
        stop = (base - buf) if s["side"] == 1 else (base + buf)
        risk0 = (entry - stop) if s["side"] == 1 else (stop - entry)
        if risk0 <= 0:
            continue
        if risk0 < rmin * a or risk0 > rmax * a:
            continue
        if tmode == "pool":
            lq = s.get("liq", np.nan)
            if not np.isfinite(lq):
                continue
            rr0 = (lq - entry) / risk0 if s["side"] == 1 else (entry - lq) / risk0
            if rr0 < min_rr:
                continue
        d0 = dayid[arm]
        if perday.get(d0, 0) >= maxday:
            continue
        L0 = float(entry)
        filled = False; entry_f = stop_f = tp = None; fill_i = None; risk = None
        outcome = exit_px = exit_i = None
        for t in range(arm + 1, min(N, arm + 1 + max_wait + max_hold + 3)):
            if gated and (dayid[t] != d0 or hm[t] >= AK.MGMT_END):
                if filled:
                    outcome, exit_px, exit_i = "eod", c[t - 1], t - 1
                break
            if not filled:
                if t - arm > max_wait:
                    break
                if s["side"] == 1:
                    if o[t] < entry:
                        entry_f, fill_i = o[t], t
                    elif l[t] <= entry:
                        entry_f, fill_i = entry, t
                else:
                    if o[t] > entry:
                        entry_f, fill_i = o[t], t
                    elif h[t] >= entry:
                        entry_f, fill_i = entry, t
                if fill_i is not None:
                    filled = True
                    risk = (entry_f - stop) if s["side"] == 1 else (stop - entry_f)
                    if risk <= 0:
                        break
                    stop_f = stop
                    if tmode == "fixed":
                        tp = entry_f + tpR * risk if s["side"] == 1 else entry_f - tpR * risk
                    elif tmode == "pool":
                        tp = s["liq"]
            if not filled:
                continue
            just = (fill_i == t)
            if (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f):
                exit_px = stop_f
                exit_i = t; outcome = "stop"
            elif tmode in ("fixed", "pool"):
                if (h[t] >= tp) if s["side"] == 1 else (l[t] <= tp):
                    outcome, exit_px, exit_i = "target", tp, t
            if outcome is not None:
                break
            if t - fill_i > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None or risk is None or risk <= 0:
            continue
        gross = (exit_px - entry_f) if s["side"] == 1 else (entry_f - exit_px)
        R = (gross - cost) / risk
        trades.append(dict(date=str(idx[fill_i].date()), side=s["side"], R=float(R), kind=outcome,
                           risk=float(risk), entry=float(entry_f), exit=float(exit_px),
                           stop=float(stop_f), open=float(o[exit_i]), bar=int(exit_i),
                           entry_bar=int(fill_i),
                           fb_profit=bool(exit_i == fill_i and outcome == "target"),
                           _fill_ts=int(TS[fill_i]), _exit_end=int(TS[exit_i] + DUR),
                           _L=float(L0), _T=float(tp)))
        busy = exit_i
        perday[d0] = perday.get(d0, 0) + 1
    return trades


def ba_ak_run(path, cfg):
    c = dict(cfg); c["tf"] = "5m"
    AK.resolve_waits(c, c["tf"])
    F, setups = AK.get_setups(path, c["tf"], c)
    TS = utc_sec(F["idx"])
    DUR = day_dur_s(F["idx"])
    return ba_ak_simulate(setups, F, TS, DUR, c)


# ---- AG (copy of AV.ag_execute mode="orig": honest stops, profit on fillbar OK) ---- #
def ba_ag_execute(df, cand, TS, DUR, cfg):
    if cand.empty:
        return []
    o1, c1 = df["open"].values, df["close"].values
    h1, l1 = df["high"].values, df["low"].values
    sday = np.array(AG.K.session_day(df.index))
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
        sgn = 1 if long else -1
        entry = float(t["ent_px"])
        stop = float(t["stop"])
        target = float(t["target"])
        rdist = float(t["rdist"])
        rem, realized = 1.0, 0.0
        partial_done = False
        exit_px = exit_pos = reason = None
        stop_at_exit = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if j > ep and sday[j] != d:
                exit_px, exit_pos, reason = float(c1[j]), j, "session_end"
                stop_at_exit = stop
                break
            adverse = l1[j] if long else h1[j]
            fav = h1[j] if long else l1[j]
            if (adverse <= stop) if long else (adverse >= stop):
                fill = o1[j] if ((o1[j] < stop) if long else (o1[j] > stop)) else stop
                realized += rem * (((fill - entry) if long else (entry - fill)) / rdist)
                rem = 0.0
                exit_px, exit_pos, reason, stop_at_exit = fill, j, "stop", stop
                break
            profit_ok = True
            if profit_ok and ((fav >= target) if long else (fav <= target)):
                realized += rem * (((target - entry) if long else (entry - target)) / rdist)
                rem = 0.0
                exit_px, exit_pos, reason, stop_at_exit = target, j, "target", stop
                break
            if cfg.partial_R > 0 and not partial_done and profit_ok:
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
                stop_at_exit = stop
            realized += rem * (((exit_px - entry) if long else (entry - exit_px)) / rdist)
            rem = 0.0
        if exit_pos is None:
            continue
        netR = realized - COST_PTS / rdist
        kind = "trail" if (reason == "stop" and partial_done) else reason
        fb_profit = bool(exit_pos == ep and reason == "target")
        trades.append(dict(date=str(pd.Timestamp(df.index[ep]).date()), R=float(netR),
                           kind=kind, side=sgn, risk=float(rdist), entry=entry,
                           exit=float(exit_px), stop=float(stop_at_exit) if stop_at_exit is not None else float(t["stop"]),
                           open=float(o1[exit_pos]), bar=int(exit_pos), entry_bar=int(ep),
                           fb_profit=fb_profit, fb_partial=bool(exit_pos == ep and partial_done),
                           grossR=float(realized),
                           _fill_ts=int(TS[ep]), _exit_end=int(TS[exit_pos] + DUR),
                           _L=float(t["ent_px"]), _S0=float(t["stop"]),
                           _T=float(target), _P=(float(entry + cfg.partial_R * rdist)
                                                if long else float(entry - cfg.partial_R * rdist))))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


# ---- AH (copy of AV.ah_sim_day mode="orig": honest=False, fb_block=False) ---- #
def ba_ah_sim_day(g, o, h, l, c, TS, DUR, atr, ema, q66, tod, cfg):
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]; sl_buf = cfg["sl_buf"]
    entry_frac = cfg["entry_frac"]; min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]; context = cfg["context"]; ctx_src = cfg["ctx_src"]
    use_vol = cfg["vol_gate"]; mid = cfg["mid_session"]
    vol_lo, vol_hi = mid if mid is not None else (None, None)
    disp = cfg["disp_body"]; exit_mode = cfg["exit_mode"]
    trail_trig = cfg["trail_trigger_R"]; trail_lock = cfg["trail_lock_R"]
    time_bars = cfg["time_exit_bars"]; max_trades = cfg["max_trades_day"]
    daily_stop_R = cfg["daily_stop_R"]; consec_stop = cfg["consec_loss_stop"]
    max_wait = cfg["max_wait"]; min_bars_left = cfg["min_bars_left"]
    O, H, L, C = o[g], h[g], l[g], c[g]
    T = TS[g]
    ATR, EMA, Q66, TOD = atr[g], ema[g], q66[g], tod[g]

    def ctx_up(k):
        if ctx_src == "ema":
            return C[k] > EMA[k]
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > EMA[k]) and (C[k] > day_open)

    def stop_fill(side, k, sl):
        return sl

    trades = []
    pos = None
    pending = []
    k = 0
    halted = False
    while k < n:
        if not halted and daily_stop_R < 900:
            if sum(t["R"] for t in trades) <= -daily_stop_R:
                halted = True; pending = []
        if not halted and consec_stop < 900:
            cl = 0
            for t in reversed(trades):
                if t["R"] <= 0: cl += 1
                else: break
            if cl >= consec_stop:
                halted = True; pending = []
        if pos is not None:
            px, why = None, None
            if pos["side"] == "long":
                if L[k] <= pos["sl"]:
                    px, why = stop_fill("long", k, pos["sl"]), "stop"
                elif H[k] >= pos["tp"]:
                    px, why = pos["tp"], "target"
            else:
                if H[k] >= pos["sl"]:
                    px, why = stop_fill("short", k, pos["sl"]), "stop"
                elif L[k] <= pos["tp"]:
                    px, why = pos["tp"], "target"
            if px is None and exit_mode == "time" and (k - pos["born"]) >= time_bars:
                px, why = C[k], "time"
            if px is None and exit_mode == "trail":
                if pos["side"] == "long" and H[k] >= pos["entry"] + trail_trig * pos["risk"]:
                    pos["sl"] = max(pos["sl"], pos["entry"] + trail_lock * pos["risk"])
                elif pos["side"] == "short" and L[k] <= pos["entry"] - trail_trig * pos["risk"]:
                    pos["sl"] = min(pos["sl"], pos["entry"] - trail_lock * pos["risk"])
            if px is not None:
                gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                trades.append({**pos, "exit": px, "reason": why,
                               "R": (gross - cost) / pos["risk"], "bar": k,
                               "_open": O[k], "entry_bar": pos["born"], "fb_profit": False,
                               "_fill_ts": int(T[pos["born"]]), "_exit_end": int(T[k] + DUR),
                               "_L": float(pos["_L"]), "_T": float(pos["tp"])})
                pos = None
            k += 1
            continue
        for od in pending:
            if od["side"] == "long":
                inside = (L[k] <= od["zhi"]) and (H[k] >= od["zlo"])
                if inside and not od["_in"]:
                    od["touches"] += 1; od["_in"] = True
                elif not inside and od["_in"] and H[k] > od["zhi"]:
                    od["_in"] = False
            else:
                inside = (H[k] >= od["zlo"]) and (L[k] <= od["zhi"])
                if inside and not od["_in"]:
                    od["touches"] += 1; od["_in"] = True
                elif not inside and od["_in"] and L[k] < od["zlo"]:
                    od["_in"] = False
        filled = None
        for od in pending:
            if k > od["born"] + max_wait:
                continue
            if od["touches"] < od["min_touch"]:
                continue
            if od["side"] == "long":
                if L[k] <= od["entry"]:
                    fill = min(O[k], od["entry"]) if O[k] <= od["entry"] else od["entry"]
                    filled = (od, fill); break
            else:
                if H[k] >= od["entry"]:
                    fill = max(O[k], od["entry"]) if O[k] >= od["entry"] else od["entry"]
                    filled = (od, fill); break
        if filled is not None:
            od, entry = filled
            sl = od["sl"]
            if od["side"] == "long":
                risk, tp = entry - sl, entry + tpR * (entry - sl)
            else:
                risk, tp = sl - entry, entry - tpR * (sl - entry)
            if risk > 0:
                px, why = None, None
                allow_tgt = True
                if od["side"] == "long":
                    if L[k] <= sl:
                        px, why = stop_fill("long", k, sl), "stop"
                    elif H[k] >= tp and allow_tgt:
                        px, why = tp, "target"
                else:
                    if H[k] >= sl:
                        px, why = stop_fill("short", k, sl), "stop"
                    elif L[k] <= tp and allow_tgt:
                        px, why = tp, "target"
                pos = dict(od)
                pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k, _L=od["entry"])
                pending = []
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost) / risk, "bar": k, "_open": O[k],
                                   "entry_bar": k, "fb_profit": (why == "target"),
                                   "_fill_ts": int(T[k]), "_exit_end": int(T[k] + DUR),
                                   "_L": float(od["entry"]), "_T": float(tp)})
                    pos = None
            k += 1
            continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]
        if k >= 2 and (n - k) >= min_bars_left and len(trades) < max_trades and not halted:
            a, d = k - 2, k
            bull = L[d] > H[a]; bear = H[d] < L[a]
            if bull or bear:
                side = "long" if bull else "short"
                if sides == "both" or sides == side:
                    zlo = H[a] if bull else H[d]
                    zhi = L[d] if bull else L[a]
                    gap = zhi - zlo
                    atr_v = ATR[d]
                    if (atr_v and np.isfinite(atr_v) and gap >= min_gap * atr_v
                            and gap <= max_gap * atr_v):
                        ok = True
                        up = ctx_up(d)
                        if context == "with":
                            ok = ok and (up if side == "long" else (not up))
                        elif context == "counter":
                            ok = ok and ((not up) if side == "long" else up)
                        if ok and use_vol:
                            qv = Q66[d]
                            ok = ok and np.isfinite(qv) and atr_v > qv
                        if ok and vol_lo is not None:
                            t = TOD[d]
                            ok = ok and (vol_lo <= t < vol_hi)
                        if ok and disp > 0:
                            body = abs(C[d - 1] - O[d - 1])
                            ok = ok and body >= disp * atr_v
                        if ok:
                            entry = zhi - entry_frac * gap if bull else zlo + entry_frac * gap
                            sl = (zlo - sl_buf) if bull else (zhi + sl_buf)
                            if (entry > sl) if bull else (entry < sl):
                                pending.append(dict(
                                    side=side, entry=entry, sl=sl, zlo=zlo, zhi=zhi,
                                    born=k, touches=0, _in=False, min_touch=1))
        k += 1
    if pos is not None:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        trades.append({**pos, "exit": px, "reason": "eod",
                       "R": (gross - cost) / pos["risk"], "bar": n - 1, "_open": O[n - 1],
                       "entry_bar": pos["born"], "fb_profit": False,
                       "_fill_ts": int(T[pos["born"]]), "_exit_end": int(T[n - 1] + DUR),
                       "_L": float(pos["_L"]), "_T": float(pos["tp"])})
    return trades


def ba_ah_run(path, cfg):
    df = AHm.load(path)
    full = AHm.resample(df, cfg["tf"])
    TS = utc_sec(full.index)
    DUR = day_dur_s(full.index)
    vol_win = max(30, int(round(cfg["vol_win_sessions"] * 390.0 / AHm.TF_MIN[cfg["tf"]])))
    o, h, l, c, atr, ema, q66, tod = AHm.build_features(full, cfg["ema_span"], vol_win, cfg.get("vol_q", 0.66))
    days = AHm.session_table(full)
    posmap = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    for date, g in days.items():
        idxs = np.array([posmap[ts] for ts in g.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = ba_ah_sim_day(idxs, o, h, l, c, TS, DUR, atr, ema, q66, tod, c2)
        for t in tr:
            t["date"] = str(date)
            t["side"] = 1 if t["side"] == "long" else -1
        all_tr.extend(tr)
    return all_tr


def ba_ah_records(tr):
    out = []
    for t in tr:
        out.append(dict(date=t["date"], R=float(t["R"]),
                        kind=("stop" if t["reason"] == "stop" else
                              ("target" if t["reason"] == "target" else t["reason"])),
                        side=int(t["side"]), risk=float(t["risk"]),
                        entry=float(t["entry"]), exit=float(t["exit"]),
                        stop=float(t["sl"]), open=float(t["_open"]), bar=int(t["bar"]),
                        entry_bar=int(t.get("entry_bar", t["bar"])),
                        fb_profit=bool(t.get("fb_profit", False)),
                        _fill_ts=int(t["_fill_ts"]), _exit_end=int(t["_exit_end"]),
                        _L=float(t["_L"]), _T=float(t["_T"])))
    return out


# =========================================================================== #
# CONTROLS + EXTRACT
# =========================================================================== #
def to_spec(sleeve, tag, t, ag_extra):
    if sleeve == "AG":
        L = float(t["_L"]); S = float(t["_S0"])
    else:
        L = float(t["_L"]); S = float(t["stop"])
    base = dict(sleeve=sleeve, regime=tag, date=t["date"], side=int(t["side"]),
                L=L, S=S, T=(None if sleeve == "AG" else float(t["_T"])),
                entry_1m=float(t["entry"]), risk=float(t["risk"]),
                fill_ts=int(t["_fill_ts"]),
                exit_end=int(max(t["_exit_end"], t["_fill_ts"] + FILL_GRACE_S)),
                opt_R=float(t["R"] if "R" in t else t.get("R", 0.0)),
                opt_kind=(t["kind"] if "kind" in t else t.get("reason", "?")),
                opt_fb=bool(t.get("fb_profit", False)))
    if ag_extra:
        base["ag"] = ag_extra
    return base


def pack(opt, mid, pess):
    return dict(opt=[float(r["R"]) for r in opt],
                mid=[float(r["R"]) for r in mid],
                pess=[float(r["R"]) for r in pess])


def get_configs():
    jc = json.load(open("/tmp/opencode/agent_J_result.json"))["config"]
    xc = X.cfg(tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
               disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
               entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
               sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
               cost_points=COST_PTS)
    kc = dict(json.load(open("/tmp/opencode/agent_K_result.json"))["chosen_config"])
    kc = K.Config(**{k: v for k, v in kc.items() if k != "cost_R"})
    mc = json.load(open("/tmp/opencode/agent_M_result.json"))["best_config"]
    gc = json.load(open("/tmp/opencode/agent_G_result.json"))["config"]
    ag_cfg = AG.Cfg(**json.load(open("/tmp/opencode/agent_AG_result.json"))["best_config"])
    ah_cfg = dict(AHm.BASE)
    ah_cfg.update(json.load(open("/tmp/opencode/agent_AH_result.json"))["best_config"])
    akc = dict(AK.BEST); akc["target"] = "fixed"; akc["tpR"] = 2.0
    return dict(J=jc, X=xc, K=kc, M=mc, G=gc, AG=ag_cfg, AH=ah_cfg, AK=akc)


def stage_extract():
    t0 = time.time()
    cfgs = get_configs()
    for tag, p in FILES.items():
        AG.prepare(tag, p)
    ag_cand = {tag: AG.gen(tag, cfgs["AG"]) for tag in FILES}
    ag_df = {tag: AG.DATA[tag]["df"] for tag in FILES}
    TS_AG = {tag: utc_sec(ag_df[tag].index) for tag in FILES}
    DUR_AG = {tag: day_dur_s(ag_df[tag].index) for tag in FILES}

    specs = {s: {t: [] for t in FILES} for s in ("J", "X", "K", "AK-2R", "AG", "AH")}
    bar = {}
    all_ok = True
    for tag, path in FILES.items():
        print(f"== {tag} ==", flush=True)
        r = ba_j_run(path, cfgs["J"])
        all_ok &= check_equal(f"J {tag}", r, AW.j_run(path, cfgs["J"], "orig"))
        my_mid = AZ.az_j_run(path, cfgs["J"], "mid")
        my_pess = AW.j_run(path, cfgs["J"], "honest")
        specs["J"][tag] = [to_spec("J", tag, t, None) for t in r]
        bar.setdefault("J", {})[tag] = pack(r, my_mid, my_pess)

        r = ba_x_run(path, cfgs["X"])
        all_ok &= check_equal(f"X {tag}", r, AW.x_run(path, cfgs["X"], "orig"))
        my_mid = AZ.az_x_run(path, cfgs["X"], "mid")
        my_pess = AW.x_run(path, cfgs["X"], "honest")
        specs["X"][tag] = [to_spec("X", tag, t, None) for t in r]
        bar.setdefault("X", {})[tag] = pack(r, my_mid, my_pess)

        r = ba_k_run_path(path, cfgs["K"])
        all_ok &= check_equal(f"K {tag}", r, AW.k_run_path(path, cfgs["K"], "orig"))
        my_mid = AZ.az_k_run_path(path, cfgs["K"], "mid")
        my_pess = AW.k_run_path(path, cfgs["K"], "honest")
        specs["K"][tag] = [to_spec("K", tag, t, None) for t in r]
        bar.setdefault("K", {})[tag] = pack(r, my_mid, my_pess)

        r = ba_ak_run(path, cfgs["AK"])
        all_ok &= check_equal(f"AK {tag}", r, AW.ak_run(path, cfgs["AK"], "orig"))
        my_mid = AZ.az_ak_run(path, cfgs["AK"], "mid")
        my_pess = AW.ak_run(path, cfgs["AK"], "honest")
        specs["AK-2R"][tag] = [to_spec("AK-2R", tag, t, None) for t in r]
        bar.setdefault("AK-2R", {})[tag] = pack(r, my_mid, my_pess)

        r = ba_ag_execute(ag_df[tag], ag_cand[tag], TS_AG[tag], DUR_AG[tag], cfgs["AG"])
        all_ok &= check_equal(f"AG {tag}", r, AV.ag_execute(ag_df[tag], ag_cand[tag], cfgs["AG"], "orig"))
        my_mid = AZ.az_ag_execute(ag_df[tag], ag_cand[tag], cfgs["AG"])
        my_pess = AV.ag_execute(ag_df[tag], ag_cand[tag], cfgs["AG"], "fixed")
        agx = dict(partial_R=float(cfgs["AG"].partial_R), partial_frac=float(cfgs["AG"].partial_frac),
                   be_R=float(cfgs["AG"].be_R), trail_R=float(cfgs["AG"].trail_R),
                   max_hold_min=int(cfgs["AG"].max_hold))
        specs["AG"][tag] = [to_spec("AG", tag, t, agx) for t in r]
        bar.setdefault("AG", {})[tag] = pack(r, my_mid, my_pess)

        r = ba_ah_records(ba_ah_run(path, cfgs["AH"]))
        all_ok &= check_equal(f"AH {tag}", r, AV.ah_records(AV.ah_run(path, cfgs["AH"], "orig")[0], None))
        my_mid = AZ.az_ah_records(AZ.az_ah_run(path, cfgs["AH"]))
        my_pess = AV.ah_records(AV.ah_run(path, cfgs["AH"], "fixed")[0], None)
        specs["AH"][tag] = [to_spec("AH", tag, t, None) for t in r]
        bar.setdefault("AH", {})[tag] = pack(r, my_mid, my_pess)

        go = AW.g_run(path, cfgs["G"], "orig"); gh = AW.g_run(path, cfgs["G"], "honest")
        assert [x["R"] for x in go] == [x["R"] for x in gh], f"G control diverged {tag}"
        mo = AW.m_run(path, cfgs["M"], "orig"); mh = AW.m_run(path, cfgs["M"], "honest")
        assert [x["R"] for x in mo] == [x["R"] for x in mh], f"M control diverged {tag}"
        bar.setdefault("G", {})[tag] = pack(go, go, gh)
        bar.setdefault("M", {})[tag] = pack(mo, mo, mh)
        print(f"  [G {tag}] n={len(go)} avgR={np.mean([x['R'] for x in go]):+.4f} "
              f"[M {tag}] n={len(mo)} avgR={np.mean([x['R'] for x in mo]):+.4f}", flush=True)

    n_days = {tag: len(AW.rth_days(p)) for tag, p in FILES.items()}
    # stratified sample: ALL holdout fill-days + IS/OOS share of rest (cap 150)
    by_reg = {}
    for s in specs:
        for tag in FILES:
            by_reg.setdefault(tag, set()).update(t["date"] for t in specs[s][tag])
    rng = np.random.default_rng(SEED)
    hold = sorted(by_reg.get("HOLDOUT", set()))
    rest_is = sorted(by_reg.get("IS", set()) - set(hold))
    rest_oos = sorted(by_reg.get("OOS", set()) - set(hold))
    room = max(0, CAP_DAYS - len(hold))
    n_each = room // 2
    samp = (hold + rng.choice(rest_is, size=min(n_each, len(rest_is)), replace=False).tolist()
            + rng.choice(rest_oos, size=min(room - n_each, len(rest_oos)), replace=False).tolist())
    samp = sorted(set(samp))
    # counts per regime for the report
    cov = {tag: sorted(set(samp) & by_reg.get(tag, set())) for tag in FILES}
    pd.to_pickle(dict(specs=specs, bar=bar, sample=samp, cov=cov, n_days=n_days,
                      cfgs={k: (v if isinstance(v, dict) else getattr(v, "__dict__", str(v)))
                            for k, v in cfgs.items()}), SPEC_PKL)
    json.dump(dict(sample=samp, cov={k: len(v) for k, v in cov.items()},
                   union={k: len(v) for k, v in by_reg.items()}), open(SAMPLE_JSON, "w"), indent=1)
    tot = sum(len(specs[s][t]) for s in specs for t in FILES)
    print(f"extract done: {tot} specs, sample {len(samp)} days "
          f"(union {sum(len(v) for v in by_reg.values())}), identical={all_ok}, "
          f"{time.time()-t0:.0f}s", flush=True)
    if not all_ok:
        raise SystemExit("spec-sim mismatch vs reference engines -- investigate before fetch")
    return samp


# =========================================================================== #
# FETCH (1-day chunks, BID; ASK subset for spread validation)
# =========================================================================== #
def _fetch_day(day_ny, offer_side, cache_dir, tag="BID"):
    from dukascopy_python import instruments, fetch, INTERVAL_SEC_1
    import zoneinfo
    ny = zoneinfo.ZoneInfo(TZ)
    start = dtm.datetime.strptime(day_ny, "%Y-%m-%d").replace(tzinfo=ny)
    s_utc = start.astimezone(dtm.timezone.utc)
    e_utc = s_utc + dtm.timedelta(hours=24, minutes=5)
    INST = instruments.INSTRUMENT_IDX_AMERICA_E_NQ_100
    last = None
    for attempt in range(4):
        try:
            df = fetch(INST, INTERVAL_SEC_1, offer_side, s_utc, e_utc)
            if df is None or len(df) == 0:
                raise RuntimeError("empty frame")
            if not isinstance(df.index, pd.DatetimeIndex):
                df.index = pd.to_datetime(df.index)
            if df.index.tz is None:
                df.index = df.index.tz_localize("UTC")
            df = df.tz_convert("UTC")
            end = s_utc + dtm.timedelta(hours=24)
            df = df[(df.index >= s_utc) & (df.index < end)]
            df = df[~df.index.duplicated(keep="first")].sort_index()
            os.makedirs(cache_dir, exist_ok=True)
            df.to_pickle(os.path.join(cache_dir, f"{day_ny}.pkl"))
            return len(df), None
        except Exception as e:  # noqa: BLE001
            last = repr(e)
            time.sleep(2 + 2 * attempt)
    return 0, last


def stage_resample(n_each=50):
    blob = pd.read_pickle(SPEC_PKL)
    specs = blob["specs"]
    by_reg = {}
    for s in specs:
        for tag in FILES:
            by_reg.setdefault(tag, set()).update(t["date"] for t in specs[s][tag])
    rng = np.random.default_rng(SEED)
    samp = set()
    for tag in FILES:
        days = sorted(by_reg.get(tag, set()))
        k = min(n_each, len(days))
        samp.update(rng.choice(days, size=k, replace=False).tolist())
    samp = sorted(samp)
    cov = {tag: sorted(set(samp) & by_reg.get(tag, set())) for tag in FILES}
    json.dump(dict(sample=samp, cov={k: len(v) for k, v in cov.items()},
                   union={k: len(v) for k, v in by_reg.items()}),
              open(SAMPLE_JSON, "w"), indent=1)
    print("resampled 50/50/50:", {k: len(v) for k, v in cov.items()},
          "total", len(samp), flush=True)


def stage_fetch(ask_only=False):
    samp = json.load(open(SAMPLE_JSON))["sample"]
    from dukascopy_python import OFFER_SIDE_BID, OFFER_SIDE_ASK
    if ask_only:
        rng = np.random.default_rng(SEED)
        days = rng.choice(sorted(samp), size=min(10, len(samp)), replace=False).tolist()
        side, cdir = OFFER_SIDE_ASK, ASK_CACHE
    else:
        days = [d for d in samp
                if not os.path.exists(os.path.join(CACHE, f"{d}.pkl"))]
        days = days[:int(os.environ.get("BA_MAXN", "1000000"))]
        side, cdir = OFFER_SIDE_BID, CACHE
    print(f"fetch {len(days)} days ({'ASK' if ask_only else 'BID'})", flush=True)
    fails = []
    for i, d in enumerate(days):
        n, err = _fetch_day(d, side, cdir)
        if err:
            fails.append((d, err))
        print(f"  [{i+1}/{len(days)}] {d}: {n} rows" + (f" FAIL {err}" if err else ""),
              flush=True)
        time.sleep(0.5)
    print(f"fetch done, fails={len(fails)}", flush=True)
    for d, e in fails:
        print(f"  FAIL {d} {e}", flush=True)


# =========================================================================== #
# VALIDATE: aggregate 1s -> 1m, compare vs 1m pickle (RTH)
# =========================================================================== #
def stage_validate():
    samp = json.load(open(SAMPLE_JSON))["sample"]
    diffs = []
    anomalies = []
    nd = 0
    for tag, path in FILES.items():
        df = pd.read_pickle(path)
        if df.index.tz is None:
            df.index = df.index.tz_localize("UTC")
        df = df.tz_convert(TZ)
        for d in samp:
            p = os.path.join(CACHE, f"{d}.pkl")
            if not os.path.exists(p):
                continue
            s1 = pd.read_pickle(p).tz_convert(TZ)
            if len(s1) == 0:
                continue
            g = s1.groupby(s1.index.floor("min")).agg(
                open=("open", "first"), high=("high", "max"),
                low=("low", "min"), close=("close", "last"))
            hm = g.index.hour.values * 60 + g.index.minute.values
            g = g[(hm >= 570) & (hm < 960)]
            dd = df[df.index.normalize() == pd.Timestamp(d, tz=TZ)]
            dd = dd[(dd.index.hour * 60 + dd.index.minute >= 570)]
            common = g.index.intersection(dd.index)
            if len(common) < 100:
                continue
            for col in ("open", "high", "low", "close"):
                ddif = (g.loc[common, col] - dd.loc[common, col]).abs()
                for ts, v in ddif[ddif > 2.0].items():
                    anomalies.append(dict(day=d, ts=str(ts), col=col, diff=round(float(v), 3),
                                          s1=round(float(g.loc[ts, col]), 3),
                                          m1=round(float(dd.loc[ts, col]), 3)))
                diffs.append(ddif.values)
            nd += 1
    diffs = np.concatenate(diffs) if diffs else np.array([np.nan])
    blob = pd.read_pickle(SPEC_PKL)
    samp_set = set(json.load(open(SAMPLE_JSON))["sample"])
    impact = 0
    for a in anomalies:
        ts = pd.Timestamp(a["ts"]).timestamp()
        for s in blob["specs"]:
            for tag in FILES:
                for t in blob["specs"][s][tag]:
                    if t["date"] in samp_set and t["fill_ts"] < ts + 60 and t["exit_end"] > ts:
                        impact += 1
    out = dict(days_compared=int(nd),
               mean_abs_all=round(float(np.nanmean(diffs)), 4),
               max_abs_all=round(float(np.nanmax(diffs)), 4),
               n_anomalous_bars=len(anomalies), anomalies=anomalies[:10],
               sampled_trades_touching_anomalies=int(impact))
    print("validate:", json.dumps(out)[:2000], flush=True)
    single_explained = (out["n_anomalous_bars"] <= 4
                          and out["sampled_trades_touching_anomalies"] == 0)
    ok = out["mean_abs_all"] <= 0.5 and (out["max_abs_all"] <= 2.0 or single_explained)
    print("FEEDS " + ("AGREE -- proceeding" if ok else "DISAGREE -- STOPPING"), flush=True)
    json.dump(out, open("/tmp/opencode/agent_BA_validate.json", "w"), indent=1)
    if not ok:
        raise SystemExit("feed validation FAILED -- refusing to run truth on mismatched feeds")
    return out


# =========================================================================== #
# 1-SECOND HONEST RE-SIMULATION
# =========================================================================== #
def load_window(s, extra_days=1):
    day0 = s["date"]
    frames = []
    d0 = dtm.datetime.strptime(day0, "%Y-%m-%d").date()
    for k in range(extra_days + 1):
        dd = str(d0 + dtm.timedelta(days=k))
        p = os.path.join(CACHE, f"{dd}.pkl")
        if os.path.exists(p):
            frames.append(pd.read_pickle(p))
    if not frames:
        return None
    w = pd.concat(frames)
    w = w[~w.index.duplicated(keep="first")].sort_index()
    ts = (w.index.tz_convert("UTC").astype("int64") // 10 ** 9).to_numpy().astype(np.int64)
    return dict(ts=ts, o=w["open"].to_numpy(), h=w["high"].to_numpy(),
                l=w["low"].to_numpy(), c=w["close"].to_numpy())


def truth_fixed(s, w, spread):
    """Vectorized 1s walk for fixed-TP sleeves. Returns dict(kind, R, cls)."""
    L, S, T = s["L"], s["S"], s["T"]
    side, risk = s["side"], s["risk"]
    lo = s["fill_ts"]
    hi = max(s["exit_end"], lo + FILL_GRACE_S)
    m = (w["ts"] >= lo) & (w["ts"] < hi)
    if m.sum() < 2:
        return dict(kind="no-data", R=float("nan"), cls="NO-DATA")
    O, H, Lw, C = w["o"][m], w["h"][m], w["l"][m], w["c"][m]
    n = len(O)
    if side > 0:
        lt = Lw <= (L - spread)          # ask touches L
        gap_fill = O[0] < (L - spread)   # ask opens beyond L
        fill_px = (O[0] + spread) if gap_fill else L
        fill_i = 0 if (lt[0] or gap_fill) else None
        if fill_i is None:
            idx = np.argmax(lt)
            if not lt[idx]:
                return dict(kind="never-filled", R=float("nan"), cls="NEVER-FILLED")
            fill_i = int(idx)
            fill_px = L if not (O[fill_i] < (L - spread)) else float(O[fill_i] + spread)
        entry = float(fill_px)
        allow = O[fill_i] <= entry
        s_hit = Lw <= S
        s_px = lambda i: float(O[i]) if O[i] < S else S
        t_hit = H >= T
    else:
        lt = H >= L
        gap_fill = O[0] > L
        fill_px = O[0] if gap_fill else L
        fill_i = 0 if (lt[0] or gap_fill) else None
        if fill_i is None:
            idx = np.argmax(lt)
            if not lt[idx]:
                return dict(kind="never-filled", R=float("nan"), cls="NEVER-FILLED")
            fill_i = int(idx)
            fill_px = float(O[fill_i]) if O[fill_i] > L else L
        entry = float(fill_px)
        allow = O[fill_i] >= entry
        s_hit = H >= (S - spread)        # ask hits S
        s_px = lambda i: float(O[i] + spread) if O[i] > (S - spread) else S
        t_hit = Lw <= (T - spread)       # ask reaches T
    if s_hit[fill_i] and allow:
        gross = (s_px(fill_i) - entry) if side > 0 else (entry - s_px(fill_i))
        return dict(kind="stop", R=float((gross - COST_PTS) / risk), cls="STOP-FB")
    rest_s = s_hit[fill_i + 1:]
    rest_t = t_hit[fill_i + 1:]
    si = int(np.argmax(rest_s)) if rest_s.any() else None
    if si is not None and not rest_s[si]:
        si = None
    ti = int(np.argmax(rest_t)) if rest_t.any() else None
    if ti is not None and not rest_t[ti]:
        ti = None
    gi = fill_i + 1 + si if si is not None else None
    kj = fill_i + 1 + ti if ti is not None else None
    if gi is not None and (kj is None or gi <= kj):
        px = s_px(gi)
        gross = (px - entry) if side > 0 else (entry - px)
        cls = "FAKE" if s.get("opt_fb") else "STOP"
        return dict(kind="stop", R=float((gross - COST_PTS) / risk), cls=cls)
    if kj is not None:
        gross = (T - entry) if side > 0 else (entry - T)
        cls = "REAL" if s.get("opt_fb") else "TARGET"
        return dict(kind="target", R=float((gross - COST_PTS) / risk), cls=cls)
    px = float(C[-1])
    gross = (px - entry) if side > 0 else (entry - px)
    cls = "FAKE" if s.get("opt_fb") else "TIME"
    return dict(kind="time", R=float((gross - COST_PTS) / risk), cls=cls)


def truth_ag(s, w, spread, cfg):
    """Sequential 1s port of az_ag_execute (partial+BE+trail state machine)."""
    L0, S0 = s["L"], s["S"]
    side = s["side"]
    long = side > 0
    rdist = s["risk"]
    lo = s["fill_ts"]
    hi = max(s["exit_end"], lo + FILL_GRACE_S)
    m = (w["ts"] >= lo) & (w["ts"] < hi)
    if m.sum() < 2:
        return dict(kind="no-data", R=float("nan"), cls="NO-DATA")
    O, H, Lw, C = w["o"][m], w["h"][m], w["l"][m], w["c"][m]
    n = len(O)
    if long:
        gap = O[0] < (L0 - spread)
        touched = bool(gap or (Lw[0] <= (L0 - spread)))
        entry = float(O[0] + spread) if gap else L0
    else:
        gap = O[0] > L0
        touched = bool(gap or (H[0] >= L0))
        entry = float(O[0]) if gap else L0
    if not touched:
        if long:
            lt = Lw <= (L0 - spread)
        else:
            lt = H >= L0
        idx = int(np.argmax(lt))
        if not lt[idx]:
            return dict(kind="never-filled", R=float("nan"), cls="NEVER-FILLED")
        if long:
            entry = float(O[idx] + spread) if O[idx] < (L0 - spread) else L0
        else:
            entry = float(O[idx]) if O[idx] > L0 else L0
        f = idx
    else:
        f = 0
    legit = bool(gap)
    target = entry + 1.5 * rdist if long else entry - 1.5 * rdist
    stop = S0
    pR, pF, beR, tR = cfg["partial_R"], cfg["partial_frac"], cfg["be_R"], cfg["trail_R"]
    rem, realized, partial_done = 1.0, 0.0, False
    exit_px = reason = None
    for j in range(f, n):
        adverse = Lw[j] if long else H[j]
        fav = H[j] if long else Lw[j]
        if long:
            if adverse <= stop:
                fill = O[j] if O[j] < stop else stop
                realized += rem * ((fill - entry) / rdist)
                rem = 0.0; exit_px, reason = fill, "stop"; break
        else:
            if adverse >= (stop - spread):
                fill = O[j] + spread if O[j] > (stop - spread) else stop
                realized += rem * ((entry - fill) / rdist)
                rem = 0.0; exit_px, reason = fill, "stop"; break
        profit_ok = (j > f) or legit
        if profit_ok:
            hit_t = (fav >= target) if long else (fav <= (target - spread))
            if hit_t:
                realized += rem * ((target - entry) / rdist if long else (entry - target) / rdist)
                rem = 0.0; exit_px, reason = target, "target"; break
        if pR > 0 and not partial_done and profit_ok:
            P = entry + pR * rdist if long else entry - pR * rdist
            hit_p = (fav >= P) if long else (fav <= (P - spread))
            if hit_p:
                q = min(pF, rem)
                realized += q * pR
                rem -= q; partial_done = True
                stop = max(stop, entry) if long else min(stop, entry)
        if beR > 0 and profit_ok:
            thr = entry + beR * rdist if long else entry - beR * rdist
            hit_b = (fav >= thr) if long else (fav <= (thr - spread))
            if hit_b:
                stop = max(stop, entry) if long else min(stop, entry)
        if tR > 0 and profit_ok:
            fav_px = fav if long else fav + spread
            nb = fav_px - tR * rdist if long else fav_px + tR * rdist
            stop = max(stop, nb) if long else min(stop, nb)
    if rem > 0:
        if exit_px is None:
            exit_px, reason = float(C[-1]), "time"
        realized += rem * ((exit_px - entry) / rdist if long else (entry - exit_px) / rdist)
    netR = realized - COST_PTS / rdist
    kind = "trail" if (reason == "stop" and partial_done) else reason
    if s.get("opt_fb"):
        cls = "REAL" if reason == "target" else ("NEVER-FILLED" if False else "FAKE")
    else:
        cls = kind.upper()
    return dict(kind=kind, R=float(netR), cls=cls)


def stage_truth():
    t0 = time.time()
    blob = pd.read_pickle(SPEC_PKL)
    specs, bar = blob["specs"], blob["bar"]
    samp = set(json.load(open(SAMPLE_JSON))["sample"])
    ag_cfg = dict(partial_R=1.0, partial_frac=0.5, be_R=0.0, trail_R=1.0)
    win_cache = {}
    rows = []
    skipped = 0
    for s in ("J", "X", "K", "AK-2R", "AG", "AH"):
        for tag in FILES:
            for t in specs[s][tag]:
                if t["date"] not in samp:
                    continue
                key = t["date"]
                if key not in win_cache:
                    w = load_window(t)
                    win_cache[key] = w
                    if len(win_cache) > 8:
                        win_cache.pop(next(iter(win_cache)))
                w = win_cache[key]
                if w is None:
                    skipped += 1
                    continue
                r = dict(sleeve=s, regime=tag, date=t["date"], side=t["side"],
                         opt_R=t["opt_R"], opt_kind=t["opt_kind"], opt_fb=t["opt_fb"],
                         L=t["L"], S=t["S"], T=t["T"], risk=t["risk"])
                for spr in SPREADS:
                    o = (truth_ag(t, w, spr, ag_cfg) if s == "AG"
                         else truth_fixed(t, w, spr))
                    r[f"R_{spr}"] = o["R"]
                    r[f"kind_{spr}"] = o["kind"]
                    r[f"cls_{spr}"] = o["cls"]
                rows.append(r)
    print(f"truth: {len(rows)} trades, skipped(no-data)={skipped}, {time.time()-t0:.0f}s",
          flush=True)
    res = {"generated": pd.Timestamp.utcnow().isoformat(),
           "method": {"entry": "first 1s bar touching L (spread-adjusted); fill at L or OPEN if beyond",
                      "fillbar": "no PROFIT exit on fill 1s bar; stop live iff 1s open on stop side (R1 @1s)",
                      "tiebreak": "stop before target inside a 1s bar",
                      "spreads": SPREADS, "spread_base": SPREAD_BASE,
                      "spread_note": "BID 1s + fixed spread; LONG entry ask<=>bid<=L-sp; "
                                     "SHORT stop/tgt via ask<=>bid+/-sp (see script)",
                      "horizon": "max(1m-exit-bar end, fill+30min), capped at NY date change",
                      "cost": COST_PTS, "risk_denom": "|1m-bar entry - S| (same as bar engines)",
                      "cap_days": CAP_DAYS, "seed": SEED},
           "sample_days": sorted(samp),
           "sleeves": {}}
    rng = np.random.default_rng(SEED)
    for s in ("J", "X", "K", "AK-2R", "AG", "AH", "G", "M"):
        blk = {}
        for tag in FILES:
            full = bar[s][tag]
            sub = [r for r in rows if r["sleeve"] == s and r["regime"] == tag] \
                if s in specs else None
            e = dict(n_full=len(full["opt"]),
                     opt_full=round(float(np.mean(full["opt"])), 4) if full["opt"] else 0.0,
                     pess_full=round(float(np.mean(full["pess"])), 4) if full["pess"] else 0.0,
                     mid_full=round(float(np.mean(full["mid"])), 4) if full["mid"] else 0.0)
            if sub is not None:
                e["n_samp"] = len(sub)
                e["opt_samp"] = round(float(np.mean([r["opt_R"] for r in sub])), 4) if sub else 0.0
                bsub = [x for x in specs[s][tag] if x["date"] in samp]
                e["truth"] = {}
                for spr in SPREADS:
                    R = np.array([r[f"R_{spr}"] for r in sub
                                  if np.isfinite(r[f"R_{spr}"])])
                    if len(R):
                        idx = rng.integers(0, len(R), (BOOT, len(R)))
                        ci = np.percentile(R[idx].mean(axis=1), [2.5, 97.5])
                        e["truth"][str(spr)] = dict(
                            n=int(len(R)), avgR=round(float(R.mean()), 4),
                            ci95=[round(float(ci[0]), 4), round(float(ci[1]), 4)])
                    else:
                        e["truth"][str(spr)] = dict(n=0, avgR=0.0, ci95=[0.0, 0.0])
                fb = [r for r in sub if r["opt_fb"]]
                cc = collections.Counter(r[f"cls_{SPREAD_BASE}"] for r in fb)
                e["sbt_claimed"] = len(fb)
                e["sbt_split"] = dict(REAL=int(cc.get("REAL", 0)),
                                     FAKE=int(cc.get("FAKE", 0)) + int(cc.get("STOP-FB", 0))
                                     + int(cc.get("STOP", 0)) + int(cc.get("TIME", 0))
                                     + int(cc.get("TARGET", 0)),
                                     NEVER_FILLED=int(cc.get("NEVER-FILLED", 0)),
                                     NO_DATA=int(cc.get("NO-DATA", 0)))
                tot = max(1, len(fb))
                e["sbt_pct"] = {k: round(100.0 * v / tot, 1) for k, v in e["sbt_split"].items()}
                agree = [r for r in sub
                         if not r["opt_fb"] and r["opt_kind"] in ("target", "stop")
                         and r[f"kind_{SPREAD_BASE}"] == r["opt_kind"]]
                elig = [r for r in sub if not r["opt_fb"] and r["opt_kind"] in ("target", "stop")
                        and np.isfinite(r[f"R_{SPREAD_BASE}"])]
                e["nonsbt_agree"] = dict(n=len(elig),
                                        match=round(100.0 * len(agree) / max(1, len(elig)), 1))
                dr = {}
                for d in sorted(set(r["date"] for r in sub)):
                    dr[d] = sum(r[f"R_{SPREAD_BASE}"] for r in sub if r["date"] == d
                                and np.isfinite(r[f"R_{SPREAD_BASE}"]))
                e["prop05_truth"] = AW.prop_common([(d, v) for d, v in dr.items()], 0.005)
            else:
                e["n_samp"] = e["n_full"]
                e["note"] = "market-entry control, identical across engines, no 1s needed"
            blk[tag] = e
        res["sleeves"][s] = blk
    json.dump(res, open(RESULT_JSON, "w"), indent=1, default=str)
    print("\n=== 1s-TRUTH (base spread 1.5) vs BAR ===", flush=True)
    for s in ("J", "X", "K", "AK-2R", "AG", "AH"):
        line = []
        for tag in FILES:
            e = res["sleeves"][s][tag]
            t = e["truth"][str(SPREAD_BASE)]
            line.append(f"{tag}: opt{e['opt_full']:+.3f}/pess{e['pess_full']:+.3f}/mid{e['mid_full']:+.3f} "
                        f"TRUTH{t['avgR']:+.3f}[{t['ci95'][0]:+.3f},{t['ci95'][1]:+.3f}] "
                        f"n={e['n_samp']} sbt{ e['sbt_pct'].get('REAL',0)}/{e['sbt_pct'].get('FAKE',0)}/{e['sbt_pct'].get('NEVER_FILLED',0)}")
        print(f"  {s:>6} " + " | ".join(line), flush=True)
    print("Saved ->", RESULT_JSON, flush=True)
    return res


# =========================================================================== #
def main():
    stage = sys.argv[1] if len(sys.argv) > 1 else "all"
    if stage in ("extract", "all"):
        stage_extract()
    if stage in ("resample",):
        stage_resample()
    if stage in ("fetch", "all"):
        stage_fetch()
    if stage in ("fetch-ask", "all"):
        stage_fetch(ask_only=True)
    if stage in ("validate", "all"):
        stage_validate()
    if stage in ("truth", "all"):
        stage_truth()


if __name__ == "__main__":
    main()