#!/usr/bin/env python
"""
Agent AC - ICT/SMC "Equal Highs / Equal Lows (EQH/EQL) liquidity-pool sweep" on NQ/MNQ.

Concept
-------
Clusters of CONFIRMED fractal swings at (near-)equal prices are stop clusters:
  * equal highs (EQH) = buy-side liquidity sitting above
  * equal lows  (EQL) = sell-side liquidity sitting below
When price RUNS the pool and FAILS to hold beyond (a sweep: wick through by a
buffer, close back inside) it is assumed to reverse.

Mechanical definition (all causal):
  1. fractal swings with lookback L (confirmed L bars later)
  2. cluster swings within tol = tol_mult * ATR, anchored to the FIRST swing so
     the level never drifts; pool arms at the min_touches-th confirmed touch
  3. sweep = FIRST bar in [arm+min_age, arm+max_age] whose high > EQH+buf
     (or low < EQL-buf); if it CLOSES back inside -> FADE, else -> BREAK
  4. entries: market-on-reclaim (next open) / limit at pool retest / limit at
     FVG left by the reclaim; SL beyond the sweep extreme; TP fixed 2R/3R or
     the nearest opposing pool.

Conservative engine: fills only on bars AFTER the signal bar; stop checked
BEFORE target within a bar; if a limit bar opens beyond the limit, fill at OPEN;
one position at a time; flat at session end. No look-ahead.

Attribution: EQH/EQL clustered sweep vs (a) plain single-swing sweep at the same
frequency, (b) prior-N-bar level sweep, (c) the BREAKOUT continuation arm, and
(d) a same-frequency random-entry placebo.

Data (1m OHLCV, UTC -> America/New_York):
  IN  : /tmp/opencode/duka_nq_1m.pkl          2025-01 -> 2026-10
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl   2022-01 -> 2024-07
Out: /tmp/opencode/agent_AC_result.json
"""
import argparse
import json
import numpy as np
import pandas as pd

FILES = {
    "in": "/tmp/opencode/duka_nq_1m.pkl",
    "oos": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
TF_RULE = {"1m": "1min", "5m": "5min", "15m": "15min", "30m": "30min", "1h": "60min"}

BASE = dict(
    tf="5m",
    session="rth",          # rth | all
    side_mode="both",       # both | long | short
    L=3,                    # fractal lookback (bars)
    tol_mult=0.15,          # cluster tolerance in ATR units
    min_touches=2,          # swings needed to arm a pool
    min_age=0,              # bars the pool must age before a sweep counts
    max_age=120,            # bars a pool stays valid
    sweep_buf=0.5,          # points beyond the level to count the run
    reclaim_margin=0.0,     # close buffer back inside
    entry_mode="market",    # market | limit_pool | limit_fvg
    entry_expire=6,         # bars a limit stays armed
    sl_buf=1.0,             # points beyond the sweep extreme for the stop
    sweep_ext_win=1,        # bars of sweep-extreme lookback (>=1)
    tp_mode="fixed",        # fixed | oppool
    tpR=2.0,
    disp_mult=0.0,          # require |body| >= disp_mult*ATR on the reclaim bar
    kz_start=RTH_LO,
    kz_end=11 * 60 + 30,    # NY-AM kill zone by default
    entry_cutoff=15 * 60 + 15,
    max_per_day=2,
    max_hold=0,             # 0 = session-bounded only
    cost_points=1.0,
    allow_fade=True,
    allow_break=False,      # continuation arm only when True
    plain_swing=False,      # control: no equal-clustering (min_touches=1)
    reclaim_window=1,       # bars after the sweep bar to reclaim
    anchor="first",         # first | extreme (pool level update rule)
    prevday_bias="none",    # none | with | against
    vwap_bias=False,        # require trade on the session-VWAP side
    seed=7,
)

_CACHE = {}


# ------------------------------------------------------------------ data prep
def load(path):
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert("America/New_York")
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    return df[["open", "high", "low", "close", "volume"]].astype(float)


def make_frame(df, tf, session):
    if session == "rth":
        m = df.index.hour * 60 + df.index.minute
        sub = df[(m >= RTH_LO) & (m < RTH_HI)]
        origin = pd.Timestamp("2000-01-01 09:30", tz="America/New_York")
    else:
        sub = df
        origin = pd.Timestamp("2000-01-01 00:00", tz="America/New_York")
    f = sub.resample(TF_RULE[tf], origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    return f


def prepare(which, tf, session):
    key = (which, tf, session)
    if key in _CACHE:
        return _CACHE[key]
    f = make_frame(load(FILES[which]), tf, session)
    h = f["high"].values.astype(float)
    l = f["low"].values.astype(float)
    c = f["close"].values.astype(float)
    o = f["open"].values.astype(float)
    n = len(f)
    atr = (f["high"] - f["low"]).rolling(14).mean().values
    hm = (f.index.hour * 60 + f.index.minute).values.astype(int)
    day = f.index.normalize().values.astype("datetime64[D]").astype(int)
    days = np.unique(day)
    # session VWAP
    tp = (f["high"] + f["low"] + f["close"]) / 3.0
    vol = f["volume"].replace(0, np.nan).fillna(1.0)
    pv = (tp * vol).groupby(f.index.normalize()).cumsum()
    cv = vol.groupby(f.index.normalize()).cumsum()
    vwap = (pv / cv).values
    # prior-day bias
    dd = f.groupby(f.index.normalize()).agg(o=("open", "first"), c=("close", "last"))
    dd["bull"] = (dd["c"] > dd["o"]).astype(float)
    dd["prevbull"] = dd["bull"].shift(1)
    prevbull = f.index.normalize().map(dd["prevbull"]).values.astype(float)
    meta = dict(
        h=h, l=l, c=c, o=o, n=n, atr=atr, hm=hm, day=day, vwap=vwap, prevbull=prevbull,
        n_days=len(days), days=days,
        sessions=[str(np.datetime64(int(x), "D")) for x in days],
        index=f.index,
    )
    _CACHE[key] = meta
    return meta


# ------------------------------------------------------------------ swings/pools
def swing_events(M, L, plain):
    """Return arrays (bar, price, side) of CONFIRMED fractal swings.
    bar = confirmation bar (swing_bar + L); side +1 high, -1 low."""
    h, l, n = M["h"], M["l"], M["n"]
    hi = pd.Series(h).rolling(2 * L + 1, center=True).max().values == h
    lo = pd.Series(l).rolling(2 * L + 1, center=True).min().values == l
    bars, prices, sides = [], [], []
    idx = np.flatnonzero(hi)
    for i in idx:
        cb = i + L
        if cb < n:
            bars.append(cb); prices.append(h[i]); sides.append(1)
    idx = np.flatnonzero(lo)
    for i in idx:
        cb = i + L
        if cb < n:
            bars.append(cb); prices.append(l[i]); sides.append(-1)
    order = np.argsort(bars, kind="stable")
    return (np.array(bars)[order], np.array(prices)[order], np.array(sides)[order])


def build_pools(M, cfg):
    """Cluster confirmed swings into anchored pools. Returns list of
    (side, level, arm_bar, last_bar)."""
    L = cfg["L"]
    eb, ep, es = swing_events(M, L, cfg["plain_swing"])
    atr = M["atr"]
    if cfg["plain_swing"]:
        min_touch = 1
    else:
        min_touch = cfg["min_touches"]
    tol_mult = cfg["tol_mult"]
    max_age = cfg["max_age"]
    active = []
    out = []
    for k in range(len(eb)):
        bar = int(eb[k]); price = float(ep[k]); side = int(es[k])
        a = atr[bar]
        if not np.isfinite(a) or a <= 0:
            continue
        tol = tol_mult * a
        active = [p for p in active if bar - p["last"] <= max_age]
        matched = None
        for p in active:
            if p["side"] == side and abs(price - p["level"]) <= tol:
                matched = p; break
        if matched is not None:
            matched["touches"] += 1
            matched["last"] = bar
            if cfg["anchor"] == "extreme":
                matched["level"] = (max(matched["level"], price) if side == 1
                                    else min(matched["level"], price))
            if matched["touches"] == min_touch and matched["arm"] is None:
                matched["arm"] = bar
                out.append((matched["side"], matched["level"], bar, bar))
        else:
            p = dict(side=side, level=price, first=bar, last=bar, touches=1,
                     arm=(bar if min_touch <= 1 else None))
            active.append(p)
            if p["arm"] is not None:
                out.append((p["side"], p["level"], bar, bar))
    return out


def build_pools_priorN(M, cfg):
    """Control: prior-N-bar Donchian level treated as a one-touch pool."""
    N = 20
    h, l, n = M["h"], M["l"], M["n"]
    hh = pd.Series(h).rolling(N).max().shift(1).values
    ll = pd.Series(l).rolling(N).min().shift(1).values
    out = []
    for i in range(N + 1, n):
        if np.isfinite(hh[i]):
            out.append((1, float(hh[i]), i, i))
        if np.isfinite(ll[i]):
            out.append((-1, float(ll[i]), i, i))
    return out


# ------------------------------------------------------------------ simulation
def simulate(M, pools, cfg):
    h, l, c, o = M["h"], M["l"], M["c"], M["o"]
    atr, hm, dayid, n = M["atr"], M["hm"], M["day"], M["n"]
    buf = cfg["sweep_buf"]; rm = cfg["reclaim_margin"]
    min_age = cfg["min_age"]; max_age = cfg["max_age"]
    kz0, kz1 = cfg["kz_start"], cfg["kz_end"]
    side_mode = cfg["side_mode"]
    sl_buf = cfg["sl_buf"]; tpR = cfg["tpR"]; tp_mode = cfg["tp_mode"]
    ewin = max(1, cfg["sweep_ext_win"])
    emode = cfg["entry_mode"]; eexp = cfg["entry_expire"]
    cost = cfg["cost_points"]; mh = cfg["max_hold"]
    disp = cfg["disp_mult"]; cutoff = cfg["entry_cutoff"]
    allow_fade = cfg["allow_fade"]; allow_break = cfg["allow_break"]

    # ---- candidate signals (first run at each armed pool)
    rw = max(1, cfg["reclaim_window"])
    sigs = []
    for (side, level, arm, last) in pools:
        if arm is None or arm >= n - 1:
            continue
        a = arm + min_age
        b = min(arm + max_age, n - 1)
        if a > b:
            continue
        if side == 1:
            cond = h[a:b + 1] > level + buf
        else:
            cond = l[a:b + 1] < level - buf
        j = np.flatnonzero(cond)
        if len(j) == 0:
            continue
        t0 = a + int(j[0])
        # classify within the reclaim window
        t = None; x0 = t0; x1 = t0; kind = None
        for u in range(t0, min(t0 + rw, n)):
            if side == 1:
                if c[u] < level - rm:
                    t = u; kind = "fade"; break
                if c[u] > level + rm:
                    t = u; kind = "break"; break
            else:
                if c[u] > level + rm:
                    t = u; kind = "fade"; break
                if c[u] < level - rm:
                    t = u; kind = "break"; break
        if t is None:
            continue
        if kind == "fade" and not allow_fade:
            continue
        if kind == "break" and not allow_break:
            continue
        x0 = max(0, t0 - ewin + 1); x1 = t + 1
        sigs.append((t, side, level, kind, float(h[x0:x1].max()), float(l[x0:x1].min())))
    sigs.sort(key=lambda z: z[0])

    vwap = M["vwap"]; prevbull = M["prevbull"]
    # ---- process sequentially, one position at a time
    trades = []
    busy = -1
    daycount = {}
    for (t, side, level, kind, sweep_hi, sweep_lo) in sigs:
        if t <= busy or t >= n - 1:
            continue
        direction = (-side) if kind == "fade" else side
        if direction == 1 and side_mode == "short":
            continue
        if direction == -1 and side_mode == "long":
            continue
        if not (kz0 <= hm[t] < kz1) or hm[t] >= cutoff:
            continue
        # confluence gates
        if cfg["vwap_bias"]:
            vw = vwap[t]
            if np.isfinite(vw):
                if direction == 1 and not (c[t] >= vw):
                    continue
                if direction == -1 and not (c[t] <= vw):
                    continue
        if cfg["prevday_bias"] != "none":
            pb = prevbull[t]
            if np.isfinite(pb):
                if cfg["prevday_bias"] == "with":
                    if direction == 1 and pb < 0.5:
                        continue
                    if direction == -1 and pb > 0.5:
                        continue
                else:  # against
                    if direction == 1 and pb > 0.5:
                        continue
                    if direction == -1 and pb < 0.5:
                        continue
        d = int(dayid[t])
        if daycount.get(d, 0) >= cfg["max_per_day"]:
            continue
        # displacement requirement on the reclaim / break bar
        if disp > 0:
            a = atr[t]
            if not np.isfinite(a) or a <= 0:
                continue
            body = abs(c[t] - o[t])
            if body < disp * a:
                continue
            if direction == 1 and not (c[t] > o[t]):
                continue
            if direction == -1 and not (c[t] < o[t]):
                continue

        # ---- entry
        if emode == "market":
            if int(dayid[t + 1]) != d:
                continue
            ebar = t + 1
            entry = o[ebar]
        elif emode == "limit_pool":
            ebar = None; entry = None
            for j in range(t + 1, min(t + 1 + eexp, n)):
                if int(dayid[j]) != d:
                    break
                if direction == -1:
                    if h[j] >= level:
                        entry = o[j] if o[j] >= level else level
                        ebar = j; break
                else:
                    if l[j] <= level:
                        entry = o[j] if o[j] <= level else level
                        ebar = j; break
            if ebar is None:
                continue
        elif emode == "limit_fvg":
            if t < 2:
                continue
            if direction == -1:
                if not (c[t] < l[t - 2]):
                    continue
                edge = h[t]
            else:
                if not (c[t] > h[t - 2]):
                    continue
                edge = l[t]
            ebar = None; entry = None
            for j in range(t + 1, min(t + 1 + eexp, n)):
                if int(dayid[j]) != d:
                    break
                if direction == -1:
                    if h[j] >= edge:
                        entry = o[j] if o[j] >= edge else edge
                        ebar = j; break
                else:
                    if l[j] <= edge:
                        entry = o[j] if o[j] <= edge else edge
                        ebar = j; break
            if ebar is None:
                continue
        else:
            raise ValueError(emode)

        if not np.isfinite(entry) or entry <= 0:
            continue

        # ---- SL / TP (stop placed on the opposite side of the signal bar range)
        if direction == -1:
            sl = sweep_hi + sl_buf
            risk = sl - entry
            if risk <= 0:
                continue
            if tp_mode == "fixed":
                tp = entry - tpR * risk
            else:
                cand = [pl for (s, pl, arm2, l2) in pools
                        if arm2 <= t and pl < entry and (entry - pl) >= 0.3 * risk]
                tp = max(cand) if cand else entry - tpR * risk
            if tp >= entry:
                continue
        else:
            sl = sweep_lo - sl_buf
            risk = entry - sl
            if risk <= 0:
                continue
            if tp_mode == "fixed":
                tp = entry + tpR * risk
            else:
                cand = [pl for (s, pl, arm2, l2) in pools
                        if arm2 <= t and pl > entry and (pl - entry) >= 0.3 * risk]
                tp = min(cand) if cand else entry + tpR * risk
            if tp <= entry:
                continue

        # ---- forward sim (stop first, session-bounded)
        end = n - 1 if mh <= 0 else min(ebar + mh, n - 1)
        exit_px = None; exit_bar = None; reason = None
        for j in range(ebar, end + 1):
            if int(dayid[j]) != d:
                exit_bar = j - 1
                exit_px = c[exit_bar]
                reason = "eod"; break
            if direction == -1:
                if h[j] >= sl:
                    exit_px = sl; exit_bar = j; reason = "stop"; break
                if l[j] <= tp:
                    exit_px = tp; exit_bar = j; reason = "target"; break
            else:
                if l[j] <= sl:
                    exit_px = sl; exit_bar = j; reason = "stop"; break
                if h[j] >= tp:
                    exit_px = tp; exit_bar = j; reason = "target"; break
        if exit_px is None:
            exit_bar = end if end >= ebar else ebar
            exit_px = c[exit_bar]; reason = "time"

        gross = (entry - exit_px) if direction == -1 else (exit_px - entry)
        R = (gross - cost) / risk
        trades.append(dict(date=str(np.datetime64(int(d), "D")),
                           side=("short" if direction == -1 else "long"),
            R=float(R), risk=float(risk), reason=reason, hm=int(hm[t])))
        busy = exit_bar
        daycount[d] = daycount.get(d, 0) + 1
    return trades


# ------------------------------------------------------------------ metrics
def metrics(trades, n_days):
    if not trades:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    R = np.array([t["R"] for t in trades])
    pos = R[R > 0].sum(); neg = -R[R <= 0].sum()
    pf = (pos / neg) if neg > 0 else 99.0
    tstat = float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)))) if len(R) > 2 and R.std(ddof=1) > 0 else 0.0
    return dict(n=len(trades), tpd=round(len(trades) / max(n_days, 1), 2),
                win=round(100.0 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 3),
                PF=round(float(pf), 2), Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(tstat, 2))


def run(which, cfg):
    M = prepare(which, cfg["tf"], cfg["session"])
    if cfg.get("_priorN"):
        pools = build_pools_priorN(M, cfg)
    else:
        pools = build_pools(M, cfg)
    tr = simulate(M, pools, cfg)
    m = metrics(tr, M["n_days"])
    m["_trades"] = tr
    m["_sessions"] = M["sessions"]
    return m


def fmt(m):
    return (f"n={m['n']:>4} tpd={m['tpd']:.2f} win={m['win']:>5.1f}% "
            f"avgR={m['avgR']:>6.3f} PF={m['PF']:>5.2f} Rm={m['Rm']:>6.2f} t={m['t']:>5.2f}")


# ------------------------------------------------------------------ prop eval
def prop_eval(trades, risk_pct, sessions):
    """MFF $50k Builder: target +$3k, $2k EOD-trailing DD, $1k daily pause.
    Rolling start at every session; trade-level daily-loss soft pause."""
    target, trail, daily = 3000.0, 2000.0, 1000.0
    rb = (risk_pct / 100.0) * 50000.0
    sindex = {s: k for k, s in enumerate(sessions)}
    seq = []
    for t in trades:
        k = sindex.get(t["date"])
        if k is not None:
            seq.append((k, t["R"] * rb))
    seq.sort(key=lambda z: z[0])
    results = []
    for start in range(len(sessions)):
        eq, hwm = 50000.0, 50000.0
        cur = None; day_pnl = 0.0; passed = failed = False; dn = 0
        for k, pnl in seq:
            if k < start:
                continue
            if k != cur:
                if cur is not None:
                    hwm = max(hwm, eq)
                    if eq < hwm - trail:
                        failed = True; break
                cur = k; day_pnl = 0.0; dn += 1
            if day_pnl <= -daily:
                continue
            eq += pnl; day_pnl += pnl
            if eq - 50000.0 >= target:
                passed = True; break
        if not passed and not failed:
            hwm = max(hwm, eq)
            if eq < hwm - trail:
                failed = True
        results.append(("pass" if passed else "fail_dd" if failed else "fail_time", dn))
    n = len(results)
    if n == 0:
        return dict(risk_pct=risk_pct, pass_rate=0, fail_dd=0, fail_time=0, med_days=None)
    npass = sum(1 for r, _ in results if r == "pass")
    ndd = sum(1 for r, _ in results if r == "fail_dd")
    days = [d for r, d in results if r == "pass"]
    return dict(risk_pct=risk_pct, pass_rate=round(100.0 * npass / n, 1),
                fail_dd=round(100.0 * ndd / n, 1),
                fail_time=round(100.0 * (n - npass - ndd) / n, 1),
                med_days=int(np.median(days)) if days else None)


# ------------------------------------------------------------------ placebo
def placebo(which, cfg, n_trades):
    """Same frequency, random entry bars, same R structure, same session gate."""
    rng = np.random.default_rng(cfg["seed"])
    M = prepare(which, cfg["tf"], cfg["session"])
    h, l, c, o, atr, hm, dayid, n = (M["h"], M["l"], M["c"], M["o"], M["atr"],
                                     M["hm"], M["day"], M["n"])
    kz0, kz1 = cfg["kz_start"], cfg["kz_end"]
    valid = np.flatnonzero((hm >= kz0) & (hm < kz1) & (hm < cfg["entry_cutoff"]))
    valid = valid[(valid < n - 2) & (dayid[valid] == dayid[valid + 1])]
    if len(valid) == 0 or n_trades == 0:
        return dict(n=0, avgR=0.0, PF=0.0, win=0.0)
    pick = rng.choice(valid, size=min(n_trades, len(valid)), replace=False)
    pick.sort()
    Rs = []
    busy = -1
    for t in pick:
        t = int(t)
        if t <= busy:
            continue
        d = int(dayid[t]); ebar = t + 1
        a = atr[t]
        risk = 0.5 * a if np.isfinite(a) and a > 0 else 5.0
        direction = 1 if rng.random() < 0.5 else -1
        entry = o[ebar]
        if direction == -1:
            sl = entry + risk; tp = entry - cfg["tpR"] * risk
        else:
            sl = entry - risk; tp = entry + cfg["tpR"] * risk
        end = n - 1
        exit_px = None; exit_bar = ebar
        for j in range(ebar, end + 1):
            if int(dayid[j]) != d:
                exit_bar = j - 1; exit_px = c[exit_bar]; break
            if direction == -1:
                if h[j] >= sl: exit_px = sl; exit_bar = j; break
                if l[j] <= tp: exit_px = tp; exit_bar = j; break
            else:
                if l[j] <= sl: exit_px = sl; exit_bar = j; break
                if h[j] >= tp: exit_px = tp; exit_bar = j; break
        if exit_px is None:
            exit_px = c[end]; exit_bar = end
        gross = (entry - exit_px) if direction == -1 else (exit_px - entry)
        Rs.append((gross - cfg["cost_points"]) / risk)
        busy = exit_bar
    R = np.array(Rs)
    pos = R[R > 0].sum(); neg = -R[R <= 0].sum()
    return dict(n=len(R), avgR=round(float(R.mean()), 3) if len(R) else 0.0,
                PF=round(float(pos / neg), 2) if neg > 0 else 99.0,
                win=round(100.0 * (R > 0).mean(), 1) if len(R) else 0.0)


# ------------------------------------------------------------------ grids
def variant_list():
    V = []
    def add(name, **kw):
        V.append((name, kw))
    # --- phase 1: core exploration on 5m/15m, both entry styles
    add("A01_5m_fade_mkt_2R",      tf="5m")
    add("A02_5m_fade_mkt_3R",      tf="5m", tpR=3.0)
    add("A03_5m_fade_pool",        tf="5m", entry_mode="limit_pool")
    add("A04_5m_fade_fvg",         tf="5m", entry_mode="limit_fvg")
    add("A05_15m_fade_mkt_2R",     tf="15m")
    add("A06_15m_fade_mkt_3R",     tf="15m", tpR=3.0)
    add("A07_15m_fade_pool",       tf="15m", entry_mode="limit_pool")
    add("A08_1m_fade_mkt_2R",      tf="1m")
    add("A09_1m_fade_mkt_3R",      tf="1m", tpR=3.0)
    add("A10_5m_fade_oppool",      tf="5m", tp_mode="oppool")
    add("A11_5m_fade_disp",        tf="5m", disp_mult=1.0)
    add("A12_5m_fade_3touch",      tf="5m", min_touches=3)
    add("A13_5m_fade_tol30",       tf="5m", tol_mult=0.30)
    add("A14_5m_fade_RTHfull",     tf="5m", kz_end=15 * 60 + 15)
    add("A15_5m_fade_all",         tf="5m", session="all", kz_start=0, kz_end=24 * 60)
    add("A16_5m_break_cont",       tf="5m", allow_fade=False, allow_break=True, tpR=2.0)
    add("A17_5m_fade_buf1",        tf="5m", sweep_buf=1.0)
    add("A18_5m_fade_1pd",         tf="5m", max_per_day=1)
    add("A19_15m_tol20_fvg",       tf="15m", tol_mult=0.20, entry_mode="limit_fvg")
    add("A20_5m_L2",               tf="5m", L=2)
    add("A21_5m_L5",               tf="5m", L=5)
    add("A22_5m_age5_300",         tf="5m", min_age=5, max_age=300)
    add("A23_15m_buf1_3R",         tf="15m", sweep_buf=1.0, tpR=3.0)
    add("A24_5m_sl05",             tf="5m", sl_buf=0.5)
    add("A25_5m_sl2",              tf="5m", sl_buf=2.0)
    # --- round 2
    add("B01_5m_break_cont",       tf="5m", allow_fade=False, allow_break=True)
    add("B02_15m_break_cont",      tf="15m", allow_fade=False, allow_break=True)
    add("B03_5m_break_cont_3R",    tf="5m", allow_fade=False, allow_break=True, tpR=3.0)
    add("B04_5m_fade_rw3",         tf="5m", reclaim_window=3)
    add("B05_15m_fade_rw3_3R",     tf="15m", reclaim_window=3, tpR=3.0)
    add("B06_5m_fade_anchExt",     tf="5m", anchor="extreme")
    add("B07_5m_fade_prevday_with",tf="5m", prevday_bias="with")
    add("B08_5m_fade_prevday_ag",  tf="5m", prevday_bias="against")
    add("B09_5m_fade_vwap",        tf="5m", vwap_bias=True)
    add("B10_5m_fade_vwap_3R",     tf="5m", vwap_bias=True, tpR=3.0)
    add("B11_london_fade",         tf="5m", session="all", kz_start=2*60, kz_end=5*60, entry_cutoff=24*60)
    add("B12_nyam830_fade",        tf="5m", session="all", kz_start=8*60+30, kz_end=11*60+30, entry_cutoff=24*60)
    add("B13_5m_tp1",              tf="5m", tpR=1.0)
    add("B14_5m_tp15",             tf="5m", tpR=1.5)
    add("B15_5m_tol10",            tf="5m", tol_mult=0.10)
    add("B16_5m_tol25",            tf="5m", tol_mult=0.25)
    add("B17_5m_age20_400",        tf="5m", min_age=20, max_age=400)
    add("B18_30m_fade_3R",         tf="30m", tpR=3.0, max_age=40, L=2)
    add("B19_1h_fade_3R",          tf="1h", tpR=3.0, max_age=20, L=2)
    add("B20_5m_fade_3touch_tol30",tf="5m", min_touches=3, tol_mult=0.30)
    add("B21_15m_prevday_with_3R", tf="15m", prevday_bias="with", tpR=3.0)
    add("B22_15m_vwap_3R",         tf="15m", vwap_bias=True, tpR=3.0)
    add("B23_5m_fade_L4",          tf="5m", L=4)
    add("B24_5m_fade_buf025",      tf="5m", sweep_buf=0.25)
    add("B25_15m_fade_rw2_buf025", tf="15m", reclaim_window=2, sweep_buf=0.25)
    add("B26_5m_plain_swing",      tf="5m", plain_swing=True)
    add("B27_5m_priorN",           tf="5m", _priorN=True)
    add("B28_15m_plain_swing_3R",  tf="15m", plain_swing=True, tpR=3.0)
    add("B29_15m_priorN_3R",       tf="15m", _priorN=True, tpR=3.0)
    add("B30_5m_fade_full_all",    tf="5m", session="all", kz_start=0, kz_end=24*60, entry_cutoff=24*60)
    return V


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="grid")
    args = ap.parse_args()

    if args.mode == "time":
        import time
        for tf in ("5m", "15m", "1m"):
            t0 = time.time()
            m = run("in", dict(BASE, tf=tf))
            print(f"{tf}: {fmt(m)}   [{time.time()-t0:.1f}s]")
        return

    if args.mode == "grid":
        rows = []
        print(f"{'variant':>24} | {'IN-SAMPLE':<54} | {'OOS':<54} | both+")
        for name, kw in variant_list():
            cfg = dict(BASE); cfg.update(kw)
            mi = run("in", cfg)
            mo = run("oos", cfg)
            ok = "YES" if (mi["avgR"] > 0 and mo["avgR"] > 0) else "no"
            print(f"{name:>24} | {fmt(mi):<54} | {fmt(mo):<54} | {ok}")
            rows.append((name, cfg, mi, mo))
        both = [r for r in rows if r[2]["avgR"] > 0 and r[3]["avgR"] > 0]
        if both:
            best = max(both, key=lambda r: min(r[2]["avgR"], r[3]["avgR"]))
            print(f"\nBEST both-regime: {best[0]}  "
                  f"min_avgR={min(best[2]['avgR'],best[3]['avgR']):.3f}")
        else:
            best = max(rows, key=lambda r: min(r[2]["avgR"], r[3]["avgR"]))
            print(f"\nNO both-regime winner. Least-bad: {best[0]}")
        json.dump([(n, c, {k: v for k, v in a.items() if not k.startswith('_')},
                    {k: v for k, v in b.items() if not k.startswith('_')})
                   for n, c, a, b in rows],
                  open("/tmp/opencode/agent_AC_grid.json", "w"), indent=1, default=str)
        return

    if args.mode == "final":
        finalize()
        return

    print("unknown mode")


# ------------------------------------------------------------------ finalize
def period_breakdown(trades, which):
    if not trades:
        return {}
    d = pd.DataFrame(trades)
    d["date"] = pd.to_datetime(d["date"])
    out = {}
    # calendar years
    for y, g in d.groupby(d["date"].dt.year):
        R = g["R"].values
        pos = R[R > 0].sum(); neg = -R[R <= 0].sum()
        out[f"Y{y}"] = dict(n=len(R), avgR=round(float(R.mean()), 3),
                            win=round(100 * (R > 0).mean(), 1),
                            PF=round(float(pos / neg), 2) if neg > 0 else 99.0)
    # halves (chronological)
    d = d.sort_values("date").reset_index(drop=True)
    h = len(d) // 2
    for lbl, g in (("H1", d.iloc[:h]), ("H2", d.iloc[h:])):
        R = g["R"].values
        pos = R[R > 0].sum(); neg = -R[R <= 0].sum()
        out[lbl] = dict(n=len(R), avgR=round(float(R.mean()), 3) if len(R) else 0.0,
                        win=round(100 * (R > 0).mean(), 1) if len(R) else 0.0,
                        PF=round(float(pos / neg), 2) if neg > 0 else 99.0)
    return out


def finalize():
    PURE = dict(BASE, tf="15m", tpR=3.0)
    CONFL = dict(BASE, tf="15m", tpR=3.0, vwap_bias=True)
    i = run("in", PURE); o = run("oos", PURE)
    ic = run("in", CONFL); oc = run("oos", CONFL)

    def clean(m):
        return {k: v for k, v in m.items() if not k.startswith("_")}

    # ---- attribution toggles around PURE
    toggles = [
        ("base_15m_fade_3R",        dict()),
        ("min_touches=1(plain)",    dict(plain_swing=True)),
        ("min_touches=3",           dict(min_touches=3)),
        ("tol=0.05",                dict(tol_mult=0.05)),
        ("tol=0.30",                dict(tol_mult=0.30)),
        ("buf=0.0",                 dict(sweep_buf=0.0)),
        ("buf=1.0",                 dict(sweep_buf=1.0)),
        ("reclaim_window=3",        dict(reclaim_window=3)),
        ("entry=limit_pool",        dict(entry_mode="limit_pool")),
        ("entry=limit_fvg",         dict(entry_mode="limit_fvg")),
        ("disp>=1.0ATR",            dict(disp_mult=1.0)),
        ("anchor=extreme",          dict(anchor="extreme")),
        ("vwap_bias=on",            dict(vwap_bias=True)),
        ("prevday_bias=with",       dict(prevday_bias="with")),
        ("prevday_bias=against",    dict(prevday_bias="against")),
        ("kz=RTH_full",             dict(kz_end=15 * 60 + 15)),
        ("kz=NYAM_0830_1130",       dict(session="all", kz_start=8*60+30, kz_end=11*60+30, entry_cutoff=24*60)),
        ("kz=London_0200_0500",     dict(session="all", kz_start=2*60, kz_end=5*60, entry_cutoff=24*60)),
        ("tpR=2.0",                 dict(tpR=2.0)),
        ("tpR=4.0",                 dict(tpR=4.0)),
        ("side=long_only",          dict(side_mode="long")),
        ("side=short_only",         dict(side_mode="short")),
        ("break_continuation_arm",  dict(allow_fade=False, allow_break=True)),
        ("priorN_control",          dict(_priorN=True)),
    ]
    attrib = {}
    for name, kw in toggles:
        c = dict(PURE); c.update(kw)
        mi = run("in", c); mo = run("oos", c)
        attrib[name] = dict(in_avgR=mi["avgR"], in_n=mi["n"], in_PF=mi["PF"],
                            oos_avgR=mo["avgR"], oos_n=mo["n"], oos_PF=mo["PF"],
                            both_positive=(mi["avgR"] > 0 and mo["avgR"] > 0))
    # clustering-specific control at exact same params, 5m too
    for tf in ("5m", "15m"):
        c = dict(BASE, tf=tf, tpR=3.0, plain_swing=True)
        mi = run("in", c); mo = run("oos", c)
        attrib[f"plain_swing_{tf}_3R"] = dict(in_avgR=mi["avgR"], in_n=mi["n"], in_PF=mi["PF"],
                                              oos_avgR=mo["avgR"], oos_n=mo["n"], oos_PF=mo["PF"],
                                              both_positive=(mi["avgR"] > 0 and mo["avgR"] > 0))

    # ---- placebo (same frequency as PURE)
    pl_i = placebo("in", PURE, i["n"]); pl_o = placebo("oos", PURE, o["n"])

    # ---- robustness perturbation count around PURE (positive-in-both)
    from itertools import product
    pert = []
    for tpR in (2.0, 2.5, 3.0, 3.5, 4.0):
        for buf in (0.0, 0.25, 0.5, 1.0):
            for kzend in (11*60, 11*60+30, 12*60, 15*60+15):
                pert.append(dict(tpR=tpR, sweep_buf=buf, kz_end=kzend))
    both_cnt = 0; pos_i = pos_o = 0
    for kw in pert:
        c = dict(PURE); c.update(kw)
        mi = run("in", c); mo = run("oos", c)
        if mi["avgR"] > 0: pos_i += 1
        if mo["avgR"] > 0: pos_o += 1
        if mi["avgR"] > 0 and mo["avgR"] > 0: both_cnt += 1

    # ---- 5m counterpart years/halves for reference
    out = {
        "concept": "Equal Highs / Equal Lows (EQH/EQL) liquidity-pool sweep",
        "verdict": "FAILED",
        "variant_count": len(variant_list()) + len(toggles) + 2 + len(pert),
        "best_config": {
            "name": "15m EQH/EQL cluster sweep + reclaim FADE, market-on-reclaim, TP=3R",
            "params": {k: v for k, v in PURE.items() if k != "seed"},
            "pure_concept_note": "pure concept (no auxiliary confluence)",
        },
        "IS": {**clean(i), "halves_years": period_breakdown(i["_trades"], "in")},
        "OOS": {**clean(o), "halves_years": period_breakdown(o["_trades"], "oos")},
        "best_confluence_variant": {
            "name": "15m EQH/EQL fade + session-VWAP-side gate, TP=3R",
            "params": {k: v for k, v in CONFL.items() if k != "seed"},
            "IS": clean(ic), "OOS": clean(oc),
        },
        "attribution": attrib,
        "placebo_same_freq": {"IS": pl_i, "OOS": pl_o},
        "robustness": {
            "grid": "5 tpR x 4 buf x 4 kz_end = 80 perturbations around best",
            "in_positive": f"{pos_i}/{len(pert)}",
            "oos_positive": f"{pos_o}/{len(pert)}",
            "positive_in_BOTH": f"{both_cnt}/{len(pert)}",
        },
        "prop": {
            str(rf): {"in": prop_eval(i["_trades"], rf, i["_sessions"]),
                      "oos": prop_eval(o["_trades"], rf, o["_sessions"])}
            for rf in (0.25, 0.5, 0.75)
        },
        "prop_confluence": {
            str(rf): {"in": prop_eval(ic["_trades"], rf, ic["_sessions"]),
                      "oos": prop_eval(oc["_trades"], rf, oc["_sessions"])}
            for rf in (0.25, 0.5, 0.75)
        },
        "wins_where": (
            "Nothing durable. The only both-regime-positive arms are thin 15m variants "
            "(pure fade 3R IS +0.153/n47 OOS +0.028/n73; +VWAP-side gate IS +0.395/n24 OOS "
            "+0.246/n30; 1h fade IS +0.139/n11 OOS +0.022/n20) and the 5m BREAKOUT-continuation "
            "OOS arm (+0.072 to +0.207). All t<1.8, none survives both-regime + halves)."
        ),
        "loses_where": (
            "Everywhere with a usable sample. Raw EQH/EQL sweep+reclaim reversal is NEGATIVE in "
            "BOTH regimes at 1m/5m/30m, RTH and all-day, every kill-zone (5m base IS -0.104/OOS "
            "-0.021; 1m IS -0.218/OOS -0.151 t=-3.2/-2.7; all-day 5m -0.127/-0.230 t=-2.5/-5.3). "
            "The same engine on PLAIN single-swing sweeps (5m -0.147/-0.212) and prior-N-bar "
            "levels (5m -0.091/-0.147) is also negative -> 'equal' clustering adds nothing. "
            "5m breakout-continuation is negative IS. Limit-at-pool entry is much worse (5m "
            "-0.426/-0.217)."
        ),
        "notes": (
            "Engine is look-ahead-free: fractal swings confirmed L bars late, pools armed only "
            "at the min-touches-th confirmed touch and anchored to the FIRST swing, signals fire "
            "on the FIRST run at the level after arming, fills on bars AFTER the signal bar "
            "(limit fills at OPEN if the bar opens beyond the level), stop checked before target, "
            "one position at a time, flat at session close, cost 1.0 NQ pt. The thesis "
            "(stop-cluster sweep then reverse) does NOT hold on NQ: the general sweep+reclaim "
            "reversal is a net loser and the EQH/EQL clustering provides no edge over a plain "
            "prior-swing/prior-N-bar sweep, consistent with agents E/P/S where liquidity-sweep "
            "context was non-additive. The break/continuation arm is the only mildly positive "
            "OOS signal (5m/15m) but flips negative IS. Verdict FAILED at the both-regime gate."
        ),
    }
    json.dump(out, open("/tmp/opencode/agent_AC_result.json", "w"), indent=2, default=str)
    print("wrote /tmp/opencode/agent_AC_result.json")
    print("\nPURE 15m fade 3R:")
    print("  IN ", fmt(i)); print("  OOS", fmt(o))
    print("CONFL 15m fade+VWAP 3R:")
    print("  IN ", fmt(ic)); print("  OOS", fmt(oc))
    print(f"placebo IS {pl_i} OOS {pl_o}")
    print(f"perturbations both-positive {both_cnt}/{len(pert)}")



if __name__ == "__main__":
    main()
