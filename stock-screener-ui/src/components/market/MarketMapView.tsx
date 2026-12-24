import {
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
  type JSX,
} from "solid-js";
import { Box, Button, Checkbox, Modal, Select, Switch, Text, ToolbarRow, useColorScheme, useMediaQuery, typeSize } from "@/ui";
import { IconArrowsMaximize } from "@/ui/icons";
import { displaySymbol } from "@/config/tvSymbols";
import { fetchThemeMembership } from "@/api/sector";
import { VIS_EMPTY_FILL_CLASS } from "./vis/VisFrame";
import type { HeatmapStock } from "@/api/heatmap";
import {
  buildStockTreemapOption,
  resolveStockMetric,
  safeFmt,
  type MetricConfig,
  type StockTreemapStyle,
} from "@/components/heatmap/stockTreemap";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import { loadEcharts } from "@/utils/loadEcharts";
import { getRawMetricValue } from "@/components/heatmap/heatmapUtils";
import * as palette from "@/ui/palette";
import {
  buildSectorTreemapOption,
  DEFAULT_MARKET_SIZE_METRIC,
  isMarketSizeMetric,
  marketColorDomain,
  marketColorRampCss,
  MARKET_COLOR_SCALE_NOTE,
  MARKET_HEATMAP_STOPS,
  MARKET_TILE_MAX_SHARE,
  marketMetricOptions,
  marketTileColor,
  marketTileTextColor,
  marketTreemapMetrics,
  estimatedTileHeightPx,
  suppressTinyFlatLabels,
  toTreemapRow,
  type MarketColorDomains,
  type MarketSizeMetric,
  type MarketSnapshotAggregates,
  type MarketTreemapRow,
  type SectorTreemapTile,
} from "./marketTreemap";
import type { CurrencyCode } from "@/config/currency";
import type { MarketRow } from "@/types/marketScreener";
// Every non-default vis only mounts when the user picks it, but the registry
// below is evaluated with the rest of this module on every Market visit. Load
// each one on demand so the default heatmap route does not carry the whole
// visualization catalogue (Quadrant alone pulls its five scatter subviews).
const ThemeBoard = lazy(() => import("./ThemeBoard").then((m) => ({ default: m.ThemeBoard })));
const Range52View = lazy(() => import("./Range52View").then((m) => ({ default: m.Range52View })));
const Sector52BreadthView = lazy(() =>
  import("./Sector52BreadthView").then((m) => ({ default: m.Sector52BreadthView })),
);
const RelVolView = lazy(() => import("./RelVolView").then((m) => ({ default: m.RelVolView })));
const BarRaceView = lazy(() => import("./BarRaceView").then((m) => ({ default: m.BarRaceView })));
const RadarView = lazy(() => import("./RadarView").then((m) => ({ default: m.RadarView })));
const CorrelationMatrixView = lazy(() =>
  import("./CorrelationMatrixView").then((m) => ({ default: m.CorrelationMatrixView })),
);
const MarketFlowView = lazy(() =>
  import("./MarketFlowView").then((m) => ({ default: m.MarketFlowView })),
);
const QuadrantView = lazy(() =>
  import("./QuadrantView").then((m) => ({ default: m.QuadrantView })),
);
const SectorPeriodView = lazy(() =>
  import("./SectorPeriodView").then((m) => ({ default: m.SectorPeriodView })),
);
const ConnectionsView = lazy(() =>
  import("./ConnectionsView").then((m) => ({ default: m.ConnectionsView })),
);

export interface MarketMapViewProps {
  rows: MarketRow[];
  onSymbolClick?: (symbol: string) => void;
  /** Quote currency of the current universe. Defaults to India. */
  currency?: CurrencyCode;
  /** Persisted sizing metric; day change when absent. */
  sizeBy?: MarketSizeMetric;
  onSizeByChange?: (metric: MarketSizeMetric) => void;
  /**
   * Hue source. Both the screener page and the window panel omit it so colour
   * tracks `sizeBy`; the single-metric behaviour is the shared control model.
   */
  colorBy?: MarketSizeMetric;
  /**
   * The panel owns the single Size by control in its Vis toolbar. Direct renders
   * (the viz's own unit tests) still show one; the panel passes false so there
   * is exactly one control on the page.
   */
  showSizeControl?: boolean;
  /**
   * Shows the Group by / Logos controls in the heatmap toolbar. Defaults to
   * following `showSizeControl` (direct renders show them). The screener
   * panel passes true explicitly because it owns the Size by control in its
   * pill and suppresses this toolbar's size select; the window desk panel
   * passes neither, so its own control row stays the only one and the desk
   * heatmap is unchanged (grouping stays None there).
   */
  showGroupControls?: boolean;
  /**
   * Initial Group by value. The Vis heatmap passes "sector" from the view
   * registry, so the screener opens grouped by sector; every other caller
   * (window desk panel, direct renders) keeps the flat default.
   */
  defaultGroupBy?: "none" | "sector";
  /**
   * Registers the legend node into the panel's status-bar legend slot (UX
   * plan §8.3). Absent on direct renders, which keep the inline footer.
   */
  onLegend?: (node: JSX.Element | null) => void;
  /**
   * Backend pre-gate aggregates (`snapshot.aggregates`). The colour domain
   * comes from `color_domains[metric]` when present; absent aggregates fall
   * back to the visible min/max (disclosed in `marketTreemap.ts`).
   */
  aggregates?: MarketSnapshotAggregates | null;
}

export const MARKET_VIEW_OPTIONS = [
  { value: "table", label: "Table" },
  { value: "vis", label: "Vis" },
  // Distinct from the rail's "Value filters": this view is the full Deep Value
  // panel (own universe selector, scores, sector summary), not a filter set.
  { value: "value", label: "Deep Value" },
] as const;

export type MarketViewMode = (typeof MARKET_VIEW_OPTIONS)[number]["value"];

const VIEW_IDS: ReadonlySet<string> = new Set(MARKET_VIEW_OPTIONS.map((o) => o.value));
// Saved configs and old `?view=` links still carry retired ids; normalize
// on read so nothing downstream ever has to know the legacy spelling.
const LEGACY_VIEW_IDS: Readonly<Record<string, MarketViewMode>> = { map: "vis", movers: "table" };

export function normalizeMarketView(raw: unknown): MarketViewMode {
  if (typeof raw !== "string") return "table";
  const id = LEGACY_VIEW_IDS[raw] ?? raw;
  return VIEW_IDS.has(id) ? (id as MarketViewMode) : "table";
}

/**
 * The Vis tab hosts visualizations behind one registry. Adding a viz is a data
 * change: append to VIS_OPTIONS and add its renderer to VIS_RENDERERS. A future
 * selector only has to write the chosen `VisMode`.
 */
export const VIS_OPTIONS = [
  { value: "heatmap", label: "Heatmap" },
  { value: "themes", label: "Themes" },
  { value: "flow", label: "Money flow" },
  { value: "range52", label: "52W range" },
  { value: "sector52", label: "Sector 52W" },
  { value: "quadrant", label: "Quadrant" },
  { value: "relvol", label: "Relative volume" },
  { value: "race", label: "Bar race" },
  { value: "sectorperiod", label: "Sector × period" },
  { value: "radar", label: "Radar" },
  { value: "corrmatrix", label: "Correlation" },
  { value: "connections", label: "Connections" },
] as const;
export type VisMode = (typeof VIS_OPTIONS)[number]["value"];

export type QuadrantPreset = "momentum" | "swing" | "trend" | "proximity52" | "range52";

export const QUADRANT_PRESETS: ReadonlyArray<{ value: QuadrantPreset; label: string }> = [
  { value: "momentum", label: "Momentum" },
  { value: "swing", label: "Swing" },
  { value: "trend", label: "Trend" },
  { value: "proximity52", label: "52W proximity" },
  { value: "range52", label: "52W range" },
];

export const DEFAULT_QUADRANT_PRESET: QuadrantPreset = "momentum";

const LEGACY_SCATTER_PRESET: Readonly<Record<string, QuadrantPreset>> = {
  rsiadx: "momentum",
  swing: "swing",
  trend: "trend",
  proximity52: "proximity52",
};

export function quadrantPresetFromVis(raw: unknown): QuadrantPreset {
  if (typeof raw !== "string") return DEFAULT_QUADRANT_PRESET;
  return LEGACY_SCATTER_PRESET[raw] ?? DEFAULT_QUADRANT_PRESET;
}

export function isLegacyScatterVis(raw: unknown): raw is keyof typeof LEGACY_SCATTER_PRESET {
  return typeof raw === "string" && raw in LEGACY_SCATTER_PRESET;
}

/** Which row snapshot a renderer reads: the selected universe or the whole market. */
export type VisDataScope = "universe" | "overall";

/**
 * Keys come from VIS_OPTIONS so a new vis cannot silently omit a scope. Only
 * Themes reads past the selected universe: its curated members include tickers
 * outside Nifty 500, so it needs the all-equity snapshot to quote every member.
 */
export const VIS_DATA_SCOPE: Record<VisMode, VisDataScope> = Object.fromEntries(
  VIS_OPTIONS.map((option): [VisMode, VisDataScope] => [
    option.value,
    option.value === "themes" ? "overall" : "universe",
  ]),
) as Record<VisMode, VisDataScope>;

const VIS_IDS: ReadonlySet<string> = new Set(VIS_OPTIONS.map((o) => o.value));
export const DEFAULT_VIS_MODE: VisMode = VIS_OPTIONS[0]!.value;

// The retired sector treemap tab folded into the heatmap's Group by control,
// so a saved view or `?vis=sector` link normalises to the (flat) heatmap on
// read — the same legacy-id mechanism as LEGACY_VIEW_IDS above. Grouping is
// a session-local heatmap choice, never a saved vis id.
const LEGACY_VIS_IDS: Readonly<Record<string, VisMode>> = { sector: "heatmap" };

/**
 * Viz ids are the stable registry values, never display labels. A missing or
 * unknown id (stale bookmark, hand-edited URL) falls back to the first option
 * so the Vis panel always has a renderer to mount. Legacy scatter ids map to
 * the unified Quadrant view (preset derived separately).
 */
export function normalizeVis(raw: unknown): VisMode {
  if (typeof raw !== "string") return DEFAULT_VIS_MODE;
  const id = LEGACY_VIS_IDS[raw] ?? raw;
  if (id in LEGACY_SCATTER_PRESET) return "quadrant";
  return VIS_IDS.has(id) ? (id as VisMode) : DEFAULT_VIS_MODE;
}

export interface VisRenderProps {
  /** Filtered rows: the heatmap and sector treemap tile only what is in view. */
  rows: MarketRow[];
  /**
   * All-equity snapshot, supplied only when `VIS_DATA_SCOPE[mode] === "overall"`.
   * Themes is the only such renderer: its curated members include tickers
   * outside Nifty 500, so joining against filtered `rows` would turn a quoted
   * member into "no quote".
   */
  overallRows?: MarketRow[];
  /** Whether left-rail filters are active; whole-market views disclose it, not apply it. */
  hasActiveFilters?: boolean;
  onSymbolClick?: (symbol: string) => void;
  currency?: CurrencyCode;
  sizeBy?: MarketSizeMetric;
  onSizeByChange?: (metric: MarketSizeMetric) => void;
  colorBy?: MarketSizeMetric;
  showSizeControl?: boolean;
  /** Heatmap Group by / Logos controls (see `MarketMapViewProps.showGroupControls`). */
  showGroupControls?: boolean;
  /** Panel status-bar legend slot (see `MarketMapViewProps.onLegend`). */
  onLegend?: (node: JSX.Element | null) => void;
  /**
   * Backend pre-gate aggregates, threaded to every renderer by the registry
   * spread: treemap reads `color_domains`, flow reads `sector_flow`. The
   * values are universe-level — they intentionally do not move with filters.
   */
  aggregates?: MarketSnapshotAggregates | null;
  /**
   * Snapshot `as_of` stamp (ISO) — the same stamp the panel status bar
   * renders. Renderers that show a data clock read it instead of the
   * browser-local apply time (the bar race footer).
   */
  asOf?: string | null;
  /** Active quadrant preset when vis mode is `quadrant`. */
  quadrantPreset?: QuadrantPreset;
  /** Change handler for the unified Quadrant preset selector. */
  onQuadrantPresetChange?: (preset: QuadrantPreset) => void;
}

/** Holds a code-split vis while its chunk loads (mirrors the connections entry). */
const suspended =
  (View: (props: VisRenderProps) => JSX.Element) =>
  (props: VisRenderProps) => (
    <Suspense fallback={null}>
      <View {...props} />
    </Suspense>
  );

export const VIS_RENDERERS: Record<VisMode, (props: VisRenderProps) => JSX.Element> = {
  heatmap: (props) => <MarketMapView {...props} defaultGroupBy="sector" />,
  themes: suspended(ThemeBoard),
  flow: suspended(MarketFlowView),
  range52: (props) => (
    <Suspense fallback={null}>
      <Range52View {...props} rangeMode="range" />
    </Suspense>
  ),
  sector52: suspended(Sector52BreadthView),
  quadrant: suspended(QuadrantView),
  relvol: suspended(RelVolView),
  race: suspended(BarRaceView),
  // periods defaults to SECTOR_PERIODS inside SectorPeriodView.
  sectorperiod: suspended(SectorPeriodView),
  radar: suspended(RadarView),
  corrmatrix: suspended(CorrelationMatrixView),
  connections: suspended(ConnectionsView),
};

const EMPTY: MarketRow[] = [];

/**
 * Top inset kept clear inside the treemap series so the panel's floating
 * view pill (UX plan §8.4) never covers the first tile row's labels. The
 * canvas rect stays full-height; only the tile drawable shrinks.
 */
export const TREEMAP_TOP_INSET_PX = 44;

/**
 * Settle window for canvas size reports. A window drag fires the
 * ResizeObserver on every frame, and each report keys the treemap option
 * caches (label/logo gates) and can re-run the sector builder. ECharts itself
 * follows the box immediately through the rAF-coalesced `resize()`; the size
 * signals that feed the option only update once the drag settles.
 */
export const MARKET_CANVAS_SIZE_DEBOUNCE_MS = 150;

const TREEMAP_STYLE: StockTreemapStyle = {
  borderDark: palette.SURFACE,
  borderLight: palette.CREAM,
  label: { fontSize: typeSize("micro"), fontWeight: "bold", lineHeight: 14 },
  colorSaturation: [0.35, 0.5],
  changePositive: palette.POSITIVE_COLOR,
  changeNegative: palette.NEGATIVE_COLOR,
  // The map is a ranked list in rectangle form: biggest tile first.
  sortTilesByValueDesc: true,
};

/** Same leaf look as the flat map: only the sector nesting is different. */
const NESTED_TREEMAP_STYLE: StockTreemapStyle = {
  borderDark: palette.SURFACE,
  borderLight: palette.CREAM,
  label: { fontSize: typeSize("micro"), fontWeight: "bold", lineHeight: 14 },
  colorSaturation: [0.35, 0.5],
  changePositive: palette.POSITIVE_COLOR,
  changeNegative: palette.NEGATIVE_COLOR,
};

/**
 * Stored logo by logoid when present, else the symbol endpoint (which
 * resolves the stored symbol→logoid mapping). Exchange prefixes are stripped
 * first so `NASDAQ:AAPL` resolves as `AAPL`; symbols outside the endpoint
 * slug shape get no badge — the tile label still names the stock.
 */
function groupedTileLogoUrl(child: SectorTreemapTile): string | null {
  if (hasLogo(child.logoid)) return logoUrl(String(child.logoid));
  const symbol = displaySymbol(typeof child.name === "string" ? child.name : "");
  return symbol && /^[A-Za-z0-9-]+$/.test(symbol) ? symbolLogoUrl(symbol) : null;
}

/** Smallest painted tile logo (the old fixed size elsewhere, e.g. SymbolAvatar). */
export const TILE_LOGO_MIN_PX = 16;
/** Largest painted tile logo, on the largest logo tile. */
export const TILE_LOGO_MAX_PX = 36;
/**
 * Logo tiles whose side is below this fraction of the largest logo tile's side
 * hide their logo (area below ~12% of that tile) — a badge that small reads as
 * clutter, the same philosophy as the label gates in `marketTreemap.ts`.
 */
export const TILE_LOGO_MIN_SIDE_RATIO = 0.35;
/** Offset of the top-centred logo from the tile's top edge. */
export const TILE_LOGO_TOP_PADDING_PX = 6;
const TILE_LOGO_TEXT_GAP_PX = 4;

/**
 * Logo size for one tile, or `null` to hide it.
 *
 * Size scales with the tile's side (∝ √area) relative to the largest logo
 * tile, clamped to [MIN, MAX]. The main series label is centred (`inside`,
 * two 14px lines), so its top edge sits at (side − textHeight)/2; the logo is
 * top-centred at `TILE_LOGO_TOP_PADDING_PX`, so it is shrunk to fit above that
 * edge (minus a gap) and hidden when even the minimum cannot fit without
 * overlapping the text. `side` is the established √area proxy
 * (`estimatedTileHeightPx`, fallback box when the canvas has not reported).
 */
export function tileLogoSizePx(input: {
  area: number;
  largestLogoArea: number;
  totalArea?: number;
  widthPx?: number;
  heightPx?: number;
  mainLabelShown?: boolean;
}): number | null {
  const { area, largestLogoArea, totalArea, widthPx, heightPx, mainLabelShown } = input;
  if (!Number.isFinite(area) || !Number.isFinite(largestLogoArea) || area <= 0 || largestLogoArea <= 0) {
    return null;
  }
  const sideRatio = Math.sqrt(area / largestLogoArea);
  if (sideRatio < TILE_LOGO_MIN_SIDE_RATIO) return null;
  let size = Math.min(
    TILE_LOGO_MAX_PX,
    Math.max(TILE_LOGO_MIN_PX, Math.round(TILE_LOGO_MAX_PX * sideRatio)),
  );
  if (totalArea != null && Number.isFinite(totalArea) && totalArea > 0) {
    const side = estimatedTileHeightPx(area, totalArea, widthPx, heightPx);
    const textHeightPx = mainLabelShown === false ? 0 : TREEMAP_STYLE.label.lineHeight * 2;
    const availablePx = Math.floor(
      (side - textHeightPx) / 2 - TILE_LOGO_TOP_PADDING_PX - TILE_LOGO_TEXT_GAP_PX,
    );
    if (availablePx < TILE_LOGO_MIN_PX) return null;
    size = Math.min(size, availablePx);
  }
  return size;
}

// Linear-interpolation percentile over an ascending array (matches the
// backend `_percentile_sorted` convention the relvol probe used).
/**
 * Content signature of exactly what the treemap builders read from a row:
 * identity fields plus every metric value. Fresh poll arrays with identical
 * values produce the same key, so cached options survive them.
 *
 * `sector` is the grouped builder's grouping key (a reclassification must
 * rebuild the sector option even when no metric moved). `price` is NOT part of
 * it: price only feeds the tooltip, never tile area or hue, so a price-only
 * poll must keep the cached layout. `withLivePrices` reads the current row
 * price at hover time, so the tooltip still quotes the latest tick.
 */
function stocksSignature(
  rows: readonly MarketTreemapRow[],
  metricList: readonly MetricConfig[],
): string {
  return (rows ?? [])
    .map(
      (row) =>
        `${row.symbol}:${row.name}:${row.sector}:${row.logoid ?? ""}:${metricList
          .map((metric) => getRawMetricValue(row, metric.value))
          .join(",")}`,
    )
    .join("|");
}

interface TreemapTooltip {
  formatter?: (params: { data?: Record<string, unknown>; [key: string]: unknown }) => string;
  [key: string]: unknown;
}

/**
 * Wraps a treemap tooltip formatter so the hovered tile quotes the row's
 * current price. The option itself is cached by `stocksSignature` (which
 * excludes price), so without this a price-only poll would leave the tooltip
 * showing the price captured when the layout was last rebuilt.
 */
function withLivePrices(
  tooltip: TreemapTooltip | undefined,
  priceOf: (symbol: string) => number | null | undefined,
): TreemapTooltip | undefined {
  const format = tooltip?.formatter;
  if (!tooltip || typeof format !== "function") return tooltip;
  return {
    ...tooltip,
    formatter: (params) => {
      const datum = params?.data;
      const name = datum?.name;
      const price = typeof name === "string" ? priceOf(name) : undefined;
      // undefined = no row for this node (a sector parent): keep the datum.
      // null = the row lost its quote: patch it so the Price line disappears.
      if (!datum || price === undefined || price === datum.price) return format(params);
      return format({ ...params, data: { ...datum, price } });
    },
  };
}

function percentileOfSorted(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

function relVolSizeNoteText(values: number[]): string {
  if (!values.length) return "size ∝ √RelVol";
  const sorted = [...values].sort((a, b) => a - b);
  return `size ∝ √RelVol · median ${percentileOfSorted(sorted, 0.5).toFixed(1)}× · p99 ${percentileOfSorted(sorted, 0.99).toFixed(1)}×`;
}

/**
 * Owns the ECharts lifecycle. The shared builder owns area and tile order from
 * the size metric; this canvas repaints each fill from the colour metric's own
 * value, looked up by symbol so a size/drop cannot shift a colour onto the
 * wrong stock. Area and hue are independent; both legends name their source.
 */
function MarketTreemapCanvas(props: {
  built: ReturnType<typeof buildStockTreemapOption>;
  stocks: MarketTreemapRow[];
  metric: MarketSizeMetric;
  colorMetric: MarketSizeMetric;
  metrics: MetricConfig[];
  onSymbolClick?: (symbol: string) => void;
  onLegend?: (node: JSX.Element | null) => void;
  onSizeChange?: (width: number, height: number) => void;
  /** Canvas box reported by this canvas; the logo fit gate reads the same size as the label gate. */
  chartWidth?: number;
  chartHeight?: number;
  /** Backend colour domains; absent means the disclosed visible min/max fallback. */
  colorDomains?: MarketColorDomains;
  /** Painted tile logos; anything but explicit false keeps today's behaviour. */
  logosEnabled?: boolean;
}) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let sizeDebounce: ReturnType<typeof setTimeout> | undefined;
  let lastRect: { width: number; height: number } | undefined;
  let observer: ResizeObserver | null = null;

  const [logosReady, setLogosReady] = createSignal(false);
  let idleHandle: number | undefined;
  let idleTimer: number | undefined;
  const cancelIdle = () => {
    const w = window as Window & {
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idleHandle !== undefined && typeof w.cancelIdleCallback === "function") {
      w.cancelIdleCallback(idleHandle);
    }
    idleHandle = undefined;
    if (idleTimer !== undefined) {
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };
  // Poll ticks deliver a fresh rows array with identical content; re-arming
  // the idle flip on identity alone forced a second full option rebuild per
  // poll. Guard by a cheap symbol+logoid signature so unchanged data keeps
  // logos ready and triggers no rebuild at all. Once badges are painted the
  // flip never runs again: ready false->true rebuilt the whole option (a full
  // treemap relayout that restarted the update animation from a half-morphed
  // state) just to re-add the same badges.
  let logoSignature = "";
  const scheduleLogos = () => {
    cancelIdle();
    const signature = props.stocks.map((s) => `${s.symbol}:${s.logoid ?? ""}`).join("|");
    if (signature === logoSignature && logosReady()) return;
    logoSignature = signature;
    if (logosReady()) return;
    setLogosReady(false);
    const run = () => {
      idleHandle = undefined;
      idleTimer = undefined;
      setLogosReady(true);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === "function") {
      idleHandle = w.requestIdleCallback(run, { timeout: 400 });
    } else {
      idleTimer = window.setTimeout(run, 400);
    }
  };

  const input = () => props.stocks as HeatmapStock[];
  const colorDomain = createMemo(() =>
    marketColorDomain(input(), props.colorMetric, props.colorDomains),
  );
  const colorValues = createMemo(() => {
    const bySymbol = new Map<string, number | null>();
    for (const stock of props.stocks) {
      bySymbol.set(stock.symbol, getRawMetricValue(stock, props.colorMetric));
    }
    return bySymbol;
  });
  // Read lazily by the tooltip wrapper, so a poll that only moved prices still
  // quotes them without invalidating the cached option.
  const priceBySymbol = createMemo(() => {
    const bySymbol = new Map<string, number | null>();
    for (const stock of props.stocks) bySymbol.set(stock.symbol, stock.price);
    return bySymbol;
  });
  const colorConfig = createMemo(() => resolveStockMetric(props.metrics, props.colorMetric));
  const sizeConfig = createMemo(() => resolveStockMetric(props.metrics, props.metric));
  const isRelVolSize = createMemo(() => props.metric === "relative_volume");
  const sizeNoteText = createMemo(() =>
    isRelVolSize()
      ? relVolSizeNoteText(
          props.stocks
            .map((s) => getRawMetricValue(s, "relative_volume"))
            .filter((v): v is number => v !== null && Number.isFinite(v)),
        )
      : `size: ${sizeConfig().label}`,
  );
  const canvasAriaLabel = createMemo(() => {
    const base = `Stock heatmap sized by ${isRelVolSize() ? "√Rel Volume" : sizeConfig().label}, coloured by ${colorConfig().label}`;
    if (!isRelVolSize()) return base;
    if (colorDomain().clampedHigh)
      return `${base} (saturates ≥${safeFmt(colorConfig(), colorDomain().max)})`;
    if (colorDomain().clampedLow)
      return `${base} (saturates ≤${safeFmt(colorConfig(), colorDomain().min)})`;
    return base;
  });
  createEffect(on(() => props.stocks, () => scheduleLogos(), { defer: false }));

  // Logo ranking (top 24 by area + URLs) depends only on the built data —
  // memoised per built identity so a metric/colours-only switch or a resize
  // never re-sorts 3,602 tiles to rediscover the same badges.
  const logoInfo = createMemo(() => {
    const builtData = props.built.series[0].data;
    const topLogoEntries = builtData
      .map((tile, index) => ({
        index,
        value: Number(tile.value) || 0,
        logoid: tile.logoid,
        name: tile.name,
        sectorParent: (tile as unknown as Record<string, unknown>).sectorParent,
      }))
      .filter(
        (entry) =>
          hasLogo(entry.logoid) ||
          (!entry.sectorParent &&
            typeof entry.name === "string" &&
            /^[A-Za-z0-9-]+$/.test(entry.name.trim())),
      )
      .sort((a, b) => b.value - a.value || a.index - b.index)
      .slice(0, 24);
    const logoUrlMap = new Map<number, string>();
    for (const entry of topLogoEntries) {
      const tile = builtData[entry.index] as Record<string, unknown>;
      if (hasLogo(tile.logoid)) logoUrlMap.set(entry.index, logoUrl(String(tile.logoid)));
      else if (typeof tile.name === "string")
        logoUrlMap.set(entry.index, symbolLogoUrl(String(tile.name)));
    }
    return {
      builtData,
      topLogoIndices: topLogoEntries.map((entry) => entry.index),
      largestLogoArea: topLogoEntries[0]?.value ?? 0,
      totalTileArea: builtData.reduce((sum, tile) => sum + (Number(tile.value) || 0), 0),
      logoUrlMap,
    };
  });
  // The only chart-size effect on the option is the logo fit gate; keying
  // the cache on its signature (not raw dims) lets a resize that changes no
  // logo size skip the rebuild — chart.resize() alone re-lays-out correctly.
  const logoGateSignature = (
    info: ReturnType<typeof logoInfo>,
    ready: boolean,
    widthPx: number | undefined,
    heightPx: number | undefined,
  ): string => {
    if (!ready) return "off";
    return info.topLogoIndices
      .map((index) => {
        const tile = info.builtData[index] as Record<string, unknown>;
        const mainLabelShown =
          ((tile.label ?? {}) as { show?: unknown }).show !== false;
        return (
          tileLogoSizePx({
            area: Number(tile.value) || 0,
            largestLogoArea: info.largestLogoArea,
            totalArea: info.totalTileArea,
            widthPx,
            heightPx,
            mainLabelShown,
          }) ?? 0
        );
      })
      .join(",");
  };

  // Poll ticks rebuild `colorValues` (new Map, same values) and the outer
  // builder already returns a cached reference for unchanged data; without
  // this guard the option memo would still re-derive both series per poll.
  // Keyed on the exact inputs the derivation reads, a hit returns the
  // previous option reference so the setOption effect never fires.
  let optionCache:
    | {
        built: unknown;
        colorMetric: MarketSizeMetric;
        metric: MarketSizeMetric;
        ready: boolean;
        gate: string;
        domainMin: number;
        domainMax: number;
        motionOff: boolean;
        value: ReturnType<typeof buildStockTreemapOption>;
      }
    | undefined;
  const option = createMemo(() => {
    const builtNow = props.built;
    // Logos off gates painting exactly like not-yet-ready: every overlay
    // label stays hidden and the option cache key changes, so toggling
    // repaints once without touching the main series. The idle flip above
    // still runs, so re-enabling paints without a second idle wait.
    const readyNow = logosReady() && props.logosEnabled !== false;
    const infoNow = logoInfo();
    const gateNow = logoGateSignature(infoNow, readyNow, props.chartWidth, props.chartHeight);
    const domainNow = colorDomain();
    const motionOff = reducedMotion();
    if (
      optionCache &&
      optionCache.built === builtNow &&
      optionCache.colorMetric === props.colorMetric &&
      optionCache.metric === props.metric &&
      optionCache.ready === readyNow &&
      optionCache.gate === gateNow &&
      optionCache.domainMin === domainNow.min &&
      optionCache.domainMax === domainNow.max &&
      optionCache.motionOff === motionOff
    ) {
      return optionCache.value;
    }
    const { min, max } = colorDomain();
    const mainData = props.built.series[0].data.map((datum) => {
      const raw = colorValues().get(String(datum.name));
      const value = raw != null && Number.isFinite(raw) ? raw : Number.NaN;
      // Use a 2-element value array: [area, colorValue] so ECharts maps color via visualDimension: 1.
      // The area (datum.value) drives tile size; colorValue drives the red→green ramp.
      const area = Array.isArray(datum.value) ? datum.value[0] : datum.value;
      const colorValue = Number.isFinite(value) ? value : (min + max) / 2;
      // Drop the per-item color — color is now driven by level 0's visual mapping.
      // Explicitly exclude itemStyle from the spread to remove any per-item color.
      const { itemStyle: _itemStyle, ...datumWithoutItemStyle } = datum;
      const { color: _color, ...itemStyle } = datum.itemStyle ?? {};
      const result: Record<string, unknown> = {
        ...datumWithoutItemStyle,
        value: [area, colorValue],
        metricNumeric: value,
        metricLabel: colorConfig().label,
        metricValue: safeFmt(colorConfig(), raw ?? Number.NaN),
        label: { ...datum.label, color: marketTileTextColor(props.colorMetric, value, min, max) },
      };
      if (Object.keys(itemStyle).length > 0) {
        result.itemStyle = itemStyle;
      }
      return result;
    });

    // Build levels with color mapping on level 0 (root). The built series has two levels:
    // level 0 = root (border only), level 1 = leaves (colorSaturation + border).
    // We clone them and replace level 0 with the viridis color mapping; level 1 keeps borders only.
    const builtLevels = props.built.series[0].levels as unknown[];
    const level0 = (builtLevels[0] ?? {}) as Record<string, unknown>;
    const level1 = (builtLevels[1] ?? {}) as Record<string, unknown>;
    const mainLevels = [
      {
        ...level0,
        color: MARKET_HEATMAP_STOPS,
        colorMappingBy: "value",
        visualDimension: 1,
        visualMin: min,
        visualMax: max,
      },
      {
        // Drop colorSaturation — it would warp the mapped ramp. Keep border styling.
        itemStyle: level1.itemStyle,
      },
    ];

    // Second series: transparent tiles with logo badges via ECharts rich text.
    // Matches the main series layout exactly so logos sit in the same tile positions.
    // Recompute logo URLs from the sorted data (top 24 by area with logoids).
    // The 24 cap stays: the area/fit gate in tileLogoSizePx only ever hides
    // more of them, so the request bound cannot grow.
    const { logoUrlMap, largestLogoArea, totalTileArea } = infoNow;

    const logoData = mainData.map((datum, index) => {
      const url = logoUrlMap.get(index);
      const { itemStyle: _itemStyle, label: _label, ...base } = datum as Record<string, unknown>;
      // Use the exact same 2-element value array as main series for layout alignment.
      const value = base.value as [number, number];
      if (!readyNow || !url) return { ...base, value, label: { show: false } };
      const area = Array.isArray(value) ? Number(value[0]) || 0 : Number(value) || 0;
      const mainLabelShown =
        ((_label ?? {}) as { show?: unknown }).show !== false;
      // Centred at the top and scaled to the tile (see tileLogoSizePx): the
      // main label stays centred by the shared builder, and the fit gate keeps
      // this badge in the band above it instead of over the symbol text.
      const size = tileLogoSizePx({
        area,
        largestLogoArea,
        totalArea: totalTileArea,
        widthPx: props.chartWidth,
        heightPx: props.chartHeight,
        mainLabelShown,
      });
      if (size == null) return { ...base, value, label: { show: false } };
      return {
        ...base,
        value,
        label: {
          show: true,
          position: "insideTop",
          padding: TILE_LOGO_TOP_PADDING_PX,
          formatter: "{logo|}",
          rich: {
            logo: {
              backgroundColor: { image: url },
              width: size,
              height: size,
            },
          },
        },
      };
    });

    const mainSeries = {
      ...props.built.series[0],
      top: TREEMAP_TOP_INSET_PX,
      // Updates tween tile area/colour instead of snapping. A real non-zero
      // duration matters: with animationDurationUpdate:0 the treemap update
      // animation divides by a zero maxTime (NaN keyframe percents) and
      // poisons shapes to NaN, leaving logo-only blank frames after a metric
      // switch.
      //
      // The treemap's update animation reads `animationEasing` (TreemapView:
      // `seriesModel.get('animationEasing')`), NOT `animationEasingUpdate` —
      // that one is dead config for this chart. Duration is 500ms because one
      // animated frame of a full market map costs tens of ms to paint: at
      // 240ms the tween expired after ~2 painted frames, which read as a
      // snap. 500ms gives the same paint budget ~8-12 incremental frames.
      //
      // Reduced-motion: snap updates (no tween). The merge/lazyUpdate path
      // stays the same; only the animation is disabled.
      animation: !motionOff,
      animationDurationUpdate: motionOff ? 0 : 500,
      animationEasing: "quadInOut",
      animationEasingUpdate: "quadInOut",
      levels: mainLevels,
      data: mainData,
    };
    const logoSeries = {
      type: "treemap",
      sort: false,
      top: TREEMAP_TOP_INSET_PX,
      left: 0,
      right: 0,
      bottom: 0,
      roam: false,
      nodeClick: false,
      squareRatio: 1,
      silent: true,
      tooltip: { show: false },
      emphasis: { disabled: true },
      animation: false,
      breadcrumb: { show: false },
      color: ["transparent"],
      itemStyle: { color: "transparent", borderWidth: 0, gapWidth: 0 },
      levels: [
        { itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 }, color: ["transparent"], colorMappingBy: "index" },
        { itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 } },
      ],
      // Per-item label config in logoData controls visibility; no series-level default.
      data: logoData,
    };

    const series = [mainSeries, logoSeries];
    const tooltip = withLivePrices(
      props.built.tooltip as TreemapTooltip | undefined,
      (symbol) => priceBySymbol().get(symbol),
    );
    const nextOption = { ...props.built, ...(tooltip ? { tooltip } : {}), series };
    optionCache = {
      built: builtNow,
      colorMetric: props.colorMetric,
      metric: props.metric,
      ready: readyNow,
      gate: gateNow,
      domainMin: min,
      domainMax: max,
      motionOff,
      // Series levels widen past the builder's declared return type here.
      value: nextOption as unknown as ReturnType<typeof buildStockTreemapOption>,
    };
    return nextOption;
  });

  const handleClick = (params: { name?: string }) => {
    if (params?.name) props.onSymbolClick?.(params.name);
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0 && chartEl.clientHeight > 0) {
      props.onSizeChange?.(chartEl.clientWidth, chartEl.clientHeight);
    }
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(option());
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          // Identical-size notifications are the RO-loop signature: resize()
          // re-layouts and can re-fire the observer, self-sustaining until the
          // browser cuts it off — during which the canvas paint starves and
          // tiles read black. A genuine change still falls through below.
          if (lastRect && lastRect.width === rect.width && lastRect.height === rect.height) return;
          // ECharts follows the box immediately (rAF-coalesced resize only);
          // the size signals feeding label/logo gates update once the resize
          // settles, so a drag rebuilds the option at most once per settle
          // instead of per observer tick.
          lastRect = { width: rect.width, height: rect.height };
          if (!resizeFrame) {
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = 0;
              chart?.resize();
            });
          }
          if (sizeDebounce) clearTimeout(sizeDebounce);
          sizeDebounce = setTimeout(() => {
            sizeDebounce = undefined;
            if (!disposed && lastRect) props.onSizeChange?.(lastRect.width, lastRect.height);
          }, MARKET_CANVAS_SIZE_DEBOUNCE_MS);
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = option();
    // Merge update + lazy render: series identity is stable ([main, logo]
    // every time), so ECharts reuses its layout machinery instead of a full
    // teardown per poll/metric change, and the layout/paint half of the
    // work runs in the next frame instead of extending this task.
    chart?.setOption(next, { lazyUpdate: true });
  });

  onCleanup(() => {
    cancelIdle();
    disposed = true;
    if (sizeDebounce) clearTimeout(sizeDebounce);
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
  });

  // The legend lives in the panel's status-bar slot when a slot is offered
  // (UX plan §8.3); direct renders keep the inline footer below. One memo
  // owns the node either way — its bindings update in place in both homes.
  const legendNode = createMemo(() =>
    props.stocks.length > 0 ? (
      <Box
        className="flex flex-wrap items-center gap-2 px-2 min-h-6 flex-shrink-0"
        title={`${sizeNoteText()} · ${MARKET_COLOR_SCALE_NOTE}${
          colorDomain().clampedLow || colorDomain().clampedHigh ? " · saturates past bounds" : ""
        }`}
        data-testid="market-map-legend"
      >
        <Text size="xs" fw={600} data-testid="market-map-color-label">
          {colorConfig().label}
        </Text>
        <Text size="xs" c="dimmed" className="hidden sm:inline" data-testid="market-map-size-note">
          {sizeNoteText()}
        </Text>
        <Text
          size="xs"
          c="dimmed"
          className="hidden sm:inline"
          title={MARKET_COLOR_SCALE_NOTE}
          data-testid="market-map-color-direction"
        >
          {MARKET_COLOR_SCALE_NOTE}
        </Text>
        <Box className="flex flex-wrap items-center gap-2" data-testid="market-map-color-range">
          <Box
            className="size-3 rounded"
            style={{
              width: "12px",
              height: "12px",
              "background-color": marketTileColor(
                props.colorMetric,
                colorDomain().min,
                colorDomain().min,
                colorDomain().max,
              ),
              "border-radius": "2px",
            }}
          />
          <Text size="xs">
            {colorDomain().clampedLow ? "≤" : ""}
            {safeFmt(colorConfig(), colorDomain().min)}
          </Text>
          <Box
            className="flex-1 max-w-[120px] h-[8px] rounded-[4px]"
            style={{ background: marketColorRampCss() }}
          />
          <Box
            className="size-3 rounded"
            style={{
              width: "12px",
              height: "12px",
              "background-color": marketTileColor(
                props.colorMetric,
                colorDomain().max,
                colorDomain().min,
                colorDomain().max,
              ),
              "border-radius": "2px",
            }}
          />
          <Text size="xs">
            {safeFmt(colorConfig(), colorDomain().max)}
            {colorDomain().clampedHigh ? "≥" : ""}
          </Text>
        </Box>
        <Show when={colorDomain().clampedLow || colorDomain().clampedHigh}>
          <Text
            size="xs"
            c="dimmed"
            className="hidden sm:inline"
            title="saturates past bounds"
            data-testid="market-map-color-clamp-note"
          >
            saturates past bounds
          </Text>
        </Show>
        <Box
          className="sm:hidden flex flex-wrap w-full h-auto gap-1"
          data-testid="market-map-narrow-notes"
        >
          <Text
            size="xs"
            c="dimmed"
            className="w-full"
            data-testid="market-map-color-direction-narrow"
          >
            {MARKET_COLOR_SCALE_NOTE}
          </Text>
          <Show when={colorDomain().clampedLow || colorDomain().clampedHigh}>
            <Text
              size="xs"
              c="dimmed"
              className="w-full"
              data-testid="market-map-color-clamp-note-narrow"
            >
              saturates past bounds
            </Text>
          </Show>
        </Box>
      </Box>
    ) : null,
  );
  // Props are a lazy proxy and a spread can be backed by a mergeProps memo
  // over a function source (the grouped canvas's props are). Reading a prop
  // from inside a cleanup re-evaluates that source while this owner is being
  // cleaned, which can mark this same owner stale and re-enter its update:
  // the outer cleanNode loop then reads a null cleanups array. Keep the
  // latest slot callback in a local refreshed by the tracked effect and
  // never touch `props` from the cleanup.
  let onLegend = props.onLegend;
  createEffect(() => {
    onLegend = props.onLegend;
    onLegend?.(legendNode());
  });
  onCleanup(() => onLegend?.(null));

  return (
    <Box data-testid="market-map" className="flex-1 min-w-0 min-h-0 flex flex-col">
      {/* The canvas host fills the available main-column space at every
          width (flex-1, 320px floor below): no height/width caps, so no
          empty bands above or beside the map on tall or 4K panes. Tile
          legibility at the resulting sizes is the label gate's job
          (`suppressTinyFlatLabels` in marketTreemap.ts), not a smaller box. */}
      <Box
        className="relative flex-1 w-full flex p-2"
        style={{ "min-height": "320px" }}
        data-testid="market-map-canvas-host"
      >
        <div
          ref={(el) => (chartEl = el)}
          role="img"
          aria-label={canvasAriaLabel()}
          data-testid="market-map-canvas"
          style={{ height: "100%", width: "100%" }}
        />
        <Show when={props.stocks.length === 0}>
          <Box
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
            data-testid="market-map-empty"
          >
            <Text span size="xs" c="dimmed">
              No stocks to map
            </Text>
          </Box>
        </Show>
      </Box>
      {/* Inline footer only when no status-bar slot was offered (direct
          renders); the panel path registers `legendNode` into its slot. */}
      <Show when={!props.onLegend}>{legendNode()}</Show>
    </Box>
  );
}

/**
 * Grouped (sector) canvas: the former sector treemap tab, folded behind the
 * heatmap's Group by control. The shared builder owns tile area and order;
 * this canvas repaints stock children from the single selected metric (label,
 * size and colour agree, exactly as the old tab), so there is no separate
 * colour metric in grouped mode. Sector parents and the "Other (n)" rollup
 * keep their neutral fill. The legend carries the old sector semantics —
 * `marketColorDomain` over that same metric (backend aggregates first) — and
 * now registers into the panel status-bar slot like the flat legend instead
 * of spending its own inline band.
 */
function SectorTreemapCanvas(props: {
  option: ReturnType<typeof buildSectorTreemapOption>["option"];
  stocks: HeatmapStock[];
  metric: MarketSizeMetric;
  metrics: MetricConfig[];
  /** Backend colour domains; absent means the disclosed visible min/max fallback. */
  colorDomains?: MarketColorDomains;
  /** Canvas box reported by this canvas; the logo fit gate reads the same size as the label gate. */
  chartWidth?: number;
  chartHeight?: number;
  onSymbolClick?: (symbol: string) => void;
  onSizeChange?: (width: number, height: number) => void;
  onLegend?: (node: JSX.Element | null) => void;
  /** Painted tile logos; anything but explicit false keeps today's behaviour. */
  logosEnabled?: boolean;
  testId: string;
  emptyTestId: string;
}) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let sizeDebounce: ReturnType<typeof setTimeout> | undefined;
  let lastRect: { width: number; height: number } | undefined;
  let observer: ResizeObserver | null = null;

  const [logosReady, setLogosReady] = createSignal(false);
  let idleHandle: number | undefined;
  let idleTimer: number | undefined;
  const cancelIdle = () => {
    const w = window as Window & { cancelIdleCallback?: (handle: number) => void };
    if (idleHandle !== undefined && typeof w.cancelIdleCallback === "function") {
      w.cancelIdleCallback(idleHandle);
    }
    idleHandle = undefined;
    if (idleTimer !== undefined) {
      window.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };
  // Poll ticks deliver fresh row identities with identical content; guard by a
  // symbol+logoid signature so unchanged data keeps logos ready (flat-map
  // rationale in MarketTreemapCanvas's scheduleLogos, including why an
  // already-ready overlay is never flipped off again).
  let logoSignature = "";
  const scheduleLogos = () => {
    cancelIdle();
    const signature = props.stocks
      .map((s) => `${s.symbol}:${(s as { logoid?: unknown }).logoid ?? ""}`)
      .join("|");
    if (signature === logoSignature && logosReady()) return;
    logoSignature = signature;
    if (logosReady()) return;
    setLogosReady(false);
    const run = () => {
      idleHandle = undefined;
      idleTimer = undefined;
      setLogosReady(true);
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === "function") {
      idleHandle = w.requestIdleCallback(run, { timeout: 400 });
    } else {
      idleTimer = window.setTimeout(run, 400);
    }
  };
  createEffect(on(() => props.stocks, () => scheduleLogos(), { defer: false }));

  // No usable sector tiles means the canvas would be blank. Derive this from
  // the built option so rows filtered out by an unusable size metric count as
  // empty too, not just a literally empty `rows` array.
  const hasTiles = createMemo(() => (props.option.series[0].data ?? []).length > 0);

  const colorDomain = createMemo(() => marketColorDomain(props.stocks, props.metric, props.colorDomains));
  // Read lazily by the tooltip wrapper (same contract as the flat canvas).
  const priceBySymbol = createMemo(() => {
    const bySymbol = new Map<string, number | null>();
    for (const stock of props.stocks) bySymbol.set(stock.symbol, stock.price);
    return bySymbol;
  });

  // The colour domain is derived from the stocks array, which is a fresh
  // identity every poll even when the values are identical. Key the decorated
  // option on the values it actually reads so an unchanged poll returns the
  // previous option reference and the setOption effect stays silent.
  let coloredCache:
    | {
        option: unknown;
        metric: MarketSizeMetric;
        min: number;
        max: number;
        ready: boolean;
        width: number | undefined;
        height: number | undefined;
        motionOff: boolean;
        value: ReturnType<typeof buildSectorTreemapOption>["option"];
      }
    | undefined;
  const coloredOption = createMemo(() => {
    const { min, max } = colorDomain();
    const readyNow = logosReady() && props.logosEnabled !== false;
    const motionOff = reducedMotion();
    if (
      coloredCache &&
      coloredCache.option === props.option &&
      coloredCache.metric === props.metric &&
      coloredCache.min === min &&
      coloredCache.max === max &&
      coloredCache.ready === readyNow &&
      coloredCache.width === props.chartWidth &&
      coloredCache.height === props.chartHeight &&
      coloredCache.motionOff === motionOff
    ) {
      return coloredCache.value;
    }
    // Tail stocks nested under an Other rollup repaint exactly like shown
    // tiles, so the drilled view uses the same ramp as the initial map.
    const recolorTile = (child: SectorTreemapTile): SectorTreemapTile => {
      if (child.isOther) {
        return { ...child, children: child.children?.map(recolorTile) };
      }
      // Missing values stay NaN so the shared ramp paints the midpoint
      // (marketPositionColor: non-finite -> marketLerpRgb(50)), mirroring
      // the flat map — never a fabricated zero at the domain's zero position.
      const numeric = child.metricNumeric;
      const value = typeof numeric === "number" && Number.isFinite(numeric) ? numeric : Number.NaN;
      return {
        ...child,
        itemStyle: { ...(child.itemStyle as Record<string, unknown> | undefined), color: marketTileColor(props.metric, value, min, max) },
        label: { ...(child.label as Record<string, unknown> | undefined), color: marketTileTextColor(props.metric, value, min, max) },
      };
    };
    const data = (props.option.series[0].data ?? []).map((sector) => ({
      ...sector,
      children: sector.children?.map(recolorTile),
    }));
    // Second series: transparent tiles carrying only logo badges, mirroring
    // the flat map's overlay. Identical nesting/order/values to the main
    // series so ECharts lays it out over the same rects; sector parents and
    // the "Other (n)" rollup never get a badge, and only tiles whose main
    // label already passed the builder's size gate are eligible — the badge
    // then has to fit above that centred label (tileLogoSizePx, whose
    // constants are the former sector copy's exact values).
    const ready = readyNow;
    const totalArea = data.reduce((sum, sector) => sum + (Number(sector.value) || 0), 0);
    const entries: {
      parentIndex: number;
      childIndex: number;
      flatIndex: number;
      value: number;
      url: string;
      mainLabelShown: boolean;
    }[] = [];
    let flatIndex = 0;
    data.forEach((sector, parentIndex) => {
      sector.children?.forEach((child, childIndex) => {
        const index = flatIndex++;
        if (child.sectorParent || child.isOther) return;
        const label = child.label as Record<string, unknown> | undefined;
        if (label?.show === false) return;
        const url = groupedTileLogoUrl(child);
        if (!url) return;
        const value = Number(child.value) || 0;
        if (!(value > 0)) return;
        entries.push({
          parentIndex,
          childIndex,
          flatIndex: index,
          value,
          url,
          mainLabelShown: label?.show !== false,
        });
      });
    });
    const topEntries = entries
      .sort((a, b) => b.value - a.value || a.flatIndex - b.flatIndex)
      .slice(0, 24);
    const largestLogoArea = topEntries[0]?.value ?? 0;
    const logoByChild = new Map(topEntries.map((entry) => [`${entry.parentIndex}:${entry.childIndex}`, entry]));
    // Tail stocks under an Other rollup are a separate logo pool: they only
    // paint once the overlay is rooted at that Other, so they must not eat
    // the direct-child cap. Sizing is per-rollup (see logoData below).
    const tailCandidates: {
      key: string;
      parentIndex: number;
      childIndex: number;
      grandchildIndex: number;
      flatIndex: number;
      value: number;
      url: string;
      mainLabelShown: boolean;
    }[] = [];
    let tailFlatIndex = 0;
    data.forEach((sector, parentIndex) => {
      sector.children?.forEach((child, childIndex) => {
        if (!child.isOther) return;
        child.children?.forEach((grandchild, grandchildIndex) => {
          const index = tailFlatIndex++;
          const label = grandchild.label as Record<string, unknown> | undefined;
          if (label?.show === false) return;
          const url = groupedTileLogoUrl(grandchild);
          if (!url) return;
          const value = Number(grandchild.value) || 0;
          if (!(value > 0)) return;
          tailCandidates.push({
            key: `${parentIndex}:${childIndex}:${grandchildIndex}`,
            parentIndex,
            childIndex,
            grandchildIndex,
            flatIndex: index,
            value,
            url,
            mainLabelShown: label?.show !== false,
          });
        });
      });
    });
    const largestTailByOther = new Map<string, number>();
    for (const candidate of tailCandidates) {
      const otherKey = `${candidate.parentIndex}:${candidate.childIndex}`;
      largestTailByOther.set(otherKey, Math.max(largestTailByOther.get(otherKey) ?? 0, candidate.value));
    }
    const tailEntries = tailCandidates
      .sort((a, b) => b.value - a.value || a.flatIndex - b.flatIndex)
      .slice(0, 24);
    const tailByKey = new Map(
      tailEntries.map((entry) => [
        entry.key,
        {
          ...entry,
          largestTailArea:
            largestTailByOther.get(`${entry.parentIndex}:${entry.childIndex}`) ?? entry.value,
        },
      ]),
    );
    const logoData = data.map((sector, parentIndex) => {
      const { itemStyle: _sectorItemStyle, label: _sectorLabel, children: _sectorChildren, ...sectorBase } =
        sector as typeof sector & Record<string, unknown>;
      return {
        ...sectorBase,
        label: { show: false },
        children: sector.children?.map((child, childIndex) => {
          const { itemStyle: _itemStyle, label: _label, children: childChildren, ...base } = child;
          // Overlay tiles are transparent; a tail stock repaints only its
          // badge through here, never its main-series label.
          const overlayBase = {
            ...base,
            ...(childChildren
              ? {
                  children: childChildren.map((grandchild, grandchildIndex) => {
                    const { itemStyle: _gItemStyle, label: _gLabel, ...gBase } = grandchild;
                    const tailEntry = tailByKey.get(`${parentIndex}:${childIndex}:${grandchildIndex}`);
                    if (ready && tailEntry) {
                      // Tail sizing mirrors the builder's tail-label gate:
                      // measured against this Other rollup's own total.
                      const size = tileLogoSizePx({
                        area: tailEntry.value,
                        largestLogoArea: tailEntry.largestTailArea,
                        totalArea: Number(child.value) || 0,
                        widthPx: props.chartWidth,
                        heightPx: props.chartHeight,
                        mainLabelShown: tailEntry.mainLabelShown,
                      });
                      if (size != null) {
                        return {
                          ...gBase,
                          label: {
                            show: true,
                            position: "insideTop",
                            padding: TILE_LOGO_TOP_PADDING_PX,
                            formatter: "{logo|}",
                            rich: {
                              logo: {
                                backgroundColor: { image: tailEntry.url },
                                width: size,
                                height: size,
                              },
                            },
                          },
                        };
                      }
                    }
                    return { ...gBase, label: { show: false } };
                  }),
                }
              : {}),
          };
          const entry = logoByChild.get(`${parentIndex}:${childIndex}`);
          if (!ready || !entry) return { ...overlayBase, label: { show: false } };
          const size = tileLogoSizePx({
            area: entry.value,
            largestLogoArea,
            totalArea,
            widthPx: props.chartWidth,
            heightPx: props.chartHeight,
            mainLabelShown: entry.mainLabelShown,
          });
          if (size == null) return { ...overlayBase, label: { show: false } };
          return {
            ...overlayBase,
            label: {
              show: true,
              position: "insideTop",
              padding: TILE_LOGO_TOP_PADDING_PX,
              formatter: "{logo|}",
              rich: {
                logo: {
                  backgroundColor: { image: entry.url },
                  width: size,
                  height: size,
                },
              },
            },
          };
        }),
      };
    });
    // Overlay rects must line up with the main series: replicate its
    // level-1 upperLabel reservation (invisibly) or badges shift up by the
    // sector header height onto the parent strip.
    const mainUpperLabel = (
      props.option.series[0] as {
        levels?: Array<{ upperLabel?: { show?: boolean; height?: number } }>;
      }
    )?.levels?.[1]?.upperLabel;
    const logoSeries = {
      type: "treemap",
      sort: false,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      roam: false,
      nodeClick: false,
      // Mirror the main series: leafDepth is relative to the view root, so at
      // the sector root grandchildren stay hidden inside Other, and once the
      // overlay is rooted at Other its tail stocks become leaves and paint.
      leafDepth: 2,
      squareRatio: 1,
      silent: true,
      tooltip: { show: false },
      emphasis: { disabled: true },
      animation: false,
      breadcrumb: { show: false },
      color: ["transparent"],
      itemStyle: { color: "transparent", borderWidth: 0, gapWidth: 0 },
      levels: [
        {
          itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 },
          color: ["transparent"],
          colorMappingBy: "index",
        },
        {
          itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 },
          upperLabel: {
            show: mainUpperLabel?.show ?? false,
            height: mainUpperLabel?.height ?? 18,
            color: "transparent",
            fontWeight: "bold",
            formatter: "{b}",
          },
        },
        { itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 } },
        { itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 } },
      ],
      data: logoData,
    };
    const tooltip = withLivePrices(
      props.option.tooltip as TreemapTooltip | undefined,
      (symbol) => priceBySymbol().get(symbol),
    );
    const mainSeries = {
      ...props.option.series[0],
      data,
      // Same policy as the flat canvas: respect reduced-motion by disabling the
      // treemap update tween. Root updates still merge/lazyUpdate; drilled
      // views still snap via notMerge below.
      animation: !motionOff,
      animationDurationUpdate: motionOff ? 0 : 500,
      animationEasing: "quadInOut",
      animationEasingUpdate: "quadInOut",
    };
    const nextOption = {
      ...props.option,
      ...(tooltip ? { tooltip } : {}),
      series: [mainSeries, logoSeries],
    } as ReturnType<typeof buildSectorTreemapOption>["option"];
    coloredCache = {
      option: props.option,
      metric: props.metric,
      min,
      max,
      ready: readyNow,
      width: props.chartWidth,
      height: props.chartHeight,
      motionOff,
      value: nextOption,
    };
    return nextOption;
  });

  const colorMetric = createMemo(() => resolveStockMetric(props.metrics, props.metric));
  const sizeMetric = createMemo(() => resolveStockMetric(props.metrics, props.metric));
  const isRelVolSize = createMemo(() => props.metric === "relative_volume");
  // The scale note sorts every visible value; a poll with identical data
  // must not redo that O(n log n) pass just to print the same percentiles.
  let sizeNoteCache: { key: string; text: string } | undefined;
  const sizeNoteText = createMemo(() => {
    if (!isRelVolSize()) return `size: ${sizeMetric().label}`;
    const values = props.stocks
      .map((s) => getRawMetricValue(s, "relative_volume"))
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const key = values.join(",");
    if (sizeNoteCache && sizeNoteCache.key === key) return sizeNoteCache.text;
    const text = relVolSizeNoteText(values);
    sizeNoteCache = { key, text };
    return text;
  });

  // The logo overlay is a second treemap series with its own view root, so
  // a native re-root of the main series would strand its badges at the
  // initial layout. Mirror the root onto it by tree path, read back from
  // the main model after the native click settles.
  const viewRootPath = (seriesIndex: number): string[] => {
    const node = chart?.getModel?.()?.getSeriesByIndex?.(seriesIndex)?.getViewRoot?.();
    const names: string[] = [];
    for (let current = node; current?.parentNode; current = current.parentNode) {
      names.unshift(String(current?.name ?? ""));
    }
    return names;
  };
  // TreeNode exposes only `name`, and the Other count/chunking changes between
  // polls as the tail size changes. The chunk ordinal ("Other 2") is the
  // identity that survives a re-chunk; the "(n)" count is not.
  const otherChunkKey = (name: unknown): string | null => {
    if (typeof name !== "string") return null;
    // Names are ordinal-only now ("Other", "Other 2"); the legacy
    // count-bearing form ("Other 2 (5)") is still accepted for a node read
    // back from an option pinned before the rename.
    const match = /^(Other(?:\s\d+)?)(?:\s*\(|$)/.exec(name);
    return match ? match[1]! : null;
  };
  const isOtherName = (name: unknown): boolean => otherChunkKey(name) !== null;
  const nodeByPath = (seriesIndex: number, segments: string[]) => {
    let node = chart?.getModel?.()?.getSeriesByIndex?.(seriesIndex)?.getData?.()?.tree?.root;
    if (!node) return null;
    for (const segment of segments) {
      const children: Array<{ name?: unknown }> = node?.children ?? [];
      // Exact name first: an unchanged chunk must never be re-picked by shape.
      let child = children.find((candidate) => candidate?.name === segment);
      if (!child && isOtherName(segment)) {
        // Re-chunked tail: prefer the same chunk ordinal, then any Other. The
        // old code took the first Other, so a drilled Other 2 restored into
        // Other 1 whenever chunk 1 still existed.
        const key = otherChunkKey(segment);
        child =
          children.find((candidate) => otherChunkKey(candidate?.name) === key) ??
          children.find((candidate) => isOtherName(candidate?.name));
      }
      node = child;
      if (!node) return null;
    }
    return node ?? null;
  };
  const restoreRoot = (seriesIndex: number, segments: string[]) => {
    if (!segments.length || typeof chart?.dispatchAction !== "function") return;
    for (let length = segments.length; length >= 1; length--) {
      const node = nodeByPath(seriesIndex, segments.slice(0, length));
      if (!node) continue;
      chart.dispatchAction({ type: "treemapRootToNode", seriesIndex, targetNode: node });
      return;
    }
  };
  const syncOverlayRoot = () => {
    const mainPath = viewRootPath(0);
    const overlayPath = viewRootPath(1);
    if (mainPath.join("\u0001") === overlayPath.join("\u0001")) return;
    const target = nodeByPath(1, mainPath);
    if (target && typeof chart?.dispatchAction === "function") {
      chart.dispatchAction({ type: "treemapRootToNode", seriesIndex: 1, targetNode: target });
    }
  };

  const handleClick = (params: { data?: SectorTreemapTile; selfType?: string }) => {
    const tile = params?.data;
    // Leaves only: sector parents and the "Other (n)" rollup are internal
    // nodes the native drilldown consumes, so they must never open a symbol.
    // Tail stocks nested under Other carry no flags and no children.
    if (
      tile &&
      !tile.sectorParent &&
      !tile.isOther &&
      !(tile.children && tile.children.length > 0) &&
      typeof tile.name === "string"
    ) {
      props.onSymbolClick?.(tile.name);
    }
    // nodeClick "link" means leaf/sector clicks cause no native zoom, so
    // only re-roots (Other drill, breadcrumb back) need overlay mirroring.
    if (!chart || disposed) return;
    if (params?.selfType === "breadcrumb" || tile?.isOther || !tile?.name) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => syncOverlayRoot());
      }
    }
  };

  onMount(() => {
    // A ResizeObserver is the source of truth for tile-width label hiding;
    // report the first measured box too so the option starts out correct in
    // browsers where the observer has not fired yet.
    if (chartEl && chartEl.clientWidth > 0 && chartEl.clientHeight > 0) {
      props.onSizeChange?.(chartEl.clientWidth, chartEl.clientHeight);
    }
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(coloredOption());
      chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          // Identical-size notifications are the RO-loop signature: resize()
          // re-layouts and can re-fire the observer, self-sustaining until the
          // browser cuts it off (same guard as the flat canvas above).
          if (lastRect && lastRect.width === rect.width && lastRect.height === rect.height) return;
          lastRect = { width: rect.width, height: rect.height };
          // ECharts follows the box immediately (rAF-coalesced); the size
          // signals feeding the sector builder key and the label/logo gates
          // update once the resize settles, so a drag rebuilds the option at
          // most once per settle instead of on every observer tick.
          if (!resizeFrame) {
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = 0;
              chart?.resize();
            });
          }
          if (sizeDebounce) clearTimeout(sizeDebounce);
          sizeDebounce = setTimeout(() => {
            sizeDebounce = undefined;
            if (!disposed && lastRect) props.onSizeChange?.(lastRect.width, lastRect.height);
          }, MARKET_CANVAS_SIZE_DEBOUNCE_MS);
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = coloredOption();
    // Every setOption rebuilds the tree and resets the view root to it, so a
    // drill into Other would auto-return on the next poll without this.
    const drilled = viewRootPath(0);
    if (drilled.length) {
      // Snap while drilled: the root restore must land in the same task as
      // the option write, or tiles morph to the root and zoom back.
      chart?.setOption(next, { notMerge: true });
      restoreRoot(0, drilled);
    } else {
      // Merge at the root so ECharts tweens the tiles between polls instead
      // of replaying the entrance animation on every update. lazyUpdate
      // coalesces every setOption queued in this task into one layout/render
      // (the flat canvas does the same): a poll that rebuilds twice would
      // otherwise pay two full treemap layouts and restart the tween.
      chart?.setOption(next, { lazyUpdate: true });
    }
    syncOverlayRoot();
  });

  onCleanup(() => {
    cancelIdle();
    disposed = true;
    if (sizeDebounce) clearTimeout(sizeDebounce);
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
  });

  // Same legend contract as the flat canvas (slot first, inline footer on
  // direct renders) but with the grouped path's single-metric domain: the
  // label, size note and range all name `metric`, as the old sector tab did.
  const legendNode = createMemo(() =>
    hasTiles() && props.stocks.length > 0 ? (
      <Box
        className="flex flex-wrap items-center gap-2 px-2 min-h-6 flex-shrink-0"
        title={`${sizeNoteText()} · ${MARKET_COLOR_SCALE_NOTE}${
          colorDomain().clampedLow || colorDomain().clampedHigh ? " · saturates past bounds" : ""
        }`}
        data-testid="market-map-legend"
      >
        <Text size="xs" fw={600} data-testid="market-map-color-label">
          {colorMetric().label}
        </Text>
        <Text size="xs" c="dimmed" className="hidden sm:inline" data-testid="market-map-size-note">
          {sizeNoteText()}
        </Text>
        <Text
          size="xs"
          c="dimmed"
          className="hidden sm:inline"
          title={MARKET_COLOR_SCALE_NOTE}
          data-testid="market-map-color-direction"
        >
          {MARKET_COLOR_SCALE_NOTE}
        </Text>
        <Box className="flex flex-wrap items-center gap-2" data-testid="market-map-color-range">
          <Box
            className="size-3 rounded"
            style={{
              width: "12px",
              height: "12px",
              "background-color": marketTileColor(
                props.metric,
                colorDomain().min,
                colorDomain().min,
                colorDomain().max,
              ),
              "border-radius": "2px",
            }}
          />
          <Text size="xs">
            {colorDomain().clampedLow ? "≤" : ""}
            {safeFmt(colorMetric(), colorDomain().min)}
          </Text>
          <Box
            className="flex-1 max-w-[120px] h-[8px] rounded-[4px]"
            style={{ background: marketColorRampCss() }}
          />
          <Box
            className="size-3 rounded"
            style={{
              width: "12px",
              height: "12px",
              "background-color": marketTileColor(
                props.metric,
                colorDomain().max,
                colorDomain().min,
                colorDomain().max,
              ),
              "border-radius": "2px",
            }}
          />
          <Text size="xs">
            {safeFmt(colorMetric(), colorDomain().max)}
            {colorDomain().clampedHigh ? "≥" : ""}
          </Text>
        </Box>
        <Show when={colorDomain().clampedLow || colorDomain().clampedHigh}>
          <Text
            size="xs"
            c="dimmed"
            className="hidden sm:inline"
            title="saturates past bounds"
            data-testid="market-map-color-clamp-note"
          >
            saturates past bounds
          </Text>
        </Show>
        <Box
          className="sm:hidden flex flex-wrap w-full h-auto gap-1"
          data-testid="market-map-narrow-notes"
        >
          <Text
            size="xs"
            c="dimmed"
            className="w-full"
            data-testid="market-map-color-direction-narrow"
          >
            {MARKET_COLOR_SCALE_NOTE}
          </Text>
          <Show when={colorDomain().clampedLow || colorDomain().clampedHigh}>
            <Text
              size="xs"
              c="dimmed"
              className="w-full"
              data-testid="market-map-color-clamp-note-narrow"
            >
              saturates past bounds
            </Text>
          </Show>
        </Box>
      </Box>
    ) : null,
  );
  // Same lazy-proxy hazard as MarketTreemapCanvas: never read `props` while
  // this owner is being cleaned (the grouped spread's mergeProps source would
  // re-run the sector builder and re-enter this update).
  let onLegend = props.onLegend;
  createEffect(() => {
    onLegend = props.onLegend;
    onLegend?.(legendNode());
  });
  onCleanup(() => onLegend?.(null));

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid={props.testId}>
      <Show
        when={hasTiles()}
        fallback={
          <Box className={VIS_EMPTY_FILL_CLASS} data-testid={props.emptyTestId}>
            <Text span size="sm" c={palette.VIZ_MUTED}>
              No sector data in the current filter.
            </Text>
          </Box>
        }
      >
        <Box className="flex-1 w-full flex p-2" style={{ "min-height": "320px" }}>
          <div
            ref={(el) => (chartEl = el)}
            data-testid={`${props.testId}-canvas`}
            style={{ height: "100%", width: "100%" }}
          />
        </Box>
      </Show>
      <Show when={!props.onLegend}>{legendNode()}</Show>
    </Box>
  );
}

/**
 * Theme membership survives remounts: the curated taxonomy rarely changes and
 * the Vis view remounts on every toggle. Keyed by market because India and the
 * US have separate memberships. An exhausted DB pool makes the endpoint fail
 * soft to an empty list, so an empty answer is retried, never cached.
 */
const themeMembershipCache = new Map<string, Map<string, string[]>>();
const EMPTY_THEME_MEMBERSHIP = new Map<string, string[]>();

/** Test-only: drops the cross-mount theme membership cache. */
export function resetThemeMembershipCache(): void {
  themeMembershipCache.clear();
}

export function MarketMapView(props: MarketMapViewProps) {
  const { colorScheme } = useColorScheme();
  const initialMetric: MarketSizeMetric = isMarketSizeMetric(props.sizeBy)
    ? props.sizeBy
    : DEFAULT_MARKET_SIZE_METRIC;
  const [localMetric, setLocalMetric] = createSignal<MarketSizeMetric>(initialMetric);
  const [chartWidth, setChartWidth] = createSignal<number | undefined>(undefined);
  const [chartHeight, setChartHeight] = createSignal<number | undefined>(undefined);
  // Grouping and logo painting are session-local display choices. They are
  // deliberately NOT written to the saved market config: that surface is the
  // filter/sort/size state shared with the window desk panel, whose heatmap
  // must keep its flat, logos-on rendering. Only the Vis heatmap opts into
  // sector grouping by default, through `defaultGroupBy` at its registry
  // entry. The signals live here like the map's other transient controls.
  const showGroupControls = () => props.showGroupControls ?? props.showSizeControl !== false;
  const [groupBy, setGroupBy] = createSignal<"none" | "sector" | "theme">(
    props.defaultGroupBy ?? "none",
  );
  const grouped = createMemo(() => groupBy() !== "none");
  // Theme grouping needs the server's curated membership: India is DB-backed,
  // the US taxonomy is file-backed, so the request carries the market. Fetched
  // lazily the first time theme mode is chosen for a market, and cached across
  // mounts: an empty/failed answer is retryable instead of silently rendering
  // an empty map.
  const themeMarket = () => (props.currency === "USD" ? "us" : "india");
  const [themeVersion, setThemeVersion] = createSignal(0);
  const [themeFailures, setThemeFailures] = createSignal<Record<string, boolean>>({});
  const [themeRetry, setThemeRetry] = createSignal(0);
  const themeMembership = createMemo<Map<string, string[]>>(() => {
    void themeVersion();
    return themeMembershipCache.get(themeMarket()) ?? EMPTY_THEME_MEMBERSHIP;
  });
  const themeLoadFailed = () => Boolean(themeFailures()[themeMarket()]);
  createEffect(() => {
    void themeRetry();
    const market = themeMarket();
    if (groupBy() !== "theme" || themeMembershipCache.has(market) || themeLoadFailed()) return;
    const controller = new AbortController();
    void fetchThemeMembership(controller.signal, market)
      .then((membership) => {
        if (controller.signal.aborted) return;
        if (membership.size === 0) {
          setThemeFailures((prev) => ({ ...prev, [market]: true }));
          return;
        }
        themeMembershipCache.set(market, membership);
        setThemeVersion((v) => v + 1);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setThemeFailures((prev) => ({ ...prev, [market]: true }));
        }
      });
    onCleanup(() => controller.abort());
  });
  const [logosOn, setLogosOn] = createSignal(true);
  const [expanded, setExpanded] = createSignal(false);
  const [groupedWidth, setGroupedWidth] = createSignal<number | undefined>(undefined);
  const [groupedHeight, setGroupedHeight] = createSignal<number | undefined>(undefined);
  createEffect(
    on(
      () => props.sizeBy,
      (value) => {
        if (!isMarketSizeMetric(value)) return;
        if (value !== localMetric()) setLocalMetric(value);
      },
    ),
  );
  const metric = () => localMetric();
  const initialColor: MarketSizeMetric = isMarketSizeMetric(props.colorBy)
    ? props.colorBy
    : initialMetric;
  const [localColor, setLocalColor] = createSignal<MarketSizeMetric>(initialColor);
  createEffect(
    on(
      () => props.colorBy,
      (value) => {
        if (!isMarketSizeMetric(value)) return;
        if (value !== localColor()) setLocalColor(value);
      },
    ),
  );
  // A caller with no Colour by still gets the old single-metric behaviour.
  const colorMetric = () => (isMarketSizeMetric(props.colorBy) ? localColor() : metric());

  const stocks = createMemo(() => (props.rows ?? EMPTY).map((row) => toTreemapRow(row, props.currency)));
  // Rows fed to the grouped builder: sector mode groups by the row's own
  // sector; theme mode re-labels each row with every theme it belongs to, so
  // each theme is complete (a stock in two themes appears under both). Stocks
  // outside every curated theme are left out of the theme map - they would be
  // ~92% of the area and bury the themes - and the counter discloses them.
  const unthemedCount = createMemo(() => {
    if (groupBy() !== "theme") return 0;
    const membership = themeMembership();
    return stocks().filter((row) => {
      const key = String(row.symbol ?? "").split(":").pop()?.trim().toUpperCase() ?? "";
      return !membership.get(key)?.length;
    }).length;
  });
  const groupedRows = createMemo(() => {
    const rows = stocks();
    if (groupBy() !== "theme") return rows;
    const membership = themeMembership();
    const out: MarketTreemapRow[] = [];
    for (const row of rows) {
      const key = String(row.symbol ?? "").split(":").pop()?.trim().toUpperCase() ?? "";
      const themes = membership.get(key);
      if (!themes || themes.length === 0) continue;
      for (const theme of themes) out.push({ ...row, sector: theme });
    }
    return out;
  });
  // The builder resolves the selected metric from this list: it must carry every
  // dropdown option, not just the five legacy size metrics, or a Valuation pick
  // silently falls back to the first metric's area.
  const metrics = createMemo(() => marketTreemapMetrics(props.currency));
  const metricOptions = createMemo(() => marketMetricOptions(props.currency));
  // One content signature shared by the flat and grouped option caches: the
  // poll hands back fresh row objects, but identical values must not rebuild.
  const stockSignature = createMemo(() => stocksSignature(stocks(), metrics()));
  // Layout does not depend on the chart box; only the label gate does. Keeping
  // them in separate memos stops a canvas resize (or the first size report)
  // from re-running the full three-thousand-tile layout and colour pass.
  // Poll ticks deliver a fresh rows array with identical content; the
  // builder's sort+passes over 3,602 rows must not re-run for that. Cache
  // the built option by a signature of exactly what the builder reads
  // (symbol/name/logoid + every metric value) plus metric/theme/currency.
  let layoutCache:
    | { key: string; option: ReturnType<typeof buildStockTreemapOption> }
    | undefined;
  const layout = createMemo(() => {
    const rowsNow = stocks();
    const metricList = metrics();
    const key = [metric(), colorScheme(), props.currency ?? "", stockSignature()].join("#");
    if (layoutCache && layoutCache.key === key) return layoutCache.option;
    const option = buildStockTreemapOption(
      rowsNow,
      metric(),
      metricList,
      colorScheme() === "dark",
      TREEMAP_STYLE,
      "metric",
      MARKET_TILE_MAX_SHARE,
    );
    layoutCache = { key, option };
    return option;
  });
  type TreemapOption = ReturnType<typeof layout>;
  let prevLayout: TreemapOption | undefined;
  let prevBuilt: TreemapOption | undefined;
  const built = createMemo<TreemapOption>(() => {
    const option = layout();
    if (option !== prevLayout) {
      prevLayout = option;
      prevBuilt = undefined;
    }
    // Re-apply to the last decorated tiles: suppressTinyFlatLabels' reuse guard
    // only sees an unchanged decision when its input already carries that
    // decision. Resizing a stable snapshot must not allocate a new option — the
    // canvas would recolour every tile and ECharts would re-lay out the map.
    const source = prevBuilt?.series[0].data ?? option.series[0].data;
    const data = suppressTinyFlatLabels(source, chartWidth(), chartHeight());
    if (prevBuilt && data === prevBuilt.series[0].data) return prevBuilt;
    const next =
      data === option.series[0].data
        ? option
        : { ...option, series: [{ ...option.series[0], data }] };
    prevBuilt = next;
    return next;
  });
  // The counter reads the builder's own output, not the filtered row list: a
  // row with no drawable area must not be reported as a tile on the map.
  const tileCount = createMemo(() => (built().series[0].data as unknown[]).length);

  // Grouped builder output. A plain lazy getter, NOT a memo: Solid memos
  // compute eagerly at creation, so a memo here would pay the sector builder
  // pass on every flat render. Keyed on the exact inputs the builder reads
  // (row-list and metric-list identities, metric, theme, canvas box) — the
  // same invalidation the old sector memo had via its tracked signals.
  let groupedCache:
    | { key: string; value: ReturnType<typeof buildSectorTreemapOption> }
    | undefined;
  const groupedBuilt = () => {
    const rowsNow = groupedRows();
    const metricList = metrics();
    const dark = colorScheme() === "dark";
    const width = groupedWidth();
    const height = groupedHeight();
    // Content signature, not row identity: a poll hands back fresh objects
    // with identical values and the sector builder must not re-run for them.
    // Mode and theme version are part of the key: the same rows group (and
    // duplicate) differently in theme mode.
    const key = [groupBy(), themeVersion(), metric(), dark, width ?? "", height ?? "", stockSignature()].join("#");
    if (groupedCache && groupedCache.key === key) return groupedCache.value;
    const value = buildSectorTreemapOption(
      rowsNow,
      metric(),
      metricList,
      dark,
      NESTED_TREEMAP_STYLE,
      { width, height },
    );
    groupedCache = { key, value };
    return value;
  };
  const groupedCountText = () =>
    groupBy() === "theme"
      ? [
          `${stocks().length - unthemedCount()} themed stocks · ${groupedBuilt().sectorCount} themes`,
          unthemedCount() > 0 ? `${unthemedCount()} without theme` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : `${groupedBuilt().stockCount} stocks · ${groupedBuilt().sectorCount} sectors`;

  const chooseMetric = (value: string | null) => {
    if (!isMarketSizeMetric(value)) return;
    setLocalMetric(value);
    props.onSizeByChange?.(value);
  };

  const chooseGroup = (value: string | null) => {
    if (value !== "none" && value !== "sector" && value !== "theme") return;
    // Leaving grouped mode closes its fullscreen overlay with the canvas.
    if (value === "none") setExpanded(false);
    setGroupBy(value);
  };

  const groupedCanvasProps = () => ({
    option: groupedBuilt().option,
    stocks: stocks() as HeatmapStock[],
    metric: metric(),
    metrics: metrics(),
    colorDomains: props.aggregates?.color_domains,
    chartWidth: groupedWidth(),
    chartHeight: groupedHeight(),
    onSymbolClick: props.onSymbolClick,
    onLegend: props.onLegend,
    logosEnabled: logosOn(),
    onSizeChange: (width: number, height: number) => {
      // One batch: the grouped builder is keyed on both dims, so two separate
      // writes would rebuild the whole option twice per settle.
      batch(() => {
        if (groupedWidth() !== width) setGroupedWidth(width);
        if (groupedHeight() !== height) setGroupedHeight(height);
      });
    },
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="market-map-view">
      {/* The row renders when this view owns any control in it: its Size by
          select on direct renders, or the Group by / Logos controls when the
          panel opts in via `showGroupControls` (the panel's pill owns Size
          by there, so no second size select mounts). The window desk panel
          opts into neither, so it gains no row and no behaviour change. */}
      <Show when={props.showSizeControl !== false || showGroupControls()}>
        <ToolbarRow
          gap={8}
          wrap={false}
          clip
          className="px-2 h-10 flex-shrink-0 border-b border-fin-border"
          data-testid="market-map-toolbar"
        >
          <Show when={props.showSizeControl !== false}>
            <Select
              size="xs"
              w={128}
              className="min-w-[128px]"
              value={metric()}
              onChange={chooseMetric}
              data={metricOptions()}
              aria-label="Size the map by"
              data-testid="market-map-metric"
            />
          </Show>
          <Show when={showGroupControls()}>
            <Checkbox
              size="xs"
              label="Sector"
              checked={groupBy() === "sector"}
              onChange={(checked) => chooseGroup(checked ? "sector" : "none")}
              data-testid="market-map-group"
            />
            <Checkbox
              size="xs"
              label="Theme"
              checked={groupBy() === "theme"}
              onChange={(checked) => chooseGroup(checked ? "theme" : "none")}
              data-testid="market-map-group-theme"
            />
            <Switch
              size="xs"
              label="Logos"
              checked={logosOn()}
              onChange={(checked) => setLogosOn(checked)}
              data-testid="market-map-logos"
            />
          </Show>
          <Box className="flex-1 min-w-0" />
          <Show when={grouped()}>
            <button
              type="button"
              aria-label="Expand sector treemap"
              title="Expand to fullscreen"
              onClick={() => setExpanded(true)}
              data-testid="market-map-grouped-expand"
              className="flex size-6 shrink-0 items-center justify-center rounded text-fin-text-muted hover:text-fin-text hover:bg-fin-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
            >
              <IconArrowsMaximize size={14} />
            </button>
          </Show>
          <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="market-map-count">
            {grouped() ? groupedCountText() : `${tileCount()} stocks`}
          </Text>
        </ToolbarRow>
      </Show>
      <Show when={!grouped()}>
        <MarketTreemapCanvas
          built={built()}
          stocks={stocks()}
          metric={metric()}
          colorMetric={colorMetric()}
          metrics={metrics()}
          onSymbolClick={props.onSymbolClick}
          onLegend={props.onLegend}
          colorDomains={props.aggregates?.color_domains}
          chartWidth={chartWidth()}
          chartHeight={chartHeight()}
          logosEnabled={logosOn()}
          onSizeChange={(width, height) => {
            // One batch: the label/logo gates read both dims, so a settle that
            // changes both must repaint once, not twice.
            batch(() => {
              if (chartWidth() !== width) setChartWidth(width);
              if (chartHeight() !== height) setChartHeight(height);
            });
          }}
        />
      </Show>
      {/* Function children keep groupedCanvasProps (and its builder pass)
          unevaluated while flat — an eager spread would rebuild the sector
          option on every flat render. */}
      <Show when={grouped() && !expanded()}>
        <Show
          when={groupBy() !== "theme" || themeMembership().size > 0}
          fallback={
            <Box
              className="flex-1 min-w-0 min-h-0 flex flex-col items-center justify-center gap-2 p-4 text-center"
              data-testid="market-map-theme-pending"
            >
              <Text span size="sm" c={palette.VIZ_MUTED}>
                {themeLoadFailed() ? "Themes could not be loaded." : "Loading themes…"}
              </Text>
              <Show when={themeLoadFailed()}>
                <Button
                  size="xs"
                  onClick={() => {
                    setThemeFailures((prev) => ({ ...prev, [themeMarket()]: false }));
                    setThemeRetry((n) => n + 1);
                  }}
                  data-testid="market-map-theme-retry"
                >
                  Retry
                </Button>
              </Show>
            </Box>
          }
        >
          {(_visible) => (
            <SectorTreemapCanvas
              {...groupedCanvasProps()}
              testId="market-map-grouped"
              emptyTestId="market-map-grouped-empty"
            />
          )}
        </Show>
      </Show>
      <Show when={grouped() && expanded()}>
        {(_visible) => (
        <Modal
          opened
          onClose={() => setExpanded(false)}
          fullScreen
          withCloseButton
          padding={0}
          title="Sector treemap"
          data-testid="market-map-grouped-fullscreen-modal"
        >
          <Box className="flex h-full min-h-0 flex-col">
            <ToolbarRow
              gap={8}
              wrap={false}
              clip
              className="px-2 h-10 flex-shrink-0 border-b border-fin-border"
              data-testid="market-map-grouped-fullscreen-toolbar"
            >
              <Show when={props.showSizeControl !== false}>
                <Text size="xs" c="dimmed">
                  Size by
                </Text>
                <Select
                  size="xs"
                  w={128}
                  className="min-w-[128px]"
                  value={metric()}
                  onChange={chooseMetric}
                  data={metricOptions()}
                  aria-label="Size the sector map by"
                  data-testid="market-map-grouped-fullscreen-metric"
                />
              </Show>
              <Box className="flex-1 min-w-0" />
              <Text size="xs" c="dimmed" className="whitespace-nowrap">
                {groupedCountText()}
              </Text>
            </ToolbarRow>
            <SectorTreemapCanvas
              {...groupedCanvasProps()}
              testId="market-map-grouped-full"
              emptyTestId="market-map-grouped-full-empty"
            />
          </Box>
        </Modal>
        )}
      </Show>
    </Box>
  );
}
