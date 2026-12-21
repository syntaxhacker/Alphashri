import { Text } from "@/ui";
import type { TableColumnDef } from "../common/TanStackTable";
import type { WalkForwardWindowSummary } from "../../types/walkforward";
import { formatPnl, getPnLTextColor } from "../../utils/ui-helpers";
import { formatChartTimestamp } from "../../utils/istChartTime";

// Window-table columns extracted verbatim from the walk-forward panel draft:
// table-structure.test.ts forbids a new inline `const columns` in a consumer
// file, and a co-located *.columns.tsx is its documented home.
export interface WalkForwardWindowRow extends WalkForwardWindowSummary {
  symbol: string;
  rowKey: string;
}

export function fmtWindowTime(value: string | undefined): string {
  return value ? value.slice(0, 16).replace("T", " ") : "—";
}

export function fmtParamValue(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? String(value)
      : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  if (typeof value === "boolean") return value ? "on" : "off";
  return String(value);
}

export function fmtChosenParams(params: Record<string, unknown> | undefined): string {
  const entries = Object.entries(params ?? {});
  if (entries.length === 0) return "—";
  return entries.map(([key, value]) => `${key}=${fmtParamValue(value)}`).join(" · ");
}

function fmtScore(score: number | null | undefined): string {
  return score == null
    ? "—"
    : score.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/**
 * Everything the five compact columns cannot show, on the row title:
 * the in-sample train score and the params the train window chose.
 */
export function walkForwardRowTitle(row: WalkForwardWindowRow): string {
  return `In-sample: ${fmtScore(row.train_score)} · Params: ${fmtChosenParams(row.chosen_params)}`;
}

/**
 * Column budget (R19): each `size` is content-based at paper's micro type,
 * plus cell padding (6px × 2). Symbol 80 (≤10-char ticker), Win 40,
 * Test start 122 (16-char "2026-01-05 09:15" mono measured at 122px),
 * OOS 56, Test net 72 ("+₹1234.5K"). The table's 380px floor leaves a little
 * breathing room over the 370px column sum so a narrow rail never squeezes
 * the mono dates.
 */
export const WFO_WINDOWS_TABLE_MIN_WIDTH = 380;

export function buildWalkForwardColumns(): TableColumnDef<WalkForwardWindowRow>[] {
  return [
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "symbol",
      size: 80,
      meta: { align: "left" },
      cell: ({ row }) => (
        <div class="flex items-center justify-start">
          <Text ta="left" truncate>
            {row.original.symbol ?? ""}
          </Text>
        </div>
      ),
    },
    {
      id: "window_idx",
      header: <span title="Window">Win</span>,
      accessorKey: "window_idx",
      size: 40,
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
      id: "test_start_time",
      header: "Test start",
      accessorKey: "test_start_time",
      size: 122,
      meta: { align: "left" },
      cell: ({ row }) => {
        const iso = row.original.test_start_time ?? "";
        const text = iso ? formatChartTimestamp(iso) : "";
        return (
          <div class="flex min-w-0 items-center justify-start">
            <Text ta="left" truncate title={iso} className="min-w-0 font-mono tabular-nums">
              {text}
            </Text>
          </div>
        );
      },
    },
    {
      id: "test_trade_count",
      header: <span title="OOS trades">OOS</span>,
      accessorKey: "test_trade_count",
      size: 56,
      meta: { align: "right" },
      cell: ({ row }) => {
        const count = row.original.test_trade_count;
        return (
          <div class="flex items-center justify-end">
            <Text ta="right" className="font-mono tabular-nums">
              {count == null ? "—" : count}
            </Text>
          </div>
        );
      },
    },
    {
      id: "test_net_pnl",
      header: "Test net",
      accessorKey: "test_net_pnl",
      size: 72,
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
              {pnl == null ? "—" : pnl === 0 ? "₹0" : formatPnl(pnl)}
            </Text>
          </div>
        );
      },
    },
  ];
}
