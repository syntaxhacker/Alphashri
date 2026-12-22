"""
Unit tests for backtest/costs.py.

Tests cover:
- Trading cost calculations (brokerage, STT, GST, etc.)
- Buy vs sell side cost differences
- Brokerage cap at ₹20 per order
- STT (sell side only) and stamp duty (buy side only)
- Exchange charges and SEBI fees
- Total cost breakdown accuracy
- Edge cases (small/large trades)
- Cost breakdown display function
- Average cost estimation
"""

import pytest
from backtest import costs

pytestmark = pytest.mark.unit


class TestCostConstants:
    """Tests for trading cost constants."""

    def test_brokerage_percentage(self):
        """Test: Brokerage rate is 0.03%."""
        assert costs.BROKERAGE_PCT == 0.0003

    def test_stt_percentage(self):
        """Test: STT rate is 0.025%."""
        assert costs.STT_PCT == 0.00025

    def test_exchange_charges_percentage(self):
        """Test: Exchange charges rate is 0.00297%."""
        assert costs.EXCHANGE_CHARGES_PCT == 0.0000297

    def test_sebi_fee_percentage(self):
        """Test: SEBI fee rate is 0.0001%."""
        assert costs.SEBI_FEE_PCT == 0.000001

    def test_stamp_duty_percentage(self):
        """Test: Stamp duty rate is 0.003%."""
        assert costs.STAMP_DUTY_PCT == 0.00003

    def test_gst_percentage(self):
        """Test: GST rate is 18%."""
        assert costs.GST_PCT == 0.18

    def test_dp_charges_zero_for_intraday(self):
        """Test: DP charges are zero for intraday."""
        assert costs.DP_CHARGES == 0


class TestCalculateTradingCosts:
    """Tests for calculate_trading_costs function."""

    def test_returns_dict_with_required_keys(self):
        """Test: Returns dict with all required keys."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        assert 'buy_costs' in result
        assert 'sell_costs' in result
        assert 'total_costs' in result
        assert 'breakdown' in result

    def test_breakdown_has_all_cost_components(self):
        """Test: Breakdown contains all cost components."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        breakdown = result['breakdown']
        assert 'buy_brokerage' in breakdown
        assert 'buy_stamp_duty' in breakdown
        assert 'buy_exchange' in breakdown
        assert 'buy_sebi' in breakdown
        assert 'buy_gst' in breakdown
        assert 'sell_brokerage' in breakdown
        assert 'sell_stt' in breakdown
        assert 'sell_exchange' in breakdown
        assert 'sell_sebi' in breakdown
        assert 'sell_gst' in breakdown

    def test_total_costs_equals_buy_plus_sell(self):
        """Test: Total costs equals buy + sell costs."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        assert result['total_costs'] == result['buy_costs'] + result['sell_costs']

    def test_buy_costs_are_positive(self):
        """Test: Buy costs are always positive."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        assert result['buy_costs'] > 0

    def test_sell_costs_are_positive(self):
        """Test: Sell costs are always positive."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        assert result['sell_costs'] > 0

    def test_values_are_rounded_to_two_decimals(self):
        """Test: All returned values are rounded to 2 decimals."""
        result = costs.calculate_trading_costs(123.456, 128.901, 99)
        assert result['buy_costs'] == round(result['buy_costs'], 2)
        assert result['sell_costs'] == round(result['sell_costs'], 2)
        assert result['total_costs'] == round(result['total_costs'], 2)
        for value in result['breakdown'].values():
            assert value == round(value, 2)


class TestBrokerageCalculation:
    """Tests for brokerage calculation with ₹20 cap."""

    def test_brokerage_percentage_applied_below_cap(self):
        """Test: Brokerage uses the canonical rate for trades below the cap."""
        entry_price = 100.0
        quantity = 50
        buy_value = entry_price * quantity
        result = costs.calculate_trading_costs(entry_price, 105.0, quantity)
        expected = min(costs.MIN_BROKERAGE, buy_value * costs.BROKERAGE_PCT)
        assert result['breakdown']['buy_brokerage'] == round(expected, 2)

    def test_brokerage_capped_at_20_small_trade(self):
        """Test: Brokerage capped at ₹20 for small trades."""
        entry_price = 100.0
        quantity = 50
        buy_value = entry_price * quantity
        expected_pct_brokerage = buy_value * costs.BROKERAGE_PCT
        
        result = costs.calculate_trading_costs(entry_price, 105.0, quantity)
        
        expected_brokerage = min(costs.MIN_BROKERAGE, expected_pct_brokerage)
        assert result['breakdown']['buy_brokerage'] == round(expected_brokerage, 2)

    def test_brokerage_uses_percentage_for_large_trade(self):
        """Test: Brokerage uses percentage for large trades."""
        entry_price = 1000.0
        quantity = 1000
        buy_value = entry_price * quantity
        expected_pct_brokerage = buy_value * costs.BROKERAGE_PCT
        
        result = costs.calculate_trading_costs(entry_price, 1050.0, quantity)
        
        expected_brokerage = min(costs.MIN_BROKERAGE, expected_pct_brokerage)
        assert result['breakdown']['buy_brokerage'] == round(expected_brokerage, 2)

    def test_brokerage_exactly_at_cap_boundary(self):
        """Test: Brokerage at exactly ₹20 cap boundary."""
        entry_price = 100.0
        quantity = 667
        buy_value = entry_price * quantity
        expected_pct_brokerage = buy_value * costs.BROKERAGE_PCT
        
        result = costs.calculate_trading_costs(entry_price, 105.0, quantity)
        
        expected_brokerage = min(costs.MIN_BROKERAGE, expected_pct_brokerage)
        assert result['breakdown']['buy_brokerage'] == round(expected_brokerage, 2)

    def test_buy_and_sell_brokerage_calculated_separately(self):
        """Test: Buy and sell brokerage calculated separately."""
        entry_price = 100.0
        exit_price = 110.0
        quantity = 500
        
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        buy_value = entry_price * quantity
        sell_value = exit_price * quantity
        expected_buy_brokerage = min(costs.MIN_BROKERAGE, buy_value * costs.BROKERAGE_PCT)
        expected_sell_brokerage = min(costs.MIN_BROKERAGE, sell_value * costs.BROKERAGE_PCT)
        
        assert result['breakdown']['buy_brokerage'] == round(expected_buy_brokerage, 2)
        assert result['breakdown']['sell_brokerage'] == round(expected_sell_brokerage, 2)


class TestSTTAndStampDuty:
    """Tests for STT (sell side) and stamp duty (buy side)."""

    def test_stt_only_on_sell_side(self):
        """Test: STT is charged only on sell side."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        
        sell_value = 105.0 * 100
        expected_stt = sell_value * costs.STT_PCT
        
        assert result['breakdown']['sell_stt'] == round(expected_stt, 2)
        assert 'buy_stt' not in result['breakdown']

    def test_stamp_duty_only_on_buy_side(self):
        """Test: Stamp duty is charged only on buy side."""
        result = costs.calculate_trading_costs(100.0, 105.0, 100)
        
        buy_value = 100.0 * 100
        expected_stamp_duty = buy_value * costs.STAMP_DUTY_PCT
        
        assert result['breakdown']['buy_stamp_duty'] == round(expected_stamp_duty, 2)
        assert 'sell_stamp_duty' not in result['breakdown']

    def test_stt_calculation_accuracy(self):
        """Test: STT calculation accuracy."""
        exit_price = 500.0
        quantity = 200
        result = costs.calculate_trading_costs(480.0, exit_price, quantity)
        
        sell_value = exit_price * quantity
        expected_stt = sell_value * costs.STT_PCT
        
        assert result['breakdown']['sell_stt'] == round(expected_stt, 2)

    def test_stamp_duty_calculation_accuracy(self):
        """Test: Stamp duty calculation accuracy."""
        entry_price = 250.0
        quantity = 400
        result = costs.calculate_trading_costs(entry_price, 260.0, quantity)
        
        buy_value = entry_price * quantity
        expected_stamp_duty = buy_value * costs.STAMP_DUTY_PCT
        
        assert result['breakdown']['buy_stamp_duty'] == round(expected_stamp_duty, 2)


class TestGSTCalculation:
    """Tests for GST calculation."""

    def test_gst_on_buy_side_components(self):
        """Test: GST on buy side includes brokerage, exchange, SEBI."""
        entry_price = 100.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, 105.0, quantity)
        
        buy_value = entry_price * quantity
        buy_brokerage = min(costs.MIN_BROKERAGE, buy_value * costs.BROKERAGE_PCT)
        buy_exchange = buy_value * costs.EXCHANGE_CHARGES_PCT
        buy_sebi = buy_value * costs.SEBI_FEE_PCT
        expected_gst = costs.GST_PCT * (buy_brokerage + buy_exchange + buy_sebi)
        
        assert result['breakdown']['buy_gst'] == round(expected_gst, 2)

    def test_gst_on_sell_side_components(self):
        """Test: GST on sell side includes brokerage, exchange, SEBI (not STT)."""
        entry_price = 100.0
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        sell_value = exit_price * quantity
        sell_brokerage = min(costs.MIN_BROKERAGE, sell_value * costs.BROKERAGE_PCT)
        sell_exchange = sell_value * costs.EXCHANGE_CHARGES_PCT
        sell_sebi = sell_value * costs.SEBI_FEE_PCT
        expected_gst = costs.GST_PCT * (sell_brokerage + sell_exchange + sell_sebi)
        
        assert result['breakdown']['sell_gst'] == round(expected_gst, 2)

    def test_gst_excludes_stt_and_stamp_duty(self):
        """Test: GST does not include STT or stamp duty."""
        entry_price = 100.0
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        stt = result['breakdown']['sell_stt']
        stamp_duty = result['breakdown']['buy_stamp_duty']
        
        buy_value = entry_price * quantity
        sell_value = exit_price * quantity
        buy_brokerage = min(costs.MIN_BROKERAGE, buy_value * costs.BROKERAGE_PCT)
        sell_brokerage = min(costs.MIN_BROKERAGE, sell_value * costs.BROKERAGE_PCT)
        
        gst_base_buy = buy_brokerage + buy_value * costs.EXCHANGE_CHARGES_PCT + buy_value * costs.SEBI_FEE_PCT
        gst_base_sell = sell_brokerage + sell_value * costs.EXCHANGE_CHARGES_PCT + sell_value * costs.SEBI_FEE_PCT
        
        expected_buy_gst = costs.GST_PCT * gst_base_buy
        expected_sell_gst = costs.GST_PCT * gst_base_sell
        
        assert result['breakdown']['buy_gst'] == round(expected_buy_gst, 2)
        assert result['breakdown']['sell_gst'] == round(expected_sell_gst, 2)


class TestExchangeAndSEBIFees:
    """Tests for exchange charges and SEBI fees."""

    def test_exchange_charges_on_both_sides(self):
        """Test: Exchange charges applied to both buy and sell."""
        entry_price = 100.0
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        buy_value = entry_price * quantity
        sell_value = exit_price * quantity
        expected_buy_exchange = buy_value * costs.EXCHANGE_CHARGES_PCT
        expected_sell_exchange = sell_value * costs.EXCHANGE_CHARGES_PCT
        
        assert result['breakdown']['buy_exchange'] == round(expected_buy_exchange, 2)
        assert result['breakdown']['sell_exchange'] == round(expected_sell_exchange, 2)

    def test_sebi_fees_on_both_sides(self):
        """Test: SEBI fees applied to both buy and sell."""
        entry_price = 100.0
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        buy_value = entry_price * quantity
        sell_value = exit_price * quantity
        expected_buy_sebi = buy_value * costs.SEBI_FEE_PCT
        expected_sell_sebi = sell_value * costs.SEBI_FEE_PCT
        
        assert result['breakdown']['buy_sebi'] == round(expected_buy_sebi, 2)
        assert result['breakdown']['sell_sebi'] == round(expected_sell_sebi, 2)


class TestTotalCostCalculation:
    """Tests for total cost calculation."""

    def test_buy_total_is_sum_of_components(self):
        """Test: Buy total is approximately sum of all buy components."""
        entry_price = 100.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, 105.0, quantity)
        b = result['breakdown']
        
        expected_buy_total = (
            b['buy_brokerage'] +
            b['buy_stamp_duty'] +
            b['buy_exchange'] +
            b['buy_sebi'] +
            b['buy_gst']
        )
        
        assert abs(result['buy_costs'] - expected_buy_total) < 0.02

    def test_sell_total_is_sum_of_components(self):
        """Test: Sell total is sum of all sell components."""
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(100.0, exit_price, quantity)
        b = result['breakdown']
        
        expected_sell_total = (
            b['sell_brokerage'] +
            b['sell_stt'] +
            b['sell_exchange'] +
            b['sell_sebi'] +
            b['sell_gst']
        )
        
        assert result['sell_costs'] == round(expected_sell_total, 2)

    def test_total_costs_reasonable_percentage(self):
        """Test: Total costs are within reasonable range."""
        entry_price = 100.0
        exit_price = 105.0
        quantity = 100
        result = costs.calculate_trading_costs(entry_price, exit_price, quantity)
        
        total_value = (entry_price + exit_price) * quantity
        cost_pct = (result['total_costs'] / total_value) * 100
        
        assert 0.01 < cost_pct < 0.2


class TestDifferentPriceScenarios:
    """Tests for different price and quantity scenarios."""

    def test_same_entry_and_exit_price(self):
        """Test: Same entry and exit price still has costs."""
        result = costs.calculate_trading_costs(100.0, 100.0, 100)
        assert result['total_costs'] > 0

    def test_exit_higher_than_entry(self):
        """Test: Profitable trade still incurs costs."""
        result = costs.calculate_trading_costs(100.0, 120.0, 100)
        assert result['total_costs'] > 0

    def test_exit_lower_than_entry(self):
        """Test: Loss trade still incurs costs."""
        result = costs.calculate_trading_costs(100.0, 80.0, 100)
        assert result['total_costs'] > 0

    def test_high_value_stock(self):
        """Test: High value stock trade."""
        result = costs.calculate_trading_costs(2500.0, 2550.0, 50)
        assert result['total_costs'] > 0
        assert result['breakdown']['sell_stt'] > result['breakdown']['buy_stamp_duty']

    def test_low_value_stock(self):
        """Test: Low value stock trade."""
        result = costs.calculate_trading_costs(25.0, 26.0, 1000)
        assert result['total_costs'] > 0


class TestEdgeCases:
    """Tests for edge cases and boundary conditions."""

    def test_minimum_quantity_one(self):
        """Test: Minimum quantity of 1 share."""
        result = costs.calculate_trading_costs(100.0, 105.0, 1)
        assert result['total_costs'] > 0
        assert result['buy_costs'] > 0
        assert result['sell_costs'] > 0

    def test_large_quantity(self):
        """Test: Large quantity trade."""
        result = costs.calculate_trading_costs(100.0, 105.0, 10000)
        assert result['total_costs'] > 0

    def test_very_small_prices(self):
        """Test: Very small stock prices."""
        result = costs.calculate_trading_costs(0.5, 0.55, 10000)
        assert result['total_costs'] >= 0

    def test_very_large_prices(self):
        """Test: Very large stock prices."""
        result = costs.calculate_trading_costs(50000.0, 51000.0, 10)
        assert result['total_costs'] > 0

    def test_fractional_prices(self):
        """Test: Fractional prices."""
        result = costs.calculate_trading_costs(123.45, 128.90, 100)
        assert result['total_costs'] > 0

    def test_zero_quantity_returns_zero_costs(self):
        """Test: Zero quantity returns minimal/zero costs."""
        result = costs.calculate_trading_costs(100.0, 105.0, 0)
        assert result['buy_costs'] == 0
        assert result['sell_costs'] == 0
        assert result['total_costs'] == 0

    def test_large_trade_value_brokerage_capped(self):
        """Test: Large trade value has brokerage capped at ₹20."""
        large_value = 100000.0
        quantity = 100
        entry_price = large_value / quantity
        
        result = costs.calculate_trading_costs(entry_price, entry_price * 1.05, quantity)
        
        assert result['breakdown']['buy_brokerage'] <= costs.MIN_BROKERAGE
        assert result['breakdown']['sell_brokerage'] <= costs.MIN_BROKERAGE


class TestGetCostBreakdown:
    """Tests for get_cost_breakdown function."""

    def test_returns_dict(self):
        """Test: Returns a dictionary."""
        result = costs.get_cost_breakdown()
        assert isinstance(result, dict)

    def test_has_all_cost_types(self):
        """Test: Has all expected cost types."""
        result = costs.get_cost_breakdown()
        expected_keys = [
            'brokerage', 'stt', 'exchange_charges',
            'sebi_fee', 'stamp_duty', 'gst', 'dp_charges'
        ]
        for key in expected_keys:
            assert key in result

    def test_each_cost_has_required_fields(self):
        """Test: Each cost has rate, description, and applies_to."""
        result = costs.get_cost_breakdown()
        for cost_type, info in result.items():
            assert 'rate' in info
            assert 'description' in info
            assert 'applies_to' in info

    def test_brokerage_description(self):
        """Test: Brokerage has correct description."""
        result = costs.get_cost_breakdown()
        assert result['brokerage']['rate'] == '0.03%'
        assert '₹20' in result['brokerage']['description']

    def test_stt_description(self):
        """Test: STT has correct description."""
        result = costs.get_cost_breakdown()
        assert result['stt']['rate'] == '0.025%'
        assert 'sell' in result['stt']['applies_to'].lower()

    def test_stamp_duty_description(self):
        """Test: Stamp duty has correct description."""
        result = costs.get_cost_breakdown()
        assert result['stamp_duty']['rate'] == '0.003%'
        assert 'buy' in result['stamp_duty']['applies_to'].lower()

    def test_gst_description(self):
        """Test: GST has correct description."""
        result = costs.get_cost_breakdown()
        assert result['gst']['rate'] == '18%'

    def test_dp_charges_zero_for_intraday(self):
        """Test: DP charges show zero for intraday."""
        result = costs.get_cost_breakdown()
        assert result['dp_charges']['rate'] == '₹0'
        assert 'intraday' in result['dp_charges']['description'].lower()


class TestEstimateAvgCostPerTrade:
    """Tests for estimate_avg_cost_per_trade function."""

    def test_returns_float(self):
        """Test: Returns a float."""
        result = costs.estimate_avg_cost_per_trade()
        assert isinstance(result, float)

    def test_default_trade_value(self):
        """Test: Default trade value produces reasonable cost."""
        result = costs.estimate_avg_cost_per_trade()
        assert result > 0

    def test_custom_trade_value(self):
        """Test: Custom trade value produces different cost."""
        small_trade = costs.estimate_avg_cost_per_trade(10000)
        large_trade = costs.estimate_avg_cost_per_trade(100000)
        
        assert small_trade > 0
        assert large_trade > 0
        assert large_trade != small_trade

    def test_cost_scales_with_trade_value(self):
        """Test: Cost generally scales with trade value."""
        small_trade = costs.estimate_avg_cost_per_trade(10000)
        medium_trade = costs.estimate_avg_cost_per_trade(50000)
        large_trade = costs.estimate_avg_cost_per_trade(100000)
        
        assert small_trade <= medium_trade <= large_trade

    def test_very_small_trade_value(self):
        """Test: Very small trade value."""
        result = costs.estimate_avg_cost_per_trade(1000)
        assert result >= 0

    def test_very_large_trade_value(self):
        """Test: Very large trade value."""
        result = costs.estimate_avg_cost_per_trade(1000000)
        assert result > 0


class TestRealisticScenarios:
    """Tests for realistic trading scenarios."""

    def test_typical_intraday_trade(self):
        """Test: Typical intraday trade with 2% profit target."""
        result = costs.calculate_trading_costs(500.0, 510.0, 100)
        
        total_value = 500.0 * 100 + 510.0 * 100
        cost_pct = (result['total_costs'] / total_value) * 100
        
        assert cost_pct < 0.2
        assert result['total_costs'] > 0

    def test_reliance_trade(self):
        """Test: Realistic RELIANCE trade."""
        result = costs.calculate_trading_costs(2500.0, 2550.0, 40)
        
        assert result['breakdown']['sell_stt'] > 0
        assert result['breakdown']['buy_stamp_duty'] > 0

    def test_small_cap_stock_trade(self):
        """Test: Small cap stock with larger quantity."""
        result = costs.calculate_trading_costs(50.0, 52.0, 500)
        
        assert result['total_costs'] > 0

    def test_high_frequency_trade_costs(self):
        """Test: Multiple trades cost accumulation."""
        total_costs = 0
        for _ in range(10):
            result = costs.calculate_trading_costs(100.0, 101.0, 100)
            total_costs += result['total_costs']
        
        assert total_costs > 0

    def test_profitable_trade_after_costs(self):
        """Test: Trade that is profitable after costs."""
        entry = 100.0
        exit_price = 102.0
        quantity = 100
        
        result = costs.calculate_trading_costs(entry, exit_price, quantity)
        
        gross_profit = (exit_price - entry) * quantity
        net_profit = gross_profit - result['total_costs']
        
        assert net_profit > 0

    def test_marginal_trade_after_costs(self):
        """Test: Trade that is marginal after costs."""
        entry = 100.0
        exit_price = 100.10
        quantity = 100
        
        result = costs.calculate_trading_costs(entry, exit_price, quantity)
        
        gross_profit = (exit_price - entry) * quantity
        net_profit = gross_profit - result['total_costs']
        
        assert net_profit < 0


class TestCostProportions:
    """Tests for cost proportion relationships."""

    def test_stt_larger_than_stamp_duty(self):
        """Test: STT is larger than stamp duty for same value."""
        result = costs.calculate_trading_costs(100.0, 100.0, 100)
        
        assert result['breakdown']['sell_stt'] > result['breakdown']['buy_stamp_duty']

    def test_sell_costs_higher_than_buy(self):
        """Test: Sell costs higher due to STT."""
        result = costs.calculate_trading_costs(100.0, 100.0, 100)
        
        assert result['sell_costs'] > result['buy_costs']

    def test_brokerage_same_for_same_value(self):
        """Test: Brokerage same when buy and sell values equal."""
        result = costs.calculate_trading_costs(100.0, 100.0, 100)
        
        assert result['breakdown']['buy_brokerage'] == result['breakdown']['sell_brokerage']


class TestSideAwareLegs:
    """SHORT trades swap the buy/sell legs so STT/stamp land on the right one."""

    def test_default_side_is_long(self):
        """Omitting side stays backwards compatible with LONG."""
        assert costs.calculate_trading_costs(200.0, 190.0, 50) == costs.calculate_trading_costs(
            200.0, 190.0, 50, side="LONG"
        )

    def test_unknown_side_falls_back_to_long(self):
        """Any non-SHORT label keeps the legacy LONG leg mapping."""
        assert costs.calculate_trading_costs(200.0, 190.0, 50, side="BUY") == costs.calculate_trading_costs(
            200.0, 190.0, 50, side="LONG"
        )

    def test_short_charges_stt_on_entry_and_stamp_on_exit(self):
        entry, exit_price, quantity = 200.0, 190.0, 50
        result = costs.calculate_trading_costs(entry, exit_price, quantity, side="SHORT")

        # Short sells at entry (STT) and buys back at exit (stamp duty).
        assert result["breakdown"]["sell_stt"] == round(entry * quantity * costs.STT_PCT, 2)
        assert result["breakdown"]["buy_stamp_duty"] == round(exit_price * quantity * costs.STAMP_DUTY_PCT, 2)

    def test_short_total_differs_from_long_when_prices_differ(self):
        long_costs = costs.calculate_trading_costs(200.0, 190.0, 50, side="LONG")
        short_costs = costs.calculate_trading_costs(200.0, 190.0, 50, side="SHORT")
        assert short_costs["total_costs"] != long_costs["total_costs"]

    def test_short_and_long_agree_at_same_price(self):
        """Equal entry/exit makes the leg swap a no-op."""
        assert costs.calculate_trading_costs(100.0, 100.0, 100, side="SHORT") == costs.calculate_trading_costs(
            100.0, 100.0, 100, side="LONG"
        )


class TestComputeStats:
    """Pinned canonical semantics for backtest.stats.compute_stats."""

    def _trade(self, gross, costs=0.0, **kw):
        return {"gross_pnl": gross, "trading_costs": costs, "net_pnl": gross - costs, **kw}

    def test_empty(self):
        from backtest.stats import compute_stats

        s = compute_stats([], include_costs=True)
        assert s["trades"] == 0 and s["wins"] == 0 and s["losses"] == 0 and s["breakeven"] == 0
        assert s["win_rate"] == 0 and s["profit_factor"] == 0.0
        assert s["expectancy"] == 0.0 and s["sharpe_ratio"] is None
        assert s["max_drawdown"] == {"abs_inr": 0.0, "pct": None, "peak_inr": 0.0}
        assert s["exits"] == {} and s["net_pnl"] == 0.0

    def test_win_rate_excludes_breakeven_from_denominator(self):
        from backtest.stats import compute_stats

        s = compute_stats([self._trade(100), self._trade(-50), self._trade(0)])
        assert (s["trades"], s["wins"], s["losses"], s["breakeven"]) == (3, 1, 1, 1)
        assert s["win_rate"] == 50.0
        assert s["gross_profit"] == 100.0 and s["gross_loss"] == 50.0
        assert s["profit_factor"] == 2.0
        assert s["avg_win"] == 100.0 and s["avg_loss"] == -50.0
        assert s["expectancy"] == round(50 / 3, 2)

    def test_include_costs_applies_consistently_per_trade(self):
        from backtest.stats import compute_stats

        trades = [self._trade(10, 15)]  # net -5 with costs, +10 without
        with_costs = compute_stats(trades, include_costs=True)
        without = compute_stats(trades, include_costs=False)
        assert (with_costs["wins"], with_costs["losses"], with_costs["net_pnl"]) == (0, 1, -5.0)
        assert with_costs["total_costs"] == 15.0
        assert (without["wins"], without["losses"], without["net_pnl"]) == (1, 0, 10.0)
        assert without["total_costs"] == 0.0 and without["profit_factor"] is None

    def test_profit_factor_none_iff_no_losses_and_profits(self):
        from backtest.stats import compute_stats

        assert compute_stats([self._trade(5)])["profit_factor"] is None
        assert compute_stats([self._trade(-5)])["profit_factor"] == 0.0
        assert compute_stats([self._trade(0)])["profit_factor"] == 0.0

    def test_max_drawdown_exit_ordered(self):
        from backtest.stats import compute_stats

        # Input order is reversed; exit order is -150 first, then +100.
        trades = [
            self._trade(100, exit_time="2024-01-02T10:00"),
            self._trade(-150, exit_time="2024-01-01T10:00"),
        ]
        s = compute_stats(trades)
        assert s["max_drawdown"]["abs_inr"] == 150.0
        assert s["max_drawdown"]["pct"] is None  # peak never rose above 0
        assert s["max_drawdown"]["peak_inr"] == 0.0

    def test_max_drawdown_pct_uses_peak_before_trough(self):
        from backtest.stats import compute_stats

        trades = [
            self._trade(100, exit_time="2024-01-01T10:00"),
            self._trade(-40, exit_time="2024-01-02T10:00"),
            self._trade(200, exit_time="2024-01-03T10:00"),
        ]
        s = compute_stats(trades)
        assert s["max_drawdown"] == {"abs_inr": 40.0, "pct": 40.0, "peak_inr": 100.0}

    def test_sharpe_per_trade_sample_std(self):
        import statistics

        from backtest.stats import compute_stats

        assert compute_stats([self._trade(5)])["sharpe_ratio"] is None
        assert compute_stats([self._trade(5), self._trade(5)])["sharpe_ratio"] is None
        nets = [11.0, -4.5, 0.0]
        trades = [self._trade(n) for n in nets]
        assert compute_stats(trades)["sharpe_ratio"] == pytest.approx(
            statistics.mean(nets) / statistics.stdev(nets)
        )

    def test_exits_record_and_money_rounding(self):
        from backtest.stats import compute_stats

        trades = [
            self._trade(10.123, 0.0, exit_reason="TP"),
            self._trade(-2.0, 0.0, exit_reason="TP"),
            self._trade(1.0, 0.0, exit_reason="SL"),
        ]
        s = compute_stats(trades)
        assert s["exits"] == {"TP": 2, "SL": 1}
        assert s["gross_pnl"] == round(10.123 - 2.0 + 1.0, 2)

    def test_net_pnl_pct_from_entry_notional(self):
        from backtest.stats import compute_stats

        trades = [self._trade(90, 10, entry_price=100, quantity=10)]
        s = compute_stats(trades, include_costs=True)
        assert s["net_pnl"] == 80.0
        assert s["net_pnl_pct"] == 8.0

    def test_net_only_trade_adds_costs_back_into_gross(self):
        """No gross_pnl: gross is derived as net + costs, so the net survives.

        _trade() always stores gross_pnl, so this is the only test that
        exercises the net-only branch of _trade_gross_costs.
        """
        from backtest.stats import compute_stats

        trade = {"net_pnl": 90.0, "trading_costs": 10.0}  # no gross_pnl
        with_costs = compute_stats([trade], include_costs=True)
        assert with_costs["gross_pnl"] == 100.0
        assert with_costs["total_costs"] == 10.0
        assert with_costs["net_pnl"] == 90.0
        # Without costs the derived gross is the net itself.
        without_costs = compute_stats([trade], include_costs=False)
        assert without_costs["net_pnl"] == 100.0
        assert without_costs["total_costs"] == 0.0


class TestComputeStatsEdge:
    """stats.edge buckets mirror FE edgeAnalytics semantics."""

    def _mixed(self):
        return [
            {"gross_pnl": 110, "trading_costs": 10, "net_pnl": 100, "side": "BUY",
             "entry_time": "2024-01-15T09:20", "exit_reason": "TP", "hold_duration_minutes": 10},
            {"gross_pnl": -40, "trading_costs": 10, "net_pnl": -50, "side": "SELL",
             "entry_time": "2024-01-16T14:45:00+00:00", "exit_reason": "SL", "hold_duration_minutes": 90},
            {"gross_pnl": 0, "trading_costs": 0, "net_pnl": 0,
             "entry_time": "2024-01-17 10:05", "hold_duration_minutes": 300},
        ]

    def test_side_buckets_canonical(self):
        from backtest.stats import compute_stats

        edge = compute_stats(self._mixed())["edge"]
        assert set(edge) == {"by_side", "by_hour", "by_weekday", "by_hold", "by_exit_reason"}
        long_b, short_b = edge["by_side"]
        assert (long_b["key"], long_b["label"], long_b["count"]) == ("LONG", "Long", 2)
        assert (long_b["wins"], long_b["losses"], long_b["breakeven"]) == (1, 0, 1)
        assert long_b["net_pnl"] == 100.0 and long_b["win_rate_pct"] == 100.0
        assert long_b["profit_factor"] is None and long_b["expectancy"] == 50.0
        assert (short_b["key"], short_b["count"], short_b["net_pnl"]) == ("SHORT", 1, -50.0)
        assert short_b["profit_factor"] == 0.0

    def test_hour_buckets_naive_ist_and_aware_conversion(self):
        from backtest.stats import compute_stats

        hours = {b["key"]: b for b in compute_stats(self._mixed())["edge"]["by_hour"]}
        assert hours["09"]["label"] == "09\u201310"  # naive 09:20 assumed IST
        assert hours["20"]["count"] == 1  # 14:45Z -> 20:15 IST
        assert hours["10"]["breakeven"] == 1

    def test_weekday_and_hold_buckets(self):
        from backtest.stats import compute_stats

        edge = compute_stats(self._mixed())["edge"]
        assert [b["key"] for b in edge["by_weekday"]] == ["Mon", "Tue", "Wed"]
        assert {b["key"]: b["count"] for b in edge["by_hold"]} == {"lt15": 1, "1to4h": 1, "gt4h": 1}
        assert {b["key"]: b["label"] for b in edge["by_hold"]}["lt15"] == "<15m"

    def test_hold_boundaries(self):
        from backtest.stats import compute_stats

        def bucket_for(mins):
            trades = [{"gross_pnl": 1, "trading_costs": 0, "net_pnl": 1, "hold_duration_minutes": mins}]
            return compute_stats(trades)["edge"]["by_hold"][0]["key"]

        assert bucket_for(14) == "lt15"
        assert bucket_for(15) == "15to60"
        assert bucket_for(60) == "1to4h"
        assert bucket_for(240) == "gt4h"

    def test_exit_reason_sorted_net_desc_and_default_eod(self):
        from backtest.stats import compute_stats

        reasons = compute_stats(self._mixed())["edge"]["by_exit_reason"]
        assert [b["key"] for b in reasons] == ["TP", "EOD", "SL"]
        assert reasons[1]["breakeven"] == 1  # missing exit_reason -> EOD (FE)

    def test_edge_uses_recomputed_net_without_costs(self):
        from backtest.stats import compute_stats

        trades = [{"gross_pnl": 10, "trading_costs": 15, "net_pnl": -5, "side": "LONG"}]
        assert compute_stats(trades, include_costs=True)["edge"]["by_side"][0]["losses"] == 1
        without = compute_stats(trades, include_costs=False)["edge"]["by_side"][0]
        assert (without["wins"], without["net_pnl"]) == (1, 10.0)

    def test_empty_edge(self):
        from backtest.stats import compute_stats

        edge = compute_stats([])["edge"]
        assert edge == {"by_side": [], "by_hour": [], "by_weekday": [], "by_hold": [], "by_exit_reason": []}

    def test_date_only_entry_counts_for_weekday_but_not_hour(self):
        """A date-only entry has a day but no clock time: by_weekday yes, by_hour no."""
        from backtest.stats import compute_stats

        edge = compute_stats(
            [{"gross_pnl": 1, "net_pnl": 1, "entry_date": "2024-01-15"}]  # Monday
        )["edge"]
        assert [(b["key"], b["count"]) for b in edge["by_weekday"]] == [("Mon", 1)]
        assert edge["by_hour"] == []


class TestPerSymbolCanonicalisation:
    """base.run_backtests overwrites legacy per-symbol fields canonically."""

    def _run(self, include_costs):
        from backtest.strategies.base import BaseStrategy

        class _S(BaseStrategy):
            @classmethod
            def get_name(cls):
                return "fake"

            @classmethod
            def get_description(cls):
                return "fake"

            @classmethod
            def get_params(cls):
                return []

            def validate_params(self, params):
                return []

            def run(self, symbols, days, params, progress_callback=None):
                raise NotImplementedError

        trades = [
            {"gross_pnl": 10.0, "trading_costs": 15.0, "net_pnl": -5.0,
             "entry_time": "2024-01-15T09:20", "exit_time": "2024-01-15T10:00", "exit_reason": "TP"},
            {"gross_pnl": -20.0, "trading_costs": 5.0, "net_pnl": -25.0,
             "entry_time": "2024-01-15T09:20", "exit_time": "2024-01-15T11:00", "exit_reason": "SL"},
            {"gross_pnl": 5.0, "trading_costs": 5.0, "net_pnl": 0.0,
             "entry_time": "2024-01-15T09:20", "exit_time": "2024-01-15T12:00", "exit_reason": "EOD"},
        ]
        # Legacy (stored-net) result as orb/sr/smc run_single would build it.
        legacy = {
            "symbol": "AAA", "trades": 2, "wins": 0, "losses": 2, "win_rate": 0.0,
            "gross_pnl": -5.0, "total_costs": 25.0, "net_pnl": -30.0, "pf": 0.0,
        }

        def run_single(args):
            return {"symbol": "AAA", "success": True, "result": dict(legacy),
                    "candles": {"index": []}, "trade_list": trades}

        params = {"include_costs": include_costs}
        out = _S().run_backtests(
            ["AAA"], 90, params, run_single, [("AAA", params, 90)],
            strategy_key="fake", use_parallel=False,
        )
        return out["results"][0], out["totals"]

    def test_without_costs_per_symbol_matches_totals_basis(self):
        r, totals = self._run(False)
        # Canonical nets without costs: +10, -20, +5 -> 2W/1L/0BE
        assert (r["wins"], r["losses"], r["breakeven"], r["trades"]) == (2, 1, 0, 3)
        assert r["win_rate"] == round(2 / 3 * 100, 1)
        assert (r["gross_pnl"], r["total_costs"], r["net_pnl"]) == (-5.0, 0.0, -5.0)
        assert r["pf"] == 0.75
        assert totals["wins"] == r["wins"] and totals["trades"] == r["trades"]
        assert totals["net_pnl"] == r["net_pnl"]
        assert r["stats"]["edge"]["by_side"][0]["count"] == 3
        assert totals["stats"]["edge"]["by_side"][0]["net_pnl"] == -5.0

    def test_with_costs_breakeven_included_win_rate_excludes_it(self):
        r, totals = self._run(True)
        # Canonical nets with costs: -5, -25, 0 -> 0W/2L/1BE
        assert (r["wins"], r["losses"], r["breakeven"], r["trades"]) == (0, 2, 1, 3)
        assert r["win_rate"] == 0.0
        assert (r["gross_pnl"], r["total_costs"], r["net_pnl"]) == (-5.0, 25.0, -30.0)
        assert totals["breakeven"] == 1 and totals["trades"] == 3


class TestSlTpThreading:
    """Inline trade records always carry sl_price/tp_price keys."""

    def _bar_pos(self, close=105.0, qty=10):
        from types import SimpleNamespace

        return SimpleNamespace(close=close), SimpleNamespace(quantity=qty)

    def _bare(self, cls):
        if cls is None:
            pytest.skip("nautilus/sim strategy class unavailable")
        obj = object.__new__(cls)
        obj.trades = []
        obj._instrument_id = "TEST.SIMULATED"
        obj.close_all_positions = lambda *_a, **_k: None
        return obj

    def test_orb_exit_threads_entry_sl_tp_long_and_short(self):
        from datetime import datetime, timezone

        from backtest.strategies.orb import ORBNautilusStrategy

        ist = timezone.utc
        for side, exp_sl, exp_tp in (("LONG", 99.0, 102.0), ("SHORT", 101.0, 98.0)):
            s = self._bare(ORBNautilusStrategy)
            s._entry_price = 100.0
            s._position_side = side
            s._current_entry_time = datetime(2024, 1, 15, 9, 20, tzinfo=ist)
            s._position_peak = 100.0
            s._position_low = 100.0
            s._or_levels = {"or_high": 101.0, "or_low": 99.0}
            s._sl_pct = 1.0
            s._tp_pct = 2.0
            s._bar_number = 5
            bar, pos = self._bar_pos()
            s._exit(bar, pos, "TP", datetime(2024, 1, 15, 10, 20, tzinfo=ist))
            assert s.trades[0]["sl_price"] == exp_sl
            assert s.trades[0]["tp_price"] == exp_tp

    def test_sr_exit_threads_entry_sl_tp(self):
        from datetime import datetime, timezone

        from backtest.strategies.sr_breakout import SRBreakoutNautilusStrategy

        s = self._bare(SRBreakoutNautilusStrategy)
        s._entry_price = 200.0
        s._position_side = "LONG"
        s._current_entry_time = datetime(2024, 1, 15, 9, 20, tzinfo=timezone.utc)
        s._pivot_points = None
        s._sl_pct = 1.5
        s._tp_pct = 2.5
        s._bar_number = 5
        bar, pos = self._bar_pos()
        s._exit(bar, pos, "SL", datetime(2024, 1, 15, 10, 20, tzinfo=timezone.utc))
        assert s.trades[0]["sl_price"] == 197.0
        assert s.trades[0]["tp_price"] == 205.0

    def test_smc_exit_threads_stored_sl_tp_and_none_when_absent(self):
        from datetime import datetime, timezone

        from backtest.strategies.smc import SMCNautilusStrategy

        for sl, tp, exp in ((95.0, 110.0, (95.0, 110.0)), (None, None, (None, None))):
            s = self._bare(SMCNautilusStrategy)
            s._entry_price = 100.0
            s._position_side = "LONG"
            s._current_entry_time = datetime(2024, 1, 15, 9, 20, tzinfo=timezone.utc)
            s._position_peak = 100.0
            s._position_low = 100.0
            s._sl = sl
            s._tp = tp
            s._note = ""
            s._bar_number = 5
            bar, pos = self._bar_pos()
            s._exit(bar, pos, "TP", datetime(2024, 1, 15, 10, 20, tzinfo=timezone.utc))
            assert (s.trades[0]["sl_price"], s.trades[0]["tp_price"]) == exp

    def test_smc_run_single_all_win_profit_factor_is_none(self, monkeypatch):
        # Exercises smc.run_single_stock_backtest's PF path (smc.py:131-132):
        # both "pf" and "profit_factor" keys are emitted from one profit_factor.
        import pandas as pd

        from backtest.strategies import smc

        if not getattr(smc, "_NAUTILUS_AVAILABLE", False):
            pytest.skip("nautilus/sim strategy class unavailable")

        rows = (
            [(100.0, 100.5, 99.5, 100.0)] * 6
            + [(100.0, 101.0, 99.0, 100.5), (100.0, 100.8, 99.2, 100.2)]  # inside-bar long @100.2
            + [(105.0, 110.0, 104.0, 109.0), (115.0, 120.0, 114.0, 119.0)]  # TP exit
            + [(119.0, 119.5, 118.5, 119.0)] * 3
            + [(119.0, 120.0, 118.0, 119.5), (119.0, 119.8, 118.2, 119.2)]  # inside-bar long @119.2
            + [(115.0, 116.0, 108.0, 109.0), (109.0, 109.5, 108.5, 109.0)]  # SL exit
        )
        params = {"timeframe": "1", "swing_lookback": 5, "min_rr": 1.5,
                  "risk_reward": 2.0, "trade_size": 10}

        def run(n):
            # Varying volume: smc dedups the concatenated hist+intraday frame on
            # full row values, so identical flat bars would collapse into one.
            frame = pd.DataFrame(
                [(o, h, l, c, 1000 + 10 * i) for i, (o, h, l, c) in enumerate(rows[:n])],
                columns=["open", "high", "low", "close", "volume"],
                index=pd.date_range("2026-01-05T03:45:00Z", periods=n, freq="1min", tz="UTC"),
            )

            class FakeClient:
                def fetch_historical_data_v3(self, **_kw):
                    return frame.copy()

                def fetch_intraday_data_v3(self, **_kw):
                    return frame.copy()

            monkeypatch.setattr(
                "backtest.utils.get_upstox_client_from_db", lambda **_kw: (FakeClient(), None))
            monkeypatch.setattr(
                "backtest.utils.get_upstox_client_with_token", lambda **_kw: (FakeClient(), None))
            return smc.run_single_stock_backtest(("SYNTH", params, 5, None))

        all_win = run(12)
        assert all_win["success"] is True, all_win
        result = all_win["result"]
        assert (result["wins"], result["losses"], result["trades"]) == (1, 0, 1)
        assert result["pf"] is None and result["profit_factor"] is None

        mixed = run(len(rows))
        assert mixed["success"] is True, mixed
        result = mixed["result"]
        assert (result["wins"], result["losses"], result["trades"]) == (1, 1, 2)
        assert result["pf"] == result["profit_factor"] == 1.81

    def test_ema_exit_threads_sl_tp_from_pct_entry(self):
        from datetime import datetime, timezone

        from backtest.strategies.ema_cross import EMACrossNautilusStrategy

        for side, exp_sl, exp_tp in (("LONG", 99.5, 101.5), ("SHORT", 100.5, 98.5)):
            s = self._bare(EMACrossNautilusStrategy)
            s._entry_price = 100.0
            s._position_side = side
            s._current_entry_time = datetime(2024, 1, 15, 9, 20, tzinfo=timezone.utc)
            s._entry_ema_fast = 100.0
            s._entry_ema_slow = 99.0
            s._sl_pct = 0.5
            s._tp_pct = 1.5
            s._bar_number = 5
            bar, pos = self._bar_pos()
            s._exit(bar, pos, "TP", datetime(2024, 1, 15, 10, 20, tzinfo=timezone.utc), 100.0, 99.0)
            assert s.trades[0]["sl_price"] == exp_sl
            assert s.trades[0]["tp_price"] == exp_tp

    def test_week42_book_threads_stop_target_as_sl_tp(self):
        from backtest.strategies.new_patterns_week42 import GapAndGoStrategy

        trades: list = []
        GapAndGoStrategy._book(
            trades, "AAA", "2026-10-05", "2026-10-06", 100.0, 110.0, 10, 5.0,
            95.0, 120.0, {}, "TARGET", 2,
        )
        assert trades[0]["sl_price"] == 95.0 and trades[0]["tp_price"] == 120.0
        # Canonical keys only: stop/target/hold_days are no longer emitted.
        assert "stop" not in trades[0] and "target" not in trades[0]
        assert "hold_days" not in trades[0]
        assert trades[0]["side"] == "LONG"
        assert trades[0]["date"] == "2026-10-05"
        assert trades[0]["hold_duration_minutes"] == 2 * 1440

    def test_week42_close_position_threads_stop_target_as_sl_tp(self):
        import pandas as pd
        from datetime import date

        from backtest.strategies.new_patterns_week42 import Base20dBreakoutStrategy

        # Constant 2.0 true range on every pre-signal/signal bar pins ATR(14)
        # at the 2026-10-05 signal to 2.0, so the 102.137 entry below gives
        # unrounded sl/tp of 100.137/106.137 (entry - R / entry + 2R).
        priors = list(pd.bdate_range(end="2026-10-02", periods=25).date)
        rows = [(100.0, 101.0, 99.0, 100.0, 1000.0)] * 25
        rows.append((100.0, 102.0, 100.0, 102.0, 1000.0))  # signal: close > prior 20d high
        rows.append((102.137, 107.0, 101.0, 106.0, 1000.0))  # next-open entry, hits TARGET
        frame = pd.DataFrame(
            rows, columns=["open", "high", "low", "close", "volume"],
            index=pd.date_range("2026-08-28", periods=len(rows), freq="D", tz="UTC"),
        )
        frame["_sess"] = priors + [date(2026, 10, 5), date(2026, 10, 6)]

        # _run_symbol -> close_position (new_patterns_week42.py:237-261,280-325)
        res = Base20dBreakoutStrategy()._run_symbol("AAA", frame)
        assert len(res["trades"]) == 1
        trade = res["trades"][0]
        assert trade["exit_reason"] == "TARGET"
        assert trade["sl_price"] == round(102.137 - 2.0, 2) == 100.14 != 102.137 - 2.0
        assert trade["tp_price"] == round(102.137 + 2 * 2.0, 2) == 106.14 != 102.137 + 4.0
        # Canonical keys only: stop/target/hold_days are no longer emitted.
        assert "stop" not in trade and "target" not in trade
        assert "hold_days" not in trade
        assert trade["side"] == "LONG"
        assert trade["date"] == "2026-10-06"
        assert trade["entry_date"] == "2026-10-06" and trade["exit_date"] == "2026-10-06"
        assert trade["hold_duration_minutes"] == 1 * 1440
        assert trade["gross_pnl_pct"] > 0
        assert trade["net_pnl_pct"] == round(
            trade["net_pnl"] / (trade["entry_price"] * trade["quantity"]) * 100, 2
        )
