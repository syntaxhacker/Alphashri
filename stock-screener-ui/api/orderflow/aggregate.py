"""Pure aggregation for the order-flow footprint.

Nothing here touches the network, a broker or the clock: callers pass the
receipt timestamp. That keeps the arithmetic testable against a recorded
fixture and stops the recorder from re-deriving the same formulas.

What the data can and cannot say
--------------------------------
* A trade print is ``last traded quantity`` at ``last traded price``. Indian
  retail feeds do not publish an aggressor flag, so the side is *inferred*
  from the touch at that moment (``classify_side``). Orders that walk several
  levels are attributed to the last traded price only.
* ``volume`` is cumulative for the day. The recorder feeds the delta to
  :meth:`SessionAggregator.ingest`; a delta that does not equal ``ltq`` is a
  coalesced print and is still counted (at the latest price), flagged in
  ``coalesced`` so the UI can say so.
* The order book only exists for the levels the broker sends (5 on both
  standard plans). There is no hidden depth, no order id and no per-order
  size, so the page must never draw more levels than the feed reports.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

#: NIFTY / BANKNIFTY futures tick size. Callers may override.
DEFAULT_TICK = 0.05
#: A single volume delta above this is a reconnect/counter reset, not a trade.
MAX_TRADE_QTY = 5_000_000.0


def price_bucket(price: float, tick: float = DEFAULT_TICK) -> float:
    """Snap a traded price to the contract tick so 25754.0499 and .0500 merge."""
    if not tick or tick <= 0:
        return round(float(price), 4)
    return round(round(float(price) / tick) * tick, 4)


def classify_side(price: float, bids: Iterable[dict], asks: Iterable[dict]) -> int:
    """+1 buyer-initiated, -1 seller-initiated, 0 unknown.

    Lift-the-offer is a buy and hit-the-bid is a sell. A print strictly inside
    the spread has no determinable aggressor and stays 0 — guessing the mid
    would fabricate a bias the feed did not report.
    """
    bid = max((float(level.get("price") or 0.0) for level in bids), default=0.0)
    ask = min(
        (float(level.get("price") or 0.0) for level in asks if level.get("price")),
        default=0.0,
    )
    if not price or (not bid and not ask):
        return 0
    # One tick of slack: feeds round the touch independently of the print.
    if ask and price >= ask - 1e-9:
        return 1
    if bid and price <= bid + 1e-9:
        return -1
    return 0


@dataclass
class _Bar:
    t: str
    open: Optional[float] = None
    high: Optional[float] = None
    low: Optional[float] = None
    close: Optional[float] = None
    volume: float = 0.0
    buy: float = 0.0
    sell: float = 0.0
    unknown: float = 0.0
    coalesced: int = 0
    levels: dict[float, list[float]] = field(default_factory=dict)

    def to_payload(self) -> dict[str, Any]:
        levels = [
            {"price": price, "buy": qty[0], "sell": qty[1], "unknown": qty[2]}
            for price, qty in sorted(self.levels.items())
        ]
        return {
            "t": self.t,
            "open": self.open,
            "high": self.high,
            "low": self.low,
            "close": self.close,
            "volume": self.volume,
            "buy": self.buy,
            "sell": self.sell,
            "unknown": self.unknown,
            "delta": self.buy - self.sell,
            "coalesced": self.coalesced,
            "levels": levels,
        }


class SessionAggregator:
    """Incremental footprint + book series for one contract and session.

    ``ingest`` is called from the broker SDK thread; the recorder owns the
    lock. Instances are intentionally cheap to rebuild from a JSONL file so a
    finished session can be replayed without keeping every tick in memory.
    """

    def __init__(
        self,
        symbol: str,
        contract: str,
        *,
        tick: float = DEFAULT_TICK,
        depth_levels: int = 5,
        feed: str = "fyers",
        has_order_counts: bool = True,
    ) -> None:
        self.symbol = symbol
        self.contract = contract
        self.tick = tick
        self.depth_levels = depth_levels
        self.feed = feed
        self.has_order_counts = has_order_counts

        self.bars: dict[str, _Bar] = {}
        self.profile: dict[float, list[float]] = {}
        self.book_series: list[dict[str, Any]] = []
        self.last_book: Optional[dict[str, Any]] = None
        self.book_t: Optional[str] = None

        self.first_t: Optional[str] = None
        self.last_t: Optional[str] = None
        self.last_price: Optional[float] = None
        self.prev_close: Optional[float] = None
        self.day_high: Optional[float] = None
        self.day_low: Optional[float] = None
        self.session_high: Optional[float] = None
        self.session_low: Optional[float] = None
        self.last_volume: Optional[float] = None
        self.day_volume: float = 0.0

        self.prints: int = 0
        self.coalesced: int = 0
        self.unknown_qty: float = 0.0
        self.total_buy: float = 0.0
        self.total_sell: float = 0.0
        #: Largest individual prints only (top 60); the raw tape is not kept.
        self.big_prints: list[dict[str, Any]] = []
        #: Recent attributed prints for the V2 WebSocket bridge (bounded).
        self.trade_seq = 0
        self.recent_prints: deque[dict[str, Any]] = deque(maxlen=5000)

        self._last_book_second: Optional[str] = None
        self._cvd: float = 0.0
        self._bar_cvd: dict[str, float] = {}

    # -- ingest -------------------------------------------------------------
    def ingest(self, tick: dict[str, Any], t_iso: str) -> list[dict[str, Any]]:
        """Apply one normalized hub tick; return the records worth persisting."""
        events: list[dict[str, Any]] = []
        bids = list((tick.get("depth") or {}).get("buy") or [])
        asks = list((tick.get("depth") or {}).get("sell") or [])

        volume = _num(tick.get("volume"))
        last_price = _num(tick.get("ltp"))
        ltq = _num(tick.get("ltq"))
        prev_close = _num(tick.get("cp"))
        if prev_close > 0:
            self.prev_close = prev_close
        is_trade_tick = ltq > 0 or volume > 0
        if last_price > 0 and is_trade_tick:
            self.last_price = last_price
            self.session_high = _max_opt(self.session_high, last_price)
            self.session_low = _min_opt(self.session_low, last_price)
        elif last_price > 0 and self.last_price is None:
            self.last_price = last_price

        # The quote packet carries a one-level touch. It must not overwrite the
        # five-level book snapshot, but it is the best side oracle we have.
        touch_only = len(bids) < 2 or len(asks) < 2
        if not touch_only:
            book = {
                "t": t_iso,
                "b": [[float(l["price"]), float(l["quantity"]), int(l.get("orders") or 0)] for l in bids],
                "a": [[float(l["price"]), float(l["quantity"]), int(l.get("orders") or 0)] for l in asks],
            }
            self.last_book = {"t": t_iso, "bids": bids, "asks": asks}
            self.book_t = t_iso
            second = t_iso[:19]
            if second != self._last_book_second:
                self._last_book_second = second
                self.book_series.append({"t": t_iso, "b": book["b"], "a": book["a"]})
                if len(self.book_series) > 40_000:
                    del self.book_series[: len(self.book_series) - 40_000]
            events.append({
                "k": "b", **book, "vol": volume, "last": last_price, "cp": self.prev_close,
            })
        elif bids or asks:
            self.last_book = {"t": t_iso, "bids": bids, "asks": asks}
            self.book_t = t_iso

        day = tick.get("day") or {}
        if day:
            self.day_high = _max_opt(self.day_high, day.get("high"))
            self.day_low = _min_opt(self.day_low, day.get("low"))

        qty = 0.0
        if volume > 0:
            self.day_volume = volume
            if self.last_volume is None:
                self.last_volume = volume
            elif volume >= self.last_volume:
                qty = volume - self.last_volume
                self.last_volume = volume
                if qty > MAX_TRADE_QTY:
                    qty = 0.0
            else:
                # Counter went backwards (reconnect / new session file).
                self.last_volume = volume
        if qty <= 0 or last_price <= 0:
            self._touch(t_iso)
            return events

        side = classify_side(last_price, bids, asks)
        if side == 0 and self.last_book is not None:
            side = classify_side(last_price, self.last_book["bids"], self.last_book["asks"])

        coalesced = bool(ltq > 0 and abs(qty - ltq) > 1e-6)
        price = price_bucket(last_price, self.tick)

        # A gap in the cumulative counter can cover several fills, and the feed
        # only reports the *last* trade's price and quantity. Attribute `ltq`
        # using the touch; the remainder is volume-at-price with an unknown
        # side. Attributing the whole delta to one print is how a sell-biased
        # tape gets fabricated out of ordinary quote bursts.
        known = qty
        if coalesced and 0 < ltq < qty:
            known = ltq
        if known > 0:
            events.append(
                self._apply(t_iso, price, known, side, coalesced=coalesced, count_print=True)
            )
            rest = qty - known
            if rest > 0:
                events.append(
                    self._apply(t_iso, price, rest, 0, coalesced=False, count_print=False)
                )
        else:
            events.append(
                self._apply(t_iso, price, qty, 0, coalesced=coalesced, count_print=True)
            )
        self._touch(t_iso)
        return events

    def _apply(
        self,
        t_iso: str,
        price: float,
        qty: float,
        side: int,
        *,
        coalesced: bool = False,
        count_print: bool = True,
    ) -> dict[str, Any]:
        """Add one attributed (or unattributed) quantity to the session."""
        minute = t_iso[:16]
        bar = self.bars.get(minute)
        if bar is None:
            bar = _Bar(t=minute)
            self.bars[minute] = bar
        if bar.open is None:
            bar.open = price
        bar.high = _max_opt(bar.high, price)
        bar.low = _min_opt(bar.low, price)
        bar.close = price
        bar.volume += qty
        if coalesced:
            bar.coalesced += 1
            self.coalesced += 1

        bucket = bar.levels.setdefault(price, [0.0, 0.0, 0.0])
        prof = self.profile.setdefault(price, [0.0, 0.0, 0.0])
        if side > 0:
            bar.buy += qty
            bucket[0] += qty
            prof[0] += qty
            self.total_buy += qty
        elif side < 0:
            bar.sell += qty
            bucket[1] += qty
            prof[1] += qty
            self.total_sell += qty
        else:
            bar.unknown += qty
            bucket[2] += qty
            prof[2] += qty
            self.unknown_qty += qty

        self._cvd += (1 if side > 0 else -1 if side < 0 else 0) * qty
        self._bar_cvd[minute] = self._cvd
        if count_print:
            self.prints += 1
            self.trade_seq += 1
            self.recent_prints.append({
                "id": self.trade_seq,
                "t": t_iso,
                "price": price,
                "qty": qty,
                "side": side,
            })
            self.big_prints.append({"t": t_iso, "price": price, "qty": qty, "side": side})
            if len(self.big_prints) > 200:
                self.big_prints.sort(key=lambda row: row["qty"], reverse=True)
                del self.big_prints[60:]
        self.last_price = price
        self.session_high = _max_opt(self.session_high, price)
        self.session_low = _min_opt(self.session_low, price)
        return {
            "k": "p",
            "t": t_iso,
            "p": price,
            "q": qty,
            "s": side,
            "c": 1 if coalesced else 0,
            "u": 0 if count_print else 1,
        }

    def prints_since(self, seq: int) -> list[dict[str, Any]]:
        """Recent prints with ``id > seq`` (bounded by the deque)."""
        return [row for row in self.recent_prints if int(row["id"]) > int(seq)]

    def _touch(self, t_iso: str) -> None:
        if self.first_t is None:
            self.first_t = t_iso
        self.last_t = t_iso

    # -- payload ------------------------------------------------------------
    def payload(
        self,
        *,
        live: bool = False,
        market_open: bool = False,
        since: Optional[str] = None,
        include_series: bool = False,
        max_minutes: Optional[int] = None,
    ) -> dict[str, Any]:
        minutes = sorted(self.bars)
        if max_minutes and len(minutes) > max_minutes:
            minutes = minutes[-max_minutes:]
        bars = [self.bars[m].to_payload() for m in minutes]
        for bar in bars:
            bar["cvd"] = self._bar_cvd.get(bar["t"], 0.0)

        series: list[dict[str, Any]] = []
        if include_series:
            floor = (minutes[0] if minutes else (since[:16] if since else None))
            for row in self.book_series:
                if floor and row["t"][:16] < floor:
                    continue
                series.append(row)
            # The heatmap is a texture, not a data table: one sample every few
            # seconds is enough. Keeping every 1s snapshot for a 30-minute
            # window turned a 2.5s poll into a multi-megabyte body.
            if len(series) > 900:
                stride = max(1, len(series) // 900)
                series = series[::stride]

        profile = [
            {"price": price, "buy": qty[0], "sell": qty[1], "unknown": qty[2],
             "total": qty[0] + qty[1] + qty[2]}
            for price, qty in sorted(self.profile.items())
        ]
        last = self.last_price
        # Day change must use the exchange's previous close. Using the first
        # recorded bar made a recorder started at 12:08 report "session Δ"
        # against 12:08, which is not the market's move.
        prev = self.prev_close
        change_pct = ((last / prev - 1) * 100) if last and prev else 0.0
        known = self.total_buy + self.total_sell + self.unknown_qty
        return {
            "symbol": self.symbol,
            "contract": self.contract,
            "feed": self.feed,
            "live": live,
            "market_open": market_open,
            "capabilities": {
                "depth_levels": self.depth_levels,
                "has_order_counts": self.has_order_counts,
                "prints": True,
                "side_inferred": True,
            },
            "session": {
                "first_ts": self.first_t,
                "last_ts": self.last_t,
                "open": (self.bars[minutes[0]].open if minutes else None),
                "high": self.session_high,
                "low": self.session_low,
                "last": last,
                "prev_close": self.prev_close,
                "change_pct": change_pct,
                # Volume *seen while recording* — the day's cumulative volume
                # is a different number and must not masquerade as session flow.
                "volume": self.total_buy + self.total_sell + self.unknown_qty,
                "day_volume": self.day_volume,
                "buy": self.total_buy,
                "sell": self.total_sell,
                "unknown": self.unknown_qty,
                "delta": self.total_buy - self.total_sell,
                "cvd": self._cvd,
                "prints": self.prints,
                "coalesced": self.coalesced,
                "unknown_pct": (self.unknown_qty / known * 100.0) if known else 0.0,
            },
            "bars": bars,
            "profile": profile,
            "big_prints": sorted(
                self.big_prints, key=lambda row: row["qty"], reverse=True
            )[:40],
            "book": _book_payload(self.last_book),
            "book_series": series,
            "limits": {
                "side": "inferred from best bid/ask at print time",
                "depth": f"{self.depth_levels}-level broker book",
                "orders": "no per-order identifiers",
                "history": "recorded sessions only",
            },
        }

    # -- replay -------------------------------------------------------------
    @classmethod
    def from_records(
        cls,
        records: Iterable[dict[str, Any]],
        **kwargs: Any,
    ) -> "SessionAggregator":
        agg = cls(**kwargs)
        for rec in records:
            kind = rec.get("k")
            if kind == "p":
                agg._apply_print_record(rec)
            elif kind == "b":
                agg._apply_book_record(rec)
            elif kind == "v":
                agg.day_volume = _num(rec.get("vol")) or agg.day_volume
                if rec.get("last"):
                    agg.last_price = _num(rec.get("last"))
        return agg

    def _apply_print_record(self, rec: dict[str, Any]) -> None:
        price = _num(rec.get("p"))
        qty = _num(rec.get("q"))
        t_iso = str(rec.get("t") or "")
        if not price or not qty or not t_iso:
            return
        self._apply(
            t_iso,
            price,
            qty,
            int(rec.get("s") or 0),
            coalesced=bool(rec.get("c")),
            count_print=not bool(rec.get("u")),
        )
        self._touch(t_iso)

    def _apply_book_record(self, rec: dict[str, Any]) -> None:
        t_iso = str(rec.get("t") or "")
        bids = [_level(row) for row in rec.get("b") or []]
        asks = [_level(row) for row in rec.get("a") or []]
        if not bids or not asks:
            return
        self.last_book = {"t": t_iso, "bids": bids, "asks": asks}
        self.book_t = t_iso
        self.book_series.append({"t": t_iso, "b": rec.get("b") or [], "a": rec.get("a") or []})
        if rec.get("vol"):
            self.day_volume = _num(rec.get("vol")) or self.day_volume
        if rec.get("last") and self.last_price is None:
            self.last_price = _num(rec.get("last"))
        if rec.get("cp"):
            self.prev_close = _num(rec.get("cp"))
        self._touch(t_iso)


def _level(row: Any) -> dict[str, Any]:
    if isinstance(row, dict):
        return row
    try:
        price, qty, orders = row
        return {"price": price, "quantity": qty, "orders": orders}
    except (TypeError, ValueError):
        return {"price": 0.0, "quantity": 0.0, "orders": 0}


def _book_payload(book: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not book:
        return None
    return {
        "t": book.get("t"),
        "bids": book.get("bids") or [],
        "asks": book.get("asks") or [],
    }


def _num(value: Any, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _max_opt(current: Optional[float], value: Any) -> Optional[float]:
    num = _num(value)
    if num == 0:
        return current
    return num if current is None else max(current, num)


def _min_opt(current: Optional[float], value: Any) -> Optional[float]:
    num = _num(value)
    if num == 0:
        return current
    return num if current is None else min(current, num)
