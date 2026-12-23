import { describe, expect, it } from "vitest";
import type { HeatmapStock } from "../../api/heatmap";
import {
  CREAM,
  BROWN_DARK,
  SURFACE,
  TRADING_GREEN,
  TRADING_RED,
} from "../../config/colors";
import { BG } from "../../config/colors";
import * as palette from "../../ui/palette";
import { METRICS } from "./heatmapUtils";
import {
  SECTOR_STOCK_METRICS,
  buildStockTreemapOption,
  getStockMetricRange,
  resolveStockMetric,
  safeFmt,
  treemapSizeWeight,
  capTileWeights,
  type MetricConfig,
  type StockTreemapStyle,
} from "./stockTreemap";
import { getMetricValue, getHeatmapMetricColor } from "./heatmapUtils";

const STYLE: StockTreemapStyle = {
  borderDark: "#000",
  borderLight: "#fff",
  label: { fontSize: 12, fontWeight: 600, lineHeight: 13 },
  changePositive: "#0a0",
  changeNegative: "#a00",
};

const stock: HeatmapStock = {
  symbol: "RELIANCE",
  name: "Reliance Industries",
  sector: "Energy",
  market_cap: 15_000_000_000_000,
  pe_ratio: 22.5,
  pb_ratio: 2.5,
  dividend_yield: 0.8,
  perf_1y: 12.3,
  roe: 15.2,
  high_52w: 3000,
  low_52w: 2400,
  price: 2850,
  change_pct: 1.234,
};

type Tile = {
  name?: string;
  value?: number;
  metricLabel?: string;
  metricValue?: string;
  metricNumeric?: number;
  itemStyle?: { color?: string };
};
type Option = {
  series: Array<{
    data: Tile[];
    label: { fontSize: number };
    levels: unknown[];
    nodeClick?: boolean;
    roam?: boolean;
    breadcrumb?: { show: boolean };
  }>;
};

describe("stockTreemap metric definitions", () => {
  it("gives every sector metric a formatter", () => {
    expect(SECTOR_STOCK_METRICS.length).toBeGreaterThan(0);
    for (const metric of SECTOR_STOCK_METRICS) {
      expect(typeof metric.fmt).toBe("function");
      expect(typeof metric.fmt(1.234)).toBe("string");
    }
  });

  it("keeps the sector order and appends the heatmap metrics unchanged", () => {
    expect(SECTOR_STOCK_METRICS.map((m) => m.value)).toEqual([
      "change_pct",
      "market_cap",
      "pe_ratio",
      "pb_ratio",
      "dividend_yield",
      "perf_1y",
      "roe",
    ]);
    expect(SECTOR_STOCK_METRICS.slice(1)).toEqual(METRICS);
  });

  it("resolves an unknown metric to the first entry", () => {
    expect(resolveStockMetric(SECTOR_STOCK_METRICS, "nope").value).toBe("change_pct");
    expect(resolveStockMetric(METRICS, "nope").value).toBe("market_cap");
  });
});

describe("buildStockTreemapOption", () => {
  it("formats the active metric label instead of throwing", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as Option;
    const tile = option.series[0].data[0];
    expect(tile.metricLabel).toBe("Day Change %");
    expect(tile.metricValue).toBe("+1.23%");
  });

  it("formats market cap tiles with the shared formatter", () => {
    const option = buildStockTreemapOption(
      [stock],
      "market_cap",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as Option;
    expect(option.series[0].data[0].metricValue).toBe("₹15.0T");
  });

  it("applies the caller's label style and border colours", () => {
    const light = buildStockTreemapOption([stock], "roe", METRICS, false, STYLE) as unknown as Option;
    expect(light.series[0].label.fontSize).toBe(12);
    // no colorSaturation band when the surface does not ask for one
    expect(light.series[0].levels[1]).toEqual({
      itemStyle: { borderColorSaturation: 0.6, gapWidth: 0, borderWidth: 1 },
    });
  });

  it("disables node-click zoom and breadcrumb, keeps roam off", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as Option;
    expect(option.series[0].nodeClick).toBe(false);
    expect(option.series[0].roam).toBe(false);
    expect(option.series[0].breadcrumb.show).toBe(false);
  });

  it("computes the metric range across stocks", () => {
    expect(getStockMetricRange([stock], "pe_ratio")).toEqual({ min: 22.5, max: 22.5 });
    expect(getStockMetricRange([], "pe_ratio")).toEqual({ min: 0, max: 1 });
  });

  it("renders a missing value as an em dash, never as a zero", () => {
    const pct = { fmt: (v: number) => `${v.toFixed(1)}%` };
    expect(safeFmt(pct, null)).toBe("—");
    expect(safeFmt(pct, undefined)).toBe("—");
    expect(safeFmt(pct, "")).toBe("—");
    expect(safeFmt(pct, Number.NaN)).toBe("—");
    expect(safeFmt(pct, 0)).toBe("0.0%");
  });

  it("does not label a null metric as 0% in the tooltip", () => {
    const bare: HeatmapStock = { ...stock, change_pct: Number.NaN };
    const option = buildStockTreemapOption(
      [bare],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const first = option.series[0]!.data[0]!;
    const html = option.tooltip.formatter({ data: first });
    expect(html).toContain("<b>—</b>");
    expect(html).not.toContain("0.0%");
    expect(html).not.toContain("+0.00%");
  });

  it("escapes stock name and metric text in the tooltip", () => {
    const payload = `<img src=x onerror="alert(1)">`;
    const poisoned: HeatmapStock = { ...stock, name: payload, symbol: payload };
    const option = buildStockTreemapOption(
      [poisoned],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = option.tooltip.formatter({ data: option.series[0]!.data[0]! });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("renders no tooltip text at all for an empty datum (hover off-tile)", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data?: Record<string, unknown> }) => string };
    };
    expect(option.tooltip.formatter({ data: {} })).toBe("");
    expect(option.tooltip.formatter({ data: undefined })).toBe("");
    expect(option.tooltip.formatter({ data: { name: "" } })).toBe("");
  });

  it("shows only the stock count for a sector parent tooltip", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      true,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
    };
    const html = option.tooltip.formatter({
      data: { name: "Energy", sectorParent: true, stockCount: 7 },
    });

    expect(html).toContain("Energy");
    expect(html).toContain("7 stocks");
    // A sector parent has no stock-level metric, P/E or market cap.
    expect(html).not.toContain("Tile size");
    expect(html).not.toContain("P/E");
    expect(html).not.toContain("MCap");
    expect(html).not.toContain("undefined");
  });

  it("falls back to name when a datum has no nameFull (Other rollup tooltip)", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      true,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
    };
    // The marketTreemap Other datum carries name/metricLabel/metricValue but
    // no nameFull; the formatter must not render the literal "undefined".
    const html = option.tooltip.formatter({
      data: { name: "Other (256)", isOther: true, metricLabel: "Aggregate", metricValue: "256 stocks" },
    });
    expect(html).toContain("Other (256)");
    expect(html).toContain("Aggregate");
    expect(html).not.toContain("undefined");
  });

  it("keeps metric values on stock child tooltips", () => {
    const option = buildStockTreemapOption(
      [stock],
      "change_pct",
      SECTOR_STOCK_METRICS,
      true,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = option.tooltip.formatter({ data: option.series[0]!.data[0]! });

    expect(html).toContain("Reliance Industries");
    expect(html).toContain("Day Change %");
    expect(html).toContain("<b>+1.23%</b>");
    expect(html).toContain("P/E: <b>22.5</b>");
    expect(html).toContain("MCap: <b>₹15,00,000 Cr</b>");
    expect(html).toContain("Price: <b>₹2,850.00</b>");
  });

  it("rounds a raw P/E float instead of printing every digit", () => {
    const built = buildStockTreemapOption(
      [{ ...stock, pe_ratio: 15.14816129638524 }],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("P/E: <b>15.1</b>");
    expect(html).not.toContain("15.14816129638524");
  });

  it("prints the active cap metric once, never a second MCap row", () => {
    const built = buildStockTreemapOption(
      [stock],
      "market_cap",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("Market Cap: <b>₹15.0T</b>");
    expect(html).not.toContain("MCap:");
  });

  it("uses the metric list's USD unit for cap and price, never ₹", () => {
    const usdMetrics: MetricConfig[] = SECTOR_STOCK_METRICS.map((metric) =>
      metric.value === "market_cap"
        ? { ...metric, fmt: (v: number) => `$${(v / 1e9).toFixed(1)}B` }
        : metric,
    );
    const googl: HeatmapStock = {
      ...stock,
      symbol: "GOOGL",
      name: "Alphabet",
      market_cap: 3_524_600_000_000,
      price: 290.16,
      pe_ratio: 15.14816129638524,
    };
    const built = buildStockTreemapOption(
      [googl],
      "change_pct",
      usdMetrics,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("MCap: <b>$3,524.6B</b>");
    expect(html).toContain("Price: <b>$290.16</b>");
    expect(html).not.toContain("₹");
  });

  it("lets a row's own currency win over the metric list's default", () => {
    const usdRow = { ...stock, currency: "USD" } as HeatmapStock;
    const built = buildStockTreemapOption(
      [usdRow],
      "change_pct",
      SECTOR_STOCK_METRICS,
      false,
      STYLE,
    ) as unknown as {
      tooltip: { formatter: (p: { data: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("Price: <b>$2,850.00</b>");
    expect(html).not.toContain("₹");
  });
});

const SIZING_METRICS: MetricConfig[] = [
  ...SECTOR_STOCK_METRICS,
  { value: "rsi", label: "RSI", fmt: (v) => v.toFixed(1) },
  { value: "relative_volume", label: "Rel Volume", fmt: (v) => `${v.toFixed(1)}x` },
];

const tilesOf = (
  stocks: HeatmapStock[],
  metric: string,
  sizeBy: Parameters<typeof buildStockTreemapOption>[5] = "metric",
  style: StockTreemapStyle = STYLE,
) =>
  (
    buildStockTreemapOption(stocks, metric, SIZING_METRICS, false, style, sizeBy) as unknown as Option
  ).series[0].data as Tile[];

describe("metric-driven tile sizing", () => {
  const rows: Array<HeatmapStock & { rsi: number }> = [
    { ...stock, symbol: "UP", change_pct: 2.5, rsi: 70, roe: 15 },
    { ...stock, symbol: "DOWN", change_pct: -3.25, rsi: 25, roe: -8 },
  ];

  test("tile area is the absolute value of each active metric", () => {
    expect(tilesOf(rows, "change_pct").map((d) => [d.name, d.value])).toEqual([
      ["UP", 2.5],
      ["DOWN", 3.25],
    ]);
    expect(tilesOf(rows, "rsi").map((d) => [d.name, d.value])).toEqual([
      ["UP", 70],
      ["DOWN", 25],
    ]);
    expect(tilesOf(rows, "roe").map((d) => [d.name, d.value])).toEqual([
      ["UP", 15],
      ["DOWN", 8],
    ]);
  });

  test("a negative day change gets a positive area equal to its magnitude", () => {
    const down = tilesOf([rows[1]], "change_pct")[0]!;
    expect(down.value).toBe(3.25);
    expect(down.value).toBe(Math.abs(getMetricValue(rows[1], "change_pct")));
  });

  test("missing metric values are dropped, never emitted as a zero/NaN area", () => {
    const mixed: HeatmapStock[] = [
      { ...stock, symbol: "GOOD", change_pct: 4 },
      { ...stock, symbol: "NAN", change_pct: Number.NaN },
      { ...stock, symbol: "INF", change_pct: Number.POSITIVE_INFINITY },
    ];
    const data = tilesOf(mixed, "change_pct");
    expect(data.map((d) => d.name)).toEqual(["GOOD"]);
    expect(data[0]!.value).toBe(4);
    expect(data.every((d) => Number.isFinite(d.value) && d.value! > 0)).toBe(true);
  });

  test("size and colour are derived from the same signed metric value", () => {
    const row = rows[1]!;
    const tile = tilesOf([row], "change_pct")[0]!;
    expect(tile.metricNumeric).toBe(getMetricValue(row, "change_pct"));
    expect(tile.value).toBe(Math.abs(tile.metricNumeric!));
    expect(tile.itemStyle!.color).toBe(
      getHeatmapMetricColor("change_pct", tile.metricNumeric!, tile.metricNumeric!, tile.metricNumeric!),
    );
  });

  test("legacy uniform and market_cap sizing stay byte-identical", () => {
    const legacy: HeatmapStock[] = [
      { ...stock, symbol: "A", market_cap: 12_000_000_000 },
      { ...stock, symbol: "B", market_cap: 0 },
      { ...stock, symbol: "C", market_cap: 30_000_000_000 },
    ];
    expect(tilesOf(legacy, "roe", "uniform").map((d) => d.value)).toEqual([1, 1, 1]);
    expect(tilesOf(legacy, "roe", "market_cap").map((d) => d.value)).toEqual([
      12_000_000_000, 0, 30_000_000_000,
    ]);
    // Dropping zero weights is a metric-mode rule only; legacy callers keep every row.
    expect(tilesOf(legacy, "roe", "market_cap").map((d) => d.name)).toEqual(["A", "B", "C"]);
  });

  test("a real zero stays visible at a floored area below every non-zero tile", () => {
    const mixed: HeatmapStock[] = [
      { ...stock, symbol: "BIG", change_pct: 4 },
      { ...stock, symbol: "SMALL", change_pct: 0.5 },
      { ...stock, symbol: "FLAT", change_pct: 0 },
      { ...stock, symbol: "MISSING", change_pct: Number.NaN },
    ];
    const data = tilesOf(mixed, "change_pct");
    expect(data.map((d) => d.name)).toEqual(["BIG", "SMALL", "FLAT"]);
    const flat = data.find((d) => d.name === "FLAT")!;
    expect(flat.value).toBeGreaterThan(0);
    expect(flat.value!).toBeLessThan(0.5);
    // 1% of the smallest non-zero area, not a floor relative to the largest.
    expect(flat.value).toBeCloseTo(0.005, 10);
  });

  test("when every metric is zero the tiles share a uniform area", () => {
    const zeros: HeatmapStock[] = [
      { ...stock, symbol: "A", change_pct: 0 },
      { ...stock, symbol: "B", change_pct: 0 },
    ];
    expect(tilesOf(zeros, "change_pct").map((d) => d.value)).toEqual([1, 1]);
  });

  test("a kept zero tile is coloured by its real zero value", () => {
    const mixed: HeatmapStock[] = [
      { ...stock, symbol: "UP", change_pct: 2 },
      { ...stock, symbol: "FLAT", change_pct: 0 },
    ];
    const flat = tilesOf(mixed, "change_pct").find((d) => d.name === "FLAT")!;
    expect(flat.metricNumeric).toBe(0);
    expect(flat.itemStyle!.color).toBe(getHeatmapMetricColor("change_pct", 0, 0, 2));
  });

  test("the tooltip states that tile area follows the metric", () => {
    const built = buildStockTreemapOption(
      [rows[1]!],
      "change_pct",
      SIZING_METRICS,
      false,
      STYLE,
      "metric",
    ) as unknown as {
      tooltip: { formatter: (p: { data: Tile }) => string };
      series: Array<{ data: Tile[] }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("Tile size");
    expect(html).toContain("Day Change %");
  });

  test("legacy tooltips do not gain a size line", () => {
    const buildTooltip = (sizeBy: Parameters<typeof buildStockTreemapOption>[5]) =>
      (
        buildStockTreemapOption([rows[1]!], "change_pct", SIZING_METRICS, false, STYLE, sizeBy) as unknown as {
          tooltip: { formatter: (p: { data: Tile }) => string };
          series: Array<{ data: Tile[] }>;
        }
      ).tooltip.formatter;
    const formatter = buildTooltip("market_cap");
    expect(formatter({ data: { name: "DOWN" } })).not.toContain("Tile size");
  });
});

describe("relative_volume sqrt sizing (V455 Option A)", () => {
  const relRows: HeatmapStock[] = [
    { ...stock, symbol: "BIG", relative_volume: 100 },
    { ...stock, symbol: "ONE", relative_volume: 1 },
    { ...stock, symbol: "QUARTER", relative_volume: 0.25 },
    { ...stock, symbol: "FLAT", relative_volume: 0 },
    { ...stock, symbol: "MISSING", relative_volume: null },
  ] as HeatmapStock[];

  test("treemapSizeWeight is sqrt(|x|) for relative_volume and |x| for other metrics", () => {
    expect(treemapSizeWeight("relative_volume", 100)).toBe(10);
    expect(treemapSizeWeight("relative_volume", 1)).toBe(1);
    expect(treemapSizeWeight("relative_volume", 100) / treemapSizeWeight("relative_volume", 1)).toBe(10);
    // Live skew: max/median 162.14/0.7143 ≈ 227 linear, ≈15.1 under sqrt.
    expect(
      treemapSizeWeight("relative_volume", 162.14) / treemapSizeWeight("relative_volume", 0.7143),
    ).toBeCloseTo(Math.sqrt(227), 1);
    expect(treemapSizeWeight("relative_volume", -4)).toBe(2);
    expect(treemapSizeWeight("relative_volume", 0)).toBe(0);
    expect(treemapSizeWeight("change_pct", -3.25)).toBe(3.25);
    expect(treemapSizeWeight("change_pct", 100)).toBe(100);
    expect(treemapSizeWeight("rsi", 70)).toBe(70);
  });

  test("capTileWeights bounds one tile's share without shrinking the rest", () => {
    // Below the minimum tile count the ceiling is a no-op.
    expect(capTileWeights([1000, 10, 10], 1 / 3)).toEqual([1000, 10, 10]);

    const values = [1000, ...Array.from({ length: 19 }, () => 10)];
    const capped = capTileWeights(values, 1 / 3);
    const total = capped.reduce((sum, value) => sum + value, 0);
    expect(Math.max(...capped) / total).toBeLessThanOrEqual(1 / 3 + 1e-9);
    // Only the dominant tile moved; every small tile keeps its exact weight.
    expect(capped.slice(1)).toEqual(values.slice(1));
    expect(capped[0]).toBeLessThan(1000);

    // Order is preserved (index-aligned with the input).
    expect(capped.indexOf(Math.max(...capped))).toBe(0);

    // An unreachable target levels every tile to the mean instead of zeroing.
    const tiny = capTileWeights([1000, ...Array.from({ length: 9 }, () => 10)], 0.05);
    expect(tiny).toEqual(Array.from({ length: 10 }, () => 109));

    // Degenerate inputs pass through untouched.
    expect(capTileWeights([], 1 / 3)).toEqual([]);
    expect(capTileWeights(values, 0)).toEqual(values);
    expect(capTileWeights(values, 1)).toEqual(values);
    expect(capTileWeights(Array.from({ length: 12 }, () => 0), 1 / 3)).toEqual(
      Array.from({ length: 12 }, () => 0),
    );
  });

  test("builder weights for relative_volume are sqrt-transformed; zero floors at 1% of smallest transformed; null dropped", () => {
    const data = tilesOf(relRows, "relative_volume");
    expect(data.map((d) => d.name)).toEqual(["BIG", "ONE", "QUARTER", "FLAT"]);
    expect(data.map((d) => d.value)).toEqual([10, 1, 0.5, 0.005]);
  });

  test("other metrics keep linear weights at the same numeric input", () => {
    const rows: HeatmapStock[] = [
      { ...stock, symbol: "A", change_pct: 100 },
      { ...stock, symbol: "B", change_pct: 1 },
    ] as HeatmapStock[];
    expect(tilesOf(rows, "change_pct").map((d) => d.value)).toEqual([100, 1]);
  });

  test("sqrt transform does not leak into uniform or market_cap sizing modes", () => {
    expect(tilesOf(relRows, "relative_volume", "uniform").map((d) => d.value)).toEqual([1, 1, 1, 1, 1]);
    const caps = tilesOf(relRows, "relative_volume", "market_cap");
    expect(caps.every((d) => d.value === stock.market_cap)).toBe(true);
    expect(caps.map((d) => d.name)).toEqual(["BIG", "ONE", "QUARTER", "FLAT", "MISSING"]);
  });

  test("relvol tooltip does not claim linear tile size", () => {
    const built = buildStockTreemapOption(
      [{ ...stock, symbol: "BIG", relative_volume: 100 } as HeatmapStock],
      "relative_volume",
      SIZING_METRICS,
      false,
      STYLE,
      "metric",
    ) as unknown as {
      tooltip: { formatter: (p: { data: Tile }) => string };
      series: Array<{ data: Tile[] }>;
    };
    const html = built.tooltip.formatter({ data: built.series[0]!.data[0]! });
    expect(html).toContain("Tile size");
    expect(html).toContain("√");
    expect(html).not.toContain("<b>|Rel Volume|</b>");
  });
});

describe("descending tile order (market map only)", () => {
  const ordered: HeatmapStock[] = [
    { ...stock, symbol: "SMALL", change_pct: 2, market_cap: 10_000_000_000 },
    { ...stock, symbol: "BIG", change_pct: 5, market_cap: 90_000_000_000 },
    { ...stock, symbol: "MID", change_pct: -3, market_cap: 50_000_000_000 },
  ];
  const descStyle: StockTreemapStyle = { ...STYLE, sortTilesByValueDesc: true };

  it("emits tiles largest-first, so the first tile is the max", () => {
    const tiles = tilesOf(ordered, "change_pct", "metric", descStyle);
    expect(tiles.map((d) => d.name)).toEqual(["BIG", "MID", "SMALL"]);
    expect(tiles.map((d) => d.value)).toEqual([5, 3, 2]);
    expect(tiles[0]!.value).toBe(Math.max(...tiles.map((d) => d.value!)));
  });

  it("keeps equal-area tiles in their incoming order", () => {
    const tied: HeatmapStock[] = [
      { ...stock, symbol: "A", change_pct: 2 },
      { ...stock, symbol: "B", change_pct: -2 },
      { ...stock, symbol: "C", change_pct: 2 },
    ];
    expect(tilesOf(tied, "change_pct", "metric", descStyle).map((d) => d.name)).toEqual([
      "A", "B", "C",
    ]);
  });

  it("leaves the floored zero tile visible at the bottom of the ranking", () => {
    const withZero: HeatmapStock[] = [
      { ...stock, symbol: "ZERO", change_pct: 0 },
      { ...stock, symbol: "HALF", change_pct: 0.5 },
      { ...stock, symbol: "BIG", change_pct: 4 },
    ];
    const tiles = tilesOf(withZero, "change_pct", "metric", descStyle);
    expect(tiles.map((d) => d.name)).toEqual(["BIG", "HALF", "ZERO"]);
    expect(tiles[2]!.value!).toBeGreaterThan(0);
    expect(tiles[2]!.value!).toBeCloseTo(0.005, 10);
  });

  it("does not mutate the caller's stock array", () => {
    const input = [...ordered];
    tilesOf(input, "change_pct", "metric", descStyle);
    expect(input.map((s) => s.symbol)).toEqual(["SMALL", "BIG", "MID"]);
  });
});

describe("shared builder regression guard — NSE and sector callers are byte-identical", () => {
  // Exact `JSON.stringify` of the option produced for each surface by the
  // builder BEFORE the market-map-only sort flag was added (functions replaced
  // by a stable marker). Neither caller sets the flag, so their output must
  // stay exactly this — including the incoming ZZZ, AAA tile order.
  const NSE_BEFORE =
    '{"tooltip":{"trigger":"item","confine":true,"backgroundColor":"#1F242D","borderColor":"#2C313B","textStyle":{"color":"#E8E8E8"},"formatter":"[fn]"},"series":[{"type":"treemap","sort":false,"top":0,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":false,"squareRatio":1,"label":{"show":true,"position":"inside","formatter":"[fn]","font-size":"12px","font-weight":"bold","line-height":14,"textBorderColor":"#000000","textBorderWidth":0.5},"breadcrumb":{"show":false},"itemStyle":{"borderColor":"#13161C","borderWidth":1,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"#13161C","borderWidth":0,"gapWidth":0}},{"colorSaturation":[0.35,0.5],"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}}],"data":[{"name":"ZZZ","value":1,"path":"ZZZ","nameFull":"Reliance Industries","sector":"Energy","price":2850,"change":-2.5,"mcap":15000000000000,"pe":22.5,"metricLabel":"Day Change %","metricValue":"-2.50%","metricNumeric":-2.5,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(168,41,50)"},"logoUrl":"/api/logos/symbol/ZZZ.svg?v=2"},{"name":"AAA","value":1,"path":"AAA","nameFull":"Reliance Industries","sector":"Energy","price":2850,"change":1.25,"mcap":15000000000000,"pe":22.5,"metricLabel":"Day Change %","metricValue":"+1.25%","metricNumeric":1.25,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(24,155,95)"},"logoUrl":"/api/logos/symbol/AAA.svg?v=2"}]}]}';
  const SECTOR_BEFORE =
    '{"tooltip":{"trigger":"item","confine":true,"backgroundColor":"#1F242D","borderColor":"#2C313B","textStyle":{"color":"#E8E8E8"},"formatter":"[fn]"},"series":[{"type":"treemap","sort":false,"top":0,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":false,"squareRatio":1,"label":{"show":true,"position":"inside","formatter":"[fn]","fontSize":12,"fontWeight":600,"lineHeight":13,"textShadowColor":"rgba(0, 0, 0, 0.45)","textShadowBlur":2},"breadcrumb":{"show":false},"itemStyle":{"borderColor":"#F0F6FC","borderWidth":1,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"#F0F6FC","borderWidth":0,"gapWidth":0}},{"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}}],"data":[{"name":"ZZZ","value":1,"path":"ZZZ","nameFull":"Reliance Industries","sector":"Energy","price":2850,"change":-2.5,"mcap":15000000000000,"pe":22.5,"metricLabel":"Day Change %","metricValue":"-2.50%","metricNumeric":-2.5,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(168,41,50)"},"logoUrl":"/api/logos/symbol/ZZZ.svg?v=2"},{"name":"AAA","value":1,"path":"AAA","nameFull":"Reliance Industries","sector":"Energy","price":2850,"change":1.25,"mcap":15000000000000,"pe":22.5,"metricLabel":"Day Change %","metricValue":"+1.25%","metricNumeric":1.25,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(24,155,95)"},"logoUrl":"/api/logos/symbol/AAA.svg?v=2"}]}]}';

  // The exact style objects used by HeatmapTreemap.tsx and SectorHeatmapView.tsx.
  const nseStyle: StockTreemapStyle = {
    borderDark: SURFACE,
    borderLight: CREAM,
    label: { "font-size": "12px", "font-weight": "bold", "line-height": 14, textBorderColor: BG, textBorderWidth: 0.5 } as never,
    colorSaturation: [0.35, 0.5],
    changePositive: palette.POSITIVE_COLOR,
    changeNegative: palette.NEGATIVE_COLOR,
  };
  const sectorStyle: StockTreemapStyle = {
    borderDark: BROWN_DARK,
    borderLight: CREAM,
    label: {
      fontSize: 12,
      fontWeight: 600,
      lineHeight: 13,
      textShadowColor: "rgba(0, 0, 0, 0.45)",
      textShadowBlur: 2,
    },
    changePositive: TRADING_GREEN,
    changeNegative: TRADING_RED,
  };
  const inputs: HeatmapStock[] = [
    { ...stock, symbol: "ZZZ", change_pct: -2.5 },
    { ...stock, symbol: "AAA", change_pct: 1.25 },
  ];
  const replacer = (_key: string, value: unknown) => (typeof value === "function" ? "[fn]" : value);

  it("NSE heatmap option is unchanged, including tile order", () => {
    const option = buildStockTreemapOption(inputs, "change_pct", SECTOR_STOCK_METRICS, true, nseStyle);
    expect(JSON.stringify(option, replacer)).toBe(NSE_BEFORE);
  });

  it("sector stock heatmap option is unchanged, including tile order", () => {
    const option = buildStockTreemapOption(inputs, "change_pct", SECTOR_STOCK_METRICS, false, sectorStyle);
    expect(JSON.stringify(option, replacer)).toBe(SECTOR_BEFORE);
  });

  it("legacy sizing modes still keep every caller's order", () => {
    for (const sizeBy of ["uniform", "market_cap"] as const) {
      const option = buildStockTreemapOption(inputs, "change_pct", SECTOR_STOCK_METRICS, false, STYLE, sizeBy);
      expect((option as unknown as Option).series[0].data.map((d) => d.name)).toEqual(["ZZZ", "AAA"]);
      expect((option as unknown as { series: Array<{ sort: boolean }> }).series[0].sort).toBe(false);
    }
  });
});
