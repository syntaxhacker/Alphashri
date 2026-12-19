"""Registry tests for chart_patterns.timeframes (id aliases included)."""
import pytest

from chart_patterns.timeframes import (
    TIMEFRAME_ALIASES,
    TIMEFRAME_IDS,
    get_timeframe,
    register_timeframe,
    resolve_timeframe_id,
    unregister_timeframe,
)

pytestmark = pytest.mark.unit


def test_60m_alias_resolves_to_the_same_spec_as_1h():
    alias = get_timeframe("60m")
    canonical = get_timeframe("1h")

    assert alias is canonical
    assert alias == canonical
    assert alias.id == "1h"
    assert alias.minutes == 60


def test_1h_still_returns_the_canonical_spec():
    spec = get_timeframe("1h")

    assert spec.id == "1h"
    assert spec.minutes == 60
    assert spec.native is True


def test_alias_is_not_a_registered_ladder_entry():
    assert "60m" not in TIMEFRAME_IDS
    assert TIMEFRAME_ALIASES == {"60m": "1h"}


def test_resolve_timeframe_id_maps_only_the_alias():
    assert resolve_timeframe_id("60m") == "1h"
    assert resolve_timeframe_id("1h") == "1h"
    assert resolve_timeframe_id("15m") == "15m"


@pytest.mark.parametrize("tf_id", ["60", "60min", "1hour", "bogus", "", None])
def test_unknown_ids_still_raise(tf_id):
    with pytest.raises(ValueError, match="Unknown timeframe"):
        get_timeframe(tf_id)


def test_unhashable_id_still_raises_value_error():
    with pytest.raises(ValueError, match="Unknown timeframe"):
        get_timeframe(["60m"])


def test_candle_fetch_path_resolves_60m_to_1h():
    from chart_patterns.candles import _resolve_timeframe

    assert _resolve_timeframe("60m") is get_timeframe("1h")


def test_direct_registration_wins_over_the_alias():
    from chart_patterns.timeframes import TFSpec

    custom = TFSpec("60m", "custom 60m", 60, True, None, 30, 60)
    register_timeframe(custom)
    try:
        assert get_timeframe("60m") is custom
        assert resolve_timeframe_id("60m") == "60m"
    finally:
        unregister_timeframe("60m")

    assert get_timeframe("60m") is get_timeframe("1h")
