#!/usr/bin/env python
"""W06 — second-instrument replication of the fill-honest ``mss5 + next_open`` rule.

The frozen baseline is the composition of W02's 5m-MSS bias source and W01's
``next_open`` fill: swing 5, 5m MSS events mapped to the first 1m bar at/after
the HTF bar close, strict 1m FVG, VWAP on, 1:1 R:R, market entry at the open of
the bar after the FVG formed, no entry after 15:30 ET, full fill-bar spread as
round-turn cost. It is run ONCE per instrument with no tuning.

Data is Yahoo 1m fetched through ``oos_yf.fetch_all_chunks`` (the shared 7-day
chunk loader, 8-day vendor ceiling). The contract frame stays UTC; session,
VWAP and entry-window logic converts to ET exactly as ``strategy.load_bars``
does. ``spread_pts`` is a FROZEN ASSUMPTION: the median of Dukascopy train RTH
spreads, not an observed quote on these instruments. Yahoo futures versus the
Dukascopy CFD is therefore a WEAKER multi-context check, not a confirmation.

Reproduce: .venv/bin/python -m scripts.research.vwap_mss_fvg.variants.second_instrument
"""
from __future__ import annotations

import json
import os
import sys
from typing import Any, Callable

import numpy as np
import pandas as pd

from scripts.research.vwap_mss_fvg import oos_yf, study, v2  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import entry_timing  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SYMBOLS: tuple[str, ...] = ("ES=F", "YM=F", "RTY=F")
TARGET_START = "2026-10-30"       # 30-day Yahoo 1m lookback ceiling from 2026-11-29
TARGET_END = "2026-11-27"         # last weekday inside that ceiling
END_EXCLUSIVE = "2026-11-28"      # yfinance `end` is exclusive
CHUNK_DAYS = oos_yf.CHUNK_DAYS    # 7; vendor serves at most 8 days per request
SWING = 5
HTF_MIN = 5
TIMING = "B"                      # W01 next_open
STRICT_FVG = True                 # W01/W02 strict
VWAP_ON = True
MIN_N = 30
ALPHA = 0.05
N_BOOT = 5000
N_PERM = 2000
SPREAD_MULTIPLIERS = (0.5, 1.0, 2.0)
SEED = S.SEED
ARTIFACT = "scripts/research/vwap_mss_fvg/variants/second_instrument.py"
ITEM = "reports/VWAP_MSS_FVG/LOOP/items/W06_second_instrument.json"

GATE_TEXT = (
    '> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE '
    "holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, "
    "(c) matched-placebo permutation p < 0.05, (d) survives a second "
    "instrument/context, (e) fill honesty: no profit exit on entry-fill bar, "
    "gap-through stops fill at open, same-bar target share disclosed, (f) honest "
    "cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as "
    "negative/insufficient — never promoted."
)

COST_NOTE = (
    "spread_pts is ASSUMED, not observed: a frozen constant equal to the median "
    "of Dukascopy RTH spread_pts on training sessions (date < 2026-07-14), the "
    "same rule as oos_yf.py. Yahoo futures publish no bid/ask, so the cost is "
    "not a quoted spread on ES=F/YM=F/RTY=F and is only approximately "
    "comparable with the v1/v2 cost model. ticks=1 per bar, unused."
)
INSTRUMENT_NOTE = (
    "Yahoo futures (ES=F, YM=F, RTY=F) versus the Dukascopy US Tech 100 CFD used "
    "for derivation is a WEAKER multi-context check: different instrument, "
    "different feed and a different cost source. A positive result here is not "
    "confirmation of the original hypothesis."
)


# --------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------

def _num(value: Any) -> float | None:
    if value is None:
        return None
    v = float(value)
    return round(v, 6) if np.isfinite(v) else None


def _finite(value: Any) -> bool:
    if value is None:
        return False
    return bool(np.isfinite(float(value)))


def chunk_windows() -> list[tuple[str, str]]:
    """The shared oos_yf 8-day-chunk window contract (no second implementation)."""
    return oos_yf.chunk_windows(TARGET_START, END_EXCLUSIVE, CHUNK_DAYS)


def download_for(symbol: str, start: str, end: str) -> pd.DataFrame:
    return oos_yf.yf.download(
        symbol, start=start, end=end, interval="1m",
        auto_adjust=False, progress=False,
    )


def fetch_symbol(
    symbol: str,
    spread_pts: float = 0.0,
    downloader: Callable[[str, str, str], pd.DataFrame] | None = None,
) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """One orchestrated fetch per symbol through the imported Yahoo loader.

    ``oos_yf.frame_from_yahoo`` reads the module-level ticker to flatten the
    yfinance MultiIndex, so the symbol is set for the duration of the call and
    restored afterwards. Failed/empty chunks are recorded by the loader; no
    failure is turned into an empty success.
    """
    fetch = (
        (lambda start, end: downloader(symbol, start, end)) if downloader
        else (lambda start, end: download_for(symbol, start, end))
    )
    previous = (oos_yf.SYMBOL, oos_yf.chunk_windows)
    base_windows = oos_yf.chunk_windows
    try:
        oos_yf.SYMBOL = symbol
        # chunk_windows binds its defaults at definition time, so scope the
        # window by rebinding the function rather than the module constants.
        oos_yf.chunk_windows = lambda: base_windows(
            TARGET_START, END_EXCLUSIVE, CHUNK_DAYS
        )
        return oos_yf.fetch_all_chunks(downloader=fetch, spread_pts=spread_pts)
    finally:
        oos_yf.SYMBOL, oos_yf.chunk_windows = previous


def prepare_frame(frame_utc: pd.DataFrame) -> pd.DataFrame:
    """Keep the UTC contract frame, but run strategy primitives in ET."""
    out = frame_utc.copy()
    out.index = pd.to_datetime(out.index, utc=True).tz_convert(S.TZ)
    return out.sort_index()


def events_and_zones(
    frame_et: pd.DataFrame,
) -> tuple[dict[Any, list[dict[str, Any]]], dict[Any, list[dict[str, Any]]]]:
    """5m MSS at HTF close + strict 1m FVG, both from the study primitives."""
    htf = study._htf_mss(frame_et)
    zones = study._fvg_zones(frame_et)[STRICT_FVG]
    return htf[(SWING, HTF_MIN)], zones


def run_baseline(
    days: list[S.Day],
    mss_by_day: dict[Any, list[dict[str, Any]]],
    zones_by_day: dict[Any, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """The W01 ``next_open`` rule, unchanged, on the W02 5m bias source."""
    return entry_timing.collect_timing(days, mss_by_day, zones_by_day, TIMING)


def matched_placebo_p(
    trades: list[dict[str, Any]], days: list[S.Day]
) -> float:
    """Same-session, count/risk/cost-matched one-sided placebo (W01 primitive)."""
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


def trade_metrics(
    trades: list[dict[str, Any]], days: list[S.Day]
) -> dict[str, Any]:
    rs = [float(tr["R"]) for tr in trades]
    ci_low, ci_high = S.bootstrap_ci(rs, n_resamples=N_BOOT, seed=SEED)
    return {
        "n": len(rs),
        "mean_R": _num(np.mean(rs)) if rs else None,
        "ci_low": _num(ci_low),
        "ci_high": _num(ci_high),
        "placebo_p": _num(matched_placebo_p(trades, days)),
        "same_bar_target_share": _num(
            np.mean([bool(tr.get("same_bar_target")) for tr in trades])
            if trades else None
        ),
        "gap_stop_share": _num(
            np.mean([tr.get("exit") == "stop_gap" for tr in trades])
            if trades else None
        ),
    }


def sweep(
    frame_et: pd.DataFrame,
    events: dict[Any, list[dict[str, Any]]],
    zones: dict[Any, list[dict[str, Any]]],
    spread_pts: float,
) -> list[dict[str, Any]]:
    """Pre-declared 0.5x/1x/2x spread robustness check; never a tuning sweep."""
    rows: list[dict[str, Any]] = []
    for multiplier in SPREAD_MULTIPLIERS:
        value = float(spread_pts) * multiplier
        scaled = oos_yf.scaled_spread(frame_et, value)
        trades = run_baseline(S.build_days(scaled), events, zones)
        rs = [float(tr["R"]) for tr in trades]
        rows.append({
            "multiplier": multiplier,
            "spread_pts": _num(value),
            "n": len(rs),
            "mean_R": _num(np.mean(rs)) if rs else None,
        })
    return rows


def train_baseline_n(parquet: pd.DataFrame) -> int:
    """Baseline trade count on the original Dukascopy TRAIN segment (< cut)."""
    frame_et = prepare_frame(parquet)
    days = S.build_days(frame_et)
    if not days:
        return 0
    events, zones = events_and_zones(frame_et)
    return sum(
        1 for tr in run_baseline(days, events, zones)
        if pd.Timestamp(str(tr["date"])) < pd.Timestamp(v2.CUT_DATE)
    )


def gate_result(metrics: dict[str, Any]) -> str:
    """The hard gate in STATE.md, verbatim in substance; fail closed."""
    if int(metrics["n"]) < MIN_N:
        return "INSUFFICIENT"
    ok = (
        _finite(metrics["ci_low"]) and float(metrics["ci_low"]) > 0
        and _finite(metrics["placebo_p"]) and float(metrics["placebo_p"]) < ALPHA
        and _finite(metrics["same_bar_target_share"])  # disclosed, not capped
        and bool(metrics["fill_honest"])
        and all(
            _finite(row["mean_R"]) and float(row["mean_R"]) > 0
            for row in metrics["sweep"]
        )
    )
    return "PASS" if ok else "FAIL"


def build_record(symbol: str, metrics: dict[str, Any]) -> dict[str, Any]:
    """Emit the exact W06 JSON schema; all caveats live in `note`."""
    numbers = {
        "sessions": int(metrics["sessions"]),
        "train_n": int(metrics["train_n"]),
        "holdout_n": int(metrics["n"]),
        "holdout_mean_R": _num(metrics["mean_R"]),
        "holdout_ci_low": _num(metrics["ci_low"]),
        "placebo_p": _num(metrics["placebo_p"]),
        "same_bar_target_share": _num(metrics["same_bar_target_share"]),
        "spread_assumed": _num(metrics["spread_assumed"]),
    }
    sweep_text = "; ".join(
        f"{row['multiplier']}x: n={row['n']} mean_R={row['mean_R']}"
        for row in metrics["sweep"]
    )
    statuses = metrics["chunk_statuses"]
    note = (
        f"W06 {symbol}: the fill-honest baseline mss5 + next_open (swing {SWING}, "
        f"{HTF_MIN}m MSS events usable only at the HTF bar close mapped forward "
        f"to 1m, strict 1m FVG, VWAP on, 1:1 R:R, market entry at the open of the "
        f"bar after FVG formation, no entry after 15:30 ET, full fill-bar spread "
        f"cost). Run once; no threshold was tuned on this instrument. "
        f"Window {TARGET_START}->{TARGET_END} (30-day 1m ceiling), "
        f"{len(statuses)} chunks of <= {CHUNK_DAYS} days "
        f"({statuses.count('ok')} ok / {statuses.count('empty')} empty / "
        f"{statuses.count('error')} error), {metrics['sessions']} sessions "
        f"{metrics['first_session']}->{metrics['last_session']}; no session was "
        f"fabricated. Contract o,h,l,c,vol,ticks,spread_pts with a UTC index; "
        f"converted to ET for VWAP/session/entry-window logic. "
        f"{COST_NOTE} {INSTRUMENT_NOTE} "
        f"train_n is the baseline trade count on the original Dukascopy TRAIN "
        f"segment (date < {v2.CUT_DATE}); holdout_n is the full trade count on "
        f"this new instrument, which was never used for derivation. "
        f"Fill honesty: {fill_honesty_checks()}; same-bar target share "
        f"{metrics['same_bar_target_share']} disclosed (never exited on the fill "
        f"bar); gap-stop share {metrics['gap_stop_share']}. "
        f"Bootstrap {N_BOOT} resamples, seed {SEED}; bootstrap 95% CI "
        f"[{metrics['ci_low']}, {metrics['ci_high']}]; matched placebo {N_PERM} "
        f"permutations, one-sided p={metrics['placebo_p']}. "
        f"Pre-declared spread sweep: {sweep_text} — robustness check, not a "
        f"threshold search, and not a substitute for observed quotes. "
        f"Gate from STATE.md verbatim: {GATE_TEXT} "
        f"Verdict fail-closed: n<30 => INSUFFICIENT; otherwise PASS only with "
        f"CI lower > 0, p < 0.05, fill honesty and a positive 0.5x/1x/2x sweep. "
        f"Reproduce: .venv/bin/python -m "
        f"scripts.research.vwap_mss_fvg.variants.second_instrument"
    )
    return {
        "id": "W06",
        "topic": "second_instrument",
        "variant": symbol,
        "gate_result": gate_result(metrics),
        "numbers": numbers,
        "artifact": ARTIFACT,
        "note": note,
    }


def run_all(
    downloader: Callable[[str, str, str], pd.DataFrame] | None = None,
    parquet: pd.DataFrame | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pq = oos_yf.load_parquet() if parquet is None else parquet
    spread = oos_yf.frozen_spread_from_train(parquet=pq)
    train_n = train_baseline_n(pq)

    results: list[dict[str, Any]] = []
    for symbol in SYMBOLS:
        frame_utc, manifest = fetch_symbol(symbol, spread_pts=spread,
                                           downloader=downloader)
        oos_yf.assert_no_overlap(frame_utc, pq)
        frame_et = prepare_frame(frame_utc)
        days = S.build_days(frame_et)
        events, zones = events_and_zones(frame_et)
        trades = run_baseline(days, events, zones)
        sessions = sorted(oos_yf._session_dates(frame_utc))
        metrics = trade_metrics(trades, days)
        metrics.update({
            "sessions": len(sessions),
            "train_n": train_n,
            "spread_assumed": spread,
            "fill_honest": all(fill_honesty_checks().values()),
            "sweep": sweep(frame_et, events, zones, spread),
            "first_session": sessions[0] if sessions else None,
            "last_session": sessions[-1] if sessions else None,
            "chunk_statuses": [row["status"] for row in manifest],
        })
        results.append(build_record(symbol, metrics))

    meta = {
        "spread_pts": spread,
        "train_n": train_n,
        "fetches_per_symbol": 1,
        "symbols": list(SYMBOLS),
        "n_boot": N_BOOT,
        "n_perm": N_PERM,
        "seed": SEED,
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
        print(
            f"{record['variant']:6s} {record['gate_result']:12s} "
            f"{record['numbers']}"
        )
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
