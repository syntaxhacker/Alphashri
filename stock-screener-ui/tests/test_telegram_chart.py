"""Unit tests for W/M Telegram chart PNGs and photo delivery (mocked, no network)."""
from __future__ import annotations

import importlib.util
import logging
import re
import shutil
import sys
import tempfile
from collections import deque
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo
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
pytest.importorskip('matplotlib', reason='optional chart renderer dependency')
FAKE_TOKEN = '123456:FAKE_TEST_TOKEN_VALUE'
FAKE_CHAT = '987654321'
sys.path.insert(0, str(MODULE_PATH.parent))
from _artifact_paths import wm_artifact_root

ARTIFACT_ROOT = wm_artifact_root()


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
    import math
    idx = pd.date_range('2026-12-30 09:15', periods=130, freq='1min', tz=tc.IST)
    # Compact causal W in bars 80..105: L=80, B1=84, P=89, B2=94, R=105 breakout.
    price = [25000.0 + 0.1 * math.sin(i) for i in range(80)]
    price += [25002.0, 24996.0, 24990.0, 24986.0, 24984.0,
              24988.0, 24992.0, 24996.0, 24999.0, 25001.0,
              24998.0, 24994.0, 24990.0, 24986.0, 24984.0,
              24987.0, 24990.0, 24993.0, 24996.0, 24999.0,
              25002.0, 25004.0, 25005.0, 25004.0, 25006.0, 25008.0]
    price += [25009.0 + 0.5 * i for i in range(len(idx) - len(price))]
    close = pd.Series(price[:len(idx)], index=idx, dtype=float)
    return pd.DataFrame({'open': close - 0.1, 'high': close + 0.8,
                         'low': close - 0.8, 'close': close, 'volume': 1000}, index=idx)


@pytest.fixture
def sample_row(sample_frame):
    dec = 105
    return {
        'symbol': 'NIFTY', 'tf': '5m', 'universe': 'india', 'zone': 'IST',
        'kind': 'W', 'time': '30 Dec 2026, 11:00 AM IST / 12:30 AM ET',
        'decision_idx': dec, 'decision_ts': sample_frame.index[dec].isoformat(),
        'quality': {'neck': 25001.0, 'conf_close': float(sample_frame['close'].iloc[dec]),
                    'score': 92, 'tier': 'A+', 'grade': 'PLATINUM'},
        'structural': {'grade': 'EDGE', 'base': 24984.0, 'neckline': 25001.0,
                       'depth': 17.0, 't1': 25018.0, 't2': 25026.0,
                       't_breakout': sample_frame.index[dec].isoformat()},
        'outcomes': {'100%@1.0R (1:2)': {
            'entry': 25000.0, 'stop': 24991.50, 'target': 25017.00,
            'status': 'OPEN'}},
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
    shape = tc._compact_shape(sample_row, sample_frame, dec, 'W', 25001.0)
    assert shape is not None
    assert shape['l'] < shape['b1'] < shape['p'] < shape['b2'] < shape['r'] == dec
    assert shape['span_bars'] <= tc.COMPACT_MAX_SPAN
    assert shape['sim_pct'] <= tc.COMPACT_SIM_TOL
    assert len(sample_frame) - dec > 6  # small forward context available

    confirmed_png = tc.render_chart(sample_row, sample_frame, out_dir / 'confirmed.png')
    assert confirmed_png.exists()
    assert any('CONFIRMED' in t for t in texts)
    assert not any('FORMING' in t for t in texts)
    assert any('P · NECK' in t for t in texts)
    assert any('B1' in t for t in texts) and any('B2' in t for t in texts)
    assert all(not re.search(r'\d{4}-\d{2}-\d{2}T', t) for t in texts)

    texts.clear()
    forming = dict(sample_row, quality={'neck': 25001.0, 'conf_close': None, 'score': 71,
                                        'tier': 'B', 'grade': 'GOLD'}, rejection='neckline FAIL')
    forming_png = tc.render_chart(forming, sample_frame, out_dir / 'forming.png')
    assert forming_png.exists()
    assert any('FORMING' in t for t in texts)
    assert not any('CONFIRMED' in t for t in texts)


def _stretched_m_frame():
    """Two far-apart, unsimilar swing highs (the defect seen on MNQ 30m / NIFTY 5m)."""
    idx = pd.date_range('2026-12-23 09:30', periods=230, freq='30min', tz=ZoneInfo('UTC'))
    base = [28250.0 - 0.4 * i for i in range(28)]
    base += [28238.0 - 0.35 * i for i in range(170)]
    base += [27880.0 + 0.5 * i for i in range(32)]
    close = pd.Series(base[:len(idx)], index=idx, dtype=float)
    return pd.DataFrame({'open': close - 0.2, 'high': close + 2.0,
                         'low': close - 2.0, 'close': close, 'volume': 100}, index=idx)


def test_compact_shape_rejects_stretched_pair_and_uses_non_compact_badge(monkeypatch, out_dir):
    import matplotlib.axes
    frame = _stretched_m_frame()
    row = {
        'symbol': 'MNQ=F', 'tf': '30m', 'universe': 'us', 'zone': 'ET', 'kind': 'M',
        'time': '31 Dec 2026, 10:30 AM IST / 12:00 AM ET',
        'decision_idx': 225, 'decision_ts': frame.index[225].isoformat(),
        'quality': {'neck': 27781.25, 'conf_close': None, 'score': 40,
                    'tier': 'C', 'grade': 'STANDARD'},
        'structural': {'grade': 'STANDARD', 'neckline': 27781.25},
        'outcomes': {'100%@1.0R (1:2)': {
            'entry': 27776.75, 'stop': 27807.62, 'target': 27715.01}},
        'rejection': 'non-compact',
    }
    assert tc._compact_shape(row, frame, 225, 'M', 27781.25) is None

    texts = []
    plotted = []
    original_text = matplotlib.axes.Axes.text
    original_annotate = matplotlib.axes.Axes.annotate
    original_plot = matplotlib.axes.Axes.plot

    def spy_text(self, x, y, s, *args, **kwargs):
        texts.append(str(s))
        return original_text(self, x, y, s, *args, **kwargs)

    def spy_annotate(self, s, xy, *args, **kwargs):
        texts.append(str(s))
        return original_annotate(self, s, xy, *args, **kwargs)

    def spy_plot(self, *args, **kwargs):
        plotted.append(kwargs.get('color'))
        return original_plot(self, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    monkeypatch.setattr(matplotlib.axes.Axes, 'annotate', spy_annotate)
    monkeypatch.setattr(matplotlib.axes.Axes, 'plot', spy_plot)
    png = tc.render_chart(row, frame, out_dir / 'stretched.png')

    assert png.exists()
    assert any('SWING STRUCTURE (non-compact)' in t for t in texts)
    assert not any('FORMING' in t or 'CONFIRMED' in t for t in texts)
    assert not any('B1' in t or 'B2' in t or 'P · NECK' in t for t in texts)
    assert any('SH' in t or 'SL' in t for t in texts)
    assert tc.LINE not in plotted  # no misleading yellow W/M polyline


def test_compact_shape_rejects_unsimilar_local_tops():
    idx = pd.date_range('2026-12-30 09:15', periods=60, freq='1min', tz=tc.IST)
    price = [25200.0 - 0.2 * i for i in range(18)]       # B1 ~25200
    price += [25160.0 - 0.2 * i for i in range(8)]        # P ~25145
    price += [25140.0 + 1.0 * i for i in range(14)]       # B2 ~25150 (far from B1)
    price += [25150.0 for _ in range(20)]
    close = pd.Series(price[:len(idx)], index=idx, dtype=float)
    frame = pd.DataFrame({'open': close, 'high': close + 1.0,
                          'low': close - 1.0, 'close': close}, index=idx)
    assert tc._compact_shape({}, frame, 45, 'M', 25145.0) is None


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


def test_pivot_labels_do_not_overlap_each_other_or_level_column(sample_row, sample_frame,
                                                                 monkeypatch, out_dir):
    import matplotlib.axes
    pivots = []
    levels = []
    renderers = []
    original_annotate = matplotlib.axes.Axes.annotate
    original_text = matplotlib.axes.Axes.text

    def spy_annotate(self, s, xy, *args, **kwargs):
        artist = original_annotate(self, s, xy, *args, **kwargs)
        pivots.append((str(s), artist, self))
        if not renderers:
            renderers.append(self.figure.canvas.get_renderer())
        return artist

    def spy_text(self, x, y, s, *args, **kwargs):
        artist = original_text(self, x, y, s, *args, **kwargs)
        if kwargs.get('clip_on') is False:
            levels.append((str(s).strip(), artist, self))
        return artist

    monkeypatch.setattr(matplotlib.axes.Axes, 'annotate', spy_annotate)
    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    png = tc.render_chart(sample_row, sample_frame, out_dir / 'labels.png')
    assert png.exists()
    assert len(pivots) == 5 and len(levels) == 3

    ax = pivots[0][2]
    renderer = renderers[0]
    axes_box = ax.get_window_extent(renderer)
    pivot_boxes = [(name, a.get_window_extent(renderer)) for name, a, _ in pivots]
    level_boxes = [(name, a.get_window_extent(renderer)) for name, a, _ in levels]

    def intersects(a, b):
        return a.x0 < b.x1 and b.x0 < a.x1 and a.y0 < b.y1 and b.y0 < a.y1

    for i, (n1, b1) in enumerate(pivot_boxes):
        for n2, b2 in pivot_boxes[i + 1:]:
            assert not intersects(b1, b2), f'pivot labels overlap: {n1} / {n2}'
        for n2, b2 in level_boxes:
            assert not intersects(b1, b2), f'pivot/level overlap: {n1} / {n2}'
    assert pivot_boxes[0][1].x0 >= axes_box.x0 - 1  # L not clipped at left edge
    assert all(b.x1 <= axes_box.x1 + 1 for _, b in pivot_boxes)  # inside plot, left of level column


@pytest.mark.parametrize('outcomes', [{}, None])
def test_badge_override_pre_forming_with_empty_outcomes(sample_row, sample_frame,
                                                        monkeypatch, out_dir, outcomes):
    import matplotlib.axes
    texts = []
    ticks = []
    plotted = []
    original_text = matplotlib.axes.Axes.text
    original_annotate = matplotlib.axes.Axes.annotate
    original_xticks = matplotlib.axes.Axes.set_xticklabels
    original_plot = matplotlib.axes.Axes.plot

    def spy_text(self, x, y, s, *args, **kwargs):
        texts.append(str(s))
        return original_text(self, x, y, s, *args, **kwargs)

    def spy_annotate(self, s, xy, *args, **kwargs):
        texts.append(str(s))
        return original_annotate(self, s, xy, *args, **kwargs)

    def spy_xticks(self, labels, *args, **kwargs):
        ticks.extend(str(x) for x in labels)
        return original_xticks(self, labels, *args, **kwargs)

    def spy_plot(self, *args, **kwargs):
        plotted.append(kwargs.get('color'))
        return original_plot(self, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    monkeypatch.setattr(matplotlib.axes.Axes, 'annotate', spy_annotate)
    monkeypatch.setattr(matplotlib.axes.Axes, 'set_xticklabels', spy_xticks)
    monkeypatch.setattr(matplotlib.axes.Axes, 'plot', spy_plot)
    row = dict(sample_row, badge_override='PRE-FORMING', outcomes=outcomes)
    png = tc.render_chart(row, sample_frame, out_dir / f'pre_forming_{outcomes}.png')

    assert png.exists()
    assert any('PRE-FORMING' in t for t in texts)
    assert not any('FORMING' in t or 'CONFIRMED' in t for t in texts
                   if 'PRE-FORMING' not in t)
    assert any('P · NECK' in t for t in texts)
    assert not any('ENTRY' in t or 'STOP' in t or 'TGT' in t for t in texts)
    assert tc.LINE in plotted  # compact W/M polyline still drawn
    assert len(ticks) == 5 and all(t.endswith('IST') for t in ticks)
    assert any('IST' in t for t in texts)


def test_outcome_levels_full_size_1_to_2_no_partial(sample_row, sample_frame,
                                                     monkeypatch, out_dir):
    """1:2 policy: R=0.5*depth, single TGT=entry+/-2R; ENTRY/STOP/TGT only."""
    import matplotlib.axes
    texts = []
    original_text = matplotlib.axes.Axes.text

    def spy_text(self, x, y, s, *args, **kwargs):
        texts.append(str(s))
        return original_text(self, x, y, s, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'text', spy_text)
    assert tc.OUTCOME_ORDER == ('100%@1.0R (1:2)',)
    assert (tc.COMPACT_LOOKBACK, tc.FORWARD_CONTEXT) == (100, 6)

    entry = 25000.0
    r_unit = 0.5 * float(sample_row['structural']['depth'])
    row = dict(sample_row, outcomes={'100%@1.0R (1:2)': {
        'entry': entry, 'stop': entry - r_unit, 'target': entry + 2.0 * r_unit}})
    levels = tc._outcome_levels(row)
    assert [(label, val) for label, val, _, _ in levels] == [
        ('ENTRY', entry), ('STOP', entry - r_unit), ('TGT', entry + 2.0 * r_unit)]

    png = tc.render_chart(row, sample_frame, out_dir / '1to2.png')
    assert png.exists()
    assert any(f'ENTRY {entry:.2f}' in t for t in texts)
    assert any(f'STOP {entry - r_unit:.2f}' in t for t in texts)
    assert any(f'TGT {entry + 2.0 * r_unit:.2f}' in t for t in texts)
    assert not any('0.5R' in t or 'PARTIAL' in t for t in texts)

    # Legacy-only and unrecognised outcomes must not render as current levels.
    for key in ('0.5R/1.5R (full size)', '50%@0.5R + 50%@1.5R', '1:4', 'unrecognised'):
        legacy = dict(sample_row, outcomes={key: {
            'entry': entry, 'stop': entry - r_unit, 'target': entry + 2.0 * r_unit,
            'partial_target': entry + r_unit}})
        assert tc._outcome_levels(legacy) == []


def test_non_compact_viewport_includes_40_extra_bars_per_side(monkeypatch, out_dir):
    import matplotlib.axes
    idx = pd.date_range('2026-12-30 09:15', periods=300, freq='1min', tz=tc.IST)
    close = pd.Series([25000.0 + float(i) for i in range(len(idx))], index=idx)
    frame = pd.DataFrame({'open': close - 0.1, 'high': close + 0.8,
                          'low': close - 0.8, 'close': close, 'volume': 1000}, index=idx)
    row = {'symbol': 'TREND', 'tf': '1m', 'universe': 'india', 'kind': 'W',
           'decision_idx': 150, 'quality': {}, 'structural': {}, 'outcomes': {}}
    assert tc._compact_shape(row, frame, 150, 'W', None) is None

    ticks = []
    original_xticks = matplotlib.axes.Axes.set_xticklabels

    def spy_xticks(self, labels, *args, **kwargs):
        ticks.extend(str(x) for x in labels)
        return original_xticks(self, labels, *args, **kwargs)

    monkeypatch.setattr(matplotlib.axes.Axes, 'set_xticklabels', spy_xticks)
    png = tc.render_chart(row, frame, out_dir / 'non_compact_context.png')

    assert png.exists()
    assert len(ticks) == 5
    vis_lo = 150 - tc.COMPACT_LOOKBACK - 40
    vis_hi = 150 + tc.FORWARD_CONTEXT + 40
    assert ticks[0] == tc._tick_label(frame.index[vis_lo])
    assert ticks[-1] == tc._tick_label(frame.index[vis_hi])


def test_shape_override_drives_drawn_geometry(tmp_path, monkeypatch):
    """PRE caption geometry and drawn W/M polyline must come from one source."""
    pytest.importorskip('matplotlib')
    import matplotlib.pyplot as plt
    texts, plotted = [], []
    monkeypatch.setattr(plt.Axes, 'annotate',
                        lambda self, t, *a, **kw: texts.append(t))
    monkeypatch.setattr(plt.Axes, 'plot',
                        lambda self, xs, ys, *a, **kw: plotted.append(list(ys))
                        if kw.get('color') == tc.LINE else None)
    idx = pd.date_range('2026-12-31 13:40', periods=24, freq='1min', tz='Asia/Kolkata')
    frame = pd.DataFrame(
        [(1620.2, 1620.5, 1619.5, 1620.0, 1000.0)] * len(idx),
        columns=['open', 'high', 'low', 'close', 'volume'], index=idx,
    )
    row = {
        'symbol': 'ICICIBANK', 'tf': '1m', 'universe': 'india', 'kind': 'W',
        'decision_idx': 23, 'badge_override': 'PRE-FORMING',
        'quality': {'neck': 1620.90, 'tier': 'WATCH', 'grade': 'WATCH', 'score': None},
        'structural': {'grade': 'WATCH', 'neckline': 1620.90, 'depth': 1.40},
        'outcomes': {}, 'rejection': None,
        'shape_override': {'l': 0, 'b1': 6, 'p': 12, 'b2': 18, 'r': 23,
                           'l_y': 1619.9, 'b1_y': 1619.70, 'p_y': 1620.90,
                           'b2_y': 1619.50, 'r_y': 1620.40,
                           'depth': 1.40, 'sim_pct': 0.14, 'span_bars': 12},
    }
    png = tc.render_chart(row, frame, tmp_path / 'override.png')
    assert png.exists() and png.stat().st_size > 10000
    assert plotted and plotted[0] == [1619.9, 1619.70, 1620.90, 1619.50, 1620.40]
    assert 'P · NECK 1620.90' in texts and 'NECKLINE' not in texts


def test_render_chart_rejects_out_of_range_decision_index(sample_row, sample_frame, out_dir):
    row = dict(sample_row, decision_idx=len(sample_frame))
    with pytest.raises(ValueError, match='decision_idx'):
        tc.render_chart(row, sample_frame, out_dir / 'bad-index.png')


def test_render_chart_rejects_decision_timestamp_mismatch(sample_row, sample_frame, out_dir):
    dec = sample_row['decision_idx']
    row = dict(sample_row, decision_ts=sample_frame.index[dec - 1].isoformat())
    with pytest.raises(ValueError, match='decision_ts'):
        tc.render_chart(row, sample_frame, out_dir / 'mismatched-decision.png')


def test_render_chart_rejects_empty_frame_with_typed_error(sample_row, sample_frame, out_dir):
    with pytest.raises(ValueError, match='empty'):
        tc.render_chart(sample_row, sample_frame.iloc[:0], out_dir / 'empty.png')
