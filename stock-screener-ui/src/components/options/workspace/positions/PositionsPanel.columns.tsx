import { Show } from "solid-js";
import { Badge, Box, Text, ToolbarRow } from "@/ui";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import { PnlText } from "@/components/common/PnlText";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import { OPTIONS_ACCENT, OPTIONS_MUTED, OPTIONS_TEXT, OPTIONS_WARN } from "@/ui/palette";
import type { OptionPaperPosition } from "@/types/optionsPaper";

/** Exact signed rupee amount, matching the replay desk (never `+1.2K`). */
function exactSigned(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function legSummary(position: OptionPaperPosition): string {
  if (position.legs.length === 0) return "—";
  const count = position.legs.length;
  return `${count} ${count === 1 ? "leg" : "legs"} · ${position.legs
    .map((leg) => `${leg.action} ${leg.optType} ${leg.strike.toLocaleString("en-IN")}`)
    .join(" / ")}`;
}

function replayHref(position: OptionPaperPosition): string {
  const query = new URLSearchParams({ underlying: position.underlying, expiry: position.expiry });
  return `/options/replay/${position.id}?${query.toString()}`;
}

export interface PositionsColumnsOptions {
  /** The host decides whether to intercept the replay link. */
  onReplay: (event: MouseEvent, position: OptionPaperPosition) => void;
  close: (position: OptionPaperPosition) => void;
  closing: () => number | null;
  /** Narrow viewport: keep the P&L and the action reachable without scrolling. */
  compact?: boolean;
}

/** Column definitions only; the panel owns selection, filtering and fetching. */
export function createPositionsColumns(
  options: PositionsColumnsOptions,
): TableColumnDef<OptionPaperPosition>[] {
  const columns: TableColumnDef<OptionPaperPosition>[] = [
    {
      id: "structure",
      header: "UNDERLYING / EXPIRY",
      accessorKey: "underlying",
      meta: { align: "left" },
      size: 150,
      cell: ({ row }) => (
        <Box className="flex min-w-0 flex-col">
          <Text size="xs" fw={600} className="truncate">{row.original.underlying}</Text>
          <Text component="span" size="xs" c={OPTIONS_MUTED} className="truncate font-mono tabular-nums">
            {row.original.expiry}
          </Text>
        </Box>
      ),
    },
    {
      id: "status",
      header: "STATUS",
      accessorKey: "status",
      meta: { align: "center" },
      size: 82,
      cell: ({ row }) => (
        <Badge size="sm" variant="outline" color={row.original.status === "open" ? "success" : "neutral"}>
          {row.original.status.toUpperCase()}
        </Badge>
      ),
    },
    {
      id: "legs",
      header: "LEGS",
      accessorFn: legSummary,
      meta: { align: "left" },
      size: 240,
      cell: ({ row }) => (
        <Text size="xs" c={OPTIONS_TEXT} className="truncate">{legSummary(row.original)}</Text>
      ),
    },
    {
      id: "netDebit",
      header: "NET PREM",
      accessorKey: "netDebit",
      meta: { align: "right" },
      size: 96,
      cell: ({ row }) => (
        <Text size="xs" className="font-mono tabular-nums whitespace-nowrap">
          {row.original.netDebit < 0 ? "CREDIT " : "DEBIT "}
          {formatCurrencyCompact(Math.abs(row.original.netDebit))}
        </Text>
      ),
    },
    {
      id: "pnl",
      header: "P&L",
      accessorKey: "totalPnl",
      meta: { align: "right" },
      size: 96,
      cell: ({ row }) => (
        <PnlText value={row.original.totalPnl} size="xs">{exactSigned(row.original.totalPnl)}</PnlText>
      ),
    },
    {
      id: "actions",
      header: "ACTION",
      meta: { align: "center" },
      size: 104,
      cell: ({ row }) => (
        <ToolbarRow gap={4} justify="center" className="min-w-0">
          <a
            href={replayHref(row.original)}
            data-testid={`positions-replay-${row.original.id}`}
            onClick={(event) => options.onReplay(event, row.original)}
            className="font-mono text-ui-micro uppercase hover:underline"
            style={{ color: OPTIONS_ACCENT }}
          >
            Replay
          </a>
          <Show when={row.original.status === "open"}>
            <button
              type="button"
              data-testid={`positions-close-${row.original.id}`}
              disabled={options.closing() === row.original.id}
              onClick={() => options.close(row.original)}
              className="cursor-pointer border-0 bg-transparent p-0 font-mono text-ui-micro uppercase hover:underline disabled:opacity-50"
              style={{ color: OPTIONS_WARN }}
            >
              Close
            </button>
          </Show>
        </ToolbarRow>
      ),
    },
  ];
  if (!options.compact) return columns;
  // At 390 every other column is a sideways scroll away, so the two the
  // trader acts on (P&L, CLOSE/REPLAY) stay next to the underlying instead.
  return columns.filter((column) => column.id === "structure" || column.id === "pnl" || column.id === "actions");
}
