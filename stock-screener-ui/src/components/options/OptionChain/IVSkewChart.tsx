import { Text, useColorScheme, useMediaQuery, typeSize } from "@/ui";
import { Box } from "@/ui";
import { createMemo } from "solid-js";
import * as palette from "@/ui/palette";
import type { AnalyticsIvPoint } from "@/api/optionsAnalytics";
import { smilePoints, type OptionSide } from "@/utils/optionsAnalyticsMath";
import { CompactPanel } from "../../common/compact";
import { EChartsHost } from "../../charts/EChartsHost";

interface SmileRow {
  strike: number;
  ce: any;
  pe: any;
}

interface IVSkewChartProps {
  strikeMatrix: SmileRow[];
  spotPrice: number | null;
}

export interface SmileSeries {
  strikes: number[];
  /** One value per strike; `null` means no OTM quote on that side. Never 0. */
  ce: Array<number | null>;
  pe: Array<number | null>;
}

function ivPoints(rows: readonly SmileRow[], side: OptionSide): AnalyticsIvPoint[] {
  return rows.map((row) => {
    const leg = side === "CE" ? row.ce : row.pe;
    return {
      strike: row.strike,
      moneyness: null,
      iv: leg?.option_greeks?.iv ?? null,
      delta: leg?.option_greeks?.delta ?? null,
      oi: leg?.market_data?.oi ?? null,
    };
  });
}

/**
 * OTM smile from the chain rows already on screen. CE and PE are separate
 * series and a missing iv stays `null` — the old `ce?.iv || pe?.iv || 0` both
 * mixed the two sides and drew a fake 0 where no quote existed.
 */
export function buildSmileSeries(rows: readonly SmileRow[], spot: number | null): SmileSeries {
  const ce = smilePoints(ivPoints(rows, "CE"), spot ?? 0, "CE");
  const pe = smilePoints(ivPoints(rows, "PE"), spot ?? 0, "PE");
  const strikes = [...new Set([...ce, ...pe].map((p) => p.strike))].sort((a, b) => a - b);
  const ceByStrike = new Map(ce.map((p) => [p.strike, p.iv]));
  const peByStrike = new Map(pe.map((p) => [p.strike, p.iv]));
  return {
    strikes,
    ce: strikes.map((k) => ceByStrike.get(k) ?? null),
    pe: strikes.map((k) => peByStrike.get(k) ?? null),
  };
}

/**
 * Bottom inset for the strike ticks. A fixed inset cannot serve both widths:
 * the 390 canvas needs more room than the 1600 one, and at a shared 25px the
 * ticks overprinted the legend on a 390 viewport.
 */
export const IV_SKEW_GRID_BOTTOM_NARROW = 48;
export const IV_SKEW_GRID_BOTTOM_WIDE = 40;

/** Pure option builder so the legend band and wing captions are testable without a chart. */
export function buildIvSkewOption(
  smile: SmileSeries,
  isDark: boolean,
  narrow: boolean,
): Record<string, unknown> {
  const { strikes, ce, pe } = smile;
  // Anchor each wing caption on its last real quote. ECharts' line endLabel
  // hangs off the polyline bounding box, which is NaN when null gaps exist.
  const wingEnd = (values: Array<number | null>) => {
    for (let i = values.length - 1; i >= 0; i--) {
      // A category axis parses numeric coords as ordinal indices, not strikes.
      if (values[i] != null) return { index: i, iv: values[i] as number };
    }
    return undefined;
  };
  const ceEnd = wingEnd(ce);
  const peEnd = wingEnd(pe);
  const wingCaption = (caption: string, end: { index: number; iv: number } | undefined) => ({
    silent: true,
    symbol: "circle",
    symbolSize: 4,
    label: {
      show: true,
      formatter: caption,
      position: "right" as const,
      color: palette.VIZ_TEXT,
      fontSize: typeSize("micro"),
    },
    data: end ? [{ coord: [end.index, end.iv], value: end.iv }] : [],
  });
  return {
    backgroundColor: "transparent",
    // This chart is evidence-captured byte-for-byte; an in-flight ECharts
    // animation leaves the line's first antialiased pixel run-dependent.
    animation: false,
    tooltip: {
      trigger: "axis",
      formatter: (params: any) => {
        const rows = Array.isArray(params) ? params : [params];
        const strike = rows[0]?.axisValue ?? rows[0]?.name ?? "";
        const lines = rows
          .filter((p: any) => p.value != null)
          .map((p: any) => `${p.seriesName}: ${Number(p.value).toFixed(1)}%`);
        return lines.length ? `Strike: ${strike}<br/>${lines.join("<br/>")}` : `Strike: ${strike}`;
      },
      backgroundColor: isDark ? palette.CHART_DROPDOWN : palette.SURFACE,
      textStyle: {
        color: isDark ? palette.TEXT : palette.TOOLTIP_LIGHT_TEXT,
        fontSize: typeSize("micro"),
      },
    },
    legend: {
      data: ["Call OTM IV", "Put OTM IV"],
      textStyle: { color: palette.TEXT_MUTED, fontSize: typeSize("micro") },
      bottom: 0,
    },
    grid: {
      top: 10,
      left: 40,
      // The end captions sit outside the last strike; reserve room so they
      // are not clipped by the plot edge.
      right: 28,
      bottom: narrow ? IV_SKEW_GRID_BOTTOM_NARROW : IV_SKEW_GRID_BOTTOM_WIDE,
    },
    xAxis: {
      type: "category",
      data: strikes,
      axisLabel: { color: palette.TEXT_MUTED, fontSize: typeSize("micro") },
      axisLine: { lineStyle: { color: palette.BORDER } },
    },
    yAxis: {
      type: "value",
      axisLabel: { color: palette.TEXT_MUTED, fontSize: typeSize("micro"), formatter: "{value}%" },
      splitLine: {
        lineStyle: { color: palette.BORDER, type: "dashed" },
      },
    },
    // A line with one point paints no stroke; a small marker keeps an
    // isolated OTM quote visible when the chain has no neighbouring strike.
    series: [
      {
        name: "Call OTM IV",
        type: "line",
        smooth: true,
        symbol: "circle",
        symbolSize: 4,
        connectNulls: false,
        data: ce,
        lineStyle: { width: 3, color: palette.INFO },
        itemStyle: { color: palette.INFO },
        // Name the wing at its endpoint so the two series stay legible
        // without relying on the legend's colour swatches.
        markPoint: {
          ...wingCaption("CE", ceEnd),
          itemStyle: { color: palette.INFO },
        },
      },
      {
        name: "Put OTM IV",
        type: "line",
        smooth: true,
        symbol: "circle",
        symbolSize: 4,
        connectNulls: false,
        data: pe,
        lineStyle: { width: 3, color: palette.WARNING },
        itemStyle: { color: palette.WARNING },
        markPoint: {
          ...wingCaption("PE", peEnd),
          itemStyle: { color: palette.WARNING },
        },
      },
    ],
  };
}

const NARROW_QUERY = "(max-width: 640px)";

export function IVSkewChart(props: IVSkewChartProps) {
  const { colorScheme } = useColorScheme();
  const isDark = () => colorScheme() === "dark";
  const narrow = useMediaQuery(NARROW_QUERY);

  const smile = createMemo(() => buildSmileSeries(props.strikeMatrix, props.spotPrice));

  const option = createMemo<Record<string, unknown>>(() =>
    buildIvSkewOption(smile(), isDark(), narrow()),
  );

  return (
    <CompactPanel
      className="iv-skew-chart-panel"
      data-testid="options-iv-skew-chart"
      style={{ display: "flex", "flex-direction": "column", "min-height": "260px" }}
    >
      <Box className="flex items-center justify-center w-full iv-skew-header" gap="sm" p="sm">
        <Text size="sm" fw={800} className="text-fin-primary" style={{ "letter-spacing": "0.5px" }}>
          VOLATILITY SMILE (OTM IV)
        </Text>
        <Text size="sm" className="text-fin-text-muted">
          Calls and puts, missing quotes left blank
        </Text>
      </Box>
      <EChartsHost
        option={option}
        class="iv-skew-chart"
        data-testid="options-iv-skew-chart-canvas"
        label="Implied IV skew by strike for call and put wings"
        style={{ flex: "1 1 auto", "min-height": "220px", width: "100%" }}
        renderer="svg"
      />
    </CompactPanel>
  );
}
