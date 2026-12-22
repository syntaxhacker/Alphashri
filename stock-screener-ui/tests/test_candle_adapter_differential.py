"""Randomized differential parity for the optimized candle adapters.

For every generated ``CandleData`` frame a frozen ORACLE copy of the
pre-optimization adapter is run against the working-tree adapter. Both sides
must return byte-identical trade records (every field, exact floats,
NaN == NaN) or raise the same exception type with the same message.

The oracles live in ``tests/fixtures/candle_adapter_oracle/`` and are frozen
copies of the adapters as of commit
``9502d52370e5bfe8d3e96bd35db16328cb2d6677`` (2026-12-22), taken from
``backtest/adapters/{orb,sr_breakout,smc,week52_target,week52_chaser}.py``.
They are NOT production code and must never be updated to match new
behaviour -- that would turn this test into a tautology. There is no git
dependency at test time.

Frames are seeded and deterministic: empty, single bar, tiny frames, shuffled
(unsorted) indexes, zero volume, NaN volume, constant prices, extreme scales,
duplicate timestamps, mixed stress and IST-aware multi-session trending /
choppy frames. The adapters covered are the ones optimized in this lane:
ORB, SR-breakout, SMC, 52W-target, 52W-chaser.
"""

import functools
import math
import types
import zlib
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from backtest.adapters.orb import OrbCandleAdapter
from backtest.adapters.pattern_trade import PatternTradeCandleAdapter
from backtest.adapters.smc import SmcCandleAdapter
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
from backtest.adapters.week52_chaser import Week52ChaserCandleAdapter
from backtest.adapters.week52_target import Week52TargetCandleAdapter
from backtest.candle_engine import CandleData

pytestmark = pytest.mark.unit

ORACLE_DIR = Path(__file__).resolve().parent / "fixtures" / "candle_adapter_oracle"
ORACLE_SHA = "9502d52370e5bfe8d3e96bd35db16328cb2d6677"

# adapter id -> (repo-relative source, class name, params)
ADAPTERS = {
    "orb": (
        "backtest/adapters/orb.py",
        "OrbCandleAdapter",
        {
            "or_minutes": 15,
            "sl_pct": 1.0,
            "take_profit_pct": 1.2,
            "trade_size": 100,
            "enable_shorts": True,
            "cooldown_bars": 3,
            "breakout_buffer_pct": 0.3,
        },
    ),
    "sr_breakout": (
        "backtest/adapters/sr_breakout.py",
        "SrBreakoutCandleAdapter",
        {
            "pivot_type": "classic",
            "breakout_buffer_pct": 0.1,
            "sl_pct": 0.5,
            "tp_pct": 1.5,
            "trade_size": 100,
            "enable_shorts": True,
            "cooldown_bars": 3,
        },
    ),
    "smc": ("backtest/adapters/smc.py", "SmcCandleAdapter", {}),
    "week52_target": (
        "backtest/adapters/week52_target.py",
        "Week52TargetCandleAdapter",
        {},
    ),
    "week52_chaser": (
        "backtest/adapters/week52_chaser.py",
        "Week52ChaserCandleAdapter",
        {},
    ),
}

WORKING_ADAPTERS = {
    "orb": OrbCandleAdapter,
    "sr_breakout": SrBreakoutCandleAdapter,
    "smc": SmcCandleAdapter,
    "week52_target": Week52TargetCandleAdapter,
    "week52_chaser": Week52ChaserCandleAdapter,
}

# frame id -> _frame() kwargs
FRAME_CASES = {
    "empty": {"n": 0},
    "single_bar": {"n": 1},
    "tiny": {"n": 5},
    "small": {"n": 40},
    "medium": {"n": 300},
    "shuffled_index": {"n": 120, "order": "shuffled"},
    "zero_volume": {"n": 80, "volume_mode": "zero"},
    "nan_volume": {"n": 80, "volume_mode": "nan"},
    "constant_prices": {"n": 80, "constant": True},
    "extreme_large": {"n": 80, "scale": 1e9},
    "extreme_tiny": {"n": 80, "scale": 1e-3},
    "duplicate_timestamps": {"n": 60, "dup": True},
    "shuffled_dup_nan_vol": {
        "n": 90,
        "order": "shuffled",
        "dup": True,
        "volume_mode": "nan",
    },
    # Multi-session frames with a drift so entries/exits actually fire
    # (single-session random walks leave ORB/SR flat with zero trades).
    # IST-aware so the 09:15-15:30 market windows are real.
    "trending_sessions": {"n": 90, "sessions": 6, "drift": 0.3, "tz": "Asia/Kolkata"},
    "down_trending_sessions": {"n": 90, "sessions": 6, "drift": -0.3, "tz": "Asia/Kolkata"},
    "choppy_sessions": {"n": 60, "sessions": 8, "drift": 0.0, "tz": "Asia/Kolkata"},
    # NaN highs: pandas rolling().max() skips NaN while the legacy deque did
    # not, so this pins the exact-fallback parity of the 52W adapters.
    "nan_highs": {"n": 120, "nan_highs": True},
    "nan_highs_sessions": {
        "n": 60,
        "sessions": 4,
        "drift": 0.2,
        "tz": "Asia/Kolkata",
        "nan_highs": True,
    },
}


def _frame(
    seed,
    n=50,
    *,
    volume_mode="normal",
    order="sorted",
    constant=False,
    scale=1.0,
    dup=False,
    drift=0.0,
    sessions=1,
    tz=None,
    nan_highs=False,
    start="2026-01-05 09:15",
):
    rng = np.random.default_rng(seed)
    if sessions > 1 and n:
        days = pd.bdate_range(start, periods=sessions)
        idx = pd.DatetimeIndex(
            np.concatenate(
                [
                    pd.date_range(day + pd.Timedelta(hours=9, minutes=15), periods=n, freq="min")
                    for day in days
                ]
            )
        )
    else:
        idx = pd.date_range(start, periods=n, freq="min") if n else pd.DatetimeIndex([])
    if tz is not None and len(idx):
        idx = idx.tz_localize(tz)
    if dup and n >= 3:
        idx = idx.insert(2, idx[1])
    n = len(idx)
    if constant:
        close = np.full(n, 100.0 * scale)
    else:
        close = 100.0 * scale + np.cumsum(rng.normal(drift * scale, 0.5 * scale, n))
    if n:
        close = np.maximum(close, 1e-6 * scale)
    open_ = close + rng.normal(0, 0.1 * scale, n)
    high = np.maximum(open_, close) + np.abs(rng.normal(0, 0.2 * scale, n))
    if nan_highs and n:
        high[::7] = np.nan
    low = np.minimum(open_, close) - np.abs(rng.normal(0, 0.2 * scale, n))
    low = np.maximum(low, 1e-9 * scale)
    if volume_mode == "zero":
        volume = np.zeros(n)
    elif volume_mode == "nan":
        volume = rng.integers(100, 1000, n).astype(float)
        volume[::3] = np.nan
    else:
        volume = rng.integers(100, 1000, n).astype(float)
    df = pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=idx,
    )
    if order == "shuffled":
        df = df.sample(frac=1.0, random_state=seed)
    return df


def _case_seed(name: str) -> int:
    # crc32, not hash(): str hashes are randomized per process.
    return zlib.crc32(name.encode("utf-8"))


@functools.lru_cache(maxsize=None)
def _load_oracle_adapter(adapter_id: str):
    """Exec the frozen oracle copy of an adapter module and return it."""
    oracle_path = ORACLE_DIR / f"{adapter_id}_oracle.py"
    if not oracle_path.exists():
        # A missing oracle means the guard silently stops guarding -- fail,
        # never skip.
        pytest.fail(f"frozen oracle missing: {oracle_path}", pytrace=False)
    src = oracle_path.read_text(encoding="utf-8")
    mod = types.ModuleType(f"oracle_{adapter_id}")
    mod.__dict__["__package__"] = "backtest.adapters"
    mod.__dict__["__name__"] = mod.__name__
    # Some adapters register themselves at import time. Exec a frozen oracle
    # must not leave its instance in the live registry for later tests.
    from backtest.adapters import _REGISTRY

    saved_registry = dict(_REGISTRY)
    try:
        exec(compile(src, str(oracle_path), "exec"), mod.__dict__)
    finally:
        _REGISTRY.clear()
        _REGISTRY.update(saved_registry)
    return mod


def _run(fn):
    try:
        return ("ok", fn())
    except Exception as exc:  # differential: compare exception identity too
        return ("exc", type(exc), str(exc))


def _deep_equal(a, b, path):
    if isinstance(a, dict) and isinstance(b, dict):
        assert set(a) == set(b), f"{path}: keys {sorted(a)} != {sorted(b)}"
        for key in a:
            _deep_equal(a[key], b[key], f"{path}.{key}")
    elif isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        assert type(a) is type(b), f"{path}: {type(a)} != {type(b)}"
        assert len(a) == len(b), f"{path}: len {len(a)} != {len(b)}"
        for i, (x, y) in enumerate(zip(a, b)):
            _deep_equal(x, y, f"{path}[{i}]")
    elif isinstance(a, float) and isinstance(b, float):
        same = a == b or (math.isnan(a) and math.isnan(b))
        assert same, f"{path}: {a!r} != {b!r}"
    else:
        assert type(a) is type(b) and a == b, f"{path}: {a!r} != {b!r}"


def _assert_same_outcome(old, new, label):
    """Trade records field-by-field, or the same exception type and message."""
    assert old[0] == new[0], f"{label}: outcome {old[0]} vs {new[0]}: {old!r} vs {new!r}"
    if old[0] == "exc":
        assert old[1] is new[1], f"{label}: {old[1]} vs {new[1]}"
        assert old[2] == new[2], f"{label}: {old[2]!r} vs {new[2]!r}"
    else:
        _deep_equal(old[1], new[1], label)


def _lines_as_records(outcome):
    """Trendline objects -> plain dicts so _deep_equal compares every field."""
    if outcome[0] != "ok":
        return outcome
    return (
        "ok",
        [
            {
                "kind": line.kind,
                "p1_idx": line.p1_idx,
                "p1_price": line.p1_price,
                "p2_idx": line.p2_idx,
                "p2_price": line.p2_price,
                "slope": line.slope,
                "touches": list(line.touches),
            }
            for line in outcome[1]
        ],
    )


@pytest.mark.parametrize("frame_id", sorted(FRAME_CASES))
@pytest.mark.parametrize("adapter_id", sorted(ADAPTERS))
def test_adapter_matches_frozen_oracle_on_randomized_frames(adapter_id, frame_id):
    _relpath, class_name, params = ADAPTERS[adapter_id]
    frame = _frame(_case_seed(f"{adapter_id}:{frame_id}"), **FRAME_CASES[frame_id])
    candles = CandleData.from_frame(frame)

    oracle_cls = getattr(_load_oracle_adapter(adapter_id), class_name)
    working_cls = WORKING_ADAPTERS[adapter_id]

    old = _run(lambda: oracle_cls().run_on_candles(candles, dict(params), "TEST"))
    new = _run(lambda: working_cls().run_on_candles(candles, dict(params), "TEST"))
    _assert_same_outcome(old, new, f"{adapter_id}/{frame_id}")


@pytest.mark.parametrize("seed", range(8))
@pytest.mark.parametrize("kind,descending", [("resistance", True), ("support", False)])
def test_lines_for_kind_matches_frozen_oracle(kind, descending, seed):
    """Differential guard for the trendline pair loop (O(pairs) envelope scan)."""
    from backtest.trendline_fvg import _lines_for_kind

    rng = np.random.default_rng(10_000 + seed)
    n_bars = int(rng.integers(30, 150))
    clear = np.abs(rng.normal(100.0, 6.0, n_bars)) + 1.0
    if seed % 2 == 1:
        # Non-finite envelope values: the incremental slope bound cannot
        # summarise them (Python max/min keep the old bound on NaN), so the
        # implementation must defer to the exact scan. Half the seeds carry
        # them so a regression here fails loudly.
        clear[rng.choice(n_bars, size=max(2, n_bars // 10), replace=False)] = np.nan
    atr = np.abs(rng.normal(1.0, 0.3, n_bars)) + 0.05
    n_piv = int(rng.integers(4, min(30, n_bars)))
    pidx = np.sort(rng.choice(n_bars, size=n_piv, replace=False))
    drift = -0.8 if descending else 0.8
    pprice = clear[pidx] + rng.normal(0, 2.0, n_piv) + drift * np.arange(n_piv)
    pivots = [(int(i), float(p)) for i, p in zip(pidx, pprice)]
    kwargs = dict(
        kind=kind,
        descending=descending,
        clear=clear,
        atr=atr,
        needed=2,
        max_span_bars=None if seed % 3 == 0 else 60,
        tol_atr=0.35,
    )

    oracle_fn = _load_oracle_adapter("trendline_lines_for_kind")._lines_for_kind

    old = _lines_as_records(_run(lambda: oracle_fn(pivots, **kwargs)))
    new = _lines_as_records(_run(lambda: _lines_for_kind(pivots, **kwargs)))
    _assert_same_outcome(old, new, f"lines_for_kind/{kind}/{seed}")


@pytest.mark.parametrize("kind,descending", [("resistance", True), ("support", False)])
def test_lines_for_kind_nan_clear_forces_exact_scan(kind, descending):
    """A NaN clear bar must reject exactly like the oracle's ``np.all`` scan.

    p1 sits at bar 0 and p2 at bar 1, so the candidate reaches the prefix
    check with a one-bar window whose only ratio is NaN. A stale incremental
    bound (Python max/min keep the old bound on NaN) would wrongly accept it;
    the exact scan rejects because ``NaN <= line`` is False.
    """
    from backtest.trendline_fvg import _lines_for_kind

    p2_price = 99.0 if descending else 101.0
    pivots = [(0, 100.0), (1, p2_price)]
    clear = np.array([100.0, np.nan, 100.0])
    kwargs = dict(
        kind=kind,
        descending=descending,
        clear=clear,
        atr=np.ones(3),
        needed=2,
        max_span_bars=None,
        tol_atr=0.5,
    )
    oracle_fn = _load_oracle_adapter("trendline_lines_for_kind")._lines_for_kind
    old = _lines_as_records(_run(lambda: oracle_fn(pivots, **kwargs)))
    new = _lines_as_records(_run(lambda: _lines_for_kind(pivots, **kwargs)))
    assert old == ("ok", []), old  # the exact scan rejects the NaN bar
    _assert_same_outcome(old, new, f"lines_for_kind/nan-clear/{kind}")


def test_oracle_files_carry_frozen_provenance():
    """The oracle copies stay marked as frozen pre-change code."""
    for adapter_id, (relpath, _class_name, _params) in ADAPTERS.items():
        text = (ORACLE_DIR / f"{adapter_id}_oracle.py").read_text(encoding="utf-8")
        assert "FROZEN ORACLE" in text, adapter_id
        assert relpath in text, adapter_id
        assert ORACLE_SHA in text, adapter_id


def test_comparator_detects_corrupted_trades():
    """Negative control: the exact comparator must reject any divergence."""
    good = ("ok", [{"net_pnl": 1.0, "exit_reason": "TP"}])
    corrupted = [
        ("ok", [{"net_pnl": 2.0, "exit_reason": "TP"}]),  # changed value
        ("ok", [{"net_pnl": 1, "exit_reason": "TP"}]),  # changed type
        ("ok", [{"net_pnl": 1.0}]),  # dropped field
        ("exc", ValueError, "boom"),  # wrong outcome kind
    ]
    for bad in corrupted:
        with pytest.raises(AssertionError):
            _assert_same_outcome(good, bad, "control")
    # NaN records compare equal, floats stay exact.
    _assert_same_outcome(
        ("ok", [{"x": float("nan"), "y": 0.1 + 0.2}]),
        ("ok", [{"x": float("nan"), "y": 0.30000000000000004}]),
        "nan-control",
    )


# Seeded daily walk with enough pattern turnover for >10 real trades. Kept in
# code (not a data file) so the fixture is one deterministic expression.
PATTERN_TRADE_FIXTURE = {
    "pattern_id": "bullish_engulfing",
    "side": "auto",
    "signal_status": "any",
    "holding_bars": 1,
    "trade_size": 100,
}


def _pattern_trade_frame(n: int = 2000, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    close = 100 + np.cumsum(rng.normal(0, 1.0, n))
    open_ = close + rng.normal(0, 0.8, n)
    high = np.maximum(open_, close) + np.abs(rng.normal(0, 0.6, n))
    low = np.minimum(open_, close) - np.abs(rng.normal(0, 0.6, n))
    index = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": np.full(n, 1e5)},
        index=index,
    )


def test_pattern_trade_matches_frozen_oracle_on_trade_fixture():
    """Full trade records through the real detectors stay bit-identical.

    The fixture yields more than ten entries, so the per-bar history slice,
    rule state machine and exit walk are all exercised (a 0-trade frame would
    make the comparison vacuous).
    """
    oracle_path = ORACLE_DIR / "pattern_trade_oracle.py"
    text = oracle_path.read_text(encoding="utf-8")
    assert "FROZEN ORACLE" in text
    assert "backtest/adapters/pattern_trade.py" in text

    frame = _pattern_trade_frame()
    oracle = _load_oracle_adapter("pattern_trade")
    # Exec'ing the frozen copy registers itself at import; the loader must put
    # the live adapter back so later tests keep the production registry.
    from backtest.adapters import get_adapter

    assert type(get_adapter("pattern_trade")).__module__ == "backtest.adapters.pattern_trade"

    old = _run(lambda: oracle.simulate_pattern_trades(frame, dict(PATTERN_TRADE_FIXTURE), "TEST"))
    new = _run(
        lambda: PatternTradeCandleAdapter().run_on_candles(
            CandleData.from_frame(frame), dict(PATTERN_TRADE_FIXTURE), "TEST"
        )
    )
    _assert_same_outcome(old, new, "pattern_trade/fixture")
    assert old[0] == "ok" and len(old[1]) > 10, old if old[0] != "ok" else len(old[1])
