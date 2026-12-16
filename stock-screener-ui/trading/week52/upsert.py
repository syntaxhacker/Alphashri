"""Change-only update of the 52W summary on existing LevelBook rows.

Both ingest paths (the Upstox batch script and the release-asset sync) call
this helper so a LevelBook row is only touched when one of its 52W values
actually changed. It deliberately never inserts: a symbol with no ``1D``
LevelBook row is skipped, because the LevelBook snapshot owns the row.
"""
from __future__ import annotations

import math
from datetime import date, datetime

import config
from db.models.level_book import StockLevelBook


def _checked_range(
    symbol: str, info: dict, as_of: str | None, today: date
) -> tuple[float, float, float, int | None]:
    """Validated ``(high, low, close, days_ago)`` for one symbol or ValueError.

    ``days_ago`` is calendar days since the last touch, never trading bars.
    The same invariants the compute guarantees by construction are enforced
    again at the write boundary: a mislabelled or corrupt payload must fail
    loudly instead of landing in ``stock_level_book``.
    """
    if not isinstance(info, dict):
        raise ValueError(f"{symbol}: 52W entry is not an object")
    try:
        high = float(info["high"])
        low = float(info["low"])
        close = float(info["close"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(
            f"{symbol}: 52W entry is missing a numeric high/low/close"
        ) from exc
    if not all(math.isfinite(value) for value in (high, low, close)):
        raise ValueError(f"{symbol}: non-finite 52W price")
    if min(high, low, close) <= 0:
        raise ValueError(f"{symbol}: non-positive 52W price")
    if high <= low:
        raise ValueError(f"{symbol}: high_52w {high} <= low_52w {low}")
    if high < close:
        raise ValueError(f"{symbol}: high_52w {high} < close_52w {close}")
    if low > close:
        raise ValueError(f"{symbol}: low_52w {low} > close_52w {close}")

    session = info.get("session")
    if session is not None:
        session_text = str(session)[:10]
        if not as_of:
            raise ValueError(f"{symbol}: session {session_text} given without as_of")
        if session_text != str(as_of)[:10]:
            raise ValueError(
                f"{symbol}: session {session_text} != payload as_of {str(as_of)[:10]}"
            )
    if as_of:
        as_of_text = str(as_of)[:10]
        try:
            as_of_date = date.fromisoformat(as_of_text)
        except ValueError as exc:
            raise ValueError(f"{symbol}: invalid payload as_of {as_of_text!r}") from exc
        if as_of_date > today:
            raise ValueError(f"{symbol}: payload as_of {as_of_text} is in the future")

    days_ago = info.get("days_ago")
    if days_ago is not None:
        if (
            isinstance(days_ago, bool)
            or not isinstance(days_ago, (int, float))
            or not math.isfinite(float(days_ago))
            or float(days_ago) < 0
        ):
            raise ValueError(f"{symbol}: invalid days_ago {days_ago!r}")
        days_ago = int(days_ago)
    return high, low, close, days_ago


def upsert_52w_ranges(
    session_factory,
    symbols: dict,
    *,
    chunk_size: int = 400,
    as_of: str | None = None,
) -> tuple[int, int]:
    """Update {symbol: {high, low, close[, days_ago, session]}} on existing 1D LevelBooks.

    Returns ``(updated, 0)`` to preserve the old call contract (the second
    element used to be inserts). Symbols without a ``timeframe='1D'`` row are
    skipped; only the LevelBook columns are written.

    ``as_of`` is the payload's session date. A row whose LevelBook snapshot
    is newer than the payload is left untouched: ranges assets and LevelBook
    assets are applied by separate polls, and a stale ranges payload (e.g. a
    legacy 52W asset left in an older monthly release) must never roll the
    columns back behind the detector level in ``levels_json``.

    Every entry that will actually be written is validated before any write:
    positive finite prices, ``high > low`` and ``low <= close <= high``, an
    optional ``session`` equal to ``as_of``, and an ``as_of`` that is not in
    the future. A violation raises ``ValueError`` (the caller rolls back)
    rather than applying a partial or mislabelled snapshot.

    The newer-row skip runs *before* validation: a stale payload row for a
    symbol whose LevelBook row is already newer is ignored outright, so a
    legacy ranges asset carrying an invalid row for such a symbol (e.g. ACE
    ``high < close`` in an older monthly release, after a newer LevelBook
    import) can neither raise nor roll the newer row back. Same-session rows
    are still validated strictly.
    """
    if not symbols:
        return 0, 0
    if chunk_size < 1:
        raise ValueError("chunk_size must be positive")

    symbol_list = list(symbols)
    today = datetime.now(config.IST).date()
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
                # Stale-payload skip first: a row that will not be written is
                # never validated, so an invalid legacy row cannot abort the
                # chunk when the LevelBook row is already newer than as_of.
                if as_of and str(current.as_of)[:10] > str(as_of)[:10]:
                    continue
                high, low, close, days_ago = _checked_range(
                    symbol, symbols[symbol], as_of, today
                )
                if (
                    current.high_52w != high
                    or current.low_52w != low
                    or current.close_52w != close
                    or current.days_ago_52w != days_ago
                ):
                    current.high_52w = high
                    current.low_52w = low
                    current.close_52w = close
                    current.days_ago_52w = days_ago
                    current.updated_at = now
                    updated += 1
            session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()
    return updated, 0
