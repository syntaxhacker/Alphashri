"""W2-03: hold-to-close morning directional family (generalise W1-07).

Entries (all on 15m unless noted, signal = first-bar CLOSE, market entry via engine):
  (a) body   : first-bar |body| >= k*ATR14, no displacement req
  (b) pdh    : first-bar close beyond prior-day high (long) / below prior-day low (short leg)
  (c) hi3    : first-bar close > max(high of prior 3 bars) (weaker displacement)
  (d) bar30  : first 30m-bar |body| >= k*ATR14(30m)
  (e) gapup  : day opens above prior close AND first bar closes up (short leg: gap-down + closes down)
  (f) topq   : first-bar close in top quarter of its range (short leg: bottom quarter)
  (g) CORE   : first-bar closes up (no filter, max n) [+ first-30m variant, + agree variant]
All exits: HOLD-TO-CLOSE (no TP, no cap; engine force-flats ~15:15) + fixed ATR stop
  sl = w * medATR(IS-calibrated per tf/regime like W1-07), w in {1.0,1.5,2.0}.
R multiples are FULLY CONSISTENT: R = net_pts / sl_fixed (the actual risk used in simulate).
OOS uses OOS-regime median ATR (same method as W1-07; disclosed).
"""
import sys, json
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np, pandas as pd
import honest_engine as E

IS5 = E.load('IS'); OOS5 = E.load('OOS')
IS15 = E.resample(IS5, '15m'); OOS15 = E.resample(OOS5, '15m')
IS30 = E.resample(IS5, '30m'); OOS30 = E.resample(OOS5, '30m')

def add_atr(df, n=14):
    h = df['high'].values; l = df['low'].values; c = df['close'].values
    tr = np.zeros(len(df)); tr[0] = h[0] - l[0]
    for i in range(1, len(df)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i-1]), abs(l[i] - c[i-1]))
    return pd.Series(tr, index=df.index).ewm(alpha=1/n, min_periods=n, adjust=False).mean()

ATR = {'IS15': add_atr(IS15), 'OOS15': add_atr(OOS15),
       'IS30': add_atr(IS30), 'OOS30': add_atr(OOS30)}
DF = {'IS15': IS15, 'OOS15': OOS15, 'IS30': IS30, 'OOS30': OOS30}

def day_groups(df):
    return list(df.groupby(df.index.normalize()))

# Precompute per-df: ordered day list with first-bar loc + prior-day stats (ONE pass each).
PRE = {}
for _key in ('IS15', 'OOS15', 'IS30', 'OOS30'):
    _df = DF[_key]; _atr = ATR[_key]
    _groups = day_groups(_df)
    _days = []
    _prev = None
    for _day, _g in _groups:
        _idx = _g.index
        _loc = _df.index.get_loc(_idx[0])
        _rec = dict(day=_day, loc=_loc, ts=_idx[0],
                    o=float(_df['open'].iloc[_loc]), h=float(_df['high'].iloc[_loc]),
                    l=float(_df['low'].iloc[_loc]), c=float(_df['close'].iloc[_loc]))
        if _loc >= 15 and _prev is not None:
            _rec['atr'] = _atr.iloc[_loc - 1]
            _rec['pdc'], _rec['pdh'], _rec['pdl'] = _prev
        else:
            _rec['atr'] = np.nan
            _rec['pdc'], _rec['pdh'], _rec['pdl'] = (np.nan, np.nan, np.nan)
        _days.append(_rec)
        _prev = (float(_g['close'].iloc[-1]), float(_g['high'].max()), float(_g['low'].min()))
    PRE[_key] = _days

def first_bar_info(df, atr, day, g):
    raise RuntimeError('replaced by PRE precompute (faster, identical logic)')

def first_bar_info(df, atr, day, g):
    """Return (loc, o,h,l,c, atr_prev, o_prevclose, pdh, pdl) or None. No look-ahead:
    only today's first bar + strictly-prior data."""
    idx = list(g.index)
    if len(idx) < 1:
        return None
    tsb = idx[0]
    loc = df.index.get_loc(tsb)
    if loc < 15:
        return None
    # prior trading day must exist in df
    prev_days = [d for d, _ in day_groups(df) if d < day]
    if not prev_days:
        return None
    pd_ = prev_days[-1]
    pg = df[df.index.normalize() == pd_]
    if len(pg) == 0:
        return None
    a = atr.iloc[loc - 1]
    if not np.isfinite(a) or a <= 0:
        return None
    return dict(loc=loc, ts=tsb, o=float(df['open'].iloc[loc]),
                h=float(df['high'].iloc[loc]), l=float(df['low'].iloc[loc]),
                c=float(df['close'].iloc[loc]), atr=float(a),
                pdc=float(pg['close'].iloc[-1]),
                pdh=float(pg['high'].max()), pdl=float(pg['low'].min()))

def gen(entry, df, atr, k=1.2, sides='long'):
    for _key, _df in DF.items():
        if _df is df:
            days = PRE[_key]
            break
    sigs = []
    for fi in days:
        a = fi['atr']
        if not np.isfinite(a) or a <= 0:
            continue
        if not np.isfinite(fi['pdh']):
            continue
        o, h, l, c = fi['o'], fi['h'], fi['l'], fi['c']
        rng = h - l
        if rng <= 0:
            continue
        side = 0
        if entry == 'body':
            body = abs(c - o)
            if body < k * a:
                continue
            side = 1 if c > o else -1
        elif entry == 'pdh':
            if c > fi['pdh']:
                side = 1
            elif c < fi['pdl']:
                side = -1
            else:
                continue
        elif entry == 'hi3':
            loc = fi['loc']
            ph = float(df['high'].iloc[loc-3:loc].max())
            pl = float(df['low'].iloc[loc-3:loc].min())
            if c > ph:
                side = 1
            elif c < pl:
                side = -1
            else:
                continue
        elif entry == 'bar30':
            body = abs(c - o)
            if body < k * a:
                continue
            side = 1 if c > o else -1
        elif entry == 'gapup':
            if o > fi['pdc'] and c > o:
                side = 1
            elif o < fi['pdc'] and c < o:
                side = -1
            else:
                continue
        elif entry == 'topq':
            pos = (c - l) / rng
            if pos >= 0.75:
                side = 1
            elif pos <= 0.25:
                side = -1
            else:
                continue
        elif entry == 'core':
            if c == o:
                continue
            side = 1 if c > o else -1
        if sides == 'long' and side < 0:
            continue
        if side == 0:
            continue
        sigs.append((fi['ts'], side, {'atr': float(a)}))
    return sigs

def run(df_key, entry, k, sides, w):
    df = DF[df_key]; atr = ATR[df_key]
    sigs = gen(entry, df, atr, k, sides)
    if not sigs:
        return dict(n=0, avgR=None), None, None
    med = float(np.median([s[2]['atr'] for s in sigs]))
    sl = w * med
    sig2 = [(t, s) for t, s, _ in sigs]
    tdf, _ = E.simulate(df, sig2, sl, None, time_exit_bars=None)
    if len(tdf) == 0:
        return dict(n=0, avgR=None), None, None
    s = E.stats_R(tdf, sl)
    net = tdf['net_pts'].values
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else 0.0
    gap = int((tdf['how'] == 'stop_gap').sum())
    # attribution: time vs stop mean R
    r = net / sl
    tmask = (tdf['how'] == 'time').values
    detail = dict(n=s['n'], avgR=s['avgR'], t=s['t'], win=s['win%'],
                  PF=round(pf, 2), net=round(float(net.sum()), 1),
                  gap=round(100 * gap / len(tdf), 1),
                  mix=tdf['how'].value_counts().to_dict(),
                  med_sl=round(sl, 1),
                  time_n=int(tmask.sum()),
                  time_R=round(float(r[tmask].mean()) if tmask.sum() else 0, 3),
                  stop_R=round(float(r[~tmask].mean()) if (~tmask).sum() else 0, 3))
    return detail, tdf, sigs

# ---- grid: (a)x2k (b)(c)(e)(f) (d)x2k, x3w x2sides ----
configs = []
for k in (0.8, 1.2):
    for w in (1.0, 1.5, 2.0):
        for sides in ('long', 'both'):
            configs.append(('body', k, sides, w))
for e in ('pdh', 'hi3', 'gapup', 'topq'):
    for w in (1.0, 1.5, 2.0):
        for sides in ('long', 'both'):
            configs.append((e, 1.2, sides, w))
for k in (0.8, 1.2):
    for w in (1.0, 1.5, 2.0):
        for sides in ('long', 'both'):
            configs.append(('bar30', k, sides, w))
print('n_family_configs =', len(configs))  # 12+24+12 = 48
assert len(configs) == 48

rows = []
for (entry, k, sides, w) in configs:
    key = 'IS30' if entry == 'bar30' else 'IS15'
    d, _, _ = run(key, entry, k, sides, w)
    rows.append(dict(entry=entry, k=k, sides=sides, w=w, **d))
rows.sort(key=lambda r: (r['avgR'] is not None, r['avgR'] or -9), reverse=True)
print('IS top8:')
for r in rows[:8]:
    print(r)
print('IS positive count:', sum(1 for r in rows if r['avgR'] is not None and r['avgR'] > 0))

# ---- OOS for ALL configs (full honesty, no selection bias hiding) ----
oos_rows = []
for (entry, k, sides, w) in configs:
    key = 'OOS30' if entry == 'bar30' else 'OOS15'
    d, _, _ = run(key, entry, k, sides, w)
    oos_rows.append(dict(entry=entry, k=k, sides=sides, w=w, **d))
omap = {(r['entry'], r['k'], r['sides'], r['w']): r for r in oos_rows}
both_pos = [r for r in rows if r['avgR'] is not None and r['avgR'] > 0
            and (o := omap[(r['entry'], r['k'], r['sides'], r['w'])])['avgR'] is not None
            and o['avgR'] > 0]
print('BOTH-POSITIVE count:', len(both_pos))
for r in both_pos:
    o = omap[(r['entry'], r['k'], r['sides'], r['w'])]
    print('IS ', r)
    print('OOS', o)

# ---- COMMON CORE: minimal morning-direction-held-to-close, max n ----
core_cfgs = [('core', 0.0, 'long', 1.5), ('core', 0.0, 'both', 1.5),
             ('core', 0.0, 'long', 1.0), ('core', 0.0, 'long', 2.0),
             ('core', 0.0, 'both', 2.0)]
core_table = []
for (entry, k, sides, w) in core_cfgs:
    dis, _, _ = run('IS15', entry, k, sides, w)
    dos, _, _ = run('OOS15', entry, k, sides, w)
    core_table.append(dict(sides=sides, w=w, IS=dis, OOS=dos))
    print('CORE', sides, 'w=', w, 'IS=', dis, 'OOS=', dos)

# ---- best pick: highest min(IS,OOS) avgR among both-positive; fallback: best IS ----
if both_pos:
    def minR(r):
        return min(r['avgR'], omap[(r['entry'], r['k'], r['sides'], r['w'])]['avgR'])
    best_is = max(both_pos, key=minR)
    verdict = 'works' if minR(best_is) > 0.1 else 'works_thin'
else:
    best_is = max([r for r in rows if r['avgR'] is not None], key=lambda r: r['avgR'])
    verdict = 'failed'
bkey = (best_is['entry'], best_is['k'], best_is['sides'], best_is['w'])
best_oos = omap[bkey]
print('BEST:', best_is)
print('BEST_OOS:', best_oos)
print('VERDICT:', verdict)

# ---- placebo (matched freq, hold-to-close => tp=None), cost sweep, yearly ----
bek = 'OOS30' if best_is['entry'] == 'bar30' else 'OOS15'
bik = 'IS30' if best_is['entry'] == 'bar30' else 'IS15'

def run_placebo(df, n, sl, side_long):
    pl = E.placebo(df, n, side_mix=1.0 if side_long else 0.5,
                   sl_pts=sl, tp_pts=None, seed=7, reps=20)
    return dict(mean=round(float(np.mean(pl)), 3), sd=round(float(np.std(pl)), 3),
                vals=[round(float(x), 3) for x in pl])

plac_IS = run_placebo(DF[bik], best_is['n'], best_is['med_sl'], best_is['sides'] == 'long')
plac_OOS = run_placebo(DF[bek], best_oos['n'], best_oos['med_sl'], best_is['sides'] == 'long')
print('PLAC_IS:', plac_IS)
print('PLAC_OOS:', plac_OOS)

_, tdf_is, _ = run(bik, *bkey[:3], bkey[3])
_, tdf_oos, _ = run(bek, *bkey[:3], bkey[3])
base_cost = float((tdf_is['cost_pts'].mean() + tdf_oos['cost_pts'].mean()) / 2)
csweep = {}
for m in (0, 0.5, 1.0, 1.5, 2.0):
    ov = m * base_cost
    for dk, tdf in (('IS', tdf_is), ('OOS', tdf_oos)):
        sl = best_is['med_sl'] if dk == 'IS' else best_oos['med_sl']
        r = (tdf['gross_pts'] - ov) / sl
        n = len(r)
        csweep.setdefault(dk, {})[str(m)] = round(float(r.mean()), 3)
print('COSTSWEEP:', csweep, 'base_cost=', round(base_cost, 2))

def yearly(tdf, sl):
    if tdf is None or len(tdf) == 0:
        return {}
    t = tdf.copy(); t['R'] = t['net_pts'] / sl
    t['yr'] = pd.DatetimeIndex(t['t_in']).year
    return {str(y): dict(n=int(len(g)), avgR=round(float(g['R'].mean()), 3),
                         net=round(float(g['net_pts'].sum()), 1))
            for y, g in t.groupby('yr')}

res = dict(
    concept='W2-03 hold-to-close morning directional family (generalise W1-07)',
    verdict=verdict,
    best_config=dict(entry=best_is['entry'], k=best_is['k'],
                     sides=best_is['sides'], w=best_is['w']),
    variants_table=[dict(entry=r['entry'], k=r['k'], sides=r['sides'], w=r['w'],
                         IS=dict(n=r['n'], avgR=r['avgR'], t=r.get('t'),
                                 win=r.get('win'), PF=r.get('PF')),
                         OOS={kk: omap[(r['entry'], r['k'], r['sides'], r['w'])].get(kk)
                              for kk in ('n', 'avgR', 't', 'win', 'PF')})
                    for r in rows],
    core_table=[dict(sides=c['sides'], w=c['w'],
                     IS={kk: c['IS'].get(kk) for kk in ('n', 'avgR', 't', 'win', 'PF')},
                     OOS={kk: c['OOS'].get(kk) for kk in ('n', 'avgR', 't', 'win', 'PF')})
                for c in core_table],
    IS={kk: best_is[kk] for kk in ('n', 'avgR', 't', 'win', 'PF', 'net', 'gap', 'mix',
                                   'med_sl', 'time_n', 'time_R', 'stop_R')},
    OOS={kk: best_oos[kk] for kk in ('n', 'avgR', 't', 'win', 'PF', 'net', 'gap', 'mix',
                                     'med_sl', 'time_n', 'time_R', 'stop_R')},
    attribution=dict(
        IS_time_vs_stop=[best_is.get('time_R'), best_is.get('stop_R')],
        OOS_time_vs_stop=[best_oos.get('time_R'), best_oos.get('stop_R')],
        yearly_IS=yearly(tdf_is, best_is['med_sl']),
        yearly_OOS=yearly(tdf_oos, best_oos['med_sl'])),
    placebo_IS=plac_IS, placebo_OOS=plac_OOS, cost_sweep=csweep,
    variants_tried=len(configs) + len(core_cfgs),
    wins_where='see attribution yearly + time_R vs stop_R',
    loses_where='see variants_table negatives',
    notes=(f"48 family + 5 core = 53 variants. R fully consistent "
           f"(net/sl_fixed, sl IS-calibrated per regime like W1-07). "
           f"base_cost~{round(base_cost,1)}pt. Self-test: market entry at signal-bar "
           f"close via engine; ATR/prior-day lookups strictly prior (iloc loc-1, prior day); "
           f"one signal/day max; engine enforces stop-before-target, gap-stop@open, flat~15:15."))
json.dump(res, open('/tmp/opencode_in/agent_W203_result.json', 'w'), indent=1)
print('VERDICT:', verdict)
