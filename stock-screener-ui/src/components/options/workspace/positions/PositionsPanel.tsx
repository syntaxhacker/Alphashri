import { createMemo, createSignal, onMount, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Box, Button, ToolbarRow, useMediaQuery } from "@/ui";
import { TanStackTable } from "@/components/common/TanStackTable";
import { AddLegDialog } from "@/components/options-paper/AddLegDialog";
import { closeOptionPaperPosition, fetchOptionPaperPositions } from "@/api/optionsPaper";
import {
  getOptionsPaperState,
  setError,
  setLoading,
  setPositions,
  setSelectedPosition,
  subscribe,
  upsertPosition,
} from "@/state/optionsPaper";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
import { OPTIONS_ACCENT, OPTIONS_BORDER, OPTIONS_MUTED, OPTIONS_TEXT } from "@/ui/palette";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import { createPositionsColumns, staleMarkCaption } from "./PositionsPanel.columns";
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
  const [localError, setLocalError] = createSignal<string | null>(null);
  // True from first paint until this mount's fetch settles: the shared store's
  // `loading` starts false, so without this the panel flashes its empty state
  // before onMount flips loading on. Injected books never fetch, never pend.
  const [bookPending, setBookPending] = createSignal(!props.positions);
  const isPending = () => bookPending() || (!props.positions && state().loading);

  const all = createMemo<OptionPaperPosition[]>(() => [...(props.positions ?? state().positions)]);
  const visible = createMemo(() =>
    all().filter((row) => (filter() === "open" ? row.status === "open" : row.status !== "open")),
  );
  const markCaption = createMemo(() => staleMarkCaption(visible()));
  const openCount = createMemo(() => all().filter((row) => row.status === "open").length);
  const closedCount = createMemo(() => all().filter((row) => row.status !== "open").length);
  const selected = createMemo(
    () => all().find((row) => row.id === state().selectedPositionId) ?? visible()[0] ?? null,
  );

  onMount(() => {
    if (props.positions) return;
    setLoading(true);
    void fetchOptionPaperPositions("all")
      .then(setPositions)
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => {
        setLoading(false);
        setBookPending(false);
      });
  });

  const close = async (position: OptionPaperPosition) => {
    if (closing() !== null) return;
    setLocalError(null);
    setClosing(position.id);
    try {
      const updated = await closeOptionPaperPosition(position.id);
      upsertPosition(updated);
      props.onClose?.(position);
    } catch (failure) {
      setLocalError(errorText(failure));
    } finally {
      setClosing(null);
    }
  };

  const isCompact = useMediaQuery("(max-width: 639px)");
  const columns = createMemo(() =>
    createPositionsColumns({
      onReplay: (event, position) => {
        if (!props.onReplay) return;
        event.preventDefault();
        props.onReplay(position);
      },
      close: (position) => void close(position),
      closing,
      pnlHeaderNote: markCaption,
      compact: isCompact(),
    }),
  );

  const message = () => localError() ?? state().error;

  return (
    <WorkspacePanel
      title="Positions"
      kicker={`${visible().length} ${filter()}`}
      data-testid={props["data-testid"] ?? "workspace-positions"}
      className={`min-h-0 min-w-0 ${props.className ?? ""}`}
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
      <Box className="flex min-h-0 min-w-0 flex-col gap-2">
        <ToolbarRow gap={4} data-testid="positions-filters" className="min-w-0">
          <button
            type="button"
            aria-pressed={filter() === "open"}
            data-testid="positions-filter-open"
            onClick={() => setFilter("open")}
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
            onClick={() => setFilter("closed")}
            className="cursor-pointer border-b-2 bg-transparent px-2 py-1 font-mono text-ui-micro uppercase"
            style={{
              "border-color": filter() === "closed" ? OPTIONS_ACCENT : OPTIONS_BORDER,
              color: filter() === "closed" ? OPTIONS_TEXT : OPTIONS_MUTED,
            }}
          >
            Closed {closedCount()}
          </button>
        </ToolbarRow>

        <Show when={message()}>
          {(text) => <WorkspaceState kind="error" message={text()} data-testid="positions-error" />}
        </Show>

        <Show when={isPending() && visible().length === 0}>
          <WorkspaceState kind="loading" message="Loading positions…" data-testid="positions-loading" />
        </Show>

        <Show when={!isPending() && visible().length === 0}>
          <WorkspaceState
            kind="empty"
            message={filter() === "open" ? "No open positions." : "No closed positions."}
            actionLabel={props.onBuild ? "Build a strategy" : undefined}
            onAction={props.onBuild}
            data-testid="positions-empty"
          />
        </Show>

        <Show when={visible().length > 0}>
          <Box
            role="region"
            aria-label="Paper positions — scroll sideways for all columns"
            tabIndex={0}
            data-testid="positions-scroll"
            className="min-h-0 min-w-0 w-full overflow-x-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
          >
            <Box className={isCompact() ? "min-w-0" : "min-w-[520px]"}>
              <TanStackTable
                data={visible()}
                columns={columns()}
                dataTestId="positions-table"
                ariaLabel="Paper option positions"
                bare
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
      </Box>

      <AddLegDialog
        opened={addLegOpen()}
        position={selected()}
        onClose={() => setAddLegOpen(false)}
      />
    </WorkspacePanel>
  );
}

export default PositionsPanel;
