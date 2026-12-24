"""Parity for the replay bar conversion in ``trading/replay/datasources.py``.

``_frame_to_bars`` replaced the per-row ``DataFrame.iterrows`` loops with
``itertuples``. The oracle below is the old loop kept verbatim: same values,
same dtypes, same skip-a-bad-row behaviour. A second guard proves the loaders
never call ``iterrows`` again.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from trading.replay import datasources as ds  # noqa: E402
from trading.replay.datasources import (  # noqa: E402
    _NSE_1M_CACHE,
    _frame_to_bars,
    load_daily_bars,
    load_nse_1m,
)

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_memos():
    _NSE_1M_CACHE.clear()
    ds.clear_replay_daily_cache()
    yield
    _NSE_1M_CACHE.clear()
    ds.clear_replay_daily_cache()


def _legacy_bars(df) -> list[dict]:
    """The pre-change iterrows loop, verbatim: the parity oracle."""
    bars: list[dict] = []
    if df is not None and not df.empty:
        for ts, row in df.iterrows():
            try:
                volume = row["volume"] if "volume" in row else 0
                bars.append({
                    "time": int(ts.timestamp()),
                    "open": float(row["open"]),
                    "high": float(row["high"]),
                    "low": float(row["low"]),
                    "close": float(row["close"]),
                    "volume": float(volume) if volume == volume else 0.0,
                })
            except Exception:
                continue
    return bars


def _frame(n: int = 6, tz=None) -> pd.DataFrame:
    index = pd.date_range("2026-05-07 09:15", periods=n, freq="min", tz=tz)
    rng = np.random.default_rng(7)
    base = rng.uniform(100, 200, n)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.5,
            "low": base - 1.0,
            "close": base + 0.25,
            "volume": rng.integers(1_000, 9_000, n).astype(float),
        },
        index=index,
    )


def _cases() -> dict[str, pd.DataFrame]:
    normal = _frame()
    nan_volume = _frame()
    nan_volume.loc[nan_volume.index[1], "volume"] = np.nan
    missing_volume = _frame().drop(columns=["volume"])
    bad_high = _frame()
    bad_high["high"] = bad_high["high"].astype(object)
    bad_high.loc[bad_high.index[2], "high"] = "not-a-number"
    none_close = _frame()
    none_close["close"] = none_close["close"].astype(object)
    none_close.loc[none_close.index[3], "close"] = None
    nan_open = _frame()
    nan_open.loc[nan_open.index[0], "open"] = np.nan
    string_volume = _frame()
    string_volume["volume"] = string_volume["volume"].astype(object)
    string_volume.loc[string_volume.index[4], "volume"] = "1.5e6"
    shuffled = _frame(8).sample(frac=1.0, random_state=3)
    duplicated = pd.concat([_frame(2), _frame(2)])
    empty = _frame(0)
    range_index = _frame().reset_index(drop=True)
    return {
        "normal": normal,
        "nan_volume": nan_volume,
        "missing_volume": missing_volume,
        "bad_high_row": bad_high,
        "none_close_row": none_close,
        "nan_open": nan_open,
        "string_volume": string_volume,
        "shuffled_index": shuffled,
        "duplicate_index": duplicated,
        "empty": empty,
        "range_index": range_index,
        "tz_aware": _frame(tz="Asia/Kolkata"),
    }


def _assert_same_bars(actual: list[dict], expected: list[dict]) -> None:
    assert len(actual) == len(expected)
    for got, want in zip(actual, expected):
        assert got.keys() == want.keys()
        for key, want_value in want.items():
            got_value = got[key]
            if isinstance(want_value, float) and math.isnan(want_value):
                assert isinstance(got_value, float) and math.isnan(got_value), key
            else:
                assert got_value == want_value, key
                assert type(got_value) is type(want_value), key


@pytest.mark.parametrize("case", sorted(_cases()))
def test_frame_to_bars_matches_the_iterrows_oracle(case):
    df = _cases()[case]
    _assert_same_bars(_frame_to_bars(df), _legacy_bars(df))


def test_loaders_never_call_iterrows(monkeypatch):
    df = _frame()
    expected = _legacy_bars(df)

    def _boom(*_args, **_kwargs):
        raise AssertionError("iterrows must not be used on the replay hot path")

    monkeypatch.setattr(pd.DataFrame, "iterrows", _boom)
    assert load_daily_bars("X", "2026-05-07", fetch=lambda *a, **k: df) == expected
    _NSE_1M_CACHE.clear()
    assert load_nse_1m("X", "2026-05-07", fetch=lambda *a, **k: df) == expected


def test_daily_bars_memoizes_one_conversion_per_request_identity(monkeypatch):
    df = _frame()
    fetches: list[int] = []
    conversions: list[int] = []
    real = ds._frame_to_bars

    def counting_conversion(frame):
        conversions.append(1)
        return real(frame)

    def fetch(*_args, **_kwargs):
        fetches.append(1)
        return df

    monkeypatch.setattr(ds, "_frame_to_bars", counting_conversion)

    first = load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    second = load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    # Before the memo: 2 fetches + 2 conversions. After: one of each, and the
    # same bars come back (same content, same order).
    assert first is second
    assert (len(fetches), len(conversions)) == (1, 1)

    # A different session date is a different key (date range is in the key).
    load_daily_bars("RELIANCE", "2026-05-08", fetch=fetch)
    assert (len(fetches), len(conversions)) == (2, 2)

    # Refresh invalidation: the original key converts again.
    ds.clear_replay_daily_cache()
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert (len(fetches), len(conversions)) == (3, 3)


def test_daily_bars_memo_is_bounded():
    df = _frame(2)
    fetch = lambda *_args, **_kwargs: df  # noqa: E731
    start = pd.Timestamp("2026-01-01")
    for offset in range(ds._DAILY_BARS_CACHE_MAX + 5):
        date = (start + pd.Timedelta(days=offset)).strftime("%Y-%m-%d")
        load_daily_bars("SYM", date, fetch=fetch)
    assert len(ds._DAILY_BARS_CACHE) == ds._DAILY_BARS_CACHE_MAX


@pytest.fixture
def session_clock(monkeypatch):
    """Deterministic market clock for the session-aware daily memo."""
    state = {
        "now": 1_000.0,
        "open": True,
        "today": "2026-05-07",
        "session": "2026-05-06",
    }
    monkeypatch.setattr(ds, "_monotonic", lambda: state["now"])
    monkeypatch.setattr(ds, "_market_open", lambda: state["open"])
    monkeypatch.setattr(ds, "_is_today", lambda d: str(d)[:10] == state["today"])
    monkeypatch.setattr(ds, "_last_completed_session", lambda: state["session"])
    return state


def _counting_fetch(frame):
    calls: list[int] = []

    def fetch(*_args, **_kwargs):
        calls.append(1)
        return frame

    return calls, fetch


def test_daily_bars_repeated_loads_hit_one_upstream_fetch(session_clock):
    calls, fetch = _counting_fetch(_frame())
    for _ in range(10):
        load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 1

    # Historical dates never expire: clock and session move on, still one fetch.
    for _ in range(10):
        load_daily_bars("RELIANCE", "2020-01-02", fetch=fetch)
    session_clock["now"] += 10_000
    session_clock["session"] = "2026-06-01"
    load_daily_bars("RELIANCE", "2020-01-02", fetch=fetch)
    assert len(calls) == 2


def test_daily_bars_today_refreshes_after_ttl_while_market_open(session_clock):
    calls, fetch = _counting_fetch(_frame())
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 1

    session_clock["now"] += ds._DAILY_BARS_TODAY_TTL_SECONDS + 1
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 2


def test_daily_bars_today_pinned_to_completed_session_when_closed(session_clock):
    session_clock["open"] = False
    calls, fetch = _counting_fetch(_frame())
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 1

    # While closed the clock is irrelevant; only the completed session expires.
    session_clock["now"] += 10_000
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 1

    session_clock["session"] = "2026-05-07"  # today's close completed
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 2
    load_daily_bars("RELIANCE", "2026-05-07", fetch=fetch)
    assert len(calls) == 2


def test_nse_1m_memo_is_bounded(monkeypatch):
    monkeypatch.setattr(ds, "_NSE_1M_CACHE_MAX", 3)
    df = _frame(2)
    calls: dict[str, int] = {}

    def fetch(symbol, *_args, **_kwargs):
        calls[symbol] = calls.get(symbol, 0) + 1
        return df

    for symbol in ("AAA", "BBB", "CCC"):
        load_nse_1m(symbol, "2026-05-07", fetch=fetch)
    assert len(_NSE_1M_CACHE) == 3

    # A hit refreshes recency: AAA becomes newest, BBB is now the coldest.
    load_nse_1m("AAA", "2026-05-07", fetch=fetch)
    load_nse_1m("DDD", "2026-05-07", fetch=fetch)
    assert len(_NSE_1M_CACHE) == 3

    # Recent keys still hit...
    load_nse_1m("AAA", "2026-05-07", fetch=fetch)
    load_nse_1m("CCC", "2026-05-07", fetch=fetch)
    assert (calls["AAA"], calls["CCC"]) == (1, 1)

    # ...while the evicted oldest key refetches.
    load_nse_1m("BBB", "2026-05-07", fetch=fetch)
    assert calls["BBB"] == 2


