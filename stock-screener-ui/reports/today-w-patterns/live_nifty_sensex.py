#!/usr/bin/env python3
"""Standby live W/M signal monitor for NIFTY & SENSEX (1m, causal EDGE tier).

Polls Upstox Analytics Token (yfinance fallback) during 09:15-15:30 IST,
admits new breakouts in the 09:30-15:30 IST window (user override on
2027-01-01; supersedes the earlier 14:55 LODO cutoff),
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
import re
import shutil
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
    """User-overridden window on 2027-01-01: 09:30 <= t < 15:30 IST (market close)."""
    t = ts.time()
    return pd.Timestamp('09:30').time() <= t < pd.Timestamp('15:30').time()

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


_INDEX_EXCHANGE = {'NIFTY': 'NSE', 'BANKNIFTY': 'NSE', 'FINNIFTY': 'NSE',
                   'MIDCPNIFTY': 'NSE', 'SENSEX': 'BSE', 'BANKEX': 'BSE',
                   'SENSEX50': 'BSE'}


def option_exchange(sym: str, instrument_key: str | None = None) -> str:
    """Derive exchange from the traded contract key; fail closed on unknown exchanges."""
    ik = str(instrument_key or '').strip().upper()
    if ik.startswith('NSE_FO|') or ik.startswith('NSE_FO:'):
        return 'NSE'
    if ik.startswith('BSE_FO|') or ik.startswith('BSE_FO:'):
        return 'BSE'
    if ik:
        raise ValueError(f'Unknown option exchange for instrument_key {instrument_key!r}')
    if sym in _INDEX_EXCHANGE:
        return _INDEX_EXCHANGE[sym]
    raise ValueError(f'Unknown option exchange for symbol {sym!r} without instrument_key')


def option_cost_fn(sym: str):
    """Injectable cost callable that forwards the traded contract's instrument_key."""
    return lambda a, b, q, ik=None: option_costs(sym, a, b, q, ik)


def option_costs(sym: str, entry_price, exit_price, quantity,
                 instrument_key: str | None = None) -> float:
    """Exchange-specific India F&O option costs on premium turnover."""
    from backtest.costs import calculate_option_costs
    return calculate_option_costs(entry_price, exit_price, quantity,
                                  exchange=option_exchange(sym, instrument_key))['total_costs']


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
            'ltp_roi_pct': None, 'ltp_entry_ts_ist': None, 'ltp_exit_ts_ist': None,
            'exit_price_basis': None, 'best_observed_live_bid_net_rs': None,
            'basis': None, 'label': None, 'cost_basis': None,
            'ltp_entry_candle_t': None, 'ltp_exit_candle_t': None}


def premium_exit_is_causal(s: dict, d: pd.DataFrame) -> bool:
    """Reject exit bids stamped after the causal stop/target trigger bar."""
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
    if not prem or not prem.get('entry') or not prem.get('exit'):
        return True
    exit_ts = _parse_ts_ist(prem['exit'].get('ts_ist'))
    if exit_ts is None:
        return False
    trade_exit = _parse_ts_ist(s.get('exit_t'))
    if trade_exit is not None and exit_ts > trade_exit:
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
    """Recompute option-cost accounting on causal saved premiums (idempotent)."""
    prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
    o = s.get('option') or {}
    lot = int(o.get('lot') or 0)
    if not isinstance(prem, dict) or lot <= 0:
        return
    if prem.get('cost_basis') == 'option_costs_2027_v3':
        return
    sym = s['symbol']
    std = None
    entry, exit_leg = prem.get('entry'), prem.get('exit')
    if isinstance(entry, dict) and isinstance(exit_leg, dict):
        if entry.get('instrument_key') and entry.get('instrument_key') != exit_leg.get('instrument_key'):
            return
        ask, bid = _num(entry.get('ask')), _num(exit_leg.get('fill'))
        if ask is not None and bid is not None and ask > 0:
            margin, gross = round(ask * lot, 2), round((bid - ask) * lot, 2)
            costs = round(option_costs(sym, ask, bid, lot,
                                       entry.get('instrument_key') or o.get('instrument_key')), 2)
            net = round(gross - costs, 1)
            std = (margin, gross, costs, net, round(net / margin * 100, 2))
            prem.update(margin_used_rs=margin, gross_rs=gross, costs_rs=costs,
                        real_net_rs=net, roi_pct=std[4])
    a, b = _num(prem.get('entry_ltp')), _num(prem.get('exit_ltp'))
    if a is not None and b is not None and a > 0:
        margin, gross = round(a * lot, 2), round((b - a) * lot, 2)
        costs = round(option_costs(sym, a, b, lot, o.get('instrument_key') or prem.get('contract_instrument_key')), 2)
        net = round(gross - costs, 1)
        prem.update(ltp_gross_rs=gross, ltp_costs_rs=costs, ltp_net_rs=net,
                    ltp_roi_pct=round(net / margin * 100, 2))
        if std is None:
            prem.update(margin_used_rs=margin, gross_rs=gross, costs_rs=costs,
                        real_net_rs=net, roi_pct=round(net / margin * 100, 2))
    if std is not None or prem.get('ltp_net_rs') is not None:
        prem['cost_basis'] = 'option_costs_2027_v3'


def clear_real_premium(prem: dict) -> None:
    prem.update({'exit': None, 'real_net_rs': None, 'best_bid': None,
                 'best_bid_ts_ist': None, 'best_bid_leg': None,
                 'margin_used_rs': None, 'costs_rs': None, 'gross_rs': None,
                 'roi_pct': None, 'ltp_basis': None, 'entry_ltp': None,
                 'exit_ltp': None, 'ltp_gross_rs': None, 'ltp_costs_rs': None,
                 'ltp_net_rs': None, 'ltp_roi_pct': None,
                 'ltp_entry_ts_ist': None, 'ltp_exit_ts_ist': None,
                 'exit_price_basis': None, 'best_observed_live_bid_net_rs': None,
            'basis': None, 'label': None, 'cost_basis': None,
            'ltp_entry_candle_t': None, 'ltp_exit_candle_t': None})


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
    ik = entry.get('instrument_key') or (s.get('option') or {}).get('instrument_key')
    lot = s['option']['lot']

    def eval_cost(a, b):
        try:
            c = cost_fn(a, b, lot, ik)
        except TypeError:
            c = cost_fn(a, b, lot)
        return round(c['total_costs'] if isinstance(c, dict) else c, 2)

    now_bid = _premium_leg(q, 'bid')
    if now_bid is None or entry_ask is None or entry_ask <= 0:
        clear_real_premium(prem)
        return
    obs_ts = _parse_ts_ist(now_bid.get('ts_ist'))
    entry_ts = _parse_ts_ist(entry.get('ts_ist'))
    exit_ts = _parse_ts_ist(s.get('exit_t'))
    if (exit_ts is not None and obs_ts is not None and obs_ts > exit_ts) or \
       (entry_ts is not None and obs_ts is not None and obs_ts < entry_ts):
        # Outside the causal [entry_t, exit_t] window: keep only a labelled observation.
        clear_real_premium(prem)
        prem['best_observed_live_bid_net_rs'] = round(
            (float(now_bid['fill']) - entry_ask) * lot
            - eval_cost(entry_ask, float(now_bid['fill'])), 1)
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
    gross = round((best - entry_ask) * lot, 2)
    costs = eval_cost(entry_ask, best)
    margin = round(entry_ask * lot, 2)
    net = round(gross - costs, 1)
    prem['margin_used_rs'] = margin
    prem['gross_rs'] = gross
    prem['costs_rs'] = costs
    prem['real_net_rs'] = net
    prem['roi_pct'] = round(net / margin * 100, 2)
    prem['basis'] = 'upstox_chain_bid_ask'
    prem['label'] = 'REAL CHAIN BID/ASK'
    prem['cost_basis'] = 'option_costs_2027_v3' if margin > 0 else None

CHART_DIR = HERE / 'live_charts'
CHART_DIR.mkdir(exist_ok=True)
DATA_DIR = HERE / 'live_data'
DATA_DIR.mkdir(exist_ok=True)
HISTORY_DIR = HERE / 'history'
HISTORY_DIR.mkdir(exist_ok=True)
_archived_dates: set[str] = set()


def history_dates() -> list[str]:
    idx = HISTORY_DIR / 'index.json'
    try:
        saved = json.loads(idx.read_text()) if idx.exists() else []
        dates = saved.get('dates', []) if isinstance(saved, dict) else saved
        return sorted(d for d in dates if isinstance(d, str))
    except Exception:
        return []


def archive_session(date_str: str) -> None:
    """Copy the day's full artifacts into history/<date>/ without deleting originals."""
    dest = HISTORY_DIR / date_str
    dest.mkdir(parents=True, exist_ok=True)
    for src, name in ((JSON_OUT, 'signals.json'),
                      (DATA_DIR / 'option_quotes.json', 'option_quotes.json'),
                      (DATA_DIR / 'telegram_alerts.json', 'telegram_alerts.json'),
                      (DATA_DIR / 'NIFTY.json', 'NIFTY.json'),
                      (DATA_DIR / 'SENSEX.json', 'SENSEX.json')):
        if src.exists():
            shutil.copy2(src, dest / name)
    dates = history_dates()
    if date_str not in dates:
        dates.append(date_str)
    (HISTORY_DIR / 'index.json').write_text(json.dumps({'dates': sorted(dates)}, indent=2))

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
    prev_opt = s.get('option') if isinstance(s.get('option'), dict) else {}
    opt = itm_option(s['symbol'], sig_spot, s['kind'])
    for k in ('instrument_key', 'expiry', 'trading_symbol'):
        if prev_opt.get(k):
            opt[k] = prev_opt[k]
    s.update(spot=sig_spot, entry_idx=entry_idx,
             entry_t=frame.index[entry_idx].isoformat(),
             stop=sig_spot - dirn * r,
             target=sig_spot + dirn * 2 * r,
             option=opt)

def classify_signal(s: dict, d: pd.DataFrame) -> None:
    """Realized outcome under full-size 1:2: stop = -0.5R, target = +1.0R."""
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
    realized_r = round(pts / s['depth'], 2) if s.get('depth') else 0.0
    s.update(status=status, exit_reason=reason, exit_price=exit_price,
             exit_t=exit_t if status == 'CLOSED' else None,
             realized_pts=round(pts, 2),
             r_mult=realized_r if status == 'CLOSED' else s.get('r_mult', 0.0))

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
        entry_p = prem.get('entry') if isinstance(prem, dict) else None
        exit_p = prem.get('exit') if isinstance(prem, dict) else None
        has_chain = bool(entry_p and entry_p.get('ask') is not None and exit_p)
        ba = (f"real bid/ask ₹{entry_p['bid']:.2f}/{entry_p['ask']:.2f}"
              if has_chain and entry_p.get('bid') is not None else "V3 OPTION OHLC (not bid/ask fill)")
        if prem and prem.get('real_net_rs') is not None:
            real = signed_rs(prem['real_net_rs'])
            rcol = UP if prem['real_net_rs'] >= 0 else DOWN
            fill_desc = (f"entry ask ₹{entry_p['ask']:.2f} → exit bid ₹{exit_p['fill']:.2f}"
                         if has_chain else
                         f"entry LTP ₹{prem.get('entry_ltp', 0):.2f} @{short_ts(prem.get('ltp_entry_ts_ist'))}"
                         f" → exit LTP ₹{prem.get('exit_ltp', 0):.2f} @{short_ts(prem.get('ltp_exit_ts_ist'))}")
            head = (f"REAL P&L ({ba}) · {fill_desc}"
                    f" · margin {fmt_rs(prem.get('margin_used_rs'))}"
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
                f" · ROI {fmt_roi(prem['ltp_roi_pct'])} · upstox_v3_option_ohlc"
                f" · V3 OPTION OHLC (not bid/ask fill)")

    live_rows, closed_rows, real_nets, margins, costs_list, ltp_nets = [], [], [], [], [], []
    for s in signals[::-1]:
        o = s['option']
        is_live = s.get('status', 'LIVE') == 'LIVE'
        state = 'LIVE' if is_live else 'CLOSED'
        pts = s.get('live_pts', 0.0) if is_live else s.get('realized_pts', 0.0)
        pcol = UP if pts >= 0 else DOWN
        real_rs, prem_detail, _prem_html = premium_of(s)
        if real_rs != 'n/a':
            real_nets.append(s['premium']['real_net_rs'])
            margins.append(s['premium'].get('margin_used_rs'))
            costs_list.append(s['premium'].get('costs_rs'))
            rcol = UP if s['premium']['real_net_rs'] >= 0 else DOWN
            rcol_attr = f' style="color:{rcol}"'
            real_cell = f'<span style="color:{rcol}">{real_rs}</span>'
            roi_cell = f'<span style="color:{rcol}">{fmt_roi(s["premium"].get("roi_pct"))}</span>'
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
            f'data-entry-ltp-ts-ist="{esc(prem.get("ltp_entry_ts_ist") or "") if is_ltp else ""}" '
            f'data-exit-ltp-ts-ist="{esc(prem.get("ltp_exit_ts_ist") or "") if is_ltp else ""}" '
            f'data-ltp-net-rs="{esc(fmt_rs(prem.get("ltp_net_rs"), signed=True) if is_ltp else "")}" '
            f'data-ltp-roi-pct="{esc(fmt_roi(prem.get("ltp_roi_pct")) if is_ltp else "")}" '
            f'data-ltp-gross-rs="{esc(fmt_rs(prem.get("ltp_gross_rs"), signed=True) if is_ltp else "")}" '
            f'data-ltp-costs-rs="{esc(rs_2(prem.get("ltp_costs_rs")) if is_ltp else "")}" '
        )
        row_key = esc(f'{s["symbol"]}|{tf}|{kind}|{bo}')
        row = (
            f'<tr class="card {"is-live" if is_live else "is-closed"}" data-symbol="{sym}" '
            f'data-tf="{tf}" data-kind="{kind}" data-key="{row_key}" '
            f'data-breakout="{bo}" data-status="{state}" data-label="{esc(label)}" '
            f'{prem_attrs}data-premium="{esc(prem_detail)}" title="{esc(note)}" '
            f"onclick=\"selectTrade('{sym}','{tf}','{kind}','{bo}',this)\">"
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

    if real_nets:
        real_sum = sum(real_nets)
        m_sum = sum(x for x in margins if x is not None)
        c_sum = sum(x for x in costs_list if x is not None)
        real_agg = ('REAL P&L <b style="color:{col}">{val}</b> · MARGIN ₹{m:,.0f}'
                    ' · COSTS ₹{c:,.0f} · {n} priced / {total} rows').format(
                        col=UP if real_sum >= 0 else DOWN, val=signed_rs(real_sum),
                        m=m_sum, c=c_sum, n=len(real_nets), total=len(signals))
    else:
        real_agg = f'REAL P&L n/a · MARGIN n/a · COSTS n/a · 0 priced / {len(signals)} rows'
    base_plain = ('NO ROW SELECTED · select a ledger row for its premium / decision details · '
                  'header + TOTAL summarize the current filter')
    base_prem = html.escape(base_plain)
    now = datetime.now(IST)
    today_iso = now.date().isoformat()
    date_choices = sorted(set(history_dates()) | {today_iso})
    min_date, max_date = date_choices[0], date_choices[-1]
    session_open = (now.weekday() < 5
                    and pd.Timestamp('09:15').time() <= now.time() < pd.Timestamp('15:30').time())
    default_sym = esc(signals[0]['symbol'] if signals else 'NIFTY')
    table_body = ('<tbody id="monitor-rows" class="monitor-rows"></tbody>'
                  '<tbody id="telegram-rows" class="telegram-rows" style="display:none"></tbody>')

    def raw_premium(p: dict) -> dict:
        ep, xp = (p.get('entry') or {}), (p.get('exit') or {})
        return {'entry': {'ask': _num(ep.get('ask')), 'bid': _num(ep.get('bid')),
                          'ts_ist': ep.get('ts_ist'),
                          'instrument_key': ep.get('instrument_key')} if ep else None,
                'exit': {'fill': _num(xp.get('fill')), 'ts_ist': xp.get('ts_ist'),
                         'instrument_key': xp.get('instrument_key')} if xp else None,
                'best_bid': _num(p.get('best_bid')),
                'best_bid_ts_ist': p.get('best_bid_ts_ist'),
                'margin_used_rs': _num(p.get('margin_used_rs')),
                'costs_rs': _num(p.get('costs_rs')),
                'gross_rs': _num(p.get('gross_rs')),
                'real_net_rs': _num(p.get('real_net_rs')),
                'roi_pct': _num(p.get('roi_pct')),
                'entry_ltp': _num(p.get('entry_ltp')),
                'exit_ltp': _num(p.get('exit_ltp')),
                'ltp_gross_rs': _num(p.get('ltp_gross_rs')),
                'ltp_costs_rs': _num(p.get('ltp_costs_rs')),
                'ltp_net_rs': _num(p.get('ltp_net_rs')),
                'ltp_roi_pct': _num(p.get('ltp_roi_pct')),
                'ltp_entry_ts_ist': p.get('ltp_entry_ts_ist'),
                'ltp_exit_ts_ist': p.get('ltp_exit_ts_ist'),
                'basis': p.get('basis'), 'label': p.get('label')}

    raw_signals = []
    for s in signals:
        o = s.get('option') or {}
        raw_signals.append({
            'key': f"{s['symbol']}|{s.get('tf', '1m')}|{s['kind']}|{s['t_breakout']}",
            'symbol': s['symbol'], 'tf': s.get('tf', '1m'), 'kind': s['kind'],
            'grade': s.get('grade'), 't_breakout': s['t_breakout'],
            'status': s.get('status', 'LIVE'), 'exit_reason': s.get('exit_reason', ''),
            'spot': _num(s.get('spot')), 'stop': _num(s.get('stop')),
            'target': _num(s.get('target')), 'spot_now': _num(s.get('spot_now')),
            'exit_price': _num(s.get('exit_price')), 'exit_t': s.get('exit_t'),
            'realized_pts': _num(s.get('realized_pts')), 'live_pts': _num(s.get('live_pts')),
            'r_mult': _num(s.get('r_mult')), 'hits': s.get('hits', ''),
            'option': {'type': o.get('type'), 'strike': _num(o.get('strike')),
                       'lot': o.get('lot'), 'instrument_key': o.get('instrument_key')},
            'premium': raw_premium(s.get('premium') if isinstance(s.get('premium'), dict) else {}),
        })

    def chart_name(value) -> str:
        name = Path(str(value or '')).name
        name = re.sub(r'_\d{8}(?=[_\.])', '', name)
        return re.sub(r'_IST\.png$', '.png', name, flags=re.I)

    reference_mtime = None
    for candidate in (DATA_DIR / 'telegram_alerts.json', JSON_OUT):
        if candidate.is_file():
            reference_mtime = candidate.stat().st_mtime
            break
    chart_candidates: dict[str, list[str]] = {}
    for path in sorted(CHART_DIR.glob('*.png')):
        if not path.is_file() or reference_mtime is None:
            continue
        # CHART_DIR is a cache; only trust images from the current JSON run, not stale namesakes.
        if not 0 <= reference_mtime - path.stat().st_mtime <= 900:
            continue
        chart_candidates.setdefault(chart_name(path.name), []).append('live_charts/' + quote(path.name))
    served_charts = {name: urls[0] for name, urls in chart_candidates.items() if len(urls) == 1}

    def served_chart_link(value) -> str:
        return served_charts.get(chart_name(value), '')

    try:
        tg_saved = json.loads((DATA_DIR / 'telegram_alerts.json').read_text()) if (DATA_DIR / 'telegram_alerts.json').exists() else {}
    except Exception:
        tg_saved = {}
    raw_telegram = []
    for a in (tg_saved.get('alerts', []) if isinstance(tg_saved, dict) else []):
        o = a.get('option') or {}
        raw_telegram.append({
            'key': f"{a.get('symbol')}|{a.get('tf') or '1m'}|{a.get('kind')}|{a.get('decision_ts')}",
            'symbol': a.get('symbol'), 'tf': a.get('tf'), 'kind': a.get('kind'),
            'grade': a.get('grade'), 't_breakout': a.get('decision_ts'),
            'decision_label_ist': a.get('decision_label_ist'),
            'alert_label_ist': a.get('alert_label_ist'),
            'pre_ref': a.get('pre_ref'), 'chart_path': served_chart_link(a.get('chart_path')),
            'neckline': _num(a.get('neckline')),
            'status': a.get('status', 'WATCH'), 'matched': bool(a.get('matched')),
            'spot': _num(a.get('entry')), 'stop': _num(a.get('stop')),
            'target': _num(a.get('target')), 'exit_price': _num(a.get('exit')),
            'spot_now': _num(a.get('spot_now')), 'exit_t': a.get('exit_t'),
            'realized_pts': _num(a.get('realized_pts')), 'live_pts': _num(a.get('live_pts')),
            'r_mult': _num(a.get('r_mult')),
            'option': {'type': (o or {}).get('type'), 'strike': _num((o or {}).get('strike')),
                       'lot': (o or {}).get('lot'), 'instrument_key': (o or {}).get('instrument_key')},
            'premium': raw_premium(a.get('premium') if isinstance(a.get('premium'), dict) else {}),
        })
    data_dates = []
    for row in raw_signals + raw_telegram:
        value = row.get('t_breakout')
        if not value:
            continue
        try:
            ts = pd.Timestamp(value)
            ts = ts.tz_convert(IST) if ts.tzinfo is not None else ts.tz_localize(IST)
            data_dates.append(ts.date().isoformat())
        except (TypeError, ValueError):
            continue
    data_iso = max(data_dates, default=today_iso)
    date_choices = sorted(set(date_choices) | {data_iso})
    min_date, max_date = date_choices[0], date_choices[-1]
    css = '''
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:#0b0e14;color:#e8e8e8;font:12px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-variant-numeric:tabular-nums;overflow:hidden}
.app{display:flex;flex-direction:column;height:100vh}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px;padding:0 12px;background:#13161c;border-bottom:1px solid #2c313b;flex:0 0 auto;overflow:hidden}
.brand{display:flex;align-items:center;gap:8px;white-space:nowrap;min-width:0}
.title{font-size:13px;font-weight:650;letter-spacing:.2px;color:#e8e8e8}
.tag{font-size:12px;color:#9ba3af;border-left:1px solid #2c313b;padding-left:8px}
.meta{display:flex;align-items:center;white-space:nowrap;min-width:0;overflow:hidden}
.kv{display:flex;align-items:center;gap:4px;padding:0 8px;border-left:1px solid #2c313b;color:#9ba3af}
.kv:first-child{border-left:0;padding-left:0}
.kv b{font-weight:600;color:#e8e8e8}
.dot{display:inline-block;width:6px;height:6px;border-radius:2px;background:#4ade80}
.dot.closed{background:#9ba3af}
.panes{display:flex;flex:1;min-height:0}
.pane{display:flex;flex-direction:column;min-height:0;min-width:0}
.pane-chart{display:flex;flex:0 0 36%;width:36%;height:100%;background:#0b0e14}
.pane-chart{position:relative}
.chart-status{position:absolute;left:12px;right:12px;top:96px;z-index:5;padding:8px 10px;border:1px solid #2c313b;background:#13161c;color:#c9d0d9;text-align:center;pointer-events:none}
.chart-status[hidden]{display:none}
.pane-ledger{flex:1 1 auto;width:auto;min-width:0;background:#0b0e14;border-left:1px solid #2c313b}
.pane-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:40px;padding:0 10px;border-bottom:1px solid #2c313b;background:#13161c;flex:0 0 auto;min-width:0;overflow:hidden}
.pane-title{font-size:12px;font-weight:650;letter-spacing:.6px;color:#e8e8e8}
.hd-info{font-size:12px;color:#9ba3af;display:flex;align-items:center;gap:6px;white-space:nowrap;min-width:0}
.seg{display:flex;align-items:center}
button{min-height:24px;font-family:inherit;font-size:12px;line-height:1.4;color:#c9d0d9;background:transparent;border:1px solid #2c313b;border-radius:4px;padding:4px 10px;cursor:pointer}
button:hover{color:#e8e8e8;background:#1f242d}
button.sym{border-radius:0;border-right:0}
button.sym:first-child{border-radius:4px 0 0 4px}
button.sym:last-child{border-radius:0 4px 4px 0;border-right:1px solid #2c313b}
button.sym.active,button.tf.active,button.otf.active,button.src.active{background:#1f242d;color:#e8e8e8;border-bottom:2px solid #38bdf8}
button.tf,button.otf,button.src{border-radius:0;border-right:0;padding:4px 5px}
button.tf:first-child,button.otf:first-child,button.src:first-child{border-radius:4px 0 0 4px}
button.tf:last-child,button.otf:last-child,button.src:last-child{border-radius:0 4px 4px 0;border-right:1px solid #2c313b}
button.clr{padding:4px 8px}
th[tabindex="0"]:focus-visible,tr[tabindex="0"]:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid #38bdf8;outline-offset:-2px}
a.chart-link{height:24px;min-height:24px;display:inline-flex;align-items:center;padding:0 6px;margin:0;vertical-align:middle}
.chart-unavailable{height:24px;min-height:24px;display:inline-flex;align-items:center;padding:0 6px;margin:0;vertical-align:middle;color:#9ba3af;cursor:default}
td.option-cell{padding-top:0;padding-bottom:0}
#tv-attr-logo{min-width:35px;min-height:24px!important;height:24px!important;display:inline-flex;align-items:center;overflow:visible}
.pane-chart td div[style*="overflow: hidden"] canvas{display:block}
.watch-only{color:#9ba3af;font-size:12px;background:#10141c}
.scroll-status{display:flex;align-items:center;justify-content:center;gap:12px;flex:0 0 auto;min-height:30px;padding:3px 10px;border-top:1px solid #2c313b;background:#13161c;font-size:12px;color:#c9d0d9}
.scroll-hint{color:#38bdf8;font-weight:600;white-space:nowrap}
.source-badge{color:#38bdf8;border-left:1px solid #2c313b;padding-left:12px}
.filter-bar{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex:0 0 auto;padding:4px 10px;border-bottom:1px solid #2c313b;background:#13161c;font-size:12px;white-space:nowrap;overflow:hidden}
.flt-lead{color:#9ba3af;font-weight:600;letter-spacing:.4px}
select{font-family:inherit;font-size:12px;line-height:1.25;color:#e8e8e8;background:#1f242d;border:1px solid #2c313b;border-radius:4px;height:24px;padding:0 6px;cursor:pointer}
select:focus,input[type=date]:focus{outline:1px solid #38bdf8}
input[type=date]{font-family:inherit;font-size:12px;color:#e8e8e8;background:#1f242d;border:1px solid #2c313b;border-radius:4px;height:24px;padding:0 6px;color-scheme:dark}
.flt-count{margin-left:auto;color:#38bdf8}
a{color:#38bdf8;text-decoration:none}
a:hover{text-decoration:underline}
.legend{display:flex;align-items:center;gap:6px;color:#9ba3af}
.sw{display:inline-block;width:8px;height:8px;border-radius:2px}
.chart-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px;padding:6px 10px;border-bottom:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto}
#lc-chart{flex:1 1 0;min-height:0;width:100%}
.opt-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:30px;padding:6px 10px;border-top:1px solid #2c313b;border-bottom:1px solid #1e232c;background:#13161c;color:#e8e8e8;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden}
#opt-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.opt-hd .hd-info{flex:0 0 auto}
#lc-option{flex:1 1 0;min-height:0;width:100%}
.opt-empty{padding:5px 10px;border-top:1px solid #1e232c;background:#13161c;color:#9ba3af;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chart-foot{padding:5px 10px;border-top:1px solid #2c313b;color:#9ba3af;font-size:12px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.table-wrap{flex:1 1 auto;min-height:0;min-width:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#4b5563 #13161c;overscroll-behavior:contain}
.table-wrap::-webkit-scrollbar{width:10px;height:10px}
.table-wrap::-webkit-scrollbar-track{background:#13161c}
.table-wrap::-webkit-scrollbar-thumb{background:#4b5563;border:2px solid #13161c;border-radius:4px}
table.ledger{border-collapse:collapse;width:100%;table-layout:auto;font-size:12px}
.table-wrap table.ledger{min-width:1420px}
table.ledger thead th{position:sticky;top:0;z-index:2;background:#13161c;color:#9ba3af;font-weight:600;font-size:12px;text-align:left;padding:5px 8px;border-bottom:1px solid #2c313b;white-space:nowrap}
table.ledger td{padding:4px 8px;line-height:1.25;white-space:nowrap;border-bottom:1px solid #1e232c;color:#e8e8e8}
table.ledger tr.card{cursor:pointer}
table.ledger tr.card:hover td{background:#1a1f28}
table.ledger tr.card.active td{background:#172532}
table.ledger tr.card.active td:first-child{border-left:2px solid #38bdf8}
table.ledger tr.group td{background:#13161c;color:#9ba3af;font-weight:600;letter-spacing:.4px;padding:5px 8px;border-bottom:1px solid #2c313b}
table.ledger tfoot tr.totals td{position:sticky;bottom:0;z-index:2;background:#13161c;color:#38bdf8;font-weight:600;padding:5px 8px;border-top:1px solid #2c313b;border-bottom:0;white-space:nowrap}
table.ledger tfoot tr.totals td.n{text-align:right;font-variant-numeric:tabular-nums}
table.ledger thead th{cursor:pointer;user-select:none}
table.ledger thead th:hover{color:#e8e8e8}
.sort-ind{color:#38bdf8;margin-left:4px;font-size:12px}
table.ledger thead th.c,table.ledger td.c{text-align:center}
table.ledger thead th.n,table.ledger td.n{text-align:right;font-variant-numeric:tabular-nums}
td.t{font-variant-numeric:tabular-nums;color:#c9d0d9}
td.stop{color:#fb7185}
.muted{color:#9ba3af}
.badge{display:inline-block;font-size:12px;font-weight:600;line-height:14px;padding:0 5px;border-radius:4px;letter-spacing:.3px}
.badge.live{color:#38bdf8;background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.35)}
.badge.closed{color:#c9d0d9;background:#1f242d;border:1px solid #2c313b}
.badge.watch{color:#9ba3af;background:#10141c;border:1px solid #2c313b}
.ledger-foot{flex:0 0 auto;padding:5px 10px;border-top:1px solid #2c313b;background:#13161c;color:#9ba3af;font-size:12px;line-height:1.25;white-space:normal;word-break:break-word}
'''
    HTML_OUT.write_text(f'''<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="60"><title>NIFTY / SENSEX W/M — trade terminal</title>
<style>{css}</style></head><body>
<div class="app">
<header class="topbar">
  <div class="brand"><span class="title">NIFTY / SENSEX · W/M → ITM CE / PE</span><span class="tag">ADVISORY</span></div>
  <div class="meta">
    <span class="kv"><i class="dot {'open' if session_open else 'closed'}"></i>{'OPEN' if session_open else 'CLOSED'}</span>
    <span class="kv">{html.escape(hdt(now))}</span>
    <span class="kv" id="header-agg" title="All filtered rows · real option costs">{real_agg}</span>
  </div>
</header>
<main class="panes">
  <section class="pane pane-chart" id="chart-pane" aria-label="Market and option charts">
    <div class="pane-hd">
      <div class="seg">
        <button class="sym" data-sym="NIFTY" onclick="loadSym('NIFTY')">NIFTY</button>
        <button class="sym" data-sym="SENSEX" onclick="loadSym('SENSEX')">SENSEX</button>
      </div>
      <div class="hd-info"><span class="seg"><button class="tf" onclick="setTf('1m')">1m</button><button class="tf active" onclick="setTf('5m')">5m</button><button class="tf" onclick="setTf('15m')">15m</button><button class="tf" onclick="setTf('30m')">30m</button></span><span class="legend"><i class="sw" style="background:#4ade80"></i><i class="sw" style="background:#fb7185"></i><i class="sw" style="background:#38bdf8"></i></span><button class="clr" onclick="clearTrade()">CLEAR</button></div>
    </div>
    <div class="chart-meta"><span id="sel-label">ALL TRADES · latest signal markers</span><span><span id="tf-label">5m</span> CANDLES · IST · LIVE / CLOSED MARKERS</span></div>
    <div id="lc-chart"></div>
    <div id="chart-status" role="status" aria-live="polite" hidden></div>
    <div class="opt-hd"><span id="opt-title">REAL OPTION PREMIUM · CE / PE · IST</span><div class="hd-info"><span class="seg"><button class="otf" onclick="setOptTf('1m')">1m</button><button class="otf active" onclick="setOptTf('5m')">5m</button><button class="otf" onclick="setOptTf('15m')">15m</button></span><span id="opt-provenance" class="muted">V3 OHLC · NOT BID/ASK</span></div></div>
    <div id="lc-option"></div>
    <div id="opt-empty" class="opt-empty">Select a ledger row to view real option OHLC candles.</div>
    <div class="chart-foot">CLICK A LEDGER ROW TO ISOLATE ITS ENTRY / EXIT MARKERS · REFRESHES 60S</div>
  </section>
  <section class="pane pane-ledger" id="ledger-pane">
    <div class="pane-hd"><span class="pane-title">TRADE LEDGER</span><div class="hd-info"><span class="seg"><button class="src active" onclick="setLedgerSource('monitor')">Monitor</button><button class="src" onclick="setLedgerSource('telegram')">Telegram alerts</button></span><span id="source-badge" class="source-badge">Source: monitor</span><span id="pane-count">{len(signals)} TRADES · {len(live_rows)} LIVE / {len(closed_rows)} CLOSED</span></div></div>
    <div class="filter-bar" id="filter-bar">
      <span class="flt-lead">DATE</span>
      <input type="date" id="date-picker" min="{min_date}" max="{max_date}" value="{data_iso}" onchange="loadDate()">
      <span class="flt-lead">FILTER</span>
      <span id="filter-count" class="flt-count"></span>
      <select id="tf-filter" onchange="applyFilters()"><option value="ALL">TF ALL</option><option value="1m">TF 1m</option><option value="5m">TF 5m</option><option value="15m">TF 15m</option><option value="30m">TF 30m</option></select>
      <select id="sym-filter" onchange="applyFilters()"><option value="ALL">SYM ALL</option><option value="NIFTY">NIFTY</option><option value="SENSEX">SENSEX</option></select>
      <select id="status-filter" onchange="applyFilters()"><option value="ALL">STATE ALL</option><option value="LIVE">LIVE</option><option value="CLOSED">CLOSED</option><option value="WATCH">WATCH</option></select>
    </div>
    <div class="table-wrap" id="ledger-scroll" tabindex="0" role="region" aria-label="Trade ledger; scroll horizontally for all 17 columns and vertically for rows" aria-describedby="ledger-scroll-hint">
      <table class="ledger">
        <thead><tr>
          <th class="c" tabindex="0" role="columnheader" aria-sort="none" data-sort="status" data-label="Status" onclick="sortLedger('status')" onkeydown="keySort(event,'status')">Status</th>
          <th tabindex="0" role="columnheader" aria-sort="none" data-sort="time" data-label="Time (IST)" onclick="sortLedger('time')" onkeydown="keySort(event,'time')">Time (IST)</th>
          <th tabindex="0" role="columnheader" aria-sort="none" data-sort="symbol" data-label="Symbol · TF" onclick="sortLedger('symbol')" onkeydown="keySort(event,'symbol')">Symbol · TF</th>
          <th tabindex="0" role="columnheader" aria-sort="none" data-sort="setup" data-label="Setup" onclick="sortLedger('setup')" onkeydown="keySort(event,'setup')">Setup</th>
          <th tabindex="0" role="columnheader" aria-sort="none" data-sort="option" data-label="Option" onclick="sortLedger('option')" onkeydown="keySort(event,'option')">Option</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="entry" data-label="Entry" onclick="sortLedger('entry')" onkeydown="keySort(event,'entry')">Entry</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="stop" data-label="Stop" onclick="sortLedger('stop')" onkeydown="keySort(event,'stop')">Stop</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="target" data-label="Target (1R)" onclick="sortLedger('target')" onkeydown="keySort(event,'target')">Target (1R)</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="exit" data-label="Exit" onclick="sortLedger('exit')" onkeydown="keySort(event,'exit')">Exit</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="pts" data-label="Pts" onclick="sortLedger('pts')" onkeydown="keySort(event,'pts')">Pts</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="r" data-label="R" onclick="sortLedger('r')" onkeydown="keySort(event,'r')">R</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="margin" data-label="Margin ₹" onclick="sortLedger('margin')" onkeydown="keySort(event,'margin')">Margin ₹</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="costs" data-label="Costs ₹" onclick="sortLedger('costs')" onkeydown="keySort(event,'costs')">Costs ₹</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="gross" data-label="Gross ₹" onclick="sortLedger('gross')" onkeydown="keySort(event,'gross')">Gross ₹</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="net" data-label="Net ₹" onclick="sortLedger('net')" onkeydown="keySort(event,'net')">Net ₹</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="roi" data-label="ROI %" onclick="sortLedger('roi')" onkeydown="keySort(event,'roi')">ROI %</th>
          <th class="n" tabindex="0" role="columnheader" aria-sort="none" data-sort="ltp" data-label="V3 LTP ₹" onclick="sortLedger('ltp')" onkeydown="keySort(event,'ltp')">V3 LTP ₹</th>
        </tr></thead>
        {table_body}
        <tfoot><tr class="totals">
          <td class="c" title="All filtered rows">TOTAL</td><td class="t" id="total-count" title="All filtered rows">0 rows</td>
          <td></td><td></td><td></td><td class="n"></td><td class="n"></td><td class="n"></td><td class="n"></td>
          <td class="n" id="tot-pts">n/a</td><td class="n" id="tot-r">n/a</td>
          <td class="n" id="tot-margin">n/a</td><td class="n" id="tot-costs">n/a</td>
          <td class="n" id="tot-gross">n/a</td><td class="n" id="tot-net">n/a</td>
          <td class="n" id="tot-roi" title="mean of numeric ROIs">n/a</td>
          <td class="n" id="tot-ltp">n/a</td>
        </tr></tfoot>
      </table>
    </div>
    <div class="scroll-status" id="ledger-scroll-status">
      <span class="scroll-hint" id="ledger-scroll-hint" title="Scroll horizontally for all 17 columns and vertically for rows">SCROLL ↔ 17 COLS · ↕ ROWS</span>
    </div>
    <div class="ledger-foot" id="prem-line">{base_prem}</div>
  </section>
</main>
</div>
<script src="lc.js"></script>
<script>
// lc.js 5.2.1 draws series-marker labels with fillText only. Give just those
// labels a dark halo so their ink stays separated from same-color candles.
if (typeof CanvasRenderingContext2D !== 'undefined') {{
  (function() {{
    var nativeMarkerFillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y) {{
      var node = this.canvas, inTradeChart = false;
      while (node) {{
        if (node.id === 'lc-chart' || node.id === 'lc-option') {{ inTradeChart = true; break; }}
        node = node.parentElement;
      }}
      if (inTradeChart && /^(ENTRY|STOP|TGT|EXIT)/.test(String(text))) {{
        this.save();
        this.strokeStyle = '#020617';
        this.lineWidth = 3;
        this.lineJoin = 'round';
        if (arguments.length >= 4) this.strokeText.apply(this, arguments);
        else this.strokeText(text, x, y);
        this.restore();
      }}
      return nativeMarkerFillText.apply(this, arguments);
    }};
  }})();
}}
var basePrem = {json.dumps(base_plain, ensure_ascii=False)};
var defaultSym = '{default_sym}';
var monitorCountText = '{len(signals)} TRADES · {len(live_rows)} LIVE / {len(closed_rows)} CLOSED';
var todayIso = '{today_iso}', dataIso = '{data_iso}', archiveData = null, setupMap = {json.dumps(SETUP_LABELS, ensure_ascii=False)};
var chartLinks = {json.dumps(served_charts, ensure_ascii=False)};
var rawSignals = {json.dumps(raw_signals, ensure_ascii=False, default=str)};
var rawTelegram = {json.dumps(raw_telegram, ensure_ascii=False, default=str)};
function chartTickLabel(t, kind) {{
  var types = LightweightCharts.TickMarkType || {{}}, options = {{timeZone: 'Asia/Kolkata'}};
  if (kind === types.Year) {{
    options.day = '2-digit'; options.month = 'short'; options.year = 'numeric';
  }} else if (kind === types.Month) {{
    options.month = 'short'; options.year = 'numeric';
  }} else if (kind === types.DayOfMonth) {{
    options.day = '2-digit'; options.month = 'short';
    options.hour = '2-digit'; options.minute = '2-digit'; options.hour12 = false;
  }} else {{
    options.hour = '2-digit'; options.minute = '2-digit'; options.hour12 = false;
    if (kind === types.TimeWithSeconds) options.second = '2-digit';
  }}
  var label = new Date(t * 1000).toLocaleString('en-IN', options).replace(',', '');
  return kind === types.Time || kind === types.TimeWithSeconds ? label + ' IST' : label;
}}
var tickMeasureContext = null;
function edgeSafeChartTick(api, containerId, t, label) {{
  if (!api || typeof api.timeScale !== 'function') return label;
  var scale = api.timeScale();
  if (typeof scale.timeToCoordinate !== 'function') return label;
  var canvas = document.querySelector('#' + containerId + ' canvas');
  var x = scale.timeToCoordinate(t);
  var width = canvas ? canvas.getBoundingClientRect().width : 0;
  var labelWidth = String(label).length * 7;
  if (typeof document.createElement === 'function') {{
    if (!tickMeasureContext) tickMeasureContext = document.createElement('canvas').getContext('2d');
    if (tickMeasureContext) {{
      tickMeasureContext.font = '12px system-ui, sans-serif';
      labelWidth = tickMeasureContext.measureText(label).width;
    }}
  }}
  var padding = Math.ceil(labelWidth / 2) + 6;
  return x == null || !width || labelWidth > width - 12 || x < padding || x > width - padding ? '' : label;
}}
function edgeSafePriceTicks(seriesApis, containerId, prices) {{
  var apis = (seriesApis || []).filter(api => api && typeof api.priceToCoordinate === 'function');
  var formatter = apis.length && typeof apis[0].priceFormatter === 'function' ? apis[0].priceFormatter() : null;
  var labels = prices.map(price => formatter && typeof formatter.format === 'function'
    ? formatter.format(price) : Number(price).toFixed(2));
  if (!apis.length) return labels;
  var lastCoordinates = [];
  apis.forEach(api => {{
    var lastValue = typeof api.lastValueData === 'function' ? api.lastValueData(false) : null;
    var value = lastValue && !lastValue.noData ? lastValue.price : null;
    if (value == null && typeof api.data === 'function') {{
      var data = api.data(), last = data[data.length - 1];
      value = last ? (last.close != null ? last.close : last.value) : null;
    }}
    if (value == null || !isFinite(Number(value))) return;
    var coordinate = api.priceToCoordinate(Number(value));
    if (typeof coordinate === 'number' && isFinite(coordinate)) lastCoordinates.push(coordinate);
  }});
  var canvas = document.querySelector('#' + containerId + ' canvas');
  var height = canvas ? canvas.getBoundingClientRect().height : 0;
  return prices.map((price, index) => {{
    var coordinate = apis[0].priceToCoordinate(Number(price));
    if (typeof coordinate !== 'number' || !isFinite(coordinate)) return labels[index];
    // Omit ticks whose 12px text would be clipped at either canvas edge.
    if (height > 0 && (coordinate < 10 || coordinate > height - 10)) return '';
    // Axis labels are 17px high; preserve a 4px gap around every last-value tag.
    for (var i = 0; i < lastCoordinates.length; i++) {{
      if (Math.abs(coordinate - lastCoordinates[i]) < 21) return '';
    }}
    return labels[index];
  }});
}}
var chart = LightweightCharts.createChart('lc-chart', {{
  autoSize: true,
  layout: {{ background: {{ color: '#0b0e14' }}, textColor: '#9ba3af', fontFamily: 'system-ui, sans-serif', fontSize: 12 }},
  grid: {{ vertLines: {{ color: '#1e232c' }}, horzLines: {{ color: '#1e232c' }} }},
  crosshair: {{ vertLine: {{ color: '#4b5563' }}, horzLine: {{ color: '#4b5563' }} }},
  rightPriceScale: {{ borderColor: '#2c313b', entireTextOnly: true }},
  timeScale: {{ borderColor: '#2c313b', timeVisible: true, secondsVisible: false, rightOffset: 16,
    tickMarkFormatter: (t, kind) => edgeSafeChartTick(chart, 'lc-chart', t, chartTickLabel(t, kind)) }},
  localization: {{ timeFormatter: v => new Date(v * 1000).toLocaleString('en-IN', {{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }}) + ' IST',
    tickmarksPriceFormatter: prices => edgeSafePriceTicks([series], 'lc-chart', prices) }}
}});
var series = chart.addSeries(LightweightCharts.CandlestickSeries, {{ upColor: '#4ade80', downColor: '#fb7185', borderVisible: false, wickUpColor: '#4ade80', wickDownColor: '#fb7185' }});
var mk = null, selSym = null, selBo = null, selKey = null, selWatch = false, selTf = '5m', selOptTf = '5m',
    ledgerSrc = 'monitor', telegramAlerts = null, lastOptSelection = null,
    sortCol = null, sortAsc = false,
    focusRange = null, symRequestSeq = 0, optRequestSeq = 0;
function escHtml(v) {{
  return String(v == null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}}
function cellNum(v, dec, money, signed) {{
  if (v == null) return '—';
  var n = Number(v);
  if (!isFinite(n)) return '—';
  if (money) return (n < 0 ? '-' : (signed ? '+' : '')) + '₹' + Math.abs(Math.round(n)).toLocaleString('en-IN');
  return (signed && n > 0 ? '+' : '') + n.toFixed(dec);
}}
function showDateEmpty(date) {{
  ++symRequestSeq; ++optRequestSeq;
  archiveData = null;
  dateEmpty = date;
  selBo = null; selKey = null; focusRange = null; lastOptSelection = null;
  selWatch = false;
  series.setData([]);
  if (mk) mk.setMarkers([]);
  var status = document.getElementById('chart-status');
  status.textContent = 'No market candles for ' + date;
  status.hidden = false;
  document.getElementById('sel-label').textContent = 'NO MARKET DATA · ' + date;
  document.getElementById('prem-line').textContent = 'No archived trades for ' + date;
  applyFilters();
  document.getElementById('opt-title').textContent = 'NO OPTION DATA · ' + date;
  document.getElementById('opt-title').title = 'No option candles for ' + date;
  document.getElementById('opt-provenance').textContent = 'PREMIUM N/A';
  optEmpty('No option candles for ' + date);
}}
function servedChartName(value) {{
  var parts = String(value || '').split('/'), name = parts[parts.length - 1].split(String.fromCharCode(92)).pop();
  return name.replace(/_[0-9]{{8}}(?=[_.])/g, '').replace(/_IST[.]png$/i, '.png');
}}
function servedChartPath(value, stamp) {{
  var ep = istTsToEpoch(stamp);
  if (ep == null || new Date((ep + 19800) * 1000).toISOString().slice(0, 10) !== dataIso) return '';
  var name = servedChartName(value);
  return name && chartLinks[name] ? chartLinks[name] : '';
}}
function normRaw(a, isTelegram) {{
  var o = a.option || {{}}, p = a.premium || {{}}, stamp = a.t_breakout || a.decision_ts || '';
  var k = a.symbol && stamp ? (a.symbol + '|' + (a.tf || '1m') + '|' + (a.kind || '') + '|' + stamp)
    : (a.key || (a.symbol + '|' + (a.tf || '1m') + '|' + (a.kind || '') + '|' + stamp));
  return {{
    key: k, symbol: a.symbol, tf: a.tf || '1m', kind: a.kind || '',
    grade: a.grade, t_breakout: stamp,
    decision_label_ist: a.decision_label_ist, alert_label_ist: a.alert_label_ist,
    pre_ref: a.pre_ref, chart_path: servedChartPath(a.chart_path, stamp), neckline: a.neckline,
    status: a.status || (isTelegram ? 'WATCH' : 'LIVE'),
    matched: isTelegram ? !!a.matched : true,
    exit_reason: a.exit_reason || '', spot: a.spot !== undefined ? a.spot : a.entry, stop: a.stop, target: a.target,
    spot_now: a.spot_now, exit_price: a.exit_price !== undefined ? a.exit_price : a.exit,
    exit_t: a.exit_t, realized_pts: a.realized_pts, live_pts: a.live_pts,
    r_mult: a.r_mult, hits: a.hits || '',
    option: {{type: o.type, strike: o.strike, lot: o.lot, instrument_key: o.instrument_key}},
    premium: isTelegram && !a.matched ? {{}} : (p || {{}})
  }};
}}
function modelRows() {{
  if (dateEmpty) return [];
  if (archiveData) {{
    var src = ledgerSrc === 'telegram'
      ? ((archiveData.telegram && archiveData.telegram.alerts) || [])
      : (archiveData.signals || []);
    return src.map(a => normRaw(a, ledgerSrc === 'telegram'));
  }}
  return (ledgerSrc === 'telegram' ? rawTelegram : rawSignals).map(a => normRaw(a, ledgerSrc === 'telegram'));
}}
function fmtIsoShort(iso) {{
  if (!iso) return '';
  var ep = istTsToEpoch(iso);
  if (ep == null) return String(iso).slice(11, 16) + ' IST';
  var d = new Date((ep + 19800) * 1000);
  var h = d.getUTCHours(), m = d.getUTCMinutes();
  var ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap + ' IST';
}}
function fmtMoney(v, signed) {{
  if (v == null || !isFinite(v)) return '—';
  var n = Math.round(v);
  return (n < 0 ? '-' : (signed && n > 0 ? '+' : '')) + '₹' + Math.abs(n).toLocaleString('en-IN');
}}
function fmtNum(v, dec, signed) {{
  if (v == null || !isFinite(v)) return '—';
  return (signed && v > 0 ? '+' : '') + Number(v).toFixed(dec);
}}
function fmtPct(v) {{
  if (v == null || !isFinite(v)) return '—';
  return (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%';
}}
function fmtRs2(v) {{
  if (v == null || !isFinite(v)) return '—';
  return '₹' + Number(v).toFixed(2);
}}
function ltpDetailText(p) {{
  if (p.ltp_net_rs == null) return '';
  return 'V3 LTP ' + fmtRs2(p.entry_ltp) + ' → ' + fmtRs2(p.exit_ltp)
    + ' · gross ' + fmtMoney(p.ltp_gross_rs, true) + ' · costs ' + fmtMoney(p.ltp_costs_rs, false)
    + ' · net ' + fmtMoney(p.ltp_net_rs, true) + ' · ROI ' + fmtPct(p.ltp_roi_pct)
    + ' · ' + (p.basis || 'upstox_v3_option_ohlc') + ' · '
    + (p.label || 'V3 OPTION OHLC (not bid/ask fill)');
}}
function rawVal(r, col) {{
  var p = r.premium || {{}}, o = r.option || {{}};
  if (col === 'time') {{ var t = istTsToEpoch(r.t_breakout); return t == null ? -Infinity : t; }}
  if (col === 'status') return ledgerSrc === 'telegram' && !r.matched ? 'WATCH' : (r.status || '');
  if (col === 'symbol') return (r.symbol || '') + ' ' + (r.tf || '1m');
  if (col === 'setup') return (r.kind || '') + ' · ' + (setupMap[String(r.grade || '').toUpperCase()] || r.grade || '');
  if (col === 'option') return (o.type || '') + ' ' + (o.strike != null ? Number(o.strike).toFixed(0) : '');
  var map = {{entry: r.spot, stop: r.stop, target: r.target,
             exit: r.status === 'LIVE' ? r.spot_now : r.exit_price,
             pts: r.status === 'LIVE' ? r.live_pts : r.realized_pts,
             r: r.r_mult, margin: p.margin_used_rs, costs: p.costs_rs,
             gross: p.gross_rs, net: p.real_net_rs, roi: p.roi_pct, ltp: p.ltp_net_rs}};
  return map[col] == null ? -Infinity : Number(map[col]);
}}
function rowMatches(r) {{
  var tf = document.getElementById('tf-filter').value;
  var sym = document.getElementById('sym-filter').value;
  var st = document.getElementById('status-filter').value;
  if (tf !== 'ALL' && (r.tf || '1m') !== tf) return false;
  if (sym !== 'ALL' && r.symbol !== sym) return false;
  if (st !== 'ALL') {{
    var rs = ledgerSrc === 'telegram' && !r.matched ? 'WATCH'
      : (r.status === 'LIVE' || r.status === 'CLOSED' ? r.status : 'WATCH');
    if (rs !== st) return false;
  }}
  return true;
}}
function filteredSortedRows() {{
  var rows = modelRows().map((r, index) => ({{r: r, index: index}})).filter(x => rowMatches(x.r));
  var groupRank = r => r.matched === false ? 2 : (r.status === 'LIVE' ? 0 : (r.status === 'CLOSED' ? 1 : 2));
  if (sortCol) {{
    rows.sort(function(a, b) {{
      var va = rawVal(a.r, sortCol), vb = rawVal(b.r, sortCol);
      var aMissing = typeof va === 'number' && !isFinite(va);
      var bMissing = typeof vb === 'number' && !isFinite(vb);
      if (aMissing !== bMissing) return aMissing ? 1 : -1;
      var cmp = (typeof va === 'number' && typeof vb === 'number')
        ? (va === vb ? 0 : (va < vb ? -1 : 1)) : String(va).localeCompare(String(vb));
      if (cmp !== 0) return sortAsc ? cmp : -cmp;
      return String(a.r.key).localeCompare(String(b.r.key)) || (a.index - b.index);
    }});
  }} else {{
    rows.sort((a, b) => (groupRank(a.r) - groupRank(b.r)) || (a.index - b.index));
  }}
  return rows.map(x => x.r);
}}
function premiumNote(r) {{
  var p = r.premium || {{}};
  if (r.matched === false) return 'WATCH ONLY · no option position · premium not applicable';
  if (p.real_net_rs == null) return 'REAL PREMIUM UNAVAILABLE';
  return (p.label || 'REAL P&L') + ' · margin ' + fmtMoney(p.margin_used_rs, false)
    + ' · costs ' + fmtMoney(p.costs_rs, false) + ' · gross ' + fmtMoney(p.gross_rs, true)
    + ' · ROI ' + fmtPct(p.roi_pct) + ' · real net ' + fmtMoney(p.real_net_rs, true);
}}
function rowAttrs(r) {{
  var p = r.premium || {{}}, o = r.option || {{}}, ep = p.entry || {{}}, xp = p.exit || {{}};
  var key = escHtml(r.key), pts = r.status === 'LIVE' ? r.live_pts : r.realized_pts;
  return 'data-symbol="' + escHtml(r.symbol) + '" data-tf="' + escHtml(r.tf) + '" data-kind="' + escHtml(r.kind) + '" '
    + 'data-key="' + key + '" data-breakout="' + escHtml(r.t_breakout) + '" '
    + 'data-status="' + (r.status === 'LIVE' || r.status === 'CLOSED' ? r.status : 'WATCH') + '" '
    + 'data-label="' + escHtml((r.symbol || '') + ' ' + (r.tf || '') + ' · ' + (r.kind || '') + ' · ' + fmtIsoShort(r.t_breakout)) + '" '
    + 'data-option="' + (o.type ? escHtml(o.type + ' ' + Number(o.strike).toFixed(0) + ' · lot ' + (o.lot == null ? '—' : o.lot)) : '') + '" '
    + 'data-option-instrument-key="' + escHtml(o.instrument_key || '') + '" '
    + 'data-pts="' + (pts != null ? Number(pts).toFixed(1) : '') + '" '
    + 'data-r="' + (r.r_mult != null ? Number(r.r_mult).toFixed(2) : '') + '" '
    + 'data-entry-ask="' + (ep.ask != null ? fmtRs2(ep.ask) : '') + '" '
    + 'data-entry-bid="' + (ep.bid != null ? fmtRs2(ep.bid) : '') + '" '
    + 'data-entry-ts="' + (ep.ts_ist ? shortIst(ep.ts_ist) : '') + '" data-entry-ts-ist="' + escHtml(ep.ts_ist || '') + '" '
    + 'data-exit-bid="' + (xp.fill != null ? fmtRs2(xp.fill) : '') + '" '
    + 'data-exit-bid-ts="' + (xp.ts_ist ? shortIst(xp.ts_ist) : '') + '" data-exit-ts-ist="' + escHtml(xp.ts_ist || p.best_bid_ts_ist || '') + '" '
    + 'data-best-bid="' + (p.best_bid != null ? fmtRs2(p.best_bid) : '') + '" '
    + 'data-real-net="' + (p.real_net_rs != null ? fmtMoney(p.real_net_rs, true) : '') + '" '
    + 'data-ltp-net="' + (p.ltp_net_rs != null ? fmtMoney(p.ltp_net_rs, true) : '') + '" '
    + 'data-ltp-entry="' + (p.entry_ltp != null ? fmtRs2(p.entry_ltp) : '') + '" '
    + 'data-ltp-exit="' + (p.exit_ltp != null ? fmtRs2(p.exit_ltp) : '') + '" '
    + 'data-ltp-roi="' + (p.ltp_roi_pct != null ? fmtPct(p.ltp_roi_pct) : '') + '" '
    + 'data-ltp-detail="' + escHtml(ltpDetailText(p)) + '" '
    + 'data-entry-ltp="' + (p.entry_ltp != null ? fmtRs2(p.entry_ltp) : '') + '" '
    + 'data-exit-ltp="' + (p.exit_ltp != null ? fmtRs2(p.exit_ltp) : '') + '" '
    + 'data-entry-ltp-ts-ist="' + escHtml(p.ltp_entry_ts_ist || '') + '" '
    + 'data-exit-ltp-ts-ist="' + escHtml(p.ltp_exit_ts_ist || '') + '" '
    + 'data-ltp-net-rs="' + (p.ltp_net_rs != null ? fmtMoney(p.ltp_net_rs, true) : '') + '" '
    + 'data-ltp-roi-pct="' + (p.ltp_roi_pct != null ? fmtPct(p.ltp_roi_pct) : '') + '" '
    + 'data-ltp-gross-rs="' + (p.ltp_gross_rs != null ? fmtMoney(p.ltp_gross_rs, true) : '') + '" '
    + 'data-ltp-costs-rs="' + (p.ltp_costs_rs != null ? fmtRs2(p.ltp_costs_rs) : '') + '" '
    + 'data-premium="' + escHtml(premiumNote(r)) + '"';
}}
function chartLink(r) {{
  if (r.chart_path) return ' <a class="chart-link" href="' + escHtml(r.chart_path)
    + '" target="_blank" rel="noopener" onclick="event.stopPropagation()" onkeydown="event.stopPropagation()">CHART</a>';
  return ' <span class="chart-unavailable" role="img" aria-label="Chart image unavailable"'
    + ' title="Chart image not included in this report">CHART N/A</span>';
}}
function buildRowHtml(r, isTelegram) {{
  var p = r.premium || {{}}, o = r.option || {{}}, isLive = r.status === 'LIVE';
  var st = isLive ? 'LIVE' : (r.status === 'CLOSED' ? 'CLOSED' : 'WATCH');
  var pts = isLive ? r.live_pts : r.realized_pts;
  var pc = pts == null ? '#9ba3af' : (pts >= 0 ? '#4ade80' : '#fb7185');
  var nc = p.real_net_rs != null ? (p.real_net_rs >= 0 ? '#4ade80' : '#fb7185') : '#9ba3af';
  var selected = r.key === selKey;
  var attrs = rowAttrs(r) + ' title="' + escHtml(r.exit_reason || (r.alert_label_ist || '')) + '" '
    + 'onclick="selectByKey(&quot;' + escHtml(r.key) + '&quot;,this)" '
    + 'onkeydown="keySelect(event,this)" tabindex="0" role="button" aria-pressed="' + (selected ? 'true' : 'false')
    + '" aria-label="Select ' + escHtml(r.key) + '"';
  var rowClass = (isLive ? 'is-live' : (st === 'CLOSED' ? 'is-closed' : 'is-watch')) + (selected ? ' active' : '');
  var badgeClass = isLive ? 'live' : (st === 'CLOSED' ? 'closed' : 'watch');
  var lead = '<tr class="card ' + rowClass + '" ' + attrs + '>'
    + `<td class="c"><span class='badge ${{badgeClass}}'>${{st}}</span></td>`
    + '<td class="t">' + escHtml(fmtIsoShort(r.t_breakout)) + '</td>'
    + '<td>' + escHtml(r.symbol + ' ' + r.tf) + '</td>'
    + '<td>' + escHtml((r.kind || '') + ' · ' + (setupMap[String(r.grade || '').toUpperCase()] || r.grade || '')) + '</td>';
  if (!isTelegram || r.matched) {{
    var optCell = o.type ? escHtml(o.type + ' ' + Number(o.strike).toFixed(0))
      : (r.pre_ref ? escHtml(r.pre_ref) : '—');
    if (isTelegram) optCell += chartLink(r);
    return lead + '<td class="option-cell">' + optCell + '</td>'
      + '<td class="n">' + fmtNum(r.spot, 2) + '</td>'
      + '<td class="n stop">' + fmtNum(r.stop, 2) + '</td>'
      + '<td class="n">' + fmtNum(r.target, 2) + '</td>'
      + '<td class="n">' + fmtNum(isLive ? r.spot_now : r.exit_price, 2) + '</td>'
      + '<td class="n" style="color:' + pc + '">' + fmtNum(pts, 1, true) + '</td>'
      + '<td class="n" style="color:' + pc + '">' + fmtNum(r.r_mult, 2, true) + '</td>'
      + '<td class="n">' + fmtMoney(p.margin_used_rs, false) + '</td>'
      + '<td class="n">' + fmtMoney(p.costs_rs, false) + '</td>'
      + '<td class="n">' + fmtMoney(p.gross_rs, true) + '</td>'
      + '<td class="n" style="color:' + nc + '" title="' + escHtml(premiumNote(r)) + '">' + fmtMoney(p.real_net_rs, true) + '</td>'
      + '<td class="n" style="color:' + nc + '">' + fmtPct(p.roi_pct) + '</td>'
      + '<td class="n" title="' + escHtml(ltpDetailText(p) || 'V3 LTP unavailable') + '">' + fmtMoney(p.ltp_net_rs, true) + '</td></tr>';
  }}
  var preCell = (r.pre_ref ? escHtml(r.pre_ref) : 'WATCH ONLY') + chartLink(r);
  return lead + '<td class="option-cell">' + preCell + '</td><td colspan="12" class="watch-only">WATCH ONLY · no option position · premium not applicable</td></tr>';
}}
function groupLabel(filtered, isTelegram) {{
  var live = filtered.filter(r => r.status === 'LIVE').length;
  var closed = filtered.filter(r => r.status === 'CLOSED').length;
  var watch = filtered.length - live - closed;
  return isTelegram
    ? (live + ' LIVE / ' + closed + ' CLOSED / ' + watch + ' WATCH · ' + filtered.length + ' rows')
    : (live + ' LIVE / ' + closed + ' CLOSED · ' + filtered.length + ' trades');
}}
function updateTotals(filtered) {{
  var values = {{
    pts: filtered.map(r => r.status === 'LIVE' ? r.live_pts : r.realized_pts),
    r: filtered.map(r => r.r_mult),
    margin: filtered.map(r => (r.premium || {{}}).margin_used_rs),
    costs: filtered.map(r => (r.premium || {{}}).costs_rs),
    gross: filtered.map(r => (r.premium || {{}}).gross_rs),
    net: filtered.map(r => (r.premium || {{}}).real_net_rs),
    roi: filtered.map(r => (r.premium || {{}}).roi_pct),
    ltp: filtered.map(r => (r.premium || {{}}).ltp_net_rs)
  }};
  Object.keys(values).forEach(function(k) {{
    values[k] = values[k].filter(v => v != null && v !== '' && isFinite(Number(v))).map(Number);
  }});
  var count = k => values[k].length;
  var sum = k => values[k].reduce((a, v) => a + v, 0);
  var money = (k, signed) => count(k) ? fmtMoney(sum(k), signed) : 'n/a';
  var priced = count('net');
  var totalCount = document.getElementById('total-count');
  totalCount.textContent = filtered.length + ' rows · ' + priced + ' priced';
  totalCount.title = filtered.length + ' filtered rows · ' + priced + ' numeric net values';
  document.getElementById('tot-pts').textContent = count('pts') ? fmtNum(sum('pts'), 1, true) : 'n/a';
  document.getElementById('tot-r').textContent = count('r') ? fmtNum(sum('r'), 2, true) : 'n/a';
  document.getElementById('tot-margin').textContent = money('margin', false);
  document.getElementById('tot-costs').textContent = money('costs', false);
  document.getElementById('tot-gross').textContent = money('gross', true);
  document.getElementById('tot-net').textContent = money('net', true);
  document.getElementById('tot-ltp').textContent = money('ltp', true);
  var roiEl = document.getElementById('tot-roi');
  roiEl.textContent = count('roi') ? fmtPct(sum('roi') / count('roi')) : 'n/a';
  var ids = {{pts: 'tot-pts', r: 'tot-r', margin: 'tot-margin', costs: 'tot-costs',
    gross: 'tot-gross', net: 'tot-net', roi: 'tot-roi', ltp: 'tot-ltp'}};
  Object.keys(ids).forEach(function(k) {{
    document.getElementById(ids[k]).title = count(k) + ' numeric / ' + filtered.length
      + ' filtered rows · unrounded source values';
  }});
  roiEl.title = 'mean of ' + count('roi') + ' numeric ROIs · ' + count('roi') + ' / '
    + filtered.length + ' filtered rows';
  var el = document.getElementById('header-agg');
  if (el) {{
    el.textContent = 'REAL P&L ' + money('net', true) + ' · MARGIN ' + money('margin', false)
      + ' · COSTS ' + money('costs', false) + ' · ' + priced + ' priced / ' + filtered.length + ' rows';
    el.title = priced + ' numeric net / ' + filtered.length
      + ' filtered rows · raw values summed once before display rounding';
  }}
  document.getElementById('pane-count').textContent = dateEmpty
    ? 'No archived trades for ' + dateEmpty
    : groupLabel(filtered, ledgerSrc === 'telegram')
      + (!filtered.length || priced < filtered.length || ledgerSrc === 'telegram'
        ? ' · ' + priced + ' priced / ' + filtered.length + ' rows' : '');
}}
function rowGroup(r, isTelegram) {{
  if (isTelegram && !r.matched) return 'WATCH';
  return r.status === 'LIVE' ? 'LIVE' : (r.status === 'CLOSED' ? 'CLOSED' : 'WATCH');
}}
function updateScrollHint() {{
  var wrap = document.getElementById('ledger-scroll');
  var x = wrap.scrollWidth > wrap.clientWidth + 1, y = wrap.scrollHeight > wrap.clientHeight + 1;
  document.getElementById('ledger-scroll-hint').textContent = x && y ? 'SCROLL ↔ 17 COLS · ↕ ROWS'
    : x ? 'SCROLL ↔ 17 COLS · ALL ROWS VISIBLE'
      : y ? 'SCROLL ↕ ROWS · ALL 17 COLS VISIBLE' : 'ALL 17 COLS · ALL ROWS VISIBLE';
}}
function renderLedger() {{
  var isTelegram = ledgerSrc === 'telegram';
  var all = modelRows(), filtered = filteredSortedRows();
  var out = '';
  if (!sortCol && filtered.length) {{
    var curGroup = null;
    filtered.forEach(function(r) {{
      var g = rowGroup(r, isTelegram);
      if (g !== curGroup) {{
        curGroup = g;
        var n = filtered.filter(x => rowGroup(x, isTelegram) === g).length;
        var unit = isTelegram ? (n === 1 ? ' row' : ' rows') : (n === 1 ? ' trade' : ' trades');
        out += '<tr class="group"><td colspan="17">' + escHtml(g + ' · ' + n + unit) + '</td></tr>';
      }}
      out += buildRowHtml(r, isTelegram);
    }});
  }} else {{
    filtered.forEach(function(r) {{ out += buildRowHtml(r, isTelegram); }});
  }}
  var tbody = document.getElementById(isTelegram ? 'telegram-rows' : 'monitor-rows');
  var date = dateEmpty || document.getElementById('date-picker').value;
  var empty = dateEmpty ? 'No archived trades for ' + date
    : (all.length ? 'No rows match the current filters · 0 of ' + all.length + (isTelegram ? ' rows' : ' trades')
      : (isTelegram ? 'No Telegram alerts for ' : 'No monitor trades for ') + date);
  tbody.innerHTML = out || '<tr class="group"><td colspan="17">' + escHtml(empty) + '</td></tr>';
  document.getElementById('filter-count').textContent = filtered.length + ' of ' + all.length + (isTelegram ? ' rows' : ' trades');
  updateTotals(filtered);
  if (!filtered.length) {{
    var scroll = document.getElementById('ledger-scroll');
    scroll.scrollLeft = 0; scroll.scrollTop = 0;
  }}
  updateScrollHint();
}}
function applyFilters() {{ renderLedger(); }}
var dateEmpty = null;
function sortLedger(col) {{
  if (sortCol === col) sortAsc = !sortAsc; else {{ sortCol = col; sortAsc = true; }}
  document.querySelectorAll('table.ledger thead th').forEach(function(th) {{
    var label = th.dataset.label || th.textContent.trim().replace(/ [▲▼]$/, '');
    var isActive = th.dataset.sort === sortCol;
    th.setAttribute('aria-sort', isActive ? (sortAsc ? 'ascending' : 'descending') : 'none');
    th.textContent = label + (isActive ? (sortAsc ? ' ▲' : ' ▼') : '');
  }});
  applyFilters();
}}
function keySort(event, col) {{
  if (event.key === 'Enter' || event.key === ' ') {{ event.preventDefault(); sortLedger(col); }}
}}
function selectByKey(key, el) {{
  var r = modelRows().find(x => x.key === key);
  if (!r) return;
  selectRow(r.symbol, r.tf, r.kind, r.t_breakout, el);
}}
function keySelect(event, el) {{
  if (event.key === 'Enter' || event.key === ' ') {{ event.preventDefault(); selectByKey(el.dataset.key, el); }}
}}
function selectRow(sym, tf, kind, bo, el) {{
  var d = el.dataset, isWatch = !d.option;
  selWatch = isWatch;
  selSym = sym; selBo = bo;
  selKey = sym + '|' + (tf || '1m') + '|' + (kind || '') + '|' + bo;
  focusRange = null;
  document.querySelectorAll('.card').forEach(c => {{ c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); }});
  el.classList.add('active'); el.setAttribute('aria-pressed', 'true');
  document.getElementById('sel-label').textContent = (ledgerSrc === 'telegram' ? 'TELEGRAM · ' : 'SELECTED · ') + (d.label || bo);
  document.getElementById('prem-line').textContent = isWatch
    ? ('Source: telegram-wm-alerts · WATCH ONLY · decision ' + fmtIsoShort(bo))
    : premLine(el);
  syncSymButtons(sym);
  var opt = isWatch ? null : optionFromAttr(d.option);
  if (opt) opt.instrument_key = d.optionInstrumentKey || null;
  var prem = isWatch ? null : telegramPremFromRow(d);
  lastOptSelection = {{sym: sym, option: opt, prem: prem, focus: null}};
  ++optRequestSeq;
  var optLabel = opt ? (opt.type + ' ' + Number(opt.strike).toFixed(0)) : 'CE / PE';
  document.getElementById('opt-title').textContent = isWatch ? 'WATCH ONLY · NO OPTION POSITION'
    : optLabel + ' · OPTION OHLC · ' + selOptTf + ' · IST';
  document.getElementById('opt-title').title = isWatch ? 'WATCH ONLY · no option position · premium not applicable'
    : optLabel + ' · REAL OPTION OHLC (Upstox V3) · ' + selOptTf + ' · IST';
  document.getElementById('opt-provenance').textContent = isWatch ? 'PREMIUM N/A' : 'UPSTOX V3 · NOT BID/ASK';
  optEmpty(isWatch ? 'WATCH ONLY · no option position · premium not applicable'
    : 'LOADING REAL OPTION OHLC · ' + optLabel + ' · ' + selOptTf + ' · IST');
  setTf(tf || selTf, function(fr) {{
    lastOptSelection.focus = fr;
    loadOptionChart(sym, opt, prem, fr);
  }});
}}
function selectTrade(sym, tf, kind, bo, el) {{ selectRow(sym, tf, kind, bo, el); }}
function selectTelegramRow(sym, tf, kind, bo, el) {{ selectRow(sym, tf, kind, bo, el); }}
function telegramPremFromRow(d) {{
  return {{
    entry: d.entryAsk ? {{ask: numOfRs(d.entryAsk), ts_ist: d.entryTsIst || null}} : null,
    exit: d.exitBid ? {{fill: numOfRs(d.exitBid), ts_ist: d.exitTsIst || null}} : null,
    best_bid: d.bestBid ? numOfRs(d.bestBid) : null,
    best_bid_ts_ist: d.exitTsIst || null,
    ltp: d.entryLtp ? {{entry_ltp: d.entryLtp, exit_ltp: d.exitLtp,
                       ltp_entry_ts_ist: d.entryLtpTsIst || null,
                       ltp_exit_ts_ist: d.exitLtpTsIst || null}} : null
  }};
}}
function setLedgerSource(src) {{
  ledgerSrc = src;
  selBo = null; selKey = null; focusRange = null; lastOptSelection = null;
  selWatch = false;
  document.querySelectorAll('.card').forEach(c => {{ c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); }});
  document.querySelectorAll('button.src').forEach(b => b.classList.toggle('active',
    (src === 'monitor' && b.textContent === 'Monitor') || (src === 'telegram' && b.textContent === 'Telegram alerts')));
  document.getElementById('source-badge').textContent = src === 'telegram' ? 'Source: telegram-wm-alerts' : 'Source: monitor';
  document.getElementById('monitor-rows').style.display = src === 'monitor' ? '' : 'none';
  document.getElementById('telegram-rows').style.display = src === 'telegram' ? '' : 'none';
  document.getElementById('sel-label').textContent = dateEmpty ? 'NO MARKET DATA · ' + dateEmpty
    : 'ALL TRADES · latest signal markers';
  document.getElementById('prem-line').textContent = dateEmpty ? 'No archived trades for ' + dateEmpty
    : src === 'telegram' ? 'Source: telegram-wm-alerts · select a row for decision / PRE ref details' : basePrem;
  if (dateEmpty) {{ showDateEmpty(dateEmpty); return; }}
  loadOptionChart(null, null, null);
  loadSym(selSym || defaultSym);
  applyFilters();
}}
function loadDate() {{
  var date = document.getElementById('date-picker').value;
  if (!date) return;
  selBo = null; selKey = null; focusRange = null; lastOptSelection = null;
  selWatch = false;
  document.querySelectorAll('.card').forEach(c => {{ c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); }});
  series.setData([]);
  if (mk) mk.setMarkers([]);
  var status = document.getElementById('chart-status');
  status.textContent = 'Loading session ' + date + ' · IST';
  status.hidden = false;
  document.getElementById('sel-label').textContent = 'LOADING SESSION · ' + date;
  document.getElementById('prem-line').textContent = 'Loading session ' + date + ' · IST';
  loadOptionChart(null, null, null);
  if (date === todayIso && date === dataIso) {{ location.reload(); return; }}
  if (date === todayIso) {{ showDateEmpty(date); return; }}
  fetch('history/index.json').then(r => r.ok ? r.json() : {{ dates: [] }}).then(function(idx) {{
    var dates = Array.isArray(idx) ? idx : (idx.dates || []);
    if (dates.indexOf(date) < 0) {{ showDateEmpty(date); return; }}
    var base = 'history/' + date + '/';
    return Promise.all([
      fetch(base + 'signals.json').then(r => r.ok ? r.json() : null),
      fetch(base + 'option_quotes.json').then(r => r.ok ? r.json() : null),
      fetch(base + 'telegram_alerts.json').then(r => r.ok ? r.json() : null),
      fetch(base + 'NIFTY.json').then(r => r.ok ? r.json() : null),
      fetch(base + 'SENSEX.json').then(r => r.ok ? r.json() : null)
    ]).then(function(res) {{
      if (!res[0] || !res[3] || !res[4]) {{ showDateEmpty(date); return; }}
      archiveData = {{ signals: res[0].signals || [], optionQuotes: res[1],
                      telegram: res[2], candles: {{ NIFTY: res[3], SENSEX: res[4] }}, date: date }};
      dateEmpty = null;
      document.getElementById('sel-label').textContent = 'ALL TRADES · latest signal markers';
      document.getElementById('prem-line').textContent = 'Archived session ' + date + ' · real V3 / chain accounting';
      applyFilters();
      loadSym(selSym || defaultSym);
    }});
  }}).catch(() => showDateEmpty(date));
}}
function syncSymButtons(sym) {{
  document.querySelectorAll('button.sym').forEach(b => b.classList.toggle('active', b.dataset.sym === sym));
}}
function setTf(tf, afterFocus) {{
  selTf = tf;
  document.querySelectorAll('button.tf').forEach(b => {{
    if (b.textContent === tf) b.classList.add('active'); else b.classList.remove('active');
  }});
  document.getElementById('tf-label').textContent = tf;
  loadSym(selSym || defaultSym, undefined, undefined, afterFocus);
}}
function setOptTf(tf) {{
  selOptTf = tf;
  document.querySelectorAll('button.otf').forEach(b => b.classList.toggle('active', b.textContent === tf));
  if (dateEmpty) {{ showDateEmpty(dateEmpty); return; }}
  if (lastOptSelection) loadOptionChart(lastOptSelection.sym, lastOptSelection.option, lastOptSelection.prem, lastOptSelection.focus);
}}
function bucketIstMinute(tSec, mins) {{
  return Math.floor((tSec + 19800) / (mins * 60)) * mins * 60 - 19800;
}}
function aggregateOhlc(pts, mins) {{
  if (mins <= 1) return pts.slice();
  var buckets = {{}};
  pts.forEach(function(p) {{
    if (p.o == null || p.h == null || p.l == null || p.c == null) return;
    var bt = bucketIstMinute(p.t, mins), b = buckets[bt];
    if (!b) buckets[bt] = {{ t: bt, o: p.o, h: p.h, l: p.l, c: p.c, v: p.v || 0, instrument_key: p.instrument_key }};
    else {{ b.h = Math.max(b.h, p.h); b.l = Math.min(b.l, p.l); b.c = p.c; b.v = (b.v || 0) + (p.v || 0); }}
  }});
  return Object.keys(buckets).map(k => buckets[k]).sort((a, b) => a.t - b.t);
}}
function premLine(el) {{
  var d = el.dataset;
  var parts = [d.option || '—'];
  var hasBidAsk = !!(d.entryBid || d.entryAsk || d.exitBid || d.realNet);
  var premiumUnavailable = !d.realNet && d.premium === 'REAL PREMIUM UNAVAILABLE';
  if (hasBidAsk) {{
    if (d.entryBid && d.entryAsk) {{
      parts.push('real bid/ask ' + d.entryBid + '/' + String(d.entryAsk).replace(/^₹/, ''));
    }}
    parts.push(d.entryAsk ? ('ENTRY ASK ' + d.entryAsk + (d.entryTs ? ' @' + d.entryTs : '')) : 'ENTRY ASK unavailable');
    parts.push(d.exitBid ? ('EXIT BID ' + d.exitBid + (d.exitBidTs ? ' @' + d.exitBidTs : '')) : 'EXIT BID unavailable');
    if (d.bestBid) parts.push('BEST BID ' + d.bestBid);
    if (d.realNet) parts.push('REAL NET ' + d.realNet);
  }}
  if (premiumUnavailable) parts.push('real premium unavailable');
  if (d.entryLtp || d.exitLtp) {{
    parts.push('ENTRY LTP ' + (d.entryLtp || 'n/a') + (d.entryLtpTsIst ? ' @' + shortIst(d.entryLtpTsIst) : ''));
    parts.push('→ EXIT LTP ' + (d.exitLtp || 'n/a') + (d.exitLtpTsIst ? ' @' + shortIst(d.exitLtpTsIst) : ''));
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
  var m = String(v || '').match(/^(CE|PE)\\s+([0-9.]+)(?:\\s*·\\s*lot\\s+([0-9]+))?/);
  return m ? {{ type: m[1], strike: Number(m[2]), lot: m[3] ? Number(m[3]) : '—' }} : null;
}}
function shortIst(v) {{
  return v ? String(v).split(', ').pop() : '';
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
  if (t == null) return pts[0].t;
  // Left-labelled TF buckets: use the latest bar at or before the event; clamp to endpoints.
  var best = pts[0].t;
  for (var i = 0; i < pts.length; i++) {{
    if (pts[i].t > t) break;
    best = pts[i].t;
  }}
  return best;
}}
function focusLogicalRange(data, entryEpoch, exitEpoch) {{
  var n = data.length;
  if (!n) return null;
  // Left-labelled TF buckets: choose latest candle timestamp <= event time.
  var entryIdx = n - 1, exitIdx = exitEpoch != null ? 0 : n - 1, i;
  if (entryEpoch != null) {{
    for (i = 0; i < n; i++) {{
      if (Number(data[i].time) <= entryEpoch) entryIdx = i; else break;
    }}
  }}
  if (exitEpoch != null) {{
    for (i = 0; i < n; i++) {{
      if (Number(data[i].time) <= exitEpoch) exitIdx = i; else break;
    }}
    if (exitIdx < entryIdx) exitIdx = entryIdx;
  }}
  return {{ from: Math.max(-2, entryIdx - 2), to: Math.min(n + 2, exitIdx + 2) }};
}}
function applyFocusRange(api, range, spacing, rightOffset) {{
  // Set spacing first; a same-task options update can discard the pending visible range.
  api.applyOptions({{timeScale: {{barSpacing: spacing, rightOffset: rightOffset}}}});
  api.timeScale().setVisibleLogicalRange(range);
}}
function setFocusFromRow(el) {{
  var d = el.dataset;
  var entry = istTsToEpoch(d.entryTsIst || d.entryLtpTsIst);
  var exit = istTsToEpoch(d.exitTsIst || d.exitLtpTsIst);
  focusRange = entry ? {{ entry: entry, exit: exit }} : null;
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
function loadOptionChart(sym, option, prem, focusOverride) {{
  var req = ++optRequestSeq;
  var reqFocus = focusOverride !== undefined ? focusOverride
    : (focusRange ? {{ entry: focusRange.entry, exit: focusRange.exit }} : null);
  var reqTf = selOptTf;
  lastOptSelection = {{ sym: sym, option: option || null, prem: prem || null, focus: reqFocus }};
  var o = option || null;
  var label = o ? (o.type + ' ' + Number(o.strike).toFixed(0)) : 'CE / PE';
  document.getElementById('opt-title').textContent = label + ' · OPTION OHLC · ' + reqTf + ' · IST';
  document.getElementById('opt-title').title = label + ' · REAL OPTION OHLC (Upstox V3) · ' + reqTf + ' · IST';
  document.getElementById('opt-provenance').textContent = 'UPSTOX V3 · NOT BID/ASK';
  if (!o) {{
    if (selWatch) {{
      document.getElementById('opt-title').textContent = 'WATCH ONLY · NO OPTION POSITION';
      document.getElementById('opt-title').title = 'WATCH ONLY · no option position · premium not applicable';
      document.getElementById('opt-provenance').textContent = 'PREMIUM N/A';
      optEmpty('WATCH ONLY · no option position · premium not applicable');
    }} else {{ optEmpty('Select a ledger row to view real option OHLC candles.'); }}
    return;
  }}
  optEmpty('LOADING REAL OPTION OHLC · ' + label + ' · ' + reqTf + ' · IST');
  var ik = ((prem && prem.entry && prem.entry.instrument_key) || (o && o.instrument_key) || '');
  var baseKey = sym + '|' + o.type + '|' + Number(o.strike);
  var keys = ik ? [baseKey + '|' + ik, baseKey] : [baseKey];
  var quotePromise = (archiveData && archiveData.optionQuotes)
    ? Promise.resolve(archiveData.optionQuotes)
    : fetch('live_data/option_quotes.json').then(function(r) {{
        if (!r.ok) throw new Error('feed');
        return r.json();
      }});
  quotePromise.then(d => {{
    if (req !== optRequestSeq) return;
    var series = d.series || {{}}, pts = [];
    for (var ki = 0; ki < keys.length; ki++) {{
      if (series[keys[ki]]) {{ pts = series[keys[ki]]; break; }}
    }}
    if (!pts.length) {{
      optEmpty('No recorded chain quotes for this historical ' + o.type + ' ' + Number(o.strike).toFixed(0)
        + ' strike — real option quote recording started ' + (d.first_recorded_ts_ist || 'today'));
      return;
    }}
    var ohlcRaw = pts.filter(p => p.o != null && p.h != null && p.l != null && p.c != null);
    var ohlc = aggregateOhlc(ohlcRaw, parseInt(reqTf, 10));
    var quotePts = pts.filter(p => p.bid != null || p.ask != null);
    var mode = ohlcRaw.length ? 'ohlc' : 'quotes';
    document.getElementById('opt-title').textContent = label
      + (mode === 'ohlc' ? ' · OPTION OHLC · ' + reqTf + ' · IST' : ' · CHAIN BID/ASK · IST');
    document.getElementById('opt-title').title = label
      + (mode === 'ohlc' ? ' · REAL OPTION OHLC (Upstox V3) · ' + reqTf + ' · IST' : ' · REAL CHAIN BID/ASK · IST');
    document.getElementById('opt-provenance').textContent = mode === 'ohlc'
      ? 'UPSTOX V3 · NOT BID/ASK' : 'CHAIN BID/ASK';
    if (optMode !== mode) {{ resetOptChart(); optMode = mode; }}
    if (!optChart) {{
      optChart = LightweightCharts.createChart('lc-option', {{
        autoSize: true,
        layout: {{ background: {{ color: '#0b0e14' }}, textColor: '#9ba3af', fontFamily: 'system-ui, sans-serif', fontSize: 12 }},
        grid: {{ vertLines: {{ color: '#1e232c' }}, horzLines: {{ color: '#1e232c' }} }},
        rightPriceScale: {{ borderColor: '#2c313b', entireTextOnly: true }},
        timeScale: {{ borderColor: '#2c313b', timeVisible: true, secondsVisible: false,
          tickMarkFormatter: (t, kind) => edgeSafeChartTick(optChart, 'lc-option', t, chartTickLabel(t, kind)) }},
        localization: {{ timeFormatter: v => new Date(v * 1000).toLocaleString('en-IN', {{ timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }}) + ' IST',
          tickmarksPriceFormatter: prices => edgeSafePriceTicks([bidSeries, askSeries], 'lc-option', prices) }}
      }});
      if (mode === 'ohlc') {{
        bidSeries = optChart.addSeries(LightweightCharts.CandlestickSeries, {{
          upColor: '#4ade80', downColor: '#fb7185', borderVisible: false,
          wickUpColor: '#4ade80', wickDownColor: '#fb7185', wickWidth: 1
        }});
        askSeries = null;
      }} else {{
        bidSeries = optChart.addSeries(LightweightCharts.LineSeries, {{ color: '#4ade80', lineWidth: 2 }});
        askSeries = optChart.addSeries(LightweightCharts.LineSeries, {{ color: '#38bdf8', lineWidth: 1 }});
      }}
    }}
    if (mode === 'ohlc') {{
      bidSeries.setData(ohlc.map(p => ({{ time: p.t, open: p.o, high: p.h, low: p.l, close: p.c }})));
    }} else {{
      bidSeries.setData(pts.filter(p => p.bid != null).map(p => ({{ time: p.t, value: p.bid }})));
      askSeries.setData(pts.filter(p => p.ask != null).map(p => ({{ time: p.t, value: p.ask }})));
    }}
    var seriesPts = (mode === 'ohlc' ? ohlc.concat(quotePts) : pts).sort((a, b) => a.t - b.t);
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
      var candlePts = ohlc.length ? ohlc : seriesPts;
      if (ltpEntry != null) markers.push({{ time: snapMarkerTime(ltpEntryTs, candlePts), position: 'belowBar', color: '#fde047', shape: 'arrowUp', text: 'ENTRY LTP ₹' + ltpEntry.toFixed(2) }});
      if (ltpExit != null) markers.push({{ time: snapMarkerTime(ltpExitTs, candlePts), position: 'aboveBar', color: '#c084fc', shape: 'arrowDown', text: 'EXIT LTP ₹' + ltpExit.toFixed(2) }});
    }}
    if (optMk) optMk.setMarkers(markers); else optMk = LightweightCharts.createSeriesMarkers(bidSeries, markers);
    var optRange = focusLogicalRange(seriesPts.map(p => ({{ time: p.t }})), reqFocus && reqFocus.entry, reqFocus && reqFocus.exit);
    if (optRange) applyFocusRange(optChart, optRange, 32, 2);
    else {{ optChart.applyOptions({{timeScale: {{rightOffset: 0}}}}); optChart.timeScale().fitContent(); }}
    document.getElementById('opt-empty').style.display = 'none';
  }}).catch(() => {{ if (req === optRequestSeq) optEmpty('Option chart feed unavailable'); }});
}}
function clearTrade() {{
  selBo = null; selKey = null; focusRange = null; lastOptSelection = null;
  selWatch = false;
  ++symRequestSeq; ++optRequestSeq;
  document.querySelectorAll('.card').forEach(c => {{ c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); }});
  document.getElementById('sel-label').textContent = dateEmpty ? 'NO MARKET DATA · ' + dateEmpty
    : 'ALL TRADES · latest signal markers';
  document.getElementById('prem-line').textContent = dateEmpty ? 'No archived trades for ' + dateEmpty
    : ledgerSrc === 'telegram' ? 'Source: telegram-wm-alerts · select a row for decision / PRE ref details' : basePrem;
  if (dateEmpty) {{ showDateEmpty(dateEmpty); return; }}
  loadSym(selSym || defaultSym);
  loadOptionChart(selSym || defaultSym, null, null);
}}
function applySymData(sym, wantTf, wantBo, wantKey, afterFocus, d) {{
  var candles = wantTf === '5m' ? d.candles : (d['candles_' + wantTf] || d.candles);
  var sigs = (wantTf === '5m' ? d.signals : (d['signals_' + wantTf] || d.signals)) || [];
  series.setData(candles);
  var match = sigs.find(x => (x.symbol + '|' + (x.tf || '1m') + '|' + x.kind + '|' + x.t_breakout) === wantKey)
           || (wantBo ? sigs.find(x => x.t_breakout === wantBo) : null);
  var selectedModel = wantKey ? modelRows().find(x => x.key === wantKey) : null;
  var watchSelection = !match && selWatch && selectedModel && selectedModel.matched === false && selectedModel.symbol === sym;
  selBo = match ? wantBo : (watchSelection ? wantBo : null);
  selKey = match ? wantKey : (watchSelection ? wantKey : null);
  var n = candles ? candles.length : 1;
  if (!match && wantBo) {{
    var wt = istTsToEpoch(wantBo);
    focusRange = wt ? {{ entry: wt, exit: wt, key: 'watch|' + wantBo }} : null;
  }}
  var markers = match ? (match.markers || []) : [];
  if (match && wantKey) {{
    // Focus strictly from underlying trade entry_t / exit_t, not option fill timestamps.
    focusRange = {{
      entry: match.entry_t ? istTsToEpoch(match.entry_t) : null,
      exit: match.exit_t ? istTsToEpoch(match.exit_t) : (n ? candles[n - 1].time : null),
      key: wantKey
    }};
  }}
  // Exported levels can include later opposite hits; a selected trade ends at its actual exit.
  if (match && wantKey && focusRange && focusRange.exit != null) {{
    markers = markers.filter(m => Number(m.time) <= focusRange.exit);
  }}
  // Keep labels legible over both candles and the dark pane; retain yellow for targets.
  markers = markers.map(m => Object.assign({{}}, m, {{color: String(m.text).startsWith('TGT') ? '#fde047' : '#ffffff'}}));
  if (mk) mk.setMarkers(markers); else mk = LightweightCharts.createSeriesMarkers(series, markers);
  var range = focusRange ? focusLogicalRange(candles, focusRange.entry, focusRange.exit) : null;
  if (range) applyFocusRange(chart, range, 16, 8);
  else {{ chart.applyOptions({{timeScale: {{rightOffset: 16}}}}); chart.timeScale().fitContent(); }}
  document.getElementById('chart-status').hidden = true;
  if (afterFocus) afterFocus(focusRange);
}}
function loadSym(sym, boOverride, keyOverride, afterFocus) {{
  selSym = sym; syncSymButtons(sym);
  if (dateEmpty) {{ showDateEmpty(dateEmpty); return; }}
  ++symRequestSeq;
  var req = symRequestSeq, wantTf = selTf;
  var wantBo = boOverride !== undefined ? boOverride : selBo;
  var wantKey = keyOverride !== undefined ? keyOverride : selKey;
  var status = document.getElementById('chart-status');
  status.textContent = 'Loading ' + sym + ' ' + wantTf + ' candles · IST…';
  status.hidden = false;
  if (mk) mk.setMarkers([]);
  if (archiveData && archiveData.candles && archiveData.candles[sym]) {{
    applySymData(sym, wantTf, wantBo, wantKey, afterFocus, archiveData.candles[sym]);
    return;
  }}
  fetch('live_data/' + sym + '.json').then(r => r.json()).then(d => {{
    if (req !== symRequestSeq) return;
    applySymData(sym, wantTf, wantBo, wantKey, afterFocus, d);
  }}).catch(() => {{
    if (req === symRequestSeq) {{
      chart.timeScale().fitContent();
      var status = document.getElementById('chart-status');
      status.textContent = 'Market candle feed unavailable · ' + sym + ' · refresh to retry';
      status.hidden = false;
    }}
  }});
}}
if (typeof ResizeObserver === 'function') {{
  var ledgerObserver = new ResizeObserver(updateScrollHint);
  ledgerObserver.observe(document.getElementById('ledger-scroll'));
}}
applyFilters();
loadSym(defaultSym);
</script></body></html>''', encoding='utf-8')

def export_live_data(signals: list[dict], frames_map: dict) -> None:
    """Export Upstox 1m + 5m candles and per-TF ENTRY / STOP / TGT 1R markers."""
    def to_candles(frame):
        return [{'time': int(ts.timestamp()), 'open': round(float(r['open']), 2),
                 'high': round(float(r['high']), 2), 'low': round(float(r['low']), 2),
                 'close': round(float(r['close']), 2)} for ts, r in frame.iterrows()]

    def aligned_time(frame, event_ts):
        """Latest bar timestamp <= event time (left-labelled TF buckets)."""
        if frame.empty:
            return int(pd.Timestamp(event_ts).timestamp())
        pos = int(frame.index.searchsorted(pd.Timestamp(event_ts), side='right')) - 1
        return int(frame.index[max(0, pos)].timestamp())

    def with_markers(sigs, frame):
        out = []
        for s in sigs:
            dirn = 1 if s['kind'] == 'W' else -1
            entry_t = pd.Timestamp(s['t_breakout'])
            entry_bar_t = aligned_time(frame, s.get('entry_t') or entry_t)
            marks, hit = [], set()
            for ts, r in frame.iterrows():
                if int(ts.timestamp()) < entry_bar_t:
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
            item['markers'] = [{'time': entry_bar_t,
                               'position': 'belowBar' if dirn == 1 else 'aboveBar',
                               'color': '#4ade80' if dirn == 1 else '#fb7185',
                               'shape': 'arrowUp' if dirn == 1 else 'arrowDown',
                               'text': f"ENTRY {s['spot']:.2f} {s['option']['type']} {s['option']['strike']:.0f}"}] + marks
            out.append(item)
        return out

    syms = {k[0] for k in frames_map}
    for sym in syms:
        f5 = frames_map.get((sym, '5m'))
        if f5 is None:
            continue
        sigs = [x for x in signals if x['symbol'] == sym]
        payload = {'candles': to_candles(f5),
                   'signals': with_markers([x for x in sigs if x.get('tf', '1m') == '5m'], f5)}
        for tf in ('1m', '15m', '30m'):
            frame = frames_map.get((sym, tf))
            if frame is not None:
                payload[f'candles_{tf}'] = to_candles(frame)
                payload[f'signals_{tf}'] = with_markers(
                    [x for x in sigs if x.get('tf', '1m') == tf], frame)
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
        key = option_series_keys(s['symbol'], o['type'], o['strike'], ik)[0]
        pts = series.get(key) or []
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
                 'ltp_exit_ts_ist': None, 'exit_price_basis': None})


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


def option_series_keys(sym: str, typ, strike, ik=None) -> list[str]:
    """Expiry-safe series key first, with legacy strike-only key as fallback."""
    base = f"{sym}|{typ}|{strike:g}"
    return [f"{base}|{ik}", base] if ik else [base]


def realize_v3_ltp(signals: list[dict], frames_by_sym: dict[str, pd.DataFrame]) -> int:
    """Realize CLOSED trades from exact-contract V3 1m OHLC marks (entry open, exit close)."""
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
        prem = s.get('premium') if isinstance(s.get('premium'), dict) else None
        o = s.get('option') or {}
        if prem is None or o.get('strike') is None:
            continue
        closed = s.get('status') == 'CLOSED'
        entry_p = prem.get('entry') if isinstance(prem.get('entry'), dict) else {}
        ik = entry_p.get('instrument_key') or o.get('instrument_key')
        expiry = entry_p.get('expiry') or o.get('expiry')
        pts = []
        if ik:
            exact = [p for p in (series.get(option_series_keys(s['symbol'], o.get('type'),
                                                               o['strike'], ik)[0]) or [])
                     if isinstance(p, dict) and _num(p.get('c')) is not None
                     and (not p.get('instrument_key') or p['instrument_key'] == ik)]
            if exact:
                pts = exact
            else:
                try:
                    pts = fetch_option_v3_candles(ik)
                except Exception as exc:
                    logger.warning("v3 exact-contract candles failed for %s: %s", ik, type(exc).__name__)
                    pts = []
        if not pts:
            for key in option_series_keys(s['symbol'], o.get('type'), o['strike']):
                cand = [p for p in (series.get(key) or [])
                        if isinstance(p, dict) and _num(p.get('c')) is not None]
                if cand:
                    pts = cand
                    break
        d = frames_by_sym.get(s['symbol'])
        entry_ts = _parse_ts_ist(s.get('entry_t'))
        exit_ts = derive_exit_ts(s, d) if closed else (
            _parse_ts_ist(s.get('exit_t')) or (d.index[-1] if d is not None and len(d) else None))
        if not pts or entry_ts is None or exit_ts is None:
            clear_ltp(prem)
            continue
        e_epoch, x_epoch = int(entry_ts.timestamp()), int(exit_ts.timestamp())
        ec = next((p for p in pts if p.get('t') == e_epoch), None)
        xc = next((p for p in pts if p.get('t') == x_epoch), None)
        basis = 'intrabar_trigger' if s.get('exit_reason') in ('STOP', 'TARGET 1R') else 'bar_close_mark'
        if xc is None and not closed:
            # Open LIVE position: latest available real V3 bar-close mark, explicitly labelled.
            eligible = [p for p in pts if p.get('t') <= x_epoch]
            xc = max(eligible, key=lambda p: p['t']) if eligible else None
            basis = 'bar_close_mark'
        # Same-bar exit is allowed: candle open precedes its close within the bar.
        if ec is None or xc is None or xc['t'] < ec['t']:
            clear_ltp(prem)
            continue
        c_ik, x_ik = ec.get('instrument_key'), xc.get('instrument_key')
        if (c_ik and x_ik and c_ik != x_ik) or \
                (ik and ((c_ik and c_ik != ik) or (x_ik and x_ik != ik))):
            clear_ltp(prem)
            continue
        contract = ik or c_ik or x_ik
        if contract:
            o['instrument_key'] = contract
            s['option'] = o
        entry_ltp, exit_ltp = round(float(ec['o']), 2), round(float(xc['c']), 2)
        lot = int(o.get('lot') or 0)
        if entry_ltp <= 0 or exit_ltp <= 0 or lot <= 0:
            clear_ltp(prem)
            continue
        gross = round((exit_ltp - entry_ltp) * lot, 2)
        costs = round(option_costs(s['symbol'], entry_ltp, exit_ltp, lot, contract), 2)
        net = round(gross - costs, 1)
        margin = round(entry_ltp * lot, 2)
        prem.update(ltp_basis='upstox_v3_option_ohlc',
                    entry_ltp=entry_ltp, exit_ltp=exit_ltp,
                    ltp_gross_rs=gross, ltp_costs_rs=costs, ltp_net_rs=net,
                    ltp_roi_pct=round(net / margin * 100, 2),
                    ltp_entry_candle_t=ec['t'], ltp_exit_candle_t=xc['t'],
                    ltp_entry_ts_ist=hdt(pd.Timestamp(ec['t'], unit='s', tz=IST)),
                    ltp_exit_ts_ist=hdt(pd.Timestamp(xc['t'], unit='s', tz=IST)),
                    ltp_entry_basis='entry_bar_open', ltp_exit_basis='exit_bar_close',
                    exit_price_basis=basis, contract_instrument_key=contract,
                    contract_expiry=expiry)
        if prem.get('real_net_rs') is None:
            prem.update(basis='upstox_v3_option_ohlc',
                        label='V3 OPTION OHLC (not bid/ask fill)',
                        margin_used_rs=margin, gross_rs=gross, costs_rs=costs,
                        real_net_rs=net, roi_pct=round(net / margin * 100, 2))
        else:
            prem['basis'] = 'upstox_chain_bid_ask'
            prem['label'] = 'REAL CHAIN BID/ASK'
        prem['cost_basis'] = 'option_costs_2027_v3'
        count += 1
    return count


def record_option_quotes(signals: list[dict], quotes_by_sym: dict) -> dict:
    """Initialize first-live-observation entries and append real chain bid/ask points."""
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
                update_real_premium(s, quotes, option_cost_fn(sym))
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
                update_real_premium(s, quotes, option_cost_fn(sym))
            key = option_series_keys(sym, typ, strike, entry.get('instrument_key'))[0]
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


def export_telegram_alerts(signals: list[dict] | None = None) -> dict:
    """Export today's adapter alerts, joining CONFIRMED decisions exactly to monitor positions."""
    payload = {'source': 'telegram-wm-alerts', 'generated_at_ist': hdt(datetime.now(IST)),
               'alerts': [], 'preview_hits': []}
    try:
        adapter = _load_telegram_adapter()
        today_start_ist = datetime.now(IST).date().isoformat()
        alerts = adapter.load_telegram_alerts(symbols=('NIFTY', 'SENSEX'), since=today_start_ist)
        hits = adapter.to_preview_hits(alerts)
        if signals is None:
            try:
                signals = json.loads(JSON_OUT.read_text()).get('signals', []) if JSON_OUT.exists() else []
            except Exception:
                signals = []
        by_key = {}
        for s in signals:
            try:
                norm = _sig_key(s['symbol'], s.get('tf', '1m'), s['kind'], s['t_breakout'])[3]
            except Exception:
                continue
            by_key[(s.get('symbol'), s.get('tf', '1m'), s.get('kind'), norm)] = s
        out_alerts = []
        for a in alerts:
            q = a.get('quality') if isinstance(a.get('quality'), dict) else {}
            dec = a.get('decision_ts') or a.get('decision_ts_ist')
            alert_ts = a.get('alert_ts_ist') or a.get('telegram_sent_ts_ist')
            dec_ts = _parse_ts_ist(dec)
            stage = a.get('status') or a.get('path') or 'WATCH'
            stage = stage if stage in ('PRE-FORMING', 'FORMING', 'CONFIRMED') else 'WATCH'
            match = None
            if stage == 'CONFIRMED' and not a.get('watch_only') and dec_ts is not None:
                key = (a.get('symbol'), a.get('tf') or '1m', a.get('kind'),
                       _sig_key(a.get('symbol'), a.get('tf') or '1m', a.get('kind'), dec)[3])
                match = by_key.get(key)
            neck = q.get('neck') if q.get('neck') is not None else a.get('neckline')
            rec = {
                'symbol': a.get('symbol'), 'tf': a.get('tf'), 'kind': a.get('kind'),
                'grade': a.get('grade') or a.get('quality_tier') or a.get('quality'),
                'decision_ts': dec, 'alert_ts_ist': alert_ts,
                'decision_label_ist': hdt(dec_ts) if dec_ts else None,
                'alert_label_ist': hdt(_parse_ts_ist(alert_ts)) if _parse_ts_ist(alert_ts) else None,
                'pre_ref': a.get('pre_ref'), 'chart_path': a.get('chart_path'),
                'neckline': neck if neck is not None else (match or {}).get('neckline'),
                'status': (match.get('status', 'LIVE') if isinstance(match, dict) else stage),
                'matched': bool(match),
                'key': _sig_key(a.get('symbol'), a.get('tf') or '1m', a.get('kind'), dec)[3]
                       if dec else None,
            }
            if isinstance(match, dict):
                p = match.get('premium') if isinstance(match.get('premium'), dict) else {}
                ep, xp = (p.get('entry') or {}), (p.get('exit') or {})
                rec.update({
                    'entry': match.get('spot'), 'stop': match.get('stop'),
                    'target': match.get('target'), 'exit': match.get('exit_price'),
                    'spot_now': match.get('spot_now'), 'exit_t': match.get('exit_t'),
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
                s.pop('realized_pnl_rs', None)
                s.pop('live_pnl_rs', None)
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
        for sym, (d, src) in feed_map.items():
            spot = float(d['close'].iloc[-1])
            for s in signals:
                if s['symbol'] != sym:
                    continue
                dirn = 1 if s['kind'] == 'W' else -1
                pts = dirn * (spot - s['spot'])
                since = d.loc[pd.Timestamp(s['t_breakout']):]
                if s.get('exit_t'):
                    since = since.loc[:pd.Timestamp(s['exit_t'])]
                fav = (since['high'].max() - s['spot']) if dirn == 1 else (s['spot'] - since['low'].min())
                hits = f"TGT 1R{' ✓' if fav >= abs(s['target'] - s['spot']) else ''}"
                s.update(spot_now=spot, live_pts=round(pts, 2),
                         r_mult=round(pts / s['depth'], 2) if s['depth'] else 0.0, hits=hits)
                classify_signal(s, d)
                if s.get('status') == 'CLOSED' and not s.get('exit_t'):
                    et = derive_exit_ts(s, d)
                    if et is not None:
                        s['exit_t'] = et.isoformat()
                if isinstance(s.get('premium'), dict) and s['premium'].get('entry'):
                    if premium_exit_is_causal(s, d):
                        try:
                            update_real_premium(s, get_chain(sym), option_cost_fn(sym))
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
        JSON_OUT.write_text(json.dumps({'status': status, 'seen': [list(k) for k in sorted(seen)],
                                        'signals': signals}, indent=2, default=str))
        export_telegram_alerts(signals)
        render_html(signals, status, charts)
        if (DATA_DIR == HERE / 'live_data' and os.getenv('CI_MODE') != '1'
                and now.time() >= pd.Timestamp('15:30').time() and today not in _archived_dates):
            try:
                archive_session(today)
                _archived_dates.add(today)
            except Exception as exc:
                logger.warning("session archive failed for %s: %s", today, type(exc).__name__)
        if args.once:
            print('updated', HTML_OUT, 'signals=', len(signals), 'feed=', status['feed'])
            return
        time.sleep(60)

if __name__ == '__main__':
    main()
