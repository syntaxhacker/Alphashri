import { typeSize } from "@/ui";
import type { ChartCandle, PatternHitDTO, PatternOverlay, Trendline } from "@/types/chartPatterns";
import { PATTERN_SERIES_COLORS } from "@/config/patterns";
import {
  CHART_MUTED,
  CHART_OVERLAY,
  CHART_SPLIT,
  MARKER_BORDER,
  MARKER_SL,
  MARKER_TP,
  NEGATIVE,
  PATTERN_BOUNDARY,
  POSITIVE,
  PRIMARY,
  SCALE_BLUE,
} from "@/ui/palette";
import type { AxisPoint } from "./trendlineMapping";
import { createAxisIndex, type AxisIndex } from "./axisIndex";
import { formatChartTick, formatChartTimestamp } from "./datetime";
import { formatChartPrice } from "./chartFormat";
import type { ChartMarket } from "@/utils/chart/time";
import { chartTooltip } from "@/utils/chart/tooltip";

export const BOUNDARY_COLORS = PATTERN_BOUNDARY;

/**
 * Distinct colours assigned in order to the patterns drawn on one chart: the
 * selected pattern takes the first colour, its siblings the next ones. A
 * pattern's two boundary lines share its colour and legend name, so the legend
 * answers "which pattern is which" instead of showing generic upper/lower edges.
 * Single source of truth lives in `@/config/patterns` (`PATTERN_SERIES_COLORS`)
 * so the ECharts and TradingView engines stay in sync.
 */
const PATTERN_COLORS = PATTERN_SERIES_COLORS;

const candleAxisCache = new WeakMap<ChartCandle[], AxisIndex>();

/** Axis parsing is O(n); repeated builds over the same candles reuse it. */
function axisForCandles(candles: ChartCandle[]): AxisIndex {
  const cached = candleAxisCache.get(candles);
  if (cached) return cached;
  const axis = createAxisIndex(candles.map((c) => c.t));
  candleAxisCache.set(candles, axis);
  return axis;
}

/**
 * Sparse ECharts series data: `[categoryIndex, value]` pairs instead of a
 * full-length null-filled array. Duplicate indices keep the last value (the
 * dense builder's array assignment semantics) and pairs come out ascending.
 */
function pointsToSparseSeriesData(points: AxisPoint[], length: number): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  let ascending = true;
  let previous = -1;
  for (const point of points) {
    if (point.index < 0 || point.index >= length) continue;
    if (point.index <= previous) ascending = false;
    previous = point.index;
    pairs.push([point.index, point.price]);
  }
  if (ascending) return pairs;
  const byIndex = new Map<number, number>();
  for (const [index, price] of pairs) byIndex.set(index, price);
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]);
}

interface TooltipParam {
  axisValue?: unknown;
  marker?: string;
  seriesName?: string;
  seriesType?: string;
  value?: unknown;
}

/**
 * Readable tooltip: replaces the raw ISO category header with the IST trading
 * date/time and keeps each series' value visible.
 */
function formatPatternTooltip(params: unknown, market?: ChartMarket): string {
  const list = Array.isArray(params) ? (params as TooltipParam[]) : [params as TooltipParam];
  const first = list[0];
  if (!first) return "";
  const header = formatChartTimestamp(String(first.axisValue ?? ""));
  const rows = list
    .map((p) => {
      const marker = p.marker ?? "";
      const name = p.seriesName ?? "";
      if (p.value == null) return "";
      let value: string;
      if (p.seriesType === "candlestick" && Array.isArray(p.value)) {
        const [o, c, l, h] = p.value as number[];
        value = `O ${o}  H ${h}  L ${l}  C ${c}`;
      } else if (p.seriesType === "scatter" && Array.isArray(p.value)) {
        value = formatChartPrice(Number((p.value as number[])[1]), market);
      } else if (Array.isArray(p.value)) {
        value = (p.value as unknown[]).join(" / ");
      } else {
        value = String(p.value);
      }
      return `${marker}${name}: ${value}`;
    })
    .filter((row) => row !== "");
  return [header, ...rows].join("<br/>");
}

/** An overlay trendline bundle, optionally carrying instance identity. */
export type SiblingOverlay = PatternOverlay & {
  start_date?: string | null;
  instanceKey?: string | null;
};

export interface PatternChartOptionInput {
  candles: ChartCandle[];
  trendlines?: Trendline[];
  hit?: PatternHitDTO | null;
  overlays?: SiblingOverlay[];
  selectedPatternId?: string;
  /**
   * Instance identity of the selected hit. Siblings are skipped only when they
   * match the selected pattern id *and* the selected instance — without this,
   * every other instance of the same pattern was hidden as a "duplicate".
   */
  selectedStartDate?: string | null;
  selectedInstanceKey?: string | null;
  compact?: boolean;
  showZoom?: boolean;
  large?: boolean;
  market?: ChartMarket;
}

/**
 * Single source of truth for drawing a detected pattern: real OHLCV candles,
 * the detector's boundary trendlines, and breakout/target/stop guides. Used by
 * the card sparkline, the detail chart, and the fullscreen view so the geometry
 * is identical everywhere.
 */
export function buildPatternChartOption({
  candles,
  trendlines,
  hit,
  overlays,
  selectedPatternId,
  selectedStartDate,
  selectedInstanceKey,
  compact = false,
  showZoom = false,
  large = false,
  market,
}: PatternChartOptionInput): Record<string, unknown> {
  const times = candles.map((c) => c.t);

  // Axis parses once per candles identity; every trendline/pivot lookup below
  // reuses it instead of re-parsing the candle times per group/line/pivot.
  const axis = axisForCandles(candles);
  const markData: Array<Record<string, unknown>> = [];
  if (!compact && hit) {
    if (hit.breakout_level) {
      markData.push({
        yAxis: hit.breakout_level,
        label: { formatter: "Breakout", position: "insideEndTop", color: PRIMARY, fontSize: typeSize("micro") },
        lineStyle: { color: PRIMARY, type: "dashed", width: 1 },
      });
    }
    if (hit.target) {
      markData.push({
        yAxis: hit.target,
        label: { formatter: "Target", position: "insideEndTop", color: MARKER_TP, fontSize: typeSize("micro") },
        lineStyle: { color: MARKER_TP, type: "dashed", width: 1 },
      });
    }
    if (hit.stop) {
      markData.push({
        yAxis: hit.stop,
        label: { formatter: "Stop", position: "insideEndBottom", color: MARKER_SL, fontSize: typeSize("micro") },
        lineStyle: { color: MARKER_SL, type: "dashed", width: 1 },
      });
    }
  }

  const series: Array<Record<string, unknown>> = [
    {
      type: "candlestick",
      name: hit?.symbol ?? "Price",
      data: candles.map((c) => [c.o, c.c, c.l, c.h]),
      itemStyle: {
        color: MARKER_BORDER,
        color0: SCALE_BLUE[6],
        borderColor: MARKER_BORDER,
        borderColor0: SCALE_BLUE[6],
      },
      barMaxWidth: compact ? 5 : 12,
      silent: compact,
      z: 1,
      markLine:
        markData.length > 0
          ? { symbol: "none", silent: true, data: markData as never }
          : undefined,
    },
  ];

  // Every pattern on the chart is a single legend group: both boundary lines
  // share the pattern's name and colour, so the legend reads
  // "Double Bottom / Ascending Channel / Rising Wedge …" and toggling a group
  // hides that whole pattern. The selected pattern is solid + thicker; the
  // symbol's other patterns are dashed.
  const selectedId = selectedPatternId ?? hit?.pattern_id;
  // Instance identity of the selected hit: only the overlay that matches both
  // the pattern id and this instance is treated as "the selected one". Siblings
  // that share the pattern id but are a different instance stay visible.
  const selectedStart = selectedStartDate ?? hit?.start_date ?? null;
  const selectedKey = selectedInstanceKey ?? null;
  const isSelectedOverlay = (overlay: SiblingOverlay): boolean => {
    if (!selectedId || overlay.pattern_id !== selectedId) return false;
    if (selectedKey != null) return overlay.instanceKey === selectedKey;
    const overlayStart = overlay.start_date ?? null;
    if (selectedStart != null && overlayStart != null) return overlayStart === selectedStart;
    // Selected side has identity but the overlay doesn't (legacy payload):
    // keep the sibling visible rather than hiding a possibly different instance.
    if (selectedStart != null && overlayStart == null) return false;
    return true;
  };
  const groups: Array<{ id?: string; name: string; lines: Trendline[]; selected: boolean }> = [];
  if ((trendlines?.length ?? 0) > 0) {
    groups.push({
      id: hit?.pattern_id,
      name: hit?.pattern_name || "Pattern",
      lines: trendlines as Trendline[],
      selected: true,
    });
  }
  if (!compact && overlays?.length) {
    overlays.forEach((overlay) => {
      if (!overlay?.trendlines?.length) return;
      if (isSelectedOverlay(overlay)) return;
      groups.push({
        id: overlay.pattern_id,
        name: overlay.pattern_name || overlay.pattern_id || "Pattern",
        lines: overlay.trendlines,
        selected: false,
      });
    });
  }

  const legendData: string[] = [];
  const legendSeen = new Set<string>();
  const addLegend = (name: string) => {
    if (legendSeen.has(name)) return;
    legendSeen.add(name);
    legendData.push(name);
  };
  const nameCounts = new Map<string, number>();
  groups.forEach((group, index) => {
    const mapped = axis.mapTrendlines(group.lines);
    if (mapped.length === 0) return;
    const color = PATTERN_COLORS[index % PATTERN_COLORS.length];
    const seen = nameCounts.get(group.name) ?? 0;
    nameCounts.set(group.name, seen + 1);
    const seriesName = seen === 0 ? group.name : `${group.name} (${seen + 1})`;
    mapped.forEach((points, lineIndex) => {
      const singlePoint = points.length <= 1;
      series.push({
        type: "line",
        name: seriesName,
        showSymbol: singlePoint ? true : false,
        symbol: singlePoint ? "circle" : undefined,
        symbolSize: singlePoint ? 6 : undefined,
        connectNulls: true,
        silent: true,
        data: pointsToSparseSeriesData(points, times.length),
        lineStyle: {
          width: group.selected ? (large ? 3 : 2.5) : large ? 2 : 1.5,
          color,
          type: group.selected ? "solid" : "dashed",
          opacity: singlePoint ? 0 : group.selected ? 1 : 0.8,
        },
        // Inline pattern name at the end of the first boundary line, so each
        // dashed/solid line is labelled on the chart itself (not just the legend).
        endLabel:
          !compact && lineIndex === 0
            ? {
                show: true,
                formatter: seriesName,
                color,
                fontSize: typeSize("micro"),
                fontWeight: group.selected ? 600 : 400,
                distance: 6,
                padding: [2, 4],
                borderRadius: 3,
                backgroundColor: CHART_OVERLAY,
              }
            : undefined,
        // Overlapping end labels (sibling instances close together) hide
        // instead of painting over each other.
        labelLayout: !compact && lineIndex === 0 ? { hideOverlap: true } : undefined,
        z: group.selected ? 3 : 2,
      });
    });
    addLegend(seriesName);
  });

  const pivotMarkers: Array<{ index: number; price: number; kind: "high" | "low" }> = [];
  if (!compact && hit?.pivots?.length && times.length > 0) {
    hit.pivots.forEach((pivot) => {
      if (!pivot || !pivot.t) return;
      const [point] = axis.mapTrendlines([[{ t: pivot.t, price: pivot.price }]]);
      const mappedPoint = point?.[0];
      if (!mappedPoint || mappedPoint.index < 0) return;
      pivotMarkers.push({
        index: mappedPoint.index,
        price: mappedPoint.price,
        kind: pivot.kind === "low" ? "low" : "high",
      });
    });
  }

  if (pivotMarkers.length > 0) {
    const markerSize = large ? 12 : 9;
    const highs = pivotMarkers.filter((p) => p.kind === "high");
    const lows = pivotMarkers.filter((p) => p.kind === "low");
    if (highs.length > 0) {
      addLegend("Pivot High");
      series.push({
        type: "scatter",
        name: "Pivot High",
        symbol: "triangle",
        symbolRotate: 180,
        symbolSize: markerSize,
        itemStyle: { color: NEGATIVE },
        z: 4,
        data: highs.map((p) => [p.index, p.price]),
      });
    }
    if (lows.length > 0) {
      addLegend("Pivot Low");
      series.push({
        type: "scatter",
        name: "Pivot Low",
        symbol: "triangle",
        symbolRotate: 0,
        symbolSize: markerSize,
        itemStyle: { color: POSITIVE },
        z: 4,
        data: lows.map((p) => [p.index, p.price]),
      });
    }
  }

  const fontSize = typeSize("micro");

  return {
    animation: false,
    grid: compact
      ? { left: 2, right: 2, top: 6, bottom: 2 }
      : { left: large ? 64 : 54, right: large ? 96 : 64, top: large ? 48 : 32, bottom: showZoom ? (large ? 64 : 52) : 42 },
    tooltip: compact
      ? { show: false }
      : chartTooltip(
          "axis",
          (params: unknown) => formatPatternTooltip(params, market),
          {
            axisPointer: {
              type: "cross",
              label: { formatter: (p: { value?: unknown }) => formatChartTimestamp(String(p.value ?? "")) },
            },
          },
        ),
    legend: compact
      ? undefined
      : {
          show: legendData.length > 0,
          top: 0,
          left: "center",
          itemWidth: 14,
          itemHeight: 8,
          textStyle: { color: CHART_MUTED, fontSize },
          data: legendData,
        },
    dataZoom: showZoom
      ? [
          { type: "inside", throttle: 50 },
          { type: "slider", height: large ? 22 : 18, bottom: large ? 12 : 6, borderColor: CHART_SPLIT, textStyle: { color: CHART_MUTED, fontSize } },
        ]
      : undefined,
    xAxis: {
      type: "category",
      data: times,
      show: !compact,
      boundaryGap: true,
      axisLabel: { fontSize, color: CHART_MUTED, formatter: (value: string) => formatChartTick(value) },
      axisLine: { lineStyle: { color: CHART_SPLIT } },
    },
    yAxis: {
      type: "value",
      scale: true,
      show: !compact,
      axisLabel: { fontSize, color: CHART_MUTED },
      splitLine: { lineStyle: { color: CHART_SPLIT } },
    },
    series: series as never,
  };
}
