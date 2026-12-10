"""W2-02: expand W1-07 sample — third regime (2021/OOS2) + per-year breakdown + pooled CI.

W1-07 best (faithful, zero search): drive, window=1, k=1.2, disp=True,
sides='long', w=1.5 (stop=1.5*ATR14), no TP, HOLD-TO-CLOSE, market entry at
drive-bar close via honest_engine.simulate. Per-trade R mirrors W1-07 exactly:
engine runs with fixed sl=w*median_ATR(signals in sample), then
R_trade = net_pts / (w * own_ATR_at_signal).
"""
import sys, json, os
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np, pandas as pd
import honest_engine as E

CFG = dict(kind='drive', window=1, k=1.2, disp=True, sides='long',
           w=1.5, tpm=2.0, tcap='hold')
OOS2_PATH = '/tmp/opencode_in/nifty_5m_OOS2.pkl'

def add_atr(df, n=14):
    h = df['high'].values; l = df['low'].values; c = df['close'].values
    tr = np.zeros(len(df)); tr[0] = h[0] - l[0]
    for i in range(1, len(df)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i-1]), abs(l[i] - c[i-1]))
    return pd.Series(tr, index=df.index).ewm(alpha=1/n, min_periods=n, adjust=False).mean()

def gen_drive(df, atr, window=1, k=1.2, disp=True, sides='long'):
    sigs = []
    for day, g in df.groupby(df.index.normalize()):
        idx = list(g.index)
        if len(idx) < 2:
            continue
        for b in range(min(window, len(idx))):
            tsb = idx[b]; loc = df.index.get_loc(tsb)
            if loc < 15:
                continue
            o = df['open'].iloc[loc]; hh = df['high'].iloc[loc]
            ll = df['low'].iloc[loc]; cc = df['close'].iloc[loc]
            a = atr.iloc[loc-1]
            if not np.isfinite(a) or a <= 0:
                continue
            if abs(cc - o) < k * a:
                continue
            rng = hh - ll
            if rng <= 0:
                continue
            pos = (cc - ll) / rng
            side = 1 if cc > o else -1
            if side > 0 and pos < 0.6:
                continue
            if side < 0 and pos > 0.4:
                continue
            if disp:
                ph = df['high'].iloc[loc-3:loc].max(); pl = df['low'].iloc[loc-3:loc].min()
                if side > 0 and not (cc > ph):
                    continue
                if side < 0 and not (cc < pl):
                    continue
            if sides == 'long' and side < 0:
                continue
            sigs.append((tsb, side, {'atr': float(a), 'day': str(day.date())}))
            break
    return sigs

def evaluate(df15, atr, label):
    """Mirror W1-07: fixed engine sl = w*median ATR, per-trade R with own ATR."""
    w = CFG['w']
    sigs = gen_drive(df15, atr, CFG['window'], CFG['k'], CFG['disp'], CFG['sides'])
    if not sigs:
        return dict(n=0, avgR=None, t=None, win=None, PF=None, net=0.0,
                    gap=0.0, mix={}, med_sl=None), np.array([]), sigs
    med_atr = float(np.median([s[2]['atr'] for s in sigs]))
    sl_pts = w * med_atr
    tdf, _ = E.simulate(df15, [(t, s) for t, s, _ in sigs], sl_pts, None,
                        time_exit_bars=None)
    if len(tdf) == 0:
        return dict(n=0, avgR=None, t=None, win=None, PF=None, net=0.0,
                    gap=0.0, mix={}, med_sl=round(sl_pts, 1)), np.array([]), sigs
    amap = {t: m['atr'] for t, s, m in sigs}
    Rs = np.array([r['net_pts'] / (w * amap.get(r['t_in'], med_atr))
                   for _, r in tdf.iterrows()])
    n = len(Rs)
    tstat = float(Rs.mean() / (Rs.std(ddof=1) / np.sqrt(n))) if n > 1 and Rs.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    wins = int((net > 0).sum()); gp = float(net[net > 0].sum()); gl = float(-net[net < 0].sum())
    pf = round(gp / gl, 2) if gl > 0 else 0.0
    gap = int((tdf['how'] == 'stop_gap').sum())
    return dict(n=n, avgR=round(float(Rs.mean()), 3), t=round(tstat, 2),
                win=round(100 * wins / n, 1), PF=pf, net=round(float(net.sum()), 1),
                gap=round(100 * gap / n, 1), mix=tdf['how'].value_counts().to_dict(),
                med_sl=round(sl_pts, 1)), Rs, sigs

# ---- load IS / OOS (faithful: separate ATR exactly like W1-07) ----
IS5 = E.load('IS'); OOS5 = E.load('OOS')
IS15 = E.resample(IS5, '15m'); OOS15 = E.resample(OOS5, '15m')
res_IS, Rs_IS, _ = evaluate(IS15, add_atr(IS15), 'IS')
res_OOS, Rs_OOS, _ = evaluate(OOS15, add_atr(OOS15), 'OOS')
print('IS :', res_IS)
print('OOS:', res_OOS)
repro_ok = (res_IS['n'] == 52 and res_IS['avgR'] == 0.338 and
            res_OOS['n'] == 41 and res_OOS['avgR'] == 0.335)
print('REPRO_W107_EXACT:', repro_ok)

# ---- OOS2 (2021): check / fetch was attempted ----
oos2_status = 'absent'
res_OOS2 = dict(n=0, avgR=None, t=None, win=None, PF=None, note='no 2021 data')
Rs_OOS2 = np.array([])
if os.path.exists(OOS2_PATH):
    try:
        d2 = pd.read_pickle(OOS2_PATH)
        if d2 is not None and len(d2):
            d2 = d2.sort_index()[~d2.index.duplicated(keep='first')]
            D15 = E.resample(d2[['open', 'high', 'low', 'close']].astype(float), '15m')
            res_OOS2, Rs_OOS2, _ = evaluate(D15, add_atr(D15), 'OOS2')
            oos2_status = f'present {d2.index.min()}->{d2.index.max()} shape={d2.shape}'
        else:
            oos2_status = 'file exists but empty'
    except Exception as ex:
        oos2_status = f'unreadable: {ex}'
print('OOS2:', oos2_status, res_OOS2)

# ---- per-year breakdown on available data ----
FULL5 = pd.concat([OOS5, IS5]).sort_index()
FULL5 = FULL5[~FULL5.index.duplicated(keep='first')]
FULL15 = E.resample(FULL5, '15m')
ATR_FULL = add_atr(FULL15)
per_year = {}
pooled_Rs = []
for yr in sorted(set(FULL15.index.year)):
    sl = FULL15[FULL15.index.year == yr]
    if (sl.index.normalize().nunique() < 5):
        continue
    atr = ATR_FULL.loc[sl.index]
    r, Rs, _ = evaluate(sl, atr, str(yr))
    r['bars'] = len(sl)
    r['days'] = int(sl.index.normalize().nunique())
    per_year[str(yr)] = r
    pooled_Rs.append(Rs)
    print(yr, r)
# ---- pooled: ONE consistent run (global median stop on full series) ----
# Per-year cells above each use their own-year median stop (internally consistent
# but not combinable). For a combinable pooled number, re-run on FULL15 with a
# single global-median stop, mirroring W1-07's construction on the pooled set.
sigs_full = gen_drive(FULL15, ATR_FULL, CFG['window'], CFG['k'], CFG['disp'], CFG['sides'])
med_full = float(np.median([s[2]['atr'] for s in sigs_full]))
tdf_full, _ = E.simulate(FULL15, [(t, s) for t, s, _ in sigs_full],
                         CFG['w'] * med_full, None, time_exit_bars=None)
amap_full = {t: m['atr'] for t, s, m in sigs_full}
pooled_Rs = np.array([r['net_pts'] / (CFG['w'] * amap_full.get(r['t_in'], med_full))
                      for _, r in tdf_full.iterrows()])
print('POOLED_RUN: n_signals=%d n_trades=%d med_sl=%.1f' % (len(sigs_full), len(tdf_full), CFG['w'] * med_full))

# ---- pooled stats + bootstrap 95% CI ----
rng = np.random.default_rng(7)
B = 10000
means = np.array([rng.choice(pooled_Rs, size=len(pooled_Rs), replace=True).mean()
                  for _ in range(B)]) if len(pooled_Rs) else np.array([0.0])
n = len(pooled_Rs)
avg = float(pooled_Rs.mean()) if n else 0.0
sd = float(pooled_Rs.std(ddof=1)) if n > 1 else 0.0
tstat = float(avg / (sd / np.sqrt(n))) if n > 1 and sd > 0 else 0.0
net_all = IS5 is not None  # placeholder guard
pooled = dict(n=n, avgR=round(avg, 3),
              ci_low=round(float(np.percentile(means, 2.5)), 3),
              ci_high=round(float(np.percentile(means, 97.5)), 3),
              t=round(tstat, 2),
              win=round(100 * float((pooled_Rs > 0).mean()), 1) if n else None)
print('POOLED:', pooled)

# ---- placebo matched-frequency on pooled set (no new regime exists) ----
pl = E.placebo(FULL15, n, side_mix=1.0,
               sl_pts=float(np.median([res_IS['med_sl'], res_OOS['med_sl']])),
               tp_pts=None, seed=7, reps=20)
# NOTE: tp_pts=None -> hold-to-close placebo matches HOLD-TO-CLOSE strategy.
placebo_pooled = dict(mean=round(float(np.mean(pl)), 3), sd=round(float(np.std(pl)), 3),
                      vals=[round(float(x), 3) for x in pl],
                      note='hold-to-close placebo (tp=None), long-only, n matched to pooled')
print('PLACEBO_POOLED:', placebo_pooled)

# ---- verdict ----
oos2_pos = res_OOS2.get('avgR') is not None and res_OOS2['avgR'] > 0
if oos2_status == 'absent' or res_OOS2.get('n', 0) == 0:
    if pooled['ci_low'] > 0:
        verdict = 'holds_no_third_regime'
    else:
        verdict = 'thin_regime_dependent'
else:
    verdict = 'works' if oos2_pos else 'regime_dependent'

res = dict(
    concept='W2-02 third-regime (2021) + per-year expansion of W1-07 opening-drive 15m',
    verdict=verdict,
    best_config=CFG,
    IS=res_IS, OOS=res_OOS,
    OOS2=dict(status=oos2_status, **res_OOS2),
    pooled=pooled,
    per_year=per_year,
    attribution=dict(kind='drive_hold_to_close',
                     repro_W107_exact=repro_ok),
    placebo_IS='see W1-07 (mean -0.092, max +0.129)',
    placebo_OOS='see W1-07 (mean -0.18, max +0.11)',
    placebo_pooled=placebo_pooled,
    variants_tried=1,
    wins_where='tbd from per-year',
    loses_where='tbd from per-year',
    notes=('Faithful W1-07 re-implementation, ZERO search (1 config). '
           '2021 fetch attempted via fetch_oos2.py (12 monthly V3 chunks, all empty) + '
           'manual Jun/Nov/Dec-2021 probes (0 rows): Upstox V3 retention floor ~= Jan 2022, '
           'so no third regime exists. Per-year + pooled (n=93) + bootstrap CI on available data only.')
)
json.dump(res, open('/tmp/opencode_in/agent_W202_result.json', 'w'), indent=1)
print('VERDICT:', verdict)
print('wrote /tmp/opencode_in/agent_W202_result.json')
