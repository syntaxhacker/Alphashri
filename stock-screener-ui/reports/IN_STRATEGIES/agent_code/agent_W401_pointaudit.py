"""W4-01: point-economics re-audit of every ever-both-regime-positive candidate.

Re-implements 1 config each, faithfully, with MARKET entries via honest_engine:
  (a) W1-07 opening-DRIVE 15m: first-15m bar, body>=1.2*ATR14, outer third,
      close beyond prior-3 bars, LONG-ONLY, stop 1.5*ATR14, HOLD-TO-CLOSE.
  (b) W1-06 momo combo: momentum(k=1.7,micro,maxret=0.5,PB=5,cap12) + vol_high +
      gap_only, w=1.0, TP2R. Exact code imported from agent_W106_filters.py.
  (c) W1-03 ORB E-1: OR15, atr25 buffer, first-only, both sides, TP2R, day E-1.
      Exact code imported from agent_W103_expiry.py.

For each candidate x regime: points (n, win%, PF_net, net/gross/cost pts,
per-trade net, t on points, exit_mix, gap_stop%) + avgR variable denominator
(reference only) + avgR with FIXED risk (pooled median sl across BOTH regimes
of that strategy, pure renormalization of the SAME trades -> sign must agree
with points). No search: exactly 3 configs.
"""
import sys, json
import numpy as np
import pandas as pd

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E
import agent_W106_filters as W106
import agent_W103_expiry as W103

PY = '/home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python'


def self_test():
    """Batch E.simulate vs per-day loop must agree EXACTLY (fixed sl)."""
    df = E.load('IS')
    day0 = df[df.index.normalize() == df.index.normalize().unique()[50]]
    sigs = [(day0.index[3], 1), (day0.index[6], -1)]
    sl, tp = 30.0, 60.0
    tdf_b, _ = E.simulate(day0, sigs, sl, tp)
    # per-signal loop (second signal overlaps -> skipped inside engine anyway;
    # use non-overlapping: run each alone and compare first trade)
    tdf1, _ = E.simulate(day0, [sigs[0]], sl, tp)
    assert len(tdf_b) >= 1 and len(tdf1) == 1
    for k in ('entry', 'exit', 'gross_pts', 'cost_pts', 'net_pts', 'how'):
        assert tdf_b.iloc[0][k] == tdf1.iloc[0][k], f'mirror mismatch on {k}'
    print('SELF-TEST OK: batch == per-signal engine calls (exact)', flush=True)


# ---------------- candidate (a): W1-07 opening drive, per-trade stops --------
def atr_loop(df, n=14):
    h = df['high'].values; l = df['low'].values; c = df['close'].values
    tr = np.zeros(len(df)); tr[0] = h[0] - l[0]
    for i in range(1, len(df)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    return pd.Series(tr, index=df.index).ewm(alpha=1 / n, min_periods=n,
                                             adjust=False).mean()


def gen_drive_long(df15, atr):
    """W1-07 best def: window=1, k=1.2, disp=True, sides=long. Returns sig dicts."""
    sigs = []
    for day, g in df15.groupby(df15.index.normalize()):
        idx = list(g.index)
        if len(idx) < 1:
            continue
        tsb = idx[0]
        loc = df15.index.get_loc(tsb)
        if loc < 15:
            continue
        o = df15['open'].iloc[loc]; hh = df15['high'].iloc[loc]
        ll = df15['low'].iloc[loc]; cc = df15['close'].iloc[loc]
        a = atr.iloc[loc - 1]
        if not np.isfinite(a) or a <= 0:
            continue
        if abs(cc - o) < 1.2 * a:
            continue
        rng = hh - ll
        if rng <= 0:
            continue
        if (cc - ll) / rng < 0.6:  # outer third, long
            continue
        if not (cc > o):
            continue
        if not (cc > df15['high'].iloc[loc - 3:loc].max()):  # beyond prior 3
            continue
        sigs.append({'ts': tsb, 'side': 1, 'sl': float(1.5 * a),
                     'tp': None, 'day': day})
    return sigs


def run_hold(df, sigs):
    """Per-signal engine calls, hold-to-close (tp=None), one position."""
    day_slices = {d: dd for d, dd in df.groupby(df.index.normalize())}
    pos_of = {t: k for k, t in enumerate(df.index)}
    trades, flat_after = [], None
    for s in sigs:
        k = pos_of.get(s['ts'])
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        dd = day_slices.get(s['day'])
        if dd is None:
            continue
        tdf, _ = E.simulate(dd, [(s['ts'], s['side'])], s['sl'], None)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = s['sl']
        trades.append(tr)
        flat_after = pos_of.get(pd.Timestamp(tr['t_out']), k)
    return trades


# ---------------- aggregation (points + both R conventions) ------------------
def agg_points(trades, fixed_sl):
    if not trades:
        return {'n': 0, 'win%': 0.0, 'PF_net': None, 'net_pts': 0.0,
                'mean_pts': 0.0, 'gross_pts': 0.0, 'cost_pts': 0.0,
                't_pts': 0.0, 'exit_mix': {}, 'gap_stop%': 0.0,
                'avgR_var': None, 'avgR_fixed': None, 't_fixed': 0.0,
                'fixed_sl_pts': fixed_sl}
    net = np.array([t['net_pts'] for t in trades])
    gross = np.array([t['gross_pts'] for t in trades])
    cost = np.array([t['cost_pts'] for t in trades])
    sl = np.array([t['sl_pts'] for t in trades])
    n = len(net)
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else ('inf' if gp > 0 else 0.0)
    t_pts = float(net.mean() / (net.std(ddof=1) / np.sqrt(n))) if n > 1 and net.std(ddof=1) > 0 else 0.0
    rv = net / sl
    t_var = float(rv.mean() / (rv.std(ddof=1) / np.sqrt(n))) if n > 1 and rv.std(ddof=1) > 0 else 0.0
    rf = net / fixed_sl
    t_fix = float(rf.mean() / (rf.std(ddof=1) / np.sqrt(n))) if n > 1 and rf.std(ddof=1) > 0 else 0.0
    mix = pd.Series([t['how'] for t in trades]).value_counts().to_dict()
    gap = sum(1 for t in trades if t['how'] == 'stop_gap')
    return {'n': n, 'win%': round(100 * float((net > 0).mean()), 1),
            'PF_net': round(pf, 2) if isinstance(pf, float) else pf,
            'net_pts': round(float(net.sum()), 1),
            'mean_pts': round(float(net.mean()), 2),
            'gross_pts': round(float(gross.sum()), 1),
            'cost_pts': round(float(cost.sum()), 1),
            't_pts': round(t_pts, 2),
            'exit_mix': {str(k): int(v) for k, v in mix.items()},
            'gap_stop%': round(100 * gap / n, 1),
            'avgR_var': round(float(rv.mean()), 3),
            't_var': round(t_var, 2),
            'avgR_fixed': round(float(rf.mean()), 3),
            't_fixed': round(t_fix, 2),
            'fixed_sl_pts': round(float(fixed_sl), 1)}


def main():
    self_test()
    out = {}

    # ---- (a) W1-07 drive ----------------------------------------------------
    df5_is, df5_oos = E.load('IS'), E.load('OOS')
    is15, oos15 = E.resample(df5_is, '15m'), E.resample(df5_oos, '15m')
    atr_is, atr_oos = atr_loop(is15), atr_loop(oos15)
    sig_a_is = gen_drive_long(is15, atr_is)
    sig_a_oos = gen_drive_long(oos15, atr_oos)
    tr_a_is = run_hold(is15, sig_a_is)
    tr_a_oos = run_hold(oos15, sig_a_oos)
    fix_a = float(np.median([t['sl_pts'] for t in tr_a_is + tr_a_oos]))
    out['drive15_long_hold'] = {
        'IS': agg_points(tr_a_is, fix_a), 'OOS': agg_points(tr_a_oos, fix_a),
        'n_sig_IS': len(sig_a_is), 'n_sig_OOS': len(sig_a_oos)}
    print(f"(a) drive: IS n={len(tr_a_is)} net={sum(t['net_pts'] for t in tr_a_is):.1f} | "
          f"OOS n={len(tr_a_oos)} net={sum(t['net_pts'] for t in tr_a_oos):.1f} fix={fix_a:.1f}", flush=True)

    # ---- (b) W1-06 momo combo (exact imported code) -------------------------
    r5_is = W106.add_regimes(df5_is); r5_oos = W106.add_regimes(df5_oos)
    g = lambda df: [s for s in W106.gen_momentum(df, 1.0)
                    if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
    s_b_is = W106.apply_filter(W106.apply_filter(g(r5_is), 'vol_high'), 'gap_only')
    s_b_oos = W106.apply_filter(W106.apply_filter(g(r5_oos), 'vol_high'), 'gap_only')
    tr_b_is = W106.run_config(r5_is, s_b_is, 12)
    tr_b_oos = W106.run_config(r5_oos, s_b_oos, 12)
    fix_b = float(np.median([t['sl_pts'] for t in tr_b_is + tr_b_oos]))
    out['momo_w1_volhigh_gaponly_TP2R'] = {
        'IS': agg_points(tr_b_is, fix_b), 'OOS': agg_points(tr_b_oos, fix_b),
        'n_sig_IS': len(s_b_is), 'n_sig_OOS': len(s_b_oos)}
    print(f"(b) momo: IS n={len(tr_b_is)} net={sum(t['net_pts'] for t in tr_b_is):.1f} | "
          f"OOS n={len(tr_b_oos)} net={sum(t['net_pts'] for t in tr_b_oos):.1f} fix={fix_b:.1f}", flush=True)

    # ---- (c) W1-03 ORB E-1 (exact imported code) -----------------------------
    def prep(df):
        return {'df': df,
                'day_slices': {d: dd for d, dd in df.groupby(df.index.normalize())},
                'pos_of': {t: i for i, t in enumerate(df.index)},
                'day_type': W103.build_day_types(df),
                'atr_d': W103.daily_atr_map(df)}
    p_is, p_oos = prep(df5_is), prep(df5_oos)
    cfg = {'range_key': 'OR15', 'buf_mode': 'atr25', 'first_only': True,
           'sides': 'both', 'tp_mult': 2.0}
    s_c_is = W103.gen_orb(p_is['df'], p_is['atr_d'], cfg['range_key'], cfg['buf_mode'],
                          cfg['first_only'], cfg['sides'], cfg['tp_mult'])
    s_c_oos = W103.gen_orb(p_oos['df'], p_oos['atr_d'], cfg['range_key'], cfg['buf_mode'],
                           cfg['first_only'], cfg['sides'], cfg['tp_mult'])
    tr_c_is = W103.run_family(p_is['df'], p_is['day_slices'], p_is['pos_of'],
                              s_c_is, p_is['day_type'], 'E-1', None)
    tr_c_oos = W103.run_family(p_oos['df'], p_oos['day_slices'], p_oos['pos_of'],
                               s_c_oos, p_oos['day_type'], 'E-1', None)
    # run_family already stores sl_pts (= s['sl']) and R (= net/sl).
    for t in tr_c_is + tr_c_oos:
        assert np.isfinite(t['sl_pts']) and t['sl_pts'] > 0
    fix_c = float(np.median([t['sl_pts'] for t in tr_c_is + tr_c_oos]))
    out['orb_OR15_atr25_E-1_TP2R'] = {
        'IS': agg_points(tr_c_is, fix_c), 'OOS': agg_points(tr_c_oos, fix_c),
        'n_sig_IS': len(s_c_is), 'n_sig_OOS': len(s_c_oos)}
    print(f"(c) orbE-1: IS n={len(tr_c_is)} net={sum(t['net_pts'] for t in tr_c_is):.1f} | "
          f"OOS n={len(tr_c_oos)} net={sum(t['net_pts'] for t in tr_c_oos):.1f} fix={fix_c:.1f}", flush=True)

    # ---- verdicts ------------------------------------------------------------
    cands = []
    for cid, d in out.items():
        isd, oosd = d['IS'], d['OOS']
        net_both = isd['net_pts'] > 0 and oosd['net_pts'] > 0
        fix_both = (isd['avgR_fixed'] or 0) > 0 and (oosd['avgR_fixed'] or 0) > 0
        var_both = (isd['avgR_var'] or 0) > 0 and (oosd['avgR_var'] or 0) > 0
        agrees = (np.sign(isd['net_pts']) == np.sign(isd['avgR_fixed'])
                  and np.sign(oosd['net_pts']) == np.sign(oosd['avgR_fixed']))
        cands.append({'id': cid, 'IS': isd, 'OOS': oosd,
                      'net_positive_both': net_both,
                      'avgR_fixed_positive_both': fix_both,
                      'avgR_var_positive_both': var_both,
                      'agrees': bool(agrees),
                      'n_sig_IS': d['n_sig_IS'], 'n_sig_OOS': d['n_sig_OOS']})
    surv = [c['id'] for c in cands if c['net_positive_both'] and c['avgR_fixed_positive_both']]
    verdict = 'failed' if not surv else ('works' if len(surv) == len(cands) else 'partial')
    result = {
        'concept': 'W4-01 point-economics re-audit: every ever-both-regime-positive candidate '
                   're-run with per-trade variable stops; report tradeable POINTS plus avgR '
                   'variable (ref) and avgR fixed-risk (pooled median sl renormalization).',
        'verdict': verdict,
        'candidates': cands,
        'survivors_in_points': surv,
        'variants_tried': 3,
        'wins_where': {c['id']: 'both regimes net>0' for c in cands if c['net_positive_both']},
        'loses_where': {c['id']: 'net<=0 in >=1 regime' for c in cands if not c['net_positive_both']},
        'notes': 'MARKET entries via honest_engine (batch self-tested EXACT vs per-signal calls). '
                 'Fixed-risk R is pure renormalization of identical trades (net/pooled-median-sl), '
                 'no re-simulation, so sign agreement with points holds by construction. '
                 '(a) per-trade sl=1.5*ATR15 hold-to-close (W107 median-sl sim was an approximation; '
                 'this is the exact tradeable version). (b)/(c) exact imported generators+filters.'}
    with open('/tmp/opencode_in/agent_W401_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({'verdict': verdict, 'survivors': surv,
                      'detail': [(c['id'], c['IS']['net_pts'], c['IS']['avgR_var'],
                                  c['IS']['avgR_fixed'], c['OOS']['net_pts'],
                                  c['OOS']['avgR_var'], c['OOS']['avgR_fixed']) for c in cands]},
                     indent=1, default=str))


if __name__ == '__main__':
    main()
