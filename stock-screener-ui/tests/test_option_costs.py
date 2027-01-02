"""Unit tests for India F&O option premium costs."""

import pytest

from backtest.costs import calculate_option_costs, calculate_trading_costs

pytestmark = pytest.mark.unit


def test_nse_and_bse_exchange_charges_differ():
    nse = calculate_option_costs(100.0, 120.0, 65, exchange="NSE")
    bse = calculate_option_costs(100.0, 120.0, 65, exchange="BSE")

    assert nse["breakdown"]["buy_exchange"] == round(6500 * 0.0003553, 2)
    assert nse["breakdown"]["sell_exchange"] == round(7800 * 0.0003553, 2)
    assert bse["breakdown"]["buy_exchange"] == round(6500 * 0.000325, 2)
    assert bse["breakdown"]["sell_exchange"] == round(7800 * 0.000325, 2)
    assert nse["total_costs"] == 22.97
    assert bse["total_costs"] == 22.46


def test_stt_is_point_one_five_percent_of_sell_premium_only():
    result = calculate_option_costs(100.0, 120.0, 65)

    assert result["breakdown"]["sell_stt"] == 11.70
    assert "buy_stt" not in result["breakdown"]
    assert result["buy_costs"] == 5.23


def test_stt_regression_rejects_the_old_point_one_percent_rate():
    result = calculate_option_costs(100000.0, 100000.0, 100)

    assert result["breakdown"]["sell_stt"] == round(10000000 * 0.0015, 2) == 15000.0
    assert result["breakdown"]["sell_stt"] != round(10000000 * 0.001, 2)


def test_nse_exchange_regression_rejects_the_old_rate():
    result = calculate_option_costs(100000.0, 100000.0, 100, exchange="NSE")

    assert result["breakdown"]["buy_exchange"] == round(10000000 * 0.0003553, 2) == 3553.0
    assert result["breakdown"]["sell_exchange"] == 3553.0
    assert result["breakdown"]["buy_exchange"] != round(10000000 * 0.00035, 2)


def test_sebi_regression_is_ten_rupees_per_crore():
    result = calculate_option_costs(100000.0, 100000.0, 100)

    assert result["breakdown"]["buy_sebi"] == round(10000000 * 0.000001, 2) == 10.0
    assert result["breakdown"]["sell_sebi"] == 10.0
    assert result["breakdown"]["buy_sebi"] != round(10000000 * 0.00001, 2)


def test_brokerage_is_capped_at_twenty_rupees_per_leg():
    result = calculate_option_costs(1000.0, 1000.0, 1000)

    assert result["breakdown"]["buy_brokerage"] == 20.0
    assert result["breakdown"]["sell_brokerage"] == 20.0


def test_gst_excludes_stt_and_stamp_duty():
    result = calculate_option_costs(100.0, 120.0, 65)
    breakdown = result["breakdown"]

    expected_buy_gst = round(0.18 * (1.95 + 2.30945 + 0.0065), 2)
    expected_sell_gst = round(0.18 * (2.34 + 2.77134 + 0.0078), 2)
    assert breakdown["buy_gst"] == expected_buy_gst == 0.77
    assert breakdown["sell_gst"] == expected_sell_gst == 0.92


def test_short_swaps_buy_and_sell_legs():
    short = calculate_option_costs(100.0, 120.0, 65, side="SHORT")
    long_with_swapped_prices = calculate_option_costs(120.0, 100.0, 65, side="LONG")

    assert short == long_with_swapped_prices
    assert short["breakdown"]["sell_stt"] == 9.75
    assert short["breakdown"]["buy_stamp_duty"] == round(7800 * 0.00003, 2)


@pytest.mark.parametrize("exchange", ["nse", "NYSE", ""])
def test_invalid_exchange_raises_value_error(exchange):
    with pytest.raises(ValueError, match="Unsupported exchange"):
        calculate_option_costs(100.0, 120.0, 65, exchange=exchange)


def test_option_costs_return_the_equity_cost_shape():
    option = calculate_option_costs(100.0, 120.0, 65)
    equity = calculate_trading_costs(100.0, 120.0, 65)

    assert option.keys() == equity.keys()
    assert option["breakdown"].keys() == equity["breakdown"].keys()


def test_nifty_lot_sample_cost():
    result = calculate_option_costs(100.0, 120.0, 65, exchange="NSE")

    assert result["buy_costs"] == 5.23
    assert result["sell_costs"] == 17.74
    assert result["total_costs"] == 22.97
    assert result["breakdown"]["buy_brokerage"] == 1.95
    assert result["breakdown"]["sell_brokerage"] == 2.34


def test_sensex_lot_sample_cost():
    result = calculate_option_costs(600.0, 650.0, 20, exchange="BSE")

    assert result["buy_costs"] == 9.22
    assert result["sell_costs"] == 29.10
    assert result["total_costs"] == 38.33
    assert result["breakdown"]["buy_brokerage"] == 3.60
    assert result["breakdown"]["sell_brokerage"] == 3.90


def test_calculate_trading_costs_output_is_unchanged():
    assert calculate_trading_costs(100.0, 105.0, 100) == {
        "buy_costs": 4.2,
        "sell_costs": 6.72,
        "total_costs": 10.92,
        "breakdown": {
            "buy_brokerage": 3.0,
            "buy_stamp_duty": 0.3,
            "buy_exchange": 0.3,
            "buy_sebi": 0.01,
            "buy_gst": 0.6,
            "sell_brokerage": 3.15,
            "sell_stt": 2.62,
            "sell_exchange": 0.31,
            "sell_sebi": 0.01,
            "sell_gst": 0.63,
        },
    }
    assert calculate_trading_costs(200.0, 190.0, 50, side="SHORT") == {
        "buy_costs": 3.99,
        "sell_costs": 6.4,
        "total_costs": 10.39,
        "breakdown": {
            "buy_brokerage": 2.85,
            "buy_stamp_duty": 0.29,
            "buy_exchange": 0.28,
            "buy_sebi": 0.01,
            "buy_gst": 0.57,
            "sell_brokerage": 3.0,
            "sell_stt": 2.5,
            "sell_exchange": 0.3,
            "sell_sebi": 0.01,
            "sell_gst": 0.6,
        },
    }
