"""Real Upstox order-book premium logging for the live W/M monitor (no network)."""
from __future__ import annotations

import importlib.util
import json
import logging
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd
import pytest

from backtest.costs import calculate_trading_costs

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
                     - calculate_trading_costs(206.05, 205.55, opt['lot'])['total_costs'], 1)
    assert s['premium']['real_net_rs'] == expected
    assert 'realized_pnl_rs' in s and s['realized_pnl_rs'] != expected


def test_missing_quote_sets_real_net_none_with_no_proxy_fallback(workdir, frame, monkeypatch):
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {})

    _run_once()

    saved = json.loads(workdir.joinpath('signals.json').read_text())
    s = saved['signals'][0]
    assert s['premium'] == {'entry': None, 'exit': None, 'real_net_rs': None, 'best_bid': None}
    assert isinstance(s.get('realized_pnl_rs'), (int, float))
    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'real premium unavailable' in html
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
    assert 'real premium unavailable' in workdir.joinpath('nifty-sensex-tomorrow.html').read_text()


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
    key, _ = _mapped_key(frame, 'W')
    expected = round((205.55 - 206.05) * 65
                     - calculate_trading_costs(206.05, 205.55, 65)['total_costs'], 1)
    _install(monkeypatch, frame, {'NIFTY': {'1m': [{'kind': 'W'}]}}, {'NIFTY': {key: _quote()}})

    _run_once()

    html = workdir.joinpath('nifty-sensex-tomorrow.html').read_text()
    assert 'real bid/ask ₹205.55/206.05' in html
    assert f'real net <b style=\'color:' in html
    assert f'₹{expected:+,.0f}' in html
    assert 'Δ0.70 proxy' not in html
    assert 'Proxy ₹' not in html


def test_legacy_saved_signals_are_not_backfilled(workdir, frame, monkeypatch):
    legacy = {
        'status': {'feed': 'upstox (live)'},
        'seen': [['NIFTY', '1m', 'W', frame.index[-6].isoformat()]],
        'signals': [{'symbol': 'NIFTY', 'tf': '1m', 'kind': 'W', 'grade': 'GOLD',
                     't_breakout': frame.index[-6].isoformat(),
                     'option': {'type': 'CE', 'strike': 25050.0, 'lot': 65},
                     'spot': 25047.30, 'stop': 25037.10, 'partial': 25057.50,
                     'target': 25067.70, 'runner': 25077.90, 'depth': 20.0,
                     'realized_pnl_rs': 919.2, 'status': 'CLOSED', 'exit_reason': 'STOP'}],
    }
    workdir.joinpath('signals.json').write_text(json.dumps(legacy))
    chain = _install(monkeypatch, frame, {}, {})

    _run_once()

    chain.assert_not_called()
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert 'premium' not in saved['signals'][0]
    assert 'real premium unavailable' in workdir.joinpath('nifty-sensex-tomorrow.html').read_text()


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
    s = {'option': {'type': 'CE', 'strike': 25100.0, 'lot': 65},
         'premium': {'entry': {'ask': 112.40, 'fill': 112.40}, 'exit': None,
                     'real_net_rs': None, 'best_bid': None}}
    first = {('CE', 25100.0): {'ask': 120.0, 'bid': 118.0, 'ltp': 119.0,
                               'delta': 0.51, 'oi': 180000, 'volume': 80000,
                               'expiry': '2027-01-05', 'instrument_key': 'NSE_FO|X'}}
    mod.update_real_premium(s, first, calculate_trading_costs)
    assert s['premium']['best_bid'] == 118.0
    second = {('CE', 25100.0): {'ask': 115.0, 'bid': 114.0, 'ltp': 114.5,
                                'delta': 0.51, 'oi': 180000, 'volume': 80000,
                                'expiry': '2027-01-05', 'instrument_key': 'NSE_FO|X'}}
    mod.update_real_premium(s, second, calculate_trading_costs)
    assert s['premium']['exit']['fill'] == 118.0
    assert s['premium']['exit']['exit_bid_now'] == 114.0
    expected = round((118.0 - 112.40) * 65 - calculate_trading_costs(112.40, 118.0, 65)['total_costs'], 1)
    assert s['premium']['real_net_rs'] == expected
