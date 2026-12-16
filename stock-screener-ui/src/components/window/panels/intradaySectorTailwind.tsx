import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  useContext,
  type Accessor,
} from "solid-js";
import { RouterContext, useNavigate } from "@solidjs/router";
import { ActionIcon, Box, Button, Loader, Text } from "@/ui";
import { IconRefresh } from "@/ui/icons";
import { CompactPanel } from "../../common/compact";
import { homeMarketDescriptor, normalizeHomeMarket } from "@/config/homeMarket";
import type { MarketRow, MarketUniverse } from "@/types/marketScreener";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import {
  SectorPeriodMatrix,
  sortSectorPeriodRows,
  type SectorPeriodRow,
} from "../../market/SectorPeriodMatrix";
import { medianFinite } from "../../market/vis/visScale";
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
  buildIntradaySnapshotBySymbol,
  type IntradayMatrixData,
  type IntradayMergedSymbol,
  type IntradayTf,
} from "./intradayMatrix";
import { resolvedDayChangePct } from "./intradayBoardCriteria";

/* ------------------------------------------------------------------ */
/* Pure hit-based sector medians (spec §4).                            */
/* ------------------------------------------------------------------ */

const MATRIX_TEST_ID_PREFIX = "intraday-sector-tailwind";

/** Matrix row testid key (mirrors SectorPeriodMatrix's internal slug). */
const slugKey = (sector: string): string =>
  sector.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The one intraday period column: median day change among hit symbols. */
export const INTRADAY_SECTOR_TAILWIND_PERIODS = [{ id: "1D", label: "Hit med" }] as const;

/** Shown when the matrix has hits but no snapshot join supplies a sector. */
export const INTRADAY_SECTOR_SNAPSHOT_REQUIRED_COPY =
  "Sector tailwind unavailable — market snapshot required";

/**
 * Hit-based sector rows for the shared period matrix: one `1D` cell per
 * sector holding the median resolved day change (`day_change_pct` ??
 * snapshot `change`, the Lane A resolution) over that sector's hit symbols.
 *
 * Sectors come only from the snapshot join (`snapshot.sector`, trimmed;
 * blank/non-string and snapshot misses drop the symbol — there is no sector
 * anywhere in the matrix payload). Row `n` counts every hit symbol with a
 * sector; cell `n` counts only the finite values that fed the median
 * (null/non-finite fail closed and are excluded). Sectors backed by fewer
 * than three finite names are kept — the shared matrix fades their cells —
 * and the result is sorted 1D desc with sector-name tie-break (nulls last),
 * the shared matrix's own ordering. Pool symbols are Lane A's merged
 * symbols, already deduped by symbol across the 5m/15m TFs.
 *
 * `pool` is the Lane A matrix data (its snapshot join supplies sectors) or a
 * bare merged-symbol list; an explicit `snapshotRows` (rows or a by-symbol
 * map) takes precedence for sector/change lookup when supplied.
 */
export function intradaySectorRows(
  pool: IntradayMatrixData | readonly IntradayMergedSymbol[],
  snapshotRows?: readonly MarketRow[] | ReadonlyMap<string, MarketRow> | null,
): SectorPeriodRow[] {
  const symbols: readonly IntradayMergedSymbol[] = Array.isArray(pool)
    ? pool
    : (pool as IntradayMatrixData).symbols;
  const fromArg: ReadonlyMap<string, MarketRow> | null =
    snapshotRows instanceof Map
      ? snapshotRows
      : Array.isArray(snapshotRows)
        ? buildIntradaySnapshotBySymbol(snapshotRows)
        : null;
  const fromData: ReadonlyMap<string, MarketRow> | null = Array.isArray(pool)
    ? null
    : ((pool as IntradayMatrixData).snapshotBySymbol ?? null);
  const snapshotFor = (merged: IntradayMergedSymbol): MarketRow | null =>
    fromArg?.get(merged.symbol) ?? fromData?.get(merged.symbol) ?? merged.snapshot ?? null;

  const bySector = new Map<string, Array<number | null>>();
  for (const merged of symbols) {
    if (!merged || typeof merged.symbol !== "string" || !merged.symbol) continue;
    const snapshot = snapshotFor(merged);
    const sector = typeof snapshot?.sector === "string" ? snapshot.sector.trim() : "";
    if (!sector) continue;
    const value = resolvedDayChangePct({ dayChangePct: merged.dayChangePct, snapshot });
    const values = bySector.get(sector);
    if (values) values.push(value);
    else bySector.set(sector, [value]);
  }

  const result: SectorPeriodRow[] = [];
  for (const [sector, values] of bySector) {
    result.push({
      sector,
      n: values.length,
      cells: [
        {
          period: "1D",
          median: medianFinite(values),
          n: values.filter((value): value is number => value !== null).length,
        },
      ],
    });
  }
  return sortSectorPeriodRows(result, "1D", "desc");
}

/* ------------------------------------------------------------------ */
/* Presentational view (stories mount this with frozen rows).          */
/* ------------------------------------------------------------------ */

export interface IntradaySectorTailwindViewProps {
  rows: SectorPeriodRow[];
  description: string;
  loading: boolean;
  /** True while a matrix refetch is in flight (refresh buttons busy). Falls back to `loading` when omitted. */
  refreshing?: boolean;
  /** Both TFs failed (full-panel error copy); a single-TF failure is a banner. */
  error: string | null;
  sectionErrors: Record<IntradayTf, string | null>;
  /** Pool has hits but the snapshot join supplied no sector for any of them. */
  snapshotRequired: boolean;
  snapshotError: string | null;
  unavailable: boolean;
  onRefresh: () => void;
  /** Inline scan trigger for the no-hits empty state; omitted ⇒ no scan button (stories). */
  onScanNow?: () => void;
  /** True while an inline scan trigger is in flight (scan button busy/disabled). */
  scanning?: boolean;
  /** Inline scan-trigger failure, rendered under the empty-state actions. */
  scanError?: string | null;
  /**
   * Row drill wired by the wrapper (Router navigation to the market
   * screener). Omitted by stories/bare renders, where rows stay inert.
   */
  onSelectSector?: (sector: string) => void;
}

export function IntradaySectorTailwindView(props: IntradaySectorTailwindViewProps) {
  const hitStocks = createMemo(() => props.rows.reduce((sum, row) => sum + row.n, 0));
  const isRefreshing = () => props.refreshing ?? props.loading;
  const failedTfs = () => INTRADAY_TFS.filter((tf) => props.sectionErrors[tf] !== null);
  const showError = createMemo(() => props.error !== null && props.rows.length === 0);
  const showLoading = createMemo(() => props.loading && props.rows.length === 0 && !showError());
  // The matrix's onSelect is id-based; sector rows carry no id, so the
  // sector name rides as the id and `rowKey` keeps the slug testids.
  const matrixRows = createMemo(() =>
    props.onSelectSector
      ? props.rows.map((row) => ({ ...row, id: row.id ?? row.sector }))
      : props.rows,
  );

  return (
    <Box
      data-testid="intraday-sector-tailwind-panel"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
    >
      {/* No CompactPanel title: the window chrome renders the spec title
          once, so this header carries only the description + counter. */}
      <CompactPanel
        testId="intraday-sector-tailwind-compact"
        description={props.description}
        scrollable
        flush
        action={
          <Box className="flex items-center gap-2">
            <Text
              size="xs"
              c="dimmed"
              className="whitespace-nowrap"
              data-testid="intraday-sector-tailwind-count"
            >
              {`${props.rows.length} sectors · ${hitStocks()} hit stocks`}
            </Text>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh intraday sector tailwind"
              title="Refresh intraday sector tailwind"
              data-testid="intraday-sector-tailwind-refresh"
              disabled={props.unavailable}
              aria-disabled={props.unavailable || undefined}
              loading={isRefreshing()}
              onClick={() => props.onRefresh()}
            >
              <IconRefresh size={14} aria-hidden="true" />
            </ActionIcon>
          </Box>
        }
      >
        {/* The scrollable CompactPanel body is height-bounded, so this h-full
            child lets the matrix's own scroller stay the only scroller. */}
        <Box
          data-testid="intraday-sector-tailwind-body"
          className="flex h-full min-h-0 flex-1 flex-col"
        >
          <Show
            when={!props.unavailable}
            fallback={
              <Box
                data-testid="intraday-sector-tailwind-unavailable"
                className="flex min-h-0 flex-1 items-center justify-center p-2 text-center"
              >
                <Text size="xs" c="dimmed">
                  {INTRADAY_UNAVAILABLE_COPY}
                </Text>
              </Box>
            }
          >
            <Show when={props.error === null}>
              <For each={failedTfs()}>
                {(tf) => (
                  <Box className="shrink-0 px-2 py-1">
                    <Text
                      size="xs"
                      c="warning"
                      className="truncate"
                      data-testid={`intraday-sector-tailwind-section-error-${tf}`}
                    >
                      {tf} unavailable — {props.sectionErrors[tf]}
                    </Text>
                  </Box>
                )}
              </For>
            </Show>
            <Show
              when={!showError()}
              fallback={
                <Box
                  data-testid="intraday-sector-tailwind-error"
                  role="alert"
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-3 text-center"
                >
                  <Text size="xs" fw={600}>
                    Intraday sector tailwind unavailable
                  </Text>
                  <Text size="xs" c="dimmed">
                    {props.error}
                  </Text>
                  <Button
                    size="xs"
                    variant="light"
                    color="error"
                    data-testid="intraday-sector-tailwind-error-retry"
                    loading={isRefreshing()}
                    onClick={() => props.onRefresh()}
                  >
                    Retry
                  </Button>
                </Box>
              }
            >
              <Show
                when={!showLoading()}
                fallback={
                  <Box
                    data-testid="intraday-sector-tailwind-loading"
                    className="flex min-h-0 flex-1 items-center justify-center gap-2 p-2"
                  >
                    <Loader size="sm" />
                    <Text size="xs" c="dimmed">
                      Loading intraday sector tailwind…
                    </Text>
                  </Box>
                }
              >
                <Show
                  when={!props.snapshotRequired}
                  fallback={
                    <Box
                      data-testid="intraday-sector-tailwind-snapshot-required"
                      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-3 text-center"
                    >
                      <Text size="xs" fw={600}>
                        {INTRADAY_SECTOR_SNAPSHOT_REQUIRED_COPY}
                      </Text>
                      <Show when={props.snapshotError}>
                        <Text size="xs" c="dimmed">
                          {props.snapshotError}
                        </Text>
                      </Show>
                      <Button
                        size="xs"
                        variant="subtle"
                        data-testid="intraday-sector-tailwind-snapshot-required-refresh"
                        loading={isRefreshing()}
                        onClick={() => props.onRefresh()}
                      >
                        {isRefreshing() ? "Refreshing…" : "Refresh"}
                      </Button>
                    </Box>
                  }
                >
                  <Show
                    when={props.rows.length > 0}
                    fallback={
                      <Box
                        data-testid="intraday-sector-tailwind-empty"
                        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-2 text-center"
                      >
                        <Text size="xs" c="dimmed">
                          {INTRADAY_NO_HITS_COPY}
                        </Text>
                        <Box className="flex items-center gap-2">
                          <Show when={props.onScanNow}>
                            <Button
                              size="xs"
                              variant="filled"
                              data-testid="intraday-sector-tailwind-scan-now"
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
                            data-testid="intraday-sector-tailwind-empty-refresh"
                            loading={isRefreshing()}
                            onClick={() => props.onRefresh()}
                          >
                            {isRefreshing() ? "Refreshing…" : "Refresh matrix"}
                          </Button>
                        </Box>
                        <Show when={props.scanError}>
                          {(error) => (
                            <Box role="alert" data-testid="intraday-sector-tailwind-scan-error">
                              <Text size="xs" c="error">
                                {error()}
                              </Text>
                            </Box>
                          )}
                        </Show>
                      </Box>
                    }
                  >
                    {/* onSelect only when the wrapper supplied a drill
                        handler; without one (stories) rows/cells stay
                        non-clickable and cells render role=img. */}
                    <SectorPeriodMatrix
                      rows={matrixRows()}
                      periods={[...INTRADAY_SECTOR_TAILWIND_PERIODS]}
                      defaultPeriod="1D"
                      extentMode="per-period"
                      testIdPrefix={MATRIX_TEST_ID_PREFIX}
                      rowKey={props.onSelectSector ? (row) => slugKey(row.sector) : undefined}
                      onSelect={
                        props.onSelectSector
                          ? (sector) => props.onSelectSector?.(sector)
                          : undefined
                      }
                      firstColumnLabel="Sector"
                      className="flex-1 min-h-0"
                      showScrollCue
                      emptyText="No sector period data."
                    />
                    <Box
                      className="flex shrink-0 items-center gap-2 border-t border-fin-border px-2 py-1"
                      data-testid="intraday-sector-tailwind-note"
                    >
                      <Text size="xs" c="dimmed" data-testid="intraday-sector-tailwind-note-text">
                        median day change among symbols with 5m/15m hits · n = hit names · colour
                        scaled per column
                      </Text>
                    </Box>
                  </Show>
                </Show>
              </Show>
            </Show>
          </Show>
        </Box>
      </CompactPanel>
    </Box>
  );
}

/* ------------------------------------------------------------------ */
/* Window panel wrapper — pinned nifty500 matrix + shared snapshot hub */
/* ------------------------------------------------------------------ */

function IntradaySectorTailwindPanel(props: { ctx: Accessor<DockPanelContext> }) {
  // `useNavigate` throws without a Router ancestor, so bare renders get no
  // drill handler instead of crashing — the SectorTable guard pattern.
  const router = useContext(RouterContext);
  const navigate = router ? useNavigate() : undefined;
  const onSelectSector = navigate
    ? (sector: string) => navigate(`/screener/market?sector=${encodeURIComponent(sector)}`)
    : undefined;

  const descriptor = createMemo(() =>
    homeMarketDescriptor(normalizeHomeMarket(props.ctx().market)),
  );
  const isIndia = createMemo(() => descriptor().id === "india");
  const snapshotUniverse = createMemo<MarketUniverse>(() => descriptor().universe);

  // Shared snapshot hub entry (the swing-tailwind / board pattern): one
  // poller shared with the other desk panels; sectors join from its rows.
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
  const snapshotError = createMemo<string | null>(() => {
    const err = hook()?.error() ?? null;
    if (err === null) return null;
    return err instanceof Error ? err.message : String(err);
  });

  const matrix = useIntradayMatrix(() => INTRADAY_UNIVERSE, () => isIndia(), { snapshotRows });

  const rows = createMemo(() => intradaySectorRows(matrix.data()));
  const fullError = createMemo<string | null>(() => {
    const errors = matrix.data().errors;
    if (errors["5m"] !== null && errors["15m"] !== null) {
      return `${errors["5m"]} · ${errors["15m"]}`;
    }
    return null;
  });
  const snapshotRequired = createMemo(
    () => matrix.data().poolSize > 0 && rows().length === 0 && fullError() === null,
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
    () => isIndia() && matrix.data().loading && matrix.data().poolSize === 0 && !hasSettled(),
  );
  const refresh = () => {
    matrix.refresh();
    hook()?.refresh(true);
  };

  return (
    <IntradaySectorTailwindView
      rows={rows()}
      description={`${descriptor().benchmarkLabel} · ${descriptor().label}`}
      loading={showLoading()}
      refreshing={isIndia() && matrix.loading()}
      error={fullError()}
      sectionErrors={matrix.data().errors}
      snapshotRequired={snapshotRequired()}
      snapshotError={snapshotError()}
      unavailable={!isIndia()}
      onRefresh={refresh}
      onScanNow={() => void matrix.scanNow()}
      scanning={matrix.scanning()}
      scanError={matrix.scanError()}
      onSelectSector={onSelectSector}
    />
  );
}

/** A real panel spec: no page-local signals, only the ctx market + own hook. */
export const INTRADAY_TAILWIND_PANEL: DockPanelSpec = {
  id: "sector.intradaytailwind",
  page: "sector",
  title: "INTRADAY SECTOR TAILWIND",
  size: 1,
  minWidth: 360,
  singleton: false,
  requires: [],
  mount: (ctx: Accessor<DockPanelContext>) => <IntradaySectorTailwindPanel ctx={ctx} />,
};

/** Swing-name mirror (`SECTOR_TAILWIND_PANEL` in sectorTailwind.tsx); same spec object. */
export const INTRADAY_SECTOR_TAILWIND_PANEL = INTRADAY_TAILWIND_PANEL;
