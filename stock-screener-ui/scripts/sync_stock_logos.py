#!/usr/bin/env python3
"""Bulk-sync TradingView symbol logos into the ``stock_logo`` table."""

from __future__ import annotations

import argparse
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent.parent))

import pandas as pd
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from api.logo_store import (
    LOGO_SLUG_RE,
    TRADINGVIEW_LOGO_URL,
    fetch_remote_logo,
    is_valid_logoid,
    upsert_logo,
    upsert_symbol_logo,
)
from db.database import Base
from db.models import StockLogo, StockSymbolLogo  # noqa: F401

try:
    from api.tv import scan_frame
except Exception:  # pragma: no cover
    scan_frame = None

LOGOID_RE = re.compile(r"^[A-Za-z0-9-]+$")
SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-]+$")


def _normalize_symbol(value: Any) -> str:
    return str(value or "").strip().upper()


def collect_symbol_logo_pairs(*, limit: int | None = None, symbols: list[str] | None = None,
                             scan_limit: int = 4000) -> list[tuple[str, str]]:
    """Collect distinct (symbol, logoid) pairs from the India TV frame."""
    if scan_frame is None:
        raise RuntimeError("api.tv.scan_frame is unavailable")
    df = scan_frame(
        "india",
        columns=["name", "description", "logoid"],
        sort="market_cap_basic",
        order="desc",
        limit=scan_limit,
    )
    wanted = {s.strip().upper() for s in (symbols or []) if s.strip()}
    seen_pairs: set[tuple[str, str]] = set()
    out: list[tuple[str, str]] = []
    unique_logoids: set[str] = set()

    for _, row in df.iterrows():
        symbol = _normalize_symbol(row.get("name"))
        if not symbol or not SYMBOL_RE.fullmatch(symbol):
            continue
        if wanted and symbol not in wanted:
            continue
        raw = row.get("logoid")
        if raw is None:
            continue
        slug = str(raw).strip()
        if not slug or slug in ("0", "None"):
            continue
        if not LOGOID_RE.fullmatch(slug):
            continue
        pair = (symbol, slug)
        if pair in seen_pairs:
            continue
        # Honor --limit as a cap on unique logoids processed.
        if limit is not None and slug not in unique_logoids and len(unique_logoids) >= limit:
            continue
        seen_pairs.add(pair)
        unique_logoids.add(slug)
        out.append(pair)

    # Allow --symbols to name logoids directly when no symbol matched.
    if wanted and not out:
        for token in wanted:
            if LOGOID_RE.fullmatch(token):
                out.append((token, token))
    return out


def collect_logoids(*, limit: int | None = None, symbols: list[str] | None = None,
                    scan_limit: int = 4000) -> list[str]:
    """Backward-compatible list of unique logoids."""
    pairs = collect_symbol_logo_pairs(limit=limit, symbols=symbols, scan_limit=scan_limit)
    seen: set[str] = set()
    out: list[str] = []
    for _, slug in pairs:
        if slug not in seen:
            seen.add(slug)
            out.append(slug)
    return out


def process_one(logoid: str, engine, refresh: bool) -> str:
    """Return one of: stored, cached, missing, failed."""
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    try:
        from db.models import StockLogo as _SL
        row = db.query(_SL).filter(_SL.logoid == logoid).first()
        if (not refresh) and row is not None and row.bytes and row.status == "stored":
            return "cached"
    finally:
        db.close()

    try:
        fetched = fetch_remote_logo(logoid)
    except Exception:
        return "failed"
    if not fetched:
        return "missing"
    content_type, data = fetched
    db = SessionLocal()
    try:
        upsert_logo(
            db,
            logoid,
            content_type=content_type,
            data=data,
            source_url=TRADINGVIEW_LOGO_URL.format(logoid=logoid),
            status="stored",
        )
        db.commit()
        return "stored"
    except Exception:
        db.rollback()
        return "failed"
    finally:
        db.close()


def run_sync(*, limit: int | None = None, symbols: list[str] | None = None,
             refresh: bool = False, concurrency: int = 8) -> dict[str, int]:
    database_url = os.getenv("DATABASE_URL", "sqlite:///./alphashri.db")
    engine = create_engine(database_url)
    Base.metadata.create_all(bind=engine)

    pairs = collect_symbol_logo_pairs(limit=limit, symbols=symbols)
    # Upsert every mapping first.
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    try:
        for symbol, logoid in pairs:
            upsert_symbol_logo(db, symbol, logoid)
        db.commit()
    finally:
        db.close()

    unique_logoids: list[str] = []
    seen: set[str] = set()
    for _, slug in pairs:
        if slug not in seen:
            seen.add(slug)
            unique_logoids.append(slug)

    counts = {"stored": 0, "cached": 0, "missing": 0, "failed": 0,
              "total": len(unique_logoids), "mappings": len(pairs)}

    with ThreadPoolExecutor(max_workers=concurrency) as ex:
        futures = {ex.submit(process_one, lg, engine, refresh): lg for lg in unique_logoids}
        for fut in as_completed(futures):
            status = fut.result()
            counts[status] = counts.get(status, 0) + 1

    engine.dispose()
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Bulk sync stored stock logos")
    parser.add_argument("--refresh", action="store_true", help="Re-download even cached logos")
    parser.add_argument("--limit", type=int, default=None, help="Max distinct logoids to process")
    parser.add_argument("--symbols", type=str, default=None,
                        help="Comma-separated symbols (or logoids) to restrict to")
    parser.add_argument("--concurrency", type=int, default=8)
    args = parser.parse_args(argv)

    symbols = [s.strip() for s in args.symbols.split(",")] if args.symbols else None
    counts = run_sync(limit=args.limit, symbols=symbols, refresh=args.refresh,
                      concurrency=args.concurrency)
    print(f"processed={counts['total']} stored={counts['stored']} "
          f"cached={counts['cached']} missing={counts['missing']} failed={counts['failed']} "
          f"mappings={counts['mappings']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
