"""Unit tests for W/M Telegram chart PNGs and photo delivery (mocked, no network)."""
from __future__ import annotations

import importlib.util
import logging
import re
import shutil
import tempfile
from collections import deque
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pandas as pd
import pytest

import trading.telegram_notifier as tgn

MODULE_PATH = (Path(__file__).resolve().parents[1] / 'reports' / 'today-w-patterns'
               / 'telegram_chart.py')
SPEC = importlib.util.spec_from_file_location('_wm_telegram_chart_under_test', MODULE_PATH)
tc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tc)

pytestmark = [pytest.mark.unit]
FAKE_TOKEN = '123456:FAKE_TEST_TOKEN_VALUE'
FAKE_CHAT = '987654321'
ARTIFACT_ROOT = Path('/workspaces/test-rag/.agent-artifacts/w-m-research')


@pytest.fixture
def out_dir():
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='wm-chart-', dir=ARTIFACT_ROOT))
    yield work
    shutil.rmtree(work, ignore_errors=True)


@pytest.fixture(autouse=True)
def clean_tgn_state(monkeypatch):
    monkeypatch.setattr(tgn, '_send_times', deque())
    monkeypatch.setattr(tgn, '_cooldown_keys', {})
    monkeypatch.setattr(tgn, '_ENABLED', True)
    monkeypatch.setattr(tgn, '_BOT_TOKEN', FAKE_TOKEN)
    monkeypatch.setattr(tgn, '_CHAT_ID', FAKE_CHAT)


@pytest.fixture
def synchronous_pool(monkeypatch):
    class SyncPool:
        def submit(self, fn, *args, **kwargs):
            fn(*args, **kwargs)
            return SimpleNamespace(result=lambda: None)

    monkeypatch.setattr(tgn, '_THREAD_POOL', SyncPool())


@pytest.fixture
def sample_frame():
    idx = pd.date_range('2026-12-30 09:15', periods=130, freq='1min', tz=tc.IST)
    # Causal W shape: down to B1, up to P, down to B2, breakout above neck.
    price = [25000.0 - 0.6 * i for i in range(25)]
    price += [24984.0 + 0.8 * i for i in range(20)]
    price += [25000.0 - 0.7 * i for i in range(20)]
    price += [24986.0 + 0.9 * i for i in range(65)]
    close = pd.Series(price[:len(idx)], index=idx, dtype=float)
    return pd.DataFrame({'open': close - 0.2, 'high': close + 1.2,
                         'low': close - 1.2, 'close': close, 'volume': 1000}, index=idx)


@pytest.fixture
def sample_row(sample_frame):
    dec = 105
    return {
        'symbol': 'NIFTY', 'tf': '5m', 'universe': 'india', 'zone': 'IST',
        'kind': 'W', 'time': '30 Dec 2026, 11:00 AM IST / 12:30 AM ET',
        'decision_idx': dec, 'decision_ts': sample_frame.index[dec].isoformat(),
        'quality': {'neck': 25000.0, 'conf_close': float(sample_frame['close'].iloc[dec]),
                    'score': 92, 'tier': 'A+', 'grade': 'PLATINUM'},
        'structural': {'grade': 'EDGE', 'base': 24984.0, 'neckline': 25000.0,
                       'depth': 16.0, 't1': 25016.0, 't2': 25024.0,
                       't_breakout': sample_frame.index[dec].isoformat()},
        'outcomes': {'50%@0.5R + 50%@1.5R': {
            'entry': 25000.0, 'stop': 24992.0, 'target': 25024.0,
            'partial_target': 25008.0, 'status': 'OPEN'}},
        'gates': [], 'rejection': None,
    }


def test_send_chart_photo_posts_multipart_and_caption(synchronous_pool, monkeypatch, out_dir, capsys):
    png = out_dir / 'sample.png'
    png.write_bytes(b'\x89PNG\r\n\x1a\n' + b'0' * 64)
    post = MagicMock(return_value=SimpleNamespace(status_code=200, reason='OK', text='ok'))
    monkeypatch.setattr(tgn.requests, 'post', post)
    caption = '*W · NIFTY 5m · PLATINUM*  `A+ 92`\n_Advisory · no orders_'

    assert tgn.send_chart_photo(png, caption, cooldown_key='wm_chart_test') is True

    post.assert_called_once()
    args, kwargs = post.call_args
    assert args[0].endswith('/sendPhoto')
    assert FAKE_TOKEN in args[0]
    assert kwargs['data']['chat_id'] == FAKE_CHAT
    assert kwargs['data']['caption'] == caption
    assert kwargs['data']['parse_mode'] == 'Markdown'
    assert kwargs['files']['photo'][0] == 'sample.png'
    assert kwargs['files']['photo'][2] == 'image/png'
    out = capsys.readouterr().out
    assert '✅ Telegram photo sent' in out
    assert FAKE_TOKEN not in out and FAKE_CHAT not in out and 'api.telegram.org' not in out


def test_send_chart_photo_caption_limit_and_cooldown(synchronous_pool, monkeypatch, out_dir):
    png = out_dir / 'sample.png'
    png.write_bytes(b'\x89PNG\r\n\x1a\n' + b'0' * 64)
    post = MagicMock(return_value=SimpleNamespace(status_code=200, reason='OK', text='ok'))
    monkeypatch.setattr(tgn.requests, 'post', post)

    assert tgn.send_chart_photo(png, 'x' * 2000 + '\\', cooldown_key='wm_chart_dedup') is True
    assert len(post.call_args.kwargs['data']['caption']) == 1024
    assert not post.call_args.kwargs['data']['caption'].endswith('\\')
    assert tgn.send_chart_photo(png, 'again', cooldown_key='wm_chart_dedup') is False
    assert post.call_count == 1


def test_send_chart_photo_empty_credentials_is_noop(synchronous_pool, monkeypatch, out_dir):
    png = out_dir / 'sample.png'
    png.write_bytes(b'\x89PNG\r\n\x1a\n' + b'0' * 64)
    post = MagicMock()
    monkeypatch.setattr(tgn.requests, 'post', post)
    monkeypatch.setattr(tgn, '_BOT_TOKEN', '')

    assert tgn.send_chart_photo(png, 'caption', cooldown_key='empty') is False
    post.assert_not_called()


def test_send_chart_photo_missing_file_is_noop(synchronous_pool, monkeypatch, out_dir):
    post = MagicMock()
    monkeypatch.setattr(tgn.requests, 'post', post)

    assert tgn.send_chart_photo(out_dir / 'missing.png', 'caption') is False
    post.assert_not_called()


def test_send_chart_photo_exception_never_leaks_secrets(synchronous_pool, monkeypatch, out_dir, capsys):
    png = out_dir / 'sample.png'
    png.write_bytes(b'\x89PNG\r\n\x1a\n' + b'0' * 64)

    def explode(*args, **kwargs):
        raise RuntimeError(f'failed for bot{FAKE_TOKEN} chat {FAKE_CHAT}')

    monkeypatch.setattr(tgn.requests, 'post', explode)

    assert tgn.send_chart_photo(png, 'caption') is True
    out = capsys.readouterr().out
    assert 'RuntimeError' in out
    assert FAKE_TOKEN not in out and FAKE_CHAT not in out and 'api.telegram.org' not in out


def test_send_for_row_creates_png_and_sends_exact_contract(sample_row, sample_frame,
                                                           monkeypatch, out_dir):
    monkeypatch.setattr(tgn, '_is_available', lambda *a, **k: True)
    send = MagicMock(return_value=True)
    monkeypatch.setattr(tgn, 'send_chart_photo', send)
    caption = '*W · NIFTY 5m · PLATINUM*  `A+ 92`\n────────────────────\n_Advisory · no orders_'

    assert tc.send_for_row(sample_row, sample_frame, caption, out_dir=out_dir) is True

    send.assert_called_once()
    png_path = send.call_args.args[0]
    assert isinstance(png_path, Path)
    assert png_path.parent == out_dir
    assert png_path.name == 'NIFTY_5m_W_20261230_1100.png'
    assert png_path.read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    assert png_path.stat().st_size > 10_000
    assert send.call_args.args[1] == caption
    assert send.call_args.kwargs['cooldown_key'] == (
        f"wm_chart_NIFTY_5m_W_{sample_row['decision_ts']}"
    )


def test_send_for_row_empty_credentials_noop(sample_row, sample_frame, monkeypatch, out_dir):
    monkeypatch.setattr(tgn, '_is_available', lambda *a, **k: False)
    send = MagicMock()
    monkeypatch.setattr(tgn, 'send_chart_photo', send)

    assert tc.send_for_row(sample_row, sample_frame, 'caption', out_dir=out_dir) is False
    send.assert_not_called()
    assert not list(out_dir.glob('*.png'))


def test_send_for_row_exception_logs_only_type_name(sample_row, sample_frame,
                                                    monkeypatch, out_dir, caplog):
    monkeypatch.setattr(tgn, '_is_available', lambda *a, **k: True)
    secret = f'bot{FAKE_TOKEN}_chat{FAKE_CHAT}'
    monkeypatch.setattr(tc, 'render_chart', MagicMock(side_effect=RuntimeError(secret)))
    caplog.set_level(logging.WARNING, logger=tc.logger.name)

    assert tc.send_for_row(sample_row, sample_frame, 'caption', out_dir=out_dir) is False
    warnings = [r.getMessage() for r in caplog.records if r.levelno >= logging.WARNING]
    assert warnings == ['telegram_chart: chart send failed (RuntimeError)']
    assert secret not in '\n'.join(warnings)


def test_forming_vs_confirmed_badges_and_causal_pivots(sample_row, sample_frame,
                                                        monkeypatch, out_dir):
    import matplotlib.axes
    texts = []
    original_text = matplotlib.axes.Axes.text
    original_annotate = matplotlib.axes.Axes.annotate

    def spy_text(self, x, y, s, *args, **kwargs):
        texts.append(str(s))
        return original_text(self, x, y, s, *args, **kwargs)

    def spy_annotate(self, s, xy, *args, **kwargs):
        texts.append(str(s))
        return original_annotate(self, s, xy, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    monkeypatch.setattr(matplotlib.axes.Axes, 'annotate', spy_annotate)
    dec = sample_row['decision_idx']
    piv = tc._derive_pivots(sample_row, sample_frame, dec, 'W', 25000.0)
    l, b1, p, b2, l_y, b1_y, p_y, b2_y, r, r_y = piv
    assert 0 <= l <= b1 < p < b2 < r == dec
    assert len(sample_frame) - dec > 6  # small forward context available

    confirmed_png = tc.render_chart(sample_row, sample_frame, out_dir / 'confirmed.png')
    assert confirmed_png.exists()
    assert any('CONFIRMED' in t for t in texts)
    assert not any('FORMING' in t for t in texts)
    assert any('NECKLINE' in t for t in texts)
    assert any('B1' in t for t in texts) and any('B2' in t for t in texts)
    assert all(not re.search(r'\d{4}-\d{2}-\d{2}T', t) for t in texts)

    texts.clear()
    forming = dict(sample_row, quality={'neck': 25000.0, 'conf_close': None, 'score': 71,
                                        'tier': 'B', 'grade': 'GOLD'}, rejection='neckline FAIL')
    forming_png = tc.render_chart(forming, sample_frame, out_dir / 'forming.png')
    assert forming_png.exists()
    assert any('FORMING' in t for t in texts)
    assert not any('CONFIRMED' in t for t in texts)


def test_human_readable_axis_and_title_time(sample_row, sample_frame):
    tick = tc._tick_label(sample_frame.index[10])
    title_time = tc._title_time(sample_row, sample_frame, sample_row['decision_idx'])
    assert re.fullmatch(r'\d{2} \w{3}, \d{1,2}:\d{2} [AP]M IST', tick)
    assert title_time.startswith('30 Dec 2026, 11:00 AM IST')
    assert 'ET: 12:30 AM ET' in title_time
    assert not re.search(r'\d{4}-\d{2}-\d{2}T', title_time)


@pytest.mark.parametrize('universe,zone,row_time', [
    ('us', 'ET', '30 Dec 2026, 11:00 AM ET / 9:30 PM IST'),
    ('india', 'IST', '30 Dec 2026, 9:30 PM IST / 11:00 AM ET'),
])
def test_chart_ticks_and_title_always_show_ist(sample_row, sample_frame, monkeypatch,
                                               out_dir, universe, zone, row_time):
    """US and India charts both put IST on every tick and in the title."""
    import matplotlib.axes
    tick_labels = []
    title_texts = []
    original_xticks = matplotlib.axes.Axes.set_xticklabels
    original_text = matplotlib.axes.Axes.text

    def spy_xticks(self, labels, *args, **kwargs):
        tick_labels.extend(str(x) for x in labels)
        return original_xticks(self, labels, *args, **kwargs)

    def spy_text(self, x, y, s, *args, **kwargs):
        title_texts.append(str(s))
        return original_text(self, x, y, s, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'set_xticklabels', spy_xticks)
    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    row = dict(sample_row, universe=universe, zone=zone, time=row_time)
    png = tc.render_chart(row, sample_frame, out_dir / f'{universe}_ist.png')

    assert png.exists()
    assert len(tick_labels) == 5
    assert all(re.fullmatch(r'\d{2} \w{3}, \d{1,2}:\d{2} [AP]M IST', t) for t in tick_labels)
    assert any('IST' in t and universe.upper() in t for t in title_texts)
    assert any(t.startswith('30 Dec 2026, 11:00 AM IST') for t in title_texts)
    assert all(not re.search(r'\d{4}-\d{2}-\d{2}T', t) for t in title_texts + tick_labels)
