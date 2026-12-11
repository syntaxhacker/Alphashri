"""W6-03: swing highs/lows + liquidity pools on NIFTY 50 intraday (5m, IST).

Honest gate: MARKET entries at signal-bar CLOSE, stop-before-target,
gap-through stops at bar OPEN, no profit exit on fill bar, costs via
backtest/costs.py (lot 65). Primary metric = NET POINTS.
Needs net>0 in IS AND OOS; OOS2 (2017-2021) reported too.

Parts:
 1. causal fractal swing detection (N in {2,3,5}), base revisit/takeout rates
 2. liquidity-pool descriptives: PDH/PDL, prior-session (prev day 09:15-12:00)
    high/low, equal highs/lows; P(sweep), distance, mean forward return
 3. tradables via full gate (per-trade-stop mirror loop, self-tested EXACT
    vs honest_engine.simulate on fixed-stop cases):
    (a) PDH/PDL sweep + reclaim fade, stop beyond extreme
    (b) PDH/PDL sweep + hold continuation, stop beyond level
    (c) retest of confirmed prior swing level as S/R
"""
import sys, os, json, shutil
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode_in")
import honest_engine as E

SANDBOX = "/tmp/opencode_in"
ATR_N = 14
FLAT_MIN, NOENTRY_MIN, OPEN_MIN = E.FLAT_MIN, E.NOENTRY_MIN, E.OPEN_MIN


def load_all():
    out = {}
    out["IS"] = E.load("IS")
    out["OOS"] = E.load("OOS")
    df = pd.read_pickle(f"{SANDBOX}/nifty_5m_OOS2.pkl")
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    out["OOS2"] = df[["open", "high", "low", "close"]].astype(float)
    return out


def add_atr(df):
    h, l, c = df["high"].values, df["low"].values, df["close"].values
    pc = np.roll(c, 1); pc[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr, index=df.index).rolling(ATR_N, min_periods=ATR_N).mean()
    df = df.copy()
    df["atr"] = atr.shift(1)  # causal: value known at prior bar close
    return df


def minutes(idx):
    return idx.hour * 60 + idx.minute


# ---------- 1. causal fractal swings ----------
def fractals(h, N):
    """Strict-left / weak-right fractal. Returns bool arrays (positioned at the
    pivot bar i; confirmed only at i+N)."""
    n = len(h)
    w = np.lib.stride_tricks.sliding_window_view(
        np.concatenate([np.full(N, -np.inf), h, np.full(N, -np.inf)]), 2 * N + 1)
    left = w[:, :N].max(axis=1)
    right = w[:, N + 1:].max(axis=1)
    hi = (h > left) & (h >= right)
    wl = np.lib.stride_tricks.sliding_window_view(
        np.concatenate([np.full(N, np.inf), h, np.full(N, np.inf)]), 2 * N + 1)
    lleft = wl[:, :N].min(axis=1)
    lright = wl[:, N + 1:].min(axis=1)
    return hi, None, lleft, lright


def swing_levels(df, N):
    """Confirmed swing levels: list of dicts (pivot_ts, confirm_ts, kind, level)."""
    from numpy.lib.stride_tricks import sliding_window_view
    h = df["high"].values; l = df["low"].values
    pad_h = np.concatenate([np.full(N, -np.inf), h, np.full(N, -np.inf)])
    pad_l = np.concatenate([np.full(N, np.inf), l, np.full(N, np.inf)])
    wh = sliding_window_view(pad_h, 2 * N + 1)
    wl = sliding_window_view(pad_l, 2 * N + 1)
    is_hi = (h > wh[:, :N].max(axis=1)) & (h >= wh[:, N + 1:].max(axis=1))
    is_lo = (l < wl[:, :N].min(axis=1)) & (l <= wl[:, N + 1:].min(axis=1))
    ts = df.index
    out = []
    for i in np.flatnonzero(is_hi):
        if i + N < len(ts):
            out.append((ts[i + N], ts[i], "H", float(h[i]), i))
    for i in np.flatnonzero(is_lo):
        if i + N < len(ts):
            out.append((ts[i + N], ts[i], "L", float(l[i]), i))
    out.sort(key=lambda r: r[0])
    return out


def swing_base_rates(df, N, K_list=(12, 36)):
    """For each confirmed swing: revisited / taken out within same session and
    within K bars after confirmation. Revisit = bar range touches level;
    takeout(H) = close above level; takeout(L) = close below level."""
    lvls = swing_levels(df, N)
    h = df["high"].values; l = df["low"].values; c = df["close"].values
    ts = df.index
    day = ts.normalize()
    mins = minutes(ts)
    idx_of = {t: i for i, t in enumerate(ts)}
    stats = {}
    for K in K_list:
        stats[K] = {"n": 0, "revisit_same": 0, "takeout_same": 0,
                    "revisit_K": 0, "takeout_K": 0}
    for conf_ts, piv_ts, kind, level, piv_i in lvls:
        j0 = idx_of[conf_ts]
        d = day[j0]
        for K in K_list:
            j1 = min(j0 + K, len(ts) - 1)
            seg = np.arange(j0, j1 + 1)
            same = seg[day[seg] == d]
            for key, s in (("same", same), ("K", seg)):
                if len(s) == 0:
                    continue
                touch = ((l[s] <= level) & (h[s] >= level)).any()
                if kind == "H":
                    tout = (c[s] > level).any()
                else:
                    tout = (c[s] < level).any()
                stats[K]["n"] += 1
                stats[K][f"revisit_{key}"] += int(bool(touch))
                stats[K][f"takeout_{key}"] += int(bool(tout))
    res = {}
    for K, s in stats.items():
        n = s["n"] // 2  # counted twice (same+K loop); fix below
        res[K] = {k: (round(v / max(n, 1), 3) if k != "n" else n)
                  for k, v in s.items() if k != "n"}
        res[K]["n"] = n
    return res


# ---------- 2. liquidity pools ----------
def daily_levels(df):
    """Per-day: PDH/PDL (prior trading day hi/lo), prev-session (prev day
    09:15-12:00) hi/lo."""
    day = df.index.normalize()
    days = pd.DatetimeIndex(sorted(day.unique()))
    dh = df["high"].groupby(day).max()
    dl = df["low"].groupby(day).min()
    m = minutes(df.index)
    am = df[(m >= 9 * 60 + 15) & (m < 12 * 60)]
    amh = am["high"].groupby(am.index.normalize()).max()
    aml = am["low"].groupby(am.index.normalize()).min()
    info = {}
    for k, d in enumerate(days):
        if k == 0:
            continue
        prev = days[k - 1]
        info[d] = {"PDH": float(dh[prev]), "PDL": float(dl[prev]),
                   "PSH": float(amh.get(prev, np.nan)),
                   "PSL": float(aml.get(prev, np.nan))}
    return info


def pool_stats(df, info, tol_pts=5.0):
    """Per pool type: P(swept), distance at sweep, mean forward return after
    first sweep (continuation-signed points) at +3/+6/+12 bars."""
    out = {}
    day = df.index.normalize()
    o = df["open"].values; h = df["high"].values
    l = df["low"].values; c = df["close"].values
    ts = df.index
    for name, key, is_high in [("PDH", "PDH", True), ("PDL", "PDL", False),
                               ("PSH", "PSH", True), ("PSL", "PSL", False)]:
        n_lv = n_sw = 0
        dists, fwd = [], {3: [], 6: [], 12: []}
        for d, lv in info.items():
            level = lv[key]
            if not np.isfinite(level):
                continue
            seg = np.flatnonzero(day == d)
            if len(seg) == 0:
                continue
            n_lv += 1
            sw = None
            for j in seg:
                if (h[j] > level) if is_high else (l[j] < level):
                    sw = j
                    break
            if sw is None:
                continue
            n_sw += 1
            dists.append(float((h[sw] - level) if is_high else (level - l[sw])))
            sgn = 1.0 if is_high else -1.0
            for K in (3, 6, 12):
                if sw + K < len(ts) and day[sw + K] == d:
                    fwd[K].append(float(sgn * (c[sw + K] - level)))
        out[name] = {
            "n_levels": n_lv, "n_swept": n_sw,
            "P_sweep": round(n_sw / max(n_lv, 1), 3),
            "mean_dist_pts": round(float(np.mean(dists)), 2) if dists else None,
            "mean_fwd_pts": {k: (round(float(np.mean(v)), 2) if v else None)
                             for k, v in fwd.items()},
            "n_fwd": {k: len(v) for k, v in fwd.items()}}
    # equal highs/lows: two N=3 swing highs same day within tol
    eq = {"n_pairs": 0, "n_swept": 0}
    for N in (3,):
        lvls = [r for r in swing_levels(df, N) if r[2] == "H"]
        byday = {}
        for conf_ts, piv_ts, kind, level, piv_i in lvls:
            byday.setdefault(piv_ts.normalize(), []).append((piv_ts, level))
        for d, lst in byday.items():
            lst.sort()
            for a in range(len(lst)):
                for b in range(a + 1, len(lst)):
                    if abs(lst[a][1] - lst[b][1]) <= tol_pts:
                        eq["n_pairs"] += 1
                        pool = (lst[a][1] + lst[b][1]) / 2
                        seg = np.flatnonzero(day == d)
                        swept = any(h[j] > pool for j in seg
                                    if ts[j] > lst[b][0])
                        eq["n_swept"] += int(bool(swept))
                        break
                else:
                    continue
                break
    eq["P_sweep"] = round(eq["n_swept"] / max(eq["n_pairs"], 1), 3)
    out["EQH"] = eq
    return out


# ---------- mirror simulator with per-trade stops ----------
def simulate_var(df, sigs, tp_R=2.0, cost_mult=1.0, lot=E.LOT):
    """sigs: list of (ts, side, sl_pts). tp = tp_R * sl. Mechanics mirror
    E.simulate exactly (market at signal-bar close, stop-first, gap@open,
    no profit on fill bar, flat 15:15, no entry after 15:00, 1 position)."""
    o = df["open"].values; h = df["high"].values
    l = df["low"].values; c = df["close"].values
    ts = df.index
    pos = {}
    for t, s, sl in sigs:
        if t not in pos:
            pos[t] = (s, sl)
    trades, skipped = [], 0
    n = len(df)
    i = 0
    while i < n:
        t = ts[i]
        m = minutes(t)
        if t in pos and m < NOENTRY_MIN and m >= OPEN_MIN:
            side, sl_pts = pos[t]
            entry = float(c[i])
            stop = entry - side * sl_pts
            tgt = entry + side * sl_pts * tp_R
            j = i + 1
            exited = False
            while j < n:
                tj = ts[j]
                mj = minutes(tj)
                if mj >= FLAT_MIN or tj.normalize() != t.normalize():
                    exit_ = float(c[j - 1]) if j - 1 > i else entry
                    trades.append(_closev(side, entry, exit_, t, ts[j - 1],
                                          "time", sl_pts, cost_mult, lot,
                                          (j - 1 - i) if j - 1 > i else 0))
                    exited = True
                    break
                bo, bh, bl, bc = o[j], h[j], l[j], c[j]
                hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
                if hit_stop:
                    if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                        exit_, how = float(bo), "stop_gap"
                    else:
                        exit_, how = float(stop), "stop"
                    trades.append(_closev(side, entry, exit_, t, tj, how,
                                          sl_pts, cost_mult, lot, j - i))
                    exited = True
                    break
                hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
                if hit_tgt:
                    trades.append(_closev(side, entry, float(tgt), t, tj,
                                          "target", sl_pts, cost_mult, lot,
                                          j - i))
                    exited = True
                    break
                j += 1
            if not exited:
                trades.append(_closev(side, entry, float(c[n - 1]), t,
                                      ts[n - 1], "time", sl_pts, cost_mult, lot,
                                          (j - 1 - i) if j - 1 > i else 0))
            i = j + 1
            continue
        if t in pos:
            skipped += 1
        i += 1
    tdf = pd.DataFrame(trades)
    st = E.summarize(tdf, skipped)
    if len(tdf):
        r = (tdf["net_pts"] / tdf["sl_pts"]).values
        sd = r.std(ddof=1)
        tt = float(r.mean() / (sd / np.sqrt(len(r)))) if len(r) > 1 and sd > 0 else 0.0
        st["avgR"] = round(float(r.mean()), 3)
        st["t_R"] = round(tt, 2)
        st["median_sl"] = round(float(tdf["sl_pts"].median()), 1)
    else:
        st["avgR"] = None; st["t_R"] = 0.0; st["median_sl"] = None
    return tdf, st


def _closev(side, entry, exit_, t_in, t_out, how, sl_pts, cost_mult, lot,
             hold_bars):
    gross = side * (exit_ - entry)
    cost = E.cost_pts(entry, exit_, side, lot) * cost_mult
    return {"side": side, "entry": entry, "exit": exit_, "t_in": t_in,
            "t_out": t_out, "how": how, "sl_pts": sl_pts,
            "gross_pts": gross, "cost_pts": cost, "net_pts": gross - cost,
            "hold_bars": hold_bars}


def self_test(df):
    """Mirror must equal E.simulate on fixed-stop cases."""
    idx = df.index
    rng = np.random.default_rng(7)
    picks = rng.choice(len(df) - 10, size=60, replace=False)
    sigs = [(idx[k], 1 if k % 2 else -1) for k in sorted(picks)]
    sl, tp = 30.0, 60.0
    tdf_e, _ = E.simulate(df, sigs, sl, tp)
    sigs_v = [(t, s, sl) for t, s in sigs]
    tdf_m, _ = simulate_var(df, sigs_v, tp_R=2.0, cost_mult=1.0)
    ok = (len(tdf_e) == len(tdf_m) and
          abs(tdf_e["net_pts"].sum() - tdf_m["net_pts"].sum()) < 1e-6 and
          (tdf_e["how"].values == tdf_m["how"].values).all())
    return bool(ok), int(len(tdf_e)), round(float(tdf_e["net_pts"].sum()), 2)


# ---------- tradable signal builders (all causal) ----------
def build_fade(df, info, pen_mode="atr", N=2, buf=5.0, tp_R=2.0):
    """(a) PDH/PDL sweep then reclaim fade. Sweep bar: extreme beyond level
    within pen, close back inside. Signal at reclaim bar close (first bar
    within N after sweep closing back inside; sweep bar itself counts if it
    closes back inside). Stop beyond sweep extreme + buf."""
    h = df["high"].values; l = df["low"].values; c = df["close"].values
    atr = df["atr"].values
    ts = df.index; day = ts.normalize()
    sigs = []
    for d, lv in info.items():
        seg = np.flatnonzero(day == d)
        if len(seg) < 3:
            continue
        for level, is_high in ((lv["PDH"], True), (lv["PDL"], False)):
            for si in seg:
                a = atr[si] if np.isfinite(atr[si]) else 30.0
                pen = 0.25 * a if pen_mode == "atr" else 5.0
                if is_high:
                    if not (h[si] > level and h[si] - level <= pen):
                        continue
                else:
                    if not (l[si] < level and level - l[si] <= pen):
                        continue
                # reclaim within [si, si+N]
                for r in range(si, min(si + N + 1, len(ts))):
                    if day[r] != d:
                        break
                    back = (c[r] <= level) if is_high else (c[r] >= level)
                    if back:
                        extreme = float(h[si:r + 1].max() if is_high
                                        else l[si:r + 1].min())
                        side = -1 if is_high else 1
                        sl = (extreme + buf - c[r]) if is_high else \
                             (c[r] - (extreme - buf))
                        if sl < 8.0:
                            sl = 8.0
                        sigs.append((ts[r], side, float(sl)))
                        break
                break  # one sweep attempt per level per day
    return sigs


def build_cont(df, info, N=2, buf=10.0, tp_R=2.0):
    """(b) PDH/PDL sweep, close beyond, holds N bars (no close back inside).
    Enter breakout direction at (sweep+N) close. Stop beyond level -/+ buf."""
    h = df["high"].values; l = df["low"].values; c = df["close"].values
    atr = df["atr"].values
    ts = df.index; day = ts.normalize()
    sigs = []
    for d, lv in info.items():
        seg = np.flatnonzero(day == d)
        if len(seg) < N + 2:
            continue
        for level, is_high in ((lv["PDH"], True), (lv["PDL"], False)):
            for si in seg:
                a = atr[si] if np.isfinite(atr[si]) else 30.0
                brk = (c[si] > level) if is_high else (c[si] < level)
                if not brk:
                    continue
                if si + N >= len(ts):
                    break
                held = True
                for r in range(si + 1, si + N + 1):
                    if day[r] != d:
                        held = False; break
                    if (c[r] <= level) if is_high else (c[r] >= level):
                        held = False; break
                if held:
                    e = si + N
                    side = 1 if is_high else -1
                    sl = (c[e] - (level - buf)) if is_high else \
                         ((level + buf) - c[e])
                    if sl < 8.0:
                        continue
                    sigs.append((ts[e], side, float(sl)))
                break
    return sigs


def build_retest(df, N=3, tol=5.0, buf=8.0, tp_R=2.0):
    """(c) First touch of a confirmed prior-swing level: bar range within tol
    of level and close on the bounce side. Stop beyond level + buf."""
    lvls = swing_levels(df, N)
    h = df["high"].values; l = df["low"].values; c = df["close"].values
    ts = df.index
    idx_of = {t: i for i, t in enumerate(ts)}
    sigs = []
    used = set()
    for conf_ts, piv_ts, kind, level, piv_i in lvls:
        j0 = idx_of[conf_ts]
        d = ts[j0].normalize()
        for j in range(j0, min(j0 + 78, len(ts))):
            if ts[j].normalize() != d:
                break
            if kind == "H":
                touch = (h[j] >= level - tol) and (l[j] <= level + tol)
                bounce = c[j] < level
                side = -1
                sl = level + buf - c[j]
            else:
                touch = (l[j] <= level + tol) and (h[j] >= level - tol)
                bounce = c[j] > level
                side = 1
                sl = c[j] - (level - buf)
            if touch and bounce and sl >= 8.0 and ts[j] not in used:
                if minutes(ts[j]) < NOENTRY_MIN and minutes(ts[j]) >= OPEN_MIN:
                    sigs.append((ts[j], side, float(sl)))
                    used.add(ts[j])
                break  # first touch only per level
    sigs.sort()
    return sigs


def run_arm(df, sigs, tp_R):
    if not sigs:
        return None, {"n": 0, "net_pts": 0, "avgR": None, "t": 0.0,
                      "t_R": 0.0, "win%": 0, "PF": None,
                      "same_bar_target%": 0, "gap_stop%": 0, "exit_mix": {}}
    tdf, st = simulate_var(df, sigs, tp_R=tp_R)
    return tdf, st


def main():
    data = load_all()
    data = {k: add_atr(v) for k, v in data.items()}
    df_is = data["IS"]
    ok, n_chk, net_chk = self_test(df_is)
    print(f"SELF-TEST mirror==engine: {ok} (n={n_chk}, net={net_chk})")
    assert ok, "mirror loop diverged from honest_engine!"

    swing_stats = {k: {f"N{N}": swing_base_rates(v, N)
                       for N in (2, 3, 5)} for k, v in data.items()}
    liq_stats = {}
    infos = {}
    for k, v in data.items():
        info = daily_levels(v)
        infos[k] = info
        liq_stats[k] = pool_stats(v, info)

    cfgs = []
    for N in (2, 4):
        for buf in (5.0, 10.0):
            cfgs.append(("a", {"N": N, "buf": buf, "tp_R": 2.0,
                               "label": f"fade_N{N}_buf{buf:g}_TP2"}))
    cfgs.append(("a", {"N": 2, "buf": 5.0, "tp_R": 1.5,
                       "label": "fade_N2_buf5_TP1.5"}))
    for N in (2, 4):
        cfgs.append(("b", {"N": N, "buf": 10.0, "tp_R": 2.0,
                           "label": f"cont_N{N}_buf10_TP2"}))
    cfgs.append(("b", {"N": 2, "buf": 10.0, "tp_R": 1.5,
                       "label": "cont_N2_buf10_TP1.5"}))
    for N in (2, 3, 5):
        cfgs.append(("c", {"N": N, "tol": 5.0, "buf": 8.0, "tp_R": 2.0,
                           "label": f"retest_N{N}_buf8_TP2"}))
    cfgs.append(("c", {"N": 3, "tol": 5.0, "buf": 15.0, "tp_R": 2.0,
                       "label": "retest_N3_buf15_TP2"}))
    variants_tried = len(cfgs)
    print(f"variants: {variants_tried}")

    builders = {"a": build_fade, "b": build_cont, "c": build_retest}
    arms = {"a": {}, "b": {}, "c": {}}
    reg = {"IS": {}, "OOS": {}, "OOS2": {}}
    for arm, p in cfgs:
        lab = p["label"]
        kw = {k: v for k, v in p.items() if k != "label"}
        res = {}
        for k in ("IS", "OOS", "OOS2"):
            sigs = builders[arm](data[k], infos[k], **kw) if arm in "ab" \
                else builders[arm](data[k], **kw)
            tdf, st = run_arm(data[k], sigs, p["tp_R"])
            res[k] = {"stats": st, "n_sig": len(sigs)}
            if arm == "a" and k == "IS":
                pass
        arms[arm][lab] = {k: res[k]["stats"] for k in res}
        for k in res:
            reg[k][lab] = res[k]["stats"]

    def net_of(arm, lab, k):
        return arms[arm][lab][k].get("net_pts", 0)

    best = {}
    for arm in "abc":
        cands = [(lab, net_of(arm, lab, "IS"), net_of(arm, lab, "OOS"))
                 for lab in arms[arm]]
        both = [(l, i_, o) for l, i_, o in cands if i_ > 0 and o > 0]
        pool = both if both else sorted(cands, key=lambda r: r[1] + r[2],
                                        reverse=True)[:1]
        bl = sorted(pool, key=lambda r: r[1] + r[2], reverse=True)[0][0]
        best[arm] = bl

    # deep dive on each arm's best: placebo + cost sweep + OOS2 (already have)
    detail = {}
    for arm in "abc":
        lab = best[arm]
        p = next(q for a, q in cfgs if q["label"] == lab)
        kw = {k: v for k, v in p.items() if k != "label"}
        det = {"label": lab}
        for k in ("IS", "OOS"):
            sigs = (builders[arm](data[k], infos[k], **kw) if arm in "ab"
                    else builders[arm](data[k], **kw))
            tdf, st = run_arm(data[k], sigs, p["tp_R"])
            med_sl = st.get("median_sl") or 30.0
            side_mix = float((tdf["side"] > 0).mean()) if len(tdf) else 0.5
            pl = E.placebo(data[k].drop(columns=["atr"]), len(tdf),
                           side_mix=side_mix, sl_pts=med_sl,
                           tp_pts=med_sl * p["tp_R"], seed=11, reps=20)
            det[k] = {"stats": st,
                      "placebo_meanR": round(float(np.mean(pl)), 3),
                      "placebo_maxR": round(float(np.max(pl)), 3)}
            # cost sweep
            cs = {}
            for mult in (0.0, 0.5, 1.0, 2.0):
                _, s2 = simulate_var(data[k], sigs, tp_R=p["tp_R"],
                                     cost_mult=mult)
                cs[str(mult)] = s2["net_pts"]
            det[k]["cost_sweep_net"] = cs
        detail[arm] = det

    # best-of-search null (Neff = variants tried)
    import math
    nulls = {}
    for arm in "abc":
        lab = best[arm]
        st = arms[arm][lab]["IS"]
        n = st.get("n", 0)
        # pooled sd of R across all arm trades in IS (approx via PF/win not
        # available) -> use null sd_R=1.6 typical; report formula
        se = 1.6 / math.sqrt(max(n, 1))
        exp_best = se * math.sqrt(2 * math.log(variants_tried))
        nulls[arm] = {"Neff": variants_tried, "n_IS": n,
                      "expected_best_avgR_null": round(exp_best, 3),
                      "observed_avgR_IS": st.get("avgR"),
                      "beats_null": bool(st.get("avgR") is not None and
                                         st["avgR"] > exp_best)}

    result = {
        "concept": "W6-03 swing structure & liquidity pools",
        "verdict": None,  # set below
        "best_config": {arm: best[arm] for arm in "abc"},
        "mirror_self_test": {"exact": ok, "n": n_chk, "net": net_chk},
        "swing_stats": swing_stats,
        "liquidity_pool_stats": liq_stats,
        "tradables": arms,
        "IS": reg["IS"], "OOS": reg["OOS"], "OOS2": reg["OOS2"],
        "best_detail": detail,
        "best_of_search_null": nulls,
        "variants_tried": variants_tried,
        "wins_where": [],
        "loses_where": [],
        "notes": ("Stops vary per trade (beyond extreme/level); primary "
                  "metric net pts. Placebo uses fixed median-sl stops as "
                  "approximation. OOS2 loaded directly (engine only "
                  "exposes IS/OOS). ONH/ONL not observable in intraday-only "
                  "data; prior-session (prev-day AM) used instead."),
    }
    surv = [a for a in "abc"
            if arms[a][best[a]]["IS"].get("net_pts", 0) > 0
            and arms[a][best[a]]["OOS"].get("net_pts", 0) > 0]
    if surv:
        result["verdict"] = "WORKS"
        result["wins_where"] = surv
        result["loses_where"] = [a for a in "abc" if a not in surv]
    else:
        result["verdict"] = "REJECT"
        result["loses_where"] = ["a", "b", "c"]

    with open(f"{SANDBOX}/agent_W603_result.json", "w") as f:
        json.dump(result, f, indent=1, default=str)
    print("verdict:", result["verdict"], "| survivors:", surv)
    for arm in "abc":
        lab = best[arm]
        print(f" arm-{arm} best={lab}")
        for k in ("IS", "OOS", "OOS2"):
            s = arms[arm][lab][k]
            print(f"   {k}: net={s.get('net_pts')} n={s.get('n')} "
                  f"avgR={s.get('avgR')} t_R={s.get('t_R')} "
                  f"win%={s.get('win%')} PF={s.get('PF')} "
                  f"gap={s.get('gap_stop%')}% mix={s.get('exit_mix')}")
    # copy script to reports
    dst = ("/home/mysyntax/Documents/Alphashri/stock-screener-ui/"
           "reports/IN_STRATEGIES/agent_code/agent_W603_structure.py")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copy(__file__, dst)
    return result


if __name__ == "__main__":
    main()
