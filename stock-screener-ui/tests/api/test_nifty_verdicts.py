"""Unit tests for api/reports_api/nifty_verdicts.py.

Pure helpers are tested directly (no network). The three cached fetchers are
exercised against a mocked ``api.options.fetch_upstox`` — no real HTTP. The
last test wires the blocks through the live endpoint composition.
"""

from unittest.mock import AsyncMock, patch

import pytest

import api.reports_api.nifty_verdicts as nv


@pytest.fixture(autouse=True)
def _clear_caches():
    nv.clear_caches()
    yield
    nv.clear_caches()



def _side(oi, prev_oi, iv=None):
    return {"oi": oi, "prev_oi": prev_oi, "iv": iv}


def _candle(hhmm, hi, lo, close=None, day="2026-10-13"):
    return {"time": f"{day}T{hhmm}:00+05:30", "open": lo, "high": hi, "low": lo,
            "close": close if close is not None else (hi + lo) / 2}


def _const_session(day, hi, lo, n=120, minute_start=(9, 15)):
    """Raw Upstox rows ``[ts, o, h, l, c, vol, oi]`` for a constant-range session."""
    rows = []
    start = minute_start[0] * 60 + minute_start[1]
    for i in range(n):
        m = start + i
        ts = f"{day}T{m // 60:02d}:{m % 60:02d}:00+05:30"
        rows.append([ts, lo, hi, lo, (hi + lo) / 2, 0, 0])
    return rows



class TestPremiumFlowBias:
    """Premium actually paid/received: ΔOI × per-unit premium change, in ₹ Cr."""

    @staticmethod
    def _row(ce_doi, pe_doi, ce_pc=None, pe_pc=None):
        return {
            "strike": 100.0,
            "ce": {"oi": max(ce_doi, 0), "prev_oi": 0, "price_change": ce_pc},
            "pe": {"oi": max(pe_doi, 0), "prev_oi": 0, "price_change": pe_pc},
        }

    def test_added_calls_with_premium_rise_is_positive_half_crore(self):
        # 1,000,000 added calls × ₹5 = ₹5,000,000 / 1e7 = +0.5 Cr. The old
        # delta×spot formula would have read this as tens of thousands of Cr.
        row = self._row(1_000_000, 0, ce_pc=5.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == pytest.approx(0.5)

    def test_added_calls_with_premium_fall_is_negative(self):
        row = self._row(1_000_000, 0, ce_pc=-5.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == pytest.approx(-0.5)

    def test_added_puts_with_premium_rise_is_negative(self):
        row = self._row(0, 1_000_000, pe_pc=5.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == pytest.approx(-0.5)

    def test_added_puts_with_premium_fall_is_positive(self):
        row = self._row(0, 1_000_000, pe_pc=-5.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == pytest.approx(0.5)

    def test_both_legs_sum_in_rupees(self):
        row = self._row(1_000_000, 1_000_000, ce_pc=5.0, pe_pc=-6.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == pytest.approx(1.1)

    def test_spot_does_not_enter_the_formula(self):
        row = self._row(1_000_000, 0, ce_pc=5.0)
        assert nv.premium_flow_bias([row], spot=24_000.0) == \
            nv.premium_flow_bias([row], spot=0.0)

    def test_no_doi_or_price_change_returns_none(self):
        assert nv.premium_flow_bias([], spot=24_000.0) is None
        assert nv.premium_flow_bias([self._row(0, 0)], spot=24_000.0) is None
        assert nv.premium_flow_bias([self._row(1_000_000, 0)], spot=24_000.0) is None
        assert nv.premium_flow_bias(
            [self._row(1_000_000, 0, ce_pc=0.0)], spot=24_000.0) is None

    def test_no_price_change_falls_back_to_supplied_flow_bias(self):
        rows = [
            {"strike": 100.0,
             "ce": {"oi": 300, "prev_oi": 100},
             "pe": {"oi": 2000, "prev_oi": 1000}},
        ]
        out = nv.compute_control(rows, spot=105.0, flow_bias=123.0)
        assert out["flow_bias"] == 123.0


class TestControlVerdict:
    @pytest.mark.parametrize("ce_doi,pe_doi,flow,expected", [
        # Call OI adds + bearish flow -> call writers are capping the upside.
        (1_000, 100, -25_074, "call_writers"),
        # Call OI adds + bullish flow -> call BUYERS paid up, not writers.
        (1_000, 100, 25_074, "call_buyers"),
        # Put OI adds + bullish flow -> put writers are selling support.
        (100, 1_000, 25_074, "put_writers"),
        # Put OI adds + bearish flow -> put BUYERS demanded downside, not writers.
        (100, 1_000, -25_074, "put_buyers"),
        # 2026-10-22 tape: +599,235 calls / +839,150 puts, flow -25,074 Cr.
        # The old OI-share rule printed "PUT WRITERS IN CONTROL" (bullish) on a
        # day spot fell 22,650 -> 22,590 while positioning read bearish.
        (599_235, 839_150, -25_074, "put_buyers"),
        # Mild skew stays balanced whatever the flow says.
        (100, 100, -25_074, "balanced"),
        (124, 100, 25_074, "balanced"),
        # No flow evidence -> neutral OI-build label, never a writer.
        (1_000, 100, None, "net_call_build"),
        (100, 1_000, None, "net_put_build"),
        # A bias inside the +/-50 Cr noise band cannot flip the label.
        (100, 1_000, -10, "put_writers"),
        (1_000, 100, 10, "call_writers"),
    ])
    def test_flow_gates_the_writer_label(self, ce_doi, pe_doi, flow, expected):
        assert nv.control_verdict(ce_doi, pe_doi, flow) == expected

    def test_price_confirmed_put_writing_is_bullish(self):
        # Puts added while their premium falls = put writing, not put buying.
        # OI is scaled so the premium notional clears the ±50 Cr noise floor
        # (the old delta×spot fixture was ~1000x inflated in these units).
        rows = [
            {"strike": 100, "ce": {"oi": 1_100_000, "prev_oi": 1_000_000, "delta": 0.5, "price_change": 4.0, "sentiment": {"type": "Long Buildup"}},
             "pe": {"oi": 201_000_000, "prev_oi": 1_000_000, "delta": 0.4, "price_change": -6.0, "sentiment": {"type": "Short Buildup"}}},
        ]
        out = nv.compute_control(rows, spot=24_000.0, flow_bias=-25_074.0)
        assert out["verdict"] == "put_writers"
        assert out["flow_bias"] > 50  # +120 Cr, not the old delta×spot scale

    def test_price_confirmed_put_buying_is_bearish(self):
        # Puts added while their premium rises = put buying.
        rows = [
            {"strike": 100, "ce": {"oi": 1_100_000, "prev_oi": 1_000_000, "delta": 0.5, "price_change": -4.0, "sentiment": {"type": "Short Buildup"}},
             "pe": {"oi": 201_000_000, "prev_oi": 1_000_000, "delta": 0.4, "price_change": 6.0, "sentiment": {"type": "Long Buildup"}}},
        ]
        out = nv.compute_control(rows, spot=24_000.0, flow_bias=25_074.0)
        assert out["verdict"] == "put_buyers"
        assert out["flow_bias"] < -50  # −120 Cr of premium paid for downside

    def test_threshold_boundary(self):
        # exactly 1.25x is NOT greater → balanced
        assert nv.control_verdict(125, 100, -1_000) == "balanced"
        assert nv.control_verdict(126, 100, -1_000) == "call_writers"

    def test_zero_zero_is_balanced(self):
        assert nv.control_verdict(0, 0, None) == "balanced"

    @pytest.mark.parametrize("ce_doi,pe_doi", [
        (-5_000_000, 1_000_000),
        (1_000_000, -5_000_000),
        (-5_000_000, -1_000_000),
    ])
    def test_unwinding_side_is_never_a_writer(self, ce_doi, pe_doi):
        # A side that is being SHED cannot be "in control": the old rule
        # compared the raw numbers, so ce_doi = -5M and pe_doi = +1M named
        # the put writers while the calls were being unwound.
        assert nv.control_verdict(ce_doi, pe_doi, -25_074) == "balanced"

    @pytest.mark.parametrize("ce_doi,pe_doi", [(1_000, 100), (100, 1_000)])
    def test_missing_flow_never_asserts_a_participant(self, ce_doi, pe_doi):
        verdict = nv.control_verdict(ce_doi, pe_doi, None)
        assert verdict in ("net_call_build", "net_put_build")


class TestComputeControl:
    def test_doi_sums_and_verdict(self):
        rows = [
            {"strike": 100.0, "ce": _side(1000, 800), "pe": _side(500, 400)},
            {"strike": 110.0, "ce": _side(300, 100), "pe": _side(2000, 1000)},
        ]
        out = nv.compute_control(rows, spot=105.0, gex_regime="long",
                                 flow_bias=500.0)
        # calls: +200 +200 = 400 ; puts: +100 +1000 = 1100
        assert out["ce_doi"] == 400
        assert out["pe_doi"] == 1100
        # Puts added 2.75x the calls and the flow is bullish → put writers.
        assert out["verdict"] == "put_writers"
        assert out["flow_bias"] == 500.0
        assert out["gex_regime"] == "long"

    def test_bearish_flow_turns_put_build_into_buyers(self):
        # Same 2026-10-22 shape: puts build harder, but premium flow is net
        # bearish, so the added put OI is buying, not writing.
        rows = [
            {"strike": 100.0, "ce": _side(700, 0), "pe": _side(900, 0)},
            {"strike": 110.0, "ce": _side(100, 0), "pe": _side(300, 0)},
        ]
        out = nv.compute_control(rows, spot=105.0, flow_bias=-25_074.0)
        assert out["ce_doi"] == 800
        assert out["pe_doi"] == 1_200
        assert out["verdict"] == "put_buyers"
        assert out["flow_bias"] == -25_074.0

    def test_missing_flow_degrades_to_neutral_build(self):
        rows = [{"strike": 110.0,
                 "ce": _side(300, 100), "pe": _side(2000, 1000)}]
        out = nv.compute_control(rows, spot=105.0)
        assert out["verdict"] == "net_put_build"
        assert out["flow_bias"] is None

    def test_no_flow_reason_when_bias_is_missing(self):
        rows = [{"strike": 110.0,
                 "ce": _side(300, 100), "pe": _side(2000, 1000)}]
        out = nv.compute_control(rows, spot=105.0)
        assert out["verdict"] == "net_put_build"
        assert out["flow_reason"] == "no_flow"
        assert out["build_side"] == "put"
        assert out["spot_change"] is None

    def test_price_conflict_reason_when_put_writers_contradicted_by_spot(self):
        # Bullish bias names put WRITERS (support), but spot fell 25 points over
        # the 15m window → the label is demoted and the reason must say why.
        rows = [{"strike": 110.0,
                 "ce": _side(300, 200), "pe": _side(2000, 1000)}]
        out = nv.compute_control(rows, spot=105.0, flow_bias=500.0,
                                 spot_change=-25.0)
        assert out["verdict"] == "net_put_build"
        assert out["flow_reason"] == "price_conflict"
        assert out["build_side"] == "put"
        assert out["spot_change"] == -25.0

    def test_price_conflict_reason_when_call_writers_contradicted_by_spot(self):
        # Bearish bias names call WRITERS (resistance), but spot rose 25 points.
        rows = [{"strike": 110.0,
                 "ce": _side(2000, 1000), "pe": _side(300, 200)}]
        out = nv.compute_control(rows, spot=105.0, flow_bias=-500.0,
                                 spot_change=25.0)
        assert out["verdict"] == "net_call_build"
        assert out["flow_reason"] == "price_conflict"
        assert out["build_side"] == "call"
        assert out["spot_change"] == 25.0

    def test_no_reason_for_confirmed_writer_or_buyer_labels(self):
        rows = [{"strike": 110.0,
                 "ce": _side(300, 200), "pe": _side(2000, 1000)}]
        # Put writers confirmed by a rising spot.
        out = nv.compute_control(rows, spot=105.0, flow_bias=500.0,
                                 spot_change=25.0)
        assert out["verdict"] == "put_writers"
        assert out["flow_reason"] is None
        # Put buyers are left alone even when spot falls with them.
        out = nv.compute_control(rows, spot=105.0, flow_bias=-500.0,
                                 spot_change=-25.0)
        assert out["verdict"] == "put_buyers"
        assert out["flow_reason"] is None

    def test_spot_change_is_rounded_to_two_decimals(self):
        out = nv.compute_control([], spot=100.0, spot_change=25.678)
        assert out["spot_change"] == 25.68
        assert out["build_side"] is None
        assert out["flow_reason"] is None

    def test_nonfinite_spot_change_is_not_emitted(self):
        # safe_opt_float keeps inf/nan; a payload carrying one 500s the report.
        out = nv.compute_control([], spot=100.0, spot_change=float("inf"))
        assert out["spot_change"] is None
        out = nv.compute_control([], spot=100.0, spot_change=float("nan"))
        assert out["spot_change"] is None

    def test_unwinding_side_never_names_a_writer(self):
        rows = [
            {"strike": 100.0, "ce": _side(1000, 5_000_000), "pe": _side(500, 400)},
            {"strike": 110.0, "ce": _side(300, 100), "pe": _side(2000, 1000)},
        ]
        out = nv.compute_control(rows, spot=105.0, flow_bias=-25_074.0)
        assert out["ce_doi"] < 0
        assert out["pe_doi"] > 0
        assert out["verdict"] == "balanced"

    def test_atm_iv_and_skew(self):
        rows = [
            {"strike": 100.0, "ce": _side(1, 1, 12.0), "pe": _side(1, 1, 15.0)},
            {"strike": 110.0, "ce": _side(1, 1, 99.0), "pe": _side(1, 1, 99.0)},
        ]
        out = nv.compute_control(rows, spot=101.0)
        assert out["atm_ce_iv"] == 12.0
        assert out["atm_pe_iv"] == 15.0
        assert out["skew"] == 3.0  # put skew = downside hedging

    def test_missing_iv_is_null_skew(self):
        rows = [{"strike": 100.0, "ce": _side(1, 1), "pe": _side(1, 1)}]
        out = nv.compute_control(rows, spot=100.0)
        assert out["atm_ce_iv"] is None
        assert out["atm_pe_iv"] is None
        assert out["skew"] is None

    def test_bad_gex_regime_defaults_flat(self):
        assert nv.compute_control([], 100.0, gex_regime="weird")["gex_regime"] == "flat"
        assert nv.compute_control([], 100.0, gex_regime=None)["gex_regime"] == "flat"

    def test_empty_rows_balanced(self):
        out = nv.compute_control([], spot=100.0, gex_regime="short")
        assert out["verdict"] == "balanced"
        assert out["ce_doi"] == 0 and out["pe_doi"] == 0
        assert out["gex_regime"] == "short"

    def test_frozen_contract_keys(self):
        out = nv.compute_control([], 100.0)
        assert set(out) == {"verdict", "ce_doi", "pe_doi", "flow_bias",
                            "flow_reason", "build_side", "spot_change",
                            "atm_ce_iv", "atm_pe_iv", "skew", "put_skew",
                            "gex_regime"}


class TestAtmIvs:
    def test_nearest_strike_wins(self):
        rows = [
            {"strike": 90.0, "ce": _side(1, 1, 5.0), "pe": _side(1, 1, 6.0)},
            {"strike": 100.0, "ce": _side(1, 1, 12.0), "pe": _side(1, 1, 13.0)},
            {"strike": 140.0, "ce": _side(1, 1, 50.0), "pe": _side(1, 1, 51.0)},
        ]
        assert nv.atm_ivs(rows, spot=99.0) == (12.0, 13.0)

    def test_nonpositive_iv_treated_missing(self):
        rows = [{"strike": 100.0, "ce": _side(1, 1, 0.0), "pe": _side(1, 1, -3.0)}]
        assert nv.atm_ivs(rows, 100.0) == (None, None)

    def test_dead_strike_iv_is_not_a_market_implied_vol(self):
        """2026-11-03 after the close: ATM legs quoted 226% with zero OI."""
        rows = [{"strike": 100.0, "ce": _side(0, 0, 226.56),
                 "pe": _side(0, 0, 226.56)}]
        assert nv.atm_ivs(rows, 100.0) == (None, None)
        # Same chain with OI: above the 100 vol-point band, still dropped.
        rows = [{"strike": 100.0, "ce": _side(5, 5, 281.25),
                 "pe": _side(5, 5, 99.5)}]
        assert nv.atm_ivs(rows, 100.0) == (None, 99.5)

    def test_empty(self):
        assert nv.atm_ivs([], 100.0) == (None, None)



class TestEma:
    def test_hand_computed(self):
        assert nv.ema([1, 2, 3, 4], 3) == 3.0

    def test_insufficient_returns_none(self):
        assert nv.ema([1, 2], 3) is None
        assert nv.ema([], 20) is None


class TestRsi:
    def test_monotonic_up_is_100(self):
        closes = [float(i) for i in range(1, 16)]
        assert nv.rsi_wilder(closes, 14) == 100.0

    def test_monotonic_down_is_zero(self):
        closes = [float(i) for i in range(15, 0, -1)]
        assert nv.rsi_wilder(closes, 14) == 0.0

    def test_equal_gains_losses_is_50(self):
        closes = [10.0, 11.0, 10.0, 11.0, 10.0, 11.0, 10.0, 11.0,
                  10.0, 11.0, 10.0, 11.0, 10.0, 11.0, 10.0]
        assert nv.rsi_wilder(closes, 14) == pytest.approx(50.0, abs=1e-9)

    def test_needs_period_plus_one(self):
        assert nv.rsi_wilder([1.0] * 14, 14) is None
        assert nv.rsi_wilder([1.0] * 15, 14) is not None


class TestRealizedVol:
    def test_positive_and_finite_on_1min(self):
        # Oscillating closes give non-trivial realised vol (a smooth ramp is ~0).
        candles = [_candle(f"{9 + (15 + i) // 60:02d}:{(15 + i) % 60:02d}",
                           22020 + (i % 2) * 40, 21980 + (i % 2) * 40,
                           22000 + (i % 2) * 40)
                   for i in range(60)]
        rv = nv.realized_vol_pct(candles)
        assert rv is not None and 0 < rv < 1000

    def test_none_when_too_few(self):
        assert nv.realized_vol_pct([]) is None
        assert nv.realized_vol_pct([_candle("09:15", 1, 0, 1)]) is None

    def test_flat_series_is_zero(self):
        candles = [_candle("09:15", 1, 1, 1) for _ in range(5)]
        assert nv.realized_vol_pct(candles) == 0.0


class TestRealizedVolLikeForLike:
    """The RV must be comparable with a 24h implied vol.

    A session-only realised vol misses the overnight gap, so it is
    systematically low: on the 2026-10-21 tape it read 11.45 % against an
    ATM IV of 14.25 % (ratio 0.80) while the full-day figure was 14.43 %
    (ratio 1.01 — parity).
    """

    def _session(self):
        # 40 one-minute bars with a ±0.1% zig-zag around 22,000.
        return [_candle(f"{9 + (15 + i) // 60:02d}:{(15 + i) % 60:02d}",
                        22020 + (i % 2) * 40, 21980 + (i % 2) * 40,
                        22000 + (i % 2) * 40)
                for i in range(40)]

    def test_overnight_gap_is_added_to_the_variance(self):
        candles = self._session()
        session_only = nv.realized_vol_pct(candles)
        # A 1% gap up (22,000 -> 22,220) adds variance the session never saw.
        with_gap = nv.realized_vol_pct(candles, prev_close=21_800.0)
        assert with_gap > session_only

    def test_gap_free_previous_close_changes_nothing(self):
        candles = self._session()
        # The first candle opens at 21,980 → a previous close of 21,980 is a
        # zero gap, and a zero gap adds no variance.
        assert nv.realized_vol_pct(candles, prev_close=21_980.0) == \
            nv.realized_vol_pct(candles)

    def test_unknown_previous_close_is_session_only(self):
        candles = self._session()
        assert nv.realized_vol_pct(candles, prev_close=None) == \
            nv.realized_vol_pct(candles)
        assert nv.overnight_gap_pct(candles, None) is None

    def test_ratio_is_a_plain_ratio_now(self):
        # The day-scale factor that used to be applied (sqrt(1440/375)) is
        # gone: the RV itself is now a full-day figure.
        assert nv.rv_iv_ratio(14.43, 14.25) == pytest.approx(1.0126, abs=1e-4)
        assert nv.rv_iv_ratio(None, 14.25) is None
        assert nv.rv_iv_ratio(14.43, 0) is None



class TestMedianSessionRange:
    def test_median_excludes_today_and_short_sessions(self):
        candles = (
            _const_session("2026-10-09", 22100, 22000)     # range 100
            + _const_session("2026-10-10", 22200, 22000)   # range 200
            + _const_session("2026-10-12", 22600, 22000, n=30)  # short → dropped
            + _const_session("2026-10-13", 22700, 22000)   # today → dropped
        )
        assert nv.median_session_range(candles, exclude_date="2026-10-13") == 150.0

    def test_out_of_window_bars_ignored(self):
        # afternoon bars outside 09:15-12:30 must not widen the range
        candles = _const_session("2026-10-09", 22100, 22000, n=120)
        candles += _const_session("2026-10-09", 23000, 21000, n=120,
                                  minute_start=(13, 0))
        assert nv.median_session_range(candles, exclude_date="2026-10-13") == 100.0

    def test_none_when_no_qualifying_sessions(self):
        assert nv.median_session_range([], exclude_date="2026-10-13") is None
        candles = _const_session("2026-10-13", 22700, 22000)  # only today
        assert nv.median_session_range(candles, exclude_date="2026-10-13") is None


class TestNormalizeCandles:
    def test_maps_and_sorts_ascending(self):
        rows = [
            ["2026-10-13T09:16:00+05:30", 1, 2, 0.5, 1.5, 0, 0],
            ["2026-10-13T09:15:00+05:30", 1, 2, 0.5, 1.5, 0, 0],
        ]
        out = nv.normalize_candles(rows)
        assert [c["time"] for c in out] == [
            "2026-10-13T09:15:00+05:30", "2026-10-13T09:16:00+05:30"]
        assert out[0]["high"] == 2.0 and out[0]["low"] == 0.5

    def test_skips_malformed(self):
        assert nv.normalize_candles([[None]]) == []



class TestRegimeVerdict:
    def test_range_sell_premium(self):
        assert nv.regime_verdict(50.0, 10.0, 20.0) == "range_sell_premium"
        assert nv.regime_verdict(64.99, None, None) == "range_sell_premium"

    def test_trend_by_realized_vol(self):
        assert nv.regime_verdict(80.0, 25.0, 15.0) == "trend_buy"

    def test_trend_by_range_expansion(self):
        # A wide but dead tape: rv 1% vs iv 99% means long premium paid for
        # nothing, so the range alone must not call it "buy".
        assert nv.regime_verdict(120.0, 1.0, 99.0) == "range_sell_premium"

    def test_neutral(self):
        assert nv.regime_verdict(80.0, 10.0, 15.0) == "neutral"

    def test_nulls_neutral(self):
        assert nv.regime_verdict(None, None, None) == "neutral"
        assert nv.regime_verdict(None, 5.0, None) == "neutral"

    def test_rv_ignored_during_warmup(self):
        # 12 bars at the open: RV/IV ~1.8x must NOT call "buy premium".
        assert nv.regime_verdict(83.0, 24.8, 13.7, bars=12) == "neutral"

    def test_rv_trusted_after_warmup(self):
        assert nv.regime_verdict(83.0, 24.8, 13.7, bars=30) == "trend_buy"

    def test_bars_none_skips_guard(self):
        assert nv.regime_verdict(83.0, 24.8, 13.7) == "trend_buy"

    def test_straddle_bleed_vetoes_range_expansion(self):
        # 2026-10-16: a 157%-range tape with a −22.65% ATM straddle — long
        # premium LOST money, so the range branch must not call it buy-premium.
        assert nv.regime_verdict(157.4, 9.75, 10.88, straddle_pct=-22.65) == "range_sell_premium"

    def test_mild_bleed_does_not_veto_range_expansion(self):
        # −5% is inside the −15% bleed threshold → the range rule still wins,
        # but it now says "trend" (the tape is expanding), NOT "trend_buy":
        # a wide range alone is never evidence for buying premium.
        assert nv.regime_verdict(157.4, 9.75, 10.88, straddle_pct=-5.0) == "trend"

    def test_range_expansion_alone_is_never_trend_buy(self):
        # No vol ratio at all → the range branch can only say "trend".
        assert nv.regime_verdict(157.4, None, None) == "trend"

    def test_session_only_rv_is_not_used_for_the_verdict(self):
        # A session-only realised vol (no overnight gap) is biased low, so it
        # must not be able to call "buy premium" — nor "sell premium".
        assert nv.regime_verdict(80.0, 30.0, 15.0,
                                 rv_like_for_like=False) == "neutral"
        assert nv.regime_verdict(80.0, 5.0, 15.0,
                                 rv_like_for_like=False) == "neutral"
        # The same numbers ARE used once the figure is like-for-like.
        assert nv.regime_verdict(80.0, 30.0, 15.0) == "trend_buy"
        assert nv.regime_verdict(80.0, 5.0, 15.0) == "range_sell_premium"


class TestStraddle:
    def test_open_now_pct(self):
        rows = [
            {"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
            {"atm_ce_ltp": 110.0, "atm_pe_ltp": 120.0},
        ]
        assert nv.straddle_from_tape(rows) == (200.0, 230.0, 15.0)

    def test_skips_rows_with_dead_leg(self):
        rows = [
            {"atm_ce_ltp": None, "atm_pe_ltp": 100.0},
            {"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
            {"atm_ce_ltp": 0.0, "atm_pe_ltp": 0.0},
            {"atm_ce_ltp": 120.0, "atm_pe_ltp": 130.0},
        ]
        assert nv.straddle_from_tape(rows) == (200.0, 250.0, 25.0)

    def test_empty_returns_none(self):
        assert nv.straddle_from_tape([]) == (None, None, None)

    def test_tape_read_is_capped_at_100_pct(self):
        """A dead-leg artefact must never be published as a 300% move."""
        rows = [
            {"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
            {"atm_ce_ltp": 400.0, "atm_pe_ltp": 400.0},
        ]
        assert nv.straddle_from_tape(rows) == (200.0, 800.0, 100.0)


class TestStraddleReferenceSanity:
    """2026-11-03: pinned 23,550 (CE 56.5/PE 75.7 open), 23,810.85 spot.

    The reference printed ``+97.2%`` because the CALL had gone 260 pts
    in-the-money while the PUT was quoted at ₹0.05 — the strike had rolled away
    and one leg was dead. That is not a straddle move.
    """

    DEAD = {"strike": 23_550.0, "ce_open": 56.5, "pe_open": 75.7,
            "ce_ltp": 260.65, "pe_ltp": 0.05}

    def test_dead_leg_reference_is_rejected(self):
        assert nv.straddle_from_reference(self.DEAD, spot=23_810.85) == (
            None, None, None)

    def test_missing_or_zero_premium_is_rejected(self):
        for field in ("ce_open", "pe_open", "ce_ltp", "pe_ltp"):
            ref = dict(self.DEAD, pe_ltp=60.0)
            ref.pop(field)
            assert nv.straddle_from_reference(ref) == (None, None, None), field
            ref[field] = 0.0
            assert nv.straddle_from_reference(ref) == (None, None, None), field

    def test_pinned_strike_must_still_be_the_atm(self):
        ref = {"strike": 23_550.0, "ce_open": 56.5, "pe_open": 75.7,
               "ce_ltp": 100.0, "pe_ltp": 60.0}
        # 260 pts from spot -> the strike rolled, no reference read.
        assert nv.straddle_from_reference(ref, spot=23_810.85) == (
            None, None, None)
        # Spot still on the pinned strike -> one contract vs itself.
        start, now, pct = nv.straddle_from_reference(ref, spot=23_560.0)
        assert (start, now) == (132.2, 160.0)
        assert pct == pytest.approx(21.03, abs=0.01)

    def test_wide_but_valid_read_is_capped(self):
        ref = {"strike": 23_550.0, "ce_open": 30.0, "pe_open": 30.0,
               "ce_ltp": 300.0, "pe_ltp": 300.0}
        assert nv.straddle_from_reference(ref, spot=23_560.0) == (
            60.0, 600.0, 100.0)

    def test_open_premium_below_the_floor_is_rejected(self):
        ref = {"strike": 23_550.0, "ce_open": 5.0, "pe_open": 5.0,
               "ce_ltp": 5.0, "pe_ltp": 5.0}
        assert nv.straddle_from_reference(ref) == (None, None, None)


class TestComputeRegime:
    def test_full_block(self):
        candles = [_candle(f"09:{15 + i:02d}", 22100 + i, 22000 + i, 22050 + i)
                   for i in range(20)]
        rows = [{"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
                {"atm_ce_ltp": 80.0, "atm_pe_ltp": 90.0}]
        out = nv.compute_regime(candles=candles, baseline=200.0, iv=15.0,
                                tape_rows=rows)
        assert set(out) == {"verdict", "range_pts", "range_baseline_pts",
                            "range_pct", "session_range_pts", "rv", "iv",
                            "rv_iv_ratio", "rv_like_for_like",
                            "overnight_gap_pct", "bars", "warmup",
                            "straddle_open", "straddle_now", "straddle_pct"}
        assert out["range_pts"] == 119.0
        assert out["range_pct"] == pytest.approx(59.5, abs=0.01)
        assert out["straddle_open"] == 200.0
        assert out["straddle_now"] == 170.0
        assert out["bars"] == 20
        assert out["warmup"] is True  # 20 < REGIME_MIN_BARS
        # No previous close → the realised vol is session-only and the block
        # says so instead of pretending the ratio is like-for-like.
        assert out["rv_like_for_like"] is False
        assert out["overnight_gap_pct"] is None

    def test_rotated_reference_is_not_published(self):
        """The pinned 23,550 cannot price a straddle with spot at 23,810.85."""
        candles = [_candle(f"09:{15 + i:02d}", 22100 + i, 22000 + i, 22050 + i)
                   for i in range(20)]
        ref = {"strike": 23_550.0, "ce_open": 56.5, "pe_open": 75.7,
               "ce_ltp": 260.65, "pe_ltp": 0.05}
        tape = [{"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
                {"atm_ce_ltp": 90.0, "atm_pe_ltp": 95.0}]
        out = nv.compute_regime(candles=candles, baseline=200.0, iv=15.0,
                                tape_rows=tape, reference=ref, spot=23_810.85)
        # Falls back to the rolling ATM tape read instead of the +97.2% print.
        assert out["straddle_open"] == 200.0
        assert out["straddle_now"] == 185.0
        assert out["straddle_pct"] == pytest.approx(-7.5, abs=0.01)

    def test_previous_close_makes_the_rv_like_for_like(self):
        candles = [_candle(f"09:{15 + i:02d}", 22100 + i, 22000 + i, 22050 + i)
                   for i in range(20)]
        out = nv.compute_regime(candles=candles, baseline=200.0, iv=15.0,
                                prev_close=21_000.0)
        assert out["rv_like_for_like"] is True
        assert out["overnight_gap_pct"] is not None
        # The full-day figure is at least the session-only one (the overnight
        # gap only adds variance).
        session_only = nv.realized_vol_pct(candles)
        assert out["rv"] >= session_only



class TestStrengthVerdict:
    def test_thresholds(self):
        assert nv.strength_verdict(65) == "strong"
        assert nv.strength_verdict(100) == "strong"
        assert nv.strength_verdict(64) == "neutral"
        assert nv.strength_verdict(36) == "neutral"
        assert nv.strength_verdict(35) == "weak"
        assert nv.strength_verdict(0) == "weak"


class TestComputeStrength:
    def _series(self, start, step, n=60):
        return [
            _candle(f"{(9 * 60 + 15 + i) // 60:02d}:{(9 * 60 + 15 + i) % 60:02d}",
                    start + i * step + 1, start + i * step - 1, start + i * step)
            for i in range(n)]

    def test_rising_is_strong(self):
        candles = self._series(22000.0, 1.0)
        out = nv.compute_strength(candles, spot=22059.0)
        assert out["score"] == 100
        assert out["verdict"] == "strong"
        assert out["ema20"] is not None and out["ema50"] is not None
        assert out["rsi"] == 100.0
        assert out["pos_in_range"] == pytest.approx(0.98, abs=0.02)

    def test_falling_is_weak(self):
        candles = self._series(22100.0, -1.0)
        out = nv.compute_strength(candles, spot=22041.0)
        assert out["verdict"] == "weak"
        assert out["rsi"] == 0.0

    def test_empty_degrades_to_weak(self):
        out = nv.compute_strength([], spot=None)
        assert out["score"] == 0
        assert out["verdict"] == "weak"
        assert out["ema20"] is None and out["rsi"] is None
        assert out["pos_in_range"] is None

    def test_contract_keys(self):
        out = nv.compute_strength([], spot=None)
        assert set(out) == {"verdict", "score", "ema9", "ema20", "ema50",
                            "rsi", "pos_in_range"}

    def test_ema9_present_when_enough_closes(self):
        candles = self._series(22000.0, 1.0)
        out = nv.compute_strength(candles, spot=22059.0)
        assert out["ema9"] is not None
        assert out["ema9"] == pytest.approx(nv.ema(
            [c["close"] for c in candles], 9), abs=0.01)

    def test_ema9_none_with_few_closes(self):
        candles = self._series(22000.0, 1.0, n=8)
        out = nv.compute_strength(candles, spot=22007.0)
        assert out["ema9"] is None
        assert out["ema20"] is None


class TestEmaSeries:
    def test_length_and_seed(self):
        values = [float(i) for i in range(1, 11)]
        out = nv.ema_series(values, 3)
        assert len(out) == len(values)
        assert out[0] is None and out[1] is None
        assert all(v is not None for v in out[2:])

    def test_tail_matches_ema(self):
        values = [float(i) for i in range(1, 31)]
        for period in (9, 20):
            out = nv.ema_series(values, period)
            assert len(out) == len(values)
            assert out[-1] == pytest.approx(nv.ema(values, period))

    def test_insufficient_returns_all_none(self):
        assert nv.ema_series([1.0, 2.0], 3) == [None, None]
        assert nv.ema_series([], 9) == []

    def test_missing_close_stays_aligned(self):
        values = [1.0, 2.0, None, 4.0, 5.0, 6.0]
        out = nv.ema_series(values, 3)
        assert len(out) == len(values)
        assert out[2] is None



def _vix_payload(ltp=15.0, close=14.45, hi=15.2, lo=13.8):
    return {"status": "success", "data": {"NSE_INDEX:India VIX": {
        "ohlc": {"open": 14.12, "high": hi, "low": lo, "close": close},
        "last_price": ltp}}}


class TestVixFetcher:
    async def test_parses_and_caches(self):
        # `ohlc.close` is today's close, so the previous close must come from the
        # daily series. `_vix_payload` deliberately sets close == a DISTINCT value
        # so the old structural-0.00% bug would be caught here.
        calls = []

        async def fetch(path, params=None):
            calls.append(path)
            if "historical-candle" in path:
                return {"status": "success", "data": {"candles": [
                    ["2026-10-14T00:00:00+05:30", 14.0, 15.0, 13.8, 15.0],
                    ["2026-10-13T00:00:00+05:30", 14.0, 14.6, 13.9, 14.45],
                ]}}
            return _vix_payload()

        with patch("api.options.fetch_upstox", fetch):
            first = await nv.get_vix_block()
            second = await nv.get_vix_block()
        assert first == second
        assert first["ltp"] == 15.0
        assert first["prev_close"] == 14.45
        assert first["change_pct"] == pytest.approx(3.81, abs=0.01)
        assert first["day_high"] == 15.2 and first["day_low"] == 13.8
        assert len(calls) == 2  # one market quote + one daily series, then cached

    async def test_change_is_null_when_close_equals_last_price(self):
        """The old bug: close == last_price made change_pct a flat 0.00%."""
        async def fetch(path, params=None):
            if "historical-candle" in path:
                return {"status": "success", "data": {"candles": []}}
            return _vix_payload(ltp=14.85, close=14.85)

        with patch("api.options.fetch_upstox", fetch):
            block = await nv.get_vix_block()
        assert block["change_pct"] is None
        assert block["prev_close"] is None

    async def test_intraday_uses_newest_candle_as_previous_close(self):
        """Live session is not in the daily series yet → newest candle IS prev.

        Regression: taking candles[1] used the session before last, which made
        Oct 30 show Oct 28's close (16.25) instead of Oct 29's (15.12).
        """
        async def fetch(path, params=None):
            if "historical-candle" in path:
                return {"status": "success", "data": {"candles": [
                    ["2026-10-29T00:00:00+05:30", 16.25, 16.57, 15.09, 15.12],
                    ["2026-10-28T00:00:00+05:30", 16.4, 17.36, 15.54, 16.25],
                ]}}
            return _vix_payload(ltp=15.56, close=15.56, hi=15.66, lo=14.47)

        with patch("api.options.fetch_upstox", fetch):
            block = await nv.get_vix_block()
        assert block["prev_close"] == 15.12
        assert block["change_pct"] == pytest.approx(2.91, abs=0.01)
        assert block["day_high"] == 15.66 and block["day_low"] == 14.47

    async def test_closed_session_uses_the_older_candle(self):
        """Quote == newest close → completed session, prev is the next older."""
        async def fetch(path, params=None):
            if "historical-candle" in path:
                return {"status": "success", "data": {"candles": [
                    ["2026-10-30T00:00:00+05:30", 15.12, 15.7, 14.47, 15.3],
                    ["2026-10-29T00:00:00+05:30", 16.25, 16.57, 15.09, 15.12],
                ]}}
            return _vix_payload(ltp=15.3, close=15.3, hi=15.3, lo=15.3)

        with patch("api.options.fetch_upstox", fetch):
            block = await nv.get_vix_block()
        assert block["prev_close"] == 15.12
        assert block["change_pct"] == pytest.approx(1.19, abs=0.01)

    async def test_failure_returns_none(self):
        fetch = AsyncMock(side_effect=RuntimeError("boom"))
        with patch("api.options.fetch_upstox", fetch):
            assert await nv.get_vix_block() is None


class TestBaselineFetcher:
    async def test_fetches_once_per_day(self):
        payload = {"status": "success", "data": {"candles":
                   _const_session("2026-10-09", 22100, 22000)
                   + _const_session("2026-10-10", 22200, 22000)}}
        fetch = AsyncMock(return_value=payload)
        with patch("api.options.fetch_upstox", fetch):
            a = await nv.get_baseline_range("2026-10-13")
            b = await nv.get_baseline_range("2026-10-13")
            c = await nv.get_baseline_range("2026-10-14")
        assert a == b == 150.0
        assert c == 150.0  # cached value carries to the new day until refetch
        assert fetch.await_count == 2  # one per distinct day

    async def test_failure_caches_none(self):
        fetch = AsyncMock(side_effect=RuntimeError("boom"))
        with patch("api.options.fetch_upstox", fetch):
            assert await nv.get_baseline_range("2026-10-13") is None
            assert await nv.get_baseline_range("2026-10-13") is None
        fetch.assert_awaited_once()


class TestIntradayFetcher:
    async def test_normalizes_and_caches(self):
        payload = {"status": "success", "data": {"candles":
                   _const_session("2026-10-13", 22100, 22000, n=3)}}
        fetch = AsyncMock(return_value=payload)
        with patch("api.options.fetch_upstox", fetch):
            out = await nv.get_intraday_candles("2026-10-13")
            out2 = await nv.get_intraday_candles("2026-10-13")
        assert out == out2 and len(out) == 3
        fetch.assert_awaited_once()

    async def test_failure_returns_none(self):
        fetch = AsyncMock(side_effect=RuntimeError("boom"))
        with patch("api.options.fetch_upstox", fetch):
            assert await nv.get_intraday_candles("2026-10-13") is None



def _chain_payload():
    def side(ltp, close, oi, prev_oi, vol, iv=14.0):
        return {"market_data": {"ltp": ltp, "close_price": close, "oi": oi,
                                "prev_oi": prev_oi, "volume": vol},
                "option_greeks": {"iv": iv, "gamma": 0.001}}
    return {
        "underlying_spot_price": 22150.0,
        "data": [
            {"expiry": "2026-10-13", "strike_price": 22100.0,
             "call_options": side(120.0, 110.0, 1000, 800, 500),
             "put_options": side(90.0, 100.0, 2000, 1500, 900)},
            {"expiry": "2026-10-13", "strike_price": 22200.0,
             "call_options": side(80.0, 90.0, 1500, 1400, 300),
             "put_options": side(110.0, 100.0, 1800, 1700, 400)},
        ],
    }


class TestLiveComposition:
    async def test_live_report_carries_four_blocks(self, monkeypatch):
        import api.reports_api.nifty as nifty

        async def fake_fetch(endpoint, params=None):
            if "market-quote/ohlc" in endpoint:
                return _vix_payload()
            if "intraday" in endpoint:
                return {"data": {"candles": _const_session("2026-10-13", 22250, 22050, n=80)}}
            if "historical-candle" in endpoint:
                return {"data": {"candles":
                                 _const_session("2026-10-09", 22100, 22000)
                                 + _const_session("2026-10-10", 22200, 22000)}}
            return _chain_payload()

        monkeypatch.setattr("api.options.fetch_upstox", fake_fetch)
        monkeypatch.setattr(nifty, "_fetch_nifty_candles", lambda *a, **k: [])
        monkeypatch.setattr(nifty, "read_tape", lambda date: [
            {"atm_ce_ltp": 100.0, "atm_pe_ltp": 100.0},
            {"atm_ce_ltp": 110.0, "atm_pe_ltp": 120.0},
        ])
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")
        nifty._live_cache.clear()

        rep = await nifty.get_nifty_live(expiry="2026-10-13")

        for key in ("control", "regime", "vix", "strength"):
            assert key in rep, f"missing {key}"
        assert rep["control"]["gex_regime"] in ("long", "short", "flat")
        assert rep["vix"]["ltp"] == 15.0
        assert rep["regime"]["straddle_pct"] == 15.0
        assert rep["strength"]["score"] >= 0

    async def test_verdict_failure_never_breaks_live(self, monkeypatch):
        import api.reports_api.nifty as nifty

        async def fake_fetch(endpoint, params=None):
            raise RuntimeError("all network down")

        monkeypatch.setattr("api.options.fetch_upstox", fake_fetch)
        monkeypatch.setattr(nifty, "_fetch_nifty_candles", lambda *a, **k: [])
        monkeypatch.setattr(nifty, "read_tape", lambda date: [])
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")
        nifty._live_cache.clear()

        # Chain fetch fails first → the endpoint's own 502 contract still holds.
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as exc:
            await nifty.get_nifty_live(expiry="2026-10-13")
        assert exc.value.status_code == 502


class TestHv30Fetcher:
    """30-session realised vol from daily closes (one call per process day)."""

    @staticmethod
    def _payload(today_str, n=45):
        from datetime import datetime, timedelta
        base = datetime.strptime(today_str, "%Y-%m-%d")
        candles = []
        for i in range(n):
            day = (base - timedelta(days=i)).strftime("%Y-%m-%d")
            close = 25_000.0 + i * 3.0 + (i % 5) * 11.0
            candles.append([f"{day}T00:00:00+05:30", close - 5, close + 5,
                            close - 3, close])
        return {"status": "success", "data": {"candles": candles}}

    async def test_returns_positive_float_and_caches_per_day(self, monkeypatch):
        today = "2026-11-30"
        calls = []
        payload = self._payload(today)

        async def fake_fetch(path, params=None):
            calls.append(path)
            return payload

        monkeypatch.setattr(nv, "_fetch", fake_fetch)
        first = await nv.get_hv30(today)
        second = await nv.get_hv30(today)
        assert isinstance(first, float) and first > 0
        assert second == first
        assert len(calls) == 1  # cached, not one call per 30-second poll

        # The newest candle is dated today (a partial session) and must be
        # excluded; the cone is built from the completed sessions only.
        from api.options_rv import rv_cone_from_closes
        closes = [float(c[4]) for c in reversed(payload["data"]["candles"][1:])]
        expected = rv_cone_from_closes(closes, tenors=(30,))["tenors"][0]["current"]
        assert first == pytest.approx(expected)

    async def test_failure_caches_none_and_clear_resets(self, monkeypatch):
        calls = []

        async def fake_fetch(path, params=None):
            calls.append(path)
            raise RuntimeError("upstream down")

        monkeypatch.setattr(nv, "_fetch", fake_fetch)
        assert await nv.get_hv30("2026-11-30") is None
        attempted = len(calls)  # the three day-interval spellings are tried
        assert attempted > 0
        assert await nv.get_hv30("2026-11-30") is None
        assert len(calls) == attempted  # negative result cached too
        nv.clear_caches()
        assert await nv.get_hv30("2026-11-30") is None
        assert len(calls) == 2 * attempted

    async def test_unparseable_date_does_not_fetch(self, monkeypatch):
        calls = []

        async def fake_fetch(path, params=None):
            calls.append(path)
            return self._payload("2026-11-30")

        monkeypatch.setattr(nv, "_fetch", fake_fetch)
        assert await nv.get_hv30("not-a-date") is None
        assert calls == []


class TestResolveReportSpot:
    """Shared post-close spot helper used by the verdict/premium attachment."""

    @staticmethod
    def _tape(spot, *, frozen):
        row = {"t": "2026-11-30T15:39:41+05:30", "spot": spot}
        if frozen:
            row.update(cas=True, spot_frozen=True)
        return row

    def test_frozen_last_row_is_the_official_close(self):
        from api.reports_api.nifty import resolve_report_spot

        tape = [
            {"t": "2026-11-30T15:29:41+05:30", "spot": 25_971.55,
             "cas": True, "spot_frozen": True},
            self._tape(26_150.55, frozen=True),
        ]
        assert resolve_report_spot(tape, False) == (26_150.55, "close")

    def test_open_market_keeps_live(self):
        from api.reports_api.nifty import resolve_report_spot

        assert resolve_report_spot([self._tape(26_150.55, frozen=True)], True) == \
            (None, "live")

    def test_no_frozen_rows_is_unchanged(self):
        from api.reports_api.nifty import resolve_report_spot

        tape = [self._tape(25_971.55, frozen=False)]
        assert resolve_report_spot(tape, False) == (None, "live")
        assert resolve_report_spot([], False) == (None, "live")
