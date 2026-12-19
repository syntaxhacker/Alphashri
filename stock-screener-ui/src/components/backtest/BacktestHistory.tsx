import { createEffect, createSignal, createMemo, Switch, Match } from "solid-js";
import { Text, Button, Badge, ActionIcon, Tooltip, Alert, Group, Box, Stack } from "@/ui";
import {
  IconTrash,
  IconExternalLink,
  IconDatabase,
  IconAlertCircle,
  IconRefresh,
} from "@/components/common/Icons";
import { fetchBacktestHistory, deleteBacktest, fetchBacktestDetails } from "../../api/backtest";
import type { BacktestHistoryItem } from "../../types/backtest";
import {
  DEFAULT_DAYS,
  setResults,
  setParams,
  setSelectedStrategy,
  setSelectedSymbols,
  setDays,
  setChartDataBatch,
  setSelectedChartSymbol,
  setSelectedVariationId,
  getBacktestState,
} from "../../state/backtest";
import { TanStackTable } from "../common/TanStackTable";
import type { TableColumnDef } from "../common/TanStackTable";
import { InlineLoader, EmptyState } from "../common/states";
import { formatSignedPnl, getPnLTextColor } from "../../utils/ui-helpers";
import * as palette from "@/ui/palette";

interface BacktestHistoryProps {
  onLoad?: () => void;
  active?: boolean;
}

export const HISTORY_TABLE_COLUMN_IDS = [
  "date", "strategy", "symbols", "trades", "win_rate", "pnl", "sharpe", "maxdd", "actions",
] as const;

/**
 * Column budget (fixed layout, px):
 * date 148 (full locale timestamp) + strategy 132 (badge) + symbols 160 (honours the
 * maw=150 truncation) + trades 64 + win_rate 68 + pnl 132 ("+₹12.5K (8.4%)") +
 * sharpe 72 + maxdd 84 + actions 124 (Load + delete) = 984. Nine columns cannot fit a
 * rail-width panel, so the shared table's horizontal scroll + hint affords the overflow
 * and stickyHeader keeps the header pinned — declaring the budget replaces the shared
 * default min-width (max(640, cols×96)) that sized this table by accident.
 */
export const HISTORY_TABLE_MIN_WIDTH = 984;

export function BacktestHistory(props: BacktestHistoryProps) {
  const [history, setHistory] = createSignal<BacktestHistoryItem[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  const loadHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchBacktestHistory();
      setHistory(data);
      setError(null);
    } catch {
      setError("Failed to load backtest history");
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    if (props.active) {
      void loadHistory();
    }
  });

  const handleDelete = async (id: string) => {
    if (window.confirm("Are you sure you want to delete this backtest result?")) {
      const success = await deleteBacktest(id);
      if (success) {
        setHistory((prev) => prev.filter((item) => item.id !== id));
      }
    }
  };

  const handleClearAll = async () => {
    if (
      window.confirm("Are you sure you want to delete ALL backtest history? This cannot be undone.")
    ) {
      const deletePromises = history().map((item) => deleteBacktest(item.id));
      await Promise.all(deletePromises);
      setHistory([]);
    }
  };

  const handleLoad = async (id: string) => {
    try {
      const details = await fetchBacktestDetails(id);
      if (details) {
        setSelectedStrategy(details.strategy_id);
        setParams(details.parameters);
        setDays(details.parameters.days || DEFAULT_DAYS);

        if (details.variation_id) {
          const currentState = getBacktestState();
          const variationExists = currentState.variations.some(
            (v) => v.id === details.variation_id,
          );
          if (variationExists) {
            setSelectedVariationId(details.variation_id);
          }
        }

        setSelectedSymbols(details.symbols);
        setResults(details.results, details.totals);

        if (details.chart_data) {
          setChartDataBatch(details.chart_data);
          const symbols = Object.keys(details.chart_data);
          if (symbols.length > 0) {
            setSelectedChartSymbol(symbols[0]);
          }
        }

        if (props.onLoad) {
          props.onLoad();
        }
      }
    } catch (err) {
      console.error("Failed to load backtest:", err);
      alert("Failed to load backtest details");
    }
  };

  const columns = createMemo<TableColumnDef<BacktestHistoryItem>[]>(() => [
    {
      id: "date",
      header: "Date",
      accessorKey: "created_at",
      size: 148,
      meta: { align: "left" },
      cell: ({ row }) => {
        const created = row.original.created_at ? new Date(row.original.created_at) : null;
        const label = created && !Number.isNaN(created.getTime()) ? created.toLocaleString() : "—";
        return (
          // 148px column minus cell padding leaves ~132px; a full locale timestamp
          // (~147px at sm) hard-clipped mid-glyph. Ellipsis + title instead (D6).
          <div class="flex items-center justify-start"><Text size="sm" ta="left" truncate title={label} className="min-w-0">{label}</Text></div>
        );
      },
    },
    {
      id: "strategy",
      header: "Strategy",
      accessorKey: "strategy_name",
      size: 132,
      meta: { align: "center" },
      cell: ({ row }) => {
        const name = row.original.strategy_name;
        return (
          <div class="flex min-w-0 max-w-full items-center justify-center overflow-hidden">
            <Badge
              variant="light"
              color="primary"
              className="min-w-0 max-w-full [&>span]:min-w-0 [&>span]:truncate"
              title={name}
            >
              {name}
            </Badge>
          </div>
        );
      },
    },
    {
      id: "symbols",
      header: "Symbols",
      accessorKey: "symbols",
      size: 160,
      meta: { align: "left" },
      cell: ({ row }) => {
        const symbols = row.original.symbols ?? [];
        return (
          <div class="flex items-center justify-start">
          <Tooltip label={symbols.join(", ")}>
            <Text size="sm" truncate maw={150} ta="left" title={symbols.join(", ")}>
              {symbols.length} stocks: {symbols.slice(0, 3).join(", ")}
              {symbols.length > 3 ? "..." : ""}
            </Text>
          </Tooltip>
          </div>
        );
      },
    },
    {
      id: "trades",
      header: "Trades",
      accessorFn: (row) => row.metrics.total_trades,
      size: 64,
      meta: { align: "right" },
      cell: ({ row }) => <div class="flex items-center justify-end"><Text size="sm" ta="right" className="font-mono tabular-nums">{row.original.metrics.total_trades}</Text></div>,
    },
    {
      id: "win_rate",
      header: "Win Rate",
      accessorFn: (row) => row.metrics.win_rate,
      size: 68,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.metrics.win_rate;
        return (
          <div class="flex items-center justify-end"><Text size="sm" fw={500} c={val >= 50 ? "success" : "warning"} ta="right" className="font-mono tabular-nums">
            {val.toFixed(1)}%
          </Text></div>
        );
      },
    },
    {
      id: "pnl",
      header: "Net P&L",
      accessorFn: (row) => row.metrics.total_pnl,
      size: 132,
      meta: { align: "right" },
      cell: ({ row }) => {
        const item = row.original;
        const exact = `₹${item.metrics.total_pnl.toLocaleString()} (${item.metrics.total_pnl_pct.toFixed(2)}%)`;
        return (
          <div class="flex items-center justify-end">
            <Text
              size="sm"
              fw={700}
              c={getPnLTextColor(item.metrics.total_pnl)}
              ta="right"
              truncate
              title={exact}
              className="font-mono tabular-nums"
            >
              {formatSignedPnl(item.metrics.total_pnl)} ({item.metrics.total_pnl_pct.toFixed(1)}%)
            </Text>
          </div>
        );
      },
    },
    {
      id: "sharpe",
      header: "Sharpe",
      accessorFn: (row) => row.metrics.sharpe_ratio,
      size: 72,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.metrics.sharpe_ratio;
        return (
          <div class="flex items-center justify-end"><Text size="sm" ta="right" className="font-mono tabular-nums">
            {val != null ? val.toFixed(2) : "—"}
          </Text></div>
        );
      },
    },
    {
      id: "maxdd",
      header: "MaxDD %",
      accessorFn: (row) => row.metrics.max_drawdown_pct,
      size: 84,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.metrics.max_drawdown_pct;
        return (
          <div class="flex items-center justify-end"><Text size="sm" ta="right" className="font-mono tabular-nums">
            {val != null ? `${val.toFixed(1)}%` : "—"}
          </Text></div>
        );
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      size: 124,
      meta: { align: "center" },
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div class="flex items-center justify-center">
          <Group gap={8} className="flex items-center justify-center">
            <Button
              size="xs"
              variant="light"
              leftSection={<IconExternalLink size={14} />}
              onClick={() => handleLoad(item.id)}
              data-testid={`history-load-btn-${item.id}`}
            >
              Load
            </Button>
            <ActionIcon
              variant="subtle"
              color="error"
              onClick={() => handleDelete(item.id)}
              aria-label={`Delete ${item.strategy_name} backtest result`}
              data-testid={`history-delete-btn-${item.id}`}
            >
              <IconTrash size={16} />
            </ActionIcon>
          </Group>
          </div>
        );
      },
    },
  ]);

  const countLabel = () =>
    `${history().length} backtest${history().length === 1 ? "" : "s"} saved`;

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
        <Text size="sm" c="dimmed" truncate className="min-w-0 flex-1" title={countLabel()}>
          {loading() && history().length === 0 ? "Loading history…" : countLabel()}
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
      <Switch>
        <Match when={loading() && history().length === 0}>
          <div class="flex min-h-0 flex-1 items-center justify-center">
            <InlineLoader
              data-testid="backtest-history-loading"
              className="backtest-history-loading"
              size="md"
            />
          </div>
        </Match>
        <Match when={error()}>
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
              description="Run a backtest and save it to see it here."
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
            minTableWidth={HISTORY_TABLE_MIN_WIDTH}
            enableSorting={false}
          />
        </Match>
      </Switch>
    </Stack>
  );
}
