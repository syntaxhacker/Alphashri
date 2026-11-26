import { For, Show, createEffect, createMemo, createUniqueId, onCleanup } from "solid-js";
import type * as ECharts from "echarts";
import { Box, Text, useColorScheme, typeSize } from "@/ui";
import { pickTextColor } from "@/utils/contrast";
import { loadEcharts } from "@/utils/loadEcharts";
import type { SectorItem } from "../../types/sector";
import type { HeatmapStock } from "../../api/heatmap";
import {
  SECTOR_STOCK_METRICS,
  buildStockTreemapOption,
  type StockTreemapStyle,
  getSignedMetricColor,
} from "../../components/heatmap/stockTreemap";
import {
  TOOLTIP_DARK_BG,
  TOOLTIP_LIGHT_BG,
  TOOLTIP_DARK_BORDER,
  TOOLTIP_LIGHT_BORDER,
  TOOLTIP_DARK_TEXT,
  TOOLTIP_LIGHT_TEXT,
  TRADING_GREEN,
  TRADING_RED,
  CREAM,
  BROWN_DARK,
  TEXT_ON_ACCENT,
  BG,
} from "../../config/colors";
import { formatPercentage } from "../../utils/ui-helpers";

export type ViewMode = "sector" | "stock";

export interface SectorHeatmapViewProps {
  viewMode: ViewMode;
  sectors: SectorItem[];
  stocks: HeatmapStock[];
  metric: string;
  onSymbolClick?: (symbol: string) => void;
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
 * CREAM misses AA on the ramp's mid green/red stops (4.05 and 4.16:1), so the
 * tile label picks white or the page black per fill instead. Those anchors
 * clear 4.5:1 at every interpolated stop while the fill keeps direction.
 */
export function sectorTileTextColor(fill: string): string {
  return pickTextColor(fill, TEXT_ON_ACCENT, BG);
}

type TileLabelData = {
  itemStyle?: { color?: string };
  label?: { color?: string };
};

/**
 * The shared stock builder uses a luminance heuristic that leaves CREAM on the
 * mid-green stops (~2.9:1). Re-derive every label from its own fill here so the
 * sector page's stock mode reaches the same AA floor as its sector mode.
 */
function withReadableTileInk<T extends { series: { data: TileLabelData[] }[] }>(option: T): T {
  for (const tile of option.series[0]?.data ?? []) {
    const fill = tile.itemStyle?.color;
    if (typeof fill !== "string") continue;
    tile.label = { ...tile.label, color: sectorTileTextColor(fill) };
  }
  return option;
}

function buildSectorTreemapOption(sectors: SectorItem[], isDark: boolean) {
  const changes = sectors.map((s) => s.avg_change);
  const minChange = changes.length ? Math.min(...changes) : 0;
  const maxChange = changes.length ? Math.max(...changes) : 1;
  const neutralInk = sectorTileTextColor(getSignedMetricColor(0, minChange, maxChange));

  const data = sectors.map((s) => {
    const color = getSignedMetricColor(s.avg_change, minChange, maxChange);
    return {
      name: s.sector,
      value: Math.max(s.stock_count, 1),
      avg_change: s.avg_change,
      stock_count: s.stock_count,
      advances: s.advances,
      declines: s.declines,
      avg_rsi: s.avg_rsi,
      avg_adx: s.avg_adx,
      top_movers: s.top_movers,
      label: { color: sectorTileTextColor(color) },
      itemStyle: { color },
    };
  });

  const tooltipBg = isDark ? TOOLTIP_DARK_BG : TOOLTIP_LIGHT_BG;
  const tooltipBorder = isDark ? TOOLTIP_DARK_BORDER : TOOLTIP_LIGHT_BORDER;
  const tooltipText = isDark ? TOOLTIP_DARK_TEXT : TOOLTIP_LIGHT_TEXT;

  return {
    tooltip: {
      trigger: "item" as const,
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      textStyle: { color: tooltipText },
      formatter: (params: { data?: Record<string, unknown> }) => {
        const d = params.data;
        if (!d) return "";
        const lines = [
          `<div style="font-weight:bold;font-size:${typeSize("label")}px;color:${tooltipText}">${d.name}</div>`,
          `<div style="margin-top:6px">`,
          `  <div style="color:${tooltipText}">Avg Change: <b>${formatPercentage(Number(d.avg_change))}</b></div>`,
          `  <div style="color:${tooltipText}">Stocks: <b>${d.stock_count}</b></div>`,
          `  <div style="color:${tooltipText}">Advances: <b style="color:${TRADING_GREEN}">${d.advances}</b> / Declines: <b style="color:${TRADING_RED}">${d.declines}</b></div>`,
        ];
        if (d.avg_rsi != null && Number(d.avg_rsi) > 0) {
          lines.push(`  <div style="color:${tooltipText}">Avg RSI: <b>${Number(d.avg_rsi).toFixed(1)}</b></div>`);
        }
        if (d.avg_adx != null && Number(d.avg_adx) > 0) {
          lines.push(`  <div style="color:${tooltipText}">Avg ADX: <b>${Number(d.avg_adx).toFixed(1)}</b></div>`);
        }
        if (d.top_movers) {
          lines.push(`  <div style="color:${tooltipText};margin-top:4px;font-size:${typeSize("micro")}px;opacity:0.8">Top: ${d.top_movers}</div>`);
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
          formatter: (params: { name?: string; data?: { avg_change?: number } }) =>
            `${params.name}\n${params.data?.avg_change != null ? formatPercentage(params.data.avg_change, 2, false) : ""}`,
          color: neutralInk,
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

export function SectorHeatmapView(props: SectorHeatmapViewProps) {
  const { isDark } = useColorScheme();
  const descriptionId = `sector-heatmap-description-${createUniqueId()}`;

  const isSectorMode = () => props.viewMode === "sector";
  const chartLabel = () =>
    isSectorMode() ? "Sector performance heatmap" : "Stock performance heatmap";
  const chartDescription = () => {
    if (isSectorMode()) {
      const count = props.sectors.length;
      return count
        ? `Sector heatmap showing average change and stock count for ${count} sector${count === 1 ? "" : "s"}. Green tiles are positive and red tiles are negative; the same values follow in a text table.`
        : "Sector heatmap with no sector data available.";
    }
    const count = props.stocks.length;
    return count
      ? `Stock heatmap showing ${count} stock${count === 1 ? "" : "s"} coloured by ${props.metric}.`
      : "Stock heatmap with no stock data available.";
  };

  let chartEl: HTMLDivElement | undefined;
  let chart: ECharts.ECharts | undefined;
  let disposed = false;

  const option = createMemo(() =>
    withReadableTileInk(
      props.viewMode === "sector"
        ? buildSectorTreemapOption(props.sectors, isDark())
        : buildStockTreemapOption(
            props.stocks,
            props.metric,
            SECTOR_STOCK_METRICS,
            isDark(),
            SECTOR_STOCK_TREEMAP_STYLE,
          ),
    ),
  );

  // The canvas itself cannot take focus. A compact, keyboard-operable symbol
  // rail exposes the same chart action; keep it bounded so a 500-row snapshot
  // does not mount 500 buttons on every poll.
  const railSymbols = createMemo(() => {
    if (props.viewMode !== "stock") return [];
    const seen = new Set<string>();
    return [...props.stocks]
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

  async function applyOption(next: ReturnType<typeof option>) {
    const lib = await loadEcharts();
    if (disposed || !chartEl || !lib) return;
    if (!chart) {
      chart = lib.init(chartEl, null, { renderer: "canvas" }) as ECharts.ECharts;
      chart.on("click", (params: unknown) => {
        const p = params as { name?: string };
        if (props.onSymbolClick && props.viewMode === "stock" && p?.name) {
          activate(p.name);
        }
      });
    }
    chart.setOption(next as Record<string, unknown>, true);
    chart.resize();
  }

  createEffect(() => {
    void applyOption(option());
  });

  createEffect(() => {
    const handleResize = () => chart?.resize();
    window.addEventListener("resize", handleResize);
    onCleanup(() => window.removeEventListener("resize", handleResize));
  });

  onCleanup(() => {
    disposed = true;
    chart?.dispose();
    chart = undefined;
  });

  return (
    <Box
      data-testid="sector-heatmap-view"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
      style={{ height: "100%" }}
    >
      <Show when={props.onSymbolClick && railSymbols().length > 0}>
        <Box
          data-testid="sector-heatmap-symbol-rail"
          role="group"
          aria-label="Stock tiles: choose a symbol to open its chart"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-fin-border px-2 py-1"
        >
          <Text c="dimmed" className="text-ui-micro whitespace-nowrap">Symbols</Text>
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
        className="flex min-h-0 w-full flex-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text"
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
        />
      </Box>
      <p id={descriptionId} class="sr-only" data-testid="sector-heatmap-description">
        {chartDescription()}
      </p>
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