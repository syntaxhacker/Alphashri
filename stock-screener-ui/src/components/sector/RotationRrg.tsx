import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Box, Text } from "@/ui";
import { EChart } from "@/components/common/EChart";
import { typeSize } from "@/ui/typography";
import { useMediaQuery } from "@/ui/hooks";
import {
  BORDER,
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
import type { RotationQuadrant, RotationRow, RotationTrailPoint } from "@/types/rotation";

/**
 * JdK/StockCharts-style RRG: labelled heads on a 50-benchmark crosshair,
 * quadrant-tinted fields, and the selected sector's trail drawn as a tapered
 * tail (smooth bucketed curve + shrinking weekly dots) under the
 * heads. Labels are placed by a normalized-coordinate de-collision engine
 * (selected first, then most extreme); near-coincident heads in dense
 * clusters receive a small deterministic display jitter so points and labels
 * resolve — true percentile values stay untouched in the datum/tooltip.
 */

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

const LABEL_FONT_SIZE = typeSize("micro");
/** Plot gutters: tick labels left, axis title bottom, caption room top. */
const GRID = { left: 44, right: 16, top: 28, bottom: 42 } as const;
/** Uniform head size; the selected head is larger with a cream ring + halo. */
const HEAD_SIZE = 11;
const SELECTED_HEAD_SIZE = 16;
/** Quadrant field tint: distinct at 0.13 over SURFACE, still restrained. */
const QUADRANT_TINT_ALPHA = 0.13;

/** A group with an unknown quadrant must not crash the RRG paint path. */
function safeTint(color: string | null | undefined, opacity: number): string {
  const token = typeof color === "string" && color.length > 0 ? color : TEXT_MUTED;
  return alpha(token, opacity);
}

/**
 * Data-driven domain with modest padding. NOT symmetric anymore: each axis
 * spans its data (always containing the 50 benchmark line) plus ~10% pad,
 * clamped to 0–100, with a 24-point minimum span so a tight cluster does not
 * blow up to fill the frame. The 50 crosshair stays truthful at its data
 * position; only the wasted equal-margin void is gone.
 */
export function rrgDomainOf(values: number[]): { lo: number; hi: number } {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return { lo: 25, hi: 75 };
  const dataLo = Math.min(50, ...finite);
  const dataHi = Math.max(50, ...finite);
  const pad = Math.max(3, (dataHi - dataLo) * 0.1);
  let lo = Math.max(0, Math.floor(dataLo - pad));
  let hi = Math.min(100, Math.ceil(dataHi + pad));
  if (hi - lo < 24) {
    const need = 24 - (hi - lo);
    lo = Math.max(0, lo - need / 2);
    hi = Math.min(100, hi + need / 2);
    if (hi - lo < 24) {
      if (lo <= 0) hi = Math.min(100, lo + 24);
      else if (hi >= 100) lo = Math.max(0, hi - 24);
    }
  }
  return { lo, hi };
}

/**
 * Clean a row's raw trail into the points the chart actually paints: finite
 * in-range coordinates only, deduped by period (last wins), ascending by
 * period string, capped at the last 12, with the final point pinned to the
 * row head so the tail always lands exactly on the dot. Never synthesizes
 * points — an absent/invalid trail stays heads-only.
 */
export function normalizeRotationTrail(row: RotationRow): RotationTrailPoint[] {
  const raw = Array.isArray(row.trail) ? row.trail : [];
  const byPeriod = new Map<string, RotationTrailPoint>();
  for (const point of raw) {
    if (!point || typeof point.period !== "string" || point.period.length === 0) continue;
    const { rs, momentum } = point;
    if (!Number.isFinite(rs) || !Number.isFinite(momentum)) continue;
    if (rs < 0 || rs > 100 || momentum < 0 || momentum > 100) continue;
    byPeriod.set(point.period, { period: point.period, rs, momentum });
  }
  const sorted = [...byPeriod.values()].sort((a, b) =>
    a.period < b.period ? -1 : a.period > b.period ? 1 : 0,
  );
  const sliced = sorted.slice(-12);
  if (
    sliced.length > 0 &&
    Number.isFinite(row.rs_pct) &&
    Number.isFinite(row.mom_pct)
  ) {
    const last = sliced[sliced.length - 1];
    sliced[sliced.length - 1] = { ...last, rs: row.rs_pct, momentum: row.mom_pct };
  }
  return sliced;
}

/** Signed 1-decimal delta for tooltips ("+24.0" / "-12.0", never "-0.0"). */
function formatSigned1dp(value: number): string {
  const fixed = value.toFixed(1);
  const clean = fixed === "-0.0" ? "0.0" : fixed;
  return value > 0 ? `+${clean}` : clean;
}

function extremity(row: RotationRow): number {
  return Math.abs(row.rs_pct - 50) + Math.abs(row.mom_pct - 50);
}

function shortName(name: string, max = 22): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Short direct-label text: the shared sector tile aliases, never a raw ellipsis at 390. */
export function rrgLabelText(name: string, compact: boolean): string {
  return shortName(sectorTileName(name, compact), compact ? 20 : 22);
}

export interface RrgDisplayPoint {
  rs: number;
  mom: number;
}

/**
 * Display positions for heads: true percentile coordinates, except heads in a
 * near-coincident cluster (within ~4% of plot width / 5% of plot height of a
 * neighbour) which are spread deterministically on a golden-angle spiral
 * around their cluster centroid (first head stays put). Offsets are at most a
 * few percentile points. This is display-only: datum rs_pct/mom_pct and the
 * tooltip always carry the true values.
 */
export function jitteredDisplayPoints(
  rows: RotationRow[],
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
): Map<string, RrgDisplayPoint> {
  const out = new Map<string, RrgDisplayPoint>();
  const spanX = Math.max(1e-9, xDomain.hi - xDomain.lo);
  const spanY = Math.max(1e-9, yDomain.hi - yDomain.lo);
  const nx = (row: RotationRow) => (row.rs_pct - xDomain.lo) / spanX;
  const ny = (row: RotationRow) => (row.mom_pct - yDomain.lo) / spanY;

  // Union-find over near-coincident pairs.
  const parent = rows.map((_, index) => index);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    while (parent[i] !== root) {
      const next = parent[i];
      parent[i] = root;
      i = next;
    }
    return root;
  };
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      if (
        Math.abs(nx(rows[i]) - nx(rows[j])) <= 0.04 &&
        Math.abs(ny(rows[i]) - ny(rows[j])) <= 0.05
      ) {
        parent[find(i)] = find(j);
      }
    }
  }
  const clusters = new Map<number, RotationRow[]>();
  for (const row of rows) {
    const root = find(rows.indexOf(row));
    const group = clusters.get(root) ?? [];
    group.push(row);
    clusters.set(root, group);
  }

  for (const group of clusters.values()) {
    const sorted = [...group].sort((a, b) => a.id.localeCompare(b.id));
    sorted.forEach((row, index) => {
      if (sorted.length === 1 || index === 0) {
        out.set(row.id, { rs: row.rs_pct, mom: row.mom_pct });
        return;
      }
      const angle = index * 2.399963;
      const radiusN = Math.min(0.06, 0.02 * Math.sqrt(index));
      out.set(row.id, {
        rs: row.rs_pct + Math.cos(angle) * radiusN * spanX,
        mom: row.mom_pct + Math.sin(angle) * radiusN * spanY,
      });
    });
  }
  return out;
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

/**
 * Small pixel nudges tried (in order) before a label is suppressed. Deliberately
 * short: every candidate must also pass the anchor rule in rrgLabelPlacements
 * (pill nearest head == its own head), so far-flung offsets that read as
 * belonging to a neighbouring head are never offered.
 */
const LABEL_OFFSET_LADDER: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, -10],
  [0, 10],
  [-10, 0],
  [10, 0],
  [0, -18],
  [0, 18],
  [-14, -8],
  [14, -8],
  [-14, 8],
  [14, 8],
  [-18, 0],
  [18, 0],
  [0, -26],
  [0, 26],
];

/** Estimated label box in domain-normalized plot coordinates (0..1). */
export function rrgLabelBox(
  point: RrgDisplayPoint,
  placement: Pick<RrgLabelPlacement, "position" | "offset" | "text">,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
  compact: boolean,
): RrgLabelBox {
  const normTo = (value: number, domain: { lo: number; hi: number }) => {
    const span = domain.hi - domain.lo;
    if (!Number.isFinite(span) || span <= 0) return 0.5;
    return Math.min(1, Math.max(0, (value - domain.lo) / span));
  };
  const nx = normTo(point.rs, xDomain);
  const ny = normTo(point.mom, yDomain);
  // Estimates at real plot sizes (~900×470 story/tab): a 12px label is ~19px
  // tall (~0.04 of plot height) and ~6.2px/char. The round-6 estimates assumed
  // a ~240px-tall plot and over-suppressed labels that actually fit.
  const charW = compact ? 0.02 : 0.0095;
  const w = Math.min(0.48, placement.text.length * charW + 0.018);
  const h = compact ? 0.09 : 0.06;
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

function dotBoxAt(
  rs: number,
  mom: number,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
  compact: boolean,
): RrgLabelBox {
  const normTo = (value: number, domain: { lo: number; hi: number }) => {
    const span = domain.hi - domain.lo;
    if (!Number.isFinite(span) || span <= 0) return 0.5;
    return Math.min(1, Math.max(0, (value - domain.lo) / span));
  };
  const cx = normTo(rs, xDomain);
  const cy = normTo(mom, yDomain);
  const hw = compact ? 0.02 : 0.01;
  const hh = compact ? 0.03 : 0.014;
  return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
}

/**
 * Pill BOXES (not just centres) must stay fully inside the plot rect with a
 * small margin — overflow was clipping pills at the right edge and letting
 * them strike through axis tick labels in the left gutter (round-7 dense
 * nits). Rejected candidates simply fall through to the next side/offset.
 */
function boxInsidePlot(box: RrgLabelBox): boolean {
  return box.x0 >= 0.005 && box.x1 <= 0.995 && box.y0 >= 0.005 && box.y1 <= 0.995;
}

/** Edge-aware preferred side in normalized coordinates. */
function preferredSide(
  point: RrgDisplayPoint,
  rank: number,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
): RrgLabelPosition {
  const normTo = (value: number, domain: { lo: number; hi: number }) => {
    const span = domain.hi - domain.lo;
    return span > 0 ? (value - domain.lo) / span : 0.5;
  };
  const nx = normTo(point.rs, xDomain);
  const ny = normTo(point.mom, yDomain);
  if (nx >= 0.92) return "left";
  if (nx <= 0.08) return "right";
  if (ny >= 0.92) return "bottom";
  if (ny <= 0.08) return "top";
  return rank % 2 === 0 ? "top" : "bottom";
}

/**
 * De-collision placement for EVERY head, in priority order (selected first,
 * then most extreme): each label tries its preferred side with the offset
 * ladder, then the flipped side, then the remaining sides. A candidate whose
 * box would overlap a placed label (with margin), cover another point, leave
 * the plot, or sit under a quadrant caption is rejected. Suppression is the
 * last resort — the label still shows on hover via emphasis. Points are never
 * moved by placement (jitter already applied upstream in display coords).
 */
export function rrgLabelPlacements(
  rows: RotationRow[],
  display: Map<string, RrgDisplayPoint>,
  selectedId: string | null,
  compact: boolean,
  xDomain: { lo: number; hi: number },
  yDomain: { lo: number; hi: number },
): Map<string, RrgLabelPlacement> {
  const selected = display.has(selectedId ?? "") ? (selectedId as string) : rows[0]?.id;
  const priority = [...rows].sort((a, b) => {
    if (a.id === selected) return -1;
    if (b.id === selected) return 1;
    return extremity(b) - extremity(a) || a.name.localeCompare(b.name);
  });
  const pointOf = (row: RotationRow): RrgDisplayPoint =>
    display.get(row.id) ?? { rs: row.rs_pct, mom: row.mom_pct };
  const pointBoxes = new Map(rows.map((r) => [r.id, dotBoxAt(pointOf(r).rs, pointOf(r).mom, xDomain, yDomain, compact)]));
  // Normalized head points for the anchor rule (nearest head must be owner).
  const normTo = (value: number, domain: { lo: number; hi: number }) => {
    const span = domain.hi - domain.lo;
    return span > 0 ? (value - domain.lo) / span : 0.5;
  };
  const normPoints = new Map(
    rows.map((r) => {
      const p = pointOf(r);
      return [r.id, { x: normTo(p.rs, xDomain), y: normTo(p.mom, yDomain) }] as const;
    }),
  );
  const rectDistance = (box: RrgLabelBox, p: { x: number; y: number }): number => {
    const dx = Math.max(box.x0 - p.x, 0, p.x - box.x1);
    const dy = Math.max(box.y0 - p.y, 0, p.y - box.y1);
    return Math.hypot(dx, dy);
  };
  // Quadrant caption zones (DOM pills hugging the four plot corners) — kept
  // tight so labels may run close past them without striking through.
  const captionBoxes: RrgLabelBox[] = [
    { x0: -0.02, y0: 0.955, x1: compact ? 0.22 : 0.15, y1: 1.03 },
    { x0: compact ? 0.78 : 0.85, y0: 0.955, x1: 1.02, y1: 1.03 },
    { x0: -0.02, y0: -0.03, x1: compact ? 0.22 : 0.15, y1: 0.07 },
    { x0: compact ? 0.78 : 0.85, y0: -0.03, x1: 1.02, y1: 0.07 },
  ];
  const marginX = compact ? 0.02 : 0.015;
  const marginY = compact ? 0.045 : 0.03;
  // Max pill-to-owner gap (normalized): the pill must hug its head.
  const anchorMaxGap = compact ? 0.08 : 0.05;
  const placedLabels: RrgLabelBox[] = [];
  const out = new Map<string, RrgLabelPlacement>();
  let rank = 0;
  for (const row of priority) {
    const point = pointOf(row);
    const text = rrgLabelText(row.name, compact);
    // Preferred side: away from the nearest neighbouring head (so the pill
    // sits on the far side of its owner from the crowd), unless an edge rule
    // applies. This is what makes the pill read as belonging to its head.
    const ownNorm = normPoints.get(row.id) ?? { x: 0.5, y: 0.5 };
    let nearestOther: { x: number; y: number } | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (const [otherId, otherNorm] of normPoints) {
      if (otherId === row.id) continue;
      const d = Math.hypot(otherNorm.x - ownNorm.x, otherNorm.y - ownNorm.y);
      if (d < nearestDist) {
        nearestDist = d;
        nearestOther = otherNorm;
      }
    }
    let preferred = preferredSide(point, rank, xDomain, yDomain);
    if (nearestOther && ownNorm.x > 0.08 && ownNorm.x < 0.92 && ownNorm.y > 0.08 && ownNorm.y < 0.92) {
      const dx = nearestOther.x - ownNorm.x;
      const dy = nearestOther.y - ownNorm.y;
      preferred = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "left" : "right") : dy > 0 ? "bottom" : "top";
    }
    rank += 1;
    const base: RrgLabelPlacement = {
      show: false,
      position: preferred,
      distance: 7,
      offset: [0, 0],
      text,
    };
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
        const candidate: RrgLabelPlacement = {
          ...base,
          position: side,
          offset: [dx, dy],
          distance: 7 + ladderIndex * 3,
        };
        const box = rrgLabelBox(point, candidate, xDomain, yDomain, compact);
        if (!boxInsidePlot(box)) continue;
        // Anchor rule: the pill must hug its own head, and that head must be
        // the nearest head to the pill — otherwise it reads as a neighbour's.
        const ownerGap = rectDistance(box, ownNorm);
        if (ownerGap > anchorMaxGap) continue;
        let anchored = true;
        for (const [otherId, otherNorm] of normPoints) {
          if (otherId === row.id) continue;
          if (rectDistance(box, otherNorm) <= ownerGap + 0.004) {
            anchored = false;
            break;
          }
        }
        if (!anchored) continue;
        if (placedLabels.some((other) => boxesOverlap(inflateBox(other, marginX, marginY), box))) continue;
        const coversOtherPoint = [...pointBoxes.entries()].some(
          ([key, obstacle]) => key !== row.id && boxesOverlap(obstacle, box),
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
      // The selected label always shows; clamp its offset into the plot.
      const refW = compact ? 340 : 640;
      const refH = compact ? 200 : 240;
      let [dx, dy] = base.offset;
      const rawBox = rrgLabelBox(point, base, xDomain, yDomain, compact);
      if (rawBox.x0 < 0.005) dx = Math.ceil(dx + (0.005 - rawBox.x0) * refW);
      else if (rawBox.x1 > 0.995) dx = Math.floor(dx - (rawBox.x1 - 0.995) * refW);
      if (rawBox.y0 < 0.005) dy = Math.floor(dy - (0.005 - rawBox.y0) * refH);
      else if (rawBox.y1 > 0.995) dy = Math.ceil(dy + (rawBox.y1 - 0.995) * refH);
      chosen = { ...base, offset: [dx, dy] };
      chosenBox = rrgLabelBox(point, chosen, xDomain, yDomain, compact);
    }
    if (chosen && chosenBox) {
      out.set(row.id, { ...chosen, show: true });
      placedLabels.push(chosenBox);
    } else {
      out.set(row.id, base);
    }
  }
  return out;
}

export interface RotationRrgProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  hiddenIds?: ReadonlySet<string> | readonly string[];
}

export interface BuildRotationRrgOptions {
  hiddenIds?: ReadonlySet<string> | readonly string[];
}

/**
 * Pure option builder so the RRG contract (data domain, all-heads labels,
 * tapered selected trail, quadrant tints, centre crosshair, tooltip) is
 * testable without a canvas. `compact` mirrors the 640px media query.
 */
export function buildRotationRrgOption(
  rows: RotationRow[],
  selectedId: string | null,
  compact = false,
  options: BuildRotationRrgOptions = {},
): Record<string, unknown> {
  const hidden = new Set(options.hiddenIds ?? []);
  const visibleRows = rows.filter((row) => !hidden.has(row.id));
  const effectiveSelectedId =
    visibleRows.find((row) => row.id === selectedId)?.id ?? visibleRows[0]?.id ?? null;

  const normalizedTrails = visibleRows.map((row) => normalizeRotationTrail(row));
  const selectedIndex = visibleRows.findIndex((row) => row.id === effectiveSelectedId);
  const selectedTrail = selectedIndex >= 0 ? normalizedTrails[selectedIndex] : [];
  // Domains cover visible heads AND the drawn (selected) tail, padded.
  const xDomain = rrgDomainOf([
    ...visibleRows.map((row) => row.rs_pct),
    ...selectedTrail.map((point) => point.rs),
  ]);
  const yDomain = rrgDomainOf([
    ...visibleRows.map((row) => row.mom_pct),
    ...selectedTrail.map((point) => point.momentum),
  ]);
  const display = jitteredDisplayPoints(visibleRows, xDomain, yDomain);
  const placements = rrgLabelPlacements(
    visibleRows,
    display,
    effectiveSelectedId,
    compact,
    xDomain,
    yDomain,
  );
  const pointOf = (row: RotationRow): RrgDisplayPoint =>
    display.get(row.id) ?? { rs: row.rs_pct, mom: row.mom_pct };
  const selectedDisplay = effectiveSelectedId
    ? display.get(effectiveSelectedId)
    : undefined;
  // Trail drawn to the (possibly jittered) displayed head.
  const drawnTrail: RotationTrailPoint[] = selectedTrail.map((point, index) =>
    index === selectedTrail.length - 1 && selectedDisplay
      ? { ...point, rs: selectedDisplay.rs, momentum: selectedDisplay.mom }
      : point,
  );

  const seriesData = visibleRows.map((row, rowIndex) => {
    const selected = row.id === effectiveSelectedId;
    const point = pointOf(row);
    const trail = selected ? normalizedTrails[rowIndex] : [];
    const trailDelta =
      selected && trail.length >= 2
        ? {
            dRs: row.rs_pct - trail[0].rs,
            dMom: row.mom_pct - trail[0].momentum,
            from: trail[0].period,
            to: trail[trail.length - 1].period,
          }
        : null;
    const placement = placements.get(row.id) ?? {
      show: true,
      position: "top" as RrgLabelPosition,
      distance: 7,
      offset: [0, 0] as [number, number],
      text: rrgLabelText(row.name, compact),
    };
    return {
      id: row.id,
      name: row.name,
      // Display coords (jittered in clusters); true values ride along below.
      value: [point.rs, point.mom],
      rs_pct: row.rs_pct,
      mom_pct: row.mom_pct,
      selected,
      trailDelta,
      members: row.members,
      quadrant: row.quadrant,
      category: row.category || row.kind,
      returns: row.returns,
      rs_1m: row.rs_1m,
      breadth: row.breadth,
      status: row.status,
      itemStyle: {
        color: QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED,
        borderColor: selected ? CREAM : SURFACE,
        borderWidth: selected ? 2 : 1.5,
        ...(selected
          ? {
              shadowBlur: 10,
              shadowColor: alpha(QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED, 0.75),
            }
          : {}),
      },
      label: {
        show: placement.show,
        position: placement.position,
        distance: placement.distance,
        offset: placement.offset,
        formatter: placement.text,
        color: TEXT,
        fontWeight: selected ? 700 : 500,
        fontSize: LABEL_FONT_SIZE,
        lineHeight: 15,
        backgroundColor: selected ? SURFACE_ALT : alpha(SURFACE, 0.78),
        padding: [1, 4],
        borderRadius: 2,
        borderColor: selected ? CREAM : "transparent",
        borderWidth: selected ? 1 : 0,
      },
    };
  });

  const tooltipFormatter = (params: { data?: Record<string, unknown> }): string => {
    const d = params.data;
    if (!d) return "";
    const rowHtml = ([label, value]: [string, string]) =>
      `<div style="display:flex;justify-content:space-between;gap:12px"><span style="opacity:.72">${label}</span><b>${value}</b></div>`;
    // Trail dots carry period+age; heads never do, so shape alone branches.
    if (
      typeof d.period === "string" &&
      typeof d.age === "number" &&
      Array.isArray(d.value)
    ) {
      const [rs, momentum] = d.value as [unknown, unknown];
      return [
        `<div style="font-weight:600">${escapeHtml(`Sector trail · ${d.period}`)}</div>`,
        `<div style="margin-top:4px">RS ${escapeHtml(Number(rs ?? 0).toFixed(1))} · Momentum ${escapeHtml(Number(momentum ?? 0).toFixed(1))}</div>`,
        `<div style="opacity:.72">head-${escapeHtml(d.age)}</div>`,
      ].join("");
    }
    const returns = (d.returns ?? {}) as Record<string, number | undefined>;
    const quadrantText =
      QUADRANT_LABELS[d.quadrant as RotationQuadrant] ??
      String(d.quadrant ?? "").toUpperCase();
    const valuePair = Array.isArray(d.value) ? (d.value as [unknown, unknown]) : null;
    const rsPct = Number(d.rs_pct ?? valuePair?.[0] ?? 0);
    const momPct = Number(d.mom_pct ?? valuePair?.[1] ?? 0);
    const topRowsHtml = [
      ["Quadrant", escapeHtml(quadrantText)],
      ["RS pct", rsPct.toFixed(1)],
      ["Momentum pct", momPct.toFixed(1)],
    ]
      .map((entry) => rowHtml(entry as [string, string]))
      .join("");
    let deltaHtml = "";
    const td = d.trailDelta as
      | { dRs?: unknown; dMom?: unknown; from?: unknown; to?: unknown }
      | null
      | undefined;
    if (
      td &&
      typeof td.dRs === "number" &&
      Number.isFinite(td.dRs) &&
      typeof td.dMom === "number" &&
      Number.isFinite(td.dMom) &&
      typeof td.from === "string" &&
      typeof td.to === "string"
    ) {
      const deltaText = `RS ${formatSigned1dp(td.dRs)} · Mom ${formatSigned1dp(td.dMom)} over ${td.from}→${td.to}`;
      deltaHtml = `<div style="margin-top:4px;opacity:.85">${escapeHtml(deltaText)}</div>`;
    }
    const rowsHtml = [
      ["1D", formatPercentage(returns["1D"], 2, true)],
      ["1W", formatPercentage(returns["1W"], 2, true)],
      ["1M", formatPercentage(returns["1M"], 2, true)],
      ["Breadth", `${Number(d.breadth ?? 0).toFixed(0)}%`],
      ["Status", String(d.status ?? "").toUpperCase()],
    ]
      .map((entry) => rowHtml(entry as [string, string]))
      .join("");
    return [
      `<div style="font-weight:600">${escapeHtml(String(d.name ?? ""))}</div>`,
      `<div style="margin-top:6px;min-width:148px">${topRowsHtml}${deltaHtml}${rowsHtml}</div>`,
    ].join("");
  };

  // Selected sector's trail only: smooth bucketed curve tapered by segment
  // age (recent strongest/widest) with weekly dots shrinking/fading with age.
  // No terminal arrowhead: rounds 7-11 proved ECharts path-symbol orientation
  // (rotation or precomputed polygon) renders dy-mirrored in this stack, and
  // direction already reads from the taper + dot shrink towards the head.
  const TRAIL_BUCKETS = {
    age1: { opacity: 0.95, width: 3 },
    "age2-3": { opacity: 0.65, width: 2.2 },
    "age4-6": { opacity: 0.42, width: 1.6 },
    age7plus: { opacity: 0.24, width: 1.2 },
  } as const;
  type TrailBucket = keyof typeof TRAIL_BUCKETS;
  const bucketOfAge = (age: number): TrailBucket =>
    age <= 1 ? "age1" : age <= 3 ? "age2-3" : age <= 6 ? "age4-6" : "age7plus";
  const trailDotOpacityOfAge = (age: number) => Math.max(0.35, 0.8 - (age - 1) * 0.06);
  const trailDotSizeOfAge = (age: number) => Math.max(3.5, 6 - (age - 1) * 0.35);

  const trailLineSeries: Record<string, unknown>[] = [];
  const trailDotData: Array<Record<string, unknown>> = [];
  if (selectedIndex >= 0 && drawnTrail.length >= 2) {
    const row = visibleRows[selectedIndex];
    const token = QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED;
    const points = drawnTrail;
    const segmentsByBucket = new Map<TrailBucket, number[]>();
    for (let i = 0; i < points.length - 1; i += 1) {
      const bucket = bucketOfAge(points.length - 1 - i);
      const segments = segmentsByBucket.get(bucket) ?? [];
      segments.push(i);
      segmentsByBucket.set(bucket, segments);
    }
    for (const [bucket, segmentIndexes] of segmentsByBucket) {
      const style = TRAIL_BUCKETS[bucket];
      const sortedSegments = [...segmentIndexes].sort((a, b) => a - b);
      const vertices = [
        points[sortedSegments[0]],
        ...sortedSegments.map((i) => points[i + 1]),
      ].map((point) => ({
        id: row.id,
        name: row.name,
        value: [point.rs, point.momentum] as [number, number],
      }));
      trailLineSeries.push({
        id: `${row.id}:trail:${bucket}`,
        name: `${row.name} trail`,
        type: "line",
        data: vertices,
        symbol: "none",
        smooth: true,
        connectNulls: false,
        clip: false,
        z: 2,
        tooltip: { show: false },
        lineStyle: { color: alpha(token, style.opacity), width: style.width },
      });
    }
    points.slice(0, -1).forEach((point, i) => {
      const age = points.length - 1 - i;
      trailDotData.push({
        id: row.id,
        name: row.name,
        period: point.period,
        age,
        value: [point.rs, point.momentum] as [number, number],
        symbolSize: trailDotSizeOfAge(age),
        itemStyle: {
          color: alpha(token, trailDotOpacityOfAge(age)),
          borderColor: alpha(SURFACE, 0.7),
          borderWidth: 1,
        },
      });
    });
  }
  const trailDotsSeries =
    trailDotData.length > 0
      ? {
          name: "Sector trail points",
          type: "scatter",
          data: trailDotData,
          symbolSize: (
            _value: unknown,
            params?: { data?: { symbolSize?: number; age?: number } },
          ) => {
            const datum = params?.data;
            return typeof datum?.symbolSize === "number"
              ? datum.symbolSize
              : trailDotSizeOfAge(datum?.age ?? 1);
          },
          clip: false,
          z: 3,
          label: { show: false },
        }
      : null;
  const quadrantArea = (
    name: string,
    token: string,
    from: [number, number],
    to: [number, number],
  ) => [
    { name, itemStyle: { color: safeTint(token, QUADRANT_TINT_ALPHA), borderColor: alpha(token, 0.35), borderWidth: 1 }, coord: from },
    { coord: to },
  ];

  return {
    animation: false,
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
      name: "RS percentile",
      nameLocation: "middle",
      nameGap: 26,
      nameTextStyle: { color: TEXT, fontSize: LABEL_FONT_SIZE, fontWeight: 600 },
      min: xDomain.lo,
      max: xDomain.hi,
      splitLine: {
        show: true,
        lineStyle: { color: alpha(TEXT_MUTED, 0.12), width: 1 },
      },
      axisLine: { lineStyle: { color: BORDER } },
      axisLabel: {
        color: TEXT_MUTED,
        fontFamily: MONO,
        fontSize: LABEL_FONT_SIZE,
        formatter: (value: number) => String(Math.round(value)),
      },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      name: "Momentum percentile",
      nameLocation: "middle",
      nameGap: 36,
      nameRotate: 90,
      nameTextStyle: { color: TEXT, fontSize: LABEL_FONT_SIZE, fontWeight: 600 },
      min: yDomain.lo,
      max: yDomain.hi,
      splitLine: {
        show: true,
        lineStyle: { color: alpha(TEXT_MUTED, 0.12), width: 1 },
      },
      axisLine: { lineStyle: { color: BORDER } },
      axisLabel: {
        color: TEXT_MUTED,
        fontFamily: MONO,
        fontSize: LABEL_FONT_SIZE,
        formatter: (value: number) => String(Math.round(value)),
      },
      axisTick: { show: false },
    },
    series: [
      ...trailLineSeries,
      ...(trailDotsSeries ? [trailDotsSeries] : []),
      {
        name: "Rotation groups",
        type: "scatter",
        data: seriesData,
        symbolSize: (_value: unknown, params?: { data?: { id?: string } }) =>
          params?.data?.id != null && params.data.id === effectiveSelectedId
            ? SELECTED_HEAD_SIZE
            : HEAD_SIZE,
        // Edge marks may extend into the reserved gutter, never outside the
        // chart box: GRID is wider than the largest dot radius.
        clip: false,
        z: 5,
        // Runtime backstop: if the normalized estimates missed a collision,
        // ECharts hides the lesser label instead of stacking illegibly.
        labelLayout: { hideOverlap: true },
        emphasis: {
          focus: "self",
          scale: 1.18,
          label: { show: true },
        },
        // ECharts markArea data is pairs of opposite corners; the
        // single-object {coord: [from, to]} form throws in its markArea
        // filter and the scatter never paints.
        markArea: {
          silent: true,
          label: { show: false },
          data: [
            quadrantArea("IMPROVING", ROTATION_IMPROVING, [xDomain.lo, 50], [50, yDomain.hi]),
            quadrantArea("LEADING", ROTATION_LEADING, [50, 50], [xDomain.hi, yDomain.hi]),
            quadrantArea("LAGGING", ROTATION_LAGGING, [xDomain.lo, yDomain.lo], [50, 50]),
            quadrantArea("WEAKENING", ROTATION_WEAKENING, [50, yDomain.lo], [xDomain.hi, 50]),
          ],
        },
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          lineStyle: { color: alpha(TEXT, 0.55), type: "dashed", width: 1.5 },
          data: [{ xAxis: 50 }, { yAxis: 50 }],
        },
      },
    ],
  };
}

const CORNER_LABELS: Array<{
  quadrant: RotationQuadrant;
  style: Record<string, string>;
}> = [
  { quadrant: "improving", style: { left: `${GRID.left + 8}px`, top: "8px" } },
  { quadrant: "leading", style: { right: `${GRID.right + 8}px`, top: "8px" } },
  { quadrant: "lagging", style: { left: `${GRID.left + 8}px`, bottom: `${GRID.bottom + 8}px` } },
  { quadrant: "weakening", style: { right: `${GRID.right + 8}px`, bottom: `${GRID.bottom + 8}px` } },
];

export function RotationRrg(props: RotationRrgProps) {
  const compact = useMediaQuery("(max-width: 640px)", undefined, { noSsr: true });
  const option = createMemo(() =>
    buildRotationRrgOption(props.rows, props.selectedId, compact(), {
      hiddenIds: props.hiddenIds,
    }),
  );

  const hiddenSet = createMemo(() => new Set(props.hiddenIds ?? []));
  const visibleRows = createMemo(() => props.rows.filter((row) => !hiddenSet().has(row.id)));
  const selectedRow = createMemo(
    () =>
      visibleRows().find((row) => row.id === props.selectedId) ??
      visibleRows()[0] ??
      null,
  );

  // ECharts lazy-loads: until its canvas has actually painted, the plot
  // shows an explicit loading skeleton instead of a blank black rectangle.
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
    if (visibleRows().length === 0) setChartPainted(false);
  });
  onCleanup(() => {
    chartObserver?.disconnect();
    chartResizeObserver?.disconnect();
    if (readyFrame) cancelAnimationFrame(readyFrame);
  });

  return (
    <Box
      data-testid="rotation-rrg"
      role="figure"
      aria-label={
        "Rotation map: RS percentile (horizontal) against momentum percentile (vertical), centred at the 50 benchmark. " +
        "Every group is labelled by name; the selected group's trail shows its recent path, strongest near the head. " +
        "Hover any point for its returns and breadth."
      }
      className="flex w-full max-w-full flex-col flex-1 h-full min-h-0 min-w-0 overflow-hidden"
    >
      <Box
        data-testid="rotation-rrg-plot"
        className="relative w-full min-h-[180px] min-w-0 flex-1 overflow-hidden p-2 pb-[4px] lg:min-h-0"
      >
        <Show
          when={visibleRows().length > 0}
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
            {CORNER_LABELS.map((corner) => (
              <span
                data-testid={`rotation-rrg-corner-${corner.quadrant}`}
                aria-hidden="true"
                class="pointer-events-none absolute z-10 inline-flex items-center gap-1.5 rounded-[3px] px-1.5 py-[2px] text-ui-micro font-bold tracking-[0.6px] text-fin-text"
                style={{
                  ...corner.style,
                  "background-color": alpha(SURFACE, 0.72),
                }}
              >
                <span
                  class="inline-block size-[7px] shrink-0 rounded-[1px]"
                  style={{ "background-color": QUADRANT_COLORS[corner.quadrant] }}
                />
                {QUADRANT_LABELS[corner.quadrant]}
              </span>
            ))}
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

      <Show when={selectedRow()}>
        {(row) => (
          <span class="sr-only" data-testid="rotation-rrg-selected">
            {`${row().name}, ${QUADRANT_LABELS[row().quadrant] ?? ""}`}
          </span>
        )}
      </Show>
    </Box>
  );
}

export default RotationRrg;
