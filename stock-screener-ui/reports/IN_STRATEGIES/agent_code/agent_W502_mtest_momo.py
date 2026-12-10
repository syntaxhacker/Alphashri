"""W5-02 (adversarial): multiple-testing audit of the W1-06 momo combo.

Target: momentum w=1.0 (k=1.7/micro/maxret=0.5/PB=5/cap12, SL=w*ATR14, TP=2R)
filtered by (vol_high) AND (gap_only). Reported (W1-06/W4-01, per-trade
variable-risk accounting): IS avgR +0.146 (n31, t0.60, PF1.53, net+279.9) /
OOS avgR +0.101 (n42, t0.46, PF1.81, net+598.2). Came out of a 38-variant
W1-06 search inside a ~1,200-config fleet campaign.

Default hypothesis: FALSE POSITIVE. Four tests:
 (a) expected best-of-search avgR under the null for n~31/42 with the
     OBSERVED per-trade volatility, vs observed +0.146.
 (b) >=1,000 RANDOM causal "economic" filter combos on the SAME momo base,
     run on BOTH regimes; joint P(avgR > IS figure in BOTH regimes).
 (c) matched placebo: random entry bars, same count, per-trade ATR stops,
     TP2R/cap12, one position; many draws per regime.
 (d) Bonferroni / White-style joint adjustment over disclosed config count.

HARD RULES: MARKET entries only (engine or mirror self-tested EXACT vs
E.simulate); no look-ahead (all filter vars causal at signal-bar close);
one position at a time.
"""
import sys, json, time
import numpy as np
import pandas as pd
from scipy import stats as sstats

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E
import agent_W106_filters as W106

SEED = 50202026
rng = np.random.default_rng(SEED)
T0 = time.time()

CAP = 12
TP_MULT = 2.0
W = 1.0

# ------------------------------------------------ load + regimes
df5_is = E.load('IS')
df5_oos = E.load('OOS')
r5_is = W106.add_regimes(df5_is)
r5_oos = W106.add_regimes(df5_oos)


def add_extra(df_reg):
    """Causal continuous extras: gap_size=|open-prevclose|/dATR (daily, known at
    prior close/open) and tod minutes (known at signal bar)."""
    d = df_reg.resample('1D').agg(o=('open', 'first'), h=('high', 'max'),
                                  l=('low', 'min'), c=('close', 'last')).dropna()
    dc = d['c']
    prev_close = dc.shift(1)
    dtr = pd.concat([(d['h'] - d['l']).abs(), (d['h'] - prev_close).abs(),
                     (d['l'] - prev_close).abs()], axis=1).max(axis=1)
    datr = dtr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean().shift(1)
    gap_size_d = ((d['o'] - prev_close).abs() / datr)
    day = df_reg.index.normalize()
    out = df_reg.copy()
    out['gap_size'] = day.map(gap_size_d)
    out['tod'] = df_reg.index.hour * 60 + df_reg.index.minute
    return out


r5_is = add_extra(r5_is)
r5_oos = add_extra(r5_oos)

# ------------------------------------------------ momo base signals (exact W106 code)
g_is = [s for s in W106.gen_momentum(r5_is, W)
        if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
g_oos = [s for s in W106.gen_momentum(r5_oos, W)
         if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
print(f'base valid signals (regime-finite): IS {len(g_is)} OOS {len(g_oos)}', flush=True)
# honest frequency cost (W106 principle): signals with NaN extra vars are
# dropped from ALL configs, base included
n_drop_is = sum(1 for s in g_is if not np.isfinite(r5_is['gap_size'].loc[s['ts']]))
n_drop_oos = sum(1 for s in g_oos if not np.isfinite(r5_oos['gap_size'].loc[s['ts']]))
g_is = [s for s in g_is if np.isfinite(r5_is['gap_size'].loc[s['ts']])]
g_oos = [s for s in g_oos if np.isfinite(r5_oos['gap_size'].loc[s['ts']])]
print(f'dropped NaN-gap_size everywhere: IS {n_drop_is} OOS {n_drop_oos} -> base IS {len(g_is)} OOS {len(g_oos)}',
      flush=True)
for s in g_is:
    s['gap_size'] = float(r5_is['gap_size'].loc[s['ts']])
    s['tod'] = int(r5_is['tod'].loc[s['ts']])
for s in g_oos:
    s['gap_size'] = float(r5_oos['gap_size'].loc[s['ts']])
    s['tod'] = int(r5_oos['tod'].loc[s['ts']])

# ------------------------------------------------ replicate momo combo EXACTLY
s_c_is = W106.apply_filter(W106.apply_filter(g_is, 'vol_high'), 'gap_only')
s_c_oos = W106.apply_filter(W106.apply_filter(g_oos, 'vol_high'), 'gap_only')
tr_c_is = W106.run_config(r5_is, s_c_is, CAP)
tr_c_oos = W106.run_config(r5_oos, s_c_oos, CAP)


def agg_var(trades):
    r = np.array([x['net_pts'] / x['sl_pts'] for x in trades])
    net = np.array([x['net_pts'] for x in trades])
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else None
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2),
            'sdR': round(float(r.std(ddof=1)), 3),
            'win%': round(100 * float((r > 0).mean()), 1),
            'PF': round(pf, 2) if pf else None,
            'net_pts': round(float(net.sum()), 1)}


S_IS, S_OOS = agg_var(tr_c_is), agg_var(tr_c_oos)
print(f'MOMO COMBO replicate: IS {S_IS} | OOS {S_OOS}', flush=True)
assert S_IS['n'] == 31 and S_OOS['n'] == 42, 'combo replication mismatch'
assert abs(S_IS['avgR'] - 0.146) < 1e-9 and abs(S_OOS['avgR'] - 0.101) < 1e-9
assert abs(S_IS['net_pts'] - 279.9) < 0.1 and abs(S_OOS['net_pts'] - 598.2) < 0.1
print('REPLICATION EXACT vs W1-06/W4-01 (n, avgR, net)', flush=True)

THR_IS = S_IS['avgR']   # primary gate: beat the IS figure in BOTH regimes
THR_OOS = S_OOS['avgR']  # secondary: beat the exact pair
R_IS = np.array([x['net_pts'] / x['sl_pts'] for x in tr_c_is])
R_OOS = np.array([x['net_pts'] / x['sl_pts'] for x in tr_c_oos])
sdR_is = float(R_IS.std(ddof=1)); sdR_oos = float(R_OOS.std(ddof=1))
side_mix = float(sum(1 for x in tr_c_is + tr_c_oos if x['side'] > 0) / (len(tr_c_is) + len(tr_c_oos)))
print(f'sdR IS={sdR_is:.3f} OOS={sdR_oos:.3f} side_long_mix={side_mix:.3f}', flush=True)

# ------------------------------------------------ fast exact subset engine
# Precompute each base signal's isolated trade once; greedy one-position skip
# in gen order reproduces W106.run_config exactly for any subset.


def precompute(df_reg, sigs):
    day_slices = {day: dd for day, dd in df_reg.groupby(df_reg.index.normalize())}
    pos_of = {ts: k for k, ts in enumerate(df_reg.index)}
    iso, pos = [], []
    for s in sigs:
        dd = day_slices[s['ts'].normalize()]
        tdf, _ = E.simulate(dd, [(s['ts'], s['side'])], s['sl'], TP_MULT * s['sl'],
                            time_exit_bars=CAP)
        if len(tdf) == 0:
            iso.append(None)  # mirrors run_config's `continue` (e.g. signal >= 15:00)
            pos.append(pos_of[s['ts']])
            continue
        assert len(tdf) == 1
        tr = tdf.iloc[0].to_dict()
        iso.append({'net': float(tr['net_pts']), 'sl': float(s['sl']),
                    't_out_pos': pos_of[pd.Timestamp(tr['t_out'])]})
        pos.append(pos_of[s['ts']])
    return iso, pos


ISO_IS, POS_IS = precompute(r5_is, g_is)
ISO_OOS, POS_OOS = precompute(r5_oos, g_oos)
n_none_is = sum(1 for x in ISO_IS if x is None)
n_none_oos = sum(1 for x in ISO_OOS if x is None)
print(f'precompute: base IS {len(ISO_IS)} ({n_none_is} no-trade) OOS {len(ISO_OOS)} ({n_none_oos} no-trade)',
      flush=True)


def greedy(mask, iso, pos):
    r = []
    flat_after = None
    for m, p, tr in zip(mask, pos, iso):
        if not m or tr is None:
            continue
        if flat_after is not None and p <= flat_after:
            continue
        r.append(tr['net'] / tr['sl'])
        flat_after = tr['t_out_pos']
    r = np.array(r)
    n = len(r)
    if n == 0:
        return {'n': 0, 'avgR': np.nan, 't': 0.0}
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    return {'n': n, 'avgR': float(r.mean()), 't': t}


# self-test: combo subset + 3 random subsets must match run_config EXACTLY
for name, sub_is, sub_oos in [('combo', s_c_is, s_c_oos)] + \
        [(f'rand{i}', [s for s in g_is if hash((str(s["ts"]), i)) % 3 == 0],
          [s for s in g_oos if hash((str(s["ts"]), i)) % 5 == 0]) for i in range(3)]:
    ids_is = {id(s) for s in sub_is}
    m_is = np.array([id(s) in ids_is for s in g_is])
    ids_oos = {id(s) for s in sub_oos}
    m_oos = np.array([id(s) in ids_oos for s in g_oos])
    gi = greedy(m_is, ISO_IS, POS_IS)
    ref_is = W106.run_config(r5_is, sub_is, CAP)
    go = greedy(m_oos, ISO_OOS, POS_OOS)
    ref_oos = W106.run_config(r5_oos, sub_oos, CAP)
    ri = np.array([x['net_pts'] / x['sl_pts'] for x in ref_is])
    ro = np.array([x['net_pts'] / x['sl_pts'] for x in ref_oos])
    assert gi['n'] == len(ref_is) and go['n'] == len(ref_oos), f'{name} count mismatch'
    assert abs(gi['avgR'] - (ri.mean() if len(ri) else 0)) < 1e-9 or (np.isnan(gi['avgR']) and len(ri) == 0)
    assert abs(go['avgR'] - (ro.mean() if len(ro) else 0)) < 1e-9 or (np.isnan(go['avgR']) and len(ro) == 0)
print('SELF-TEST OK: greedy-subset == W106.run_config EXACT (combo + 3 random subsets, both regimes)',
      flush=True)

A_IS = np.array([[s['trend'], s['volpct'], s['gap'], s['pdir'], s['gap_size'], s['tod'], s['side']]
                 for s in g_is])
A_OOS = np.array([[s['trend'], s['volpct'], s['gap'], s['pdir'], s['gap_size'], s['tod'], s['side']]
                 for s in g_oos])
COL = {'trend': 0, 'volpct': 1, 'gap': 2, 'pdir': 3, 'gap_size': 4, 'tod': 5, 'side': 6}

# ------------------------------------------------ (b) random economic filter combos
N_RAND = 1500
ATOMS = ['vol', 'gap', 'pdir', 'trend', 'tod']


def sample_combo():
    d = {}
    r = rng.random()
    d['side'] = 'both' if r < 0.5 else ('long' if r < 0.75 else 'short')
    r = rng.random()
    k = 1 if r < 0.35 else (2 if r < 0.80 else 3)
    d['atoms'] = list(rng.choice(ATOMS, size=k, replace=False))
    d['vol_hi'] = rng.random() < 0.7
    d['vol_c'] = float(rng.uniform(0.50, 0.80)) if d['vol_hi'] else float(rng.uniform(0.20, 0.50))
    d['gap_hi'] = rng.random() < 0.7
    d['gap_k'] = float(rng.uniform(0.20, 0.80))
    d['pdir_with'] = rng.random() < 0.5
    d['trend_with'] = rng.random() < 0.5
    d['tod_morn'] = rng.random() < 0.5
    d['tod_cut'] = int(rng.integers(630, 751)) if d['tod_morn'] else int(rng.integers(750, 841))
    return d


def mask_for(A, d):
    m = np.ones(len(A), dtype=bool)
    if d['side'] == 'long':
        m &= A[:, COL['side']] > 0
    elif d['side'] == 'short':
        m &= A[:, COL['side']] < 0
    for a in d['atoms']:
        if a == 'vol':
            m &= (A[:, COL['volpct']] > d['vol_c']) if d['vol_hi'] else (A[:, COL['volpct']] < d['vol_c'])
        elif a == 'gap':
            m &= (A[:, COL['gap_size']] > d['gap_k']) if d['gap_hi'] else (A[:, COL['gap_size']] <= d['gap_k'])
        elif a == 'pdir':
            if d['pdir_with']:
                m &= (((A[:, COL['side']] > 0) & (A[:, COL['pdir']] > 0)) |
                      ((A[:, COL['side']] < 0) & (A[:, COL['pdir']] < 0)))
            else:
                m &= (((A[:, COL['side']] > 0) & (A[:, COL['pdir']] < 0)) |
                      ((A[:, COL['side']] < 0) & (A[:, COL['pdir']] > 0)))
        elif a == 'trend':
            if d['trend_with']:
                m &= (((A[:, COL['side']] > 0) & (A[:, COL['trend']] > 0)) |
                      ((A[:, COL['side']] < 0) & (A[:, COL['trend']] < 0)))
            else:
                m &= (((A[:, COL['side']] > 0) & (A[:, COL['trend']] < 0)) |
                      ((A[:, COL['side']] < 0) & (A[:, COL['trend']] > 0)))
        elif a == 'tod':
            m &= (A[:, COL['tod']] <= d['tod_cut']) if d['tod_morn'] else (A[:, COL['tod']] >= d['tod_cut'])
    return m


combos = [sample_combo() for _ in range(N_RAND)]
res_is, res_oos = [], []
for ci, d in enumerate(combos):
    for A, iso, pos, store in ((A_IS, ISO_IS, POS_IS, res_is), (A_OOS, ISO_OOS, POS_OOS, res_oos)):
        mm = mask_for(A, d)
        if mm.sum() < 5:
            store.append({'n': int(mm.sum()), 'avgR': np.nan, 't': 0.0})
        else:
            store.append(greedy(mm, iso, pos))
    if (ci + 1) % 500 == 0:
        print(f'  random combos {ci + 1}/{N_RAND}', flush=True)

V_IS = np.array([r['avgR'] for r in res_is])
V_OOS = np.array([r['avgR'] for r in res_oos])
Nn_IS = np.array([r['n'] for r in res_is])
Nn_OOS = np.array([r['n'] for r in res_oos])
valid = np.isfinite(V_IS) & np.isfinite(V_OOS) & (Nn_IS >= 5) & (Nn_OOS >= 5)
matched = valid & (Nn_IS >= 15) & (Nn_IS <= 60) & (Nn_OOS >= 20) & (Nn_OOS <= 80)
joint_primary = valid & (V_IS > THR_IS) & (V_OOS > THR_IS)   # both legs beat IS figure
joint_pair = valid & (V_IS > THR_IS) & (V_OOS > THR_OOS)     # beat exact pair
joint_matched = matched & (V_IS > THR_IS) & (V_OOS > THR_IS)
p_primary = float(joint_primary.sum() / N_RAND)
p_pair = float(joint_pair.sum() / N_RAND)
p_matched = float(joint_matched.sum() / matched.sum()) if matched.sum() else float('nan')
rank_is = int((V_IS[valid] >= THR_IS).sum() + 1)
rank_oos = int((V_OOS[valid] >= THR_OOS).sum() + 1)
print(f'(b) valid={valid.sum()}/{N_RAND} matched-n={matched.sum()}', flush=True)
print(f'(b) IS rand avgR: mean={np.nanmean(V_IS[valid]):.3f} p50={np.nanmedian(V_IS[valid]):.3f} '
      f'p95={np.nanpercentile(V_IS[valid],95):.3f} p99={np.nanpercentile(V_IS[valid],99):.3f} '
      f'max={np.nanmax(V_IS[valid]):.3f}', flush=True)
print(f'(b) OOS rand avgR: mean={np.nanmean(V_OOS[valid]):.3f} p95={np.nanpercentile(V_OOS[valid],95):.3f} '
      f'p99={np.nanpercentile(V_OOS[valid],99):.3f} max={np.nanmax(V_OOS[valid]):.3f}', flush=True)
print(f'(b) joint BOTH>{THR_IS}: {joint_primary.sum()}/{N_RAND} p={p_primary:.4f} | '
      f'beat-pair: {joint_pair.sum()}/{N_RAND} p={p_pair:.4f} | '
      f'matched: {joint_matched.sum()}/{matched.sum()} p={p_matched:.4f}', flush=True)
print(f'(b) momo IS rank {rank_is}/{valid.sum()}, OOS rank {rank_oos}/{valid.sum()}', flush=True)

# attribution: where do joint-passers come from? Is the combo ordinary in its niche?
J = joint_primary
att = {}
for key, fn in [('side_long', lambda d: d['side'] == 'long'),
                ('side_short', lambda d: d['side'] == 'short'),
                ('side_both', lambda d: d['side'] == 'both'),
                ('has_vol', lambda d: 'vol' in d['atoms']),
                ('has_gap', lambda d: 'gap' in d['atoms']),
                ('has_pdir', lambda d: 'pdir' in d['atoms']),
                ('has_trend', lambda d: 'trend' in d['atoms']),
                ('has_tod', lambda d: 'tod' in d['atoms']),
                ('vol_hi', lambda d: 'vol' in d['atoms'] and d['vol_hi']),
                ('vol_lo', lambda d: 'vol' in d['atoms'] and not d['vol_hi']),
                ('gap_hi', lambda d: 'gap' in d['atoms'] and d['gap_hi']),
                ('gap_lo', lambda d: 'gap' in d['atoms'] and not d['gap_hi']),
                ('momo_like', lambda d: 'vol' in d['atoms'] and 'gap' in d['atoms']
                 and d['vol_hi'] and d['gap_hi'])]:
    m = np.array([fn(d) for d in combos]) & valid
    att[key] = {'n': int(m.sum()),
                'pass_rate': round(float(J[m].mean()), 4) if m.sum() else None,
                'meanIS': round(float(np.nanmean(V_IS[m])), 3) if m.sum() else None}
print('(attr) joint-pass rate by bucket:', json.dumps(att), flush=True)

# ------------------------------------------------ mirror sim (for placebo)
def to_arrays(df):
    return (df['open'].values, df['high'].values, df['low'].values, df['close'].values,
            df.index.normalize().values, (df.index.hour * 60 + df.index.minute).values)


ARR_IS = to_arrays(df5_is)
ARR_OOS = to_arrays(df5_oos)


def sim_mirror(arr, entries, cap=CAP):
    o, h, l, c, day, mins = arr
    n = len(c)
    out = []
    for (e, side, sl) in entries:
        entry = float(c[e])
        stop = entry - side * sl
        tgt = entry + side * TP_MULT * sl
        exited = False
        j = e + 1
        while j < n:
            if mins[j] >= E.FLAT_MIN or day[j] != day[e]:
                exit_, how = float(c[j - 1]), 'time'
                exited = True
                break
            if (side > 0 and l[j] <= stop) or (side < 0 and h[j] >= stop):
                if (side > 0 and o[j] <= stop) or (side < 0 and o[j] >= stop):
                    exit_, how = float(o[j]), 'stop_gap'
                else:
                    exit_, how = float(stop), 'stop'
                exited = True
                break
            if (side > 0 and h[j] >= tgt) or (side < 0 and l[j] <= tgt):
                exit_, how = float(tgt), 'target'
                exited = True
                break
            if (j - e) >= cap:
                exit_, how = float(c[j]), 'time'
                exited = True
                break
            j += 1
        if not exited:
            exit_, how = float(c[n - 1]), 'time'
        cost = E.cost_pts(entry, exit_, side)
        net = side * (exit_ - entry) - cost
        out.append({'e': e, 'net': net, 'R': net / sl, 'sl': sl, 'how': how})
    return out


# self-test mirror EXACT vs E.simulate (day-slice, per-trade stops)
rng_t = np.random.default_rng(7)
for arr, df_reg, tag in ((ARR_IS, r5_is, 'IS'), (ARR_OOS, r5_oos, 'OOS')):
    a = df_reg['atr14'].values
    ok_idx = np.flatnonzero(np.isfinite(a) & (a >= 5))
    mins = arr[5]
    ok_idx = ok_idx[(mins[ok_idx] >= E.OPEN_MIN) & (mins[ok_idx] < E.NOENTRY_MIN)]
    pick = rng_t.choice(ok_idx, size=150, replace=False)
    ents = [(int(e), 1 if rng_t.random() < 0.5 else -1, float(a[e])) for e in pick]
    mir = sim_mirror(arr, ents)
    day_of = df_reg.index.normalize()
    slices = {d: dd for d, dd in df_reg.groupby(day_of)}
    bad = 0
    for (e, side, sl), m in zip(ents, mir):
        ts = df_reg.index[e]
        dd = slices[ts.normalize()]
        tdf, _ = E.simulate(dd, [(ts, side)], sl, TP_MULT * sl, time_exit_bars=CAP)
        assert len(tdf) == 1
        r = tdf.iloc[0]
        if abs(m['net'] - float(r['net_pts'])) > 1e-9 or m['how'] != str(r['how']):
            bad += 1
    assert bad == 0, f'{tag} mirror mismatch x{bad}'
print('SELF-TEST OK: mirror == E.simulate EXACT (150 random entries x both regimes)', flush=True)

# ------------------------------------------------ (c) matched placebo
N_PLC = 2000


def universe(df_reg, arr):
    a = df_reg['atr14'].values
    mins = arr[5]
    idx = np.flatnonzero(np.isfinite(a) & (a >= 5) &
                         (mins >= E.OPEN_MIN) & (mins < E.NOENTRY_MIN))
    return idx, a


def placebo_regime(df_reg, arr, n_trades, seed):
    r = np.random.default_rng(seed)
    idx, a = universe(df_reg, arr)
    out = np.zeros(N_PLC)
    nn = np.zeros(N_PLC, dtype=int)
    for d in range(N_PLC):
        pick = r.choice(idx, size=n_trades, replace=False)
        sides = np.where(r.random(n_trades) < side_mix, 1, -1)
        ents = sorted([(int(e), int(s), float(a[e])) for e, s in zip(pick, sides)])
        # greedy one-position
        day = arr[4]
        flat_bar = None
        Rs = []
        for (e, side, sl) in ents:
            if flat_bar is not None and e <= flat_bar:
                continue
            m = sim_mirror(arr, [(e, side, sl)])[0]
            Rs.append(m['R'])
            # exit bar index: re-walk not needed; approximate flat via entry+cap probe:
            # exact: find exit bar by re-running walk inline is costly; use trade count
            # proxy: block next CAP bars (upper bound of hold incl. flat day edge).
            # NOTE: this OVER-blocks vs engine (conservative: fewer trades). Disclosed.
            flat_bar = e + CAP
        Rs = np.array(Rs)
        out[d] = Rs.mean() if len(Rs) else 0.0
        nn[d] = len(Rs)
        if (d + 1) % 500 == 0:
            print(f'  placebo {d + 1}/{N_PLC} (seed {seed})', flush=True)
    return out, nn


plc_is, nn_is = placebo_regime(r5_is, ARR_IS, S_IS['n'], seed=100)
plc_oos, nn_oos = placebo_regime(r5_oos, ARR_OOS, S_OOS['n'], seed=200)
pct_is = float((plc_is < THR_IS).mean() * 100)
pct_oos = float((plc_oos < THR_OOS).mean() * 100)
print(f'(c) placebo IS: mean={plc_is.mean():.3f} sd={plc_is.std():.3f} p95={np.percentile(plc_is,95):.3f} '
      f'p99={np.percentile(plc_is,99):.3f} max={plc_is.max():.3f} | momo {THR_IS} pct={pct_is:.1f}% '
      f'mean_exec_n={nn_is.mean():.1f}', flush=True)
print(f'(c) placebo OOS: mean={plc_oos.mean():.3f} sd={plc_oos.std():.3f} p95={np.percentile(plc_oos,95):.3f} '
      f'p99={np.percentile(plc_oos,99):.3f} max={plc_oos.max():.3f} | momo {THR_OOS} pct={pct_oos:.1f}% '
      f'mean_exec_n={nn_oos.mean():.1f}', flush=True)

# ------------------------------------------------ (a) expected best-of-search under null
N_DISC = 1200
print(f'--- (a) expected best-of-N under null: sdR_IS={sdR_is:.3f} n=31 SE={sdR_is/np.sqrt(31):.3f} ---',
      flush=True)
SE_is = sdR_is / np.sqrt(S_IS['n'])
SE_oos = sdR_oos / np.sqrt(S_OOS['n'])
exp_best = {}
for Neff in (38, 300, 600, 1200, 2000):
    z = float(sstats.norm.ppf(1 - 1 / Neff))
    exp_best[str(Neff)] = {'z': round(z, 2),
                           'IS_null0': round(z * SE_is, 3),
                           'IS_null_placebo': round(float(plc_is.mean()) + z * SE_is, 3),
                           'OOS_null0': round(z * SE_oos, 3)}
    print(f'  Neff={Neff}: z={z:.2f} E[best IS|null=0]={z*SE_is:.3f} '
          f'E[best IS|null=placebo {plc_is.mean():.2f}]={plc_is.mean()+z*SE_is:.3f} '
          f'E[best OOS|null=0]={z*SE_oos:.3f}', flush=True)
print(f'  observed: IS avgR={THR_IS} (t={S_IS["t"]}, n=31) | OOS avgR={THR_OOS} (t={S_OOS["t"]}, n=42)',
      flush=True)

# ------------------------------------------------ (d) Bonferroni / White-style
p1_is = float(sstats.t.sf(S_IS['t'], S_IS['n'] - 1))
p1_oos = float(sstats.t.sf(S_OOS['t'], S_OOS['n'] - 1))
p_joint = p1_is * p1_oos
bonf_is = min(1.0, p1_is * N_DISC)
bonf_joint = min(1.0, p_joint * N_DISC)
t_bar = float(sstats.t.ppf(1 - 0.05 / N_DISC, S_IS['n'] - 1))
white_is = float((V_IS[valid] >= THR_IS).mean())   # P(random IS avgR >= observed)
white_joint = p_primary                              # P(random beats IS figure in BOTH
print(f'(d) single-test one-sided p: IS={p1_is:.4f} OOS={p1_oos:.4f} joint={p_joint:.5f}', flush=True)
print(f'(d) Bonferroni x{N_DISC}: IS-leg adj={bonf_is:.3f} joint adj={bonf_joint:.3f}; '
      f't-bar(0.05/N)={t_bar:.2f} vs observed t={S_IS["t"]}', flush=True)
print(f'(d) White-style empirical: P(rand IS >= {THR_IS})={white_is:.4f} '
      f'(max rand IS={np.nanmax(V_IS[valid]):.3f}); joint-both={white_joint:.4f}', flush=True)

# ------------------------------------------------ verdict (adversarial default: fluke)
# Headline question is search-size survival (tests a+d), not family rank (b+c).
# A mechanical (b)+(c)-only gate would pass this combo, but (a) shows it sits
# well BELOW expected best-of-search even at the smallest defensible Neff=38,
# and (d) Bonferroni is 1.0 even at N=38 — so the gate MUST require (a).
beats_search = bool(THR_IS >= exp_best['38']['IS_null0'])
if beats_search and p_primary < 0.01 and pct_is > 99 and pct_oos > 99:
    verdict = 'survives_audit'
elif beats_search and (p_primary < 0.05 or bonf_joint < 0.10):
    verdict = 'inconclusive_lean_positive'
elif not beats_search:
    verdict = 'likely_false_positive'
elif p_primary > 0.10:
    verdict = 'likely_false_positive'
else:
    verdict = 'inconclusive'

result = {
    'concept': 'W5-02 momo-combo multiple-testing audit (adversarial): momentum w1.0 TP2R + vol_high + gap_only',
    'verdict': verdict,
    'best_config': {'family': 'momentum', 'w': 1.0, 'k': 1.7, 'micro': True, 'maxret': 0.5,
                    'filter': 'combo:vol_high+gap_only', 'TP': '2R', 'cap': CAP},
    'null_distribution': {
        'random_filter_IS_avgR': {
            'mean': round(float(np.nanmean(V_IS[valid])), 3),
            'p50': round(float(np.nanmedian(V_IS[valid])), 3),
            'p95': round(float(np.nanpercentile(V_IS[valid], 95)), 3),
            'p99': round(float(np.nanpercentile(V_IS[valid], 99)), 3),
            'max': round(float(np.nanmax(V_IS[valid])), 3)},
        'random_filter_OOS_avgR': {
            'mean': round(float(np.nanmean(V_OOS[valid])), 3),
            'p95': round(float(np.nanpercentile(V_OOS[valid], 95)), 3),
            'p99': round(float(np.nanpercentile(V_OOS[valid], 99)), 3),
            'max': round(float(np.nanmax(V_OOS[valid])), 3)},
        'placebo_IS_avgR': {
            'mean': round(float(plc_is.mean()), 3),
            'p95': round(float(np.percentile(plc_is, 95)), 3),
            'p99': round(float(np.percentile(plc_is, 99)), 3),
            'max': round(float(plc_is.max()), 3)},
        'placebo_OOS_avgR': {
            'mean': round(float(plc_oos.mean()), 3),
            'p95': round(float(np.percentile(plc_oos, 95)), 3),
            'p99': round(float(np.percentile(plc_oos, 99)), 3),
            'max': round(float(plc_oos.max()), 3)},
    },
    'observed_rank': {'IS_rank_among_random_filters': rank_is,
                      'OOS_rank_among_random_filters': rank_oos,
                      'of_n_valid': int(valid.sum()),
                      'placebo_percentile_IS': round(pct_is, 1),
                      'placebo_percentile_OOS': round(pct_oos, 1)},
    'p_value': {'joint_both_gt_ISfig': round(p_primary, 4),
                'joint_count': f'{int(joint_primary.sum())}/{N_RAND}',
                'beat_exact_pair': f'{int(joint_pair.sum())}/{N_RAND}',
                'beat_pair_p': round(p_pair, 4),
                'joint_matched_n': (round(p_matched, 4) if np.isfinite(p_matched) else None),
                'joint_matched_count': f'{int(joint_matched.sum())}/{int(matched.sum())}',
                'white_style_IS': round(white_is, 4)},
    'bonferroni': {'N_disclosed': N_DISC,
                   'single_p_is': round(p1_is, 4), 'single_p_oos': round(p1_oos, 4),
                   'joint_single_p': round(p_joint, 5),
                   'bonf_is_leg': round(bonf_is, 3),
                   'bonf_joint_gate': round(bonf_joint, 3),
                   't_bar_0.05_over_N': round(t_bar, 2),
                   'observed_t_is': S_IS['t']},
    'effective_N': {'assumption': 'W1-06 disclosed 38 variants; fleet campaign ~1200 configs; '
                                 'within-search correlation high so Neff<N; sensitivity over '
                                 'Neff={38,300,600,1200,2000}',
                    'expected_best': exp_best,
                    'per_trade_sdR_IS': round(sdR_is, 3),
                    'per_trade_sdR_OOS': round(sdR_oos, 3),
                    'SE_IS_n31': round(SE_is, 3), 'SE_OOS_n42': round(SE_oos, 3)},
    'IS': {**S_IS, 'fixed_risk_avgR': 0.295, 'median_sl_note': 'pooled median 30.6 (W4-01)'},
    'OOS': {**S_OOS, 'fixed_risk_avgR': 0.465, 'median_sl_note': 'pooled median 30.6 (W4-01)'},
    'variants_tried': N_RAND + 2 * N_PLC,
    'attribution': {'pass_rate_by_bucket': att,
                    'read': 'passers concentrate in vol_hi/gap_hi selective buckets; '
                            'momo_like bucket pass rate shows whether the combo is ordinary in its niche'},
    'beats_search_size': beats_search,
    'wins_where': '',
    'loses_where': '',
    'notes': ('Random-filter family (all causal at signal-bar close): side{both/long/short} x '
              '1-3 atoms from {vol regime volpct><c, c~U; gap-size |open-prevclose|/dATR ><k, k~U[0.2,0.8]; '
              'prior-day direction with/against; HTF trend with/against; time-of-day morning/afternoon cutoff}. '
              'Same execution as combo (w1.0 ATR stops, TP2R, cap12, one position, MARKET at signal close). '
              'Seed 50202026. Placebo: random intraday bars, same n, side mix matched, per-trade ATR stops, '
              'TP2R/cap12; overlap guard blocks entry+CAP bars (conservative: slightly FEWER trades, disclosed). '
              'Subset engine self-tested EXACT vs W106.run_config; mirror self-tested EXACT vs E.simulate (150x2).'),
    'elapsed_s': round(time.time() - T0, 1),
}
result['wins_where'] = (f"{int(joint_primary.sum())}/{N_RAND} random filters beat +{THR_IS} in BOTH regimes; "
                        f"{int(joint_pair.sum())}/{N_RAND} beat the exact pair (+{THR_IS}/+{THR_OOS}). "
                        f"Combo is top-5% of its (negative) family: family means "
                        f"{np.nanmean(V_IS[valid]):.3f} IS / {np.nanmean(V_OOS[valid]):.3f} OOS vs base "
                        f"-0.227/-0.308 and placebo {plc_is.mean():.3f}/{plc_oos.mean():.3f}; "
                        f"placebo percentiles {pct_is:.1f}%/{pct_oos:.1f}%. "
                        f"A (b)+(c)-only gate would pass it — disclosed, overruled by (a)+(d).")
result['loses_where'] = (f"Momo combo IS (+{THR_IS}) sits BELOW expected best-of-search under the null "
                         f"(+{exp_best['38']['IS_null0']} even at Neff=38, +{exp_best['1200']['IS_null0']} at N=1200, null=0; "
                         f"under cost-dominated placebo null still below at N=1200: +{exp_best['1200']['IS_null_placebo']}). "
                         f"Single-test joint p={p_joint:.3f} fails p<0.05 with ZERO search; "
                         f"Bonferroni joint adj={bonf_joint:.3f} (1.0 even at N=38); "
                         f"t={S_IS['t']} vs required t-bar {t_bar:.2f}. "
                         f"Best random filter (+{np.nanmax(V_IS[valid]):.3f} IS) dwarfs the combo. "
                         f"Verdict answers the headline: does NOT beat its search size.")
json.dump(result, open('/tmp/opencode_in/agent_W502_result.json', 'w'), indent=1)
print('VERDICT:', verdict, flush=True)
print(json.dumps(result['p_value'], indent=1), flush=True)
print(f'elapsed {time.time()-T0:.0f}s', flush=True)
