import type { OrderFlowPayload } from "@/api/orderflow";
import { buildFootprint, type BigOrdersModel, type FootprintModel } from "@/pages/orderflow/footprintModel";

/**
 * Frozen order-flow tape built from the fixtures in
 * `src/test-utils/orderflowFixtures.ts` / `footprintModel.test.ts` (same NIFTY
 * future, 2026-12-03 09:15 session), extended to twelve 1-minute bars so the
 * footprint, candle aggregation and stats table have a readable specimen.
 * Pure literal data: no clock, no random, no network.
 */

type LevelSeed = readonly [priceDelta: number, buy: number, sell: number, unknown: number];

/** [open, close, levels as price-offset/buy/sell/unknown triples] per minute from 09:15. */
const BAR_SEEDS: ReadonlyArray<readonly [number, number, LevelSeed[]]> = [
  [25750, 25750.5, [[-0.5, 0, 80, 0], [0, 60, 20, 20], [0.5, 60, 0, 0]]],
  [25750.5, 25751.5, [[-0.5, 40, 40, 20], [0, 60, 20, 0], [1, 80, 40, 0]]],
  [25751.5, 25753, [[-0.5, 30, 60, 0], [0.5, 90, 30, 10], [1.5, 70, 20, 0]]],
  [25753, 25752.5, [[-1, 20, 90, 0], [0, 50, 50, 30], [0.5, 35, 40, 0]]],
  [25752.5, 25754, [[-0.5, 60, 30, 0], [0.5, 85, 25, 15], [1.5, 45, 35, 0]]],
  [25754, 25755.5, [[-0.5, 25, 55, 0], [0.5, 95, 35, 0], [1.5, 60, 25, 20]]],
  [25755.5, 25757, [[-0.5, 50, 45, 10], [0.5, 75, 30, 0], [1.5, 80, 30, 0]]],
  [25757, 25756.5, [[-1, 30, 85, 0], [0, 55, 45, 25], [0.5, 40, 30, 0]]],
  [25756.5, 25758, [[-0.5, 45, 35, 0], [0.5, 80, 30, 10], [1.5, 55, 25, 0]]],
  [25758, 25759.5, [[-0.5, 35, 50, 0], [0.5, 100, 40, 0], [1.5, 65, 30, 15]]],
  [25759.5, 25760.5, [[-0.5, 55, 40, 20], [0.5, 70, 35, 0], [1, 75, 25, 0]]],
  [25760.5, 25762, [[-0.5, 40, 45, 0], [0.5, 90, 30, 10], [1.5, 85, 35, 0]]],
];

const barTime = (index: number): string => {
  const minute = 15 + index;
  return `2026-12-03T09:${minute < 10 ? `0${minute}` : minute}`;
};

const bars = BAR_SEEDS.map(([open, close, levels], index) => {
  const rows = levels.map(([delta, buy, sell, unknown]) => ({
    price: open + delta,
    buy,
    sell,
    unknown,
  }));
  const volume = rows.reduce((sum, row) => sum + row.buy + row.sell + row.unknown, 0);
  const buy = rows.reduce((sum, row) => sum + row.buy, 0);
  const sell = rows.reduce((sum, row) => sum + row.sell, 0);
  const unknown = rows.reduce((sum, row) => sum + row.unknown, 0);
  return {
    t: barTime(index),
    open,
    high: Math.max(open, close, ...rows.map((row) => row.price)) + 0.5,
    low: Math.min(open, close, ...rows.map((row) => row.price)) - 0.5,
    close,
    volume,
    buy,
    sell,
    unknown,
    delta: buy - sell,
    cvd: 0,
    coalesced: index === 1 ? 1 : 0,
    levels: rows,
  };
});

let runningCvd = 0;
for (const bar of bars) {
  runningCvd += bar.delta;
  bar.cvd = runningCvd;
}

const profileByPrice = new Map<number, { price: number; buy: number; sell: number; unknown: number; total: number }>();
for (const bar of bars) {
  for (const level of bar.levels) {
    const row = profileByPrice.get(level.price) ?? { price: level.price, buy: 0, sell: 0, unknown: 0, total: 0 };
    row.buy += level.buy;
    row.sell += level.sell;
    row.unknown += level.unknown;
    row.total += level.buy + level.sell + level.unknown;
    profileByPrice.set(level.price, row);
  }
}

const totals = bars.reduce(
  (acc, bar) => ({
    volume: acc.volume + bar.volume,
    buy: acc.buy + bar.buy,
    sell: acc.sell + bar.sell,
    unknown: acc.unknown + bar.unknown,
  }),
  { volume: 0, buy: 0, sell: 0, unknown: 0 },
);

const lastClose = bars[bars.length - 1].close;

export const STORY_ORDERFLOW_PAYLOAD: OrderFlowPayload = {
  symbol: "NIFTY-FUT",
  contract: "NIFTY26DECFUT",
  feed: "fyers",
  live: true,
  market_open: true,
  capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
  session: {
    first_ts: "2026-12-03T09:15:00+05:30",
    last_ts: "2026-12-03T09:26:00+05:30",
    open: bars[0].open,
    high: Math.max(...bars.map((bar) => bar.high)),
    low: Math.min(...bars.map((bar) => bar.low)),
    last: lastClose,
    prev_close: 25700,
    change_pct: ((lastClose - 25700) / 25700) * 100,
    volume: totals.volume,
    day_volume: 2_100_000,
    buy: totals.buy,
    sell: totals.sell,
    unknown: totals.unknown,
    delta: totals.buy - totals.sell,
    cvd: totals.buy - totals.sell,
    prints: 48,
    coalesced: 1,
    unknown_pct: Math.round((totals.unknown / totals.volume) * 1000) / 10,
  },
  bars,
  profile: [...profileByPrice.values()].sort((a, b) => a.price - b.price),
  big_prints: [
    { t: "2026-12-03T09:15:30+05:30", price: 25750.5, qty: 500, side: 1 },
    { t: "2026-12-03T09:18:20+05:30", price: 25753, qty: 420, side: 1 },
    { t: "2026-12-03T09:21:45+05:30", price: 25756.5, qty: 380, side: -1 },
    { t: "2026-12-03T09:24:10+05:30", price: 25759.5, qty: 300, side: 1 },
  ],
  book: {
    t: "2026-12-03T09:26:00+05:30",
    bids: [
      { price: 25761.5, quantity: 75, orders: 3 },
      { price: 25750.45, quantity: 2400, orders: 9 },
    ],
    asks: [
      { price: 25762.05, quantity: 90, orders: 2 },
      { price: 25762.1, quantity: 210, orders: 5 },
    ],
  },
  // A persistent 2,400-lot bid wall at 25,750.45 in every snapshot gives
  // buildBigOrders a real resting wall with an 11-minute age.
  book_series: bars.map((bar, index) => ({
    t: `${bar.t}:00+05:30`,
    b: [
      [bar.close, 75 + index * 5, 3] as [number, number, number],
      [25750.45, 2400, 9] as [number, number, number],
    ],
    a: [
      [bar.close + 0.05, 90, 2] as [number, number, number],
      [bar.close + 0.1, 210, 5] as [number, number, number],
    ],
  })),
  limits: { side: "inferred from best bid/ask at print time" },
};

/** The pure model the page builds from the payload; row size is auto (0.5pt on this tape). */
export function storyFootprintModel(): FootprintModel {
  return buildFootprint(STORY_ORDERFLOW_PAYLOAD);
}

/** Model built from the zeroed payload, exactly as the page would before the first tick. */
export function emptyFootprintModel(): FootprintModel {
  return buildFootprint(EMPTY_ORDERFLOW_PAYLOAD);
}

export const EMPTY_BIG_ORDERS: BigOrdersModel = { walls: [], prints: [], wallCut: 0, printCut: 0 };

/**
 * The same contract with no tape yet: zeroed session, no bars/profile/book.
 * This is the payload shape the candle/footprint surfaces must survive
 * before the first tick lands (their loading-adjacent empty state).
 */
export const EMPTY_ORDERFLOW_PAYLOAD: OrderFlowPayload = {
  ...STORY_ORDERFLOW_PAYLOAD,
  session: {
    ...STORY_ORDERFLOW_PAYLOAD.session,
    first_ts: null,
    last_ts: null,
    open: 0,
    high: 0,
    low: 0,
    last: 0,
    prev_close: null,
    change_pct: 0,
    day_volume: 0,
    volume: 0,
    buy: 0,
    sell: 0,
    unknown: 0,
    delta: 0,
    cvd: 0,
    prints: 0,
    coalesced: 0,
    unknown_pct: 0,
  },
  bars: [],
  profile: [],
  big_prints: [],
  book: null,
  book_series: [],
};

export const ORDERFLOW_SNAPSHOT_LABEL = "Frozen tape · NIFTY26DECFUT · 2026-12-03 09:15–09:26 IST · 12 one-minute bars";
