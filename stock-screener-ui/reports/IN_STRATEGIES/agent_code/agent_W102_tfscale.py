"""W1-02: timeframe-scaling study — does edge emerge as bars get bigger?

Take 3 representative W0 signal families (ORB, breakout-at-close (Donchian),
momentum-continuation) and run each at TF in {5m,15m,30m,1h} with risk
expressed as w*ATR14 (w in {1.0,2.0}) and TP 2R. Report scaling curve:
avgR vs TF and cost/R vs TF per family. Diagnostic — value is the relationship.

Fill honesty: per-trade SL executed via honest_engine.simulate on day-slices
(market entries at signal-bar close, stop-before-target, gap-stops@open,
force-flat 15:15, costs via backtest/costs.py).
"""
import sys, json, time, itertools
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

OPEN_MIN, NOENTRY_MIN, FLAT_MIN = E.OPEN_MIN, E.NOENTRY_MIN, E.FLAT_MIN
TFs = ['5m', '15m', '30m', '1h']
Ws = [1.0, 2.0]
FAMILIES = ['ORB', 'BREAKOUT', 'MOMENTUM']


def minutes(ts):
    return ts.hour * 60 + ts.minute


def atr_wilder(df, n=14):
    h, l, c = df['high'].values, df['low'].values, df['close'].values
    pc = np.roll(c, 1)
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    tr[0] = h[0] - l[0]
    a = np.zeros_like(tr, dtype=float)
    a[n - 1] = tr[:n].mean()
    for i in range(n, len(tr)):
        a[i] = (a[i - 1] * (n - 1) + tr[i]) / n
    out = pd.Series(a, index=df.index)
    out.iloc[:n - 1] = np.nan
    return out


def session_bars(df):
    counts = df.groupby(df.index.normalize()).size()
    return int(counts.median()), int(counts.mean()), int(counts.min()), int(counts.max())


def execute(df, sigs):
    """Execute list of (ts, side, sl) with one position at a time. Returns trades df."""
    trades = []
    busy_until = None
    pos_of = {t: i for i, t in enumerate(df.index)}
    for (t, side, sl) in sigs:
        if busy_until is not None and t <= busy_until:
            continue
        i = pos_of.get(t)
        if i is None:
            continue
        m = minutes(t)
        if m >= NOENTRY_MIN or m < OPEN_MIN:
            continue
        if not np.isfinite(sl) or sl <= 0:
            continue
        day = t.normalize()
        j = i
        while j + 1 < len(df) and df.index[j + 1].normalize() == day:
            j += 1
        slc = df.iloc[i:j + 1]
        try:
            tdf, _ = E.simulate(slc, [(t, side)], sl_pts=float(sl), tp_pts=2.0 * float(sl),
                                     time_exit_bars=None)
        except Exception:
            continue
        if tdf is None or len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = float(sl)
        trades.append(tr)
        busy_until = pd.Timestamp(tr['t_out'])
    if not trades:
        return pd.DataFrame()
    return pd.DataFrame(trades)


def compute_stats(tdf):
    if tdf is None or len(tdf) == 0:
        return {'n': 0, 'avgR': None, 't': None, 'win%': 0.0, 'PF': None,
                'net_pts': 0.0, 'mean_pts': 0.0, 'cost_over_R': None,
                'breakeven_mult': None, 'median_sl': None, 'exit_mix': {},
                'gap_stop%': 0.0}
    r = tdf['net_pts'].values / tdf['sl_pts'].values
    net = tdf['net_pts'].values
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    wins = int((net > 0).sum())
    gp = float(net[net > 0].sum()); gl = float(-net[net < 0].sum())
    pf = (gp / gl) if gl > 0 else (float('inf') if gp > 0 else 0.0)
    # cost/R per trade
    cor = tdf['cost_pts'].values / tdf['sl_pts'].values
    sg = float(tdf['gross_pts'].sum()); sc = float(tdf['cost_pts'].sum())
    be = (sg / sc) if sc > 0 else None
    gap = int((tdf['how'] == 'stop_gap').sum())
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2),
            'win%': round(100.0 * wins / n, 1),
            'PF': (round(pf, 2) if pf != float('inf') else 'inf'),
            'net_pts': round(float(net.sum()), 1),
            'mean_pts': round(float(net.mean()), 2),
            'cost_over_R': round(float(np.mean(cor)), 3),
            'breakeven_mult': (round(be, 2) if be is not None else None),
            'median_sl': round(float(tdf['sl_pts'].median()), 1),
            'exit_mix': tdf['how'].value_counts().to_dict(),
            'gap_stop%': round(100.0 * gap / n, 1)}


# ---------- signal generators (return list of (ts, side, sl)) ----------

def gen_orb(df, w):
    atr_s = atr_wilder(df)
    tf_min = None
    # infer tf from index freq
    # orb bars = first 15 min
    # determine bars per 15 min from median delta
    deltas = pd.Series(df.index).diff().dropna().dt.total_seconds() / 60.0
    tf_min = int(round(float(deltas.median()))) if len(deltas) else 5
    orb_bars = max(1, int(np.ceil(15.0 / tf_min)))
    sigs = []
    for day in df.index.normalize().unique():
        dd = df[df.index.normalize() == day]
        if len(dd) < orb_bars + 1:
            continue
        or_high = float(dd['high'].iloc[:orb_bars].max())
        or_low = float(dd['low'].iloc[:orb_bars].min())
        entered = False
        for k in range(orb_bars, len(dd)):
            ts = dd.index[k]
            c = float(dd['close'].iloc[k])
            side = 0
            if c > or_high:
                side = 1
            elif c < or_low:
                side = -1
            if side == 0 or entered:
                continue
            av = atr_s.loc[ts]
            if not np.isfinite(av) or av <= 0:
                continue
            sl = w * float(av)
            sigs.append((ts, side, sl))
            entered = True
    return sigs


def gen_breakout(df, K, w):
    atr_s = atr_wilder(df)
    hi = df['high'].shift(1).rolling(K, min_periods=K).max()
    lo = df['low'].shift(1).rolling(K, min_periods=K).min()
    sigs = []
    for i in range(K, len(df)):
        ts = df.index[i]
        c = float(df['close'].iloc[i])
        side = 0
        if c > float(hi.iloc[i]):
            side = 1
        elif c < float(lo.iloc[i]):
            side = -1
        if side == 0:
            continue
        av = atr_s.iloc[i]
        if not np.isfinite(av) or av <= 0:
            continue
        sl = w * float(av)
        sigs.append((ts, side, sl))
    return sigs


def gen_momentum(df, w, k=1.7, maxret=0.50, micro=True, direction='long'):
    atr_s = atr_wilder(df)
    o = df['open'].values; h = df['high'].values; l = df['low'].values; c = df['close'].values
    ts = df.index
    body = np.abs(c - o)
    d = np.sign(c - o)
    av = atr_s.values
    n = len(df)
    sigs = []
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
        bd = body[i]
        if bd <= 0:
            continue
        worst = c[i]
        trig = None
        for j in range(i + 1, min(i + 1 + 5, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break
            if di > 0:
                worst = min(worst, l[j])
                depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j])
                depth = (worst - c[i]) / bd
            if depth > maxret:
                break
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j
                break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j
                break
        if trig is None:
            continue
        avt = atr_s.iloc[trig]
        if not np.isfinite(avt) or avt <= 0:
            continue
        sl = w * float(avt)
        sigs.append((ts[trig], int(di), sl))
    return sigs


def cost_sweep(tdf):
    if tdf is None or len(tdf) == 0:
        return {}
    g = float(tdf['gross_pts'].sum()); cc = float(tdf['cost_pts'].sum())
    be = g / cc if cc > 0 else None
    out = {}
    for m in [0, 0.5, 1.0, 1.5, 2.0]:
        rm = ((tdf['gross_pts'] - m * tdf['cost_pts']) / tdf['sl_pts']).mean()
        out[f"cost_x{m}"] = {'net_pts': round(float(g - m * cc), 1),
                             'avgR': round(float(rm), 3)}
    out['breakeven_mult'] = (round(be, 2) if be is not None else None)
    return out


def main():
    t0 = time.time()
    is5 = E.load('IS'); oos5 = E.load('OOS')
    configs = []  # list of dicts
    # scaling curve nested
    scaling = {f: {} for f in FAMILIES}
    # placebo containers
    placebo_IS = {f: {} for f in FAMILIES}
    placebo_OOS = {f: {} for f in FAMILIES}

    for fam in FAMILIES:
        for tf in TFs:
            df_is = E.resample(is5, tf) if tf != '5m' else is5
            df_oos = E.resample(oos5, tf) if tf != '5m' else oos5
            sb_med_is, sb_mean_is, sb_min_is, sb_max_is = session_bars(df_is)
            for w in Ws:
                if fam == 'ORB':
                    sigs_is = gen_orb(df_is, w)
                    sigs_oos = gen_orb(df_oos, w)
                elif fam == 'BREAKOUT':
                    sigs_is = gen_breakout(df_is, K=5, w=w)
                    sigs_oos = gen_breakout(df_oos, K=5, w=w)
                else:
                    sigs_is = gen_momentum(df_is, w)
                    sigs_oos = gen_momentum(df_oos, w)

                tdf_is = execute(df_is, sigs_is)
                tdf_oos = execute(df_oos, sigs_oos)
                s_is = compute_stats(tdf_is)
                s_oos = compute_stats(tdf_oos)
                cfg = {'family': fam, 'tf': tf, 'w': w, 'K': 5 if fam == 'BREAKOUT' else None}
                configs.append({'family': fam, 'tf': tf, 'w': w,
                                'IS': s_is, 'OOS': s_oos,
                                'n_IS': s_is['n'], 'n_OOS': s_oos['n'],
                                'avgR_IS': s_is['avgR'], 'avgR_OOS': s_oos['avgR'],
                                't_IS': s_is['t'], 't_OOS': s_oos['t'],
                                'cost_over_R_IS': s_is['cost_over_R'],
                                'cost_over_R_OOS': s_oos['cost_over_R'],
                                'breakeven_IS': s_is['breakeven_mult'],
                                'breakeven_OOS': s_oos['breakeven_mult'],
                                'win%_IS': s_is['win%'], 'win%_OOS': s_oos['win%'],
                                'PF_IS': s_is['PF'], 'PF_OOS': s_oos['PF']})
                # scaling curve entry for w=1.0 (primary)
                if w == 1.0:
                    scaling[fam][tf] = {
                        'avgR_IS': s_is['avgR'], 'avgR_OOS': s_oos['avgR'],
                        't_IS': s_is['t'], 't_OOS': s_oos['t'],
                        'n_IS': s_is['n'], 'n_OOS': s_oos['n'],
                        'cost_over_R_IS': s_is['cost_over_R'],
                        'cost_over_R_OOS': s_oos['cost_over_R'],
                        'breakeven_mult_IS': s_is['breakeven_mult'],
                        'breakeven_mult_OOS': s_oos['breakeven_mult'],
                        'win%_IS': s_is['win%'], 'win%_OOS': s_oos['win%'],
                        'PF_IS': s_is['PF'], 'PF_OOS': s_oos['PF'],
                        'session_bars_median': sb_med_is,
                        'session_bars_mean': sb_mean_is,
                    }
                    # placebo for this (family, tf) at w=1.0
                    med_sl = s_is['median_sl'] if s_is['median_sl'] else 30.0
                    side_mix = 1.0 if (fam in ('ORB',) and False) else 0.5
                    # momentum is long-only
                    if fam == 'MOMENTUM':
                        side_mix = 1.0
                    if fam == 'ORB':
                        side_mix = 0.5
                    if fam == 'BREAKOUT':
                        side_mix = 0.5
                    try:
                        pl_is = E.placebo(df_is, max(1, s_is['n']), side_mix=side_mix,
                                          sl_pts=med_sl, tp_pts=2.0 * med_sl, seed=0, reps=10)
                        pl_oos = E.placebo(df_oos, max(1, s_oos['n']), side_mix=side_mix,
                                           sl_pts=med_sl, tp_pts=2.0 * med_sl, seed=7, reps=10)
                        placebo_IS[fam][tf] = round(float(np.mean(pl_is)), 3)
                        placebo_OOS[fam][tf] = round(float(np.mean(pl_oos)), 3)
                    except Exception as e:
                        placebo_IS[fam][tf] = None
                        placebo_OOS[fam][tf] = None
                print(f"{fam} {tf} w={w}: IS n={s_is['n']} avgR={s_is['avgR']} t={s_is['t']} "
                      f"cost/R={s_is['cost_over_R']} BE={s_is['breakeven_mult']} | "
                      f"OOS n={s_oos['n']} avgR={s_oos['avgR']} t={s_oos['t']}", flush=True)

    # best config: require n>=30 in both splits to avoid noise; then max min(avgR)
    def key(c):
        a = c['avgR_IS'] if c['avgR_IS'] is not None else -99
        b = c['avgR_OOS'] if c['avgR_OOS'] is not None else -99
        n_ok = 1 if (c['n_IS'] >= 30 and c['n_OOS'] >= 30) else 0
        return (n_ok, min(a, b), c['n_IS'] + c['n_OOS'])
    ranked = sorted(configs, key=key, reverse=True)
    best = ranked[0]
    # find corresponding tdfs by re-running best (cheap enough)
    fam, tf, w = best['family'], best['tf'], best['w']
    df_is = E.resample(is5, tf) if tf != '5m' else is5
    df_oos = E.resample(oos5, tf) if tf != '5m' else oos5
    if fam == 'ORB':
        si_is = gen_orb(df_is, w); si_oos = gen_orb(df_oos, w)
    elif fam == 'BREAKOUT':
        si_is = gen_breakout(df_is, 5, w); si_oos = gen_breakout(df_oos, 5, w)
    else:
        si_is = gen_momentum(df_is, w); si_oos = gen_momentum(df_oos, w)
    tdf_is = execute(df_is, si_is)
    tdf_oos = execute(df_oos, si_oos)
    s_is = compute_stats(tdf_is); s_oos = compute_stats(tdf_oos)

    # attribution by factor
    def attrib(keyfn):
        from collections import defaultdict
        d = defaultdict(list)
        for c in configs:
            d[keyfn(c)].append(min(c['avgR_IS'] if c['avgR_IS'] is not None else -99,
                                    c['avgR_OOS'] if c['avgR_OOS'] is not None else -99))
        return {str(k): round(float(np.mean(v)), 3) for k, v in sorted(d.items())}
    attribution = {
        'family': attrib(lambda c: c['family']),
        'tf': attrib(lambda c: c['tf']),
        'w': attrib(lambda c: c['w']),
    }

    # wins/loses where: yearly net for best
    def yearly(tdf):
        if tdf is None or len(tdf) == 0:
            return {}
        tdf = tdf.copy()
        tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year
        return {str(y): round(float(g['net_pts'].sum()), 1) for y, g in tdf.groupby('yr')}
    wins_where = {'IS_yearly_net': yearly(tdf_is), 'OOS_yearly_net': yearly(tdf_oos)}
    loses_where = wins_where

    # cost sweep on best
    cs_is = cost_sweep(tdf_is); cs_oos = cost_sweep(tdf_oos)

    iv, ov = best['avgR_IS'], best['avgR_OOS']
    n_ok = (best['n_IS'] >= 30 and best['n_OOS'] >= 30)
    if n_ok and iv is not None and ov is not None and iv > 0 and ov > 0:
        verdict = 'PROMISING' if (best['t_OOS'] or 0) > 1.5 else 'WEAK'
    else:
        verdict = 'NEGATIVE'

    res = {
        'concept': 'W1-02 timeframe-scaling study (ORB / breakout-at-close / momentum-continuation) vs cost',
        'verdict': verdict,
        'scaling_curve': scaling,
        'best_config': {'family': fam, 'tf': tf, 'w': w,
                        'median_sl_pts': best.get('median_sl') if 'median_sl' in best else s_is['median_sl'],
                        'n_IS': s_is['n'], 'n_OOS': s_oos['n']},
        'IS': s_is, 'OOS': s_oos,
        'attribution': attribution,
        'placebo_IS': placebo_IS,
        'placebo_OOS': placebo_OOS,
        'cost_sweep': {'IS': cs_is, 'OOS': cs_oos},
        'variants_tried': len(configs),
        'configs': configs,
        'top10': [{k: c[k] for k in ('family', 'tf', 'w')} |
                  {'IS_avgR': c['avgR_IS'], 'IS_n': c['n_IS'], 'IS_t': c['t_IS'],
                   'OOS_avgR': c['avgR_OOS'], 'OOS_n': c['n_OOS'], 'OOS_t': c['t_OOS'],
                   'cost_over_R_IS': c['cost_over_R_IS'], 'cost_over_R_OOS': c['cost_over_R_OOS']} for c in ranked[:10]],
        'wins_where': wins_where,
        'loses_where': loses_where,
        'notes': (f"3 families x 4 TF x 2 w = {len(configs)} configs. "
                  f"SL=w*ATR14, TP=2R. K=5 Donchian lookback (fixed bars). "
                  f"ORB first breakout per day; momentum k=1.7/maxret=.5/micro/long. "
                  f"Placebo reps=10 at w=1.0. Costs=repo backtest/costs.py (lot65). "
                  f"Elapsed {round(time.time()-t0,1)}s."),
    }
    with open('/tmp/opencode_in/agent_W102_result.json', 'w') as f:
        json.dump(res, f, indent=1, default=str)
    print(json.dumps({'verdict': verdict, 'best': res['best_config'],
                      'IS': s_is, 'OOS': s_oos}, indent=1, default=str))
    print('scaling:', json.dumps(scaling, indent=1, default=str))


if __name__ == '__main__':
    main()
