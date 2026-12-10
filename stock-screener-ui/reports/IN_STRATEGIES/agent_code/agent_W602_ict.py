"""W6-02 ICT / Smart-Money-Concepts, honest + causal (5m NIFTY).

Components (each causal, MARKET at signal-bar CLOSE, per-trade SL/TP):
  (a) sweep_alone   : wick through ref level + reclaim close -> fade back inside
  (b) mss_alone     : BOS close through most recent opposing swing -> follow
  (c) ob_plain      : displacement leg -> retrace into order block (no sweep needed)
  (d) fvg_cont/fade : 3-bar imbalance -> continuation on return / fade on full fill
  (e) breaker       : OB breaks then reclaims -> enter reclaim
  (f) full          : sweep -> MSS (<=N bars) -> retrace into OB (<=M bars),
                      stop beyond sweep extreme, TP R x risk.

Own per-trade simulator mirrors honest_engine EXACTLY (stop-first, gap fill at
open, no profit on fill bar, flat 15:15, costs via E.cost_pts). Self-test vs
E.simulate asserts identity on a fixed-risk config.
"""
import sys, json, time, itertools
import numpy as np
import pandas as pd
sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

OPEN_MIN, NOENTRY_MIN, FLAT_MIN = E.OPEN_MIN, E.NOENTRY_MIN, E.FLAT_MIN
T0 = time.time()

def load_all():
    out = {}
    for w in ('IS', 'OOS'):
        out[w] = E.load(w)
    df = pd.read_pickle('/tmp/opencode_in/nifty_5m_OOS2.pkl')
    df = df.sort_index()
    df = df[~df.index.duplicated(keep='first')]
    out['OOS2'] = df[['open', 'high', 'low', 'close']].astype(float)
    return out

# ---------------- features (causal) ----------------
class F:
    def __init__(self, df):
        self.df = df
        self.o = df['open'].values; self.h = df['high'].values
        self.l = df['low'].values; self.c = df['close'].values
        self.ts = df.index
        n = len(df)
        mins = self.ts.hour * 60 + self.ts.minute
        self.mins = mins.values if hasattr(mins, 'values') else np.array(mins)
        day = self.ts.normalize().values
        self.day = day
        # ATR(14) simple mean of TR over prior 14 bars (causal: TR[t] known at close t)
        pc = np.empty(n); pc[0] = self.c[0]; pc[1:] = self.c[:-1]
        tr = np.maximum(self.h - self.l, np.maximum(np.abs(self.h - pc), np.abs(self.l - pc)))
        self.atr = pd.Series(tr).rolling(14, min_periods=14).mean().values
        # PDH/PDL: prior calendar-day high/low
        udays = pd.unique(pd.Series(day))
        dmap = {d: i for i, d in enumerate(udays)}
        didx = np.array([dmap[d] for d in day])
        dh = np.full(len(udays), -np.inf); dl = np.full(len(udays), np.inf)
        for i in range(n):
            d = didx[i]
            dh[d] = max(dh[d], self.h[i]); dl[d] = min(dl[d], self.l[i])
        self.pdh = np.array([dh[didx[i] - 1] if didx[i] > 0 else np.nan for i in range(n)])
        self.pdl = np.array([dl[didx[i] - 1] if didx[i] > 0 else np.nan for i in range(n)])
        # session running high/low of PRIOR bars (causal)
        self.sessH = np.empty(n); self.sessL = np.empty(n)
        rh = -np.inf; rl = np.inf; cur = didx[0]
        for i in range(n):
            if didx[i] != cur:
                cur = didx[i]; rh = -np.inf; rl = np.inf
            self.sessH[i] = rh; self.sessL[i] = rl
            rh = max(rh, self.h[i]); rl = min(rl, self.l[i])

def swings(f, k):
    """Fractal swings; confirmed at bar+k. Returns (sbar[], slvl[]) for highs and lows."""
    h, l, n = f.h, f.l, len(f.df)
    hb, hv, lb, lv = [], [], [], []
    for i in range(k, n - k):
        if h[i] == np.max(h[i - k:i + k + 1]) and h[i] > np.max(np.concatenate([h[i-k:i], h[i+1:i+k+1]])):
            hb.append(i); hv.append(h[i])
        if l[i] == np.min(l[i - k:i + k + 1]) and l[i] < np.min(np.concatenate([l[i-k:i], l[i+1:i+k+1]])):
            lb.append(i); lv.append(l[i])
    return (np.array(hb, dtype=int), np.array(hv)), (np.array(lb, dtype=int), np.array(lv))

def last_confirmed(sbar, slvl, k, n):
    """Per-bar most recent swing with confirm bar (=sbar+k) <= t. Returns lvl[], bar[]."""
    lvl = np.full(n, np.nan); bar = np.full(n, -1, dtype=int)
    p = -1; m = len(sbar)
    for t in range(n):
        while p + 1 < m and sbar[p + 1] + k <= t:
            p += 1
        if p >= 0:
            lvl[t] = slvl[p]; bar[t] = sbar[p]
    return lvl, bar

# ---------------- honest per-trade simulator (mirror of E.simulate) ----------------
def sim_v(df, f, trades):
    """trades: list of dicts {i, side, sl, tp}. Returns trades_df like E (net of costs)."""
    o, h, l, c, ts, mins = f.o, f.h, f.l, f.c, f.ts, f.mins
    n = len(df); rows = []; busy_until = -1; skipped = 0
    tcap = 20
    for tr in sorted(trades, key=lambda r: r['i']):
        i = int(tr['i']); side = tr['side']
        if i <= busy_until:
            skipped += 1; continue
        m = mins[i]
        if not (m >= OPEN_MIN and m < NOENTRY_MIN):
            continue
        entry = float(c[i]); sl_d = float(tr['sl']); tp_d = float(tr.get('tp', 0) or 0)
        stop = entry - side * sl_d
        tgt = entry + side * tp_d if tp_d > 0 else None
        t_in = ts[i]; day0 = f.day[i]
        j = i + 1; exit_, how, jx = None, None, None; jb = n
        while j < n:
            if mins[j] >= FLAT_MIN or f.day[j] != day0:
                exit_, how, jx, jb = float(c[j - 1]), 'time', j - 1, j
                break
            bo, bh, bl, bc = float(o[j]), float(h[j]), float(l[j]), float(c[j])
            hit_stop = (bl <= stop) if side > 0 else (bh >= stop)
            if hit_stop:
                if (side > 0 and bo <= stop) or (side < 0 and bo >= stop):
                    exit_, how = bo, 'stop_gap'
                else:
                    exit_, how = stop, 'stop'
                jx, jb = j, j
                break
            if tgt is not None:
                hit = (bh >= tgt) if side > 0 else (bl <= tgt)
                if hit:
                    exit_, how, jx, jb = tgt, 'target', j, j
                    break
            if (j - i) >= tcap:
                exit_, how, jx, jb = float(bc), 'time', j, j
                break
            j += 1
        if exit_ is None:
            exit_, how, jx, jb = float(c[n - 1]), 'time', n - 1, n
        gross = side * (exit_ - entry)
        cost = E.cost_pts(entry, exit_, side)
        rows.append({'side': side, 'entry': entry, 'exit': exit_, 't_in': t_in,
                     't_out': ts[jx], 'how': how, 'gross_pts': gross,
                     'cost_pts': cost, 'net_pts': gross - cost, 'hold_bars': jx - i,
                     'sl': sl_d, 'tp': tp_d})
        busy_until = jb
    tdf = pd.DataFrame(rows)
    st = E.summarize(tdf, skipped)
    return tdf, st

def self_test(df, f):
    """Fixed-risk signals -> my sim must equal E.simulate exactly."""
    rng = np.random.default_rng(7)
    n = len(df)
    idx = df.index
    sigs = []
    for k in sorted(rng.choice(np.arange(100, n - 100), size=60, replace=False)):
        m = f.mins[k]
        if m >= OPEN_MIN and m < NOENTRY_MIN:
            sigs.append((idx[k], 1 if rng.random() < 0.5 else -1))
    tdf_e, _ = E.simulate(df, sigs, 30.0, 60.0, time_exit_bars=20)
    pos = {t: i for i, t in enumerate(idx)}
    trs = [{'i': pos[t], 'side': s, 'sl': 30.0, 'tp': 60.0} for t, s in sigs]
    tdf_m, _ = sim_v(df, f, trs)
    assert len(tdf_e) == len(tdf_m), (len(tdf_e), len(tdf_m))
    d = np.abs(tdf_e['net_pts'].values - tdf_m['net_pts'].values).max()
    hm = (tdf_e['how'].values == tdf_m['how'].values).all()
    assert d < 1e-9 and hm, (d, hm)
    print(f'SELF-TEST OK: n={len(tdf_m)} max|dnet|={d:.2e} hows_match={hm}', flush=True)

# ---------------- signal generators (all causal) ----------------
BUF = 3.0

def g_sweep(f, lsh, lsl, level, pen, R):
    trs = []
    o, h, l, c = f.o, f.h, f.l, f.c
    n = len(f.df)
    refH = f.pdh if level == 'PD' else lsh
    refL = f.pdl if level == 'PD' else lsl
    for t in range(1, n):
        if np.isnan(refH[t]) or np.isnan(refL[t]):
            continue
        if f.mins[t] < OPEN_MIN or f.mins[t] >= NOENTRY_MIN:
            continue
        # bearish sweep of lows -> long (wick below, close back above)
        if l[t] < refL[t] - pen and c[t] > refL[t]:
            risk = (c[t] - (l[t] - BUF))
            if 10 <= risk <= 150:
                trs.append({'i': t, 'side': 1, 'sl': risk, 'tp': R * risk})
        # bullish sweep of highs -> short
        if h[t] > refH[t] + pen and c[t] < refH[t]:
            risk = ((h[t] + BUF) - c[t])
            if 10 <= risk <= 150:
                trs.append({'i': t, 'side': -1, 'sl': risk, 'tp': R * risk})
    return trs

def g_mss(f, lsh, lsl, bsh, bsl, N, R):
    trs = []
    o, h, l, c = f.o, f.h, f.l, f.c
    n = len(f.df)
    for t in range(1, n):
        if f.mins[t] < OPEN_MIN or f.mins[t] >= NOENTRY_MIN:
            continue
        # bullish BOS: close through most recent confirmed swing high
        if not np.isnan(lsh[t]) and c[t] > lsh[t] and c[t-1] <= lsh[t] and not np.isnan(lsl[t]):
            risk = c[t] - lsl[t] + BUF
            if 10 <= risk <= 150:
                trs.append({'i': t, 'side': 1, 'sl': risk, 'tp': R * risk})
        if not np.isnan(lsl[t]) and c[t] < lsl[t] and c[t-1] >= lsl[t] and not np.isnan(lsh[t]):
            risk = lsh[t] - c[t] + BUF
            if 10 <= risk <= 150:
                trs.append({'i': t, 'side': -1, 'sl': risk, 'tp': R * risk})
    return trs

def _last_opp(f, t0, side, look=5):
    """Last opposite-colour bar before t0 (causal). side=+1 long -> last down bar."""
    for b in range(t0 - 1, max(-1, t0 - 1 - look), -1):
        dn = f.c[b] < f.o[b]; up = f.c[b] > f.o[b]
        if (side > 0 and dn) or (side < 0 and up):
            return b
    return None

def g_ob(f, mult, M, R):
    trs = []
    o, h, l, c, atr = f.o, f.h, f.l, f.c, f.atr
    n = len(f.df)
    for t0 in range(15, n):
        if np.isnan(atr[t0]):
            continue
        body = c[t0] - o[t0]
        for side in (1, -1):
            disp = (side > 0 and body > mult * atr[t0]) or (side < 0 and -body > mult * atr[t0])
            if not disp:
                continue
            b = _last_opp(f, t0, side)
            if b is None:
                continue
            zh, zl = h[b], l[b]
            for t in range(t0 + 1, min(n, t0 + 1 + M)):
                if f.day[t] != f.day[t0]:
                    break
                if f.mins[t] < OPEN_MIN or f.mins[t] >= NOENTRY_MIN:
                    continue
                touch = (l[t] <= zh) if side > 0 else (h[t] >= zl)
                held = (c[t] > zl) if side > 0 else (c[t] < zh)
                if touch and held:
                    risk = (c[t] - zl + BUF) if side > 0 else (zh - c[t] + BUF)
                    if 10 <= risk <= 150:
                        trs.append({'i': t, 'side': side, 'sl': risk, 'tp': R * risk})
                    break
                broke = (c[t] <= zl) if side > 0 else (c[t] >= zh)
                if broke:
                    break
    return trs

def g_fvg(f, mode, M, R):
    trs = []
    o, h, l, c = f.o, f.h, f.l, f.c
    n = len(f.df)
    for i in range(2, n):
        for side in (1, -1):
            if side > 0:
                if not (l[i] > h[i - 2] and c[i] > c[i - 2]):
                    continue
                ztop, zbot = l[i], h[i - 2]
            else:
                if not (h[i] < l[i - 2] and c[i] < c[i - 2]):
                    continue
                ztop, zbot = l[i - 2], h[i]
            if ztop - zbot < 2 or ztop - zbot > 120:
                continue
            for t in range(i + 1, min(n, i + 1 + M)):
                if f.day[t] != f.day[i]:
                    break
                if f.mins[t] < OPEN_MIN or f.mins[t] >= NOENTRY_MIN:
                    continue
                if mode == 'cont':
                    touch = (l[t] <= ztop) if side > 0 else (h[t] >= zbot)
                    held = (c[t] >= zbot) if side > 0 else (c[t] <= ztop)
                    if touch and held:
                        risk = (c[t] - zbot + BUF) if side > 0 else (ztop - c[t] + BUF)
                        if 10 <= risk <= 150:
                            trs.append({'i': t, 'side': side, 'sl': risk, 'tp': R * risk})
                        break
                    if (c[t] < zbot) if side > 0 else (c[t] > ztop):
                        break
                else:  # fade on full fill
                    filled = (l[t] <= zbot) if side > 0 else (h[t] >= ztop)
                    if filled:
                        risk = (ztop - c[t] + BUF) if side > 0 else (c[t] - zbot + BUF)
                        # fade = opposite side of the gap
                        risk = abs(ztop - zbot) + BUF
                        if 10 <= risk <= 150:
                            trs.append({'i': t, 'side': -side, 'sl': risk, 'tp': R * risk})
                        break
    return trs

def g_breaker(f, mult, M, R):
    trs = []
    o, h, l, c, atr = f.o, f.h, f.l, f.c, f.atr
    n = len(f.df)
    for t0 in range(15, n):
        if np.isnan(atr[t0]):
            continue
        body = c[t0] - o[t0]
        for side in (1, -1):
            disp = (side > 0 and body > mult * atr[t0]) or (side < 0 and -body > mult * atr[t0])
            if not disp:
                continue
            b = _last_opp(f, t0, side)
            if b is None:
                continue
            zh, zl = h[b], l[b]
            broke = False; ext = None
            for t in range(t0 + 1, min(n, t0 + 1 + M)):
                if f.day[t] != f.day[t0]:
                    break
                if side > 0:
                    if not broke and c[t] < zl:
                        broke = True; ext = l[t]; continue
                    if broke:
                        ext = min(ext, l[t])
                        if f.mins[t] >= OPEN_MIN and f.mins[t] < NOENTRY_MIN and c[t] > zl:
                            risk = c[t] - ext + BUF
                            if 10 <= risk <= 150:
                                trs.append({'i': t, 'side': 1, 'sl': risk, 'tp': R * risk})
                            break
                else:
                    if not broke and c[t] > zh:
                        broke = True; ext = h[t]; continue
                    if broke:
                        ext = max(ext, h[t])
                        if f.mins[t] >= OPEN_MIN and f.mins[t] < NOENTRY_MIN and c[t] < zh:
                            risk = ext - c[t] + BUF
                            if 10 <= risk <= 150:
                                trs.append({'i': t, 'side': -1, 'sl': risk, 'tp': R * risk})
                            break
    return trs

def g_full(f, lsh, lsl, pen, N, M, R):
    """sweep -> MSS within N bars -> retrace into OB within M bars."""
    trs = []
    o, h, l, c = f.o, f.h, f.l, f.c
    n = len(f.df)
    # collect sweeps
    for s in range(1, n):
        if np.isnan(lsh[s]) or np.isnan(lsl[s]):
            continue
        side = 0; ext = None
        if l[s] < lsl[s] - pen and c[s] > lsl[s]:
            side, ext = 1, l[s]
        elif h[s] > lsh[s] + pen and c[s] < lsh[s]:
            side, ext = -1, h[s]
        if side == 0:
            continue
        # MSS within N bars
        for m in range(s + 1, min(n, s + 1 + N)):
            if f.day[m] != f.day[s]:
                break
            lvl = lsh[m] if side > 0 else lsl[m]
            if np.isnan(lvl):
                continue
            mss = (c[m] > lvl and c[m-1] <= lvl) if side > 0 else (c[m] < lvl and c[m-1] >= lvl)
            if not mss:
                continue
            b = _last_opp(f, m, side)
            if b is None or b <= s:
                b = m - 1
            zh, zl = h[b], l[b]
            for t in range(m + 1, min(n, m + 1 + M)):
                if f.day[t] != f.day[s]:
                    break
                if f.mins[t] < OPEN_MIN or f.mins[t] >= NOENTRY_MIN:
                    continue
                touch = (l[t] <= zh) if side > 0 else (h[t] >= zl)
                held = (c[t] > zl) if side > 0 else (c[t] < zh)
                if touch and held:
                    risk = (c[t] - ext + BUF) if side > 0 else (ext - c[t] + BUF)
                    if 10 <= risk <= 200:
                        trs.append({'i': t, 'side': side, 'sl': risk, 'tp': R * risk})
                    break
                broke = (c[t] <= zl) if side > 0 else (c[t] >= zh)
                if broke:
                    break
            break  # only first MSS after sweep
    return trs

# ---------------- evaluation ----------------
def ev(df, f, trs):
    tdf, st = sim_v(df, f, trs)
    if len(tdf):
        r = tdf['net_pts'].values / tdf['sl'].values
        avgR = round(float(r.mean()), 4)
    else:
        avgR = 0.0
    return tdf, st, avgR

def summ(st, avgR):
    return {'n': st['n'], 'net_pts': st['net_pts'], 'avgR': avgR, 't': st['t'],
            'win%': st['win%'], 'PF': st['PF'], 'exit_mix': st.get('exit_mix', {}),
            'gap_stop%': st['gap_stop%']}

def main():
    data = load_all()
    feats = {w: F(data[w]) for w in ('IS', 'OOS', 'OOS2')}
    self_test(data['IS'], feats['IS'])

    for w in ('IS', 'OOS', 'OOS2'):
        feats[w].sw = {}
        for k in (2, 3):
            (hb, hv), (lb, lv) = swings(feats[w], k)
            lsh, bsh = last_confirmed(hb, hv, k, len(data[w]))
            lsl, bsl = last_confirmed(lb, lv, k, len(data[w]))
            feats[w].sw[k] = (lsh, bsh, lsl, bsl)

    cfgs = []
    for level, pen, R in itertools.product(['SW', 'PD'], [2.0, 5.0], [1.5, 2.0]):
        cfgs.append(('sweep_alone', {'level': level, 'pen': pen, 'R': R}))
    for k, N, R in itertools.product([2, 3], [10, 20], [1.5, 2.0]):
        cfgs.append(('mss_alone', {'k': k, 'N': N, 'R': R}))
    for mult, M, R in itertools.product([1.0, 1.5], [10, 20], [1.5, 2.0]):
        cfgs.append(('ob_plain', {'mult': mult, 'M': M, 'R': R}))
    for mode, M, R in itertools.product(['cont', 'fade'], [10, 20], [1.5, 2.0]):
        cfgs.append(('fvg', {'mode': mode, 'M': M, 'R': R}))
    for mult, M in itertools.product([1.0, 1.5], [10, 20]):
        cfgs.append(('breaker', {'mult': mult, 'M': M, 'R': 1.5}))
    for k, pen, M, R in itertools.product([2, 3], [2.0, 5.0], [10, 15], [1.5, 2.0]):
        cfgs.append(('full', {'k': k, 'pen': pen, 'N': 15, 'M': M, 'R': R}))
    print(f'VARIANTS: {len(cfgs)}', flush=True)

    def gen(f, comp, p):
        if comp == 'sweep_alone':
            lsh, _, lsl, _ = f.sw[3]
            return g_sweep(f, lsh, lsl, p['level'], p['pen'], p['R'])
        if comp == 'mss_alone':
            lsh, bsh, lsl, bsl = f.sw[p['k']]
            return g_mss(f, lsh, lsl, bsh, bsl, p['N'], p['R'])
        if comp == 'ob_plain':
            return g_ob(f, p['mult'], p['M'], p['R'])
        if comp == 'fvg':
            return g_fvg(f, p['mode'], p['M'], p['R'])
        if comp == 'breaker':
            return g_breaker(f, p['mult'], p['M'], p['R'])
        if comp == 'full':
            lsh, _, lsl, _ = f.sw[p['k']]
            return g_full(f, lsh, lsl, p['pen'], p['N'], p['M'], p['R'])

    res = []
    for ci, (comp, p) in enumerate(cfgs):
        row = {'comp': comp, 'cfg': p}
        for w in ('IS', 'OOS', 'OOS2'):
            trs = gen(feats[w], comp, p)
            _, st, avgR = ev(data[w], feats[w], trs)
            row[w] = summ(st, avgR)
        res.append(row)
        if ci % 8 == 0:
            print(f'  {ci}/{len(cfgs)} {time.time()-T0:.0f}s', flush=True)

    # best per component by IS net (pre-registered)
    comps = ['sweep_alone', 'mss_alone', 'ob_plain', 'fvg', 'breaker', 'full']
    comp_best = {}
    for comp in comps:
        cands = [r for r in res if r['comp'] == comp]
        best = max(cands, key=lambda r: r['IS']['net_pts'])
        comp_best[comp] = best

    overall = max(comp_best.values(), key=lambda r: r['IS']['net_pts'])
    print('BEST PER COMP (IS net):', flush=True)
    for comp, b in comp_best.items():
        print(f"  {comp}: {b['cfg']} IS={b['IS']['net_pts']} OOS={b['OOS']['net_pts']} OOS2={b['OOS2']['net_pts']} n={b['IS']['n']}/{b['OOS']['n']}/{b['OOS2']['n']}", flush=True)

    # placebo + cost sweep on overall best (median SL as fixed risk approx)
    f = feats['IS']
    trs_best = gen(f, overall['comp'], overall['cfg'])
    tdf_best, _ = sim_v(data['IS'], f, trs_best)
    med_sl = float(tdf_best['sl'].median()) if len(tdf_best) else 30.0
    med_tp = med_sl * overall['cfg'].get('R', 1.5)
    side_mix = float((tdf_best['side'] > 0).mean()) if len(tdf_best) else 0.5
    pl = E.placebo(data['IS'], len(tdf_best), side_mix, med_sl, med_tp)
    # cost sweep: scale per-trade cost
    cs = {}
    for w in ('IS', 'OOS'):
        fw = feats[w]
        trs = gen(fw, overall['comp'], overall['cfg'])
        tdf, _ = sim_v(data[w], fw, trs)
        row = {}
        for mult in (0, 0.5, 1, 2):
            net = float((tdf['gross_pts'] - mult * tdf['cost_pts']).sum()) if len(tdf) else 0.0
            row[f'cost_x{mult}'] = round(net, 1)
        cs[w] = row

    # wins/loses where: by-year net for best on IS+OOS
    by_year, by_side = {}, {'LONG': [], 'SHORT': []}
    for w in ('IS', 'OOS'):
        fw = feats[w]
        trs = gen(fw, overall['comp'], overall['cfg'])
        tdf, _ = sim_v(data[w], fw, trs)
        if len(tdf):
            tdf = tdf.copy(); tdf['yr'] = pd.DatetimeIndex(tdf['t_in']).year
            for y, g in tdf.groupby('yr'):
                d = by_year.setdefault(int(y), {'n': 0, 'net': 0.0})
                d['n'] += len(g); d['net'] += float(g['net_pts'].sum())
            for s, nm in ((1, 'LONG'), (-1, 'SHORT')):
                g = tdf[tdf['side'] == s]
                by_side[nm].append(g['net_pts'].sum() if len(g) else 0.0)
                by_side[nm + '_n'] = by_side.get(nm + '_n', 0) + len(g)

    V = len(cfgs)
    both_pos = [r for r in res if r['IS']['net_pts'] > 0 and r['OOS']['net_pts'] > 0]
    verdict = 'FAIL'
    if overall['IS']['net_pts'] > 0 and overall['OOS']['net_pts'] > 0:
        verdict = 'PASS' if overall['OOS2']['net_pts'] > 0 else 'MARGINAL'

    out = {
        'concept': 'W6-02 ICT/SMC: sweep->MSS->OB/FVG sequence + separate component attribution, causal, MARKET fills',
        'verdict': verdict,
        'best_config': {'component': overall['comp'], **overall['cfg']},
        'IS': overall['IS'], 'OOS': overall['OOS'], 'OOS2': overall['OOS2'],
        'component_table': {c: {'cfg': b['cfg'], 'IS': b['IS'], 'OOS': b['OOS'], 'OOS2': b['OOS2']} for c, b in comp_best.items()},
        'full_model': {'cfg': comp_best['full']['cfg'], 'IS': comp_best['full']['IS'],
                       'OOS': comp_best['full']['OOS'], 'OOS2': comp_best['full']['OOS2']},
        'placebo': {'IS_mean_avgR': round(float(np.mean(pl)), 4), 'IS_max_avgR': round(float(np.max(pl)), 4),
                    'reps': [round(float(x), 4) for x in pl], 'n': len(tdf_best), 'med_sl': round(med_sl, 1)},
        'cost_sweep': cs,
        'best_of_search_null': {
            'variants': V, 'fleet_prior': 1200,
            'expected_best_t_single_regime_V52': round(float(np.sqrt(2 * np.log(V))), 2),
            'bonferroni_t_bar_fleet': 4.28,
            'both_regime_positive_count': len(both_pos),
            'beats_null': bool(verdict == 'PASS' and overall['OOS']['t'] > 2.0 and overall['IS']['t'] > 2.0),
        },
        'variants_tried': V,
        'wins_where': {'by_year': by_year, 'by_side_net': {k: round(float(sum(v)) if isinstance(v, list) else v, 1) for k, v in by_side.items()}},
        'loses_where': {'note': 'see by_year; full grid in script run'},
        'notes': f'sim mirror self-tested EXACT vs E.simulate. wall {time.time()-T0:.0f}s. Per-trade SL beyond structure+3pt buf, TP R x risk, 20-bar cap, flat 15:15.',
    }
    with open('/tmp/opencode_in/agent_W602_result.json', 'w') as fh:
        json.dump(out, fh, indent=1, default=str)
    print(json.dumps({'verdict': verdict, 'best': out['best_config'], 'IS': overall['IS'],
                      'OOS': overall['OOS'], 'OOS2': overall['OOS2'],
                      'both_pos': len(both_pos), 'wall_s': round(time.time()-T0)}, indent=1, default=str), flush=True)

if __name__ == '__main__':
    main()
