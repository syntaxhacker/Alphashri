#!/usr/bin/env python
"""
Agent AR -- ADVERSARIAL VERIFIER for agent AH's headline.

Claim under test (agent AH): 3m FVG-continuation + vol-regime gate (ATR(14) >
0.66-quantile of prior ~10 sessions) + causal daily-loss brake (-2.5R):
  IS  4.13/d win46.8% +0.289R PF1.49 t8.4   (NQ 1m 2025-01..2026-10)
  OOS 4.52/d win48.2% +0.286R PF1.48 t10.3  (NQ 1m 2022-01..2024-07)
  prop 0.5% pass 82/77%, 0 daily-limit fails, 22/22 perturbations.

This script:
 1. reproduces AH exactly (import its engine)
 2. cost + slippage realism sweep  (0.5/1/1.5/2/3 pt, slip 0/.25/.5/1)
 3. fill realism (touch vs trade-THROUGH-the-mid by k ticks)
 4. overlap/competition: 1-per-signal / 1-at-a-time / max-concurrent=2
 5. data snooping: same-freq random placebo, shuffled-forward-return null,
    5-fold time-split stationarity
 6. vol-gate causality: strict bar-by-bar re-derivation + peek check
 7. daily-brake necessity & threshold robustness (-1.5/-2/-2.5/-3/-4) + curve-fit
All outputs -> /tmp/opencode/agent_AR_result.json
"""
import json
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode")
import agent_AH_fvg_plus as A  # noqa: E402

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl", "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}
RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
TF_MIN = {"3m": 3, "5m": 5, "10m": 10, "15m": 15, "30m": 30}
RULES = {"3m": "3min", "5m": "5min", "10m": "10min", "15m": "15min", "30m": "30min"}

BEST = dict(tf="3m", vol_gate=True, daily_stop_R=2.5)

# ------------------------------------------------------------------ features
_FC = {}


def features(path, tf, ema_span=50, vol_q=0.66, vol_win_sessions=10.0):
    key = (path, tf, ema_span, vol_q, vol_win_sessions)
    if key in _FC:
        return _FC[key]
    df = A.load(path)
    full = A.resample(df, tf)
    vol_win = max(30, int(round(vol_win_sessions * 390.0 / TF_MIN[tf])))
    o = full["open"].values.astype(float)
    h = full["high"].values.astype(float)
    l = full["low"].values.astype(float)
    c = full["close"].values.astype(float)
    pc = np.empty_like(c); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1)
    atr_v = atr.values
    q66 = atr.rolling(vol_win, min_periods=max(20, vol_win // 5)).quantile(vol_q).shift(1).values
    ema = pd.Series(c).ewm(span=ema_span, adjust=False).mean().values
    idx = full.index
    tod = idx.hour.values * 60 + idx.minute.values
    out = dict(full=full, o=o, h=h, l=l, c=c, atr=atr_v, q66=q66, ema=ema, tod=tod, vol_win=vol_win)
    _FC[key] = out
    return out


# ------------------------------------------------------------------ sim (generalized)
def sim_day(idx, o, h, l, c, atr, ema, q66, tod, cfg, rng=None):
    """
    Generalized AH engine. Baseline = max_concurrent 1, clear_on_fill True,
    through_ticks 0, slip_pts 0, cost_points 1 -> must match A.sim_day exactly.
    """
    n = len(idx)
    O, H, L, C = o[idx], h[idx], l[idx], c[idx]
    ATR, EMA, Q66, TOD = atr[idx], ema[idx], q66[idx], tod[idx]

    cost = cfg["cost_points"]
    slip = cfg.get("slip_pts", 0.0)
    tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]
    entry_frac = cfg["entry_frac"]
    min_gap = cfg["min_gap_atr"]
    max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]
    context = cfg["context"]
    use_vol = cfg["vol_gate"]
    max_trades = cfg["max_trades_day"]
    daily_stop_R = cfg["daily_stop_R"]
    max_wait = cfg["max_wait"]
    min_bars_left = cfg["min_bars_left"]
    through = cfg.get("through_ticks", 0.0)
    max_conc = cfg.get("max_concurrent", 1)
    clear_on_fill = cfg.get("clear_on_fill", True)
    day_open = cfg["_day_open"]
    random_entry = cfg.get("random_entry", False)
    rand_counts = cfg.get("rand_counts", None)  # per-day n entries for placebo

    def ctx_up(k):
        return C[k] > EMA[k]

    trades = []
    opens = []
    pending = []
    halted = False
    k = 0

    if random_entry:
        if rand_counts is not None:
            m = int(rand_counts)
            kk = rng.choice(n, size=min(m, n), replace=False) if n > 0 else []
        else:
            kk = rng.choice(n, size=rng.poisson(cfg.get("rand_tpd", 1.0)), replace=False) if n > 0 else []
        for k in np.sort(kk):
            if k + 1 >= n:
                continue
            side = "long" if rng.random() < 0.5 else "short"
            entry = C[k]
            risk0 = ATR[k] if np.isfinite(ATR[k]) and ATR[k] > 0 else None
            if risk0 is None:
                continue
            sl = entry - risk0 if side == "long" else entry + risk0
            tp = entry + tpR * risk0 if side == "long" else entry - tpR * risk0
            j, px, why = k + 1, None, None
            while j < n:
                if side == "long":
                    if L[j] <= sl: px, why = sl, "stop"
                    elif H[j] >= tp: px, why = tp, "target"
                else:
                    if H[j] >= sl: px, why = sl, "stop"
                    elif L[j] <= tp: px, why = tp, "target"
                if px is not None: break
                j += 1
            if px is None: px, why, j = C[n - 1], "eod", n - 1
            gross = (px - entry) if side == "long" else (entry - px)
            eff_entry = entry + slip if side == "long" else entry - slip
            risk_u = (eff_entry - sl) if side == "long" else (sl - eff_entry)
            trades.append(dict(side=side, entry=entry, exit=px, reason=why,
                               R=(gross - cost - 2 * slip) / risk_u, bar=j))
        return trades

    while k < n:
        # ---- causal daily-loss brake (closed trades only) ----
        if not halted and daily_stop_R < 900:
            if sum(t["R"] for t in trades) <= -daily_stop_R:
                halted = True
                pending = []
        # ---- manage open positions ----
        had_open = len(opens) > 0
        if had_open:
            still = []
            for pos in opens:
                px, why = None, None
                if pos["side"] == "long":
                    if L[k] <= pos["sl"]: px, why = pos["sl"], "stop"
                    elif H[k] >= pos["tp"]: px, why = pos["tp"], "target"
                else:
                    if H[k] >= pos["sl"]: px, why = pos["sl"], "stop"
                    elif L[k] <= pos["tp"]: px, why = pos["tp"], "target"
                if px is not None:
                    gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                    eff_entry = pos["entry"] + slip if pos["side"] == "long" else pos["entry"] - slip
                    risk_u = (eff_entry - pos["sl"]) if pos["side"] == "long" else (pos["sl"] - eff_entry)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost - 2 * slip) / risk_u, "bar": k})
                else:
                    still.append(pos)
            opens = still
            # AH baseline (max_conc==1) manages then skips the rest of the bar even
            # if the position just closed; replicate exactly.
            if max_conc == 1 or len(opens) >= max_conc:
                k += 1
                continue

        # ---- update touch counters ----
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

        # ---- fill pending orders (limit; THROUGH = require penetration by `through`) ----
        filled = None
        for od in pending:
            if k > od["born"] + max_wait:
                continue
            if od["touches"] < od["min_touch"]:
                continue
            if len(opens) >= max_conc:
                break
            if od["side"] == "long":
                if L[k] <= od["entry"] - through:
                    fill = min(O[k], od["entry"]) if O[k] <= od["entry"] else od["entry"]
                    filled = (od, fill); break
            else:
                if H[k] >= od["entry"] + through:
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
                if od["side"] == "long":
                    if L[k] <= sl: px, why = sl, "stop"
                    elif H[k] >= tp: px, why = tp, "target"
                else:
                    if H[k] >= sl: px, why = sl, "stop"
                    elif L[k] <= tp: px, why = tp, "target"
                pos = dict(od); pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending.remove(od)
                if clear_on_fill:
                    pending = []
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    eff_entry = entry + slip if od["side"] == "long" else entry - slip
                    risk_u = (eff_entry - sl) if od["side"] == "long" else (sl - eff_entry)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost - 2 * slip) / risk_u, "bar": k})
                else:
                    opens.append(pos)
            k += 1
            continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]

        # ---- detect new FVG (causal, confirmed at close of bar k) ----
        if (k >= 2 and (n - k) >= min_bars_left and len(trades) < max_trades
                and not halted and len(opens) < max_conc):
            a, d = k - 2, k
            bull = L[d] > H[a]
            bear = H[d] < L[a]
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
                        if ok:
                            entry = zhi - entry_frac * gap if bull else zlo + entry_frac * gap
                            sl = (zlo - sl_buf) if bull else (zhi + sl_buf)
                            if (entry > sl) if bull else (entry < sl):
                                pending.append(dict(side=side, entry=entry, sl=sl, zlo=zlo, zhi=zhi,
                                                    born=k, touches=0, _in=False, min_touch=1))
        k += 1

    # EOD flat
    for pos in opens:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        eff_entry = pos["entry"] + slip if pos["side"] == "long" else pos["entry"] - slip
        risk_u = (eff_entry - pos["sl"]) if pos["side"] == "long" else (pos["sl"] - eff_entry)
        trades.append({**pos, "exit": px, "reason": "eod",
                       "R": (gross - cost - 2 * slip) / risk_u, "bar": n - 1})
    return trades


def run_ext(path, cfg):
    tf = cfg["tf"]
    F = features(path, tf, cfg["ema_span"], cfg.get("vol_q", 0.66), cfg["vol_win_sessions"])
    full = F["full"]
    days = A.session_table(full)
    posmap = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    seed = cfg.get("seed", 12345)
    for date, g in days.items():
        idxs = np.array([posmap[ts] for ts in g.index])
        c2 = dict(cfg)
        c2["_day_open"] = float(F["o"][idxs[0]])
        rng = np.random.default_rng(seed + int(date.toordinal())) if cfg.get("random_entry") else None
        tr = sim_day(idxs, F["o"], F["h"], F["l"], F["c"], F["atr"], F["ema"], F["q66"], F["tod"], c2, rng)
        for t in tr:
            t["date"] = str(date)
        all_tr.extend(tr)
    return all_tr, len(days)


def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades])
    wins, losses = R[R > 0], R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12) if len(R) > 2 else 0.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 3),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 4),
                PF=round(float(pf), 2), Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(float(t), 2))


def daily_t(R, dates):
    """t-stat of the per-day mean R (accounts for intraday clustering)."""
    s = pd.Series(R, index=dates).groupby(level=0).sum()
    if len(s) < 3:
        return 0.0, len(s)
    return float(s.mean() / (s.std(ddof=1) / np.sqrt(len(s)))), len(s)


def base_cfg(**over):
    c = dict(A.BASE)
    c.update(BEST)
    c.update(over)
    return c


# ------------------------------------------------------------------ main
def main():
    t0 = time.time()
    out = {}

    # ---------- 0. exact reproduction via AH's own engine ----------
    rep = {}
    for tag, path in A.FILES.items():
        tr, nd = A.run(path, dict(base_cfg()))
        rep[tag] = A.metrics(tr, nd)
    out["reproduce"] = rep
    print("REPRODUCE", json.dumps(rep))

    # ---------- risk distribution ----------
    cfg = base_cfg()
    tr_in, nd_in = run_ext(FILES["in"], cfg)
    tr_oos, nd_oos = run_ext(FILES["oos"], cfg)
    checks = {}
    for tag, tr in (("in", tr_in), ("oos", tr_oos)):
        risk = np.array([t["risk"] for t in tr])
        checks[tag] = dict(median_risk_pt=round(float(np.median(risk)), 2),
                           mean_risk_pt=round(float(risk.mean()), 2),
                           p10=round(float(np.percentile(risk, 10)), 2),
                           p90=round(float(np.percentile(risk, 90)), 2))
        R = np.array([t["R"] for t in tr]); d = [t["date"] for t in tr]
        dt, nd = daily_t(R, d)
        checks[tag]["daily_t"] = round(dt, 2)
        checks[tag]["n_days"] = nd
        checks[tag]["avgR"] = round(float(R.mean()), 4)
    out["risk_stats"] = checks
    print("RISK", json.dumps(checks))

    # ---------- 2. cost + slippage ----------
    cost_rows = []
    for tag, path in FILES.items():
        for cost in (0.5, 1.0, 1.5, 2.0, 3.0):
            for slip in (0.0, 0.25, 0.5, 1.0):
                c = base_cfg(cost_points=cost, slip_pts=slip)
                tr, nd = run_ext(path, c)
                m = metrics(tr, nd)
                cost_rows.append(dict(dataset=tag, cost=cost, slip=slip,
                                      total_rt=cost + 2 * slip, **m))
    out["cost_slip"] = cost_rows
    # break-even cost (slip=0)
    be = {}
    for tag, path in FILES.items():
        prev = None
        for cost in np.arange(0.5, 6.01, 0.5):
            c = base_cfg(cost_points=float(cost))
            tr, nd = run_ext(path, c)
            a = metrics(tr, nd)["avgR"]
            if prev is not None and prev > 0 >= a:
                # linear interp
                be[tag] = round(float(cost - 0.5) + (prev / (prev - a)) * 0.5, 2)
            prev = a
        # also with 0.5pt slippage/fill
        prev = None
        for cost in np.arange(0.0, 6.01, 0.5):
            c = base_cfg(cost_points=float(cost), slip_pts=0.5)
            tr, nd = run_ext(path, c)
            a = metrics(tr, nd)["avgR"]
            if prev is not None and prev > 0 >= a:
                be[tag + "_slip0.5"] = round(float(cost - 0.5) + (prev / (prev - a)) * 0.5, 2)
            prev = a
    out["breakeven_cost_pt"] = be
    print("BREAKEVEN", json.dumps(be))

    # ---------- 3. fill realism (trade THROUGH the mid) ----------
    fill_rows = []
    for tag, path in FILES.items():
        for th in (0.0, 0.25, 0.5, 1.0, 2.0):
            c = base_cfg(through_ticks=th)
            tr, nd = run_ext(path, c)
            m = metrics(tr, nd)
            fill_rows.append(dict(dataset=tag, through_pt=th, **m))
    out["fill_through"] = fill_rows

    # ---------- 4. overlap / competition ----------
    conc_rows = []
    for tag, path in FILES.items():
        for name, over in (
            ("one_at_a_time(maxconc1)", dict(max_concurrent=1, clear_on_fill=True)),
            ("maxconc2", dict(max_concurrent=2, clear_on_fill=False)),
            ("one_per_signal(maxconc999)", dict(max_concurrent=999, clear_on_fill=False)),
        ):
            c = base_cfg(**over)
            tr, nd = run_ext(path, c)
            m = metrics(tr, nd)
            R = np.array([t["R"] for t in tr]); d = [t["date"] for t in tr]
            dt, _ = daily_t(R, d)
            conc_rows.append(dict(dataset=tag, mode=name, daily_t=round(dt, 2), **m))
    out["overlap"] = conc_rows

    # ---------- 5a. same-frequency random placebo (matched count & slip) ----------
    import collections
    placebo = {}
    for tag, path in FILES.items():
        # observed per-day trade counts with best cfg
        c = base_cfg()
        tr, nd = run_ext(path, c)
        cnt = collections.Counter(t["date"] for t in tr)
        # map date->count for placebo; build a cfg with random_entry
        F = features(path, "3m", 50, 0.66, 10.0)
        days = A.session_table(F["full"])
        posmap = {ts: i for i, ts in enumerate(F["full"].index)}
        rs = []
        for seed in range(20):
            allp = []
            for date, g in days.items():
                idxs = np.array([posmap[ts] for ts in g.index])
                c2 = base_cfg(random_entry=True, rand_counts=cnt.get(str(date), 0), seed=seed,
                              cost_points=1.0, slip_pts=0.0)
                c2["_day_open"] = float(F["o"][idxs[0]])
                rng = np.random.default_rng(seed * 7919 + int(date.toordinal()))
                trp = sim_day(idxs, F["o"], F["h"], F["l"], F["c"], F["atr"], F["ema"],
                              F["q66"], F["tod"], c2, rng)
                allp.extend(trp)
            mm = metrics(allp, len(days))
            rs.append(mm["avgR"])
        placebo[tag] = dict(real_avgR=metrics(tr, nd)["avgR"], placebo_mean=round(float(np.mean(rs)), 4),
                            placebo_std=round(float(np.std(rs)), 4),
                            placebo_min=round(float(np.min(rs)), 4),
                            placebo_max=round(float(np.max(rs)), 4),
                            real_percentile=round(float((np.array(rs) < metrics(tr, nd)["avgR"]).mean() * 100), 1))
    out["placebo_random"] = placebo
    print("PLACEBO", json.dumps(placebo))

    # ---------- 5b. shuffled-forward-return null (block bootstrap daily) ----------
    boot = {}
    for tag, path in FILES.items():
        c = base_cfg()
        tr, nd = run_ext(path, c)
        R = np.array([t["R"] for t in tr]); d = np.array([t["date"] for t in tr])
        s = pd.Series(R, index=d).groupby(level=0).sum().values
        rng = np.random.default_rng(42)
        means = []
        for _ in range(2000):
            idx = rng.integers(0, len(s), len(s))
            means.append(s[idx].mean())
        means = np.array(means)
        boot[tag] = dict(obs_daily_mean=round(float(s.mean()), 4),
                         ci_lo=round(float(np.percentile(means, 2.5)), 4),
                         ci_hi=round(float(np.percentile(means, 97.5)), 4),
                         frac_le0=round(float((means <= 0).mean()), 4))
    out["block_bootstrap_daily"] = boot

    # ---------- 5c. 5-fold time split ----------
    folds = {}
    for tag, path in FILES.items():
        F = features(path, "3m", 50, 0.66, 10.0)
        sess = [str(d) for d in A.session_table(F["full"]).keys()]
        c = base_cfg()
        tr, nd = run_ext(path, c)
        fs = []
        edges = np.linspace(0, len(sess), 6).astype(int)
        for i in range(5):
            sub = set(sess[edges[i]:edges[i + 1]])
            tsub = [t for t in tr if t["date"] in sub]
            m = metrics(tsub, max(1, len(sub)))
            fs.append(dict(fold=i + 1, n=m["n"], avgR=m["avgR"], PF=m["PF"], win=m["win"]))
        folds[tag] = fs
    out["folds5"] = folds

    # ---------- 6. vol-gate causality ----------
    vg = {}
    for tag, path in FILES.items():
        c = base_cfg()
        tr_g, nd = run_ext(path, c)
        c2 = base_cfg(vol_gate=False)
        tr_n, nd2 = run_ext(path, c2)
        mg, mn = metrics(tr_g, nd), metrics(tr_n, nd)
        # strict bar-by-bar causality proof: q66[p] must equal the 0.66-quantile of
        # atr strictly BEFORE p (window atr[p-win:p]) -> no future bar can affect it.
        F = features(path, "3m", 50, 0.66, 10.0)
        atr = pd.Series(F["atr"]).values
        win = F["vol_win"]
        q66_ref = F["q66"]
        rng = np.random.default_rng(0)
        pos = rng.integers(win, len(atr) - 1, 400)
        maxdiff = 0.0
        for p in pos:
            direct = np.quantile(atr[p - win:p], 0.66)
            if np.isfinite(direct) and np.isfinite(q66_ref[p]):
                maxdiff = max(maxdiff, abs(direct - q66_ref[p]))
        vg[tag] = dict(vol_on_avgR=mg["avgR"], vol_on_tpd=mg["tpd"],
                       vol_off_avgR=mn["avgR"], vol_off_tpd=mn["tpd"],
                       vol_on_PF=mg["PF"], vol_off_PF=mn["PF"],
                       q66_max_abs_diff_truncated=round(float(maxdiff), 10),
                       frac_of_bars_gated=round(float(np.mean(
                           np.isfinite(q66_ref) & (atr <= q66_ref))), 3))
    # vol_q sweep (curve-fit check)
    vq = {}
    for tag, path in FILES.items():
        rows = []
        for q in (0.0, 0.33, 0.5, 0.66, 0.8, 0.9):
            c = base_cfg(vol_q=q)
            tr, nd = run_ext(path, c)
            rows.append(dict(q=q, **metrics(tr, nd)))
        vq[tag] = rows
    out["vol_gate"] = vg
    out["vol_q_sweep"] = vq

    # ---------- 7. daily brake necessity & threshold ----------
    brake = {}
    for tag, path in FILES.items():
        rows = []
        for b in (999.0, 4.0, 3.0, 2.5, 2.0, 1.5):
            c = base_cfg(daily_stop_R=b)
            tr, nd = run_ext(path, c)
            m = metrics(tr, nd)
            R = np.array([t["R"] for t in tr]); d = np.array([t["date"] for t in tr])
            s = pd.Series(R, index=d).groupby(level=0).sum()
            rows.append(dict(brake=("off" if b > 900 else b), **m,
                             daily_t=round(float(s.mean() / (s.std(ddof=1) / np.sqrt(len(s)))), 2),
                             worst_day_R=round(float(s.min()), 2),
                             n_fail_days=round(float((s <= -4).mean() * 100), 1)))
        brake[tag] = rows
    out["daily_brake"] = brake

    out["elapsed_s"] = round(time.time() - t0, 1)
    json.dump(out, open("/tmp/opencode/agent_AR_result.json", "w"), indent=2,
              default=lambda o: o.item() if hasattr(o, "item") else str(o))
    print("Saved -> agent_AR_result.json in", out["elapsed_s"], "s")
    return out


if __name__ == "__main__":
    main()
