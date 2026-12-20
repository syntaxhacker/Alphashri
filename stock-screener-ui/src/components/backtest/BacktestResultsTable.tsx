import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Text, Box } from "@/ui";
import { FOCUS_RING_INSET } from "@/ui/selection";
import * as palette from "@/ui/palette";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import type { TableColumnDef } from "../common/TanStackTable";
import type { BacktestResult } from "../../types/backtest";
import { getPnLTextColor, getWinRateColor } from "../../utils/ui-helpers";
import { formatPf, formatInrK, formatPnlDisplay, formatNetPct, formatWinRate, roundWinRate, formatDrawdownPct } from "./BacktestSummary";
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
 * Column budget at the default 440px rail (427px client): toggle 28 (the shared
 * paper cell padding is 8px/side, so a 20px column would clip the 12px
 * chevron), Symbol 80, P&L 88, Trades 48, WR 44, PF 40 = 328px, so every
 * primary column renders at scrollLeft 0 inside a fixed-layout table.
 * Secondary stats (TP/SL, expectancy, max drawdown, avg win/loss, win/loss
 * P&L) live in the expandable sub-row — the same TanStackTable pattern as
 * ReplayTradeTable/PaperHistoryTable (toggle column + getRowCanExpand +
 * renderSubComponent). Below ~328px the shared table's own "Scroll →" hint
 * affords the overflow.
 */
export const RESULTS_TABLE_COLUMN_IDS = ["toggle", "symbol", "net_pnl", "trades", "win_rate", "pf"] as const;
export const RESULTS_TABLE_MIN_WIDTH = 356;

/**
 * Selected-row wash. The shared STATE_SELECTED (PRIMARY@12%) leaves NEGATIVE
 * P&L ink at 4.48:1; 8% keeps every ink on the row >= 4.5:1 (NEGATIVE 4.79,
 * POSITIVE 5.07, TEXT 13.4). The 2px PRIMARY inset edge remains the non-colour
 * selection cue, so the lighter wash does not weaken the state.
 */
export const RESULTS_SELECTED_ROW_TINT = palette.alpha(palette.PRIMARY, 0.08);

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
    <span data-testid={props.testid} className="flex min-w-0 items-baseline gap-1">
      <span class="shrink-0 text-fin-text-muted">{props.label}</span>
      {/* The value gets the cell's remaining width, never zero: it ellipsises
          with the full text on hover instead of colliding with the label. */}
      <span className="min-w-0 truncate font-mono tabular-nums" title={props.value}>
        {props.value}
      </span>
    </span>
  );
}

export function BacktestResultsTable(props: BacktestResultsTableProps) {
  // Below this client width PF is the first column to leave the rail; it moves
  // into the expandable detail instead of being clipped at scrollLeft 0.
  const PF_COLUMN_MIN_WIDTH = 360;
  const [narrow, setNarrow] = createSignal(false);
  const [frame, setFrame] = createSignal<HTMLDivElement>();
  onMount(() => {
    const el = frame();
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      // 0 is a detached/headless measurement, not a narrow rail: keep all.
      if (width > 0) setNarrow(width < PF_COLUMN_MIN_WIDTH);
    });
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });

  const columns = createMemo<TableColumnDef<BacktestResult>[]>(() => {
    const all: TableColumnDef<BacktestResult>[] = [
    {
      id: "toggle",
      // The column holds only the expand control; name it for AT without
      // painting a label into the 28px column.
      header: <span class="sr-only">Details</span>,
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
          class={`inline-flex cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-fin-text-muted hover:text-fin-text ${FOCUS_RING_INSET}`}
        >
          {row.isExpanded() ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
        </button>
      ),
    },
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "symbol",
      size: 80,
      meta: { align: "left" },
      cell: ({ row }) => (
        <Text
          fw={500}
          truncate
          title={row.original.symbol}
          data-testid={`symbol-${row.original.symbol}`}
        >
          {row.original.symbol}
        </Text>
      ),
    },
    {
      id: "net_pnl",
      header: () => <NumericHeader label="Net PnL" title="Net profit and loss after trading costs" />,
      accessorKey: "net_pnl",
      size: 88,
      meta: { align: "right" },
      cell: ({ row }) => {
        const val = row.original.net_pnl;
        return (
          <Text c={getPnLTextColor(val, { neutralZero: true })} fw={500} data-testid={`net-pnl-${row.original.symbol}`} className="font-mono tabular-nums">
            {formatPnlDisplay(val)}
          </Text>
        );
      },
    },
    {
      id: "trades",
      header: () => <NumericHeader label="Trades" />,
      accessorKey: "trades",
      size: 48,
      meta: { align: "right" },
      cell: ({ row }) => (
        <Text data-testid={`trades-${row.original.symbol}`} className="font-mono tabular-nums">
          {Number.isFinite(row.original.trades) ? row.original.trades : "—"}
        </Text>
      ),
    },
    {
      id: "win_rate",
      header: () => (
        <NumericHeader label="WR%" title="Win rate — wins ÷ (wins + losses); breakeven trades excluded" />
      ),
      accessorKey: "win_rate",
      size: 44,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        const tradesKnown = r.trades != null && Number.isFinite(r.trades);
        const noTrades = tradesKnown && r.trades === 0;
        // Round once and colour the rounded value: the text "50%" must not be
        // dimmed because the raw value was 49.5, and "40%" must not be red
        // because the raw value was 39.6. A missing/non-finite rate is a dash
        // with no tone, never a red "0%".
        const rounded = noTrades ? null : roundWinRate(r.win_rate);
        return (
          <Text
            c={rounded == null ? undefined : getWinRateColor(rounded)}
            data-testid={`wr-${r.symbol}`}
            className="font-mono tabular-nums"
          >
            {rounded == null ? "—" : formatWinRate(r.win_rate)}
          </Text>
        );
      },
    },
    {
      id: "pf",
      header: () => (
        <NumericHeader label="PF" title="Profit factor — gross profit ÷ |gross loss| (∞ when no losses)" />
      ),
      accessorKey: "pf",
      size: 40,
      meta: { align: "right" },
      cell: ({ row }) => {
        const r = row.original;
        const tradesKnown = r.trades != null && Number.isFinite(r.trades);
        const noTrades = tradesKnown && r.trades === 0;
        return (
          <Text data-testid={`pf-${r.symbol}`} className="font-mono tabular-nums">
            {noTrades
              ? "—"
              : formatPf(r.pf !== undefined ? r.pf : r.profit_factor)}
          </Text>
        );
      },
    },
    ];
    // PF leaves the rail below 360; the expandable detail carries it then.
    return narrow() ? all.filter((column) => column.id !== "pf") : all;
  });

  const renderDetail = (r: BacktestResult) => {
    // Backend canonical 0.0 sentinels (avg_win with no wins, avg_loss with no
    // losses, expectancy/net-pct with no trades) dash here too; gross_loss is
    // a positive magnitude from the backend, shown negative. Only a KNOWN
    // zero-trade row suppresses; an unknown count dashes each metric on its
    // own merits instead of hiding values that may be present.
    const tradesKnown = r.trades != null && Number.isFinite(r.trades);
    const noTrades = tradesKnown && r.trades === 0;
    const showAvgWin = r.avg_win != null && r.avg_win !== 0 && (r.wins == null || r.wins > 0);
    const showAvgLoss = r.avg_loss != null && r.avg_loss !== 0 && (r.losses == null || r.losses > 0);
    const showExpectancy = r.expectancy != null && Number.isFinite(r.expectancy) && !noTrades;
    const maxDD = r.max_drawdown ?? null;
    const showMaxDD =
      maxDD != null &&
      Number.isFinite(maxDD.abs_inr) &&
      !noTrades &&
      !(maxDD.abs_inr === 0 && maxDD.peak_inr <= 0);
    const maxDDPct = formatDrawdownPct(maxDD);
    return (
      <div
        id={`result-detail-${r.symbol}`}
        className="grid grid-cols-2 gap-x-3 gap-y-0 px-2 py-0.5 text-ui-micro leading-4"
        data-testid={`result-detail-${r.symbol}`}
      >
        <DetailItem
          label="TP/SL"
          value={`${r.tp_exits ?? "—"}/${r.sl_exits ?? "—"}`}
          testid={`detail-tpsl-${r.symbol}`}
        />
        <DetailItem
          label="Expectancy"
          value={showExpectancy ? formatPnlDisplay(r.expectancy!) : "—"}
          testid={`detail-expectancy-${r.symbol}`}
        />
        <DetailItem
          label="MaxDD"
          value={showMaxDD ? `${formatInrK(maxDD!.abs_inr)}${maxDDPct ? ` (${maxDDPct})` : " (— of peak)"}` : "—"}
          testid={`detail-maxdd-${r.symbol}`}
        />
        <DetailItem
          label="Avg W/L"
          value={`${showAvgWin ? formatPnlDisplay(r.avg_win!) : "—"} / ${showAvgLoss ? formatPnlDisplay(r.avg_loss!) : "—"}`}
          testid={`detail-avgwl-${r.symbol}`}
        />
        <DetailItem
          label="Win/Loss P&L"
          value={`${r.gross_profit != null && (r.wins == null || r.wins > 0) ? formatPnlDisplay(r.gross_profit) : "—"} / ${r.gross_loss != null && (r.losses == null || r.losses > 0) ? formatPnlDisplay(-Math.abs(r.gross_loss)) : "—"}`}
          testid={`detail-grosspl-${r.symbol}`}
        />
        <DetailItem
          label="Net ÷ traded"
          value={formatNetPct(r.net_pnl_pct)}
          testid={`detail-netpct-${r.symbol}`}
        />
        <Show when={narrow()}>
          <DetailItem
            label="PF"
            value={noTrades ? "—" : formatPf(r.pf !== undefined ? r.pf : r.profit_factor)}
            testid={`detail-pf-${r.symbol}`}
          />
        </Show>
      </div>
    );
  };

  return (
    <Show
      when={props.results.length > 0}
      fallback={
        <Box className="results-empty" data-testid="results-empty">
          <Text c="dimmed" ta="center" py="xs">
            No results yet. Run a backtest.
          </Text>
        </Box>
      }
    >
      <Box id="results-table" className="backtest-results-table flex flex-col flex-1 min-h-0 min-w-0" data-testid="results-table-wrapper">
        <div ref={setFrame} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* The shared hover wash is PRIMARY@7% over SURFACE (1.10:1). The inset
            amber edge is 6.88:1, so hover reads as a shape even in greyscale.
            Scoped to this table; the selected row's inline shadow wins over it. */}
        <style data-testid="results-hover-cue">{`#results-table tbody tr[data-row="stock"]:hover { box-shadow: inset 2px 0 0 ${palette.PRIMARY}; }`}</style>
        {/* paper = governing dense preset for backtest tables; change requires budget re-measure */}
        <TanStackTable<BacktestResult>
          metricsPreset="paper"
          fillContainer
          stickyHeader
          remountChangedRows
          data={props.results}
          columns={columns()}
          dataTestId="results-table"
          ariaLabel="Backtest results by symbol"
          minTableWidth={RESULTS_TABLE_MIN_WIDTH}
          enableSorting
          // One owner: the page holds the sort pair, the table renders it and
          // reports header clicks back. Removal is off so a click always flips
          // the direction the page can represent (a cleared sort would leave
          // the page's state pointing at the old column).
          enableSortingRemoval={false}
          sorting={props.sortColumn ? [{ id: props.sortColumn, desc: props.sortDirection === "desc" }] : []}
          onSortingChange={(next) => {
            const primary = next[0];
            if (primary) props.onSort(primary.id);
          }}
          getRowTestId={(row) => `result-row-${row.symbol}`}
          getRowClassName={(row) => (props.selectedSymbol === row.symbol ? "result-row-selected" : undefined)}
          // Selection is announced, not only painted: aria-current names the
          // row whose chart is showing, and the inset edge survives colour
          // blindness / forced-colours where the 12% tint alone does not.
          getRowAttributes={(row) => ({
            "aria-current": row.symbol === props.selectedSymbol ? "true" : undefined,
          })}
          getRowStyle={(row) =>
            row.symbol === props.selectedSymbol
              ? {
                  // Kebab-case keys: Solid writes style object keys verbatim,
                  // so camelCase would land as an invalid CSS property.
                  "background-color": RESULTS_SELECTED_ROW_TINT,
                  "box-shadow": `inset 2px 0 0 ${palette.PRIMARY}`,
                }
              : undefined
          }
          getRowCanExpand={() => true}
          renderSubComponent={renderDetail}
          onRowClick={(row) => props.onRowClick(row.symbol)}
        />
        </div>
      </Box>
    </Show>
  );
}
