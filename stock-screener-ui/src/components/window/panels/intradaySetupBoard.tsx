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
  formatMatrixPrice,
  formatRangePos,
  formatSignedPct1,
} from "@/components/patterns/patternFormat";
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
  INTRADAY_BOARD_FILTERS,
  INTRADAY_MIN_PASSED_CRITERIA,
  buildIntradayBoard,
  capIntradayBoard,
  countIntradayBoard,
  filterIntradayBoard,
  parseIntradayBoardSettings,
  serializeIntradayBoardSettings,
  type IntradayBoardCandidate,
  type IntradayBoardFilter,
} from "./intradayBoardCriteria";

export {
  INTRADAY_BOARD_FILTERS,
  INTRADAY_DAY_MAX_PCT,
  INTRADAY_DAY_MIN_PCT,
  INTRADAY_FRESH_MAX_BARS,
  INTRADAY_MAX_ROWS,
  INTRADAY_MIN_PASSED_CRITERIA,
  INTRADAY_SCORE_MIN,
  buildIntradayBoard,
  capIntradayBoard,
  countIntradayBoard,
  filterIntradayBoard,
  parseIntradayBoardSettings,
  serializeIntradayBoardSettings,
  type IntradayBoardCandidate,
  type IntradayBoardFilter,
  type IntradayCriterionId,
  type IntradayCriterionInput,
  type IntradayCriterionResult,
} from "./intradayBoardCriteria";

/* ------------------------------------------------------------------ */
/* Presentational view (stories mount this with frozen rows).          */
/* ------------------------------------------------------------------ */

export function IntradaySetupBoardView(props: {
  candidates: IntradayBoardCandidate[];
  boardCount: number;
  counts: Record<IntradayBoardFilter, number>;
  filter: IntradayBoardFilter;
  onFilterChange: (filter: IntradayBoardFilter) => void;
  poolSize: number;
  universeLabel: string;
  loading: boolean;
  /** True while a matrix refetch is in flight (refresh buttons busy). Falls back to `loading` when omitted. */
  refreshing?: boolean;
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
  onOpen: (candidate: IntradayBoardCandidate) => void;
}) {
  const activeFilterLabel = () =>
    INTRADAY_BOARD_FILTERS.find((f) => f.id === props.filter)?.label ?? "All";
  const activeCount = () => props.counts[props.filter];
  const failedTfs = () => INTRADAY_TFS.filter((tf) => props.sectionErrors[tf] !== null);
  const baseSubtitle = () =>
    `${props.universeLabel} · 5m+15m matrix · ≥${INTRADAY_MIN_PASSED_CRITERIA} of 6 criteria pass · ${props.poolSize} symbols with hits${props.truncated ? " · top-1000 truncated" : ""}`;
  // Single partial note (never also repeated as its own line below): which TF
  // is down, what is still showing, and that TF's error — composed once here.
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
  const isRefreshing = () => props.refreshing ?? props.loading;

  return (
    <Box data-testid="intraday-setup-panel" className="flex h-full min-h-0 min-w-0 flex-col">
      <Box className="shrink-0 border-b border-fin-border" data-testid="intraday-setup-toolbar">
        <ToolbarRow gap={8} className="min-h-8 px-2 py-1" data-testid="intraday-setup-filter-row">
          <For each={INTRADAY_BOARD_FILTERS}>
            {(option) => (
              <button
                type="button"
                data-testid={`intraday-setup-filter-${option.id}`}
                aria-pressed={props.filter === option.id}
                disabled={props.unavailable}
                aria-disabled={props.unavailable || undefined}
                onClick={() => props.onFilterChange(option.id)}
                class={
                  props.filter === option.id
                    ? "rounded-sm border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro font-bold text-fin-text disabled:cursor-not-allowed disabled:opacity-50"
                    : "rounded-sm border border-fin-border px-1.5 py-0.5 text-ui-micro text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-fin-text-muted"
                }
              >
                {option.label} ({props.counts[option.id]})
              </button>
            )}
          </For>
          <Box className="ml-auto flex items-center gap-2">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="intraday-setup-count">
              {activeCount()} {activeCount() === 1 ? "setup" : "setups"}
            </Text>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh intraday matrix"
              title="Refresh intraday matrix"
              data-testid="intraday-setup-refresh"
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
            data-through + the single partial note side by side, wrapping. */}
        <Box className="px-2 pb-1" data-testid="intraday-setup-subtitle">
          <Text size="xs" c="dimmed">
            {baseSubtitle()}
          </Text>
          <Box className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Text size="xs" c="dimmed" data-testid="intraday-setup-data-through">
              data through {props.dataThrough ?? "—"}
            </Text>
            <Show when={partialNote()}>
              {(note) => (
                <Text
                  size="xs"
                  c="warning"
                  className="min-w-0 break-words"
                  data-testid={`intraday-setup-section-error-${note().tf}`}
                >
                  {note().text}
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
                      when={props.poolSize > 0}
                      fallback={
                        <Box
                          data-testid="intraday-setup-empty"
                          className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                        >
                          <Text size="xs" c="dimmed">
                            {INTRADAY_NO_HITS_COPY}
                          </Text>
                          <Show when={props.truncated}>
                            <Text size="xs" c="warning" data-testid="intraday-setup-truncated-note">
                              Top-1000 hits truncated — stored hits only.
                            </Text>
                          </Show>
                          <Box className="flex items-center gap-2">
                            <Show when={props.onScanNow}>
                              <Button
                                size="xs"
                                variant="filled"
                                data-testid="intraday-setup-scan-now"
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
                              data-testid="intraday-setup-empty-refresh"
                              loading={isRefreshing()}
                              onClick={() => props.onRefresh()}
                            >
                              {isRefreshing() ? "Refreshing…" : "Refresh matrix"}
                            </Button>
                          </Box>
                          <Show when={props.scanError}>
                            {(error) => (
                              <Box role="alert" data-testid="intraday-setup-scan-error">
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
                        when={props.boardCount > 0}
                        fallback={
                          <Box
                            data-testid="intraday-setup-board-empty"
                            className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                          >
                            <Text size="xs" c="dimmed">
                              No setups pass ≥{INTRADAY_MIN_PASSED_CRITERIA} of 6 criteria right now.
                            </Text>
                            <Button
                              size="xs"
                              variant="subtle"
                              data-testid="intraday-setup-board-empty-refresh"
                              loading={isRefreshing()}
                              onClick={() => props.onRefresh()}
                            >
                              {isRefreshing() ? "Refreshing…" : "Refresh matrix"}
                            </Button>
                          </Box>
                        }
                      >
                        <Show
                          when={props.candidates.length > 0}
                          fallback={
                            <Box
                              data-testid="intraday-setup-filter-empty"
                              className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center"
                            >
                              <Text size="xs" c="dimmed">
                                No {activeFilterLabel()} setups right now.
                              </Text>
                              <Text size="xs" c="dimmed">
                                Clear the filter chip above to see all setups
                              </Text>
                              <Button
                                size="xs"
                                variant="subtle"
                                data-testid="intraday-setup-filter-empty-refresh"
                                loading={isRefreshing()}
                                onClick={() => props.onRefresh()}
                              >
                                {isRefreshing() ? "Refreshing…" : "Refresh matrix"}
                              </Button>
                            </Box>
                          }
                        >
                          <Box
                            data-testid="intraday-setup-list"
                            role="list"
                            aria-label="Intraday setups"
                            className="min-h-0 flex-1 overflow-y-auto pb-2"
                          >
                            <For each={props.candidates}>
                              {(candidate) => (
                                <button
                                  type="button"
                                  role="listitem"
                                  data-testid={`intraday-setup-row-${candidate.symbol}`}
                                  aria-label={`Open ${candidate.symbol} chart`}
                                  className="flex w-full flex-col gap-1 border-b border-fin-border px-2 py-1.5 text-left hover:bg-fin-surface-alt"
                                  onClick={() => props.onOpen(candidate)}
                                >
                                  <span className="flex min-w-0 items-baseline gap-2">
                                    <span className="shrink-0 text-ui-micro font-bold text-fin-text">
                                      {candidate.symbol}
                                    </span>
                                    <span className="min-w-0 flex-1 truncate text-ui-micro text-fin-text-muted">
                                      {candidate.name ?? "—"}
                                    </span>
                                    <span
                                      className="shrink-0 text-ui-micro text-fin-text"
                                      data-testid={`intraday-setup-pattern-${candidate.symbol}`}
                                    >
                                      {candidate.bestHit && candidate.bestTf
                                        ? `${candidate.bestHit.pattern_name} ${candidate.bestTf}`
                                        : "—"}
                                    </span>
                                    <span
                                      className="shrink-0 text-ui-micro font-semibold font-mono tabular-nums text-fin-text"
                                      data-testid={`intraday-setup-score-${candidate.symbol}`}
                                    >
                                      Score{" "}
                                      {candidate.bestConfidence === null
                                        ? "—"
                                        : Math.round(candidate.bestConfidence)}
                                    </span>
                                    <span
                                      className="shrink-0 text-ui-micro font-mono tabular-nums text-fin-text"
                                      data-testid={`intraday-setup-rsday-${candidate.symbol}`}
                                    >
                                      RS Day{" "}
                                      {candidate.dayChangeRank === null
                                        ? "—"
                                        : Math.round(candidate.dayChangeRank)}
                                    </span>
                                  </span>
                                  <span className="flex flex-wrap items-center gap-1">
                                    <For each={candidate.criteria.filter((c) => c.passed)}>
                                      {(criterion) => (
                                        <span
                                          data-testid={`intraday-setup-chip-${candidate.symbol}-${criterion.id}`}
                                          className="rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-ui-micro text-fin-text"
                                        >
                                          ✓ {criterion.detail}
                                        </span>
                                      )}
                                    </For>
                                    <span
                                      className="text-ui-micro font-mono tabular-nums text-fin-text-muted"
                                      data-testid={`intraday-setup-passed-${candidate.symbol}`}
                                    >
                                      {candidate.passedCount}/6
                                    </span>
                                    <span className="ml-auto flex shrink-0 items-center gap-2 text-ui-micro font-mono tabular-nums text-fin-text-muted">
                                      <span data-testid={`intraday-setup-pos-${candidate.symbol}`}>
                                        Pos {formatRangePos(candidate.rangePos)}
                                      </span>
                                      <span data-testid={`intraday-setup-ltp-${candidate.symbol}`}>
                                        LTP {formatMatrixPrice(candidate.ltp)}
                                      </span>
                                      <span data-testid={`intraday-setup-day-${candidate.symbol}`}>
                                        Day {formatSignedPct1(candidate.dayChangePct)}
                                      </span>
                                    </span>
                                  </span>
                                </button>
                              )}
                            </For>
                          </Box>
                          <Show when={props.candidates.length < props.counts[props.filter]}>
                            <Box className="shrink-0 border-t border-fin-border px-2 py-1">
                              <Text size="xs" c="dimmed" data-testid="intraday-setup-showing-more">
                                Showing {props.candidates.length} of {props.counts[props.filter]} ·
                                ranked by score desc
                              </Text>
                            </Box>
                          </Show>
                        </Show>
                      </Show>
                    </Show>
                  }
                >
                  <Box
                    data-testid="intraday-setup-loading"
                    className="flex h-full min-h-0 items-center justify-center gap-2 p-2"
                  >
                    <Loader size="sm" />
                    <Text size="xs" c="dimmed">Loading intraday setups…</Text>
                  </Box>
                </Show>
              }
            >
              {(error) => (
                <Box
                  data-testid="intraday-setup-error"
                  role="alert"
                  className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center"
                >
                  <Text size="xs" fw={600}>Intraday matrix unavailable</Text>
                  <Text size="xs" c="dimmed">{error()}</Text>
                  <Button
                    size="xs"
                    variant="light"
                    color="error"
                    data-testid="intraday-setup-error-retry"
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
            data-testid="intraday-setup-unavailable"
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

function IntradaySetupBoardPanel(props: {
  context?: Accessor<DockPanelContext>;
  data?: Accessor<Record<string, unknown> | undefined>;
  settings?: Accessor<Record<string, unknown>>;
  onSettingsChange?: (patch: Record<string, unknown>) => void;
}) {
  const dock = useSymbolDock();
  // Market resolves from ctx when present, else the host data accessor (the
  // pop-out path), defaulting to India — the swing wrapper's contract.
  const marketId = createMemo<HomeMarket>(() => {
    if (props.context?.().market !== undefined) {
      return normalizeHomeMarket(props.context?.().market);
    }
    const fromData = props.data?.()?.universe;
    return fromData === "us" ? "usa" : "india";
  });
  const descriptor = createMemo(() => homeMarketDescriptor(marketId()));
  const isIndia = createMemo(() => marketId() === "india");
  const snapshotUniverse = createMemo<MarketUniverse>(() => descriptor().universe);

  // Shared hub entry for the snapshot universe (the swing/heatmap pattern):
  // one poller shared with the other desk panels; the join never errors the board.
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
  const stored = createMemo(() => parseIntradayBoardSettings(props.settings?.()));
  const [filter, setFilter] = createSignal<IntradayBoardFilter>(stored().filter ?? "all");
  createEffect(
    on(stored, (value) => {
      if (value.filter !== undefined && value.filter !== filter()) setFilter(value.filter);
    }),
  );
  const chooseFilter = (next: IntradayBoardFilter) => {
    setFilter(next);
    props.onSettingsChange?.(serializeIntradayBoardSettings({ filter: next }));
  };

  const board = createMemo(() => buildIntradayBoard(matrix.data()));
  const counts = createMemo(() => countIntradayBoard(board()));
  const visible = createMemo(() => capIntradayBoard(filterIntradayBoard(board(), filter())));
  const fullError = createMemo<string | null>(() => {
    const errors = matrix.data().errors;
    if (errors["5m"] !== null && errors["15m"] !== null) {
      return `${errors["5m"]} · ${errors["15m"]}`;
    }
    return null;
  });
  // A refetch after both TFs settled (even empty) keeps the current state
  // mounted so its Refresh button can show busy, instead of the full spinner.
  const hasSettled = createMemo(() =>
    INTRADAY_TFS.every((tf) => {
      const section = matrix.data().byTf[tf];
      return section.data !== null || section.error !== null;
    }),
  );
  const showLoading = createMemo(
    () => isIndia() && matrix.data().loading && matrix.data().poolSize === 0 && !hasSettled(),
  );
  const refresh = () => {
    matrix.refresh();
    hook()?.refresh(true);
  };

  return (
    <IntradaySetupBoardView
      candidates={visible()}
      boardCount={board().length}
      counts={counts()}
      filter={filter()}
      onFilterChange={chooseFilter}
      poolSize={matrix.data().poolSize}
      universeLabel={isIndia() ? "NIFTY 500" : descriptor().label}
      loading={showLoading()}
      refreshing={isIndia() && matrix.loading()}
      error={fullError()}
      sectionErrors={matrix.data().errors}
      truncated={matrix.data().truncated}
      dataThrough={matrix.data().dataThrough}
      unavailable={!isIndia()}
      onRefresh={refresh}
      onScanNow={() => void matrix.scanNow()}
      scanning={matrix.scanning()}
      scanError={matrix.scanError()}
      onOpen={(candidate) =>
        dock.open(
          candidate.symbol,
          "chart",
          candidate.merged.snapshot?.exchange ?? descriptor().chartMarket,
        )
      }
    />
  );
}

/** A real panel spec: no page-local signals, only the dock data accessor + own hook. */
export const INTRADAY_SETUP_PANEL: DockPanelSpec = {
  id: "screener.intradayboard",
  page: "screener",
  title: "INTRADAY SETUP BOARD",
  size: 1.2,
  minWidth: 380,
  singleton: true,
  requires: [],
  data: (ctx) => {
    const descriptor = homeMarketDescriptor(normalizeHomeMarket(ctx().market));
    return { universe: descriptor.universe, currency: descriptor.currency };
  },
  mount: (ctx, api) => (
    <IntradaySetupBoardPanel
      context={ctx}
      data={api.data}
      settings={api.settings}
      onSettingsChange={api.onSettingsChange}
    />
  ),
};
