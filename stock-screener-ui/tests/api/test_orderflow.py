"""Order-flow aggregation, recorder and API contract tests.

All feed I/O is faked: the tests exercise the arithmetic and the lifecycle,
never a live broker socket.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from unittest import mock

import pytest

import config
from api.orderflow.aggregate import SessionAggregator, classify_side, price_bucket
from api.orderflow.recorder import (
    OrderFlowRecorder,
    RecorderUnavailable,
    load_session,
    near_month_future,
)

# Pure aggregation/recorder lifecycle with a faked feed: no broker socket, no
# network, ~1s for the whole file, so every test here belongs to the unit tier.
pytestmark = pytest.mark.unit


def _level(price: float, qty: float) -> dict:
    return {"price": price, "quantity": qty, "orders": 2}


def _tick(
    *,
    ltp: float = 25750.0,
    volume: float = 1000.0,
    ltq: float = 10.0,
    depth: bool = True,
) -> dict:
    book = {
        "buy": [_level(25749.8 - i * 0.05, 100 + i) for i in range(5)],
        "sell": [_level(25750.2 + i * 0.05, 120 + i) for i in range(5)],
    }
    return {
        "ltp": ltp,
        "volume": volume,
        "ltq": ltq,
        "cp": 25700.0,
        "depth": book if depth else {"buy": [], "sell": []},
        "day": {"open": 25700.0, "high": 25800.0, "low": 25600.0},
    }


class TestSideAndBucket:
    def test_lift_offer_is_buy(self):
        assert classify_side(25750.2, [_level(25749.8, 1)], [_level(25750.2, 1)]) == 1

    def test_hit_bid_is_sell(self):
        assert classify_side(25749.8, [_level(25749.8, 1)], [_level(25750.2, 1)]) == -1

    def test_inside_spread_is_unknown(self):
        assert classify_side(25750.0, [_level(25749.8, 1)], [_level(25750.2, 1)]) == 0

    def test_no_book_is_unknown(self):
        assert classify_side(25750.0, [], []) == 0

    def test_bucket_snaps_to_tick(self):
        assert price_bucket(25750.0499) == 25750.05
        assert price_bucket(25750.0) == 25750.0


class TestAggregator:
    def test_first_tick_sets_volume_baseline_without_print(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        events = agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        assert [e["k"] for e in events] == ["b"]
        assert agg.prints == 0

    def test_volume_delta_becomes_a_classified_print(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        events = agg.ingest(
            _tick(ltp=25750.2, volume=1025, ltq=25),
            "2026-12-03T09:15:02+05:30",
        )
        prints = [e for e in events if e["k"] == "p"]
        assert prints == [{
            "k": "p", "t": "2026-12-03T09:15:02+05:30",
            "p": 25750.2, "q": 25.0, "s": 1, "c": 0, "u": 0,
        }]
        payload = agg.payload()
        assert payload["session"]["buy"] == 25
        assert payload["session"]["delta"] == 25
        assert payload["bars"][0]["levels"][0]["buy"] == 25

    def test_coalesced_delta_is_flagged_and_counted(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        events = agg.ingest(
            _tick(ltp=25749.8, volume=1100, ltq=25),
            "2026-12-03T09:15:05+05:30",
        )
        prints = [e for e in events if e["k"] == "p"]
        assert prints[0]["q"] == 25  # only ltq gets a side
        assert prints[0]["c"] == 1
        assert prints[0]["s"] == -1
        assert prints[1] == {
            "k": "p", "t": "2026-12-03T09:15:05+05:30", "p": 25749.8,
            "q": 75.0, "s": 0, "c": 0, "u": 1,
        }
        session = agg.payload()["session"]
        assert session["coalesced"] == 1
        assert session["sell"] == 25
        assert session["unknown"] == 75
        assert session["volume"] == 100

    def test_day_change_uses_previous_close_not_the_recording_start(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(ltp=25700.0, volume=1000), "2026-12-03T12:08:00+05:30")
        agg.ingest(_tick(ltp=25750.0, volume=1025, ltq=25), "2026-12-03T12:09:00+05:30")
        session = agg.payload()["session"]
        assert session["prev_close"] == 25700
        assert session["change_pct"] == pytest.approx((25750 / 25700 - 1) * 100, rel=1e-6)

    def test_one_level_quote_does_not_replace_five_level_book(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        assert len(agg.last_book["bids"]) == 5
        touch = {
            "ltp": 25750.0, "volume": 1000, "ltq": 0,
            "depth": {"buy": [_level(25749.9, 3)], "sell": [_level(25750.1, 4)]},
        }
        agg.ingest(touch, "2026-12-03T09:15:01+05:30")
        assert len(agg.last_book["bids"]) == 1
        # The last *five-level* snapshot still backs the payload ladder.
        assert len(agg.book_series[-1]["b"]) == 5

    def test_profile_and_cvd_accumulate(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        agg.ingest(_tick(ltp=25750.2, volume=1010, ltq=10), "2026-12-03T09:15:01+05:30")
        agg.ingest(_tick(ltp=25749.8, volume=1030, ltq=20), "2026-12-03T09:15:02+05:30")
        payload = agg.payload()
        assert payload["session"]["buy"] == 10
        assert payload["session"]["sell"] == 20
        assert payload["session"]["cvd"] == -10
        assert payload["bars"][0]["cvd"] == -10
        assert sum(row["total"] for row in payload["profile"]) == 30

    def test_replay_round_trip_matches_live_payload(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        events = []
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        for i in range(1, 6):
            events.extend(agg.ingest(
                _tick(ltp=25750.0 + i * 0.05, volume=1000 + i * 25, ltq=25),
                f"2026-12-03T09:15:{i:02d}+05:30",
            ))
        replayed = SessionAggregator.from_records(
            events, symbol="NIFTY-FUT", contract="NIFTY26DECFUT",
        )
        live = agg.payload()
        rebuilt = replayed.payload()
        assert rebuilt["session"]["volume"] == live["session"]["volume"]
        assert rebuilt["session"]["delta"] == live["session"]["delta"]
        assert rebuilt["session"]["prints"] == live["session"]["prints"]
        assert rebuilt["session"]["prev_close"] == live["session"]["prev_close"]
        assert rebuilt["session"]["change_pct"] == pytest.approx(
            live["session"]["change_pct"], rel=1e-6
        )
        assert rebuilt["profile"] == live["profile"]

    def test_recent_prints_expose_a_stable_sequence(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        agg.ingest(_tick(volume=1025, ltq=25), "2026-12-03T09:15:02+05:30")
        agg.ingest(_tick(volume=1050, ltq=25), "2026-12-03T09:15:04+05:30")
        rows = agg.prints_since(0)
        assert [row["id"] for row in rows] == [1, 2]
        assert [row["id"] for row in agg.prints_since(1)] == [2]

    def test_big_prints_keep_the_largest_and_replay(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        events = agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        volume = 1000
        for index, qty in enumerate([10, 500, 20, 300], start=1):
            volume += qty
            events.extend(agg.ingest(
                _tick(volume=volume, ltq=qty),
                f"2026-12-03T09:15:{index:02d}+05:30",
            ))
        payload = agg.payload()
        assert [row["qty"] for row in payload["big_prints"]] == [500, 300, 20, 10]
        replayed = SessionAggregator.from_records(
            events, symbol="NIFTY-FUT", contract="NIFTY26DECFUT",
        ).payload()
        assert replayed["big_prints"] == payload["big_prints"]

    def test_payload_never_claims_more_than_five_levels(self):
        agg = SessionAggregator("NIFTY-FUT", "NIFTY26DECFUT")
        agg.ingest(_tick(volume=1000), "2026-12-03T09:15:00+05:30")
        payload = agg.payload()
        assert payload["capabilities"]["depth_levels"] == 5
        assert payload["limits"]["side"].startswith("inferred")
        assert len(payload["book"]["bids"]) == 5


class TestContract:
    def test_near_month_on_a_mid_month_day(self):
        from datetime import date

        symbol, expiry = near_month_future("NIFTY", date(2026, 12, 3))
        assert symbol == "NIFTY26DECFUT"
        assert expiry == "2026-12-31"

    def test_rolls_after_expiry(self):
        from datetime import date

        symbol, expiry = near_month_future("BANKNIFTY", date(2027, 1, 1))
        assert symbol == "BANKNIFTY27JANFUT"
        assert expiry == "2027-01-28"


class _FakeSub:
    def __init__(self):
        self.released = False

    def release(self):
        self.released = True


class _FakeFeed:
    def __init__(self):
        self.args = None
        self.sub = _FakeSub()

    def __call__(self, feed, token, symbol, on_tick, on_error):
        self.args = (feed, token, symbol)
        self.on_tick = on_tick
        self.on_error = on_error
        return self.sub


@pytest.fixture
def feed():
    return _FakeFeed()


def _recorder(feed, tmp_path: Path, *, token=("APP:TOK", None)):
    rec = OrderFlowRecorder(
        subscribe=feed,
        now=lambda: datetime(2026, 12, 3, 9, 15, tzinfo=config.IST),
        data_root=tmp_path,
    )
    return rec, token


class TestRecorder:
    def test_start_records_ticks_and_writes_jsonl(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch("api.orderflow.recorder._resolve_fyers_token", return_value=("APP:TOK", None)), \
             mock.patch("api.orderflow.recorder._market_open", return_value=True):
            status = rec.start()
            assert status["running"] is True
            assert status["broker_symbol"] == "NSE:NIFTY26DECFUT"

            feed.on_tick("NSE:NIFTY26DECFUT", _tick(volume=1000))
            feed.on_tick("NSE:NIFTY26DECFUT", _tick(ltp=25750.2, volume=1025, ltq=25))
            payload = rec.payload()
            assert payload["session"]["prints"] == 1
            assert payload["symbol"] == "NIFTY-FUT"
            path = tmp_path / "2026-12-03" / "NIFTY-FUT.jsonl"
            assert path.exists()
            kinds = [json.loads(line)["k"] for line in path.read_text().splitlines()]
            assert "p" in kinds and "b" in kinds
            rec.stop()
            assert feed.sub.released is True
            assert rec.status()["running"] is False

    def test_default_subscribe_keys_listener_by_bare_symbol(self):
        from api.orderflow.recorder import _default_subscribe

        hub = mock.Mock()
        with mock.patch("api.broker_hub.get_hub", return_value=hub):
            _default_subscribe(
                "fyers", "APP:TOK", "NSE:NIFTY26DECFUT", mock.Mock(), mock.Mock()
            )
        hub.subscribe_as.assert_called_once()
        args = hub.subscribe_as.call_args.args
        assert args[0] == "fyers"
        assert args[2] == "NIFTY26DECFUT"  # app key the hub dispatches to
        assert args[3] == "NSE:NIFTY26DECFUT"  # wire symbol

    def test_restart_restores_the_same_days_session(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch("api.orderflow.recorder._resolve_fyers_token", return_value=("APP:TOK", None)):
            rec.start()
            feed.on_tick("NSE:NIFTY26DECFUT", _tick(volume=1000))
            feed.on_tick("NSE:NIFTY26DECFUT", _tick(ltp=25750.2, volume=1025, ltq=25))
            before = rec.payload()["session"]["prints"]
            rec.stop()

        second_feed = _FakeFeed()
        again, _ = _recorder(second_feed, tmp_path)
        with mock.patch("api.orderflow.recorder._resolve_fyers_token", return_value=("APP:TOK", None)):
            again.start()
            after = again.payload()["session"]["prints"]
            assert after == before
            # The first tick after a restart is a new volume baseline; the gap
            # is deliberately not attributed to a side.
            second_feed.on_tick("NSE:NIFTY26DECFUT", _tick(ltp=25750.4, volume=1050, ltq=25))
            assert again.payload()["session"]["prints"] == before
            second_feed.on_tick("NSE:NIFTY26DECFUT", _tick(ltp=25750.4, volume=1075, ltq=25))
            assert again.payload()["session"]["prints"] == before + 1
            again.stop()

    def test_start_without_token_is_actionable(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch(
            "api.orderflow.recorder._resolve_fyers_token",
            return_value=(None, "Fyers is not connected."),
        ):
            with pytest.raises(RecorderUnavailable) as exc:
                rec.start()
        assert exc.value.code == "orderflow_no_token"
        assert "Fyers" in str(exc.value)

    def test_unknown_feed_is_rejected(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with pytest.raises(RecorderUnavailable) as exc:
            rec.start(feed="zerodha")
        assert exc.value.code == "orderflow_feed_unsupported"

    def test_upstox_uses_the_instrument_key(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch(
            "api.orderflow.recorder._resolve_upstox_token", return_value=("TOK", None)
        ), mock.patch(
            "api.orderflow.recorder._resolve_upstox_contract",
            return_value=("NSE_FO|12345", "NIFTY FUT 29 DEC 26", "2026-12-29", 0.05, None),
        ):
            status = rec.start(feed="upstox")
        assert status["broker_symbol"] == "NSE_FO|12345"
        assert status["capabilities"]["has_order_counts"] is False
        assert feed.args == ("upstox", "TOK", "NSE_FO|12345")
        rec.stop()

    def test_second_underlying_reports_busy(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch("api.orderflow.recorder._resolve_fyers_token", return_value=("APP:TOK", None)):
            rec.start(underlying="NIFTY")
            with pytest.raises(RecorderUnavailable) as exc:
                rec.start(underlying="BANKNIFTY")
            assert exc.value.code == "orderflow_busy"
            rec.stop()


class TestFyersTokenResolution:
    """The broker token resolver is async; the sync recorder must still drive it.

    Regression: ``api.reports_api.fyers_ws._resolve_token`` became a coroutine,
    and the old helper returned it unawaited, so ``start()`` always failed with
    "Could not read the Fyers session: cannot unpack non-iterable coroutine
    object" instead of subscribing.
    """

    def test_resolve_fyers_token_returns_the_async_result(self):
        from api.orderflow import recorder as recorder_mod

        async def _resolve():
            return "APP:TOK", None

        with mock.patch("api.reports_api.fyers_ws._resolve_token", _resolve):
            assert recorder_mod._resolve_fyers_token() == ("APP:TOK", None)

    def test_start_uses_the_async_token_instead_of_failing(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)

        async def _resolve():
            return "APP:TOK", None

        with mock.patch("api.reports_api.fyers_ws._resolve_token", _resolve), \
             mock.patch("api.orderflow.recorder._market_open", return_value=True):
            status = rec.start()
        try:
            assert status["running"] is True
            assert status["broker_symbol"] == "NSE:NIFTY26DECFUT"
            assert feed.args[0] == "fyers"
            assert feed.args[1] == "APP:TOK"
        finally:
            rec.stop()


class TestSessionLoad:
    def test_load_rebuilds_a_finished_session(self, feed, tmp_path):
        rec, _ = _recorder(feed, tmp_path)
        with mock.patch("api.orderflow.recorder._resolve_fyers_token", return_value=("APP:TOK", None)), \
             mock.patch("api.orderflow.recorder._market_open", return_value=False):
            rec.start()
            feed.on_tick("NSE:NIFTY26DECFUT", _tick(volume=1000))
            feed.on_tick("NSE:NIFTY26DECFUT", _tick(ltp=25750.2, volume=1025, ltq=25))
            rec.stop()
        payload = load_session("2026-12-03", "NIFTY-FUT", data_root=tmp_path)
        assert payload is not None
        assert payload["session"]["prints"] == 1
        assert payload["session"]["buy"] == 25

    def test_missing_session_is_none(self, tmp_path):
        assert load_session("2026-12-03", "NIFTY-FUT", data_root=tmp_path) is None

    def test_load_session_cache_reuses_parsed_payload(self, tmp_path):
        import os

        from api.orderflow import store

        day = tmp_path / "2026-12-03"
        day.mkdir()
        path = day / "NIFTY-FUT.jsonl"
        path.write_text(
            json.dumps({"k": "p", "t": "2026-12-03T09:15:02+05:30",
                        "p": 25750.0, "q": 10.0, "s": 1, "c": 0, "u": 0})
            + "\n"
        )
        (day / "NIFTY-FUT.meta.json").write_text(json.dumps({
            "symbol": "NIFTY-FUT", "contract": "NIFTY26DECFUT", "feed": "fyers",
            "capabilities": {"depth_levels": 5, "has_order_counts": True},
        }))

        calls = {"n": 0}
        original = store.read_records

        def counting(p):
            calls["n"] += 1
            return original(p)

        with mock.patch("api.orderflow.recorder.store.read_records", counting):
            first = load_session("2026-12-03", "NIFTY-FUT", data_root=tmp_path)
            second = load_session("2026-12-03", "NIFTY-FUT", data_root=tmp_path)
            assert first is not None and second is not None
            assert calls["n"] == 1
            st = path.stat()
            os.utime(path, (st.st_atime + 10, st.st_mtime + 10))
            load_session("2026-12-03", "NIFTY-FUT", data_root=tmp_path)
            assert calls["n"] == 2


class TestApi:
    def test_status_requires_auth(self, client):
        response = client.get("/api/orderflow/status")
        assert response.status_code in (401, 403)

    def test_status_shape(self, auth_client):
        fake = mock.Mock()
        fake.status.return_value = {"running": False, "symbol": "NIFTY-FUT"}
        with mock.patch("api.orderflow.router.get_recorder", return_value=fake), \
             mock.patch("api.orderflow.router.list_sessions", return_value=[]):
            response = auth_client.get("/api/orderflow/status")
        assert response.status_code == 200
        body = response.json()
        assert body["running"] is False
        assert body["underlyings"][:2] == ["NIFTY", "BANKNIFTY"]

    def test_empty_session_is_explicit(self, auth_client):
        fake = mock.Mock()
        fake.payload.return_value = None
        with mock.patch("api.orderflow.router.get_recorder", return_value=fake), \
             mock.patch("api.orderflow.router.list_sessions", return_value=[]):
            response = auth_client.get("/api/orderflow/session")
        assert response.status_code == 200
        body = response.json()
        assert body["session"] is None
        assert body["reason"] == "no_session"

    def test_start_error_maps_to_503(self, auth_client):
        fake = mock.Mock()
        fake.start.side_effect = RecorderUnavailable("no token", code="orderflow_no_token")
        with mock.patch("api.orderflow.router.get_recorder", return_value=fake):
            response = auth_client.post("/api/orderflow/start", json={"underlying": "NIFTY"})
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "orderflow_no_token"


