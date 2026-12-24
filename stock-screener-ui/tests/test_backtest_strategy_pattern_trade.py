"""Focused unit tests for the daily chart-pattern backtest strategy."""

from __future__ import annotations

from datetime import timedelta

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

from backtest.adapters import validate_trades
from backtest.adapters import pattern_trade as pt
from backtest.adapters.pattern_trade import (
    PatternTradeCandleAdapter,
    resolve_pattern_side,
    simulate_pattern_trades,
)
from backtest.candle_engine import CandleData


def _frame(n: int = 90) -> pd.DataFrame:
    """Simple deterministic daily OHLCV frame with IST-midnight timestamps."""
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="Asia/Kolkata")
    base = pd.Series(range(100, 100 + n), index=idx, dtype=float)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 2.0,
            "low": base - 2.0,
            "close": base + 1.0,
            "volume": 100_000.0,
        },
        index=idx,
    )


def _w_pattern_frame(n: int = 72, anchors=None) -> pd.DataFrame:
    """Daily W: two equal bottoms, a central peak and a neckline breakout."""
    anchors = anchors or [
        (0, 110), (5, 120), (10, 100), (25, 115), (40, 100), (55, 118), (n - 1, 121)
    ]
    close = np.interp(
        np.arange(n), [a[0] for a in anchors], [a[1] for a in anchors]
    )
    # UTC index so the candle adapter (which normalises to UTC) emits the same
    # overlay timestamps as the direct dataframe path.
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + 0.5,
            "low": close - 0.5,
            "close": close,
            "volume": 100_000.0,
        },
        index=idx,
    )


def _params(**over):
    params = {
        "pattern_id": "bear_flag",
        "side": "auto",
        "signal_status": "any",
        "holding_bars": 1,
        "stop_loss_pct": 0.0,
        "take_profit_pct": 0.0,
        "trade_size": 100,
    }
    params.update(over)
    return params


def _fake_signal(monkeypatch, by_index, *, status="forming", confidence=70.0):
    """Monkeypatch detect_pattern_signal by prefix length (bar index)."""

    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        if idx not in by_index:
            return None
        ts = norm_df.index[idx]
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        end_date = str(ts.tz_convert("Asia/Kolkata").date())
        return {
            "pattern_id": pattern_id,
            "pattern_name": "Bear Flag",
            "direction": "bearish",
            "status": status,
            "confidence": confidence,
            "start_date": "2026-02-01",
            "end_date": end_date,
            "breakout_level": 180.0,
        }

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)


def test_confirmed_signal_enters_next_session_open_and_exits_same_day_close(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70})
    trades = simulate_pattern_trades(df, _params(), "TEST", days=None)

    assert len(trades) == 1
    t = trades[0]
    assert t["side"] == "SHORT"  # bear_flag auto direction
    assert t["entry_price"] == df["open"].iloc[71]
    assert t["exit_price"] == df["close"].iloc[71]
    assert t["entry_time"] == "2026-03-13T09:15"
    assert t["exit_time"] == "2026-03-13T15:30"
    assert t["exit_reason"] == "EOD"
    assert t["quantity"] == 100
    assert t["pattern_id"] == "bear_flag"
    assert t["pattern_name"] == "Bear Flag"
    assert t["signal_date"] == "2026-03-12"
    assert t["entry_mode"] == "next_open"
    assert t["hold_duration_minutes"] == 375
    validate_trades(trades, context="pattern_trade")


def test_resolved_default_status_is_confirmed_breakout():
    assert pt.DEFAULT_PATTERN_PARAMS["signal_status"] == "confirmed"
    # _resolve_params defaults to confirmed breakout entries.
    cfg = pt._resolve_params({"pattern_id": "bear_flag"})
    assert cfg["rules"][0]["status"] == "confirmed"
    rules = pt.resolve_pattern_rules({"pattern_rules": [{"pattern_id": "bear_flag"}]})
    assert rules[0]["status"] == "confirmed"
    assert pt.resolve_pattern_rules({"pattern_id": "bear_flag,head_shoulders"}) == [
        {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 0.0},
        {"pattern_id": "head_shoulders", "status": "confirmed", "min_confidence": 0.0},
    ]


def test_persistent_signal_does_not_duplicate_entries_until_it_resets(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70, 71, 72, 74})
    trades = simulate_pattern_trades(df, _params(), "TEST", days=None)

    entries = [t["date"] for t in trades]
    assert entries == ["2026-03-13", "2026-03-17"]
    # Second trade comes from the fresh signal at bar 74 -> entry at bar 75.
    assert trades[1]["entry_price"] == df["open"].iloc[75]


def test_signal_on_last_bar_has_no_entry(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {len(df) - 1})
    assert simulate_pattern_trades(df, _params(), "TEST", days=None) == []


def test_holding_bars_exits_at_close_of_nth_session(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70})
    trades = simulate_pattern_trades(df, _params(holding_bars=3), "TEST", days=None)
    assert len(trades) == 1
    t = trades[0]
    assert t["entry_price"] == df["open"].iloc[71]
    assert t["exit_price"] == df["close"].iloc[73]
    assert t["exit_reason"] == "MAX_HOLDING"
    assert t["entry_time"] == "2026-03-13T09:15"
    assert t["exit_time"] == "2026-03-15T15:30"


def test_short_take_profit_and_stop_use_intrabar_high_low(monkeypatch):
    df = _frame()
    # Entry at bar 71 open = 171, 5% target = 162.45, 5% stop = 179.55.
    df.loc[df.index[71], "low"] = 160.0
    df.loc[df.index[71], "high"] = 172.0
    _fake_signal(monkeypatch, {70})
    tp_trades = simulate_pattern_trades(
        df, _params(take_profit_pct=5.0), "TEST", days=None
    )
    assert len(tp_trades) == 1
    assert tp_trades[0]["exit_reason"] == "TP"
    assert tp_trades[0]["exit_price"] == pytest.approx(171 * 0.95)

    df.loc[df.index[71], "high"] = 190.0
    df.loc[df.index[71], "low"] = 160.0
    sl_trades = simulate_pattern_trades(
        df, _params(stop_loss_pct=5.0, take_profit_pct=5.0), "TEST", days=None
    )
    assert len(sl_trades) == 1
    # Both levels touched on the same bar: conservative SL win.
    assert sl_trades[0]["exit_reason"] == "SL"
    assert sl_trades[0]["exit_price"] == pytest.approx(171 * 1.05)


def test_explicit_long_side_overrides_bearish_pattern(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70})
    trades = simulate_pattern_trades(df, _params(side="long"), "TEST", days=None)
    assert len(trades) == 1
    assert trades[0]["side"] == "LONG"
    # Long PnL = exit - entry (close 172 vs open 171)
    assert trades[0]["gross_pnl"] == pytest.approx(100.0)


def test_days_window_filters_entries_before_cutoff(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70})
    entry_day = df.index[71].date()
    # cutoff = today - 30d; today = entry_day + 60d -> entry inside window? no,
    # entry_day < cutoff when cutoff is 30 days before today = entry_day+30d.
    trades_after = simulate_pattern_trades(
        df, _params(), "TEST", days=60, today=entry_day
    )
    assert len(trades_after) == 1
    trades_outside = simulate_pattern_trades(
        df, _params(), "TEST", days=30, today=entry_day + timedelta(days=90)
    )
    assert trades_outside == []


def test_resolve_side_neutral_auto_requires_explicit_side():
    assert resolve_pattern_side("bear_flag", "auto") == "SHORT"
    assert resolve_pattern_side("bull_flag", "auto") == "LONG"
    assert resolve_pattern_side("bear_flag", "long") == "LONG"
    with pytest.raises(ValueError, match="no fixed direction"):
        resolve_pattern_side("rectangle", "auto")


def test_detect_pattern_signal_filters_status_and_keeps_best_confidence(monkeypatch):
    def fake_detector(df, ctx):
        return [
            {"pattern_id": "bear_flag", "status": "failed", "confidence": 99.0},
            {"pattern_id": "bear_flag", "status": "forming", "confidence": 55.0},
            {"pattern_id": "bear_flag", "status": "confirmed", "confidence": 75.0},
        ]

    monkeypatch.setattr(pt, "_detector_for", lambda pattern_id: fake_detector)
    df = _frame(20)
    confirmed = pt.detect_pattern_signal(df, "bear_flag", status_filter="confirmed")
    assert confirmed["confidence"] == 75.0
    active = pt.detect_pattern_signal(df, "bear_flag", status_filter="any")
    assert active["confidence"] == 75.0  # failed excluded even with high confidence
    forming = pt.detect_pattern_signal(df, "bear_flag", status_filter="forming")
    assert forming["confidence"] == 55.0
    assert pt.detect_pattern_signal(df, "bear_flag", status_filter="confirmed") is not None


def test_candle_adapter_matches_dataframe_simulation(monkeypatch):
    df = _frame()
    _fake_signal(monkeypatch, {70})
    direct = simulate_pattern_trades(df, _params(), "TEST", days=None)
    adapted = PatternTradeCandleAdapter().run_on_candles(
        CandleData.from_frame(df), _params(), "TEST"
    )
    assert adapted == direct


def test_w_pattern_trades_end_to_end_through_adapter(monkeypatch):
    import chart_patterns.local_wm as local_wm

    from backtest.strategies.pattern_trade import PatternTradeStrategy
    from chart_patterns.detectors.common import PATTERN_CATALOG

    assert "w_pattern" in PATTERN_CATALOG
    assert resolve_pattern_side("w_pattern", "auto") == "LONG"
    params = _params(pattern_id="w_pattern", signal_status="confirmed")
    assert PatternTradeStrategy().validate_params(params) == []

    # W/M now come from the shared local scanner; the strict W detector is
    # only the fallback when that scan fails.
    monkeypatch.setattr(
        local_wm,
        "scan_local_wm",
        lambda *a, **k: [{**_local_wm_record("W", conf_idx=60), "neck": 118.0}],
    )
    df = _w_pattern_frame()
    trades = simulate_pattern_trades(df, params, "TEST", days=None)
    assert len(trades) == 1
    trade = trades[0]
    assert trade["pattern_id"] == "w_pattern"
    assert trade["side"] == "LONG"
    assert trade["signal_status"] == "confirmed"
    assert trade["entry_mode"] == "next_open"
    assert trade["pattern_geometry"][0]["pattern_id"] == "w_pattern"
    validate_trades(trades, context="pattern_trade")

    adapted = PatternTradeCandleAdapter().run_on_candles(
        CandleData.from_frame(df), params, "TEST"
    )
    assert adapted == trades


@pytest.mark.parametrize(
    "pattern_id,anchors",
    [
        # W broke out, then closed back below the neckline: ends down.
        (
            "w_pattern",
            [(0, 110), (5, 120), (10, 100), (25, 117), (40, 100), (48, 119), (60, 109), (71, 110)],
        ),
        # Inverse W broke down, then closed back above the neckline: ends up.
        (
            "inverse_w",
            [(0, 110), (5, 100), (10, 120), (25, 103), (40, 120), (48, 101), (60, 111), (71, 110)],
        ),
    ],
)
def test_crossed_back_pattern_keeps_its_causal_confirmation(pattern_id, anchors):
    """A later cross-back must not retroactively invalidate the decision bar.

    Status is decided at ``end_pos`` (the breakout bar) from data up to that
    bar only.  The frame then closes back through the neckline, but that is
    future information: the historical hit stays ``confirmed`` and is
    identical to the one produced on the prefix ending at the decision bar.
    """
    df = _w_pattern_frame(anchors=anchors)
    assert pt.detect_pattern_signal(df, pattern_id, status_filter="forming") is None

    for status_filter in ("confirmed", "any"):
        hit = pt.detect_pattern_signal(df, pattern_id, status_filter=status_filter)
        assert hit is not None, status_filter
        assert pt._hit_value(hit, "status") == "confirmed"

        end_date = str(pt._hit_value(hit, "end_date"))
        decision_pos = int(
            df.index.get_indexer([pd.Timestamp(end_date).tz_localize(df.index.tz)])[0]
        )
        assert decision_pos >= 0
        level = float(pt._hit_value(hit, "breakout_level"))
        closes = df["close"]

        # Confirmed at the decision bar, on the correct side of the level.
        if pattern_id == "w_pattern":
            assert closes.iloc[decision_pos] > level
            crossed_back = closes.iloc[decision_pos + 1 :] < level
        else:
            assert closes.iloc[decision_pos] < level
            crossed_back = closes.iloc[decision_pos + 1 :] > level
        # The premise of this test still holds: the frame does cross back.
        assert crossed_back.any()
        cross_pos = int(crossed_back.to_numpy().argmax()) + decision_pos + 1

        # Re-running on the decision prefix -- and even on the prefix that
        # contains the cross-back bar -- reproduces the same historical hit.
        for prefix_end in (decision_pos, cross_pos):
            same = pt.detect_pattern_signal(
                df.iloc[: prefix_end + 1], pattern_id, status_filter=status_filter
            )
            assert same is not None, (status_filter, prefix_end)
            for field in ("status", "start_date", "end_date", "breakout_level"):
                assert pt._hit_value(same, field) == pt._hit_value(hit, field)


def _fake_combo(monkeypatch, hits_by_pattern, *, confidence=70.0):
    """Fake detector keyed by (pattern_id, bar index)."""

    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        if idx not in hits_by_pattern.get(pattern_id, set()):
            return None
        ts = norm_df.index[idx]
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        end_date = str(ts.tz_convert("Asia/Kolkata").date())
        return {
            "pattern_id": pattern_id,
            "pattern_name": pattern_id.replace("_", " ").title(),
            "direction": "bearish",
            "status": "confirmed",
            "confidence": confidence,
            "start_date": "2026-02-01",
            "end_date": end_date,
            "breakout_level": 180.0,
        }

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)


def _combo_params(patterns, match_mode="any", side="auto", **over):
    params = _params(
        side=side,
        match_mode=match_mode,
        pattern_rules=patterns,
    )
    params.pop("pattern_id", None)
    params.update(over)
    return params


def test_combo_any_or_fires_when_any_rule_matches(monkeypatch):
    df = _frame()
    _fake_combo(
        monkeypatch,
        {
            "bear_flag": {70},
            "head_shoulders": {72},
        },
    )
    rules = [
        {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
        {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
    ]
    trades = simulate_pattern_trades(
        df,
        _combo_params(rules, match_mode="any", side="short"),
        "TEST",
        days=None,
    )
    assert [t["date"] for t in trades] == ["2026-03-13", "2026-03-15"]
    assert trades[0]["matched_patterns"] == ["bear_flag"]
    assert trades[1]["matched_patterns"] == ["head_shoulders"]
    assert trades[0]["match_mode"] == "any"


def test_combo_all_and_requires_every_rule_on_same_bar(monkeypatch):
    df = _frame()
    _fake_combo(
        monkeypatch,
        {
            "bear_flag": {70, 72},
            "head_shoulders": {72},
        },
    )
    rules = [
        {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
        {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
    ]
    trades = simulate_pattern_trades(
        df,
        _combo_params(rules, match_mode="all", side="short"),
        "TEST",
        days=None,
    )
    assert len(trades) == 1
    assert trades[0]["date"] == "2026-03-15"
    assert trades[0]["matched_patterns"] == ["bear_flag", "head_shoulders"]
    assert trades[0]["match_mode"] == "all"


def test_combo_min_confidence_filters_low_confidence_hits(monkeypatch):
    df = _frame()
    _fake_combo(monkeypatch, {"bear_flag": {70}}, confidence=55.0)
    low_rule = [{"pattern_id": "bear_flag", "status": "any", "min_confidence": 60}]
    assert simulate_pattern_trades(
        df, _combo_params(low_rule, side="short"), "TEST", days=None
    ) == []
    high_ok_rule = [{"pattern_id": "bear_flag", "status": "any", "min_confidence": 50}]
    trades = simulate_pattern_trades(
        df, _combo_params(high_ok_rule, side="short"), "TEST", days=None
    )
    assert len(trades) == 1


def test_combo_mixed_direction_auto_requires_explicit_side():
    from backtest.strategies.pattern_trade import PatternTradeStrategy

    strategy = PatternTradeStrategy()
    rules = [
        {"pattern_id": "bull_flag", "status": "any", "min_confidence": 0},
        {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
    ]
    auto_errs = strategy.validate_params({"pattern_rules": rules, "side": "auto"})
    assert any("mixed or no fixed direction" in err for err in auto_errs)
    assert strategy.validate_params({"pattern_rules": rules, "side": "long"}) == []


def test_resolve_pattern_rules_parses_json_and_rejects_duplicates(monkeypatch):
    import json

    parsed = pt.resolve_pattern_rules(
        {
            "pattern_rules": json.dumps(
                [
                    {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 70},
                    {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
                ]
            )
        }
    )
    assert parsed == [
        {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 70},
        {"pattern_id": "head_shoulders", "status": "any", "min_confidence": 0},
    ]
    with pytest.raises(ValueError, match="duplicate pattern"):
        pt.resolve_pattern_rules(
            {"pattern_id": "bear_flag,head_shoulders,bear_flag"}
        )
    with pytest.raises(ValueError, match="valid JSON"):
        pt.resolve_pattern_rules({"pattern_rules": "{not json"})


def test_legacy_comma_separated_pattern_ids_work_as_any_combo(monkeypatch):
    df = _frame()
    _fake_combo(monkeypatch, {"bear_flag": {70}, "head_shoulders": {72}})
    trades = simulate_pattern_trades(
        df,
        _params(pattern_id="bear_flag,head_shoulders", match_mode="any", side="short"),
        "TEST",
        days=None,
    )
    assert len(trades) == 2


def _fake_breakout_detector(monkeypatch, *, statuses_by_index, level=95.0, direction="bearish", confidence=70.0):
    calls = []

    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        calls.append((idx, pattern_id, status_filter))
        if idx not in statuses_by_index:
            return None
        ts = norm_df.index[idx]
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        end_date = str(ts.tz_convert("Asia/Kolkata").date())
        status = statuses_by_index[idx]
        return {
            "pattern_id": pattern_id,
            "pattern_name": "Bear Flag",
            "direction": direction,
            "status": status,
            "quality": "strong",
            "confidence": confidence,
            "start_date": "2026-02-01",
            "end_date": end_date,
            "signal_date": end_date,
            "breakout_level": level,
            "trendlines": [[
                {"t": f"{end_date}T00:00:00+05:30", "price": level + 10},
                {"t": f"{end_date}T00:00:00+05:30", "price": level},
            ]],
        }

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)
    return calls


def test_default_confirmed_waits_for_close_beyond_breakout_then_enters_next_open(monkeypatch):
    df = _frame()
    # Forming setup at bar 70/71 (close above locked boundary 95); bar72
    # closes below 95 -> confirmed breakdown, entry at bar73 open.
    df.iloc[70, df.columns.get_loc("close")] = 100.0
    df.iloc[71, df.columns.get_loc("close")] = 99.0
    df.iloc[72, df.columns.get_loc("close")] = 94.0
    df.iloc[73, df.columns.get_loc("close")] = 96.0
    _fake_breakout_detector(
        monkeypatch, statuses_by_index={70: "forming", 71: "forming", 72: "forming", 73: "forming"}, level=95.0
    )
    trades = simulate_pattern_trades(
        df, {"pattern_id": "bear_flag", "side": "auto", "trade_size": 100}, "TEST", days=None
    )
    assert len(trades) == 1
    t = trades[0]
    assert t["side"] == "SHORT"
    assert t["signal_date"] == str(df.index[72].tz_convert("Asia/Kolkata").date())
    assert t["entry_time"] == f"{df.index[73].tz_convert('Asia/Kolkata').date().isoformat()}T09:15"
    assert t["entry_price"] == df["open"].iloc[73]
    assert t["signal_status"] == "confirmed"
    assert t["breakout_level"] == 95.0
    assert t["pattern_geometry"][0]["pattern_id"] == "bear_flag"
    assert t["pattern_geometry"][0]["status"] == "confirmed"
    validate_trades(trades, context="pattern_trade")


def test_forming_setup_without_breakout_does_not_enter(monkeypatch):
    df = _frame()
    # Close stays above boundary 95 throughout: never a confirmed breakdown.
    for idx in range(70, 76):
        df.iloc[idx, df.columns.get_loc("close")] = 100.0 + (idx - 70)
    _fake_breakout_detector(
        monkeypatch, statuses_by_index={i: "forming" for i in range(70, 76)}, level=95.0
    )
    assert simulate_pattern_trades(
        df, {"pattern_id": "bear_flag", "side": "auto", "trade_size": 100}, "TEST", days=None
    ) == []


def test_forming_and_any_status_remain_opt_in_immediate_entries(monkeypatch):
    df = _frame()
    df.iloc[70, df.columns.get_loc("close")] = 100.0
    _fake_signal(monkeypatch, {70}, status="forming")
    for status in ("forming", "any"):
        trades = simulate_pattern_trades(
            df, _params(signal_status=status), "TEST", days=None
        )
        assert len(trades) == 1, status
        assert trades[0]["date"] == "2026-03-13"


def test_confirmed_rule_ignores_forming_entry_until_later_breakout(monkeypatch):
    df = _frame()
    df.iloc[70, df.columns.get_loc("close")] = 100.0
    df.iloc[71, df.columns.get_loc("close")] = 94.0
    df.iloc[72, df.columns.get_loc("close")] = 96.0
    _fake_breakout_detector(
        monkeypatch, statuses_by_index={70: "forming", 71: "forming"}, level=95.0
    )
    trades = simulate_pattern_trades(
        df,
        _params(signal_status="confirmed"),
        "TEST",
        days=None,
    )
    assert len(trades) == 1
    assert trades[0]["date"] == str(df.index[72].tz_convert("Asia/Kolkata").date())
    assert trades[0]["signal_date"] == str(df.index[71].tz_convert("Asia/Kolkata").date())


def test_confirmed_direct_hit_still_requires_close_beyond_level(monkeypatch):
    df = _frame()
    # Confirmed status but close 171 > bearish breakout 160 -> not a breakdown.
    _fake_breakout_detector(monkeypatch, statuses_by_index={70: "confirmed"}, level=160.0)
    assert simulate_pattern_trades(
        df, {"pattern_id": "bear_flag", "side": "auto", "trade_size": 100}, "TEST", days=None
    ) == []

    df2 = _frame()
    # Close 171 < 180 -> valid bearish breakdown, entry next open.
    _fake_breakout_detector(monkeypatch, statuses_by_index={70: "confirmed"}, level=180.0)
    trades = simulate_pattern_trades(
        df2, {"pattern_id": "bear_flag", "side": "auto", "trade_size": 100}, "TEST", days=None
    )
    assert len(trades) == 1
    assert trades[0]["date"] == "2026-03-13"


def test_combo_all_confirmed_requires_both_breakouts_on_same_bar(monkeypatch):
    df = _frame()
    # bear_flag setup forms at bar70 (level 95); head_shoulders forms at bar71
    # (level 92). bar72 closes 94 -> only bear_flag breaks at bar72; bar73
    # closes 91 -> head_shoulders triggers while bear_flag stays active, so ALL
    # fires on bar73 and enters bar74 open.
    df.iloc[70, df.columns.get_loc("close")] = 100.0
    df.iloc[71, df.columns.get_loc("close")] = 98.0
    df.iloc[72, df.columns.get_loc("close")] = 94.0
    df.iloc[73, df.columns.get_loc("close")] = 91.0
    calls = []

    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        idx = len(norm_df) - 1
        calls.append((idx, pattern_id, status_filter))
        if pattern_id == "bear_flag" and idx in {70, 71, 72, 73}:
            level = 95.0
        elif pattern_id == "head_shoulders" and idx in {71, 72, 73}:
            level = 92.0
        else:
            return None
        ts = norm_df.index[idx]
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        end_date = str(ts.tz_convert("Asia/Kolkata").date())
        return {
            "pattern_id": pattern_id,
            "pattern_name": pattern_id,
            "direction": "bearish",
            "status": "forming",
            "confidence": 70.0,
            "start_date": "2026-02-01",
            "end_date": end_date,
            "breakout_level": level,
        }

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)
    rules = [
        {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 0},
        {"pattern_id": "head_shoulders", "status": "confirmed", "min_confidence": 0},
    ]
    trades = simulate_pattern_trades(
        df,
        _combo_params(rules, match_mode="all", side="short"),
        "TEST",
        days=None,
    )
    assert len(trades) == 1
    assert trades[0]["signal_date"] == str(df.index[73].tz_convert("Asia/Kolkata").date())
    assert trades[0]["date"] == str(df.index[74].tz_convert("Asia/Kolkata").date())
    assert trades[0]["matched_patterns"] == ["bear_flag", "head_shoulders"]


def test_all_pattern_pairs_validate_for_or_and_combo_modes():
    from itertools import combinations

    from backtest.strategies.pattern_trade import PatternTradeStrategy
    from chart_patterns.detectors.common import PATTERN_CATALOG

    catalog = sorted(PATTERN_CATALOG)
    strategy = PatternTradeStrategy()
    checked = 0
    for first, second in combinations(catalog, 2):
        rules = [
            {"pattern_id": first, "status": "confirmed", "min_confidence": 0},
            {"pattern_id": second, "status": "confirmed", "min_confidence": 0},
        ]
        dirs = {PATTERN_CATALOG[first][2], PATTERN_CATALOG[second][2]}
        auto_ok = dirs == {"bullish"} or dirs == {"bearish"}
        for mode in ("any", "all"):
            params = {"pattern_rules": rules, "match_mode": mode}
            # Explicit side always valid; auto valid only for unanimous fixed direction.
            assert strategy.validate_params({**params, "side": "long"}) == []
            assert strategy.validate_params({**params, "side": "short"}) == []
            auto_errors = strategy.validate_params({**params, "side": "auto"})
            assert bool(auto_errors) is (not auto_ok), (first, second, mode, auto_errors)
            resolved = pt.resolve_pattern_rules({**params, "side": "short"})
            assert [r["pattern_id"] for r in resolved] == [first, second]
            assert [r["status"] for r in resolved] == ["confirmed", "confirmed"]
        checked += 1
    assert checked == len(catalog) * (len(catalog) - 1) // 2 == 1176


def test_single_pattern_or_self_combos_validate_for_all_catalog_patterns():
    from backtest.strategies.pattern_trade import PatternTradeStrategy
    from chart_patterns.detectors.common import PATTERN_CATALOG

    strategy = PatternTradeStrategy()
    for pattern_id, (_name, _family, direction) in PATTERN_CATALOG.items():
        for mode in ("any", "all"):
            params = {
                "pattern_rules": [{"pattern_id": pattern_id, "status": "confirmed"}],
                "match_mode": mode,
                "side": "short",
            }
            assert strategy.validate_params(params) == [], (pattern_id, mode)
        auto_errors = strategy.validate_params({
            "pattern_rules": [{"pattern_id": pattern_id}],
            "side": "auto",
        })
        assert bool(auto_errors) is (direction not in ("bullish", "bearish")), pattern_id


def test_every_catalog_pattern_runs_end_to_end_with_confirmed_breakout(monkeypatch):
    import chart_patterns.local_wm as local_wm

    from backtest.strategies.pattern_trade import PatternTradeStrategy
    from chart_patterns.detectors.common import PATTERN_CATALOG

    df = _frame()
    # W/M rules read the local scanner by confirmation bar; bar 70 closes at
    # 171, so the W neck sits below and the Inverse-W neck above it.
    monkeypatch.setattr(
        local_wm,
        "scan_local_wm",
        lambda *a, **k: [
            {**_local_wm_record("W", conf_idx=70), "neck": 170.0},
            {**_local_wm_record("Inverse W", conf_idx=70), "neck": 172.0},
        ],
    )
    strategy = PatternTradeStrategy()
    for pattern_id in sorted(PATTERN_CATALOG):
        params = {"pattern_id": pattern_id, "side": "short", "holding_bars": 1, "trade_size": 100}
        assert strategy.validate_params(params) == [], pattern_id
        resolved = pt.resolve_pattern_rules(params)
        assert resolved[0]["status"] == "confirmed", pattern_id
        _fake_breakout_detector(
            monkeypatch, statuses_by_index={70: "forming"}, level=180.0, direction="bearish"
        )
        trades = simulate_pattern_trades(df, params, "TEST", days=None)
        assert len(trades) == 1, pattern_id
        assert trades[0]["pattern_id"] == pattern_id
        assert trades[0]["pattern_geometry"][0]["pattern_id"] == pattern_id
        validate_trades(trades, context="pattern_trade")


def test_chart_markers_carry_pattern_metadata_for_trade_table():
    from backtest.chart_data import format_trade_markers

    trades = [
        {
            "entry_price": 100.0,
            "exit_price": 98.0,
            "entry_time": "2026-03-13T09:15",
            "exit_time": "2026-03-13T15:30",
            "quantity": 100,
            "gross_pnl": 200.0,
            "trading_costs": 10.0,
            "net_pnl": 190.0,
            "net_pnl_pct": 1.9,
            "exit_reason": "EOD",
            "hold_duration_minutes": 375,
            "date": "2026-03-13",
            "side": "SHORT",
            "pattern_id": "bear_flag",
            "pattern_name": "Bear Flag",
            "matched_patterns": ["bear_flag", "head_shoulders"],
            "matched_pattern_names": ["Bear Flag", "Head & Shoulders"],
            "match_mode": "any",
            "signal_date": "2026-03-12",
        }
    ]
    markers = format_trade_markers(trades)
    assert len(markers) == 2
    for marker in markers:
        inner = marker["trade"]
        assert inner["pattern_id"] == "bear_flag"
        assert inner["pattern_name"] == "Bear Flag"
        assert inner["matched_patterns"] == ["bear_flag", "head_shoulders"]
        assert inner["matched_pattern_names"] == ["Bear Flag", "Head & Shoulders"]
        assert inner["match_mode"] == "any"
        assert inner["signal_date"] == "2026-03-12"


def test_long_pattern_window_fetches_extended_history(monkeypatch):
    from datetime import date, datetime

    import backtest.strategies.pattern_trade as pt_strategy
    from chart_patterns import candles as chart_candles

    calls: list[dict] = []

    def fake_fetch(symbol, timeframe, **kwargs):
        calls.append({"symbol": symbol, "timeframe": timeframe, **kwargs})
        return _frame(400)

    monkeypatch.setattr(chart_candles, "fetch_for_timeframe", fake_fetch)
    out = pt_strategy.run_single_stock_backtest(
        ("TEST", _params(signal_status="confirmed"), 730)
    )
    assert out.get("success") is True
    assert calls and calls[0]["symbol"] == "TEST"
    assert calls[0]["timeframe"] == "1D"
    from_date = calls[0].get("from_date")
    assert from_date is not None
    expected = datetime.now(pt_strategy._ist_tz()).date() - timedelta(days=730 + 365)
    assert date.fromisoformat(from_date) == expected

    calls.clear()
    monkeypatch.setattr(
        chart_candles,
        "fetch_for_timeframe",
        lambda symbol, timeframe, **kwargs: (calls.append(kwargs), _frame(90))[1],
    )
    out = pt_strategy.run_single_stock_backtest(
        ("TEST", _params(signal_status="confirmed"), 365)
    )
    assert out.get("success") is True
    assert calls and "from_date" not in calls[0]


def test_strategy_validation_and_params():
    from backtest.strategies.pattern_trade import PatternTradeStrategy

    strategy = PatternTradeStrategy()
    params = strategy.get_params()
    by_key = {p.key: p for p in params}
    assert by_key["pattern_id"].type == "select"
    assert "bear_flag" in (by_key["pattern_id"].options or [])
    assert by_key["pattern_id"].default == "bear_flag"
    assert by_key["signal_status"].default == "confirmed"
    assert strategy.validate_params({}) == []
    assert strategy.validate_params({"pattern_id": "not_a_pattern"})
    assert strategy.validate_params({"pattern_id": "rectangle", "side": "auto"})
    assert strategy.validate_params({"pattern_id": "bear_flag", "holding_bars": 0})
    assert strategy.validate_params({"pattern_id": "bear_flag", "stop_loss_pct": -1})
    assert strategy.validate_params({"pattern_id": "bear_flag", "trade_size": 0})


# ---------------------------------------------------------------------------
# bracket exits, intraday timeframes and W/M structural stops
# ---------------------------------------------------------------------------

_W_PIVOTS = [
    {"t": "2026-01-03", "price": 96.0, "kind": "low"},
    {"t": "2026-01-06", "price": 110.0, "kind": "high"},
    {"t": "2026-01-09", "price": 118.0, "kind": "low"},
]

_M_PIVOTS = [
    {"t": "2026-01-03", "price": 104.0, "kind": "high"},
    {"t": "2026-01-06", "price": 90.0, "kind": "low"},
    {"t": "2026-01-09", "price": 82.0, "kind": "high"},
]


def _hit(pattern_id="w_pattern", *, direction="bullish", stop=None, pivots=None):
    return {
        "pattern_id": pattern_id,
        "pattern_name": pattern_id.replace("_", " ").title(),
        "direction": direction,
        "status": "confirmed",
        "confidence": 80.0,
        "start_date": "2026-01-02",
        "end_date": "2026-01-11",
        "breakout_level": 100.0,
        "stop": stop,
        "pivots": list(pivots or []),
    }


def _fake_hit_at(monkeypatch, hit, *, at=60, seen=None):
    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        if seen is not None:
            seen.append(dict(ctx or {}))
        return dict(hit) if len(norm_df) - 1 == at else None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)


def _bracket_params(**over):
    return _params(exit_mode="bracket", holding_bars=20, **over)


def _m_pattern_frame(n: int = 72) -> pd.DataFrame:
    """Inverse-W mirror of ``_w_pattern_frame`` (M shape, falling prices)."""
    w = _w_pattern_frame(n=n)
    ceiling = 200.0
    return pd.DataFrame(
        {
            "open": ceiling - w["open"],
            "high": ceiling - w["low"],
            "low": ceiling - w["high"],
            "close": ceiling - w["close"],
            "volume": w["volume"],
        },
        index=w.index,
    )


def test_bracket_w_long_enters_next_open_stops_at_b2_and_takes_2r(monkeypatch):
    df = _w_pattern_frame()
    _fake_hit_at(monkeypatch, _hit(stop=None, pivots=_W_PIVOTS))

    trades = simulate_pattern_trades(df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None)

    assert len(trades) == 1
    t = trades[0]
    entry = float(df["open"].iloc[61])
    stop = 118.0
    target = entry + 2 * (entry - stop)
    assert t["side"] == "LONG"
    assert t["entry_price"] == pytest.approx(entry, abs=0.01)
    assert t["stop_price"] == stop
    assert t["sl_price"] == stop
    assert t["rr_target"] == 2.0
    assert t["risk_points"] == pytest.approx(entry - stop)
    assert t["target_price"] == pytest.approx(target)
    assert t["tp_price"] == pytest.approx(target, abs=0.01)
    assert t["exit_reason"] == "TP"
    assert t["exit_price"] == pytest.approx(target, abs=0.01)
    assert (t["target_price"] - entry) / t["risk_points"] == pytest.approx(2.0)
    validate_trades(trades, context="pattern_trade")


def test_bracket_inverse_w_short_mirrors_the_long_bracket(monkeypatch):
    df = _m_pattern_frame()
    _fake_hit_at(
        monkeypatch,
        _hit("inverse_w", direction="bearish", stop=None, pivots=_M_PIVOTS),
    )

    trades = simulate_pattern_trades(
        df, _bracket_params(pattern_id="bear_flag", side="short"), "TEST", days=None
    )

    assert len(trades) == 1
    t = trades[0]
    entry = float(df["open"].iloc[61])
    stop = 82.0
    target = entry - 2 * (stop - entry)
    assert t["side"] == "SHORT"
    assert t["entry_price"] == pytest.approx(entry, abs=0.01)
    assert t["stop_price"] == stop
    assert t["risk_points"] == pytest.approx(stop - entry)
    assert t["target_price"] == pytest.approx(target)
    assert t["exit_reason"] == "TP"
    assert t["exit_price"] == pytest.approx(target, abs=0.01)
    assert (entry - t["target_price"]) / t["risk_points"] == pytest.approx(2.0)
    validate_trades(trades, context="pattern_trade")


def test_bracket_same_bar_stop_wins_over_target(monkeypatch):
    df = _w_pattern_frame()
    _fake_hit_at(monkeypatch, _hit(stop=None, pivots=_W_PIVOTS))
    df.iloc[61, df.columns.get_loc("low")] = 117.0
    df.iloc[61, df.columns.get_loc("high")] = 121.0

    trades = simulate_pattern_trades(df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None)

    assert len(trades) == 1
    assert trades[0]["exit_reason"] == "SL"
    assert trades[0]["exit_price"] == 118.0


def test_bracket_stop_wrong_side_skips_entry(monkeypatch):
    df = _w_pattern_frame()
    _fake_hit_at(
        monkeypatch,
        _hit(
            stop=119.0,
            pivots=[
                {"t": "2026-01-06", "price": 110.0, "kind": "high"},
                {"t": "2026-01-09", "price": 119.5, "kind": "low"},
            ],
        ),
    )

    assert simulate_pattern_trades(df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None) == []


def test_bracket_uses_pivot_when_hit_stop_is_wrong_side(monkeypatch):
    df = _w_pattern_frame()
    _fake_hit_at(monkeypatch, _hit(stop=119.0, pivots=_W_PIVOTS))

    trades = simulate_pattern_trades(df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None)

    assert len(trades) == 1
    assert trades[0]["stop_price"] == 118.0


def test_bracket_prefers_a_valid_detector_stop_over_the_pivot(monkeypatch):
    df = _w_pattern_frame()
    _fake_hit_at(monkeypatch, _hit(stop=117.0, pivots=_W_PIVOTS))

    trades = simulate_pattern_trades(df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None)

    assert len(trades) == 1
    assert trades[0]["stop_price"] == 117.0


def test_combo_bracket_uses_a_matched_patterns_stop_when_best_hit_lacks_one(monkeypatch):
    """The combo enters if *any* winner can bracket, not only the top hit."""
    df = _w_pattern_frame()

    def fake(norm_df, pattern_id, *, status_filter="confirmed", symbol="", ctx=None):
        if len(norm_df) - 1 != 60:
            return None
        if pattern_id == "bear_flag":
            hit = _hit(
                "bear_flag",
                stop=None,
                pivots=[{"t": "2026-01-09", "price": 130.0, "kind": "low"}],
            )
            hit["confidence"] = 90.0
            return hit
        if pattern_id == "head_shoulders":
            hit = _hit("head_shoulders", stop=118.0, pivots=_W_PIVOTS)
            hit["confidence"] = 70.0
            return hit
        return None

    monkeypatch.setattr(pt, "detect_pattern_signal", fake)
    rules = [
        {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 0},
        {"pattern_id": "head_shoulders", "status": "confirmed", "min_confidence": 0},
    ]

    trades = simulate_pattern_trades(
        df,
        _combo_params(
            rules, match_mode="all", side="long", exit_mode="bracket", holding_bars=20
        ),
        "TEST",
        days=None,
    )

    assert len(trades) == 1
    assert trades[0]["stop_price"] == 118.0
    assert trades[0]["pattern_id"] == "bear_flag"  # display still follows best


@pytest.mark.parametrize(
    "value", [0.4, 5.1, 0.0, -1.0, "abc", float("nan"), float("inf"), True]
)
def test_rr_target_validation(value):
    with pytest.raises(ValueError, match="rr_target"):
        pt._resolve_params({"pattern_id": "bear_flag", "rr_target": value})


def test_rr_target_bounds_are_inclusive():
    assert pt._resolve_params({"pattern_id": "bear_flag", "rr_target": 0.5})["rr_target"] == 0.5
    assert pt._resolve_params({"pattern_id": "bear_flag", "rr_target": 5})["rr_target"] == 5.0


@pytest.mark.parametrize("timeframe", ["1D", "60m", "30m", "15m", "5m"])
def test_resolve_params_accepts_supported_timeframes(timeframe):
    cfg = pt._resolve_params({"pattern_id": "bear_flag", "timeframe": timeframe})
    assert cfg["timeframe"] == timeframe


def test_resolve_params_rejects_unknown_timeframe():
    with pytest.raises(ValueError, match="timeframe"):
        pt._resolve_params({"pattern_id": "bear_flag", "timeframe": "1h"})


def test_resolve_params_rejects_unknown_exit_mode():
    with pytest.raises(ValueError, match="exit_mode"):
        pt._resolve_params({"pattern_id": "bear_flag", "exit_mode": "trail"})


def test_timeframe_is_forwarded_to_detector_ctx(monkeypatch):
    df = _frame()
    seen = []
    _fake_hit_at(monkeypatch, _hit(), at=-1, seen=seen)

    simulate_pattern_trades(df, _params(timeframe="15m"), "TEST", days=None)

    assert seen
    assert {ctx.get("timeframe") for ctx in seen} == {"15m"}


def test_hold_mode_defaults_stay_unchanged(monkeypatch):
    cfg = pt._resolve_params({"pattern_id": "bear_flag"})
    assert cfg["timeframe"] == "1D"
    assert cfg["exit_mode"] == "hold"
    assert cfg["rr_target"] == 2.0

    df = _frame()
    _fake_signal(monkeypatch, {70})
    default = simulate_pattern_trades(df, _params(), "TEST", days=None)
    explicit = simulate_pattern_trades(
        df, _params(timeframe="1D", exit_mode="hold", rr_target=2.0), "TEST", days=None
    )
    assert default == explicit
    assert default[0]["exit_reason"] == "EOD"
    assert "stop_price" not in default[0]
    assert "target_price" not in default[0]


def _intraday_frame(n: int = 500, freq: str = "5min") -> pd.DataFrame:
    idx = pd.date_range("2026-01-05 09:15", periods=n, freq=freq, tz="Asia/Kolkata")
    base = pd.Series(np.linspace(100.0, 200.0, n), index=idx)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 0.5,
            "low": base - 0.5,
            "close": base + 0.25,
            "volume": 10_000.0,
        },
        index=idx,
    )


def test_intraday_frame_of_500_bars_runs_with_its_timeframe(monkeypatch):
    df = _intraday_frame(500)
    seen = []
    _fake_hit_at(
        monkeypatch,
        _hit(
            stop=None,
            pivots=[
                {"t": "t1", "price": 100.0, "kind": "low"},
                {"t": "t2", "price": 150.0, "kind": "high"},
                {"t": "t3", "price": 101.0, "kind": "low"},
            ],
        ),
        at=300,
        seen=seen,
    )

    trades = simulate_pattern_trades(
        df,
        _params(
            pattern_id="bear_flag",
            side="long",
            timeframe="5m",
            exit_mode="bracket",
            holding_bars=3,
        ),
        "TEST",
        days=None,
    )

    assert len(trades) == 1
    assert {ctx.get("timeframe") for ctx in seen} == {"5m"}
    t = trades[0]
    assert t["exit_reason"] == "MAX_HOLDING"
    assert t["entry_time"] == df.index[301].tz_convert("Asia/Kolkata").strftime("%Y-%m-%dT%H:%M")
    assert t["exit_time"] == df.index[303].tz_convert("Asia/Kolkata").strftime("%Y-%m-%dT%H:%M")


# ---------------------------------------------------------------------------
# shared local W/M scanner (strict catalog detector is too conservative)
# ---------------------------------------------------------------------------


def _local_wm_record(variant="W", *, conf_idx=60):
    is_w = variant == "W"
    return {
        "variant": variant,
        "direction": 1 if is_w else -1,
        "tf": "1D",
        "conf_idx": conf_idx,
        "conf": conf_idx,
        "conf_time": "2026-03-02 09:15:00+05:30",
        "L_time": "2026-01-20 09:15:00+05:30",
        "b1_time": "2026-02-10 09:15:00+05:30",
        "p_time": "2026-02-20 09:15:00+05:30",
        "b2_time": "2026-03-01 09:15:00+05:30",
        "R_time": "2026-03-02 09:15:00+05:30",
        "L_price": 124.0 if is_w else 76.0,
        "b1_price": 116.0 if is_w else 84.0,
        "p_price": 120.0 if is_w else 80.0,
        "b2_price": 118.0 if is_w else 82.0,
        "R_price": 124.0 if is_w else 76.0,
        "neck": 119.0 if is_w else 81.5,
        "conf_close": 119.5 if is_w else 81.0,
        "quality_score": 82,
        "quality_grade": "B",
        "span_bars": 24,
        "chart_gate_pass": True,
    }


def test_detect_local_wm_signal_normalizes_records():
    w = _local_wm_record("W")
    hit = pt.detect_local_wm_signal(w, "w_pattern")
    assert hit["pattern_id"] == "w_pattern"
    assert hit["pattern_name"] == "W Pattern"
    assert hit["direction"] == "bullish"
    assert hit["status"] == "confirmed"
    assert hit["confidence"] == 82.0
    assert hit["breakout_level"] == 119.0
    assert hit["stop"] == 118.0
    # W target: confirmation close + 2 * risk above.
    assert hit["target"] == pytest.approx(122.5)
    assert hit["start_date"] == w["L_time"]
    assert hit["end_date"] == w["conf_time"]
    assert [p["kind"] for p in hit["pivots"]] == [
        "high", "low", "high", "low", "high"
    ]
    assert [p["price"] for p in hit["pivots"]] == [
        124.0, 116.0, 120.0, 118.0, 124.0
    ]
    # The drawn neckline is the same level the breakout check uses (neck),
    # not the central pivot (which only matches within tolerance).
    assert w["p_price"] != w["neck"]
    assert hit["trendlines"] == [
        [{"t": w["b1_time"], "price": 119.0}, {"t": w["b2_time"], "price": 119.0}],
        [{"t": w["b1_time"], "price": 116.0}, {"t": w["b2_time"], "price": 118.0}],
    ]
    assert hit["trendlines"][0][0]["price"] == hit["breakout_level"]
    assert "span 24" in hit["notes"] and "quality 82" in hit["notes"]

    iw_record = _local_wm_record("Inverse W")
    iw = pt.detect_local_wm_signal(iw_record, "inverse_w")
    assert iw["direction"] == "bearish"
    # Inverse-W target: confirmation close - 2 * risk, i.e. below the
    # breakdown, never above the short entry.
    assert iw["target"] == pytest.approx(79.0)
    assert iw["target"] < iw["breakout_level"]
    assert [p["kind"] for p in iw["pivots"]] == [
        "low", "high", "low", "high", "low"
    ]
    assert iw["trendlines"] == [
        [
            {"t": "2026-02-10 09:15:00+05:30", "price": 81.5},
            {"t": "2026-03-01 09:15:00+05:30", "price": 81.5},
        ],
        [
            {"t": "2026-02-10 09:15:00+05:30", "price": 84.0},
            {"t": "2026-03-01 09:15:00+05:30", "price": 82.0},
        ],
    ]

    assert pt.detect_local_wm_signal(w, "inverse_w") is None
    assert pt.detect_local_wm_signal(None, "w_pattern") is None


def test_local_inverse_w_target_stays_below_the_breakdown():
    record = _local_wm_record("Inverse W")
    hit = pt.detect_local_wm_signal(record, "inverse_w")
    risk = abs(record["conf_close"] - record["b2_price"])

    assert hit["target"] == pytest.approx(record["conf_close"] - 2 * risk)
    assert hit["target"] < hit["breakout_level"]


def test_local_wm_target_prefers_the_scanner_value():
    record = {**_local_wm_record("Inverse W"), "target": 78.25}
    hit = pt.detect_local_wm_signal(record, "inverse_w")
    assert hit["target"] == 78.25


@pytest.mark.parametrize(
    "frame_fn,pattern_id",
    [(_w_pattern_frame, "w_pattern"), (_m_pattern_frame, "inverse_w")],
    ids=["W", "Inverse W"],
)
def test_local_wm_trade_geometry_is_drawable(monkeypatch, frame_fn, pattern_id):
    import chart_patterns.local_wm as local_wm

    variant = "W" if pattern_id == "w_pattern" else "Inverse W"
    monkeypatch.setattr(
        local_wm,
        "scan_local_wm",
        lambda *a, **k: [_local_wm_record(variant, conf_idx=60)],
    )
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    trades = simulate_pattern_trades(
        frame_fn(), _bracket_params(pattern_id=pattern_id), "TEST", days=None
    )

    assert len(trades) == 1
    geometry = trades[0]["pattern_geometry"][0]
    assert geometry["pattern_id"] == pattern_id
    assert len(geometry["pivots"]) == 5
    assert len(geometry["trendlines"]) == 2
    assert all(len(line) >= 2 for line in geometry["trendlines"])
    assert all(point.get("kind") in ("high", "low") for point in geometry["pivots"])


def test_local_wm_scan_runs_once_per_simulation(monkeypatch):
    import chart_patterns.local_wm as local_wm

    calls = []

    def fake_scan(df, tf, **kwargs):
        calls.append({"bars": len(df), "tf": tf, **kwargs})
        return []

    monkeypatch.setattr(local_wm, "scan_local_wm", fake_scan)
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    trades = simulate_pattern_trades(
        _w_pattern_frame(), _bracket_params(pattern_id="w_pattern"), "TEST", days=None
    )

    assert trades == []
    assert len(calls) == 1
    assert calls[0] == {
        "bars": 72,
        "tf": "1D",
        "min_span": 4,
        "include_gates": True,
        "neckline_tol": "auto",
        "conf_delay_grace": 2,
        "outer_pct_max": 0.35,
    }


def test_local_w_hit_at_conf_bar_creates_bracket_trade(monkeypatch):
    import chart_patterns.local_wm as local_wm

    monkeypatch.setattr(
        local_wm, "scan_local_wm", lambda *a, **k: [_local_wm_record("W", conf_idx=60)]
    )
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    trades = simulate_pattern_trades(
        _w_pattern_frame(), _bracket_params(pattern_id="w_pattern"), "TEST", days=None
    )

    assert len(trades) == 1
    t = trades[0]
    assert t["pattern_id"] == "w_pattern"
    assert t["side"] == "LONG"
    assert t["stop_price"] == 118.0
    assert t["exit_reason"] == "TP"
    # Conf on bar 60, entry on bar 61's open: no look-ahead.
    assert t["signal_date"] == "2026-03-02"
    assert t["date"] == "2026-03-03"


def test_local_inverse_w_hit_only_matches_the_inverse_w_rule(monkeypatch):
    import chart_patterns.local_wm as local_wm

    monkeypatch.setattr(
        local_wm,
        "scan_local_wm",
        lambda *a, **k: [_local_wm_record("Inverse W", conf_idx=60)],
    )
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    assert (
        simulate_pattern_trades(
            _m_pattern_frame(), _bracket_params(pattern_id="w_pattern"), "TEST", days=None
        )
        == []
    )
    trades = simulate_pattern_trades(
        _m_pattern_frame(), _bracket_params(pattern_id="inverse_w"), "TEST", days=None
    )
    assert len(trades) == 1
    assert trades[0]["side"] == "SHORT"
    assert trades[0]["stop_price"] == 82.0


def test_local_wm_active_hit_refreshes_when_a_new_instance_appears(monkeypatch):
    """A cached trigger must not leak the previous instance's geometry."""
    import chart_patterns.local_wm as local_wm

    first = {**_local_wm_record("W", conf_idx=60), "neck": 118.5}
    second = {
        **_local_wm_record("W", conf_idx=61),
        "b1_time": "2026-02-15 09:15:00+05:30",
        "p_time": "2026-02-25 09:15:00+05:30",
        "b2_time": "2026-03-02 09:15:00+05:30",
        "neck": 118.5,
    }
    inverse = {
        **_local_wm_record("Inverse W", conf_idx=61),
        "neck": 120.5,
    }
    # Bar 60 arms the W rule with instance A.  Bar 61 carries a *different* W
    # instance B and an Inverse-W hit, so the combo re-matches on bar 61.
    monkeypatch.setattr(
        local_wm, "scan_local_wm", lambda *a, **k: [first, second, inverse]
    )
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    rules = [
        {"pattern_id": "w_pattern", "status": "confirmed", "min_confidence": 0},
        {"pattern_id": "inverse_w", "status": "confirmed", "min_confidence": 0},
    ]
    trades = simulate_pattern_trades(
        _w_pattern_frame(),
        _combo_params(
            rules, match_mode="all", side="long", exit_mode="bracket", holding_bars=20
        ),
        "TEST",
        days=None,
    )

    assert len(trades) == 1
    geometry = trades[0]["pattern_geometry"]
    assert geometry[0]["pattern_id"] == "w_pattern"
    # b1 pivot comes from instance B, not the cached instance A.
    assert geometry[0]["pivots"][1]["t"] == second["b1_time"]


def test_local_wm_scan_not_called_for_non_w_patterns(monkeypatch):
    import chart_patterns.local_wm as local_wm

    calls = []
    monkeypatch.setattr(
        local_wm, "scan_local_wm", lambda *a, **k: calls.append(1) or []
    )
    _fake_signal(monkeypatch, {70})

    trades = simulate_pattern_trades(_frame(), _params(), "TEST", days=None)

    assert len(trades) == 1
    assert calls == []


def test_local_wm_scan_failure_falls_back_to_strict(monkeypatch):
    import chart_patterns.local_wm as local_wm

    def boom(*args, **kwargs):
        raise RuntimeError("scanner exploded")

    monkeypatch.setattr(local_wm, "scan_local_wm", boom)
    _fake_hit_at(monkeypatch, _hit(stop=None, pivots=_W_PIVOTS))

    trades = simulate_pattern_trades(
        _w_pattern_frame(), _bracket_params(pattern_id="w_pattern"), "TEST", days=None
    )

    assert len(trades) == 1
    assert trades[0]["stop_price"] == 118.0


def test_local_wm_records_failing_chart_gate_are_dropped(monkeypatch):
    import chart_patterns.local_wm as local_wm

    record = {**_local_wm_record("W", conf_idx=60), "chart_gate_pass": False}
    monkeypatch.setattr(local_wm, "scan_local_wm", lambda *a, **k: [record])
    monkeypatch.setattr(pt, "detect_pattern_signal", lambda *a, **k: None)

    assert (
        simulate_pattern_trades(
            _w_pattern_frame(), _bracket_params(pattern_id="w_pattern"), "TEST", days=None
        )
        == []
    )


# ---------------------------------------------------------------------------
# gap-aware stop/target fills
# ---------------------------------------------------------------------------

_LEVEL_EXIT_CASES = [
    # side, open, high, low, sl, tp, expected (reason, price)
    ("LONG", 94.0, 96.0, 93.0, 95.0, 110.0, ("SL", 94.0)),  # open gaps through SL
    ("SHORT", 106.0, 107.0, 105.0, 105.0, 90.0, ("SL", 106.0)),
    ("LONG", 111.0, 112.0, 109.0, 95.0, 110.0, ("TP", 111.0)),  # open gaps through TP
    ("SHORT", 89.0, 91.0, 88.0, 105.0, 90.0, ("TP", 89.0)),
    ("LONG", 100.0, 101.0, 94.0, 95.0, 110.0, ("SL", 95.0)),  # normal intrabar touch
    ("SHORT", 100.0, 106.0, 99.0, 105.0, 90.0, ("SL", 105.0)),
    ("LONG", 100.0, 111.0, 99.0, 95.0, 110.0, ("TP", 110.0)),
    ("SHORT", 100.0, 101.0, 89.0, 105.0, 90.0, ("TP", 90.0)),
    ("LONG", 100.0, 111.0, 94.0, 95.0, 110.0, ("SL", 95.0)),  # both: stop first
    ("SHORT", 100.0, 106.0, 89.0, 105.0, 90.0, ("SL", 105.0)),
    # Open gaps through the target: that fill happens first at the open, so a
    # later intrabar stop touch must not override it.
    ("LONG", 111.0, 112.0, 94.0, 95.0, 110.0, ("TP", 111.0)),
    ("SHORT", 89.0, 106.0, 88.0, 105.0, 90.0, ("TP", 89.0)),
]


@pytest.mark.parametrize(
    "exit_fn",
    [pt._position_exit_reason, pt._bracket_exit_reason],
    ids=["hold", "bracket"],
)
@pytest.mark.parametrize(
    "side,open_price,high,low,sl,tp,expected", _LEVEL_EXIT_CASES
)
def test_level_exits_are_gap_aware(
    exit_fn, side, open_price, high, low, sl, tp, expected
):
    assert (
        exit_fn(
            side=side,
            sl_price=sl,
            tp_price=tp,
            open_price=open_price,
            high=high,
            low=low,
            bars_held=1,
            holding_bars=5,
            is_last_bar=False,
        )
        == expected
    )


def test_time_exits_are_unchanged():
    common = dict(
        side="LONG",
        sl_price=None,
        tp_price=None,
        open_price=100.0,
        high=101.0,
        low=99.0,
    )
    assert (
        pt._position_exit_reason(
            **common, bars_held=1, holding_bars=1, is_last_bar=False
        )
        == ("EOD", None)
    )
    assert (
        pt._position_exit_reason(
            **common, bars_held=2, holding_bars=5, is_last_bar=False
        )
        == (None, None)
    )
    assert (
        pt._position_exit_reason(
            **common, bars_held=2, holding_bars=5, is_last_bar=True
        )
        == ("EOD", None)
    )
    assert (
        pt._bracket_exit_reason(
            **common, bars_held=1, holding_bars=1, is_last_bar=False
        )
        == ("MAX_HOLDING", None)
    )
    assert (
        pt._bracket_exit_reason(
            **common, bars_held=2, holding_bars=5, is_last_bar=True
        )
        == ("EOD", None)
    )


@pytest.mark.parametrize(
    "bar_open,bar_low,bar_high,expected_reason,expected_price",
    [
        (117.0, 116.0, 119.0, "SL", 117.0),  # gap below the 118 stop
        (122.0, 121.0, 123.0, "TP", 122.0),  # gap above the 120.8125 target
    ],
)
def test_bracket_long_gap_fills_at_open(
    monkeypatch, bar_open, bar_low, bar_high, expected_reason, expected_price
):
    df = _w_pattern_frame()
    _fake_hit_at(monkeypatch, _hit(stop=None, pivots=_W_PIVOTS))
    df.iloc[62, df.columns.get_loc("open")] = bar_open
    df.iloc[62, df.columns.get_loc("low")] = bar_low
    df.iloc[62, df.columns.get_loc("high")] = bar_high

    trades = simulate_pattern_trades(
        df, _bracket_params(pattern_id="bear_flag", side="long"), "TEST", days=None
    )

    assert len(trades) == 1
    assert trades[0]["exit_reason"] == expected_reason
    assert trades[0]["exit_price"] == expected_price


@pytest.mark.parametrize(
    "bar_open,bar_low,bar_high,expected_reason,expected_price",
    [
        (83.0, 82.5, 84.0, "SL", 83.0),  # gap above the 82 stop
        (78.0, 77.0, 79.0, "TP", 78.0),  # gap below the 79.1875 target
    ],
)
def test_bracket_short_gap_fills_at_open(
    monkeypatch, bar_open, bar_low, bar_high, expected_reason, expected_price
):
    df = _m_pattern_frame()
    _fake_hit_at(
        monkeypatch,
        _hit("inverse_w", direction="bearish", stop=None, pivots=_M_PIVOTS),
    )
    df.iloc[62, df.columns.get_loc("open")] = bar_open
    df.iloc[62, df.columns.get_loc("low")] = bar_low
    df.iloc[62, df.columns.get_loc("high")] = bar_high

    trades = simulate_pattern_trades(
        df, _bracket_params(pattern_id="bear_flag", side="short"), "TEST", days=None
    )

    assert len(trades) == 1
    assert trades[0]["exit_reason"] == expected_reason
    assert trades[0]["exit_price"] == expected_price
