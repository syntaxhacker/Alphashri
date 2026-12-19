import { createMemo, Show } from "solid-js";
import { Text, Box } from "@/ui";
import * as palette from "@/ui/palette";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import type { TableColumnDef } from "../common/TanStackTable";
import type { BacktestResult } from "../../types/backtest";
import { getPnLTextColor, getWinRateColor } from "../../utils/ui-helpers";
import { formatPf, formatInrK, formatPnlDisplay } from "./BacktestSummary";
import { TanStackTable } from "../common/TanStackTable";

interface BacktestResultsTableProps {
  results: BacktestResult[];
  selectedSymbol: string | null;
  sortColumn: string;
  sortDirection: "asc" | "desc";
  onRowClick: (symbol: string) => void;
  onSort: (column: string) => void;
}

/**
 * Column budget at the default 440px rail (427px client): the five primary
 * columns plus the expand toggle sum to 356px, so all render at scrollLeft 0
 * inside a fixed-layout table. Secondary stats (TP/SL, expectancy, max drawdown,
 * avg win/loss, gross profit/loss) live in the expandable sub-row — the same
 * TanStackTable pattern as ReplayTradeTable/PaperHistoryTable (toggle column +
 * getRowCanExpand + renderSubComponent). Below ~356px the shared table's own
 * "Scroll →" hint affords the overflow.
 */
export const RESULTS_TABLE_COLUMN_IDS = ["toggle", "symbol", "net_pnl", "trades", "win_rate", "pf"] as const;
export const RESULTS_TABLE_MIN_WIDTH = 356;

/**
 * Right-aligned numeric header. The shared header renderer appends the sort
 * arrow to the `th` after the label, so an inline label is pushed off the
 * column's right edge by the arrow's width whenever the column is the active
 * sort. Floating the label right keeps it on the same edge as the values and
 * lets the arrow sit to its left; a block-level wrapper would instead drop the
 * arrow onto a second line and grow the header row.
 */
function NumericHeader(props: { label: string; title?: string }) {
  return (
    <div class="flex items-center justify-end pl-1" style={{ float: "right" }}>
      <span title={props.title}>{props.label}</span>
    </div>
  );
}

function DetailItem(props: { label: string; value: string; testid: string }) {
  return (
    <span data-testid={props.testid} className="inline-flex items-baseline gap-1 whitespace-nowrap">
      <span style={{ color: palette.TEXT_MUTED }}>{props.label}</span>
      <span className="font-mono tabular-nums">{props.value}</span>
    </span>
  );
}

export function BacktestResultsTable(props: BacktestResultsTableProps) {
  const columns = createMemo<TableColumnDef<BacktestResult>[]>(() => [
    {
      id: "toggle",
      header: "",
      enableSorting: false,
      size: 28,
      meta: { align: "center" },
      cell: ({ row }) => (
        // Native button: keyboard-focusable and Enter/Space-activatable
        // (role="button" Box was mouse-only).
        <button
          type="button"
          aria-expanded={row.isExpanded()}
          aria-controls={`result-detail-${row.original.symbol}`}
          aria-label={
            row.isExpanded()
              ? `Collapse details for ${row.original.symbol}`
              : `Expand details for ${row.original.symbol}`
          }
          onClick={(e: MouseEvent) => {
            e.stopPropagation();
            row.toggle();
          }}
          data-testid={`result-toggle-${row.original.symbol}`}
          class="inline-flex cursor-pointer items-center justify-center"
          style={{ color: palette.TEXT_MUTED, background: "transparent", border: "none", padding: "0px" }}
        >
          {row.isExpanded() ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </button>
      ),
    },
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "symbol",
      size: 84,
      meta: { align: "left" },
      cell: ({ row }) => (
        <div class="flex items-center justify-start">
          <Text fw={500} data-testid={`symbol-${row.original.symbol}`} ta="left">
            {row.original.symbol}
          </Text>
        </div>
      ),
    },
    {
      id: "net_pnl",
      header: () => <NumericHeader label="Net PnL" />,
      accessorKey: "net_pnl",
      size: 88,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.net_pnl;
        return (
          <div class="flex items-center justify-end">
            <Text c={getPnLTextColor(val)} fw={500} data-testid={`net-pnl-${row.original.symbol}`} ta="right" className="font-mono tabular-nums">
              {formatPnlDisplay(val)}
            </Text>
          </div>
        );
      },
    },
    {
      id: "trades",
      header: () => <NumericHeader label="Trades" />,
      accessorKey: "trades",
      size: 56,
      meta: { align: "right" },
      cell: ({ row }) => (
        <div class="flex items-center justify-end">
          <Text data-testid={`trades-${row.original.symbol}`} ta="right" className="font-mono tabular-nums">
            {row.original.trades}
          </Text>
        </div>
      ),
    },
    {
      id: "win_rate",
      header: () => <NumericHeader label="WR%" />,
      accessorKey: "win_rate",
      size: 52,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.win_rate;
        const noTrades = (row.original.trades ?? 0) === 0;
        return (
          <div class="flex items-center justify-end">
            <Text c={noTrades ? undefined : getWinRateColor(val)} data-testid={`wr-${row.original.symbol}`} ta="right" className="font-mono tabular-nums">
              {noTrades ? "—" : `${(val ?? 0).toFixed(0)}%`}
            </Text>
          </div>
        );
      },
    },
    {
      id: "pf",
      header: () => (
        <NumericHeader label="PF" title="Profit factor — gross profit ÷ |gross loss| (∞ when no losses)" />
      ),
      accessorKey: "pf",
      size: 48,
      meta: { align: "right" },
      cell: ({ row }) => (
        <div class="flex items-center justify-end">
          <Text data-testid={`pf-${row.original.symbol}`} ta="right" className="font-mono tabular-nums">
            {(row.original.trades ?? 0) === 0
              ? "—"
              : formatPf(row.original.pf !== undefined ? row.original.pf : row.original.profit_factor)}
          </Text>
        </div>
      ),
    },
  ]);

  const renderDetail = (r: BacktestResult) => {
    // Backend canonical 0.0 sentinels (avg_win with no wins, avg_loss with no
    // losses, expectancy/net-pct with no trades) dash here too; gross_loss is
    // a positive magnitude from the backend, shown negative.
    const hasTrades = (r.trades ?? 0) > 0;
    const showAvgWin = r.avg_win != null && r.avg_win !== 0 && (r.wins == null || r.wins > 0);
    const showAvgLoss = r.avg_loss != null && r.avg_loss !== 0 && (r.losses == null || r.losses > 0);
    const showMaxDD =
      r.max_drawdown != null &&
      hasTrades &&
      !(r.max_drawdown.abs_inr === 0 && r.max_drawdown.peak_inr <= 0);
    return (
      <div
        id={`result-detail-${r.symbol}`}
        className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2 py-1 text-ui-micro"
        data-testid={`result-detail-${r.symbol}`}
      >
        <DetailItem
          label="TP/SL"
          value={`${r.tp_exits ?? "—"}/${r.sl_exits ?? "—"}`}
          testid={`detail-tpsl-${r.symbol}`}
        />
        <DetailItem
          label="Expectancy"
          value={r.expectancy != null && hasTrades ? formatPnlDisplay(r.expectancy) : "—"}
          testid={`detail-expectancy-${r.symbol}`}
        />
        <DetailItem
          label="MaxDD"
          value={
            showMaxDD
              ? `${formatInrK(r.max_drawdown!.abs_inr)}${r.max_drawdown!.pct != null && (r.max_drawdown!.pct > 0 || r.max_drawdown!.abs_inr === 0) ? ` (${r.max_drawdown!.pct.toFixed(1)}% of peak)` : " (— of peak)"}`
              : "—"
          }
          testid={`detail-maxdd-${r.symbol}`}
        />
        <DetailItem
          label="Avg W/L"
          value={`${showAvgWin ? formatPnlDisplay(r.avg_win!) : "—"} / ${showAvgLoss ? formatPnlDisplay(r.avg_loss!) : "—"}`}
          testid={`detail-avgwl-${r.symbol}`}
        />
        <DetailItem
          label="Gross P/L"
          value={`${r.gross_profit != null && (r.wins == null || r.wins > 0) ? formatPnlDisplay(r.gross_profit) : "—"} / ${r.gross_loss != null && (r.losses == null || r.losses > 0) ? formatPnlDisplay(-Math.abs(r.gross_loss)) : "—"}`}
          testid={`detail-grosspl-${r.symbol}`}
        />
        <DetailItem
          label="Net ÷ traded"
          value={r.net_pnl_pct != null && hasTrades ? `${r.net_pnl_pct.toFixed(1)}%` : "—"}
          testid={`detail-netpct-${r.symbol}`}
        />
      </div>
    );
  };

  return (
    <Show
      when={props.results && props.results.length > 0}
      fallback={
        <Box className="results-empty" data-testid="results-empty">
          <Text c="dimmed" ta="center" py="md">
            No results yet. Run a backtest.
          </Text>
        </Box>
      }
    >
      <Box id="results-table" className="backtest-results-table flex flex-col flex-1 min-h-0 min-w-0" data-testid="results-table-wrapper">
        {/* paper = governing dense preset for backtest tables; change requires budget re-measure */}
        <TanStackTable<BacktestResult>
          metricsPreset="paper"
          fillContainer
          dense
          stickyHeader
          remountChangedRows
          data={props.results}
          columns={columns()}
          dataTestId="results-table"
          ariaLabel="Backtest results by symbol"
          minTableWidth={RESULTS_TABLE_MIN_WIDTH}
          enableSorting
          initialState={{ sorting: [{ id: props.sortColumn, desc: props.sortDirection === "desc" }] }}
          getRowTestId={(row) => `result-row-${row.symbol}`}
          getRowClassName={(row) => (props.selectedSymbol === row.symbol ? "result-row-selected" : undefined)}
          getRowStyle={(row) => ({
            backgroundColor: row.symbol === props.selectedSymbol ? palette.STATE_SELECTED : undefined,
          })}
          getRowCanExpand={() => true}
          renderSubComponent={renderDetail}
          onRowClick={(row) => props.onRowClick(row.symbol)}
        />
      </Box>
    </Show>
  );
}
