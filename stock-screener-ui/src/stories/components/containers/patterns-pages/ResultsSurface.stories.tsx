import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, SegmentedControl, Stack, Text } from "@/ui";
import { buildAppliedFilterChips } from "@/components/patterns/AppliedFilters";
import { ResultsSurface, type ResultsSurfaceModel } from "@/pages/patterns/page/ResultsSurface";
import { ResultsView, type ResultsViewModel } from "@/pages/patterns/page/ResultsView";
import type { ViewMode } from "@/pages/patterns/page/types";
import type { JobDTO, PatternFilters, PatternHitDTO } from "@/types/chartPatterns";
import { solidStory } from "@/stories/solidStory";
import {
  makeFilters,
  makeJob,
  STORY_HITS,
  STORY_MATRIX_ROWS,
  STORY_MATRIX_TIMEFRAMES,
  STORY_TIMEFRAMES,
} from "../../patterns/fixtures";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Patterns Pages/Results Surface",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "ResultsSurface (applied-filter row, scan banner, error alerts, then either the caller's results " +
          "slot or ResultsPlaceholder) and ResultsView (grid/list/matrix switching plus the refreshing badge). " +
          "The models are plain accessor stubs — the same shape FilterModal.layout.test and " +
          "ResultsToolbar.test build by hand — fed frozen fixtures; the real buildAppliedFilterChips derives " +
          "the relax chips exactly as usePatternsPage does. No store and no fetch: the docked chart branch is " +
          "not exercised here (it is storied directly as PatternFullscreenView docked under Patterns/Chart).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

interface SurfaceOptions {
  scanActive?: boolean;
  scanning?: boolean;
  loading?: boolean;
  hasRows?: boolean;
  error?: string | null;
  matrixError?: string | null;
  view?: ViewMode;
  job?: JobDTO | null;
  universe?: string;
  emptyCustom?: boolean;
  filters?: PatternFilters;
  hits?: PatternHitDTO[];
}

function makeSurfaceModel(opts: SurfaceOptions, onEvent: (message: string) => void): ResultsSurfaceModel {
  const filters = opts.filters ?? makeFilters();
  const scanActive = opts.scanActive ?? false;
  return {
    scanActive: () => scanActive,
    job: () => opts.job ?? null,
    scanning: () => opts.scanning ?? scanActive,
    universe: () => opts.universe ?? "Nifty 500",
    timeframe: () => "1D",
    emptyCustom: () => opts.emptyCustom ?? false,
    activeChips: () => buildAppliedFilterChips(filters, []),
    setFilter: (key, value) => onEvent(`setFilter ${key}=${JSON.stringify(value)}`),
    resetFilters: () => onEvent("resetFilters"),
    scan: () => onEvent("scan"),
    refresh: () => onEvent("refresh"),
    patterns: () => [],
    error: () => opts.error ?? null,
    matrixError: () => opts.matrixError ?? null,
    view: () => opts.view ?? "grid",
    matrixLoading: () => false,
    loading: () => opts.loading ?? false,
    hasRows: () => opts.hasRows ?? false,
    filteredLatest: () => opts.hits ?? [],
    filters: () => filters,
  };
}

// Fresh element per specimen: a JSX element is a single DOM node and would
// be moved, not cloned, between specimens.
const makeResultsSlot = () => (
  <Box
    data-testid="story-results-slot"
    className="flex h-16 items-center justify-center rounded-fin border border-dashed border-fin-border bg-fin-surface"
  >
    <Text size="sm" c="dimmed">Caller results slot (ResultsView in the app)</Text>
  </Box>
);

export const LoadedErrorAndBanner: Story = {
  name: "ResultsSurface · loaded / error / scan banner",
  parameters: {
    docs: {
      description: {
        story:
          "ResultsSurface at the 1180px patterns width in four labelled sections: loaded with one applied chip, scan-error alert, matrix-error alert (matrix view only), and the running-scan banner over loaded rows. Chip/scan actions write to the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no surface action yet");
      const onEvent = (m: string) => setMsg(m);
      const filters = makeFilters({ direction: ["bullish"] });
      return (
        <Frame width={1180}>
          <Stack gap="md">
            <Section label="Loaded, one applied chip" note="The chip's remove control writes to the readout instead of a store">
              <ResultsSurface
                model={makeSurfaceModel({ hasRows: true, filters, hits: STORY_HITS }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Section label="Scan error alert" note="hasRows still renders the placeholder below the alert">
              <ResultsSurface
                model={makeSurfaceModel({ error: "Scan failed: candle feed unavailable." }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Section label="Matrix error alert" note="Only shown for the matrix view">
              <ResultsSurface
                model={makeSurfaceModel({ view: "matrix", matrixError: "Matrix unavailable for this universe." }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Section label="Running scan banner over loaded rows" note="Started 46s ago (relative) so the ETA label stays sane">
              <ResultsSurface
                model={makeSurfaceModel({
                  hasRows: true,
                  scanActive: true,
                  job: makeJob({ started_at: new Date(Date.now() - 46_000).toISOString() }),
                  hits: STORY_HITS,
                }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const LoadingAndEmpty: Story = {
  name: "ResultsSurface · loading / empty states",
  parameters: {
    docs: {
      description: {
        story:
          "ResultsPlaceholder branches in labelled sections: loading skeleton, loading with an active scan (block progress), empty with no filters, empty with relaxable filters (real chip builder), and empty custom scope (Scan disabled until symbols are pasted).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no placeholder action yet");
      const onEvent = (m: string) => setMsg(m);
      return (
        <Frame width={1180}>
          <Stack gap="md">
            <Section label="Loading without an active scan" note="Pattern-grid skeleton">
              <ResultsSurface model={makeSurfaceModel({ loading: true }, onEvent)} results={makeResultsSlot()} />
            </Section>
            <Section label="Loading with an active scan" note="Block ScanProgress instead of the skeleton">
              <ResultsSurface
                model={makeSurfaceModel({
                  loading: true,
                  scanActive: true,
                  job: makeJob({ started_at: new Date(Date.now() - 46_000).toISOString() }),
                }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Section label="Empty, no filters" note="Scan / refresh actions write to the readout">
              <ResultsSurface model={makeSurfaceModel({}, onEvent)} results={makeResultsSlot()} />
            </Section>
            <Section label="Empty with relaxable filters" note="First three chips plus Clear all, built by the real chip builder">
              <ResultsSurface
                model={makeSurfaceModel({
                  filters: makeFilters({ direction: ["bullish"], quality: "strong" }),
                }, onEvent)}
                results={makeResultsSlot()}
              />
            </Section>
            <Section label="Empty custom scope" note="Scan is disabled until symbols are pasted">
              <ResultsSurface model={makeSurfaceModel({ emptyCustom: true, universe: "Custom" }, onEvent)} results={makeResultsSlot()} />
            </Section>
            <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

function makeViewModel(opts: {
  view: () => ViewMode;
  filters?: PatternFilters;
  showRefresh?: boolean;
  onEvent: (message: string) => void;
}): ResultsViewModel {
  const filters = opts.filters ?? makeFilters();
  const onEvent = opts.onEvent;
  return {
    view: opts.view,
    filters: () => filters,
    openFromCard: (hit) => onEvent(`openFromCard ${hit.symbol}`),
    filteredMatrixRows: () => STORY_MATRIX_ROWS,
    matrixVisibleTimeframes: () => STORY_MATRIX_TIMEFRAMES,
    openChartHit: (hit) => onEvent(hit ? `openChartHit ${hit.symbol}` : "openChartHit null"),
    changeMembers: (id) => onEvent(`changeMembers ${id ?? "null"}`),
    fullscreen: () => null,
    setMatrixOrder: () => null,
    setListOrder: () => null,
    filteredLatest: () => STORY_HITS,
    openSymbolPinned: (symbol) => onEvent(`pin ${symbol}`),
    prefetchSymbolChart: async (symbol) => { onEvent(`prefetch ${symbol}`); },
    showRefresh: () => opts.showRefresh ?? false,
    isDesktop: () => false,
    activeTab: () => "scan",
    chartMaximized: () => false,
    chartViewProps: {
      symbol: null,
      hit: null,
      hits: [],
      onSelectHit: (hit) => onEvent(`selectHit ${hit.symbol}`),
      candles: [],
      overlays: [],
      indicators: null,
      srZones: [],
      timeframe: undefined,
      timeframes: STORY_TIMEFRAMES,
      onTimeframeChange: (tf) => onEvent(`chart timeframe ${tf}`),
      loading: false,
      asOf: null,
      fromDate: null,
      onAsOfChange: () => undefined,
      onRefresh: () => onEvent("chart refresh"),
      chartError: null,
      chartNote: null,
      livePrice: null,
      liveChange: null,
    },
    pinFullscreen: () => onEvent("pin chart"),
    stepChart: (delta) => onEvent(`step chart ${delta}`),
    activeIndex: () => -1,
    dockSequence: () => [],
    closeChart: () => onEvent("close chart"),
    setChartMaximized: () => false,
    changeFullscreenAsOf: () => undefined,
  };
}

export const ResultsViewSwitching: Story = {
  name: "ResultsView · grid / list / matrix + refreshing",
  parameters: {
    docs: {
      description: {
        story:
          "Wide viewport specimen at 1180px: the narrow (<899px) single-column branch is viewport-driven inside " +
          "ResultsView (usePatternsNarrow) and PatternNarrowResults has its own story under Patterns/Results. " +
          "The docked-chart branch needs a live fullscreen state whose implied LevelBook read would fetch, " +
          "so it stays covered by the direct docked PatternFullscreenView story. Frozen hits/rows; selection writes to the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [view, setView] = createSignal<ViewMode>("grid");
      const [refreshing, setRefreshing] = createSignal(false);
      const [msg, setMsg] = createSignal("no result action yet");
      const onEvent = (m: string) => setMsg(m);
      return (
        <Frame width={1180}>
          <Section label="Results view · grid / list / matrix" note="Toggle the view + refreshing badge — model is a signal-backed accessor stub over frozen hits">
            <Stack gap="md">
              <Box className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  size="xs"
                  value={view()}
                  onChange={(v) => {
                    if (v === "grid" || v === "list" || v === "matrix") setView(v);
                  }}
                  data={[
                    { value: "grid", label: "Grid" },
                    { value: "list", label: "List" },
                    { value: "matrix", label: "Matrix" },
                  ]}
                  data-testid="story-results-view-toggle"
                />
                <Button size="xs" variant="outline" onClick={() => setRefreshing((r) => !r)}>
                  {refreshing() ? "Hide refreshing badge" : "Show refreshing badge"}
                </Button>
              </Box>
              <Box style={{ height: "520px", display: "flex", "flex-direction": "column", "min-height": 0 }}>
                <ResultsView model={makeViewModel({ view: () => view(), showRefresh: refreshing(), onEvent })} />
              </Box>
              <Text size="xs" c="secondary" aria-live="polite">{`view=${view()} · ${msg()}`}</Text>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};
