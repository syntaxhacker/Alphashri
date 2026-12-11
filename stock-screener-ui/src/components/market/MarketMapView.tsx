import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  type JSX,
} from "solid-js";
import { Box, Select, Text, ToolbarRow, useColorScheme, typeSize } from "@/ui";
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
  DEFAULT_MARKET_SIZE_METRIC,
  isMarketSizeMetric,
  marketColorDomain,
  marketColorRampCss,
  MARKET_COLOR_SCALE_NOTE,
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
} from "./marketTreemap";
import type { CurrencyCode } from "@/config/currency";
import type { MarketRow } from "@/types/marketScreener";
import { MarketSectorTreemap } from "./MarketSectorTreemap";
import { ThemeBoard } from "./ThemeBoard";
import { Range52View } from "./Range52View";
import { Sector52BreadthView } from "./Sector52BreadthView";
import { RsiAdxScatterView } from "./RsiAdxScatterView";
import { TrendAlignmentView } from "./TrendAlignmentView";
import { RelVolView } from "./RelVolView";
import { BarRaceView } from "./BarRaceView";
import { SectorPeriodView, SECTOR_PERIODS } from "./SectorPeriodView";
import { CorrelationMatrixView } from "./CorrelationMatrixView";
import { MarketFlowView } from "./MarketFlowView";
import { ConnectionsView } from "./ConnectionsView";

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
  { value: "sector", label: "Sector treemap" },
  { value: "themes", label: "Themes" },
  { value: "flow", label: "Money flow" },
  { value: "range52", label: "52W range" },
  { value: "sector52", label: "Sector 52W" },
  { value: "rsiadx", label: "RSI × ADX" },
  { value: "trend", label: "Trend alignment" },
  { value: "relvol", label: "Relative volume" },
  { value: "race", label: "Bar race" },
  { value: "sectorperiod", label: "Sector × period" },
  { value: "corrmatrix", label: "Correlation" },
  { value: "connections", label: "Connections" },
] as const;
export type VisMode = (typeof VIS_OPTIONS)[number]["value"];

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

/**
 * Viz ids are the stable registry values, never display labels. A missing or
 * unknown id (stale bookmark, hand-edited URL) falls back to the first option
 * so the Vis panel always has a renderer to mount.
 */
export function normalizeVis(raw: unknown): VisMode {
  return typeof raw === "string" && VIS_IDS.has(raw) ? (raw as VisMode) : DEFAULT_VIS_MODE;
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
  /** Panel status-bar legend slot (see `MarketMapViewProps.onLegend`). */
  onLegend?: (node: JSX.Element | null) => void;
  /**
   * Backend pre-gate aggregates, threaded to every renderer by the registry
   * spread: treemap reads `color_domains`, flow reads `sector_flow`. The
   * values are universe-level — they intentionally do not move with filters.
   */
  aggregates?: MarketSnapshotAggregates | null;
}

export const VIS_RENDERERS: Record<VisMode, (props: VisRenderProps) => JSX.Element> = {
  // One unified treemap surface (Direction A): both treemap entries mount
  // MarketSectorTreemap, differing only in the grouping it opens with —
  // Heatmap flat, Sector treemap nested under sector parents. The flat
  // MarketMapView component below remains for the window desk panel and
  // stories, which pass their own persisted metric explicitly.
  heatmap: (props) => <MarketSectorTreemap {...props} initialGroupBy="none" />,
  sector: (props) => <MarketSectorTreemap {...props} initialGroupBy="sector" />,
  themes: (props) => <ThemeBoard {...props} />,
  flow: (props) => <MarketFlowView {...props} />,
  range52: (props) => <Range52View {...props} />,
  sector52: (props) => <Sector52BreadthView {...props} />,
  rsiadx: (props) => <RsiAdxScatterView {...props} />,
  trend: (props) => <TrendAlignmentView {...props} />,
  relvol: (props) => <RelVolView {...props} />,
  race: (props) => <BarRaceView {...props} />,
  sectorperiod: (props) => <SectorPeriodView {...props} periods={SECTOR_PERIODS} />,
  corrmatrix: (props) => <CorrelationMatrixView {...props} />,
  connections: (props) => <ConnectionsView {...props} />,
};

const EMPTY: MarketRow[] = [];

/**
 * Top inset kept clear inside the treemap series so the panel's floating
 * view pill (UX plan §8.4) never covers the first tile row's labels. The
 * canvas rect stays full-height; only the tile drawable shrinks.
 */
export const TREEMAP_TOP_INSET_PX = 44;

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
}) {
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
  // logos ready and triggers no rebuild at all.
  let logoSignature = "";
  const scheduleLogos = () => {
    cancelIdle();
    const signature = props.stocks.map((s) => `${s.symbol}:${s.logoid ?? ""}`).join("|");
    if (signature === logoSignature && logosReady()) return;
    logoSignature = signature;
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
        value: ReturnType<typeof buildStockTreemapOption>;
      }
    | undefined;
  const option = createMemo(() => {
    const builtNow = props.built;
    const readyNow = logosReady();
    const infoNow = logoInfo();
    const gateNow = logoGateSignature(infoNow, readyNow, props.chartWidth, props.chartHeight);
    const domainNow = colorDomain();
    if (
      optionCache &&
      optionCache.built === builtNow &&
      optionCache.colorMetric === props.colorMetric &&
      optionCache.metric === props.metric &&
      optionCache.ready === readyNow &&
      optionCache.gate === gateNow &&
      optionCache.domainMin === domainNow.min &&
      optionCache.domainMax === domainNow.max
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
        color: palette.VIRIDIS_STOPS,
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
      if (!logosReady() || !url) return { ...base, value, label: { show: false } };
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
      // Updates snap instead of animating: per-frame treemap relayout during
      // a metric-switch animation was a chain of 50–150ms longtasks.
      // animationDurationUpdate:0 alone is not a snap — TreemapView still
      // reverts every tile to its old shape (0-area for entered nodes) and
      // animates with a zero-duration track: Animator keyframe percents are
      // time/maxTime = 0/0 NaN, which poisons shapes to NaN (logo-only blank
      // frames after a metric switch). animation:false takes the
      // renderFinally path, like the logo series below.
      animation: false,
      animationDurationUpdate: 0,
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
    const nextOption = { ...props.built, series };
    optionCache = {
      built: builtNow,
      colorMetric: props.colorMetric,
      metric: props.metric,
      ready: readyNow,
      gate: gateNow,
      domainMin: min,
      domainMax: max,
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
          }, 150);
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
  createEffect(() => {
    props.onLegend?.(legendNode());
  });
  onCleanup(() => props.onLegend?.(null));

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

export function MarketMapView(props: MarketMapViewProps) {
  const { colorScheme } = useColorScheme();
  const initialMetric: MarketSizeMetric = isMarketSizeMetric(props.sizeBy)
    ? props.sizeBy
    : DEFAULT_MARKET_SIZE_METRIC;
  const [localMetric, setLocalMetric] = createSignal<MarketSizeMetric>(initialMetric);
  const [chartWidth, setChartWidth] = createSignal<number | undefined>(undefined);
  const [chartHeight, setChartHeight] = createSignal<number | undefined>(undefined);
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
  // The builder resolves the selected metric from this list: it must carry every
  // dropdown option, not just the five legacy size metrics, or a Valuation pick
  // silently falls back to the first metric's area.
  const metrics = createMemo(() => marketTreemapMetrics(props.currency));
  const metricOptions = createMemo(() => marketMetricOptions(props.currency));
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
    const key = [
      metric(),
      colorScheme(),
      props.currency ?? "",
      rowsNow
        .map(
          (s) =>
            `${s.symbol}:${s.name}:${s.logoid ?? ""}:${metricList
              .map((m) => getRawMetricValue(s, m.value))
              .join(",")}`,
        )
        .join("|"),
    ].join("#");
    if (layoutCache && layoutCache.key === key) return layoutCache.option;
    const option = buildStockTreemapOption(
      rowsNow,
      metric(),
      metricList,
      colorScheme() === "dark",
      TREEMAP_STYLE,
      "metric",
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

  const chooseMetric = (value: string | null) => {
    if (!isMarketSizeMetric(value)) return;
    setLocalMetric(value);
    props.onSizeByChange?.(value);
  };

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="market-map-view">
      {/* With the panel's Size control the row would hold only the tile
          count — deleted; the count lives in the panel status bar now
          (UX plan §8.3). Direct renders keep the row with its own select. */}
      <Show when={props.showSizeControl !== false}>
        <ToolbarRow
          gap={8}
          wrap={false}
          clip
          className="px-2 h-10 flex-shrink-0 border-b border-fin-border"
          data-testid="market-map-toolbar"
        >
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
          <Box className="flex-1 min-w-0" />
          <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="market-map-count">
            {tileCount()} stocks
          </Text>
        </ToolbarRow>
      </Show>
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
        onSizeChange={(width, height) => {
          if (chartWidth() !== width) setChartWidth(width);
          if (chartHeight() !== height) setChartHeight(height);
        }}
      />
    </Box>
  );
}
