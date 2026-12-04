import type { OrderFlowPayload } from "@/api/orderflow";

/** Two-minute NIFTY future session with a five-level book; used by the page tests. */
export function sampleOrderFlowPayload(over: Partial<OrderFlowPayload> = {}): OrderFlowPayload {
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

export function sampleOrderFlowStatus(over: Record<string, unknown> = {}) {
  return {
    running: false,
    symbol: "NIFTY-FUT",
    underlying: "NIFTY",
    contract: "NIFTY26DECFUT",
    broker_symbol: "NSE:NIFTY26DECFUT",
    expiry: "2026-12-31",
    feed: "fyers",
    date: "2026-12-03",
    started_at: null,
    last_tick: null,
    ticks: 0,
    records: 0,
    last_error: null,
    file: null,
    market_open: true,
    capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
    sessions: [],
    underlyings: ["NIFTY", "BANKNIFTY", "FINNIFTY"],
    data_root: "experiments/data/orderflow",
    ...over,
  };
}
