#!/usr/bin/env python3
"""Ingest NSE bulk + block deals into a standalone deals dataset.

Endpoint (verified live 2026-12-14):
  GET https://www.nseindia.com/api/historicalOR/bulk-block-short-deals
      ?optionType=bulk_deals|block_deals&from=DD-MM-YYYY&to=DD-MM-YYYY&csv=true

Returns ``text/csv`` (attachment) with quoted columns::

    "Date ","Symbol ","Security Name ","Client Name ","Buy / Sell ",
    "Quantity Traded ","Trade Price / Wght. Avg. Price ","Remarks "

CRITICAL (live-probed): the plain JSON form of this endpoint silently
caps at 70 rows per request -- NSE's own bulk/block page says "This page
displays data upto 70 records only. Kindly download the csv file for
more records." Bulk days run 40-244 rows, so the JSON form would lose
most rows with no error. This script therefore requests ``csv=true``
(full result set; a full quarter returned 6,690 bulk rows) and only
uses the JSON ``BD_*`` parser as a fallback if the server ever answers
JSON anyway (flagged as possibly truncated when exactly 70 rows).

Session: NSE needs cookies. Warm up GET /all-reports with a browser UA
in the same httpx session first (live: /all-reports -> 200, the site
root -> 403). On 401/403 the session is re-warmed once and the chunk
retried once; a second 401/403 (or any 429) aborts the whole run with
the exact status codes printed -- no hammering, no partial writes.

Outputs (separate dataset; NOT merged into the lb500 pkls -- that is
another lane):
  experiments/data/features/nse_deals.csv
    date,symbol,kind,client,side,qty,price,value_lacs,remarks
  experiments/data/features/nse_deals_agg_daily.csv
    date,symbol,bulk_buy_lacs,bulk_sell_lacs,bulk_net_lacs,
    block_buy_lacs,block_sell_lacs,block_net_lacs,n_bulk,n_block

``value_lacs = qty * price / 100000`` (rupees -> lakhs).

Aggregation (documented): per symbol-day gross sums by kind x side,
plus net = buy - sell. A crossed/off-market trade appears twice at the
same price -- one client's SELL and another's BUY for the same qty
(bulk "crossed" rows can even be the same client on both sides). Gross
buy+sell would double-count that turnover, so ``net`` cancels the
matched crossed quantity and isolates directional flow, while the
gross columns preserve the total disclosed volume. No per-client
netting is done before aggregation.

Chunking: calendar months (live: monthly Jan-2025 = 1,472 bulk rows
and a full quarter both succeed; monthly keeps each response modest).
Re-runs are idempotent: existing rows inside ``--start..--end`` are
replaced by the freshly fetched ones, rows outside the range are kept.

Usage:
  python scripts/ingest_nse_deals.py --start 2025-01-01 --end 2026-12-14
  python scripts/ingest_nse_deals.py --start 2026-12-14 --end 2026-12-14 --dry-run
"""
from __future__ import annotations

import argparse
import calendar
import csv
import io
import json
import os
import sys
import time
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

from common.numbers import float_or_default  # noqa: E402

API_URL = "https://www.nseindia.com/api/historicalOR/bulk-block-short-deals"
WARMUP_URL = "https://www.nseindia.com/all-reports"
ROOT_URL = "https://www.nseindia.com/"
# NOTE: do not advertise "br" -- httpx without the brotli extra returns
# undecodable bytes for this endpoint (live-probed 2026-12-14).
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
}
KINDS = {"bulk": "bulk_deals", "block": "block_deals"}
DEFAULT_OUT_DIR = (
    Path(__file__).resolve().parents[1] / "experiments" / "data" / "features"
)
DEALS_COLUMNS = [
    "date", "symbol", "kind", "client", "side",
    "qty", "price", "value_lacs", "remarks",
]
AGG_COLUMNS = [
    "date", "symbol",
    "bulk_buy_lacs", "bulk_sell_lacs", "bulk_net_lacs",
    "block_buy_lacs", "block_sell_lacs", "block_net_lacs",
    "n_bulk", "n_block",
]
JSON_DISPLAY_CAP = 70  # NSE JSON form silently truncates at 70 rows


class BlockedError(RuntimeError):
    """Portal hard-blocked (401/403 after re-warmup, or 429)."""


# ---------------------------------------------------------------------------
# Parsing / normalisation (no network)
# ---------------------------------------------------------------------------

def _parse_date(value) -> str:
    from datetime import datetime

    text = str(value).strip().upper()
    for fmt in ("%d-%b-%Y", "%d-%b-%y", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    raise ValueError(f"unparsable deal date: {value!r}")


_UNPARSEABLE = object()


def _parse_deal_number(value) -> float:
    """NSE qty/price parser: Indian-grouped strings, ``-``/empty/None -> NaN.

    Coercion delegates to common.numbers.float_or_default with a sentinel
    default, so unparsable wire values still fail loud (ValueError) instead
    of silently becoming NaN/0, while a genuine NaN/inf passes through.
    """
    if value is None:
        return float("nan")
    if isinstance(value, str):
        value = value.strip().replace(",", "")
        if value in ("", "-"):
            return float("nan")
    parsed = float_or_default(value, default=_UNPARSEABLE)  # type: ignore[arg-type]
    if parsed is _UNPARSEABLE:
        raise ValueError(f"unparsable deal number: {value!r}")
    return parsed


def _norm_remarks(value) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    return "" if text == "-" else text  # "-" is NSE's no-remark sentinel


def _normalize(date_v, symbol, client, side, qty, price, remarks, kind) -> dict:
    qty_f = _parse_deal_number(qty)
    price_f = _parse_deal_number(price)
    return {
        "date": _parse_date(date_v),
        "symbol": str(symbol or "").strip().upper(),
        "kind": kind,
        "client": str(client or "").strip(),
        "side": str(side or "").strip().upper(),
        "qty": qty_f,
        "price": price_f,
        "value_lacs": qty_f * price_f / 100_000.0,
        "remarks": _norm_remarks(remarks),
    }


def parse_json_rows(payload, kind: str) -> list[dict]:
    """Normalise the JSON ``{"data": [{BD_*, ...}]}`` form (fallback path)."""
    rows = payload.get("data") if isinstance(payload, dict) else payload
    out = []
    for row in rows or []:
        out.append(_normalize(
            row.get("BD_DT_DATE"), row.get("BD_SYMBOL"),
            row.get("BD_CLIENT_NAME"), row.get("BD_BUY_SELL"),
            row.get("BD_QTY_TRD"), row.get("BD_TP_WATP"),
            row.get("BD_REMARKS"), kind,
        ))
    return out


def parse_csv_text(text: str, kind: str) -> list[dict]:
    """Normalise the ``csv=true`` download (primary path).

    The file starts with a BOM and quoted, space-padded headers
    (``"Date ","Symbol ",...``); ``utf-8-sig`` + stripped fieldnames
    handle both. Header-only input (no deals in range) -> [].
    """
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    if not reader.fieldnames:
        return []
    reader.fieldnames = [(name or "").strip().strip('"') for name in reader.fieldnames]
    out = []
    for row in reader:
        if not (row.get("Date") or "").strip():
            continue
        out.append(_normalize(
            row.get("Date"), row.get("Symbol"), row.get("Client Name"),
            row.get("Buy / Sell"), row.get("Quantity Traded"),
            row.get("Trade Price / Wght. Avg. Price"),
            row.get("Remarks"), kind,
        ))
    return out


def parse_payload(content, kind: str) -> tuple[list[dict], str]:
    """Dispatch on payload shape. Returns (rows, format_used)."""
    if isinstance(content, bytes):
        text = content.decode("utf-8-sig", errors="replace")
    else:
        text = str(content)
    stripped = text.lstrip("\ufeff \t\r\n")
    if stripped.startswith("{") or stripped.startswith("["):
        return parse_json_rows(json.loads(text), kind), "json"
    return parse_csv_text(text, kind), "csv"


# ---------------------------------------------------------------------------
# Aggregation (no network)
# ---------------------------------------------------------------------------

def aggregate(rows: list[dict]) -> list[dict]:
    """Per symbol-day gross buy/sell (lacs) by kind, net = buy - sell.

    Crossed-party quantity appears on both sides at the same price, so
    it cancels in ``net`` but is preserved in the gross columns (see
    module docstring). ``n_bulk``/``n_block`` count all rows of the kind
    for that symbol-day (any side).
    """
    groups: dict[tuple[str, str], dict] = {}
    for row in rows:
        key = (row["date"], row["symbol"])
        g = groups.setdefault(key, {
            "date": row["date"], "symbol": row["symbol"],
            "bulk_buy_lacs": 0.0, "bulk_sell_lacs": 0.0,
            "block_buy_lacs": 0.0, "block_sell_lacs": 0.0,
            "n_bulk": 0, "n_block": 0,
        })
        kind = row["kind"]
        if kind not in KINDS:
            continue
        g[f"n_{kind}"] += 1
        if row["side"] == "BUY":
            g[f"{kind}_buy_lacs"] += row["value_lacs"]
        elif row["side"] == "SELL":
            g[f"{kind}_sell_lacs"] += row["value_lacs"]
    out = []
    for key in sorted(groups):
        g = groups[key]
        g["bulk_net_lacs"] = g["bulk_buy_lacs"] - g["bulk_sell_lacs"]
        g["block_net_lacs"] = g["block_buy_lacs"] - g["block_sell_lacs"]
        out.append(g)
    return out


# ---------------------------------------------------------------------------
# Chunking (no network)
# ---------------------------------------------------------------------------

def month_chunks(start: date, end: date) -> list[tuple[date, date]]:
    """Split [start, end] into calendar-month chunks (inclusive)."""
    if start > end:
        raise ValueError(f"start {start} after end {end}")
    chunks = []
    cur = start
    while cur <= end:
        last_day = calendar.monthrange(cur.year, cur.month)[1]
        chunk_end = min(date(cur.year, cur.month, last_day), end)
        chunks.append((cur, chunk_end))
        cur = chunk_end + timedelta(days=1)
    return chunks


def effective_pause(pause: float) -> float:
    """NSE pacing floor: never request faster than 0.5s apart."""
    return max(float(pause), 0.5)


# ---------------------------------------------------------------------------
# Fetching (network; client injected for tests)
# ---------------------------------------------------------------------------

def warmup(client, sleep=time.sleep) -> list[int]:
    """GET /all-reports (sets session cookies); fall back to site root.

    Returns the HTTP statuses seen. Status is informational here --
    the real gate is the API call that follows.
    """
    statuses = []
    for url in (WARMUP_URL, ROOT_URL):
        try:
            resp = client.get(
                url, headers={**HEADERS, "Accept": "text/html"}, timeout=30
            )
            statuses.append(resp.status_code)
        except Exception:  # noqa: BLE001 - warmup is best-effort
            statuses.append(-1)
        sleep(0.5)
        if statuses[-1] == 200:
            break
    return statuses


def fetch_chunk(client, kind: str, chunk_start: date, chunk_end: date,
                sleep=time.sleep, retries: int = 2) -> tuple[list[dict], dict]:
    """Fetch one (kind, month-chunk). Re-warms once on 401/403.

    Raises BlockedError on persistent 401/403 or any 429 (exact codes
    in the message). Transient network/5xx errors retry with backoff.
    """
    option = KINDS[kind]
    url = (
        f"{API_URL}?optionType={option}"
        f"&from={chunk_start:%d-%m-%Y}&to={chunk_end:%d-%m-%Y}&csv=true"
    )
    headers = {
        **HEADERS, "Accept": "*/*",
        "Referer": "https://www.nseindia.com/products/content/all-reports",
    }
    statuses: list[int] = []
    rewarm_pending = True
    attempt = 0
    while True:
        attempt += 1
        try:
            resp = client.get(url, headers=headers, timeout=60)
        except Exception as exc:  # noqa: BLE001 - transient retry wrapper
            if attempt > retries:
                raise RuntimeError(
                    f"fetch failed {kind} {chunk_start}..{chunk_end}: {exc}"
                ) from exc
            sleep(1.5 * attempt)
            continue
        statuses.append(resp.status_code)
        if resp.status_code == 200:
            rows, fmt = parse_payload(resp.content, kind)
            info = {
                "statuses": statuses, "format": fmt, "rows": len(rows),
                "truncated_possible": fmt == "json" and len(rows) >= JSON_DISPLAY_CAP,
            }
            return rows, info
        if resp.status_code in (401, 403) and rewarm_pending:
            rewarm_pending = False
            warmup(client, sleep=sleep)
            continue
        if resp.status_code in (401, 403, 429):
            raise BlockedError(
                f"NSE blocked {kind} {chunk_start}..{chunk_end}: "
                f"statuses={statuses} (after one re-warmup); aborting, no writes"
            )
        if resp.status_code >= 500 and attempt <= retries:
            sleep(1.5 * attempt)
            continue
        raise RuntimeError(
            f"fetch failed {kind} {chunk_start}..{chunk_end}: "
            f"status={resp.status_code} statuses={statuses}"
        )


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------

def _fmt_qty(qty: float) -> str:
    return str(int(qty)) if float(qty).is_integer() else ("%f" % qty).rstrip("0").rstrip(".")


def _fmt_trim(value: float) -> str:
    return ("%f" % value).rstrip("0").rstrip(".") or "0"


def read_existing_deals(path: Path) -> list[dict]:
    """Load a previously written nse_deals.csv (our own format)."""
    if not path.exists():
        return []
    with open(path, newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames != DEALS_COLUMNS:
            raise ValueError(
                f"{path}: unexpected header {reader.fieldnames}, expected {DEALS_COLUMNS}"
            )
        rows = []
        for row in reader:
            rows.append({
                "date": row["date"], "symbol": row["symbol"],
                "kind": row["kind"], "client": row["client"],
                "side": row["side"], "qty": _parse_deal_number(row["qty"]),
                "price": _parse_deal_number(row["price"]),
                "value_lacs": _parse_deal_number(row["value_lacs"]),
                "remarks": row["remarks"] or "",
            })
        return rows


def sort_deals(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (
        r["date"], r["symbol"], r["kind"], r["client"], r["side"],
        r["qty"], r["price"],
    ))


def write_csv_atomic(path: Path, columns: list[str], dict_rows: list[dict],
                     formatter) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh, lineterminator="\n")
        writer.writerow(columns)
        for row in dict_rows:
            writer.writerow(formatter(row))
    os.replace(tmp, path)


def write_outputs(out_dir: Path, rows: list[dict]) -> dict:
    rows = sort_deals(rows)
    agg = aggregate(rows)
    write_csv_atomic(
        out_dir / "nse_deals.csv", DEALS_COLUMNS, rows,
        lambda r: [
            r["date"], r["symbol"], r["kind"], r["client"], r["side"],
            _fmt_qty(r["qty"]), _fmt_trim(r["price"]),
            f"{r['value_lacs']:.6f}", r["remarks"],
        ],
    )
    write_csv_atomic(
        out_dir / "nse_deals_agg_daily.csv", AGG_COLUMNS, agg,
        lambda g: [
            g["date"], g["symbol"],
            f"{g['bulk_buy_lacs']:.6f}", f"{g['bulk_sell_lacs']:.6f}",
            f"{g['bulk_net_lacs']:.6f}",
            f"{g['block_buy_lacs']:.6f}", f"{g['block_sell_lacs']:.6f}",
            f"{g['block_net_lacs']:.6f}",
            g["n_bulk"], g["n_block"],
        ],
    )
    return {"deals_rows": len(rows), "agg_rows": len(agg)}


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--start", required=True, help="YYYY-MM-DD")
    ap.add_argument("--end", required=True, help="YYYY-MM-DD")
    ap.add_argument("--pause", type=float, default=0.5,
                    help="seconds between requests (floor 0.5)")
    ap.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    ap.add_argument("--dry-run", action="store_true",
                    help="fetch and report counts; write nothing")
    args = ap.parse_args(argv)

    start = date.fromisoformat(args.start)
    end = date.fromisoformat(args.end)
    pause = effective_pause(args.pause)
    out_dir = Path(args.out_dir)
    chunks = month_chunks(start, end)

    import httpx

    fetched: list[dict] = []
    report = {
        "chunks_ok": 0, "chunks_empty": 0, "json_truncated_possible_chunks": 0,
        "rows_bulk": 0, "rows_block": 0, "statuses_seen": defaultdict(int),
    }
    try:
        with httpx.Client(headers=HEADERS, timeout=60, follow_redirects=True) as client:
            print(f"warmup statuses={warmup(client)}", flush=True)
            time.sleep(pause)
            for kind in ("bulk", "block"):
                for chunk_start, chunk_end in chunks:
                    rows, info = fetch_chunk(client, kind, chunk_start, chunk_end)
                    for status in info["statuses"]:
                        report["statuses_seen"][str(status)] += 1
                    if info["truncated_possible"]:
                        report["json_truncated_possible_chunks"] += 1
                        print(
                            f"WARNING {kind} {chunk_start}..{chunk_end}: JSON "
                            f"fallback returned {info['rows']} rows "
                            f"(display cap {JSON_DISPLAY_CAP}); may be truncated",
                            flush=True,
                        )
                    dates = [r["date"] for r in rows]
                    print(
                        f"{kind} {chunk_start}..{chunk_end} ok rows={len(rows)} "
                        f"format={info['format']} statuses={info['statuses']}"
                        + (f" dates={min(dates)}..{max(dates)}" if dates else " (empty)"),
                        flush=True,
                    )
                    report["chunks_ok" if rows else "chunks_empty"] += 1
                    report[f"rows_{kind}"] += len(rows)
                    fetched.extend(rows)
                    time.sleep(pause)
    except BlockedError as exc:
        print(f"BLOCKED: {exc}", flush=True)
        print("REPORT", dict(report), "statuses_seen=", dict(report["statuses_seen"]),
              flush=True)
        print("No files written (abort-with-report).", flush=True)
        return 2
    except RuntimeError as exc:
        print(f"FETCH FAILED: {exc}", flush=True)
        print("REPORT", dict(report), "statuses_seen=", dict(report["statuses_seen"]),
              flush=True)
        print("No files written (abort-with-report).", flush=True)
        return 2

    existing = read_existing_deals(out_dir / "nse_deals.csv")
    kept = [r for r in existing if not (args.start <= r["date"] <= args.end)]
    merged = kept + fetched
    totals = {
        **{k: v for k, v in report.items() if k != "statuses_seen"},
        "statuses_seen": dict(report["statuses_seen"]),
        "existing_kept_outside_range": len(kept),
        "merged_rows": len(merged),
        "date_min": min((r["date"] for r in merged), default=None),
        "date_max": max((r["date"] for r in merged), default=None),
    }
    if args.dry_run:
        print("TOTALS (dry-run, nothing written)", totals, flush=True)
        return 0
    stats = write_outputs(out_dir, merged)
    print("TOTALS", totals, stats, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
