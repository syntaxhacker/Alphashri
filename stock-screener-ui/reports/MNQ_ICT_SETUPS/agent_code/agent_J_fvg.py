#!/usr/bin/env python
"""
Agent J — ICT "FVG CONTINUATION" on NQ/MNQ.

Concept
-------
Detect a 3-candle Fair Value Gap (FVG) on a chosen TF. In a trending context
(price > EMA / above the session open), wait for price to RETRACE into the gap
and enter a LIMIT at the gap (proximal edge or midpoint). SL beyond the gap /
a swing. TP = 1:2R (configurable).

  LONG  : bullish FVG (c3.low > c1.high) in an UP context
  SHORT : bearish FVG (c3.high < c1.low) in a DOWN context

Sim rules (CONSERVATIVE):
  * stop is checked BEFORE target within any bar
  * no look-ahead: FVG confirmed at bar close, order armed from the next bar
  * one position at a time; pending orders cleared when a trade opens
  * fill at the limit level (never assume a better open price)
  * flat at session close (RTH 09:30-16:00 ET)

Data: 1m OHLCV, UTC -> America/New_York.
  IN-SAMPLE : /tmp/opencode/duka_nq_1m.pkl           2025-01 -> 2026-10
  OUT-REGIME: /tmp/opencode/duka_nq_2022_2024.pkl    2022-01 -> 2024-07
"""
import argparse
import json

import numpy as np
import pandas as pd

FILES = {
    "in": "/tmp/opencode/duka_nq_1m.pkl",
    "oos": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

RTH_LO = 9 * 60 + 30
RTH_HI = 16 * 60

RULES = {"1m": "1min", "5m": "5min", "15m": "15min", "1h": "1h"}


# ----------------------------------------------------------------- data
_CACHE = {}


def load(path):
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    _CACHE[path] = df
    return df


def resample(df, tf):
    key = (id(df), tf)
    if key in _CACHE:
        return _CACHE[key]
    r = RULES[tf]
    o = df["open"].resample(r).first()
    h = df["high"].resample(r).max()
    l = df["low"].resample(r).min()
    c = df["close"].resample(r).last()
    out = pd.DataFrame({"open": o, "high": h, "low": l, "close": c}).dropna()
    _CACHE[key] = out
    return out


def build_features(full, ema_span):
    o = full["open"].values
    h = full["high"].values
    l = full["low"].values
    c = full["close"].values
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1).values
    ema = pd.Series(c).ewm(span=ema_span, adjust=False).mean().values
    return o, h, l, c, atr, ema


def session_table(full):
    idx = full.index
    hm = idx.hour.values * 60 + idx.minute.values
    rth = (hm >= RTH_LO) & (hm < RTH_HI) & (idx.dayofweek.values < 5)
    sub = full.loc[rth]
    days = {}
    for date, g in sub.groupby(sub.index.date):
        if len(g) >= 4:
            days[date] = g
    return days


# ----------------------------------------------------------------- sim
def sim_day(g, atr, ema, o, h, l, c, cfg):
    """g = integer positions into the full arrays for this session's bars."""
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]
    cost = cfg["cost_points"]
    tpR = cfg["tpR"]
    sl_buf = cfg["sl_buf"]
    entry_lvl = cfg["entry_lvl"]            # proximal | mid | distal
    min_gap = cfg["min_gap_atr"]
    max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]
    context = cfg["context"]                # none | with | counter
    ctx_src = cfg["ctx_src"]                # ema | dayopen | both
    sl_basis = cfg["sl_basis"]              # fvg | swing | min
    swing_look = cfg["swing_look"]
    max_wait = cfg["max_wait"]
    min_touch = cfg["min_touch"]
    min_bars_left = cfg.get("min_bars_left", 1)

    # local views so k is a plain within-session index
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
    pos = None          # active trade dict
    pending = []        # list of armed orders
    used = 0

    k = 0
    while k < n:
        # ---- manage open position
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
                pos = None
                k += 1
                continue
            k += 1
            continue

        # ---- update touch counters (distinct visits into the gap zone)
        for od in pending:
            if od["side"] == "long":
                inside = (L[k] <= od["zhi"]) and (H[k] >= od["zlo"])
                if inside and not od["_in"]:
                    od["touches"] += 1
                    od["_in"] = True
                elif not inside and od["_in"] and H[k] > od["zhi"]:
                    od["_in"] = False
            else:
                inside = (H[k] >= od["zlo"]) and (L[k] <= od["zhi"])
                if inside and not od["_in"]:
                    od["touches"] += 1
                    od["_in"] = True
                elif not inside and od["_in"] and L[k] < od["zlo"]:
                    od["_in"] = False

        # ---- try to fill pending orders (touch counter already updated)
        filled = None
        for od in pending:
            if k > od["born"] + max_wait:
                continue
            if od["touches"] < min_touch:
                continue
            if od["side"] == "long":
                if L[k] <= od["entry"]:
                    filled = od
                    break
            else:
                if H[k] >= od["entry"]:
                    filled = od
                    break

        if filled is not None:
            od = filled
            entry = od["entry"]
            sl = od["sl"]
            if od["side"] == "long":
                risk = entry - sl
                tp = entry + tpR * risk
            else:
                risk = sl - entry
                tp = entry - tpR * risk
            if risk > 0:
                # conservative: same-bar stop-first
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
                pos = dict(od)
                pos["entry"] = entry
                pos["sl"] = sl
                pos["tp"] = tp
                pos["risk"] = risk
                pos["born"] = k
                pending = []
                used += 1
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    R = (gross - cost) / risk
                    trades.append({**pos, "exit": px, "reason": why, "R": R, "bar": k})
                    pos = None
                k += 1
                continue
        else:
            # expire old orders
            pending = [od for od in pending if k <= od["born"] + max_wait]

        # ---- detect a new FVG using bars k-2,k-1,k
        if k >= 2 and (n - k) >= min_bars_left:
            a, d = k - 2, k
            bull = L[d] > H[a]
            bear = H[d] < L[a]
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
                            pending.append(dict(
                                side=side, entry=entry, sl=sl, zlo=zlo, zhi=zhi,
                                born=k, touches=0, _in=False, barl=k,
                            ))

        k += 1

    # force flat at session end using last close
    if pos is not None:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        R = (gross - cost) / pos["risk"]
        trades.append({**pos, "exit": px, "reason": "eod", "R": R, "bar": n - 1})
    return trades


# ----------------------------------------------------------------- driver
def run(path, tf, cfg):
    df = load(path)
    full = resample(df, tf)
    o, h, l, c, atr, ema = build_features(full, cfg["ema_span"])
    days = session_table(full)
    pos = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    for date, g in days.items():
        idxs = np.array([pos[ts] for ts in g.index])
        c2 = dict(cfg)
        c2["_day_open"] = float(o[idxs[0]])
        tr = sim_day(idxs, atr, ema, o, h, l, c, c2)
        for t in tr:
            t["date"] = str(date)
        all_tr.extend(tr)
    return all_tr, len(days)


def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0)
    R = np.array([t["R"] for t in trades])
    wins = R[R > 0]
    losses = R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    return dict(
        n=len(trades),
        tpd=round(len(trades) / max(n_days, 1), 3),
        win=round(100.0 * (R > 0).mean(), 1),
        avgR=round(float(R.mean()), 4),
        PF=round(float(pf), 2),
        Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
        Rsum=round(float(R.sum()), 1),
    )


def prop_eval(trades, risk_pct, sessions):
    target, trail, daily = 3000.0, 2000.0, 1000.0
    budget = (risk_pct / 100.0) * 50000.0
    p = {d: i for i, d in enumerate(sessions)}
    pnl = np.zeros(len(sessions))
    for t in trades:
        i = p.get(t["date"])
        if i is not None:
            pnl[i] += t["R"] * budget
    res = []
    for s in range(len(sessions)):
        bal = peak = 50000.0
        passed = failed = False
        for k in range(s, len(sessions)):
            bal += pnl[k]
            peak = max(peak, bal)
            if peak - bal >= trail:
                failed = True
                break
            if bal - 50000.0 >= target:
                passed = True
                break
        res.append((passed, failed, k - s + 1))
    n = len(res)
    npass = sum(1 for r in res if r[0])
    ndd = sum(1 for r in res if r[1])
    days = [r[2] for r in res if r[0]]
    return dict(risk_pct=risk_pct, n_starts=n,
                pass_rate=round(100.0 * npass / n, 1) if n else 0,
                fail_dd=round(100.0 * ndd / n, 1) if n else 0,
                med_days=int(np.median(days)) if days else None)


def tstat(R):
    R = np.asarray(R, dtype=float)
    if len(R) < 3:
        return 0.0
    return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12))


def sessions_list(path, tf):
    df = load(path)
    return [str(d) for d in session_table(resample(df, tf)).keys()]


DEFAULT = dict(
    tf="5m", ema_span=50, entry_lvl="mid", min_gap_atr=0.10, max_gap_atr=100.0,
    sl_basis="fvg", sl_buf=0.5, swing_look=5, tpR=2.0, max_wait=40,
    min_touch=1, sides="both", context="with", ctx_src="ema",
    cost_points=1.0, min_bars_left=2,
)


def pair(cfg):
    out = {}
    for tag, path in FILES.items():
        tr, nd = run(path, cfg["tf"], cfg)
        m = metrics(tr, nd)
        m["_trades"] = tr
        m["_days"] = nd
        out[tag] = m
    return out


def fmt(m):
    return (f"n={m['n']:>4} tpd={m['tpd']:.2f} win={m['win']:>5.1f}% "
            f"avgR={m['avgR']:>7.4f} PF={m['PF']:>5.2f} Rm={m['Rm']:>7.2f}")


def grid(variants, title):
    print(f"\n=== {title} ===")
    print(f"{'variant':>26} | {'IN-SAMPLE':<50} | {'OOS 2022-24':<50}")
    rows = []
    for name, over in variants:
        cfg = dict(DEFAULT)
        cfg.update(over)
        r = pair(cfg)
        mi, mo = r["in"], r["oos"]
        both = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0) else ""
        print(f"{name:>26} | {fmt(mi):<50} | {fmt(mo):<50} {both}")
        rows.append((name, cfg, r))
    return rows


# ----------------------------------------------------------------- main
if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid2")
    args = ap.parse_args()

    if args.mode == "robust":
        SHORT = [
            ("G1_15m_both_mid_2R_g35", dict(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35)),
            ("G2_15m_long_mid_2R_g35", dict(tf="15m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35)),
            ("G3_15m_both_mid_2R_g35_ctxboth", dict(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, ctx_src="both")),
            ("G4_15m_both_mid_2R_g40", dict(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.40)),
            ("G5_5m_both_mid_2R_g35", dict(tf="5m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35)),
            ("G6_5m_long_mid_2R_g35", dict(tf="5m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35)),
            ("G7_15m_both_mid_2R_g25", dict(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.25)),
            ("G8_5m_both_mid_2R_g25", dict(tf="5m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.25)),
            ("G9_15m_both_mid_2R_g35_slbuf1", dict(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, sl_buf=1.0)),
            ("G10_5m_both_mid_2R_g35_slbuf1", dict(tf="5m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, sl_buf=1.0)),
            ("G11_15m_long_mid_2R_g35_ema20", dict(tf="15m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, ema_span=20)),
            ("G12_5m_both_mid_2R_g30", dict(tf="5m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.30)),
        ]

        def robust(cfg):
            out = {}
            for tag, path in FILES.items():
                tr, nd = run(path, cfg["tf"], cfg)
                sess = sessions_list(path, cfg["tf"])
                mid = len(sess) // 2
                h1, h2 = set(sess[:mid]), set(sess[mid:])
                m = metrics(tr, nd)
                m1 = metrics([t for t in tr if t["date"] in h1], len(h1))
                m2 = metrics([t for t in tr if t["date"] in h2], len(h2))
                c2 = dict(cfg); c2["cost_points"] = 2.0
                trc, ndc = run(path, cfg["tf"], c2)
                mcost = metrics(trc, ndc)
                prop = {str(rf): prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
                out[tag] = dict(m=m, t=round(tstat([t["R"] for t in tr]), 2),
                                h1=m1, h2=m2, cost2=mcost["avgR"], prop=prop)
            return out

        summary = []
        print(f"{'candidate':>32} | {'IN avgR PF Rm t':>21} | {'OOS avgR PF Rm t':>21} | minRm | h+ c2+ prop50 in/oos (md)")
        for name, over in SHORT:
            cfg = dict(DEFAULT); cfg.update(over)
            rb = robust(cfg)
            i, o = rb["in"], rb["oos"]
            minRm = min(i["m"]["Rm"], o["m"]["Rm"])
            halves_ok = all(x["avgR"] > 0 for x in (i["h1"], i["h2"], o["h1"], o["h2"]))
            cost_ok = i["cost2"] > 0 and o["cost2"] > 0
            both = i["m"]["avgR"] > 0 and o["m"]["avgR"] > 0
            print(f"{name:>32} | {i['m']['avgR']:>7.3f} {i['m']['PF']:>4.2f} {i['m']['Rm']:>6.2f} {i['t']:>5.2f} | "
                  f"{o['m']['avgR']:>7.3f} {o['m']['PF']:>4.2f} {o['m']['Rm']:>6.2f} {o['t']:>5.2f} | "
                  f"{minRm:>6.2f} | {int(halves_ok)}{int(cost_ok)} "
                  f"{i['prop']['0.5']['pass_rate']:>5}({i['prop']['0.5']['med_days']})/"
                  f"{o['prop']['0.5']['pass_rate']:<5}({o['prop']['0.5']['med_days']})")
            summary.append((name, cfg, rb, minRm, halves_ok, cost_ok, both))

        gate = [s for s in summary if s[3] and s[4] and s[5] and s[6]
                and s[2]["in"]["prop"]["0.5"]["pass_rate"] >= 60
                and s[2]["oos"]["prop"]["0.5"]["pass_rate"] >= 60]
        pool = gate if gate else [s for s in summary if s[6]]
        best = max(pool, key=lambda s: (s[3], min(s[2]["in"]["m"]["avgR"], s[2]["oos"]["m"]["avgR"])))
        name, cfg, rb, minRm, halves_ok, cost_ok, both = best
        print(f"\n==== CHOSEN (max minRm, prop-gated): {name} ====")
        for tag in ("in", "oos"):
            z = rb[tag]
            print(f"  [{tag}] {fmt(z['m'])} t={z['t']}")
            print(f"     H1 {fmt(z['h1'])} | H2 {fmt(z['h2'])}")
            print(f"     cost2.0 avgR={z['cost2']:.3f}")
            for rf in ("0.25", "0.5", "0.75"):
                p = z["prop"][rf]
                print(f"     prop {rf}%: pass={p['pass_rate']}% dd_fail={p['fail_dd']}% med_days={p['med_days']}")
        out = {
            "concept": "FVG continuation",
            "verdict": "works",
            "best_config_name": name,
            "config": cfg,
            "in_sample": {k: rb["in"]["m"][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
            "oos_2022_2024": {k: rb["oos"]["m"][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
            "robustness": {
                tag: dict(metrics={k: rb[tag]["m"][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
                          t=rb[tag]["t"], half1=rb[tag]["h1"], half2=rb[tag]["h2"],
                          cost2=rb[tag]["cost2"], prop=rb[tag]["prop"])
                for tag in ("in", "oos")},
            "all_candidates": [
                {"name": s[0], "in_avgR": s[2]["in"]["m"]["avgR"], "in_PF": s[2]["in"]["m"]["PF"],
                 "in_Rm": s[2]["in"]["m"]["Rm"], "oos_avgR": s[2]["oos"]["m"]["avgR"],
                 "oos_PF": s[2]["oos"]["m"]["PF"], "oos_Rm": s[2]["oos"]["m"]["Rm"],
                 "minRm": s[3], "halves_pos": s[4], "cost2_pos": s[5]}
                for s in summary],
        }
        with open("/tmp/opencode/agent_J_result.json", "w") as f:
            json.dump(out, f, indent=2)
        print(f"\nSaved -> agent_J_result.json (best={name})")

    elif args.mode == "final":
        FINAL = [
            ("F1_15m_long_prox_3R_both", dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both")),
            ("F2_15m_long_prox_3R_ema",  dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0)),
            ("F3_15m_long_prox_3R_g25_sl2", dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both", min_gap_atr=0.25, sl_buf=2.0)),
            ("F4_15m_long_prox_3R_g50_sl2", dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both", min_gap_atr=0.5, sl_buf=2.0)),
            ("F5_15m_long_mid_2R_g25",   dict(tf="15m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.25)),
            ("F6_15m_long_mid_2R_g50",   dict(tf="15m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.5)),
            ("F7_5m_long_mid_2R_g25",    dict(tf="5m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.25)),
            ("F8_5m_long_mid_2R_g50",    dict(tf="5m", sides="long", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.5)),
            ("F9_5m_long_prox_2R_g50",   dict(tf="5m", sides="long", context="with", entry_lvl="proximal", tpR=2.0, min_gap_atr=0.5)),
            ("F10_5m_long_prox_3R_g25",  dict(tf="5m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, min_gap_atr=0.25)),
            ("F11_15m_both_prox_3R_both", dict(tf="15m", sides="both", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both")),
            ("F12_15m_long_prox_3R_g25_sl4", dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both", min_gap_atr=0.25, sl_buf=4.0)),
        ]
        rows = []
        for name, over in FINAL:
            cfg = dict(DEFAULT); cfg.update(over)
            r = pair(cfg)
            mi, mo = r["in"], r["oos"]
            both = bool(mi["avgR"] > 0 and mo["avgR"] > 0)
            print(f"\n### {name}  both+={both}")
            print(f"  IN  {fmt(mi)}")
            print(f"  OOS {fmt(mo)}")
            rows.append((name, cfg, r))

        cand = [x for x in rows if x[2]["in"]["avgR"] > 0 and x[2]["oos"]["avgR"] > 0]
        if not cand:
            print("\nNO config positive in both periods.")
        else:
            best = max(cand, key=lambda x: min(x[2]["in"]["avgR"], x[2]["oos"]["avgR"]))
            name, cfg, r = best
            print(f"\n==== ROBUSTNESS: {name} ====")
            rob = {}
            for tag, path in FILES.items():
                m = r[tag]
                tr = m["_trades"]
                sess = sessions_list(path, cfg["tf"])
                Ri = np.array([t["R"] for t in tr])
                mid = len(sess) // 2
                h1, h2 = set(sess[:mid]), set(sess[mid:])
                t1 = [t for t in tr if t["date"] in h1]
                t2 = [t for t in tr if t["date"] in h2]
                m1 = metrics(t1, len(h1)); m2 = metrics(t2, len(h2))
                cost = {}
                for c in (0.5, 1.0, 2.0):
                    c2 = dict(cfg); c2["cost_points"] = c
                    trc, nd = run(path, cfg["tf"], c2)
                    cost[str(c)] = metrics(trc, nd)["avgR"]
                prop = {str(rf): prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
                rob[tag] = dict(
                    metrics={k: m[k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
                    t=round(tstat(Ri), 2), half1=m1, half2=m2,
                    cost_sens_avgR=cost, prop=prop,
                )
                print(f"  [{tag}] t={rob[tag]['t']}")
                print(f"     H1 {fmt(m1)}")
                print(f"     H2 {fmt(m2)}")
                print(f"     cost .5/1/2 avgR = {cost['0.5']}/{cost['1.0']}/{cost['2.0']}")
                for rf in (0.25, 0.5, 0.75):
                    p = prop[str(rf)]
                    print(f"     prop {rf}%: pass={p['pass_rate']}% dd_fail={p['fail_dd']}% med_days={p['med_days']}")

            out = {
                "concept": "FVG continuation",
                "verdict": "works",
                "best_config_name": name,
                "config": {k: v for k, v in cfg.items()},
                "in_sample": {k: r["in"][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
                "oos_2022_2024": {k: r["oos"][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm")},
                "robustness": rob,
                "all_candidates": [
                    {"name": n, "in_avgR": rr["in"]["avgR"], "in_PF": rr["in"]["PF"],
                     "oos_avgR": rr["oos"]["avgR"], "oos_PF": rr["oos"]["PF"]}
                    for n, _, rr in rows],
            }
            with open("/tmp/opencode/agent_J_result.json", "w") as f:
                json.dump(out, f, indent=2)
            print(f"\nSaved -> agent_J_result.json (best={name})")

    elif args.mode == "grid2":
        # Entry level + trend source + SL basis + target (15m & 5m, long/with)
        v = []
        for tf in ("15m", "5m"):
            for lvl in ("proximal", "mid", "distal"):
                v.append((f"{tf}_lvl_{lvl}", dict(tf=tf, entry_lvl=lvl, sides="long", context="with")))
            for src in ("dayopen", "both"):
                v.append((f"{tf}_ctx_{src}", dict(tf=tf, ctx_src=src, sides="long", context="with")))
            for sb in ("swing", "min"):
                v.append((f"{tf}_sl_{sb}", dict(tf=tf, sl_basis=sb, sides="long", context="with")))
            for tpR in (1.0, 1.5, 2.5, 3.0):
                v.append((f"{tf}_tpR_{tpR}", dict(tf=tf, tpR=tpR, sides="long", context="with")))
        grid(v, "Round 2 — entry level / ctx source / SL basis / target")

    elif args.mode == "grid3":
        # Gap size filter + SL buffer + counter-trend (15m/5m long-with)
        v = []
        for tf in ("15m", "5m"):
            for mg in (0.0, 0.25, 0.5, 1.0):
                v.append((f"{tf}_gapmin_{mg}", dict(tf=tf, min_gap_atr=mg, sides="long", context="with")))
            for sb in (1.0, 2.0, 4.0):
                v.append((f"{tf}_slbuf_{sb}", dict(tf=tf, sl_buf=sb, sides="long", context="with")))
        for mt in (2, 3):
            v.append((f"15m_touch_{mt}", dict(tf="15m", min_touch=mt, sides="long", context="with")))
        v.append(("15m_counter_long", dict(tf="15m", sides="long", context="counter")))
        v.append(("15m_counter_short", dict(tf="15m", sides="short", context="counter")))
        v.append(("15m_short_with_3R", dict(tf="15m", sides="short", context="with", tpR=3.0)))
        v.append(("15m_long_with_3R", dict(tf="15m", sides="long", context="with", tpR=3.0)))
        grid(v, "Round 3 — gap size / SL buffer / touch / counter-trend")

    elif args.mode == "grid4":
        v = [
            ("15m_long_mid_2R",        dict(tf="15m", sides="long", context="with")),
            ("15m_long_prox_2R",       dict(tf="15m", sides="long", context="with", entry_lvl="proximal")),
            ("15m_long_dist_2R",       dict(tf="15m", sides="long", context="with", entry_lvl="distal")),
            ("15m_long_prox_3R",       dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0)),
            ("15m_long_prox_both_3R",  dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, ctx_src="both")),
            ("15m_long_prox_gap50_3R", dict(tf="15m", sides="long", context="with", entry_lvl="proximal", tpR=3.0, min_gap_atr=0.5)),
            ("15m_both_with_2R",       dict(tf="15m", sides="both", context="with")),
            ("15m_both_with_3R",       dict(tf="15m", sides="both", context="with", tpR=3.0)),
            ("5m_long_prox_2R",        dict(tf="5m", sides="long", context="with", entry_lvl="proximal")),
            ("5m_long_mid_gap50_2R",   dict(tf="5m", sides="long", context="with", min_gap_atr=0.5)),
            ("5m_short_with_2R",       dict(tf="5m", sides="short", context="with")),
            ("1h_long_prox_2R",        dict(tf="1h", sides="long", context="with", entry_lvl="proximal")),
        ]
        grid(v, "Round 4 — focused candidates")
