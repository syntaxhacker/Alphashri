import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Badge, Box, Button, Text, ToolbarRow, useMediaQuery, typeSize } from "@/ui";
import {
  TanStackTable,
  type TableColumnDef,
} from "@/components/common/TanStackTable";
import { EmptyState, ErrorAlert, InlineLoader } from "@/components/common/states";
import { PnlText } from "@/components/common/PnlText";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { fetchOptionPaperPositions } from "@/api/optionsPaper";
import {
  getOptionsPaperState,
  setError,
  setLoading,
  setPositions,
  setSelectedPosition,
  subscribe,
} from "@/state/optionsPaper";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import { reducedMotionClass, transitionClass } from "@/pages/options-replay/replayMotion";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import { staleMarkCaption } from "@/components/options/workspace/positions/PositionsPanel.columns";
import { AddLegDialog } from "./AddLegDialog";

const MAX_LEGS = 4;

/** Exact signed rupee amount, matching the replay desk (never `+1.2K`). */
function exactSigned(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function legSummary(position: OptionPaperPosition): string {
  if (position.legs.length === 0) return "—";
  const parts = position.legs.map(
    (leg) => `${leg.action} ${leg.optType} ${leg.strike.toLocaleString("en-IN")}`,
  );
  return `${position.legs.length} legs · ${parts.join(" / ")}`;
}

export function OptionPositionsPanel() {
  const navigate = useNavigate();
  const state = useStoreSnapshot(subscribe, getOptionsPaperState);
  const positions = createMemo(() => state().positions);
  const isCompact = useMediaQuery("(max-width: 639px)");
  // Conservative until measured: happy-dom and pre-layout frames keep the cue.
  const [tableOverflows, setTableOverflows] = createSignal(true);
  let tableWrapEl: HTMLDivElement | undefined;
  // True from first paint until this mount's fetch settles: the shared store's
  // `loading` starts false, so without this the panel flashes its empty state
  // before onMount flips loading on.
  const [bookPending, setBookPending] = createSignal(true);
  const markCaption = createMemo(() => staleMarkCaption(positions()));
  const [addLegOpen, setAddLegOpen] = createSignal(false);
  const selectedPosition = createMemo(
    () => positions().find((row) => row.id === state().selectedPositionId) ?? null,
  );
  const canAddLeg = createMemo(() => {
    const position = selectedPosition();
    return position !== null && position.legs.length < MAX_LEGS;
  });

  onMount(() => {
    setLoading(true);
    void fetchOptionPaperPositions("all")
      .then(setPositions)
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure));
      })
      .finally(() => {
        setLoading(false);
        setBookPending(false);
      });
  });

  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const scroller = tableWrapEl?.querySelector<HTMLElement>(".paper-tanstack-scroll");
      setTableOverflows(scroller ? scroller.scrollWidth > scroller.clientWidth + 2 : true);
    };
    const observer = new ResizeObserver(measure);
    if (tableWrapEl) observer.observe(tableWrapEl);
    measure();
    onCleanup(() => observer.disconnect());
  });

  const positionColumns: TableColumnDef<OptionPaperPosition>[] = [
    {
      id: "structure",
      header: "UNDERLYING / EXPIRY",
      accessorKey: "underlying",
      meta: { align: "left" },
      size: 150,
      cell: ({ row }) => (
        <Box className="flex min-w-0 flex-col">
          <Text size="xs" fw={600} className="truncate">{row.original.underlying}</Text>
          <Text c="dimmed" className="truncate text-ui-micro">{row.original.expiry}</Text>
        </Box>
      ),
    },
    {
      id: "source",
      header: "BOOK",
      accessorKey: "source",
      meta: { align: "center" },
      size: 76,
      cell: ({ row }) => (
        <Badge
          size="sm"
          color={row.original.source === "replay" ? "info" : "primary"}
          variant="light"
          style={{ "font-size": `${typeSize("micro")}px`, height: "18px" }}
        >
          {row.original.source.toUpperCase()}
        </Badge>
      ),
    },
    {
      id: "status",
      header: "STATUS",
      accessorKey: "status",
      meta: { align: "center" },
      size: 84,
      cell: ({ row }) => (
        <Badge
          size="sm"
          color={
            row.original.status === "open"
              ? "success"
              : row.original.status === "expired"
                ? "warning"
                : "neutral"
          }
          variant="light"
          style={{ "font-size": `${typeSize("micro")}px`, height: "18px" }}
        >
          {row.original.status.toUpperCase()}
        </Badge>
      ),
    },
    {
      id: "legs",
      header: "LEGS",
      accessorFn: legSummary,
      meta: { align: "left" },
      size: 260,
      cell: ({ row }) => (
        <Text size="xs" className="truncate">{legSummary(row.original)}</Text>
      ),
    },
    {
      id: "netDebit",
      header: "NET PREM",
      accessorKey: "netDebit",
      meta: { align: "right" },
      size: 110,
      cell: ({ row }) => (
        <Text size="xs" className="font-mono tabular-nums whitespace-nowrap">
          {row.original.netDebit < 0 ? "CREDIT " : "DEBIT "}
          {formatCurrencyCompact(Math.abs(row.original.netDebit))}
        </Text>
      ),
    },
    {
      id: "mark",
      header: "MARK",
      accessorKey: "markSpot",
      meta: { align: "right" },
      size: 90,
      cell: ({ row }) => (
        <Text size="xs" className="font-mono tabular-nums">
          {formatCurrencyCompact(row.original.markSpot)}
        </Text>
      ),
    },
    {
      id: "pnl",
      // Block children, one per line: at 390px the fixed-height nowrap header
      // cell must never let the caption share (or overlap) the P&L line, and
      // the caption wraps inside its cell instead of overflowing nowrap.
      header: () => (
        <span className="block text-right">
          <span className="block" data-testid="option-positions-pnl-header-label">
            P&L
          </span>
          <Show when={markCaption()}>
            {(note) => (
              <span
                data-testid="option-positions-pnl-as-of"
                className="block whitespace-normal break-words font-mono text-ui-micro font-normal normal-case"
              >
                {note()}
              </span>
            )}
          </Show>
        </span>
      ),
      accessorKey: "totalPnl",
      meta: { align: "right" },
      size: 100,
      cell: ({ row }) => (
        <PnlText value={row.original.totalPnl} size="xs">
          {exactSigned(row.original.totalPnl)}
        </PnlText>
      ),
    },
    {
      id: "dte",
      header: "DTE",
      accessorKey: "dte",
      meta: { align: "right" },
      size: 64,
      cell: ({ row }) => (
        <Text size="xs" className="font-mono tabular-nums">{row.original.dte}d</Text>
      ),
    },
  ];

  // At 390 the wide book keeps only the identity, status and P&L columns so
  // the number the trader came for is never behind a sideways scroll.
  const visibleColumns = () =>
    isCompact()
      ? positionColumns.filter((column) =>
          ["structure", "status", "pnl"].includes(String(column.id)))
      : positionColumns;

  return (
    <Box data-testid="option-positions-panel" className="flex min-h-0 min-w-0 flex-col">
      <Box
        data-testid="option-positions-header"
        className="flex shrink-0 flex-col gap-1 border-b border-fin-border-subtle px-4 pb-3 pt-4"
      >
        <Text size="lg" fw={600} className="leading-tight">PAPER BOOK</Text>
        <Text c="dimmed" className="text-ui-micro">
          Simulated option structures · no real capital at risk.
        </Text>
      </Box>

      <ToolbarRow gap={8} justify="flex-end" className="shrink-0 px-4 py-3">
        <Button
          size="sm"
          variant="light"
          className="shrink-0"
          disabled={!canAddLeg()}
          onClick={() => setAddLegOpen(true)}
          data-testid="option-positions-add-leg"
          title={selectedPosition() ? "Add a leg to the selected structure" : "Select a position first"}
        >
          ADD LEG
        </Button>
      </ToolbarRow>

      <Show when={state().error}>
        {(message) => (
          <ErrorAlert
            data-testid="option-positions-error"
            title="Positions unavailable"
            message={message()}
          />
        )}
      </Show>

      <Show when={!state().error && (state().loading || bookPending()) && positions().length === 0}>
        <InlineLoader
          data-testid="option-positions-loading"
          message="Loading option positions…"
          className={`${transitionClass("state")} ${reducedMotionClass()} animate-pulse motion-reduce:animate-none`}
        />
      </Show>

      <Show when={!state().error && !state().loading && !bookPending() && positions().length === 0}>
        <EmptyState
          data-testid="option-positions-empty"
          title="No option positions"
          description="Place a paper trade from the options dock to see it here."
        />
      </Show>

      <Show when={positions().length > 0}>
        <Show when={isCompact() && tableOverflows()}>
        <Box
          data-testid="option-positions-scroll-hint"
          className="flex shrink-0 items-center gap-2 self-start rounded-[4px] border border-fin-border-subtle bg-fin-surface-alt/60 px-2 py-1 sm:hidden"
        >
          <Text component="span" size="xs" aria-hidden="true" className="text-fin-primary">
            ↔
          </Text>
          <Text c="dimmed" className="text-ui-micro">Scroll horizontally for more columns</Text>
        </Box>
        </Show>
        <Box
          ref={(el: HTMLDivElement) => { tableWrapEl = el; }}
          data-testid="option-positions-table-wrap"
          className="min-h-0 min-w-0 flex-1"
        >
          <TanStackTable
            data={positions()}
            columns={visibleColumns()}
            enableSorting={false}
            dataTestId="option-positions-table"
            ariaLabel="Option paper positions"
            dense
            stickyHeader
            fillContainer
            bare
            minTableWidth={isCompact() ? 300 : undefined}
            getRowTestId={(row) => `option-positions-row-${row.id}`}
            onRowClick={(row) => {
              setSelectedPosition(row.id);
              navigate(`/options/replay/${row.id}`);
            }}
            getRowClassName={(row) =>
              `${transitionClass("tile")} ${reducedMotionClass()} ${
                state().selectedPositionId === row.id ? "row-selected" : ""
              }`.trim()
            }
          />
        </Box>
      </Show>

      <AddLegDialog
        opened={addLegOpen()}
        position={selectedPosition()}
        onClose={() => setAddLegOpen(false)}
      />
    </Box>
  );
}
