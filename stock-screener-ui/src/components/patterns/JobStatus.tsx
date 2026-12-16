import { createMemo } from "solid-js";
import { Box, Progress, Text } from "@/ui";
import type { JobDTO } from "@/types/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import { formatIstDateStamp } from "./datetime";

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
      // Raw job errors are backend exception text; keep the same no-leak
      // policy as PatternsErrorCopy (diagnostics stay in the console/log).
      if (job?.error) console.error("[patterns] scan failed:", job.error);
      message = "Scan failed";
    } else if (status === "cancelled") {
      message = "Scan cancelled";
    }

    const showBar = Boolean(isRunning && job && job.total > 0);
    const pct =
      isRunning && job && job.total > 0
        ? Math.min(100, Math.round((job.done / job.total) * 100))
        : 0;
    return { message, showBar, pct };
  });

  return (
    <Box data-testid="patterns-job-status" className="flex min-w-[200px] max-w-[320px] flex-col gap-1">
      <Box role="status" aria-live="polite" aria-atomic="true">
        <Text size="xs" c="dimmed" truncate>
          {view().message}
        </Text>
      </Box>
      {view().showBar ? (
        <Progress value={view().pct} size="sm" color="primary" aria-label="pattern scan progress" />
      ) : null}
    </Box>
  );
}
