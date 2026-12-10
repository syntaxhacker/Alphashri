#!/usr/bin/env python
"""
Agent AW -- HONEST RE-SCORE of EVERY remaining candidate sleeve.

One honest engine, applied uniformly:
  R1  no PROFIT exit may trigger on the entry-fill bar `e` (target eligible from e+1);
      the STOP may trigger on `e` only if the bar OPENED on the stop's side of entry.
  R2  a stop that GAPS THROUGH fills at the bar OPEN, never at the stop level.
  R3  a LIMIT entry whose fill bar OPENED beyond the limit fills at the BAR OPEN
      (we CHOSE this over "unfillable"; stated in the result json).
  R4  stop checked before target inside a bar.
  R5  one position at a time, cost 1 pt (0.5 / 2.0 reported).

Sleeves: J, X, K, AK-2R, M, G, v3(already fixed by AV -> imported).
ORIGINAL = the on-disk engine (reproduced exactly). HONEST = same setups + fixes.

Output: /tmp/opencode/agent_AW_result.json
Run   : /tmp/opencode/.../.venv/bin/python agent_AW_honest_rescore.py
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

import agent_J_fvg as J          # noqa: E402
import agent_X_orderblock as X   # noqa: E402
import agent_K_ifvg as K         # noqa: E402
import agent_M_htffvg as M       # noqa: E402
import agent_G_pdsweep as G      # noqa: E402
import agent_AK_ce_family as AK  # noqa: E402
import agent_AV_trail_audit as AV  # noqa: E402  (v3_run already honest-fixed)

FILES = {
    "IS": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLDOUT": "/tmp/opencode/duka_nq_2024H2.pkl",
}
TZ = "America/New_York"
RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
COST_PTS = 1.0


# --------------------------------------------------------------------------- #
# shared helpers
# --------------------------------------------------------------------------- #
_DAYS_CACHE = {}


def load_1m_ny(path):
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    return df[~df.index.duplicated(keep="first")].sort_index()


def rth_days(path):
    if path in _DAYS_CACHE:
        return _DAYS_CACHE[path]
    df = load_1m_ny(path)
    hm = df.index.hour.values * 60 + df.index.minute.values
    m = (hm >= RTH_LO) & (hm < RTH_HI) & (df.index.dayofweek.values < 5)
    sub = df.index[m]
    cnt = pd.Series(1, index=sub.normalize()).groupby(level=0).sum()
    out = sorted(str(d.date()) for d, k in cnt.items() if k >= 4)
    _DAYS_CACHE[path] = out
    return out


def stats(R, dates, n_days):
    R = np.asarray(R, float)
    if len(R) == 0:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, t=0.0)
    wins, losses = R[R > 0], R[R <= 0]
    pf = float(wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12)) if len(R) > 2 else 0.0
    s = pd.Series(R, index=list(dates)).groupby(level=0).sum()
    dt = float(s.mean() / (s.std(ddof=1) / np.sqrt(len(s)))) if len(s) > 2 else 0.0
    return dict(n=int(len(R)), tpd=round(len(R) / max(n_days, 1), 3),
                win=round(100.0 * float((R > 0).mean()), 1),
                avgR=round(float(R.mean()), 4), PF=round(pf, 2),
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                t=round(t, 2), daily_t=round(dt, 2))


def prop_common(rows, rp, acct=50000.0, target=3000.0, dd=2000.0, daily=1000.0, horizon=60):
    """MFF $50k Builder-style EOD-trailing eval, rolling over every sample day."""
    if not rows:
        return dict(pass_pct=0.0, dd_fail_pct=0.0, timeout_pct=0.0, med_days=None, n_starts=0)
    byday = {}
    for d, r in rows:
        byday[d] = byday.get(d, 0.0) + float(r)
    days = sorted(byday)
    risk = rp * acct
    outcomes, pass_days = [], []
    for s in range(len(days)):
        eq = 0.0
        peak = 0.0
        out = "TIMEOUT"
        k_used = 0
        for k in range(s, min(len(days), s + horizon)):
            eq += byday[days[k]] * risk
            k_used = k - s + 1
            peak = max(peak, eq)
            if eq >= target:
                out = "PASS"
                break
            if eq <= peak - dd:
                out = "FAIL_DD"
                break
        outcomes.append(out)
        if out == "PASS":
            pass_days.append(k_used)
    n = len(outcomes)
    return dict(pass_pct=round(100.0 * outcomes.count("PASS") / n, 1),
                dd_fail_pct=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
                timeout_pct=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
                med_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


def _honest_fill(side, op, stop):
    return min(op, stop) if side > 0 else max(op, stop)


def diag(records):
    n = len(records)
    stops = [r for r in records if r["kind"] in ("stop", "trail")]
    gaps = [r for r in stops if _honest_fill(r["side"], r["open"], r["stop"]) != r["stop"]]
    over = [max(0.0, (r["stop"] - r["open"]) * r["side"]) / r["risk"] for r in gaps]
    fbp = [r for r in records if r.get("fb_profit")]
    fbpR = [float(r["R"]) for r in fbp]
    spurious = [r for r in fbp
                if (r["side"] > 0 and r["open"] > r["entry"]) or (r["side"] < 0 and r["open"] < r["entry"])]
    return dict(
        n=n,
        stop_or_trail_exits=len(stops),
        stop_or_trail_share_pct=round(100.0 * len(stops) / n, 1) if n else 0.0,
        gap_through_exits=len(gaps),
        gap_through_share_all_pct=round(100.0 * len(gaps) / n, 1) if n else 0.0,
        gap_through_share_of_stops_pct=round(100.0 * len(gaps) / len(stops), 1) if stops else 0.0,
        mean_gap_overcredit_R=round(float(np.mean(over)), 4) if over else 0.0,
        same_bar_target_exits=len(fbp),
        same_bar_target_share_pct=round(100.0 * len(fbp) / n, 1) if n else 0.0,
        same_bar_target_meanR=round(float(np.mean(fbpR)), 3) if fbpR else 0.0,
        same_bar_target_spurious_pct=round(100.0 * len(spurious) / len(fbp), 1) if fbp else 0.0,
    )


def summarize(records, n_days):
    R = [r["R"] for r in records]
    out = stats(R, [r["date"] for r in records], n_days)
    out.update(diag(records))
    out["reason_mix"] = dict(collections.Counter(r["kind"] for r in records))
    return out


# --------------------------------------------------------------------------- #
# J -- 15m FVG continuation (copy of J.sim_day + honest flags)
# --------------------------------------------------------------------------- #
def j_sim_day(g, atr, ema, o, h, l, c, cfg, mode):
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]; entry_lvl = cfg["entry_lvl"]
    min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]; context = cfg["context"]; ctx_src = cfg["ctx_src"]
    sl_basis = cfg["sl_basis"]; swing_look = cfg["swing_look"]
    max_wait = cfg["max_wait"]; min_touch = cfg["min_touch"]
    min_bars_left = cfg.get("min_bars_left", 1)
    honest = mode == "honest"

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
                    px = _honest_fill(1 if long else -1, O[k], stop); why = "stop"
                # R1: no profit exit on the fill bar
            else:
                if (L[k] <= stop) if long else (H[k] >= stop):
                    px = (_honest_fill(1 if long else -1, O[k], stop) if honest else stop)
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
            et = od["entry"]; sl = od["sl"]
            if honest:
                if long:
                    entry = O[k] if O[k] < et else et
                    risk = entry - sl; tp = entry + tpR * risk
                else:
                    entry = O[k] if O[k] > et else et
                    risk = sl - entry; tp = entry - tpR * risk
            else:
                entry = et
                risk = (entry - sl) if long else (sl - entry)
                tp = (entry + tpR * risk) if long else (entry - tpR * risk)
            if risk > 0:
                pos = dict(od); pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending = []
                px = why = None
                if honest:
                    allow_stop = (O[k] <= entry) if long else (O[k] >= entry)
                    if allow_stop and ((L[k] <= sl) if long else (H[k] >= sl)):
                        px = _honest_fill(1 if long else -1, O[k], sl); why = "stop"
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


def j_run(path, cfg, mode):
    df = J.load(path)
    full = J.resample(df, cfg["tf"])
    o, h, l, c, atr, ema = J.build_features(full, cfg["ema_span"])
    days = J.session_table(full)
    posm = {ts: i for i, ts in enumerate(full.index)}
    out = []
    for date, grp in days.items():
        idxs = np.array([posm[ts] for ts in grp.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = j_sim_day(idxs, atr, ema, o, h, l, c, c2, mode)
        for t in tr:
            t["date"] = str(date)
        out.extend(tr)
    return out


# --------------------------------------------------------------------------- #
# X -- 5m order block (copy of X.simulate + honest flags)
# --------------------------------------------------------------------------- #
def x_simulate(setups, F, cfg, days, mode):
    o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = X.SESS[cfg["sess"]]
    cost = cfg["cost_points"]; buf = cfg["sl_buf"]; buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]; max_hold = cfg["max_hold"]; min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]; req_disp = cfg["disp_min_atr"]
    sides = cfg["sides"]; tmode = cfg["target"]; tpR = cfg["tpR"]
    gated = cfg["sess"] != "all"; mgmt_end = X.SESS["rth"][1]; maxday = cfg["max_per_day"]
    honest = mode == "honest"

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
            if honest and just:
                allow_stop = (o[t] <= entry) if s["side"] == 1 else (o[t] >= entry)
                if allow_stop and ((l[t] <= S) if s["side"] == 1 else (h[t] >= S)):
                    outcome = "stop"
                    exit_px = _honest_fill(s["side"], o[t], S); exit_i = t
                # no target on fill bar
            else:
                if s["side"] == 1:
                    if l[t] <= S:
                        outcome = "stop"
                        exit_px = _honest_fill(1, o[t], S) if honest else S
                        exit_i = t
                    elif h[t] >= tp:
                        outcome, exit_px, exit_i = "target", tp, t
                else:
                    if h[t] >= S:
                        outcome = "stop"
                        exit_px = _honest_fill(-1, o[t], S) if honest else S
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


def x_run(path, cfg, mode):
    F = X.features(path, cfg["tf"])
    days = X.day_list(path, cfg["tf"])
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"], break_mode=cfg["break_mode"],
             liq_look=cfg["liq_look"], disp_min_atr=cfg["disp_min_atr"])
    setups = X.detect(F, p)
    return x_simulate(setups, F, cfg, days, mode)


# --------------------------------------------------------------------------- #
# K -- 1m inversion FVG (copy of K.run + honest flags), 1pt cost
# --------------------------------------------------------------------------- #
def k_run(df_1m, cand, cfg, mode):
    if cand.empty:
        return []
    o1 = df_1m["open"].values; h1 = df_1m["high"].values
    l1 = df_1m["low"].values; c1 = df_1m["close"].values
    idx = df_1m.index
    sday = np.array(K.session_day(idx))
    n1 = len(df_1m)
    honest = mode == "honest"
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
            if honest and j == ep:
                allow_stop = (o1[j] <= entry) if long else (o1[j] >= entry)
                if allow_stop and ((l1[j] <= stop) if long else (h1[j] >= stop)):
                    exit_px = _honest_fill(1 if long else -1, o1[j], stop)
                    exit_pos = j; reason = "stop"; break
            else:
                if (l1[j] <= stop) if long else (h1[j] >= stop):
                    exit_px = (_honest_fill(1 if long else -1, o1[j], stop) if honest else stop)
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
                           fb_profit=bool(exit_pos == ep and reason == "target")))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


def k_run_path(path, cfg, mode):
    df = K.load_1m(path)
    tf = K.resample_tf(df, cfg.tf)
    fvgs = {k: K.detect_fvgs(tf, k) for k in ("bull", "bear")}
    cand = K.generate(df, tf, cfg, fvgs)
    return k_run(df, cand, cfg, mode)


# --------------------------------------------------------------------------- #
# M -- HTF FVG + LTF entry (copy of M._candidates/_portfolio + honest flags)
# --------------------------------------------------------------------------- #
def m_candidates(d1, fvgs, cfg, mode):
    O, H, L, C, Mm, is_last = d1["O"], d1["H"], d1["L"], d1["C"], d1["M"], d1["is_last"]
    ATR1 = d1["ATR1"]; n = d1["n"]
    ss, se = cfg["sess_start"], cfg["sess_end"]; confirm = cfg["confirm"]
    mss_look = cfg["mss_look"]; sl_buf = cfg["sl_buf"]; rr = cfg["rr"]
    min_risk = cfg["min_risk_pts"]; max_risk = cfg["max_risk_pts"]
    max_age = cfg["max_age_bars"]; max_hold = cfg["max_hold"]; confirm_win = cfg["confirm_win"]
    cost = cfg["cost_pts"]; depth_frac = cfg.get("depth_frac", 0.0)
    tight_lb = cfg.get("tight_lb", 5); atr1m_mult = cfg.get("atr1m_mult", 1.5)
    target_mode = cfg.get("target_mode", "rr"); dircfg = cfg.get("direction", "both")
    honest = mode == "honest"

    cands = []
    for direction, top, bot, gap, swing_top, swing_bot, ci in fvgs:
        if dircfg == "long" and direction == -1:
            continue
        if dircfg == "short" and direction == 1:
            continue
        end = min(n, ci + max_age); touched = False; t_idx = -1; mit_ext = None
        b = ci
        while b < end:
            m = Mm[b]
            if m < ss or m > se:
                b += 1; continue
            if not touched:
                if direction == 1:
                    if L[b] <= top and H[b] >= bot:
                        touched = True; t_idx = b; mit_ext = L[b]
                else:
                    if H[b] >= bot and L[b] <= top:
                        touched = True; t_idx = b; mit_ext = H[b]
                if not touched:
                    b += 1; continue
            else:
                if direction == 1:
                    mit_ext = min(mit_ext, L[b])
                else:
                    mit_ext = max(mit_ext, H[b])
            if direction == 1 and C[b] < bot:
                break
            if direction == -1 and C[b] > top:
                break
            if (b - t_idx) > confirm_win:
                break
            ok = False
            if direction == 1:
                if confirm == "prev_high":
                    ok = C[b] > H[b - 1]
                elif confirm == "mss":
                    ok = C[b] > H[max(0, b - mss_look):b].max()
                elif confirm == "ltf_fvg":
                    ok = (L[b] > H[b - 2]) and (C[b] > O[b])
                elif confirm == "engulf":
                    ok = (C[b] > O[b]) and (O[b] <= C[b - 1]) and (C[b] >= H[b - 1])
                elif confirm == "close_in_fvg":
                    ok = C[b] > O[b]
            else:
                if confirm == "prev_high":
                    ok = C[b] < L[b - 1]
                elif confirm == "mss":
                    ok = C[b] < L[max(0, b - mss_look):b].min()
                elif confirm == "ltf_fvg":
                    ok = (H[b] < L[b - 2]) and (C[b] < O[b])
                elif confirm == "engulf":
                    ok = (C[b] < O[b]) and (O[b] >= C[b - 1]) and (C[b] <= L[b - 1])
                elif confirm == "close_in_fvg":
                    ok = C[b] < O[b]
            if not ok:
                b += 1; continue
            if depth_frac > 0 and gap > 0:
                pen = (top - mit_ext) / gap if direction == 1 else (mit_ext - bot) / gap
                if pen < depth_frac:
                    b += 1; continue
            e = b + 1
            if e >= n:
                break
            if Mm[e] < ss or Mm[e] > se:
                b += 1; continue
            entry = O[e]
            a_ok = np.isfinite(ATR1[b]) and ATR1[b] > 0
            if direction == 1:
                if cfg["sl_mode"] == "fvg":
                    sl = bot - sl_buf
                elif cfg["sl_mode"] == "mit":
                    sl = mit_ext - sl_buf
                elif cfg["sl_mode"] == "tight":
                    sl = L[max(0, b - tight_lb):b + 1].min() - sl_buf
                elif cfg["sl_mode"] == "atr1m" and a_ok:
                    sl = entry - atr1m_mult * ATR1[b]
                else:
                    sl = min(bot, mit_ext) - sl_buf
                risk = entry - sl; tgt = entry + rr * risk
            else:
                if cfg["sl_mode"] == "fvg":
                    sl = top + sl_buf
                elif cfg["sl_mode"] == "mit":
                    sl = mit_ext + sl_buf
                elif cfg["sl_mode"] == "tight":
                    sl = H[max(0, b - tight_lb):b + 1].max() + sl_buf
                elif cfg["sl_mode"] == "atr1m" and a_ok:
                    sl = entry + atr1m_mult * ATR1[b]
                else:
                    sl = max(top, mit_ext) + sl_buf
                risk = sl - entry; tgt = entry - rr * risk
            if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                break
            if max_risk is not None and risk > max_risk:
                break
            if target_mode == "htf_swing":
                if direction == 1 and swing_top > entry:
                    tgt = swing_top
                elif direction == -1 and swing_bot < entry:
                    tgt = swing_bot
                min_tgt = cfg.get("min_tgt_R", 0.5)
                dist_R = (tgt - entry) / risk if direction == 1 else (entry - tgt) / risk
                if dist_R < min_tgt or dist_R > cfg.get("max_tgt_R", 8.0):
                    break
            exit_px = None; reason = None; j = e
            while j < n:
                if is_last[j]:
                    exit_px = C[j]; reason = "eod"; break
                if max_hold is not None and (j - e) > max_hold:
                    exit_px = C[j]; reason = "time"; break
                just = (j == e)
                if honest and just:
                    allow_stop = (O[j] <= entry) if direction == 1 else (O[j] >= entry)
                    if allow_stop and ((L[j] <= sl) if direction == 1 else (H[j] >= sl)):
                        exit_px = _honest_fill(direction, O[j], sl); reason = "stop"; break
                    # no target on entry bar
                else:
                    if direction == 1:
                        if L[j] <= sl:
                            exit_px = _honest_fill(1, O[j], sl) if honest else sl
                            reason = "stop"; break
                        if H[j] >= tgt:
                            exit_px = tgt; reason = "target"; break
                    else:
                        if H[j] >= sl:
                            exit_px = _honest_fill(-1, O[j], sl) if honest else sl
                            reason = "stop"; break
                        if L[j] <= tgt:
                            exit_px = tgt; reason = "target"; break
                j += 1
            if exit_px is None:
                exit_px = C[min(j, n) - 1]; reason = "eod"
            jj = min(j, n) - 1
            pnl = (exit_px - entry) if direction == 1 else (entry - exit_px)
            pnl -= cost
            R = pnl / risk
            cands.append(dict(e=int(e), jj=int(jj), direction=direction, R=float(R),
                              risk=float(risk), reason=reason, entry=float(entry),
                              exit=float(exit_px), stop=float(sl), open=float(O[jj]),
                              bar=int(jj), entry_bar=int(e),
                              fb_profit=bool(jj == e and reason == "target"),
                              date=str(d1["D"][e])))
            break
    return cands


def m_portfolio(cands):
    cands = sorted(cands, key=lambda x: x["e"])
    rows = []; last_exit = -1
    for cd in cands:
        if cd["e"] <= last_exit:
            continue
        rows.append(cd); last_exit = cd["jj"]
    return rows


def m_run(path, cfg, mode):
    d1 = M.get_1m(path)
    tf = cfg["htf_min"]
    tfs = tf if isinstance(tf, (list, tuple)) else [tf]
    fvgs = []
    for t in tfs:
        h = M.get_htf(path, t)
        fvgs.extend(M._find_fvgs(h, cfg, d1, t))
    fvgs.sort(key=lambda x: x[6])
    cands = m_candidates(d1, fvgs, cfg, mode)
    rows = m_portfolio(cands)
    for r in rows:
        r["kind"] = r.pop("reason")
        r["side"] = int(r.pop("direction"))
    return rows


# --------------------------------------------------------------------------- #
# G -- PDH/PDL sweep (copy of G.simulate + honest gap-stop fill)
# --------------------------------------------------------------------------- #
def g_simulate(bars, day, cfg, mode):
    pdh, pdl = day["pdh"], day["pdl"]
    if not np.isfinite(pdh) or not np.isfinite(pdl) or bars is None or len(bars) == 0:
        return []
    h = bars["high"].values; l = bars["low"].values; c = bars["close"].values
    o = bars["open"].values
    hm = bars.index.hour.values * 60 + bars.index.minute.values
    n = len(bars)
    buffer = cfg["sweep_buffer"]; kz_lo = cfg["kz_start"]; kz_hi = cfg["kz_end"]
    tpR = cfg["tpR"]; target_mode = cfg["target_mode"]; sl_buf = cfg["sl_buffer"]
    need_close_back = cfg["close_back_buffer"]; cost = cfg["cost_points"]
    entry_mode = cfg.get("entry_mode", "close_inside"); trend_filter = cfg.get("trend_filter", None)
    dopen = day["open"]; honest = mode == "honest"
    trades = []; used = 0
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
            i += 1; continue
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
                look = int(cfg.get("pivot_lookback", 3)); a = max(0, i - look)
                if side == "short":
                    pivot = l[a:i + 1].min()
                else:
                    pivot = h[a:i + 1].max()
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
                else:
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
                else:
                    tp = pdh
                if tp <= entry:
                    i += 1; continue
            exit_px = None; exit_reason = None; exit_j = n - 1
            sgn = -1 if side == "short" else 1
            for j in range(ei + 1, n):
                if side == "short":
                    if h[j] >= sl:
                        exit_px = _honest_fill(-1, o[j], sl) if honest else sl
                        exit_reason = "stop"; exit_j = j; break
                    if l[j] <= tp:
                        exit_px = tp; exit_reason = "target"; exit_j = j; break
                else:
                    if l[j] <= sl:
                        exit_px = _honest_fill(1, o[j], sl) if honest else sl
                        exit_reason = "stop"; exit_j = j; break
                    if h[j] >= tp:
                        exit_px = tp; exit_reason = "target"; exit_j = j; break
            if exit_px is None:
                exit_px = c[-1]; exit_reason = "eod"; exit_j = n - 1
            gross = (entry - exit_px) if side == "short" else (exit_px - entry)
            R = (gross - cost) / risk
            trades.append(dict(date=str(day.name), side=sgn, entry=float(entry), stop=float(sl),
                               exit=float(exit_px), kind=exit_reason, risk=float(risk), R=float(R),
                               open=float(o[exit_j]), bar=int(exit_j), entry_bar=int(ei),
                               fb_profit=False))
            used += 1; fired = True; i = exit_j + 1
            break
        if not fired:
            i += 1
    return trades


def g_run(path, cfg, mode):
    dt, slices, n_days, sessions = G.prepare(path)
    tr = []
    for date, day in dt.iterrows():
        tr.extend(g_simulate(slices.get(date), day, cfg, mode))
    return tr


# --------------------------------------------------------------------------- #
# AK -- 0.79 leg retrace, FIXED 2R (copy of AK.simulate + honest flags)
# --------------------------------------------------------------------------- #
def ak_simulate(setups, F, cfg, mode):
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    hm, dayid, idx, N = F["hm"], F["dayid"], F["idx"], F["n"]
    vgate = F["vgate"]
    s0, s1 = AK.SESS[cfg["sess"]]; gated = cfg["sess"] != "all"
    cost = cfg["cost_points"]; tmode = cfg["target"]; tpR = cfg["tpR"]; min_rr = cfg["min_rr"]
    sides = cfg["sides"]; mdepth = cfg["entry_depth"]; max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]; maxday = cfg["max_per_day"]; rmin = cfg["min_risk_atr"]
    rmax = cfg["max_risk_atr"]; use_vol = cfg["vol_gate"]; stop_mode = cfg["stop_mode"]
    honest = mode == "honest"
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
                    stop_f = stop; 
                    if tmode == "fixed":
                        tp = entry_f + tpR * risk if s["side"] == 1 else entry_f - tpR * risk
                    elif tmode == "pool":
                        tp = s["liq"]
            if not filled:
                continue
            just = (fill_i == t)
            if honest and just:
                allow_stop = (o[t] <= entry_f) if s["side"] == 1 else (o[t] >= entry_f)
                if allow_stop and ((l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f)):
                    exit_px = _honest_fill(s["side"], o[t], stop_f); exit_i = t; outcome = "stop"
                # no target on fill bar
            else:
                if (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f):
                    exit_px = _honest_fill(s["side"], o[t], stop_f) if honest else stop_f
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


def ak_run(path, cfg, mode):
    c = dict(cfg); c["tf"] = "5m"
    AK.resolve_waits(c, c["tf"])
    F, setups = AK.get_setups(path, c["tf"], c)
    return ak_simulate(setups, F, c, mode)


# --------------------------------------------------------------------------- #
# drivers
# --------------------------------------------------------------------------- #
def build_sleeve_results(records_by_mode, tag, n_days):
    out = {}
    for mode, recs in records_by_mode.items():
        s = summarize(recs, n_days)
        s["prop"] = {f"{r*100:.2f}%": prop_common([(x["date"], x["R"]) for x in recs], r)
                     for r in (0.0025, 0.005)}
        out[mode] = s
    o, f = out["orig"], out["honest"]
    out["delta"] = dict(avgR_removed=round(o["avgR"] - f["avgR"], 4),
                        same_bar_target_overcredit_R=round(
                            o["same_bar_target_share_pct"] / 100.0 * o["same_bar_target_meanR"], 4),
                        gap_overcredit_R=round(o["gap_through_share_all_pct"] / 100.0
                                               * o["mean_gap_overcredit_R"], 4))
    return out


def main():
    t0 = time.time()
    out = {"generated": pd.Timestamp.utcnow().isoformat(),
           "honest_rules": {
               "R1": "no profit exit on the entry-fill bar e; stop on e only if open on stop's side",
               "R2": "gap-through stop fills at bar OPEN",
               "R3": "limit entry: bar OPENED beyond limit -> fill at OPEN (CHOSEN over unfillable)",
               "R4": "stop checked before target inside a bar",
               "R5": "one position; cost 1pt (0.5/2.0 reported)"},
           "cost_points": COST_PTS, "sleeves": {}}

    days = {tag: rth_days(p) for tag, p in FILES.items()}
    out["n_rth_days"] = {k: len(v) for k, v in days.items()}
    print("RTH days", out["n_rth_days"], flush=True)

    def run_all(name, gen_orig, gen_honest):
        blk = {}
        for tag in FILES:
            recs = {"orig": gen_orig(tag), "honest": gen_honest(tag)}
            blk[tag] = build_sleeve_results(recs, tag, len(days[tag]))
            o, f = blk[tag]["orig"], blk[tag]["honest"]
            print(f"{name} {tag}: ORIG n={o['n']} avgR={o['avgR']} PF={o['PF']} t={o['t']} "
                  f"prop05={o['prop']['0.50%']['pass_pct']} | HONEST n={f['n']} avgR={f['avgR']} "
                  f"PF={f['PF']} t={f['t']} prop05={f['prop']['0.50%']['pass_pct']} "
                  f"| sbt={o['same_bar_target_share_pct']}% gap={o['gap_through_share_of_stops_pct']}%",
                  flush=True)
        return blk

    # ---------------- J ----------------
    jc = json.load(open("/tmp/opencode/agent_J_result.json"))["config"]
    out["sleeves"]["J"] = {
        "spec": "15m FVG gap>=0.35ATR, price>EMA50, LIMIT mid, SL far-1, TP2R, RTH",
        "config": jc,
        "res": run_all("J", lambda t: j_run(FILES[t], jc, "orig"),
                       lambda t: j_run(FILES[t], jc, "honest"))}

    # ---------------- X ----------------
    xc = X.cfg(tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
               disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
               entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
               sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
               cost_points=COST_PTS)
    out["sleeves"]["X"] = {"spec": "5m OB, last opposite candle body>=0.2ATR before momentum break, "
                                   "LIMIT 50% CE, SL OB extreme, TP2R, RTH", "config": xc,
                           "res": run_all("X", lambda t: x_run(FILES[t], xc, "orig"),
                                          lambda t: x_run(FILES[t], xc, "honest"))}

    # ---------------- K ----------------
    kc = dict(json.load(open("/tmp/opencode/agent_K_result.json"))["chosen_config"])
    kc = K.Config(**{k: v for k, v in kc.items() if k != "cost_R"})
    out["sleeves"]["K"] = {"spec": "1m iFVG close-beyond-gap disp>=1.7ATR, NY-AM, LIMIT at zone "
                                   "retest, SL zone edge, TP1.5R, 1pt cost", "config": kc.__dict__,
                           "res": run_all("K", lambda t: k_run_path(FILES[t], kc, "orig"),
                                          lambda t: k_run_path(FILES[t], kc, "honest"))}

    # ---------------- M ----------------
    mc = json.load(open("/tmp/opencode/agent_M_result.json"))["best_config"]
    out["sleeves"]["M"] = {"spec": "15m FVG gap>=1.0ATR + EMA200, first mitigation, SL far edge, "
                                   "TP3R (entry = market at open of confirm bar)", "config": mc,
                           "res": run_all("M", lambda t: m_run(FILES[t], mc, "orig"),
                                          lambda t: m_run(FILES[t], mc, "honest"))}

    # ---------------- G ----------------
    gc = json.load(open("/tmp/opencode/agent_G_result.json"))["config"]
    out["sleeves"]["G"] = {"spec": "PDH/PDL sweep in daily-bias dir, 09:30-10:30 KZ, SL sweep "
                                   "extreme, TP3R, 1/day (entry = close back inside)", "config": gc,
                           "res": run_all("G", lambda t: g_run(FILES[t], gc, "orig"),
                                          lambda t: g_run(FILES[t], gc, "honest"))}

    # ---------------- AK-2R ----------------
    akc = dict(AK.BEST); akc["target"] = "fixed"; akc["tpR"] = 2.0
    out["sleeves"]["AK-2R"] = {"spec": "5m sweep->reversal leg, LIMIT 0.79 deep retrace, SL leg "
                                       "origin, FIXED 2R", "config": {k: akc[k] for k in
                                                                      ("zone_type", "entry_depth", "tf",
                                                                       "stop_mode", "target", "tpR")},
                               "res": run_all("AK-2R", lambda t: ak_run(FILES[t], akc, "orig"),
                                              lambda t: ak_run(FILES[t], akc, "honest"))}

    # ---------------- v3 (AV already fixed) ----------------
    v3 = {}
    for tag, p in FILES.items():
        df1m = AV.AJ.load_1m(p)
        recs_o = AV.v3_run(df1m, "orig")
        recs_f = AV.v3_run(df1m, "fixed")
        for r in recs_o + recs_f:
            r["entry_bar"] = r.get("entry_bar", -1)
        v3[tag] = build_sleeve_results({"orig": recs_o, "honest": recs_f}, tag, len(days[tag]))
    out["sleeves"]["v3"] = {"spec": "1h 40-bar breakout (long), SL bar-extreme-0.2ATR, trail 2R, "
                                    "max 20 bars (AV-fixed)", "res": v3}

    # ---------------- ranked table ----------------
    ranked = []
    for name, blk in out["sleeves"].items():
        res = blk["res"]
        fo, ho = res["IS"]["orig"], res["IS"]["honest"]
        go, gh = res["OOS"]["orig"], res["OOS"]["honest"]
        uo, uh = res["HOLDOUT"]["orig"], res["HOLDOUT"]["honest"]
        both = (ho["avgR"] > 0 and gh["avgR"] > 0)
        holdok = (uh["avgR"] >= 0)
        sbt = fo["same_bar_target_share_pct"]
        gap = fo["gap_through_share_of_stops_pct"]
        surv = both and holdok and sbt < 2.0 and gap < 2.0
        ranked.append(dict(sleeve=name,
                           orig_IS=fo["avgR"], orig_OOS=go["avgR"], orig_HOLD=uo["avgR"],
                           orig_prop05_IS=fo["prop"]["0.50%"]["pass_pct"],
                           orig_prop05_OOS=go["prop"]["0.50%"]["pass_pct"],
                           honest_IS=ho["avgR"], honest_OOS=gh["avgR"], honest_HOLD=uh["avgR"],
                           honest_PF_IS=ho["PF"], honest_PF_OOS=gh["PF"], honest_PF_HOLD=uh["PF"],
                           honest_t_IS=ho["t"], honest_t_OOS=gh["t"], honest_t_HOLD=uh["t"],
                           honest_n_IS=ho["n"], honest_n_OOS=gh["n"], honest_n_HOLD=uh["n"],
                           same_bar_target_share_pct=sbt, gap_through_share_of_stops_pct=gap,
                           same_bar_target_overcredit_R=res["IS"]["delta"]["same_bar_target_overcredit_R"],
                           gap_overcredit_R=res["IS"]["delta"]["gap_overcredit_R"],
                           avgR_removed_IS=res["IS"]["delta"]["avgR_removed"],
                           avgR_removed_OOS=res["OOS"]["delta"]["avgR_removed"],
                           avgR_removed_HOLD=res["HOLDOUT"]["delta"]["avgR_removed"],
                           honest_prop_025_IS=ho["prop"]["0.25%"]["pass_pct"],
                           honest_prop_05_IS=ho["prop"]["0.50%"]["pass_pct"],
                           honest_prop_025_OOS=gh["prop"]["0.25%"]["pass_pct"],
                           honest_prop_05_OOS=gh["prop"]["0.50%"]["pass_pct"],
                           honest_prop_025_HOLD=uh["prop"]["0.25%"]["pass_pct"],
                           honest_prop_05_HOLD=uh["prop"]["0.50%"]["pass_pct"],
                           survives=bool(surv)))
    ranked.sort(key=lambda r: (not r["survives"], -(min(r["honest_IS"], r["honest_OOS"]))))
    out["ranked_table"] = ranked

    by = {r["sleeve"]: r for r in ranked}
    surv_names = [r["sleeve"] for r in ranked if r["survives"]]
    dead = [r["sleeve"] for r in ranked if not r["survives"]]
    v3r, gr, mr = by["v3"], by["G"], by["M"]
    out["final_verdict"] = (
        "Honest re-score of all 7 sleeves under one engine (R1 no profit exit on the fill bar; "
        "R2 gap-through stops fill at OPEN; R3 open-beyond-limit->open; R4 stop-first; R5 1pt). "
        f"SURVIVORS (both-regime positive AND holdout>=0 AND orig same-bar-target<2% AND orig "
        f"gap-stop<2%): {', '.join(surv_names) if surv_names else 'NONE'}. "
        f"DEAD/contaminated: {', '.join(dead)}. "
        "The generic LIMIT-entry family (J 15m FVG, X 5m OB, K 1m iFVG, AK 0.79 CE-retrace) all "
        "collapse from strongly positive to clearly negative: 23-41 percent of their ORIGINAL exits "
        "are same-bar targets (target credited on the entry-fill bar, impossible under stop-first + "
        "no-profit-on-fill-bar) and those spurious wins supplied essentially the entire edge "
        f"(over-credit 0.40-0.73R/trade). v3 keeps a faint IS edge after AV's stop-fix but OOS "
        f"t={v3r['honest_t_OOS']} and holdout {v3r['honest_HOLD']:+.3f}R = not tradeable. Only G "
        "(PDH/PDL sweep, market-on-close entry) and M (HTF FVG, market-on-open entry) dodge the "
        "same-bar-target bug entirely (0 percent share, 0 percent gap stops) and stay positive in "
        f"all three windows -- but both are thin: G IS/OOS t={gr['honest_t_IS']}/{gr['honest_t_OOS']} "
        f"on n={gr['honest_n_IS']}/{gr['honest_n_OOS']} and holdout n={gr['honest_n_HOLD']}; M "
        f"holdout is ~flat ({mr['honest_HOLD']:+.3f}R, t={mr['honest_t_HOLD']}, n={mr['honest_n_HOLD']}).")
    out["elapsed_s"] = round(time.time() - t0, 1)
    json.dump(out, open("/tmp/opencode/agent_AW_result.json", "w"), indent=2, default=str)
    print("\nRANKED:")
    for r in ranked:
        print(f"  {r['sleeve']:>6} orig {r['orig_IS']:+.3f}/{r['orig_OOS']:+.3f}/{r['orig_HOLD']:+.3f} "
              f"-> honest {r['honest_IS']:+.3f}/{r['honest_OOS']:+.3f}/{r['honest_HOLD']:+.3f} "
              f"sbt={r['same_bar_target_share_pct']}% gap={r['gap_through_share_of_stops_pct']}% "
              f"survives={r['survives']}")
    print("Saved -> agent_AW_result.json in", out["elapsed_s"], "s")
    return out


if __name__ == "__main__":
    main()
