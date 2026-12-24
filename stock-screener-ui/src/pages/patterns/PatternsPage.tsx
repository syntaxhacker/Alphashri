import { Show, Suspense, batch, createMemo, lazy, type JSX } from "solid-js";
import { LazyBoundary } from "@/components/common/LazyBoundary";
import { Tabs } from "@/ui";
import { IndexMembersDrawer } from "@/components/patterns/IndexMembersDrawer";
import { NearTriggerRail } from "@/components/patterns/NearTriggerRail";
import { PatternChartSkeleton, PatternSkeleton } from "@/components/patterns/PatternSkeleton";
import { formatNumberIN } from "@/utils/ui-helpers";
import { UNIVERSE_LABELS } from "@/components/patterns/universeLabels";
import { usePatternsPage } from "./page/usePatternsPage";
import { createRetryCountdown } from "@/hooks/useRetryCountdown";
import { PageShell } from "./page/PageShell";
import { PageHeader } from "./page/PageHeader";
import { ScanToolbar } from "./page/ScanToolbar";
import { ResultsToolbar } from "./page/ResultsToolbar";
import { ResultsSurface } from "./page/ResultsSurface";
import { ResultsView } from "./page/ResultsView";

// The watch tab and the filters dialog are non-default surfaces: their code
// only runs after the user asks for them, so keep it out of the route chunk
// (same Show-gated lazy pattern as the chart dock below).
const WatchPanel = lazy(() =>
  import("./page/WatchPanel").then((m) => ({ default: m.WatchPanel })),
);
const FilterModal = lazy(() =>
  import("./page/FilterModal").then((m) => ({ default: m.FilterModal })),
);

export { PATTERNS_CSV_COLUMNS } from "./page/csvColumns";
export type { PatternsPageProps } from "./page/types";

import type { PatternsPageProps } from "./page/types";

// The chart engine is heavy; only download it once a chart is actually opened.
const PatternFullscreenView = lazy(() =>
  import("@/components/patterns/PatternFullscreenView").then((m) => ({
    default: m.PatternFullscreenView,
  })),
);

function PatternsWorkspace(props: PatternsPageProps) {
  const vm = usePatternsPage(props);
  // A scan 429's Retry-After gates both Scan controls: firing again inside the
  // window would only hit the same per-user limit.
  const scanCountdown = createRetryCountdown(() => props.scanRetryAfterMs ?? null);
  const scanDisabled = () => vm.usaUnavailable() || scanCountdown.blocked();
  // The inline alert owns failure copy; the scope band's status line must not
  // repeat the same message a second time.
  const toolbarError = () => null;
  // The scope chip reads the registry label, so helper copy must use that same
  // label instead of the raw universe id.
  const displayUniverse = createMemo(() => {
    const id = vm.universe();
    return (
      vm.universes().find((u) => u.id === id)?.label ??
      UNIVERSE_LABELS[id] ??
      id.replace(/_/g, " ").toUpperCase()
    );
  });
  const resultsModel = { ...vm, universe: displayUniverse, scopeUniverse: vm.universe };
  // Mounting the lazy view is what downloads the chart engine, so it stays
  // unmounted until a hit is actually opened as a modal.
  const chartOpened = () =>
    !!vm.fullscreen() && (!vm.isDesktop() || vm.chartMaximized() || vm.activeTab() !== "scan");
  // Rail = h-6 chips + mb-2 (32px); reserve that while results are in flight
  // so its mount does not push the results surface down.
  const railReserved = () =>
    vm.loading() ||
    vm.scanning() ||
    vm.streaming() ||
    vm.job()?.status === "running" ||
    vm.job()?.status === "queued";

  return (
    <PageShell
      model={vm}
      header={
        <PageHeader
          displaySummary={vm.displaySummary}
          job={vm.job()}
          universe={vm.universe}
          onSelectStat={(kind) =>
            vm.toggleFilterValue(
              kind === "confirmed" ? "status" : "direction",
              kind === "confirmed" ? "confirmed" : kind,
            )
          }
        />
      }
      scanPanel={
        <Tabs.Panel
          value="scan"
          keepMounted
          data-testid="patterns-panel-scan"
          className="flex flex-1 min-h-0 flex-col overflow-hidden"
          style={{ "padding-top": 0, "padding-bottom": 0 }}
        >
          <ScanToolbar
            universes={vm.universes}
            universe={vm.universe}
            setUniverse={vm.setUniverse}
            customUniverse={vm.customUniverse}
            customSymbolCount={() => vm.filters().symbols?.length ?? 0}
            selectSymbols={vm.selectSymbols}
            scan={vm.scan}
            scanning={vm.scanning}
            scanDisabled={scanDisabled}
            job={vm.job}
            queuePosition={vm.queuePosition}
            error={toolbarError}
            forceRefresh={vm.forceRefresh}
            showCacheChip={() => vm.job()?.status === "completed" && !vm.scanActive()}
            actions={
              <ResultsToolbar
                filters={vm.filters}
                setFilter={vm.setFilter}
                selectSymbols={vm.selectSymbols}
                timeframes={vm.timeframes}
                timeframe={vm.timeframe}
                tfSelection={vm.tfSelection}
                matrixAllTimeframes={vm.matrixAllTimeframes}
                setMatrixAllTimeframes={vm.setMatrixAllTimeframes}
                setTimeframe={vm.setTimeframe}
                setSelectedTimeframes={vm.setSelectedTimeframes}
                lookbackBars={vm.lookbackBars}
                setLookbackBars={vm.setLookbackBars}
                scanReplay={vm.scanReplay}
                replayAsOf={vm.replayAsOf}
                view={vm.view}
                changeView={vm.changeView}
                universe={vm.universe}
                indexGroup={vm.indexGroup}
                changeIndexGroup={vm.changeIndexGroup}
                activeFilterCount={vm.activeFilterCount}
                activeFilterGroups={vm.activeFilterGroups}
                openFilters={() => vm.setFiltersOpen(true)}
                copyCsv={vm.handleCopyCsv}
                downloadCsv={vm.handleDownloadCsv}
                copySymbols={vm.handleCopySymbols}
                resultCount={() =>
                  vm.matrixAllActive()
                    ? vm.matrixAllSections().reduce((sum, section) => sum + section.count, 0)
                    : vm.view() === "matrix"
                      ? vm.filteredMatrixRows().length
                      : vm.filteredLatest().length
                }
                rawResultCount={() => vm.results().length}
                scanning={vm.scanning}
                scanDisabled={scanDisabled}
                emptyCustom={vm.emptyCustom}
                forceRefresh={vm.forceRefresh}
                copyMsg={vm.copyMsg}
                copyFailed={vm.copyFailed}
                streaming={vm.streaming}
                total={vm.total}
                resultsOffset={vm.resultsOffset}
                resultsHasMore={vm.resultsHasMore}
                loadMore={vm.loadMore}
              />
            }
          />
          <div
            data-testid="near-trigger-rail-slot"
            className={railReserved() ? "min-h-8 flow-root" : "flow-root"}
          >
            {/* Same visible list the results table paints: filteredLatest()
                applies sequence/history and the index group, so the rail can
                never contradict the table under active filters. */}
            <NearTriggerRail hits={vm.filteredLatest()} onSelect={vm.openChartHit} />
          </div>
          <ResultsSurface model={resultsModel} results={<ResultsView model={vm} />} />
        </Tabs.Panel>
      }
      watchPanel={() => (
        <LazyBoundary label="watch panel">
          <WatchPanel model={vm} />
        </LazyBoundary>
      )}
      overlays={
        <>
          {/* Mount only while open: the Modal itself unmounts on close, and the
              draft is re-seeded on every open, so gating here changes nothing
              except that the chunk is not fetched until Filters is clicked. */}
          <Show when={vm.filtersOpen()}>
            <LazyBoundary label="filters">
              <FilterModal model={vm} />
            </LazyBoundary>
          </Show>
          <IndexMembersDrawer
            open={vm.members() != null}
            indexId={vm.members()}
            onClose={() => vm.changeMembers(null)}
            onScanMembers={vm.selectSymbols}
          />
          {/* Same confinement as the dock: this instance's LevelBook resource
              suspends on selection changes and must not reach the page-level
              skeleton boundary. */}
          <LazyBoundary
            label="chart view"
            fallback={
              <div className="fixed inset-0 z-[1300] flex items-center justify-center bg-fin-bg/70 p-4">
                <div className="h-[min(70vh,560px)] w-[min(720px,92vw)]">
                  <PatternChartSkeleton />
                </div>
              </div>
            }
          >
            <Show when={chartOpened()}>
              <PatternFullscreenView
                {...vm.chartViewProps}
                opened
                onClose={
                  vm.isDesktop() && vm.chartMaximized() && vm.activeTab() === "scan"
                    ? () => vm.setChartMaximized(false)
                    : vm.closeChart
                }
                onPrev={() => vm.stepChart(-1)}
                onNext={() => vm.stepChart(1)}
                positionLabel={
                  vm.activeIndex() >= 0
                    ? `${formatNumberIN(vm.activeIndex() + 1)} / ${formatNumberIN(vm.dockSequence().length)}`
                    : undefined
                }
              />
            </Show>
          </LazyBoundary>
        </>
      }
    />
  );
}

export function PatternsPage(props: PatternsPageProps) {
  let tree!: JSX.Element;
  // Solid leaves its effect queue null when a Suspense is constructed outside
  // a reactive root (the page tests build the element eagerly); batch seeds it.
  batch(() => {
    tree = (
      <Suspense fallback={<PatternSkeleton />}>
        <PatternsWorkspace {...props} />
      </Suspense>
    );
  });
  return tree;
}
