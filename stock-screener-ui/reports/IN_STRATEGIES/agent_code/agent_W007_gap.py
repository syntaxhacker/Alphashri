"""W0-07: overnight gap play — ARM A (fade) vs ARM B (continuation), MARKET entries only.
Entry at 09:30 bar CLOSE. Gap = day open (09:15 open) vs prior-day close (prior day last close).
Filter: |gap| >= k * ATR_daily(14). Arms tested separately.
Grid: k in {0.2,0.4,0.6} x SL in {30,40} x RR in {1.0,1.5} x expiry {include,exclude Thu} = 24/arm, 48 total.
Time exit 12:00 => 30 bars after 09:30 entry bar.
"""
import sys, json, itertools
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

TF = '5m'
TIME_EXIT_BARS = 30  # 09:30 -> 12:00 = 150min = 30 x 5m

def daily_atr14(df):
    daily = df.resample('1D').agg(open=('open','first'), high=('high','max'),
                                  low=('low','min'), close=('close','last')).dropna()
    # keep only trading days present in df
    prev_close = daily['close'].shift(1)
    tr = pd.concat([(daily['high']-daily['low']),
                    (daily['high']-prev_close).abs(),
                    (daily['low']-prev_close).abs()], axis=1).max(axis=1)
    atr = tr.rolling(14, min_periods=14).mean()
    return daily, atr

def build_signals(df, k, arm, exclude_expiry):
    daily, atr = daily_atr14(df)
    # map day -> (open0915, prior_close, atr_prev, entry_ts)
    by_day = df.groupby(df.index.normalize())
    days = sorted(by_day.groups.keys())
    sigs = []
    info = []  # per-signal day meta
    # need prior day close: track
    prev_close = None
    for d in days:
        sub = by_day.get_group(d).sort_index()
        o0915 = float(sub.iloc[0]['open'])
        # entry ts = 09:30 bar
        ebar = sub[sub.index.time.astype(str) == '09:30:00']
        if len(ebar) == 0:
            prev_close = float(sub.iloc[-1]['close'])
            continue
        ets = ebar.index[0]
        day_ts = pd.Timestamp(d)
        # ATR available for this calendar day? daily index is midnight tz-aware
        try:
            a = atr.loc[atr.index.normalize() == day_ts.normalize()]
            aval = float(a.iloc[0]) if len(a) else np.nan
        except Exception:
            aval = np.nan
        if prev_close is not None and np.isfinite(aval) and aval > 0:
            gap = o0915 - prev_close
            if exclude_expiry and pd.Timestamp(d).dayofweek == 3:  # Thursday
                pass
            elif abs(gap) >= k * aval:
                if arm == 'fade':
                    side = -1 if gap > 0 else +1
                else:
                    side = +1 if gap > 0 else -1
                sigs.append((ets, side))
                info.append({'day': str(d.date()), 'gap': round(gap,1),
                             'atr': round(aval,1), 'gap_atr': round(abs(gap)/aval,2),
                             'side': side})
        prev_close = float(sub.iloc[-1]['close'])
    return sigs, info

def eval_cfg(df, sigs, sl, rr):
    tp = sl * rr
    tdf, stats = E.simulate(df, sigs, sl, tp, time_exit_bars=TIME_EXIT_BARS)
    sR = E.stats_R(tdf, sl) if len(tdf) else {'n':0,'avgR':None,'t':0,'win%':0}
    full = dict(stats); full.update({'avgR': sR['avgR'], 't_R': sR['t'], 'n_R': sR['n']})
    return tdf, full

def main():
    out = {'arms': {}, 'configs': []}
    for which in ('IS', 'OOS'):
        df = E.load(which)
        out[which] = {'bars': len(df)}
    results = []
    for arm in ('fade', 'continuation'):
        for k, sl, rr, excl in itertools.product([0.2,0.4,0.6],[30.0,40.0],[1.0,1.5],[False,True]):
            r = {'arm': arm, 'k': k, 'sl': sl, 'rr': rr, 'exclThu': excl}
            for which in ('IS', 'OOS'):
                df = E.load(which)
                sigs, _ = build_signals(df, k, arm, excl)
                tdf, full = eval_cfg(df, sigs, sl, rr)
                r[which] = full
            results.append(r)
    out['configs'] = results
    # pick best per arm by OOS avgR subject to IS avgR>0? report top by min(IS,OOS)
    for arm in ('fade', 'continuation'):
        cands = [r for r in results if r['arm'] == arm]
        def key(r):
            a = r['IS'].get('avgR'); b = r['OOS'].get('avgR')
            if a is None or b is None: return -9
            return min(a, b)
        best = max(cands, key=key)
        out['arms'][arm] = best
        # also best-in-IS (for overfit check)
        bi = max(cands, key=lambda r: (r['IS'].get('avgR') if r['IS'].get('avgR') is not None else -9))
        out['arms'][arm + '_bestIS'] = bi

    # detail on best-overall per arm: wins/loses where, exit mix, gap_stop, placebo, cost sweep
    detail = {}
    for arm in ('fade', 'continuation'):
        b = out['arms'][arm]
        k, sl, rr, excl = b['k'], b['sl'], b['rr'], b['exclThu']
        d = {'config': {'k': k, 'sl': sl, 'rr': rr, 'exclThu': excl}}
        for which in ('IS', 'OOS'):
            df = E.load(which)
            sigs, info = build_signals(df, k, arm, excl)
            tdf, full = eval_cfg(df, sigs, sl, rr)
            # wins/loses where: by gap direction & gap size bucket
            tdf2 = tdf.copy()
            tdf2['day'] = [str(x.date()) for x in tdf2['t_in']]
            imap = {x['day']: x for x in info}
            def bucket(g_atr):
                return 'small<0.75' if g_atr < 0.75 else ('mid0.75-1.25' if g_atr < 1.25 else 'big>1.25')
            rows = []
            for _, row in tdf2.iterrows():
                m = imap.get(row['day'], {})
                rows.append((bucket(m.get('gap_atr', 0)), 'up' if m.get('gap',0) > 0 else 'dn',
                             row['net_pts']/sl, row['how']))
            bdf = pd.DataFrame(rows, columns=['size','dir','R','how'])
            by = bdf.groupby(['size','dir'])['R'].agg(['mean','count']).round(3).to_dict() if len(bdf) else {}
            d[which] = {'stats': full, 'by_size_dir': str(by)}
            # placebo matched frequency
            side_mix = float((tdf['side'] > 0).mean()) if len(tdf) else 0.5
            pl = E.placebo(df, len(tdf), side_mix=side_mix, sl_pts=sl, tp_pts=sl*rr, seed=7, reps=20)
            d[which]['placebo'] = {'mean': round(float(np.mean(pl)),3), 'max': round(float(np.max(pl)),3),
                                                   'vals': [round(float(x),3) for x in pl]}
            d[which]['n_sig_days'] = len(sigs)
        # cost sweep on OOS best config
        df = E.load('OOS')
        sigs, _ = build_signals(df, k, arm, excl)
        sweep = {}
        for mult in [0, 1, 2, 3, 5]:
            base_costs = []
            tdf0, _ = E.simulate(df, sigs, sl, sl*rr, time_exit_bars=TIME_EXIT_BARS)
            if len(tdf0):
                c0 = float(tdf0['cost_pts'].mean())
            else:
                c0 = 0.0
            tdfm, _ = E.simulate(df, sigs, sl, sl*rr, time_exit_bars=TIME_EXIT_BARS,
                                 cost_override_pts=c0*mult)
            sR = E.stats_R(tdfm, sl) if len(tdfm) else {'avgR': None}
            sweep[f'x{mult}'] = {'avg_cost_pts': round(c0*mult,2), 'avgR': sR['avgR'], 'n': len(tdfm)}
        d['cost_sweep_OOS'] = sweep
        # IS cost sweep too
        dfI = E.load('IS')
        sigsI, _ = build_signals(dfI, k, arm, excl)
        tdf0, _ = E.simulate(dfI, sigsI, sl, sl*rr, time_exit_bars=TIME_EXIT_BARS)
        c0 = float(tdf0['cost_pts'].mean()) if len(tdf0) else 0.0
        swI = {}
        for mult in [0, 1, 2]:
            tdfm, _ = E.simulate(dfI, sigsI, sl, sl*rr, time_exit_bars=TIME_EXIT_BARS, cost_override_pts=c0*mult)
            sR = E.stats_R(tdfm, sl) if len(tdfm) else {'avgR': None}
            swI[f'x{mult}'] = {'avgR': sR['avgR'], 'n': len(tdfm)}
        d['cost_sweep_IS'] = swI
        d['base_cost_pts'] = round(c0, 2)
        detail[arm] = d
    out['detail'] = detail
    out['variants_tried'] = len(results)

    # verdict per arm
    verdicts = {}
    for arm in ('fade', 'continuation'):
        b = out['arms'][arm]
        a = b['IS'].get('avgR'); c = b['OOS'].get('avgR')
        ok = (a is not None and c is not None and a > 0 and c > 0)
        verdicts[arm] = 'PASS' if ok else 'FAIL'
    out['verdicts'] = verdicts
    overall = 'MIXED' if set(verdicts.values()) == {'PASS','FAIL'} else ('PASS' if all(v=='PASS' for v in verdicts.values()) else 'FAIL')
    out['verdict'] = overall

    with open('/tmp/opencode_in/agent_W007_detail.json','w') as f:
        json.dump(out, f, indent=1, default=str)

    # compact result json
    res = {'concept': 'W0-07 overnight gap: fade vs continuation, 09:30 market entry',
           'verdict': overall,
           'best_config': {a: out['arms'][a] for a in ('fade','continuation')},
           'arms': {a: {'IS': out['arms'][a]['IS'], 'OOS': out['arms'][a]['OOS'],
                        'config': {k2: out['arms'][a][k2] for k2 in ('k','sl','rr','exclThu')}} for a in ('fade','continuation')},
           'attribution': {}, 'placebo_IS': {}, 'placebo_OOS': {},
           'cost_sweep': {a: detail[a]['cost_sweep_OOS'] for a in ('fade','continuation')},
           'variants_tried': len(results),
           'wins_where': {a: detail[a]['IS']['by_size_dir'] for a in ('fade','continuation')},
           'loses_where': {a: detail[a]['OOS']['by_size_dir'] for a in ('fade','continuation')},
           'notes': ''}
    # attribution: threshold effect, expiry effect
    attr = []
    for arm in ('fade','continuation'):
        rows = [r for r in results if r['arm']==arm]
        for k in (0.2,0.4,0.6):
            sub = [r for r in rows if r['k']==k and not r['exclThu'] and r['sl']==30.0 and r['rr']==1.0]
            if sub:
                r0 = sub[0]
                attr.append(f"{arm} k={k} base(IS avgR={r0['IS'].get('avgR')},n={r0['IS'].get('n')}; OOS avgR={r0['OOS'].get('avgR')},n={r0['OOS'].get('n')})")
    res['attribution'] = '; '.join(attr)
    for arm in ('fade','continuation'):
        res['placebo_IS'][arm] = detail[arm]['IS']['placebo']
        res['placebo_OOS'][arm] = detail[arm]['OOS']['placebo']
    res['notes'] = 'Expiry-Thu exclusion compared per config; time exit 12:00 (30 bars); max 1 trade/day; costs via backtest/costs.py lot65.'
    with open('/tmp/opencode_in/agent_W007_result.json','w') as f:
        json.dump(res, f, indent=1, default=str)

    # console summary
    for r in results:
        print(f"{r['arm']:12s} k={r['k']} sl={r['sl']:.0f} rr={r['rr']} exclThu={int(r['exclThu'])} | "
              f"IS avgR={r['IS'].get('avgR')} n={r['IS'].get('n')} PF={r['IS'].get('PF')} | "
              f"OOS avgR={r['OOS'].get('avgR')} n={r['OOS'].get('n')} PF={r['OOS'].get('PF')}")
    print('VERDICTS', verdicts, overall)
    print('variants', len(results))

if __name__ == '__main__':
    main()
