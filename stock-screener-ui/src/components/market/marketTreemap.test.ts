import { describe, expect, test } from "vitest";
import {
  DEFAULT_MARKET_SIZE_METRIC,
  FLAT_LABEL_ASPECT_SAFETY,
  FLAT_LABEL_MIN_HEIGHT_PX,
  FLAT_LABEL_MIN_WIDTH_PX,
  FLAT_DENSE_TILE_THRESHOLD,
  MARKET_METRICS,
  MAX_FLAT_LABELS,
  MAX_STOCKS_PER_SECTOR,
  MAX_STOCKS_PER_SECTOR_NARROW,
  MIN_LABEL_HEIGHT_PX,
  MIN_LABEL_LINE_HEIGHT_PX,
  MIN_LABEL_WIDTH_PX,
  NARROW_SYMBOL_MAX_CHARS,
  NARROW_TREEMAP_MAX_WIDTH,
  UNCLASSIFIED_SECTOR,
  buildSectorTreemapOption,
  estimatedTileHeightPx,
  estimatedTileWidthPx,
  isNarrowTreemap,
  labelPolicy,
  marketTileLabelText,
  maxStocksPerSector,
  otherLabel,
  sectorOf,
  shortTreemapSymbol,
  stockTileLabelVisible,
  suppressTinyFlatLabels,
  MARKET_SIZE_METRICS,
  MARKET_SIZE_METRIC_VALUES,
  isMarketSizeMetric,
  marketColorDomain,
  marketColorRampCss,
  marketLerpRgb,
  marketMetricOptions,
  marketSignedMetricColor,
  marketSizeMetrics,
  marketTileColor,
  marketTileTextColor,
  marketTreemapMetrics,
  usableSizeMetrics,
  toTreemapRow,
  rowTurnover,
  treemapTileSize,
  fixedColorDomain,
  fixedColorTicks,
  marketFixedLerpRgb,
  marketFixedTileColor,
  marketFixedTileTextColor,
  marketFixedRampCss,
  MARKET_FIXED_COLOR_DOMAINS,
  MARKET_TREEMAP_COLOR_METRICS,
  MARKET_TREEMAP_SIZE_MODES,
  isMarketTreemapColorMetric,
  isMarketTreemapSizeMode,
  DEFAULT_TREEMAP_COLOR_METRIC,
  DEFAULT_TREEMAP_SIZE_MODE,
} from "./marketTreemap";
import { currencyFor } from "@/config/currency";
import {
  VIRIDIS_STOPS,
  VIZ_SCALE_PNL,
  MARKET_RAMP_NEUTRAL,
  MARKET_RAMP_STRONG_GREEN,
  MARKET_RAMP_STRONG_RED,
  SCALE_BLUE,
  TEXT_ON_ACCENT,
} from "@/ui/palette";
import { buildStockTreemapOption, getStockMetricRange, safeFmt } from "@/components/heatmap/stockTreemap";
import {
  getMetricValue,
  getHeatmapMetricColor,
  getSignedMetricColor,
} from "@/components/heatmap/heatmapUtils";
import { contrastRatio, parseColor, pickTextColor } from "@/utils/contrast";
import type { HeatmapStock } from "@/api/heatmap";
import type { MarketRow } from "@/types/marketScreener";

const base: MarketRow = {
  symbol: "RELIANCE",
  name: "Reliance Industries",
  sector: "Energy",
  exchange: "NSE",
  close: 1339.7,
  change: 1.25,
  relativeVolume: 1.4,
  marketCapCr: 1805376,
  capTier: "large",
  rsi: 58.2,
  adx: 31.4,
  sma20: 1300,
  sma50: 1280,
  sma200: 1200,
  perfW: 2.1,
  perf1m: 4.6,
  high52w: 1600,
  low52w: 1100,
  pos52w: 48.2,
  peRatio: 22.1,
  pbRatio: 1.92,
  dividendYield: 0.35,
  roe: 9.01,
  psRatio: null,
  fcfYield: null,
  revenue: null,
  netIncome: null,
  debtToEquity: null,
  currentRatio: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: true,
  etf: false,
};

/** The shape that blanked the screener: a name TV has no fundamentals for. */
const noFundamentals: MarketRow = {
  ...base,
  symbol: "NOFUND",
  peRatio: null,
  pbRatio: null,
  dividendYield: null,
  roe: null,
  rsi: null,
  adx: null,
  pos52w: null,
  perfW: null,
  perf1m: null,
  relativeVolume: null,
  close: null,
  change: null,
  marketCapCr: null,
};

const STYLE = {
  borderDark: "#000",
  borderLight: "#fff",
  label: { fontSize: 12, fontWeight: 600 as const, lineHeight: 1 },
  changePositive: "#0f0",
  changeNegative: "#f00",
  sortTilesByValueDesc: true,
};

const tilesFor = (rows: HeatmapStock[], metric: string) =>
  buildStockTreemapOption(rows, metric, MARKET_SIZE_METRICS, true, STYLE, "metric").series[0]
    .data as Array<{ name: string; value: number; metricNumeric: number; change: number }>;

describe("toTreemapRow", () => {
  test("converts ₹ crore market cap to rupees for the treemap formatter", () => {
    expect(toTreemapRow(base).market_cap).toBeCloseTo(1805376 * 1e7, 0);
  });

  test("maps the live metrics the heatmap rows do not carry", () => {
    const out = toTreemapRow(base);
    expect(out.rsi).toBe(58.2);
    expect(out.adx).toBe(31.4);
    expect(out.relative_volume).toBe(1.4);
    expect(out.pos_52w).toBe(48.2);
    expect(out.perf_w).toBe(2.1);
    expect(out.perf_1m).toBe(4.6);
  });

  test("does not pass the 1-month return off as 1-year", () => {
    expect(toTreemapRow(base).perf_1y).toBeNull();
  });

  test("carries the fundamentals the market snapshot now returns", () => {
    const out = toTreemapRow(base);
    expect(out.pe_ratio).toBe(22.1);
    expect(out.pb_ratio).toBe(1.92);
    expect(out.dividend_yield).toBe(0.35);
    expect(out.roe).toBe(9.01);
  });

  test("keeps a missing sector renderable", () => {
    expect(toTreemapRow({ ...base, sector: null }).sector).toBe("—");
  });
});

describe("a row with no fundamentals must never crash the map", () => {
  test("every metric resolves to a finite number", () => {
    const row = toTreemapRow(noFundamentals);
    for (const metric of MARKET_METRICS) {
      const value = getMetricValue(row as HeatmapStock, metric.value);
      expect(Number.isFinite(value), `${metric.value} was ${value}`).toBe(true);
    }
  });

  test("every metric formats to a string, never throws", () => {
    const row = toTreemapRow(noFundamentals);
    for (const metric of MARKET_METRICS) {
      const value = getMetricValue(row as HeatmapStock, metric.value);
      expect(() => safeFmt(metric, value), metric.value).not.toThrow();
      expect(typeof safeFmt(metric, value)).toBe("string");
    }
  });

  test("safeFmt renders a dash for undefined and NaN", () => {
    const metric = MARKET_METRICS.find((m) => m.value === "pe_ratio")!;
    expect(safeFmt(metric, undefined)).toBe("—");
    expect(safeFmt(metric, Number.NaN)).toBe("—");
    expect(safeFmt(metric, Number.POSITIVE_INFINITY)).toBe("—");
  });

  test("safeFmt still formats a real number", () => {
    const metric = MARKET_METRICS.find((m) => m.value === "pe_ratio")!;
    expect(safeFmt(metric, 22.14)).toBe("22.1");
  });

  test("safeFmt survives a formatter that throws", () => {
    const angry = { value: "x", label: "X", fmt: () => { throw new Error("boom"); } };
    expect(safeFmt(angry, 5)).toBe("—");
  });

  test("the metric range is finite even when every row lacks the value", () => {
    const rows = [toTreemapRow(noFundamentals), toTreemapRow({ ...noFundamentals, symbol: "B" })];
    const { min, max } = getStockMetricRange(rows as HeatmapStock[], "pe_ratio");
    expect(Number.isFinite(min)).toBe(true);
    expect(Number.isFinite(max)).toBe(true);
    expect(max).toBeGreaterThanOrEqual(min);
  });

  test("building the whole treemap option for a mixed universe does not throw", () => {
    const rows = [
      toTreemapRow(base),
      toTreemapRow(noFundamentals),
      toTreemapRow({ ...base, symbol: "MID", peRatio: null, rsi: 40 }),
    ] as HeatmapStock[];
    for (const metric of MARKET_METRICS) {
      expect(() =>
        buildStockTreemapOption(rows, metric.value, MARKET_METRICS, true, {
          borderDark: "#000",
          borderLight: "#fff",
          label: { fontSize: 12, fontWeight: 600, lineHeight: 1 },
          changePositive: "#0f0",
          changeNegative: "#f00",
        }),
        metric.value,
      ).not.toThrow();
    }
  });

  test("colouring a missing value stays within the ramp instead of returning NaN", () => {
    const row = toTreemapRow(noFundamentals);
    for (const metric of MARKET_METRICS) {
      const value = getMetricValue(row as HeatmapStock, metric.value);
      const colour = getHeatmapMetricColor(metric.value, value, 0, 100);
      expect(colour, metric.value).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
    }
  });
});

/**
 * The crash that blanked the screener: a metric that reaches the treemap with a
 * null/undefined field produced `Math.abs(undefined) === NaN` as a tile area.
 * Pin all twelve metrics — especially the seven newly-selectable fields — to a
 * finite, positive weight (the ZERO_TILE_AREA_RATIO floor in stockTreemap.ts).
 */
describe("every size metric yields a finite area when its field is null", () => {
  // Which MarketRow field feeds each treemap metric. A real row is always kept
  // alongside the nulled one so the test never passes vacuously with zero tiles.
  const NULL_FIELD: Record<string, Partial<MarketRow>> = {
    change_pct: { change: null },
    relative_volume: { relativeVolume: null },
    rsi: { rsi: null },
    adx: { adx: null },
    pos_52w: { pos52w: null },
    perf_w: { perfW: null },
    perf_1m: { perf1m: null },
    market_cap: { marketCapCr: null },
    pe_ratio: { peRatio: null },
    pb_ratio: { pbRatio: null },
    roe: { roe: null },
    dividend_yield: { dividendYield: null },
  };

  const tilesForAll = (rows: HeatmapStock[], metric: string) =>
    buildStockTreemapOption(rows, metric, MARKET_METRICS, true, STYLE, "metric").series[0]
      .data as Array<{ name: string; value: number }>;

  test.each(MARKET_SIZE_METRIC_VALUES)(
    "%s: a null field never produces a NaN/Infinity tile area",
    (metric) => {
      const real = toTreemapRow(base);
      const missing = toTreemapRow({ ...base, symbol: "MISSING", ...NULL_FIELD[metric] });
      const data = tilesForAll([real, missing] as HeatmapStock[], metric);
      expect(data.length, `${metric} produced no tiles at all`).toBeGreaterThan(0);
      for (const tile of data) {
        expect(Number.isFinite(tile.value), `${metric} / ${tile.name} had area ${tile.value}`).toBe(
          true,
        );
        expect(tile.value, `${metric} / ${tile.name} was not positive`).toBeGreaterThan(0);
      }
      // Math.abs(undefined) -> NaN must never reach the treemap `value`.
      expect(data.some((tile) => Number.isNaN(tile.value)), metric).toBe(false);
      // The nulled row is either dropped or floored, never handed a NaN area.
      const missingTile = data.find((tile) => tile.name === "MISSING");
      if (missingTile) expect(Number.isFinite(missingTile.value), metric).toBe(true);
    },
  );

  test("all seven newly-selectable fields are carried from MarketRow into the treemap row", () => {
    const mapped = toTreemapRow(base) as unknown as HeatmapStock & Record<string, unknown>;
    expect(mapped.adx).toBe(31.4);
    expect(mapped.perf_w).toBe(2.1);
    expect(mapped.perf_1m).toBe(4.6);
    expect(mapped.pe_ratio).toBe(22.1);
    expect(mapped.pb_ratio).toBe(1.92);
    expect(mapped.roe).toBe(9.01);
    expect(mapped.dividend_yield).toBe(0.35);
  });
});

describe("MARKET_METRICS", () => {
  test("offers both live technicals and fundamentals", () => {
    const values = MARKET_METRICS.map((m) => m.value);
    expect(values).toEqual(
      expect.arrayContaining(["change_pct", "rsi", "pos_52w", "pe_ratio", "roe"]),
    );
  });
});

describe("52W Position formatter convention", () => {
  const fmt = MARKET_METRICS.find((m) => m.value === "pos_52w")!.fmt;

  // api/market_screen/snapshot.py:417 shapes this as
  // `(close - low) / (high - low) * 100` — a 0–100 percentage, the same unit
  // the table's Week52Bar clamps to [0,100] before printing a `%`.
  test("renders a 0–100 position as a percentage, not a fraction", () => {
    expect(fmt(81)).toBe("81%");
    expect(fmt(18)).toBe("18%");
    // A 0–1 value is NOT rescaled here: multiplying by 100 would turn a real
    // 81 into 8100%. The table renders a 0–1 value the same way ("1%").
    expect(fmt(0.81)).toBe("1%");
  });

  test("clamps out-of-range values the same way the table's 52W bar does", () => {
    expect(fmt(-5)).toBe("0%");
    expect(fmt(150)).toBe("100%");
  });
});

describe("the single Size by selector", () => {
  test("defaults to day change and offers all twelve selectable MarketRow metrics", () => {
    expect(DEFAULT_MARKET_SIZE_METRIC).toBe("change_pct");
    expect([...MARKET_SIZE_METRIC_VALUES]).toEqual([
      // The original five keep their order; the seven newly-selectable fields
      // are appended. Order matters only for the type/order list, not the menu.
      "change_pct",
      "relative_volume",
      "rsi",
      "pos_52w",
      "market_cap",
      "adx",
      "perf_w",
      "perf_1m",
      "pe_ratio",
      "pb_ratio",
      "roe",
      "dividend_yield",
    ]);
    const mapped = toTreemapRow(base);
    for (const metric of MARKET_SIZE_METRICS) {
      expect(isMarketSizeMetric(metric.value), metric.value).toBe(true);
      expect(Number.isFinite(getMetricValue(mapped as HeatmapStock, metric.value)), metric.value).toBe(
        true,
      );
    }
    // P/E is a real, user-selectable field now — `pe_ratio` must be accepted.
    expect(isMarketSizeMetric("pe_ratio")).toBe(true);
  });

  test("isMarketSizeMetric accepts every one of the twelve values and rejects only a truly unknown string", () => {
    // Explicit literals (not the constant under test): a regression that trims
    // the allowlist back to five must fail this test.
    const allTwelve = [
      "change_pct", "relative_volume", "rsi", "pos_52w", "market_cap",
      "adx", "perf_w", "perf_1m", "pe_ratio", "pb_ratio", "roe", "dividend_yield",
    ];
    expect(MARKET_SIZE_METRIC_VALUES).toHaveLength(allTwelve.length);
    for (const value of allTwelve) {
      expect(isMarketSizeMetric(value), `${value} was rejected`).toBe(true);
    }
    expect(isMarketSizeMetric("not_a_metric")).toBe(false);
    expect(isMarketSizeMetric(undefined)).toBe(false);
    expect(isMarketSizeMetric(42)).toBe(false);
  });

  test("no dropdown option is disabled — every one of the twelve is selectable", () => {
    const options = marketMetricOptions();
    expect(options).toHaveLength(12);
    expect(options.filter((option) => option.disabled)).toEqual([]);
    expect(options.every((option) => !option.disabled)).toBe(true);
  });

  test("market cap stays in the list but is no longer the default driver", () => {
    expect(MARKET_SIZE_METRIC_VALUES).toContain("market_cap");
    expect(DEFAULT_MARKET_SIZE_METRIC).not.toBe("market_cap");
  });

  test("a metric with no finite non-zero value is disabled for size; negatives still size", () => {
    const stock = {
      ...toTreemapRow(base),
      change_pct: -3,
      rsi: 0,
      perf_w: null,
    } as HeatmapStock;
    const sized = usableSizeMetrics([stock], marketMetricOptions());
    expect(sized.find((o) => o.value === "change_pct")?.disabled).toBeFalsy();
    expect(sized.find((o) => o.value === "rsi")?.disabled).toBe(true);
    expect(sized.find((o) => o.value === "perf_w")?.disabled).toBe(true);
    expect(usableSizeMetrics([], marketMetricOptions()).every((o) => !o.disabled)).toBe(true);
  });

  test("accepts currency-specific cap metrics without changing the option list", () => {
    const us = marketSizeMetrics("USD");
    expect(us.map((m) => m.value)).toEqual([...MARKET_SIZE_METRIC_VALUES]);
    expect(us.find((m) => m.value === "market_cap")!.fmt(2.5e9)).toBe("$2.5B");
  });
});

describe("tile area and emitted order follow the selected metric", () => {
  const rows = [
    toTreemapRow({ ...base, symbol: "SMALL", marketCapCr: 12_000, rsi: 91, change: -2 }),
    toTreemapRow({ ...base, symbol: "HUGE", marketCapCr: 1_805_376, rsi: 21, change: 5 }),
  ] as HeatmapStock[];

  test.each([
    ["change_pct", [5, 2]],
    ["relative_volume", [Math.sqrt(1.4), Math.sqrt(1.4)]],
    ["rsi", [91, 21]],
    ["pos_52w", [48.2, 48.2]],
    ["market_cap", [1_805_376 * 1e7, 12_000 * 1e7]],
  ] as const)("%s area is |metric| and tiles are emitted largest-first", (metric, expected) => {
    const data = tilesFor(rows, metric);
    expect(data.map((d) => d.value)).toEqual([...expected]);
    expect(data[0]!.value).toBe(Math.max(...data.map((d) => d.value)));
    for (const tile of data) {
      const raw = Math.abs(getMetricValue(rows.find((r) => r.symbol === tile.name)!, metric));
      expect(tile.value).toBe(metric === "relative_volume" ? Math.sqrt(raw) : raw);
    }
  });

  test("a −5% mover gets exactly the area of a +5% mover", () => {
    const mixed = [
      toTreemapRow({ ...base, symbol: "DOWN", change: -5, marketCapCr: 10_000 }),
      toTreemapRow({ ...base, symbol: "UP", change: 5, marketCapCr: 500_000 }),
    ] as HeatmapStock[];
    const data = tilesFor(mixed, "change_pct");
    expect(data.find((d) => d.name === "DOWN")!.value).toBe(5);
    expect(data.find((d) => d.name === "UP")!.value).toBe(5);
  });

  test("a real zero stays visible while a missing value is dropped", () => {
    const mixed = [
      toTreemapRow({ ...base, symbol: "BIG", change: 4 }),
      toTreemapRow({ ...base, symbol: "FLAT", change: 0 }),
      toTreemapRow({ ...base, symbol: "NAN", change: Number.NaN }),
    ] as HeatmapStock[];
    const data = tilesFor(mixed, "change_pct");
    expect(data.map((d) => d.name)).toEqual(["BIG", "FLAT"]);
    const flat = data.find((d) => d.name === "FLAT")!;
    expect(flat.value).toBeGreaterThan(0);
    expect(flat.value).toBeCloseTo(0.04, 10);
  });
});

describe("every metric paints with the red-green ramp, never a new hue", () => {
  const ranges: Array<[string, number, number, number]> = [
    ["bounded sub-1 range", 0.5, 0.2, 0.9],
    ["0..1 range", 0.5, 0, 1],
    ["equal min/max", 0.5, 0.4, 0.4],
    ["all NaN", Number.NaN, Number.NaN, Number.NaN],
    ["infinite value", Number.POSITIVE_INFINITY, 0, 1],
    ["inverted range", 0.5, 0.9, 0.2],
  ];
  const COLOR = /^(#[0-9a-fA-F]{6}|rgb\(\d+,\d+,\d+\))$/;
  const INK = /^#[0-9a-fA-F]{6}$/;

  test.each(MARKET_SIZE_METRIC_VALUES)(
    "%s stays inside the red-green ramp for hostile ranges",
    (metric) => {
      for (const [label, value, min, max] of ranges) {
        const fill = marketTileColor(metric, value, min, max);
        expect(fill, `${metric} / ${label}`).toMatch(COLOR);
        expect(fill, `${metric} / ${label}`).not.toMatch(/NaN|undefined/);
        expect(SCALE_BLUE, `${metric} / ${label} emitted an off-ramp blue stop`).not.toContain(fill);
        expect(marketTileTextColor(metric, value, min, max), `${metric} / ${label}`).toMatch(INK);
      }
    },
  );

  test("tile label ink is picked from the tile's own fill", () => {
    for (const [label, value, min, max] of ranges) {
      expect(marketTileTextColor(value, min, max), label).toBe(
        pickTextColor(marketTileColor(value, min, max), TEXT_ON_ACCENT),
      );
    }
  });

  test("a loss and a gain of equal size get opposite ramp colours", () => {
    const loss = marketTileColor(-5, -5, 5);
    const gain = marketTileColor(5, -5, 5);
    expect(loss).not.toBe(gain);
    expect(loss).toBe(marketSignedMetricColor(-5, -5, 5));
    expect(gain).toBe(marketSignedMetricColor(5, -5, 5));
  });

  test("the legend gradient is the 9-stop diverging ramp", () => {
    const css = marketColorRampCss();
    for (const stop of VIRIDIS_STOPS) expect(css, `${stop} missing from the legend`).toContain(stop);
    for (const stop of [MARKET_RAMP_STRONG_RED, MARKET_RAMP_NEUTRAL, MARKET_RAMP_STRONG_GREEN]) {
      expect(css).not.toContain(stop);
    }
    for (const stop of SCALE_BLUE) expect(css).not.toContain(stop);
  });
});

describe("currency-aware treemap caps", () => {
  const usRow: MarketRow = {
    ...base,
    currency: "USD",
    marketCapCr: null,
    marketCapUsdB: 1805.376,
  };

  test("India keeps its crore scale by default", () => {
    expect(toTreemapRow(base).market_cap).toBeCloseTo(
      1805376 * currencyFor("INR").mcapScale,
      0,
    );
  });

  test("USD uses the descriptor scale and the row's own cap field", () => {
    expect(toTreemapRow(usRow, "USD").market_cap).toBeCloseTo(
      1805.376 * currencyFor("USD").mcapScale,
      0,
    );
  });

  test("the cap metric carries the currency's symbol and suffix", () => {
    const india = MARKET_METRICS.find((m) => m.value === "market_cap")!;
    const usd = marketTreemapMetrics("USD").find((m) => m.value === "market_cap")!;
    expect(india.fmt(2.5e9)).toBe("₹2.5B");
    expect(usd.fmt(2.5e9)).toBe("$2.5B");
    expect(usd.fmt(1.2e10)).toBe("$12.0B");
  });
});

/**
 * Frozen before grouping: `sizeBy`/`colorBy` are persisted wire fields, so a
 * renamed value would silently reset a user's saved choice on the next load.
 */
const ORIGINAL_METRIC_VALUES = [
  "market_cap", "change_pct", "pos_52w", "relative_volume", "rsi",
  "adx", "perf_w", "perf_1m", "pe_ratio", "pb_ratio", "roe", "dividend_yield",
] as const;
const ORIGINAL_SIZE_VALUES = [
  "change_pct", "relative_volume", "rsi", "pos_52w", "market_cap",
] as const;

describe("grouped Size by metrics", () => {
  test("every persisted value string survives grouping byte-identically", () => {
    // The dropdown's wire values must be the same 12 strings, never renamed —
    // reordering/regrouping is fine, a rename resets a user's saved choice.
    expect(marketMetricOptions().map((o) => o.value).sort()).toEqual(
      [...ORIGINAL_METRIC_VALUES].sort(),
    );
    expect(marketTreemapMetrics().map((m) => m.value).sort()).toEqual(
      [...ORIGINAL_METRIC_VALUES].sort(),
    );
    for (const value of ORIGINAL_SIZE_VALUES) {
      expect(MARKET_SIZE_METRIC_VALUES, `${value} dropped from the persisted set`).toContain(value);
    }
  });

  test("the Select data carries all five groups in the requested order", () => {
    expect(marketMetricOptions().map((o) => o.group)).toEqual([
      "Momentum", "Momentum", "Momentum",
      "Trend", "Trend",
      "Performance", "Performance",
      "Size",
      "Valuation", "Valuation", "Valuation", "Valuation",
    ]);
  });

  test("each option keeps its original value with its expected label and group", () => {
    const expected: Record<string, { label: string; group: string }> = {
      change_pct: { label: "Day Change", group: "Momentum" },
      relative_volume: { label: "Rel Volume", group: "Momentum" },
      rsi: { label: "RSI", group: "Momentum" },
      adx: { label: "ADX", group: "Trend" },
      pos_52w: { label: "52W Position", group: "Trend" },
      perf_w: { label: "1W Return", group: "Performance" },
      perf_1m: { label: "1M Return", group: "Performance" },
      market_cap: { label: "Market Cap", group: "Size" },
      pe_ratio: { label: "P/E", group: "Valuation" },
      pb_ratio: { label: "P/B", group: "Valuation" },
      roe: { label: "ROE", group: "Valuation" },
      dividend_yield: { label: "Div Yield", group: "Valuation" },
    };
    const options = marketMetricOptions();
    expect(new Set(options.map((o) => o.value)).size).toBe(Object.keys(expected).length);
    for (const option of options) {
      expect(
        { value: option.value, label: option.label, group: option.group },
        option.value,
      ).toEqual({ value: option.value, ...expected[option.value] });
    }
  });

  test("the default stays Day Change even though the option order changes", () => {
    expect(DEFAULT_MARKET_SIZE_METRIC).toBe("change_pct");
    expect(marketMetricOptions()[0]!.value).toBe("change_pct");
    expect(marketMetricOptions()[0]!.label).toBe("Day Change");
    expect(marketMetricOptions()[0]!.group).toBe("Momentum");
  });
});

describe("nested sector → stocks treemap", () => {
  const stockRow = (symbol: string, sector: string | null, change: number): MarketRow => ({
    ...base,
    symbol,
    name: symbol,
    sector,
    change,
  });
  const build = (rows: MarketRow[], width?: number, height?: number) =>
    buildSectorTreemapOption(
      rows.map((r) => toTreemapRow(r)),
      "change_pct",
      MARKET_SIZE_METRICS,
      true,
      { ...STYLE, sortTilesByValueDesc: false },
      width === undefined ? undefined : { width, height },
    );

  test("emits sector parents whose children are the stocks in that sector", () => {
    const { option, stockCount, sectorCount } = build([
      stockRow("A1", "Energy", 4),
      stockRow("A2", "Energy", 2),
      stockRow("B1", "IT", 6),
      stockRow("B2", "IT", 1),
    ]);
    const parents = option.series[0].data;
    expect(parents).toHaveLength(2);
    expect(parents.every((p) => p.sectorParent === true)).toBe(true);
    expect(parents.map((p) => p.name)).toEqual(["IT", "Energy"]); // biggest sector first
    expect(parents.map((p) => p.stockCount)).toEqual([2, 2]);
    const energy = parents.find((p) => p.name === "Energy")!;
    expect(energy.children?.map((c) => c.name)).toEqual(["A1", "A2"]);
    expect(energy.value).toBe(6); // 4 + 2 — sector area is the sum of its stocks
    expect(stockCount).toBe(4);
    expect(sectorCount).toBe(2);
  });

  test("aggregates the tail into one Other (n) child that preserves the sector's total area", () => {
    const extra = 3;
    const rows = Array.from({ length: MAX_STOCKS_PER_SECTOR + extra }, (_, i) =>
      stockRow(`S${i}`, "Energy", i + 1),
    );
    const { option, stockCount, otherBlockCount } = build(rows);
    const children = option.series[0].data[0]!.children!;
    expect(children).toHaveLength(MAX_STOCKS_PER_SECTOR + 1); // top N + one rollup
    expect(children.slice(0, MAX_STOCKS_PER_SECTOR).map((c) => c.name)).toEqual(
      rows
        .slice(-MAX_STOCKS_PER_SECTOR)
        .reverse()
        .map((r) => r.symbol),
    );
    const other = children[children.length - 1]!;
    expect(other.name).toBe(otherLabel(extra));
    expect(other.isOther).toBe(true);
    // Single Other carries its count via name/children — no separate total field.
    expect(other).not.toHaveProperty("otherTotalCount");
    expect(other.children).toHaveLength(extra);
    expect(other.value).toBe(1 + 2 + 3); // the dropped tail's sizes
    expect(children.reduce((sum, c) => sum + c.value, 0)).toBe(option.series[0].data[0]!.value);
    expect(stockCount).toBe(MAX_STOCKS_PER_SECTOR + extra); // no name silently lost
    expect(otherBlockCount).toBe(1);
  });

  test("the Other rollup carries its tail stocks as drilldown children summing to its value", () => {
    const extra = 3;
    const rows = Array.from({ length: MAX_STOCKS_PER_SECTOR + extra }, (_, i) =>
      stockRow(`S${i}`, "Energy", i + 1),
    );
    const { option } = build(rows);
    const sector = option.series[0].data[0]!;
    const other = sector.children!.find((c: any) => c.isOther)!;
    // Tail stocks (smallest sizes) are nested under Other so a native
    // drilldown can reveal them; top-level sector tiles stay unchanged.
    expect(other.children?.map((c) => c.name)).toEqual(["S2", "S1", "S0"]);
    expect(other.children!.reduce((sum, c) => sum + c.value, 0)).toBe(other.value);
    expect(other.children!.every((c) => !c.isOther && !c.sectorParent)).toBe(true);
    expect(sector.children!.slice(0, MAX_STOCKS_PER_SECTOR).every((c) => !c.children)).toBe(true);
    expect(sector.value).toBe(other.value + sector.children!.slice(0, MAX_STOCKS_PER_SECTOR).reduce((s, c) => s + c.value, 0));
  });

  test("wide cap is 20 stocks per sector and narrow cap stays 4", () => {
    expect(MAX_STOCKS_PER_SECTOR).toBe(20);
    expect(MAX_STOCKS_PER_SECTOR_NARROW).toBe(4);
    expect(maxStocksPerSector(undefined)).toBe(20);
    expect(maxStocksPerSector(1600)).toBe(20);
    expect(maxStocksPerSector(NARROW_TREEMAP_MAX_WIDTH)).toBe(20);
    expect(maxStocksPerSector(NARROW_TREEMAP_MAX_WIDTH - 1)).toBe(MAX_STOCKS_PER_SECTOR_NARROW);
  });

  test("a tail larger than the largest shown tile still rolls into ONE Other tile", () => {
    // 1 tile of 100 (largest shown) + 19 mediums fill the cap of 20; the tail
    // is 30 stocks of 10 (sum 300 > 100). One Other carries all of it — its
    // area dwarfs named tiles beside it, which is truthful sector share.
    const rows = [
      stockRow("BIG", "Energy", 100),
      ...Array.from({ length: 19 }, (_, i) => stockRow(`M${String(i).padStart(2, "0")}`, "Energy", 90 - i)),
      ...Array.from({ length: 30 }, (_, i) => stockRow(`T${String(i).padStart(2, "0")}`, "Energy", 10)),
    ];
    const { option, stockCount, otherBlockCount } = build(rows);
    const sector = option.series[0].data[0]!;
    const shown = sector.children!.filter((c: any) => !c.isOther);
    const others = sector.children!.filter((c: any) => c.isOther);
    expect(shown).toHaveLength(20);
    expect(Math.max(...shown.map((c) => c.value))).toBe(100);
    expect(others.map((c: any) => c.name)).toEqual(["Other (30)"]);
    expect(others[0]!.value).toBe(300); // whole tail sum, no bound
    expect(others.every((c: any) => c.isOther && (c.itemStyle as any)?.borderType === "dashed")).toBe(true);
    expect(others[0]).not.toHaveProperty("otherTotalCount");
    // Children partition the tail stocks exactly once, in desc order.
    const tailNames = others[0]!.children!.map((g: any) => g.name);
    expect(tailNames).toEqual(Array.from({ length: 30 }, (_, i) => `T${String(i).padStart(2, "0")}`));
    expect(new Set(tailNames).size).toBe(30);
    const other = others[0]!;
    expect(other.children!.reduce((s: number, g: any) => s + g.value, 0)).toBe(other.value);
    const fmt = (other.label as any)?.formatter as (p: any) => string;
    expect(fmt({ name: other.name, value: other.value })).toBe("+30");
    // Sector-total and stock-count invariants survive.
    expect(sector.value).toBe(1939); // 100 + (72..90) + 300
    expect(sector.children!.reduce((sum, c) => sum + c.value, 0)).toBe(sector.value);
    expect(sector.stockCount).toBe(50);
    expect(stockCount).toBe(50);
    expect(otherBlockCount).toBe(1);
  });

  test("Finance-like oversized tail: one Other (n) with the whole tail under it", () => {
    const rows = [
      stockRow("BIG", "Finance", 100),
      ...Array.from({ length: 19 }, (_, i) => stockRow(`M${String(i).padStart(2, "0")}`, "Finance", 90 - i)),
      ...Array.from({ length: 40 }, (_, i) => stockRow(`T${String(i).padStart(2, "0")}`, "Finance", 8)),
    ];
    const { option, otherBlockCount } = build(rows);
    const sector = option.series[0].data[0]!;
    const others = sector.children!.filter((c: any) => c.isOther);
    expect(others.map((c: any) => c.name)).toEqual(["Other (40)"]);
    expect(others[0]!.value).toBe(320);
    expect(otherBlockCount).toBe(1);
    expect(others[0]).not.toHaveProperty("otherTotalCount");
    const fmt = (others[0]!.label as any)?.formatter as (p: any) => string;
    expect(fmt({ name: others[0]!.name, value: others[0]!.value })).toBe("+40");
    expect(others[0]!.children).toHaveLength(40);
    const tailNames = others[0]!.children!.map((g: any) => g.name);
    expect(new Set(tailNames).size).toBe(40);
    expect(sector.value).toBe(100 + 1539 + 320);
    expect(sector.stockCount).toBe(60);
  });

  test("a tail no larger than the largest shown tile keeps the single Other (n) name", () => {
    const rows = [
      stockRow("BIG", "Energy", 100),
      ...Array.from({ length: 19 }, (_, i) => stockRow(`M${String(i).padStart(2, "0")}`, "Energy", 90 - i)),
      stockRow("TAIL1", "Energy", 5),
    ];
    const { option, otherBlockCount } = build(rows);
    const sector = option.series[0].data[0]!;
    const others = sector.children!.filter((c: any) => c.isOther);
    expect(others).toHaveLength(1);
    expect(others[0]!.name).toBe("Other (1)");
    expect(others[0]!.name).toBe(otherLabel(1));
    expect(others[0]!.value).toBe(5);
    expect(others[0]).not.toHaveProperty("otherTotalCount");
    expect(otherBlockCount).toBe(1);
    expect(others[0]!.children?.map((c: any) => c.name)).toEqual(["TAIL1"]);
    // The one Other: badge is the tail count.
    const fmt = (others[0]!.label as any)?.formatter as (p: any) => string;
    expect(fmt({ name: others[0]!.name, value: others[0]!.value })).toBe("+1");
  });

  test("sector treemap enables native drilldown (leafDepth + breadcrumb)", () => {
    const { option } = build([stockRow("A", "Energy", 3)]);
    const series = option.series[0] as any;
    // ECharts 6 has no drillDownToBase flag: leafDepth 2 makes the depth-2
    // Other node a leaf root whose click re-roots (drills) before the
    // zoom/link branch, so "link" drills Other while leaf clicks keep
    // opening symbols with no zoom side effect.
    expect(series.nodeClick).toBe("link");
    expect(series.animation).toBe(false);
    expect(series.leafDepth).toBe(2);
    expect(series.breadcrumb?.show).toBe(true);
    // Depth-3 tail stocks get the same stock level style as depth-2 leaves.
    const levels = series.levels as any[];
    expect(levels).toHaveLength(4);
    expect(levels[3]?.itemStyle?.borderWidth).toBe(levels[2]?.itemStyle?.borderWidth);
  });

  test("null, blank and em-dash sectors land in Unclassified, never a phantom sector", () => {
    const { option } = build([
      stockRow("NULLSEC", null, 5),
      stockRow("EMPTYSEC", "", 3),
      stockRow("DASHSEC", "—", 2),
      stockRow("REAL", "IT", 9),
    ]);
    const names = option.series[0].data.map((p) => p.name);
    expect(names).toContain(UNCLASSIFIED_SECTOR);
    expect(names).not.toContain("—");
    expect(names).not.toContain("");
    const unclassified = option.series[0].data.find((p) => p.name === UNCLASSIFIED_SECTOR)!;
    expect(unclassified.children?.map((c) => c.name).sort()).toEqual(["DASHSEC", "EMPTYSEC", "NULLSEC"]);
    expect(sectorOf(null)).toBe(UNCLASSIFIED_SECTOR);
    expect(sectorOf("  ")).toBe(UNCLASSIFIED_SECTOR);
    expect(sectorOf(" Energy ")).toBe("Energy");
  });

  test("nesting lives in the wrapper — the shared flat builder's output is unchanged", () => {
    // The nested function calls buildStockTreemapOption unchanged. The shared
    // builder still emits flat tiles: sector grouping exists only in the new
    // wrapper, so the NSE and sector heatmaps (which call it directly) are
    // unaffected. Their exact byte-for-byte guards live in stockTreemap.test.ts.
    const stocks = [stockRow("A", "Energy", 2), stockRow("B", "IT", 1)].map((r) => toTreemapRow(r));
    const flat = () =>
      JSON.stringify(
        buildStockTreemapOption(stocks, "change_pct", MARKET_SIZE_METRICS, true, STYLE, "metric"),
      );
    const before = flat();
    const nested = buildSectorTreemapOption(stocks, "change_pct", MARKET_SIZE_METRICS, true, {
      ...STYLE,
      sortTilesByValueDesc: false,
    });
    expect(flat()).toBe(before);
    expect(nested.option.series[0].data[0]!.children).toBeDefined();
    const tiles = JSON.parse(before).series[0].data as Array<Record<string, unknown>>;
    expect(tiles.map((d) => d.name)).toEqual(["A", "B"]);
    expect(tiles.every((d) => d.children === undefined && d.sectorParent === undefined)).toBe(true);
  });

  test("the Other (n) tail renders a short +n badge that survives a tiny tile", () => {
    const extra = 3;
    const rows = Array.from({ length: MAX_STOCKS_PER_SECTOR + extra }, (_, i) =>
      stockRow(`S${i}`, "Energy", i + 1),
    );
    const { option } = build(rows);
    const other = option.series[0].data[0]!.children!.find((c: any) => c.isOther)! as {
      name: string;
      value: number;
      label: Record<string, unknown>;
      itemStyle: Record<string, unknown>;
    };
    // The full name stays on the datum so the tooltip can still explain the rollup.
    expect(other.name).toBe(otherLabel(extra));
    // ECharts ellipsises according to pixel width, which a formatter cannot read.
    // The only truncation-safe label is a short aggregate marker; assert the
    // marker text (not pixels) for both a generous and a deliberately tiny tile.
    const formatter: unknown = other.label?.formatter;
    expect(typeof formatter).toBe("function");
    const render = formatter as (params: { name: string; value: number }) => string;
    const wide = render({ name: other.name, value: other.value });
    const tiny = render({ name: "S", value: 0.00001 });
    expect(wide).toBe("+3");
    expect(tiny).toBe("+3");
    expect(tiny).not.toMatch(/…|\.\.\./);
    expect(tiny).not.toBe("S…");
    expect(tiny.length).toBeLessThanOrEqual(4);
    // Distinct aggregate treatment: neutral fill, italic, dashed hairline.
    expect(other.label?.fontStyle).toBe("italic");
    expect(other.itemStyle?.borderType).toBe("dashed");
  });

  test("sector and stock order is size-desc then name-identical at 1600 and 390", () => {
    const rows = [
      stockRow("Z1", "Zeta", 5),
      stockRow("A1", "Alpha", 5),
      stockRow("m1", "Beta", 2),
      stockRow("b1", "Beta", 2),
    ];
    const wide = build(rows, 1600);
    const narrow = build(rows, 390);
    const order = (result: typeof wide) => result.option.series[0].data.map((p) => p.name);
    expect(order(narrow)).toEqual(order(wide));
    // Zeta & Alpha tie on size: the tiebreak must be name, not insertion order.
    expect(order(wide)).toEqual(["Alpha", "Zeta", "Beta"]);
    const beta = wide.option.series[0].data.find((p) => p.name === "Beta")!;
    expect(beta.children!.map((c) => c.name)).toEqual(["b1", "m1"]);
  });

  test("sector upper labels show at wide widths and hide at 390px", () => {
    const levelsOf = (width: number) =>
      (build([stockRow("A", "Energy", 3)], width).option.series[0].levels as any[])[1];
    expect(levelsOf(1600)?.upperLabel?.show).toBe(true);
    expect(levelsOf(390)?.upperLabel?.show).toBe(false);
  });

  test("at 390px each sector caps stock tiles and rolls the rest into the +n tail", () => {
    const total = MAX_STOCKS_PER_SECTOR + 6;
    const rows = Array.from({ length: total }, (_, i) => stockRow(`S${i}`, "Energy", i + 1));
    const wide = build(rows, 1600);
    const narrow = build(rows, NARROW_TREEMAP_MAX_WIDTH - 1);
    const wideChildren = wide.option.series[0].data[0]!.children!;
    const narrowChildren = narrow.option.series[0].data[0]!.children!;

    // The 1600 path shows the wide cap of named tiles.
    expect(wideChildren.filter((c: any) => !c.isOther)).toHaveLength(MAX_STOCKS_PER_SECTOR);

    // The 390 path bounds the tile count and still accounts for every name:
    // 4 named tiles + ONE Other (22) carrying the whole tail (sum 253).
    const stocks = narrowChildren.filter((c: any) => !c.isOther);
    const others = narrowChildren.filter((c: any) => c.isOther);
    const tailCount = total - MAX_STOCKS_PER_SECTOR_NARROW;
    expect(stocks).toHaveLength(MAX_STOCKS_PER_SECTOR_NARROW);
    expect(others).toHaveLength(1);
    expect(narrowChildren).toHaveLength(MAX_STOCKS_PER_SECTOR_NARROW + 1);
    const other = others[0]!;
    expect(other.name).toBe(`Other (${tailCount})`);
    expect(other).not.toHaveProperty("otherTotalCount");
    expect(other.value).toBe((tailCount * (tailCount + 1)) / 2);
    const fmt = (other.label as any)?.formatter as (p: any) => string;
    expect(fmt({ name: other.name, value: other.value })).toBe(`+${tailCount}`);
    expect(
      (other.children ?? []).map((g: any) => g.name).sort(),
    ).toEqual(Array.from({ length: tailCount }, (_, i) => `S${i}`).sort());
    expect(narrowChildren.reduce((sum, c) => sum + c.value, 0)).toBe(
      narrow.option.series[0].data[0]!.value,
    );
    expect(narrow.stockCount).toBe(total);
    expect(narrow.otherBlockCount).toBe(1);

    expect(maxStocksPerSector(undefined)).toBe(MAX_STOCKS_PER_SECTOR);
    expect(maxStocksPerSector(NARROW_TREEMAP_MAX_WIDTH - 1)).toBe(MAX_STOCKS_PER_SECTOR_NARROW);
    expect(isNarrowTreemap(NARROW_TREEMAP_MAX_WIDTH - 1)).toBe(true);
    expect(isNarrowTreemap(NARROW_TREEMAP_MAX_WIDTH)).toBe(false);
  });

  test("narrow stock labels use a short symbol formatter, never a bare S…", () => {
    const rows = Array.from({ length: 6 }, (_, i) => stockRow(`RELIANCE${i}`, "Energy", i + 1));
    const wide = build(rows, 1600);
    const narrow = build(rows, NARROW_TREEMAP_MAX_WIDTH - 1);
    const wideStocks = wide.option.series[0].data[0]!.children!.filter((c: any) => !c.isOther);
    const narrowStocks = narrow.option.series[0].data[0]!.children!.filter((c: any) => !c.isOther);
    expect(wideStocks.length).toBeGreaterThan(0);
    expect(narrowStocks.length).toBeGreaterThan(0);

    for (const tile of narrowStocks) {
      const fmt = (tile as any).label?.formatter;
      expect(typeof fmt, `${tile.name} had no narrow label formatter`).toBe("function");
      const text = (fmt as (p: any) => string)({ name: tile.name });
      expect(text).toBe(shortTreemapSymbol(tile.name));
      expect(text).not.toMatch(/…|\.\.\./);
      expect(text.length).toBeGreaterThan(1);
      expect(text.length).toBeLessThanOrEqual(NARROW_SYMBOL_MAX_CHARS);
    }
    // Wide tiles keep the inherited two-line formatter — no per-leaf override.
    expect((wideStocks[0] as any).label?.formatter).toBeUndefined();
    // The full symbol stays on the datum for the tooltip, not the short label.
    expect(narrowStocks[0]!.name).toMatch(/^RELIANCE/);
    expect(shortTreemapSymbol("  SBIN  ")).toBe("SBIN");
  });

  describe("sliver tiles must not paint an unreadable S… label", () => {
    const slivers = () => [
      stockRow("HUGE", "Energy", 1000),
      stockRow("TINY", "Energy", 0.2),
    ];

    test("the width proxy is √(value share × chart area), independent of nesting", () => {
      // A quarter of a 100×100 chart has area 2500 -> width 50.
      expect(estimatedTileWidthPx(25, 100, 100, 100)).toBe(50);
      // Same share of a differently-shaped chart gives the same estimate.
      expect(estimatedTileWidthPx(25, 100, 200, 50)).toBe(50);
      expect(MIN_LABEL_WIDTH_PX).toBeGreaterThanOrEqual(34);
      expect(MIN_LABEL_WIDTH_PX).toBeLessThanOrEqual(40);
    });

    test("(a) a tile narrower than MIN_LABEL_WIDTH_PX hides the whole label block", () => {
      const { option } = build(slivers(), 1600, 900);
      const children = option.series[0].data[0]!.children!;
      const tiny = children.find((c: any) => c.name === "TINY") as any;
      const width = estimatedTileWidthPx(0.2, 1000.2, 1600, 900);
      expect(width).toBeLessThan(MIN_LABEL_WIDTH_PX); // ≈17px — ECharts would print "S…"
      expect(stockTileLabelVisible(0.2, 1000.2, 1600, 900)).toBe(false);
      // Both lines live on ONE ECharts label object: show:false removes the
      // symbol and the value together, and no per-line formatter revives one.
      expect(tiny.label.show).toBe(false);
      expect(tiny.label.formatter).toBeUndefined();
    });

    test("(b) a tile above the threshold keeps the full SYMBOL + value label", () => {
      const { option } = build(slivers(), 1600, 900);
      const children = option.series[0].data[0]!.children!;
      const huge = children.find((c: any) => c.name === "HUGE") as any;
      expect(estimatedTileWidthPx(1000, 1000.2, 1600, 900)).toBeGreaterThanOrEqual(
        MIN_LABEL_WIDTH_PX,
      );
      expect(stockTileLabelVisible(1000, 1000.2, 1600, 900)).toBe(true);
      expect(huge.label.show).toBe(true);
      expect(huge.label.formatter).toBeUndefined(); // inherits the two-line formatter
      const seriesLabel = (option.series[0] as any).label;
      expect(seriesLabel.formatter({ name: "HUGE", data: { metricValue: "+1000.0%" } })).toBe(
        "HUGE\n+1000.0%",
      );
    });

    test("(c) the +n aggregate badge is never suppressed", () => {
      const rows = Array.from({ length: MAX_STOCKS_PER_SECTOR + 2 }, (_, i) =>
        stockRow(`S${i}`, "Energy", i + 1),
      );
      for (const [width, height] of [[1600, 900], [1, 1]] as const) {
        const { option } = build(rows, width, height);
        const other = option.series[0].data[0]!.children!.find((c: any) => c.isOther)! as any;
        expect(other.label.show, `${width}px`).toBe(true);
        expect(typeof other.label.formatter, `${width}px`).toBe("function");
      }
    });

    test("(d) sector upperLabel threshold at 480px is unchanged", () => {
      const upper = (width: number) =>
        (build([stockRow("A", "Energy", 3)], width).option.series[0].levels as any[])[1]
          ?.upperLabel?.show;
      expect(upper(480)).toBe(true);
      expect(upper(479)).toBe(false);
      expect(upper(1600)).toBe(true);
      expect(upper(390)).toBe(false);
    });
  });
});

/**
 * Regression: the map labelled and sized tiles by the selected metric but
 * painted them by day change. A +29.3% 1M tile with a negative day therefore
 * read as a loss. Colour, size and label must all describe ONE metric.
 */
describe("colour follows the selected metric", () => {
  const COLOR = /^rgb\(\d+,\d+,\d+\)$/;

  /** The single sequential mapping: linear position in [min,max], red → green. */
  const unsigned = (value: number, min: number, max: number) =>
    marketLerpRgb(Math.min(Math.max((value - min) / (max - min), 0), 1) * 100);

  test("(a) perf_1m uses its own ramp — +29.3% green, −12.9% red", () => {
    const min = -12.9;
    const max = 29.3;
    const gain = marketTileColor("perf_1m", 29.3, min, max);
    const loss = marketTileColor("perf_1m", -12.9, min, max);
    expect(gain).toBe(marketSignedMetricColor(29.3, min, max));
    expect(loss).toBe(marketSignedMetricColor(-12.9, min, max));
    // The tile is up on the month but down on the day: the old code painted
    // both from the day change, so the gain read as a loss.
    expect(gain).not.toBe(loss);
    expect(gain).not.toBe(getHeatmapMetricColor("change_pct", -4.8, -20, 5));
    expect(loss).not.toBe(getHeatmapMetricColor("change_pct", 4.6, -20, 5));
  });

  test("(b) signed intensity scales with magnitude, not binary", () => {
    const min = -20;
    const max = 29.3;
    const small = marketTileColor("perf_1m", -4.8, min, max);
    const large = marketTileColor("perf_1m", -20, min, max);
    expect(small).toBe(marketSignedMetricColor(-4.8, min, max));
    expect(large).toBe(marketSignedMetricColor(-20, min, max));
    expect(small).not.toBe(large);
    // A bigger loss is REDDER on the diverging ramp: −20 is further toward the
    // negative (red) end than −4.8, so the red-minus-green gap widens.
    const redness = (color: string) => parseColor(color).r - parseColor(color).g;
    expect(redness(large)).toBeGreaterThan(redness(small));
    expect(redness(small)).toBeGreaterThan(0);
  });

  test("(c) an unsigned metric (RSI) maps low→red, high→green without undefined", () => {
    const low = marketTileColor("rsi", 15, 15, 45);
    const high = marketTileColor("rsi", 45, 15, 45);
    expect(low).toBe(unsigned(15, 15, 45));
    expect(high).toBe(unsigned(45, 15, 45));
    expect(low).not.toBe(high);
    for (const color of [low, high]) {
      expect(color).toMatch(COLOR);
      expect(color).not.toMatch(/NaN|undefined/);
    }
  });

  test("(d) a sub-1 range (rel vol 0.3..0.9) returns a valid, varying colour", () => {
    const low = marketTileColor("relative_volume", 0.3, 0.3, 0.9);
    const mid = marketTileColor("relative_volume", 0.6, 0.3, 0.9);
    const high = marketTileColor("relative_volume", 0.9, 0.3, 0.9);
    for (const color of [low, mid, high]) {
      expect(color, `got ${color}`).toMatch(COLOR);
      expect(color).not.toMatch(/NaN|undefined/);
    }
    expect(low).toBe(unsigned(0.3, 0.3, 0.9));
    expect(mid).toBe(unsigned(0.6, 0.3, 0.9));
    expect(high).toBe(unsigned(0.9, 0.3, 0.9));
    expect(low).not.toBe(high);
  });

  test("(f) every metric routes through one total colour function, never a constant day-change fill", () => {
    // The canvas overrides in MarketMapView and MarketSectorTreemap must call
    // the same total helper with the selected metric, never with day change.
    for (const metric of MARKET_SIZE_METRIC_VALUES) {
      const low = marketTileColor(metric, 0.3, 0.3, 0.9);
      const high = marketTileColor(metric, 0.9, 0.3, 0.9);
      expect(low, metric).toMatch(COLOR);
      expect(high, metric).toMatch(COLOR);
      expect(low, metric).not.toMatch(/NaN|undefined/);
      expect(high, metric).not.toMatch(/NaN|undefined/);
      // Both signed and unsigned metrics traverse the same sequential ramp;
      // a constant fill means the metric was ignored.
      expect(high, `${metric} produced a constant fill`).not.toBe(low);
    }
  });
});

/**
 * The domain is the backend's universe-level aggregate (`color_domains`), not
 * a client recompute over the visible rows. Fixtures below deliberately use
 * aggregate bounds the rows would never produce, so consuming them is the
 * only way these tests pass. Absent aggregates use the disclosed fallback:
 * the visible rows' own min/max, with no clamping.
 */
describe("colour domain — backend aggregates with visible-range fallback", () => {
  const SAMPLE = [-43, -5, 0, 5, 12026];
  const CLEAN = [-8, -5, -2, 0, 2, 5, 8];
  const asStocks = (values: number[], metric = "perf_1m"): HeatmapStock[] =>
    values.map((v, i) => ({ symbol: `S${i}`, [metric]: v } as unknown as HeatmapStock));
  const AGGREGATE = { perf_1m: { min: -10, max: 10 } };

  test("(a) the aggregate domain wins even though the rows compute something else", () => {
    const domain = marketColorDomain(asStocks(SAMPLE), "perf_1m", AGGREGATE);
    expect(domain.min).toBe(-10);
    expect(domain.max).toBe(10);
    expect(domain.clampedLow).toBe(true); // visible raw min is -43
    expect(domain.clampedHigh).toBe(true); // visible raw max is 12026
    const up = marketTileColor("perf_1m", 5, domain.min, domain.max);
    const down = marketTileColor("perf_1m", -5, domain.min, domain.max);
    const redBias = (color: string) => parseColor(color).r - parseColor(color).g;
    expect(redBias(up), `up ${up} must read green`).toBeLessThan(0);
    expect(redBias(down), `down ${down} must read red`).toBeGreaterThan(0);
    expect(redBias(down) - redBias(up)).toBeGreaterThan(40);
  });

  test("(b) the absurd print saturates at the green end and the data is untouched", () => {
    const domain = marketColorDomain(asStocks(SAMPLE), "perf_1m", AGGREGATE);
    expect(marketTileColor("perf_1m", 12026, domain.min, domain.max)).toBe(marketLerpRgb(100));
    expect(domain.clampedHigh).toBe(true);
    expect(domain.max).toBeLessThan(100); // the legend cannot print +12026.5%
    const row = toTreemapRow({ ...base, symbol: "BAD", perf1m: 12026 });
    expect(row.perf_1m).toBe(12026); // colour saturates, the numeric datum is not rewritten
  });

  test("tuple and low/high bound shapes parse as aggregate domains", () => {
    const tuple = marketColorDomain(asStocks(CLEAN), "perf_1m", { perf_1m: [-3, 3] });
    expect(tuple).toMatchObject({ min: -3, max: 3, clampedLow: true, clampedHigh: true });
    const lowHigh = marketColorDomain(asStocks(CLEAN), "perf_1m", {
      perf_1m: { low: -4, high: 6 },
    });
    expect(lowHigh).toMatchObject({ min: -4, max: 6 });
  });

  test("(c) absent aggregates fall back to the visible min/max with no clamping", () => {
    const clean = marketColorDomain(asStocks(CLEAN), "perf_1m");
    expect(clean).toEqual({ min: -8, max: 8, clampedLow: false, clampedHigh: false });
    for (const value of CLEAN) {
      expect(marketTileColor("perf_1m", value, clean.min, clean.max)).toBe(
        marketSignedMetricColor(value, -8, 8),
      );
    }
    // The disclosed cost of the fallback: an outlier flattens the ramp until
    // fresh aggregates arrive — no client statistic papers over it.
    const sample = marketColorDomain(asStocks(SAMPLE), "perf_1m");
    expect(sample).toEqual({ min: -43, max: 12026, clampedLow: false, clampedHigh: false });
  });

  test("an invalid or missing-metric aggregate bound falls back to the visible range", () => {
    const nan = marketColorDomain(asStocks(CLEAN), "perf_1m", {
      perf_1m: { min: Number.NaN, max: 10 },
    });
    expect(nan).toMatchObject({ min: -8, max: 8, clampedLow: false, clampedHigh: false });
    const missing = marketColorDomain(asStocks(CLEAN), "perf_1m", { rsi: { min: 0, max: 100 } });
    expect(missing).toMatchObject({ min: -8, max: 8 });
  });

  test("an empty or non-finite universe yields a safe domain", () => {
    const domain = marketColorDomain([], "perf_1m");
    expect(domain).toEqual({ min: 0, max: 1, clampedLow: false, clampedHigh: false });
    const bad = marketColorDomain(asStocks([Number.NaN, Number.POSITIVE_INFINITY]), "perf_1m");
    expect(bad.max).toBeGreaterThanOrEqual(bad.min);
    // A present aggregate bound is used even with no visible rows to clamp.
    const aggOnly = marketColorDomain([], "perf_1m", AGGREGATE);
    expect(aggOnly).toEqual({ min: -10, max: 10, clampedLow: false, clampedHigh: false });
  });

  test("all-identical values and a degenerate aggregate bound widen to a non-degenerate domain", () => {
    const signed = marketColorDomain(asStocks([3, 3, 3]), "perf_1m");
    expect(signed.max).toBeGreaterThan(signed.min);
    const zero = marketColorDomain(asStocks([0, 0]), "perf_1m");
    expect(zero.max).toBeGreaterThan(zero.min);
    const unsigned = marketColorDomain(asStocks([500, 500], "mcap"), "mcap");
    expect(unsigned.max).toBeGreaterThan(unsigned.min);
    const degenerate = marketColorDomain(asStocks(CLEAN), "perf_1m", {
      perf_1m: { min: 4, max: 4 },
    });
    expect(degenerate.max).toBeGreaterThan(degenerate.min);
  });
});

/**
 * The shared ramp was a hump: luminance rose from neutral to about ±20% and
 * then FELL toward the "strong" ends, so a −43% crash read quieter than −20%.
 * These guards pin the market map to a true monotonic intensity scale.
 */
describe("market ramp — intensity grows with magnitude", () => {
  const fill = (v: number, metric = "perf_1m", min = -43, max = 43) =>
    marketTileColor(metric, v, min, max);

  test("(a) signed: red on negative side, green on positive side, distinct from neutral", () => {
    const neg = fill(-20);
    const pos = fill(20);
    const neutral = fill(0);
    expect(neg).not.toBe(neutral);
    expect(pos).not.toBe(neutral);
    expect(neg).not.toBe(pos);
    // The divergence is carried by hue, not luminance: red and green both sit
    // far brighter than the dark neutral midpoint.
    const redBias = (color: string) => parseColor(color).r - parseColor(color).g;
    expect(redBias(neg)).toBeGreaterThan(0);
    expect(redBias(pos)).toBeLessThan(0);
    expect(Math.abs(redBias(neutral))).toBeLessThan(10);
  });

  test("(b) unsigned: maps properly across the domain", () => {
    const low = fill(10, "rsi", 0, 100);
    const high = fill(90, "rsi", 0, 100);
    expect(low).not.toBe(high);
  });

  test("(d) every fill's label ink clears 4.5:1 against that fill", () => {
    for (const [metric, min, max, step] of [["perf_1m", -43, 43, 1], ["rsi", 0, 100, 2]] as const) {
      for (let v = min; v <= max; v += step) {
        const bg = marketTileColor(metric, v, min, max);
        const ink = marketTileTextColor(metric, v, min, max);
        const ratio = contrastRatio(ink, bg);
        expect(ratio, `${metric} ${v}: ${ink} on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

/**
 * The token-derived diverging spec: four red fades, the raised-surface
 * neutral, four green fades. Kept as literals here so the ramp cannot drift
 * without a deliberate edit to this spec and to palette.ts.
 */
const RED_GREEN_SPEC = [
  "#e5606a", "#b4515b", "#82424c", "#51333c", "#1F242D",
  "#23443d", "#27644c", "#2b835c", "#2fa36b",
] as const;

const specRgb = (hex: string): string => {
  const h = hex.replace("#", "");
  return `rgb(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)})`;
};

describe("red-green market ramp — token-derived spec", () => {
  test("(a) anchors match the diverging specification exactly", () => {
    const anchors = RED_GREEN_SPEC.map((_, i) => marketLerpRgb((i * 100) / 8));
    expect(anchors).toEqual(RED_GREEN_SPEC.map(specRgb));
  });

  test("(b) every stop gets a label ink at >= 4.5:1", () => {
    for (let i = 0; i < RED_GREEN_SPEC.length; i++) {
      const fill = marketLerpRgb((i * 100) / 8);
      const ink = pickTextColor(fill, TEXT_ON_ACCENT);
      const ratio = contrastRatio(ink, fill);
      expect(ratio, `stop ${i} ${fill}: ${ink} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
    // Midpoint is the raised surface — the neutral anchor, not a tinted hue.
    expect(marketLerpRgb(50), "ramp midpoint must be stop 4").toBe(specRgb("#1F242D"));
    const mid = specRgb(RED_GREEN_SPEC[4]!);
    const midInk = pickTextColor(mid, TEXT_ON_ACCENT);
    expect(contrastRatio(midInk, mid), `${midInk} on ${mid}`).toBeGreaterThanOrEqual(4.5);
  });

  test("signed and unsigned metrics use the SAME sequential position → ramp mapping", () => {
    const signedMin = -43;
    const signedMax = 43;
    for (let i = 0; i < RED_GREEN_SPEC.length; i++) {
      const value = signedMin + (i / 8) * (signedMax - signedMin);
      expect(marketTileColor("perf_1m", value, signedMin, signedMax), `signed anchor ${i}`).toBe(
        marketLerpRgb((i * 100) / 8),
      );
    }
    for (let i = 0; i < RED_GREEN_SPEC.length; i++) {
      const value = 10 + (i / 8) * 90;
      expect(marketTileColor("rsi", value, 10, 100), `unsigned anchor ${i}`).toBe(
        marketLerpRgb((i * 100) / 8),
      );
    }
    expect(marketTileColor("rsi", 10, 10, 100)).toBe(marketTileColor("change_pct", -43, -43, 43));
  });

  test("(d) a +12026 outlier saturates at the green end under the aggregate domain", () => {
    const values = [-43, -5, 0, 5, 12026];
    const stocks = values.map((v, i) => ({ symbol: `S${i}`, perf_1m: v } as unknown as HeatmapStock));
    // Deliberately narrower than anything the rows compute: proves consumption.
    const domain = marketColorDomain(stocks, "perf_1m", { perf_1m: { min: -10, max: 10 } });
    expect(marketTileColor("perf_1m", 12026, domain.min, domain.max)).toBe(specRgb("#2fa36b"));
    expect(domain.clampedHigh).toBe(true);
    expect(domain.max).toBeLessThan(100);
  });

  test("(f) the NSE and sector heatmaps keep their green/red fills byte-for-byte", () => {
    expect(getSignedMetricColor(-2.5, -2.5, 1.25)).toBe("rgb(168,41,50)");
    expect(getSignedMetricColor(1.25, -2.5, 1.25)).toBe("rgb(24,155,95)");
    expect(marketTileColor("perf_1m", 43, -43, 43)).toBe(specRgb("#2fa36b"));
  });
});

/** The flat map had no gate at all while the nested map had one. */
describe("flat heatmap uses the sector label gate", () => {
  const tiles = () => [
    { name: "HUGE", value: 1000, label: { color: "ink" } },
    { name: "TINY", value: 0.2, label: { color: "paper" } },
  ];

  test("(b) a flat sliver hides its whole label block at 740x765", () => {
    const out = suppressTinyFlatLabels(tiles(), 740, 765);
    const tiny = out.find((tile) => tile.name === "TINY")!;
    expect(stockTileLabelVisible(0.2, 1000.2, 740, 765)).toBe(false);
    expect((tiny.label as Record<string, unknown>).show).toBe(false);
    expect((tiny.label as Record<string, unknown>).formatter).toBeUndefined();
    expect(tiny.name).toBe("TINY"); // full identity for tooltip + click
    expect(tiny.label.color).toBe("paper"); // recolour survived as well
  });

  test("(c) a flat tile above MIN_LABEL_WIDTH_PX keeps its label on", () => {
    const out = suppressTinyFlatLabels(tiles(), 740, 765);
    const huge = out.find((tile) => tile.name === "HUGE")!;
    expect(stockTileLabelVisible(1000, 1000.2, 740, 765)).toBe(true);
    expect((huge.label as Record<string, unknown>).show).toBe(true);
    expect((huge.label as Record<string, unknown>).formatter).toBeUndefined(); // inherited full-symbol formatter
  });
});

/**
 * The real 3,598-name snapshot at 1600×1000: ECharts squarifies the largest
 * |change| tiles into wide-but-short strips (~60×34). The √(area) proxy called
 * those 46px square, so the two-line label was painted and then pixel-clipped
 * to `SO…` / `+20…`. A label must be all-or-nothing.
 */
describe("flat map labels are all-or-nothing", () => {
  const FLAT_WIDTH = 1600;
  const FLAT_HEIGHT = 1000;

  /** Rank-sized caps: a few ₹lakh-cr names and a long tail — the live shape. */
  const largeUniverse = (): MarketRow[] =>
    Array.from({ length: 3598 }, (_, i) => ({
      ...base,
      symbol: `SYN${String(i + 1).padStart(4, "0")}`,
      name: `Synthetic ${i + 1}`,
      change: i % 2 === 0 ? 2.4 : -1.8,
      marketCapCr: Math.pow(10, 1 + 4.9 * Math.pow(1 - i / 3598, 1.4)),
    }));

  const flat = (rows: MarketRow[], metric: string) => {
    const option = buildStockTreemapOption(
      rows.map((r) => toTreemapRow(r)),
      metric,
      MARKET_SIZE_METRICS,
      true,
      { ...STYLE, sortTilesByValueDesc: true },
      "metric",
    );
    const series = option.series[0] as any;
    const tiles = suppressTinyFlatLabels(series.data, FLAT_WIDTH, FLAT_HEIGHT) as any[];
    return { option, series, tiles };
  };

  /** What ECharts paints: the per-tile formatter, else the series formatter. */
  const renderLabel = (tile: any, series: any) => {
    const fmt =
      typeof tile.label?.formatter === "function" ? tile.label.formatter : series.label.formatter;
    const text = String(fmt({ name: tile.name, data: tile, value: tile.value }));
    const [symbol = "", change = ""] = text.split("\n");
    return { symbol, change, text };
  };

  test("3,598 tiles: only the largest few are labelled, and each one is complete", () => {
    const { series, tiles } = flat(largeUniverse(), "market_cap");
    const labelled = tiles.filter((tile) => tile.label.show !== false);
    // The old 38px proxy lit ~361 of them; every one was a clipped stub. The
    // gate is symbol-aware now, so the labelled set is the tiles whose
    // worst-case strip rect fits the whole symbol — more than the old 24 cap,
    // still a small fraction of the map.
    expect(labelled.length, `${labelled.length} of ${tiles.length} tiles were labelled`).toBeLessThanOrEqual(
      MAX_FLAT_LABELS,
    );
    expect(labelled.length).toBeGreaterThan(24);
    // 288 of 3,598 (8%) on this generator: the flat-topped cap curve puts
    // hundreds of tiles above the strip-fit side at 1600×1000.
    expect(labelled.length).toBeLessThan(tiles.length / 10);
    for (const tile of labelled) {
      const { symbol, change, text } = renderLabel(tile, series);
      expect(symbol, `truncated symbol on ${tile.name}`).toBe(tile.name);
      expect(text).not.toContain("…");
      expect(text).not.toContain("...");
      if (tile.label.formatter === undefined) {
        // Two-line tile: inherited formatter prints the metric too.
        expect(change, `truncated change on ${tile.name}`).toBe(tile.metricValue);
      } else {
        // Ticker-only tile: the whole symbol and nothing else.
        expect(text, `ticker-only text on ${tile.name}`).toBe(tile.name);
      }
    }
  });

  test("3,598 tiles: a label is only allowed on a tile whose strip rect fits it", () => {
    const { tiles } = flat(largeUniverse(), "market_cap");
    const total = tiles.reduce((sum, tile) => sum + tile.value, 0);
    for (const tile of tiles.filter((t) => t.label.show !== false)) {
      const side = estimatedTileHeightPx(tile.value, total, FLAT_WIDTH, FLAT_HEIGHT);
      const policy = labelPolicy(tile, {
        width: side * Math.sqrt(FLAT_LABEL_ASPECT_SAFETY),
        height: side / Math.sqrt(FLAT_LABEL_ASPECT_SAFETY),
      });
      expect(policy.show, `${tile.name} labelled outside its strip rect`).toBe(true);
      expect(tile.label.formatter === undefined, `${tile.name} formatter tier`).toBe(
        policy.lines === 2,
      );
    }
  });

  test("9 rows at 1600: every symbol and change renders in full", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({
      ...base,
      symbol: `NINE${i}`,
      name: `Nine ${i}`,
      change: 1 + i,
      marketCapCr: 1000 + i * 100,
    }));
    const { series, tiles } = flat(rows, "market_cap");
    expect(tiles).toHaveLength(9);
    const labelled = tiles.filter((tile) => tile.label.show !== false);
    expect(labelled).toHaveLength(9);
    for (const tile of labelled) {
      const { symbol, change, text } = renderLabel(tile, series);
      expect(symbol).toBe(tile.name);
      expect(change).toBe(tile.metricValue);
      expect(text).not.toMatch(/…|\.\.\./);
    }
  });

  test("labelPolicy is all-or-nothing at the clipped-strip geometry", () => {
    const tile = {
      symbol: "SOLARINDS",
      name: "Solar Industries",
      change: 20.04,
      metricValue: "+20.0%",
    };
    // The 1600px snapshot's leftmost tiles were ~60×34: the series formatter
    // painted two lines into them and ECharts clipped both to `SO…`/`+20…`.
    // 9 glyphs at 7.5px need 67.5px — the 60px strip fits neither tier.
    expect(labelPolicy(tile, { width: 60, height: 34 })).toEqual({
      show: false,
      lines: 0,
      symbol: "SOLARINDS",
      change: "+20.0%",
    });
    expect(labelPolicy(tile, { width: 120, height: 64 })).toEqual({
      show: true,
      lines: 2,
      symbol: "SOLARINDS",
      change: "+20.0%",
    });
    // Tall enough for one line but not two: ticker only, whole symbol.
    expect(labelPolicy(tile, { width: 100, height: FLAT_LABEL_MIN_HEIGHT_PX - 1 })).toEqual({
      show: true,
      lines: 1,
      symbol: "SOLARINDS",
      change: "+20.0%",
    });
    // A symbol never becomes a stub, whatever the box: the only outcomes are
    // the whole symbol or nothing.
    for (const rect of [
      { width: 0, height: 0 },
      { width: FLAT_LABEL_MIN_WIDTH_PX - 1, height: 100 },
      { width: 100, height: MIN_LABEL_LINE_HEIGHT_PX - 1 },
    ]) {
      const policy = labelPolicy(tile, rect);
      expect(policy.show).toBe(false);
      expect(policy.lines).toBe(0);
      expect(policy.symbol).toBe("SOLARINDS");
      expect(policy.symbol).not.toMatch(/…|\.\.\./);
    }
    expect(FLAT_LABEL_ASPECT_SAFETY).toBeGreaterThan(1);
    expect(MAX_FLAT_LABELS).toBe(512);
    expect(FLAT_DENSE_TILE_THRESHOLD).toBe(24);
  });

  test("ticker-only tiles keep the whole symbol through their formatter", () => {
    // Dense map (30 tiles) at 1600×1000: SBIN's √area side is ~30px — below
    // the two-line strip height (30px at √1.4 ⇒ side ≥35.5) but wide enough
    // for its 4 glyphs on one line. The formatter must return SBIN whole.
    const tiles = [
      { name: "SBIN", value: 163, label: { color: "ink" } },
      ...Array.from({ length: 29 }, (_, i) => ({
        name: `SYN${String(i).padStart(4, "0")}`,
        value: 10000,
        label: { color: "ink" },
      })),
    ];
    const out = suppressTinyFlatLabels(tiles, 1600, 1000);
    const sbin = out.find((tile) => tile.name === "SBIN")!;
    expect(sbin.label?.show).toBe(true);
    const formatter = sbin.label?.formatter as ((p: { name?: string }) => string) | undefined;
    expect(formatter, "one-line band must carry a ticker-only formatter").toBeTypeOf("function");
    expect(formatter!({ name: "SBIN" })).toBe("SBIN");
    // A filler tile is two-line: no per-tile formatter (series formatter).
    const filler = out.find((tile) => tile.name !== "SBIN")!;
    expect(filler.label?.formatter).toBeUndefined();
    // Re-suppressing the decorated tiles is a stable no-op.
    expect(suppressTinyFlatLabels(out, 1600, 1000)).toBe(out);
  });

  test("a legacy one-line formatter can never revive a 2-character stub", () => {
    const legacy = [{
      name: "MEGACAP",
      value: 1000,
      change: 9,
      metricValue: "+9.0%",
      label: { color: "#fff", formatter: (p: { name?: string }) => `{sym|${String(p.name).slice(0, 2)}}` },
    }];
    const out = suppressTinyFlatLabels(legacy as any, FLAT_WIDTH, FLAT_HEIGHT);
    expect(out[0]!.label!.formatter).toBeUndefined();
    const { series } = flat([{ ...base, symbol: "MEGACAP", change: 9 }], "market_cap");
    expect(renderLabel(out[0], series).symbol).toBe("MEGACAP");
  });

  test("every tile keeps a tooltip with symbol, full change and the active metric", () => {
    const rows = largeUniverse().slice(0, 150);
    const { option, tiles } = flat(rows, "market_cap");
    const tooltip = (option.tooltip as any).formatter as (p: { data: any }) => string;
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) {
      const html = tooltip({ data: tile });
      expect(html, `${tile.name} tooltip`).toContain(tile.name);
      expect(html, `${tile.name} change`).toContain("Change:");
      expect(html, `${tile.name} metric value`).toContain(tile.metricValue);
      expect(html, `${tile.name} metric label`).toContain(tile.metricLabel);
    }
  });
});

describe("height-aware label suppression", () => {
  // Width alone let a short tile through: 40px wide passes the old 38px gate,
  // but two lines need ~26px of height, so ECharts clipped the value to a
  // fragment like `+0.|` — which reads as data and is not.
  test("a tile wide enough but too short hides the label", () => {
    expect(MIN_LABEL_HEIGHT_PX).toBeGreaterThan(MIN_LABEL_LINE_HEIGHT_PX);
    // side length is the shared area proxy, so drive the gate directly
    expect(stockTileLabelVisible(1, 1, MIN_LABEL_WIDTH_PX, 1)).toBe(false);
    expect(MIN_LABEL_WIDTH_PX).toBeGreaterThanOrEqual(38);
  });

  test("a tile that clears both floors shows the label", () => {
    const total = 1;
    // value == total → side = √(W·H); pick a box that clears both floors
    expect(stockTileLabelVisible(1, total, 200, 200)).toBe(true);
    expect(estimatedTileHeightPx(1, total, 200, 200)).toBeGreaterThanOrEqual(
      MIN_LABEL_HEIGHT_PX,
    );
  });

  test("a tiny tile renders no label at all, never a fragment", () => {
    expect(stockTileLabelVisible(0.2, 1000.2, 1600, 900)).toBe(false);
  });

  test("one line keeps the symbol and drops the value", () => {
    const symbol = "RELIANCE";
    const value = "+2.4%";
    // Room for one line: symbol survives, value is dropped.
    const oneLine = marketTileLabelText(MIN_LABEL_LINE_HEIGHT_PX, symbol, value);
    expect(oneLine).toBe(`{sym|${symbol}}`);
    expect(oneLine).not.toContain(value);
  });

  test("both lines render when the tile is tall enough", () => {
    const text = marketTileLabelText(MIN_LABEL_HEIGHT_PX, "SBIN", "+2.4%");
    expect(text).toBe("{sym|SBIN}\n{val|+2.4%}");
  });

  test("a tile below the one-line floor renders nothing", () => {
    expect(marketTileLabelText(MIN_LABEL_LINE_HEIGHT_PX - 1, "SBIN", "+2.4%")).toBeNull();
  });

  test("no label is ever a truncated symbol", () => {
    // The contract: either the whole symbol or null. A partial ticker is worse
    // than none because it can read as a different company.
    for (const side of [0, 5, 13, 20, 26, 60]) {
      const text = marketTileLabelText(side, "BHARTIARTL", "+0.4%");
      if (text !== null) expect(text).toContain("BHARTIARTL");
    }
  });
});

describe("degenerate treemap rows and formatters", () => {
  test("shortTreemapSymbol survives a missing symbol instead of reading trim on undefined", () => {
    expect(shortTreemapSymbol(null as unknown as string)).toBe("");
    expect(shortTreemapSymbol(undefined as unknown as string)).toBe("");
    expect(shortTreemapSymbol("  RELIANCE  ")).toBe("RELIAN");
    expect(shortTreemapSymbol("BHARTIARTL")).toBe("BHARTI");
  });

  test("toTreemapRow survives a null row and a negative market cap", () => {
    const out = toTreemapRow(null as unknown as MarketRow);
    expect(out.symbol).toBe("");
    expect(out.sector).toBe("—");
    expect(out.market_cap).toBe(0);
    expect(Number.isNaN(out.price)).toBe(true);
    expect(out.rsi).toBeNull();
    const peFmt = MARKET_METRICS.find((m) => m.value === "pe_ratio")!.fmt;
    expect(peFmt(out.pe_ratio)).toBe("—");

    expect(toTreemapRow({ ...base, marketCapCr: -5000 }).market_cap).toBe(0);
    expect(
      toTreemapRow({ ...base, currency: "USD", marketCapCr: null, marketCapUsdB: -3 }, "USD")
        .market_cap,
    ).toBe(0);
    expect(toTreemapRow({ ...base, marketCapCr: 0 }).market_cap).toBe(0);
  });

  test("a missing-symbol tile tied on area does not crash the nested build or its narrow formatter", () => {
    const rows = [
      toTreemapRow({ ...base, symbol: undefined as unknown as string, change: 5 }),
      toTreemapRow({ ...base, symbol: "AAA", change: 5 }),
    ];
    let built!: ReturnType<typeof buildSectorTreemapOption>;
    expect(() => {
      built = buildSectorTreemapOption(rows, "change_pct", MARKET_SIZE_METRICS, true, STYLE, {
        width: 390,
        height: 700,
      });
    }).not.toThrow();
    expect(built.sectorCount).toBe(1);
    expect(built.stockCount).toBe(2);
    const children = built.option.series[0]!.data[0]!.children ?? [];
    expect(children.map((child) => child.name)).toEqual(expect.arrayContaining(["", "AAA"]));
    const blank = children.find((child) => child.name === "" || child.name === undefined);
    const formatter = (blank?.label as { formatter?: () => string } | undefined)?.formatter;
    expect(formatter?.()).toBe("");
  });

  test("labelPolicy survives a null rect by hiding the label", () => {
    const policy = labelPolicy(
      { symbol: "AAA", change: 1 },
      null as unknown as Parameters<typeof labelPolicy>[1],
    );
    expect(policy.show).toBe(false);
    expect(policy.symbol).toBe("AAA");
    expect(policy.change).toBe("+1.0%");
  });

  test("colour domains survive null entries and an all-equal metric", () => {
    const domain = marketColorDomain(
      [null as unknown as HeatmapStock, toTreemapRow(base) as unknown as HeatmapStock],
      "change_pct",
    );
    // Degenerate single-value domain is widened symmetrically (pad 5% of 1.25)
    // so ECharts value mapping never divides by a zero span.
    expect(domain).toEqual({ min: 1.1875, max: 1.3125, clampedLow: false, clampedHigh: false });
    expect(marketTileColor("rsi", 58.2, 58.2, 58.2)).toBe(marketLerpRgb(50));
    const options = marketMetricOptions();
    expect(usableSizeMetrics([null as unknown as HeatmapStock], options)).toEqual(options);
  });
});

/**
 * Direction A unified surface: decoupled size modes, fixed colour domains
 * on VIZ_SCALE_PNL, one Other per sector, labels gated as before.
 */
describe("unified treemap — fixed domains, size modes, single Other", () => {
  const urow = (patch: Partial<MarketRow>): MarketRow => ({ ...base, ...patch });
  const buildUnified = (
    rows: MarketRow[],
    opts: { sizeMode?: "market_cap" | "equal" | "turnover"; colorMetric?: "change_pct" | "perf_w" | "perf_1m"; groupBy?: "sector" | "none"; width?: number },
  ) =>
    buildSectorTreemapOption(
      rows.map((r) => toTreemapRow(r)),
      "change_pct",
      MARKET_SIZE_METRICS,
      true,
      { ...STYLE, sortTilesByValueDesc: false },
      { sizeMode: opts.sizeMode ?? "market_cap", colorMetric: opts.colorMetric ?? "change_pct", groupBy: opts.groupBy ?? "sector", width: opts.width },
    );
  const allTiles = (built: ReturnType<typeof buildUnified>) =>
    built.option.series[0].data.flatMap((p: any) =>
      (p.children ?? []).filter((c: any) => !c.isOther),
    ) as any[];

  test("vocabulary defaults: market cap size, 1D colour, guards reject legacy metrics", () => {
    expect(DEFAULT_TREEMAP_SIZE_MODE).toBe("market_cap");
    expect(DEFAULT_TREEMAP_COLOR_METRIC).toBe("change_pct");
    expect([...MARKET_TREEMAP_SIZE_MODES]).toEqual(["market_cap", "equal", "turnover"]);
    expect([...MARKET_TREEMAP_COLOR_METRICS]).toEqual(["change_pct", "perf_w", "perf_1m"]);
    expect(isMarketTreemapSizeMode("equal")).toBe(true);
    expect(isMarketTreemapSizeMode("rsi")).toBe(false);
    expect(isMarketTreemapColorMetric("perf_1m")).toBe(true);
    expect(isMarketTreemapColorMetric("market_cap")).toBe(false);
  });

  test("fixed domains per metric, with five tick labels each", () => {
    expect(MARKET_FIXED_COLOR_DOMAINS).toEqual({
      change_pct: { min: -3, max: 3 },
      perf_w: { min: -6, max: 6 },
      perf_1m: { min: -10, max: 10 },
    });
    expect(fixedColorDomain("change_pct")).toEqual({ min: -3, max: 3 });
    expect(fixedColorTicks("change_pct").map((t) => t.label)).toEqual([
      "-3.0%", "-1.5%", "0.0%", "+1.5%", "+3.0%",
    ]);
    expect(fixedColorTicks("perf_w").map((t) => t.label)).toEqual([
      "-6.0%", "-3.0%", "0.0%", "+3.0%", "+6.0%",
    ]);
    expect(fixedColorTicks("perf_1m").map((t) => t.label)).toEqual([
      "-10.0%", "-5.0%", "0.0%", "+5.0%", "+10.0%",
    ]);
  });

  test("saturation beyond ±max pins to the VIZ end stops; 0 and missing sit at neutral", () => {
    const hexRgb = (hex: string) =>
      `rgb(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)})`;
    expect(marketFixedTileColor("change_pct", 99)).toBe(hexRgb(VIZ_SCALE_PNL[8]!));
    expect(marketFixedTileColor("change_pct", 3)).toBe(hexRgb(VIZ_SCALE_PNL[8]!));
    expect(marketFixedTileColor("perf_1m", -500)).toBe(hexRgb(VIZ_SCALE_PNL[0]!));
    expect(marketFixedTileColor("perf_w", 0)).toBe(marketFixedLerpRgb(50));
    expect(marketFixedTileColor("perf_w", Number.NaN)).toBe(marketFixedLerpRgb(50));
    expect(marketFixedTileColor("perf_1m", 5)).toBe(marketFixedLerpRgb(75));
    expect(marketFixedTileColor("perf_1m", -5)).toBe(marketFixedLerpRgb(25));
    for (const stop of VIZ_SCALE_PNL) expect(marketFixedRampCss()).toContain(stop);
    expect(marketFixedRampCss()).not.toContain("#e5606a");
    for (let t = 0; t <= 100; t += 5) {
      const ink = marketFixedTileTextColor("change_pct", -3 + (t / 100) * 6);
      const bg = marketFixedLerpRgb(t);
      expect(contrastRatio(ink, bg), `t=${t}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("equal sizing gives every tile area 1 regardless of cap or change", () => {
    const built = buildUnified(
      [
        urow({ symbol: "BIG", change: 9, marketCapCr: 1_000_000 }),
        urow({ symbol: "SMALL", change: -9, marketCapCr: 10 }),
      ],
      { sizeMode: "equal" },
    );
    const tiles = allTiles(built);
    expect(tiles.map((t) => t.value)).toEqual([1, 1]);
    expect(tiles.every((t) => t.sizeMissing === false)).toBe(true);
  });

  test("market-cap sizing uses cap value and sector total is the sum incl. Other", () => {
    const rows = Array.from({ length: 23 }, (_, i) =>
      urow({ symbol: `S${i}`, name: `S${i}`, sector: "Energy", marketCapCr: (i + 1) * 1000 }),
    );
    const built = buildUnified(rows, { sizeMode: "market_cap" });
    const tiles = allTiles(built);
    expect(tiles[0].value).toBe(23 * 1000 * 1e7);
    const sector = built.option.series[0].data[0]!;
    const other = sector.children!.find((c: any) => c.isOther)!;
    expect(other.name).toBe("Other (3)");
    expect(built.otherBlockCount).toBe(1);
    expect(sector.value).toBe(
      rows.reduce((s, r) => s + (r.marketCapCr ?? 0) * 1e7, 0),
    );
    expect(sector.children!.reduce((s: number, c: any) => s + c.value, 0)).toBe(sector.value);
  });

  test("turnover sizing: valueTraded, volume×close fallback, missing at epsilon with flag", () => {
    expect(rowTurnover({ valueTraded: 5000, volume: 10, close: 100 })).toBe(5000);
    expect(rowTurnover({ valueTraded: null, volume: 10, close: 100 })).toBe(1000);
    expect(rowTurnover({ valueTraded: null, volume: null, close: 100 })).toBeNull();
    expect(toTreemapRow(urow({ valueTraded: 7000 })).turnover).toBe(7000);
    expect(toTreemapRow(urow({ valueTraded: null, volume: 7, close: 200 })).turnover).toBe(1400);

    const built = buildUnified(
      [
        urow({ symbol: "BIG", valueTraded: 10_000, volume: null }),
        urow({ symbol: "FALLBACK", valueTraded: null, volume: 10, close: 100 }),
        urow({ symbol: "MISSING", valueTraded: null, volume: null, close: null }),
      ],
      { sizeMode: "turnover" },
    );
    const tiles = allTiles(built);
    const byName = Object.fromEntries(tiles.map((t) => [t.name, t]));
    expect(byName.BIG.value).toBe(10_000);
    expect(byName.FALLBACK.value).toBe(1000);
    // Smallest positive is 1000, so the missing tile floors at 1% of it.
    expect(byName.MISSING.value).toBe(10);
    expect(byName.MISSING.sizeMissing).toBe(true);
    expect(byName.BIG.sizeMissing).toBe(false);
    expect(treemapTileSize(toTreemapRow(urow({ valueTraded: null, volume: null })), "turnover")).toBeNull();
    const tooltip = (built.option.tooltip as any).formatter as (p: any) => string;
    expect(tooltip({ data: byName.MISSING })).toContain("(missing)");
    expect(tooltip({ data: byName.BIG })).toContain("Turnover:");
  });

  test("label line 2 is the COLOUR metric, area stays the size mode", () => {
    const built = buildUnified(
      [urow({ symbol: "A", marketCapCr: 500_000, change: -4, perfW: 2, perf1m: 7.5 })],
      { sizeMode: "market_cap", colorMetric: "perf_1m" },
    );
    const tile = allTiles(built)[0];
    expect(tile.value).toBe(500_000 * 1e7);
    expect(tile.metricLabel).toBe("1M Return");
    expect(tile.metricValue).toBe("+7.5%");
    expect(tile.colorNumeric).toBe(7.5);
    expect(tile.metricNumeric).toBe(7.5);
  });

  test("missing colour metric keeps the tile at neutral, never dropped", () => {
    const built = buildUnified(
      [
        urow({ symbol: "HAVE", perf1m: 5 }),
        urow({ symbol: "MISS", perf1m: null }),
      ],
      { sizeMode: "equal", colorMetric: "perf_1m" },
    );
    const tiles = allTiles(built);
    expect(tiles.map((t) => t.name).sort()).toEqual(["HAVE", "MISS"]);
    const miss = tiles.find((t) => t.name === "MISS")!;
    expect(miss.colorNumeric).toBeNull();
    expect(miss.metricValue).toBe("—");
    expect(miss.itemStyle.color).toBeTruthy();
  });

  test("group none: one hidden root, every tile present, no Other, no breadcrumb", () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      urow({ symbol: `S${String(i).padStart(2, "0")}`, sector: i < 13 ? "Energy" : "IT", marketCapCr: (25 - i) * 1000 }),
    );
    const built = buildUnified(rows, { sizeMode: "market_cap", groupBy: "none" });
    const parents = built.option.series[0].data;
    expect(parents).toHaveLength(1);
    expect(parents[0]!.name).toBe("");
    const children = parents[0]!.children!;
    expect(children).toHaveLength(25);
    expect(children.every((c: any) => !c.isOther)).toBe(true);
    expect(children[0]!.value).toBeGreaterThan(children[24]!.value);
    expect(built.stockCount).toBe(25);
    expect(built.sectorCount).toBe(2);
    expect(built.otherBlockCount).toBe(0);
    const series = built.option.series[0] as any;
    expect(series.breadcrumb.show).toBe(false);
    expect(series.levels[1].upperLabel).toMatchObject({ show: false, height: 0 });
  });

  test("unified sliver tile hides its label via the same rect-fit gate", () => {
    const built = buildUnified(
      [
        urow({ symbol: "HUGE", marketCapCr: 1_805_376 }),
        urow({ symbol: "TINY", marketCapCr: 12 }),
      ],
      { sizeMode: "market_cap", width: 1600 },
    );
    const tiles = allTiles(built);
    expect(tiles.find((t) => t.name === "TINY").label.show).toBe(false);
    expect(tiles.find((t) => t.name === "HUGE").label.show).toBe(true);
  });
});
