/**
 * Honest view-model for the live-loop status strip (`GET /live/status`).
 *
 * Keeps the compact one-line badge and its tooltip detail in one pure place so
 * every state the backend exposes — disabled, seeding-paused (with reason and
 * time), stalled, stale, stopped, seeding, healthy — renders a distinct,
 * truthful line. Missing/unknown fields are never coerced to `0`.
 */
import type { LiveLoopStatus } from "@/state/chartPatterns";
import {
  formatAgeLong,
  formatNumberIN,
  formatTimeOnlyIst,
  parseUtcTimestampMs,
} from "@/utils/ui-helpers";

/** A loop silent past this window is treated as stopped/stale. */
export const LIVE_LOOP_STALE_MS = 120_000;

export type LiveLoopPhase = "disabled" | "paused" | "waiting";

export type LiveLoopState =
  | "disabled"
  | "paused"
  | "stopped"
  | "stalled"
  | "stale"
  | "seeding"
  | "healthy"
  | "starting";

export type LiveLoopTone = "muted" | "warning" | "primary" | "positive";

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

function validMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = parseUtcTimestampMs(value);
  return Number.isFinite(ms) ? ms : null;
}

function finiteNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function agoText(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? `${sec}s ago` : formatAgeLong(sec * 1000);
}

function istTimeText(iso: string | null | undefined): string | null {
  const ms = validMs(iso);
  if (ms == null) return null;
  return `${formatTimeOnlyIst(new Date(ms).toISOString())} IST`;
}

function seededProgress(
  status: LiveLoopStatus,
): { seeded: number; total: number; complete: boolean } | null {
  const seeded = finiteNumber(status.seeded_symbols);
  const total = finiteNumber(status.total_symbols);
  // The registry defaults total/counts to 0 before any seed/poll reports:
  // "0 / 0" is unknown coverage, not real progress.
  if (seeded == null || total == null || total <= 0 || seeded < 0) return null;
  return { seeded, total, complete: seeded >= total };
}

function queueDepth(status: LiveLoopStatus): number | null {
  const depth = finiteNumber(status.seed_queue_depth);
  return depth != null && depth > 0 ? depth : null;
}

function stallCount(status: LiveLoopStatus): number {
  const stalls = finiteNumber(status.stall_count);
  return stalls != null && stalls > 0 ? Math.floor(stalls) : 0;
}

function pauseTime(status: LiveLoopStatus): string | null {
  return istTimeText(status.seed_last_pass_at ?? status.updated_at ?? status.last_poll_at);
}

function seedQueueText(status: LiveLoopStatus): string | null {
  const depth = queueDepth(status);
  return depth == null ? null : `${formatNumberIN(depth)} queued`;
}

function detectionsText(
  status: LiveLoopStatus,
  pollMs: number | null,
  include: boolean,
): string | null {
  if (!include || pollMs == null) return null;
  const rate = finiteNumber(status.detections_per_min);
  if (rate == null) return null;
  // Defaults are 0.0 before the first poll; a zero rate without a completed
  // poll (or a positive cycle duration) is unknown, not a measured "0".
  const hasCompletedPoll =
    validMs(status.last_success_at) != null ||
    (finiteNumber(status.last_poll_duration_s) ?? 0) > 0;
  if (rate === 0 && !hasCompletedPoll) return null;
  return `${formatNumberIN(Math.round(rate))} det/min`;
}

function progressLineText(status: LiveLoopStatus, seeding: boolean): string | null {
  const progress = seededProgress(status);
  if (!progress) return null;
  const verb = seeding && !progress.complete ? "seeding" : "seeded";
  return `${verb} ${formatNumberIN(progress.seeded)}/${formatNumberIN(progress.total)}`;
}

export interface LiveLoopStatusView {
  state: LiveLoopState;
  phase: LiveLoopPhase;
  /** Compact one-line badge text. */
  text: string;
  /** Full status detail for the tooltip/title. */
  detail: string;
  tone: LiveLoopTone;
  textClass: string;
  dotClass: string;
}

const TONE_CLASSES: Record<LiveLoopTone, { text: string; dot: string }> = {
  muted: { text: "text-fin-text-muted", dot: "bg-fin-text-muted" },
  warning: { text: "text-fin-warning", dot: "bg-fin-warning" },
  primary: { text: "text-fin-text-muted", dot: "bg-fin-primary" },
  positive: { text: "text-fin-text-muted", dot: "bg-fin-positive" },
};

function buildView(status: LiveLoopStatus, nowMs: number): LiveLoopStatusView {
  const enabled = status.enabled;
  const reasonRaw = String(status.seed_pause_reason ?? "").trim();
  const pauseReason = reasonRaw ? (liveSeedReasonLabel(reasonRaw) ?? reasonRaw) : null;
  const pauseAt = pauseTime(status);
  const pollMs = validMs(status.last_poll_at);
  const successMs = validMs(status.last_success_at);
  const wsMs = validMs(status.ws_last_tick_at);
  const stalls = stallCount(status);
  const pollAgo = pollMs == null ? null : agoText(nowMs - pollMs);
  const successAgo = successMs == null ? null : agoText(nowMs - successMs);
  const wsAgo = wsMs == null ? null : agoText(nowMs - wsMs);
  const progress = seededProgress(status);
  const queueText = seedQueueText(status);

  let state: LiveLoopState;
  if (enabled === false) state = "disabled";
  else if (pauseReason) state = "paused";
  else if (pollMs != null && nowMs - pollMs > LIVE_LOOP_STALE_MS) state = "stopped";
  else if (stalls > 0) state = "stalled";
  else if (successMs != null && nowMs - successMs > LIVE_LOOP_STALE_MS) state = "stale";
  else if (pollMs == null && successMs == null) state = "starting";
  else if (progress && !progress.complete) state = "seeding";
  else state = "healthy";

  const phase: LiveLoopPhase =
    state === "disabled" ? "disabled" : state === "paused" ? "paused" : "waiting";
  const tone: LiveLoopTone =
    state === "disabled" || state === "starting"
      ? "muted"
      : state === "seeding"
        ? "primary"
        : state === "healthy"
          ? "positive"
          : "warning";

  const rate = detectionsText(
    status,
    pollMs,
    state === "healthy" || state === "seeding",
  );
  let text: string;
  if (state === "disabled") {
    text = "Live loop off";
  } else if (state === "paused") {
    text = [
      "Live loop paused",
      pauseReason,
      pauseAt,
      progressLineText(status, false),
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (state === "starting") {
    text = "Live loop starting…";
  } else if (state === "stopped") {
    text = [
      "Live loop stopped",
      pollAgo
        ? `last poll ${pollAgo}`
        : successAgo
          ? `last success ${successAgo}`
          : null,
      progressLineText(status, false),
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (state === "stalled") {
    text = [
      "Live loop stalled",
      `${formatNumberIN(stalls)} stall${stalls === 1 ? "" : "s"}`,
      successAgo ? `last success ${successAgo}` : "no successful poll yet",
      progressLineText(status, false),
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (state === "stale") {
    text = [
      "Live loop stale",
      successAgo ? `last success ${successAgo}` : null,
      progressLineText(status, false),
    ]
      .filter(Boolean)
      .join(" · ");
  } else {
    const seeding = state === "seeding";
    const tail = [
      pollAgo
        ? `poll ${pollAgo}`
        : successAgo
          ? `last success ${successAgo}`
          : null,
      progressLineText(status, seeding),
      rate,
    ]
      .filter(Boolean)
      .join(" · ");
    text = tail ? `Live loop: ${tail}` : "Live loop:";
  }

  const detailParts: string[] = [];
  if (state === "disabled") detailParts.push("Live loop off (PATTERN_LIVE_ENABLED=0)");
  else if (state === "paused") {
    detailParts.push("Live loop paused");
    if (pauseReason) detailParts.push(pauseReason);
    if (pauseAt) detailParts.push(pauseAt);
  } else if (state === "starting") detailParts.push("Live loop starting · no poll recorded yet");
  else if (state === "stopped") detailParts.push("Live loop stopped");
  else if (state === "stalled") detailParts.push("Live loop stalled");
  else if (state === "stale") detailParts.push("Live loop stale");
  else if (state === "seeding") detailParts.push("Live loop: seeding");
  else detailParts.push("Live loop healthy");

  if (state !== "paused" && state !== "disabled" && pauseReason) detailParts.push(pauseReason);
  if (progress) {
    detailParts.push(
      `${formatNumberIN(progress.seeded)}/${formatNumberIN(progress.total)} seeded`,
    );
  } else if (state === "paused" || state === "seeding" || state === "healthy") {
    detailParts.push("seed progress not reported yet");
  }
  if (queueText) detailParts.push(queueText);
  if (stalls > 0) detailParts.push(`${stalls} stall${stalls === 1 ? "" : "s"}`);
  if (successAgo) detailParts.push(`last success ${successAgo}`);
  else if (state === "paused" || state === "stalled" || state === "stale") {
    detailParts.push("no successful poll yet");
  }
  const detailRate = detectionsText(
    status,
    pollMs,
    state !== "disabled" && state !== "paused",
  );
  if (detailRate) detailParts.push(detailRate);
  if (wsAgo) detailParts.push(`last WS tick ${wsAgo}`);
  if (pollAgo) detailParts.push(`last poll ${pollAgo}`);

  const classes = TONE_CLASSES[tone];
  return {
    state,
    phase,
    text,
    detail: detailParts.filter(Boolean).join(" · "),
    tone,
    textClass: classes.text,
    dotClass: classes.dot,
  };
}

/** Full status view for the strip (null when the status fetch has no snapshot). */
export function liveLoopStatusView(
  status: LiveLoopStatus | null | undefined,
  nowMs: number = Date.now(),
): LiveLoopStatusView | null {
  if (!status) return null;
  return buildView(status, nowMs);
}

/** Compact live-loop health line; "" hides the badge (no status yet). */
export function formatLiveStatusText(
  status: LiveLoopStatus | null,
  nowMs: number = Date.now(),
): string {
  return liveLoopStatusView(status, nowMs)?.text ?? "";
}

/** Full status detail for the tooltip; "" when no status yet. */
export function formatLiveStatusDetail(
  status: LiveLoopStatus | null,
  nowMs: number = Date.now(),
): string {
  return liveLoopStatusView(status, nowMs)?.detail ?? "";
}
