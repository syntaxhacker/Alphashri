import { For, Show, createMemo } from "solid-js";
import { Box, Text } from "@/ui";
import { EChart } from "@/components/common/EChart";
import { typeSize } from "@/ui/typography";
import { useMediaQuery } from "@/ui/hooks";
import {
  BORDER,
  CHART_CROSSHAIR,
  CREAM,
  MONO,
  ROTATION_IMPROVING,
  ROTATION_LAGGING,
  ROTATION_LEADING,
  ROTATION_WEAKENING,
  SURFACE,
  SURFACE_ALT,
  TEXT,
  TEXT_MUTED,
  alpha,
} from "@/ui/palette";
import { chartTooltip } from "@/utils/chart/tooltip";
import { formatSectorPercentage as formatPercentage } from "./sectorUtils";
import type { RotationQuadrant, RotationRow } from "@/types/rotation";

const QUADRANT_COLORS: Record<RotationQuadrant, string> = {
  leading: ROTATION_LEADING,
  improving: ROTATION_IMPROVING,
  weakening: ROTATION_WEAKENING,
  lagging: ROTATION_LAGGING,
};

const QUADRANT_LABELS: Record<RotationQuadrant, string> = {
  leading: "LEADING",
  improving: "IMPROVING",
  weakening: "WEAKENING",
  lagging: "LAGGING",
};

const MAX_LABELS = 10;
const COMPACT_LABELS = 5;
const LABEL_FONT_SIZE = typeSize("micro");
/** Plot gutters keep edge marks and axis ticks inside the chart box. */
const GRID = { left: 46, right: 14, top: 20, bottom: 40 } as const;

/** A group with an unknown quadrant must not crash the RRG paint path. */
function safeTint(color: string | null | undefined, opacity: number): string {
  const token = typeof color === "string" && color.length > 0 ? color : TEXT_MUTED;
  return alpha(token, opacity);
}

/**
 * Data-driven domain that always contains the 50% benchmark line and stays
 * inside the 0–100 percentile range. The 14% pad gives edge dots room to render
 * without sitting half outside the plot.
 */
export function rrgDomainOf(values: number[]): { lo: number; hi: number } {
  if (values.length === 0) return { lo: 25, hi: 75 };
  const min = Math.min(50, ...values);
  const max = Math.max(50, ...values);
  const span = Math.max(8, max - min);
  const pad = span * 0.14;
  return { lo: Math.max(0, min - pad), hi: Math.min(100, max + pad) };
}

function extremity(row: RotationRow): number {
  return Math.abs(row.rs_pct - 50) + Math.abs(row.mom_pct - 50);
}

function shortName(name: string, max = 22): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Dot diameter grows with the group's member count (8–18px). */
function dotDiameter(members: number | undefined): number {
  const radius = 4 + Math.min(5, Math.sqrt(Math.max(1, members ?? 1)) * 0.55);
  return radius * 2;
}

/**
 * Keep a label inside the plot when its dot is on an edge. Top/bottom points
 * get a vertical label, left/right points a horizontal one.
 */
function labelPosition(row: RotationRow): "top" | "bottom" | "left" | "right" {
  if (row.rs_pct >= 90) return "left";
  if (row.rs_pct <= 10) return "right";
  if (row.mom_pct >= 90) return "bottom";
  if (row.mom_pct <= 10) return "top";
  return "top";
}

/** Selected first, then the most extreme groups, within the compact budget. */
function labelledIds(rows: RotationRow[], selectedId: string | null, compact: boolean): Set<string> {
  const out = new Set<string>();
  const selected = selectedId ?? rows[0]?.id;
  if (selected && rows.some((row) => row.id === selected)) out.add(selected);
  const limit = compact ? COMPACT_LABELS : MAX_LABELS;
  for (const row of [...rows].sort((a, b) => extremity(b) - extremity(a))) {
    if (out.size >= limit) break;
    out.add(row.id);
  }
  return out;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"]/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return "&quot;";
    }
  });
}

export interface RotationRrgProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * Pure option builder so the RRG contract (domains, label budget, quadrant
 * captions, tooltip) is testable without a canvas. `compact` mirrors the
 * 640px media query used by the component.
 */
export function buildRotationRrgOption(
  rows: RotationRow[],
  selectedId: string | null,
  compact = false,
): Record<string, unknown> {
  const labelled = labelledIds(rows, selectedId, compact);
  const xDomain = rrgDomainOf(rows.map((row) => row.rs_pct));
  const yDomain = rrgDomainOf(rows.map((row) => row.mom_pct));

  const seriesData = rows.map((row) => {
    const selected = row.id === selectedId;
    const showLabel = labelled.has(row.id);
    return {
      id: row.id,
      name: row.name,
      value: [row.rs_pct, row.mom_pct],
      members: row.members,
      quadrant: row.quadrant,
      category: row.category || row.kind,
      returns: row.returns,
      rs_1m: row.rs_1m,
      breadth: row.breadth,
      status: row.status,
      itemStyle: {
        color: QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED,
        borderColor: selected ? CREAM : "transparent",
        borderWidth: selected ? 2 : 0,
      },
      label: {
        show: showLabel,
        position: labelPosition(row),
        distance: 4,
        formatter: shortName(row.name, compact ? 20 : 22),
        color: selected ? TEXT : TEXT_MUTED,
        fontWeight: selected ? 700 : 500,
        fontSize: LABEL_FONT_SIZE,
        lineHeight: 14,
        backgroundColor: selected ? SURFACE_ALT : SURFACE,
        padding: [1, 3],
        borderRadius: 1,
      },
    };
  });

  const tooltipFormatter = (params: { data?: Record<string, unknown> }): string => {
    const d = params.data;
    if (!d) return "";
    const returns = (d.returns ?? {}) as Record<string, number | undefined>;
    const rowsHtml = [
      ["1D", formatPercentage(returns["1D"], 2, true)],
      ["1W", formatPercentage(returns["1W"], 2, true)],
      ["1M", formatPercentage(returns["1M"], 2, true)],
      ["RS 1M", Number(d.rs_1m ?? 0).toFixed(2)],
      ["Breadth", `${Number(d.breadth ?? 0).toFixed(0)}%`],
      ["Status", String(d.status ?? "").toUpperCase()],
    ]
      .map(
        ([label, value]) =>
          `<div style="display:flex;justify-content:space-between;gap:12px"><span style="opacity:.72">${label}</span><b>${value}</b></div>`,
      )
      .join("");
    return [
      `<div style="font-weight:600">${escapeHtml(d.name)}</div>`,
      `<div style="opacity:.72">${escapeHtml(d.category)} · ${Number(d.members ?? 0)} members</div>`,
      `<div style="margin-top:6px;min-width:148px">${rowsHtml}</div>`,
    ].join("");
  };

  const caption = (
    text: string,
    anchors: Record<string, number | string>,
  ) => ({
    type: "text",
    ...anchors,
    text,
    z: 10,
    style: {
      text,
      fill: TEXT,
      fontSize: LABEL_FONT_SIZE,
      fontWeight: 600,
      backgroundColor: SURFACE,
      padding: [1, 4],
    },
  });

  return {
    backgroundColor: "transparent",
    textStyle: {
      color: TEXT_MUTED,
      fontFamily: MONO,
      fontSize: LABEL_FONT_SIZE,
    },
    tooltip: chartTooltip("item", tooltipFormatter),
    grid: GRID,
    xAxis: {
      type: "value",
      name: "RS 1M",
      nameLocation: "middle",
      nameGap: 24,
      nameTextStyle: { color: TEXT_MUTED, fontSize: LABEL_FONT_SIZE },
      min: xDomain.lo,
      max: xDomain.hi,
      splitLine: { show: false },
      axisLine: { lineStyle: { color: BORDER } },
      axisLabel: { color: TEXT_MUTED, fontFamily: MONO, fontSize: LABEL_FONT_SIZE },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      name: "Momentum",
      nameLocation: "middle",
      nameGap: 34,
      nameRotate: 90,
      nameTextStyle: { color: TEXT_MUTED, fontSize: LABEL_FONT_SIZE },
      min: yDomain.lo,
      max: yDomain.hi,
      splitLine: { show: false },
      axisLine: { lineStyle: { color: BORDER } },
      axisLabel: { color: TEXT_MUTED, fontFamily: MONO, fontSize: LABEL_FONT_SIZE },
      axisTick: { show: false },
    },
    graphic: [
      caption("IMPROVING", { left: GRID.left, top: 6 }),
      caption("LEADING", { right: GRID.right, top: 6 }),
      caption("LAGGING", { left: GRID.left, bottom: GRID.bottom + 2 }),
      caption("WEAKENING", { right: GRID.right, bottom: GRID.bottom + 2 }),
    ],
    series: [
      {
        name: "Rotation groups",
        type: "scatter",
        data: seriesData,
        symbolSize: (_value: unknown, params?: { data?: { members?: number } }) =>
          dotDiameter(params?.data?.members),
        // Edge marks may extend into the reserved gutter, never outside the
        // chart box: GRID is wider than the largest dot radius.
        clip: false,
        z: 5,
        labelLayout: { hideOverlap: true, moveOverlap: "shiftY" },
        emphasis: {
          focus: "self",
          scale: 1.15,
          label: { show: true },
        },
        // ECharts markArea data is pairs of opposite corners; the
        // single-object {coord: [from, to]} form throws in its markArea
        // filter and the scatter never paints.
        markArea: {
          silent: true,
          // Quadrant names stay in the data as metadata; the graphic
          // captions above are the visible labels.
          label: { show: false },
          data: [
            [
              {
                name: "IMPROVING",
                itemStyle: { color: safeTint(ROTATION_IMPROVING, 0.055) },
                coord: [xDomain.lo, 50],
              },
              { coord: [50, yDomain.hi] },
            ],
            [
              {
                name: "LEADING",
                itemStyle: { color: safeTint(ROTATION_LEADING, 0.055) },
                coord: [50, 50],
              },
              { coord: [xDomain.hi, yDomain.hi] },
            ],
            [
              {
                name: "LAGGING",
                itemStyle: { color: safeTint(ROTATION_LAGGING, 0.055) },
                coord: [xDomain.lo, yDomain.lo],
              },
              { coord: [50, 50] },
            ],
            [
              {
                name: "WEAKENING",
                itemStyle: { color: safeTint(ROTATION_WEAKENING, 0.055) },
                coord: [50, yDomain.lo],
              },
              { coord: [xDomain.hi, 50] },
            ],
          ],
        },
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          lineStyle: { color: CHART_CROSSHAIR, type: "dashed", width: 1 },
          data: [{ xAxis: 50 }, { yAxis: 50 }],
        },
      },
    ],
  };
}

export function RotationRrg(props: RotationRrgProps) {
  const compact = useMediaQuery("(max-width: 640px)", undefined, { noSsr: true });
  const option = createMemo(() =>
    buildRotationRrgOption(props.rows, props.selectedId, compact()),
  );

  const selectedRow = createMemo(
    () => props.rows.find((row) => row.id === props.selectedId) ?? props.rows[0] ?? null,
  );

  const counts = createMemo(() => {
    const base: Record<RotationQuadrant, number> = {
      leading: 0,
      improving: 0,
      weakening: 0,
      lagging: 0,
    };
    for (const row of props.rows) {
      if (row.quadrant in base) base[row.quadrant] += 1;
    }
    return base;
  });

  return (
    <Box
      data-testid="rotation-rrg"
      className="flex w-full max-w-full flex-col flex-1 h-full min-h-0 min-w-0 overflow-hidden"
    >
      <Box
        data-testid="rotation-rrg-plot"
        className="relative w-full min-w-0 flex-1 min-h-0 overflow-hidden p-2 pb-[4px]"
      >
        <Show
          when={props.rows.length > 0}
          fallback={
            <Box
              data-testid="rotation-rrg-empty"
              className="absolute inset-0 flex items-center justify-center"
            >
              <Text size="xs" c="dimmed">
                No rotation data
              </Text>
            </Box>
          }
        >
          <EChart
            option={option()}
            onEvents={{
              click: (params: { data?: { id?: string; name?: string } }) => {
                const d = params.data;
                if (d?.id) props.onSelect(d.id);
                else if (d?.name) props.onSelect(d.name);
              },
            }}
            class="flex-1 w-full max-w-full h-full min-w-0 min-h-0 overflow-hidden"
            data-testid="rotation-rrg-chart"
          />
        </Show>
      </Box>

      <Show when={props.rows.length > 0}>
        <Box
          data-testid="rotation-rrg-compact-summary"
          className="flex min-w-0 items-center gap-1.5 px-2 pb-1 xl:hidden"
        >
          <Show when={selectedRow()}>
            {(row) => (
              <>
                <Box
                  className="size-[6px] shrink-0 rounded-full"
                  style={{ "background-color": QUADRANT_COLORS[row().quadrant] ?? TEXT_MUTED }}
                />
                <Text truncate className="min-w-0 text-ui-micro font-semibold text-fin-text">
                  {row().name}
                </Text>
                <Text className="shrink-0 text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted">
                  {QUADRANT_LABELS[row().quadrant] ?? ""}
                </Text>
              </>
            )}
          </Show>
          <Box className="flex-1" />
          <Text className="shrink-0 text-ui-micro text-fin-text-muted">
            {props.rows.length} groups
          </Text>
        </Box>
      </Show>

      <Show when={props.rows.length > 0}>
        <Box
          data-testid="rotation-rrg-legend"
          className="hidden flex-wrap items-center gap-x-2 gap-y-0.5 px-2 pb-1 xl:flex"
        >
          <For each={props.rows}>
            {(row) => (
              <Box
                component="button"
                type="button"
                data-testid={`rrg-legend-${row.id}`}
                aria-pressed={row.id === props.selectedId}
                aria-label={`${row.name} — ${QUADRANT_LABELS[row.quadrant] ?? ""}`}
                onClick={() => props.onSelect(row.id)}
                className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-[2px] px-0.5 text-left hover:bg-fin-surface-alt focus-visible:outline-1 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-fin-text"
              >
                <Box
                  className="size-[6px] shrink-0 rounded-full"
                  style={{ "background-color": QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED }}
                />
                <Text className="text-ui-micro text-fin-text-muted">
                  {shortName(row.name, 22)}
                </Text>
              </Box>
            )}
          </For>
        </Box>
      </Show>

      <Show when={props.rows.length > 0}>
        <Box
          data-testid="rotation-rrg-footer"
          className="flex w-full min-w-0 flex-col gap-y-0.5 px-2 pb-[6px] sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-2"
        >
          <Text className="shrink-0 whitespace-nowrap text-ui-micro tracking-[0.6px] uppercase text-fin-text-muted">
            RS 1M percentile
          </Text>
          <Box
            data-testid="rotation-rrg-count-legend"
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
          >
            <For each={["leading", "improving", "weakening", "lagging"] as RotationQuadrant[]}>
              {(key) => (
                <Box
                  data-testid={`rotation-rrg-count-${key}`}
                  className="inline-flex shrink-0 items-center gap-[3.2px]"
                >
                  <Box
                    className="size-[5px] rounded-full shrink-0"
                    style={{ "background-color": QUADRANT_COLORS[key] }}
                  />
                  <Text className="text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted">
                    {QUADRANT_LABELS[key]}
                  </Text>
                  <Text className="font-mono text-ui-micro font-semibold text-fin-text-muted tabular-nums">
                    {counts()[key]}
                  </Text>
                </Box>
              )}
            </For>
          </Box>
        </Box>
      </Show>
    </Box>
  );
}

export default RotationRrg;
