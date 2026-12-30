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
import generate as gen
import generate_completed_session as strict

logger = logging.getLogger(__name__)
IST = strict.IST

def hdt(ts, short: bool = False) -> str:
    return strict.human_dt(ts, IST, short=short)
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
    ts_ist = hdt(datetime.now(IST))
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
    try:
        import matplotlib
        matplotlib.use('Agg')
        import matplotlib.pyplot as plt
        from matplotlib.patches import Rectangle
    except ImportError:
        logger.warning("matplotlib unavailable; skipping PNG chart for %s %s",
                       s['symbol'], s['tf'])
        return ''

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
    ax.set_xticklabels([hdt(frame.index[i0 + int(t)], short=True) for t in ticks],
                       rotation=12, ha='right')
    ax.tick_params(colors='#9ba3af', labelsize=8)
    ax.grid(color='#2c313b', lw=0.5, alpha=0.6)
    ax.set_title(f"{s['symbol']} {s['tf']} {s['kind']} {s['grade']} · {hdt(pd.Timestamp(s['t_breakout']))} · {s['option']['type']} {s['option']['strike']:.0f}",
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
    """Render the dense broker-terminal candle pane + trade ledger table."""
    UP, DOWN, FLAT = '#4ade80', '#fb7185', '#9ba3af'

    def esc(v) -> str:
        return html.escape(str(v), quote=True)

    def signed_rs(v: float) -> str:
        return f"₹{v:+,.0f}"

    def premium_of(s: dict) -> tuple[str, str, str]:
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        entry_p = prem.get('entry') if prem else None
        exit_p = prem.get('exit') if prem else None
        ba = (f"real bid/ask ₹{entry_p['bid']:.2f}/{entry_p['ask']:.2f}"
              if entry_p and entry_p.get('bid') is not None and entry_p.get('ask') is not None
              else "real bid/ask unavailable")
        if (prem and prem.get('real_net_rs') is not None and entry_p
                and entry_p.get('ask') is not None and exit_p):
            real = signed_rs(prem['real_net_rs'])
            rcol = UP if prem['real_net_rs'] >= 0 else DOWN
            head = (f"REAL PREMIUM · {ba} · entry ask ₹{entry_p['ask']:.2f}"
                    f" → exit bid ₹{exit_p['fill']:.2f}")
            return real, f"{head} · real net {real}", (
                f"{head} · real net <b style='color:{rcol}'>{real}</b>")
        unavailable = f"REAL PREMIUM · {ba} · real premium unavailable"
        return 'n/a', unavailable, unavailable

    live_rows, closed_rows, real_nets, first_prem_plain, first_prem_html = [], [], [], None, None
    for s in signals[::-1]:
        o = s['option']
        is_live = s.get('status', 'LIVE') == 'LIVE'
        state = 'LIVE' if is_live else 'CLOSED'
        pnl = s.get('live_pnl_rs', 0.0) if is_live else s.get('realized_pnl_rs', 0.0)
        pts = s.get('live_pts', 0.0) if is_live else s.get('realized_pts', 0.0)
        pcol = UP if pnl >= 0 else DOWN
        real_rs, prem_detail, prem_html = premium_of(s)
        if real_rs != 'n/a':
            real_nets.append(s['premium']['real_net_rs'])
            rcol = UP if s['premium']['real_net_rs'] >= 0 else DOWN
            rcol_attr = f' style="color:{rcol}"'
            real_cell = f'<span style="color:{rcol}">{real_rs}</span>'
            if first_prem_plain is None:
                first_prem_plain, first_prem_html = prem_detail, prem_html
        else:
            rcol_attr = ''
            real_cell = '<span class="muted">n/a</span>'
        sym = esc(s['symbol'])
        bo = esc(s['t_breakout'])
        tf = esc(s.get('tf', '1m'))
        kind = esc(s['kind'])
        grade = esc(s['grade'])
        t_ist = esc(hdt(pd.Timestamp(s['t_breakout'])).split(', ')[-1])
        label = f"{sym} {tf} · {kind} {grade} · {t_ist}"
        opt = f"{esc(o['type'])} {o['strike']:.0f}"
        exit_val = s.get('spot_now', 0.0) if is_live else s.get('exit_price', s.get('spot_now', 0.0))
        note = (f"{s.get('hits', '')} · {s.get('exit_reason', '')}".strip(' ·')
                if is_live else s.get('exit_reason', ''))
        badge = ("<span class='badge live'>LIVE</span>" if is_live
                 else "<span class='badge closed'>CLOSED</span>")
        row = (
            f'<tr class="card {"is-live" if is_live else "is-closed"}" data-symbol="{sym}" '
            f'data-breakout="{bo}" data-status="{state}" data-label="{esc(label)}" '
            f'data-premium="{esc(prem_detail)}" title="{esc(note)}" '
            f"onclick=\"selectTrade('{sym}','{bo}',this)\">"
            f'<td class="c">{badge}</td>'
            f'<td class="t">{t_ist}</td>'
            f'<td>{sym} {tf}</td>'
            f'<td>{kind} · {grade}</td>'
            f'<td title="lot {o["lot"]} · {esc(o.get("moneyness", ""))}">{opt}</td>'
            f'<td class="n">{s["spot"]:.2f}</td>'
            f'<td class="n stop">{s["stop"]:.2f}</td>'
            f'<td class="n">{s["partial"]:.2f}</td>'
            f'<td class="n">{s["runner"]:.2f}</td>'
            f'<td class="n" title="{"MARK" if is_live else "EXIT"}">{exit_val:.2f}</td>'
            f'<td class="n" style="color:{pcol}">{pts:+.1f}</td>'
            f'<td class="n" style="color:{pcol}">{signed_rs(pnl)}</td>'
            f'<td class="n"{rcol_attr} title="{esc(prem_detail)}">{real_cell}</td>'
            f'</tr>'
        )
        (live_rows if is_live else closed_rows).append(row)

    proxy_net = sum((s.get('live_pnl_rs', 0.0) if s.get('status', 'LIVE') == 'LIVE'
                     else s.get('realized_pnl_rs', 0.0)) for s in signals)
    proxy_col = UP if proxy_net >= 0 else DOWN
    if real_nets:
        real_sum = sum(real_nets)
        real_agg = (f'REAL NET <b style="color:{UP if real_sum >= 0 else DOWN}">'
                    f'{signed_rs(real_sum)}</b> · {len(real_nets)} LOGGED')
    else:
        real_agg = 'REAL PREMIUM UNAVAILABLE'
    base_plain = first_prem_plain or 'REAL PREMIUM · real bid/ask unavailable · real premium unavailable'
    base_prem = first_prem_html or base_plain
    now = datetime.now(IST)
    session_open = (now.weekday() < 5
                    and pd.Timestamp('09:15').time() <= now.time() < pd.Timestamp('15:30').time())
    default_sym = esc(signals[0]['symbol'] if signals else 'NIFTY')
    table_body = (
        f'<tbody><tr class="group"><td colspan="13">LIVE · active positions ({len(live_rows)})</td></tr>'
        + ''.join(live_rows)
        + '</tbody>'
        + f'<tbody><tr class="group"><td colspan="13">CLOSED · today ({len(closed_rows)})</td></tr>'
        + ''.join(closed_rows)
        + '</tbody>'
    )
    css = '''
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:#0b0e14;color:#e8e8e8;font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-variant-numeric:tabular-nums;overflow:hidden}
.app{display:flex;flex-direction:column;height:100vh}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:44px;padding:0 16px;background:#13161c;border-bottom:1px solid #2c313b;flex:0 0 auto}
.brand{display:flex;align-items:center;gap:12px;white-space:nowrap}
.title{font-size:14px;font-weight:650;letter-spacing:.2px;color:#e8e8e8}
.tag{font-size:12px;color:#9ba3af;border-left:1px solid #2c313b;padding-left:12px}
.meta{display:flex;align-items:center;white-space:nowrap}
.kv{display:flex;align-items:center;gap:6px;padding:0 12px;border-left:1px solid #2c313b;color:#9ba3af}
.kv:first-child{border-left:0;padding-left:0}
.kv b{font-weight:600;color:#e8e8e8}
.dot{display:inline-block;width:6px;height:6px;border-radius:2px;background:#4ade80}
.dot.closed{background:#9ba3af}
.panes{display:flex;flex:1;min-height:0}
.pane{display:flex;flex-direction:column;min-height:0;min-width:0}
.pane-chart{flex:0 0 36%;background:#0b0e14}
.pane-ledger{flex:1 1 64%;background:#0b0e14;border-left:1px solid #2c313b}
.pane-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:40px;padding:0 16px;border-bottom:1px solid #2c313b;background:#13161c;flex:0 0 auto}
.pane-title{font-size:12px;font-weight:650;letter-spacing:.6px;color:#e8e8e8}
.hd-info{font-size:12px;color:#9ba3af;display:flex;align-items:center;gap:12px;white-space:nowrap}
.seg{display:flex;align-items:center}
button{font-family:inherit;font-size:12px;line-height:1.4;color:#c9d0d9;background:transparent;border:1px solid #2c313b;border-radius:4px;padding:4px 10px;cursor:pointer}
button:hover{color:#e8e8e8;background:#1f242d}
button.sym{border-radius:0;border-right:0}
button.sym:first-child{border-radius:4px 0 0 4px}
button.sym:last-child{border-radius:0 4px 4px 0;border-right:1px solid #2c313b}
button.sym.active{background:#1f242d;color:#e8e8e8;border-bottom:2px solid #38bdf8}
button.clr{padding:4px 8px}
.legend{display:flex;align-items:center;gap:6px;color:#9ba3af}
.sw{display:inline-block;width:8px;height:8px;border-radius:2px}
.chart-meta{display:flex;justify-content:space-between;gap:8px;padding:8px 16px;border-bottom:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto}
#lc-chart{flex:1 1 auto;min-height:0;width:100%}
.chart-foot{padding:8px 16px;border-top:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.table-wrap{flex:1 1 auto;min-height:0;overflow:auto}
table.ledger{border-collapse:collapse;width:100%;min-width:996px;font-size:12px}
table.ledger thead th{position:sticky;top:0;z-index:2;background:#13161c;color:#9ba3af;font-weight:600;font-size:12px;text-align:left;padding:8px;border-bottom:1px solid #2c313b;white-space:nowrap}
table.ledger td{padding:8px;white-space:nowrap;border-bottom:1px solid #1e232c;color:#e8e8e8}
table.ledger tr.card{cursor:pointer}
table.ledger tr.card:hover td{background:#1a1f28}
table.ledger tr.card.active td{background:#172532}
table.ledger tr.card.active td:first-child{border-left:2px solid #38bdf8}
table.ledger tr.group td{background:#13161c;color:#9ba3af;font-weight:600;letter-spacing:.4px;padding:8px;border-bottom:1px solid #2c313b}
table.ledger thead th.c,table.ledger td.c{text-align:center}
table.ledger thead th.n,table.ledger td.n{text-align:right;font-variant-numeric:tabular-nums}
td.t{font-variant-numeric:tabular-nums;color:#c9d0d9}
td.stop{color:#fb7185}
.muted{color:#9ba3af}
.badge{display:inline-block;font-size:12px;font-weight:600;line-height:16px;padding:1px 6px;border-radius:4px;letter-spacing:.3px}
.badge.live{color:#38bdf8;background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.35)}
.badge.closed{color:#c9d0d9;background:#1f242d;border:1px solid #2c313b}
.ledger-foot{flex:0 0 auto;padding:8px 16px;border-top:1px solid #2c313b;background:#13161c;color:#9ba3af;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
'''
    HTML_OUT.write_text(f'''<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>NIFTY / SENSEX W/M — trade terminal</title>
<style>{css}</style></head><body>
<div class="app">
<header class="topbar">
  <div class="brand"><span class="title">NIFTY / SENSEX · W/M → ITM CE / PE</span><span class="tag">ADVISORY · NO ORDERS</span></div>
  <div class="meta">
    <span class="kv"><i class="dot {'open' if session_open else 'closed'}"></i>{'SESSION OPEN' if session_open else 'SESSION CLOSED'}</span>
    <span class="kv">FEED <b>{html.escape(status.get('feed', 'standby'))}</b></span>
    <span class="kv">{html.escape(hdt(now))}</span>
    <span class="kv">DAY PROXY <b style="color:{proxy_col}">{signed_rs(proxy_net)}</b> · Δ0.70 proxy</span>
    <span class="kv">{real_agg}</span>
  </div>
</header>
<main class="panes">
  <section class="pane pane-chart">
    <div class="pane-hd">
      <div class="seg">
        <button class="sym" data-sym="NIFTY" onclick="loadSym('NIFTY')">NIFTY</button>
        <button class="sym" data-sym="SENSEX" onclick="loadSym('SENSEX')">SENSEX</button>
      </div>
      <div class="hd-info"><span class="legend"><i class="sw" style="background:#4ade80"></i>UP <i class="sw" style="background:#fb7185"></i>DOWN <i class="sw" style="background:#38bdf8"></i>ENTRY <i class="sw" style="background:#fb7185"></i>STOP</span><button class="clr" onclick="clearTrade()">ALL MARKERS</button></div>
    </div>
    <div class="chart-meta"><span id="sel-label">ALL TRADES · latest signal markers</span><span>5m CANDLES · IST · LIVE / CLOSED MARKERS</span></div>
    <div id="lc-chart"></div>
    <div class="chart-foot">CLICK A LEDGER ROW TO ISOLATE ITS ENTRY / EXIT MARKERS · REFRESHES 60S</div>
  </section>
  <section class="pane pane-ledger">
    <div class="pane-hd"><span class="pane-title">TRADE LEDGER</span><span class="hd-info">{len(signals)} TRADES · {len(live_rows)} LIVE / {len(closed_rows)} CLOSED · CLICK ROW TO FILTER CHART</span></div>
    <div class="table-wrap">
      <table class="ledger">
        <thead><tr>
          <th class="c">Status</th><th>Time (IST)</th><th>Symbol · TF</th><th>Setup</th><th>Option</th>
          <th class="n">Entry</th><th class="n">Stop</th><th class="n">0.5R</th><th class="n">1.5R</th>
          <th class="n">Exit</th><th class="n">Pts</th><th class="n">Proxy ₹</th><th class="n">Real ₹</th>
        </tr></thead>
        {table_body}
      </table>
    </div>
    <div class="ledger-foot" id="prem-line">{base_prem}</div>
  </section>
</main>
</div>
<script src="lc.js"></script>
<script>
var basePrem = {json.dumps(base_plain, ensure_ascii=False)};
var defaultSym = '{default_sym}';
var chart = LightweightCharts.createChart('lc-chart', {{
  autoSize: true,
  layout: {{ background: {{ color: '#0b0e14' }}, textColor: '#9ba3af', fontFamily: 'system-ui, sans-serif', fontSize: 12 }},
  grid: {{ vertLines: {{ color: '#1e232c' }}, horzLines: {{ color: '#1e232c' }} }},
  crosshair: {{ vertLine: {{ color: '#4b5563' }}, horzLine: {{ color: '#4b5563' }} }},
  rightPriceScale: {{ borderColor: '#2c313b' }},
  timeScale: {{ borderColor: '#2c313b', timeVisible: false, secondsVisible: false, rightOffset: 16 }},
  localization: {{ timeFormatter: v => new Date(v * 1000).toLocaleString('en-IN', {{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }}) + ' IST' }}
}});
var series = chart.addSeries(LightweightCharts.CandlestickSeries, {{ upColor: '#4ade80', downColor: '#fb7185', borderVisible: false, wickUpColor: '#4ade80', wickDownColor: '#fb7185' }});
var mk = null, selSym = null, selBo = null;
function syncSymButtons(sym) {{
  document.querySelectorAll('button.sym').forEach(b => b.classList.toggle('active', b.dataset.sym === sym));
}}
function selectTrade(sym, bo, el) {{
  selSym = sym; selBo = bo;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('sel-label').textContent = 'SELECTED · ' + (el.dataset.label || bo);
  document.getElementById('prem-line').textContent = el.dataset.premium || basePrem;
  syncSymButtons(sym);
  loadSym(sym);
}}
function clearTrade() {{
  selBo = null;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  document.getElementById('sel-label').textContent = 'ALL TRADES · latest signal markers';
  document.getElementById('prem-line').textContent = basePrem;
  loadSym(selSym || defaultSym);
}}
function loadSym(sym) {{
  selSym = sym; syncSymButtons(sym);
  fetch('live_data/' + sym + '.json').then(r => r.json()).then(d => {{
    series.setData(d.candles);
    var sigs = d.signals || [];
    var s = sigs.find(x => x.t_breakout === selBo) || sigs[sigs.length - 1];
    var markers = s ? (s.markers || []) : [];
    if (mk) mk.setMarkers(markers); else mk = LightweightCharts.createSeriesMarkers(series, markers);
    var n = d.candles ? d.candles.length : 1;
    chart.timeScale().setVisibleLogicalRange({{ from: -Math.ceil(n * 0.03), to: n + Math.ceil(n * 0.40) }});
  }});
}}
loadSym(defaultSym);
</script></body></html>''', encoding='utf-8')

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
    """Compact, monospace-aligned, Markdown-safe IST alert for a new W/M signal."""
    import re

    def md(value) -> str:
        return re.sub(r'([_*\[\]`])', r'\\\1', str(value))

    def num(value, digits: int = 2) -> str:
        f = _num(value)
        return f"{f:.{digits}f}" if f is not None else 'n/a'

    o = s['option']
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else {}
    entry = prem.get('entry') if isinstance(prem.get('entry'), dict) else None

    q_tier = s.get('quality_tier') or s.get('quality_grade') or s.get('tier')
    q_score = _num(s.get('quality_score'))
    if q_score is None:
        q_score = _num(s.get('score'))
    q_bits = []
    if q_tier:
        q_bits.append(md(q_tier).strip())
    if q_score is not None:
        q_bits.append(f"{q_score:.0f}/100")
    quality = f" ({' '.join(q_bits)})" if q_bits else ''
    header = (f"{md(s['kind'])} SIGNAL · {md(s['symbol'])} {md(s.get('tf', '1m'))} · "
              f"{md(s['grade'])}{quality}")
    second = (f"{md(hdt(pd.Timestamp(s['t_breakout'])))} · "
              f"{md(s.get('source') or 'n/a')} · ADVISORY, NO ORDERS")

    moneyness = str(o.get('moneyness') or 'n/a')
    mm = re.search(r'(\d+)\s*step', moneyness, re.I)
    mside = 'ITM' if 'ITM' in moneyness.upper() else ('OTM' if 'OTM' in moneyness.upper() else '')
    if mm and mside:
        moneyness = f"{mm.group(1)}-step {mside}"
    expiry = str(entry.get('expiry') or 'n/a') if entry else 'n/a'
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', expiry):
        expiry = pd.Timestamp(expiry).strftime('%d %b %Y')
    strike = _num(o.get('strike'))
    contract = (f"{md(o['type'])} {'n/a' if strike is None else f'{strike:.0f}'} "
                f"× {md(o.get('lot', 'n/a'))} · {md(moneyness)} · exp {md(expiry)}")
    levels = (f"ENTRY {num(s.get('spot'))}   STOP {num(s.get('stop'))}   "
              f"0.5R {num(s.get('partial'))}   1.5R {num(s.get('runner'))}")

    ask, bid = (_num(entry.get('ask')), _num(entry.get('bid'))) if entry else (None, None)
    if ask is not None and bid is not None:
        oi = _num(entry.get('oi'))
        oi_str = f"{oi / 1e5:.1f}L" if oi is not None else 'n/a'
        book = [f"REAL ASK/BID ₹{ask:.2f}/{bid:.2f}",
                f"Δ {num(entry.get('delta'))}",
                f"IV {num(entry.get('iv'), 1)}",
                f"OI {oi_str}"]
        if entry.get('ts_ist'):
            book.append(md(entry['ts_ist']))
        real_line = ' · '.join(book)
    else:
        real_line = 'REAL PREMIUM UNAVAILABLE'

    sr = s.get('sr') if isinstance(s.get('sr'), dict) else {}
    sr_parts = []
    fvg = s.get('fvg')
    if isinstance(fvg, dict):
        lo, hi = _num(fvg.get('edge_lo')), _num(fvg.get('edge_hi'))
        if lo is not None and hi is not None:
            direction = str(fvg.get('dir') or fvg.get('direction') or '').upper()
            tag = f"{direction} " if direction in ('BULL', 'BEAR') else ''
            sr_parts.append(f"{tag}FVG {lo:.2f}-{hi:.2f}")
    elif isinstance(fvg, (list, tuple)) and len(fvg) == 2:
        lo, hi = _num(fvg[0]), _num(fvg[1])
        if lo is not None and hi is not None:
            sr_parts.append(f"FVG {lo:.2f}-{hi:.2f}")
    elif isinstance(fvg, str) and fvg.strip():
        sr_parts.append(md(fvg.strip()))

    pivot = _num(s.get('pivot'))
    if pivot is None:
        pivot = _num(sr.get('P') or sr.get('pivot'))
    pdh, pdl = _num(s.get('pdh')), _num(s.get('pdl'))
    if pdh is None:
        pdh = _num(sr.get('PDH'))
    if pdl is None:
        pdl = _num(sr.get('PDL'))
    for lvl in (s.get('sr_levels') or s.get('levels') or []):
        if not isinstance(lvl, dict):
            continue
        name = str(lvl.get('name') or '').upper()
        price = _num(lvl.get('price'))
        if name == 'P' and pivot is None:
            pivot = price
        elif name == 'PDH' and pdh is None:
            pdh = price
        elif name == 'PDL' and pdl is None:
            pdl = price
    if pivot is not None:
        sr_parts.append(f"P {pivot:.2f}")
    if pdh is not None and pdl is not None:
        sr_parts.append(f"PDH/PDL {pdh:.2f}/{pdl:.2f}")
    elif pdh is not None:
        sr_parts.append(f"PDH {pdh:.2f}")
    elif pdl is not None:
        sr_parts.append(f"PDL {pdl:.2f}")

    proxy = _num(s.get('live_pnl_rs'))
    if proxy is None:
        proxy = _num(s.get('realized_pnl_rs'))
    proxy_str = f"₹{proxy:+,.0f}" if proxy is not None else 'n/a'
    footer = f"PROXY {proxy_str} (Δ0.70 index-pt, costs deducted) | REAL PREMIUM P&L at exit"

    lines = [header, second, '', contract, levels, real_line]
    if sr_parts:
        lines.append('S/R ' + ' · '.join(sr_parts))
    lines.append(footer)
    text = '\n'.join(lines)
    if len(text) <= 900:
        return text
    fallback = ' · '.join([header, second, contract, levels, real_line, footer])
    return fallback[:900].rstrip('\\')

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
