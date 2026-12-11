import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Box, Modal, Select, Text, ToolbarRow, useColorScheme, typeSize } from "@/ui";
import { IconArrowsMaximize } from "@/ui/icons";
import * as palette from "@/ui/palette";
import {
  resolveStockMetric,
  safeFmt,
  type MetricConfig,
  type StockTreemapStyle,
} from "@/components/heatmap/stockTreemap";
import { getRawMetricValue } from "@/components/heatmap/heatmapUtils";
import { loadEcharts } from "@/utils/loadEcharts";
import type { HeatmapStock } from "@/api/heatmap";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import { displaySymbol } from "@/config/tvSymbols";
import {
  buildSectorTreemapOption,
  DEFAULT_MARKET_SIZE_METRIC,
  estimatedTileHeightPx,
  isMarketSizeMetric,
  marketColorDomain,
  marketColorRampCss,
  MARKET_COLOR_SCALE_NOTE,
  marketMetricOptions,
  marketTileColor,
  marketTileTextColor,
  marketTreemapMetrics,
  toTreemapRow,
  type MarketColorDomains,
  type MarketSizeMetric,
  type MarketTreemapRow,
  type SectorTreemapTile,
} from "./marketTreemap";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_FILL_CLASS } from "./vis/VisFrame";

/** Same leaf look as the flat market map: only the nesting is different. */
const NESTED_TREEMAP_STYLE: StockTreemapStyle = {
  borderDark: palette.SURFACE,
  borderLight: palette.CREAM,
  label: { fontSize: typeSize("micro"), fontWeight: "bold", lineHeight: 14 },
  colorSaturation: [0.35, 0.5],
  changePositive: palette.POSITIVE_COLOR,
  changeNegative: palette.NEGATIVE_COLOR,
};

type ClickParams = { data?: SectorTreemapTile };

/**
 * Badge caps mirror the flat map (`tileLogoSizePx` in MarketMapView): at most
 * 24 logo requests per canvas, sized 16–36px and hidden below a 0.35 side
 * ratio so a small tile never carries a speck. The nested map keeps its own
 * copy of the constants because MarketMapView imports this file — a value
 * import back would be a runtime cycle.
 */
export const SECTOR_TREEMAP_LOGO_MAX_TILES = 24;
export const SECTOR_TREEMAP_LOGO_TOP_PADDING_PX = 6;
const SECTOR_TREEMAP_LOGO_MIN_PX = 16;
const SECTOR_TREEMAP_LOGO_MAX_PX = 36;
const SECTOR_TREEMAP_LOGO_MIN_SIDE_RATIO = 0.35;
const SECTOR_TREEMAP_LOGO_TEXT_GAP_PX = 4;

/**
 * Logo size for one stock tile, or `null` to hide it. Same fit contract as
 * the flat map: the centred label's top edge is at (side − textHeight)/2, so
 * the badge must fit above it (minus padding + gap) without overlapping.
 */
export function sectorTileLogoSizePx(input: {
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
  if (sideRatio < SECTOR_TREEMAP_LOGO_MIN_SIDE_RATIO) return null;
  let size = Math.min(
    SECTOR_TREEMAP_LOGO_MAX_PX,
    Math.max(SECTOR_TREEMAP_LOGO_MIN_PX, Math.round(SECTOR_TREEMAP_LOGO_MAX_PX * sideRatio)),
  );
  if (totalArea != null && Number.isFinite(totalArea) && totalArea > 0) {
    const side = estimatedTileHeightPx(area, totalArea, widthPx, heightPx);
    const textHeightPx = mainLabelShown === false ? 0 : NESTED_TREEMAP_STYLE.label.lineHeight * 2;
    const availablePx = Math.floor(
      (side - textHeightPx) / 2 - SECTOR_TREEMAP_LOGO_TOP_PADDING_PX - SECTOR_TREEMAP_LOGO_TEXT_GAP_PX,
    );
    if (availablePx < SECTOR_TREEMAP_LOGO_MIN_PX) return null;
    size = Math.min(size, availablePx);
  }
  return size;
}

/**
 * Stored logo by logoid when present, else the symbol endpoint (which
 * resolves the stored symbol→logoid mapping). Exchange prefixes are stripped
 * first so `NASDAQ:AAPL` resolves as `AAPL`; symbols outside the endpoint
 * slug shape get no badge — the tile label still names the stock.
 */
function sectorTileLogoUrl(child: SectorTreemapTile): string | null {
  if (hasLogo(child.logoid)) return logoUrl(String(child.logoid));
  const symbol = displaySymbol(typeof child.name === "string" ? child.name : "");
  return symbol && /^[A-Za-z0-9-]+$/.test(symbol) ? symbolLogoUrl(symbol) : null;
}

// Mirrors MarketMapView's relVol size note; duplicated because MarketMapView
// imports this file — a value import back would be a runtime cycle.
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
 * Owns one ECharts instance. The shared builder owns tile area and order; this
 * canvas repaints stock children from the SELECTED metric, so label, size and
 * colour agree. Sector parents and the "Other (n)" rollup keep their neutral
 * fill. Uses the same helper as the flat map so both surfaces colour alike.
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
  testId: string;
  emptyTestId: string;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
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
  // rationale in MarketMapView's scheduleLogos).
  let logoSignature = "";
  const scheduleLogos = () => {
    cancelIdle();
    const signature = props.stocks
      .map((s) => `${s.symbol}:${(s as { logoid?: unknown }).logoid ?? ""}`)
      .join("|");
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
  createEffect(on(() => props.stocks, () => scheduleLogos(), { defer: false }));

  // No usable sector tiles means the canvas would be blank. Derive this from
  // the built option so rows filtered out by an unusable size metric count as
  // empty too, not just a literally empty `rows` array.
  const hasTiles = createMemo(() => (props.option.series[0].data ?? []).length > 0);

  const colorDomain = createMemo(() => marketColorDomain(props.stocks, props.metric, props.colorDomains));

  const coloredOption = createMemo(() => {
    const { min, max } = colorDomain();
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
    // then has to fit above that centred label (sectorTileLogoSizePx).
    const ready = logosReady();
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
        const url = sectorTileLogoUrl(child);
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
      .slice(0, SECTOR_TREEMAP_LOGO_MAX_TILES);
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
          const url = sectorTileLogoUrl(grandchild);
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
      .slice(0, SECTOR_TREEMAP_LOGO_MAX_TILES);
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
                      const size = sectorTileLogoSizePx({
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
                            padding: SECTOR_TREEMAP_LOGO_TOP_PADDING_PX,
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
          const size = sectorTileLogoSizePx({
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
              padding: SECTOR_TREEMAP_LOGO_TOP_PADDING_PX,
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
    return {
      ...props.option,
      series: [{ ...props.option.series[0], data }, logoSeries],
    };
  });

  const colorMetric = createMemo(() => resolveStockMetric(props.metrics, props.metric));
  const sizeMetric = createMemo(() => resolveStockMetric(props.metrics, props.metric));
  const isRelVolSize = createMemo(() => props.metric === "relative_volume");
  const sizeNoteText = createMemo(() =>
    isRelVolSize()
      ? relVolSizeNoteText(
          props.stocks
            .map((s) => getRawMetricValue(s, "relative_volume"))
            .filter((v): v is number => v !== null && Number.isFinite(v)),
        )
      : `size: ${sizeMetric().label}`,
  );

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
  // polls as the tail size changes — match any "Other (n)" or chunked
  // "Other k (n)" segment flexibly.
  const isOtherName = (name: unknown): boolean =>
    typeof name === "string" && /^Other(?:\s\d+)?\s*\(/.test(name);
  const nodeByPath = (seriesIndex: number, segments: string[]) => {
    let node = chart?.getModel?.()?.getSeriesByIndex?.(seriesIndex)?.getData?.()?.tree?.root;
    if (!node) return null;
    for (const segment of segments) {
      node = node?.children?.find(
        (child: { name?: unknown }) =>
          child?.name === segment || (isOtherName(segment) && isOtherName(child?.name)),
      );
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

  const handleClick = (params: ClickParams & { selfType?: string }) => {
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
          if (!rect || rect.width <= 0 || rect.height <= 0 || resizeFrame) return;
          props.onSizeChange?.(rect.width, rect.height);
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            chart?.resize();
          });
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
    chart?.setOption(next, { notMerge: true });
    if (drilled.length) restoreRoot(0, drilled);
    syncOverlayRoot();
  });

  onCleanup(() => {
    cancelIdle();
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid={props.testId}>
      <Show
        when={hasTiles()}
        fallback={
          <Box
            className={VIS_EMPTY_FILL_CLASS}
            data-testid={props.emptyTestId}
          >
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
      <Show when={hasTiles() && props.stocks.length > 0}>
        {/* Below sm the notes move into a compact two-line band inside the
            legend; at sm and up they sit inline. The numeric range and the
            scale semantics stay visible at both widths. */}
        <Box
          className="flex flex-wrap items-center gap-2 px-2 py-1 h-auto min-h-8 flex-shrink-0 border-t border-fin-border"
          title={`${sizeNoteText()} · ${MARKET_COLOR_SCALE_NOTE}${
            colorDomain().clampedLow || colorDomain().clampedHigh ? " · saturates past bounds" : ""
          }`}
          data-testid={`${props.testId}-legend`}
        >
          <Text size="xs" fw={600} data-testid={`${props.testId}-color-label`}>
            {colorMetric().label}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            className="hidden sm:inline"
            title={sizeNoteText()}
            data-testid={`${props.testId}-size-note`}
          >
            {sizeNoteText()}
          </Text>
          <Text
            size="xs"
            c="dimmed"
            className="hidden sm:inline"
            title={MARKET_COLOR_SCALE_NOTE}
            data-testid={`${props.testId}-color-direction`}
          >
            {MARKET_COLOR_SCALE_NOTE}
          </Text>
          <Box className="flex flex-wrap items-center gap-2" data-testid={`${props.testId}-color-range`}>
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
              data-testid={`${props.testId}-color-clamp-note`}
            >
              saturates past bounds
            </Text>
          </Show>
          <Box
            className="sm:hidden flex flex-wrap w-full h-auto gap-1"
            data-testid={`${props.testId}-narrow-notes`}
          >
            <Text
              size="xs"
              c="dimmed"
              className="w-full"
              data-testid={`${props.testId}-color-direction-narrow`}
            >
              {MARKET_COLOR_SCALE_NOTE}
            </Text>
            <Show when={colorDomain().clampedLow || colorDomain().clampedHigh}>
              <Text
                size="xs"
                c="dimmed"
                className="w-full"
                data-testid={`${props.testId}-color-clamp-note-narrow`}
              >
                saturates past bounds
              </Text>
            </Show>
          </Box>
        </Box>
      </Show>
    </Box>
  );
}

/** The Size by control is shared verbatim between the card and the fullscreen view. */
function SizeControl(props: {
  metric: MarketSizeMetric;
  options: ReturnType<typeof marketMetricOptions>;
  onChange: (metric: MarketSizeMetric) => void;
  testId: string;
}) {
  return (
    <Select
      size="xs"
      w={128}
      className="min-w-[128px]"
      value={props.metric}
      onChange={(value: string | null) => {
        if (isMarketSizeMetric(value)) props.onChange(value);
      }}
      data={props.options}
      aria-label="Size the sector map by"
      data-testid={props.testId}
    />
  );
}

/**
 * Second Vis: a nested sector → stocks treemap. Sector block area is the sum
 * of its stocks' sizes; each stock tile's label, size and colour all come from
 * the selected Size by metric, identical to the flat map.
 */
export function MarketSectorTreemap(props: VisRenderProps) {
  const { colorScheme } = useColorScheme();
  const initialMetric: MarketSizeMetric = isMarketSizeMetric(props.sizeBy)
    ? props.sizeBy
    : DEFAULT_MARKET_SIZE_METRIC;
  const [localMetric, setLocalMetric] = createSignal<MarketSizeMetric>(initialMetric);
  const [expanded, setExpanded] = createSignal(false);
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
  const stocks = createMemo<MarketTreemapRow[]>(() =>
    (props.rows ?? []).map((row) => toTreemapRow(row, props.currency)),
  );
  const metrics = createMemo(() => marketTreemapMetrics(props.currency));
  const metricOptions = createMemo(() => marketMetricOptions(props.currency));
  const built = createMemo(() =>
    buildSectorTreemapOption(
      stocks(),
      metric(),
      metrics(),
      colorScheme() === "dark",
      NESTED_TREEMAP_STYLE,
      { width: chartWidth(), height: chartHeight() },
    ),
  );

  const chooseMetric = (value: MarketSizeMetric) => {
    if (value === metric()) return;
    setLocalMetric(value);
    props.onSizeByChange?.(value);
  };

  const canvasProps = () => ({
    option: built().option,
    stocks: stocks() as HeatmapStock[],
    metric: metric(),
    metrics: metrics(),
    colorDomains: props.aggregates?.color_domains,
    chartWidth: chartWidth(),
    chartHeight: chartHeight(),
    onSymbolClick: props.onSymbolClick,
    onSizeChange: (width: number, height: number) => {
      setChartWidth(width);
      setChartHeight(height);
    },
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex flex-col" data-testid="market-sector-map-view">
      <ToolbarRow
        gap={8}
        wrap={false}
        clip
        className="px-2 h-10 flex-shrink-0 border-b border-fin-border"
        data-testid="market-sector-map-toolbar"
      >
        <Show when={props.showSizeControl !== false}>
          <Text size="xs" c="dimmed">
            Size by
          </Text>
          <SizeControl
            metric={metric()}
            options={metricOptions()}
            onChange={chooseMetric}
            testId="market-sector-map-metric"
          />
        </Show>
        <Box className="flex-1 min-w-0" />
        <Text size="xs" c="dimmed" className="whitespace-nowrap" data-testid="market-sector-map-count">
          {built().stockCount} stocks · {built().sectorCount} sectors
        </Text>
        <button
          type="button"
          aria-label="Expand sector treemap"
          title="Expand to fullscreen"
          onClick={() => setExpanded(true)}
          data-testid="market-sector-map-expand"
          className="flex size-6 shrink-0 items-center justify-center rounded text-fin-text-muted hover:text-fin-text hover:bg-fin-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
        >
          <IconArrowsMaximize size={14} />
        </button>
      </ToolbarRow>

      <Show when={!expanded()}>
        <SectorTreemapCanvas
          {...canvasProps()}
          testId="market-sector-map"
          emptyTestId="market-sector-map-empty"
        />
      </Show>

      <Show when={expanded()}>
        <Modal
          opened
          onClose={() => setExpanded(false)}
          fullScreen
          withCloseButton
          padding={0}
          title="Sector treemap"
          data-testid="market-sector-fullscreen-modal"
        >
          <Box className="flex h-full min-h-0 flex-col">
            <ToolbarRow
              gap={8}
              wrap={false}
              clip
              className="px-2 h-10 flex-shrink-0 border-b border-fin-border"
              data-testid="market-sector-fullscreen-toolbar"
            >
              <Show when={props.showSizeControl !== false}>
                <Text size="xs" c="dimmed">
                  Size by
                </Text>
                <SizeControl
                  metric={metric()}
                  options={metricOptions()}
                  onChange={chooseMetric}
                  testId="market-sector-fullscreen-metric"
                />
              </Show>
              <Box className="flex-1 min-w-0" />
              <Text size="xs" c="dimmed" className="whitespace-nowrap">
                {built().stockCount} stocks · {built().sectorCount} sectors
              </Text>
            </ToolbarRow>
            <SectorTreemapCanvas
              {...canvasProps()}
              testId="market-sector-map-full"
              emptyTestId="market-sector-map-full-empty"
            />
          </Box>
        </Modal>
      </Show>
    </Box>
  );
}
