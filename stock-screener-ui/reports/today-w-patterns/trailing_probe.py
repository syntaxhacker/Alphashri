#!/usr/bin/env python3
"""Causal trailing-profit probe vs fixed 0.5R/1.5R exits (no threshold fitting)."""
from __future__ import annotations
import sys
from collections import defaultdict
from pathlib import Path
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(HERE))
import generate as gen
import live_nifty_sensex as live
from chart_patterns.detectors.structure import enumerate_structural_patterns

IST = live.IST

def trail_sim(d, r, k_atr: float | None):
    """50% banked at 0.5R; runner trailed by k_atr*ATR after 0.5R (initial stop entry-0.5R)."""
    bo = r.breakout
    if bo + 1 >= len(d):
        return None
    day = pd.Timestamp(r.t_breakout).tz_convert(IST).date()
    if pd.Timestamp(d.index[bo + 1]).date() != day:
        return None
    dirn = 1 if r.kind == 'W' else -1
    entry = float(d['open'].iloc[bo + 1])
    depth = r.depth
    a = float(r.depth_atr)
    atr = depth / a if a else 1.0
    stop = entry - dirn * 0.5 * depth
    partial = entry + dirn * 0.5 * depth
    fixed_runner = entry + dirn * 1.5 * depth
    half = 0.5 * depth
    armed = False
    peak = entry
    for j in range(bo + 1, len(d)):
        ts = pd.Timestamp(d.index[j])
        if ts.date() != day or ts.time() >= pd.Timestamp('15:25').time():
            return {'pts': half + dirn * (float(d['close'].iloc[j]) - entry), 'exit': 'EOD'}
        hi, lo = float(d['high'].iloc[j]), float(d['low'].iloc[j])
        stop_hit = (lo <= stop) if dirn == 1 else (hi >= stop)
        partial_hit = (hi >= partial) if dirn == 1 else (lo <= partial)
        if stop_hit:
            return {'pts': dirn * (stop - entry), 'exit': 'STOP'}
        if partial_hit and not armed:
            armed = True
            banked = half
            peak = partial if k_atr is None else (fixed_runner if (hi >= fixed_runner if dirn == 1 else lo <= fixed_runner) else partial)
            if k_atr is None:
                return {'pts': half + half, 'exit': 'FIXED1.5R'}
        if armed:
            peak = max(peak, hi) if dirn == 1 else min(peak, lo)
            if k_atr is not None:
                stop = max(stop, peak - k_atr * atr) if dirn == 1 else min(stop, peak + k_atr * atr)
            if (hi >= fixed_runner) if dirn == 1 else (lo <= fixed_runner):
                return {'pts': half + (1.0 * depth), 'exit': 'TRAIL/TARGET'}
    return {'pts': half + dirn * (float(d['close'].iloc[-1]) - entry), 'exit': 'EOD'}

def main():
    rows = []
    frames = {}
    for sym in ('NIFTY', 'SENSEX'):
        d, src = live.fetch_1m(sym)
        frames[sym] = d
        for tf, rule in live.TF_RULES.items():
            f = gen.resample_frame(d, rule) if rule else d
            for r in enumerate_structural_patterns(f, timeframe=tf):
                if r.grade not in ('PLATINUM', 'GOLD', 'STANDARD'):
                    continue
                day = str(pd.Timestamp(r.t_breakout).tz_convert(IST).date())
                rec = {'date': day, 'symbol': sym, 'tf': tf, 'kind': r.kind,
                       'grade': 'APEX' if getattr(r, 'apex_confluence', False) else ('EDGE' if r.edge_confluence else r.grade),
                       'bo': vg_time(r.t_breakout)}
                for name, k in (('fixed', None), ('trail0.5', 0.5), ('trail1.0', 1.0), ('trail1.5', 1.5)):
                    out = trail_sim(f, r, k)
                    if out:
                        rec[name] = out['pts']
                rows.append(rec)
    from collections import Counter
    print(f'trades simulated: {len(rows)}')
    for name in ('fixed', 'trail0.5', 'trail1.0', 'trail1.5'):
        vals = [r[name] for r in rows if name in r]
        wins = [v for v in vals if v > 0]; losses = [v for v in vals if v <= 0]
        pf = sum(wins) / abs(sum(losses)) if losses and sum(losses) else float('inf')
        print(f'  {name:10s}: n={len(vals):4d} win={100*len(wins)/len(vals):5.1f}% pts={sum(vals):+9.1f} '
              f'grossW={sum(wins):+9.1f} grossL={sum(losses):+9.1f} PF={pf:.2f}')
    by_day = defaultdict(lambda: defaultdict(list))
    for r in rows:
        for name in ('fixed', 'trail0.5', 'trail1.0', 'trail1.5'):
            if name in r:
                by_day[r['date']][name].append(r[name])
    print('\nper-day pts:')
    for day in sorted(by_day):
        print(' ', day, {k: round(sum(v), 1) for k, v in by_day[day].items()})
    print('\ntoday (2026-12-30) signals:')
    for r in sorted([x for x in rows if x['date'] == '2026-12-30'], key=lambda x: x['bo']):
        print(f"  {r['bo']} {r['symbol']} {r['tf']} {r['kind']} {r['grade']:8s} "
              + ' '.join(f'{k}={r[k]:+.1f}' for k in ('fixed','trail0.5','trail1.0','trail1.5') if k in r))
    import json
    (HERE / 'trailing-probe.json').write_text(json.dumps(rows, indent=2, default=str))

def vg_time(ts):
    return pd.Timestamp(ts).tz_convert(IST).strftime('%H:%M')

if __name__ == '__main__':
    main()
