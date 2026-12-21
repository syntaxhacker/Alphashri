import {
  POSITIVE,
  NEGATIVE,
  WARNING,
  INDICATOR_BLUE_A,
  ROTATION_COOLING,
  ROTATION_HEATING,
  ROTATION_IMPROVING,
  ROTATION_LAGGING,
  ROTATION_LEADING,
  ROTATION_WEAKENING,
  TEXT_MUTED,
} from "@/ui/palette";
import type { RotationKind, RotationQuadrant, RotationStatus } from "@/types/rotation";

export { RotationStatus };

export const ROTATION_STATUS_LABELS: Record<RotationStatus, { short: string; long: string }> = {
  booming: { short: "BOOM", long: "BOOMING" },
  heating: { short: "HEAT", long: "HEATING" },
  cooling: { short: "COOL", long: "COOLING" },
  dumping: { short: "DUMP", long: "DUMPING" },
  neutral: { short: "FLAT", long: "FLAT" },
};

export const ROTATION_STATUS_TONE: Record<RotationStatus, "positive" | "warning" | "info" | "negative" | "muted"> = {
  booming: "positive",
  heating: "warning",
  cooling: "info",
  dumping: "negative",
  neutral: "muted",
};

export const ROTATION_STATUS_COLORS_BOARD: Record<RotationStatus, string> = {
  booming: "var(--color-fin-positive)",
  heating: ROTATION_HEATING,
  cooling: ROTATION_COOLING,
  dumping: "var(--color-fin-negative)",
  neutral: TEXT_MUTED,
};

export const ROTATION_STATUS_COLORS_PANEL: Record<RotationStatus, string> = {
  booming: POSITIVE,
  heating: WARNING,
  cooling: INDICATOR_BLUE_A,
  dumping: NEGATIVE,
  neutral: TEXT_MUTED,
};

/** Board grouping order (Direction A): strongest quadrant first. */
export const ROTATION_QUADRANT_ORDER: RotationQuadrant[] = [
  "leading",
  "improving",
  "weakening",
  "lagging",
];

export const ROTATION_QUADRANT_LABELS: Record<RotationQuadrant, string> = {
  leading: "LEADING",
  improving: "IMPROVING",
  weakening: "WEAKENING",
  lagging: "LAGGING",
};

/** Sentence-case quadrant name for prose (tooltips, detail subtitles). */
export function rotationQuadrantTitle(quadrant: RotationQuadrant): string {
  const label = ROTATION_QUADRANT_LABELS[quadrant];
  return label.charAt(0) + label.slice(1).toLowerCase();
}

/** Singular kind name for prose; the selector keeps the plural options. */
export function rotationKindTitle(kind: RotationKind): string {
  return kind === "theme" ? "Theme" : kind === "industry" ? "Industry" : "Sector";
}

export const ROTATION_QUADRANT_COLORS_BOARD: Record<RotationQuadrant, string> = {
  leading: ROTATION_LEADING,
  improving: ROTATION_IMPROVING,
  weakening: ROTATION_WEAKENING,
  lagging: ROTATION_LAGGING,
};

export const ROTATION_QUADRANT_COLORS = ROTATION_QUADRANT_COLORS_BOARD;