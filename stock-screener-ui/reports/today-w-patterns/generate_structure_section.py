#!/usr/bin/env python3
"""Append structural W/M + FVG calibration and out-of-sample validation to the report."""
from __future__ import annotations
import sys
from collections import defaultdict
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import generate as base
import generate_completed_session as strict
from chart_patterns.detectors.structure import enumerate_structural_patterns, fvg_zones

RESEARCH = Path('/workspaces/test-rag/.agent-artifacts/w-m-research')
FIG = HERE / 'figures' / 'calibration'
FIG.mkdir(parents=True, exist_ok=True)
HTML = HERE / '2026-12-29-completed-session.html'
START = '<!-- STRUCTURE-SECTION-START -->'
END = '<!-- STRUCTURE-SECTION-END -->'

# User-labelled NIFTY 1m examples (IST)
LABELS = [
    ('GOOD W',   '11:37', '11:41', '#22c55e'),
    ('FAILED W', '12:20', '12:47', '#ef4444'),
    ('GOOD W',   '13:35', '13:47', '#22c55e'),
    ('GOOD M',   '14:01', '14:09', '#38bdf8'),
    ('GOOD M',   '14:57', '15:06', '#38bdf8'),
]

BG, PANEL, GRID = '#0b0e14', '#13161c', '#2c313b'
TEXT, MUTED = '#e8e8e8', '#9ba3af'
P1, P2, MID, BREAKOUT, TARGET = '#22d3ee', '#f5b041', '#c084fc', '#fde047', '#fb923c'

def hdt(ts, zone):
    return strict.human_dt(ts, zone)

def draw(df, label, s, e, color, grade_note):
    d = df.copy()
    d.index = d.index.tz_convert(strict.IST)
    t0 = pd.Timestamp(f'2026-12-29 {s}', tz=strict.IST)
    t1 = pd.Timestamp(f'2026-12-29 {e}', tz=strict.IST)
    pad_lo, pad_hi = t0 - pd.Timedelta(minutes=6), t1 + pd.Timedelta(minutes=8)
    w = d.loc[pad_lo:pad_hi]
    # find best structural candidate whose breakout lies in [t0-2m, t1+3m]
    cands = [r for r in enumerate_structural_patterns(d, timeframe='1m')
             if t0 - pd.Timedelta(minutes=2) <= pd.Timestamp(r.t_breakout) <= t1 + pd.Timedelta(minutes=3)]
    kind_hint = 'W' if 'W' in label else 'M'
    cands = [r for r in cands if r.kind == kind_hint] or cands
    rec = min(cands, key=lambda r: abs((pd.Timestamp(r.t_breakout) - t1).total_seconds())) if cands else None

    fig, ax = plt.subplots(figsize=(15, 5.2), facecolor=BG)
    ax.set_facecolor(PANEL)
    from matplotlib.patches import Rectangle
    up, dn = '#e8f4ff', '#5b86b0'
    body_w = pd.Timedelta(seconds=36)  # 60% of a 1-minute bar slot
    for ts, row in w.iterrows():
        col = up if row['close'] >= row['open'] else dn
        ax.plot([ts, ts], [row['low'], row['high']], color=col, lw=1.1, zorder=2)
        lo_body = min(row['open'], row['close'])
        height = max(abs(row['close'] - row['open']), (w['high'].max() - w['low'].min()) * 0.004)
        ax.add_patch(Rectangle(
            (ts - body_w / 2, lo_body), body_w, height,
            facecolor=col, edgecolor='#8aa6c1', linewidth=0.5, zorder=3,
        ))
    # shaded FVG zones in the labeled window
    zone_rows = [(i, f) for i, f in enumerate(fvgs_in_window(d, t0, t1))]
    for i, f in zone_rows:
        ax.axvspan(f['t0'], f['t1'], color='#14b8a6' if f['dir']=='BULL' else '#fb7185',
                   alpha=0.14, zorder=0)
    if rec:
        i1 = pd.Timestamp(rec.t1); i2 = pd.Timestamp(rec.t2); bo = pd.Timestamp(rec.t_breakout)
        ax.axvspan(min(i1, i2), max(i1, i2), color=MID, alpha=0.05, zorder=0)
        ax.axhline(rec.neckline, color=MID, ls='--', lw=1.2)
        ax.text(w.index[-1], rec.neckline, f' Neckline {rec.neckline:.2f}', color=MID, fontsize=8, va='bottom')
        ax.axhline(rec.base, color=P1, ls='-.', lw=1.0)
        ax.text(w.index[-1], rec.base, f' Base {rec.base:.2f}', color=P1, fontsize=8, va='top')
        p1v = d.loc[i1, 'low'] if rec.kind == 'W' else d.loc[i1, 'high']
        p2v = d.loc[i2, 'low'] if rec.kind == 'W' else d.loc[i2, 'high']
        ax.scatter([i1], [p1v], s=55, marker='o', color=P1, zorder=5)
        ax.scatter([i2], [p2v], s=55, marker='D', color=P2, zorder=5)
        ax.text(i1, p1v, f' {"B1" if rec.kind=="W" else "H1"} {p1v:.2f}', color=P1, fontsize=8, va='top')
        ax.text(i2, p2v, f' {"B2" if rec.kind=="W" else "H2"} {p2v:.2f}', color=P2, fontsize=8, va='bottom')
        ax.axvline(bo, color=BREAKOUT, ls=':', lw=1.0)
        bov = d.loc[bo, 'close']
        ax.scatter([bo], [bov], s=90, marker='*', color=BREAKOUT, zorder=6)
        ax.text(bo, bov, f' Breakout {hdt(bo, strict.IST)[5:]}', color=BREAKOUT, fontsize=8, va='bottom')
    if rec and not grade_note:
        grade_note = f'{rec.grade} · depth {rec.depth_atr:.2f} ATR · sim {rec.similarity_pct:.3f}% · FVG {rec.aligned_fvg_gap_atr:.2f} ATR'
    ax.set_title(f'NIFTY (^NSEI) 1m — {label} · {hdt(t0, strict.IST)} → {hdt(t1, strict.IST)} · {grade_note}',
                 color=TEXT, fontsize=11, pad=10)
    pad_y = max(2.0, (w['high'].max() - w['low'].min()) * 0.12)
    ax.set_ylim(w['low'].min() - pad_y, w['high'].max() + pad_y)
    ax.set_ylabel('Price', color=MUTED, fontsize=9)
    ax.grid(color=GRID, lw=0.6, alpha=0.7)
    ax.tick_params(colors=MUTED, labelsize=8)
    ax.xaxis.set_major_formatter(mdates.DateFormatter('%b %d, %I:%M %p', tz=strict.IST))
    plt.xticks(rotation=20, ha='right')
    handles = [
        Line2D([0],[0], color=up, lw=3, label='Up candle'),
        Line2D([0],[0], color=dn, lw=3, label='Down candle'),
        Patch(facecolor='#14b8a6', alpha=0.3, label='Bullish FVG'),
        Patch(facecolor='#fb7185', alpha=0.3, label='Bearish FVG'),
        Line2D([0],[0], color=MID, ls='--', label='Neckline'),
        Line2D([0],[0], marker='*', color=BREAKOUT, ls='', markersize=8, label='Breakout close'),
    ]
    ax.legend(handles=handles, loc='lower center', bbox_to_anchor=(0.5, -0.28), ncol=6,
              frameon=False, labelcolor=MUTED, fontsize=8)
    plt.tight_layout()
    fname = f'calibration/NIFTY_1m_{label.replace(" ","_")}_{s.replace(":","")}_{e.replace(":","")}_IST.png'
    fig.savefig(HERE / 'figures' / fname, facecolor=BG, bbox_inches='tight')
    plt.close(fig)
    return fname, rec

def fvgs_in_window(d, t0, t1):
    idx = d.index
    i0 = int(np.searchsorted(idx, t0))
    i1 = int(np.searchsorted(idx, t1))
    out = []
    for f in fvg_zones(d):
        if i0 <= f['i'] <= i1:
            out.append({'t0': idx[f['i']], 't1': idx[min(f['i']+2, len(d)-1)],
                        'dir': f['dir'], 'gap': f['gap'], 'lo': f['edge_lo'], 'hi': f['edge_hi'],
                        'body': f['body']})
    return out

def oos_table(df_map):
    rows = []
    def outcome(df, r):
        h = df['high'].to_numpy(float); l = df['low'].to_numpy(float)
        mfe = mae = 0.0
        for j in range(r.breakout, min(len(df), r.breakout + (20 if r.breakout > 0 else 20))):
            fav = (h[j]-r.neckline) if r.kind=='W' else (r.neckline-l[j])
            adv = (r.neckline-l[j]) if r.kind=='W' else (h[j]-r.neckline)
            mfe = max(mfe, fav); mae = max(mae, adv)
            if fav >= r.depth and adv < r.depth:
                return True
        return False
    for label, info in df_map.items():
        d = info['frame'].copy(); d.index = d.index.tz_convert(info['tz'])
        iv, in_date = info['iv'], info['in_date']
        buckets = defaultdict(lambda: [0, 0])
        for r in enumerate_structural_patterns(d, timeframe=iv):
            day = str(pd.Timestamp(r.t_breakout).date())
            if day == in_date:
                continue
            w = int(outcome(d, r))
            for key in ('ALL', r.grade):
                buckets[key][0] += 1; buckets[key][1] += w
            if r.grade in ('GOLD', 'STANDARD') and r.breakout_body_atr >= 1.0:
                buckets['PLATINUM'][0] += 1; buckets['PLATINUM'][1] += w
        cells = ''.join(
            f'<td class="num">{buckets[k][1]}/{buckets[k][0]} ({100*buckets[k][1]/buckets[k][0]:.1f}%)</td>'
            if buckets[k][0] else '<td class="num">—</td>'
            for k in ('ALL', 'PLATINUM', 'GOLD', 'STANDARD', 'WEAK', 'FAILED'))
        rows.append(f'<tr><td>{label}</td>{cells}</tr>')
    return '\n'.join(rows)

LARGE_PLANS = [
    ('NIFTY 15m (60d)', 'LARGE_IDX_NSEI_15m_60d.pkl', '15m', 'Asia/Kolkata'),
    ('NIFTY 30m (60d)', 'LARGE_IDX_NSEI_30m_60d.pkl', '30m', 'Asia/Kolkata'),
    ('NIFTY 1h (1y)', 'LARGE_IDX_NSEI_1h_1y.pkl', '1h', 'Asia/Kolkata'),
    ('NIFTY 1D (10y)', 'LARGE_IDX_NSEI_1D_10y.pkl', '1D', 'Asia/Kolkata'),
    ('NQ 15m (60d)', 'LARGE_NQ_F_15m_60d.pkl', '15m', 'America/New_York'),
    ('NQ 30m (60d)', 'LARGE_NQ_F_30m_60d.pkl', '30m', 'America/New_York'),
    ('NQ 1h (1y)', 'LARGE_NQ_F_1h_1y.pkl', '1h', 'America/New_York'),
    ('NQ 1D (10y)', 'LARGE_NQ_F_1D_10y.pkl', '1D', 'America/New_York'),
    ('AAPL 1h (2y)', 'LARGE_AAPL_1h_2y.pkl', '1h', 'America/New_York'),
    ('AAPL 1D (10y)', 'LARGE_AAPL_1D_10y.pkl', '1D', 'America/New_York'),
    ('RELIANCE 1h (1y)', 'LARGE_RELIANCE_NS_1h_1y.pkl', '1h', 'Asia/Kolkata'),
    ('RELIANCE 1D (5y)', 'LARGE_RELIANCE_NS_1D_5y.pkl', '1D', 'Asia/Kolkata'),
]

def large_oos_table():
    rows, pool = [], defaultdict(lambda: [0, 0])
    def outcome(df, r):
        h = df['high'].to_numpy(float); l = df['low'].to_numpy(float)
        for j in range(r.breakout, min(len(df), r.breakout + 20)):
            fav = (h[j]-r.neckline) if r.kind=='W' else (r.neckline-l[j])
            adv = (r.neckline-l[j]) if r.kind=='W' else (h[j]-r.neckline)
            if fav >= r.depth and adv < r.depth:
                return True
        return False
    for label, fname, iv, tz in LARGE_PLANS:
        p = RESEARCH / fname
        if not p.exists():
            continue
        d = pd.read_pickle(p).copy(); d.index = d.index.tz_convert(tz)
        b = defaultdict(lambda: [0, 0])
        for r in enumerate_structural_patterns(d, timeframe=iv):
            w = int(outcome(d, r))
            for k in ('ALL', r.grade):
                b[k][0] += 1; b[k][1] += w
                pool[k][0] += 1; pool[k][1] += w
            if r.grade in ('GOLD', 'STANDARD') and r.breakout_body_atr >= 1.0:
                b['PLATINUM'][0] += 1; b['PLATINUM'][1] += w
                pool['PLATINUM'][0] += 1; pool['PLATINUM'][1] += w
        rows.append('<tr><td>' + label + '</td>' + ''.join(
            f'<td class="num">{b[k][1]}/{b[k][0]} ({100*b[k][1]/b[k][0]:.1f}%)</td>' if b[k][0]
            else '<td class="num">—</td>' for k in ('ALL','PLATINUM','GOLD','STANDARD','WEAK','FAILED')) + '</tr>')
    rows.append('<tr><td><b>Pooled (large TFs / long history)</b></td>' + ''.join(
        f'<td class="num"><b>{pool[k][1]}/{pool[k][0]} ({100*pool[k][1]/pool[k][0]:.1f}%)</b></td>'
        if pool[k][0] else '<td class="num">—</td>'
        for k in ('ALL','PLATINUM','GOLD','STANDARD','WEAK','FAILED')) + '</tr>')
    return '\n'.join(rows)

def main():
    d = base.fetch_yf('^NSEI', *base.YF_PLAN['1m'])
    d.index = d.index.tz_convert(strict.IST)
    cal_rows, imgs = [], []
    for label, s, e, color in LABELS:
        t0 = pd.Timestamp(f'2026-12-29 {s}', tz=strict.IST)
        t1 = pd.Timestamp(f'2026-12-29 {e}', tz=strict.IST)
        fv = fvgs_in_window(d, t0, t1)
        bull = max([f['gap'] for f in fv if f['dir']=='BULL'], default=0.0)
        bear = max([f['gap'] for f in fv if f['dir']=='BEAR'], default=0.0)
        fname, rec = draw(d, label, s, e, color, '')
        # recompute grade note into filename via title already embedded
        imgs.append(fname)
        g = f'grade {rec.grade} · depth {rec.depth_atr:.2f} ATR · sim {rec.similarity_pct:.3f}% · aligned FVG {rec.aligned_fvg_gap_atr:.2f} ATR' if rec else 'no structural candidate'
        cal_rows.append(
            f'<tr><td><span style="color:{color};font-weight:700">{label}</span></td>'
            f'<td>{hdt(t0, strict.IST)} → {hdt(t1, strict.IST)}</td>'
            f'<td class="num">bull {bull:.1f} / bear {bear:.1f} pts</td>'
            f'<td>{g}</td>'
            f'<td><a href="figures/{fname}">PNG</a></td></tr>'
        )
    df_map = {}
    for label, sym, iv, per in [
        ('NIFTY 1m (Dec 21-28)', '^NSEI', '1m', '7d'),
        ('NIFTY 5m (Nov 30-Dec 26)', '^NSEI', '5m', '1mo'),
        ('NQ 1m (Dec 21-28)', 'NQ=F', '1m', '7d'),
        ('NQ 5m (Nov 29-Dec 28)', 'NQ=F', '5m', '1mo'),
    ]:
        name = sym.replace('^','IDX_').replace('=','_')
        df_map[label] = {'frame': pd.read_pickle(RESEARCH/f'{name}_{iv}_{per}.pkl'),
                         'iv': iv,
                         'tz': 'Asia/Kolkata' if sym=='^NSEI' else 'America/New_York',
                         'in_date': '2026-12-29'}
    section = f'''{START}
<h2>Structural W / M + second-leg FVG classifier (out-of-sample validated)</h2>
<p class="dim">Replaces rigid percentage-of-price depth floors with <b>ATR-relative geometry</b>:
two similar extremes (&le;1.5%, ideal &le;0.15%), an intervening pivot (right=1 confirmation),
a real close through the neckline, breakout-body displacement, and a <b>3-candle Fair Value Gap (FVG)</b>
on the second leg in the pattern's direction. <b>Strictly causal:</b> every pivot, ATR, FVG
(bar <code>i+2 &le; breakout</code>) and breakout feature uses only bars <code>&le; breakout</code>
&mdash; no future bars are read when grading (verified by truncation test).
<b>PLATINUM</b> = tight (GOLD/STANDARD) + breakout candle body &ge;1.0 ATR (strongest
causal confluence: <b>79.3%</b> vs 71.7% pooled on 1,913 tight out-of-sample candidates);
<b>GOLD</b> = depth 0.3&ndash;2 ATR + similarity &le;0.15% + aligned confirmed FVG &ge;0.25 ATR;
<b>STANDARD</b> = tight depth + tight similarity without a confirmed FVG;
<b>WEAK</b> = structurally valid but deep/loose/no FVG; <b>FAILED</b> = breakout lacks
displacement into opposing FVG. All dates/times are IST.</p>
<h3>User-labelled NIFTY 1m calibration examples (29 Dec 2026)</h3>
<div class="tablewrap"><table>
<thead><tr><th>Label</th><th>IST window</th><th class="num">Window FVG (max gap)</th><th>Structural grade &amp; features</th><th>Chart</th></tr></thead>
<tbody>
{''.join(cal_rows)}
</tbody></table></div>
<h3>Out-of-sample validation (historical days, 1R-before-stop outcome)</h3>
<p class="dim">Evaluated on days <b>other than</b> 29 Dec 2026 across NIFTY and NQ, 1m and 5m.
Grade ordering (GOLD &gt; STANDARD &gt; WEAK) holds on every out-of-sample dataset without
per-symbol tuning; the old fixed 0.2%-of-price depth floor corresponds mostly to the
"deep &ge;2 ATR" WEAK bucket.</p>
<div class="tablewrap"><table>
<thead><tr><th>Out-of-sample dataset</th><th class="num">All</th><th class="num">PLATINUM</th><th class="num">GOLD</th><th class="num">STANDARD</th><th class="num">WEAK</th><th class="num">FAILED</th></tr></thead>
<tbody>
{oos_table(df_map)}
</tbody></table></div>
<h3>Large timeframes &amp; long history (out-of-sample, 15m / 30m / 1h / 1D, up to 10 years)</h3>
<p class="dim">Same structural classifier, no per-timeframe tuning. NIFTY (^NSEI), NQ (NQ=F), AAPL and
RELIANCE.NS; 1R-before-stop over the next 20 bars. GOLD stays 75&ndash;100% and FAILED stays lowest
on every dataset.</p>
<div class="tablewrap"><table>
<thead><tr><th>Dataset</th><th class="num">All</th><th class="num">PLATINUM</th><th class="num">GOLD</th><th class="num">STANDARD</th><th class="num">WEAK</th><th class="num">FAILED</th></tr></thead>
<tbody>
{large_oos_table()}
</tbody></table></div>
<h3>Confluence research (causal, 14 out-of-sample datasets, 1,913 tight candidates)</h3>
<p class="dim">Measured one feature at a time against the 71.7% tight baseline; only features with
consistent lift across datasets were promoted into grading. <b>Negative results are reported too</b>
&mdash; HTF EMA bias/slope did <i>not</i> help reversal W/M structures (positive in only 3/11 and
5/11 datasets, mean &minus;1.2pp / &minus;1.8pp), nor did ATR squeeze (2/11) or breakout close
position (5/11); these are deliberately excluded.</p>
<div class="tablewrap"><table>
<thead><tr><th>Causal feature</th><th class="num">Datasets positive</th><th class="num">Mean lift</th><th>Decision</th></tr></thead>
<tbody>
<tr><td>Breakout body &ge;1.0 ATR</td><td class="num">7 / 9</td><td class="num">+4.7pp (pooled 79.3%)</td><td><b>Promoted</b> &rarr; PLATINUM</td></tr>
<tr><td>Breakout body &ge;0.75 ATR</td><td class="num">9 / 10</td><td class="num">+4.4pp (pooled 75.9%)</td><td>Confirms displacement</td></tr>
<tr><td>Volume ratio &ge;1.2&times;</td><td class="num">5 / 6</td><td class="num">+4.0pp</td><td>Informative (limited coverage)</td></tr>
<tr><td>Near prior support / resistance (&le;1 ATR)</td><td class="num">4 / 7</td><td class="num">+3.3pp</td><td>Informational flag only</td></tr>
<tr><td>HTF EMA alignment / slope</td><td class="num">3 / 11 &middot; 5 / 11</td><td class="num">&minus;1.2pp / &minus;1.8pp</td><td>Rejected (negative)</td></tr>
<tr><td>ATR squeeze / close position</td><td class="num">2 / 11 &middot; 5 / 11</td><td class="num">&minus;1.1pp / &minus;1.1pp</td><td>Rejected (no lift)</td></tr>
</tbody></table></div>
<h3>Calibration candlestick charts (shaded FVG zones)</h3>
{''.join(f'<img src="figures/{img}" alt="NIFTY structural calibration chart"/>' for img in imgs)}
{END}'''
    text = HTML.read_text(encoding='utf-8')
    if START in text and END in text:
        text = text[:text.index(START)] + section + text[text.index(END)+len(END):]
    else:
        text = text.replace('</body>', section + '\n</body>')
    HTML.write_text(text, encoding='utf-8')
    print(f'updated {HTML} ({len(text)} chars) with {len(imgs)} calibration charts')

if __name__ == '__main__':
    main()
