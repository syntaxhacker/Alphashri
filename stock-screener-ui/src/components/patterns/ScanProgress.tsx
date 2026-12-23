import { createMemo, Show } from "solid-js";
import { Badge, Box, Button, Progress, Text, Tooltip } from "@/ui";
import type { JobDTO, ScanProvenance } from "@/types/chartPatterns";
import { formatAgeLong, formatNumberIN, parseUtcTimestampMs } from "@/utils/ui-helpers";
import { formatIstDateStamp } from "./datetime";
import { universeLabelUpper } from "./universeLabels";

/**
 * Fixed height of the banner variant (p-2 padding + border + one text line).
 * ResultsSurface reserves exactly this while a scan is active, so the banner
 * mounting when the first hits paint never pushes the results down.
 */
export const SCAN_PROGRESS_BANNER_HEIGHT_PX = 34;

export interface ScanProgressProps {
  job: JobDTO | null;
  scanning: boolean;
  universe?: string;
  timeframe?: string;
  variant?: "block" | "banner" | "inline";
}

function comboLabel(universe?: string, timeframe?: string): string {
  const id = universe ?? "";
  const u = universeLabelUpper(id);
  const t = timeframe ?? "";
  return [u, t].filter(Boolean).join(" · ");
}

function etaLabel(job: JobDTO | null): string | null {
  if (!job || !job.started_at || job.done <= 0 || job.total <= 0) return null;
  // Job stamps are naive UTC from the DB, not local/IST wall time.
  const started = parseUtcTimestampMs(job.started_at);
  if (Number.isNaN(started)) return null;
  const elapsed = Date.now() - started;
  const perItem = elapsed / job.done;
  const remaining = Math.max(0, job.total - job.done);
  const ms = perItem * remaining;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `~${s}s left`;
  return `~${Math.round(s / 60)} min left`;
}

export function formatReusedAge(job: JobDTO, now: number = Date.now()): string | null {
  const direct = job.reused_age_sec;
  const fromDirect =
    direct != null && Number.isFinite(direct) && direct >= 0 ? Math.round(direct) : null;
  const stamp = job.reused_finished_at ?? job.finished_at ?? null;
  let totalSec = fromDirect;
  if (totalSec == null && stamp) {
    const ts = parseUtcTimestampMs(stamp);
    if (!Number.isNaN(ts)) totalSec = Math.max(0, Math.round((now - ts) / 1000));
  }
  if (totalSec == null) return null;
  if (totalSec < 60) return `${totalSec}s ago`;
  return formatAgeLong(totalSec * 1000);
}

/** Fresh-vs-cached classification of a finished scan job. */
export type ScanCacheKind = "fresh" | "reused" | "mixed";

export interface ScanCacheState {
  kind: ScanCacheKind;
  /** Cache-hit share 0..100 (`mixed` only, null otherwise). */
  pct: number | null;
  age: string | null;
}

/**
 * Pure classification of a job's cache state. Defensive: `provenance` may be
 * absent (older backend) — a non-reused job without provenance reads as
 * fresh, and a `reused` flag (or `provenance.scan_reused`) always wins.
 */
export function getScanCacheState(job: JobDTO): ScanCacheState {
  const prov: ScanProvenance | null = job.provenance ?? null;
  if (job.reused === true || prov?.scan_reused === true) {
    return { kind: "reused", pct: null, age: formatReusedAge(job) };
  }
  const cached = prov?.candles_cached ?? 0;
  const fetched = prov?.candles_fetched ?? 0;
  if (cached > 0 && cached + fetched > 0) {
    return { kind: "mixed", pct: Math.round((cached / (cached + fetched)) * 100), age: null };
  }
  return { kind: "fresh", pct: null, age: null };
}

/** Tooltip layer lines for the cache chip (scan → candles → prefilter → detector → data). */
export function scanCacheDetails(job: JobDTO, cache: ScanCacheState): string[] {
  const prov: ScanProvenance | null = job.provenance ?? null;
  const lines: string[] = [];
  if (cache.kind === "reused") {
    lines.push(`Scan reused: yes${cache.age ? ` (${cache.age})` : ""} — data unchanged`);
  } else {
    lines.push("Scan reused: no — freshly computed");
  }
  const dataThroughLabel = (value: string | null | undefined) =>
    value ? formatIstDateStamp(value) : "n/a";
  if (prov) {
    lines.push(
      `Candle cache: ${formatNumberIN(prov.candles_cached)} cached / ${formatNumberIN(prov.candles_fetched)} fetched`,
    );
    lines.push(
      `Prefilter dropped: ${prov.prefilter_dropped != null ? formatNumberIN(prov.prefilter_dropped) : "n/a"}`,
    );
    lines.push(`Detector v${prov.detector_version}`);
    lines.push(`Data as of ${dataThroughLabel(prov.data_through ?? job.data_through)}`);
  } else {
    lines.push(`Data as of ${dataThroughLabel(job.data_through)}`);
  }
  return lines;
}

export interface ScanCacheChipProps {
  job: JobDTO | null;
  onForceRefresh?: () => void;
  /**
   * A scan is already being scheduled or running. The chip disables its
   * Force refresh action so a rapid second click cannot queue another scan;
   * the handler re-checks it because a programmatic click can bypass the
   * disabled attribute.
   */
  scanInFlight?: boolean;
}

/**
 * Compact fresh-vs-cached status chip for the scan toolbar. Always renders
 * when a job is present so the state is visible in every case:
 * green `Fresh` (fully computed), amber `Cached · {age}` (scan reused), or
 * grey `Cache {pct}%` (partially candle-cached). A tooltip lists the layers.
 * Keeps the `patterns-scan-reused` testid on the reused chip so the reuse
 * contract (and its Force refresh action) keeps working.
 */
export function ScanCacheChip(props: ScanCacheChipProps) {
  const cache = createMemo(() => (props.job ? getScanCacheState(props.job) : null));
  const label = createMemo(() => {
    const state = cache();
    if (!state) return "";
    if (state.kind === "reused") return state.age ? `Cached · ${state.age}` : "Cached";
    if (state.kind === "mixed" && state.pct != null) return `Cache ${state.pct}%`;
    return "Fresh";
  });
  const color = createMemo(() => {
    const kind = cache()?.kind;
    return kind === "reused" ? "warning" : kind === "mixed" ? "default" : "success";
  });
  const summary = createMemo(() => {
    const job = props.job;
    const state = cache();
    // One accessible string: the wrapper surfaces a string title as its aria-label, so the layers stay queryable without hovering.
    return job && state ? scanCacheDetails(job, state).join(" · ") : "";
  });
  return (
    <Show when={cache()}>
      {(state) => (
        <Box data-testid="patterns-scan-status" className="flex min-w-0 items-center gap-2">
          <Tooltip position="bottom" withArrow multiline label={summary()}>
            <Badge
              size="xs"
              color={color()}
              data-testid={state().kind === "reused" ? "patterns-scan-reused" : "patterns-scan-fresh"}
            >
              {label()}
            </Badge>
          </Tooltip>
          {state().kind === "reused" && props.onForceRefresh ? (
            <Button
              size="xs"
              variant="outline"
              disabled={props.scanInFlight}
              onClick={() => {
                if (props.scanInFlight) return;
                props.onForceRefresh?.();
              }}
              data-testid="patterns-scan-reused-force"
            >
              Force refresh
            </Button>
          ) : null}
        </Box>
      )}
    </Show>
  );
}

function LiveScanSummary(props: { text: string }) {
  return (
    <span
      class="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="patterns-scan-progress-live"
    >
      {props.text}
    </span>
  );
}

export function ScanProgress(props: ScanProgressProps) {
  const status = createMemo(() => props.job?.status ?? null);
  const queued = createMemo(() => status() === "queued" || (!props.scanning && status() === "queued"));
  const running = createMemo(() => props.scanning || status() === "running");
  const total = createMemo(() => props.job?.total ?? 0);
  const done = createMemo(() => props.job?.done ?? 0);
  const pct = createMemo(() => (total() > 0 ? Math.min(100, Math.round((done() / total()) * 100)) : 0));
  const combo = createMemo(() => comboLabel(props.universe, props.timeframe));
  const position = createMemo(() => props.job?.queue_position ?? null);
  const countText = createMemo(() =>
    total() > 0 ? `${formatNumberIN(done())} / ${formatNumberIN(total())} stocks` : "starting…",
  );
  const eta = createMemo(() => etaLabel(props.job));
  // One spoken summary for every variant. The progressbar keeps its label but
  // never becomes the live region itself (that would announce every tick of a
  // value that is already described here).
  const liveText = createMemo(() => {
    if (queued() && !running()) {
      return `Queued${combo() ? ` — ${combo()}` : ""}${
        position() != null ? ` (position ${formatNumberIN(position()!)})` : ""
      }`;
    }
    const progress =
      total() > 0
        ? `${formatNumberIN(done())} of ${formatNumberIN(total())} stocks, ${pct()}%`
        : "starting";
    return `Scanning${combo() ? ` ${combo()}` : ""} · ${progress}${eta() ? ` · ${eta()}` : ""}`;
  });

  if (!running() && !queued()) return null;

  if (queued() && !running()) {
    // The banner slot in ResultsSurface reserves exactly
    // SCAN_PROGRESS_BANNER_HEIGHT_PX, so a queued scan there must render the
    // compact one-line banner too; the tall centered block would push the
    // results down the moment a scan is queued (and pull them back up when it
    // starts running).
    if (props.variant === "banner") {
      return (
        <Box
          data-testid="patterns-scan-progress"
          className="flex min-w-0 items-center gap-4 rounded-fin border border-fin-border bg-fin-surface p-2"
          style={{ height: `${SCAN_PROGRESS_BANNER_HEIGHT_PX}px` }}
        >
          <LiveScanSummary text={liveText()} />
          <Text size="xs" fw={700} style={{ "white-space": "nowrap" }}>
            Queued{combo() ? ` ${combo()}` : ""}
            {position() != null ? ` (position ${formatNumberIN(position()!)})` : ""}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            Waiting for a free scan slot…
          </Text>
        </Box>
      );
    }
    return (
      <Box
        data-testid="patterns-scan-progress"
        className="mx-auto flex max-w-[460px] flex-col items-center gap-2"
      >
        <LiveScanSummary text={liveText()} />
        <Text size="sm" fw={600}>
          Queued{combo() ? ` — ${combo()}` : ""}
          {position() != null ? ` (position ${formatNumberIN(position()!)})` : ""}
        </Text>
        <Text size="xs" c="dimmed">
          Waiting for a free scan slot…
        </Text>
      </Box>
    );
  }

  if (props.variant === "banner") {
    return (
      <Box
        data-testid="patterns-scan-progress"
        className="flex min-w-0 items-center gap-4 rounded-fin border border-fin-border bg-fin-surface p-2"
        style={{ height: `${SCAN_PROGRESS_BANNER_HEIGHT_PX}px` }}
      >
        <LiveScanSummary text={liveText()} />
        <Text size="xs" fw={700} style={{ "white-space": "nowrap" }}>
          Scanning{combo() ? ` ${combo()}` : ""}…
        </Text>
        <Box className="min-w-[120px] flex-1">
          <Progress value={pct()} size="sm" color="primary" aria-label="pattern scan progress" />
        </Box>
        <Text size="xs" c="dimmed" style={{ "white-space": "nowrap" }} data-testid="patterns-scan-progress-count">
          {total() > 0
            ? `${formatNumberIN(done())}/${formatNumberIN(total())} stocks · ${pct()}%`
            : "starting…"}
          {eta() ? ` · ${eta()}` : ""}
        </Text>
      </Box>
    );
  }

  if (props.variant === "inline") {
    return (
      <Box data-testid="patterns-scan-progress" className="flex min-w-[180px] flex-col gap-1">
        <LiveScanSummary text={liveText()} />
        <Text size="xs" c="dimmed" truncate>
          Scanning{combo() ? ` ${combo()}` : ""} · {countText()}
          {eta() ? ` · ${eta()}` : ""}
        </Text>
        <Progress value={pct()} size="sm" color="primary" aria-label="pattern scan progress" />
      </Box>
    );
  }

  return (
    <Box
      data-testid="patterns-scan-progress"
      className="mx-auto flex w-full max-w-[520px] flex-col items-center gap-3 rounded-fin border border-fin-border bg-fin-surface px-6 py-4"
    >
      <LiveScanSummary text={liveText()} />
      <Text size="sm" fw={700}>
        Scanning{combo() ? ` ${combo()}` : ""}…
      </Text>
      <Box className="w-full">
        <Progress
          value={pct()}
          size="lg"
          color="primary"
          aria-label="pattern scan progress"
          data-testid="patterns-scan-progress-bar"
        />
      </Box>
      <Box className="flex w-full justify-between gap-4">
        <Text size="sm" fw={600} data-testid="patterns-scan-progress-count">
          {total() > 0
            ? `${formatNumberIN(done())} / ${formatNumberIN(total())} stocks`
            : "Starting…"}
        </Text>
        <Text size="xs" c="dimmed">
          {total() > 0 ? `${pct()}%` : ""}
          {eta() ? ` · ${eta()}` : ""}
        </Text>
      </Box>
      <Text size="xs" c="dimmed" ta="center">
        Results appear as each stock finishes. You can keep this tab open.
      </Text>
    </Box>
  );
}
