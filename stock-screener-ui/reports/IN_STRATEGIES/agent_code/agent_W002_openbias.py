"""W0-02: day-open directional bias, MARKET entries only (fill-honest engine).

Signal (causal, computed at the 09:30 bar; entry fills at the 09:30 bar CLOSE):
  inputs = prior-session last close + bars 09:15/09:20/09:25 ONLY.
  gap      = open(09:15 bar) - prev_close
  first15  = close(09:25 bar) - open(09:15 bar)
  sig_def 'gap'     -> side = sign(gap)
            'first15' -> side = sign(first15)
            'both'    -> side = sign(gap) iff sign(gap)==sign(first15) else no trade
  gap filter: none | |gap| >= 0.25 * ATR14(daily, prior days only)
  direction: both | long-only
Grid: 3 sig x 2 gapfilter x 2 dir x (SL 30/40/50 x TP 1.5R/2R) = 72
    + 12 time-only (SL40, no TP, flat ~15:00 via time_exit_bars=66) = 84
    + 9 trailing arm (sig x {gap0,both-dir} x trail 30/40/60, SL50 wide) = 93 total.
"""
import sys, os, json, itertools, shutil
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

OUT_JSON = '/tmp/opencode_in/agent_W002_result.json'
DEST = ('/home/mysyntax/Documents/Alphashri/stock-screener-ui/'
        'reports/IN_STRATEGIES/agent_code/agent_W002_openbias.py')
LOG = '/tmp/opencode_in/MUSE_LOG_IN.md'

REQ = ('09:15', '09:20', '09:25', '09:30')


def daily_atr14(df):
    """Prior-day-based 14d ATR per session date (causal: shifted by 1)."""
    g = df.groupby(df.index.normalize())
    dd = g.agg(o=('open', 'first'), h=('high', 'max'),
               l=('low', 'min'), c=('close', 'last')).sort_index()
    prev_c = dd['c'].shift(1)
    tr = pd.concat([dd['h'] - dd['l'], (dd['h'] - prev_c).abs(),
                    (dd['l'] - prev_c).abs()], axis=1).max(axis=1)
    atr = tr.rolling(14).mean().shift(1)  # uses only days before signal day
    return dd, atr


def build_signals(df, sig_def, gap_min_mult):
    dd, atr = daily_atr14(df)
    by_day = dict(tuple(df.groupby(df.index.normalize())))
    sigs, diag = [], {'days': 0, 'skip_nobar': 0, 'skip_zero': 0,
                      'skip_disagree': 0, 'skip_gapfilter': 0,
                      'skip_dir': 0, 'n_long': 0, 'n_short': 0,
                      'gap_mean': [], 'f15_mean': []}
    prev_close = None
    for day in dd.index:
        sub = by_day.get(day)
        if sub is None:
            continue
        # prev session close: previous row of dd
        i = dd.index.get_loc(day)
        if i == 0:
            continue
        pc = float(dd['c'].iloc[i - 1])
        try:
            bars = {f'{t.hour:02d}:{t.minute:02d}': r
                    for t, r in zip(sub.index, sub.itertuples())}
            o15 = float(sub[sub.index.time == pd.Timestamp('09:15').time()].iloc[0]['open'])
            c25 = float(sub[sub.index.time == pd.Timestamp('09:25').time()].iloc[0]['close'])
            ts_sig = sub.index[sub.index.time == pd.Timestamp('09:30').time()][0]
        except (IndexError, KeyError):
            diag['skip_nobar'] += 1
            continue
        diag['days'] += 1
        gap = o15 - pc
        f15 = c25 - o15
        diag['gap_mean'].append(gap)
        diag['f15_mean'].append(f15)
        a = float(atr.loc[day])
        if gap_min_mult > 0 and (np.isnan(a) or abs(gap) < gap_min_mult * a):
            diag['skip_gapfilter'] += 1
            continue
        sg = np.sign(gap)
        sf = np.sign(f15)
        if sig_def == 'gap':
            side = sg
        elif sig_def == 'first15':
            side = sf
        else:
            if sg == 0 or sg != sf:
                if sg == 0 and sf == 0:
                    diag['skip_zero'] += 1
                else:
                    diag['skip_disagree'] += 1
                continue
            side = sg
        if side == 0:
            diag['skip_zero'] += 1
            continue
        sigs.append((ts_sig, int(side)))
    return sigs, diag


def run_all():
    dfIS, dfOOS = E.load('IS'), E.load('OOS')
    cfgs = []
    for sig, gf, d in itertools.product(['gap', 'first15', 'both'],
                                        [0.0, 0.25], ['both', 'long']):
        for sl, rr in itertools.product([30, 40, 50], [1.5, 2.0]):
            cfgs.append(dict(sig=sig, gf=gf, d=d, sl=sl, tp=round(sl * rr, 1),
                             trail=None, tb=None))
        cfgs.append(dict(sig=sig, gf=gf, d=d, sl=40, tp=None,
                         trail=None, tb=66))  # time-only ~15:00 flat
    for sig in ['gap', 'first15', 'both']:  # trailing arm, SL50 wide
        for tr in [30, 40, 60]:
            cfgs.append(dict(sig=sig, gf=0.0, d='both', sl=50, tp=None,
                             trail=tr, tb=None))
    assert len(cfgs) <= 100, len(cfgs)
    variants_tried = len(cfgs)

    sigcache = {}
    def get_sigs(df, sig, gf, d):
        key = (len(df), sig, gf)
        if key not in sigcache:
            sigcache[key] = build_signals(df, sig, gf)
        s, _ = sigcache[key]
        if d == 'long':
            s = [(t, x) for t, x in s if x > 0]
        return s

    rows = []
    for c in cfgs:
        sIS = get_sigs(dfIS, c['sig'], c['gf'], c['d'])
        tdf, st = E.simulate(dfIS, sIS, c['sl'], c['tp'],
                             trail_pts=c['trail'], time_exit_bars=c['tb'])
        r = E.stats_R(tdf, c['sl']) if len(tdf) else dict(n=0, avgR=None, t=0.0, **{'win%': 0})
        rows.append((c, tdf, st, r))
    tradable = [x for x in rows if x[3].get('n', 0) and x[3]['avgR'] is not None]
    tradable.sort(key=lambda x: x[3]['avgR'], reverse=True)
    best = tradable[0] if tradable else None
    if best is None:
        raise SystemExit('no tradable configs')
    c, tdfIS, stIS, rIS = best
    PFIS = stIS['PF']

    # OOS for best
    sOOS = get_sigs(dfOOS, c['sig'], c['gf'], c['d'])
    tdfO, stO = E.simulate(dfOOS, sOOS, c['sl'], c['tp'],
                           trail_pts=c['trail'], time_exit_bars=c['tb'])
    rO = E.stats_R(tdfO, c['sl']) if len(tdfO) else dict(n=0, avgR=None, t=0.0, **{'win%': 0})

    # attribution: fix risk to best risk, vary signal dims (IS+OOS avgR)
    attr = {}
    for sig, gf, d in itertools.product(['gap', 'first15', 'both'],
                                        [0.0, 0.25], ['both', 'long']):
        a = get_sigs(dfIS, sig, gf, d)
        ta, _ = E.simulate(dfIS, a, c['sl'], c['tp'], trail_pts=c['trail'],
                           time_exit_bars=c['tb'])
        b = get_sigs(dfOOS, sig, gf, d)
        tb_, _ = E.simulate(dfOOS, b, c['sl'], c['tp'], trail_pts=c['trail'],
                            time_exit_bars=c['tb'])
        ra = E.stats_R(ta, c['sl'])['avgR'] if len(ta) else None
        rb = E.stats_R(tb_, c['sl'])['avgR'] if len(tb_) else None
        attr[f'{sig}|gf{gf}|{d}'] = dict(IS_avgR=ra, OOS_avgR=rb,
                                         nIS=len(ta), nOOS=len(tb_))

    # placebo matched frequency
    side_mix = float((tdfIS['side'] > 0).mean()) if len(tdfIS) else 0.5
    tp = c['tp'] if c['tp'] else c['sl'] * 2
    plIS = E.placebo(dfIS, len(tdfIS), side_mix, c['sl'], tp)
    plO = E.placebo(dfOOS, len(tdfO), side_mix, c['sl'], tp)

    # cost sweep via gross/cost decomposition
    def sweep(tdf, sl):
        out = {}
        for m in [0.5, 1.0, 2.0]:
            net = tdf['gross_pts'] - m * tdf['cost_pts']
            R = net / sl
            n = len(R)
            t = float(R.mean() / (R.std(ddof=1) / np.sqrt(n))) if n > 1 and R.std(ddof=1) > 0 else 0.0
            out[f'{m}x'] = dict(avgR=round(float(R.mean()), 3), t=round(t, 2),
                                net_pts=round(float(net.sum()), 1))
        return out

    verdict = ('failed' if not (rIS['avgR'] > 0 and (rO.get('avgR') or -9) > 0)
               else 'works')
    # thin-gate: t<2 in either sample -> works_thin
    if verdict == 'works' and (abs(rIS['t']) < 2 or abs(rO.get('t', 0)) < 2):
        verdict = 'works_thin'

    top5 = [dict(cfg=x[0], IS_avgR=x[3]['avgR'], IS_n=x[3]['n'],
                 IS_t=x[3]['t']) for x in tradable[:5]]
    res = dict(
        concept='W0-02 day-open directional bias (gap / first-15m / both-agree), MARKET @09:30 close, 1/day',
        verdict=verdict,
        best_config=dict(signal=c['sig'], gap_filter_ATR_mult=c['gf'],
                         direction=c['d'], SL_pts=c['sl'], TP_pts=c['tp'],
                         trail_pts=c['trail'], time_exit_bars=c['tb']),
        IS=dict(avgR=rIS['avgR'], t=rIS['t'], n=rIS['n'],
                win_pct=stIS['win%'], PF=PFIS, exit_mix=stIS.get('exit_mix'),
                gap_stop_pct=stIS['gap_stop%'], net_pts=stIS['net_pts']),
        OOS=dict(avgR=rO.get('avgR'), t=rO.get('t'), n=rO.get('n'),
                 win_pct=stO['win%'], PF=stO['PF'], exit_mix=stO.get('exit_mix'),
                 gap_stop_pct=stO['gap_stop%'], net_pts=stO['net_pts']),
        attribution=attr, top5_IS=top5,
        placebo_IS=dict(mean_avgR=round(float(np.mean(plIS)), 3),
                        n=len(tdfIS), side_mix=round(side_mix, 2)),
        placebo_OOS=dict(mean_avgR=round(float(np.mean(plO)), 3), n=len(tdfO)),
        cost_sweep=dict(IS=sweep(tdfIS, c['sl']), OOS=sweep(tdfO, c['sl'])),
        variants_tried=variants_tried,
        wins_where='TBD (top5 + attribution)',
        loses_where='TBD',
        notes=('Trailing arm included; gap_stop% reported. Engine fills gap-through '
               'stops at bar OPEN (lesson AT: trailing stops over-credit on gap bars). '
               'Entry = 09:30 bar CLOSE (~09:35 wall); signal uses prev close + '
               '09:15/09:20/09:25 bars only. Time-only variant flats ~15:00 (66 bars).'))
    with open(OUT_JSON, 'w') as f:
        json.dump(res, f, indent=1, default=str)
    print(json.dumps(dict(verdict=verdict, best=c, IS=res['IS'],
                          OOS=res['OOS'], variants=variants_tried), indent=1, default=str))
    print('TOP5 IS:', json.dumps(top5, indent=1))
    print('placebo IS mean', res['placebo_IS'], 'OOS mean', res['placebo_OOS'])
    print('cost sweep', json.dumps(res['cost_sweep'], indent=1))
    return res


if __name__ == '__main__':
    run_all()
