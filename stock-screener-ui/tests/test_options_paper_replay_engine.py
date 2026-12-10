"""Tests for the multi-day option replay domain and chain providers.

The honesty contract from ``structure_engine`` is restated here as executable
checks: next-bar fill, no lookahead, held-strike marking, carried last prices
with an explicit unpriced flag, no weekend interpolation, costs from
``options_paper.costs`` and IST throughout.

Run: ``source .venv/bin/activate && python -m pytest
tests/test_options_paper_replay_engine.py -q``
"""

from __future__ import annotations

import copy
import json
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

pytestmark = pytest.mark.unit

import config
from options_paper import structures
from options_paper.costs import COSTS_VERSION, option_entry_cost
from options_paper.multi_day_replay import ReplayResult, build_replay
from options_paper.replay_data import (
    MAX_ROWS,
    ChainQuote,
    CompositeChainProvider,
    FileChainProvider,
    SnapshotChainProvider,
    UpstoxChainProvider,
    _bucket_bars,
    available_sessions,
)

IST = config.IST
T0 = datetime(2026, 11, 20, 9, 15, tzinfo=IST)
EXPIRY = "2026-11-23"


@pytest.fixture(autouse=True)
def _clear_replay_sessions_cache():
    """Each test gets a cold ``replay_sessions`` cache (fresh DB/files)."""
    from api.options_paper import service

    service._clear_sessions_cache()
    yield
    service._clear_sessions_cache()


@dataclass(frozen=True)
class DatedLeg(structures.ResolvedLeg):
    """A resolved leg that also carries the contract's underlying/expiry."""

    underlying: str = "IRFC"
    expiry: str = EXPIRY


def leg(action="BUY", opt="CE", strike=100.0, qty=1, lots=1, **kw):
    return DatedLeg(action=action, opt=opt, strike=strike, lots=lots,
                    qty=qty, **kw)


class FakeProvider:
    """Bars: list of ``(t, spot, {(strike, opt): (ltp, priced)})``."""

    def __init__(self, bars, expiry=EXPIRY, underlying="IRFC", source="fake"):
        self.expiry = expiry
        self.underlying = underlying
        self.source = source
        self.bars = []
        for t, spot, px in bars:
            tt = t if t.tzinfo else t.replace(tzinfo=IST)
            self.bars.append({"t": tt.astimezone(IST), "spot": float(spot),
                              "px": {(float(key[0]), key[1]):
                                     (float(value[0]), bool(value[1]))
                                     for key, value in px.items()}})

    def chain_at(self, underlying, expiry, ts):
        ts = ts if ts.tzinfo else ts.replace(tzinfo=IST)
        ts = ts.astimezone(IST)
        prior = [b for b in self.bars if b["t"] <= ts]
        if not prior:
            return None
        b = max(prior, key=lambda x: x["t"])
        premiums = {k: v[0] for k, v in b["px"].items() if v[1]}
        gaps = sum(1 for v in b["px"].values() if not v[1])
        return ChainQuote(t=b["t"], spot=b["spot"], expiry=self.expiry,
                          ladder=tuple(sorted({k[0] for k in b["px"]})),
                          premiums=premiums, source=self.source, gaps=gaps)

    def premium_series(self, underlying, expiry, strike, opt, from_ts, to_ts):
        lo = from_ts if from_ts.tzinfo else from_ts.replace(tzinfo=IST)
        hi = to_ts if to_ts.tzinfo else to_ts.replace(tzinfo=IST)
        lo, hi = lo.astimezone(IST), hi.astimezone(IST)
        out = []
        for b in self.bars:
            if not (lo <= b["t"] <= hi):
                continue
            ltp, priced = b["px"].get((float(strike), opt), (0.0, False))
            out.append((b["t"], ltp, priced))
        return out

    def premium_candles(self, underlying, expiry, strike, opt, from_ts, to_ts, interval_min=5):
        lo = from_ts if from_ts.tzinfo else from_ts.replace(tzinfo=IST)
        hi = to_ts if to_ts.tzinfo else to_ts.replace(tzinfo=IST)
        lo, hi = lo.astimezone(IST), hi.astimezone(IST)
        bars = []
        for b in self.bars:
            if not (lo <= b["t"] <= hi):
                continue
            ltp, priced = b["px"].get((float(strike), opt), (0.0, False))
            if not priced or ltp is None or ltp <= 0:
                continue
            bars.append((b["t"], float(ltp), float(ltp), float(ltp), float(ltp)))
        return _bucket_bars(bars, interval_min)


def spread_bars(n=5, unpriced_at=None):
    bars = []
    for i in range(n):
        buy = 8.0 + 0.5 * i
        sell = 3.0 + 0.2 * i
        bars.append((
            T0 + timedelta(minutes=i), 100.0 + i,
            {(100.0, "CE"): (buy, i != unpriced_at),
             (110.0, "CE"): (sell, True)},
        ))
    return bars


class FakeQuery:
    def __init__(self, rows):
        self.rows = list(rows)

    def filter(self, *a, **k):
        return self

    def order_by(self, *a):
        return self

    def limit(self, n):
        return FakeQuery(self.rows[:n])

    def all(self):
        return list(self.rows)


class FakeSession:
    def __init__(self, rows):
        self.rows = list(rows)

    def query(self, model):
        return FakeQuery(self.rows)

    def close(self):
        pass


def snap_row(minute, strike, side, ltp, spot=100.0):
    return SimpleNamespace(
        ts=T0 + timedelta(minutes=minute), underlying="IRFC", expiry=EXPIRY,
        strike=strike, side=side, ltp=ltp, spot=spot,
    )


class EmptyProvider:
    def chain_at(self, *a, **k):
        return None

    def premium_series(self, *a, **k):
        return []


# ---------------------------------------------------------------------------
# Honesty contract
# ---------------------------------------------------------------------------
def test_next_bar_fill_ignores_signal_bar_prices():
    bars = [
        (T0, 100.0, {(100.0, "CE"): (500.0, True)}),          # signal: absurd
        (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (8.0, True)}),
        (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (8.5, True)}),
    ]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=2),
                     FakeProvider(bars), lot_size=1, costs=False)

    assert r.skipped is None
    assert r.legs[0]["entryPremium"] == 8.0
    assert r.fill_time == T0 + timedelta(minutes=1)
    assert datetime.fromisoformat(r.frames[0]["t"]) == T0
    assert r.frames[0]["grossPnl"] == 0.0


def test_booked_entry_premium_wins_over_fill_bar_only_when_saved():
    """A saved leg booked at 63.6 must not reprice to the 241.05 fill print.

    Mirrors position #6: booked in the evening at 63.6, the tape's next
    session fill bar prints 241.05 and the last mark is 344. Saved-position
    replay (``use_booked_entry_premiums``) prices gross/net/costs from the
    booked premium while ``fillTime`` stays the first active frame; the
    default (preview) derivation still ignores the preset and uses the
    fill bar, so backdated orders cannot bypass the real-print check.
    """
    bars = [
        (T0, 100.0, {(100.0, "CE"): (500.0, True)}),                 # signal
        (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (241.05, True)}),
        (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (344.0, True)}),
    ]
    booked_leg = leg(qty=150, entry_premium=63.6)
    end = T0 + timedelta(minutes=2)

    saved = build_replay(
        [booked_leg], T0, end, FakeProvider(bars), lot_size=1,
        costs=False, use_booked_entry_premiums=True)
    assert saved.skipped is None
    assert saved.legs[0]["entryPremium"] == pytest.approx(63.6)
    assert saved.fill_time == T0 + timedelta(minutes=1)
    assert saved.frames[-1]["marks"]["100-CE"] == pytest.approx(344.0)
    assert saved.frames[-1]["grossPnl"] == pytest.approx((344.0 - 63.6) * 150)
    assert saved.frames[-1]["netPnl"] == pytest.approx((344.0 - 63.6) * 150)
    assert saved.total == pytest.approx((344.0 - 63.6) * 150)

    # Entry costs are computed from the booked premium (charges model
    # unchanged — same ``option_entry_cost`` at the booked input).
    saved_costs = build_replay(
        [booked_leg], T0, end, FakeProvider(bars), lot_size=1,
        costs=True, use_booked_entry_premiums=True)
    expected_costs = option_entry_cost(63.6, 150)["costs"]
    assert saved_costs.legs[0]["entryCosts"] == pytest.approx(
        expected_costs, abs=0.01)
    assert saved_costs.total == pytest.approx(
        (344.0 - 63.6) * 150 - expected_costs, abs=0.02)

    # Preview semantics unchanged: without the flag the preset is ignored
    # and the fill-bar print (241.05) is the entry premium.
    preview = build_replay(
        [booked_leg], T0, end, FakeProvider(bars), lot_size=1, costs=False)
    assert preview.skipped is None
    assert preview.legs[0]["entryPremium"] == pytest.approx(241.05)
    assert preview.frames[-1]["grossPnl"] == pytest.approx(
        (344.0 - 241.05) * 150)


def test_marks_stay_on_held_strike_not_drifting_atm():
    bars = []
    for i in range(4):
        spot = 100.0 + 10 * i
        bars.append((T0 + timedelta(minutes=i), spot, {
            (100.0, "CE"): (8.0 + i, True),
            (110.0, "CE"): (3.0 + i / 2, True),
            (round(spot / 10) * 10, "CE"): (1.0, True),
        }))
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    r = build_replay(legs, T0, T0 + timedelta(minutes=3),
                     FakeProvider(bars), lot_size=1, costs=False)

    marks = r.frames[-1]["marks"]
    assert set(marks) == {"100-CE", "110-CE"}
    assert marks["100-CE"] == 11.0
    assert marks["110-CE"] == 4.5


def test_missing_print_carries_last_price_and_flags_frame():
    r = build_replay([leg(strike=100.0), leg(action="SELL", strike=110.0)],
                     T0, T0 + timedelta(minutes=4),
                     FakeProvider(spread_bars(unpriced_at=2)), lot_size=1,
                     costs=False)

    gap = r.frames[2]
    assert gap["priced"] is False
    assert gap["marks"]["100-CE"] == 8.5       # last print was at minute 1
    assert gap["marks"]["110-CE"] == 3.4
    assert r.coverage["gaps"] >= 1
    assert datetime.fromisoformat(gap["t"]) in [datetime.fromisoformat(x)
                                                for x in r.coverage["gapList"]]


def test_no_synthetic_bars_across_weekend():
    fri = datetime(2026, 11, 20, 9, 15, tzinfo=IST)
    mon = datetime(2026, 11, 23, 9, 15, tzinfo=IST)
    bars = [
        (fri, 100.0, {(100.0, "CE"): (8.0, True)}),
        (fri + timedelta(minutes=1), 101.0, {(100.0, "CE"): (8.5, True)}),
        (mon, 102.0, {(100.0, "CE"): (9.0, True)}),
    ]
    r = build_replay([leg()], fri, mon, FakeProvider(bars), lot_size=1,
                     costs=False)

    dates = {datetime.fromisoformat(f["t"]).date() for f in r.frames}
    assert dates == {fri.date(), mon.date()}
    assert all(datetime.fromisoformat(f["t"]).weekday() < 5 for f in r.frames)


def test_costs_come_from_costs_module_and_net_pnl_subtracts_them():
    provider = FakeProvider(spread_bars())
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    kwargs = dict(entry_ts=T0, end_ts=T0 + timedelta(minutes=4),
                  provider=provider, lot_size=1)
    with_costs = build_replay(legs, costs=True, **kwargs)
    without = build_replay(legs, costs=False, **kwargs)

    last = with_costs.frames[-1]
    expected = sum(option_entry_cost(
        l["entryPremium"], l["qty"],
        is_short=(l["action"] == "SELL"))["costs"]
        for l in with_costs.legs)
    assert with_costs.costs_total == pytest.approx(expected, abs=0.01)
    assert last["netPnl"] == pytest.approx(last["grossPnl"] - expected, abs=0.01)
    assert without.costs_total == 0.0
    assert without.frames[-1]["netPnl"] == pytest.approx(
        without.frames[-1]["grossPnl"], abs=1e-9)


def test_entry_costs_do_not_depend_on_a_future_mark():
    bars = spread_bars()
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    kwargs = dict(legs=legs, entry_ts=T0, end_ts=T0 + timedelta(minutes=4),
                  lot_size=1, costs=True)
    early = build_replay(provider=FakeProvider(bars), **kwargs)
    changed_tail = list(bars)
    ts, spot, premiums = changed_tail[-1]
    changed_tail[-1] = (ts, spot, {key: (px * 4, priced)
                                   for key, (px, priced) in premiums.items()})
    late = build_replay(provider=FakeProvider(changed_tail), **kwargs)

    assert early.costs_total == pytest.approx(late.costs_total, abs=1e-9)
    assert early.frames[0]["netPnl"] == pytest.approx(
        late.frames[0]["netPnl"], abs=1e-9)


def test_legs_and_frames_carry_entry_costs_booked_at_fill():
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    r = build_replay(legs, T0, T0 + timedelta(minutes=4),
                     FakeProvider(spread_bars()), lot_size=1, costs=True)
    assert r.skipped is None
    payload = r.as_dict()

    assert [l["key"] for l in payload["legs"]] == ["100-CE", "110-CE"]
    for l in payload["legs"]:
        expected = option_entry_cost(
            l["entryPremium"], l["qty"], is_short=(l["action"] == "SELL"))
        assert l["entryCosts"] == pytest.approx(expected["costs"], abs=0.01)
        assert set(l["entryCostBreakdown"]) == {
            "brokerage", "txn", "sebi", "ipft", "gst", "stamp", "stt", "total"}
        for field, value in expected["breakdown"].items():
            assert l["entryCostBreakdown"][field] == pytest.approx(
                value, abs=0.01)
        assert l["entryCostBreakdown"]["total"] == pytest.approx(
            l["entryCosts"], abs=0.01)
        assert l["costsVersion"] == COSTS_VERSION

    assert payload["summary"]["entryCosts"] == pytest.approx(
        r.costs_total, abs=0.01)
    assert payload["summary"]["entryCosts"] == pytest.approx(
        sum(l["entryCosts"] for l in payload["legs"]), abs=0.02)
    assert payload["summary"]["costsVersion"] == COSTS_VERSION
    assert payload["summary"]["costsTotal"] == pytest.approx(
        payload["summary"]["entryCosts"], abs=1e-9)

    # Signal frame (minute 0), before the minute-1 fill: nothing booked yet.
    first = payload["frames"][0]
    assert first["chargesBooked"] == 0.0
    assert first["maxDrawdown"] == 0.0
    assert first["legs"] == {
        key: {"grossPnl": 0.0, "entryCostsBooked": 0.0, "netPnl": 0.0}
        for key in ("100-CE", "110-CE")
    }

    # Fill frame: gross is still flat (j > fill) but entry costs are booked
    # (j >= fill) — the preserved lookahead asymmetry.
    fill = payload["frames"][1]
    assert fill["grossPnl"] == 0.0
    assert fill["chargesBooked"] == pytest.approx(
        payload["summary"]["entryCosts"], abs=0.01)
    for l in payload["legs"]:
        cell = fill["legs"][l["key"]]
        assert cell["grossPnl"] == 0.0
        assert cell["entryCostsBooked"] == pytest.approx(
            l["entryCosts"], abs=0.01)
        assert cell["netPnl"] == pytest.approx(
            -cell["entryCostsBooked"], abs=0.01)
    assert fill["netPnl"] == pytest.approx(-fill["chargesBooked"], abs=0.01)
    assert fill["maxDrawdown"] == pytest.approx(
        fill["chargesBooked"], abs=0.01)

    # Last frame: aggregates are the sums of the per-leg values.
    last = payload["frames"][-1]
    assert set(last["legs"]) == set(last["marks"])
    # Aggregates are rounded once from raw per-leg values, so chargesBooked
    # matches summary entryCosts (same raw basis); the sum of the rounded
    # per-leg entryCosts can differ by a paise (0.36 vs 0.35 here).
    assert last["chargesBooked"] == pytest.approx(
        payload["summary"]["entryCosts"], abs=0.01)
    assert last["chargesBooked"] == pytest.approx(
        sum(l["entryCosts"] for l in payload["legs"]), abs=0.02)
    expected_gross = 0.0
    for l in payload["legs"]:
        sign = 1.0 if l["action"] == "BUY" else -1.0
        gross = sign * (last["marks"][l["key"]] - l["entryPremium"]) * l["qty"]
        expected_gross += gross
        cell = last["legs"][l["key"]]
        assert cell["grossPnl"] == pytest.approx(gross, abs=0.01)
        assert cell["netPnl"] == pytest.approx(
            gross - cell["entryCostsBooked"], abs=0.01)
    assert last["grossPnl"] == pytest.approx(expected_gross, abs=0.02)
    assert last["netPnl"] == pytest.approx(
        last["grossPnl"] - last["chargesBooked"], abs=0.02)

    # Exit costs are summary-bound only, never per-frame.
    assert all("exitCosts" not in frame for frame in payload["frames"])
    drawdowns = [frame["maxDrawdown"] for frame in payload["frames"]]
    assert drawdowns == sorted(drawdowns)


def test_frame_max_drawdown_is_running_peak_to_trough_of_equity():
    prices = [10.0, 10.0, 14.0, 6.0, 12.0]
    bars = [(T0 + timedelta(minutes=i), 100.0,
             {(100.0, "CE"): (price, True)})
            for i, price in enumerate(prices)]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=4),
                     FakeProvider(bars), lot_size=1, costs=False)

    assert r.skipped is None
    assert [f["netPnl"] for f in r.frames] == [0.0, 0.0, 4.0, -4.0, 2.0]
    assert [f["maxDrawdown"] for f in r.frames] == [0.0, 0.0, 0.0, 8.0, 8.0]
    assert r.as_dict()["summary"]["maxDrawdown"] == 8.0
    assert all(f["chargesBooked"] == 0.0 for f in r.frames)
    assert r.legs[0]["entryCosts"] == 0.0
    assert r.legs[0]["entryCostBreakdown"]["total"] == 0.0
    assert r.legs[0]["costsVersion"] == COSTS_VERSION


def test_staggered_leg_costs_booked_only_from_its_own_fill():
    @dataclass(frozen=True)
    class StaggeredLeg(DatedLeg):
        entry_time: object = None

    legs = [
        leg(strike=100.0),
        StaggeredLeg(action="SELL", opt="CE", strike=110.0, lots=1, qty=1,
                     entry_time=T0 + timedelta(minutes=2)),
    ]
    r = build_replay(legs, T0, T0 + timedelta(minutes=5),
                     FakeProvider(spread_bars(n=6)), lot_size=1, costs=True)
    assert r.skipped is None
    by_key = {l["key"]: l for l in r.legs}

    # Leg 2 signals at minute 2 and fills at minute 3 (next bar on the grid).
    before = r.frames[2]
    assert before["legs"]["110-CE"] == {
        "grossPnl": 0.0, "entryCostsBooked": 0.0, "netPnl": 0.0}
    assert before["chargesBooked"] == pytest.approx(
        by_key["100-CE"]["entryCosts"], abs=0.01)

    fill = r.frames[3]
    cell = fill["legs"]["110-CE"]
    assert cell["grossPnl"] == 0.0  # flat on its own fill frame
    assert cell["entryCostsBooked"] == pytest.approx(
        by_key["110-CE"]["entryCosts"], abs=0.01)
    assert fill["chargesBooked"] == pytest.approx(
        by_key["100-CE"]["entryCosts"] + by_key["110-CE"]["entryCosts"],
        abs=0.02)

    after = r.frames[4]["legs"]["110-CE"]
    # SELL leg: mark 3.8 at minute 4 vs its 3.6 fill premium at minute 3.
    assert after["grossPnl"] == pytest.approx(-0.2, abs=0.01)
    assert after["entryCostsBooked"] == pytest.approx(
        by_key["110-CE"]["entryCosts"], abs=0.01)


# ---------------------------------------------------------------------------
# Payoff (delegated to structures.py) and payload
# ---------------------------------------------------------------------------
def test_bull_call_spread_payoff_breakevens_and_max_pnl():
    bars = [(T0 + timedelta(minutes=i), 105.0, {
        (100.0, "CE"): (8.0, True), (110.0, "CE"): (3.0, True),
    }) for i in range(4)]
    r = build_replay([leg(strike=100.0), leg(action="SELL", strike=110.0)],
                     T0, T0 + timedelta(minutes=3), FakeProvider(bars),
                     lot_size=1, costs=False)

    assert r.skipped is None
    assert r.net_debit == pytest.approx(5.0, abs=1e-9)
    assert r.max_profit == pytest.approx(5.0, abs=1e-6)
    assert r.max_loss == pytest.approx(-5.0, abs=1e-6)
    assert r.breakevens == pytest.approx([105.0], abs=0.05)
    assert len(r.payoff["spots"]) == len(r.payoff["expiry"])

    payload = r.as_dict()
    assert payload["netDebit"] == pytest.approx(5.0, abs=1e-9)
    assert payload["breakevens"] == pytest.approx([105.0], abs=0.05)
    assert payload["coverage"]["frames"] == len(payload["frames"])
    assert payload["summary"]["maxDrawdown"] >= 0.0
    assert payload["maxProfitUnbounded"] is False
    assert payload["maxLossUnbounded"] is False
    json.dumps(payload)  # JSON-safe camelCase payload


def test_none_payoff_bounds_become_unbounded_flags(monkeypatch):
    """A ``None`` bound from the analytic payoff stays null, flagged unbounded."""
    bars = [(T0 + timedelta(minutes=i), 105.0, {
        (100.0, "CE"): (8.0, True), (110.0, "CE"): (3.0, True),
    }) for i in range(4)]
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    kwargs = dict(entry_ts=T0, end_ts=T0 + timedelta(minutes=3),
                  provider=FakeProvider(bars), lot_size=1, costs=False)

    monkeypatch.setattr(
        structures, "max_profit_loss", lambda *a, **k: (None, -5.0))
    unbounded_profit = build_replay(legs, **kwargs).as_dict()
    assert unbounded_profit["maxProfit"] is None
    assert unbounded_profit["maxProfitUnbounded"] is True
    assert unbounded_profit["maxLoss"] == pytest.approx(-5.0, abs=1e-9)
    assert unbounded_profit["maxLossUnbounded"] is False
    json.dumps(unbounded_profit)

    monkeypatch.setattr(
        structures, "max_profit_loss", lambda *a, **k: (5.0, None))
    unbounded_loss = build_replay(legs, **kwargs).as_dict()
    assert unbounded_loss["maxProfit"] == pytest.approx(5.0, abs=1e-9)
    assert unbounded_loss["maxProfitUnbounded"] is False
    assert unbounded_loss["maxLoss"] is None
    assert unbounded_loss["maxLossUnbounded"] is True
    json.dumps(unbounded_loss)


def test_ist_handling_with_naive_request():
    naive = T0.replace(tzinfo=None)
    bars = [(T0 + timedelta(minutes=i), 100.0, {(100.0, "CE"): (8.0, True)})
            for i in range(3)]
    r = build_replay([leg()], naive, (T0 + timedelta(minutes=2)).replace(tzinfo=None),
                     FakeProvider(bars), lot_size=1, costs=False)

    assert r.fill_time.utcoffset() == IST.utcoffset(None)
    assert all(datetime.fromisoformat(f["t"]).utcoffset() == IST.utcoffset(None)
               for f in r.frames)


def test_deterministic_output():
    kwargs = dict(entry_ts=T0, end_ts=T0 + timedelta(minutes=4),
                  provider=FakeProvider(spread_bars()), lot_size=1)
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    a = build_replay(legs, **kwargs).as_dict()
    b = build_replay(legs, **kwargs).as_dict()
    assert a == b


# ---------------------------------------------------------------------------
# Skipped reasons (never raise)
# ---------------------------------------------------------------------------
def test_skipped_no_fill_bar():
    bars = [(T0, 100.0, {(100.0, "CE"): (8.0, True)})]
    r = build_replay([leg()], T0, T0, FakeProvider(bars), lot_size=1)
    assert isinstance(r, ReplayResult)
    assert r.skipped == "no fill bar"


def test_skipped_leg_unpriced_at_entry():
    bars = [
        (T0, 100.0, {(100.0, "CE"): (8.0, True)}),
        (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (0.0, False)}),
        (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (8.5, True)}),
    ]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=2),
                     FakeProvider(bars), lot_size=1)
    assert r.skipped == "leg unpriced at entry"


def test_skipped_mixed_expiries():
    bars = [(T0 + timedelta(minutes=i), 100.0, {(100.0, "CE"): (8.0, True)})
            for i in range(3)]
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0,
                                   expiry="2026-11-30")]
    r = build_replay(legs, T0, T0 + timedelta(minutes=2),
                     FakeProvider(bars), lot_size=1)
    assert r.skipped == "mixed expiries"


def test_skipped_no_marks_after_entry():
    bars = [
        (T0, 100.0, {(100.0, "CE"): (8.0, True)}),
        (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (8.5, True)}),
        (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (0.0, False)}),
    ]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=2),
                     FakeProvider(bars), lot_size=1)
    assert r.skipped == "no marks after entry"


def test_skipped_codes_present_and_reason_text_unchanged():
    class _DownProvider:
        source = "down"

        def chain_at(self, *a, **k):
            return None

        def premium_series(self, *a, **k):
            raise NotImplementedError

    priced = {(100.0, "CE"): (8.0, True)}
    cases = [
        (build_replay([], T0, T0, FakeProvider([]), lot_size=1),
         "no legs", "no_legs"),
        (build_replay([leg()], T0, T0,
                      FakeProvider([(T0, 100.0, priced)]), lot_size=1),
         "no fill bar", "no_fill_bar"),
        (build_replay([leg()], T0, T0 + timedelta(minutes=2), FakeProvider([
            (T0, 100.0, priced),
            (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (0.0, False)}),
            (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (8.5, True)}),
        ]), lot_size=1), "leg unpriced at entry", "leg_unpriced_at_entry"),
        (build_replay([leg()], T0, T0 + timedelta(minutes=2), FakeProvider([
            (T0, 100.0, priced),
            (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (8.5, True)}),
            (T0 + timedelta(minutes=2), 100.0, {(100.0, "CE"): (0.0, False)}),
        ]), lot_size=1), "no marks after entry", "no_marks_after_entry"),
        (build_replay([leg(), leg(action="SELL", strike=110.0,
                                  expiry="2026-11-30")],
                      T0, T0 + timedelta(minutes=2),
                      FakeProvider([(T0 + timedelta(minutes=i), 100.0, priced)
                                    for i in range(3)]), lot_size=1),
         "mixed expiries", "mixed_expiries"),
        (build_replay([leg()], T0, T0 + timedelta(minutes=2),
                      _DownProvider(), lot_size=1),
         "provider unavailable", "provider_unavailable"),
    ]
    for result, reason, code in cases:
        assert result.skipped == reason
        assert result.skipped_code == code
        payload = result.as_dict()
        assert payload["skipped"] == reason
        assert payload["skippedCode"] == code
        assert payload["coverage"]["expectedFrames"] is None
        assert payload["coverage"]["cadenceSec"] is None
        assert payload["coverage"]["distinctDays"] == 0
        assert payload["coverage"]["marketState"] is None


def test_coverage_dense_grid_reports_expected_frames_and_cadence():
    bars = [(T0 + timedelta(minutes=i), 100.0,
             {(100.0, "CE"): (8.0 + i, True)}) for i in range(5)]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=4),
                     FakeProvider(bars), lot_size=1, costs=False)

    assert r.skipped is None
    assert r.as_dict()["skippedCode"] is None
    assert r.coverage["frames"] == 5
    assert r.coverage["expectedFrames"] == 5
    assert r.coverage["cadenceSec"] == 60
    assert r.coverage["distinctDays"] == 1
    assert r.coverage["marketState"] == "open"
    assert r.coverage["source"] == "fake"


def test_coverage_sparse_sunday_grid_is_honest_about_expectations():
    sun = datetime(2026, 11, 22, 9, 15, tzinfo=IST)  # a Sunday
    assert sun.weekday() == 6
    bars = [(sun + timedelta(minutes=m), 100.0,
             {(100.0, "CE"): (8.0, True)}) for m in (0, 1, 11)]
    r = build_replay([leg()], sun, sun + timedelta(minutes=11),
                     FakeProvider(bars), lot_size=1, costs=False)

    assert r.skipped is None
    # Deltas are 60s then 600s: median 330s is sparse, never a dense claim.
    assert r.coverage["cadenceSec"] == 330
    assert r.coverage["expectedFrames"] is None
    assert r.coverage["distinctDays"] == 1
    assert r.coverage["marketState"] == "weekend"
    assert r.coverage["source"] == "fake"

    eve = datetime(2026, 11, 20, 16, 0, tzinfo=IST)
    bars = [(eve + timedelta(minutes=i), 100.0,
             {(100.0, "CE"): (8.0, True)}) for i in range(3)]
    after = build_replay([leg()], eve, eve + timedelta(minutes=2),
                         FakeProvider(bars), lot_size=1, costs=False)
    assert after.coverage["marketState"] == "after-hours"

    pre = datetime(2026, 11, 23, 8, 0, tzinfo=IST)  # Monday before the open
    bars = [(pre + timedelta(minutes=i), 100.0,
             {(100.0, "CE"): (8.0, True)}) for i in range(3)]
    before = build_replay([leg()], pre, pre + timedelta(minutes=2),
                          FakeProvider(bars), lot_size=1, costs=False)
    assert before.coverage["marketState"] == "before-hours"


def test_frame_observed_at_tracks_carried_mark_origin():
    r = build_replay([leg(strike=100.0), leg(action="SELL", strike=110.0)],
                     T0, T0 + timedelta(minutes=4),
                     FakeProvider(spread_bars(unpriced_at=2)), lot_size=1,
                     costs=False)

    fresh = r.frames[1]
    assert fresh["spotObservedAt"] == (T0 + timedelta(minutes=1)).isoformat()
    assert fresh["markObservedAt"] == {
        "100-CE": (T0 + timedelta(minutes=1)).isoformat(),
        "110-CE": (T0 + timedelta(minutes=1)).isoformat(),
    }

    gap = r.frames[2]
    assert gap["priced"] is False
    assert gap["marks"]["100-CE"] == 8.5  # carried value, unchanged semantics
    # The stale mark's origin stays at its last priced print (minute 1),
    # while the priced leg and the spot move to minute 2.
    assert gap["markObservedAt"]["100-CE"] == (
        T0 + timedelta(minutes=1)).isoformat()
    assert gap["markObservedAt"]["110-CE"] == (
        T0 + timedelta(minutes=2)).isoformat()
    assert gap["spotObservedAt"] == (T0 + timedelta(minutes=2)).isoformat()


def test_spot_observed_at_is_null_when_provider_has_no_spot():
    class _NoSpotProvider(FakeProvider):
        def chain_at(self, *a, **k):
            return None

    bars = [(T0 + timedelta(minutes=i), 100.0,
             {(100.0, "CE"): (8.0 + i, True)}) for i in range(3)]
    r = build_replay([leg()], T0, T0 + timedelta(minutes=2),
                     _NoSpotProvider(bars), lot_size=1, costs=False)

    assert r.skipped is None
    assert all(f["spot"] == 0.0 for f in r.frames)
    assert all(f["spotObservedAt"] is None for f in r.frames)
    assert r.frames[-1]["markObservedAt"]["100-CE"] == (
        T0 + timedelta(minutes=2)).isoformat()


# ---------------------------------------------------------------------------
# Providers
# ---------------------------------------------------------------------------
def test_snapshot_provider_chain_and_series_with_fake_session():
    rows = [
        snap_row(0, 100.0, "CE", 8.0, spot=100.0),
        snap_row(0, 110.0, "PE", 2.0, spot=100.0),
        snap_row(1, 100.0, "CE", None, spot=101.0),
        snap_row(1, 110.0, "PE", 2.5, spot=101.0),
    ]
    p = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))

    q = p.chain_at("IRFC", EXPIRY, T0 + timedelta(minutes=1))
    assert q is not None and q.source == "snapshot"
    assert q.spot == 101.0 and q.ladder == (100.0, 110.0)
    assert q.premiums[(110.0, "PE")] == 2.5
    assert q.t.utcoffset() == IST.utcoffset(None)

    series = p.premium_series("IRFC", EXPIRY, 100.0, "CE", T0,
                              T0 + timedelta(minutes=1))
    assert len(series) == 2
    assert series[0][1] == 8.0 and series[0][2] is True
    assert series[1][1] == 8.0 and series[1][2] is False


def test_spot_at_matches_chain_at_spot_for_snapshot_and_file(tmp_path):
    """Spot-only reads must agree with the full ladder quote's spot."""
    rows = [
        snap_row(0, 100.0, "CE", 8.0, spot=100.0),
        snap_row(1, 100.0, "CE", None, spot=101.0),
        snap_row(1, 110.0, "PE", 2.5, spot=101.0),
    ]
    snap = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))
    for probe in (T0, T0 + timedelta(minutes=1), T0 + timedelta(minutes=9)):
        quote = snap.chain_at("IRFC", EXPIRY, probe)
        got = snap.spot_at("IRFC", EXPIRY, probe)
        if quote is None:
            assert got is None
        else:
            assert got == (quote.spot, quote.t)
    # Before any row exists there is no observation at all.
    assert snap.spot_at("IRFC", EXPIRY, T0 - timedelta(minutes=1)) is None

    _write_chain_file(
        tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl",
        spot=100.0, count=3)
    file_provider = FileChainProvider(root=tmp_path)
    for probe in (T0, T0 + timedelta(minutes=1, seconds=30),
                  T0 + timedelta(minutes=9)):
        quote = file_provider.chain_at("IRFC", EXPIRY, probe)
        got = file_provider.spot_at("IRFC", EXPIRY, probe)
        if quote is None:
            assert got is None
        else:
            assert got == (quote.spot, quote.t)


def test_snapshot_readers_use_newest_window_not_oldest_rows(db, tmp_path):
    """A global oldest-first cap hides the requested window in a large table."""
    from db.models.option_snapshot import OptionChainSnapshot

    class _Borrowed:
        def __init__(self, real):
            self._real = real

        def query(self, *args, **kwargs):
            return self._real.query(*args, **kwargs)

        def close(self):
            pass

    old_base = datetime(2026, 11, 1, 9, 15)      # naive IST wall clock in SQLite
    target = datetime(2026, 11, 20, 9, 47)
    rows = []
    for i in range(MAX_ROWS + 8):
        ts = old_base - timedelta(minutes=i)
        rows.append(OptionChainSnapshot(
            ts=ts, underlying="IRFC", expiry=EXPIRY, strike=99.0, side="CE",
            ltp=1.0, spot=99.0, session_date=ts.date().isoformat(),
        ))
    for i in range(8):
        ts = target + timedelta(minutes=i)
        for strike, ltp in ((100.0, 8.0), (110.0, 3.0)):
            rows.append(OptionChainSnapshot(
                ts=ts, underlying="IRFC", expiry=EXPIRY, strike=strike, side="CE",
                ltp=ltp, spot=100.0 + i, session_date=ts.date().isoformat(),
            ))
    db.add_all(rows)
    db.commit()

    provider = SnapshotChainProvider(session_factory=lambda: _Borrowed(db))
    at = (target + timedelta(seconds=30)).replace(tzinfo=IST)
    quote = provider.chain_at("IRFC", EXPIRY, at)
    assert quote is not None
    assert timedelta(0) <= quote.t - target.replace(tzinfo=IST) <= timedelta(minutes=1)
    assert quote.spot == 100.0
    assert quote.premiums[(100.0, "CE")] == 8.0

    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", target.replace(tzinfo=IST),
        (target + timedelta(minutes=7)).replace(tzinfo=IST),
    )
    assert len(series) == 8
    assert [point[1] for point in series] == [8.0] * 8
    assert all(point[2] for point in series)

    from api.options_paper import service

    assert "2026-11-20" in available_sessions(
        "IRFC", root=tmp_path, session_factory=lambda: _Borrowed(db))
    assert service.resolve_expiry(db, "IRFC", "2026-11-20") == EXPIRY
    assert any(s["date"] == "2026-11-20" for s in service.replay_sessions(db))


def test_file_provider_reads_recorded_jsonl(tmp_path):
    d = tmp_path / "options_chain10s" / "IRFC"
    d.mkdir(parents=True)
    rows = [
        {"t": (T0 + timedelta(minutes=i)).isoformat(), "spot": 100.0 + i,
         "expiry": EXPIRY,
         "rows": [[100.0, 8.0 + i, 10, 1, 2.0, 5, 0],
                  [110.0, 3.0, 8, 1, 4.0, 6, 0]]}
        for i in range(3)
    ]
    (d / "2026-11-20.jsonl").write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    p = FileChainProvider(root=tmp_path)
    q = p.chain_at("IRFC", EXPIRY, T0 + timedelta(minutes=1))
    assert q is not None and q.source == "file"
    assert q.spot == 101.0 and q.ladder == (100.0, 110.0)
    assert q.premiums[(100.0, "CE")] == 9.0
    assert q.t.utcoffset() == IST.utcoffset(None)

    series = p.premium_series("IRFC", EXPIRY, 110.0, "PE", T0,
                              T0 + timedelta(minutes=2))
    assert [x[1] for x in series] == [4.0, 4.0, 4.0]
    assert all(x[2] for x in series)


def _write_chain_file(path, spot, start=T0, count=3):
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = [
        {"t": (start + timedelta(minutes=i)).isoformat(), "spot": spot + i,
         "expiry": EXPIRY,
         "rows": [[100.0, 8.0 + i, 10, 1, 2.0, 5, 0],
                  [110.0, 3.0, 8, 1, 4.0, 6, 0]]}
        for i in range(count)
    ]
    path.write_text(
        "\n".join(json.dumps(row) for row in rows) + "\n", encoding="utf-8"
    )


def test_file_provider_reads_flat_nifty_layout(tmp_path):
    _write_chain_file(
        tmp_path / "nifty_chain10s" / "2026-11-20.jsonl", spot=25000.0
    )
    provider = FileChainProvider(root=tmp_path)

    quote = provider.chain_at("NIFTY", EXPIRY, T0 + timedelta(minutes=1))
    assert quote is not None and quote.source == "file"
    assert quote.spot == 25001.0
    assert quote.premiums[(100.0, "CE")] == 9.0

    sessions = available_sessions(
        "NIFTY", root=tmp_path, session_factory=lambda: FakeSession([])
    )
    assert sessions == ["2026-11-20"]


def test_file_provider_prefers_per_symbol_over_flat_nifty(tmp_path):
    _write_chain_file(
        tmp_path / "nifty_chain10s" / "2026-11-20.jsonl", spot=25000.0
    )
    _write_chain_file(
        tmp_path / "options_chain10s" / "NIFTY" / "2026-11-20.jsonl",
        spot=26000.0,
    )
    provider = FileChainProvider(root=tmp_path)

    quote = provider.chain_at("NIFTY", EXPIRY, T0)
    assert quote is not None
    assert quote.spot == 26000.0


def test_file_provider_session_stats_counts_distinct_frames(tmp_path):
    path = tmp_path / "nifty_chain10s" / "2026-11-20.jsonl"
    _write_chain_file(path, spot=25000.0)
    # Duplicate the first timestamp: rows must not inflate the frame count.
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps({
            "t": T0.isoformat(), "spot": 25000.0, "expiry": EXPIRY,
            "rows": [[100.0, 8.0, 10, 1, 2.0, 5, 0]],
        }) + "\n")
    provider = FileChainProvider(root=tmp_path)

    frames, replayable = provider.session_stats(
        "NIFTY", datetime(2026, 11, 20).date()
    )
    assert frames == 3
    assert replayable is True


def test_available_sessions_from_db_and_files(tmp_path):
    d = tmp_path / "options_chain10s" / "IRFC"
    d.mkdir(parents=True)
    (d / "2026-11-19.jsonl").write_text("{}\n", encoding="utf-8")
    rows = [snap_row(0, 100.0, "CE", 8.0)]
    sessions = available_sessions(
        "IRFC", root=tmp_path, session_factory=lambda: FakeSession(rows))
    assert sessions == ["2026-11-19", "2026-11-20"]


def test_composite_reports_serving_source():
    p = CompositeChainProvider([
        EmptyProvider(),
        FakeProvider([(T0 + timedelta(minutes=i), 100.0,
                       {(100.0, "CE"): (8.0, True)}) for i in range(3)]),
    ])
    assert p.chain_at("IRFC", EXPIRY, T0).source == "fake"
    assert p.premium_series("IRFC", EXPIRY, 100.0, "CE", T0,
                            T0 + timedelta(minutes=2))
    assert p.last_sources["chain_at"] == "fake"
    assert p.last_sources["premium_series"] == "fake"


def test_upstox_provider_has_explicit_seam_and_bounded_window():
    p = UpstoxChainProvider()
    with pytest.raises(NotImplementedError):
        p.chain_at("IRFC", EXPIRY, T0)
    with pytest.raises(NotImplementedError):
        p.premium_series("IRFC", EXPIRY, 100.0, "CE", T0, T0)

    calls = []

    def resolve_key(underlying, expiry, strike, opt):
        return f"NSE_FO|{underlying}-{strike:g}-{opt}"

    def fetch_candles(key, lo, hi):
        calls.append((key, lo, hi))
        return [(lo + timedelta(minutes=i), 8.0 + i) for i in range(2)]

    p2 = UpstoxChainProvider(resolve_key=resolve_key,
                             fetch_candles=fetch_candles, enabled=True)
    far_past = T0 - timedelta(days=90)
    series = p2.premium_series("IRFC", EXPIRY, 100.0, "CE", far_past, T0)
    assert series
    assert calls[0][1] >= T0 - p2.MAX_WINDOW
    assert all(s[2] is True for s in series)


def test_file_provider_rejects_path_traversal(tmp_path):
    from options_paper.replay_data import FileChainProvider

    provider = FileChainProvider(root=tmp_path)
    for hostile in ("../secret", "..", "A/B", "A" * 40):
        with pytest.raises(ValueError):
            provider._path(hostile, datetime(2026, 11, 17).date())


# ---------------------------------------------------------------------------
# Composite premium_series: merge across providers, priority order, no dupes
# ---------------------------------------------------------------------------
class _ListProvider:
    """Minimal provider returning a fixed series; ignores the window."""

    def __init__(self, series, source):
        self.series = list(series)
        self.source = source

    def chain_at(self, *a, **k):
        return None

    def premium_series(self, *a, **k):
        return list(self.series)


def _nifty_snap_row(ts, expiry, strike, side, ltp, spot=25700.0):
    return SimpleNamespace(
        ts=ts, underlying="NIFTY", expiry=expiry, strike=strike, side=side,
        ltp=ltp, spot=spot,
    )


def test_composite_single_newer_snapshot_mark_merges_with_full_file_tape(tmp_path):
    """A lone newer snapshot mark must not hide the recorded entry-session tape."""
    expiry = "2026-12-08"
    day = "2026-12-04"
    path = tmp_path / "options_chain10s" / "NIFTY" / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)
    tape_rows = [
        {"t": (base + timedelta(minutes=i)).isoformat(), "spot": 25700.0 + i,
         "expiry": expiry,
         "rows": [[25700.0, 100.0 + i, 0, 0, 100.0 + i, 0, 0]]}
        for i in range(4)
    ]
    path.write_text(
        "\n".join(json.dumps(r) for r in tape_rows) + "\n", encoding="utf-8"
    )
    file_provider = FileChainProvider(root=tmp_path)

    # Snapshot has exactly one mark, on a NEWER day, same contract.
    newer = base + timedelta(days=1, hours=10, minutes=3)
    snapshot = SnapshotChainProvider(session_factory=lambda: FakeSession([
        _nifty_snap_row(newer, expiry, 25700.0, "CE", 9.9),
    ]))
    composite = CompositeChainProvider([snapshot, file_provider])

    hi = newer
    series = composite.premium_series(
        "NIFTY", expiry, 25700.0, "CE", base, hi
    )
    stamps = [t for t, _, _ in series]
    assert stamps == sorted(stamps)
    assert len(stamps) == len(set(stamps))
    # full file tape preserved...
    assert base in stamps
    assert base + timedelta(minutes=1) in stamps
    assert base + timedelta(minutes=2) in stamps
    assert base + timedelta(minutes=3) in stamps
    # ...and the snapshot still contributes its own newer mark
    assert newer in stamps
    assert series[-1][0] == newer and series[-1][1] == 9.9
    assert composite.last_sources["premium_series"] == "snapshot+file"

    # replayable: signal bar, next-bar fill, priced mark after the fill
    replay = build_replay(
        legs=[leg(action="SELL", opt="CE", strike=25700.0, qty=65,
                  underlying="NIFTY", expiry=expiry)],
        entry_ts=base, end_ts=base + timedelta(minutes=3),
        provider=composite, lot_size=65, slippage_ticks=0.0, costs=False,
        underlying="NIFTY", expiry=expiry,
    )
    assert replay.skipped is None
    assert replay.fill_time == base + timedelta(minutes=1)


def test_composite_duplicate_timestamp_prefers_earlier_provider():
    """Same instant from two providers: the earlier provider's mark wins."""
    t = T0
    first = _ListProvider([(t, 8.0, True)], "snapshot")
    second = _ListProvider(
        [(t, 99.0, True), (t + timedelta(minutes=1), 9.0, True)], "file"
    )
    composite = CompositeChainProvider([first, second])
    series = composite.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, T0 + timedelta(minutes=5)
    )
    assert series == [(t, 8.0, True), (t + timedelta(minutes=1), 9.0, True)]
    # no duplicate timestamps; earlier provider's value kept on the collision
    stamps = [s[0] for s in series]
    assert len(stamps) == len(set(stamps))
    assert 99.0 not in [s[1] for s in series]
    assert composite.last_sources["premium_series"] == "snapshot+file"


# ---------------------------------------------------------------------------
# File session discovery: expiry from recorded rows, session stays replayable
# ---------------------------------------------------------------------------
def _write_file_session(root, underlying, day, expiry, strike=25700.0, count=4):
    path = root / "options_chain10s" / underlying / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)
    rows = [
        {"t": (base + timedelta(minutes=i)).isoformat(), "spot": strike + i,
         "expiry": expiry, "rows": [[strike, 100.0 + i, 0, 0, 100.0 + i, 0, 0]]}
        for i in range(count)
    ]
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    return path


def _patch_file_root(monkeypatch, service, root):
    monkeypatch.setattr(
        service, "FileChainProvider",
        lambda *a, **k: FileChainProvider(root=root),
    )
    monkeypatch.setattr(service, "available_sessions", lambda *a, **k: ["2026-12-04"])


def test_file_session_discovery_exposes_file_expiry(db, tmp_path, monkeypatch):
    from api.options_paper import service

    _write_file_session(tmp_path, "NIFTY", "2026-12-04", "2026-12-08")
    _patch_file_root(monkeypatch, service, tmp_path)

    sessions = service.replay_sessions(db)
    row = next(
        s for s in sessions
        if s["underlying"] == "NIFTY" and s["date"] == "2026-12-04"
    )
    assert row["expiry"] == "2026-12-08"
    # chain-at resolves the same expiry from the file rows, not an empty string
    assert service.resolve_expiry(db, "NIFTY", "2026-12-04") == "2026-12-08"


def test_file_session_remains_replayable(db, tmp_path, monkeypatch):
    from api.options_paper import service

    _write_file_session(tmp_path, "NIFTY", "2026-12-04", "2026-12-08")
    _patch_file_root(monkeypatch, service, tmp_path)

    sessions = service.replay_sessions(db)
    row = next(
        s for s in sessions
        if s["underlying"] == "NIFTY" and s["date"] == "2026-12-04"
    )
    assert row["replayable"] is True
    assert row["source"] == "chain10s"
    assert row["frames"] >= 3
    assert row["expiry"] == "2026-12-08"


def test_file_session_usable_frames_are_per_expiry(db, tmp_path, monkeypatch):
    from api.options_paper import service

    day = "2026-12-04"
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)

    def frame(minutes, expiry, priced):
        px = 100.0 if priced else 0.0
        return {
            "t": (base + timedelta(minutes=minutes)).isoformat(),
            "spot": 25700.0, "expiry": expiry,
            "rows": [[25700.0, px, 0, 0, px, 0, 0]],
        }

    expiry_a, expiry_b, expiry_c = "2026-12-08", "2026-12-15", "2026-12-22"
    rows = (
        [frame(i, expiry_a, True) for i in range(4)]
        + [frame(1, expiry_b, True), frame(3, expiry_b, True),
           frame(4, expiry_b, False)]
        + [frame(0, expiry_c, False), frame(2, expiry_c, False)]
    )
    path = tmp_path / "options_chain10s" / "NIFTY" / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    _patch_file_root(monkeypatch, service, tmp_path)

    usable = FileChainProvider(root=tmp_path).session_usable_by_expiry(
        "NIFTY", datetime(2026, 12, 4).date()
    )
    assert usable[expiry_a] == [base + timedelta(minutes=i) for i in range(4)]
    assert usable[expiry_b] == [
        base + timedelta(minutes=1), base + timedelta(minutes=3)
    ]
    assert expiry_c not in usable

    sessions = service.replay_sessions(db)
    by_expiry = {
        s["expiry"]: s for s in sessions
        if s["underlying"] == "NIFTY" and s["date"] == day
    }
    # `frames` stays pooled across expiries: five distinct timestamps that day.
    assert by_expiry[expiry_a]["frames"] == 5
    assert by_expiry[expiry_a]["usableFrames"] == 4
    assert by_expiry[expiry_a]["firstTs"] == (base).isoformat()
    assert by_expiry[expiry_a]["lastTs"] == (
        base + timedelta(minutes=3)
    ).isoformat()

    assert by_expiry[expiry_b]["frames"] == 5
    assert by_expiry[expiry_b]["usableFrames"] == 2
    assert by_expiry[expiry_b]["firstTs"] == (
        base + timedelta(minutes=1)
    ).isoformat()
    assert by_expiry[expiry_b]["lastTs"] == (
        base + timedelta(minutes=3)
    ).isoformat()

    assert by_expiry[expiry_c]["frames"] == 5
    assert by_expiry[expiry_c]["usableFrames"] == 0
    assert by_expiry[expiry_c]["firstTs"] is None
    assert by_expiry[expiry_c]["lastTs"] is None


# ---------------------------------------------------------------------------
# Single-pass session summary + replay_sessions TTL cache (perf regression)
# ---------------------------------------------------------------------------
def _count_reads(monkeypatch):
    """Record every ``FileChainProvider.session_summary`` scan from here on.

    The summary streams the raw file (no ``_read`` parse), so one scan per
    (underlying, day) is the unit these tests assert on.
    """
    calls = []
    orig = FileChainProvider.session_summary

    def counting(self, underlying, day):
        calls.append((underlying, day))
        return orig(self, underlying, day)

    monkeypatch.setattr(FileChainProvider, "session_summary", counting)
    return calls


def test_session_summary_matches_legacy_methods_in_one_read(tmp_path, monkeypatch):
    day = "2026-12-04"
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)

    def frame(minutes, expiry, priced):
        px = 100.0 if priced else 0.0
        return {
            "t": (base + timedelta(minutes=minutes)).isoformat(),
            "spot": 25700.0, "expiry": expiry,
            "rows": [[25700.0, px, 0, 0, px, 0, 0]],
        }

    expiry_a, expiry_b, expiry_c = "2026-12-08", "2026-12-15", "2026-12-22"
    rows = (
        [frame(i, expiry_a, True) for i in range(4)]
        + [frame(1, expiry_b, True), frame(3, expiry_b, True),
           frame(4, expiry_b, False)]
        + [frame(0, expiry_c, False), frame(2, expiry_c, False)]
    )
    path = tmp_path / "options_chain10s" / "NIFTY" / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    provider = FileChainProvider(root=tmp_path)
    day_date = datetime(2026, 12, 4).date()
    reads = _count_reads(monkeypatch)

    legacy_frames, legacy_replayable = provider.session_stats("NIFTY", day_date)
    legacy_usable = provider.session_usable_by_expiry("NIFTY", day_date)
    legacy_expiries = provider.session_expiries("NIFTY", day_date)
    # The three legacy wrappers each re-read the whole file (3 reads/day was
    # the pre-fix replay_sessions cost); the summary must need exactly one.
    assert len(reads) == 3
    reads.clear()

    frames, replayable, usable, expiries = provider.session_summary(
        "NIFTY", day_date)
    assert reads == [("NIFTY", day_date)]
    assert (frames, replayable) == (legacy_frames, legacy_replayable) == (5, True)
    assert usable == legacy_usable
    assert expiries == legacy_expiries == {expiry_a, expiry_b, expiry_c}
    assert usable[expiry_a] == [base + timedelta(minutes=i) for i in range(4)]
    assert usable[expiry_b] == [
        base + timedelta(minutes=1), base + timedelta(minutes=3)
    ]
    assert expiry_c not in usable


def test_session_summary_cheap_scan_matches_json_semantics(tmp_path):
    """Streaming scan: CE-only, PE-only, zero and null prints price correctly."""
    day = "2026-12-04"
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)

    def frame(minutes, expiry, ce, pe):
        return {
            "t": (base + timedelta(minutes=minutes)).isoformat(),
            "spot": 25700.0, "expiry": expiry,
            "rows": [[25700.0, ce, 0, 0, pe, 0, 0]],
        }

    rows = [
        frame(0, "2026-12-08", 10.0, 0.0),      # CE only
        frame(1, "2026-12-08", 0.0, 5.0),       # PE only
        frame(2, "2026-12-08", None, None),     # nulls: unpriced
        frame(3, "2026-12-15", 0.0, 0.0),       # zeros: unpriced, expiry seen
        frame(4, "2026-12-15", 7.5, None),      # CE priced
    ]
    path = tmp_path / "options_chain10s" / "NIFTY" / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8"
    )
    provider = FileChainProvider(root=tmp_path)
    day_date = datetime(2026, 12, 4).date()

    # The cheap path itself must claim this file (no JSON fallback).
    cheap = provider._session_summary_cheap("NIFTY", day_date)
    assert cheap is not None
    frames, replayable, usable, expiries = provider.session_summary(
        "NIFTY", day_date)
    assert cheap == (frames, replayable, usable, expiries)
    assert (frames, replayable) == (5, True)
    assert expiries == {"2026-12-08", "2026-12-15"}
    assert usable["2026-12-08"] == [base, base + timedelta(minutes=1)]
    assert usable["2026-12-15"] == [base + timedelta(minutes=4)]


def test_session_summary_falls_back_to_json_on_unrecognised_line(tmp_path):
    """A line the cheap scan cannot extract defers to the JSON path."""
    day = "2026-12-04"
    base = datetime.fromisoformat(f"{day}T09:15:00").replace(tzinfo=IST)
    good = {
        "t": base.isoformat(), "spot": 100.0, "expiry": "2026-12-08",
        "rows": [[100.0, 8.0, 0, 0, 9.0, 0, 0]],
    }
    path = tmp_path / "options_chain10s" / "IRFC" / f"{day}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(good) + "\nnot json at all\n", encoding="utf-8")

    provider = FileChainProvider(root=tmp_path)
    day_date = datetime(2026, 12, 4).date()
    assert provider._session_summary_cheap("IRFC", day_date) is None
    frames, replayable, usable, expiries = provider.session_summary(
        "IRFC", day_date)
    assert frames == 1 and expiries == {"2026-12-08"}
    assert usable["2026-12-08"] == [base]


def test_replay_sessions_cache_hit_skips_file_reads_and_isolates_callers(
        db, tmp_path, monkeypatch):
    from api.options_paper import service

    _write_file_session(tmp_path, "NIFTY", "2026-12-04", "2026-12-08")
    _write_file_session(tmp_path, "NIFTY", "2026-12-05", "2026-12-15")
    _patch_file_root(monkeypatch, service, tmp_path)
    monkeypatch.setattr(
        service, "available_sessions",
        lambda *a, **k: ["2026-12-04", "2026-12-05"],
    )
    reads = _count_reads(monkeypatch)

    first = service.replay_sessions(db)
    # One _read per file day (pre-fix: three legacy reads per day).
    assert reads == [
        ("NIFTY", datetime(2026, 12, 4).date()),
        ("NIFTY", datetime(2026, 12, 5).date()),
    ]
    expected = [
        (s["date"], s["expiry"], s["source"], s["frames"], s["usableFrames"])
        for s in first
    ]
    assert expected == [
        ("2026-12-04", "2026-12-08", "chain10s", 4, 4),
        ("2026-12-05", "2026-12-15", "chain10s", 4, 4),
    ]
    assert list(first[0]) == [
        "underlying", "expiry", "date", "source", "frames",
        "usableFrames", "firstTs", "lastTs", "replayable",
    ]

    # Caller mutation must not poison the cached entry.
    first[0]["frames"] = 999
    first.append({"bogus": True})
    second = service.replay_sessions(db)
    assert len(reads) == 2  # cache hit: zero file re-reads
    assert [
        (s["date"], s["expiry"], s["source"], s["frames"], s["usableFrames"])
        for s in second
    ] == expected
    assert second[0]["frames"] == 4 and len(second) == 2


def test_replay_sessions_cache_expiry_rereads_files(db, tmp_path, monkeypatch):
    from api.options_paper import service

    _write_file_session(tmp_path, "NIFTY", "2026-12-04", "2026-12-08")
    _patch_file_root(monkeypatch, service, tmp_path)
    reads = _count_reads(monkeypatch)
    key = service._sessions_cache_key()

    first = service.replay_sessions(db)
    assert len(reads) == 1
    second = service.replay_sessions(db)
    assert second == first and len(reads) == 1

    # Expired entry (injected past expiry): stale is served immediately and
    # ONE background refresh recomputes from the files (stale-while-
    # revalidate). Join it before counting reads.
    service._SESSIONS_CACHE[key]["expires_at"] = 0.0
    third = service.replay_sessions(db)
    assert third == first
    thread = service._SESSIONS_REFRESH_THREADS.get(key)
    assert thread is not None
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert len(reads) == 2

    # TTL monkeypatched to 0: the just-stored entry is already expired, so
    # the next call again serves stale and refreshes in the background.
    monkeypatch.setattr(service, "_SESSIONS_TTL_SEC", 0.0)
    service._SESSIONS_CACHE[key]["expires_at"] = 0.0
    fourth = service.replay_sessions(db)
    assert fourth == first
    thread = service._SESSIONS_REFRESH_THREADS.get(key)
    assert thread is not None
    thread.join(timeout=10)
    assert len(reads) == 3
    fifth = service.replay_sessions(db)
    assert fifth == first
    thread = service._SESSIONS_REFRESH_THREADS.get(key)
    assert thread is not None
    thread.join(timeout=10)
    assert len(reads) == 4


def test_replay_sessions_swr_serves_stale_and_refreshes_once(db, monkeypatch):
    from api.options_paper import service

    stale = [{
        "underlying": "IRFC", "expiry": EXPIRY, "date": "2026-11-20",
        "source": "snapshot", "frames": 3, "usableFrames": 3,
        "firstTs": None, "lastTs": None, "replayable": True,
    }]
    fresh = [{**stale[0], "frames": 4}]
    key = service._sessions_cache_key("IRFC")
    service._SESSIONS_CACHE[key] = {
        "sessions": copy.deepcopy(stale), "expires_at": 0.0,
    }
    gate = threading.Event()
    calls = []

    def compute(session, underlying=None):
        calls.append(underlying)
        assert gate.wait(timeout=10)
        return fresh

    monkeypatch.setattr(service, "_compute_replay_sessions", compute)
    started = time.perf_counter()
    got = service.replay_sessions(db, "IRFC")
    assert got == stale
    assert time.perf_counter() - started < 2  # stale returns NOW, not post-compute
    # A concurrent caller during the refresh also gets stale; no second compute.
    assert service.replay_sessions(db, "IRFC") == stale
    assert calls == ["IRFC"]
    thread = service._SESSIONS_REFRESH_THREADS[key]
    gate.set()
    thread.join(timeout=10)
    assert not thread.is_alive()
    assert service.replay_sessions(db, "IRFC") == fresh
    assert calls == ["IRFC"]
    # Mutating the earlier stale return never poisoned the refreshed entry.
    got[0]["frames"] = 999
    assert service.replay_sessions(db, "IRFC") == fresh


def test_replay_sessions_background_failure_keeps_stale_entry(db, monkeypatch):
    from api.options_paper import service

    stale = [{
        "underlying": "IRFC", "expiry": EXPIRY, "date": "2026-11-20",
        "source": "snapshot", "frames": 3, "usableFrames": 3,
        "firstTs": None, "lastTs": None, "replayable": True,
    }]
    key = service._sessions_cache_key("IRFC")
    service._SESSIONS_CACHE[key] = {
        "sessions": copy.deepcopy(stale), "expires_at": 0.0,
    }
    calls = []

    def boom(session, underlying=None):
        calls.append(underlying)
        raise RuntimeError("tape unavailable")

    monkeypatch.setattr(service, "_compute_replay_sessions", boom)
    assert service.replay_sessions(db, "IRFC") == stale
    thread = service._SESSIONS_REFRESH_THREADS[key]
    thread.join(timeout=10)
    assert not thread.is_alive()
    # Failure kept the untouched stale entry (no empty/exception poisoning);
    # the next caller serves stale again and retries exactly one refresh.
    assert service._SESSIONS_CACHE[key]["sessions"] == stale
    assert service.replay_sessions(db, "IRFC") == stale
    retry = service._SESSIONS_REFRESH_THREADS[key]
    retry.join(timeout=10)
    assert calls == ["IRFC", "IRFC"]
    assert service._SESSIONS_CACHE[key]["sessions"] == stale


def test_replay_sessions_cold_callers_single_flight(db, monkeypatch):
    from api.options_paper import service

    # Cold start is the premise: drop any entry an earlier test in this
    # worker stored (the autouse fixture also clears, but be explicit —
    # a cache hit here would silently skip the single flight entirely).
    service._clear_sessions_cache()
    calls = []

    def compute(session, underlying=None):
        calls.append(underlying)
        time.sleep(0.2)  # hold the flight open so every caller overlaps it
        return [{"underlying": underlying or "ALL"}]

    monkeypatch.setattr(service, "_compute_replay_sessions", compute)
    barrier = threading.Barrier(6)
    results = []

    def worker():
        barrier.wait(timeout=10)
        results.append(service.replay_sessions(db, "IRFC"))

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    assert calls == ["IRFC"]
    assert results == [[{"underlying": "IRFC"}]] * 6


def _legacy_compute_replay_sessions(db, underlying=None):
    """Pre-grouped ``_compute_replay_sessions``: per-underlying ORM rows.

    Kept verbatim as the equality oracle for the grouped-scan rewrite —
    any drift in slice, priced rule or rollup shows up as a list diff.
    """
    from api.options_paper import service
    from db.models.option_snapshot import OptionChainSnapshot

    provider = service.FileChainProvider()
    if underlying:
        underlyings = {underlying}
    else:
        underlyings = set()
        for (name,) in (
            db.query(OptionChainSnapshot.underlying)
            .distinct()
            .limit(service._MAX_SNAPSHOT_ROWS)
            .all()
        ):
            if name:
                try:
                    underlyings.add(service.safe_underlying(name))
                except ValueError:
                    continue
        file_root = provider.root / "options_chain10s"
        if file_root.is_dir():
            for child in file_root.iterdir():
                if child.is_dir():
                    try:
                        underlyings.add(service.safe_underlying(child.name))
                    except ValueError:
                        continue
        if (provider.root / "nifty_chain10s").is_dir():
            underlyings.add("NIFTY")

    sessions: list[dict] = []
    for underlying in sorted(underlyings)[: service.MAX_UNDERLYINGS]:
        rows = (
            db.query(OptionChainSnapshot)
            .filter(OptionChainSnapshot.underlying == underlying)
            .order_by(OptionChainSnapshot.ts.desc())
            .limit(MAX_ROWS)
            .all()
        )
        by_date: dict[str, set[str]] = {}
        marks: dict[str, dict[str, bool]] = {}
        usable_by_day_expiry: dict[str, dict[str, set]] = {}
        for row in rows:
            day = row.session_date or (
                service._wall(row.ts).date().isoformat() if row.ts else ""
            )
            if not day:
                continue
            by_date.setdefault(day, set()).add(str(row.expiry or ""))
            ts_key = row.ts.isoformat() if row.ts else ""
            if ts_key:
                priced = service._finite(row.ltp) > 0
                day_marks = marks.setdefault(day, {})
                day_marks[ts_key] = day_marks.get(ts_key, False) or priced
                if priced:
                    usable_by_day_expiry.setdefault(day, {}).setdefault(
                        str(row.expiry or ""), set()
                    ).add(service._as_ist(row.ts))

        dates = sorted(
            set(by_date) | set(service._file_sessions(provider.root, underlying))
        )
        for day in dates:
            usable_by_expiry: dict[str, list[str]] = {}
            file_expiries = None
            if day in marks:
                frames = len(marks[day])
                replayable = service._session_replayable(marks[day])
                usable_by_expiry = {
                    exp: [service._as_ist(ts).isoformat() for ts in sorted(stamps)]
                    for exp, stamps in usable_by_day_expiry.get(day, {}).items()
                }
            else:
                try:
                    frames, replayable, file_usable, file_expiries = (
                        provider.session_summary(
                            underlying, datetime.fromisoformat(day).date()
                        )
                    )
                except (TypeError, ValueError):
                    frames, replayable = 0, False
                    file_usable = {}
                    file_expiries = set()
                usable_by_expiry = {
                    exp: [service._as_ist(ts).isoformat() for ts in stamps]
                    for exp, stamps in file_usable.items()
                }
            if not replayable:
                continue
            expiries = {e for e in by_date.get(day, set()) if e}
            if not expiries:
                if file_expiries is not None:
                    expiries = file_expiries
                else:
                    try:
                        expiries = provider.session_expiries(
                            underlying, datetime.fromisoformat(day).date()
                        )
                    except (TypeError, ValueError):
                        expiries = set()
            for expiry in sorted(expiries or {""}):
                stamps = usable_by_expiry.get(expiry, [])
                sessions.append({
                    "underlying": underlying,
                    "expiry": expiry,
                    "date": day,
                    "source": "snapshot" if by_date.get(day) else "chain10s",
                    "frames": frames,
                    "usableFrames": len(stamps),
                    "firstTs": stamps[0] if stamps else None,
                    "lastTs": stamps[-1] if stamps else None,
                    "replayable": True,
                })
        if len(sessions) >= service.MAX_SESSIONS:
            return sessions[: service.MAX_SESSIONS]
    return sessions[: service.MAX_SESSIONS]


def test_replay_sessions_grouped_scan_matches_legacy_compute(db, tmp_path, monkeypatch):
    """Grouped snapshot scan == legacy per-underlying compute, byte for byte.

    Seeds: pooled multi-expiry marks incl. zero/NULL/inf LTPs, an empty
    ``session_date`` (IST wall-date fallback), a file-only session, and a
    5001-row underlying whose newest-5000 slice cuts a same-timestamp
    ladder — the boundary row is the ladder's only priced print, inserted
    first (lowest id), so priced-ness of that timestamp pins the
    ``id DESC`` tiebreak both computes share.
    """
    from api.options_paper import service
    from db.models.option_snapshot import OptionChainSnapshot

    def snap(underlying, ts, expiry, strike, ltp, session_date):
        return OptionChainSnapshot(
            ts=datetime.fromisoformat(ts), underlying=underlying,
            expiry=expiry, strike=strike, side="CE", ltp=ltp, iv=18.0,
            oi=100, volume=10, spot=100.0, session_date=session_date,
            quotes_live=False, iv_source="upstox",
        )

    # BOUNDX first so its ladder ids flush in the order below.
    bound = [snap("BOUNDX", "2026-12-05T09:15:00", EXPIRY, 100.0, 3.0, "2026-12-05")]
    bound.append(snap("BOUNDX", "2026-12-04T09:15:00", EXPIRY, 100.0, 5.0, "2026-12-04"))
    bound += [
        snap("BOUNDX", "2026-12-04T09:15:00", EXPIRY, 100.0 + i, 0.0, "2026-12-04")
        for i in range(1, 4998)
    ]
    bound.append(snap("BOUNDX", "2026-12-04T09:16:00", EXPIRY, 100.0, 4.0, "2026-12-04"))
    bound.append(snap("BOUNDX", "2026-12-04T09:17:00", EXPIRY, 100.0, 4.0, "2026-12-04"))
    assert len(bound) == 5001
    db.add_all(bound)
    db.commit()

    day = "2026-12-04"
    rows = []
    for minute in ("47", "48", "49", "50"):
        rows.append(snap("ALPHA", f"{day}T09:{minute}:00", "2026-12-08", 100.0, 2.5, day))
    for minute in ("48", "50"):
        rows.append(snap("ALPHA", f"{day}T09:{minute}:00", "2026-11-30", 100.0, 1.1, day))
    for minute in ("47", "51"):
        rows.append(snap("ALPHA", f"{day}T09:{minute}:00", "2026-11-30", 101.0, 0.0, day))
    for minute in ("47", "49"):
        rows.append(snap("ALPHA", f"{day}T09:{minute}:00", "2026-12-07", 100.0, 0.0, day))
    rows.append(snap("ALPHA", f"{day}T09:48:00", "2026-12-14", 100.0, None, day))
    rows.append(snap("ALPHA", f"{day}T09:49:00", "2026-12-14", 100.0, float("inf"), day))
    for i in range(4):  # GAMMA: empty session_date -> ts wall date
        rows.append(snap(
            "GAMMA", f"{day}T09:{15 + i:02d}:00", "2026-12-08", 100.0, 2.0, "",
        ))
    db.add_all(rows)
    db.commit()

    _write_file_session(tmp_path, "BETA", "2026-12-03", "2026-12-08")
    _patch_file_root(monkeypatch, service, tmp_path)

    for filtered in (None, "ALPHA", "BOUNDX", "GAMMA", "BETA", "ZZTOP"):
        assert service._compute_replay_sessions(db, filtered) == (
            _legacy_compute_replay_sessions(db, filtered)
        ), filtered

    full = service._compute_replay_sessions(db)
    by_key = {
        (s["underlying"], s["date"], s["expiry"]): s for s in full
    }
    alpha = by_key[("ALPHA", day, "2026-12-08")]
    assert alpha["frames"] == 5 and alpha["usableFrames"] == 4
    assert by_key[("ALPHA", day, "2026-11-30")]["usableFrames"] == 2
    assert by_key[("ALPHA", day, "2026-12-07")]["usableFrames"] == 0
    assert by_key[("ALPHA", day, "2026-12-14")]["usableFrames"] == 0
    bound_row = by_key[("BOUNDX", "2026-12-04", EXPIRY)]
    # Boundary cut excludes the ladder's only (lowest-id) priced row.
    assert bound_row["frames"] == 3 and bound_row["usableFrames"] == 2
    assert bound_row["firstTs"] == "2026-12-04T09:16:00+05:30"
    assert by_key[("GAMMA", day, "2026-12-08")]["frames"] == 4
    assert by_key[("BETA", "2026-12-03", "2026-12-08")]["source"] == "chain10s"


def test_file_provider_parses_day_file_once_across_consumers(tmp_path, monkeypatch):
    """Series + candles + chain_at (and a second provider) share one parse."""
    path = tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl"
    _write_chain_file(path, spot=100.0, count=8)
    parses = []
    orig = FileChainProvider._parse_rows

    def counting(self, parsed_path):
        parses.append(parsed_path)
        return orig(self, parsed_path)

    monkeypatch.setattr(FileChainProvider, "_parse_rows", counting)
    provider = FileChainProvider(root=tmp_path)

    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, T0 + timedelta(minutes=7))
    assert [point[1] for point in series] == [8.0 + i for i in range(8)]
    candles = provider.premium_candles(
        "IRFC", EXPIRY, 110.0, "PE", T0, T0 + timedelta(minutes=7))
    assert candles
    quote = provider.chain_at("IRFC", EXPIRY, T0 + timedelta(minutes=1))
    assert quote is not None and quote.spot == 101.0
    # A fresh provider instance (new request) hits the shared cache too.
    assert FileChainProvider(root=tmp_path)._read("IRFC", T0.date())
    assert len(parses) == 1

    # A rewrite changes (mtime, size) and invalidates the cached parse.
    _write_chain_file(path, spot=200.0, count=4)
    quote = FileChainProvider(root=tmp_path).chain_at(
        "IRFC", EXPIRY, T0 + timedelta(minutes=1))
    assert quote is not None and quote.spot == 201.0
    assert len(parses) == 2

    # The full replay build (series + candles + spot chain_at) reuses it.
    result = build_replay(
        [leg(strike=100.0)], T0, T0 + timedelta(minutes=3),
        FileChainProvider(root=tmp_path), lot_size=1, costs=False)
    assert result.skipped is None
    assert len(parses) == 2


# ---------------------------------------------------------------------------
# Leg candles: real per-leg OHLC from the tape, no invented bars
# ---------------------------------------------------------------------------
def test_file_provider_candles_aggregate_true_ohlc_from_marks(tmp_path):
    _write_chain_file(
        tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl", spot=100.0, count=8
    )
    provider = FileChainProvider(root=tmp_path)
    candles = provider.premium_candles("IRFC", EXPIRY, 100.0, "CE",
                                      T0, T0 + timedelta(minutes=7))
    # Buckets anchor on wall-clock 5-minute boundaries: the 09:15 bucket holds
    # prints 09:15-09:19 and the 09:20 bucket the 09:20-09:24 prints.
    assert candles == [
        {"t": T0, "o": 8.0, "h": 12.0, "l": 8.0, "c": 12.0},
        {"t": T0 + timedelta(minutes=5), "o": 13.0, "h": 15.0, "l": 13.0, "c": 15.0},
    ]


def test_file_provider_candles_skip_unpriced_and_empty_buckets(tmp_path):
    path = tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl"
    path.parent.mkdir(parents=True)
    base = datetime(2026, 11, 20, 9, 15, tzinfo=IST)
    rows = [
        {"t": (base + timedelta(minutes=0)).isoformat(), "spot": 100.0, "expiry": EXPIRY,
         "rows": [[100.0, 8.0, 0, 0, 100.0, 0, 0]]},
        {"t": (base + timedelta(minutes=2)).isoformat(), "spot": 100.0, "expiry": EXPIRY,
         "rows": [[100.0, None, 0, 0, 100.0, 0, 0]]},
        {"t": (base + timedelta(minutes=7)).isoformat(), "spot": 100.0, "expiry": EXPIRY,
         "rows": [[100.0, 11.0, 0, 0, 100.0, 0, 0]]},
    ]
    path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    provider = FileChainProvider(root=tmp_path)
    candles = provider.premium_candles("IRFC", EXPIRY, 100.0, "CE",
                                      base, base + timedelta(minutes=7))
    # The unpriced frame opens no bar and the empty buckets stay empty: only the
    # two real prints become honest single/aggregated candles, nothing synthetic.
    # Labels are the first print in each bucket: the second print is at 09:22,
    # not the floored 09:20 bucket start (grouping is still by that bucket).
    assert candles == [
        {"t": base, "o": 8.0, "h": 8.0, "l": 8.0, "c": 8.0},
        {"t": base + timedelta(minutes=7), "o": 11.0, "h": 11.0, "l": 11.0, "c": 11.0},
    ]


def test_bucket_bars_sparse_single_prints_keep_true_print_times():
    bars = [
        (datetime(2026, 11, 20, 13, 16, tzinfo=IST), 10.0, 10.0, 10.0, 10.0),
        (datetime(2026, 11, 20, 17, 22, tzinfo=IST), 20.0, 20.0, 20.0, 20.0),
    ]
    assert _bucket_bars(bars) == [
        {"t": datetime(2026, 11, 20, 13, 16, tzinfo=IST),
         "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0},
        {"t": datetime(2026, 11, 20, 17, 22, tzinfo=IST),
         "o": 20.0, "h": 20.0, "l": 20.0, "c": 20.0},
    ]


def test_composite_premium_candles_dedupes_bucket_despite_different_labels():
    class _StubCandles:
        def __init__(self, candles, source):
            self.candles = candles
            self.source = source

        def premium_candles(self, *args, **kwargs):
            return list(self.candles)

    first_t = datetime(2026, 11, 20, 13, 16, tzinfo=IST)
    second_t = datetime(2026, 11, 20, 13, 15, tzinfo=IST)
    later_t = datetime(2026, 11, 20, 13, 21, tzinfo=IST)
    first = _StubCandles(
        [{"t": first_t, "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0}], "snapshot")
    second = _StubCandles(
        [{"t": second_t, "o": 99.0, "h": 99.0, "l": 99.0, "c": 99.0},
         {"t": later_t, "o": 30.0, "h": 30.0, "l": 30.0, "c": 30.0}], "file")
    composite = CompositeChainProvider([first, second])

    candles = composite.premium_candles(
        "IRFC", EXPIRY, 100.0, "CE", second_t, later_t)

    # Same 13:15 bucket from both providers: the earlier provider wins and
    # keeps its own first-print label (13:16), not just the floored bucket.
    assert candles == [
        {"t": first_t, "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0},
        {"t": later_t, "o": 30.0, "h": 30.0, "l": 30.0, "c": 30.0},
    ]
    assert composite.last_sources["premium_candles"] == "snapshot+file"


def test_replay_leg_candles_key_shape_and_end_bound():
    bars = [(T0 + timedelta(minutes=i), 100.0, {
        (100.0, "CE"): (8.0 + i, True), (110.0, "CE"): (3.0 + i / 2, True)}) for i in range(8)]
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]

    r = build_replay(legs, T0, T0 + timedelta(minutes=6), FakeProvider(bars),
                     lot_size=1, costs=False)
    payload = r.as_dict()
    assert set(payload["legCandles"]) == {"100-CE", "110-CE"}
    for candles in payload["legCandles"].values():
        assert len(candles) == 6
        for candle in candles:
            assert set(candle) == {"t", "o", "h", "l", "c"}
    ce = payload["legCandles"]["100-CE"]
    # The span is minutes, so candles use 1-minute buckets: one flat candle
    # per minute from the 09:16 fill through the 09:21 end, each labelled by
    # that minute's only print.
    assert [c["t"] for c in ce] == [
        (T0 + timedelta(minutes=i)).isoformat() for i in range(1, 7)
    ]
    assert ce[0] == {
        "t": (T0 + timedelta(minutes=1)).isoformat(),
        "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0,
    }
    assert ce[-1]["c"] == 14.0

    bounded = build_replay(legs, T0, T0 + timedelta(minutes=2), FakeProvider(bars),
                            lot_size=1, costs=False)
    assert bounded.leg_candles["100-CE"] == [
        {"t": (T0 + timedelta(minutes=1)).isoformat(),
         "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0},
        {"t": (T0 + timedelta(minutes=2)).isoformat(),
         "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0},
    ]


class _BoundRecordingProvider(FakeProvider):
    """Records the ``to_ts`` bound the engine asks the provider for."""

    def __init__(self, bars):
        super().__init__(bars)
        self.series_ends = []
        self.candle_ends = []

    def premium_series(self, *args, **kwargs):
        self.series_ends.append(args[5] if len(args) > 5 else kwargs.get("to_ts"))
        return super().premium_series(*args, **kwargs)

    def premium_candles(self, *args, **kwargs):
        self.candle_ends.append(args[5] if len(args) > 5 else kwargs.get("to_ts"))
        return super().premium_candles(*args, **kwargs)


def test_end_beyond_last_recorded_frame_clamps_to_last_frame():
    bars = spread_bars(n=4)
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    last = T0 + timedelta(minutes=3)

    at_last = build_replay(legs, T0, last, FakeProvider(bars),
                           lot_size=1, costs=False)
    recording = _BoundRecordingProvider(bars)
    beyond = build_replay(legs, T0, last + timedelta(hours=6), recording,
                          lot_size=1, costs=False)

    assert at_last.skipped is None and beyond.skipped is None
    assert beyond.effective_end == last
    assert beyond.frames == at_last.frames
    assert beyond.coverage == at_last.coverage
    assert beyond.as_dict() == at_last.as_dict()
    # The clamp happens before any provider fetch, so no series call ever
    # carries the future bound that stalls post-close replays. Leg candles
    # are bucketed from the fetched series in-memory: the provider is
    # never rescanned for candles at all.
    assert recording.series_ends and max(recording.series_ends) == last
    assert recording.candle_ends == []


def test_end_within_recorded_range_is_not_clamped():
    bars = spread_bars(n=5)
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]

    exact = build_replay(legs, T0, T0 + timedelta(minutes=2),
                         FakeProvider(bars), lot_size=1, costs=False)
    assert exact.skipped is None
    assert exact.effective_end == T0 + timedelta(minutes=2)
    assert exact.frames[-1]["t"] == (T0 + timedelta(minutes=2)).isoformat()

    # Between frames but inside the recorded range: the requested bound
    # (and therefore closedAt downstream) is preserved verbatim.
    between = build_replay(legs, T0, T0 + timedelta(minutes=2, seconds=30),
                           FakeProvider(bars), lot_size=1, costs=False)
    assert between.skipped is None
    assert between.effective_end == T0 + timedelta(minutes=2, seconds=30)
    assert between.frames[-1]["t"] == (T0 + timedelta(minutes=2)).isoformat()


def test_no_recorded_frames_keeps_skipped_behaviour():
    r = build_replay([leg()], T0, T0 + timedelta(hours=6),
                     FakeProvider([]), lot_size=1, costs=False)
    assert r.skipped == "no fill bar"
    assert r.effective_end is None


class _SeriesOnlyProvider:
    """Premium-series-only source (like the Upstox adapter): no local rows
    or bars for the clamp probe to read, so its last frame is unknowable
    without fetching."""

    source = "series-only"

    def __init__(self, bars):
        self.rows = [(t, px[(100.0, "CE")][0]) for t, _spot, px in bars]

    def chain_at(self, underlying, expiry, ts):
        return ChainQuote(t=self.rows[-1][0], spot=100.0, expiry=expiry,
                          ladder=(100.0,), premiums={}, source=self.source,
                          gaps=0)

    def premium_series(self, underlying, expiry, strike, opt, from_ts, to_ts):
        return [(t, px, True) for t, px in self.rows if from_ts <= t <= to_ts]

    def premium_candles(self, *args, **kwargs):
        return []


def test_leg_without_local_series_is_never_clamped():
    # A spot-only snapshot row gives the local provider a recorded frame
    # but no CE series for the held leg; the fallthrough series provider
    # owns the leg's real (later) history and must not be truncated to it.
    provider = CompositeChainProvider([
        SnapshotChainProvider(session_factory=lambda: FakeSession([
            snap_row(0, 100.0, "UND", None)])),
        _SeriesOnlyProvider(spread_bars(n=4)),
    ])
    end = T0 + timedelta(hours=6)
    r = build_replay([leg(strike=100.0)], T0, end, provider,
                     lot_size=1, costs=False)
    assert r.skipped is None
    assert r.effective_end == end
    assert r.frames[-1]["t"] == (T0 + timedelta(minutes=3)).isoformat()


class _RecordingProvider(FakeProvider):
    """FakeProvider that records the candle interval the engine requests."""

    def __init__(self, bars):
        super().__init__(bars)
        self.candle_intervals = []

    def premium_candles(self, *args, **kwargs):
        self.candle_intervals.append(
            kwargs.get("interval_min", args[6] if len(args) > 6 else None))
        return super().premium_candles(*args, **kwargs)


def _minute_bars(count, extra=()):
    bars = [(T0 + timedelta(minutes=i), 100.0 + i,
             {(100.0, "CE"): (8.0 + i, True)}) for i in range(count)]
    bars.extend(extra)
    return bars


def test_leg_candle_interval_is_1m_up_to_one_day_and_5m_beyond():
    # Candles are bucketed in-memory from the fetched premium series (no
    # provider candle call), so the interval choice shows up as bucket
    # shape: ≤1 day of span is one candle per priced minute, beyond a day
    # the prints aggregate into 5-minute buckets.
    one_leg = [leg(strike=100.0)]

    r = build_replay(one_leg, T0, T0 + timedelta(minutes=10),
                     FakeProvider(_minute_bars(12)), lot_size=1, costs=False)
    assert r.skipped is None
    # Fill at minute 1 through the minute-10 end: ten 1-minute candles.
    assert len(r.leg_candles["100-CE"]) == 10
    assert [c["c"] for c in r.leg_candles["100-CE"]] == [
        9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0, 17.0, 18.0]

    # Fill-to-end of exactly one day still takes the 1-minute bucket:
    # day-one prints stay per-minute and the next-day print is its own bar.
    fill_plus_day = T0 + timedelta(minutes=1, days=1)
    r = build_replay(one_leg, T0, fill_plus_day, FakeProvider(_minute_bars(6, extra=[
        (fill_plus_day, 200.0, {(100.0, "CE"): (30.0, True)}),
    ])), lot_size=1, costs=False)
    assert r.skipped is None
    assert len(r.leg_candles["100-CE"]) == 6
    assert r.leg_candles["100-CE"][-1] == {
        "t": fill_plus_day.isoformat(), "o": 30.0, "h": 30.0, "l": 30.0, "c": 30.0}

    # One minute past a day takes the multi-day 5-minute bucket again: the
    # day-one prints aggregate into 5-minute candles, not one per minute.
    past_day = fill_plus_day + timedelta(minutes=1)
    r = build_replay(one_leg, T0, past_day, FakeProvider(_minute_bars(12, extra=[
        (past_day, 200.0, {(100.0, "CE"): (30.0, True)}),
    ])), lot_size=1, costs=False)
    assert r.skipped is None
    assert len(r.leg_candles["100-CE"]) == 4
    first = r.leg_candles["100-CE"][0]
    assert first == {
        "t": (T0 + timedelta(minutes=1)).isoformat(),
        "o": 9.0, "h": 12.0, "l": 9.0, "c": 12.0,
    }


def test_real_nifty_tape_sell_25700_ce_pe_has_real_1m_candles():
    from pathlib import Path

    import config
    from options_paper.replay_data import FileChainProvider

    # Expectations below are measured on the flat recorder layout; the
    # provider prefers the per-symbol layout when both are present.
    tape = (
        Path(config.BASE_DIR)
        / "experiments/data/nifty_chain10s/2026-12-04.jsonl"
    )
    per_symbol = (
        Path(config.BASE_DIR)
        / "experiments/data/options_chain10s/NIFTY/2026-12-04.jsonl"
    )
    if not tape.is_file() or per_symbol.is_file():
        pytest.skip("flat NIFTY tape is absent in a clean checkout")

    provider = FileChainProvider()
    legs = [
        DatedLeg(action="SELL", opt="CE", strike=25700.0, lots=1, qty=65,
                 underlying="NIFTY", expiry="2026-12-08"),
        DatedLeg(action="SELL", opt="PE", strike=25700.0, lots=1, qty=65,
                 underlying="NIFTY", expiry="2026-12-08"),
    ]
    r = build_replay(legs=legs, entry_ts=datetime(2026, 12, 4, 9, 15, tzinfo=IST),
                     end_ts=datetime(2026, 12, 4, 15, 0, tzinfo=IST),
                     provider=provider, lot_size=65, slippage_ticks=0.0, costs=False,
                     underlying="NIFTY", expiry="2026-12-08")
    assert r.skipped is None
    assert set(r.leg_candles) == {"25700-CE", "25700-PE"}
    for key in ("25700-CE", "25700-PE"):
        candles = r.leg_candles[key]
        assert candles
        # Same-day span -> 1-minute buckets over the recorded 10:19..14:59 tape.
        assert len(candles) == pytest.approx(277, abs=4)

    # Candles bucket the minute-collapsed premium series the frames use,
    # so the first 1-minute candle is minute 10:19's carried print (the
    # last 10-second print of that minute), labelled by the minute.
    ce = r.leg_candles["25700-CE"]
    assert ce[0] == {"t": "2026-12-04T10:19:00+05:30", "o": 173.65, "h": 173.65, "l": 173.65, "c": 173.65}
    pe = r.leg_candles["25700-PE"]
    assert pe[0] == {"t": "2026-12-04T10:19:00+05:30", "o": 155.4, "h": 155.4, "l": 155.4, "c": 155.4}


# ---------------------------------------------------------------------------
# Perf regression: one snapshot load per (underlying, expiry, day) per provider
# ---------------------------------------------------------------------------
class _CountingFakeSession(FakeSession):
    """FakeSession that records every ``query()`` call on a shared counter."""

    def __init__(self, rows, counter):
        super().__init__(rows)
        self._counter = counter

    def query(self, model):
        self._counter.append(model)
        return super().query(model)


def test_snapshot_provider_cache_serves_out_of_order_windows_without_requery():
    """A day loaded whole serves later, earlier and series/candle windows."""
    rows = []
    for i in range(4):
        rows.append(snap_row(i, 100.0, "CE", 8.0 + i, spot=100.0 + i))
        rows.append(snap_row(i, 110.0, "CE", 3.0 + i, spot=100.0 + i))
    queries = []
    provider = SnapshotChainProvider(
        session_factory=lambda: _CountingFakeSession(rows, queries))

    late = provider.chain_at("IRFC", EXPIRY, T0 + timedelta(minutes=3))
    assert late is not None and late.spot == 103.0
    # Only the target day is loaded (the 5-day lookback stops at that day's
    # hit), and it is loaded whole, so every window below hits memory.
    assert len(queries) == 1
    early = provider.chain_at("IRFC", EXPIRY, T0)
    assert early is not None and early.spot == 100.0
    assert early.premiums[(100.0, "CE")] == 8.0
    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, T0 + timedelta(minutes=2))
    assert [point[1] for point in series] == [8.0, 9.0, 10.0]
    candles = provider.premium_candles(
        "IRFC", EXPIRY, 110.0, "CE", T0, T0 + timedelta(minutes=3))
    assert candles == [{"t": T0, "o": 3.0, "h": 6.0, "l": 3.0, "c": 6.0}]
    assert len(queries) == 1

    # A cold provider sees exactly the same quote (cache changes no semantics).
    fresh = SnapshotChainProvider(
        session_factory=lambda: _CountingFakeSession(rows, []))
    assert fresh.chain_at("IRFC", EXPIRY, T0) == early


def test_composite_replay_loads_each_snapshot_day_once(db, tmp_path, monkeypatch):
    """Real-DB composite build: snapshot-hit, file-fallback and miss paths.

    Snapshot minutes 0..7 win duplicate timestamps, the carried (unpriced)
    minute 2 stays unpriced, file-only minutes 8..10 extend the grid, and
    spot stays on the last snapshot quote (107) once the tape runs past it.
    The whole build must touch the snapshot table at most once per calendar
    day it actually reads (here: the single Nov 20 day) and parse the file
    once. Pre-fix this build issued 15 snapshot queries (2 legs x series +
    candles, plus one ``chain_at`` per frame).
    """
    from db.models.option_snapshot import OptionChainSnapshot

    def snap(ts, strike, ltp, spot):
        return OptionChainSnapshot(
            ts=ts.replace(tzinfo=None), underlying="IRFC", expiry=EXPIRY,
            strike=strike, side="CE", ltp=ltp, spot=spot,
            session_date=ts.date().isoformat(), quotes_live=False,
            iv_source="upstox",
        )

    rows = []
    prev = datetime(2026, 11, 19, 15, 29, tzinfo=IST)
    rows.append(snap(prev, 100.0, 7.0, 99.0))
    rows.append(snap(prev, 110.0, 2.8, 99.0))
    for i in range(8):
        ts = T0 + timedelta(minutes=i)
        rows.append(snap(ts, 90.0, 12.0, 100.0 + i))
        rows.append(snap(ts, 100.0, None if i == 2 else 8.0 + 0.5 * i,
                         100.0 + i))
        rows.append(snap(ts, 110.0, 3.0 + 0.2 * i, 100.0 + i))
    db.add_all(rows)
    db.commit()

    path = tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl"
    path.parent.mkdir(parents=True)
    file_rows = [
        {"t": (T0 + timedelta(minutes=i)).isoformat(), "spot": 200.0 + i,
         "expiry": EXPIRY,
         "rows": [[100.0, 50.0 + i, 0, 0, 0, 0, 0],
                  [110.0, 30.0 + i, 0, 0, 0, 0, 0]]}
        for i in range(11)
    ]
    path.write_text(
        "\n".join(json.dumps(r) for r in file_rows) + "\n", encoding="utf-8")

    parses = []
    orig_parse = FileChainProvider._parse_rows

    def counting_parse(self, parsed_path):
        parses.append(parsed_path)
        return orig_parse(self, parsed_path)

    monkeypatch.setattr(FileChainProvider, "_parse_rows", counting_parse)

    queries = []

    class _CountingBorrowed:
        def __init__(self, real):
            self._real = real

        def query(self, *args, **kwargs):
            queries.append(1)
            return self._real.query(*args, **kwargs)

        def close(self):
            pass

    snapshot = SnapshotChainProvider(
        session_factory=lambda: _CountingBorrowed(db))
    composite = CompositeChainProvider(
        [snapshot, FileChainProvider(root=tmp_path)])
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    result = build_replay(
        legs, T0, T0 + timedelta(minutes=10), composite,
        lot_size=1, costs=False)
    payload = result.as_dict()

    assert result.skipped is None
    assert composite.last_sources["premium_series"] == "snapshot+file"
    # Series + candles + every per-frame spot lookup share the one day load.
    assert len(queries) == 1
    assert len(parses) == 1

    # Fill is the next bar (minute 1), priced from the snapshot.
    assert [l["entryPremium"] for l in payload["legs"]] == [8.5, 3.2]
    assert payload["netDebit"] == 5.3
    assert len(payload["frames"]) == 11
    gap = payload["frames"][2]
    assert gap["priced"] is False  # snapshot None wins the duplicate stamp
    assert gap["marks"]["100-CE"] == 8.5  # carried last print
    # File-only tail marks; spot carried from the last snapshot quote.
    assert payload["frames"][-1]["marks"] == {"100-CE": 60.0, "110-CE": 40.0}
    assert payload["frames"][-1]["spot"] == 107.0
    assert payload["frames"][-1]["grossPnl"] == 14.7
    # Candles bucket the same merged series as the frames (1-minute
    # buckets here): snapshot prints win duplicates, so minute 2 — an
    # unpriced snapshot carry in the series — opens no candle, and the
    # file-only minutes 8..10 extend the tail; no bucket is fabricated.
    assert payload["legCandles"]["100-CE"] == [
        {"t": (T0 + timedelta(minutes=1)).isoformat(),
         "o": 8.5, "h": 8.5, "l": 8.5, "c": 8.5},
        {"t": (T0 + timedelta(minutes=3)).isoformat(),
         "o": 9.5, "h": 9.5, "l": 9.5, "c": 9.5},
        {"t": (T0 + timedelta(minutes=4)).isoformat(),
         "o": 10.0, "h": 10.0, "l": 10.0, "c": 10.0},
        {"t": (T0 + timedelta(minutes=5)).isoformat(),
         "o": 10.5, "h": 10.5, "l": 10.5, "c": 10.5},
        {"t": (T0 + timedelta(minutes=6)).isoformat(),
         "o": 11.0, "h": 11.0, "l": 11.0, "c": 11.0},
        {"t": (T0 + timedelta(minutes=7)).isoformat(),
         "o": 11.5, "h": 11.5, "l": 11.5, "c": 11.5},
        {"t": (T0 + timedelta(minutes=8)).isoformat(),
         "o": 58.0, "h": 58.0, "l": 58.0, "c": 58.0},
        {"t": (T0 + timedelta(minutes=9)).isoformat(),
         "o": 59.0, "h": 59.0, "l": 59.0, "c": 59.0},
        {"t": (T0 + timedelta(minutes=10)).isoformat(),
         "o": 60.0, "h": 60.0, "l": 60.0, "c": 60.0},
    ]
    assert payload["legCandles"]["110-CE"][-1]["c"] == 40.0


# ---------------------------------------------------------------------------
# R2/R6/R7/R10 root-cause sweep: fill-gap bound, view-time rows,
# minute-collapse last-print, honest per-day coverage, mark sources
# ---------------------------------------------------------------------------
def _snap_ns(ts, ltp, *, quotes_live=True, strike=100.0, side="CE", spot=100.0,
             session_date=None):
    return SimpleNamespace(
        ts=ts, underlying="IRFC", expiry=EXPIRY, strike=strike, side=side,
        ltp=ltp, spot=spot, quotes_live=quotes_live,
        session_date=session_date or ts.date().isoformat(),
    )


def test_snapshot_series_minute_collapse_picks_last_print():
    """R7: within a minute the LAST print (<= minute-end) wins, like files."""
    rows = [
        _snap_ns(T0 + timedelta(seconds=30), 8.0),
        _snap_ns(T0 + timedelta(seconds=50), 9.0),
        _snap_ns(T0 + timedelta(minutes=1, seconds=10), 10.0),
    ]
    provider = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))
    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, T0 + timedelta(minutes=2))
    assert [(t.strftime("%H:%M"), px) for t, px, _p in series] == [
        ("09:15", 9.0), ("09:16", 10.0)]


def test_snapshot_series_clamps_evening_view_time_rows_to_close():
    """R6 follow-up: post-close view stamps clamp to 15:30, prints kept."""
    evening = T0.replace(hour=18, minute=31)
    rows = [
        _snap_ns(T0, 8.0, quotes_live=True),
        _snap_ns(T0 + timedelta(minutes=1), 9.0, quotes_live=False),
        _snap_ns(evening, 99.0, quotes_live=False),
        _snap_ns(evening + timedelta(minutes=1), 12.0, quotes_live=True),
    ]
    provider = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))
    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, evening + timedelta(minutes=5))
    # Daytime false row stays in place; the 18:31 view stamp (99.0) lands
    # on the 15:30 close bar instead of leaving the grid (or stamping 18:31).
    assert [(t.strftime("%H:%M"), px) for t, px, priced in series if priced] == [
        ("09:15", 8.0), ("09:16", 9.0), ("15:30", 99.0), ("18:32", 12.0)]
    candles = provider.premium_candles(
        "IRFC", EXPIRY, 100.0, "CE", T0, evening + timedelta(minutes=5))
    assert any(c["c"] == 99.0 for c in candles)
    assert all(not c["t"].strftime("%H:%M").startswith("18:3")
               or c["c"] == 12.0 for c in candles)


def test_snapshot_series_clamps_post_close_capture_to_session_close():
    """Live evidence: the 16:46 closing capture (344.0) is the 15:30 bar."""
    stamp = T0.replace(hour=16, minute=46)
    rows = [
        _snap_ns(T0.replace(hour=15, minute=2), 351.4, quotes_live=True),
        _snap_ns(stamp, 344.0, quotes_live=False),
    ]
    provider = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))
    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", T0, stamp + timedelta(minutes=5))
    assert [(t.strftime("%H:%M"), px) for t, px, priced in series if priced] == [
        ("15:02", 351.4), ("15:30", 344.0)]


def test_snapshot_series_clamps_preopen_prev_session_row():
    """Pre-open view stamps carrying the previous session clamp to its close."""
    yesterday = T0 - timedelta(days=1)
    preopen = T0.replace(hour=8, minute=0)
    rows = [
        _snap_ns(preopen, 50.0, quotes_live=False,
                 session_date=yesterday.date().isoformat()),
        _snap_ns(T0, 8.0, quotes_live=True),
    ]
    provider = SnapshotChainProvider(session_factory=lambda: FakeSession(rows))
    series = provider.premium_series(
        "IRFC", EXPIRY, 100.0, "CE", yesterday.replace(hour=9, minute=15),
        T0 + timedelta(minutes=5))
    priced = [(t, px) for t, px, is_priced in series if is_priced]
    assert [(t.strftime("%m-%d %H:%M"), px) for t, px in priced] == [
        (yesterday.strftime("%m-%d") + " 15:30", 50.0), ("11-20 09:15", 8.0)]
    stamps = [t for t, _px in priced]
    assert stamps == sorted(stamps)  # no fake 08:00 bar, order preserved


def test_fill_gap_too_far_marks_leg_unfilled_partial_replay():
    """R2: a leg whose first fillable print is >1 session past signal is
    explicitly unfilled; the filled leg still replays."""
    fri = T0  # 2026-11-20 Friday
    mon = fri + timedelta(days=3)
    tue = fri + timedelta(days=4)
    wed = fri + timedelta(days=5)
    bars = [
        (fri, 100.0, {(100.0, "CE"): (8.0, True), (110.0, "CE"): (3.0, True)}),
        (fri + timedelta(minutes=1), 100.0,
         {(100.0, "CE"): (8.5, True), (110.0, "CE"): (3.2, True)}),
        (mon, 100.0, {(110.0, "CE"): (4.0, True)}),
        (tue, 100.0, {(110.0, "CE"): (4.5, True)}),
        (wed, 100.0, {(100.0, "CE"): (20.0, True), (110.0, "CE"): (5.0, True)}),
    ]
    legs = [leg(strike=100.0), leg(action="SELL", strike=110.0)]
    r = build_replay(legs, fri + timedelta(minutes=1), wed + timedelta(minutes=1),
                     FakeProvider(bars), lot_size=1, costs=False)
    assert r.skipped is None
    leg_a = next(item for item in r.legs if item["key"] == "100-CE")
    assert leg_a["fillTime"] is None
    assert leg_a["entryPremium"] == pytest.approx(0.0)
    assert r.coverage["unfilledLegs"] == [
        {"key": "100-CE", "reason": "fill_gap_too_far"}]
    assert all(frame["active"]["100-CE"] is False for frame in r.frames)
    assert r.frames[-1]["legs"]["100-CE"]["netPnl"] == pytest.approx(0.0)
    # Only the filled SELL leg contributes: it fills Mon at 4.0, last 5.0.
    assert r.frames[-1]["grossPnl"] == pytest.approx(-1.0)
    assert r.frames[-1]["marks"]["110-CE"] == pytest.approx(5.0)

    # No leg fills at all -> the preserved whole-replay skip.
    only_a = build_replay(
        [leg(strike=100.0)], fri + timedelta(minutes=1),
        wed + timedelta(minutes=1), FakeProvider(bars), lot_size=1,
        costs=False)
    assert only_a.skipped == "no fill bar"


def test_coverage_per_day_span_and_missing_minutes():
    """R10: per-day expected/gaps count missing minutes inside the span."""
    mon = T0 + timedelta(days=3)
    bars = [
        (T0, 100.0, {(100.0, "CE"): (8.0, True)}),
        (T0 + timedelta(minutes=1), 100.0, {(100.0, "CE"): (9.0, True)}),
        (T0 + timedelta(minutes=3), 100.0, {(100.0, "CE"): (11.0, True)}),
        (mon, 100.0, {(100.0, "CE"): (12.0, True)}),
        (mon + timedelta(minutes=1), 100.0, {(100.0, "CE"): (13.0, True)}),
    ]
    r = build_replay([leg()], T0, mon + timedelta(minutes=1),
                     FakeProvider(bars), lot_size=1, costs=False)
    assert r.skipped is None
    assert r.coverage["spanDays"] == 2
    assert r.coverage["perDay"]["2026-11-20"] == {
        "frames": 3, "expected": 4, "gaps": 1}
    assert r.coverage["perDay"]["2026-11-23"] == {
        "frames": 2, "expected": 2, "gaps": 0}
    assert r.coverage["frames"] == 5  # existing fields stay compatible

    from options_paper.multi_day_replay import _coverage

    sunday = datetime(2026, 11, 22, 9, 15, tzinfo=IST)
    weekend = _coverage([sunday], [], "fake")
    assert weekend["perDay"] == {
        "2026-11-22": {"frames": 1, "expected": 0, "gaps": 0}}
    assert weekend["spanDays"] == 1
    assert weekend["unfilledLegs"] == []


def test_frame_mark_source_from_composite_providers(tmp_path):
    """Observed-at contract: per-leg markSource tracks the supplying tier."""
    rows = [
        snap_row(0, 100.0, "CE", 8.0, spot=100.0),
        snap_row(1, 100.0, "CE", 9.0, spot=100.0),
    ]
    _write_chain_file(
        tmp_path / "options_chain10s" / "IRFC" / "2026-11-20.jsonl",
        spot=200.0, start=T0 + timedelta(minutes=2), count=2)
    provider = CompositeChainProvider([
        SnapshotChainProvider(session_factory=lambda: FakeSession(rows)),
        FileChainProvider(root=tmp_path),
    ])
    r = build_replay([leg(strike=100.0)], T0, T0 + timedelta(minutes=3),
                     provider, lot_size=1, costs=False)
    assert r.skipped is None
    first = r.frames[0]
    assert first["markSource"]["100-CE"] == "snapshot"
    assert first["markObservedAt"]["100-CE"] == T0.isoformat()
    assert first["spotObservedAt"] is not None
    last = r.frames[-1]
    assert last["markSource"]["100-CE"] == "file"
    assert last["markObservedAt"]["100-CE"] is not None
