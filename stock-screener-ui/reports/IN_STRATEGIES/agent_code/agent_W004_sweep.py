"""W0-04: liquidity-sweep + reclaim, MARKET entries only (engine E.simulate).

Setup: sweep of prior-day high/low (or session high/low after 11:00),
then a bar CLOSES back inside within N bars -> enter at reclaim CLOSE,
fading the sweep. SL at sweep extreme +/- buffer, TP = R_mult * risk,
time cap 20 bars. One position at a time.

Per-trade risk varies (sweep-extreme distance), so each signal is filled
with its own (sl_pts, tp_pts) via E.simulate on the day slice; sequential
outer loop enforces one-position (same skip-overlap semantics as engine).
All fills (stop-before-target, gap-stop@open, no profit on fill bar,
flat 15:15 / no entries after 15:00) come from the engine.
"""
import sys, json, itertools, time
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E
import numpy as np
import pandas as pd

TF = '5m'
TIME_CAP = 20

def add_ctx(df):
    out = df.copy()
    d = df.index.date
    dates = pd.DatetimeIndex(df.index.date)
    day_hi = df['high'].groupby(dates).transform('max')
    day_lo = df['low'].groupby(dates).transform('min')
    # prior-day high/low mapped per bar (no look-ahead: shift by date)
    uniq = pd.Series(df.index.date).drop_duplicates().sort_values().tolist()
    dh = df['high'].groupby(dates).max()
    dl = df['low'].groupby(dates).min()
    dh.index = pd.DatetimeIndex(dh.index); dl.index = pd.DatetimeIndex(dl.index)
    pdh = dh.shift(1); pdl = dl.shift(1)
    out['pdh'] = dates.map(lambda x: pdh.get(pd.Timestamp(x), np.nan)).astype(float).values
    out['pdl'] = dates.map(lambda x: pdl.get(pd.Timestamp(x), np.nan)).astype(float).values
    # session running extreme BEFORE current bar (shifted expanding)
    g = df.groupby(dates, sort=False)
    out['sess_hi_prior'] = g['high'].cummax().shift(1).values  # NaN on first bar
    out['sess_lo_prior'] = g['low'].cummin().shift(1).values
    # ATR(14) SMA of TR on 5m
    pc = df['close'].shift(1)
    tr = pd.concat([(df['high']-df['low']).abs(), (df['high']-pc).abs(),
                    (df['low']-pc).abs()], axis=1).max(axis=1)
    out['atr'] = tr.rolling(14, min_periods=14).mean().values
    out['day'] = dates
    return out

def gen_signals(ctx, level_src, pen_mult, N, long_only):
    """Return list of (ts, side, sl_dist) with sl_dist = extreme distance + buffer added later."""
    o = ctx['open'].values; h = ctx['high'].values; l = ctx['low'].values
    c = ctx['close'].values; ts = ctx.index
    mins = ts.hour*60 + ts.minute
    if level_src == 'PD':
        lvl_hi = ctx['pdh'].values; lvl_lo = ctx['pdl'].values
        ok = ~(np.isnan(lvl_hi) | np.isnan(lvl_lo))
    else:
        lvl_hi = ctx['sess_hi_prior'].values; lvl_lo = ctx['sess_lo_prior'].values
        ok = ~(np.isnan(lvl_hi) | np.isnan(lvl_lo)) & (mins.values >= 11*60)
    atr = ctx['atr'].values
    days = ctx['day'].values
    sigs = []
    pend = None  # (side, extreme, deadline_idx, level)
    cur_day = None
    n = len(ctx)
    for i in range(n):
        if days[i] != cur_day:
            cur_day = days[i]; pend = None
        if not ok[i] or np.isnan(atr[i]) or atr[i] <= 0:
            continue
        lh, ll = lvl_hi[i], lvl_lo[i]
        # check pending reclaim first (before new sweep on same bar)
        if pend is not None:
            side, extreme, deadline, lvl = pend
            if i > deadline:
                pend = None
            else:
                if side == -1:  # upside sweep, waiting close back below lvl
                    extreme = max(extreme, h[i])
                    if c[i] < lvl:
                        sigs.append((ts[i], -1, extreme - c[i], lvl))
                        pend = None
                        continue
                    pend = (side, extreme, deadline, lvl)
                else:
                    extreme = min(extreme, l[i])
                    if c[i] > lvl:
                        sigs.append((ts[i], +1, c[i] - extreme, lvl))
                        pend = None
                        continue
                    pend = (side, extreme, deadline, lvl)
                if pend is None:
                    pass
        # new sweep detection (only if no pending on that side; one pend slot: skip if pending)
        if pend is not None:
            continue
        pen = pen_mult * atr[i] if pen_mult else 0.0
        sw_up = h[i] > lh + pen
        sw_dn = l[i] < ll - pen
        if sw_up and not sw_dn:
            if long_only: continue
            pend = (-1, h[i], i + N, lh)
        elif sw_dn and not sw_up:
            pend = (+1, l[i], i + N, ll)
        elif sw_up and sw_dn:
            continue  # ambiguous outside bar both ways -> skip
    return sigs

def run_config(df, ctx, day_slices, cfg):
    sigs = gen_signals(ctx, cfg['level'], cfg['pen'], cfg['N'], cfg['long_only'])
    trades = []
    busy_until = None
    skipped = 0
    for (t, side, dist, lvl) in sigs:
        if busy_until is not None and t <= busy_until:
            skipped += 1
            continue
        if cfg['long_only'] and side < 0:
            continue
        sl = dist + cfg['buf']
        if sl <= 0 or np.isnan(sl):
            continue
        tp = cfg['R'] * sl
        day = t.date()
        dsl = day_slices.get(day)
        if dsl is None or len(dsl) == 0:
            continue
        tdf, _ = E.simulate(dsl, [(t, side)], sl, tp_pts=tp, time_exit_bars=TIME_CAP)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_dist'] = sl
        tr['R'] = tr['net_pts'] / sl
        trades.append(tr)
        busy_until = tr['t_out']
    tdf = pd.DataFrame(trades)
    return tdf, sigs, skipped

def summarize_R(tdf):
    if tdf is None or len(tdf) == 0:
        return {"n": 0, "avgR": 0.0, "t": 0.0, "win%": 0.0, "PF": 0.0,
                "net_pts": 0.0, "exit_mix": {}, "gap_stop%": 0.0}
    r = tdf['R'].values; net = tdf['net_pts'].values
    n = len(r)
    t = float(r.mean()/(r.std(ddof=1)/np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp/gl) if gl > 0 else (float('inf') if gp > 0 else 0.0)
    gap = int((tdf['how'] == 'stop_gap').sum())
    return {"n": n, "avgR": round(float(r.mean()), 4), "t": round(t, 2),
            "win%": round(100*float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf != float('inf') else 'inf',
            "net_pts": round(float(net.sum()), 1),
            "mean_R": round(float(r.mean()), 4),
            "exit_mix": {k: int(v) for k, v in tdf['how'].value_counts().items()},
            "gap_stop%": round(100*gap/n, 1),
            "med_sl_pts": round(float(tdf['sl_dist'].median()), 1)}

GRID = [dict(level=l, pen=p, N=n_, buf=b, R=rr, long_only=lo)
        for l in ('PD', 'SESS11') for p in (0.0, 0.25) for n_ in (2, 4)
        for b in (0.0, 5.0) for rr in (1.5, 2.0, 3.0) for lo in (False, True)]
assert len(GRID) == 96, len(GRID)

def main():
    t0 = time.time()
    out = {}
    results = {}
    for which in ('IS', 'OOS'):
        df = E.load(which)
        df = E.resample(df, TF)
        ctx = add_ctx(df)
        day_slices = {d: g for d, g in df.groupby(df.index.date)}
        rows = []
        for cfg in GRID:
            tdf, sigs, skipped = run_config(df, ctx, day_slices, cfg)
            s = summarize_R(tdf)
            s['cfg'] = cfg
            rows.append(s)
        results[which] = (rows, df, ctx)
    is_rows, is_df, is_ctx = results['IS']
    oos_rows, oos_df, oos_ctx = results['OOS']
    # select best IS: avgR with n>=30
    elig = [r for r in is_rows if r['n'] >= 30]
    elig.sort(key=lambda r: r['avgR'], reverse=True)
    best = elig[0]
    bcfg = best['cfg']
    # find matching OOS row
    def match(rows, cfg):
        for r in rows:
            if r['cfg'] == cfg: return r
        return None
    boos = match(oos_rows, bcfg)
    # rebuild best-config trades for detail (IS + OOS)
    day_is = {d: g for d, g in is_df.groupby(is_df.index.date)}
    day_oos = {d: g for d, g in oos_df.groupby(oos_df.index.date)}
    tdf_is, _, _ = run_config(is_df, is_ctx, day_is, bcfg)
    tdf_oos, _, _ = run_config(oos_df, oos_ctx, day_oos, bcfg)
    # attribution: mean avgR by toggle level (IS)
    def grp(rows, key):
        g = {}
        for r in rows:
            g.setdefault(str(r['cfg'][key]), []).append(r['avgR'])
        return {k: round(float(np.mean(v)), 4) for k, v in g.items()}
    attribution = {
        'IS_by_level': grp(is_rows, 'level'),
        'IS_by_pen': grp(is_rows, 'pen'),
        'IS_by_N': grp(is_rows, 'N'),
        'IS_by_buf': grp(is_rows, 'buf'),
        'IS_by_R': grp(is_rows, 'R'),
        'IS_by_longonly': grp(is_rows, 'long_only'),
        'OOS_by_level': grp(oos_rows, 'level'),
        'OOS_by_longonly': grp(oos_rows, 'long_only'),
        'IS_all_avgR_median': round(float(np.median([r['avgR'] for r in is_rows])), 4),
        'OOS_all_avgR_median': round(float(np.median([r['avgR'] for r in oos_rows])), 4),
        'IS_n_pos_avgR': sum(1 for r in is_rows if r['avgR'] > 0),
        'OOS_n_pos_avgR': sum(1 for r in oos_rows if r['avgR'] > 0),
    }
    # placebo matched-frequency on best-config med sl/tp
    def placebo_block(df, tdf):
        n = len(tdf)
        if n == 0: return {'mean_avgR': 0.0, 'reps': []}
        sl = float(tdf['sl_dist'].median())
        tp = 2.0 * sl
        sides = tdf['side'].values
        pmix = float((sides > 0).mean())
        avgs = E.placebo(df, n, side_mix=pmix, sl_pts=sl, tp_pts=tp, seed=7, reps=20)
        return {'mean_avgR': round(float(np.mean(avgs)), 4),
                'max_avgR': round(float(np.max(avgs)), 4), 'reps': [round(float(x), 4) for x in avgs]}
    pl_is = placebo_block(is_df, tdf_is)
    pl_oos = placebo_block(oos_df, tdf_oos)
    # cost sweep: arithmetic (exits are price-level based, cost-independent)
    def cost_sweep(tdf):
        if len(tdf) == 0: return {}
        gross = tdf['gross_pts'].values; cost = tdf['cost_pts'].values; sl = tdf['sl_dist'].values
        o = {}
        for m in (0, 0.5, 1, 2, 3, 4):
            r = (gross - m*cost)/sl
            o[f'cost_x{m}'] = round(float(r.mean()), 4)
        tot_g = float((gross/sl).sum()); tot_c = float((cost/sl).sum())
        o['breakeven_mult'] = round(tot_g/tot_c, 2) if tot_c > 0 else None
        return o
    cs_is = cost_sweep(tdf_is); cs_oos = cost_sweep(tdf_oos)
    # wins/loses where: yearly + side breakdown of best config
    def breakdown(tdf, tag):
        if len(tdf) == 0: return {}
        tdf = tdf.copy(); tdf['yr'] = pd.DatetimeIndex(tdf['t_in']).year
        y = tdf.groupby('yr').apply(lambda g: pd.Series({
            'n': len(g), 'avgR': round(float(g['R'].mean()), 3),
            'net_pts': round(float(g['net_pts'].sum()), 1)}), include_groups=False).to_dict('index')
        s = tdf.groupby(tdf['side'].map({1: 'LONG', -1: 'SHORT'})).apply(
            lambda g: pd.Series({'n': len(g), 'avgR': round(float(g['R'].mean()), 3)}),
            include_groups=False).to_dict('index')
        return {'by_year': y, 'by_side': s}
    verdict = 'PASS' if (best['avgR'] > 0 and boos['avgR'] > 0) else 'FAIL'
    res = {
        'concept': 'W0-04 liquidity-sweep + reclaim (PDH/PDL + session-level variants), MARKET at reclaim close, SL sweep extreme+buf, TP R-mult, 20-bar cap',
        'verdict': verdict,
        'best_config': bcfg,
        'IS': best, 'OOS': boos,
        'attribution': attribution,
        'placebo_IS': pl_is, 'placebo_OOS': pl_oos,
        'cost_sweep': {'IS': cs_is, 'OOS': cs_oos},
        'variants_tried': len(GRID),
        'wins_where': breakdown(pd.concat([tdf_is, tdf_oos]), 'all') if len(tdf_is)+len(tdf_oos) else {},
        'loses_where': {'IS_months_neg_note': 'see by_year', 'OOS_note': 'see by_year'},
        'notes': ('Per-trade risk via engine simulate on day slice w/ own sl/tp; '
                  'one-position outer loop. PDH/PDL = prior calendar-day high/low. '
                  f'Total wall {time.time()-t0:.0f}s.'),
    }
    # strip cfg dicts inside IS/OOS for json cleanliness (keep best full)
    with open('/tmp/opencode_in/agent_W004_result.json', 'w') as f:
        json.dump(res, f, indent=1, default=str)
    print('BEST IS :', json.dumps(best, default=str))
    print('BEST OOS:', json.dumps(boos, default=str))
    print('ATTRIB  :', json.dumps(attribution))
    print('PLACEBO IS/OOS means:', pl_is['mean_avgR'], pl_oos['mean_avgR'])
    print('COST IS :', cs_is, ' OOS:', cs_oos)
    print('verdict:', verdict, f'variants={len(GRID)} wall={time.time()-t0:.0f}s')

if __name__ == '__main__':
    main()
