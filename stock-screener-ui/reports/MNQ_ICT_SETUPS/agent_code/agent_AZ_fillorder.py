#!/usr/bin/env python
"""
Agent AZ -- FILL-ORDER-AWARE re-score of limit-entry sleeves.

Three engines per sleeve x (IS / OOS / HOLDOUT):
  OPT  (optimistic/original): always credit same-bar target; stop at stop level.
  MID  (fill-order-aware): entry filled at OPEN if bar opened at/through L on the
       favourable side else at L; same-bar target credited ONLY IF provably
       reachable AFTER the fill (LONG: open<=L and high>=T; SHORT mirror);
       otherwise deferred to e+1. Stop checked before target; gap-through stop
       fills at OPEN. A stop on the fill bar is ALWAYS order-legit: filled-at-open
       => whole bar is after fill; dip-fill (long O>L) => stop S<L<O requires
       crossing L first, so any stop touch is post-fill.
  PESS (pessimistic/AW): forbid ALL same-bar targets (AW honest engine).

Sleeves: J, X, K, AK-2R, AG, AH (limit entries) + G, M (market-entry controls,
identical in all three engines).

Output: /tmp/opencode/agent_AZ_result.json
Run   : /home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python agent_AZ_fillorder.py
"""
import collections
import json
import sys
import time
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")
sys.path.insert(0, "/tmp/opencode")

import agent_AW_honest_rescore as AW  # noqa: E402 (opt/pess engines + J/X/K/M/G/AK fns)
import agent_AV_trail_audit as AV     # noqa: E402 (AG/AH opt/pess engines)
import agent_AG_ifvg_plus as AG       # noqa: E402
import agent_AH_fvg_plus as AHm       # noqa: E402
import agent_X_orderblock as X        # noqa: E402
import agent_K_ifvg as K              # noqa: E402
import agent_AK_ce_family as AK       # noqa: E402

FILES = AW.FILES
COST_PTS = 1.0


def _hfill(side, op, stop):
    return min(op, stop) if side > 0 else max(op, stop)


def legit_open(side, op, lim):
    """True if the fill bar opened at/through L on the favourable side, i.e. the
    fill happened at the open and any same-bar target touch is provably post-fill."""
    return (op <= lim) if side > 0 else (op >= lim)


# --------------------------------------------------------------------------- #
# MID engines (fill-order-aware). Structure mirrors AW/AV; only the fill-bar
# branch differs: stop always checked (honest fill); target only if legit_open.
# --------------------------------------------------------------------------- #
def az_j_sim_day(g, atr, ema, o, h, l, c, cfg, mode):
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]; entry_lvl = cfg["entry_lvl"]
    min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]; context = cfg["context"]; ctx_src = cfg["ctx_src"]
    sl_basis = cfg["sl_basis"]; swing_look = cfg["swing_look"]
    max_wait = cfg["max_wait"]; min_touch = cfg["min_touch"]
    min_bars_left = cfg.get("min_bars_left", 1)
    honest = mode != "opt"

    O, H, L, C = o[g], h[g], l[g], c[g]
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
            if honest and k == pos["born"]:
                allow_stop = (O[k] <= ent) if long else (O[k] >= ent)
                if allow_stop and ((L[k] <= stop) if long else (H[k] >= stop)):
                    px = _hfill(1 if long else -1, O[k], stop); why = "stop"
            else:
                if (L[k] <= stop) if long else (H[k] >= stop):
                    px = (_hfill(1 if long else -1, O[k], stop) if honest else stop)
                    why = "stop"
                elif (H[k] >= tp) if long else (L[k] <= tp):
                    px = tp; why = "target"
            if px is not None:
                gross = (px - ent) if long else (ent - px)
                trades.append(dict(date=None, R=(gross - cost) / pos["risk"], kind=why,
                                   side=1 if long else -1, risk=pos["risk"], entry=ent,
                                   exit=px, stop=stop, open=O[k], bar=k, entry_bar=pos["born"],
                                   fb_profit=bool(k == pos["born"] and why == "target")))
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
            lim = od["entry"]; sl = od["sl"]
            if honest:
                if long:
                    entry = O[k] if O[k] < lim else lim
                    risk = entry - sl; tp = entry + tpR * risk
                else:
                    entry = O[k] if O[k] > lim else lim
                    risk = sl - entry; tp = entry - tpR * risk
            else:
                entry = lim
                risk = (entry - sl) if long else (sl - entry)
                tp = (entry + tpR * risk) if long else (entry - tpR * risk)
            if risk > 0:
                pos = dict(od); pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending = []
                px = why = None
                if mode == "mid":
                    if (L[k] <= sl) if long else (H[k] >= sl):
                        px = _hfill(1 if long else -1, O[k], sl); why = "stop"
                    elif legit_open(1 if long else -1, O[k], lim) and \
                            ((H[k] >= tp) if long else (L[k] <= tp)):
                        px = tp; why = "target"
                elif honest:
                    allow_stop = (O[k] <= entry) if long else (O[k] >= entry)
                    if allow_stop and ((L[k] <= sl) if long else (H[k] >= sl)):
                        px = _hfill(1 if long else -1, O[k], sl); why = "stop"
                else:
                    if (L[k] <= sl) if long else (H[k] >= sl):
                        px = sl; why = "stop"
                    elif (H[k] >= tp) if long else (L[k] <= tp):
                        px = tp; why = "target"
                if px is not None:
                    gross = (px - entry) if long else (entry - px)
                    trades.append(dict(date=None, R=(gross - cost) / risk, kind=why,
                                       side=1 if long else -1, risk=risk, entry=entry, exit=px,
                                       stop=sl, open=O[k], bar=k, entry_bar=k,
                                       fb_profit=bool(why == "target")))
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
                           entry_bar=pos["born"], fb_profit=False))
    return trades


def az_j_run(path, cfg, mode):
    import agent_J_fvg as J
    df = J.load(path)
    full = J.resample(df, cfg["tf"])
    o, h, l, c, atr, ema = J.build_features(full, cfg["ema_span"])
    days = J.session_table(full)
    posm = {ts: i for i, ts in enumerate(full.index)}
    out = []
    for date, grp in days.items():
        idxs = np.array([posm[ts] for ts in grp.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = az_j_sim_day(idxs, atr, ema, o, h, l, c, c2, mode)
        for t in tr:
            t["date"] = str(date)
        out.extend(tr)
    return out


def az_x_simulate(setups, F, cfg, days, mode):
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = X.SESS[cfg["sess"]]
    cost = cfg["cost_points"]; buf = cfg["sl_buf"]; buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]; max_hold = cfg["max_hold"]; min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]; req_disp = cfg["disp_min_atr"]
    sides = cfg["sides"]; tmode = cfg["target"]; tpR = cfg["tpR"]
    gated = cfg["sess"] != "all"; mgmt_end = X.SESS["rth"][1]; maxday = cfg["max_per_day"]
    honest = mode != "opt"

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
            if mode == "mid" and just:
                if (l[t] <= S) if s["side"] == 1 else (h[t] >= S):
                    outcome = "stop"
                    exit_px = _hfill(s["side"], o[t], S); exit_i = t
                elif legit_open(s["side"], o[t], Le) and \
                        ((h[t] >= tp) if s["side"] == 1 else (l[t] <= tp)):
                    outcome, exit_px, exit_i = "target", tp, t
            elif honest and just:
                allow_stop = (o[t] <= entry) if s["side"] == 1 else (o[t] >= entry)
                if allow_stop and ((l[t] <= S) if s["side"] == 1 else (h[t] >= S)):
                    outcome = "stop"
                    exit_px = _hfill(s["side"], o[t], S); exit_i = t
            else:
                if s["side"] == 1:
                    if l[t] <= S:
                        outcome = "stop"
                        exit_px = _hfill(1, o[t], S) if honest else S
                        exit_i = t
                    elif h[t] >= tp:
                        outcome, exit_px, exit_i = "target", tp, t
                else:
                    if h[t] >= S:
                        outcome = "stop"
                        exit_px = _hfill(-1, o[t], S) if honest else S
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
                           fb_profit=bool(exit_i == fill_i and outcome == "target")))
        busy = exit_i
        perday[d] = perday.get(d, 0) + 1
    return trades


def az_x_run(path, cfg, mode):
    F = X.features(path, cfg["tf"])
    days = X.day_list(path, cfg["tf"])
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"], break_mode=cfg["break_mode"],
             liq_look=cfg["liq_look"], disp_min_atr=cfg["disp_min_atr"])
    setups = X.detect(F, p)
    return az_x_simulate(setups, F, cfg, days, mode)


def az_k_run(df_1m, cand, cfg, mode):
    if cand.empty:
        return []
    o1 = df_1m["open"].values; h1 = df_1m["high"].values
    l1 = df_1m["low"].values; c1 = df_1m["close"].values
    idx = df_1m.index
    sday = np.array(K.session_day(idx))
    n1 = len(df_1m)
    honest = mode != "opt"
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
        sgn = 1 if long else -1
        lim = float(t["ent_px"]); stop = float(t["stop"])
        if honest:
            entry = (o1[ep] if o1[ep] < lim else lim) if long else (o1[ep] if o1[ep] > lim else lim)
        else:
            entry = lim
        rdist = (entry - stop) if long else (stop - entry)
        if rdist <= 0:
            continue
        target = entry + tpR * rdist if long else entry - tpR * rdist
        exit_px = None; exit_pos = None; reason = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if mode == "mid" and j == ep:
                if (l1[j] <= stop) if long else (h1[j] >= stop):
                    exit_px = _hfill(sgn, o1[j], stop)
                    exit_pos = j; reason = "stop"; break
                if legit_open(sgn, o1[j], lim) and \
                        ((h1[j] >= target) if long else (l1[j] <= target)):
                    exit_px = target; exit_pos = j; reason = "target"; break
            elif honest and j == ep:
                allow_stop = (o1[j] <= entry) if long else (o1[j] >= entry)
                if allow_stop and ((l1[j] <= stop) if long else (h1[j] >= stop)):
                    exit_px = _hfill(sgn, o1[j], stop)
                    exit_pos = j; reason = "stop"; break
            else:
                if (l1[j] <= stop) if long else (h1[j] >= stop):
                    exit_px = (_hfill(sgn, o1[j], stop) if honest else stop)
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
        trades.append(dict(date=str(d), side=sgn, R=float(R), kind=reason,
                           risk=float(rdist), entry=float(entry), exit=float(exit_px),
                           stop=float(stop), open=float(o1[exit_pos]), bar=int(exit_pos),
                           entry_bar=int(ep),
                           fb_profit=bool(exit_pos == ep and reason == "target")))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


def az_k_run_path(path, cfg, mode):
    df = K.load_1m(path)
    tf = K.resample_tf(df, cfg.tf)
    fvgs = {k: K.detect_fvgs(tf, k) for k in ("bull", "bear")}
    cand = K.generate(df, tf, cfg, fvgs)
    return az_k_run(df, cand, cfg, mode)


def az_ak_simulate(setups, F, cfg, mode):
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    hm, dayid, idx, N = F["hm"], F["dayid"], F["idx"], F["n"]
    vgate = F["vgate"]
    s0, s1 = AK.SESS[cfg["sess"]]; gated = cfg["sess"] != "all"
    cost = cfg["cost_points"]; tmode = cfg["target"]; tpR = cfg["tpR"]; min_rr = cfg["min_rr"]
    sides = cfg["sides"]; mdepth = cfg["entry_depth"]; max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]; maxday = cfg["max_per_day"]; rmin = cfg["min_risk_atr"]
    rmax = cfg["max_risk_atr"]; use_vol = cfg["vol_gate"]; stop_mode = cfg["stop_mode"]
    honest = mode != "opt"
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
            if mode == "mid" and just:
                if (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f):
                    exit_px = _hfill(s["side"], o[t], stop_f); exit_i = t; outcome = "stop"
                elif legit_open(s["side"], o[t], entry) and tmode in ("fixed", "pool") and \
                        ((h[t] >= tp) if s["side"] == 1 else (l[t] <= tp)):
                    outcome, exit_px, exit_i = "target", tp, t
            elif honest and just:
                allow_stop = (o[t] <= entry_f) if s["side"] == 1 else (o[t] >= entry_f)
                if allow_stop and ((l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f)):
                    exit_px = _hfill(s["side"], o[t], stop_f); exit_i = t; outcome = "stop"
            else:
                if (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f):
                    exit_px = _hfill(s["side"], o[t], stop_f) if honest else stop_f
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
                           fb_profit=bool(exit_i == fill_i and outcome == "target")))
        busy = exit_i
        perday[d0] = perday.get(d0, 0) + 1
    return trades


def az_ak_run(path, cfg, mode):
    c = dict(cfg); c["tf"] = "5m"
    AK.resolve_waits(c, c["tf"])
    F, setups = AK.get_setups(path, c["tf"], c)
    return az_ak_simulate(setups, F, c, mode)


def az_ag_execute(df, cand, cfg):
    """Fill-order-aware AG: fill at OPEN if opened at/through L; on the fill bar the
    stop is always live (honest fill) but target/partial/BE/trail moves are allowed
    only when legit_open (filled at the open)."""
    if cand.empty:
        return []
    o1, c1 = df["open"].values, df["close"].values
    h1, l1 = df["high"].values, df["low"].values
    sday = np.array(AG.K.session_day(df.index))
    n1 = len(df)
    tpR = getattr(cfg, "tp_R", 1.5)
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
        L0 = float(t["ent_px"]); S0 = float(t["stop"])
        entry = (o1[ep] if o1[ep] <= L0 else L0) if long else (o1[ep] if o1[ep] >= L0 else L0)
        rdist = (entry - S0) if long else (S0 - entry)
        if rdist <= 0:
            continue
        stop = S0
        target = entry + tpR * rdist if long else entry - tpR * rdist
        legit = legit_open(sgn, o1[ep], L0)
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
            profit_ok = (j > ep) or legit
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
            if cfg.be_R > 0 and profit_ok:
                thr = entry + cfg.be_R * rdist if long else entry - cfg.be_R * rdist
                if (fav >= thr) if long else (fav <= thr):
                    stop = max(stop, entry) if long else min(stop, entry)
            if cfg.trail_R > 0 and profit_ok:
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
                           exit=float(exit_px),
                           stop=float(stop_at_exit) if stop_at_exit is not None else S0,
                           open=float(o1[exit_pos]), bar=int(exit_pos), entry_bar=int(ep),
                           fb_profit=fb_profit))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


def az_ah_sim_day(g, o, h, l, c, atr, ema, q66, tod, cfg):
    """Fill-order-aware AH: copy of AV.ah_sim_day with the fill-bar target gated by
    legit_open instead of blocked entirely."""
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
    ATR, EMA, Q66, TOD = atr[g], ema[g], q66[g], tod[g]

    def ctx_up(k):
        if ctx_src == "ema":
            return C[k] > EMA[k]
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > EMA[k]) and (C[k] > day_open)

    def stop_fill(side, k, sl):
        if side == "long":
            return O[k] if O[k] < sl else sl
        return O[k] if O[k] > sl else sl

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
                               "_open": O[k], "entry_bar": pos["born"], "fb_profit": False})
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
                sgn = 1 if od["side"] == "long" else -1
                legit = legit_open(sgn, O[k], od["entry"])
                if od["side"] == "long":
                    if L[k] <= sl:
                        px, why = stop_fill("long", k, sl), "stop"
                    elif legit and H[k] >= tp:
                        px, why = tp, "target"
                else:
                    if H[k] >= sl:
                        px, why = stop_fill("short", k, sl), "stop"
                    elif legit and L[k] <= tp:
                        px, why = tp, "target"
                pos = dict(od)
                pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending = []
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost) / risk, "bar": k, "_open": O[k],
                                   "entry_bar": k, "fb_profit": (why == "target")})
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
                       "entry_bar": pos["born"], "fb_profit": False})
    return trades


def az_ah_run(path, cfg):
    df = AHm.load(path)
    full = AHm.resample(df, cfg["tf"])
    vol_win = max(30, int(round(cfg["vol_win_sessions"] * 390.0 / AHm.TF_MIN[cfg["tf"]])))
    o, h, l, c, atr, ema, q66, tod = AHm.build_features(full, cfg["ema_span"], vol_win, cfg.get("vol_q", 0.66))
    days = AHm.session_table(full)
    posmap = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    for date, g in days.items():
        idxs = np.array([posmap[ts] for ts in g.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = az_ah_sim_day(idxs, o, h, l, c, atr, ema, q66, tod, c2)
        for t in tr:
            t["date"] = str(date)
            t["side"] = 1 if t["side"] == "long" else -1
        all_tr.extend(tr)
    return all_tr


def az_ah_records(tr):
    out = []
    for t in tr:
        out.append(dict(date=t["date"], R=float(t["R"]),
                        kind=("stop" if t["reason"] == "stop" else
                              ("target" if t["reason"] == "target" else t["reason"])),
                        side=int(t["side"]), risk=float(t["risk"]),
                        entry=float(t["entry"]), exit=float(t["exit"]),
                        stop=float(t["sl"]), open=float(t["_open"]), bar=int(t["bar"]),
                        entry_bar=int(t.get("entry_bar", t["bar"])),
                        fb_profit=bool(t.get("fb_profit", False))))
    return out


# --------------------------------------------------------------------------- #
# reporting
# --------------------------------------------------------------------------- #
def summarize3(records, n_days):
    s = AW.summarize(records, n_days)
    s["prop"] = {f"{r*100:.2f}%": AW.prop_common([(x["date"], x["R"]) for x in records], r)
                 for r in (0.0025, 0.005)}
    return s


def legit_split(opt_records):
    """Classify optimistic same-bar targets into LEGIT vs AMBIGUOUS by open-vs-entry."""
    n = len(opt_records)
    fbp = [r for r in opt_records if r.get("fb_profit")]
    leg = [r for r in fbp if ((r["open"] <= r["entry"]) if r["side"] > 0 else (r["open"] >= r["entry"]))]
    amb = [r for r in fbp if r not in leg]
    return dict(
        n=n,
        same_bar_targets=len(fbp),
        same_bar_share_pct=round(100.0 * len(fbp) / n, 1) if n else 0.0,
        legit=len(leg),
        legit_share_all_pct=round(100.0 * len(leg) / n, 1) if n else 0.0,
        legit_share_of_sbt_pct=round(100.0 * len(leg) / len(fbp), 1) if fbp else 0.0,
        ambiguous=len(amb),
        ambiguous_share_all_pct=round(100.0 * len(amb) / n, 1) if n else 0.0,
        ambiguous_share_of_sbt_pct=round(100.0 * len(amb) / len(fbp), 1) if fbp else 0.0,
    )


def main():
    t0 = time.time()
    out = {"generated": pd.Timestamp.utcnow().isoformat(),
           "engines": {
               "optimistic": "original: always credit same-bar target; stop at stop level",
               "fill_order_aware": ("fill at OPEN if bar opened at/through L on the favourable "
                                    "side else at L; same-bar target credited ONLY if legit_open "
                                    "(long open<=L / short open>=L), else deferred to e+1; "
                                    "gap-through stop fills at OPEN; stop before target"),
               "pessimistic": "AW: forbid ALL same-bar targets; gap stops fill at OPEN"},
           "verdict_rule": {"survives": "mid avgR IS>0 AND OOS>0 AND HOLDOUT>=0",
                            "prop_viable_05": "mid-engine OOS pass@0.5% >= 60% AND dd_fail <= 35%"},
           "cost_points": COST_PTS, "sleeves": {}}

    days = {tag: AW.rth_days(p) for tag, p in FILES.items()}
    out["n_rth_days"] = {k: len(v) for k, v in days.items()}
    print("RTH days", out["n_rth_days"], flush=True)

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

    for tag, p in FILES.items():
        AG.prepare(tag, p)
    ag_cand = {tag: AG.gen(tag, ag_cfg) for tag in FILES}
    ag_df = {tag: AG.DATA[tag]["df"] for tag in FILES}

    def run_sleeve(name, fn_opt, fn_pess, fn_mid):
        blk = {}
        for tag in FILES:
            ro = fn_opt(tag)
            rp = fn_pess(tag)
            rm = fn_mid(tag)
            nd = len(days[tag])
            leg = legit_split(ro)
            blk[tag] = {"optimistic": summarize3(ro, nd),
                        "fill_order_aware": summarize3(rm, nd),
                        "pessimistic": summarize3(rp, nd),
                        "same_bar_split": leg}
            a, b, c_ = (blk[tag][e]["avgR"] for e in ("optimistic", "fill_order_aware", "pessimistic"))
            print(f"{name} {tag}: OPT {a:+.4f} | MID {b:+.4f} | PESS {c_:+.4f} "
                  f"sbt={leg['same_bar_share_pct']}% "
                  f"legit={leg['legit_share_of_sbt_pct']}%/amb={leg['ambiguous_share_of_sbt_pct']}%",
                  flush=True)
        return blk

    out["sleeves"]["J"] = {"spec": "15m FVG gap>=0.35ATR price>EMA50 LIMIT mid SL far-1 TP2R RTH",
                           "res": run_sleeve("J",
                                             lambda t: AW.j_run(FILES[t], jc, "orig"),
                                             lambda t: AW.j_run(FILES[t], jc, "honest"),
                                             lambda t: az_j_run(FILES[t], jc, "mid"))}
    out["sleeves"]["X"] = {"spec": "5m OB body>=0.2ATR LIMIT 50%CE SL extreme TP2R RTH",
                           "res": run_sleeve("X",
                                             lambda t: AW.x_run(FILES[t], xc, "orig"),
                                             lambda t: AW.x_run(FILES[t], xc, "honest"),
                                             lambda t: az_x_run(FILES[t], xc, "mid"))}
    out["sleeves"]["K"] = {"spec": "1m iFVG disp>=1.7ATR NY-AM LIMIT retest SL edge TP1.5R",
                           "res": run_sleeve("K",
                                             lambda t: AW.k_run_path(FILES[t], kc, "orig"),
                                             lambda t: AW.k_run_path(FILES[t], kc, "honest"),
                                             lambda t: az_k_run_path(FILES[t], kc, "mid"))}
    out["sleeves"]["AK-2R"] = {"spec": "5m sweep->leg LIMIT 0.79 SL origin FIXED 2R",
                               "res": run_sleeve("AK-2R",
                                                 lambda t: AW.ak_run(FILES[t], akc, "orig"),
                                                 lambda t: AW.ak_run(FILES[t], akc, "honest"),
                                                 lambda t: az_ak_run(FILES[t], akc, "mid"))}
    out["sleeves"]["AG"] = {"spec": "1m iFVG+partial50%@1R+trail1R 10:00-14:00",
                            "res": run_sleeve("AG",
                                              lambda t: AV.ag_execute(ag_df[t], ag_cand[t], ag_cfg, "orig"),
                                              lambda t: AV.ag_execute(ag_df[t], ag_cand[t], ag_cfg, "fixed"),
                                              lambda t: az_ag_execute(ag_df[t], ag_cand[t], ag_cfg))}
    out["sleeves"]["AH"] = {"spec": "3m FVG-cont vol-gate daily-brake TP2R",
                            "res": run_sleeve("AH",
                                              lambda t: AV.ah_records(AV.ah_run(FILES[t], ah_cfg, "orig")[0], None),
                                              lambda t: AV.ah_records(AV.ah_run(FILES[t], ah_cfg, "fixed")[0], None),
                                              lambda t: az_ah_records(az_ah_run(FILES[t], ah_cfg)))}
    gm = {}
    for tag in FILES:
        ro = AW.g_run(FILES[tag], gc, "orig")
        rp = AW.g_run(FILES[tag], gc, "honest")
        assert [x["R"] for x in ro] == [x["R"] for x in rp], f"G control diverged on {tag}"
        gm[tag] = ro
    out["sleeves"]["G"] = {"spec": "PDH/PDL sweep MARKET reclaim-close SL extreme TP3R (control)",
                           "res": {tag: {"optimistic": summarize3(gm[tag], len(days[tag])),
                                         "fill_order_aware": summarize3(gm[tag], len(days[tag])),
                                         "pessimistic": summarize3(gm[tag], len(days[tag])),
                                         "same_bar_split": legit_split(gm[tag])}
                                   for tag in FILES}}
    mm = {}
    for tag in FILES:
        ro = AW.m_run(FILES[tag], mc, "orig")
        rp = AW.m_run(FILES[tag], mc, "honest")
        assert [x["R"] for x in ro] == [x["R"] for x in rp], f"M control diverged on {tag}"
        mm[tag] = ro
    out["sleeves"]["M"] = {"spec": "15m FVG gap>=1.0ATR+EMA200 NEXT-BAR-OPEN SL far TP3R (control)",
                           "res": {tag: {"optimistic": summarize3(mm[tag], len(days[tag])),
                                         "fill_order_aware": summarize3(mm[tag], len(days[tag])),
                                         "pessimistic": summarize3(mm[tag], len(days[tag])),
                                         "same_bar_split": legit_split(mm[tag])}
                                   for tag in FILES}}
    for name in ("G", "M"):
        for tag in FILES:
            r = out["sleeves"][name]["res"][tag]
            print(f"{name} {tag}: OPT/MID/PESS {r['optimistic']['avgR']:+.4f} "
                  f"sbt={r['same_bar_split']['same_bar_share_pct']}%", flush=True)

    ranked = []
    for name, blk in out["sleeves"].items():
        res = blk["res"]
        o = {t: res[t]["optimistic"] for t in FILES}
        m = {t: res[t]["fill_order_aware"] for t in FILES}
        p = {t: res[t]["pessimistic"] for t in FILES}
        surv = bool(m["IS"]["avgR"] > 0 and m["OOS"]["avgR"] > 0 and m["HOLDOUT"]["avgR"] >= 0)
        po = m["OOS"]["prop"]["0.50%"]
        viable = bool(po["pass_pct"] >= 60.0 and po["dd_fail_pct"] <= 35.0)
        ranked.append(dict(sleeve=name,
                           opt_IS=o["IS"]["avgR"], opt_OOS=o["OOS"]["avgR"], opt_HOLD=o["HOLDOUT"]["avgR"],
                           mid_IS=m["IS"]["avgR"], mid_OOS=m["OOS"]["avgR"], mid_HOLD=m["HOLDOUT"]["avgR"],
                           mid_PF_IS=m["IS"]["PF"], mid_PF_OOS=m["OOS"]["PF"], mid_PF_HOLD=m["HOLDOUT"]["PF"],
                           mid_t_IS=m["IS"]["t"], mid_t_OOS=m["OOS"]["t"], mid_t_HOLD=m["HOLDOUT"]["t"],
                           mid_n_IS=m["IS"]["n"], mid_n_OOS=m["OOS"]["n"], mid_n_HOLD=m["HOLDOUT"]["n"],
                           pess_IS=p["IS"]["avgR"], pess_OOS=p["OOS"]["avgR"], pess_HOLD=p["HOLDOUT"]["avgR"],
                           mid_prop05_IS=m["IS"]["prop"]["0.50%"], mid_prop05_OOS=po,
                           mid_prop05_HOLD=m["HOLDOUT"]["prop"]["0.50%"],
                           sbt_IS=res["IS"]["same_bar_split"],
                           survives_fillorder=surv, prop_viable_05=viable))
    ranked.sort(key=lambda r: (not r["survives_fillorder"], -(min(r["mid_IS"], r["mid_OOS"]))))
    out["ranked_table"] = ranked
    surv_names = [r["sleeve"] for r in ranked if r["survives_fillorder"]]
    dead = [r["sleeve"] for r in ranked if not r["survives_fillorder"]]
    out["final_verdict"] = (f"Fill-order-aware middle estimate: SURVIVE (mid IS>0, OOS>0, HOLD>=0): "
                            f"{', '.join(surv_names) if surv_names else 'NONE'}. "
                            f"DEAD under fill-order: {', '.join(dead)}. Controls G/M identical "
                            f"across engines by construction (market entries, 0% same-bar).")
    out["elapsed_s"] = round(time.time() - t0, 1)
    json.dump(out, open("/tmp/opencode/agent_AZ_result.json", "w"), indent=2, default=str)
    print("\nRANKED (OPT/MID/PESS IS/OOS/HOLD):")
    for r in ranked:
        print(f"  {r['sleeve']:>6} opt {r['opt_IS']:+.3f}/{r['opt_OOS']:+.3f}/{r['opt_HOLD']:+.3f} "
              f"mid {r['mid_IS']:+.3f}/{r['mid_OOS']:+.3f}/{r['mid_HOLD']:+.3f} "
              f"pess {r['pess_IS']:+.3f}/{r['pess_OOS']:+.3f}/{r['pess_HOLD']:+.3f} "
              f"surv={r['survives_fillorder']} prop05={r['prop_viable_05']}")
    print("Saved -> agent_AZ_result.json in", out["elapsed_s"], "s")


if __name__ == "__main__":
    main()
