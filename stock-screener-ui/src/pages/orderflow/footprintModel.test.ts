import { describe, expect, test } from "vitest";
import {
  aggregateBars,
  buildFootprint,
  buildLayout,
  chooseRowSize,
  columnAt,
  columnSpanMs,
  computeAbsorption,
  sessionValueArea,
  formatQty,
  hitTest,
  priceToY,
  parseIstTime,
  quantile,
  robustPriceRange,
  timeToX,
  yToPrice,
} from "./footprintModel";
import type { OrderFlowPayload } from "@/api/orderflow";

export function samplePayload(over: Partial<OrderFlowPayload> = {}): OrderFlowPayload {
  return {
    symbol: "NIFTY-FUT",
    contract: "NIFTY26DECFUT",
    feed: "fyers",
    live: true,
    market_open: true,
    capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
    session: {
      first_ts: "2026-12-03T09:15:00+05:30",
      last_ts: "2026-12-03T09:16:00+05:30",
      open: 25750,
      high: 25751,
      low: 25749.5,
      last: 25750.5,
      prev_close: 25700,
      change_pct: 0.1965,
      volume: 500,
      day_volume: 2_100_000,
      buy: 300,
      sell: 180,
      unknown: 20,
      delta: 120,
      cvd: 120,
      prints: 12,
      coalesced: 0,
      unknown_pct: 4,
    },
    bars: [
      {
        t: "2026-12-03T09:15",
        open: 25750,
        high: 25750.5,
        low: 25749.5,
        close: 25750.5,
        volume: 200,
        buy: 120,
        sell: 80,
        unknown: 0,
        delta: 40,
        cvd: 40,
        coalesced: 0,
        levels: [
          { price: 25749.5, buy: 0, sell: 80, unknown: 0 },
          { price: 25750, buy: 60, sell: 20, unknown: 0 },
          { price: 25750.5, buy: 60, sell: 0, unknown: 0 },
        ],
      },
      {
        t: "2026-12-03T09:16",
        open: 25750.5,
        high: 25751,
        low: 25750,
        close: 25751,
        volume: 300,
        buy: 180,
        sell: 100,
        unknown: 20,
        delta: 80,
        cvd: 120,
        coalesced: 1,
        levels: [
          { price: 25750, buy: 40, sell: 40, unknown: 20 },
          { price: 25750.5, buy: 60, sell: 20, unknown: 0 },
          { price: 25751, buy: 80, sell: 40, unknown: 0 },
        ],
      },
    ],
    profile: [
      { price: 25749.5, buy: 0, sell: 80, unknown: 0, total: 80 },
      { price: 25750, buy: 100, sell: 60, unknown: 20, total: 180 },
      { price: 25750.5, buy: 120, sell: 20, unknown: 0, total: 140 },
      { price: 25751, buy: 80, sell: 40, unknown: 0, total: 120 },
    ],
    book: {
      t: "2026-12-03T09:16:00+05:30",
      bids: [
        { price: 25750.5, quantity: 75, orders: 3 },
        { price: 25750.45, quantity: 150, orders: 4 },
      ],
      asks: [
        { price: 25750.55, quantity: 90, orders: 2 },
        { price: 25750.6, quantity: 210, orders: 5 },
      ],
    },
    book_series: [
      {
        t: "2026-12-03T09:15:00+05:30",
        b: [[25750.5, 75, 3], [25750.45, 150, 4]],
        a: [[25750.55, 90, 2], [25750.6, 210, 5]],
      },
      {
        t: "2026-12-03T09:16:00+05:30",
        b: [[25750.5, 130, 5], [25750.45, 95, 2]],
        a: [[25750.55, 110, 3], [25750.6, 180, 4]],
      },
    ],
    limits: { side: "inferred from best bid/ask at print time" },
    ...over,
  };
}

describe("chooseRowSize", () => {
  test("picks the smallest row size that fits the target", () => {
    expect(chooseRowSize(2, 64)).toBe(0.05);
    expect(chooseRowSize(30, 64)).toBe(0.5);
    expect(chooseRowSize(300, 64)).toBe(5);
  });

  test("never returns zero", () => {
    expect(chooseRowSize(0)).toBe(0.05);
  });
});

describe("buildFootprint", () => {
  test("groups prints by row size and keeps buy/sell split", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    expect(model.columns).toHaveLength(2);
    expect(model.rowSize).toBe(0.5);
    const first = model.columns[0];
    expect(first.cells.get(25750)?.buy).toBe(60);
    expect(first.cells.get(25750)?.sell).toBe(20);
    expect(first.cells.get(25750)?.total).toBe(80);
    expect(first.delta).toBe(40);
  });

  test("auto row size keeps the price range readable", () => {
    const model = buildFootprint(samplePayload());
    expect(model.prices.length).toBeGreaterThan(0);
    expect(model.prices.length).toBeLessThanOrEqual(65);
    expect(model.priceMin).toBeLessThan(model.priceMax);
  });

  test("labels the first column with the bare bar time in IST", () => {
    const model = buildFootprint(samplePayload());
    expect(model.columns[0].label).toBe("09:15");
  });

  test("marks diagonal imbalances, POC and value area", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const column = model.columns[0];
    // buy 60 at 25,750.5 vs sell 20 one row below -> 3x, above the 2.5x rule.
    expect(column.cells.get(25750.5)?.buyImbalance).toBe(true);
    expect(column.poc).not.toBeNull();
    expect(column.vah).toBeGreaterThanOrEqual(column.val ?? 0);
    expect(
      [...column.cells.values()].some((cell) => cell.inValueArea),
    ).toBe(true);
  });

  test("marks unusual cells by percentile, not a linear ramp", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    expect(model.cellP90).toBeGreaterThan(0);
    expect(model.cellP99).toBeGreaterThanOrEqual(model.cellP90);
    expect(model.heat?.p99).toBeGreaterThan(0);
  });

  test("builds big-order walls and prints", () => {
    const payload = samplePayload({
      big_prints: [
        { t: "2026-12-03T09:15:30+05:30", price: 25750, qty: 500, side: 1 },
        { t: "2026-12-03T09:15:40+05:30", price: 25749.5, qty: 200, side: -1 },
      ],
    });
    const model = buildFootprint(payload, 0.5);
    expect(model.bigOrders.prints[0].qty).toBe(500);
    expect(model.bigOrders.prints[0].side).toBe(1);
    expect(model.bigOrders.walls.length).toBeGreaterThan(0);
    expect(model.bigOrders.walls[0].ageMin).toBeGreaterThanOrEqual(0);
  });

  test("builds a book heatmap from the snapshots", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    expect(model.heat?.snapshots).toHaveLength(2);
    expect(model.heat?.maxQty).toBe(210);
    expect(model.heat?.snapshots[0].levels.some((l) => l.side === -1)).toBe(true);
  });

  test("uses the book when there are no prints", () => {
    const model = buildFootprint(
      samplePayload({ bars: [], profile: [], session: null }),
      0.05,
    );
    expect(model.prices).toContain(25750.5);
    expect(model.priceMin).toBe(25750.5);
    expect(model.priceMax).toBe(25750.55);
  });
});

describe("absorption + session levels", () => {
  test("flags buyers absorbing a sell at the low", () => {
    const payload = samplePayload({
      big_prints: [
        { t: "2026-12-03T09:15:10+05:30", price: 25749.5, qty: 500, side: -1 },
      ],
    });
    const events = computeAbsorption(payload, 0.05, 5);
    expect(events).toHaveLength(1);
    expect(events[0].side).toBe("buy");
    expect(events[0].qty).toBe(500);
    expect(events[0].title).toContain("Buyers absorbed");
  });

  test("flags sellers absorbing a buy at the high", () => {
    const base = samplePayload();
    const rejected = { ...base.bars[1], close: 25750.2, high: 25751 };
    const payload = samplePayload({
      bars: [rejected],
      big_prints: [
        { t: "2026-12-03T09:16:10+05:30", price: 25751, qty: 400, side: 1 },
      ],
    });
    const events = computeAbsorption(payload, 0.05, 5);
    const sell = events.find((event) => event.side === "sell");
    expect(sell?.qty).toBe(400);
    expect(sell?.title).toContain("Sellers absorbed");
  });

  test("computes the value area around the POC", () => {
    const value = sessionValueArea(samplePayload(), 0.7);
    expect(value?.poc).toBe(25750);
    expect(value!.val).toBeLessThanOrEqual(25750);
    expect(value!.vah).toBeGreaterThanOrEqual(25750);
  });

  test("aggregates 1m bars into the candle timeframe", () => {
    const bars = aggregateBars(samplePayload().bars, 5);
    expect(bars).toHaveLength(1);
    expect(bars[0].open).toBe(25750);
    expect(bars[0].close).toBe(25751);
    expect(bars[0].high).toBe(25751);
    expect(bars[0].low).toBe(25749.5);
    expect(bars[0].volume).toBe(500);
  });
});

describe("parseIstTime", () => {
  test("parses a bare timestamp as IST, not UTC", () => {
    expect(parseIstTime("2026-12-03T09:15")).toBe(
      Date.parse("2026-12-03T09:15:00+05:30"),
    );
  });

  test("leaves an offset timestamp unchanged", () => {
    expect(parseIstTime("2026-12-03T09:15:00+05:30")).toBe(
      Date.parse("2026-12-03T09:15:00+05:30"),
    );
  });

  test("returns NaN for empty input", () => {
    expect(Number.isNaN(parseIstTime(""))).toBe(true);
    expect(Number.isNaN(parseIstTime("   "))).toBe(true);
  });
});

describe("quantile", () => {
  test("returns nearest-rank percentile", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4, 5], 0.99)).toBe(5);
    expect(quantile([], 0.9)).toBe(0);
  });
});

describe("robustPriceRange", () => {
  test("keeps a far block print from stretching the axis", () => {
    const volume = new Map<number, number>();
    for (let i = 0; i < 12; i++) volume.set(100 + i * 0.5, 100);
    volume.set(500, 1);
    const range = robustPriceRange(volume, 0.5);
    expect(range.max).toBeLessThan(500);
    expect(range.min).toBeGreaterThanOrEqual(100);
  });

  test("keeps a minimum readable span", () => {
    const volume = new Map<number, number>([[100, 10]]);
    for (let i = 1; i < 10; i++) volume.set(100 + i * 0.05, 10);
    const range = robustPriceRange(volume, 0.5);
    expect(range.max - range.min).toBeGreaterThanOrEqual(2);
  });
});

describe("layout", () => {
  test("price to y and back round-trips", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    for (const price of model.prices) {
      const y = priceToY(layout, model, price);
      expect(yToPrice(layout, model, y)).toBeCloseTo(price, 5);
    }
  });

  test("hit test finds the cell under a row centre", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    const price = 25750;
    const x = layout.plotX + layout.colW / 2;
    const y = priceToY(layout, model, price) + layout.rowH / 2;
    const hit = hitTest(layout, model, x, y);
    expect(hit?.column.label).toBe("09:15");
    expect(hit?.price).toBe(price);
    expect(hit?.cell?.buy).toBe(60);
  });

  test("hit test outside the plot returns null", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    expect(hitTest(layout, model, 1, 1)).toBeNull();
  });
});

describe("formatQty", () => {
  test("uses Indian compact units", () => {
    expect(formatQty(950)).toBe("950");
    expect(formatQty(2_500)).toBe("2.5k");
    expect(formatQty(250_000)).toBe("2.50L");
    expect(formatQty(25_000_000)).toBe("2.50Cr");
  });
});

describe("pan/zoom math", () => {
  test("timeToX maps start/end and is monotonic", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    expect(timeToX(layout, model, model.timeStart)).toBeCloseTo(layout.plotX, 5);
    expect(timeToX(layout, model, model.timeEnd)).toBeCloseTo(layout.plotX + layout.plotW, 5);
    expect(timeToX(layout, model, model.timeStart + (model.timeEnd - model.timeStart) / 2)).toBeCloseTo(
      layout.plotX + layout.plotW / 2,
      5,
    );
  });

  test("columnAt returns null outside the plot and at the right edge", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    expect(columnAt(layout, model, layout.plotX - 1)).toBeNull();
    expect(columnAt(layout, model, layout.plotX + layout.plotW + 1)).toBeNull();
    expect(columnAt(layout, model, layout.plotX + layout.plotW)).toBeNull();
  });

  test("columnAt finds the first and last in-range columns", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const layout = buildLayout(model, 900, 500);
    const firstX = timeToX(layout, model, parseIstTime(model.columns[0].t)) + 1;
    const lastX = timeToX(layout, model, parseIstTime(model.columns[model.columns.length - 1].t)) + 1;
    expect(columnAt(layout, model, firstX)).toBe(0);
    expect(columnAt(layout, model, lastX)).toBe(model.columns.length - 1);
  });

  test("compact layout disables the ladder below 640px", () => {
    const model = buildFootprint(samplePayload(), 0.5);
    const compact = buildLayout(model, 390, 844);
    expect(compact.ladderW).toBe(0);
    const wide = buildLayout(model, 1600, 1000);
    expect(wide.ladderW).toBeGreaterThan(0);
  });

  test("one-bar payload still yields a usable layout and column", () => {
    const payload = samplePayload({ bars: [samplePayload().bars[0]] });
    const model = buildFootprint(payload, 0.5);
    expect(model.columns).toHaveLength(1);
    const layout = buildLayout(model, 900, 500);
    expect(layout.colW).toBeGreaterThan(0);
    expect(layout.rowH).toBeGreaterThan(0);
    const x = layout.plotX + 2;
    expect(columnAt(layout, model, x)).toBe(0);
  });

  test("zero price range keeps a single row instead of NaNs", () => {
    // force a single traded price via book only
    const single = samplePayload({
      bars: [
        {
          ...samplePayload().bars[0],
          levels: [{ price: 25750, buy: 10, sell: 5, unknown: 0 }],
          high: 25750,
          low: 25750,
          open: 25750,
          close: 25750,
        },
      ],
    });
    const model = buildFootprint(single, 0.5);
    expect(model.priceMin).toBeLessThanOrEqual(model.priceMax);
    const layout = buildLayout(model, 900, 500);
    expect(Number.isFinite(layout.rowH)).toBe(true);
    expect(model.prices.length).toBeGreaterThanOrEqual(1);
  });

  test("240 one-minute bars keep column spacing sane", () => {
    const base = samplePayload();
    const bars = [];
    for (let i = 0; i < 240; i++) {
      const ms = parseIstTime(base.bars[0].t) + i * 60_000;
      const stamp = new Date(ms).toISOString().slice(0, 16);
      bars.push({ ...base.bars[0], t: stamp });
    }
    const payload = samplePayload({ bars });
    const model = buildFootprint(payload, 0.5);
    expect(model.columns).toHaveLength(240);
    expect(columnSpanMs(model)).toBe(60_000);
    const layout = buildLayout(model, 1600, 1000);
    expect(layout.colW).toBeGreaterThan(0);
    // right edge must not claim a column
    expect(columnAt(layout, model, layout.plotX + layout.plotW)).toBeNull();
  });
});
