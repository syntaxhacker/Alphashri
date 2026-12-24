"""
Unit tests for the 52-Week High Chaser Strategy wrapper.

Tests cover validation of the declared params (bounds, coercion, SL < TP).
Trade logic is pinned through the candle adapter parity goldens.
"""

import pytest

from backtest.strategies.week52_chaser import Week52ChaserStrategy

pytestmark = pytest.mark.unit


class TestWeek52ChaserConfig:
    def test_config_validation_sl_less_than_tp(self):
        wrapper = Week52ChaserStrategy()

        valid = {"stop_loss_pct": 3.0, "take_profit_pct": 10.0, "entry_threshold_pct": 2.0}
        assert wrapper.validate_params(valid) == []

        invalid = {"stop_loss_pct": 10.0, "take_profit_pct": 5.0, "entry_threshold_pct": 2.0}
        errors = wrapper.validate_params(invalid)
        assert any("Stop Loss" in e for e in errors)

    def test_config_validation_negative_threshold(self):
        wrapper = Week52ChaserStrategy()
        errors = wrapper.validate_params({
            "stop_loss_pct": 3.0, "take_profit_pct": 10.0,
            "entry_threshold_pct": -1.0,
        })
        assert any("Entry Threshold" in e for e in errors)


_NUMERIC_CHASER_PARAMS = [
    p for p in Week52ChaserStrategy.get_params() if p.type == 'number'
]


class TestWeek52ChaserParamBounds:
    """Every declared get_params() min/max is enforced, inclusively."""

    @pytest.mark.parametrize("spec", _NUMERIC_CHASER_PARAMS, ids=lambda s: s.key)
    def test_below_min_rejected(self, spec):
        errors = Week52ChaserStrategy().validate_params({spec.key: spec.min - 1})
        assert any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_CHASER_PARAMS, ids=lambda s: s.key)
    def test_above_max_rejected(self, spec):
        errors = Week52ChaserStrategy().validate_params({spec.key: spec.max + 1})
        assert any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_CHASER_PARAMS, ids=lambda s: s.key)
    @pytest.mark.parametrize("bound", ["min", "max"])
    def test_boundaries_accepted(self, spec, bound):
        # A TP/SL boundary can still trip the SL<TP cross-field rule; only the
        # probed param's own bounds error must be absent.
        errors = Week52ChaserStrategy().validate_params({spec.key: getattr(spec, bound)})
        assert not any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_CHASER_PARAMS, ids=lambda s: s.key)
    @pytest.mark.parametrize("bad", ["abc", True, None, [1.0]])
    def test_non_numeric_rejected_cleanly(self, spec, bad):
        errors = Week52ChaserStrategy().validate_params({spec.key: bad})
        assert any(spec.key in e for e in errors), errors
        assert all("not supported" not in e and "'<='" not in e for e in errors), errors

    def test_numeric_strings_are_coerced(self):
        errors = Week52ChaserStrategy().validate_params({
            'entry_threshold_pct': '2.5',
            'stop_loss_pct': '2',
            'take_profit_pct': '3',
            'trailing_stop_pct': '2',
            'trailing_activation_pct': '3',
            'max_holding_days': '30',
            'cooldown_days': '30',
            'trade_size': '100',
        })
        assert errors == []

    def test_audit_entry_threshold_above_declared_max_rejected(self):
        # Audit evidence: 99 was accepted (and echoed in config) although max is 10.
        errors = Week52ChaserStrategy().validate_params({'entry_threshold_pct': 99})
        assert errors
