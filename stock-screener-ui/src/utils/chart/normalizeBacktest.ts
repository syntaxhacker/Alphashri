import dayjs from "dayjs";
import type {
  ChartInput,
  MarkAreaItem,
  UnifiedCandle,
  UnifiedTrade,
  UnifiedOverlay,
  MarkLineData,
} from "../chart/types";
import {
  ORB_AREA,
  PIVOT_OR_HIGH,
  PIVOT_OR_LOW,
  PIVOT_R1,
  PIVOT_S1,
  PIVOT_PP,
} from "../../config/colors";
import type { ORBZone, PivotLevels, Week52Levels } from "../../types/shared";

export function getBacktestZoomStartIndex(
  candles: Array<{ date?: string | null; time: string }>,
  zoomValue?: string | null,
): number {
  if (!zoomValue || zoomValue === "all" || candles.length === 0) return 0;
  const days = zoomValue === "1d" ? 1 : zoomValue === "7d" ? 7 : 30;
  const last = candles[candles.length - 1];
  const lastDate = last.date || last.time.split("T")[0];
  if (!lastDate) return 0;
  const cutoff = dayjs(lastDate).subtract(days, "day");
  const idx = candles.findIndex((candle) => {
    const date = candle.date || candle.time.split("T")[0];
    return date ? !dayjs(date).isBefore(cutoff) : false;
  });
  return idx >= 0 ? idx : 0;
}

/**
 * `normalizeBacktest` reads only the candle/trade stream plus optional overlay
 * series, and it is deliberately defensive: candle OHLC and the trade payload's
 * secondary fields can be absent on legacy/degenerate payloads. Typing that
 * subset keeps fixtures honest without fabricating the unused envelope.
 */
export interface BacktestNormalizeCandle {
  time: string;
  date?: string;
  date_raw?: string;
  time_str?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
}

export interface BacktestNormalizeTrade {
  type: "entry" | "exit";
  trade_id: number;
  candle_idx?: number;
  time?: string;
  trade: {
    entry_price?: number;
    exit_price?: number;
    entry_time?: string;
    exit_time?: string;
    quantity?: number;
    net_pnl?: number;
    trading_costs?: number;
    exit_reason?: string;
    or_high?: number;
    or_low?: number;
    pp?: number;
    r1?: number;
    s1?: number;
    r2?: number;
    s2?: number;
  };
}

export interface BacktestNormalizeInput {
  candles: BacktestNormalizeCandle[];
  trades: BacktestNormalizeTrade[];
  symbol?: string;
  /** Per-day level sources carried by the full SymbolChartData payload. */
  orb_zones?: ORBZone[];
  pivot_levels?: PivotLevels[];
  week52_levels?: Week52Levels[];
  visuals?: {
    overlays?: Array<{
      id: string;
      label: string;
      type: "line" | "box";
      color: string;
      dash?: number[];
      levels?: Array<{ date?: string; value: number }>;
      value?: number;
    }>;
    ema_series?: Array<{ label: string; color: string; data: number[] }>;
  };
  rsi?: { period: number; data: (number | null)[] };
}

/** Overlays are always materialized (empty array, not undefined) on this path. */
export type BacktestChartInput = ChartInput & { markLines: MarkLineData[] };

export function normalizeBacktest(
  data: BacktestNormalizeInput,
  isDark: boolean,
  holidays?: { date: string; type: string; description: string }[],
  highlightedTradeId?: number | null,
): BacktestChartInput {
  const rawCandles = data.candles || [];
  const candles: UnifiedCandle[] = rawCandles.map((c) => ({
    time: c.time,
    date: c.date,
    time_str: c.time_str,
    // OHLC stays optional on this defensive path; NaN (not 0) marks absent
    // values so span/rendering guards skip them instead of faking a price.
    open: c.open ?? Number.NaN,
    high: c.high ?? Number.NaN,
    low: c.low ?? Number.NaN,
    close: c.close ?? Number.NaN,
    volume: c.volume ?? 0,
  }));

  const trades: UnifiedTrade[] = [];
  const entryMap = new Map<number, BacktestNormalizeTrade>();
  const exitMap = new Map<number, BacktestNormalizeTrade>();

  for (const t of data.trades) {
    if (t.type === "entry") entryMap.set(t.trade_id, t);
    else if (t.type === "exit") exitMap.set(t.trade_id, t);
  }

  for (const [tradeId, entry] of entryMap) {
    const exit = exitMap.get(tradeId);
    // A marker payload can be structurally incomplete (missing price/qty on
    // legacy rows). Skip it rather than emitting NaN geometry downstream.
    if (entry.trade.entry_price == null || entry.trade.quantity == null) continue;
    trades.push({
      id: tradeId,
      entry_price: entry.trade.entry_price,
      exit_price: exit?.trade.exit_price,
      entry_time: entry.trade.entry_time || entry.time || "",
      exit_time: exit ? exit.trade.exit_time || exit.time : undefined,
      exit_reason: exit?.trade.exit_reason,
      quantity: entry.trade.quantity,
      side: "BUY",
      pnl: exit?.trade.net_pnl,
      costs: exit?.trade.trading_costs,
      candle_idx: entry.candle_idx,
      exit_candle_idx: exit?.candle_idx,
      or_high: entry.trade.or_high,
      or_low: entry.trade.or_low,
      pp: entry.trade.pp,
      r1: entry.trade.r1,
      s1: entry.trade.s1,
      r2: entry.trade.r2,
      s2: entry.trade.s2,
    });
  }

  const overlays: UnifiedOverlay[] = [];
  if (data.visuals?.overlays) {
    for (const overlay of data.visuals.overlays) {
      const levels = overlay.levels ?? (overlay.value != null ? [{ value: overlay.value }] : []);
      overlays.push({
        id: overlay.id,
        label: overlay.label,
        type: overlay.type,
        color: overlay.color,
        dash: overlay.dash,
        levels,
        showLabel: false,
      });
    }
  }

  // First/last candle time per day, used to clip day-scoped overlays and areas.
  const dayTimeRange = new Map<string, { from: string; to: string }>();
  for (const c of rawCandles) {
    const key = c.date || c.time?.split("T")[0];
    if (!key) continue;
    const existing = dayTimeRange.get(key);
    if (existing) existing.to = c.time;
    else dayTimeRange.set(key, { from: c.time, to: c.time });
  }

  // ORB zones also become day-bounded mark areas (first→last candle of the day).
  const orbZones = data.orb_zones ?? [];
  const markAreas: MarkAreaItem[] = [];
  for (const zone of orbZones) {
    const range = dayTimeRange.get(zone.date);
    if (!range || zone.or_high == null || zone.or_low == null) continue;
    markAreas.push({
      from: range.from,
      to: range.to,
      fromY: zone.or_low,
      toY: zone.or_high,
      color: ORB_AREA,
    });
  }

  const emaData = data.visuals?.ema_series?.map((e) => ({
    label: e.label,
    color: e.color,
    data: e.data as (number | null)[],
  }));

  if (emaData && emaData.length > 0) {
    // Every plotted EMA shares the candle x-axis; a single misaligned series
    // (e.g. stale native-length visuals on a resampled timeframe) blanks them all.
    const aligned = emaData.every(
      (e) => Array.isArray(e.data) && e.data.length === rawCandles.length,
    );
    if (!aligned) emaData.length = 0;
  }

  const markLines: MarkLineData[] = [];

  if (highlightedTradeId != null) {
    const entry = entryMap.get(highlightedTradeId);
    if (entry) {
      const t = entry.trade;
      // Clip the highlighted trade's levels to its own day when known.
      const tradeDay = (entry.time || t.entry_time || "").slice(0, 10);
      const segment = tradeDay ? dayTimeRange.get(tradeDay) : undefined;
      const pushLevel = (
        value: number | null | undefined,
        color: string,
        label: string,
        type: string,
      ) => {
        if (value == null || !Number.isFinite(value)) return;
        markLines.push({
          yAxis: value,
          ...(segment ? { from: segment.from, to: segment.to } : {}),
          lineStyle: { color, type, width: 1 },
          label: { position: "insideEndTop", formatter: `${label} ${value}` },
        });
      };
      // Draw whichever ORB edge exists instead of requiring both.
      pushLevel(t.or_high, PIVOT_OR_HIGH, "OR-H", "dashed");
      pushLevel(t.or_low, PIVOT_OR_LOW, "OR-L", "dashed");
      pushLevel(t.r1, PIVOT_R1, "R1", "dashed");
      pushLevel(t.s1, PIVOT_S1, "S1", "dashed");
      pushLevel(t.pp, PIVOT_PP, "PP", "dotted");
      pushLevel(t.r2, PIVOT_R1, "R2", "dotted");
      pushLevel(t.s2, PIVOT_S1, "S2", "dotted");
    }
  }

  return {
    candles,
    trades,
    overlays,
    emaData,
    rsiData: data.rsi && Array.isArray(data.rsi.data) ? data.rsi : undefined,
    markLines,
    markAreas,
    highlightedTradeId,
    showVolume: false,
    showDataZoomSlider: true,
    showLegend: true,
    title: `${data.symbol} - Backtest Results`,
    holidays,
    isDark,
  };
}
