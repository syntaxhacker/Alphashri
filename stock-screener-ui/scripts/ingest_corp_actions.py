#!/usr/bin/env python3
"""Ingest NSE corporate actions into experiments/data/features/corp_actions.csv.

Source (verified live 2026-12-14): the NSE website JSON API
  GET https://www.nseindia.in/api/corporates-corporateActions
      ?index=equities&from_date=DD-MM-YYYY&to_date=DD-MM-YYYY
after a warm-up GET of https://www.nseindia.in/ (cookie session), with a
browser User-Agent. from_date/to_date filter on exDate. Fields per row:
symbol, comp, exDate, recDate, faceVal, series, isin, subject (free text).

action_type is classified from `subject`:
  dividend  contains 'dividend'
  bonus     contains 'bonus'
  split     'split' / 'sub-division' / 'sub division' / face-value change
  rights    contains 'rights'
  buyback   contains 'buy back' / 'buyback'
  merger    'amalgamation' / 'merger' / 'scheme'
  other     everything else (AGM/EGM, interest payment, ...)

Only equity series EQ/BE are kept (government-securities etc. rows dropped).
Price-affecting types for artefact auditing: dividend, bonus, split, rights,
buyback, merger.

Artefact audit (--audit): scan the lb500 candle cache (read-only) for
single-day |close change| > threshold (default 40%) and report how many are
explained by a price-affecting corporate action with ex_date == that session
date. This validates cleaning backtests: an unexplained -60% day is a data
artefact, an explained one is a bonus/split adjustment.

Usage:
  python scripts/ingest_corp_actions.py --start 2024-01-01 --end 2026-12-14 --pause 0.4
  python scripts/ingest_corp_actions.py --start 2026-12-01 --end 2026-12-14 --audit
"""
from __future__ import annotations

import argparse
import os
import pickle
import re
import sys
import time
from datetime import date
from pathlib import Path

import pandas as pd

API_URL = "https://www.nseindia.in/api/corporates-corporateActions"
WARMUP_URL = "https://www.nseindia.in/"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Accept": "application/json,*/*",
    "Accept-Language": "en-US,en;q=0.9",
}
KEEP_SERIES = {"EQ", "BE"}
PRICE_AFFECTING = {"dividend", "bonus", "split", "rights", "buyback", "merger"}
OUT_COLS = [
    "symbol", "ex_date", "action_type", "ratio", "details",
    "face_val", "series", "isin", "rec_date", "company",
]
DEFAULT_CACHE_DIR = (
    Path(__file__).resolve().parents[1]
    / "experiments" / "data" / "pattern_cache" / "candles" / "1D"
)
DEFAULT_OUT = (
    Path(__file__).resolve().parents[1]
    / "experiments" / "data" / "features" / "corp_actions.csv"
)
_RATIO_RE = re.compile(r"(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)")


def classify_subject(subject: str) -> str:
    s = (subject or "").lower()
    if "dividend" in s:
        return "dividend"
    if "bonus" in s:
        return "bonus"
    if "split" in s or "sub-division" in s or "sub division" in s:
        return "split"
    if "rights" in s:
        return "rights"
    if "buy back" in s or "buyback" in s:
        return "buyback"
    if "amalgamation" in s or "merger" in s or "scheme of arrangement" in s:
        return "merger"
    return "other"


def extract_ratio(subject: str) -> str:
    """'Bonus 1:1' -> '1:1'; face-value splits carry no colon ratio -> ''."""
    m = _RATIO_RE.search(subject or "")
    return f"{m.group(1)}:{m.group(2)}" if m else ""


def _parse_date(value: str) -> str:
    if not value or value == "-":
        return ""
    return pd.to_datetime(value, format="%d-%b-%Y").date().isoformat()


def parse_actions(rows: list[dict]) -> pd.DataFrame:
    """Pure parser: raw NSE API rows -> corp_actions dataframe (EQ/BE only)."""
    records = []
    for row in rows:
        if (row.get("series") or "").strip() not in KEEP_SERIES:
            continue
        subject = row.get("subject") or ""
        records.append(
            {
                "symbol": (row.get("symbol") or "").strip(),
                "ex_date": _parse_date(row.get("exDate") or ""),
                "action_type": classify_subject(subject),
                "ratio": extract_ratio(subject),
                "details": subject.strip(),
                "face_val": (row.get("faceVal") or "").strip(),
                "series": (row.get("series") or "").strip(),
                "isin": (row.get("isin") or "").strip(),
                "rec_date": _parse_date(row.get("recDate") or ""),
                "company": (row.get("comp") or "").strip(),
            }
        )
    frame = pd.DataFrame(records, columns=OUT_COLS)
    return frame.sort_values(["ex_date", "symbol"]).reset_index(drop=True)


def month_chunks(start: date, end: date):
    cur = start
    while cur <= end:
        if cur.month == 12:
            nxt = date(cur.year + 1, 1, 1)
        else:
            nxt = date(cur.year, cur.month + 1, 1)
        yield cur, min(date.fromordinal(nxt.toordinal() - 1), end)
        cur = nxt


def fetch_range(start: date, end: date, pause: float = 0.4, retries: int = 3) -> pd.DataFrame:
    import httpx

    frames: list[pd.DataFrame] = []
    with httpx.Client(headers=HEADERS, timeout=60, follow_redirects=True) as client:
        warm = client.get(WARMUP_URL)
        warm.raise_for_status()
        for chunk_start, chunk_end in month_chunks(start, end):
            params = {
                "index": "equities",
                "from_date": chunk_start.strftime("%d-%m-%Y"),
                "to_date": chunk_end.strftime("%d-%m-%Y"),
            }
            last_exc: Exception | None = None
            payload = None
            for attempt in range(retries):
                try:
                    resp = client.get(API_URL, params=params)
                    resp.raise_for_status()
                    payload = resp.json()
                    break
                except Exception as exc:  # noqa: BLE001 - retry wrapper
                    last_exc = exc
                    time.sleep(1.5 * (attempt + 1))
            if payload is None:
                raise RuntimeError(f"corp-actions fetch failed {chunk_start}..{chunk_end}: {last_exc}")
            frames.append(parse_actions(payload))
            print(f"{chunk_start}..{chunk_end}: {len(payload)} raw rows", file=sys.stderr)
            time.sleep(pause)
    if not frames:
        return pd.DataFrame(columns=OUT_COLS)
    out = pd.concat(frames, ignore_index=True)
    return out.drop_duplicates().sort_values(["ex_date", "symbol"]).reset_index(drop=True)


def session_dates(index) -> list[date]:
    """Cache index (D-1 18:30 UTC) -> IST session dates (index date + 1)."""
    return [(ts.normalize() + pd.Timedelta(days=1)).date() for ts in index]


def find_artefacts(cache_dir: Path, threshold: float = 0.40) -> pd.DataFrame:
    """Cache symbols with a single-day |close change| above threshold."""
    rows = []
    for path in sorted(Path(cache_dir).glob("*.lb500.v3.pkl")):
        symbol = path.name[: -len(".lb500.v3.pkl")]
        try:
            with open(path, "rb") as fh:
                frame = pickle.load(fh)
            closes = frame["close"].astype(float)
        except Exception:  # noqa: BLE001 - skip unreadable frames
            continue
        chg = closes.pct_change(fill_method=None)
        dates = session_dates(closes.index)
        for pos, value in enumerate(chg):
            if pd.notna(value) and abs(value) > threshold:
                rows.append(
                    {
                        "symbol": symbol,
                        "date": dates[pos].isoformat(),
                        "move_pct": round(float(value) * 100.0, 2),
                    }
                )
    return pd.DataFrame(rows, columns=["symbol", "date", "move_pct"])


def explain_artefacts(artefacts: pd.DataFrame, actions: pd.DataFrame) -> pd.DataFrame:
    """Match each artefact to a price-affecting CA with ex_date == date."""
    if artefacts.empty:
        return artefacts.assign(explained=False, action_type="", details="")
    price = actions.loc[actions["action_type"].isin(PRICE_AFFECTING)]
    lookup = {
        (r.symbol, r.ex_date): (r.action_type, r.details)
        for r in price.itertuples()
    }
    explained, types, details = [], [], []
    for r in artefacts.itertuples():
        hit = lookup.get((r.symbol, r.date))
        explained.append(hit is not None)
        types.append(hit[0] if hit else "")
        details.append(hit[1] if hit else "")
    out = artefacts.copy()
    out["explained"] = explained
    out["action_type"] = types
    out["details"] = details
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--start", required=True, help="YYYY-MM-DD (ex-date range start)")
    ap.add_argument("--end", required=True, help="YYYY-MM-DD (ex-date range end)")
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--cache-dir", default=str(DEFAULT_CACHE_DIR))
    ap.add_argument("--pause", type=float, default=0.4)
    ap.add_argument("--audit", action="store_true", help="run cache artefact audit")
    ap.add_argument("--audit-threshold", type=float, default=0.40)
    ap.add_argument("--audit-out", default=None)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)

    start = date.fromisoformat(args.start)
    end = date.fromisoformat(args.end)
    actions = fetch_range(start, end, pause=args.pause)
    print(
        f"actions={len(actions)} symbols={actions['symbol'].nunique()} "
        f"range={actions['ex_date'].min() if len(actions) else '-'}.."
        f"{actions['ex_date'].max() if len(actions) else '-'}"
    )
    if len(actions):
        print(actions["action_type"].value_counts().to_dict())

    if not args.dry_run:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        if out_path.exists():
            existing = pd.read_csv(out_path, dtype=str).fillna("")
            keep = existing.loc[
                ~existing["ex_date"].between(start.isoformat(), end.isoformat())
            ]
            combined = pd.concat([keep, actions.astype(str)], ignore_index=True)
            combined = combined.drop_duplicates().sort_values(["ex_date", "symbol"])
        else:
            combined = actions
        tmp = out_path.with_suffix(".csv.tmp")
        combined.to_csv(tmp, index=False)
        os.replace(tmp, out_path)
        print(f"wrote {out_path} ({len(combined)} rows)")

    if args.audit:
        artefacts = find_artefacts(Path(args.cache_dir), args.audit_threshold)
        report = explain_artefacts(artefacts, actions)
        total = len(report)
        explained_n = int(report["explained"].sum()) if total else 0
        rate = (explained_n / total * 100.0) if total else 0.0
        print(
            f"AUDIT threshold={args.audit_threshold:.0%} artefacts={total} "
            f"explained={explained_n} ({rate:.1f}%) unexplained={total - explained_n}"
        )
        if total:
            print("by action_type:", report.loc[report["explained"], "action_type"].value_counts().to_dict())
            for r in report.itertuples():
                if r.explained:
                    print(f"  EXPLAINED {r.symbol} {r.date} {r.move_pct:+.1f}% {r.action_type}: {r.details}")
                else:
                    print(f"  UNEXPLAINED {r.symbol} {r.date} {r.move_pct:+.1f}%")
        if args.audit_out:
            Path(args.audit_out).parent.mkdir(parents=True, exist_ok=True)
            report.to_csv(args.audit_out, index=False)
            print(f"wrote audit {args.audit_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
