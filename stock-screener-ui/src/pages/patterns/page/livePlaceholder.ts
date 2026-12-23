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

export type LiveLoopPhase = "disabled" | "paused" | "waiting";

/** Human label for the backend `seed_pause_reason` values. */
const SEED_REASON_LABELS: Record<string, string> = {
  api_budget_reserve: "API budget reserve reached",
  live_seed_reserve: "Seeding throttled to protect the API budget",
  api_budget_exhausted: "API budget exhausted",
};

export function liveSeedReasonLabel(reason: string | null | undefined): string | null {
  const raw = String(reason ?? "").trim();
  if (!raw) return null;
  return SEED_REASON_LABELS[raw] ?? raw.replace(/_/g, " ");
}

/**
 * Coarse live-loop state. Anything without a seed pause reason is "waiting"
 * (the placeholder only renders with zero rows, so a healthy loop is still
 * waiting for its first hit); `enabled === false` is off, not slow.
 */
export function liveLoopPhase(status: LiveLoopStatus | null | undefined): LiveLoopPhase {
  if (!status) return "waiting";
  if (status.enabled === false) return "disabled";
  if (String(status.seed_pause_reason ?? "").trim()) return "paused";
  return "waiting";
}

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
