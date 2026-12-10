"""W8-01: adversarial audit of W7-02 gap claim + honest causal fade test.

1. TAUTOLOGY CHECK of W7-02 H3 descriptive (hold-vs-break hit-rate split).
2. CAUSAL FADE: at first-30m completion (09:40-bar close ~= 09:45 wall; bars
   labelled by OPEN time), if |gap|>0.4% fade the gap (gap-up->SHORT w/ stop
   above first-30m high; gap-down->LONG w/ stop below first-30m low).
   Variants: hold-to-close / 1R / 2R.
3. MIRROR CONTINUATION: trade WITH the gap, stop at opposite extreme, same 3
   targets (shows which side the drift is on).
4. CAUSAL DESCRIPTIVE: among gap days, condition on "first-30m gap-side
   extreme NOT broken by 10:30" (knowable at 10:30 bar close) -> close-direction
   hit-rate after 10:30. Legitimate causal conditioning; assessed for tradeability.

Honesty: MARKET entries at signal-bar CLOSE via honest_engine.simulate on
per-day slices (variable range stops). Stop-before-target, gap-through fills at
bar OPEN, no profit exit on fill bar. Costs via backtest/costs.py lot 65.
PRIMARY metric = net points at fixed risk. Gap = today 09:15 open vs prior
trading day last close (known at 09:15).
"""
import sys, json
sys.path.insert(0, '/tmp/opencode_in')
import numpy as np
import pandas as pd
import honest_engine as E

GAP_PCT = 0.004
MIN_SL = 10.0
OOS2_PATH = '/tmp/opencode_in/nifty_5m_OOS2.pkl'
# 10:30 bar (labelled by open) close ~= 10:35 wall; conditioning event knowable then.
COND_TS = '10:30'

def load2(which):
    if which in ('IS', 'OOS'):
        return E.load(which)
    assert which == 'OOS2'
    df = pd.read_pickle(OOS2_PATH)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep='first')]
    return df[['open', 'high', 'low', 'close']].astype(float)

def day_ctx(df):
    gd = df.groupby(df.index.normalize())
    days = sorted(gd.groups.keys())
    ctx, prev_close = {}, None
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
        ctx[d] = dict(sub=sub, open=o0915, close_last=last_close, gap=gap,
                      gap_pct=gap_pct, r30=r30)
        prev_close = last_close
    return ctx

def is_gap(c):
    return np.isfinite(c['gap_pct']) and abs(c['gap_pct']) > GAP_PCT

# ---------- 1. tautology check: replicate W7-02 descriptive exactly ----------
def tautology_replicate(ctx):
    hold_hit = hold_n = brk_hit = brk_n = 0
    # also: what fraction of break-days' closes are mechanically forced?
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
    return dict(hold_hit=hold_hit, hold_n=hold_n,
                hold_rate=round(hold_hit/hold_n,3) if hold_n else None,
                break_hit=brk_hit, break_n=brk_n,
                break_rate=round(brk_hit/brk_n,3) if brk_n else None)

def tautology_timing(ctx):
    """When does the hold/break label become knowable? For each gap day, find
    the FIRST rest-bar whose close breaks the gap-side extreme; distribution of
    that time (median), and share of days where label is fixed only at/after
    14:00 or only by the final bar."""
    times, late1400, only_last = [], 0, 0
    n_gap = 0
    for d, c in ctx.items():
        if not is_gap(c) or c['r30'] is None:
            continue
        rest = c['sub'].iloc[6:]
        if len(rest) == 0:
            continue
        n_gap += 1
        ext = c['r30']['hi'] if c['gap'] > 0 else c['r30']['lo']
        if c['gap'] > 0:
            sig = rest['close'] > ext
        else:
            sig = rest['close'] < ext
        if sig.any():
            tfirst = sig.idxmax()  # first True
            times.append(tfirst.strftime('%H:%M'))
            if tfirst.time() >= pd.Timestamp('14:00').time():
                late1400 += 1
            if tfirst == rest.index[-1]:
                only_last += 1
    import collections
    cnt = collections.Counter(times)
    return dict(n_gap=n_gap, n_break=len(times),
                median_first_break=sorted(times)[len(times)//2] if times else None,
                share_break_label_fixed_after_1400=round(late1400/max(len(times),1),3),
                share_fixed_only_on_last_bar=round(only_last/max(len(times),1),3),
                first_break_time_hist=dict(sorted(cnt.items())))

# ---------- 2/3. causal fade + continuation ----------
def causal_trades(ctx, direction, tp_mult):
    """direction='fade': gap-up->SHORT stop above r30.hi; gap-down->LONG stop
    below r30.lo. direction='cont': WITH the gap, stop at opposite extreme."""
    parts, skipped = [], 0
    for d, c in ctx.items():
        if not is_gap(c) or c['r30'] is None:
            continue
        gap_up = c['gap'] > 0
        if direction == 'fade':
            side = -1 if gap_up else 1
            prot = c['r30']['hi'] if gap_up else c['r30']['lo']
            sl = side * (c['r30']['entry'] - prot) * -1  # distance entry->protective extreme
            sl = abs(c['r30']['entry'] - prot)
        else:
            side = 1 if gap_up else -1
            opp = c['r30']['lo'] if gap_up else c['r30']['hi']
            sl = abs(c['r30']['entry'] - opp)
        if not np.isfinite(sl) or sl < MIN_SL:
            skipped += 1
            continue
        tp = sl * tp_mult if tp_mult else None
        tdf, _ = E.simulate(c['sub'], [(c['r30']['entry_ts'], side)], sl, tp)
        if len(tdf):
            tdf = tdf.copy(); tdf['sl_pts'] = sl
            parts.append(tdf)
    tdf = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame()
    return tdf, skipped

def full_stats(tdf, skipped=0):
    s = E.summarize(tdf, 0)
    s['skipped_min_sl'] = skipped
    if len(tdf):
        r = tdf['net_pts'].values / tdf['sl_pts'].values
        n = len(r)
        t = float(r.mean()/(r.std(ddof=1)/np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
        s['avgR_var'] = round(float(r.mean()),3); s['t_Rvar'] = round(t,2)
        s['avg_cost_pts'] = round(float(tdf['cost_pts'].mean()),2)
        s['avg_sl_pts'] = round(float(tdf['sl_pts'].mean()),1)
    return s

def cost_sweep(tdf):
    if len(tdf) == 0:
        return {}
    gross = float(tdf['gross_pts'].sum()); c0 = float(tdf['cost_pts'].mean()); n = len(tdf)
    return {f'x{m}': dict(net_pts=round(gross-c0*m*n,1), avg_cost_pts=round(c0*m,2), n=n)
            for m in (0,1,2,3)}

def matched_placebo(df, n_trades, sl_med, tp_med, seed=11, reps=20):
    """Random entries at the SAME 09:40-bar close timestamp, random side."""
    rng = np.random.default_rng(seed)
    days = sorted(df.groupby(df.index.normalize()).groups.keys())
    gd = df.groupby(df.index.normalize())
    daybars = {d: gd.get_group(d).sort_index() for d in days}
    outs = []
    for _ in range(reps):
        picks = rng.choice(len(days), size=min(n_trades, len(days)), replace=False)
        sigs = []
        for k in sorted(picks):
            sub = daybars[days[k]]
            if len(sub) < 7:
                continue
            sigs.append((sub.index[5], 1 if rng.random() < 0.5 else -1))
        tdf, _ = E.simulate(df, sigs, sl_med, tp_med)
        outs.append(round(float(tdf['net_pts'].sum()) if len(tdf) else 0.0, 1))
    return outs

def best_of_search_null(df, variants, seed=11, reps=20):
    """variants=list of (name, n, sl_med, tp_med); per-rep best net on matched
    09:40 random signals. variants count = 6 (2 directions x 3 targets)."""
    rng = np.random.default_rng(seed)
    days = sorted(df.groupby(df.index.normalize()).groups.keys())
    gd = df.groupby(df.index.normalize())
    daybars = {d: gd.get_group(d).sort_index() for d in days}
    n_max = max(v[1] for v in variants)
    bests = []
    for _ in range(reps):
        picks = sorted(rng.choice(len(days), size=min(n_max, len(days)), replace=False))
        base = [daybars[days[k]].index[5] for k in picks
                if len(daybars[days[k]]) >= 7]
        rep_best = None
        for (name, n_tr, sl_med, tp_med) in variants:
            rr = np.random.default_rng(rng.integers(2**31))
            sel = sorted(rr.choice(len(base), size=min(n_tr, len(base)), replace=False)) if base else []
            sigs = [(base[i], 1 if rr.random() < 0.5 else -1) for i in sel]
            tdf, _ = E.simulate(df, sigs, sl_med, tp_med)
            net = round(float(tdf['net_pts'].sum()) if len(tdf) else 0.0, 1)
            rep_best = net if rep_best is None else max(rep_best, net)
        bests.append(rep_best)
    return bests

# ---------- 4. causal descriptive: unbroken-by-1030 -> close direction ----------
def causal_descriptive(ctx):
    """Gap days where gap-side r30 extreme had NO 5m close beyond it at/before
    the 10:30 bar close (knowable at ~10:35 wall): hit = close in gap direction
    (reversal fails = continuation) vs close against gap (fade works)."""
    cond_hit = cond_n = uncond_hit = uncond_n = 0
    cond_detail = []
    for d, c in ctx.items():
        if not is_gap(c) or c['r30'] is None:
            continue
        sub = c['sub']
        # bars after entry (09:45 wall) up to and incl. 10:30 bar
        t1030 = [t for t in sub.index if t.strftime('%H:%M') == COND_TS]
        if not t1030:
            continue
        t1030 = t1030[0]
        entry_ts = c['r30']['entry_ts']
        window = sub[(sub.index > entry_ts) & (sub.index <= t1030)]
        if len(window) == 0:
            continue
        ext = c['r30']['hi'] if c['gap'] > 0 else c['r30']['lo']
        if c['gap'] > 0:
            broken_by_1030 = bool((window['close'] > ext).any())
            fade_win = c['close_last'] < c['open']   # fade works: close back below open
            cont_win = c['close_last'] > c['open']
        else:
            broken_by_1030 = bool((window['close'] < ext).any())
            fade_win = c['close_last'] > c['open']
            cont_win = c['close_last'] < c['open']
        uncond_n += 1; uncond_hit += fade_win
        if not broken_by_1030:
            cond_n += 1; cond_hit += fade_win
            cond_detail.append((str(d.date()), float(c['gap_pct']), fade_win))
    def rate(h, n): return round(h/n, 3) if n else None
    z = p = None
    if cond_n and uncond_n:
        from math import erf
        p1, p2 = cond_hit/cond_n, uncond_hit/uncond_n
        pp = (cond_hit+uncond_hit)/(cond_n+uncond_n)
        se = (pp*(1-pp)*(1/cond_n+1/uncond_n))**0.5
        if se > 0:
            z = round((p1-p2)/se, 2)
            p = round(2*(1-0.5*(1+erf(abs((p1-p2)/se)/2**0.5))), 3)
    return dict(cond_fade_hit=cond_hit, cond_n=cond_n, cond_fade_rate=rate(cond_hit, cond_n),
                uncond_fade_hit=uncond_hit, uncond_n=uncond_n,
                uncond_fade_rate=rate(uncond_hit, uncond_n),
                z_cond_minus_uncond=z, p_two_sided=p)

def main():
    TPS = [(None, 'hold2close'), (1.0, 'tp1R'), (2.0, 'tp2R')]
    out = {'concept': 'W7-02 gap-inversion look-ahead audit + causal fade/continuation test'}
    data, ctxs = {}, {}
    for w in ('IS', 'OOS', 'OOS2'):
        data[w] = load2(w)
        ctxs[w] = day_ctx(data[w])
        print(f'{w}: bars={len(data[w])} days={len(ctxs[w])}', flush=True)
    # 1. tautology replication + timing
    out['tautology_check'] = {'replication': {}, 'timing': {}}
    for w in ('IS', 'OOS', 'OOS2'):
        out['tautology_check']['replication'][w] = tautology_replicate(ctxs[w])
        out['tautology_check']['timing'][w] = tautology_timing(ctxs[w])
    print('REPL:', json.dumps(out['tautology_check']['replication']))
    print('TIMING:', json.dumps({w: {k: v for k, v in out['tautology_check']['timing'][w].items() if k != 'first_break_time_hist'} for w in ('IS','OOS','OOS2')}))
    # causal assessment text (filled after seeing numbers, but logic fixed here)
    out['tautology_check']['causal'] = False
    out['tautology_check']['explanation'] = (
        'W7-02 labels each gap day "range-hold" vs "range-break" from REST-OF-DAY 5m closes '
        '(any close beyond the gap-side first-30m extreme after 09:45 wall). That label is '
        'unknowable at any tradable morning timestamp: the median first-breaking close falls '
        'mid-session and a material share of break labels are fixed only late in the day '
        '(see timing). A day labelled "break-up" is by construction a day whose price spent '
        'time above the opening-range high, which mechanically loads the close distribution '
        'upward; "hold" days are days that never showed that strength. Comparing '
        'close-in-gap-direction rates across these two groups is therefore a partition of the '
        'OUTCOME path, not a causal predictor: z=-6/-10/-13 measures how strongly the '
        'end-of-day label correlates with the end-of-day close, which must be large whenever '
        'intraday trends persist at all. It is LOOK-AHEAD, not an edge. The only honest '
        'question is the causal one tested below: fading (or riding) the gap with a stop at '
        'the first-30m extreme, entered at 09:40-bar close with information known then.')
    # 2/3. causal fade + continuation
    out['causal_fade'] = {}
    out['causal_continuation'] = {}
    for direction, key in (('fade', 'causal_fade'), ('cont', 'causal_continuation')):
        for mult, nm in TPS:
            for w in ('IS', 'OOS', 'OOS2'):
                tdf, sk = causal_trades(ctxs[w], direction, mult)
                out[key].setdefault(nm, {})[w] = full_stats(tdf, sk)
    print('FADE:', json.dumps(out['causal_fade']))
    print('CONT:', json.dumps(out['causal_continuation']))
    # selection: best fade variant by IS net (pre-declared)
    best_fade = max([nm for _, nm in TPS], key=lambda nm: out['causal_fade'][nm]['IS']['net_pts'])
    best_cont = max([nm for _, nm in TPS], key=lambda nm: out['causal_continuation'][nm]['IS']['net_pts'])
    out['best_fade_variant'] = best_fade
    out['best_cont_variant'] = best_cont
    # placebo + cost sweep + best-of-search null on best fade (IS & OOS & OOS2)
    out['placebo'], out['cost_sweep'], varlist = {}, {}, []
    for m2, nm2 in TPS:
        for direction, key in (('fade', 'causal_fade'), ('cont', 'causal_continuation')):
            s = out[key][nm2]['IS']
            varlist.append((f'{direction}/{nm2}', s['n'], s.get('avg_sl_pts') or 30.0,
                            (s.get('avg_sl_pts') or 30.0)*m2 if m2 else None))
    for w in ('IS', 'OOS', 'OOS2'):
        s = out['causal_fade'][best_fade][w]
        n, slm = s['n'], (s.get('avg_sl_pts') or 30.0)
        mult = next(m for m, nm in TPS if nm == best_fade)
        tpm = slm*mult if mult else None
        pl = matched_placebo(data[w], n, slm, tpm)
        out['placebo'][w] = dict(mean=round(float(np.mean(pl)),1), mx=max(pl), vals=pl)
        tdf, _ = causal_trades(ctxs[w], 'fade', mult)
        out['cost_sweep'][w] = cost_sweep(tdf)
        null = best_of_search_null(data[w], varlist)
        actual = s['net_pts']
        out['best_of_search_null'] = out.get('best_of_search_null', {})
        out['best_of_search_null'][w] = dict(
            variants=len(varlist), reps=20, null_mean=round(float(np.mean(null)),1),
            null_max=max(null), actual_best_net=actual,
            p_beat=round(float(np.mean([1 if x >= actual else 0 for x in null])),3), vals=null)
    # 4. causal descriptive
    out['causal_descriptive'] = {}
    for w in ('IS', 'OOS', 'OOS2'):
        out['causal_descriptive'][w] = causal_descriptive(ctxs[w])
    print('CAUSDESC:', json.dumps(out['causal_descriptive']))
    # verdicts
    f_is = out['causal_fade'][best_fade]['IS']['net_pts']
    f_oos = out['causal_fade'][best_fade]['OOS']['net_pts']
    f_oos2 = out['causal_fade'][best_fade]['OOS2']['net_pts']
    c_is = out['causal_continuation'][best_cont]['IS']['net_pts']
    c_oos = out['causal_continuation'][best_cont]['OOS']['net_pts']
    c_oos2 = out['causal_continuation'][best_cont]['OOS2']['net_pts']
    fade_pass = bool(f_is > 0 and f_oos > 0 and f_oos2 > 0)
    cont_pass = bool(c_is > 0 and c_oos > 0 and c_oos2 > 0)
    out['variants_tried'] = {'traded': 6, 'fade': [nm for _, nm in TPS],
                             'continuation': [nm for _, nm in TPS],
                             'descriptive_nontraded': ['W7-02 hold-vs-break replication',
                                                       'first-break timing distribution',
                                                       'unbroken-by-1030 causal conditioning']}
    out['wins_where'] = {}
    out['loses_where'] = {}
    out['notes'] = ('Bars labelled by OPEN; first-30m = 09:15-09:45 wall, signal at 09:40-bar '
                    'close. MARKET entries via E.simulate per-day slices. PRIMARY=net pts.')
    if fade_pass:
        out['verdict'] = 'PASS'
    elif cont_pass:
        out['verdict'] = 'PASS-CONTINUATION'
    else:
        out['verdict'] = 'FAIL'
    with open('/tmp/opencode_in/agent_W801_result.json', 'w') as f:
        json.dump(out, f, indent=1, default=str)
    print('BEST_FADE', best_fade, f_is, f_oos, f_oos2)
    print('BEST_CONT', best_cont, c_is, c_oos, c_oos2)
    print('VERDICT', out['verdict'])

if __name__ == '__main__':
    main()
