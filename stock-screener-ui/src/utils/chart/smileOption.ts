/**
 * Shared IV-smile option substrate for the two smile builders (the options
 * chain IV-skew chart and the analytics smile panel). The builders genuinely
 * differ in presentation — category vs value strike axis, markPoint wing
 * captions vs endLabel wings, aligned arrays vs [strike, IV] pairs — so those
 * choices are parameters here, not erased. Data shaping, grids, tooltips and
 * extra series stay with each caller; this module only assembles the shared
 * line series and axes, byte-identically to both former inline versions.
 */
import * as palette from "@/ui/palette";
import { typeSize } from "@/ui/typography";

/** Strikes are rupee levels, so a compact K/L formatter would be ambiguous. */
export function formatStrike(strike: number): string {
  return Number.isInteger(strike) ? String(strike) : strike.toFixed(1);
}

/** Last non-null quote in an aligned per-strike series, as (index, iv). */
export function lastSmileQuote(
  values: readonly (number | null)[],
): { index: number; iv: number } | undefined {
  for (let i = values.length - 1; i >= 0; i--) {
    // A category axis parses numeric coords as ordinal indices, not strikes.
    if (values[i] != null) return { index: i, iv: values[i] as number };
  }
  return undefined;
}

export type SmileWing =
  | { mode: "markPoint"; caption: string; end?: { index: number; iv: number } }
  | { mode: "endLabel"; formatter: string };

export interface SmileLineParams {
  name: string;
  color: string;
  /** Caller-shaped line data: aligned values (category) or [strike, iv] pairs (value). */
  data: unknown[];
  lineWidth: number;
  wing: SmileWing;
}

/** One CE/PE line series. Wing labelling differs by mode; everything else is shared. */
export function buildSmileLineSeries(params: SmileLineParams): Record<string, unknown> {
  const { name, color, data, lineWidth, wing } = params;
  const series: Record<string, unknown> = {
    name,
    type: "line",
    data,
    lineStyle: { width: lineWidth, color },
    itemStyle: { color },
  };
  if (wing.mode === "markPoint") {
    series.smooth = true;
    series.symbol = "circle";
    series.symbolSize = 4;
    series.connectNulls = false;
    series.markPoint = {
      silent: true,
      symbol: "circle",
      symbolSize: 4,
      label: {
        show: true,
        formatter: wing.caption,
        position: "right" as const,
        color: palette.VIZ_TEXT,
        fontSize: typeSize("micro"),
      },
      data: wing.end ? [{ coord: [wing.end.index, wing.end.iv], value: wing.end.iv }] : [],
      itemStyle: { color },
    };
  } else {
    series.showSymbol = true;
    series.symbolSize = 3;
    series.endLabel = {
      show: true,
      formatter: wing.formatter,
      color,
      fontSize: typeSize("micro"),
      fontFamily: palette.MONO,
      distance: 2,
    };
  }
  return series;
}

export type SmileAxesParams =
  | { mode: "category"; strikes: readonly number[] }
  | { mode: "value"; ink: string; yMin: number; yMax: number; axisInterval: number };

/** Strike/IV axes for either presentation: category (aligned) or value (pairs). */
export function buildSmileAxes(params: SmileAxesParams): {
  xAxis: Record<string, unknown>;
  yAxis: Record<string, unknown>;
} {
  const labelFont = typeSize("micro");
  if (params.mode === "category") {
    return {
      xAxis: {
        type: "category",
        data: params.strikes,
        axisLabel: { color: palette.TEXT_MUTED, fontSize: labelFont, hideOverlap: true },
        axisLine: { lineStyle: { color: palette.BORDER } },
      },
      yAxis: {
        type: "value",
        axisLabel: { color: palette.TEXT_MUTED, fontSize: labelFont, formatter: "{value}%" },
        splitLine: { lineStyle: { color: palette.BORDER, type: "dashed" } },
      },
    };
  }
  const { ink, yMin, yMax, axisInterval } = params;
  return {
    xAxis: {
      type: "value",
      scale: true,
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
      axisTick: { show: false },
      axisLabel: {
        color: ink,
        fontSize: labelFont,
        margin: 4,
        // The first tick shares the corner with the lowest % tick.
        showMinLabel: false,
        // Belt and braces: an explicit step thins 38 strikes, hideOverlap drops
        // any residual collision instead of painting labels on top of each other.
        hideOverlap: true,
        rotate: 0,
        formatter: (value: number | string) => formatStrike(Number(value)),
        ...(axisInterval > 0 ? { interval: axisInterval } : {}),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      scale: true,
      min: yMin,
      max: yMax,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: ink,
        fontSize: labelFont,
        margin: 3,
        hideOverlap: true,
        formatter: "{value}%",
      },
      splitLine: { lineStyle: { color: palette.AXIS_SPLIT } },
    },
  };
}
