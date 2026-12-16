"""Empty-enabled registry must not resurrect the frozen timeframe fallback.

``enabled_timeframes``/``enabled_timeframe_ids`` return lists (never None);
their only failure signal in ``timeframe_config`` is an exception escaping
``get_configs()``. So a successful empty result is an honest "nothing
enabled" state (payload ``[]`` / valid set empty, hence every timeframe
422s downstream), while an exception (or a defensive None) keeps the
frozen fallback.
"""
import pytest

import api.chart_patterns as cp_api
from chart_patterns import timeframe_config

pytestmark = pytest.mark.unit

_FALLBACK_IDS = [row["id"] for row in cp_api._FALLBACK_TIMEFRAMES]


def _raise():
    raise RuntimeError("registry unavailable")


def test_empty_enabled_timeframes_payload_is_empty(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframes", lambda: [])

    assert cp_api._timeframes_payload() == []


def test_empty_enabled_timeframe_ids_is_empty_set(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframe_ids", lambda: [])

    assert cp_api._valid_timeframe_ids() == set()


def test_raising_enabled_timeframes_keeps_fallback(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframes", _raise)

    assert cp_api._timeframes_payload() == cp_api._FALLBACK_TIMEFRAMES
    assert [row["id"] for row in cp_api._timeframes_payload()] == _FALLBACK_IDS


def test_raising_enabled_timeframe_ids_keeps_fallback(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframe_ids", _raise)

    assert cp_api._valid_timeframe_ids() == set(_FALLBACK_IDS)


def test_none_enabled_timeframes_keeps_fallback(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframes", lambda: None)

    assert [row["id"] for row in cp_api._timeframes_payload()] == _FALLBACK_IDS


def test_none_enabled_timeframe_ids_keeps_fallback(monkeypatch):
    monkeypatch.setattr(timeframe_config, "enabled_timeframe_ids", lambda: None)

    assert cp_api._valid_timeframe_ids() == set(_FALLBACK_IDS)


def test_nonempty_enabled_rows_unchanged(monkeypatch):
    row = {
        "id": "1D", "label": "1D", "minutes": 1440, "native": True,
        "source_tf": None, "max_lookback_days": 730, "min_bars": 60,
        "enabled": True, "sort_order": 8, "custom": False,
    }
    monkeypatch.setattr(timeframe_config, "enabled_timeframes", lambda: [row])
    monkeypatch.setattr(timeframe_config, "enabled_timeframe_ids", lambda: ["1D"])

    assert cp_api._timeframes_payload() == [{
        "id": "1D", "label": "1D", "minutes": 1440, "native": True,
        "source_tf": None, "max_lookback_days": 730, "min_bars": 60,
    }]
    assert cp_api._valid_timeframe_ids() == {"1D"}
