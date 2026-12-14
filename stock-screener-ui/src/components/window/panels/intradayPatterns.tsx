import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  type Accessor,
} from "solid-js";
import { ActionIcon, Box, Button, Loader, Text, ToolbarRow } from "@/ui";
import { IconRefresh } from "@/ui/icons";
import { homeMarketDescriptor, normalizeHomeMarket, type HomeMarket } from "@/config/homeMarket";
import type { MarketRow, MarketUniverse } from "@/types/marketScreener";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import { useSymbolDock } from "../../common/symbolDockContext";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "./marketSnapshotHub";
import { useIntradayMatrix } from "./useIntradayMatrix";
import {
  INTRADAY_NO_HITS_COPY,
  INTRADAY_TFS,
  INTRADAY_UNAVAILABLE_COPY,
  INTRADAY_UNIVERSE,
  type IntradayTf,
} from "./intradayMatrix";
import {
  INTRADAY_PATTERN_FILTERS,
  capIntradayPatternRows,
  countIntradayPatternRows,
  filterIntradayPatternRows,
  flattenIntradayHits,
  parseIntradayPatternsSettings,
  serializeIntradayPatternsSettings,
  type IntradayPatternFilter,
  type IntradayPatternRow,
} from "./intradayPatternRows";

export {
  INTRADAY_PATTERNS_MAX_ROWS,
  INTRADAY_PATTERN_FILTERS,
  capIntradayPatternRows,
  countIntradayPatternRows,
  filterIntradayPatternRows,
  flattenIntradayHits,
  intradayPatternTimeLabel,
  parseIntradayPatternsSettings,
  serializeIntradayPatternsSettings,
  type IntradayPatternFilter,
  type IntradayPatternRow,
  type PersistedIntradayPatternsSettings,
} from "./intradayPatternRows";

/* ------------------------------------------------------------------ */
/* Presentational view (stories mount this with frozen rows).          */
/* ------------------------------------------------------------------ */

const chipClass = (active: boolean): string =>
  active
    ? "rounded-sm border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro font-bold text-fin-text disabled:cursor-not-allowed disabled:opacity-50"
    : "rounded-sm border border-fin-border px-1.5 py-0.5 text-ui-micro text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-fin-text-muted";

export function IntradayPatternsView(props: {
  /** Capped, filtered rows actually rendered (DOM bound ≤60). */
  rows: IntradayPatternRow[];
  /** Flattened hits across both TFs (0 ⇒ the scan-needed empty state). */
  totalHits: number;
  counts: Record<IntradayPatternFilter, number>;
  filter: IntradayPatternFilter;
  onFilterChange: (filter: IntradayPatternFilter) => void;
  universeLabel: string;
  /** Full-panel loading: a TF is pending and no hits have landed yet. */
  loading: boolean;
  /** True while a matrix refetch is in flight (refresh buttons busy). Falls back to `loading` when omitted. */
  refreshing?: boolean;
  /** TFs still fetching; their hits join the list when they settle. */
  pendingTfs: readonly IntradayTf[];
  /** Both TFs failed (full-panel error); a single-TF failure is section copy. */
  error: string | null;
  sectionErrors: Record<IntradayTf, string | null>;
  truncated: boolean;
  dataThrough: string | null;
  unavailable: boolean;
  onRefresh: () => void;
  /** Inline scan trigger for the no-hits empty state; omitted ⇒ no scan button (stories). */
  onScanNow?: () => void;
  /** True while an inline scan trigger is in flight (scan button busy/disabled). */
  scanning?: boolean;
  /** Inline scan-trigger failure, rendered under the empty-state actions. */
  scanError?: string | null;
  onOpen: (row: IntradayPatternRow) => void;
}) {
  const activeFilterLabel = () =>
    INTRADAY_PATTERN_FILTERS.find((f) => f.id === props.filter)?.label ?? "All";
  const activeCount = () => props.counts[props.filter];
  const failedTfs = () => INTRADAY_TFS.filter((tf) => props.sectionErrors[tf] !== null);
  const baseSubtitle = () =>
    `${props.universeLabel} · latest hit per symbol per TF${props.truncated ? " · top-1000 truncated" : ""}`;
  // Same single-note composition as the setup board: the partial copy lives
  // only here, never repeated as its own line below the subtitle.
  const partialNote = () => {
    if (props.error !== null) return null;
    const failed = failedTfs();
    if (failed.length !== 1) return null;
    const tf = failed[0]!;
    const showing = tf === "5m" ? "15m" : "5m";
    const detail = props.sectionErrors[tf]?.trim();
    return {
      tf,
      text: `${tf} unavailable — showing ${showing} only${detail ? ` · ${detail}` : ""}`,
    };
  };
  const pendingNote = () =>
    props.error === null && props.pendingTfs.length > 0
      ? `Loading ${props.pendingTfs.join(" · ")}…`
      : null;
  const isRefreshing = () => props.refreshing ?? props.loading;

  return (
    <Box data-testid="intraday-patterns-panel" className="flex h-full min-h-0 min-w-0 flex-col">
      <Box className="shrink-0 border-b border-fin-border" data-testid="intraday-patterns-toolbar">
        <ToolbarRow gap={8} className="min-h-8 px-2 py-1" data-testid="intraday-patterns-filter-row">
          <For each={INTRADAY_PATTERN_FILTERS}>
            {(option) => (
              <button
                type="button"
                data-testid={`intraday-patterns-filter-${option.id}`}
                aria-pressed={props.filter === option.id}
                disabled={props.unavailable}
                aria-disabled={props.unavailable || undefined}
                onClick={() => props.onFilterChange(option.id)}
                class={chipClass(props.filter === option.id)}
              >
                {option.label} ({props.counts[option.id]})
              </button>
            )}
          </For>
          <Box className="ml-auto flex items-center gap-2">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="intraday-patterns-count">
              {activeCount()} {activeCount() === 1 ? "hit" : "hits"}
            </Text>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh intraday patterns"
              title="Refresh intraday patterns"
              data-testid="intraday-patterns-refresh"
              disabled={props.unavailable}
              aria-disabled={props.unavailable || undefined}
              loading={isRefreshing()}
              onClick={() => props.onRefresh()}
            >
              <IconRefresh size={14} aria-hidden="true" />
            </ActionIcon>
          </Box>
        </ToolbarRow>
        {/* Two-line metadata, wrap-safe (no truncate): base line, then
            data-through + the single partial/loading notes on one row. */}
        <Box className="px-2 pb-1" data-testid="intraday-patterns-subtitle">
          <Text size="xs" c="dimmed">
            {baseSubtitle()}
          </Text>
          <Box className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Text size="xs" c="dimmed" data-testid="intraday-patterns-data-through">
              data through {props.dataThrough ?? "—"}
            </Text>
            <Show when={partialNote()}>
              {(note) => (
                <Text
                  size="xs"
                  c="warning"
                  className="min-w-0 break-words"
                  data-testid={`intraday-patterns-section-error-${note().tf}`}
                >
                  {note().text}
                </Text>
              )}
            </Show>
            <Show when={pendingNote()}>
              {(note) => (
                <Text
                  size="xs"
                  c="dimmed"
                  className="min-w-0 break-words"
                  data-testid="intraday-patterns-section-loading"
                >
                  {note()}
                </Text>
              )}
            </Show>
          </Box>
        </Box>
      </Box>

      <Box className="flex min-h-0 flex-1 flex-col">
        <Show
          when={props.unavailable}
          fallback={
            <Show
              when={props.error}
              fallback={
                <Show
                  when={props.loading}
                  fallback={
                    <Show
                      when={props.totalHits > 0}
                      fallback={
                        <Box
                          data-testid="intraday-patterns-empty"
                          className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                        >
                          <Text size="xs" c="dimmed">
                            {INTRADAY_NO_HITS_COPY}
                          </Text>
                          <Show when={props.truncated}>
                            <Text size="xs" c="warning" data-testid="intraday-patterns-truncated-note">
                              Top-1000 hits truncated — stored hits only.
                            </Text>
                          </Show>
                          <Box className="flex items-center gap-2">
                            <Show when={props.onScanNow}>
                              <Button
                                size="xs"
                                variant="filled"
                                data-testid="intraday-patterns-scan-now"
                                disabled={props.scanning ?? false}
                                loading={props.scanning ?? false}
                                onClick={() => props.onScanNow?.()}
                              >
                                {props.scanning ? "Scanning…" : "Scan 5m & 15m now"}
                              </Button>
                            </Show>
                            <Button
                              size="xs"
                              variant="subtle"
                              data-testid="intraday-patterns-empty-refresh"
                              loading={isRefreshing()}
                              onClick={() => props.onRefresh()}
                            >
                              {isRefreshing() ? "Refreshing…" : "Refresh matrix"}
                            </Button>
                          </Box>
                          <Show when={props.scanError}>
                            {(error) => (
                              <Box role="alert" data-testid="intraday-patterns-scan-error">
                                <Text size="xs" c="error">
                                  {error()}
                                </Text>
                              </Box>
                            )}
                          </Show>
                        </Box>
                      }
                    >
                      <Show
                        when={props.rows.length > 0}
                        fallback={
                          <Box
                            data-testid="intraday-patterns-filter-empty"
                            className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                          >
                            <Text size="xs" c="dimmed">
                              No {activeFilterLabel()} pattern hits right now.
                            </Text>
                          </Box>
                        }
                      >
                        <Box
                          data-testid="intraday-patterns-list"
                          role="list"
                          aria-label="Intraday patterns"
                          className="min-h-0 flex-1 overflow-y-auto pb-2"
                        >
                          <For each={props.rows}>
                            {(row) => (
                              <button
                                type="button"
                                role="listitem"
                                data-testid={`intraday-patterns-row-${row.symbol}-${row.tf}`}
                                aria-label={`Open ${row.symbol} chart`}
                                className="flex w-full items-center gap-2 border-b border-fin-border px-2 py-1.5 text-left hover:bg-fin-surface-alt"
                                onClick={() => props.onOpen(row)}
                              >
                                <span
                                  className="shrink-0 text-ui-micro font-bold text-fin-text"
                                  data-testid={`intraday-patterns-symbol-${row.symbol}-${row.tf}`}
                                >
                                  {row.symbol}
                                </span>
                                <Show when={row.name !== null}>
                                  <span
                                    className="min-w-0 flex-1 truncate text-ui-micro text-fin-text-muted"
                                    data-testid={`intraday-patterns-name-${row.symbol}-${row.tf}`}
                                  >
                                    {row.name}
                                  </span>
                                </Show>
                                <span
                                  className="shrink-0 text-ui-micro text-fin-text"
                                  data-testid={`intraday-patterns-pattern-${row.symbol}-${row.tf}`}
                                >
                                  {row.patternName}
                                </span>
                                <span
                                  className="shrink-0 rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-ui-micro font-bold text-fin-text"
                                  data-testid={`intraday-patterns-tf-${row.symbol}-${row.tf}`}
                                >
                                  {row.tf}
                                </span>
                                <span
                                  className="shrink-0 text-ui-micro text-fin-text"
                                  title={row.directionLabel}
                                  data-testid={`intraday-patterns-direction-${row.symbol}-${row.tf}`}
                                >
                                  {row.directionGlyph}
                                </span>
                                <span
                                  className="shrink-0 text-ui-micro font-mono font-semibold tabular-nums text-fin-text"
                                  data-testid={`intraday-patterns-score-${row.symbol}-${row.tf}`}
                                >
                                  Score {row.scoreLabel}
                                </span>
                                <span
                                  className="shrink-0 text-ui-micro font-mono tabular-nums text-fin-text-muted"
                                  data-testid={`intraday-patterns-time-${row.symbol}-${row.tf}`}
                                >
                                  {row.timeLabel}
                                </span>
                              </button>
                            )}
                          </For>
                        </Box>
                        <Show when={props.rows.length < activeCount()}>
                          <Box className="shrink-0 border-t border-fin-border px-2 py-1">
                            <Text size="xs" c="dimmed" data-testid="intraday-patterns-showing-more">
                              Showing {props.rows.length} of {activeCount()} · +
                              {activeCount() - props.rows.length} more · ranked by score desc
                            </Text>
                          </Box>
                        </Show>
                      </Show>
                    </Show>
                  }
                >
                  <Box
                    data-testid="intraday-patterns-loading"
                    className="flex h-full min-h-0 items-center justify-center gap-2 p-2"
                  >
                    <Loader size="sm" />
                    <Text size="xs" c="dimmed">Loading intraday patterns…</Text>
                  </Box>
                </Show>
              }
            >
              {(error) => (
                <Box
                  data-testid="intraday-patterns-error"
                  role="alert"
                  className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center"
                >
                  <Text size="xs" fw={600}>Intraday matrix unavailable</Text>
                  <Text size="xs" c="dimmed">{error()}</Text>
                  <Button
                    size="xs"
                    variant="light"
                    color="error"
                    data-testid="intraday-patterns-error-retry"
                    loading={isRefreshing()}
                    onClick={() => props.onRefresh()}
                  >
                    Retry
                  </Button>
                </Box>
              )}
            </Show>
          }
        >
          <Box
            data-testid="intraday-patterns-unavailable"
            className="flex h-full min-h-0 items-center justify-center p-2 text-center"
          >
            <Text size="xs" c="dimmed">{INTRADAY_UNAVAILABLE_COPY}</Text>
          </Box>
        </Show>
      </Box>
    </Box>
  );
}

/* ------------------------------------------------------------------ */
/* Window panel wrapper — pinned nifty500 matrix + shared snapshot hub */
/* ------------------------------------------------------------------ */

function IntradayPatternsPanel(props: {
  context?: Accessor<DockPanelContext>;
  settings?: Accessor<Record<string, unknown>>;
  onSettingsChange?: (patch: Record<string, unknown>) => void;
}) {
  const dock = useSymbolDock();
  const marketId = createMemo<HomeMarket>(() =>
    normalizeHomeMarket(props.context?.().market),
  );
  const descriptor = createMemo(() => homeMarketDescriptor(marketId()));
  const isIndia = createMemo(() => marketId() === "india");
  const snapshotUniverse = createMemo<MarketUniverse>(() => descriptor().universe);

  // Shared hub entry for the snapshot universe (the board pattern): one
  // poller shared with the other desk panels; the join supplies company
  // names and dock exchanges and never errors this panel.
  const [revision, setRevision] = createSignal(0);
  let entry: MarketSnapshotEntry | null = null;
  const attach = () => {
    if (!isIndia()) {
      releaseMarketSnapshot(entry);
      entry = null;
      setRevision((n) => n + 1);
      return;
    }
    const next = acquireMarketSnapshot(snapshotUniverse(), { deferCacheUntilEnabled: true });
    if (next === entry) {
      releaseMarketSnapshot(next);
      return;
    }
    releaseMarketSnapshot(entry);
    entry = next;
    setRevision((n) => n + 1);
  };
  onMount(attach);
  createEffect(on(snapshotUniverse, () => attach()));
  createEffect(on(isIndia, () => attach()));
  onCleanup(() => {
    releaseMarketSnapshot(entry);
    entry = null;
  });
  const hook = () => {
    revision();
    return entry?.hook ?? null;
  };
  const snapshotRows = createMemo<MarketRow[]>(() => hook()?.rows() ?? []);

  const matrix = useIntradayMatrix(
    () => INTRADAY_UNIVERSE,
    () => isIndia(),
    { snapshotRows },
  );

  // Filter is the only persisted setting; seed stored ?? default, report only
  // on a user change, and let a late hydration re-seed without reporting.
  const stored = createMemo(() => parseIntradayPatternsSettings(props.settings?.()));
  const [filter, setFilter] = createSignal<IntradayPatternFilter>(stored().filter ?? "all");
  createEffect(
    on(stored, (value) => {
      if (value.filter !== undefined && value.filter !== filter()) setFilter(value.filter);
    }),
  );
  const chooseFilter = (next: IntradayPatternFilter) => {
    setFilter(next);
    props.onSettingsChange?.(serializeIntradayPatternsSettings({ filter: next }));
  };

  // Chips re-slice the rows the shared hook already holds — no refetch.
  const allRows = createMemo(() => flattenIntradayHits(matrix.data(), "all"));
  const counts = createMemo(() => countIntradayPatternRows(allRows()));
  const visible = createMemo(() =>
    capIntradayPatternRows(filterIntradayPatternRows(allRows(), filter())),
  );
  const fullError = createMemo<string | null>(() => {
    const errors = matrix.data().errors;
    if (errors["5m"] !== null && errors["15m"] !== null) {
      return `${errors["5m"]} · ${errors["15m"]}`;
    }
    return null;
  });
  const pendingTfs = createMemo<IntradayTf[]>(() =>
    INTRADAY_TFS.filter((tf) => matrix.data().byTf[tf].loading),
  );
  // A refetch after both TFs settled (even empty) keeps the current state
  // mounted so its Refresh button can show busy, instead of the full spinner.
  const hasSettled = createMemo(() =>
    INTRADAY_TFS.every((tf) => {
      const section = matrix.data().byTf[tf];
      return section.data !== null || section.error !== null;
    }),
  );
  const showLoading = createMemo(
    () => isIndia() && pendingTfs().length > 0 && allRows().length === 0 && !hasSettled(),
  );
  const refresh = () => {
    matrix.refresh();
    hook()?.refresh(true);
  };

  return (
    <IntradayPatternsView
      rows={visible()}
      totalHits={allRows().length}
      counts={counts()}
      filter={filter()}
      onFilterChange={chooseFilter}
      universeLabel={isIndia() ? "NIFTY 500" : descriptor().label}
      loading={showLoading()}
      refreshing={isIndia() && matrix.loading()}
      pendingTfs={pendingTfs()}
      error={fullError()}
      sectionErrors={matrix.data().errors}
      truncated={matrix.data().truncated}
      dataThrough={matrix.data().dataThrough}
      unavailable={!isIndia()}
      onRefresh={refresh}
      onScanNow={() => void matrix.scanNow()}
      scanning={matrix.scanning()}
      scanError={matrix.scanError()}
      onOpen={(row) =>
        dock.open(row.symbol, "chart", row.exchange ?? descriptor().chartMarket)
      }
    />
  );
}

/** A real panel spec: no page-local signals, only the dock + own hook. */
export const INTRADAY_PATTERNS_PANEL: DockPanelSpec = {
  id: "patterns.intraday",
  page: "patterns",
  title: "INTRADAY PATTERNS",
  size: 1.2,
  minWidth: 360,
  singleton: true,
  requires: [],
  mount: (ctx, api) => (
    <IntradayPatternsPanel
      context={ctx}
      settings={api.settings}
      onSettingsChange={api.onSettingsChange}
    />
  ),
};
