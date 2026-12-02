"""Upstox adapter: wraps the existing unified candle fetcher unchanged."""

from __future__ import annotations

from market_feed.contract import (
    AuthError,
    CandleBatch,
    CandleRequest,
    NoDataError,
    Quote,
    RateLimitError,
    as_of_ist,
)

_NAME = "upstox"


class UpstoxAdapter:
    """The India read adapter; no math, cache or fallback lives here."""

    name = _NAME
    market = "india"

    def candles(self, request: CandleRequest) -> CandleBatch:
        from market_data import market_data as legacy

        try:
            frame = legacy.fetch_candles_for_timeframe(
                request.symbol,
                request.timeframe,
                lookback_bars=request.lookback_bars,
                from_date=request.from_date,
                to_date=request.to_date,
                as_of_date=request.as_of_date,
                include_partial_today=request.include_partial_today,
                daily_backfill=not request.daily_only,
                api_client=request.api_client,
            )
        except Exception as exc:
            response = getattr(exc, "response", None)
            status = getattr(response, "status_code", None) or getattr(
                exc, "status_code", None
            )
            if status in (401, 403):
                raise AuthError(str(exc)) from exc
            if status == 429:
                raise RateLimitError(str(exc)) from exc
            raise

        if frame is None or getattr(frame, "empty", True):
            raise NoDataError(f"{request.symbol}/{request.timeframe}: no candles")

        as_of = None
        try:
            as_of = as_of_ist(frame.index[-1])
        except Exception:
            pass
        warnings = (
            ("partial_today",)
            if getattr(frame, "attrs", {}).get("partial_today")
            else ()
        )
        return CandleBatch(
            frame=frame,
            source=_NAME,
            as_of=as_of,
            warnings=warnings,
        )

    def quotes(self, symbols: list[str]) -> dict[str, Quote]:
        """Batch quotes through the existing OHLC endpoint; never raises."""
        from market_data import market_data as legacy

        try:
            frames = legacy.fetch_ohlc_batch(list(symbols), interval="1d") or {}
        except Exception:
            return {}
        out: dict[str, Quote] = {}
        for symbol, frame in frames.items():
            if frame is None or getattr(frame, "empty", True):
                continue
            row = frame.iloc[-1]
            try:
                quote = Quote(
                    symbol=str(symbol).upper(),
                    source=_NAME,
                    price=float(row["close"]),
                    open=float(row["open"]),
                    high=float(row["high"]),
                    low=float(row["low"]),
                    close=float(row["close"]),
                    volume=float(row.get("volume", 0.0) or 0.0),
                    as_of=as_of_ist(frame.index[-1]),
                    frame=frame,
                )
            except Exception:
                continue
            out[quote.symbol] = quote
        return out
