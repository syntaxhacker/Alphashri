"""Real Upstox order-book premium logging for the live W/M monitor (no network)."""
from __future__ import annotations

import importlib.util
import json
import logging
import math
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd
import pytest

from backtest.costs import calculate_option_costs

MODULE_PATH = Path(__file__).resolve().parents[1] / 'reports' / 'today-w-patterns' / 'live_nifty_sensex.py'
SPEC = importlib.util.spec_from_file_location('_wm_live_premium_under_test', MODULE_PATH)
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'reports' / 'today-w-patterns'))
from _artifact_paths import wm_artifact_root

ARTIFACT_ROOT = wm_artifact_root()
pytestmark = [pytest.mark.unit]


@pytest.fixture
def workdir(monkeypatch):
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='wm-premium-', dir=ARTIFACT_ROOT))
    monkeypatch.setattr(mod, 'JSON_OUT', work / 'signals.json')
    monkeypatch.setattr(mod, 'HTML_OUT', work / 'nifty-sensex-tomorrow.html')
    monkeypatch.setattr(mod, 'CHART_DIR', work / 'live_charts')
    monkeypatch.setattr(mod, 'DATA_DIR', work / 'live_data')
    (work / 'live_charts').mkdir()
    (work / 'live_data').mkdir()
    monkeypatch.delenv('TELEGRAM_BOT_TOKEN', raising=False)
    monkeypatch.delenv('TELEGRAM_CHAT_ID', raising=False)
    yield work
    shutil.rmtree(work, ignore_errors=True)


@pytest.fixture
def frame():
    today = mod.datetime.now(mod.IST).date()
    idx = pd.date_range(f'{today} 09:30', periods=240, freq='1min', tz=mod.IST)
    ticks = pd.Series(range(len(idx)), index=idx, dtype=float)
    close = 25000.0 + 0.5 * ticks
    return pd.DataFrame({'open': close - 0.25, 'high': close + 2.0,
                         'low': close - 2.0, 'close': close, 'volume': 1000}, index=idx)


def _rec(fr, *, kind='W', grade='GOLD', offset=6, depth=20.0):
    i = len(fr) - offset
    return SimpleNamespace(
        t_breakout=fr.index[i].isoformat(), kind=kind, grade=grade, breakout=i,
        i1=max(0, i - 20), ip=max(0, i - 10), i2=i - 1,
        neckline=25000.0, base=24980.0, depth=depth, depth_atr=1.2,
        breakout_body_atr=0.8, breakout_margin_atr=0.3,
        breakout_impulse_ratio=1.4, breakout_range_atr=1.1,
        edge_confluence=False, apex_confluence=False,
    )


def _install(monkeypatch, frame, recs_by_sym_tf, chain_quotes):
    state = {'sym': None}
    fake_chain = MagicMock(side_effect=lambda sym: chain_quotes.get(sym, {}))

    def fake_fetch(sym):
        state['sym'] = sym
        return frame.copy(), 'upstox (live)'

    def fake_enumerate(fr, timeframe='1m'):
        return [_rec(fr, **spec) for spec in recs_by_sym_tf.get(state['sym'], {}).get(timeframe, [])]

    monkeypatch.setattr(mod, 'fetch_1m', fake_fetch)
    monkeypatch.setattr(mod, 'enumerate_structural_patterns', fake_enumerate)
    monkeypatch.setattr(mod, 'draw_signal_chart', lambda *a, **k: 'stub.png')
    monkeypatch.setattr(mod, 'fetch_chain_quotes', fake_chain)
    monkeypatch.setattr(mod, 'send_alert', MagicMock(return_value=True))
    return fake_chain


def _run_once():
    saved = sys.argv
    sys.argv = ['live_nifty_sensex.py', '--once']
    try:
        mod.main()
    finally:
        sys.argv = saved


def _run_inline(html: str, workdir: Path, epilogue: str) -> dict:
    """Execute the generated monitor script with a deterministic DOM/chart boundary."""
    scripts = re.findall(r'<script(?:\s[^>]*)?>(.*?)</script>', html, re.S)
    assert scripts, 'generated HTML has no inline monitor script'
    prefix = r'''
var __elements = {}, __cards = [];
function __el(id) {
  if (__elements[id]) return __elements[id];
  var classes = new Set();
  var el = {id: id, value: id.slice(-7) === '-filter' ? 'ALL' : (id === 'date-picker' ? '2027-01-01' : ''),
    textContent: '', innerHTML: '', style: {}, dataset: {}, disabled: false, attrs: {},
    classList: {add: function(c) { classes.add(c); }, remove: function(c) { classes.delete(c); },
      toggle: function(c, force) { if (force === undefined ? !classes.has(c) : force) classes.add(c); else classes.delete(c); },
      contains: function(c) { return classes.has(c); }},
    setAttribute: function(k, v) { this.attrs[k] = String(v); },
    getAttribute: function(k) { return this.attrs[k] == null ? null : this.attrs[k]; },
    focus: function() { document.activeElement = this; }};
  __elements[id] = el;
  return el;
}
globalThis.document = {
  activeElement: null,
  getElementById: function(id) { return __el(id); },
  querySelectorAll: function(sel) { return sel === '.card' ? __cards : []; },
  querySelector: function() { return null; },
  contains: function(el) { return !!el; }
};
globalThis.fetch = function() { return new Promise(function() {}); };
globalThis.__canvasCalls = [];
globalThis.CanvasRenderingContext2D = function() {};
CanvasRenderingContext2D.prototype.fillText = function(text) {
  globalThis.__canvasCalls.push({op: 'fill', text: String(text), strokeStyle: this.strokeStyle,
    lineWidth: this.lineWidth, lineJoin: this.lineJoin});
};
CanvasRenderingContext2D.prototype.strokeText = function(text) {
  globalThis.__canvasCalls.push({op: 'stroke', text: String(text), strokeStyle: this.strokeStyle,
    lineWidth: this.lineWidth, lineJoin: this.lineJoin});
};
CanvasRenderingContext2D.prototype.save = function() {
  (this.__canvasStack || (this.__canvasStack = [])).push({strokeStyle: this.strokeStyle,
    lineWidth: this.lineWidth, lineJoin: this.lineJoin});
};
CanvasRenderingContext2D.prototype.restore = function() {
  var state = this.__canvasStack.pop();
  this.strokeStyle = state.strokeStyle; this.lineWidth = state.lineWidth; this.lineJoin = state.lineJoin;
};
globalThis.LightweightCharts = {
  createChart: function() { return {addSeries: function() { return {data: [], setData: function(d) { this.data = d; }}; },
    timeScale: function() { return {setVisibleLogicalRange: function() {}, fitContent: function() {}}; },
    applyOptions: function() {}, remove: function() {}}; },
  createSeriesMarkers: function() { return {setMarkers: function() {}}; },
  CandlestickSeries: {}, LineSeries: {}
};
'''
    script = prefix + scripts[-1] + '\n' + epilogue
    path = workdir / 'monitor-inline-test.js'
    path.write_text(script)
    checked = subprocess.run(['node', '--check', str(path)], capture_output=True, text=True)
    assert checked.returncode == 0, checked.stderr
    result = subprocess.run(['node', str(path)], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr + result.stdout
    marker = '__MONITOR_RESULT__'
    lines = [line for line in result.stdout.splitlines() if line.startswith(marker)]
    assert len(lines) == 1, result.stdout
    return json.loads(lines[0][len(marker):])


def _row_html(html: str, workdir: Path, *, telegram: bool = False, index: int = 0) -> str:
    source = 'telegram' if telegram else 'monitor'
    result = _run_inline(html, workdir, f"""
ledgerSrc = '{source}';
var r = modelRows()[{index}];
console.log('__MONITOR_RESULT__' + JSON.stringify({{row: buildRowHtml(r, {str(telegram).lower()})}}));
""")
    return result['row']


def _row_state(html: str, workdir: Path, *, telegram: bool = False, index: int = 0) -> dict:
    """Return the actual rendered row, selected-row footer, and filtered totals."""
    source = 'telegram' if telegram else 'monitor'
    return _run_inline(html, workdir, f"""
ledgerSrc = '{source}';
sortCol = null;
applyFilters();
var r = filteredSortedRows()[{index}];
if (!r) throw new Error('expected a rendered ledger row');
var row = buildRowHtml(r, {str(telegram).lower()});
var start = (row.match(/^<tr[^>]+>/) || [''])[0];
var dataset = {{}};
start.replace(/data-([a-z0-9-]+)="([^"]*)"/g, function(_, key, value) {{
  var camel = key.replace(/-([a-z])/g, function(_, c) {{ return c.toUpperCase(); }});
  dataset[camel] = value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return _;
}});
var totals = {{}};
['total-count', 'tot-margin', 'tot-costs', 'tot-gross', 'tot-net', 'tot-roi', 'tot-ltp',
 'header-agg', 'pane-count'].forEach(function(id) {{
  totals[id] = document.getElementById(id).textContent;
}});
console.log('__MONITOR_RESULT__' + JSON.stringify({{row: row, rowStart: start, dataset: dataset,
  premiumNote: premiumNote(r), premLine: premLine({{dataset: dataset}}), totals: totals}}));
""")


def _quote(ltp=205.05, bid=205.55, ask=206.05, delta=0.5941, iv=12.17, oi=892840.0):
    return {'ltp': ltp, 'bid': bid, 'ask': ask, 'delta': delta, 'iv': iv, 'oi': oi,
            'volume': 420, 'expiry': '2027-01-05', 'instrument_key': 'NSE_FO|NIFTY25050CE',
            'ts_ist': '30 Dec 2026, 2:47 PM IST', 'source': 'upstox /v2/option/chain'}


def _mapped_key(frame, kind='W', sym='NIFTY'):
    opt = mod.itm_option(sym, float(frame['open'].iloc[-5]), kind)
    return (opt['type'], opt['strike']), opt


def test_real_ask_bid_roundtrip_with_calculate_trading_costs(workdir, frame, monkeypatch):
    key, opt = _mapped_key(frame, 'W')
    q = _quote()
    chain = _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: q}})

    _run_once()

    assert chain.call_count == 1
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['signals']) == 1
    s = saved['signals'][0]
    entry = s['premium']['entry']
    assert entry['fill'] == 206.05 and entry['fill_side'] == 'ask'
    assert (entry['ltp'], entry['bid'], entry['ask']) == (205.05, 205.55, 206.05)
    assert (entry['delta'], entry['iv'], entry['oi']) == (0.5941, 12.17, 892840.0)
    assert 'IST' in entry['ts_ist']
    assert entry['source'] == 'upstox /v2/option/chain'
    exit_leg = s['premium']['exit']
    assert exit_leg['fill'] == 205.55 and exit_leg['fill_side'] == 'bid'
    expected = round((205.55 - 206.05) * opt['lot']
                     - calculate_option_costs(206.05, 205.55, opt['lot'], exchange='NSE')['total_costs'], 1)
    assert s['premium']['real_net_rs'] == expected
    assert 'realized_pnl_rs' not in s and 'live_pnl_rs' not in s


def test_missing_quote_sets_real_net_none_with_no_proxy_fallback(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {})

    _run_once()

    saved = json.loads(workdir.joinpath('signals.json').read_text())
    s = saved['signals'][0]
    assert s['premium'] == mod.empty_premium()
    assert all(v is None for v in s['premium'].values())
    assert 'realized_pnl_rs' not in s and 'live_pnl_rs' not in s
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    state = _row_state(html, workdir)
    assert state['premiumNote'] == 'REAL PREMIUM UNAVAILABLE'
    assert 'data-premium="REAL PREMIUM UNAVAILABLE"' in state['row']
    assert state['dataset']['realNet'] == '' and state['totals']['tot-net'] == 'n/a'
    assert 'real premium unavailable' in state['premLine']
    assert 'Δ0.70 proxy' not in html
    assert 'Proxy ₹' not in html


def test_missing_exit_quote_clears_real_net_rs(workdir, frame, monkeypatch):
    key, _ = _mapped_key(frame, 'W')
    chain = _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}},
                     {'NIFTY': {key: _quote()}})

    _run_once()
    first = json.loads(workdir.joinpath('signals.json').read_text())['signals'][0]
    assert first['premium']['real_net_rs'] is not None

    chain.side_effect = lambda sym: {}
    _run_once()
    second = json.loads(workdir.joinpath('signals.json').read_text())['signals'][0]
    assert second['premium']['entry']['ask'] == 206.05
    assert second['premium']['exit'] is None
    assert second['premium']['real_net_rs'] is None
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    state = _row_state(html, workdir)
    assert state['dataset']['entryAsk'] == '₹206.05'
    assert state['dataset']['exitBid'] == '' and state['dataset']['realNet'] == ''
    assert state['premiumNote'] == 'REAL PREMIUM UNAVAILABLE'
    assert 'ENTRY ASK ₹206.05' in state['premLine'] and 'EXIT BID unavailable' in state['premLine']
    assert 'real premium unavailable' in state['premLine']
    assert state['totals']['tot-net'] == 'n/a'


def test_one_chain_fetch_per_symbol_per_poll(workdir, frame, monkeypatch):
    w_key, _ = _mapped_key(frame, 'W', 'NIFTY')
    m_key, _ = _mapped_key(frame, 'M', 'SENSEX')
    recs = {
        'NIFTY': {'1m': [{'kind': 'W', 'offset': 6}],
                  '5m': [{'kind': 'W', 'offset': 6}],
                  '15m': [{'kind': 'W', 'offset': 6}]},
        'SENSEX': {'1m': [{'kind': 'M', 'offset': 6}]},
    }
    chain = _install(monkeypatch, frame, recs,
                     {'NIFTY': {w_key: _quote()}, 'SENSEX': {m_key: _quote()}})

    _run_once()

    assert chain.call_count == 2
    assert {c.args[0] for c in chain.call_args_list} == {'NIFTY', 'SENSEX'}


def test_html_shows_real_bid_ask_and_explicit_proxy_label(workdir, frame, monkeypatch):
    key, opt = _mapped_key(frame, 'W')
    expected = round((205.55 - 206.05) * 65
                     - calculate_option_costs(206.05, 205.55, 65, exchange='NSE')['total_costs'], 1)
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: _quote()}})

    _run_once()

    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    state = _row_state(html, workdir)
    row = state['row']
    money = _js_money(expected, signed=True)
    assert 'real bid/ask ₹205.55/206.05' in state['premLine']
    assert f'REAL NET {money}' in state['premLine']
    assert re.search(r'<td class="n" style="color:#fb7185"[^>]*>' + re.escape(money) + r'</td>', row)
    assert f'data-option="CE {opt["strike"]:.0f} · lot 65"' in row
    assert 'data-entry-bid="₹205.55"' in row
    assert 'data-entry-ask="₹206.05"' in row
    assert 'data-exit-bid="₹205.55"' in row
    assert 'data-best-bid="₹205.55"' in row
    assert f'data-real-net="{money}"' in row
    for label in ('ENTRY ASK ', 'EXIT BID ', 'BEST BID ', 'REAL NET '):
        assert label in state['premLine']
    assert 'Δ0.70 proxy' not in html
    assert 'Proxy ₹' not in html


def test_legacy_saved_signals_are_not_backfilled(workdir, frame, monkeypatch):
    legacy = {
        'status': {'feed': 'upstox (live)'},
        'seen': [['NIFTY', '1m', 'W', frame.index[-6].isoformat()]],
        'signals': [{'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'GOLD',
                     't_breakout': frame.index[-6].isoformat(),
                     'option': {'type': 'CE', 'strike': 25050.0, 'lot': 65},
                     'spot': 25047.30, 'stop': 25037.30,
                     'target': 25067.30, 'depth': 20.0,
                     'status': 'CLOSED', 'exit_reason': 'STOP'}],
    }
    workdir.joinpath('signals.json').write_text(json.dumps(legacy))
    chain = _install(monkeypatch, frame, {}, {})

    _run_once()

    chain.assert_not_called()
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert 'premium' not in saved['signals'][0]
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    state = _row_state(html, workdir)
    assert state['dataset']['realNet'] == '' and state['totals']['tot-net'] == 'n/a'
    assert state['premiumNote'] == 'REAL PREMIUM UNAVAILABLE'
    assert 'data-premium="REAL PREMIUM UNAVAILABLE"' in state['row']
    assert 'real premium unavailable' in state['premLine']


def test_chain_failure_is_non_blocking_and_logs_only_exception_type(workdir, frame, monkeypatch, caplog):
    chain = _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {})
    chain.side_effect = RuntimeError('secret-token-must-not-appear')
    caplog.set_level(logging.WARNING, logger=mod.logger.name)

    _run_once()

    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert saved['signals'][0]['premium']['real_net_rs'] is None
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any('RuntimeError' in w for w in warnings)
    assert all('secret-token-must-not-appear' not in w for w in warnings)


def test_fetch_chain_quotes_parses_real_upstox_payload(monkeypatch):
    expiry = '2027-01-05'
    contract = {'status': 'success', 'data': [
        {'expiry': '2020-01-01'}, {'expiry': expiry}, {'expiry': '2027-01-12'}]}
    chain_payload = {'status': 'success', 'data': [{
        'strike_price': 25050.0,
        'call_options': {'instrument_key': 'NSE_FO|25050CE', 'trading_symbol': 'NIFTY25050CE',
                         'market_data': {'ltp': 205.05, 'bid_price': 205.55,
                                         'ask_price': 206.05, 'oi': 892840, 'volume': 420},
                         'option_greeks': {'delta': 0.5941, 'iv': 12.17}},
        'put_options': None,
    }]}
    getter = MagicMock(side_effect=[contract, chain_payload])
    monkeypatch.setattr(mod, '_upstox_get', getter)
    monkeypatch.setattr(mod, 'config', SimpleNamespace(UPSTOX_ANALYTICS_TOKEN='placeholder'))
    mod._expiry_cache.clear()

    quotes = mod.fetch_chain_quotes('NIFTY')

    assert getter.call_count == 2
    assert getter.call_args_list[0].args == ('/option/contract', {'instrument_key': 'NSE_INDEX|Nifty 50'})
    assert getter.call_args_list[1].args == ('/option/chain',
                                             {'instrument_key': 'NSE_INDEX|Nifty 50', 'expiry_date': expiry})
    assert quotes[('CE', 25050.0)]['ask'] == 206.05
    assert quotes[('CE', 25050.0)]['bid'] == 205.55
    assert quotes[('CE', 25050.0)]['delta'] == 0.5941
    assert quotes[('CE', 25050.0)]['source'] == 'upstox /v2/option/chain'
    assert ('PE', 25050.0) not in quotes


def test_choose_cheapest_entry_picks_lowest_eligible_ask():
    s = {'symbol': 'NIFTY', 'spot': 25047.30,
         'option': {'type': 'CE', 'strike': 25000.0, 'lot': 65}}
    quotes = {
        ('CE', 25000.0): {'ask': 190.0, 'bid': 188.0, 'delta': 0.65, 'oi': 200000, 'volume': 90000},
        ('CE', 25050.0): {'ask': 145.20, 'bid': 144.35, 'delta': 0.62, 'oi': 210000, 'volume': 95000},
        ('CE', 25100.0): {'ask': 112.40, 'bid': 111.90, 'delta': 0.51, 'oi': 180000, 'volume': 80000},
        ('CE', 25150.0): {'ask': 80.0, 'bid': 79.0, 'delta': 0.20, 'oi': 100000, 'volume': 50000},
    }
    entry, chosen = mod.choose_cheapest_entry(s, quotes)
    assert chosen['strike'] == 25100.0
    assert chosen['selection'] == 'cheapest_eligible_ask'
    assert entry['fill'] == 112.40 and entry['fill_side'] == 'ask'


def test_update_real_premium_uses_highest_bid_seen():
    prem = mod.empty_premium()
    prem['entry'] = {'ask': 112.40, 'fill': 112.40, 'instrument_key': 'NSE_FO|X'}
    s = {'symbol': 'NIFTY', 'status': 'LIVE',
         'option': {'type': 'CE', 'strike': 25100.0, 'lot': 65},
         'premium': prem}
    first = {('CE', 25100.0): {'ask': 120.0, 'bid': 118.0, 'ltp': 119.0,
                               'delta': 0.51, 'oi': 180000, 'volume': 80000,
                               'expiry': '2027-01-05', 'instrument_key': 'NSE_FO|X'}}
    opt_cost = lambda a, b, q: mod.option_costs('NIFTY', a, b, q)
    mod.update_real_premium(s, first, opt_cost)
    assert s['premium']['best_bid'] == 118.0
    second = {('CE', 25100.0): {'ask': 115.0, 'bid': 114.0, 'ltp': 114.5,
                                'delta': 0.51, 'oi': 180000, 'volume': 80000,
                                'expiry': '2027-01-05', 'instrument_key': 'NSE_FO|X'}}
    mod.update_real_premium(s, second, opt_cost)
    assert s['premium']['exit']['fill'] == 118.0
    assert s['premium']['exit']['exit_bid_now'] == 114.0
    expected = round((118.0 - 112.40) * 65 - calculate_option_costs(112.40, 118.0, 65, exchange='NSE')['total_costs'], 1)
    assert s['premium']['real_net_rs'] == expected


def _levels_frame(today, *, highs, lows, closes):
    idx = pd.date_range(f'{today} 09:30', periods=len(closes), freq='1min', tz=mod.IST)
    return pd.DataFrame({'open': closes, 'high': highs, 'low': lows,
                         'close': closes, 'volume': 1000}, index=idx)


@pytest.mark.parametrize('kind,dirn', [('W', 1), ('M', -1)])
def test_full_size_1to2_no_partials_stop_and_target(kind, dirn):
    today = mod.datetime.now(mod.IST).date()
    entry = 25000.0 if dirn == 1 else 25050.0
    depth = 20.0
    s = {'symbol': 'NIFTY', 'kind': kind, 't_breakout': f'{today} 09:30:00+05:30',
         'depth': depth, 'partial': 123.0, 'runner': 456.0}
    stop = entry - dirn * 0.5 * depth
    target = entry + dirn * depth
    base = _levels_frame(today, highs=[entry] * 5, lows=[entry] * 5, closes=[entry] * 5)
    mod.apply_fill_levels(s, base, 0)
    assert s['spot'] == entry
    assert s['stop'] == pytest.approx(stop)
    assert s['target'] == pytest.approx(target)
    assert s['target'] - s['spot'] == 2 * (s['spot'] - s['stop'])
    assert 'partial' not in s and 'runner' not in s

    # Stop and target touched in the same candle -> conservative stop wins (-0.5R).
    both = _levels_frame(today, highs=[max(stop, target) + 1] * 3,
                         lows=[min(stop, target) - 1] * 3,
                         closes=[entry] * 3)
    mod.classify_signal(s, both)
    assert s['status'] == 'CLOSED' and s['exit_reason'] == 'STOP'
    assert s['realized_pts'] == pytest.approx(-0.5 * depth)
    assert s['exit_price'] == pytest.approx(stop)

    # Target reached first -> full-size +1.0R, no partial booking.
    near_stop = stop + dirn * 0.25 * depth
    beyond_target = target + dirn * 0.25 * depth
    win = _levels_frame(today, highs=[max(near_stop, beyond_target)] * 3,
                        lows=[min(near_stop, beyond_target)] * 3,
                        closes=[target] * 3)
    mod.classify_signal(s, win)
    assert s['status'] == 'CLOSED' and s['exit_reason'] == 'TARGET 1R'
    assert s['realized_pts'] == pytest.approx(1.0 * depth)
    assert s['exit_price'] == pytest.approx(target)

    # 60-min time exit -> directional spot move from entry.
    idx = pd.date_range(f'{today} 09:30', periods=65, freq='1min', tz=mod.IST)
    flat = pd.DataFrame({'open': [entry] * 65, 'high': [entry] * 65,
                         'low': [entry] * 65, 'close': [entry + dirn * 4.0] * 65,
                         'volume': 1000}, index=idx)
    mod.classify_signal(s, flat)
    assert s['status'] == 'CLOSED' and s['exit_reason'] == 'TIME EXIT 60m'
    assert s['realized_pts'] == pytest.approx(4.0)


def test_html_and_live_data_export_1to2_and_1m_5m_toggle(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()

    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'data-sort="target"' in html
    assert "onclick=\"setTf('1m')\"" in html and "onclick=\"setTf('5m')\"" in html
    assert '<span id="tf-label">5m</span>' in html
    assert '0.5R' not in html and '1.5R' not in html
    assert 'Proxy ₹' not in html

    data = json.loads(workdir.joinpath('live_data/NIFTY.json').read_text())
    assert len(data['candles']) == len(frame) // 5
    assert len(data['candles_1m']) == len(frame)
    assert len(data['signals_1m']) == 1
    texts = [m['text'] for m in data['signals_1m'][0]['markers']]
    assert all(t.startswith(('ENTRY ', 'STOP ', 'TGT 1R ')) for t in texts)
    assert len(data['candles_15m']) < len(data['candles'])
    assert len(data['candles_30m']) < len(data['candles_15m'])


def test_failed_signal_append_is_retried(workdir, frame, monkeypatch):
    real_levels = mod.apply_fill_levels
    calls = {'n': 0}

    def flaky(s, fr, entry_idx):
        calls['n'] += 1
        if calls['n'] == 1:
            raise RuntimeError('append failed')
        return real_levels(s, fr, entry_idx)

    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    monkeypatch.setattr(mod, 'apply_fill_levels', flaky)

    _run_once()
    assert calls['n'] == 1
    assert json.loads(workdir.joinpath('signals.json').read_text())['seen'] == []

    _run_once()
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['signals']) == 1
    assert len(saved['seen']) == 1


def test_clicked_row_reports_option_side_and_real_premium_honestly(workdir, frame, monkeypatch):
    key, opt = _mapped_key(frame, 'W')
    quote = _quote()
    quote['ts_ist'] = '1 Jan 2027, 12:08 PM IST'
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: quote}})
    _run_once()

    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    row = _row_html(html, workdir)
    assert f'data-option="CE {opt["strike"]:.0f} · lot 65"' in row
    assert 'data-entry-ask="₹206.05"' in row
    assert 'data-entry-ts="12:08 PM IST"' in row
    assert 'data-exit-bid="₹205.55"' in row
    assert ': premLine(el)' in html
    assert 'ENTRY ASK unavailable' in html and 'EXIT BID unavailable' in html

    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()
    html_no_quote = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    row_no_quote = _row_html(html_no_quote, workdir)
    assert 'data-entry-ask="₹206.05"' in row_no_quote
    assert 'data-exit-bid=""' in row_no_quote and 'data-real-net=""' in row_no_quote


def test_accounting_margin_costs_gross_net_roi_and_html_columns(workdir, frame, monkeypatch):
    key, opt = _mapped_key(frame, 'W')
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: _quote()}})

    _run_once()

    s = json.loads(workdir.joinpath('signals.json').read_text())['signals'][0]
    prem = s['premium']
    ask, bid, lot = 206.05, 205.55, opt['lot']
    assert prem['margin_used_rs'] == round(ask * lot, 2)
    assert prem['gross_rs'] == round((bid - ask) * lot, 2)
    assert prem['costs_rs'] == round(calculate_option_costs(ask, bid, lot, exchange='NSE')['total_costs'], 2)
    assert prem['real_net_rs'] == round(prem['gross_rs'] - prem['costs_rs'], 1)
    assert prem['roi_pct'] == round(prem['real_net_rs'] / prem['margin_used_rs'] * 100, 2)
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    for col in ('Margin ₹', 'Costs ₹', 'Gross ₹', 'Net ₹', 'ROI %', 'R'):
        assert f'data-label="{col}"' in html
    state = _row_state(html, workdir)
    assert 'REAL NET ' in state['premLine']
    header = state['totals']['header-agg']
    assert ' · MARGIN ₹' in header and ' · COSTS ₹' in header
    roi = f'{prem["roi_pct"]:+.2f}%'
    assert f'>{roi}</td>' in state['row']
    assert f'ROI {roi}' in state['premiumNote']
    assert state['totals']['tot-roi'] == roi

    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()
    html_missing = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'REAL P&L n/a · MARGIN n/a · COSTS n/a · 0 priced / 1 rows' in html_missing
    assert 'REAL PREMIUM UNAVAILABLE' in html_missing


def test_update_real_premium_refuses_mismatched_instrument_key():
    prem = mod.empty_premium()
    prem['entry'] = {'ask': 112.40, 'instrument_key': 'NSE_FO|A'}
    s = {'symbol': 'NIFTY', 'status': 'LIVE',
         'option': {'type': 'CE', 'strike': 25100.0, 'lot': 65},
         'premium': prem}
    q = {('CE', 25100.0): {'ask': 120.0, 'bid': 118.0, 'ltp': 119.0,
                           'instrument_key': 'NSE_FO|B', 'ts_ist': '1 Jan 2027, 2:29 PM IST'}}
    mod.update_real_premium(s, q, lambda a, b, qty: mod.option_costs('NIFTY', a, b, qty))
    assert all(s['premium'][k] is None for k in
               ('exit', 'real_net_rs', 'best_bid', 'margin_used_rs', 'costs_rs', 'gross_rs', 'roi_pct'))
    assert s['premium']['entry']['instrument_key'] == 'NSE_FO|A'


def test_best_bid_not_updated_on_closed_signals():
    prem = mod.empty_premium()
    prem['entry'] = {'ask': 112.40, 'instrument_key': 'NSE_FO|A'}
    s = {'symbol': 'NIFTY', 'status': 'CLOSED',
         'option': {'type': 'CE', 'strike': 25100.0, 'lot': 65},
         'premium': prem}
    q = {('CE', 25100.0): {'ask': 120.0, 'bid': 118.0, 'ltp': 119.0,
                           'instrument_key': 'NSE_FO|A', 'ts_ist': '1 Jan 2027, 2:29 PM IST'}}
    mod.update_real_premium(s, q, lambda a, b, qty: mod.option_costs('NIFTY', a, b, qty))
    assert s['premium']['best_bid'] is None and s['premium']['exit'] is None
    s['status'] = 'LIVE'
    mod.update_real_premium(s, q, lambda a, b, qty: mod.option_costs('NIFTY', a, b, qty))
    assert s['premium']['best_bid'] == 118.0
    assert s['premium']['best_bid_ts_ist'] == '1 Jan 2027, 2:29 PM IST'


def test_backfilled_signals_have_no_future_dated_premium(workdir, frame, monkeypatch):
    i = len(frame) - 6
    key = mod._sig_key('NIFTY', '1m', 'W', frame.index[i].isoformat())
    workdir.joinpath('signals.json').write_text(json.dumps({'seen': [list(key)], 'signals': []}))
    opt = mod.itm_option('NIFTY', float(frame['open'].iloc[i + 1]), 'W')
    quote = _quote()
    quote['ts_ist'] = mod.hdt(mod.datetime.now(mod.IST))
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}},
             {'NIFTY': {(opt['type'], opt['strike']): quote}})

    _run_once()

    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['signals']) == 1
    s = saved['signals'][0]
    assert s.get('backfill') is True
    assert s['premium']['entry']['entry_basis'] == 'first_live_observation'
    assert s['premium']['real_net_rs'] is not None
    assert 'realized_pts' in s and 'exit_reason' in s and 'r_mult' in s
    assert all(mod.premium_is_causal(x) for x in saved['signals'])
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'data-label="V3 LTP ₹"' in html


def test_telegram_alerts_toggle_and_export(workdir, frame, monkeypatch):
    alerts = [
        {'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'A+',
         'decision_ts': '2027-01-01T10:23:00+05:30', 'alert_ts_ist': '2027-01-01T10:24:27+05:30',
         'pre_ref': 'PRE-FORMING', 'chart_path': '/charts/NIFTY.png', 'neckline': 25050.0},
        {'symbol': 'SENSEX', 'tf': '5m', 'kind': 'M', 'grade': 'A',
         'decision_ts': '2027-01-01T11:00:00+05:30', 'alert_ts_ist': '2027-01-01T11:00:10+05:30',
         'pre_ref': None, 'chart_path': None, 'neckline': 82000.0},
    ]
    stub = SimpleNamespace(
        load_telegram_alerts=MagicMock(return_value=alerts),
        to_preview_hits=MagicMock(return_value=[{'symbol': a['symbol'], 'source': 'telegram'}
                                                 for a in alerts]),
    )
    monkeypatch.setattr(mod, '_load_telegram_adapter', lambda: stub)
    _install(monkeypatch, frame, {}, {})

    _run_once()

    assert stub.load_telegram_alerts.call_args.kwargs['symbols'] == ('NIFTY', 'SENSEX')
    data = json.loads(workdir.joinpath('live_data/telegram_alerts.json').read_text())
    assert data['source'] == 'telegram-wm-alerts'
    assert len(data['alerts']) == 2 and len(data['preview_hits']) == 2
    assert {a['symbol'] for a in data['alerts']} == {'NIFTY', 'SENSEX'}
    assert all({'grade', 'kind', 'tf', 'decision_ts', 'alert_ts_ist',
                'pre_ref', 'chart_path', 'neckline'} <= a.keys() for a in data['alerts'])
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'Telegram alerts' in html and 'setLedgerSource(\'telegram\')' in html
    assert 'Source: telegram-wm-alerts' in html


def test_option_quotes_recording_and_option_chart_pane(workdir, frame, monkeypatch):
    key, opt = _mapped_key(frame, 'W')
    quote = _quote()
    quote['ts_ist'] = '1 Jan 2027, 2:29 PM IST'
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}},
             {'NIFTY': {key: quote}})

    _run_once()

    data = json.loads(workdir.joinpath('live_data/option_quotes.json').read_text())
    series_key = next(k for k in data['series'] if k.startswith(f"NIFTY|{opt['type']}|{opt['strike']:g}"))
    pts = data['series'][series_key]
    assert len(pts) >= 1
    p = pts[0]
    assert all(k in p for k in ('t', 'ts_ist', 'bid', 'ask', 'ltp', 'delta', 'iv', 'oi', 'instrument_key'))
    assert p['bid'] == 205.55 and p['ask'] == 206.05
    assert p['instrument_key'] == quote['instrument_key']
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'id="lc-option"' in html and 'loadOptionChart' in html
    assert 'REAL CHAIN BID/ASK' in html
    assert 'No recorded chain quotes for this historical' in html


def test_post_close_exit_bid_is_scrubbed_as_non_causal(workdir, frame, monkeypatch):
    today = mod.datetime(2027, 1, 1, tzinfo=mod.IST).date()
    idx = pd.date_range(f'{today} 09:30', periods=10, freq='1min', tz=mod.IST)
    closes = [25000.0 + i for i in range(10)]
    d = pd.DataFrame({'open': closes, 'high': [c + 1 for c in closes],
                      'low': [c - 1 for c in closes], 'close': closes,
                      'volume': 1000}, index=idx)
    s = {'symbol': 'NIFTY', 'kind': 'W', 't_breakout': idx[0].isoformat(),
         'entry_t': idx[1].isoformat(), 'depth': 10.0,
         'spot': closes[1], 'stop': closes[1] - 5.0, 'target': closes[1] + 10.0,
         'status': 'CLOSED', 'exit_reason': 'TARGET 1R',
         'option': {'type': 'CE', 'strike': 25000.0, 'lot': 65},
         'premium': {
             'entry': {'ask': 120.0, 'instrument_key': 'NSE_FO|A',
                       'ts_ist': mod.hdt(idx[1])},
             'exit': {'fill': 180.0, 'instrument_key': 'NSE_FO|A',
                      'ts_ist': '1 Jan 2027, 2:29 PM IST'},
             'real_net_rs': 3800.0, 'best_bid': 180.0},
         }
    assert not mod.premium_exit_is_causal(s, d)
    s['premium']['exit']['ts_ist'] = mod.hdt(idx[4])
    assert mod.premium_exit_is_causal(s, d)


def test_fetch_option_v3_candles_parses_real_upstox_payload(monkeypatch):
    import requests

    payload = {'status': 'success', 'data': {'candles': [
        ['2027-01-01T09:16:00+05:30', 100.5, 104.0, 99.0, 103.25, 12500, 0],
        ['2027-01-01T09:15:00+05:30', 100.0, 101.0, 98.5, 100.5, 11000, 0],
    ]}}
    getter = MagicMock(return_value=SimpleNamespace(status_code=200, json=lambda: payload))
    monkeypatch.setattr(requests, 'get', getter)
    monkeypatch.setattr(mod.config, 'UPSTOX_ANALYTICS_TOKEN', 'placeholder')
    mod._V3_CANDLE_CACHE.clear()

    candles = mod.fetch_option_v3_candles('NSE_FO|44006')

    assert getter.call_args.args[0] == (
        'https://api.upstox.com/v3/historical-candle/intraday/NSE_FO%7C44006/minutes/1')
    assert len(candles) == 2
    assert candles[0]['t'] < candles[1]['t']
    assert candles[0]['o'] == 100.0 and candles[0]['c'] == 100.5
    assert candles[0]['source'] == 'upstox_v3_option_ohlc'
    assert candles[0]['instrument_key'] == 'NSE_FO|44006'
    assert candles[0]['bid'] is None and candles[0]['ask'] is None
    assert len(mod.fetch_option_v3_candles('NSE_FO|44006')) == 2 and getter.call_count == 1


def test_html_renders_v3_option_candlesticks_and_timestamp_markers(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()

    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'LightweightCharts.CandlestickSeries' in html
    assert 'REAL OPTION OHLC (Upstox V3)' in html
    assert 'REAL CHAIN BID/ASK' in html
    assert 'istTsToEpoch' in html and 'snapMarkerTime' in html
    assert 'Option chart feed unavailable' in html
    assert 'data-entry-ts-ist' in html and 'data-exit-ts-ist' in html
    assert 'upColor: \'#4ade80\', downColor: \'#fb7185\'' in html


def test_live_signal_initialized_from_first_chain_observation(workdir, frame, monkeypatch):
    i = len(frame) - 6
    key = mod._sig_key('NIFTY', '1m', 'W', frame.index[i].isoformat())
    workdir.joinpath('signals.json').write_text(json.dumps({'seen': [list(key)], 'signals': []}))
    opt = mod.itm_option('NIFTY', float(frame['open'].iloc[i + 1]), 'W')
    quote = _quote()
    quote['ts_ist'] = mod.hdt(mod.datetime.now(mod.IST))
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}},
             {'NIFTY': {(opt['type'], opt['strike']): quote}})

    _run_once()

    saved = json.loads(workdir.joinpath('signals.json').read_text())['signals'][0]
    assert saved['status'] == 'LIVE'
    p = saved['premium']
    assert p['entry']['ask'] == 206.05
    assert p['entry']['entry_basis'] == 'first_live_observation'
    assert p['entry']['ts_ist'] == quote['ts_ist']
    assert p['margin_used_rs'] == round(206.05 * 65, 2)
    assert p['gross_rs'] == round((205.55 - 206.05) * 65, 2)
    assert p['costs_rs'] == round(calculate_option_costs(206.05, 205.55, 65, exchange='NSE')['total_costs'], 2)
    assert p['real_net_rs'] == round(p['gross_rs'] - p['costs_rs'], 1)
    assert p['roi_pct'] == round(p['real_net_rs'] / p['margin_used_rs'] * 100, 2)
    oq = json.loads(workdir.joinpath('live_data/option_quotes.json').read_text())
    opt = mod.itm_option('NIFTY', float(frame['open'].iloc[i + 1]), 'W')
    assert any(k.startswith(f"NIFTY|{opt['type']}|{opt['strike']:g}") for k in oq['series'])


def test_closed_trade_v3_ltp_realization_and_html_column(workdir, frame):
    i = len(frame) - 6
    entry_t = frame.index[i + 1]
    spot = float(frame['open'].iloc[i + 1])
    s = {'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'PLATINUM',
         't_breakout': frame.index[i].isoformat(), 'entry_t': entry_t.isoformat(),
         'spot': spot, 'stop': spot - 10.0, 'target': spot + 20.0, 'depth': 20.0,
         'status': 'CLOSED', 'exit_reason': 'STOP', 'exit_price': spot - 10.0,
         'exit_t': frame.index[i + 5].isoformat(),
         'option': mod.itm_option('NIFTY', spot, 'W'), 'premium': mod.empty_premium()}
    key = f"NIFTY|{s['option']['type']}|{s['option']['strike']:g}"
    candles = [{'t': int(ts.timestamp()), 'o': 100.0 + k, 'h': 102.0 + k,
                'l': 98.0 + k, 'c': 100.0 + k, 'v': 1000,
                'bid': None, 'ask': None, 'instrument_key': 'NSE_FO|X',
                'source': 'upstox_v3_option_ohlc'}
               for k, ts in enumerate(frame.index[i - 2:i + 6])]
    workdir.joinpath('live_data/option_quotes.json').write_text(
        json.dumps({'source': 'upstox_v3_option_ohlc', 'series': {key: candles}}))

    realized = mod.realize_v3_ltp([s], {'NIFTY': frame})
    p = s['premium']
    assert realized == 1
    assert p['ltp_basis'] == 'upstox_v3_option_ohlc'
    assert p['entry'] is None and p['exit'] is None
    assert p['basis'] == 'upstox_v3_option_ohlc'
    assert p['label'] == 'V3 OPTION OHLC (not bid/ask fill)'
    assert p['real_net_rs'] == p['ltp_net_rs']
    assert p['entry_ltp'] == 103.0 and p['exit_ltp'] >= p['entry_ltp']
    assert p['ltp_gross_rs'] == round((p['exit_ltp'] - p['entry_ltp']) * 65, 2)
    assert p['ltp_costs_rs'] == round(calculate_option_costs(p['entry_ltp'], p['exit_ltp'], 65, exchange='NSE')['total_costs'], 2)
    assert p['ltp_net_rs'] == round(p['ltp_gross_rs'] - p['ltp_costs_rs'], 1)
    assert p['ltp_roi_pct'] == round(p['ltp_net_rs'] / (p['entry_ltp'] * 65) * 100, 2)

    mod.render_html([s], {'feed': 'upstox (live)'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'data-label="V3 LTP ₹"' in html
    assert 'data-ltp-net=' in html and 'upstox_v3_option_ohlc' in html
    assert f'{p["ltp_net_rs"]:+,.0f}' in html


def test_exit_t_recorded_and_winning_v3_ltp_uses_distinct_candles(workdir):
    today = mod.datetime.now(mod.IST).date()
    idx = pd.date_range(f'{today} 09:30', periods=20, freq='1min', tz=mod.IST)
    closes = [25000.0 + i for i in range(20)]
    d = pd.DataFrame({'open': closes, 'high': closes, 'low': closes,
                      'close': closes, 'volume': 1000}, index=idx)
    s = {'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'PLATINUM',
         't_breakout': idx[0].isoformat(), 'entry_t': idx[1].isoformat(),
         'spot': closes[1], 'depth': 10.0, 'stop': closes[1] - 5.0,
         'target': closes[1] + 10.0, 'status': 'LIVE', 'exit_reason': 'open',
         'option': mod.itm_option('NIFTY', closes[1], 'W'),
         'premium': mod.empty_premium()}
    win_frame = d.copy()
    win_frame.loc[idx[6], 'high'] = s['target']
    mod.classify_signal(s, win_frame)
    assert s['status'] == 'CLOSED' and s['exit_reason'] == 'TARGET 1R'
    assert s['exit_t'] == idx[6].isoformat() and s['realized_pts'] == 10.0

    stop = dict(s, status='LIVE', exit_t=None)
    stop_frame = d.copy()
    stop_frame.loc[idx[4], 'low'] = stop['stop']
    mod.classify_signal(stop, stop_frame)
    assert stop['exit_reason'] == 'STOP' and stop['exit_t'] == idx[4].isoformat()

    candles = [{'t': int(ts.timestamp()), 'o': 100.0 + 2 * k, 'h': 101.0 + 2 * k,
                'l': 99.0 + 2 * k, 'c': 100.0 + 2 * k, 'v': 1000,
                'bid': None, 'ask': None, 'instrument_key': 'NSE_FO|X',
                'source': 'upstox_v3_option_ohlc'} for k, ts in enumerate(idx)]
    key = f"NIFTY|{s['option']['type']}|{s['option']['strike']:g}"
    workdir.joinpath('live_data/option_quotes.json').write_text(
        json.dumps({'source': 'upstox_v3_option_ohlc', 'series': {key: candles}}))

    assert mod.realize_v3_ltp([s], {'NIFTY': win_frame}) == 1
    p = s['premium']
    assert p['ltp_entry_candle_t'] == int(idx[1].timestamp())
    assert p['ltp_exit_candle_t'] == int(idx[6].timestamp())
    assert p['ltp_exit_candle_t'] > p['ltp_entry_candle_t']
    assert p['entry_ltp'] == 102.0 and p['exit_ltp'] == 112.0
    assert p['ltp_gross_rs'] > 0 and p['ltp_net_rs'] > 0
    assert p['ltp_entry_ts_ist'] and p['ltp_exit_ts_ist']

    mod.render_html([s], {'feed': 'upstox (live)'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    row = _row_html(html, workdir)
    assert 'data-entry-ltp="₹102.00"' in row
    assert 'data-exit-ltp="₹112.00"' in row
    assert 'data-entry-ltp-ts-ist=' in row and 'data-exit-ltp-ts-ist=' in row
    assert 'data-ltp-net-rs=' in row and 'data-ltp-roi-pct=' in row
    assert 'ENTRY LTP ' in html and 'V3 OPTION OHLC (not bid/ask fill)' in html


def test_telegram_tab_joins_live_position_with_real_premium(workdir, frame, monkeypatch):
    i = len(frame) - 6
    dec_ts = frame.index[i].isoformat()
    live_sig = {
        'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'PLATINUM',
        't_breakout': dec_ts, 'status': 'LIVE', 'exit_reason': 'open',
        'entry_t': frame.index[i + 1].isoformat(), 'exit_t': None,
        'spot': float(frame['open'].iloc[i + 1]),
        'stop': float(frame['open'].iloc[i + 1]) - 10.0,
        'target': float(frame['open'].iloc[i + 1]) + 20.0,
        'depth': 20.0, 'realized_pts': 0.0, 'live_pts': 4.2, 'r_mult': 0.21,
        'option': mod.itm_option('NIFTY', float(frame['open'].iloc[i + 1]), 'W'),
        'premium': {'entry': {'ask': 146.2, 'bid': 145.8, 'ts_ist': mod.hdt(frame.index[-1]),
                              'entry_basis': 'first_live_observation',
                              'instrument_key': 'NSE_FO|44006'},
                    'exit': {'fill': 145.8, 'ts_ist': mod.hdt(frame.index[-1]),
                             'instrument_key': 'NSE_FO|44006'},
                    'real_net_rs': -36.1, 'best_bid': 145.8,
                    'margin_used_rs': 9503.0, 'costs_rs': 10.06,
                    'gross_rs': -26.0, 'roi_pct': -0.38,
                    'ltp_basis': None, 'entry_ltp': None, 'exit_ltp': None,
                    'ltp_gross_rs': None, 'ltp_costs_rs': None,
                    'ltp_net_rs': None, 'ltp_roi_pct': None,
                    'ltp_entry_ts_ist': None, 'ltp_exit_ts_ist': None},
    }
    workdir.joinpath('signals.json').write_text(json.dumps({'seen': [], 'signals': [live_sig]}))
    alerts = [
        {'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'A+', 'status': 'CONFIRMED',
         'decision_ts': dec_ts, 'alert_ts_ist': '01 Jan 2027, 2:59 PM IST',
         'pre_ref': 'CONFIRMED', 'chart_path': '/charts/NIFTY.png', 'neckline': 25050.0},
        {'symbol': 'SENSEX', 'tf': '5m', 'kind': 'M', 'grade': 'WATCH', 'status': 'PRE-FORMING',
         'decision_ts': '2027-01-01T11:00:00+05:30', 'alert_ts_ist': '01 Jan 2027, 11:01 AM IST',
         'pre_ref': 'PRE-FORMING', 'chart_path': None, 'neckline': None},
    ]
    stub = SimpleNamespace(load_telegram_alerts=MagicMock(return_value=alerts),
                           to_preview_hits=MagicMock(return_value=[{'symbol': a['symbol'], 'source': 'telegram'}
                                                                    for a in alerts]))
    monkeypatch.setattr(mod, '_load_telegram_adapter', lambda: stub)
    opt = live_sig['option']
    chain_q = {'ask': 146.2, 'bid': 145.8, 'ltp': 146.0, 'delta': 0.45, 'iv': 10.0,
               'oi': 1000000, 'volume': 500000, 'expiry': '2027-01-05',
               'instrument_key': 'NSE_FO|44006', 'ts_ist': mod.hdt(frame.index[-1]),
               'source': 'upstox /v2/option/chain'}
    _install(monkeypatch, frame, {}, {'NIFTY': {(opt['type'], opt['strike']): chain_q}})

    _run_once()

    data = json.loads(workdir.joinpath('live_data/telegram_alerts.json').read_text())
    joined = data['alerts'][0]
    assert joined['status'] == 'LIVE' and joined['matched'] is True
    expected_net = round((145.8 - 146.2) * 65
                         - calculate_option_costs(146.2, 145.8, 65, exchange='NSE')['total_costs'], 1)
    assert joined['premium']['real_net_rs'] == expected_net
    assert joined['premium']['margin_used_rs'] == 9503.0
    assert joined['option']['type'] == 'CE' and joined['entry'] == live_sig['spot']
    assert joined['data-entry-ts-ist'] == mod.hdt(frame.index[-1])
    assert data['alerts'][1]['status'] == 'PRE-FORMING' and data['alerts'][1]['matched'] is False
    assert 'premium' not in data['alerts'][1] and 'realized_pts' not in data['alerts'][1]
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    joined_row = _row_html(html, workdir, telegram=True)
    watch_row = _row_html(html, workdir, telegram=True, index=1)
    assert ">LIVE</span>" in joined_row
    assert f'data-real-net="{_js_money(expected_net, signed=True)}"' in joined_row
    assert '>WATCH</span>' in watch_row
    assert 'WATCH ONLY · no option position · premium not applicable' in watch_row
    assert 'data-real-net="₹' not in watch_row


def test_clicked_row_focus_zoom_and_clear_full_view(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {}, {})
    _run_once()
    html_text = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'function focusLogicalRange(' in html_text
    assert 'entryIdx - 2' in html_text and 'exitIdx + 2' in html_text
    assert 'function applyFocusRange(' in html_text
    assert 'applyFocusRange(chart, range, 16, 8);' in html_text
    assert 'applyFocusRange(optChart, optRange, 32, 2);' in html_text
    assert 'selBo = null; selKey = null; focusRange = null;' in html_text
    result = _run_inline(html_text, workdir, r"""
var calls = [];
var fakeApi = {
  timeScale: function() { return {setVisibleLogicalRange: function(range) { calls.push(['range', range]); }}; },
  applyOptions: function(options) { calls.push(['options', options]); }
};
applyFocusRange(fakeApi, {from: 3, to: 8}, 16, 8);
var markerPts = [{t: 100}, {t: 200}, {t: 300}];
console.log('__MONITOR_RESULT__' + JSON.stringify({calls: calls, markers: {
  before: snapMarkerTime(50, markerPts), exact: snapMarkerTime(200, markerPts),
  between: snapMarkerTime(250, markerPts), after: snapMarkerTime(350, markerPts),
  missing: snapMarkerTime(null, markerPts)
}}));
""")
    assert result['calls'] == [
        ['options', {'timeScale': {'barSpacing': 16, 'rightOffset': 8}}],
        ['range', {'from': 3, 'to': 8}],
    ]
    assert result['markers'] == {'before': 100, 'exact': 200, 'between': 200,
                                 'after': 300, 'missing': 100}


def test_vg_time_ok_extended_to_market_close():
    today = mod.datetime.now(mod.IST).date()
    ts = lambda h, m: pd.Timestamp(f'{today} {h:02d}:{m:02d}', tz=mod.IST)
    assert mod.vg_time_ok(ts(9, 30)) is True
    assert mod.vg_time_ok(ts(14, 56)) is True
    assert mod.vg_time_ok(ts(15, 29)) is True
    assert mod.vg_time_ok(ts(15, 30)) is False


def test_independent_tf_buttons_sequencing_and_unified_selection(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {}, {})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    for tf in ('1m', '5m', '15m', '30m'):
        assert f"onclick=\"setTf('{tf}')\"" in html
    for tf in ('1m', '5m', '15m'):
        assert f"onclick=\"setOptTf('{tf}')\"" in html
    assert 'function aggregateOhlc(' in html and 'function bucketIstMinute(' in html
    assert 'symRequestSeq = 0, optRequestSeq = 0' in html
    assert 'if (req !== symRequestSeq) return;' in html
    assert 'if (req !== optRequestSeq) return;' in html
    assert 'function selectRow(' in html
    assert 'function selectTrade(sym, tf, kind, bo, el) { selectRow(sym, tf, kind, bo, el); }' in html
    assert 'function selectTelegramRow(sym, tf, kind, bo, el) { selectRow(sym, tf, kind, bo, el); }' in html
    assert 'data-key="' in html
    assert 'setLedgerSource' in html and 'loadOptionChart(null, null, null)' in html
    assert 'id="pane-count"' in html and 'id="opt-provenance"' in html
    assert 'real option entry/exit unavailable' in html


def test_full_ltp_timestamps_and_v3_contract_causality(workdir):
    today = mod.datetime(2027, 1, 1, tzinfo=mod.IST).date()
    idx = pd.date_range(f'{today} 09:30', periods=20, freq='1min', tz=mod.IST)
    closes = [25000.0 + i for i in range(20)]
    d = pd.DataFrame({'open': closes, 'high': closes, 'low': closes,
                      'close': closes, 'volume': 1000}, index=idx)
    d.loc[idx[6], 'high'] = closes[1] + 10.0
    s = {'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'PLATINUM',
         't_breakout': idx[0].isoformat(), 'entry_t': idx[1].isoformat(),
         'spot': closes[1], 'depth': 10.0, 'stop': closes[1] - 5.0,
         'target': closes[1] + 10.0, 'status': 'LIVE', 'exit_reason': 'open',
         'option': mod.itm_option('NIFTY', closes[1], 'W'), 'premium': mod.empty_premium()}
    mod.classify_signal(s, d)
    assert s['exit_t'] == idx[6].isoformat()
    key = f"NIFTY|{s['option']['type']}|{s['option']['strike']:g}"
    candles = [{'t': int(ts.timestamp()), 'o': 100.0 + 2 * k, 'h': 101.0 + 2 * k,
                'l': 99.0 + 2 * k, 'c': 100.0 + 2 * k, 'v': 1000,
                'bid': None, 'ask': None, 'instrument_key': 'NSE_FO|TRADED',
                'source': 'upstox_v3_option_ohlc'} for k, ts in enumerate(idx)]
    workdir.joinpath('live_data/option_quotes.json').write_text(
        json.dumps({'source': 'upstox_v3_option_ohlc', 'series': {key: candles}}))
    s['option']['instrument_key'] = 'NSE_FO|OTHER'
    assert mod.realize_v3_ltp([s], {'NIFTY': d}) == 0
    assert s['premium']['ltp_net_rs'] is None
    s['option']['instrument_key'] = 'NSE_FO|TRADED'
    assert mod.realize_v3_ltp([s], {'NIFTY': d}) == 1
    p = s['premium']
    assert p['entry_ltp'] == candles[1]['o'] and p['exit_ltp'] == candles[6]['c']
    assert p['ltp_entry_candle_t'] == int(idx[1].timestamp())
    assert p['ltp_exit_candle_t'] == int(idx[6].timestamp())
    assert p['basis'] == 'upstox_v3_option_ohlc'
    assert p['label'] == 'V3 OPTION OHLC (not bid/ask fill)'
    assert p['real_net_rs'] == p['ltp_net_rs'] == round(p['gross_rs'] - p['costs_rs'], 1)
    mod.render_html([s], {'feed': 'upstox (live)'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    row = _row_html(html, workdir)
    assert 'data-entry-ltp-ts-ist="01 Jan 2027, 9:31 AM IST"' in row
    assert 'data-exit-ltp-ts-ist="01 Jan 2027, 9:36 AM IST"' in row


def test_row_click_signature_matches_onclick_and_full_timestamps(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'function selectTrade(sym, tf, kind, bo, el)' in html
    assert 'function selectTelegramRow(sym, tf, kind, bo, el)' in html
    row = _row_html(html, workdir)
    assert 'onclick="selectByKey(&quot;' in row
    wrapper = re.search(r"function selectTrade\(([^)]*)\)", html)
    assert wrapper is not None and len(wrapper.group(1).split(',')) == 5
    assert 'data-key="' in row and 'data-entry-ts-ist="' in row and 'data-exit-ts-ist="' in row
    assert html.count('tickMarkFormatter:') == 2
    assert html.count('localization: { timeFormatter:') == 2
    assert "options = {timeZone: 'Asia/Kolkata'}" in html
    assert "label + ' IST' : label;" in html


def test_dense_sortable_ledger_and_equal_auto_size_chart_panes(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {}})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'table.ledger td{padding:4px 8px;line-height:1.25' in html
    assert 'table.ledger thead th{position:sticky;top:0;z-index:2;background:#13161c;color:#9ba3af;font-weight:600;font-size:12px;text-align:left;padding:5px 8px' in html
    assert 'tr.group td{background:#13161c;color:#9ba3af;font-weight:600;letter-spacing:.4px;padding:5px 8px' in html
    assert '.badge{display:inline-block;font-size:12px;font-weight:600;line-height:14px;padding:0 5px' in html
    assert 'function sortLedger(col)' in html and 'function rawVal(r, col)' in html
    assert 'function filteredSortedRows()' in html
    headers = re.findall(r'<th\s[^>]*>', html)
    assert len(headers) == 17
    assert all('data-sort="' in h and "onclick=\"sortLedger('" in h for h in headers)
    assert '#lc-chart{flex:1 1 0;min-height:0;width:100%}' in html
    assert '#lc-option{flex:1 1 0;min-height:0;width:100%}' in html
    assert html.count('autoSize: true') == 2
    assert 'autoSize: false' not in html
    assert 'height: 160' not in html


def test_ledger_tf_symbol_status_filter_controls_and_logic(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {}, {})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'id="filter-bar"' in html and 'id="filter-count"' in html
    for fid in ('tf-filter', 'sym-filter', 'status-filter'):
        assert f'<select id="{fid}" onchange="applyFilters()">' in html
    assert '<option value="ALL">TF ALL</option>' in html
    for tf in ('1m', '5m', '15m', '30m'):
        assert f'<option value="{tf}">TF {tf}</option>' in html
    for sym in ('NIFTY', 'SENSEX'):
        assert f'<option value="{sym}">' in html
    for st in ('LIVE', 'CLOSED', 'WATCH'):
        assert f'<option value="{st}">' in html
    assert 'function applyFilters()' in html and 'function rowMatches(r)' in html
    assert 'function filteredSortedRows()' in html
    assert "isTelegram ? ' rows' : ' trades'" in html
    tfoot = re.search(r'<tfoot>(.*?)</tfoot>', html, re.S)
    assert tfoot is not None
    assert len(re.findall(r'<td[^>]*>', tfoot.group(1))) == 17
    for tid in ('total-count', 'tot-pts', 'tot-r', 'tot-margin', 'tot-costs',
                'tot-gross', 'tot-net', 'tot-roi', 'tot-ltp'):
        assert f'id="{tid}"' in html
    assert 'function updateTotals(filtered)' in html and 'updateTotals(filtered);' in html


def test_date_picker_archive_index_and_date_scoped_data_path(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {}, {})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert '<input type="date" id="date-picker"' in html
    assert 'onchange="loadDate()"' in html
    assert 'function loadDate()' in html
    assert "fetch('history/index.json')" in html
    assert "var base = 'history/' + date + '/'" in html
    assert "'signals.json'" in html and "'option_quotes.json'" in html
    assert "'telegram_alerts.json'" in html and "'NIFTY.json'" in html and "'SENSEX.json'" in html
    assert 'No archived trades for ' in html
    assert 'function modelRows()' in html and 'archiveData.signals || []' in html
    assert 'function applySymData(' in html


def test_exchange_specific_option_costs_and_totals(workdir, frame, monkeypatch):
    from backtest.costs import (OPTION_BROKERAGE_CAP, OPTION_BROKERAGE_PCT,
                                OPTION_EXCHANGE_CHARGES_PCT, OPTION_GST_PCT,
                                OPTION_SEBI_FEE_PCT, OPTION_STAMP_DUTY_PCT, OPTION_STT_PCT)
    assert OPTION_EXCHANGE_CHARGES_PCT['NSE'] == 0.0003553
    assert OPTION_EXCHANGE_CHARGES_PCT['BSE'] == 0.000325
    assert OPTION_STT_PCT == 0.0015
    assert OPTION_SEBI_FEE_PCT == 0.000001
    assert OPTION_STAMP_DUTY_PCT == 0.00003
    assert OPTION_BROKERAGE_PCT == 0.0003 and OPTION_BROKERAGE_CAP == 20.0
    assert OPTION_GST_PCT == 0.18
    nse = calculate_option_costs(100.0, 110.0, 65, exchange='NSE')['total_costs']
    bse = calculate_option_costs(100.0, 110.0, 65, exchange='BSE')['total_costs']
    assert bse < nse
    assert mod.option_costs('NIFTY', 100.0, 110.0, 65) == nse
    assert mod.option_costs('SENSEX', 100.0, 110.0, 65) == bse
    # Exchange is derived from the traded instrument_key, not from the symbol name.
    assert mod.option_exchange('NIFTY', 'NSE_FO|44006') == 'NSE'
    assert mod.option_exchange('SENSEX', 'BSE_FO|832349') == 'BSE'
    assert mod.option_exchange('HDFCBANK', 'NSE_FO|HDFCBANK261230CE') == 'NSE'
    assert mod.option_exchange('RELIANCE', 'NSE_FO|RELIANCE261230PE') == 'NSE'
    assert mod.option_costs('HDFCBANK', 100.0, 110.0, 550, 'NSE_FO|HDFCBANK261230CE') == \
        calculate_option_costs(100.0, 110.0, 550, exchange='NSE')['total_costs']
    assert mod.option_costs('RELIANCE', 100.0, 110.0, 250, 'NSE_FO|RELIANCE261230PE') == \
        calculate_option_costs(100.0, 110.0, 250, exchange='NSE')['total_costs']
    assert mod.option_costs('SENSEX', 100.0, 110.0, 20, 'BSE_FO|832349') == \
        calculate_option_costs(100.0, 110.0, 20, exchange='BSE')['total_costs']
    with pytest.raises(ValueError):
        mod.option_exchange('UNKNOWN_STOCK', 'NSE_EQ|RELIANCE')
    with pytest.raises(ValueError):
        mod.option_exchange('UNKNOWN_STOCK')
    # Sell STT applies to exit premium on long options.
    assert calculate_option_costs(100.0, 110.0, 65, exchange='NSE')['breakdown']['sell_stt'] > 0

    key, _ = _mapped_key(frame, 'W')
    quote = _quote()
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: quote}})
    _run_once()
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    s = saved['signals'][0]
    p = s['premium']
    assert p['costs_rs'] == round(calculate_option_costs(206.05, 205.55, 65, exchange='NSE')['total_costs'], 2)
    assert p['real_net_rs'] == round(p['gross_rs'] - p['costs_rs'], 1)
    assert p['roi_pct'] == round(p['real_net_rs'] / p['margin_used_rs'] * 100, 2)
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'id="header-agg"' in html


def test_nse_stock_instrument_key_cost_path_and_normalize_with_none_net():
    ik = 'NSE_FO|HDFCBANK261230CE'
    prem = mod.empty_premium()
    prem['entry'] = {'ask': 40.0, 'bid': 39.5, 'instrument_key': ik}
    s = {'symbol': 'HDFCBANK', 'status': 'LIVE',
         'option': {'type': 'CE', 'strike': 1700.0, 'lot': 550, 'instrument_key': ik},
         'premium': prem}
    quotes = {(s['option']['type'], s['option']['strike']):
              {'ask': 41.0, 'bid': 39.8, 'ltp': 40.2, 'instrument_key': ik,
               'ts_ist': '01 Jan 2027, 3:00 PM IST'}}
    mod.update_real_premium(s, quotes, mod.option_cost_fn('HDFCBANK'))
    exp = calculate_option_costs(40.0, 39.8, 550, exchange='NSE')['total_costs']
    assert s['premium']['costs_rs'] == round(exp, 2)
    assert s['premium']['real_net_rs'] == round((39.8 - 40.0) * 550 - exp, 1)

    # real_net_rs=None with valid real marks must still initialize accounting.
    saved_prem = mod.empty_premium()
    saved_prem.update(entry={'ask': 40.0, 'instrument_key': ik},
                      exit={'fill': 44.0, 'instrument_key': ik})
    saved = {'symbol': 'HDFCBANK', 'option': {'type': 'CE', 'strike': 1700.0,
                                             'lot': 550, 'instrument_key': ik},
             'premium': saved_prem}
    mod.normalize_premium_accounting(saved)
    exp2 = calculate_option_costs(40.0, 44.0, 550, exchange='NSE')['total_costs']
    assert saved['premium']['costs_rs'] == round(exp2, 2)
    assert saved['premium']['real_net_rs'] == round((44.0 - 40.0) * 550 - exp2, 1)
    assert saved['premium']['cost_basis'] == 'option_costs_2027_v3'

    ltp_prem = mod.empty_premium()
    ltp_prem.update(entry_ltp=40.0, exit_ltp=44.0)
    ltp_only = {'symbol': 'HDFCBANK', 'option': {'type': 'CE', 'strike': 1700.0,
                                                 'lot': 550, 'instrument_key': ik},
                'premium': ltp_prem}
    mod.normalize_premium_accounting(ltp_only)
    assert ltp_only['premium']['costs_rs'] == round(exp2, 2)
    assert ltp_only['premium']['real_net_rs'] == ltp_only['premium']['ltp_net_rs']
    assert 'realized_pnl_rs' not in saved and 'live_pnl_rs' not in saved


def test_dense_viewport_all_rows_side_by_side_panes_and_totals_scope(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {}, {})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert '.pane-chart{display:flex;flex:0 0 36%;width:36%;height:100%;background:#0b0e14}' in html
    assert '.pane-ledger{flex:1 1 auto;width:auto;min-width:0;background:#0b0e14;border-left:1px solid #2c313b}' in html
    assert 'table.ledger{border-collapse:collapse;width:100%;table-layout:auto;font-size:12px}' in html
    assert '.table-wrap{flex:1 1 auto;min-height:0;min-width:0;overflow:auto;scrollbar-width:thin;' in html
    assert 'id="ledger-scroll"' in html and 'id="ledger-scroll-hint"' in html
    assert 'id="ledger-scroll-status"' in html
    assert 'SCROLL ↔ 17 COLS · ↕ ROWS' in html
    assert 'function renderLedger()' in html and 'function filteredSortedRows()' in html
    assert 'function applyFilters() { renderLedger(); }' in html
    assert 'onchange="applyFilters()"' in html
    assert 'total-count' in html and 'filtered rows' in html
    assert 'function updateTotals(filtered)' in html
    assert 'var all = modelRows(), filtered = filteredSortedRows();' in html
    assert html.count('filtered.forEach(function(r)') == 2
    assert 'sortLedger(col) {\n  if (sortCol === col)' in html
    for forbidden in ('id="pager"', 'id="page-prev"', 'id="page-next"', 'id="page-status"',
                      'function pageSize', 'currentPage', 'changePage', 'resetFiltersAndPage',
                      'pageRows', 'filtered.slice(', 'renderPage'):
        assert forbidden not in html


def test_side_by_side_panes_are_permanent_without_toggle_or_hide_state(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert '.pane-chart{display:flex;flex:0 0 36%;width:36%;height:100%;background:#0b0e14}' in html
    assert '.pane-ledger{flex:1 1 auto;width:auto;min-width:0;background:#0b0e14;border-left:1px solid #2c313b}' in html
    assert html.index('id="chart-pane"') < html.index('id="ledger-pane"')
    assert 'aria-label="Market and option charts"' in html
    assert 'id="lc-chart"' in html and 'id="lc-option"' in html
    assert '.pane-chart.open' not in html and '.pane-ledger.hidden' not in html
    for forbidden in ('toggleCharts', 'chartsOpen', 'charts-toggle', 'Close charts', 'HIDE CHARTS',
                      'savedPage', 'savedKey', 'savedBo', 'savedSym', 'savedFocusRange',
                      'savedLastOptSelection', 'savedActiveElement', 'savedPremLine', 'savedSelLabel'):
        assert forbidden not in html
    assert '>CHARTS</button>' not in html
    assert "document.getElementById('chart-pane').classList.toggle" not in html
    assert "document.getElementById('ledger-pane').classList.toggle" not in html
    assert '.table-wrap{flex:1 1 auto;min-height:0;min-width:0;overflow:auto;' in html
    assert 'id="ledger-scroll"' in html and 'id="ledger-scroll-hint"' in html
    assert 'SCROLL ↔ 17 COLS · ↕ ROWS' in html
    assert 'applyFilters();\nloadSym(defaultSym);' in html


def test_side_by_side_chart_ticks_use_compact_ist_labels(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
LightweightCharts.TickMarkType = {Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4};
var dayA = Date.UTC(2026, 11, 28, 3, 45) / 1000;
var dayB = Date.UTC(2026, 11, 29, 3, 45) / 1000;
var newYear = Date.UTC(2027, 0, 1, 3, 45) / 1000;
var intradayA = Date.UTC(2027, 0, 1, 9, 40) / 1000;
var intradayB = Date.UTC(2027, 0, 1, 9, 45) / 1000;
console.log('__MONITOR_RESULT__' + JSON.stringify({
  dayA: chartTickLabel(dayA, 2), dayB: chartTickLabel(dayB, 2),
  month: chartTickLabel(newYear, 1), year: chartTickLabel(newYear, 0),
  time: chartTickLabel(newYear, 3), seconds: chartTickLabel(newYear, 4),
  intradayA: chartTickLabel(intradayA, 2), intradayB: chartTickLabel(intradayB, 2),
  intradayTimeA: chartTickLabel(intradayA, 3), intradayTimeB: chartTickLabel(intradayB, 3)
}));
""")
    assert result == {'dayA': '28 Dec 09:15', 'dayB': '29 Dec 09:15', 'month': 'Jan 2027',
                      'year': '01 Jan 2027', 'time': '09:15 IST', 'seconds': '09:15:00 IST',
                      'intradayA': '01 Jan 15:10', 'intradayB': '01 Jan 15:15',
                      'intradayTimeA': '15:10 IST', 'intradayTimeB': '15:15 IST'}
    formatters = re.findall(r'tickMarkFormatter:[^\n]+', html)
    assert len(formatters) == 2
    assert all('(t, kind) => edgeSafeChartTick' in f and 'chartTickLabel(t, kind)' in f
               for f in formatters)
    assert html.count('timeVisible: true') == 2
    assert 'timeVisible: false' not in html


def test_side_by_side_chart_ticks_are_compact_and_edge_safe(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'function chartTickLabel(' in html
    assert 'function edgeSafeChartTick(' in html
    assert 'measureText(label)' in html
    assert "tickMarkFormatter: (t, kind) => edgeSafeChartTick(chart, 'lc-chart', t, chartTickLabel(t, kind))" in html
    assert "tickMarkFormatter: (t, kind) => edgeSafeChartTick(optChart, 'lc-option', t, chartTickLabel(t, kind))" in html
    assert 'x < 40' not in html and 'width - 40' not in html
    assert html.count('fitContent()') == 3


def test_price_axis_labels_avoid_last_value_collisions_and_edge_clipping(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
function mockPriceSeries(last, coordinates) {
  var globalBar = last.close != null ? {close: 99999} : {value: 99999};
  return {
    data: function() { return [last, globalBar]; },
    lastValueData: function(globalLast) {
      return {noData: false, price: globalLast ? 99999 : (last.close != null ? last.close : last.value)};
    },
    priceToCoordinate: function(price) {
      return Object.prototype.hasOwnProperty.call(coordinates, price) ? coordinates[price] : null;
    },
    priceFormatter: function() { return {format: function(price) { return Number(price).toFixed(2); }}; }
  };
}
var underlying = mockPriceSeries({close: 82250.64},
  {82200: 80, 82250: 125, 82250.64: 125, 82300: 180});
var bid = mockPriceSeries({close: 438.85}, {430: 100, 440: 200, 438.85: 204});
var ask = mockPriceSeries({value: 439.10}, {430: 100, 440: 200, 439.10: 204});
var edgeCoordinates = {25280: -2, 25300: 100, 25320: 368, 25275.50: 200};
var edge = mockPriceSeries({close: 25275.50}, edgeCoordinates);
document.querySelector = function() {
  return {getBoundingClientRect: function() { return {width: 80, height: 366}; }};
};
var underlyingLabels = edgeSafePriceTicks([underlying], 'lc-chart', [82200, 82250, 82300]);
var optionLabels = edgeSafePriceTicks([bid, ask], 'lc-option', [430, 440]);
var edgeLabels = edgeSafePriceTicks([edge], 'lc-chart', [25280, 25300, 25320]);
function labelRect(center) { return {top: center - 8.5, bottom: center + 8.5}; }
function overlaps(a, b) { return a.top < b.bottom - 0.75 && b.top < a.bottom - 0.75; }
function collisionAfter(labels, index, tickY, lastY) {
  return !!labels[index] && overlaps(labelRect(tickY), labelRect(lastY));
}
var visibleEdgeCoordinates = [25280, 25300, 25320].filter(function(price, index) {
  return !!edgeLabels[index];
}).map(function(price) { return edgeCoordinates[price]; });
console.log('__MONITOR_RESULT__' + JSON.stringify({
  underlyingLabels: underlyingLabels, optionLabels: optionLabels, edgeLabels: edgeLabels,
  underlyingCollisionBefore: overlaps(labelRect(125), labelRect(125)),
  underlyingCollisionAfter: collisionAfter(underlyingLabels, 1, 125, 125),
  optionCollisionBefore: overlaps(labelRect(200), labelRect(204)),
  optionCollisionAfter: collisionAfter(optionLabels, 1, 200, 204),
  underlyingLastValueLabel: underlying.priceFormatter().format(82250.64),
  optionLastValueLabel: ask.priceFormatter().format(439.10),
  visibleEdgeCoordinates: visibleEdgeCoordinates
}));
""")
    assert result['underlyingLabels'] == ['82200.00', '', '82300.00']
    assert result['optionLabels'] == ['430.00', '']
    assert result['edgeLabels'] == ['', '25300.00', '']
    assert result['underlyingCollisionBefore'] and result['optionCollisionBefore']
    assert not result['underlyingCollisionAfter'] and not result['optionCollisionAfter']
    assert result['underlyingLastValueLabel'] == '82250.64'
    assert result['optionLastValueLabel'] == '439.10'
    assert result['visibleEdgeCoordinates'] == [100]
    assert html.count('entireTextOnly: true') == 2
    assert html.count('tickmarksPriceFormatter:') == 2
    assert "edgeSafePriceTicks([series], 'lc-chart'" in html
    assert "edgeSafePriceTicks([bidSeries, askSeries], 'lc-option'" in html


def test_keyboard_hit_areas_and_permanent_chart_pane_regressions(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {})
    _run_once()
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    headers = re.findall(r'<th\s[^>]*>', html)
    assert len(headers) == 17
    assert all('tabindex="0"' in h and 'aria-sort="none"' in h and 'onkeydown="keySort(' in h
               for h in headers)
    state = _row_state(html, workdir)
    for attr in ('onkeydown="keySelect(event,this)"', 'tabindex="0"',
                 'role="button"', 'aria-pressed="false"'):
        assert attr in state['rowStart']
    assert "event.key === 'Enter' || event.key === ' '" in html
    keyboard = _run_inline(html, workdir, r"""
var calls = [], prevented = 0;
selectByKey = function(key) { calls.push(key); };
var el = {dataset: {key: 'keyboard-row'}};
function event(key) { return {key: key, preventDefault: function() { ++prevented; }}; }
keySelect(event('Enter'), el); keySelect(event(' '), el); keySelect(event('Escape'), el);
console.log('__MONITOR_RESULT__' + JSON.stringify({calls: calls, prevented: prevented}));
""")
    assert keyboard == {'calls': ['keyboard-row', 'keyboard-row'], 'prevented': 2}
    assert 'th[tabindex="0"]:focus-visible,tr[tabindex="0"]:focus-visible' in html
    assert 'button{min-height:24px;' in html
    assert 'a.chart-link{height:24px;min-height:24px;' in html
    assert 'td.option-cell{padding-top:0;padding-bottom:0}' in html
    assert '#tv-attr-logo{min-width:35px;min-height:24px!important;height:24px!important;' in html
    assert '.pane-chart td div[style*="overflow: hidden"] canvas{display:block}' in html
    assert '.pane-chart{display:flex;flex:0 0 36%;width:36%;height:100%;background:#0b0e14}' in html
    assert '.pane-chart.open' not in html and '.pane-ledger.hidden' not in html


def _js_money(value: float, *, signed: bool = False) -> str:
    rounded = math.floor(value + 0.5)
    sign = '-' if rounded < 0 else ('+' if signed and rounded > 0 else '')
    digits = str(abs(rounded))
    if len(digits) > 3:
        head, tail = digits[:-3], digits[-3:]
        groups = []
        while head:
            groups.insert(0, head[-2:])
            head = head[:-2]
        digits = ','.join(groups + [tail])
    return f'{sign}₹{digits}'


def test_all_filtered_rows_render_continuously_without_pager(workdir):
    root = MODULE_PATH.parent
    html = root.joinpath('nifty-sensex-tomorrow.html').read_text()
    signals = json.loads(root.joinpath('signals.json').read_text())['signals']
    alerts = json.loads(root.joinpath('live_data/telegram_alerts.json').read_text())['alerts']
    assert signals and alerts
    result = _run_inline(html, workdir, r"""
function __allRowKeys(id) {
  var html = document.getElementById(id).innerHTML;
  return Array.from(html.matchAll(/data-key="([^"]+)"/g)).map(m => m[1]);
}
sortCol = null; applyFilters();
var monitorExpected = filteredSortedRows().map(r => r.key);
var monitorRendered = __allRowKeys('monitor-rows');
setLedgerSource('telegram'); sortCol = null; applyFilters();
var telegramExpected = filteredSortedRows().map(r => r.key);
var telegramRendered = __allRowKeys('telegram-rows');
var allTelegram = modelRows();
var symbols = Array.from(new Set(allTelegram.map(r => r.symbol)));
var filterSym = symbols.find(s => allTelegram.filter(r => r.symbol === s).length < allTelegram.length) || symbols[0];
document.getElementById('sym-filter').value = filterSym; applyFilters();
var telegramFilteredExpected = filteredSortedRows().map(r => r.key);
var telegramFilteredRendered = __allRowKeys('telegram-rows');
console.log('__MONITOR_RESULT__' + JSON.stringify({monitorExpected: monitorExpected,
  monitorRendered: monitorRendered, telegramExpected: telegramExpected,
  telegramRendered: telegramRendered, filterSym: filterSym,
  telegramFilteredExpected: telegramFilteredExpected,
  telegramFilteredRendered: telegramFilteredRendered,
  pageSizeType: typeof pageSize, currentPageType: typeof currentPage,
  changePageType: typeof changePage}));
""")
    assert len(result['monitorExpected']) == len(signals)
    assert result['monitorRendered'] == result['monitorExpected']
    assert len(result['telegramExpected']) == len(alerts)
    assert result['telegramRendered'] == result['telegramExpected']
    assert 0 < len(result['telegramFilteredExpected']) <= len(alerts)
    assert result['telegramFilteredRendered'] == result['telegramFilteredExpected']
    assert result['pageSizeType'] == 'undefined'
    assert result['currentPageType'] == 'undefined'
    assert result['changePageType'] == 'undefined'
    for forbidden in ('id="pager"', 'id="page-prev"', 'id="page-next"', 'id="page-status"',
                      'function pageSize', 'currentPage', 'changePage', 'pageRows',
                      'filtered.slice(', 'resetFiltersAndPage'):
        assert forbidden not in html
    assert 'function renderLedger()' in html


def test_shipped_html_raw_model_global_sort_all_rows_and_exact_totals(workdir):
    root = MODULE_PATH.parent
    html = root.joinpath('nifty-sensex-tomorrow.html').read_text()
    signals = json.loads(root.joinpath('signals.json').read_text())['signals']
    result = _run_inline(html, workdir, r"""
function __monitorRowKeys() {
  var html = document.getElementById('monitor-rows').innerHTML;
  return Array.from(html.matchAll(/data-key="([^"]+)"/g)).map(m => m[1]);
}
sortCol = 'net'; sortAsc = true; applyFilters();
var ordered = filteredSortedRows().map(r => ({key: r.key, net: rawVal(r, 'net'), symbol: r.symbol}));
var firstRow = buildRowHtml(filteredSortedRows()[0], false);
var placeholderRows = modelRows().filter(r => {
  var html = buildRowHtml(r, false); return html.includes('—') || html.includes('>n/a<'); }).length;
var rendered = __monitorRowKeys();
var totals = {};
['total-count', 'tot-margin', 'tot-costs', 'tot-net', 'tot-roi'].forEach(id =>
  totals[id] = document.getElementById(id).textContent);
var header = document.getElementById('header-agg').textContent;
var sums = {};
['margin_used_rs', 'costs_rs', 'real_net_rs'].forEach(k => sums[k] = filteredSortedRows().reduce(
  (a, r) => a + ((r.premium || {})[k] == null ? 0 : Number((r.premium || {})[k])), 0));
document.getElementById('sym-filter').value = 'NIFTY'; sortCol = 'net'; sortAsc = true;
applyFilters();
var nifty = filteredSortedRows().map(r => ({key: r.key, net: rawVal(r, 'net'), symbol: r.symbol}));
var niftyRendered = __monitorRowKeys();
var niftyTotals = {margin: document.getElementById('tot-margin').textContent,
  costs: document.getElementById('tot-costs').textContent, net: document.getElementById('tot-net').textContent};
sortCol = null; applyFilters();
var groups = Array.from(document.getElementById('monitor-rows').innerHTML.matchAll(
  /<tr class="group"><td colspan="17">([^<]+)/g)).map(m => m[1]);
console.log('__MONITOR_RESULT__' + JSON.stringify({ordered: ordered, rendered: rendered, totals: totals,
  header: header, sums: sums, nifty: nifty, niftyRendered: niftyRendered, niftyTotals: niftyTotals, groups: groups,
  firstRow: firstRow, placeholderRows: placeholderRows,
  filterCount: document.getElementById('filter-count').textContent}));
""")
    assert len(result['ordered']) == len(signals)
    assert result['firstRow'].count('<td') == 17
    assert result['placeholderRows'] == 0
    nets = [row['net'] for row in result['ordered']]
    assert nets == sorted(nets)
    assert result['nifty'] and all(row['symbol'] == 'NIFTY' for row in result['nifty'])
    assert [row['net'] for row in result['nifty']] == sorted(row['net'] for row in result['nifty'])
    assert result['rendered'] == [row['key'] for row in result['ordered']]
    assert result['niftyRendered'] == [row['key'] for row in result['nifty']]
    premiums = [s.get('premium') or {} for s in signals]
    for key, total_id in [('margin_used_rs', 'tot-margin'), ('costs_rs', 'tot-costs'),
                          ('real_net_rs', 'tot-net')]:
        expected = sum(p[key] for p in premiums if p.get(key) is not None)
        assert result['sums'][key] == pytest.approx(expected)
        assert result['totals'][total_id] == _js_money(expected, signed=key == 'real_net_rs')
    priced = sum(p.get('real_net_rs') is not None for p in premiums)
    assert result['totals']['total-count'] == f'{len(signals)} rows · {priced} priced'
    assert f'{priced} priced / {len(signals)} rows' in result['header']
    nifty_signals = [s for s in signals if s['symbol'] == 'NIFTY']
    nifty_premiums = [s.get('premium') or {} for s in nifty_signals]
    for key, total_id in [('margin_used_rs', 'margin'), ('costs_rs', 'costs'), ('real_net_rs', 'net')]:
        expected = sum(p[key] for p in nifty_premiums if p.get(key) is not None)
        assert result['niftyTotals'][total_id] == _js_money(expected, signed=key == 'real_net_rs')
    live = sum(s.get('status', 'LIVE') == 'LIVE' for s in nifty_signals)
    closed = len(nifty_signals) - live
    assert any(g.startswith(f'LIVE · {live} ') for g in result['groups'])
    assert any(g.startswith(f'CLOSED · {closed} ') for g in result['groups'])
    assert result['filterCount'] == f'{len(nifty_signals)} of {len(signals)} trades'


def test_shipped_telegram_denominator_numeric_coverage_and_watch_only(workdir):
    root = MODULE_PATH.parent
    html = root.joinpath('nifty-sensex-tomorrow.html').read_text()
    alerts = json.loads(root.joinpath('live_data/telegram_alerts.json').read_text())['alerts']
    result = _run_inline(html, workdir, r"""
function __telegramRowKeys() {
  var html = document.getElementById('telegram-rows').innerHTML;
  return Array.from(html.matchAll(/data-key="([^"]+)"/g)).map(m => m[1]);
}
setLedgerSource('telegram'); sortCol = null; applyFilters();
var all = modelRows(), ordered = filteredSortedRows();
var matchedPlaceholderRows = all.filter(r => r.matched).filter(r => {
  var html = buildRowHtml(r, true); return html.includes('—') || html.includes('>n/a<'); }).length;
var rendered = __telegramRowKeys();
var expected = ordered.map(r => r.key);
var denominator = {total: document.getElementById('total-count').textContent,
  header: document.getElementById('header-agg').textContent,
  pane: document.getElementById('pane-count').textContent,
  margin: document.getElementById('tot-margin').textContent,
  costs: document.getElementById('tot-costs').textContent,
  net: document.getElementById('tot-net').textContent};
var watchOnly = all.filter(r => !r.matched);
updateTotals(watchOnly);
var empty = {};
['total-count', 'tot-pts', 'tot-r', 'tot-margin', 'tot-costs', 'tot-gross', 'tot-net', 'tot-roi', 'tot-ltp']
  .forEach(id => empty[id] = document.getElementById(id).textContent);
console.log('__MONITOR_RESULT__' + JSON.stringify({count: all.length, rendered: rendered, expected: expected,
  denominator: denominator, empty: empty, emptyHeader: document.getElementById('header-agg').textContent,
  matchedRow: buildRowHtml(all.find(r => r.matched), true), matchedPlaceholderRows: matchedPlaceholderRows,
  watchRow: buildRowHtml(watchOnly[0], true), watchCount: watchOnly.length}));
""")
    assert result['count'] == len(alerts)
    assert result['rendered'] == result['expected']
    assert len(result['rendered']) == len(set(result['rendered'])) == len(alerts)
    priced = sum((a.get('premium') or {}).get('real_net_rs') is not None for a in alerts)
    assert result['denominator']['total'] == f'{len(alerts)} rows · {priced} priced'
    assert f'{priced} priced / {len(alerts)} rows' in result['denominator']['header']
    assert f'{priced} priced / {len(alerts)} rows' in result['denominator']['pane']
    matched_premiums = [(a.get('premium') or {}) for a in alerts if a.get('matched')]
    for key, total_id in [('margin_used_rs', 'margin'), ('costs_rs', 'costs'), ('real_net_rs', 'net')]:
        expected = sum(p[key] for p in matched_premiums if p.get(key) is not None)
        assert result['denominator'][total_id] == _js_money(expected, signed=key == 'real_net_rs')
    assert result['watchCount'] == sum(not a.get('matched') for a in alerts)
    assert result['empty']['total-count'] == f"{result['watchCount']} rows · 0 priced"
    for key in ('tot-pts', 'tot-r', 'tot-margin', 'tot-costs', 'tot-gross', 'tot-net', 'tot-roi', 'tot-ltp'):
        assert result['empty'][key] == 'n/a', (key, result['empty'][key])
    assert f"0 priced / {result['watchCount']} rows" in result['emptyHeader']
    assert result['matchedRow'].count('<td') == 17
    assert result['matchedPlaceholderRows'] == 0
    assert result['watchRow'].count('<td') == 6
    assert 'WATCH ONLY · no option position' in result['watchRow']
    assert 'premium not applicable' in result['watchRow']
    assert 'colspan="12"' in result['watchRow']
    assert 'data-real-net="₹' not in result['watchRow']


def test_shipped_row_selection_preserves_ledger_and_permanent_panes(workdir):
    html = MODULE_PATH.parent.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
sortCol = null; applyFilters();
var selected = modelRows()[1];
var before = {status: document.getElementById('filter-count').textContent,
  rows: document.getElementById('monitor-rows').innerHTML,
  total: document.getElementById('total-count').textContent};
var row = __el('selected-row');
var option = selected.option || {};
row.dataset = {key: selected.key, label: selected.key,
  option: option.type ? option.type + ' ' + Number(option.strike).toFixed(0) + ' · lot ' + option.lot : ''};
__cards = [row];
row.focus();
selectByKey(selected.key, row);
console.log('__MONITOR_RESULT__' + JSON.stringify({selectedKey: selected.key, before: before,
  key: selKey,
  status: document.getElementById('filter-count').textContent,
  rows: document.getElementById('monitor-rows').innerHTML,
  total: document.getElementById('total-count').textContent,
  active: row.classList.contains('active'), pressed: row.attrs['aria-pressed'],
  domFocus: document.activeElement === row,
  premium: document.getElementById('prem-line').textContent,
  label: document.getElementById('sel-label').textContent,
  chartDisplay: document.getElementById('chart-pane').style.display || '',
  ledgerDisplay: document.getElementById('ledger-pane').style.display || '',
  chartHidden: document.getElementById('chart-pane').classList.contains('hidden'),
  ledgerHidden: document.getElementById('ledger-pane').classList.contains('hidden'),
  chartOpen: document.getElementById('chart-pane').classList.contains('open'),
  toggleType: typeof toggleCharts, chartsOpenType: typeof chartsOpen}));
""")
    assert result['key'] == result['selectedKey']
    assert result['status'] == result['before']['status']
    assert result['rows'] == result['before']['rows']
    assert result['total'] == result['before']['total']
    assert result['active'] is True and result['pressed'] == 'true'
    assert result['domFocus'] is True
    assert result['premium'] and result['label'].startswith('SELECTED · ')
    assert result['chartDisplay'] != 'none' and result['ledgerDisplay'] != 'none'
    assert not result['chartHidden'] and not result['ledgerHidden'] and not result['chartOpen']
    assert result['toggleType'] == 'undefined'
    assert result['chartsOpenType'] == 'undefined'


def test_shipped_unavailable_archive_and_unmatched_filter_empty_states(workdir):
    html = MODULE_PATH.parent.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
dateEmpty = '2026-12-31'; archiveData = null; applyFilters();
var archive = {count: modelRows().length, filterCount: document.getElementById('filter-count').textContent,
  body: document.getElementById('monitor-rows').innerHTML,
  total: document.getElementById('total-count').textContent,
  net: document.getElementById('tot-net').textContent,
  header: document.getElementById('header-agg').textContent};
dateEmpty = null; document.getElementById('sym-filter').value = 'NOT-A-SYMBOL';
applyFilters();
var filtered = {filterCount: document.getElementById('filter-count').textContent, all: modelRows().length,
  body: document.getElementById('monitor-rows').innerHTML,
  total: document.getElementById('total-count').textContent,
  net: document.getElementById('tot-net').textContent};
console.log('__MONITOR_RESULT__' + JSON.stringify({archive: archive, filtered: filtered}));
""")
    assert result['archive']['count'] == 0
    assert result['archive']['filterCount'] == '0 of 0 trades'
    assert 'No archived trades for 2026-12-31' in result['archive']['body']
    assert result['archive']['total'] == '0 rows · 0 priced'
    assert result['archive']['net'] == 'n/a'
    assert '0 priced / 0 rows' in result['archive']['header']
    assert result['filtered']['filterCount'] == f"0 of {result['filtered']['all']} trades"
    assert 'No rows match the current filters' in result['filtered']['body']
    assert result['filtered']['total'] == '0 rows · 0 priced'
    assert result['filtered']['net'] == 'n/a'


def test_shipped_keyboard_enter_and_space_sort_and_select(workdir):
    html = MODULE_PATH.parent.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var prevented = 0;
function keyEvent(key) { return {key: key, preventDefault: function() { prevented++; }}; }
sortCol = null; sortAsc = false;
keySort(keyEvent('Enter'), 'net');
var enterSort = sortCol === 'net' && sortAsc === true;
keySort(keyEvent(' '), 'net');
var spaceSort = sortCol === 'net' && sortAsc === false;
var selected = modelRows()[0], row = __el('keyboard-row');
row.dataset = {key: selected.key, option: 'CE 25000 · lot 65', label: selected.key};
__cards = [row];
keySelect(keyEvent('Enter'), row);
var enterSelect = selKey === selected.key && row.attrs['aria-pressed'] === 'true';
selKey = null; row.classList.remove('active'); row.setAttribute('aria-pressed', 'false');
keySelect(keyEvent(' '), row);
var spaceSelect = selKey === selected.key && row.attrs['aria-pressed'] === 'true';
console.log('__MONITOR_RESULT__' + JSON.stringify({enterSort: enterSort, spaceSort: spaceSort,
  enterSelect: enterSelect, spaceSelect: spaceSelect, prevented: prevented}));
""")
    assert result == {'enterSort': True, 'spaceSort': True, 'enterSelect': True,
                      'spaceSelect': True, 'prevented': 4}


def _render_local_report(workdir, monkeypatch):
    root = MODULE_PATH.parent
    monkeypatch.setattr(mod, 'DATA_DIR', root / 'live_data')
    signals = json.loads(root.joinpath('signals.json').read_text())['signals']
    mod.render_html(signals, {'feed': 'offline'}, {})
    return workdir.joinpath('nifty-sensex-tomorrow.html')


def _freeze_report_now(monkeypatch):
    class FixedDateTime(mod.datetime):
        @classmethod
        def now(cls, tz=None):
            current = cls(2027, 1, 2, 0, 42, tzinfo=mod.IST)
            return current if tz is None else current.astimezone(tz)

    monkeypatch.setattr(mod, 'datetime', FixedDateTime)


def test_ist_row_times_include_full_half_hour_offset(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var sample = normRaw({key: 'NIFTY|1m|W|2027-01-01T10:23:00+05:30', symbol: 'NIFTY', tf: '1m',
  kind: 'W', grade: 'GOLD', t_breakout: '2027-01-01T10:23:00+05:30', status: 'CLOSED',
  option: {type: 'CE', strike: 25000, lot: 65}, premium: {}}, false);
var row = buildRowHtml(sample, false);
console.log('__MONITOR_RESULT__' + JSON.stringify({morning: fmtIsoShort('2027-01-01T10:23:00+05:30'),
  afternoon: fmtIsoShort('2027-01-01T15:28:00+05:30'), human: fmtIsoShort('01 Jan 2027, 3:29 PM IST'),
  midnight: fmtIsoShort('2027-01-01T00:15:00+05:30'), row: row}));
""")
    assert result['morning'] == '10:23 AM IST'
    assert result['afternoon'] == '3:28 PM IST'
    assert result['human'] == '3:29 PM IST'
    assert result['midnight'] == '12:15 AM IST'
    assert '>10:23 AM IST</td>' in result['row']
    assert 'data-label="NIFTY 1m · W · 10:23 AM IST"' in result['row']


def test_report_defaults_to_signal_session_date(workdir, monkeypatch):
    _freeze_report_now(monkeypatch)
    html = _render_local_report(workdir, monkeypatch).read_text()
    assert "dataIso = '2027-01-01'" in html
    assert re.search(r'<input type="date" id="date-picker"[^>]*value="2027-01-01"', html)


def test_current_date_without_current_rows_is_empty_without_reload(workdir, monkeypatch):
    _freeze_report_now(monkeypatch)
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
var reloads = 0;
globalThis.location = {reload: function() { reloads++; }};
series.setData([{time: 1, open: 1, high: 1, low: 1, close: 1}]);
document.getElementById('date-picker').value = '2027-01-02';
loadDate();
console.log('__MONITOR_RESULT__' + JSON.stringify({reloads: reloads, rows: modelRows().length,
  candles: series.data.length, dateEmpty: dateEmpty,
  status: document.getElementById('chart-status').textContent}));
""")
    assert result['reloads'] == 0
    assert result['rows'] == 0
    assert result['candles'] == 0
    assert result['dateEmpty'] == '2027-01-02'
    assert 'no market candles for 2027-01-02' in result['status'].lower()


def test_empty_ledger_resets_scroll_and_hint_matches_overflow(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
var wrap = __el('ledger-scroll');
Object.assign(wrap, {scrollLeft: 400, scrollTop: 500, clientWidth: 1000, scrollWidth: 1420,
  clientHeight: 800, scrollHeight: 800});
document.getElementById('ledger-scroll-hint').textContent = 'SCROLL ↔ 17 COLS · ↕ ROWS';
document.getElementById('sym-filter').value = 'NOT-A-SYMBOL';
applyFilters();
console.log('__MONITOR_RESULT__' + JSON.stringify({left: wrap.scrollLeft, top: wrap.scrollTop,
  hint: document.getElementById('ledger-scroll-hint').textContent,
  body: document.getElementById('monitor-rows').innerHTML}));
""")
    assert result['left'] == 0 and result['top'] == 0
    assert 'No rows match the current filters' in result['body']
    assert '↔' in result['hint'] and '↕' not in result['hint']
    assert 'ALL ROWS VISIBLE' in result['hint']


def test_option_heading_is_compact_and_loading_is_visible(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
loadOptionChart('SENSEX', {type: 'PE', strike: 82300, lot: 20}, null, null);
console.log('__MONITOR_RESULT__' + JSON.stringify({title: document.getElementById('opt-title').textContent,
  provenance: document.getElementById('opt-provenance').textContent,
  empty: document.getElementById('opt-empty').textContent}));
""")
    assert result['title'] == 'PE 82300 · OPTION OHLC · 5m · IST'
    assert result['provenance'] == 'UPSTOX V3 · NOT BID/ASK'
    assert 'loading' in result['empty'].lower()


def test_source_switch_resets_stale_selection_and_footer(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
var selected = modelRows()[1], row = __el('selected-row');
row.dataset = {key: selected.key, label: selected.symbol + ' ' + selected.tf + ' · ' + selected.kind + ' · OLD',
  option: 'PE 82300 · lot 20', entryLtp: '₹400.85', exitLtp: '₹393.65', realNet: '-₹168'};
__cards = [row];
selectByKey(selected.key, row);
setLedgerSource('telegram');
console.log('__MONITOR_RESULT__' + JSON.stringify({label: document.getElementById('sel-label').textContent,
  footer: document.getElementById('prem-line').textContent, key: selKey,
  active: row.classList.contains('active'), rows: modelRows().length}));
""")
    assert result['label'] == 'ALL TRADES · latest signal markers'
    assert result['footer'].startswith('Source: telegram-wm-alerts')
    assert 'ENTRY LTP' not in result['footer']
    assert result['key'] is None and result['active'] is False
    assert result['rows'] == 57


def test_watch_selection_preserves_key_and_explains_no_option(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
archiveData = {signals: [], telegram: {alerts: rawTelegram}, optionQuotes: {series: {}}, date: '2027-01-01',
  candles: {NIFTY: {candles: [], signals: []}, SENSEX: {candles: [], signals: []}}};
ledgerSrc = 'telegram'; dateEmpty = null;
var watch = modelRows().find(r => r.matched === false), t = istTsToEpoch(watch.t_breakout);
function candles() { return [{time: t - 60, open: 1, high: 2, low: 0, close: 1},
  {time: t, open: 1, high: 2, low: 0, close: 1}]; }
archiveData.candles.NIFTY.candles = candles(); archiveData.candles.SENSEX.candles = candles();
var row = __el('watch-row');
row.dataset = {key: watch.key, breakout: watch.t_breakout,
  label: watch.symbol + ' ' + watch.tf + ' · ' + watch.kind + ' · ' + fmtIsoShort(watch.t_breakout), option: ''};
__cards = [row];
selectByKey(watch.key, row);
console.log('__MONITOR_RESULT__' + JSON.stringify({expected: watch.key, key: selKey,
  empty: document.getElementById('opt-empty').textContent,
  title: document.getElementById('opt-title').textContent,
  footer: document.getElementById('prem-line').textContent,
  statusHidden: document.getElementById('chart-status').hidden}));
""")
    assert result['key'] == result['expected']
    assert 'WATCH ONLY' in result['empty'] and 'premium not applicable' in result['empty']
    assert 'WATCH ONLY' in result['title']
    assert 'WATCH ONLY' in result['footer']
    assert result.get('statusHidden') is True


def test_market_loading_and_error_status_are_visible(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var output = {};
globalThis.fetch = function() { return new Promise(function() {}); };
loadSym('NIFTY');
output.loading = {text: document.getElementById('chart-status').textContent,
  hidden: document.getElementById('chart-status').hidden};
globalThis.fetch = function() { return Promise.reject(new Error('feed')); };
loadSym('NIFTY');
setImmediate(function() {
  output.error = {text: document.getElementById('chart-status').textContent,
    hidden: document.getElementById('chart-status').hidden};
  console.log('__MONITOR_RESULT__' + JSON.stringify(output));
});
""")
    assert 'loading' in result['loading']['text'].lower()
    assert result['loading'].get('hidden') is False
    assert 'market candle feed unavailable' in result['error']['text'].lower()
    assert result['error'].get('hidden') is False
    assert 'id="chart-status" role="status" aria-live="polite"' in html


def test_focus_range_applies_options_before_visible_range(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var calls = [];
var fakeApi = {
  timeScale: function() { return {setVisibleLogicalRange: function(range) { calls.push(['range', range]); }}; },
  applyOptions: function(options) { calls.push(['options', options]); }
};
applyFocusRange(fakeApi, {from: 3, to: 8}, 16, 8);
var points = [{time: 100}, {time: 200}, {time: 300}, {time: 400}, {time: 500}];
console.log('__MONITOR_RESULT__' + JSON.stringify({calls: calls,
  watchRange: focusLogicalRange(points, 300, 300)}));
""")
    assert result['calls'] == [
        ['options', {'timeScale': {'barSpacing': 16, 'rightOffset': 8}}],
        ['range', {'from': 3, 'to': 8}],
    ]
    assert result['watchRange'] == {'from': 0, 'to': 4}


def test_empty_date_controls_do_not_reload_live_charts(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
var fetches = 0;
globalThis.fetch = function() { fetches++; return new Promise(function() {}); };
selKey = 'STALE'; selBo = 'STALE'; focusRange = {entry: 1, exit: 2}; lastOptSelection = {sym: 'NIFTY'};
var seqBefore = symRequestSeq;
showDateEmpty('2027-01-02');
var seqAfter = symRequestSeq;
function snapshot() { return {label: document.getElementById('sel-label').textContent,
  footer: document.getElementById('prem-line').textContent,
  status: document.getElementById('chart-status').textContent,
  statusHidden: document.getElementById('chart-status').hidden,
  option: document.getElementById('opt-empty').textContent, candles: series.data.length}; }
setLedgerSource('telegram'); var source = snapshot();
clearTrade(); var clear = snapshot();
setOptTf('1m'); var optionTf = snapshot();
loadSym('SENSEX'); var symbol = snapshot();
setTf('15m'); var underlyingTf = snapshot();
console.log('__MONITOR_RESULT__' + JSON.stringify({fetches: fetches, seqBefore: seqBefore, seqAfter: seqAfter,
  key: selKey, bo: selBo, focus: focusRange, lastOptSelection: lastOptSelection, symbolValue: selSym,
  source: source, clear: clear, optionTf: optionTf, symbol: symbol, underlyingTf: underlyingTf}));
""")
    assert result['fetches'] == 0
    assert result['seqAfter'] == result['seqBefore'] + 1
    assert result['symbolValue'] == 'SENSEX'
    assert result['key'] is None and result['bo'] is None
    assert result['focus'] is None and result['lastOptSelection'] is None
    for name in ('source', 'clear', 'optionTf', 'symbol', 'underlyingTf'):
        state = result[name]
        assert state['label'] == 'NO MARKET DATA · 2027-01-02', name
        assert state['footer'] == 'No archived trades for 2027-01-02', name
        assert state['status'] == 'No market candles for 2027-01-02', name
        assert state['statusHidden'] is False, name
        assert state['option'] == 'No option candles for 2027-01-02', name
        assert state['candles'] == 0, name


def test_telegram_chart_links_are_served_or_explicitly_unavailable(workdir, monkeypatch):
    import os

    root = MODULE_PATH.parent
    data_dir = workdir / 'live_data'
    chart_dir = workdir / 'live_charts'
    shutil.copytree(root / 'live_data', data_dir, dirs_exist_ok=True)
    shutil.copytree(root / 'live_charts', chart_dir, dirs_exist_ok=True)
    monkeypatch.setattr(mod, 'DATA_DIR', data_dir)
    monkeypatch.setattr(mod, 'CHART_DIR', chart_dir)

    reference_mtime = 1_798_803_974.0
    alerts_path = data_dir / 'telegram_alerts.json'
    os.utime(alerts_path, (reference_mtime, reference_mtime))
    for chart_path in chart_dir.glob('*.png'):
        os.utime(chart_path, (reference_mtime, reference_mtime))
    stale_mtime = reference_mtime - 901
    os.utime(chart_dir / 'SENSEX_1m_M_1434.png', (stale_mtime, stale_mtime))
    assert not chart_dir.joinpath('NIFTY_1m_W_1023.png').exists()
    assert chart_dir.joinpath('NIFTY_1m_W_1028.png').is_file()
    signals = json.loads(root.joinpath('signals.json').read_text())['signals']
    mod.render_html(signals, {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
ledgerSrc = 'telegram'; dateEmpty = null; applyFilters();
var rows = modelRows();
var archived = normRaw({symbol: 'NIFTY', tf: '1m', kind: 'W', decision_ts: '2027-01-01T10:28:00+05:30',
  matched: false, chart_path: '/workspaces/test-rag/.agent-artifacts/w-m-research/ws_charts/NIFTY_1m_W_20270101_1028.png'}, true);
var missing = normRaw({symbol: 'NIFTY', tf: '1m', kind: 'W', decision_ts: '2027-01-01T10:23:00+05:30',
  matched: false, chart_path: '/workspaces/test-rag/.agent-artifacts/w-m-research/ws_charts/NIFTY_1m_W_20270101_1023.png'}, true);
var stale = normRaw({symbol: 'SENSEX', tf: '1m', kind: 'M', decision_ts: '2027-01-01T14:34:00+05:30',
  matched: true, chart_path: '/workspaces/test-rag/.agent-artifacts/w-m-research/ws_charts/SENSEX_1m_M_20270101_1434.png'}, true);
var oldSession = normRaw({symbol: 'NIFTY', tf: '1m', kind: 'W', decision_ts: '2026-12-31T10:28:00+05:30',
  matched: false, chart_path: '/workspaces/test-rag/.agent-artifacts/w-m-research/ws_charts/NIFTY_1m_W_20261231_1028.png'}, true);
console.log('__MONITOR_RESULT__' + JSON.stringify({count: rows.length,
  rows: rows.map(r => ({key: r.key, path: r.chart_path, html: chartLink(r)})),
  archivePath: archived.chart_path, archiveHtml: chartLink(archived), missingHtml: chartLink(missing),
  stalePath: stale.chart_path, staleHtml: chartLink(stale),
  oldSessionPath: oldSession.chart_path, oldSessionHtml: chartLink(oldSession)}));
""")
    alerts = json.loads(alerts_path.read_text())['alerts']

    def normalized(value):
        name = Path(str(value or '')).name
        name = re.sub(r'_\d{8}(?=[_\.])', '', name)
        return re.sub(r'_IST\.png$', '.png', name, flags=re.I)

    reference_mtime = alerts_path.stat().st_mtime
    inventory = {normalized(path.name) for path in chart_dir.glob('*.png')
                 if 0 <= reference_mtime - path.stat().st_mtime <= 900}
    data_iso = max(str(alert.get('decision_ts') or alert.get('t_breakout') or '')[:10] for alert in alerts)
    expected_linked = sum(normalized(alert.get('chart_path')) in inventory and
                          str(alert.get('decision_ts') or alert.get('t_breakout') or '')[:10] == data_iso
                          for alert in alerts)
    expected_unavailable = len(alerts) - expected_linked
    linked = [row for row in result['rows'] if row['path']]
    unavailable = [row for row in result['rows'] if not row['path']]
    assert result['count'] == len(alerts) == 57
    assert expected_linked > 0 and expected_unavailable > 0
    assert len(linked) == expected_linked
    assert len(unavailable) == expected_unavailable
    for row in linked:
        assert row['path'].startswith('live_charts/')
        assert workdir.joinpath(row['path']).is_file()
        assert 'target="_blank" rel="noopener"' in row['html']
        assert 'href="/' not in row['html']
    for row in unavailable:
        assert 'CHART N/A' in row['html']
        assert 'Chart image not included in this report' in row['html']
        assert '<a ' not in row['html']
    assert result['archivePath'] == 'live_charts/NIFTY_1m_W_1028.png'
    assert 'href="live_charts/NIFTY_1m_W_1028.png"' in result['archiveHtml']
    assert 'CHART N/A' in result['missingHtml']
    assert result['stalePath'] == '' and 'CHART N/A' in result['staleHtml']
    assert result['oldSessionPath'] == '' and 'CHART N/A' in result['oldSessionHtml']
    assert '/workspaces/test-rag' not in html


def test_selected_markers_stop_at_actual_trade_exit(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var bo = '2027-01-01T09:51:00+05:30', key = 'NIFTY|1m|W|' + bo;
var times = ['2027-01-01T09:50:00+05:30', '2027-01-01T09:51:00+05:30',
  '2027-01-01T09:52:00+05:30', '2027-01-01T09:53:00+05:30',
  '2027-01-01T09:54:00+05:30', '2027-01-01T09:55:00+05:30'].map(istTsToEpoch);
var match = {symbol: 'NIFTY', tf: '1m', kind: 'W', t_breakout: bo,
  entry_t: '2027-01-01T09:52:00+05:30', exit_t: '2027-01-01T09:53:00+05:30',
  markers: [{time: times[2], text: 'ENTRY'}, {time: times[3], text: 'TGT'}, {time: times[4], text: 'STOP'}]};
archiveData = {signals: [match], telegram: {alerts: []}, optionQuotes: {}, candles: {}, date: '2027-01-01'};
ledgerSrc = 'monitor'; dateEmpty = null; selWatch = false;
var markerSets = [];
mk = {setMarkers: function(markers) { markerSets.push(markers.map(m => m.text)); }};
var candles = times.map(t => ({time: t, open: 1, high: 2, low: 0, close: 1}));
applySymData('NIFTY', '1m', bo, key, null, {candles_1m: candles, signals_1m: [match]});
console.log('__MONITOR_RESULT__' + JSON.stringify({markers: markerSets[markerSets.length - 1],
  focus: focusRange, key: selKey, expectedKey: key, expectedExit: times[3]}));
""")
    assert result['markers'] == ['ENTRY', 'TGT']
    assert result['key'] == result['expectedKey']
    assert result['focus']['exit'] == result['expectedExit']


def test_archive_telegram_row_keys_are_canonical_and_unique(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    root = MODULE_PATH.parent
    history = json.loads(root.joinpath('history/2027-01-01/telegram_alerts.json').read_text())['alerts']
    result = _run_inline(html, workdir, f"""
var rows = {json.dumps(history)}.map(a => normRaw(a, true));
console.log('__MONITOR_RESULT__' + JSON.stringify({{keys: rows.map(r => r.key)}}));
""")
    expected = [f"{row.get('symbol')}|{row.get('tf') or '1m'}|{row.get('kind') or ''}|"
                f"{row.get('decision_ts') or row.get('t_breakout') or ''}" for row in history]
    assert len(history) == 57
    assert result['keys'] == expected
    assert len(set(result['keys'])) == 57


def test_selected_marker_ink_is_readable_on_candles(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
var bo = '2027-01-01T09:51:00+05:30', key = 'NIFTY|1m|W|' + bo;
var times = ['2027-01-01T09:50:00+05:30', '2027-01-01T09:51:00+05:30',
  '2027-01-01T09:52:00+05:30', '2027-01-01T09:53:00+05:30',
  '2027-01-01T09:54:00+05:30', '2027-01-01T09:55:00+05:30'].map(istTsToEpoch);
var match = {symbol: 'NIFTY', tf: '1m', kind: 'W', t_breakout: bo,
  entry_t: '2027-01-01T09:52:00+05:30', exit_t: '2027-01-01T09:54:00+05:30',
  markers: [{time: times[2], text: 'ENTRY', color: '#4ade80'},
    {time: times[3], text: 'STOP', color: '#fb7185'},
    {time: times[4], text: 'TGT 1R', color: '#fde047'}]};
archiveData = {signals: [match], telegram: {alerts: []}, optionQuotes: {}, candles: {}, date: '2027-01-01'};
ledgerSrc = 'monitor'; dateEmpty = null; selWatch = false;
var markerSets = [];
mk = {setMarkers: function(markers) { markerSets.push(markers.map(m => ({text: m.text, color: m.color, time: m.time}))); }};
var candles = times.map(t => ({time: t, open: 1, high: 2, low: 0, close: 1}));
applySymData('NIFTY', '1m', bo, key, null, {candles_1m: candles, signals_1m: [match]});
console.log('__MONITOR_RESULT__' + JSON.stringify({markers: markerSets[markerSets.length - 1],
  expectedTimes: [times[2], times[3], times[4]]}));
""")
    assert [(m['text'], m['color']) for m in result['markers']] == [
        ('ENTRY', '#ffffff'), ('STOP', '#ffffff'), ('TGT 1R', '#fde047')]
    assert [m['time'] for m in result['markers']] == result['expectedTimes']


def test_marker_labels_have_scoped_dark_contrast_outline(workdir):
    mod.render_html([], {'feed': 'offline'}, {})
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    result = _run_inline(html, workdir, r"""
function contextFor(id) {
  var ctx = Object.create(CanvasRenderingContext2D.prototype);
  ctx.canvas = {id: id, parentElement: null};
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; ctx.lineJoin = 'miter'; ctx.__canvasStack = [];
  return ctx;
}
var underlying = contextFor('lc-chart');
underlying.fillText('ENTRY 25219.70 CE 25200', 10, 20);
underlying.fillText('10:23 IST', 10, 40);
var option = contextFor('lc-option');
option.fillText('EXIT LTP ₹20.00', 10, 20);
var outside = contextFor('other');
outside.fillText('ENTRY 1', 0, 0);
console.log('__MONITOR_RESULT__' + JSON.stringify({calls: __canvasCalls,
  restored: {strokeStyle: underlying.strokeStyle, lineWidth: underlying.lineWidth,
    lineJoin: underlying.lineJoin}}));
""")
    calls = result['calls']
    assert [(c['op'], c['text']) for c in calls] == [
        ('stroke', 'ENTRY 25219.70 CE 25200'), ('fill', 'ENTRY 25219.70 CE 25200'),
        ('fill', '10:23 IST'),
        ('stroke', 'EXIT LTP ₹20.00'), ('fill', 'EXIT LTP ₹20.00'),
        ('fill', 'ENTRY 1'),
    ]
    strokes = [c for c in calls if c['op'] == 'stroke']
    assert len(strokes) == 2
    assert all(c['strokeStyle'] == '#020617' and c['lineWidth'] == 3 and c['lineJoin'] == 'round'
               for c in strokes)
    assert result['restored'] == {'strokeStyle': '#ffffff', 'lineWidth': 1, 'lineJoin': 'miter'}


def test_idle_footer_never_presents_an_unselected_trade_as_current(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
ledgerSrc = 'monitor'; dateEmpty = null; selKey = null; sortCol = null;
document.getElementById('prem-line').textContent = basePrem;
applyFilters();
var initial = document.getElementById('prem-line').textContent;
document.getElementById('sym-filter').value = 'NOT-A-SYMBOL';
applyFilters();
console.log('__MONITOR_RESULT__' + JSON.stringify({initial: initial,
  empty: document.getElementById('prem-line').textContent,
  header: document.getElementById('header-agg').textContent,
  rows: filteredSortedRows().length}));
""")
    assert result['rows'] == 0
    assert '0 priced / 0 rows' in result['header']
    for state in ('initial', 'empty'):
        footer = result[state]
        assert footer.startswith('NO ROW SELECTED')
        assert 'current filter' in footer
        assert 'REAL P&L' not in footer and 'ENTRY LTP' not in footer


def test_selection_state_survives_sort_and_filter_rerender(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    result = _run_inline(html, workdir, r"""
ledgerSrc = 'monitor'; dateEmpty = null; sortCol = null; selKey = null;
applyFilters();
var selected = modelRows().find(r => r.key === 'NIFTY|1m|W|2027-01-01T09:47:00+05:30');
selKey = selected.key; selBo = selected.t_breakout;
function selectedTag() {
  var tags = document.getElementById('monitor-rows').innerHTML.match(/<tr[^>]*>/g) || [];
  return tags.find(t => t.includes('data-key="' + selected.key + '"')) || null;
}
sortLedger('net');
var sorted = selectedTag();
document.getElementById('tf-filter').value = '5m';
applyFilters();
var excluded = selectedTag();
document.getElementById('tf-filter').value = 'ALL';
applyFilters();
var restored = selectedTag();
console.log('__MONITOR_RESULT__' + JSON.stringify({key: selected.key, sorted: sorted,
  excluded: excluded, restored: restored, selectedKey: selKey}));
""")
    assert result['selectedKey'] == result['key']
    assert result['excluded'] is None
    for state in ('sorted', 'restored'):
        tag = result[state]
        assert tag and 'active' in tag
        assert 'aria-pressed="true"' in tag


def test_archive_telegram_entry_uses_raw_entry_fallback(workdir, monkeypatch):
    html = _render_local_report(workdir, monkeypatch).read_text()
    history = json.loads(MODULE_PATH.parent.joinpath('history/2027-01-01/telegram_alerts.json').read_text())['alerts']
    raw = next(row for row in history if row.get('matched'))
    result = _run_inline(html, workdir, f"""
var raw = {json.dumps(raw)};
var row = normRaw(raw, true);
console.log('__MONITOR_RESULT__' + JSON.stringify({{spot: row.spot, sortEntry: rawVal(row, 'entry'),
  cell: buildRowHtml(row, true), expected: {json.dumps(raw['entry'])}}}));
""")
    assert result['spot'] == result['expected'] == 25263.55
    assert result['sortEntry'] == result['expected']
    assert '<td class="n">25263.55</td>' in result['cell']
