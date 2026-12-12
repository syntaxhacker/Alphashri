"""Unit tests for api/reports_api/nifty.py.

Pure helpers are tested directly (no network). The live endpoint's Upstox
layer is mocked; snapshot persistence is redirected to tmp_path.
Call endpoint functions directly, passing every Query param explicitly
(FastAPI Query defaults are Param objects when called outside HTTP).
"""

import asyncio
import json
import os
import time
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

import api.options as options_mod
import api.reports_api.nifty as nifty
from api.reports_api.nifty import (
    build_leg,
    build_report,
    compute_gex,
    compute_max_pain,
    compute_pcr,
    create_nifty_snapshot,
    get_nifty_expiries,
    get_nifty_live,
    get_nifty_replay,
    get_nifty_report,
    get_sensex_live,
    get_sentiment,
    parse_chain_payload,
    has_usable_chain,
    read_snapshot,
    top_walls,
    write_snapshot,
)

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_live_cache(monkeypatch, tmp_path):
    nifty._live_cache.clear()
    nifty._sensex_cache.clear()
    nifty._live_ws_cache.clear()
    nifty._SNAPSHOT_READ_CACHE.clear()
    nifty._DERIVED_SNAPSHOT_CACHE.clear()
    nifty._TAPE_READ_CACHE.clear()
    # Expiries cache in api.options must also be cleared for deterministic
    # expiry selection tests (test_default_expiry_uses_nearest).
    options_mod._expiries_cache.clear()
    # Breadth persistence is a repo file; tests get their own and start cold.
    monkeypatch.setattr(nifty, "_BREADTH_LAST_PATH",
                        tmp_path / "breadth_last.json")
    monkeypatch.setattr(nifty, "_BREADTH_LAST",
                        {"loaded": True, "block": None})
    yield
    nifty._live_cache.clear()
    nifty._sensex_cache.clear()
    nifty._live_ws_cache.clear()
    nifty._SNAPSHOT_READ_CACHE.clear()
    nifty._DERIVED_SNAPSHOT_CACHE.clear()
    nifty._TAPE_READ_CACHE.clear()
    options_mod._expiries_cache.clear()


@pytest.fixture()
def _tmp_snapshots(tmp_path, monkeypatch):
    monkeypatch.setattr(nifty, "SNAPSHOT_DIR", tmp_path)
    return tmp_path


@pytest.fixture()
def _tmp_replay(tmp_path, monkeypatch):
    monkeypatch.setattr(nifty, "SNAPSHOT_LOG_DIR", tmp_path)
    return tmp_path


def _chain_payload(expiry: str = "2026-10-13"):
    """Minimal Upstox-shaped /option/chain payload (3 strikes)."""
    def side(ltp, close, oi, prev_oi, vol):
        return {"market_data": {"ltp": ltp, "close_price": close, "oi": oi,
                                "prev_oi": prev_oi, "volume": vol}}
    return {
        "underlying_spot_price": 22363.35,
        "data": [
            {"expiry": expiry, "strike_price": 22400.0,
             "underlying_spot_price": 22363.35,
             "call_options": side(50.0, 60.0, 1000, 800, 500),
             "put_options": side(70.0, 60.0, 2000, 1500, 900)},
            {"expiry": expiry, "strike_price": 22300.0,
             "underlying_spot_price": 22363.35,
             "call_options": side(90.0, 80.0, 500, 550, 100),
             "put_options": side(40.0, 45.0, 3000, 3200, 200)},
            {"expiry": expiry, "strike_price": 22500.0,
             "underlying_spot_price": 22363.35,
             "call_options": side(20.0, 25.0, 5000, 4000, 300),
             "put_options": side(120.0, 100.0, 100, 90, 50)},
        ],
    }



class TestSentiment:
    def test_long_buildup(self):
        assert get_sentiment(5.0, 1000)["type"] == "Long Buildup"

    def test_short_buildup(self):
        assert get_sentiment(-5.0, 1000)["type"] == "Short Buildup"

    def test_short_covering(self):
        assert get_sentiment(5.0, -1000)["type"] == "Short Covering"

    def test_long_unwinding(self):
        assert get_sentiment(-5.0, -1000)["type"] == "Long Unwinding"

    def test_neutral_on_small_oi_change(self):
        assert get_sentiment(50.0, 50)["type"] == "Neutral"
        assert get_sentiment(-50.0, -99)["type"] == "Neutral"



class TestPcr:
    def test_basic(self):
        assert compute_pcr(150.0, 100.0) == 1.5

    def test_zero_call_base_is_none(self):
        # A zero call base is not a PCR of 0.00 — the ratio is unknown, and
        # printing 0.00 made the tape look like a pure put book.
        assert compute_pcr(150.0, 0.0) is None

    def test_rounding(self):
        assert compute_pcr(10.0, 3.0) == 3.33



class TestMaxPain:
    def test_empty(self):
        assert compute_max_pain([]) == 0.0

    def test_synthetic(self):
        rows = [
            {"strike": 100.0, "ce_oi": 10, "pe_oi": 0},
            {"strike": 110.0, "ce_oi": 0, "pe_oi": 0},
            {"strike": 120.0, "ce_oi": 0, "pe_oi": 1},
        ]
        # loss(100) = 20*1 = 20; loss(110) = 100+10 = 110; loss(120) = 200
        assert compute_max_pain(rows) == 100.0

    def test_unsorted_input(self):
        rows = [
            {"strike": 120.0, "ce_oi": 0, "pe_oi": 1},
            {"strike": 100.0, "ce_oi": 10, "pe_oi": 0},
        ]
        assert compute_max_pain(rows) == 100.0

    def test_all_zero_oi_is_zero_not_lowest_strike(self):
        """No OI anywhere means "unknown", not "the lowest strike"."""
        rows = [{"strike": 100.0, "ce_oi": 0, "pe_oi": 0},
                {"strike": 200.0, "ce_oi": 0, "pe_oi": 0}]
        assert compute_max_pain(rows) == 0.0



class TestHasUsableChain:
    def test_empty_and_none(self):
        assert has_usable_chain([]) is False
        assert has_usable_chain(None) is False

    def test_all_zero_oi_is_not_usable(self):
        assert has_usable_chain([
            {"strike": 100.0, "ce": {"oi": 0}, "pe": {"oi": 0}},
        ]) is False

    def test_any_oi_is_usable(self):
        assert has_usable_chain([
            {"strike": 100.0, "ce": {"oi": 0}, "pe": {"oi": 0}},
            {"strike": 200.0, "ce": {"oi": 5}, "pe": {"oi": 0}},
        ]) is True

    def test_missing_legs_do_not_raise(self):
        assert has_usable_chain([{"strike": 100.0}]) is False



class TestParseChain:
    def test_expiry_spot_rows(self):
        expiry, spot, rows = parse_chain_payload(_chain_payload())
        assert expiry == "2026-10-13"
        assert spot == 22363.35
        assert [r["strike"] for r in rows] == [22300.0, 22400.0, 22500.0]

    def test_leg_math(self):
        _, _, rows = parse_chain_payload(_chain_payload())
        ce = rows[1]["ce"]  # 22400 CE: ltp 50, close 60, oi 1000, prev 800
        assert ce["oi_change"] == 200
        assert ce["price_change"] == -10.0
        assert ce["sentiment"]["type"] == "Short Buildup"

    def test_build_leg_missing_market_data(self):
        leg = build_leg({})
        assert leg["oi"] == 0 and leg["sentiment"]["type"] == "Neutral"

    def test_empty_payload(self):
        assert parse_chain_payload({}) == ("", 0.0, [])



class TestBuildReport:
    def test_totals_and_walls(self):
        _, spot, rows = parse_chain_payload(_chain_payload())
        rep = build_report("2026-10-13", spot, rows, mode="live")
        assert rep["mode"] == "live"
        assert rep["pcr_oi"] == compute_pcr(2000 + 3000 + 100, 1000 + 500 + 5000)
        assert rep["pcr_vol"] == compute_pcr(900 + 200 + 50, 500 + 100 + 300)
        assert rep["walls"]["calls"][0]["strike"] == 22500.0
        assert rep["walls"]["calls"][0]["oi"] == 5000
        assert rep["walls"]["puts"][0]["strike"] == 22300.0
        assert rep["walls"]["puts"][0]["oi"] == 3000
        assert len(rep["walls"]["calls"]) == 3

    def test_max_pain_uses_the_full_chain(self):
        rows = [
            {"strike": 20000.0, "ce": build_leg({}), "pe": build_leg({})},
            {"strike": 22300.0, "ce": build_leg({"ltp": 1, "close_price": 1, "oi": 10, "prev_oi": 0, "volume": 0}),
             "pe": build_leg({})},
            {"strike": 22400.0, "ce": build_leg({}),
             "pe": build_leg({"ltp": 1, "close_price": 1, "oi": 10, "prev_oi": 0, "volume": 0})},
        ]
        # Far 20000 strike carries huge OI. Max pain is a CHAIN-wide concept
        # (the strike where the writers lose least), so the full chain decides
        # it — truncating to a ±window around spot printed a level that was
        # not the chain's pain point at all.
        rows[0]["ce"] = build_leg({"ltp": 1, "close_price": 1, "oi": 10**9, "prev_oi": 0, "volume": 0})
        rep = build_report("2026-10-13", 22363.35, rows, mode="live")
        assert rep["max_pain"] == 20000.0
        # The scope that was covered is reported next to the level.
        assert rep["max_pain_scope_pts"] == pytest.approx(2363.35)

    def test_top_walls_limit(self):
        rows = [{"strike": float(s), "ce": {"oi": s}, "pe": {"oi": 0}} for s in (1, 2, 3, 4, 5)]
        assert [w["strike"] for w in top_walls(rows, "ce")] == [5.0, 4.0, 3.0]



class TestSnapshots:
    def test_roundtrip(self, _tmp_snapshots):
        data = {"mode": "snapshot", "date": "2026-10-12", "spot": 1.0}
        path = write_snapshot("2026-10-12", data)
        assert path.exists()
        assert read_snapshot("2026-10-12") == data

    def test_missing_returns_none(self, _tmp_snapshots):
        assert read_snapshot("1999-01-01") is None

    def test_corrupt_snapshot_returns_none(self, _tmp_snapshots):
        # A half-written / binary file used to raise UnicodeDecodeError (a
        # ValueError, not a JSONDecodeError) out of GET /nifty as a 500.
        (nifty.SNAPSHOT_DIR / "2026-10-12.json").write_bytes(
            b"\xff\xfe not json")
        assert read_snapshot("2026-10-12") is None

    # Contract change: absence is not an error. No snapshot for a date
    # (incl. a non-trading day) is a 200-empty flat envelope, so Report EOD
    # never logs a 404 network error for the quiet no-report state (tape
    # #725 / replay precedent).
    def test_get_missing_date_is_200_empty(self, _tmp_snapshots):
        out = get_nifty_report(date="1999-01-01")
        assert out == {
            "date": "1999-01-01",
            "available": False,
            "is_trading_day": False,
            "message": "no Nifty snapshot for 1999-01-01",
        }

    def test_get_missing_date_http_200(self, _tmp_snapshots):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.include_router(nifty.router)
        with TestClient(app) as client:
            res = client.get("/api/reports/nifty?date=1999-01-01")
        assert res.status_code == 200
        out = res.json()
        assert out["available"] is False
        assert out["is_trading_day"] is False
        assert out["date"] == "1999-01-01"
        assert out["message"] == "no Nifty snapshot for 1999-01-01"

    def test_get_serves_saved(self, _tmp_snapshots):
        write_snapshot("2026-10-12", {"mode": "snapshot", "spot": 22363.35})
        assert get_nifty_report(date="2026-10-12")["spot"] == 22363.35

    def test_get_backfills_delta_flip_for_old_snapshots(self, _tmp_snapshots):
        # Snapshots written before the flip existed have no delta_flip key but
        # still carry per-leg deltas, so the route derives the block on read.
        write_snapshot("2026-10-14", {
            "mode": "snapshot",
            "spot": 20000.0,
            "strikes": [
                {"strike": 20000,
                 "ce": {"oi": 100, "delta": 0.5, "sentiment": "Neutral"},
                 "pe": {"oi": 300, "delta": 0.5, "sentiment": "Neutral"}},
                {"strike": 20100,
                 "ce": {"oi": 300, "delta": 0.5, "sentiment": "Neutral"},
                 "pe": {"oi": 100, "delta": 0.5, "sentiment": "Neutral"}},
            ],
            "positioning": {"verdict": "balanced", "strikes": []},
        })
        rep = get_nifty_report(date="2026-10-14")
        assert rep["positioning"]["delta_flip"] == 20100
        assert rep["positioning"]["strikes"][0]["net_state"] < 0
        # The stored file is left untouched — this is a read-time projection.
        stored = read_snapshot("2026-10-14")
        assert "delta_flip" not in stored["positioning"]

    def test_bad_date_400(self, _tmp_snapshots):
        with pytest.raises(HTTPException) as exc:
            get_nifty_report(date="not-a-date")
        assert exc.value.status_code == 400



class TestReadCaches:
    def test_tape_parse_is_cached_until_the_file_grows(
            self, tmp_path, monkeypatch):
        monkeypatch.setattr(nifty, "TAPE_DIR", tmp_path)
        path = tmp_path / "2026-11-02.jsonl"
        path.write_text(json.dumps({"t": "a", "spot": 1.0}) + "\n")
        calls = {"n": 0}
        real_loads = json.loads

        def counting(*args, **kwargs):
            calls["n"] += 1
            return real_loads(*args, **kwargs)

        monkeypatch.setattr(nifty.json, "loads", counting)

        first = nifty.read_tape("2026-11-02")
        assert calls["n"] == 1
        second = nifty.read_tape("2026-11-02")
        assert second == first
        assert second is not first      # a caller may append to its list
        assert calls["n"] == 1          # parse served from the cache

        with open(path, "a") as f:
            f.write(json.dumps({"t": "b", "spot": 2.0}) + "\n")
        third = nifty.read_tape("2026-11-02")
        assert [row["t"] for row in third] == ["a", "b"]
        assert calls["n"] == 3          # two new lines parsed, first one cached

    def test_snapshot_parse_is_cached_and_replaced_atomically(
            self, _tmp_snapshots):
        data = {"spot": 1.0, "strikes": [{"strike": 23_000.0}]}
        write_snapshot("2026-11-02", data)

        first = read_snapshot("2026-11-02")
        second = read_snapshot("2026-11-02")
        assert first == data and second == data
        assert first is not second      # dict copies, never the cached object

        # An atomic replace swaps the inode. Force the replacement to keep the
        # original mtime_ns and size so st_ino is the only changed stamp — this
        # is the collision a (mtime_ns, size)-only cache cannot detect.
        path = _tmp_snapshots / "2026-11-02.json"
        original = path.stat()
        write_snapshot("2026-11-02", {**data, "spot": 2.0})
        replaced = path.stat()
        assert replaced.st_ino != original.st_ino
        assert replaced.st_size == original.st_size
        os.utime(path, ns=(replaced.st_atime_ns, original.st_mtime_ns))
        assert path.stat().st_mtime_ns == original.st_mtime_ns
        assert read_snapshot("2026-11-02")["spot"] == 2.0

    def test_derived_cache_invalidates_on_same_stamp_replace(self, _tmp_snapshots):
        # The positioning/GEX projection is cached on the file stamp. An
        # os.replace swap can reuse mtime_ns and size; only st_ino changes.
        def report(ce_oi):
            return {
                "spot": 20_000.0,
                "strikes": [
                    {"strike": 20_000.0,
                     "ce": {"oi": ce_oi, "gamma": 0.05},
                     "pe": {"oi": 300_000, "gamma": 0.05}},
                ],
            }

        path = _tmp_snapshots / "2026-11-02.json"
        old = report(100_000)
        write_snapshot("2026-11-02", old)
        original = path.stat()
        assert nifty._derived_snapshot("2026-11-02", old)["gex"]["net_total"] == -20.0

        # Equal byte length but a different GEX; pin mtime_ns to the original.
        new = report(200_000)
        assert len(json.dumps(new, separators=(",", ":"))) == len(
            json.dumps(old, separators=(",", ":")))
        write_snapshot("2026-11-02", new)
        replaced = path.stat()
        assert replaced.st_ino != original.st_ino
        assert replaced.st_size == original.st_size
        os.utime(path, ns=(replaced.st_atime_ns, original.st_mtime_ns))
        assert path.stat().st_mtime_ns == original.st_mtime_ns

        derived = nifty._derived_snapshot("2026-11-02", new)
        assert derived["gex"]["net_total"] == -10.0
        assert derived["gex"] == nifty.compute_gex(new["strikes"], new["spot"])

    def test_get_reprojects_a_rewritten_snapshot(self, _tmp_snapshots,
                                                 monkeypatch):
        monkeypatch.setattr(nifty, "_nifty_md", lambda: None)
        old = {"spot": 20_000.0,
               "strikes": [{"strike": 20_000.0,
                            "ce": {"oi": 100, "delta": 0.5,
                                   "sentiment": "Neutral"},
                            "pe": {"oi": 300, "delta": 0.5,
                                   "sentiment": "Neutral"}}]}
        write_snapshot("2026-11-02", old)
        assert get_nifty_report(date="2026-11-02")["spot"] == 20_000.0

        write_snapshot("2026-11-02", {**old, "spot": 20_100.0})
        assert get_nifty_report(date="2026-11-02")["spot"] == 20_100.0



def _mock_chain(payload):
    fetch = AsyncMock(return_value=payload)
    expiries = AsyncMock(return_value={"expiries": [{"date": "2026-10-13"}]})
    return patch("api.options.fetch_upstox", fetch), patch("api.options.get_expiries", expiries)


class TestLiveEndpoint:
    async def test_shape(self):
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            rep = await get_nifty_live(expiry="2026-10-13")
        assert rep["mode"] == "live"
        for key in ("expiry", "spot", "fetched_at", "pcr_oi", "pcr_vol",
                    "max_pain", "walls", "strikes"):
            assert key in rep, f"missing {key}"
        assert len(rep["strikes"]) == 3

    async def test_default_expiry_uses_nearest(self):
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            rep = await get_nifty_live(expiry=None)
        assert rep["expiry"] == "2026-10-13"

    async def test_default_expiry_skips_todays_expiry(self):
        """When the nearest expiry is today (days_to_expiry=0), the next
        expiry (days_to_expiry>0) must be chosen."""
        fetch = AsyncMock(return_value=_chain_payload("2026-10-20"))
        # Two expiries: today (0 days) and next week (7 days).
        expiries = AsyncMock(return_value={
            "expiries": [
                {"date": "2026-10-13", "days_to_expiry": 0},
                {"date": "2026-10-20", "days_to_expiry": 7},
            ]
        })
        with patch("api.options.fetch_upstox", fetch), \
             patch("api.options.get_expiries", expiries):
            rep = await get_nifty_live(expiry=None)
        # Must pick the future expiry, not today's.
        assert rep["expiry"] == "2026-10-20"

    async def test_cache_ttl(self):
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            first = await get_nifty_live(expiry="2026-10-13")
            second = await get_nifty_live(expiry="2026-10-13")
        assert first is second

    async def test_fetch_failure_is_502(self):
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2, patch("api.options.fetch_upstox", side_effect=RuntimeError("boom")):
            nifty._live_cache.clear()
            with pytest.raises(HTTPException) as exc:
                await get_nifty_live(expiry="2026-10-13")
        assert exc.value.status_code == 502

    async def test_candles_attached(self):
        from api.reports_api import nifty as n_mod
        p1, p2 = _mock_chain(_chain_payload())
        fake = [{"time": "2026-10-12T09:15:00+05:30", "open": 1.0,
                 "high": 2.0, "low": 0.5, "close": 1.5, "volume": 0}]
        # /nifty/live starts the per-minute recorder, and while the market is
        # open that recorder pulls its own candles (walkback_days=0). Silence
        # it so the call count is deterministic.
        with p1, p2, patch.object(n_mod, "_fetch_nifty_candles",
                                  return_value=fake) as fc, \
             patch.object(n_mod, "record_nifty_tape_tick",
                          AsyncMock(return_value=None)), \
             patch("trading.utils.is_market_open", return_value=False):
            nifty._live_cache.clear()
            n_mod._candles_cache.clear()
            rep = await get_nifty_live(expiry="2026-10-13")
        fc.assert_called_once()
        assert rep["candles"] == fake
        n_mod._candles_cache.clear()

    def test_fetch_candles_never_raises(self):
        from api.reports_api import nifty as n_mod
        with patch("yfinance.download", side_effect=RuntimeError("down")):
            assert n_mod._fetch_nifty_candles("2026-10-12") == []


class TestLiveRefresh:
    def test_live_ttl_is_five_seconds(self):
        assert nifty._LIVE_TTL == 5

    async def test_cache_serves_within_ttl_and_recomputes_after(self):
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            first = await get_nifty_live(expiry="2026-10-13")
            second = await get_nifty_live(expiry="2026-10-13")
            assert first is second
            # Age the entry past the TTL: the next call must recompute.
            nifty._live_cache["2026-10-13"]["ts"] -= (nifty._LIVE_TTL + 1)
            third = await get_nifty_live(expiry="2026-10-13")
        assert third is not first

    async def test_compute_live_runs_candles_off_event_loop(self, monkeypatch):
        """The yfinance candle fetch must not run on the event loop thread."""
        from api.reports_api import nifty as n_mod
        p1, p2 = _mock_chain(_chain_payload())
        # The call site now goes through the 60s candle cache wrapper.
        monkeypatch.setattr(n_mod, "_fetch_nifty_candles_cached", lambda *a, **k: [])
        seen: list = []
        real_to_thread = asyncio.to_thread

        async def _spy(func, /, *args, **kwargs):
            seen.append(func)
            return await real_to_thread(func, *args, **kwargs)

        monkeypatch.setattr(asyncio, "to_thread", _spy)
        with p1, p2:
            await n_mod._compute_live("2026-10-13")
        assert any(f is n_mod._fetch_nifty_candles_cached for f in seen)

    def test_candle_cache_avoids_refetch(self, monkeypatch):
        """The 5s report TTL must not hit Yahoo every 5s."""
        from api.reports_api import nifty as n_mod
        n_mod._candles_cache.clear()
        calls = {"n": 0}

        def _fake(date_str, walkback_days=0):
            calls["n"] += 1
            return [{"time": "t", "close": 1.0}]

        monkeypatch.setattr(n_mod, "_fetch_nifty_candles", _fake)
        a = n_mod._fetch_nifty_candles_cached("2026-10-13")
        b = n_mod._fetch_nifty_candles_cached("2026-10-13")
        assert a == b
        assert calls["n"] == 1  # second call served from cache
        n_mod._candles_cache.clear()


class TestExpiriesEndpoint:
    async def test_returns_expiries(self):
        _, p2 = _mock_chain(_chain_payload())
        with p2:
            out = await get_nifty_expiries()
        assert out == {"expiries": [{"date": "2026-10-13"}]}

    async def test_failure_is_502(self):
        with patch("api.options.get_expiries", side_effect=RuntimeError("boom")):
            with pytest.raises(HTTPException) as exc:
                await get_nifty_expiries()
        assert exc.value.status_code == 502



def _ohlc_payload(open_=22100.0, high=22450.0, low=22050.0, close=22380.0):
    """Upstox /market-quote/ohlc shape — fields nest under a child 'ohlc'."""
    return {
        "data": {
            "BSE_INDEX|SENSEX": {
                "ohlc": {"open": open_, "high": high, "low": low, "close": close},
                "last_price": close,
                "instrument_token": "BSE_INDEX|SENSEX",
            }
        }
    }


def _mock_sensex(chain=None, max_pain=22400.0, ohlc=None):
    """Patch every Upstox dependency of _compute_sensex_live.

    fetch_upstox is dispatched on the path because the function calls three
    different endpoints (option chain, max pain, OHLC quote). Pass an Exception
    for `chain`/`ohlc` to make that specific call fail.
    """
    chain = _chain_payload() if chain is None else chain
    quote = _ohlc_payload() if ohlc is None else ohlc

    async def fake_fetch(path, params=None):
        if path == "/option/chain":
            value = chain
        elif path == "/market/max-pain":
            value = {"data": {"max_pain": max_pain}}
        elif path == "/market-quote/ohlc":
            value = quote
        else:
            raise AssertionError(f"unexpected Upstox path: {path}")
        if isinstance(value, Exception):
            raise value
        return value

    return (
        patch("api.options.fetch_upstox", AsyncMock(side_effect=fake_fetch)),
        patch("api.options.get_expiries",
              AsyncMock(return_value={"expiries": [{"date": "2026-10-13"}]})),
        patch("api.options.get_instrument_key", return_value="BSE_INDEX|SENSEX"),
    )


class TestSensexEndpoint:
    async def test_shape(self):
        p1, p2, p3 = _mock_sensex()
        with p1, p2, p3:
            rep = await get_sensex_live()
        assert rep["symbol"] == "SENSEX"
        for key in ("expiry", "spot", "ohlc", "fetched_at", "pcr_oi", "pcr_vol",
                    "max_pain", "walls", "market"):
            assert key in rep, f"missing {key}"
        assert rep["walls"]["calls"] and rep["walls"]["puts"]

    async def test_ohlc_read_from_nested_block(self):
        """Regression: open/high/low live under a child 'ohlc' object.

        Reading them off the row itself always returned None, so every field
        collapsed to spot and the payload shipped a fake flat bar.
        """
        p1, p2, p3 = _mock_sensex()
        with p1, p2, p3:
            rep = await get_sensex_live()
        assert rep["ohlc"] == {
            "open": 22100.0, "high": 22450.0, "low": 22050.0, "close": 22380.0,
        }
        # Not a flat bar, and spot follows the quote's last price.
        assert rep["ohlc"]["high"] > rep["ohlc"]["low"]
        assert rep["spot"] == 22380.0

    async def test_official_max_pain_wins(self):
        p1, p2, p3 = _mock_sensex(max_pain=22400.0)
        with p1, p2, p3:
            rep = await get_sensex_live()
        assert rep["max_pain"] == 22400.0

    async def test_local_max_pain_when_official_missing(self):
        p1, p2, p3 = _mock_sensex(max_pain=0)
        with p1, p2, p3:
            rep = await get_sensex_live()
        # Falls back to the value computed from the chain, not 0.
        assert rep["max_pain"] > 0

    async def test_ohlc_failure_degrades_without_raising(self):
        p1, p2, p3 = _mock_sensex(ohlc=RuntimeError("quote down"))
        with p1, p2, p3:
            rep = await get_sensex_live()
        # The quote block is best-effort: ohlc degrades to a flat bar at spot.
        assert rep["ohlc"]["close"] == rep["spot"]

    async def test_chain_failure_is_502(self):
        p1, p2, p3 = _mock_sensex(chain=RuntimeError("boom"))
        with p1, p2, p3:
            with pytest.raises(HTTPException) as exc:
                await get_sensex_live()
        assert exc.value.status_code == 502

    async def test_no_spot_is_502(self):
        p1, p2, p3 = _mock_sensex(chain={"data": [], "underlying_spot_price": 0})
        with p1, p2, p3:
            with pytest.raises(HTTPException) as exc:
                await get_sensex_live()
        assert exc.value.status_code == 502

    async def test_cache_ttl_serves_same_object(self):
        p1, p2, p3 = _mock_sensex()
        with p1, p2, p3:
            first = await get_sensex_live()
            second = await get_sensex_live()
        assert first is second

    async def test_error_is_not_cached(self):
        p1, p2, p3 = _mock_sensex(chain=RuntimeError("boom"))
        with p1, p2, p3:
            with pytest.raises(HTTPException):
                await get_sensex_live()
        assert nifty._sensex_cache == {}


class TestSnapshotEndpoint:
    async def test_snapshot_persists(self, _tmp_snapshots, _tmp_replay):
        from api.reports_api.nifty import NiftySnapshotRequest
        # A snapshot is built from LIVE data, so it may only be stored under
        # today (a past date needs force=true, which archives instead).
        today = nifty._today_str()
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            snap = await create_nifty_snapshot(NiftySnapshotRequest(date=today, expiry="2026-10-13"))
        assert snap["mode"] == "snapshot"
        assert snap["date"] == today
        assert snap["source"] == "upstox-option-chain"
        assert "snapshot_at" in snap and isinstance(snap["timeline"], list)
        on_disk = json.loads((nifty.SNAPSHOT_DIR / f"{today}.json").read_text())
        assert on_disk["max_pain"] == snap["max_pain"]

    async def test_snapshot_refuses_a_past_date_without_force(self, _tmp_snapshots):
        from api.reports_api.nifty import NiftySnapshotRequest
        p1, p2 = _mock_chain(_chain_payload())
        with p1, p2:
            with pytest.raises(HTTPException) as exc:
                await create_nifty_snapshot(
                    NiftySnapshotRequest(date="2026-10-12", expiry="2026-10-13"))
        assert exc.value.status_code == 400
        # The past day's own record is untouched.
        assert not (nifty.SNAPSHOT_DIR / "2026-10-12.json").exists()



def _gex_row(strike, g_ce, oi_ce, g_pe, oi_pe):
    return {"strike": float(strike),
            "ce": {"gamma": g_ce, "oi": oi_ce},
            "pe": {"gamma": g_pe, "oi": oi_pe}}


class TestGammaParsing:
    def test_build_leg_carries_gamma(self):
        leg = build_leg({"ltp": 50.0, "close_price": 60.0, "oi": 1000,
                         "prev_oi": 800, "volume": 500},
                        {"delta": 0.5, "gamma": 0.0042, "vega": 1.0,
                         "theta": -0.5, "iv": 12.0})
        assert leg["gamma"] == 0.0042
        # existing keys unchanged
        assert leg["oi"] == 1000 and leg["oi_change"] == 200
        assert leg["price_change"] == -10.0

    def test_build_leg_missing_greeks_defaults_zero(self):
        assert build_leg({})["gamma"] == 0.0
        assert build_leg({"ltp": 1}, None)["gamma"] == 0.0
        assert build_leg({"ltp": 1}, {})["gamma"] == 0.0
        assert build_leg({"ltp": 1}, {"gamma": None})["gamma"] == 0.0
        assert build_leg({"ltp": 1}, {"gamma": "bad"})["gamma"] == 0.0

    def test_build_leg_existing_keys_preserved(self):
        leg = build_leg({"ltp": 1}, {"gamma": 0.001})
        # Every Upstox field is carried through (order-book/flow included).
        assert {"ltp", "close_price", "oi", "prev_oi", "oi_change", "volume",
                "price_change", "sentiment", "gamma", "delta", "iv",
                "theta", "vega", "rho", "pop", "instrument_key",
                "bid_price", "ask_price", "bid_qty", "ask_qty",
                "buy_qty", "sell_qty", "last_trade_price",
                "last_trade_qty"} <= set(leg)
        assert leg["iv"] is None  # absent greeks.iv stays None, not 0.0
        assert leg["delta"] is None  # absent greeks.delta stays None, not 0.0

    def test_parse_chain_picks_option_greeks(self):
        payload = _chain_payload()
        payload["data"][0]["call_options"]["option_greeks"] = {
            "delta": 0.5, "gamma": 0.001, "vega": 1.0, "theta": -0.5, "iv": 12.0}
        payload["data"][0]["put_options"]["option_greeks"] = {"gamma": 0.002}
        _, _, rows = parse_chain_payload(payload)
        by_strike = {r["strike"]: r for r in rows}
        assert by_strike[22400.0]["ce"]["gamma"] == 0.001
        assert by_strike[22400.0]["pe"]["gamma"] == 0.002
        assert by_strike[22400.0]["ce"]["delta"] == 0.5
        assert by_strike[22400.0]["pe"]["delta"] is None  # put greeks had no delta
        # strikes without greeks default to 0.0
        assert by_strike[22300.0]["ce"]["gamma"] == 0.0
        assert by_strike[22300.0]["pe"]["gamma"] == 0.0


class TestComputeGex:
    def test_formula_hand_computed(self):
        # Upstox OI is in units (shares) → factor = spot/1e7 = 0.002 at 20,000.
        # A: call 0.01*1_000_000*0.002=20.0; put -(0.005*500_000*0.002)=-5.0; net 15.0
        # B: call 0.002*250_000*0.002=1.0; put -(0.02*200_000*0.002)=-8.0; net -7.0
        rows = [_gex_row(19000, 0.01, 1_000_000, 0.005, 500_000),
                _gex_row(20000, 0.002, 250_000, 0.02, 200_000)]
        out = compute_gex(rows, 20000.0)
        by_strike = {s["strike"]: s for s in out["strikes"]}
        assert by_strike[19000.0] == {"strike": 19000.0, "call_gex": 20.0,
                                      "put_gex": -5.0, "net_gex": 15.0}
        assert by_strike[20000.0] == {"strike": 20000.0, "call_gex": 1.0,
                                      "put_gex": -8.0, "net_gex": -7.0}
        assert out["net_total"] == 8.0
        assert out["regime"] == "long"
        assert out["top_positive"][0] == {"strike": 19000.0, "net_gex": 15.0}
        assert out["top_negative"][0] == {"strike": 20000.0, "net_gex": -7.0}

    def test_lot_size_is_not_applied(self):
        # gamma 0.01 × 1,000,000 units × 25,000 / 1e7 = 25.0 (not 1,625.0).
        rows = [_gex_row(25000, 0.01, 1_000_000, 0.0, 0)]
        out = compute_gex(rows, 25000.0)
        assert out["strikes"][0]["call_gex"] == 25.0
        assert out["strikes"][0]["put_gex"] == 0.0
        assert out["strikes"][0]["net_gex"] == 25.0
        # lot_size is still accepted (back-compat) but must not scale the figure.
        out65 = compute_gex(rows, 25000.0, lot_size=65)
        assert out65["strikes"][0]["call_gex"] == 25.0
        assert out65["net_total"] == out["net_total"]

    def test_regime_thresholds(self):
        # factor 0.001 at 10,000: 0.01*100_000*0.001 -> 1.0; 0.0099 -> 0.99
        assert compute_gex([_gex_row(1, 0.01, 100_000, 0, 0)],
                           10000.0)["regime"] == "long"
        assert compute_gex([_gex_row(1, 0.0099, 100_000, 0, 0)],
                           10000.0)["regime"] == "flat"
        assert compute_gex([_gex_row(1, 0, 0, 0.01, 100_000)],
                           10000.0)["regime"] == "short"
        assert compute_gex([_gex_row(1, 0, 0, 0.0099, 100_000)],
                           10000.0)["regime"] == "flat"
        assert compute_gex([], 10000.0)["regime"] == "flat"
        assert compute_gex([], 10000.0)["net_total"] == 0.0

    def test_zero_cross_is_the_sustained_negative_to_positive_cross(self):
        # -4.59 then +4.59 → flip at the second strike (50 pts above spot).
        rows = [_gex_row(22900, 0, 0, 0.02, 100_000),
                _gex_row(23000, 0.02, 100_000, 0, 0)]
        out = compute_gex(rows, 22950.0)
        assert [s["net_gex"] for s in out["strikes"]] == [-4.59, 4.59]
        assert out["zero_cross"] == 23000.0

    def test_zero_cross_ignores_leading_dead_strikes(self):
        # far-OTM zeros must not fake a flip at the first strike
        rows = [_gex_row(22500, 0, 0, 0, 0),
                _gex_row(22700, 0, 0, 0, 0),
                _gex_row(22900, 0, 0, 0.02, 100_000),
                _gex_row(23000, 0.02, 100_000, 0, 0)]
        out = compute_gex(rows, 22950.0)
        assert out["zero_cross"] == 23000.0

    def test_zero_cross_null_when_no_crossing(self):
        pos = [_gex_row(100, 0.01, 100_000, 0, 0),
               _gex_row(200, 0.02, 100_000, 0, 0)]
        assert compute_gex(pos, 10000.0)["zero_cross"] is None
        neg = [_gex_row(100, 0, 0, 0.01, 100_000),
               _gex_row(200, 0, 0, 0.02, 100_000)]
        assert compute_gex(neg, 10000.0)["zero_cross"] is None
        assert compute_gex([], 10000.0)["zero_cross"] is None

    def test_positive_to_negative_cross_is_not_a_flip(self):
        # +4.59 then -4.59 is a put wall, not the gamma flip (old code
        # reported it as one).
        rows = [_gex_row(22900, 0.02, 100_000, 0, 0),
                _gex_row(23000, 0, 0, 0.02, 100_000)]
        out = compute_gex(rows, 22950.0)
        assert out["zero_cross"] is None

    def test_missing_greeks_never_report_flat(self):
        """A usable chain with no gamma must not claim net_total=0 / flat.

        Upstox omits greeks for far-OTM strikes and occasionally for a whole
        chain; a gamma-weighted sum is then identically zero, which used to
        make a perfectly good chain look like "flat / 0".

        The fallback is the OI itself, scaled like the real thing
        (``oi * spot / 1e7``) so the block stays on the Cr axis instead of
        publishing raw unit counts next to Cr figures, and it is flagged
        ``degraded`` because it is a proxy — not a gamma profile.
        """
        rows = [{"strike": 100.0, "ce": {"oi": 10_000_000, "gamma": 0},
                 "pe": {"oi": 4_000_000, "gamma": 0}},
                {"strike": 200.0, "ce": {"oi": 2_000_000, "gamma": 0},
                 "pe": {"oi": 9_000_000, "gamma": 0}}]
        out = compute_gex(rows, 10000.0)
        assert out["degraded"] is True
        # factor = spot / 1e7 = 0.001 -> the proxy is in Cr, not raw OI.
        assert out["strikes"][0]["call_gex"] == pytest.approx(10_000.0)
        assert out["strikes"][0]["put_gex"] == pytest.approx(-4_000.0)
        assert out["net_total"] == pytest.approx(
            (10_000 - 4_000) + (2_000 - 9_000))
        assert out["regime"] == "short"  # 6000 - 7000 = -1000
        # A degraded block has no gamma flip: the crossing would be an OI
        # artefact, so none is reported.
        assert out["zero_cross"] is None

    def test_chain_with_gamma_is_not_degraded(self):
        rows = [_gex_row(100, 0.01, 1_000_000, 0, 0),
                _gex_row(200, 0.03, 1_000_000, 0, 0)]
        out = compute_gex(rows, 10000.0)
        assert out["degraded"] is False

    def test_missing_spot_uses_strike_scale(self):
        """A zero spot must not zero out every gamma term."""
        # spot falls back to the median strike (200 of [100, 200]): each
        # 0.01*10_000_000*200/1e7 = 2.0, so net_total is 4.0 rather than 0.
        rows = [_gex_row(100, 0.01, 10_000_000, 0, 0),
                _gex_row(200, 0.01, 10_000_000, 0, 0)]
        out = compute_gex(rows, 0.0)
        assert out["net_total"] == 4.0
        assert out["regime"] == "long"

    def test_top_two_selection(self):
        rows = [_gex_row(100, 0.01, 1_000_000, 0, 0),   # net +10.0
                _gex_row(200, 0.03, 1_000_000, 0, 0),   # net +30.0
                _gex_row(300, 0, 0, 0.05, 1_000_000),   # net -50.0
                _gex_row(400, 0.02, 1_000_000, 0, 0)]   # net +20.0
        out = compute_gex(rows, 10000.0)
        assert [t["strike"] for t in out["top_positive"]] == [200.0, 400.0]
        assert [t["strike"] for t in out["top_negative"]] == [300.0, 100.0]


class TestGexSpotLevels:
    """Spot-relative support/resistance and the flip sanity band.

    Pins the 2026-10-21 defect: the GEX block called 23,200 "support" (it is
    above a 22,952 spot) and 22,700 "resistance" (it is below spot), because
    the labels came from the global max/min net gamma instead of the side of
    spot each strike sits on.
    """

    SPOT = 22950.0

    def _rows(self):
        # Clean synthetic chain: gamma/OI chosen so each level is unambiguous.
        return [
            _gex_row(22500, 0, 0, 0.002, 1_000_000),   # -4.59 fuel
            _gex_row(22900, 0.0005, 500_000, 0, 0),    # +0.57  positive below
            _gex_row(23000, 0, 0, 0.001, 300_000),     # -0.69  negative above
            _gex_row(23200, 0.001, 1_000_000, 0, 0),   # +2.30 positive above
        ]

    def test_positive_gamma_is_support_below_and_resistance_above(self):
        out = compute_gex(self._rows(), self.SPOT)
        levels = out["levels"]
        assert levels["support"]["strike"] == 22900.0
        assert levels["support"]["side"] == "below"
        assert levels["resistance"]["strike"] == 23200.0
        assert levels["resistance"]["side"] == "above"
        # Negative gamma is fuel, never support/resistance.
        assert levels["fuel_down"]["strike"] == 22500.0
        assert levels["fuel_down"]["side"] == "below"
        assert levels["fuel_up"]["strike"] == 23000.0
        assert levels["fuel_up"]["side"] == "above"

    def test_every_level_sits_on_its_own_side_of_spot(self):
        levels = compute_gex(self._rows(), self.SPOT)["levels"]
        assert levels["support"]["strike"] <= self.SPOT
        assert levels["fuel_down"]["strike"] <= self.SPOT
        assert levels["resistance"]["strike"] >= self.SPOT
        assert levels["fuel_up"]["strike"] >= self.SPOT

    def test_no_positive_gamma_below_spot_means_no_support(self):
        # 2026-10-21 shape: the whole near band below spot is negative gamma.
        rows = [
            _gex_row(22700, 0, 0, 0.0007, 7_642_505),
            _gex_row(22900, 0.0009, 5_281_900, 0.0009, 7_035_535),
            _gex_row(23200, 0.0008, 10_091_705, 0.0008, 2_929_225),
        ]
        levels = compute_gex(rows, self.SPOT)["levels"]
        assert levels["support"] is None
        assert levels["fuel_down"]["strike"] == 22700.0
        assert levels["resistance"]["strike"] == 23200.0

    def test_top_positive_top_negative_stay_global_for_back_compat(self):
        out = compute_gex(self._rows(), self.SPOT)
        assert out["top_positive"][0]["strike"] == 23200.0
        assert out["top_negative"][0]["strike"] == 22500.0

    def test_cr_magnitude_is_units_not_lots(self):
        # 23,000 CE on 2026-10-21: gamma 0.001, OI 13,599,300 units, spot
        # 22,946.85 -> 31.20 Cr/pt. The old lot×65 conversion printed 2,028.
        rows = [_gex_row(23000, 0.001, 13_599_300, 0, 0)]
        out = compute_gex(rows, 22_946.85)
        assert out["strikes"][0]["net_gex"] == pytest.approx(31.21, abs=0.01)
        assert out["strikes"][0]["net_gex"] < 100

    def test_flip_null_when_the_cross_is_a_far_wing_artefact(self):
        # Negative cumulative until 21,500, positive after. The cross is a real
        # neg→pos one but 1,450 pts below a 22,950 spot, so it is not a level.
        rows = [
            _gex_row(20000, 0, 0, 0.002, 1_000_000),   # -45.90
            _gex_row(21500, 0.002, 1_000_000, 0, 0),   # +45.90 -> cross
            _gex_row(23000, 0.001, 1_000_000, 0, 0),   # keeps the book net long
        ]
        out = compute_gex(rows, self.SPOT)
        assert out["net_total"] > 0
        assert out["zero_cross"] is None

    def test_degenerate_wing_is_not_a_level(self):
        """The 2026-10-21 live defect: +0.07 Cr at 21,000 labelled "support".

        All meaningful positive gamma is above spot (23,200 / 23,500); the only
        positive below is a +0.07 wing and the only negative above is a -0.04
        wing. Both are <10% of the 15.15 Cr peak, so both sides report None.
        """
        rows = [
            _gex_row(22500, 0.0003, 101_600, 0, 0),        # +0.07
            _gex_row(23200, 0.001, 6_597_700, 0, 0),       # +15.15
            _gex_row(23500, 0.001, 5_221_600, 0, 0),       # +11.99
            _gex_row(24700, 0, 0, 0.0002, 87_100),         # -0.04
        ]
        out = compute_gex(rows, 22_962.6)
        assert out["levels"]["support"] is None
        assert out["levels"]["fuel_up"] is None
        # The real pin above spot survives.
        assert out["levels"]["resistance"]["strike"] == 23200.0

    def test_far_level_is_dropped_but_near_level_is_kept(self):
        """A strong pin >5% below spot is a wing, not support."""
        base = [
            _gex_row(21000, 0.001, 2_177_400, 0, 0),       # +5.00, 1,963 pts away
            _gex_row(23200, 0.001, 6_597_700, 0, 0),       # +15.15 above
        ]
        assert compute_gex(base, 22_962.6)["levels"]["support"] is None
        # Same chain with a real pin inside the band -> support is reported.
        near = base + [_gex_row(22700, 0.001, 870_960, 0, 0)]  # +2.00, 263 pts away
        support = compute_gex(near, 22_962.6)["levels"]["support"]
        assert support["strike"] == 22700.0
        assert support["side"] == "below"

    def test_regime_follows_the_cumulative_sign_at_spot_not_net_total(self):
        """Spot below the flip must read short even when the book is net long.

        Cumulative: -9.19 at 22,800, -13.78 at 23,000, then +9.18 at 23,400
        (the flip). Spot 22,962.6 sits below the flip -> short gamma. The old
        ``net_total`` rule saw +9.18 and printed "long", contradicting the flip.
        """
        rows = [
            _gex_row(22800, 0, 0, 0.001, 4_000_000),       # -9.19
            _gex_row(23000, 0, 0, 0.001, 2_000_000),       # -4.59
            _gex_row(23400, 0.001, 10_000_000, 0, 0),      # +22.96 -> flip
        ]
        below_flip = compute_gex(rows, 22_962.6)
        assert below_flip["net_total"] > 0
        assert below_flip["zero_cross"] == 23400.0
        assert below_flip["regime"] == "short"

        above_flip = compute_gex(rows, 23_500.0)
        assert above_flip["zero_cross"] == 23400.0
        assert above_flip["regime"] == "long"


def _intraday_candles(n=25, start=22000.0):
    return [
        {"time": f"2026-10-13T09:{15 + i:02d}:00+05:30",
         "open": start + i, "high": start + i + 1, "low": start + i - 1,
         "close": start + i}
        for i in range(n)
    ]


class TestAttachVerdictsEmas:
    async def test_sets_intraday_and_aligned_emas(self, monkeypatch):
        import api.reports_api.nifty_verdicts as nv

        fake = _intraday_candles()
        monkeypatch.setattr(nv, "get_baseline_range", AsyncMock(return_value=None))
        monkeypatch.setattr(nv, "get_vix_block", AsyncMock(return_value=None))
        monkeypatch.setattr(nv, "get_intraday_candles", AsyncMock(return_value=fake))
        monkeypatch.setattr(nifty, "read_tape", lambda date: [])
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")

        report: dict = {"candles": [], "gex": {"regime": "flat"}}
        await nifty._attach_verdicts(report, [], 22024.0, "2026-10-13")

        assert report["intraday"] == fake
        assert [e["period"] for e in report["emas"]] == [9, 20]
        for e in report["emas"]:
            assert len(e["data"]) == len(fake)
        closes = [c["close"] for c in fake]
        assert report["emas"][0]["data"][-1] == pytest.approx(nv.ema(closes, 9))
        assert report["emas"][1]["data"][-1] == pytest.approx(nv.ema(closes, 20))

    async def test_no_intraday_degrades_to_empty(self, monkeypatch):
        import api.reports_api.nifty_verdicts as nv

        monkeypatch.setattr(nv, "get_baseline_range", AsyncMock(return_value=None))
        monkeypatch.setattr(nv, "get_intraday_candles", AsyncMock(return_value=None))
        monkeypatch.setattr(nifty, "read_tape", lambda date: [])
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")

        report: dict = {"candles": [], "gex": {"regime": "flat"}}
        await nifty._attach_verdicts(report, [], 22000.0, "2026-10-13")

        assert report["intraday"] == []
        assert report["emas"] == []

    async def test_control_reads_positioning_flow_as_flow_bias(self, monkeypatch):
        """The control verdict must reuse the raw ``positioning.flow``.

        Calls +599,235 / puts +839,150 units with a -25,074 Cr signed flow:
        added put OI is put BUYING (bearish). The old wiring passed
        ``positioning.initiated`` (class-weighted), which read +99.8% bullish
        on the 2026-11-02 down-move and kept printing "put_writers".
        """
        import api.reports_api.nifty_verdicts as nv

        monkeypatch.setattr(nv, "get_baseline_range", AsyncMock(return_value=None))
        monkeypatch.setattr(nv, "get_vix_block", AsyncMock(return_value=None))
        monkeypatch.setattr(nv, "get_intraday_candles", AsyncMock(return_value=None))
        monkeypatch.setattr(nifty, "read_tape", lambda date: [])
        monkeypatch.setattr(nifty, "_today_str", lambda: "2026-10-13")

        rows = [{
            "strike": 22_600.0,
            "ce": {"oi": 700_000, "prev_oi": 100_765, "iv": 12.0},
            "pe": {"oi": 939_150, "prev_oi": 100_000, "iv": 13.0},
        }]
        report: dict = {
            "candles": [], "gex": {"regime": "flat"},
            "positioning": {
                "verdict": "bearish",
                "initiated": 120_000.0,
                "flow": -25_074.0,
            },
        }
        await nifty._attach_verdicts(report, rows, 22_600.0, "2026-10-13")

        assert report["control"]["ce_doi"] == 599_235
        assert report["control"]["pe_doi"] == 839_150
        assert report["control"]["flow_bias"] == -25_074.0
        assert report["control"]["verdict"] == "put_buyers"


class TestBuildReportGex:
    def test_report_carries_gex_block(self):
        _, spot, rows = parse_chain_payload(_chain_payload())
        rep = build_report("2026-10-13", spot, rows, mode="live")
        assert "gex" in rep
        gex = rep["gex"]
        assert set(gex) == {"strikes", "net_total", "regime",
                            "top_positive", "top_negative", "levels",
                            "zero_cross", "degraded"}
        assert len(gex["strikes"]) == 3
        assert gex["regime"] in ("long", "short", "flat")
        # existing keys untouched
        for key in ("mode", "expiry", "spot", "fetched_at", "pcr_oi",
                    "pcr_vol", "max_pain", "walls", "strikes", "candles"):
            assert key in rep, f"missing {key}"



def _live_snapshot(n=25, spot=22700.0, legs_ts=None):
    """Hand-built nifty_md-style snapshot: legs keyed '<strike>:ce|pe'.

    ``legs_ts`` is the freshness proof the report requires (the epoch of the
    last option-leg tick); without it the snapshot is refused as stale.
    """
    legs = {}
    base = spot - (n // 2) * 50.0
    for i in range(n):
        strike = base + i * 50.0
        # Calls stack above spot, puts below — walls land at the edges.
        legs[f"{strike}:ce"] = {
            "oi": 1000 + i * 500, "iv": 12.0, "ltp": max(5.0, 120.0 - i * 4.0),
            "volume": 200 + i * 10, "delta": 0.45, "gamma": 0.0004}
        legs[f"{strike}:pe"] = {
            "oi": 1000 + (n - 1 - i) * 500, "iv": 13.0,
            "ltp": max(5.0, 20.0 + i * 4.0),
            "volume": 150 + i * 5, "delta": -0.45, "gamma": 0.0004}
    return {"ts": "2026-10-16T10:00:00+05:30", "connected": True,
            "spot": spot, "vix": 13.5, "sensex": 81400.0, "legs": legs,
            "legs_ts": time.time() if legs_ts is None else legs_ts}


class TestBuildReportFromLive:
    def test_full_envelope_from_legs(self):
        from api.reports_api.nifty import build_report_from_live
        snap = _live_snapshot()
        rep = build_report_from_live(snap, "2026-10-29", candles=[])
        assert rep is not None
        for key in ("mode", "expiry", "spot", "fetched_at", "pcr_oi",
                    "pcr_vol", "max_pain", "walls", "gex", "positioning",
                    "strikes", "candles", "market"):
            assert key in rep, f"missing {key}"
        assert rep["mode"] == "live"
        assert rep["expiry"] == "2026-10-29"
        assert rep["spot"] == 22700.0
        strikes = [r["strike"] for r in rep["strikes"]]
        assert strikes == sorted(strikes) and len(strikes) == 25
        ce_oi = sum(r["ce"]["oi"] for r in rep["strikes"])
        pe_oi = sum(r["pe"]["oi"] for r in rep["strikes"])
        assert rep["pcr_oi"] == compute_pcr(pe_oi, ce_oi)
        assert min(strikes) <= rep["max_pain"] <= max(strikes)
        assert len(rep["walls"]["calls"]) == 3
        assert len(rep["walls"]["puts"]) == 3
        # Calls stack upward, puts stack downward.
        assert rep["walls"]["calls"][0]["oi"] >= rep["walls"]["calls"][-1]["oi"]
        assert rep["walls"]["puts"][0]["oi"] >= rep["walls"]["puts"][-1]["oi"]
        assert rep["gex"]["regime"] in ("long", "short", "flat")
        assert len(rep["gex"]["strikes"]) == 25
        assert isinstance(rep["positioning"], dict) and rep["positioning"]
        assert "verdict" in rep["positioning"]

    def test_too_few_strikes_returns_none(self):
        from api.reports_api.nifty import build_report_from_live
        assert build_report_from_live(_live_snapshot(n=5), "2026-10-29") is None
        assert build_report_from_live(_live_snapshot(n=19), "2026-10-29") is None
        assert build_report_from_live(
            _live_snapshot(n=20), "2026-10-29") is not None

    def test_missing_or_bad_legs_returns_none(self):
        from api.reports_api.nifty import build_report_from_live
        assert build_report_from_live({}, "2026-10-29") is None
        assert build_report_from_live({"legs": {}}, "2026-10-29") is None
        assert build_report_from_live({"legs": "nope"}, "2026-10-29") is None
        assert build_report_from_live(None, "2026-10-29") is None


class TestGetLiveReport:
    async def test_falls_back_to_rest_when_not_live(self, monkeypatch):
        from api.reports_api import nifty as n_mod
        monkeypatch.setattr(n_mod, "_nifty_md", lambda: None)
        sentinel = {"mode": "live", "spot": 1.0}
        monkeypatch.setattr(n_mod, "get_cached_live",
                            AsyncMock(return_value=sentinel))
        assert await n_mod.get_live_report("2026-10-29") is sentinel

    async def test_falls_back_when_chain_too_thin(self, monkeypatch):
        """A live but tiny snapshot is not a real chain → REST fallback."""
        import types
        from api.reports_api import nifty as n_mod
        fake = types.SimpleNamespace(
            is_live=lambda: True,
            snapshot=lambda: _live_snapshot(n=5),
        )
        monkeypatch.setattr(n_mod, "_nifty_md", lambda: fake)
        sentinel = {"mode": "live", "spot": 2.0}
        monkeypatch.setattr(n_mod, "get_cached_live",
                            AsyncMock(return_value=sentinel))
        assert await n_mod.get_live_report("2026-10-29") is sentinel

    async def test_live_path_builds_and_caches(self, monkeypatch):
        import types
        from api.reports_api import nifty as n_mod
        calls = {"n": 0}

        def _snap():
            calls["n"] += 1
            return _live_snapshot()

        fake = types.SimpleNamespace(is_live=lambda: True, snapshot=_snap)
        monkeypatch.setattr(n_mod, "_nifty_md", lambda: fake)
        monkeypatch.setattr(n_mod, "_fetch_nifty_candles_cached",
                            lambda *a, **k: [])
        monkeypatch.setattr(n_mod, "_attach_verdicts",
                            AsyncMock(return_value=None))
        first = await n_mod.get_live_report("2026-10-29")
        assert first["spot"] == 22700.0
        assert len(first["strikes"]) == 25
        # WS vix preferred (_attach_verdicts was stubbed, so no REST block).
        assert first["vix"] == 13.5
        second = await n_mod.get_live_report("2026-10-29")
        assert second is first  # ~1s cache: one build shared
        assert calls["n"] == 1



def _daily_payload():
    """Upstox /historical-candle daily shape, newest-first.

    First row is today's (partial) session and must never be used as the
    pivot source; the 2026-10-15 row is the previous completed session.
    """
    candles = [
        ["2026-10-16T00:00:00+05:30", 23000.0, 23100.0, 22900.0, 23050.0, 0, 0],
        ["2026-10-15T00:00:00+05:30", 22700.0, 23056.4, 22637.4, 22997.35, 0, 0],
        ["2026-10-14T00:00:00+05:30", 22600.0, 22750.0, 22500.0, 22640.0, 0, 0],
    ]
    return {"data": {"candles": candles}}


@pytest.fixture()
def _clear_pivots_cache():
    nifty._PIVOTS_CACHE.update(date=None, value=None)
    yield
    nifty._PIVOTS_CACHE.update(date=None, value=None)


class TestComputePivotsFromCandles:
    def test_classic_values_hand_computed(self):
        # H 23056.4, L 22637.4, C 22997.35 → hl = 419.0, pp = 68691.15/3
        out = nifty.compute_pivots_from_candles(
            _daily_payload()["data"]["candles"], "2026-10-16")
        assert out["type"] == "classic"
        assert out["pp"] == 22897.05
        assert out["r1"] == 23156.70   # 2*pp - L
        assert out["r2"] == 23316.05   # pp + hl
        assert out["r3"] == 23575.70   # H + 2*(pp - L)
        assert out["s1"] == 22737.70   # 2*pp - H
        assert out["s2"] == 22478.05   # pp - hl
        assert out["s3"] == 22318.70   # L - 2*(H - pp)
        assert out["prev"] == {"date": "2026-10-15", "high": 23056.4,
                               "low": 22637.4, "close": 22997.35}

    def test_picks_newest_prior_session_regardless_of_order(self):
        rows = _daily_payload()["data"]["candles"]
        # Feed oldest-first: date selection, not row order, must decide.
        out = nifty.compute_pivots_from_candles(list(reversed(rows)),
                                                "2026-10-16")
        assert out["prev"]["date"] == "2026-10-15"
        assert out["pp"] == 22897.05

    def test_today_row_excluded(self):
        rows = [
            ["2026-10-16T00:00:00+05:30", 1.0, 2.0, 0.5, 1.5, 0, 0],
            ["2026-10-15T00:00:00+05:30", 22700.0, 23056.4, 22637.4,
             22997.35, 0, 0],
        ]
        out = nifty.compute_pivots_from_candles(rows, "2026-10-16")
        assert out["prev"] == {"date": "2026-10-15", "high": 23056.4,
                               "low": 22637.4, "close": 22997.35}

    def test_empty_or_no_prior_session_is_none(self):
        rows = [["2026-10-16T00:00:00+05:30", 1, 2, 1, 1.5, 0, 0]]
        assert nifty.compute_pivots_from_candles(rows, "2026-10-16") is None
        assert nifty.compute_pivots_from_candles([], "2026-10-16") is None
        assert nifty.compute_pivots_from_candles(None, "2026-10-16") is None

    def test_never_raises_on_garbage(self):
        assert nifty.compute_pivots_from_candles(["nope"], "2026-10-16") is None
        assert nifty.compute_pivots_from_candles(
            [[None, None, None, None, None]], "2026-10-16") is None
        assert nifty.compute_pivots_from_candles(
            _daily_payload()["data"]["candles"], "not-a-date") is None


class TestGetPivotsBlock:
    async def test_success_returns_block(self, _clear_pivots_cache):
        with patch("api.options.fetch_upstox",
                   AsyncMock(return_value=_daily_payload())):
            out = await nifty.get_pivots_block("2026-10-16")
        assert out is not None
        assert out["pp"] == 22897.05
        assert out["type"] == "classic"

    async def test_fetch_failure_is_none_without_raising(self, _clear_pivots_cache):
        with patch("api.options.fetch_upstox",
                   AsyncMock(side_effect=RuntimeError("boom"))):
            out = await nifty.get_pivots_block("2026-10-16")
        assert out is None

    async def test_cache_one_fetch_per_day(self, _clear_pivots_cache):
        fetch = AsyncMock(return_value=_daily_payload())
        with patch("api.options.fetch_upstox", fetch):
            first = await nifty.get_pivots_block("2026-10-16")
            second = await nifty.get_pivots_block("2026-10-16")
        assert fetch.call_count == 1  # second call served from the day cache
        assert first is second

    async def test_new_day_refetches(self, _clear_pivots_cache):
        fetch = AsyncMock(return_value=_daily_payload())
        with patch("api.options.fetch_upstox", fetch):
            await nifty.get_pivots_block("2026-10-16")
            await nifty.get_pivots_block("2026-10-17")
        assert fetch.call_count == 2

    async def test_live_report_carries_pivots(self, _clear_pivots_cache):
        from api.reports_api import nifty as n_mod

        async def fake_fetch(path, params=None):
            if path.startswith("/historical-candle/"):
                return _daily_payload()
            return _chain_payload()

        # The pivots block is resolved against TODAY, so the test pins "today"
        # to the fixture's session — otherwise it silently starts reading a
        # different previous session as soon as the calendar moves on.
        with patch("api.options.fetch_upstox",
                   AsyncMock(side_effect=fake_fetch)), \
             patch.object(n_mod, "_fetch_nifty_candles_cached",
                          lambda *a, **k: []), \
             patch.object(n_mod, "_today_str", lambda: "2026-10-16"):
            nifty._live_cache.clear()
            rep = await get_nifty_live(expiry="2026-10-13")
        assert rep["pivots"] is not None
        assert rep["pivots"]["pp"] == 22897.05
        assert rep["pivots"]["prev"]["date"] == "2026-10-15"

    async def test_live_report_pivots_none_on_failure(self, _clear_pivots_cache):
        from api.reports_api import nifty as n_mod

        async def fake_fetch(path, params=None):
            if path.startswith("/historical-candle/"):
                raise RuntimeError("boom")
            return _chain_payload()

        with patch("api.options.fetch_upstox",
                   AsyncMock(side_effect=fake_fetch)), \
             patch.object(n_mod, "_fetch_nifty_candles_cached",
                          lambda *a, **k: []):
            nifty._live_cache.clear()
            rep = await get_nifty_live(expiry="2026-10-13")
        assert rep["pivots"] is None  # degrades, never raises


class TestComputeReference:
    """Fixed-strike ATM reference — pins the day's first ATM strike so the
    premium move is visible (the rolling ATM leg reads ~flat by design)."""

    def test_pins_first_atm_strike(self):
        from api.reports_api import nifty as n
        tape = [
            {"t": "2026-10-16T09:15:00+05:30", "atm_strike": 23150.0,
             "atm_ce_ltp": 83.1, "atm_pe_ltp": 108.3},
            {"t": "2026-10-16T09:16:00+05:30", "atm_strike": 23150.0,
             "atm_ce_ltp": 85.0, "atm_pe_ltp": 106.0},
        ]
        rows = [{"strike": 23150.0, "ce": {"ltp": 77.35}, "pe": {"ltp": 134.05}}]
        out = n.compute_reference(tape, rows)
        assert out["strike"] == 23150.0
        assert out["pe_open"] == 108.3
        assert out["pe_ltp"] == 134.05
        assert out["pe_change"] == 25.75   # the put DID rise
        assert out["ce_change"] == -5.75
        assert out["since"] == tape[0]["t"]

    def test_absent_or_mismatched_returns_none(self):
        from api.reports_api import nifty as n
        assert n.compute_reference([], []) is None
        assert n.compute_reference([{"atm_strike": 0}], []) is None
        # strike present in the tape but not in the chain
        assert n.compute_reference(
            [{"atm_strike": 23150.0, "atm_ce_ltp": 1.0, "atm_pe_ltp": 1.0}], []) is None

    def test_never_raises_on_garbage(self):
        from api.reports_api import nifty as n
        assert n.compute_reference(None, None) is None
        assert n.compute_reference([{"atm_strike": "x"}], [{"strike": "y"}]) is None



def _replay_line(t: str) -> dict:
    return {
        "t": t,
        "fetched_at": t,
        "report": {"mode": "live", "spot": 23150.0, "strikes": [],
                   "gex": {"regime": "flat"}, "positioning": {"verdict": "x"},
                   "control": {"verdict": "Calls control"}},
        "sensex": None,
    }


def _seed_replay(date_str: str, times: list[str]) -> None:
    nifty.SNAPSHOT_LOG_DIR.mkdir(parents=True, exist_ok=True)
    with open(nifty.snapshot_log_path(date_str), "a") as f:
        for t in times:
            f.write(json.dumps(_replay_line(t)) + "\n")


class TestReplayEndpoint:
    def test_serves_all_snapshots(self, _tmp_replay):
        times = ["2026-10-13T09:15:00+05:30", "2026-10-13T09:16:00+05:30",
                 "2026-10-13T09:17:00+05:30"]
        _seed_replay("2026-10-13", times)
        out = get_nifty_replay(date="2026-10-13")
        assert out["date"] == "2026-10-13"
        assert out["count"] == 3
        assert out["interval_sec"] == 60
        assert [s["t"] for s in out["snapshots"]] == times
        assert "report" in out["snapshots"][0]
        assert "gex" in out["snapshots"][0]["report"]

    def test_backfills_delta_flip_on_replayed_frames(self, _tmp_replay):
        line = _replay_line("2026-10-13T09:15:00+05:30")
        line["report"] = {
            "mode": "live",
            "spot": 20000.0,
            "strikes": [
                {"strike": 20000,
                 "ce": {"oi": 100, "delta": 0.5, "sentiment": "Neutral"},
                 "pe": {"oi": 300, "delta": 0.5, "sentiment": "Neutral"}},
                {"strike": 20100,
                 "ce": {"oi": 300, "delta": 0.5, "sentiment": "Neutral"},
                 "pe": {"oi": 100, "delta": 0.5, "sentiment": "Neutral"}},
            ],
            "positioning": {"verdict": "balanced", "strikes": []},
        }
        nifty.SNAPSHOT_LOG_DIR.mkdir(parents=True, exist_ok=True)
        with open(nifty.snapshot_log_path("2026-10-13"), "a") as f:
            f.write(json.dumps(line) + "\n")
        out = get_nifty_replay(date="2026-10-13")
        assert out["snapshots"][0]["report"]["positioning"]["delta_flip"] == 20100
        one = get_nifty_replay(
            date="2026-10-13", t="2026-10-13T09:15:00+05:30"
        )
        assert one["snapshot"]["report"]["positioning"]["delta_flip"] == 20100

    def test_skips_corrupt_lines(self, _tmp_replay):
        # Corrupt lines never appear in the served replay.
        _seed_replay("2026-10-13", ["2026-10-13T09:15:00+05:30"])
        path = nifty.snapshot_log_path("2026-10-13")
        path.write_text(path.read_text() + "\n{not json\n\n")
        out = get_nifty_replay(date="2026-10-13")
        assert out["count"] == 1

    # Contract change: absence is not an error. No replay log for a date
    # (incl. a non-trading day) is a 200-empty payload in the variant's
    # success shape, so the EOD loader's meta+full probes never log 404s
    # for the quiet no-replay state (tape #725 precedent).
    def test_no_log_missing_date_is_200_empty(self, _tmp_replay):
        out = get_nifty_replay(date="1999-01-01")
        assert out["date"] == "1999-01-01"
        assert out["count"] == 0
        assert out["snapshots"] == []
        assert out["available"] is False
        assert out["is_trading_day"] is False
        assert out["message"] == "no Nifty snapshots for 1999-01-01"

    def test_no_log_empty_file_is_200_empty(self, _tmp_replay):
        _seed_replay("2026-10-13", [])
        out = get_nifty_replay(date="2026-10-13")
        assert out["count"] == 0
        assert out["snapshots"] == []
        assert out["available"] is False

    def test_no_log_meta_is_200_empty_frames(self, _tmp_replay):
        out = get_nifty_replay(date="1999-01-01", meta=True)
        assert out["count"] == 0
        assert out["frames"] == []
        assert out["available"] is False
        assert out["is_trading_day"] is False

    def test_bad_date_400(self, _tmp_replay):
        with pytest.raises(HTTPException) as exc:
            get_nifty_replay(date="not-a-date")
        assert exc.value.status_code == 400

    def test_t_picks_closest_at_or_before(self, _tmp_replay):
        times = ["2026-10-13T09:15:00+05:30", "2026-10-13T09:16:00+05:30"]
        _seed_replay("2026-10-13", times)
        # mid-minute: the earlier minute is the closest <= t
        out = get_nifty_replay(date="2026-10-13",
                               t="2026-10-13T09:15:30+05:30")
        assert out["snapshot"]["t"] == times[0]
        # exactly on a recorded minute: that minute itself
        out = get_nifty_replay(date="2026-10-13",
                               t="2026-10-13T09:16:00+05:30")
        assert out["snapshot"]["t"] == times[1]
        # before the first recording: null snapshot, not an error
        out = get_nifty_replay(date="2026-10-13",
                               t="2026-10-13T09:14:00+05:30")
        assert out == {"date": "2026-10-13", "snapshot": None}
        # after the last recording: the newest minute
        out = get_nifty_replay(date="2026-10-13",
                               t="2026-10-13T12:00:00+05:30")
        assert out["snapshot"]["t"] == times[1]

    def test_t_no_log_is_200_empty_snapshot_null(self, _tmp_replay):
        out = get_nifty_replay(date="1999-01-01", t="1999-01-01T09:15:00+05:30")
        assert out["date"] == "1999-01-01"
        assert out["snapshot"] is None
        assert out["available"] is False
        assert out["is_trading_day"] is False


def test_top_walls_limits_the_ranking_to_strikes_near_spot():
    """A far mega-wall is book structure, not an intraday level.

    2026-10-22: the heaviest put OI in the chain (22,000, 11.06M) sat 629
    points below a 22,629 spot, so the panel tagged "PW" on a strike the
    market was not going to reach while the actionable support was
    22,500/22,600. The near ranking fixes that; the distance is attached so
    a wall is never shown as a bare strike.
    """
    from api.reports_api.nifty import top_walls, near_walls

    rows = [
        {"strike": 22_000, "pe": {"oi": 11_064_105}, "ce": {"oi": 918_580}},
        {"strike": 22_500, "pe": {"oi": 10_586_745}, "ce": {"oi": 3_059_030}},
        {"strike": 22_600, "pe": {"oi": 11_044_410}, "ce": {"oi": 4_738_760}},
        {"strike": 23_000, "pe": {"oi": 5_123_105}, "ce": {"oi": 17_107_285}},
    ]
    spot = 22_629

    unrestricted = top_walls(rows, "pe", spot=spot)
    assert unrestricted[0]["strike"] == 22_000
    assert unrestricted[0]["distance"] == pytest.approx(22_000 - spot)

    near = near_walls(rows, "pe", spot=spot)
    assert near[0]["strike"] == 22_600  # heaviest put OI within ±300 pts
    assert all(abs(w["strike"] - spot) <= 300 for w in near)

    # a thin book still reports something
    assert near_walls([{"strike": 20_000, "pe": {"oi": 5}, "ce": {"oi": 0}}], "pe", spot=spot)



class TestNotifyTelegram:
    """Tests for the notify_telegram helper."""

    def test_returns_false_for_none_alert(self):
        from api.reports_api.nifty import notify_telegram
        assert notify_telegram(None) is False

    def test_returns_false_for_non_dict_alert(self):
        from api.reports_api.nifty import notify_telegram
        assert notify_telegram("not a dict") is False

    def test_returns_false_for_non_alert_severity(self):
        from api.reports_api.nifty import notify_telegram
        assert notify_telegram({"severity": "watch", "type": "oi_burst", "t": "2026-10-13T09:15:00+05:30"}) is False
        assert notify_telegram({"severity": "info", "type": "oi_burst", "t": "2026-10-13T09:15:00+05:30"}) is False

    def test_returns_false_and_logs_once_when_unconfigured(self, monkeypatch, caplog):
        """When the notifier is unconfigured, notify_telegram returns False
        and logs a warning exactly once per process."""
        import api.reports_api.nifty as n_mod
        import trading.telegram_notifier as tgn

        n_mod._TELEGRAM_WARNED = False
        monkeypatch.setattr(tgn, "_is_available", lambda: False)

        import logging
        caplog.set_level(logging.WARNING, logger="api.reports_api.nifty")

        alert = {"severity": "alert", "type": "oi_burst", "t": "2026-10-13T09:15:00+05:30"}

        # First call - should warn
        result1 = n_mod.notify_telegram(alert)
        assert result1 is False
        assert any("Telegram notifier unavailable" in r.message for r in caplog.records)

        caplog.clear()
        result2 = n_mod.notify_telegram(alert)
        assert result2 is False
        assert not any("Telegram notifier unavailable" in r.message for r in caplog.records)

    def test_returns_false_and_logs_once_when_send_fails(self, monkeypatch, caplog):
        """When send_alert raises, notify_telegram returns False
        and logs a warning exactly once per process."""
        import api.reports_api.nifty as n_mod
        import trading.telegram_notifier as tgn

        n_mod._TELEGRAM_WARNED = False
        monkeypatch.setattr(tgn, "_is_available", lambda: True)

        def raising_send_alert(*args, **kwargs):
            raise RuntimeError("network error")

        monkeypatch.setattr(tgn, "send_alert", raising_send_alert)

        import logging
        caplog.set_level(logging.WARNING, logger="api.reports_api.nifty")

        alert = {"severity": "critical", "type": "squeeze", "t": "2026-10-13T09:15:00+05:30"}

        # First call - should warn
        result1 = n_mod.notify_telegram(alert)
        assert result1 is False
        assert any("Telegram send failed" in r.message for r in caplog.records)

        caplog.clear()
        result2 = n_mod.notify_telegram(alert)
        assert result2 is False
        assert not any("Telegram send failed" in r.message for r in caplog.records)
