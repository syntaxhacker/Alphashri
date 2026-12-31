import {
  For,
  Show,
  Suspense,
  batch,
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  onMount,
  untrack,
  type JSX,
} from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import { useNavigate } from "@solidjs/router";
import {
  Box,
  Button,
  Badge,
  Checkbox,
  Paper,
  SegmentedControl,
  Select,
  Skeleton,
  Text,
  TextInput,
  ToolbarRow,
  Tooltip,
  TreeSelect,
  ActionIcon,
  Loader,
  Indicator,
  useDebouncedValue,
  useMediaQuery,
} from "@/ui";
import { IconAlertCircle, IconFilter, IconPlus, IconRefresh, IconSearch, IconX } from "../common/Icons";
import { formatNumberIN, formatPercentage, formatTimeOnlyIst } from "@/utils/ui-helpers";
import { MARKET_SYMBOLS_MAX, DEFAULT_MARKET_UNIVERSE } from "../../api/marketScreener";
import { searchSymbols, type SymbolResult } from "../../api/symbols";
import type { SortEntry, TableColumnDef as ColumnDef } from "../common/TanStackTable";
import type { MarketRow, MarketUniverse } from "../../types/marketScreener";
import {
  formatMarketUniverseList,
  marketUniverseDescriptor,
  marketUniverseTree,
  normalizeMarketUniverseList,
} from "../../config/marketUniverses";
import {
  buildMarketFilterChips,
  countActiveMarketFilters,
  defaultMarketFilters,
  mergeMoverPresetFilters,
  buildSnapshotFilterParams,
  marketSectors,
  countByCapTier,
  resetUniverseSpecificFilters,
  sortMarketRows,
  DEFAULT_MARKET_SORT,
  MARKET_SORT_OPTIONS,
  universeHasFno,
  clearMarketFilterChip,
  type MarketFilterState,
  type MarketSortKey,
} from "./marketFilters";
import { buildMarketColumns } from "./marketColumns";
import {
  applyMarketNarrowLayout,
  MARKET_NARROW_PRIMARY_WIDTH,
  MARKET_PRIMARY_IDS,
  narrowMarketColumns,
  useMarketNarrow,
} from "./marketNarrowLayout";
import { usePatternSummary } from "./usePatternSummary";
import { alpha, PRIMARY } from "@/ui/palette";
import { MarketFilterRail } from "./MarketFilterRail";
import { VisEchartsPreload } from "./VisEchartsPreload";
import {
  MARKET_VIEW_OPTIONS,
  QUADRANT_PRESETS,
  VIS_DATA_SCOPE,
  VIS_OPTIONS,
  VIS_RENDERERS,
  normalizeMarketView,
  normalizeVis,
  quadrantPresetFromVis,
  type MarketViewMode,
  type QuadrantPreset,
  type VisMode,
} from "./MarketMapView";
import {
  DEFAULT_MARKET_SIZE_METRIC,
  isMarketSizeMetric,
  marketMetricOptions,
  NARROW_TREEMAP_MAX_WIDTH,
  type MarketSizeMetric,
  type MarketSnapshotAggregates,
} from "./marketTreemap";
import { marketUniverseToValueMarket } from "@/config/valueMarketMapping";
import { TanStackTable } from "../common/TanStackTable";
import { FilterStatusRow } from "../common/FilterStatusRow";
import { useTablePrefs } from "../common/useTablePrefs";
import { ChartDockOutlet } from "../common/ChartDockOutlet";
import { RetryAfterButton, degradedCopyForError } from "../common/DegradedNotice";
import { isLiveUniverse, useMarketSnapshotSolid } from "./useMarketSnapshotSolid";
import { usSessionPhase } from "@/utils/marketClock";
import {
  acquireMarketSnapshot,
  marketSnapshotStreamState,
  releaseMarketSnapshot,
} from "../window/panels/marketSnapshotHub";
import { setSidebarMarketUniverse } from "../layout/MarketTicker";
import {
  BREADTH_ADVANCER_DAY_MIN,
  BREADTH_DECLINER_DAY_MAX,
  MarketBreadthStrip,
  breadthTitleSentence,
  formatBreadthStatus,
  isBreadthFilterDisabled,
  nextBreadthDayBounds,
  type BreadthDayBoundKind,
  type BreadthFilterKind,
  type BreadthTouchKind,
} from "./MarketBreadthStrip";
import { computeMarketBreadth } from "./marketBreadth";
import { useSymbolDock } from "../common/symbolDockContext";
import { defaultMarketConfig, useMarketConfig, type MarketConfigValue } from "./useMarketConfig";
import { fetchSectionScan, type SectionScanResult } from "../../api/sections";
import { useSectionsConfig } from "../../state/sections/config";
import { useWatchlistStore } from "../../state/watchlistStore";
import { SpotlightPalette } from "@/components/search/SpotlightPalette";
import {
  takePendingSpotlightPatch,
  type MarketSpotlightOpener,
} from "@/components/search/GlobalSpotlightHost";
import { buildSpotlightIndex, updateSpotlightIndex } from "@/components/search/spotlightIndex";
import { loadSpotlightCache, saveSpotlightCache } from "@/components/search/spotlightCache";
import { loadRecents, pushRecent } from "@/components/search/spotlightRecents";
import { mergeSectors, mergeThemes, spotlightApplyPatch } from "@/components/search/spotlightApply";
import { fetchSpotlightThemes, fetchSpotlightThemeMembers } from "@/components/search/spotlightThemes";
import type {
  SpotlightApplyPatch,
  SpotlightIndex,
  SpotlightItem,
  SpotlightThemeInput,
} from "@/components/search/spotlightTypes";
import { SPOTLIGHT_INDICES, loadSpotlightIndexMembers } from "@/config/spotlightIndices";
import { surfacedRows, type SurfacedRowsFilters } from "@/components/market/surfacedRows";

// Value owns its own scan pipeline; load it only when the Value view is opened.
const ValueView = lazy(() =>
  import("../value/ValuePanel").then((m) => ({ default: m.ValuePanel })),
);
// Sections are a separate feature surface: neither its table nor its manager
// belongs in the Market chunk. Both are activated only from the Sections tab.
const SectionTable = lazy(() =>
  import("./SectionTable").then((m) => ({ default: m.SectionTable })),
);
const SectionManagerModal = lazy(() =>
  import("./SectionManagerModal").then((m) => ({ default: m.SectionManagerModal })),
);

const SECTION_TABS: { value: string; label: string }[] = [
  ...MARKET_VIEW_OPTIONS,
  { value: "sections", label: "Sections" },
];
type ScreenerTab = MarketViewMode | "sections";

/**
 * Breadth-stat filter ticks live in `MarketBreadthStrip` beside the toggle
 * helper that produces them (`nextBreadthDayBounds`): the backend range
 * gate is inclusive on both bounds, so advancers (`change > 0`) cannot be
 * expressed as `change_min=0` — the 0.01 tick is the smallest positive
 * value at the rail's 2-decimal display precision (see the constants
 * there). Rows with 0 < change < 0.01 read as flat and are the only ones
 * this bound drops.
 */

/** Session-local breadth kinds (client-side predicates, never persisted) live in `MarketBreadthStrip` as `BreadthTouchKind`. */
const BREADTH_TOUCH_LABELS: Record<BreadthTouchKind, string> = {
  newHighs: "At 52W high",
  newLows: "At 52W low",
  upVolume: "Up volume ≥ avg",
  downVolume: "Down volume ≥ avg",
};

// Only the heatmap sizes its tiles (flat or grouped by sector). Every other
// Vis mode owns its own scale (ranks, periods, coefficients), so a Size by
// control there is a lie.
const SIZE_BY_VIS_MODES: ReadonlySet<VisMode> = new Set(["heatmap"]);

// Vis height contract (F11 residual). Canvas modes below host an ECharts div
// at height:100% over a px floor (treemaps/scatter 320px, bar race 280px,
// connections sankey/chord 380/440px), so they need a definite full height
// or the chart collapses to that floor. Money flow joined them when it
// became chart-only: its flex-1 ECharts host has no intrinsic height or
// scrolling body, so a content-sized region collapses the chart to zero.
// Swing (Extension × Strength) is the same canvas shape as RSI × ADX — a
// flex-1 scatter host over a 320px floor — so it fills rather than collapsing
// to that floor in a content-sized region.
// Every other mode (themes, 52W range, sector breadth/period, trend,
// relative volume, correlation) is a list/table whose body already owns
// bounded internal scrolling, so its region follows content — capped at the
// available height — instead of stretching a short list over the full frame
// height and leaving a 35-55% empty tail at 1600px. Range52View already
// shrinks its own body to content at ≥900px and records the residual space
// below it as parent-owned; that parent height is decided here, not there.
const VIS_FILL_HEIGHT_MODES: ReadonlySet<VisMode> = new Set([
  "heatmap",
  "quadrant",
  "race",
  "connections",
  "flow",
]);

// The config store hydrates its defaults even when no row is saved, so a bare
// default payload carries the legacy `change_pct` size metric. Only a payload
// that actually differs from the defaults is a persisted user choice.
function hasPersistedMarketConfig(value: MarketConfigValue): boolean {
  const key = (config: MarketConfigValue) =>
    JSON.stringify(config.filters, (_k, v) => (v instanceof Set ? [...v] : v));
  const baseline = defaultMarketConfig({ universe: value.universe, view: value.view });
  // Compare effective size metric (sizeBy takes precedence over legacy colorBy)
  const effectiveSizeBy = value.sizeBy ?? value.colorBy;
  const baselineSizeBy = baseline.sizeBy ?? baseline.colorBy;
  return effectiveSizeBy !== baselineSizeBy || key(value) !== key(baseline);
}

/**
 * One US index quote riding beside the equity frame: the US envelope's
 * top-level `indices` rows (Dow Jones, S&P 500, US Tech 100, US 30). Each row
 * carries its own `source`/`as_of`/`latency_seconds`/`delayed`; the envelope's
 * `asOf`/`updateMode` describe the stock frame only, so they are never reused
 * to label an index.
 */
export interface UsIndexQuote {
  symbol: string | null;
  name: string | null;
  close: number;
  change: number | null;
  source: string | null;
  asOf: string | null;
  latencySeconds: number | null;
  delayed: boolean;
}

/** Wire index row -> display row; a row without a positive level is dropped. */
function toUsIndexQuote(raw: unknown): UsIndexQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const text = (value: unknown): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  const close =
    typeof row.close === "number" && Number.isFinite(row.close) && row.close > 0
      ? row.close
      : null;
  if (close === null) return null;
  return {
    symbol: text(row.symbol),
    name: text(row.name),
    close,
    change:
      typeof row.change === "number" && Number.isFinite(row.change) ? row.change : null,
    source: text(row.source),
    asOf: text(row.as_of),
    latencySeconds:
      typeof row.latency_seconds === "number" && Number.isFinite(row.latency_seconds)
        ? row.latency_seconds
        : null,
    // An absent/unknown delay is delayed: an index row never reads live by omission.
    delayed: row.delayed !== false,
  };
}

/** Payload `indices` -> rows; anything but a list of usable quotes is absent. */
export function usIndexQuotes(payload: unknown): UsIndexQuote[] {
  if (!payload || typeof payload !== "object") return [];
  const indices = (payload as { indices?: unknown }).indices;
  if (!Array.isArray(indices)) return [];
  return indices
    .map(toUsIndexQuote)
    .filter((row): row is UsIndexQuote => row !== null);
}

const INDEX_SOURCE_NAMES: Record<string, string> = {
  upstox_global: "Upstox",
  tradingview: "TradingView",
};

/** Unknown provider ids keep the existing rule: title-case the id. */
function indexSourceName(source: string): string {
  return (
    INDEX_SOURCE_NAMES[source] ??
    source
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ")
  );
}

/**
 * Compact source chip: `Upstox · delayed` / `TradingView`, or null when the
 * row carries no source (the caller renders nothing). Mirrors the
 * PatternChartBody chip rule: a row flagged delayed never reads live, however
 * small its declared latency, and an unknown delay counts as delayed.
 */
export function usIndexSourceChip(
  row: Pick<UsIndexQuote, "source" | "delayed">,
): string | null {
  if (!row.source) return null;
  const name = indexSourceName(row.source);
  return name ? (row.delayed ? `${name} · delayed` : name) : null;
}

/** Index level in US grouping with at most two decimals. */
function formatIndexLevel(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function indexChangeTone(change: number | null): "success" | "error" | "dimmed" {
  if (change === null || change === 0) return "dimmed";
  return change > 0 ? "success" : "error";
}

/** Hover text carries the row's own stamp + delay, never the envelope's. */
function indexTitle(row: UsIndexQuote): string {
  const parts = [row.name ?? row.symbol ?? "Index"];
  if (row.asOf) parts.push(`as of ${row.asOf}`);
  if (row.latencySeconds != null) parts.push(`${row.latencySeconds}s latency`);
  return parts.join(" · ");
}

/**
 * Owns the Sections tab's one request per refresh. Mounting is activation: no
 * interval, no polling — a new scan happens only on mount, market change or the
 * explicit Refresh button.
 */
function SectionsView(props: {
  market: "india" | "america";
  onOpenSymbol?: (symbol: string, exchange?: string) => void;
}) {
  const { config } = useSectionsConfig();
  const activeSections = createMemo(() =>
    [...config().sections]
      .filter((section) => section.enabled)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
  );
  // TradingView's public scanner currently returns delayed_streaming_* for all
  // rows. Default to accepting it so sections are useful, with the delay shown
  // in the strip and on every table; users can opt into streaming-only data.
  const [allowDelayed, setAllowDelayed] = createSignal(true);
  const [result, setResult] = createSignal<SectionScanResult | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [managerOpen, setManagerOpen] = createSignal(false);
  let disposed = false;
  // Monotonic request id: a market switch (or a second Refresh) supersedes the
  // in-flight read, so an older response can never paint over a newer market.
  let requestId = 0;
  onCleanup(() => {
    disposed = true;
  });

  const load = async () => {
    const id = ++requestId;
    const definitions = untrack(activeSections);
    if (definitions.length === 0) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await fetchSectionScan(props.market, definitions, untrack(allowDelayed));
      if (disposed || id !== requestId) return;
      setResult(next);
    } catch (cause) {
      if (disposed || id !== requestId) return;
      setError(cause instanceof Error ? cause.message : "Failed to load sections");
      setResult(null);
    } finally {
      if (!disposed && id === requestId) setLoading(false);
    }
  };

  createEffect(on(() => props.market, () => void load()));

  return (
    <Box
      data-testid="market-sections-region"
      className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 overflow-hidden"
    >
      <ToolbarRow
        gap={8}
        wrap
        data-testid="market-sections-toolbar"
        className="flex-shrink-0 px-2 py-1 border border-fin-border rounded-sm bg-fin-surface"
      >
        <Text size="xs" c="dimmed" className="whitespace-nowrap">
          Signal sections
        </Text>
        <Button
          size="xs"
          variant="subtle"
          leftSection={<IconRefresh size={12} />}
          onClick={() => void load()}
          disabled={loading() || activeSections().length === 0}
          data-testid="market-sections-refresh"
        >
          Refresh
        </Button>
        <Button
          size="xs"
          variant={allowDelayed() ? "light" : "subtle"}
          aria-pressed={allowDelayed()}
          onClick={() => setAllowDelayed((value) => !value)}
          data-testid="market-sections-allow-delayed"
        >
          Include delayed
        </Button>
        <Box className="flex-1 min-w-0" />
        <Show when={(result()?.delayed_rows ?? 0) > 0}>
          <Badge size="xs" variant="light" color="warning" data-testid="market-sections-delayed">
            {result()!.delayed_rows} delayed
          </Badge>
        </Show>
        <Text size="xs" c="dimmed" className="font-numeric whitespace-nowrap">
          {result()?.row_count ?? 0} rows
        </Text>
        <Button
          size="xs"
          variant="subtle"
          leftSection={<IconPlus size={12} />}
          onClick={() => setManagerOpen(true)}
          data-testid="market-sections-add"
        >
          Add section
        </Button>
      </ToolbarRow>

      <Show when={result()?.note}>
        {(note) => (
          <Box
            role="note"
            data-testid="market-sections-note"
            className="flex-shrink-0 px-2 py-1 border border-fin-border rounded-sm bg-fin-surface"
          >
            <Text size="xs" c="dimmed">
              {note()}
            </Text>
          </Box>
        )}
      </Show>

      <Show
        when={error() === null}
        fallback={
          <Paper
            elevation={0}
            role="alert"
            data-testid="market-sections-error"
            className="flex-1 border border-fin-border border-l-[3px] border-l-fin-negative rounded-sm bg-fin-surface flex flex-col items-center justify-center gap-2 p-6 text-center"
          >
            <IconAlertCircle size={24} />
            <Text size="sm" fw={600}>
              Couldn’t load signal sections
            </Text>
            <Text size="xs" c="dimmed" data-testid="market-sections-error-message">
              {error()}
            </Text>
            <Button
              size="sm"
              variant="outline"
              leftSection={<IconRefresh size={12} />}
              onClick={() => void load()}
              data-testid="market-sections-retry"
            >
              Retry
            </Button>
          </Paper>
        }
      >
        <Show
          when={activeSections().length > 0}
          fallback={
            <Paper
              elevation={0}
              role="note"
              data-testid="market-sections-empty"
              className="flex-1 border border-fin-border rounded-sm bg-fin-surface flex items-center justify-center p-4"
            >
              <Text size="xs" c="dimmed">
                No enabled sections yet — add one to scan for signals.
              </Text>
            </Paper>
          }
        >
          {/* Bounded rows make each section table the only scrollport. An
              overflow-y-auto grid here competes with the table's wheel and
              stalls scrolling on the first data load. */}
          <Box
            data-testid="market-sections-grid"
            className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-2 auto-rows-[minmax(0,1fr)] gap-2 overflow-hidden"
          >
            <For each={activeSections()}>
              {(section) => {
                // One scan payload feeds every card. Filter it to this section's
                // own signal once: the heading count and the rendered table rows
                // must be the same set, not a count over a narrower set than the
                // table shows. The toolbar count stays global.
                const matchedRows = createMemo(() => {
                  const rows = result()?.rows;
                  return rows ? rows.filter((row) => row.signals?.[section.id] === true) : null;
                });
                const matchCount = createMemo(() => matchedRows()?.length ?? null);
                return (
                  <Paper
                    elevation={0}
                    data-testid={`section-card-${section.id}`}
                    className="min-w-0 min-h-0 border border-fin-border rounded-sm bg-fin-surface overflow-hidden flex flex-col"
                  >
                    <ToolbarRow
                      gap={8}
                      wrap={false}
                      data-testid={`section-card-heading-${section.id}`}
                      className="flex-shrink-0 px-2 py-1 border-b border-fin-border"
                    >
                      <Text
                        component="h3"
                        size="sm"
                        fw={700}
                        truncate
                        title={section.name}
                        className="text-ui-label min-w-0"
                        data-testid={`section-name-${section.id}`}
                      >
                        {section.name}
                      </Text>
                      <Show when={matchCount() !== null}>
                        <Text
                          size="xs"
                          c="dimmed"
                          className="text-ui-micro font-numeric whitespace-nowrap"
                          data-testid={`section-card-matches-${section.id}`}
                        >
                          {matchCount()} {matchCount() === 1 ? "match" : "matches"}
                        </Text>
                      </Show>
                    </ToolbarRow>
                    <Suspense fallback={<Skeleton h={120} visible />}>
                      <SectionTable
                        section={section}
                        rows={matchedRows() ?? []}
                        loading={loading()}
                        error={null}
                        dense
                        borderless
                        onOpenSymbol={
                          props.onOpenSymbol
                            ? (symbol) => {
                                props.onOpenSymbol?.(
                                  symbol,
                                  props.market === "america" ? "usa" : undefined,
                                );
                              }
                            : undefined
                        }
                      />
                    </Suspense>
                  </Paper>
                );
              }}
            </For>
          </Box>
        </Show>
      </Show>

      <Show when={managerOpen()}>
        <Suspense fallback={null}>
          <SectionManagerModal opened={managerOpen()} onClose={() => setManagerOpen(false)} />
        </Suspense>
      </Show>
    </Box>
  );
}

const NARROW_LOCKED_COLUMNS: string[] = [...MARKET_PRIMARY_IDS];

const STALE_AFTER_MS = 15 * 60 * 1000;
const STALE_CLOCK_MS = 30 * 1000;
// India / USA branches derived from the descriptors: a universe added to
// MARKET_UNIVERSE_DESCRIPTORS appears in the picker without touching this file.
const UNIVERSE_TREE = marketUniverseTree();

// The in-app chart has two data paths: the NSE dock for Indian listings and the
// US provider (selected by `?market=usa`) for NASDAQ/NYSE/AMEX. The symbol is
// passed through untouched — `BRK.B` stays `BRK.B` in the URL.
const USA_CHART_EXCHANGES = new Set(["nasdaq", "nyse", "amex"]);
const normalizeExchange = (exchange: string | undefined): string =>
  String(exchange ?? "").trim().toLowerCase();

const DRAWER_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** First-load sort. Not written by the store until the user actually clicks a header. */
const DEFAULT_TABLE_SORTING: SortEntry[] = [{ id: "market_cap_cr", desc: true }];

/**
 * The table prefs own the sort; the map dropdown only mirrors it when the primary
 * sorter names a metric the dropdown can express. Ascending is expressible only
 * for day change and symbol, so other ascending sorters leave the dropdown be.
 */
export function sortEntryToMarketSort(sorting: SortEntry[]): MarketSortKey | null {
  const primary = sorting[0];
  if (!primary) return null;
  switch (primary.id) {
    case "market_cap_cr":
      return primary.desc ? "mcap_desc" : null;
    case "day_change":
    case "change":
      return primary.desc ? "day_desc" : "day_asc";
    case "rsi":
      return primary.desc ? "rsi_desc" : null;
    case "relative_volume":
      return primary.desc ? "relvol_desc" : null;
    case "perf_w":
      return primary.desc ? "perf_w_desc" : null;
    case "perf_1m":
      return primary.desc ? "perf_1m_desc" : null;
    case "pos_52w":
      return primary.desc ? "pos_52w_desc" : null;
    case "symbol":
      return primary.desc ? null : "symbol_asc";
    default:
      return null;
  }
}

/**
 * Pure inverse of `sortEntryToMarketSort`. Kept as the documented mapping, but
 * the panel no longer uses it to drive the table: the map dropdown is local to
 * the map and the table sort has a single owner (table.market.grid).
 */
export function marketSortToSortEntry(sort: MarketSortKey): SortEntry | null {
  switch (sort) {
    case "mcap_desc":
      return { id: "market_cap_cr", desc: true };
    case "day_desc":
      return { id: "day_change", desc: true };
    case "day_asc":
      return { id: "day_change", desc: false };
    case "rsi_desc":
      return { id: "rsi", desc: true };
    case "relvol_desc":
      return { id: "relative_volume", desc: true };
    case "perf_w_desc":
      return { id: "perf_w", desc: true };
    case "perf_1m_desc":
      return { id: "perf_1m", desc: true };
    case "pos_52w_desc":
      return { id: "pos_52w", desc: true };
    case "symbol_asc":
      return { id: "symbol", desc: false };
    default:
      return null;
  }
}

function isSnapshotStale(asOf: string | null, nowMs: number): boolean {
  if (!asOf) return false;
  const parsed = Date.parse(asOf);
  if (Number.isNaN(parsed)) return false;
  return nowMs - parsed > STALE_AFTER_MS;
}

// Isolated memo boundary: chips/count/toolbar re-render on every filter click,
// but the 496-row grid must not re-reconcile until its `data` actually changes
// (i.e. the deferred pass commits). Without this, the synchronous commit that
// carries the chip/count text also re-renders every row.
export function MarketGrid(props: {
  data: MarketRow[];
  columns: ColumnDef<MarketRow>[];
  narrow: boolean;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  onRowClick: (row: MarketRow) => void;
  getRowStyle: (row: MarketRow) => JSX.CSSProperties | undefined;
  getRowTestId: (row: MarketRow) => string;
  onVisibleRowsChange?: (rows: MarketRow[]) => void;
  onSortedRowsChange?: (rows: MarketRow[]) => void;
  /** A preset owns the ordering; the grid must not re-sort the data it is given. */
  presetOwnsOrder?: boolean;
  /** A header click took over the ordering, so a preset no longer owns it. */
  onSortingChange?: () => void;
  /** Index/theme member-load failure copy; replaces the generic no-match message. */
  membersErrorMessage?: string | null;
  /** Re-invokes the failed member loader(s); shown as the empty state's action. */
  onRetryMembers?: () => void;
  /** Active index/theme members are still loading: table loader, not empty copy. */
  membersLoading?: boolean;
}) {
  const { prefs, setSorting, setColumnPrefs } = useTablePrefs("market.grid");
  // Empty saved prefs keep the historical first-load order; the store writes
  // only after a real sort change, so the default is never persisted on mount.
  // `presetOwnsOrder` is the third state: a mover preset whose sort has no
  // table column (volume, gap, range/ATR, 52W distances) clears the table sort
  // so the pre-sorted `data` order stands. Without it the mcap fallback silently
  // re-sorted those presets and three of them rendered identical rows.
  const sorting = (): SortEntry[] => {
    if (props.presetOwnsOrder) return [];
    // Single-sort grid: a restored prefs payload may carry stale secondary
    // entries from the table's multi-sort clicks — only the primary orders
    // (and is announced in the header), the rest are dropped on read.
    const primary = prefs().sorting[0];
    return primary ? [primary] : DEFAULT_TABLE_SORTING;
  };
  return (
    <Box
      data-testid="market-grid-host"
      data-market-narrow={props.narrow ? "true" : undefined}
      className="flex min-w-0 min-h-0 flex-1 flex-col"
    >
      <Show when={props.narrow}>
        {/* The table scrolls under the identity column; pin it in both the
            header and body so a row can always be named while scanning LTP. */}
        <style>{`
          [data-market-narrow="true"] th:first-of-type,
          [data-market-narrow="true"] td:first-of-type {
            position: sticky !important;
            left: 0;
          }
          [data-market-narrow="true"] th:first-of-type {
            z-index: 3;
            background-color: var(--color-fin-surface-alt) !important;
            box-shadow: 1px 0 0 0 var(--color-fin-border);
          }
          [data-market-narrow="true"] td:first-of-type {
            z-index: 2;
            background-color: var(--color-fin-surface) !important;
            box-shadow: 1px 0 0 0 var(--color-fin-border);
          }
        `}</style>
      </Show>
      <TanStackTable
        data={props.data}
        columns={props.columns}
        dataTestId="market-grid"
        ariaLabel="Market screener results"
        rowWindowSize={80}
        virtualize
        fillContainer
        dense
        minTableWidth={props.narrow ? MARKET_NARROW_PRIMARY_WIDTH : 1000}
        enableSorting
        stickyHeader
        tableId="market.grid"
        enableColumnControls
        // A saved wide order must not push NAME ahead of the narrow metrics,
        // but an empty order still lets the default-hidden extras stay hidden.
        columnPrefs={{
          order: props.narrow ? [] : prefs().order,
          hidden: prefs().hidden,
        }}
        onColumnPrefsChange={({ order, hidden }) => setColumnPrefs({ order, hidden })}
        // SYMBOL identifies the row; the other three are the narrow reading
        // order, so hiding one would leave the first screen unreadable.
        lockVisible={props.narrow ? NARROW_LOCKED_COLUMNS : ["symbol"]}
        sorting={sorting()}
        onSortingChange={(next) => {
          // Persist the single primary only: the table emits [clicked, ...previous]
          // (previous may be the synthesized default), which must not become
          // stale marked secondaries in the saved grid config.
          setSorting(next.slice(0, 1));
          props.onSortingChange?.();
        }}
        onRowClick={props.onRowClick}
        getRowStyle={props.getRowStyle}
        getRowTestId={props.getRowTestId}
        onVisibleRowsChange={props.onVisibleRowsChange}
        onSortedRowsChange={props.onSortedRowsChange}
        loading={props.membersLoading ?? false}
        loadingMessage="Loading members…"
        emptyMessage={
          props.membersErrorMessage ??
          (props.hasActiveFilters ? "No rows match the current filters" : "No market data")
        }
        emptyAction={
          props.membersErrorMessage && props.onRetryMembers ? (
            <Box className="flex items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                onClick={props.onRetryMembers}
                data-testid="market-members-retry"
              >
                Retry
              </Button>
              <Button
                size="xs"
                variant="subtle"
                onClick={props.onResetFilters}
                data-testid="market-empty-reset"
              >
                Reset filters
              </Button>
            </Box>
          ) : props.hasActiveFilters ? (
            <Button
              size="xs"
              variant="subtle"
              onClick={props.onResetFilters}
              data-testid="market-empty-reset"
            >
              Reset filters
            </Button>
          ) : undefined
        }
      />
    </Box>
  );
}

/**
 * Compact US index strip (wire `indices`): name, level, change and a source
 * chip per row. The caller renders it only when rows exist, so an absent list
 * (India, legacy cache, both index sources down) costs no band.
 */
function UsIndexStrip(props: { rows: UsIndexQuote[] }) {
  return (
    <Box
      role="group"
      aria-label="US index quotes"
      data-testid="market-index-strip"
      className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-fin-border bg-fin-surface px-2 py-1"
    >
      <For each={props.rows}>
        {(row) => {
          const id = () => row.symbol ?? row.name ?? "index";
          const chip = () => usIndexSourceChip(row);
          return (
            <Box
              data-testid={`market-index-${id()}`}
              title={indexTitle(row)}
              className="flex items-baseline gap-1 whitespace-nowrap"
            >
              <Text size="xs" c="dimmed" className="leading-none">
                {row.name ?? row.symbol}
              </Text>
              <Text
                size="xs"
                className="font-numeric leading-none"
                data-testid={`market-index-value-${id()}`}
              >
                {formatIndexLevel(row.close)}
              </Text>
              <Text
                size="xs"
                c={indexChangeTone(row.change)}
                className="font-numeric leading-none"
                data-testid={`market-index-change-${id()}`}
              >
                {formatPercentage(row.change)}
              </Text>
              <Show when={chip()}>
                <Badge
                  size="xs"
                  variant="light"
                  color={row.delayed ? "warning" : "success"}
                  data-testid={`market-index-source-${id()}`}
                >
                  {chip()}
                </Badge>
              </Show>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}

export interface MarketScreenerPanelProps {
  initialView?: MarketViewMode;
  onViewChange?: (view: MarketViewMode) => void;
  /** Vis tab selected by `?vis=`; unknown ids fall back to the registry default. */
  initialVis?: VisMode;
  onVisChange?: (vis: VisMode) => void;
  /**
   * Deep-linked sector (`?sector=` from a notification or an in-page Vis /
   * Tailwind drill): drilled into once per distinct value, after saved-config
   * hydration and only when the loaded snapshot knows the name (exact, then
   * case-insensitive). Unknown names are ignored silently.
   */
  initialSector?: string;
  /**
   * Universes from `?universe=` (comma-separated, first = primary). Absent or
   * empty falls back to the saved config, then to the All NSE default.
   */
  initialUniverses?: readonly MarketUniverse[];
  /**
   * Wire layout override. `"columns"` (the default) requests `columns-v1`;
   * `"json"` requests the legacy rows envelope. Tests pass this explicitly.
   */
  wireFormat?: "columns" | "json";
  /**
   * Screener sub-tabs supplied by the shell; rendered as the left segment
   * of the command bar at ≥1024px (the shell hides its own header row
   * there). Below 1024px the shell header row owns them instead.
   */
  headerTabs?: JSX.Element;
}

export function MarketScreenerPanel(props: MarketScreenerPanelProps = {}) {
  // The picker is a multi-select, but most of this panel is still single-market:
  // the FIRST selected universe is the primary one that owns filters, chips,
  // currency, spotlight and the saved config; the rest only contribute merged
  // snapshot rows. `?universe=` seeds the list; the saved config restores one.
  // Entry-wise equality: re-applying the same list (hydration, normalization)
  // must not notify and re-render every row.
  const sameUniverseList = (a: MarketUniverse[], b: MarketUniverse[]) =>
    a.length === b.length && a.every((value, index) => value === b[index]);
  const [universes, setUniverses] = createSignal<MarketUniverse[]>(
    normalizeMarketUniverseList(props.initialUniverses),
    { equals: sameUniverseList },
  );
  const universe = (): MarketUniverse => universes()[0] ?? DEFAULT_MARKET_UNIVERSE;
  // A URL list is an explicit instruction: hydration must not overwrite it.
  const hasUrlUniverses = (props.initialUniverses?.length ?? 0) > 0;
  const [search, setSearch] = createSignal("");
  // Committed search tokens (exact-symbol filter). Session-local like
  // `search` — never persisted — and capped at the backend's symbols max.
  const [searchTokens, setSearchTokens] = createSignal<string[]>([]);
  const [searchSuggestions, setSearchSuggestions] = createSignal<SymbolResult[]>([]);
  // Trimmed query the published suggestions were fetched for. During the
  // debounce after further typing the previous list stays visible, so Enter
  // must only consume it while it still describes the current input.
  let suggestionsFor = "";
  const [suggestionsOpen, setSuggestionsOpen] = createSignal(false);
  const [debouncedSearch] = useDebouncedValue(search, 250);

  const visibleSuggestions = createMemo(() =>
    searchSuggestions().filter(
      (suggestion) => !searchTokens().includes(suggestion.symbol.trim().toUpperCase()),
    ),
  );

  // The command bar clips overflow, so the suggestion menu is portalled to
  // <body> and fixed under the input (the MultiSelect placement pattern).
  const [suggestionMenuPos, setSuggestionMenuPos] = createSignal<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  // A fixed menu under the input has to follow scroll/resize, but both events
  // arrive in bursts (scroll is capture-phase, so every inner scroller counts)
  // and each placement costs a querySelector + forced layout read + re-render.
  // Coalesce them into at most one measurement per frame.
  let suggestionMenuFrame = 0;
  const placeSuggestionMenu = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="market-search"]');
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setSuggestionMenuPos({
      top: rect.bottom + 4,
      left: rect.left,
      width: Math.max(rect.width, 240),
    });
  };
  const scheduleSuggestionMenuPlacement = () => {
    if (suggestionMenuFrame) return;
    suggestionMenuFrame = requestAnimationFrame(() => {
      suggestionMenuFrame = 0;
      placeSuggestionMenu();
    });
  };
  createEffect(() => {
    if (!suggestionsOpen() || visibleSuggestions().length === 0) {
      setSuggestionMenuPos(null);
      return undefined;
    }
    queueMicrotask(placeSuggestionMenu);
    window.addEventListener("resize", scheduleSuggestionMenuPlacement);
    window.addEventListener("scroll", scheduleSuggestionMenuPlacement, true);
    onCleanup(() => {
      window.removeEventListener("resize", scheduleSuggestionMenuPlacement);
      window.removeEventListener("scroll", scheduleSuggestionMenuPlacement, true);
      if (suggestionMenuFrame) {
        cancelAnimationFrame(suggestionMenuFrame);
        suggestionMenuFrame = 0;
      }
    });
    return undefined;
  });

  // CorrelationTab precedent: debounced symbol/NSE-name lookup, <2 chars
  // never fetches, and a superseded request can never publish over a newer one.
  createEffect(() => {
    const q = debouncedSearch().trim();
    if (q.length < 2) {
      setSearchSuggestions([]);
      suggestionsFor = "";
      return;
    }
    let active = true;
    onCleanup(() => {
      active = false;
    });
    searchSymbols(q, 10)
      .then((results) => {
        if (active) {
          setSearchSuggestions(results);
          suggestionsFor = q;
        }
      })
      .catch(() => {
        if (active) {
          setSearchSuggestions([]);
          suggestionsFor = "";
        }
      });
  });

  const commitSearchTokens = (rawTokens: readonly string[]) => {
    const incoming = rawTokens.map((token) => token.trim().toUpperCase()).filter(Boolean);
    if (incoming.length === 0) return;
    setSearchTokens((current) => {
      const next = [...current];
      for (const token of incoming) {
        if (next.length >= MARKET_SYMBOLS_MAX) break;
        if (!next.includes(token)) next.push(token);
      }
      return next.length === current.length ? current : next;
    });
  };

  const clearSearchSuggestions = () => {
    setSearchSuggestions([]);
    suggestionsFor = "";
    setSuggestionsOpen(false);
  };

  const addSearchToken = (symbol: string) => {
    commitSearchTokens([symbol]);
    setSearch("");
    clearSearchSuggestions();
  };

  const removeSearchToken = (token: string) =>
    setSearchTokens((tokens) => tokens.filter((current) => current !== token));

  const handleSearchInput = (value: string) => {
    if (value.includes(",")) {
      // Paste/IME path: every segment before the last comma is a complete
      // token; the tail stays as the in-progress text (keydown handles the
      // single-keystroke comma before the character lands).
      const parts = value.split(",");
      const tail = parts.pop() ?? "";
      commitSearchTokens(parts);
      setSearch(tail);
      // When the tail equals the previous signal Solid skips the DOM write,
      // leaving the pasted "a,b" on screen while the signal holds only "b".
      const inputEl = document.querySelector<HTMLInputElement>('[data-testid="market-search"]');
      if (inputEl && inputEl.value !== tail) inputEl.value = tail;
      if (tail.trim().length < 2) clearSearchSuggestions();
      else setSuggestionsOpen(true);
      return;
    }
    setSearch(value);
    if (value.trim().length < 2) clearSearchSuggestions();
    else setSuggestionsOpen(true);
  };

  const handleSearchKeyDown = (event: KeyboardEvent) => {
    if (event.key === ",") {
      event.preventDefault();
      addSearchToken(search());
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const first = visibleSuggestions()[0];
      const suggestionsCurrent =
        suggestionsOpen() &&
        suggestionsFor !== "" &&
        suggestionsFor.toUpperCase() === search().trim().toUpperCase();
      if (first && suggestionsCurrent) addSearchToken(first.symbol);
      else if (search().trim()) addSearchToken(search());
      return;
    }
    if (event.key === "Backspace" && search() === "" && searchTokens().length > 0) {
      event.preventDefault();
      setSearchTokens((tokens) => tokens.slice(0, -1));
      return;
    }
    if (event.key === "Escape") clearSearchSuggestions();
  };
  const [filters, setFilters] = createSignal<MarketFilterState>(defaultMarketFilters());
  // Session-local breadth touch filter (52W / up-down volume clicks on the
  // breadth strip): deliberately NOT a `MarketFilterState` field — it is
  // never persisted or sent to the snapshot endpoint, and runs through the
  // client-side `surfacedRows` predicate (`breadthKind`) instead.
  const [breadthTouch, setBreadthTouch] = createSignal<BreadthTouchKind | null>(null);

  // Spotlight palette: the search modules own index/recents/themes data; the
  // panel owns only the open flag, the loaded membership sets the
  // `surfacedRows` predicate needs, and applying a picked item. ⌘K lives in
  // GlobalSpotlightHost, which reaches this palette through the window
  // opener registered below. The palette universe collapses every India
  // universe to "india" (its cache/TTL and recents keys are per market, not
  // per universe pick).
  const spotlightUniverse = (): "india" | "usa" => (universe() === "us" ? "usa" : "india");
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [spotlightThemes, setSpotlightThemes] = createSignal<SpotlightThemeInput[]>([]);
  const [spotlightThemeMembers, setSpotlightThemeMembers] =
    createSignal<ReadonlyMap<string, ReadonlySet<string>> | null>(null);
  // Member-load failures are panel-local state, kept apart from the member
  // sets themselves: `null` members mean "still loading" to `surfacedRows`,
  // so without these the grid cannot tell a failed load from a pending one
  // (or from a loaded set that intersects nothing). The theme flag latches
  // until a retry or a spotlight-universe reload; it only surfaces while a
  // themes filter is active (derived below), so clearing the chip hides it.
  const [spotlightThemeMembersError, setSpotlightThemeMembersError] = createSignal(false);
  const [spotlightIndexMembersErrorId, setSpotlightIndexMembersErrorId] = createSignal<
    string | null
  >(null);
  const [spotlightIndex, setSpotlightIndex] = createSignal<SpotlightIndex | null>(
    loadSpotlightCache(spotlightUniverse()),
  );
  // Recents storage is shared with the global palette, whose page/action
  // rows are dead here (`spotlightApplyPatch` is null for them in the
  // market context), so only market kinds may enter this palette's Recent
  // group. Filter at every inflow to the signal below; the shared
  // storage itself is left untouched for the global palette.
  const MARKET_RECENT_KINDS: ReadonlySet<SpotlightItem["kind"]> = new Set([
    "stock",
    "etf",
    "sector",
    "theme",
    "index",
  ]);
  const filterMarketRecents = (items: readonly SpotlightItem[]): SpotlightItem[] =>
    Array.isArray(items)
      ? items.filter((item) => Boolean(item) && MARKET_RECENT_KINDS.has(item.kind))
      : [];
  const loadMarketRecents = (u: "india" | "usa"): SpotlightItem[] =>
    filterMarketRecents(loadRecents(u));
  const [spotlightRecents, setSpotlightRecents] = createSignal<SpotlightItem[]>(
    loadMarketRecents(spotlightUniverse()),
  );
  const [spotlightIndexMembers, setSpotlightIndexMembers] = createSignal<{
    id: string;
    members: ReadonlySet<string>;
  } | null>(null);
  let spotlightIndexLoadSeq = 0;
  // Wholesale indexId replacements (chip clear, reset, universe switch,
  // hydrated config) invalidate any in-flight members load: bumping the
  // sequence drops its resolution, and nulling the set keeps the predicate
  // fail-closed until the loader effect fetches the current indexId.
  const invalidateSpotlightIndexLoad = () => {
    spotlightIndexLoadSeq += 1;
    setSpotlightIndexMembers(null);
    setSpotlightIndexMembersErrorId(null);
  };

  // Loaded once per spotlight universe (the memo keeps india-internal
  // universe switches from refetching): the theme list feeds the index
  // builder, the member map is the themes predicate's membership set. The
  // fetcher short-circuits USA to []/empty Map without fetching (the curated
  // taxonomy is India-only). Themes degrade to [] on failure; members stay
  // null (fail-closed per `surfacedRows`) and the failure is recorded so the
  // grid can say so instead of reading as "no matches".
  const spotlightUniverseMemo = createMemo(() => spotlightUniverse());
  createEffect(() => {
    const u = spotlightUniverseMemo();
    let disposed = false;
    onCleanup(() => {
      disposed = true;
    });
    // A spotlight-universe switch starts a fresh load, so a failure latched
    // for the previous universe must not carry into it.
    setSpotlightThemeMembersError(false);
    void fetchSpotlightThemes(undefined, { universe: u })
      .then((themes) => {
        if (!disposed) setSpotlightThemes(themes);
      })
      .catch(() => {
        if (!disposed) setSpotlightThemes([]);
      });
    void fetchSpotlightThemeMembers(undefined, { universe: u })
      .then((members) => {
        if (!disposed) {
          setSpotlightThemeMembers(members);
          setSpotlightThemeMembersError(false);
        }
      })
      .catch(() => {
        if (!disposed) {
          setSpotlightThemeMembers(null);
          setSpotlightThemeMembersError(true);
        }
      });
  });

  // Recents and the cached (pre-first-rows) index are keyed by spotlight
  // universe, so an india<->usa switch reloads both; a built index for the
  // incoming universe is kept (the debounced rebuild below refreshes it).
  createEffect(() => {
    const u = spotlightUniverse();
    setSpotlightRecents(loadMarketRecents(u));
    setSpotlightIndex((prev) => (prev?.universe === u ? prev : loadSpotlightCache(u)));
  });

  // Index members for a restored/externally-set `indexId` (saved config): a
  // hydrated indexId arrives without a load — and `surfacedRows` is
  // fail-closed for an active index with no member set, so without this the
  // table would stay empty. The sequence token drops a stale resolution on a
  // newer pick; the loader itself memoises per id, so the apply path's own
  // load and this effect's load share one fetch.
  createEffect(() => {
    const indexId = filters().indexId;
    if (!indexId || spotlightIndexMembers()?.id === indexId) return;
    // A latched failure for this id stops the effect re-loading it on every
    // unrelated filter change; only the grid's Retry (or a fresh pick/chip
    // clear via `invalidateSpotlightIndexLoad`) starts another attempt.
    // Read untracked so recording the failure cannot itself re-run this.
    if (untrack(spotlightIndexMembersErrorId) === indexId) return;
    const seq = ++spotlightIndexLoadSeq;
    void loadSpotlightIndexMembers(indexId)
      .then((members) => {
        if (seq !== spotlightIndexLoadSeq) return;
        setSpotlightIndexMembers({ id: indexId, members: new Set(members) });
        setSpotlightIndexMembersErrorId(null);
      })
      .catch(() => {
        if (seq !== spotlightIndexLoadSeq) return;
        // Leave members untouched (still null): recording {id, ∅} would
        // satisfy the guard above and read as a loaded-but-empty index.
        setSpotlightIndexMembersErrorId(indexId);
      });
  });

  // Which active membership dimensions failed / are still pending, derived
  // from the filters plus the signals above. Inactive dimensions never
  // surface either state, so clearing a chip (or resetting filters) exits
  // the error/loading copy immediately.
  const failedMembersDimensions = createMemo<Array<"index" | "theme">>(() => {
    const f = filters();
    const dims: Array<"index" | "theme"> = [];
    if (f.indexId && spotlightIndexMembersErrorId() === f.indexId) dims.push("index");
    if ((f.themes?.length ?? 0) > 0 && spotlightThemeMembersError()) dims.push("theme");
    return dims;
  });
  const membersLoadFailureText = createMemo<string | null>(() => {
    const dims = failedMembersDimensions();
    if (dims.length === 0) return null;
    const label =
      dims.length > 1 ? "Index and theme" : dims[0] === "index" ? "Index" : "Theme";
    return `Couldn’t load ${label} members`;
  });
  const membersLoadPending = createMemo(() => {
    const f = filters();
    const failed = failedMembersDimensions();
    const indexPending =
      !!f.indexId &&
      spotlightIndexMembers()?.id !== f.indexId &&
      !failed.includes("index");
    const themePending =
      (f.themes?.length ?? 0) > 0 &&
      spotlightThemeMembers() === null &&
      !failed.includes("theme");
    return indexPending || themePending;
  });

  // Re-invokes the same loader(s) that failed. Manual only — a failed retry
  // simply re-latches the error, so there is no retry loop.
  const retrySpotlightMembersLoad = () => {
    const dims = failedMembersDimensions();
    const indexId = filters().indexId;
    if (dims.includes("index") && indexId) {
      const seq = ++spotlightIndexLoadSeq;
      setSpotlightIndexMembersErrorId(null);
      setSpotlightIndexMembers(null);
      void loadSpotlightIndexMembers(indexId)
        .then((members) => {
          if (seq !== spotlightIndexLoadSeq) return;
          setSpotlightIndexMembers({ id: indexId, members: new Set(members) });
        })
        .catch(() => {
          if (seq !== spotlightIndexLoadSeq) return;
          setSpotlightIndexMembersErrorId(indexId);
        });
    }
    if (dims.includes("theme")) {
      const u = spotlightUniverse();
      setSpotlightThemeMembersError(false);
      setSpotlightThemeMembers(null);
      void fetchSpotlightThemeMembers(undefined, { universe: u })
        .then((members) => {
          if (untrack(spotlightUniverse) !== u) return;
          setSpotlightThemeMembers(members);
        })
        .catch(() => {
          if (untrack(spotlightUniverse) !== u) return;
          setSpotlightThemeMembers(null);
          setSpotlightThemeMembersError(true);
        });
    }
  };
  // The persisted rail preference. `undefined` means the user has never
  // toggled the desktop rail: the effective state then defaults to collapsed
  // (see `railCollapsed` below) and that default is never written back as
  // if it were a user choice.
  const [railPref, setRailPref] = createSignal<boolean | undefined>(undefined);
  // Set by any desktop toggle/collapse click. A toggle made while the saved
  // config GET is still in flight must not be overwritten when it lands.
  let railInteracted = false;
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  const [viewMode, setViewMode] = createSignal<MarketViewMode>(normalizeMarketView(props.initialView));
  // Sections is an overlay tab, not a MarketViewMode: the saved-config and URL
  // vocabularies stay unchanged, and leaving the tab restores the previous view.
  const [sectionsActive, setSectionsActive] = createSignal(false);
  const activeTab = (): ScreenerTab => (sectionsActive() ? "sections" : viewMode());
  // The Vis tab renders through the registry. The shell owns `?vis=` (mirroring
  // `?view=`): this signal is seeded from it and reports every change so a
  // reload restores the same renderer. It is still never a saved config — the
  // choice must not echo back through save()/scheduleSave().
  const [visMode, setVisMode] = createSignal<VisMode>(normalizeVis(props.initialVis));
  const [quadrantPreset, setQuadrantPreset] = createSignal<QuadrantPreset>(
    quadrantPresetFromVis(props.initialVis),
  );
  // Default to Day Change so the full-snapshot heatmap shows meaningful tile
  // variation. Saved config overrides this below.
  const [sizeBy, setSizeBy] = createSignal<MarketSizeMetric>(DEFAULT_MARKET_SIZE_METRIC);
  // Value is a view, not a separate page: every Market filter lives in this
  // component's signals, so switching back restores the table as it was.
  const showMarketChrome = () => viewMode() !== "value" && !sectionsActive();
  const [selectedSymbol, setSelectedSymbol] = createSignal<string | null>(null);
  const watchlist = useWatchlistStore();
  const [bulkSelected, setBulkSelected] = createSignal<string[]>([]);
  const [bulkDialogOpen, setBulkDialogOpen] = createSignal(false);
  const [bulkUse1m, setBulkUse1m] = createSignal(false);
  const [bulkThreshold, setBulkThreshold] = createSignal("0.5");
  const [bulkDirection, setBulkDirection] = createSignal<"any" | "up" | "down">("any");
  const [bulkBusy, setBulkBusy] = createSignal(false);
  const [bulkMessage, setBulkMessage] = createSignal<string | null>(null);
  const [bulkError, setBulkError] = createSignal<string | null>(null);
  const dock = useSymbolDock();
  const navigate = useNavigate();
  // Shares the same ref-counted store instance as MarketGrid. The table's
  // TanStack sort is the single source of truth; the map/snapshot enum is derived
  // from it below (one-way) instead of being bridged in both directions.
  const {
    prefs: tablePrefs,
    setSorting: setTableSorting,
  } = useTablePrefs("market.grid");

  /**
   * A preset's ordering has to reach the grid. TanStack owns ordering from
   * `prefs().sorting` and re-sorts whatever `data` it is handed, so setting only
   * `filters.sort` left different presets rendering identical row order.
   *
   * Two cases:
   * - the sort maps to a real column (day/mcap/relvol/...) -> drive the table;
   * - it does not (volume, gap, range/ATR, 52W distances have no column) ->
   *   CLEAR the table's sorting so the already-sorted `data` order stands.
   */
  const [presetOwnsOrder, setPresetOwnsOrder] = createSignal(false);
  const applyPreset = (patch: Partial<MarketFilterState>) => {
    const { sort, ...bounds } = patch;
    // A preset owns both bounds and order; showing the table makes the applied
    // result visible instead of leaving the user on the Value/Vis surface.
    if (sort) setViewMode("table");
    if (Object.keys(bounds).length > 0) {
      setFilters((current) => mergeMoverPresetFilters(current, bounds));
    }
    if (!sort) {
      setPresetOwnsOrder(false);
      return;
    }
    const entry = marketSortToSortEntry(sort);
    // A column the grid can sort by -> drive the table. Otherwise the grid stops
    // sorting and `filteredRows` orders by `filters.sort`, so that has to be set
    // too — clearing the table alone left the previous sort in place, which is
    // why Most Active / Top Turnover / Range Expansion all rendered mcap order.
    setPresetOwnsOrder(entry == null);
    if (entry) setTableSorting([entry]);
    // Always record it: with no table column this is the only thing that orders
    // the rows, and with one it keeps the map/snapshot enum in step.
    patchFilters({ sort });
  };

  // Only the toolbar's stale badge subscribes to the clock: a snapshot ages
  // past 15 minutes while the tab sits open and no new data will arrive to
  // re-run the memo, so `Date.now()` cannot be read inside it.
  const [nowMs, setNowMs] = createSignal(Date.now());
  createEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), STALE_CLOCK_MS);
    onCleanup(() => clearInterval(id));
  });

  let drawerEl: HTMLDivElement | undefined;
  let toggleEl: HTMLElement | undefined;

  // Saved config: `?view=` wins when present, saved state is the fallback for a
  // bare `/screener`, defaults otherwise. Hydration is applied in one batch and
  // `prevUniverse` is moved first — see the reset effect below.
  let prevUniverse = universe();
  const applySavedConfig = (value: MarketConfigValue) => {
    // A saved `fnoOnly` can only have come from an India session. In a universe
    // without F&O every row carries `fno:false`, so leaving it set would hide the
    // whole snapshot behind a toggle the rail does not even render. Clear it at
    // the boundary so state, toggle, chip and filter cannot disagree.
    const restoredFilters = universeHasFno(value.universe)
      ? value.filters
      : { ...value.filters, fnoOnly: false };
    batch(() => {
      invalidateSpotlightIndexLoad();
      // Announce the hydrated universe to the reset effect before the signal
      // moves: restoring nifty500 must not wipe the sectors restored with it.
      // A `?universe=` list is authoritative, so it is left untouched.
      if (!hasUrlUniverses) {
        prevUniverse = value.universe;
        setUniverses([value.universe]);
      }
      setFilters(restoredFilters);
      setViewMode(value.view);
      // The saved field is now called `sizeBy` on the wire (with `colorBy` kept
      // for backwards compatibility). A bare defaults payload is the store's
      // no-saved-row fallback, not a user choice, so it must not undo the
      // day-change default.
      if (hasPersistedMarketConfig(value)) {
        setSizeBy(value.sizeBy ?? value.colorBy ?? DEFAULT_MARKET_SIZE_METRIC);
      }
      // The saved rail preference applies only when one exists and the user
      // has not already toggled this session: a stale GET must never undo a
      // click that landed while hydration was in flight. `hasPersisted…`
      // deliberately does not gate this — it compares filters/size only, so
      // a config differing solely by railCollapsed would read unpersisted.
      if (!railInteracted && value.railCollapsed !== undefined) {
        setRailPref(value.railCollapsed);
      }
    });
  };
  const savedConfig = useMarketConfig({
    // `?view=` is lossy on the way in: the shell parses a missing param to
    // "table" and never writes `?view=table` back, so `table` cannot be told
    // apart from a bare link. Only a non-default view is a present-tense
    // instruction; everything else falls back to the saved layout.
    urlView: props.initialView && props.initialView !== "table" ? props.initialView : undefined,
    onApply: applySavedConfig,
  });
  const savedConfigError = () => savedConfig.error();
  const savedConfigFailed = () =>
    savedConfigError() === "not_saved" || savedConfigError() === "invalid";
  const wireFormat = (() => {
    if (props.wireFormat) return props.wireFormat === "json" ? undefined : "columns";
    // `?wire=json` is the rollback switch: force the legacy rows envelope
    // without a rebuild.
    if (typeof window === "undefined") return "columns";
    return new URLSearchParams(window.location.search).get("wire") === "json"
      ? undefined
      : "columns";
  })();
  // Latch the one-way "config settled" fact. Reading `savedConfig.hydrated()`
  // directly inside the snapshot `enabled` gate would track the store's version
  // signal, so every filter edit (which notifies the store) would abort and
  // re-issue the full snapshot. The latch is set once and never flips back.
  const [configReady, setConfigReady] = createSignal(false);
  createEffect(() => {
    if (savedConfig.hydrated()) setConfigReady(true);
  });
  // The symbol cell opens the dock directly (it stops row-click propagation),
  // so the list must follow the dock or the chart's row never highlights and
  // the arrow-key handler has no anchor.
  createEffect(() => {
    const shown = dock.symbol?.();
    if (shown && shown !== selectedSymbol()) setSelectedSymbol(shown);
  });

  /** One path for selection affordances: row, symbol text, map tile, keyboard.
   *  The exchange travels with the symbol so US rows reach the US chart
   *  provider (the dock routes on it) instead of fetching NSE data. The
   *  chart icon routes separately by exchange (see `openChart`). */
  const selectAndOpen = (symbol: string, exchange?: string) => {
    setSelectedSymbol(symbol);
    dock.open(symbol, "chart", exchange);
  };

  // The chart icon picks the data provider from the row's exchange. US rows
  // navigate to the route that selects the US provider; everything else keeps
  // the existing dock (row/text selection still goes through `selectAndOpen`).
  const openChart = (symbol: string, exchange: string | undefined) => {
    if (USA_CHART_EXCHANGES.has(normalizeExchange(exchange))) {
      navigate(`/chart/${encodeURIComponent(symbol)}?market=usa`);
      return;
    }
    dock.open(symbol);
  };
  const isNarrow = useMediaQuery("(max-width: 1023px)");
  const isWide = useMediaQuery("(min-width: 1400px)");
  // The full breadth form only fits the command bar alongside tabs+search
  // at this width; below it the compact form keeps Config uncropped.
  const isVeryWide = useMediaQuery("(min-width: 1700px)");
  // Effective desktop rail state: a saved/explicit preference wins at every
  // width; with no preference the rail starts collapsed at every desktop
  // width — the main column owns the viewport by default, and the toolbar
  // toggle (with its active-filter count) is one click away. Only an
  // explicit toggle writes a preference (see the autosave payload below).
  // Below 1024px this is unused: the drawer path owns that range.
  const railCollapsed = (): boolean => railPref() ?? true;
  // Dock-open compact command bar: the dock outlet/rail shrinks the panel
  // width (fixed rail below 1400px), so the bar sheds segments in ladder
  // order (count pill → breadth segments → stale badge → reset label)
  // instead of clipping controls mid-number/mid-word.
  const dockOpen = (): boolean => dock.symbol?.() != null;
  const dockCompact = (): boolean => dockOpen() && !isWide();
  // Sub-900 results lead with the four metrics a row cannot be read without.
  const narrow = useMarketNarrow();
  // The Vis toolbar shares the treemap's narrow threshold: below it the helper
  // label is dropped and controls wrap into their own rows instead of colliding.
  const visToolbarCompact = useMediaQuery(`(max-width: ${NARROW_TREEMAP_MAX_WIDTH - 1}px)`);

  // The backend owns filtering: every bound (and `q`, from the session-local
  // search signal — never persisted) travels as builder params on the
  // snapshot request, so a filter change is a new server-filtered snapshot.
  // Committed tokens ride along as exact `symbols=` and suppress `q` in the
  // builder; they AND with every other bound server-side.
  const snapshotFilterParams = createMemo(() =>
    buildSnapshotFilterParams(
      {
        ...filters(),
        // The settled text, not the live signal: q is a network filter, so it
        // must not re-issue a request per keystroke. The input, chips and
        // suggestion menu still track the raw signal.
        search: debouncedSearch(),
        // Same predicate as the rail toggle and the chip builder: an F&O-less
        // universe has no `fno` rows, so an inherited flag must never filter.
        fnoOnly: filters().fnoOnly && universeHasFno(universe()),
      },
      universe(),
      { symbols: searchTokens() },
    ),
  );

  // One gate definition shared by the direct hooks below, their hub stream
  // lifetime acquires, and their version-driven refreshes — they must not
  // drift apart.
  const primarySnapshotEnabled = () =>
    viewMode() !== "value" && !sectionsActive() && configReady();
  const overallSnapshotEnabled = () =>
    VIS_DATA_SCOPE[visMode()] === "overall" && primarySnapshotEnabled();

  const {
    snapshot,
    rows,
    total,
    updateMode,
    asOf,
    isLoading,
    error,
    refresh,
    stale: cachedStale,
    ageSec,
    warming,
    snapshotVersion: primarySnapshotVersion,
  } = useMarketSnapshotSolid(universe, {
    // Wait for `market.filters` so the first snapshot is the saved universe,
    // not defaults followed by a second fetch when hydration lands.
    enabled: primarySnapshotEnabled,
    deferCacheUntilEnabled: true,
    wireFormat,
    // Reactive getter (mirrors `MarketSnapshotParams.filters`): the hook
    // tracks it like the universe, so any filter/search change refetches.
    // Search text settles through the existing 250ms debounce before it
    // becomes `q`, so a keystroke burst is one request; the snapshot is
    // singleflight-cached server-side, so no second debounce is layered here.
    filters: snapshotFilterParams,
    // While the hub SSE for this universe is healthy the push drives
    // freshness, so the poll is only a 60s safety net; absent/dead stream
    // keeps the hook's 5s live cadence. The wrapper re-reads the current
    // universe so a universe switch subscribes to that universe's stream.
    safetyPollWhenHealthyMs: 60000,
    streamHealthy: () => marketSnapshotStreamState?.(universe())?.healthy() ?? false,
  });

  // Themes joins curated members that can sit outside the selected universe, so
  // it alone reads the all-equity snapshot. Every other vis stays on the
  // selected universe — no second scan for sector treemap, heatmap or tables.
  const {
    rows: overallRows,
    snapshotVersion: overallSnapshotVersion,
    isLoading: overallIsLoading,
    refresh: overallRefresh,
  } = useMarketSnapshotSolid(() => "all_equity", {
    enabled: overallSnapshotEnabled,
    deferCacheUntilEnabled: true,
    wireFormat,
    // Same safety-poll contract as the primary hook, for the all-equity
    // stream the breadth pill's hub entry already keeps alive.
    safetyPollWhenHealthyMs: 60000,
    streamHealthy: () => marketSnapshotStreamState?.("all_equity")?.healthy() ?? false,
  });

  // The direct hooks above own the data (wire override + enabled gates), but
  // the hub SSE only runs inside acquireMarketSnapshot entries — without an
  // entry for a non-pill universe (e.g. nifty50) its streamState.healthy
  // stays forever false and the safety poll never demotes. Acquire purely
  // to own stream lifetime (`streamOnly`: entry data unused here, and its
  // hook must not duplicate the direct hook's fetch for the same universe).
  // onCleanup inside the effect releases on gate/universe change and on
  // unmount; the hub refcounts, so a pill-held all_equity entry is shared.
  createEffect(() => {
    if (!primarySnapshotEnabled()) return;
    const entry = acquireMarketSnapshot(universe(), {
      deferCacheUntilEnabled: true,
      streamOnly: true,
    });
    onCleanup(() => releaseMarketSnapshot(entry));
  });
  createEffect(() => {
    if (!overallSnapshotEnabled()) return;
    const entry = acquireMarketSnapshot("all_equity", {
      deferCacheUntilEnabled: true,
      streamOnly: true,
    });
    onCleanup(() => releaseMarketSnapshot(entry));
  });

  // Multi-universe data: the primary hook above owns the filtered snapshot of
  // the FIRST universe; every additional selection borrows one data entry from
  // the same hub (one SSE/poll per universe, ref-counted — never a second
  // stream per universe). Entries are diffed so adding or reordering a
  // universe keeps the streams already held.
  const extraEntries = new Map<MarketUniverse, ReturnType<typeof acquireMarketSnapshot>>();
  const [extraEntriesVersion, setExtraEntriesVersion] = createSignal(0);
  createEffect(() => {
    const wanted = primarySnapshotEnabled() ? universes().slice(1) : [];
    const wantedSet = new Set(wanted);
    let changed = false;
    const removed = [...extraEntries.keys()].filter((u) => !wantedSet.has(u));
    for (const u of removed) {
      releaseMarketSnapshot(extraEntries.get(u)!);
      extraEntries.delete(u);
      changed = true;
    }
    for (const u of wanted) {
      if (extraEntries.has(u)) continue;
      extraEntries.set(u, acquireMarketSnapshot(u, { deferCacheUntilEnabled: true }));
      changed = true;
    }
    if (changed) setExtraEntriesVersion((v) => v + 1);
  });
  onCleanup(() => {
    for (const entry of extraEntries.values()) releaseMarketSnapshot(entry);
    extraEntries.clear();
  });

  // One row per symbol across every selected universe: primary rows first,
  // then each additional universe in pick order, so a duplicate symbol keeps
  // its first (primary) listing. The merged length is the honest unique count
  // the toolbar reports instead of a sum of overlapping universe totals.
  const mergedRows = createMemo<MarketRow[]>(() => {
    extraEntriesVersion();
    const bySymbol = new Map<string, MarketRow>();
    const push = (row: MarketRow) => {
      const symbol = row.symbol?.trim();
      if (!symbol || bySymbol.has(symbol)) return;
      bySymbol.set(symbol, row);
    };
    for (const row of rows()) push(row);
    for (const u of universes().slice(1)) {
      const entry = extraEntries.get(u);
      if (!entry) continue;
      for (const row of entry.hook.rows()) push(row);
    }
    return [...bySymbol.values()];
  });
  const mergedTotal = createMemo(() => mergedRows().length);

  // Push bridging: the demoted 60s safety poll would otherwise lag hub
  // delta frames by up to a minute. A hub stream version the direct hook
  // has not applied yet triggers one conditional refresh; the fetch lands
  // on that version, so the comparison then stops it (no loop). While a
  // fetch is in flight the jump is ignored — tracking isLoading re-runs
  // this effect when it settles, and the same comparison decides there.
  // refresh() itself only nudges the hook's fetch effect, which re-checks
  // `enabled`, but the gates are applied here too so a disabled hook's
  // nonce is never churned.
  createEffect(() => {
    const version = marketSnapshotStreamState?.(universe())?.version() ?? null;
    if (!version || !primarySnapshotEnabled() || isLoading()) return;
    if (version !== primarySnapshotVersion()) refresh(false);
  });
  createEffect(() => {
    const version = marketSnapshotStreamState?.("all_equity")?.version() ?? null;
    if (!version || !overallSnapshotEnabled() || overallIsLoading()) return;
    if (version !== overallSnapshotVersion()) overallRefresh(false);
  });

  // Debounced spotlight rebuild from the snapshot rows the panel already
  // has. Any rows/universe/themes change re-runs this effect and its cleanup
  // drops the pending build, so only the settled frame is indexed + cached.
  createEffect(() => {
    const currentRows = mergedRows();
    const u = spotlightUniverse();
    const themeInputs = spotlightThemes();
    if (currentRows.length === 0) return;
    const timer = setTimeout(() => {
      if (untrack(spotlightUniverse) !== u) return;
      const opts = {
        universe: u,
        themes: themeInputs,
        indices: SPOTLIGHT_INDICES,
      };
      // Reuse unchanged item objects across polls (ranking caches key on
      // identity); a first build — or a universe switch — builds fresh.
      const prev = untrack(spotlightIndex);
      const built =
        prev && prev.universe === u
          ? updateSpotlightIndex(prev, untrack(mergedRows), opts)
          : buildSpotlightIndex(untrack(mergedRows), opts);
      setSpotlightIndex(built);
      saveSpotlightCache(built);
    }, 250);
    onCleanup(() => clearTimeout(timer));
  });

  // Filters belong to one universe's snapshot; carrying them across a universe
  // switch silently hides every row of the new universe.
  createEffect(() => {
    const u = universe();
    // Hydration advances `prevUniverse` to the restored universe inside the same
    // batch, so this comparison is already false for the restore write: the
    // saved sectors survive. Firing here would reset them.
    if (u !== prevUniverse) {
      prevUniverse = u;
      invalidateSpotlightIndexLoad();
      // Keep the unit-neutral conditions (day/RSI/relvol/SMA/sort); drop every
      // bound whose unit or vocabulary belonged to the previous universe.
      setFilters((f) => resetUniverseSpecificFilters(f, u));
      setSearch("");
      setSearchTokens([]);
      setBulkSelected([]);
      clearSearchSuggestions();
    }
  });

  // Autosave: one effect owns every persisted field. The first run is the mount
  // echo of the defaults (and of the URL view) — skipping it is what keeps the
  // latch open long enough for the GET to apply. Any later change, including one
  // that lands mid-GET, closes the latch in the store and is buffered there
  // until hydration settles.
  createEffect(
    on(
      () => ({
        universe: universe(),
        filters: filters(),
        // `search` is session-local by design and never travels.
        view: viewMode(),
        // Write both `sizeBy` (new) and `colorBy` (legacy) for compatibility.
        sizeBy: sizeBy(),
        colorBy: sizeBy(),
        // Only the explicit preference travels (undefined = unset, omitted
        // from the wire by serialize) — never the collapsed-by-default.
        railCollapsed: railPref(),
      }),
      (value) => savedConfig.save({ ...value }),
      { defer: true },
    ),
  );

  // Rows arrive already filtered by the backend for the bounds it owns (see
  // `snapshotFilterParams`); themes and indices are client-only membership
  // sets with no snapshot param, so `surfacedRows` is the one predicate every
  // consumer reads through this memo — the grid, every Vis renderer (Money
  // flow, SectorPeriod, …), the match count and keyboard stepping. Membership
  // is fail-closed (`surfacedRows`): an active themes/index bound with a
  // pending load (null map/set) surfaces no rows until the load lands — the
  // optimistic index pick lands in exactly that state on purpose (chip
  // already swapped, rows pending), as does a themes pick raced ahead of the
  // mount-time member load or a restored indexId (loader effect above).
  // Ordering stays last: `presetOwnsOrder` still works through this memo + the
  // grid (a preset sort with no table column clears the table sort).
  const filteredRows = createMemo(() => {
    const f = filters();
    const loadedIndex = spotlightIndexMembers();
    const surfacedFilters: SurfacedRowsFilters = {
      sectors: f.sectors,
      themes: f.themes,
      indexId: f.indexId ?? null,
      // Committed tokens own the search semantics server-side (they suppress
      // `q` in the builder), so a residual text tail must not predicate over
      // the token rows the backend already returned.
      // The settled text, not the live signal: this predicate walks every row
      // (and its result re-sorts the list, feeds the grid and every Vis
      // renderer), so a keystroke burst must cost one pass, not one per key.
      // The input, chips and suggestion menu still track the raw signal.
      symbolQuery: searchTokens().length > 0 ? "" : debouncedSearch(),
      breadthKind: breadthTouch(),
    };
    return sortMarketRows(
      surfacedRows(
        mergedRows(),
        surfacedFilters,
        spotlightThemeMembers(),
        loadedIndex && loadedIndex.id === f.indexId ? loadedIndex.members : null,
      ),
      f.sort,
    );
  });
  // Vis views take a bare symbol; the panel alone knows which listing that
  // symbol came from, so it resolves the exchange at click time. The selected
  // universe wins over the overall snapshot a Themes member may sit in.
  const visExchangeBySymbol = createMemo(() => {
    const bySymbol = new Map<string, string | undefined>();
    for (const row of overallRows()) bySymbol.set(row.symbol, row.exchange ?? undefined);
    for (const row of filteredRows()) bySymbol.set(row.symbol, row.exchange ?? undefined);
    return bySymbol;
  });
  // The sorted set has the same membership as the filtered one, so reuse it
  // instead of walking all ~3,200 rows a second time per filter change.
  const matchCount = createMemo(() => filteredRows().length);
  // Tokens are the search chip while active (one `Search: A, B` chip, same
  // key/count semantics as free text); removing it clears text and tokens.
  const searchForChips = (): string =>
    searchTokens().length > 0 ? searchTokens().join(", ") : search();
  const chips = createMemo(
    () => buildMarketFilterChips({ ...filters(), search: searchForChips() }, universe()),
  );
  const activeCount = createMemo(
    () => countActiveMarketFilters({ ...filters(), search: searchForChips() }, universe()),
  );
  // Per-dimension active kinds for the strip/cluster `aria-pressed` states:
  // the persisted day bounds, the session-local touch signal (`breadthTouch`,
  // passed directly below) and the sort (medianSort only while day-desc is
  // active) are independent filters that combine, so each reports its own
  // pressed state — Adv + NewH must read pressed on both buttons.
  const activeDayKind = createMemo<BreadthDayBoundKind | null>(() => {
    const f = filters();
    if (f.dayChangeMin === BREADTH_ADVANCER_DAY_MIN && f.dayChangeMax === null) {
      return "advancers";
    }
    if (f.dayChangeMin === null && f.dayChangeMax === BREADTH_DECLINER_DAY_MAX) {
      return "decliners";
    }
    if (f.dayChangeMin === 0 && f.dayChangeMax === 0) return "unchanged";
    return null;
  });
  const activeMedianSort = createMemo(() => filters().sort === "day_desc");
  // Facets describe the universe before filtering, so sector options and
  // cap-tier counts stay complete under an active filter. The api mapper
  // yields `[]`/`{}` when a facet is absent (old cache), which is exactly
  // the signal to fall back to deriving them from the loaded rows.
  const sectors = createMemo(() => {
    const facetSectors = snapshot()?.sectors;
    return facetSectors && facetSectors.length > 0 ? facetSectors : marketSectors(mergedRows());
  });
  const tierCounts = createMemo(() => {
    const facetCounts = snapshot()?.capTierCounts;
    return facetCounts && Object.keys(facetCounts).length > 0
      ? facetCounts
      : countByCapTier(mergedRows());
  });
  // The denominator under the match count. One universe keeps the backend's
  // pre-filter total; a merged view states its unique-row count instead of
  // summing overlapping universes.
  const totalBeforeFilter = createMemo(() =>
    universes().length > 1 ? mergedTotal() : (snapshot()?.totalBeforeFilter ?? total()),
  );
  /** Toolbar denominator: the pre-filter total, or the merged unique count. */
  const loadedTotal = () => totalBeforeFilter() || mergedRows().length;
  const resultCountTitle = () =>
    `${formatNumberIN(matchCount())} of ${formatNumberIN(loadedTotal())} loaded rows match${
      universes().length > 1
        ? ` (merged unique rows across ${universes().length} universes)`
        : ` (universe total ${formatNumberIN(loadedTotal())})`
    }`;

  // Status-bar legend slot (UX plan §8.3): the heatmap registers its footer
  // legend here instead of spending a band inside main. Cleared whenever the
  // active renderer is not the heatmap (its own cleanup also clears on
  // unmount; this covers view switches that keep the canvas mounted).
  const [visLegend, setVisLegend] = createSignal<JSX.Element | null>(null);
  createEffect(() => {
    if (viewMode() !== "vis" || visMode() !== "heatmap") setVisLegend(null);
  });
  // Breadth is a backend aggregate over the full (pre-filter) snapshot —
  // the same payload the strip/cluster render, one owner, memoised so the
  // status string never re-walks it per render. Absent aggregates yield the
  // honest empty breadth, never a recompute over the filtered rows.
  const breadthInfo = createMemo(() =>
    computeMarketBreadth(snapshot()?.aggregates?.breadth),
  );
  // US index quotes ride beside the equity frame (top-level `indices` on the
  // US envelope). Read defensively: India frames and legacy cached payloads
  // carry none, and a universe switch must never show the previous market's
  // rows while the new snapshot loads.
  const usIndices = createMemo(() =>
    universe() === "us" ? usIndexQuotes(snapshot()) : [],
  );
  const statusContextText = (): string => {
    if (isNarrow() && showMarketChrome() && universe() !== "us") {
      return formatBreadthStatus(breadthInfo(), asOf());
    }
    const label = sectionsActive()
      ? "Sections"
      : viewMode() === "value"
        ? "Deep Value"
        : viewMode() === "vis"
          ? visMode() === "quadrant"
            ? `Quadrant · ${QUADRANT_PRESETS.find((p) => p.value === quadrantPreset())?.label ?? "Momentum"}`
            : (VIS_OPTIONS.find((option) => option.value === visMode())?.label ?? "Vis")
          : "Table";
    if (sectionsActive() || viewMode() === "value") return label;
    const time = asOf() ? ` · as of ${formatTimeOnlyIst(asOf()!)}` : "";
    return viewMode() === "vis"
      ? `${label} · ${formatNumberIN(matchCount())} stocks${time}`
      : `${label} · ${formatNumberIN(mergedRows().length)} rows${time}`;
  };
  const sortSummaryText = (): string => {
    // Derived from the state that actually orders the grid — the table
    // prefs primary (or the synthesized default when prefs are empty) —
    // not `filters().sort`, a second enum the latched mirror can leave
    // stale (after Reset, on restore, for unmappable directions). Only a
    // preset that owns the order ([] grid sort) is described by it.
    let label: string;
    if (presetOwnsOrder()) {
      label =
        MARKET_SORT_OPTIONS.find((option) => option.value === filters().sort)?.label ??
        filters().sort;
    } else {
      const primary = tablePrefs().sorting[0] ?? DEFAULT_TABLE_SORTING[0];
      const mapped = sortEntryToMarketSort([primary]);
      if (mapped) {
        label = MARKET_SORT_OPTIONS.find((option) => option.value === mapped)?.label ?? mapped;
      } else {
        const column = columns().find((c) => c.id === primary.id);
        const name = typeof column?.header === "string" ? column.header : primary.id;
        label = `${name} ${primary.desc ? "↓" : "↑"}`;
      }
    }
    const n = activeCount();
    return `Sorted by ${label}${n > 0 ? ` · ${n} filter${n === 1 ? "" : "s"}` : ""}`;
  };

  // The PATTERNS column is fed from the window the table actually mounts:
  // ~80 rows, one batch lookup, never the ~3,200-row snapshot.
  const [visibleRows, setVisibleRows] = createSignal<MarketRow[]>([]);
  // The table owns header sorting; `filteredRows` only mirrors the subset of
  // sorters that map to `filters.sort`. Arrow stepping must follow what the
  // user sees, not the pre-table order, or one press can skip several rows.
  const [sortedRows, setSortedRows] = createSignal<MarketRow[]>([]);
  const patterns = usePatternSummary(
    () => visibleRows().map((row) => row.symbol),
    () => universe(),
  );

  // The rail's price/MCAP units and cap-tier labels follow the active universe.
  const currency = createMemo(() => marketUniverseDescriptor(universe()).currency);
  // Keep the global sidebar status dot aligned with the selected market universe.
  createEffect(() => setSidebarMarketUniverse(universe()));

  // Isolate the one filter that changes the column list. Reading `filters()`
  // directly in the columns memo rebuilt all 16 column defs on every bound
  // keystroke, which re-ran the table's sort/window/prefs memos and re-rendered
  // the visible rows even though the column set had not changed.
  const toggleBulkSelected = (symbol: string, checked: boolean) =>
    setBulkSelected((current) =>
      checked
        ? current.includes(symbol)
          ? current
          : [...current, symbol]
        : current.filter((candidate) => candidate !== symbol),
    );
  const toggleSelectAllVisible = (checked: boolean) => {
    const page = visibleRows().map((row) => row.symbol);
    setBulkSelected((current) =>
      checked
        ? [...new Set([...current, ...page])]
        : current.filter((symbol) => !page.includes(symbol)),
    );
  };
  const closeBulkDialog = () => {
    if (!bulkBusy()) {
      setBulkDialogOpen(false);
      setBulkError(null);
    }
  };
  const confirmBulkAdd = async () => {
    if (bulkBusy()) return;
    let thresholdPct: number | undefined;
    if (bulkUse1m()) {
      const parsed = Number(bulkThreshold());
      if (!Number.isFinite(parsed) || parsed < 0.1 || parsed > 50) {
        setBulkError("Enter a 1m threshold between 0.1 and 50");
        return;
      }
      thresholdPct = parsed;
    }
    setBulkBusy(true);
    setBulkError(null);
    try {
      const market = marketUniverseToValueMarket(universe()) ?? "india";
      const result = await watchlist.bulkAdd(
        bulkSelected().map((symbol) => ({
          symbol,
          market,
          ...(thresholdPct !== undefined
            ? {
                alerts: [
                  {
                    kind: "pct_move_1m" as const,
                    params: { threshold_pct: thresholdPct, direction: bulkDirection() },
                  },
                ],
              }
            : {}),
        })),
      );
      if (!result.saved) {
        setBulkError(result.error ?? watchlist.store.error ?? "Could not add to watchlist");
        return;
      }
      setBulkMessage(
        `Added ${result.added} to watchlist${result.skipped > 0 ? ` (${result.skipped} already present)` : ""}`,
      );
      setBulkSelected([]);
      setBulkDialogOpen(false);
    } finally {
      setBulkBusy(false);
    }
  };
  createEffect(() => {
    if (!bulkDialogOpen()) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeBulkDialog();
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
    return undefined;
  });
  const hideSector = createMemo(() => filters().sectors.length > 0);
  // Header cells are invoked once by the table renderer, so plain booleans
  // captured there freeze. This component's prop getters re-read the signals
  // inside Checkbox's memos, so the header tracks selections without
  // rebuilding the column list (which would remount every row).
  const BulkSelectAllHeader = () => {
    const pageSymbols = () => visibleRows().map((row) => row.symbol);
    const allSelected = () => {
      const page = pageSymbols();
      const selected = bulkSelected();
      return page.length > 0 && page.every((symbol) => selected.includes(symbol));
    };
    const someSelected = () => {
      const page = pageSymbols();
      const selected = bulkSelected();
      return page.some((symbol) => selected.includes(symbol));
    };
    return (
      <Checkbox
        size="xs"
        aria-label="Select all visible rows"
        data-testid="market-bulk-select-all"
        checked={allSelected()}
        indeterminate={someSelected() && !allSelected()}
        onChange={(checked) => toggleSelectAllVisible(checked)}
      />
    );
  };
  const columns = createMemo(() => {
    const built = buildMarketColumns({
      onSymbolOpen: selectAndOpen,
      onChartOpen: openChart,
      // A pinned sector makes the column constant; it carries no information.
      hideSector: hideSector(),
      // Read through the signal: cells re-render when the lookup lands without
      // rebuilding the column list (a rebuild would remount every row).
      patternsFor: (symbol) => patterns.summary().get(symbol),
      // Drives the MCAP header's unit; cells still read each row's own currency.
      universe: universe(),
      narrow: narrow(),
    });
    const selectColumn: ColumnDef<MarketRow> = {
      id: "__bulk_select",
      header: () => <BulkSelectAllHeader />,
      size: 36,
      enableSorting: false,
      accessorFn: (row) => row.symbol,
      meta: { align: "center" },
      cell: ({ row }) => (
        <Box className="flex justify-center" onClick={(event: MouseEvent) => event.stopPropagation()}>
          <Checkbox
            size="xs"
            aria-label={`Select ${row.original.symbol} for watchlist`}
            data-testid={`market-bulk-select-${row.original.symbol}`}
            checked={bulkSelected().includes(row.original.symbol)}
            onChange={(checked) => toggleBulkSelected(row.original.symbol, checked)}
          />
        </Box>
      ),
    };
    return [selectColumn, ...applyMarketNarrowLayout(narrowMarketColumns(built, narrow()), narrow())];
  });
  const stale = createMemo(() => cachedStale() || isSnapshotStale(asOf(), nowMs()));
  const staleHint = () => {
    const age = ageSec();
    if (age != null && age < 900) {
      return `Snapshot is ${Math.round(age)}s old — refreshing in the background`;
    }
    return `Snapshot is older than 15 minutes (as of ${asOf() ?? "unknown"})`;
  };
  const hasActiveFilters = () => chips().length > 0;

  const patchFilters = (patch: Partial<MarketFilterState>) =>
    setFilters((f) => ({ ...f, ...patch }));

  // Breadth-stat clicks: advancers/decliners/unchanged ride the persisted
  // day-change bounds (surfacing as the existing Day chip), the 52W/volume
  // kinds toggle the session-local `breadthTouch` signal, and medianSort
  // cycles the day-change sort desc -> asc -> default. The sort cycle drives
  // the table prefs as well as `filters.sort` (same pairing `applyPreset`
  // uses) — `filters.sort` alone would be re-sorted away by the grid.
  const handleBreadthFilter = (kind: BreadthFilterKind) => {
    const f = filters();
    // A null stat (thin coverage / malformed aggregates) never starts a
    // filter — the strip button is already disabled, this guards any other
    // emitter. Toggling an active dimension off stays allowed so a count
    // turning null cannot trap its own filter; medianSort counts either
    // day-sort direction as active (aria-pressed only marks day-desc).
    const kindActive =
      kind === "advancers"
        ? f.dayChangeMin === BREADTH_ADVANCER_DAY_MIN && f.dayChangeMax === null
        : kind === "decliners"
          ? f.dayChangeMin === null && f.dayChangeMax === BREADTH_DECLINER_DAY_MAX
          : kind === "unchanged"
            ? f.dayChangeMin === 0 && f.dayChangeMax === 0
            : kind === "medianSort"
              ? f.sort === "day_desc" || f.sort === "day_asc"
              : breadthTouch() === kind;
    if (isBreadthFilterDisabled(breadthInfo(), kind, kindActive)) return;
    switch (kind) {
      case "advancers":
      case "decliners":
      case "unchanged":
        patchFilters(nextBreadthDayBounds(f, kind));
        break;
      case "newHighs":
      case "newLows":
      case "upVolume":
      case "downVolume":
        setBreadthTouch((current) => (current === kind ? null : kind));
        break;
      case "medianSort": {
        const next: MarketSortKey =
          f.sort === "day_desc"
            ? "day_asc"
            : f.sort === "day_asc"
              ? DEFAULT_MARKET_SORT
              : "day_desc";
        const entry = marketSortToSortEntry(next);
        setPresetOwnsOrder(entry == null);
        if (entry) setTableSorting([entry]);
        patchFilters({ sort: next });
        break;
      }
    }
  };

  // Spotlight apply: the palette closes itself (its applyAndClose calls
  // onApply then onClose); the panel translates the picked item into the
  // existing filter/search state. An index pick patches the filter
  // synchronously and nulls the member set first: the backend fetch can take
  // seconds, and leaving the previous index applied until it lands reads as
  // "the new index didn't replace the old one". Fail-closed empty rows are
  // the honest pending state; the loader effect (memoised per id) shares the
  // fetch this handler starts, and the sequence drops stale resolutions.
  // Shared by the local palette, the global host's opener call, and the
  // one-shot pending patch handed over on navigation — all three land here.
  const applySpotlightPatch = (patch: SpotlightApplyPatch) => {
    switch (patch.type) {
      case "symbol":
        setSearch(patch.symbol);
        break;
      case "sectors":
        patchFilters({ sectors: mergeSectors(filters().sectors, patch) });
        break;
      case "themes":
        patchFilters({ themes: mergeThemes(filters().themes ?? [], patch) });
        break;
      case "index": {
        const seq = ++spotlightIndexLoadSeq;
        setSpotlightIndexMembers(null);
        // Cleared before the filter patch so the loader effect's untracked
        // failure guard does not skip the load this pick starts.
        setSpotlightIndexMembersErrorId(null);
        patchFilters({ indexId: patch.indexId });
        void loadSpotlightIndexMembers(patch.indexId)
          .then((members) => {
            if (seq !== spotlightIndexLoadSeq) return;
            setSpotlightIndexMembers({ id: patch.indexId, members: new Set(members) });
          })
          .catch(() => {
            if (seq !== spotlightIndexLoadSeq) return;
            // A rejection is a failure, not a loaded-but-empty index: keep
            // members null and latch the error for the grid's Retry.
            setSpotlightIndexMembersErrorId(patch.indexId);
          });
        break;
      }
    }
  };

  const handleSpotlightApply = (item: SpotlightItem) => {
    const patch = spotlightApplyPatch(item);
    if (!patch) return;
    const u = spotlightUniverse();
    const pushed = pushRecent(item, u);
    setSpotlightRecents(filterMarketRecents(Array.isArray(pushed) ? pushed : loadRecents(u)));
    applySpotlightPatch(patch);
  };

  // GlobalSpotlightHost reaches this palette through the window opener: a
  // no-arg call is the ⌘K toggle (the host owns the chord), an item call is
  // a global pick for a market kind. Registration is effect-scoped so
  // unmount removes only our own registration, never a successor panel's.
  createEffect(() => {
    if (typeof window === "undefined") return;
    const opener: MarketSpotlightOpener = (item?: SpotlightItem, itemUniverse?: "india" | "usa") => {
      if (item) {
        // The host stamps delegation with its own universe (items carry
        // none): a cross-universe pick declines here rather than applying
        // verbatim; returning false lets the host fall through to its
        // stamped pending patch, which the take below drops cross-universe.
        if (itemUniverse && itemUniverse !== spotlightUniverse()) return false;
        handleSpotlightApply(item);
      } else setPaletteOpen((open) => !open);
      return true;
    };
    const openerWindow = window as Window & {
      __alphashriMarketSpotlightOpener?: MarketSpotlightOpener;
    };
    openerWindow.__alphashriMarketSpotlightOpener = opener;
    onCleanup(() => {
      if (openerWindow.__alphashriMarketSpotlightOpener === opener) {
        delete openerWindow.__alphashriMarketSpotlightOpener;
      }
    });
  });

  // One-shot pending patch from the global palette (stored before navigating
  // here while no panel was mounted). Gated on configReady() like the sector
  // seed below, so a late saved-config hydration cannot clobber it; the
  // consumed latch plus the store's clear-on-take make it exactly-once.
  // Precedence (G05e ruling): a `?sector=` URL seed (effect below) wins over
  // this patch. This effect MERGES sectors (mergeSectors in
  // applySpotlightPatch) and takes at configReady(), while the URL effect
  // REPLACEs sectors once sectors are known, i.e. after this take — so the
  // patch is still consumed/cleared here but its sectors do not survive a
  // URL seed. The URL is the shareable source of truth and the later
  // navigation intent; without `?sector=`, this merge is the apply.
  let pendingSpotlightConsumed = false;
  // The sector seed below gates on this signal so the G05e ordering (pending
  // MERGE first, URL REPLACE after) holds regardless of effect flush order
  // when both gates open in the same flush.
  const [pendingSpotlightTaken, setPendingSpotlightTaken] = createSignal(false);
  createEffect(() => {
    if (pendingSpotlightConsumed || !configReady()) return;
    pendingSpotlightConsumed = true;
    setPendingSpotlightTaken(true);
    // Universe-filtered take: a patch stamped for the other universe is
    // dropped (and cleared) instead of applying verbatim; legacy unstamped
    // patches still apply.
    const pending = takePendingSpotlightPatch(spotlightUniverse());
    if (pending) applySpotlightPatch(pending);
  });

  // Notification deep link (`?sector=`): drill into that sector's stocks
  // once per distinct param value. Gated on configReady() so saved-config
  // hydration (which replaces the whole filter set, sectors included) lands
  // first and cannot clobber the seed. The prop is read inside the effect
  // (never captured at mount): in-page Vis/Tailwind rows navigate to
  // `?sector=` while this panel stays mounted, and that NEW URL intent must
  // re-seed. `lastSeededSector` is the once-per-value latch — poll updates,
  // same-value re-renders and later user navigation (chip removal, universe
  // switch) cannot re-seed on its own, while a changed value REPLACEs the
  // sectors. The latch resets only when the param itself goes away (below):
  // chip-remove / Reset clear `?sector=` in the URL, so drilling the SAME
  // sector again arrives as undefined → value and re-applies — without that
  // reset the identical URL would re-seed nothing. A param removed by
  // Back/forward also resets the latch but deliberately does NOT clear the
  // live chip: the in-place filter stays (acceptable, kept on purpose). An
  // unknown name — wrong universe, stale shard name — is ignored, never an
  // error state, and is latched too so a later facet refresh cannot apply it.
  // Precedence (G05e ruling): this REPLACE deliberately outranks the pending
  // global-palette patch effect above (MERGE + one-shot take at
  // configReady). The patch lands first, then this replace drops its
  // sectors rather than merging them in — the URL is the shareable source
  // of truth and the later intent in navigation chronology (see the
  // pending-patch effect above). A URL change arriving before the pending
  // take is consumed keeps that ordering: this gate also waits for
  // `pendingSpotlightTaken()`, and neither latch marks until configReady()
  // and a known sector list, so the replace still runs after the merge.
  let lastSeededSector: string | undefined;
  createEffect(() => {
    const sectorParam = props.initialSector?.trim() || undefined;
    if (!sectorParam) {
      lastSeededSector = undefined;
      return;
    }
    if (sectorParam === lastSeededSector || !configReady() || !pendingSpotlightTaken()) return;
    const known = sectors();
    if (known.length === 0) return;
    lastSeededSector = sectorParam;
    const matched =
      known.find((s) => s === sectorParam) ??
      known.find((s) => s.toLowerCase() === sectorParam.toLowerCase());
    if (matched) patchFilters({ sectors: [matched] });
  });

  // One-way: the table owns the sort, the map/snapshot only need a MarketSortKey.
  // Mirror table -> filters.sort when the table sort actually changes. The stable
  // signature keeps hydration of an empty config (and the map's own writes) from
  // firing a redundant patch. `untrack` keeps the effect dependent only on that
  // signature, not on the table store's version signal (which bumps on hydrate
  // and on our own writes) — the re-entrancy class fixed in chartPatterns.ts.
  const tableSortForMap = createMemo(() =>
    JSON.stringify(
      (tablePrefs().sorting.length > 0 ? tablePrefs().sorting : DEFAULT_TABLE_SORTING).map(
        (s) => [s.id, s.desc],
      ),
    ),
  );
  // The table-prefs GET can win the race against the saved market.filters GET.
  // A `patchFilters` before configReady() closes the config store's latch, so
  // the restored universe and every filter are discarded and a mount-default
  // PUT overwrites them. Seeding with the default signature keeps an empty prefs
  // object from clobbering the filters' own restored sort.
  let appliedTableSort: string | null = JSON.stringify(
    DEFAULT_TABLE_SORTING.map((s) => [s.id, s.desc]),
  );
  createEffect(() => {
    const signature = tableSortForMap();
    if (!configReady() || signature === appliedTableSort) return;
    const sorting = untrack(() => tablePrefs().sorting);
    // Empty prefs still order the grid (the synthesized default), so a
    // signature change *to* empty — the user cleared their sort — mirrors
    // the default, not nothing. The seeded default signature above still
    // stops a never-sorted empty prefs from clobbering a restored sort.
    const effective = sorting.length > 0 ? sorting : DEFAULT_TABLE_SORTING;
    appliedTableSort = signature;
    const mapped = sortEntryToMarketSort(effective);
    // Ascending RSI (and any other direction without an enum) maps to null.
    // Skip it: the map keeps its last defined sort instead of becoming null.
    if (mapped) patchFilters({ sort: mapped });
  });

  // Drop only `?sector=` (replace, so Back cannot resurrect it) while
  // rebuilding from the live query so view/vis/tab/etc survive untouched.
  // The seed effect above applies nothing for an undefined param, so this
  // navigation cannot loop or re-apply a just-cleared chip.
  const clearSectorSearchParam = () => {
    if (typeof window === "undefined") return;
    const urlSector = new URLSearchParams(window.location.search).get("sector")?.trim();
    if (!urlSector && !props.initialSector?.trim()) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("sector");
    const query = params.toString();
    navigate(`${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`, {
      replace: true,
    });
  };

  // `?universe=` is the shareable form of the picker: comma-separated in pick
  // order (first = primary), backward compatible with a single id. The saved
  // config still carries the primary only (v1 wire), so a multi selection
  // round-trips through the URL.
  const writeUniverseSearchParam = (values: MarketUniverse[]) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const joined = formatMarketUniverseList(values);
    if ((params.get("universe") ?? "") === joined) return;
    params.set("universe", joined);
    // Keep the list readable in the address bar; the parser accepts both.
    const query = params.toString().replaceAll("%2C", ",");
    navigate(`${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`, {
      replace: true,
    });
  };

  /** The picker's one setter: empty is impossible (default restored) and the URL follows. */
  const applyUniverses = (next: readonly string[]) => {
    const normalized = normalizeMarketUniverseList(next);
    setUniverses(normalized);
    writeUniverseSearchParam(normalized);
  };

  const resetFilters = () => {
    invalidateSpotlightIndexLoad();
    setFilters(defaultMarketFilters());
    clearSectorSearchParam();
    // `defaultMarketFilters().sort` is mcap desc, and Reset has always
    // meant "back to defaults" for the sort too — but the grid orders from
    // the table prefs, which Reset never wrote, so the rows and headers
    // kept the user's sort while the footer (filters) claimed the default.
    // Write the same default to the prefs that own the grid, and drop any
    // preset's claim on the order.
    setPresetOwnsOrder(false);
    setTableSorting(DEFAULT_TABLE_SORTING);
    // The session-local breadth touch is a filter too — Reset clears it.
    setBreadthTouch(null);
    setSearch("");
    setSearchTokens([]);
    clearSearchSuggestions();
  };

  const removeChip = (key: string) => {
    if (key === "search") {
      setSearch("");
      setSearchTokens([]);
      clearSearchSuggestions();
      return;
    }
    // One owner for chip removal: `clearMarketFilterChip` covers every key,
    // including the value-filter chips and the deep-value preset, so this no
    // longer needs a parallel switch that silently ignored unknown keys.
    if (key === "index" || key.startsWith("index:")) invalidateSpotlightIndexLoad();
    const next = clearMarketFilterChip(filters(), key);
    setFilters(next);
    // A sector chip that drops the drilled sector (or empties the set) must
    // drop `?sector=` with it, or a same-sector re-drill is a no-op (above).
    // Removing some other sector while the drilled one stays keeps the param.
    if (key === "sector" || key.startsWith("sector:")) {
      const paramSector = (
        props.initialSector?.trim() ||
        (typeof window === "undefined"
          ? ""
          : new URLSearchParams(window.location.search).get("sector")?.trim() || "")
      ).toLowerCase();
      if (
        !paramSector ||
        next.sectors.length === 0 ||
        !next.sectors.some((s) => s.toLowerCase() === paramSector)
      ) {
        clearSectorSearchParam();
      }
    }
  };

  const handleToggleRail = (event?: MouseEvent) => {
    if (event?.currentTarget) toggleEl = event.currentTarget as HTMLElement;
    if (isNarrow()) {
      setDrawerOpen((open) => !open);
    } else {
      // Toggling from the effective state pins an explicit preference: from
      // auto-collapsed at mid widths this writes `false` (pinned open), and
      // the autosave effect persists it — the click itself never saves.
      railInteracted = true;
      setRailPref(!railCollapsed());
    }
  };

  // The command-bar chips overflow chip (§8.3): pins the rail open, same
  // explicit-preference write as the toolbar toggle.
  const openRailFromChips = () => {
    railInteracted = true;
    setRailPref(false);
  };

  // In-rail collapse: the button unmounts with the rail, so hand focus back
  // to the toolbar toggle (which stays mounted) like the drawer close does.
  const handleCollapseRail = () => {
    railInteracted = true;
    setRailPref(true);
    (toggleEl ?? document.querySelector<HTMLElement>('[data-testid="market-rail-toggle"]'))?.focus();
  };

  const closeDrawer = () => setDrawerOpen(false);

  // The drawer only exists below 1024px. If the viewport grows while it is up,
  // the `Show` unmounts it with focus inside — close first so focus is restored.
  createEffect(() => {
    if (!isNarrow() && drawerOpen()) closeDrawer();
  });
  // Opening Value must not leave a modal filter drawer floating above it.
  createEffect(() => {
    if ((viewMode() === "value" || sectionsActive()) && drawerOpen()) closeDrawer();
  });

  const focusablesInDrawer = (): HTMLElement[] => {
    if (!drawerEl) return [];
    return Array.from(drawerEl.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE));
  };

  // A modal drawer must own focus: move it in on open, hand it back to the
  // toggle on close, and keep Tab inside while it is up. Without this the
  // pointer is the only way in or out below 1024px.
  createEffect(
    on(drawerOpen, (open, wasOpen) => {
      if (open) {
        (focusablesInDrawer()[0] ?? drawerEl)?.focus();
        return;
      }
      if (!wasOpen) return;
      (toggleEl ?? document.querySelector<HTMLElement>('[data-testid="market-rail-toggle"]'))?.focus();
    }),
  );

  createEffect(() => {
    if (!drawerOpen()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The preset gallery is portalled out of this drawer and owns both Tab
      // and Escape while it is up.
      if (document.querySelector('[data-testid="market-preset-gallery"]')) return;
      if (event.key === "Escape") {
        // The gallery's own Escape handler closes only the gallery. The event
        // target stays inside the gallery subtree even after its close path
        // unmounts it.
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('[data-testid="market-preset-gallery"]')
        ) {
          return;
        }
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusablesInDrawer();
      if (items.length === 0) {
        event.preventDefault();
        drawerEl?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !drawerEl?.contains(active)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  const showWarmingHint = () =>
    universe() === "all_equity" && warming() && isLoading() && error() === null && rows().length === 0;

  // Some feature suites mock the snapshot module with only the hook; keep their
  // feed-mode badge intact when the liveness helper is absent there.
  const universeIsLive = () =>
    typeof isLiveUniverse === "function" ? isLiveUniverse(universe()) : true;

  const modeBadge = createMemo(() => {
    // The US clock knows three phases that stream quotes; a flat "Closed" while
    // prices move is what made an open market look shut. Read nowMs so the
    // badge re-evaluates on the panel's clock tick.
    const us = marketUniverseDescriptor(universe()).currency === "USD";
    const phase = us ? usSessionPhase(new Date(nowMs())) : null;
    if (phase === "pre" || phase === "post") {
      return {
        label: phase === "pre" ? "Pre-market" : "After-hours",
        color: "success" as const,
        hint:
          phase === "pre"
            ? "US pre-market · quotes stream before the 09:30 ET open"
            : "US after-hours · quotes stream after the 16:00 ET close",
      };
    }
    if (!universeIsLive()) {
      return {
        label: "Closed",
        color: "default" as const,
        hint: us ? "US market closed · showing last snapshot" : "Market closed · showing last snapshot",
      };
    }
    const mode = (updateMode() ?? "").toLowerCase();
    if (mode === "streaming") {
      return { label: "Live", color: "success" as const, hint: "Live streaming feed" };
    }
    if (!updateMode()) {
      return { label: "Unknown", color: "default" as const, hint: "Feed mode not reported" };
    }
    return { label: "Delayed", color: "warning" as const, hint: `Feed mode: ${updateMode()}` };
  });

  const waitingForConfig = () => !configReady() && viewMode() !== "value";
  const showInitialLoading = () => (waitingForConfig() || isLoading()) && rows().length === 0;
  // Refetch with stale rows on screen: the table/vis stay mounted, so the
  // overlay below is the only signal that the view is updating.
  const showUpdatingOverlay = () => isLoading() && rows().length > 0 && showMarketChrome();
  const showError = () => error() !== null && rows().length === 0;
  const showErrorBanner = () => error() !== null && !isLoading() && rows().length > 0;
  // Code-aware copy (database_unavailable, tradingview_unavailable, …) with the
  // typed error's own sentence as the fallback for everything else.
  const marketErrorCopy = () => degradedCopyForError(error());

  const handleRowClick = (row: MarketRow) => selectAndOpen(row.symbol, row.exchange ?? undefined);

  const navigationRows = createMemo(() => {
    const sorted = sortedRows();
    return sorted.length > 0 ? sorted : filteredRows();
  });

  const rowIndex = createMemo(() => {
    const symbol = selectedSymbol();
    return symbol ? navigationRows().findIndex((row) => row.symbol === symbol) : -1;
  });

  const stepSymbol = (direction: 1 | -1) => {
    const rows = navigationRows();
    if (!rows.length) return;
    const current = rowIndex();
    // No selection yet: Down starts at the top, Up at the bottom.
    const base = current < 0 ? (direction > 0 ? -1 : rows.length) : current;
    const next = rows[Math.min(Math.max(base + direction, 0), rows.length - 1)];
    if (next.symbol === selectedSymbol()) return;
    selectAndOpen(next.symbol, next.exchange ?? undefined);
    document
      .querySelector(`[data-testid="market-row-${next.symbol}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };

  // Arrow keys walk the filtered list and re-point the chart at the new symbol.
  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // A modal drawer owns the keyboard; arrow keys inside it are not row steps.
      if (drawerOpen()) return;
      // The Value view and the Sections tab own their own tables.
      if (viewMode() === "value" || sectionsActive()) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      stepSymbol(event.key === "ArrowDown" ? 1 : -1);
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  const chooseView = (mode: ScreenerTab) => {
    // A modal drawer would otherwise float above the value/sections panel.
    if (mode === "value" || mode === "sections") closeDrawer();
    // Sections is not persisted: leaving it restores the previous market view.
    if (mode === "sections") {
      setSectionsActive(true);
      return;
    }
    setSectionsActive(false);
    setViewMode(mode);
    props.onViewChange?.(mode);
  };

  const getRowStyle = (row: MarketRow): JSX.CSSProperties | undefined =>
    row.symbol === selectedSymbol()
      ? { "background-color": alpha(PRIMARY, 0.16) }
      : undefined;

  const getRowTestId = (row: MarketRow) => `market-row-${row.symbol}`;

  return (
    <Box
      data-testid="market-screener"
      className="flex-1 h-full min-w-0 min-h-0 flex flex-col gap-2 overflow-hidden"
    >
      {/* Command bar (UX plan §8.3): at ≥1024px one fixed 40px row carries
          universe/search/state, the breadth cluster, inline chips and the
          rail toggle. Below 1024px the stacked rows below stay exactly as
          they were (drawer pattern unchanged). */}
      <Box data-testid="market-command-bar" className="flex-shrink-0">
      <Paper
        elevation={0}
        data-testid="market-toolbar"
        className={
          isNarrow()
            ? "flex flex-wrap items-center gap-2 px-2 py-2 border border-fin-border rounded-sm bg-fin-surface flex-shrink-0 overflow-hidden"
            : "flex items-center gap-2 px-2 h-10 border border-fin-border rounded-sm bg-fin-surface flex-shrink-0 overflow-hidden"
        }
      >
        {/* Screener sub-tabs merged into the command bar at ≥1024px; the
            shell hides its own header row there on the Market tab. */}
        <Show when={!isNarrow()}>
          <Box className={`min-w-0 flex-shrink${dockCompact() ? " max-w-[140px]" : ""}`}>
            {props.headerTabs}
          </Box>
        </Show>
        <Box className="flex-shrink-0">
          <TreeSelect
            value={universes()}
            onChange={applyUniverses}
            data={UNIVERSE_TREE}
            size="xs"
            h={28}
            // Wide enough for two universe chips ("India · All NSE" +
            // "USA · S&P 500") before the tail folds into +N.
            w={320}
            clearable
            // Flat option mirror kept for DOM-driven consumers that still read
            // the MultiSelect contract from the picker.
            mirrorOptions
            placeholder="Add universe"
            aria-label="Market universe"
            data-testid="market-universe-select"
          />
        </Box>
        <Show when={showMarketChrome()}>
          <Box
            className={dockCompact() ? "relative min-w-[120px] flex-1" : "relative min-w-0 flex-shrink"}
            style={dockCompact() ? undefined : { "max-width": isWide() ? "120px" : "210px" }}
          >
            <TextInput
              placeholder={dockCompact() ? "" : isWide() ? "Search symbol or name…" : "Search symbol…"}
              size="xs"
              h={28}
              w="100%"
              value={search()}
              onChange={handleSearchInput}
              onKeyDown={handleSearchKeyDown}
              onFocus={() => {
                if (search().trim().length >= 2) setSuggestionsOpen(true);
              }}
              onBlur={() => setSuggestionsOpen(false)}
              leftSection={<IconSearch size={12} />}
              aria-label="Search symbols"
              data-testid="market-search"
            />
            <Show
              when={
                suggestionsOpen() && search().trim().length >= 2 && visibleSuggestions().length > 0
              }
            >
              <Portal>
                <Box
                  role="listbox"
                  aria-label="Symbol suggestions"
                  data-testid="market-search-suggestions"
                  className="max-h-60 overflow-y-auto rounded-sm border border-fin-border bg-fin-surface shadow-md"
                  style={{
                    position: "fixed",
                    top: `${suggestionMenuPos()?.top ?? 0}px`,
                    left: `${suggestionMenuPos()?.left ?? 0}px`,
                    width: suggestionMenuPos() ? `${suggestionMenuPos()!.width}px` : undefined,
                    visibility: suggestionMenuPos() ? "visible" : "hidden",
                    "z-index": 1300,
                  }}
                >
                  <For each={visibleSuggestions()}>
                    {(suggestion) => (
                      <Box
                        component="button"
                        type="button"
                        data-testid={`market-search-suggestion-${suggestion.symbol}`}
                        // Keep the input focused so the blur-close cannot unmount
                        // the row before its click commits.
                        onMouseDown={(event: MouseEvent) => event.preventDefault()}
                        onClick={() => addSearchToken(suggestion.symbol)}
                        className="flex w-full cursor-pointer items-center gap-2 px-2 py-1 text-left hover:bg-fin-surface-alt"
                      >
                        <Text size="xs" fw={600} className="whitespace-nowrap">
                          {suggestion.symbol}
                        </Text>
                        <Text size="xs" c="dimmed" truncate>
                          {suggestion.name}
                        </Text>
                      </Box>
                    )}
                  </For>
                </Box>
              </Portal>
            </Show>
          </Box>
        </Show>
        <Show when={showMarketChrome()}>
          <Button
            size="xs"
            variant="subtle"
            style={{ height: "28px" }}
            onClick={() => setPaletteOpen(true)}
            data-testid="spotlight-trigger"
          >
            Spotlight
            <span className="ml-1 inline-flex h-[18px] items-center rounded-[3px] border border-fin-border px-1 text-ui-micro leading-none">
              ⌘K
            </span>
          </Button>
        </Show>
        {/* The toolbar sits directly under the tab strip: a default "top"
            tooltip renders above the viewport and is clipped. */}
        <Show when={viewMode() !== "value" && !sectionsActive()}>
          <Tooltip label={modeBadge().hint} position="bottom">
            <Badge
              size="xs"
              variant="light"
              color={modeBadge().color}
              data-testid="market-mode-badge"
            >
              {modeBadge().label}
            </Badge>
          </Tooltip>
        </Show>
        <Show when={stale() && !dockCompact() && viewMode() !== "value" && !sectionsActive()}>
          <Tooltip
            position="bottom"
            multiline
            label={staleHint()}
          >
            <Badge size="xs" variant="outline" color="warning" data-testid="market-stale-badge">
              Stale
            </Badge>
          </Tooltip>
        </Show>
        <Box className="flex-1 min-w-0" />
        <Show when={showMarketChrome()}>
          <Text
            size="xs"
            c="dimmed"
            truncate
            title={resultCountTitle()}
            data-testid="market-result-count"
            className={`${dockOpen() ? "hidden " : ""}font-numeric whitespace-nowrap max-[639px]:hidden${isNarrow() ? "" : " max-[1399px]:hidden"}`}
          >
            {formatNumberIN(matchCount())} / {formatNumberIN(loadedTotal())}
          </Text>
        </Show>
        {/* Breadth cluster (§8.3): inline short form at ≥1024px; the full
            strip band below renders only in the <1024px stacked layout. */}
        <Show when={!isNarrow() && showMarketChrome()}>
          {/* Fixed-width slot: the cluster keeps its full text at ≥1700px
              while the tab strip (now a cued scrollport) and search shrink. */}
          <Box data-testid="market-breadth-cluster-slot" className="flex-shrink-0">
          <Show
            when={universe() !== "us"}
            fallback={
              <Text
                size="xs"
                c="dimmed"
                data-testid="market-breadth-unavailable"
                className="flex-shrink-0 whitespace-nowrap"
              >
                Breadth —
              </Text>
            }
          >
            <MarketBreadthStrip
              variant="cluster"
              form={
                dockOpen()
                  ? isWide()
                    ? "compact"
                    : "counts"
                  : isVeryWide()
                    ? "full"
                    : "compact"
              }
              breadth={snapshot()?.aggregates?.breadth}
              asOf={asOf()}
              isLoading={isLoading() || waitingForConfig()}
              filtered={hasActiveFilters()}
              onBreadthFilter={handleBreadthFilter}
              activeDayKind={activeDayKind()}
              activeTouchKind={breadthTouch()}
              activeMedianSort={activeMedianSort()}
            />
          </Show>
          </Box>
        </Show>
        {/* Inline chips (§8.3): first chip with its ×, overflow opens the
            rail. Empty renders nothing — the bar height never changes. */}
        <Show when={!isNarrow() && viewMode() !== "value" && !sectionsActive() && chips().length > 0}>
          <Box
            data-testid="market-active-chips"
            className="flex min-w-0 flex-shrink-0 items-center gap-1"
          >
            <For each={chips().slice(0, 1)}>
              {(chip) => (
                <Box
                  component="button"
                  type="button"
                  onClick={() => removeChip(chip.key)}
                  aria-label={`Remove filter ${chip.label}`}
                  data-testid={`market-filter-chip-${chip.key}`}
                  className="inline-flex h-[22px] flex-shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[11px] border border-fin-border bg-fin-surface px-1.5 text-fin-text text-ui-micro leading-none hover:border-fin-primary hover:text-fin-primary"
                >
                  <Text size="xs" className="leading-none">
                    {chip.label}
                  </Text>
                  <IconX size={12} />
                </Box>
              )}
            </For>
            <Show when={chips().length > 1}>
              <Box
                component="button"
                type="button"
                onClick={openRailFromChips}
                aria-label="Show all filters"
                data-testid="market-chips-overflow"
                className="inline-flex h-[22px] flex-shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[11px] border border-fin-border bg-fin-surface px-1.5 text-fin-text text-ui-micro leading-none hover:border-fin-primary hover:text-fin-primary"
              >
                +{chips().length - 1} more
              </Box>
            </Show>
          </Box>
        </Show>
        {/* Session-local breadth touch chip: the 52W/volume predicates are
            not persisted filters, so they surface here instead of through
            `buildMarketFilterChips` (adv/dec/unch ride the Day chip). */}
        <Show when={!isNarrow() && viewMode() !== "value" && !sectionsActive() && breadthTouch() != null}>
          <Box
            component="button"
            type="button"
            onClick={() => setBreadthTouch(null)}
            aria-label={`Remove filter ${BREADTH_TOUCH_LABELS[breadthTouch()!]}`}
            data-testid="market-breadth-chip"
            className="inline-flex h-[22px] flex-shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[11px] border border-fin-border bg-fin-surface px-1.5 text-fin-text text-ui-micro leading-none hover:border-fin-primary hover:text-fin-primary"
          >
            <Text size="xs" className="leading-none">
              {BREADTH_TOUCH_LABELS[breadthTouch()!]}
            </Text>
            <IconX size={12} />
          </Box>
        </Show>
        <Show when={showMarketChrome()}>
          <Show when={savedConfigError() !== null}>
            <Box
              role="status"
              data-testid="saved-config-error"
              className="flex items-center gap-1 flex-shrink-0"
            >
              <Text size="xs" c="warning" className="whitespace-nowrap">
                {savedConfigError() === "conflict"
                  ? "Filters changed in another tab"
                  : "Filters not saved"}
              </Text>
              <Show when={savedConfigFailed()}>
                <Button
                  size="xs"
                  variant="subtle"
                  style={{ height: "24px" }}
                  onClick={() => savedConfig.retry()}
                  data-testid="saved-config-retry"
                >
                  Retry
                </Button>
              </Show>
            </Box>
          </Show>
          <Indicator
            label={String(activeCount())}
            color="primary"
            size={14}
            disabled={activeCount() === 0}
            data-testid="market-filter-count"
          >
            <Tooltip
              position="bottom"
              label={isNarrow() ? "Open filters" : railCollapsed() ? "Show filters" : "Hide filters"}
            >
              <ActionIcon
                variant="subtle"
                size={28}
                onClick={handleToggleRail}
                aria-label={isNarrow() ? "Open filters" : "Toggle filters"}
                aria-pressed={isNarrow() ? drawerOpen() : !railCollapsed()}
                aria-expanded={isNarrow() ? drawerOpen() : !railCollapsed()}
                data-testid="market-rail-toggle"
              >
                <IconFilter size={14} />
              </ActionIcon>
            </Tooltip>
          </Indicator>
        </Show>
        {/* The view segmented control lives in the floating pill inside main
            now (§8.3); refresh stays in the bar after the rail toggle. */}
        <Show when={viewMode() !== "value" && !sectionsActive()}>
          <Tooltip label="Refresh snapshot — fresh scan" position="bottom">
            <span>
              <ActionIcon
                variant="subtle"
                size={28}
                onClick={() => refresh(true)}
                disabled={isLoading() || waitingForConfig()}
                aria-label="Refresh snapshot (fresh scan)"
                data-testid="market-refresh"
              >
                <Show when={isLoading()} fallback={<IconRefresh size={14} />}>
                  <Loader size={12} />
                </Show>
              </ActionIcon>
            </span>
          </Tooltip>
        </Show>
        <Show when={showMarketChrome()}>
          <Button
            size="xs"
            variant="subtle"
            style={{ height: "28px" }}
            leftSection={<IconX size={12} />}
            onClick={resetFilters}
            data-testid="market-reset"
          >
            <span class={dockCompact() ? "hidden" : undefined}>Reset</span>
          </Button>
        </Show>
        <Show when={bulkSelected().length > 0}>
          <Button
            size="xs"
            variant="light"
            aria-label="Add selected rows to watchlist"
            data-testid="market-bulk-add-watchlist"
            onClick={() => {
              setBulkError(null);
              setBulkDialogOpen(true);
            }}
          >
            Add to watchlist ({bulkSelected().length})
          </Button>
        </Show>
      </Paper>
      </Box>

      {/* US index strip: the envelope's `indices` rows, each with its own
          source/delay. Absent (India, legacy cache, both sources down) renders
          nothing; `usIndices` already gates it to the US universe. */}
      <Show when={showMarketChrome() && usIndices().length > 0}>
        <UsIndexStrip rows={usIndices()} />
      </Show>

      <Show when={bulkMessage()}>
        <Box
          role="status"
          data-testid="market-bulk-add-result"
          className="flex flex-shrink-0 items-center gap-2 rounded-sm border border-fin-border bg-fin-surface px-2 py-1"
        >
          <Text size="xs">{bulkMessage()}</Text>
          <Button
            size="xs"
            variant="subtle"
            aria-label="Dismiss watchlist message"
            data-testid="market-bulk-add-result-dismiss"
            onClick={() => setBulkMessage(null)}
          >
            <IconX size={12} />
          </Button>
        </Box>
      </Show>

      {/* Committed search tokens (exact-symbol filter). The command bar is a
          fixed 40px row, so the removable token chips live in their own band
          below it with the same chip styling as the filter chips. */}
      <Show when={showMarketChrome() && searchTokens().length > 0}>
        <Box
          data-testid="market-search-tokens"
          className="flex flex-wrap flex-shrink-0 items-center gap-1 border border-fin-border rounded-sm bg-fin-surface px-2 py-1"
        >
          <Text size="xs" c="dimmed" className="whitespace-nowrap">
            Symbols:
          </Text>
          <For each={searchTokens()}>
            {(token) => (
              <Box
                component="button"
                type="button"
                onClick={() => removeSearchToken(token)}
                aria-label={`Remove symbol ${token}`}
                data-testid={`market-search-token-${token}`}
                className="inline-flex h-[22px] flex-shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[11px] border border-fin-border bg-fin-surface px-1.5 text-fin-text text-ui-micro leading-none hover:border-fin-primary hover:text-fin-primary"
              >
                <Text size="xs" className="leading-none">
                  {token}
                </Text>
                <IconX size={12} />
              </Box>
            )}
          </For>
          <Show when={searchTokens().length >= MARKET_SYMBOLS_MAX}>
            <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="market-search-token-cap">
              Max {MARKET_SYMBOLS_MAX} symbols
            </Text>
          </Show>
        </Box>
      </Show>

      {/* The snapshot hook is the only source for this strip: no extra fetch,
          and the full rows (not the filtered table) define market breadth.
          At ≥1024px the cluster in the command bar replaces this band
          (§8.3); the standalone strip + USA placeholder remain only in the
          <1024px stacked layout. */}
      <Show
        when={isNarrow() && showMarketChrome() && universe() !== "us"}
        fallback={
          <Show when={isNarrow() && showMarketChrome()}>
            <Paper
              elevation={0}
              data-testid="market-breadth-unavailable"
              role="note"
              className="flex items-center gap-2 px-2 py-1 border border-fin-border rounded-sm bg-fin-surface flex-shrink-0 min-w-0 overflow-hidden"
            >
              <Text size="xs" c="dimmed" className="leading-none">
                Breadth — not available for USA
              </Text>
            </Paper>
          </Show>
        }
      >
        {/* Narrow band renders the compact cluster form (one line at 390px;
            full stats stay in its title + the status bar). */}
        <Paper
          elevation={0}
          className="flex items-center gap-2 px-2 py-1 border border-fin-border rounded-sm bg-fin-surface flex-shrink-0 min-w-0 overflow-hidden"
        >
          <MarketBreadthStrip
            variant="cluster"
            form="compact"
            breadth={snapshot()?.aggregates?.breadth}
            asOf={asOf()}
            isLoading={isLoading() || waitingForConfig()}
            filtered={hasActiveFilters()}
            onBreadthFilter={handleBreadthFilter}
            activeDayKind={activeDayKind()}
            activeTouchKind={breadthTouch()}
            activeMedianSort={activeMedianSort()}
          />
        </Paper>
      </Show>

      <Show when={showWarmingHint() && viewMode() !== "value" && !sectionsActive()}>
        <Box
          role="status"
          data-testid="market-warming-hint"
          className="flex items-center gap-1 px-2 py-0.5 flex-shrink-0 border border-fin-border rounded-sm bg-fin-surface"
        >
          <Loader size={12} />
          <Text size="xs" c="dimmed" data-testid="market-warming-hint-text">
            Still warming All NSE — switch to Nifty 500 for instant data
          </Text>
          <Box className="flex-1 min-w-0" />
          <Button
            size="xs"
            variant="subtle"
            onClick={() => applyUniverses(["nifty500"])}
            data-testid="market-warming-switch"
          >
            Switch to Nifty 500
          </Button>
        </Box>
      </Show>

      <Show when={showErrorBanner() && viewMode() !== "value" && !sectionsActive()}>
        <Box
          role="alert"
          data-testid="market-error-banner"
          className="flex items-center gap-1 px-2 py-0.5 flex-shrink-0 border border-fin-border border-l-[3px] border-l-fin-negative rounded-sm bg-fin-surface"
        >
          <IconAlertCircle size={14} />
          <Text size="xs" c="error" className="flex-1 min-w-0" data-testid="market-error-banner-message">
            {marketErrorCopy().title
              ? marketErrorCopy().message
              : `Refresh failed: ${marketErrorCopy().message}`}
          </Text>
          <RetryAfterButton
            error={error()}
            onRetry={() => refresh()}
            variant="subtle"
            data-testid="market-error-banner-retry"
          />
        </Box>
      </Show>

      {/* Chips band only in the <1024px stacked layout; at desktop widths
          the inline command-bar slot above owns them (§8.3). */}
      <Show when={isNarrow() && viewMode() !== "value" && !sectionsActive()}>
        <FilterStatusRow
          testId="market-active-chips"
          hasFilters={chips().length > 0 || breadthTouch() != null}
          className="flex-shrink-0"
        >
          <Show when={breadthTouch() != null}>
            <Box
              component="button"
              type="button"
              onClick={() => setBreadthTouch(null)}
              aria-label={`Remove filter ${BREADTH_TOUCH_LABELS[breadthTouch()!]}`}
              data-testid="market-breadth-chip"
              className="inline-flex items-center gap-1 h-[22px] px-1.5 rounded-[11px] border border-fin-border bg-fin-surface text-fin-text text-ui-micro leading-none cursor-pointer hover:border-fin-primary hover:text-fin-primary"
            >
              <Text size="xs" className="leading-none">
                {BREADTH_TOUCH_LABELS[breadthTouch()!]}
              </Text>
              <IconX size={12} />
            </Box>
          </Show>
          <For each={chips()}>{(chip) => (
            <Box
              component="button"
              type="button"
              onClick={() => removeChip(chip.key)}
              aria-label={`Remove filter ${chip.label}`}
              data-testid={`market-filter-chip-${chip.key}`}
              className="inline-flex items-center gap-1 h-[22px] px-1.5 rounded-[11px] border border-fin-border bg-fin-surface text-fin-text text-ui-micro leading-none cursor-pointer hover:border-fin-primary hover:text-fin-primary"
            >
              <Text size="xs" className="leading-none">
                {chip.label}
              </Text>
              <IconX size={12} />
            </Box>
          )}</For>
        </FilterStatusRow>
      </Show>

      <Box
        className="flex-1 min-h-0 flex gap-2 overflow-hidden"
        data-testid="market-content-row"
        data-rail-state={isNarrow() ? "drawer" : railCollapsed() ? "collapsed" : "open"}
      >
        <Show when={!isNarrow() && !railCollapsed() && showMarketChrome()}>
          <Box
            data-testid="market-rail-panel"
            className="w-[240px] flex-shrink-0 min-h-0 overflow-y-auto border border-fin-border rounded-sm bg-fin-surface"
          >
            <MarketFilterRail
              filters={filters()}
              onChange={applyPreset}
              sectors={sectors()}
              tierCounts={tierCounts()}
              currency={currency()}
              onCollapse={isNarrow() ? () => setDrawerOpen(false) : handleCollapseRail}
              collapseLabel={isNarrow() ? "Close filters" : "Collapse filters"}
            />
          </Box>
        </Show>

        {/* The padding-top reserves the pill band in layout so no renderer
            toolbar, table header or data ever sits under the overlay. Wide:
            pt-11 (44px = pill 32 + top 8 + gap). Phone (visToolbarCompact):
            the pill stacks its two tracks full-width, so the reserve grows
            with the stacked height (top 8 + p-1 8 + track 32, +4 gap +32s
            for the Vis row). The band is panel-level; the treemap's own 44px
            canvas-internal inset stays on top of it. */}
        <Box
          className={`relative flex-1 min-w-0 min-h-0 flex flex-col ${
            visToolbarCompact() ? (viewMode() === "vis" ? "pt-[88px]" : "pt-[52px]") : "pt-11"
          }`}
          data-testid="market-main-column"
        >
          {/* Floating view pill (§8.3): the view segmented control plus, in
              Vis mode, the variant selector — one solid cluster overlaid
              top-left inside main, inside the reserved band above. At phone
              width the two tracks stack full-width instead of sharing one
              squeezed row, which cut chip labels mid-word (e.g. "De…",
              "Mo›") inside their scrollports at 390px. */}
          <Box
            data-testid="market-view-pill"
            className={
              visToolbarCompact()
                ? "absolute top-2 left-2 z-20 flex flex-col h-auto w-[calc(100%-16px)] items-stretch gap-1 overflow-hidden rounded border border-fin-border bg-fin-surface p-1 shadow-sm"
                : "absolute top-2 left-2 z-20 flex h-8 max-w-[calc(100%-16px)] items-center gap-1 overflow-hidden rounded border border-fin-border bg-fin-surface px-1 shadow-sm"
            }
          >
            {/* Same bounded-cell pattern as the vis selector below: pinning the
                primitive's wrapper to the cell keeps its w-full track inside
                the pill, so a track resolves to its cell width instead of
                pushing the vis selector past the pill's right edge. */}
            <Box
              data-testid="market-view-cell"
              className="min-w-0 [&>div]:w-full [&>div]:max-w-full"
            >
              <SegmentedControl
                value={activeTab()}
                onChange={(value) => chooseView(value as ScreenerTab)}
                data={SECTION_TABS}
                size="xs"
                data-testid="market-view-toggle"
                scrollable
                scrollLabel="Scroll tabs"
                scrollTestId="market-view-scroll"
              />
            </Box>
            <Show when={viewMode() === "vis"}>
              <Box className={visToolbarCompact() ? "hidden" : "h-4 w-px flex-shrink-0 bg-fin-border"} />
              <Box data-testid="market-vis-toolbar" className="flex min-w-0 items-center gap-1">
                {/* The primitive's track is w-full against an inline-flex
                    parent; the child rule pins that wrapper to this cell's
                    width, making the track a real scrollport. */}
                <Box
                  data-testid="market-vis-selector-cell"
                  className={`${visToolbarCompact() ? "flex-1 min-w-0" : "min-w-0"} [&>div]:w-full [&>div]:max-w-full`}
                  style={{ width: "100%", "max-width": "100%" }}
                >
                  <SegmentedControl
                    value={visMode()}
                    onChange={(value) => {
                      const mode = normalizeVis(value);
                      setVisMode(mode);
                      props.onVisChange?.(mode);
                    }}
                    data={VIS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                    size="xs"
                    aria-label="Visualization"
                    scrollable
                    scrollLabel="Scroll visualizations"
                    scrollTestId="market-vis-scroll"
                    data-testid="market-vis-selector"
                  />
                </Box>
                {/* Only the treemaps size tiles by a numeric metric. */}
                <Show when={SIZE_BY_VIS_MODES.has(visMode())}>
                  <Box
                    data-testid="market-vis-size-band"
                    className="flex flex-shrink-0 items-center gap-2"
                  >
                    <Select
                      size="xs"
                      w={128}
                      className="min-w-[128px]"
                      value={sizeBy()}
                      onChange={(value: string | null) => {
                        if (isMarketSizeMetric(value)) setSizeBy(value);
                      }}
                      data={marketMetricOptions(currency())}
                      aria-label="Size the map by"
                      data-testid="market-map-metric"
                    />
                  </Box>
                </Show>
              </Box>
            </Show>
          </Box>
          {/* Vis-only idle ECharts preload: mounted the moment Vis is selected
              (even while the snapshot skeleton shows, so the chunk fetch
              overlaps the snapshot wait on a deep link), never on Table. */}
          <Show when={viewMode() === "vis"}>
            <VisEchartsPreload />
          </Show>
          {sectionsActive() ? (
            <SectionsView
              market={universe() === "us" ? "america" : "india"}
              onOpenSymbol={selectAndOpen}
            />
          ) : viewMode() === "value" ? (
            <Box
              data-testid="market-value-region"
              className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
            >
              <Suspense
                fallback={
                  <Box
                    data-testid="market-value-loading"
                    className="flex items-center justify-center gap-2 py-6 border border-fin-border rounded-sm bg-fin-surface"
                  >
                    <Loader size={14} />
                    <Text size="xs" c="dimmed">
                      Loading value scan…
                    </Text>
                  </Box>
                }
              >
                <ValueView
                  embedded
                  market={marketUniverseToValueMarket(universe()) ?? "india"}
                  onOpenSymbol={selectAndOpen}
                  onApplyMarketPreset={applyPreset}
                />
              </Suspense>
            </Box>
          ) : (
            <Show
              when={showInitialLoading()}
              fallback={
                <Show
                  when={!showError()}
                  fallback={
                    <Paper
                      elevation={0}
                      role="alert"
                      data-testid="market-error"
                      className="flex-1 border border-fin-border rounded-sm bg-fin-surface flex flex-col items-center justify-center gap-2 p-6 text-center"
                    >
                      <IconAlertCircle size={24} />
                      <Text size="sm" fw={600}>
                        {marketErrorCopy().title ?? "Couldn’t load the market snapshot"}
                      </Text>
                      <Text size="xs" c="dimmed" data-testid="market-error-message">
                        {marketErrorCopy().message}
                      </Text>
                      <RetryAfterButton
                        error={error()}
                        onRetry={() => refresh()}
                        size="sm"
                        data-testid="market-retry"
                      />
                    </Paper>
                  }
                >
                  {/* The table stays mounted across view switches. Unmounting it
                      reset TanStack's internal sorting state, so Table → Map →
                      Table silently lost the user's sort. */}
                  <Box
                    data-testid="market-content-region"
                    aria-busy={showUpdatingOverlay() ? "true" : undefined}
                    className="relative flex-1 min-w-0 min-h-0 flex flex-col"
                  >
                  <Box
                    // One busy flag for the whole table: the PATTERNS lookup is
                    // supplementary, so it must never mount a per-row spinner.
                    aria-busy={patterns.loading() ? "true" : undefined}
                    data-patterns-loading={patterns.loading() ? "true" : undefined}
                    data-testid="market-table-region"
                    className={
                      viewMode() === "vis"
                        ? "hidden"
                        : "flex-1 min-w-0 min-h-0 flex flex-col"
                    }
                  >
                    <MarketGrid
                      data={filteredRows()}
                      columns={columns()}
                      narrow={narrow()}
                      hasActiveFilters={hasActiveFilters()}
                      onResetFilters={resetFilters}
                      onRowClick={handleRowClick}
                      getRowStyle={getRowStyle}
                      getRowTestId={getRowTestId}
                      onVisibleRowsChange={setVisibleRows}
                      onSortedRowsChange={setSortedRows}
                      presetOwnsOrder={presetOwnsOrder()}
                      onSortingChange={() => setPresetOwnsOrder(false)}
                      membersErrorMessage={membersLoadFailureText()}
                      onRetryMembers={retrySpotlightMembersLoad}
                      membersLoading={membersLoadPending()}
                    />
                  </Box>
                  <Show when={viewMode() === "vis"}>
                    {/* Variant selector + Size by now live in the floating
                        pill (above); this band is deleted (§8.3). */}
                    {/* Render the registry entry as a real component, not an inline
                        function call. `filteredRows()` is a tracked dependency of
                        this JSX slot; calling the renderer directly re-invoked it on
                        every poll, recreating the viz's signals — fullscreen
                        `expanded` reset to false and the modal closed itself.
                        `Dynamic` re-instantiates only when visMode changes.
                        Height decision (see VIS_FILL_HEIGHT_MODES): renderer
                        roots are all flex-1, which as direct main-column
                        children stretches every view to the full frame height.
                        This wrapper is the panel-owned height contract —
                        canvas modes stay flex-1 (definite full height), list/
                        table modes are flex-none up to max-h-full so the
                        region follows content while their own overflow-auto
                        bodies keep long content bounded and scrolling. The
                        content-row itself is untouched, so the rail and the
                        chart dock keep their stretched heights at every width. */}
                    <Box
                      data-testid="market-vis-region"
                      className={
                        VIS_FILL_HEIGHT_MODES.has(visMode())
                          ? "flex-1 min-w-0 min-h-0 flex flex-col"
                          : "flex-none min-w-0 min-h-0 max-h-full flex flex-col"
                      }
                    >
                      <Dynamic
                        component={VIS_RENDERERS[visMode()]}
                        rows={filteredRows()}
                        overallRows={overallRows()}
                        hasActiveFilters={hasActiveFilters()}
                        onSymbolClick={(symbol) =>
                          selectAndOpen(
                            symbol,
                            currency() === "USD" ? "usa" : visExchangeBySymbol().get(symbol),
                          )
                        }
                        currency={currency()}
                        sizeBy={sizeBy()}
                        onSizeByChange={setSizeBy}
                        showSizeControl={false}
                        showGroupControls={true}
                        onLegend={setVisLegend}
                        aggregates={
                          (snapshot()?.aggregates ?? null) as MarketSnapshotAggregates | null
                        }
                        asOf={asOf()}
                        quadrantPreset={quadrantPreset()}
                        onQuadrantPresetChange={(preset) => setQuadrantPreset(preset as QuadrantPreset)}
                      />
                    </Box>
                  </Show>
                  <Show when={showUpdatingOverlay()}>
                    <Box className="pointer-events-none absolute inset-0 z-10 flex items-start justify-center pt-3">
                      <Box
                        role="status"
                        data-testid="market-updating-overlay"
                        className="flex items-center gap-2 rounded-sm border border-fin-border bg-fin-surface px-2 py-1 text-ui-micro"
                      >
                        <Loader size={12} />
                        Updating…
                      </Box>
                    </Box>
                  </Show>
                  </Box>
                </Show>
              }
            >
              <Paper
                elevation={0}
                data-testid="market-skeleton"
                className="flex-1 border border-fin-border rounded-sm bg-fin-surface p-2 flex flex-col gap-2"
              >
                <For each={Array.from({ length: 12 }, (_, i) => i)}>{() => <Skeleton h={24} visible />}</For>
              </Paper>
            </Show>
          )}
        </Box>
        <Show when={isWide() && viewMode() !== "value" && !sectionsActive()}>
          <ChartDockOutlet class="flex-shrink-0 basis-[38%] min-w-80 max-w-3xl min-h-0 flex flex-col overflow-hidden" />
        </Show>
      </Box>

      {/* Status bar (§8.3): context left (view · counts · as-of; breadth
          string below 1024px), Table mode sort/filter summary or the active
          vis legend right. Fixed 26px — the frame height never changes. */}
      <Box
        data-testid="market-status-bar"
        className="flex h-[26px] flex-shrink-0 items-center gap-2 overflow-hidden rounded-sm border border-fin-border bg-fin-surface px-2"
      >
        <Text
          size="xs"
          data-testid="market-status-context"
          title={
            showMarketChrome() && universe() !== "us"
              ? breadthTitleSentence(breadthInfo(), asOf())
              : undefined
          }
          className="min-w-0 truncate font-mono tabular-nums leading-none"
        >
          {statusContextText()}
        </Text>
        <Box className="flex-1 min-w-0" />
        <Show when={!isNarrow() && !dockCompact() && !visLegend() && viewMode() === "table" && !sectionsActive() && showMarketChrome()}>
          <Text size="xs" c="dimmed" className="flex-shrink-0 whitespace-nowrap">
            {sortSummaryText()}
          </Text>
        </Show>
        <Box
          data-testid="market-status-legend"
          className={`min-w-0 items-center ${isNarrow() || dockCompact() ? "hidden" : "flex"}`}
        >
          {visLegend()}
        </Box>
      </Box>

      <Show when={bulkDialogOpen()}>
        <Box
          role="dialog"
          aria-modal="true"
          aria-label="Add selected rows to watchlist"
          data-testid="market-bulk-add-dialog"
          className="fixed inset-0 z-[1400] flex items-center justify-center"
          onClick={closeBulkDialog}
        >
          <Box className="absolute inset-0 bg-fin-bg/70" />
          <Paper
            elevation={0}
            className="relative w-[340px] max-w-[92vw] rounded-sm border border-fin-border bg-fin-surface p-3"
            onClick={(event: MouseEvent) => event.stopPropagation()}
          >
            <Box className="flex flex-col gap-2">
              <Text size="sm" fw={700} data-testid="market-bulk-add-title">
                Add {bulkSelected().length} to watchlist
              </Text>
              <Checkbox
                size="sm"
                label="Add 1m alert ≥ 0.5%"
                aria-label="Add 1m alert"
                data-testid="market-bulk-add-1m-alert"
                checked={bulkUse1m()}
                onChange={(checked) => setBulkUse1m(checked)}
              />
              <Show when={bulkUse1m()}>
                <Box className="flex items-center gap-2">
                  <Text size="xs" c="dimmed">
                    Move ≥
                  </Text>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="50"
                    value={bulkThreshold()}
                    aria-label="1m move threshold percent"
                    data-testid="market-bulk-add-threshold"
                    className="h-[28px] w-20 rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-fin-text"
                    onInput={(event) => setBulkThreshold(event.currentTarget.value)}
                  />
                  <Text size="xs" c="dimmed">
                    %
                  </Text>
                  <select
                    value={bulkDirection()}
                    aria-label="1m move direction"
                    data-testid="market-bulk-add-direction"
                    className="h-[28px] rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-fin-text"
                    onChange={(event) => setBulkDirection(event.currentTarget.value as "any" | "up" | "down")}
                  >
                    <option value="any">Any</option>
                    <option value="up">Up</option>
                    <option value="down">Down</option>
                  </select>
                </Box>
              </Show>
              <Show when={bulkError()}>
                <Text size="xs" c="error" data-testid="market-bulk-add-error">
                  {bulkError()}
                </Text>
              </Show>
              <Box className="flex items-center justify-end gap-2">
                <Button
                  size="xs"
                  variant="subtle"
                  data-testid="market-bulk-add-cancel"
                  disabled={bulkBusy()}
                  onClick={closeBulkDialog}
                >
                  Cancel
                </Button>
                <Button
                  size="xs"
                  variant="light"
                  data-testid="market-bulk-add-confirm"
                  disabled={bulkBusy() || bulkSelected().length === 0}
                  onClick={() => void confirmBulkAdd()}
                >
                  Add to watchlist
                </Button>
              </Box>
            </Box>
          </Paper>
        </Box>
      </Show>

      <Show when={isNarrow() && drawerOpen()}>
        <Box
          ref={(el: HTMLDivElement) => (drawerEl = el)}
          role="dialog"
          aria-modal="true"
          aria-label="Filters"
          tabIndex={-1}
          data-testid="market-filter-drawer"
          className="fixed inset-0 z-[1300] flex"
          // The mobile nav bar is sticky at z-1299; a lower drawer leaves its
          // header (and the collapse button) unclickable at 390px.
          style={{ "z-index": 1300 }}
          onClick={closeDrawer}
        >
          <Box
            className="absolute inset-y-0 left-0 w-72 max-w-[280px] bg-fin-surface border-r border-fin-border flex flex-col transform transition-transform duration-300"
            onClick={(e) => e.stopPropagation()}
          >
            <MarketFilterRail
              filters={filters()}
              onChange={applyPreset}
              sectors={sectors()}
              tierCounts={tierCounts()}
              currency={currency()}
              onCollapse={closeDrawer}
              collapseLabel="Close filters"
              portalGallery
            />
          </Box>
        </Box>
      </Show>

      <SpotlightPalette
        open={paletteOpen()}
        universe={spotlightUniverse()}
        index={spotlightIndex()}
        recents={spotlightRecents()}
        onClose={() => setPaletteOpen(false)}
        onApply={handleSpotlightApply}
      />
    </Box>
  );
}
