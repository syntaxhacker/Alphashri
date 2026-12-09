import { QUALITY_INFO } from "@/config/patternCatalog";
import {
  INFO,
  NEUTRAL,
  NEGATIVE,
  PATTERN_CONFIRMED,
  PATTERN_FAILED,
  PATTERN_FORMING,
  PATTERN_MARGINAL,
  POSITIVE,
  TEXT_MUTED,
  WARNING,
} from "@/ui/palette";
import type { DisplayTone } from "./patternDisplayStatus";

export type BadgeTone = "success" | "info" | "error" | "warning" | "primary" | "default";
export type TextTone = "success" | "error" | "dimmed";
export type DirectionTone = TextTone;

export interface DirectionInfo {
  glyph: string;
  tone: DirectionTone;
  label: string;
}

const STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  forming: "Forming",
  failed: "Failed",
  marginal: "Marginal",
};

const STATUS_BADGE_TONE: Record<string, BadgeTone> = {
  confirmed: "success",
  forming: "info",
  failed: "error",
  marginal: "warning",
};

const STATUS_CHART_COLOR: Record<string, string> = {
  confirmed: PATTERN_CONFIRMED,
  forming: PATTERN_FORMING,
  failed: PATTERN_FAILED,
  marginal: PATTERN_MARGINAL,
};

const QUALITY_BADGE_TONE: Record<string, BadgeTone> = {
  textbook: "success",
  strong: "primary",
  fair: "info",
  marginal: "warning",
};

export function statusLabel(status: string | null | undefined): string {
  const key = String(status ?? "").toLowerCase();
  return STATUS_LABELS[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : "Unknown");
}

/** Display-status labels arrive UPPERCASE ("ARMED"); sentence-case them for pills. */
export function titleCase(label: string): string {
  return label.charAt(0) + label.slice(1).toLowerCase();
}

export function statusBadgeTone(status: string | null | undefined): BadgeTone {
  return STATUS_BADGE_TONE[String(status ?? "").toLowerCase()] ?? "default";
}

export function statusChartColor(status: string | null | undefined): string {
  return STATUS_CHART_COLOR[String(status ?? "").toLowerCase()] ?? TEXT_MUTED;
}

export function qualityBadgeTone(quality: string | null | undefined): BadgeTone {
  return QUALITY_BADGE_TONE[String(quality ?? "").toLowerCase()] ?? "default";
}

/**
 * One quality display policy for every surface: a known tier prints its
 * catalogue label; missing/unknown quality prints "—" — never "Unknown" and
 * never a capitalised raw value that looks like a tier.
 */
export function qualityInfo(
  quality: string | null | undefined,
): (typeof QUALITY_INFO)[keyof typeof QUALITY_INFO] | undefined {
  const key = String(quality ?? "").toLowerCase();
  return QUALITY_INFO[key as keyof typeof QUALITY_INFO];
}

export function qualityLabel(
  quality: string | null | undefined,
  fallback = "—",
): string {
  return qualityInfo(quality)?.label ?? fallback;
}

export function changeChartColor(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return TEXT_MUTED;
  return value >= 0 ? PATTERN_CONFIRMED : PATTERN_FAILED;
}

export function changeTextTone(value: number | null | undefined): TextTone {
  if (value == null || !Number.isFinite(value)) return "dimmed";
  return value >= 0 ? "success" : "error";
}

export function textToneChartColor(tone: string | null | undefined): string {
  switch (String(tone ?? "").toLowerCase()) {
    case "success":
      return POSITIVE;
    case "error":
      return NEGATIVE;
    default:
      return TEXT_MUTED;
  }
}

/**
 * Compact direction marker for dense surfaces. Mirrors the matrix/list mapping
 * (▲ bullish / ▼ bearish / ◆ neutral) so every view uses one vocabulary.
 * Empty/unrecognised directions are "Unknown", not a fabricated "Neutral".
 */
export function directionGlyph(direction: string | null | undefined): DirectionInfo {
  const key = String(direction ?? "").toLowerCase();
  if (key === "bullish") return { glyph: "▲", tone: "success", label: "Bullish" };
  if (key === "bearish") return { glyph: "▼", tone: "error", label: "Bearish" };
  if (key === "neutral") return { glyph: "◆", tone: "dimmed", label: "Neutral" };
  return { glyph: "◆", tone: "dimmed", label: "Unknown" };
}

const DISPLAY_TONE_COLOR: Record<DisplayTone, string> = {
  success: POSITIVE,
  warning: WARNING,
  error: NEGATIVE,
  info: INFO,
  neutral: NEUTRAL,
};

export function displayToneColor(tone: DisplayTone): string {
  return DISPLAY_TONE_COLOR[tone] ?? NEUTRAL;
}
