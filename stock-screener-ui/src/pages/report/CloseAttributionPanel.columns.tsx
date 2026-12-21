import type { TableColumnDef } from "@/components/common/TanStackTable";
import { NumCell, SymbolCell } from "@/components/common/tableCells";
import type { CloseAttributionRow } from "@/api/closeAttribution";

export interface CloseAttributionTableRow extends CloseAttributionRow {
  rank: number;
}

/** Two decimals with grouping; `toFixed` keeps a minus on values that round to zero. */
export function formatAttributionFixed(value: number): string {
  const fixed = value.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return fixed === "-0.00" ? "0.00" : fixed;
}

/** Signed point value that never renders a negative zero. */
export function formatAttributionPoints(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = value.toFixed(2);
  if (rounded === "-0.00" || rounded === "0.00") return "0.00";
  return `${value > 0 ? "+" : ""}${rounded}`;
}

/** Signed percentage that never renders a negative zero. */
export function formatAttributionPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = value.toFixed(2);
  if (rounded === "-0.00" || rounded === "0.00") return "0.00%";
  return `${value > 0 ? "+" : ""}${rounded}%`;
}

export function createCloseAttributionColumns(
  onOpenSymbol: (symbol: string) => void,
): TableColumnDef<CloseAttributionTableRow>[] {
  return [
    {
      id: "rank",
      header: "RANK",
      accessorKey: "rank",
      size: 52,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.rank}
          fw={600}
          tone="dimmed"
          format={(v) => String(v)}
        />
      ),
    },
    {
      id: "symbol",
      header: "SYMBOL",
      accessorKey: "symbol",
      size: 120,
      meta: { align: "left" },
      cell: ({ row }) => (
        <SymbolCell symbol={row.original.symbol} onOpen={onOpenSymbol} />
      ),
    },
    {
      id: "ref_price",
      header: "REF",
      accessorKey: "ref_price",
      size: 100,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.ref_price}
          fw={600}
          format={formatAttributionFixed}
        />
      ),
    },
    {
      id: "close_price",
      header: "CLOSE",
      accessorKey: "close_price",
      size: 100,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.close_price}
          fw={600}
          format={formatAttributionFixed}
        />
      ),
    },
    {
      id: "change_pct",
      header: "MOVE %",
      accessorKey: "change_pct",
      size: 90,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.change_pct}
          signed
          fw={700}
          format={formatAttributionPct}
        />
      ),
    },
    {
      id: "weight_pct",
      header: "WEIGHT %",
      accessorKey: "weight_pct",
      size: 92,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.weight_pct}
          fw={600}
          format={formatAttributionFixed}
        />
      ),
    },
    {
      id: "contribution_points",
      header: "POINTS",
      accessorKey: "contribution_points",
      size: 92,
      meta: { align: "right" },
      cell: ({ row }) => (
        <NumCell
          value={row.original.contribution_points}
          signed
          fw={700}
          format={formatAttributionPoints}
        />
      ),
    },
  ];
}
