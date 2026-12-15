import { createEffect, createMemo, onMount, Show, type Accessor } from "solid-js";
import { homeMarketDescriptor, normalizeHomeMarket, type HomeMarket } from "@/config/homeMarket";
import { Box, Button, Loader, Select, Text, ToolbarRow } from "@/ui";
import { useStoreSubscription } from "@/hooks/useStoreSubscription";
import {
  ensureCatalogLoaded,
  getChartPatternsState,
  selectTimeframe,
  selectUniverse,
  subscribe,
  triggerScan,
} from "@/state/chartPatterns";
import { useSymbolDock } from "../../common/symbolDockContext";
import { PatternListView } from "../../patterns/PatternListView";
import { usePatternListSorting } from "../../patterns/usePatternListSorting";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";

function PatternResultsPanel(props: { context?: Accessor<DockPanelContext> }) {
  const dock = useSymbolDock();
  // The host desk supplies its market through ctx; a standalone window supplies
  // none and keeps its own universe control (unchanged behaviour).
  const chartMarket = createMemo<HomeMarket | undefined>(() => {
    const market = props.context?.().market;
    return market === undefined ? undefined : homeMarketDescriptor(normalizeHomeMarket(market)).chartMarket;
  });
  const ctxDescriptor = createMemo(() => {
    const market = chartMarket();
    return market === undefined ? undefined : homeMarketDescriptor(market);
  });
  const version = useStoreSubscription(subscribe);
  const state = createMemo(() => {
    version();
    return getChartPatternsState();
  });
  // Lifted header sort: this panel swaps its list for an empty state when a
  // timeframe settles with no rows, which would otherwise silently reset it.
  const { sorting: listSorting, onSortingChange: setListSorting } = usePatternListSorting(
    () => state().filters.sort,
    () => "list",
  );

  // The window can be opened on a desk where the patterns page never mounted,
  // so its registries are still empty. Trigger the store's single-flight
  // bootstrap rather than duplicating the metadata fetch here.
  onMount(() => {
    void ensureCatalogLoaded();
  });
  const registryReady = createMemo(
    () => state().timeframes.length > 0 && state().universes.length > 0,
  );

  // A ctx market owns the scope, but market universes and pattern universes
  // are different registries — never conflate them. India resolves to the
  // pattern registry's own default id; USA resolves to the descriptor
  // universe ("us"), which the pattern registry does not carry yet. Sync via
  // `selectUniverse` (the store's only scope setter) on mount and whenever
  // the desk market flips, but only an id the loaded registry actually
  // carries — the backend rejects unknown ids, so an unregistered target
  // reads as unavailable below instead of querying a bogus scope.
  const targetPatternUniverse = createMemo(() => {
    const descriptor = ctxDescriptor();
    if (!descriptor) return undefined;
    if (descriptor.chartMarket === "usa") return descriptor.universe;
    return state().defaultUniverse || undefined;
  });
  createEffect(() => {
    if (!ctxDescriptor() || !registryReady()) return;
    const target = targetPatternUniverse();
    if (!target) return;
    if (!state().universes.some((universe) => universe.id === target)) return;
    if (state().universe !== target) selectUniverse(target);
  });
  const marketUniverseMissing = createMemo(() => {
    if (!ctxDescriptor() || !registryReady()) return false;
    const target = targetPatternUniverse();
    return (
      target !== undefined &&
      !state().universes.some((universe) => universe.id === target)
    );
  });

  // Both selects read the store's own registries — a new timeframe or universe
  // appears here without this panel knowing its id.
  const timeframeOptions = createMemo(() =>
    state().timeframes.map((tf) => ({ value: tf.id, label: tf.label })),
  );
  const universeOptions = createMemo(() =>
    state().universes.map((universe) => ({ value: universe.id, label: universe.label })),
  );
  const asOfLabel = createMemo(() => {
    const { dataThrough, lastScanAsOf } = state();
    return [
      dataThrough ? `Data through ${dataThrough}` : null,
      lastScanAsOf ? `As of ${lastScanAsOf}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  });

  return (
    <Box data-testid="patterns-results-panel" className="flex h-full min-h-0 min-w-0 flex-col">
      <Box className="shrink-0 border-b border-fin-border" data-testid="patterns-results-toolbar">
        <ToolbarRow gap={8} wrap={false} clip className="h-8 px-2">
          <Show
            when={registryReady()}
            fallback={
              <Box className="flex items-center gap-2" data-testid="patterns-results-catalog-loading">
                <Loader size="xs" />
                <Text size="xs" c="dimmed">Loading pattern catalog…</Text>
              </Box>
            }
          >
            <Select
              size="xs"
              w={104}
              value={state().timeframe}
              onChange={(value) => value && selectTimeframe(value)}
              data={timeframeOptions()}
              aria-label="Pattern timeframe"
              data-testid="patterns-results-timeframe"
            />
            <Show when={chartMarket() === undefined}>
              <Select
                size="xs"
                w={128}
                value={state().universe}
                onChange={(value) => value && selectUniverse(value)}
                data={universeOptions()}
                aria-label="Pattern universe"
                data-testid="patterns-results-universe"
              />
            </Show>
          </Show>
          <Button
            size="xs"
            variant="default"
            disabled={!registryReady() || marketUniverseMissing()}
            onClick={() => void triggerScan()}
            data-testid="patterns-results-scan"
          >
            Scan
          </Button>
          <Box className="min-w-0 flex-1" />
          <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="patterns-results-total">
            {state().total} hits
          </Text>
        </ToolbarRow>
        <Show when={asOfLabel()}>
          <Box className="px-2 pb-1" data-testid="patterns-results-asof">
            <Text size="xs" c="dimmed" className="truncate">
              {asOfLabel()}
            </Text>
          </Box>
        </Show>
      </Box>

      <Box className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Show
          when={!marketUniverseMissing()}
          fallback={
            <Box
              data-testid="patterns-results-unavailable"
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-3 text-center"
            >
              <Text size="xs" fw={600}>Patterns unavailable</Text>
              <Text size="xs" c="dimmed">
                Pattern scans are not available for {ctxDescriptor()?.label} yet.
              </Text>
            </Box>
          }
        >
          <Show
            when={!state().error}
          fallback={
            <Box
              data-testid="patterns-results-error"
              role="alert"
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-3 text-center"
            >
              <Text size="xs" fw={600}>Patterns unavailable</Text>
              <Text size="xs" c="error">{state().error}</Text>
              <Button
                size="xs"
                variant="subtle"
                onClick={() => void ensureCatalogLoaded(true)}
                data-testid="patterns-results-error-retry"
              >
                Retry
              </Button>
            </Box>
          }
        >
          <Show
            when={!state().scanning || state().results.length > 0}
            fallback={
              <Box
                data-testid="patterns-results-loading"
                className="flex min-h-0 flex-1 items-center justify-center gap-2 p-2"
              >
                <Loader size="sm" />
                <Text size="xs" c="dimmed">Scanning patterns…</Text>
              </Box>
            }
          >
            <Show
              when={state().results.length > 0}
              fallback={
                <Box
                  data-testid="patterns-results-empty"
                  className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-2"
                >
                  <Text size="xs" c="dimmed">No patterns — run a scan</Text>
                  <Button
                    size="xs"
                    variant="subtle"
                    disabled={!registryReady()}
                    onClick={() => void triggerScan()}
                    data-testid="patterns-results-empty-action"
                  >
                    Scan
                  </Button>
                </Box>
              }
            >
              <PatternListView
                hits={state().results}
                sort={state().filters.sort}
                sorting={listSorting()}
                onSortingChange={setListSorting}
                onSelect={(hit) => dock.open(hit.symbol)}
                onSymbolOpen={(symbol) => dock.open(symbol)}
              />
            </Show>
          </Show>
          </Show>
        </Show>
      </Box>
    </Box>
  );
}

export const PATTERN_RESULTS_PANEL: DockPanelSpec = {
  id: "patterns.results",
  page: "patterns",
  title: "PATTERNS",
  size: 1.2,
  minWidth: 360,
  singleton: true,
  requires: [],
  mount: (ctx) => <PatternResultsPanel context={ctx} />,
};
