/**
 * Copy for the Live Intraday placeholder.
 *
 * The live pane used to say "Waiting for live hits" forever even when seeding
 * was paused by the API budget reserve -- a dead feature that looked patient.
 * These helpers turn the `/live/status` snapshot into an honest state:
 * disabled, paused/throttled (with the reason) or waiting, plus whether the
 * read-only stored-hits fallback should be offered.
 */
import type { LiveLoopStatus } from "@/state/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import {
  liveLoopPhase,
  liveSeedReasonLabel,
  type LiveLoopPhase,
} from "@/components/patterns/liveLoopStatus";

export { liveLoopPhase, liveSeedReasonLabel };
export type { LiveLoopPhase };

/** True while live is not producing and the stored-hits fallback applies. */
export function liveFallbackActive(status: LiveLoopStatus | null | undefined): boolean {
  const phase = liveLoopPhase(status);
  return phase === "paused" || phase === "disabled";
}

export interface LivePlaceholderCopy {
  headline: string;
  detail: string;
  /** Backend pause reason (null while waiting/running). */
  reason: string | null;
}

function seededCounts(status: LiveLoopStatus | null | undefined): string | null {
  const seeded = status?.seeded_symbols;
  const total = status?.total_symbols;
  if (seeded == null || total == null) return null;
  return `${formatNumberIN(seeded)} / ${formatNumberIN(total)} symbols seeded`;
}

export interface LivePausedChip {
  headline: string;
  reason: string;
  detail: string;
}

/**
 * Compact paused/disabled loop summary for the live pane's reason chip while
 * rows are painted. Null while waiting/healthy (nothing to flag).
 */
export function livePausedChip(
  status: LiveLoopStatus | null | undefined,
): LivePausedChip | null {
  const phase = liveLoopPhase(status);
  if (phase === "waiting") return null;
  const copy = livePlaceholderCopy(status);
  const reason =
    copy.reason === "disabled"
      ? "disabled on this server"
      : (liveSeedReasonLabel(copy.reason) ?? copy.detail);
  return { headline: copy.headline, reason, detail: copy.detail };
}

export function livePlaceholderCopy(
  status: LiveLoopStatus | null | undefined,
): LivePlaceholderCopy {
  const phase = liveLoopPhase(status);
  const reason = phase === "paused" ? String(status?.seed_pause_reason) : null;
  if (phase === "disabled") {
    return {
      headline: "Live Intraday is off",
      detail: "The live pattern loop is disabled on this server (PATTERN_LIVE_ENABLED=0).",
      reason: "disabled",
    };
  }
  if (phase === "paused") {
    const label = liveSeedReasonLabel(reason);
    const counts = seededCounts(status);
    const headline =
      reason === "live_seed_reserve"
        ? "Live seeding is throttled"
        : reason === "api_budget_reserve"
          ? "Live seeding is waiting for API budget"
          : "Live seeding paused";
    return {
      headline,
      detail: [label, counts].filter(Boolean).join(" · "),
      reason,
    };
  }
  return {
    headline: "Waiting for live hits",
    detail: "Live Intraday updates automatically during market hours.",
    reason: null,
  };
}
