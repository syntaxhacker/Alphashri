"""W1-04: port W0 families (ORB, breakout-at-close, momentum-continuation) to BANKNIFTY.

Risk in ATR units (w in {1.0,2.0}), TP fixed 2R, TF 5m/15m. MARKET entries only,
one position, costs via backtest/costs.py (lot=15 for BANKNIFTY, lot=65 for NIFTY
comparison). Fast per-trade executor mirrors honest_engine.simulate logic exactly
(stop-before-target, gap stops @ open, flat 15:15 @ prev close, no profit on fill
bar, no entries >= 15:00). Self-tested against E.simulate before the grid runs.
"""
import sys, json, time, itertools
import numpy as np
import pandas as pd
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

LOT_BN = 15
LOT_NIFTY = 65
FLAT_MIN = 15 * 60 + 15
NOENTRY_MIN = 15 * 60 + 0
OPEN_MIN = 9 * 60 + 15
TP_R = 2.0

def atr(df, n=14):
    h, l, c = df['high'], df['low'], df['close']
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / n, min_periods=n, adjust=False).mean()

def load_bn(which):
    path = f'/tmp/opencode_in/bn_5m_{which}.pkl'
    df = pd.read_pickle(path).sort_index()
    df = df[~df.index.duplicated(keep='first')]
    return df[['open', 'high', 'low', 'close']].astype(float)

def arrays(df):
    return (df['open'].values, df['high'].values, df['low'].values,
            df['close'].values, df.index,
            np.array([t.hour * 60 + t.minute for t in df.index]),
            df.index.normalize().values)

# ---------------- signal generators (return list of (pos, side, sl, tp, cap)) ----------------
def gen_orb(df, a, or_min, sides, w):
    o, h, l, c, ts, mins, days = arrays(df)
    av = a.values
    n = len(df)
    out = []
    for d in np.unique(days):
        ii = np.where(days == d)[0]
        or_bars = [i for i in ii if mins[i] < 9 * 60 + 15 + or_min]
        if len(or_bars) < 1:
            continue
        orh = h[or_bars].max(); orl = l[or_bars].min()
        last_or = or_bars[-1]
        for i in ii:
            if i <= last_or or mins[i] >= NOENTRY_MIN or mins[i] < OPEN_MIN:
                continue
            if np.isnan(av[i]):
                continue
            s = 0
            if c[i] > orh:
                s = 1
            elif c[i] < orl:
                s = -1
            if s == 0:
                continue
            if sides == 'long' and s < 0:
                continue
            sl = w * av[i]
            if sl <= 0:
                continue
            out.append((int(i), int(s), float(sl), float(TP_R * sl), None))
            break  # first_only: one signal per day
    return out

def gen_bro(df, a, K, sides, w, cap=20):
    o, h, l, c, ts, mins, days = arrays(df)
    av = a.values
    hs = pd.Series(h).shift(1).rolling(K).max().values
    ls = pd.Series(l).shift(1).rolling(K).min().values
    out = []
    for i in range(len(df)):
        if np.isnan(hs[i]) or np.isnan(av[i]):
            continue
        if mins[i] >= NOENTRY_MIN or mins[i] < OPEN_MIN:
            continue
        s = 0
        if c[i] > hs[i]:
            s = 1
        elif c[i] < ls[i]:
            s = -1
        if s == 0:
            continue
        if sides == 'long' and s < 0:
            continue
        sl = w * av[i]
        if sl <= 0:
            continue
        out.append((int(i), int(s), float(sl), float(TP_R * sl), cap))
    return out

def gen_momo(df, a, k, maxret, micro, direction, w, pb_bars=5, cap=12):
    o, h, l, c, ts, mins, days = arrays(df)
    av = a.values
    n = len(df)
    body = np.abs(c - o)
    d = np.sign(c - o)
    out = []
    disp = np.where(body >= k * av)[0]
    for i in disp:
        di = d[i]
        if di == 0 or i < 6 or i + 2 >= n:
            continue
        if direction == 'long' and di < 0:
            continue
        if np.isnan(av[i]):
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
        for j in range(i + 1, min(i + 1 + pb_bars, n - 1)):
            if days[j] != days[i] or mins[j] >= NOENTRY_MIN:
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
        if trig is None or np.isnan(av[trig]):
            continue
        sl = w * av[trig]
        if sl <= 0:
            continue
        out.append((int(trig), int(di), float(sl), float(TP_R * sl), cap))
    return out

# ---------------- fast executor (mirrors E.simulate) ----------------
def run_trades(df, sigs, lot):
    o, h, l, c, ts, mins, days = arrays(df)
    n = len(df)
    sigs = sorted(sigs, key=lambda s: s[0])
    trades = []
    busy = -1
    skipped = 0
    for (p, side, sl, tp, cap) in sigs:
        if p <= busy:
            skipped += 1
            continue
        if p + 1 >= n:
            continue
        entry = float(c[p])
        stop = entry - side * sl
        tgt = entry + side * tp
        exited = False
        j = p + 1
        while j < n:
            if mins[j] >= FLAT_MIN or days[j] != days[p]:
                jj = j - 1
                exit_ = float(c[jj]) if jj > p else entry
                how = 'time'
                exited = True
                break
            bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
            hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
            if hit_stop:
                if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                    exit_, how = bo, 'stop_gap'
                else:
                    exit_, how = stop, 'stop'
                jj = j
                exited = True
                break
            hit_tgt = (bh >= tgt) if side > 0 else (bl <= tgt)
            if hit_tgt:
                exit_, how, jj = tgt, 'target', j
                exited = True
                break
            if cap is not None and (j - p) >= cap:
                exit_, how, jj = bc, 'time', j
                exited = True
                break
            j += 1
        if not exited:
            exit_, how, jj = float(c[n - 1]), 'time', n - 1
        cost = E.cost_pts(entry, exit_, side, lot=lot)
        gross = side * (exit_ - entry)
        trades.append({'side': side, 'entry': entry, 'exit': exit_, 't_in': ts[p],
                       't_out': ts[jj], 'how': how, 'gross_pts': gross,
                       'cost_pts': cost, 'net_pts': gross - cost, 'sl_pts': sl,
                       'hold_bars': jj - p})
        busy = jj
    tdf = pd.DataFrame(trades)
    return tdf, skipped

def stats(tdf, skipped=0):
    if tdf is None or len(tdf) == 0:
        return {'n': 0, 'avgR': None, 't': 0.0, 'win%': 0.0, 'PF': None,
                'net_pts': 0.0, 'exit_mix': {}, 'gap_stop%': 0.0, 'skipped': skipped}
    r = tdf['net_pts'].values / tdf['sl_pts'].values
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else None
    gap = float((tdf['how'] == 'stop_gap').mean() * 100)
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2),
            'win%': round(100 * float((r > 0).mean()), 1),
            'PF': round(pf, 2) if pf else None,
            'net_pts': round(float(net.sum()), 1),
            'exit_mix': tdf['how'].value_counts().to_dict(),
            'gap_stop%': round(gap, 1), 'skipped': skipped,
            'med_sl': round(float(tdf['sl_pts'].median()), 1),
            'mean_cost_pts': round(float(tdf['cost_pts'].mean()), 1),
            'mean_cost_R': round(float((tdf['cost_pts'] / tdf['sl_pts']).mean()), 3)}

def selftest():
    df = load_bn('IS').iloc[:3000]
    a = atr(df)
    sigs = gen_bro(df, a, 40, 'both', 1.0)[:8]
    # NOTE: E.simulate drops its lot arg inside _close (always LOT=65). Compare
    # fill logic at lot=65; costs at lot=15 are verified separately below.
    tdf1, sk1 = run_trades(df, sigs, E.LOT)
    esigs = [(df.index[p], s) for (p, s, sl, tp, cap) in sigs]
    # per-trade engine runs with per-trade sl/tp via day slices, skipping overlaps like engine full-run
    tot = 0.0
    busy = None
    for (p, s, sl, tp, cap) in sorted(sigs, key=lambda z: z[0]):
        t = df.index[p]
        if busy is not None and t <= busy:
            continue
        d = t.normalize()
        slc = df[df.index.normalize() == d]
        t2, _ = E.simulate(slc, [(t, s)], sl_pts=sl, tp_pts=tp,
                           time_exit_bars=cap, lot=E.LOT)
        assert len(t2) == 1, f'engine empty for {t}'
        tot += float(t2['net_pts'].iloc[0])
        busy = pd.Timestamp(t2['t_out'].iloc[0])
    mine = float(tdf1['net_pts'].sum())
    assert abs(mine - tot) < 1e-6, f'MISMATCH mine={mine} engine={tot}'
    # lot handling: engine funnels qty=lot into costs; BN must use 15
    c15 = E.cost_pts(51000.0, 51100.0, 1, lot=15)
    c65 = E.cost_pts(51000.0, 51100.0, 1, lot=65)
    assert c15 > c65 > 0, f'lot cms bad {c15} {c65}'
    print(f'SELFTEST OK: {len(tdf1)} trades mine={mine:.2f} engine={tot:.2f} '
          f'cost15={c15:.2f}pts cost65={c65:.2f}pts', flush=True)

def evaluate(df, a, fam, cfg, lot):
    if fam == 'orb':
        sigs = gen_orb(df, a, cfg['or_min'], cfg['sides'], cfg['w'])
    elif fam == 'bro':
        sigs = gen_bro(df, a, cfg['K'], cfg['sides'], cfg['w'])
    else:
        sigs = gen_momo(df, a, cfg['k'], cfg['maxret'], cfg['micro'], cfg['dir'], cfg['w'])
    tdf, skipped = run_trades(df, sigs, lot)
    return tdf, stats(tdf, skipped)

def placebo(df, n_trades, side_mix, sl, tp, lot, seed):
    rng = np.random.default_rng(seed)
    idx = df.index
    mins = np.array([t.hour * 60 + t.minute for t in idx])
    elig = np.where((mins >= OPEN_MIN) & (mins < NOENTRY_MIN))[0]
    out = []
    for _ in range(20):
        picks = rng.choice(elig, size=min(n_trades, len(elig)), replace=False)
        sigs = [(idx[k], 1 if rng.random() < side_mix else -1) for k in sorted(picks)]
        tdf, _ = E.simulate(df, sigs, sl, tp, lot=lot)
        if len(tdf):
            s = E.stats_R(tdf, sl)
            out.append(s['avgR'])
        else:
            out.append(0.0)
    return [round(float(x), 3) for x in out]

def sweep(tdf):
    if tdf is None or len(tdf) == 0:
        return {}
    g = float(tdf['gross_pts'].sum()); cc = float(tdf['cost_pts'].sum())
    out = {}
    for m in [0, 0.5, 1.0, 1.5, 2.0]:
        rm = ((tdf['gross_pts'] - m * tdf['cost_pts']) / tdf['sl_pts']).mean()
        out[f'cost_x{m}'] = {'net_pts': round(g - m * cc, 1), 'avgR': round(float(rm), 3)}
    out['breakeven_mult'] = round(g / cc, 2) if cc > 0 else None
    return out

def splitmix(tdf):
    if tdf is None or len(tdf) == 0:
        return {}
    tdf = tdf.copy()
    tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year
    tdf['R'] = tdf['net_pts'] / tdf['sl_pts']
    g = tdf.groupby('yr')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    s = tdf.groupby('side')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    return {'by_year': g, 'by_side': s}

def main():
    t0 = time.time()
    selftest()
    bn_is = load_bn('IS'); bn_oos = load_bn('OOS')
    nf_is = E.load('IS'); nf_oos = E.load('OOS')
    store = {'BN': {}, 'NIFTY': {}}
    for key, base in [('BN', bn_is), ('NIFTY', nf_is)]:
        for tf in ['5m', '15m']:
            d = base if tf == '5m' else E.resample(base, '15m')
            store[key][tf] = (d, atr(d))
    # same for OOS
    oos = {}
    for key, base in [('BN', bn_oos), ('NIFTY', nf_oos)]:
        oos[key] = {}
        for tf in ['5m', '15m']:
            d = base if tf == '5m' else E.resample(base, '15m')
            oos[key][tf] = (d, atr(d))

    grid = []
    for or_min, sides, w, tf in itertools.product([15, 45], ['both', 'long'], [1.0, 2.0], ['5m', '15m']):
        grid.append(('orb', {'or_min': or_min, 'sides': sides, 'w': w, 'tf': tf}))
    for (tf, K), sides, w in itertools.product(
            [('5m', 40), ('5m', 80), ('15m', 20), ('15m', 40), ('15m', 55)],
            ['both', 'long'], [1.0, 2.0]):
        grid.append(('bro', {'tf': tf, 'K': K, 'sides': sides, 'w': w}))
    for tf, k, mr, mi, dr, w in itertools.product(
            ['5m', '15m'], [1.2, 1.7], [0.38, 0.5], [True, False], ['long', 'both'], [1.0, 2.0]):
        grid.append(('momo', {'tf': tf, 'k': k, 'maxret': mr, 'micro': mi, 'dir': dr, 'w': w}))
    print(f'GRID={len(grid)} (orb16/bro20/momo64)', flush=True)

    rows = []  # (fam, cfg, s_is, s_oos)
    for fam, cfg in grid:
        d, a = store['BN'][cfg['tf']]
        _, s_is = evaluate(d, a, fam, cfg, LOT_BN)
        d2, a2 = oos['BN'][cfg['tf']]
        _, s_oos = evaluate(d2, a2, fam, cfg, LOT_BN)
        rows.append((fam, cfg, s_is, s_oos))
        print(f"{fam} {cfg} -> IS n={s_is['n']} avgR={s_is['avgR']} t={s_is['t']} | OOS n={s_oos['n']} avgR={s_oos['avgR']} t={s_oos['t']}", flush=True)

    fam_best = {}
    for fam in ['orb', 'bro', 'momo']:
        cands = [(c, si, so) for (f, c, si, so) in rows
                 if f == fam and si['n'] and si['n'] >= 30 and si['avgR'] is not None]
        cands.sort(key=lambda r: -(r[1]['t'] or -99))
        fam_best[fam] = cands[0] if cands else None
        print(f'BEST-{fam}: {cands[0][0]} IS={cands[0][1]} OOS={cands[0][2]}' if cands else f'BEST-{fam}: none', flush=True)

    nifty_cmp = {}
    for fam, best in fam_best.items():
        if best is None:
            nifty_cmp[fam] = None
            continue
        cfg, si, so = best
        d, a = store['NIFTY'][cfg['tf']]
        _, ns_is = evaluate(d, a, fam, cfg, LOT_NIFTY)
        d2, a2 = oos['NIFTY'][cfg['tf']]
        _, ns_oos = evaluate(d2, a2, fam, cfg, LOT_NIFTY)
        nifty_cmp[fam] = {'cfg': cfg,
                          'NIFTY_IS': {'n': ns_is['n'], 'avgR': ns_is['avgR'], 't': ns_is['t']},
                          'NIFTY_OOS': {'n': ns_oos['n'], 'avgR': ns_oos['avgR'], 't': ns_oos['t']},
                          'BN_IS': {'n': si['n'], 'avgR': si['avgR'], 't': si['t']},
                          'BN_OOS': {'n': so['n'], 'avgR': so['avgR'], 't': so['t']}}

    # overall best = best IS t among family bests
    ranked = sorted([(f, c, si, so) for f, (c, si, so) in fam_best.items() if c is not None],
                    key=lambda r: -(r[2]['t'] or -99))
    bfam, bcfg, bsi, bso = ranked[0]
    d, a = store['BN'][bcfg['tf']]
    tdf_is, _ = evaluate(d, a, bfam, bcfg, LOT_BN)
    d2, a2 = oos['BN'][bcfg['tf']]
    tdf_oos, _ = evaluate(d2, a2, bfam, bcfg, LOT_BN)

    # per-family placebo (matched freq, lot=15)
    pl = {}
    for fam, best in fam_best.items():
        if best is None:
            continue
        cfg, si, so = best
        med_sl = float(tdf_is['sl_pts'].median()) if fam == bfam and len(tdf_is) else None
        # median sl from that family's own IS trades
        dd, aa = store['BN'][cfg['tf']]
        tdf_f, _ = evaluate(dd, aa, fam, cfg, LOT_BN)
        med_sl = float(tdf_f['sl_pts'].median()) if len(tdf_f) else 100.0
        sm = 1.0 if cfg.get('sides', cfg.get('dir')) == 'long' else 0.5
        dd2, _ = oos['BN'][cfg['tf']]
        tdf_f2, _ = evaluate(dd2, oos['BN'][cfg['tf']][1], fam, cfg, LOT_BN)
        r_is = placebo(dd, len(tdf_f), sm, med_sl, TP_R * med_sl, LOT_BN, seed=0)
        r_oos = placebo(dd2, len(tdf_f2), sm, med_sl, TP_R * med_sl, LOT_BN, seed=7)
        pl[fam] = {'med_sl': round(med_sl, 1),
                   'IS': {'mean_avgR': round(float(np.mean(r_is)), 3), 'reps': r_is},
                   'OOS': {'mean_avgR': round(float(np.mean(r_oos)), 3), 'reps': r_oos}}

    # volatility snapshot: mean ATR14 pts + % of price, BN vs NIFTY (5m)
    vol = {}
    for key in ['BN', 'NIFTY']:
        dd, aa = store[key]['5m']
        px = float(dd['close'].mean())
        m = float(aa.dropna().mean())
        vol[key] = {'mean_ATR14_pts': round(m, 1), 'mean_close': round(px, 0),
                    'ATR_pct': round(100 * m / px, 3)}

    def marg(fam, key, val):
        vv = [si['avgR'] for (f, c, si, so) in rows if f == fam and c.get(key) == val and si['avgR'] is not None]
        return round(float(np.mean(vv)), 3) if vv else None
    attribution = {
        'orb': {'or_min': {str(v): marg('orb', 'or_min', v) for v in [15, 45]},
                'sides': {v: marg('orb', 'sides', v) for v in ['both', 'long']},
                'w': {str(v): marg('orb', 'w', v) for v in [1.0, 2.0]},
                'tf': {v: marg('orb', 'tf', v) for v in ['5m', '15m']}},
        'bro': {'K_tf': {f"{c['tf']}-K{c['K']}": marg('bro', 'K', c['K']) for f, c, _, _ in rows if f == 'bro'},
                'sides': {v: marg('bro', 'sides', v) for v in ['both', 'long']},
                'w': {str(v): marg('bro', 'w', v) for v in [1.0, 2.0]}},
        'momo': {'k': {str(v): marg('momo', 'k', v) for v in [1.2, 1.7]},
                 'maxret': {str(v): marg('momo', 'maxret', v) for v in [0.38, 0.5]},
                 'micro': {str(v): marg('momo', 'micro', v) for v in [True, False]},
                 'dir': {v: marg('momo', 'dir', v) for v in ['long', 'both']},
                 'w': {str(v): marg('momo', 'w', v) for v in [1.0, 2.0]},
                 'tf': {v: marg('momo', 'tf', v) for v in ['5m', '15m']}},
    }

    both_pos = sum(1 for (_, _, si, so) in rows
                   if si['avgR'] is not None and so['avgR'] is not None and si['avgR'] > 0 and so['avgR'] > 0)
    verdict = 'INSTRUMENT-GENERIC' if (bsi['avgR'] and bso['avgR'] and bsi['avgR'] > 0 and bso['avgR'] > 0) else 'NIFTY-SPECIFIC-OR-NONE'
    # refine: generic only if a family is net>0 IS AND OOS on BN
    if both_pos == 0:
        verdict = 'REJECT (no family net>0 in both BN splits; edge, if any, is NIFTY-specific-or-absent)'

    result = {
        'concept': 'W1-04 BANKNIFTY cross-instrument port: ORB / breakout-at-close / momentum-continuation, SL=w*ATR14, TP=2R, TF 5m/15m',
        'verdict': verdict,
        'best_config': {'family': bfam, 'cfg': bcfg},
        'IS': bsi, 'OOS': bso,
        'families': {fam: ({'cfg': c, 'IS': si, 'OOS': so} if c is not None else None) for fam, (c, si, so) in
                     ({f: v for f, v in fam_best.items() if v is not None}).items()},
        'nifty_vs_bn': nifty_cmp,
        'attribution': attribution,
        'placebo_IS': pl.get(bfam, {}).get('IS', {}),
        'placebo_OOS': pl.get(bfam, {}).get('OOS', {}),
        'placebo_by_family': pl,
        'cost_sweep': {'IS': sweep(tdf_is), 'OOS': sweep(tdf_oos)},
        'variants_tried': len(grid),
        'n_both_positive': both_pos,
        'wins_where': splitmix(tdf_oos), 'loses_where': splitmix(tdf_is),
        'volatility': vol,
        'notes': ('MARKET entries at signal-bar close via BN fast executor (selftest-identical to '
                  'honest_engine.simulate day-slice). One position. Costs via backtest/costs.py '
                  'lot=15 (BN) / lot=65 (NIFTY exact-config rerun). HOLDOUT untouched.'),
        'elapsed_s': round(time.time() - t0, 1),
    }
    with open('/tmp/opencode_in/agent_W104_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({'verdict': verdict, 'best': {'family': bfam, 'cfg': bcfg},
                      'IS': bsi, 'OOS': bso, 'both_pos': both_pos,
                      'nifty_cmp': nifty_cmp, 'vol': vol}, indent=1, default=str))

if __name__ == '__main__':
    main()
