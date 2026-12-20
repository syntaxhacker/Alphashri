import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Box, Divider, Text } from "@/ui";
import { cn } from "@/ui/cn";
import { IconChevronDown } from "@/ui/icons";
import type { JobDTO, PatternSummary } from "@/types/chartPatterns";
import { fetchLiveStatus, isLiveUniverse, type LiveLoopStatus } from "@/state/chartPatterns";
import { formatAgeLong, formatNumberIN, parseUtcTimestampMs } from "@/utils/ui-helpers";
import { formatIstDateStamp } from "./datetime";
import { usePatternsNarrow } from "./narrowLayout";

export interface ScanStatsProps {
  summary: PatternSummary | null;
  job?: JobDTO | null;
  onSelect?: (kind: "confirmed" | "bullish" | "bearish") => void;
  /**
   * Current universe as a raw id or display label (or an accessor for it).
   * Only the live pseudo-universe swaps the Scanned cell for Seeded counts;
   * absent means non-live, so existing callers keep the Scanned stat.
   */
  universe?: string | (() => string | null | undefined) | null;
}

interface StatCell {
  key: "scanned" | "confirmed" | "bull_bear";
  label: string;
  value: string;
  tone?: string;
  /** Unit / action spelled out for the tooltip (the strip has no room for it). */
  hint: string;
}

interface ScanStatsModel {
  cells: StatCell[];
  dataThrough: string;
  dataThroughIsIst: boolean;
  lastScan: string;
}

function num(value: number | null | undefined): string {
  return value == null ? "—" : formatNumberIN(value);
}

function relativeAge(iso: string | null | undefined): string {
  if (!iso) return "—";
  // Naive scan stamps are UTC (DB `Column(DateTime)`), not local/IST wall time.
  const ts = parseUtcTimestampMs(iso);
  if (Number.isNaN(ts)) return "—";
  return formatAgeLong(Date.now() - ts);
}

function resolveUniverse(value: ScanStatsProps["universe"]): string | null | undefined {
  return typeof value === "function" ? value() : value;
}

/**
 * Three decision counters plus one muted freshness line.
 *
 * `In view` / `Patterns` were two equal counters fed by the same displayed-row
 * count, and they could disagree with the results toolbar's "Showing X of Y"
 * and the per-TF matrix headers. The active surface's own headers are the one
 * source of truth for rows, so the strip keeps only scan scope and the two
 * filterable counts, and labels what each number means via `hint`/`title`.
 */
function buildModel(
  summary: PatternSummary | null,
  job?: JobDTO | null,
  seeded: string | null = null,
): ScanStatsModel {
  const activeJob =
    job && (job.status === "queued" || job.status === "running") ? job : null;
  const scanned =
    activeJob && activeJob.total
      ? `${num(activeJob.done ?? 0)} / ${num(activeJob.total)}`
      : num(summary?.scanned);
  const lastScan = activeJob
    ? activeJob.status === "queued"
      ? activeJob.queue_position != null
        ? `queued #${formatNumberIN(activeJob.queue_position)}`
        : "queued"
      : "running…"
    : relativeAge(summary?.last_scan_at);
  const dataThroughRaw = activeJob?.data_through ?? summary?.data_through;
  // Canonical IST date for parseable stamps; backend display strings
  // (e.g. a "(delayed)" suffix) pass through unchanged.
  const dataThrough = dataThroughRaw ? formatIstDateStamp(dataThroughRaw) : "—";
  const dataThroughIsIst = dataThroughRaw != null && dataThrough !== dataThroughRaw;
  return {
    cells: [
      // Live scope: summary.scanned is distinct hit symbols, so the Seeded
      // cell (live-loop coverage) replaces it once the status lands.
      {
        key: "scanned",
        label: seeded ? "Seeded" : "Scanned",
        value: seeded ?? scanned,
        hint: seeded
          ? "Seeded symbols / universe symbols (live loop coverage)"
          : "Symbols scanned in this universe",
      },
      {
        key: "confirmed",
        label: "Confirmed",
        value: num(summary?.confirmed),
        tone: "success",
        hint: "Confirmed pattern rows",
      },
      {
        key: "bull_bear",
        label: "Bull / Bear",
        value: `${num(summary?.bullish)} / ${num(summary?.bearish)}`,
        tone: "primary",
        hint: "Bullish / bearish pattern rows",
      },
    ],
    dataThrough,
    dataThroughIsIst,
    lastScan,
  };
}

export function ScanStats(props: ScanStatsProps) {
  const narrow = usePatternsNarrow();
  // `relativeAge` derives from `Date.now()`, so without a tick it freezes until
  // the next store update. Re-render every 60s to keep "x min ago" fresh.
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 60_000);
    onCleanup(() => window.clearInterval(id));
  });

  // Live-loop seeded coverage, polled only in live scope (mirrors the
  // UniverseBar badge): any failure clears the signal so the cell falls
  // back to the Scanned stat below.
  const liveScope = () => isLiveUniverse(resolveUniverse(props.universe));
  const [liveStatus, setLiveStatus] = createSignal<LiveLoopStatus | null>(null);
  createEffect(() => {
    if (!liveScope()) {
      setLiveStatus(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const status = await fetchLiveStatus();
        if (!cancelled) setLiveStatus(status);
      } catch {
        if (!cancelled) setLiveStatus(null);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    onCleanup(() => {
      cancelled = true;
      window.clearInterval(timer);
    });
  });
  const seededValue = (): string | null => {
    if (!liveScope()) return null;
    const status = liveStatus();
    if (!status || status.seeded_symbols == null || status.total_symbols == null) return null;
    return `${num(status.seeded_symbols)} / ${num(status.total_symbols)}`;
  };

  const model = createMemo(() => {
    // Subscribe to the minute tick so `relativeAge` recomputes from Date.now().
    tick();
    return buildModel(props.summary, props.job, seededValue());
  });
  // Only Confirmed is a single button cell; Bull/Bear is two inline buttons
  // inside a plain container, so it must not get the cell-level affordance.
  const cellClickable = (key: StatCell["key"]): boolean =>
    !!props.onSelect && key === "confirmed";

  return (
    <Box
      data-testid="patterns-stats"
      className={cn(
        "flex min-w-0 items-center gap-0",
        // Wrapping keeps the freshness line legible on a phone instead of
        // parking it past the end of a clipped strip.
        narrow() ? "h-auto flex-wrap gap-x-3 gap-y-1 py-1" : "h-[30px] overflow-x-auto",
      )}
    >
      <For each={model().cells}>
        {(cell, index) => (
          <Box className="flex shrink-0 items-baseline">
            <Show when={index() > 0 && !narrow()}>
              <Divider orientation="vertical" style={{ height: "12px" }} className="mx-2 self-center" />
            </Show>
            <Box
              component={cell.key === "confirmed" && props.onSelect ? "button" : "div"}
              type={cell.key === "confirmed" && props.onSelect ? "button" : undefined}
              data-testid={`patterns-stat-${cell.key}`}
              title={
                cell.key === "confirmed" && props.onSelect
                  ? "Filter results: confirmed pattern rows"
                  : cell.hint
              }
              onClick={
                cell.key === "confirmed" && props.onSelect
                  ? () => props.onSelect?.("confirmed")
                  : undefined
              }
              // Clickable stat cells are one micro line tall; at narrow widths
              // they get the 24px touch floor (desktop strip unchanged).
              className={cn(
                "flex items-baseline gap-1 whitespace-nowrap leading-none",
                narrow() && cellClickable(cell.key) ? "min-h-6 items-center" : undefined,
                cellClickable(cell.key)
                  ? "cursor-pointer appearance-none rounded-[4px] border border-fin-border bg-transparent px-[3px] font-[inherit] text-inherit transition-colors hover:border-fin-primary hover:bg-fin-surface-alt"
                  : undefined,
              )}
            >
              <Text c="dimmed" fw={700} className="text-ui-micro tracking-wide uppercase">
                {cell.label}
              </Text>
              <Text
                fw={700}
                c={cell.tone ?? "default"}
                className="font-mono tabular-nums text-ui-micro text-right"
              >
                <Show when={cell.key === "bull_bear" && props.onSelect} fallback={cell.value}>
                  <>
                    <button
                      type="button"
                      data-testid="patterns-stat-bullish"
                      title="Filter results: bullish patterns"
                      aria-label={`${num(props.summary?.bullish)} bullish — filter to bullish patterns`}
                      className={cn(
                        "underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-fin-primary",
                        narrow() ? "inline-flex min-h-6 min-w-6 items-center justify-center" : undefined,
                      )}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onSelect?.("bullish");
                      }}
                    >
                      {num(props.summary?.bullish)}
                    </button>
                    {" / "}
                    <button
                      type="button"
                      data-testid="patterns-stat-bearish"
                      title="Filter results: bearish patterns"
                      aria-label={`${num(props.summary?.bearish)} bearish — filter to bearish patterns`}
                      className={cn(
                        "underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-fin-primary",
                        narrow() ? "inline-flex min-h-6 min-w-6 items-center justify-center" : undefined,
                      )}
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onSelect?.("bearish");
                      }}
                    >
                      {num(props.summary?.bearish)}
                    </button>
                  </>
                </Show>
              </Text>
              <Show when={cell.key === "confirmed" && props.onSelect}>
                <IconChevronDown size={12} className="self-center opacity-60" aria-hidden="true" />
              </Show>
            </Box>
          </Box>
        )}
      </For>
      <Show when={!narrow()}>
        <Divider orientation="vertical" style={{ height: "12px" }} className="mx-2 self-center" />
      </Show>
      <Box
        data-testid="patterns-stat-meta"
        className="flex shrink-0 items-baseline gap-1 whitespace-nowrap"
        title="Last candle date is IST; last scan is relative to now"
      >
        <Text c="dimmed" className="text-ui-micro">
          Last candle{" "}
          <span data-testid="patterns-stat-data_through" className="font-mono tabular-nums">
            {model().dataThrough}
            {model().dataThroughIsIst ? " IST" : ""}
          </span>
        </Text>
        <Text c="dimmed" aria-hidden="true" className="text-ui-micro">
          ·
        </Text>
        <Text c="dimmed" className="text-ui-micro">
          Last scan{" "}
          <span data-testid="patterns-stat-last_scan" className="font-mono tabular-nums">
            {model().lastScan}
          </span>
        </Text>
      </Box>
    </Box>
  );
}
