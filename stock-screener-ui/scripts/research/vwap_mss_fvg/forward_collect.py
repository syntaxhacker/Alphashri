#!/usr/bin/env python
"""Repeatable forward collection of NY-session NQ=F / MNQ=F 1m bars.

The loop verdict in ``reports/VWAP_MSS_FVG/LOOP/DELIVERABLE.md`` is that further
parameter search is unjustified: the bottleneck is unseen data. This module adds
a data-collection lane only. It never runs a strategy, never tunes a threshold
and never writes a bar that the vendor did not return.

The Yahoo chunk loader is imported from :mod:`oos_yf` (``chunk_windows`` and
``frame_from_yahoo``). Only the symbol-specific ``yf.download`` call and the
append/dedupe layer are local, because the imported loader is pinned to NQ=F and
to a frozen spread constant. Yahoo publishes no bid/ask, so ``spread_pts`` is
NaN in every stored bar; any backtest over these files must declare its own
assumed spread. That obligation is written into every manifest.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import io
import json
import os
import sys
from contextlib import redirect_stderr
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Sequence

import pandas as pd

import yfinance as yf

from .oos_yf import BAR_COLUMNS, chunk_windows, frame_from_yahoo

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

DEFAULT_SYMBOLS: tuple[str, ...] = ("NQ=F", "MNQ=F")
DEFAULT_DAYS = 7
YAHOO_1M_CEILING_DAYS = 8
MAX_REQUEST_DAYS = 7  # one request, with a day of headroom under the ceiling

DEFAULT_OUT_DIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "forward")
DEFAULT_MANIFEST = os.path.join(DEFAULT_OUT_DIR, "manifest.json")
SCHEMA = "vwap_mss_fvg_forward_collect/v1"

# Novelty is judged against the OOS window already consumed by W15/W16. A
# successful download is an infrastructure PASS even when the bars are not new
# evidence; the two claims are kept separate on purpose.
PRIOR_OOS_WINDOWS = ["W15/W16: 2026-11-06→2026-11-27 ET"]
PRIOR_OOS_START = pd.Timestamp("2026-11-06", tz="America/New_York").date()
PRIOR_OOS_END = pd.Timestamp("2026-11-27", tz="America/New_York").date()
OVERLAP_LABEL = "OVERLAP_WITH_EXISTING_OOS"
OVERLAP_REASON = (
    "collector ran 2026-11-29 before the 2026-11-30 US session; "
    "re-downloaded the already-tested Nov 22–27 window"
)
NO_EVIDENCE = "NONE — no unseen sessions; do not use as a holdout"
USABLE_EVIDENCE = "USABLE — sessions outside the W15/W16 OOS window; spread still assumed"

SPREAD_SOURCE = "not_observed — must be assumed when running backtests"
TICKS_SOURCE = "oos_yf loader convention: ticks=1 per bar; Yahoo publishes no tick count"
INDEX_SOURCE = "tz-aware UTC DatetimeIndex named 't', persisted in parquet"
FABRICATION = {
    "synthesised_bars": False,
    "note": (
        "Only rows returned by the vendor downloader are stored. Rows with "
        "non-finite or non-positive OHLC are dropped by the imported "
        "frame_from_yahoo; no timestamp, price or volume is invented."
    ),
}

Downloader = Callable[[str, str, str], pd.DataFrame]


# ---------------------------------------------------------------------------
# vendor adapter (the only yfinance call in this module)
# ---------------------------------------------------------------------------

def yahoo_downloader(symbol: str) -> Callable[[str, str], pd.DataFrame]:
    """Return the ``(start, end) -> raw frame`` adapter the loader expects."""

    def fetch(start: str, end: str) -> pd.DataFrame:
        raw = yf.download(
            symbol, start=start, end=end, interval="1m",
            auto_adjust=False, progress=False,
        )
        if raw is None:
            return pd.DataFrame()
        if isinstance(raw.columns, pd.MultiIndex):
            for level in range(raw.columns.nlevels - 1, -1, -1):
                values = set(raw.columns.get_level_values(level))
                if symbol in values:
                    raw = raw.xs(symbol, axis=1, level=level)
                elif len(values) == 1:
                    raw = raw.droplevel(level, axis=1)
                if not isinstance(raw.columns, pd.MultiIndex):
                    break
        return raw

    return fetch


def data_file_name(symbol: str) -> str:
    return f"{symbol.replace('=', '_')}_1m.parquet"


def _is_rate_limit(*parts: Any) -> bool:
    text = " ".join(str(part) for part in parts if part).lower()
    return "429" in text or "too many requests" in text or "rate limit" in text


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(65536), b""):
            digest.update(block)
    return digest.hexdigest()


def _load_existing(path: str) -> pd.DataFrame:
    if not os.path.exists(path):
        return pd.DataFrame(
            {col: pd.Series(dtype=float) for col in BAR_COLUMNS},
            index=pd.DatetimeIndex([], tz="UTC", name="t"),
        )[list(BAR_COLUMNS)]
    frame = pd.read_parquet(path)
    frame.index = pd.to_datetime(frame.index, utc=True)
    frame.index.name = "t"
    return frame.reindex(columns=list(BAR_COLUMNS)).sort_index()


def _write_parquet(frame: pd.DataFrame, path: str) -> None:
    tmp = f"{path}.tmp"
    frame.to_parquet(tmp)
    os.replace(tmp, path)


def _date_range(bars: pd.DataFrame) -> dict[str, str | None]:
    if bars.empty:
        return {"first_utc": None, "last_utc": None}
    return {"first_utc": str(bars.index.min()), "last_utc": str(bars.index.max())}


# ---------------------------------------------------------------------------
# collection
# ---------------------------------------------------------------------------

def collect(
    symbols: Sequence[str] = DEFAULT_SYMBOLS,
    days: int = DEFAULT_DAYS,
    out_dir: str = DEFAULT_OUT_DIR,
    as_of: str | None = None,
    downloader: Downloader | None = None,
) -> dict[str, Any]:
    """Fetch one recent 7-day chunk per symbol and append genuinely new bars."""
    symbols = list(symbols)
    if not symbols:
        raise ValueError("at least one symbol is required")
    days_requested = int(days)
    effective_days = min(max(days_requested, 1), MAX_REQUEST_DAYS)
    end = pd.Timestamp(as_of) if as_of is not None else pd.Timestamp.now(tz="UTC")
    if end.tzinfo is None:
        end = end.tz_localize("UTC")
    end_exclusive = end.tz_convert("UTC").strftime("%Y-%m-%d")
    start = (end.tz_convert("UTC") - timedelta(days=effective_days)).strftime("%Y-%m-%d")

    windows = chunk_windows(start, end_exclusive, days=effective_days)
    if len(windows) != 1:
        raise ValueError(f"expected one recent chunk, got {windows}")

    os.makedirs(out_dir, exist_ok=True)
    fetch: Downloader = downloader or (lambda symbol, s, e: yahoo_downloader(symbol)(s, e))
    per_symbol: dict[str, dict[str, Any]] = {}
    written_files: list[str] = []

    for symbol in symbols:
        path = os.path.join(out_dir, data_file_name(symbol))
        existing = _load_existing(path)
        rows_before = len(existing)
        entry: dict[str, Any] = {
            "status": "error", "rows_fetched": 0, "rows_before": rows_before,
            "rows_after": rows_before, "new_rows": 0,
            "date_range": _date_range(existing.iloc[0:0]),
            "file": path if os.path.exists(path) else None,
            "sha256": _sha256(path) if os.path.exists(path) else None,
            "rate_limited": False, "error": None, "upstream_note": None,
        }

        stderr = io.StringIO()
        try:
            with redirect_stderr(stderr):
                raw = fetch(symbol, windows[0][0], windows[0][1])
            bars = frame_from_yahoo(raw, float("nan"))
        except Exception as exc:  # an upstream failure is not an empty session
            note = " ".join(stderr.getvalue().split())
            limited = _is_rate_limit(exc, note)
            entry.update(
                status="rate_limited" if limited else "error",
                rate_limited=limited,
                error=f"{type(exc).__name__}: {exc}"[:400],
                upstream_note=note[:400] or None,
            )
            per_symbol[symbol] = entry
            continue

        note = " ".join(stderr.getvalue().split())
        entry.update(
            upstream_note=note[:400] or None,
            date_range=_date_range(bars),
            rows_fetched=len(bars),
        )
        if bars.empty:
            entry["status"] = "empty"
            per_symbol[symbol] = entry
            continue

        entry["status"] = "ok"
        fresh = bars[~bars.index.duplicated(keep="first")]
        genuinely_new = fresh[~fresh.index.isin(set(existing.index))]
        combined = pd.concat([existing, fresh], axis=0)
        combined = combined[~combined.index.duplicated(keep="first")].sort_index()
        entry["rows_after"] = len(combined)
        entry["new_rows"] = int(len(genuinely_new))

        if entry["new_rows"]:
            _write_parquet(combined, path)
            entry["file"] = path
            entry["sha256"] = _sha256(path)
            written_files.append(path)
        per_symbol[symbol] = entry

    total_new = sum(row["new_rows"] for row in per_symbol.values())
    totals = {
        "rows_before": sum(row["rows_before"] for row in per_symbol.values()),
        "rows_after": sum(row["rows_after"] for row in per_symbol.values()),
        "new_rows": total_new,
    }
    return annotate_manifest({
        "schema": SCHEMA,
        "symbols": symbols,
        "requested_window": {
            "start": start,
            "end_exclusive": end_exclusive,
            "days": effective_days,
            "days_requested": days_requested,
            "clamped_to_ceiling": days_requested > effective_days,
            "chunk_windows": [[s, e] for s, e in windows],
            "timezone": "UTC",
            "yahoo_1m_request_ceiling_days": YAHOO_1M_CEILING_DAYS,
            "session": "NY-session futures Delayed 1m bars as delivered by Yahoo",
        },
        "fetched_at_utc": datetime.now(timezone.utc).isoformat(),
        "per_symbol": per_symbol,
        "totals": totals,
        "zero_new_rows": total_new == 0,
        "zero_new_rows_statement": (
            "zero new rows were added; no bar file was created or modified"
            if total_new == 0 else None
        ),
        "written_files": written_files,
        "spread_source": SPREAD_SOURCE,
        "ticks_source": TICKS_SOURCE,
        "index": INDEX_SOURCE,
        "fabrication": FABRICATION,
        "library": {
            "vendor": "Yahoo Finance via yfinance.download",
            "loader": "scripts/research/vwap_mss_fvg/oos_yf.py (chunk_windows, frame_from_yahoo)",
            "yfinance_version": getattr(yf, "__version__", "unknown"),
            "chunk_days": effective_days,
            "yahoo_1m_request_ceiling_days": YAHOO_1M_CEILING_DAYS,
            "bar_columns": list(BAR_COLUMNS),
        },
    })


# ---------------------------------------------------------------------------
# novelty: a real download is not necessarily unseen evidence
# ---------------------------------------------------------------------------

def assess_novelty(manifest: dict[str, Any]) -> dict[str, Any]:
    """Label fetched sessions against the OOS window already used by W15/W16."""
    sessions: set[Any] = set()
    for entry in manifest.get("per_symbol", {}).values():
        dr = entry.get("date_range") or {}
        for key in ("first_utc", "last_utc"):
            if dr.get(key):
                sessions.add(pd.Timestamp(dr[key]).tz_convert("America/New_York").date())
    overlaps = any(PRIOR_OOS_START <= day <= PRIOR_OOS_END for day in sessions)
    if overlaps:
        return {
            "novelty": OVERLAP_LABEL,
            "prior_windows": list(PRIOR_OOS_WINDOWS),
            "unseen_session_count": 0,
            "reason": OVERLAP_REASON,
        }
    return {
        "novelty": "UNSEEN_SESSION_WINDOW",
        "prior_windows": list(PRIOR_OOS_WINDOWS),
        "unseen_session_count": len(sessions),
        "reason": (
            "fetched sessions fall outside the W15/W16 OOS window; "
            "spread_pts is still NaN and must be assumed when running backtests"
        ),
    }


def annotate_manifest(manifest: dict[str, Any]) -> dict[str, Any]:
    """Attach novelty + evidence value without changing any measured number."""
    annotated = dict(manifest)
    novelty = manifest.get("novelty") or assess_novelty(manifest)
    annotated["novelty"] = novelty
    annotated["evidence_value"] = (
        NO_EVIDENCE if novelty["novelty"] == OVERLAP_LABEL else USABLE_EVIDENCE
    )
    return annotated


# ---------------------------------------------------------------------------
# W18 evidence + ledger append
# ---------------------------------------------------------------------------

def w18_payload(manifest: dict[str, Any], artifact: str) -> dict[str, Any]:
    """Build the W18 item; a fetch PASS and usable evidence are separate claims."""
    statuses = {row["status"] for row in manifest["per_symbol"].values()}
    new_rows = manifest["totals"]["new_rows"]
    ranges = []
    for symbol, row in manifest["per_symbol"].items():
        dr = row["date_range"]
        if dr and dr.get("first_utc"):
            ranges.append(f"{symbol}: {dr['first_utc']} -> {dr['last_utc']}")
        else:
            ranges.append(f"{symbol}: none ({row['status']})")
    date_range = "; ".join(ranges)
    if "rate_limited" in statuses:
        status = "rate_limited"
    elif "error" in statuses:
        status = "error"
    elif "empty" in statuses:
        status = "empty"
    else:
        status = "ok"

    novelty = manifest.get("novelty") or assess_novelty(manifest)
    evidence_value = (
        NO_EVIDENCE if novelty["novelty"] == OVERLAP_LABEL
        else manifest.get("evidence_value", USABLE_EVIDENCE)
    )
    if new_rows > 0:
        verdict = "PASS"
        note = (
            f"{new_rows} genuine Yahoo 1m bars appended (infrastructure PASS only); "
            f"evidence value {evidence_value}; spread_pts is NaN "
            "(not observed) and must be assumed when running backtests"
        )
    elif "rate_limited" in statuses:
        verdict = "INSUFFICIENT"
        note = "Yahoo returned HTTP 429; no bar was written and no bar was fabricated"
    elif "error" in statuses:
        verdict = "INSUFFICIENT"
        note = "vendor request failed; no bar was written and no bar was fabricated"
    else:
        verdict = "FAIL"
        note = "Yahoo returned an empty payload for every symbol; no bar was written"

    return {
        "id": "W18",
        "topic": "forward_collect",
        "variant": "NQ=F|MNQ=F",
        "gate_result": verdict,
        "numbers": {
            "rows_before": manifest["totals"]["rows_before"],
            "rows_after": manifest["totals"]["rows_after"],
            "new_rows": new_rows,
            "date_range": date_range,
            "status": status,
        },
        "artifact": artifact,
        "note": note,
        "novelty": novelty,
        "evidence_value": evidence_value,
    }


def update_ledger_row(path: str, row_id: str, updates: dict[int, str]) -> None:
    """Correct one existing row IN PLACE under an exclusive flock + fsync."""
    with open(path, "r+", encoding="utf-8") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            lines = handle.readlines()
            matches = [i for i, line in enumerate(lines) if line.startswith(f"| {row_id} |")]
            if len(matches) != 1:
                raise ValueError(f"expected exactly one {row_id} row, found {len(matches)}")
            cells = [cell.strip() for cell in lines[matches[0]].strip().strip("|").split("|")]
            if len(cells) != 7:
                raise ValueError(f"{row_id} row must have exactly 7 columns, got {len(cells)}")
            for index, value in updates.items():
                if index not in range(7):
                    raise ValueError(f"invalid ledger column {index}")
                cells[index] = str(value).replace("\n", " ").replace("\r", " ")
            lines[matches[0]] = "| " + " | ".join(cells) + " |\n"
            handle.seek(0)
            handle.truncate()
            handle.writelines(lines)
            handle.flush()
            os.fsync(handle.fileno())
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def append_ledger_row(path: str, row: Sequence[str]) -> None:
    """Append exactly one row under an exclusive flock, flushed with fsync."""
    cells = [str(value).replace("\n", " ").replace("\r", " ") for value in row]
    if len(cells) != 7:
        raise ValueError(f"ledger row needs exactly 7 columns, got {len(cells)}")
    with open(path, "a+", encoding="utf-8") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            handle.seek(0)
            existing = handle.read()
            if f"| {cells[0]} |" in existing:
                raise ValueError(f"ledger already contains an {cells[0]} row")
            handle.seek(0, os.SEEK_END)
            if existing and not existing.endswith("\n"):
                handle.write("\n")
            handle.write("| " + " | ".join(cells) + " |\n")
            handle.flush()
            os.fsync(handle.fileno())
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _write_json(path: str, payload: dict[str, Any]) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2, ensure_ascii=False, sort_keys=False)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())


def _ledger_row(payload: dict[str, Any], artifact: str, item_path: str) -> list[str]:
    numbers = payload["numbers"]
    result = payload["gate_result"]
    return [
        "W18",
        "W18 — can Yahoo deliver fresh 7-day NY-session 1m NQ=F / MNQ=F bars to extend the sealed holdout?",
        "NQ=F|MNQ=F; Yahoo 1m; most recent 7-day chunk (8-day request ceiling); tz-aware UTC; "
        "spread_pts=NaN (not observed); no strategy variant, no tuning",
        f"{result} (gate a: {'new bars written' if numbers['new_rows'] else '0 new bars'})",
        f"rows_before={numbers['rows_before']} rows_after={numbers['rows_after']} "
        f"new_rows={numbers['new_rows']} status={numbers['status']} date_range={numbers['date_range']}; "
        "no strategy n/WR/mean R/CI/p — data lane only",
        f"scripts/research/vwap_mss_fvg/forward_collect.py, "
        f"tests/test_vwap_mss_fvg_forward_collect.py, {item_path}, {artifact}",
        "retry forward collection when Yahoo unblocks; do not re-tune the frozen rule on existing data",
    ]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--symbols", nargs="+", default=list(DEFAULT_SYMBOLS))
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS)
    parser.add_argument("--out-dir", default=DEFAULT_OUT_DIR)
    parser.add_argument("--manifest", default=DEFAULT_MANIFEST)
    parser.add_argument("--w18", default=None, help="optional W18 item JSON path")
    parser.add_argument("--ledger", default=None, help="optional LEDGER.md path to append one row")
    parser.add_argument("--as-of", default=None, help="UTC end-exclusive date, for reproducible runs")
    args = parser.parse_args(argv)

    manifest = collect(
        symbols=args.symbols, days=args.days, out_dir=args.out_dir, as_of=args.as_of,
    )
    _write_json(args.manifest, manifest)
    payload: dict[str, Any] | None = None
    if args.w18:
        payload = w18_payload(manifest, artifact=args.manifest)
        _write_json(args.w18, payload)
    if args.ledger:
        if payload is None:
            payload = w18_payload(manifest, artifact=args.manifest)
        append_ledger_row(args.ledger, _ledger_row(payload, args.manifest, args.w18 or ""))
    print(
        f"forward_collect: verdict={manifest['totals']['new_rows']} new bars; "
        + " ".join(
            f"{sym}={row['status']}({row['new_rows']} new)"
            for sym, row in manifest["per_symbol"].items()
        )
        + f"; manifest={args.manifest}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
