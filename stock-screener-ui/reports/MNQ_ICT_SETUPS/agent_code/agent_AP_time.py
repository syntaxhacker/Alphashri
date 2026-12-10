#!/usr/bin/env python
"""
Agent AP -- TIME-OF-DAY / session attribution for two already-validated NQ edges.

Streams (baseline entry logic RE-IMPLEMENTED EXACTLY, never re-optimised, only FILTERED):
  X_OB : 5m Order-Block 50% CE retrace, TP 2R, RTH        (IS +0.19R / OOS +0.23R)
  J_FVG: 15m FVG continuation, mid entry, EMA50, TP 2R, RTH (IS +0.44R / OOS +0.37R)

Goal
----
Build a CAUSAL time-of-day x day-of-week expectancy map for each stream:
  hour buckets, killzones, DOW, macro-30m-after toggle, session boundaries,
  AM/PM split, 09:30-10:00 open exclusion.
Then: robust-in-BOTH buckets, restricted configs + MFF $50k prop comparison,
causal vs post-hoc overstatement.

Causal rule: the gate is applied at the SIGNAL bar (order-armed bar), which is
known at decision time. Post-hoc = gate on the FILL bar (look-ahead on entry timing).

Engine rules (mirror the originals): no look-ahead, fill on bars AFTER signal;
fill at OPEN if the fill bar gapped beyond the limit; bar hits stop+target -> STOP
first; one position; cost = 1.0 NQ pt (already netted into R).
"""
import importlib.util
import json
import numpy as np
import pandas as pd

# ------------------------------------------------------------------ load baselines
def _load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

X = _load_mod("X", "/tmp/opencode/agent_X_orderblock.py")
J = _load_mod("J", "/tmp/opencode/agent_J_fvg.py")

FILES = {"IS": "/tmp/opencode/duka_nq_1m.pkl",
         "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl"}

# ---- baseline configs (exact copies of the validated chosen configs)
X_CFG = X.cfg(
    tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
    disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
    entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
    sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
    cost_points=1.0,
)
J_CFG = dict(J.DEFAULT)
J_CFG.update(tf="15m", sides="both", context="with", ctx_src="ema", ema_span=50,
             entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, sl_basis="fvg", sl_buf=1.0,
             max_wait=40, min_touch=1, cost_points=1.0)

# minimal sample size for a bucket to be considered
MIN_N = 30


# ------------------------------------------------------------------ buckets (ET minutes-of-day, hi exclusive)
BUCKETS = [
    ("LONDON_0200_0500", 120, 300),
    ("PREMKT_0700_0930", 420, 570),
    ("H1_0930_1029", 570, 630),
    ("H2_1030_1129", 630, 690),
    ("H3_1130_1259", 690, 780),
    ("H4_1300_1429", 780, 870),
    ("H5_1430_1600", 870, 960),
]
BOUNDARY = [
    ("FIRST_HOUR_0930_1030", 570, 630),
    ("MID_SESSION_1030_1430", 630, 870),
    ("POWER_HOUR_1500_1600", 900, 960),
    ("AM_0930_1230", 570, 750),
    ("PM_1230_1600", 750, 960),
    ("OPEN_0930_1000", 570, 600),
]
MACRO = [
    ("MACRO_0830_0900", 510, 540),
    ("MACRO_1000_1030", 600, 630),
    ("MACRO_EITHER", None, None),   # union of the two
]

DOW = ["Mon", "Tue", "Wed", "Thu", "Fri"]


def in_bucket(hm, lo, hi):
    return (hm >= lo) & (hm < hi)


# ------------------------------------------------------------------ X engine with signal recording
def xs_simulate(setups, F, cfg, gate=None):
    """Exact copy of X.simulate + signal bar recording + optional causal gate(hm,dow)."""
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    idx = F["idx"]
    s0, s1 = X.SESS[cfg["sess"]]
    cost = cfg["cost_points"]; buf = cfg["sl_buf"]; buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]; max_hold = cfg["max_hold"]; min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]; req_disp = cfg["disp_min_atr"]; sides = cfg["sides"]
    tmode = cfg["target"]; tpR = cfg["tpR"]
    if cfg.get("flat_hm") is not None:
        gated = True; mgmt_end = cfg["flat_hm"]
    else:
        gated = cfg["sess"] != "all"; mgmt_end = X.SESS["rth"][1]
    maxday = cfg["max_per_day"]
    perday = {}; trades = []; busy = -1
    for s in sorted(setups, key=lambda z: z["tg"]):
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
        if gate is not None and not gate(int(hm[tg]), int(idx[tg].dayofweek)):
            continue
        d = dayid[tg]
        if perday.get(d, 0) >= maxday:
            continue
        market_fill = (cfg["geometry"] == "disp_market")
        if market_fill:
            fill_i = tg + 1
            entry = o[fill_i]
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
                    outcome = "eod"; exit_px = c[t - 1]; exit_i = t - 1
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
            if s["side"] == 1:
                if l[t] <= S:
                    outcome, exit_px, exit_i = "stop", S, t
                elif h[t] >= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            else:
                if h[t] >= S:
                    outcome, exit_px, exit_i = "stop", S, t
                elif l[t] <= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            if outcome is not None:
                break
            if t - (fill_i if fill_i is not None else tg) > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None:
            continue
        if risk is None or risk <= 0:
            continue
        gross = (exit_px - entry) if s["side"] == 1 else (entry - exit_px)
        R = (gross - cost) / risk
        trades.append(dict(date=str(idx[fill_i].date()), side=s["side"], R=float(R),
                           reason=outcome, risk=float(risk), entry=float(entry),
                           exit=float(exit_px), bar=int(fill_i),
                           sig_i=int(tg), fill_i=int(fill_i)))
        busy = exit_i
        perday[d] = perday.get(d, 0) + 1
    return trades


def x_prepare(path, cfg):
    tf = cfg["tf"]
    F = X.features(path, tf)
    days = X.day_list(path, tf)
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"], break_mode=cfg["break_mode"],
             liq_look=cfg["liq_look"], disp_min_atr=cfg["disp_min_atr"])
    setups = X.detect(F, p) if not cfg.get("_disp_only") else X.detect_disp(F, p)
    return F, days, setups


def x_run(F, days, setups, cfg, gate=None):
    tr = xs_simulate(setups, F, cfg, gate=gate)
    idx, hm = F["idx"], F["hm"]
    for t in tr:
        si, fi = t["sig_i"], t["fill_i"]
        t["sig_hm"] = int(hm[si]); t["fill_hm"] = int(hm[fi])
        t["sig_dow"] = int(idx[si].dayofweek); t["fill_dow"] = int(idx[fi].dayofweek)
        t["sig_ts"] = idx[si]
    return tr, len(days)


# ------------------------------------------------------------------ J engine with signal recording + gate
def j_sim_day(g, atr, ema, o, h, l, c, cfg):
    """Exact copy of J.sim_day + optional causal gate array on local signal bars."""
    n = len(g); g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]; entry_lvl = cfg["entry_lvl"]
    min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]; sides = cfg["sides"]
    context = cfg["context"]; ctx_src = cfg["ctx_src"]; sl_basis = cfg["sl_basis"]
    swing_look = cfg["swing_look"]; max_wait = cfg["max_wait"]; min_touch = cfg["min_touch"]
    min_bars_left = cfg.get("min_bars_left", 1)
    gate_local = cfg.get("_gate_local")       # bool array aligned to local bars
    O, H, L, C = o[g], h[g], l[g], c[g]
    ATR, EMA = atr[g], ema[g]

    def ctx_up(k):
        e = EMA[k]
        if ctx_src == "ema":
            return C[k] > e
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > e) and (C[k] > day_open)

    trades = []; pos = None; pending = []; used = 0; k = 0
    while k < n:
        if pos is not None:
            if pos["side"] == "long":
                if L[k] <= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif H[k] >= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
            else:
                if H[k] >= pos["sl"]:
                    px, why = pos["sl"], "stop"
                elif L[k] <= pos["tp"]:
                    px, why = pos["tp"], "target"
                else:
                    px, why = None, None
            if px is not None:
                gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                R = (gross - cost) / pos["risk"]
                trades.append({**pos, "exit": px, "reason": why, "R": R, "bar": k})
                pos = None; k += 1; continue
            k += 1; continue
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
            od = filled; entry = od["entry"]; sl = od["sl"]
            if od["side"] == "long":
                risk = entry - sl; tp = entry + tpR * risk
            else:
                risk = sl - entry; tp = entry - tpR * risk
            if risk > 0:
                if od["side"] == "long":
                    if L[k] <= sl:
                        px, why = sl, "stop"
                    elif H[k] >= tp:
                        px, why = tp, "target"
                    else:
                        px, why = None, None
                else:
                    if H[k] >= sl:
                        px, why = sl, "stop"
                    elif L[k] <= tp:
                        px, why = tp, "target"
                    else:
                        px, why = None, None
                pos = dict(od); pos["entry"] = entry; pos["sl"] = sl
                pos["tp"] = tp; pos["risk"] = risk; pos["born"] = k
                pending = []; used += 1
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    R = (gross - cost) / risk
                    trades.append({**pos, "exit": px, "reason": why, "R": R, "bar": k})
                    pos = None
                k += 1; continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]
        if k >= 2 and (n - k) >= min_bars_left:
            a, d = k - 2, k
            bull = L[d] > H[a]; bear = H[d] < L[a]
            if (bull or bear) and (sides in ("both", "long" if bull else "short")):
                zlo = H[a] if bull else H[d]; zhi = L[d] if bull else L[a]
                gap = zhi - zlo; atr_v = ATR[d]
                if (atr_v and np.isfinite(atr_v) and gap >= min_gap * atr_v
                        and gap <= max_gap * atr_v):
                    up = ctx_up(d); side = "long" if bull else "short"; ok_ctx = True
                    if context == "with":
                        ok_ctx = up if side == "long" else (not up)
                    elif context == "counter":
                        ok_ctx = (not up) if side == "long" else up
                    if ok_ctx and not (gate_local is not None and not gate_local[k]):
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
                                                zhi=zhi, born=k, touches=0, _in=False,
                                                barl=k))
        k += 1
    if pos is not None:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        R = (gross - cost) / pos["risk"]
        trades.append({**pos, "exit": px, "reason": "eod", "R": R, "bar": n - 1})
    return trades


def j_prepare(path, cfg, lo=J.RTH_LO, hi=J.RTH_HI):
    df = J.load(path)
    full = J.resample(df, cfg["tf"])
    o, h, l, c, atr, ema = J.build_features(full, cfg["ema_span"])
    idx = full.index
    hm = idx.hour.values * 60 + idx.minute.values
    sel = (hm >= lo) & (hm < hi) & (idx.dayofweek.values < 5)
    sub = full.loc[sel]
    sessions = {date: g for date, g in sub.groupby(sub.index.date) if len(g) >= 4}
    pos = {ts: i for i, ts in enumerate(full.index)}
    return full, (o, h, l, c, atr, ema), sessions, pos


def j_run(path, cfg, prep=None, gate_fn=None, lo=J.RTH_LO, hi=J.RTH_HI):
    full, (o, h, l, c, atr, ema), sessions, pos = prep if prep is not None \
        else j_prepare(path, cfg, lo, hi)
    idx = full.index
    hm_all = idx.hour.values * 60 + idx.minute.values
    all_tr = []
    for date, g in sessions.items():
        idxs = np.array([pos[ts] for ts in g.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        if gate_fn is not None:
            c2["_gate_local"] = np.array([bool(gate_fn(int(hm_all[gi]), int(idx[gi].dayofweek)))
                                          for gi in idxs], dtype=bool)
        else:
            c2["_gate_local"] = None
        tr = j_sim_day(idxs, atr, ema, o, h, l, c, c2)
        for t in tr:
            t["date"] = str(date)
            gi = int(idxs[t["barl"]])
            fi = int(idxs[t["bar"]])
            t["sig_i"] = gi; t["fill_i"] = fi
            t["sig_hm"] = int(hm_all[gi]); t["fill_hm"] = int(hm_all[fi])
            t["sig_dow"] = int(idx[gi].dayofweek); t["fill_dow"] = int(idx[fi].dayofweek)
            t["sig_ts"] = idx[gi]
        all_tr.extend(tr)
    return all_tr, len(sessions)


# ------------------------------------------------------------------ stats / prop
def tstat(R):
    R = np.asarray(R, float)
    if len(R) < 3:
        return 0.0
    return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12))


def stats(trades, ndays):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, t=0.0)
    R = np.array([t["R"] for t in trades], float)
    w, ls = R[R > 0], R[R <= 0]
    pf = (w.sum() / -ls.sum()) if ls.sum() < 0 else 99.0
    return dict(n=len(R), tpd=round(len(R) / max(ndays, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2), Rm=round(float(R.sum()) * 21.0 / max(ndays, 1), 2),
                t=round(tstat(R), 2))


def prop_eval(trades, risk_pct, days):
    """MFF $50k Builder: target +$3k, $2k EOD-trailing DD, $1k daily loss."""
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = (risk_pct / 100.0) * 50000.0
    p = {str(d): i for i, d in enumerate(days)}
    pnl = np.zeros(len(days))
    for t in trades:
        i = p.get(str(t["date"]))
        if i is not None:
            pnl[i] += t["R"] * budget
    res = []
    for s in range(len(days)):
        bal = peak = 50000.0; passed = failed = False
        for k in range(s, len(days)):
            dsb = bal; bal += pnl[k]
            if dsb - bal >= daily:
                failed = True; break
            if peak - bal >= trail:
                failed = True; break
            if bal > peak:
                peak = bal
            if bal - 50000.0 >= target:
                passed = True; break
        res.append((passed, failed, k - s + 1))
    npass = sum(1 for r in res if r[0]); ndd = sum(1 for r in res if r[1])
    dd = [r[2] for r in res if r[0]]
    return dict(risk_pct=risk_pct, n_starts=len(res),
                pass_rate=round(100.0 * npass / len(res), 1) if res else 0,
                fail_dd=round(100.0 * ndd / len(res), 1) if res else 0,
                med_days=int(np.median(dd)) if dd else None)


def subset(trades, key, lo, hi):
    return [t for t in trades if lo <= t[key] < hi]


# ------------------------------------------------------------------ main analysis
def analyze_stream(name, regime_trades, days_len):
    """regime_trades = {regime: trades}; returns map + summary."""
    out = {}
    for reg, tr in regime_trades.items():
        out[reg] = {"all": stats(tr, days_len[reg])}
    return out


def bucket_report(name, regime_trades, days_len):
    print(f"\n{'='*100}\n{name}  --  CAUSAL (signal-time) bucket map")
    header = f"{'bucket':<24} | {'IS n':>5} {'avgR':>7} {'PF':>5} {'Rm':>6} {'t':>5} | {'OOS n':>6} {'avgR':>7} {'PF':>5} {'Rm':>6} {'t':>5} | BOTH?"
    print(header)
    rows = []
    for bname, lo, hi in BUCKETS + BOUNDARY:
        cell = {}
        for reg in ("IS", "OOS"):
            cell[reg] = stats(subset(regime_trades[reg], "sig_hm", lo, hi), days_len[reg])
        both = (cell["IS"]["avgR"] > 0 and cell["OOS"]["avgR"] > 0
                and cell["IS"]["n"] >= MIN_N and cell["OOS"]["n"] >= MIN_N)
        print(f"{bname:<24} | {cell['IS']['n']:>5} {cell['IS']['avgR']:>7.4f} {cell['IS']['PF']:>5.2f} "
              f"{cell['IS']['Rm']:>6.1f} {cell['IS']['t']:>5.2f} | {cell['OOS']['n']:>6} {cell['OOS']['avgR']:>7.4f} "
              f"{cell['OOS']['PF']:>5.2f} {cell['OOS']['Rm']:>6.1f} {cell['OOS']['t']:>5.2f} | {'YES' if both else '-'}")
        rows.append((bname, lo, hi, cell, both))
    # macro toggles
    for bname, lo, hi in MACRO:
        cell = {}
        for reg in ("IS", "OOS"):
            if lo is None:
                m = [t for t in regime_trades[reg] if (510 <= t["sig_hm"] < 540) or (600 <= t["sig_hm"] < 630)]
            else:
                m = subset(regime_trades[reg], "sig_hm", lo, hi)
            cell[reg] = stats(m, days_len[reg])
        both = (cell["IS"]["avgR"] > 0 and cell["OOS"]["avgR"] > 0
                and cell["IS"]["n"] >= 15 and cell["OOS"]["n"] >= 15)
        print(f"{bname:<24} | {cell['IS']['n']:>5} {cell['IS']['avgR']:>7.4f} {cell['IS']['PF']:>5.2f} "
              f"{cell['IS']['Rm']:>6.1f} {cell['IS']['t']:>5.2f} | {cell['OOS']['n']:>6} {cell['OOS']['avgR']:>7.4f} "
              f"{cell['OOS']['PF']:>5.2f} {cell['OOS']['Rm']:>6.1f} {cell['OOS']['t']:>5.2f} | {'YES' if both else '-'}")
        rows.append((bname, lo, hi, cell, both))
    # open exclusion (complement of 09:30-10:00)
    cell = {}
    for reg in ("IS", "OOS"):
        m = [t for t in regime_trades[reg] if not (570 <= t["sig_hm"] < 600)]
        cell[reg] = stats(m, days_len[reg])
    both = (cell["IS"]["avgR"] > 0 and cell["OOS"]["avgR"] > 0)
    print(f"{'NOT_OPEN_0930_1000':<24} | {cell['IS']['n']:>5} {cell['IS']['avgR']:>7.4f} {cell['IS']['PF']:>5.2f} "
          f"{cell['IS']['Rm']:>6.1f} {cell['IS']['t']:>5.2f} | {cell['OOS']['n']:>6} {cell['OOS']['avgR']:>7.4f} "
          f"{cell['OOS']['PF']:>5.2f} {cell['OOS']['Rm']:>6.1f} {cell['OOS']['t']:>5.2f} | {'YES' if both else '-'}")
    rows.append(("NOT_OPEN_0930_1000", 600, 960, cell, both))
    # day of week
    print(f"\n{name}  --  day-of-week (causal signal day)")
    dow_rows = []
    for i, dn in enumerate(DOW):
        cell = {}
        for reg in ("IS", "OOS"):
            cell[reg] = stats([t for t in regime_trades[reg] if t["sig_dow"] == i], days_len[reg])
        both = (cell["IS"]["avgR"] > 0 and cell["OOS"]["avgR"] > 0
                and cell["IS"]["n"] >= MIN_N and cell["OOS"]["n"] >= MIN_N)
        print(f"{dn:<24} | {cell['IS']['n']:>5} {cell['IS']['avgR']:>7.4f} {cell['IS']['PF']:>5.2f} "
              f"{cell['IS']['Rm']:>6.1f} {cell['IS']['t']:>5.2f} | {cell['OOS']['n']:>6} {cell['OOS']['avgR']:>7.4f} "
              f"{cell['OOS']['PF']:>5.2f} {cell['OOS']['Rm']:>6.1f} {cell['OOS']['t']:>5.2f} | {'YES' if both else '-'}")
        dow_rows.append((dn, i, cell, both))
    return rows, dow_rows


def posthoc_report(name, regime_trades, days_len):
    print(f"\n{name}  --  POST-HOC (fill-time) bucket map (look-ahead, for comparison)")
    print(f"{'bucket':<24} | {'IS n':>5} {'avgR':>7} | {'OOS n':>6} {'avgR':>7}")
    rows = []
    for bname, lo, hi in BUCKETS:
        cell = {}
        for reg in ("IS", "OOS"):
            cell[reg] = stats(subset(regime_trades[reg], "fill_hm", lo, hi), days_len[reg])
        print(f"{bname:<24} | {cell['IS']['n']:>5} {cell['IS']['avgR']:>7.4f} | {cell['OOS']['n']:>6} {cell['OOS']['avgR']:>7.4f}")
        rows.append((bname, cell))
    return rows


def run_stream(name, prep_x, prep_j, run_fn, cfg, gate=None, disp_only=False):
    """Returns trades per regime for a given gate."""
    res, days = {}, {}
    for reg, path in FILES.items():
        if name.startswith("X"):
            F, dyml, setups = prep_x[reg]
            tr, nd = x_run(F, dyml, setups, cfg, gate=gate)
        else:
            full, arrs, sessions, pos = prep_j[reg]
            tr, nd = j_run(path, cfg, prep=(full, arrs, sessions, pos), gate_fn=gate)
        res[reg] = tr; days[reg] = nd
    return res, days


def main():
    # ---- prepare (cache features once)
    prep_x = {}; prep_j = {}
    for reg, path in FILES.items():
        prep_x[reg] = x_prepare(path, X_CFG)
        prep_j[reg] = j_prepare(path, J_CFG)

    # ---- baseline (validate reproduction)
    print("BASELINE REPRODUCTION CHECK")
    x_base, x_days = run_stream("X", prep_x, prep_j, None, X_CFG)
    j_base, j_days = run_stream("J", prep_x, prep_j, None, J_CFG)
    for nm, trd, dd in (("X_OB", x_base, x_days), ("J_FVG", j_base, j_days)):
        for reg in ("IS", "OOS"):
            s = stats(trd[reg], dd[reg])
            print(f"  {nm:6} {reg:4} n={s['n']:>4} tpd={s['tpd']:.3f} win={s['win']:>5}% "
                  f"avgR={s['avgR']:+.4f} PF={s['PF']:.2f} Rm={s['Rm']:+.2f} t={s['t']:.2f}")

    baseline = {
        "X_OB": {r: stats(x_base[r], x_days[r]) for r in FILES},
        "J_FVG": {r: stats(j_base[r], j_days[r]) for r in FILES},
    }

    # prop baseline
    x_days_list = X.day_list(FILES["IS"], "5m")  # IS days
    baseline_prop = {}
    for nm, trd, daydict in (("X_OB", x_base, x_days), ("J_FVG", j_base, j_days)):
        # rebuild full day lists per regime
        dl = {}
        for reg, path in FILES.items():
            dl[reg] = X.day_list(path, "5m") if nm == "X_OB" else J.sessions_list(path, "15m")
        baseline_prop[nm] = {reg: {str(rf): prop_eval(trd[reg], rf, dl[reg]) for rf in (0.25, 0.5, 0.75)}
                             for reg in FILES}

    # ---- bucket maps
    x_map, x_dow = bucket_report("X_OB (5m)", x_base, x_days)
    x_post = posthoc_report("X_OB (5m)", x_base, x_days)
    j_map, j_dow = bucket_report("J_FVG (15m)", j_base, j_days)
    j_post = posthoc_report("J_FVG (15m)", j_base, j_days)

    # ---- robust buckets (both regimes, causal, n>=MIN_N)
    def robust(rows):
        return [r for r in rows if r[4]]

    x_rob = robust(x_map); j_rob = robust(j_map)
    x_rob_dow = [(r[0], r[1]) for r in x_dow if r[3]]
    j_rob_dow = [(r[0], r[1]) for r in j_dow if r[3]]
    print(f"\nX_OB robust causal buckets: {[r[0] for r in x_rob]} | robust DOW: {[r[0] for r in x_rob_dow]}")
    print(f"J_FVG robust causal buckets: {[r[0] for r in j_rob]} | robust DOW: {[r[0] for r in j_rob_dow]}")

    # ---- restricted configs: causal re-simulation (gate applied at signal time)
    def make_hour_gate(spans):
        def g(hm, dow):
            return any(lo <= hm < hi for (lo, hi) in spans)
        return g

    def make_dow_gate(dows):
        return lambda hm, dow: dow in dows

    def make_gate(spans=None, dows=None, exclude_open=False, macro=False):
        def g(hm, dow):
            if dows is not None and dow not in dows:
                return False
            if macro and not ((510 <= hm < 540) or (600 <= hm < 630)):
                return False
            if exclude_open and (570 <= hm < 600):
                return False
            if spans is not None and not any(lo <= hm < hi for (lo, hi) in spans):
                return False
            return True
        return g

    # candidate restricted configs (built from ROBUST causal buckets only)
    def minavg(r):
        return min(r[3]["IS"]["avgR"], r[3]["OOS"]["avgR"])

    def minavg_dow(r):
        return min(r[2]["IS"]["avgR"], r[2]["OOS"]["avgR"])

    def run_cfg(stream, gate=None, cfg_over=None, j_lo=None, j_hi=None):
        res, dlen = {}, {}
        for reg, path in FILES.items():
            if stream == "X_OB":
                cfg = dict(X_CFG); cfg.update(cfg_over or {})
                F, dyml, setups = prep_x[reg]
                tr, nd = x_run(F, dyml, setups, cfg, gate=gate)
            else:
                cfg = dict(J_CFG)
                if j_lo is not None:
                    full, arrs, sessions, pos = j_prepare(path, cfg, lo=j_lo, hi=j_hi)
                else:
                    full, arrs, sessions, pos = prep_j[reg]
                tr, nd = j_run(path, cfg, prep=(full, arrs, sessions, pos), gate_fn=gate)
            res[reg] = tr; dlen[reg] = nd
        return res, dlen

    def daylists(stream):
        return {r: (X.day_list(FILES[r], "5m") if stream == "X_OB"
                    else J.sessions_list(FILES[r], "15m")) for r in FILES}

    cands = []

    def add(name, stream, spans=None, dows=None, macro=False, exclude_open=False,
            cfg_over=None, j_lo=None, j_hi=None):
        cands.append(dict(name=name, stream=stream, spans=spans, dows=dows, macro=macro,
                          exclude_open=exclude_open, cfg_over=cfg_over or {},
                          j_lo=j_lo, j_hi=j_hi))

    for rows, nm in ((x_map, "X_OB"), (j_map, "J_FVG")):
        rb = [r for r in rows if r[4]]
        if not rb:
            continue
        b = max(rb, key=minavg)
        t2 = sorted(rb, key=minavg, reverse=True)[:2]
        add(f"{nm}:best_bucket_{b[0]}", nm, spans=[(b[1], b[2])])
        add(f"{nm}:top2_buckets", nm, spans=[(r[1], r[2]) for r in t2])
        add(f"{nm}:union_robust(=base)", nm, spans=[(r[1], r[2]) for r in rb])
        add(f"{nm}:macro_only", nm, macro=True)
        add(f"{nm}:not_open_0930_1000", nm, exclude_open=True)
        add(f"{nm}:best_bucket+not_open", nm, spans=[(b[1], b[2])], exclude_open=True)
        drows = x_dow if nm == "X_OB" else j_dow
        rbd = [r for r in drows if r[3]]
        if rbd:
            bd = max(rbd, key=minavg_dow)
            add(f"{nm}:best_bucket+{bd[0]}", nm, spans=[(b[1], b[2])], dows=[bd[1]])
            add(f"{nm}:dow_{bd[0]}_only", nm, dows=[bd[1]])

    # killzone restricted configs (session gate relaxed on purpose; London 02:00-05:00)
    add("X_OB:london_only(relaxed)", "X_OB", spans=[(120, 300)], cfg_over={"sess": "all", "flat_hm": 300})
    add("X_OB:london+premkt(relaxed)", "X_OB", spans=[(120, 300), (420, 570)], cfg_over={"sess": "all"})
    add("X_OB:premkt+rth(relaxed)", "X_OB", spans=[(420, 960)], cfg_over={"sess": "all"})
    add("J_FVG:london_only(relaxed)", "J_FVG", j_lo=120, j_hi=300)
    add("J_FVG:premkt+rth(relaxed)", "J_FVG", j_lo=420, j_hi=960)

    # dedupe
    seen = set(); uniq = []
    for c in cands:
        if c["name"] in seen:
            continue
        seen.add(c["name"]); uniq.append(c)

    print(f"\n{'='*120}\nRESTRICTED CONFIGS (causal gate re-simulation at SIGNAL time) -- {len(uniq)} variants")
    print(f"{'config':<34} | {'IS avgR':>7} {'PF':>5} {'Rm':>6} {'n':>5} {'H1/H2':>13} | "
          f"{'OOS avgR':>7} {'PF':>5} {'Rm':>6} {'n':>6} {'H1/H2':>13} | prop.5 IS/OOS (md)")
    restricted = []
    for c in uniq:
        nm = c["stream"]
        gate = make_gate(spans=c["spans"], dows=c["dows"], exclude_open=c["exclude_open"],
                         macro=c["macro"])
        trd, dd = run_cfg(nm, gate=gate, cfg_over=c["cfg_over"], j_lo=c["j_lo"], j_hi=c["j_hi"])
        dl = daylists(nm)
        m = {r: stats(trd[r], dd[r]) for r in FILES}
        half = {}
        for r in FILES:
            days = dl[r]; mid = len(days) // 2
            h1s, h2s = set(days[:mid]), set(days[mid:])
            half[r] = (stats([t for t in trd[r] if t["date"] in h1s], len(h1s)),
                       stats([t for t in trd[r] if t["date"] in h2s], len(h2s)))
        pr = {r: {str(rf): prop_eval(trd[r], rf, dl[r]) for rf in (0.25, 0.5, 0.75)} for r in FILES}
        hh = lambda r: f"{half[r][0]['avgR']:+.2f}/{half[r][1]['avgR']:+.2f}"
        print(f"{c['name']:<34} | {m['IS']['avgR']:>7.4f} {m['IS']['PF']:>5.2f} {m['IS']['Rm']:>6.2f} {m['IS']['n']:>5} {hh('IS'):>13} | "
              f"{m['OOS']['avgR']:>7.4f} {m['OOS']['PF']:>5.2f} {m['OOS']['Rm']:>6.2f} {m['OOS']['n']:>6} {hh('OOS'):>13} | "
              f"{pr['IS']['0.5']['pass_rate']:>5}({pr['IS']['0.5']['med_days']})/{pr['OOS']['0.5']['pass_rate']:<5}({pr['OOS']['0.5']['med_days']})")
        restricted.append(dict(name=c["name"], stream=nm, spans=c["spans"], dows=c["dows"],
                               macro=c["macro"], exclude_open=c["exclude_open"],
                               cfg_over=c["cfg_over"], j_lo=c["j_lo"], j_hi=c["j_hi"],
                               metrics=m, half1=half, prop=pr))

    # ---- post-hoc (fill-time) for the single best bucket: quantify overstatement
    overstate = {}
    for nm, rows in (("X_OB", x_map), ("J_FVG", j_map)):
        rb = [r for r in rows if r[4]]
        if not rb:
            continue
        best = max(rb, key=minavg)
        bname, lo, hi = best[0], best[1], best[2]
        base = x_base if nm == "X_OB" else j_base
        nd = x_days if nm == "X_OB" else j_days
        ph = {r: stats(subset(base[r], "fill_hm", lo, hi), nd[r]) for r in FILES}
        cs = {r: stats(subset(base[r], "sig_hm", lo, hi), nd[r]) for r in FILES}
        overstate[nm] = dict(bucket=bname, causal_signal_time=cs, posthoc_fill_time=ph,
                             note="post-hoc subsets by fill bar overstate the causal signal-time edge")

    # ---- killzone diagnostic (session-relaxed: extra hours included; NOT the baseline)
    print(f"\n{'='*120}\nKILLZONE DIAGNOSTIC (session gate RELAXED; not the baseline)")
    kill = {}
    x_all_cfg = dict(X_CFG); x_all_cfg["sess"] = "all"
    for nm, is_x in (("X_OB", True), ("J_FVG", False)):
        kill[nm] = {}
        for reg, path in FILES.items():
            if is_x:
                F, dyml, setups = prep_x[reg]
                tr, nd = x_run(F, dyml, setups, x_all_cfg, gate=None)
                all_days = len(set(str(d.date()) for d in F["idx"] if d.dayofweek < 5))
            else:
                full, arrs, sessions, pos = j_prepare(path, J_CFG, lo=120, hi=960)
                tr, nd = j_run(path, J_CFG, prep=(full, arrs, sessions, pos), gate_fn=None)
                all_days = nd
            cell = {}
            for bname, lo, hi in BUCKETS:
                cell[bname] = stats(subset(tr, "sig_hm", lo, hi), all_days)
            kill[nm][reg] = cell
            line = " ".join(f"{b}:n{s['n']}/{s['avgR']:+.3f}" for b, s in cell.items())
            print(f"  {nm} {reg}: {line}")

    # ---- assemble output
    out = {
        "agent": "AP",
        "task": "Time-of-day / session attribution for validated NQ edges (X_OB, J_FVG)",
        "variant_count": len(uniq) + 2 * len(BUCKETS + BOUNDARY + MACRO) + 2 * len(DOW) + 5,
        "baseline": baseline,
        "baseline_prop": baseline_prop,
        "causal_map": {"X_OB": [dict(bucket=r[0], lo=r[1], hi=r[2], stats=r[3], both=r[4]) for r in x_map],
                        "J_FVG": [dict(bucket=r[0], lo=r[1], hi=r[2], stats=r[3], both=r[4]) for r in j_map]},
        "dow_map": {"X_OB": [dict(day=r[0], idx=r[1], stats=r[2], both=r[3]) for r in x_dow],
                     "J_FVG": [dict(day=r[0], idx=r[1], stats=r[2], both=r[3]) for r in j_dow]},
        "posthoc_map": {"X_OB": {r[0]: r[1] for r in x_post}, "J_FVG": {r[0]: r[1] for r in j_post}},
        "robust_causal_buckets": {"X_OB": [r[0] for r in x_rob], "J_FVG": [r[0] for r in j_rob]},
        "robust_dow": {"X_OB": [r[0] for r in x_rob_dow], "J_FVG": [r[0] for r in j_rob_dow]},
        "restricted_configs": restricted,
        "causal_vs_posthoc_overstate": overstate,
        "killzone_relaxed": kill,
    }
    json.dump(out, open("/tmp/opencode/agent_AP_result.json", "w"), indent=2, default=str)
    print("\nSaved -> /tmp/opencode/agent_AP_result.json")
    return out


if __name__ == "__main__":
    main()
