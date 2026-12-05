import type { ReplayCandle } from "@/types/replay";
import type { ReplayLegCandle } from "@/types/optionsPaper";

/** Same identity the replay marks use: `${strike}-${CE|PE}`. */
export function legCandleKey(strike: number, opt: string): string {
  return `${strike}-${opt}`;
}

/** `25700 CE · SELL` — the panel header names both the contract and the side. */
export function legCandleLabel(strike: number, opt: string, action: string): string {
  return `${strike.toLocaleString("en-IN")} ${opt} · ${action.toUpperCase()}`;
}

/**
 * Backend OHLC (`{t,o,h,l,c}`) onto the one chart engine's candle contract.
 * Volume is not part of a leg candle, so it is zero rather than invented.
 */
export function toChartCandles(candles: readonly ReplayLegCandle[] | undefined): ReplayCandle[] {
  return (candles ?? []).map((candle) => ({
    time: candle.t,
    open: candle.o,
    high: candle.h,
    low: candle.l,
    close: candle.c,
    volume: 0,
  }));
}

/**
 * Close of the last candle at or before the exit clock. The label is the real
 * candle time, so a series that stops early never claims a 15:00 print.
 */
export function legMark(
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): { clock: string; value: number } | null {
  const rows = candles ?? [];
  if (rows.length === 0) return null;
  const at =
    [...rows].reverse().find((candle) => candle.t.slice(11, 16) <= exitClock) ?? rows[0];
  return { clock: at.t.slice(11, 16), value: at.c };
}
