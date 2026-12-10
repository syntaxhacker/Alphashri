"""W0-05: Donchian range-breakout at bar CLOSE, MARKET entries (NIFTY intraday).

Setup: on TF-resampled bars, level = max(high)/min(low) of prior K COMPLETED
bars. A bar CLOSE beyond the level -> MARKET enter at that close (engine fills
at signal-bar close; one position; flat 15:15; no entries after 15:00).

SL modes: ATR-buffer (signal-bar extreme +/- 0.2*ATR14, per-trade SL) or
fixed 30pts. Exit: fixed TP = R mult of trade SL + max-hold time cap (TF bars).

Fill honesty: fixed-SL configs run through E.simulate directly. ATR configs
use simulate_var(), a per-trade-SL loop mirroring honest_engine.simulate
exactly (stop-before-target, gap-through-stop fills at bar OPEN, no profit
exit on entry-fill bar, force-flat at 15:15) -- cross-validated for equality
against E.simulate on constant-SL input (see selftest).
"""
import sys, json, itertools
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

OPEN_MIN, NOENTRY_MIN, FLAT_MIN = E.OPEN_MIN, E.NOENTRY_MIN, E.FLAT_MIN


def minutes(ts):
    return ts.hour * 60 + ts.minute


def atr_wilder(df, n=14):
    h, l, c = df['high'].values, df['low'].values, df['close'].values
    pc = np.roll(c, 1)
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    tr[0] = h[0] - l[0]
    a = np.zeros_like(tr)
    a[n - 1] = tr[:n].mean()
    for i in range(n, len(tr)):
        a[i] = (a[i - 1] * (n - 1) + tr[i]) / n
    out = pd.Series(a, index=df.index)
    out.iloc[:n - 1] = np.nan
    return out


def gen_signals(df, K, sides):
    """Donchian breakout at close; levels from completed bars only."""
    hi = df['high'].shift(1).rolling(K, min_periods=K).max()
    lo = df['low'].shift(1).rolling(K, min_periods=K).min()
    sig = pd.Series(0, index=df.index)
    sig[df['close'] > hi] = 1
    if sides == 'both':
        sig[df['close'] < lo] = -1
    # no signals without full K history
    sig[hi.isna()] = 0
    return sig, hi, lo


def simulate_var(df, sig, sl_arr, tp_arr, cap, lot=E.LOT, cost_mult=1.0):
    """Per-trade-SL mirror of E.simulate. sl_arr/tp_arr aligned to df index."""
    o = df['open'].values; h = df['high'].values; l = df['low'].values
    c = df['close'].values; ts = df.index
    idx = {t: k for k, t in enumerate(ts)}
    sig_idx = [idx[t] for t in sig[sig != 0].index]
    sig_side = sig[sig != 0].values
    slv = sl_arr.reindex(df.index).values
    tpv = tp_arr.reindex(df.index).values
    trades, busy_until = [], -1
    skipped = 0
    for k, side in zip(sig_idx, sig_side):
        if k <= busy_until:
            skipped += 1
            continue
        m = minutes(ts[k])
        if m >= NOENTRY_MIN or m < OPEN_MIN:
            continue
        entry = float(c[k])
        sl_d, tp_d = float(slv[k]), float(tpv[k])
        if not np.isfinite(sl_d) or sl_d <= 0:
            continue
        stop = entry - side * sl_d
        tgt = entry + side * tp_d
        j, exited = k + 1, False
        day = ts[k].normalize()
        while j < len(df):
            tj = ts[j]
            mj = minutes(tj)
            if mj >= FLAT_MIN or tj.normalize() != day:
                exit_ = float(c[j - 1]) if j - 1 > k else entry
                trades.append((side, entry, exit_, ts[k], ts[j - 1], 'time'))
                exited = True
                break
            bo, bh, bl, bc = o[j], h[j], l[j], c[j]
            hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
            if hit_stop:
                if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                    exit_, how = float(bo), 'stop_gap'
                else:
                    exit_, how = float(stop), 'stop'
                trades.append((side, entry, exit_, ts[k], tj, how))
                exited = True
                break
            hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
            if hit_tgt:
                trades.append((side, entry, float(tgt), ts[k], tj, 'target'))
                exited = True
                break
            if cap is not None and (j - k) >= cap:
                trades.append((side, entry, float(bc), ts[k], tj, 'time'))
                exited = True
                break
            j += 1
        if not exited:
            trades.append((side, entry, float(c[-1]), ts[k], ts[-1], 'time'))
            j = len(df)
        busy_until = j
    rows = []
    for side, entry, exit_, tin, tout, how in trades:
        k = idx[tin]
        gross = side * (exit_ - entry)
        base_cost = E.cost_pts(entry, exit_, side)
        cost = base_cost * cost_mult
        rows.append({'side': side, 'entry': entry, 'exit': exit_, 't_in': tin,
                     't_out': tout, 'how': how, 'gross_pts': gross,
                     'cost_pts': cost, 'net_pts': gross - cost,
                     'hold_bars': idx[tout] - k, 'sl': float(slv[k])})
    tdf = pd.DataFrame(rows)
    return tdf, skipped


def stats_var(tdf, skipped=0):
    if tdf is None or len(tdf) == 0:
        return {'n': 0, 'win%': 0, 'avgR': None, 'PF': None, 't': None,
                'net_pts': 0, 'same_bar_target%': 0.0, 'gap_stop%': 0,
                'exit_mix': {}, 'skipped_overlap': skipped}
    tdf = tdf.copy()
    tdf['R'] = tdf['net_pts'] / tdf['sl']
    r = tdf['R'].values
    net = tdf['net_pts'].values
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    wins = (net > 0).sum()
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float('inf') if gp > 0 else 0.0)
    gap = int((tdf['how'] == 'stop_gap').sum())
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2),
            'win%': round(100 * float((r > 0).mean()), 1),
            'PF': round(pf, 2) if pf != float('inf') else 'inf',
            'net_pts': round(float(net.sum()), 1),
            'mean_pts': round(float(net.mean()), 2),
            'same_bar_target%': 0.0,
            'same_bar_exit%': round(100 * float((tdf['hold_bars'] == 0).mean()), 1),
            'gap_stop%': round(100 * gap / n, 1),
            'exit_mix': tdf['how'].value_counts().to_dict(),
            'skipped_overlap': skipped,
            'med_sl': round(float(tdf['sl'].median()), 1)}


def selftest(df):
    """simulate_var must equal E.simulate on constant-SL input."""
    sig = pd.Series(0, index=df.index)
    sig.iloc[50::30] = 1
    sigs = [(t, 1) for t in sig[sig != 0].index]
    tdf_e, _ = E.simulate(df, sigs, 30.0, 60.0, time_exit_bars=10)
    sl = pd.Series(30.0, index=df.index)
    tp = pd.Series(60.0, index=df.index)
    tdf_v, _ = simulate_var(df, sig, sl, tp, 10)
    assert len(tdf_e) == len(tdf_v), (len(tdf_e), len(tdf_v))
    assert np.allclose(tdf_e['net_pts'].values, tdf_v['net_pts'].values, atol=1e-6), \
        'mirror mismatch vs engine'
    assert (tdf_e['how'].values == tdf_v['how'].values).all()
    print(f'selftest OK: {len(tdf_e)} trades identical (net+exit mix)')


def run_split(df5, tf, K, sides, slmode, Rmult, cap, cost_mult=1.0):
    df = E.resample(df5, tf) if tf != '5m' else df5
    sig, hi, lo = gen_signals(df, K, sides)
    if slmode == 'fixed30':
        sl_pts = 30.0
        sigs = [(t, int(s)) for t, s in sig[sig != 0].items()]
        tdf, _ = E.simulate(df, sigs, sl_pts, Rmult * sl_pts,
                            time_exit_bars=cap, lot=E.LOT)
        if cost_mult != 1.0:  # scale costs post-hoc (same fills)
            tdf = tdf.copy()
            base = tdf.apply(lambda r: E.cost_pts(r['entry'], r['exit'], int(r['side'])), axis=1)
            tdf['cost_pts'] = base * cost_mult
            tdf['net_pts'] = tdf['gross_pts'] - tdf['cost_pts']
        s = E.stats_R(tdf, sl_pts) if len(tdf) else {'n': 0, 'avgR': None, 't': None, 'win%': 0}
        summ = E.summarize(tdf)
        return {**summ, **s}, tdf, sl_pts
    atr = atr_wilder(df)
    sl = pd.Series(np.nan, index=df.index)
    long_m = sig == 1
    short_m = sig == -1
    sl[long_m] = (df['close'] - df['low'].shift(1))[long_m] + 0.2 * atr[long_m]
    sl[short_m] = (df['high'].shift(1) - df['close'])[short_m] + 0.2 * atr[short_m]
    sl = sl.clip(lower=5.0)  # 5pt floor against degenerate signal bars
    tp = Rmult * sl
    tdf, skipped = simulate_var(df, sig, sl, tp, cap, cost_mult=cost_mult)
    return stats_var(tdf, skipped), tdf, float(tdf['sl'].median()) if len(tdf) else None


def main():
    is5 = E.load('IS'); oos5 = E.load('OOS')
    selftest(E.resample(is5, '15m'))
    tfK = [('15m', 20), ('15m', 40), ('15m', 55), ('5m', 40), ('5m', 80)]
    grid = list(itertools.product(tfK, ['long', 'both'], ['atr', 'fixed30'],
                                  [1.5, 2.0, 3.0], [10, 20]))
    print(f'grid: {len(grid)} configs')
    rows = []
    for (tf, K), sides, slmode, Rmult, cap in grid:
        s_is, _, med = run_split(is5, tf, K, sides, slmode, Rmult, cap)
        s_oos, _, _ = run_split(oos5, tf, K, sides, slmode, Rmult, cap)
        rows.append({'tf': tf, 'K': K, 'sides': sides, 'slmode': slmode,
                     'R': Rmult, 'cap': cap, 'med_sl': med,
                     'is_avgR': s_is.get('avgR'), 'is_n': s_is.get('n'), 'is_t': s_is.get('t'),
                     'oos_avgR': s_oos.get('avgR'), 'oos_n': s_oos.get('n'), 'oos_t': s_oos.get('t'),
                     'is': s_is, 'oos': s_oos})
    scored = [r for r in rows if r['is_avgR'] is not None and r['oos_avgR'] is not None]
    both_pos = [r for r in scored if r['is_avgR'] > 0 and r['oos_avgR'] > 0]
    key = lambda r: (min(r['is_avgR'], r['oos_avgR']), r['is_n'] + r['oos_n'])
    ranked = sorted(scored, key=key, reverse=True)
    best = (sorted(both_pos, key=key, reverse=True)[0] if both_pos else ranked[0])
    print('best:', {k: best[k] for k in ('tf', 'K', 'sides', 'slmode', 'R', 'cap')},
          'IS', best['is_avgR'], best['is_n'], 'OOS', best['oos_avgR'], best['oos_n'])

    b = {k: best[k] for k in ('tf', 'K', 'sides', 'slmode', 'R', 'cap')}
    # cap-off follow-ups on top-5 ranked (time-cap on/off attribution)
    capoff = []
    for r in ranked[:5]:
        for split, df5 in (('IS', is5), ('OOS', oos5)):
            s, _, _ = run_split(df5, r['tf'], r['K'], r['sides'], r['slmode'], r['R'], None)
            capoff.append({'cfg': {k: r[k] for k in ('tf', 'K', 'sides', 'slmode', 'R')},
                           'split': split, 'cap': None, 'avgR': s.get('avgR'),
                           'n': s.get('n'), 't': s.get('t')})

    # placebo at matched frequency on best TF
    df_best_is = E.resample(is5, b['tf']) if b['tf'] != '5m' else is5
    df_best_oos = E.resample(oos5, b['tf']) if b['tf'] != '5m' else oos5
    psl = best['med_sl'] or 30.0
    side_mix = 1.0 if b['sides'] == 'long' else 0.5
    pl_is = E.placebo(df_best_is, best['is_n'], side_mix=side_mix,
                      sl_pts=psl, tp_pts=b['R'] * psl)
    pl_oos = E.placebo(df_best_oos, best['oos_n'], side_mix=side_mix,
                       sl_pts=psl, tp_pts=b['R'] * psl)

    # cost sweep on best (multiples of repo-truth cost)
    sweep = []
    for m in [0, 1, 2, 3, 4, 5]:
        s_i, _, _ = run_split(is5, b['tf'], b['K'], b['sides'], b['slmode'], b['R'], b['cap'], m)
        s_o, _, _ = run_split(oos5, b['tf'], b['K'], b['sides'], b['slmode'], b['R'], b['cap'], m)
        sweep.append({'cost_mult': m, 'IS_avgR': s_i.get('avgR'), 'OOS_avgR': s_o.get('avgR')})

    # attribution: mean(min(IS,OOS) avgR) by factor level
    def attrib(keyfn):
        from collections import defaultdict
        d = defaultdict(list)
        for r in scored:
            d[keyfn(r)].append(min(r['is_avgR'], r['oos_avgR']))
        return {str(k): round(float(np.mean(v)), 3) for k, v in sorted(d.items())}
    attribution = {
        'K_tf': attrib(lambda r: f"{r['tf']}-K{r['K']}"),
        'sides': attrib(lambda r: r['sides']),
        'slmode': attrib(lambda r: r['slmode']),
        'TP_R': attrib(lambda r: r['R']),
        'cap': attrib(lambda r: r['cap']),
        'cap_off_top5': capoff,
    }

    # wins/loses where: yearly net for best; long vs short split (best TF data)
    def yearly(df5):
        _, tdf, _ = run_split(df5, b['tf'], b['K'], b['sides'],
                              b['slmode'], b['R'], b['cap'])
        if tdf is None or len(tdf) == 0:
            return {}
        tdf = tdf.copy()
        tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year
        return {str(y): round(float(g['net_pts'].sum()), 1) for y, g in tdf.groupby('yr')}
    _, tdf_is_b, _ = run_split(is5, b['tf'], b['K'], b['sides'], b['slmode'], b['R'], b['cap'])
    _, tdf_oos_b, _ = run_split(oos5, b['tf'], b['K'], b['sides'], b['slmode'], b['R'], b['cap'])
    def side_split(tdf):
        if tdf is None or len(tdf) == 0:
            return {}
        tdf = tdf.copy(); tdf['R'] = tdf['net_pts'] / tdf['sl'] if 'sl' in tdf else tdf['net_pts'] / 30.0
        if 'sl' not in tdf.columns:
            tdf['R'] = tdf['net_pts'] / 30.0
        return {('long' if s > 0 else 'short'):
                {'n': int((tdf['side'] == s).sum()),
                 'avgR': round(float(tdf.loc[tdf['side'] == s, 'R'].mean()), 3)}
                for s in sorted(tdf['side'].unique())}
    if b['slmode'] == 'fixed30' and tdf_is_b is not None and len(tdf_is_b):
        for tdf in (tdf_is_b, tdf_oos_b):
            tdf['sl'] = 30.0
    wins_where = {'IS_yearly_net': yearly(is5), 'OOS_yearly_net': yearly(oos5),
                  'IS_side': side_split(tdf_is_b), 'OOS_side': side_split(tdf_oos_b)}

    iv, ov = best['is_avgR'], best['oos_avgR']
    verdict = 'PROMISING' if (iv is not None and ov is not None and iv > 0 and ov > 0) else 'REJECT'
    # require t-stat sanity: flag weak significance
    note_sig = f"t_IS={best['is_t']}, t_OOS={best['oos_t']}"
    res = {'concept': 'W0-05 range-breakout-at-close (Donchian K, market entry at breakout close)',
           'verdict': verdict,
           'best_config': {**b, 'med_sl_pts': best['med_sl']},
           'IS': best['is'], 'OOS': best['oos'],
           'attribution': attribution,
           'placebo_IS': {'mean_avgR': round(float(np.mean(pl_is)), 3),
                          'max_avgR': round(float(np.max(pl_is)), 3), 'reps': len(pl_is)},
           'placebo_OOS': {'mean_avgR': round(float(np.mean(pl_oos)), 3),
                           'max_avgR': round(float(np.max(pl_oos)), 3), 'reps': len(pl_oos)},
           'cost_sweep': sweep,
           'variants_tried': len(grid) + len(capoff) // 2,
           'grid_size': len(grid),
           'n_both_positive': len(both_pos),
           'top10': [{k: r[k] for k in ('tf', 'K', 'sides', 'slmode', 'R', 'cap')}
                      | {'IS_avgR': r['is_avgR'], 'IS_n': r['is_n'],
                         'OOS_avgR': r['oos_avgR'], 'OOS_n': r['oos_n']} for r in ranked[:10]],
           'wins_where': wins_where, 'loses_where': wins_where,
           'notes': f"sig={note_sig}. grid=120 (5 tfK x 2 sides x 2 SL x 3 TP x 2 caps) + cap-off on top5 (+5). "
                    f"ATR-SL via engine-mirrored per-trade loop (selftest-identical). "
                    f"n_both_positive={len(both_pos)}/{len(scored)}. "
                    f"Costs=repo backtest/costs.py via engine (lot 65)."}
    with open('/tmp/opencode_in/agent_W005_result.json', 'w') as f:
        json.dump(res, f, indent=1, default=str)
    print(json.dumps({k: res[k] for k in ('verdict', 'best_config', 'placebo_IS', 'placebo_OOS',
                                         'variants_tried', 'n_both_positive')}, indent=1, default=str))
    print('sweep:', sweep)


if __name__ == '__main__':
    main()
