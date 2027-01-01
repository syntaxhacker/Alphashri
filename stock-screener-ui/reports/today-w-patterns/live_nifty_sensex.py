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
import importlib.util
import html
from urllib.parse import quote
import json
import logging
import math
import os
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
from trading.telegram_notifier import send_alert, send_chart_photo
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
# User-facing setup labels: avoid confusion between the GOLD grade and the gold symbol.
SETUP_LABELS = {'PLATINUM': 'A+', 'GOLD': 'A', 'STANDARD': 'B', 'WEAK': 'C',
                'FAILED': 'D', 'REJECT': 'D', 'A+': 'A+', 'A': 'A', 'B': 'B', 'C': 'C', 'D': 'D'}
def setup_label(grade) -> str:
    return SETUP_LABELS.get(str(grade or '').upper(), str(grade or ''))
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


def choose_cheapest_entry(s: dict, quotes: dict):
    """Pick the lowest real ask among liquid, directional strikes near ATM.

    Falls back to the nearest ITM strike when no quote satisfies liquidity,
    spread or delta bounds. Returns the chosen ask leg for the signal premium.
    """
    base = s.get('option') or {}
    typ, step = base.get('type'), STEP.get(s['symbol'], 50.0)
    spot = float(s.get('spot') or 0.0)
    if not typ or spot <= 0 or not quotes:
        q = quotes.get((typ, base.get('strike'))) if quotes else None
        return _premium_leg(q, 'ask'), base
    atm = round(spot / step) * step
    candidates = []
    for k in range(-2, 3):
        strike = atm + k * step
        q = quotes.get((typ, strike))
        if not q:
            continue
        ask, bid = _num(q.get('ask')), _num(q.get('bid'))
        delta, oi, vol = _num(q.get('delta')), _num(q.get('oi')), _num(q.get('volume'))
        if not ask or not bid or ask <= 0 or bid <= 0:
            continue
        if (ask - bid) > 0.02 * ask:
            continue
        if delta is None or not (0.40 <= abs(delta) <= 0.70):
            continue
        if (oi or 0) < 50_000 or (vol or 0) < 5_000:
            continue
        candidates.append((ask, strike, q))
    if candidates:
        _, strike, q = min(candidates, key=lambda c: c[0])
        chosen = dict(base)
        chosen.update(strike=strike, selection='cheapest_eligible_ask',
                      candidates_considered=len(candidates))
        return _premium_leg(q, 'ask'), chosen
    q = quotes.get((typ, base.get('strike')))
    return _premium_leg(q, 'ask'), base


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


def _parse_ts_ist(v):
    if not v or not isinstance(v, str):
        return None
    text = v.strip()
    if text.endswith(' IST'):
        text = text[:-4].strip()
    try:
        ts = pd.Timestamp(text)
        return ts.tz_localize(IST) if ts.tz is None else ts.tz_convert(IST)
    except (ValueError, TypeError):
        return None


def premium_is_causal(s: dict) -> bool:
    """A premium is causal only when stamped within 2 min of the signal's breakout."""
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
    entry = prem.get('entry') if isinstance(prem, dict) else None
    if not entry:
        return True
    if entry.get('entry_basis') == 'first_live_observation':
        return _parse_ts_ist(entry.get('ts_ist')) is not None
    entry_ts, bo_ts = _parse_ts_ist(entry.get('ts_ist')), _parse_ts_ist(s.get('t_breakout'))
    return bool(entry_ts and bo_ts and entry_ts <= bo_ts + pd.Timedelta(minutes=2))


def empty_premium() -> dict:
    return {'entry': None, 'exit': None, 'real_net_rs': None, 'best_bid': None,
            'margin_used_rs': None, 'costs_rs': None, 'gross_rs': None, 'roi_pct': None,
            'ltp_basis': None, 'entry_ltp': None, 'exit_ltp': None,
            'ltp_gross_rs': None, 'ltp_costs_rs': None, 'ltp_net_rs': None,
            'ltp_roi_pct': None, 'ltp_entry_ts_ist': None, 'ltp_exit_ts_ist': None}


def premium_exit_is_causal(s: dict, d: pd.DataFrame) -> bool:
    """Reject exit bids stamped after the causal stop/target trigger bar."""
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
    if not prem or not prem.get('entry') or not prem.get('exit'):
        return True
    exit_ts = _parse_ts_ist(prem['exit'].get('ts_ist'))
    if exit_ts is None:
        return False
    if s.get('status') != 'CLOSED' or s.get('exit_reason') not in ('STOP', 'TARGET 1R'):
        return exit_ts <= d.index[-1] + pd.Timedelta(minutes=2)
    dirn = 1 if s['kind'] == 'W' else -1
    start = int(d.index.searchsorted(pd.Timestamp(s['entry_t']), side='left')) if s.get('entry_t') else 0
    for ts, r in d.iloc[start:].iterrows():
        if ts.time() >= pd.Timestamp('15:25').time():
            break
        hi, lo = float(r['high']), float(r['low'])
        if (lo <= s['stop']) if dirn == 1 else (hi >= s['stop']):
            return exit_ts <= ts + pd.Timedelta(minutes=2)
        if (hi >= s['target']) if dirn == 1 else (lo <= s['target']):
            return exit_ts <= ts + pd.Timedelta(minutes=2)
    return exit_ts <= d.index[-1] + pd.Timedelta(minutes=2)


def normalize_premium_accounting(s: dict) -> None:
    """Derive accounting fields for causal real premiums saved before they existed."""
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
    if not isinstance(prem, dict) or not prem.get('entry') or not prem.get('exit'):
        return
    if prem.get('margin_used_rs') is not None:
        return
    entry, exit_leg = prem['entry'], prem['exit']
    if entry.get('instrument_key') and entry.get('instrument_key') != exit_leg.get('instrument_key'):
        return
    ask, bid = _num(entry.get('ask')), _num(exit_leg.get('fill'))
    if ask is None or bid is None or ask <= 0:
        return
    from backtest.costs import calculate_trading_costs
    lot = s['option']['lot']
    margin = round(ask * lot, 2)
    gross = round((bid - ask) * lot, 2)
    costs = round(calculate_trading_costs(ask, bid, lot)['total_costs'], 2)
    net = round(gross - costs, 1)
    prem.update(margin_used_rs=margin, gross_rs=gross, costs_rs=costs,
                real_net_rs=net, roi_pct=round(net / margin * 100, 2))


def clear_real_premium(prem: dict) -> None:
    prem.update({'exit': None, 'real_net_rs': None, 'best_bid': None,
                 'best_bid_ts_ist': None, 'best_bid_leg': None,
                 'margin_used_rs': None, 'costs_rs': None, 'gross_rs': None,
                 'roi_pct': None, 'ltp_basis': None, 'entry_ltp': None,
                 'exit_ltp': None, 'ltp_gross_rs': None, 'ltp_costs_rs': None,
                 'ltp_net_rs': None, 'ltp_roi_pct': None,
                 'ltp_entry_ts_ist': None, 'ltp_exit_ts_ist': None})


def update_real_premium(s: dict, quotes: dict, cost_fn) -> None:
    """Track the highest real bid seen while LIVE, on the same option contract only."""
    prem = s.get('premium')
    if not isinstance(prem, dict) or not prem.get('entry'):
        return
    entry = prem['entry']
    entry_ik, entry_ask = entry.get('instrument_key'), entry.get('ask')
    q = quotes.get((s['option']['type'], s['option']['strike']))
    q_ik = (q or {}).get('instrument_key')
    if q is None or (entry_ik or q_ik) and entry_ik != q_ik:
        clear_real_premium(prem)
        return
    # Post-close quotes are never used: exit reflects the best bid seen while LIVE.
    if s.get('status') != 'LIVE':
        return
    now_bid = _premium_leg(q, 'bid')
    if now_bid is None or entry_ask is None or entry_ask <= 0:
        clear_real_premium(prem)
        return
    best = max(_num(prem.get('best_bid')) or 0.0, float(now_bid['fill']))
    prem['best_bid'] = round(best, 2)
    if best == float(now_bid['fill']):
        prem['best_bid_ts_ist'] = now_bid.get('ts_ist')
        prem['best_bid_leg'] = now_bid
    exit_leg = dict(prem.get('best_bid_leg') or now_bid)
    exit_leg['fill'] = best
    exit_leg['exit_bid_now'] = now_bid['fill']
    prem['exit'] = exit_leg
    lot = s['option']['lot']
    gross = round((best - entry_ask) * lot, 2)
    costs = round(cost_fn(entry_ask, best, lot)['total_costs'], 2)
    margin = round(entry_ask * lot, 2)
    net = round(gross - costs, 1)
    prem['margin_used_rs'] = margin
    prem['gross_rs'] = gross
    prem['costs_rs'] = costs
    prem['real_net_rs'] = net
    prem['roi_pct'] = round(net / margin * 100, 2) if margin > 0 else None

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
    # Entry + full-size 1:2 exits
    levels = [(s['spot'], '#ffffff', '--', 'ENTRY'),
              (s['stop'], '#fb7185', '--', 'STOP'),
              (s['target'], '#fde047', ':', 'TGT 1R')]
    for val, col, ls, label in levels:
        ax.axhline(val, color=col, ls=ls, lw=1.0, zorder=4)
        ax.text(len(w) - 0.5, val, f' {label} {val:.2f}', color=col, fontsize=7.5,
                va='bottom', ha='right', bbox=dict(fc='#13161c', ec='none', alpha=0.85), zorder=8)
    ylo, yhi = min(l.min(), s['stop'], s['target']) - (h.max() - h.min()) * 0.08, \
               max(h.max(), s['stop'], s['target']) + (h.max() - h.min()) * 0.08
    ax.set_ylim(ylo, yhi)
    ax.set_xlim(-0.8, len(w) + 0.8)
    ticks = np.linspace(0, len(w) - 1, 4).round().astype(int)
    ax.set_xticks(ticks)
    ax.set_xticklabels([hdt(frame.index[i0 + int(t)], short=True) for t in ticks],
                       rotation=12, ha='right')
    ax.tick_params(colors='#9ba3af', labelsize=8)
    ax.grid(color='#2c313b', lw=0.5, alpha=0.6)
    ax.set_title(f"{s['symbol']} {s['tf']} {s['kind']} {setup_label(s['grade'])} · {hdt(pd.Timestamp(s['t_breakout']))} · {s['option']['type']} {s['option']['strike']:.0f}",
                 color='#e8e8e8', fontsize=10.5, pad=8)
    fig.subplots_adjust(left=0.08, right=0.98, top=0.88, bottom=0.18)
    fname = f"{s['symbol']}_{s['tf']}_{s['kind']}_{s['t_breakout'][11:16].replace(':', '')}.png"
    fig.savefig(CHART_DIR / fname, facecolor='#0b0e14', bbox_inches='tight')
    plt.close(fig)
    return fname

def apply_fill_levels(s: dict, frame: pd.DataFrame, entry_idx: int) -> None:
    """Full-size 1:2 from the next-bar open fill: risk 0.5*depth, target 1*depth."""
    sig_spot = float(frame['open'].iloc[entry_idx])
    depth = float(s['depth'])
    dirn = 1 if s['kind'] == 'W' else -1
    r = 0.5 * depth
    s.pop('partial', None)
    s.pop('runner', None)
    s.update(spot=sig_spot, entry_idx=entry_idx,
             entry_t=frame.index[entry_idx].isoformat(),
             stop=sig_spot - dirn * r,
             target=sig_spot + dirn * 2 * r,
             option=itm_option(s['symbol'], sig_spot, s['kind']))

def classify_signal(s: dict, d: pd.DataFrame) -> None:
    """Realized outcome under full-size 1:2: stop = -0.5R, target = +1.0R."""
    from backtest.costs import calculate_trading_costs
    dirn = 1 if s['kind'] == 'W' else -1
    spot = float(d['close'].iloc[-1])
    stop_hit = target_hit = False
    if s.get('entry_t'):
        entry_ts = pd.Timestamp(s['entry_t'])
    else:
        pos = int(d.index.searchsorted(pd.Timestamp(s['t_breakout']), side='left'))
        entry_ts = d.index[min(pos + 1, len(d) - 1)]
    start = int(d.index.searchsorted(entry_ts, side='left'))
    exit_t = None
    for ts, r in d.iloc[start:].iterrows():
        if ts.time() >= pd.Timestamp('15:25').time():
            break
        hi, lo = float(r['high']), float(r['low'])
        # Stop wins when both levels are touched inside the same candle.
        if (lo <= s['stop']) if dirn == 1 else (hi >= s['stop']):
            stop_hit = True
            exit_t = ts.isoformat()
            break
        if (hi >= s['target']) if dirn == 1 else (lo <= s['target']):
            target_hit = True
            exit_t = ts.isoformat()
            break
    exit_price = None
    if stop_hit:
        status, reason = 'CLOSED', 'STOP'
        pts = -0.5 * s['depth']
        exit_price = s['stop']
    elif target_hit:
        status, reason = 'CLOSED', 'TARGET 1R'
        pts = 1.0 * s['depth']
        exit_price = s['target']
    elif d.index[-1] - pd.Timestamp(s['t_breakout']) > pd.Timedelta(minutes=60):
        status, reason = 'CLOSED', 'TIME EXIT 60m'
        pts = dirn * (spot - s['spot'])
        exit_price = spot
        exit_t = d.index[-1].isoformat()
    else:
        status, reason = 'LIVE', 'open'
        pts = 0.0
    prem = max(abs(s['spot'] - s['option']['strike']), 0.05 * STEP[s['symbol']]) + 0.003 * s['spot']
    costs = calculate_trading_costs(prem, max(0.05, prem + pts * 0.70),
                                    s['option']['lot'])['total_costs']
    realized_r = round(pts / s['depth'], 2) if s.get('depth') else 0.0
    s.update(status=status, exit_reason=reason, exit_price=exit_price,
             exit_t=exit_t if status == 'CLOSED' else None,
             realized_pts=round(pts, 2), r_mult=realized_r if status == 'CLOSED' else s.get('r_mult', 0.0),
             realized_pnl_rs=round(pts * 0.70 * s['option']['lot'] - costs, 1))

def render_html(signals: list[dict], status: dict, charts: dict[str, str]) -> None:
    """Render the dense broker-terminal candle pane + trade ledger table."""
    UP, DOWN, FLAT = '#4ade80', '#fb7185', '#9ba3af'

    def esc(v) -> str:
        return html.escape(str(v), quote=True)

    def signed_rs(v: float) -> str:
        return f"₹{v:+,.0f}"

    def fmt_rs(v, signed: bool = False) -> str:
        f = _num(v)
        if f is None:
            return '—'
        return f"₹{f:+,.0f}" if signed else f"₹{f:,.0f}"

    def fmt_roi(v) -> str:
        f = _num(v)
        return f"{f:+.2f}%" if f is not None else '—'

    def fmt_r(v) -> str:
        f = _num(v)
        return f"{f:+.2f}" if f is not None else '—'

    def rs_2(v) -> str:
        f = _num(v)
        return f"₹{f:,.2f}" if f is not None else ''

    def short_ts(v) -> str:
        text = str(v or '')
        return text.split(',', 1)[1].strip() if ',' in text else text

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
                    f" → exit bid ₹{exit_p['fill']:.2f} · margin {fmt_rs(prem.get('margin_used_rs'))}"
                    f" · costs {fmt_rs(prem.get('costs_rs'))}"
                    f" · gross {fmt_rs(prem.get('gross_rs'), signed=True)}"
                    f" · ROI {fmt_roi(prem.get('roi_pct'))}")
            return real, f"{head} · real net {real}", (
                f"{head} · real net <b style='color:{rcol}'>{real}</b>")
        unavailable = f"REAL PREMIUM UNAVAILABLE · {ba} · real premium unavailable"
        return 'n/a', unavailable, unavailable

    def ltp_detail(s: dict) -> str:
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        if not prem or prem.get('ltp_net_rs') is None:
            return ''
        return (f"V3 LTP ₹{prem['entry_ltp']:.2f} → ₹{prem['exit_ltp']:.2f}"
                f" · gross {fmt_rs(prem['ltp_gross_rs'], signed=True)}"
                f" · costs {fmt_rs(prem['ltp_costs_rs'])}"
                f" · net {fmt_rs(prem['ltp_net_rs'], signed=True)}"
                f" · ROI {fmt_roi(prem['ltp_roi_pct'])} · upstox_v3_option_ohlc")

    live_rows, closed_rows, real_nets, margins, costs_list, ltp_nets = [], [], [], [], [], []
    first_prem_plain, first_prem_html = None, None
    for s in signals[::-1]:
        o = s['option']
        is_live = s.get('status', 'LIVE') == 'LIVE'
        state = 'LIVE' if is_live else 'CLOSED'
        pts = s.get('live_pts', 0.0) if is_live else s.get('realized_pts', 0.0)
        pcol = UP if pts >= 0 else DOWN
        real_rs, prem_detail, prem_html = premium_of(s)
        if real_rs != 'n/a':
            real_nets.append(s['premium']['real_net_rs'])
            margins.append(s['premium'].get('margin_used_rs') or 0.0)
            costs_list.append(s['premium'].get('costs_rs') or 0.0)
            rcol = UP if s['premium']['real_net_rs'] >= 0 else DOWN
            rcol_attr = f' style="color:{rcol}"'
            real_cell = f'<span style="color:{rcol}">{real_rs}</span>'
            roi_cell = f'<span style="color:{rcol}">{fmt_roi(s["premium"].get("roi_pct"))}</span>'
            if first_prem_plain is None:
                first_prem_plain, first_prem_html = prem_detail, prem_html
        else:
            rcol_attr = ''
            real_cell = '<span class="muted">n/a</span>'
            roi_cell = '<span class="muted">n/a</span>'
        ltp_note = ltp_detail(s)
        ltp_v = _num((s.get('premium') or {}).get('ltp_net_rs') if isinstance(s.get('premium'), dict) else None)
        if ltp_v is not None:
            ltp_nets.append(ltp_v)
            lcol = UP if ltp_v >= 0 else DOWN
            ltp_cell = f'<span style="color:{lcol}">{fmt_rs(ltp_v, signed=True)}</span>'
        else:
            lcol, ltp_cell = '', '<span class="muted">n/a</span>'
        ltp_attr = f' style="color:{lcol}"' if lcol else ''
        sym = esc(s['symbol'])
        bo = esc(s['t_breakout'])
        tf = esc(s.get('tf', '1m'))
        kind = esc(s['kind'])
        grade = esc(setup_label(s['grade']))
        t_ist = esc(hdt(pd.Timestamp(s['t_breakout'])).split(', ')[-1])
        label = f"{sym} {tf} · {kind} {grade} · {t_ist}"
        opt = f"{esc(o['type'])} {o['strike']:.0f}"
        exit_val = s.get('spot_now', 0.0) if is_live else s.get('exit_price', s.get('spot_now', 0.0))
        note = (f"{s.get('hits', '')} · {s.get('exit_reason', '')}".strip(' ·')
                if is_live else s.get('exit_reason', ''))
        badge = ("<span class='badge live'>LIVE</span>" if is_live
                 else "<span class='badge closed'>CLOSED</span>")
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else {}
        entry_p = prem.get('entry') if isinstance(prem.get('entry'), dict) else None
        exit_p = prem.get('exit') if isinstance(prem.get('exit'), dict) else None
        real_net_v = _num(prem.get('real_net_rs'))
        exit_ts_full = ((exit_p.get('ts_ist') if exit_p else None)
                        or prem.get('best_bid_ts_ist') or '')
        is_ltp = prem.get('ltp_basis') == 'upstox_v3_option_ohlc' and ltp_v is not None
        prem_attrs = (
            f'data-option="{esc(f"{opt} · lot {o["lot"]}")}" '
            f'data-pts="{pts:+.1f}" data-r="{fmt_r(s.get("r_mult"))}" '
            f'data-entry-ask="{esc(rs_2(entry_p.get("ask")) if entry_p else "")}" '
            f'data-entry-ts="{esc(short_ts(entry_p.get("ts_ist")) if entry_p else "")}" '
            f'data-entry-ts-ist="{esc(entry_p.get("ts_ist") or "") if entry_p else ""}" '
            f'data-exit-bid="{esc(rs_2(exit_p.get("fill")) if exit_p else "")}" '
            f'data-exit-bid-ts="{esc(short_ts(exit_p.get("ts_ist")) if exit_p else "")}" '
            f'data-exit-ts-ist="{esc(exit_ts_full)}" '
            f'data-best-bid="{esc(rs_2(prem.get("best_bid")))}" '
            f'data-real-net="{esc(signed_rs(real_net_v) if real_net_v is not None else "")}" '
            f'data-ltp-net="{esc(fmt_rs(prem.get("ltp_net_rs"), signed=True) if ltp_v is not None else "")}" '
            f'data-ltp-entry="{esc(rs_2(prem.get("entry_ltp")))}" '
            f'data-ltp-exit="{esc(rs_2(prem.get("exit_ltp")))}" '
            f'data-ltp-roi="{esc(fmt_roi(prem.get("ltp_roi_pct")) if ltp_v is not None else "")}" '
            f'data-ltp-detail="{esc(ltp_note)}" '
            f'data-entry-ltp="{esc(rs_2(prem.get("entry_ltp")) if is_ltp else "")}" '
            f'data-exit-ltp="{esc(rs_2(prem.get("exit_ltp")) if is_ltp else "")}" '
            f'data-entry-ltp-ts-ist="{esc(short_ts(prem.get("ltp_entry_ts_ist")) if is_ltp else "")}" '
            f'data-exit-ltp-ts-ist="{esc(short_ts(prem.get("ltp_exit_ts_ist")) if is_ltp else "")}" '
            f'data-ltp-net-rs="{esc(fmt_rs(prem.get("ltp_net_rs"), signed=True) if is_ltp else "")}" '
            f'data-ltp-roi-pct="{esc(fmt_roi(prem.get("ltp_roi_pct")) if is_ltp else "")}" '
            f'data-ltp-gross-rs="{esc(fmt_rs(prem.get("ltp_gross_rs"), signed=True) if is_ltp else "")}" '
            f'data-ltp-costs-rs="{esc(rs_2(prem.get("ltp_costs_rs")) if is_ltp else "")}" '
        )
        row = (
            f'<tr class="card {"is-live" if is_live else "is-closed"}" data-symbol="{sym}" '
            f'data-breakout="{bo}" data-status="{state}" data-label="{esc(label)}" '
            f'{prem_attrs}data-premium="{esc(prem_detail)}" title="{esc(note)}" '
            f"onclick=\"selectTrade('{sym}','{bo}',this)\">"
            f'<td class="c">{badge}</td>'
            f'<td class="t">{t_ist}</td>'
            f'<td>{sym} {tf}</td>'
            f'<td>{kind} · {grade}</td>'
            f'<td title="lot {o["lot"]} · {esc(o.get("moneyness", ""))}">{opt}</td>'
            f'<td class="n">{s["spot"]:.2f}</td>'
            f'<td class="n stop">{s["stop"]:.2f}</td>'
            f'<td class="n">{s["target"]:.2f}</td>'
            f'<td class="n" title="{"MARK" if is_live else "EXIT"}">{exit_val:.2f}</td>'
            f'<td class="n" style="color:{pcol}">{pts:+.1f}</td>'
            f'<td class="n" style="color:{pcol}">{fmt_r(s.get("r_mult"))}</td>'
            f'<td class="n">{fmt_rs(prem.get("margin_used_rs"))}</td>'
            f'<td class="n">{fmt_rs(prem.get("costs_rs"))}</td>'
            f'<td class="n">{fmt_rs(prem.get("gross_rs"), signed=True)}</td>'
            f'<td class="n"{rcol_attr} title="{esc(prem_detail)}">{real_cell}</td>'
            f'<td class="n"{rcol_attr} title="{esc(prem_detail)}">{roi_cell}</td>'
            f'<td class="n"{ltp_attr} title="{esc(ltp_note or "V3 LTP unavailable")}">{ltp_cell}</td>'
            f'</tr>'
        )
        (live_rows if is_live else closed_rows).append(row)

    ltp_agg = (f' · V3 LTP NET <b style="color:{UP if sum(ltp_nets) >= 0 else DOWN}">'
               f'{fmt_rs(sum(ltp_nets), signed=True)}</b> · {len(ltp_nets)} LTP')
    if real_nets:
        real_sum = sum(real_nets)
        real_agg = (f'REAL NET <b style="color:{UP if real_sum >= 0 else DOWN}">'
                    f'{signed_rs(real_sum)}</b> · MARGIN ₹{sum(margins):,.0f}'
                    f' · COSTS ₹{sum(costs_list):,.0f} · {len(real_nets)} TRADES' + ltp_agg)
    else:
        real_agg = 'REAL NET n/a · MARGIN n/a · COSTS n/a · 0 TRADES' + ltp_agg
    base_plain = first_prem_plain or 'REAL PREMIUM · real bid/ask unavailable · real premium unavailable'
    base_prem = first_prem_html or base_plain
    now = datetime.now(IST)
    session_open = (now.weekday() < 5
                    and pd.Timestamp('09:15').time() <= now.time() < pd.Timestamp('15:30').time())
    default_sym = esc(signals[0]['symbol'] if signals else 'NIFTY')
    table_body = (
        f'<tbody class="monitor-rows"><tr class="group"><td colspan="17">LIVE · active positions ({len(live_rows)})</td></tr>'
        + ''.join(live_rows)
        + '</tbody>'
        + f'<tbody class="monitor-rows"><tr class="group"><td colspan="17">CLOSED · today ({len(closed_rows)})</td></tr>'
        + ''.join(closed_rows)
        + '</tbody>'
        + '<tbody id="telegram-rows" style="display:none"></tbody>'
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
button.sym.active,button.tf.active,button.src.active{background:#1f242d;color:#e8e8e8;border-bottom:2px solid #38bdf8}
button.tf,button.src{border-radius:0;border-right:0;padding:4px 8px}
button.tf:first-child,button.src:first-child{border-radius:4px 0 0 4px}
button.tf:last-child,button.src:last-child{border-radius:0 4px 4px 0;border-right:1px solid #2c313b}
button.clr{padding:4px 8px}
.source-badge{color:#38bdf8;border-left:1px solid #2c313b;padding-left:12px}
a{color:#38bdf8;text-decoration:none}
a:hover{text-decoration:underline}
.legend{display:flex;align-items:center;gap:6px;color:#9ba3af}
.sw{display:inline-block;width:8px;height:8px;border-radius:2px}
.chart-meta{display:flex;justify-content:space-between;gap:8px;padding:8px 16px;border-bottom:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto}
#lc-chart{flex:1 1 auto;min-height:110px;width:100%}
.opt-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 16px;border-top:1px solid #2c313b;border-bottom:1px solid #1e232c;background:#13161c;color:#e8e8e8;font-size:12px;flex:0 0 auto;white-space:nowrap}
#lc-option{height:160px;flex:0 0 160px;width:100%}
.opt-empty{padding:8px 16px;border-top:1px solid #1e232c;background:#13161c;color:#9ba3af;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chart-foot{padding:8px 16px;border-top:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.table-wrap{flex:1 1 auto;min-height:0;overflow:auto}
table.ledger{border-collapse:collapse;width:100%;min-width:1420px;font-size:12px}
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
      <div class="hd-info"><span class="seg"><button class="tf" onclick="setTf('1m')">1m</button><button class="tf active" onclick="setTf('5m')">5m</button></span><span class="legend"><i class="sw" style="background:#4ade80"></i>UP <i class="sw" style="background:#fb7185"></i>DOWN <i class="sw" style="background:#38bdf8"></i>ENTRY <i class="sw" style="background:#fb7185"></i>STOP</span><button class="clr" onclick="clearTrade()">ALL MARKERS</button></div>
    </div>
    <div class="chart-meta"><span id="sel-label">ALL TRADES · latest signal markers</span><span><span id="tf-label">5m</span> CANDLES · IST · LIVE / CLOSED MARKERS</span></div>
    <div id="lc-chart"></div>
    <div class="opt-hd"><span id="opt-title">REAL OPTION PREMIUM · CE / PE · IST</span><span class="muted">BID / ASK · REAL CHAIN QUOTES ONLY</span></div>
    <div id="lc-option"></div>
    <div id="opt-empty" class="opt-empty">No recorded chain quotes for this strike — real option quote recording started today</div>
    <div class="chart-foot">CLICK A LEDGER ROW TO ISOLATE ITS ENTRY / EXIT MARKERS · REFRESHES 60S</div>
  </section>
  <section class="pane pane-ledger">
    <div class="pane-hd"><span class="pane-title">TRADE LEDGER</span><div class="hd-info"><span class="seg"><button class="src active" onclick="setLedgerSource('monitor')">Monitor</button><button class="src" onclick="setLedgerSource('telegram')">Telegram alerts</button></span><span id="source-badge" class="source-badge">Source: monitor</span><span>{len(signals)} TRADES · {len(live_rows)} LIVE / {len(closed_rows)} CLOSED · CLICK ROW TO FILTER CHART</span></div></div>
    <div class="table-wrap">
      <table class="ledger">
        <thead><tr>
          <th class="c">Status</th><th>Time (IST)</th><th>Symbol · TF</th><th>Setup</th><th>Option</th>
          <th class="n">Entry</th><th class="n">Stop</th><th class="n">Target (1R)</th>
          <th class="n">Exit</th><th class="n">Pts</th><th class="n">R</th>
          <th class="n">Margin ₹</th><th class="n">Costs ₹</th><th class="n">Gross ₹</th>
          <th class="n">Net ₹</th><th class="n">ROI %</th><th class="n">V3 LTP ₹</th>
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
var mk = null, selSym = null, selBo = null, selTf = '5m', ledgerSrc = 'monitor', telegramAlerts = null;
function escHtml(v) {{
  return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}}
function setLedgerSource(src) {{
  ledgerSrc = src;
  document.querySelectorAll('button.src').forEach(b => b.classList.toggle('active',
    (src === 'monitor' && b.textContent === 'Monitor') || (src === 'telegram' && b.textContent === 'Telegram alerts')));
  document.getElementById('source-badge').textContent = src === 'telegram' ? 'Source: telegram-wm-alerts' : 'Source: monitor';
  document.querySelectorAll('tbody.monitor-rows').forEach(t => t.style.display = src === 'monitor' ? '' : 'none');
  var tg = document.getElementById('telegram-rows');
  tg.style.display = src === 'telegram' ? '' : 'none';
  if (src === 'monitor') {{
    document.getElementById('prem-line').textContent = basePrem;
    loadSym(selSym || defaultSym);
    return;
  }}
  if (telegramAlerts) {{ renderTelegramRows(telegramAlerts); return; }}
  fetch('live_data/telegram_alerts.json').then(r => r.json()).then(d => {{
    telegramAlerts = d;
    if (ledgerSrc === 'telegram') renderTelegramRows(d);
  }}).catch(() => {{
    tg.innerHTML = '<tr class="group"><td colspan="17">Source: telegram-wm-alerts · unavailable</td></tr>';
  }});
}}
function n2(v) {{ return v == null ? '—' : Number(v).toFixed(2); }}
function rs0(v) {{ return v == null ? '—' : '₹' + Number(v).toLocaleString('en-IN', {{ maximumFractionDigits: 0 }}); }}
function roiS(v) {{ return v == null ? '—' : (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2) + '%'; }}
function renderTelegramRows(d) {{
  var all = d.alerts || [];
  var nLive = all.filter(a => a.status === 'LIVE').length;
  var nClosed = all.filter(a => a.status === 'CLOSED').length;
  var nWatch = all.length - nLive - nClosed;
  var out = '<tr class="group"><td colspan="17">Source: telegram-wm-alerts · '
    + nLive + ' LIVE / ' + nClosed + ' CLOSED / ' + nWatch + ' WATCH · ' + escHtml(d.generated_at_ist || '') + '</td></tr>';
  all.slice().reverse().forEach(function(a) {{
    var sym = escHtml(a.symbol || ''), tf = escHtml(a.tf || '');
    var dec = escHtml(a.decision_ts || ''), grade = escHtml(a.grade || '');
    var label = (a.symbol || '') + ' ' + (a.tf || '') + ' · ' + (a.kind || '') + ' ' + (a.grade || '') + ' · ' + (a.decision_label_ist || dec);
    var isPos = !!a.matched;
    var st = a.status || 'WATCH', live = st === 'LIVE';
    var pre = a.pre_ref ? escHtml(a.pre_ref) : '—';
    var neck = a.neckline != null ? Number(a.neckline).toFixed(2) : null;
    var chart = a.chart_path ? '<a href="' + escHtml(a.chart_path) + '" target="_blank">CHART</a>' : '—';
    var o = a.option || {{}}, p = (isPos && a.premium) ? a.premium : {{}};
    var ep = p.entry || {{}}, xp = p.exit || {{}};
    var pts = isPos ? (live ? a.live_pts : a.realized_pts) : null;
    var opt = isPos && o.type
      ? escHtml(o.type + ' ' + Number(o.strike).toFixed(0)) + ' · lot ' + (o.lot || '—')
        + (a.chart_path ? ' ' + chart : '')
      : (pre + (a.chart_path ? ' ' + chart : ''));
    var badge = isPos
      ? '<span class=\\'badge ' + (live ? 'live' : 'closed') + '\\'>' + (live ? 'LIVE' : 'CLOSED') + '</span>'
      : '<span class=\\'badge closed\\'>' + escHtml(st) + '</span>';
    var attrs = 'data-option="' + (isPos && o.type ? escHtml(o.type + ' ' + Number(o.strike).toFixed(0) + ' · lot ' + (o.lot || '—')) : '') + '" '
      + 'data-pts="' + (isPos && pts != null ? Number(pts).toFixed(1) : '') + '" '
      + 'data-r="' + (isPos && a.r_mult != null ? Number(a.r_mult).toFixed(2) : '') + '" '
      + 'data-entry-ask="' + (isPos && ep.ask != null ? n2(ep.ask) : '') + '" '
      + 'data-entry-ts="' + (isPos && ep.ask != null ? String(a['data-entry-ts-ist'] || '').split(', ').pop() : '') + '" '
      + 'data-entry-ts-ist="' + escHtml(isPos && a['data-entry-ts-ist'] ? a['data-entry-ts-ist'] : '') + '" '
      + 'data-exit-bid="' + (isPos && xp.fill != null ? n2(xp.fill) : '') + '" '
      + 'data-exit-bid-ts="' + (isPos && xp.fill != null ? String(a['data-exit-ts-ist'] || '').split(', ').pop() : '') + '" '
      + 'data-exit-ts-ist="' + escHtml(isPos && a['data-exit-ts-ist'] ? a['data-exit-ts-ist'] : '') + '" '
      + 'data-best-bid="' + (isPos && p.best_bid != null ? n2(p.best_bid) : '') + '" '
      + 'data-real-net="' + (isPos && p.real_net_rs != null ? rs0(p.real_net_rs) : '') + '" '
      + 'data-entry-ltp="' + (isPos && p.entry_ltp != null ? n2(p.entry_ltp) : '') + '" '
      + 'data-exit-ltp="' + (isPos && p.exit_ltp != null ? n2(p.exit_ltp) : '') + '" '
      + 'data-entry-ltp-ts-ist="' + (isPos && p.ltp_entry_ts_ist ? escHtml(String(p.ltp_entry_ts_ist).split(', ').pop()) : '') + '" '
      + 'data-exit-ltp-ts-ist="' + (isPos && p.ltp_exit_ts_ist ? escHtml(String(p.ltp_exit_ts_ist).split(', ').pop()) : '') + '" '
      + 'data-ltp-net-rs="' + (isPos && p.ltp_net_rs != null ? rs0(p.ltp_net_rs) : '') + '" '
      + 'data-ltp-roi-pct="' + (isPos && p.ltp_roi_pct != null ? roiS(p.ltp_roi_pct) : '') + '" '
      + 'data-ltp-gross-rs="' + (isPos && p.ltp_gross_rs != null ? rs0(p.ltp_gross_rs) : '') + '" '
      + 'data-ltp-costs-rs="' + (isPos && p.ltp_costs_rs != null ? n2(p.ltp_costs_rs) : '') + '" '
      + 'data-pre-ref="' + pre + '" '
      + 'data-decision-label="' + escHtml(a.decision_label_ist || dec) + '" '
      + 'data-alert-label="' + escHtml(a.alert_label_ist || a.alert_ts_ist || 'n/a') + '"';
    out += '<tr class="' + (isPos ? ('card ' + (live ? 'is-live' : 'is-closed')) : 'card is-closed') + '" '
      + 'data-symbol="' + sym + '" data-breakout="' + dec + '" data-label="' + escHtml(label) + '" '
      + attrs + ' title="alert ' + escHtml(a.alert_label_ist || a.alert_ts_ist || 'n/a') + '" '
      + 'onclick="selectTelegramRow(\\'' + sym + '\\',\\'' + dec + '\\',this)">'
      + '<td class="c">' + badge + '</td>'
      + '<td class="t">' + escHtml(a.decision_label_ist || dec) + '</td>'
      + '<td>' + sym + ' ' + tf + '</td>'
      + '<td>' + escHtml(a.kind || '') + ' · ' + grade + '</td>'
      + '<td>' + opt + '</td>'
      + '<td class="n">' + (isPos && a.entry != null ? n2(a.entry) : (neck ? 'NECK ' + neck : '—')) + '</td>'
      + '<td class="n">' + (isPos ? n2(a.stop) : '—') + '</td>'
      + '<td class="n">' + (isPos ? n2(a.target) : '—') + '</td>'
      + '<td class="n">' + (isPos ? n2(live ? a.entry : a.exit) : '—') + '</td>'
      + '<td class="n">' + (isPos && pts != null ? (Number(pts) >= 0 ? '+' : '') + Number(pts).toFixed(1) : '—') + '</td>'
      + '<td class="n">' + (isPos && a.r_mult != null ? Number(a.r_mult).toFixed(2) : '—') + '</td>'
      + '<td class="n">' + (isPos ? rs0(p.margin_used_rs) : '—') + '</td>'
      + '<td class="n">' + (isPos ? rs0(p.costs_rs) : '—') + '</td>'
      + '<td class="n">' + (isPos ? rs0(p.gross_rs) : '—') + '</td>'
      + '<td class="n">' + (isPos ? rs0(p.real_net_rs) : '—') + '</td>'
      + '<td class="n">' + (isPos ? roiS(p.roi_pct) : '—') + '</td>'
      + '<td class="n">' + (isPos ? rs0(p.ltp_net_rs) : chart) + '</td></tr>';
  }});
  document.getElementById('telegram-rows').innerHTML = out;
}}
function selectTelegramRow(sym, dec, el) {{
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('sel-label').textContent = 'TELEGRAM · ' + (el.dataset.label || dec);
  var d = el.dataset;
  if (d.option) {{
    setFocusFromRow(el);
    document.getElementById('prem-line').textContent = premLine(el);
    loadOptionChart(sym, optionFromAttr(d.option), {{
      entry: d.entryAsk ? {{ ask: numOfRs(d.entryAsk), ts_ist: d.entryTsIst || null }} : null,
      exit: d.exitBid ? {{ fill: numOfRs(d.exitBid), ts_ist: d.exitTsIst || null }} : null,
      best_bid: d.bestBid ? numOfRs(d.bestBid) : null,
      best_bid_ts_ist: d.exitTsIst || null,
      ltp: d.entryLtp ? {{
        entry_ltp: d.entryLtp, exit_ltp: d.exitLtp,
        ltp_entry_ts_ist: d.entryLtpTsIst || null,
        ltp_exit_ts_ist: d.exitLtpTsIst || null
      }} : null
    }});
  }} else {{
    focusRange = null;
    document.getElementById('prem-line').textContent = 'Source: telegram-wm-alerts · PRE REF ' + (d.preRef || '—')
      + ' · decision ' + (d.decisionLabel || dec) + ' · alert ' + (d.alertLabel || 'n/a');
    loadOptionChart(sym, null, null);
  }}
  loadSym(sym, dec);
}}
function syncSymButtons(sym) {{
  document.querySelectorAll('button.sym').forEach(b => b.classList.toggle('active', b.dataset.sym === sym));
}}
function setTf(tf) {{
  selTf = tf;
  document.querySelectorAll('button.tf').forEach(b => {{
    if (b.textContent === tf) b.classList.add('active'); else b.classList.remove('active');
  }});
  document.getElementById('tf-label').textContent = tf;
  loadSym(selSym || defaultSym);
}}
function premLine(el) {{
  var d = el.dataset;
  var parts = [d.option || '—'];
  var hasBidAsk = !!(d.entryAsk || d.exitBid || d.realNet);
  if (hasBidAsk) {{
    parts.push(d.entryAsk ? ('ENTRY ASK ' + d.entryAsk + (d.entryTs ? ' @' + d.entryTs : '')) : 'ENTRY ASK unavailable');
    parts.push(d.exitBid ? ('EXIT BID ' + d.exitBid + (d.exitBidTs ? ' @' + d.exitBidTs : '')) : 'EXIT BID unavailable');
    if (d.bestBid) parts.push('BEST BID ' + d.bestBid);
    if (d.realNet) parts.push('REAL NET ' + d.realNet);
  }}
  if (d.entryLtp || d.exitLtp) {{
    parts.push('ENTRY LTP ' + (d.entryLtp || 'n/a') + (d.entryLtpTsIst ? ' @' + d.entryLtpTsIst : ''));
    parts.push('→ EXIT LTP ' + (d.exitLtp || 'n/a') + (d.exitLtpTsIst ? ' @' + d.exitLtpTsIst : ''));
    if (d.ltpGrossRs) parts.push('GROSS ' + d.ltpGrossRs);
    if (d.ltpCostsRs) parts.push('COSTS ' + d.ltpCostsRs);
    if (d.ltpNetRs) parts.push('V3 LTP NET ' + d.ltpNetRs);
    if (d.ltpRoiPct) parts.push('ROI ' + d.ltpRoiPct);
    if (d.pts) parts.push('(underlying ' + d.pts + ' pts' + (d.r ? ' / ' + d.r + 'R' : '') + ')');
    parts.push('V3 OPTION OHLC (not bid/ask fill)');
  }} else if (!hasBidAsk) {{
    parts.push('real option entry/exit unavailable');
  }}
  return parts.join(' · ');
}}
var optChart = null, bidSeries = null, askSeries = null, optMk = null, optMode = null;
function numOfRs(v) {{
  var f = parseFloat(String(v || '').replace(/[^0-9.-]/g, ''));
  return isFinite(f) ? f : null;
}}
function optionFromAttr(v) {{
  var m = String(v || '').match(/^(CE|PE)\\s+([0-9.]+)\\s*·\\s*lot\\s+([0-9]+)/);
  return m ? {{ type: m[1], strike: Number(m[2]), lot: Number(m[3]) }} : null;
}}
function istTsToEpoch(s) {{
  if (!s) return null;
  var text = String(s).trim();
  var m = text.match(/^(\\d{{1,2}})\\s+([A-Za-z]{{3}})\\s+(\\d{{4}}),\\s*(\\d{{1,2}}):(\\d{{2}})\\s*(AM|PM)\\s*IST$/i);
  if (m) {{
    var months = {{Jan:0,Feb:1,Mar:2,Apr:3,May:4,Jun:5,Jul:6,Aug:7,Sep:8,Oct:9,Nov:10,Dec:11}};
    var mon = months[m[2].slice(0, 1).toUpperCase() + m[2].slice(1, 3).toLowerCase()];
    if (mon === undefined) return null;
    var hr = Number(m[4]) % 12 + (m[6].toUpperCase() === 'PM' ? 12 : 0);
    return Math.floor(Date.UTC(Number(m[3]), mon, Number(m[1]), hr, Number(m[5])) / 1000) - 19800;
  }}
  var n = Date.parse(text.replace(/\\s*IST$/i, ''));
  return isFinite(n) ? Math.floor(n / 1000) : null;
}}
function snapMarkerTime(t, pts) {{
  if (!pts.length) return null;
  if (t != null && t >= pts[0].t && t <= pts[pts.length - 1].t) return t;
  var best = pts[0].t, gap = Math.abs((t || 0) - best);
  pts.forEach(function(p) {{ var g = Math.abs((t || 0) - p.t); if (g < gap) {{ gap = g; best = p.t; }} }});
  return best;
}}
var focusRange = null;
function setFocusFromRow(el) {{
  var d = el.dataset;
  var entry = istTsToEpoch(d.entryTsIst || d.entryLtpTsIst);
  var exit = istTsToEpoch(d.exitTsIst || d.exitLtpTsIst);
  focusRange = entry ? {{ entry: entry, exit: exit }} : null;
}}
function focusLogicalRange(data, entryEpoch, exitEpoch) {{
  var n = data.length;
  if (!n || !entryEpoch) return null;
  var entryIdx = 0, exitIdx = n - 1, i;
  for (i = 0; i < n; i++) {{
    if (Number(data[i].time) >= entryEpoch) {{ entryIdx = i; break; }}
  }}
  if (exitEpoch) {{
    for (i = n - 1; i >= 0; i--) {{
      if (Number(data[i].time) <= exitEpoch) {{ exitIdx = i; break; }}
    }}
  }}
  if (exitIdx < entryIdx) exitIdx = entryIdx;
  return {{ from: Math.max(-2, entryIdx - 2), to: Math.min(n + 2, exitIdx + 2) }};
}}
function optEmpty(msg) {{
  document.getElementById('opt-empty').style.display = '';
  document.getElementById('opt-empty').textContent = msg;
  if (bidSeries) bidSeries.setData([]);
  if (askSeries) askSeries.setData([]);
  if (optMk) optMk.setMarkers([]);
}}
function resetOptChart() {{
  if (optChart) {{ optChart.remove(); optChart = null; }}
  bidSeries = null; askSeries = null; optMk = null; optMode = null;
}}
function loadOptionChart(sym, option, prem) {{
  var o = option || null;
  var label = o ? (o.type + ' ' + Number(o.strike).toFixed(0)) : 'CE / PE';
  document.getElementById('opt-title').textContent = label + ' · REAL OPTION OHLC (Upstox V3) · IST';
  if (!o) {{ optEmpty('Select a ledger row to view real option OHLC candles.'); return; }}
  var key = sym + '|' + o.type + '|' + Number(o.strike);
  fetch('live_data/option_quotes.json').then(function(r) {{
    if (!r.ok) throw new Error('feed');
    return r.json();
  }}).then(d => {{
    var pts = (d.series || {{}})[key] || [];
    if (!pts.length) {{
      optEmpty('No recorded chain quotes for this historical ' + o.type + ' ' + Number(o.strike).toFixed(0)
        + ' strike — real option quote recording started ' + (d.first_recorded_ts_ist || 'today'));
      return;
    }}
    var ohlc = pts.filter(p => p.o != null && p.h != null && p.l != null && p.c != null);
    var mode = ohlc.length ? 'ohlc' : 'quotes';
    document.getElementById('opt-title').textContent = label
      + (mode === 'ohlc' ? ' · REAL OPTION OHLC (Upstox V3) · IST' : ' · REAL CHAIN BID/ASK · IST');
    if (optMode !== mode) {{ resetOptChart(); optMode = mode; }}
    if (!optChart) {{
      optChart = LightweightCharts.createChart('lc-option', {{
        autoSize: false, width: document.getElementById('lc-option').clientWidth || 800, height: 160,
        layout: {{ background: {{ color: '#0b0e14' }}, textColor: '#9ba3af', fontFamily: 'system-ui, sans-serif', fontSize: 12 }},
        grid: {{ vertLines: {{ color: '#1e232c' }}, horzLines: {{ color: '#1e232c' }} }},
        rightPriceScale: {{ borderColor: '#2c313b' }},
        timeScale: {{ borderColor: '#2c313b', timeVisible: true, secondsVisible: false }},
        localization: {{ timeFormatter: v => new Date(v * 1000).toLocaleString('en-IN', {{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }}) + ' IST' }}
      }});
      if (mode === 'ohlc') {{
        bidSeries = optChart.addSeries(LightweightCharts.CandlestickSeries, {{
          upColor: '#4ade80', downColor: '#fb7185', borderVisible: false,
          wickUpColor: '#4ade80', wickDownColor: '#fb7185', wickWidth: 1
        }});
        bidSeries.setData(ohlc.map(p => ({{ time: p.t, open: p.o, high: p.h, low: p.l, close: p.c }})));
      }} else {{
        bidSeries = optChart.addSeries(LightweightCharts.LineSeries, {{ color: '#4ade80', lineWidth: 2 }});
        askSeries = optChart.addSeries(LightweightCharts.LineSeries, {{ color: '#38bdf8', lineWidth: 1 }});
      }}
    }}
    if (mode === 'quotes') {{
      bidSeries.setData(pts.filter(p => p.bid != null).map(p => ({{ time: p.t, value: p.bid }})));
      askSeries.setData(pts.filter(p => p.ask != null).map(p => ({{ time: p.t, value: p.ask }})));
    }}
    var seriesPts = mode === 'ohlc' ? ohlc : pts;
    var markers = [];
    var entryAsk = prem && prem.entry ? numOfRs(prem.entry.ask) : null;
    var entryTs = istTsToEpoch(prem && prem.entry ? prem.entry.ts_ist : null);
    var exitBid = prem && prem.exit ? numOfRs(prem.exit.fill) : (prem ? numOfRs(prem.best_bid) : null);
    var exitTs = istTsToEpoch(prem && prem.exit ? prem.exit.ts_ist : (prem ? prem.best_bid_ts_ist : null));
    if (entryAsk != null) markers.push({{ time: snapMarkerTime(entryTs, seriesPts), position: 'belowBar', color: '#38bdf8', shape: 'arrowUp', text: 'ENTRY ASK ₹' + entryAsk.toFixed(2) }});
    if (exitBid != null) markers.push({{ time: snapMarkerTime(exitTs, seriesPts), position: 'aboveBar', color: '#4ade80', shape: 'arrowDown', text: 'EXIT/BEST BID ₹' + exitBid.toFixed(2) }});
    if (mode === 'ohlc' && prem && prem.ltp) {{
      var ltpEntry = numOfRs(prem.ltp.entry_ltp), ltpExit = numOfRs(prem.ltp.exit_ltp);
      var ltpEntryTs = istTsToEpoch(prem.ltp.ltp_entry_ts_ist);
      var ltpExitTs = istTsToEpoch(prem.ltp.ltp_exit_ts_ist);
      if (ltpEntry != null) markers.push({{ time: snapMarkerTime(ltpEntryTs, seriesPts), position: 'belowBar', color: '#fde047', shape: 'arrowUp', text: 'ENTRY LTP ₹' + ltpEntry.toFixed(2) }});
      if (ltpExit != null) markers.push({{ time: snapMarkerTime(ltpExitTs, seriesPts), position: 'aboveBar', color: '#c084fc', shape: 'arrowDown', text: 'EXIT LTP ₹' + ltpExit.toFixed(2) }});
    }}
    if (optMk) optMk.setMarkers(markers); else optMk = LightweightCharts.createSeriesMarkers(bidSeries, markers);
    var optRange = focusRange ? focusLogicalRange(seriesPts.map(p => ({{ time: p.t }})), focusRange.entry, focusRange.exit) : null;
    if (optRange) optChart.timeScale().setVisibleLogicalRange(optRange);
    else optChart.timeScale().fitContent();
    document.getElementById('opt-empty').style.display = 'none';
  }}).catch(() => optEmpty('Option chart feed unavailable'));
}}
function selectTrade(sym, bo, el) {{
  selSym = sym; selBo = bo;
  setFocusFromRow(el);
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('sel-label').textContent = 'SELECTED · ' + (el.dataset.label || bo);
  document.getElementById('prem-line').textContent = premLine(el);
  syncSymButtons(sym);
  loadSym(sym);
  var d = el.dataset;
  loadOptionChart(sym, optionFromAttr(d.option), {{
    entry: d.entryAsk ? {{ ask: numOfRs(d.entryAsk), ts_ist: d.entryTsIst || null }} : null,
    exit: d.exitBid ? {{ fill: numOfRs(d.exitBid), ts_ist: d.exitTsIst || null }} : null,
    best_bid: d.bestBid ? numOfRs(d.bestBid) : null,
    best_bid_ts_ist: d.exitTsIst || null,
    ltp: d.entryLtp ? {{
      entry_ltp: d.entryLtp, exit_ltp: d.exitLtp,
      ltp_entry_ts_ist: d.entryLtpTsIst || null,
      ltp_exit_ts_ist: d.exitLtpTsIst || null
    }} : null
  }});
}}
function clearTrade() {{
  selBo = null; focusRange = null;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('active'));
  document.getElementById('sel-label').textContent = 'ALL TRADES · latest signal markers';
  document.getElementById('prem-line').textContent = ledgerSrc === 'telegram'
    ? 'Source: telegram-wm-alerts · select a row for decision / PRE ref details' : basePrem;
  loadSym(selSym || defaultSym);
  loadOptionChart(selSym || defaultSym, null, null);
}}
function loadSym(sym, boOverride) {{
  selSym = sym; syncSymButtons(sym);
  var wantBo = boOverride !== undefined ? boOverride : selBo;
  fetch('live_data/' + sym + '.json').then(r => r.json()).then(d => {{
    var candles = selTf === '1m' ? (d.candles_1m || d.candles) : d.candles;
    var sigs = (selTf === '1m' ? d.signals_1m : d.signals) || d.signals || [];
    series.setData(candles);
    var match = sigs.find(x => x.t_breakout === wantBo);
    selBo = match ? wantBo : null;
    var s = match || sigs[sigs.length - 1];
    var markers = s ? (s.markers || []) : [];
    if (mk) mk.setMarkers(markers); else mk = LightweightCharts.createSeriesMarkers(series, markers);
    var n = candles ? candles.length : 1;
    if (focusRange) {{
      if (!focusRange.entry && s) focusRange.entry = istTsToEpoch(s.entry_t);
      if (!focusRange.exit) focusRange.exit = (s && s.exit_t) ? istTsToEpoch(s.exit_t) : (n ? candles[n - 1].time : null);
    }}
    var range = focusRange ? focusLogicalRange(candles, focusRange.entry, focusRange.exit) : null;
    chart.timeScale().setVisibleLogicalRange(range || {{ from: -Math.ceil(n * 0.03), to: n + Math.ceil(n * 0.40) }});
  }});
}}
loadSym(defaultSym);
</script></body></html>''', encoding='utf-8')

def export_live_data(signals: list[dict], frames_map: dict) -> None:
    """Export Upstox 1m + 5m candles and per-TF ENTRY / STOP / TGT 1R markers."""
    def to_candles(frame):
        return [{'time': int(ts.timestamp()), 'open': round(float(r['open']), 2),
                 'high': round(float(r['high']), 2), 'low': round(float(r['low']), 2),
                 'close': round(float(r['close']), 2)} for ts, r in frame.iterrows()]

    def with_markers(sigs, frame):
        out = []
        for s in sigs:
            dirn = 1 if s['kind'] == 'W' else -1
            entry_t = pd.Timestamp(s['t_breakout'])
            marks, hit = [], set()
            for ts, r in frame.iterrows():
                if ts < entry_t:
                    continue
                t = int(ts.timestamp())
                hi, lo = float(r['high']), float(r['low'])
                if 'STOP' not in hit and ((lo <= s['stop']) if dirn == 1 else (hi >= s['stop'])):
                    hit.add('STOP')
                    marks.append({'time': t, 'position': 'aboveBar' if dirn == 1 else 'belowBar',
                                  'color': '#fb7185', 'shape': 'arrowDown' if dirn == 1 else 'arrowUp',
                                  'text': f"STOP {s['stop']:.2f}"})
                if 'TGT 1R' not in hit and ((hi >= s['target']) if dirn == 1 else (lo <= s['target'])):
                    hit.add('TGT 1R')
                    pos = 'aboveBar' if dirn == 1 else 'belowBar'
                    marks.append({'time': t, 'position': pos, 'color': '#fde047',
                                  'shape': 'arrowUp' if pos == 'belowBar' else 'arrowDown',
                                  'text': f"TGT 1R {s['target']:.2f}"})
            marks.sort(key=lambda m: m['time'])
            item = dict(s)
            item['markers'] = [{'time': int(entry_t.timestamp()),
                               'position': 'belowBar' if dirn == 1 else 'aboveBar',
                               'color': '#4ade80' if dirn == 1 else '#fb7185',
                               'shape': 'arrowUp' if dirn == 1 else 'arrowDown',
                               'text': f"ENTRY {s['spot']:.2f} {s['option']['type']} {s['option']['strike']:.0f}"}] + marks
            out.append(item)
        return out

    syms = {k[0] for k in frames_map}
    for sym in syms:
        f1, f5 = frames_map.get((sym, '1m')), frames_map.get((sym, '5m'))
        if f5 is None:
            continue
        sigs = [x for x in signals if x['symbol'] == sym]
        payload = {'candles': to_candles(f5), 'signals': with_markers(sigs, f5)}
        if f1 is not None:
            payload['candles_1m'] = to_candles(f1)
            payload['signals_1m'] = with_markers(sigs, f1)
        (DATA_DIR / f'{sym}.json').write_text(json.dumps(payload))

_V3_CANDLE_CACHE: dict[str, tuple[float, list[dict]]] = {}
_V3_CANDLE_TTL_SEC = 120.0


def fetch_option_v3_candles(instrument_key: str) -> list[dict]:
    """Fetch real 1m option OHLC from Upstox V3 intraday historical candles."""
    if not instrument_key:
        return []
    cached = _V3_CANDLE_CACHE.get(instrument_key)
    if cached and time.monotonic() - cached[0] < _V3_CANDLE_TTL_SEC:
        return cached[1]
    token = getattr(config, 'UPSTOX_ANALYTICS_TOKEN', '') or ''
    if not token:
        return []
    import requests
    url = (f'https://api.upstox.com/v3/historical-candle/intraday/'
           f'{quote(instrument_key, safe="")}/minutes/1')
    resp = requests.get(url, headers={'Authorization': f'Bearer {token}',
                                       'Accept': 'application/json'},
                        timeout=_CHAIN_TIMEOUT)
    if resp.status_code != 200:
        return []
    payload = resp.json()
    rows = (payload.get('data') or {}).get('candles') or []
    out = []
    for row in rows:
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        ts = _parse_ts_ist(row[0])
        o, h, l, c, v = (_num(x) for x in row[1:6])
        if ts is None or None in (o, h, l, c):
            continue
        out.append({'t': int(ts.timestamp()), 'o': o, 'h': h, 'l': l, 'c': c,
                    'v': v, 'bid': None, 'ask': None,
                    'instrument_key': instrument_key,
                    'source': 'upstox_v3_option_ohlc'})
    out.sort(key=lambda p: p['t'])
    _V3_CANDLE_CACHE[instrument_key] = (time.monotonic(), out)
    return out


def backfill_option_v3_ohlc(signals: list[dict]) -> None:
    """Append real V3 OHLC candles for entered strikes with causal real premiums."""
    if os.getenv('CI_MODE') == '1' or os.getenv('WM_V3_OPTION_OHLC', '1') == '0':
        return
    path = DATA_DIR / 'option_quotes.json'
    try:
        saved = json.loads(path.read_text()) if path.exists() else {}
        series = saved.get('series', {}) if isinstance(saved, dict) else {}
        if not isinstance(series, dict):
            series = {}
    except Exception:
        series = {}
    for s in signals:
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        entry = prem.get('entry') if isinstance(prem, dict) else None
        ik = entry.get('instrument_key') if isinstance(entry, dict) else None
        o = s.get('option') or {}
        if not ik or not o.get('type') or o.get('strike') is None:
            continue
        key = f"{s['symbol']}|{o['type']}|{o['strike']:g}"
        pts = series.get(key) or []
        if any(isinstance(p, dict) and p.get('o') is not None for p in pts):
            continue
        try:
            candles = fetch_option_v3_candles(ik)
        except Exception as exc:
            logger.warning("v3 option OHLC failed for %s: %s", ik, type(exc).__name__)
            continue
        if not candles:
            continue
        by_t = {p.get('t'): p for p in pts if isinstance(p, dict)}
        for c in candles:
            by_t.setdefault(c['t'], c)
        series[key] = sorted(by_t.values(), key=lambda p: p['t'])[-5000:]
    first_ts = min((p['ts_ist'] for pts in series.values() if isinstance(pts, list)
                    for p in pts if isinstance(p, dict) and p.get('ts_ist')), default=saved.get('first_recorded_ts_ist'))
    payload = {'source': saved.get('source', 'upstox_v3_option_ohlc'),
               'first_recorded_ts_ist': first_ts, 'updated_ist': hdt(datetime.now(IST)),
               'series': series}
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False))
    os.replace(tmp, path)


def clear_ltp(prem: dict) -> None:
    prem.update({'ltp_basis': None, 'entry_ltp': None, 'exit_ltp': None,
                 'ltp_gross_rs': None, 'ltp_costs_rs': None, 'ltp_net_rs': None,
                 'ltp_roi_pct': None, 'ltp_entry_candle_t': None,
                 'ltp_exit_candle_t': None, 'ltp_entry_ts_ist': None,
                 'ltp_exit_ts_ist': None})


def derive_exit_ts(s: dict, d: pd.DataFrame | None):
    """Exact causal exit bar timestamp: recorded exit_t or first bar touching exit_price."""
    et = _parse_ts_ist(s.get('exit_t'))
    if et is not None:
        return et
    entry_ts = _parse_ts_ist(s.get('entry_t'))
    if entry_ts is None or d is None or d.empty:
        return None
    reason, ep = s.get('exit_reason') or '', s.get('exit_price')
    if reason == 'TIME EXIT 60m' or ep is None:
        return d.index[-1]
    ep, dirn = float(ep), (1 if s['kind'] == 'W' else -1)
    start = int(d.index.searchsorted(entry_ts, side='left'))
    for ts, r in d.iloc[start:].iterrows():
        if ts.time() >= pd.Timestamp('15:25').time():
            break
        hi, lo = float(r['high']), float(r['low'])
        hit = ((lo <= ep) if dirn == 1 else (hi >= ep)) if reason == 'STOP' \
              else ((hi >= ep) if dirn == 1 else (lo <= ep))
        if hit:
            return ts
    return None


def realize_v3_ltp(signals: list[dict], frames_by_sym: dict[str, pd.DataFrame]) -> int:
    """Realize CLOSED trades from real Upstox V3 option 1m OHLC closes (never bid/ask)."""
    from backtest.costs import calculate_trading_costs
    path = DATA_DIR / 'option_quotes.json'
    try:
        saved = json.loads(path.read_text()) if path.exists() else {}
        series = saved.get('series', {}) if isinstance(saved, dict) else {}
        if not isinstance(series, dict):
            series = {}
    except Exception:
        return 0
    count = 0
    for s in signals:
        if s.get('status') != 'CLOSED':
            continue
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        o = s.get('option') or {}
        if prem is None or o.get('strike') is None:
            continue
        key = f"{s['symbol']}|{o.get('type')}|{o['strike']:g}"
        pts = [p for p in (series.get(key) or [])
               if isinstance(p, dict) and _num(p.get('c')) is not None]
        entry_ts = _parse_ts_ist(s.get('entry_t'))
        exit_ts = derive_exit_ts(s, frames_by_sym.get(s['symbol']))
        if not pts or entry_ts is None or exit_ts is None:
            clear_ltp(prem)
            continue
        ec = min(pts, key=lambda p: abs(p['t'] - int(entry_ts.timestamp())))
        xc = min(pts, key=lambda p: abs(p['t'] - int(exit_ts.timestamp())))
        # Never substitute the entry candle for a missing exit candle.
        if xc['t'] <= ec['t']:
            clear_ltp(prem)
            continue
        entry_ltp, exit_ltp = round(float(ec['c']), 2), round(float(xc['c']), 2)
        lot = int(o.get('lot') or 0)
        if entry_ltp <= 0 or exit_ltp <= 0 or lot <= 0:
            clear_ltp(prem)
            continue
        gross = round((exit_ltp - entry_ltp) * lot, 2)
        costs = round(calculate_trading_costs(entry_ltp, exit_ltp, lot)['total_costs'], 2)
        net = round(gross - costs, 1)
        prem.update(ltp_basis='upstox_v3_option_ohlc',
                    entry_ltp=entry_ltp, exit_ltp=exit_ltp,
                    ltp_gross_rs=gross, ltp_costs_rs=costs, ltp_net_rs=net,
                    ltp_roi_pct=round(net / (entry_ltp * lot) * 100, 2),
                    ltp_entry_candle_t=ec['t'], ltp_exit_candle_t=xc['t'],
                    ltp_entry_ts_ist=hdt(pd.Timestamp(ec['t'], unit='s', tz=IST)),
                    ltp_exit_ts_ist=hdt(pd.Timestamp(xc['t'], unit='s', tz=IST)))
        count += 1
    return count


def record_option_quotes(signals: list[dict], quotes_by_sym: dict) -> dict:
    """Initialize first-live-observation entries and append real chain bid/ask points."""
    from backtest.costs import calculate_trading_costs
    path = DATA_DIR / 'option_quotes.json'
    try:
        saved = json.loads(path.read_text()) if path.exists() else {}
        series = saved.get('series', {}) if isinstance(saved, dict) else {}
        if not isinstance(series, dict):
            series = {}
    except Exception:
        saved, series = {}, {}
    for sym, quotes in quotes_by_sym.items():
        if not quotes:
            continue
        for s in signals:
            if s['symbol'] != sym or s.get('status') != 'LIVE':
                continue
            prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
            if prem is None:
                continue
            o = s.get('option') or {}
            typ, strike = o.get('type'), o.get('strike')
            q = quotes.get((typ, strike))
            if not q:
                continue
            q_ik = q.get('instrument_key')
            entry = prem.get('entry') if isinstance(prem.get('entry'), dict) else None
            if entry is None:
                ask = _num(q.get('ask'))
                if ask is None or ask <= 0:
                    continue
                o_ik = o.get('instrument_key')
                if o_ik and q_ik and o_ik != q_ik:
                    continue
                leg = _premium_leg(q, 'ask')
                leg['entry_basis'] = 'first_live_observation'
                prem['entry'] = entry = leg
                o['instrument_key'] = q_ik
                s['option'] = o
                bid_leg = _premium_leg(q, 'bid')
                if bid_leg:
                    prem['best_bid'] = bid_leg['fill']
                    prem['best_bid_ts_ist'] = bid_leg.get('ts_ist')
                    prem['best_bid_leg'] = bid_leg
                update_real_premium(s, quotes, calculate_trading_costs)
            ik = entry.get('instrument_key')
            if (ik or q_ik) and ik != q_ik:
                if entry.get('entry_basis') != 'first_live_observation' or _num(q.get('ask')) is None:
                    continue
                leg = _premium_leg(q, 'ask')
                leg['entry_basis'] = 'first_live_observation'
                prem['entry'] = entry = leg
                o['instrument_key'] = q_ik
                s['option'] = o
                bid_leg = _premium_leg(q, 'bid')
                if bid_leg:
                    prem['best_bid'] = bid_leg['fill']
                    prem['best_bid_ts_ist'] = bid_leg.get('ts_ist')
                    prem['best_bid_leg'] = bid_leg
                update_real_premium(s, quotes, calculate_trading_costs)
            key = f"{sym}|{typ}|{strike:g}"
            pts = series.setdefault(key, [])
            if not isinstance(pts, list):
                series[key] = pts = []
            now = datetime.now(IST)
            t = int(now.timestamp())
            if any(isinstance(p, dict) and p.get('t') == t for p in pts):
                continue
            pts.append({
                't': t, 'ts_ist': q.get('ts_ist') or hdt(now),
                'bid': _num(q.get('bid')), 'ask': _num(q.get('ask')),
                'ltp': _num(q.get('ltp')), 'delta': _num(q.get('delta')),
                'iv': _num(q.get('iv')), 'oi': _num(q.get('oi')),
                'instrument_key': q.get('instrument_key'),
            })
            series[key] = pts[-5000:]
    first_ts = min((p['ts_ist'] for pts in series.values() if isinstance(pts, list)
                    for p in pts if isinstance(p, dict) and p.get('ts_ist')),
                   default=saved.get('first_recorded_ts_ist'))
    payload = {'source': saved.get('source', 'upstox /v2/option/chain'),
               'first_recorded_ts_ist': first_ts,
               'updated_ist': hdt(datetime.now(IST)), 'series': series}
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False))
    os.replace(tmp, path)
    return payload


def _load_telegram_adapter():
    """Read-only import of the decoupled Telegram W/M alert adapter."""
    path = HERE / 'telegram_wm_adapter.py'
    spec = importlib.util.spec_from_file_location('_wm_telegram_adapter', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def export_telegram_alerts() -> dict:
    """Export today's adapter alerts for the HTML source toggle."""
    payload = {'source': 'telegram-wm-alerts', 'generated_at_ist': hdt(datetime.now(IST)),
               'alerts': [], 'preview_hits': []}
    try:
        adapter = _load_telegram_adapter()
        today_start_ist = datetime.now(IST).date().isoformat()
        alerts = adapter.load_telegram_alerts(symbols=('NIFTY', 'SENSEX'), since=today_start_ist)
        hits = adapter.to_preview_hits(alerts)
        try:
            monitor = json.loads(JSON_OUT.read_text()).get('signals', []) if JSON_OUT.exists() else []
        except Exception:
            monitor = []
        by_key: dict[tuple, list[tuple[int, dict]]] = {}
        for s in monitor:
            ts = _parse_ts_ist(s.get('t_breakout'))
            if ts is None:
                continue
            by_key.setdefault((s.get('symbol'), s.get('tf', '1m'), s.get('kind')), []).append(
                (int(ts.timestamp()), s))
        out_alerts = []
        for a in alerts:
            q = a.get('quality') if isinstance(a.get('quality'), dict) else {}
            dec = a.get('decision_ts') or a.get('decision_ts_ist')
            alert_ts = a.get('alert_ts_ist') or a.get('telegram_sent_ts_ist')
            dec_ts = _parse_ts_ist(dec)
            match, best_gap = None, 10 ** 9
            if dec_ts is not None:
                for t_epoch, s in by_key.get((a.get('symbol'), a.get('tf'), a.get('kind')), []):
                    gap = abs(t_epoch - int(dec_ts.timestamp()))
                    if gap <= 60 and gap < best_gap:
                        match, best_gap = s, gap
            watch_status = a.get('status') or a.get('path')
            if watch_status not in ('PRE-FORMING', 'FORMING', 'CONFIRMED'):
                watch_status = 'WATCH'
            rec = {
                'symbol': a.get('symbol'), 'tf': a.get('tf'), 'kind': a.get('kind'),
                'grade': a.get('grade') or a.get('quality_tier') or a.get('quality'),
                'decision_ts': dec, 'alert_ts_ist': alert_ts,
                'decision_label_ist': hdt(dec_ts) if dec_ts else None,
                'alert_label_ist': hdt(_parse_ts_ist(alert_ts)) if _parse_ts_ist(alert_ts) else None,
                'pre_ref': a.get('pre_ref'), 'chart_path': a.get('chart_path'),
                'neckline': q.get('neck') if q.get('neck') is not None else a.get('neckline'),
                'status': (match.get('status', 'LIVE') if isinstance(match, dict) else watch_status),
                'matched': bool(match),
            }
            if isinstance(match, dict):
                p = match.get('premium') if isinstance(match.get('premium'), dict) else {}
                ep, xp = (p.get('entry') or {}), (p.get('exit') or {})
                rec.update({
                    'entry': match.get('spot'), 'stop': match.get('stop'),
                    'target': match.get('target'), 'exit': match.get('exit_price'),
                    'exit_t': match.get('exit_t'),
                    'realized_pts': match.get('realized_pts'),
                    'live_pts': match.get('live_pts'), 'r_mult': match.get('r_mult'),
                    'premium': p, 'option': match.get('option'),
                    'data-entry-ts-ist': ep.get('ts_ist'),
                    'data-exit-ts-ist': xp.get('ts_ist') or p.get('best_bid_ts_ist'),
                })
            out_alerts.append(rec)
        payload['alerts'] = out_alerts
        payload['preview_hits'] = hits
        (DATA_DIR / 'telegram_alerts.json').write_text(
            json.dumps(payload, ensure_ascii=False, default=str))
    except Exception as exc:
        logger.warning("telegram alerts export failed: %s", type(exc).__name__)
    return payload


def _sig_key(sym: str, tf: str, kind: str, t_breakout) -> tuple[str, str, str, str]:
    ts = pd.Timestamp(t_breakout)
    if ts.tz is None:
        ts = ts.tz_localize(IST)
    return (sym, tf, kind, ts.tz_convert(IST).isoformat())


def build_signal(sym: str, tf: str, r, frame: pd.DataFrame, src: str,
                 spot: float, quotes: dict, backfill: bool = False) -> dict:
    """Construct a signal from a detector record; backfills never borrow current quotes."""
    s = {
        'symbol': sym, 'tf': tf, 'kind': r.kind,
        'grade': tier(r),
        't_breakout': _sig_key(sym, tf, r.kind, r.t_breakout)[3],
        'spot_now': spot, 'source': src,
        'neckline': r.neckline, 'base': r.base, 'depth': r.depth,
        'depth_atr': r.depth_atr, 'body_atr': r.breakout_body_atr,
        'margin_atr': r.breakout_margin_atr, 'impulse': r.breakout_impulse_ratio,
        'range_atr': r.breakout_range_atr,
        'edge_confluence': r.edge_confluence,
        'apex_confluence': getattr(r, 'apex_confluence', False),
    }
    apply_fill_levels(s, frame, r.breakout + 1)
    s['premium'] = empty_premium()
    if backfill:
        return s
    try:
        entry_leg, chosen_opt = choose_cheapest_entry(s, quotes)
        s['option'] = chosen_opt
        s['premium']['entry'] = entry_leg
    except Exception as exc:
        logger.warning("premium entry failed for %s: %s", sym, type(exc).__name__)
    return s

def format_signal_alert(s: dict) -> str:
    """Styled, Markdown-safe IST alert for a newly discovered W/M signal."""
    import re

    def md(value) -> str:
        return re.sub(r'([_*\[\]`])', r'\\\1', str(value))

    def num(value) -> str:
        f = _num(value)
        return f"{f:.2f}" if f is not None else 'n/a'

    o = s['option']
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else {}
    entry = prem.get('entry') if isinstance(prem.get('entry'), dict) else None

    q_tier = s.get('quality_tier') or s.get('quality_grade') or s.get('tier')
    q_score = _num(s.get('quality_score'))
    if q_score is None:
        q_score = _num(s.get('score'))
    pill = ''
    pill_plain = ''
    if q_score is not None:
        q_text = f"{md(setup_label(q_tier)).strip()} {q_score:.0f}" if q_tier else f"{q_score:.0f}"
        pill = f"  `{q_text}`"
        pill_plain = f" {q_text}"

    head = f"{md(s['kind'])} · {md(s['symbol'])} {md(s.get('tf', '1m'))} · {md(setup_label(s['grade']))}"
    dt = md(hdt(pd.Timestamp(s['t_breakout'])).replace(', ', ' · ', 1))
    strike = _num(o.get('strike'))
    if o.get('type') == 'FUT':
        opt = f"*{md(s['symbol'])}* × {md(o.get('lot', 'n/a'))}"
    else:
        opt = f"*{md(o['type'])} {'n/a' if strike is None else f'{strike:.0f}'}* × {md(o.get('lot', 'n/a'))}"
    levels = (f"ENTRY *{num(s.get('spot'))}*   STOP {num(s.get('stop'))}   "
              f"TGT {num(s.get('target'))}")

    ask, bid = (_num(entry.get('ask')), _num(entry.get('bid'))) if entry else (None, None)
    if ask is not None and bid is not None:
        real = f"REAL ₹{ask:.2f} / ₹{bid:.2f}"
    else:
        real = 'REAL PREMIUM UNAVAILABLE'

    lines = [f"*{head}*{pill}", dt, '', opt, levels, real,
             '────────────────────', '_Advisory · no orders_']
    text = '\n'.join(lines)
    if len(text) <= 400:
        return text
    fallback = ' · '.join([head + pill_plain, dt,
                           (f"{md(s['symbol'])}" if o.get('type') == 'FUT'
                            else f"{md(o['type'])} {'n/a' if strike is None else f'{strike:.0f}'}")
                           + f" × {md(o.get('lot', 'n/a'))}",
                           f"ENTRY {num(s.get('spot'))} STOP {num(s.get('stop'))} TGT {num(s.get('target'))}",
                           real, 'Advisory · no orders'])
    return fallback[:400].rstrip('\\')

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
            for s in signals:
                if s.get('backfill') or not premium_is_causal(s):
                    s['premium'] = empty_premium()
                else:
                    normalize_premium_accounting(s)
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
        chart_cache = {}
        present_keys = {_sig_key(s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
                        for s in signals}
        backfill_keys = {k for k in seen if k[3][:10] == today} - present_keys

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
                             and r.grade in ('EDGE', 'PLATINUM', 'GOLD', 'APEX')
                             and (_num(getattr(r, 'depth_atr', None)) or 0.0) >= 1.0]
                    # Keep all qualifying fresh signals; LIVE/CLOSED dedupe happens below
                    for r in sorted(fresh, key=lambda x: (GRADE_RANK.get(tier(x), 0), x.breakout), reverse=True):
                        key = _sig_key(sym, tf, r.kind, r.t_breakout)
                        if key in seen and key not in backfill_keys:
                            continue
                        is_backfill = key in seen
                        entry_idx = r.breakout + 1
                        if entry_idx >= len(frame):
                            continue
                        rec_map[key] = r
                        s = build_signal(sym, tf, r, frame, src, spot, get_chain(sym),
                                         backfill=is_backfill)
                        if is_backfill:
                            s['backfill'] = True
                        signals.append(s)
                        seen.add(key)
                        if is_backfill or os.getenv('WM_REST_TELEGRAM', '1') == '0':
                            continue  # Backfills were already alerted; WS is the single sender
                        msg = format_signal_alert(s)
                        bt = pd.Timestamp(s['t_breakout']).strftime('%Y%m%d%H%M')
                        photo_ok = False
                        try:
                            fname = draw_signal_chart(r, frame, s)
                            if fname:
                                chart_cache[key] = fname
                                photo_ok = bool(send_chart_photo(
                                    CHART_DIR / fname, msg,
                                    cooldown_key=f"wm_live_chart_{sym}_{tf}_{r.kind}_{bt}",
                                ))
                        except Exception as exc:
                            logger.warning("Telegram chart failed for %s %s %s: %s",
                                           sym, tf, r.kind, type(exc).__name__)
                        if not photo_ok:
                            try:
                                send_alert(msg,
                                           cooldown_key=f"wm_live_{sym}_{tf}_{r.kind}_{bt}")
                            except Exception as exc:
                                logger.warning("Telegram alert failed for %s %s %s: %s",
                                               sym, tf, r.kind, type(exc).__name__)
            except Exception as exc:
                status['feed'] = f'error: {type(exc).__name__}: {str(exc)[:120]}'
        # Recover today's seen keys missing from the ledger (failed append on an earlier poll).
        # Run the detector on the causal prefix up to each breakout so no later bars leak in.
        present = {_sig_key(s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
                   for s in signals}
        for sym, tf, kind, ts_iso in sorted(
                {k for k in seen if k[3][:10] == today} - present, key=lambda k: k[3]):
            frame = frames_map.get((sym, tf))
            if frame is None:
                continue
            t_bo = pd.Timestamp(ts_iso)
            prefix = frame[frame.index <= t_bo]
            if prefix.empty:
                continue
            try:
                recs = enumerate_structural_patterns(prefix, timeframe=tf)
            except Exception as exc:
                logger.warning("backfill detector failed for %s %s %s: %s",
                               sym, tf, ts_iso, type(exc).__name__)
                continue
            key = (sym, tf, kind, ts_iso)
            r = next((x for x in recs if x.kind == kind
                      and _sig_key(sym, tf, x.kind, x.t_breakout) == key), None)
            if r is None or r.breakout + 1 >= len(frame):
                continue
            d, src = feed_map[sym]
            s = build_signal(sym, tf, r, frame, src, float(d['close'].iloc[-1]),
                             get_chain(sym), backfill=True)
            s['backfill'] = True
            signals.append(s)
            rec_map[key] = r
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
                hits = f"TGT 1R{' ✓' if fav >= abs(s['target'] - s['spot']) else ''}"
                s.update(spot_now=spot, live_pts=round(pts, 2),
                         live_pnl_rs=round(pts * 0.70 * s['option']['lot'] - costs, 1),
                         r_mult=round(pts / s['depth'], 2) if s['depth'] else 0.0, hits=hits)
                classify_signal(s, d)
                if s.get('status') == 'CLOSED' and not s.get('exit_t'):
                    et = derive_exit_ts(s, d)
                    if et is not None:
                        s['exit_t'] = et.isoformat()
                if isinstance(s.get('premium'), dict) and s['premium'].get('entry'):
                    if premium_exit_is_causal(s, d):
                        try:
                            update_real_premium(s, get_chain(sym), calculate_trading_costs)
                        except Exception as exc:
                            logger.warning("premium exit failed for %s: %s", sym, type(exc).__name__)
                    else:
                        s['premium'] = empty_premium()
        record_option_quotes(signals, chain_cache)
        try:
            backfill_option_v3_ohlc(signals)
        except Exception as exc:
            logger.warning("v3 option OHLC backfill failed: %s", type(exc).__name__)
        realize_v3_ltp(signals, {sym: d for sym, (d, _) in feed_map.items()})
        # One LIVE signal per symbol for new polls; backfilled seen keys always stay in the ledger.
        best_live = {}
        for s in signals:
            if s.get('status') != 'LIVE' or s.get('backfill'):
                continue
            k = s['symbol']
            old = best_live.get(k)
            if old is None or (GRADE_RANK.get(s['grade'], 0), s['t_breakout']) >= \
                              (GRADE_RANK.get(old['grade'], 0), old['t_breakout']):
                best_live[k] = s
        closed = [s for s in signals if s.get('status') != 'LIVE']
        backfilled_live = [s for s in signals if s.get('status') == 'LIVE' and s.get('backfill')]
        signals = list(best_live.values()) + backfilled_live + closed
        charts = {}
        for s in signals:
            key = (s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])
            r = rec_map.get(key) or next(
                (x for x in enumerate_structural_patterns(frames_map[(s['symbol'], s.get('tf', '1m'))], timeframe=s.get('tf', '1m'))
                 if x.kind == s['kind'] and pd.Timestamp(x.t_breakout).tz_convert(IST).isoformat() == s['t_breakout']),
                None)
            if r is not None and (s['symbol'], s.get('tf', '1m')) in frames_map:
                charts[key] = chart_cache.get(key) or draw_signal_chart(
                    r, frames_map[(s['symbol'], s.get('tf', '1m'))], s)
        export_live_data(signals, frames_map)
        export_telegram_alerts()
        JSON_OUT.write_text(json.dumps({'status': status, 'seen': [list(k) for k in sorted(seen)],
                                        'signals': signals}, indent=2, default=str))
        render_html(signals, status, charts)
        if args.once:
            print('updated', HTML_OUT, 'signals=', len(signals), 'feed=', status['feed'])
            return
        time.sleep(60)

if __name__ == '__main__':
    main()
