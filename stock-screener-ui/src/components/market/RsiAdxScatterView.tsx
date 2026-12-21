import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Box, Text, ToolbarRow, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_SCALE_PNL,
  VIZ_TEXT,
} from "@/ui/palette";
import { contrastRatio, parseColor } from "@/utils/contrast";
import { loadEcharts } from "@/utils/loadEcharts";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl } from "@/config/logos";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisToolbar } from "./vis/VisFrame";
import { formatSignedPct, pnlRampCss, robustScaleMax } from "./vis/visScale";

/**
 * Market → Vis "RSI × ADX": a D3-gallery *Scatterplot* rendered with ECharts.
 * RSI is the horizontal axis, ADX the vertical; area encodes √market cap and
 * hue encodes the day change on the VIZ_SCALE_PNL diverging ramp. Reference
 * lines at RSI 50/70 and ADX 20/25 split the field into weak/trending/overbought
 * quadrants. The 300-largest names are plotted so a full universe stays legible.
 * Every plotted valid logo draws as an overlay series above the circles
 * (see the RSI_ADX_LOGO_* tiering below) so the change hue underneath is
 * never lost.
 */

export const MAX_RSI_ADX_POINTS = 300;
export const RSI_ADX_FIXED_SIZE = 10;
/**
 * Logo overlay rule: EVERY plotted row with a valid logoid gets a logo
 * point at every width — no rank cap (the plotted set itself is already
 * capped at MAX_RSI_ADX_POINTS by selectRsiAdxRows). Density is managed
 * only by rank-tiered symbol sizes: ranks 1–40 draw 18px, 41–150 draw
 * 14px, 151+ draw 11px (below that a brand mark stops reading).
 */
export const RSI_ADX_LOGO_LARGE_LIMIT = 40;
export const RSI_ADX_LOGO_MID_LIMIT = 150;
export const RSI_ADX_LOGO_SIZE_LARGE = 18;
export const RSI_ADX_LOGO_SIZE_SMALL = 14;
export const RSI_ADX_LOGO_SIZE_MIN = 11;
/**
 * Narrow plots (<480px) keep every logo too, but at reduced tier sizes
 * (14/10/8px): the 390px All-NSE cluster at desktop sizes is fully paved,
 * while these tiers keep individual squares separated. Counts never change
 * with width — only the drawn size does.
 */
export const RSI_ADX_LOGO_SIZE_LARGE_NARROW = 14;
export const RSI_ADX_LOGO_SIZE_SMALL_NARROW = 10;
export const RSI_ADX_LOGO_SIZE_MIN_NARROW = 8;
const MIN_POINT_SIZE = 7;
const MAX_POINT_SIZE = 26;
/** Circles sit under the opaque logo overlay; a slight fade keeps both readable in the dense cluster. */
export const RSI_ADX_CIRCLE_OPACITY = 0.85;
export const RSI_ADX_SLIDER_HEIGHT = 18;
/** Grid bottom leaves room for axis labels/name above the x-slider. */
export const RSI_ADX_GRID_BOTTOM = 48;

export const RSI_ADX_THRESHOLDS = [
  "RSI 50 · weak",
  "RSI 70 · overbought",
  "ADX 20",
  "ADX 25 · trend",
] as const;

/** Threshold chips sit over the scatter on wide screens, so their ink is checked on the chip fill. */
export const RSI_ADX_MARK_LABEL_COLOR =
  contrastRatio(VIZ_MUTED, VIZ_PANEL) >= 4.5 ? VIZ_MUTED : VIZ_TEXT;

const finite = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

const capOf = (row: MarketRow): number => {
  const cap = row?.marketCapCr;
  return typeof cap === "number" && Number.isFinite(cap) && cap > 0 ? cap : 0;
};

const hasIndicators = (row: MarketRow): boolean =>
  typeof row?.symbol === "string" &&
  row.symbol.trim() !== "" &&
  typeof row?.rsi === "number" &&
  Number.isFinite(row.rsi) &&
  typeof row?.adx === "number" &&
  Number.isFinite(row.adx);

function lerpHex(from: string, to: string, t: number): string {
  const a = parseColor(from);
  const b = parseColor(to);
  const mix = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `#${[mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Signed change → the P&L ramp, zero pinned to its neutral midpoint. */
export function rsiAdxColor(change: number, extent: number): string {
  const span = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const t = clamp((finite(change) / span + 1) / 2, 0, 1);
  const scaled = t * (VIZ_SCALE_PNL.length - 1);
  const low = Math.floor(scaled);
  const high = Math.min(low + 1, VIZ_SCALE_PNL.length - 1);
  return lerpHex(VIZ_SCALE_PNL[low]!, VIZ_SCALE_PNL[high]!, scaled - low);
}

/** Area ∝ √market cap; a null/unusable cap gets a fixed marker instead of NaN. */
export function rsiAdxSize(cap: number | null | undefined, maxCap: number): number {
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) return RSI_ADX_FIXED_SIZE;
  const peak = Number.isFinite(maxCap) && maxCap > 0 ? maxCap : cap;
  return MIN_POINT_SIZE + (MAX_POINT_SIZE - MIN_POINT_SIZE) * Math.sqrt(clamp(cap / peak, 0, 1));
}

/**
 * Shared scales for the plotted rows: √cap radius peak and change-colour
 * extent, each robustly capped so one outlier cannot flatten the rest. No
 * domination returns the plain maxima, so normal data is unchanged.
 */
export function rsiAdxScales(rows: MarketRow[]): {
  sizePeak: number;
  extent: number;
  sizeCapped: boolean;
  extentCapped: boolean;
} {
  const eligible = (rows ?? []).filter(hasIndicators);
  const caps = eligible.map(capOf);
  const changes = eligible.map((row) => Math.abs(finite(row.change)));
  const maxCap = Math.max(0, ...caps);
  const rawExtent = Math.max(0.5, ...changes);
  const sizePeak = Math.max(0, robustScaleMax(caps) ?? 0);
  const extent = Math.max(0.5, robustScaleMax(changes) ?? 0);
  return { sizePeak, extent, sizeCapped: sizePeak < maxCap, extentCapped: extent < rawExtent };
}

/** Eligible rows (RSI + ADX present), largest caps first, capped for legibility. */
export function selectRsiAdxRows(rows: MarketRow[], limit = MAX_RSI_ADX_POINTS) {
  const eligible = (rows ?? []).filter(hasIndicators);
  const plotted = [...eligible]
    .sort(
      (a, b) =>
        capOf(b) - capOf(a) || String(a.symbol ?? "").localeCompare(String(b.symbol ?? "")),
    )
    .slice(0, limit);
  return { eligible, plotted };
}

/** Trending first: ADX desc, then |day change| desc, then symbol. */
export function sortRsiAdxByTrending(rows: MarketRow[]): MarketRow[] {
  return [...(rows ?? [])].sort(
    (a, b) =>
      finite(b?.adx) - finite(a?.adx) ||
      Math.abs(finite(b?.change)) - Math.abs(finite(a?.change)) ||
      String(a?.symbol ?? "").localeCompare(String(b?.symbol ?? "")),
  );
}

interface RsiAdxPoint {
  name: string;
  sym: string;
  symbol: string;
  logoid?: string | null;
  company: string;
  value: [number, number];
  rsi: number;
  adx: number;
  change: number | null;
  cap: number | null;
  symbolSize: number;
  itemStyle: { color: string };
}

const escapeHtml = (value: string): string =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => {
    const escaped: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return escaped[ch] ?? ch;
  });

/**
 * Absolute logo hrefs, resolved once per (origin, logoid). The builder used
 * to run `new URL(...)` for every logo point on every build — on the poll
 * path that is hundreds of throwaway URL parses per tick for the same
 * ~300 slugs. The cache is bounded by the universe's slug set.
 */
const logoHrefCache = new Map<string, string>();
const resolveLogoHref = (logoid: string): string => {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const key = `${origin}|${logoid}`;
  const cached = logoHrefCache.get(key);
  if (cached !== undefined) return cached;
  const href = origin ? new URL(logoUrl(logoid), origin).href : logoUrl(logoid);
  logoHrefCache.set(key, href);
  return href;
};

export const RSI_ADX_NARROW_WIDTH = 480;
/**
 * Narrow rail: 1px border + 4px top padding + 16px header + four 20px rows.
 * No bottom padding: it would expose a glyph-high sliver of the fifth row.
 */
export const RSI_ADX_NARROW_RAIL_PX = 101;

/**
 * Pure option builder so the axis data, threshold lines and click identity are testable.
 * Below 480px the threshold chips move out of the canvas: a chip over the plot
 * can hide a square, so the view renders them in a row outside the plot instead.
 */
export function buildRsiAdxOption(plotted: MarketRow[], narrow = false) {
  const eligible = (plotted ?? []).filter(hasIndicators);
  const { sizePeak, extent } = rsiAdxScales(eligible);
  // Series 1: every plotted row as a change-coloured circle. An image symbol
  // would discard that colour, so logos never replace a circle — they ride
  // in the overlay series below instead.
  const data: RsiAdxPoint[] = eligible.map((row) => {
    const change =
      typeof row.change === "number" && Number.isFinite(row.change) ? row.change : null;
    const cap = capOf(row) > 0 ? row.marketCapCr : null;
    return {
      name: row.symbol,
      sym: row.symbol,
      symbol: "circle",
      logoid: row.logoid ?? null,
      company:
        typeof row.name === "string" && row.name ? row.name : displaySymbol(row.symbol),
      value: [clamp(row.rsi!, 0, 100), clamp(row.adx!, 0, 100)],
      rsi: clamp(row.rsi!, 0, 100),
      adx: clamp(row.adx!, 0, 100),
      change,
      cap,
      symbolSize: rsiAdxSize(cap, sizePeak),
      itemStyle: { color: rsiAdxColor(change ?? 0, extent) },
    };
  });
  // Series 2 (overlay): a logo image for every plotted row with a valid
  // logoid, same datum shape as series 1 — at every width, narrow included.
  // Density is handled only by the rank size tiers, never by dropping rows.
  const logoSizeForRank = (index: number): number => {
    if (narrow) {
      if (index < RSI_ADX_LOGO_LARGE_LIMIT) return RSI_ADX_LOGO_SIZE_LARGE_NARROW;
      if (index < RSI_ADX_LOGO_MID_LIMIT) return RSI_ADX_LOGO_SIZE_SMALL_NARROW;
      return RSI_ADX_LOGO_SIZE_MIN_NARROW;
    }
    if (index < RSI_ADX_LOGO_LARGE_LIMIT) return RSI_ADX_LOGO_SIZE_LARGE;
    if (index < RSI_ADX_LOGO_MID_LIMIT) return RSI_ADX_LOGO_SIZE_SMALL;
    return RSI_ADX_LOGO_SIZE_MIN;
  };
  const logoData: RsiAdxPoint[] = eligible.flatMap((row, index) => {
    if (!hasLogo(row.logoid)) return [];
    const base = data[index]!;
    return [
      {
        ...base,
        symbol: "image://" + resolveLogoHref(row.logoid),
        symbolSize: logoSizeForRank(index),
      },
    ];
  });
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: !narrow,
    color: RSI_ADX_MARK_LABEL_COLOR,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4],
    borderRadius: 4,
  };
  return {
    backgroundColor: VIZ_BG,
    animation: false,
    // containLabel reserves room for ticks; the offsets leave the axis names
    // (nameGap below) inside the canvas and keep the plot off the card edge.
    // Bottom is deep enough that the x-slider below cannot cover axis labels.
    grid: { left: 16, right: 12, top: 24, bottom: RSI_ADX_GRID_BOTTOM, containLabel: true },
    // Built-in ECharts pan/zoom: wheel zooms, drag pans. animation:false above
    // keeps zoom instant on poll/option updates — no tween, no extra library.
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "inside",
        yAxisIndex: 0,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "slider",
        xAxisIndex: 0,
        height: RSI_ADX_SLIDER_HEIGHT,
        bottom: 6,
        showDetail: false,
        brushSelect: false,
        borderColor: VIZ_GRID,
        fillerColor: alpha(VIZ_MUTED, 0.15),
        handleStyle: { color: VIZ_MUTED, borderColor: VIZ_GRID },
        textStyle: { color: VIZ_MUTED, fontSize: typeSize("micro") },
      },
    ],
    toolbox: {
      right: 8,
      top: 2,
      itemSize: 14,
      itemGap: 6,
      feature: {
        restore: {
          title: "Reset view",
          iconStyle: { borderColor: VIZ_MUTED },
        },
      },
    },
    tooltip: {
      trigger: "item",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: RsiAdxPoint }) => {
        const point = params?.data;
        if (!point) return "";
        const logoImg = hasLogo(point.logoid)
          ? `<img src="${logoUrl(point.logoid as string)}" width="16" height="16" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:4px" />`
          : "";
        return (
          `${logoImg}<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>RSI ${Number.isFinite(point.rsi) ? point.rsi.toFixed(1) : "n/a"} · ADX ${Number.isFinite(point.adx) ? point.adx.toFixed(1) : "n/a"}` +
          `<br/>Change ${formatSignedPct(point.change)} · cap ${point.cap === null || !Number.isFinite(point.cap) ? "n/a" : `${point.cap.toLocaleString()} Cr`}`
        );
      },
    },
    xAxis: {
      type: "value",
      min: 0,
      max: 100,
      name: "RSI",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: axisLabel,
      axisLabel,
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      name: "ADX",
      nameLocation: "middle",
      nameGap: 18,
      nameTextStyle: axisLabel,
      // Tick labels end 28px left of the axis so a mid-height tick can never
      // strike through the rotated ADX name (nameGap 18 + glyph half-width).
      axisLabel: { ...axisLabel, margin: 28 },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    series: [
      {
        // Stable ids let poll updates merge-diff by series instead of
        // rebuilding the whole chart (see RsiAdxCanvas setOption).
        id: "rsi-adx-circles",
        type: "scatter",
        data,
        itemStyle: { opacity: RSI_ADX_CIRCLE_OPACITY },
        emphasis: { scale: 1.35, itemStyle: { opacity: 1 } },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: VIZ_GRID, type: "dashed" as const, width: 1 },
          label: markLabel,
          data: [
            {
              xAxis: 50,
              label: {
                formatter: RSI_ADX_THRESHOLDS[0],
                position: "insideEndTop" as const,
                // markLine rotates a vertical line's label unless forced flat.
                rotate: 0,
                align: "right" as const,
              },
            },
            {
              xAxis: 70,
              label: {
                formatter: RSI_ADX_THRESHOLDS[1],
                position: "insideEndTop" as const,
                rotate: 0,
                align: "left" as const,
              },
            },
            {
              yAxis: 20,
              label: { formatter: RSI_ADX_THRESHOLDS[2], position: "insideEndTop" as const },
            },
            {
              yAxis: 25,
              label: { formatter: RSI_ADX_THRESHOLDS[3], position: "insideEndTop" as const },
            },
          ],
        },
      },
      {
        // Logo overlay drawn above the circles (z): hovering a logo resolves
        // to this series' datum, so the shared item tooltip/click fires once
        // from whichever series is on top — no double trigger.
        id: "rsi-adx-logos",
        type: "scatter",
        data: logoData,
        z: 10,
        emphasis: { scale: 1.25 },
      },
    ],
  };
}

type ClickParams = { data?: RsiAdxPoint };

/** Owns the ECharts instance; the option builder stays pure for tests. */
function RsiAdxCanvas(props: {
  option: ReturnType<typeof buildRsiAdxOption>;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
  onChartReady?: (chart: any) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: ClickParams) => {
    const symbol = params?.data?.sym ?? params?.data?.name ?? params?.data?.symbol;
    if (typeof symbol === "string" && !symbol.startsWith("image://") && symbol !== "circle") {
      props.onSymbolClick?.(symbol);
    }
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0) props.onWidthChange?.(chartEl.clientWidth);
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(props.option);
      props.onChartReady?.(chart);
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          props.onWidthChange?.(rect.width);
          if (resizeFrame) return;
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
    const next = props.option;
    // Merge (not notMerge): stable series ids let ECharts diff the two
    // series instead of tearing down and rebuilding both on every poll,
    // and the user's dataZoom window survives poll ticks.
    chart?.setOption(next);
  });

  onCleanup(() => {
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    // Detach from the parent reset affordance before disposing, so a click
    // can never dispatch restore on a dead instance.
    props.onChartReady?.(null);
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex p-2" style={{ "min-height": "320px" }}>
      <div
        ref={(el) => (chartEl = el)}
        data-testid="rsi-adx-canvas"
        style={{ height: "100%", width: "100%" }}
      />
    </Box>
  );
}

export function RsiAdxScatterView(props: VisRenderProps & { embedded?: boolean; toolbarLeading?: JSX.Element }) {
  const [narrow, setNarrow] = createSignal(false);
  // Live chart instance handed up by RsiAdxCanvas; null before init / after dispose.
  let chartInstance: any = null;
  const resetView = () => {
    chartInstance?.dispatchAction?.({ type: "restore" });
  };
  const selection = createMemo(() => selectRsiAdxRows(props.rows ?? []));
  const trendingRows = createMemo(() => sortRsiAdxByTrending(selection().plotted));
  /** Same capped scales the option builder draws with, for the legend text. */
  const scales = createMemo(() => rsiAdxScales(selection().plotted));
  // Poll ticks arrive as fresh arrays/objects even when nothing changed.
  // Rebuild the (600-point) option only when a plotted value actually
  // differs; identical polls return the cached option reference, so the
  // canvas effect below does not re-run setOption at all.
  let optionCache: { signature: string; option: ReturnType<typeof buildRsiAdxOption> } | null =
    null;
  const option = createMemo(() => {
    const plotted = selection().plotted;
    const isNarrow = narrow();
    const signature =
      plotted
        .map(
          (row) =>
            `${row.symbol}|${row.name ?? ""}|${row.logoid ?? ""}|${row.rsi}|${row.adx}|${row.change}|${row.marketCapCr}`,
        )
        .join("\n") + `|${isNarrow ? "narrow" : "wide"}`;
    if (optionCache && optionCache.signature === signature) return optionCache.option;
    const built = buildRsiAdxOption(plotted, isNarrow);
    optionCache = { signature, option: built };
    return built;
  });
  const total = () => (props.rows ?? []).length;
  const countTitle = () =>
    `${selection().plotted.length} of ${total().toLocaleString()} eligible rows plotted (largest caps first)`;

  const body = (
    <>
      <VisToolbar testId="rsi-adx-toolbar">
        <Show when={props.embedded && props.toolbarLeading}>{props.toolbarLeading}</Show>
        <Show when={!props.embedded}>
          <Text span size="xs" fw={600} c={VIZ_TEXT}>
            RSI × ADX
          </Text>
        </Show>
        <Box className="flex-1 min-w-0" />
        <button
          type="button"
          data-testid="rsi-adx-zoom-reset"
          aria-label="Reset zoom"
          title="Reset view"
          onClick={resetView}
          className="flex-shrink-0 whitespace-nowrap rounded-fin px-1 py-0.5 text-ui-micro cursor-pointer hover:bg-fin-surface-alt/60 focus-visible:outline-none focus-visible:ring-1"
          style={{ color: VIZ_MUTED }}
        >
          Reset view
        </button>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="whitespace-nowrap"
          title={countTitle()}
          data-testid="rsi-adx-count"
        >
          {selection().plotted.length} / {total()}
        </Text>
      </VisToolbar>

      <Show
        when={selection().plotted.length > 0}
        fallback={<VisEmpty fill message="No RSI/ADX data in the current filter." testId="rsi-adx-empty" />}
      >
        <>
          <Show when={narrow()}>
            {/* At 390 the markLine chips would cover a plotted square, so the
                same four thresholds live outside the canvas instead. */}
            <ToolbarRow
              gap={8}
              wrap
              className="flex-shrink-0 border-b px-2 py-1"
              style={{ "border-color": VIZ_GRID }}
              data-testid="rsi-adx-thresholds"
            >
              <For each={RSI_ADX_THRESHOLDS}>
                {(label) => (
                  <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
                    {label}
                  </Text>
                )}
              </For>
            </ToolbarRow>
          </Show>
          <Box className="flex flex-1 min-w-0 min-h-0 flex-col min-[900px]:flex-row">
            <RsiAdxCanvas
              option={option()}
              onSymbolClick={props.onSymbolClick}
              onWidthChange={(width) => setNarrow(width <= RSI_ADX_NARROW_WIDTH)}
              onChartReady={(instance) => {
                chartInstance = instance;
              }}
            />
            {/* Squares are colour- and size-encoded, so identity needs a direct
                label. A compact ranked list beside the plot avoids the label
                collisions an in-canvas label pass would cause at 300 points. */}
            <Box
              className="rsi-adx-ranks flex-none max-h-[101px] overflow-y-auto border-t px-2 pt-1 pb-0 min-[900px]:w-48 min-[900px]:max-h-none min-[900px]:pb-1 min-[900px]:border-t-0 min-[900px]:border-l"
              style={{ "border-color": VIZ_GRID }}
              data-testid="rsi-adx-ranks"
            >
              <Text span size="xs" c={VIZ_MUTED} className="block font-mono tabular-nums leading-4">
                Trending first
              </Text>
              <For each={trendingRows()}>
                {(point, index) => (
                  <button
                    type="button"
                    className="flex w-full flex-row min-[900px]:flex-col items-baseline gap-1 min-[900px]:gap-0 rounded-fin px-1 py-0.5 leading-4 text-left cursor-pointer hover:bg-fin-surface-alt/60 focus-visible:outline-none focus-visible:ring-1"
                    title={`${displaySymbol(point.symbol)} · ${typeof point.name === "string" && point.name ? point.name : displaySymbol(point.symbol)} · RSI ${(point.rsi ?? 0).toFixed(1)} · ADX ${(point.adx ?? 0).toFixed(1)}`}
                    onClick={() => props.onSymbolClick?.(point.symbol)}
                    data-testid={`rsi-adx-rank-${index()}`}
                  >
                    <span className="flex min-w-0 items-baseline gap-1 leading-4 min-[900px]:w-full">
                      <Text span size="xs" fw={600} c={VIZ_MUTED} className="w-6 shrink-0 text-right font-mono tabular-nums leading-4">
                        {index() + 1}
                      </Text>
                      <Text span size="xs" fw={600} c={VIZ_TEXT} className="min-w-0 flex-1 truncate font-mono tabular-nums leading-4">
                        {displaySymbol(point.symbol)}
                      </Text>
                    </span>
                    <span className="leading-4 whitespace-nowrap pl-1 min-[900px]:pl-8">
                      <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap font-mono tabular-nums leading-4">RSI {(point.rsi ?? 0).toFixed(0)} · ADX {(point.adx ?? 0).toFixed(0)}</Text>
                    </span>
                  </button>
                )}
              </For>
            </Box>
          </Box>
        </>
      </Show>

      <ToolbarRow
        gap={8}
        className="min-h-8 flex-shrink-0 border-t px-2 py-1"
        style={{ "border-color": VIZ_GRID }}
        data-testid="rsi-adx-legend"
      >
        <Box
          className="h-2 w-24 flex-shrink-0 rounded-fin"
          style={{ background: pnlRampCss() }}
          data-testid="rsi-adx-scale"
        />
        <Text span size="xs" c={VIZ_MUTED} data-testid="rsi-adx-scale-note">
          loss ← change → gain{scales().extentCapped ? " (scale capped)" : ""}
        </Text>
        <Text span size="xs" c={VIZ_MUTED} data-testid="rsi-adx-size-note">
          area ∝ √market cap{scales().sizeCapped ? " (scale capped)" : ""}
        </Text>
      </ToolbarRow>
    </>
  );

  return props.embedded ? (
    <Box className="flex min-h-0 flex-1 flex-col" data-testid="rsi-adx-view">{body}</Box>
  ) : (
    <VisFrame testId="rsi-adx-view">{body}</VisFrame>
  );
}
