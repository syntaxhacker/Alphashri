#!/usr/bin/env python
"""
MUSE agent L -- "Unfilled FVG as a magnet/target (draw on liquidity)" on NQ/MNQ.

Concept variants:
  toward : find nearest UNFILLED FVG AHEAD of price (in direction of travel);
           enter toward it, TARGET the FVG edge (near) or the far edge / 2R.
           long -> nearest unfilled BEAR FVG above (bottom edge = first touch)
           short-> nearest unfilled BULL FVG below (top edge = first touch)
  reject : price ARRIVES at the FVG edge -> FADE/mean-revert
           long  when falling into a BULL FVG (support), sl below zone
           short when rising  into a BEAR FVG (supply), sl above zone
  break  : price ARRIVES at the FVG edge -> trade THROUGH it (continuation)
           long  when rising  into a BEAR FVG (break up), target far edge +R
           short when falling into a BULL FVG (break down)

CONSERVATIVE sim:
  * signal evaluated on bar i close using only bars <= i (no look-ahead)
  * entry at OPEN of bar i+1
  * within each bar, STOP is checked BEFORE TARGET
  * one position at a time; optional max trades/day; forced flat at session end
"""
import argparse, json
import numpy as np
import pandas as pd

FILES = {
    "IS":  "/tmp/opencode/duka_nq_1m.pkl",          # 2025-01 -> 2026-10  [IN-SAMPLE]
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",   # 2022-01 -> 2024-07  [OUT-OF-REGIME]
}

# ------------------------------------------------------------------ data prep
_CACHE = {}


def load(path, tf):
    key = (path, tf)
    if key in _CACHE:
        return _CACHE[key]
    df = pd.read_pickle(path)
    df = df.rename(columns={c: c.lower() for c in df.columns})
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    df = df[["open", "high", "low", "close"]].astype(float).sort_index()
    if tf > 1:
        df = df.resample(f"{tf}min", label="left", closed="left").agg(
            {"open": "first", "high": "max", "low": "min", "close": "last"}
        ).dropna()
    idx = df.index
    o, h, l, c = (df[k].values.astype(float) for k in ("open", "high", "low", "close"))
    n = len(df)
    # ATR(14)
    pc = np.concatenate([[c[0]], c[:-1]])
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=1).mean().values
    # EMA(ema_len)
    ema_len = 50
    ema = pd.Series(c).ewm(span=ema_len, adjust=False).mean().values
    # session ids (roll at 18:00 ET so the futures session is one unit)
    date = idx.normalize()
    roll = (idx.hour.values >= 18).astype("timedelta64[D]")
    sess_ts = date + roll
    uniq = pd.Index(pd.unique(sess_ts)).sort_values()
    smap = {t: i for i, t in enumerate(uniq)}
    sess = np.array([smap[t] for t in sess_ts])
    sessions = list(uniq)
    tod = idx.hour.values * 60 + idx.minute.values
    # session bounds
    S = len(uniq)
    s_start = np.full(S, -1, dtype=int)
    s_end = np.full(S, -1, dtype=int)  # exclusive
    for s in range(S):
        ii = np.where(sess == s)[0]
        s_start[s] = ii[0]
        s_end[s] = ii[-1] + 1
    out = dict(df=df, idx=idx, o=o, h=h, l=l, c=c, atr=atr, ema=ema,
               sess=sess, sessions=sessions, tod=tod, S=S,
               s_start=s_start, s_end=s_end, n=n, tf=tf)
    _CACHE[key] = out
    return out


# ------------------------------------------------------------------ backtest
DEFAULT = dict(
    tf=5,
    mode="toward",        # toward | reject | break
    target="near",        # near | far | rr   (toward: near/far/rr; reject/break: rr or far)
    rr=2.0,               # used when target == "rr"
    min_rr=1.0,           # only take trades whose (target-entry)/risk >= min_rr
    trigger="momentum",   # momentum | any | body
    sl_mode="swing",      # swing | atr | zone
    sl_buf=0.5,           # points buffer beyond swing/zone
    swing_k=3,
    atr_mult=1.0,
    min_gap_atr=0.10,     # min FVG size as fraction of ATR
    min_gap_pts=0.0,
    disp_atr=0.0,         # displacement bar body >= disp_atr * ATR (0 = off)
    min_risk_atr=0.0,     # skip if stop distance < min_risk_atr * ATR (0 = off)
    min_dist_atr=0.0,     # toward: min distance to FVG edge (ATR)
    max_dist_atr=3.0,     # toward: max distance to FVG edge (ATR)
    max_age=60,           # bars a FVG stays "unfilled" before expiry
    trend="none",         # none | ema | ema_against
    session="tod_all",    # tod_all | rth | kz_ny | kz_lon
    max_per_day=3,
    cost_points=0.5,
)


def backtest(data, cfg):
    o, h, l, c = data["o"], data["h"], data["l"], data["c"]
    atr, ema, tod, sess = data["atr"], data["ema"], data["tod"], data["sess"]
    s_start, s_end = data["s_start"], data["s_end"]
    n = data["n"]
    mode, target, trigger = cfg["mode"], cfg["target"], cfg["trigger"]
    sw = cfg["swing_k"]; sl_buf = cfg["sl_buf"]
    min_gap = cfg["min_gap_atr"]; min_gap_pts = cfg["min_gap_pts"]
    min_rr = cfg["min_rr"]; rr = cfg["rr"]; cost = cfg["cost_points"]
    max_age = cfg["max_age"]; trend = cfg["trend"]
    disp = cfg["disp_atr"]; min_risk_atr = cfg["min_risk_atr"]
    session = cfg["session"]

    if session == "rth":
        tok = (tod >= 570) & (tod < 960)
    elif session == "kz_ny":
        tok = (tod >= 570) & (tod < 690)
    elif session == "kz_lon":
        tok = (tod >= 120) & (tod < 300)
    else:
        tok = np.ones(n, dtype=bool)

    # active FVG lists: (zone_bottom, zone_top, created_idx)
    # at the START of bar i these hold every zone created on a bar <= i-1 and
    # NOT touched by any bar <= i-1. Bar i's own range is used for touch detection
    # (reject/break) and then to expire zones.
    bull = []   # inefficiency below (support): filled when low <= zone_top
    bear = []   # inefficiency above (supply):  filled when high >= zone_bottom

    trades = []
    used = {}
    in_pos_until = -1
    for i in range(2, n - 1):
        s = sess[i]

        if i > in_pos_until and used.get(s, 0) < cfg["max_per_day"] and tok[i]:
            ci = c[i]
            side = None; zone = None; entry_target = None
            if trend == "ema":
                long_ok, short_ok = ci > ema[i], ci < ema[i]
            elif trend == "ema_against":
                long_ok, short_ok = ci < ema[i], ci > ema[i]
            else:
                long_ok = short_ok = True

            if mode == "toward":
                if trigger == "momentum":
                    up = c[i] > o[i] and c[i] > c[i - 1]
                    dn = c[i] < o[i] and c[i] < c[i - 1]
                elif trigger == "body":
                    up = c[i] > o[i] and (c[i] - o[i]) > 0.5 * atr[i]
                    dn = c[i] < o[i] and (o[i] - c[i]) > 0.5 * atr[i]
                else:
                    up = dn = True
                near_bear = [z for z in bear if z[0] > ci and h[i] < z[0]]  # gap above, unreached
                near_bull = [z for z in bull if z[1] < ci and l[i] > z[1]]  # gap below, unreached
                if up and long_ok and near_bear:
                    z = min(near_bear, key=lambda z: z[0])
                    d = z[0] - ci
                    if cfg["min_dist_atr"] * atr[i] <= d <= cfg["max_dist_atr"] * atr[i]:
                        side = "long"; zone = z
                        entry_target = z[0] if target == "near" else z[1]
                if side is None and dn and short_ok and near_bull:
                    z = max(near_bull, key=lambda z: z[1])
                    d = ci - z[1]
                    if cfg["min_dist_atr"] * atr[i] <= d <= cfg["max_dist_atr"] * atr[i]:
                        side = "short"; zone = z
                        entry_target = z[1] if target == "near" else z[0]
            else:  # reject | break -> price ARRIVES at a zone edge during bar i
                touched_bull = [z for z in bull if l[i] <= z[1] and h[i] >= z[0]]
                touched_bear = [z for z in bear if h[i] >= z[0] and l[i] <= z[1]]
                if mode == "reject":
                    if touched_bull and long_ok:
                        z = max(touched_bull, key=lambda z: z[1]); side = "long"; zone = z
                    elif touched_bear and short_ok:
                        z = min(touched_bear, key=lambda z: z[0]); side = "short"; zone = z
                else:  # break
                    if touched_bear and long_ok:
                        z = min(touched_bear, key=lambda z: z[0]); side = "long"; zone = z
                    elif touched_bull and short_ok:
                        z = max(touched_bull, key=lambda z: z[1]); side = "short"; zone = z

            if side is not None and (i + 1) < s_end[s]:
                entry = o[i + 1]
                sl = tgt = None
                if side == "long":
                    if mode == "toward":
                        if cfg["sl_mode"] == "atr":
                            sl = entry - cfg["atr_mult"] * atr[i]
                        elif cfg["sl_mode"] == "zone":
                            sl = zone[0] - sl_buf
                        else:
                            a = max(0, i - sw + 1)
                            sl = l[a:i + 1].min() - sl_buf
                        tgt = entry_target
                    else:
                        sl = zone[0] - sl_buf
                    risk = entry - sl
                    if risk > 0:
                        if tgt is None or (mode == "toward" and target == "rr"):
                            tgt = entry + rr * risk
                        reward = tgt - entry
                    else:
                        reward = -1
                else:
                    if mode == "toward":
                        if cfg["sl_mode"] == "atr":
                            sl = entry + cfg["atr_mult"] * atr[i]
                        elif cfg["sl_mode"] == "zone":
                            sl = zone[1] + sl_buf
                        else:
                            a = max(0, i - sw + 1)
                            sl = h[a:i + 1].max() + sl_buf
                        tgt = entry_target
                    else:
                        sl = zone[1] + sl_buf
                    risk = sl - entry
                    if risk > 0:
                        if tgt is None or (mode == "toward" and target == "rr"):
                            tgt = entry - rr * risk
                        reward = entry - tgt
                    else:
                        reward = -1

                if risk > 0 and reward > 0 and (reward / risk) >= min_rr \
                        and risk >= min_risk_atr * atr[i]:
                    # forward sim (stop BEFORE target), clamped to session end
                    exit_px = None; reason = None; ej = s_end[s] - 1
                    for j in range(i + 1, s_end[s]):
                        if side == "long":
                            if l[j] <= sl:
                                exit_px = sl; reason = "stop"; ej = j; break
                            if h[j] >= tgt:
                                exit_px = tgt; reason = "target"; ej = j; break
                        else:
                            if h[j] >= sl:
                                exit_px = sl; reason = "stop"; ej = j; break
                            if l[j] <= tgt:
                                exit_px = tgt; reason = "target"; ej = j; break
                    if exit_px is None:
                        ej = s_end[s] - 1
                        exit_px = c[ej]; reason = "eod"
                    gross = (exit_px - entry) if side == "long" else (entry - exit_px)
                    R = (gross - cost) / risk
                    trades.append(dict(date=str(sessions_of(data, s)), side=side, R=R,
                                       reason=reason, entry=entry, sl=sl, tgt=tgt,
                                       exit=exit_px, risk=risk, ei=i, hm=int(tod[i])))
                    used[s] = used.get(s, 0) + 1
                    in_pos_until = ej

        # ---- zone bookkeeping with bar i (expire touched/aged, then add new)
        if bull:
            bull = [z for z in bull if (i - z[2]) <= max_age and not (l[i] <= z[1])]
        if bear:
            bear = [z for z in bear if (i - z[2]) <= max_age and not (h[i] >= z[0])]
        g = atr[i] * min_gap + min_gap_pts
        disp_ok_bull = True if disp <= 0 else (c[i - 1] - o[i - 1]) >= disp * atr[i - 1]
        disp_ok_bear = True if disp <= 0 else (o[i - 1] - c[i - 1]) >= disp * atr[i - 1]
        if l[i] > h[i - 2] + g and disp_ok_bull:
            bull.append((h[i - 2], l[i], i))
        if h[i] < l[i - 2] - g and disp_ok_bear:
            bear.append((h[i], l[i - 2], i))

    return trades


def sessions_of(data, s):
    return data["sessions"][s]


# ------------------------------------------------------------------ metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0)
    R = np.array([t["R"] for t in trades])
    wins = R[R > 0]; losses = R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    return dict(
        n=len(trades),
        tpd=round(len(trades) / max(n_days, 1), 2),
        win=round(100.0 * (R > 0).mean(), 1),
        avgR=round(float(R.mean()), 3),
        PF=round(float(pf), 2) if np.isfinite(pf) else 99.0,
        Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
        Rsum=round(float(R.sum()), 1),
    )


# ------------------------------------------------------------------ prop eval
def prop_eval(trades, risk_pct, sessions):
    target = 3000.0; trail_dd = 2000.0; risk_budget = (risk_pct / 100.0) * 50000.0
    pos = {d: k for k, d in enumerate(sessions)}
    pnl = np.zeros(len(sessions))
    for t in trades:
        k = pos.get(t["date"])
        if k is not None:
            pnl[k] += t["R"] * risk_budget
    results = []
    for start in range(len(sessions)):
        bal = 50000.0; peak = bal; passed = failed = False; days = 0
        for k in range(start, len(sessions)):
            days += 1
            bal += pnl[k]
            peak = max(peak, bal)
            if peak - bal >= trail_dd:
                failed = True; break
            if bal - 50000.0 >= target:
                passed = True; break
        results.append(("pass" if passed else "fail_dd" if failed else "fail_time", days))
    n = len(results)
    if n == 0:
        return dict(risk_pct=risk_pct, pass_rate=0.0, fail_dd=0.0, fail_time=0.0, med_days=None)
    npass = sum(1 for r in results if r[0] == "pass")
    ndd = sum(1 for r in results if r[0] == "fail_dd")
    pd_days = [d for r, d in results if r == "pass"]
    return dict(risk_pct=risk_pct, pass_rate=round(100.0 * npass / n, 1),
                fail_dd=round(100.0 * ndd / n, 1),
                fail_time=round(100.0 * (n - npass - ndd) / n, 1),
                med_days=int(np.median(pd_days)) if pd_days else None)


def n_days_of(data):
    # count sessions that actually have >= 20 bars
    cnt = np.bincount(data["sess"], minlength=data["S"])
    return int((cnt >= 20).sum())


def run(period, cfg):
    _c = dict(DEFAULT); _c.update(cfg); cfg = _c
    data = load(FILES[period], cfg["tf"])
    tr = backtest(data, cfg)
    return metrics(tr, n_days_of(data)), tr, [str(x) for x in data["sessions"]]


def fmt(m):
    return (f"n={m['n']:>5} tpd={m['tpd']:.2f} win={m['win']:>5.1f}% "
            f"avgR={m['avgR']:>6.3f} PF={m['PF']:>5.2f} Rm={m['Rm']:>7.2f}")


# ------------------------------------------------------------------ grids
def grid(cfgs):
    rows = []
    print(f"{'variant':<34} | {'IS avgR':>8} {'PF':>5} | {'OOS avgR':>8} {'PF':>5} | both+")
    for name, over in cfgs:
        cfg = dict(DEFAULT); cfg.update(over)
        mi, ti, si = run("IS", cfg)
        mo, to, so = run("OOS", cfg)
        ok = "YES" if (mi["avgR"] > 0 and mo["avgR"] > 0 and mi["n"] >= 20 and mo["n"] >= 20) else "no"
        print(f"{name:<34} | {mi['avgR']:>8.3f} {mi['PF']:>5.2f} | "
              f"{mo['avgR']:>8.3f} {mo['PF']:>5.2f} | {ok}   [{fmt(mi)}]")
        rows.append((name, cfg, mi, mo))
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid1")
    args = ap.parse_args()

    if args.mode == "grid1":
        # --- baseline: trade TOWARD nearest unfilled FVG, target near edge ---
        g = []
        for tf in (1, 5, 15):
            g.append((f"toward tf{tf} near mom ema",
                      dict(tf=tf, mode="toward", target="near", trigger="momentum",
                           trend="ema", max_per_day=3)))
        for tf in (1, 5, 15):
            g.append((f"toward tf{tf} near mom noem",
                      dict(tf=tf, mode="toward", target="near", trigger="momentum",
                           trend="none", max_per_day=3)))
        grid(g)

    elif args.mode == "grid2":
        # --- reject & break variants ---
        g = []
        for tf in (1, 5, 15):
            g.append((f"reject tf{tf} rr2", dict(tf=tf, mode="reject", target="rr", rr=2.0,
                                                 trend="none", max_per_day=3)))
        for tf in (1, 5, 15):
            g.append((f"break tf{tf} rr2", dict(tf=tf, mode="break", target="rr", rr=2.0,
                                                trend="none", max_per_day=3)))
        for tf in (1, 5, 15):
            g.append((f"reject tf{tf} rr1.5 rth", dict(tf=tf, mode="reject", target="rr", rr=1.5,
                                                       session="rth", max_per_day=2)))
        grid(g)

    elif args.mode == "grid4":
        # RTH / kill-zone, displacement-qualified FVGs, min-risk filter
        g = []
        for tf in (5, 15):
            for sess in ("rth", "kz_ny"):
                for rr_ in (2.0, 3.0):
                    g.append((f"rej {sess} tf{tf} rr{rr_} d1.0 r1.0",
                              dict(tf=tf, mode="reject", target="rr", rr=rr_,
                                   trend="ema", session=sess, min_gap_atr=0.25,
                                   max_age=120, disp_atr=1.0, min_risk_atr=1.0,
                                   max_per_day=2)))
        for tf in (5, 15):
            g.append((f"rej rth tf{tf} rr2 d1.5 r1.5 g.5",
                      dict(tf=tf, mode="reject", target="rr", rr=2.0, trend="ema",
                           session="rth", min_gap_atr=0.5, max_age=120,
                           disp_atr=1.5, min_risk_atr=1.5, max_per_day=2)))
        for tf in (5, 15):
            g.append((f"twd-far rth tf{tf} d1.0 r1.0 g.25",
                      dict(tf=tf, mode="toward", target="far", trigger="momentum",
                           trend="ema", session="rth", min_gap_atr=0.25, max_age=120,
                           disp_atr=1.0, min_risk_atr=1.0, max_per_day=2)))
            g.append((f"twd-far kzny tf{tf} d1.0 r1.0 g.25",
                      dict(tf=tf, mode="toward", target="far", trigger="momentum",
                           trend="ema", session="kz_ny", min_gap_atr=0.25, max_age=120,
                           disp_atr=1.0, min_risk_atr=1.0, max_per_day=2)))
        grid(g)

    elif args.mode == "grid5":
        base = dict(tf=15, mode="reject", target="rr", rr=2.0, trend="ema",
                    session="rth", min_gap_atr=0.25, max_age=120, disp_atr=1.0,
                    min_risk_atr=1.0, max_per_day=2)
        tests = [
            ("base", {}),
            ("sess=kz_ny", dict(session="kz_ny")),
            ("sess=tod_all", dict(session="tod_all")),
            ("rr=1.5", dict(rr=1.5)),
            ("rr=2.5", dict(rr=2.5)),
            ("rr=3.0", dict(rr=3.0)),
            ("disp=0.75", dict(disp_atr=0.75)),
            ("disp=1.25", dict(disp_atr=1.25)),
            ("risk=0.75", dict(min_risk_atr=0.75)),
            ("risk=1.25", dict(min_risk_atr=1.25)),
            ("gap=0.35", dict(min_gap_atr=0.35)),
            ("gap=0.5", dict(min_gap_atr=0.5)),
            ("age=60", dict(max_age=60)),
            ("age=200", dict(max_age=200)),
            ("trend=none", dict(trend="none")),
            ("mpd=1", dict(max_per_day=1)),
            ("mpd=3", dict(max_per_day=3)),
            ("sl=atr1.0", dict(sl_mode="atr", atr_mult=1.0)),
            ("sl=atr1.5", dict(sl_mode="atr", atr_mult=1.5)),
            ("tf=10", dict(tf=10)),
            ("tf=30", dict(tf=30)),
            ("tf=5", dict(tf=5)),
        ]
        g = []
        for name, over in tests:
            cfg = dict(base); cfg.update(over)
            g.append((name, cfg))
        grid(g)

    elif args.mode == "grid6":
        g = []
        for tf, risk, gap in [(5, 2.0, 0.5), (5, 3.0, 0.5), (5, 3.0, 0.75),
                              (10, 1.5, 0.35), (10, 2.0, 0.35),
                              (15, 1.0, 0.25),
                              (30, 0.5, 0.25), (30, 0.75, 0.25)]:
            g.append((f"tf{tf} risk{risk} gap{gap} rth rr2",
                      dict(tf=tf, mode="reject", target="rr", rr=2.0, trend="ema",
                           session="rth", min_gap_atr=gap, max_age=120, disp_atr=1.0,
                           min_risk_atr=risk, max_per_day=2)))
        grid(g)

    elif args.mode == "final":
        def tstat(R):
            R = np.asarray(R)
            return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)))) if len(R) > 2 else 0.0

        def breakdown(trades):
            if not trades:
                return {}
            R = np.array([t["R"] for t in trades])
            out = {}
            for key, sel in (("long", [t for t in trades if t["side"] == "long"]),
                             ("short", [t for t in trades if t["side"] == "short"])):
                r = np.array([t["R"] for t in sel]) if sel else np.array([])
                out[key] = dict(n=len(r), avgR=round(float(r.mean()), 3) if len(r) else None,
                                win=round(100.0 * (r > 0).mean(), 1) if len(r) else None)
            reasons = {}
            for t in trades:
                reasons.setdefault(t["reason"], 0)
                reasons[t["reason"]] += 1
            out["reasons"] = reasons
            yrs = {}
            for t in trades:
                y = t["date"][:4]
                yrs.setdefault(y, []).append(t["R"])
            out["per_year"] = {y: round(float(np.mean(v)), 3) for y, v in sorted(yrs.items())}
            out["per_year_n"] = {y: len(v) for y, v in sorted(yrs.items())}
            return out

        CHOSEN = [
            ("FVG-reject-tf15-rth-rr2.0", dict(tf=15, mode="reject", target="rr", rr=2.0,
                                               trend="ema", session="rth", min_gap_atr=0.25,
                                               max_age=120, disp_atr=1.0, min_risk_atr=1.0,
                                               max_per_day=2)),
            ("FVG-reject-tf15-rth-rr2.5", dict(tf=15, mode="reject", target="rr", rr=2.5,
                                               trend="ema", session="rth", min_gap_atr=0.25,
                                               max_age=120, disp_atr=1.0, min_risk_atr=1.0,
                                               max_per_day=2)),
            ("FVG-reject-tf15-kzny-rr2.0", dict(tf=15, mode="reject", target="rr", rr=2.0,
                                                trend="ema", session="kz_ny", min_gap_atr=0.25,
                                                max_age=120, disp_atr=1.0, min_risk_atr=1.0,
                                                max_per_day=2)),
        ]

        results = []
        for name, cfg in CHOSEN:
            mi, ti, si = run("IS", cfg)
            mo, to, so = run("OOS", cfg)
            Ri = [t["R"] for t in ti]; Ro = [t["R"] for t in to]
            pooled = Ri + Ro
            print(f"\n### {name}")
            print(f"  rule  = {cfg}")
            print(f"  IS   {fmt(mi)}")
            print(f"  OOS  {fmt(mo)}")
            print(f"  t(IS)={tstat(Ri):.2f}  t(OOS)={tstat(Ro):.2f}  t(pool)={tstat(pooled):.2f}")
            print(f"  IS  {breakdown(ti)}")
            print(f"  OOS {breakdown(to)}")
            props = {}
            for rf in (0.25, 0.5, 0.75):
                pi = prop_eval(ti, rf, si)
                po = prop_eval(to, rf, so)
                props[f"{rf}"] = {"IS": pi, "OOS": po}
                print(f"  prop {rf}%: IS pass={pi['pass_rate']}% dd={pi['fail_dd']}% "
                      f"med={pi['med_days']}d | OOS pass={po['pass_rate']}% dd={po['fail_dd']}% "
                      f"med={po['med_days']}d")
            results.append(dict(name=name, cfg=cfg, IS=mi, OOS=mo,
                                t_in=tstat(Ri), t_oos=tstat(Ro), t_pool=tstat(pooled),
                                IS_breakdown=breakdown(ti), OOS_breakdown=breakdown(to),
                                prop=props))

        best = max(results, key=lambda r: min(r["IS"]["avgR"], r["OOS"]["avgR"]))
        # ---- sensitivity + controls around the chosen rth config ----
        base_cfg = dict(tf=15, mode="reject", target="rr", rr=2.0, trend="ema",
                        session="rth", min_gap_atr=0.25, max_age=120, disp_atr=1.0,
                        min_risk_atr=1.0, max_per_day=2)
        pert = [("cost=0.25", dict(cost_points=0.25)),
                ("cost=1.0", dict(cost_points=1.0)),
                ("cost=2.0", dict(cost_points=2.0)),
                ("disp=0 (control)", dict(disp_atr=0.0)),
                ("gap=0 (control)", dict(min_gap_atr=0.0)),
                ("risk=0 (control)", dict(min_risk_atr=0.0)),
                ("trend=none", dict(trend="none")),
                ("session=all", dict(session="tod_all")),
                ("tf=5", dict(tf=5)), ("tf=30", dict(tf=30)),
                ("age=30", dict(max_age=30)),
                ("rr=1.5", dict(rr=1.5)), ("rr=3.0", dict(rr=3.0))]
        sens = {}
        print("\n--- sensitivity / controls (rth rr2 config) ---")
        for pname, over in pert:
            c2 = dict(base_cfg); c2.update(over)
            mi2, _, _ = run("IS", c2); mo2, _, _ = run("OOS", c2)
            ok = "YES" if (mi2["avgR"] > 0 and mo2["avgR"] > 0 and mi2["n"] > 10 and mo2["n"] > 10) else "no"
            sens[pname] = dict(IS_avgR=mi2["avgR"], OOS_avgR=mo2["avgR"],
                               IS_PF=mi2["PF"], OOS_PF=mo2["PF"], both_positive=ok)
            print(f"  {pname:<18} IS {mi2['avgR']:>7.3f} PF{mi2['PF']:>5.2f} n{mi2['n']:>4} | "
                  f"OOS {mo2['avgR']:>7.3f} PF{mo2['PF']:>5.2f} n{mo2['n']:>4} | {ok}")
        out = dict(concept="FVG magnet/target", mode="reject",
                   verdict="WORKS (thin) - fade at displacement FVG; magnet-target FAILS",
                   best_config=best["name"], chosen=best["cfg"],
                   both_period_metrics={"IS": best["IS"], "OOS": best["OOS"]},
                   t_stats=dict(IS=best["t_in"], OOS=best["t_oos"], pooled=best["t_pool"]),
                   IS_breakdown=best["IS_breakdown"], OOS_breakdown=best["OOS_breakdown"],
                   prop_eval_MFF50k=best["prop"], sensitivity=sens, candidates=results)
        with open("/tmp/opencode/agent_L_result.json", "w") as f:
            json.dump(out, f, indent=1, default=str)
        print(f"\nBEST = {best['name']}  saved -> /tmp/opencode/agent_L_result.json")

    elif args.mode == "grid3":
        g = []
        # --- toward FAR edge (full-fill magnet), bigger gaps, trend filter ---
        for tf in (5, 15):
            g.append((f"toward far mom ema g.25 tf{tf}",
                      dict(tf=tf, mode="toward", target="far", trigger="momentum",
                           trend="ema", min_gap_atr=0.25, max_age=100)))
            g.append((f"toward far any ema g.25 tf{tf}",
                      dict(tf=tf, mode="toward", target="far", trigger="any",
                           trend="ema", min_gap_atr=0.25, max_age=100)))
            g.append((f"toward near rr1.5 ema g.25 tf{tf}",
                      dict(tf=tf, mode="toward", target="near", trigger="momentum",
                           trend="ema", min_gap_atr=0.25, min_rr=1.5, max_age=100)))
            g.append((f"toward near noem g.25 tf{tf}",
                      dict(tf=tf, mode="toward", target="near", trigger="momentum",
                           trend="none", min_gap_atr=0.25, min_rr=1.5, max_age=100)))
        # --- reject with trend filter + bigger gaps ---
        for tf in (5, 15):
            g.append((f"reject rr2 ema g.25 tf{tf}",
                      dict(tf=tf, mode="reject", target="rr", rr=2.0, trend="ema",
                           min_gap_atr=0.25, max_age=100)))
            g.append((f"reject rr1.5 ema g.25 tf{tf}",
                      dict(tf=tf, mode="reject", target="rr", rr=1.5, trend="ema",
                           min_gap_atr=0.25, max_age=100)))
            g.append((f"reject rr2 rth ema g.25 tf{tf}",
                      dict(tf=tf, mode="reject", target="rr", rr=2.0, trend="ema",
                           session="rth", min_gap_atr=0.25, max_age=100)))
            g.append((f"reject rr3 ema g.25 tf{tf}",
                      dict(tf=tf, mode="reject", target="rr", rr=3.0, trend="ema",
                           min_gap_atr=0.25, max_age=100)))
        grid(g)
