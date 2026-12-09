import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import {
  breakevens,
  curveSpots,
  payoffAtExpiry,
  payoffCurve,
  type PayoffLeg,
} from "./payoff";
import { NT_HLINE, CHART_MUTED, CHART_AVG_ENTRY, CHART_TEXT } from "@/ui/palette";
import { EChartsHost } from "../../charts/EChartsHost";
import { chartTooltip } from "@/utils/chart/tooltip";

const LINE_COLOR = NT_HLINE;

interface PayoffChartProps {
  legs: PayoffLeg[];
  spot: number | null;
  height?: number;
  /** Spot range shown on either side of spot (default 8%). */
  rangePct?: number;
  "data-testid"?: string;
}

function formatINR(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}₹${Math.abs(value).toFixed(2)}`;
}

export function PayoffChart(props: PayoffChartProps) {
  const height = () => props.height ?? 140;
  const rangePct = () => props.rangePct ?? 8;
  const testId = () => props["data-testid"] ?? "payoff-chart";

  const option = createMemo<Record<string, unknown> | undefined>(() => {
    const legs = props.legs;
    if (legs.length === 0) return undefined;
    const spot = props.spot;
    const atmFallback = legs[0]?.strike ?? 100;
    const base = spot ?? atmFallback;
    const spots = curveSpots(base, rangePct());
    const curve = payoffCurve(legs, spots);
    const bes = breakevens(legs, spots[0] ?? 0, spots[spots.length - 1] ?? 0);
    // Coincident BEs (zero-premium straddle apex) would overprint two labels
    // at one x; dedupe exact-equal prices, first occurrence wins. Merely
    // close (unequal) BEs are out of scope — no offset logic here.
    // The BE label sits horizontal just inside the line's top end: the
    // default start position clips it at the canvas top, and its default
    // dark fill + white textBorder halo reads as a doubled ghost there.
    const uniqueBes = [...new Set(bes)];
    const markLineData: Record<string, unknown>[] = [
      { yAxis: 0, lineStyle: { color: CHART_MUTED, type: "dashed" } },
      ...uniqueBes.map((be) => ({
        xAxis: be,
        lineStyle: { color: CHART_AVG_ENTRY, type: "dotted" },
        label: {
          formatter: String(be),
          fontSize: typeSize("micro"),
          color: CHART_TEXT,
          position: "insideEnd",
          rotate: 0,
          textBorderWidth: 0,
        },
      })),
    ];
    const markPointData =
      spot === null || spot === undefined
        ? []
        : [
            {
              coord: [spot, payoffAtExpiry(legs, spot)],
              symbolSize: 12,
              itemStyle: { color: LINE_COLOR },
            },
          ];
    return {
      animation: false,
      backgroundColor: "transparent",
      tooltip: chartTooltip("axis", (params: unknown) => {
        const point = Array.isArray(params) ? params[0] : params;
        const value = (point as { value?: [number, number] })?.value;
        if (!value) return "";
        return `Spot ${Number(value[0]).toFixed(1)}<br/>P&amp;L ${formatINR(Number(value[1]))}`;
      }),
      grid: { left: 8, right: 40, top: 8, bottom: 20, containLabel: true },
      xAxis: { type: "value", scale: true, name: "Spot", axisLabel: { hideOverlap: true }, splitLine: { show: false } },
      yAxis: { type: "value", scale: true, name: "P&L ₹", splitLine: { show: false } },
      series: [
        {
          type: "line",
          showSymbol: false,
          lineStyle: { color: LINE_COLOR, width: 2 },
          itemStyle: { color: LINE_COLOR },
          data: curve.map((p) => [p.spot, p.pnl]),
          markLine: { symbol: "none", data: markLineData },
          markPoint: { data: markPointData },
        },
      ],
    };
  });

  return (
    <Show when={props.legs.length > 0} fallback={
      <Box
        data-testid={testId()}
        style={{
          height: `${height()}px`,
          width: "100%",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
        }}
      >
        <Text size="sm" className="text-fin-text-muted">
          Add a leg to see payoff
        </Text>
      </Box>
    }>
      <EChartsHost
        option={option}
        data-testid={testId()}
        style={{ height: `${height()}px`, width: "100%" }}
      />
    </Show>
  );
}
