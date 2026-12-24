import { typeSize } from "@/ui";
import { escapeHtml } from "@/utils/html";
import type { HeatmapStock } from "../../api/heatmap";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import { TOOLTIP_BG, TOOLTIP_BORDER, TOOLTIP_TEXT } from "../../config/colors";
import { currencyFor, type CurrencyCode } from "@/config/currency";
import { descriptorForCurrency, formatPrice, marketCapLabel } from "@/config/marketUniverses";
import {
  METRICS,
  getHeatmapMetricColor,
  getHeatmapMetricTextColor,
  getMetricValue,
  getRawMetricValue,
  getSignedMetricColor,
  type MetricConfig,
} from "./heatmapUtils";

export type { MetricConfig };

/**
 * Metric list for the sector page stock treemap. It is the NSE heatmap's
 * fundamentals list plus day change, which the sector page offers first and
 * exposes under its own label. Keeping it separate (rather than adding
 * `change_pct` to `METRICS`) keeps the NSE heatmap selectors unchanged.
 */
export const SECTOR_STOCK_METRICS: MetricConfig[] = [
  { value: "change_pct", label: "Day Change %", fmt: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%` },
  ...METRICS,
];

/** Falls back to the first metric when `metric` is not in the caller's list. */
export function resolveStockMetric(metrics: MetricConfig[], metric: string): MetricConfig {
  return metrics.find((m) => m.value === metric) || metrics[0];
}

/**
 * A metric formatter must never throw: the caller can hand it a value from a
 * stale cache or a metric with no data on this universe. "—" is the honest
 * render for "no value", and it keeps one bad row from blanking the whole map.
 */
export function safeFmt(metric: { fmt: (v: number) => string }, value: unknown): string {
  // `Number(null)` is 0 and `Number("")` is 0, so a bare typeof check would
  // render a missing value as a real zero ("0.0%", "₹0.00"). Missing first.
  if (value == null || value === "") return "—";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "—";
  try {
    return metric.fmt(n);
  } catch {
    return "—";
  }
}

/** Min/max of `metric` across `stocks`; safe for empty lists. */
export function getStockMetricRange(
  stocks: HeatmapStock[],
  metric: string,
): { min: number; max: number } {
  const values = stocks.map((s) => getMetricValue(s, metric));
  return {
    min: values.length ? Math.min(...values) : 0,
    max: values.length ? Math.max(...values) : 1,
  };
}

export interface StockTreemapLabelStyle {
  fontSize: number;
  fontWeight: number | "bold";
  lineHeight: number;
  textShadowColor?: string;
  textShadowBlur?: number;
  textBorderColor?: string;
  textBorderWidth?: number;
}

/**
 * Everything that legitimately differs between the surfaces sharing the stock
 * treemap (label typography/border, extra saturation band, tooltip change
 * colours). Data, colours and tooltip fields are shared.
 */
export interface StockTreemapStyle {
  /** Tile border colour in dark mode. */
  borderDark: string;
  /** Tile border colour in light mode. */
  borderLight: string;
  label: StockTreemapLabelStyle;
  /** ECharts `colorSaturation` for the second treemap level, when the surface uses one. */
  colorSaturation?: [number, number];
  /** Tooltip `Change:` row colours. */
  changePositive: string;
  changeNegative: string;
  /**
   * Emit tiles largest-first (by area) so the map reads as a ranked list.
   * Off by default: the NSE and sector surfaces keep their incoming order.
   */
  sortTilesByValueDesc?: boolean;
}

/**
 * Tile area: a uniform grid, by market cap (a real map), or by the active
 * colour metric. `"metric"` deliberately reuses the resolved `metric` argument
 * so area and colour can never read different fields.
 */
export type TreemapSizing = "uniform" | "market_cap" | "metric";

/** Area given to a real-zero tile: 1% of the smallest non-zero tile. */
const ZERO_TILE_AREA_RATIO = 0.01;

/**
 * Tile-area weight for metric sizing. Relative volume is heavily skewed
 * (live max/median ≈227×), so linear area crushes the median tile to a speck;
 * sqrt compresses that ratio to ≈15× while staying monotonic. Every other
 * metric keeps its exact previous |x| weight.
 */
export function treemapSizeWeight(metric: string, raw: number): number {
  const magnitude = Math.abs(raw);
  return metric === "relative_volume" ? Math.sqrt(magnitude) : magnitude;
}

/**
 * Below this many tiles a share ceiling is meaningless: equalizing a handful
 * of tiles is worse than one outlier, so small maps keep their exact areas.
 */
const MIN_TILES_FOR_SIZE_CEILING = 10;

/**
 * Water-fill a per-tile ceiling so no tile owns more than `share` of the map.
 *
 * Finds the smallest set of largest tiles to cap and one threshold `c` such
 * that `c / (capped + rest) == share`, never capping below a tile that is
 * already smaller. When the target is unreachable (a tiny map), every tile is
 * levelled to the mean - the most even map possible - instead of collapsing
 * the small tiles under a shrinking ceiling.
 */
export function capTileWeights(values: number[], share: number): number[] {
  if (!(share > 0 && share < 1) || values.length < MIN_TILES_FOR_SIZE_CEILING) return values;
  const total = values.reduce((sum, value) => sum + Math.max(value, 0), 0);
  if (total <= 0) return values;
  const sorted = values.map((value) => Math.max(value, 0)).sort((a, b) => b - a);
  let rest = total;
  for (let capped = 1; capped <= sorted.length; capped++) {
    rest -= sorted[capped - 1]!;
    const denominator = 1 - share * capped;
    if (denominator <= 0) break;
    const ceiling = (share * rest) / denominator;
    // Only a positive ceiling at or above the next-largest tile leaves it
    // untouched; a non-positive one means the target is unreachable.
    if (ceiling > 0 && ceiling >= (sorted[capped] ?? 0)) {
      return values.map((value) => Math.min(Math.max(value, 0), ceiling));
    }
  }
  const mean = total / values.length;
  return values.map(() => mean);
}

/**
 * Quote currency of one tooltip datum.
 *
 * A row that carries its own `currency` is authoritative. The shared builder
 * has no currency argument, though, and most rows (the market map's included)
 * only carry numbers. The metric list is the one currency-aware input every
 * caller already passes: its market-cap formatter was built with the active
 * quote currency, so a probe value reveals which symbol that unit wears. That
 * keeps a USD row from ever printing ₹ without asking the NSE/sector callers
 * to grow a prop they do not have.
 */
function tooltipCurrency(datum: Record<string, unknown>, metrics: MetricConfig[]): CurrencyCode {
  const rowCurrency = datum.currency;
  if (typeof rowCurrency === "string" && rowCurrency.trim()) {
    return currencyFor(rowCurrency).code;
  }
  const capMetric = metrics.find((metric) => metric.value === "market_cap");
  if (capMetric) {
    try {
      const probe = capMetric.fmt(1e9);
      if (typeof probe === "string") {
        if (probe.includes("$")) return "USD";
        if (probe.includes("₹")) return "INR";
      }
    } catch {
      // Custom metric lists must not be able to break the tooltip.
    }
  }
  return "INR";
}

export function buildStockTreemapOption(
  stocks: HeatmapStock[],
  metric: string,
  metrics: MetricConfig[],
  isDark: boolean,
  style: StockTreemapStyle,
  sizeBy: TreemapSizing = "uniform",
  /** Opt-in ceiling on one tile's share of the map (0-1). Absent = untouched. */
  sizeCapShare?: number,
) {
  const activeMetric = resolveStockMetric(metrics, metric);
  const metricKey = activeMetric.value;
  const { min: metricMin, max: metricMax } = getStockMetricRange(stocks, metricKey);

  const sizeByMetric = sizeBy === "metric";
  // A real zero (a stock flat on the day) is a legitimate filtered-in row, so
  // metric mode keeps it at a sliver of the *smallest* non-zero area: it stays
  // visible without ever outgrowing a tile that actually moved. Flooring to a
  // fraction of the largest tile would promote tiny real values over bigger
  // ones. getRawMetricValue distinguishes a true zero from a missing value —
  // null/NaN/Infinity rows are still dropped, as before. Legacy modes keep
  // their exact previous output, including zero-cap rows.
  const nonZeroAreas = sizeByMetric
    ? stocks
        .map((stock) => getRawMetricValue(stock, metricKey))
        .filter((v): v is number => v !== null && Math.abs(v) > 0)
        .map((v) => treemapSizeWeight(metricKey, v))
    : [];
  const smallestArea = nonZeroAreas.length ? Math.min(...nonZeroAreas) : 0;
  const zeroArea = smallestArea > 0 ? smallestArea * ZERO_TILE_AREA_RATIO : 1;
  const data = stocks.flatMap((stock) => {
    const mv = getMetricValue(stock, metricKey);
    if (sizeByMetric && getRawMetricValue(stock, metricKey) === null) return [];
    const magnitude = Math.abs(mv);
    const weight = sizeByMetric
      ? magnitude > 0 ? treemapSizeWeight(metricKey, mv) : zeroArea
      : sizeBy === "market_cap"
        ? Math.max(stock.market_cap || 0, 0)
        : 1;
    const color = getHeatmapMetricColor(metricKey, mv, metricMin, metricMax);
    const textColor = getHeatmapMetricTextColor(metricKey, mv, metricMin, metricMax);
    const extra = stock as HeatmapStock & Record<string, unknown>;
    const rowCurrency =
      typeof extra.currency === "string" && extra.currency.trim() ? extra.currency : undefined;
    return [{
      name: stock.symbol,
      value: weight,
      path: stock.symbol,
      nameFull: stock.name,
      sector: stock.sector,
      price: stock.price,
      change: stock.change_pct,
      mcap: stock.market_cap,
      pe: stock.pe_ratio,
      score: extra.score,
      gap52: extra.to_52w_high,
      // Only stamped when the row already has one, so the NSE/sector option
      // shapes (and their pinned snapshots) stay byte-identical.
      ...(rowCurrency ? { currency: rowCurrency } : {}),
      metricLabel: activeMetric.label,
      metricValue: safeFmt(activeMetric, getRawMetricValue(stock, metricKey)),
      // The canvas override recolours with this exact value, never by array
      // index: metric mode can drop rows, which would otherwise shift colours.
      metricNumeric: mv,
      logoid: (stock as { logoid?: string | null }).logoid,
      label: { color: textColor },
      itemStyle: { color },
    }];
  });

  // Optional anti-dominance ceiling: one mega-cap row must not swallow the map.
  // Only the drawn area changes - the datum keeps its true mcap/price/metric
  // for tooltips and labels.
  if (sizeCapShare != null) {
    const capped = capTileWeights(
      data.map((datum) => Number(datum.value) || 0),
      sizeCapShare,
    );
    capped.forEach((value, index) => {
      data[index]!.value = value;
    });
  }

  // ECharts holds array order when `sort: false` (set below), so sorting here
  // is both the emitted order and the on-screen layout. Array#sort is stable:
  // equal areas keep the caller's order. Scoped to the market map; the other
  // two callers leave the flag off and get byte-identical output.
  if (style.sortTilesByValueDesc) data.sort((a, b) => b.value - a.value);

  // Stored local logos: only the largest 24 tiles by area ever carry a visible
  // tile logo, so a 3,600-tile map makes at most 24 logo requests for its body.
  // The logo URL is stored on the datum (not the tooltip) so the chart can
  // render it through ECharts rich text without touching private APIs.
  const topLogoIndices = data
    .map((tile, index) => ({
      index,
      value: Number(tile.value) || 0,
      logoid: tile.logoid,
      name: tile.name,
      sectorParent: (tile as Record<string, unknown>).sectorParent,
    }))
    .filter(
      (entry) =>
        hasLogo(entry.logoid) ||
        (!entry.sectorParent &&
          typeof entry.name === "string" &&
          /^[A-Za-z0-9-]+$/.test(entry.name.trim())),
    )
    .sort((a, b) => b.value - a.value || a.index - b.index)
    .slice(0, 24)
    .map((entry) => entry.index);
  for (const index of topLogoIndices) {
    const tile = data[index] as Record<string, unknown>;
    const url = hasLogo(tile.logoid)
      ? logoUrl(String(tile.logoid))
      : symbolLogoUrl(String(tile.name));
    tile.logoUrl = url;
    // Keep logo URL on datum only; do not inject rich text into the label so the
    // name/metric stay centered in the tile. Tooltip still renders the logo.
  }

  // The canvas stays dark in both app themes; only the tile borders follow `isDark`.
  const tooltipBg = TOOLTIP_BG;
  const tooltipBorder = TOOLTIP_BORDER;
  const tooltipText = TOOLTIP_TEXT;
  const borderColor = isDark ? style.borderDark : style.borderLight;

  return {
    tooltip: {
      trigger: "item" as const,
      confine: true,
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: { color: tooltipText },
      formatter: (params: { data?: Record<string, unknown> }) => {
        const d = params.data;
        // Hovering empty treemap space yields an empty datum — never render
        // "undefined" fields into the tooltip.
        if (!d || typeof d.name !== "string" || !d.name) return "";
        const symbolForLogo =
          !d.sectorParent && typeof d.name === "string" && /^[A-Za-z0-9-]+$/.test(d.name.trim())
            ? d.name.trim()
            : null;
        const logoHtml = hasLogo(d.logoid)
          ? `<img src="${logoUrl(String(d.logoid))}" width="24" height="24" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:6px;border-radius:4px" alt="" />`
          : symbolForLogo
            ? `<img src="${symbolLogoUrl(symbolForLogo)}" width="24" height="24" loading="lazy" decoding="async" fetchpriority="low" style="vertical-align:middle;margin-right:6px;border-radius:4px" alt="" />`
          : `<span style="display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;margin-right:6px;border-radius:4px;background:rgba(127,127,127,0.18);font-weight:700">${escapeHtml(
              String(
                (typeof d.nameFull === "string" && d.nameFull.trim() ? d.nameFull : d.name) || "",
              )
                .trim()
                .charAt(0)
                .toUpperCase(),
            )}</span>`;
        const lines = [
          `<div style="font-weight:bold;font-size:${typeSize("label")}px">${logoHtml}${escapeHtml(d.name)}</div>`,
        ];
        // Parent (sector) nodes don't carry per-stock metrics; show stock count only.
        if (d.sectorParent) {
          lines.push(`<div style="font-size:${typeSize("micro")}px;opacity:0.8">${Number(d.stockCount ?? 0)} stocks</div>`);
          return lines.join("\n");
        }
        lines.push(`<div style="font-size:${typeSize("micro")}px;opacity:0.8">${escapeHtml(typeof d.nameFull === "string" && d.nameFull.trim() ? d.nameFull : d.name)}</div>`);
        lines.push(`<div style="margin-top:8px">`);
        // One currency for every money row in this tooltip: the datum's own
        // when it has one, else the quote currency the metric list encodes.
        const currencyCode = tooltipCurrency(d, metrics);
        const descriptor = descriptorForCurrency(currencyCode);
        const currency = currencyFor(currencyCode);
        lines.push(`  <div>${escapeHtml(d.metricLabel)}: <b>${escapeHtml(d.metricValue)}</b></div>`);
        if (sizeByMetric) {
          lines.push(
            metricKey === "relative_volume"
              ? `  <div>Tile size: <b>√|${activeMetric.label}|</b></div>`
              : `  <div>Tile size: <b>|${activeMetric.label}|</b></div>`,
          );
        }
        const pe = Number(d.pe);
        if (d.pe != null && Number.isFinite(pe) && pe > 0) {
          // Raw PE ratios are floats with a dozen digits; 1 decimal matches the
          // P/E metric formatter and stays readable in the tooltip.
          lines.push(`  <div>P/E: <b>${pe.toFixed(1)}</b></div>`);
        }
        // The active metric line above already names the cap when it is the
        // market-cap metric; printing it again in another unit is the bug.
        if (d.mcap != null && Number(d.mcap) > 0 && metricKey !== "market_cap") {
          lines.push(
            `  <div>MCap: <b>${marketCapLabel(Number(d.mcap) / currency.mcapScale, descriptor)}</b></div>`,
          );
        }
        if (d.gap52 != null && d.gap52 !== "") {
          lines.push(`  <div>52W Gap: <b>${Number(d.gap52).toFixed(2)}%</b></div>`);
        }
        if (d.score != null && d.score !== "") {
          lines.push(`  <div>Score: <b>${escapeHtml(d.score)}</b></div>`);
        }
        if (d.price != null && Number.isFinite(Number(d.price)) && Number(d.price) > 0) {
          lines.push(
            `  <div>Price: <b>${descriptor.currencySymbol}${formatPrice(Number(d.price), descriptor)}</b></div>`,
          );
        }
        if (d.change != null && d.change !== "" && Number.isFinite(Number(d.change))) {
          const ch = Number(d.change);
          const col = ch >= 0 ? style.changePositive : style.changeNegative;
          lines.push(
            `  <div style="color:${col}">Change: <b>${ch >= 0 ? "+" : ""}${ch.toFixed(2)}%</b></div>`,
          );
        }
        if (d.sector) {
          lines.push(`  <div>Sector: ${escapeHtml(d.sector)}</div>`);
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
        nodeClick: false,
        squareRatio: 1,
        label: {
          show: true,
          position: "inside",
          formatter: (params: { name?: string; data?: Record<string, unknown> }) => {
            const datum = params.data ?? {};
            return `${params.name}\n${datum.metricValue ?? ""}`;
          },
          ...style.label,
        },
        breadcrumb: { show: false },
        itemStyle: {
          borderColor,
          borderWidth: 1,
          gapWidth: 0,
        },
        levels: [
          {
            itemStyle: {
              borderColor,
              borderWidth: 0,
              gapWidth: 0,
            },
          },
          {
            ...(style.colorSaturation ? { colorSaturation: style.colorSaturation } : {}),
            itemStyle: { borderColorSaturation: 0.6, gapWidth: 0, borderWidth: 1 },
          },
        ],
        data,
      },
    ],
  };
}

/** Kept for existing consumers: the sector page's stock treemap metric list. */
export { SECTOR_STOCK_METRICS as STOCK_METRICS, getSignedMetricColor };