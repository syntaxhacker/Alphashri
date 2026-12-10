"""W5-01: TRUE HOLDOUT (2024H2) verification of both co-leads. ONE-SHOT.

Runs EXACTLY two locked configs on /tmp/opencode_in/nifty_5m_HOLDOUT.pkl (2024-07->2024-12),
a block never used in this campaign. NO tuning, NO selection, NO parameter search on the
holdout. Fixed-risk denominators are the PRE-LOCKED pooled IS+OOS medians from W4-01
(drive 50.5 pts, momo 30.6 pts) -- NOT recomputed on the holdout.

(a) drive15_long_hold -- exact code from agent_W401_pointaudit (gen_drive_long/run_hold):
    first 15m bar, body>=1.2*ATR14, outer third, close beyond prior-3-bar range,
    LONG-ONLY, market entry at drive-bar close, stop=entry-1.5*ATR14, HOLD-TO-CLOSE.
(b) momo_w1_volhigh_gaponly_TP2R -- exact code from agent_W106_filters:
    momentum(k=1.7,micro,maxret=0.5,PB=5,cap12), w=1.0, vol_high + gap_only, TP 2R.

Matched-frequency placebos: same n, same side mix, same stop/hold rules, fixed locked sl.
"""
import sys
import json
import time
import numpy as np
import pandas as pd

sys.path.insert(0, '/tmp/opencode_in')
import honest_engine as E
import agent_W106_filters as W106
import agent_W401_pointaudit as W401

PY = '/home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python'
HOLDOUT_RANGE = None  # filled in main

# Pre-locked fixed-risk denominators (W4-01 pooled IS+OOS medians). DO NOT recompute.
FIX_DRIVE = 50.5
FIX_MOMO = 30.6


def load_holdout():
    df = pd.read_pickle(E.HOLDOUT_PATH)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep_first := 'first')]
    return df[['open', 'high', 'low', 'close']].astype(float)


def placebo_matched(df, n, side_mix, sl, tp, seed):
    """Matched-frequency random entries on the same frame, same stop/hold rules."""
    rng = np.random.default_rng(seed)
    idx = df.index
    nets = []
    for _ in range(20):
        picks = rng.choice(len(df) - 5, size=min(n, len(df) - 5), replace=False)
        sigs = [(idx[k], 1 if rng.random() < side_mix else -1) for k in sorted(picks)]
        tdf, _ = E.simulate(df, sigs, sl, tp)
        nets.append(float(tdf['net_pts'].sum()) if len(tdf) else 0.0)
    return nets


def main():
    t0 = time.time()
    df5 = load_holdout()
    lo, hi = df5.index.min(), df5.index.max()
    holdout_range = f"{lo.date()} -> {hi.date()} ({len(df5)} bars)"
    print(f"HOLDOUT {holdout_range}", flush=True)

    cands = []

    # ---- (a) drive15_long_hold (exact W401 code, 15m frame) ----
    df15 = E.resample(df5, '15m')
    atr = W401.atr_loop(df15)
    sig_a = W401.gen_drive_long(df15, atr)
    tr_a = W401.run_hold(df15, sig_a)
    a = W401.agg_points(tr_a, FIX_DRIVE)
    side_a = 1.0  # long-only
    pl_a = placebo_matched(df15, a['n'], side_a, FIX_DRIVE, None, seed=501)
    print(f"(a) drive holdout: n={a['n']} net={a['net_pts']} t={a['t_pts']} "
          f"placebo_mean={np.mean(pl_a):.1f}", flush=True)

    # ---- (b) momo w1 vol_high+gap_only TP2R (exact W106 code, 5m frame) ----
    r5 = W106.add_regimes(df5)
    g = [s for s in W106.gen_momentum(r5, 1.0)
         if all(np.isfinite(s[k]) for k in ('trend', 'volpct', 'gap', 'pdir'))]
    sig_b = W106.apply_filter(W106.apply_filter(g, 'vol_high'), 'gap_only')
    tr_b = W106.run_config(r5, sig_b, 12)
    b = W401.agg_points(tr_b, FIX_MOMO)
    side_b = sum(1 for t in tr_b if t['side'] > 0) / max(1, len(tr_b))
    pl_b = placebo_matched(df5, b['n'], side_b, FIX_MOMO, 2 * FIX_MOMO, seed=502)
    print(f"(b) momo holdout: n={b['n']} net={b['net_pts']} t={b['t_pts']} "
          f"side_mix={side_b:.2f} placebo_mean={np.mean(pl_b):.1f}", flush=True)

    for cid, s, tr, pl in (('drive15_long_hold', a, tr_a, pl_a),
                           ('momo_w1_volhigh_gaponly_TP2R', b, tr_b, pl_b)):
        net = s['net_pts']
        n = s['n']
        if n < 8:
            v = 'inconclusive'
        elif net <= 0:
            v = 'not verified'
        elif abs(s['t_pts']) < 0.5:
            v = 'inconclusive'  # sign positive but indistinguishable from noise at this n
        else:
            v = 'verified'
        cands.append({
            'id': cid,
            'n': n,
            'win_pct': s['win%'],
            'PF_net': s['PF_net'],
            'gross_pts': s['gross_pts'],
            'cost_pts': s['cost_pts'],
            'net_pts': net,
            't_pts': s['t_pts'],
            'avgR_fixed': s['avgR_fixed'],
            't_fixed': s['t_fixed'],
            'fixed_sl_pts': s['fixed_sl_pts'],
            'exit_mix': s['exit_mix'],
            'gap_stop_pct': s['gap_stop%'],
            'placebo_net_pts': {'mean': round(float(np.mean(pl)), 1),
                                'reps': [round(float(x), 1) for x in pl]},
            'verdict': v,
        })

    overall = ('verified' if all(c['verdict'] == 'verified' for c in cands)
               else 'not verified' if any(c['verdict'] == 'not verified' for c in cands)
               else 'inconclusive')
    result = {
        'concept': 'W5-01 TRUE HOLDOUT (2024H2, never before used) verification of both '
                   'co-leads, run exactly once each with locked code and locked fixed-risk '
                   'denominators (drive 50.5, momo 30.6).',
        'verdict': overall,
        'holdout_range': holdout_range,
        'candidates': cands,
        'power_note': ('Holdout is ~6 months (~9.4k bars); expected n ~12-20 per config. '
                       'At n=15, SE of mean trade ~= sd/sqrt(15); a t_pts of 1.0 needs mean/sd '
                       '~0.26, so only large effects clear noise. A lone thin candidate from a '
                       '~1,200-config search has a high false-positive prior; this holdout is '
                       'the only independent check and its power is low by construction.'),
        'variants_tried': 0,
        'notes': ('MARKET entries via honest_engine, one position, per-signal engine calls. '
                  'No tuning/selection on holdout. Placebos are matched-frequency random '
                  'entries on the same frame with the same stop/hold rules and locked sl.'),
        'elapsed_s': round(time.time() - t0, 1),
    }
    with open('/tmp/opencode_in/agent_W501_result.json', 'w') as f:
        json.dump(result, f, indent=1, default=str)
    print(json.dumps({'verdict': overall,
                      'cands': [(c['id'], c['n'], c['net_pts'], c['t_pts'],
                                 c['placebo_net_pts']['mean'], c['verdict']) for c in cands]},
                     indent=1, default=str))


if __name__ == '__main__':
    main()
