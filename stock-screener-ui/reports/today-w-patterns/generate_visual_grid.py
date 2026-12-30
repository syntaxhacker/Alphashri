#!/usr/bin/env python3
"""Visual-first confluence grid: paired 1m charts, minimal text, explicit zones."""
from __future__ import annotations
import html
import sys
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import matplotlib.dates as mdates
from matplotlib.ticker import FuncFormatter, MaxNLocator
import numpy as np
import pandas as pd
from matplotlib.patches import Rectangle

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import generate_completed_session as strict
from chart_patterns.detectors.structure import enumerate_structural_patterns, fvg_zones

RESEARCH = Path('/workspaces/test-rag/.agent-artifacts/w-m-research')
FIG = HERE / 'figures' / 'grid'
FIG.mkdir(parents=True, exist_ok=True)
HTML = HERE / '2026-12-29-completed-session.html'
START = '<!-- STRUCTURE-SECTION-START -->'
END = '<!-- STRUCTURE-SECTION-END -->'
IST = strict.IST

BG, PANEL, GRID = '#0b0e14', '#13161c', '#2c313b'
TEXT, MUTED = '#e8e8e8', '#9ba3af'
UP, DN = '#e8f4ff', '#5b86b0'
P1, P2, MID, BO, PAT_LINE = '#22d3ee', '#f5b041', '#c084fc', '#fde047', '#a3e635'
BULL_FVG, BEAR_FVG = '#14b8a6', '#fb7185'
GRADE_COLOR = {'PLATINUM': '#fde047', 'GOLD': '#c084fc', 'STANDARD': '#38bdf8',
               'WEAK': '#fb923c', 'FAILED': '#fb7185'}
DAY = '29 Dec 2026'


def hdt(ts):
    return strict.human_dt(ts, IST)


def load_frames():
    plans = {
        'NIFTY': ('IDX_NSEI_1m_7d.pkl', 'V2_IDX_NSEI_1m_7d.pkl'),
        'NQ': ('V2_NQ_F_1m_7d.pkl', 'NQ_F_1m_7d.pkl'),
        'MES': ('V2_MES_F_1m_7d.pkl',),
        'MGC': ('V2_MGC_F_1m_7d.pkl',),
        'OIL': ('V2_CL_F_1m_7d.pkl',),
    }
    frames, recs = {}, {}
    for sym, names in plans.items():
        src = next((RESEARCH / n for n in names if (RESEARCH / n).exists()), None)
        if src is None:
            continue
        raw = pd.read_pickle(src)
        recs[sym] = [r for r in enumerate_structural_patterns(raw, timeframe='1m')
                     if hdt(r.t_breakout).startswith(DAY)]
        d = raw.copy()
        d.index = d.index.tz_convert(IST)
        frames[sym] = d
    return frames, recs


def pick(recs, sym, grade, kind, time_str, near=None, edge=None):
    if sym not in recs:
        return None
    for r in recs[sym]:
        if r.grade != grade or r.kind != kind:
            continue
        stamp = pd.Timestamp(r.t_breakout).tz_convert(IST).strftime('%-I:%M %p')
        if stamp != time_str:
            continue
        if near is not None and r.near_support_resistance != near:
            continue
        if edge is not None and r.edge_confluence != edge:
            continue
        return r
    return None


def draw(rec, d, fname, tag, color, edge_metrics=False):
    """Bar-index x-axis (equal candle width; overnight gaps never crush the chart)
    with an explicit W/M zigzag pattern line.
    """
    # Adaptive window + adaptive figure size so every trade fills its frame
    i0 = max(0, min(rec.i1, rec.ip, rec.i2) - 3)
    i1 = min(len(d) - 1, rec.breakout + 4)
    if i1 - i0 < 14:
        i1 = min(len(d) - 1, i0 + 14)
    n = i1 - i0 + 1
    # Match the well-liked gallery chart proportions (14.5 x 6.5, dpi=110)
    # while adapting width/height to this trade's bar count.
    fig_w = float(np.clip(8.5 + 0.32 * n, 11.5, 15.5))
    fig_h = float(np.clip(4.2 + 0.10 * n, 5.2, 6.8))
    w = d.iloc[i0:i1 + 1]
    xs = np.arange(len(w))  # relative bar indices 0..N (matches FVG + pattern line)
    span = max(float(w['high'].max() - w['low'].min()), 1.0)
    bo = pd.Timestamp(rec.t_breakout).tz_convert(IST)
    h = w['high'].to_numpy(float); l = w['low'].to_numpy(float)
    o = w['open'].to_numpy(float); c = w['close'].to_numpy(float)

    fig, ax = plt.subplots(figsize=(fig_w, fig_h), facecolor=BG, dpi=110)
    ax.set_facecolor(PANEL)

    # Causal FVG zones (i+2 <= breakout) as price-band rectangles over bar indices
    for f in fvg_zones(d):
        if not (i0 <= f['i'] and f['i'] + 2 <= rec.breakout):
            continue
        hh = max(float(f['edge_hi'] - f['edge_lo']), span * 0.012)
        ax.add_patch(Rectangle((f['i'] - i0 - 0.4, float(f['edge_lo'])), 2.8, hh,
                               facecolor=BULL_FVG if f['dir'] == 'BULL' else BEAR_FVG,
                               edgecolor=BULL_FVG if f['dir'] == 'BULL' else BEAR_FVG,
                               linewidth=0.6, alpha=0.30, zorder=1))

    # Equal-width candlesticks on bar-index axis
    for k, x in enumerate(xs):
        col = UP if c[k] >= o[k] else DN
        ax.plot([x, x], [l[k], h[k]], color=col, lw=1.15, zorder=2)
        bh = max(abs(c[k] - o[k]), span * 0.005)
        ax.add_patch(Rectangle((x - 0.36, min(o[k], c[k])), 0.72, bh,
                               facecolor=col, edgecolor='#8aa6c1',
                               linewidth=0.55, zorder=3))

    ax.axhline(rec.neckline, color=MID, ls='--', lw=1.3, zorder=4)
    ax.axhline(rec.base, color=P1, ls='-.', lw=1.0, zorder=4)
    box = dict(boxstyle='round,pad=0.16', fc=PANEL, ec='none', alpha=0.9)
    # Right-aligned level labels (gallery style) so they never collide with B1/H1 annotations
    ax.text(0.99, rec.neckline, f'Neckline {rec.neckline:.2f}', color=MID,
            transform=ax.get_yaxis_transform(), fontsize=8, va='bottom', ha='right',
            bbox=box, zorder=8)
    ax.text(0.99, rec.base, f'{"Base" if rec.kind == "W" else "Ceiling"} {rec.base:.2f}',
            color=P1, transform=ax.get_yaxis_transform(), fontsize=8, va='top', ha='right',
            bbox=box, zorder=8)

    # THE PATTERN LINE: B1 -> P -> B2 -> breakout (W) or H1 -> T -> H2 -> breakout (M)
    x1, xp, x2, xbo = rec.i1 - i0, rec.ip - i0, rec.i2 - i0, rec.breakout - i0
    p1v = float(d.iloc[rec.i1]['low' if rec.kind == 'W' else 'high'])
    p2v = float(d.iloc[rec.i2]['low' if rec.kind == 'W' else 'high'])
    pv = float(rec.neckline)
    bv = float(d.iloc[rec.breakout]['close'])
    pat_x = [x1, xp, x2, xbo]
    pat_y = [p1v, pv, p2v, bv]
    ax.plot(pat_x, pat_y, color='#fef08a', lw=2.8, alpha=0.32,
            solid_joinstyle='round', solid_capstyle='round', zorder=6)
    ax.plot(pat_x, pat_y, color=PAT_LINE, lw=1.9,
            solid_joinstyle='round', solid_capstyle='round', zorder=7)
    lbl1, lbl2 = ('B1', 'B2') if rec.kind == 'W' else ('H1', 'H2')
    ax.scatter([xp], [pv], s=48, marker='s', color=MID, edgecolor=PAT_LINE,
               linewidth=0.8, zorder=8)
    ax.scatter([x1, x2], [p1v, p2v], s=52, marker='o', color=P1, edgecolor=PAT_LINE,
               linewidth=0.8, zorder=8)
    ax.scatter([x2], [p2v], s=56, marker='D', color=P2, edgecolor=PAT_LINE,
               linewidth=0.8, zorder=8)
    dy = -13 if rec.kind == 'W' else 10
    va = 'top' if rec.kind == 'W' else 'bottom'
    ax.annotate(lbl1, (x1, p1v), xytext=(-4, dy), textcoords='offset points',
                ha='right', va=va, fontsize=8.2, fontweight='bold', color=P1,
                bbox=box, zorder=9)
    ax.annotate(lbl2, (x2, p2v), xytext=(4, dy), textcoords='offset points',
                ha='left', va=va, fontsize=8.2, fontweight='bold', color=P2,
                bbox=box, zorder=9)
    ax.scatter([xbo], [bv], s=98, marker='*', color=BO, edgecolor=PAT_LINE,
               linewidth=0.6, zorder=9)
    ax.axvline(xbo, color=BO, ls=':', lw=1.0, zorder=4)

    # Zoom the y-axis to the pattern + breakout window (not the whole side padding)
    post = slice(0, min(len(w), (rec.breakout - i0) + 4))
    y_lo = min(float(np.min(l[post])), rec.base, p1v, p2v)
    y_hi = max(float(np.max(h[post])), rec.neckline, p1v, p2v, bv)
    pad = max((y_hi - y_lo) * 0.08, span * 0.015)
    ax.set_ylim(y_lo - pad, y_hi + pad)
    ax.set_xlim(-0.8, i1 - i0 + 0.8)
    ax.grid(color=GRID, lw=0.5, alpha=0.6, zorder=0)
    ax.tick_params(colors=MUTED, labelsize=8.2, length=2)
    ticks = np.linspace(0, i1 - i0, 4).round().astype(int)
    ax.set_xticks(ticks)
    ax.set_xticklabels([strict.human_dt(d.index[i0 + int(t)], IST, short=True) for t in ticks],
                       rotation=12, ha='right')
    for side in ('top', 'right'):
        ax.spines[side].set_visible(False)
    for side in ('left', 'bottom'):
        ax.spines[side].set_color(GRID)

    bo_et = strict.human_dt(bo, strict.ET)
    title = f'{tag} · {rec.kind} · {hdt(bo)} / {bo_et}'
    if edge_metrics:
        m = '✓' if rec.breakout_margin_atr >= 0.30 else '✗'
        p = '✓' if rec.breakout_impulse_ratio >= 1.5 else '✗'
        r = '✓' if rec.breakout_range_atr >= 1.5 else '✗'
        sub = (f'body {rec.breakout_body_atr:.2f} ATR · margin {rec.breakout_margin_atr:.2f} {m}'
               f' · impulse {rec.breakout_impulse_ratio:.2f} {p}'
               f' · range {rec.breakout_range_atr:.2f} {r}')
    else:
        sub = (f'body {rec.breakout_body_atr:.2f} ATR · depth {rec.depth_atr:.2f} ATR'
               f' · FVG {rec.aligned_fvg_gap_atr:.2f} ATR'
               + (' · near S/R' if rec.near_support_resistance else ''))
    ax.text(0.0, 1.09, title, transform=ax.transAxes, color=color,
            fontsize=12.5, fontweight='bold', ha='left', va='bottom')
    ax.text(0.0, 1.035, sub, transform=ax.transAxes, color=MUTED,
            fontsize=9.5, ha='left', va='bottom')
    fig.subplots_adjust(left=0.075, right=0.985, top=0.79, bottom=0.18)
    fig.savefig(FIG / fname, facecolor=BG, bbox_inches='tight', pad_inches=0.08)
    plt.close(fig)


def card(fname, cap, alt):
    return (f'<div class="vcard"><img src="figures/grid/{fname}" alt="{html.escape(alt, quote=True)}"/>'
            f'<div class="vcap">{cap}</div></div>')


def badge(label, color):
    return f'<b style="color:{color}">{label}</b>'


def main():
    frames, recs = load_frames()
    built = []

    # Grade ladder (overwrite in place)
    ladder = [
        ('PLATINUM_W_0204.png', 'NQ',
         pick(recs, 'NQ', 'PLATINUM', 'W', '12:34 PM'),
         'PLATINUM', 'body 3.12 ATR'),
        ('GOLD_W_1150.png', 'NIFTY',
         pick(recs, 'NIFTY', 'GOLD', 'W', '11:50 AM'),
         'GOLD', 'FVG 0.53 ATR'),
        ('STANDARD_M_1116.png', 'NIFTY',
         pick(recs, 'NIFTY', 'STANDARD', 'M', '11:16 AM'),
         'STANDARD', 'tight, no FVG'),
        ('WEAK_M_0919.png', 'NIFTY',
         pick(recs, 'NIFTY', 'WEAK', 'M', '9:19 AM'),
         'WEAK', 'depth 3.08 ATR'),
    ]
    ladder_cards = []
    for fname, sym, rec, grade, metric in ladder:
        if rec is None:
            continue
        draw(rec, frames[sym], fname, grade, GRADE_COLOR[grade])
        ladder_cards.append(card(fname, f'{badge(grade, GRADE_COLOR[grade])} · {metric}',
                                 f'{grade} {rec.kind} {hdt(rec.t_breakout)}'))
        built.append(fname)

    ladder_cards.append(
        '<div class="vcard"><img src="figures/calibration/NIFTY_1m_GOOD_W_1137_1141_IST.png"'
        ' alt="User-labelled GOOD W"/><div class="vcap">'
        f'{badge("GOOD W", "#22c55e")} · tight, clean breakout</div></div>'
    )
    ladder_cards.append(
        '<div class="vcard"><img src="figures/calibration/NIFTY_1m_FAILED_W_1220_1247_IST.png"'
        ' alt="User-labelled FAILED W"/><div class="vcap">'
        f'{badge("FAILED W", "#fb7185")} · deep, broke down</div></div>'
    )

    # Paired confluence comparisons (3 pairs, matched context where possible)
    pair_specs = [
        ('PAIR_BODY_STRONG_NIFTY_W_0949.png', 'NIFTY', 'PLATINUM', 'W', '9:49 AM', None,
         'BODY ≥1 ATR', '#fde047', f'{badge("BODY ≥1 ATR", "#fde047")} · 1.32 · PLATINUM'),
        ('PAIR_BODY_WEAK_NIFTY_W_0940.png', 'NIFTY', 'STANDARD', 'W', '9:40 AM', None,
         'BODY <0.5 ATR', '#fb923c', f'{badge("BODY &lt;0.5 ATR", "#fb923c")} · 0.13 · STANDARD'),
        ('PAIR_NEAR_NQ_M_1210.png', 'NQ', 'PLATINUM', 'M', '12:10 PM', True,
         'NEAR S/R', '#22d3ee', f'{badge("NEAR S/R", "#22d3ee")} · PLATINUM'),
        ('PAIR_FAR_NQ_M_0629.png', 'NQ', 'PLATINUM', 'M', '6:29 AM', False,
         'FAR FROM S/R', '#9ba3af', f'{badge("FAR FROM S/R", "#9ba3af")} · PLATINUM'),
        ('PAIR_FVG_YES_NQ_W_0842.png', 'NQ', 'GOLD', 'W', '8:42 AM', None,
         'CONFIRMED FVG', '#c084fc', f'{badge("FVG 0.29 ATR", "#c084fc")} · GOLD'),
        ('PAIR_FVG_NO_NQ_W_0601.png', 'NQ', 'STANDARD', 'W', '6:01 AM', None,
         'NO FVG', '#9ba3af', f'{badge("FVG 0.05 ATR", "#9ba3af")} · STANDARD'),
    ]
    pair_cards = []
    for fname, sym, grade, kind, tstr, near, tag, color, cap in pair_specs:
        rec = pick(recs, sym, grade, kind, tstr, near=near)
        if rec is None:
            continue
        draw(rec, frames[sym], fname, tag, color)
        pair_cards.append(card(fname, cap, f'{tag} {sym} {rec.kind} {hdt(rec.t_breakout)}'))
        built.append(fname)

    # Clean examples from cached V2 1m pickles (NQ, MES, MGC, OIL)
    cross_specs = [
        ('V2_NQ_GOLD_W_1535.png', 'NQ', 'GOLD', 'W', '3:35 PM', 'NQ', 'GOLD'),
        ('V2_MES_PLATINUM_M_0903.png', 'MES', 'PLATINUM', 'M', '9:03 AM', 'MES', 'PLATINUM'),
        ('V2_MGC_PLATINUM_W_0616.png', 'MGC', 'PLATINUM', 'W', '6:16 AM', 'MGC', 'PLATINUM'),
        ('V2_OIL_PLATINUM_W_0820.png', 'OIL', 'PLATINUM', 'W', '8:20 AM', 'OIL (CL=F)', 'PLATINUM'),
    ]
    cross_cards = []
    for fname, sym, grade, kind, tstr, label, _g in cross_specs:
        rec = pick(recs, sym, grade, kind, tstr)
        if rec is None:
            continue
        tag = f'{label} · {grade}'
        draw(rec, frames[sym], fname, tag, GRADE_COLOR[grade])
        cross_cards.append(card(
            fname,
            f'{badge(label, GRADE_COLOR[grade])} · {grade} · FVG {rec.aligned_fvg_gap_atr:.2f} ATR',
            f'{tag} {rec.kind} {hdt(rec.t_breakout)}'))
        built.append(fname)

    # Strictly-causal EDGE tier (PLATINUM subset) vs plain PLATINUM
    EDGE_COLOR = '#4ade80'
    edge_specs = [
        ('EDGE_NQ_W_0829.png', 'NQ', 'W', '8:29 AM', True,
         'EDGE · NQ', EDGE_COLOR),
        ('EDGE_NO_NQ_W_0851.png', 'NQ', 'W', '8:51 AM', False,
         'PLATINUM · NO EDGE', '#fde047'),
        ('EDGE_MES_W_0756.png', 'MES', 'W', '7:56 AM', True,
         'EDGE · MES', EDGE_COLOR),
        ('EDGE_OIL_W_1431.png', 'OIL', 'W', '2:31 PM', True,
         'EDGE · OIL (CL=F)', EDGE_COLOR),
    ]
    edge_cards = []
    for fname, sym, kind, tstr, edge, tag, color in edge_specs:
        rec = pick(recs, sym, 'PLATINUM', kind, tstr, edge=edge)
        if rec is None:
            continue
        draw(rec, frames[sym], fname, tag, color, edge_metrics=True)
        cap = (f'{badge(tag, color)} · margin {rec.breakout_margin_atr:.2f}'
               f' · impulse {rec.breakout_impulse_ratio:.2f}'
               f' · range {rec.breakout_range_atr:.2f}')
        edge_cards.append(card(fname, cap, f'{tag} {sym} {rec.kind} {hdt(rec.t_breakout)}'))
        built.append(fname)

    section = f'''{START}
<style>
.vgrid{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:10px 0}}
.vgrid.egrid{{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:1250px){{.vgrid{{grid-template-columns:repeat(2,minmax(0,1fr))}}}}
@media(max-width:760px){{.vgrid,.vgrid.egrid{{grid-template-columns:1fr}}}}
.vcard{{background:#13161c;border:1px solid #2c313b;border-radius:6px;padding:6px;min-width:0}}
.vcard img{{width:100%;height:auto;display:block;border-radius:4px}}
.vcap{{font-size:12px;color:#9ba3af;padding:5px 2px 1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.vsub{{margin:18px 0 2px;font-size:13px;font-weight:600;color:#e8e8e8}}
.vkey{{font-size:11px;color:#9ba3af;margin:6px 0 10px}}
</style>
<h2>Visual confluence — side by side</h2>
<p class="dim">1m, {DAY} · all times IST · causal (bars &le; breakout).</p>
<div class="vkey"><span class="sw" style="background:{P1}"></span>B1/H1 ·
<span class="sw" style="background:{MID}"></span>P/T ·
<span class="sw" style="background:{P2}"></span>B2/H2 ·
<span class="sw" style="background:{MID}"></span>neckline ·
<span class="sw" style="background:{BO}"></span>breakout &#9733; ·
<span class="sw" style="background:{BULL_FVG}"></span>bull FVG ·
<span class="sw" style="background:{BEAR_FVG}"></span>bear FVG</div>
<div class="vsub">Grades + user calibration</div>
<div class="vgrid">
{''.join(ladder_cards)}
</div>
<div class="vsub">EDGE vs PLATINUM</div>
<div class="vgrid egrid">
{''.join(edge_cards)}
</div>
<div class="vsub">Confluence pairs — left vs right</div>
<div class="vgrid">
{''.join(pair_cards)}
</div>
<div class="vsub">Cross-instrument — cached 1m</div>
<div class="vgrid">
{''.join(cross_cards)}
</div>
<div class="vsub">User-labelled calibration</div>
<div class="vgrid">
<div class="vcard"><img src="figures/calibration/NIFTY_1m_GOOD_W_1335_1347_IST.png" alt="GOOD W 13:35-13:47"/><div class="vcap"><b style="color:#22c55e">GOOD W</b> · 1:35–1:47 PM IST</div></div>
<div class="vcard"><img src="figures/calibration/NIFTY_1m_GOOD_M_1401_1409_IST.png" alt="GOOD M 14:01-14:09"/><div class="vcap"><b style="color:#38bdf8">GOOD M</b> · 2:01–2:09 PM IST</div></div>
<div class="vcard"><img src="figures/calibration/NIFTY_1m_GOOD_M_1457_1506_IST.png" alt="GOOD M 14:57-15:06"/><div class="vcap"><b style="color:#38bdf8">GOOD M</b> · 2:57–3:06 PM IST</div></div>
</div>
<details><summary>Out-of-sample numbers (expand)</summary>
<p class="dim">1R-before-stop, 35 datasets: TIGHT 71.4% (n=7,251) &rarr; PLATINUM 78.9% (n=2,216)
&rarr; EDGE 91.8% (n=663/722) &rarr; APEX <b>96.9%</b> (n=438/452; EDGE + impulse &ge;1.75;
non-tautology subset 90.5%, close-entry ATR 63.3%). EDGE gates: margin &ge;0.30 ATR, impulse &ge;1.5,
range &ge;1.5 ATR. Honest caveats: enter near neckline (chasing extended close hurts); NIFTY 5m EDGE
50% (n=12); 69.7% of APEX hits 1R by breakout close. Rejected negatives: near S/R, HTF S/R, HTF EMA,
ATR squeeze, clear room.</p>
</details>
{END}'''
    text = HTML.read_text(encoding='utf-8')
    if START in text and END in text:
        text = text[:text.index(START)] + section + text[text.index(END) + len(END):]
    else:
        text = text.replace('</body>', section + '\n</body>')
    HTML.write_text(text, encoding='utf-8')
    print(f'updated {HTML} ({len(text)} chars) with {len(built)} grid PNGs '
          '(+ 2 calibration charts)')


if __name__ == '__main__':
    main()
