"""Tests for session-aware candle caching in chart_patterns/candles.py."""
import json
import logging
import threading
import time
from datetime import date, datetime, timedelta

import numpy as np
import pandas as pd
import pytest

import market_data.market_data as md
from chart_patterns import candles as candles_mod

pytestmark = pytest.mark.unit

IST = pytest.importorskip("trading.timezone").IST


def _make_df(n: int = 10) -> pd.DataFrame:
    idx = pd.date_range("2026-09-01", periods=n, freq="D", tz="UTC")
    base = [100.0 + i for i in range(n)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 1.0 for b in base],
            "low": [b - 1.0 for b in base],
            "close": base,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def _write_entry(path, df, ts: float, session: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    import pickle

    with open(path, "wb") as f:
        pickle.dump(df, f)
    with open(path.with_suffix(".meta"), "w") as f:
        json.dump({"ts": ts, "session": session}, f)


@pytest.fixture
def cache_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path)
    return tmp_path




def test_session_after_close_returns_today(monkeypatch):
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    # 2026-10-02 is a Friday.
    now = datetime(2026, 10, 2, 16, 0, tzinfo=IST)
    assert candles_mod._last_completed_session(now) == date(2026, 10, 2)


def test_session_before_close_returns_previous_day(monkeypatch):
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    now = datetime(2026, 10, 2, 10, 0, tzinfo=IST)
    assert candles_mod._last_completed_session(now) == date(2026, 10, 1)


def test_session_weekend_walks_back_to_friday(monkeypatch):
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    saturday = datetime(2026, 10, 3, 12, 0, tzinfo=IST)
    sunday = datetime(2026, 10, 4, 12, 0, tzinfo=IST)
    assert saturday.weekday() == 5 and sunday.weekday() == 6
    assert candles_mod._last_completed_session(saturday) == date(2026, 10, 2)
    assert candles_mod._last_completed_session(sunday) == date(2026, 10, 2)


def test_session_holiday_walks_back(monkeypatch):
    # Monday 2026-10-05 is a trading holiday -> previous Friday.
    monkeypatch.setattr(
        "trading.utils.is_trading_holiday",
        lambda d: (d.date() if isinstance(d, datetime) else d) == date(2026, 10, 5),
    )
    monday_close = datetime(2026, 10, 5, 16, 0, tzinfo=IST)
    assert candles_mod._last_completed_session(monday_close) == date(2026, 10, 2)




def test_closed_market_reuses_session_stamped_entry_past_ttl(cache_dir, monkeypatch):
    df = _make_df()
    path = cache_dir / "1D" / "AAA.pkl"
    session = "2026-10-02"
    _write_entry(path, df, time.time() - candles_mod.TODAY_TTL_SECONDS - 3600, session)
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 2)
    )
    got = candles_mod._read_cached(path, True)
    assert got is not None and len(got) == len(df)


def test_closed_market_new_session_is_stale(cache_dir, monkeypatch):
    df = _make_df()
    path = cache_dir / "1D" / "AAA.pkl"
    _write_entry(path, df, time.time(), "2026-10-02")
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    assert candles_mod._read_cached(path, True) is None


def test_write_cached_stamps_session(cache_dir, monkeypatch):
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 2)
    )
    path = cache_dir / "1D" / "AAA.pkl"
    candles_mod._write_cached(path, _make_df(), is_today=True)
    with open(path.with_suffix(".meta")) as f:
        meta = json.load(f)
    assert meta["session"] == "2026-10-02"
    assert meta["ts"] > 0


def test_write_cached_honours_explicit_session_pin(cache_dir, monkeypatch):
    """A 1D frame that stops short of the last completed session is pinned to
    its own last session, so the read-side check invalidates it instead of
    serving it as fresh (regression: 1D cache stamped one session ahead)."""
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    path = cache_dir / "1D" / "AAA.pkl"
    candles_mod._write_cached(path, _make_df(), is_today=True, session_pin="2026-10-05")
    with open(path.with_suffix(".meta")) as f:
        meta = json.load(f)
    assert meta["session"] == "2026-10-05"
    # Pinned behind the last completed session -> served as stale (None).
    assert candles_mod._read_cached(path, True) is None




def test_open_market_ttl_applies(cache_dir, monkeypatch):
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: True)
    path = cache_dir / "1D" / "AAA.pkl"
    df = _make_df()

    _write_entry(path, df, time.time(), "2026-10-02")
    assert candles_mod._read_cached(path, True) is not None

    _write_entry(path, df, time.time() - candles_mod.TODAY_TTL_SECONDS - 1, "2026-10-02")
    assert candles_mod._read_cached(path, True) is None


def test_historical_path_unchanged(cache_dir, monkeypatch):
    # Historical entries ignore the meta entirely (old ts, no session key).
    df = _make_df()
    path = cache_dir / "1D" / "AAA.2020-01-05.pkl"
    _write_entry(path, df, 0.0, "1900-01-01")
    assert candles_mod._read_cached(path, False) is not None




def _closed_market(monkeypatch):
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)


def test_daily_one_session_behind_served_from_cache(cache_dir, monkeypatch):
    """A daily frame stamped one session behind the last completed session is
    served from cache (no fetch) once the 3-day tolerance is applied."""
    df = _make_df()
    path = cache_dir / "1D" / "AAA.pkl"
    _write_entry(path, df, time.time() - candles_mod.TODAY_TTL_SECONDS - 3600, "2026-10-05")
    _closed_market(monkeypatch)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    got = candles_mod._read_cached(path, True, is_daily=True)
    assert got is not None and len(got) == len(df)


def test_daily_two_sessions_behind_rejected(cache_dir, monkeypatch):
    """A frame more than one completed session behind is stale, even when it
    is only 3 calendar days behind (the old calendar-day tolerance bug)."""
    df = _make_df()
    path = cache_dir / "1D" / "BBB.pkl"
    _write_entry(path, df, time.time(), "2026-10-03")
    _closed_market(monkeypatch)
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    assert candles_mod._read_cached(path, True, is_daily=True) is None


def test_daily_four_days_behind_rejected(cache_dir, monkeypatch):
    """Older than 3 days behind is rejected as stale even while the market is closed."""
    df = _make_df()
    path = cache_dir / "1D" / "CCC.pkl"
    _write_entry(path, df, time.time(), "2026-10-02")
    _closed_market(monkeypatch)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    assert candles_mod._read_cached(path, True, is_daily=True) is None


def test_daily_future_session_rejected(cache_dir, monkeypatch):
    """A session stamped ahead of the last completed session is never served as current."""
    df = _make_df()
    path = cache_dir / "1D" / "DDD.pkl"
    _write_entry(path, df, time.time(), "2026-10-07")
    _closed_market(monkeypatch)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    assert candles_mod._read_cached(path, True, is_daily=True) is None


def test_daily_two_session_lag_default_rejected_tolerance_accepts(cache_dir, monkeypatch):
    """Chart default rejects a two-session-lag frame; analytical callers opt in."""
    df = _make_df(120)
    path = cache_dir / "1D" / "EEE.pkl"
    # Fri 2026-10-02 -> Tue 2026-10-06 is two completed sessions (Fri, Mon).
    _write_entry(path, df, time.time(), "2026-10-02")
    _closed_market(monkeypatch)
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    assert candles_mod._read_cached(path, True, is_daily=True) is None
    got = candles_mod._read_cached(path, True, is_daily=True, max_lag_sessions=2)
    assert got is not None and got.equals(df)


def test_fetch_for_timeframe_default_rejects_two_session_lag(cache_dir, monkeypatch):
    """The chart/replay default must still refetch a two-session-lag daily frame."""
    stale = _make_df(120)
    path = candles_mod._cache_path("1D", "FFF")
    _write_entry(path, stale, time.time(), "2026-10-02")
    fresh = _make_df(120) + 50.0
    _closed_market(monkeypatch)
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    calls: list = []
    monkeypatch.setattr(
        md, "fetch_candles_for_timeframe",
        lambda *a, **k: (calls.append(a), fresh)[1],
    )
    prov: dict = {}
    out = candles_mod.fetch_for_timeframe("FFF", "1D", provenance=prov)
    assert calls and prov["from_cache"] is False
    assert not out.equals(stale)


def test_fetch_for_timeframe_analytical_tolerance_uses_cache_no_fetch(cache_dir, monkeypatch):
    """A wider bounded tolerance serves the stored frame without any fetch."""
    df = _make_df(120)
    path = candles_mod._cache_path("1D", "GGG")
    _write_entry(path, df, time.time(), "2026-10-02")
    _closed_market(monkeypatch)
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    calls: list = []

    def _fetch(*args, **kwargs):
        calls.append((args, kwargs))
        raise AssertionError("analytical cache hit must not call the feed")

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", _fetch)
    prov: dict = {}
    out = candles_mod.fetch_for_timeframe(
        "GGG", "1D", max_lag_sessions=5, provenance=prov
    )
    assert out is not None and out.equals(df)
    assert calls == []
    assert prov["from_cache"] is True and prov["session_pin"] == "2026-10-02"
    # Staleness stays visible to callers; no bars are fabricated by the tolerance.
    assert prov["session_stale"] is True




def test_resample_ohlcv_weekly_and_monthly():
    idx = pd.date_range("2026-10-01", "2026-10-16", freq="B", tz="UTC")
    close = np.arange(len(idx), dtype=float) + 100.0
    df = pd.DataFrame(
        {
            "open": close,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0,
        },
        index=idx,
    )

    weekly = candles_mod._resample_ohlcv(df, "W-FRI")
    assert len(weekly) == 3
    # Week ending Fri Oct 2: Oct 1 (100) + Oct 2 (101).
    r1 = weekly.iloc[0]
    assert r1["open"] == 100.0 and r1["high"] == 102.0 and r1["low"] == 99.0 and r1["close"] == 101.0
    assert r1["volume"] == 2000.0
    # Week ending Fri Oct 9: Oct 5..9 -> close 102..106.
    r2 = weekly.iloc[1]
    assert r2["open"] == 102.0 and r2["close"] == 106.0 and r2["high"] == 107.0 and r2["low"] == 101.0
    assert r2["volume"] == 5000.0
    # Week ending Fri Oct 16: Oct 12..16 -> close 107..111.
    r3 = weekly.iloc[2]
    assert r3["open"] == 107.0 and r3["close"] == 111.0 and r3["high"] == 112.0 and r3["low"] == 106.0
    assert candles_mod.frame_last_date(weekly) == "2026-10-16"

    monthly = candles_mod._resample_ohlcv(df, "ME")
    assert len(monthly) == 1
    m = monthly.iloc[0]
    assert m["open"] == 100.0 and m["close"] == 111.0 and m["high"] == 112.0 and m["low"] == 99.0
    assert m["volume"] == 12000.0




def _resample_sample_df(tz="UTC") -> pd.DataFrame:
    """Small synthetic 5-minute OHLCV frame spanning several 15-minute bins."""
    idx = pd.date_range("2026-09-01 03:45", periods=12, freq="5min", tz=tz)
    base = [100.0 + i for i in range(len(idx))]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 2.0 for b in base],
            "low": [b - 2.0 for b in base],
            "close": [b + 0.5 for b in base],
            "volume": [1000.0 * (i + 1) for i in range(len(idx))],
        },
        index=idx,
    )


def test_resample_anchors_intraday_bins_to_first_session_bar():
    df = _resample_sample_df()
    n = 15
    got = candles_mod._resample(df, n)
    # 2026-09-01 03:45 UTC is 09:15 IST; 12 x 5m bars end at 10:10 IST.
    ist = got.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == [
        "09:15", "09:30", "09:45", "10:00",
    ]
    first = got.iloc[0]
    assert first["open"] == df["open"].iloc[0]
    assert first["high"] == df["high"].iloc[0:3].max()
    assert first["low"] == df["low"].iloc[0:3].min()
    assert first["close"] == df["close"].iloc[2]
    assert first["volume"] == df["volume"].iloc[0:3].sum()


def _hourly_nse_session() -> pd.DataFrame:
    idx = pd.date_range("2026-11-25 09:15", periods=7, freq="h",
                        tz="Asia/Kolkata")
    base = np.arange(7, dtype=float) + 100.0
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 2.0,
            "low": base - 2.0,
            "close": base + 1.0,
            "volume": np.full(7, 100.0),
        },
        index=idx,
    )


def test_resample_4h_starts_at_session_open_with_full_first_bin():
    df = _hourly_nse_session()
    out = candles_mod._resample(df, 240)
    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "13:15"]

    first = out.iloc[0]  # 09:15, 10:15, 11:15, 12:15
    assert first["open"] == 100.0
    assert first["high"] == 105.0
    assert first["low"] == 98.0
    assert first["close"] == 104.0
    assert first["volume"] == 400.0

    second = out.iloc[1]  # 13:15, 14:15, 15:15
    assert second["open"] == 104.0
    assert second["high"] == 108.0
    assert second["low"] == 102.0
    assert second["close"] == 107.0
    assert second["volume"] == 300.0


def test_resample_3h_merges_trailing_15m_stub_into_prior_bin():
    df = _hourly_nse_session()
    out = candles_mod._resample(df, 180)
    ist = out.index.tz_convert("Asia/Kolkata")
    assert [ts.strftime("%H:%M") for ts in ist] == ["09:15", "12:15"]

    first = out.iloc[0]  # 09:15, 10:15, 11:15
    assert first["open"] == 100.0
    assert first["high"] == 104.0
    assert first["low"] == 98.0
    assert first["close"] == 103.0
    assert first["volume"] == 300.0

    second = out.iloc[1]  # 12:15 + 13:15 + 14:15 + merged 15:15 stub
    assert second["open"] == 103.0
    assert second["high"] == 108.0
    assert second["low"] == 101.0
    assert second["close"] == 107.0
    assert second["volume"] == 400.0


def test_resample_keeps_forming_trailing_bin():
    """An in-progress bin must not be treated as a completed-session stub."""
    df = _hourly_nse_session().iloc[:2]  # 09:15, 10:15; the session is still live
    out = candles_mod._resample(df, 240)
    assert len(out) == 1
    assert out.index[0].tz_convert("Asia/Kolkata").strftime("%H:%M") == "09:15"


@pytest.mark.parametrize("tz", ["UTC", "Asia/Kolkata", None])
def test_resample_preserves_input_timezone(tz):
    df = _resample_sample_df(tz)
    out = candles_mod._resample(df, 15)
    assert out.index.tz == df.index.tz
    assert list(out.columns) == ["open", "high", "low", "close", "volume"]
    assert not out.empty


def test_resample_ohlcv_default_bin_sides_are_right():
    """The generic resampler keeps its right/right default contract."""
    df = _resample_sample_df()
    rule = md._resample_rule(15)
    default = candles_mod._resample_ohlcv(df, rule)
    explicit = candles_mod._resample_ohlcv(df, rule, label="right", closed="right")
    pd.testing.assert_frame_equal(default, explicit)




def test_fill_provenance_session_stale(cache_dir, monkeypatch):
    df = _make_df()
    path = cache_dir / "1D" / "EEE.pkl"
    _write_entry(path, df, time.time(), "2026-10-05")
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    prov: dict = {}
    candles_mod._fill_provenance(prov, path, True)
    assert prov["from_cache"] is True
    assert prov["session_pin"] == "2026-10-05"
    assert prov["cache_session"] == "2026-10-05"
    assert prov["session_stale"] is True
    assert isinstance(prov["cache_age_sec"], int) and prov["cache_age_sec"] >= 0

    prov_miss: dict = {}
    candles_mod._fill_provenance(prov_miss, path, False)
    assert prov_miss["session_stale"] is False
    assert prov_miss["session_pin"] is None


def test_fetch_for_timeframe_leaves_the_partial_append_to_the_candles_layer(
    cache_dir, monkeypatch,
):
    """The feed is never asked for today's in-progress bar.

    That is what lets the 1D live edge take its fast path (no 10-day tape)
    when the completed frame is already current; ``_with_partial_today``
    appends the bar once afterwards.
    """
    seen: dict = {}

    def _feed(symbol, timeframe, **kwargs):
        seen.update(kwargs)
        return _make_df()

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)

    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", include_partial_today=True, force_refresh=True,
    )

    assert out is not None
    assert seen.get("include_partial_today") is False


def test_with_partial_today_skips_the_fetch_when_today_is_already_present(monkeypatch):
    """A frame that already ends today gets no extra intraday call."""
    calls: list = []
    monkeypatch.setattr(candles_mod, "_today_is_session", lambda: True)
    # ``_make_df`` ends 2026-09-10; pretend that is the live session date.
    monkeypatch.setattr(
        candles_mod, "current_session_date", lambda now=None: date(2026, 9, 10)
    )
    monkeypatch.setattr(md, "_synthetic_today_bar", lambda api, symbol: calls.append(symbol))
    candles_mod._PARTIAL_CACHE.clear()

    df = _make_df()
    out = candles_mod._with_partial_today(df, "AAA", api_client=object())

    assert calls == []
    assert out is df


def test_fetch_for_timeframe_daily_serves_stale_cache_no_fetch(cache_dir, monkeypatch):
    """fetch_for_timeframe("1D") serves a one-session-behind daily cache in ms
    without calling the underlying fetcher (the KARURVYSYA root-cause fix)."""
    df = _make_df()
    path = candles_mod._cache_path("1D", "AAA")
    _write_entry(path, df, time.time(), "2026-10-05")
    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)
    monkeypatch.setattr(
        candles_mod, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    calls: list = []

    def _fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        raise AssertionError("stale daily cache must not trigger a fetch")

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", _fetch)
    out = candles_mod.fetch_for_timeframe("AAA", "1D")
    assert out is not None and len(out) == len(df)
    assert calls == []




def _seed(cache_dir):
    df = _make_df()
    for tf in ("1D", "1h"):
        for sym in ("AAA", "BBB"):
            _write_entry(cache_dir / tf / f"{sym}.pkl", df, time.time(), "2026-10-02")
    # Lookback variant + dated file for AAA/1D.
    _write_entry(cache_dir / "1D" / "AAA.lb250.pkl", df, time.time(), "2026-10-02")
    _write_entry(cache_dir / "1D" / "AAA.2020-01-05.pkl", df, time.time(), "2020-01-05")


def _names(cache_dir):
    return sorted(
        p.relative_to(cache_dir).as_posix() for p in cache_dir.rglob("*") if p.is_file()
    )


def test_clear_cache_timeframe_only(cache_dir):
    _seed(cache_dir)
    removed = candles_mod.clear_cache(timeframe="1D")
    # 1D: AAA.pkl/.meta, BBB.pkl/.meta, AAA.lb250.pkl/.meta,
    # AAA.2020-01-05.pkl/.meta = 8 files.
    assert removed == 8
    remaining = _names(cache_dir)
    assert remaining == ["1h/AAA.meta", "1h/AAA.pkl", "1h/BBB.meta", "1h/BBB.pkl"]


def test_clear_cache_symbol_only(cache_dir):
    _seed(cache_dir)
    removed = candles_mod.clear_cache(symbols="AAA")
    # AAA in 1D (3 pkl + 3 meta) + AAA in 1h (1 pkl + 1 meta) = 8.
    assert removed == 8
    remaining = _names(cache_dir)
    assert all("AAA" not in n for n in remaining)
    assert len(remaining) == 4  # BBB files in both timeframes


def test_clear_cache_timeframe_and_symbol(cache_dir):
    _seed(cache_dir)
    removed = candles_mod.clear_cache(symbols=["AAA"], timeframe="1D")
    assert removed == 6
    remaining = _names(cache_dir)
    assert "1D/BBB.pkl" in remaining
    assert not any(n.startswith("1D/AAA") for n in remaining)


def test_clear_cache_no_match_is_safe(cache_dir):
    _seed(cache_dir)
    before = _names(cache_dir)
    assert candles_mod.clear_cache(symbols="ZZZ", timeframe="1D") == 0
    assert candles_mod.clear_cache(timeframe="9X") == 0
    assert _names(cache_dir) == before


def test_clear_cache_missing_dir_returns_zero(monkeypatch, tmp_path):
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path / "does-not-exist")
    assert candles_mod.clear_cache() == 0


def test_cache_path_is_versioned():
    """A cache-version bump must invalidate pre-existing on-disk entries.

    The session pin only tracks *which* session a frame ends on, not its
    content; a content change (e.g. the daily completed-session backfill) needs
    a version in the path so stale entries are missed rather than served.
    """
    assert candles_mod.CACHE_VERSION >= 2
    assert candles_mod._cache_path("1D", "RELIANCE").name == (
        f"RELIANCE.v{candles_mod.CACHE_VERSION}.pkl"
    )
    assert candles_mod._cache_path("1D", "RELIANCE", variant="lb500").name == (
        f"RELIANCE.lb500.v{candles_mod.CACHE_VERSION}.pkl"
    )
    assert candles_mod._cache_path("1D", "RELIANCE", as_of_date="2026-10-05").name == (
        f"RELIANCE.2026-10-05.v{candles_mod.CACHE_VERSION}.pkl"
    )


def test_cache_path_never_merges_symbols_that_sanitize_alike():
    """Lossy sanitizing must not let two symbols share one cache file.

    ``"BAJAJ AUTO"`` and ``"BAJAJ_AUTO"`` both mapped to ``BAJAJ_AUTO``.
    """
    space = candles_mod._cache_path("1D", "BAJAJ AUTO")
    underscore = candles_mod._cache_path("1D", "BAJAJ_AUTO")
    assert space != underscore
    # The already-safe symbol keeps its historical filename.
    assert underscore.name == f"BAJAJ_AUTO.v{candles_mod.CACHE_VERSION}.pkl"
    for kwargs in ({"variant": "lb500"}, {"as_of_date": "2026-10-05"}):
        assert candles_mod._cache_path("1D", "BAJAJ AUTO", **kwargs) != candles_mod._cache_path(
            "1D", "BAJAJ_AUTO", **kwargs
        )
    # Case/outer whitespace is normalized: the same symbol resolves to one entry.
    assert candles_mod._cache_path("1D", " bajaj auto ") == space


def test_clear_cache_matches_a_symbol_whose_filename_was_hashed(cache_dir):
    hashed = candles_mod._cache_path("1D", "BAJAJ AUTO")
    hashed.parent.mkdir(parents=True, exist_ok=True)
    hashed.write_bytes(b"x")
    hashed.with_suffix(".meta").write_text("{}")
    clean = candles_mod._cache_path("1D", "BAJAJ_AUTO")
    clean.write_bytes(b"x")

    assert candles_mod.clear_cache(symbols="BAJAJ AUTO") == 2
    assert not hashed.exists()
    assert not hashed.with_suffix(".meta").exists()
    assert clean.exists()




@pytest.fixture
def clean_singleflight():
    candles_mod.clear_empty_cache()
    with candles_mod._INFLIGHT_LOCK:
        candles_mod._INFLIGHT.clear()
    yield
    candles_mod.clear_empty_cache()
    with candles_mod._INFLIGHT_LOCK:
        candles_mod._INFLIGHT.clear()


def _fast_df(n: int = 10) -> pd.DataFrame:
    idx = pd.date_range("2026-10-01", periods=n, freq="15min", tz="UTC")
    base = [100.0 + i for i in range(n)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 1.0 for b in base],
            "low": [b - 1.0 for b in base],
            "close": base,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def test_concurrent_calls_share_one_fetch(clean_singleflight, cache_dir, monkeypatch):
    entered = threading.Event()
    release = threading.Event()
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        entered.set()
        assert release.wait(5)
        return _fast_df()

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    results: dict[str, object] = {}

    def run(name):
        try:
            results[name] = candles_mod.fetch_for_timeframe("AAA", "15m")
        except Exception as exc:  # noqa: BLE001
            results[name] = exc

    t1 = threading.Thread(target=run, args=("a",))
    t2 = threading.Thread(target=run, args=("b",))
    t1.start()
    assert entered.wait(5)
    t2.start()
    # Give the waiter time to join the in-flight slot.
    time.sleep(0.1)
    release.set()
    t1.join(5)
    t2.join(5)

    assert calls == [("AAA", "15m")]
    assert results["a"] is results["b"] or (
        isinstance(results["a"], pd.DataFrame) and isinstance(results["b"], pd.DataFrame)
        and len(results["a"]) == len(results["b"]) == 10
    )
    # Singleflight does not leak slots.
    with candles_mod._INFLIGHT_LOCK:
        assert candles_mod._INFLIGHT == {}


def test_waiter_gets_none_when_leader_raises(clean_singleflight, cache_dir, monkeypatch):
    entered = threading.Event()
    release = threading.Event()

    def fake_fetch(symbol, timeframe, **kwargs):
        entered.set()
        assert release.wait(5)
        raise RuntimeError("upstox down")

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    results: dict[str, object] = {}

    def run(name):
        try:
            results[name] = candles_mod.fetch_for_timeframe("AAA", "15m")
        except Exception as exc:  # noqa: BLE001
            results[name] = exc

    t1 = threading.Thread(target=run, args=("a",))
    t2 = threading.Thread(target=run, args=("b",))
    t1.start()
    assert entered.wait(5)
    t2.start()
    time.sleep(0.1)
    release.set()
    t1.join(5)
    t2.join(5)

    # One caller (the leader) sees the exception, the other (the waiter)
    # fails soft with None — exactly one raise, never two network calls.
    outcomes = list(results.values())
    assert sum(isinstance(o, RuntimeError) for o in outcomes) == 1
    assert outcomes.count(None) == 1
    # The error is NOT negative-cached: a follow-up call reaches the feed again.
    calls = []

    def fake_fetch2(symbol, timeframe, **kwargs):
        calls.append(symbol)
        raise RuntimeError("upstox down")

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch2)
    with pytest.raises(RuntimeError):
        candles_mod.fetch_for_timeframe("AAA", "15m")
    assert calls == ["AAA"]


def test_empty_result_is_cached(clean_singleflight, cache_dir, monkeypatch):
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert calls == [("AAA", "15m")]


def test_empty_dataframe_result_is_cached(clean_singleflight, cache_dir, monkeypatch):
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append(symbol)
        return pd.DataFrame()

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert calls == ["AAA"]


def test_error_is_not_cached(clean_singleflight, cache_dir, monkeypatch):
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append(symbol)
        raise RuntimeError("boom")

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    for _ in range(2):
        with pytest.raises(RuntimeError):
            candles_mod.fetch_for_timeframe("AAA", "15m")
    assert calls == ["AAA", "AAA"]
    assert candles_mod._EMPTY_CACHE == {}


def test_empty_cache_is_scoped_per_symbol_and_timeframe(
    clean_singleflight, cache_dir, monkeypatch
):
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return None

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    # Same symbol, different timeframe -> independent entry.
    monkeypatch.setattr(md, "fetch_candles_for_timeframe",
                        lambda s, tf, **k: (calls.append((s, tf)), _fast_df())[1])
    assert candles_mod.fetch_for_timeframe("AAA", "1h") is not None
    # Different symbol, same timeframe -> independent entry.
    assert candles_mod.fetch_for_timeframe("BBB", "15m") is not None
    # Original symbol/tf pair is still negative-cached.
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert calls == [("AAA", "15m"), ("AAA", "1h"), ("BBB", "15m")]


def test_force_refresh_bypasses_empty_cache(clean_singleflight, cache_dir, monkeypatch):
    monkeypatch.setattr(md, "fetch_candles_for_timeframe", lambda s, tf, **k: None)
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    monkeypatch.setattr(md, "fetch_candles_for_timeframe",
                        lambda s, tf, **k: _fast_df())
    out = candles_mod.fetch_for_timeframe("AAA", "15m", force_refresh=True)
    assert out is not None and len(out) == 10


def test_empty_cache_entry_expires(clean_singleflight, cache_dir, monkeypatch):
    monkeypatch.setattr(candles_mod, "EMPTY_RESULT_TTL_SECONDS", 0.0)
    calls = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append(symbol)
        return None

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", fake_fetch)
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert candles_mod.fetch_for_timeframe("AAA", "15m") is None
    assert calls == ["AAA", "AAA"]


def test_non_empty_result_is_not_negative_cached(
    clean_singleflight, cache_dir, monkeypatch
):
    monkeypatch.setattr(md, "fetch_candles_for_timeframe",
                        lambda s, tf, **k: _fast_df())
    out = candles_mod.fetch_for_timeframe("AAA", "15m")
    assert out is not None
    assert candles_mod._EMPTY_CACHE == {}


def _hourly_df(n: int = 300) -> pd.DataFrame:
    idx = pd.date_range("2026-09-01 04:00", periods=n, freq="h", tz="UTC")
    base = [100.0 + (i % 50) for i in range(n)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 1.0 for b in base],
            "low": [b - 1.0 for b in base],
            "close": base,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def test_derived_targets_share_one_source_fetch(cache_dir, monkeypatch):
    """2h/3h/4h all resample the same 1h source: one upstream fetch total,
    and a later native 1h read is served from the source cache it wrote."""
    calls: list = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return _hourly_df()

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    for tf in ("2h", "3h", "4h", "1h"):
        out = candles_mod.fetch_for_timeframe("AAA", tf)
        assert out is not None and not out.empty, tf
    assert calls == [("AAA", "1h")]


def test_concurrent_derived_targets_share_one_source_fetch(
    clean_singleflight, cache_dir, monkeypatch
):
    entered = threading.Event()
    release = threading.Event()
    calls: list = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        entered.set()
        assert release.wait(5)
        return _hourly_df()

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    results: dict = {}

    def run(tf):
        try:
            results[tf] = candles_mod.fetch_for_timeframe("AAA", tf)
        except Exception as exc:  # noqa: BLE001
            results[tf] = exc

    threads = [threading.Thread(target=run, args=(tf,)) for tf in ("2h", "3h", "4h")]
    for t in threads:
        t.start()
    assert entered.wait(5)
    time.sleep(0.2)  # let the other derived leaders join the source flight
    release.set()
    for t in threads:
        t.join(5)
    assert calls == [("AAA", "1h")]
    assert all(isinstance(v, pd.DataFrame) and not v.empty for v in results.values())


def test_lookback_variant_served_from_default_cache(cache_dir, monkeypatch):
    """A lb150 read after a default read reuses the default entry (trimmed
    to the lookback window) instead of fetching the same bars again."""
    idx = pd.date_range(end=pd.Timestamp.now(tz="UTC"), periods=2000, freq="15min")
    base = [100.0] * len(idx)
    frame = pd.DataFrame(
        {"open": base, "high": base, "low": base, "close": base,
         "volume": [1000.0] * len(idx)},
        index=idx,
    )
    calls: list = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return frame

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    default = candles_mod.fetch_for_timeframe("AAA", "15m")
    assert default is not None and len(default) == len(frame)
    out = candles_mod.fetch_for_timeframe("AAA", "15m", lookback_bars=150)
    assert out is not None and not out.empty
    assert len(out) < len(default)  # trimmed to the 9-day lookback window
    assert calls == [("AAA", "15m")]


def test_lookback_window_beyond_default_still_fetches(cache_dir, monkeypatch):
    """A lookback beyond what the cached default entry holds must refetch.

    900 bars on 1D needs ~1260 calendar days (and more bars than the 800-bar
    cached frame), so the default entry cannot cover it and the feed is used.
    The old 500-bar case sat exactly on the 730-day boundary and flipped with
    the calendar date.
    """
    idx = pd.date_range(end=pd.Timestamp.now(tz="UTC").normalize(), periods=800, freq="D")
    base = [100.0] * len(idx)
    frame = pd.DataFrame(
        {"open": base, "high": base, "low": base, "close": base,
         "volume": [1000.0] * len(idx)},
        index=idx,
    )
    calls: list = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return frame

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    assert candles_mod.fetch_for_timeframe("AAA", "1D") is not None
    assert candles_mod.fetch_for_timeframe("AAA", "1D", lookback_bars=900) is not None
    assert calls == [("AAA", "1D"), ("AAA", "1D")]


# ---------------------------------------------------------------------------
# P2-4: partial daily frames must not poison lb{N} cache variants, the wider
# write-through must obey the same guard, a from-bounded wider candidate must
# actually cover the window start, and a short return must be logged.
# ---------------------------------------------------------------------------

_END = "2026-01-30"


def _daily_ending(end: str, n: int, freq: str = "B") -> pd.DataFrame:
    idx = pd.date_range(end=end, periods=n, freq=freq, tz="UTC")
    base = [100.0 + i for i in range(n)]
    return pd.DataFrame(
        {"open": base, "high": [b + 1.0 for b in base],
         "low": [b - 1.0 for b in base], "close": base,
         "volume": [1000.0] * n},
        index=idx,
    )


def _sparse_daily(dates) -> pd.DataFrame:
    idx = pd.DatetimeIndex([f"{d} 00:00" for d in dates], tz="UTC")
    base = [100.0 + i for i in range(len(dates))]
    return pd.DataFrame(
        {"open": base, "high": [b + 1.0 for b in base],
         "low": [b - 1.0 for b in base], "close": base,
         "volume": [1000.0] * len(dates)},
        index=idx,
    )


def _lb_eff_from(to_date: date, minutes: int, lb: int) -> str:
    return (to_date - timedelta(
        days=candles_mod._lookback_days(minutes, lb)
    )).isoformat()


def test_partial_daily_lookback_frame_not_cached(cache_dir, monkeypatch):
    """A transient 5-bar daily answer for lb500 is returned to the caller but
    never written under the lb500 variant (it would otherwise be served as
    current until its session pin ages out)."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    monkeypatch.setattr(
        candles_mod, "_feed_frame",
        lambda *a, **k: _daily_ending(_END, 5),
    )
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert out is not None and len(out) == 5
    path = candles_mod._cache_path("1D", "AAA", _END, variant="lb500")
    assert not path.exists()


def test_sufficient_daily_lookback_frame_cached(cache_dir, monkeypatch):
    """A daily frame carrying >=90% of the requested bars is cacheable."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    monkeypatch.setattr(
        candles_mod, "_feed_frame",
        lambda *a, **k: _daily_ending(_END, 500),
    )
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert out is not None and len(out) == 500
    path = candles_mod._cache_path("1D", "AAA", _END, variant="lb500")
    assert path.exists()


def test_daily_lookback_frame_starting_at_window_start_cached(
    cache_dir, monkeypatch,
):
    """Start coverage is the other cacheability leg: a sparse frame whose
    first bar lands within tolerance of the requested window start covers
    the window even when it carries far fewer than lb bars."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    end = date.fromisoformat(_END)
    eff = date.fromisoformat(_lb_eff_from(end, 1440, 500))
    first = (eff + timedelta(days=2)).isoformat()
    frame = _sparse_daily([first, "2026-01-28", "2026-01-29", _END])
    monkeypatch.setattr(candles_mod, "_feed_frame", lambda *a, **k: frame)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert out is not None and len(out) == 4
    path = candles_mod._cache_path("1D", "AAA", _END, variant="lb500")
    assert path.exists()


def test_poisoned_daily_lookback_cache_entry_is_not_served(
    cache_dir, monkeypatch,
):
    """A pre-fix poisoned lb500 entry (5 bars, still session-fresh) must not
    short-circuit the fetch: it fails the same cacheability guard on read."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    path = candles_mod._cache_path("1D", "AAA", _END, variant="lb500")
    _write_entry(path, _daily_ending(_END, 5), 0.0, "2026-01-30")
    calls: list = []

    def _feed(*a, **k):
        calls.append(a)
        return _daily_ending(_END, 500)

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert calls, "poisoned exact entry must miss to the feed"
    assert out is not None and len(out) == 500


def test_wider_write_through_partial_daily_not_cached(cache_dir, monkeypatch):
    """The wider (default-entry) serve still returns its trimmed frame, but
    the write-through to the lb variant obeys the daily partial guard."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    end = date.fromisoformat(_END)
    eff = date.fromisoformat(_lb_eff_from(end, 1440, 250))
    # lb250's window (525d) fits the 1D default (730d), so the wider serve
    # applies. The default entry starts before the window (covering the
    # start) but is sparse inside it: 5 recent bars only.
    frame = _sparse_daily([
        (eff - timedelta(days=5)).isoformat(),
        "2026-01-26", "2026-01-27", "2026-01-28", "2026-01-29", _END,
    ])
    default_path = candles_mod._cache_path("1D", "AAA", _END)
    _write_entry(default_path, frame, 0.0, "2026-01-30")

    def _feed(*a, **k):  # pragma: no cover - must not be reached
        raise AssertionError("wider serve must not call the feed")

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=250,
    )
    assert out is not None and len(out) == 5
    lb_path = candles_mod._cache_path("1D", "AAA", _END, variant="lb250")
    assert not lb_path.exists()


def test_wider_serves_daily_lookback_beyond_nominal_max_window(cache_dir, monkeypatch):
    """A stored default entry that covers lb500 is served even though the 1D
    registry max window (730d) is nominally shorter than lb500's 1050d.

    The frame itself proves coverage; rejecting on the days proxy refetched
    every /results symbol upstream despite a warm default entry.
    """
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    frame = _daily_ending(_END, 500)
    default_path = candles_mod._cache_path("1D", "AAA", _END)
    _write_entry(default_path, frame, 0.0, "2026-01-30")

    def _feed(*a, **k):  # pragma: no cover - must not be reached
        raise AssertionError("covering default entry must not call the feed")

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert out is not None and len(out) == 500
    assert candles_mod._cache_path("1D", "AAA", _END, variant="lb500").exists()


def test_wider_short_daily_candidate_still_misses_to_fetch(cache_dir, monkeypatch):
    """The relaxed proxy is still guarded by the frame's bar count: a short
    default entry neither covers the start nor the window, so it misses."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    default_path = candles_mod._cache_path("1D", "AAA", _END)
    _write_entry(default_path, _daily_ending(_END, 100), 0.0, "2026-01-30")
    calls: list = []

    def _feed(*a, **k):
        calls.append(a)
        return _daily_ending(_END, 500)

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
    )
    assert calls, "short default entry must miss to the feed"
    assert out is not None and len(out) == 500


def test_wider_from_part_without_coverage_misses_to_fetch(
    cache_dir, monkeypatch,
):
    """With an explicit from-date the days-proxy check is skipped, so the
    wider candidate must prove start coverage — a recent-only default-from
    entry misses and the feed is used."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    cand_path = candles_mod._cache_path(
        "1D", "AAA", _END, variant="from2024-01-01",
    )
    _write_entry(cand_path, _daily_ending(_END, 5), 0.0, "2026-01-30")
    calls: list = []

    def _feed(*a, **k):
        calls.append(a)
        return _daily_ending(_END, 500)

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
        from_date="2024-01-01",
    )
    assert calls, "uncovering wider candidate must miss to the feed"
    assert out is not None and len(out) == 500


def test_wider_from_part_with_coverage_served_no_fetch(cache_dir, monkeypatch):
    """A default-from entry whose first bar precedes the requested start
    covers the window and is served trimmed, with no feed call."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    cand_path = candles_mod._cache_path(
        "1D", "AAA", _END, variant="from2024-01-01",
    )
    frame = _sparse_daily(["2023-12-29", "2026-01-29", _END])
    _write_entry(cand_path, frame, 0.0, "2026-01-30")

    def _feed(*a, **k):  # pragma: no cover - must not be reached
        raise AssertionError("covering wider candidate must not call the feed")

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "1D", as_of_date=_END, lookback_bars=500,
        from_date="2024-01-01",
    )
    assert out is not None and len(out) == 2  # trimmed to the from-window


def test_lookback_shortfall_is_logged(cache_dir, monkeypatch, caplog):
    """Returning <50% of the requested lookback bars logs a warning."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    monkeypatch.setattr(
        candles_mod, "_feed_frame",
        lambda *a, **k: _daily_ending(_END, 5),
    )
    with caplog.at_level(logging.WARNING, logger="chart_patterns.candles"):
        out = candles_mod.fetch_for_timeframe(
            "AAA", "1D", as_of_date=_END, lookback_bars=500,
        )
    assert out is not None and len(out) == 5
    assert "lookback shortfall" in caplog.text
    assert "requested=500" in caplog.text and "returned=5" in caplog.text


def test_length_clause_scales_to_achievable_1m_sessions():
    """1M lb5000 can never return 5000 bars (the window caps at 3650 days,
    ~122 monthly bars): the length leg scales to the achievable sessions,
    so a complete capped frame is cacheable and a 5-bar stub is not."""
    full = _daily_ending(_END, 120, freq="ME")
    stub = _daily_ending(_END, 5, freq="ME")
    eff = _lb_eff_from(date.fromisoformat(_END), 43200, 5000)
    assert candles_mod._is_cacheable_frame(
        full, minutes=43200, lookback_bars=5000, eff_from=eff,
        window_days=3650,
    )
    assert not candles_mod._is_cacheable_frame(
        stub, minutes=43200, lookback_bars=5000, eff_from=eff,
        window_days=3650,
    )


def test_intraday_partial_guard_unchanged(cache_dir, monkeypatch):
    """Intraday keeps the pre-existing min(lb, 60) write guard."""
    monkeypatch.setattr(candles_mod, "_is_today", lambda *_a, **_k: False)
    idx = pd.date_range(f"{_END} 03:45", periods=8, freq="15min", tz="UTC")
    base = [100.0] * 8
    frame = pd.DataFrame(
        {"open": base, "high": base, "low": base, "close": base,
         "volume": [1000.0] * 8},
        index=idx,
    )
    monkeypatch.setattr(candles_mod, "_feed_frame", lambda *a, **k: frame)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "15m", as_of_date=_END, lookback_bars=150,
    )
    assert out is not None and len(out) == 8
    path = candles_mod._cache_path("15m", "AAA", _END, variant="lb150")
    assert not path.exists()


# ---------------------------------------------------------------------------
# A12: source-sharing window variants — explicit from_date passthrough, the
# src_window_ok=False direct-feed path, and lookback translation into
# source bars (including the non-divisible ceil).
# ---------------------------------------------------------------------------


def _spec(minutes, source_tf=None, max_lookback_days=90):
    return {
        "minutes": minutes,
        "source_tf": source_tf,
        "max_lookback_days": max_lookback_days,
    }


def test_derived_explicit_from_date_passthrough_to_source_feed(
    clean_singleflight, cache_dir, monkeypatch
):
    """2h (from 1h) with an explicit from_date: the source fetch is the
    recursive fetch_for_timeframe(1h, from_date=..., lookback=None), whose
    native feed call must carry the explicit start unchanged."""
    calls = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append(((symbol, timeframe), dict(kwargs)))
        return _hourly_df()

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe(
        "AAA", "2h", as_of_date=_END, from_date="2026-01-01",
    )

    assert out is not None and not out.empty
    assert calls == [
        (
            ("AAA", "1h"),
            {
                "from_date": "2026-01-01",
                "to_date": _END,
                "api_client": None,
                "include_partial_today": False,
            },
        )
    ]


def test_derived_src_window_too_short_direct_feed(
    clean_singleflight, cache_dir, monkeypatch
):
    """Custom target whose max window (365d) exceeds its source's (90d):
    src_window_ok=False, so the source frame is fetched directly via
    _feed_frame with the target window — no recursive source fetch, hence
    no source-cache entry and exactly one feed call sized to the target."""
    specs = {
        "90m": _spec(90, source_tf="15m", max_lookback_days=365),
        "15m": _spec(15, source_tf=None, max_lookback_days=90),
    }
    monkeypatch.setattr(
        candles_mod, "_resolve_timeframe", lambda tf_id: specs[tf_id]
    )
    calls = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append(((symbol, timeframe), dict(kwargs)))
        return _fast_df(120)

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    out = candles_mod.fetch_for_timeframe("AAA", "90m", as_of_date=_END)

    assert out is not None and not out.empty
    expected_from = (
        date.fromisoformat(_END) - timedelta(days=365)
    ).isoformat()
    assert calls == [
        (
            ("AAA", "15m"),
            {
                "from_date": expected_from,
                "to_date": _END,
                "api_client": None,
                "include_partial_today": False,
            },
        )
    ]
    # Direct path bypasses the recursive source fetch, so nothing is
    # written under the source timeframe's cache key.
    assert not candles_mod._cache_path("15m", "AAA", _END).exists()


@pytest.mark.parametrize(
    "target_id,target_minutes,source_id,source_minutes,lb,expected_src_lb",
    [
        ("45m", 45, "15m", 15, 10, 30),
        ("90m", 90, "1h", 60, 11, 17),  # ceil(11*90/60)=ceil(16.5)
        ("90m", 90, "1h", 60, 10, 15),  # exact division: no overshoot
        ("50m", 50, "30m", 30, 7, 12),  # ceil(7*50/30)=ceil(11.66..)
    ],
)
def test_derived_lookback_translation_to_source_bars(
    clean_singleflight, cache_dir, monkeypatch,
    target_id, target_minutes, source_id, source_minutes, lb, expected_src_lb,
):
    """lb on a derived target translates to ceil(lb*target/src) source bars
    covering the same calendar window; the recursive source fetch carries
    exactly that lookback."""
    specs = {
        target_id: _spec(target_minutes, source_tf=source_id, max_lookback_days=365),
        source_id: _spec(source_minutes, source_tf=None, max_lookback_days=365),
    }
    monkeypatch.setattr(
        candles_mod, "_resolve_timeframe", lambda tf_id: specs[tf_id]
    )

    def _feed(symbol, timeframe, **kwargs):
        idx = pd.date_range(
            "2026-01-05 03:45", periods=240, freq=f"{source_minutes}min", tz="UTC"
        )
        base = [100.0 + i for i in range(len(idx))]
        return pd.DataFrame(
            {
                "open": base,
                "high": [b + 1.0 for b in base],
                "low": [b - 1.0 for b in base],
                "close": base,
                "volume": [1000.0] * len(idx),
            },
            index=idx,
        )

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)
    original_fetch = candles_mod.fetch_for_timeframe
    seen = []

    def _spy(symbol, tf_id, **kwargs):
        seen.append((symbol, tf_id, dict(kwargs)))
        return original_fetch(symbol, tf_id, **kwargs)

    monkeypatch.setattr(candles_mod, "fetch_for_timeframe", _spy)
    out = candles_mod.fetch_for_timeframe(
        "AAA", target_id, as_of_date=_END, lookback_bars=lb,
    )

    assert out is not None and not out.empty
    source_calls = [entry for entry in seen if entry[1] == source_id]
    assert len(source_calls) == 1
    assert source_calls[0][2].get("lookback_bars") == expected_src_lb
    assert source_calls[0][2].get("as_of_date") == _END
