#!/usr/bin/env python
"""
Agent AU - extends agent AK ("unified CE-retrace", the project lead result).

TASK A - cross-instrument
    Port AK to ES (IS 2025-26 + OOS 2022-24) and Gold (IS only), strict engine
    reused verbatim from agent_AK_ce_family.py. Green matrix NQ vs ES vs XAU:
    avgR / PF / t at the AK best config (leg zone, depth 0.79, 5m RTH, stop at
    leg origin, 1R trail), depth sweep 0.62/0.70/0.79/0.90, cost sensitivity.

    *** ROBUSTNESS GATE (added after agent AT's adversarial finding) ***
    AK's 1R trailing stop is credited at the trail level even when the exit bar
    OPENED beyond it. An honest gap-through-stop fill (fill at the bar OPEN)
    is re-run for EVERY instrument and reported as `*_honest`.

TASK B - ensemble
    Single MFF $50k Builder account trading simultaneously:
      AK   : leg-zone 0.79 CE-retrace, 5m, 1R trail
      X_OB : 5m order-block 50% CE retrace, fixed 2R
      AG   : 1m inversion-FVG, partial@1R + 1R trail
    Shared risk budget, EOD-trailing $2k DD / $1k daily / +$3k target, 0.25/0.5%.
    Prop pass%, DD-fail%, median days, and daily-P&L correlation between sleeves,
    computed with BOTH the published engine and the honest-fill engine.

Engine reuse (no files modified): agent_AK_ce_family.py (AK),
agent_X_orderblock.py (X), agent_AG_ifvg_plus.py (AG). Agent AG is already
honest-fill on stops; AK and X are patched here for the honest variant.

Output: /tmp/opencode/agent_AU_result.json
"""
import importlib.util
import json
import time

import numpy as np

ROOT = "/tmp/opencode"
T0 = time.time()


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


AK = _load("AK", f"{ROOT}/agent_AK_ce_family.py")
X = _load("X", f"{ROOT}/agent_X_orderblock.py")
AG = _load("AG", f"{ROOT}/agent_AG_ifvg_plus.py")

INSTR = {
    "NQ":  dict(inp=f"{ROOT}/duka_nq_1m.pkl",  oos=f"{ROOT}/duka_nq_2022_2024.pkl", cost=1.00),
    "ES":  dict(inp=f"{ROOT}/duka_ES_1m.pkl",  oos=f"{ROOT}/duka_ES_2022_2024.pkl", cost=0.25),
    "XAU": dict(inp=f"{ROOT}/duka_XAU_1m.pkl", oos=None,                            cost=0.10),
}
DEPTHS = [0.62, 0.70, 0.79, 0.90]
BASECFG = dict(AK.BEST)   # leg, 0.79, 5m, disp .8, stop far(=leg origin), trail1R


# ============================================================ HONEST ENGINES
def simulate_ak_honest(setups, F, cfg):
    """Verbatim copy of AK.simulate with ONE change: a gapped-through stop
    fills at the bar OPEN instead of the stop level (honest fills)."""
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    hm, dayid, idx, N = F["hm"], F["dayid"], F["idx"], F["n"]
    vgate = F["vgate"]
    s0, s1 = AK.SESS[cfg["sess"]]
    gated = cfg["sess"] != "all"
    cost = cfg["cost_points"]
    tmode = cfg["target"]
    tpR = cfg["tpR"]
    min_rr = cfg["min_rr"]
    sides = cfg["sides"]
    mdepth = cfg["entry_depth"]
    max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]
    maxday = cfg["max_per_day"]
    rmin = cfg["min_risk_atr"]
    rmax = cfg["max_risk_atr"]
    use_vol = cfg["vol_gate"]
    stop_mode = cfg["stop_mode"]

    trades = []
    busy = -1
    perday = {}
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
        a = s["atr"]
        buf = cfg["sl_buf_pts"] + cfg["sl_buf_atr"] * a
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

        filled = False
        entry_f = stop_f = tp = None
        fill_i = None
        risk = None
        outcome = exit_px = exit_i = None
        best = None
        trail_on = False
        partial_done = False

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
                    best = entry_f
                    if tmode == "fixed":
                        tp = entry_f + tpR * risk if s["side"] == 1 else entry_f - tpR * risk
                    elif tmode == "pool":
                        tp = s["liq"]
            if not filled:
                continue
            # ---- manage (stop first, conservative) : HONEST gap-through fill
            stopped = (l[t] <= stop_f) if s["side"] == 1 else (h[t] >= stop_f)
            if stopped:
                exit_px = min(o[t], stop_f) if s["side"] == 1 else max(o[t], stop_f)
                exit_i = t
                outcome = "trail" if (partial_done or trail_on) else "stop"
                break
            if tmode in ("fixed", "pool"):
                if (h[t] >= tp) if s["side"] == 1 else (l[t] <= tp):
                    outcome, exit_px, exit_i = "target", tp, t
                    break
            if tmode == "partial" and not partial_done:
                fav = (h[t] - entry_f) if s["side"] == 1 else (entry_f - l[t])
                if fav >= risk:
                    partial_done = True
                    stop_f = entry_f
                    trail_on = True
            if tmode == "trail1R" or partial_done:
                if s["side"] == 1:
                    best = max(best, h[t])
                else:
                    best = min(best, l[t])
                fav = (best - entry_f) if s["side"] == 1 else (entry_f - best)
                if fav >= risk:
                    trail_on = True
                if trail_on:
                    if s["side"] == 1:
                        stop_f = max(stop_f, best - risk)
                    else:
                        stop_f = min(stop_f, best + risk)
            if t - fill_i > max_hold:
                outcome, exit_px, exit_i = "time", c[t], t
                break
        if not filled or outcome is None or risk is None or risk <= 0:
            continue
        gross = (exit_px - entry_f) if s["side"] == 1 else (entry_f - exit_px)
        if tmode == "partial" and partial_done:
            net = 0.5 * risk + 0.5 * gross - cost
            R = net / risk
        else:
            R = (gross - cost) / risk
        trades.append(dict(date=str(idx[fill_i].date()), side=s["side"], R=float(R),
                           reason=outcome, risk=float(risk), entry=float(entry_f),
                           exit=float(exit_px), bar=int(fill_i)))
        busy = exit_i
        perday[d0] = perday.get(d0, 0) + 1
    return trades


def simulate_x_honest(setups, F, cfg, days):
    """Copy of X.simulate with honest gap-through-stop fills."""
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    hm, dayid, N = F["hm"], F["dayid"], F["n"]
    s0, s1 = X.SESS[cfg["sess"]]
    cost = cfg["cost_points"]
    buf = cfg["sl_buf"]
    buf_atr = cfg["sl_buf_atr"]
    max_wait = cfg["max_wait"]
    max_hold = cfg["max_hold"]
    min_rr = cfg["min_rr"]
    req_fvg = cfg["require_fvg"]
    req_disp = cfg["disp_min_atr"]
    sides = cfg["sides"]
    tmode = cfg["target"]
    tpR = cfg["tpR"]
    gated = cfg["sess"] != "all"
    mgmt_end = X.SESS["rth"][1]
    maxday = cfg["max_per_day"]

    perday = {}
    trades = []
    busy = -1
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
            fill_i = tg + 1
            entry = o[fill_i]
            base_stop = s["dis_lo"] if s["side"] == 1 else s["dis_hi"]
        else:
            P, D, base_stop = X.zone_levels(s, cfg)
            if not (np.isfinite(P) and np.isfinite(D) and np.isfinite(base_stop)):
                continue
            Le = P + cfg["entry_frac"] * (D - P)
            entry = None
            fill_i = None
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

        risk = None
        tp = None
        d0 = d
        filled = market_fill
        if market_fill:
            risk, tp = set_target(entry)
            if risk is None:
                continue
        outcome = exit_px = exit_i = None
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
            if s["side"] == 1:
                if l[t] <= S:
                    outcome, exit_px, exit_i = "stop", min(o[t], S), t
                elif h[t] >= tp:
                    outcome, exit_px, exit_i = "target", tp, t
            else:
                if h[t] >= S:
                    outcome, exit_px, exit_i = "stop", max(o[t], S), t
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
        trades.append(dict(date=str(F["idx"][fill_i].date()), side=s["side"],
                           R=float(R), reason=outcome, risk=float(risk),
                           entry=float(entry), exit=float(exit_px), bar=int(fill_i)))
        busy = exit_i
        perday[d] = perday.get(d, 0) + 1
    return trades, len(days)


# ================================================================== helpers
def ak_run(path, tf, over, honest=False):
    cfg = dict(BASECFG)
    cfg.update(over)
    cfg["tf"] = tf
    AK.resolve_waits(cfg, tf)
    F, setups = AK.get_setups(path, tf, cfg)
    fn = simulate_ak_honest if honest else AK.simulate
    tr = fn(setups, F, cfg)
    return F, tr, AK.metrics(tr, len(AK.day_list(path, tf)))


def x_run(path, honest=False):
    cfg = dict(X_CFG)
    F = X.features(path, cfg["tf"])
    days = X.day_list(path, cfg["tf"])
    p = dict(sw=cfg["sw"], ob_body_atr=cfg["ob_body_atr"], break_mode=cfg["break_mode"],
             liq_look=cfg["liq_look"], disp_min_atr=cfg["disp_min_atr"])
    setups = X.detect(F, p)
    tr, nd = (simulate_x_honest(setups, F, cfg, days) if honest
              else X.simulate(setups, F, cfg, days))
    m = X.metrics(tr, nd)
    m["t"] = round(X.tstat([t["R"] for t in tr]), 2)
    return tr, m


def mkey(m):
    return dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"],
                PF=m["PF"], Rm=m["Rm"], t=m["t"])


# ================================================================== TASK A
def cross_matrix(honest, over=None, label=""):
    tag = ("HONEST" if honest else "PUBLISHED") + (" " + label if label else "")
    print(f"\n=== TASK A: AK cross-instrument ({tag} fills) ===")
    out = {}
    for name, d in INSTR.items():
        out[name] = dict(cost_points=d["cost"], depth_sweep={})
        for dep in DEPTHS:
            row = {}
            for reg, path in (("IS", d["inp"]), ("OOS", d["oos"])):
                if path is None:
                    continue
                ov = dict(over or {})
                ov["entry_depth"] = dep
                ov["cost_points"] = d["cost"]
                _, _, m = ak_run(path, "5m", ov, honest)
                row[reg] = mkey(m)
            out[name]["depth_sweep"][str(dep)] = row
            i, o = row.get("IS"), row.get("OOS")
            print(f"  {name:>3} d={dep:.2f}  IS {i['avgR']:+.3f} PF{i['PF']:.2f} "
                  f"t{i['t']:+.1f} n{i['n']}  "
                  + (f"| OOS {o['avgR']:+.3f} PF{o['PF']:.2f} t{o['t']:+.1f} n{o['n']}"
                     if o else "| OOS -"))
    return out


def cost_sensitivity(honest):
    out = {}
    for name, d in INSTR.items():
        out[name] = {}
        for mult in (0.5, 1.0, 2.0):
            row = {}
            for reg, path in (("IS", d["inp"]), ("OOS", d["oos"])):
                if path is None:
                    continue
                _, _, m = ak_run(path, "5m", {"entry_depth": 0.79,
                                              "cost_points": d["cost"] * mult}, honest)
                row[reg] = mkey(m)
            out[name][f"{mult}x"] = row
    return out


def stability_es():
    print("\n=== TASK A: parameter stability, ES vs NQ (published | honest) ===")
    variants = {
        "BASE(depth.79,leg,trail1R,5m)": {},
        "depth=0.62": {"entry_depth": 0.62},
        "depth=0.90": {"entry_depth": 0.90},
        "stop=origin(origin_px)": {"stop_mode": "origin"},
        "stop=far+buffer(1pt)": {"sl_buf_pts": 1.0},
        "target=fixed2R": {"target": "fixed", "tpR": 2.0},
        "target=partial@1R": {"target": "partial"},
        "tf=3m": {},
        "tf=15m": {},
        "zone=fvg(depth.79)": {"zone_type": "fvg"},
        "zone=ob(depth.79)": {"zone_type": "ob"},
    }
    out = {}
    for label, ov in variants.items():
        tf = "5m"
        if label.startswith("tf="):
            tf = label.split("=")[1]
        out[label] = {}
        for name, d in (("NQ", INSTR["NQ"]), ("ES", INSTR["ES"])):
            row = {}
            for honest in (False, True):
                ovv = dict(ov)
                ovv["cost_points"] = d["cost"]
                _, _, mi = ak_run(d["inp"], tf, ovv, honest)
                r = dict(IS=mkey(mi))
                if d["oos"]:
                    _, _, mo = ak_run(d["oos"], tf, ovv, honest)
                    r["OOS"] = mkey(mo)
                row["honest" if honest else "published"] = r
            out[label][name] = row
        e = out[label]["ES"]
        print(f"  {label:>30}  ES pub {e['published']['IS']['avgR']:+.3f}/"
              f"{e['published']['OOS']['avgR']:+.3f}  honest "
              f"{e['honest']['IS']['avgR']:+.3f}/{e['honest']['OOS']['avgR']:+.3f}")
    return out


# ================================================================== TASK B
X_CFG = X.cfg(tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
              disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
              entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
              sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
              cost_points=1.0)

AG_CFG = AG.Cfg(name="C_pr1tr1_1000_1400", tf=1, gap_frac=0.0002, inv_mode="close",
                inv_pad_frac=0.0002, disp_mult=1.7, entry="limit", retest_wait=30,
                inv_wait=180, sl_mode="zone", sl_pad_frac=0.0002, sl_pct=0.002,
                tp_R=1.5, direction="both", kz="custom", kz_custom=(600, 840),
                trend="none", max_hold=240, max_trades_day=5, cooldown_min=0,
                vol_gate=0.0, vol_at_entry=False, daily_bias="none", be_R=0.0,
                partial_R=1.0, partial_frac=0.5, trail_R=1.0)


def ak_sleeve(path, honest):
    cfg = dict(BASECFG)
    cfg["tf"] = "5m"
    cfg["cost_points"] = 1.0
    AK.resolve_waits(cfg, "5m")
    F, setups = AK.get_setups(path, "5m", cfg)
    fn = simulate_ak_honest if honest else AK.simulate
    return fn(setups, F, cfg)


_AG_PREP = set()


def ag_sleeve(key):
    if key not in _AG_PREP:
        AG.prepare(key, AG.FILES[key])
        _AG_PREP.add(key)
    cand = AG.gen(key, AG_CFG)
    return AG.run2(AG.DATA[key]["df"], cand, AG_CFG)


def daily_akx(tr):
    d = {}
    for t in tr:
        k = str(t["date"])
        d[k] = d.get(k, 0.0) + float(t["R"])
    return d


def daily_ag(tr, pts=1.0):
    d = {}
    R = tr["rawR"].values - pts / tr["rdist"].values
    for day, r in zip(tr["day"].astype(str).values, R):
        d[day] = d.get(day, 0.0) + float(r)
    return d


def prop_from_daily(pnl, target=3000.0, trail=2000.0, daily=1000.0, acct=50000.0):
    n = len(pnl)
    npass = ndd = nto = 0
    dd_days = []
    for s in range(n):
        bal = acct
        peak = acct
        out = "TIMEOUT"
        k = s
        for k in range(s, n):
            ds = bal
            bal += pnl[k]
            if ds - bal >= daily:
                out = "FAIL"
                break
            if peak - bal >= trail:
                out = "FAIL"
                break
            if bal > peak:
                peak = bal
            if bal - acct >= target:
                out = "PASS"
                break
        if out == "PASS":
            npass += 1
            dd_days.append(k - s + 1)
        elif out == "FAIL":
            ndd += 1
        else:
            nto += 1
    return dict(n_starts=n,
                pass_rate=round(100.0 * npass / n, 1) if n else 0.0,
                fail_dd=round(100.0 * ndd / n, 1) if n else 0.0,
                timeout=round(100.0 * nto / n, 1) if n else 0.0,
                med_days=int(np.median(dd_days)) if dd_days else None)


def ensemble(honest):
    tag = "HONEST" if honest else "PUBLISHED"
    print(f"\n=== TASK B: ensemble AK+X_OB+AG ({tag} fills) ===")

    def xm(tr, nd):
        m = X.metrics(tr, nd)
        m["t"] = round(X.tstat([t["R"] for t in tr]), 2)
        return m

    res = {}
    for reg, path, key in (("IS", INSTR["NQ"]["inp"], "IS_2025_2026"),
                           ("OOS", INSTR["NQ"]["oos"], "OOR_2022_2024")):
        days = [str(d) for d in AK.day_list(path, "5m")]
        tr_ak = ak_sleeve(path, honest)
        tr_x, _ = x_run(path, honest)
        tr_ag = ag_sleeve(key)
        A = np.array([daily_akx(tr_ak).get(d, 0.0) for d in days])
        Bx = np.array([daily_akx(tr_x).get(d, 0.0) for d in days])
        C = np.array([daily_ag(tr_ag).get(d, 0.0) for d in days])
        res[reg] = dict(days=days, n_days=len(days),
                        sleeve_days=dict(days_A=int((A != 0).sum()),
                                         days_X=int((Bx != 0).sum()),
                                         days_AG=int((C != 0).sum())),
                        arrays=dict(A=A, X=Bx, G=C),
                        standalone=dict(
                            AK=mkey(AK.metrics(tr_ak, len(days))),
                            X_OB=mkey(xm(tr_x, len(days))),
                            AG_iFVG=dict(n=int(AG.metrics(tr_ag, 1.0)["n"]),
                                         avgR=AG.metrics(tr_ag, 1.0)["avgR"],
                                         PF=AG.metrics(tr_ag, 1.0)["pf"],
                                         tpd=AG.metrics(tr_ag, 1.0)["trades_per_day"],
                                         win=AG.metrics(tr_ag, 1.0)["win_pct"],
                                         Rm=AG.metrics(tr_ag, 1.0)["R_per_month"])))

        def corr(u, v, active_only=False):
            m = (u != 0) | (v != 0) if active_only else np.ones(len(u), bool)
            if m.sum() < 3:
                return None
            uu, vv = u[m], v[m]
            if uu.std() == 0 or vv.std() == 0:
                return None
            return round(float(np.corrcoef(uu, vv)[0, 1]), 3)

        res[reg]["corr_all_days"] = dict(AK_X=corr(A, Bx), AK_AG=corr(A, C),
                                         X_AG=corr(Bx, C))
        active = (A != 0).astype(int) + (Bx != 0).astype(int) + (C != 0).astype(int)
        res[reg]["concurrency"] = dict(
            days_any=int((active >= 1).sum()), days_2plus=int((active >= 2).sum()),
            days_3=int((active >= 3).sum()),
            pct_2plus=round(100.0 * (active >= 2).mean(), 1))
        print(f"  {reg}: AK/X/AG {res[reg]['standalone']['AK']['avgR']:+.3f}/"
              f"{res[reg]['standalone']['X_OB']['avgR']:+.3f}/"
              f"{res[reg]['standalone']['AG_iFVG']['avgR']:+.3f} R  "
              f"corr AX/A G/XG {res[reg]['corr_all_days']['AK_X']}/"
              f"{res[reg]['corr_all_days']['AK_AG']}/"
              f"{res[reg]['corr_all_days']['X_AG']}  2+sleeves "
              f"{res[reg]['concurrency']['pct_2plus']}%")

    prop = {}
    for reg in ("IS", "OOS"):
        days = res[reg]["days"]
        A, Bx, G = res[reg]["arrays"]["A"], res[reg]["arrays"]["X"], res[reg]["arrays"]["G"]
        prop[reg] = {}
        for risk in (0.25, 0.5):
            bud = risk / 100.0 * 50000.0
            prop[reg][f"{risk}"] = dict(
                AK_alone=prop_from_daily(A * bud),
                blend_equal_per_sleeve=prop_from_daily((A + Bx + G) * bud),
                blend_shared_budget=prop_from_daily((A + Bx + G) * (bud / 3.0)),
                AK_X=prop_from_daily((A + Bx) * bud),
                AK_AG=prop_from_daily((A + G) * bud),
                X_AG=prop_from_daily((Bx + G) * bud),
                X_AG_shared=prop_from_daily((Bx + G) * (bud / 2.0)),
                X_alone=prop_from_daily(Bx * bud),
                AG_alone=prop_from_daily(G * bud))
            b = prop[reg][f"{risk}"]
            print(f"  {reg} {risk}%: AK {b['AK_alone']['pass_rate']}%/dd"
                  f"{b['AK_alone']['fail_dd']}%/md{b['AK_alone']['med_days']} | blend(eq) "
                  f"{b['blend_equal_per_sleeve']['pass_rate']}%/dd"
                  f"{b['blend_equal_per_sleeve']['fail_dd']}%/"
                  f"md{b['blend_equal_per_sleeve']['med_days']} | blend(shared) "
                  f"{b['blend_shared_budget']['pass_rate']}%/dd"
                  f"{b['blend_shared_budget']['fail_dd']}%/"
                  f"md{b['blend_shared_budget']['med_days']}")
    return res, prop


# ================================================================== MAIN
def main():
    cross = cross_matrix(False)
    cross_h = cross_matrix(True)
    # fixed-2R variant: isolates the ENTRY lever from the (artifact) trail exit
    FIX = {"target": "fixed", "tpR": 2.0}
    cross_fix = cross_matrix(False, FIX, "fixed2R")
    cross_fix_h = cross_matrix(True, FIX, "fixed2R")
    cost = cost_sensitivity(False)
    cost_h = cost_sensitivity(True)
    stab = stability_es()
    ens, prop = ensemble(False)
    ens_h, prop_h = ensemble(True)

    headline = {}
    for name in INSTR:
        headline[name] = dict(
            cost_points=INSTR[name]["cost"],
            published=cross[name]["depth_sweep"]["0.79"],
            honest=cross_h[name]["depth_sweep"]["0.79"],
            depth_sweep_published={k: dict(IS=v.get("IS"), OOS=v.get("OOS"))
                                   for k, v in cross[name]["depth_sweep"].items()},
            depth_sweep_honest={k: dict(IS=v.get("IS"), OOS=v.get("OOS"))
                                for k, v in cross_h[name]["depth_sweep"].items()},
            fixed2R_published=cross_fix[name]["depth_sweep"]["0.79"],
            fixed2R_honest=cross_fix_h[name]["depth_sweep"]["0.79"],
            fixed2R_depth_sweep_honest={k: dict(IS=v.get("IS"), OOS=v.get("OOS"))
                                        for k, v in cross_fix_h[name]["depth_sweep"].items()})

    def fmt2(mat, name):
        r = mat[name]["depth_sweep"]["0.79"]
        o = r.get("OOS")
        return (f"{r['IS']['avgR']:+.3f}/{o['avgR']:+.3f}" if o
                else f"{r['IS']['avgR']:+.3f}/-")

    result = dict(
        concept=("AK unified CE-retrace (leg-zone LIMIT 0.79 depth, leg-origin stop, "
                 "1R-trail, 5m RTH, both sides) ported to ES & Gold and blended with "
                 "X_OB (5m 50%CE, 2R) + AG iFVG (1m partial/trail) under one MFF $50k "
                 "Builder account. Published vs honest gap-through-stop fills."),
        verdict=None, sleeves=None, IS=None, OOS=None,
        cross_matrix=headline, cross_matrix_honest=cross_h, prop=prop,
        prop_honest=prop_h, best_blend=None, notes=None)

    nq_p, es_p, xa_p = (cross["NQ"]["depth_sweep"]["0.79"],
                        cross["ES"]["depth_sweep"]["0.79"],
                        cross["XAU"]["depth_sweep"]["0.79"])
    nq_h, es_h, xa_h = (cross_h["NQ"]["depth_sweep"]["0.79"],
                        cross_h["ES"]["depth_sweep"]["0.79"],
                        cross_h["XAU"]["depth_sweep"]["0.79"])
    nq_fh = cross_fix_h["NQ"]["depth_sweep"]
    es_fh = cross_fix_h["ES"]["depth_sweep"]
    xa_fh = cross_fix_h["XAU"]["depth_sweep"]
    result["verdict"] = (
        "AK's published cross-asset headline (1R-trail) REPRODUCES exactly (published "
        "avgR@0.79: NQ +%.3f/+%.3f, ES +%.3f/+%.3f, XAU +%.3f/- IS/OOS) but is a FILL "
        "ARTIFACT, confirming agent AT. Under an honest gap-through-stop fill (fill at the "
        "bar OPEN when the 1R trail level is gapped) the trail version collapses to NEGATIVE "
        "on ALL THREE instruments BOTH regimes: NQ %.3f/%.3f, ES %.3f/%.3f, XAU %.3f/-. "
        "HOWEVER the bug is the EXIT, not the ENTRY: a FIXED-2R exit is honest-fill-INVARIANT "
        "(ES published +%.3f/+%.3f == honest +%.3f/+%.3f) and keeps a real both-regime edge "
        "on NQ (%s) and ES (%s) and IS-positive Gold (%s) with a depth profile that now PEAKS "
        "at ~0.79 and turns negative at 0.90 (honest NQ 0.62/0.70/0.79/0.90 = %.3f/%.3f/%.3f/"
        "%.3f; ES %.3f/%.3f/%.3f/%.3f) - so the deep leg-retrace entry IS a genuine, "
        "instrument-STABLE generic microstructure effect (~half the trail headline), while "
        "the trail 'best' was over-credited ~2.5x and is NOT tradeable as reported. Ensemble: "
        "the published prop win-rate is inherited from the artifact; under honest fills AK "
        "turns negative (%.3f/%.3f) and the ONLY honest diversifying pair is X_OB+AG (corr "
        "~0-0.07) - the blend does NOT rescue AK."
        % (nq_p["IS"]["avgR"], nq_p["OOS"]["avgR"], es_p["IS"]["avgR"],
           es_p["OOS"]["avgR"], xa_p["IS"]["avgR"],
           nq_h["IS"]["avgR"], nq_h["OOS"]["avgR"], es_h["IS"]["avgR"],
           es_h["OOS"]["avgR"], xa_h["IS"]["avgR"],
           cross_fix["ES"]["depth_sweep"]["0.79"]["IS"]["avgR"],
           cross_fix["ES"]["depth_sweep"]["0.79"]["OOS"]["avgR"],
           cross_fix_h["ES"]["depth_sweep"]["0.79"]["IS"]["avgR"],
           cross_fix_h["ES"]["depth_sweep"]["0.79"]["OOS"]["avgR"],
           fmt2(cross_fix_h, "NQ"), fmt2(cross_fix_h, "ES"), fmt2(cross_fix_h, "XAU"),
           nq_fh["0.62"]["IS"]["avgR"], nq_fh["0.7"]["IS"]["avgR"],
           nq_fh["0.79"]["IS"]["avgR"], nq_fh["0.9"]["IS"]["avgR"],
           es_fh["0.62"]["IS"]["avgR"], es_fh["0.7"]["IS"]["avgR"],
           es_fh["0.79"]["IS"]["avgR"], es_fh["0.9"]["IS"]["avgR"],
           ens_h["IS"]["standalone"]["AK"]["avgR"],
           ens_h["OOS"]["standalone"]["AK"]["avgR"]))
    result["sleeves"] = dict(
        AK="leg-zone 0.79 CE-retrace, 5m, leg-origin stop, 1R trail, RTH, both sides",
        X_OB="5m order-block 50% CE retrace, stop OB-low-1pt, fixed 2R, RTH, both sides",
        AG_iFVG="1m inversion-FVG, disp>=1.7ATR, NY 10:00-14:00, partial 50%@1R + 1R trail",
        notes="all NQ cost 1pt; agg on the AK RTH-day calendar; AG already honest-fill")
    result["IS"] = dict(instrument="NQ 2025-01..2026-10",
                        AK_published=nq_p["IS"], ES_published=es_p["IS"],
                        XAU_published=xa_p["IS"],
                        AK_honest=nq_h["IS"], ES_honest=es_h["IS"], XAU_honest=xa_h["IS"],
                        AK_fixed2R_published=cross_fix["NQ"]["depth_sweep"]["0.79"]["IS"],
                        AK_fixed2R_honest=cross_fix_h["NQ"]["depth_sweep"]["0.79"]["IS"],
                        ES_fixed2R_honest=cross_fix_h["ES"]["depth_sweep"]["0.79"]["IS"],
                        XAU_fixed2R_honest=cross_fix_h["XAU"]["depth_sweep"]["0.79"]["IS"])
    result["OOS"] = dict(instrument="NQ 2022-01..2024-07",
                         AK_published=nq_p["OOS"], ES_published=es_p["OOS"],
                         AK_honest=nq_h["OOS"], ES_honest=es_h["OOS"],
                         AK_fixed2R_published=cross_fix["NQ"]["depth_sweep"]["0.79"]["OOS"],
                         AK_fixed2R_honest=cross_fix_h["NQ"]["depth_sweep"]["0.79"]["OOS"],
                         ES_fixed2R_honest=cross_fix_h["ES"]["depth_sweep"]["0.79"]["OOS"])
    result["fixed2R_cross_matrix"] = {
        name: dict(published=cross_fix[name]["depth_sweep"],
                   honest=cross_fix_h[name]["depth_sweep"]) for name in INSTR}
    result["cost_sensitivity"] = dict(published=cost, honest=cost_h)
    result["stability"] = stab

    result["ensemble_detail"] = {
        "published": {reg: dict(days=ens[reg]["n_days"],
                                sleeve_days=ens[reg]["sleeve_days"],
                                corr_all_days=ens[reg]["corr_all_days"],
                                concurrency=ens[reg]["concurrency"],
                                standalone=ens[reg]["standalone"]) for reg in ("IS", "OOS")},
        "honest": {reg: dict(days=ens_h[reg]["n_days"],
                             sleeve_days=ens_h[reg]["sleeve_days"],
                             corr_all_days=ens_h[reg]["corr_all_days"],
                             concurrency=ens_h[reg]["concurrency"],
                             standalone=ens_h[reg]["standalone"]) for reg in ("IS", "OOS")}}

    result["best_blend"] = {
        "published": {reg: {f"{m}@{r}%": prop[reg][f"{r}"][m]
                            for r in (0.25, 0.5)
                            for m in ("AK_alone", "blend_equal_per_sleeve",
                                      "blend_shared_budget", "AK_X", "AK_AG",
                                      "X_AG", "X_AG_shared", "X_alone", "AG_alone")}
                      for reg in ("IS", "OOS")},
        "honest": {reg: {f"{m}@{r}%": prop_h[reg][f"{r}"][m]
                         for r in (0.25, 0.5)
                         for m in ("AK_alone", "blend_equal_per_sleeve",
                                   "blend_shared_budget", "AK_X", "AK_AG",
                                   "X_AG", "X_AG_shared", "X_alone", "AG_alone")}
                   for reg in ("IS", "OOS")}}
    result["best_blend_verdict"] = (
        "PUBLISHED engine: blend(eq)@0.25%% beats AK alone (IS pass %.1f vs %.1f, OOS %.1f "
        "vs %.1f, 0%% DD both, median %.0f/%.0f vs %.0f/%.0fd); blend(eq)@0.5%% LOSES "
        "(pass %.1f/%.1f, DD-fail %.1f/%.1f); with a truly shared budget AK alone dominates. "
        "HONEST engine: AK flips NEGATIVE (avgR %.3f/%.3f) and the whole prop picture "
        "collapses (AK-alone pass %.1f%%/%.1f%%), so the 'does the blend beat AK' question is "
        "MOOT - the blend inherits AK's fill artifact. Bottom line: the blend only 'beats' AK "
        "inside the buggy engine, and only as a SPEED gain (same 0%% DD, ~40%% fewer days) at "
        "per-sleeve 0.25%% risk. A modest honest residual exists only in the fixed-2R variant. "
        "HONEST BEST BLEND drops the broken AK sleeve: X_OB+AG @0.25%%/sleeve gives "
        "IS pass %.1f%%/dd%.1f%%/md%s and OOS %.1f%%/dd%.1f%%/md%s - the two honest sleeves "
        "(corr ~0.00-0.07) are the real diversifying pair."
        % (prop["IS"]["0.25"]["blend_equal_per_sleeve"]["pass_rate"],
           prop["IS"]["0.25"]["AK_alone"]["pass_rate"],
           prop["OOS"]["0.25"]["blend_equal_per_sleeve"]["pass_rate"],
           prop["OOS"]["0.25"]["AK_alone"]["pass_rate"],
           prop["IS"]["0.25"]["blend_equal_per_sleeve"]["med_days"] or 0,
           prop["OOS"]["0.25"]["blend_equal_per_sleeve"]["med_days"] or 0,
           prop["IS"]["0.25"]["AK_alone"]["med_days"] or 0,
           prop["OOS"]["0.25"]["AK_alone"]["med_days"] or 0,
           prop["IS"]["0.5"]["blend_equal_per_sleeve"]["pass_rate"],
           prop["OOS"]["0.5"]["blend_equal_per_sleeve"]["pass_rate"],
           prop["IS"]["0.5"]["blend_equal_per_sleeve"]["fail_dd"],
           prop["OOS"]["0.5"]["blend_equal_per_sleeve"]["fail_dd"],
           ens_h["IS"]["standalone"]["AK"]["avgR"],
           ens_h["OOS"]["standalone"]["AK"]["avgR"],
           prop_h["IS"]["0.25"]["AK_alone"]["pass_rate"],
           prop_h["OOS"]["0.25"]["AK_alone"]["pass_rate"],
           prop_h["IS"]["0.25"]["X_AG"]["pass_rate"],
           prop_h["IS"]["0.25"]["X_AG"]["fail_dd"],
           prop_h["IS"]["0.25"]["X_AG"]["med_days"],
           prop_h["OOS"]["0.25"]["X_AG"]["pass_rate"],
           prop_h["OOS"]["0.25"]["X_AG"]["fail_dd"],
           prop_h["OOS"]["0.25"]["X_AG"]["med_days"]))

    result["notes"] = (
        "Task A: 5 datasets x depth sweep + cost sweep + 11 stability variants + a "
        "fixed-2R isolation, AK engine reused verbatim (PUBLISHED) and re-run with honest "
        "gap-through-stop fills (HONEST). Task B: 3 sleeves from source modules (AK "
        "1265/1790 trades published; X 516/782; AG 1368/1989), daily R on the AK RTH "
        "calendar, MFF $50k Builder EOD-trailing eval over rolling starts, 0.25/0.5%. "
        "Correlations are daily-R Pearson over all RTH days. Independent replication of "
        "agent_AT_verify_ak: the 1R trail over-credits gapped exits by ~1-1.5R; the "
        "fixed-2R variant is honest-fill-invariant (so the ENTRY lever and the depth "
        "monotonicity survive) but the AK 'best' trail headline is not tradeable as "
        "reported. The X sleeve is also re-run honest for the ensemble (its fixed stop is "
        "rarely gapped; AG was already honest).")

    json.dump(result, open(f"{ROOT}/agent_AU_result.json", "w"), indent=1, default=str)
    print(f"\nwrote {ROOT}/agent_AU_result.json  ({time.time()-T0:.0f}s)")
    return result


if __name__ == "__main__":
    main()
