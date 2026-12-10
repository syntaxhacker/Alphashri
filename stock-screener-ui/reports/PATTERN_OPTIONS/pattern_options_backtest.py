#!/usr/bin/env python3
"""Pattern-on-spot -> ATM-option execution backtest (read-only research).

Detectors come from ``chart_patterns.engine.detect_patterns`` and run on the
NIFTY **spot** series only (``experiments/data/nifty_hist/*.jsonl`` -> ``spot``).
The option leg is the execution vehicle: ATM CE for a bullish pattern, ATM PE
for a bearish one. The option premium is never fed to a detector.

Signal at bar t (spot close), fill at the next 1-min bar's premium (t+1), the
same convention as ``scripts/wall_replay/hist_spot.py``. Costs from
``options_paper/costs.py`` (``option_round_trip_cost``), 1 lot = 65.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from datetime import datetime, time
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts" / "wall_replay"))

from chart_patterns.engine import detect_patterns  # noqa: E402
from options_paper import costs  # noqa: E402

HIST = ROOT / "experiments" / "data" / "nifty_hist"
OUT = ROOT / "reports" / "PATTERN_OPTIONS"
LOT = 65
TRAIN_END = "2025-11-01"          # train < this, test >= this
WINDOW_BARS = 250                 # rolling detection window (tf bars)
_1M: dict[str, list] = {}
_1M_DF: pd.DataFrame | None = None
_TF_DF: dict[str, pd.DataFrame] = {}


# --------------------------------------------------------------------------- io
def all_dates() -> list[str]:
    return sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_"))


def rows_1m(date: str) -> list[dict]:
    if date not in _1M:
        p = HIST / f"{date}.jsonl"
        _1M[date] = [json.loads(l) for l in p.read_text().splitlines() if l.strip()]
    return _1M[date]


def chain_complete(date: str) -> bool:
    """Same gate as ``scripts/wall_replay/hist_batch.py:chain_complete``."""
    rs = rows_1m(date)
    if len(rs) < 50:
        return False
    r = rs[len(rs) // 2]
    spot = float(r["spot"])
    ks = sorted(float(k) for k in r["chain"])
    near = [k for k in ks if abs(k - spot) <= 300]
    if len(near) < 12:
        return False
    return max(near[i + 1] - near[i] for i in range(len(near) - 1)) <= 50


def spot_frame(dates: list[str]) -> pd.DataFrame:
    """Continuous 1-min spot OHLC (no volume in the archive -> 0)."""
    frames = []
    for d in dates:
        rs = rows_1m(d)
        frames.append(pd.DataFrame(
            {"open": [r["spot"] for r in rs], "high": [r["spot"] for r in rs],
             "low": [r["spot"] for r in rs], "close": [r["spot"] for r in rs],
             "volume": 0.0},
            index=pd.to_datetime([r["t"] for r in rs]),
        ))
    return pd.concat(frames)


def resample_session(df: pd.DataFrame, rule: str) -> pd.DataFrame:
    """Resample within each session so no bar straddles the overnight gap."""
    out = []
    for _, g in df.groupby(df.index.date):
        o = g.resample(rule, label="left", closed="left").agg(
            {"open": "first", "high": "max", "low": "min",
             "close": "last", "volume": "sum"}).dropna()
        out.append(o)
    return pd.concat(out)


# ------------------------------------------------------------------- detection
def signals_for_session(date: str, tf: str, min_conf: float) -> list[dict]:
    """Fresh breakout confirmations on the spot series, one per (pattern, level)."""
    frame = _TF_DF[tf]
    day = frame[frame.index.date == pd.Timestamp(date).date()]
    if day.empty:
        return []
    pos = frame.index.get_indexer([day.index[0]])[0]
    sigs: list[dict] = []
    seen: set[tuple] = set()
    for j in range(len(day)):
        end = pos + j + 1
        if end < 70:
            continue
        win = frame.iloc[max(0, end - WINDOW_BARS): end]
        last_ts = win.index[-1]
        if last_ts.time() > time(14, 45):
            continue
        try:
            hits = detect_patterns(win, tf, "NIFTY")
        except Exception:
            continue
        if len(win) < 2:
            continue
        prev_close = float(win["close"].iloc[-2])
        close = float(win["close"].iloc[-1])
        for h in hits:
            if h.status != "confirmed" or h.confidence < min_conf:
                continue
            if h.direction not in ("bullish", "bearish"):
                continue
            lvl = float(h.breakout_level)
            if lvl <= 0:
                continue
            # the cross must happen on THIS bar -> that is the confirmation bar
            if h.direction == "bullish":
                if not (prev_close <= lvl < close):
                    continue
            else:
                if not (prev_close >= lvl > close):
                    continue
            key = (h.pattern_id, round(lvl, 2))
            if key in seen:
                continue
            seen.add(key)
            sigs.append({
                "date": date, "bar_ts": last_ts.isoformat(),
                "pattern_id": h.pattern_id, "pattern_name": h.pattern_name,
                "direction": h.direction, "status": h.status,
                "quality": h.quality, "confidence": round(h.confidence, 1),
                "breakout_level": lvl, "spot": close,
                "target": float(h.target), "stop": float(h.stop),
            })
    return sigs


def _worker(args):
    date, tf, min_conf = args
    return signals_for_session(date, tf, min_conf)


# ------------------------------------------------------------------- execution
def _px(r, strike, opt):
    leg = (r.get("chain") or {}).get(str(int(strike)))
    return float(leg[0] if opt == "CE" else leg[1]) if leg and len(leg) >= 2 else 0.0


def atm(spot: float) -> float:
    return round(spot / 50.0) * 50.0


def execute(sig: dict, cfg: dict) -> dict | None:
    """1-lot ATM option trade for one spot signal, exits on premium.

    ``cfg["exit_mode"] == "spot_levels"`` exits on the pattern's own spot
    target/stop instead of premium %.
    """
    rs = rows_1m(sig["date"])
    if len(rs) < 60:
        return None
    opt = "CE" if sig["direction"] == "bullish" else "PE"
    # 1-min bar index of the signal bar (tf bar timestamp -> its last minute)
    tf_dt = datetime.fromisoformat(sig["bar_ts"])
    step = cfg.get("tf_min", 5)
    last_min = tf_dt.replace(second=0, microsecond=0) + pd.Timedelta(minutes=step - 1)
    idx = None
    for k, r in enumerate(rs):
        if datetime.fromisoformat(r["t"]) >= last_min:
            idx = k
            break
    if idx is None or idx + 1 >= len(rs) - 2:
        return None
    fill_row = rs[idx + 1]
    spot0 = float(fill_row["spot"])
    strike = atm(spot0) + (-50 if opt == "CE" else 50) * (1 if cfg.get("strike") == "itm" else 0)
    entry = _px(fill_row, strike, opt)
    if entry <= 0:
        return None
    spot_mode = cfg.get("exit_mode") == "spot_levels"
    tgt = sig.get("target") or 0.0
    sst = sig.get("stop") or 0.0
    pos = {"entry": entry, "best": entry, "entry_i": idx + 1,
           "entry_spot": spot0, "stop": entry * (1 - cfg.get("stop", 0.20))}
    for k in range(idx + 2, len(rs)):
        r = rs[k]
        tm = datetime.fromisoformat(r["t"]).time()
        p = _px(r, strike, opt)
        if p <= 0:
            continue
        pos["best"] = max(pos["best"], p)
        fav = (p - pos["entry"]) / pos["entry"]
        held = k - pos["entry_i"]
        if held >= cfg.get("hold", 30) and fav >= cfg.get("arm", 0.15):
            pos["stop"] = max(pos["stop"], pos["entry"] + (1 - cfg.get("give", 0.2)) * (pos["best"] - pos["entry"]))
        reason = None
        if spot_mode:
            sp = float(r["spot"])
            if opt == "CE":
                if sst > 0 and sp <= sst:
                    reason = "SPOT_STOP"
                elif tgt > 0 and sp >= tgt:
                    reason = "SPOT_TARGET"
            else:
                if sst > 0 and sp >= sst:
                    reason = "SPOT_STOP"
                elif tgt > 0 and sp <= tgt:
                    reason = "SPOT_TARGET"
        if reason is None:
            if p <= pos["stop"]:
                reason = "STOP"
            elif cfg.get("target") and p >= pos["entry"] * (1 + cfg["target"]):
                reason = "TARGET"
            elif cfg.get("time_stop", 0) and held >= cfg["time_stop"]:
                reason = "TIME"
            elif cfg.get("not_profit_min", 0) and held >= cfg["not_profit_min"] and p <= pos["entry"]:
                reason = "TIME_FLAT"
            elif tm >= time(cfg.get("eod_hour", 15), cfg.get("eod_min", 0)):
                reason = "EOD"
        if reason:
            cq = costs.option_round_trip_cost(pos["entry"], p, LOT)
            return {**sig, "opt": opt, "strike": strike, "entry": round(pos["entry"], 2),
                    "exit": round(p, 2), "entry_spot": spot0,
                    "exit_spot": float(r["spot"]), "entry_time": fill_row["t"],
                    "exit_time": r["t"], "net": cq["net_pnl"], "gross": cq["gross_pnl"],
                    "costs": cq["costs"], "reason": reason,
                    "held_min": held,
                    "spot_pts": (float(r["spot"]) - spot0) * (1 if opt == "CE" else -1)}
    return None


# ----------------------------------------------------------------------- stats
def stats(trades: list[dict]) -> dict:
    n = len(trades)
    net = sum(t["net"] for t in trades)
    wins = [t for t in trades if t["net"] > 0]
    gw = sum(t["net"] for t in wins)
    gl = -sum(t["net"] for t in trades if t["net"] < 0)
    eq = peak = dd = 0.0
    for t in sorted(trades, key=lambda x: x["exit_time"]):
        eq += t["net"]
        peak = max(peak, eq)
        dd = min(dd, eq - peak)
    pts = [t["spot_pts"] for t in trades]
    return {"n": n, "win": len(wins), "win_pct": round(100 * len(wins) / n, 1) if n else 0.0,
            "net": round(net), "pf": round(gw / gl, 2) if gl else 0.0,
            "dd": round(dd), "avg": round(net / n) if n else 0,
            "spot_pts_avg": round(sum(pts) / n, 2) if n else 0.0,
            "gross": round(sum(t["gross"] for t in trades)),
            "costs": round(sum(t["costs"] for t in trades))}


def fmt(s: dict) -> str:
    return (f"n={s['n']:4d} win={s['win_pct']:5.1f}% net={s['net']:+9.0f} "
            f"PF={s['pf']:5.2f} DD={s['dd']:+8.0f} avg={s['avg']:+6.0f} "
            f"spot={s['spot_pts_avg']:+5.2f}pts cost={s['costs']:6.0f}")


def split(trades: list[dict]) -> tuple[list, list]:
    tr = [t for t in trades if t["date"] < TRAIN_END]
    te = [t for t in trades if t["date"] >= TRAIN_END]
    return tr, te


def run(dates, tf, min_conf, cfg, workers=6):
    from multiprocessing import Pool
    cfg = {**cfg, "tf_min": int(tf.replace("m", ""))}
    with Pool(workers) as pool:
        chunks = pool.map(_worker, [(d, tf, min_conf) for d in dates], chunksize=4)
    sigs = [s for c in chunks for s in c]
    trades = []
    for s in sigs:
        t = execute(s, cfg)
        if t:
            trades.append(t)
    return sigs, trades


def baseline(dates, cfg):
    """Buy ATM CE at 09:35, hold to 15:00, every session (no pattern)."""
    out = []
    for d in dates:
        rs = rows_1m(d)
        if len(rs) < 60:
            continue
        idx = next((k for k, r in enumerate(rs) if r["t"][11:16] >= "09:35"), None)
        if idx is None:
            continue
        spot0 = float(rs[idx]["spot"])
        strike = atm(spot0)
        entry = _px(rs[idx], strike, "CE")
        if entry <= 0:
            continue
        exit_r = next((r for r in reversed(rs) if r["t"][11:16] <= "15:00"), rs[-1])
        p = _px(exit_r, strike, "CE")
        if p <= 0:
            continue
        cq = costs.option_round_trip_cost(entry, p, LOT)
        out.append({"date": d, "net": cq["net_pnl"], "gross": cq["gross_pnl"],
                    "costs": cq["costs"], "spot_pts": float(exit_r["spot"]) - spot0,
                    "exit_time": exit_r["t"], "entry_time": rs[idx]["t"]})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tf", default="5m")
    ap.add_argument("--min-conf", type=float, default=0.0)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--json", default="")
    ap.add_argument("--signals-out", default="")
    args = ap.parse_args()

    global _TF_DF
    ds = [d for d in all_dates() if chain_complete(d)]
    print(f"complete-chain sessions: {len(ds)} ({ds[0]} -> {ds[-1]})", flush=True)
    frame = spot_frame(ds)
    _TF_DF = {tf: resample_session(frame, f"{tf[:-1]}min") for tf in ("5m", "15m")}
    for tf, f in _TF_DF.items():
        print(f"  {tf}: {len(f)} bars", flush=True)
    print(f"detecting on {args.tf} spot ...", flush=True)

    CFG = {"stop": 0.20, "target": 0.40, "hold": 30, "give": 0.2, "eod_hour": 15}
    sigs, trades = run(ds, args.tf, args.min_conf, CFG, args.workers)
    tr, te = split(trades)
    print(f"\n=== {args.tf} patterns -> ATM options (base: stop20/target40/hold30/give20/EOD15:00) ===")
    print(f"signals={len(sigs)} trades={len(trades)}")
    print(f"ALL   {fmt(stats(trades))}")
    print(f"TRAIN {fmt(stats(tr))}")
    print(f"TEST  {fmt(stats(te))}")

    by = defaultdict(list)
    for t in trades:
        by[t["pattern_id"]].append(t)
    print("\nby pattern:")
    for k in sorted(by, key=lambda x: -sum(t["net"] for t in by[x])):
        print(f"  {k:24s} {fmt(stats(by[k]))}")

    bl = baseline(ds, CFG)
    print(f"\nbaseline buy-CE 09:35->15:00: {fmt(stats(bl))}")
    btr, bte = split(bl)
    print(f"  train {fmt(stats(btr))}")
    print(f"  test  {fmt(stats(bte))}")

    if args.json:
        (OUT / args.json).write_text(json.dumps(
            {"tf": args.tf, "sessions": len(ds), "signals": len(sigs),
             "all": stats(trades), "train": stats(tr), "test": stats(te),
             "by_pattern": {k: stats(v) for k, v in by.items()},
             "baseline": stats(bl), "baseline_train": stats(btr),
             "baseline_test": stats(bte), "trades": trades},
            indent=1, default=str))
    if args.signals_out:
        (OUT / args.signals_out).write_text(json.dumps(sigs, indent=1, default=str))


if __name__ == "__main__":
    main()
