import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Box, Divider, Text } from "@/ui";
import { cn } from "@/ui/cn";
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
  key: "scanned" | "patterns" | "in_view" | "confirmed" | "bull_bear" | "data_through" | "last_scan";
  label: string;
  value: string;
  tone?: string;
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

function buildCells(
  summary: PatternSummary | null,
  job?: JobDTO | null,
  seeded: string | null = null,
): StatCell[] {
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
  const dataThrough = activeJob?.data_through ?? summary?.data_through;
  return [
    // Live scope: summary.scanned is distinct hit symbols, so the Seeded
    // cell (live-loop coverage) replaces it once the status lands.
    { key: "scanned", label: seeded ? "Seeded" : "Scanned", value: seeded ?? scanned },
    { key: "patterns", label: "Patterns", value: num(summary?.patterns) },
    { key: "in_view", label: "In view", value: num(summary?.in_view) },
    { key: "confirmed", label: "Confirmed", value: num(summary?.confirmed), tone: "success" },
    {
      key: "bull_bear",
      label: "Bull / Bear",
      value: `${num(summary?.bullish)} / ${num(summary?.bearish)}`,
      tone: "primary",
    },
    {
      key: "data_through",
      label: "Last candle",
      // Canonical IST date for parseable stamps; backend display strings
      // (e.g. a "(delayed)" suffix) pass through unchanged.
      value: dataThrough ? formatIstDateStamp(dataThrough) : "—",
    },
    { key: "last_scan", label: "Last scan", value: lastScan },
  ];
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

  const cells = createMemo(() => {
    // Subscribe to the minute tick so `relativeAge` recomputes from Date.now().
    tick();
    return buildCells(props.summary, props.job, seededValue());
  });
  const clickable = (key: StatCell["key"]): boolean =>
    !!props.onSelect && (key === "confirmed" || key === "bull_bear");

  return (
    <Box
      data-testid="patterns-stats"
      className={cn(
        "flex min-w-0 items-center gap-0",
        // Wrapping keeps the as-of/last-candle stats legible on a phone instead
        // of parking them past the end of a clipped strip.
        narrow() ? "h-auto flex-wrap gap-x-3 gap-y-1 py-1" : "h-[30px] overflow-x-auto",
      )}
    >
      <For each={cells()}>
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
                cell.key === "confirmed"
                  ? "Click to filter: confirmed only"
                  : undefined
              }
              onClick={
                cell.key === "confirmed" && props.onSelect
                  ? () => props.onSelect?.("confirmed")
                  : undefined
              }
              // Clickable stat cells are ~11px tall at text-ui-micro; at narrow
              // widths they get the 24px touch floor (desktop strip unchanged).
              className={cn(
                "flex items-baseline gap-1 whitespace-nowrap leading-none",
                narrow() && clickable(cell.key) ? "min-h-6 items-center" : undefined,
                clickable(cell.key)
                  ? "cursor-pointer appearance-none rounded-[4px] border-0 bg-transparent px-[2px] font-[inherit] text-inherit transition-colors hover:bg-fin-surface-alt"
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
                      aria-label={`${num(props.summary?.bullish)} bullish — filter to bullish patterns`}
                      className={cn(
                        "hover:underline focus-visible:outline-2 focus-visible:outline-fin-primary",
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
                      aria-label={`${num(props.summary?.bearish)} bearish — filter to bearish patterns`}
                      className={cn(
                        "hover:underline focus-visible:outline-2 focus-visible:outline-fin-primary",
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
            </Box>
          </Box>
        )}
      </For>
    </Box>
  );
}
