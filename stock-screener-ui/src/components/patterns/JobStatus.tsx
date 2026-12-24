import { createMemo } from "solid-js";
import { Box, Progress, Text } from "@/ui";
import type { JobDTO } from "@/types/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import { formatIstDateStamp } from "./datetime";
import { isUpstoxCredentialFailure, UPSTOX_CONNECT_HINT } from "./PatternsErrorCopy";

export interface JobStatusProps {
  job: JobDTO | null;
  queuePosition: number | null;
  scanning: boolean;
}

function failureNote(job: JobDTO): string {
  const bits: string[] = [];
  if (job.failed > 0) bits.push(`${formatNumberIN(job.failed)} failed`);
  if (job.skipped > 0) bits.push(`${formatNumberIN(job.skipped)} skipped`);
  return bits.length > 0 ? ` (${bits.join(", ")})` : "";
}

/**
 * Optional next-step hint for a failed scan. Keyed by the backend's stable
 * `error_code`; the code itself is never shown, and an unknown code falls
 * back to the generic retry hint only when the backend marks it retryable.
 */
const ERROR_HINTS: Record<string, string> = {
  market_data_unavailable: "Check the market data feed, then retry.",
  universe_unavailable: "Check the symbol list, then retry.",
  hit_persist_failed: "Results may be missing from the last scan. Retry.",
  hit_cleanup_failed: "Partial results were discarded; contact support if it recurs.",
  supersede_failed: "Stale results may still appear. Retry the scan.",
  scan_failed: "Retry in a few minutes.",
};

function failureHint(job: JobDTO): string {
  const hint = job.error_code ? ERROR_HINTS[job.error_code] : undefined;
  if (hint) return hint;
  return job.retryable ? "Retry in a few minutes." : "";
}

/**
 * Live scan progress / bounded-queue position. Always renders the
 * `patterns-job-status` contract testid, even when idle.
 */
export function JobStatus(props: JobStatusProps) {
  const view = createMemo(() => {
    const job = props.job;
    const status = job?.status ?? null;
    const isQueued = props.scanning ? false : status === "queued";
    const isRunning = props.scanning || status === "running";
    const position = props.queuePosition ?? job?.queue_position ?? null;

    let message = "Idle — no scan running";
    let hint = "";
    if (isQueued) {
      message = position != null ? `Queued — position ${formatNumberIN(position)}` : "Queued";
    } else if (isRunning) {
      const total = job?.total ?? 0;
      const done = job?.done ?? 0;
      message = total > 0 ? `Scanning ${formatNumberIN(done)}/${formatNumberIN(total)}${job ? failureNote(job) : ""}` : "Scanning…";
    } else if (status === "completed") {
      const base = job?.data_through
        ? `Last scan complete · through ${formatIstDateStamp(job.data_through)}`
        : "Last scan complete";
      // A reused scan finished without re-detecting: say so inline. The full
      // `patterns-scan-reused` notice lives next to Force refresh (PatternsPage)
      // and in ScanProgress, so this stays a text suffix (no duplicate testid).
      message = job?.reused ? `${base} · reused (data unchanged)` : base;
    } else if (status === "failed") {
      // PatternsErrorCopy is the single console surface for failure details.
      // A credential outage takes fixed copy plus an actionable hint; other
      // failures keep the backend's short prose and an optional code hint.
      if (isUpstoxCredentialFailure(job?.error, job?.error_code)) {
        message = "Upstox isn't connected.";
        hint = UPSTOX_CONNECT_HINT;
      } else {
        message = job?.error?.trim() || "Scan failed";
        if (job) hint = failureHint(job);
      }
    } else if (status === "cancelled") {
      message = "Scan cancelled";
    }

    const showBar = Boolean(isRunning && job && job.total > 0);
    const pct =
      isRunning && job && job.total > 0
        ? Math.min(100, Math.round((job.done / job.total) * 100))
        : 0;
    return { message, hint, showBar, pct };
  });

  const announce = () => {
    // Another surface already speaks in these states, so a second polite
    // status would repeat it:
    // - scanning/queued: ScanProgress owns its own live region;
    // - failed: the error alert (role=alert) owns the announcement.
    // The visible text stays in every case; only the live role is dropped.
    if (props.scanning) return false;
    const status = props.job?.status;
    return status !== "queued" && status !== "running" && status !== "failed";
  };

  return (
    <Box data-testid="patterns-job-status" className="flex min-w-[200px] max-w-[320px] flex-col gap-1">
      <Box
        role={announce() ? "status" : undefined}
        aria-live={announce() ? "polite" : undefined}
        aria-atomic={announce() ? "true" : undefined}
        className="flex flex-col gap-0.5"
      >
        <Text size="xs" c="dimmed" truncate>
          {view().message}
        </Text>
        {view().hint ? (
          <Text size="xs" c="dimmed" truncate data-testid="patterns-job-status-hint">
            {view().hint}
          </Text>
        ) : null}
      </Box>
      {view().showBar ? (
        <Progress value={view().pct} size="sm" color="primary" aria-label="pattern scan progress" />
      ) : null}
    </Box>
  );
}
