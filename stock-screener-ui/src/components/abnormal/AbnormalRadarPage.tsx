import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Badge, Box, Button, Loader, Select, Text, ToolbarRow } from "@/ui";
import * as palette from "@/ui/palette";
import { CompactPage, CompactPanel, CompactStat, CompactStatGrid } from "@/components/common/compact";
import { ErrorAlert, EmptyState } from "@/components/common/states";
import { FilterStatusRow } from "@/components/common/FilterStatusRow";
import { isAbortError } from "@/api/apiError";
import {
  fetchAbnormalScan,
  type AbnormalScanResponse,
  type AbnormalSeverity,
} from "@/api/abnormalRadar";
import { isMarketOpenNow } from "@/state/holidays";
import { AbnormalPlaybookPanel } from "@/pages/abnormal/AbnormalPlaybookPanel";
import {
  AbnormalRadarTable,
  SEVERITY_LABEL,
  formatIstStamp,
} from "./AbnormalRadarTable";

const POLL_INTERVAL_MS = 30_000;
const FALLBACK_SOURCE = "upstox_v3_quotes";

type SeverityFilter = "all" | AbnormalSeverity;

const SEVERITY_OPTIONS: Array<{ value: SeverityFilter; label: string }> = [
  { value: "all", label: "All severities" },
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "warning", label: "Warning" },
  { value: "info", label: "Info" },
];

/** Live abnormal-activity radar: 30s polls during the IST session only. */
export function AbnormalRadarPage() {
  const [severity, setSeverity] = createSignal<SeverityFilter>("all");
  const [data, setData] = createSignal<AbnormalScanResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = createSignal<string | null>(null);
  const [clock, setClock] = createSignal(new Date());

  const marketOpen = createMemo(() => {
    void clock();
    return isMarketOpenNow();
  });
  const flaggedCount = () =>
    data()?.items.filter((item) => item.state === "active" || item.tags.length > 0).length ?? 0;
  const elevatedCount = () =>
    data()?.items.filter((item) => item.severity === "critical" || item.severity === "high")
      .length ?? 0;

  let controller: AbortController | null = null;
  let requestId = 0;
  let disposed = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  const load = async () => {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const id = ++requestId;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchAbnormalScan({
        ...(severity() === "all" ? {} : { severity: severity() }),
        signal: own.signal,
      });
      if (disposed || id !== requestId || own.signal.aborted) return;
      setData(result);
    } catch (err) {
      if (disposed || id !== requestId || own.signal.aborted || isAbortError(err)) return;
      setError(err instanceof Error && err.message ? err.message : "Failed to load abnormal radar scan");
    } finally {
      if (!disposed && id === requestId) setLoading(false);
    }
  };

  onMount(() => {
    void load();
    // The interval checks the holiday-aware session gate on every tick, so a
    // page left open past 15:30 IST stops polling without a reload.
    pollTimer = setInterval(() => {
      setClock(new Date());
      if (isMarketOpenNow()) void load();
    }, POLL_INTERVAL_MS);
  });

  onCleanup(() => {
    disposed = true;
    if (pollTimer !== undefined) clearInterval(pollTimer);
    controller?.abort();
    controller = null;
  });

  const changeSeverity = (value: string | null) => {
    const next: SeverityFilter = SEVERITY_OPTIONS.some((o) => o.value === value)
      ? (value as SeverityFilter)
      : "all";
    setSeverity(next);
    void load();
  };

  const clearSeverity = () => changeSeverity("all");

  return (
    <div
      data-testid="abnormal-radar-panel"
      class="min-w-0 min-h-0 flex-1 flex overflow-hidden"
    >
      <CompactPage
        title="Abnormal Radar"
        description="Descriptive scan of unusual cash-market and derivatives activity — not a trading signal."
        className="w-full"
      >
        <div class="flex min-h-0 w-full flex-1 flex-col gap-2">
          <Show when={!selectedSymbol()}>
            <CompactStatGrid cols={4}>
              <CompactStat
                label="Flagged"
                value={flaggedCount()}
                hint="symbols in latest scan"
                dense
                testId="abnormal-stat-flagged"
              />
              <CompactStat
                label="Critical / high"
                value={elevatedCount()}
                hint="elevated intensity"
                dense
                testId="abnormal-stat-elevated"
              />
              <CompactStat
                label="Feed"
                value={data() ? (data()!.delayed ? "delayed" : "live") : "—"}
                hint={data()?.source ?? FALLBACK_SOURCE}
                dense
                testId="abnormal-stat-feed"
              />
              <CompactStat
                label="As of"
                value={formatIstStamp(data()?.as_of)}
                hint={data()?.session_date ? `Session ${data()!.session_date}` : "IST"}
                dense
                testId="abnormal-stat-as-of"
              />
            </CompactStatGrid>
          </Show>

          <ToolbarRow data-testid="abnormal-toolbar" gap={8} className="w-full shrink-0">
            <Select
              w={184}
              size="sm"
              aria-label="Severity filter"
              data-testid="abnormal-severity-select"
              value={severity()}
              data={SEVERITY_OPTIONS}
              onChange={changeSeverity}
            />
            <Button
              size="sm"
              variant="default"
              disabled={loading()}
              onClick={() => void load()}
              data-testid="abnormal-refresh"
            >
              Refresh
            </Button>
            <span class="flex-1" />
            <Text size="xs" c="dimmed" data-testid="abnormal-market-status">
              {marketOpen() ? "Market open · polling every 30s" : "Market closed · snapshot only"}
            </Text>
          </ToolbarRow>

          <Show when={!selectedSymbol()}>
            <FilterStatusRow
              testId="abnormal-active-filters"
              hasFilters={severity() !== "all"}
              onClearAll={clearSeverity}
              clearAllTestId="abnormal-clear-filters"
            >
              <Badge
                size="sm"
                variant="light"
                color={palette.PRIMARY}
                data-testid="abnormal-severity-chip"
              >
                Severity: {SEVERITY_LABEL[severity() as AbnormalSeverity]}
              </Badge>
            </FilterStatusRow>
          </Show>

          <div class="flex min-h-0 min-w-0 flex-1 gap-2 overflow-hidden">
            <CompactPanel
              padded={false}
              flush
              testId="abnormal-scan-panel"
              className={selectedSymbol()
                ? "flex min-h-0 w-[260px] shrink-0 flex-col"
                : "flex min-h-0 min-w-0 flex-1 flex-col"}
            >
              <Show
                when={error()}
                fallback={
                  <Show
                    when={loading() && !data()}
                    fallback={
                      <Show
                        when={!data() || data()!.items.length > 0}
                        fallback={
                          <EmptyState
                            kind="no-data"
                            title="No abnormal activity"
                            description="No symbols matched this severity filter in the latest scan."
                            data-testid="abnormal-empty"
                          />
                        }
                      >
                        <AbnormalRadarTable
                          items={data()?.items ?? []}
                          selectedSymbol={selectedSymbol()}
                          compact={!!selectedSymbol()}
                          onRowClick={(item) => setSelectedSymbol(item.symbol)}
                        />
                      </Show>
                    }
                  >
                    <ToolbarRow
                      gap={8}
                      data-testid="abnormal-loading"
                      className="w-full justify-center py-4"
                    >
                      <Loader size="sm" />
                      <Text size="xs" c="dimmed">Loading abnormal radar scan…</Text>
                    </ToolbarRow>
                  </Show>
                }
              >
                {(message) => (
                  <ErrorAlert
                    data-testid="abnormal-error"
                    message={message()}
                    onRetry={() => void load()}
                  />
                )}
              </Show>
            </CompactPanel>

            <Show when={selectedSymbol()}>
              {(symbol) => (
                <Box
                  className="min-w-0 min-h-0 flex-1 overflow-hidden"
                  data-testid="abnormal-playbook-host"
                >
                  <AbnormalPlaybookPanel
                    symbol={symbol()}
                    onClose={() => setSelectedSymbol(null)}
                  />
                </Box>
              )}
            </Show>
          </div>

          <ToolbarRow
            data-testid="abnormal-source-footer"
            gap={8}
            className="w-full shrink-0 flex-wrap border-t border-fin-border pt-1"
          >
            <Text size="xs" c="dimmed" data-testid="abnormal-footer-source">
              Source: {data()?.source ?? FALLBACK_SOURCE}
            </Text>
            <Text size="xs" c="dimmed" data-testid="abnormal-footer-delay">
              delayed: {data() ? (data()!.delayed ? "yes" : "no") : "—"}
            </Text>
            <Text size="xs" c="dimmed" data-testid="abnormal-footer-as-of">
              As of {formatIstStamp(data()?.as_of)}
            </Text>
            <Show when={data()?.latency_seconds != null}>
              <Text size="xs" c="dimmed" data-testid="abnormal-footer-latency">
                Latency {data()!.latency_seconds}s
              </Text>
            </Show>
            <Show when={data()?.session_date}>
              <Text size="xs" c="dimmed" data-testid="abnormal-footer-session">
                Session {data()!.session_date}
              </Text>
            </Show>
          </ToolbarRow>
        </div>
      </CompactPage>
    </div>
  );
}
