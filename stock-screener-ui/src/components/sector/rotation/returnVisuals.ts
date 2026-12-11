import { alpha, NEGATIVE, POSITIVE, SURFACE, TEXT_MUTED } from "@/ui/palette";
import { withAlpha } from "@/utils/color";
import { compositeOver, pickTextColor } from "@/utils/contrast";
import { formatSectorPercentage as formatPercentage } from "../sectorUtils";
import { ROTATION_QUADRANT_COLORS_BOARD } from "../rotationStatus";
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

/** Filled quadrant chip: the ink is picked against the composited tint, not the raw token. */
export function quadrantChipColors(quadrant: RotationQuadrant): QuadrantChipColors {
  const token = ROTATION_QUADRANT_COLORS_BOARD[quadrant] ?? TEXT_MUTED;
  return {
    fill: alpha(token, 0.15),
    ink: pickTextColor(compositeOver(token, SURFACE, 0.15)),
  };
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
 * Board multi-key sort. `null` is the default: selected-period return
 * descending. Ties break by name ascending; non-finite values sort last in
 * both directions.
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
