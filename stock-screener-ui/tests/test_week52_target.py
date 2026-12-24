import pytest

from backtest.strategies.week52_target import Week52TargetStrategy

pytestmark = pytest.mark.unit


class TestWeek52TargetConfig:
    def test_week52_target_config_validation(self):
        wrapper = Week52TargetStrategy()

        valid_params = {
            'entry_threshold_pct': 2.0,
            'stop_loss_pct': 2.0,
            'trailing_stop_pct': 1.0,
        }
        assert not wrapper.validate_params(valid_params)

        invalid_entry = valid_params.copy()
        invalid_entry['entry_threshold_pct'] = -1.0
        assert any('entry_threshold_pct' in e for e in wrapper.validate_params(invalid_entry))

        invalid_sl = valid_params.copy()
        invalid_sl['stop_loss_pct'] = 0.0
        assert any('stop_loss_pct' in e for e in wrapper.validate_params(invalid_sl))


_NUMERIC_TARGET_PARAMS = [
    p for p in Week52TargetStrategy.get_params() if p.type == 'number'
]


class TestWeek52TargetParamBounds:
    """Every declared get_params() min/max is enforced, inclusively."""

    @pytest.mark.parametrize("spec", _NUMERIC_TARGET_PARAMS, ids=lambda s: s.key)
    def test_below_min_rejected(self, spec):
        errors = Week52TargetStrategy().validate_params({spec.key: spec.min - 1})
        assert any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_TARGET_PARAMS, ids=lambda s: s.key)
    def test_above_max_rejected(self, spec):
        errors = Week52TargetStrategy().validate_params({spec.key: spec.max + 1})
        assert any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_TARGET_PARAMS, ids=lambda s: s.key)
    @pytest.mark.parametrize("bound", ["min", "max"])
    def test_boundaries_accepted(self, spec, bound):
        errors = Week52TargetStrategy().validate_params({spec.key: getattr(spec, bound)})
        assert not any(spec.key in e for e in errors), errors

    @pytest.mark.parametrize("spec", _NUMERIC_TARGET_PARAMS, ids=lambda s: s.key)
    @pytest.mark.parametrize("bad", ["abc", True, None, [1.0]])
    def test_non_numeric_rejected_cleanly(self, spec, bad):
        errors = Week52TargetStrategy().validate_params({spec.key: bad})
        assert any(spec.key in e for e in errors), errors
        assert all("not supported" not in e and "'<='" not in e for e in errors), errors

    def test_numeric_strings_are_coerced(self):
        errors = Week52TargetStrategy().validate_params({
            'entry_threshold_pct': '2.5',
            'stop_loss_pct': '2',
            'trailing_stop_pct': '1.5',
            'max_holding_days': '15',
            'cooldown_days': '7',
            'trade_size': '100',
        })
        assert errors == []

    def test_audit_stop_loss_above_declared_max_rejected(self):
        # Audit evidence: 10 was accepted although get_params() declares max 5.
        errors = Week52TargetStrategy().validate_params({'stop_loss_pct': 10})
        assert errors
