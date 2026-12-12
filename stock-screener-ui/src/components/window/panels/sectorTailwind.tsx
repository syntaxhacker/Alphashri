import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
  useContext,
  type Accessor,
} from "solid-js";
import { RouterContext, useNavigate } from "@solidjs/router";
import { ActionIcon, Box, Loader, Text } from "@/ui";
import { IconRefresh } from "@/ui/icons";
import { CompactPanel } from "../../common/compact";
import { fetchRotationOverview } from "@/api/rotation";
import { dedupeInFlight } from "@/api/requestDedupe";
import { homeMarketDescriptor, normalizeHomeMarket } from "@/config/homeMarket";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";
import { SectorPeriodMatrix } from "../../market/SectorPeriodMatrix";
import {
  SECTOR_PERIODS,
  sectorPeriodRowsFromAggregates,
} from "../../market/SectorPeriodView";
import type { RotationQuadrant, RotationRow } from "@/types/rotation";
import { ROTATION_QUADRANT_LABELS } from "../../sector/rotationStatus";
import { quadrantChipColors } from "../../sector/rotation/returnVisuals";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "./marketSnapshotHub";

const MATRIX_TEST_ID_PREFIX = "sector-tailwind";

// Mirrors the RankedBoard quadrant chip (rotation/RankedBoard.tsx), which is
// not exported: same classes, labels and colours, owned here because the
// shared matrix rows have no accessory slot to render it through.
const CHIP_CLASS =
  "inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] px-1 py-px text-ui-micro font-bold tracking-[0.3px]";

/** Sector-name key shared by the rotation payload and snapshot aggregates. */
export function normalizeSectorKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

const slugKey = (sector: string): string =>
  sector.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Sector name (normalised) → RRG quadrant. First row wins on duplicate names. */
export function quadrantBySector(
  rows: readonly RotationRow[] | null | undefined,
): Map<string, RotationQuadrant> {
  const bySector = new Map<string, RotationQuadrant>();
  for (const row of rows ?? []) {
    if (!row || typeof row.name !== "string") continue;
    const key = normalizeSectorKey(row.name);
    if (!key || bySector.has(key)) continue;
    if (!(row.quadrant in ROTATION_QUADRANT_LABELS)) continue;
    bySector.set(key, row.quadrant);
  }
  return bySector;
}

/**
 * Project one quadrant chip into each matrix row's label cell. The shared
 * matrix renders rows internally with no per-row accessory prop, so the chip
 * is appended to the label's own flex cell (identified through the matrix's
 * public label testids). Idempotent: a chip already carrying the right
 * quadrant is left untouched, which is what stops the projection observer
 * from retriggering itself, and existing chips ride along when the matrix
 * re-sorts its rows.
 */
export function projectQuadrantChips(
  root: ParentNode,
  quadrants: ReadonlyMap<string, RotationQuadrant>,
): void {
  const labels = root.querySelectorAll(
    `[data-testid^="${MATRIX_TEST_ID_PREFIX}-label-"]`,
  );
  for (const label of Array.from(labels)) {
    const sector = label.getAttribute("title") ?? "";
    const quadrant = quadrants.get(normalizeSectorKey(sector));
    const host = label.parentElement;
    if (!host) continue;
    const chips = Array.from(host.children).filter((child) =>
      child.getAttribute("data-testid")?.startsWith(`${MATRIX_TEST_ID_PREFIX}-chip-`),
    );
    const existing = chips[0] as HTMLElement | undefined;
    for (const extra of chips.slice(1)) extra.remove();
    if (!quadrant) {
      existing?.remove();
      continue;
    }
    const labelText = ROTATION_QUADRANT_LABELS[quadrant];
    const testId = `${MATRIX_TEST_ID_PREFIX}-chip-${slugKey(sector)}`;
    if (
      existing &&
      existing.getAttribute("data-testid") === testId &&
      existing.getAttribute("data-quadrant") === quadrant &&
      existing.textContent === labelText
    ) {
      continue;
    }
    const chip = existing ?? document.createElement("span");
    const colors = quadrantChipColors(quadrant);
    chip.setAttribute("data-testid", testId);
    chip.setAttribute("data-quadrant", quadrant);
    chip.setAttribute("title", `${sector} rotation quadrant: ${labelText}`);
    chip.className = CHIP_CLASS;
    chip.style.backgroundColor = colors.fill;
    chip.style.color = colors.ink;
    chip.textContent = labelText;
    if (!existing) host.appendChild(chip);
  }
}

function SectorTailwindPanel(props: { ctx: Accessor<DockPanelContext> }) {
  // `useNavigate` throws without a Router ancestor, so bare renders (unit
  // tests) get no drill handler instead of crashing — the SectorTable guard.
  const router = useContext(RouterContext);
  const navigate = router ? useNavigate() : undefined;
  const onSelectSector = navigate
    ? (sector: string) => navigate(`/screener/market?sector=${encodeURIComponent(sector)}`)
    : undefined;

  const descriptor = createMemo(() =>
    homeMarketDescriptor(normalizeHomeMarket(props.ctx().market)),
  );
  const universe = () => descriptor().universe;
  const apiMarket = () => descriptor().apiMarket;

  // Shared snapshot hub entry for this universe (the market.heatmap pattern):
  // one poller/stream per universe, several desk panels reading it.
  const [revision, setRevision] = createSignal(0);
  let entry: MarketSnapshotEntry | null = null;
  const attach = () => {
    const next = acquireMarketSnapshot(universe(), { deferCacheUntilEnabled: true });
    if (next === entry) {
      // acquire() already took a ref; the effect and onMount both call attach.
      releaseMarketSnapshot(next);
      return;
    }
    releaseMarketSnapshot(entry);
    entry = next;
    setRevision((n) => n + 1);
  };
  onMount(attach);
  createEffect(on(universe, () => attach()));
  onCleanup(() => releaseMarketSnapshot(entry));

  const liveHook = () => {
    revision();
    return entry?.hook;
  };
  const snapshot = () => liveHook()?.snapshot() ?? null;
  // Unattached (before the mount attach) reads as loading, never empty.
  const isLoading = () => liveHook()?.isLoading() ?? true;
  const snapshotError = () => liveHook()?.error() ?? null;

  const rows = createMemo(() =>
    sectorPeriodRowsFromAggregates(snapshot()?.aggregates, SECTOR_PERIODS),
  );
  const stockCount = createMemo(() => rows().reduce((sum, row) => sum + row.n, 0));
  // The matrix's onSelect is id-based (Rotation rows carry `id`); tailwind
  // rows are keyed by sector name, so the sector rides as the id and the
  // matrix `rowKey` below keeps the slug testids the raw id would replace.
  const matrixRows = createMemo(() =>
    rows().map((row) => ({ ...row, id: row.id ?? row.sector })),
  );

  // Rotation quadrants ride the same deduped flight as the sector.rotation
  // window, so a Swing desk mounting both panels issues one rotation request.
  const [rotationRows, setRotationRows] = createSignal<RotationRow[] | null>(null);
  const [rotationLoading, setRotationLoading] = createSignal(false);
  const [rotationError, setRotationError] = createSignal<string | null>(null);
  const [retryTick, setRetryTick] = createSignal(0);

  createEffect(() => {
    const market = apiMarket();
    // Retry re-runs this effect without changing the market.
    retryTick();
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    setRotationLoading(true);
    setRotationError(null);
    void dedupeInFlight(
      `rotation\u0000${market}\u0000sector`,
      (signal) =>
        fetchRotationOverview({
          market,
          kind: "sector",
          minMembers: 1,
          limit: 48,
          signal,
        }),
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted || response === null) return;
        setRotationRows(response.rows ?? []);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRotationError(err instanceof Error ? err.message : "Failed to load rotation data");
        setRotationRows(null);
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setRotationLoading(false);
      });
  });

  const quadrants = createMemo(() => quadrantBySector(rotationRows()));
  const hasQuadrantMatch = createMemo(() =>
    rows().some((row) => quadrants().has(normalizeSectorKey(row.sector))),
  );
  const rotationNote = createMemo(() => {
    if (rotationError()) return "rotation quadrant unavailable (period medians only)";
    if (hasQuadrantMatch()) return "chip = rotation quadrant";
    if (rotationLoading() || rotationRows() === null) return "rotation quadrant loading…";
    return "no rotation quadrant for these sectors";
  });

  const [matrixRoot, setMatrixRoot] = createSignal<HTMLDivElement>();
  const projectChips = () => {
    const root = matrixRoot();
    if (root) projectQuadrantChips(root, quadrants());
  };
  // Quadrant arrival and row replacement are signal changes; row re-sorts and
  // replacements inside the matrix are DOM changes. The effect covers the
  // first, the observer the second.
  createEffect(() => {
    rows();
    quadrants();
    projectChips();
  });
  createEffect(() => {
    const root = matrixRoot();
    if (!root || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => untrack(() => projectChips()));
    observer.observe(root, { childList: true, subtree: true });
    onCleanup(() => observer.disconnect());
  });

  const refreshAll = () => {
    liveHook()?.refresh(true);
    setRetryTick((n) => n + 1);
  };

  const showError = createMemo(() => snapshotError() !== null && rows().length === 0);
  const showLoading = createMemo(() => isLoading() && rows().length === 0 && !showError());

  return (
    <Box
      data-testid="sector-tailwind-panel"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
    >
      {/* No CompactPanel title: the window chrome renders the spec title
          once, so this header carries only the description + counter. */}
      <CompactPanel
        testId="sector-tailwind-compact"
        description={`${descriptor().benchmarkLabel} · ${descriptor().label}`}
        scrollable
        flush
        action={
          <Box className="flex items-center gap-2">
            <Text
              size="xs"
              c="dimmed"
              className="whitespace-nowrap"
              data-testid="sector-tailwind-count"
            >
              {`${rows().length} sectors · ${stockCount()} stocks`}
            </Text>
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh sector tailwind"
              title="Refresh sector tailwind"
              data-testid="sector-tailwind-refresh"
              onClick={refreshAll}
            >
              <IconRefresh size={14} aria-hidden="true" />
            </ActionIcon>
          </Box>
        }
      >
        {/* The scrollable CompactPanel body is height-bounded, so this h-full
            child lets the matrix's own scroller stay the only scroller. */}
        <Box
          data-testid="sector-tailwind-body"
          className="flex h-full min-h-0 flex-1 flex-col"
        >
          <Show
            when={!showError()}
            fallback={
              <Box
                data-testid="sector-tailwind-error"
                role="alert"
                className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-3 text-center"
              >
                <Text size="xs" fw={600}>
                  Sector tailwind unavailable
                </Text>
                <Text size="xs" c="dimmed">
                  {snapshotError()?.message}
                </Text>
                <button
                  type="button"
                  class="rounded-sm border border-fin-border px-2 text-ui-micro text-fin-text hover:bg-fin-surface-alt"
                  data-testid="sector-tailwind-error-retry"
                  onClick={refreshAll}
                >
                  Retry
                </button>
              </Box>
            }
          >
            <Show
              when={!showLoading()}
              fallback={
                <Box
                  data-testid="sector-tailwind-loading"
                  className="flex min-h-0 flex-1 items-center justify-center gap-2 p-2"
                >
                  <Loader size="sm" />
                  <Text size="xs" c="dimmed">
                    Loading sector tailwind…
                  </Text>
                </Box>
              }
            >
              <Show
                when={rows().length > 0}
                fallback={
                  <Box
                    data-testid="sector-tailwind-empty"
                    className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-2"
                  >
                    <Text size="xs" c="dimmed">
                      No sector period data.
                    </Text>
                    <button
                      type="button"
                      class="rounded-sm border border-fin-border px-2 text-ui-micro text-fin-text hover:bg-fin-surface-alt"
                      data-testid="sector-tailwind-empty-refresh"
                      onClick={refreshAll}
                    >
                      Refresh
                    </button>
                  </Box>
                }
              >
                <div ref={setMatrixRoot} class="flex min-h-0 flex-1 flex-col">
                  <SectorPeriodMatrix
                    rows={matrixRows()}
                    periods={SECTOR_PERIODS}
                    defaultPeriod="1D"
                    extentMode="per-period"
                    testIdPrefix={MATRIX_TEST_ID_PREFIX}
                    rowKey={(row) => slugKey(row.sector)}
                    onSelect={onSelectSector}
                    firstColumnLabel="Sector"
                    className="flex-1 min-h-0"
                    showScrollCue
                    emptyText="No sector period data."
                  />
                </div>
                <Box
                  className="flex shrink-0 items-center gap-2 border-t border-fin-border px-2 py-1"
                  data-testid="sector-tailwind-note"
                >
                  <Text size="xs" c="dimmed" data-testid="sector-tailwind-note-text">
                    median by sector · n = quoted names · colour scaled per column (see ± in
                    headers) ·{" "}
                    <span data-testid="sector-tailwind-note-rotation">{rotationNote()}</span>
                  </Text>
                </Box>
              </Show>
            </Show>
          </Show>
        </Box>
      </CompactPanel>
    </Box>
  );
}

export const SECTOR_TAILWIND_PANEL: DockPanelSpec = {
  id: "sector.tailwind",
  page: "sector",
  title: "SECTOR TAILWIND",
  size: 1,
  minWidth: 360,
  singleton: false,
  requires: [],
  mount: (ctx: Accessor<DockPanelContext>) => <SectorTailwindPanel ctx={ctx} />,
};
