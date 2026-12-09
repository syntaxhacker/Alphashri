#!/usr/bin/env python
"""Fetch Dukascopy ticks / 1-minute candles with dukascopy-node 1.51.1+.

The node library owns the transport: for ``tick`` it requests one file per UTC
hour, for ``m1`` one file per UTC day. This script only records what the library
returns — a refusal is a refusal, never an empty success. Failures have distinct
exit codes so a caller can tell WAF blocks (2) from rate limits (3), bad config
(4) and genuine empty data (5).

Tick output is a flat JSON array of the library's tick objects, one file per UTC
date, matching ``scripts/research/double_vwap/build_bars.py::one_file``. Build
bars with that function's ``o/h/l/c/vol/ticks/spread_pts`` schema; this script
deliberately does not implement a second bar builder.

Usage:
    .venv/bin/python scripts/research/duka_fetch.py \\
        --instrument usatechidxusd --from 2025-07-02 --to 2025-07-03 \\
        --timeframe tick --out-dir experiments/data/duka_cache \\
        --manifest experiments/data/duka_cache/manifest.json

Exit codes:
    0  fetched data (files + manifest written)
    1  unexpected / transport failure (node missing, timeout, undecodable output)
    2  DukascopyAccessDeniedError / HTTP 403 — WAF refused this host
    3  RateLimitError / HTTP 429 — honour retryAfterMs
    4  validation error (bad CLI dates or library validationErrors)
    5  empty response — weekend/holiday/WAF; nothing written
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]  # scripts/research -> repository root

REQUEST_OPTIONS: dict[str, Any] = {
    "format": "json",
    "retryCount": 3,
    "rateLimitRetryCount": 3,
    "retryOnEmpty": True,
    "failAfterRetryCount": True,
    "batchSize": 4,
    "requestIntervalMs": 250,
    "pauseBetweenBatchesMs": 1500,
}

URL_RE = re.compile(r"https?://[^\s\"'<>]+")


class _Parser(argparse.ArgumentParser):
    """Keep exit code 2 reserved for the 403 diagnostic, never for usage errors."""

    def error(self, message: str) -> None:
        self.print_usage(sys.stderr)
        print(f"error: {message}", file=sys.stderr)
        raise SystemExit(4)


def resolve_instrument(value: str) -> str:
    """Map human instrument spellings onto the library's lowercase ids."""
    return re.sub(r"[./\-]", "", value.strip()).lower()


def _requested_dates(from_date: str, to_date: str) -> list[str]:
    try:
        start = date.fromisoformat(from_date)
        end = date.fromisoformat(to_date)
    except ValueError as exc:
        raise ValueError(f"--from/--to must be YYYY-MM-DD: {exc}") from exc
    if end < start:
        raise ValueError("--to must not precede --from")
    return [(start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1)]


def build_js(config: dict[str, Any]) -> str:
    """Return the exact ``node -e`` source; dates stay strings in the JS object."""
    if "dates" not in config:
        config = {
            **{k: v for k, v in config.items() if k not in ("from", "to")},
            "dates": {"from": config["from"], "to": config["to"]},
        }
    config = {**REQUEST_OPTIONS, **config}
    return """const { getHistoricalRates } = require('dukascopy-node');
const config = %s;
const version = require('dukascopy-node/package.json').version;
const urlFrom = (text) => { const m = String(text || '').match(/https?:\\/\\/[^\\s"'<>]+/); return m ? m[0] : null; };
(async () => {
  try {
    const data = await getHistoricalRates(config);
    process.stdout.write(JSON.stringify({ ok: true, version, options: config, data }));
  } catch (err) {
    const e = err || {};
    process.stdout.write(JSON.stringify({
      ok: false,
      version,
      options: config,
      error: {
        name: e.name || null,
        code: e.code || null,
        status: e.status == null ? null : e.status,
        message: String(e.message || e),
        url: e.url || urlFrom(e.message),
        retryAfterMs: e.retryAfterMs == null ? null : e.retryAfterMs,
        validationErrors: e.validationErrors || null
      }
    }));
  }
})();
""" % json.dumps(config, ensure_ascii=False)


def _error_code(error: dict[str, Any]) -> int:
    name = str(error.get("name") or "")
    code = str(error.get("code") or "")
    message = str(error.get("message") or "")
    lowered = message.lower()
    if error.get("validationErrors") or name == "ValidationError":
        return 4
    if name == "RateLimitError" or code == "DUKASCOPY_RATE_LIMIT" or error.get("status") == 429:
        return 3
    if (
        name == "DukascopyAccessDeniedError"
        or code == "DUKASCOPY_ACCESS_DENIED"
        or error.get("status") == 403
        or "http 403" in lowered
        or "status code 403" in lowered
    ):
        return 2
    return 1


def _report_error(error: dict[str, Any]) -> int:
    code = _error_code(error)
    message = str(error.get("message") or "unknown Dukascopy error")
    url = str(error.get("url") or "")
    if not url:
        match = URL_RE.search(message)
        url = match.group(0) if match else ""

    if code == 2:
        print(f"Dukascopy request refused (HTTP 403): {url or message}", file=sys.stderr)
        print(
            "Dukascopy WAF refused this host; fetch from an allowed network.",
            file=sys.stderr,
        )
        if error.get("source"):
            print(f"source: {error['source']}", file=sys.stderr)
    elif code == 3:
        retry_after = error.get("retryAfterMs")
        print(
            f"Dukascopy rate limited this host (HTTP 429): {message}",
            file=sys.stderr,
        )
        print(
            "retryAfterMs: "
            + (str(retry_after) if retry_after is not None else "not supplied by server"),
            file=sys.stderr,
        )
    elif code == 4:
        print("Dukascopy validation error:", file=sys.stderr)
        print(json.dumps(error.get("validationErrors"), indent=2), file=sys.stderr)
    else:
        print(f"Dukascopy fetch failed: {message}", file=sys.stderr)
        if url:
            print(f"url: {url}", file=sys.stderr)
    return code


def _atomic_write_text(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _session_date(row: dict[str, Any]) -> str:
    raw = row.get("timestamp")
    try:
        ts = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"row without a numeric timestamp: {raw!r}") from exc
    return datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc).date().isoformat()


def _write_payload(
    data: list[dict[str, Any]],
    requested: list[str],
    slug: str,
    timeframe: str,
    out_dir: Path,
    manifest_path: Path,
    payload: dict[str, Any],
) -> None:
    by_date: dict[str, list[dict[str, Any]]] = {}
    for row in data:
        if not isinstance(row, dict):
            raise ValueError(f"unexpected non-object row in response: {row!r}")
        by_date.setdefault(_session_date(row), []).append(row)

    out_dir.mkdir(parents=True, exist_ok=True)
    days: list[dict[str, Any]] = []
    files_written = 0
    rows_written = 0
    for day in requested:
        rows = by_date.get(day, [])
        if not rows:
            days.append(
                {
                    "date": day,
                    "status": "empty",
                    "count": 0,
                    "file": None,
                    "sha256": None,
                    "error": None,
                }
            )
            continue
        filename = f"{slug}_{day}.json"
        path = out_dir / filename
        body = json.dumps(rows, ensure_ascii=False, separators=(",", ":")) + "\n"
        _atomic_write_text(path, body)
        days.append(
            {
                "date": day,
                "status": "ok",
                "count": len(rows),
                "file": filename,
                "sha256": hashlib.sha256(body.encode("utf-8")).hexdigest(),
                "error": None,
            }
        )
        files_written += 1
        rows_written += len(rows)

    extra = set(by_date) - set(requested)
    if extra:
        print(
            "warning: rows outside the requested range were ignored: "
            + ", ".join(sorted(extra)),
            file=sys.stderr,
        )

    manifest = {
        "instrument": slug,
        "timeframe": timeframe,
        "requested_range": {"from": requested[0], "to": requested[-1]},
        "options": payload.get("options") or {},
        "library_version": payload.get("version") or "unknown",
        "fetched_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "days": days,
        "summary": {"files_written": files_written, "rows_written": rows_written},
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_text(manifest_path, json.dumps(manifest, indent=2) + "\n")
    print(
        f"wrote {files_written} cache file(s), {rows_written} row(s); "
        f"manifest: {manifest_path}"
    )


def main(argv: list[str] | None = None) -> int:
    parser = _Parser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--instrument", required=True, help="library id, e.g. usatechidxusd")
    parser.add_argument("--from", dest="from_date", required=True, help="YYYY-MM-DD (UTC)")
    parser.add_argument("--to", dest="to_date", required=True, help="YYYY-MM-DD (UTC)")
    parser.add_argument("--timeframe", choices=("tick", "m1"), required=True)
    parser.add_argument("--out-dir", required=True, type=Path, help="cache directory")
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument(
        "--dry-run", action="store_true", help="print the exact node -e source; fetch nothing"
    )
    args = parser.parse_args(argv)

    instrument = resolve_instrument(args.instrument)
    try:
        requested = _requested_dates(args.from_date, args.to_date)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 4

    config: dict[str, Any] = {
        "instrument": instrument,
        "dates": {"from": args.from_date, "to": args.to_date},
        "timeframe": args.timeframe,
        **REQUEST_OPTIONS,
    }
    js = build_js(config)
    if args.dry_run:
        print(js)
        return 0

    try:
        proc = subprocess.run(
            ["node", "-e", js],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=600,
        )
    except subprocess.TimeoutExpired:
        print("error: node fetch timed out after 600s", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"error: could not run node: {exc}", file=sys.stderr)
        return 1

    try:
        payload = json.loads(proc.stdout)
    except (json.JSONDecodeError, TypeError):
        print(
            "error: node returned no decodable JSON envelope; "
            f"returncode={proc.returncode}",
            file=sys.stderr,
        )
        if proc.stderr.strip():
            print(proc.stderr.strip(), file=sys.stderr)
        if proc.stdout.strip():
            print(proc.stdout.strip()[:2000], file=sys.stderr)
        return 1

    if not isinstance(payload, dict):
        print("error: unexpected node envelope shape", file=sys.stderr)
        return 1

    if not payload.get("ok"):
        error = payload.get("error")
        if not isinstance(error, dict):
            print("error: node failed without an error detail", file=sys.stderr)
            if proc.stderr.strip():
                print(proc.stderr.strip(), file=sys.stderr)
            return 1
        return _report_error(error)

    data = payload.get("data")
    if not isinstance(data, list):
        print("error: node returned a non-array data payload", file=sys.stderr)
        return 1
    if not data:
        print("empty response (weekend/holiday/WAF); no bars written", file=sys.stderr)
        return 5

    try:
        _write_payload(
            data,
            requested,
            instrument,
            args.timeframe,
            args.out_dir,
            args.manifest,
            payload,
        )
    except ValueError as exc:
        print(f"error: refusing to write cache: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
