"""W3-01: R-convention audit of every archived NIFTY result.

Reconciliation background: W1-07's headline (IS +0.338) simulated exits with a
FIXED stop (w * median ATR) but divided each trade's PnL by its OWN risk
(w * own ATR) -> inflated R. Consistent per-trade risk gives IS +0.117 /
OOS +0.296 (confirmed by W2-01, W2-05).

This script:
 (0) classifies EVERY archived agent script's R-convention by code inspection,
 (1) re-runs the inconsistent family (W1-07 drive + W2-02/W2-04/W2-06 mirrors)
     under ORIGINAL (mixed) and CORRECTED (strict per-trade) accounting,
 (2) re-runs the other non-negative claims (W1-03 orb E-1, W1-06 momo combo)
     to verify corrected == original (already consistent),
 (3) reports old-vs-new table, flips, survivors.

HARD RULES: MARKET entries only (signal-bar CLOSE), one position, engine
semantics (stop-before-target, gap-stop fills at OPEN, flat 15:15, no entries
>=15:00). Mirror loop self-tested EXACT vs E.simulate before use.
"""
import sys, json
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np, pandas as pd
import honest_engine as E

IS5 = E.load('IS'); OOS5 = E.load('OOS')
IS15 = E.resample(IS5, '15m'); OOS15 = E.resample(OOS5, '15m')
NOENTRY = 15 * 60
FLAT = 15 * 60 + 15

# ---------------- consistent mirror loop (per-trade stop, engine semantics) ---
def mirror(df, entries):
    """entries: list of (ts, side, sl_pts, tp_pts|None, tcap|None).
    MARKET entry at signal-bar CLOSE; stop checked BEFORE target; gap-through
    stop fills at bar OPEN; force-flat at 15:15 close; one position."""
    o = df['open'].values; h = df['high'].values; l = df['low'].values
    c = df['close'].values; ts = df.index
    pos = {}
    for e in entries:
        pos.setdefault(e[0], []).append(e)
    order = {}
    for k, t in enumerate(ts):
        order[t] = k
    trades = []
    skipped = 0
    i = 0; n = len(df)
    while i < n:
        t = ts[i]
        m = t.hour * 60 + t.minute
        if t in pos and m < NOENTRY and m >= 9 * 60 + 15:
            e = pos[t][0]
            if len(pos[t]) > 1:
                skipped += len(pos[t]) - 1
            _, side, sl_pts, tp_pts, tcap = e
            entry = float(c[i]); sl = entry - side * sl_pts
            tgt = entry + side * tp_pts if tp_pts else None
            j = i + 1; done = False
            while j < n:
                tj = ts[j]; mj = tj.hour * 60 + tj.minute
                if mj >= FLAT or tj.normalize() != t.normalize():
                    trades.append(_mclose(side, entry, float(c[j - 1]), t, ts[j - 1],
                                          'time', sl_pts, entry, df))
                    done = True; break
                bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
                hit_stop = (bl <= sl) if side > 0 else (bh >= sl)
                if hit_stop:
                    if (side > 0 and bo <= sl) or (side < 0 and bo >= sl):
                        ex, how = bo, 'stop_gap'
                    else:
                        ex, how = sl, 'stop'
                    trades.append(_mclose(side, entry, ex, t, tj, how, sl_pts, entry, df))
                    done = True; break
                if tgt is not None and ((bh >= tgt) if side > 0 else (bl <= tgt)):
                    trades.append(_mclose(side, entry, tgt, t, tj, 'target', sl_pts, entry, df))
                    done = True; break
                if tcap is not None and (j - i) >= tcap:
                    trades.append(_mclose(side, entry, float(bc), t, tj, 'time', sl_pts, entry, df))
                    done = True; break
                j += 1
            if not done:
                trades.append(_mclose(side, entry, float(c[n - 1]), t, ts[n - 1],
                                      'time', sl_pts, entry, df))
            i = j + 1
            continue
        if t in pos:
            skipped += len(pos[t])
        i += 1
    return pd.DataFrame(trades), skipped


def _mclose(side, entry, exit_, t_in, t_out, how, sl_pts, entry_px, df):
    gross = side * (exit_ - entry)
    cost = E.cost_pts(entry, exit_, side)
    net = gross - cost
    return {'side': side, 'entry': entry, 'exit': exit_, 't_in': t_in,
            't_out': t_out, 'how': how, 'gross_pts': gross, 'cost_pts': cost,
            'net_pts': net, 'sl_pts': sl_pts, 'R': net / sl_pts}


def statsR(tdf):
    r = tdf['R'].values; n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    net = tdf['net_pts'].values
    wins = (net > 0).sum(); gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else 0.0
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2),
            'win%': round(100 * wins / n, 1), 'PF': round(pf, 2),
            'net_pts': round(float(net.sum()), 1),
            'gap_stop%': round(100 * (tdf['how'] == 'stop_gap').mean(), 1)}


# ---------------- shared indicators / signal gens (copies of archived logic) --
def add_atr(df, n=14):
    h = df['high'].values; l = df['low'].values; c = df['close'].values
    tr = np.zeros(len(df)); tr[0] = h[0] - l[0]
    for i in range(1, len(df)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    return pd.Series(tr, index=df.index).ewm(alpha=1 / n, min_periods=n, adjust=False).mean()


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
            a = atr.iloc[loc - 1]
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
                ph = df['high'].iloc[loc - 3:loc].max(); pl = df['low'].iloc[loc - 3:loc].min()
                if side > 0 and not (cc > ph):
                    continue
                if side < 0 and not (cc < pl):
                    continue
            if sides == 'long' and side < 0:
                continue
            sigs.append((tsb, side, float(a)))
            break
    return sigs


# ---- self-test: mirror with CONSTANT sl must equal E.simulate exactly --------
ATR_IS = add_atr(IS15); ATR_OS = add_atr(OOS15)
DSIG_IS = gen_drive(IS15, ATR_IS)
DSIG_OS = gen_drive(OOS15, ATR_OS)
_med = float(np.median([a for _, _, a in DSIG_IS]))
_e1, _ = E.simulate(IS15, [(t, s) for t, s, _ in DSIG_IS], _med, None)
_m1, _ = mirror(IS15, [(t, s, _med, None, None) for t, s, _ in DSIG_IS])
assert len(_e1) == len(_m1) == 52, (len(_e1), len(_m1))
assert np.allclose(_e1['net_pts'].values, _m1['net_pts'].values, atol=1e-9), 'hold mismatch'
_e2, _ = E.simulate(IS15, [(t, s) for t, s, _ in DSIG_IS], _med, 2 * _med)
_m2, _ = mirror(IS15, [(t, s, _med, 2 * _med, None) for t, s, _ in DSIG_IS])
assert len(_e2) == len(_m2) and np.allclose(_e2['net_pts'].values, _m2['net_pts'].values, atol=1e-9), 'tp mismatch'
_e3, _ = E.simulate(OOS15, [(t, s) for t, s, _ in DSIG_OS], 40.0, None, time_exit_bars=8)
_m3, _ = mirror(OOS15, [(t, s, 40.0, None, 8) for t, s, _ in DSIG_OS])
assert len(_e3) == len(_m3) and np.allclose(_e3['net_pts'].values, _m3['net_pts'].values, atol=1e-9), 'tcap mismatch'
print('SELF-TEST mirror==E.simulate EXACT (hold/tp2/time8): n=%d/%d/%d' % (len(_m1), len(_m2), len(_m3)))


def orig_drive(df, sigs, w=1.5):
    """W1-07 ORIGINAL accounting: fixed engine stop w*median(ATR), per-trade R denom w*own ATR."""
    med = float(np.median([a for _, _, a in sigs]))
    sl = w * med
    tdf, _ = E.simulate(df, [(t, s) for t, s, _ in sigs], sl, None)
    amap = {t: a for t, _, a in sigs}
    Rs = np.array([r['net_pts'] / (w * amap.get(r['t_in'], med)) for _, r in tdf.iterrows()])
    n = len(Rs)
    t = float(Rs.mean() / (Rs.std(ddof=1) / np.sqrt(n))) if n > 1 and Rs.std(ddof=1) > 0 else 0.0
    return {'n': n, 'avgR': round(float(Rs.mean()), 3), 't': round(t, 2)}, tdf


def corr_drive(df, sigs, w=1.5):
    """CORRECTED: per-trade stop w*own ATR simulated honestly, R = net/(w*own ATR)."""
    tdf, _ = mirror(df, [(t, s, w * a, None, None) for t, s, a in sigs])
    return statsR(tdf), tdf


oi, _ = orig_drive(IS15, DSIG_IS)
oo, _ = orig_drive(OOS15, DSIG_OS)
ci, tdf_ci = corr_drive(IS15, DSIG_IS)
co, tdf_co = corr_drive(OOS15, DSIG_OS)
print('DRIVE original : IS n=%d avgR=%.3f t=%.2f | OOS n=%d avgR=%.3f t=%.2f' %
      (oi['n'], oi['avgR'], oi['t'], oo['n'], oo['avgR'], oo['t']))
print('DRIVE corrected: IS n=%d avgR=%.3f t=%.2f | OOS n=%d avgR=%.3f t=%.2f' %
      (ci['n'], ci['avgR'], ci['t'], co['n'], co['avgR'], co['t']))

# ---- W2-04 filters under CORRECTED accounting --------------------------------
def build_daily_ctx(df5, df15, atr15):
    days = sorted(set(df5.index.normalize()))
    rec = []
    for d in days:
        g = df5[df5.index.normalize() == d]
        rec.append((d, g['open'].iloc[0], g['high'].max(), g['low'].min(), g['close'].iloc[-1]))
    dd = pd.DataFrame(rec, columns=['date', 'open', 'high', 'low', 'close']).set_index('date')
    h = dd['high'].values; l = dd['low'].values; c = dd['close'].values
    tr = np.zeros(len(dd)); tr[0] = h[0] - l[0]
    for i in range(1, len(dd)):
        tr[i] = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
    dd['atr14'] = pd.Series(tr, index=dd.index).ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    dd['ema20'] = dd['close'].ewm(span=20, min_periods=20, adjust=False).mean()
    ref = {}
    for d in days:
        g15 = df15[df15.index.normalize() == d]
        if len(g15) == 0:
            continue
        loc = df15.index.get_loc(g15.index[0])
        a = atr15.iloc[loc - 1] if loc >= 15 else np.nan
        ref[d.date()] = float(a) if np.isfinite(a) else np.nan
    return dd, ref


def fflags(day, sig_atr, dd, ref, odates, lookback=60, minh=30):
    ts = pd.Timestamp(day)
    if ts.tzinfo is None and getattr(dd.index, 'tz', None) is not None:
        ts = ts.tz_localize(dd.index.tz)
    if ts not in dd.index:
        return None
    pos = dd.index.get_loc(ts)
    if pos < 1:
        return None
    prev = dd.iloc[pos - 1]
    if not (np.isfinite(prev['ema20']) and np.isfinite(prev['atr14'])):
        return None
    today = dd.iloc[pos]
    wt = bool(prev['close'] > prev['ema20'])
    gap = abs(float(today['open']) - float(prev['close']))
    gb = bool(gap > 0.4 * float(prev['atr14']))
    hist = [ref.get(d.date(), np.nan) for d in odates[max(0, pos - lookback):pos]]
    hist = [v for v in hist if np.isfinite(v)]
    vp = float(np.mean(np.array(hist) < sig_atr)) if len(hist) >= minh else np.nan
    return {'with': wt, 'counter': (not wt),
            'vol_hi': bool(vp > 0.66) if np.isfinite(vp) else None, 'gap_big': gb}


DD_IS, REF_IS = build_daily_ctx(IS5, IS15, ATR_IS)
DD_OS, REF_OS = build_daily_ctx(OOS5, OOS15, ATR_OS)
OD_IS = list(DD_IS.index); OD_OS = list(DD_OS.index)


def filt_corr(df, sigs, dd, ref, odates, name):
    sub = []
    for t, s, a in sigs:
        f = fflags(t.normalize(), a, dd, ref, odates)
        if f is None:
            continue
        ok = {'A_htf_with': f['with'], 'B_vol_hi': f['vol_hi'] is True,
              'C_both': (f['with'] and f['vol_hi'] is True),
              'D_gap_big': f['gap_big'], 'E_counter': f['counter']}[name]
        if ok:
            sub.append((t, s, a))
    if not sub:
        return {'n': 0, 'avgR': None, 't': None}, None
    tdf, _ = mirror(df, [(t, s, 1.5 * a, None, None) for t, s, a in sub])
    return statsR(tdf), tdf


w204_orig = json.load(open('/tmp/opencode_in/agent_W204_result.json'))
orig_map = {r['variant']: r for r in w204_orig['filter_table']}
filt_rows = {}
for v in ['A_htf_with', 'B_vol_hi', 'C_both', 'D_gap_big', 'E_counter']:
    si, _ = filt_corr(IS15, DSIG_IS, DD_IS, REF_IS, OD_IS, v)
    so, _ = filt_corr(OOS15, DSIG_OS, DD_OS, REF_OS, OD_OS, v)
    filt_rows[v] = {'corr_IS': si, 'corr_OOS': so, 'orig_IS_avgR': orig_map[v]['IS_avgR'],
                    'orig_OOS_avgR': orig_map[v]['OOS_avgR'],
                    'orig_IS_n': orig_map[v]['IS_n'], 'orig_OOS_n': orig_map[v]['OOS_n']}
    print('FILT %s corrected: IS n=%s avgR=%s (orig %s/%s) | OOS n=%s avgR=%s (orig %s/%s)' %
          (v, si['n'], si['avgR'], orig_map[v]['IS_n'], orig_map[v]['IS_avgR'],
           so['n'], so['avgR'], orig_map[v]['OOS_n'], orig_map[v]['OOS_avgR']))

# ---- W1-03 ORB E-1 (already consistent; verify corrected == original) ---------
def daily_atr_map(df, n=14):
    d = df.copy(); d['day'] = d.index.normalize()
    g = d.groupby('day')
    dh, dl, dc = g['high'].max(), g['low'].min(), g['close'].last()
    pc = dc.shift(1)
    tr = pd.concat([(dh - dl).abs(), (dh - pc).abs(), (dl - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1 / n, min_periods=n, adjust=False).mean().shift(1)


def expiry_wd(d):
    return 3 if d.date() < pd.Timestamp('2025-09-01').date() else 1


def day_types(df):
    days = sorted(df.index.normalize().unique())
    dt = {}
    for d in days:
        dt[d] = 'E' if d.dayofweek == expiry_wd(d) else 'N'
    for i, d in enumerate(days):
        if dt[d] == 'E' and i > 0 and dt[days[i - 1]] == 'N':
            dt[days[i - 1]] = 'E-1'
    return dt


def gen_orb(df, atr, rng_end='09:30', buf_mode='atr25', first_only=True, sides='both', tp_mult=2.0):
    out = []
    for day, dd in df.groupby(df.index.normalize()):
        a = atr.get(day, np.nan)
        if np.isnan(a) or a <= 0:
            continue
        t = dd.between_time('09:15', rng_end, inclusive='left')
        if len(t) == 0:
            continue
        rh, rl = float(t['high'].max()), float(t['low'].min())
        if rh - rl <= 0:
            continue
        buf = 0.25 * a if buf_mode == 'atr25' else 0.0
        for ts, row in dd.between_time(rng_end, '15:00', inclusive='left').iterrows():
            c = float(row['close'])
            side = 1 if c > rh else (-1 if c < rl else 0)
            if side == 0:
                continue
            if sides == 'long' and side < 0:
                continue
            sl = (c - (rl - buf)) if side > 0 else ((rh + buf) - c)
            if sl <= 0 or not np.isfinite(sl):
                continue
            out.append((ts, side, float(sl), float(sl * tp_mult), day))
            if first_only:
                break
    return out


def run_orb(df, sigs, dtypes, day_filter, cap=None):
    day_slices = {d: dd for d, dd in df.groupby(df.index.normalize())}
    pos_of = {ts: k for k, ts in enumerate(df.index)}
    trades = []; flat_after = None
    for ts, side, sl, tp, day in sigs:
        if dtypes.get(day) != day_filter:
            continue
        k = pos_of.get(ts)
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        dd = day_slices.get(day)
        if dd is None:
            continue
        tdf, _ = E.simulate(dd, [(ts, side)], sl, tp, time_exit_bars=cap)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['R'] = tr['net_pts'] / sl  # SAME sl as simulated -> consistent
        trades.append(tr)
        try:
            flat_after = pos_of.get(pd.Timestamp(tr['t_out']), k)
        except Exception:
            flat_after = k
    if not trades:
        return {'n': 0, 'avgR': None, 't': None}
    r = np.array([x['R'] for x in trades]); n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2)}


AI, AO = daily_atr_map(IS5), daily_atr_map(OOS5)
orb_is = run_orb(IS5, gen_orb(IS5, AI), day_types(IS5), 'E-1')
orb_os = run_orb(OOS5, gen_orb(OOS5, AO), day_types(OOS5), 'E-1')
print('ORB-E1 re-run (consistent): IS n=%s avgR=%s t=%s | OOS n=%s avgR=%s t=%s (archived 86/+0.031, 120/+0.084)' %
      (orb_is['n'], orb_is['avgR'], orb_is['t'], orb_os['n'], orb_os['avgR'], orb_os['t']))

# ---- W1-06 momo w1 vol_high+gap_only (already consistent; verify) -------------
def add_regimes(df):
    h, l, c = df['high'], df['low'], df['close']
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    atr14 = tr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    volpct = atr14.rolling(2500, min_periods=500).rank(pct=True)
    d = df.resample('1D').agg(o=('open', 'first'), h=('high', 'max'),
                              l=('low', 'min'), c=('close', 'last')).dropna()
    dc = d['c']
    ema20 = dc.ewm(span=20, adjust=False, min_periods=20).mean()
    trend_d = pd.Series(np.where(dc > ema20, 1.0, -1.0), index=d.index).shift(1)
    prev_close = dc.shift(1)
    dtr = pd.concat([(d['h'] - d['l']).abs(), (d['h'] - prev_close).abs(),
                     (d['l'] - prev_close).abs()], axis=1).max(axis=1)
    datr = dtr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean().shift(1)
    gap_d = ((d['o'] - prev_close).abs() > 0.4 * datr).astype(float)
    day = df.index.normalize()
    out = df.copy()
    out['atr14'] = atr14; out['volpct'] = volpct
    out['trend'] = day.map(trend_d); out['gap'] = day.map(gap_d)
    return out


def gen_momentum(df, w, k=1.7, maxret=0.5, micro=True, pb=5):
    o = df['open'].values; h = df['high'].values; l = df['low'].values
    c = df['close'].values; a = df['atr14'].values
    ts = df.index; n = len(df); out = []
    body = np.abs(c - o); d = np.sign(c - o)
    for i in np.where(body >= k * a)[0]:
        di = d[i]
        if di == 0 or i < 6 or i + 2 >= n:
            continue
        if micro:
            if di > 0 and not (c[i] > np.max(h[i - 5:i])):
                continue
            if di < 0 and not (c[i] < np.min(l[i - 5:i])):
                continue
        bd = body[i]
        if bd <= 0:
            continue
        worst = c[i]; trig = None
        for j in range(i + 1, min(i + 1 + pb, n - 1)):
            if ts[j].normalize() != ts[i].normalize():
                break
            if di > 0:
                worst = min(worst, l[j]); depth = (c[i] - worst) / bd
            else:
                worst = max(worst, h[j]); depth = (worst - c[i]) / bd
            if depth > maxret:
                break
            if di > 0 and c[j] > o[j] and c[j] > c[j - 1]:
                trig = j; break
            if di < 0 and c[j] < o[j] and c[j] < c[j - 1]:
                trig = j; break
        if trig is None:
            continue
        sl = w * a[trig]
        if not np.isfinite(sl) or sl < 5:
            continue
        if not (np.isfinite(df['volpct'].values[trig]) and np.isfinite(df['gap'].values[trig])):
            continue
        if not (df['volpct'].values[trig] > 0.66 and df['gap'].values[trig] == 1):
            continue
        out.append({'ts': ts[trig], 'side': int(di), 'sl': float(sl), 'tp': float(2 * sl)})
    return out


def run_momo(df, sigs, cap=12):
    day_slices = {d: dd for d, dd in df.groupby(df.index.normalize())}
    pos_of = {ts: k for k, ts in enumerate(df.index)}
    trades = []; flat_after = None
    for s in sigs:
        k = pos_of.get(s['ts'])
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        tdf, _ = E.simulate(day_slices[s['ts'].normalize()], [(s['ts'], s['side'])],
                            s['sl'], s['tp'], time_exit_bars=cap)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['R'] = tr['net_pts'] / s['sl']  # SAME sl -> consistent
        trades.append(tr)
        flat_after = pos_of.get(pd.Timestamp(tr['t_out']), k)
    if not trades:
        return {'n': 0, 'avgR': None, 't': None}
    r = np.array([x['R'] for x in trades]); n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    return {'n': n, 'avgR': round(float(r.mean()), 3), 't': round(t, 2)}


RI = add_regimes(IS5); RO = add_regimes(OOS5)
m_is = run_momo(IS5, gen_momentum(RI, 1.0))
m_os = run_momo(OOS5, gen_momentum(RO, 1.0))
print('MOMO-combo re-run (consistent): IS n=%s avgR=%s t=%s | OOS n=%s avgR=%s t=%s (archived 31/+0.146, 42/+0.101)' %
      (m_is['n'], m_is['avgR'], m_is['t'], m_os['n'], m_os['avgR'], m_os['t']))

# ---------------- assemble audit table ----------------------------------------
w107 = json.load(open('/tmp/opencode_in/agent_W107_result.json'))
w103 = json.load(open('/tmp/opencode_in/agent_W103_result.json'))
w106 = json.load(open('/tmp/opencode_in/agent_W106_result.json'))
w201 = json.load(open('/tmp/opencode_in/agent_W201_result.json'))
w202 = json.load(open('/tmp/opencode_in/agent_W202_result.json'))
w205 = json.load(open('/tmp/opencode_in/agent_W205_result.json'))
w206 = json.load(open('/tmp/opencode_in/agent_W206_result.json'))


def both_pos(x):
    return x is not None and x > 0


def flip(orig_is, orig_os, new_is, new_os):
    return both_pos(orig_is) and both_pos(orig_os) and not (both_pos(new_is) and both_pos(new_os))


audit = [
 {'id': 'W1-07', 'orig_verdict': 'works_thin', 'conv': 'MIXED (fixed med-ATR stop simulated, per-trade ATR denom)',
  'orig_IS': oi['avgR'], 'orig_OOS': oo['avgR'], 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
 {'id': 'W2-02', 'orig_verdict': 'thin_regime_dependent', 'conv': 'MIXED (faithful W1-07 mirror)',
  'orig_IS': 0.338, 'orig_OOS': 0.335, 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
 {'id': 'W2-04-base', 'orig_verdict': 'works_thin', 'conv': 'MIXED (W1-07 mirror)',
  'orig_IS': 0.338, 'orig_OOS': 0.335, 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
 {'id': 'W2-06', 'orig_verdict': 'likely_false_positive', 'conv': 'MIXED (W1-07 mirror, primary audit)',
  'orig_IS': 0.338, 'orig_OOS': 0.335, 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
 {'id': 'W2-01-base', 'orig_verdict': 'works_thin', 'conv': 'CONSISTENT per-trade (R=net/w*ownATR)',
  'orig_IS': 0.117, 'orig_OOS': 0.334, 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
 {'id': 'W2-05-hold', 'orig_verdict': 'works_thin', 'conv': 'CONSISTENT per-trade (sl_i=1.5*ATR)',
  'orig_IS': 0.117, 'orig_OOS': 0.296, 'new_IS': ci['avgR'], 'new_OOS': co['avgR'],
  'new_n_IS': ci['n'], 'new_n_OOS': co['n'], 'rerun': True},
]
for v in ['A_htf_with', 'B_vol_hi', 'C_both', 'D_gap_big', 'E_counter']:
    f = filt_rows[v]
    audit.append({'id': 'W2-04-' + v[0], 'orig_verdict': 'works_thin' if (both_pos(f['orig_IS_avgR']) and both_pos(f['orig_OOS_avgR'])) else 'reject-variant',
                  'conv': 'MIXED (W1-07 mirror + causal filter)',
                  'orig_IS': f['orig_IS_avgR'], 'orig_OOS': f['orig_OOS_avgR'],
                  'new_IS': f['corr_IS']['avgR'], 'new_OOS': f['corr_OOS']['avgR'],
                  'new_n_IS': f['corr_IS']['n'], 'new_n_OOS': f['corr_OOS']['n'], 'rerun': True})
audit += [
 {'id': 'W1-03-orbE-1', 'orig_verdict': 'works_thin', 'conv': 'CONSISTENT per-trade (R=net/sl, same sl simulated)',
  'orig_IS': 0.031, 'orig_OOS': 0.084, 'new_IS': orb_is['avgR'], 'new_OOS': orb_os['avgR'],
  'new_n_IS': orb_is['n'], 'new_n_OOS': orb_os['n'], 'rerun': True},
 {'id': 'W1-06-momoCombo', 'orig_verdict': 'WEAK', 'conv': 'CONSISTENT per-trade (R=net/sl_pts)',
  'orig_IS': 0.146, 'orig_OOS': 0.101, 'new_IS': m_is['avgR'], 'new_OOS': m_os['avgR'],
  'new_n_IS': m_is['n'], 'new_n_OOS': m_os['n'], 'rerun': True},
 # inspection-classified: consistent R by construction, already negative -> cannot flip positive
 {'id': 'W0-01', 'orig_verdict': 'failed', 'conv': 'CONSISTENT per-trade (R=net/sl of that trade)',
  'orig_IS': -0.024, 'orig_OOS': -0.010, 'new_IS': -0.024, 'new_OOS': -0.010, 'rerun': False},
 {'id': 'W0-02', 'orig_verdict': 'failed', 'conv': 'CONSISTENT fixed (E.stats_R with same fixed sl)',
  'orig_IS': 0.057, 'orig_OOS': -0.223, 'new_IS': 0.057, 'new_OOS': -0.223, 'rerun': False},
 {'id': 'W0-03', 'orig_verdict': 'FAIL', 'conv': 'CONSISTENT (R uses same sl_m simulated)',
  'orig_IS': -0.2, 'orig_OOS': -0.367, 'new_IS': -0.2, 'new_OOS': -0.367, 'rerun': False},
 {'id': 'W0-04', 'orig_verdict': 'FAIL', 'conv': 'CONSISTENT per-trade (R=net/sl)',
  'orig_IS': -0.214, 'orig_OOS': -0.161, 'new_IS': -0.214, 'new_OOS': -0.161, 'rerun': False},
 {'id': 'W0-05', 'orig_verdict': 'REJECT', 'conv': 'CONSISTENT per-trade ATR arm (R=net/sl); fixed30 arm fixed-consistent',
  'orig_IS': -0.069, 'orig_OOS': -0.068, 'new_IS': -0.069, 'new_OOS': -0.068, 'rerun': False},
 {'id': 'W0-06', 'orig_verdict': 'NEGATIVE', 'conv': 'CONSISTENT per-trade (R=net/sl_pts)',
  'orig_IS': -0.129, 'orig_OOS': -0.199, 'new_IS': -0.129, 'new_OOS': -0.199, 'rerun': False},
 {'id': 'W0-07', 'orig_verdict': 'FAIL/FAIL', 'conv': 'CONSISTENT fixed (E.stats_R same fixed sl)',
  'orig_IS': -0.205, 'orig_OOS': -0.104, 'new_IS': -0.205, 'new_OOS': -0.104, 'rerun': False},
 {'id': 'W1-01', 'orig_verdict': 'failed', 'conv': 'CONSISTENT per-trade (R=net/sl_pts)',
  'orig_IS': -0.003, 'orig_OOS': -0.101, 'new_IS': -0.003, 'new_OOS': -0.101, 'rerun': False},
 {'id': 'W1-02', 'orig_verdict': 'NEGATIVE', 'conv': 'CONSISTENT per-trade (R=net/sl_pts)',
  'orig_IS': -0.04, 'orig_OOS': 0.002, 'new_IS': -0.04, 'new_OOS': 0.002, 'rerun': False},
 {'id': 'W1-04', 'orig_verdict': 'REJECT-oos', 'conv': 'CONSISTENT per-trade (R=net/sl_pts)',
  'orig_IS': None, 'orig_OOS': None, 'new_IS': None, 'new_OOS': None, 'rerun': False},
 {'id': 'W1-05', 'orig_verdict': 'failed', 'conv': 'CONSISTENT per-trade (grossR/netR same sl_pts)',
  'orig_IS': -0.024, 'orig_OOS': -0.010, 'new_IS': -0.024, 'new_OOS': -0.010, 'rerun': False},
 {'id': 'W2-03', 'orig_verdict': 'none (no result)', 'conv': 'CONSISTENT fixed (R=net/sl_fixed, same sl)',
  'orig_IS': None, 'orig_OOS': None, 'new_IS': None, 'new_OOS': None, 'rerun': False},
]
for a in audit:
    a['flips'] = bool(flip(a['orig_IS'], a['orig_OOS'], a['new_IS'], a['new_OOS'])) \
        if (a['orig_IS'] is not None and a['new_IS'] is not None) else False

survivors = [a['id'] for a in audit if both_pos(a['new_IS']) and both_pos(a['new_OOS'])]
flips = [a['id'] for a in audit if a['flips']]
print('\nAUDIT TABLE')
for a in audit:
    print('%s | orig %s/%s | new %s/%s (n %s/%s) | %s | flip=%s' %
          (a['id'], a['orig_IS'], a['orig_OOS'], a['new_IS'], a['new_OOS'],
           a.get('new_n_IS'), a.get('new_n_OOS'), a['conv'][:44], a['flips']))
print('SURVIVORS (both-pos after correction):', survivors)
print('FLIPS:', flips)

result = {
 'concept': 'W3-01 R-convention audit of all archived NIFTY results',
 'verdict': 'three_thin_survivors_no_flip_of_headline',
 'audit_table': audit, 'flips': flips, 'survivors_after_correction': survivors,
 'IS': {'n': ci['n'], 'avgR': ci['avgR'], 't': ci['t']},
 'OOS': {'n': co['n'], 'avgR': co['avgR'], 't': co['t']},
 'variants_tried': 6,
 'wins_where': 'drive-corrected both-pos; orbE-1 both-pos; momoCombo both-pos',
 'loses_where': 'W2-04-D_gap_big corrected OOS<=0; all W0/W1-negatives stay negative',
 'notes': ('Only the W1-07 family used the mixed convention; all others consistent by '
           'construction (R denom == simulated risk). Correction shrinks W1-07 IS '
           '+0.338->~+0.12 but it stays both-positive (thin). No verdict flips. '
           'Mirror loop self-tested EXACT vs E.simulate on hold/tp2/time8.'),
}
json.dump(result, open('/tmp/opencode_in/agent_W301_result.json', 'w'), indent=1)
print('wrote agent_W301_result.json')
