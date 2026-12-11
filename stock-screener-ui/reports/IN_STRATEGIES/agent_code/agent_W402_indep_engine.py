"""W4-02 (agent_W402): INDEPENDENT from-scratch fill-model reproduction.

Does NOT import honest_engine. Rebuilds the fill model from the rule text:
  - MARKET entry at the intended signal bar CLOSE.
  - Stop checked BEFORE target inside a bar (pessimistic ordering).
  - Bar OPEN beyond stop (gap-through) -> stop fills at bar OPEN.
  - NO target/profit exit on the entry bar (entry bar excluded from exit scan).
  - Force flat at 15:15 (exit at prior-bar close); no entries at/after 15:00.
  - Costs: shared-fact backtest/costs.py, NIFTY lot 65 (not part of fill model).

Candidate (a, priority): drive15_long_hold
  first 15m bar (09:15-09:30): body >= 1.2*ATR14, close in outer third of its
  range, close beyond prior-3-bar range; LONG-ONLY; entry at drive-bar CLOSE;
  stop = entry - 1.5*ATR14 (per-trade ATR); HOLD-TO-CLOSE (exit 15:15).
Candidate (b, secondary): momo_w1_volhigh_gaponly_TP2R (W1-06 params:
  momentum k1.7/micro/maxret0.5/PB5/cap12, w=1.0, vol_high AND gap_only, TP 2R).

Deliberate independence notes (documented, not bugs):
  - ATR14 here = classic Wilder ATR (SMA seed at bar 13, then
    atr[i]=(atr[i-1]*13+TR[i])/14 via explicit loop). The incumbent used
    TR.ewm(alpha=1/14, adjust=False). Same Wilder alpha, different seed, so
    ATR values differ by <1% after warmup; warmup gate loc>=15 kept identical.
  - 15m resample via .resample('15min') (epoch-aligned bins; 09:15 bar exists).
  - "outer third" read strictly as (close-low)/range >= 2/3 (incumbent used 0.6).
  - Stop for (a) is PER-TRADE (1.5*own ATR) per the rule text. The incumbent
    W1-07 engine instead used ONE fixed stop (1.5*median ATR) for all trades
    and only used per-trade ATR in the R denominator. The side-by-side below
    quantifies exactly what that choice changes.
"""
import sys, json, time
import numpy as np
import pandas as pd

REPO = "/home/mysyntax/Documents/Alphashri/stock-screener-ui"
sys.path.insert(0, REPO)
from backtest.costs import calculate_trading_costs  # shared cost fact, not fill model

SANDBOX = "/tmp/opencode_in"
LOT = 65
FLAT_MIN = 15 * 60 + 15   # 15:15 force flat
NOENTRY_MIN = 15 * 60     # no entries at/after 15:00
OPEN_MIN = 9 * 60 + 15


# ---------------- data (no honest_engine) ----------------
def load(which):
    assert which in ("IS", "OOS"), "HOLDOUT is forbidden"
    path = f"{SANDBOX}/nifty_5m_{which}.pkl"
    df = pd.read_pickle(path).sort_index()
    df = df[~df.index.duplicated(keep="first")]
    return df[["open", "high", "low", "close"]].astype(float)


def to_15m(df5):
    return df5.resample("15min").agg(open=("open", "first"), high=("high", "max"),
                                     low=("low", "min"), close=("close", "last")).dropna()


def wilder_atr(df, n=14):
    """Classic Wilder ATR with explicit loop (independent of any ewm code)."""
    h = df["high"].values; l = df["low"].values; c = df["close"].values
    m = len(df)
    tr = np.empty(m)
    tr[0] = h[0] - l[0]
    for i in range(1, m):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    atr = np.full(m, np.nan)
    if m >= n:
        atr[n - 1] = tr[:n].mean()
        for i in range(n, m):
            atr[i] = (atr[i - 1] * (n - 1) + tr[i]) / n
    return pd.Series(atr, index=df.index)


def cost_pts(entry, exit_, side, lot=LOT):
    c = calculate_trading_costs(float(entry), float(exit_), lot,
                                side="LONG" if side > 0 else "SHORT")
    return c["total_costs"] / lot


def minutes(ts):
    return ts.hour * 60 + ts.minute


# ---------------- MY engine: one trade at a time ----------------
def my_sim_trade(day, i_in, side, sl_pts, tp_pts=None, cap_bars=None):
    """Independent fill-model implementation. Entry bar i_in is never an exit bar.

    day: single-session 15m (or 5m) slice with o/h/l/c arrays + index.
    Returns dict with entry/exit/how/gross/cost/net/hold_bars.
    """
    o = day["open"].values; h = day["high"].values
    l = day["low"].values; c = day["close"].values
    ts = day.index
    n = len(day)
    entry = float(c[i_in])
    t_in = ts[i_in]
    stop = entry - side * sl_pts
    tgt = entry + side * tp_pts if tp_pts else None
    for j in range(i_in + 1, n):
        tj = ts[j]
        if minutes(tj) >= FLAT_MIN:
            exit_ = float(c[j - 1])  # flat at prior-bar close (=15:00 bar close)
            return _mk(side, entry, exit_, t_in, ts[j - 1], "time", i_in, j - 1)
        bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
        # STOP FIRST (pessimistic intra-bar ordering)
        hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
        if hit_stop:
            if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                return _mk(side, entry, bo, t_in, tj, "stop_gap", i_in, j)
            return _mk(side, entry, stop, t_in, tj, "stop", i_in, j)
        # TARGET only on bars strictly after entry (no profit on entry bar)
        if tgt is not None:
            hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
            if hit_tgt:
                return _mk(side, entry, tgt, t_in, tj, "target", i_in, j)
        if cap_bars is not None and (j - i_in) >= cap_bars:
            return _mk(side, entry, float(bc), t_in, tj, "time", i_in, j)
    # ran out of bars: flat at last close
    exit_ = float(c[n - 1]) if n - 1 > i_in else entry
    return _mk(side, entry, exit_, t_in, ts[n - 1], "time", i_in, n - 1)


def _mk(side, entry, exit_, t_in, t_out, how, i_in, i_out):
    gross = side * (exit_ - entry)
    cost = cost_pts(entry, exit_, side)
    return {"side": side, "entry": entry, "exit": exit_, "t_in": t_in,
            "t_out": t_out, "how": how, "gross_pts": gross,
            "cost_pts": cost, "net_pts": gross - cost,
            "hold_bars": i_out - i_in}


# ---------------- INCUMBENT-logic replica (for side-by-side only) ----------------
def inc_sim_trade(day, i_in, side, sl_fixed, tp_fixed=None, cap_bars=None):
    """Inline replica of honest_engine.simulate semantics (single signal on a
    day slice): fixed stop distance, stop-before-target, gap-through at open,
    flat at prior-bar close once a bar >=15:15 appears. Written from the read
    of honest_engine.py; honest_engine is NOT imported."""
    o = day["open"].values; h = day["high"].values
    l = day["low"].values; c = day["close"].values
    ts = day.index
    n = len(day)
    entry = float(c[i_in])
    t_in = ts[i_in]
    stop = entry - side * sl_fixed
    tgt = entry + side * tp_fixed if tp_fixed else None
    for j in range(i_in + 1, n):
        tj = ts[j]
        if minutes(tj) >= FLAT_MIN:
            exit_ = float(c[j - 1]) if j - 1 > i_in else entry
            return _mk(side, entry, exit_, t_in, ts[j - 1], "time", i_in, j - 1)
        bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
        hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
        if hit_stop:
            if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                return _mk(side, entry, bo, t_in, tj, "stop_gap", i_in, j)
            return _mk(side, entry, stop, t_in, tj, "stop", i_in, j)
        if tgt is not None:
            hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
            if hit_tgt:
                return _mk(side, entry, tgt, t_in, tj, "target", i_in, j)
        if cap_bars is not None and (j - i_in) >= cap_bars:
            return _mk(side, entry, float(bc), t_in, tj, "time", i_in, j)
    exit_ = float(c[n - 1])
    return _mk(side, entry, exit_, t_in, ts[n - 1], "time", i_in, n - 1)


# ---------------- stats ----------------
def stats(trades, risk_denoms):
    """risk_denoms: per-trade R denominators (own-sl or fixed-median)."""
    n = len(trades)
    if n == 0:
        return {"n": 0, "net_pts": 0.0, "win%": 0.0, "PF": None, "avgR": None,
                "t": 0.0, "exit_mix": {}, "gap_stop%": 0.0}
    net = np.array([t["net_pts"] for t in trades])
    R = np.array([t["net_pts"] / d for t, d in zip(trades, risk_denoms)])
    wins = (net > 0).sum()
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    t = float(R.mean() / (R.std(ddof=1) / np.sqrt(n))) if n > 1 and R.std(ddof=1) > 0 else 0.0
    mix = pd.Series([t["how"] for t in trades]).value_counts().to_dict()
    gap = sum(1 for t in trades if t["how"] == "stop_gap")
    return {"n": n, "net_pts": round(float(net.sum()), 1),
            "win%": round(100 * float(wins) / n, 1),
            "PF": round(pf, 2) if pf != float("inf") else "inf",
            "avgR": round(float(R.mean()), 3), "t": round(t, 2),
            "exit_mix": {str(k): int(v) for k, v in mix.items()},
            "gap_stop%": round(100 * gap / n, 1)}


# ---------------- candidate (a): drive15_long_hold ----------------
def gen_drive15(df15, atr):
    """First 15m bar of day, LONG only, per rule text."""
    sigs = []
    pos = {ts: k for k, ts in enumerate(df15.index)}
    for day, g in df15.groupby(df15.index.normalize()):
        if len(g) == 0:
            continue
        tsb = g.index[0]
        if minutes(tsb) != OPEN_MIN:  # must be the 09:15 bar
            continue
        loc = pos[tsb]
        if loc < 15:
            continue
        a = float(atr.iloc[loc - 1])  # causal: ATR known at signal-bar close
        if not np.isfinite(a) or a <= 0:
            continue
        o = float(df15["open"].iloc[loc]); hh = float(df15["high"].iloc[loc])
        ll = float(df15["low"].iloc[loc]); cc = float(df15["close"].iloc[loc])
        body = abs(cc - o)
        if body < 1.2 * a:
            continue
        rng = hh - ll
        if rng <= 0:
            continue
        if not (cc > o):
            continue
        if (cc - ll) / rng < 2.0 / 3.0:  # outer (top) third, strict
            continue
        ph = float(df15["high"].iloc[loc - 3:loc].max())  # prior-3-bar range
        if not (cc > ph):
            continue
        sigs.append({"ts": tsb, "side": 1, "atr": a, "loc": loc, "day": day})
    return sigs


def run_drive(df15, atr, stop_mode="pertrade", fixed_sl=None):
    """stop_mode: 'pertrade' (rule text) or 'fixedmedian' (incumbent replica)."""
    sigs = gen_drive15(df15, atr)
    if stop_mode == "fixedmedian":
        med = float(np.median([s["atr"] for s in sigs])) if sigs else 0.0
        fixed_sl = 1.5 * med
    days = {d: dd for d, dd in df15.groupby(df15.index.normalize())}
    pos = {ts: k for k, ts in enumerate(df15.index)}
    trades, denoms = [], []
    for s in sigs:
        if minutes(s["ts"]) >= NOENTRY_MIN:
            continue
        dd = days[s["day"]]
        i_in = list(dd.index).index(s["ts"])
        sl = 1.5 * s["atr"] if stop_mode == "pertrade" else fixed_sl
        tr = my_sim_trade(dd, i_in, 1, sl, None, None)  # hold-to-close
        tr["sl_pts"] = sl
        trades.append(tr)
        denoms.append(sl)
    return sigs, trades, denoms


# ---------------- candidate (b): momo w1.0 vol_high+gap_only TP2R cap12 ----------------
VOL_WIN, VOL_MIN, GAP_K = 2500, 500, 0.4


def add_regimes(df):
    h, l, c = df["high"], df["low"], df["close"]
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    atr14 = tr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    volpct = atr14.rolling(VOL_WIN, min_periods=VOL_MIN).rank(pct=True)
    d = df.resample("1D").agg(o=("open", "first"), h=("high", "max"),
                              l=("low", "min"), c=("close", "last")).dropna()
    dc = d["c"]
    ema20 = dc.ewm(span=20, adjust=False, min_periods=20).mean()
    trend_d = pd.Series(np.where(dc > ema20, 1.0, -1.0), index=d.index).shift(1)
    prev_close = dc.shift(1)
    dtr = pd.concat([(d["h"] - d["l"]).abs(), (d["h"] - prev_close).abs(),
                     (d["l"] - prev_close).abs()], axis=1).max(axis=1)
    datr = dtr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean().shift(1)
    gap_d = ((d["o"] - prev_close).abs() > GAP_K * datr).astype(float)
    pdir_d = np.sign(dc - d["o"]).shift(1)
    day = df.index.normalize()
    out = df.copy()
    out["atr14"] = atr14
    out["volpct"] = volpct
    out["trend"] = day.map(trend_d)
    out["gap"] = day.map(gap_d)
    out["pdir"] = day.map(pdir_d)
    return out


def gen_momentum(df, w=1.0, k=1.7, maxret=0.5, pb_bars=5):
    o = df["open"].values; h = df["high"].values; l = df["low"].values
    c = df["close"].values; a = df["atr14"].values
    ts = df.index; n = len(df)
    out = []
    body = np.abs(c - o); d = np.sign(c - o)
    for i in np.where(body >= k * a)[0]:
        di = d[i]
        if di == 0 or i < 6 or i + 2 >= n:
            continue
        if di > 0 and not (c[i] > np.max(h[i - 5:i])):
            continue
        if di < 0 and not (c[i] < np.min(l[i - 5:i])):
            continue
        bd = body[i]
        if bd <= 0:
            continue
        worst = c[i]; trig = None
        for j in range(i + 1, min(i + 1 + pb_bars, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break
            if di > 0:
                worst = min(worst, l[j]); depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j]); depth = (worst - c[i]) / bd
            if depth > maxret:
                break
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j; break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j; break
        if trig is None:
            continue
        sl = w * a[trig]
        if not np.isfinite(sl) or sl < 5:
            continue
        out.append({"ts": ts[trig], "side": int(di), "sl": float(sl),
                    "tp": float(2 * sl),
                    "trend": df["trend"].values[trig],
                    "volpct": df["volpct"].values[trig],
                    "gap": df["gap"].values[trig],
                    "pdir": df["pdir"].values[trig]})
    return [s for s in out
            if all(np.isfinite(s[k]) for k in ("trend", "volpct", "gap", "pdir"))
            and s["volpct"] > 0.66 and s["gap"] == 1]


def run_momo(df, sigs, cap=12):
    days = {d: dd for d, dd in df.groupby(df.index.normalize())}
    pos = {ts: k for k, ts in enumerate(df.index)}
    trades, denoms = [], []
    flat_after = None
    skipped = 0
    for s in sigs:
        k = pos.get(s["ts"])
        if k is None:
            continue
        m = minutes(s["ts"])
        if m >= NOENTRY_MIN or m < OPEN_MIN:
            continue
        if flat_after is not None and k <= flat_after:
            skipped += 1
            continue
        dd = days[s["ts"].normalize()]
        locs = list(dd.index)
        i_in = locs.index(s["ts"])
        tr = my_sim_trade(dd, i_in, s["side"], s["sl"], s["tp"], cap)
        tr["sl_pts"] = s["sl"]
        trades.append(tr)
        denoms.append(s["sl"])
        to = pos.get(pd.Timestamp(tr["t_out"]), k)
        flat_after = to
    return trades, denoms, skipped


# ---------------- main ----------------
def main():
    t0 = time.time()
    out = {"concept": "W4-02 independent from-scratch engine reproduction",
           "candidate": {}}

    # ---- (a) drive15_long_hold ----
    drv = {}
    for which in ("IS", "OOS"):
        df5 = load(which)
        df15 = to_15m(df5)
        atr = wilder_atr(df15)
        sigs, trades, denoms = run_drive(df15, atr, "pertrade")
        med = float(np.median([s["atr"] for s in sigs])) if sigs else 0.0
        st_own = stats(trades, denoms)
        st_fix = stats(trades, [1.5 * med] * len(trades))
        st_own["avgR_fixedmedian"] = st_fix["avgR"]
        st_own["median_sl_pts"] = round(1.5 * med, 1)
        st_own["signals"] = len(sigs)
        drv[which] = {"stats": st_own, "sigs": sigs, "trades": trades}
        print(f"DRIVE-{which}: n={st_own['n']} net={st_own['net_pts']} "
              f"win={st_own['win%']} PF={st_own['PF']} avgR_own={st_own['avgR']} "
              f"avgR_fixmed={st_own['avgR_fixedmedian']} mix={st_own['exit_mix']} "
              f"gap%={st_own['gap_stop%']} medsl={st_own['median_sl_pts']}", flush=True)

    # ---- side-by-side: SAME signals, incumbent fixed-median-stop logic ----
    diffs = []
    for which in ("IS", "OOS"):
        df5 = load(which)
        df15 = to_15m(df5)
        atr = wilder_atr(df15)
        sigs = drv[which]["sigs"]
        med = float(np.median([s["atr"] for s in sigs])) if sigs else 0.0
        fixed_sl = 1.5 * med
        days = {d: dd for d, dd in df15.groupby(df15.index.normalize())}
        n_diff = 0
        for s, mine in zip(sigs, drv[which]["trades"]):
            dd = days[s["day"]]
            i_in = list(dd.index).index(s["ts"])
            inc = inc_sim_trade(dd, i_in, 1, fixed_sl, None, None)
            de = round(inc["entry"] - mine["entry"], 2)
            dx = round(inc["exit"] - mine["exit"], 2)
            dp = round(inc["net_pts"] - mine["net_pts"], 2)
            same_exit_day = pd.Timestamp(inc["t_out"]) == pd.Timestamp(mine["t_out"])
            if de != 0 or dx != 0 or dp != 0 or inc["how"] != mine["how"]:
                n_diff += 1
                if len(diffs) < 15:
                    diffs.append({"split": which, "day": str(s["day"].date()),
                                  "mine": {"entry": round(mine["entry"], 1),
                                           "exit": round(mine["exit"], 1),
                                           "how": mine["how"],
                                           "net": round(mine["net_pts"], 1),
                                           "sl": round(mine["sl_pts"], 1)},
                                  "inc_replica": {"entry": round(inc["entry"], 1),
                                                  "exit": round(inc["exit"], 1),
                                                  "how": inc["how"],
                                                  "net": round(inc["net_pts"], 1),
                                                  "sl": round(fixed_sl, 1)},
                                  "d_exit": dx, "d_net": dp,
                                  "why": ("stop-level differs (per-trade "
                                          f"{round(mine['sl_pts'],1)} vs fixed "
                                          f"{round(fixed_sl,1)}); exit "
                                          f"{mine['how']}->{inc['how']}" +
                                          ("" if same_exit_day else "; exit DAY differs"))})
        # incumbent-replica aggregate for reference
        inc_trades = []
        for s in sigs:
            dd = days[s["day"]]
            i_in = list(dd.index).index(s["ts"])
            tr = inc_sim_trade(dd, i_in, 1, fixed_sl, None, None)
            tr["sl_pts"] = fixed_sl
            inc_trades.append(tr)
        inc_den = [1.5 * s["atr"] for s in sigs]  # incumbent R used own-sl denom
        inc_st = stats(inc_trades, inc_den)
        drv[which]["incumbent_replica"] = inc_st
        drv[which]["n_trades_differing"] = n_diff
        print(f"SIDEBYSIDE-{which}: fixed_sl={round(fixed_sl,1)} differing={n_diff}/{len(sigs)} "
              f"inc_replica n={inc_st['n']} net={inc_st['net_pts']} avgR={inc_st['avgR']} "
              f"mix={inc_st['exit_mix']}", flush=True)

    # ---- (b) momo w1 vol_high+gap_only TP2R cap12 ----
    momo = {}
    for which in ("IS", "OOS"):
        df = add_regimes(load(which))
        sigs = gen_momentum(df)
        trades, denoms, skipped = run_momo(df, sigs)
        med = float(np.median([s["sl"] for s in sigs])) if sigs else 0.0
        st = stats(trades, denoms)
        st["avgR_fixedmedian"] = stats(trades, [med] * len(trades))["avgR"]
        st["median_sl_pts"] = round(med, 1)
        st["signals"] = len(sigs)
        st["skipped_overlap"] = skipped
        momo[which] = {"stats": st, "ntrades": len(trades)}
        print(f"MOMO-{which}: sigs={len(sigs)} n={st['n']} net={st['net_pts']} "
              f"win={st['win%']} PF={st['PF']} avgR={st['avgR']} mix={st['exit_mix']} "
              f"gap%={st['gap_stop%']} skip={skipped}", flush=True)

    # ---- verdict ----
    for which in ("IS", "OOS"):
        drv[which]["stats"]["trades_light"] = None  # keep json small
        del drv[which]["trades"]
        del drv[which]["sigs"]
    result = {
        "concept": "W4-02 independent from-scratch fill-model reproduction of "
                   "drive15_long_hold (+ momo_w1_volhigh_gaponly_TP2R)",
        "verdict": "pending",
        "candidate": {
            "a": "drive15_long_hold: 15m first-bar body>=1.2*ATR, outer-third close, "
                 "close>prior-3-bar high, LONG, entry=bar close, stop=entry-1.5*ATR "
                 "(per-trade), hold-to-15:15",
            "b": "momo_w1_volhigh_gaponly_TP2R: momentum k1.7/micro/maxret0.5/PB5, "
                 "w=1.0, vol_high+gap_only, TP 2R, cap 12"},
        "my_engine": {"drive15_long_hold": {"IS": drv["IS"]["stats"],
                                            "OOS": drv["OOS"]["stats"]},
                      "momo_w1_volhigh_gaponly_TP2R": {"IS": momo["IS"]["stats"],
                                                       "OOS": momo["OOS"]["stats"]}},
        "incumbent": {
            "drive15_long_hold": {
                "IS": {"n": 52, "net_pts": 810.0, "win%": 46.2, "PF": 1.45,
                       "avgR": 0.338, "t": 1.36,
                       "exit_mix": {"stop": 27, "time": 25}, "gap_stop%": 0.0,
                       "median_sl_pts": 56.8},
                "OOS": {"n": 41, "net_pts": 711.0, "win%": 51.2, "PF": 1.77,
                        "avgR": 0.335, "t": 1.34,
                        "exit_mix": {"time": 23, "stop": 18}, "gap_stop%": 0.0,
                        "median_sl_pts": 41.4}},
            "momo_w1_volhigh_gaponly_TP2R": {
                "IS": {"n": 31, "net_pts": 279.9, "win%": 51.6, "PF": 1.53,
                       "avgR": 0.146, "exit_mix": {"stop": 12, "target": 11, "time": 8},
                       "gap_stop%": 0.0, "median_sl_pts": 32.7},
                "OOS": {"n": 42, "net_pts": 598.2, "win%": 45.2, "PF": 1.81,
                        "avgR": 0.101, "exit_mix": {"stop": 19, "target": 16, "time": 7},
                        "gap_stop%": 0.0}}},
        "differences": diffs,
        "n_trades_differing": {w: drv[w]["n_trades_differing"] for w in ("IS", "OOS")},
        "verdict_engine_agrees": None,
        "variants_tried": 2,
        "wins_where": None, "loses_where": None, "notes": "",
        "elapsed_s": round(time.time() - t0, 1),
    }
    with open(f"{SANDBOX}/agent_W402_result.json", "w") as f:
        json.dump(result, f, indent=1, default=str)
    print("WROTE agent_W402_result.json (verdict pending human-free fill below)")


if __name__ == "__main__":
    main()
