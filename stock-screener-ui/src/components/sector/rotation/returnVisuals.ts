import { alpha, NEGATIVE, POSITIVE, SURFACE, TEXT_MUTED } from "@/ui/palette";
import { withAlpha } from "@/utils/color";
import { compositeOver, pickTextColor } from "@/utils/contrast";
import { formatSectorPercentage as formatPercentage } from "../sectorUtils";
import { ROTATION_QUADRANT_COLORS_BOARD, ROTATION_QUADRANT_ORDER } from "../rotationStatus";
import type { RotationPeriod, RotationQuadrant, RotationRow } from "@/types/rotation";
import { returnRamp } from "../history/visuals/chartPalette";

// Canonical period list lives in types/rotation (audit #10); re-exported
// here so existing `from "./returnVisuals"` importers keep working.
export { ROTATION_PERIODS } from "@/types/rotation";

/** A missing or non-finite return must sort last, never read as a flat 0. */
export function finiteReturn(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface ReturnHeat {
  fill: string;
  ink: string;
}

const HEAT_SCALE = 12;
const HEAT_MAX_TINT = 0.24;

/** Signed heat tint; the ink is picked against the composited fill, not the raw token. */
export function returnHeat(value: number | null | undefined): ReturnHeat {
  const safe = finiteReturn(value);
  if (safe === null) return { fill: "transparent", ink: TEXT_MUTED };
  // Zero keeps the former positive-tint-at-alpha-0 presentation.
  if (safe === 0) {
    return {
      fill: withAlpha(POSITIVE, 0),
      ink: pickTextColor(compositeOver(POSITIVE, SURFACE, 0)),
    };
  }
  const ramp = returnRamp(safe, HEAT_SCALE);
  // finiteReturn guarantees finite non-zero here, so ramp is non-null.
  const intensity = ramp!.t * HEAT_MAX_TINT;
  const tint = ramp!.negative ? NEGATIVE : POSITIVE;
  return {
    fill: withAlpha(tint, intensity),
    ink: pickTextColor(compositeOver(tint, SURFACE, intensity)),
  };
}

/**
 * Compact heat-cell label. Three-digit returns drop the decimal so a 7.2px
 * monospace advance still fits the 45px column at 390.
 */
export function formatHeatReturn(value: number | null | undefined): string {
  const safe = finiteReturn(value);
  if (safe === null) return "—";
  return formatPercentage(safe, Math.abs(safe) >= 100 ? 0 : 1, true);
}

/**
 * Signed return label with a unit. Zero is neutral: "0.0%", never "+0.0%".
 */
export function formatReturn(value: number | null | undefined, precision = 1): string {
  const safe = finiteReturn(value);
  if (safe === null) return "—";
  return formatPercentage(safe, precision, safe !== 0);
}

export type ReturnTone = "success" | "error" | "dimmed";

/** Zero and missing returns are neutral ink, never the green "positive" tone. */
export function returnTone(value: number | null | undefined): ReturnTone {
  const safe = finiteReturn(value);
  if (safe === null || safe === 0) return "dimmed";
  return safe > 0 ? "success" : "error";
}

export interface SignedBarScale {
  negative: boolean;
  zero: boolean;
  /** Percentage points of the full track (0–50), measured from the centre. */
  width: number;
}

export function signedBarScale(
  value: number | null | undefined,
  maxAbs: number,
): SignedBarScale {
  const safe = finiteReturn(value) ?? 0;
  const bound = Math.max(1e-9, Math.abs(finiteReturn(maxAbs) ?? 0));
  return {
    negative: safe < 0,
    zero: safe === 0,
    width: Math.max(0, Math.min(1, Math.abs(safe) / bound)) * 50,
  };
}

/** Stable descending sort; rows without a finite value sink to the bottom in input order. */
export function sortRowsByPeriod(
  rows: RotationRow[],
  period: RotationPeriod,
): RotationRow[] {
  return rows
    .map((row, index) => ({ row, index, value: finiteReturn(row.returns[period]) }))
    .sort((a, b) => {
      const av = a.value ?? Number.NEGATIVE_INFINITY;
      const bv = b.value ?? Number.NEGATIVE_INFINITY;
      return bv - av || a.index - b.index;
    })
    .map((entry) => entry.row);
}

export interface QuadrantChipColors {
  fill: string;
  ink: string;
}

/**
 * Filled quadrant chip at alpha 0.18. The ink stays the contrast-picked
 * off-white, not the raw token: token ink on its own 0.18 tint fails 4.5:1
 * for leading/improving/lagging.
 */
export function quadrantChipColors(quadrant: RotationQuadrant): QuadrantChipColors {
  const token = ROTATION_QUADRANT_COLORS_BOARD[quadrant] ?? TEXT_MUTED;
  return {
    fill: alpha(token, 0.18),
    ink: pickTextColor(compositeOver(token, SURFACE, 0.18)),
  };
}

/** Euclidean distance from the RRG centre (50, 50); non-finite sinks last. */
export function distanceFromCentre(row: RotationRow): number {
  const drs = finiteReturn(row.rs_pct);
  const dmom = finiteReturn(row.mom_pct);
  if (drs === null || dmom === null) return Number.NEGATIVE_INFINITY;
  return Math.hypot(drs - 50, dmom - 50);
}

export interface QuadrantGroup {
  quadrant: RotationQuadrant;
  rows: RotationRow[];
}

/**
 * Quadrant-grouped board order: Leading→Improving→Weakening→Lagging, within a
 * group by Euclidean distance from the RRG centre descending —
 * sqrt((rs_pct−50)² + (mom_pct−50)²) — so a row further from the benchmark
 * crosshair in combined RS/momentum terms leads its quadrant. Ties break by
 * name, then input order. Rows with a non-finite percentile (distance
 * −Infinity) sort last within their group, consistent with the board's other
 * nulls-last rules; the comparator compares explicitly rather than subtracting
 * distances so two −Infinity rows reach the name tiebreak instead of NaN.
 */
export function groupRowsByQuadrant(rows: RotationRow[]): QuadrantGroup[] {
  return ROTATION_QUADRANT_ORDER.map((quadrant) => ({
    quadrant,
    rows: rows
      .map((row, index) => ({ row, index }))
      .filter((entry) => entry.row.quadrant === quadrant)
      .sort((a, b) => {
        const da = distanceFromCentre(a.row);
        const db = distanceFromCentre(b.row);
        const aFinite = Number.isFinite(da);
        const bFinite = Number.isFinite(db);
        if (aFinite && bFinite && da !== db) return db - da;
        if (aFinite !== bFinite) return aFinite ? -1 : 1;
        return a.row.name.localeCompare(b.row.name) || a.index - b.index;
      })
      .map((entry) => entry.row),
  })).filter((group) => group.rows.length > 0);
}

/**
 * Cleaned trail for board Heading/Travel: finite in-range points, deduped by
 * period (last wins), ascending, capped at the last 12, head pinned to the row.
 */
export function normalizedBoardTrail(row: RotationRow) {
  const raw = Array.isArray(row.trail) ? row.trail : [];
  const byPeriod = new Map<string, { period: string; rs: number; momentum: number }>();
  for (const point of raw) {
    if (!point || typeof point.period !== "string" || point.period.length === 0) continue;
    if (!Number.isFinite(point.rs) || !Number.isFinite(point.momentum)) continue;
    if (point.rs < 0 || point.rs > 100 || point.momentum < 0 || point.momentum > 100) continue;
    byPeriod.set(point.period, { period: point.period, rs: point.rs, momentum: point.momentum });
  }
  const sorted = [...byPeriod.values()].sort((a, b) =>
    a.period < b.period ? -1 : a.period > b.period ? 1 : 0,
  );
  const sliced = sorted.slice(-12);
  if (sliced.length > 0 && Number.isFinite(row.rs_pct) && Number.isFinite(row.mom_pct)) {
    const last = sliced[sliced.length - 1];
    sliced[sliced.length - 1] = { ...last, rs: row.rs_pct, momentum: row.mom_pct };
  }
  return sliced;
}

const HEADING_GLYPHS = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"] as const;

export interface TrailHeading {
  glyph: string;
  /** Degrees clockwise from momentum-up (north). */
  angleDeg: number;
  dRs: number;
  dMom: number;
}

/** Compass glyph from the trail's last segment; null without ≥2 valid points. */
export function trailHeadingOf(row: RotationRow): TrailHeading | null {
  const trail = normalizedBoardTrail(row);
  if (trail.length < 2) return null;
  const prev = trail[trail.length - 2];
  const head = trail[trail.length - 1];
  const dRs = head.rs - prev.rs;
  const dMom = head.momentum - prev.momentum;
  if (Math.hypot(dRs, dMom) < 1e-9) {
    return { glyph: "●", angleDeg: 0, dRs, dMom };
  }
  const angleDeg = ((Math.atan2(dRs, dMom) * 180) / Math.PI + 360) % 360;
  const glyph = HEADING_GLYPHS[Math.round(angleDeg / 45) % 8];
  return { glyph, angleDeg, dRs, dMom };
}

/** Total path length travelled along the cleaned trail; 0 without ≥2 points. */
export function trailTravelOf(row: RotationRow): number {
  const trail = normalizedBoardTrail(row);
  if (trail.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < trail.length; i += 1) {
    total += Math.hypot(trail[i].rs - trail[i - 1].rs, trail[i].momentum - trail[i - 1].momentum);
  }
  return total;
}

export type BoardSortKey = "group" | "delta" | "return" | "rs" | "mom";
export type BoardSortDirection = "asc" | "desc";

export interface BoardSort {
  key: BoardSortKey;
  direction: BoardSortDirection;
}

function boardSortValue(row: RotationRow, key: BoardSortKey, period: RotationPeriod): number | null {
  switch (key) {
    case "delta":
      return finiteReturn(row.rank_delta);
    case "return":
      return finiteReturn(row.returns[period]);
    case "rs":
      return finiteReturn(row.rs_pct);
    case "mom":
      return finiteReturn(row.mom_pct);
    case "group":
      return null;
  }
}

/**
 * Board multi-key sort for an explicit column sort. `null` resolves to
 * selected-period return descending for legacy callers; the board itself uses
 * quadrant grouping as its null (unsorted) state. Ties break by name
 * ascending; non-finite values sort last in both directions.
 */
export function sortRowsForBoard(
  rows: RotationRow[],
  period: RotationPeriod,
  sort: BoardSort | null,
): RotationRow[] {
  const effective = sort ?? { key: "return", direction: "desc" };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (effective.key === "group") {
        const byName = a.row.name.localeCompare(b.row.name);
        if (byName !== 0) return effective.direction === "asc" ? byName : -byName;
        return a.index - b.index;
      }
      const av = boardSortValue(a.row, effective.key, period);
      const bv = boardSortValue(b.row, effective.key, period);
      if (av === null && bv === null) {
        return a.row.name.localeCompare(b.row.name) || a.index - b.index;
      }
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return effective.direction === "desc" ? bv - av : av - bv;
      return a.row.name.localeCompare(b.row.name) || a.index - b.index;
    })
    .map((entry) => entry.row);
}
