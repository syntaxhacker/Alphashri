"""End-to-end W/M backtest on the committed MNQ 5m data.

No network: the MNQ 5m frame is the committed report artifact and the shared
local W/M scanner (``chart_patterns.local_wm.scan_local_wm``) runs on it
in-process.  The scan is deterministic, so it runs once per module and each
simulation replays the same records; one test also injects scanner-shaped
records built from the committed charted events to pin the
``detect_local_wm_signal`` seam.
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd
import pytest

import config
import backtest.adapters.pattern_trade as pt
import backtest.strategies.pattern_trade as wrapper
from backtest.adapters import validate_trades
from chart_patterns.features import normalize_ohlcv

SYMBOL = "MNQ=F"
REPORTS_DIR = Path(__file__).resolve().parents[1] / "reports" / "MNQ_W_PATTERN"
FRAME_CSV = REPORTS_DIR / "data" / "MNQ_5m_UTC.csv"
EVENTS_CSV = REPORTS_DIR / "events.csv"

# reports/ is tracked test data, but it is not checked out in every worktree
# (sparse checkout) and may be absent locally. Skip, never fail, when the
# committed MNQ artifacts are missing.
pytestmark = [
    pytest.mark.unit,
    pytest.mark.skipif(
        not FRAME_CSV.exists() or not EVENTS_CSV.exists(),
        reason="MNQ report artifacts not checked out (reports/ is optional test data)",
    ),
]

# variant -> (pattern id, run side)
VARIANTS = {
    "W": ("w_pattern", "long"),
    "Inverse W": ("inverse_w", "short"),
}
BRACKET_EXIT_REASONS = {"SL", "TP", "MAX_HOLDING", "EOD"}
HOLD_EXIT_REASONS = {"MAX_HOLDING", "EOD"}
# Every run's combo holds both rules, so either variant may arm the entry.
COMBO_PATTERN_IDS = tuple(pattern_id for pattern_id, _side in VARIANTS.values())

# Exactly the policy the adapter applies to the shared scanner.
_SCAN_KWARGS = dict(
    min_span=4,
    include_gates=True,
    neckline_tol="auto",
    conf_delay_grace=2,
    outer_pct_max=0.35,
)


@pytest.fixture(scope="module")
def mnq_frame() -> pd.DataFrame:
    raw = pd.read_csv(FRAME_CSV)
    raw["datetime"] = pd.to_datetime(raw["datetime"], utc=True)
    raw = raw.set_index("datetime")
    raw.columns = [str(col).lower() for col in raw.columns]
    frame = normalize_ohlcv(raw)
    assert frame is not None and not frame.empty
    return frame


@pytest.fixture(scope="module")
def local_scan(mnq_frame) -> list:
    """The real shared scanner output for the committed MNQ 5m frame."""
    from chart_patterns import local_wm

    records = local_wm.scan_local_wm(mnq_frame, "5m", **_SCAN_KWARGS)
    assert records
    return records


@pytest.fixture(autouse=True)
def _reuse_local_scan(monkeypatch, local_scan):
    """Replay the one real scan so each simulation does not rescan the frame."""
    from chart_patterns import local_wm

    calls = []

    def cached_scan(*args, **kwargs):
        calls.append({"args": args, "kwargs": kwargs})
        return local_scan

    monkeypatch.setattr(local_wm, "scan_local_wm", cached_scan)
    return calls


@pytest.fixture(scope="module")
def charted_events(mnq_frame) -> pd.DataFrame:
    events = pd.read_csv(EVENTS_CSV)
    events = events[(events["charted"]) & (events["tf"] == "5m")].copy()
    assert not events.empty
    assert set(VARIANTS) <= set(events["variant"])
    events["conf_ts"] = pd.to_datetime(events["conf_time"], utc=True)
    events["conf_idx"] = mnq_frame.index.get_indexer(pd.DatetimeIndex(events["conf_ts"]))
    assert (events["conf_idx"] >= 0).all(), "every charted event must sit on a 5m bar"
    return events


def _bracket_params(side: str) -> dict:
    return {
        "pattern_rules": [
            {"pattern_id": "w_pattern", "status": "confirmed", "min_confidence": 0},
            {"pattern_id": "inverse_w", "status": "confirmed", "min_confidence": 0},
        ],
        "match_mode": "any",
        "side": side,
        "timeframe": "5m",
        "exit_mode": "bracket",
        "rr_target": 2,
        "holding_bars": 24,
        "trade_size": 1,
    }


def _bar_position(frame: pd.DataFrame, stamp: str) -> int:
    ts = pd.Timestamp(stamp).tz_localize(config.IST).tz_convert("UTC")
    position = int(frame.index.get_indexer([ts])[0])
    assert position >= 0, f"entry time {stamp!r} is not a 5m bar"
    return position


def _confirmation_indices(records: list, pattern_id: str) -> set:
    """Confirmation bars at which ``pattern_id`` can arm an entry."""
    indices = set()
    for record in records:
        gate = record.get("chart_gate_pass")
        if gate is not None and not gate:
            continue
        if pt.detect_local_wm_signal(record, pattern_id) is None:
            continue
        indices.add(int(record.get("conf_idx", record.get("conf"))))
    return indices


def _confirmation_map(records: list) -> dict:
    """Per-pattern confirmation bars; the combo holds every rule."""
    return {
        pattern_id: _confirmation_indices(records, pattern_id)
        for pattern_id in COMBO_PATTERN_IDS
    }


def _assert_entry_after_confirmation(frame: pd.DataFrame, trade: dict, conf_by_pattern) -> None:
    """The trade fills on the bar after a confirmation bar of its own pattern."""
    entry_idx = _bar_position(frame, trade["entry_time"])
    signal_idx = entry_idx - 1
    source_ids = trade.get("matched_patterns") or [trade.get("pattern_id")]
    assert source_ids
    allowed = set()
    for pattern_id in source_ids:
        allowed |= conf_by_pattern[pattern_id]
    assert signal_idx in allowed
    assert entry_idx > signal_idx
    assert frame.index[entry_idx] > frame.index[signal_idx]


def _assert_bracket_contract(frame: pd.DataFrame, trades: list, side: str, conf_by_pattern) -> None:
    assert validate_trades(trades, context="pattern_trade") is trades
    assert trades
    for trade in trades:
        assert trade["side"] == side.upper()
        assert trade["exit_reason"] in BRACKET_EXIT_REASONS
        assert trade["rr_target"] == 2
        assert trade["risk_points"] > 0
        assert "stop_price" in trade and "target_price" in trade
        entry, stop, target = (
            trade["entry_price"],
            trade["stop_price"],
            trade["target_price"],
        )
        if side == "long":
            assert stop < entry < target
            assert abs((target - entry) - 2 * (entry - stop)) <= 1e-6
        else:
            assert target < entry < stop
            assert abs((entry - target) - 2 * (stop - entry)) <= 1e-6
        _assert_entry_after_confirmation(frame, trade, conf_by_pattern)


def test_adapter_bracket_on_real_mnq_scan(mnq_frame, local_scan):
    trades_by_variant = {}
    conf_by_pattern = _confirmation_map(local_scan)
    for variant, (pattern_id, side) in VARIANTS.items():
        params = _bracket_params(side)

        trades = pt.simulate_pattern_trades(mnq_frame, params, SYMBOL, days=None)

        _assert_bracket_contract(mnq_frame, trades, side, conf_by_pattern)
        assert any(pattern_id in trade["matched_patterns"] for trade in trades), variant
        trades_by_variant[variant] = trades

        repeated = pt.simulate_pattern_trades(mnq_frame, params, SYMBOL, days=None)
        assert repeated == trades

    assert trades_by_variant["W"]
    assert trades_by_variant["Inverse W"]


def test_no_lookahead_entries_only_after_confirmation(mnq_frame, local_scan):
    conf_by_pattern = _confirmation_map(local_scan)
    for variant, (_pattern_id, side) in VARIANTS.items():
        trades = pt.simulate_pattern_trades(
            mnq_frame, _bracket_params(side), SYMBOL, days=None
        )

        assert trades, variant
        for trade in trades:
            # Nothing may enter on or before its pattern's confirmation bar.
            _assert_entry_after_confirmation(mnq_frame, trade, conf_by_pattern)


def test_wrapper_full_path_with_committed_mnq_frame(monkeypatch, mnq_frame, _reuse_local_scan):
    import market_data.futures_data as futures_data

    calls = []

    def fake_fetch(symbol, timeframe, from_date=None, **kwargs):
        calls.append(
            {"symbol": symbol, "timeframe": timeframe, "from_date": from_date, **kwargs}
        )
        return mnq_frame

    monkeypatch.setattr(futures_data, "fetch_futures_frame", fake_fetch)

    out = wrapper.run_single_stock_backtest((SYMBOL, _bracket_params("long"), 30))

    assert out["success"] is True, out
    assert out["trades"] > 0
    assert out["trade_list"]
    candles = out["candles"]
    assert candles["index"] and candles["close"]
    assert len(candles["index"]) == len(candles["close"])
    assert calls and calls[0]["symbol"] == SYMBOL
    assert calls[0]["timeframe"] == "5m"
    # The wrapper hands the committed frame to the real scanner, not a stub.
    assert _reuse_local_scan
    assert _reuse_local_scan[0]["args"][1] == "5m"


def test_hold_mode_on_real_mnq_scan_has_no_bracket_fields(mnq_frame):
    params = _bracket_params("long")
    params.update({"exit_mode": "hold", "holding_bars": 3})

    trades = pt.simulate_pattern_trades(mnq_frame, params, SYMBOL, days=None)

    assert validate_trades(trades, context="pattern_trade") is trades
    assert trades
    for trade in trades:
        assert "stop_price" not in trade
        assert "target_price" not in trade
        assert "risk_points" not in trade
        assert "rr_target" not in trade
        assert trade["exit_reason"] in HOLD_EXIT_REASONS


def _records_from_events(events: pd.DataFrame) -> list:
    """Scanner-shaped records from the committed charted events."""
    records = []
    for _, event in events.iterrows():
        records.append(
            {
                "variant": str(event["variant"]),
                "tf": "5m",
                "conf_idx": int(event["conf_idx"]),
                "conf_time": str(event["conf_time"]),
                "conf_close": float(event["conf_close"]),
                "neck": float(event["neck"]),
                "b2_price": float(event["b2_price"]),
                "L_time": str(event["L_time"]),
                "b1_time": str(event["b1_time"]),
                "b1_price": float(event["b1_price"]),
                "p_time": str(event["p_time"]),
                "p_price": float(event["p_price"]),
                "b2_time": str(event["b2_time"]),
                "quality_score": float(event["quality_score"]),
                "quality_grade": event["quality_grade"],
                "span_bars": int(event["span_bars"]),
                "chart_gate_pass": True,
            }
        )
    return records


def test_injected_local_seam_records_from_charted_events(monkeypatch, mnq_frame, charted_events):
    """The seam still accepts injected records built from the charted events."""
    from chart_patterns import local_wm

    records = _records_from_events(charted_events)
    monkeypatch.setattr(local_wm, "scan_local_wm", lambda *args, **kwargs: records)

    trades_by_variant = {}
    conf_by_pattern = {
        pattern_id: {
            int(event["conf_idx"])
            for _, event in charted_events[charted_events["variant"] == variant].iterrows()
        }
        for variant, (pattern_id, _side) in VARIANTS.items()
    }
    for variant, (_pattern_id, side) in VARIANTS.items():
        trades = pt.simulate_pattern_trades(
            mnq_frame, _bracket_params(side), SYMBOL, days=None
        )

        _assert_bracket_contract(mnq_frame, trades, side, conf_by_pattern)
        trades_by_variant[variant] = trades

    assert trades_by_variant["W"]
    assert trades_by_variant["Inverse W"]
