#!/usr/bin/env python3
"""Standby live W/M signal monitor for NIFTY & SENSEX (1m, causal EDGE tier).

Polls Upstox Analytics Token (yfinance fallback) during 09:15-15:30 IST,
admits new breakouts only in the 09:30-14:55 IST window (LODO 6/6 validated
guard; the 15:25 relaxation was rejected OOS in reports/today-w-patterns/cutoff-check.md),
runs chart_patterns.detectors.structure.enumerate_structural_patterns, and maps:
  W (bullish double bottom) -> ITM CE
  M (bearish double top)    -> ITM PE
Sends newly discovered signals to Telegram via trading.telegram_notifier.send_alert,
logs real Upstox /v2/option/chain bid/ask premiums for newly discovered signals
(never backfilled, never a Δ0.70 assumption), and writes
nifty-sensex-tomorrow.html + signals.json. Advisory only: no orders.
"""
from __future__ import annotations
import argparse
import html
import json
import logging
import math
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(HERE))
from dotenv import load_dotenv
load_dotenv(ROOT / '.env')
import config
from chart_patterns.detectors.structure import enumerate_structural_patterns
from trading.telegram_notifier import send_alert
import generate_visual_grid as vg
import generate as gen

logger = logging.getLogger(__name__)
IST = vg.IST
TF_RULES = {'1m': None, '5m': '5min', '15m': '15min', '30m': '30min'}
LOT = {'NIFTY': 65, 'SENSEX': 20}
STEP = {'NIFTY': 50, 'SENSEX': 100}
YF_SYM = {'NIFTY': '^NSEI', 'SENSEX': '^BSESN'}
GRADE_RANK = {'APEX': 5, 'EDGE': 4, 'PLATINUM': 3, 'GOLD': 2, 'STANDARD': 1, 'WEAK': 0, 'FAILED': -1}
def vg_time_ok(ts: pd.Timestamp) -> bool:
    """LODO 6/6 validated guard: 09:30 <= t < 14:55 IST (no opening auction or closing-hour churn)."""
    t = ts.time()
    return pd.Timestamp('09:30').time() <= t < pd.Timestamp('14:55').time()

def tier(r):
    return 'APEX' if getattr(r, 'apex_confluence', False) else (
        'EDGE' if r.edge_confluence else r.grade)
HTML_OUT = HERE / 'nifty-sensex-tomorrow.html'
JSON_OUT = HERE / 'signals.json'

_upstox = None

def upstox():
    global _upstox
    if _upstox is not None:
        return _upstox
    try:
        from upstox_trader.config_and_utils.upstox_api import UpstoxAPI
        api = UpstoxAPI(api_key=config.UPSTOX_API_KEY or '',
                        api_secret=config.UPSTOX_API_SECRET or '', quiet=True)
        api.auth_handler.access_token = config.UPSTOX_ANALYTICS_TOKEN
        _upstox = api if config.UPSTOX_ANALYTICS_TOKEN else None
    except Exception:
        _upstox = None
    return _upstox

def fetch_1m(symbol: str) -> tuple[pd.DataFrame, str]:
    api = upstox()
    if api is not None:
        try:
            today = datetime.now(IST)
            frm = (today - timedelta(days=7)).strftime('%Y-%m-%d')
            to = (today + timedelta(days=1)).strftime('%Y-%m-%d')
            hist = api.fetch_historical_data_v3(symbol=symbol, unit='minutes',
                                                interval=1, from_date=frm, to_date=to)
            live = api.fetch_intraday_data_v3(symbol=symbol, interval='1minute')
            frames = []
            for part in (hist, live):
                if part is None or part.empty:
                    continue
                p = part[['open','high','low','close','volume']].copy()
                p.index = pd.to_datetime(p.index, utc=True).tz_convert(IST)
                frames.append(p)
            if frames:
                d = pd.concat(frames).sort_index()
                d = d[~d.index.duplicated(keep='last')]
                return d, 'upstox (live)'
        except Exception:
            pass
    df = yf.Ticker(YF_SYM[symbol]).history(interval='1m', period='7d', auto_adjust=False, actions=False)
    df.columns = [str(c[0]).lower() if isinstance(c, tuple) else str(c).lower() for c in df.columns]
    d = df[['open','high','low','close','volume']].dropna(subset=['open','high','low','close']).copy()
    d.index = pd.to_datetime(d.index, utc=True).tz_convert(IST)
    return d, 'yfinance (delayed)'

def itm_option(symbol: str, spot: float, kind: str) -> dict:
    """Nearest 1-step ITM strike: CE below spot for W, PE above spot for M."""
    step = STEP[symbol]
    if kind == 'W':
        strike = float(np.floor(spot / step) * step)
        opt = 'CE'
        if strike >= spot:
            strike -= step
    else:
        strike = float(np.ceil(spot / step) * step)
        opt = 'PE'
        if strike <= spot:
            strike += step
    return {'type': opt, 'strike': strike, 'lot': LOT[symbol],
            'step': step, 'moneyness': 'ITM (1 step)',
            'note': 'Nearest exchange strike step ITM; confirm live premium/expiry >=7 DTE before any trade.'}

UPSTOX_BASE = 'https://api.upstox.com/v2'
UNDERLYING_KEY = {'NIFTY': 'NSE_INDEX|Nifty 50', 'SENSEX': 'BSE_INDEX|SENSEX'}
_CHAIN_TIMEOUT = 8.0
_EXPIRY_TTL_SEC = 300.0
_expiry_cache: dict[str, tuple[float, str]] = {}


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _upstox_get(path: str, params: dict) -> dict:
    """GET-only Upstox read using the Analytics Token; never log headers or token."""
    import requests
    token = getattr(config, 'UPSTOX_ANALYTICS_TOKEN', '') or ''
    if not token:
        return {}
    resp = requests.get(f'{UPSTOX_BASE}{path}',
                        headers={'Authorization': f'Bearer {token}', 'Accept': 'application/json'},
                        params=params, timeout=_CHAIN_TIMEOUT)
    if resp.status_code != 200:
        return {}
    payload = resp.json()
    return payload if isinstance(payload, dict) and payload.get('status') == 'success' else {}


def real_expiry(sym: str, now: datetime | None = None) -> str | None:
    """Nearest listed expiry >= today; never invent a date (matches option_premium_probe)."""
    now = now or datetime.now(IST)
    cached = _expiry_cache.get(sym)
    if cached and time.monotonic() - cached[0] < _EXPIRY_TTL_SEC:
        return cached[1]
    key = UNDERLYING_KEY.get(sym)
    if not key:
        return None
    payload = _upstox_get('/option/contract', {'instrument_key': key})
    today = now.date().isoformat()
    dates = sorted({c['expiry'] for c in (payload.get('data') or [])
                    if isinstance(c, dict) and c.get('expiry') and c['expiry'] >= today})
    if not dates:
        return None
    _expiry_cache[sym] = (time.monotonic(), dates[0])
    return dates[0]


def fetch_chain_quotes(sym: str) -> dict[tuple[str, float], dict]:
    """One /option/chain call per symbol -> real order-book quote by (CE/PE, strike)."""
    key = UNDERLYING_KEY.get(sym)
    expiry = real_expiry(sym)
    if not key or not expiry:
        return {}
    payload = _upstox_get('/option/chain', {'instrument_key': key, 'expiry_date': expiry})
    ts_ist = vg.hdt(datetime.now(IST))
    out = {}
    for row in (payload.get('data') or []):
        strike = _num(row.get('strike_price'))
        if strike is None:
            continue
        for typ, field in (('CE', 'call_options'), ('PE', 'put_options')):
            leg = row.get(field) or {}
            if not leg:
                continue
            md = leg.get('market_data') or {}
            gk = leg.get('option_greeks') or {}
            out[(typ, strike)] = {
                'ltp': _num(md.get('ltp')), 'bid': _num(md.get('bid_price')),
                'ask': _num(md.get('ask_price')), 'delta': _num(gk.get('delta')),
                'iv': _num(gk.get('iv')), 'oi': _num(md.get('oi')),
                'volume': _num(md.get('volume')), 'expiry': expiry,
                'instrument_key': leg.get('instrument_key'),
                'trading_symbol': leg.get('trading_symbol'),
                'ts_ist': ts_ist, 'source': 'upstox /v2/option/chain',
            }
    return out


def _premium_leg(q: dict | None, fill_side: str) -> dict | None:
    """Snapshot a real order-book leg: ask for long entry, bid for long exit."""
    if not q:
        return None
    fill = q.get(fill_side)
    if fill is None or fill <= 0:
        return None
    return {
        'fill': round(float(fill), 2), 'fill_side': fill_side,
        'ltp': q.get('ltp'), 'bid': q.get('bid'), 'ask': q.get('ask'),
        'delta': q.get('delta'), 'iv': q.get('iv'), 'oi': q.get('oi'),
        'volume': q.get('volume'), 'expiry': q.get('expiry'),
        'instrument_key': q.get('instrument_key'),
        'ts_ist': q.get('ts_ist'), 'source': q.get('source'),
    }


def update_real_premium(s: dict, quotes: dict, cost_fn) -> None:
    """Sample the real exit bid vs entry ask; never substitute the Δ0.70 proxy."""
    prem = s.get('premium')
    if not isinstance(prem, dict) or not prem.get('entry'):
        return
    entry_ask = prem['entry'].get('ask')
    q = quotes.get((s['option']['type'], s['option']['strike']))
    exit_leg = _premium_leg(q, 'bid')
    prem['exit'] = exit_leg
    if entry_ask is None or entry_ask <= 0 or exit_leg is None:
        prem['real_net_rs'] = None
        return
    lot = s['option']['lot']
    costs = cost_fn(entry_ask, exit_leg['fill'], lot)['total_costs']
    prem['real_net_rs'] = round((exit_leg['fill'] - entry_ask) * lot - costs, 1)

CHART_DIR = HERE / 'live_charts'
CHART_DIR.mkdir(exist_ok=True)
DATA_DIR = HERE / 'live_data'
DATA_DIR.mkdir(exist_ok=True)

def draw_signal_chart(rec, frame, s: dict) -> str:
    """Simple updating chart: candles, W/M line, entry + exit levels."""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    i0 = max(0, min(rec.i1, rec.ip, rec.i2) - 3)
    i1 = len(frame) - 1
    w = frame.iloc[i0:i1 + 1]
    xs = np.arange(len(w))
    h, l, o, c = (w[k].to_numpy(float) for k in ('high', 'low', 'open', 'close'))
    fig, ax = plt.subplots(figsize=(13, 4.6), dpi=110, facecolor='#0b0e14')
    ax.set_facecolor('#13161c')
    for k, x in enumerate(xs):
        col = '#e8f4ff' if c[k] >= o[k] else '#5b86b0'
        ax.plot([x, x], [l[k], h[k]], color=col, lw=1.0, zorder=2)
        ax.add_patch(Rectangle((x - 0.36, min(o[k], c[k])), 0.72,
                               max(abs(c[k] - o[k]), 0.004 * max(h.max() - h.min(), 1)),
                               facecolor=col, edgecolor='#8aa6c1', lw=0.5, zorder=3))
    # W/M pattern line
    px = [rec.i1 - i0, rec.ip - i0, rec.i2 - i0, rec.breakout - i0]
    p1 = float(frame.iloc[rec.i1]['low' if rec.kind == 'W' else 'high'])
    p2 = float(frame.iloc[rec.i2]['low' if rec.kind == 'W' else 'high'])
    py = [p1, rec.neckline, p2, float(frame.iloc[rec.breakout]['close'])]
    ax.plot(px, py, color='#a3e635', lw=2.0, zorder=6)
    ax.scatter(px[:3], py[:3], s=40, color=['#22d3ee', '#c084fc', '#f5b041'], zorder=7)
    ax.scatter([rec.breakout - i0], [py[3]], s=85, marker='*', color='#fde047', zorder=7)
    # Entry + exits
    levels = [(s['spot'], '#ffffff', '--', 'ENTRY'),
              (s['stop'], '#fb7185', '--', 'STOP'),
              (s['partial'], '#22d3ee', '-.', '0.5R EXIT'),
              (s['target'], '#fde047', ':', '1R'),
              (s['runner'], '#4ade80', '--', '1.5R EXIT')]
    for val, col, ls, label in levels:
        ax.axhline(val, color=col, ls=ls, lw=1.0, zorder=4)
        ax.text(len(w) - 0.5, val, f' {label} {val:.2f}', color=col, fontsize=7.5,
                va='bottom', ha='right', bbox=dict(fc='#13161c', ec='none', alpha=0.85), zorder=8)
    ylo, yhi = min(l.min(), s['stop'], s['runner']) - (h.max() - h.min()) * 0.08, \
               max(h.max(), s['stop'], s['runner']) + (h.max() - h.min()) * 0.08
    ax.set_ylim(ylo, yhi)
    ax.set_xlim(-0.8, len(w) + 0.8)
    ticks = np.linspace(0, len(w) - 1, 4).round().astype(int)
    ax.set_xticks(ticks)
    ax.set_xticklabels([vg.strict.human_dt(frame.index[i0 + int(t)], vg.IST, short=True) for t in ticks],
                       rotation=12, ha='right')
    ax.tick_params(colors='#9ba3af', labelsize=8)
    ax.grid(color='#2c313b', lw=0.5, alpha=0.6)
    ax.set_title(f"{s['symbol']} {s['tf']} {s['kind']} {s['grade']} · {vg.hdt(pd.Timestamp(s['t_breakout']))} · {s['option']['type']} {s['option']['strike']:.0f}",
                 color='#e8e8e8', fontsize=10.5, pad=8)
    fig.subplots_adjust(left=0.08, right=0.98, top=0.88, bottom=0.18)
    fname = f"{s['symbol']}_{s['tf']}_{s['kind']}_{s['t_breakout'][11:16].replace(':', '')}.png"
    fig.savefig(CHART_DIR / fname, facecolor='#0b0e14', bbox_inches='tight')
    plt.close(fig)
    return fname

def apply_fill_levels(s: dict, frame: pd.DataFrame, entry_idx: int) -> None:
    """Derive entry and exit levels from the next-bar open fill."""
    sig_spot = float(frame['open'].iloc[entry_idx])
    depth = float(s['depth'])
    dirn = 1 if s['kind'] == 'W' else -1
    s.update(spot=sig_spot, entry_idx=entry_idx,
             entry_t=frame.index[entry_idx].isoformat(),
             partial=sig_spot + dirn * 0.5 * depth,
             target=sig_spot + dirn * depth,
             runner=sig_spot + dirn * 1.5 * depth,
             stop=sig_spot - dirn * 0.5 * depth,
             option=itm_option(s['symbol'], sig_spot, s['kind']))

def classify_signal(s: dict, d: pd.DataFrame) -> None:
    """Realized outcome under 50% @0.5R + runner to 1.5R / stop."""
    from backtest.costs import calculate_trading_costs
    dirn = 1 if s['kind'] == 'W' else -1
    spot = float(d['close'].iloc[-1])
    stop_hit = partial_hit = runner_hit = False
    if s.get('entry_t'):
        entry_ts = pd.Timestamp(s['entry_t'])
    else:
        pos = int(d.index.searchsorted(pd.Timestamp(s['t_breakout']), side='left'))
        entry_ts = d.index[min(pos + 1, len(d) - 1)]
    start = int(d.index.searchsorted(entry_ts, side='left'))
    for ts, r in d.iloc[start:].iterrows():
        if ts.time() >= pd.Timestamp('15:25').time():
            break
        hi, lo = float(r['high']), float(r['low'])
        if (lo <= s['stop']) if dirn == 1 else (hi >= s['stop']):
            stop_hit = True
            break
        if (hi >= s['partial']) if dirn == 1 else (lo <= s['partial']):
            partial_hit = True
        if (hi >= s['runner']) if dirn == 1 else (lo <= s['runner']):
            runner_hit = True
            break
    exit_price = None
    if stop_hit and not partial_hit:
        status, reason = 'CLOSED', 'STOP'
        pts = dirn * (s['stop'] - s['spot'])
        exit_price = s['stop']
    elif partial_hit and stop_hit:
        status, reason = 'CLOSED', '0.5R banked, STOP'
        pts = 0.5 * (0.5 * s['depth'] - 0.5 * s['depth'])
        exit_price = s['stop']
    elif runner_hit and partial_hit:
        status, reason = 'CLOSED', '0.5R + 1.5R'
        pts = 1.0 * s['depth']
        exit_price = s['runner']
    elif d.index[-1] - pd.Timestamp(s['t_breakout']) > pd.Timedelta(minutes=60):
        status, reason = 'CLOSED', 'TIME EXIT 60m'
        pts = 0.5 * (0.5 * s['depth'] + dirn * (spot - s['spot'])) if partial_hit \
              else dirn * (spot - s['spot'])
        exit_price = spot
    else:
        status, reason = 'LIVE', ('0.5R banked, runner open' if partial_hit else 'open')
        pts = 0.5 * (0.5 * s['depth'] + dirn * (spot - s['spot'])) if partial_hit else 0.0
    prem = max(abs(s['spot'] - s['option']['strike']), 0.05 * STEP[s['symbol']]) + 0.003 * s['spot']
    costs = calculate_trading_costs(prem, max(0.05, prem + pts * 0.70),
                                    s['option']['lot'])['total_costs']
    s.update(status=status, exit_reason=reason, exit_price=exit_price,
             realized_pts=round(pts, 2),
             realized_pnl_rs=round(pts * 0.70 * s['option']['lot'] - costs, 1))

def render_html(signals: list[dict], status: dict, charts: dict[str, str]) -> None:
    live_cards, closed_cards = [], []
    for s in signals[::-1]:
        o = s['option']
        is_live = s.get('status', 'LIVE') == 'LIVE'
        col = '#38bdf8' if is_live else ('#4ade80' if s.get('realized_pnl_rs', 0) >= 0 else '#fb7185')
        badge = 'LIVE' if is_live else 'CLOSED'
        key = (s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
        img = charts.get(key)
        pnl = s.get('live_pnl_rs', 0.0) if is_live else s.get('realized_pnl_rs', 0.0)
        pcol = '#4ade80' if pnl >= 0 else '#fb7185'
        pnl_line = (f"<span style='color:{pcol}'>{s.get('live_pts', 0):+.1f} pts · ₹{pnl:+,.0f} Δ0.70 proxy · {s.get('r_mult', 0):+.1f}R</span> &nbsp; <span class='dim'>{s.get('hits','')}</span>"
                    if is_live else
                    f"<span style='color:{pcol}'>{s.get('realized_pts', 0):+.1f} pts · ₹{pnl:+,.0f} Δ0.70 proxy realized</span> &nbsp; <span class='dim'>{html.escape(s.get('exit_reason',''))}</span>")
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        entry_p = prem.get('entry') if prem else None
        exit_p = prem.get('exit') if prem else None
        ba = (f"real bid/ask ₹{entry_p['bid']:.2f}/{entry_p['ask']:.2f}"
              if entry_p and entry_p.get('bid') is not None and entry_p.get('ask') is not None
              else "real bid/ask unavailable")
        if prem and prem.get('real_net_rs') is not None and exit_p:
            rcol = '#4ade80' if prem['real_net_rs'] >= 0 else '#fb7185'
            real_line = (f"REAL PREMIUM · {ba} · entry ask ₹{entry_p['ask']:.2f} → exit bid ₹{exit_p['fill']:.2f}"
                         f" · real net <b style='color:{rcol}'>₹{prem['real_net_rs']:+,.0f}</b>")
        else:
            real_line = f"REAL PREMIUM · {ba} · <b>real premium unavailable</b>"
        card = f'''<div class="card" style="border-left:4px solid {col}" onclick="selectTrade('{s['symbol']}','{s['t_breakout']}',this)">
<div class="top"><span class="badge" style="background:{col};color:#0b0e14">{badge}</span>
<b style="color:{col}">{s['kind']} → {o['type']} {o['strike']:.0f}</b>
<span>{s['symbol']} {s.get('tf','1m')} · {html.escape(s['grade'])} · {html.escape(vg.hdt(pd.Timestamp(s['t_breakout'])))}</span></div>
<div class="row">ENTRY <b>{s['spot']:.2f}</b> &nbsp; STOP <b class="red">{s['stop']:.2f}</b> &nbsp;
0.5R <b>{s['partial']:.2f}</b> &nbsp; 1R <b>{s['target']:.2f}</b> &nbsp; 1.5R <b>{s['runner']:.2f}</b> &nbsp; lot {o['lot']}</div>
<div class="row">{'MARK' if is_live else 'EXIT'} <b>{(s.get('spot_now', 0) if is_live else s.get('exit_price', s.get('spot_now', 0))):.2f}</b> &nbsp; {pnl_line}</div>
<div class="row dim">{real_line}</div>
{f'<img src="live_charts/{img}" alt="chart"/>' if (is_live and img) else ''}
</div>'''
        (live_cards if is_live else closed_cards).append(card)
    body = (f'<h2 class="live">LIVE — active positions</h2>{"".join(live_cards) if live_cards else "<div class=card dim>None</div>"}'
            f'<h2 class="closed">CLOSED — today</h2>{"".join(closed_cards) if closed_cards else "<div class=card dim>None</div>"}')
    HTML_OUT.write_text(f'''<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>NIFTY / SENSEX live W/M</title>
<style>
body{{background:#0b0e14;color:#e8e8e8;font:13px/1.5 system-ui;margin:16px;max-width:1200px}}
h1{{font-size:17px;margin:0 0 4px}}
.dim{{color:#9ba3af;font-size:12px}}
.card{{background:#13161c;border:1px solid #2c313b;border-radius:6px;padding:10px 12px;margin:10px 0;cursor:pointer}}
.card.active{{background:#17202b;border-color:#38bdf8}}
.hint{{font-size:11px;color:#9ba3af;margin:2px 0 8px}}
.top{{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:4px}}
.top span{{color:#9ba3af;font-size:12px}}
.row{{font-size:12px;color:#9ba3af;margin:3px 0}}
.row b{{color:#e8e8e8;font-family:ui-monospace,monospace}}
.red{{color:#fb7185!important}}
.badge{{font-size:10px;font-weight:700;padding:2px 7px;border-radius:3px;letter-spacing:.4px}}
h2.live{{font-size:13px;color:#38bdf8;margin:16px 0 6px}}
h2.closed{{font-size:13px;color:#9ba3af;margin:20px 0 6px}}
img{{width:100%;height:auto;display:block;margin-top:8px;border-radius:4px}}
.tvbar{{margin:10px 0 4px}}
.tvbar button{{background:#13161c;color:#e8e8e8;border:1px solid #2c313b;border-radius:4px;padding:3px 10px;font-size:12px;cursor:pointer}}
#lc-chart{{height:420px;border:1px solid #2c313b;border-radius:6px;margin-bottom:12px}}
</style></head><body>
<h1>NIFTY / SENSEX — W/M → ITM CE / PE</h1>
<div class="dim">{html.escape(vg.hdt(datetime.now(IST)))} · {html.escape(status.get('feed','standby'))} · refreshes 60s · P&amp;L is index-point proxy (Δ0.70) · advisory only</div>
<div class="hint">Click a trade card to show only its entry / exit markers on the chart.</div>
<div class="tvbar"><button onclick="loadSym('NIFTY')">NIFTY</button> <button onclick="loadSym('SENSEX')">SENSEX</button></div>
<div id="lc-chart"></div>
<script src="lc.js"></script>
<script>
var chart = LightweightCharts.createChart('lc-chart', {{
  layout: {{ background: {{ color: '#0b0e14' }}, textColor: '#9ba3af' }},
  grid: {{ vertLines: {{ color: '#2c313b' }}, horzLines: {{ color: '#2c313b' }} }},
  rightPriceScale: {{ borderColor: '#2c313b' }},
  timeScale: {{ borderColor: '#2c313b', timeVisible: true, secondsVisible: false }},
  localization: {{ timeFormatter: v => new Date(v * 1000).toLocaleString('en-IN', {{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }}) }}
}});
var series = chart.addSeries(LightweightCharts.CandlestickSeries, {{ upColor: '#e8f4ff', downColor: '#5b86b0', borderColor: '#8aa6c1', wickUpColor: '#e8f4ff', wickDownColor: '#5b86b0' }});
var mk = null, selSym = null, selBo = null;
function selectTrade(sym, bo, el) {{
  selSym = sym; selBo = bo;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  loadSym(sym);
}}
function loadSym(sym) {{
  fetch('live_data/' + sym + '.json').then(r => r.json()).then(d => {{
    series.setData(d.candles);
    var sigs = d.signals || [];
    var s = sigs.find(x => x.t_breakout === selBo) || sigs[sigs.length - 1];
    var markers = s ? (s.markers || []) : [];
    if (mk) mk.setMarkers(markers); else mk = LightweightCharts.createSeriesMarkers(series, markers);
    chart.timeScale().fitContent();
  }});
}}
loadSym('{html.escape(signals[0]['symbol'] if signals else 'NIFTY')}');
</script>
{body}</body></html>''', encoding='utf-8')

def export_live_data(signals: list[dict], frames_map: dict) -> None:
    """Export our Upstox 5m candles + per-trade markers for the Lightweight chart."""
    for sym, f5 in ((k[0], v) for k, v in frames_map.items() if k[1] == '5m'):
        candles = [{'time': int(ts.timestamp()), 'open': round(float(r['open']), 2),
                    'high': round(float(r['high']), 2), 'low': round(float(r['low']), 2),
                    'close': round(float(r['close']), 2)} for ts, r in f5.iterrows()]
        out = []
        for s in [x for x in signals if x['symbol'] == sym]:
            dirn = 1 if s['kind'] == 'W' else -1
            entry_t = pd.Timestamp(s['t_breakout'])
            marks, hit = [], set()
            for ts, r in f5.iterrows():
                if ts < entry_t:
                    continue
                t = int(ts.timestamp())
                hi, lo = float(r['high']), float(r['low'])
                if 'STOP' not in hit and ((lo <= s['stop']) if dirn == 1 else (hi >= s['stop'])):
                    hit.add('STOP')
                    marks.append({'time': t, 'position': 'aboveBar' if dirn == 1 else 'belowBar',
                                  'color': '#fb7185', 'shape': 'arrowDown' if dirn == 1 else 'arrowUp',
                                  'text': f"STOP {s['stop']:.2f}"})
                for key, label, color, pos in (
                    ('partial', '0.5R', '#22d3ee', 'belowBar' if dirn == 1 else 'aboveBar'),
                    ('target', '1R', '#fde047', 'aboveBar' if dirn == 1 else 'belowBar'),
                    ('runner', '1.5R', '#4ade80', 'belowBar' if dirn == 1 else 'aboveBar'),
                ):
                    if label not in hit and ((hi >= s[key]) if dirn == 1 else (lo <= s[key])):
                        hit.add(label)
                        marks.append({'time': t, 'position': pos,
                                      'color': color, 'shape': 'arrowUp' if pos == 'belowBar' else 'arrowDown',
                                      'text': f"{label} {s[key]:.2f}"})
            marks.sort(key=lambda m: m['time'])
            s['markers'] = [{'time': int(entry_t.timestamp()),
                            'position': 'belowBar' if dirn == 1 else 'aboveBar',
                            'color': '#4ade80' if dirn == 1 else '#fb7185',
                            'shape': 'arrowUp' if dirn == 1 else 'arrowDown',
                            'text': f"ENTRY {s['spot']:.2f} {s['option']['type']} {s['option']['strike']:.0f}"}] + marks
            out.append(s)
        (DATA_DIR / f'{sym}.json').write_text(json.dumps({'candles': candles, 'signals': out}))

def _sig_key(sym: str, tf: str, kind: str, t_breakout) -> tuple[str, str, str, str]:
    ts = pd.Timestamp(t_breakout)
    if ts.tz is None:
        ts = ts.tz_localize(IST)
    return (sym, tf, kind, ts.tz_convert(IST).isoformat())

def format_signal_alert(s: dict) -> str:
    """Plain-text, Markdown-safe IST alert for a newly discovered W/M signal."""
    o = s['option']
    return (f"W/M SIGNAL · {vg.hdt(pd.Timestamp(s['t_breakout']))} · "
            f"{s['symbol']} {s['tf']} {s['kind']} {s['grade']} · "
            f"ENTRY {s['spot']:.2f} → {o['type']} {o['strike']:.0f} (lot {o['lot']}) · "
            f"STOP {s['stop']:.2f} · 0.5R {s['partial']:.2f} · 1.5R {s['runner']:.2f} · "
            "advisory only, no orders")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--once', action='store_true')
    args = ap.parse_args()
    today = datetime.now(IST).date().isoformat()
    seen = set()
    signals = []
    if JSON_OUT.exists():
        try:
            saved = json.loads(JSON_OUT.read_text())
            signals = saved.get('signals', []) if isinstance(saved, dict) else saved
            if isinstance(saved, dict):
                for k in saved.get('seen', []):
                    if isinstance(k, (list, tuple)) and len(k) == 4:
                        seen.add(_sig_key(k[0], k[1], k[2], k[3]))
            signals = [s for s in signals
                       if isinstance(s, dict) and {'symbol', 'kind', 't_breakout'} <= s.keys()
                       and _sig_key(s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])[3][:10] == today]
            seen |= {_sig_key(s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
                     for s in signals}
        except Exception:
            signals, seen = [], set()
    while True:
        now = datetime.now(IST)
        today = now.date().isoformat()
        status = {'updated': now.isoformat(), 'feed': 'standby'}
        frames_map, rec_map, feed_map = {}, {}, {}
        chain_cache = {}

        def get_chain(sym):
            if sym not in chain_cache:
                try:
                    chain_cache[sym] = fetch_chain_quotes(sym)
                except Exception as exc:
                    logger.warning("option chain failed for %s: %s", sym, type(exc).__name__)
                    chain_cache[sym] = {}
            return chain_cache[sym]

        for sym in ('NIFTY', 'SENSEX'):
            try:
                d, src = fetch_1m(sym)
                status['feed'] = src
                feed_map[sym] = (d, src)
                spot = float(d['close'].iloc[-1])
                for tf, rule in TF_RULES.items():
                    frame = gen.resample_frame(d, rule) if rule else d
                    frames_map[(sym, tf)] = frame
                    recs = enumerate_structural_patterns(frame, timeframe=tf)
                    fresh = [r for r in recs
                             if str(pd.Timestamp(r.t_breakout).tz_convert(IST).date()) == today
                             and vg_time_ok(pd.Timestamp(r.t_breakout).tz_convert(IST))
                             and r.grade in ('EDGE', 'PLATINUM', 'GOLD', 'STANDARD')]
                    # Keep all qualifying fresh signals; LIVE/CLOSED dedupe happens below
                    for r in sorted(fresh, key=lambda x: (GRADE_RANK.get(tier(x), 0), x.breakout), reverse=True):
                        key = _sig_key(sym, tf, r.kind, r.t_breakout)
                        if key in seen:
                            continue
                        entry_idx = r.breakout + 1
                        if entry_idx >= len(frame):
                            continue
                        seen.add(key)
                        rec_map[key] = r
                        s = {
                        'symbol': sym, 'tf': tf, 'kind': r.kind,
                        'grade': tier(r),
                        't_breakout': key[3],
                        'spot_now': spot, 'source': src,
                        'neckline': r.neckline, 'base': r.base, 'depth': r.depth,
                        'depth_atr': r.depth_atr, 'body_atr': r.breakout_body_atr,
                        'margin_atr': r.breakout_margin_atr, 'impulse': r.breakout_impulse_ratio,
                        'range_atr': r.breakout_range_atr,
                        'edge_confluence': r.edge_confluence,
                        'apex_confluence': getattr(r, 'apex_confluence', False),
                        }
                        apply_fill_levels(s, frame, entry_idx)
                        s['premium'] = {'entry': None, 'exit': None, 'real_net_rs': None}
                        try:
                            q = get_chain(sym).get((s['option']['type'], s['option']['strike']))
                            s['premium']['entry'] = _premium_leg(q, 'ask')
                        except Exception as exc:
                            logger.warning("premium entry failed for %s: %s", sym, type(exc).__name__)
                        signals.append(s)
                        bt = pd.Timestamp(s['t_breakout']).strftime('%Y%m%d%H%M')
                        try:
                            send_alert(format_signal_alert(s),
                                       cooldown_key=f"wm_live_{sym}_{tf}_{r.kind}_{bt}")
                        except Exception as exc:
                            logger.warning("Telegram alert failed for %s %s %s: %s",
                                           sym, tf, r.kind, type(exc).__name__)
            except Exception as exc:
                status['feed'] = f'error: {type(exc).__name__}: {str(exc)[:120]}'
        for s in signals:
            frame = frames_map.get((s['symbol'], s.get('tf', '1m')))
            if frame is None:
                continue
            bo_pos = int(frame.index.searchsorted(pd.Timestamp(s['t_breakout']), side='left'))
            entry_idx = bo_pos + 1
            if bo_pos < len(frame) and frame.index[bo_pos] == pd.Timestamp(s['t_breakout']) \
                    and entry_idx < len(frame):
                apply_fill_levels(s, frame, entry_idx)
        from backtest.costs import calculate_trading_costs
        for sym, (d, src) in feed_map.items():
            spot = float(d['close'].iloc[-1])
            for s in signals:
                if s['symbol'] != sym:
                    continue
                dirn = 1 if s['kind'] == 'W' else -1
                pts = dirn * (spot - s['spot'])
                prem = max(abs(s['spot'] - s['option']['strike']), 0.05 * STEP[sym]) + 0.003 * s['spot']
                costs = calculate_trading_costs(prem, max(0.05, prem + pts * 0.70),
                                                s['option']['lot'])['total_costs']
                since = d.loc[pd.Timestamp(s['t_breakout']):]
                fav = (since['high'].max() - s['spot']) if dirn == 1 else (s['spot'] - since['low'].min())
                hits = ' '.join(f"{lbl}{' ✓' if fav >= abs(s[k] - s['spot']) else ''}"
                                for lbl, k in (('0.5R', 'partial'), ('1R', 'target'), ('1.5R', 'runner')))
                s.update(spot_now=spot, live_pts=round(pts, 2),
                         live_pnl_rs=round(pts * 0.70 * s['option']['lot'] - costs, 1),
                         r_mult=round(pts / s['depth'], 2) if s['depth'] else 0.0, hits=hits)
                classify_signal(s, d)
                if isinstance(s.get('premium'), dict) and s['premium'].get('entry'):
                    try:
                        update_real_premium(s, get_chain(sym), calculate_trading_costs)
                    except Exception as exc:
                        logger.warning("premium exit failed for %s: %s", sym, type(exc).__name__)
        # One LIVE signal per symbol (strongest tier, newest on tie); keep CLOSED history
        best_live = {}
        for s in signals:
            if s.get('status') != 'LIVE':
                continue
            k = s['symbol']
            old = best_live.get(k)
            if old is None or (GRADE_RANK.get(s['grade'], 0), s['t_breakout']) >= \
                              (GRADE_RANK.get(old['grade'], 0), old['t_breakout']):
                best_live[k] = s
        closed = [s for s in signals if s.get('status') != 'LIVE']
        signals = list(best_live.values()) + closed
        charts = {}
        for s in signals:
            key = (s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
            r = rec_map.get(key) or next(
                (x for x in enumerate_structural_patterns(frames_map[(s['symbol'], s.get('tf', '1m'))], timeframe=s.get('tf', '1m'))
                 if x.kind == s['kind'] and pd.Timestamp(x.t_breakout).tz_convert(IST).isoformat() == s['t_breakout']),
                None)
            if r is not None and (s['symbol'], s.get('tf', '1m')) in frames_map:
                charts[key] = draw_signal_chart(r, frames_map[(s['symbol'], s.get('tf', '1m'))], s)
        export_live_data(signals, frames_map)
        JSON_OUT.write_text(json.dumps({'status': status, 'seen': [list(k) for k in sorted(seen)],
                                        'signals': signals}, indent=2, default=str))
        render_html(signals, status, charts)
        if args.once:
            print('updated', HTML_OUT, 'signals=', len(signals), 'feed=', status['feed'])
            return
        time.sleep(60)

if __name__ == '__main__':
    main()
