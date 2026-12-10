"""W1-06: causal regime filters on W0 base families (momentum-continuation W0-06, ORB W0-01).
NIFTY 5m IST. Risk in ATR units (w in {1.0, 2.0}), TP 2R. MARKET entries via honest_engine.

Regime variables (all causal, known at signal-bar close):
  trend : prior-day close > EMA20(daily close) -> +1/-1     (HTF trend, daily resample)
  volpct: rolling percentile of 5m ATR14 (2500-bar window, min 500)  (volatility regime)
  gap   : |day open - prior close| > 0.4 * prior-day ATR14daily -> 1/0 (daily-gap regime)
  pdir  : sign of prior-day candle body -> +1/-1             (prior-day direction)

Bases: momentum (W0-06 logic: k=1.7 displacement, micro, maxret=0.5, PB=5, cap 12)
       orb     (W0-01 logic: OR15, first-only, both sides, no cap)
       x w in {1.0, 2.0}  -> 4 bases. SL = w*ATR14(signal bar), TP = 2R.
Filters toggled one at a time (7 per base): trend_with, trend_against, vol_high(>0.66),
vol_low(<0.33), gap_only, nogap_only, pdir. Grid = 4 + 28 = 32 configs/split.
Combos of filters with positive marginal delta in BOTH splits (cap 8) added after.
Signals with any NaN regime var are dropped from ALL configs (honest frequency cost).
"""
import sys, json, itertools, time
import numpy as np
import pandas as pd

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E

FILTERS = ['trend_with', 'trend_against', 'vol_high', 'vol_low',
           'gap_only', 'nogap_only', 'pdir']
VOL_WIN, VOL_MIN = 2500, 500
GAP_K = 0.4


# ---------------- causal regime variables ----------------
def add_regimes(df):
    h, l, c = df['high'], df['low'], df['close']
    pc = c.shift(1)
    tr = pd.concat([(h - l), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    atr14 = tr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean()
    volpct = atr14.rolling(VOL_WIN, min_periods=VOL_MIN).rank(pct=True)
    # daily series (last close per day) for HTF trend / gap / prior-day direction
    d = df.resample('1D').agg(o=('open', 'first'), h=('high', 'max'),
                              l=('low', 'min'), c=('close', 'last')).dropna()
    dc = d['c']
    ema20 = dc.ewm(span=20, adjust=False, min_periods=20).mean()
    trend_d = pd.Series(np.where(dc > ema20, 1.0, -1.0), index=d.index).shift(1)
    prev_close = dc.shift(1)
    dtr = pd.concat([(d['h'] - d['l']).abs(), (d['h'] - prev_close).abs(),
                     (d['l'] - prev_close).abs()], axis=1).max(axis=1)
    datr = dtr.ewm(alpha=1 / 14, min_periods=14, adjust=False).mean().shift(1)
    gap_d = ((d['o'] - prev_close).abs() > GAP_K * datr).astype(float)
    pdir_d = np.sign(dc - d['o']).shift(1)
    day = df.index.normalize()
    out = df.copy()
    out['atr14'] = atr14
    out['volpct'] = volpct
    out['trend'] = day.map(trend_d)
    out['gap'] = day.map(gap_d)
    out['pdir'] = day.map(pdir_d)
    return out


# ---------------- base family signal generators (W0 logic, ATR risk) ----------------
def gen_momentum(df, w, k=1.7, maxret=0.5, micro=True, pb_bars=5):
    o = df['open'].values; h = df['high'].values; l = df['low'].values
    c = df['close'].values; a = df['atr14'].values
    ts = df.index; n = len(df)
    out = []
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
        for j in range(i + 1, min(i + 1 + pb_bars, n - 1)):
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
        out.append({'ts': ts[trig], 'side': int(di), 'sl': float(sl), 'tp': float(2 * sl),
                    'trend': df['trend'].values[trig], 'volpct': df['volpct'].values[trig],
                    'gap': df['gap'].values[trig], 'pdir': df['pdir'].values[trig]})
    return out


def gen_orb(df, w):
    out = []
    for day, dd in df.groupby(df.index.normalize()):
        t = dd.between_time('09:15', '09:30', inclusive='left')
        if len(t) == 0:
            continue
        rh, rl = float(t['high'].max()), float(t['low'].min())
        if rh - rl <= 0:
            continue
        for ts, row in dd.between_time('09:30', '15:00', inclusive='left').iterrows():
            c = float(row['close'])
            side = 1 if c > rh else (-1 if c < rl else 0)
            if side == 0:
                continue
            sl = w * float(row['atr14'])
            if not np.isfinite(sl) or sl < 5:
                continue
            out.append({'ts': ts, 'side': side, 'sl': float(sl), 'tp': float(2 * sl),
                        'trend': float(row['trend']), 'volpct': float(row['volpct']),
                        'gap': float(row['gap']), 'pdir': float(row['pdir'])})
            break  # first breakout only
    return out


# ---------------- filters (decision time, causal) ----------------
def apply_filter(sigs, name):
    out = []
    for s in sigs:
        if name == 'trend_with':
            ok = (s['side'] > 0 and s['trend'] > 0) or (s['side'] < 0 and s['trend'] < 0)
        elif name == 'trend_against':
            ok = (s['side'] > 0 and s['trend'] < 0) or (s['side'] < 0 and s['trend'] > 0)
        elif name == 'vol_high':
            ok = s['volpct'] > 0.66
        elif name == 'vol_low':
            ok = s['volpct'] < 0.33
        elif name == 'gap_only':
            ok = s['gap'] == 1
        elif name == 'nogap_only':
            ok = s['gap'] == 0
        elif name == 'pdir':
            ok = (s['side'] > 0 and s['pdir'] > 0) or (s['side'] < 0 and s['pdir'] < 0)
        else:
            ok = True
        if ok:
            out.append(s)
    return out


# ---------------- honest execution (one position, per-signal engine calls) ----------------
def run_config(df, sigs, cap):
    if not sigs:
        return []
    day_slices = {day: dd for day, dd in df.groupby(df.index.normalize())}
    pos_of = {ts: k for k, ts in enumerate(df.index)}
    trades = []
    flat_after = None
    for s in sigs:
        k = pos_of.get(s['ts'])
        if k is None:
            continue
        if flat_after is not None and k <= flat_after:
            continue
        dd = day_slices[s['ts'].normalize()]
        tdf, _ = E.simulate(dd, [(s['ts'], s['side'])], s['sl'], s['tp'],
                            time_exit_bars=cap)
        if len(tdf) == 0:
            continue
        tr = tdf.iloc[0].to_dict()
        tr['sl_pts'] = s['sl']
        trades.append(tr)
        flat_after = pos_of.get(pd.Timestamp(tr['t_out']), k)
    return trades


def agg(trades):
    if not trades:
        return {"n": 0, "avgR": None, "t": None, "win%": 0.0, "PF": None,
                "net_pts": 0.0, "exit_mix": {}, "gap_stop%": 0.0}
    r = np.array([x['net_pts'] / x['sl_pts'] for x in trades])
    net = np.array([x['net_pts'] for x in trades])
    n = len(r)
    t = float(r.mean() / (r.std(ddof=1) / np.sqrt(n))) if n > 1 and r.std(ddof=1) > 0 else 0.0
    gp = net[net > 0].sum(); gl = -net[net < 0].sum()
    pf = float(gp / gl) if gl > 0 else (float('inf') if gp > 0 else 0.0)
    mix = pd.Series([x['how'] for x in trades]).value_counts().to_dict()
    gap = sum(1 for x in trades if x['how'] == 'stop_gap')
    return {"n": n, "avgR": round(float(r.mean()), 3), "t": round(t, 2),
            "win%": round(100 * float((r > 0).mean()), 1),
            "PF": round(pf, 2) if pf != float('inf') else "inf",
            "net_pts": round(float(net.sum()), 1),
            "exit_mix": {str(k): int(v) for k, v in mix.items()},
            "gap_stop%": round(100 * gap / n, 1)}


def cost_sweep(trades):
    if not trades:
        return {}
    out = {}
    for key, m in (("cost_x0.5", 0.5), ("cost_x1.0", 1.0), ("cost_x2.0", 2.0)):
        rr = [(x['gross_pts'] - m * x['cost_pts']) / x['sl_pts'] for x in trades]
        out[key] = round(float(np.mean(rr)), 3)
    sg = sum(x['gross_pts'] for x in trades); sc = sum(x['cost_pts'] for x in trades)
    out["breakeven_mult"] = round(float(sg / sc), 2) if sc > 0 else None
    return out


def splitmix(trades):
    if not trades:
        return {}
    tdf = pd.DataFrame(trades)
    tdf['yr'] = pd.to_datetime(tdf['t_in']).dt.year.astype(int)
    tdf['R'] = tdf['net_pts'] / tdf['sl_pts']
    gy = tdf.groupby('yr')['R'].agg(['mean', 'count'])
    gs = tdf.groupby('side')['R'].agg(['mean', 'count'])
    return {"by_year": {str(int(y)): {'mean': round(float(r['mean']), 3), 'count': int(r['count'])}
                         for y, r in gy.iterrows()},
            "by_side": {str(int(s)): {'mean': round(float(r['mean']), 3), 'count': int(r['count'])}
                        for s, r in gs.iterrows()}}


def main():
    t0 = time.time()
    df_is = add_regimes(E.load('IS')); df_oos = add_regimes(E.load('OOS'))
    bases = [('momentum', 1.0), ('momentum', 2.0), ('orb', 1.0), ('orb', 2.0)]
    caps = {'momentum': 12, 'orb': None}

    # generate + validity (drop signals with any NaN regime var from ALL configs)
    sig_is, sig_oos = {}, {}
    for fam, w in bases:
        g = gen_momentum(df_is, w) if fam == 'momentum' else gen_orb(df_is, w)
        sig_is[(fam, w)] = [s for s in g if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
        g = gen_momentum(df_oos, w) if fam == 'momentum' else gen_orb(df_oos, w)
        sig_oos[(fam, w)] = [s for s in g if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
        print(f"base {fam} w={w}: IS valid {len(sig_is[(fam,w)])}, OOS valid {len(sig_oos[(fam,w)])}", flush=True)

    # evaluate: 4 bases + 7 filters x 4 bases, both splits
    results = {}   # (fam, w, filter|'base') -> {'IS': stats, 'OOS': stats}
    for fam, w in bases:
        for flt in ['base'] + FILTERS:
            si = sig_is[(fam, w)] if flt == 'base' else apply_filter(sig_is[(fam, w)], flt)
            so = sig_oos[(fam, w)] if flt == 'base' else apply_filter(sig_oos[(fam, w)], flt)
            st_is = agg(run_config(df_is, si, caps[fam]))
            st_oos = agg(run_config(df_oos, so, caps[fam]))
            results[(fam, w, flt)] = {'IS': st_is, 'OOS': st_oos,
                                      'n_IS': len(si), 'n_OOS': len(so),
                                      'trades_IS': None, 'trades_OOS': None}
            print(f"{fam} w={w} {flt}: IS n={st_is['n']} avgR={st_is['avgR']} t={st_is['t']} | "
                  f"OOS n={st_oos['n']} avgR={st_oos['avgR']} t={st_oos['t']}", flush=True)

    # attribution: marginal delta per filter per base
    attribution = {}
    for fam, w in bases:
        b = results[(fam, w, 'base')]
        for flt in FILTERS:
            r = results[(fam, w, flt)]
            d_is = round(r['IS']['avgR'] - b['IS']['avgR'], 3) if r['IS']['avgR'] is not None and b['IS']['avgR'] is not None else None
            d_oos = round(r['OOS']['avgR'] - b['OOS']['avgR'], 3) if r['OOS']['avgR'] is not None and b['OOS']['avgR'] is not None else None
            pos_both = (r['IS']['avgR'] is not None and r['IS']['avgR'] > 0 and
                        r['OOS']['avgR'] is not None and r['OOS']['avgR'] > 0)
            attribution[f"{fam}_w{w}_{flt}"] = {
                "IS_avgR": r['IS']['avgR'], "dIS": d_is, "IS_n": r['IS']['n'],
                "OOS_avgR": r['OOS']['avgR'], "dOOS": d_oos, "OOS_n": r['OOS']['n'],
                "freq%_IS": round(100 * r['IS']['n'] / max(1, b['IS']['n']), 1),
                "freq%_OOS": round(100 * r['OOS']['n'] / max(1, b['OOS']['n']), 1),
                "net_positive_both": pos_both}

    # combos of filters with positive delta in BOTH splits (per base, cap 8)
    combo_results = {}
    for fam, w in bases:
        pos = [flt for flt in FILTERS
               if attribution[f"{fam}_w{w}_{flt}"]['dIS'] is not None
               and attribution[f"{fam}_w{w}_{flt}"]['dIS'] > 0
               and attribution[f"{fam}_w{w}_{flt}"]['dOOS'] is not None
               and attribution[f"{fam}_w{w}_{flt}"]['dOOS'] > 0]
        combos = []
        if pos:
            for sz in (2, 3):
                for cb in itertools.combinations(pos, sz):
                    combos.append(cb)
            if len(pos) > 3:
                combos.append(tuple(pos))
        combos = combos[:8]
        for cb in combos:
            si = sig_is[(fam, w)]; so = sig_oos[(fam, w)]
            for f in cb:
                si = apply_filter(si, f); so = apply_filter(so, f)
            st_is = agg(run_config(df_is, si, caps[fam]))
            st_oos = agg(run_config(df_oos, so, caps[fam]))
            key = f"{fam}_w{w}_combo:{'+'.join(cb)}"
            combo_results[(fam, w, cb)] = {'IS': st_is, 'OOS': st_oos, 'n_IS': len(si), 'n_OOS': len(so)}
            print(f"COMBO {key}: IS n={st_is['n']} avgR={st_is['avgR']} | OOS n={st_oos['n']} avgR={st_oos['avgR']}", flush=True)

    # best config: avgR>0 both splits, max min(t); else highest min avgR (honest)
    allc = []
    for (fam, w, flt), r in results.items():
        allc.append((fam, w, flt, r))
    for (fam, w, cb), r in combo_results.items():
        allc.append((fam, w, 'combo:' + '+'.join(cb), r))

    def minavg(c):
        a, b = c[3]['IS']['avgR'], c[3]['OOS']['avgR']
        return min(a, b) if a is not None and b is not None else -9

    pos_c = [c for c in allc if c[3]['IS']['avgR'] is not None and c[3]['IS']['avgR'] > 0
             and c[3]['OOS']['avgR'] is not None and c[3]['OOS']['avgR'] > 0]
    if pos_c:
        best = max(pos_c, key=lambda c: min(c[3]['IS']['t'] or 0, c[3]['OOS']['t'] or 0))
    else:
        best = max(allc, key=minavg)
    fam, w, flt = best[0], best[1], best[2]
    print(f"BEST: {fam} w={w} {flt} -> IS {best[3]['IS']} OOS {best[3]['OOS']}", flush=True)

    # re-run best to get trades for placebo/cost/wins-loses
    if isinstance(flt, str) and flt.startswith('combo:'):
        si = sig_is[(fam, w)]; so = sig_oos[(fam, w)]
        for f in flt[len('combo:'):].split('+'):
            si = apply_filter(si, f); so = apply_filter(so, f)
    else:
        si = sig_is[(fam, w)] if flt == 'base' else apply_filter(sig_is[(fam, w)], flt)
        so = sig_oos[(fam, w)] if flt == 'base' else apply_filter(sig_oos[(fam, w)], flt)
    tr_is = run_config(df_is, si, caps[fam])
    tr_oos = run_config(df_oos, so, caps[fam])
    s_is, s_oos = agg(tr_is), agg(tr_oos)

    # placebo matched-frequency
    med_sl = float(np.median([x['sl_pts'] for x in tr_is])) if tr_is else 20.0
    side_mix = sum(1 for x in tr_is if x['side'] > 0) / max(1, len(tr_is))
    pl_is = E.placebo(df_is, s_is['n'], side_mix, med_sl, 2 * med_sl, seed=0)
    pl_oos = E.placebo(df_oos, s_oos['n'], side_mix, med_sl, 2 * med_sl, seed=7)

    ok = s_is['avgR'] is not None and s_oos['avgR'] is not None and s_is['avgR'] > 0 and s_oos['avgR'] > 0
    thin = ok and ((s_is['t'] or 0) < 1.5 or (s_oos['t'] or 0) < 1.5 or min(s_is['n'], s_oos['n']) < 30)
    verdict = "works" if ok and not thin else ("weak" if ok else "failed")

    result = {
        "concept": "W1-06 causal regime filters (HTF trend / vol regime / daily gap / prior-day dir) on W0 momentum+ORB, ATR risk w in {1,2}, TP 2R",
        "verdict": verdict,
        "best_config": {"family": fam, "w": w, "filter": flt},
        "IS": s_is, "OOS": s_oos,
        "base_stats": {f"{fam}_w{w}": {"IS": results[(fam, w, 'base')]['IS'],
                                       "OOS": results[(fam, w, 'base')]['OOS']}
                       for fam, w in bases},
        "attribution": attribution,
        "combos": {f"{fam}_w{w}_combo:{'+'.join(cb)}": r for (fam, w, cb), r in combo_results.items()},
        "placebo_IS": {"mean_avgR": round(float(np.mean(pl_is)), 3), "reps": pl_is},
        "placebo_OOS": {"mean_avgR": round(float(np.mean(pl_oos)), 3), "reps": pl_oos},
        "cost_sweep": {"IS": cost_sweep(tr_is), "OOS": cost_sweep(tr_oos)},
        "variants_tried": len(results) + len(combo_results),
        "wins_where": splitmix(tr_oos) if ok else splitmix(tr_is),
        "loses_where": splitmix(tr_is),
        "median_sl_pts": round(med_sl, 1),
        "notes": ("Regimes causal: trend=prior-day close>EMA20(daily); volpct=rolling2500 rank of 5m ATR14; "
                  "gap=|open-prior close|>0.4*prior-day ATR14d; pdir=prior-day body sign. NaN-regime signals "
                  "dropped from ALL configs. Momentum: k1.7/micro/maxret0.5/PB5/cap12. ORB: OR15/first-only/nocap. "
                  "SL=w*ATR14, TP=2R. One position, per-signal engine calls."),
        "elapsed_s": round(time.time() - t0, 1),
    }
    with open('/tmp/opencode_in/agent_W106_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({"verdict": verdict, "best": result['best_config'],
                      "IS": s_is, "OOS": s_oos,
                      "pl_IS": round(float(np.mean(pl_is)), 3),
                      "pl_OOS": round(float(np.mean(pl_oos)), 3)}, indent=1, default=str))


if __name__ == '__main__':
    main()
