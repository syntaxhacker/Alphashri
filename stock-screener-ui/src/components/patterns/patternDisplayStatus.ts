/**
 * Formats the backend `display_status` for the pattern-hit status pill.
 *
 * The backend owns the setup classification (`armed|breakout|extended|invalid`
 * or null for non-base / no-close hits); this helper only maps that string to
 * a pill label/tone/tooltip. It never derives a status from price, trigger
 * levels, or pattern geometry. When `display_status` is null/absent the FE
 * falls back to the raw DB status label/tone.
 */

import { STATUS_INFO } from "@/config/patternCatalog";
import type { PatternHitDTO } from "@/types/chartPatterns";

export type DisplayTone = "success" | "warning" | "error" | "info" | "neutral";

export interface DisplayStatus {
  label: string;
  tone: DisplayTone;
  tooltip: string;
}

const SETUP_DISPLAY: Record<string, { label: string; tone: DisplayTone; tooltip: string }> = {
  // `armed` reads "FORMED · WAITING", not the backend word: the base is
  // already formed and only the trigger is outstanding, unlike a raw
  // `forming` hit whose shape is still developing (pill "FORMING").
  armed: {
    label: "FORMED · WAITING",
    tone: "info",
    tooltip: "Inside the base, below the trigger",
  },
  breakout: {
    label: "BREAKOUT",
    tone: "success",
    tooltip: "Closed above the trigger",
  },
  extended: {
    label: "EXTENDED",
    tone: "warning",
    tooltip: "More than 5% above the breakout trigger — the move is already in progress",
  },
  invalid: {
    label: "INVALID",
    tone: "error",
    tooltip: "Below the base — the setup is broken",
  },
};

function rawStatusFallback(rawStatus: string): DisplayStatus {
  const key = String(rawStatus ?? "").toLowerCase();
  const info = STATUS_INFO[key as keyof typeof STATUS_INFO];
  return {
    label: info?.label.toUpperCase() ?? (key.toUpperCase() || "UNKNOWN"),
    tone: info?.tone ?? "neutral",
    tooltip: info?.description ?? "Unknown status",
  };
}

export function patternDisplayStatus(args: {
  displayStatus?: string | null; // hit.display_status (backend-owned)
  rawStatus: string; // hit.status
}): DisplayStatus {
  const { displayStatus, rawStatus } = args;
  const key = String(displayStatus ?? "").trim().toLowerCase();
  if (!key) return rawStatusFallback(rawStatus);

  const setup = SETUP_DISPLAY[key];
  if (setup) {
    return {
      label: setup.label,
      tone: setup.tone,
      tooltip: setup.tooltip,
    };
  }

  const info = STATUS_INFO[key as keyof typeof STATUS_INFO];
  if (info) {
    return {
      label: info.label.toUpperCase(),
      tone: info.tone,
      tooltip: info.description,
    };
  }

  return {
    label: key.toUpperCase(),
    tone: "neutral",
    tooltip: "Unknown status",
  };
}

export function displayStatusForHit(
  hit: Pick<PatternHitDTO, "display_status" | "status">,
): DisplayStatus {
  return patternDisplayStatus({
    displayStatus: hit.display_status ?? null,
    rawStatus: hit.status,
  });
}
