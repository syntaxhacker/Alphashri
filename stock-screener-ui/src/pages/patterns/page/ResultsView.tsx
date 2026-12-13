import { Show, Suspense, createEffect, createMemo, lazy } from "solid-js";
import { Box, Loader, Text } from "@/ui";
import { PatternGrid } from "@/components/patterns/PatternGrid";
import { PatternListView } from "@/components/patterns/PatternListView";
import { PatternNarrowResults } from "@/components/patterns/PatternNarrowResults";
import { PatternSymbolMatrix } from "@/components/patterns/PatternSymbolMatrix";
import { PatternTfColumnsMatrix } from "@/components/patterns/PatternTfColumnsMatrix";
import { usePatternsNarrow } from "@/components/patterns/narrowLayout";
import { PatternChartSkeleton } from "@/components/patterns/PatternSkeleton";
import type { PatternsPageModel } from "./usePatternsPage";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { PatternHitDTO } from "@/types/chartPatterns";

// The chart engine is heavy; only download it once the dock actually opens
// (mirrors the modal instance in PatternsPage). The dock renders this inside
// a Show gate below, so the lazy import never fires on a plain page load.
const PatternFullscreenView = lazy(() =>
  import("@/components/patterns/PatternFullscreenView").then((m) => ({
    default: m.PatternFullscreenView,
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
  matrixAllActive?: PatternsPageModel["matrixAllActive"];
  matrixAllSections?: PatternsPageModel["matrixAllSections"];
  retryMatrixSection?: PatternsPageModel["retryMatrixSection"];
};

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
  // Persistent polite announcement of the visible result count: the scan
  // progress live region unmounts when idle, so filter/view changes would
  // otherwise be silent to screen readers. ScanStats' "In view" cell is
  // static text with no live semantics.
  const resultCountLabel = () => {
    if (m.matrixAllActive?.()) {
      const total = (m.matrixAllSections?.() ?? []).reduce((sum, s) => sum + s.count, 0);
      return `${total} ${total === 1 ? "pattern" : "patterns"} across all timeframes`;
    }
    if (m.view() === "matrix") {
      const n = m.filteredMatrixRows().length;
      return `${n} ${n === 1 ? "symbol" : "symbols"} with patterns`;
    }
    const n = m.filteredLatest().length;
    return `${n} ${n === 1 ? "pattern" : "patterns"} in view`;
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
      document
        .querySelector<HTMLElement>('[data-testid="patterns-chart-expand"]')
        ?.focus();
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
  const frozenDock = createMemo<{ seq: PatternHitDTO[]; openKey: string | null }>(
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
  return (
    <Box className="flex flex-1 min-h-0 h-0 min-w-0 items-stretch gap-2 overflow-hidden">
      <Box className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
        <Box
          data-testid="patterns-result-count-live"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {resultCountLabel()}
        </Box>
        <Show
          when={narrow()}
          fallback={
            m.matrixAllActive?.() ? (
          <Box
            data-testid="patterns-matrix-all"
            role="region"
            aria-label="All timeframes pattern matrix"
            tabIndex={0}
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
          >
            <PatternTfColumnsMatrix
              sections={m.matrixAllSections?.() ?? []}
              onSelect={m.openChartHit}
              onRetrySection={m.retryMatrixSection}
              activeSymbol={m.fullscreen()?.hit?.symbol ?? null}
            />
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
          />
        ) : m.view() === "list" ? (
          <PatternListView
            hits={m.filteredLatest()}
            onSelect={m.openChartHit}
            onShowMembers={m.changeMembers}
            sort={m.filters().sort}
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
            <PatternGrid
              hits={m.filteredLatest()}
              onSelect={m.openChartHit}
              onExpand={(hit) => {
                m.openFromCard(hit);
                m.setChartMaximized(true);
              }}
              onShowMembers={m.changeMembers}
              activeHit={m.fullscreen()?.hit ?? null}
              onSymbolOpen={m.openSymbolPinned}
              onChartPrefetch={m.prefetchSymbolChart}
            />
          </div>
            )
          }
        >
          <PatternNarrowResults hits={narrowHits()} onSelect={m.openChartHit} />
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
          onMouseDown={m.pinFullscreen}
          className="flex h-full min-h-0 min-w-0 shrink-0 flex-col self-stretch overflow-hidden lg:w-[460px] xl:w-[620px]"
        >
          {/* The chart's LevelBook resource suspends on every symbol change;
              confine it to the dock so a row click never flashes the
              full-page skeleton over the toolbar and results. */}
          <Suspense fallback={<PatternChartSkeleton />}>
            <PatternFullscreenView
              {...m.chartViewProps}
              opened
              docked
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
