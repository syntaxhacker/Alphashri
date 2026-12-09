"""Pure tests for the NIFTY ``premium_edge`` block.

No network, no DB, no clock patching: every fixture is a synthetic chain and
every assertion is on the derived numbers, so a regression in the parity or
Black-76 maths cannot hide behind a mocked response.
"""

import json
import math

import pytest

from api.reports_api.premium_edge import compute_premium_edge

SESSION = "2026-11-30"
EXPIRY = "2026-12-01"
SPOT = 25_850.0


def _leg(price, iv=20.0, two_sided=True):
    if price is None or price <= 0:
        return {"ltp": 0.0, "bid_price": None, "ask_price": None, "iv": iv}
    if two_sided:
        return {"ltp": price, "bid_price": price * 0.995,
                "ask_price": price * 1.005, "iv": iv}
    return {"ltp": price, "bid_price": None, "ask_price": None, "iv": iv}


def _row(strike, ce=None, pe=None, iv=20.0, two_sided=True, base=400.0):
    """CE - PE = forward - K, so every strike implies the same parity forward."""
    call = base + (SPOT - strike) / 2.0 if ce is None else ce
    put = base - (SPOT - strike) / 2.0 if pe is None else pe
    return {"strike": float(strike),
            "ce": _leg(call, iv, two_sided),
            "pe": _leg(put, iv, two_sided)}


def _chain(strikes=None, forward=SPOT, iv=20.0, base=400.0):
    strikes = strikes or [25_650, 25_700, 25_750, 25_800, 25_850,
                          25_900, 25_950, 26_000, 26_050, 26_100, 26_150]
    rows = []
    for k in strikes:
        rows.append(_row(float(k),
                         ce=base + (forward - k) / 2.0,
                         pe=base - (forward - k) / 2.0,
                         iv=iv, base=base))
    return rows


def _atm_row(rows):
    return next(r for r in rows if r["strike"] == SPOT)


def _fair_fields(block):
    atm = block["atm"]
    return (atm["ce_fair"], atm["pe_fair"], atm["ce_rich_pct"],
            atm["pe_rich_pct"], atm["straddle_fair"],
            atm["straddle_rich_pct"])


def _tape_chain(rows):
    """Tape cell shape: [ce_ltp, pe_ltp, ce_oi, pe_oi, ce_vol, pe_vol]."""
    return {str(int(r["strike"])): [r["ce"]["ltp"], r["pe"]["ltp"],
                                    1000, 1000, 10, 10]
            for r in rows}


def _tape_row(t, spot, *, frozen=False, chain=None, **extra):
    # Real tape rows carry the contract they were written for; omitting it
    # would make a stale fixture indistinguishable from an unknown-contract
    # row, which the block now deliberately suppresses.
    row = {"t": t, "spot": spot, "expiry": EXPIRY}
    if frozen:
        row.update(cas=True, spot_frozen=True)
    if chain is not None:
        row["chain"] = chain
    row.update(extra)
    return row


def _closed_tape(chain):
    """15:15-15:39 are all flagged; the CAS print lands at 15:30."""
    return [
        _tape_row("2026-11-30T15:29:41+05:30", 25_971.55, frozen=True, chain=chain),
        _tape_row("2026-11-30T15:39:41+05:30", 26_150.55, frozen=True, chain=chain),
    ]


class TestParityForward:
    def test_recovers_known_forward_and_median_ignores_one_stale_quote(self):
        rows = _chain(forward=25_867.9)
        # One stale call inflates that strike's implied forward by 500 points;
        # a mean would move the answer, a median must not.
        rows[5]["ce"]["ltp"] += 500.0
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["forward"]["value"] == pytest.approx(25_867.9, abs=0.01)
        assert block["forward"]["strikes_used"] == 11
        assert block["forward"]["basis_pts"] == pytest.approx(17.9, abs=0.01)
        assert block["forward"]["basis_pct"] == pytest.approx(0.069, abs=0.001)
        assert block["warnings"] == []

    def test_fewer_than_five_strikes_degrades(self):
        rows = _chain(strikes=[25_800, 25_850, 25_900])
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["forward"]["value"] is None
        assert block["forward"]["strikes_used"] == 0
        assert "no_forward" in block["warnings"]
        assert all(v is None for v in _fair_fields(block))


class TestBlack76:
    def test_atm_call_put_and_straddle_fair_are_sane(self):
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, 20.0)
        atm = block["atm"]
        assert atm["strike"] == SPOT
        assert 50.0 < atm["ce_fair"] < 200.0
        assert 50.0 < atm["pe_fair"] < 200.0
        # Spot == forward == strike: call and put must be near-symmetric.
        assert abs(atm["ce_fair"] - atm["pe_fair"]) < 1.0
        assert 150.0 < atm["straddle_fair"] < 300.0
        assert atm["straddle_fair"] == pytest.approx(
            atm["ce_fair"] + atm["pe_fair"], abs=0.02)
        assert block["vol"]["source"] == "rv_cone_30"
        assert block["vol"]["degraded"] is False
        assert block["vol"]["hv30"] == 20.0

    def test_richness_sign_follows_market_above_or_below_fair(self):
        # Shift ATM CE and PE by the same amount: parity (C - P) is unchanged,
        # so the forward and the fairs stay put while the straddle moves.
        # Base 160 puts the ATM straddle near its ~216-point Black-76 fair.
        rich = _chain(base=160.0)
        atm_row = _atm_row(rich)
        atm_row["ce"]["ltp"] += 80.0
        atm_row["ce"]["bid_price"] += 80.0
        atm_row["ce"]["ask_price"] += 80.0
        atm_row["pe"]["ltp"] += 80.0
        atm_row["pe"]["bid_price"] += 80.0
        atm_row["pe"]["ask_price"] += 80.0
        above = compute_premium_edge(rich, SPOT, EXPIRY, SESSION, 20.0)

        cheap = _chain(base=160.0)
        cheap_row = _atm_row(cheap)
        cheap_row["ce"]["ltp"] -= 60.0
        cheap_row["ce"]["bid_price"] -= 60.0
        cheap_row["ce"]["ask_price"] -= 60.0
        cheap_row["pe"]["ltp"] -= 60.0
        cheap_row["pe"]["bid_price"] -= 60.0
        cheap_row["pe"]["ask_price"] -= 60.0
        below = compute_premium_edge(cheap, SPOT, EXPIRY, SESSION, 20.0)

        assert above["atm"]["ce_rich_pct"] > 0
        assert above["atm"]["pe_rich_pct"] > 0
        assert above["atm"]["straddle_rich_pct"] > 0
        assert below["atm"]["ce_rich_pct"] < 0
        assert below["atm"]["pe_rich_pct"] < 0
        assert below["atm"]["straddle_rich_pct"] < 0
        assert above["forward"]["value"] == below["forward"]["value"]

    def test_percentages_are_percent_units_not_fractions(self):
        rows = _chain(base=160.0)
        row = _atm_row(rows)
        row["ce"]["ltp"] += 80.0
        row["ce"]["bid_price"] += 80.0
        row["ce"]["ask_price"] += 80.0
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["atm"]["ce_rich_pct"] > 5.0
        assert 0.0 < block["vol"]["expected_move_pct"] < 3.0
        assert abs(block["vol"]["expected_move_pct"]
                   - abs(block["forward"]["basis_pct"])) < 3.0
        assert all(math.isfinite(v) for v in (
            block["forward"]["basis_pct"], block["vol"]["expected_move_pct"],
            block["atm"]["ce_rich_pct"]))

    def test_quote_uses_two_sided_mid_not_stale_ltp(self):
        rows = _chain()
        row = _atm_row(rows)
        row["ce"]["ltp"] = 100.0
        row["ce"]["bid_price"] = 110.0
        row["ce"]["ask_price"] = 120.0
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["atm"]["ce_ltp"] == pytest.approx(115.0)


class TestDegradation:
    def test_missing_hv30_keeps_forward_and_ltps_but_drops_all_fairs(self):
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, None)
        assert block["forward"]["value"] == pytest.approx(SPOT)
        assert block["atm"]["ce_ltp"] is not None
        assert block["atm"]["pe_ltp"] is not None
        assert all(v is None for v in _fair_fields(block))
        assert block["vol"]["degraded"] is True
        assert block["vol"]["source"] is None
        assert block["vol"]["hv30"] is None
        assert "hv_unavailable" in block["warnings"]
        assert block["vol"]["atm_iv"] == 20.0
        assert block["vol"]["iv_hv"] is None

    @pytest.mark.parametrize("bad_hv", [0.0, -5.0, float("nan"), float("inf")])
    def test_non_positive_or_non_finite_hv30_is_unavailable(self, bad_hv):
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, bad_hv)
        assert block["vol"]["degraded"] is True
        assert "hv_unavailable" in block["warnings"]
        assert all(v is None for v in _fair_fields(block))

    def test_expired_expiry_has_no_fairs_but_keeps_market(self):
        block = compute_premium_edge(_chain(), SPOT, "2026-11-29", SESSION, 20.0)
        assert block["dte"] == -1
        assert "expired" in block["warnings"]
        assert all(v is None for v in _fair_fields(block))
        assert block["forward"]["value"] is not None
        assert block["atm"]["ce_ltp"] is not None

    @pytest.mark.parametrize("expiry", [None, "", "not-a-date"])
    def test_missing_or_unparseable_expiry(self, expiry):
        block = compute_premium_edge(_chain(), SPOT, expiry, SESSION, 20.0)
        assert block["dte"] is None
        assert "dte_missing" in block["warnings"]
        assert all(v is None for v in _fair_fields(block))

    def test_dead_leg_is_skipped_and_flagged(self):
        rows = _chain()
        _atm_row(rows)["ce"] = _leg(None)
        # The next-nearest two-sided strike becomes ATM; the dead leg never
        # contributes to the forward or the straddle.
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["atm"]["strike"] != SPOT
        assert block["atm"]["ce_ltp"] is not None
        assert block["atm"]["straddle_mkt"] is not None
        assert block["forward"]["strikes_used"] == 10

    def test_single_usable_leg_at_atm_degrades_only_that_leg(self):
        rows = []
        for k in [25_800, 25_850, 25_900]:
            row = _row(float(k), pe=400.0)
            row["ce"] = _leg(None)  # no two-sided strike left
            rows.append(row)
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert "dead_quote" in block["warnings"]
        assert "no_forward" in block["warnings"]
        assert block["atm"]["strike"] == SPOT
        assert block["atm"]["ce_ltp"] is None
        assert block["atm"]["pe_ltp"] is not None
        assert block["atm"]["straddle_mkt"] is None
        assert all(v is None for v in _fair_fields(block))

    def test_empty_rows_and_zero_spot_never_raise(self):
        empty = compute_premium_edge([], SPOT, EXPIRY, SESSION, 20.0)
        assert "atm_missing" in empty["warnings"]
        assert empty["atm"]["strike"] is None
        zero = compute_premium_edge(_chain(), 0.0, EXPIRY, SESSION, 20.0)
        assert "no_forward" in zero["warnings"]
        assert "atm_missing" in zero["warnings"]
        assert zero["forward"]["value"] is None
        assert all(v is None for v in _fair_fields(zero))

    def test_malformed_rows_are_ignored(self):
        rows = _chain() + [None, 7, "bad", {"strike": None},
                           {"strike": float("nan")}]
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["forward"]["strikes_used"] == 11
        assert block["atm"]["strike"] == SPOT

    @pytest.mark.parametrize("bad_rows", [None, 7, object(), {"strike": 1}])
    def test_non_iterable_rows_never_raise(self, bad_rows):
        block = compute_premium_edge(bad_rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["atm"]["strike"] is None
        assert "atm_missing" in block["warnings"]

    def test_warnings_are_unique_and_ordered(self):
        block = compute_premium_edge([], 0.0, "not-a-date", SESSION, None)
        assert len(block["warnings"]) == len(set(block["warnings"]))
        assert block["warnings"] == [
            "hv_unavailable", "dte_missing", "no_forward", "atm_missing"]


class TestExpiryDay:
    """0-DTE: a one-session floor would double the fair and fake "cheap"."""

    EXPIRY_DAY_SESSION = "2026-12-01"

    @staticmethod
    def _expiry_day_block(hv=20.0):
        return compute_premium_edge(
            _chain(), SPOT, TestExpiryDay.EXPIRY_DAY_SESSION,
            TestExpiryDay.EXPIRY_DAY_SESSION, hv)

    def test_expiry_day_suppresses_fairs_but_keeps_market_forward_and_vol(self):
        block = self._expiry_day_block()
        assert block["dte"] == 0
        assert "expiry_day" in block["warnings"]
        assert "expired" not in block["warnings"]
        # No later consumer can print a misleading fair or rich comparison.
        assert all(v is None for v in _fair_fields(block))
        # The honest reads survive.
        assert block["forward"]["value"] is not None
        assert block["atm"]["strike"] == SPOT
        assert block["atm"]["ce_ltp"] is not None
        assert block["atm"]["pe_ltp"] is not None
        assert block["atm"]["straddle_mkt"] is not None
        assert block["vol"]["atm_iv"] == 20.0
        assert block["vol"]["iv_hv"] == pytest.approx(1.0)
        # sqrt(t) inherits the same one-day floor as the fair: omit it rather
        # than publish a full-session move for an option with hours left.
        assert block["vol"]["expected_move_pts"] is None
        assert block["vol"]["expected_move_pct"] is None

    def test_non_expiry_path_is_unchanged(self):
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, 20.0)
        assert block["dte"] == 1
        assert "expiry_day" not in block["warnings"]
        assert all(v is not None for v in _fair_fields(block))


class TestNestedIv:
    """The chain may expose IV under option_greeks rather than at top level."""

    @pytest.mark.parametrize("greeks_key", ["option_greeks", "optionGreeks"])
    def test_nested_greeks_iv_is_read_when_top_level_iv_is_absent(self, greeks_key):
        rows = _chain()
        row = _atm_row(rows)
        for side in ("ce", "pe"):
            leg = row[side]
            leg.pop("iv", None)
            leg[greeks_key] = {"iv": 26.79 if side == "ce" else 28.14}
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["vol"]["atm_iv"] == pytest.approx(27.465, abs=0.01)
        assert block["vol"]["iv_hv"] == pytest.approx(1.373, abs=0.001)

    def test_top_level_iv_wins_over_nested_greeks(self):
        rows = _chain()
        row = _atm_row(rows)
        for side in ("ce", "pe"):
            row[side]["option_greeks"] = {"iv": 99.0}
        block = compute_premium_edge(rows, SPOT, EXPIRY, SESSION, 20.0)
        assert block["vol"]["atm_iv"] == 20.0


class TestStaleCloseAndTrendConflict:
    def test_frozen_tail_reanchors_spot_rows_and_as_of_to_last_live_row(self):
        chain = _chain()
        tape = _closed_tape(_tape_chain(chain))
        # The passed chain is deliberately useless: the block must take its
        # rows from the last live tape row, not from the stale 15:39 chain.
        far = _chain(strikes=[20_000, 20_050, 20_100, 20_150, 20_200])
        block = compute_premium_edge(
            far, 26_150.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict="range_sell_premium",
            call_wall=25_950.0)

        assert block["stale"] is True
        assert block["spot"] == 25_971.55
        assert block["as_of"] == "2026-11-30T15:29:41+05:30"
        assert block["as_of_mode"] == "stale_close"
        assert "stale_close" in block["warnings"]
        assert "no_live_row" not in block["warnings"]
        # Fair values are KEPT, not nulled just because the session is over.
        assert all(v is not None for v in _fair_fields(block))
        assert block["atm"]["strike"] in (25_950.0, 26_000.0)
        assert block["forward"]["value"] is not None

    def test_earlier_unflagged_rows_do_not_win_over_last_pre_cas_print(self):
        # Real tapes have live rows before 15:15 AND flagged rows at 15:15-15:29
        # that still carry the continuous-session print. The 15:29 row is the
        # last live read, not the 15:14 one.
        chain = _tape_chain(_chain())
        tape = [_tape_row("2026-11-30T15:14:41+05:30", 25_963.7, chain=chain)]
        tape += _closed_tape(chain)
        block = compute_premium_edge(
            _chain(), 26_150.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False)
        assert block["spot"] == 25_971.55
        assert block["as_of"] == "2026-11-30T15:29:41+05:30"

    def test_open_market_keeps_the_live_read(self):
        tape = [_tape_row("2026-11-30T14:59:41+05:30", SPOT,
                          chain=_tape_chain(_chain()))]
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, 20.0,
                                     tape_rows=tape, market_open=True)
        assert block["stale"] is False
        assert block["spot"] == SPOT
        assert block["as_of_mode"] == "live"
        assert block["warnings"] == []

    def test_real_close_above_call_wall_while_fair_block_stays_last_live(self):
        """2026-11-30: fair anchor 25,971.55 sits between the walls; the
        official close 26,150.55 is above the 26,000 call wall. The conflict
        must follow the close, not the fair block's spot."""
        tape = _closed_tape(_tape_chain(_chain()))
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict="range_sell_premium",
            call_wall=26_000.0, put_wall=25_900.0,
            conflict_spot=26_150.55)
        assert block["trend_conflict"] is True
        assert block["conflict"] == "spot_above_call_wall"
        assert block["spot"] == 25_971.55  # fair block untouched
        assert block["stale"] is True
        assert block["as_of"] == "2026-11-30T15:29:41+05:30"
        assert all(v is not None for v in _fair_fields(block))

    def test_conflict_below_put_wall_uses_conflict_spot(self):
        tape = _closed_tape(_tape_chain(_chain()))
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict="range_sell_premium",
            put_wall=26_000.0, conflict_spot=25_950.0)
        # The fair spot 25,971.55 is ABOVE the wall: only the close-side
        # conflict spot 25,950 can produce this verdict.
        assert block["trend_conflict"] is True
        assert block["conflict"] == "spot_below_put_wall"
        assert block["spot"] == 25_971.55

    def test_no_conflict_uses_conflict_spot_not_the_fair_anchor(self):
        tape = _closed_tape(_tape_chain(_chain()))
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict="range_sell_premium",
            call_wall=25_960.0, conflict_spot=25_950.0)
        # Fair spot 25,971.55 is above the call wall, conflict spot 25,950 is
        # below it: no conflict when the report's spot is the test.
        assert block["trend_conflict"] is False
        assert block["conflict"] is None

    @pytest.mark.parametrize("verdict", ["trend_buy", "neutral", "trend", None])
    def test_no_conflict_outside_range_sell_premium(self, verdict):
        tape = _closed_tape(_tape_chain(_chain()))
        block = compute_premium_edge(
            _chain(), 26_150.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict=verdict,
            call_wall=25_950.0, put_wall=26_000.0,
            conflict_spot=26_150.55)
        assert block["trend_conflict"] is False
        assert block["conflict"] is None

    def test_conflict_spot_defaults_to_caller_spot(self):
        tape = _closed_tape(_tape_chain(_chain()))
        block = compute_premium_edge(
            _chain(), 26_150.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False, regime_verdict="range_sell_premium",
            call_wall=26_000.0)
        assert block["trend_conflict"] is True
        assert block["conflict"] == "spot_above_call_wall"
        assert block["spot"] == 25_971.55


class TestStaleTapeIv:
    """The tape chain has no greeks; use the row's own ATM IVs, strike-safe."""

    @staticmethod
    def _tape(atm_strike):
        chain = _tape_chain(_chain())
        live = _tape_row("2026-11-30T15:29:41+05:30", 25_971.55, frozen=True,
                         chain=chain, atm_strike=atm_strike,
                         atm_ce_iv=26.61, atm_pe_iv=14.36)
        return [live, _tape_row("2026-11-30T15:39:41+05:30", 26_150.55,
                                frozen=True, chain=chain)]

    def test_matching_atm_strike_uses_tape_ivs(self):
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0,
            tape_rows=self._tape(25_950.0), market_open=False)
        assert block["atm"]["strike"] == 25_950.0
        assert block["vol"]["atm_iv"] == pytest.approx(20.49, abs=0.01)
        assert block["vol"]["hv30"] == 20.0
        assert block["vol"]["iv_hv"] == pytest.approx(1.024, abs=0.001)
        assert block["vol"]["expected_move_pts"] > 0
        assert block["vol"]["expected_move_pct"] > 0
        assert math.isfinite(block["vol"]["expected_move_pts"])

    def test_mismatched_atm_strike_keeps_vol_null(self):
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0,
            tape_rows=self._tape(26_000.0), market_open=False)
        assert block["atm"]["strike"] == 25_950.0
        assert block["vol"]["atm_iv"] is None
        assert block["vol"]["iv_hv"] is None
        assert block["vol"]["expected_move_pts"] is None
        assert block["vol"]["expected_move_pct"] is None

    def test_chain_iv_wins_over_tape_iv(self):
        # No tape chain -> the caller's chain rows (which carry iv=20) survive.
        # A matching tape ATM IV must NOT overwrite that live reading.
        tape = [_tape_row("2026-11-30T15:29:41+05:30", 25_971.55, frozen=True,
                          atm_strike=25_950.0, atm_ce_iv=26.61,
                          atm_pe_iv=14.36),
                _tape_row("2026-11-30T15:39:41+05:30", 26_150.55, frozen=True)]
        block = compute_premium_edge(
            _chain(), 25_971.55, EXPIRY, SESSION, 20.0,
            tape_rows=tape, market_open=False)
        assert block["atm"]["strike"] == 25_950.0
        assert block["vol"]["atm_iv"] == 20.0

    def test_no_live_row_nulls_forward_and_fairs(self):
        tape = [_tape_row("2026-11-30T15:39:41+05:30", 26_150.55,
                          frozen=True, chain=_tape_chain(_chain()))]
        block = compute_premium_edge(
            _chain(), 26_150.55, EXPIRY, SESSION, 20.0, tape_rows=tape,
            market_open=False)
        assert block["stale"] is True
        assert "no_live_row" in block["warnings"]
        assert block["forward"]["value"] is None
        assert all(v is None for v in _fair_fields(block))
        assert block["spot"] == 26_150.55


class TestStaleExpiryRoll:
    """After a weekly roll the last live row still marks the OLD contract."""

    @staticmethod
    def _tape(expiry, *, with_ivs=True):
        chain = _tape_chain(_chain())
        extra = ({"atm_strike": 25_950.0, "atm_ce_iv": 26.61,
                  "atm_pe_iv": 14.36} if with_ivs else {})
        return [
            _tape_row("2026-12-01T15:27:36+05:30", 25_971.55, frozen=True,
                      chain=chain, expiry=expiry, **extra),
            _tape_row("2026-12-01T15:39:36+05:30", 26_150.55, frozen=True,
                      chain=chain, expiry=expiry),
        ]

    def test_rolled_report_expiry_does_not_price_old_live_marks(self):
        block = compute_premium_edge(
            _chain(), 26_150.55, "2026-12-08", "2026-12-01", 16.28,
            tape_rows=self._tape("2026-12-01"), market_open=False)
        assert block["stale"] is True
        assert block["as_of"] == "2026-12-01T15:27:36+05:30"
        # The block follows the tape row's contract, not the rolled report.
        assert block["expiry"] == "2026-12-01"
        assert block["dte"] == 0
        assert "stale_close" in block["warnings"]
        assert "expiry_day" in block["warnings"]
        # The old -84.33% comparison cannot reappear: every derived time
        # number is absent while the live marks stay intact.
        assert all(v is None for v in _fair_fields(block))
        assert block["vol"]["expected_move_pts"] is None
        assert block["vol"]["expected_move_pct"] is None
        assert block["forward"]["value"] is not None
        assert block["atm"]["ce_ltp"] is not None
        assert block["atm"]["pe_ltp"] is not None
        assert block["atm"]["straddle_mkt"] is not None
        assert block["vol"]["atm_iv"] == pytest.approx(20.49, abs=0.01)
        assert block["vol"]["iv_hv"] is not None

    def test_unknown_live_contract_suppresses_fairs_instead_of_mixing(self):
        block = compute_premium_edge(
            _chain(), 26_150.55, "2026-12-08", "2026-12-01", 16.28,
            tape_rows=self._tape(None), market_open=False)
        assert "live_expiry_missing" in block["warnings"]
        assert all(v is None for v in _fair_fields(block))
        assert block["vol"]["expected_move_pts"] is None
        assert block["vol"]["expected_move_pct"] is None
        assert block["atm"]["straddle_mkt"] is not None
        assert block["vol"]["atm_iv"] is not None

    def test_same_expiry_stale_row_keeps_fairs(self):
        # Rows stamped 2026-11-30 (the report's session) for the same expiry:
        # re-anchoring keeps dte == 1 and the normal fair/vol path.
        chain = _tape_chain(_chain())
        tape = [
            _tape_row("2026-11-30T15:29:41+05:30", 25_971.55, frozen=True,
                      chain=chain, expiry=EXPIRY, atm_strike=25_950.0,
                      atm_ce_iv=26.61, atm_pe_iv=14.36),
            _tape_row("2026-11-30T15:39:41+05:30", 26_150.55, frozen=True,
                      chain=chain, expiry=EXPIRY),
        ]
        block = compute_premium_edge(
            _chain(), 26_150.55, EXPIRY, SESSION, 20.0,
            tape_rows=tape, market_open=False)
        assert "expiry_day" not in block["warnings"]
        assert "live_expiry_missing" not in block["warnings"]
        assert all(v is not None for v in _fair_fields(block))
        assert block["vol"]["expected_move_pts"] is not None


class TestPayloadShape:
    def test_block_is_json_serialisable_with_finite_numbers(self):
        block = compute_premium_edge(_chain(), SPOT, EXPIRY, SESSION, 20.0)
        assert set(block) == {"as_of", "as_of_mode", "spot", "stale",
                              "trend_conflict", "conflict", "expiry", "dte",
                              "forward", "vol", "atm", "warnings"}
        assert set(block["forward"]) == {"value", "basis_pts", "basis_pct",
                                         "strikes_used"}
        assert set(block["vol"]) == {"atm_iv", "hv30", "iv_hv",
                                     "expected_move_pts", "expected_move_pct",
                                     "source", "degraded"}
        assert set(block["atm"]) == {"strike", "ce_ltp", "pe_ltp", "ce_fair",
                                     "pe_fair", "ce_rich_pct", "pe_rich_pct",
                                     "straddle_mkt", "straddle_fair",
                                     "straddle_rich_pct"}
        encoded = json.dumps(block, allow_nan=False)
        assert "NaN" not in encoded and "Infinity" not in encoded
        for section in ("forward", "vol", "atm"):
            for value in block[section].values():
                if isinstance(value, float):
                    assert math.isfinite(value)
        assert block["as_of"].startswith("2026-") or "+" in block["as_of"]
