/**
 * Chart Renderer
 *
 * Reusable ECharts option builder for candlestick charts.
 * Supports preview (mini), expanded, and full size charts.
 */

import type { PreviewCandle, PivotLevel } from "../../api/chartPreview";
import type { ORBZone } from "../../types/backtest";
import { theme } from "../../config/theme";
import { typeSize } from "@/ui";
import { MARKER_BORDER, SCALE_BLUE, VIZ_PANEL, VIZ_TEXT } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import { buildPivotSeries } from "../../utils/chartLineBuilders";
import { escapeHtml } from "@/utils/html";
import { formatTimeLabel } from "@/utils/chart/time";
import { getCandleFromParams } from "../../utils/chartUtils";
import {
  CHART_BG,
  CHART_LIGHT_BG,
  CHART_TEXT,
  CHART_LIGHT_TEXT,
  CHART_MUTED,
  CHART_LIGHT_MUTED,
  CHART_BORDER,
  CHART_LIGHT_BORDER,
  CHART_SPLIT,
  CHART_LIGHT_SPLIT,
  CHART_OVERLAY,
  CHART_DATAZOOM_BG,
  CHART_LIGHT_DATAZOOM_BG,
  CHART_CROSSHAIR,
  DATAZOOM_FILLER,
  BULLISH,
  PIVOT_OR_HIGH,
  PIVOT_OR_LOW,
  PIVOT_52W_HIGH,
  PIVOT_R1,
  PIVOT_PP,
  PIVOT_S1,
} from "../../config/colors";
export { buildPivotSeries, formatTimeLabel };

const CHART_FONT_FALLBACK = {
  sm: `${typeSize("micro")}px`,
  md: `${typeSize("label")}px`,
  lg: `${typeSize("title")}px`,
  xl: `${typeSize("heading")}px`,
};

/** End-label gutter, wide enough for `OR High ₹23,463` at the 12px type floor. */
const LABEL_GUTTER = 122;
const PREVIEW_LABEL_GUTTER = 118;

interface ReferenceLevel {
  name: string;
  value: number;
  color: string;
  dash: "dashed" | "dotted";
}

const formatLevel = (value: number) =>
  `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

export type ChartSize = "preview" | "expanded" | "full";

export interface ChartRenderOptions {
  symbol: string;
  candles: PreviewCandle[];
  orb_zones?: ORBZone[];
  pivot_levels?: PivotLevel[];
  high_52w?: number | null;
  size: ChartSize;
  showPivots?: boolean;
  show52wHigh?: boolean;
  isDark?: boolean;
}

/**
 * Build ECharts option for candlestick chart.
 */
export function buildChartOption(options: ChartRenderOptions): any {
  const {
    symbol,
    candles,
    orb_zones = [],
    pivot_levels = [],
    high_52w = null,
    size,
    showPivots = false,
    show52wHigh = true,
    isDark = true,
  } = options;

  const fontSizes = theme.fontSizes ?? CHART_FONT_FALLBACK;

  if (!candles || candles.length === 0) {
    return null;
  }

  const isSmall = size === "preview";
  const isFull = size === "full";

  const bgColor = isDark ? CHART_BG : CHART_LIGHT_BG;
  const textColor = isDark ? CHART_TEXT : CHART_LIGHT_TEXT;
  const mutedColor = isDark ? CHART_MUTED : CHART_LIGHT_MUTED;
  const borderColor = isDark ? CHART_BORDER : CHART_LIGHT_BORDER;
  const splitLineColor = isDark ? CHART_SPLIT : CHART_LIGHT_SPLIT;
  const dataZoomBg = isDark ? CHART_DATAZOOM_BG : CHART_LIGHT_DATAZOOM_BG;

  // Build candlestick data
  const candleData = candles.map((c) => [c.open, c.close, c.low, c.high]);
  const timeData = candles.map((c) => c.time);

  // Build ORB zone lines (sparse arrays with values on matching dates)
  const orbHighData = buildORBLine(candles, orb_zones, "high");
  const orbLowData = buildORBLine(candles, orb_zones, "low");

  // One session's reference levels are a single family, not six colour-memory
  // series: mark lines carry their own name + value at the right edge. Multi-
  // session pivots keep per-date lines, where a single level cannot be honest.
  const groupReferenceLevels =
    !isSmall && showPivots && show52wHigh && !!high_52w && pivot_levels.length === 1;

  const referenceLevels: ReferenceLevel[] = groupReferenceLevels
    ? [
        { name: "52W High", value: high_52w!, color: PIVOT_52W_HIGH, dash: "dotted" },
        { name: "R1", value: pivot_levels[0].r1, color: PIVOT_R1, dash: "dashed" },
        { name: "PP", value: pivot_levels[0].pp, color: PIVOT_PP, dash: "dotted" },
        { name: "S1", value: pivot_levels[0].s1, color: PIVOT_S1, dash: "dashed" },
      ]
    : [];

  // Build pivot lines (only if showPivots and not grouped into the family)
  const pivotSeries = showPivots && !groupReferenceLevels ? buildPivotSeries(candles, pivot_levels) : [];

  // Build 52-week high line (horizontal line across all candles)
  const high52wData = show52wHigh && high_52w && !groupReferenceLevels ? candles.map(() => high_52w) : [];

  // A markLine does not widen the auto y-extent, so pin it when levels are
  // grouped or the 52-week high would silently disappear off the top.
  const yValues = candles
    .flatMap((c) => [c.low, c.high])
    .concat(referenceLevels.map((level) => level.value));
  const yMin = Math.min(...yValues);
  const yMax = Math.max(...yValues);
  const yPad = (yMax - yMin) * 0.04 || 1;

  const hasOrLevels = orbHighData.some((v) => v !== null) || orbLowData.some((v) => v !== null);
  const hasEndLabels = hasOrLevels || referenceLevels.length > 0;
  const labelInk = contrastRatio(VIZ_TEXT, bgColor) >= 4.5 ? VIZ_TEXT : textColor;
  const labelStyle = {
    color: labelInk,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4],
    borderRadius: 2,
  };
  const endValue = (param: any): number => {
    const raw = Array.isArray(param?.value) ? param.value[param.value.length - 1] : param?.value;
    return typeof raw === "number" ? raw : Number.NaN;
  };
  const endLabel = (name: string, offset = 0) => ({
    show: true,
    formatter: (param: any) => {
      const value = endValue(param);
      return Number.isFinite(value) ? `${name} ${formatLevel(value)}` : name;
    },
    offset: [0, offset],
    ...labelStyle,
  });

  // Base configuration
  const chartOption: any = {
    backgroundColor: bgColor,
    animation: !isSmall,
    // The tooltip ignores the legacy light toggle: a white popover on the dark
    // chart canvas would be unreadable.
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "cross", lineStyle: { color: CHART_CROSSHAIR } },
      backgroundColor: CHART_OVERLAY,
      borderColor: borderColor,
      borderWidth: 1,
      textStyle: { color: textColor, fontSize: isSmall ? fontSizes.sm : fontSizes.md },
      formatter: (params: any) => {
        const base = formatTooltip(params, candles, isDark);
        if (!base || referenceLevels.length === 0) return base;
        const levels = referenceLevels
          .map((level) => `${level.name} ${formatLevel(level.value)}`)
          .join(" · ");
        return `${base}<div style="margin-top:4px;color:${labelInk}">Reference levels: ${levels}</div>`;
      },
    },
    grid: {
      left: isSmall ? 40 : 50,
      right: hasEndLabels ? (isSmall ? PREVIEW_LABEL_GUTTER : LABEL_GUTTER) : isSmall ? 15 : 30,
      top: isSmall ? 10 : isFull ? 50 : 30,
      // Rotated ticks need their own band; the legend sits below it, never on it.
      bottom: isSmall ? 20 : isFull ? 120 : 92,
    },
    xAxis: {
      type: "category",
      data: timeData,
      scale: true,
      splitLine: { show: false },
      axisLine: { lineStyle: { color: borderColor } },
      axisLabel: {
        show: !isSmall,
        color: mutedColor,
        rotate: 45,
        margin: 8,
        // Skip overlapping ticks rather than paint illegible text at 390px.
        hideOverlap: true,
        fontSize: fontSizes.sm,
        formatter: formatTimeLabel,
      },
    },
    yAxis: {
      type: "value",
      scale: true,
      ...(referenceLevels.length > 0 ? { min: yMin - yPad, max: yMax + yPad } : {}),
      splitLine: { lineStyle: { color: splitLineColor } },
      axisLine: { lineStyle: { color: borderColor } },
      axisLabel: {
        color: mutedColor,
        fontSize: fontSizes.sm,
        formatter: (value: number) => "₹" + value.toFixed(0),
      },
    },
    series: [
      // Candlestick series
      {
        name: "Price",
        type: "candlestick",
        data: candleData,
        itemStyle: {
          color: MARKER_BORDER, // Bullish: white
          color0: SCALE_BLUE[6], // Bearish: deep steel blue
          borderColor: MARKER_BORDER,
          borderColor0: SCALE_BLUE[6],
        },
        ...(referenceLevels.length > 0
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                animation: false,
                label: { show: true, position: "end", distance: 4, ...labelStyle },
                data: [...referenceLevels]
                  .sort((a, b) => b.value - a.value)
                  .map((level) => {
                    // One shared ladder across mark lines and OR end labels;
                    // adjacent levels are only ~₹20 apart on this specimen.
                    const ladder: Record<string, number> = {
                      "52W High": 0,
                      R1: -20,
                      PP: 2,
                      S1: 6,
                    };
                    const orLow = orbLowData.find((v): v is number => v !== null);
                    return {
                      name: level.name,
                      yAxis: level.value,
                      lineStyle: {
                        color: level.color,
                        type: level.dash,
                        width: level.name === "52W High" ? 2 : 1,
                      },
                      label: {
                        formatter:
                          level.name === "S1" && orLow !== undefined
                            ? `S1≈OR Low ${orLow.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
                            : `${level.name} ${formatLevel(level.value)}`,
                        offset: [0, ladder[level.name] ?? 0],
                      },
                    };
                  }),
              },
            }
          : {}),
      },
      // ORB High line
      {
        id: "orb-high",
        name: "OR High",
        type: "line",
        data: orbHighData,
        showSymbol: false,
        connectNulls: false,
        silent: true,
        z: 5,
        lineStyle: {
          color: PIVOT_OR_HIGH,
          width: isSmall ? 1 : 2,
          type: "dashed",
        },
        ...(hasEndLabels
          ? { endLabel: endLabel("OR High", referenceLevels.length > 0 ? -10 : 0) }
          : {}),
        tooltip: {
          show: !isSmall,
          formatter: (params: any) => {
            if (params.value === null) return "";
            return `<span style="color:${PIVOT_OR_HIGH}">OR High: ₹${params.value.toFixed(2)}</span>`;
          },
        },
      },
      // ORB Low line
      {
        id: "orb-low",
        name: "OR Low",
        type: "line",
        data: orbLowData,
        showSymbol: false,
        connectNulls: false,
        silent: true,
        z: 5,
        lineStyle: {
          color: PIVOT_OR_LOW,
          width: isSmall ? 1 : 2,
          type: "dashed",
        },
        ...(hasEndLabels && referenceLevels.length === 0
          ? { endLabel: endLabel("OR Low") }
          : {}),
        tooltip: {
          show: !isSmall,
          formatter: (params: any) => {
            if (params.value === null) return "";
            return `<span style="color:${PIVOT_OR_LOW}">OR Low: ₹${params.value.toFixed(2)}</span>`;
          },
        },
      },
      // Pivot level series
      ...pivotSeries,
      // 52-week high line
      ...(high52wData.length > 0
        ? [
            {
              id: "high-52w",
              name: "52W High",
              type: "line",
              data: high52wData,
              showSymbol: false,
              silent: true,
              z: 4,
              lineStyle: {
                color: PIVOT_52W_HIGH,
                width: isSmall ? 1 : 2,
                type: "dotted",
              },
              tooltip: {
                show: !isSmall,
                formatter: () =>
                  `<span style="color:${PIVOT_52W_HIGH}">52W High: ₹${high_52w?.toFixed(2) ?? ""}</span>`,
              },
            },
          ]
        : []),
    ],
  };

  if (!isSmall) {
    chartOption.title = {
      text: `${symbol}`,
      left: "center",
      textStyle: { fontSize: isFull ? fontSizes.xl : fontSizes.lg, color: textColor },
    };

    chartOption.legend = {
      data: [
        "Price",
        ...(hasOrLevels ? ["OR High", "OR Low"] : []),
        ...(high52wData.length > 0 ? ["52W High"] : []),
        ...(showPivots && !groupReferenceLevels ? ["R1", "PP", "S1"] : []),
      ],
      bottom: isFull ? 46 : 12,
      itemWidth: 14,
      itemHeight: 10,
      itemGap: 8,
      textStyle: { color: mutedColor, fontSize: fontSizes.sm },
    };

    chartOption.dataZoom = [
      {
        type: "inside",
        start: 0,
        end: 100,
      },
      ...(isFull
        ? [
            {
              type: "slider",
              show: true,
              start: 0,
              end: 100,
              bottom: 10,
              borderColor: borderColor,
              backgroundColor: dataZoomBg,
              fillerColor: DATAZOOM_FILLER,
              handleStyle: { color: BULLISH },
              textStyle: { color: mutedColor },
            },
          ]
        : []),
    ];
  }

  return chartOption;
}

/**
 * Build ORB line data (sparse array with values on matching dates).
 */
export function buildORBLine(
  candles: PreviewCandle[],
  orb_zones: ORBZone[],
  type: "high" | "low",
): (number | null)[] {
  if (!orb_zones || orb_zones.length === 0) {
    return candles.map(() => null);
  }

  // Create date -> level map
  const levelMap = new Map<string, number>();
  for (const zone of orb_zones) {
    const key = zone.date_raw || zone.date;
    levelMap.set(key, type === "high" ? zone.or_high : zone.or_low);
  }

  // Build sparse array
  return candles.map((c) => {
    const level = levelMap.get(c.date);
    return level !== undefined ? level : null;
  });
}

/**
 * Format tooltip content.
 */
export function formatTooltip(params: any, candles: PreviewCandle[], isDark: boolean): string {
  const result = getCandleFromParams(params, candles);
  if (!result) return "";

  const c = result.candle;
  const { change, changeColor } = result.change;
  const textColor = isDark ? CHART_TEXT : CHART_LIGHT_TEXT;
  const fontFamily = theme.fontFamily ?? '"IBM Plex Sans", "Roboto", system-ui, sans-serif';
  const fontSizes = theme.fontSizes ?? CHART_FONT_FALLBACK;

  return `
    <div style="padding: 4px 6px; font-family: ${fontFamily}; font-size: ${fontSizes.sm}; line-height: 1.3; color: ${textColor};">
      <div style="font-weight: bold; margin-bottom: 2px;">${escapeHtml(c.date)} ${escapeHtml(c.time_str)}</div>
      <div>O: ₹${c.open.toFixed(0)} H: ₹${c.high.toFixed(0)} L: ₹${c.low.toFixed(0)} C: ₹${c.close.toFixed(0)}</div>
      <div style="color: ${changeColor};">${c.close >= c.open ? "+" : ""}${change}%</div>
    </div>
  `;
}
