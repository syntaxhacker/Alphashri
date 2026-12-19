import { Text } from "@/ui";
import type { TableColumnDef } from "../common/TanStackTable";
import type { WalkForwardWindowSummary } from "../../types/walkforward";
import { formatPnl, getPnLTextColor } from "../../utils/ui-helpers";

// Window-table columns extracted verbatim from the walk-forward panel draft:
// table-structure.test.ts forbids a new inline `const columns` in a consumer
// file, and a co-located *.columns.tsx is its documented home.
export interface WalkForwardWindowRow extends WalkForwardWindowSummary {
  symbol: string;
  rowKey: string;
}

function fmtWindowTime(value: string): string {
  return value ? value.slice(0, 16).replace("T", " ") : "—";
}

/**
 * Column budget (R19): each `size` is content-based — widest header or
 * widest expected cell at paper's micro type, plus 16px cell padding
 * (8px × 2). Symbol 100 (≤12-char ticker), Window 56 ("Window" header),
 * start times 132 (16-char "2026-01-05 09:15" mono), Train score 104
 * (≤12-char locale number), OOS trades 84 ("OOS trades" header),
 * Test net PnL 96 ("Test net PnL" header / "+₹1234.5K"). The table's
 * min-width is the sum so the declared budget is explicit.
 */
export const WFO_WINDOWS_TABLE_MIN_WIDTH = 704;

export function buildWalkForwardColumns(): TableColumnDef<WalkForwardWindowRow>[] {
  return [
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "symbol",
      size: 100,
      meta: { align: "left" },
      cell: ({ row }) => (
        <div class="flex items-center justify-start">
          <Text fw={500} ta="left">
            {row.original.symbol}
          </Text>
        </div>
      ),
    },
    {
      id: "window_idx",
      header: "Window",
      accessorKey: "window_idx",
      size: 56,
      meta: { align: "right" },
      cell: ({ row }) => (
        <div class="flex items-center justify-end">
          <Text ta="right" className="font-mono tabular-nums">
            {(row.original.window_idx ?? 0) + 1}
          </Text>
        </div>
      ),
    },
    {
      id: "train_start_time",
      header: "Train start",
      accessorKey: "train_start_time",
      size: 132,
      meta: { align: "left" },
      cell: ({ row }) => (
        <div class="flex items-center justify-start">
          <Text ta="left" className="font-mono tabular-nums">
            {fmtWindowTime(row.original.train_start_time)}
          </Text>
        </div>
      ),
    },
    {
      id: "test_start_time",
      header: "Test start",
      accessorKey: "test_start_time",
      size: 132,
      meta: { align: "left" },
      cell: ({ row }) => (
        <div class="flex items-center justify-start">
          <Text ta="left" className="font-mono tabular-nums">
            {fmtWindowTime(row.original.test_start_time)}
          </Text>
        </div>
      ),
    },
    {
      id: "train_score",
      header: "Train score",
      accessorKey: "train_score",
      size: 104,
      meta: { align: "right" },
      cell: ({ row }) => {
        const score = row.original.train_score;
        return (
          <div class="flex items-center justify-end">
            <Text
              ta="right"
              c={score == null || score === 0 ? "dimmed" : getPnLTextColor(score)}
              fw={score != null && score !== 0 ? 600 : undefined}
              className="font-mono tabular-nums"
            >
              {score == null
                ? "—"
                : score.toLocaleString(undefined, { maximumFractionDigits: 2 })}
            </Text>
          </div>
        );
      },
    },
    {
      id: "test_trade_count",
      header: "OOS trades",
      accessorKey: "test_trade_count",
      size: 84,
      meta: { align: "right" },
      cell: ({ row }) => (
        <div class="flex items-center justify-end">
          <Text ta="right" className="font-mono tabular-nums">
            {row.original.test_trade_count ?? 0}
          </Text>
        </div>
      ),
    },
    {
      id: "test_net_pnl",
      header: "Test net PnL",
      accessorKey: "test_net_pnl",
      size: 96,
      meta: { align: "right" },
      cell: ({ row }) => {
        const pnl = row.original.test_net_pnl;
        return (
          <div class="flex items-center justify-end">
            <Text
              ta="right"
              c={pnl == null || pnl === 0 ? "dimmed" : getPnLTextColor(pnl)}
              fw={pnl != null && pnl !== 0 ? 700 : undefined}
              className="font-mono tabular-nums"
            >
              {pnl == null ? "—" : formatPnl(pnl)}
            </Text>
          </div>
        );
      },
    },
  ];
}
