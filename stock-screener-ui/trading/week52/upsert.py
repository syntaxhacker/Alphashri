"""Change-only update of the 52W summary on existing LevelBook rows.

Both ingest paths (the Upstox batch script and the release-asset sync) call
this helper so a LevelBook row is only touched when one of its 52W values
actually changed. It deliberately never inserts: a symbol with no ``1D``
LevelBook row is skipped, because the LevelBook snapshot owns the row.
"""
from __future__ import annotations

from datetime import datetime

import config
from db.models.level_book import StockLevelBook


def upsert_52w_ranges(
    session_factory,
    symbols: dict,
    *,
    chunk_size: int = 400,
) -> tuple[int, int]:
    """Update {symbol: {high, low, close[, days_ago]}} on existing 1D LevelBooks.

    Returns ``(updated, 0)`` to preserve the old call contract (the second
    element used to be inserts). Symbols without a ``timeframe='1D'`` row are
    skipped; the read-only ``stock_52w_range`` view is never written.
    """
    if not symbols:
        return 0, 0
    if chunk_size < 1:
        raise ValueError("chunk_size must be positive")

    symbol_list = list(symbols)
    updated = 0
    session = session_factory()
    try:
        for offset in range(0, len(symbol_list), chunk_size):
            chunk = symbol_list[offset : offset + chunk_size]
            existing = {
                row.symbol: row
                for row in session.query(StockLevelBook)
                .filter(
                    StockLevelBook.timeframe == "1D",
                    StockLevelBook.symbol.in_(chunk),
                )
                .all()
            }
            now = datetime.now(config.IST).replace(tzinfo=None)
            for symbol in chunk:
                current = existing.get(symbol)
                if current is None:
                    continue
                info = symbols[symbol]
                if (
                    current.high_52w != info["high"]
                    or current.low_52w != info["low"]
                    or current.close_52w != info["close"]
                    or current.days_ago_52w != info.get("days_ago")
                ):
                    current.high_52w = info["high"]
                    current.low_52w = info["low"]
                    current.close_52w = info["close"]
                    current.days_ago_52w = info.get("days_ago")
                    current.updated_at = now
                    updated += 1
            session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
    return updated, 0
