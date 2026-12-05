import * as palette from "@/ui/palette";
import type { ReplayCandle } from "@/types/replay";
import type { ReplayLegCandle } from "@/types/optionsPaper";
import type { MarkLineData } from "@/utils/chart/types";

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
 * The candle the exit is priced at: the last one at or before the exit clock.
 * Its real timestamp stays attached, so a series that stops early never
 * claims a 15:00 print it does not have.
 */
export function legExitCandle(
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): ReplayLegCandle | null {
  const rows = candles ?? [];
  if (rows.length === 0) return null;
  return [...rows].reverse().find((candle) => candle.t.slice(11, 16) <= exitClock) ?? rows[0];
}

/** `{clock, value}` of {@link legExitCandle} — the header's candle readout. */
export function legMark(
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): { clock: string; value: number } | null {
  const at = legExitCandle(candles, exitClock);
  return at ? { clock: at.t.slice(11, 16), value: at.c } : null;
}

/** One touch marker for `TradingViewChart`, structurally its `touchMarkers` item. */
export interface LegCandleMarker {
  time: string;
  value: number;
  shape?: "circle" | "arrowUp" | "arrowDown";
  color?: string;
  position?: "aboveBar" | "belowBar";
  text?: string;
  size?: number;
}

export interface LegMarkerLeg {
  action: string;
  entryPremium: number;
  /** Future hook: the replay payload carries no per-leg SL/TP today. */
  stopLoss?: number | null;
  /** Future hook: the replay payload carries no per-leg SL/TP today. */
  takeProfit?: number | null;
}

function inr(value: number): string {
  return `₹${value.toFixed(2)}`;
}

/**
 * Entry + exit markers pinned to real candles: the entry rides the first
 * recorded candle (no fill time exists in the payload, so none is invented);
 * the exit rides the exit-clock candle. Marker text stays short (`BUY` /
 * `SELL` / `EXIT`) because the engine centers it on the bar — a long price
 * label clips at both canvas edges. The exact prices live in the panel
 * header legend instead. A leg with no candles produces no markers — the
 * panel shows its honest empty state.
 */
export function legCandleMarkers(
  leg: LegMarkerLeg,
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): LegCandleMarker[] {
  const rows = candles ?? [];
  if (rows.length === 0) return [];
  const isBuy = leg.action.toUpperCase() !== "SELL";
  const markers: LegCandleMarker[] = [
    {
      time: rows[0].t,
      value: leg.entryPremium,
      shape: isBuy ? "arrowUp" : "arrowDown",
      color: isBuy ? palette.TV_ENTRY_BUY : palette.TV_ENTRY_SELL,
      position: isBuy ? "belowBar" : "aboveBar",
      text: leg.action.toUpperCase() === "SELL" ? "SELL" : "BUY",
      size: 1,
    },
  ];
  const exit = legExitCandle(rows, exitClock);
  if (exit) {
    markers.push({
      time: exit.t,
      value: exit.c,
      shape: "circle",
      color: palette.TV_EXIT_OTHER,
      position: isBuy ? "aboveBar" : "belowBar",
      text: "EXIT",
      size: 1,
    });
  }
  return markers;
}

/**
 * Horizontal SL/TP levels for when a payload starts carrying them. Absent or
 * non-finite levels produce no line today — nothing is fabricated.
 */
export function legCandleMarkLines(leg: LegMarkerLeg): MarkLineData[] {
  const lines: MarkLineData[] = [];
  if (leg.stopLoss != null && Number.isFinite(leg.stopLoss) && leg.stopLoss > 0) {
    lines.push({
      yAxis: leg.stopLoss,
      lineStyle: { color: palette.NEGATIVE, type: "dashed", width: 1 },
      label: { position: "insideEndTop", formatter: `SL ${inr(leg.stopLoss)}` },
    });
  }
  if (leg.takeProfit != null && Number.isFinite(leg.takeProfit) && leg.takeProfit > 0) {
    lines.push({
      yAxis: leg.takeProfit,
      lineStyle: { color: palette.POSITIVE, type: "dashed", width: 1 },
      label: { position: "insideEndTop", formatter: `TP ${inr(leg.takeProfit)}` },
    });
  }
  return lines;
}
