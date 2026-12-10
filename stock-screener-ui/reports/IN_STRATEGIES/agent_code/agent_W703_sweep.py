"""W7-03: sweep-reclaim (H5) + MSS confirmation (H6) + volume divergence (H9).

H5: 5m sweep of PDH/PDL + close back INSIDE prior range within N bars ->
    fade (market entry at reclaim close, stop beyond sweep extreme+buf).
H6: sweep + MSS (close beyond last opposite CONFIRMED pivot) ->
    continuation (entry at MSS close, stop beyond sweep extreme+buf).
H9: VOLWINDOW ONLY (only window with real volume): new session highs on
    FALLING 5m volume vs RISING volume -> 30-bar pullback to session VWAP.

Fill-honest mirror sim (market-at-close, stop-before-target, gap-stop at
OPEN, no profit on fill bar, flat 15:15, costs via backtest/costs.py lot 65).
Self-tested EXACT vs honest_engine.simulate on a constant-SL arm.
"""
import sys, json
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode_in")
import honest_engine as E

SANDBOX = "/tmp/opencode_in"
OPEN_MIN = 9 * 60 + 15
NOENTRY_MIN = 15 * 60 + 0
FLAT_MIN = 15 * 60 + 15

def load_which(which):
    if which in ("IS", "OOS"):
        return E.load(which)
    assert which in ("OOS2", "VOLWINDOW"), which
    df = pd.read_pickle(f"{SANDBOX}/nifty_5m_{which}.pkl").sort_index()
    df = df[~df.index.duplicated(keep="first")]
    cols = ["open", "high", "low", "close"] + (["volume"] if "volume" in df.columns else [])
    return df[cols].astype(float)

def minutes(idx):
    return idx.hour * 60 + idx.minute

def sessions(df):
    days = df.groupby(df.index.normalize())
    out = []
    for d, g in days:
        out.append((d, g))
    return out

def prev_levels(all_sessions, k):
    """PDH/PDL for session k = prev session high/low. None if unavailable."""
    if k == 0:
        return None
    pg = all_sessions[k - 1][1]
    return float(pg["high"].max()), float(pg["low"].min())

# ---------- mirror simulator (per-trade sl/tp) ----------
def mirror_sim(df, sigs, cost_mult=1.0):
    """sigs: list of (ts, side, sl_pts, tp_pts|None, time_exit|None).
    Engine-identical ordering. Returns trades DataFrame."""
    o = df["open"].values; h = df["high"].values; l = df["low"].values
    c = df["close"].values; ts = df.index
    idx = {t: k for k, t in enumerate(ts)}
    recs = sorted(sigs, key=lambda s: idx.get(s[0], 10 ** 18))
    trades = []
    busy_until = -1
    skipped = 0
    for (t, side, sl_pts, tp_pts, tcap) in recs:
        if t not in idx:
            continue
        i = idx[t]
        m = minutes(t)
        if m < OPEN_MIN or m >= NOENTRY_MIN:
            continue
        if i <= busy_until:
            skipped += 1
            continue
        entry = float(c[i])
        stop = entry - side * sl_pts
        tgt = entry + side * tp_pts if tp_pts else None
        j = i + 1
        exited = False
        while j < len(df):
            tj = ts[j]
            mj = minutes(tj)
            if mj >= FLAT_MIN or tj.normalize() != t.normalize():
                trades.append(_close(side, entry, float(c[j - 1]), t, ts[j - 1],
                                     "time", sl_pts, cost_mult))
                busy_until = j - 1
                exited = True
                break
            bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
            hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
            if hit_stop:
                if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                    ex, how = bo, "stop_gap"
                else:
                    ex, how = stop, "stop"
                trades.append(_close(side, entry, ex, t, tj, how, sl_pts, cost_mult))
                busy_until = j
                exited = True
                break
            if tgt is not None and ((bh >= tgt) if side > 0 else (bl <= tgt)):
                trades.append(_close(side, entry, tgt, t, tj, "target", sl_pts, cost_mult))
                busy_until = j
                exited = True
                break
            if tcap is not None and (j - i) >= tcap:
                trades.append(_close(side, entry, bc, t, tj, "time", sl_pts, cost_mult))
                busy_until = j
                exited = True
                break
            j += 1
        if not exited:
            trades.append(_close(side, entry, float(c[-1]), t, ts[-1],
                                 "time", sl_pts, cost_mult))
            busy_until = len(df) - 1
    tdf = pd.DataFrame(trades)
    return tdf, skipped

def _close(side, entry, exit_, t_in, t_out, how, sl_pts, cost_mult):
    gross = side * (exit_ - entry)
    cost = E.cost_pts(entry, exit_, side) * cost_mult
    return {"side": side, "entry": entry, "exit": exit_, "t_in": t_in,
            "t_out": t_out, "how": how, "gross_pts": gross,
            "cost_pts": cost, "net_pts": gross - cost, "sl_pts": sl_pts,
            "R": (gross - cost) / sl_pts if sl_pts else 0.0}

def stats_net(tdf, skipped=0):
    if tdf is None or len(tdf) == 0:
        return {"n": 0, "win%": 0, "net_pts": 0, "mean_pts": 0, "PF": 0,
                "t": 0, "same_bar_target%": 0, "gap_stop%": 0,
                "exit_mix": {}, "skipped_overlap": skipped, "avgR": 0, "t_R": 0}
    n = len(tdf)
    net = tdf["net_pts"].values
    wins = (net > 0).sum()
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    t = float(net.mean() / (net.std(ddof=1) / np.sqrt(n))) if n > 1 and net.std(ddof=1) > 0 else 0.0
    r = tdf["R"].values
    tr = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gap = int((tdf["how"] == "stop_gap").sum())
    return {"n": n, "win%": round(100 * wins / n, 1),
            "net_pts": round(float(net.sum()), 1),
            "mean_pts": round(float(net.mean()), 2),
            "PF": round(pf, 2) if pf != float("inf") else "inf",
            "t": round(t, 2),
            "same_bar_target%": 0.0,
            "gap_stop%": round(100 * gap / n, 1),
            "exit_mix": tdf["how"].value_counts().to_dict(),
            "skipped_overlap": skipped,
            "avgR": round(float(r.mean()), 3), "t_R": round(tr, 2)}

# ---------- structure helpers (all causal) ----------
def first_sweep(g, pdh, pdl):
    """First down-sweep (low<pdl) and first up-sweep (high>pdh) bars. Returns dict."""
    out = {}
    hh = g["high"].values; ll = g["low"].values
    for k in range(len(g)):
        if "dn" not in out and ll[k] < pdl:
            out["dn"] = k
        if "up" not in out and hh[k] > pdh:
            out["up"] = k
        if "dn" in out and "up" in out:
            break
    return out

def reclaim_bar(g, i, N, side, lvl):
    """First bar r in [i, i+N) closing back inside. None if absent."""
    cc = g["close"].values
    for r in range(i, min(i + N, len(g))):
        if side == "dn" and cc[r] > lvl:
            return r
        if side == "up" and cc[r] < lvl:
            return r
    return None

def confirmed_pivots(g, N):
    """Fractal pivots, causal: pivot at j known at bar j+N. Returns
    (hi_list[(barpos, level)], lo_list). Strict (ties -> earliest)."""
    hh = g["high"].values; ll = g["low"].values
    hi, lo = [], []
    for j in range(N, len(g) - N):
        if hh[j] == max(hh[j - N:j + N + 1]) and list(hh[j - N:j + N + 1]).index(max(hh[j - N:j + N + 1])) == N:
            hi.append((j, float(hh[j])))
        if ll[j] == min(ll[j - N:j + N + 1]) and list(ll[j - N:j + N + 1]).index(min(ll[j - N:j + N + 1])) == N:
            lo.append((j, float(ll[j])))
    return hi, lo

def mss_bar(g, i, K, N, side, hi, lo):
    """First bar m in (i, i+K] closing beyond last opposite CONFIRMED pivot.
    side dn (down sweep) -> need close > last confirmed swing high;
    pivot j confirmed by m requires j+N <= m."""
    cc = g["close"].values
    for m in range(i + 1, min(i + K + 1, len(g))):
        cands = [(j, v) for (j, v) in (hi if side == "dn" else lo) if j + N <= m]
        if not cands:
            continue
        _, lvl = cands[-1]
        if side == "dn" and cc[m] > lvl:
            return m, lvl
        if side == "up" and cc[m] < lvl:
            return m, lvl
    return None, None

def end_pos(g):
    """Last bar index tradeable before 15:15 flat (mirror of engine)."""
    ts = g.index
    for k in range(len(g)):
        if minutes(ts[k]) >= FLAT_MIN:
            return k - 1
    return len(g) - 1

def excursion(g, ref, end, side):
    """Max favorable/adverse excursion in pts from ref close over (ref, end]."""
    if ref is None or end is None or ref >= end:
        return None
    base = float(g["close"].values[ref])
    hh = g["high"].values[ref + 1:end + 1]
    ll = g["low"].values[ref + 1:end + 1]
    if len(hh) == 0:
        return None
    fav = (hh.max() - base) if side > 0 else (base - ll.min())
    adv = (base - ll.min()) if side > 0 else (hh.max() - base)
    return float(fav), float(adv)

# ---------- H5/H6 event scan ----------
K_MSS = 12  # fixed MSS search horizon (disclosed, not searched)

def scan_h5h6(df):
    sess = sessions(df)
    rows = []
    for k, (d, g) in enumerate(sess):
        lv = prev_levels(sess, k)
        if lv is None:
            continue
        pdh, pdl = lv
        sw = first_sweep(g, pdh, pdl)
        e = end_pos(g)
        for side, lvl in (("dn", pdl), ("up", pdh)):
            if side not in sw:
                continue
            i = sw[side]
            if i >= e:
                continue
            fade_side = +1 if side == "dn" else -1
            cont_side = -fade_side
            sweep_ext = float(g["low"].values[i]) if side == "dn" else float(g["high"].values[i])
            opp_sofar = (float(g["high"].values[:i + 1].max()) if side == "dn"
                         else float(g["low"].values[:i + 1].min()))
            for N in (2, 4):
                r = reclaim_bar(g, i, N, side, lvl)
                ref_reclaim = r
                ref_noreclaim = min(i + N - 1, e)
                # MSS at pivot N=2,3
                for PN in (2, 3):
                    hi, lo = confirmed_pivots(g, PN)
                    m, mlvl = mss_bar(g, i, K_MSS, PN, side, hi, lo)
                    rows.append({
                        "date": str(d.date()), "side": side, "sweep_i": i,
                        "sweep_ext": sweep_ext, "opp_sofar": opp_sofar,
                        "N": N, "reclaim_r": r, "ref_noreclaim": ref_noreclaim,
                        "PN": PN, "mss_m": m, "mss_lvl": mlvl,
                        "fade_side": fade_side, "cont_side": cont_side,
                        "end": e, "ts": list(g.index),
                        "close": list(map(float, g["close"].values)),
                    })
    return rows

def desc_excursion(rows, key_ref, side_key, opp_hit_dir):
    """Median fav/adv excursion + P(reach opp extreme so far)."""
    favs, advs, hits = [], [], 0
    n = 0
    for r in rows:
        ref = r[key_ref]
        if ref is None or ref >= r["end"]:
            continue
        ts = r["ts"]
        if minutes(ts[ref]) >= NOENTRY_MIN:
            continue
        base = r["close"][ref]
        post_h = max([r["close"][k] for k in range(ref + 1, r["end"] + 1)] + [float("-inf")])
        # need highs/lows: recompute from stored? store minimal: use closes proxy is WRONG.
        n += 1
    return n

# highs/lows needed for excursions; do descriptive in a second pass with df access
def describe(df, rows, regime):
    """Conditional excursion stats. Returns dict."""
    out = {}
    # H5: reclaim vs no-reclaim, fade direction
    for grp, sel in (("reclaim", lambda r: r["reclaim_r"] is not None),
                     ("noreclaim", lambda r: r["reclaim_r"] is None)):
        favs, advs, hits, n = [], [], 0, 0
        for (N, evs) in groupby_N(rows):
            for r in evs:
                if not sel(r):
                    continue
                ref = r["reclaim_r"] if grp == "reclaim" else r["ref_noreclaim"]
                ex = excursion(df_day(df, r), ref, r["end"], r["fade_side"])
                if ex is None:
                    continue
                n += 1
                favs.append(ex[0]); advs.append(ex[1])
                if hit_opp(df_day(df, r), r, ref):
                    hits += 1
        out[f"H5_{grp}"] = summ(favs, advs, hits, n)
    # H6: MSS vs no-MSS (PN=2 and PN=3 pooled? report per PN), continuation dir
    for PN in (2, 3):
        for grp, sel in (("mss", lambda r: r["mss_m"] is not None),
                         ("nomss", lambda r: r["mss_m"] is None)):
            favs, advs, hits, n = [], [], 0, 0
            for r in rows:
                if r["PN"] != PN or not sel(r):
                    continue
                ref = r["mss_m"] if grp == "mss" else min(r["sweep_i"] + K_MSS, r["end"])
                if r["mss_m"] is None and r["ref_nomss_invalid"]:
                    continue
                ex = excursion(df_day(df, r), ref, r["end"], r["cont_side"])
                if ex is None:
                    continue
                n += 1
                favs.append(ex[0]); advs.append(ex[1])
            out[f"H6_PN{PN}_{grp}"] = summ(favs, advs, hits, n)
    return out

_day_cache = {}
def df_day(df, r):
    d = r["date"]
    if d not in _day_cache:
        _day_cache[d] = df[df.index.normalize() == pd.Timestamp(d, tz="Asia/Kolkata")]
    return _day_cache[d]

def hit_opp(g, r, ref):
    """Did price reach the opposite extreme-so-far after ref?"""
    if ref >= r["end"]:
        return False
    if r["side"] == "dn":
        return bool((g["high"].values[ref + 1:r["end"] + 1] >= r["opp_sofar"]).any())
    return bool((g["low"].values[ref + 1:r["end"] + 1] <= r["opp_sofar"]).any())

def groupby_N(rows):
    from itertools import groupby
    rows = sorted(rows, key=lambda r: (r["date"], r["side"], r["N"]))
    for N, evs in groupby(rows, key=lambda r: (r["date"], r["side"], r["N"])):
        yield N, list(evs)

def summ(favs, advs, hits, n):
    import numpy as _np
    if n == 0:
        return {"n": 0}
    return {"n": n, "med_fav": round(float(_np.median(favs)), 1),
            "med_adv": round(float(_np.median(advs)), 1),
            "P_reach_opp": round(hits / n, 3)}

# ---------- tradable builders ----------
def build_h5_signals(df, rows, N, buf, exit_tp2, fade=True, reclaim_only=True):
    sigs = []
    seen = set()
    for r in rows:
        if r["N"] != N or r["PN"] != 2:
            continue
        has = r["reclaim_r"] is not None
        if reclaim_only and not has:
            continue
        if not reclaim_only and has:
            continue
        ref = r["reclaim_r"] if has else r["ref_noreclaim"]
        if ref is None or ref >= r["end"]:
            continue
        t = r["ts"][ref]
        if minutes(t) >= NOENTRY_MIN or minutes(t) < OPEN_MIN:
            continue
        side = r["fade_side"] if fade else r["cont_side"]
        entry = r["close"][ref]
        if side == r["fade_side"]:
            sl = (entry - (r["sweep_ext"] - buf)) if side > 0 else ((r["sweep_ext"] + buf) - entry)
        else:  # continuation after reclaim: symmetric stop (mirror distance)
            sl = (entry - (r["sweep_ext"] - buf)) if False else None
            base = abs(entry - r["sweep_ext"]) + buf
            sl = base
        if sl is None or sl <= 0:
            continue
        tp = 2.0 * sl if exit_tp2 else None
        key = (str(t), side)
        if key in seen:
            continue
        seen.add(key)
        sigs.append((t, side, float(sl), (float(tp) if tp else None), None))
    return sigs

def build_h6_signals(df, rows, PN, buf, exit_tp2, cont=True):
    sigs = []
    seen = set()
    for r in rows:
        if r["PN"] != PN or r["N"] != 4:
            continue
        if r["mss_m"] is None or r["mss_m"] >= r["end"]:
            continue
        ref = r["mss_m"]
        t = r["ts"][ref]
        if minutes(t) >= NOENTRY_MIN or minutes(t) < OPEN_MIN:
            continue
        side = r["cont_side"] if cont else r["fade_side"]
        entry = r["close"][ref]
        base = abs(entry - r["sweep_ext"]) + buf
        if base <= 0:
            continue
        tp = 2.0 * base if exit_tp2 else None
        key = (str(t), side)
        if key in seen:
            continue
        seen.add(key)
        sigs.append((t, side, float(base), (float(tp) if tp else None), None))
    return sigs

def run_arm(df, sigs, cost_mult=1.0):
    tdf, skipped = mirror_sim(df, sigs, cost_mult=cost_mult)
    s = stats_net(tdf, skipped)
    return tdf, s

def placebo_arm(df, n, side_frac, sl, tp, seed=7, reps=20):
    rng = np.random.default_rng(seed)
    idx = df.index
    out = []
    for _ in range(reps):
        picks = rng.choice(len(idx) - 5, size=min(n, len(idx) - 5), replace=False)
        sigs = [(idx[k], +1 if rng.random() < side_frac else -1) for k in sorted(picks)]
        tdf, st = E.simulate(df, sigs, sl, tp)
        if len(tdf):
            out.append(E.stats_R(tdf, sl)["avgR"])
        else:
            out.append(0.0)
    return {"mean": round(float(np.mean(out)), 3), "max": round(float(np.max(out)), 3)}

def null_best(Neff, n, sdR):
    import math
    if n <= 1 or Neff < 2:
        return 0.0
    emax = math.sqrt(2 * math.log(Neff))
    return round(emax * sdR / math.sqrt(n), 3)

def main():
    data = {w: load_which(w) for w in ("IS", "OOS", "OOS2", "VOLWINDOW")}
    dfIS = data["IS"]
    # ---- mirror self-test (constant SL/TP vs honest_engine) ----
    ts = dfIS.index
    cc = dfIS["close"]
    test_sigs = []
    for k in range(50, 3000, 37):
        t = ts[k]
        if minutes(t) < NOENTRY_MIN:
            test_sigs.append((t, +1 if k % 2 == 0 else -1))
    tdf_e, _ = E.simulate(dfIS, test_sigs, 30.0, 60.0)
    msigs = [(t, s, 30.0, 60.0, None) for (t, s) in test_sigs]
    tdf_m, _ = mirror_sim(dfIS, msigs)
    exact = (len(tdf_e) == len(tdf_m) and
             abs(tdf_e["net_pts"].sum() - tdf_m["net_pts"].sum()) < 1e-6 and
             (tdf_e["how"].values == tdf_m["how"].values).all())
    print("mirror self-test exact:", exact, len(tdf_e),
          round(float(tdf_e["net_pts"].sum()), 2))
    assert exact, "mirror sim must match honest_engine exactly"

    res = {"mirror_self_test": {"exact": bool(exact), "n": len(tdf_e),
                                "net": round(float(tdf_e["net_pts"].sum()), 2)}}
    rows = {}
    for w in ("IS", "OOS", "OOS2"):
        _day_cache.clear()
        rows[w] = scan_h5h6(data[w])
        _day_cache.clear()
    # descriptive needs df access: rebuild per-regime with cache set
    desc = {}
    for w in ("IS", "OOS", "OOS2"):
        _day_cache.clear()
        df = data[w]
        rr = rows[w]
        # H5
        for grp in ("reclaim", "noreclaim"):
            favs, advs, hits, n = [], [], 0, 0
            for r in rr:
                if r["PN"] != 2:
                    continue
                has = r["reclaim_r"] is not None
                if (grp == "reclaim") != has:
                    continue
                ref = r["reclaim_r"] if has else r["ref_noreclaim"]
                g = df_day(df, r)
                if minutes(r["ts"][ref]) >= NOENTRY_MIN or ref >= r["end"]:
                    continue
                ex = excursion(g, ref, r["end"], r["fade_side"])
                if ex is None:
                    continue
                n += 1
                favs.append(ex[0]); advs.append(ex[1])
                if hit_opp(g, r, ref):
                    hits += 1
            desc.setdefault(w, {})[f"H5_{grp}"] = summ(favs, advs, hits, n)
        # H6
        for PN in (2, 3):
            for grp in ("mss", "nomss"):
                favs, advs, n = [], [], 0
                for r in rr:
                    if r["PN"] != PN:
                        continue
                    has = r["mss_m"] is not None
                    if (grp == "mss") != has:
                        continue
                    ref = r["mss_m"] if has else min(r["sweep_i"] + K_MSS, r["end"])
                    g = df_day(df, r)
                    if minutes(r["ts"][ref]) >= NOENTRY_MIN or ref >= r["end"]:
                        continue
                    ex = excursion(g, ref, r["end"], r["cont_side"])
                    if ex is None:
                        continue
                    n += 1
                    favs.append(ex[0]); advs.append(ex[1])
                d = summ(favs, advs, 0, n)
                d.pop("P_reach_opp", None)
                desc[w][f"H6_PN{PN}_{grp}"] = d
        _day_cache.clear()
    res["descriptive"] = desc

    # ---- tradables ----
    H5_GRID = [(N, buf, tp2) for N in (2, 4) for buf in (5, 10) for tp2 in (True, False)]
    H6_GRID = [(PN, buf, tp2) for PN in (2, 3) for buf in (5, 10) for tp2 in (True, False)]
    trad = {"H5": {}, "H6": {}}
    for (N, buf, tp2) in H5_GRID:
        key = f"fade_N{N}_buf{buf}_{'TP2' if tp2 else 'HTC'}"
        arms = {}
        for w in ("IS", "OOS", "OOS2"):
            sigs = build_h5_signals(data[w], rows[w], N, buf, tp2, fade=True, reclaim_only=True)
            tdf, s = run_arm(data[w], sigs)
            arms[w] = dict(s, median_sl=round(float(tdf["sl_pts"].median()), 1) if len(tdf) else 0)
        trad["H5"][key] = arms
    for (PN, buf, tp2) in H6_GRID:
        key = f"cont_PN{PN}_buf{buf}_{'TP2' if tp2 else 'HTC'}"
        arms = {}
        for w in ("IS", "OOS", "OOS2"):
            sigs = build_h6_signals(data[w], rows[w], PN, buf, tp2, cont=True)
            tdf, s = run_arm(data[w], sigs)
            arms[w] = dict(s, median_sl=round(float(tdf["sl_pts"].median()), 1) if len(tdf) else 0)
        trad["H6"][key] = arms
    res["tradables"] = trad

    # best = max IS net>0 AND OOS net>0 else max IS net
    def pick(fam):
        cands = trad[fam]
        both = [(k, v) for k, v in cands.items() if v["IS"]["net_pts"] > 0 and v["OOS"]["net_pts"] > 0]
        if both:
            return sorted(both, key=lambda kv: kv[1]["IS"]["net_pts"] + kv[1]["OOS"]["net_pts"])[-1][0]
        return sorted(cands.items(), key=lambda kv: kv[1]["IS"]["net_pts"])[-1][0]
    best = {fam: pick(fam) for fam in ("H5", "H6")}
    res["best_config"] = best

    # opposite arms for best configs
    opp = {}
    b = best["H5"]
    N = int(b.split("_")[1][1:]); buf = int(b.split("_")[2][3:])
    tp2 = b.endswith("TP2")
    for w in ("IS", "OOS", "OOS2"):
        sigs = build_h5_signals(data[w], rows[w], N, buf, tp2, fade=False, reclaim_only=True)
        tdf, s = run_arm(data[w], sigs)
        opp.setdefault("H5_cont-with-reclaim", {})[w] = s
        sigs2 = build_h5_signals(data[w], rows[w], N, buf, tp2, fade=True, reclaim_only=False)
        tdf2, s2 = run_arm(data[w], sigs2)
        opp.setdefault("H5_fade-without-reclaim", {})[w] = s2
    b6 = best["H6"]
    PN = int(b6.split("_")[1][2:]); buf6 = int(b6.split("_")[2][3:]); tp26 = b6.endswith("TP2")
    for w in ("IS", "OOS", "OOS2"):
        sigs = build_h6_signals(data[w], rows[w], PN, buf6, tp26, cont=False)
        tdf, s = run_arm(data[w], sigs)
        opp.setdefault("H6_fade-after-MSS", {})[w] = s
    res["opposite_arms"] = opp

    # placebo + cost sweep + null for best
    diag = {}
    for fam, grid, builder in (
            ("H5", [(N, buf, tp2)], lambda w: build_h5_signals(data[w], rows[w], N, buf, tp2, True, True)),
            ("H6", [(PN, buf6, tp26)], lambda w: build_h6_signals(data[w], rows[w], PN, buf6, tp26, True))):
        key = best[fam]
        d = {}
        for w in ("IS", "OOS", "OOS2"):
            sigs = builder(w)
            tdf, s = run_arm(data[w], sigs)
            side_frac = float((tdf["side"] > 0).mean()) if len(tdf) else 0.5
            med_sl = float(tdf["sl_pts"].median()) if len(tdf) else 30.0
            pl = placebo_arm(data[w], len(tdf), side_frac, med_sl, 2 * med_sl)
            cs = {}
            for mult in (0.0, 0.5, 1.0, 2.0):
                tdf2, _ = run_arm(data[w], sigs, cost_mult=mult)
                cs[str(mult)] = round(float(tdf2["net_pts"].sum()), 1) if len(tdf2) else 0.0
            sdR = float(tdf["R"].std(ddof=1)) if len(tdf) > 1 and tdf["R"].std(ddof=1) > 0 else 1.5
            Neff = 8
            d[w] = {"stats": s, "median_sl": round(med_sl, 1),
                    "placebo": pl, "cost_sweep_net": cs,
                    "null_best_avgR": null_best(Neff, len(tdf), sdR),
                    "sdR": round(sdR, 3)}
        diag[fam] = {"label": key, **d}
    res["best_detail"] = diag

    # ---- H9 volume divergence (VOLWINDOW only) ----
    dfv = data["VOLWINDOW"]
    h9 = h9_study(dfv)
    res["H9"] = h9

    n_h5 = sum(1 for _ in H5_GRID)
    n_h6 = sum(1 for _ in H6_GRID)
    res["variants_tried"] = n_h5 + n_h6 + 2 + 4  # +2 H9 tradable, +4 opposite arms
    res["notes"] = ("Stops vary per trade (beyond sweep extreme + buf); primary metric net pts. "
                    "MSS horizon K=12 fixed; reclaim windows N={2,4}; first sweep/day/side only; "
                    "PDH/PDL = prev-day high/low. Opposite arms are post-hoc mirrors of best, counted "
                    "in variants_tried. Placebo uses fixed median-sl stops (approximation). "
                    "OOS2/VOLWINDOW loaded directly (engine exposes IS/OOS only).")

    with open(f"{SANDBOX}/agent_W703_result.json", "w") as f:
        json.dump(res, f, indent=1, default=str)
    print("best:", best)
    print("H5 desc IS:", desc["IS"].get("H5_reclaim"), desc["IS"].get("H5_noreclaim"))
    print("H9:", json.dumps(h9["descriptive"], indent=1)[:1500])

def h9_study(dfv):
    """New session highs on falling vs rising 5m volume -> 30-bar VWAP pullback."""
    out = {"window": [str(dfv.index.min()), str(dfv.index.max())],
           "days": int(dfv.index.normalize().nunique())}
    sess = sessions(dfv)
    fall, rise = [], []  # (pullback_hit, adverse_exc)
    n_newhi = 0
    for k, (d, g) in enumerate(sess):
        if len(g) < 40:
            continue
        vol = g["volume"].values
        hh = g["high"].values; ll = g["low"].values; cc = g["close"].values
        tp = (hh + ll + cc) / 3.0
        cum_vol = np.cumsum(vol)
        cum_pv = np.cumsum(tp * vol)
        with np.errstate(divide="ignore", invalid="ignore"):
            vwap = np.where(cum_vol > 0, cum_pv / cum_vol, tp)
        run_high = -np.inf
        for i in range(6, len(g) - 30):
            if minutes(g.index[i]) >= NOENTRY_MIN:
                break
            if hh[i] <= run_high:
                run_high = max(run_high, hh[i])
                continue
            # new session high at i
            run_high = hh[i]
            n_newhi += 1
            trail = vol[i - 6:i].mean()
            falling = bool(vol[i] < trail) if trail > 0 else False
            base_vwap = vwap[i]
            post = ll[i + 1:i + 31]
            hit = bool((post <= base_vwap).any())
            adv = float(ll[i + 1:i + 31].min() - cc[i])  # negative = pullback depth
            (fall if falling else rise).append((hit, adv))
    def rate(x):
        n = len(x)
        if n == 0:
            return {"n": 0}
        h = sum(1 for a, _ in x if a)
        adv = [b for _, b in x]
        return {"n": n, "P_pullback_30b": round(h / n, 3),
                "med_pullback_depth": round(float(np.median(adv)), 1)}
    desc = {"n_new_highs": n_newhi, "falling": rate(fall), "rising": rate(rise)}
    # power statement
    nf = len(fall); nr = len(rise)
    se = np.sqrt(0.25 / max(nf, 1) + 0.25 / max(nr, 1))
    desc["power_note"] = (f"VOLWINDOW only (real volume): {out['days']} days, {n_newhi} new-high events "
                          f"(falling n={nf}, rising n={nr}). Min detectable rate diff ~{1.96 * se:.3f} at 95%.")
    # optional tradable fade: short new-high close on falling vol, stop high+5, target VWAP / time-10
    sigs_vwap, sigs_t10 = [], []
    for k, (d, g) in enumerate(sess):
        if len(g) < 40:
            continue
        vol = g["volume"].values
        hh = g["high"].values; ll = g["low"].values; cc = g["close"].values
        tp = (hh + ll + cc) / 3.0
        cum_vol = np.cumsum(vol); cum_pv = np.cumsum(tp * vol)
        with np.errstate(divide="ignore", invalid="ignore"):
            vwap = np.where(cum_vol > 0, cum_pv / cum_vol, tp)
        run_high = -np.inf
        for i in range(6, len(g) - 10):
            if minutes(g.index[i]) >= NOENTRY_MIN:
                break
            if hh[i] <= run_high:
                run_high = max(run_high, hh[i])
                continue
            run_high = hh[i]
            trail = vol[i - 6:i].mean()
            if not (trail > 0 and vol[i] < trail):
                continue
            t = g.index[i]
            entry = float(cc[i])
            sl = float(hh[i]) + 5.0 - entry
            if sl <= 0:
                continue
            tgt = entry - (entry - float(vwap[i]))  # == vwap; only if below entry
            if tgt < entry:
                sigs_vwap.append((t, -1, float(sl), float(entry - tgt), None))
            sigs_t10.append((t, -1, float(sl), None, 10))
    tdf1, sk1 = mirror_sim(dfv, sigs_vwap)
    tdf2, sk2 = mirror_sim(dfv, sigs_t10)
    out["descriptive"] = desc
    out["tradable_fade_falling"] = {
        "tgtVWAP": stats_net(tdf1, sk1),
        "time10": stats_net(tdf2, sk2)}
    return out

if __name__ == "__main__":
    main()
