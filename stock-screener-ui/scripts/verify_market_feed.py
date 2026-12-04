#!/usr/bin/env python3
"""Old-vs-new parity harness for the ``market_feed`` gateway.

Live mode reads the same symbol/timeframe twice — once through the legacy
``fetch_candles_for_timeframe`` call and once through ``market_feed`` — then
compares the frames, the chart payload, the LevelBook and the pattern hits.
Same-upstream reads must be exact; any tolerance is reported, never hidden.

Offline mode is a deterministic smoke test of the comparison/consumers with
synthetic frames, so CI can run the harness without credentials.

Examples::

    python scripts/verify_market_feed.py --offline
    python scripts/verify_market_feed.py --live --symbols RELIANCE,TCS
    python scripts/verify_market_feed.py --live --json /tmp/parity.json
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

DAILY_TFS = {"1D", "1W", "1M"}
DEFAULT_SYMBOLS = ["RELIANCE", "TCS", "HDFCBANK", "INFY", "SBIN"]
DEFAULT_TIMEFRAMES = ["1D", "1h"]
PRICE_TOLERANCE = 1e-12


def diff_frames(old: pd.DataFrame | None, new: pd.DataFrame | None) -> dict:
    """Return a JSON-safe exactness report for two normalized candle frames."""
    if old is None or new is None:
        return {
            "equal": old is None and new is None,
            "old_rows": 0 if old is None else int(len(old)),
            "new_rows": 0 if new is None else int(len(new)),
            "reason": "one side is None",
        }
    report: dict = {
        "equal": True,
        "old_rows": int(len(old)),
        "new_rows": int(len(new)),
        "old_columns": list(old.columns),
        "new_columns": list(new.columns),
        "index_equal": bool(old.index.equals(new.index)),
        "differences": [],
    }
    if list(old.columns) != list(new.columns):
        report["equal"] = False
        report["differences"].append("columns differ")
    if not report["index_equal"]:
        report["equal"] = False
        report["differences"].append("index differs")
    if len(old) != len(new):
        report["equal"] = False
        report["differences"].append("row count differs")

    common = [c for c in old.columns if c in new.columns]
    for column in common:
        left = pd.to_numeric(old[column], errors="coerce").to_numpy(dtype=float)
        right = pd.to_numeric(new[column], errors="coerce").to_numpy(dtype=float)
        if left.shape != right.shape:
            report["equal"] = False
            report["differences"].append(f"{column}: shape differs")
            continue
        nan_mismatch = int(np.count_nonzero(np.isnan(left) != np.isnan(right)))
        if nan_mismatch:
            report["equal"] = False
            report["differences"].append(f"{column}: {nan_mismatch} NaN mismatch")
        if not np.allclose(left, right, rtol=PRICE_TOLERANCE, atol=PRICE_TOLERANCE, equal_nan=True):
            finite = np.isfinite(left) & np.isfinite(right)
            max_delta = float(np.max(np.abs(left[finite] - right[finite]))) if finite.any() else None
            report["equal"] = False
            report["differences"].append(f"{column}: max delta {max_delta}")
    if report["index_equal"]:
        report["first_bar"] = str(old.index[0]) if len(old) else None
        report["last_bar"] = str(old.index[-1]) if len(old) else None
    return report


def _frame_as_of(frame: pd.DataFrame) -> str:
    return str(frame.index[-1])[:10]


def level_payload(symbol: str, frame: pd.DataFrame, timeframe: str) -> dict:
    """Build the production-shaped LevelBook payload from an existing frame."""
    from market_levels import build_level_book
    from market_levels.projection import project_book

    as_of = _frame_as_of(frame)
    last = frame.iloc[-1]
    spot = float(last["close"])
    ctx = {
        "week52": {
            "high": float(frame["high"].max()),
            "low": float(frame["low"].min()),
            "close": spot,
        },
        "session_hlc": {
            "high": float(last["high"]),
            "low": float(last["low"]),
            "close": spot,
            "as_of": as_of,
        },
        "vwap_config": {"basis": "daily", "window": 20},
    }
    book = build_level_book(
        symbol=symbol,
        timeframe=timeframe,
        as_of=as_of,
        candles=frame,
        pivot_hlc=ctx["session_hlc"],
        spot=spot,
        ctx=ctx,
    )
    return project_book(book, candle_count=len(frame))


def pattern_payload(symbol: str, frame: pd.DataFrame, timeframe: str) -> list[dict]:
    """Compact hit list; enough to prove detector input parity."""
    from chart_patterns import detect_patterns

    rows = []
    for hit in detect_patterns(frame, timeframe, symbol):
        rows.append(
            {
                "pattern_id": hit.pattern_id,
                "status": hit.status,
                "direction": hit.direction,
                "confidence": hit.confidence,
                "start_date": hit.start_date,
                "end_date": hit.end_date,
                "start_price": hit.start_price,
                "end_price": hit.end_price,
                "breakout_level": hit.breakout_level,
            }
        )
    return rows


def chart_payload(symbol: str, frame: pd.DataFrame, tf_minutes: int = 15) -> dict:
    from api.chart import _to_exchange_time, build_chart_payload

    # Match the route: the gateway frame is UTC, the chart contract is IST.
    return build_chart_payload(symbol, _to_exchange_time(frame), tf_minutes, 45)


def _live_window(timeframe: str) -> tuple[str, str]:
    import config

    today = datetime.now(config.IST).date()
    lookback = 365 if timeframe in DAILY_TFS else 5
    return (today - timedelta(days=lookback)).isoformat(), today.isoformat()


def run_live(symbols: list[str], timeframes: list[str]) -> dict:
    from market_data.market_data import fetch_candles_for_timeframe
    from market_feed import CandleRequest, feed, frame as feed_frame

    results = []
    for symbol in symbols:
        for timeframe in timeframes:
            from_date, to_date = _live_window(timeframe)
            daily_only = timeframe in DAILY_TFS
            try:
                new = feed.candles(
                    CandleRequest(
                        symbol=symbol,
                        timeframe=timeframe,
                        from_date=from_date,
                        to_date=to_date,
                        daily_only=daily_only,
                    )
                )
                old_frame = fetch_candles_for_timeframe(
                    symbol,
                    timeframe,
                    from_date=from_date,
                    to_date=to_date,
                    daily_backfill=not daily_only,
                )
            except Exception as exc:  # noqa: BLE001 - report, never abort the sweep
                results.append(
                    {
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "window": [from_date, to_date],
                        "error": f"{type(exc).__name__}: {exc}",
                    }
                )
                continue
            record = {
                "symbol": symbol,
                "timeframe": timeframe,
                "window": [from_date, to_date],
                "source": new.source,
                "as_of": new.as_of,
                "candles": diff_frames(old_frame, new.frame),
            }
            if record["candles"]["equal"] and new.frame is not None:
                record["levels_equal"] = level_payload(symbol, old_frame, timeframe) == level_payload(
                    symbol, new.frame, timeframe
                )
                record["patterns_equal"] = pattern_payload(
                    symbol, old_frame, timeframe
                ) == pattern_payload(symbol, new.frame, timeframe)
            results.append(record)

    if symbols:
        symbol = symbols[0]
        from_date, to_date = _live_window("1m")
        try:
            old_frame = fetch_candles_for_timeframe(
                symbol, "1m", from_date=from_date, to_date=to_date
            )
            new_frame = feed_frame(
                symbol, "1m", from_date=from_date, to_date=to_date
            )
            chart = {
                "symbol": symbol,
                "candles": diff_frames(old_frame, new_frame),
                "payload_equal": False,
            }
            if old_frame is not None and new_frame is not None:
                chart["payload_equal"] = chart_payload(
                    symbol, old_frame
                ) == chart_payload(symbol, new_frame)
            results.append({"symbol": symbol, "timeframe": "chart-15m", **chart})
        except Exception as exc:  # noqa: BLE001 - report, never abort the sweep
            results.append(
                {
                    "symbol": symbol,
                    "timeframe": "chart-15m",
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )

    failed = [
        row
        for row in results
        if row.get("error")
        or not row.get("candles", {}).get("equal", False)
        or not row.get("levels_equal", True)
        or not row.get("patterns_equal", True)
        or not row.get("payload_equal", True)
    ]
    return {"mode": "live", "ok": not failed, "failures": len(failed), "results": results}


def _synthetic_daily(bars: int = 140) -> pd.DataFrame:
    x = np.arange(bars, dtype=float)
    close = 200.0 + 0.05 * x + 1.5 * np.sin(x / 4.0)
    return pd.DataFrame(
        {
            "open": close - 0.3,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0 + x * 10.0,
        },
        index=pd.date_range("2026-06-01", periods=bars, freq="D", tz="UTC"),
    )


def _synthetic_intraday(bars: int = 240) -> pd.DataFrame:
    x = np.arange(bars, dtype=float)
    close = 100.0 + 0.02 * x + np.sin(x / 5.0)
    return pd.DataFrame(
        {
            "open": close - 0.05,
            "high": close + 0.1,
            "low": close - 0.1,
            "close": close,
            "volume": 5000.0 + x,
        },
        index=pd.date_range("2026-12-02 03:45", periods=bars, freq="min", tz="UTC"),
    )


def run_offline() -> dict:
    daily = _synthetic_daily()
    intraday = _synthetic_intraday()
    checks = {
        "frame_diff_detects_equal": diff_frames(daily, daily.copy())["equal"],
        "frame_diff_detects_change": not diff_frames(
            daily, daily.assign(close=daily["close"] + 0.01)
        )["equal"],
        "levels_deterministic": level_payload("SYNTH", daily, "1D")
        == level_payload("SYNTH", daily, "1D"),
        "patterns_deterministic": pattern_payload("SYNTH", daily, "1D")
        == pattern_payload("SYNTH", daily, "1D"),
        "chart_deterministic": chart_payload("SYNTH", intraday)
        == chart_payload("SYNTH", intraday),
    }
    return {"mode": "offline", "ok": all(checks.values()), "checks": checks}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="compare against the live provider")
    parser.add_argument("--offline", action="store_true", help="deterministic synthetic smoke test")
    parser.add_argument("--symbols", default=",".join(DEFAULT_SYMBOLS))
    parser.add_argument("--timeframes", default=",".join(DEFAULT_TIMEFRAMES))
    parser.add_argument("--json", help="write the full report to this path")
    args = parser.parse_args()

    if args.live:
        report = run_live(
            [s.strip().upper() for s in args.symbols.split(",") if s.strip()],
            [t.strip() for t in args.timeframes.split(",") if t.strip()],
        )
    else:
        report = run_offline()

    if args.json:
        Path(args.json).write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")

    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
