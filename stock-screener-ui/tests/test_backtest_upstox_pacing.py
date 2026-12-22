"""Pacing tests for ``upstox_trader/backtest_upstox_strategy.py`` (V2 fallback).

``fetch_v2_fallback_data`` fetches a long window in fixed-size chunks and
sleeps between requests to be polite to the Upstox API.  The sleep after the
final chunk was removed (it delays the caller for no request in between), but
the sleep *between* chunks must stay: this file pins both directions.

The module is script-style (top-level ``config`` / ``config_and_utils``
imports plus a log file opened at import), so the fixture stubs the two
unrelated imports and imports it from a temporary working directory.
"""

from __future__ import annotations

import os
import sys
import types
from pathlib import Path

import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytestmark = pytest.mark.unit


@pytest.fixture(scope='module')
def backtest_module(tmp_path_factory):
    """Import the script-style backtester without its heavy import side effects."""
    stubs = {
        'config': types.SimpleNamespace(UPSTOX_CONFIG={}),
        'config_and_utils': types.SimpleNamespace(),
        'config_and_utils.free_indian_apis': types.SimpleNamespace(UpstoxAPI=object),
    }
    saved = {name: sys.modules.get(name) for name in stubs}
    sys.modules.update(stubs)

    cwd = os.getcwd()
    os.chdir(tmp_path_factory.mktemp('backtest_import'))
    try:
        import upstox_trader.backtest_upstox_strategy as module
    finally:
        os.chdir(cwd)
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous
    return module


def _chunk_frame(from_date):
    """Small OHLCV frame for one chunk, starting at the requested date."""
    index = pd.date_range(pd.Timestamp(from_date), periods=3, freq='D')
    return pd.DataFrame(
        {
            'open': [10.0, 11.0, 12.0],
            'high': [11.0, 12.0, 13.0],
            'low': [9.0, 10.0, 11.0],
            'close': [10.5, 11.5, 12.5],
            'volume': [1000, 2000, 3000],
        },
        index=index,
    )


class _RecordingAPI:
    """Records each requested chunk; optionally returns None for some."""

    def __init__(self, events, empty_chunks=()):
        self.events = events
        self.empty_chunks = set(empty_chunks)
        self.calls = 0

    def fetch_historical_data(self, symbol, interval, from_date, to_date):
        self.calls += 1
        self.events.append(('fetch', from_date))
        if self.calls in self.empty_chunks:
            return None
        return _chunk_frame(from_date)


def _run(backtest_module, monkeypatch, days, empty_chunks=()):
    events = []
    api = _RecordingAPI(events, empty_chunks)
    monkeypatch.setattr(
        backtest_module.time, 'sleep', lambda seconds: events.append(('sleep', seconds))
    )
    result = backtest_module.fetch_v2_fallback_data(api, 'TEST', '15min', days)
    return events, api, result


@pytest.mark.parametrize(
    'days,expected_chunks',
    [
        (10, 1),   # 30-day chunks: a short window is one request, zero sleeps
        (40, 2),   # one boundary
        (90, 3),   # two boundaries
    ],
)
def test_v2_fallback_paces_between_chunks_only(backtest_module, monkeypatch, days, expected_chunks):
    events, api, result = _run(backtest_module, monkeypatch, days)

    assert api.calls == expected_chunks
    kinds = [kind for kind, _ in events]
    assert kinds == ['fetch'] + ['sleep', 'fetch'] * (expected_chunks - 1)
    assert [value for kind, value in events if kind == 'sleep'] == [1] * (expected_chunks - 1)

    # The trailing skip must never drop a sleep BETWEEN two requests.
    fetch_positions = [i for i, (kind, _) in enumerate(events) if kind == 'fetch']
    for left, right in zip(fetch_positions, fetch_positions[1:]):
        assert [kind for kind, _ in events[left + 1:right]] == ['sleep']

    assert result is not None and not result.empty


def test_v2_fallback_paces_even_when_a_chunk_returns_no_data(backtest_module, monkeypatch):
    events, api, _ = _run(backtest_module, monkeypatch, 90, empty_chunks={2})

    assert api.calls == 3
    assert [kind for kind, _ in events] == ['fetch', 'sleep', 'fetch', 'sleep', 'fetch']
    assert [value for kind, value in events if kind == 'sleep'] == [1, 1]
