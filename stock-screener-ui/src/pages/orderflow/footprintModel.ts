/**
 * Pure geometry + grouping for the footprint canvas.
 *
 * The backend buckets prints at the contract tick (0.05). Drawing one row per
 * tick would make a 30-point NIFTY range 600 rows tall, so the view groups
 * rows into a readable size and only ever shows prices the feed actually
 * traded. Kept out of the component so the mapping can be asserted.
 */
import type { OrderFlowPayload } from "@/api/orderflow";

export const ROW_SIZES = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10] as const;
export type RowSize = (typeof ROW_SIZES)[number];

export type FootprintMode = "split" | "delta" | "total";

export interface FootprintCell {
  price: number;
  buy: number;
  sell: number;
  unknown: number;
  total: number;
  /** One side took >=2.5× the diagonal one row away. */
  buyImbalance?: boolean;
  sellImbalance?: boolean;
  /** Part of a run of >=3 consecutive imbalances on that side. */
  stackedBuy?: boolean;
  stackedSell?: boolean;
  /** Inside the bar's 70% value area. */
  inValueArea?: boolean;
}

export interface FootprintColumn {
  t: string;
  label: string;
  cells: Map<number, FootprintCell>;
  volume: number;
  delta: number;
  cvd: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  poc: number | null;
  vah: number | null;
  val: number | null;
}

export interface HeatLevel {
  price: number;
  qty: number;
  side: 1 | -1;
}

export interface HeatSnapshot {
  t: number;
  levels: HeatLevel[];
}

export interface HeatModel {
  snapshots: HeatSnapshot[];
  maxQty: number;
  p99: number;
}

export interface BigWall {
  price: number;
  side: 1 | -1;
  qty: number;
  firstT: number;
  lastT: number;
  ageMin: number;
  orders: number;
}

export interface BigPrint {
  t: number;
  price: number;
  qty: number;
  side: number;
}

export interface BigOrdersModel {
  walls: BigWall[];
  prints: BigPrint[];
  wallCut: number;
  printCut: number;
}

export interface FootprintModel {
  symbol: string;
  contract: string;
  columns: FootprintColumn[];
  prices: number[];
  priceMin: number;
  priceMax: number;
  rowSize: number;
  maxCell: number;
  maxAttributed: number;
  maxAbsCellDelta: number;
  cellP90: number;
  cellP99: number;
  maxAbsDelta: number;
  poc: number | null;
  last: number | null;
  live: boolean;
  session: OrderFlowPayload["session"];
  book: OrderFlowPayload["book"];
  capabilities: OrderFlowPayload["capabilities"];
  limits: Record<string, string>;
  timeStart: number;
  timeEnd: number;
  heat: HeatModel | null;
  bigOrders: BigOrdersModel;
}

export function bucketPrice(price: number, size: number): number {
  if (!size || size <= 0) return Math.round(price * 100) / 100;
  return Math.round(Math.round(price / size) * size * 100) / 100;
}

export interface PriceRange {
  min: number;
  max: number;
}

/**
 * Band holding 1–99% of traded volume. A single block print or a bad tick far
 * from the touch otherwise compresses every real row into one pixel.
 */
export function robustPriceRange(
  volumeByPrice: Map<number, number>,
  rowSize = 0.05,
): PriceRange {
  const entries = [...volumeByPrice.entries()]
    .filter(([, volume]) => volume > 0)
    .sort((a, b) => a[0] - b[0]);
  if (entries.length < 8) {
    const min = entries[0]?.[0] ?? 0;
    const max = entries[entries.length - 1]?.[0] ?? 0;
    return { min, max };
  }
  const total = entries.reduce((sum, [, volume]) => sum + volume, 0);
  const lowCut = total * 0.01;
  const highCut = total * 0.99;
  let cumulative = 0;
  let min = entries[0][0];
  let max = entries[entries.length - 1][0];
  let minSet = false;
  for (const [price, volume] of entries) {
    cumulative += volume;
    if (!minSet && cumulative >= lowCut) {
      min = price;
      minSet = true;
    }
    if (cumulative >= highCut) {
      max = price;
      break;
    }
  }
  const mid = (min + max) / 2;
  const floor = Math.max(rowSize * 8, mid * 0.001);
  const span = max - min;
  if (span < floor) {
    min = mid - floor / 2;
    max = mid + floor / 2;
  }
  return { min, max };
}

/** Smallest row size that keeps the visible range near `targetRows`. */
export function chooseRowSize(range: number, targetRows = 48): number {
  if (!(range > 0)) return 0.05;
  for (const size of ROW_SIZES) {
    if (range / size <= targetRows) return size;
  }
  return ROW_SIZES[ROW_SIZES.length - 1];
}

/**
 * Parse a session timestamp; bare `YYYY-MM-DDTHH:mm[:ss]` values are IST.
 *
 * `Date.parse` on a bare timestamp treats it as UTC, so `2026-12-03T09:15`
 * lands at 09:15 UTC (14:45 IST) on UTC hosts. An offset or `Z` suffix is
 * authoritative and passes through; everything else is stamped `+05:30`.
 */
export function parseIstTime(value: string): number {
  const text = String(value ?? "").trim();
  if (!text) return NaN;
  if (/[zZ]$/.test(text) || /[+-]\d{2}:?\d{2}$/.test(text)) return Date.parse(text);
  const withTime = text.length <= 10 ? `${text}T00:00:00` : text;
  return Date.parse(`${withTime}+05:30`);
}

export function buildFootprint(
  payload: OrderFlowPayload,
  rowSize?: number,
  targetRows = 48,
): FootprintModel {
  const bars = payload.bars ?? [];
  const observed = new Set<number>();
  for (const bar of bars) {
    for (const level of bar.levels) observed.add(level.price);
  }
  // Do not let the session profile stretch the visible ladder: a 60-minute
  // window otherwise inherits the whole day's range and picks 5-point rows.
  for (const level of payload.book?.bids ?? []) observed.add(level.price);
  for (const level of payload.book?.asks ?? []) observed.add(level.price);

  const observedList = [...observed].filter((p) => p > 0).sort((a, b) => a - b);
  const rawMin = observedList.length ? observedList[0] : 0;
  const rawMax = observedList.length ? observedList[observedList.length - 1] : 0;
  const size = rowSize && rowSize > 0 ? rowSize : chooseRowSize(rawMax - rawMin, targetRows);

  const columns: FootprintColumn[] = bars.map((bar) => {
    const cells = new Map<number, FootprintCell>();
    for (const level of bar.levels) {
      const price = bucketPrice(level.price, size);
      const cell = cells.get(price) ?? { price, buy: 0, sell: 0, unknown: 0, total: 0 };
      cell.buy += level.buy;
      cell.sell += level.sell;
      cell.unknown += level.unknown;
      cell.total += level.buy + level.sell + level.unknown;
      cells.set(price, cell);
    }
    return {
      t: bar.t,
      label: bar.t.slice(11, 16),
      cells,
      volume: bar.volume,
      delta: bar.delta,
      cvd: bar.cvd,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      poc: null,
      vah: null,
      val: null,
    };
  });

  let maxCell = 0;
  let maxAttributed = 0;
  let maxAbsCellDelta = 0;
  let maxAbsDelta = 0;
  const present: number[] = [];
  const attributedValues: number[] = [];
  for (const column of columns) {
    annotateColumn(column, size);
    maxAbsDelta = Math.max(maxAbsDelta, Math.abs(column.delta));
    for (const cell of column.cells.values()) {
      maxCell = Math.max(maxCell, cell.total);
      maxAttributed = Math.max(maxAttributed, cell.buy + cell.sell);
      maxAbsCellDelta = Math.max(maxAbsCellDelta, Math.abs(cell.buy - cell.sell));
      if (cell.buy + cell.sell > 0) attributedValues.push(cell.buy + cell.sell);
      present.push(cell.price);
    }
  }
  const cellP90 = quantile(attributedValues, 0.9);
  const cellP99 = quantile(attributedValues, 0.99);
  const volumeByPrice = new Map<number, number>();
  for (const column of columns) {
    for (const cell of column.cells.values()) {
      volumeByPrice.set(cell.price, (volumeByPrice.get(cell.price) ?? 0) + cell.total);
    }
  }
  // Only the touch belongs on the price axis when prints exist. Drawing every
  // book level (some are many points away) stretched a 2-point traded range
  // into 60 mostly-empty rows. With no prints yet, fall back to the book so a
  // freshly started recorder still shows something.
  const bookBids = payload.book?.bids ?? [];
  const bookAsks = payload.book?.asks ?? [];
  if (bookBids.length || bookAsks.length) {
    const bestBid = bookBids.reduce((best, level) => Math.max(best, level.price), 0);
    const bestAsk = bookAsks.reduce(
      (best, level) => (best === 0 ? level.price : Math.min(best, level.price)),
      0,
    );
    if (bestBid > 0) present.push(bucketPrice(bestBid, size));
    if (bestAsk > 0) present.push(bucketPrice(bestAsk, size));
  }
  if (present.length === 0) {
    for (const level of [...bookBids, ...bookAsks]) {
      present.push(bucketPrice(level.price, size));
    }
  }
  if (present.length === 0) present.push(...observedList.map((p) => bucketPrice(p, size)));

  // One far-off print must not stretch the whole chart into a single visible
  // line. Keep the band that carries 1–99% of volume; the session high/low
  // still report the outlier, but the footprint stays readable.
  const robust = robustPriceRange(volumeByPrice, size);
  let inRange = present.filter((price) => price >= robust.min && price <= robust.max);
  if (inRange.length === 0) inRange = present;

  let priceMin = inRange.length ? Math.min(...inRange) : 0;
  let priceMax = inRange.length ? Math.max(...inRange) : 0;
  // The current price and touch must always be visible, even when the robust
  // band cut them out; a chart that hides "where we are" is worse than one
  // that is 1% less tidy.
  const lastPrice = payload.session?.last;
  if (lastPrice != null && lastPrice > 0) {
    const snapped = bucketPrice(lastPrice, size);
    priceMin = Math.min(priceMin, snapped);
    priceMax = Math.max(priceMax, snapped);
  }
  const prices: number[] = [];
  if (present.length) {
    for (let price = priceMin; price <= priceMax + 1e-9; price += size) {
      prices.push(Math.round(price * 100) / 100);
    }
  }

  let poc: number | null = null;
  let pocVolume = 0;
  for (const [price, volume] of volumeByPrice) {
    if (volume > pocVolume) {
      pocVolume = volume;
      poc = price;
    }
  }

  const heat = buildHeat(payload.book_series, size);
  const bigOrders = buildBigOrders(payload, size);
  const barStart = columns.length ? parseIstTime(columns[0].t) : 0;
  const barEnd = columns.length ? parseIstTime(columns[columns.length - 1].t) + 60_000 : 0;
  const heatStart = heat?.snapshots[0]?.t ?? 0;
  const heatEnd = heat?.snapshots[heat.snapshots.length - 1]?.t ?? 0;
  const times = [barStart, barEnd, heatStart, heatEnd].filter((t) => Number.isFinite(t) && t > 0);
  let timeStart = times.length ? Math.min(...times) : 0;
  let timeEnd = times.length ? Math.max(...times) : 0;
  if (!(timeEnd > timeStart)) {
    timeEnd = timeStart + 60_000;
  }

  return {
    symbol: payload.symbol,
    contract: payload.contract,
    columns,
    prices,
    priceMin,
    priceMax,
    rowSize: size,
    maxCell: maxCell || 1,
    maxAttributed: maxAttributed || 1,
    maxAbsCellDelta: maxAbsCellDelta || 1,
    cellP90: cellP90 || 1,
    cellP99: cellP99 || cellP90 || 1,
    maxAbsDelta: maxAbsDelta || 1,
    poc,
    last: payload.session?.last ?? null,
    live: payload.live,
    session: payload.session ?? null,
    book: payload.book ?? null,
    capabilities: payload.capabilities,
    limits: payload.limits ?? {},
    timeStart,
    timeEnd,
    heat,
    bigOrders,
  };
}

export interface AbsorptionEvent {
  /** Bucket start (epoch ms) of the candle this event belongs to. */
  t: number;
  price: number;
  side: "buy" | "sell";
  qty: number;
  delta: number;
  title: string;
  detail: string;
  /** Inferred follow-through, never an exchange/position fact. */
  read?: string;
}

/**
 * Absorption = aggressive volume at a level that does not make progress.
 *
 * This is a heuristic on the prints we have, not an exchange flag: a large
 * sell at/under the candle low whose close recovers is buyers absorbing; a
 * large buy at/over the high whose close rejects is sellers absorbing. The
 * source chart's "depth (est.)" wording is intentionally not copied — we only
 * report the 5 levels we can see.
 */
export function computeAbsorption(
  payload: OrderFlowPayload,
  tick = 0.05,
  minutes = 5,
): AbsorptionEvent[] {
  const perBar = new Map<string, AbsorptionEvent>();
  const consider = (event: AbsorptionEvent) => {
    const key = `${event.t}-${event.side}`;
    const prev = perBar.get(key);
    if (!prev || event.qty > prev.qty) perBar.set(key, event);
  };

  for (const bar of payload.bars ?? []) {
    if (bar.high == null || bar.low == null || bar.close == null) continue;
    const range = bar.high - bar.low;
    if (!(range > 0)) continue;
    const tol = Math.max(tick * 2, range * 0.12);
    const bucket = Math.floor(parseIstTime(bar.t) / (minutes * 60_000)) * minutes * 60_000;
    const floor = Math.max(tick * 2, bar.volume * 0.1);

    // Aggregated cells, not just singleton prints: the sell volume sitting at
    // the candle low that failed to push the close lower is absorption.
    let sellLevel: { price: number; qty: number } | null = null;
    let buyLevel: { price: number; qty: number } | null = null;
    for (const level of bar.levels ?? []) {
      if (level.sell >= floor && (!sellLevel || level.sell > sellLevel.qty)) {
        sellLevel = { price: level.price, qty: level.sell };
      }
      if (level.buy >= floor && (!buyLevel || level.buy > buyLevel.qty)) {
        buyLevel = { price: level.price, qty: level.buy };
      }
    }
    if (sellLevel && sellLevel.price <= bar.low + tol * 1.5 && bar.close > sellLevel.price + tol * 0.5) {
      consider({
        t: bucket,
        price: sellLevel.price,
        side: "buy",
        qty: sellLevel.qty,
        delta: bar.delta,
        title: `Buyers absorbed selling at ${formatPrice(sellLevel.price)}`,
        detail: `Qty ${formatQty(sellLevel.qty)} · Δ ${formatQty(bar.delta)} · price held above`,
      });
    }
    if (buyLevel && buyLevel.price >= bar.high - tol * 1.5 && bar.close < buyLevel.price - tol * 0.5) {
      consider({
        t: bucket,
        price: buyLevel.price,
        side: "sell",
        qty: buyLevel.qty,
        delta: bar.delta,
        title: `Sellers absorbed buying at ${formatPrice(buyLevel.price)}`,
        detail: `Qty ${formatQty(buyLevel.qty)} · Δ ${formatQty(bar.delta)} · price held below`,
      });
    }
  }

  // Keep the large-print case too: a single aggressive print at the edge that
  // the candle rejects is the cleanest absorption signal.
  for (const print of payload.big_prints ?? []) {
    if (!print.side) continue;
    const bar = (payload.bars ?? []).find((row) => row.t.slice(0, 16) === print.t.slice(0, 16));
    if (!bar || bar.high == null || bar.low == null || bar.close == null) continue;
    const range = bar.high - bar.low;
    if (!(range > 0)) continue;
    const tol = Math.max(tick * 2, range * 0.12);
    const bucket = Math.floor(parseIstTime(bar.t) / (minutes * 60_000)) * minutes * 60_000;
    if (print.side < 0 && print.price <= bar.low + tol && bar.close > print.price + tol * 0.5) {
      consider({
        t: bucket,
        price: print.price,
        side: "buy",
        qty: print.qty,
        delta: bar.delta,
        title: `Buyers absorbed selling at ${formatPrice(print.price)}`,
        detail: `Qty ${formatQty(print.qty)} · Δ ${formatQty(bar.delta)} · price held above`,
      });
    } else if (print.side > 0 && print.price >= bar.high - tol && bar.close < print.price - tol * 0.5) {
      consider({
        t: bucket,
        price: print.price,
        side: "sell",
        qty: print.qty,
        delta: bar.delta,
        title: `Sellers absorbed buying at ${formatPrice(print.price)}`,
        detail: `Qty ${formatQty(print.qty)} · Δ ${formatQty(bar.delta)} · price held below`,
      });
    }
  }
  const allBars = payload.bars ?? [];
  const readFor = (event: AbsorptionEvent): string => {
    const follow = allBars.filter((bar) => {
      const t = parseIstTime(bar.t);
      return t > event.t && t <= event.t + 15 * 60_000;
    });
    if (follow.length === 0) return "Absorption";
    const close = follow[follow.length - 1].close ?? 0;
    const delta = follow.reduce((sum, bar) => sum + bar.delta, 0);
    const moved =
      event.side === "buy"
        ? close > event.price + 0.15
        : close < event.price - 0.15;
    if (event.side === "buy" && moved) {
      return delta > 0 ? "Likely short covering" : "Bid absorbed, price up";
    }
    if (event.side === "sell" && moved) {
      return delta < 0 ? "Likely long unwind" : "Offer absorbed, price down";
    }
    return "Absorption";
  };

  // The source labels ~6-8 events; more than that turns the chart into a wall
  // of boxes. Keep the largest events, then restore chronological order.
  return [...perBar.values()]
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 8)
    .map((event) => ({ ...event, read: readFor(event) }))
    .sort((a, b) => a.t - b.t);
}

export interface FlowRead {
  label: string;
  tone: "bull" | "bear" | "neutral";
  detail: string;
}

/**
 * Last-15-minute read. `Likely short covering` is an inference from a sell
 * absorption that held and a higher close — not position/OI data.
 */
export function flowRead(payload: OrderFlowPayload, minutes = 5): FlowRead | null {
  const bars = payload.bars ?? [];
  if (bars.length < 3) return null;
  const end = parseIstTime(bars[bars.length - 1].t);
  const recent = bars.filter((bar) => parseIstTime(bar.t) >= end - 15 * 60_000);
  if (recent.length < 2) return null;
  const first = recent[0];
  const last = recent[recent.length - 1];
  const change = (last.close ?? 0) - (first.open ?? 0);
  const delta = recent.reduce((sum, bar) => sum + bar.delta, 0);
  const absorption = computeAbsorption({ ...payload, bars: recent }, 0.05, minutes);
  const buyAbs = absorption.filter((event) => event.side === "buy");
  const sellAbs = absorption.filter((event) => event.side === "sell");
  const deltaText = `Δ ${formatQty(delta)}`;
  const priceText = `${change >= 0 ? "+" : ""}${change.toFixed(1)} pts`;

  if (change > 0 && buyAbs.length > 0) {
    return {
      label: "Likely short covering",
      tone: "bull",
      detail: `sells absorbed at ${formatPrice(buyAbs[0].price)} · ${priceText} · ${deltaText}`,
    };
  }
  if (change > 0) {
    return { label: "Buyers in control", tone: "bull", detail: `${priceText} · ${deltaText}` };
  }
  if (change < 0 && sellAbs.length > 0) {
    return {
      label: "Likely long unwind",
      tone: "bear",
      detail: `buys absorbed at ${formatPrice(sellAbs[0].price)} · ${priceText} · ${deltaText}`,
    };
  }
  if (change < 0) {
    return { label: "Sellers in control", tone: "bear", detail: `${priceText} · ${deltaText}` };
  }
  return { label: "Balanced", tone: "neutral", detail: `${priceText} · ${deltaText}` };
}

export interface SessionValueArea {
  poc: number;
  vah: number;
  val: number;
}

/** Value area (default 70%) expanded outward from the POC. */
export function sessionValueArea(
  payload: OrderFlowPayload,
  pct = 0.7,
): SessionValueArea | null {
  const rows = (payload.profile ?? []).filter((row) => row.total > 0);
  if (rows.length === 0) return null;
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const pocRow = rows.reduce((best, row) => (row.total > best.total ? row : best), rows[0]);
  const pocIndex = rows.indexOf(pocRow);
  let low = pocIndex;
  let high = pocIndex;
  let covered = pocRow.total;
  while (covered < total * pct && (low > 0 || high < rows.length - 1)) {
    const below = low > 0 ? rows[low - 1].total : -1;
    const above = high < rows.length - 1 ? rows[high + 1].total : -1;
    if (above >= below) {
      high += 1;
      covered += rows[high].total;
    } else {
      low -= 1;
      covered += rows[low].total;
    }
  }
  return { poc: pocRow.price, vah: rows[high].price, val: rows[low].price };
}

/** Aggregate 1-minute bars into the candle view's timeframe. */
export function aggregateBars(
  bars: OrderFlowPayload["bars"],
  minutes: number,
): OrderFlowPayload["bars"] {
  if (minutes <= 1) return bars;
  const size = minutes * 60_000;
  const groups = new Map<number, OrderFlowPayload["bars"]>();
  for (const bar of bars ?? []) {
    const ms = parseIstTime(bar.t);
    if (!Number.isFinite(ms)) continue;
    const bucket = Math.floor(ms / size) * size;
    const list = groups.get(bucket) ?? [];
    list.push(bar);
    groups.set(bucket, list);
  }
  const istStamp = (ms: number): string => {
    const local = new Date(ms)
      .toLocaleString("sv-SE", { timeZone: "Asia/Kolkata" })
      .replace(" ", "T");
    return `${local}+05:30`;
  };

  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bucket, list]) => {
      const first = list[0];
      const last = list[list.length - 1];
      const levels = new Map<number, { price: number; buy: number; sell: number; unknown: number }>();
      for (const bar of list) {
        for (const level of bar.levels ?? []) {
          const row = levels.get(level.price) ?? {
            price: level.price,
            buy: 0,
            sell: 0,
            unknown: 0,
          };
          row.buy += level.buy;
          row.sell += level.sell;
          row.unknown += level.unknown;
          levels.set(level.price, row);
        }
      }
      return {
        ...first,
        t: istStamp(bucket),
        open: first.open,
        high: Math.max(...list.map((b) => b.high ?? -Infinity)),
        low: Math.min(...list.map((b) => b.low ?? Infinity)),
        close: last.close,
        volume: list.reduce((sum, b) => sum + b.volume, 0),
        buy: list.reduce((sum, b) => sum + b.buy, 0),
        sell: list.reduce((sum, b) => sum + b.sell, 0),
        unknown: list.reduce((sum, b) => sum + b.unknown, 0),
        delta: list.reduce((sum, b) => sum + b.delta, 0),
        cvd: last.cvd,
        coalesced: list.reduce((sum, b) => sum + b.coalesced, 0),
        levels: [...levels.values()].sort((a, b) => a.price - b.price),
      };
    })
    .filter((bar) => Number.isFinite(bar.high) && Number.isFinite(bar.low));
}

/**
 * Per-bar footprint annotations, following the standard footprint reading:
 * 2.5× the diagonal one row away is an imbalance (4% noise floor), 3 in a row
 * is a stack, and the 70% value area grows outward from the POC.
 */
function annotateColumn(column: FootprintColumn, size: number): void {
  const cells = [...column.cells.values()].sort((a, b) => a.price - b.price);
  if (cells.length === 0) return;
  const loudest = Math.max(...cells.map((cell) => cell.buy + cell.sell));
  const floor = loudest * 0.04;
  for (const cell of cells) {
    const below = column.cells.get(bucketPrice(cell.price - size, size));
    const above = column.cells.get(bucketPrice(cell.price + size, size));
    cell.buyImbalance =
      cell.buy > 0 &&
      cell.buy >= floor &&
      cell.buy >= (below?.sell ?? 0) * 2.5;
    cell.sellImbalance =
      cell.sell > 0 &&
      cell.sell >= floor &&
      cell.sell >= (above?.buy ?? 0) * 2.5;
  }

  const markRuns = (
    flags: boolean[],
    field: "stackedBuy" | "stackedSell",
  ) => {
    let start = -1;
    for (let i = 0; i <= flags.length; i++) {
      const on = i < flags.length && flags[i];
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        if (i - start >= 3) {
          for (let j = start; j < i; j++) cells[j][field] = true;
        }
        start = -1;
      }
    }
  };
  markRuns(cells.map((cell) => !!cell.buyImbalance), "stackedBuy");
  markRuns(cells.map((cell) => !!cell.sellImbalance), "stackedSell");

  const total = cells.reduce((sum, cell) => sum + cell.buy + cell.sell, 0);
  if (!(total > 0)) return;
  let pocIndex = 0;
  for (let i = 1; i < cells.length; i++) {
    if (cells[i].buy + cells[i].sell > cells[pocIndex].buy + cells[pocIndex].sell) {
      pocIndex = i;
    }
  }
  let low = pocIndex;
  let high = pocIndex;
  let held = cells[pocIndex].buy + cells[pocIndex].sell;
  while (held < total * 0.7 && (low > 0 || high < cells.length - 1)) {
    const below = low > 0 ? cells[low - 1].buy + cells[low - 1].sell : -1;
    const above = high < cells.length - 1 ? cells[high + 1].buy + cells[high + 1].sell : -1;
    if (above >= below) {
      high += 1;
      held += above;
    } else {
      low -= 1;
      held += below;
    }
  }
  for (let i = low; i <= high; i++) cells[i].inValueArea = true;
  column.poc = cells[pocIndex].price;
  column.vah = cells[high].price;
  column.val = cells[low].price;
}

export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index];
}

function buildBigOrders(
  payload: OrderFlowPayload,
  size: number,
): BigOrdersModel {
  const printsAll: BigPrint[] = (payload.big_prints ?? [])
    .map((row) => ({
      t: parseIstTime(row.t),
      price: bucketPrice(row.price, size),
      qty: row.qty,
      side: row.side,
    }))
    .filter((row) => Number.isFinite(row.t) && row.qty > 0)
    .sort((a, b) => b.qty - a.qty);
  const printCut = quantile(printsAll.map((row) => row.qty), 0.95);
  // Strictly above p95: when every fill is one lot (65), nothing is "big" and
  // the rail/markers stay empty instead of painting the whole tape.
  const prints = (
    printsAll.length >= 10
      ? printsAll.filter((row) => row.qty > printCut)
      : printsAll
  ).slice(0, 24);

  const allQty: number[] = [];
  for (const snapshot of payload.book_series ?? []) {
    for (const [, qty] of [...(snapshot.b ?? []), ...(snapshot.a ?? [])]) {
      if (qty > 0) allQty.push(qty);
    }
  }
  // p90, not p95: with only five levels per snapshot a strict p95 cut keeps
  // walls that appeared in a single snapshot, so every age read 0m.
  const wallCut = quantile(allQty, 0.9);
  const grouped = new Map<string, BigWall>();
  if (wallCut > 0) {
    for (const snapshot of payload.book_series ?? []) {
      const t = parseIstTime(snapshot.t);
      if (!Number.isFinite(t)) continue;
      for (const [side, rows] of [
        [-1, snapshot.b ?? []] as const,
        [1, snapshot.a ?? []] as const,
      ]) {
        for (const [price, qty, orders] of rows) {
          if (qty < wallCut) continue;
          const bucket = bucketPrice(price, size);
          const key = `${side}:${bucket}`;
          const wall = grouped.get(key) ?? {
            price: bucket,
            side: side as 1 | -1,
            qty,
            firstT: t,
            lastT: t,
            ageMin: 0,
            orders: 0,
          };
          wall.qty = Math.max(wall.qty, qty);
          wall.firstT = Math.min(wall.firstT, t);
          wall.lastT = Math.max(wall.lastT, t);
          wall.orders = Math.max(wall.orders, orders || 0);
          grouped.set(key, wall);
        }
      }
    }
  }
  const walls = [...grouped.values()]
    .map((wall) => ({ ...wall, ageMin: Math.max(0, (wall.lastT - wall.firstT) / 60_000) }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 12);

  return { walls, prints, wallCut, printCut };
}

function buildHeat(
  series: OrderFlowPayload["book_series"],
  size: number,
  maxColumns = 480,
): HeatModel | null {
  if (!series || series.length === 0) return null;
  const stride = Math.max(1, Math.ceil(series.length / maxColumns));
  const snapshots: HeatSnapshot[] = [];
  const values: number[] = [];
  let maxQty = 0;
  for (let i = 0; i < series.length; i += stride) {
    const row = series[i];
    const t = parseIstTime(row.t);
    if (!Number.isFinite(t)) continue;
    const levels: HeatLevel[] = [];
    for (const [price, qty] of row.b ?? []) {
      const p = bucketPrice(price, size);
      levels.push({ price: p, qty, side: -1 });
      maxQty = Math.max(maxQty, qty);
      if (qty > 0) values.push(qty);
    }
    for (const [price, qty] of row.a ?? []) {
      const p = bucketPrice(price, size);
      levels.push({ price: p, qty, side: 1 });
      maxQty = Math.max(maxQty, qty);
      if (qty > 0) values.push(qty);
    }
    if (levels.length) snapshots.push({ t, levels });
  }
  if (snapshots.length === 0) return null;
  return { snapshots, maxQty: maxQty || 1, p99: quantile(values, 0.99) };
}

export interface FootprintLayout {
  width: number;
  height: number;
  left: number;
  plotX: number;
  top: number;
  plotW: number;
  plotH: number;
  rowH: number;
  colW: number;
  axisW: number;
  ladderW: number;
  ladderX: number;
  deltaTop: number;
  deltaH: number;
}

export const LAYOUT = {
  left: 8,
  top: 18,
  bottom: 34,
  deltaH: 54,
  axisW: 72,
  ladderMin: 118,
  ladderMax: 208,
} as const;

export function buildLayout(model: FootprintModel, width: number, height: number): FootprintLayout {
  const compact = width < 640;
  const ladderW = compact
    ? 0
    : Math.max(
        LAYOUT.ladderMin,
        Math.min(LAYOUT.ladderMax, Math.round(width * 0.17)),
      );
  const axisW = compact ? 54 : LAYOUT.axisW;
  const left = LAYOUT.left;
  const plotX = left;
  const top = LAYOUT.top;
  const plotW = Math.max(10, width - plotX - axisW - ladderW);
  const deltaH = compact ? 44 : LAYOUT.deltaH;
  const bottom = compact ? 28 : LAYOUT.bottom;
  const plotH = Math.max(10, height - top - bottom - deltaH);
  const rows = Math.max(model.prices.length, 1);
  const cols = Math.max(model.columns.length, 1);
  return {
    width,
    height,
    left,
    plotX,
    top,
    plotW,
    plotH,
    rowH: plotH / rows,
    colW: plotW / cols,
    axisW,
    ladderW,
    ladderX: plotX + plotW + axisW,
    deltaTop: top + plotH,
    deltaH,
  };
}

/** Price at the top edge of a row (prices ascend bottom-up). */
export function priceToY(layout: FootprintLayout, model: FootprintModel, price: number): number {
  const row = (model.priceMax - price) / model.rowSize;
  return layout.top + row * layout.rowH;
}

export function yToPrice(layout: FootprintLayout, model: FootprintModel, y: number): number {
  const row = (y - layout.top) / layout.rowH;
  return model.priceMax - row * model.rowSize;
}

export function timeToX(layout: FootprintLayout, model: FootprintModel, t: number): number {
  const span = model.timeEnd - model.timeStart;
  if (!(span > 0)) return layout.plotX;
  return layout.plotX + ((t - model.timeStart) / span) * layout.plotW;
}

/** Median spacing between footprint columns (1m / 5m / 15m bucket). */
export function columnSpanMs(model: FootprintModel): number {
  if (model.columns.length < 2) return 60_000;
  const diffs: number[] = [];
  for (let i = 1; i < model.columns.length; i++) {
    const diff = parseIstTime(model.columns[i].t) - parseIstTime(model.columns[i - 1].t);
    if (diff > 0) diffs.push(diff);
  }
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)] || 60_000;
}

export function columnAt(
  layout: FootprintLayout,
  model: FootprintModel,
  x: number,
): number | null {
  if (x < layout.plotX || x > layout.plotX + layout.plotW) return null;
  const span = model.timeEnd - model.timeStart;
  if (!(span > 0)) return null;
  const t = model.timeStart + ((x - layout.plotX) / layout.plotW) * span;
  const width = columnSpanMs(model);
  for (let i = 0; i < model.columns.length; i++) {
    const start = parseIstTime(model.columns[i].t);
    if (t >= start && t < start + width) return i;
  }
  return null;
}

export interface FootprintHit {
  column: FootprintColumn;
  price: number;
  cell: FootprintCell | null;
  t: number;
}

export function hitTest(
  layout: FootprintLayout,
  model: FootprintModel,
  x: number,
  y: number,
): FootprintHit | null {
  if (y < layout.top || y > layout.top + layout.plotH) return null;
  const index = columnAt(layout, model, x);
  if (index == null || index < 0 || index >= model.columns.length) return null;
  const price = bucketPrice(yToPrice(layout, model, y), model.rowSize);
  const column = model.columns[index];
  return {
    column,
    price,
    cell: column.cells.get(price) ?? null,
    t: parseIstTime(column.t),
  };
}

export function formatQty(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 10_000_000) return `${(value / 10_000_000).toFixed(2)}Cr`;
  if (abs >= 100_000) return `${(value / 100_000).toFixed(2)}L`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${Math.round(value)}`;
}

export function formatSignedQty(value: number): string {
  const text = formatQty(Math.abs(value));
  if (value > 0) return `+${text}`;
  if (value < 0) return `-${text}`;
  return text;
}

export function formatPrice(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
