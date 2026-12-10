#!/usr/bin/env python
"""
MUSE agent N -- "EMA trend + FVG pullback confluence" on NQ/MNQ.

Concept (distinct from prior FVG agents J-M):
  * Trend filter on the chosen TF: price vs EMA(ema_len) with the EMA SLOPE
    in the trend direction.
  * Entry: price PULLS BACK into an FVG whose imbalance zone OVERLAPS (or is
    NEAR) the EMA -- the confluence zone. That means the moving average sits
    inside / against the imbalance, so a retest is a trend pullback to support.
  * LONG only when price > EMA and slope up; SHORT only when price < EMA and
    slope down.
  * SL beyond the far side of the zone; TP = tp_R * R (2R default).

CONSERVATIVE sim (same contract as siblings):
  * signal on bar i close using only bars <= i (no look-ahead)
  * entry at OPEN of bar i+1
  * inside each bar STOP is checked BEFORE TARGET
  * one position at a time; optional max trades/day; forced flat at session end
  * cost in points subtracted from gross PnL before dividing by risk
"""
from __future__ import annotations
import argparse, json
import numpy as np
import pandas as pd

FILES = {
    "IS":  "/tmp/opencode/duka_nq_1m.pkl",          # 2025-01 -> 2026-10  [IN-SAMPLE]
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",   # 2022-01 -> 2024-07  [OUT-OF-REGIME]
}

_CACHE: dict = {}


# ------------------------------------------------------------------ data prep
def load(path: str, tf: int) -> dict:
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
    pc = np.concatenate([[c[0]], c[:-1]])
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=1).mean().values
    # session ids (roll at 18:00 ET so the futures session is one unit)
    date = idx.normalize()
    roll = (idx.hour.values >= 18).astype("timedelta64[D]")
    sess_ts = date + roll
    uniq = pd.Index(pd.unique(sess_ts)).sort_values()
    smap = {t: i for i, t in enumerate(uniq)}
    sess = np.array([smap[t] for t in sess_ts])
    sessions = list(uniq)
    tod = idx.hour.values * 60 + idx.minute.values
    S = len(uniq)
    s_start = np.full(S, -1, dtype=int)
    s_end = np.full(S, -1, dtype=int)
    for s in range(S):
        ii = np.where(sess == s)[0]
        s_start[s] = ii[0]
        s_end[s] = ii[-1] + 1
    out = dict(idx=idx, o=o, h=h, l=l, c=c, atr=atr, sess=sess, sessions=sessions,
               tod=tod, S=S, s_start=s_start, s_end=s_end, n=n, tf=tf, date=df.index)
    _CACHE[key] = out
    return out


def ema_arr(c, span):
    return pd.Series(c).ewm(span=span, adjust=False).mean().values


# ------------------------------------------------------------------ backtest
DEFAULT = dict(
    tf=15,
    ema_len=21,
    slope_lb=5,            # bars for EMA slope; 0 = no slope requirement
    overlap="overlap",     # overlap | near | none  (FVG must contain / be near EMA)
    near_atr=0.5,          # used when overlap == near
    mode="pullback",       # pullback (touch -> with-trend) | reject (fade)
    direction="both",      # both | long | short
    session="rth",         # rth | kz_ny | all
    min_gap_atr=0.10,      # min FVG size / ATR
    max_age=120,           # bars a zone stays live
    disp_atr=0.0,          # displacement bar body >= disp_atr*ATR (0 = off)
    min_risk_atr=0.0,      # skip if stop distance < min_risk_atr*ATR (0 = off)
    sl_mode="zone",        # zone | atr
    sl_buf=0.5,            # pts beyond zone
    atr_mult=1.0,
    tp_R=2.0,
    max_per_day=3,
    cost_points=0.5,
)


def backtest(data: dict, cfg: dict) -> list:
    o, h, l, c = data["o"], data["h"], data["l"], data["c"]
    atr, tod, sess = data["atr"], data["tod"], data["sess"]
    s_end = data["s_end"]
    n = data["n"]
    ema = ema_arr(c, cfg["ema_len"])
    lb = cfg["slope_lb"]
    slope = np.zeros(n)
    if lb > 0:
        slope[lb:] = ema[lb:] - ema[:-lb]

    session = cfg["session"]
    if session == "rth":
        tok = (tod >= 570) & (tod < 960)
    elif session == "kz_ny":
        tok = (tod >= 570) & (tod < 690)
    else:
        tok = np.ones(n, dtype=bool)

    ov = cfg["overlap"]; near_atr = cfg["near_atr"]
    min_gap = cfg["min_gap_atr"]; max_age = cfg["max_age"]
    disp = cfg["disp_atr"]; min_risk_atr = cfg["min_risk_atr"]
    sl_buf = cfg["sl_buf"]; cost = cfg["cost_points"]; tp_R = cfg["tp_R"]
    direction = cfg["direction"]

    bull = []   # (bottom, top, created_idx)  support / demand imbalance
    bear = []   # (bottom, top, created_idx)  supply imbalance
    trades = []
    used: dict = {}
    in_pos_until = -1

    def cf_ok(bot, top, i):
        """confluence: zone must overlap/near the EMA at creation."""
        e = ema[i]
        if ov == "none":
            return True
        if ov == "overlap":
            return bot <= e <= top
        # near
        d = 0.0 if (bot <= e <= top) else min(abs(e - bot), abs(e - top))
        return d <= near_atr * atr[i]

    for i in range(2, n - 1):
        s = sess[i]
        if i > in_pos_until and used.get(s, 0) < cfg["max_per_day"] and tok[i]:
            ci = c[i]
            long_ok = ci > ema[i] and (lb == 0 or slope[i] > 0)
            short_ok = ci < ema[i] and (lb == 0 or slope[i] < 0)
            if direction == "long":
                short_ok = False
            elif direction == "short":
                long_ok = False

            side = None; zone = None
            touched_bull = [z for z in bull if l[i] <= z[1] and h[i] >= z[0]]
            touched_bear = [z for z in bear if h[i] >= z[0] and l[i] <= z[1]]
            if cfg["mode"] == "pullback":
                if touched_bull and long_ok:
                    zone = max(touched_bull, key=lambda z: z[1]); side = "long"
                elif touched_bear and short_ok:
                    zone = min(touched_bear, key=lambda z: z[0]); side = "short"
            else:  # reject/fade (EMA acts as magnet-fade) -- control
                # long when falling INTO a bull zone but price still below EMA? -> fade
                if touched_bull and short_ok:
                    zone = max(touched_bull, key=lambda z: z[1]); side = "short"
                elif touched_bear and long_ok:
                    zone = min(touched_bear, key=lambda z: z[0]); side = "long"

            if side is not None and (i + 1) < s_end[s]:
                entry = o[i + 1]
                if side == "long":
                    sl = (zone[0] - sl_buf) if cfg["sl_mode"] == "zone" else (entry - cfg["atr_mult"] * atr[i])
                    risk = entry - sl
                    tgt = entry + tp_R * risk
                else:
                    sl = (zone[1] + sl_buf) if cfg["sl_mode"] == "zone" else (entry + cfg["atr_mult"] * atr[i])
                    risk = sl - entry
                    tgt = entry - tp_R * risk
                if risk > 0 and risk >= min_risk_atr * atr[i]:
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
                    trades.append(dict(date=str(data["sessions"][s]), side=side, R=R,
                                       reason=reason, entry=float(entry), sl=float(sl),
                                       tgt=float(tgt), exit=float(exit_px), risk=float(risk),
                                       hm=int(tod[i])))
                    used[s] = used.get(s, 0) + 1
                    in_pos_until = ej

        # ---- zone bookkeeping
        if bull:
            bull = [z for z in bull if (i - z[2]) <= max_age and not (l[i] <= z[1])]
        if bear:
            bear = [z for z in bear if (i - z[2]) <= max_age and not (h[i] >= z[0])]
        g = atr[i] * min_gap
        disp_up = True if disp <= 0 else (c[i - 1] - o[i - 1]) >= disp * atr[i - 1]
        disp_dn = True if disp <= 0 else (o[i - 1] - c[i - 1]) >= disp * atr[i - 1]
        if l[i] > h[i - 2] + g and disp_up:
            bot, top = h[i - 2], l[i]
            if cf_ok(bot, top, i):
                bull.append((bot, top, i))
        if h[i] < l[i - 2] - g and disp_dn:
            bot, top = h[i], l[i - 2]
            if cf_ok(bot, top, i):
                bear.append((bot, top, i))

    return trades


# ------------------------------------------------------------------ metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0)
    R = np.array([t["R"] for t in trades])
    wins = R[R > 0]; losses = R[R <= 0]
    pf = (wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 2),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 3),
                PF=round(float(pf), 2) if np.isfinite(pf) else 99.0,
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1))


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


def grid(cfgs):
    rows = []
    print(f"{'variant':<40} | {'IS avgR':>8} {'PF':>5} {'n':>5} | {'OOS avgR':>8} {'PF':>5} {'n':>5} | both")
    for name, over in cfgs:
        cfg = dict(DEFAULT); cfg.update(over)
        mi, ti, si = run("IS", cfg)
        mo, to, so = run("OOS", cfg)
        ok = "YES" if (mi["avgR"] > 0 and mo["avgR"] > 0 and mi["n"] >= 20 and mo["n"] >= 20) else "no"
        print(f"{name:<40} | {mi['avgR']:>8.3f} {mi['PF']:>5.2f} {mi['n']:>5} | "
              f"{mo['avgR']:>8.3f} {mo['PF']:>5.2f} {mo['n']:>5} | {ok}")
        rows.append((name, cfg, mi, mo))
    return rows


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid1")
    args = ap.parse_args()

    if args.mode == "grid1":
        # Core: does the confluence (FVG overlapping EMA) + slope add value?
        g = []
        for tf in (1, 5, 15, 60):
            g.append((f"tf{tf} ema21 ovl slope-avg",
                      dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, tp_R=2.0)))
        # overlap vs near vs none
        for tf in (5, 15, 60):
            g.append((f"tf{tf} ema21 NONE slope",
                      dict(tf=tf, ema_len=21, overlap="none", slope_lb=5)))
            g.append((f"tf{tf} ema21 NEAR(.5atr) slope",
                      dict(tf=tf, ema_len=21, overlap="near", near_atr=0.5, slope_lb=5)))
        # slope on/off
        for tf in (5, 15, 60):
            g.append((f"tf{tf} ema21 ovl NOslope",
                      dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=0)))
        # ema length
        for tf in (5, 15, 60):
            g.append((f"tf{tf} ema50 ovl slope",
                      dict(tf=tf, ema_len=50, overlap="overlap", slope_lb=5)))
            g.append((f"tf{tf} ema9 ovl slope",
                      dict(tf=tf, ema_len=9, overlap="overlap", slope_lb=3)))
        grid(g)

    elif args.mode == "grid2":
        # Session / direction / RR / risk filters on the best-ish TFs
        g = []
        for tf in (5, 15, 60):
            for sess in ("rth", "kz_ny", "all"):
                g.append((f"tf{tf} ema21 ovl slope {sess}",
                          dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, session=sess)))
        for tf in (5, 15, 60):
            g.append((f"tf{tf} LONG only", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, direction="long")))
            g.append((f"tf{tf} SHORT only", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, direction="short")))
        for tf in (5, 15, 60):
            for rr in (1.5, 2.5, 3.0):
                g.append((f"tf{tf} rr{rr}", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, tp_R=rr)))
        grid(g)

    elif args.mode == "grid3":
        # Displacement / gap / risk filters, and the FADE control (mode=reject)
        g = []
        for tf in (15, 60):
            g.append((f"tf{tf} disp1.0", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, disp_atr=1.0)))
            g.append((f"tf{tf} disp1.5", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, disp_atr=1.5)))
            g.append((f"tf{tf} gap.25", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, min_gap_atr=0.25)))
            g.append((f"tf{tf} risk1.0", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, min_risk_atr=1.0)))
            g.append((f"tf{tf} FADE control", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, mode="reject")))
            g.append((f"tf{tf} age60", dict(tf=tf, ema_len=21, overlap="overlap", slope_lb=5, max_age=60)))
        grid(g)

    elif args.mode == "grid4":
        # combos around the survivors: ema50 / tf15-30-60 / rr / risk / disp
        g = []
        for tf in (15, 30, 60):
            for ema in (34, 50, 100):
                g.append((f"tf{tf} ema{ema} ovl slope rr2.5 risk1",
                          dict(tf=tf, ema_len=ema, overlap="overlap", slope_lb=5,
                               tp_R=2.5, min_risk_atr=1.0)))
        for tf in (15, 30, 60):
            g.append((f"tf{tf} ema50 ovl slope rr3 risk1",
                      dict(tf=tf, ema_len=50, overlap="overlap", slope_lb=5,
                           tp_R=3.0, min_risk_atr=1.0)))
            g.append((f"tf{tf} ema50 ovl slope rr2.5 risk1 disp1",
                      dict(tf=tf, ema_len=50, overlap="overlap", slope_lb=5,
                           tp_R=2.5, min_risk_atr=1.0, disp_atr=1.0)))
            g.append((f"tf{tf} ema50 ovl slope rr2.5 risk1 gap.25",
                      dict(tf=tf, ema_len=50, overlap="overlap", slope_lb=5,
                           tp_R=2.5, min_risk_atr=1.0, min_gap_atr=0.25)))
        grid(g)

    elif args.mode == "grid5":
        # Frequency-oriented sweep: how much can we raise n while staying both-positive?
        g = []
        for tf in (10, 15):
            for ema in (21, 34):
                for risk in (0.5, 0.75):
                    g.append((f"tf{tf} ema{ema} rr2.5 risk{risk} rth",
                              dict(tf=tf, ema_len=ema, overlap="overlap", slope_lb=5,
                                   tp_R=2.5, min_risk_atr=risk, session="rth")))
        for tf in (15,):
            for ema in (21, 34, 50):
                g.append((f"tf{tf} ema{ema} rr2 risk1 rth",
                          dict(tf=tf, ema_len=ema, overlap="overlap", slope_lb=5,
                               tp_R=2.0, min_risk_atr=1.0, session="rth")))
                g.append((f"tf{tf} ema{ema} rr2.5 risk1 near",
                          dict(tf=tf, ema_len=ema, overlap="near", near_atr=0.5,
                               slope_lb=5, tp_R=2.5, min_risk_atr=1.0, session="rth")))
        g.append(("tf15 ema34 rr2.5 risk1 kz_ny",
                  dict(tf=15, ema_len=34, overlap="overlap", slope_lb=5, tp_R=2.5,
                       min_risk_atr=1.0, session="kz_ny")))
        g.append(("tf15 ema34 rr2.5 risk1.25 rth",
                  dict(tf=15, ema_len=34, overlap="overlap", slope_lb=5, tp_R=2.5,
                       min_risk_atr=1.25, session="rth")))
        grid(g)

    elif args.mode == "final":
        def tstat(R):
            R = np.asarray(R, float)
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
                reasons[t["reason"]] = reasons.get(t["reason"], 0) + 1
            out["reasons"] = reasons
            yrs = {}
            for t in trades:
                yrs.setdefault(t["date"][:4], []).append(t["R"])
            out["per_year"] = {y: round(float(np.mean(v)), 3) for y, v in sorted(yrs.items())}
            out["per_year_n"] = {y: len(v) for y, v in sorted(yrs.items())}
            return out

        CHOSEN = json.load(open("/tmp/opencode/agent_N_chosen.json"))
        results = []
        for name, cfg in CHOSEN:
            mi, ti, si = run("IS", cfg)
            mo, to, so = run("OOS", cfg)
            Ri = [t["R"] for t in ti]; Ro = [t["R"] for t in to]
            pooled = Ri + Ro
            print(f"\n### {name}")
            print(f"  rule = {cfg}")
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
                print(f"  prop {rf}%: IS pass={pi['pass_rate']}% dd={pi['fail_dd']}% med={pi['med_days']}d"
                      f" | OOS pass={po['pass_rate']}% dd={po['fail_dd']}% med={po['med_days']}d")
            results.append(dict(name=name, cfg=cfg, IS=mi, OOS=mo,
                                t_in=tstat(Ri), t_oos=tstat(Ro), t_pool=tstat(pooled),
                                IS_breakdown=breakdown(ti), OOS_breakdown=breakdown(to),
                                prop=props))
        best = max(results, key=lambda r: min(r["IS"]["avgR"], r["OOS"]["avgR"]))
        json.dump(dict(concept="EMA+FVG confluence", candidates=results,
                       best=best["name"]), open("/tmp/opencode/agent_N_final.json", "w"),
                  indent=1, default=str)
        print(f"\nBEST = {best['name']}")

    elif args.mode == "sens":
        def tstat(R):
            R = np.asarray(R, float)
            return float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)))) if len(R) > 2 else 0.0

        spec = json.load(open("/tmp/opencode/agent_N_chosen.json"))
        base_name, base = spec[0]
        pert = [("cost=0.25", dict(cost_points=0.25)),
                ("cost=1.0", dict(cost_points=1.0)),
                ("cost=2.0", dict(cost_points=2.0)),
                ("slope=off (control)", dict(slope_lb=0)),
                ("overlap=none (control)", dict(overlap="none")),
                ("overlap=near (control)", dict(overlap="near")),
                ("ema=9", dict(ema_len=9)), ("ema=50", dict(ema_len=50)),
                ("kz_ny", dict(session="kz_ny")), ("session=all", dict(session="all")),
                ("tf=fixed", dict()), ("rr=1.5", dict(tp_R=1.5)), ("rr=3.0", dict(tp_R=3.0)),
                ("sl=atr1.0", dict(sl_mode="atr", atr_mult=1.0)),
                ("mpd=1", dict(max_per_day=1)), ("mpd=5", dict(max_per_day=5)),
                ("gap=0.25", dict(min_gap_atr=0.25)), ("age=60", dict(max_age=60))]
        sens = {}
        print(f"--- sensitivity around {base_name} ---")
        for pname, over in pert:
            c2 = dict(base); c2.update(over)
            mi, ti, si = run("IS", c2)
            mo, to, so = run("OOS", c2)
            ok = "YES" if (mi["avgR"] > 0 and mo["avgR"] > 0 and mi["n"] > 10 and mo["n"] > 10) else "no"
            sens[pname] = dict(IS_avgR=mi["avgR"], OOS_avgR=mo["avgR"], IS_PF=mi["PF"],
                               OOS_PF=mo["PF"], IS_n=mi["n"], OOS_n=mo["n"],
                               t_in=tstat([t["R"] for t in ti]), t_oos=tstat([t["R"] for t in to]),
                               both_positive=ok)
            print(f"  {pname:<22} IS {mi['avgR']:>7.3f} PF{mi['PF']:>5.2f} n{mi['n']:>4} | "
                  f"OOS {mo['avgR']:>7.3f} PF{mo['PF']:>5.2f} n{mo['n']:>4} | {ok}")
        json.dump(sens, open("/tmp/opencode/agent_N_sens.json", "w"), indent=1, default=str)
