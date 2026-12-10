"""W6-01: VWAP family, systematically (NIFTY 50 intraday, 5m).

Families (8 signal configs):
  S1 mr_k10      session-VWAP MR: fade extension>1.0*ATR, enter on return bar
  S2 mr_k15      same with 1.5*ATR
  S3 reclaim     cross-and-hold: 3 bars on one side of VWAP, close through -> trend
  S4 band_k1     fade touch of VWAP +/- 1*sigma band (close back inside)
  S5 band_k2     same with 2*sigma
  S6 anchor_mr   S1 rule vs VWAP anchored at prior-day close (open vs pclose test)
  S7 or_trend    OR30 breakout + same side of VWAP (confluence trend)
  S8 or_mr       S1 rule + price outside OR30 (confluence MR)
Risk: sl = w*ATR14, w in {1.0,1.5,2.0}; tp in {1R,2R,HTC}; side in {long,both}.
8*3*3*2 = 144 variants. MARKET entries via mirror loop self-tested EXACT vs honest_engine.
Proxy VWAP (cummean TP) on IS/OOS/OOS2 (volume all zero); true volume VWAP on VOLWINDOW.
"""
import sys, json
import numpy as np
import pandas as pd

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

SANDBOX = '/tmp/opencode_in'
LOT = 65

# ---------------- data ----------------

def load_direct(name):
    df = pd.read_pickle(f'{SANDBOX}/{name}.pkl')
    df = df.sort_index()
    df = df[~df.index.duplicated(keep='first')]
    return df

# ---------------- mirror simulator (per-trade sl/tp) ----------------
MIN = E._minutes if hasattr(E, '_minutes') else None

def _mins(idx):
    return idx.hour * 60 + idx.minute

def sim_mirror(df, signals, sl_map, tp_map):
    """signals: list[(ts,side)]. sl_map/tp_map: dict ts->pts (tp None => hold to flat).
    Same semantics as E.simulate: MARKET fill at signal bar CLOSE, stop-before-target,
    gap-through stop fills at bar OPEN, no profit exit on fill bar (j>entry_i always),
    force-flat at 15:15 close / session end."""
    o = df['open'].values; h = df['high'].values; l = df['low'].values
    c = df['close'].values; ts = df.index
    tpos = {t: i for i, t in enumerate(ts)}
    pos = {}
    for t, s in signals:
        if t in tpos and t not in pos:
            pos[t] = s
    m = np.array([t.hour * 60 + t.minute for t in ts])
    day = np.array([t.normalize() for t in ts])
    issig = np.zeros(len(ts), dtype=bool)
    sidea = np.zeros(len(ts), dtype=int)
    for t, s in pos.items():
        issig[tpos[t]] = True
        sidea[tpos[t]] = s
    trades = []
    n = len(df)
    i = 0
    while i < n:
        if (not False) and issig[i] and m[i] < E.NOENTRY_MIN and m[i] >= E.OPEN_MIN:
            t = ts[i]
            side = int(sidea[i])
            entry = float(c[i])
            sl_pts = float(sl_map[t])
            tp_pts = None if tp_map[t] is None else float(tp_map[t])
            sl = entry - side * sl_pts
            tgt = entry + side * tp_pts if tp_pts is not None else None
            entry_i, entry_t = i, t
            j = i + 1
            exited = False
            while j < n:
                if m[j] >= E.FLAT_MIN or day[j] != day[i]:
                    ex = float(c[j - 1]) if j - 1 > entry_i else entry
                    trades.append(E._close(side, entry, ex, entry_t, ts[j - 1], 'time',
                                           h, l, entry_i, j - 1, LOT, None))
                    exited = True
                    break
                bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
                stop = sl
                hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
                if hit_stop:
                    if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                        ex, how = bo, 'stop_gap'
                    else:
                        ex, how = stop, 'stop'
                    trades.append(E._close(side, entry, ex, entry_t, ts[j], how,
                                           h, l, entry_i, j, LOT, None))
                    exited = True
                    break
                if tgt is not None:
                    hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
                    if hit_tgt:
                        trades.append(E._close(side, entry, tgt, entry_t, ts[j], 'target',
                                               h, l, entry_i, j, LOT, None))
                        exited = True
                        break
                j += 1
            if not exited:
                trades.append(E._close(side, entry, float(c[n - 1]), entry_t, ts[n - 1],
                                       'time', h, l, entry_i, n - 1, LOT, None))
            i = j + 1
            continue
        i += 1
    tdf = pd.DataFrame(trades)
    return tdf, E.summarize(tdf, 0)

def self_test(df):
    rng = np.random.default_rng(7)
    idx = df.index
    cand = [t for t in idx if (t.hour * 60 + t.minute) < E.NOENTRY_MIN
            and (t.hour * 60 + t.minute) >= E.OPEN_MIN][:-10]
    picks = sorted(rng.choice(len(cand), size=200, replace=False))
    sigs = [(cand[k], 1 if k % 2 == 0 else -1) for k in picks]
    tdf1, s1 = E.simulate(df, sigs, 30.0, 60.0)
    slm = {t: 30.0 for t, _ in sigs}
    tpm = {t: 60.0 for t, _ in sigs}
    tdf2, s2 = sim_mirror(df, sigs, slm, tpm)
    assert len(tdf1) == len(tdf2), (len(tdf1), len(tdf2))
    assert abs(tdf1['net_pts'].sum() - tdf2['net_pts'].sum()) < 1e-6
    assert (tdf1['how'].values == tdf2['how'].values).all()
    assert abs(tdf1['exit'].values - tdf2['exit'].values).max() < 1e-9
    # also HTC + trail-free time path
    tdf3, _ = E.simulate(df, sigs, 25.0, None)
    tdf4, _ = sim_mirror(df, sigs, {t: 25.0 for t, _ in sigs},
                         {t: None for t, _ in sigs})
    assert len(tdf3) == len(tdf4) and abs(tdf3['net_pts'].sum() - tdf4['net_pts'].sum()) < 1e-6
    print('SELF-TEST EXACT: OK', len(tdf1), 'trades, net=', round(float(tdf1['net_pts'].sum()), 2))

# ---------------- features ----------------

def add_features(df, use_true_volume=False):
    out = df[['open', 'high', 'low', 'close']].copy().astype(float)
    tp = (out['high'] + out['low'] + out['close']) / 3.0
    out['tp'] = tp
    day = df.index.normalize()
    out['day'] = day
    # session counters
    sess_i = np.zeros(len(df), dtype=int)
    for d, g in out.groupby('day', sort=True).groups.items():
        ii = df.index.get_indexer_for(list(g))
        sess_i[ii] = np.arange(len(ii))
    out['sess_i'] = sess_i
    # proxy session VWAP = cummean TP
    out['vwap'] = tp.groupby(day).cumsum() / (sess_i + 1)
    # true volume VWAP
    if use_true_volume:
        v = df['volume'].astype(float).values
        # session cumsum
        s = pd.Series(v, index=df.index)
        cv = s.groupby(day).cumsum().values
        ctv = (tp.values * v)
        ctv = pd.Series(ctv, index=df.index).groupby(day).cumsum().values
        out['vwap'] = np.where(cv > 0, ctv / np.maximum(cv, 1e-9), out['vwap'].values)
    # anchored at prior day close
    closes = df['close']
    lastclose = closes.groupby(day).last()
    days = pd.DatetimeIndex(sorted(out['day'].unique()))
    pcmap = {d: (lastclose[days[k - 1]] if k > 0 else np.nan) for k, d in enumerate(days)}
    pc = out['day'].map(pcmap).astype(float).values
    cs = tp.groupby(day).cumsum().values
    cnt = sess_i + 1
    # anchored VWAP: prior-day close seeds the cumulative mean: (pc + cumsum TP)/(1+cnt)
    out['anchor'] = np.where(np.isnan(pc), out['vwap'].values, (np.where(np.isnan(pc), 0, pc) + cs) / (1 + cnt))
    # sigma: session expanding std of TP
    out['sigma'] = tp.groupby(day).transform(lambda s: s.expanding(min_periods=5).std())
    # ATR14 (global rolling TR mean)
    pc1 = closes.shift(1)
    tr = pd.concat([(out['high'] - out['low']),
                    (out['high'] - pc1).abs(), (out['low'] - pc1).abs()], axis=1).max(axis=1)
    out['atr'] = tr.rolling(14, min_periods=1).mean()
    # OR30 = first 6 bars
    g1 = out[out['sess_i'] < 6].groupby('day')
    out['orh'] = out['day'].map(g1['high'].max())
    out['orl'] = out['day'].map(g1['low'].min())
    out['mins'] = np.array([t.hour * 60 + t.minute for t in df.index])
    return out

def gen_signals(f, family):
    c, o = f['close'].values, f['open'].values
    lo, hi = f['low'].values, f['high'].values
    vw, an, sg = f['vwap'].values, f['anchor'].values, f['sigma'].values
    atr = f['atr'].values
    orh, orl = f['orh'].values, f['orl'].values
    si, mins = f['sess_i'].values, f['mins'].values
    ts = f.index
    sigs = []
    n = len(f)
    for i in range(3, n):
        if si[i] < 6 or mins[i] < 9 * 60 + 45 or mins[i] >= E.NOENTRY_MIN:
            continue
        if not (atr[i] > 0):
            continue
        side = 0
        if family == 'mr_k10':
            side = mr(c[i], o[i], vw[i], atr[i], 1.0)
        elif family == 'mr_k15':
            side = mr(c[i], o[i], vw[i], atr[i], 1.5)
        elif family == 'reclaim':
            if c[i] > vw[i] and c[i-1] < vw[i-1] and c[i-2] < vw[i-2] and c[i-3] < vw[i-3]:
                side = 1
            elif c[i] < vw[i] and c[i-1] > vw[i-1] and c[i-2] > vw[i-2] and c[i-3] > vw[i-3]:
                side = -1
        elif family in ('band_k1', 'band_k2'):
            k = 1.0 if family == 'band_k1' else 2.0
            if not (sg[i] > 0):
                continue
            up, dn = vw[i] + k * sg[i], vw[i] - k * sg[i]
            if hi[i] >= up and c[i] < up:
                side = -1
            elif lo[i] <= dn and c[i] > dn:
                side = 1
        elif family == 'anchor_mr':
            side = mr(c[i], o[i], an[i], atr[i], 1.0)
        elif family == 'or_trend':
            if c[i] > orh[i] and c[i] > vw[i]:
                side = 1
            elif c[i] < orl[i] and c[i] < vw[i]:
                side = -1
        elif family == 'or_mr':
            s = mr(c[i], o[i], vw[i], atr[i], 1.0)
            if s == 1 and c[i] < orl[i]:
                side = 1
            elif s == -1 and c[i] > orh[i]:
                side = -1
        if side:
            sigs.append((ts[i], side))
    return sigs

def mr(c, o, v, atr, k):
    if c < v and (v - c) > k * atr and c > o:
        return 1
    if c > v and (c - v) > k * atr and c < o:
        return -1
    return 0

def run_config(df, f, family, w, tpX, side_mode):
    sigs = gen_signals(f, family)
    if side_mode == 'long':
        sigs = [(t, s) for t, s in sigs if s == 1]
    if not sigs:
        return None, None, []
    atrmap = dict(zip(f.index, f['atr'].values))
    slm, tpm = {}, {}
    for t, s in sigs:
        sl = float(w * atrmap[t])
        if sl <= 0 or not np.isfinite(sl):
            continue
        slm[t] = sl
        tpm[t] = None if tpX == 'htc' else sl * (1.0 if tpX == '1R' else 2.0)
    sigs2 = [(t, s) for t, s in sigs if t in slm]
    if not sigs2:
        return None, None, []
    tdf, stats = sim_mirror(df, sigs2, slm, tpm)
    return tdf, stats, sigs2

def brief(stats):
    return {k: stats.get(k) for k in ('n', 'win%', 'net_pts', 'mean_pts', 'PF', 't', 'gap_stop%')}

def cost_sweep(tdf):
    g = float(tdf['gross_pts'].sum()); co = float(tdf['cost_pts'].sum())
    out = {}
    for m in (0, 0.5, 1.0, 1.5, 2.0):
        out[f'cost_x{m}'] = round(g - m * co, 1)
    be = g / co if co > 0 else None
    return {'sweep_net_pts': out, 'breakeven_cost_mult': round(be, 2) if be else None,
            'base_cost_pts_per_trade': round(co / len(tdf), 2)}

def attrib(tdf):
    d = {}
    if tdf is None or len(tdf) == 0:
        return d
    t = tdf.copy()
    t['side_s'] = t['side'].map({1: 'long', -1: 'short'})
    for s, g in t.groupby('side_s'):
        d[s] = {'n': int(len(g)), 'net_pts': round(float(g['net_pts'].sum()), 1)}
    hh = pd.to_datetime(t['t_in']).dt.hour
    for lab, m in (('AM', hh < 12), ('PM', hh >= 12)):
        d[lab] = {'n': int(m.sum()), 'net_pts': round(float(t.loc[m, 'net_pts'].sum()), 1)}
    bm = pd.to_datetime(t['t_in']).dt.to_period('M').astype(str)
    mg = t.groupby(bm)['net_pts'].sum()
    if len(mg):
        d['best_month'] = {'m': str(mg.idxmax()), 'net': round(float(mg.max()), 1)}
        d['worst_month'] = {'m': str(mg.idxmin()), 'net': round(float(mg.min()), 1)}
    return d

def main():
    fams = ['mr_k10', 'mr_k15', 'reclaim', 'band_k1', 'band_k2', 'anchor_mr', 'or_trend', 'or_mr']
    Ws = [1.0, 1.5, 2.0]
    TPs = ['1R', '2R', 'htc']
    SIDES = ['long', 'both']
    variants = [(a, w, t, s) for a in fams for w in Ws for t in TPs for s in SIDES]
    print('variants:', len(variants), flush=True)

    IS = load_direct('nifty_5m_IS')[['open', 'high', 'low', 'close']]
    OOS = load_direct('nifty_5m_OOS')[['open', 'high', 'low', 'close']]
    OOS2 = load_direct('nifty_5m_OOS2')[['open', 'high', 'low', 'close']]
    VOL = load_direct('nifty_5m_VOLWINDOW')
    VOLohlc = VOL[['open', 'high', 'low', 'close']]
    self_test(IS)

    fIS = add_features(IS); fOOS = add_features(OOS); fOOS2 = add_features(OOS2)
    fVOLp = add_features(VOLohlc, False); fVOLt = add_features(VOL, True)

    # full sweep on IS (proxy)
    rows = []
    cache = {}
    for (fam, w, tpx, sm) in variants:
        tdf, st, sigs = run_config(IS, fIS, fam, w, tpx, sm)
        if tdf is None:
            rows.append({'fam': fam, 'w': w, 'tp': tpx, 'side': sm, 'n': 0,
                         'net': 0, 't': 0.0})
            cache[(fam, w, tpx, sm)] = None
            continue
        rows.append({'fam': fam, 'w': w, 'tp': tpx, 'side': sm, 'n': st['n'],
                     'net': st['net_pts'], 't': st['t'], 'win': st['win%'], 'PF': st['PF']})
        cache[(fam, w, tpx, sm)] = (tdf, st)
    cand = [r for r in rows if r['n'] >= 30]
    cand.sort(key=lambda r: r['net'], reverse=True)
    best = cand[0]
    print('BEST-IS:', best, flush=True)
    key = (best['fam'], best['w'], best['tp'], best['side'])
    tdfIS, stIS = cache[key]

    # best on OOS / OOS2
    tdfOOS, stOOS, _ = run_config(OOS, fOOS, *key)
    tdfOOS2, stOOS2, _ = run_config(OOS2, fOOS2, *key)
    print('OOS:', brief(stOOS), 'OOS2:', brief(stOOS2), flush=True)

    # VOLWINDOW: best + top5 IS, both modes
    top5 = cand[:5]
    vol = {}
    for r in top5:
        k = (r['fam'], r['w'], r['tp'], r['side'])
        tT, sT, _ = run_config(VOLohlc, fVOLt, *k)
        tP, sP, _ = run_config(VOLohlc, fVOLp, *k)
        lab = f"{k[0]}/w{k[1]}/{k[2]}/{k[3]}"
        vol[lab] = {'true_volume': brief(sT), 'proxy': brief(sP)}
    print('VOL done', flush=True)

    # best-of-search null: 144 placebo variants on IS, matched n/side/risk of best
    bn = stIS['n']
    side_mix = float((tdfIS['side'] == 1).mean())
    rng = np.random.default_rng(1)
    # per-trade sl for placebo: w*ATR at random bar; tp rule mirrors best
    idx = fIS.index; mIS = fIS['mins'].values
    ok = np.where((mIS >= 9 * 60 + 45) & (mIS < E.NOENTRY_MIN))[0]
    atrv = fIS['atr'].values
    null_nets = []
    for rep in range(144):
        picks = np.sort(rng.choice(ok, size=min(bn, len(ok)), replace=False))
        ss = [(idx[k], 1 if rng.random() < side_mix else -1) for k in picks]
        slm, tpm = {}, {}
        for t, s in ss:
            sl = float(best['w'] * atrv[fIS.index.get_loc(t)])
            slm[t] = sl
            tpm[t] = None if best['tp'] == 'htc' else sl * (1.0 if best['tp'] == '1R' else 2.0)
        _, st = sim_mirror(IS, ss, slm, tpm)
        null_nets.append(st['net_pts'])
    null_nets = np.array(null_nets)
    bon = {'reps': 144, 'matched_n': bn, 'side_mix': round(side_mix, 3),
           'mean_net': round(float(null_nets.mean()), 1),
           'max_net': round(float(null_nets.max()), 1),
           'p5_net': round(float(np.percentile(null_nets, 5)), 1),
           'p95_net': round(float(np.percentile(null_nets, 95)), 1),
           'best_IS_net': best['net'],
           'beats_null': bool(best['net'] > float(null_nets.max()))}

    # placebo (avgR, engine-style fixed risk) for best's typical risk
    typ_sl = float((tdfIS['exit'] - tdfIS['entry']).abs().mean()) if len(tdfIS) else 30.0
    typ_sl = round(typ_sl, 1)
    pl = E.placebo(IS, bn, side_mix, typ_sl,
                   typ_sl * (1.0 if best['tp'] == '1R' else 2.0), seed=0, reps=20)
    placebo = {'reps': 20, 'sl_pts': typ_sl, 'mean_avgR': round(float(np.mean(pl)), 3),
               'max_avgR': round(float(np.max(pl)), 3)}

    res = {
        'concept': 'W6-01 VWAP family: MR fade / reclaim trend / band fade / anchored / OR confluence (MARKET, ATR stops)',
        'verdict': 'FAIL' if not (stIS['net_pts'] > 0 and stOOS['net_pts'] > 0) else 'PASS',
        'best_config': {'fam': key[0], 'atr_w': key[1], 'tp': key[2], 'side': key[3]},
        'IS': {**brief(stIS), 'exit_mix': stIS.get('exit_mix'), 'same_bar_exit%': stIS.get('same_bar_exit%')},
        'OOS': {**brief(stOOS), 'exit_mix': stOOS.get('exit_mix'), 'same_bar_exit%': stOOS.get('same_bar_exit%')},
        'OOS2': {**brief(stOOS2), 'exit_mix': stOOS2.get('exit_mix'), 'same_bar_exit%': stOOS2.get('same_bar_exit%')},
        'volwindow': vol,
        'variants_table': sorted(rows, key=lambda r: r['net'], reverse=True)[:30],
        'placebo': placebo,
        'cost_sweep': {'IS': cost_sweep(tdfIS), 'OOS': cost_sweep(tdfOOS), 'OOS2': cost_sweep(tdfOOS2)},
        'best_of_search_null': bon,
        'variants_tried': len(variants),
        'wins_where': attrib(tdfIS),
        'loses_where': attrib(tdfOOS),
        'notes': ('Proxy VWAP=cummean(TP) reset daily (IS/OOS/OOS2 volume all zero). '
                  'Mirror loop self-tested EXACT vs honest_engine (fixed-risk nets, exit mix, exits). '
                  'Primary metric NET POINTS at fixed ATR-risk. OOS2=2017-2021 third regime.'),
    }
    with open(f'{SANDBOX}/agent_W601_result.json', 'w') as fh:
        json.dump(res, fh, indent=1, default=str)
    print('VERDICT:', res['verdict'], '| IS', stIS['net_pts'], '| OOS', stOOS['net_pts'], '| OOS2', stOOS2['net_pts'])
    print('NULL:', bon)

if __name__ == '__main__':
    main()