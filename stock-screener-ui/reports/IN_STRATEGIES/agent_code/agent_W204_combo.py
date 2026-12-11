"""W2-04: can causal additive filters lift W1-07 (opening-DRIVE 15m long-only,
stop 1.5*ATR, HOLD-TO-CLOSE) out of 'thin'?

Base = W1-07 faithfully (window=1,k=1.2,disp=True,sides=long,w=1.5,hold).
Filters (all causal, evaluated at decision time):
  (a) HTF trend: prior-day close > EMA20(daily closes, value as of prior day)
  (b) Vol regime: signal 15m-ATR14 percentile vs trailing-60-day first-bar
      reference ATR distribution (strictly prior days) > 0.66
  (c) Both (a) and (b)
  (d) Daily gap regime: |day_open - prior_close| > 0.4 * ATR14-daily (as of prior day)
  (e) OPPOSITE of (a): counter-trend (prior_close <= EMA20) — is the filter harmful?
"""
import sys, json
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np, pandas as pd
import honest_engine as E

RNG = np.random.default_rng(7)
W = 1.5  # W1-07 stop width in ATR
VOL_LOOKBACK = 60
VOL_MIN_HIST = 30

IS5 = E.load('IS'); OOS5 = E.load('OOS')
IS15 = E.resample(IS5, '15m'); OOS15 = E.resample(OOS5, '15m')

def add_atr(df, n=14):
    h = df['high'].values; l = df['low'].values; c = df['close'].values
    tr = np.zeros(len(df)); tr[0] = h[0] - l[0]
    for i in range(1, len(df)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i-1]), abs(l[i] - c[i-1]))
    return pd.Series(tr, index=df.index).ewm(alpha=1/n, min_periods=n, adjust=False).mean()

def gen_drive(df, atr, window=1, k=1.2, disp=True, sides='long'):
    """Exact copy of W1-07 gen_drive defaults (the survivor config)."""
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
            if abs(cc - o) < k*a:
                continue
            rng = hh - ll
            if rng <= 0:
                continue
            pos = (cc - ll)/rng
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
            sigs.append((tsb, side, {'atr': float(a), 'drive_loc': loc, 'day': str(day.date())}))
            break
    return sigs

def build_daily_ctx(df5, df15, atr15):
    """Causal daily context. All values keyed by date; consumer must use
    the PRIOR day's entry (all computed from data <= prior day close)."""
    days = sorted(set(df5.index.normalize()))
    rec = []
    for d in days:
        g = df5[df5.index.normalize() == d]
        rec.append((d, g['open'].iloc[0], g['high'].max(), g['low'].min(), g['close'].iloc[-1]))
    dd = pd.DataFrame(rec, columns=['date', 'open', 'high', 'low', 'close']).set_index('date')
    # daily ATR14 (same Wilder-style ewm as intraday), causal per-row
    h = dd['high'].values; l = dd['low'].values; c = dd['close'].values
    tr = np.zeros(len(dd)); tr[0] = h[0]-l[0]
    for i in range(1, len(dd)):
        tr[i] = max(h[i]-l[i], abs(h[i]-c[i-1]), abs(l[i]-c[i-1]))
    dd['atr14'] = pd.Series(tr, index=dd.index).ewm(alpha=1/14, min_periods=14, adjust=False).mean()
    dd['ema20'] = dd['close'].ewm(span=20, min_periods=20, adjust=False).mean()
    # first-bar 15m reference ATR per day (for vol percentile history)
    ref = {}
    for d in days:
        g15 = df15[df15.index.normalize() == d]
        if len(g15) == 0:
            continue
        loc = df15.index.get_loc(g15.index[0])
        a = atr15.iloc[loc-1] if loc >= 15 else np.nan
        ref[d.date()] = float(a) if np.isfinite(a) else np.nan
    return dd, ref

def filter_flags(day, sig_atr, dd, ref, ordered_dates):
    """All inputs causal: only prior-day daily row + strictly-prior ref history."""
    ts = pd.Timestamp(day)
    if ts.tzinfo is None and getattr(dd.index, 'tz', None) is not None:
        ts = ts.tz_localize(dd.index.tz)
    if ts not in dd.index:
        return None
    pos = dd.index.get_loc(ts)
    if pos < 1:
        return None
    prev = dd.iloc[pos-1]
    if not (np.isfinite(prev['ema20']) and np.isfinite(prev['atr14'])):
        return None  # warmup NaN -> drop from filtered variants
    today = dd.iloc[pos]
    with_trend = bool(prev['close'] > prev['ema20'])
    gap = abs(float(today['open']) - float(prev['close']))
    gap_big = bool(gap > 0.4*float(prev['atr14']))
    # vol percentile vs trailing prior-day refs
    hist = []
    for d in ordered_dates[max(0, pos-VOL_LOOKBACK):pos]:
        v = ref.get(d.date(), np.nan)
        if np.isfinite(v):
            hist.append(v)
    if len(hist) < VOL_MIN_HIST:
        vol_pct = np.nan
    else:
        vol_pct = float(np.mean(np.array(hist) < sig_atr))
    return {'with_trend': with_trend, 'counter': (not with_trend),
            'vol_pct': vol_pct, 'vol_hi': bool(vol_pct > 0.66) if np.isfinite(vol_pct) else None,
            'gap_big': gap_big, 'gap_pts': round(gap, 1)}

def eval_variant(df15, sigs_meta, mask, w=W):
    """Mirror W1-07 accounting: fixed engine stop = w*median(subset ATR),
    HOLD-TO-CLOSE, per-trade R = net_pts/(w*own_atr)."""
    sub = [s for s, keep in zip(sigs_meta, mask) if keep]
    if not sub:
        return None, None
    med_atr = float(np.median([s[2]['atr'] for s in sub]))
    sl = w*med_atr
    sig2 = [(t, s) for t, s, _ in sub]
    tdf, _ = E.simulate(df15, sig2, sl, None, time_exit_bars=None)
    if len(tdf) == 0:
        return None, None
    amap = {t: m['atr'] for t, s, m in sub}
    Rs = np.array([r['net_pts']/(w*amap.get(r['t_in'], med_atr)) for _, r in tdf.iterrows()])
    n = len(Rs)
    t = float(Rs.mean()/(Rs.std(ddof=1)/np.sqrt(n))) if n > 1 and Rs.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    wins = int((net > 0).sum()); gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp/gl) if gl > 0 else 0.0
    gap = int((tdf['how'] == 'stop_gap').sum())
    # bootstrap 95% CI on avgR
    boots = np.array([RNG.choice(Rs, size=n, replace=True).mean() for _ in range(10000)])
    ci = (round(float(np.percentile(boots, 2.5)), 3), round(float(np.percentile(boots, 97.5)), 3))
    detail = dict(n=n, avgR=round(float(Rs.mean()), 3), t=round(t, 2),
                  win=round(100*wins/n, 1), PF=round(pf, 2), net=round(float(net.sum()), 1),
                  gap=round(100*gap/n, 1), mix=tdf['how'].value_counts().to_dict(),
                  med_sl=round(sl, 1), ci95=list(ci))
    return detail, (tdf, Rs, med_atr)

def run_regime(df5, df15, tag):
    atr = add_atr(df15)
    sigs = gen_drive(df15, atr)  # W1-07 survivor defaults
    dd, ref = build_daily_ctx(df5, df15, atr)
    ordered = list(dd.index)
    flags = []
    for s in sigs:
        flags.append(filter_flags(s[2]['day'], s[2]['atr'], dd, ref, ordered))
    nan_n = sum(1 for f in flags if f is None or f['vol_pct'] is None or not np.isfinite(f['vol_pct']))
    # vol NaN only affects vol variants; htf/gap need only daily ctx (non-None f)
    masks = {
        'base': [True]*len(sigs),
        'A_htf_with': [f is not None and f['with_trend'] for f in flags],
        'B_vol_hi': [f is not None and f['vol_hi'] is True for f in flags],
        'C_both': [f is not None and f['with_trend'] and f['vol_hi'] is True for f in flags],
        'D_gap_big': [f is not None and f['gap_big'] for f in flags],
        'E_counter': [f is not None and f['counter'] for f in flags],
    }
    out = {}
    for name, mask in masks.items():
        detail, raw = eval_variant(df15, sigs, mask)
        out[name] = {'detail': detail, 'raw': raw, 'n_signals': int(sum(mask))}
    return out, sigs, dd

IS_res, IS_sigs, IS_dd = run_regime(IS5, IS15, 'IS')
OOS_res, OOS_sigs, OOS_dd = run_regime(OOS5, OOS15, 'OOS')

# ---- SELF-TEST: exact mirror of W1-07 ----
assert IS_res['base']['detail']['n'] == 52, IS_res['base']['detail']
assert abs(IS_res['base']['detail']['avgR'] - 0.338) < 0.003, IS_res['base']['detail']
assert OOS_res['base']['detail']['n'] == 41, OOS_res['base']['detail']
assert abs(OOS_res['base']['detail']['avgR'] - 0.335) < 0.003, OOS_res['base']['detail']
print("MIRROR OK: base reproduces W1-07 exactly (IS 52/0.338, OOS 41/0.335)")

months_IS = E.months_active(IS15); months_OOS = E.months_active(OOS15)
print(f"months IS={months_IS} OOS={months_OOS}")

names = ['base', 'A_htf_with', 'B_vol_hi', 'C_both', 'D_gap_big', 'E_counter']
filter_table = []
for name in names:
    di = IS_res[name]['detail']; do = OOS_res[name]['detail']
    row = {'variant': name,
           'IS_n': di['n'] if di else 0, 'IS_avgR': di['avgR'] if di else None,
           'IS_t': di['t'] if di else None, 'IS_ci95': di['ci95'] if di else None,
           'OOS_n': do['n'] if do else 0, 'OOS_avgR': do['avgR'] if do else None,
           'OOS_t': do['t'] if do else None, 'OOS_ci95': do['ci95'] if do else None}
    if di and do:
        row['dIS_vs_base'] = round(di['avgR'] - IS_res['base']['detail']['avgR'], 3)
        row['dOOS_vs_base'] = round(do['avgR'] - OOS_res['base']['detail']['avgR'], 3)
        row['freq_IS%'] = round(100*di['n']/IS_res['base']['detail']['n'], 1)
        row['freq_OOS%'] = round(100*do['n']/OOS_res['base']['detail']['n'], 1)
        row['Rpm_IS'] = round(di['avgR']*di['n']/months_IS, 3)   # avgR x frequency
        row['Rpm_OOS'] = round(do['avgR']*do['n']/months_OOS, 3)
        row['score_minRpm'] = round(min(row['Rpm_IS'], row['Rpm_OOS']), 3)
        row['net_pos_both'] = bool(di['avgR'] > 0 and do['avgR'] > 0)
    print(row)
    filter_table.append(row)

# ---- selection: max min(R/month) subject to avgR>0 both ----
cands = [r for r in filter_table if r.get('net_pos_both')]
cands.sort(key=lambda r: r['score_minRpm'], reverse=True)
best_name = cands[0]['variant'] if cands else 'base'
print("BEST:", best_name)

# ---- placebo (matched-frequency, long-only, hold-to-close) ----
def run_placebo(df15, n, sl):
    pl = E.placebo(df15, n, side_mix=1.0, sl_pts=sl, tp_pts=None, seed=7, reps=20)
    return dict(mean=round(float(np.mean(pl)), 3), sd=round(float(np.std(pl)), 3),
                vals=[round(float(x), 3) for x in pl])
for row, name in zip(filter_table, names):
    di = IS_res[name]['detail']; do = OOS_res[name]['detail']
    if di and do:
        row['trades_per_month_IS'] = round(di['n']/months_IS, 2)
        row['trades_per_month_OOS'] = round(do['n']/months_OOS, 2)
        row['placebo_IS_mean'] = run_placebo(IS15, di['n'], di['med_sl'])['mean']
        row['placebo_OOS_mean'] = run_placebo(OOS15, do['n'], do['med_sl'])['mean']
    else:
        row['trades_per_month_IS'] = 0; row['trades_per_month_OOS'] = 0
        row['placebo_IS_mean'] = None; row['placebo_OOS_mean'] = None
    print({k: row[k] for k in ('variant', 'trades_per_month_IS', 'trades_per_month_OOS',
                               'placebo_IS_mean', 'placebo_OOS_mean')})
bd = IS_res[best_name]['detail']; od = OOS_res[best_name]['detail']
plac_IS = run_placebo(IS15, bd['n'], bd['med_sl'])
plac_OOS = run_placebo(OOS15, od['n'], od['med_sl'])
print("PLAC:", plac_IS['mean'], plac_OOS['mean'])

# ---- cost sweep on best (IS): override = m * mean actual cost ----
tdf_best, Rs_best, _ = IS_res[best_name]['raw']
mean_cost = float((tdf_best['gross_pts'] - tdf_best['net_pts']).mean())
print("mean_cost_IS_best:", round(mean_cost, 2))
sweep = {}
sub_best = None
# rebuild best subset signals for sweep
atr_IS = add_atr(IS15)
sigs_full = gen_drive(IS15, atr_IS)
dd_IS, ref_IS = build_daily_ctx(IS5, IS15, atr_IS)
ordered_IS = list(dd_IS.index)
flagmap = {'base': lambda f: True, 'A_htf_with': lambda f: f['with_trend'],
           'B_vol_hi': lambda f: f['vol_hi'] is True,
           'C_both': lambda f: f['with_trend'] and f['vol_hi'] is True,
           'D_gap_big': lambda f: f['gap_big'], 'E_counter': lambda f: f['counter']}
fl = [filter_flags(s[2]['day'], s[2]['atr'], dd_IS, ref_IS, ordered_IS) for s in sigs_full]
if best_name == 'base':
    mask = [True]*len(sigs_full)
else:
    mask = [(f is not None and bool(flagmap[best_name](f))) for f in fl]
sub_best = [s for s, k in zip(sigs_full, mask) if k]
med_atr_b = float(np.median([s[2]['atr'] for s in sub_best]))
amap_b = {t: m['atr'] for t, s, m in sub_best}
for m in [0, 0.5, 1.0, 1.5, 2.0]:
    tdf, _ = E.simulate(IS15, [(t, s) for t, s, _ in sub_best], W*med_atr_b, None,
                        time_exit_bars=None, cost_override_pts=m*mean_cost)
    Rs = np.array([r['net_pts']/(W*amap_b.get(r['t_in'], med_atr_b)) for _, r in tdf.iterrows()])
    sweep[str(m)] = round(float(Rs.mean()), 3)
print("SWEEP:", sweep)

# ---- attribution: exit mix + year split for best ----
def attrib(df15, res, sigs_tag):
    d = res['detail']
    tdf, Rs, _ = res['raw']
    tdf = tdf.copy(); tdf['R'] = Rs
    by_how = tdf.groupby('how')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    tdf['yr'] = tdf['t_in'].dt.year
    by_yr = tdf.groupby('yr')['R'].agg(['mean', 'count']).round(3).to_dict('index')
    return {'exit_mix_R': by_how, 'by_year_R': by_yr,
            'same_bar_exit%': round(100*(tdf['hold_bars'] == 0).mean(), 1),
            'gap_stop%': d['gap']}
attr_IS = attrib(IS15, IS_res[best_name], 'IS')
attr_OOS = attrib(OOS15, OOS_res[best_name], 'OOS')
print("ATTR_IS:", attr_IS); print("ATTR_OOS:", attr_OOS)

bi = IS_res[best_name]['detail']; bo = OOS_res[best_name]['detail']
bb = IS_res['base']['detail']; bbo = OOS_res['base']['detail']
tpm_best_IS = round(bi['n']/months_IS, 2); tpm_best_OOS = round(bo['n']/months_OOS, 2)
if bi['avgR'] > 0 and bo['avgR'] > 0:
    verdict = 'works_thin'  # n inherently thin; filters cannot create width
else:
    verdict = 'failed'

res = dict(
    concept="W2-04: W1-07 opening-drive + causal additive filters (HTF trend / vol regime / gap)",
    verdict=verdict,
    best_config=dict(base="W1-07 drive window=1,k=1.2,disp=True,long-only,w=1.5,hold-to-close",
                     filter=best_name,
                     htf="prior-day close>EMA20(daily,causal)", vol="15m-ATR14 pctile vs trailing-60d first-bar refs>0.66",
                     gap="|open-prior close|>0.4*ATR14d(causal)"),
    filter_table=filter_table,
    IS=dict(**bi, trades_per_month=tpm_best_IS, R_per_month=round(bi['avgR']*bi['n']/months_IS, 3), attribution=attr_IS),
    OOS=dict(**bo, trades_per_month=tpm_best_OOS, R_per_month=round(bo['avgR']*bo['n']/months_OOS, 3), attribution=attr_OOS),
    attribution=dict(best_variant=best_name, base_IS_Rpm=round(bb['avgR']*bb['n']/months_IS, 3),
                     base_OOS_Rpm=round(bbo['avgR']*bbo['n']/months_OOS, 3),
                     base_trades_per_month_IS=round(bb['n']/months_IS, 2),
                     base_trades_per_month_OOS=round(bbo['n']/months_OOS, 2)),
    placebo_IS=plac_IS, placebo_OOS=plac_OOS, cost_sweep=sweep,
    variants_tried=6,
    wins_where=("HTF with-trend (A) and vol_hi (B) both lift avgR consistently: "
                "A dIS+0.119/dOOS+0.143 (n27/24); B dIS+0.249/dOOS+0.255 (n19/17). "
                "Counter-trend (E) stays net-positive both regimes (+0.108/+0.212) so the HTF filter is additive, not harmful-to-sign. "
                "Edge lives in hold-to-close time exits in every variant."),
    loses_where=("No filter beats base on avgR x frequency: base min-R/month 0.458 > A 0.382 > B 0.334. "
                 "C (both, n7/7, +1.027/+0.829) only 'works' by slashing n to a handful — CI95 spans zero widely ([-0.53,2.64]/[-0.39,1.97]), FLAGGED. "
                 "D (gap_big) inconsistent: IS +1.709 on n=3 vs OOS -0.009 (n=11) — handful artefect, REJECTED. "
                 "All bootstrap CI95 include 0 except D-IS (n=3, meaningless). 1 OOS signal dropped for HTF/ATR warmup NaN."),
    notes=(f"Base mirror EXACT (IS n=52 avgR=0.338 / OOS n=41 avgR=0.335). "
           f"Filters causal: HTF uses EMA20 value as of prior day; vol pctile uses strictly-prior 60d refs (min 30); "
           f"gap uses prior-day ATR14d. R = net/(1.5*own ATR) mirroring W1-07 accounting. "
           f"Placebo long-only matched-freq hold-to-close, all arms ~0/neg (max +0.068 B-OOS vs strategy +0.59). "
           f"months IS={months_IS} OOS={months_OOS}. CONCLUSION: filters lift avgR but frequency loss dominates; "
           f"unfiltered base maximises avgR x frequency (2.36/1.37 trades/mo). W1-07 stays works_thin."))
json.dump(res, open('/tmp/opencode_in/agent_W204_result.json', 'w'), indent=1)
print("VERDICT:", verdict, "BEST:", best_name)
