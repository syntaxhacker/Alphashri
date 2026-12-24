"""Tests for ``market_data.fetch_ohlc_batch_i1`` + resampler unification.

Covers the I1 (1-minute) bulk OHLC path: live/prev block parsing with
timestamp conversion, ``prev=None`` handling, 500-key chunking, the
shared-limiter counting per chunk, never-raises behaviour, and the
session-anchored ``_resample`` delegation for intraday widths. All SDK
and limiter access is mocked; no network.
"""
import logging
import threading
import time
from types import SimpleNamespace

import pandas as pd
import pytest

import market_data.market_data as md

pytestmark = pytest.mark.unit

_TOKEN = "i1-test-token"  # synthetic, not a real credential


def _ist(text: str) -> pd.Timestamp:
    return pd.Timestamp(text, tz="Asia/Kolkata")


def _epoch_s(ts: pd.Timestamp) -> int:
    return int(ts.timestamp())


def _epoch_ms(ts: pd.Timestamp) -> int:
    return int(ts.timestamp() * 1000)


@pytest.fixture
def sdk(monkeypatch):
    """Fake V3 SDK pieces + fake shared limiter; handler set per test."""
    records = {
        "clients": [],
        "calls": [],
        "limiter_instances": [],
        "limiter_acquires": [],
        "limiter_allow": True,
        # 1-based acquire sequence number to deny (None = deny none);
        # which chunk that lands on is intentionally not assumed.
        "limiter_deny_call": None,
        "limiter_seq": 0,
        "handler": lambda **kwargs: {"data": {}},
        # Concurrency observation for the parallel-fetch tests.
        "delay": 0.0,
        "active": 0,
        "max_active": 0,
        "thread_idents": [],
        "_lock": threading.Lock(),
    }

    class FakeLimiter:
        def __init__(self, consumer=None, **kwargs):
            self.consumer = consumer
            records["limiter_instances"].append(consumer)

        def acquire(self, timeout=None, **kwargs):
            with records["_lock"]:
                records["limiter_seq"] += 1
                seq = records["limiter_seq"]
                records["limiter_acquires"].append(
                    {"consumer": self.consumer, "timeout": timeout}
                )
                return bool(records["limiter_allow"]) and seq != records[
                    "limiter_deny_call"
                ]

    try:
        monkeypatch.setattr(
            "upstox_trader.rate_limiter.UpstoxRateLimiter", FakeLimiter
        )
    except Exception:
        import sys
        import types

        stub = types.ModuleType("upstox_trader.rate_limiter")
        stub.UpstoxRateLimiter = FakeLimiter
        parent = types.ModuleType("upstox_trader")
        parent.rate_limiter = stub
        monkeypatch.setitem(sys.modules, "upstox_trader", parent)
        monkeypatch.setitem(sys.modules, "upstox_trader.rate_limiter", stub)

    class FakeConfiguration:
        pass

    class FakeApiClient:
        def __init__(self, config):
            self.config = config
            records["clients"].append(config)

    class FakeMarketQuoteV3Api:
        def __init__(self, client):
            self.client = client

        def get_market_quote_ohlc(self, interval=None, instrument_key=None, **kwargs):
            with records["_lock"]:
                records["active"] += 1
                records["max_active"] = max(
                    records["max_active"], records["active"]
                )
                records["thread_idents"].append(threading.get_ident())
                records["calls"].append(
                    {
                        "interval": interval,
                        "instrument_key": instrument_key,
                        "token": getattr(
                            self.client.config, "access_token", None
                        ),
                    }
                )
            try:
                if records["delay"]:
                    time.sleep(records["delay"])
                return records["handler"](
                    interval=interval, instrument_key=instrument_key
                )
            finally:
                with records["_lock"]:
                    records["active"] -= 1

    import upstox_client
    import upstox_client.api.market_quote_v3_api as mq_module

    monkeypatch.setattr(upstox_client, "ApiClient", FakeApiClient)
    monkeypatch.setattr(upstox_client, "Configuration", FakeConfiguration)
    monkeypatch.setattr(mq_module, "MarketQuoteV3Api", FakeMarketQuoteV3Api)
    monkeypatch.setattr(md, "get_upstox_token", lambda: _TOKEN)
    return records


def _keys(monkeypatch, key_map):
    monkeypatch.setattr(md, "_ohlc_instrument_keys", lambda syms: dict(key_map))


def test_fetch_ohlc_batch_i1_parses_live_prev_and_last_price(monkeypatch, sdk):
    _keys(monkeypatch, {"RELIANCE": "NSE_EQ|123", "TCS": "NSE_EQ|456"})
    live_ts = _ist("2026-12-15 09:16")
    prev_ts = _ist("2026-12-15 09:15")

    def handler(**kwargs):
        return {
            "data": {
                "NSE_EQ:RELIANCE": {
                    "instrument_token": "NSE_EQ|123",
                    "last_price": 105.5,
                    # live: epoch seconds; prev: epoch milliseconds.
                    "live_ohlc": {
                        "open": 100.0, "high": 110.0, "low": 90.0,
                        "close": 105.0, "volume": 5000.0, "ts": _epoch_s(live_ts),
                    },
                    "prev_ohlc": {
                        "open": 99.0, "high": 102.0, "low": 98.0,
                        "close": 101.0, "volume": 4000.0, "ts": _epoch_ms(prev_ts),
                    },
                },
                # SDK-model shaped quote (attributes, not a dict): ISO ts,
                # prev explicitly null, no volume on the live block.
                "NSE_EQ:TCS": SimpleNamespace(
                    instrument_token="NSE_EQ|456",
                    last_price=205.0,
                    live_ohlc=SimpleNamespace(
                        open=200.0, high=210.0, low=190.0, close=205.0,
                        volume=None, ts="2026-12-15T09:16:00+05:30",
                    ),
                    prev_ohlc=None,
                ),
            }
        }

    sdk["handler"] = handler
    out = md.fetch_ohlc_batch_i1(["RELIANCE", "TCS"])

    assert sdk["calls"][0]["interval"] == "I1"
    assert sdk["calls"][0]["instrument_key"] == "NSE_EQ|123,NSE_EQ|456"
    assert sdk["calls"][0]["token"] == _TOKEN
    # Single chunk runs inline on the calling thread with one client.
    assert len(sdk["clients"]) == 1
    assert sdk["thread_idents"] == [threading.main_thread().ident]

    rel = out["RELIANCE"]
    assert rel["last_price"] == 105.5
    assert rel["live"] == {
        "open": 100.0, "high": 110.0, "low": 90.0, "close": 105.0,
        "volume": 5000.0, "ts": live_ts.tz_convert("UTC"),
    }
    assert rel["prev"] == {
        "open": 99.0, "high": 102.0, "low": 98.0, "close": 101.0,
        "volume": 4000.0, "ts": prev_ts.tz_convert("UTC"),
    }
    for bar in (rel["live"], rel["prev"]):
        assert isinstance(bar["ts"], pd.Timestamp)
        assert str(bar["ts"].tz) == "UTC"

    tcs = out["TCS"]
    assert tcs["prev"] is None
    assert tcs["last_price"] == 205.0
    assert tcs["live"]["volume"] == 0.0
    assert tcs["live"]["ts"] == _ist("2026-12-15 09:16").tz_convert("UTC")


def test_i1_invalid_block_nuls_only_that_side(monkeypatch, sdk):
    """Each side validates independently: an entry emits whenever either
    live or prev is valid (the invalid side is None); only both-invalid
    (or no parseable ts on both) omits the symbol."""
    _keys(
        monkeypatch,
        {
            "BADPREV": "NSE_EQ|1",
            "BADLIVE": "NSE_EQ|2",
            "BADTS": "NSE_EQ|3",
            "OLD": "NSE_EQ|4",
            "BOTHBAD": "NSE_EQ|5",
            "BADLIVETS": "NSE_EQ|6",
        },
    )
    live_ts = _epoch_s(_ist("2026-12-15 09:16"))
    prev_ts = _epoch_s(_ist("2026-12-15 09:15"))

    def block(close, **over):
        base = {
            "open": 100.0, "high": 110.0, "low": 90.0, "close": close,
            "volume": 10.0, "ts": live_ts,
        }
        base.update(over)
        return base

    sdk["handler"] = lambda **kw: {
        "data": {
            # Invalid prev (open == 0) -> prev=None, live kept.
            "NSE_EQ|1": {
                "live_ohlc": block(105.0),
                "prev_ohlc": block(101.0, open=0.0),
            },
            # Invalid live (close == 0) but valid closed prev -> the entry
            # must still emit (live=None) or that closed minute is lost.
            "NSE_EQ|2": {
                "last_price": 99.5,
                "live_ohlc": block(0.0),
                "prev_ohlc": block(101.0, ts=prev_ts),
            },
            # Live with no parseable ts, no prev -> both sides invalid.
            "NSE_EQ|3": {"live_ohlc": block(105.0, ts="not-a-date")},
            # Last year's bar: still returned — staleness is the caller's call.
            "NSE_EQ|4": {
                "live_ohlc": block(
                    105.0, ts=_epoch_s(_ist("2025-01-06 09:16"))
                ),
            },
            # Both blocks invalid OHLC -> omitted entirely.
            "NSE_EQ|5": {
                "live_ohlc": block(0.0),
                "prev_ohlc": block(101.0, open=0.0),
            },
            # Live ts unparseable but prev valid -> emits with live=None.
            "NSE_EQ|6": {
                "live_ohlc": block(105.0, ts="not-a-date"),
                "prev_ohlc": block(101.0, ts=prev_ts),
            },
        }
    }

    out = md.fetch_ohlc_batch_i1(
        ["BADPREV", "BADLIVE", "BADTS", "OLD", "BOTHBAD", "BADLIVETS"]
    )

    assert set(out) == {"BADPREV", "BADLIVE", "BADLIVETS", "OLD"}

    bad_prev = out["BADPREV"]
    assert bad_prev["prev"] is None
    assert bad_prev["live"] is not None and bad_prev["live"]["close"] == 105.0
    assert bad_prev["last_price"] is None

    bad_live = out["BADLIVE"]
    assert bad_live["live"] is None
    assert bad_live["prev"] is not None
    assert bad_live["prev"]["close"] == 101.0
    assert bad_live["prev"]["ts"] == _ist("2026-12-15 09:15").tz_convert("UTC")
    assert bad_live["last_price"] == 99.5

    bad_live_ts = out["BADLIVETS"]
    assert bad_live_ts["live"] is None
    assert bad_live_ts["prev"] is not None
    assert bad_live_ts["prev"]["close"] == 101.0

    assert out["OLD"]["live"]["ts"] == _ist("2025-01-06 09:16").tz_convert("UTC")
    assert out["OLD"]["prev"] is None


def test_i1_duplicate_keys_emit_both_symbols(monkeypatch, sdk):
    _keys(monkeypatch, {"AAA": "NSE_EQ|999", "BBB": "NSE_EQ|999"})
    ts = _epoch_s(_ist("2026-12-15 09:16"))
    sdk["handler"] = lambda **kw: {
        "data": {
            "NSE_EQ|999": {
                "live_ohlc": {
                    "open": 300.0, "high": 310.0, "low": 290.0,
                    "close": 305.0, "volume": 7.0, "ts": ts,
                }
            }
        }
    }

    out = md.fetch_ohlc_batch_i1(["AAA", "BBB"])

    assert set(out) == {"AAA", "BBB"}
    assert out["AAA"]["live"] == out["BBB"]["live"]
    assert sdk["calls"][0]["instrument_key"] == "NSE_EQ|999"


def test_i1_chunks_over_500_and_limiter_called_per_chunk(monkeypatch, sdk):
    key_map = {f"SYM{i}": f"NSE_EQ|{i}" for i in range(600)}
    _keys(monkeypatch, key_map)
    batches = []

    def handler(interval=None, instrument_key=None):
        batches.append(instrument_key.split(","))
        return {"data": {}}

    sdk["handler"] = handler
    assert md.fetch_ohlc_batch_i1(list(key_map)) == {}

    # Chunks now fetch concurrently, so completion order is not assumed.
    assert sorted(len(b) for b in batches) == [100, 500]
    # One module-level limiter instance is reused for every chunk.
    assert sdk["limiter_instances"] == ["api"]
    assert sdk["limiter_acquires"] == [
        {"consumer": "api", "timeout": 2},
        {"consumer": "api", "timeout": 2},
    ]


def test_limiter_refusal_skips_chunks_in_both_batch_paths(monkeypatch, sdk):
    _keys(monkeypatch, {"RELIANCE": "NSE_EQ|123"})
    sdk["limiter_allow"] = False
    seen = []
    sdk["handler"] = lambda **kw: seen.append(kw) or {"data": {}}

    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}
    assert md.fetch_ohlc_batch(["RELIANCE"]) == {}
    assert seen == []
    assert sdk["calls"] == []
    # One acquire attempt per chunk (one chunk each here), one limiter.
    assert sdk["limiter_instances"] == ["api"]
    assert sdk["limiter_acquires"] == [
        {"consumer": "api", "timeout": 2},
        {"consumer": "api", "timeout": 2},
    ]


def test_i1_never_raises_on_sdk_or_token_failure(monkeypatch, sdk):
    _keys(monkeypatch, {"RELIANCE": "NSE_EQ|123"})

    def boom(**kwargs):
        raise RuntimeError("down")

    sdk["handler"] = boom
    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}
    assert md.fetch_ohlc_batch_i1([]) == {}
    assert md.fetch_ohlc_batch_i1(None) == {}

    def bad_token():
        raise RuntimeError("no token")

    monkeypatch.setattr(md, "get_upstox_token", bad_token)
    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}

    monkeypatch.setattr(md, "get_upstox_token", lambda: _TOKEN)

    import upstox_client

    class BoomClient:
        def __init__(self, config):
            raise RuntimeError("sdk down")

    monkeypatch.setattr(upstox_client, "ApiClient", BoomClient)
    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}


def test_parse_ts_utc_variants():
    ist = _ist("2026-12-15 09:15")
    utc = ist.tz_convert("UTC")
    assert md._parse_ts_utc(_epoch_s(ist)) == utc
    assert md._parse_ts_utc(_epoch_ms(ist)) == utc
    assert md._parse_ts_utc(str(_epoch_s(ist))) == utc
    assert md._parse_ts_utc("2026-12-15T09:15:00+05:30") == utc
    # Naive ISO is assumed UTC (Upstox tape convention).
    assert md._parse_ts_utc("2026-12-15 03:45:00") == utc
    assert md._parse_ts_utc(ist.to_pydatetime()) == utc
    assert md._parse_ts_utc(None) is None
    assert md._parse_ts_utc(True) is None
    assert md._parse_ts_utc(0) is None
    assert md._parse_ts_utc("not-a-date") is None


def _session_frame(periods=180):
    idx = pd.date_range("2026-12-15 09:15", periods=periods, freq="1min",
                        tz="Asia/Kolkata")
    base = 100.0 + pd.Series(range(periods), index=idx).astype(float)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.0,
            "low": base - 1.0,
            "close": base + 0.5,
            "volume": 1000.0,
        },
        index=idx,
    )


def test_resample_60m_anchors_to_session_first_bar():
    df = _session_frame()
    out = md._resample(df, 60)

    ist = out.index.tz_convert("Asia/Kolkata")
    labels = [ts.strftime("%H:%M") for ts in ist]
    assert labels == ["09:15", "10:15", "11:15"]  # not the 09:30 UTC grid
    assert str(out.index.tz) == "Asia/Kolkata"
    assert out["open"].iloc[0] == df["open"].iloc[0]
    assert out["close"].iloc[0] == df["close"].iloc[59]
    assert out["volume"].iloc[0] == df["volume"].iloc[:60].sum()


def test_chunk_refusal_logs_warning(monkeypatch, sdk, caplog):
    _keys(monkeypatch, {"RELIANCE": "NSE_EQ|123"})
    sdk["limiter_allow"] = False
    sdk["handler"] = lambda **kw: {"data": {}}

    with caplog.at_level(logging.WARNING, logger=md.logger.name):
        assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}

    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert "bulk OHLC chunk skipped" in message
    assert "consumer=api" in message
    assert _TOKEN not in message


def test_resample_extra_columns_preserved_on_session_bins():
    # Live Upstox frames always carry oi: delegation must still happen
    # (session bins 09:15/10:15/11:15, not the UTC grid's 09:00...) with
    # the extra column attached last-value-per-bin.
    df = _session_frame(180)
    df["oi"] = pd.Series(range(180), index=df.index).astype(float)

    out = md._resample(df, 60)

    assert "oi" in out.columns
    assert list(out.columns) == ["open", "high", "low", "close", "volume", "oi"]
    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "10:15", "11:15"]
    assert out["oi"].tolist() == [59.0, 119.0, 179.0]  # last oi per bin
    assert out["close"].tolist() == [159.5, 219.5, 279.5]


def test_resample_extras_follow_merged_stub_bin():
    # 2h width on a 09:15-15:15 hourly session: the 15:15 stub (<25% of
    # the bin) is merged into the 13:15 bin by the session binner, and
    # the extra column's last value must come from that stub bar.
    idx = pd.date_range("2026-12-15 09:15", periods=7, freq="h",
                        tz="Asia/Kolkata")
    base = 100.0 + pd.Series(range(7), index=idx).astype(float)
    df = pd.DataFrame(
        {
            "open": base, "high": base + 1.0, "low": base - 1.0,
            "close": base + 0.5, "volume": 1000.0,
            "oi": 1000.0 + 10.0 * pd.Series(range(7), index=idx).astype(float),
        },
        index=idx,
    )

    out = md._resample(df, 120)

    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "11:15", "13:15"]
    assert out["oi"].tolist() == [1010.0, 1030.0, 1060.0]
    assert out["close"].iloc[-1] == df["close"].iloc[-1]  # merged stub close


def test_resample_missing_close_raises_like_old_path():
    # No silent wrong-width result: without close the old grid body
    # raises KeyError (agg/dropna reference the missing column).
    df = _session_frame(60).drop(columns=["close"])
    with pytest.raises(KeyError):
        md._resample(df, 5)


def test_resample_delegation_failure_warns_and_falls_back(monkeypatch, caplog):
    def boom(*args, **kwargs):
        raise RuntimeError("candles down")

    monkeypatch.setattr("chart_patterns.candles._resample", boom)
    df = _session_frame(120)

    with caplog.at_level(logging.WARNING, logger=md.logger.name):
        out = md._resample(df, 60)

    warnings = [r.getMessage() for r in caplog.records
                if r.levelno == logging.WARNING]
    # The delegation failure itself is warned (with its type) before
    # the local fallback runs.
    assert any("RuntimeError" in m for m in warnings)

    # Fallback is the local session binner: session-anchored bins, not
    # the old pandas UTC grid.
    pd.testing.assert_frame_equal(out, md._resample_session_binned(df, 60))
    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "10:15"]


def test_resample_import_failure_uses_local_binner_with_extras(
    monkeypatch, caplog
):
    # Simulate the candles import itself failing: the local binner
    # still produces session bins and preserves extra columns (it
    # aggregates every column, extras last-value).
    import sys

    monkeypatch.setitem(sys.modules, "chart_patterns.candles", None)
    df = _session_frame(120)
    df["oi"] = pd.Series(range(120), index=df.index).astype(float)

    with caplog.at_level(logging.WARNING, logger=md.logger.name):
        out = md._resample(df, 60)

    messages = [r.getMessage() for r in caplog.records
                if r.levelno == logging.WARNING]
    assert any("delegation failed" in m for m in messages)
    assert any(
        "ImportError" in m or "ModuleNotFoundError" in m for m in messages
    )
    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "10:15"]
    assert out["oi"].tolist() == [59.0, 119.0]


def test_resample_garbage_width_raises_like_old_path():
    # Non-numeric width falls through to the grid, whose _resample_rule
    # int() conversion raises — the pre-unification loud failure.
    with pytest.raises((ValueError, TypeError)):
        md._resample(_session_frame(60), "garbage")


def test_resample_daily_keeps_calendar_behaviour():
    idx = pd.date_range("2026-12-07", periods=5, freq="D", tz="UTC")
    df = _session_frame(5).set_index(idx)
    out = md._resample(df, 1440)
    assert list(out.index) == list(idx)
    assert out["close"].tolist() == df["close"].tolist()


def _multi_chunk_handler(boom_first_chunk=False):
    live_ts = _epoch_s(_ist("2026-12-15 09:16"))
    prev_ts = _epoch_s(_ist("2026-12-15 09:15"))

    def handler(interval=None, instrument_key=None):
        keys = instrument_key.split(",") if instrument_key else []
        if boom_first_chunk and "NSE_EQ|0" in keys:
            raise RuntimeError("chunk down")
        data = {}
        for key in keys:
            i = int(key.split("|")[1])
            data[key] = {
                "last_price": i + 100.5,
                "live_ohlc": {
                    "open": 100.0 + i, "high": 101.0 + i, "low": 99.0 + i,
                    "close": 100.0 + i, "volume": 10.0, "ts": live_ts,
                },
                "prev_ohlc": {
                    "open": 99.0 + i, "high": 100.0 + i, "low": 98.0 + i,
                    "close": 99.0 + i, "volume": 9.0, "ts": prev_ts,
                },
            }
        return {"data": data}

    return handler


def _expected_multi_chunk(n, skip=()):
    live_ts = _ist("2026-12-15 09:16").tz_convert("UTC")
    prev_ts = _ist("2026-12-15 09:15").tz_convert("UTC")
    skip = set(skip)
    return {
        f"SYM{i}": {
            "live": {
                "open": 100.0 + i, "high": 101.0 + i, "low": 99.0 + i,
                "close": 100.0 + i, "volume": 10.0, "ts": live_ts,
            },
            "prev": {
                "open": 99.0 + i, "high": 100.0 + i, "low": 98.0 + i,
                "close": 99.0 + i, "volume": 9.0, "ts": prev_ts,
            },
            "last_price": i + 100.5,
        }
        for i in range(n)
        if f"SYM{i}" not in skip
    }


def _multi_chunk_keys(monkeypatch, n=1200):
    key_map = {f"SYM{i}": f"NSE_EQ|{i}" for i in range(n)}
    _keys(monkeypatch, key_map)
    return key_map


def test_i1_multi_chunk_fetches_concurrently(monkeypatch, sdk):
    key_map = _multi_chunk_keys(monkeypatch)
    sdk["delay"] = 0.05
    sdk["handler"] = _multi_chunk_handler()

    out = md.fetch_ohlc_batch_i1(list(key_map))

    assert out == _expected_multi_chunk(1200)
    # Concurrency observed via the fake (not wall-clock timing): with a
    # 50ms artificial delay per chunk the workers must overlap.
    assert sdk["max_active"] >= 2
    assert len(set(sdk["thread_idents"])) >= 2
    # Per-worker client construction inside the workers (3 chunks here).
    assert len(sdk["clients"]) == 3
    assert sdk["limiter_instances"] == ["api"]
    assert all(c["interval"] == "I1" for c in sdk["calls"])
    assert sorted(
        len(c["instrument_key"].split(",")) for c in sdk["calls"]
    ) == [200, 500, 500]


def test_ohlc_chunks_reuse_sdk_client_and_limiter_across_calls(monkeypatch, sdk):
    """Inline (single-chunk) calls reuse the thread-local SDK client/limiter."""
    _keys(monkeypatch, {"RELIANCE": "NSE_EQ|123"})
    sdk["handler"] = lambda **kwargs: {"data": {}}

    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}
    assert md.fetch_ohlc_batch_i1(["RELIANCE"]) == {}
    assert md.fetch_ohlc_batch(["RELIANCE"], interval="1d") == {}
    assert md.fetch_ohlc_batch(["RELIANCE"], interval="1d") == {}

    assert len(sdk["clients"]) == 1
    assert sdk["limiter_instances"] == ["api"]
    assert len(sdk["limiter_acquires"]) == 4


def test_ohlc_batch_1d_chunks_fetch_concurrently(monkeypatch, sdk):
    key_map = _multi_chunk_keys(monkeypatch)
    monkeypatch.setattr(md, "_quote_is_fresh", lambda quote: True)
    sdk["delay"] = 0.05
    sdk["handler"] = _multi_chunk_handler()

    out = md.fetch_ohlc_batch(list(key_map), interval="1d")

    assert set(out) == set(key_map)
    assert sdk["max_active"] >= 2
    assert len(set(sdk["thread_idents"])) >= 2
    assert all(c["interval"] == "1d" for c in sdk["calls"])
    assert sorted(
        len(c["instrument_key"].split(",")) for c in sdk["calls"]
    ) == [200, 500, 500]
    assert sdk["limiter_instances"] == ["api"]
    assert len(sdk["limiter_acquires"]) == 3


def test_i1_one_chunk_failure_keeps_other_chunks(monkeypatch, sdk):
    key_map = _multi_chunk_keys(monkeypatch)
    sdk["handler"] = _multi_chunk_handler(boom_first_chunk=True)

    out = md.fetch_ohlc_batch_i1(list(key_map))

    assert out == _expected_multi_chunk(1200, skip=[f"SYM{i}" for i in range(500)])
    assert "SYM0" not in out and "SYM1199" in out


def test_i1_limiter_refusal_skips_only_refused_chunk(monkeypatch, sdk):
    key_map = _multi_chunk_keys(monkeypatch)
    sdk["handler"] = _multi_chunk_handler()
    sdk["limiter_deny_call"] = 2  # deny exactly one of the three acquires

    out = md.fetch_ohlc_batch_i1(list(key_map))

    assert len(sdk["limiter_acquires"]) == 3
    assert len(sdk["calls"]) == 2  # refused chunk never hit the wire
    missing = set(key_map) - set(out)
    chunk_sets = [
        {f"SYM{i}" for i in range(0, 500)},
        {f"SYM{i}" for i in range(500, 1000)},
        {f"SYM{i}" for i in range(1000, 1200)},
    ]
    # Which chunk the denied acquire belonged to is thread-order
    # dependent; the missing set must be exactly one whole chunk.
    assert missing in chunk_sets
    assert out == _expected_multi_chunk(1200, skip=missing)
