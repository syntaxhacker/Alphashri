"""W6-04: does INDIA VIX buy us anything, causally?

Causal VIX features (decision-time only) -> regime attribution -> VIX filters
on 3 frozen bases (no re-optimisation):
  (a) W1-07 opening-DRIVE 15m long-only hold-to-close (agent_W401_pointaudit.gen_drive_long/run_hold)
  (b) W1-06 momo-combo momentum w=1.0 + vol_high + gap_only, TP2R cap12 (agent_W106_filters exact code)
  (c) plain ORB OR15/atr25/first-only/both/TP2R cap None (agent_W001_orb exact code)
Filters per base: high-VIX only (pct>=.66), low-VIX only (pct<=.33), VIX-spike-up only (day chg>=+5%).
VIX pct = rank of PREV-day VIX close within trailing 250 daily closes (yfinance history back to
2008 -> causal from OOS2 day 1). Intraday now-level via asof join on VIX 5m (same-stamp bar closes
at the same time -> available at decision). All entries MARKET via honest_engine. Costs via
backtest/costs.py lot 65. Primary metric = NET POINTS.
"""
import sys, json
import numpy as np
import pandas as pd

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E
import agent_W106_filters as W106
import agent_W401_pointaudit as W401
import agent_W001_orb as W001

VIX5_PATH = '/tmp/opencode_in/india_vix_5m.pkl'
VIXD_PATH = '/tmp/opencode_in/india_vix_daily.pkl'
OOS2_PATH = '/tmp/opencode_in/nifty_5m_OOS2.pkl'
PCT_WIN, PCT_MIN = 250, 60
SPIKE_K = 0.05

# ---------------- data ----------------
def load_oos2():
    df = pd.read_pickle(OOS2_PATH)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep='first')]
    return df[['open', 'high', 'low', 'close']].astype(float)

IS5, OOS5, OOS25 = E.load('IS'), E.load('OOS'), load_oos2()
IS15, OOS15, OOS215 = E.resample(IS5, '15m'), E.resample(OOS5, '15m'), E.resample(OOS25, '15m')
VIX5 = pd.read_pickle(VIX5_PATH).sort_index()
VIXD = pd.read_pickle(VIXD_PATH)
REGIMES = {'IS': (IS5, IS15), 'OOS': (OOS5, OOS15), 'OOS2': (OOS25, OOS215)}

# ---------------- VIX daily close (5m-last where available, yf fill for history) ----------------
yf_close = VIXD[('Close', '^INDIAVIX')].copy()
yf_close.index = pd.to_datetime(yf_close.index).normalize()
yf_by_date = {d.date(): float(v) for d, v in yf_close.items() if np.isfinite(v)}
v5_daily = VIX5['close'].groupby(VIX5.index.normalize()).last()
v5_by_date = {pd.Timestamp(d).date(): float(v) for d, v in v5_daily.items() if np.isfinite(v)}
all_dates = sorted(set(yf_by_date) | set(v5_by_date))
daily_close = {d: v5_by_date[d] if d in v5_by_date else yf_by_date[d] for d in all_dates}
dates_sorted = sorted(daily_close)

# causal trailing-250d percentile of PREV-day close (strictly past data only)
pct_by_date = {}
closes_arr = np.array([daily_close[d] for d in dates_sorted])
for i, d in enumerate(dates_sorted):
    hist = closes_arr[max(0, i - PCT_WIN):i]  # closes strictly before d
    if len(hist) < PCT_MIN:
        pct_by_date[d] = np.nan
        continue
    pct_by_date[d] = float((hist <= closes_arr[i - 1]).mean()) if i > 0 else np.nan
prev_close_by_date = {dates_sorted[i]: closes_arr[i - 1] for i in range(1, len(dates_sorted))}

# intraday VIX level: asof join on UTC-ns (tz-label agnostic)
vix_ns = VIX5.index.view('int64')
vix_close_arr = VIX5['close'].values.astype(float)
vix_day_o = VIX5['open'].groupby(VIX5.index.normalize()).first()
vix_open_by_date = {pd.Timestamp(d).date(): float(v) for d, v in vix_day_o.items()}


def vix_at(ts):
    """Causal VIX snapshot at signal-bar close ts. Returns dict or None."""
    d = (ts.tz_convert('Asia/Kolkata') if ts.tzinfo is not None else ts).date()
    pct, pc = pct_by_date.get(d, np.nan), prev_close_by_date.get(d, np.nan)
    if not np.isfinite(pc):
        return None
    k = int(np.searchsorted(vix_ns, ts.value, side='right')) - 1
    now = float(vix_close_arr[k]) if k >= 0 else np.nan
    if not np.isfinite(now):
        now = pc  # fallback: flat vs prev close (chg=0, never a spike)
    chg = (now - pc) / pc
    op = vix_open_by_date.get(d, np.nan)
    gap = (op - pc) / pc if np.isfinite(op) else np.nan
    return {'pct': pct, 'now': now, 'prev': pc, 'chg': chg, 'gap': gap}


# ---------------- sanity ----------------
def sanity():
    v = VIX5['close']
    out = {'bars': int(len(VIX5)), 'days_5m': int(VIX5.index.normalize().nunique()),
           'days_daily': len(daily_close),
           'min': round(float(v.min()), 2), 'max': round(float(v.max()), 2),
           'mean': round(float(v.mean()), 2),
           'range': [str(VIX5.index.min()), str(VIX5.index.max())],
           'volume_col': 'present-but-zero (index has no volume; expected)'}
    checks = []
    for dstr in ['2019-06-03', '2020-03-23', '2021-01-15', '2023-05-11', '2024-06-04', '2025-02-10']:
        d = pd.Timestamp(dstr).date()
        a = v5_by_date.get(d, np.nan)
        b = yf_by_date.get(d, np.nan)
        checks.append({'date': dstr, 'v5_last': round(a, 2) if np.isfinite(a) else None,
                       'yf_close': round(b, 2) if np.isfinite(b) else None,
                       'diff%': round(100 * (a - b) / b, 2) if np.isfinite(a) and np.isfinite(b) and b else None})
    out['agreement_checks'] = checks
    return out


SANITY = sanity()
print('VIX SANITY:', json.dumps(SANITY, indent=1), flush=True)

# ---------------- base signals (frozen, no optimisation) ----------------
print('generating base signals...', flush=True)
# (a) drive long hold-to-close
atr15 = {k: W401.atr_loop(v[1]) for k, v in REGIMES.items()}
drive_sigs = {k: W401.gen_drive_long(v[1], atr15[k]) for k, v in REGIMES.items()}
# (b) momo: plain base + combo (exact W106 code)
reg5 = {k: W106.add_regimes(v[0]) for k, v in REGIMES.items()}
momo_plain, momo_combo = {}, {}
for k in REGIMES:
    g = [s for s in W106.gen_momentum(reg5[k], 1.0)
         if all(np.isfinite(s[c]) for c in ('trend', 'volpct', 'gap', 'pdir'))]
    momo_plain[k] = g
    momo_combo[k] = W106.apply_filter(W106.apply_filter(g, 'vol_high'), 'gap_only')
# (c) plain ORB (exact W001 code, canonical simple config, NO expiry filter)
ORB_CFG = {'range_key': 'OR15', 'buf_mode': 'atr25', 'first_only': True,
           'sides': 'both', 'tp_mult': 2.0, 'width_filter': False}
atr_d = {k: W001.daily_atr_map(v[0]) for k, v in REGIMES.items()}
orb_sigs = {k: W001.gen_signals(REGIMES[k][0], atr_d[k], ORB_CFG)
            for k in REGIMES}
for k in REGIMES:
    print(f'  {k}: drive={len(drive_sigs[k])} momo_plain={len(momo_plain[k])} '
          f'momo_combo={len(momo_combo[k])} orb={len(orb_sigs[k])}', flush=True)


def attach_vix(sigs):
    out, nan_n = [], 0
    for s in sigs:
        v = vix_at(s['ts'])
        if v is None or not np.isfinite(v['pct']):
            nan_n += 1
            continue
        s2 = dict(s)
        s2.update({('vix_' + q): v[q] for q in ('pct', 'now', 'prev', 'chg', 'gap')})
        out.append(s2)
    return out, nan_n


BASES = {'drive': drive_sigs, 'momo_combo': momo_combo, 'momo_plain': momo_plain, 'orb': orb_sigs}
VSIG, VNAN = {}, {}
for b, d in BASES.items():
    VSIG[b] = {}
    for k in REGIMES:
        VSIG[b][k], nn = attach_vix(d[k])
        VNAN[(b, k)] = nn
print('VIX attach NaN drops (need pct history):', VNAN, flush=True)

FILTERS = {'high': lambda s: s['vix_pct'] >= 0.66,
           'low': lambda s: s['vix_pct'] <= 0.33,
           'spike': lambda s: s['vix_chg'] >= SPIKE_K}


def run_base(b, k, sigs):
    if b == 'drive':
        return W401.run_hold(REGIMES[k][1], sigs)
    if b in ('momo_combo', 'momo_plain'):
        return W106.run_config(reg5[k], sigs, 12)
    # orb: per-signal engine calls like W001.run_config but on raw df5
    df = REGIMES[k][0]
    day_slices = {day: dd for day, dd in df.groupby(df.index.normalize())}
    pos_of = {ts: i for i, ts in enumerate(df.index)}
    trades, flat_after = [], None
    for s in sigs:
        kk = pos_of.get(s['ts'])
        if kk is None or (flat_after is not None and kk <= flat_after):
            continue
        dd = day_slices.get(s['ts'].normalize())
        if dd is None:
            continue
        tdf, _ = E.simulate(dd, [(s['ts'], s['side'])], s['sl'], s['tp'], time_exit_bars=None)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = s['sl']
        trades.append(tr)
        flat_after = pos_of.get(pd.Timestamp(tr['t_out']), kk)
    return trades


def agg(trades):
    if not trades:
        return {'n': 0, 'win%': 0.0, 'PF': None, 'net_pts': 0.0, 'mean_pts': 0.0,
                'gross_pts': 0.0, 'cost_pts': 0.0, 't': 0.0, 'exit_mix': {}, 'gap_stop%': 0.0}
    net = np.array([t['net_pts'] for t in trades])
    gross = np.array([t['gross_pts'] for t in trades])
    cost = np.array([t['cost_pts'] for t in trades])
    n = len(net)
    gp, gl = net[net > 0].sum(), -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else ('inf' if gp > 0 else 0.0)
    t = float(net.mean() / (net.std(ddof=1) / np.sqrt(n))) if n > 1 and net.std(ddof=1) > 0 else 0.0
    mix = pd.Series([t['how'] for t in trades]).value_counts().to_dict()
    gap = sum(1 for t in trades if t['how'] == 'stop_gap')
    return {'n': n, 'win%': round(100 * float((net > 0).mean()), 1),
            'PF': round(pf, 2) if isinstance(pf, float) else pf,
            'net_pts': round(float(net.sum()), 1), 'mean_pts': round(float(net.mean()), 2),
            'gross_pts': round(float(gross.sum()), 1), 'cost_pts': round(float(cost.sum()), 1),
            't': round(t, 2), 'exit_mix': {str(q): int(vv) for q, vv in mix.items()},
            'gap_stop%': round(100 * gap / n, 1)}


# ---------------- regime attribution ----------------
def regime_of_day(day_ts):
    d = (day_ts.tz_convert('Asia/Kolkata') if day_ts.tzinfo is not None else day_ts).date()
    p = pct_by_date.get(d, np.nan)
    if not np.isfinite(p):
        return None
    return 'low' if p <= 0.33 else ('high' if p >= 0.66 else 'mid')


regime_table = {}
for k in REGIMES:
    df = REGIMES[k][0]
    days = sorted(df.index.normalize().unique())
    buckets = {'low': [], 'mid': [], 'high': []}
    for dd in days:
        r = regime_of_day(dd)
        if r:
            buckets[r].append(dd)
    row = {}
    for r, dlist in buckets.items():
        rgs, ocs, rets = [], [], []
        for dd in dlist:
            g = df[df.index.normalize() == dd]
            o, h, l, c = g['open'].iloc[0], g['high'].max(), g['low'].min(), g['close'].iloc[-1]
            rgs.append(h - l)
            ocs.append(abs(c - o))
            rr = np.log(g['close'].values[1:] / g['close'].values[:-1])
            rets.extend((rr * 10000).tolist())  # bps per 5m bar
        cnt = {}
        for b in ('drive', 'momo_plain', 'orb'):
            n = sum(1 for s in VSIG[b][k]
                    if regime_of_day(s['ts'].normalize()) == r)
            cnt[b] = round(100 * n / max(1, len(dlist)), 1)  # signals per 100 days
        row[r] = {'n_days': len(dlist), 'mean_range_pts': round(float(np.mean(rgs)), 1),
                  'mean_abs_oc_pts': round(float(np.mean(ocs)), 1),
                  'ret5m_sd_bps': round(float(np.std(rets)), 1),
                  'setups_per_100d': cnt}
    regime_table[k] = row
print('REGIME:', json.dumps(regime_table, indent=1), flush=True)

# ---------------- base vs VIX-filter ----------------
filter_table = {}
for b in ('drive', 'momo_combo', 'orb'):
    filter_table[b] = {}
    for k in REGIMES:
        base_tr = run_base(b, k, VSIG[b][k])
        base_a = agg(base_tr)
        cell = {'base': base_a, 'base_n_sig': len(VSIG[b][k])}
        for f, pred in FILTERS.items():
            fs = [s for s in VSIG[b][k] if pred(s)]
            fa = agg(run_base(b, k, fs))
            cell[f] = {'n_sig': len(fs), 'n': fa['n'], 'net_pts': fa['net_pts'],
                       'mean_pts': fa['mean_pts'], 'win%': fa['win%'], 'PF': fa['PF'],
                       't': fa['t'], 'cost_pts': fa['cost_pts'],
                       'd_net': round(fa['net_pts'] - base_a['net_pts'], 1),
                       'n_cost': base_a['n'] - fa['n'],
                       'keep%': round(100 * len(fs) / max(1, len(VSIG[b][k])), 1)}
        filter_table[b][k] = cell
        print(f"{b}/{k}: base n={base_a['n']} net={base_a['net_pts']} | " +
              ' | '.join(f"{f}: n={cell[f]['n']} net={cell[f]['net_pts']} d={cell[f]['d_net']}"
                         for f in FILTERS), flush=True)

# ---------------- VIX vs ATR as regime proxy ----------------
def atr_regime(df5_with_reg, ts, which):
    try:
        v = float(df5_with_reg['volpct'].loc[ts])
    except KeyError:
        return None
    if not np.isfinite(v):
        return None
    if which == 'high':
        return v > 0.66
    return v < 0.33


vix_vs_atr = {}
for b, dfk in (('drive', None), ('momo_plain', None), ('orb', None)):
    vix_vs_atr[b] = {}
    for k in REGIMES:
        df = IS15 if False else None
        base_tr = run_base(b, k, VSIG[b][k])
        base_net = round(float(sum(t['net_pts'] for t in base_tr)), 1)
        # ATR volpct frame matching the base TF
        frm = W106.add_regimes(REGIMES[k][1] if b == 'drive' else REGIMES[k][0])
        # drive signals live on 15m index -> same frame; others on 5m
        row = {'base_net': base_net, 'base_n': len(base_tr)}
        for which in ('high', 'low'):
            fa = agg(run_base(b, k, [s for s in VSIG[b][k] if FILTERS[which](s)]))
            atr_sigs = []
            for s in VSIG[b][k]:
                try:
                    v = float(frm['volpct'].loc[s['ts']])
                except KeyError:
                    continue
                if not np.isfinite(v):
                    continue
                if (which == 'high' and v > 0.66) or (which == 'low' and v < 0.33):
                    atr_sigs.append(s)
            aa = agg(run_base(b, k, atr_sigs))
            row[which] = {'vix_net': fa['net_pts'], 'vix_n': fa['n'],
                          'vix_d': round(fa['net_pts'] - base_net, 1),
                          'atr_net': aa['net_pts'], 'atr_n': aa['n'],
                          'atr_d': round(aa['net_pts'] - base_net, 1)}
        # agreement: corr(vix_pct, atr volpct) at signal times
        xs, ys = [], []
        for s in VSIG[b][k]:
            try:
                v = float(frm['volpct'].loc[s['ts']])
            except KeyError:
                continue
            if np.isfinite(v):
                xs.append(s['vix_pct'])
                ys.append(v)
        xs, ys = np.array(xs), np.array(ys)
        corr = float(np.corrcoef(xs, ys)[0, 1]) if len(xs) > 10 else None
        same = float((((xs >= 0.66) == (ys > 0.66)) & ((xs <= 0.33) == (ys < 0.33))).mean()) \
            if len(xs) > 10 else None
        row['agreement'] = {'n': len(xs), 'corr': round(corr, 3) if corr is not None else None,
                           'same_tercile%': round(100 * same, 1) if same is not None else None}
        vix_vs_atr[b][k] = row
print('VIXvsATR:', json.dumps(vix_vs_atr, indent=1), flush=True)

# ---------------- best-of-search null ----------------
# best = filtered cell with max min-regime d_net (improvement everywhere), needs n>=20 each regime
cands = []
for b in ('drive', 'momo_combo', 'orb'):
    for f in FILTERS:
        ds = [filter_table[b][k][f]['d_net'] for k in REGIMES]
        ns = [filter_table[b][k][f]['n'] for k in REGIMES]
        nets = [filter_table[b][k][f]['net_pts'] for k in REGIMES]
        cands.append((min(ds), b, f, ds, ns, nets))
cands.sort(reverse=True)
best_min, best_b, best_f, best_ds, best_ns, best_nets = cands[0]
null = None
if best_min > 0 and min(best_ns) >= 20:
    rng = np.random.default_rng(7)
    sub = {}
    for k in REGIMES:
        pool = VSIG[best_b][k]
        nn = filter_table[best_b][k][best_f]['n_sig']
        reps = []
        for _ in range(20):
            idx = rng.choice(len(pool), size=min(nn, len(pool)), replace=False)
            reps.append(agg(run_base(best_b, k, [pool[i] for i in sorted(idx)]))['net_pts'])
        sub[k] = {'mean': round(float(np.mean(reps)), 1),
                  'sd': round(float(np.std(reps)), 1),
                  'filt_net': filter_table[best_b][k][best_f]['net_pts'],
                  'beats_null': bool(filter_table[best_b][k][best_f]['net_pts'] > np.mean(reps) + np.std(reps))}
    pb = E.placebo(REGIMES['IS'][0], best_ns[0], 0.5, 30.0, 60.0, seed=0, reps=20)
    null = {'best': f'{best_b}+{best_f}', 'random_subset': sub,
            'placebo_IS_mean_avgR': round(float(np.mean(pb)), 3)}
print('BEST-CAND:', best_b, best_f, best_ds, best_ns, best_nets, flush=True)
print('NULL:', json.dumps(null, indent=1) if null else None, flush=True)

works = (best_min > 0 and min(best_ns) >= 20 and
         all(v > 0 for v in best_nets) and
         (null is None or all(v['beats_null'] for v in null['random_subset'].values())))
verdict = 'works' if works else 'failed'
if best_min > 0 and not works:
    verdict = 'failed (improves everywhere but misses n/null/positivity bar)'

# per-regime IS/OOS/OOS2 summaries
def reg_sum(b, k, f=None):
    c = filter_table[b][k]
    return c['base'] if f is None else {kk: c[f][kk] for kk in
                                        ('n_sig', 'n', 'net_pts', 'mean_pts', 'win%', 'PF', 't', 'cost_pts')}


result = {
    'concept': 'W6-04 India VIX regime integration: causal VIX pct(250d)/spike filters on 3 frozen bases; VIX vs ATR proxy shootout',
    'verdict': verdict,
    'vix_sanity': SANITY,
    'regime_table': regime_table,
    'filter_table': filter_table,
    'best_config': {'base': best_b, 'filter': best_f, 'min_d_net': best_min,
                    'd_by_regime': dict(zip(REGIMES, best_ds)),
                    'n_by_regime': dict(zip(REGIMES, best_ns)),
                    'net_by_regime': dict(zip(REGIMES, best_nets))},
    'IS': {b: reg_sum(b, 'IS') for b in ('drive', 'momo_combo', 'orb')},
    'OOS': {b: reg_sum(b, 'OOS') for b in ('drive', 'momo_combo', 'orb')},
    'OOS2': {b: reg_sum(b, 'OOS2') for b in ('drive', 'momo_combo', 'orb')},
    'vix_vs_atr': vix_vs_atr,
    'best_of_search_null': null,
    'variants_tried': 9,
    'variants_disclosure': ('9 = 3 bases x 3 VIX filters (high/low pct250 tercile, spike>=+5% day chg). '
                            'Bases frozen (0 searched params). Regime attribution descriptive only. '
                            'VIX features built: level, pct250, day-chg, open-gap, intraday range-pos; '
                            'only pct + day-chg used as filters. No term-structure proxy (no futures).'),
    'wins_where': {},
    'loses_where': {},
    'notes': ('All VIX features causal: pct uses strictly prior daily closes; now-level asof-joined '
              'at/before signal-bar close. VIX 5m has no volume (index). OOS2 tz Asia/Kolkata vs IS/OOS IST '
              '(same +5:30); joins via date keys + UTC-ns asof. Filtered runs re-executed via run_config '
              '(one-position skips can shift fills vs base; drive is 1/day so exact subset). '
              'Costs via backtest/costs.py lot 65. Primary metric net points.')}

json.dump(result, open('/tmp/opencode_in/agent_W604_result.json', 'w'), indent=1, default=str)
print('VERDICT:', verdict, flush=True)
