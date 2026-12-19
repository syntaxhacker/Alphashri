import { createSignal, createMemo, Show } from "solid-js";
import { Text, Badge, ActionIcon, Button, Select, SegmentedControl, Stack } from "@/ui";
import { IconX, IconArrowUp, IconArrowDown, IconDownload, IconFilterOff } from "@/components/common/Icons";
import type { TableColumnDef } from "../common/TanStackTable";
import type { Trade } from "../../types/backtest";
import { formatDateTimeHuman, formatDuration, getPnLTextColor } from "../../utils/ui-helpers";
import { TINT_LOSS_ROW } from "../../config/colors";
import * as palette from "@/ui/palette";
import { TanStackTable } from "../common/TanStackTable";
import { canonicalSide, DEFAULT_TRADE_FILTERS, filterTrades, tradeReason, type TradeFilters } from "./tradeFilters";
import { formatPf } from "./BacktestSummary";
import { tradePatternLabel } from "./tradePattern";
/** Backend `net_pnl_pct` only; `null` when absent (renders "—", sorts last). */
export function tradePnlPct(t: Trade): number | null {
  return Number.isFinite(t.net_pnl_pct) ? t.net_pnl_pct : null;
}

/**
 * Column-width budget (fixed layout, px). Outcome-first order: #, P&L, P&L %,
 * Side, Pattern and Entry Time sum to 414px, inside the table scrollport at
 * the default 440px rail, so the outcome columns and both identifying columns
 * are visible without horizontal scrolling. Entry/Exit time follows
 * immediately. The full 18–19-column table cannot fit any rail width (max
 * 760px), so the TanStackTable horizontal scroll hint affords the rest.
 */
export const TRADE_HISTORY_MIN_WIDTH = 1354;
export const TRADE_HISTORY_MIN_WIDTH_WITH_LEVEL_LO = 1430;

/**
 * Usable table scrollport at the default 440px rail, measured in the running
 * app: 440 − 1 rail border − 10 rail scrollbar gutter − 2 table border −
 * 10 table scrollbar gutter. Both scroll areas reserve their gutter even
 * without a scrollbar (`scrollbar-gutter: stable`), so this is the width the
 * first-screen column budget must fit.
 */
export const TRADE_HISTORY_VIEWPORT_AT_DEFAULT_RAIL = 417;
export const TRADE_HISTORY_COLUMN_IDS = [
  "#", "net_pnl", "net_pnl_pct", "side", "pattern", "entry_time", "exit_time",
  "exit_reason", "quantity", "entry_price", "level_high", "level_low",
  "exit_price", "gross_pnl", "trading_costs", "cumulative_pnl", "sl_price",
  "tp_price", "hold_duration_minutes",
] as const;

/**
 * Cumulative net P&L at each trade's exit, over the FULL trade set in exit
 * order (benchmark P0-4): values stay stable under sort/filter because they
 * are keyed by trade identity, unlike a running sum over displayed rows.
 */
export function cumulativeByTrade(trades: Trade[]): Map<Trade, number> {
  const byExit = [...trades].sort((a, b) => {
    const at = a.exit_time || a.entry_time || "";
    const bt = b.exit_time || b.entry_time || "";
    return at < bt ? -1 : at > bt ? 1 : 0;
  });
  const out = new Map<Trade, number>();
  let running = 0;
  for (const t of byExit) {
    running += t.net_pnl ?? 0;
    out.set(t, running);
  }
  return out;
}

type SortableTradeValue = number | string | null | undefined;

function tradeSortValue(trade: Trade, column: string): SortableTradeValue {
  switch (column) {
    case "entry_time": return trade.entry_time || "";
    case "exit_time": return trade.exit_time || "";
    case "side": return canonicalSide(trade.side);
    case "quantity": return trade.quantity;
    case "entry_price": return trade.entry_price;
    case "exit_price": return trade.exit_price;
    case "level_high":
      // ORB high → S/R R1 → 52W high → legacy 52W entry high → 0. This is the union
      // of both former fallback chains; the table-header path previously stopped at 52W high.
      return trade.or_high ?? trade.r1 ?? trade["52w_high"] ?? (trade as any)["52w_high_entry"] ?? 0;
    case "level_low": return trade.or_low ?? trade.s1 ?? 0;
    case "net_pnl": return trade.net_pnl;
    case "net_pnl_pct": return tradePnlPct(trade);
    case "gross_pnl": return trade.gross_pnl;
    case "trading_costs": return trade.trading_costs;
    case "sl_price": return trade.sl_price ?? null;
    case "tp_price": return trade.tp_price ?? null;
    case "hold_duration_minutes": return trade.hold_duration_minutes;
    case "exit_reason": return trade.exit_reason || "";
    case "pattern": return tradePatternLabel(trade);
    default: return 0; // unknown column → all values equal → stable original order
  }
}

function compareTradeValues(aVal: SortableTradeValue, bVal: SortableTradeValue, direction: "asc" | "desc"): number {
  const desc = direction === "desc";

  if (typeof aVal !== "string" && typeof bVal !== "string") {
    // Numeric metrics: missing/NaN trail in both directions so a null never reads
    // as zero (worst for signed P&L, mid-pack for prices) — matches the shared tables.
    const aMissing = aVal === null || aVal === undefined || (typeof aVal === "number" && Number.isNaN(aVal));
    const bMissing = bVal === null || bVal === undefined || (typeof bVal === "number" && Number.isNaN(bVal));
    if (aMissing || bMissing) {
      if (aMissing && bMissing) return 0;
      return aMissing ? 1 : -1;
    }
    return desc ? (bVal as number) - (aVal as number) : (aVal as number) - (bVal as number);
  }

  // Text columns keep the original localeCompare order, including empty-string placement.
  const aStr = typeof aVal === "string" ? aVal : String(aVal ?? "");
  const bStr = typeof bVal === "string" ? bVal : String(bVal ?? "");
  return desc ? bStr.localeCompare(aStr) : aStr.localeCompare(bStr);
}

/**
 * The single sort used by both the external helper and the table-header path.
 * `cum` lets the table sort by the FULL-set cumulative map it displays, so
 * ordering stays consistent with the on-screen Cum. P&L values under filters;
 * omitted, cumulative is computed over `rows` themselves.
 */
export function sortTradeRows(
  rows: Trade[],
  column: string,
  direction: "asc" | "desc",
  cum?: Map<Trade, number>,
): Trade[] {
  if (column === "cumulative_pnl") {
    const cumMap = cum ?? cumulativeByTrade(rows);
    return [...rows].sort((a, b) =>
      compareTradeValues(cumMap.get(a) ?? null, cumMap.get(b) ?? null, direction),
    );
  }
  return [...rows].sort((a, b) =>
    compareTradeValues(tradeSortValue(a, column), tradeSortValue(b, column), direction),
  );
}

export function sortTrades(trades: Trade[], column: string, direction: "asc" | "desc"): Trade[] {
  return sortTradeRows(trades, column, direction);
}

interface TradeHistoryTableProps {
  symbol: string;
  trades: Trade[];
  sortColumn: string;
  sortDirection: "asc" | "desc";
  onSort: (column: string) => void;
  /** Called with the 1-based trade number (stable across sorting). */
  onRowClick: (tradeNumber: number) => void;
  onClose: () => void;
  /** Optional controlled filter state — when omitted the table manages its own. */
  filters?: TradeFilters;
  onFiltersChange?: (filters: TradeFilters) => void;
}

export function TradeHistoryTable(props: TradeHistoryTableProps) {
  const [internalFilters, setInternalFilters] = createSignal<TradeFilters>(DEFAULT_TRADE_FILTERS);
  const isControlled = () => props.filters !== undefined;
  const active = () => (isControlled() ? props.filters! : internalFilters());
  const setFilters = (next: TradeFilters) => {
    if (!isControlled()) setInternalFilters(next);
    props.onFiltersChange?.(next);
  };
  const sideFilter = () => active().side;
  const resultFilter = () => active().result;
  const reasonFilter = () => active().reason;

  const safeTrades = () => props.trades ?? [];

  const reasons = createMemo(() =>
    Array.from(new Set(safeTrades().map((t) => tradeReason(t)))).sort(),
  );

  const filteredTrades = createMemo(() => filterTrades(safeTrades(), active()));

  const filtersActive = () => sideFilter() !== "ALL" || resultFilter() !== "ALL" || reasonFilter() !== "ALL";

  const cumByTrade = createMemo(() => cumulativeByTrade(safeTrades()));

  const sortedTrades = createMemo(() =>
    sortTradeRows(filteredTrades(), props.sortColumn, props.sortDirection, cumByTrade()),
  );

  const summary = createMemo(() => {
    const trades = filteredTrades();
    const pnl = trades.reduce((sum, t) => sum + t.net_pnl, 0);
    const w = trades.filter((t) => t.net_pnl > 0).length;
    const l = trades.filter((t) => t.net_pnl < 0).length;
    const decided = w + l;
    const wr = decided > 0 ? ((w / decided) * 100).toFixed(1) : "0";
    const grossProfit = trades.reduce((sum, t) => (t.net_pnl > 0 ? sum + t.net_pnl : sum), 0);
    const grossLossAbs = trades.reduce((sum, t) => (t.net_pnl < 0 ? sum - t.net_pnl : sum), 0);
    // PF over the filtered set: null (∞) when profits but no losses, undefined (—) when neither.
    const pf: number | null | undefined =
      grossLossAbs > 0 ? grossProfit / grossLossAbs : grossProfit > 0 ? null : undefined;
    return {
      totalPnl: pnl,
      wins: w,
      losses: l,
      decided,
      winRate: wr,
      pf,
      expectancy: trades.length > 0 ? pnl / trades.length : null,
      avgWin: w > 0 ? grossProfit / w : null,
      avgLoss: l > 0 ? -grossLossAbs / l : null,
    };
  });

  const has52w = () => safeTrades().some(
    (t) => t["52w_high"] !== undefined && t["52w_high"] !== null,
  );

  // Stable 1-based trade numbers by original (unsorted) order. A Map keyed by the
  // trade object avoids `indexOf` stale-closure bugs when the list identity changes.
  const numberByTrade = createMemo(() => {
    const m = new Map<Trade, number>();
    safeTrades().forEach((t, i) => m.set(t, i + 1));
    return m;
  });
  const numberOf = (trade: Trade) => numberByTrade().get(trade) ?? 1;

  const cumOf = (trade: Trade) => cumByTrade().get(trade) ?? 0;

  const exportCsv = () => {
    const headers = ["#", "Entry Time", "Exit Time", "Side", "Pattern", "Qty", "Entry Price", "Level Hi", "Level Lo", "Exit Price", "P&L", "P&L %", "Gross P&L", "Costs", "Cum. P&L", "SL Price", "TP Price", "Hold (min)", "Type"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.join(",")];
    for (const t of sortedTrades()) {
      const levelHi = (t as any).or_high ?? (t as any).r1 ?? t["52w_high"] ?? "";
      const levelLo = (t as any).or_low ?? (t as any).s1 ?? "";
      const pct = tradePnlPct(t);
      lines.push([
        numberOf(t), t.entry_time, t.exit_time, (t as any).side ?? "LONG",
        tradePatternLabel(t), t.quantity,
        t.entry_price, levelHi, levelLo, t.exit_price, t.net_pnl,
        pct != null ? pct.toFixed(2) : "", t.gross_pnl ?? "", t.trading_costs ?? "",
        cumOf(t), t.sl_price ?? "", t.tp_price ?? "",
        t.hold_duration_minutes ?? 0, t.exit_reason,
      ].map(esc).join(","));
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${props.symbol}_trades.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns = createMemo<TableColumnDef<Trade>[]>(() => {
    const cols: TableColumnDef<Trade>[] = [
      {
        id: "#",
        size: 30,
        header: "#",
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => <div class="flex items-center justify-end"><Text size="xs" ta="right">{numberOf(row.original)}</Text></div>,
      },
      {
        id: "pattern",
        accessorFn: (t: Trade) => tradeSortValue(t, "pattern"),
        size: 60,
        header: () => <div class="flex items-center justify-start"><span>Pattern</span></div>,
        meta: { align: "left" },
        cell: ({ row }) => {
          const label = tradePatternLabel(row.original);
          return (
            <div class="flex min-w-0 items-center justify-start">
              {label ? (
                <Text
                  size="xs"
                  fw={500}
                  ta="left"
                  truncate
                  maw={60}
                  title={label}
                  data-testid={`trade-pattern-${numberOf(row.original)}`}
                  className="min-w-0"
                >
                  {label}
                </Text>
              ) : (
                <Text size="xs" c="dimmed" ta="left" data-testid={`trade-pattern-${numberOf(row.original)}`}>
                  —
                </Text>
              )}
            </div>
          );
        },
      },
      {
        id: "entry_time",
        size: 136,
        header: () => <div class="flex items-center justify-start"><span>Entry Time</span></div>,
        accessorKey: "entry_time",
        meta: { align: "left" },
        cell: ({ row }) => {
          const when = formatDateTimeHuman(row.original.entry_time);
          return <div class="flex min-w-0 items-center justify-start"><Text size="xs" ta="left" truncate title={when} className="min-w-0 font-mono tabular-nums">{when}</Text></div>;
        },
      },
      {
        id: "exit_time",
        size: 148,
        header: () => <div class="flex items-center justify-start"><span>Exit Time</span></div>,
        accessorKey: "exit_time",
        meta: { align: "left" },
        cell: ({ row }) => {
          const when = formatDateTimeHuman(row.original.exit_time);
          return <div class="flex min-w-0 items-center justify-start"><Text size="xs" ta="left" truncate title={when} className="min-w-0 font-mono tabular-nums">{when}</Text></div>;
        },
      },
      {
        id: "side",
        accessorFn: (t: Trade) => tradeSortValue(t, "side"),
        size: 64,
        header: () => <div class="flex items-center justify-center"><span>Side</span></div>,
        meta: { align: "center" },
        cell: ({ row }) => {
          const side = canonicalSide(row.original.side);
          return <div class="flex items-center justify-center">{side === "LONG" ? (
            <Text size="xs" c="success" ta="center"><IconArrowUp size={12} style={{ "margin-right": "2px" }} />LONG</Text>
          ) : (
            <Text size="xs" c="error" ta="center"><IconArrowDown size={12} style={{ "margin-right": "2px" }} />SHORT</Text>
          )}</div>;
        },
      },
      {
        id: "quantity",
        accessorFn: (t: Trade) => tradeSortValue(t, "quantity"),
        size: 44,
        header: () => <div class="flex items-center justify-end"><span>Qty</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">{row.original.quantity ?? 0}</Text></div>,
      },
      {
        id: "entry_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "entry_price"),
        size: 76,
        header: () => <div class="flex items-center justify-end"><span>Entry Price</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">₹{(row.original.entry_price ?? 0).toFixed(0)}</Text></div>,
      },
      {
        id: "level_high",
        accessorFn: (t: Trade) => tradeSortValue(t, "level_high"),
        size: 76,
        header: () => <div class="flex items-center justify-end"><span>{has52w() ? "52W High" : "Level Hi"}</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.or_high ?? row.original.r1 ?? row.original["52w_high"] ?? 0;
          return <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">₹{val.toFixed(2)}</Text></div>;
        },
      },
    ];

    if (!has52w()) {
      cols.push({
        id: "level_low",
        accessorFn: (t: Trade) => tradeSortValue(t, "level_low"),
        size: 76,
        header: () => <div class="flex items-center justify-end"><span>Level Lo</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.or_low ?? row.original.s1 ?? 0;
          return <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">₹{val.toFixed(2)}</Text></div>;
        },
      });
    }

    cols.push(
      {
        id: "exit_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "exit_price"),
        size: 76,
        header: () => <div class="flex items-center justify-end"><span>Exit Price</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">₹{(row.original.exit_price ?? 0).toFixed(0)}</Text></div>,
      },
      {
        id: "net_pnl",
        accessorFn: (t: Trade) => tradeSortValue(t, "net_pnl"),
        size: 72,
        header: () => <div class="flex items-center justify-end"><span>P&L</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.net_pnl ?? 0;
          return <div class="flex items-center justify-end"><Text size="xs" fw={600} c={getPnLTextColor(val)} ta="right" data-pnl-sign={val >= 0 ? "pos" : "neg"} className="font-mono tabular-nums">₹{val.toFixed(0)}</Text></div>;
        },
      },
      {
        id: "net_pnl_pct",
        accessorFn: (t: Trade) => tradeSortValue(t, "net_pnl_pct"),
        size: 52,
        header: () => <div class="flex items-center justify-end"><span>%</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const pnlPct = tradePnlPct(row.original);
          if (pnlPct == null) {
            return <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" className="font-mono tabular-nums">—</Text></div>;
          }
          return <div class="flex items-center justify-end"><Text size="xs" c={getPnLTextColor(pnlPct)} ta="right" className="font-mono tabular-nums">{pnlPct >= 0 ? "+" : ""}{pnlPct.toFixed(2)}%</Text></div>;
        },
      },
      {
        id: "gross_pnl",
        accessorFn: (t: Trade) => tradeSortValue(t, "gross_pnl"),
        size: 76,
        header: () => <div class="flex items-center justify-end"><span>Gross</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.gross_pnl;
          if (val == null) return <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" data-testid={`trade-gross-${numberOf(row.original)}`} className="font-mono tabular-nums">—</Text></div>;
          return <div class="flex items-center justify-end"><Text size="xs" c={getPnLTextColor(val)} ta="right" data-testid={`trade-gross-${numberOf(row.original)}`} className="font-mono tabular-nums">₹{val.toFixed(0)}</Text></div>;
        },
      },
      {
        id: "trading_costs",
        accessorFn: (t: Trade) => tradeSortValue(t, "trading_costs"),
        size: 64,
        header: () => <div class="flex items-center justify-end"><span>Costs</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => row.original.trading_costs == null
          ? <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" data-testid={`trade-costs-${numberOf(row.original)}`} className="font-mono tabular-nums">—</Text></div>
          : <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" data-testid={`trade-costs-${numberOf(row.original)}`} className="font-mono tabular-nums">₹{row.original.trading_costs.toFixed(2)}</Text></div>,
      },
      {
        id: "cumulative_pnl",
        size: 88,
        header: () => <div class="flex items-center justify-end"><span title="Cumulative net P&L at exit (all trades, exit order)">Cum. P&L</span></div>,
        accessorFn: (t: Trade) => cumOf(t),
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = cumOf(row.original);
          return <div class="flex items-center justify-end"><Text size="xs" fw={600} c={getPnLTextColor(val)} ta="right" data-testid={`trade-cum-${numberOf(row.original)}`} className="font-mono tabular-nums">₹{val.toFixed(0)}</Text></div>;
        },
      },
      {
        id: "sl_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "sl_price"),
        size: 68,
        header: () => <div class="flex items-center justify-end"><span>SL ₹</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.sl_price;
          if (val == null) return <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" className="font-mono tabular-nums">—</Text></div>;
          return <div class="flex items-center justify-end"><Text size="xs" c="error" ta="right" data-testid={`trade-sl-${numberOf(row.original)}`} className="font-mono tabular-nums">₹{val.toFixed(0)}</Text></div>;
        },
      },
      {
        id: "tp_price",
        accessorFn: (t: Trade) => tradeSortValue(t, "tp_price"),
        size: 68,
        header: () => <div class="flex items-center justify-end"><span>TP ₹</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const val = row.original.tp_price;
          if (val == null) return <div class="flex items-center justify-end"><Text size="xs" c="dimmed" ta="right" className="font-mono tabular-nums">—</Text></div>;
          return <div class="flex items-center justify-end"><Text size="xs" c="success" ta="right" data-testid={`trade-tp-${numberOf(row.original)}`} className="font-mono tabular-nums">₹{val.toFixed(0)}</Text></div>;
        },
      },
      {
        id: "hold_duration_minutes",
        accessorFn: (t: Trade) => tradeSortValue(t, "hold_duration_minutes"),
        size: 52,
        header: () => <div class="flex items-center justify-end"><span>Hold</span></div>,
        meta: { align: "right" },
        cell: ({ row }) => <div class="flex items-center justify-end"><Text size="xs" ta="right" className="font-mono tabular-nums">{formatDuration(row.original.hold_duration_minutes ?? 0)}</Text></div>,
      },
      {
        id: "exit_reason",
        accessorFn: (t: Trade) => tradeSortValue(t, "exit_reason"),
        size: 104,
        header: () => <div class="flex items-center justify-center"><span>Type</span></div>,
        meta: { align: "center" },
        cell: ({ row }) => {
          const reason = row.original.exit_reason ?? "EOD";
          return (
            <div class="flex items-center justify-center">
              <Badge size="xs" variant="filled" color={reason === "TP" ? "success" : reason === "SL" ? "error" : reason === "TRAILING_STOP" ? "warning" : "secondary"}>
                {reason}
              </Badge>
            </div>
          );
        },
      },
    );
    const order = new Map(TRADE_HISTORY_COLUMN_IDS.map((id, index) => [id as string, index]));
    return [...cols].sort(
      (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  });

  const totalPnl = () => summary().totalPnl;
  const winRate = () => summary().winRate;
  const wins = () => summary().wins;
  const decided = () => summary().decided;
  const filteredPf = () => formatPf(summary().pf);
  const filteredExpectancy = () => summary().expectancy;
  const filteredAvgWin = () => summary().avgWin;
  const filteredAvgLoss = () => summary().avgLoss;

  return (
    <Show when={!!props.trades && props.trades.length > 0}>
      <Stack
        id="trade-history-table"
        className="trade-history-panel min-h-0 overflow-hidden p-0"
        data-testid="trade-history-panel"
        h="100%"
        style={{ "min-height": 0, gap: 0 }}
      >
        <Stack
          direction="row"
          align="center"
          className="px-2 py-1 gap-1"
          data-testid="trade-history-header"
          style={{ flex: "0 0 auto", "border-bottom": `1px solid ${palette.BORDER_COLOR}` }}
        >
          <Text size="xs" c="dimmed" truncate title={`${props.symbol} Trades (${props.trades.length})`} className="min-w-0" style={{ "font-weight": 600 }}>
            {props.symbol} Trades ({props.trades.length})
          </Text>
          <div class="flex-1" />
          <Button size="xs" variant="subtle" color="secondary" className="shrink-0" onClick={exportCsv} leftSection={<IconDownload size={12} />} data-testid="export-trades-csv">
            CSV
          </Button>
          <ActionIcon variant="subtle" color="secondary" size="xs" className="shrink-0" onClick={props.onClose} aria-label="Close trade history" data-testid="close-trade-history-btn" title="Close">
            <IconX size={12} />
          </ActionIcon>
        </Stack>

        <div
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-2 py-1"
          data-testid="trade-history-summary"
          style={{ flex: "0 0 auto", "border-bottom": `1px solid ${palette.BORDER_COLOR}` }}
        >
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text size="xs" c="dimmed" className="whitespace-nowrap">P&L</Text>
            <Text size="sm" fw={700} c={getPnLTextColor(totalPnl())} data-testid="trade-summary-pnl" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono whitespace-nowrap">
              {`₹${totalPnl().toFixed(0)}`}
            </Text>
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text
              size="xs"
              c="dimmed"
              className="whitespace-nowrap"
              title={`Win rate (filtered trades, ${props.symbol}) — wins ÷ (wins + losses); breakeven trades excluded`}
            >
              WR
            </Text>
            <Text size="sm" fw={700} data-testid="trade-summary-wr" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono whitespace-nowrap">{winRate()}%</Text>
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text size="xs" c="dimmed" data-testid="trade-summary-wins" className="font-mono tabular-nums whitespace-nowrap">Wins: {wins()}/{decided()}</Text>
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" title="Profit factor over filtered trades — gross profit ÷ |gross loss| (∞ when no losses)">PF</Text>
            <Text size="sm" fw={700} data-testid="trade-summary-pf" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono whitespace-nowrap">{filteredPf()}</Text>
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" title="Expectancy over filtered trades — average net P&L per trade">Exp</Text>
            <Text size="sm" fw={700} c={getPnLTextColor(filteredExpectancy() ?? 0)} data-testid="trade-summary-expectancy" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono whitespace-nowrap">
              {filteredExpectancy() != null ? `₹${filteredExpectancy()!.toFixed(0)}` : "—"}
            </Text>
          </div>
          <div className="flex items-baseline gap-1 whitespace-nowrap">
            <Text size="xs" c="dimmed" className="whitespace-nowrap" title="Average win / average loss over filtered trades (signed)">Avg W/L</Text>
            <Text size="sm" fw={700} data-testid="trade-summary-avgwl" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono whitespace-nowrap">
              {`${filteredAvgWin() != null ? `₹${filteredAvgWin()!.toFixed(0)}` : "—"} / ${filteredAvgLoss() != null ? `₹${filteredAvgLoss()!.toFixed(0)}` : "—"}`}
            </Text>
          </div>
        </div>

        <Stack
          direction="row"
          align="center"
          data-testid="trade-history-filters"
          className="flex-wrap px-2 py-1 gap-1 gap-y-1"
          style={{ flex: "0 0 auto", "border-bottom": `1px solid ${palette.BORDER_COLOR}` }}
        >
          <SegmentedControl
            size="xs"
            value={sideFilter()}
            onChange={(v) => setFilters({ ...active(), side: v })}
            data={[
              { value: "ALL", label: "All" },
              { value: "LONG", label: "Long" },
              { value: "SHORT", label: "Short" },
            ]}
            aria-label="Filter trades by side"
            data-testid="filter-side"
          />
          <SegmentedControl
            size="xs"
            value={resultFilter()}
            onChange={(v) => setFilters({ ...active(), result: v })}
            data={[
              { value: "ALL", label: "All" },
              { value: "WIN", label: "Win" },
              { value: "LOSS", label: "Loss" },
            ]}
            aria-label="Filter trades by result"
            data-testid="filter-result"
          />
          {/* The reason control takes the row's spare width up to 132px (94px of
              content after xs padding + chevron gutter, enough for TRAILING_STOP
              ≈ 93px at 12px) and shrinks toward 96px. Its 110px flex-basis is
              what line breaking sees, so a longer trade count can never push the
              440px filter row onto a second line; the title keeps the exact
              value readable whenever it does truncate. */}
          <div
            class="flex min-w-0 items-center gap-1"
            style={{ flex: "1 1 110px", "min-width": "96px", "max-width": "132px" }}
            title={reasonFilter() === "ALL" ? "All exit types" : reasonFilter()}
          >
            <Select
              size="xs"
              value={reasonFilter()}
              onChange={(value) => setFilters({ ...active(), reason: value as string })}
              data={[{ value: "ALL", label: "All types" }, ...reasons().map((r) => ({ value: r, label: r }))]}
              aria-label="Filter trades by exit type"
              data-testid="filter-reason"
            />
          </div>
          <Text size="xs" c="dimmed" data-testid="filter-count" style={{ "font-variant-numeric": "tabular-nums" }} className="font-mono">
            {filteredTrades().length}/{props.trades.length}
          </Text>
          <Show when={filtersActive()}>
            <ActionIcon
              variant="subtle"
              color="secondary"
              size="xs"
              onClick={() => setFilters(DEFAULT_TRADE_FILTERS)}
              aria-label="Clear filters"
              data-testid="filter-clear"
              title="Clear filters"
            >
              <IconFilterOff size={12} />
            </ActionIcon>
          </Show>
        </Stack>

        <Show
          when={sortedTrades().length > 0}
          fallback={
            <div class="flex-1 flex items-center justify-center py-3">
              <Text size="xs" c="dimmed">No trades match the current filters.</Text>
            </div>
          }
        >
          {/* paper = governing dense preset for backtest tables; change requires budget re-measure */}
          <TanStackTable<Trade>
            metricsPreset="paper"
            dense
            fillContainer
            stickyHeader
            remountChangedRows
            data={sortedTrades()}
            columns={columns()}
            minTableWidth={has52w() ? TRADE_HISTORY_MIN_WIDTH : TRADE_HISTORY_MIN_WIDTH_WITH_LEVEL_LO}
            dataTestId="trade-history-table"
            ariaLabel={`${props.symbol} trades`}
            enableSorting
            enableSortingRemoval={false}
            sorting={[{ id: props.sortColumn, desc: props.sortDirection === "desc" }]}
            onSortingChange={(next) => {
              const first = next[0];
              if (first) props.onSort(first.id);
            }}
            getRowStyle={(row) => ({
              backgroundColor: row.net_pnl >= 0 ? undefined : TINT_LOSS_ROW,
            })}
            getRowTestId={(_row, index) => `trade-history-row-${index}`}
            getRowAttributes={(trade) => ({ "data-trade-number": numberOf(trade) })}
            onRowClick={(row) => props.onRowClick(numberOf(row))}
          />
        </Show>
      </Stack>
    </Show>
  );
}
