"""Read the published daily data products without touching a provider.

The daily batch writes one LevelBook row per symbol. Level pages must prefer
that synced row over a live compute; charts still need candles, so they read
the candle gateway. The snapshot read lives beside that gateway rather than
inside the API layer.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

logger = logging.getLogger(__name__)


def load_level_snapshot(symbol: str, timeframe: str = "1D") -> Optional[dict[str, Any]]:
    """Return the precomputed LevelBook payload for ``symbol``, or ``None``.

    The stored payload is already projected (levels carry ``level_key`` and
    ``touch``), so this is one primary-key read plus two JSON decodes. A
    missing table or a read failure is treated as "no snapshot": the caller
    falls back to the live path instead of failing the page.
    """
    try:
        from db.database import SessionLocal
        from db.models.level_book import StockLevelBook

        session = SessionLocal()
        try:
            row = (
                session.query(StockLevelBook)
                .filter(
                    StockLevelBook.symbol == str(symbol or "").upper(),
                    StockLevelBook.timeframe == timeframe,
                )
                .first()
            )
            if row is None:
                return None
            payload = {
                "schema_version": row.schema_version,
                "symbol": row.symbol,
                "timeframe": row.timeframe,
                "as_of": row.as_of,
                "spot": row.spot,
                "candle_count": row.candle_count,
                "sources": json.loads(row.sources_json or "[]"),
                "levels": json.loads(row.levels_json or "[]"),
            }
            payload["snapshot"] = {
                "as_of": row.as_of,
                "computed_at": row.computed_at.isoformat() if row.computed_at else None,
                "source": "precomputed",
                "source_hash": row.source_hash,
            }
            return payload
        finally:
            session.close()
    except Exception as exc:
        logger.warning("LevelBook snapshot read failed: %s", exc)
        return None
