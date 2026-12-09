import { Show, createEffect, onCleanup, onMount, createMemo } from "solid-js";
import type * as ECharts from "echarts";
import { Box, Loader, Flex, Stack, Text, useMediaQuery, typeSize } from "@/ui";
import { loadEcharts } from "../../utils/loadEcharts";
import type { CorrelationDataPoint } from "../../api/correlation";
import { chartTooltip } from "@/utils/chart/tooltip";
import {
  CREAM,
  BLACK,
  BROWN,
  BROWN_DARK,
  TRADING_GREEN,
  TRADING_RED,
  TEXT_MUTED,
  SECTOR_GREEN,
  SECTOR_RED,
  SECTOR_LIGHT_GREEN,
  CHART_MUTED,
  CHART_SPLIT,
} from "../../config/colors";

interface CorrelationChartProps {
  normalized: Record<string, CorrelationDataPoint[]>;
  symbols: string[];
  isLoading?: boolean;
}

const COLORS = [
  CREAM,
  TRADING_GREEN,
  TRADING_RED,
  TEXT_MUTED,
  BROWN,
  BROWN_DARK,
  SECTOR_GREEN,
  SECTOR_RED,
  SECTOR_LIGHT_GREEN,
  BLACK,
];

/** Chart height must shrink at 390 so the last data point stays inside the viewport. */
export const CORRELATION_MIN_HEIGHT = { narrow: 200, wide: 300 } as const;
/** ECharts draws the legend text at 12px with a few pixels of swatch padding. */
export const CORRELATION_LEGEND_BAND_HEIGHT = 24;

/** Pure option builder: direct labels and the legend/axis-name geometry are testable. */
export function buildCorrelationOption(
  normalized: Record<string, CorrelationDataPoint[]>,
  symbols: string[],
): Record<string, any> {
  const allTimestamps = new Set<string>();
  symbols.forEach((sym) => {
    normalized[sym]?.forEach((dp) => allTimestamps.add(dp.timestamp));
  });
  const sortedTimestamps = Array.from(allTimestamps).sort();

  // Index each series once per build so alignment is O(S*T), not O(S*T*find).
  // First point wins on a duplicate timestamp, matching the old `find` lookup.
  const bySymbol = new Map<string, Map<string, number | null>>();
  symbols.forEach((sym) => {
    const index = new Map<string, number | null>();
    normalized[sym]?.forEach((dp) => {
      if (!index.has(dp.timestamp)) index.set(dp.timestamp, dp.value);
    });
    bySymbol.set(sym, index);
  });

  // Alternate vertical offsets so two endpoints a few pixels apart still name
  // their own line instead of overprinting each other.
  const LABEL_OFFSETS = [10, -10, 0];
  const series = symbols.map((sym, idx) => {
    const symIndex = bySymbol.get(sym);
    const data = sortedTimestamps.map((ts) => symIndex?.get(ts) ?? null);
    let lastIndex = -1;
    for (let i = data.length - 1; i >= 0; i--) {
      if (data[i] != null) {
        lastIndex = i;
        break;
      }
    }
    const color = COLORS[idx % COLORS.length];
    // ECharts' line endLabel resolves to translate(x, NaN) when a series has
    // null gaps, so the caption is pinned to the last real point with markPoint
    // (same escape hatch as IVSkewChart) instead.
    const caption = lastIndex >= 0
      ? {
          silent: true,
          symbol: "circle",
          symbolSize: 4,
          label: {
            show: true,
            formatter: sym,
            position: "right" as const,
            offset: [0, LABEL_OFFSETS[idx % LABEL_OFFSETS.length]!] as [number, number],
            color,
            fontSize: typeSize("micro"),
          },
          data: [{ coord: [lastIndex, data[lastIndex]], value: data[lastIndex] }],
          itemStyle: { color },
        }
      : { silent: true, symbol: "none" as const, symbolSize: 0, label: { show: false }, data: [] };
    return {
      name: sym,
      type: "line" as const,
      smooth: true,
      showSymbol: false,
      data,
      lineStyle: { width: 2, color },
      itemStyle: { color },
      markPoint: caption,
    };
  });

  return {
    tooltip: chartTooltip(
      "axis",
      (params: any[]) => {
        if (!params || params.length === 0) return "";
        const ts = params[0].axisValue;
        let html = `<div style="font-weight:bold;margin-bottom:4px">${ts}</div>`;
        params.forEach((p: any) => {
          html += `<div style="display:flex;justify-content:space-between;gap:12px">
            <span style="color:${p.color}">● ${p.seriesName}</span>
            <span>${p.value != null ? `${Number(p.value).toFixed(2)}%` : "N/A"}</span>
          </div>`;
        });
        return html;
      },
      { axisPointer: { type: "cross", snap: true } },
    ),
    legend: {
      data: symbols,
      top: 0,
      type: "scroll" as const,
      textStyle: { fontSize: typeSize("micro"), color: CHART_MUTED },
    },
    grid: { left: 66, right: 36, top: 44, bottom: 30 },
    xAxis: {
      type: "category" as const,
      data: sortedTimestamps,
      axisLabel: {
        fontSize: typeSize("micro"),
        rotate: 30,
        formatter: (val: string) => {
          const d = new Date(val);
          return `${d.getDate()}/${d.getMonth() + 1}`;
        },
      },
      axisLine: { lineStyle: { color: CHART_MUTED } },
    },
    yAxis: {
      type: "value" as const,
      name: "% Change",
      // Centred in the left gutter: a top-pinned name sat under the legend
      // swatches at 390, where the scroll legend spans the whole plot width.
      nameLocation: "middle" as const,
      nameGap: 44,
      nameTextStyle: { fontSize: typeSize("micro"), color: CHART_MUTED },
      axisLabel: { fontSize: typeSize("micro"), formatter: "{value}%", color: CHART_MUTED },
      splitLine: { lineStyle: { type: "dashed", color: CHART_SPLIT } },
      axisLine: { lineStyle: { color: CHART_MUTED } },
    },
    series,
  };
}

export function CorrelationChart(props: CorrelationChartProps) {
  let chartEl: HTMLDivElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let disposed = false;
  const narrow = useMediaQuery("(max-width: 640px)");

  const hasData = () =>
    props.normalized != null && props.symbols != null && props.symbols.length > 0;

  const option = createMemo(() =>
    hasData() ? buildCorrelationOption(props.normalized, props.symbols) : null,
  );
  let optionGeneration = 0;

  async function applyOption(next: ReturnType<typeof buildCorrelationOption>, generation: number) {
    const lib = await loadEcharts();
    // The loader is async: a slower earlier import must not paint over a newer
    // result when the store ticks again before it resolves.
    if (disposed || generation !== optionGeneration || !chartEl || !lib) return;
    if (!chart) chart = lib.init(chartEl, null) as ECharts.ECharts;
    chart.setOption(next, true);
    chart.resize();
  }

  createEffect(() => {
    const next = option();
    if (!next) return;
    void applyOption(next, ++optionGeneration);
  });

  onMount(() => {
    const handleResize = () => chart?.resize();
    window.addEventListener("resize", handleResize);
    onCleanup(() => window.removeEventListener("resize", handleResize));
  });

  onCleanup(() => {
    disposed = true;
    optionGeneration++;
    chart?.dispose();
    chart = undefined;
  });

  return (
    <Box pos="relative" style={{ "min-height": hasData() || props.isLoading ? `${narrow() ? CORRELATION_MIN_HEIGHT.narrow : CORRELATION_MIN_HEIGHT.wide}px` : "36px" }}>
      <div
        data-testid="correlation-chart"
        ref={(el) => (chartEl = el)}
        style={{ opacity: hasData() ? "1" : "0", "min-height": hasData() || props.isLoading ? `${narrow() ? CORRELATION_MIN_HEIGHT.narrow : CORRELATION_MIN_HEIGHT.wide}px` : "36px" }}
      />
      <Show when={props.isLoading}>
        <Flex pos="absolute" inset={0} justify="center" align="center" style={{ "z-index": 1, "pointer-events": "none" }}>
          <Stack align="center" gap="sm">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              Loading chart data...
            </Text>
          </Stack>
        </Flex>
      </Show>
      {/* Informational overlay only: it must never swallow clicks meant for the
          controls above, which is exactly what happened before pointer-events-none
          (the empty-state overlay sat over the correlation toolbar). */}
      <Show when={!props.isLoading && !hasData()}>
        <Flex pos="absolute" inset={0} justify="center" align="center" style={{ "pointer-events": "none" }}>
          <Text size="sm" c="dimmed">
            No chart data available
          </Text>
        </Flex>
      </Show>
    </Box>
  );
}
