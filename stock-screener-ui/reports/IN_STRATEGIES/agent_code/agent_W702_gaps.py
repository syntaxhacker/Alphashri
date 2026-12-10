"""W7-02: gap hypotheses H3 (gap-and-go w/ first-30m range) and H4 (gap-fade + VWAP touch).

H3: gaps >0.4% whose first-30m range HOLDS (no 5m CLOSE beyond the gap-side
    extreme after the first 30m) close in the gap direction more often than gaps
    that break it. Tradable: enter gap direction at 09:40-bar close (first-30m
    complete), stop at opposite first-30m extreme, tp in {1R, 2R, hold-to-close}.
H4: gap days (>0.4%) that TOUCH session VWAP before 11:00 revert toward/through
    VWAP more often than gap days that never touch. Tradable: enter fade at
    first-touch-bar close, stop beyond gap extreme (day extreme to entry),
    tp in {1R, hold-to-close}.

Honesty: MARKET entries at signal-bar CLOSE via honest_engine.simulate (per-day
slices so range-based variable stops keep exact engine fill rules: stop-before-
target, gap-through-stop fills at bar OPEN, no profit exit on fill bar).
Costs via backtest/costs.py lot 65. PRIMARY metric = NET POINTS.
Gap = today's 09:15 open vs prior trading day's last close (both known 09:15).
VWAP = cumulative mean of typical price (HLC3): volume column is all zeros in
these files, so equal-weighted; disclosed limitation.
Thresholds (0.4%, 30m, 11:00) are hypothesis-given, NOT searched.
"""
import sys, json
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

GAP_PCT = 0.004
MIN_SL = 10.0
OOS2_PATH = '/tmp/opencode_in/nifty_5m_OOS2.pkl'

def load2(which):
    if which in ('IS', 'OOS'):
        return E.load(which)
    assert which == 'OOS2'
    df = pd.read_pickle(OOS2_PATH)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep='first')]
    return df[['open', 'high', 'low', 'close']].astype(float)

def days_of(df):
    return sorted(df.groupby(df.index.normalize()).groups.keys())

def day_ctx(df):
    """Per-day causal context: prev_close, gap, first-30m range, vwap, touches."""
    gd = df.groupby(df.index.normalize())
    days = sorted(gd.groups.keys())
    ctx = {}
    prev_close = None
    for d in days:
        sub = gd.get_group(d).sort_index()
        o0915 = float(sub.iloc[0]['open'])
        last_close = float(sub.iloc[-1]['close'])
        gap = o0915 - prev_close if prev_close else np.nan
        gap_pct = gap / prev_close if prev_close else np.nan
        first6 = sub.iloc[:6]
        r30 = None
        if len(first6) == 6:
            r30 = dict(hi=float(first6['high'].max()), lo=float(first6['low'].min()),
                       entry_ts=first6.index[5], entry=float(first6.iloc[5]['close']))
        typ = (sub['high'] + sub['low'] + sub['close']) / 3.0
        vwap = typ.expanding().mean()
        pre11 = sub[sub.index.time < pd.Timestamp('11:00').time()]
        touch_ts, touch_px = None, None
        for ts, row in pre11.iterrows():
            v = float(vwap.loc[ts])
            if float(row['low']) <= v <= float(row['high']):
                touch_ts, touch_px = ts, float(row['close'])
                break
        ctx[d] = dict(sub=sub, open=o0915, close_last=last_close, gap=gap,
                      gap_pct=gap_pct, r30=r30, vwap=vwap, touch_ts=touch_ts,
                      touch_px=touch_px, vwap_last=float(vwap.iloc[-1]))
        prev_close = last_close
    return ctx

def is_gap(c):
    return np.isfinite(c['gap_pct']) and abs(c['gap_pct']) > GAP_PCT

# ---------------- H3 descriptive ----------------
def h3_descriptive(ctx):
    hold_hit, hold_n, brk_hit, brk_n = 0, 0, 0, 0
    for d, c in ctx.items():
        if not is_gap(c) or c['r30'] is None:
            continue
        rest = c['sub'].iloc[6:]
        if len(rest) == 0:
            continue
        ext = c['r30']['hi'] if c['gap'] > 0 else c['r30']['lo']
        if c['gap'] > 0:
            broke = bool((rest['close'] > ext).any())
            hit = c['close_last'] > c['open']
        else:
            broke = bool((rest['close'] < ext).any())
            hit = c['close_last'] < c['open']
        if broke:
            brk_n += 1; brk_hit += hit
        else:
            hold_n += 1; hold_hit += hit
    def rate(h, n): return round(h / n, 3) if n else None
    z, p = None, None
    if hold_n and brk_n:
        p1, p2 = hold_hit / hold_n, brk_hit / brk_n
        pp = (hold_hit + brk_hit) / (hold_n + brk_n)
        se = (pp * (1 - pp) * (1 / hold_n + 1 / brk_n)) ** 0.5
        if se > 0:
            from math import erf
            z = (p1 - p2) / se
            p = round(2 * (1 - 0.5 * (1 + erf(abs(z) / 2 ** 0.5))), 3)
            z = round(z, 2)
    return dict(hold_hit=hold_hit, hold_n=hold_n, hold_rate=rate(hold_hit, hold_n),
                break_hit=brk_hit, break_n=brk_n, break_rate=rate(brk_hit, brk_n),
                z_hold_minus_break=z, p_two_sided=p)

# ---------------- H3 tradable ----------------
def h3_trades(df, ctx, tp_mult):
    """Enter gap dir at 09:40 close; stop at opposite 30m extreme."""
    parts = []
    skipped = 0
    for d, c in ctx.items():
        if not is_gap(c) or c['r30'] is None:
            continue
        side = 1 if c['gap'] > 0 else -1
        entry = c['r30']['entry_ts']
        px = c['r30']['entry']
        opp = c['r30']['lo'] if side > 0 else c['r30']['hi']
        sl = side * (px - opp)
        if not np.isfinite(sl) or sl < MIN_SL:
            skipped += 1
            continue
        tp = sl * tp_mult if tp_mult else None
        day = c['sub']
        tdf, _ = E.simulate(day, [(entry, side)], sl, tp)
        if len(tdf):
            tdf = tdf.copy(); tdf['sl_pts'] = sl
            parts.append(tdf)
    tdf = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()
    return tdf, skipped

# ---------------- H4 descriptive ----------------
def h4_descriptive(ctx):
    t_fade, t_n, nt_fade, nt_n = 0, 0, 0, 0
    t_thru, nt_thru = 0, 0
    for d, c in ctx.items():
        if not is_gap(c):
            continue
        touched = c['touch_ts'] is not None
        if c['gap'] > 0:
            fade = c['close_last'] < c['open']
            thru = c['close_last'] < c['vwap_last']
        else:
            fade = c['close_last'] > c['open']
            thru = c['close_last'] > c['vwap_last']
        if touched:
            t_n += 1; t_fade += fade; t_thru += thru
        else:
            nt_n += 1; nt_fade += fade; nt_thru += thru
    def rate(h, n): return round(h / n, 3) if n else None
    return dict(touch_fade=t_fade, touch_n=t_n, touch_fade_rate=rate(t_fade, t_n),
                notouch_fade=nt_fade, notouch_n=nt_n, notouch_fade_rate=rate(nt_fade, nt_n),
                touch_thru=t_thru, touch_thru_rate=rate(t_thru, t_n),
                notouch_thru=nt_thru, notouch_thru_rate=rate(nt_thru, nt_n))

# ---------------- H4 tradable ----------------
def h4_trades(df, ctx, tp_mult):
    """Fade at first pre-11:00 VWAP-touch bar close; stop beyond gap extreme."""
    parts = []
    skipped = 0
    for d, c in ctx.items():
        if not is_gap(c) or c['touch_ts'] is None:
            continue
        side = -1 if c['gap'] > 0 else 1
        sub = c['sub']
        upto = sub.loc[:c['touch_ts']]
        if side < 0:
            ext = float(upto['high'].max())
            sl = (ext - c['touch_px'])
        else:
            ext = float(upto['low'].min())
            sl = (c['touch_px'] - ext)
        if not np.isfinite(sl) or sl < MIN_SL:
            skipped += 1
            continue
        tp = sl * tp_mult if tp_mult else None
        tdf, _ = E.simulate(sub, [(c['touch_ts'], side)], sl, tp)
        if len(tdf):
            tdf = tdf.copy(); tdf['sl_pts'] = sl
            parts.append(tdf)
    tdf = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()
    return tdf, skipped

# ---------------- stats ----------------
def full_stats(tdf, min_sl_skipped=0):
    s = E.summarize(tdf, 0)
    s['skipped_min_sl'] = min_sl_skipped
    if len(tdf):
        r = (tdf['net_pts'].values / tdf['sl_pts'].values)
        n = len(r)
        t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
        s['avgR_var'] = round(float(r.mean()), 3)
        s['t_Rvar'] = round(t, 2)
        s['avg_cost_pts'] = round(float(tdf['cost_pts'].mean()), 2)
        s['avg_sl_pts'] = round(float(tdf['sl_pts'].mean()), 1)
    return s

def cost_sweep(tdf):
    if len(tdf) == 0:
        return {}
    gross = float(tdf['gross_pts'].sum())
    c0 = float(tdf['cost_pts'].mean())
    n = len(tdf)
    return {f'x{m}': dict(net_pts=round(gross - c0 * m * n, 1),
                          avg_cost_pts=round(c0 * m, 2), n=n) for m in (0, 1, 2, 3)}

def placebo_null(df, n_trades, side_mix, sl_med, tp_med, entry_mode, seed=7, reps=20):
    """Matched-frequency random entries. entry_mode: 'h3' (09:40 close) or
    'h4' (random bar close 09:30..10:55). Returns list of net_pts."""
    rng = np.random.default_rng(seed)
    days = days_of(df)
    gd = df.groupby(df.index.normalize())
    daybars = {d: gd.get_group(d).sort_index() for d in days}
    outs = []
    for _ in range(reps):
        picks = rng.choice(len(days), size=min(n_trades, len(days)), replace=False)
        sigs, per = [], {}
        for k in sorted(picks):
            d = days[k]
            sub = daybars[d]
            if entry_mode == 'h3':
                if len(sub) < 7:
                    continue
                ts = sub.index[5]
            else:
                pre = sub[sub.index.time < pd.Timestamp('11:00').time()]
                pre = pre[pre.index.time >= pd.Timestamp('09:30').time()]
                if len(pre) == 0:
                    continue
                ts = pre.index[rng.integers(len(pre))]
            side = 1 if rng.random() < side_mix else -1
            sigs.append((ts, side)); per[ts] = sl_med
        tdf, _ = E.simulate(df, sigs, sl_med, tp_med)
        outs.append(round(float(tdf['net_pts'].sum()) if len(tdf) else 0.0, 1))
    return outs

def best_of_search_null(df, variants, entry_mode, seed=7, reps=20):
    """Per-rep best net across variants on matched random signals. variants =
    list of (name, n_trades, side_mix, sl_med, tp_med)."""
    rng = np.random.default_rng(seed)
    days = days_of(df)
    gd = df.groupby(df.index.normalize())
    daybars = {d: gd.get_group(d).sort_index() for d in days}
    n_max = max(v[1] for v in variants)
    bests = []
    for _ in range(reps):
        picks = sorted(rng.choice(len(days), size=min(n_max, len(days)), replace=False))
        base = []
        for k in picks:
            d = days[k]
            sub = daybars[d]
            if entry_mode == 'h3':
                if len(sub) < 7:
                    continue
                ts = sub.index[5]
            else:
                pre = sub[sub.index.time < pd.Timestamp('11:00').time()]
                pre = pre[pre.index.time >= pd.Timestamp('09:30').time()]
                if len(pre) == 0:
                    continue
                ts = pre.index[rng.integers(len(pre))]
            base.append(ts)
        rep_best = None
        for (name, n_tr, mix, sl_med, tp_med) in variants:
            rr = np.random.default_rng(rng.integers(2**31))
            sel = sorted(rr.choice(len(base), size=min(n_tr, len(base)), replace=False)) if base else []
            sigs = [(base[i], 1 if rr.random() < mix else -1) for i in sel]
            tdf, _ = E.simulate(df, sigs, sl_med, tp_med)
            net = round(float(tdf['net_pts'].sum()) if len(tdf) else 0.0, 1)
            rep_best = net if rep_best is None else max(rep_best, net)
        bests.append(rep_best)
    return bests

def main():
    H3_TPS = [(1.0, 'tp1R'), (2.0, 'tp2R'), (None, 'hold2close')]
    H4_TPS = [(1.0, 'tp1R'), (None, 'hold2close')]
    out = {'concept': 'gap hypotheses H3 (gap-and-go first-30m) / H4 (gap-fade + VWAP touch)',
           'H3': {'descriptive': {}, 'tradable': {}}, 'H4': {'descriptive': {}, 'tradable': {}}}
    data, ctxs = {}, {}
    for w in ('IS', 'OOS', 'OOS2'):
        data[w] = load2(w)
        ctxs[w] = day_ctx(data[w])
        print(f'{w}: bars={len(data[w])} days={len(ctxs[w])}', flush=True)
    # descriptives
    for w in ('IS', 'OOS', 'OOS2'):
        out['H3']['descriptive'][w] = h3_descriptive(ctxs[w])
        out['H4']['descriptive'][w] = h4_descriptive(ctxs[w])
    print('H3 desc:', json.dumps(out['H3']['descriptive'], default=str))
    print('H4 desc:', json.dumps(out['H4']['descriptive'], default=str))
    # tradables
    for w in ('IS', 'OOS', 'OOS2'):
        for mult, nm in H3_TPS:
            tdf, sk = h3_trades(data[w], ctxs[w], mult)
            out['H3']['tradable'].setdefault(nm, {})[w] = full_stats(tdf, sk)
        for mult, nm in H4_TPS:
            tdf, sk = h4_trades(data[w], ctxs[w], mult)
            out['H4']['tradable'].setdefault(nm, {})[w] = full_stats(tdf, sk)
    print('H3 trad:', json.dumps(out['H3']['tradable'], default=str))
    print('H4 trad:', json.dumps(out['H4']['tradable'], default=str))
    # select best variant per hypothesis by IS net (pre-declared selection rule)
    best = {}
    for h, tps in (('H3', H3_TPS), ('H4', H4_TPS)):
        nms = [nm for _, nm in tps]
        b = max(nms, key=lambda nm: out[h]['tradable'][nm]['IS']['net_pts'])
        best[h] = b
    out['best_config'] = {h: {'variant': best[h],
                              'IS': out[h]['tradable'][best[h]]['IS'],
                              'OOS': out[h]['tradable'][best[h]]['OOS'],
                              'OOS2': out[h]['tradable'][best[h]]['OOS2']} for h in ('H3', 'H4')}
    # verdicts: net>0 in IS AND OOS
    verdicts = {}
    for h in ('H3', 'H4'):
        isn = out['best_config'][h]['IS']['net_pts']
        oosn = out['best_config'][h]['OOS']['net_pts']
        verdicts[h] = 'PASS' if (isn > 0 and oosn > 0) else 'FAIL'
    out['verdicts'] = verdicts
    out['verdict'] = 'PASS' if any(v == 'PASS' for v in verdicts.values()) else 'FAIL'
    # placebo + cost sweep + best-of-search null for best variant (IS & OOS)
    out['placebo'], out['cost_sweep'], out['best_of_search_null'] = {}, {}, {}
    for h, tps, mode in (('H3', H3_TPS, 'h3'), ('H4', H4_TPS, 'h4')):
        b = best[h]
        mult = dict(tps)[b] if False else next(m for m, nm in tps if nm == b)
        out['placebo'][h], out['cost_sweep'][h], out['best_of_search_null'][h] = {}, {}, {}
        varlist = []
        for m2, nm2 in tps:
            s = out[h]['tradable'][nm2]['IS']
            varlist.append((nm2, s['n'],
                            0.5, s.get('avg_sl_pts') or 30.0,
                            (s.get('avg_sl_pts') or 30.0) * m2 if m2 else None))
        for w in ('IS', 'OOS'):
            s = out[h]['tradable'][b][w]
            n, slm = s['n'], (s.get('avg_sl_pts') or 30.0)
            tpm = slm * mult if mult else None
            mix = 0.5
            pl = placebo_null(data[w], n, mix, slm, tpm, mode)
            out['placebo'][h][w] = dict(variant=b, mean=round(float(np.mean(pl)), 1),
                                         mx=max(pl), vals=pl)
            # cost sweep recomputed exactly from stored trades? use summary-level exact arith
            tdf, _ = (h3_trades(data[w], ctxs[w], mult) if h == 'H3'
                      else h4_trades(data[w], ctxs[w], mult))
            out['cost_sweep'][h][w] = cost_sweep(tdf)
            null = best_of_search_null(data[w], varlist, mode)
            actual = s['net_pts']
            out['best_of_search_null'][h][w] = dict(
                variants=len(tps), reps=20, null_mean=round(float(np.mean(null)), 1),
                null_max=max(null), actual_best_net=actual,
                p_beat=round(float(np.mean([1 if x >= actual else 0 for x in null])), 3),
                vals=null)
    out['variants_tried'] = {'traded': 5, 'H3': [nm for _, nm in H3_TPS],
                             'H4': [nm for _, nm in H4_TPS],
                             'descriptive_nontraded': ['H3 hold-vs-break hit-rate',
                                                       'H4 touch-vs-notouch reversion-rate']}
    out['wins_where'], out['loses_where'] = {'H3': 'see descriptive hold/break split',
                                            'H4': 'see descriptive touch/notouch split'}, {}
    out['notes'] = ('VWAP equal-weighted (volume=0 in files). Per-day E.simulate keeps exact '
                    'fill honesty with variable range stops. Selection rule pre-declared: best '
                    'variant by IS net; PASS requires OOS net>0 too. avgR_var uses per-trade sl.')
    with open('/tmp/opencode_in/agent_W702_result.json', 'w') as f:
        json.dump(out, f, indent=1, default=str)
    print('BEST', json.dumps(out['best_config'], default=str))
    print('VERDICTS', verdicts, out['verdict'])

if __name__ == '__main__':
    main()
