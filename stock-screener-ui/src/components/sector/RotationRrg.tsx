import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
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
import { sectorTileName } from "./SectorHeatmapView";
import { escapeHtml } from "./history/visuals/shared";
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

export type RrgLabelPosition = "top" | "bottom" | "left" | "right";

export interface RrgLabelPlacement {
  show: boolean;
  position: RrgLabelPosition;
  distance: number;
  offset: [number, number];
  text: string;
}

export interface RrgLabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const FLIPPED_SIDE: Record<RrgLabelPosition, RrgLabelPosition> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
};

/** Alternating pixel nudges tried (in order) before a label is suppressed. */
const LABEL_OFFSET_LADDER: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, -14],
  [0, 14],
  [0, -26],
  [0, 26],
  [-16, -10],
  [16, -10],
  [-16, 10],
  [16, 10],
];

/** Short direct-label text: the shared sector tile aliases, never a raw ellipsis at 390. */
export function rrgLabelText(name: string, compact: boolean): string {
  return shortName(sectorTileName(name, compact), compact ? 20 : 22);
}

function normTo(value: number, domain: { lo: number; hi: number }): number {
  const span = domain.hi - domain.lo;
  if (!Number.isFinite(span) || span <= 0) return 0.5;
  return Math.min(1, Math.max(0, (value - domain.lo) / span));
}

/**
 * Estimated label box in domain-normalized plot coordinates (0..1). The
 * builder knows no pixel size, so widths are approximated from the text
 * length at each width tier; ECharts' labelLayout remains the pixel backstop.
 * Points themselves are never moved — only these boxes choose side/offset.
 */
export function rrgLabelBox(
  row: RotationRow,
  placement: Pick<RrgLabelPlacement, "position" | "offset" | "text">,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
  compact: boolean,
): RrgLabelBox {
  const nx = normTo(row.rs_pct, xDomain);
  const ny = normTo(row.mom_pct, yDomain);
  // Deliberately generous (text + padding + background), sized for the
  // SHORTEST real plot (~170-240px tall at 1600, >=180px at narrow): a
  // rendered label is ~18px, i.e. ~0.09-0.11 of plot height. The earlier
  // 0.052 estimate assumed a 480px plot, so Miscellaneous/Electronics
  // "did not overlap" on paper while overlapping on screen.
  const charW = compact ? 0.024 : 0.014;
  const w = Math.min(0.48, placement.text.length * charW + 0.024);
  const h = compact ? 0.11 : 0.09;
  let cx = nx;
  let cy = ny;
  if (placement.position === "top") cy = ny + h / 2 + 0.014;
  else if (placement.position === "bottom") cy = ny - h / 2 - 0.014;
  else if (placement.position === "right") cx = nx + w / 2 + 0.012;
  else cx = nx - w / 2 - 0.012;
  const [dx, dy] = placement.offset;
  cx += dx / (compact ? 340 : 640);
  cy -= dy / (compact ? 200 : 240);
  return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
}

function boxesOverlap(a: RrgLabelBox, b: RrgLabelBox): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function inflateBox(box: RrgLabelBox, mx: number, my: number): RrgLabelBox {
  return { x0: box.x0 - mx, y0: box.y0 - my, x1: box.x1 + mx, y1: box.y1 + my };
}

/** Dot box (largest symbol, 18px) used so a label never sits on another point. */
function dotBoxOf(
  row: RotationRow,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
  compact: boolean,
): RrgLabelBox {
  const cx = normTo(row.rs_pct, xDomain);
  const cy = normTo(row.mom_pct, yDomain);
  const hw = compact ? 0.03 : 0.016;
  const hh = compact ? 0.042 : 0.021;
  return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
}

function firstWordOf(text: string): string {
  return text.split(/[\s.]+/).filter(Boolean)[0]?.toLowerCase() ?? "";
}

function boxInsidePlot(box: RrgLabelBox): boolean {
  return box.x0 >= -0.02 && box.x1 <= 1.02 && box.y0 >= -0.035 && box.y1 <= 1.035;
}

/**
 * Edge-aware preferred side in normalized coordinates (right-edge points
 * label to the left, top-edge points below, …); interior points alternate
 * top/bottom by priority rank so neighbouring labels take different sides.
 */
function preferredSide(
  row: RotationRow,
  rank: number,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
): RrgLabelPosition {
  const nx = normTo(row.rs_pct, xDomain);
  const ny = normTo(row.mom_pct, yDomain);
  if (nx >= 0.92) return "left";
  if (nx <= 0.08) return "right";
  if (ny >= 0.92) return "bottom";
  if (ny <= 0.08) return "top";
  return rank % 2 === 0 ? "top" : "bottom";
}

/**
 * Greedy de-collision in priority order (selected first, then most extreme):
 * each candidate tries its preferred side with the alternating offset ladder,
 * then the flipped side, then the remaining sides. A candidate whose box
 * would overlap a placed label (with a separation margin), cover another
 * point, or leave the plot is suppressed instead — lesser labels give way at
 * narrow widths, where boxes are proportionally larger. Near-duplicate short
 * labels in one cluster are suppressed outright (the legend carries the full
 * name). The selected label always shows. Data values are never touched.
 */
export function rrgLabelPlacements(
  rows: RotationRow[],
  selectedId: string | null,
  compact: boolean,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
): Map<string, RrgLabelPlacement> {
  const labelled = labelledIds(rows, selectedId, compact);
  const selected = selectedId ?? rows[0]?.id;
  const priority = [...rows].sort((a, b) => {
    if (a.id === selected) return -1;
    if (b.id === selected) return 1;
    return extremity(b) - extremity(a);
  });
  const placedLabels: Array<{
    box: RrgLabelBox;
    text: string;
    cx: number;
    cy: number;
    rs: number;
    mom: number;
  }> = [];
  const pointBoxes = new Map(rows.map((r) => [r.id, dotBoxOf(r, xDomain, yDomain, compact)]));
  // Quadrant graphic captions (z10) paint OVER series labels (z5): reserve
  // the corner zones they actually intrude into the plot (top captions sit
  // mostly in the 20px top gutter — only ~2px enters the plot; bottom
  // captions rise ~18px above the plot bottom). Without this, a label like
  // Utilities' lands under the LAGGING caption and is struck through.
  const captionBoxes: RrgLabelBox[] = [
    { x0: -0.02, y0: 0.99, x1: compact ? 0.22 : 0.14, y1: 1.035 },
    { x0: compact ? 0.78 : 0.86, y0: 0.99, x1: 1.02, y1: 1.035 },
    { x0: -0.02, y0: -0.035, x1: compact ? 0.22 : 0.14, y1: 0.1 },
    { x0: compact ? 0.78 : 0.86, y0: -0.035, x1: 1.02, y1: 0.1 },
  ];
  // Minimum separation between label boxes (1600 residual: the tighter
  // margins still let near-duplicate clusters touch in the real render).
  const marginX = compact ? 0.03 : 0.025;
  const marginY = compact ? 0.055 : 0.045;
  const out = new Map<string, RrgLabelPlacement>();
  let rank = 0;
  for (const row of priority) {
    const text = rrgLabelText(row.name, compact);
    const preferred = preferredSide(row, rank, xDomain, yDomain);
    const base: RrgLabelPlacement = {
      show: false,
      position: preferred,
      distance: 5,
      offset: [0, 0],
      text,
    };
    if (!labelled.has(row.id)) {
      out.set(row.id, base);
      continue;
    }
    rank += 1;
    // Near-duplicate clusters: suppress the lesser label outright — the
    // legend carries the full name and colour. Triggers when the point sits
    // within 9 percentile points (both axes) of a placed label's point, or
    // shares its first word ("Health Tech" / "Health") in a wider area.
    // Pairs further apart than that (Miscellaneous/Electronics at
    // Δrs≈4, Δmom≈13) are caught by the realistic label-box collision
    // check below and pushed out along a leader offset instead.
    const cx = normTo(row.rs_pct, xDomain);
    const cy = normTo(row.mom_pct, yDomain);
    const inPlacedCluster = placedLabels.some(
      (placed) =>
        (Math.abs(placed.rs - row.rs_pct) < 9 && Math.abs(placed.mom - row.mom_pct) < 9) ||
        (firstWordOf(placed.text) === firstWordOf(text) &&
          Math.abs(placed.cx - cx) < 0.1 &&
          Math.abs(placed.cy - cy) < 0.1),
    );
    if (inPlacedCluster && row.id !== selected) {
      out.set(row.id, base);
      continue;
    }
    const sides = [...new Set<RrgLabelPosition>([
      preferred,
      FLIPPED_SIDE[preferred],
      "top",
      "bottom",
      "left",
      "right",
    ])];
    let chosen: RrgLabelPlacement | null = null;
    let chosenBox: RrgLabelBox | null = null;
    for (const side of sides) {
      for (const [ladderIndex, [dx, dy]] of LABEL_OFFSET_LADDER.entries()) {
        // Leader distance grows with the ladder step: labels pushed away
        // from a cluster sit further from their point, not just nudged.
        const candidate: RrgLabelPlacement = {
          ...base,
          position: side,
          offset: [dx, dy],
          distance: 5 + ladderIndex * 3,
        };
        const box = rrgLabelBox(row, candidate, xDomain, yDomain, compact);
        if (!boxInsidePlot(box)) continue;
        if (
          placedLabels.some((other) =>
            boxesOverlap(inflateBox(other.box, marginX, marginY), box),
          )
        )
          continue;
        const coversOtherPoint = rows.some(
          (other) =>
            other.id !== row.id && boxesOverlap(pointBoxes.get(other.id)!, box),
        );
        if (coversOtherPoint) continue;
        if (captionBoxes.some((caption) => boxesOverlap(caption, box))) continue;
        chosen = candidate;
        chosenBox = box;
        break;
      }
      if (chosen) break;
    }
    if (!chosen && row.id === selected) {
      // Fallback (every candidate blocked): the selected label still shows,
      // but its offset is clamped into the plot bounds — the ladder path
      // checks bounds on every candidate, and this path must not be the one
      // way a label gets clipped by the container (long name near an edge).
      const refW = compact ? 340 : 640;
      const refH = compact ? 200 : 240;
      let [dx, dy] = base.offset;
      const rawBox = rrgLabelBox(row, base, xDomain, yDomain, compact);
      // Directional rounding so the clamped box lands inside, not 1px over.
      if (rawBox.x0 < -0.02) dx = Math.ceil(dx + (-0.02 - rawBox.x0) * refW);
      else if (rawBox.x1 > 1.02) dx = Math.floor(dx - (rawBox.x1 - 1.02) * refW);
      if (rawBox.y0 < -0.035) dy = Math.floor(dy - (-0.035 - rawBox.y0) * refH);
      else if (rawBox.y1 > 1.035) dy = Math.ceil(dy + (rawBox.y1 - 1.035) * refH);
      chosen = { ...base, offset: [dx, dy] };
      chosenBox = rrgLabelBox(row, chosen, xDomain, yDomain, compact);
    }
    if (chosen && chosenBox) {
      out.set(row.id, { ...chosen, show: true });
      placedLabels.push({ box: chosenBox, text: chosen.text, cx, cy, rs: row.rs_pct, mom: row.mom_pct });
    } else {
      out.set(row.id, base);
    }
  }
  return out;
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
  const xDomain = rrgDomainOf(rows.map((row) => row.rs_pct));
  const yDomain = rrgDomainOf(rows.map((row) => row.mom_pct));
  const placements = rrgLabelPlacements(rows, selectedId, compact, xDomain, yDomain);

  const seriesData = rows.map((row) => {
    const selected = row.id === selectedId;
    const placement = placements.get(row.id) ?? {
      show: false,
      position: "top" as RrgLabelPosition,
      distance: 5,
      offset: [0, 0] as [number, number],
      text: rrgLabelText(row.name, compact),
    };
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
        show: placement.show,
        position: placement.position,
        distance: placement.distance,
        offset: placement.offset,
        formatter: placement.text,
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
        // hideOverlap only — no shiftY: runtime shifting moved labels into
        // fresh collisions (the 1600 "ghost" pair); placement above decides.
        labelLayout: { hideOverlap: true },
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

  // The full-name legend is collapsible: expanded by default at wide widths,
  // collapsed at narrow widths so it cannot take the plot's height (NEW-8 —
  // always-expanded at 390 squashed the plot to a ~50px strip).
  const [legendOpen, setLegendOpen] = createSignal<boolean | null>(null);
  const legendExpanded = () => legendOpen() ?? !compact();

  // ECharts lazy-loads: until its canvas has actually painted, the plot
  // shows an explicit loading skeleton instead of a blank black rectangle
  // (NEW-11 — a capture landing between mount and paint read as an empty
  // chart even though the component and its legend had mounted).
  const [chartPainted, setChartPainted] = createSignal(false);
  let chartObserver: MutationObserver | undefined;
  let chartResizeObserver: ResizeObserver | undefined;
  let readyFrame = 0;
  const watchChart = (el: HTMLDivElement) => {
    chartObserver?.disconnect();
    chartResizeObserver?.disconnect();
    if (readyFrame) cancelAnimationFrame(readyFrame);
    readyFrame = 0;
    const check = () => {
      const canvas = el.querySelector("canvas");
      if (!canvas || readyFrame || canvas.width <= 0 || canvas.height <= 0) return;
      if (canvas.getBoundingClientRect().width <= 0) return;
      const paint = () => {
        readyFrame = 0;
        setChartPainted(true);
      };
      if (typeof requestAnimationFrame === "function") {
        readyFrame = requestAnimationFrame(() => {
          readyFrame = requestAnimationFrame(paint);
        });
      } else {
        paint();
      }
    };
    if (typeof MutationObserver !== "undefined") {
      chartObserver = new MutationObserver(check);
      chartObserver.observe(el, { childList: true, subtree: true });
    }
    if (typeof ResizeObserver !== "undefined") {
      chartResizeObserver = new ResizeObserver(check);
      chartResizeObserver.observe(el);
    }
    check();
  };
  createEffect(() => {
    if (props.rows.length === 0) setChartPainted(false);
  });
  onCleanup(() => {
    chartObserver?.disconnect();
    chartResizeObserver?.disconnect();
    if (readyFrame) cancelAnimationFrame(readyFrame);
  });

  return (
    <Box
      data-testid="rotation-rrg"
      className="flex w-full max-w-full flex-col flex-1 h-full min-h-0 min-w-0 overflow-hidden"
    >
      <Box
        data-testid="rotation-rrg-plot"
        className="relative w-full min-h-[180px] min-w-0 flex-1 overflow-hidden p-2 pb-[4px] lg:min-h-0"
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
          <div ref={watchChart} class="relative h-full w-full flex-1 min-h-0">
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
            <Show when={!chartPainted()}>
              <div
                data-testid="rotation-rrg-chart-loading"
                role="status"
                class="absolute inset-0 z-10 flex items-center justify-center bg-fin-surface px-4 text-center text-ui-micro text-fin-text-muted"
              >
                Loading rotation chart…
              </div>
            </Show>
          </div>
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
          component="button"
          type="button"
          data-testid="rotation-rrg-legend-toggle"
          aria-expanded={legendExpanded()}
          onClick={() => setLegendOpen(!legendExpanded())}
          className="flex min-h-6 shrink-0 cursor-pointer items-center px-2 pb-1 text-left text-ui-micro text-fin-text-muted hover:text-fin-text focus-visible:outline-1 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-fin-text"
        >
          {legendExpanded()
            ? "Hide legend"
            : `Show legend · ${props.rows.length} groups`}
        </Box>
        <Show when={legendExpanded()}>
        <Box
          data-testid="rotation-rrg-legend"
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 pb-1"
        >
          <For each={props.rows}>
            {(row) => (
              <Box
                component="button"
                type="button"
                data-testid={`rrg-legend-${row.id}`}
                title={row.name}
                aria-pressed={row.id === props.selectedId}
                aria-label={`${row.name} — ${QUADRANT_LABELS[row.quadrant] ?? ""}`}
                onClick={() => props.onSelect(row.id)}
                className="inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-[2px] px-0.5 text-left hover:bg-fin-surface-alt focus-visible:outline-1 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-fin-text"
              >
                <Box
                  className="size-[6px] shrink-0 rounded-full"
                  style={{ "background-color": QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED }}
                />
                <Text truncate className="min-w-0 text-ui-micro text-fin-text-muted">
                  {row.name}
                </Text>
              </Box>
            )}
          </For>
        </Box>
        </Show>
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
