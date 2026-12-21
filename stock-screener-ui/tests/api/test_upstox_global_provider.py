"""Unit tests for the Upstox global provider (HTTP fully mocked, no network)."""

from __future__ import annotations

import inspect
from datetime import datetime, timezone
from unittest.mock import MagicMock

import httpx
import pandas as pd
import pytest

import market_data.providers.upstox_global as mod
from market_data.providers.upstox_global import (
    BASE_URL,
    DEFAULT_LATENCY_SECONDS,
    UpstoxGlobalAuthError,
    UpstoxGlobalError,
    UpstoxGlobalNoDataError,
    UpstoxGlobalProvider,
    UpstoxGlobalRateLimitError,
    UpstoxGlobalTransportError,
    fetch_global_history,
    fetch_global_intraday,
    fetch_global_ltp,
    fetch_global_quotes,
)

pytestmark = pytest.mark.unit

TOKEN = "secret-token"
CLOCK = lambda: datetime(2026, 12, 20, 9, 15, tzinfo=timezone.utc)  # noqa: E731

KEYS = {
    "DOW JONES": "NSE_INDEX|Dow Jones",
    "USD INR": "NSE_FO|USDINR",
    "GIFT NIFTY": "GLOBAL_INDEX|SGX NIFTY",
}
RECORDS = {
    "DOW JONES": {"instrument_key": "NSE_INDEX|Dow Jones", "latency": "20 Seconds"},
    "USD INR": {"instrument_key": "NSE_FO|USDINR", "latency": "120 Seconds"},
    "GIFT NIFTY": {"instrument_key": "GLOBAL_INDEX|SGX NIFTY", "latency": "900 Seconds"},
}


def resolver(name: str) -> str:
    return KEYS[name]


def record_resolver(name: str):
    text = str(name)
    if "|" in text:
        return next(
            (record for record in RECORDS.values() if record["instrument_key"] == text),
            None,
        )
    return RECORDS.get(text)


@pytest.fixture
def client() -> MagicMock:
    return MagicMock()


@pytest.fixture
def provider(client: MagicMock) -> UpstoxGlobalProvider:
    return UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
        clock=CLOCK,
    )


def response(payload, status: int = 200, headers: dict | None = None) -> MagicMock:
    result = MagicMock()
    result.status_code = status
    result.json.return_value = payload
    result.headers = headers or {}
    return result


def success(data) -> dict:
    return {"status": "success", "data": data}


def ltp_payload() -> dict:
    return success(
        {
            "NSE_INDEX:DOW JONES": {
                "last_price": 42123.5,
                "instrument_token": "NSE_INDEX|Dow Jones",
                "symbol": "DJI",
                "ohlc": {"open": 42000.0, "high": 42200.0, "low": 41900.0, "close": 42123.5},
                "volume": 1200,
                "net_change": 123.5,
                "timestamp": "2026-12-20T09:14:00+00:00",
            }
        }
    )


def candle_payload() -> dict:
    return success(
        {
            "candles": [
                ["2026-04-09T09:15:00+05:30", 100, 102, 99, 101, 10, 0],
                ["2026-04-09T09:14:00+05:30", 99, 101, 98, 100, 5, 0],
                ["2026-04-09T09:15:00+05:30", 100, 103, 99, 101.5, 12, 0],
            ]
        }
    )


def history_payload() -> dict:
    return success(
        {"candles": [["2026-12-19T18:30:00+05:30", 100, 102, 99, 101, 10, 0]]}
    )


def intraday_payload() -> dict:
    return success(
        {"candles": [["2026-12-20T09:14:00+05:30", 101, 103, 100, 102, 5, 0]]}
    )


# ---------------------------------------------------------------------------
# Quotes
# ---------------------------------------------------------------------------


def test_ltp_success_returns_per_key_envelope(provider, client) -> None:
    client.get.return_value = response(ltp_payload())

    result = provider.fetch_global_ltp(["DOW JONES"])

    envelope = result["NSE_INDEX|Dow Jones"]
    assert envelope["source"] == "upstox"
    # The advertised 20 s feed delay, not the HTTP round-trip.
    assert envelope["latency_seconds"] == 20.0
    assert isinstance(envelope["request_ms"], float)
    assert envelope["request_ms"] >= 0
    assert envelope["request_ms"] < 20_000
    assert envelope["as_of"] == "2026-12-20T09:14:00Z"
    quote = envelope["quote"]
    assert quote["last_price"] == 42123.5
    assert quote["instrument_key"] == "NSE_INDEX|Dow Jones"
    assert quote["symbol"] == "DJI"
    assert quote["ohlc"] == {
        "open": 42000.0,
        "high": 42200.0,
        "low": 41900.0,
        "close": 42123.5,
    }
    assert quote["volume"] == 1200.0
    assert quote["net_change"] == 123.5
    assert quote["timestamp"] == "2026-12-20T09:14:00Z"

    args, kwargs = client.get.call_args
    assert args == (f"{BASE_URL}/market-quote/ltp",)
    assert kwargs["params"] == {"instrument_key": "NSE_INDEX|Dow Jones"}
    assert kwargs["headers"]["Authorization"] == f"Bearer {TOKEN}"
    assert kwargs["headers"]["Accept"] == "application/json"
    assert kwargs["timeout"] == mod.DEFAULT_TIMEOUT


def test_quote_as_of_falls_back_to_clock(provider, client) -> None:
    client.get.return_value = response(success({"NSE_INDEX:X": {"last_price": 1.0}}))

    envelope = provider.fetch_global_ltp(["DOW JONES"])["NSE_INDEX|Dow Jones"]

    assert envelope["as_of"] == "2026-12-20T09:15:00Z"


def test_quotes_success_uses_quotes_endpoint(provider, client) -> None:
    client.get.return_value = response(ltp_payload())

    result = provider.fetch_global_quotes("DOW JONES")

    assert "NSE_INDEX|Dow Jones" in result
    assert client.get.call_args[0][0] == f"{BASE_URL}/market-quote/quotes"


def test_ltp_accepts_multiple_keys_and_joins_them(provider, client) -> None:
    client.get.return_value = response(
        success(
            {
                "NSE_INDEX:DOW JONES": {
                    "last_price": 1.0,
                    "instrument_token": "NSE_INDEX|Dow Jones",
                },
                "NSE_FO:USDINR": {
                    "last_price": 2.0,
                    "instrument_token": "NSE_FO|USDINR",
                },
            }
        )
    )

    result = provider.fetch_global_ltp(["DOW JONES", "USD INR"])

    assert client.get.call_args.kwargs["params"] == {
        "instrument_key": "NSE_INDEX|Dow Jones,NSE_FO|USDINR"
    }
    assert result["NSE_INDEX|Dow Jones"]["latency_seconds"] == 20.0
    assert result["NSE_FO|USDINR"]["latency_seconds"] == 120.0


def test_vendor_keys_are_remapped_to_requested_keys(provider, client) -> None:
    """A payload keyed by vendor spelling still lands under the requested key."""
    client.get.return_value = response(
        success({"GLOBAL:FOO": {"last_price": 7.0}})
    )

    result = provider.fetch_global_ltp(["DOW JONES"])

    assert list(result) == ["NSE_INDEX|Dow Jones"]
    assert result["NSE_INDEX|Dow Jones"]["quote"]["last_price"] == 7.0


def test_pre_resolved_instrument_key_skips_resolver(client) -> None:
    def boom(name: str) -> str:  # pragma: no cover - must not run
        raise AssertionError("resolver should not be called")

    provider = UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=boom,
        record_resolver=record_resolver,
    )
    client.get.return_value = response(ltp_payload())

    result = provider.fetch_global_ltp(["NSE_INDEX|Dow Jones"])

    assert "NSE_INDEX|Dow Jones" in result


def test_unknown_instrument_is_typed_error(provider, client) -> None:
    with pytest.raises(UpstoxGlobalError, match="unknown global instrument"):
        provider.fetch_global_ltp(["NIFTY 500"])
    client.get.assert_not_called()


def test_empty_key_list_is_typed_error(provider, client) -> None:
    with pytest.raises(UpstoxGlobalError, match="at least one instrument key"):
        provider.fetch_global_ltp([])
    client.get.assert_not_called()


def test_quote_entry_without_price_is_no_data(provider, client) -> None:
    client.get.return_value = response(success({"NSE_INDEX:X": {"symbol": "X"}}))
    with pytest.raises(UpstoxGlobalNoDataError):
        provider.fetch_global_ltp(["DOW JONES"])


# ---------------------------------------------------------------------------
# Latency: the vendor's advertised delay, never our round-trip
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("20 Seconds", 20.0),
        ("120 Seconds", 120.0),
        ("900 Seconds", 900.0),
        ("1 Minute", 60.0),
        ("2 Hours", 7200.0),
        ("500 Milliseconds", 0.5),
        (30, 30.0),
        (None, None),
        ("", None),
        ("n/a", None),
        (-5, None),
    ],
)
def test_parse_latency_seconds(raw, expected) -> None:
    assert mod.parse_latency_seconds(raw) == expected


@pytest.mark.parametrize(
    ("advertised", "expected"),
    [("20 Seconds", 20.0), ("120 Seconds", 120.0), ("900 Seconds", 900.0)],
)
def test_latency_comes_from_the_instrument_record(advertised, expected) -> None:
    provider = UpstoxGlobalProvider(
        client=MagicMock(),
        token=TOKEN,
        record_resolver=lambda name: {"latency": advertised},
    )
    assert provider._latency_seconds("ANY") == expected


def test_delayed_record_never_reports_live_latency(client) -> None:
    slow = {"instrument_key": "NSE_INDEX|Dow Jones", "latency": "900 Seconds"}
    provider = UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=lambda name: slow,
        clock=CLOCK,
    )
    client.get.return_value = response(ltp_payload())

    envelope = provider.fetch_global_ltp(["DOW JONES"])["NSE_INDEX|Dow Jones"]

    assert envelope["latency_seconds"] == 900.0
    # The round-trip is tiny and lives in its own field; it must never be
    # mistaken for the 15-minute feed delay.
    assert envelope["request_ms"] < 900_000
    assert envelope["latency_seconds"] != envelope["request_ms"] / 1000


def test_unknown_latency_is_conservative_not_live(client) -> None:
    provider = UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=lambda name: None,
        clock=CLOCK,
    )
    client.get.return_value = response(ltp_payload())

    envelope = provider.fetch_global_ltp(["DOW JONES"])["NSE_INDEX|Dow Jones"]

    assert envelope["latency_seconds"] == DEFAULT_LATENCY_SECONDS
    assert envelope["latency_seconds"] >= 120


# ---------------------------------------------------------------------------
# Aliases: app symbol -> the instruments file's trading symbol
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("app_symbol", "canonical"),
    [
        ("S&P 500", "S&P"),
        ("s&p 500", "S&P"),
        ("DJI", "DOW JONES"),
        ("dji", "DOW JONES"),
        ("NDX", "NDX"),
        ("ndx", "ndx"),
        ("US30", "US 30"),
        ("us30", "US 30"),
        ("GIFT NIFTY", "GIFT NIFTY"),
        ("  Dow   Jones ", "Dow Jones"),
    ],
)
def test_canonical_global_symbol(app_symbol: str, canonical: str) -> None:
    assert mod.canonical_global_symbol(app_symbol) == canonical


def test_ndx_does_not_resolve_to_ixix(client) -> None:
    """US Tech 100 (IXIX) is the Nasdaq Composite; NDX must stay on Yahoo."""
    seen: list[str] = []

    def key_resolver(name: str):
        seen.append(name)
        # Mirrors global_instruments: the vendor label still maps to IXIX,
        # but NDX/NASDAQ 100 are not aliases for it.
        if name in ("US Tech 100", "NASDAQ COMPOSITE"):
            return "GLOBAL_INDEX|IXIX"
        return None

    provider = UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=key_resolver,
        record_resolver=lambda name: None,
    )

    assert mod.canonical_global_symbol("NDX") == "NDX"
    assert mod.canonical_global_symbol("ndx") == "ndx"
    with pytest.raises(UpstoxGlobalError, match="unknown global instrument"):
        provider.fetch_global_ltp(["NDX"])
    assert seen == ["NDX"]
    assert "US Tech 100" not in seen
    client.get.assert_not_called()


@pytest.mark.parametrize(
    ("app_symbol", "canonical"),
    [("DJI", "DOW JONES"), ("S&P 500", "S&P"), ("US30", "US 30")],
)
def test_alias_is_applied_before_key_resolution(
    client, app_symbol: str, canonical: str
) -> None:
    seen: list[str] = []

    def key_resolver(name: str) -> str:
        seen.append(name)
        return f"GLOBAL|{name}"

    provider = UpstoxGlobalProvider(
        client=client,
        token=TOKEN,
        key_resolver=key_resolver,
        record_resolver=lambda name: {"latency": "20 Seconds"},
        clock=CLOCK,
    )
    client.get.return_value = response(
        success({f"GLOBAL|{canonical}": {"last_price": 1.0}})
    )

    provider.fetch_global_ltp([app_symbol])

    assert seen == [canonical]


# ---------------------------------------------------------------------------
# Candles
# ---------------------------------------------------------------------------


def test_intraday_success_normalizes_and_sorts_candles(provider, client) -> None:
    client.get.return_value = response(candle_payload())

    result = provider.fetch_global_intraday("DOW JONES", "5m")

    assert result["source"] == "upstox"
    assert result["latency_seconds"] == 20.0
    assert result["request_ms"] >= 0
    assert result["as_of"] == "2026-04-09T03:45:00Z"  # last (latest) candle
    candles = result["candles"]
    assert [row["timestamp"] for row in candles] == [
        "2026-04-09T03:44:00Z",
        "2026-04-09T03:45:00Z",
    ]
    assert candles[-1]["close"] == 101.5  # duplicate timestamp keeps the last row
    assert candles[-1]["open"] == 100.0
    assert candles[-1]["high"] == 103.0
    assert candles[-1]["low"] == 99.0
    assert candles[-1]["volume"] == 12.0
    assert candles[-1]["oi"] == 0.0

    path = client.get.call_args[0][0]
    assert path == (
        f"{BASE_URL}/historical-candle/intraday/"
        "NSE_INDEX%7CDow%20Jones/minutes/5"
    )


def test_intraday_accepts_preformed_interval(provider, client) -> None:
    client.get.return_value = response(candle_payload())

    provider.fetch_global_intraday("DOW JONES", "minutes/30")

    assert client.get.call_args[0][0].endswith("/minutes/30")


def test_history_orders_to_before_from(provider, client) -> None:
    client.get.return_value = response(candle_payload())

    result = provider.fetch_global_history(
        "DOW JONES", "1d", "2026-01-01", "2026-02-01"
    )

    assert result["candles"]
    assert client.get.call_args[0][0] == (
        f"{BASE_URL}/historical-candle/"
        "NSE_INDEX%7CDow%20Jones/days/1/2026-02-01/2026-01-01"
    )


def test_history_accepts_from_date_aliases(provider, client) -> None:
    client.get.return_value = response(candle_payload())

    provider.fetch_global_history(
        "DOW JONES",
        "30m",
        from_date=datetime(2026, 1, 1, 12, 30),
        to_date="2026-01-05T18:00:00Z",
    )

    assert client.get.call_args[0][0].endswith(
        "/minutes/30/2026-01-05/2026-01-01"
    )


def test_history_requires_both_dates(provider, client) -> None:
    with pytest.raises(UpstoxGlobalError, match="a date is required"):
        provider.fetch_global_history("DOW JONES", "1d", "2026-01-01")
    client.get.assert_not_called()


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        ("1m", "minutes/1"),
        ("1M", "months/1"),
        ("30", "minutes/30"),
        ("1h", "hours/1"),
        ("day", "days/1"),
        ("week", "weeks/1"),
        ("months/1", "months/1"),
    ],
)
def test_interval_mapping(interval: str, expected: str) -> None:
    assert mod._interval_path(interval) == expected


def test_unsupported_interval_is_typed_error(provider, client) -> None:
    with pytest.raises(UpstoxGlobalError, match="unsupported interval"):
        provider.fetch_global_intraday("DOW JONES", "fortnight")
    client.get.assert_not_called()


@pytest.mark.parametrize(
    "payload",
    [
        success({"candles": []}),
        success({"candles": [["not-a-time", 1, 2, 0.5, 1.5, 1, 0]]}),
        success({"candles": [["2026-04-09T09:15:00+05:30", None, 2, 1, 1, 1, 0]]}),
        success({}),
    ],
)
def test_empty_or_invalid_candles_raise_no_data(provider, client, payload) -> None:
    client.get.return_value = response(payload)
    with pytest.raises(UpstoxGlobalNoDataError):
        provider.fetch_global_intraday("DOW JONES", "5m")


# ---------------------------------------------------------------------------
# candles(): the US chart chain contract
# ---------------------------------------------------------------------------


def test_candles_first_parameter_is_key() -> None:
    """The chart chain passes the instrument key only when the first arg is 'key'."""
    provider = UpstoxGlobalProvider(client=MagicMock())
    first = next(iter(inspect.signature(provider.candles).parameters))
    assert first == "key"


def test_candles_matches_chart_chain_contract(provider, client) -> None:
    client.get.side_effect = [response(history_payload()), response(intraday_payload())]

    frame = provider.candles("DOW JONES", "1D")

    assert isinstance(frame, pd.DataFrame)
    assert not frame.empty
    assert list(frame.columns) == ["open", "high", "low", "close", "volume", "oi"]
    assert str(frame.index.tz) == "UTC"
    assert frame.index.is_monotonic_increasing
    assert frame.iloc[-1]["close"] == 102.0
    assert frame.attrs["source"] == "upstox"
    assert frame.attrs["latency_seconds"] == 20.0
    assert frame.attrs["request_ms"] >= 0
    assert frame.attrs["as_of"] == "2026-12-20T03:44:00Z"

    first, second = client.get.call_args_list
    # 300 daily bars -> ceil(300*7/5)+5 = 425 calendar days back from today.
    assert first[0][0] == (
        f"{BASE_URL}/historical-candle/"
        "NSE_INDEX%7CDow%20Jones/days/1/2026-12-20/2025-10-21"
    )
    assert second[0][0] == (
        f"{BASE_URL}/historical-candle/intraday/"
        "NSE_INDEX%7CDow%20Jones/days/1"
    )


def test_candles_intraday_window_mapping(provider, client) -> None:
    client.get.side_effect = [response(history_payload()), response(intraday_payload())]

    provider.candles("DOW JONES", "5m")

    # 300 five-minute bars -> ceil(1500/1440)+2 = 4 calendar days.
    assert client.get.call_args_list[0][0][0] == (
        f"{BASE_URL}/historical-candle/"
        "NSE_INDEX%7CDow%20Jones/minutes/5/2026-12-20/2026-12-16"
    )
    assert client.get.call_args_list[1][0][0].endswith("/minutes/5")


def test_candles_intraday_window_is_capped(provider, client) -> None:
    client.get.side_effect = [response(history_payload()), response(intraday_payload())]

    provider.candles("DOW JONES", "1m", lookback=100_000)

    assert client.get.call_args_list[0][0][0].endswith(
        "/minutes/1/2026-12-20/2026-11-20"
    )


def test_candles_falls_back_to_intraday_when_history_is_empty(provider, client) -> None:
    client.get.side_effect = [
        response(success({"candles": []})),
        response(intraday_payload()),
    ]

    frame = provider.candles("DOW JONES", "5m")

    assert not frame.empty
    assert frame.iloc[-1]["close"] == 102.0
    assert client.get.call_count == 2


def test_candles_raises_when_both_legs_are_empty(provider, client) -> None:
    client.get.side_effect = [
        response(success({"candles": []})),
        response(success({"candles": []})),
    ]

    with pytest.raises(UpstoxGlobalNoDataError):
        provider.candles("DOW JONES", "5m")


def test_candles_keeps_history_when_the_live_leg_fails(provider, client) -> None:
    client.get.side_effect = [
        response(history_payload()),
        response({"message": "boom"}, status=500),
    ]

    frame = provider.candles("DOW JONES", "1D")

    assert not frame.empty
    assert frame.iloc[-1]["close"] == 101.0


def test_candles_invalid_interval_raises(provider, client) -> None:
    with pytest.raises(UpstoxGlobalError, match="unsupported interval"):
        provider.candles("DOW JONES", "fortnight")
    client.get.assert_not_called()


def test_module_level_candles_wrapper(client) -> None:
    client.get.side_effect = [response(history_payload()), response(intraday_payload())]

    frame = mod.candles(
        "DOW JONES",
        "5m",
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
        clock=CLOCK,
    )

    assert not frame.empty
    client.close.assert_not_called()  # injected clients are owned by the caller


def test_chart_chain_accepts_upstox_global_candles(monkeypatch, client) -> None:
    """The real consumer finds and calls our ``candles`` callable."""
    from api import chart_patterns

    monkeypatch.setattr(mod.httpx, "Client", MagicMock(return_value=client))
    monkeypatch.setattr(mod, "get_upstox_token", lambda: TOKEN)
    monkeypatch.setattr(
        mod, "_default_record_resolver", lambda name: {"latency": "20 Seconds"}
    )
    client.get.side_effect = [response(history_payload()), response(intraday_payload())]

    result = chart_patterns._upstox_global_frame("NSE_INDEX|Dow Jones", "DJI", "1D")

    assert isinstance(result.frame, pd.DataFrame)
    assert not result.frame.empty
    assert result.feed == "upstox"
    # Current consumer fields: vendor delay + diagnostic request time. The
    # delay is the instrument's advertised 20 s, never our round-trip time.
    assert result.latency_seconds == 20.0
    assert result.request_ms is not None
    assert result.request_ms >= 0
    assert (
        chart_patterns._us_latency_label("Upstox", result.latency_seconds)
        == "Upstox · 20s delayed"
    )
    # Older consumer revisions carried delay_label on the result; keep the
    # assertion when the field exists so both shapes stay covered.
    if hasattr(result, "delay_label"):
        assert result.delay_label == "delayed (Upstox global)"
    # The provider itself always publishes an honest, non-live label.
    assert mod.UpstoxGlobalProvider.delay_label == "delayed (Upstox global)"


def test_market_screen_reads_per_key_quote_envelopes(monkeypatch, client) -> None:
    """The real snapshot consumer maps our per-key envelopes to index rows."""
    from api.market_screen import snapshot as snap
    import market_data.global_instruments as instruments

    key_by_alias = {
        alias: f"GLOBAL|{name}"
        for name, _symbol, aliases in snap.US_INDEX_ROWS
        for alias in aliases
    }
    records = {
        alias: {"instrument_key": key, "latency": "120 Seconds"}
        for alias, key in key_by_alias.items()
    }
    monkeypatch.setattr(
        instruments, "global_instrument_key", lambda name: key_by_alias.get(name)
    )
    monkeypatch.setattr(
        instruments, "global_instrument", lambda name: records.get(name)
    )
    monkeypatch.setattr(mod.httpx, "Client", MagicMock(return_value=client))
    monkeypatch.setattr(mod, "get_upstox_token", lambda: TOKEN)
    monkeypatch.setattr(
        mod, "_default_record_resolver", lambda name: {"latency": "120 Seconds"}
    )
    keys = sorted(set(key_by_alias.values()))
    client.get.return_value = response(
        success(
            {
                key: {
                    "last_price": 100.0 + index,
                    "instrument_token": key,
                    "ohlc": {"close": 99.0},
                }
                for index, key in enumerate(keys)
            }
        )
    )

    rows = snap._upstox_global_index_rows("2026-12-20T00:00:00+05:30")

    assert {row["name"] for row in rows} == {
        name for name, _symbol, _aliases in snap.US_INDEX_ROWS
    }
    assert {row["source"] for row in rows} == {"upstox_global"}
    # The instruments record declares 120 s; the row must carry it, not 0.
    assert all(row["latency_seconds"] == 120.0 for row in rows)
    assert all(row["delayed"] is True for row in rows)


# ---------------------------------------------------------------------------
# Credentials and HTTP failures
# ---------------------------------------------------------------------------


def test_missing_token_raises_auth_and_skips_request(client, monkeypatch) -> None:
    def missing() -> str:
        raise RuntimeError("UPSTOX_ANALYTICS_TOKEN is unset")

    monkeypatch.setattr(mod, "get_upstox_token", missing)
    provider = UpstoxGlobalProvider(client=client, key_resolver=resolver)

    with pytest.raises(UpstoxGlobalAuthError) as caught:
        provider.fetch_global_ltp(["DOW JONES"])
    assert caught.value.kind == "auth"
    assert "unset" not in str(caught.value)
    client.get.assert_not_called()


def test_blank_token_raises_auth(client) -> None:
    provider = UpstoxGlobalProvider(client=client, token="  ", key_resolver=resolver)
    with pytest.raises(UpstoxGlobalAuthError):
        provider.fetch_global_ltp(["DOW JONES"])
    client.get.assert_not_called()


def test_token_comes_from_shared_resolver(client, monkeypatch) -> None:
    monkeypatch.setattr(mod, "get_upstox_token", lambda: "from-env")
    provider = UpstoxGlobalProvider(
        client=client, key_resolver=resolver, record_resolver=record_resolver
    )
    client.get.return_value = response(ltp_payload())

    provider.fetch_global_ltp(["DOW JONES"])

    assert client.get.call_args.kwargs["headers"]["Authorization"] == "Bearer from-env"


@pytest.mark.parametrize("status", [401, 403])
def test_auth_status_is_typed(provider, client, status: int) -> None:
    client.get.return_value = response({"message": "denied"}, status=status)
    with pytest.raises(UpstoxGlobalAuthError) as caught:
        provider.fetch_global_ltp(["DOW JONES"])
    assert caught.value.kind == "auth"
    assert caught.value.status_code == status


@pytest.mark.parametrize(
    ("header", "expected"),
    [("12", 12), ("abc", 60), ("-1", 60), ("99999", 300), (None, 60)],
)
def test_rate_limit_retry_after_is_sanitized(
    provider, client, header, expected: int
) -> None:
    headers = {} if header is None else {"Retry-After": header}
    client.get.return_value = response({"message": "slow"}, status=429, headers=headers)

    with pytest.raises(UpstoxGlobalRateLimitError) as caught:
        provider.fetch_global_ltp(["DOW JONES"])
    assert caught.value.kind == "rate_limit"
    assert caught.value.retry_after == expected


def test_server_error_is_typed(provider, client) -> None:
    client.get.return_value = response({"message": "boom"}, status=500)
    with pytest.raises(UpstoxGlobalError, match="HTTP 500") as caught:
        provider.fetch_global_ltp(["DOW JONES"])
    assert caught.value.status_code == 500


def test_transport_error_is_typed(provider, client) -> None:
    client.get.side_effect = httpx.ConnectError("no route")
    with pytest.raises(UpstoxGlobalTransportError, match="ConnectError"):
        provider.fetch_global_ltp(["DOW JONES"])


def test_non_json_response_is_typed(provider, client) -> None:
    broken = MagicMock()
    broken.status_code = 200
    broken.headers = {}
    broken.json.side_effect = ValueError("not json")
    client.get.return_value = broken

    with pytest.raises(UpstoxGlobalError, match="non-JSON"):
        provider.fetch_global_ltp(["DOW JONES"])


def test_api_error_status_is_typed(provider, client) -> None:
    client.get.return_value = response(
        {"status": "error", "message": "invalid instrument key"}
    )
    with pytest.raises(UpstoxGlobalError, match="invalid instrument key"):
        provider.fetch_global_ltp(["DOW JONES"])


# ---------------------------------------------------------------------------
# Module-level wrappers
# ---------------------------------------------------------------------------


def test_module_level_wrappers_use_injected_client(client) -> None:
    client.get.return_value = response(ltp_payload())

    result = fetch_global_ltp(
        ["DOW JONES"],
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
    )

    assert result["NSE_INDEX|Dow Jones"]["quote"]["last_price"] == 42123.5
    client.close.assert_not_called()  # injected clients are owned by the caller


def test_module_level_history_wrapper_forwards_dates(client) -> None:
    client.get.return_value = response(candle_payload())

    fetch_global_history(
        "DOW JONES",
        "1d",
        from_date="2026-01-01",
        to_date="2026-02-01",
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
    )

    assert client.get.call_args[0][0].endswith("/days/1/2026-02-01/2026-01-01")


def test_module_wrapper_closes_its_own_client(monkeypatch) -> None:
    client = MagicMock()
    client.get.return_value = response(candle_payload())
    monkeypatch.setattr(mod.httpx, "Client", MagicMock(return_value=client))

    fetch_global_intraday(
        "DOW JONES",
        "5m",
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
    )

    client.close.assert_called_once()


def test_module_level_quotes_wrapper(client) -> None:
    client.get.return_value = response(ltp_payload())

    result = fetch_global_quotes(
        "DOW JONES",
        client=client,
        token=TOKEN,
        key_resolver=resolver,
        record_resolver=record_resolver,
    )

    assert result["NSE_INDEX|Dow Jones"]["source"] == "upstox"
    assert client.get.call_args[0][0].endswith("/market-quote/quotes")
