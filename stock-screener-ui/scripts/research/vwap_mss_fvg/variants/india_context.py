#!/usr/bin/env python
"""W10 — a cached Indian market context for the fill-honest ``mss5 + next_open`` rule.

The frozen baseline is W02's 5m-MSS bias source composed with W01's ``next_open``
fill: swing 5, 5m MSS events mapped to the first 1m bar at/after the HTF close,
strict 1m FVG, VWAP on, 1:1 R:R, market entry at the open of the bar after the
FVG formed, no entry after 15:30 IST, full fill-bar spread as round-turn cost.
No threshold is tuned here.

Two on-disk contexts are inspected, neither fetched over the network:

* ``sensex_1m_cache/YYYY-MM-DD.json`` — 24 daily JSON arrays of
  ``[ISO time IST, o, h, l, c, vol, ?]`` covering 09:15-15:29 IST. The cache has
  **no volume and no bid/ask**: unit volume is substituted so the shared VWAP
  primitive degrades to a cumulative typical-price mean, and ``spread_pts`` is
  the FROZEN NQ train median (1.1223217391305957 pts) used unchanged. Both are
  disclosed assumptions, not observations on Sensex.
* ``nifty_futures/*.jsonl`` — 1m close/ltp/spot/OI rows with **no o/h/l**, so the
  FVG and typical-price primitives cannot be run. Reported as unusable, never
  silently coerced into a bar.

The frame keeps an ``Asia/Kolkata`` tz-aware index: the shared strategy
primitives' clock constants (09:30 open, 15:30 last entry, 15:55 EOD) are
therefore applied as IST wall-clock, which matches the cached session window.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.india_context
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

import numpy as np
import pandas as pd

from scripts.research.vwap_mss_fvg import oos_yf, study  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

ID = "W10"
TOPIC = "india_context"
VARIANTS = ("sensex_1m", "nifty_futures_1m")
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/india_context.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W10_india_context.json"
SENSEX_DIR = os.path.join(ROOT, "experiments", "data", "sensex_1m_cache")
NIFTY_DIR = os.path.join(ROOT, "experiments", "data", "nifty_futures")

TZ = "Asia/Kolkata"
SPREAD_EXACT = 1.1223217391305957
SPREAD_PTS = 1.122322
SPREAD_MULTIPLIERS = (0.5, 1.0, 2.0)
SWING = 5
HTF_MIN = 5
STRICT_FVG = True
TIMING = "B"                       # W01 next_open
VWAP_ON = True
RR = 1.0
TRAIN_FRAC = 0.70
MIN_N = 30
MIN_SESSIONS = 10
MIN_HOLDOUT_SESSIONS = 10
ALPHA = 0.05
N_BOOT = 5000
N_PERM = 2000
SEED = S.SEED
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}\.json$")

GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) honest "
    "cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as "
    "negative/insufficient — never promoted."
)


# --------------------------------------------------------------------------
# on-disk data (never a network fetch)
# --------------------------------------------------------------------------

def sensex_files(directory: str | None = None) -> list[str]:
    base = directory or SENSEX_DIR
    if not os.path.isdir(base):
        return []
    return sorted(
        os.path.join(base, name) for name in os.listdir(base) if DATE_RE.match(name)
    )


def nifty_files(directory: str | None = None) -> list[str]:
    base = directory or NIFTY_DIR
    if not os.path.isdir(base):
        return []
    return sorted(
        os.path.join(base, name) for name in os.listdir(base)
        if name.endswith(".jsonl") and not name.startswith("term_")
    )


def load_sensex(path: str) -> pd.DataFrame:
    """Parse one cached session into the study's exact bar contract.

    The cache's volume slot is always 0 and there is no bid/ask; unit volume and
    the frozen NQ spread are visible substitutions, never inferred observations.
    """
    with open(path) as fh:
        rows = json.load(fh)
    if not rows:
        return pd.DataFrame(
            {col: pd.Series(dtype=float) for col in oos_yf.BAR_COLUMNS},
            index=pd.DatetimeIndex([], tz=TZ, name="t"),
        )
    ts = pd.to_datetime([row[0] for row in rows]).tz_convert(TZ)
    values = np.asarray(
        [[float(row[1]), float(row[2]), float(row[3]), float(row[4])] for row in rows],
        dtype=float,
    )
    frame = pd.DataFrame(values, columns=["o", "h", "l", "c"], index=ts)
    frame.index.name = "t"
    frame = frame[np.isfinite(frame[list("ohlc")]).all(axis=1)]
    frame = frame[(frame[list("ohlc")] > 0).all(axis=1)]
    frame["vol"] = 1.0
    frame["ticks"] = 1
    frame["spread_pts"] = float(SPREAD_EXACT)
    return frame[list(oos_yf.BAR_COLUMNS)].sort_index()


def load_all_sensex(
    directory: str | None = None,
) -> tuple[pd.DataFrame, list[str]]:
    """Concatenate every cached session; no session is fabricated or skipped."""
    parts = [load_sensex(path) for path in sensex_files(directory)]
    if not parts:
        frame = pd.DataFrame(
            {col: pd.Series(dtype=float) for col in oos_yf.BAR_COLUMNS},
            index=pd.DatetimeIndex([], tz=TZ, name="t"),
        )
        return frame, []
    frame = pd.concat(parts).sort_index()
    frame = frame[~frame.index.duplicated(keep="first")]
    sessions = [
        str(day) for day in sorted({ts.date() for ts in frame.index.tz_convert(TZ)})
    ]
    return frame, sessions


def nifty_usability(directory: str | None = None) -> dict[str, Any]:
    """Inspect the on-disk NIFTY jsonl feed and report whether OHLC exists."""
    paths = nifty_files(directory)
    keys: set[str] = set()
    rows = 0
    for path in paths:
        with open(path) as fh:
            for line in fh:
                if not line.strip():
                    continue
                record = json.loads(line)
                keys.update(record)
                rows += 1
    has_ohlc = any(k in keys for k in ("o", "open", "h", "high", "l", "low"))
    usable = bool(paths and has_ohlc)
    reason = (
        "bars carry close/ltp/spot/OI only - no o/h/l, so strict FVG zones and "
        "typical-price VWAP cannot be derived without fabricating wicks"
        if not usable else "OHLC present"
    )
    return {
        "files": len(paths), "rows": rows, "keys": sorted(keys),
        "has_ohlc": has_ohlc, "usable": usable, "reason": reason,
    }


# --------------------------------------------------------------------------
# frozen baseline, imported primitives only
# --------------------------------------------------------------------------

def prepare_frame(frame: pd.DataFrame) -> pd.DataFrame:
    """Keep IST wall-clock: the helper clock constants are read in IST here."""
    out = frame.copy()
    out.index = pd.to_datetime(out.index, utc=True).tz_convert(TZ)
    return out.sort_index()


def events_and_zones(
    frame: pd.DataFrame,
) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    return study._htf_mss(frame)[(SWING, HTF_MIN)], study._fvg_zones(frame)[STRICT_FVG]


def run_baseline(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    return entry_timing.collect_timing(days, mss_by_day, zones_by_day, TIMING)


def split_dates(dates: list[str]) -> tuple[list[str], list[str]]:
    ordered = sorted(dates)
    cut = round(len(ordered) * TRAIN_FRAC)
    return ordered[:cut], ordered[cut:]


def matched_placebo_p(trades: list[dict[str, Any]], days: list[S.Day]) -> float:
    return entry_timing.matched_placebo_p(trades, days, n_perm=N_PERM, seed=SEED)


def fill_honesty_checks() -> dict[str, bool]:
    """Prove the inherited fill contract on a deterministic synthetic bar pair."""
    t = np.array([570])
    o = np.array([100.0])
    h = np.array([110.0])
    l = np.array([99.5])
    c = np.array([105.0])
    entry_bar = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    o2 = np.array([100.0, 98.0])
    h2 = np.array([100.4, 98.2])
    l2 = np.array([99.6, 97.8])
    c2 = np.array([100.1, 98.0])
    gap_bar = S.simulate(
        1, 100.0, 99.0, 101.0, o2, h2, l2, c2, np.array([570, 571]), 1, 0.25
    )
    return {
        "no_entry_bar_profit_exit": bool(entry_bar["exit"] != "target"),
        "gap_stop_fills_at_open": bool(
            gap_bar["exit"] == "stop_gap" and gap_bar["exit_px"] == 98.0
        ),
        "same_bar_target_disclosed": bool(
            entry_timing.same_bar_target_reached(1, h, l, 101.0, 0)
        ),
    }


def _num(value: Any) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, 6) if np.isfinite(v) else None


def _finite(value: Any) -> bool:
    return value is not None and bool(np.isfinite(float(value)))


def gate_result(metrics: dict[str, Any]) -> str:
    """The hard gate from STATE.md, fail-closed on too few sessions/trades."""
    if (int(metrics["holdout_n"]) < MIN_N
            or int(metrics["sessions"]) < MIN_SESSIONS
            or int(metrics["holdout_sessions"]) < MIN_HOLDOUT_SESSIONS):
        return "INSUFFICIENT"
    ok = (
        _finite(metrics["ci_low"]) and float(metrics["ci_low"]) > 0
        and _finite(metrics["placebo_p"]) and float(metrics["placebo_p"]) < ALPHA
        and _finite(metrics["same_bar_target_share"])
        and bool(metrics["fill_honest"])
        and all(
            _finite(row["mean_R"]) and float(row["mean_R"]) > 0
            for row in metrics["sweep"]
        )
    )
    return "PASS" if ok else "FAIL"


def build_record(variant: str, metrics: dict[str, Any]) -> dict[str, Any]:
    """The exact W10 JSON schema; every cost/source caveat lives in `note`."""
    numbers = {
        "sessions": int(metrics["sessions"]),
        "train_n": int(metrics["train_n"]),
        "holdout_n": int(metrics["holdout_n"]),
        "holdout_mean_R": _num(metrics["mean_R"]),
        "holdout_ci_low": _num(metrics["ci_low"]),
        "placebo_p": _num(metrics["placebo_p"]),
        "same_bar_target_share": _num(metrics["same_bar_target_share"]),
        "gap_stop_share": _num(metrics["gap_stop_share"]),
        "spread_assumed": _num(metrics["spread_assumed"]),
        "cost_sweep": {
            str(row["multiplier"]): _num(row["mean_R"]) for row in metrics["sweep"]
        },
    }
    sweep_text = "; ".join(
        f"{row['multiplier']}x: n={row['n']} mean_R={row['mean_R']}"
        for row in metrics["sweep"]
    )
    if variant == "nifty_futures_1m":
        note = (
            "W10 nifty_futures_1m: inspected the on-disk 1m spot/ltp/OI jsonl "
            "feed. It carries close/ltp/spot/OI but NO o/h/l, so strict FVG "
            "zones and typical-price VWAP cannot be derived without fabricating "
            "wicks. The frozen baseline was therefore NOT run on this context; "
            "no bars were invented and no network call was made. "
            "Gate from STATE.md verbatim: " + GATE_TEXT + " "
            "Verdict fail-closed: no usable bars => INSUFFICIENT."
        )
    else:
        note = (
            f"W10 sensex_1m: cached Sensex 1m bars 09:15-15:29 IST, "
            f"{metrics['sessions']} sessions {metrics['first_session']}->"
            f"{metrics['last_session']}, 70/30 chronological split "
            f"({metrics['train_n']} train trades, {metrics['holdout_n']} holdout "
            f"trades on {metrics['holdout_sessions']} holdout sessions). "
            f"The fill-honest baseline mss5 + next_open (swing {SWING}, "
            f"{HTF_MIN}m MSS usable only at the HTF close mapped forward to 1m, "
            f"strict 1m FVG, VWAP on, {RR}:1 R:R, market entry at the open of the "
            f"bar after FVG formation, no entry after 15:30 IST, gap stops at "
            f"open, no entry-bar profit exit, full fill-bar spread) was run "
            f"once; no threshold was tuned. The frame keeps an Asia/Kolkata "
            f"tz-aware index and the helper's clock constants are read as IST "
            f"wall clock (09:30-15:30 IST session). "
            f"COST ASSUMPTION: spread_pts is ASSUMED, NOT OBSERVED - the frozen "
            f"NQ train median {SPREAD_EXACT} pts used unchanged on a ~78,000 "
            f"index, so it understates a proportional Sensex spread. The cache "
            f"also has no volume: unit volume is substituted, so the shared "
            f"VWAP primitive degrades to the cumulative typical-price mean, "
            f"NOT a true volume-weighted VWAP. ticks=1 per bar is unused. "
            f"This is a WEAKER context: different instrument, "
            f"different session, assumed cost and a proxy VWAP - a positive "
            f"result here is not confirmation of the original hypothesis. "
            f"Fill honesty: {fill_honesty_checks()}; same-bar target share "
            f"{metrics['same_bar_target_share']} disclosed (never exited on the "
            f"fill bar); gap-stop share {metrics['gap_stop_share']}. Bootstrap "
            f"{N_BOOT} resamples, seed {SEED}; bootstrap 95% CI "
            f"[{metrics['ci_low']}, {metrics['ci_high']}]; matched placebo "
            f"{N_PERM} permutations, one-sided p={metrics['placebo_p']}. "
            f"Pre-declared cost sweep: {sweep_text}; too-few-sessions floor is "
            f"{MIN_SESSIONS} total / {MIN_HOLDOUT_SESSIONS} holdout. "
            f"Gate from STATE.md verbatim: {GATE_TEXT} "
            f"Verdict fail-closed: holdout n<{MIN_N} or too few sessions => "
            f"INSUFFICIENT; otherwise PASS only with CI lower > 0, p < 0.05, "
            f"fill honesty and a positive 0.5x/1x/2x sweep. "
            f"Reproduce: .venv/bin/python -m "
            f"scripts.research.vwap_mss_fvg.variants.india_context"
        )
    return {
        "id": ID, "topic": TOPIC, "variant": variant,
        "gate_result": gate_result(metrics), "numbers": numbers,
        "artifact": ARTIFACT, "note": note,
    }


def _segment_metrics(
    trades: list[dict[str, Any]],
    days: list[S.Day],
    sessions: int,
    holdout_sessions: int,
    spread: float,
    sweep: list[dict[str, Any]],
) -> dict[str, Any]:
    rs = [float(tr["R"]) for tr in trades]
    ci_low, ci_high = S.bootstrap_ci(rs, n_resamples=N_BOOT, seed=SEED)
    return {
        "sessions": sessions, "holdout_sessions": holdout_sessions,
        "train_n": 0, "n": len(rs), "holdout_n": len(rs),
        "mean_R": _num(np.mean(rs)) if rs else None,
        "ci_low": _num(ci_low), "ci_high": _num(ci_high),
        "placebo_p": _num(matched_placebo_p(trades, days)),
        "same_bar_target_share": _num(
            np.mean([bool(tr.get("same_bar_target")) for tr in trades])
            if trades else None
        ),
        "gap_stop_share": _num(
            np.mean([tr.get("exit") == "stop_gap" for tr in trades])
            if trades else None
        ),
        "spread_assumed": spread,
        "fill_honest": all(fill_honesty_checks().values()),
        "sweep": sweep,
        "first_session": None, "last_session": None,
    }


def run_all(
    sensex_dir: str | None = None, nifty_dir: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    frame, sessions = load_all_sensex(sensex_dir)
    nifty_info = nifty_usability(nifty_dir)
    train_dates, hold_dates = split_dates(sessions)
    prepared = prepare_frame(frame)

    mss, zones = events_and_zones(prepared)
    days = S.build_days(prepared)
    hold_days = [d for d in days if str(d.date) in set(hold_dates)]
    all_trades = run_baseline(days, mss, zones)
    train_trades = [t for t in all_trades if str(t["date"]) in set(train_dates)]
    hold_trades = [t for t in all_trades if str(t["date"]) in set(hold_dates)]

    sweep: list[dict[str, Any]] = []
    for multiplier in SPREAD_MULTIPLIERS:
        value = float(SPREAD_EXACT) * multiplier
        scaled = oos_yf.scaled_spread(prepared, value)
        rows = [
            t for t in run_baseline(S.build_days(scaled), mss, zones)
            if str(t["date"]) in set(hold_dates)
        ]
        sweep.append({
            "multiplier": multiplier, "spread_pts": _num(value),
            "n": len(rows),
            "mean_R": _num(np.mean([float(t["R"]) for t in rows])) if rows else None,
        })

    metrics = _segment_metrics(
        hold_trades, hold_days, len(sessions), len(hold_dates), SPREAD_PTS, sweep
    )
    metrics.update({
        "train_n": len(train_trades),
        "first_session": sessions[0] if sessions else None,
        "last_session": sessions[-1] if sessions else None,
    })

    empty = _segment_metrics([], [], 0, 0, SPREAD_PTS, [
        {"multiplier": m, "spread_pts": _num(SPREAD_EXACT * m), "n": 0,
         "mean_R": None} for m in SPREAD_MULTIPLIERS
    ])
    results = [
        build_record("sensex_1m", metrics),
        build_record("nifty_futures_1m", empty),
    ]
    meta = {
        "sensex_files": len(sensex_files(sensex_dir)),
        "sensex_sessions": len(sessions),
        "train_dates": len(train_dates), "holdout_dates": len(hold_dates),
        "nifty_files": nifty_info["files"], "nifty_usable": nifty_info["usable"],
        "nifty_reason": nifty_info["reason"],
        "spread_assumed": SPREAD_PTS, "n_boot": N_BOOT, "n_perm": N_PERM,
        "seed": SEED, "network_calls": 0,
    }
    return results, meta


def write_results(path: str, results: list[dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as fh:
        json.dump(results, fh, indent=2)
        fh.write("\n")


def main(outdir: str | None = None) -> int:
    results, meta = run_all()
    out = outdir or os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "items")
    path = os.path.join(out, os.path.basename(ITEM))
    write_results(path, results)
    print(json.dumps(meta, indent=2))
    for record in results:
        print(f"{record['variant']:18s} {record['gate_result']:12s} {record['numbers']}")
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
