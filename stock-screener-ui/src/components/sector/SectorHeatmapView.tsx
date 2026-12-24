import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup } from "solid-js";
import type * as ECharts from "echarts";
import { Box, Text, useColorScheme, typeSize } from "@/ui";
import { useMediaQuery } from "@/ui/hooks";
import { pickTextColor } from "@/utils/contrast";
import { escapeHtml } from "@/utils/html";
import { loadEcharts } from "@/utils/loadEcharts";
import type { SectorItem } from "../../types/sector";
import type { HeatmapStock } from "../../api/heatmap";
import {
  SECTOR_STOCK_METRICS,
  buildStockTreemapOption,
  type StockTreemapStyle,
} from "../../components/heatmap/stockTreemap";
import {
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_TEXT,
  TRADING_GREEN,
  TRADING_RED,
  CREAM,
  BROWN_DARK,
  TEXT_ON_ACCENT,
  BG,
} from "../../config/colors";
import { formatSectorPercentage as formatPercentage } from "./sectorUtils";
import { useSectorScreenerNavigate } from "./SectorTable";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import {
  SECTOR_LIGHT_GREEN,
  SECTOR_LIGHT_RED,
  SECTOR_NEUTRAL,
  SECTOR_RED,
  SECTOR_STRONG_GREEN,
  SECTOR_STRONG_RED,
  VIZ_TEXT,
} from "@/ui/palette";

export type ViewMode = "sector" | "stock";

export interface SectorHeatmapViewProps {
  viewMode: ViewMode;
  sectors: SectorItem[];
  stocks: HeatmapStock[];
  metric: string;
  /** Stock-layer request state; the selector and the chart body share it. */
  loading?: boolean;
  error?: string | null;
  onSymbolClick?: (symbol: string) => void;
  onSectorClick?: (sector: string) => void;
  /**
   * Real sector filter (null = all sectors) when the owner controls it, as
   * SectorPage does. Omitted = uncontrolled: the view keeps its own filter
   * starting at all sectors, so other consumers keep today's behaviour.
   */
  sectorFilter?: string | null;
  onSectorFilterChange?: (sector: string | null) => void;
  /**
   * Parent-owned picker state. When provided, the parent (SectorPage) owns
   * the narrow entry/explicit-all transitions because this view remounts
   * when the page swaps its sparse stock panel; when omitted, the view
   * tracks those transitions itself.
   */
  sectorPickerOpen?: boolean;
}

/**
 * Narrow default sector: the sector with the most member stocks (earliest in
 * the list wins a tie), falling back to the first sector.
 */
export function sectorHeatmapDefaultSector(sectors: SectorItem[]): string | null {
  let best: SectorItem | null = null;
  for (const sector of sectors) {
    if (!sector?.sector) continue;
    if (!best || (sector.stock_count || 0) > (best.stock_count || 0)) best = sector;
  }
  return best?.sector ?? null;
}

/** Surface-specific look: sector page stock tiles. Shared data/tooltip live in stockTreemap.ts. */
const SECTOR_STOCK_TREEMAP_STYLE: StockTreemapStyle = {
  borderDark: BROWN_DARK,
  borderLight: CREAM,
  label: {
    fontSize: typeSize("micro"),
    fontWeight: 600,
    lineHeight: 13,
    textShadowColor: "rgba(0, 0, 0, 0.45)",
    textShadowBlur: 2,
  },
  changePositive: TRADING_GREEN,
  changeNegative: TRADING_RED,
};

/**
 * Stock-mode tile ink: CREAM misses AA on the ramp's mid green/red stops
 * (4.05 and 4.16:1), so the label picks white or the page black per fill.
 * Those anchors clear 4.5:1 at every interpolated stop while the fill keeps
 * direction. Sector mode does NOT use this — see SECTOR_HEATMAP_INK below.
 */
export function sectorTileTextColor(fill: string): string {
  return pickTextColor(fill, TEXT_ON_ACCENT, BG);
}

/**
 * Sector-mode fills are the exact muted SECTOR_* buckets (the same thresholds
 * as SectorHelpers' getSectorColor), and every tile uses ONE ink:
 * TEXT_ON_ACCENT clears 4.5:1 on each fill actually used (worst case
 * SECTOR_STRONG_RED at 4.74:1, measured with utils/contrast).
 *
 * SECTOR_GREEN is deliberately not a fill: white on it is 3.98:1, and no
 * single ink can clear AA on both SECTOR_GREEN (needs a dark ink) and the
 * dark stops (SECTOR_NEUTRAL needs a light ink) — minting the mild-positive
 * bucket with it would break the one-ink pairing. Positive intensity reads
 * through the light→strong green pair instead.
 */
export const SECTOR_HEATMAP_INK = TEXT_ON_ACCENT;

export const SECTOR_HEATMAP_FILLS = [
  SECTOR_STRONG_GREEN,
  SECTOR_LIGHT_GREEN,
  SECTOR_NEUTRAL,
  SECTOR_LIGHT_RED,
  SECTOR_RED,
  SECTOR_STRONG_RED,
] as const;

export function sectorHeatmapFill(avgChange: number): string {
  if (!Number.isFinite(avgChange)) return SECTOR_NEUTRAL;
  if (avgChange >= 2.5) return SECTOR_STRONG_GREEN;
  if (avgChange >= 0.25) return SECTOR_LIGHT_GREEN;
  if (avgChange <= -2.5) return SECTOR_STRONG_RED;
  if (avgChange <= -1.25) return SECTOR_RED;
  if (avgChange <= -0.25) return SECTOR_LIGHT_RED;
  return SECTOR_NEUTRAL;
}

type TileLabelData = {
  itemStyle?: { color?: string };
  label?: { color?: string };
};

/**
 * The shared stock builder uses a luminance heuristic that leaves CREAM on the
 * mid-green stops (~2.9:1). Re-derive every label from its own fill here so the
 * sector page's stock mode reaches the same AA floor as its sector mode.
 * Stock mode inks per fill; sector mode passes a constant ink so its labels
 * never flip between tiles.
 */
function withReadableTileInk<T extends { series: { data: TileLabelData[] }[] }>(
  option: T,
  inkForFill: (fill: string) => string,
): T {
  for (const tile of option.series[0]?.data ?? []) {
    const fill = tile.itemStyle?.color;
    if (typeof fill !== "string") continue;
    tile.label = { ...tile.label, color: inkForFill(fill) };
  }
  return option;
}

/**
 * A treemap tile is only as wide as its stock-count share, so the full NSE
 * sector name cannot survive on a phone. These are direct labels, not a
 * separate legend: the compact map fits the biggest tiles, and the full name
 * stays on the tile tooltip / aria description.
 */
const SECTOR_TILE_NAMES: Record<string, string> = {
  "Technology Services": "Technology",
  "Energy Minerals": "Energy",
  "Non-Energy Minerals": "Non-Energy",
  "Commercial Services": "Commercial",
  "Producer Manufacturing": "Manufacturing",
  "Finance": "Finance",
  "Health Technology": "Health Tech",
  "Industrial Services": "Industrial",
  "Utilities": "Utilities",
  "Distribution Services": "Distribution",
  "Process Industries": "Process",
  "Electronic Technology": "Electronics",
  "Health Services": "Health",
  "Consumer Durables": "Cons. Durables",
  "Communications": "Comms",
  "Consumer Non-Durables": "Cons. Non-Dur.",
  "Transportation": "Transport",
  "Retail Trade": "Retail",
  "Consumer Services": "Cons. Services",
  "Miscellaneous": "Miscellaneous",
};

const SECTOR_TILE_NAMES_COMPACT: Record<string, string> = {
  "Technology Services": "Tech",
  "Energy Minerals": "Energy",
  "Non-Energy Minerals": "Non-En.",
  "Commercial Services": "Comm.",
  "Producer Manufacturing": "Mfg.",
  "Finance": "Finance",
  "Health Technology": "HealthTech",
  "Health Services": "HealthSvcs",
  "Industrial Services": "Indust.",
  "Utilities": "Util.",
  "Distribution Services": "Distrib.",
  "Electronic Technology": "Elec.",
  "Consumer Durables": "Dur.",
  "Communications": "Comms",
  "Consumer Non-Durables": "NonDur",
  "Transportation": "Tran.",
  "Retail Trade": "Retail",
  "Consumer Services": "Cons.",
  "Miscellaneous": "Misc.",
  "Process Industries": "Proc.",
};

export function sectorTileName(name: string, compact: boolean): string {
  return (compact ? SECTOR_TILE_NAMES_COMPACT : SECTOR_TILE_NAMES)[name] ?? name;
}

/** Approximate advance of the 12px UI sans used by treemap labels. */
const TREEMAP_CHAR_PX = 7.6;
const TREEMAP_LABEL_PAD = 14;
const TREEMAP_LABEL_MIN_HEIGHT = 30;

/**
 * The treemap gives the label exactly the tile's content box. Two lines need
 * that box to be both wide enough for the longer line and tall enough for the
 * two 13px rows. Technology/Utilities tiles can be ~37px wide on a phone while
 * still being tall, which is how "Te..." / "Util. / 0...." survived a
 * stock-count-only gate. Decide from the real tile rect instead.
 */
export function treemapLabelFits(
  displayName: string,
  changeLabel: string,
  width: number,
  height: number,
): boolean {
  if (!displayName || width <= 0 || height <= 0) return false;
  const longest = Math.max(displayName.length, changeLabel.length);
  return width >= longest * TREEMAP_CHAR_PX + TREEMAP_LABEL_PAD &&
    height >= TREEMAP_LABEL_MIN_HEIGHT;
}

export function buildSectorTreemapOption(sectors: SectorItem[], isDark: boolean, compact = false) {
  // Tiny tiles get a colour and tooltip but no 2-character label ("Di", "H").
  // On a phone a 12-stock sector can still be a tall 110px tile (Technology),
  // so count is a better visibility floor than area share; squarify can make a
  // 5-stock tile wider than a 12-stock strip. The visible legend below the
  // treemap names every tile that is too small for a direct label.
  const showLabel = (sector: SectorItem): boolean =>
    compact
      ? (sector.stock_count || 0) >= 13 || sector.sector === "Technology Services"
      : (sector.stock_count || 0) >= 5;

  const data = sectors.map((s) => {
    const color = sectorHeatmapFill(s.avg_change);
    return {
      name: s.sector,
      displayName: sectorTileName(s.sector, compact),
      value: Math.max(s.stock_count, 1),
      avg_change: s.avg_change,
      stock_count: s.stock_count,
      advances: s.advances,
      declines: s.declines,
      avg_rsi: s.avg_rsi,
      avg_adx: s.avg_adx,
      top_movers: s.top_movers,
      labelBaseShow: showLabel(s),
      label: {
        color: SECTOR_HEATMAP_INK,
        show: showLabel(s),
        lineHeight: 13,
      },
      itemStyle: { color },
    };
  });

  // The canvas stays dark in both app themes; only the tile borders follow `isDark`.
  const tooltipBg = TOOLTIP_BG;
  const tooltipBorder = TOOLTIP_BORDER;
  const tooltipText = TOOLTIP_TEXT;

  return {
    tooltip: {
      trigger: "item" as const,
      confine: true,
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: { color: tooltipText },
      formatter: (params: { data?: Record<string, unknown> }) => {
        const d = params.data;
        if (!d) return "";
        const lines = [
          `<div style="font-weight:bold;font-size:${typeSize("label")}px">${escapeHtml(d.name)}</div>`,
          `<div style="margin-top:6px">`,
          `  <div>Avg Change: <b>${formatPercentage(Number(d.avg_change))}</b></div>`,
          `  <div>Stocks: <b>${d.stock_count}</b></div>`,
          `  <div>Advances: <b style="color:${TRADING_GREEN}">${d.advances}</b> / Declines: <b style="color:${TRADING_RED}">${d.declines}</b></div>`,
        ];
        if (d.avg_rsi != null && Number(d.avg_rsi) > 0) {
          lines.push(`  <div>Avg RSI: <b>${Number(d.avg_rsi).toFixed(1)}</b></div>`);
        }
        if (d.avg_adx != null && Number(d.avg_adx) > 0) {
          lines.push(`  <div>Avg ADX: <b>${Number(d.avg_adx).toFixed(1)}</b></div>`);
        }
        if (d.top_movers) {
          lines.push(`  <div style="margin-top:4px;font-size:${typeSize("micro")}px;opacity:0.8">Top: ${escapeHtml(d.top_movers)}</div>`);
        }
        lines.push(`</div>`);
        return lines.join("\n");
      },
    },
    series: [
      {
        type: "treemap",
        sort: false,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        roam: false,
        // ECharts defaults nodeClick to 'zoomToNode'; a click must select the
        // sector, not re-root the chart.
        nodeClick: false,
        squareRatio: 1,
        label: {
          show: true,
          formatter: (params: {
            name?: string;
            data?: { avg_change?: number; displayName?: string };
          }) =>
            `${params.data?.displayName ?? params.name ?? ""}\n${
              params.data?.avg_change != null
                ? formatPercentage(params.data.avg_change, 2)
                : ""
            }`,
          color: SECTOR_HEATMAP_INK,
          fontSize: typeSize("micro"),
          fontWeight: 600,
          lineHeight: 13,
          textShadowColor: "rgba(0, 0, 0, 0.45)",
          textShadowBlur: 2,
        },
        breadcrumb: { show: false },
        itemStyle: {
          borderColor: isDark ? BROWN_DARK : CREAM,
          borderWidth: 1,
          gapWidth: 0,
        },
        levels: [
          {
            itemStyle: {
              borderColor: isDark ? BROWN_DARK : CREAM,
              borderWidth: 0,
              gapWidth: 0,
            },
          },
          {
            itemStyle: { borderColorSaturation: 0.6, gapWidth: 0, borderWidth: 1 },
          },
        ],
        data,
      },
    ],
  };
}

interface TreemapNodeLike {
  getModel?: () => { get?: (key: string) => unknown } | undefined;
  getLayout?: () => { width?: number; height?: number } | undefined;
}

interface SectorTreemapDatum {
  name?: string;
  displayName?: string;
  avg_change?: number;
  metricValue?: string;
  labelBaseShow?: boolean;
  label?: { show?: boolean; color?: string; lineHeight?: number };
}

function treemapRects(chart: unknown): Map<string, { width: number; height: number }> {
  const rects = new Map<string, { width: number; height: number }>();
  try {
    const model = (chart as { getModel?: () => { getSeriesByIndex?: (index: number) => { getData?: () => { tree?: { root?: { children?: TreemapNodeLike[] } } } } } }).getModel?.();
    const nodes = model?.getSeriesByIndex?.(0)?.getData?.()?.tree?.root?.children ?? [];
    for (const node of nodes) {
      const name = node.getModel?.()?.get?.("name");
      const layout = node.getLayout?.();
      if (typeof name !== "string" || !layout) continue;
      if (typeof layout.width === "number" && typeof layout.height === "number") {
        rects.set(name, { width: layout.width, height: layout.height });
      }
    }
  } catch {
    // A test double or an ECharts upgrade can omit the layout model; the
    // conservative count gate remains a safe fallback.
  }
  return rects;
}

/** Merge fit results back; `includeOverlay` also re-sends the logo series. */
function mergeFitData(chart: unknown, option: unknown, includeOverlay: boolean): void {
  const series = (option as { series?: Array<{ data?: unknown }> }).series ?? [];
  const patch =
    includeOverlay && series.length > 1
      ? { series: [{ data: series[0]?.data }, { data: series[1]?.data }] }
      : { series: [{ data: series[0]?.data }] };
  (chart as { setOption?: (option: unknown, opts?: unknown) => void }).setOption?.(patch, {
    lazyUpdate: false,
  });
}

/**
 * ECharts sizes a treemap label to its tile's content box and then truncates
 * with an ellipsis. Re-check the real rects after layout and suppress labels
 * that cannot carry both lines; the legend names every sector anyway.
 *
 * Mutates the option's data in place and reports whether anything changed;
 * the caller decides how to merge the result back.
 */
function fitTreemapLabelData(chart: unknown, option: unknown): boolean {
  const allSeries = (option as { series?: Array<{ type?: string; data?: SectorTreemapDatum[] }> })
    .series;
  const series = allSeries?.[0];
  if (!series || series.type !== "treemap" || !Array.isArray(series.data)) return false;
  const rects = treemapRects(chart);
  if (rects.size === 0) return false;
  // Stock mode has no labelBaseShow: its labels are the symbol + metricValue
  // lines. Key them off the same overlay decision fitStockLogoVisibility
  // applies, so a Tier 2 centred badge never sits on the centred text, while
  // a Tier 1 tile (or a tile with no badge) keeps its two lines when they fit.
  const overlayByName = new Map<string, { logoSize?: unknown; logoBaseShow?: boolean }>();
  for (const datum of allSeries?.[1]?.data ?? []) {
    if (typeof datum?.name === "string") {
      overlayByName.set(datum.name, datum as { logoSize?: unknown; logoBaseShow?: boolean });
    }
  }
  let changed = false;
  for (const item of series.data) {
    const rect = item.name ? rects.get(item.name) : undefined;
    if (!rect) continue;
    let show: boolean;
    if (typeof item.labelBaseShow === "boolean") {
      const changeLabel =
        item.avg_change != null ? formatPercentage(item.avg_change, 2) : "";
      show =
        item.labelBaseShow &&
        treemapLabelFits(String(item.displayName ?? item.name ?? ""), changeLabel, rect.width, rect.height);
    } else {
      const fits = treemapLabelFits(
        String(item.name ?? ""),
        String(item.metricValue ?? ""),
        rect.width,
        rect.height,
      );
      const overlay = item.name ? overlayByName.get(item.name) : undefined;
      const baseSize = Number(overlay?.logoSize);
      const placement =
        overlay?.logoBaseShow && Number.isFinite(baseSize) && baseSize > 0
          ? stockTileLogoPlacement(baseSize, rect.width, rect.height)
          : null;
      show = fits && placement?.tier !== 2;
    }
    if (item.label?.show !== show) {
      item.label = { ...item.label, show };
      changed = true;
    }
  }
  return changed;
}

export function fitTreemapLabelVisibility(chart: unknown, option: unknown): boolean {
  const changed = fitTreemapLabelData(chart, option);
  if (changed) mergeFitData(chart, option, false);
  return changed;
}

const STOCK_LOGO_MIN_PX = 16;
const STOCK_LOGO_MAX_PX = 36;
// Below this sqrt(value/max) even the unclamped badge would fall under the
// 16px floor; inflating it to the floor would pin a badge on a tile that
// cannot carry it, so the tile gets no logo instead (the same "labels that
// cannot fit get hidden" philosophy as treemapLabelFits).
const STOCK_LOGO_MIN_SQRT_RATIO = STOCK_LOGO_MIN_PX / STOCK_LOGO_MAX_PX;

/**
 * Adaptive tile-badge size: sqrt of the tile's area share, clamped to
 * 16..36px, or null when the tile is too small relative to the largest tile.
 * Sector stock tiles are uniform-area, so in-sector this resolves to the
 * 36px ceiling for every tile and the post-layout rect gate below decides
 * which real rects can carry it; the value gate bites as soon as a caller
 * sizes tiles by value.
 */
export function stockTileLogoSize(value: unknown, maxValue: number): number | null {
  const v = Number(value);
  if (!Number.isFinite(v) || !Number.isFinite(maxValue) || v <= 0 || maxValue <= 0) return null;
  const ratio = Math.sqrt(Math.min(v / maxValue, 1));
  if (ratio < STOCK_LOGO_MIN_SQRT_RATIO) return null;
  return Math.min(STOCK_LOGO_MAX_PX, Math.max(STOCK_LOGO_MIN_PX, Math.round(STOCK_LOGO_MAX_PX * ratio)));
}

// Tier 1 stacks the badge at insideTop (4px padding, matching the overlay)
// over two centred 13px label lines. The text block is centred, so its top
// edge is (height-26)/2 — the badge fits above it (plus a 4px gap) only when
// height >= 2*(4+size+4)+26 = 2*size+42. Summing badge+text+padding instead
// put a 36px badge on the text of every tile under 114px tall.
const STOCK_LOGO_TOP_PAD_PX = 4;
const STOCK_LOGO_TEXT_GAP_PX = 4;
const STOCK_LOGO_TEXT_HEIGHT_PX = 26;

export function stockTileLogoFits(size: number, width: number, height: number): boolean {
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(width) || !Number.isFinite(height)) {
    return false;
  }
  const minHeight =
    2 * (STOCK_LOGO_TOP_PAD_PX + size + STOCK_LOGO_TEXT_GAP_PX) + STOCK_LOGO_TEXT_HEIGHT_PX;
  return width >= size + 8 && height >= minHeight;
}

// Tier 2 (logo-only) band: a tile that cannot carry badge + label lines but
// can carry a lone centred badge. 18px caps the badge on the ~28px uniform
// sector tiles (5px breathing room each side, tooltip/avatar scale, and the
// tile colour still reads around it); 14px is the smallest legible brand
// mark — below that the initials-placeholder and most letterform logos turn
// into specks, so the tile honestly shows nothing. The 6px inset is 3px per
// side at the unclamped size.
const STOCK_LOGO_TIER2_MIN_PX = 14;
const STOCK_LOGO_TIER2_MAX_PX = 18;
const STOCK_LOGO_TIER2_INSET_PX = 6;

export function stockTileLogoTier2Size(width: number, height: number): number | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const side = Math.min(width, height);
  const size = Math.min(
    STOCK_LOGO_TIER2_MAX_PX,
    Math.max(STOCK_LOGO_TIER2_MIN_PX, Math.round(side - STOCK_LOGO_TIER2_INSET_PX)),
  );
  return side >= size + 4 ? size : null;
}

export type StockTileLogoPlacement =
  | { tier: 1; size: number; position: "insideTop" }
  | { tier: 2; size: number; position: "inside" };

/**
 * Badge placement for a real rect. Tier 1 keeps the badge above the centred
 * label lines, shrinking toward the 16px floor when the rect cannot carry
 * the full size (the market twin's fit-shrink); only when even 16px cannot
 * stack over the text does it fall through. Tier 2 discards the label lines
 * (fitTreemapLabelVisibility hides text on Tier 2 tiles, so a centred badge
 * collides with nothing) and keys purely off rect size; the value-derived
 * size remains a ceiling so a small-value tile is never inflated either.
 */
export function stockTileLogoPlacement(
  baseSize: number,
  width: number,
  height: number,
): StockTileLogoPlacement | null {
  if (!Number.isFinite(baseSize) || baseSize <= 0) return null;
  if (stockTileLogoFits(baseSize, width, height)) {
    return { tier: 1, size: baseSize, position: "insideTop" };
  }
  const fitByHeight = Math.floor(
    (height - STOCK_LOGO_TEXT_HEIGHT_PX) / 2 - STOCK_LOGO_TOP_PAD_PX - STOCK_LOGO_TEXT_GAP_PX,
  );
  const shrunk = Math.min(baseSize, fitByHeight, Math.floor(width) - 8);
  if (shrunk >= STOCK_LOGO_MIN_PX) {
    return { tier: 1, size: shrunk, position: "insideTop" };
  }
  const tier2 = stockTileLogoTier2Size(width, height);
  if (tier2 == null) return null;
  const size = Math.min(tier2, baseSize);
  if (size < STOCK_LOGO_TIER2_MIN_PX) return null;
  return { tier: 2, size, position: "inside" };
}

type StockLogoLabel = {
  show?: boolean;
  position?: string;
  rich?: {
    logo?: { width?: number; height?: number; [key: string]: unknown };
    badge?: {
      width?: number;
      height?: number;
      fontSize?: number;
      fontWeight?: number;
      color?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

type StockLogoDatum = {
  name?: unknown;
  value?: unknown;
  logoid?: unknown;
  logoUrl?: unknown;
  logoBaseShow?: boolean;
  logoSize?: number;
  label?: StockLogoLabel;
  [key: string]: unknown;
};

function stockTileValue(datum: StockLogoDatum): number {
  const raw = Array.isArray(datum.value) ? datum.value[0] : datum.value;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Image badges exist for rows with a valid stored logoid (or the builder's
 * derived `logoUrl` for one). HeatmapStock carries no logoid (see
 * api/heatmap.ts), so plain-symbol tiles resolve through the symbol
 * endpoint instead (stored symbol->logoid mapping populated by
 * scripts/sync_stock_logos.py; unmapped symbols get the endpoint's own
 * initials placeholder). Symbols outside the endpoint slug shape (`&`,
 * `_`, spaces — and sector parent tiles) keep the local text initials.
 */
function stockTileLogoImageUrl(datum: StockLogoDatum): string | null {
  if (typeof datum.logoUrl === "string" && datum.logoUrl.trim() !== "") return datum.logoUrl;
  if (hasLogo(datum.logoid)) return logoUrl(datum.logoid);
  const name = typeof datum.name === "string" ? datum.name.trim() : "";
  if (name && datum.sectorParent !== true && /^[A-Za-z0-9-]+$/.test(name)) {
    return symbolLogoUrl(name);
  }
  return null;
}

/** First two letters of the symbol (SymbolAvatar's initials rule); "" when none. */
export function stockTileInitials(symbol: unknown): string {
  const raw = typeof symbol === "string" ? symbol : "";
  const letters = raw.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (letters) return letters.slice(0, 2);
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 2);
}

function stockTileBadgeFontSize(size: number): number {
  return Math.max(1, Math.round(size * 0.55));
}

/**
 * Initials ink sits directly on the tile fill, so it takes the same
 * AA-checked ink as the tile text (sectorTileTextColor clears 4.5:1 at
 * every stop of the ramp). VIZ_TEXT is only the no-fill fallback.
 */
function stockTileBadgeInk(datum: StockLogoDatum): string {
  const fill = (datum.itemStyle as { color?: unknown } | undefined)?.color;
  return typeof fill === "string" && fill.trim() !== "" ? sectorTileTextColor(fill) : VIZ_TEXT;
}

/**
 * Silent transparent second treemap series carrying only the logo badges,
 * mirroring MarketMapView's logo overlay: identical data/order/values to the
 * main series so ECharts lays it out over the same rects, `insideTop` so the
 * badge is horizontally centred near the tile top. Implemented here (wrapping
 * the shared builder's option) rather than in stockTreemap.ts so the shared
 * builder's output — and the market heatmap built on it — stay unchanged.
 * Badges are emitted at Tier-1 size/position; fitStockLogoVisibility
 * downgrades tiles whose real rects are smaller (Tier 2 / hidden) after layout.
 */
export function buildStockLogoOverlaySeries(
  mainData: readonly StockLogoDatum[],
  logosReady: boolean,
) {
  const maxValue = mainData.reduce((max, datum) => Math.max(max, stockTileValue(datum)), 0);
  const data = mainData.map((datum) => {
    const { itemStyle: _itemStyle, label: _label, ...base } = datum;
    const size = logosReady ? stockTileLogoSize(stockTileValue(datum), maxValue) : null;
    const imageUrl = size != null ? stockTileLogoImageUrl(datum) : null;
    const initials = size != null && !imageUrl ? stockTileInitials(datum.name) : "";
    if (size == null || (!imageUrl && !initials)) {
      return { ...base, logoBaseShow: false, label: { show: false } };
    }
    if (imageUrl) {
      return {
        ...base,
        logoBaseShow: true,
        logoSize: size,
        label: {
          show: true,
          position: "insideTop",
          padding: 4,
          formatter: "{logo|}",
          rich: {
            logo: {
              backgroundColor: { image: imageUrl },
              width: size,
              height: size,
            },
          },
        },
      };
    }
    // No valid logoid: initials as rich text in the identical badge box —
    // same tier geometry, zero network requests.
    return {
      ...base,
      logoBaseShow: true,
      logoSize: size,
      label: {
        show: true,
        position: "insideTop",
        padding: 4,
        formatter: `{badge|${initials}}`,
        rich: {
          badge: {
            fontSize: stockTileBadgeFontSize(size),
            fontWeight: 600,
            color: stockTileBadgeInk(datum),
            width: size,
            height: size,
            align: "center",
            verticalAlign: "middle",
          },
        },
      },
    };
  });
  return {
    type: "treemap",
    sort: false,
    top: 0,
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
      {
        itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 },
        color: ["transparent"],
        colorMappingBy: "index",
      },
      { itemStyle: { borderColor: "transparent", borderWidth: 0, gapWidth: 0 } },
    ],
    data,
  };
}

/**
 * Post-layout counterpart of fitTreemapLabelVisibility for the logo overlay:
 * sector stock tiles are uniform-area, so the value gate cannot tell a
 * 120px tile from a 30px one — the real rect (series 0's layout, identical
 * for series 1) can. Three tiers per tile, recomputed from the immutable
 * build-time decision (`logoBaseShow` + Tier-1 `logoSize`, never overwritten
 * here) so resize moves tiles between tiers in both directions: Tier 1 as
 * built, Tier 2 centred logo-only on tiles too small for badge + labels,
 * Tier 3 hidden. Without Tier 2 the all-sectors stock view (~500 uniform
 * ~28px tiles) rendered completely blank — no labels fit either.
 *
 * Mutates the option's data in place and reports whether anything changed;
 * the caller decides how to merge the result back.
 */
function fitStockLogoData(chart: unknown, option: unknown): boolean {
  const series = (option as { series?: Array<{ type?: string; data?: StockLogoDatum[] }> }).series;
  const logoSeries = series?.[1];
  if (!logoSeries || logoSeries.type !== "treemap" || !Array.isArray(logoSeries.data)) return false;
  const rects = treemapRects(chart);
  if (rects.size === 0) return false;
  let changed = false;
  for (const item of logoSeries.data) {
    const rect = typeof item.name === "string" ? rects.get(item.name) : undefined;
    if (!rect) continue;
    const baseSize = Number(item.logoSize);
    if (!Number.isFinite(baseSize) || baseSize <= 0) continue;
    const placement = item.logoBaseShow
      ? stockTileLogoPlacement(baseSize, rect.width, rect.height)
      : null;
    if (!placement) {
      if (item.label?.show !== false) {
        item.label = { ...item.label, show: false };
        changed = true;
      }
      continue;
    }
    const logo = item.label?.rich?.logo;
    const badge = item.label?.rich?.badge;
    const badgeFontSize = stockTileBadgeFontSize(placement.size);
    const logoStale =
      logo != null && (logo.width !== placement.size || logo.height !== placement.size);
    const badgeStale =
      badge != null &&
      (badge.width !== placement.size ||
        badge.height !== placement.size ||
        badge.fontSize !== badgeFontSize);
    if (
      item.label?.show !== true ||
      item.label?.position !== placement.position ||
      logoStale ||
      badgeStale
    ) {
      item.label = {
        ...item.label,
        show: true,
        position: placement.position,
        rich: {
          ...item.label?.rich,
          ...(logo
            ? { logo: { ...logo, width: placement.size, height: placement.size } }
            : {}),
          ...(badge
            ? {
                badge: {
                  ...badge,
                  width: placement.size,
                  height: placement.size,
                  fontSize: badgeFontSize,
                },
              }
            : {}),
        },
      };
      changed = true;
    }
  }
  return changed;
}

export function fitStockLogoVisibility(chart: unknown, option: unknown): boolean {
  const changed = fitStockLogoData(chart, option);
  if (changed) mergeFitData(chart, option, true);
  return changed;
}

/**
 * One post-layout pass for both fits: label visibility and logo tiers are
 * derived from the same treemap rects, so their results merge back with a
 * single `setOption` instead of one merge per fit.
 */
function fitTreemapOverlays(chart: unknown, option: unknown): boolean {
  const labelsChanged = fitTreemapLabelData(chart, option);
  const logosChanged = fitStockLogoData(chart, option);
  if (!labelsChanged && !logosChanged) return false;
  mergeFitData(chart, option, true);
  return true;
}

export function SectorHeatmapView(props: SectorHeatmapViewProps) {
  const navigateSector = useSectorScreenerNavigate();
  const { isDark } = useColorScheme();
  const compact = useMediaQuery("(max-width: 900px)", undefined, { noSsr: true });
  const descriptionId = `sector-heatmap-description-${createUniqueId()}`;

  // Decodable narrow default: an all-sectors stock mosaic at phone width is
  // ~14px tiles whose badges the legibility gate correctly hides, leaving
  // colour alone. Entering Stocks on a narrow screen therefore lands on one
  // sector (the real filter, so the header select stays honest), and an
  // explicit "All sectors" choice on narrow opens a sector picker instead
  // of the mosaic. The all-sectors mosaic remains the desktop behaviour.
  const [innerSectorFilter, setInnerSectorFilter] = createSignal<string | null>(null);
  const rawSectorFilter = createMemo(() =>
    props.sectorFilter === undefined ? innerSectorFilter() : props.sectorFilter,
  );
  const applySectorFilter = (sector: string | null) => {
    if (props.sectorFilter === undefined) setInnerSectorFilter(sector);
    else props.onSectorFilterChange?.(sector);
  };
  const [explicitAllSector, setExplicitAllSector] = createSignal(false);
  let explicitAllFlag = false;
  const setExplicitAll = (value: boolean) => {
    explicitAllFlag = value;
    setExplicitAllSector(value);
  };
  const defaultSector = createMemo(() => sectorHeatmapDefaultSector(props.sectors));
  const narrowStockMode = createMemo(() => compact() && props.viewMode === "stock");
  const pickerOpen = createMemo(() =>
    props.sectorPickerOpen === undefined ? explicitAllSector() : props.sectorPickerOpen,
  );
  const showSectorPicker = createMemo(
    () =>
      narrowStockMode() &&
      rawSectorFilter() == null &&
      (pickerOpen() || props.sectors.length === 0),
  );
  const effectiveStockSector = createMemo<string | null>(() => {
    const filter = rawSectorFilter();
    if (filter != null) return filter;
    if (narrowStockMode() && !pickerOpen()) return defaultSector();
    return null;
  });
  const visibleStocks = createMemo<HeatmapStock[]>(() => {
    const sector = effectiveStockSector();
    if (!sector) return props.stocks;
    const filtered = props.stocks.filter((stock) => stock.sector === sector);
    // The owner's fetch is authoritative: in the sector page it already
    // returns only this sector's stocks, and other consumers' stocks may
    // carry no sector taxonomy at all. Filtering to nothing then would
    // blank a surface the gate was never meant for, so keep the payload.
    return filtered.length > 0 ? filtered : props.stocks;
  });

  // Entry transitions only: entering narrow stock mode (mount, Stocks
  // toggle, or shrinking into narrow) applies the default sector once; an
  // explicit all-sectors choice while already narrow-stock opens the
  // picker and is not overridden until the next entry transition.
  let prevNarrowStockMode: boolean | undefined;
  let prevSectorFilter: string | null | undefined;
  let entryDefaultPending = false;
  createEffect(() => {
    const narrowStock = compact() && props.viewMode === "stock";
    const filter = rawSectorFilter();
    const fallback = defaultSector();
    // Parent-owned mode: transitions live above this view so they survive
    // the remounts its owner performs; instance state here would reset.
    if (props.sectorPickerOpen !== undefined) return;
    const entered = narrowStock && prevNarrowStockMode !== true;
    if (entered) {
      setExplicitAll(false);
      entryDefaultPending = filter == null;
    }
    if (prevNarrowStockMode === true && narrowStock && prevSectorFilter != null && filter == null) {
      setExplicitAll(true);
    }
    if (filter != null) {
      entryDefaultPending = false;
      if (explicitAllFlag) setExplicitAll(false);
    }
    if (!narrowStock) entryDefaultPending = false;
    prevNarrowStockMode = narrowStock;
    prevSectorFilter = filter;
    if (entryDefaultPending && narrowStock && filter == null && fallback) {
      entryDefaultPending = false;
      applySectorFilter(fallback);
    }
  });

  const isSectorMode = () => props.viewMode === "sector";
  const encodingCaption = () =>
    isSectorMode()
      ? "Size = number of stocks · Colour = average change (green positive, red negative)"
      : `Equal size for every stock · Colour = ${
          SECTOR_STOCK_METRICS.find((metric) => metric.value === props.metric)?.label ??
          props.metric
        }`;
  const chartLabel = () =>
    isSectorMode() ? "Sector performance heatmap" : "Stock performance heatmap";
  const stockState = createMemo<"loading" | "error" | "empty" | null>(() => {
    if (isSectorMode()) return null;
    if (props.loading) return "loading";
    if (props.error) return "error";
    if (visibleStocks().length === 0) return "empty";
    return null;
  });
  const stockStateMessage = createMemo(() => {
    switch (stockState()) {
      case "loading":
        return "Loading stock heatmap…";
      case "error":
        return "Stock heatmap unavailable. Keep the sector layer or retry the refresh.";
      case "empty":
        return "No stocks match this sector filter.";
      default:
        return "";
    }
  });
  const chartDescription = () => {
    if (isSectorMode()) {
      const count = props.sectors.length;
      return count
        ? `Sector heatmap for ${count} sector${count === 1 ? "" : "s"}: tile size shows the stock count and tile colour shows the average change. Green tiles are positive and red tiles are negative; the same values follow in a text table.`
        : "Sector heatmap with no sector data available.";
    }
    if (showSectorPicker()) {
      return "Pick a sector to see its stock tiles; showing every sector at once is too small to label on this screen.";
    }
    const count = visibleStocks().length;
    return count
      ? `Stock heatmap showing ${count} stock${count === 1 ? "" : "s"} coloured by ${props.metric}.`
      : "Stock heatmap with no stock data available.";
  };

  let chartEl: HTMLDivElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let appliedOption: ReturnType<typeof option> | undefined;
  let disposed = false;

  // Logo badges reveal on idle (requestIdleCallback, 400ms timeout fallback),
  // mirroring MarketMapView: this view re-renders on every poll and on every
  // period/metric switch, and loading hundreds of badge images in the same
  // frame as the layout thrashes both.
  const [logosReady, setLogosReady] = createSignal(false);
  let logoIdleHandle: number | undefined;
  let logoIdleTimer: number | undefined;
  const cancelLogoIdle = () => {
    if (typeof window === "undefined") return;
    const w = window as Window & { cancelIdleCallback?: (handle: number) => void };
    if (logoIdleHandle !== undefined && typeof w.cancelIdleCallback === "function") {
      w.cancelIdleCallback(logoIdleHandle);
    }
    logoIdleHandle = undefined;
    if (logoIdleTimer !== undefined) {
      window.clearTimeout(logoIdleTimer);
      logoIdleTimer = undefined;
    }
  };
  const scheduleLogos = () => {
    cancelLogoIdle();
    setLogosReady(false);
    const run = () => {
      logoIdleHandle = undefined;
      logoIdleTimer = undefined;
      if (!disposed) setLogosReady(true);
    };
    if (typeof window === "undefined") return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === "function") {
      logoIdleHandle = w.requestIdleCallback(run, { timeout: 400 });
    } else {
      logoIdleTimer = window.setTimeout(run, 400);
    }
  };
  createEffect(() => {
    void props.viewMode;
    void props.metric;
    void visibleStocks();
    scheduleLogos();
  });

  const option = createMemo(() => {
    const base = withReadableTileInk(
      props.viewMode === "sector"
        ? buildSectorTreemapOption(props.sectors, isDark(), compact())
        : buildStockTreemapOption(
            visibleStocks(),
            props.metric,
            SECTOR_STOCK_METRICS,
            isDark(),
            SECTOR_STOCK_TREEMAP_STYLE,
          ),
      props.viewMode === "sector" ? () => SECTOR_HEATMAP_INK : sectorTileTextColor,
    );
    if (props.viewMode === "stock" && base?.tooltip && typeof base.tooltip.formatter === "function") {
      const original = base.tooltip.formatter as (params: unknown) => string;
      base.tooltip.formatter = (params: unknown) => {
        const data = (params as { data?: { name?: unknown } })?.data;
        const name = typeof data?.name === "string" ? data.name : "";
        const logoHtml = name
          ? `<img src="${symbolLogoUrl(name)}" width="16" height="16" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:4px;border-radius:4px" alt="" />`
          : "";
        const out = original(params);
        return typeof out === "string" ? logoHtml + out : out;
      };
    }
    if (props.viewMode === "stock") {
      const series = base.series as Array<Record<string, unknown>>;
      const mainData = series[0]?.data;
      if (Array.isArray(mainData)) {
        series.push(
          buildStockLogoOverlaySeries(
            mainData as unknown as StockLogoDatum[],
            logosReady(),
          ) as unknown as Record<string, unknown>,
        );
      }
    }
    return base;
  });

  // The canvas itself cannot take focus. A compact, keyboard-operable symbol
  // rail exposes the same chart action; keep it bounded so a 500-row snapshot
  // does not mount 500 buttons on every poll.
  const railSymbols = createMemo(() => {
    if (props.viewMode !== "stock") return [];
    const seen = new Set<string>();
    return [...visibleStocks()]
      .sort((a, b) => Math.abs(b.change_pct ?? 0) - Math.abs(a.change_pct ?? 0))
      .map((stock) => stock.symbol)
      .filter((symbol) => {
        const key = String(symbol ?? "").trim().toUpperCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 40);
  });

  const activate = (symbol: string) => props.onSymbolClick?.(symbol);

  // Post-layout fits (label visibility + logo tiers) share one frame: both
  // read the same treemap rects and merge back together, so a burst of
  // applies or resize events costs at most one fit + one merge per frame.
  let fitFrame: number | undefined;
  let resizeFrame: number | undefined;

  const cancelFitFrame = () => {
    if (fitFrame !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(fitFrame);
    }
    fitFrame = undefined;
  };

  const runFitPass = () => {
    if (disposed || !chart || !appliedOption) return;
    fitTreemapOverlays(chart, appliedOption);
  };

  const scheduleFitPass = () => {
    if (typeof requestAnimationFrame !== "function") {
      runFitPass();
      return;
    }
    if (fitFrame !== undefined) return;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = undefined;
      runFitPass();
    });
  };

  async function applyOption(next: ReturnType<typeof option>) {
    const lib = await loadEcharts();
    if (disposed || !chartEl || !lib) return;
    // The picker swaps the chart node out of the tree; a chart bound to the
    // detached node would paint into nowhere when the tiles come back.
    const boundDom = (chart as unknown as { getDom?: () => unknown } | undefined)?.getDom?.();
    if (chart && boundDom && boundDom !== chartEl) {
      chart.dispose();
      chart = undefined;
    }
    if (!chart) {
      chart = lib.init(chartEl, null, { renderer: "canvas" }) as ECharts.ECharts;
      chart.on("click", (params: unknown) => {
        const p = params as { name?: string };
        if (!p?.name) return;
        if (props.viewMode === "stock") {
          if (props.onSymbolClick) activate(p.name);
        } else {
          (props.onSectorClick ?? navigateSector)?.(p.name);
        }
      });
    }
    chart.setOption(next as Record<string, unknown>, true);
    chart.resize();
    appliedOption = next;
    // Treemap nodes receive their final rects during the render step, not in
    // the setOption call itself. Measure on the next frame, then hide labels
    // and badges that cannot carry their lines.
    scheduleFitPass();
  }

  createEffect(() => {
    void applyOption(option());
  });

  createEffect(() => {
    const handleResize = () => {
      if (typeof requestAnimationFrame !== "function") {
        chart?.resize();
        cancelFitFrame();
        runFitPass();
        return;
      }
      // One pending frame per burst: every resize event before it fires
      // measures the same final size, so coalescing loses nothing.
      if (resizeFrame !== undefined) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = undefined;
        if (disposed || !chart) return;
        // A fit queued by the last apply measured the pre-resize rects; this
        // frame re-measures after resize, so it supersedes that one.
        cancelFitFrame();
        chart.resize();
        runFitPass();
      });
    };
    window.addEventListener("resize", handleResize);
    onCleanup(() => {
      window.removeEventListener("resize", handleResize);
      if (resizeFrame !== undefined && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(resizeFrame);
      }
      resizeFrame = undefined;
    });
  });

  onCleanup(() => {
    disposed = true;
    cancelFitFrame();
    cancelLogoIdle();
    chart?.dispose();
    chart = undefined;
  });

  return (
    <Box
      data-testid="sector-heatmap-view"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
      style={{ height: "100%" }}
    >
      <Show when={!showSectorPicker()}>
        <p
          data-testid="sector-heatmap-encoding"
          class="shrink-0 border-b border-fin-border px-2 py-1 text-ui-micro text-fin-text-muted"
        >
          {encodingCaption()}
        </p>
        <Show when={props.onSymbolClick && railSymbols().length > 0}>
          <Box
            data-testid="sector-heatmap-symbol-rail"
            role="group"
            aria-label="Stock tiles: choose a symbol to open its chart"
            tabIndex={0}
            className="flex w-full min-w-0 max-w-full shrink-0 items-center gap-1 overflow-x-auto border-b border-fin-border px-2 py-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
          >
            <Text c="dimmed" className="text-ui-micro whitespace-nowrap">Symbols</Text>
            <Text
              c="dimmed"
              aria-hidden="true"
              data-testid="sector-heatmap-symbol-rail-cue"
              className="shrink-0 text-ui-micro whitespace-nowrap lg:hidden"
            >
              Scroll sideways →
            </Text>
            <For each={railSymbols()}>
              {(symbol) => (
                <button
                  type="button"
                  data-testid={`sector-heatmap-symbol-${symbol}`}
                  aria-label={`Open ${symbol} chart`}
                  onClick={() => activate(symbol)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    // Native buttons also fire click on these keys; preventing
                    // the default keeps the dock from opening twice.
                    event.preventDefault();
                    activate(symbol);
                  }}
                  className="shrink-0 rounded-fin border border-fin-border bg-transparent px-1.5 py-0.5 text-ui-micro text-fin-text hover:text-fin-primary focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
                >
                  {symbol}
                </button>
              )}
            </For>
          </Box>
        </Show>
        <Box
          className="relative flex min-h-0 w-full flex-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
          data-testid="sector-heatmap-chart"
          role="img"
          aria-label={chartLabel()}
          aria-describedby={descriptionId}
          tabIndex={0}
        >
          <div
            ref={(el) => (chartEl = el)}
            class="h-full w-full"
            style={{ "min-width": 0 }}
            aria-hidden="true"
            data-testid="sector-heatmap-canvas"
          />
          <Show when={stockState()}>
            <div
              data-testid={`sector-heatmap-state-${stockState()}`}
              role={stockState() === "error" ? "alert" : "status"}
              class="absolute inset-0 z-10 flex items-center justify-center bg-fin-surface px-4 text-center text-ui-micro text-fin-text-muted"
            >
              {stockStateMessage()}
            </div>
          </Show>
        </Box>
      </Show>
      <Show when={showSectorPicker()}>
        <Box
          data-testid="sector-heatmap-sector-picker"
          role="group"
          aria-label="Pick a sector to show its stock tiles"
          tabIndex={0}
          className="flex min-h-0 w-full max-w-full flex-1 flex-col overflow-y-auto px-2 py-2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
        >
          <h2 class="text-ui-label font-semibold text-fin-text">Pick a sector</h2>
          <p class="mt-1 text-ui-micro text-fin-text-muted">
            Showing every stock at once is too small to label on this screen.
          </p>
          <Show
            when={props.sectors.length > 0}
            fallback={
              <p role="status" class="mt-2 text-ui-micro text-fin-text-muted" data-testid="sector-heatmap-sector-picker-empty">
                No sectors available yet.
              </p>
            }
          >
            <div class="mt-2 divide-y divide-fin-border" data-testid="sector-heatmap-sector-picker-list">
              <For each={props.sectors}>
                {(sector) => (
                  <button
                    type="button"
                    data-testid={`sector-heatmap-sector-picker-${sector.sector}`}
                    aria-label={`Show ${sector.sector} stocks`}
                    onClick={() => applySectorFilter(sector.sector)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      applySectorFilter(sector.sector);
                    }}
                    className="flex w-full min-w-0 items-center gap-2 px-1 py-1.5 text-left text-ui-micro text-fin-text hover:bg-fin-surface-alt focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
                  >
                    <span class="min-w-0 flex-1 truncate font-semibold">{sector.sector}</span>
                    <span class="shrink-0 tabular-nums text-fin-text-muted">
                      {sector.stock_count} stocks
                    </span>
                    <span
                      class={`shrink-0 font-mono tabular-nums ${
                        sector.avg_change >= 0 ? "text-fin-positive" : "text-fin-negative"
                      }`}
                    >
                      {formatPercentage(sector.avg_change)}
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Box>
      </Show>
      <p id={descriptionId} class="sr-only" data-testid="sector-heatmap-description">
        {chartDescription()}
      </p>
      <Show when={isSectorMode() && props.sectors.length > 0}>
        <div
          data-testid="sector-heatmap-legend"
          class="grid shrink-0 grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-2 gap-y-0.5 border-t border-fin-border px-2 py-1"
        >
          <For each={props.sectors}>
            {(sector) => (
              <div
                data-testid={`sector-heatmap-legend-${sector.sector}`}
                class="grid min-w-0 grid-cols-[6px_minmax(0,1fr)_52px] items-center gap-1 text-ui-micro"
                title={`${sector.sector} · ${formatPercentage(sector.avg_change)}`}
              >
                <span
                  aria-hidden="true"
                  class="inline-block size-[6px] shrink-0 rounded-full"
                  style={{
                    "background-color": sectorHeatmapFill(sector.avg_change),
                  }}
                />
                <span class="min-w-0 truncate text-fin-text-muted">
                  {sectorTileName(sector.sector, compact())}
                </span>
                <span class="shrink-0 text-right font-mono tabular-nums text-fin-text">
                  {formatPercentage(sector.avg_change)}
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={isSectorMode() && props.sectors.length > 0}>
        <table class="sr-only" data-testid="sector-heatmap-data">
          <caption>Sector heatmap data: average change and stock count by sector</caption>
          <thead>
            <tr>
              <th scope="col">Sector</th>
              <th scope="col">Average change</th>
              <th scope="col">Stocks</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.sectors}>
              {(sector) => (
                <tr data-testid="sector-heatmap-data-row">
                  <th scope="row">{sector.sector}</th>
                  <td>{formatPercentage(sector.avg_change)}</td>
                  <td>{sector.stock_count}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </Box>
  );
}

/** Kept for existing consumers: the sector page's stock treemap metric list. */
export { SECTOR_STOCK_METRICS as STOCK_METRICS };