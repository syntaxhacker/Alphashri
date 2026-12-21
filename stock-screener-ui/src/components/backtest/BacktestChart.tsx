import { createEffect, createMemo, createSignal, For, lazy, onCleanup, Show, Suspense } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import type { SymbolChartData, ChartTrade } from "../../types/backtest";
import type { MarketHoliday } from "../../types/holidays";
import { normalizeTime } from "../../utils/ui-helpers";
import { normalizeBacktest, getBacktestZoomStartIndex } from "../../utils/chart/normalizeBacktest";
import type { MarkLineData } from "../../utils/chart/types";
import { formatTradePrice } from "../../utils/chart/tradeAnnotations";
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

interface CandleIndexMaps {
  candleTimeMap: Map<string, number>;
  candleDateMap: Map<string, number>;
  /** First→last candle index for each day, so a day-scoped level can be drawn
   *  only across that day's bars instead of the whole chart. */
  candleDayRangeMap: Map<string, { start: number; end: number }>;
}

// Candle time/date lookup maps are O(n) to build; cache them per chartData.
const candleIndexCache = new WeakMap<SymbolChartData, CandleIndexMaps>();
function getCandleIndexMaps(chartData: SymbolChartData): CandleIndexMaps {
  let cached = candleIndexCache.get(chartData);
  if (!cached) {
    const candleTimeMap = new Map(chartData.candles.map((c, i) => [normalizeTime(c.time), i]));
    const candleDateMap = new Map<string, number>();
    const candleDayRangeMap = new Map<string, { start: number; end: number }>();
    const record = (key: string | undefined, i: number) => {
      if (!key) return;
      candleDateMap.set(key, i);
      const range = candleDayRangeMap.get(key);
      if (range) range.end = i;
      else candleDayRangeMap.set(key, { start: i, end: i });
    };
    chartData.candles.forEach((c, i) => {
      record(c.date, i);
      record(c.date_raw, i);
    });
    cached = { candleTimeMap, candleDateMap, candleDayRangeMap };
    candleIndexCache.set(chartData, cached);
  }
  return cached;
}

/** Candle index range of a day, accepting either its formatted or raw date. */
function dayRangeFor(
  chartData: SymbolChartData,
  date: string | undefined,
): { start: number; end: number } | undefined {
  if (!date) return undefined;
  const { candleDayRangeMap } = getCandleIndexMaps(chartData);
  return candleDayRangeMap.get(date) ?? candleDayRangeMap.get(date.split("T")[0]);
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

/**
 * Trailing price in a level label, e.g. `OR-H 3132.3000000000004`. The
 * backtest normalizer interpolates raw numbers into these strings; rewriting
 * the suffix here gives every level badge the same grouped, two-decimal price
 * without touching the shared normalizer. A number glued to an exponent
 * (`1.2e-7`) has no whitespace before the final digits, so it is left alone
 * rather than mangled into `1.2e- 0.00`.
 */
const LEVEL_PRICE_SUFFIX = /(^|\s)(-?\d[\d,]*(?:\.\d+)?)$/;

function formatLevelLabel(label: string): string {
  const match = LEVEL_PRICE_SUFFIX.exec(label);
  if (!match) return label;
  const value = Number(match[2].replace(/,/g, ""));
  if (!Number.isFinite(value)) return label;
  return `${label.slice(0, match.index + match[1].length)}${formatTradePrice(value)}`;
}

/** A line overlay aligned index-wise to the candles (the emaData shape). */
export interface DayScopedLevelSeries {
  label: string;
  color: string;
  data: (number | null)[];
  width?: number;
  dashed?: boolean;
}

function isValidLevel(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

/** Which level families the backtest chart draws. */
export interface LevelSourceSelection {
  orb: boolean;
  pivots: boolean;
  week52: boolean;
}

/** Default: every optional family off; the compact toggle enables them. */
export const DEFAULT_LEVEL_SOURCES: LevelSourceSelection = {
  orb: false,
  pivots: false,
  week52: false,
};

/** Paint `value` over one day's candle range, leaving every other bar null. */
function fillSegment(
  data: (number | null)[],
  range: { start: number; end: number },
  value: number,
): void {
  for (let i = range.start; i <= range.end && i < data.length; i++) data[i] = value;
}

/**
 * Map backtest chart_data into day-scoped level series.
 *
 * Each level is ONE line series for the whole chart, anchored index-wise to
 * the candles: the series carries the level on every day that has it and null
 * elsewhere, so it never stretches past its day. Earlier revisions emitted a
 * separate series per level *per day* (2 ORB + 5 pivots + 52W × days ≈ 61
 * series for a 30-day run, 600+ for 120 days); merging by level keeps the
 * count constant. `sources` lets the chart toggle the families (all off by
 * default).
 */
export function buildDayScopedLevelSeries(
  chartData: SymbolChartData,
  sources: LevelSourceSelection = DEFAULT_LEVEL_SOURCES,
): DayScopedLevelSeries[] {
  const series: DayScopedLevelSeries[] = [];
  const length = chartData.candles.length;
  if (length === 0) return series;

  const addMerged = (
    entries: Array<{ date?: string; value: number | null | undefined }>,
    color: string,
    label: string,
    opts: { width?: number; dashed?: boolean } = {},
  ) => {
    const data: (number | null)[] = Array.from({ length }, () => null);
    let any = false;
    for (const entry of entries) {
      if (!isValidLevel(entry.value)) continue;
      const range = dayRangeFor(chartData, entry.date);
      if (!range) continue;
      fillSegment(data, range, entry.value);
      any = true;
    }
    if (any) series.push({ label, color, data, ...opts });
  };

  // ORB: one OR-H and one OR-L series, each spanning its zones' days.
  if (sources.orb) {
    const zones = chartData.orb_zones ?? [];
    addMerged(zones.map((z) => ({ date: z.date, value: z.or_high })), PIVOT_OR_HIGH, "OR-H", {
      dashed: true,
    });
    addMerged(zones.map((z) => ({ date: z.date, value: z.or_low })), PIVOT_OR_LOW, "OR-L", {
      dashed: true,
    });
  }

  // Pivots: one series per level, each carrying its value on every pivot day.
  if (sources.pivots) {
    const pivots = chartData.pivot_levels ?? [];
    const byDay = (key: "pp" | "r1" | "s1" | "r2" | "s2") =>
      pivots.map((p) => ({ date: p.date_raw || p.date, value: p[key] }));
    addMerged(byDay("pp"), PIVOT_PP, "PP");
    addMerged(byDay("r1"), PIVOT_R1, "R1", { dashed: true });
    addMerged(byDay("s1"), PIVOT_S1, "S1", { dashed: true });
    addMerged(byDay("r2"), PIVOT_R1, "R2", { dashed: true });
    addMerged(byDay("s2"), PIVOT_S1, "S2", { dashed: true });
  }

  // 52W: one date-aligned rolling-high series instead of a line per entry.
  if (sources.week52) {
    const week52 = chartData.week52_levels ?? [];
    const highByDate = new Map<string, number>();
    for (const w of week52) {
      if (!isValidLevel(w["52w_high"])) continue;
      if (w.date) highByDate.set(w.date, w["52w_high"]);
      if (w.date_raw) highByDate.set(w.date_raw, w["52w_high"]);
    }
    const data = chartData.candles.map(
      (c) =>
        highByDate.get(c.date) ?? (c.date_raw ? highByDate.get(c.date_raw) : undefined) ?? null,
    );
    if (data.some((v) => v != null)) {
      series.push({ label: "52W High", color: PIVOT_52W_HIGH, data, width: 2, dashed: true });
    }
  }

  return series;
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
 * Identity of a dated level label, e.g. `OR-H 2026-05-07` → `OR-H:2026-05-07`.
 * Dateless (legacy/highlighted-trade) labels return null and keep the old
 * price-only collision behaviour.
 */
function levelScope(line: MarkLineData): string | null {
  const formatter = line.label?.formatter;
  if (typeof formatter !== "string") return null;
  const day = /\d{4}-\d{2}-\d{2}/.exec(formatter)?.[0];
  if (!day) return null;
  const source = formatter.trim().split(/\s+/)[0] ?? "";
  return `${source}:${day}`;
}

/**
 * Drop level lines whose axis label would collide with an already-kept line.
 * Priority is the caller's order (the first line of a cluster wins), so
 * trade-specific levels are passed before generic ones.
 *
 * Only lines in the same scope collide: a day-2 ORB level within 2% of day-1's
 * is a different segment and must survive, while dateless labels keep the
 * original price-only dedupe. Non-finite prices are left for the chart's own
 * guard.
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
    const scope = levelScope(line);
    const collides = kept.some((k) => {
      if (!Number.isFinite(k.yAxis) || Math.abs(k.yAxis - line.yAxis) >= minGap) return false;
      const keptScope = levelScope(k);
      // Null scope = undated legacy label: preserve the old price-only match.
      return scope === null || keptScope === null || scope === keptScope;
    });
    if (collides) continue;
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

/** Compact level-family toggles drawn over the chart's top-left corner. */
const LEVEL_TOGGLES: Array<{ key: keyof LevelSourceSelection; label: string }> = [
  { key: "orb", label: "ORB" },
  { key: "pivots", label: "Pivots" },
  { key: "week52", label: "52W" },
];

/** Loading/empty shell shared by the two states and the lazy-chart fallback. */
function ChartStatus(props: { kind: "loading" | "empty"; symbol: string }) {
  return (
    <Box
      className={`backtest-chart-${props.kind} flex h-full w-full flex-col items-center justify-center gap-1 rounded-fin bg-fin-surface`}
      data-testid={`backtest-chart-${props.kind}`}
    >
      <Text c="dimmed">
        {props.kind === "loading"
          ? `Loading ${props.symbol}…`
          : `No chart data for ${props.symbol}`}
      </Text>
      <Show when={props.kind === "empty"}>
        <Text size="xs" c="dimmed">Try another symbol or timeframe.</Text>
      </Show>
    </Box>
  );
}

export function BacktestChart(props: BacktestChartProps) {
  // F1: the handle must be a signal — a plain closure variable set by the
  // lazy child's ref after the chunk arrives is invisible to effects, so the
  // first-displayed symbol never registered for zoomToTrade and the zoom
  // preset timer could fire before any handle existed.
  const [chartHandle, setChartHandle] = createSignal<TradingViewChartHandle | undefined>(undefined);
  // Level families shown as line overlays. The chart opens as bare candles +
  // trade markers: every family is off until the compact toggle turns it on
  // for this session (the signal is component-local, never persisted).
  const [levelSources, setLevelSources] = createSignal<LevelSourceSelection>({
    ...DEFAULT_LEVEL_SOURCES,
  });
  const toggleLevelSource = (key: keyof LevelSourceSelection) =>
    setLevelSources((prev) => ({ ...prev, [key]: !prev[key] }));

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
    // Force solid lines (the shared normalizer emits dashed/dotted) and one
    // price format for every badge (it interpolates raw floats into labels).
    const forced = (input()?.markLines ?? []).map((ml) => ({
      ...ml,
      lineStyle: { ...ml.lineStyle, type: "solid" },
      label: { ...ml.label, formatter: formatLevelLabel(ml.label.formatter) },
    }));
    // Trade-specific lines only: ORB/pivot/52W levels are day-scoped line
    // series (levelLines) so they cannot stretch past their day.
    return dedupeNearLevels(forced, candlePriceSpan(candles()));
  });
  const levelLines = createMemo(() => {
    const cd = props.chartData;
    return cd ? buildDayScopedLevelSeries(cd, levelSources()) : [];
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
      // Pad both ends after fitting/zooming: a tick centred on the first or
      // last bar draws half its label outside the pane ("0", "14:3").
      const timeScale = handle.getChart()?.timeScale();
      const range = timeScale?.getVisibleLogicalRange?.();
      if (timeScale && range) {
        timeScale.setVisibleLogicalRange({ from: range.from - 4, to: range.to + 4 });
      }
    }, 150);
    onCleanup(() => clearTimeout(timer));
  });

  return (
    <>
      <Show when={props.isLoading}>
        <ChartStatus kind="loading" symbol={props.symbol} />
      </Show>
      <Show when={!props.isLoading && (!props.chartData || !input())}>
        <ChartStatus kind="empty" symbol={props.symbol} />
      </Show>
      <Show when={!props.isLoading && props.chartData && input()}>
        <Box
          id={`backtest-chart-${props.symbol}`}
          className="backtest-chart flex h-full min-h-0 w-full min-w-0"
          data-testid="echarts-container"
          data-symbol={props.symbol}
          style={{ "background-color": palette.NT_BG, position: "relative" }}
        >
          <div
            class="absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-sm px-1 py-0.5"
            data-testid="backtest-level-toggle"
            style={{
              "background-color": palette.SURFACE,
              border: `1px solid ${palette.BORDER_SUBTLE}`,
            }}
          >
            <For each={LEVEL_TOGGLES}>
              {(item) => (
                <button
                  type="button"
                  data-testid={`level-toggle-${item.key}`}
                  aria-pressed={levelSources()[item.key]}
                  onClick={() => toggleLevelSource(item.key)}
                  class="inline-flex min-w-0 items-center justify-center whitespace-nowrap rounded-sm text-ui-micro font-bold leading-[1.4]"
                  style={{
                    padding: "3px 6px",
                    color: levelSources()[item.key] ? palette.TEXT_COLOR : palette.TEXT_MUTED,
                    "background-color": levelSources()[item.key]
                      ? palette.SURFACE_ALT
                      : "transparent",
                    border: `1px solid ${
                      levelSources()[item.key] ? palette.BORDER : "transparent"
                    }`,
                  }}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>
          <Suspense fallback={<ChartStatus kind="loading" symbol={props.symbol} />}>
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
              // Nothing in the backtest reads volume: skip the histogram strip
              // (and its pane title) entirely instead of drawing a dead pane.
              showVolume={false}
              // The candle series' last-value tag duplicates the axis tick (and
              // collides with OR/SL price-line labels); the last-price line
              // stays as the in-plot cue.
              hideLastValueTag
              onChartReady={(chart) => {
                // No volume strip, so the price pane gets the full height.
                chart.priceScale("right").applyOptions(backtestPriceScaleOptions(false));
              }}
              emaData={[
                ...(input()?.emaData ?? []),
                ...levelLines(),
                ...patternLines(),
              ]}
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
