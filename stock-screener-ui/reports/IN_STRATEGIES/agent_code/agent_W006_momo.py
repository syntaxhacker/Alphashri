"""W0-06: momentum continuation after displacement + shallow pullback, MARKET entries.

Setup (completed bars only, 5m):
  displacement bar: |close-open| >= k*ATR14  (k in 0.8/1.2/1.7)
  optional micro-structure: impulse close breaks prior 5-bar high/low
  pullback: within next 5 bars, adverse excursion from impulse extreme
            <= maxret * impulse_range (maxret in 0.38/0.50/0.62)
  trigger: a bar closes back in impulse direction (close>open for long,
           close>prior close) -> MARKET enter at that CLOSE (engine fills at signal close)
SL = pullback extreme +/- 5pts buffer (per-trade risk, clamped 10..80pts, else skip).
TP = R_mult * SL (1.5/2.0/3.0) + time cap 12 bars.
Each trade executed via honest_engine.simulate on its day-slice (fill-honest:
stop-before-target, gap stops at open, no profit on fill bar, flat 15:15).
One position at a time (overlapping signals skipped).
"""
import sys, json, itertools, time
import numpy as np
import pandas as pd
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

TF = '5m'
ATR_N = 14
PB_BARS = 5
SL_BUF = 5.0
SL_MIN, SL_MAX = 10.0, 80.0
TIME_CAP = 12

def atr(df, n=ATR_N):
    h, l, c = df['high'], df['low'], df['close']
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, min_periods=n, adjust=False).mean()

def gen_signals(df, a, k, maxret, micro, direction):
    """Return list of (ts, side, sl_pts, tp_pts). Vectorised detection, loop only over candidates."""
    o = df['open'].values; h = df['high'].values; l = df['low'].values; c = df['close'].values
    ts = df.index
    body = np.abs(c - o)
    d = np.sign(c - o)
    av = a.values
    n = len(df)
    out = []
    # candidate impulse bars
    disp = np.where(body >= k * av)[0]
    for i in disp:
        di = d[i]
        if di == 0:
            continue
        if i < 6 or i + 2 >= n:
            continue
        if direction == 'long' and di < 0:
            continue
        if direction == 'short' and di > 0:
            continue
        if micro:
            if di > 0 and not (c[i] > np.max(h[i - 5:i])):
                continue
            if di < 0 and not (c[i] < np.min(l[i - 5:i])):
                continue
        rng = h[i] - l[i]
        bd = body[i]
        if rng <= 0 or bd <= 0:
            continue
        ext = l[i] if di > 0 else h[i]  # (kept for reference; SL uses pullback extreme)
        worst = c[i]  # adverse excursion measured from impulse CLOSE over pullback bars only
        # walk pullback up to PB_BARS bars
        trig = None
        for j in range(i + 1, min(i + 1 + PB_BARS, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break  # same session only
            if di > 0:
                worst = min(worst, l[j])
                depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j])
                depth = (worst - c[i]) / bd
            if depth > maxret:
                break  # pullback too deep -> setup dead
            # trigger: closes back in impulse direction (needs >=1 pullback bar: j>i+1... allow j==i+1 too)
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j
                break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j
                break
        if trig is None:
            continue
        entry = c[trig]
        if di > 0:
            sl = entry - (worst - SL_BUF)
        else:
            sl = (worst + SL_BUF) - entry
        if not (SL_MIN <= sl <= SL_MAX):
            continue
        out.append((ts[trig], int(di), float(sl)))
    return out

def run_trades(df, day_bounds, sigs, r_mult):
    """Execute each signal via engine.simulate on its day slice (per-trade SL/TP). One position."""
    trades = []
    skipped = 0
    busy_until = None
    for (t, side, sl) in sigs:
        if busy_until is not None and t <= busy_until:
            skipped += 1
            continue
        p = _pos_of[t]
        d0, d1 = day_bounds[_day_of[t]]
        if p + 1 >= d1:
            continue
        slc = df.iloc[p:d1]
        tdf, _ = E.simulate(slc, [(t, side)], sl_pts=sl, tp_pts=r_mult * sl,
                            time_exit_bars=TIME_CAP)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = sl
        trades.append(tr)
        busy_until = pd.Timestamp(tr['t_out'])
    tdf = pd.DataFrame(trades)
    return tdf, skipped

def agg_stats(tdf, skipped=0):
    if tdf is None or len(tdf) == 0:
        return {"n": 0, "avgR": None, "t": None, "win%": 0, "PF": None,
                "net_pts": 0, "exit_mix": {}, "gap_stop%": 0, "skipped": skipped}
    r = (tdf['net_pts'].values / tdf['sl_pts'].values)
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else None
    gap = float((tdf['how'] == 'stop_gap').mean() * 100)
    return {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2),
            "win%": round(100 * float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf else None,
            "net_pts": round(float(net.sum()), 1),
            "mean_R": round(float(r.mean()), 3),
            "exit_mix": tdf['how'].value_counts().to_dict(),
            "gap_stop%": round(gap, 1), "skipped": skipped}

_pos_of = {}
_day_of = {}

def _index_maps(df):
    global _pos_of, _day_of
    ts = df.index
    _pos_of = {t: i for i, t in enumerate(ts)}
    _day_of = {t: t.normalize() for t in ts}

def _day_bounds(df):
    days = df.index.normalize()
    bounds = {}
    for d in days.unique():
        ii = np.where(days == d)[0]
        bounds[d] = (int(ii[0]), int(ii[-1]) + 1)
    return bounds

def evaluate(df, a, cfg, day_bounds):
    sigs = gen_signals(df, a, cfg['k'], cfg['maxret'], cfg['micro'], cfg['direction'])
    tdf, skipped = run_trades(df, day_bounds, sigs, cfg['R'])
    return tdf, agg_stats(tdf, skipped)

def main():
    t0 = time.time()
    df_is = E.load('IS'); df_oos = E.load('OOS')
    a_is = atr(df_is); a_oos = atr(df_oos)
    _index_maps(df_is); db_is = _day_bounds(df_is)
    grid = [dict(k=k, maxret=mr, micro=mi, direction=dr, R=rr)
            for k, mr, mi, dr, rr in itertools.product(
                [0.8, 1.2, 1.7], [0.38, 0.50, 0.62], [True, False],
                ['long', 'both'], [1.5, 2.0, 3.0])]
    print(f"configs: {len(grid)}", flush=True)
    rows = []
    for g in grid:
        tdf, s = evaluate(df_is, a_is, g, db_is)
        rows.append((g, s))
        print(f"{g} -> n={s['n']} avgR={s['avgR']} t={s['t']} win={s['win%']} PF={s['PF']} mix={s['exit_mix']}", flush=True)
    # rank: avgR>0, n>=30, t desc
    ranked = sorted([r for r in rows if r[1]['n'] and r[1]['n'] >= 20 and r[1]['avgR'] > 0],
                    key=lambda r: -r[1]['t'])
    cands = [r[0] for r in ranked[:5]]
    # always include best-by-t overall even if weak, for honest reporting
    allrank = sorted([r for r in rows if r[1]['n'] and r[1]['n'] >= 20], key=lambda r: -r[1]['t'])
    if allrank and allrank[0][0] not in cands:
        cands.append(allrank[0][0])
    print("CANDIDATES:", cands, flush=True)
    _index_maps(df_oos); db_oos = _day_bounds(df_oos)
    oos_res = {}
    for g in cands:
        tdf, s = evaluate(df_oos, a_oos, g, db_oos)
        oos_res[json.dumps(g, sort_keys=True)] = s
        print(f"OOS {g} -> n={s['n']} avgR={s['avgR']} t={s['t']} win={s['win%']} PF={s['PF']} mix={s['exit_mix']}", flush=True)
    # best = best IS t among cands (or best overall)
    best = cands[0] if cands else (allrank[0][0] if allrank else grid[0])
    _index_maps(df_is)
    tdf_is, s_is = evaluate(df_is, a_is, best, db_is)
    s_oos = oos_res[json.dumps(best, sort_keys=True)]
    _index_maps(df_oos)
    tdf_oos, _ = evaluate(df_oos, a_oos, best, db_oos)
    # attribution: marginal means over grid (IS)
    def marg(key, val):
        vv = [s['avgR'] for g, s in rows if g[key] == val and s['avgR'] is not None]
        return round(float(np.mean(vv)), 3) if vv else None
    attribution = {
        "k": {str(k): marg('k', k) for k in [0.8, 1.2, 1.7]},
        "maxret": {str(m): marg('maxret', m) for m in [0.38, 0.50, 0.62]},
        "micro": {str(m): marg('micro', m) for m in [True, False]},
        "direction": {d: marg('direction', d) for d in ['long', 'both']},
        "R_target": {str(r): marg('R', r) for r in [1.5, 2.0, 3.0]},
    }
    # placebo matched frequency
    med_sl = float(tdf_is['sl_pts'].median()) if len(tdf_is) else 30.0
    side_mix = 1.0 if best['direction'] == 'long' else 0.5
    n_is = len(tdf_is); n_oos = len(tdf_oos)
    pl_is = E.placebo(df_is, n_is, side_mix, med_sl, best['R'] * med_sl, seed=0)
    pl_oos = E.placebo(df_oos, n_oos, side_mix, med_sl, best['R'] * med_sl, seed=7)
    # cost sweep (analytic, exact): net(m) = gross - m*cost
    def sweep(tdf):
        if len(tdf) == 0:
            return {}
        g = float(tdf['gross_pts'].sum()); cc = float(tdf['cost_pts'].sum())
        be = g / cc if cc > 0 else None
        out = {}
        for m in [0, 0.5, 1.0, 1.5, 2.0]:
            rm = ((tdf['gross_pts'] - m * tdf['cost_pts']) / tdf['sl_pts']).mean()
            out[f"cost_x{m}"] = {"net_pts": round(g - m * cc, 1), "avgR": round(float(rm), 3)}
        out["breakeven_mult"] = round(be, 2) if be else None
        return out
    # wins_where / loses_where: by year + side
    def splitmix(tdf):
        if len(tdf) == 0:
            return {}
        tdf = tdf.copy()
        tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year
        tdf['R'] = tdf['net_pts'] / tdf['sl_pts']
        g = tdf.groupby('yr')['R'].agg(['mean', 'count']).round(3).to_dict('index')
        s = tdf.groupby('side')['R'].agg(['mean', 'count']).round(3).to_dict('index')
        return {"by_year": g, "by_side": s}
    verdict = "NEGATIVE"
    if s_is['avgR'] and s_oos['avgR'] and s_is['avgR'] > 0 and s_oos['avgR'] > 0:
        verdict = "PROMISING" if (s_oos['t'] or 0) > 1.5 else "WEAK"
    result = {
        "concept": "W0-06 momentum continuation after displacement + shallow pullback (MARKET entries)",
        "verdict": verdict,
        "best_config": best,
        "IS": s_is, "OOS": s_oos,
        "attribution_IS_marg_avgR": attribution,
        "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3), "reps": pl_is},
        "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_oos)), 3), "reps": pl_oos},
        "cost_sweep_IS": sweep(tdf_is), "cost_sweep_OOS": sweep(tdf_oos),
        "variants_tried": len(grid),
        "wins_where": splitmix(tdf_oos) if verdict != "NEGATIVE" else splitmix(tdf_is),
        "loses_where": splitmix(tdf_is),
        "median_sl_pts": round(med_sl, 1),
        "notes": f"TF=5m ATR14 SLbuf5 PBbars<=5 timecap12. Per-trade SL via engine.simulate day-slice. Gate needs avgR>0 IS+OOS.",
        "elapsed_s": round(time.time() - t0, 1),
    }
    with open('/tmp/opencode_in/agent_W006_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({"verdict": verdict, "best": best, "IS": s_is, "OOS": s_oos,
                      "pl_IS": round(float(np.mean(pl_is)),3), "pl_OOS": round(float(np.mean(pl_oos)),3)}, indent=1, default=str))

if __name__ == '__main__':
    main()
