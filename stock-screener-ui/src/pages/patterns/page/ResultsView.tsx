import { For, Show, Suspense, createEffect, createMemo, lazy } from "solid-js";
import { Box, Loader, Text } from "@/ui";
import { cn } from "@/ui/cn";
import { isLiveUniverse } from "@/state/chartPatterns";
import { PatternListView } from "@/components/patterns/PatternListView";
import { PatternNarrowResults } from "@/components/patterns/PatternNarrowResults";
import { PatternSymbolMatrix } from "@/components/patterns/PatternSymbolMatrix";
import { buildTfColumnsUnion } from "@/components/patterns/PatternTfColumnsMatrix";
import { usePatternsNarrow } from "@/components/patterns/narrowLayout";
import { PatternChartSkeleton, PatternGridSkeleton } from "@/components/patterns/PatternSkeleton";
import type { PatternsPageModel } from "./usePatternsPage";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";

// The TF-columns matrix only renders in the "All timeframes" mode; keep its
// code (the union builder stays eager because the result counter uses it) out
// of the route chunk until that mode is actually selected.
const PatternTfColumnsMatrix = lazy(() =>
  import("@/components/patterns/PatternTfColumnsMatrix").then((m) => ({
    default: m.PatternTfColumnsMatrix,
  })),
);

// The chart engine is heavy; only download it once the dock actually opens
// (mirrors the modal instance in PatternsPage). The dock renders this inside
// a Show gate below, so the lazy import never fires on a plain page load.
const PatternFullscreenView = lazy(() =>
  import("@/components/patterns/PatternFullscreenView").then((m) => ({
    default: m.PatternFullscreenView,
  })),
);

// PatternGrid + PatternCard + PatternMiniChart are reachable only from the
// grid surface in prod code, so they stay out of this chunk until the grid
// is actually shown (same Show-gated lazy pattern as the dock above).
const PatternGrid = lazy(() =>
  import("@/components/patterns/PatternGrid").then((m) => ({
    default: m.PatternGrid,
  })),
);

export type ResultsViewModel = Pick<
  PatternsPageModel,
  | "view"
  | "filters"
  | "openFromCard"
  | "filteredMatrixRows"
  | "matrixVisibleTimeframes"
  | "openChartHit"
  | "changeMembers"
  | "fullscreen"
  | "setMatrixOrder"
  | "setListOrder"
  | "filteredLatest"
  | "openSymbolPinned"
  | "prefetchSymbolChart"
  | "showRefresh"
  | "isDesktop"
  | "activeTab"
  | "chartMaximized"
  | "chartViewProps"
  | "pinFullscreen"
  | "stepChart"
  | "activeIndex"
  | "dockSequence"
  | "closeChart"
  | "setChartMaximized"
  | "changeFullscreenAsOf"
> & {
  // Optional so existing model doubles/stories stay valid; the page model
  // always provides them.
  listSorting?: PatternsPageModel["listSorting"];
  setListSorting?: PatternsPageModel["setListSorting"];
  matrixAllActive?: PatternsPageModel["matrixAllActive"];
  matrixAllSections?: PatternsPageModel["matrixAllSections"];
  setGridOrder?: PatternsPageModel["setGridOrder"];
  liveMatrixHits?: PatternsPageModel["liveMatrixHits"];
  retryMatrixSection?: PatternsPageModel["retryMatrixSection"];
  retryFailedSections?: PatternsPageModel["retryFailedSections"];
  resetFilters?: PatternsPageModel["resetFilters"];
  restrictiveFilters?: PatternsPageModel["restrictiveFilters"];
  timeframe?: PatternsPageModel["timeframe"];
  // Live quick status chips: same optional-doubles rule as above; the page
  // model always provides both (universe is read through `isLiveUniverse`,
  // which covers the raw id and the display-label forms).
  universe?: PatternsPageModel["universe"];
  setFilter?: PatternsPageModel["setFilter"];
};

// Live-scope quick filters over `filters.status` (the same values the filter
// rail's status multi-select writes); All clears the status filter.
const LIVE_STATUS_CHIPS: Array<{ id: string; label: string; values: string[] }> = [
  { id: "all", label: "All", values: [] },
  { id: "confirmed", label: "Confirmed", values: ["confirmed"] },
  { id: "forming", label: "Forming", values: ["forming"] },
  { id: "failed", label: "Failed", values: ["failed"] },
];

{}/** Result grid (matrix/list/grid) plus the docked chart rail. */
export function ResultsView(props: { model: ResultsViewModel }) {
  const m = props.model;
  // `showRefresh` already means "a reload is pending after the debounce". The
  // rows are only *stale* when there are painted rows to keep; an empty first
  // load has nothing previous to show. Matrix rows are the painted list there.
  const paintedCount = () =>
    m.matrixAllActive?.() || m.view() === "matrix"
      ? m.filteredMatrixRows().length
      : m.filteredLatest().length;
  const staleResults = () => m.showRefresh() && paintedCount() > 0;
  // A reload is pending and nothing has painted yet: the result count is
  // unknown, not 0, and the surfaces should load instead of claiming empty.
  const pendingFirstPaint = () => m.showRefresh() && paintedCount() === 0;
  // While a load/scan/refresh is pending the refresh chip is the polite region
  // that announces it; the count stays plain text so the two never stack.
  const countIsLive = () => !m.showRefresh();
  const liveScope = () => isLiveUniverse(m.universe?.());
  const chipActive = (values: string[]): boolean => {
    const current = m.filters().status ?? [];
    return current.length === values.length && values.every((value) => current.includes(value));
  };
  // Persistent polite announcement of the *displayed* count for the active
  // surface: the scan-progress region unmounts when idle and ScanStats no
  // longer carries an "In view" counter, so filter/view/TF changes would
  // otherwise be silent. Each branch counts exactly what its surface
  // paints — TF-columns paints the union of section symbols (Σ hit_count
  // double-counts a symbol present on several timeframes and keeps
  // counting symbols a search just removed), matrix paints the filtered
  // rows, list/grid paint the filtered hits — and the view/TF suffix
  // keeps the string different on view/TF changes even when the count
  // stays the same, so the atomic region actually mutates.
  const resultCountLabel = () => {
    // Honest during loading: with nothing painted the count is unknown, and
    // announcing "0" would read as "no patterns" before any result arrived.
    if (pendingFirstPaint()) return "Loading patterns…";
    if (m.matrixAllActive?.()) {
      const n = buildTfColumnsUnion(m.matrixAllSections?.() ?? []).length;
      return `${n} ${n === 1 ? "symbol" : "symbols"} with patterns across all timeframes`;
    }
    if (m.view() === "matrix") {
      const n = m.filteredMatrixRows().length;
      const tfs = m.matrixVisibleTimeframes();
      const tf = tfs.length > 0 ? tfs.join(" + ") : (m.timeframe?.() ?? "");
      return `${n} ${n === 1 ? "symbol" : "symbols"} with patterns${tf ? ` (${tf})` : ""}`;
    }
    const hits = m.filteredLatest();
    const n = hits.length;
    // Visible-TF selection first: a keyboard TF pick can widen the
    // selection without changing the primary/feed, and that change must
    // still mutate the announcement.
    const visibleTfs = m.matrixVisibleTimeframes();
    const tf =
      (visibleTfs.length > 0 ? visibleTfs.join(" + ") : "") ||
      m.timeframe?.() ||
      hits[0]?.timeframe ||
      "";
    const viewName = m.view() === "list" ? "list" : "grid";
    return `${n} ${n === 1 ? "pattern" : "patterns"} in view (${viewName}${tf ? `, ${tf}` : ""})`;
  };
  // The modal restores focus to the element that opened it, but maximizing
  // unmounts that dock (and its expand button) — the restored node is detached.
  // Hand focus back to the dock's expand control once it remounts.
  let wasMaximized = m.chartMaximized();
  createEffect(() => {
    const maximized = m.chartMaximized();
    const collapsed = wasMaximized && !maximized;
    wasMaximized = maximized;
    if (!collapsed) return;
    if (!m.isDesktop() || m.activeTab() !== "scan" || !m.fullscreen()) return;
    queueMicrotask(() => {
      // The docked view is lazy: on a cold collapse its expand control may
      // not have mounted yet, so fall back to the shell (mounted outside the
      // Suspense boundary) rather than dropping focus on <body>.
      const target =
        document.querySelector<HTMLElement>('[data-testid="patterns-chart-expand"]') ??
        document.querySelector<HTMLElement>('[data-testid="patterns-chart-dock-shell"]');
      target?.focus({ preventScroll: true });
    });
  });
  const narrow = usePatternsNarrow();
  // The matrix is symbol-keyed, so each row contributes its best hit to the
  // phone list; the list/grid views already carry one hit per row/card.
  const narrowHits = () =>
    m.matrixAllActive?.() || m.view() === "matrix"
      ? m.filteredMatrixRows().flatMap((row) => (row.best ? [row.best] : []))
      : m.filteredLatest();
  // Snapshot the hit order at chart open: streaming appends must not renumber
  // the stepper, and the label is derivable on the first frame of the open.
  const frozenDock = createMemo<{
    seq: Array<PatternHitDTO | PatternMatrixHitDTO>;
    openKey: string | null;
  }>(
    (prev) => {
      const hit = m.fullscreen()?.hit ?? null;
      if (!hit) return { seq: [], openKey: null };
      const key = fullscreenDedupeKey(hit);
      if (prev?.seq.some((entry) => fullscreenDedupeKey(entry) === key)) return prev;
      return { seq: [...m.dockSequence()], openKey: key };
    },
    { seq: [], openKey: null },
  );
  const frozenPositionLabel = () => {
    const hit = m.fullscreen()?.hit ?? null;
    if (!hit) return undefined;
    const seq = frozenDock().seq;
    const key = fullscreenDedupeKey(hit);
    const index = seq.findIndex((entry) => fullscreenDedupeKey(entry) === key);
    if (index >= 0) return `${formatNumberIN(index + 1)} / ${formatNumberIN(seq.length)}`;
    if (m.activeIndex() < 0) return undefined;
    const total = seq.length || m.dockSequence().length;
    return total > 0 ? `${formatNumberIN(m.activeIndex() + 1)} / ${formatNumberIN(total)}` : undefined;
  };
  // Mounting the lazy dock view is what downloads the chart engine, so the
  // whole dock shell stays unmounted until a hit is opened docked.
  const dockOpen = () =>
    m.isDesktop() && m.activeTab() === "scan" && !!m.fullscreen() && !m.chartMaximized();
  // The grid branch below is the remaining ViewMode; gating on it keeps the
  // lazy grid import from firing for matrix/list/matrix-all surfaces.
  const showGridSurface = () =>
    !m.matrixAllActive?.() && m.view() !== "matrix" && m.view() !== "list";
  return (
    <Box className="flex flex-1 min-h-0 h-0 min-w-0 items-stretch gap-2 overflow-hidden">
      <Box className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
        <Box
          data-testid="patterns-result-count-live"
          role={countIsLive() ? "status" : undefined}
          aria-live={countIsLive() ? "polite" : undefined}
          aria-atomic={countIsLive() ? "true" : undefined}
          className="sr-only"
        >
          {resultCountLabel()}
        </Box>
        <Show when={liveScope() && m.setFilter}>
          <Box
            data-testid="patterns-live-status-chips"
            role="group"
            aria-label="Live status filter"
            className="mb-2 flex shrink-0 items-center gap-1.5"
          >
            <For each={LIVE_STATUS_CHIPS}>
              {(chip) => (
                <button
                  type="button"
                  data-testid={`patterns-live-status-chip-${chip.id}`}
                  aria-pressed={chipActive(chip.values)}
                  onClick={() => m.setFilter?.("status", [...chip.values])}
                  className={cn(
                    "inline-flex h-6 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-fin border px-2 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-fin-primary",
                    chipActive(chip.values)
                      ? "border-fin-primary bg-fin-primary/12 font-semibold text-[var(--ui-badge-primary-text)]"
                      : "border-fin-border bg-fin-surface text-fin-text-muted hover:border-fin-primary hover:text-fin-text",
                  )}
                >
                  {chip.label}
                </button>
              )}
            </For>
          </Box>
        </Show>
        <Show
          when={narrow()}
          fallback={
            m.matrixAllActive?.() ? (
          <Box
            data-testid="patterns-matrix-all"
            role="region"
            aria-label="All timeframes pattern matrix"
            tabIndex={0}
            // `isolate`: the TF-columns' own sticky header/row-header z-indexes
            // (z-10/z-20 in PatternTfColumnsMatrix) must stay capped inside the
            // matrix. Without it they win over the scan toolbar's sticky z-[5]
            // context and paint over its open menus (a timeframe option under
            // the header became unclickable).
            className="isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
          >
            <Suspense fallback={null}>
              <PatternTfColumnsMatrix
                sections={m.matrixAllSections?.() ?? []}
                onSelect={m.openChartHit}
                onRetrySection={m.retryMatrixSection}
                onRetryFailedSections={m.retryFailedSections}
                restrictiveEmpty={m.restrictiveFilters?.() ?? false}
                onClearAllFilters={
                  m.resetFilters ? () => m.resetFilters?.() : undefined
                }
                activeSymbol={m.fullscreen()?.hit?.symbol ?? null}
                liveHits={m.liveMatrixHits?.() ?? []}
              />
            </Suspense>
          </Box>
        ) : m.view() === "matrix" ? (
          <PatternSymbolMatrix
            rows={m.filteredMatrixRows()}
            timeframes={m.matrixVisibleTimeframes()}
            onSelect={m.openChartHit}
            onShowMembers={m.changeMembers}
            activeSymbol={m.fullscreen()?.hit?.symbol ?? null}
            onRowsChange={m.setMatrixOrder}
            onSymbolOpen={m.openSymbolPinned}
            onChartPrefetch={m.prefetchSymbolChart}
            loading={pendingFirstPaint()}
          />
        ) : m.view() === "list" ? (
          <PatternListView
            hits={m.filteredLatest()}
            loading={pendingFirstPaint()}
            onSelect={m.openChartHit}
            onShowMembers={m.changeMembers}
            sort={m.filters().sort}
            sorting={m.listSorting?.()}
            onSortingChange={m.setListSorting}
            activeHit={m.fullscreen()?.hit ?? null}
            onOrderChange={m.setListOrder}
            onSymbolOpen={m.openSymbolPinned}
            onChartPrefetch={m.prefetchSymbolChart}
          />
        ) : (
          <div
            data-testid="patterns-grid-scroll-region"
            data-dock-open={dockOpen() ? "true" : "false"}
            data-scroll="vertical"
            role="region"
            aria-label="Pattern cards, scroll for more results"
            tabIndex={0}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
          >
            <Show when={showGridSurface()}>
              {/* The persistent count region is this surface's polite status,
                  so the chunk skeleton stays visual instead of announcing a
                  second "Loading patterns" region. */}
              <Suspense fallback={<PatternGridSkeleton announce={false} />}>
                <PatternGrid
                  hits={m.filteredLatest()}
                  onSelect={m.openChartHit}
                  onExpand={(hit) => {
                    m.openFromCard(hit);
                    m.setChartMaximized(true);
                  }}
                  onShowMembers={m.changeMembers}
                  activeHit={m.fullscreen()?.hit ?? null}
                  onOrderChange={m.setGridOrder}
                  onSymbolOpen={m.openSymbolPinned}
                  onChartPrefetch={m.prefetchSymbolChart}
                />
              </Suspense>
            </Show>
          </div>
            )
          }
        >
          <PatternNarrowResults
            hits={narrowHits()}
            loading={pendingFirstPaint()}
            onSelect={m.openChartHit}
          />
        </Show>
        <Show when={m.showRefresh()}>
          <Box
            data-testid="patterns-refreshing"
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-1 shadow-sm"
          >
            <Loader size="xs" />
            <Text size="xs" c="dimmed">
              {staleResults() ? "Showing previous results" : "Refreshing"}
            </Text>
          </Box>
        </Show>
      </Box>
      <Show when={dockOpen()}>
        <Box
          data-testid="patterns-chart-dock-shell"
          role="region"
          aria-label="Pattern chart"
          tabIndex={-1}
          className="flex h-full min-h-0 min-w-0 shrink-0 flex-col self-stretch overflow-hidden lg:w-[460px] xl:w-[620px] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
        >
          {/* The chart's LevelBook resource suspends on every symbol change;
              confine it to the dock so a row click never flashes the
              full-page skeleton over the toolbar and results. */}
          <Suspense fallback={<PatternChartSkeleton />}>
            <PatternFullscreenView
              {...m.chartViewProps}
              opened
              docked
              deferBody
              onAsOfChange={undefined}
              onLive={() => m.changeFullscreenAsOf(null, null)}
              onPrev={() => m.stepChart(-1)}
              onNext={() => m.stepChart(1)}
              positionLabel={frozenPositionLabel()}
              onClose={m.closeChart}
              onMaximize={() => m.setChartMaximized(true)}
              pinned={m.fullscreen()?.pinned ?? false}
              onPin={m.pinFullscreen}
            />
          </Suspense>
        </Box>
      </Show>
    </Box>
  );
}
