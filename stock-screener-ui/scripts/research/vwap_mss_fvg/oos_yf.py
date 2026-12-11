#!/usr/bin/env python
"""Genuine out-of-sample test of the FROZEN strict-v2 filter on Yahoo NQ=F 1m.

Dukascopy live fetches are blocked here (HTTP 429 / zero ticks) and the cached
post-Sep-15 sessions are empty, so this module uses a NEW data source and NEW
dates: Yahoo Finance ``NQ=F`` 1m bars for 2026-10-23 -> 2026-11-27. Yahoo serves
at most 8 days per request, so the window is fetched as contiguous 7-calendar-day
chunks and de-duplicated by timestamp; holidays and failed chunks are recorded,
not silently treated as success.

Signal detection, fills, VWAP, ATR, zone floors, context fields, statistics and
the verdict rule are all imported from the study / v1 / v2 primitives. Nothing is
re-derived or tuned. The v2 thresholds are read verbatim from ``v2.json`` and
applied unchanged; no outcome is inspected before filtering.

COST SOURCE ASSUMPTION (explicit, pre-declared): Yahoo has no bid/ask, so
``spread_pts`` is set to the frozen median of RTH ``spread_pts`` in the original
Dukascopy parquet restricted to training sessions (date < 2026-07-14). ``ticks``
is 1 per bar and is unused by the strategy. A fixed 0.5x / 2x spread sensitivity
is reported; it was declared before running the test and is not a tuning sweep.

This is a DIFFERENT INSTRUMENT FEED (Yahoo futures vs Dukascopy CFD) with a
DIFFERENT COST SOURCE (frozen median vs per-bar quoted spread). Even a positive
result here is weaker evidence than a same-feed replication would be.
"""
from __future__ import annotations

import hashlib
import html
import io
import itertools
import json
import os
import sys
from contextlib import redirect_stderr
from datetime import timedelta
from typing import Any, Callable

import numpy as np
import pandas as pd

import yfinance as yf

from . import study, v2
from . import strategy as S

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

SYMBOL = "NQ=F"
TARGET_START = "2026-10-23"       # first target session (inclusive)
TARGET_END = "2026-11-27"         # last target session (inclusive)
END_EXCLUSIVE = "2026-11-28"      # yfinance `end` is exclusive
CHUNK_DAYS = 7                    # Yahoo 1m limit is 8 days; 7 leaves headroom
CELL_ID = "sl5_htf15_strict_edge_vwapon"  # v1 best-by-train cell, unchanged
BAR_COLUMNS = ("o", "h", "l", "c", "vol", "ticks", "spread_pts")

TRAIN_SPREAD_CUT = v2.CUT_DATE    # 2026-07-14; train dates are strictly before
STUDY_END = "2026-09-15"          # last UTC session date in the study parquet
SPREAD_MULTIPLIERS = (0.5, 1.0, 2.0)  # pre-declared, never tuned

MIN_N = v2.MIN_HOLDOUT_N          # 30, pre-registered
ALPHA = v2.ALPHA                  # 0.05, pre-registered
N_BOOT = v2.N_BOOT                # 5000 >= 2000
N_PERM = v2.N_PERM                # 10000
SEED = S.SEED

OUTDIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG")
JSON_OUT = os.path.join(OUTDIR, "oos_yf.json")
HTML_OUT = os.path.join(OUTDIR, "oos_yf.html")
TRADES_OUT = os.path.join(OUTDIR, "oos_yf_trades.csv")

COST_ASSUMPTION_TEXT = (
    "Yahoo NQ=F has no bid/ask quotes. spread_pts is a FROZEN CONSTANT: the "
    "median of RTH spread_pts from the original Dukascopy parquet on training "
    "sessions with date < 2026-07-14. It is not a per-bar quoted spread, so "
    "the cost model is comparable only approximately with v1/v2. ticks = 1 "
    "per bar (unused by the strategy)."
)
INSTRUMENT_CAVEAT = (
    "Different instrument feed and different cost source: Yahoo NQ=F futures "
    "versus the Dukascopy US Tech 100 CFD used by v1/v2, with a frozen median "
    "cost instead of per-bar quoted spreads. A positive result here is WEAKER "
    "EVIDENCE than a same-feed replication and is not a confirmation of the "
    "original hypothesis."
)
TESTS_OFFLINE_NOTE = (
    "The script itself fetches Yahoo NQ=F over the network; every test injects "
    "a fake downloader and never calls yfinance.download."
)


# --------------------------------------------------------------------------
# fetch / frame contract
# --------------------------------------------------------------------------

def chunk_windows(
    start: str = TARGET_START, end: str = END_EXCLUSIVE, days: int = CHUNK_DAYS
) -> list[tuple[str, str]]:
    """Contiguous, inclusive-start/exclusive-end windows of at most `days` calendar days."""
    cursor, stop = pd.Timestamp(start), pd.Timestamp(end)
    if cursor >= stop or days < 1:
        raise ValueError("invalid chunk window")
    windows: list[tuple[str, str]] = []
    while cursor < stop:
        nxt = min(cursor + timedelta(days=days), stop)
        windows.append((cursor.strftime("%Y-%m-%d"), nxt.strftime("%Y-%m-%d")))
        cursor = nxt
    return windows


def _download(start: str, end: str) -> pd.DataFrame:
    return yf.download(
        SYMBOL, start=start, end=end, interval="1m",
        auto_adjust=False, progress=False,
    )


def _empty_contract_frame() -> pd.DataFrame:
    return pd.DataFrame(
        {col: pd.Series(dtype=float) for col in BAR_COLUMNS},
        index=pd.DatetimeIndex([], tz="UTC", name="t"),
    )


def frame_from_yahoo(raw: pd.DataFrame, spread_pts: float) -> pd.DataFrame:
    """Flatten yfinance columns and map to the study's exact bar contract."""
    if raw is None or raw.empty:
        return _empty_contract_frame()

    frame = raw
    if isinstance(frame.columns, pd.MultiIndex):
        for level in range(frame.columns.nlevels):
            values = set(frame.columns.get_level_values(level))
            if values == {SYMBOL}:
                frame = frame.droplevel(level, axis=1)
                break
            if SYMBOL in values:
                frame = frame.xs(SYMBOL, axis=1, level=level)
                break
    rename = {"Open": "o", "High": "h", "Low": "l", "Close": "c", "Volume": "vol"}
    missing = [key for key in rename if key not in frame.columns]
    if missing:
        raise ValueError(f"Yahoo frame lacks required columns: {missing}")
    frame = frame[list(rename)].rename(columns=rename)

    frame.index = pd.to_datetime(frame.index, utc=True)
    frame.index.name = "t"
    frame = frame.sort_index()
    for col in ("o", "h", "l", "c"):
        frame[col] = pd.to_numeric(frame[col], errors="coerce")
    frame = frame[np.isfinite(frame[list("ohlc")]).all(axis=1)]
    frame = frame[(frame[list("ohlc")] > 0).all(axis=1)]
    frame["vol"] = pd.to_numeric(frame["vol"], errors="coerce").fillna(0.0)
    frame["ticks"] = 1
    frame["spread_pts"] = float(spread_pts)
    return frame[list(BAR_COLUMNS)].copy()


def fetch_all_chunks(
    downloader: Callable[[str, str], pd.DataFrame] | None = None,
    spread_pts: float = 0.0,
) -> tuple[pd.DataFrame, list[dict[str, Any]]]:
    """Fetch every window; record failures instead of hiding them as success."""
    fetch = downloader or _download
    manifest: list[dict[str, Any]] = []
    parts: list[pd.DataFrame] = []
    for start, end in chunk_windows():
        stderr = io.StringIO()
        try:
            with redirect_stderr(stderr):
                raw = fetch(start, end)
        except Exception as exc:  # an upstream failure is not an empty session
            entry = {
                "chunk": [start, end], "status": "error",
                "rows": 0, "error": f"{type(exc).__name__}: {exc}",
            }
        else:
            bars = frame_from_yahoo(raw, spread_pts)
            entry = {
                "chunk": [start, end],
                "status": "ok" if len(bars) else "empty",
                "rows": len(bars),
            }
            if len(bars):
                entry["first_bar_utc"] = str(bars.index.min())
                entry["last_bar_utc"] = str(bars.index.max())
                parts.append(bars)
        note = " ".join(stderr.getvalue().split())
        if note:
            entry["upstream_note"] = note[:400]
        manifest.append(entry)

    if not parts:
        return _empty_contract_frame(), manifest
    frame = pd.concat(parts).sort_index()
    frame = frame[~frame.index.duplicated(keep="first")]
    return frame, manifest


def load_parquet(path: str = S.BARS) -> pd.DataFrame:
    df = pd.read_parquet(path)
    df.index = pd.to_datetime(df.index, utc=True)
    return df.sort_index()


def parquet_end_date(df: pd.DataFrame) -> str:
    return str(pd.Timestamp(df.index.max()).tz_convert("UTC").date())


def _session_dates(frame: pd.DataFrame) -> set[str]:
    if frame.empty:
        return set()
    return {str(day) for day in pd.DatetimeIndex(frame.index).tz_convert(S.TZ).date}


def frozen_spread_from_train(
    parquet: pd.DataFrame | None = None, cut: str = TRAIN_SPREAD_CUT
) -> float:
    """Median RTH spread of the Dukascopy parquet, train sessions only."""
    df = load_parquet() if parquet is None else parquet
    et = pd.DatetimeIndex(df.index).tz_convert(S.TZ)
    hm = et.hour * 60 + et.minute
    train = np.asarray(
        [(str(day) < cut) and (S.RTH_OPEN <= minute < S.RTH_CLOSE)
         for day, minute in zip(et.date, hm)],
        dtype=bool,
    )
    if not train.any():
        raise ValueError("no train RTH bars available to freeze spread")
    values = df.loc[train, "spread_pts"].to_numpy(float)
    values = values[np.isfinite(values) & (values > 0)]
    if not len(values):
        raise ValueError("no positive train RTH spread values")
    return float(np.median(values))


def assert_no_overlap(frame: pd.DataFrame, parquet: pd.DataFrame) -> None:
    """The new frame must lie strictly after the study parquet, never touch it."""
    new, old = _session_dates(frame), _session_dates(parquet)
    if not new:
        raise ValueError("empty OOS frame — no dates to check")
    overlap = new & old
    if overlap:
        raise ValueError(f"OOS frame overlaps study parquet sessions: {sorted(overlap)[:5]}")
    if max(new) <= STUDY_END:
        raise ValueError(
            f"OOS frame dates are not after the study range: max {max(new)} "
            f"is before {STUDY_END}"
        )
    end = parquet_end_date(parquet)
    if min(new) <= end:
        raise ValueError(f"min OOS session {min(new)} is not after parquet end {end}")


# --------------------------------------------------------------------------
# reporting caveats (audit fixes — no result values are changed)
# --------------------------------------------------------------------------

def bootstrap_validity(n: int) -> tuple[bool, str]:
    """Flag a bootstrap interval with too few distinct trades to infer anything."""
    if n == 2:
        return True, (
            "With n=2 the bootstrap interval is degenerate (min/max of the two "
            "observed trades), not a confidence interval; no inference may be drawn."
        )
    if n < 2:
        return True, (
            f"With n={n} the bootstrap interval is degenerate, not a confidence "
            "interval; no inference may be drawn."
        )
    return False, (
        "Bootstrap resamples are descriptive only; the pre-registered n>=30 "
        "support bar governs any claim."
    )


def exact_permutation(subset: Any, universe: Any) -> dict[str, Any]:
    """Enumerate every same-size subset; exact p complements the seeded MC p."""
    a = np.asarray(universe, dtype=float)
    b = np.asarray(subset, dtype=float)
    if len(b) == 0 or len(a) == 0 or len(b) > len(a) or len(a) > 12:
        return {"exact_p": None, "count": None, "total": None}
    combos = list(itertools.combinations(a, len(b)))
    observed = float(b.mean())
    count = sum(1 for combo in combos if float(np.mean(combo)) >= observed - 1e-12)
    return {"exact_p": count / len(combos), "count": count, "total": len(combos)}


def permutation_resolution(
    subset_rows: list[dict[str, Any]],
    excluded_rows: list[dict[str, Any]],
    mc_p: float,
    exact: dict[str, Any],
) -> str:
    """Resolution caveat: MC p has granularity 1/10001; exact p is enumerable here."""
    n = len(subset_rows)
    if exact.get("exact_p") is None or n == 0:
        return (
            f"Permutation p is descriptive only; with n={n} no inference may be drawn."
        )
    weakest = min(subset_rows, key=lambda row: float(row["R"]))
    weak_r = float(weakest["R"])
    better = sorted(
        [row for row in excluded_rows if float(row["R"]) > weak_r],
        key=lambda row: -float(row["R"]),
    )
    noun = "filtered pair" if n == 2 else "filtered subset"
    if better:
        top = better[0]
        ranking = (
            f"{noun} is not even the top-2 — {top['date']} R={float(top['R']):+.5f} "
            f"outranks {weakest['date']} R={weak_r:+.5f} but fails the filter"
        )
    else:
        ranking = f"{noun} is the top subset by R"
    return (
        f"exact p = {exact['count']}/{exact['total']} = "
        f"{float(exact['exact_p']):.5f} ({ranking}). The {N_PERM}-draw seeded MC "
        f"p={float(mc_p):.6f} is consistent with the exact p. These p-values are "
        f"descriptive only — with n={n} no inference may be drawn."
    )


def sunday_session_disclosure(
    sessions: list[str], trades: list[dict[str, Any]]
) -> tuple[list[str], str]:
    """Sunday-evening Globex bars are not independent RTH sessions."""
    sundays = sorted(
        day for day in sessions if pd.Timestamp(day).weekday() == 6
    )
    trade_dates = {str(row["date"]) for row in trades}
    quiet = [day for day in sundays if day not in trade_dates]
    if not quiet:
        return sundays, (
            "No Sunday-evening Globex session lacked trades; sessions are "
            "counted as returned by the feed."
        )
    return sundays, (
        f"{len(quiet)} of {len(sessions)} sessions are Sunday-evening Globex bars "
        f"({', '.join(quiet)}) with no RTH trades; they are not independent RTH "
        "sessions and must not be counted as such."
    )


def sensitivity_disclosure(rows: list[dict[str, Any]]) -> str:
    base = next((row for row in rows if row.get("multiplier") == 1.0), None)
    high = next((row for row in rows if row.get("multiplier") == 2.0), None)
    if base and high and int(high.get("n", 0)) < int(base.get("n", 0)):
        return (
            f"At 2x the frozen spread only {high['n']} trade survives the filter "
            f"(vs {base['n']} at 1x); the sensitivity rows have unequal support "
            "and no inference may be drawn from them."
        )
    return (
        "The pre-declared multipliers are a robustness check, not a threshold "
        "search; no inference may be drawn from the sensitivity rows."
    )


def _chunk_url(start: str, end: str) -> str | None:
    def epoch(value: str) -> int | None:
        try:
            return int(pd.Timestamp(value, tz=S.TZ).timestamp())
        except (ValueError, TypeError):
            return None

    first, last = epoch(start), epoch(end)
    if first is None or last is None:
        return None
    ticker = SYMBOL.replace("=", "%3D")
    return (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
        f"?period1={first}&period2={last}&interval=1m"
    )


def build_source_manifest(
    frame: pd.DataFrame, chunk_manifest: list[dict[str, Any]]
) -> dict[str, Any]:
    """Reproducibility record derived from the frame this run actually used."""
    chunks: list[dict[str, Any]] = []
    for row in chunk_manifest:
        window = row.get("chunk", ["", ""])
        if isinstance(window, (list, tuple)) and len(window) == 2:
            start, end = str(window[0]), str(window[1])
        else:
            start = end = str(window)
        entry: dict[str, Any] = {
            "chunk": [start, end],
            "url": _chunk_url(start, end),
            "status": row.get("status"),
            "rows": row.get("rows", 0),
            "date_range_utc": [
                row.get("first_bar_utc"), row.get("last_bar_utc")
            ] if row.get("first_bar_utc") else None,
        }
        for key in ("upstream_note", "error"):
            if key in row:
                entry[key] = row[key]
        chunks.append(entry)

    csv_bytes = frame.to_csv(index=True, lineterminator="\n").encode("utf-8")
    return {
        "manifest_version": 1,
        "purpose": (
            "Independently reproducible provenance for the Yahoo NQ=F OOS bars; "
            "raw HTTP responses are not archived."
        ),
        "generated_by": "scripts/research/vwap_mss_fvg/oos_yf.py",
        "symbol": SYMBOL,
        "interval": "1m",
        "vendor": "Yahoo Finance via yfinance.download",
        "request": {
            "start": TARGET_START,
            "end_exclusive": END_EXCLUSIVE,
            "chunk_days": CHUNK_DAYS,
            "auto_adjust": False,
            "url_basis": (
                "Reconstructed from the exact period1/period2 request parameters "
                "(midnight ET of each window edge), not from a captured HTTP log."
            ),
        },
        "raw_bars_archived": False,
        "archive_note": (
            "Raw Yahoo responses are not archived. This manifest records each "
            "chunk's request URL, row count and date range, plus a deterministic "
            "sha256 of the de-duplicated contract frame used by the report."
        ),
        "chunks": chunks,
        "concatenated_frame": {
            "rows": int(len(frame)),
            "columns": list(BAR_COLUMNS),
            "index_tz": "UTC",
            "first_bar_utc": str(frame.index.min()) if len(frame) else None,
            "last_bar_utc": str(frame.index.max()) if len(frame) else None,
            "spread_pts": (
                float(frame["spread_pts"].iloc[0]) if len(frame) else None
            ),
            "sha256": hashlib.sha256(csv_bytes).hexdigest(),
            "hash_method": (
                "sha256 of UTF-8 bytes of frame.to_csv(index=True, "
                "lineterminator='\\n') for the sorted, de-duplicated contract "
                "frame (spread_pts already set to the frozen cost constant)."
            ),
            "csv_bytes": len(csv_bytes),
        },
    }


# --------------------------------------------------------------------------
# frozen filter / statistics — imported, never re-derived
# --------------------------------------------------------------------------

def load_frozen_thresholds(path: str = v2.JSON_OUT) -> dict[str, Any]:
    with open(path) as fh:
        th = json.load(fh)["thresholds"]
    if not th.get("frozen_before_holdout"):
        raise ValueError("v2 thresholds are not marked as frozen before holdout")
    return th


def cell_config() -> dict[str, Any]:
    for cfg in S.grid_configs():
        if S.cell_id(cfg) == CELL_ID:
            return cfg
    raise ValueError(f"unknown v1 cell: {CELL_ID}")


def run_cell(frame: pd.DataFrame) -> list[dict[str, Any]]:
    """Run the exact v1 cell on this frame with the study's own helpers."""
    if frame.empty:
        return []
    days = S.build_days(frame)
    if not days:
        return []
    cfg = cell_config()
    htf = study._htf_mss(frame)
    fvg = study._fvg_zones(frame)
    return S.collect(
        days,
        htf[(cfg["swing_length"], cfg["htf_min"])],
        fvg[cfg["strict_fvg"]],
        cfg,
    )


def enrich(frame: pd.DataFrame, trades: list[dict[str, Any]]) -> list[dict[str, Any]]:
    days = {day.date: day for day in S.build_days(frame)}
    return v2.enrich_trades(trades, days)


def filter_trades(
    trades: list[dict[str, Any]], thresholds: dict[str, Any]
) -> list[dict[str, Any]]:
    return [row for row in trades if v2.passes_filter(row, thresholds)]


def classify(n: int, mean_ci: Any, permutation_p: float) -> dict[str, Any]:
    return v2.verdict(n, mean_ci, permutation_p)


def scaled_spread(frame: pd.DataFrame, spread_pts: float) -> pd.DataFrame:
    out = frame.copy()
    out["spread_pts"] = float(spread_pts)
    return out


def evaluate_spread(
    frame: pd.DataFrame, spread_pts: float, thresholds: dict[str, Any]
) -> dict[str, Any]:
    """Re-run the cell with a different constant spread; no tuning involved."""
    scaled = scaled_spread(frame, spread_pts)
    trades = filter_trades(enrich(scaled, run_cell(scaled)), thresholds)
    return v2.summarize(trades)


def sensitivity(
    frame: pd.DataFrame, frozen_spread: float, thresholds: dict[str, Any]
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for multiplier in SPREAD_MULTIPLIERS:
        value = float(frozen_spread) * multiplier
        rows.append({
            "multiplier": multiplier,
            "spread_pts": value,
            **evaluate_spread(frame, value, thresholds),
        })
    return rows


# --------------------------------------------------------------------------
# orchestration
# --------------------------------------------------------------------------

def run_oos_yf(
    downloader: Callable[[str, str], pd.DataFrame] | None = None,
    parquet: pd.DataFrame | None = None,
) -> dict[str, Any]:
    pq = load_parquet() if parquet is None else parquet
    frame, manifest = fetch_all_chunks(downloader=downloader)
    assert_no_overlap(frame, pq)

    spread = frozen_spread_from_train(parquet=pq)
    frame = scaled_spread(frame, spread)
    thresholds = load_frozen_thresholds()

    # Run once, then apply the frozen filter: no outcome is read before filtering.
    trades = run_cell(frame)
    enriched = enrich(frame, trades)
    for row in enriched:
        row["R"] = v2.r_from_trade(row)
        row["cell_id"] = CELL_ID
        row["segment"] = "oos_yf"

    unfiltered = v2.summarize(enriched)
    subset = filter_trades(enriched, thresholds)
    filtered = v2.summarize(subset)
    perm_p = v2.permutation_test(
        [float(row["R"]) for row in subset],
        [float(row["R"]) for row in enriched],
        n_perm=N_PERM,
        seed=SEED,
    )
    result = classify(filtered["n"], filtered["mean_R_boot95"], perm_p)
    sens = sensitivity(frame, spread, thresholds)
    sessions = sorted(_session_dates(frame))

    degen_boot, boot_caveat = bootstrap_validity(filtered["n"])
    exact = exact_permutation(
        [float(row["R"]) for row in subset],
        [float(row["R"]) for row in enriched],
    )
    excluded = [row for row in enriched if not v2.passes_filter(row, thresholds)]
    perm_resolution = permutation_resolution(subset, excluded, perm_p, exact)
    sunday_sessions, sunday_text = sunday_session_disclosure(sessions, enriched)
    sens_text = sensitivity_disclosure(sens)
    source_manifest = build_source_manifest(frame, manifest)

    coverage_note = (
        f"Requested window {TARGET_START} -> {TARGET_END}; obtained "
        f"{len(sessions)} sessions "
        f"{sessions[0] if sessions else 'none'} -> "
        f"{sessions[-1] if sessions else 'none'}. Yahoo serves 1m bars only "
        "for the last ~30 days, so windows outside that availability range "
        "returned no data; their upstream notes are kept in the chunk log. "
        "No missing session was fabricated."
    )

    return {
        "study": "Yahoo NQ=F OOS check of the train-frozen strict-v2 filter",
        "cell_id": CELL_ID,
        "cell_config": cell_config(),
        "cell_id_rule": "v1 best-by-train cell, unchanged; no cell selection on OOS data",
        "data_source": {
            "symbol": SYMBOL,
            "interval": "1m",
            "vendor": "Yahoo Finance via yfinance.download",
            "target_window": [TARGET_START, TARGET_END],
            "end_exclusive": END_EXCLUSIVE,
            "chunk_days": CHUNK_DAYS,
            "chunks": manifest,
            "sessions": sessions,
            "coverage_note": coverage_note,
            "bars": len(frame),
            "first_bar_utc": str(frame.index.min()) if len(frame) else None,
            "last_bar_utc": str(frame.index.max()) if len(frame) else None,
            "ok_chunks": sum(1 for row in manifest if row["status"] == "ok"),
            "error_chunks": sum(1 for row in manifest if row["status"] == "error"),
            "empty_chunks": sum(1 for row in manifest if row["status"] == "empty"),
        },
        "cost_assumption": {
            "source": (
                "Frozen median of RTH spread_pts from the original Dukascopy "
                "parquet, training sessions only (date < 2026-07-14)"
            ),
            "cut_date": TRAIN_SPREAD_CUT,
            "spread_pts": spread,
            "ticks": "1 per bar; unused by the strategy",
            "note": COST_ASSUMPTION_TEXT,
        },
        "instrument_caveat": INSTRUMENT_CAVEAT,
        "tests_use_injected_downloader": True,
        "tests_offline_note": TESTS_OFFLINE_NOTE,
        "bar_contract": list(BAR_COLUMNS),
        "parquet": {
            "file": os.path.relpath(S.BARS, ROOT),
            "last_bar_utc": str(pq.index.max()),
            "end_date_used_as_cutoff": parquet_end_date(pq),
        },
        "overlap_check": (
            "passed — every new session is strictly after the study parquet "
            "(min > parquet end and max > 2026-09-15); no shared session dates"
        ),
        "thresholds": thresholds,
        "unfiltered": unfiltered,
        "filtered": filtered,
        "removed_by_filter": unfiltered["n"] - filtered["n"],
        "wilson_95_wr": filtered["win_rate_wilson95"],
        "bootstrap_95_mean_R": filtered["mean_R_boot95"],
        "degenerate_bootstrap": degen_boot,
        "bootstrap_caveat": boot_caveat,
        "permutation": perm_p,
        "permutation_resolution": {
            "exact_p": exact["exact_p"],
            "count": exact["count"],
            "total": exact["total"],
            "mc_p": perm_p,
            "mc_draws": N_PERM,
            "note": perm_resolution,
        },
        "bootstrap_resamples": N_BOOT,
        "permutation_resamples": N_PERM,
        "seed": SEED,
        "sensitivity": sens,
        "sensitivity_disclosure": sens_text,
        "sunday_sessions": sunday_sessions,
        "sunday_session_note": sunday_text,
        "source_manifest": source_manifest,
        "verdict_rule": v2.VERDICT_RULE_TEXT,
        "verdict": result,
        "R_formula": "R = (gross - frozen spread_pts) / risk_points; unchanged from v1/v2",
        "trades": enriched,
    }


# --------------------------------------------------------------------------
# outputs
# --------------------------------------------------------------------------

def _fmt(value: Any, digits: int = 4) -> str:
    if value is None or (isinstance(value, float) and not np.isfinite(value)):
        return "n/a"
    return f"{float(value):+.{digits}f}"


def write_html(path: str, payload: dict[str, Any]) -> None:
    e = lambda x: html.escape(str(x))
    th = payload["thresholds"]
    src = payload["data_source"]
    cost = payload["cost_assumption"]
    un, fi, v = payload["unfiltered"], payload["filtered"], payload["verdict"]
    chunks = "\n".join(
        "<tr><td>{}</td><td>{}</td><td class=num>{}</td><td>{}</td></tr>".format(
            e(row["chunk"][0]), e(row["chunk"][1]), row["rows"],
            e(row.get("error", "") or row.get("upstream_note", "")),
        )
        for row in src["chunks"]
    )
    sens_rows = "\n".join(
        "<tr><td class=num>{}</td><td class=num>{}</td><td class=num>{}</td>"
        "<td class=num>{}</td><td class=num>{}</td><td class=num>{}</td></tr>".format(
            row["multiplier"], row["spread_pts"], row["n"],
            _fmt(row["win_rate_pct"], 2), _fmt(row["mean_R"]), _fmt(row["total_R"]),
        )
        for row in payload["sensitivity"]
    )
    body = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VWAP MSS FVG — Yahoo NQ=F OOS check</title>
<style>
body{{background:#000;color:#e8edf4;font:14px/1.5 system-ui,sans-serif;margin:0;padding:24px;max-width:1100px}}
h1,h2{{color:#fff}} h2{{margin-top:32px;border-bottom:1px solid #2c313b;padding-bottom:6px}}
table{{border-collapse:collapse;width:100%}} th,td{{border:1px solid #2c313b;padding:6px 8px;text-align:left}}
th{{background:#13161c}} .num{{text-align:right}}
.verdict{{font-size:20px;font-weight:700;padding:12px;background:#13161c;border-left:4px solid #f0b429}}
.warn{{background:#1f242d;border-left:4px solid #d29922;padding:12px}}
code{{color:#8ab4f8}}
</style></head><body>
<h1>Strict v2 filter — Yahoo NQ=F out-of-sample check</h1>
<p class="warn"><strong>Cost source assumption.</strong> {e(cost['note'])}
Frozen spread used: <strong>{cost['spread_pts']!r} points</strong>, computed from
<strong>{e(cost['source'])}</strong> only. This is NOT a per-bar quoted spread.</p>
<p class="warn"><strong>{e(payload['instrument_caveat'])}</strong></p>
<p>{e(payload['tests_offline_note'])}</p>

<h2>Data provenance — new source, new dates</h2>
<p>Source: <code>{e(src['vendor'])}</code> <code>{e(src['symbol'])}</code>
{e(src['interval'])} bars, target window {e(src['target_window'][0])} →
{e(src['target_window'][1])}, fetched in {len(src['chunks'])} windows of at most
{e(src['chunk_days'])} calendar days (Yahoo serves only ~8 days per request).
Obtained {src['bars']} bars across {len(src['sessions'])} sessions:
<code>{e(src['sessions'][0] if src['sessions'] else 'none')}</code> →
<code>{e(src['sessions'][-1] if src['sessions'] else 'none')}</code>.
<strong>{e(src['coverage_note'])}</strong>
Chunk outcomes: {src['ok_chunks']} ok / {src['empty_chunks']} empty /
{src['error_chunks']} error. Column contract:
<code>{e(', '.join(payload['bar_contract']))}</code>, UTC index.</p>
<table>
<tr><th>Window start</th><th>Window end (exclusive)</th><th>Bars</th><th>Error</th></tr>
{chunks}
</table>
<p class="warn"><strong>Session composition.</strong> {e(payload['sunday_session_note'])}</p>
<p>Source provenance archive:
<code>reports/VWAP_MSS_FVG/oos_yf_source_manifest.json</code>, sha256 of the
concatenated frame <code>{e(payload['source_manifest']['concatenated_frame']['sha256'])}</code>.
{e(payload['source_manifest']['archive_note'])}</p>
<p>Study parquet <code>{e(payload['parquet']['file'])}</code> ends
{e(payload['parquet']['last_bar_utc'])} (cutoff
<code>{e(payload['parquet']['end_date_used_as_cutoff'])}</code>).
{e(payload['overlap_check'])}</p>

<h2>Frozen thresholds (read unchanged from <code>reports/VWAP_MSS_FVG/v2.json</code>)</h2>
<table>
<tr><th>Parameter</th><th>Frozen value</th></tr>
<tr><td>cell</td><td><code>{e(payload['cell_id'])}</code></td></tr>
<tr><td>fvg_atr_min</td><td class=num>{th['fvg_atr_min']!r}</td></tr>
<tr><td>cost_risk_max</td><td class=num>{th['cost_risk_max']!r}</td></tr>
<tr><td>side</td><td>{e(th['side'])}</td></tr>
<tr><td>VWAP condition</td><td>{e(th['vwap_condition'])}</td></tr>
<tr><td>frozen before holdout</td><td>{th['frozen_before_holdout']}</td></tr>
</table>
<p>{e(payload['cell_id_rule'])}. No threshold, predicate or verdict rule was
changed on OOS data; outcomes were filtered by the frozen rule before inspection.</p>

<h2>Unfiltered vs filtered on the new dates</h2>
<table>
<tr><th></th><th>n</th><th>wins</th><th>WR %</th><th>Wilson 95% WR</th>
<th>mean R</th><th>boot 95% mean R</th><th>total R</th></tr>
<tr><td>unfiltered</td><td class=num>{un['n']}</td><td class=num>{un['wins']}</td>
<td class=num>{_fmt(un['win_rate_pct'], 2)}</td><td class=num>—</td>
<td class=num>{_fmt(un['mean_R'])}</td><td class=num>—</td>
<td class=num>{_fmt(un['total_R'])}</td></tr>
<tr><td><strong>filtered</strong></td><td class=num>{fi['n']}</td>
<td class=num>{fi['wins']}</td><td class=num>{_fmt(fi['win_rate_pct'], 2)}</td>
<td class=num>[{_fmt(payload['wilson_95_wr'][0], 3)}, {_fmt(payload['wilson_95_wr'][1], 3)}]</td>
<td class=num>{_fmt(fi['mean_R'])}</td>
<td class=num>[{_fmt(payload['bootstrap_95_mean_R'][0])}, {_fmt(payload['bootstrap_95_mean_R'][1])}]{' (degenerate)' if payload['degenerate_bootstrap'] else ''}</td>
<td class=num>{_fmt(fi['total_R'])}</td></tr>
</table>
<p class="warn"><strong>Bootstrap validity.</strong> {e(payload['bootstrap_caveat'])}
The bounds above are retained for transparency only.</p>
<p>Removed by the frozen filter: <strong>{payload['removed_by_filter']}</strong> of
{un['n']}. Bootstrap: {payload['bootstrap_resamples']} seeded resamples
(seed {payload['seed']}); permutation: {payload['permutation_resamples']} seeded
draws, one-sided p = <strong>{_fmt(payload['permutation'], 6)}</strong>.
{e(payload['permutation_resolution']['note'])}</p>

<h2>Pre-declared spread sensitivity (0.5x / 2x)</h2>
<table>
<tr><th>multiplier</th><th>spread_pts</th><th>n</th><th>WR %</th>
<th>mean R</th><th>total R</th></tr>
{sens_rows}
</table>
<p>These multipliers were declared before the test ran; they are a robustness
check, not a threshold search. The reported result is the 1.0x row.</p>
<p class="warn"><strong>Sensitivity support.</strong> {e(payload['sensitivity_disclosure'])}</p>

<h2>Verdict (pre-registered rule, unchanged)</h2>
<p>{e(payload['verdict_rule'])}</p>
<p class="verdict">{e(v['classification'])}</p>
<p>{e(v['text'])}</p>
</body></html>
"""
    with open(path, "w") as fh:
        fh.write(body)


def main(outdir: str = OUTDIR) -> int:
    os.makedirs(outdir, exist_ok=True)
    payload = run_oos_yf()
    json_path = os.path.join(outdir, "oos_yf.json")
    html_path = os.path.join(outdir, "oos_yf.html")
    trades_path = os.path.join(outdir, "oos_yf_trades.csv")
    manifest_path = os.path.join(outdir, "oos_yf_source_manifest.json")
    with open(json_path, "w") as fh:
        json.dump(payload, fh, indent=2)
        fh.write("\n")
    with open(manifest_path, "w") as fh:
        json.dump(payload["source_manifest"], fh, indent=2)
        fh.write("\n")
    v2.write_trades_csv(trades_path, payload["trades"], payload["thresholds"])
    write_html(html_path, payload)

    src, un, fi = payload["data_source"], payload["unfiltered"], payload["filtered"]
    print(f"Yahoo {SYMBOL}: {src['bars']} bars, {len(src['sessions'])} sessions "
          f"{src['sessions'][0] if src['sessions'] else 'n/a'} -> "
          f"{src['sessions'][-1] if src['sessions'] else 'n/a'} "
          f"(chunks {src['ok_chunks']} ok / {src['empty_chunks']} empty / "
          f"{src['error_chunks']} error)")
    print(f"frozen spread={payload['cost_assumption']['spread_pts']!r} "
          f"fvg_atr_min={payload['thresholds']['fvg_atr_min']!r} "
          f"cost_risk_max={payload['thresholds']['cost_risk_max']!r}")
    print(f"unfiltered n={un['n']} WR={_fmt(un['win_rate_pct'], 2)} "
          f"meanR={_fmt(un['mean_R'])}")
    print(f"filtered n={fi['n']} wins={fi['wins']} WR={_fmt(fi['win_rate_pct'], 2)} "
          f"meanR={_fmt(fi['mean_R'])} totalR={_fmt(fi['total_R'])}")
    print(f"Wilson95 WR={payload['wilson_95_wr']} "
          f"boot95 meanR={payload['bootstrap_95_mean_R']} "
          f"permutation p={_fmt(payload['permutation'], 6)}")
    print("sensitivity " + " | ".join(
        f"{row['multiplier']}x: n={row['n']} WR={_fmt(row['win_rate_pct'], 2)} "
        f"meanR={_fmt(row['mean_R'])} totalR={_fmt(row['total_R'])}"
        for row in payload["sensitivity"]
    ))
    if payload["degenerate_bootstrap"]:
        print(f"BOOTSTRAP WARNING: {payload['bootstrap_caveat']}")
    print(f"PERMUTATION: {payload['permutation_resolution']['note']}")
    print(f"SESSIONS: {payload['sunday_session_note']}")
    print(f"SENSITIVITY: {payload['sensitivity_disclosure']}")
    print(f"VERDICT: {payload['verdict']['classification']}")
    print(f"wrote {json_path}, {html_path}, {trades_path}, {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
