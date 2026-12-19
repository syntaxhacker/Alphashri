"""NIFTY 1D data-path + ``detect_signals`` contract test for trendline+FVG.

Data provenance
---------------
The fixture was captured from the same provider the strategy uses::

    from chart_patterns.candles import fetch_for_timeframe
    df = fetch_for_timeframe("NIFTY", "1D")   # unified Upstox-backed fetcher

on 2026-12-19 (496 rows, UTC index; first IST 2024-12-19 00:00, last IST
2026-12-18 00:00). ``NIFTY`` is the working symbol (it resolves to the
``NSE_INDEX|Nifty 50`` instrument); no ``NIFTY1``/``NIFTY 50`` alias is needed.
The frame is stored *outside* the repo at
``/workspaces/test-rag/.agent-artifacts/trendline-fvg/nifty/nifty_1D.csv``
(override with ``$TRENDLINE_FVG_NIFTY_ARTIFACT``). When the artifact is absent
(CI) the tests skip with a clear reason instead of opening a socket.

``backtest.trendline_fvg.detect_signals`` is being built in parallel: it is
imported lazily and the contract test skips honestly while the module is
absent, but a broken import inside it still fails.
"""
from __future__ import annotations

import os
import sys
from numbers import Integral

import pandas as pd
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

pytestmark = pytest.mark.unit

DEFAULT_ARTIFACT = (
    "/workspaces/test-rag/.agent-artifacts/trendline-fvg/nifty/nifty_1D.csv"
)
ARTIFACT_ENV = "TRENDLINE_FVG_NIFTY_ARTIFACT"
LIVE_ENV = "TRENDLINE_FVG_NIFTY_LIVE"
NIFTY_SYMBOL = "NIFTY"
NIFTY_TIMEFRAME = "1D"


# ---------------------------------------------------------------------------
# fixture loading (offline-first)
# ---------------------------------------------------------------------------
def _artifact_path() -> str:
    return os.environ.get(ARTIFACT_ENV, DEFAULT_ARTIFACT)


def _load_nifty_frame() -> pd.DataFrame:
    """Load the captured NIFTY 1D frame, or skip when it is unavailable."""
    path = _artifact_path()
    if os.path.exists(path):
        raw = pd.read_csv(path, index_col=0)
        raw.index = pd.to_datetime(raw.index, utc=True)
        return raw.sort_index()

    if os.environ.get(LIVE_ENV) == "1":
        # Explicit opt-in only: CI stays offline and deterministic.
        from chart_patterns.candles import fetch_for_timeframe

        try:
            live = fetch_for_timeframe(NIFTY_SYMBOL, NIFTY_TIMEFRAME)
        except Exception as exc:  # noqa: BLE001 - live data is best effort here
            pytest.skip(f"live NIFTY 1D fetch failed: {exc!r}")
        if live is None or live.empty:
            pytest.skip("live NIFTY 1D fetch returned no candles")
        return live

    pytest.skip(
        f"NIFTY 1D fixture not found at {path}; set ${ARTIFACT_ENV} or "
        f"${LIVE_ENV}=1 to fetch live"
    )


def _normalized() -> pd.DataFrame:
    from chart_patterns.features import normalize_ohlcv

    df = normalize_ohlcv(_load_nifty_frame())
    assert df is not None and not df.empty, "NIFTY frame normalized to empty"
    return df


def _import_detect_signals():
    try:
        from backtest.trendline_fvg import detect_signals
    except ModuleNotFoundError as exc:
        name = exc.name or ""
        if name == "backtest.trendline_fvg" or name.startswith(
            "backtest.trendline_fvg."
        ):
            pytest.skip(f"backtest.trendline_fvg not available yet: {exc}")
        raise  # a missing *dependency* of the module is a real failure
    return detect_signals


# ---------------------------------------------------------------------------
# signal field accessors: the module is new, so accept dict or attribute forms
# ---------------------------------------------------------------------------
_MISSING = object()

_ALIASES = {
    "direction": ("direction", "side"),
    "entry_idx": ("entry_idx", "entry_index", "idx"),
    "stop": ("stop", "stop_price", "stop_loss"),
    "target": ("target", "target_price", "take_profit"),
    "risk": ("risk", "risk_per_unit"),
    "entry_price": ("entry_price", "entry", "price"),
    "trendline": ("trendline", "line"),
    "p2_idx": ("p2_idx", "p2", "p2_index", "end_idx", "end_index"),
}

#: ``detect_signals``' default right-side pivot window. It is a detector
#: parameter, not a field carried on the emitted signal/trendline.
PIVOT_RIGHT = 2


def _get(obj, field: str, default=_MISSING):
    for name in _ALIASES[field]:
        if isinstance(obj, dict):
            if name in obj:
                return obj[name]
        elif hasattr(obj, name):
            return getattr(obj, name)
    if default is not _MISSING:
        return default
    raise AssertionError(
        f"{obj!r} has none of {_ALIASES[field]} (needed for {field!r})"
    )


def _trendline_field(signal, field: str, default=_MISSING):
    """Look the field up on ``signal.trendline`` first, then on the signal."""
    line = _get(signal, "trendline", default=None)
    if line is not None:
        if isinstance(line, dict):
            names = _ALIASES[field]
            for name in names:
                if name in line:
                    return line[name]
        else:
            for name in _ALIASES[field]:
                if hasattr(line, name):
                    return getattr(line, name)
    return _get(signal, field, default=default)


def _projection(signal) -> tuple:
    """Canonical, repr-independent view used for the determinism check."""
    return (
        int(_get(signal, "direction")),
        int(_get(signal, "entry_idx")),
        float(_get(signal, "stop")),
        float(_get(signal, "target")),
        float(_get(signal, "risk", default=float("nan"))),
        int(_trendline_field(signal, "p2_idx")),
    )


# ---------------------------------------------------------------------------
# tests
# ---------------------------------------------------------------------------
def test_nifty_1d_frame_is_available_and_normalizes():
    """The NIFTY data path yields a usable, normalized OHLCV frame."""
    df = _normalized()

    assert len(df) >= 100, f"expected a real NIFTY history, got {len(df)} bars"
    assert list(df.columns[:5]) == ["open", "high", "low", "close", "volume"]
    assert df.index.is_monotonic_increasing
    assert not df.index.has_duplicates
    assert df["close"].notna().all()
    assert (df[["open", "high", "low", "close"]] > 0).all().all()
    # OHLC sanity: high/low bracket open/close on every bar.
    assert (df["high"] >= df[["open", "close"]].max(axis=1)).all()
    assert (df["low"] <= df[["open", "close"]].min(axis=1)).all()

    ist = df.index.tz_convert("Asia/Kolkata")
    print(
        f"\nNIFTY {NIFTY_TIMEFRAME}: {len(df)} bars, "
        f"first IST {ist[0]}, last IST {ist[-1]}"
    )


def test_detect_signals_nifty_contract():
    """``detect_signals`` on NIFTY: shape, determinism, sides, no lookahead."""
    detect_signals = _import_detect_signals()
    df = _normalized()

    kwargs = dict(min_touches=2, side="both", max_trendline_age=180)
    signals = detect_signals(df, **kwargs)
    assert isinstance(signals, list), f"expected list, got {type(signals).__name__}"

    # Deterministic: a second identical run must produce identical signals.
    again = detect_signals(df.copy(), **kwargs)
    assert [_projection(s) for s in signals] == [_projection(s) for s in again]

    counts = {1: 0, -1: 0}
    for sig in signals:
        direction = _get(sig, "direction")
        if direction in (1, -1):
            counts[int(direction)] += 1
    # Printed before the assertions so a contract failure still reports counts.
    print(
        f"\nNIFTY {NIFTY_TIMEFRAME} signals: {len(signals)} "
        f"(long={counts[1]}, short={counts[-1]})"
    )

    for sig in signals:
        direction = _get(sig, "direction")
        assert direction in (1, -1), f"bad direction {direction!r} in {sig!r}"
        direction = int(direction)

        entry_idx = _get(sig, "entry_idx")
        assert isinstance(entry_idx, Integral) and not isinstance(entry_idx, bool)
        entry_idx = int(entry_idx)
        assert 0 <= entry_idx < len(df), f"entry_idx {entry_idx} outside frame"

        entry_price = _get(sig, "entry_price", default=None)
        if entry_price is None:
            entry_price = float(df["close"].iloc[entry_idx])
        entry_price = float(entry_price)

        stop = float(_get(sig, "stop"))
        target = float(_get(sig, "target"))
        risk = float(_get(sig, "risk", default=abs(entry_price - stop)))

        assert risk > 0, f"risk must be positive, got {risk} in {sig!r}"
        if direction == 1:  # long: stop below, target above
            assert stop < entry_price, f"long stop {stop} >= entry {entry_price}"
            assert target > entry_price, f"long target {target} <= entry {entry_price}"
        else:  # short: stop above, target below
            assert stop > entry_price, f"short stop {stop} <= entry {entry_price}"
            assert target < entry_price, f"short target {target} >= entry {entry_price}"

        # No lookahead: the signal cannot fire before its trendline is known.
        # ``right`` is the detector parameter we passed (default 2); it is not
        # stored on the signal's trendline.
        p2_idx = int(_trendline_field(sig, "p2_idx"))
        assert entry_idx >= p2_idx + PIVOT_RIGHT, (
            f"lookahead: entry_idx {entry_idx} < p2_idx {p2_idx} "
            f"+ right {PIVOT_RIGHT}"
        )
