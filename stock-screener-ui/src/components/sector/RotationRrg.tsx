import { createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { Box, Text } from "@/ui";
import { EChart } from "@/components/common/EChart";
import { typeSize } from "@/ui/typography";
import {
  ROTATION_LEADING,
  ROTATION_IMPROVING,
  ROTATION_WEAKENING,
  ROTATION_LAGGING,
  ROTATION_STATUS_COLORS_PANEL,
  TEXT_MUTED,
  TEXT,
} from "@/ui/palette";
import type { RotationPeriod, RotationRow } from "@/types/rotation";

const QUADRANT_COLORS: Record<string, string> = {
  leading: ROTATION_LEADING,
  improving: ROTATION_IMPROVING,
  weakening: ROTATION_WEAKENING,
  lagging: ROTATION_LAGGING,
};

export interface RotationRrgProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const LABEL_FONT = typeSize("micro");

function buildOption(rows: RotationRow[], selectedId: string | null): Record<string, unknown> {
  const seriesData = rows.map((row) => ({
    value: [row.rs_pct, row.mom_pct],
    name: row.name,
    itemStyle: {
      color: QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED,
      borderColor: selectedId === row.id ? "#FFFFFF" : "transparent",
      borderWidth: selectedId === row.id ? 2 : 0,
    },
    label: {
      show: false,
    },
    emphasis: {
      focus: "self",
      scale: 1.1,
    },
  }));

  const rsValues = rows.map((r) => r.rs_pct);
  const momValues = rows.map((r) => r.mom_pct);
  const xDomain = [
    Math.min(0, Math.min(...rsValues)) - 5,
    Math.max(100, Math.max(...rsValues)) + 5,
  ];
  const yDomain = [
    Math.min(0, Math.min(...momValues)) - 10,
    Math.max(0, Math.max(...momValues)) + 10,
  ];

  return {
    backgroundColor: "transparent",
    textStyle: {
      color: TEXT_MUTED,
      fontFamily: typeSize("micro"),
      fontSize: typeSize("micro"),
    },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: "#1E242C",
      borderColor: "#444959",
      borderWidth: 1,
      textStyle: {
        color: "#E8E8E8",
        fontFamily: typeSize("micro"),
        fontSize: typeSize("micro"),
      },
      formatter: (params: any) => {
        const d = params.data as any;
        const rs = Number(d.value?.[0] ?? 0).toFixed(1);
        const mom = Number(d.value?.[1] ?? 0).toFixed(1);
        return `${d.name}<br/>RS: ${rs}<br/>6M Momentum: ${mom}%<br/>Members: ${d.members ?? 0}<br/>Quadrant: ${d.quadrant ?? ""}`;
      },
    },
    xAxis: {
      name: "RS 1M",
      nameLocation: "end",
      nameTextStyle: {
        color: TEXT_MUTED,
        fontSize: typeSize("micro"),
        padding: [8, 0, 0, 0],
      },
      min: xDomain[0],
      max: xDomain[1],
      splitLine: { show: false },
      axisLine: { lineStyle: { color: "#2C313B" } },
      axisLabel: { color: TEXT_MUTED, fontSize: typeSize("micro") },
      axisTick: { show: false },
    },
    yAxis: {
      name: "RS Momentum (6M)",
      nameLocation: "end",
      nameTextStyle: {
        color: TEXT_MUTED,
        fontSize: typeSize("micro"),
        padding: [0, 0, 0, 16],
      },
      min: yDomain[0],
      max: yDomain[1],
      splitLine: { show: false },
      axisLine: { lineStyle: { color: "#2C313B" } },
      axisLabel: { color: TEXT_MUTED, fontSize: typeSize("micro") },
      axisTick: { show: false },
    },
    graphic: [
      { type: "line", x: 100, y1: yDomain[0], y2: yDomain[1], lineStyle: { color: "#444959", width: 1, type: "dashed" } },
      { type: "line", y: 0, x1: xDomain[0], x2: xDomain[1], lineStyle: { color: "#444959", width: 1, type: "dashed" } },
      { type: "text", left: 8, top: 8, text: "LEADING", textStyle: { fontSize: typeSize("micro"), fontWeight: 600, color: ROTATION_LEADING } },
      { type: "text", left: "center", top: 8, text: "IMPROVING", textStyle: { fontSize: typeSize("micro"), fontWeight: 600, color: ROTATION_IMPROVING, textAlign: "center" } },
      { type: "text", right: 8, top: 8, text: "WEAKENING", textStyle: { fontSize: typeSize("micro"), fontWeight: 600, color: ROTATION_WEAKENING, textAlign: "right" } },
      { type: "text", left: 8, bottom: 8, text: "LAGGING", textStyle: { fontSize: typeSize("micro"), fontWeight: 600, color: ROTATION_LAGGING } },
    ],
    series: [
      {
        type: "scatter",
        data: seriesData,
        symbolSize: (data: any) => Math.max(4, Math.min(10, Math.sqrt(Math.max(1, (data as any).members ?? 1)) * 0.55)),
      },
    ],
  };
}

export function RotationRrg(props: RotationRrgProps) {
  const { rows, selectedId, onSelect } = props;

  const option = createMemo(() => buildOption(rows, selectedId));

  if (rows.length === 0) {
    return (
      <Box
        data-testid="rotation-rrg-empty"
        className="flex-1 min-h-0 flex items-center justify-center p-2"
      >
        <Text size="xs" c="dimmed">
          No rotation data
        </Text>
      </Box>
    );
  }

  return (
    <EChart
      option={option()}
      onEvents={{
        click: (params: any) => {
          const d = params.data as any;
          if (d && d.name) onSelect(d.name);
        },
      }}
      class="w-full h-full min-w-0 min-h-0"
      data-testid="rotation-rrg-chart"
    />
  );
}

export default RotationRrg;
