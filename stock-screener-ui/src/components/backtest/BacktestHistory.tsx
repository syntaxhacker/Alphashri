import { createEffect, createSignal, createMemo, For, Show, Switch, Match } from "solid-js";
import { Text, Button, ActionIcon, Alert, Group, Box, Stack } from "@/ui";
import {
  IconTrash,
  IconExternalLink,
  IconDatabase,
  IconAlertCircle,
  IconRefresh,
  IconChevronDown,
  IconChevronUp,
} from "@/components/common/Icons";
import {
  fetchBacktestHistory,
  deleteBacktest,
  fetchBacktestDetails,
  fetchChartData,
} from "../../api/backtest";
import type {
  BacktestHistoryItem,
  RawChartPayload,
  SymbolChartData,
} from "../../types/backtest";
import {
  DEFAULT_DAYS,
  setResults,
  setParams,
  setSelectedStrategy,
  setSelectedSymbols,
  setDays,
  setChartDataBatch,
  setSelectedChartSymbol,
  setSelectedVariation,
  setParamsKeepVariation,
  parseVariationParamsJson,
  setIncludeCosts,
  getBacktestState,
  subscribe,
} from "../../state/backtest";
import { resolveVariation } from "../../utils/backtestVariationId";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import { TanStackTable } from "../common/TanStackTable";
import type { TableColumnDef } from "../common/TanStackTable";
import { InlineLoader, EmptyState } from "../common/states";
import {
  formatPercentage,
  formatSignedPnl,
  getPnLTextColor,
} from "../../utils/ui-helpers";
import * as palette from "@/ui/palette";

/**
 * History stores the producer's chart payload verbatim, so
 * `BacktestHistoryDetails.chart_data` is the honest union
 * `SymbolChartData | RawChartPayload`. `setChartDataBatch` already converts raw
 * payloads at runtime (chartActions.toSymbolChartData) but its published
 * signature still names only the built shape. Re-type this one seam with the
 * union it actually accepts: the payload stays honestly typed instead of being
 * cast to `any`, and raw entries - most of history - are not dropped.
 */
const seedChartDataBatch = setChartDataBatch as unknown as (
  dataMap: Record<string, SymbolChartData | RawChartPayload>,
) => void;

const IST_DATE_PARTS = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Compact, width-stable IST date for the 80px column; the title keeps the full IST stamp. */
function formatCompactDate(date: Date): string {
  const parts = Object.fromEntries(
    IST_DATE_PARTS.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.day} ${parts.month} ${parts.year?.slice(-2)}`;
}

function hasChartCandles(entry: SymbolChartData | RawChartPayload): boolean {
  const candles = (entry as { candles?: unknown }).candles;
  return Array.isArray(candles) && candles.length > 0;
}

/**
 * Finite metric or null. History metrics come from DB-nullable columns
 * (total_pnl, win_rate, ...) so a saved row can carry null where the type
 * promises a number; callers render a dash instead of throwing on toFixed.
 */
function finiteMetric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Saved history responses carry built chart_data (candles, marker trades,
 * EMA visuals) reconstructed from the persisted candles + raw trade payload,
 * so those entries seed the chart store directly with no network call. Only
 * legacy rows without saved candles fall back to fetchChartData; merging the
 * fetched candles keeps their saved trades. A symbol whose candles cannot be
 * fetched is deliberately not seeded: the chart then shows its explicit
 * "No chart data" state instead of an empty canvas.
 */
async function seedHistoryChartData(
  chartData: Record<string, SymbolChartData | RawChartPayload>,
): Promise<Record<string, SymbolChartData | RawChartPayload>> {
  const ready: Record<string, SymbolChartData | RawChartPayload> = {};
  const missing: Array<[string, SymbolChartData | RawChartPayload]> = [];
  for (const [symbol, entry] of Object.entries(chartData)) {
    if (hasChartCandles(entry)) ready[symbol] = entry;
    else missing.push([symbol, entry]);
  }
  if (missing.length > 0) {
    const fetched = await Promise.all(
      missing.map(async ([symbol, entry]) => {
        const data = await fetchChartData(symbol);
        if (!data || !Array.isArray(data.candles) || data.candles.length === 0) return null;
        return [symbol, { ...entry, candles: data.candles }] as const;
      }),
    );
    for (const pair of fetched) {
      if (pair) ready[pair[0]] = pair[1];
    }
  }
  if (Object.keys(ready).length > 0) seedChartDataBatch(ready);
  return ready;
}

interface BacktestHistoryProps {
  /**
   * Fired after a saved run is restored into state. `savedAt` is the run's
   * `created_at` (ISO string, or null when the row has no timestamp) so
   * provenance can say when the run was saved instead of only "from history".
   */
  onLoad?: (savedAt?: string | null) => void;
  active?: boolean;
}

export const HISTORY_TABLE_COLUMN_IDS = [
  "date", "strategy", "pnl", "actions",
] as const;

/** Secondary metrics moved off the row into its expandable detail line. */
export const HISTORY_DETAIL_COLUMN_IDS = [
  "trades", "symbols", "win_rate", "sharpe", "maxdd",
] as const;

/**
 * Column budget (fixed layout, px):
 * date 80 (compact, ellipsised timestamp) + pnl 96 ("+₹12.5K (8.4%)") +
 * actions 72 (three 24px icon controls, bled into the 8px cell padding) = 248
 * fixed. Strategy declares no width, so fixed table layout hands it the
 * remainder: 100px at the 348px floor and ~179px in a 427px rail. Trades,
 * symbols, win rate, Sharpe and max drawdown live in the row's expandable
 * detail line. At 348 the action cluster ends inside the rail instead of
 * sitting off-screen behind horizontal scroll; declaring the budget replaces
 * the shared default min-width (max(640, cols×96)) that sized this table by
 * accident.
 */
export const HISTORY_TABLE_MIN_WIDTH = 348;

export function BacktestHistory(props: BacktestHistoryProps) {
  const [history, setHistory] = createSignal<BacktestHistoryItem[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [rowError, setRowError] = createSignal<string | null>(null);
  const [loadingRowId, setLoadingRowId] = createSignal<string | null>(null);
  // Active-tab toggles can overlap two history reads; only the newest may paint.
  let historyRequestId = 0;
  const state = useStoreSnapshot(subscribe, getBacktestState);
  const variationNameOf = (variationId: string | null | undefined) =>
    resolveVariation(state().variations, variationId)?.name ?? null;

  const loadHistory = async () => {
    const requestId = ++historyRequestId;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchBacktestHistory();
      if (requestId !== historyRequestId) return;
      setHistory(data);
      setError(null);
    } catch {
      if (requestId !== historyRequestId) return;
      setError("Failed to load backtest history");
    } finally {
      if (requestId === historyRequestId) setLoading(false);
    }
  };

  createEffect(() => {
    if (props.active) {
      void loadHistory();
    }
  });

  // Deleting removes the focused control, so focus must be handed somewhere
  // deliberate: the row that slid into the deleted row's place, or Refresh when
  // the list is now empty. Runs after the signal flush that removes the row.
  const focusAfterHistoryChange = (remaining: BacktestHistoryItem[], index: number) => {
    queueMicrotask(() => {
      const next = remaining[index];
      const target = next
        ? document.querySelector<HTMLElement>(`[data-testid="history-delete-btn-${next.id}"]`)
        : document.querySelector<HTMLElement>('[data-testid="history-refresh-btn"]');
      target?.focus();
    });
  };

  const handleDelete = async (item: BacktestHistoryItem) => {
    if (
      !window.confirm(
        `Delete the saved backtest for “${item.strategy_name}”? This cannot be undone.`,
      )
    ) {
      return;
    }
    setRowError(null);
    try {
      const success = await deleteBacktest(item.id);
      if (success) {
        const rowIndex = history().findIndex((entry) => entry.id === item.id);
        const remaining = history().filter((entry) => entry.id !== item.id);
        setHistory(remaining);
        focusAfterHistoryChange(remaining, rowIndex);
      } else {
        setRowError(`Couldn't delete “${item.strategy_name}”. It may already have been removed.`);
      }
    } catch (err) {
      setRowError(
        err instanceof Error ? `Couldn't delete: ${err.message}` : "Couldn't delete that backtest.",
      );
    }
  };

  const handleClearAll = async () => {
    if (
      !window.confirm("Are you sure you want to delete ALL backtest history? This cannot be undone.")
    ) {
      return;
    }
    setRowError(null);
    const items = history();
    const results = await Promise.allSettled(items.map((item) => deleteBacktest(item.id)));
    const failedIds = new Set(
      results.flatMap((outcome, index) =>
        outcome.status === "rejected" || outcome.value === false ? [items[index]!.id] : [],
      ),
    );
    setHistory((prev) => prev.filter((item) => failedIds.has(item.id)));
    // Clear All disables itself once the list empties, so hand focus to the
    // still-enabled Refresh instead of leaving it on a disabled button.
    queueMicrotask(() => {
      document.querySelector<HTMLElement>('[data-testid="history-refresh-btn"]')?.focus();
    });
    if (failedIds.size > 0) {
      setRowError(
        `Couldn't delete ${failedIds.size} of ${items.length} saved backtests. Refresh and try again.`,
      );
    }
  };

  const handleLoad = async (id: string) => {
    setRowError(null);
    setLoadingRowId(id);
    try {
      const details = await fetchBacktestDetails(id);
      if (details) {
        // `parameters` mixes the strategy params with run-level values the save
        // path injects (`days`, `include_costs`). Restore those through their own
        // setters so the config form receives strategy params only, and the cost
        // basis always matches the saved run: Summary/totals are stored on that
        // basis, while Trades, the equity curve and Monte Carlo recompute from
        // the live toggle.
        const {
          days: savedDays,
          include_costs: savedIncludeCosts,
          ...strategyParams
        } = details.parameters;
        const savedTotalsStats = (
          details.totals as { stats?: { include_costs?: unknown } } | null | undefined
        )?.stats;
        const effectiveIncludeCosts =
          typeof savedIncludeCosts === "boolean"
            ? savedIncludeCosts
            : savedTotalsStats?.include_costs;
        // A locked variation's params_json is the authoritative source for its
        // run parameters; setSelectedVariationId only pins the id and would
        // leave the form/params with stale defaults. setSelectedVariation both
        // selects the variation and seeds params_json (dropping the UI-only
        // `locked` flag), then saved run overrides are layered on top.
        const variation = resolveVariation(getBacktestState().variations, details.variation_id);
        if (variation) {
          setSelectedVariation(variation.id);
          const { locked: _locked, ...variationRunParams } = parseVariationParamsJson(
            variation.params_json,
          );
          setParamsKeepVariation({ ...strategyParams, ...variationRunParams });
        } else {
          setSelectedStrategy(details.strategy_id);
          setParams(strategyParams);
        }
        setDays(savedDays || DEFAULT_DAYS);
        if (typeof effectiveIncludeCosts === "boolean") {
          setIncludeCosts(effectiveIncludeCosts);
        }

        setSelectedSymbols(details.symbols);
        setResults(details.results, details.totals);

        if (details.chart_data) {
          const symbols = Object.keys(details.chart_data);
          if (symbols.length > 0) {
            setSelectedChartSymbol(symbols[0]);
          }
          const seeded = await seedHistoryChartData(details.chart_data);
          const withoutChart = symbols.filter((symbol) => !(symbol in seeded));
          if (withoutChart.length > 0) {
            setRowError(
              `Chart data wasn't saved for ${withoutChart.join(", ")}. Re-run the backtest to see the chart.`,
            );
          }
        }

        props.onLoad?.((details as { saved_at?: string | null }).saved_at ?? details.created_at);
      } else {
        setRowError("Couldn't load that backtest: no details were returned.");
      }
    } catch (err) {
      console.error("Failed to load backtest:", err);
      setRowError(
        err instanceof Error
          ? `Couldn't load backtest: ${err.message}`
          : "Failed to load backtest details",
      );
    } finally {
      setLoadingRowId(null);
    }
  };

  const columns = createMemo<TableColumnDef<BacktestHistoryItem>[]>(() => [
    {
      id: "date",
      header: "Date",
      accessorKey: "created_at",
      // Compact on purpose: the full locale timestamp never fits a rail, so the
      // column gives it 80px and the title carries the exact value (D6).
      size: 80,
      meta: { align: "left" },
      cell: ({ row }) => {
        const created = row.original.created_at ? new Date(row.original.created_at) : null;
        const valid = created && !Number.isNaN(created.getTime()) ? created : null;
        const title = valid ? IST_DATE_PARTS.format(valid) : "—";
        const label = valid ? formatCompactDate(valid) : "—";
        return (
          <div class="flex min-w-0 items-center justify-start"><Text size="sm" ta="left" truncate title={title} className="min-w-0">{label}</Text></div>
        );
      },
    },
    {
      id: "strategy",
      header: "Strategy",
      accessorKey: "strategy_name",
      // No size: fixed table layout gives this column everything the sized
      // columns leave, so it truncates instead of pushing actions off-rail.
      meta: { align: "center" },
      cell: ({ row }) => {
        const name = row.original.strategy_name;
        return (
          <div class="flex min-w-0 max-w-full items-center justify-center overflow-hidden">
            <Text size="sm" ta="center" truncate title={name} className="min-w-0 max-w-full">
              {name}
            </Text>
          </div>
        );
      },
    },
    {
      id: "pnl",
      header: "Net P&L",
      accessorFn: (row) => row.metrics.total_pnl,
      size: 96,
      meta: { align: "right" },
      cell: ({ row }) => {
        const item = row.original;
        const pnl = finiteMetric(item.metrics.total_pnl);
        const pnlPct = finiteMetric(item.metrics.total_pnl_pct);
        const exact =
          pnl == null
            ? "P&L unavailable"
            : `₹${pnl.toLocaleString()}${pnlPct == null ? "" : ` (${pnlPct.toFixed(2)}%)`}`;
        return (
          <div class="flex min-w-0 items-center justify-end">
            <Text
              size="sm"
              fw={700}
              c={getPnLTextColor(pnl ?? Number.NaN)}
              ta="right"
              truncate
              title={exact}
              className="min-w-0 font-mono tabular-nums"
            >
              {pnl == null ? "—" : formatSignedPnl(pnl)}
            </Text>
          </div>
        );
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      // 3 × 24px icon controls = 72px. The wrapper bleeds into the cell's 8px
      // horizontal padding so the icons, not the padding, define the column.
      size: 72,
      meta: { align: "center" },
      cell: ({ row }) => {
        const item = row.original;
        const expanded = () => row.isExpanded();
        return (
          <div class="-mx-2 flex items-center justify-center gap-0">
            <ActionIcon
              size={24}
              variant="light"
              onClick={() => void handleLoad(item.id)}
              loading={loadingRowId() === item.id}
              disabled={loadingRowId() !== null && loadingRowId() !== item.id}
              aria-label={`Load ${item.strategy_name} backtest`}
              title={`Load ${item.strategy_name} backtest`}
              data-testid={`history-load-btn-${item.id}`}
            >
              <IconExternalLink size={14} />
            </ActionIcon>
            <ActionIcon
              size={24}
              variant="subtle"
              onClick={() => row.toggle()}
              aria-label={`${expanded() ? "Hide" : "Show"} details for ${item.strategy_name} backtest`}
              aria-expanded={expanded()}
              title={expanded() ? "Hide details" : "Show details"}
              data-testid={`history-expand-btn-${item.id}`}
            >
              {expanded() ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
            </ActionIcon>
            <ActionIcon
              size={24}
              variant="subtle"
              color="error"
              onClick={() => void handleDelete(item)}
              aria-label={`Delete ${item.strategy_name} backtest result`}
              data-testid={`history-delete-btn-${item.id}`}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </div>
        );
      },
    },
  ]);

  const renderHistoryDetail = (item: BacktestHistoryItem) => {
    const metrics = item.metrics;
    const symbols = item.symbols ?? [];
    const trades = finiteMetric(metrics.total_trades);
    // The list payload carries variation_id (db/models/bot.py to_dict) even
    // though BacktestHistoryItem only types the shared detail fields.
    const variationId = (item as BacktestHistoryItem & { variation_id?: string | null }).variation_id;
    const variation = variationNameOf(variationId);
    const windowDays = finiteMetric(item.parameters?.days);
    const details = [
      ...(variation ? [{ label: "Variation", value: variation }] : []),
      ...(windowDays != null ? [{ label: "Window", value: `${windowDays}d` }] : []),
      { label: "Trades", value: trades == null ? "—" : String(trades) },
      { label: "Symbols", value: symbols.length === 0 ? "No symbols" : symbols.join(", ") },
      { label: "Win rate", value: formatPercentage(metrics.win_rate, 1, false) },
      { label: "Return", value: formatPercentage(metrics.total_pnl_pct, 1, false) },
      { label: "Sharpe", value: metrics.sharpe_ratio != null ? metrics.sharpe_ratio.toFixed(2) : "—" },
      {
        label: "MaxDD",
        // The stored pct is relative to peak P&L, not capital; an unqualified
        // 439.9% reads like a loss larger than the account.
        value:
          metrics.max_drawdown_pct != null
            ? `${metrics.max_drawdown_pct.toFixed(1)}% of peak P&L`
            : "—",
      },
    ];
    return (
      <div
        class="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-2 py-1 text-ui-micro"
        data-testid={`history-detail-${item.id}`}
      >
        <For each={details}>
          {(detail) => (
            <span class="inline-flex min-w-0 items-baseline gap-1">
              <span class="text-fin-text-muted">{detail.label}:</span>
              <span class="truncate font-mono tabular-nums" title={detail.value}>
                {detail.value}
              </span>
            </span>
          )}
        </For>
      </div>
    );
  };

  const countLabel = () =>
    `${history().length} backtest${history().length === 1 ? "" : "s"} saved`;

  // First load with nothing to keep on screen. The header count stays quiet
  // while this is true: the centred labelled loader is the only loading cue.
  const initialLoading = () => loading() && history().length === 0;

  return (
    <Stack
      id="backtest-history"
      className="backtest-history h-full min-h-0 p-2 gap-2"
      data-testid="backtest-history"
    >
      <div
        className="flex min-w-0 flex-nowrap items-center justify-between gap-2 shrink-0"
        data-testid="history-header"
      >
        <Text size="sm" c="dimmed" truncate className="min-w-0 flex-1" title={initialLoading() ? undefined : countLabel()}>
          {initialLoading() ? "" : countLabel()}
        </Text>
        <Group
          gap={8}
          align="center"
          wrap="nowrap"
          className="history-actions flex shrink-0 items-center justify-center"
        >
          <Button
            size="sm"
            variant="light"
            color="error"
            leftSection={<IconTrash size={14} />}
            onClick={handleClearAll}
            disabled={history().length === 0}
            data-testid="history-clear-all-btn"
          >
            Clear All
          </Button>
          <Button
            size="sm"
            variant="light"
            leftSection={<IconRefresh size={14} />}
            onClick={loadHistory}
            loading={loading()}
            data-testid="history-refresh-btn"
          >
            Refresh
          </Button>
        </Group>
      </div>
      <Show when={rowError()}>
        {(message) => (
          <Alert
            color="error"
            variant="light"
            title="Action failed"
            data-testid="history-action-error"
            action={
              <Button
                size="xs"
                variant="subtle"
                color="error"
                onClick={() => setRowError(null)}
              >
                Dismiss
              </Button>
            }
          >
            <Text size="sm">{message()}</Text>
          </Alert>
        )}
      </Show>
      {/* A failed refresh must not hide rows that are still loaded: the table
          keeps rendering below this strip until Retry succeeds. The full error
          surface is reserved for an empty history, where there is nothing to
          keep. Both share the same test id so the error is addressable either
          way. */}
      <Show when={history().length > 0 ? error() : null}>
        {(err) => (
          <Alert
            icon={<IconAlertCircle size="1rem" />}
            title="Couldn't refresh history"
            color="error"
            variant="light"
            className="backtest-history-error backtest-history-error-strip shrink-0"
            data-testid="backtest-history-error"
            action={
              <Button
                size="xs"
                variant="light"
                color="error"
                onClick={loadHistory}
                data-testid="history-retry-btn"
              >
                Retry
              </Button>
            }
          >
            <Text size="sm">{err()}</Text>
          </Alert>
        )}
      </Show>
      <Switch>
        <Match when={initialLoading()}>
          <div class="flex min-h-0 flex-1 items-center justify-center">
            <InlineLoader
              data-testid="backtest-history-loading"
              className="backtest-history-loading"
              size="md"
              message="Loading history…"
            />
          </div>
        </Match>
        <Match when={history().length === 0 ? error() : null}>
          {(err) => (
            <Alert
              icon={<IconAlertCircle size="1rem" />}
              title="Error"
              color="error"
              className="backtest-history-error"
              data-testid="backtest-history-error"
              action={
                <Button
                  size="xs"
                  variant="light"
                  color="error"
                  onClick={loadHistory}
                  data-testid="history-retry-btn"
                >
                  Retry
                </Button>
              }
            >
              {err()}
            </Alert>
          )}
        </Match>
        <Match when={history().length === 0}>
          <Box
            className="backtest-history-empty flex min-h-0 flex-1 items-center justify-center overflow-auto p-2"
            data-testid="backtest-history-empty"
          >
            <EmptyState
              icon={<IconDatabase size={40} color={palette.TEXT_MUTED} />}
              title="No backtest history"
              description="Run a backtest to see it here."
            />
          </Box>
        </Match>
        <Match when={true}>
          {/* paper is the governing dense preset for backtest tables; change requires budget re-measure (approver R34). */}
          <TanStackTable<BacktestHistoryItem>
            metricsPreset="paper"
            dense
            stickyHeader
            remountChangedRows
            fillContainer
            data={history()}
            columns={columns()}
            dataTestId="history-table"
            ariaLabel="Saved backtests"
            minTableWidth={HISTORY_TABLE_MIN_WIDTH}
            enableSorting={false}
            getRowKey={(item) => item.id}
            getRowCanExpand={() => true}
            renderSubComponent={renderHistoryDetail}
          />
        </Match>
      </Switch>
    </Stack>
  );
}
