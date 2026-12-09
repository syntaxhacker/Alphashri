import * as palette from "@/ui/palette";
import type { ReplayCandle } from "@/types/replay";
import type { ReplayLegCandle } from "@/types/optionsPaper";
import type { MarkLineData } from "@/utils/chart/types";

/** Same identity the replay marks use: `${strike}-${CE|PE}`. */
export function legCandleKey(strike: number, opt: string): string {
  return `${strike}-${opt}`;
}

/** `25,700 CE · SELL · 1 lot` — the panel header names contract, side and size. */
export function legCandleLabel(strike: number, opt: string, action: string, lots = 1): string {
  const count = Number.isFinite(lots) && lots > 0 ? lots : 1;
  return `${strike.toLocaleString("en-IN")} ${opt} · ${action.toUpperCase()} · ${count} lot${count === 1 ? "" : "s"}`;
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
 * Candles at or before the playhead. Frame times and candle times share the
 * ISO `+05:30` wire format, so string comparison is chronological here —
 * future candles are absent, never dimmed.
 */
export function clipLegCandlesAtPlayhead(
  candles: readonly ReplayLegCandle[] | undefined,
  asOf: string | null | undefined,
): ReplayLegCandle[] {
  const rows = candles ?? [];
  if (!asOf) return [...rows];
  return rows.filter((candle) => candle.t <= asOf);
}

/**
 * A series the engine cannot honestly draw as candles: at least one row, and
 * every o/h/l/c finite and equal to a single price (zero range throughout).
 */
export function isFlatLegSeries(candles: readonly ReplayLegCandle[] | undefined): boolean {
  const rows = candles ?? [];
  if (rows.length === 0) return false;
  const price = rows[0].o;
  if (!Number.isFinite(price)) return false;
  return rows.every((candle) =>
    [candle.o, candle.h, candle.l, candle.c].every((value) => Number.isFinite(value) && value === price),
  );
}

/**
 * The candle the exit is priced at: the last one at or before the exit clock.
 * Its real timestamp stays attached, so a series that stops early never
 * claims a 15:00 print it does not have. When no candle sits at or before the
 * exit clock there is no exit candle — the first candle is never relabelled
 * as one.
 */
export function legExitCandle(
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): ReplayLegCandle | null {
  const rows = candles ?? [];
  if (rows.length === 0) return null;
  return [...rows].reverse().find((candle) => candle.t.slice(11, 16) <= exitClock) ?? null;
}

/** `{clock, value}` of {@link legExitCandle} — the header's candle readout. */
export function legMark(
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
): { clock: string; value: number } | null {
  const at = legExitCandle(candles, exitClock);
  return at ? { clock: at.t.slice(11, 16), value: at.c } : null;
}

/**
 * Playhead-dot marker size. Lightweight Charts renders a circle at 8px — its
 * floor: shape height is clamped to 12–30px by bar spacing, then floored at
 * 12px and scaled by the 0.8 circle coefficient. Any size ≤0.4 therefore
 * renders the 8px floor even at the 30px spacing cap, instead of the ~22px
 * dot `size: 1` draws on a wide fitted bar. Entry/exit markers keep `size: 1`.
 */
export const PLAYHEAD_DOT_MARKER_SIZE = 0.25;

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
 * `SELL`, `₹{price} at {clock}`) because the engine centers it on the bar —
 * a long price label clips at both canvas edges. The exact prints live in
 * the panel header legend instead. A leg with no candles produces no markers — the
 * panel shows its honest empty state.
 *
 * `asOf` is optional for backward compatibility with three-argument callers.
 * When supplied, the exit marker is suppressed until the playhead reaches the
 * exit candle and a textless playhead dot marks the last clipped candle's
 * close instead. Entry and exit coalesce into one marker when they print the
 * same price (within half a paise) or share a candle, so the two labels never
 * collide on one bar.
 */
export function legCandleMarkers(
  leg: LegMarkerLeg,
  candles: readonly ReplayLegCandle[] | undefined,
  exitClock = "15:00",
  asOf?: string | null,
): LegCandleMarker[] {
  const rows = candles ?? [];
  if (rows.length === 0) return [];
  const clipped = clipLegCandlesAtPlayhead(rows, asOf);
  if (clipped.length === 0) return [];
  const isBuy = leg.action.toUpperCase() !== "SELL";
  const side = isBuy ? "BUY" : "SELL";
  const entry: LegCandleMarker = {
    time: rows[0].t,
    value: leg.entryPremium,
    shape: isBuy ? "arrowUp" : "arrowDown",
    color: isBuy ? palette.TV_ENTRY_BUY : palette.TV_ENTRY_SELL,
    position: isBuy ? "belowBar" : "aboveBar",
    text: side,
    size: 1,
  };
  const exit = legExitCandle(rows, exitClock);
  if (!exit) return [entry];
  if (asOf && asOf < exit.t) {
    const last = clipped[clipped.length - 1];
    return [
      entry,
      {
        time: last.t,
        value: last.c,
        shape: "circle",
        color: palette.PRIMARY,
        position: isBuy ? "aboveBar" : "belowBar",
        text: "",
        size: PLAYHEAD_DOT_MARKER_SIZE,
      },
    ];
  }
  if (Math.abs(leg.entryPremium - exit.c) < 0.005 || exit.t === rows[0].t) {
    return [
      {
        time: exit.t,
        value: exit.c,
        shape: entry.shape,
        color: entry.color,
        position: entry.position,
        text: `${side} → close ₹${exit.c.toFixed(2)} (no change)`,
        size: 1,
      },
    ];
  }
  return [
    entry,
    {
      time: exit.t,
      value: exit.c,
      shape: "circle",
      color: palette.TV_EXIT_OTHER,
      position: isBuy ? "aboveBar" : "belowBar",
      text: `₹${exit.c.toFixed(2)} at ${exitClock}`,
      size: 1,
    },
  ];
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
