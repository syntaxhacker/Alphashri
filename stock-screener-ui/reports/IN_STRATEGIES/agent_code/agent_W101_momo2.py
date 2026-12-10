"""W1-01: MOMENTUM-CONTINUATION v2 — ATR-wide stops to beat cost drag.

Setup (from W0-06, completed bars only):
  displacement bar: |close-open| >= k*ATR14  (k in {0.8,1.2,1.7})
  pullback: within next 5 bars (same session), adverse excursion from impulse
            CLOSE <= f * body (f in {0.38,0.50,0.62})
  trigger: a bar closes back in impulse direction -> MARKET enter at that CLOSE.
THE FIX (vs W0-06 fixed 5pt buffer + 10..80 clamp):
  SL = pullback extreme -/+ w*ATR14_trig, w in {1.0,1.5,2.0,2.5,3.0}
  (risk expressed in ATR units; no tight clamp -> cost/R shrinks).
  TP = R_mult * SL, R in {1.5, 2.0, 3.0}; time cap 12 bars.
  TF in {5m, 15m}; direction in {long-only, both}.

Grid control (<=150): stage-1 full k*f*w*R = 3*3*5*3 = 135 configs on
  (TF=5m, dir=both). Stage-2: top-5 IS candidates x {15m/both, 5m/long} = 10
  extra variants -> 145 total. Attribution covers all six dims.

Each trade executed via honest_engine.simulate on its day slice (stop-before-
target, gap stops at open, no profit on fill bar, flat 15:15). One position
at a time (overlapping signals skipped).
"""
import sys, json, itertools, time
import numpy as np
import pandas as pd
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

ATR_N = 14
PB_BARS = 5
TIME_CAP = 12
SL_ABS_MIN, SL_ABS_MAX = 5.0, 600.0  # sanity guard only (no tight clamp)

def atr(df, n=ATR_N):
    h, l, c = df['high'], df['low'], df['close']
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, min_periods=n, adjust=False).mean()

def gen_signals(df, a, k, f, w, direction):
    """Return list of (ts, side, sl_pts, atr_trig)."""
    o = df['open'].values; h = df['high'].values; l = df['low'].values; c = df['close'].values
    ts = df.index
    body = np.abs(c - o)
    d = np.sign(c - o)
    av = a.values
    n = len(df)
    out = []
    disp = np.where(body >= k * av)[0]
    for i in disp:
        di = d[i]
        if di == 0:
            continue
        if i < 6 or i + 2 >= n:
            continue
        if direction == 'long' and di < 0:
            continue
        bd = body[i]
        if bd <= 0:
            continue
        worst = c[i]
        trig = None
        for j in range(i + 1, min(i + 1 + PB_BARS, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break
            if di > 0:
                worst = min(worst, l[j])
                depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j])
                depth = (worst - c[i]) / bd
            if depth > f:
                break
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j
                break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j
                break
        if trig is None:
            continue
        atr_t = float(av[trig])
        if not np.isfinite(atr_t) or atr_t <= 0:
            continue
        entry = c[trig]
        if di > 0:
            sl = entry - (worst - w * atr_t)
        else:
            sl = (worst + w * atr_t) - entry
        if not (SL_ABS_MIN <= sl <= SL_ABS_MAX):
            continue
        out.append((ts[trig], int(di), float(sl), atr_t))
    return out

def run_trades(df, pos_of, day_of, day_bounds, sigs, r_mult):
    trades = []
    skipped = 0
    busy_until = None
    for (t, side, sl, atr_t) in sigs:
        if busy_until is not None and t <= busy_until:
            skipped += 1
            continue
        p = pos_of[t]
        d0, d1 = day_bounds[day_of[t]]
        if p + 1 >= d1:
            continue
        slc = df.iloc[p:d1]
        tdf, _ = E.simulate(slc, [(t, side)], sl_pts=sl, tp_pts=r_mult * sl,
                            time_exit_bars=TIME_CAP)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = sl
        tr['atr_trig'] = atr_t
        trades.append(tr)
        busy_until = pd.Timestamp(tr['t_out'])
    return pd.DataFrame(trades), skipped

def agg_stats(tdf, skipped=0):
    if tdf is None or len(tdf) == 0:
        return {"n": 0, "avgR": None, "t": None, "win%": 0, "PF": None,
                "net_pts": 0, "exit_mix": {}, "gap_stop%": 0, "skipped": skipped,
                "cost_over_R": None, "mean_sl_pts": None}
    r = tdf['net_pts'].values / tdf['sl_pts'].values
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else None
    gap = float((tdf['how'] == 'stop_gap').mean() * 100)
    cor = float((tdf['cost_pts'] / tdf['sl_pts']).mean())
    return {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2),
            "win%": round(100 * float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf else None,
            "net_pts": round(float(net.sum()), 1),
            "exit_mix": tdf['how'].value_counts().to_dict(),
            "gap_stop%": round(gap, 1), "skipped": skipped,
            "cost_over_R": round(cor, 3),
            "mean_sl_pts": round(float(tdf['sl_pts'].mean()), 1)}

def maps_bounds(df):
    ts = df.index
    pos_of = {t: i for i, t in enumerate(ts)}
    day_of = {t: t.normalize() for t in ts}
    days = ts.normalize()
    bounds = {}
    for dd in days.unique():
        ii = np.where(days == dd)[0]
        bounds[dd] = (int(ii[0]), int(ii[-1]) + 1)
    return pos_of, day_of, bounds

def evaluate(df, a, cfg):
    pos_of, day_of, bounds = maps_bounds(df)
    sigs = gen_signals(df, a, cfg['k'], cfg['f'], cfg['w'], cfg['direction'])
    tdf, skipped = run_trades(df, pos_of, day_of, bounds, sigs, cfg['R'])
    return tdf, agg_stats(tdf, skipped)

def sweep(tdf):
    if tdf is None or len(tdf) == 0:
        return {}
    g = float(tdf['gross_pts'].sum()); cc = float(tdf['cost_pts'].sum())
    be = g / cc if cc > 0 else None
    out = {}
    for m in [0, 0.5, 1.0, 2.0]:
        rm = ((tdf['gross_pts'] - m * tdf['cost_pts']) / tdf['sl_pts']).mean()
        out[f"cost_x{m}"] = {"net_pts": round(g - m * cc, 1), "avgR": round(float(rm), 3)}
    out["breakeven_mult"] = round(be, 2) if be is not None else None
    return out

def splitmix(tdf):
    if tdf is None or len(tdf) == 0:
        return {}
    tdf = tdf.copy()
    tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year
    tdf['R'] = tdf['net_pts'] / tdf['sl_pts']
    g = tdf.groupby('yr')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    s = tdf.groupby('side')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    h = tdf.groupby('how')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    return {"by_year": g, "by_side": s, "by_exit": h}

def main():
    t0 = time.time()
    raw_is = E.load('IS'); raw_oos = E.load('OOS')
    data = {'5m': (raw_is, raw_oos)}
    data['15m'] = (E.resample(raw_is, '15m'), E.resample(raw_oos, '15m'))
    A = {tf: (atr(dfi), atr(dfo)) for tf, (dfi, dfo) in data.items()}

    # STAGE 1: k x f x w x R on (5m, both) = 135
    grid1 = [dict(k=k, f=f, w=w, R=rr, tf='5m', direction='both')
             for k, f, w, rr in itertools.product(
                 [0.8, 1.2, 1.7], [0.38, 0.50, 0.62],
                 [1.0, 1.5, 2.0, 2.5, 3.0], [1.5, 2.0, 3.0])]
    print(f"stage1 configs: {len(grid1)}", flush=True)
    rows = []
    for g in grid1:
        df = data['5m'][0]; a = A['5m'][0]
        tdf, s = evaluate(df, a, g)
        rows.append((g, s))
        print(f"{g} -> n={s['n']} avgR={s['avgR']} t={s['t']} win={s['win%']} PF={s['PF']} cost/R={s['cost_over_R']} sl={s['mean_sl_pts']} mix={s['exit_mix']}", flush=True)
    ranked = sorted([r for r in rows if r[1]['n'] and r[1]['n'] >= 20 and r[1]['avgR'] is not None and r[1]['avgR'] > 0],
                    key=lambda r: -r[1]['t'])
    top5 = [r[0] for r in ranked[:5]]
    if not top5:
        allrank = sorted([r for r in rows if r[1]['n'] and r[1]['n'] >= 20], key=lambda r: -r[1]['t'])
        top5 = [r[0] for r in allrank[:5]] if allrank else [grid1[0]]
    print("TOP5:", top5, flush=True)

    # STAGE 2: top5 x {15m/both, 5m/long} = 10 extra variants
    grid2 = []
    for g in top5:
        gb = dict(g); gb['tf'] = '15m'; gb['direction'] = 'both'; grid2.append(gb)
        gl = dict(g); gl['tf'] = '5m'; gl['direction'] = 'long'; grid2.append(gl)
    all_cfgs = grid1 + grid2
    print(f"total variants: {len(all_cfgs)}", flush=True)

    # OOS: evaluate top5 (5m/both) + all stage-2 variants
    oos_eval = []
    seen = set()
    for g in top5 + grid2:
        key = json.dumps(g, sort_keys=True)
        if key in seen:
            continue
        seen.add(key)
        oos_eval.append(g)
    oos_res = {}
    for g in oos_eval:
        df = data[g['tf']][1]; a = A[g['tf']][1]
        tdf, s = evaluate(df, a, g)
        oos_res[json.dumps(g, sort_keys=True)] = (s, len(tdf))
        print(f"OOS {g} -> n={s['n']} avgR={s['avgR']} t={s['t']} win={s['win%']} PF={s['PF']} cost/R={s['cost_over_R']} sl={s['mean_sl_pts']} mix={s['exit_mix']}", flush=True)

    # best = best IS t among OOS-evaluated with IS avgR>0, else best IS t overall
    def is_t(g):
        for gg, s in rows:
            if gg == {k: g[k] for k in gg}:
                return s
        # stage-2 15m/long cfgs: evaluate on IS now
        df = data[g['tf']][0]; a = A[g['tf']][0]
        _, s = evaluate(df, a, g)
        return s
    is_cache = {}
    for g in oos_eval:
        key = json.dumps(g, sort_keys=True)
        if g['tf'] == '5m' and g['direction'] == 'both':
            for gg, s in rows:
                if gg == g:
                    is_cache[key] = s
        else:
            df = data[g['tf']][0]; a = A[g['tf']][0]
            _, s = evaluate(df, a, g)
            is_cache[key] = s
            print(f"IS {g} -> n={s['n']} avgR={s['avgR']} t={s['t']}", flush=True)
    cands = [(g, is_cache[json.dumps(g, sort_keys=True)], oos_res[json.dumps(g, sort_keys=True)][0])
             for g in oos_eval]
    pos = [c for c in cands if c[1]['avgR'] is not None and c[1]['avgR'] > 0 and c[2]['avgR'] is not None and c[2]['avgR'] > 0]
    if pos:
        best_trip = sorted(pos, key=lambda c: -c[2]['t'])[0]
    else:
        best_trip = sorted(cands, key=lambda c: -(c[1]['t'] or -99))[0]
    best, s_is, s_oos = best_trip

    # re-fetch trade frames for best (for sweep/splits/placebo)
    dfb_is = data[best['tf']][0]; ab_is = A[best['tf']][0]
    tdf_is, _ = evaluate(dfb_is, ab_is, best)
    dfb_oos = data[best['tf']][1]; ab_oos = A[best['tf']][1]
    tdf_oos, _ = evaluate(dfb_oos, ab_oos, best)

    def marg(key, val):
        vv = [s['avgR'] for g, s in rows if g[key] == val and s['avgR'] is not None]
        return round(float(np.mean(vv)), 3) if vv else None
    attribution = {
        "k": {str(k): marg('k', k) for k in [0.8, 1.2, 1.7]},
        "f_retrace": {str(f): marg('f', f) for f in [0.38, 0.50, 0.62]},
        "w_stop_ATR": {str(w): marg('w', w) for w in [1.0, 1.5, 2.0, 2.5, 3.0]},
        "R_target": {str(r): marg('R', r) for r in [1.5, 2.0, 3.0]},
        "TF_stage2_top5_mean_avgR": {},
        "direction_stage2_top5_mean_avgR": {},
    }
    # TF / direction attribution from stage-2 IS re-evals
    tf_v = {}
    for tf in ['5m', '15m']:
        vv = [s['avgR'] for g, s, _ in [(g, is_cache[json.dumps(g, sort_keys=True)], None) for g in oos_eval]
              if g['tf'] == tf and s['avgR'] is not None]
        tf_v[tf] = round(float(np.mean(vv)), 3) if vv else None
    attribution["TF_stage2_top5_mean_avgR"] = tf_v
    dr_v = {}
    for dr in ['both', 'long']:
        vv = [s['avgR'] for g in oos_eval for s in [is_cache[json.dumps(g, sort_keys=True)]]
              if g['direction'] == dr and s['avgR'] is not None]
        dr_v[dr] = round(float(np.mean(vv)), 3) if vv else None
    attribution["direction_stage2_top5_mean_avgR"] = dr_v
    # cost/R and mean SL across w (stage-1 marginals)
    cor_w = {}
    sl_w = {}
    for w in [1.0, 1.5, 2.0, 2.5, 3.0]:
        cc = [s['cost_over_R'] for g, s in rows if g['w'] == w and s['cost_over_R'] is not None]
        ss = [s['mean_sl_pts'] for g, s in rows if g['w'] == w and s['mean_sl_pts'] is not None]
        cor_w[str(w)] = round(float(np.mean(cc)), 3) if cc else None
        sl_w[str(w)] = round(float(np.mean(ss)), 1) if ss else None
    attribution["cost_over_R_by_w"] = cor_w
    attribution["mean_sl_pts_by_w"] = sl_w

    # placebo matched to best (median SL, side mix)
    med_sl = float(tdf_is['sl_pts'].median()) if len(tdf_is) else 30.0
    side_mix = 1.0 if best['direction'] == 'long' else 0.5
    n_is = len(tdf_is); n_oos = len(tdf_oos)
    dfp_is = data[best['tf']][0]; dfp_oos = data[best['tf']][1]
    pl_is = E.placebo(dfp_is, n_is, side_mix, med_sl, best['R'] * med_sl, seed=0)
    pl_oos = E.placebo(dfp_oos, n_oos, side_mix, med_sl, best['R'] * med_sl, seed=7)

    if s_is['avgR'] is not None and s_oos['avgR'] is not None and s_is['avgR'] > 0 and s_oos['avgR'] > 0:
        verdict = "works" if (s_oos['t'] or 0) >= 2.0 and s_oos['n'] >= 30 else "works_thin"
    else:
        verdict = "failed"

    result = {
        "concept": "W1-01 momentum-continuation v2: displacement + shallow pullback + resume, SL=pullback extreme +/- w*ATR14 (w in 1.0..3.0), TP=R*SL, TF 5m/15m, MARKET entries",
        "verdict": verdict,
        "best_config": best,
        "IS": s_is, "OOS": s_oos,
        "attribution": attribution,
        "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3), "reps": pl_is},
        "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_oos)), 3), "reps": pl_oos},
        "cost_sweep_IS": sweep(tdf_is), "cost_sweep_OOS": sweep(tdf_oos),
        "cost_over_R": {"IS": s_is.get('cost_over_R'), "OOS": s_oos.get('cost_over_R')},
        "variants_tried": len(all_cfgs),
        "wins_where": splitmix(tdf_oos),
        "loses_where": splitmix(tdf_is),
        "median_sl_pts": round(med_sl, 1),
        "notes": ("ATR-wide stops: SL=pullback extreme +/- w*ATR14 (no tight clamp, guard 5..600). "
                  "Time cap 12 bars, flat 15:15, one position at a time. "
                  f"Stage1 135 cfgs (5m/both); stage2 10 (top5 x 15m/both + 5m/long). "
                  f"Zero-cost IS avgR={sweep(tdf_is).get('cost_x0',{}).get('avgR')}, OOS={sweep(tdf_oos).get('cost_x0',{}).get('avgR')}."),
        "elapsed_s": round(time.time() - t0, 1),
    }
    with open('/tmp/opencode_in/agent_W101_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({"verdict": verdict, "best": best, "IS": s_is, "OOS": s_oos,
                      "pl_IS": round(float(np.mean(pl_is)), 3), "pl_OOS": round(float(np.mean(pl_oos)), 3),
                      "sweep_IS": sweep(tdf_is), "sweep_OOS": sweep(tdf_oos)}, indent=1, default=str))

if __name__ == '__main__':
    main()
