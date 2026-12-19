import { createEffect, createMemo, createSignal, lazy, onCleanup, Show, Suspense } from "solid-js";
import { Button } from "@/ui";
import { LocalPanelModal } from "./LocalPanelModal";
import { formatSignedPnl } from "@/utils/ui-helpers";
import type { PaperPosition } from "@/types/paperTrading";
import type { NiftyStrike } from "@/types/niftyReport";
import { buildPositionRows, netPositionPnl } from "./niftyPositions";
import { toneFor } from "./NiftyPositionsDrawer.shared";

const POSITIONS_REFRESH_MS = 30_000;

// The table + greeks body is only mounted when the drawer opens; keeping it
// lazy leaves TanStackTable and the column model out of the shell chunk.
const NiftyPositionsDrawerBody = lazy(() =>
  import("./NiftyPositionsDrawer.body").then((m) => ({ default: m.NiftyPositionsDrawerBody })),
);

interface NiftyPositionsDrawerProps {
  positions: PaperPosition[] | null;
  strikes?: NiftyStrike[];
  onRefresh?: () => void | Promise<void>;
  /** Poll interval override (tests). */
  refreshMs?: number;
}

/**
 * Toolbar POSITIONS button + drawer. The label is `POS {n} · {net P&L}` with a
 * tone dot when the book has legs. The drawer lists every open leg
 * (symbol/opt/strike/side/qty/entry/mark/P&L/stop/target) and the book greeks
 * (Δ Γ Θ V) summed from the live chain, refreshed on open and every 30s.
 */
export function NiftyPositionsDrawer(props: NiftyPositionsDrawerProps) {
  const [open, setOpen] = createSignal(false);
  const refreshMs = () => props.refreshMs ?? POSITIONS_REFRESH_MS;
  const rows = createMemo(() => buildPositionRows(props.positions));
  const netPnl = createMemo(() => netPositionPnl(props.positions));
  const count = () => rows().length;
  const pnlTone = () => toneFor(netPnl());

  // Refresh on open + while open. The panel owns the fetch; a refresh simply
  // re-renders this component with the new book.
  createEffect(() => {
    if (!open() || !props.onRefresh) return;
    void props.onRefresh();
    const id = window.setInterval(() => void props.onRefresh?.(), refreshMs());
    onCleanup(() => window.clearInterval(id));
  });

  const openDrawer = () => setOpen(true);

  return (
    <>
      <Button
        data-testid="nifty-positions-button"
        size="xs"
        variant="subtle"
        title={
          count() > 0
            ? `${count()} open paper position${count() === 1 ? "" : "s"} · net ${formatSignedPnl(netPnl())} — click for the book and greeks`
            : "No open paper positions — click for the paper book"
        }
        onClick={openDrawer}
      >
        <Show when={count() > 0}>
          <span
            data-testid="nifty-positions-dot"
            aria-hidden="true"
            class="shrink-0"
            style={{
              "width": "5px",
              "height": "5px",
              "border-radius": "50%",
              "background-color": pnlTone(),
              "margin-right": "4px",
            }}
          />
        </Show>
        <span class="whitespace-nowrap">
          POS {count()}
          {" · "}
          <span class="font-mono tabular-nums" style={{ color: pnlTone() }}>
            {formatSignedPnl(netPnl())}
          </span>
        </span>
      </Button>

      <LocalPanelModal
        open={open()}
        variant="drawer"
        title="Paper positions — book & greeks"
        onClose={() => setOpen(false)}
      >
        <Suspense fallback={null}>
          <NiftyPositionsDrawerBody positions={props.positions} strikes={props.strikes} />
        </Suspense>
      </LocalPanelModal>
    </>
  );
}
