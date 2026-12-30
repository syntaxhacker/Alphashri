"""Telegram wiring for the live NIFTY/SENSEX W/M monitor (mocked, no network)."""
from __future__ import annotations

import importlib.util
import json
import logging
import math
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd
import pytest

MODULE_PATH = Path(__file__).resolve().parents[1] / 'reports' / 'today-w-patterns' / 'live_nifty_sensex.py'
SPEC = importlib.util.spec_from_file_location('_wm_live_monitor_under_test', MODULE_PATH)
mod = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)

ARTIFACT_ROOT = Path('/workspaces/test-rag/.agent-artifacts/w-m-research')
pytestmark = [pytest.mark.unit]


@pytest.fixture
def workdir(monkeypatch):
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='wm-telegram-', dir=ARTIFACT_ROOT))
    monkeypatch.setattr(mod, 'JSON_OUT', work / 'signals.json')
    monkeypatch.setattr(mod, 'HTML_OUT', work / 'nifty-sensex-tomorrow.html')
    monkeypatch.setattr(mod, 'CHART_DIR', work / 'live_charts')
    monkeypatch.setattr(mod, 'DATA_DIR', work / 'live_data')
    (work / 'live_charts').mkdir()
    (work / 'live_data').mkdir()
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


def _rec(fr, *, kind='W', grade='GOLD', offset=6, depth=20.0, edge_confluence=False):
    i = len(fr) - offset
    return SimpleNamespace(
        t_breakout=fr.index[i].isoformat(), kind=kind, grade=grade, breakout=i,
        i1=max(0, i - 20), ip=max(0, i - 10), i2=i - 1,
        neckline=25000.0, base=24980.0, depth=depth, depth_atr=1.2,
        breakout_body_atr=0.8, breakout_margin_atr=0.3,
        breakout_impulse_ratio=1.4, breakout_range_atr=1.1,
        edge_confluence=edge_confluence, apex_confluence=False,
    )


def _install(monkeypatch, frame, recs_by_tf, send_alert, target_sym='NIFTY'):
    state = {'sym': None}

    def fake_fetch(sym):
        state['sym'] = sym
        return frame.copy(), 'upstox (live)'

    def fake_enumerate(fr, timeframe='1m'):
        if state['sym'] != target_sym:
            return []
        return [_rec(fr, **spec) for spec in recs_by_tf.get(timeframe, [])]

    monkeypatch.setattr(mod, 'fetch_1m', fake_fetch)
    monkeypatch.setattr(mod, 'enumerate_structural_patterns', fake_enumerate)
    monkeypatch.setattr(mod, 'draw_signal_chart', lambda *a, **k: 'stub.png')
    monkeypatch.setattr(mod, 'fetch_chain_quotes', lambda sym: {})
    monkeypatch.setattr(mod, 'send_alert', send_alert)
    return state


def _run_once():
    saved = sys.argv
    sys.argv = ['live_nifty_sensex.py', '--once']
    try:
        mod.main()
    finally:
        sys.argv = saved


def test_one_alert_per_new_qualifying_signal(workdir, frame, monkeypatch):
    send_alert = MagicMock(return_value=True)
    recs = {'1m': [{'kind': 'W', 'grade': 'GOLD', 'offset': 10},
                   {'kind': 'M', 'grade': 'EDGE', 'offset': 6}]}
    _install(monkeypatch, frame, recs, send_alert)

    _run_once()

    assert send_alert.call_count == 2
    bt_w = frame.index[-10].strftime('%Y%m%d%H%M')
    bt_m = frame.index[-6].strftime('%Y%m%d%H%M')
    keys = {c.kwargs['cooldown_key'] for c in send_alert.call_args_list}
    assert keys == {f'wm_live_NIFTY_1m_W_{bt_w}', f'wm_live_NIFTY_1m_M_{bt_m}'}
    assert all(c.args and isinstance(c.args[0], str) for c in send_alert.call_args_list)
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['seen']) == 2


def test_second_once_run_and_saved_seen_send_no_alerts(workdir, frame, monkeypatch):
    send_alert = MagicMock(return_value=True)
    _install(monkeypatch, frame, {'1m': [{'kind': 'W', 'grade': 'GOLD'}]}, send_alert)

    _run_once()
    assert send_alert.call_count == 1
    send_alert.reset_mock()

    _run_once()
    assert send_alert.call_count == 0

    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['seen']) == 1
    workdir.joinpath('signals.json').write_text(json.dumps({'seen': saved['seen'], 'signals': []}))
    send_alert.reset_mock()

    _run_once()
    assert send_alert.call_count == 0


def test_weak_and_failed_grades_never_alert(workdir, frame, monkeypatch):
    send_alert = MagicMock(return_value=True)
    recs = {'1m': [{'kind': 'W', 'grade': 'WEAK'}, {'kind': 'M', 'grade': 'FAILED'}]}
    _install(monkeypatch, frame, recs, send_alert)

    _run_once()

    send_alert.assert_not_called()
    assert json.loads(workdir.joinpath('signals.json').read_text())['signals'] == []


def test_message_fields_and_markdown_safety(workdir, frame, monkeypatch):
    send_alert = MagicMock(return_value=True)
    _install(monkeypatch, frame, {'1m': [{'kind': 'W', 'grade': 'GOLD'}]}, send_alert)

    _run_once()

    assert send_alert.call_count == 1
    text = send_alert.call_args.args[0]
    i = len(frame) - 6
    spot = float(frame['open'].iloc[i + 1])
    strike = float(math.floor(spot / 50) * 50)
    expected = (
        f"W/M SIGNAL · {mod.hdt(frame.index[i])} · NIFTY 1m W GOLD · "
        f"ENTRY {spot:.2f} → CE {strike:.0f} (lot 65) · "
        f"STOP {spot - 10.0:.2f} · 0.5R {spot + 10.0:.2f} · 1.5R {spot + 30.0:.2f} · "
        "advisory only, no orders"
    )
    assert text == expected
    assert 'IST' in text
    assert not any(ch in text for ch in ('_', '*', '[', ']', '`'))


def test_monitor_survives_send_alert_exception(workdir, frame, monkeypatch, caplog):
    send_alert = MagicMock(side_effect=RuntimeError('boom-secret-token'))
    _install(monkeypatch, frame, {'1m': [{'kind': 'W', 'grade': 'GOLD'}]}, send_alert)
    caplog.set_level(logging.WARNING, logger=mod.logger.name)

    _run_once()

    assert send_alert.call_count == 1
    saved = json.loads(workdir.joinpath('signals.json').read_text())
    assert len(saved['signals']) == 1
    assert workdir.joinpath('nifty-sensex-tomorrow.html').exists()
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert any('Telegram alert failed' in w for w in warnings)
    assert all('boom-secret-token' not in w for w in warnings)


def test_persistent_loop_dedupes_polls_when_send_alert_raises(workdir, frame, monkeypatch):
    class StopLoop(Exception):
        pass

    send_alert = MagicMock(side_effect=RuntimeError('boom'))
    _install(monkeypatch, frame, {'1m': [{'kind': 'W', 'grade': 'GOLD'}]}, send_alert)
    monkeypatch.setattr(sys, 'argv', ['live_nifty_sensex.py'])
    calls = {'sleep': 0}

    def stop_after_two(s):
        calls['sleep'] += 1
        if calls['sleep'] >= 2:
            raise StopLoop()

    monkeypatch.setattr(mod.time, 'sleep', stop_after_two)
    with pytest.raises(StopLoop):
        mod.main()

    assert send_alert.call_count == 1
    assert calls['sleep'] == 2
    assert len(json.loads(workdir.joinpath('signals.json').read_text())['signals']) == 1
