import { createMemo, createSignal, onMount, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Box, Button, Modal, Stack, Text, ToolbarRow, useMediaQuery } from "@/ui";
import { showError, showSuccess } from "@/ui/notifications";
import { TanStackTable } from "@/components/common/TanStackTable";
import { PnlText } from "@/components/common/PnlText";
import { AddLegDialog } from "@/components/options-paper/AddLegDialog";
import { closeOptionPaperPosition, fetchOptionPaperPositions } from "@/api/optionsPaper";
import {
  getOptionsPaperState,
  setError,
  setLoading,
  setPositions,
  setSelectedPosition,
  setStatusFilter,
  subscribe,
  upsertPosition,
} from "@/state/optionsPaper";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { OPTIONS_ACCENT, OPTIONS_BORDER, OPTIONS_MUTED, OPTIONS_TEXT } from "@/ui/palette";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import {
  createPositionsColumns,
  exactSigned,
  legSummary,
  netPremiumText,
  staleMarkCaption,
} from "./PositionsPanel.columns";
import { WorkspacePanel } from "../common/WorkspacePanel";
import { WorkspaceState } from "../common/WorkspaceState";

type BookFilter = "open" | "closed";

export interface PositionsPanelProps {
  /** Inject a book instead of reading the shared paper store (tests, hosts with their own fetch). */
  positions?: readonly OptionPaperPosition[];
  onAddLeg?: (position: OptionPaperPosition) => void;
  onClose?: (position: OptionPaperPosition) => void;
  onReplay?: (position: OptionPaperPosition) => void;
  onBuild?: () => void;
  "data-testid"?: string;
  className?: string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The workspace paper book. It reads the existing position DTOs and API client,
 * filters open/closed in one place, and leaves leg editing to the existing dialog.
 */
export function PositionsPanel(props: PositionsPanelProps) {
  const navigate = useNavigate();
  const state = useStoreSnapshot(subscribe, getOptionsPaperState);
  const [filter, setFilter] = createSignal<BookFilter>("open");
  const [addLegOpen, setAddLegOpen] = createSignal(false);
  const [closing, setClosing] = createSignal<number | null>(null);
  const [closeTarget, setCloseTarget] = createSignal<OptionPaperPosition | null>(null);
  const [localError, setLocalError] = createSignal<string | null>(null);
  // True from first paint until this mount's fetch settles: the shared store's
  // `loading` starts false, so without this the panel flashes its empty state
  // before onMount flips loading on. Injected books never fetch, never pend.
  const [bookPending, setBookPending] = createSignal(!props.positions);
  // Per-status server lists (store mode). The API defaults `status` to open,
  // so one unscoped fetch can never surface closed rows after a reload:
  // open loads on mount, closed loads lazily on first Closed visit, and both
  // are cached here so tab switches (and header counts) reuse them.
  const [openRows, setOpenRows] = createSignal<OptionPaperPosition[] | null>(null);
  const [closedRows, setClosedRows] = createSignal<OptionPaperPosition[] | null>(null);
  const [listPending, setListPending] = createSignal(false);
  const isPending = () =>
    bookPending() || listPending() || (!props.positions && state().loading);

  const visible = createMemo<OptionPaperPosition[]>(() => {
    const byStatus = (rows: readonly OptionPaperPosition[]) =>
      rows.filter((row) => (filter() === "open" ? row.status === "open" : row.status !== "open"));
    // Injected books filter client-side; store mode reads the shared store,
    // which mirrors the current status list (add-leg upserts land there).
    return props.positions ? byStatus(props.positions) : byStatus(state().positions);
  });
  const markCaption = createMemo(() => staleMarkCaption(visible()));
  // Totals over the rows actually on screen (visible list) — loaded data
  // only, no extra fetch. On the closed view these are realised sums.
  const totalPnl = createMemo(() => visible().reduce((sum, row) => sum + row.totalPnl, 0));
  const totalDebit = createMemo(() => visible().reduce((sum, row) => sum + row.netDebit, 0));
  const openCount = createMemo(() =>
    props.positions
      ? props.positions.filter((row) => row.status === "open").length
      : (openRows()?.length ?? 0),
  );
  const closedCount = createMemo(() =>
    props.positions
      ? props.positions.filter((row) => row.status !== "open").length
      : (closedRows()?.length ?? 0),
  );
  const selected = createMemo(() => {
    const pool = props.positions
      ? [...props.positions]
      : [...(openRows() ?? []), ...(closedRows() ?? [])];
    return pool.find((row) => row.id === state().selectedPositionId) ?? visible()[0] ?? null;
  });

  // Container idiom: one controller + sequence token per load; a superseded
  // response (rapid filter switching) must never overwrite the current list.
  let listController: AbortController | null = null;
  let listSeq = 0;
  const loadList = async (status: BookFilter) => {
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    const seq = ++listSeq;
    setListPending(true);
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchOptionPaperPositions(status, controller.signal);
      if (controller.signal.aborted || seq !== listSeq) return;
      if (status === "open") setOpenRows(rows);
      else setClosedRows(rows);
      setStatusFilter(status);
      setPositions(rows);
    } catch (failure) {
      if (controller.signal.aborted || seq !== listSeq) return;
      setError(errorText(failure));
    } finally {
      if (seq === listSeq) {
        setListPending(false);
        setLoading(false);
        setBookPending(false);
      }
    }
  };

  const selectFilter = (next: BookFilter) => {
    if (next === filter()) return;
    setFilter(next);
    if (props.positions) return;
    const cached = next === "open" ? openRows() : closedRows();
    if (cached) {
      listSeq++;
      listController?.abort();
      listController = null;
      setListPending(false);
      setLoading(false);
      setStatusFilter(next);
      setPositions(cached);
      return;
    }
    void loadList(next);
  };

  onMount(() => {
    if (props.positions) return;
    void loadList("open");
  });

  const close = async (position: OptionPaperPosition) => {
    if (closing() !== null) return;
    setLocalError(null);
    setClosing(position.id);
    try {
      const updated = await closeOptionPaperPosition(position.id);
      upsertPosition(updated);
      if (!props.positions) {
        // Keep both cached server lists (and their counts) truthful without
        // a refetch: the row leaves open, joins closed when that list loaded.
        setOpenRows((prev) => (prev ? prev.filter((row) => row.id !== updated.id) : prev));
        setClosedRows((prev) =>
          prev
            ? prev.some((row) => row.id === updated.id)
              ? prev.map((row) => (row.id === updated.id ? updated : row))
              : [updated, ...prev]
            : prev,
        );
        if (filter() === "open") setPositions(openRows() ?? []);
      }
      props.onClose?.(position);
      setCloseTarget(null);
      showSuccess("Position closed", `Closed #${position.id} · ${legSummary(position)}`);
    } catch (failure) {
      const text = errorText(failure);
      setLocalError(text);
      showError("Couldn't close position", text);
    } finally {
      setClosing(null);
    }
  };

  // Modal dismissal (Escape/backdrop/×/Cancel) is a no-op mid-close: the
  // in-flight request owns the outcome, and a failure leaves the dialog up.
  const cancelClose = () => {
    if (closing() !== null) return;
    setCloseTarget(null);
  };
  const confirmClose = () => {
    const target = closeTarget();
    if (!target) return;
    void close(target);
  };

  const isCompact = useMediaQuery("(max-width: 639px)");
  const columns = createMemo(() =>
    createPositionsColumns({
      onReplay: (event, position) => {
        if (!props.onReplay) return;
        event.preventDefault();
        props.onReplay(position);
      },
      requestClose: (position) => setCloseTarget(position),
      closing,
      compact: isCompact(),
    }),
  );

  const message = () => localError() ?? state().error;

  return (
    <WorkspacePanel
      title="Positions"
      kicker={`${visible().length} ${filter()}`}
      data-testid={props["data-testid"] ?? "workspace-positions"}
      className={`h-full min-h-0 min-w-0 ${props.className ?? ""}`}
      actions={
        <Show when={filter() === "open"}>
          <Button
            size="xs"
            variant="subtle"
            data-testid="positions-add-leg"
            disabled={selected()?.status !== "open" || (selected()?.legs.length ?? 0) >= 4}
            onClick={() => {
              props.onAddLeg?.(selected()!);
              setAddLegOpen(true);
            }}
          >
            Add leg
          </Button>
        </Show>
      }
    >
      <Box
        data-testid="positions-content"
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-1.5"
      >
        <Box className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
        <ToolbarRow gap={4} data-testid="positions-filters" className="min-w-0 shrink-0">
          <button
            type="button"
            aria-pressed={filter() === "open"}
            data-testid="positions-filter-open"
            onClick={() => selectFilter("open")}
            className="cursor-pointer border-b-2 bg-transparent px-2 py-1 font-mono text-ui-micro uppercase"
            style={{
              "border-color": filter() === "open" ? OPTIONS_ACCENT : OPTIONS_BORDER,
              color: filter() === "open" ? OPTIONS_TEXT : OPTIONS_MUTED,
            }}
          >
            Open {openCount()}
          </button>
          <button
            type="button"
            aria-pressed={filter() === "closed"}
            data-testid="positions-filter-closed"
            onClick={() => selectFilter("closed")}
            className="cursor-pointer border-b-2 bg-transparent px-2 py-1 font-mono text-ui-micro uppercase"
            style={{
              "border-color": filter() === "closed" ? OPTIONS_ACCENT : OPTIONS_BORDER,
              color: filter() === "closed" ? OPTIONS_TEXT : OPTIONS_MUTED,
            }}
          >
            Closed {closedCount()}
          </button>
        </ToolbarRow>
        </Box>

        <Show when={message()}>
          {(text) => (
            <WorkspaceState
              kind="error"
              message={text()}
              actionLabel="Retry"
              onAction={() => {
                // loadList clears the store error; a close-failure (local)
                // banner needs clearing too or Retry would leave it up.
                setLocalError(null);
                void loadList(filter());
              }}
              className="shrink-0"
              data-testid="positions-error"
            />
          )}
        </Show>

        <Show when={isPending() && visible().length === 0}>
          <WorkspaceState
            kind="loading"
            message="Loading positions…"
            className="min-h-0 flex-1 justify-center"
            data-testid="positions-loading"
          />
        </Show>

        <Show when={!isPending() && visible().length === 0 && !message()}>
          <WorkspaceState
            kind="empty"
            message={filter() === "open" ? "No open positions." : "No closed positions."}
            actionLabel={props.onBuild ? "Build a strategy" : undefined}
            onAction={props.onBuild}
            className="min-h-0 flex-1 justify-center"
            data-testid="positions-empty"
          />
        </Show>

        <Show when={visible().length > 0}>
          <Box
            role="region"
            aria-label="Paper positions — scroll sideways for all columns"
            tabIndex={0}
            data-testid="positions-scroll"
            className="flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-x-auto overflow-y-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
          >
            <Box
              className={
                isCompact()
                  ? "flex min-h-0 min-w-0 flex-1 flex-col"
                  : "flex min-h-0 min-w-[520px] flex-1 flex-col"
              }
            >
              <TanStackTable
                data={visible()}
                columns={columns()}
                dataTestId="positions-table"
                ariaLabel="Paper option positions"
                bare
                // Bare mode puts className on the <table>: it fills the
                // ScrollArea scrollport (rows reach the pinned totals bar);
                // taller content exceeds min-h and scrolls internally.
                className="h-full min-h-full"
                dense
                stickyHeader
                fillContainer
                minTableWidth={isCompact() ? 320 : undefined}
                getRowTestId={(row) => `positions-row-${row.id}`}
                getRowClassName={(row) =>
                  selected()?.id === row.id ? "row-selected" : undefined
                }
                onRowClick={(row) => {
                  setSelectedPosition(row.id);
                  navigate(`/options/replay/${row.id}`);
                }}
              />
            </Box>
          </Box>
        </Show>

        <Show when={visible().length > 0}>
          <Box
            data-testid="positions-totals"
            className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-fin-border pt-1.5"
          >
            <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
              <span className="font-mono text-ui-micro" style={{ color: OPTIONS_MUTED }}>
                TOTAL P&L
              </span>
              <PnlText value={totalPnl()} className="text-ui-body" data-testid="positions-total-pnl">
                {exactSigned(totalPnl())}
              </PnlText>
            </span>
            <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
              <span className="font-mono text-ui-micro" style={{ color: OPTIONS_MUTED }}>
                NET PREM
              </span>
              <span
                data-testid="positions-total-debit"
                className="font-mono text-ui-micro tabular-nums"
                style={{ color: OPTIONS_MUTED }}
              >
                {netPremiumText({ netDebit: totalDebit() })}
              </span>
            </span>
            <Show when={markCaption()}>
              {(note) => (
                <span
                  data-testid="positions-pnl-as-of"
                  className="shrink-0 whitespace-nowrap font-mono text-ui-micro"
                  style={{ color: OPTIONS_MUTED }}
                >
                  {note()}
                </span>
              )}
            </Show>
          </Box>
        </Show>
      </Box>

      <AddLegDialog
        opened={addLegOpen()}
        position={selected()}
        onClose={() => setAddLegOpen(false)}
      />

      <Modal
        opened={closeTarget() !== null}
        onClose={cancelClose}
        title="Close position"
        size="sm"
        padding="md"
        data-testid="positions-close-confirm"
      >
        <Show when={closeTarget()}>
          {(target) => (
            <Stack gap={12}>
              <Text
                size="xs"
                fw={600}
                className="font-mono tabular-nums"
                data-testid="positions-close-confirm-identity"
              >
                {target().underlying} #{target().id} · {target().expiry}
              </Text>
              <Box className="flex flex-col gap-1 font-mono text-ui-micro tabular-nums">
                <span data-testid="positions-close-confirm-legs">{legSummary(target())}</span>
                <span data-testid="positions-close-confirm-net-premium">{netPremiumText(target())}</span>
                <span data-testid="positions-close-confirm-pnl">
                  P&L{" "}
                  <PnlText value={target().totalPnl} size="xs">
                    {exactSigned(target().totalPnl)}
                  </PnlText>
                </span>
              </Box>
              <ToolbarRow gap={8} justify="flex-end">
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="positions-close-confirm-cancel"
                  disabled={closing() !== null}
                  onClick={cancelClose}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  color="negative"
                  data-testid="positions-close-confirm-submit"
                  disabled={closing() !== null}
                  onClick={confirmClose}
                >
                  Close position
                </Button>
              </ToolbarRow>
            </Stack>
          )}
        </Show>
      </Modal>
    </WorkspacePanel>
  );
}

export default PositionsPanel;
