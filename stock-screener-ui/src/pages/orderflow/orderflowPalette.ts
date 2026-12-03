import * as palette from "@/ui/palette";

/**
 * Order-flow inks. These live in one object so the canvas, the tooltip and the
 * legend cannot drift, and so the single-source guard sees palette imports
 * instead of hex literals.
 */
export const ORDERFLOW_INKS = {
  /** buyer-initiated volume */
  buy: palette.ORDERFLOW_BUY,
  /** seller-initiated volume */
  sell: palette.ORDERFLOW_SELL,
  /** resting bid wall */
  heatBid: palette.ORDERFLOW_BID,
  /** resting ask wall */
  heatAsk: palette.ORDERFLOW_ASK,
  /** point of control */
  poc: palette.ORDERFLOW_POC,
  /** statistically unusual cell / wall (>= p99 / p95) */
  unusual: palette.ORDERFLOW_UNUSUAL,
  /** neutral reference candles, deliberately not the volume colours */
  candleUp: palette.ORDERFLOW_CANDLE_UP,
  candleDown: palette.ORDERFLOW_CANDLE_DOWN,
  /** large executed prints, distinct from both volume and liquidity */
  printBuy: palette.ORDERFLOW_PRINT_BUY,
  printSell: palette.ORDERFLOW_PRINT_SELL,
  unknown: palette.VIZ_MUTED,
} as const;
