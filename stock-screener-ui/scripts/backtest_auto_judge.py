#!/usr/bin/env python3
"""Automatic per-symbol backtest judgment (AGENTS.md Testing §).

Aggregate win rate / PF / net P&L hide regime misfits (e.g. a long-only strategy
taking repeated LONGs in a structural bear market). This script runs a backtest
through the live API, then judges EVERY symbol with causal features computed only
from bars <= entry index, and prints a FIT / WATCH / AVOID verdict per symbol.

Usage:
    python scripts/backtest_auto_judge.py --strategy ema_cross_daily \
        --symbols-file /workspaces/test-rag/.agent-artifacts/pr873-qa/nifty50.json \
        --days 2190 --params '{...}' --csv /workspaces/test-rag/.agent-artifacts/pr873-qa/judge.csv
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from pathlib import Path

import pandas as pd
import requests


def _ema(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if len(values) < period or period <= 0:
        return out
    seed = sum(values[:period]) / period
    out[period - 1] = seed
    k = 2.0 / (period + 1.0)
    for i in range(period, len(values)):
        seed = values[i] * k + seed * (1.0 - k)
        out[i] = seed
    return out


def causal_features_at(candles: list[dict], idx: int) -> dict:
    """All features use ONLY candles[0..idx] (strictly no look-ahead)."""
    window = candles[: idx + 1]
    closes = [float(c["close"]) for c in window]
    volumes = [float(c.get("volume") or 0.0) for c in window]
    close = closes[-1]
    ema50 = _ema(closes, 50)[-1]
    ema200 = _ema(closes, 200)[-1]
    ema200_prev = _ema(closes[:-20], 200)[-1] if len(closes) > 220 else None
    ema20 = _ema(closes, 20)[-1]
    ema20_prev = _ema(closes[:-10], 20)[-1] if len(closes) > 30 else None

    n = min(50, len(closes) - 1)
    eff = 0.0
    if n >= 10:
        denom = sum(abs(closes[i] - closes[i - 1]) for i in range(len(closes) - n, len(closes)))
        eff = abs(close - closes[-1 - n]) / denom if denom > 0 else 0.0
    elif len(closes) >= 10:
        m = len(closes) - 1
        denom = sum(abs(closes[i] - closes[i - 1]) for i in range(len(closes) - m, len(closes)))
        eff = abs(close - closes[0]) / denom if denom > 0 else 0.0

    vn = min(20, len(volumes) - 1)
    base_vol = sum(volumes[-1 - vn : -1]) / vn if vn >= 5 else 0.0
    rel_vol = (volumes[-1] / base_vol) if base_vol > 0 else None
    long_bear = (
        (ema200 is not None and ema200_prev is not None and close < ema200 and ema200 < ema200_prev)
        if len(closes) > 220 else
        (ema20 is not None and ema20_prev is not None and close < ema20 and ema20 < ema20_prev and eff < 0.35)
    )

    return {
        "close": close,
        "ema50": ema50,
        "ema200": ema200,
        "below_ema50": bool(ema50 is not None and close < ema50),
        "below_ema200": bool(ema200 is not None and close < ema200),
        "ema200_falling": bool(ema200 is not None and ema200_prev is not None and ema200 < ema200_prev),
        "long_bear_proxy": bool(long_bear),
        "efficiency_50": round(eff, 4),
        "consolidating": eff < 0.20,
        "rel_vol_20": round(rel_vol, 3) if rel_vol is not None else None,
        "bars": len(closes),
    }


def causality_probe(candles: list[dict], idx: int) -> bool:
    """Corrupt all bars after idx; features at idx must be byte-identical."""
    if not candles or idx >= len(candles) - 1:
        return True
    before = causal_features_at(candles, idx)
    mutated = [dict(c) for c in candles]
    for c in mutated[idx + 1 :]:
        c["close"] = float(c["close"]) * 2.0
        c["high"] = float(c.get("high") or c["close"]) * 2.0
        c["low"] = float(c.get("low") or c["close"]) * 2.0
    return causal_features_at(mutated, idx) == before


def pair_trades(chart: dict) -> list[dict]:
    entries: dict[int, dict] = {}
    exits: dict[int, dict] = {}
    for m in chart.get("trades") or []:
        tid = m.get("trade_id")
        inner = m.get("trade") or {}
        if m.get("type") == "entry":
            entries[tid] = {**inner, "entry_idx": m.get("candle_idx"), "entry_time": m.get("time")}
        elif m.get("type") == "exit":
            exits[tid] = {**inner, "exit_idx": m.get("candle_idx"), "exit_time": m.get("time")}
    out = []
    for tid, entry in entries.items():
        row = {**entry, **(exits.get(tid) or {})}
        if row.get("entry_price") and row.get("exit_price"):
            out.append(row)
    return out


def judge_symbol(symbol: str, chart: dict, is_short_only: bool = False) -> dict:
    candles = chart.get("candles") or []
    trades = pair_trades(chart)
    time_to_idx = {c.get("time"): i for i, c in enumerate(candles)}
    features = []
    for t in trades:
        idx = t.get("entry_idx")
        if idx is None:
            idx = time_to_idx.get(t.get("entry_time"))
        if idx is None or not isinstance(idx, int) or idx >= len(candles):
            continue
        features.append(causal_features_at(candles, idx))

    wins = [t for t in trades if (t.get("net_pnl") or 0) > 0]
    losses = [t for t in trades if (t.get("net_pnl") or 0) < 0]
    gp = sum(t.get("net_pnl") or 0 for t in wins)
    gl = -sum(t.get("net_pnl") or 0 for t in losses)
    net = gp - gl
    pf = gp / gl if gl > 0 else (float("inf") if gp > 0 else 0.0)
    wr = len(wins) / len(trades) * 100 if trades else 0.0

    cum = 0.0
    peak = 0.0
    mdd = 0.0
    for t in sorted(trades, key=lambda x: str(x.get("entry_time") or "")):
        cum += t.get("net_pnl") or 0.0
        peak = max(peak, cum)
        mdd = max(mdd, peak - cum)

    against = sum(
        1 for f in features
        if (is_short_only and not f["below_ema200"]) or (not is_short_only and f["long_bear_proxy"])
    )
    against_pct = against / len(features) * 100 if features else 0.0
    regime = "bear_structural" if against_pct >= 60 else (
        "trend_aligned" if against_pct <= 20 else "mixed"
    )
    if net < 0 and against_pct >= 50:
        verdict = "AVOID"
    elif net < 0 or not trades:
        verdict = "WATCH"
    else:
        verdict = "FIT"
    return {
        "symbol": symbol,
        "trades": len(trades),
        "wins": len(wins),
        "win_rate": round(wr, 2),
        "net_pnl": round(net, 2),
        "pf": round(pf, 3) if math.isfinite(pf) else "inf",
        "max_dd": round(mdd, 2),
        "against_regime_pct": round(against_pct, 1),
        "regime": regime,
        "consolidation_entries": sum(1 for f in features if f["consolidating"]),
        "avg_rel_vol": round(
            sum(f["rel_vol_20"] or 0 for f in features) / len(features), 3
        ) if features and any(f["rel_vol_20"] for f in features) else None,
        "verdict": verdict,
        "probe_ok": all(causality_probe(candles, f_idx) for f_idx in [trades[0].get("entry_idx") or 0] if trades) if trades else True,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://localhost:8765")
    ap.add_argument("--strategy", required=True)
    ap.add_argument("--symbols", default="")
    ap.add_argument("--symbols-file", default="")
    ap.add_argument("--days", type=int, default=2190)
    ap.add_argument("--params", default="{}")
    ap.add_argument("--csv", default="")
    args = ap.parse_args()

    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()]
    if args.symbols_file:
        symbols = json.loads(Path(args.symbols_file).read_text())
    if not symbols:
        raise SystemExit("--symbols or --symbols-file required")

    sess = requests.Session()
    login = sess.post(
        f"{args.api}/api/auth/login",
        json={"email": os.environ.get("QA_EMAIL", "qa@test.com"), "password": os.environ.get("QA_PASS", "qa123")},
        timeout=10,
    ).json()
    sess.headers["Authorization"] = f"Bearer {login['access_token']}"

    resp = sess.post(
        f"{args.api}/api/backtest/run?include_chart_data=true",
        json={"strategy": args.strategy, "symbols": symbols, "days": args.days,
              "save_to_history": False, "log_to_journal": False,
              "params": json.loads(args.params)},
        timeout=300,
    )
    if resp.status_code != 200:
        print("BACKTEST FAILED:", resp.status_code, resp.text[:400])
        return 1
    data = resp.json()
    chart_data = data.get("chart_data") or {}
    rows = [judge_symbol(sym, chart_data.get(sym) or {}) for sym in symbols if sym in chart_data]
    rows.sort(key=lambda r: r["net_pnl"])

    print(f"Strategy: {args.strategy} | symbols: {len(rows)}/{len(symbols)} | "
          f"trades: {sum(r['trades'] for r in rows)} | "
          f"net: ₹{sum(r['net_pnl'] for r in rows):,.2f} | "
          f"causality probes: {'PASS' if all(r['probe_ok'] for r in rows) else 'FAIL'}")
    print(f"Verdicts: FIT={sum(r['verdict']=='FIT' for r in rows)} "
          f"WATCH={sum(r['verdict']=='WATCH' for r in rows)} "
          f"AVOID={sum(r['verdict']=='AVOID' for r in rows)}")
    print(f"{'SYMBOL':14} {'VERDICT':7} {'N':>3} {'WR%':>6} {'NET ₹':>12} {'PF':>7} {'AGAINST%':>9} {'REGIME':16} {'CONSOL':>6} {'RELVOL':>7}")
    for r in rows:
        print(f"{r['symbol']:14} {r['verdict']:7} {r['trades']:3} {r['win_rate']:6.1f} "
              f"{r['net_pnl']:12,.2f} {str(r['pf']):>7} {r['against_regime_pct']:9.1f} "
              f"{r['regime']:16} {r['consolidation_entries']:6} {str(r['avg_rel_vol']):>7}")
    if args.csv:
        with open(args.csv, "w", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else [])
            w.writeheader()
            w.writerows(rows)
    return 0


if __name__ == "__main__":
    sys.exit(main())
