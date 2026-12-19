import { createEffect, createMemo, createSignal, lazy, onCleanup, Show, Suspense, untrack } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import type { SymbolChartData, ChartTrade } from "../../types/backtest";
import type { MarketHoliday } from "../../types/holidays";
import { normalizeTime } from "../../utils/ui-helpers";
import { normalizeBacktest, getBacktestZoomStartIndex } from "../../utils/chart/normalizeBacktest";
import type { MarkLineData } from "../../utils/chart/types";
import type { TradingViewChartHandle } from "../chart/TradingViewChart";

// L1 (bundle audit): lazy-load only the lightweight-charts wrapper, following
// ReportWorkspace.tsx:23-25. BacktestChart (and its zoomToTrade handle
// registry below) stays eager app code, so the registry API is unchanged;
// the engine chunk downloads only once results actually render a chart.
const TradingViewChart = lazy(() =>
  import("../chart/TradingViewChart").then((m) => ({ default: m.TradingViewChart })),
);
import type { ReplayTrade } from "../../types/replay";
import { canonicalSide } from "./tradeFilters";
import { buildPatternChartLines, latestPatternOverlay, patternOverlayForTrade } from "./patternOverlays";
import {
  PIVOT_OR_HIGH,
  PIVOT_OR_LOW,
  PIVOT_52W_HIGH,
  PIVOT_PP,
  PIVOT_R1,
  PIVOT_S1,
} from "../../config/colors";

const chartHandles = new Map<string, TradingViewChartHandle>();

// Candle time/date lookup maps are O(n) to build; cache them per chartData.
const candleIndexCache = new WeakMap<
  SymbolChartData,
  { candleTimeMap: Map<string, number>; candleDateMap: Map<string, number> }
>();
function getCandleIndexMaps(chartData: SymbolChartData) {
  let cached = candleIndexCache.get(chartData);
  if (!cached) {
    const candleTimeMap = new Map(chartData.candles.map((c, i) => [normalizeTime(c.time), i]));
    const candleDateMap = new Map<string, number>();
    chartData.candles.forEach((c, i) => {
      if (c.date) candleDateMap.set(c.date, i);
      if (c.date_raw) candleDateMap.set(c.date_raw!, i);
    });
    cached = { candleTimeMap, candleDateMap };
    candleIndexCache.set(chartData, cached);
  }
  return cached;
}

function findCandleIdx(
  marker: ChartTrade,
  candleTimeMap: Map<string, number>,
  candleDateMap: Map<string, number>,
): number | undefined {
  if (marker.candle_idx !== undefined) return marker.candle_idx;
  const entryTime = normalizeTime(marker.time);
  let idx = candleTimeMap.get(entryTime);
  if (idx === undefined && marker.date) {
    idx = candleDateMap.get(marker.date);
  }
  return idx;
}

function computeZoomRange(
  chartData: SymbolChartData,
  entryMarker: ChartTrade,
  exitMarker: ChartTrade | undefined,
  entryIdx: number,
  exitIdx: number | undefined,
) {
  const totalCandles = chartData.candles.length;
  const entryDate = entryMarker.date || normalizeTime(entryMarker.time).split("T")[0];
  const exitDate =
    exitMarker?.date || (exitMarker ? normalizeTime(exitMarker.time).split("T")[0] : entryDate);
  const isSameDay = entryDate === exitDate;
  const resolvedExitIdx = exitIdx ?? entryIdx;

  let startIdx: number;
  let endIdx: number;

  if (isSameDay) {
    const dayIndices = chartData.candles
      .map((c, idx) => ({ date: c.date, idx }))
      .filter((item) => item.date === entryDate)
      .map((item) => item.idx);

    if (dayIndices.length > 0) {
      startIdx = dayIndices[0];
      endIdx = dayIndices[dayIndices.length - 1];
    } else {
      const padding = 5;
      startIdx = Math.max(0, entryIdx - padding);
      endIdx = Math.min(totalCandles - 1, resolvedExitIdx + padding);
    }
  } else {
    const padding = 3;
    startIdx = Math.max(0, entryIdx - padding);
    endIdx = Math.min(totalCandles - 1, resolvedExitIdx + padding);
  }

  return { startIdx, endIdx, totalCandles };
}

export function zoomToTrade(
  symbol: string,
  tradeNumber: number,
  chartData: SymbolChartData | undefined,
) {
  if (!chartData) return;

  const handle = chartHandles.get(symbol);
  if (!handle) return;

  const entryMarker = chartData.trades.find((t) => t.type === "entry" && t.trade_id === tradeNumber);
  const exitMarker = chartData.trades.find((t) => t.type === "exit" && t.trade_id === tradeNumber);
  if (!entryMarker) return;

  const candleTimeMap = getCandleIndexMaps(chartData).candleTimeMap;
  const candleDateMap = getCandleIndexMaps(chartData).candleDateMap;

  const entryIdx = findCandleIdx(entryMarker, candleTimeMap, candleDateMap);
  const exitIdx = exitMarker ? findCandleIdx(exitMarker, candleTimeMap, candleDateMap) : undefined;
  if (entryIdx === undefined) return;

  const { startIdx, endIdx, totalCandles } = computeZoomRange(
    chartData,
    entryMarker,
    exitMarker,
    entryIdx,
    exitIdx,
  );

  setTimeout(() => {
    handle.zoomToIndexRange(startIdx, endIdx, totalCandles);
  }, 120);
}

/** Map backtest chart_data into lightweight-charts mark lines (levels). */
function buildLevelLines(chartData: SymbolChartData): MarkLineData[] {
  const lines: MarkLineData[] = [];
  const seen = new Set<string>();
  const push = (value: number | null | undefined, color: string, label: string) => {
    if (value == null || !Number.isFinite(value) || value <= 0) return;
    const key = `${label}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    lines.push({
      yAxis: value,
      lineStyle: { color, type: "solid", width: 1 },
      label: { position: "insideEndTop", formatter: `${label} ${value}` },
    });
  };

  const week52 = chartData.week52_levels ?? [];
  const pivots = chartData.pivot_levels ?? [];
  const orbs = chartData.orb_zones ?? [];

  if (week52.length > 0) {
    for (const w of week52) {
      push(w["52w_high"], PIVOT_52W_HIGH, "52W");
    }
  } else if (pivots.length > 0) {
    const p = pivots.slice(-1)[0];
    push(p.pp, PIVOT_PP, "PP");
    push(p.r1, PIVOT_R1, "R1");
    push(p.s1, PIVOT_S1, "S1");
    push(p.r2, PIVOT_R1, "R2");
    push(p.s2, PIVOT_S1, "S2");
  } else if (orbs.length > 0) {
    const o = orbs.slice(-1)[0];
    push(o.or_high, PIVOT_OR_HIGH, "OR-H");
    push(o.or_low, PIVOT_OR_LOW, "OR-L");
  }

  return lines;
}

/**
 * Minimum price gap between two labelled levels, as a fraction of the visible
 * price span. The price axis paints a ~16px badge per label; on a typical
 * pane that is roughly 2% of the span, so closer levels stack their labels
 * (and the last-value tag) on the same pixels. Anything nearer is a visual
 * duplicate even though the prices differ.
 */
export const MIN_LEVEL_LABEL_GAP_PCT = 0.02;

/** Visible high-low span of the candles (0 when there is nothing to measure). */
export function candlePriceSpan(candles: { high: number; low: number }[]): number {
  let low = Infinity;
  let high = -Infinity;
  for (const c of candles) {
    if (Number.isFinite(c.low)) low = Math.min(low, c.low);
    if (Number.isFinite(c.high)) high = Math.max(high, c.high);
  }
  return Number.isFinite(low) && Number.isFinite(high) && high > low ? high - low : 0;
}

/**
 * Drop level lines whose axis label would collide with an already-kept line.
 * Priority is the caller's order (the first line of a cluster wins), so
 * trade-specific levels are passed before generic ones. The same OR/pivot
 * level arrives from two sources (normalizeBacktest's highlighted-trade lines
 * and buildLevelLines), and exact duplicates painted two labels on one row.
 * Non-finite prices are left for the chart's own guard.
 */
export function dedupeNearLevels(
  lines: MarkLineData[],
  priceSpan: number,
  minGapPct = MIN_LEVEL_LABEL_GAP_PCT,
): MarkLineData[] {
  if (!(priceSpan > 0) || !Number.isFinite(priceSpan)) return lines;
  const minGap = priceSpan * minGapPct;
  const kept: MarkLineData[] = [];
  for (const line of lines) {
    if (!Number.isFinite(line.yAxis)) {
      kept.push(line);
      continue;
    }
    if (kept.some((k) => Number.isFinite(k.yAxis) && Math.abs(k.yAxis - line.yAxis) < minGap)) {
      continue;
    }
    kept.push(line);
  }
  return kept;
}

/** Minimum width of the right price axis so a full price badge is never clipped. */
export const BACKTEST_PRICE_AXIS_MIN_WIDTH = 80;

/**
 * Price-scale layout for the backtest chart. The engine default (top 0.2 /
 * bottom 0.1) squeezes the session into 70% of the pane, so axis ticks, the
 * last-value tag and the OR/pivot price-line labels land on top of each
 * other. The volume histogram is an overlay on its own scale in the bottom
 * 15%, so the bottom margin only has to clear it when volume is present.
 */
export function backtestPriceScaleOptions(hasVolume: boolean): {
  scaleMargins: { top: number; bottom: number };
  minimumWidth: number;
  entireTextOnly: boolean;
} {
  return {
    scaleMargins: { top: 0.06, bottom: hasVolume ? 0.1 : 0.06 },
    minimumWidth: BACKTEST_PRICE_AXIS_MIN_WIDTH,
    entireTextOnly: true,
  };
}

export function mapTrades(chartData: SymbolChartData): ReplayTrade[] {
  const entries = new Map<number, ChartTrade>();
  const exits = new Map<number, ChartTrade>();
  for (const t of chartData.trades) {
    if (t.type === "entry") entries.set(t.trade_id, t);
    else if (t.type === "exit") exits.set(t.trade_id, t);
  }
  const out: (ReplayTrade & { sl_price?: number | null; tp_price?: number | null })[] = [];
  for (const [id, entry] of entries) {
    const exit = exits.get(id);
    const ext = entry.trade as typeof entry.trade & { sl_price?: number | null; tp_price?: number | null };
    out.push({
      id,
      strategy: "",
      symbol: chartData.symbol,
      side: canonicalSide(entry.trade.side),
      entry_price: entry.trade.entry_price,
      exit_price: exit?.trade.exit_price ?? entry.trade.exit_price,
      entry_time: entry.trade.entry_time || entry.time,
      exit_time: exit?.trade.exit_time || exit?.time || "",
      pnl: entry.trade.net_pnl,
      net_pnl: entry.trade.net_pnl,
      costs: entry.trade.trading_costs,
      exit_reason: exit?.trade.exit_reason ?? entry.trade.exit_reason,
      quantity: entry.trade.quantity,
      sl_price: ext.sl_price,
      tp_price: ext.tp_price,
    });
  }
  return out.sort((a, b) => (a.entry_time || "").localeCompare(b.entry_time || ""));
}

interface BacktestChartProps {
  symbol: string;
  chartData: SymbolChartData | null | undefined;
  isLoading?: boolean;
  onTradeClick?: (tradeId: number) => void;
  holidays?: MarketHoliday[];
  /** "all" | "30d" | "7d" | "1d" — visible time-range preset. */
  zoomValue?: string;
  highlightedTradeId?: number | null;
  /** Trade whose captured pattern geometry is drawn on the All-trades chart.
   *  Falls back to the latest trade with geometry when absent. */
  patternTradeId?: number | null;
  showAllTrades?: boolean;
  /**
   * Active strategy id (lowercase slug or variation strategy_type). The RSI
   * pane renders only for RSI-driven strategies (RSI_STRATEGIES below);
   * absent/unknown id → pane hidden (backend still sends rsi for all).
   * Wiring: Page `strategyType` → BacktestChartTabs → this prop (follow-up).
   */
  strategyId?: string | null;
}

// RSI pane only where RSI drives signals/filters — elsewhere (ema_cross,
// orb, …) it wastes ~15% of chart height and adds label clutter the owner
// flagged. Verified read-only in strategy code:
// - 52w_chaser: adapter precomputes RSI and vetoes entries (week52_chaser.py:77-85,129-140).
// - rsi_thrust: signal is RSI(14) crossing above 60 (new_patterns_week42.py:847-878).
// - 52w_target: adapter reads no RSI (zero hits) — deliberately excluded.
const RSI_STRATEGIES = new Set(["52w_chaser", "rsi_thrust"]);

export function BacktestChart(props: BacktestChartProps) {
  // F1: the handle must be a signal — a plain closure variable set by the
  // lazy child's ref after the chunk arrives is invisible to effects, so the
  // first-displayed symbol never registered for zoomToTrade and the zoom
  // preset timer could fire before any handle existed.
  const [chartHandle, setChartHandle] = createSignal<TradingViewChartHandle | undefined>(undefined);

  createEffect(() => {
    const handle = chartHandle();
    const symbol = props.symbol;
    if (handle && symbol) {
      chartHandles.set(symbol, handle);
      onCleanup(() => {
        if (chartHandles.get(symbol) === handle) chartHandles.delete(symbol);
      });
    }
  });

  const input = createMemo(() => {
    const cd = props.chartData;
    if (!cd) return null;
    return normalizeBacktest(cd, true, props.holidays, props.highlightedTradeId ?? null);
  });

  const trades = createMemo(() => {
    const cd = props.chartData;
    return cd ? mapTrades(cd) : [];
  });
  const candles = createMemo(() =>
    (input()?.candles ?? []).map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    })),
  );
  const markLines = createMemo(() => {
    const cd = props.chartData;
    if (!cd) return [];
    // Force solid lines (the shared normalizer emits dashed/dotted).
    const forced = (input()?.markLines ?? []).map((ml) => ({
      ...ml,
      lineStyle: { ...ml.lineStyle, type: "solid" },
    }));
    // Trade-specific lines first: they win a label collision against the
    // generic OR/pivot/52W levels buildLevelLines adds.
    return dedupeNearLevels([...forced, ...buildLevelLines(cd)], candlePriceSpan(candles()));
  });
  const patternOverlay = createMemo(() => {
    const overlays = props.chartData?.pattern_overlays;
    return (
      patternOverlayForTrade(overlays, props.patternTradeId) ??
      latestPatternOverlay(overlays)
    );
  });
  const patternLines = createMemo(() =>
    buildPatternChartLines(patternOverlay()?.patterns ?? [], candles()),
  );

  // zoom preset (All / 30D / 7D / 1D). Reading chartHandle() makes this
  // effect re-run when the lazy chart registers after mount (F1), so a chunk
  // slower than the 150ms timer no longer drops the preset.
  createEffect(() => {
    const handle = chartHandle();
    const cd = props.chartData;
    const zv = props.zoomValue;
    if (!handle || !cd || !zv || cd.candles.length === 0) return;
    const total = cd.candles.length;
    const startIdx = getBacktestZoomStartIndex(cd.candles, zv);
    const timer = setTimeout(() => {
      if (zv === "all") {
        handle.fitContent();
      } else {
        handle.zoomToIndexRange(startIdx, total - 1, total);
      }
    }, 150);
    onCleanup(() => clearTimeout(timer));
  });

  return (
    <>
      <Show when={props.isLoading}>
        <Box
          className="backtest-chart-loading flex items-center justify-center h-full rounded-fin"
          data-testid="backtest-chart-loading"
          style={{ height: "100%", "background-color": palette.SURFACE }}
        >
          <Text c="dimmed">Loading {props.symbol}...</Text>
        </Box>
      </Show>
      <Show when={!props.isLoading && (!props.chartData || !input())}>
        <Box
          className="backtest-chart-empty flex items-center justify-center h-full rounded-fin"
          data-testid="backtest-chart-empty"
          style={{ height: "100%", "background-color": palette.SURFACE }}
        >
          <Text c="dimmed">No chart data for {props.symbol}</Text>
        </Box>
      </Show>
      <Show when={!props.isLoading && props.chartData && input()}>
        <Box
          id={`backtest-chart-${props.symbol}`}
          className="backtest-chart w-full h-full min-h-0 min-w-0 flex"
          data-testid="echarts-container"
          data-symbol={props.symbol}
          style={{ width: "100%", height: "100%", "min-height": 0, "min-width": 0, display: "flex", "background-color": palette.NT_BG }}
        >
          <Suspense
            fallback={
              <Box
                className="backtest-chart-loading flex items-center justify-center h-full rounded-fin"
                data-testid="backtest-chart-loading"
                style={{ height: "100%", "background-color": palette.SURFACE }}
              >
                <Text c="dimmed">Loading {props.symbol}...</Text>
              </Box>
            }
          >
            <TradingViewChart
              ref={setChartHandle}
              chartLabel={`Price chart for ${props.symbol} with trade markers`}
              theme="nt"
              compactMarkers
              candles={candles()}
              trades={trades()}
              highlightedTradeId={props.highlightedTradeId ?? null}
              showAllTrades={props.showAllTrades ?? true}
              markLines={markLines()}
              // The candle series' last-value tag duplicates the axis tick (and
              // collides with OR/SL price-line labels); the last-price line
              // stays as the in-plot cue.
              hideLastValueTag
              onChartReady={(chart) => {
                const hasVolume = untrack(() =>
                  (props.chartData?.candles ?? []).some((c) => (c.volume ?? 0) > 0),
                );
                chart.priceScale("right").applyOptions(backtestPriceScaleOptions(hasVolume));
              }}
              emaData={[...(input()?.emaData ?? []), ...patternLines()]}
              rsiData={
                props.strategyId != null && RSI_STRATEGIES.has(props.strategyId.toLowerCase())
                  ? input()?.rsiData
                  : undefined
              }
              onTradeClick={props.onTradeClick}
            />
          </Suspense>
        </Box>
      </Show>
    </>
  );
}
