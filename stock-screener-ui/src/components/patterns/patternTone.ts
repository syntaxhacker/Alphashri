import { QUALITY_INFO, STATUS_INFO } from "@/config/patternCatalog";
import {
  CHART_MUTED,
  CHART_SCALE_DIVERGING,
  INFO,
  NEUTRAL,
  NEGATIVE,
  PATTERN_FAILED,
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

/**
 * Chart inks for tones come from the unified blue/white family. The diverging
 * scale's endpoints carry direction (deep blue = down, light blue = up) and its
 * middle stops carry intensity; none of these values appear in
 * `PATTERN_LINE_COLORS`, unlike CHART_PRIMARY / CHART_SECONDARY, so a status ink
 * can never be mistaken for a pattern series line.
 */
const CHART_DOWN = CHART_SCALE_DIVERGING[0]!;
const CHART_MID = CHART_SCALE_DIVERGING[4]!;
const CHART_SOFT = CHART_SCALE_DIVERGING[6]!;
const CHART_UP = CHART_SCALE_DIVERGING[8]!;

const STATUS_CHART_COLOR: Record<string, string> = {
  confirmed: CHART_UP,
  forming: CHART_SOFT,
  // The one red: an invalidated pattern is the exception, not a direction.
  failed: PATTERN_FAILED,
  marginal: CHART_MID,
};

const QUALITY_BADGE_TONE: Record<string, BadgeTone> = {
  textbook: "success",
  strong: "primary",
  fair: "info",
  marginal: "warning",
};

export function statusLabel(status: string | null | undefined): string {
  const key = String(status ?? "").toLowerCase();
  return (
    STATUS_INFO[key as keyof typeof STATUS_INFO]?.label ??
    (key ? key.charAt(0).toUpperCase() + key.slice(1) : "Unknown")
  );
}

export function statusBadgeTone(status: string | null | undefined): BadgeTone {
  const key = String(status ?? "").toLowerCase();
  return STATUS_INFO[key as keyof typeof STATUS_INFO]?.tone ?? "default";
}

export function statusChartColor(status: string | null | undefined): string {
  return STATUS_CHART_COLOR[String(status ?? "").toLowerCase()] ?? CHART_MUTED;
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
  if (value == null || !Number.isFinite(value)) return CHART_MUTED;
  return value >= 0 ? CHART_UP : CHART_DOWN;
}

export function changeTextTone(value: number | null | undefined): TextTone {
  if (value == null || !Number.isFinite(value)) return "dimmed";
  return value >= 0 ? "success" : "error";
}

/**
 * Badge/chip ink, despite the name: matrix chips consume this for their
 * border, not a chart series. Kept on the semantic inks (green/red/muted) so
 * badge meaning does not change; the label text still carries the direction.
 */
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

/**
 * Status-pill / badge ink, not chart ink. Left on the semantic colours so a
 * "warning" pill keeps meaning; reported rather than remapped to the blue
 * chart family.
 */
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

/**
 * Map the display-status tone onto the shared Badge/BadgeTone vocabulary.
 * Status pills and matrix chip washes use this; direction glyphs keep their
 * own direction tone — status is never painted from direction and vice versa.
 */
export function displayToneToBadgeTone(tone: DisplayTone | null | undefined): BadgeTone {
  switch (tone) {
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "error":
      return "error";
    case "info":
      return "info";
    default:
      return "default";
  }
}
