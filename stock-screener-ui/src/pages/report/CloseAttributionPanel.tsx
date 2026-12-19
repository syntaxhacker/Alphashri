import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Show,
  onCleanup,
} from "solid-js";
import { Button, Loader, SegmentedControl, Text, Tooltip } from "@/ui";
import { IconChevronRight } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import { TanStackTable } from "@/components/common/TanStackTable";
import { useSymbolDock } from "@/components/common/symbolDockContext";
import {
  fetchCloseAttribution,
  type CloseAttributionIndex,
  type CloseAttributionResponse,
  type CloseAttributionRow,
  type CloseAttributionWindow,
} from "@/api/closeAttribution";
import { LocalPanelModal } from "./LocalPanelModal";
import {
  createCloseAttributionColumns,
  formatAttributionFixed,
  formatAttributionPct,
  formatAttributionPoints,
  type CloseAttributionTableRow,
} from "./CloseAttributionPanel.columns";

type StripState = "loading" | "error" | "empty" | "loaded";
type FilterValue = "drags" | "offsets" | "all";

const INDEX_SIZE: Record<CloseAttributionIndex, string> = {
  NIFTY: "50",
  SENSEX: "30",
};

const WINDOW_ITEMS = [
  { value: "cas", label: "CAS" },
  { value: "15m", label: "15M" },
] as const;

const FILTER_ITEMS = [
  { value: "drags", label: "DRAGS" },
  { value: "offsets", label: "OFFSETS" },
  { value: "all", label: "ALL" },
] as const;

const PENDING_MESSAGE = "Close attribution is available after the final close (15:39 IST).";
const EMPTY_MESSAGE = "No session data for this date.";
const SENSEX_WEIGHTS_NOTICE =
  "SENSEX weights are not available — point attribution is hidden; move % is shown.";

function formatMaybeFixed(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "—" : formatAttributionFixed(value);
}

/** As-of timestamps are backend IST instants; render them in IST with the date. */
function formatIstDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(parsed)} IST`;
}

function StripSymbolList(props: {
  rows: CloseAttributionRow[];
  mode: "points" | "pct";
  title: string;
  onOpen: (symbol: string) => void;
}) {
  const valueOf = (row: CloseAttributionRow) =>
    props.mode === "points"
      ? formatAttributionPoints(row.contribution_points)
      : formatAttributionPct(row.change_pct);
  const colorOf = (row: CloseAttributionRow) => {
    const numeric = props.mode === "points" ? (row.contribution_points ?? 0) : row.change_pct;
    return numeric < 0 ? palette.NEGATIVE : palette.POSITIVE;
  };
  return (
    <span class="inline-flex items-center gap-2 min-w-0 shrink-0" title={props.title}>
      <For each={props.rows}>
        {(row) => (
          <button
            type="button"
            data-testid={`close-attribution-symbol-${row.symbol}`}
            aria-label={`Open ${row.symbol} chart`}
            title={`Open ${row.symbol} chart`}
            onClick={() => props.onOpen(row.symbol)}
            class="inline-flex items-baseline gap-1 shrink-0 cursor-pointer border-0 bg-transparent p-0 font-mono text-ui-micro focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-primary"
            style={{ color: colorOf(row) }}
          >
            <span data-report-text="label" class="font-bold">
              {row.symbol}
            </span>
            <span data-report-text="value" class="font-mono tabular-nums">
              {valueOf(row)}
            </span>
          </button>
        )}
      </For>
    </span>
  );
}

function StatusStrip(props: {
  state: Exclude<StripState, "loaded">;
  message: string;
  title?: string;
  onRetry?: () => void;
}) {
  return (
    <div
      data-testid="close-attribution-strip"
      data-state={props.state}
      title={props.title}
      class="flex items-center gap-2 h-[30px] min-h-[30px] w-full max-w-full min-w-0 shrink-0 px-2 bg-fin-surface font-mono text-ui-micro whitespace-nowrap"
    >
      <Text
        span
        size="xs"
        fw={700}
        c="dimmed"
        data-report-text="label"
        class="text-ui-micro font-extrabold uppercase tracking-[0.08em] shrink-0"
        style={{ color: palette.TEXT_MUTED }}
      >
        CLOSE ATTRIBUTION
      </Text>
      <Text
        span
        size="xs"
        data-report-text="value"
        class={`text-ui-micro shrink-0 ${props.state === "error" ? "text-fin-negative" : "text-fin-text-muted"}`}
      >
        {props.message}
      </Text>
      <Show when={props.state === "loading"}>
        <Loader size="xs" color={palette.PRIMARY} />
      </Show>
      <Show when={props.state === "error" && props.onRetry}>
        <span class="flex items-center gap-2 ml-auto shrink-0">
          <button
            type="button"
            data-testid="close-attribution-retry"
            onClick={() => props.onRetry?.()}
            class="inline-flex items-center justify-center whitespace-nowrap rounded-fin border border-fin-text-muted bg-transparent text-fin-text-muted hover:bg-fin-surface-alt transition-colors duration-150 min-w-0 h-[20px] px-2 text-ui-micro font-bold"
          >
            Retry
          </button>
        </span>
      </Show>
    </div>
  );
}

export function CloseAttributionPanel(props: {
  index: CloseAttributionIndex;
  date?: string | null;
  onOpenSymbol?: (symbol: string) => void;
}) {
  const dock = useSymbolDock();
  const openIndex = () =>
    dock.open(props.index === "SENSEX" ? "SENSEX" : "NIFTY");
  const openSymbol = (symbol: string) =>
    (props.onOpenSymbol ?? ((s) => dock.open(s)))(symbol);

  const [data, setData] = createSignal<CloseAttributionResponse | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [windowMode, setWindowMode] = createSignal<CloseAttributionWindow>("cas");
  const [filter, setFilter] = createSignal<FilterValue>("drags");
  const [open, setOpen] = createSignal(false);
  const [refresh, setRefresh] = createSignal(0);
  let abortController: AbortController | null = null;

  const load = async () => {
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    setLoading(true);
    setError(null);
    // A window/index change must never paint the previous window's attribution.
    setData(null);
    try {
      const res = await fetchCloseAttribution(
        props.index,
        { date: props.date || undefined, window: windowMode() },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setData(res);
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(
        e instanceof Error && e.message === "CLOSE_ATTRIBUTION_UNAVAILABLE"
          ? "unavailable"
          : e instanceof Error
            ? e.message
            : "Failed to load close attribution",
      );
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  createEffect(() => {
    // Track the request inputs so index/date/window/retry each start one fetch.
    props.index;
    props.date;
    windowMode();
    refresh();
    void load();
    // Live/default date keeps the strip current; a pinned date is immutable.
    const interval =
      props.date == null ? window.setInterval(() => void load(), 60_000) : undefined;
    onCleanup(() => {
      if (interval !== undefined) window.clearInterval(interval);
      abortController?.abort();
    });
  });

  const retry = () => setRefresh((value) => value + 1);

  const weightsAvailable = () => data()?.weights_available === true;

  const stripState = (): StripState => {
    if (data()?.status === "available") return "loaded";
    if (loading()) return "loading";
    if (error()) return "error";
    return "empty";
  };

  const statusMessage = () => {
    const current = data();
    if (!current) return "";
    return current.status === "pending"
      ? (current.message ?? PENDING_MESSAGE)
      : (current.message ?? EMPTY_MESSAGE);
  };

  const sortedByMetric = (direction: "drags" | "offsets" | "all") => {
    const current = data();
    if (!current) return [];
    const metric = (row: CloseAttributionRow) =>
      weightsAvailable() ? (row.contribution_points ?? 0) : row.change_pct;
    let rows = current.rows.slice();
    if (direction === "drags") rows = rows.filter((row) => metric(row) < 0);
    else if (direction === "offsets") rows = rows.filter((row) => metric(row) > 0);
    return rows.sort((a, b) => metric(a) - metric(b));
  };

  const stripDrags = createMemo(() => sortedByMetric("drags").slice(0, 3));
  const stripOffsets = createMemo(() => {
    const rows = sortedByMetric("offsets");
    return rows.slice(Math.max(0, rows.length - 3)).reverse();
  });

  const stripTitle = () => {
    const current = data();
    if (!current) return "";
    const format = (row: CloseAttributionRow) =>
      weightsAvailable()
        ? `${row.symbol} ${formatAttributionPoints(row.contribution_points)}`
        : `${row.symbol} ${formatAttributionPct(row.change_pct)}`;
    return [`CLOSE ATTRIBUTION · ${props.index} ${INDEX_SIZE[props.index]}`, ...current.rows.map(format)].join(
      "  ",
    );
  };

  const windowTitle = () => {
    const current = data();
    if (!current) return "";
    return `${current.window_label} ${current.from_time}→${current.to_time}`;
  };

  const filteredRows = createMemo<CloseAttributionTableRow[]>(() => {
    const current = data();
    if (!current || current.status !== "available") return [];
    const weights = current.weights_available;
    const metric = (row: CloseAttributionRow) =>
      weights ? (row.contribution_points ?? 0) : row.change_pct;
    let rows = current.rows.slice();
    if (filter() === "drags") rows = rows.filter((row) => metric(row) < 0);
    else if (filter() === "offsets") rows = rows.filter((row) => metric(row) > 0);
    return rows
      .sort((a, b) => metric(a) - metric(b))
      .map((row, index) => ({ ...row, rank: index + 1 }));
  });

  const emptyFilterMessage = () => {
    if (filter() === "drags") return "No drags in this window";
    if (filter() === "offsets") return "No offsets in this window";
    return "No attribution rows in this window";
  };

  const tableColumns = createMemo(() => createCloseAttributionColumns(openSymbol));

  const titleLabel = () => `CLOSE ATTRIBUTION · ${props.index} ${INDEX_SIZE[props.index]}`;

  const strip = () => (
    <Show
      when={stripState() === "loaded"}
      fallback={
        <StatusStrip
          state={stripState() as Exclude<StripState, "loaded">}
          message={
            stripState() === "loading"
              ? "loading…"
              : stripState() === "error"
                ? "unavailable"
                : statusMessage()
          }
          title={stripState() === "error" ? (error() ?? undefined) : undefined}
          onRetry={stripState() === "error" ? retry : undefined}
        />
      }
    >
      <div
        data-testid="close-attribution-strip"
        data-state="loaded"
        data-report-spacing="8"
        class="flex items-center justify-between gap-2 h-[24px] min-h-[24px] px-2 bg-fin-surface font-mono text-ui-micro whitespace-nowrap shrink-0 max-[700px]:h-auto max-[700px]:min-h-0 max-[700px]:flex-wrap max-[700px]:gap-y-1 max-[700px]:py-1"
      >
        <span
          class="inline-flex items-center gap-2 min-w-0 flex-auto overflow-hidden max-[700px]:flex-wrap max-[700px]:gap-y-1"
          style={{ "text-overflow": "ellipsis" }}
        >
          <button
            type="button"
            data-testid="close-attribution-title"
            data-report-text="label"
            aria-label={`${titleLabel()} — Open close attribution details`}
            title="Open close attribution details"
            onClick={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              setOpen(true);
            }}
            class="shrink-0 cursor-pointer border-0 bg-transparent p-0 font-bold tracking-[0.08em] text-ui-micro focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-primary"
            style={{ color: palette.TEXT_MUTED }}
          >
            {titleLabel()}
          </button>

          <span
            class="inline-flex items-baseline gap-1 shrink-0"
            title={windowTitle()}
          >
            <span data-report-text="label" class="text-ui-micro text-fin-text-muted">
              {data()!.window_label}
            </span>
            <span data-report-text="value" class="font-mono tabular-nums text-fin-text">
              {data()!.from_time}→{data()!.to_time}
            </span>
          </span>

          <span class="inline-flex items-baseline gap-1 shrink-0">
            <span data-report-text="label" class="text-ui-micro text-fin-text-muted">
              INDEX
            </span>
            <span
              data-report-text="value"
              class="font-mono tabular-nums font-bold"
              style={{
                color:
                  (data()!.index_points ?? 0) < 0 ? palette.NEGATIVE : palette.POSITIVE,
              }}
            >
              {formatAttributionPoints(data()!.index_points)} pts
            </span>
          </span>

          <Show when={!weightsAvailable()}>
            <span data-report-text="value" class="text-ui-micro text-fin-text-muted shrink-0">
              weights unavailable
            </span>
          </Show>

          <Show when={weightsAvailable()}>
            <StripSymbolList
              rows={stripDrags()}
              mode="points"
              title={stripTitle()}
              onOpen={openSymbol}
            />
            <StripSymbolList
              rows={stripOffsets()}
              mode="points"
              title={stripTitle()}
              onOpen={openSymbol}
            />
          </Show>

          <Show when={!weightsAvailable()}>
            <StripSymbolList
              rows={stripDrags()}
              mode="pct"
              title={stripTitle()}
              onOpen={openSymbol}
            />
            <StripSymbolList
              rows={stripOffsets()}
              mode="pct"
              title={stripTitle()}
              onOpen={openSymbol}
            />
          </Show>

          <Show when={(data()?.rows.length ?? 0) === 0}>
            <span data-report-text="value" class="text-ui-micro text-fin-text-muted shrink-0">
              no attribution rows
            </span>
          </Show>
        </span>

        <span data-testid="close-attribution-actions" class="flex items-center gap-2 shrink-0">
          <Show when={data()?.stale}>
            <Tooltip label={`Data is stale (${data()?.as_of})`} position="bottom-start">
              <span
                class="inline-flex items-center gap-1 px-[2px] py-[1px] rounded-sm text-ui-micro font-bold tracking-[0.05em] whitespace-nowrap"
                style={{
                  "background-color": palette.alpha(palette.WARNING, 0.12),
                  color: palette.WARNING,
                }}
              >
                STALE
              </span>
            </Tooltip>
          </Show>
          <button
            type="button"
            data-testid="close-attribution-expand"
            class="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-fin border border-fin-text-muted text-fin-text-muted bg-transparent hover:bg-fin-surface-alt transition-colors duration-150 min-w-0 shrink-0 h-[20px] px-1 py-0 text-ui-micro font-bold tracking-[0.08em] uppercase"
            onClick={() => setOpen(true)}
            aria-label="Expand close attribution"
            title="Expand close attribution"
          >
            DETAILS
            <IconChevronRight size={12} />
          </button>
        </span>
      </div>
    </Show>
  );

  return (
    <>
      {strip()}

      <LocalPanelModal
        open={open()}
        title={
          <button
            type="button"
            data-testid="close-attribution-modal-index"
            title={`Open ${props.index} index report`}
            onClick={() => openIndex()}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              openIndex();
            }}
            class="cursor-pointer border-0 bg-transparent p-0 font-mono text-ui-title font-extrabold tracking-[0.08em] text-fin-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-primary"
          >
            {titleLabel()}
          </button>
        }
        onClose={() => setOpen(false)}
        maxWidth={920}
        autoHeight
        maxHeight="75vh"
      >
        <div class="flex flex-col gap-2 min-w-0">
          <div
            data-report-spacing="8"
            class="flex items-center gap-2 flex-wrap pb-2 border-b border-fin-border"
          >
            <SegmentedControl
              value={windowMode()}
              onChange={(value) => setWindowMode(value as CloseAttributionWindow)}
              data={[...WINDOW_ITEMS]}
              size="xs"
              data-testid="close-attribution-window"
              className="min-w-0"
            />
            <Show when={data()?.status === "available"}>
              <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                <span data-report-text="label" class="text-fin-text-muted">
                  INDEX
                </span>
                <span data-report-text="value" class="font-mono tabular-nums text-fin-text">
                  {formatMaybeFixed(data()!.index_ref)} → {formatMaybeFixed(data()!.index_close)}
                </span>
              </span>
              <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                <span data-report-text="label" class="text-fin-text-muted">
                  MOVE
                </span>
                <span
                  data-report-text="value"
                  class="font-mono tabular-nums font-bold"
                  style={{
                    color:
                      (data()!.index_points ?? 0) < 0 ? palette.NEGATIVE : palette.POSITIVE,
                  }}
                >
                  {formatAttributionPoints(data()!.index_points)} pts (
                  {formatAttributionPct(data()!.index_change_pct)})
                </span>
              </span>
              <Show when={weightsAvailable()}>
                <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                  <span data-report-text="label" class="text-fin-text-muted">
                    ATTRIBUTED
                  </span>
                  <span
                    data-report-text="value"
                    class="font-mono tabular-nums font-bold"
                    style={{
                      color:
                        (data()!.attributed_points ?? 0) < 0
                          ? palette.NEGATIVE
                          : palette.POSITIVE,
                    }}
                  >
                    {formatAttributionPoints(data()!.attributed_points)} pts
                  </span>
                </span>
                <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                  <span data-report-text="label" class="text-fin-text-muted">
                    RESIDUAL
                  </span>
                  <span data-report-text="value" class="font-mono tabular-nums text-fin-text">
                    {formatAttributionPoints(data()!.residual_points)} pts
                  </span>
                </span>
              </Show>
              <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                <span data-report-text="label" class="text-fin-text-muted">
                  COVERAGE
                </span>
                <span data-report-text="value" class="font-mono tabular-nums text-fin-text">
                  {data()!.coverage.with_data}/{data()!.coverage.requested}
                </span>
              </span>
              <Show
                when={
                  weightsAvailable() &&
                  data()!.weight_coverage_pct != null &&
                  data()!.weight_coverage_pct! < 100
                }
              >
                <span class="inline-flex items-baseline gap-1 shrink-0 font-mono text-ui-micro">
                  <span data-report-text="label" class="text-fin-text-muted">
                    WEIGHT COVERAGE
                  </span>
                  <span data-report-text="value" class="font-mono tabular-nums text-fin-text">
                    {formatMaybeFixed(data()!.weight_coverage_pct)}%
                  </span>
                </span>
              </Show>
            </Show>
          </div>

          <Show when={loading()}>
            <div class="flex items-center justify-center min-h-[120px] text-fin-text-muted">
              <Loader size="xs" color={palette.PRIMARY} />
              <Text span size="xs" c="dimmed" style={{ "margin-left": "8px" }}>
                loading close attribution…
              </Text>
            </div>
          </Show>

          <Show when={!loading() && error()}>
            <div class="flex items-center justify-center min-h-[120px] gap-2 flex-wrap">
              <Text span size="xs" c="error" fw={700} data-report-text="value" class="text-ui-body">
                unavailable
              </Text>
              <Button
                size="sm"
                variant="subtle"
                data-testid="close-attribution-modal-retry"
                onClick={retry}
              >
                Retry
              </Button>
            </div>
          </Show>

          <Show when={!loading() && !error() && data() && data()!.status !== "available"}>
            <div class="flex items-center justify-center min-h-[120px] text-fin-text-muted">
              <Text span size="xs" c="dimmed" data-report-text="value">
                {statusMessage()}
              </Text>
            </div>
          </Show>

          <Show when={!loading() && !error() && data()?.status === "available"}>
            <Show when={!weightsAvailable()}>
              <Text span size="xs" c="dimmed" data-report-text="value" class="text-ui-body">
                {SENSEX_WEIGHTS_NOTICE}
              </Text>
            </Show>

            <div class="flex items-center gap-2 flex-wrap">
              <SegmentedControl
                value={filter()}
                onChange={(value) => setFilter(value as FilterValue)}
                data={[...FILTER_ITEMS]}
                size="xs"
                data-testid="close-attribution-filter"
                className="min-w-0"
              />
              <span data-report-text="label" class="font-mono text-ui-micro text-fin-text-muted">
                {filteredRows().length} rows
              </span>
            </div>

            <Show
              when={filteredRows().length > 0}
              fallback={
                <div
                  data-testid="close-attribution-empty"
                  class="flex items-center justify-center min-h-[120px] text-fin-text-muted"
                >
                  <Text span size="xs" c="dimmed" data-report-text="value">
                    {emptyFilterMessage()}
                  </Text>
                </div>
              }
            >
              <div class="flex flex-col min-h-[224px] min-w-0">
                <TanStackTable<CloseAttributionTableRow>
                  data={filteredRows()}
                  columns={tableColumns()}
                  dataTestId="close-attribution-table"
                  enableSorting={false}
                  dense
                  fillContainer
                  stickyHeader
                  minTableWidth={760}
                  getRowAttributes={(row) => ({
                    dataAttributionSymbol: row.symbol,
                  })}
                />
              </div>
            </Show>

            <div
              data-testid="close-attribution-footer"
              data-report-spacing="8"
              class="flex items-center justify-between gap-2 flex-wrap mt-2 pt-2 border-t border-fin-border font-mono text-ui-micro text-fin-text-muted"
            >
              <span data-testid="close-attribution-source" class="inline-flex items-baseline gap-2 min-w-0">
                <span data-report-text="label" class="text-ui-micro">
                  Source:
                </span>
                <span data-report-text="value" class="text-ui-body text-fin-text whitespace-nowrap">
                  {data()!.source}
                </span>
              </span>
              <span data-testid="close-attribution-asof" class="inline-flex items-baseline gap-2 min-w-0">
                <span data-report-text="label" class="text-ui-micro">
                  As of:
                </span>
                <span data-report-text="value" class="text-ui-body text-fin-text font-mono tabular-nums whitespace-nowrap">
                  {formatIstDateTime(data()!.as_of)}
                </span>
              </span>
              <span class="inline-flex items-baseline gap-2 min-w-0 text-ui-micro">
                Window: {data()!.window_label} · Date: {data()!.date} · Coverage:{" "}
                {data()!.coverage.with_data}/{data()!.coverage.requested}
                <Show when={weightsAvailable() && data()!.weight_coverage_pct != null}>
                  {" "}
                  · Weights: {formatMaybeFixed(data()!.weight_coverage_pct)}%
                </Show>
              </span>
            </div>
          </Show>
        </div>
      </LocalPanelModal>
    </>
  );
}
