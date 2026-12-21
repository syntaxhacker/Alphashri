// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import {
  buildMarketFilterChips,
  buildSnapshotFilterParams,
  CAP_TIERS,
  capTierOptions,
  clearDeepValuePresetPatch,
  clearMarketFilterChip,
  clearMoverPresetPatch,
  countActiveMarketFilters,
  countByCapTier,
  deepValuePresetActive,
  defaultMarketFilters,
  DEFAULT_MARKET_SORT,
  DEEP_VALUE_PRESET,
  marketSectorOptions,
  marketSectors,
  mergeMoverPresetFilters,
  MOVER_MIN_MCAP_CR,
  MOVER_PRESETS,
  moverFloorLabel,
  resetUniverseSpecificFilters,
  sortMarketRows,
  MARKET_SORT_OPTIONS,
  type MarketFilterState,
  type MoverPreset,
} from "./marketFilters";
import type { MarketRow } from "../../types/marketScreener";
import {
  MARKET_UNIVERSE_DESCRIPTORS,
  capTierLabel as descriptorCapTierLabel,
  marketUniverseDescriptor,
} from "../../config/marketUniverses";

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Ltd`,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1.0,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: 95,
    sma50: 90,
    sma200: 80,
    perfW: 1,
    perf1m: 2,
    high52w: 120,
    low52w: 60,
    pos52w: 66,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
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
    fno: false,
    etf: false,
    ...overrides,
  };
}

const ROWS: MarketRow[] = [
  row("LARGECO", {
    name: "Largeco Energy",
    sector: "Energy",
    close: 3000,
    change: 2.5,
    relativeVolume: 2.2,
    marketCapCr: 200000,
    capTier: "large",
    rsi: 68,
    sma20: 2900,
    sma50: 2800,
    sma200: 2500,
    perfW: 4,
    perf1m: 9,
    pos52w: 91,
    fno: true,
  }),
  row("MIDCO", {
    name: "Midco Software",
    sector: "IT",
    close: 450,
    change: 0.4,
    relativeVolume: 1.1,
    marketCapCr: 15000,
    capTier: "mid",
    rsi: 44,
    perfW: 1.5,
    perf1m: 3,
    pos52w: 40,
    fno: true,
  }),
  row("SMALLCO", {
    name: "Smallco Pharma",
    sector: "Pharma",
    close: 80,
    change: -3.2,
    relativeVolume: 3.5,
    marketCapCr: 800,
    capTier: "small",
    rsi: 32,
    sma20: 90,
    sma50: 95,
    sma200: 110,
    perfW: -5,
    perf1m: -8,
    pos52w: 12,
  }),
  row("ETFCO", {
    name: "Nifty 50 ETF",
    sector: null,
    close: 265,
    change: 0.1,
    relativeVolume: 0.6,
    marketCapCr: 5000,
    capTier: "micro",
    rsi: 51,
    perfW: 0.5,
    perf1m: 1.1,
    pos52w: 55,
    etf: true,
  }),
];

function filters(patch: Partial<MarketFilterState> = {}): MarketFilterState {
  return { ...defaultMarketFilters(), ...patch };
}

// Filtering itself is server-owned now (backend tests cover predicate/NaN
// semantics); these tests pin only the state → Query-param translation and
// the retained client-side sort comparators.
describe("buildSnapshotFilterParams", () => {
  test("default filters produce no params", () => {
    expect(buildSnapshotFilterParams(defaultMarketFilters())).toEqual({});
    expect(buildSnapshotFilterParams(defaultMarketFilters(), "us")).toEqual({});
  });

  test("search passes through as trimmed q; blank search is omitted", () => {
    expect(buildSnapshotFilterParams(filters({ search: "reliance" }))).toEqual({ q: "reliance" });
    expect(buildSnapshotFilterParams(filters({ search: "  Reliance  " }))).toEqual({
      q: "Reliance",
    });
    expect(buildSnapshotFilterParams(filters({ search: "   " }))).toEqual({});
  });

  // Each numeric bound maps to exactly one `<field>_min`/`_max` param.
  const NUMERIC_CASES: [Partial<MarketFilterState>, Record<string, string>][] = [
    [{ priceMin: 100 }, { price_min: "100" }],
    [{ priceMax: 2000 }, { price_max: "2000" }],
    [{ dayChangeMin: -2 }, { change_min: "-2" }],
    [{ dayChangeMax: 9 }, { change_max: "9" }],
    [{ mcapMinCr: 5000 }, { mcap_min: "5000" }],
    [{ mcapMaxCr: 90000 }, { mcap_max: "90000" }],
    [{ rsiMin: 30 }, { rsi_min: "30" }],
    [{ rsiMax: 70 }, { rsi_max: "70" }],
    [{ relVolMin: 1.5 }, { relvol_min: "1.5" }],
    [{ relVolMax: 6 }, { relvol_max: "6" }],
    [{ gapMin: 3 }, { gap_min: "3" }],
    [{ gapMax: -3 }, { gap_max: "-3" }],
    [{ rangeVsAtrMin: 2 }, { range_vs_atr_min: "2" }],
    [{ to52wHighMin: -5 }, { to_52w_high_min: "-5" }],
    [{ to52wHighMax: 0.5 }, { to_52w_high_max: "0.5" }],
    [{ from52wLowMin: -0.5 }, { from_52w_low_min: "-0.5" }],
    [{ from52wLowMax: 5 }, { from_52w_low_max: "5" }],
    [{ volumeMin: 1000 }, { volume_min: "1000" }],
    [{ valueTradedMin: 5000 }, { value_traded_min: "5000" }],
    [{ peMax: 18 }, { pe_max: "18" }],
    [{ psMax: 2 }, { ps_max: "2" }],
    [{ pbMax: 3 }, { pb_max: "3" }],
    [{ roeMin: 15 }, { roe_min: "15" }],
    [{ divYieldMin: 1 }, { div_yield_min: "1" }],
    [{ fcfYieldMin: 0 }, { fcf_yield_min: "0" }],
    [{ debtToEquityMax: 1.5 }, { debt_to_equity_max: "1.5" }],
    [{ revYoyMin: 10 }, { rev_yoy_min: "10" }],
    [{ epsYoyMin: 10 }, { eps_yoy_min: "10" }],
  ];

  test("every numeric bound maps to its backend param name", () => {
    for (const [patch, expected] of NUMERIC_CASES) {
      expect(buildSnapshotFilterParams(filters(patch))).toEqual(expected);
    }
  });

  test("zero and negative bounds are sent, not dropped as falsy", () => {
    expect(buildSnapshotFilterParams(filters({ to52wHighMin: 0, from52wLowMax: 0 }))).toEqual({
      to_52w_high_min: "0",
      from_52w_low_max: "0",
    });
  });

  // Snapshot ships fcf_yield as a ratio (fcf/mcap: 5e9/1e11 = 0.05 in
  // tests/api/test_market_screen.py), while the user types percent (5 = 5%,
  // labelled "%"). The builder is the only place the units meet — sending
  // "5" would require 500% FCF yield and silently empty the board.
  test("fcfYieldMin is percent in state but ratio on the wire", () => {
    expect(buildSnapshotFilterParams(filters({ fcfYieldMin: 5 }))).toEqual({
      fcf_yield_min: "0.05",
    });
    expect(buildSnapshotFilterParams(filters({ fcfYieldMin: 1.5 }))).toEqual({
      fcf_yield_min: "0.015",
    });
    expect(buildSnapshotFilterParams(filters({ fcfYieldMin: -2 }))).toEqual({
      fcf_yield_min: "-0.02",
    });
    expect(buildSnapshotFilterParams(filters({ fcfYieldMin: 0 }))).toEqual({
      fcf_yield_min: "0",
    });
    // Raw 0.07/100 stringifies 1ulp high ("0.0007000000000000001"), which
    // would exclude a row exactly on the inclusive backend bound.
    expect(buildSnapshotFilterParams(filters({ fcfYieldMin: 0.07 }))).toEqual({
      fcf_yield_min: "0.0007",
    });
    // The chip still shows the percent the user entered.
    expect(buildMarketFilterChips(filters({ fcfYieldMin: 5 }))).toEqual([
      { key: "fcfYield", label: "FCF yield ≥ 5%" },
    ]);
  });

  test("non-finite bounds are omitted", () => {
    expect(
      buildSnapshotFilterParams(
        filters({ rsiMin: Number.NaN, priceMax: Number.POSITIVE_INFINITY }),
      ),
    ).toEqual({});
  });

  test("sector-percentile gates map to the value_scan wire names", () => {
    expect(
      buildSnapshotFilterParams(filters({ pePctMax: 0.35, roePctMin: 0.55, dePctMax: 0.3 })),
    ).toEqual({ pe_pct_max: "0.35", roe_pct_min: "0.55", de_pct_max: "0.3" });
    expect(buildSnapshotFilterParams(filters(DEEP_VALUE_PRESET))).toEqual({
      pe_pct_max: "0.35",
      roe_pct_min: "0.55",
    });
  });

  test("SMA and F&O switches are only sent when on", () => {
    expect(
      buildSnapshotFilterParams(
        filters({ aboveSma20: true, aboveSma50: true, aboveSma200: true, fnoOnly: true }),
      ),
    ).toEqual({ above_sma20: "true", above_sma50: "true", above_sma200: "true", fno_only: "true" });
    expect(buildSnapshotFilterParams(defaultMarketFilters())).toEqual({});
  });

  test("sectors and cap tiers are comma-joined; cap tiers sorted for a stable URL", () => {
    expect(buildSnapshotFilterParams(filters({ sectors: ["IT", "Pharma"] }))).toEqual({
      sectors: "IT,Pharma",
    });
    expect(buildSnapshotFilterParams(filters({ capTiers: new Set(["mid", "large"]) }))).toEqual({
      cap_tiers: "large,mid",
    });
    expect(buildSnapshotFilterParams(filters({ sectors: [], capTiers: new Set() }))).toEqual({});
  });

  test("a full combination maps every active field at once", () => {
    const params = buildSnapshotFilterParams(
      filters({
        search: "midco",
        capTiers: new Set(["large"]),
        priceMin: 100,
        dayChangeMin: 2,
        mcapMinCr: 5000,
        rsiMin: 30,
        relVolMin: 1.5,
        gapMin: 3,
        peMax: 18,
        roePctMin: 0.55,
        aboveSma200: true,
        sectors: ["Energy"],
      }),
    );
    expect(params).toEqual({
      q: "midco",
      cap_tiers: "large",
      price_min: "100",
      change_min: "2",
      mcap_min: "5000",
      rsi_min: "30",
      relvol_min: "1.5",
      gap_min: "3",
      pe_max: "18",
      roe_pct_min: "0.55",
      above_sma200: "true",
      sectors: "Energy",
    });
  });

  // Pinned US-floor decision: mcap_min is universe-native on the backend, so
  // the preset's 500 (₹ Cr) must never be sent as $500B for the US universe.
  // No conversion is invented — the params are omitted for USD universes.
  test("mcap params are India-only: omitted for the US universe", () => {
    const state = filters({ mcapMinCr: MOVER_MIN_MCAP_CR, mcapMaxCr: 90000, gapMin: 3 });
    expect(buildSnapshotFilterParams(state, "all_equity")).toEqual({
      mcap_min: "500",
      mcap_max: "90000",
      gap_min: "3",
    });
    expect(buildSnapshotFilterParams(state, "us")).toEqual({ gap_min: "3" });
    expect(buildSnapshotFilterParams(state, "nifty50")).toMatchObject({ mcap_min: "500" });
  });

  test("sort is a view control and never becomes a filter param", () => {
    expect(buildSnapshotFilterParams(filters({ sort: "rsi_desc" }))).toEqual({});
  });
});

describe("buildSnapshotFilterParams — search tokens (symbols)", () => {
  test("tokens emit symbols= uppercased and deduped, and omit q even with search text", () => {
    expect(
      buildSnapshotFilterParams(filters({ search: "rel" }), "all_equity", {
        symbols: ["reliance", "TCS", " Reliance ", ""],
      }),
    ).toEqual({ symbols: "RELIANCE,TCS" });
  });

  test("no tokens keeps the free-text q path unchanged", () => {
    expect(buildSnapshotFilterParams(filters({ search: "rel" }))).toEqual({ q: "rel" });
    expect(buildSnapshotFilterParams(filters({ search: "rel" }), "all_equity", { symbols: [] })).toEqual({
      q: "rel",
    });
    expect(
      buildSnapshotFilterParams(filters({ search: "rel" }), "all_equity", { symbols: ["  ", ""] }),
    ).toEqual({ q: "rel" });
  });

  test("tokens AND with other filter params (mover preset bounds coexist)", () => {
    const gapUp = MOVER_PRESETS.find((preset) => preset.id === "gapUp")!;
    expect(
      buildSnapshotFilterParams(applyPreset(gapUp), "all_equity", { symbols: ["GAPUP"] }),
    ).toEqual({ symbols: "GAPUP", mcap_min: "500", gap_min: "3" });
  });

  test("more than the backend cap of 20 tokens emits only the first 20", () => {
    const tokens = Array.from({ length: 25 }, (_, i) => `SYM${i + 1}`);
    const params = buildSnapshotFilterParams(defaultMarketFilters(), "all_equity", { symbols: tokens });
    expect(params.symbols).toBe(tokens.slice(0, 20).join(","));
    expect(params).not.toHaveProperty("q");
  });
});

describe("sortMarketRows (retained comparators)", () => {
  test("default sort is market cap desc", () => {
    expect(defaultMarketFilters().sort).toBe("mcap_desc");
    const divergent = [
      row("DAYWINNER", { change: 9, marketCapCr: 100 }),
      row("CAPWINNER", { change: 1, marketCapCr: 99999 }),
    ];
    expect(sortMarketRows(divergent, "mcap_desc").map((r) => r.symbol)).toEqual([
      "CAPWINNER",
      "DAYWINNER",
    ]);
  });

  test("sorts by RSI, symbol and market cap", () => {
    expect(sortMarketRows(ROWS, "rsi_desc").map((r) => r.symbol)).toEqual([
      "LARGECO",
      "ETFCO",
      "MIDCO",
      "SMALLCO",
    ]);
    expect(sortMarketRows(ROWS, "symbol_asc").map((r) => r.symbol)).toEqual([
      "ETFCO",
      "LARGECO",
      "MIDCO",
      "SMALLCO",
    ]);
    expect(sortMarketRows(ROWS, "mcap_desc").map((r) => r.symbol)).toEqual([
      "LARGECO",
      "MIDCO",
      "ETFCO",
      "SMALLCO",
    ]);
    expect(sortMarketRows(ROWS, "day_asc").map((r) => r.symbol)).toEqual([
      "SMALLCO",
      "ETFCO",
      "MIDCO",
      "LARGECO",
    ]);
  });

  test("nulls sort last regardless of direction; input is not mutated", () => {
    const rows = [
      row("A", { change: null }),
      row("B", { change: 5 }),
      row("C", { change: -1 }),
    ];
    expect(sortMarketRows(rows, "day_desc").map((r) => r.symbol)).toEqual(["B", "C", "A"]);
    expect(sortMarketRows(rows, "day_asc").map((r) => r.symbol)).toEqual(["C", "B", "A"]);
    expect(rows.map((r) => r.symbol)).toEqual(["A", "B", "C"]);
  });

  test("every sort key has a comparator and every preset sort is offered", () => {
    for (const option of MARKET_SORT_OPTIONS) {
      expect(sortMarketRows(ROWS, option.value)).toHaveLength(ROWS.length);
    }
    for (const preset of MOVER_PRESETS) {
      expect(MARKET_SORT_OPTIONS.map((o) => o.value)).toContain(preset.sort);
    }
  });

  test("empty input yields empty output", () => {
    expect(sortMarketRows([], "day_desc")).toEqual([]);
  });
});

describe("ETF cap tier", () => {
  const ETF_ROW = row("NIFTYBEES", {
    name: "Nifty BeES",
    sector: null,
    etf: true,
    capTier: "etf",
    marketCapCr: null,
  });
  const MICRO_EQUITY = row("MICROCO", {
    name: "Microcap Equity",
    capTier: "micro",
    marketCapCr: 150,
    etf: false,
  });

  test("etf is a selectable tier with its own chip; micro stays micro", () => {
    expect(CAP_TIERS).toContain("etf");
    expect(buildMarketFilterChips(filters({ capTiers: new Set(["etf"]) }))).toEqual([
      { key: "capTier:etf", label: "Cap: ETF" },
    ]);
    expect(buildSnapshotFilterParams(filters({ capTiers: new Set(["etf"]) }))).toEqual({
      cap_tiers: "etf",
    });
    expect(capTierOptions("all_equity").map((o) => o.value)).toContain("etf");
    expect(countByCapTier([ETF_ROW, MICRO_EQUITY])).toEqual({ etf: 1, micro: 1 });
    expect(MICRO_EQUITY.capTier).toBe("micro");
    expect(ETF_ROW.etf).toBe(true);
  });
});

describe("marketSectors / countByCapTier", () => {
  test("sectors are distinct and sorted, blanks dropped", () => {
    expect(marketSectors(ROWS)).toEqual(["Energy", "IT", "Pharma"]);
  });

  test("tier counts exclude missing tiers", () => {
    expect(countByCapTier(ROWS)).toEqual({ large: 1, mid: 1, small: 1, micro: 1 });
  });
});

describe("buildMarketFilterChips", () => {
  test("default filters produce no chips", () => {
    expect(buildMarketFilterChips(defaultMarketFilters())).toEqual([]);
    expect(countActiveMarketFilters(defaultMarketFilters())).toBe(0);
  });

  // The RangeInput hands back `null`/`undefined` interchangeably when an end is
  // cleared. A chip builder that only tests `=== null` let `undefined` reach
  // `fmtNum`, which threw and blanked the whole panel behind the boundary.
  test("a cleared range end never throws", () => {
    const undef = filters({
      priceMin: undefined as unknown as null,
      priceMax: undefined as unknown as null,
      dayChangeMin: undefined as unknown as null,
      mcapMinCr: undefined as unknown as null,
      rsiMin: undefined as unknown as null,
      relVolMin: undefined as unknown as null,
    });
    expect(() => buildMarketFilterChips(undef)).not.toThrow();
    expect(buildMarketFilterChips(undef)).toEqual([]);
    expect(countActiveMarketFilters(undef)).toBe(0);
  });

  test("a half-cleared range still renders one bound", () => {
    const chips = buildMarketFilterChips(
      filters({ priceMin: 100, priceMax: undefined as unknown as null }),
    );
    expect(chips.find((c) => c.key === "price")?.label).toBe("LTP ≥ 100");
  });

  test("a non-finite bound renders a dash instead of throwing", () => {
    const chips = buildMarketFilterChips(
      filters({ rsiMin: Number.NaN as unknown as null, rsiMax: 70 }),
    );
    expect(chips.find((c) => c.key === "rsi")?.label).toBe("RSI ≤ 70");
  });

  test("every filter produces a removable chip", () => {
    const chips = buildMarketFilterChips(
      filters({
        search: "reliance",
        capTiers: new Set(["large", "mid"]),
        priceMin: 100,
        priceMax: 2000,
        dayChangeMin: 2,
        dayChangeMax: 9,
        mcapMinCr: 5000,
        rsiMin: 30,
        rsiMax: 70,
        relVolMin: 1.5,
        aboveSma20: true,
        aboveSma50: true,
        aboveSma200: true,
        fnoOnly: true,
        sectors: ["Energy"],
      }),
    );
    expect(chips.map((c) => c.key)).toEqual([
      "search",
      "capTier:large",
      "capTier:mid",
      "price",
      "day",
      "mcap",
      "rsi",
      "relvol",
      "sma20",
      "sma50",
      "sma200",
      "fno",
      "sector:Energy",
    ]);
    expect(countActiveMarketFilters(filters({ rsiMin: 30, fnoOnly: true }))).toBe(2);
  });

  test("one chip per selected sector", () => {
    expect(buildMarketFilterChips(filters({ sectors: ["IT", "Pharma"] }))).toEqual([
      { key: "sector:IT", label: "Sector: IT" },
      { key: "sector:Pharma", label: "Sector: Pharma" },
    ]);
    expect(countActiveMarketFilters(filters({ sectors: ["IT", "Pharma"] }))).toBe(2);
  });

  // Spotlight dimensions: applied client-side via the panel, but they live on
  // MarketFilterState, so they must chip/count/remove exactly like sectors.
  test("one chip per selected theme, none when themes are inactive", () => {
    expect(buildMarketFilterChips(filters({ themes: ["AI picks", "Banks"] }))).toEqual([
      { key: "theme:AI picks", label: "Theme: AI picks" },
      { key: "theme:Banks", label: "Theme: Banks" },
    ]);
    expect(countActiveMarketFilters(filters({ themes: ["AI picks", "Banks"] }))).toBe(2);
    for (const inactive of [undefined, []] as const) {
      const keys = buildMarketFilterChips(filters({ themes: inactive })).map((c) => c.key);
      expect(keys.some((k) => k.startsWith("theme:"))).toBe(false);
    }
  });

  test("an indexId renders one chip carrying the raw id, none while inactive", () => {
    expect(buildMarketFilterChips(filters({ indexId: "nifty50" }))).toEqual([
      { key: "index:nifty50", label: "Index: nifty50" },
    ]);
    expect(countActiveMarketFilters(filters({ indexId: "nifty50" }))).toBe(1);
    for (const inactive of [undefined, null, ""] as const) {
      const keys = buildMarketFilterChips(filters({ indexId: inactive })).map((c) => c.key);
      expect(keys.some((k) => k.startsWith("index:"))).toBe(false);
    }
  });

  test("theme and index chips sit with the sector chips and count as active filters", () => {
    const f = filters({ sectors: ["IT"], themes: ["Banks"], indexId: "nifty50" });
    expect(buildMarketFilterChips(f).map((c) => c.key)).toEqual([
      "sector:IT",
      "theme:Banks",
      "index:nifty50",
    ]);
    expect(countActiveMarketFilters(f)).toBe(3);
  });

  test("removing a theme chip clears only that theme; removing the index chip clears indexId", () => {
    const f = filters({ sectors: ["IT"], themes: ["AI picks", "Banks"], indexId: "nifty50" });

    const withoutTheme = clearMarketFilterChip(f, "theme:AI picks");
    expect(withoutTheme.themes).toEqual(["Banks"]);
    expect(withoutTheme.sectors).toEqual(["IT"]);
    expect(withoutTheme.indexId).toBe("nifty50");
    expect(buildMarketFilterChips(withoutTheme).map((c) => c.key)).toEqual([
      "sector:IT",
      "theme:Banks",
      "index:nifty50",
    ]);

    const withoutIndex = clearMarketFilterChip(f, "index:nifty50");
    expect(withoutIndex.indexId).toBeNull();
    expect(withoutIndex.themes).toEqual(["AI picks", "Banks"]);
    expect(buildMarketFilterChips(withoutIndex).some((c) => c.key.startsWith("index:"))).toBe(false);

    // A stale/unknown theme key is a no-op, not a corrupt state.
    expect(clearMarketFilterChip(f, "theme:Retired").themes).toEqual(["AI picks", "Banks"]);
  });

  test("one-sided ranges and sort exclusion", () => {
    const chips = buildMarketFilterChips(
      filters({ priceMin: 10, dayChangeMax: -2, rsiMax: 80, sort: "rsi_desc" }),
    );
    const keys = chips.map((c) => c.key);
    expect(keys).toContain("price");
    expect(keys).toContain("day");
    expect(keys).toContain("rsi");
    expect(keys).not.toContain("sort");
  });

  test("chip labels are human readable", () => {
    const chips = buildMarketFilterChips(filters({ mcapMinCr: 5000, aboveSma200: true }));
    expect(chips.map((c) => c.label)).toEqual(["MCap ≥ 5000 Cr", "Above SMA 200"]);
  });

  test("a max-only MCap bound renders its own chip and is removable by key", () => {
    expect(buildMarketFilterChips(filters({ mcapMaxCr: 90000 }))).toEqual([
      { key: "mcap", label: "MCap ≤ 90000 Cr" },
    ]);
    expect(countActiveMarketFilters(filters({ mcapMaxCr: 90000 }))).toBe(1);
    expect(clearMarketFilterChip(filters({ mcapMaxCr: 90000 }), "mcap").mcapMaxCr).toBeNull();
  });

  test("a max-only RelVol bound renders its own chip", () => {
    expect(buildMarketFilterChips(filters({ relVolMax: 3 }))).toEqual([
      { key: "relvol", label: "RelVol ≤ 3" },
    ]);
  });

  test("a two-ended MCap or RelVol range reads as one range chip", () => {
    expect(buildMarketFilterChips(filters({ mcapMinCr: 5000, mcapMaxCr: 90000 }))).toEqual([
      { key: "mcap", label: "MCap 5000–90000 Cr" },
    ]);
    expect(buildMarketFilterChips(filters({ relVolMin: 1.5, relVolMax: 6 }))).toEqual([
      { key: "relvol", label: "RelVol 1.5–6" },
    ]);
  });
});

describe("universe descriptors in filters", () => {
  const US_ROWS: MarketRow[] = [
    row("NVDA", {
      currency: "USD",
      marketCapCr: null,
      marketCapUsdB: 46200,
      capTier: "large",
      sector: "Semiconductors",
    }),
    row("LLY", {
      currency: "USD",
      marketCapCr: null,
      marketCapUsdB: 7800,
      capTier: "mid",
      sector: "Pharmaceuticals",
    }),
    row("SMALL", {
      currency: "USD",
      marketCapCr: null,
      marketCapUsdB: 0.5,
      capTier: "small",
      sector: "Software",
    }),
  ];

  test("capTierOptions emits every tier the descriptor declares, in order, with a label", () => {
    for (const universe of MARKET_UNIVERSE_DESCRIPTORS.map((d) => d.value)) {
      const descriptor = marketUniverseDescriptor(universe);
      const declared = Object.keys(descriptor.capTiers);
      const options = capTierOptions(universe);
      expect(options.map((o) => o.value)).toEqual(declared);
      for (const option of options) {
        expect(option.label.trim().length).toBeGreaterThan(0);
        expect(option.label).toBe(descriptorCapTierLabel(option.value, descriptor));
      }
    }
  });

  test("CAP_TIERS and the descriptor union are one vocabulary", () => {
    const derived = [
      ...new Set(MARKET_UNIVERSE_DESCRIPTORS.flatMap((d) => Object.keys(d.capTiers))),
    ].sort();
    expect([...CAP_TIERS].sort()).toEqual(derived);

    const india = marketUniverseDescriptor("all_equity");
    const sizeTiers = Object.entries(india.capTiers)
      .filter(([, range]) => !range.category)
      .map(([tier]) => tier);
    expect(sizeTiers.length).toBeGreaterThanOrEqual(4);
    for (const tier of sizeTiers) expect(CAP_TIERS).toContain(tier);
  });

  test("class tiers come from the descriptor flag, so adding one needs no rail edit", () => {
    const india = marketUniverseDescriptor("all_equity");
    const declaredClasses = Object.entries(india.capTiers)
      .filter(([, range]) => range.category)
      .map(([tier]) => tier);
    expect(capTierOptions("all_equity").filter((o) => o.category).map((o) => o.value)).toEqual(
      declaredClasses,
    );
    expect(declaredClasses.length).toBeGreaterThan(0);
    expect(capTierOptions("us").some((o) => o.category)).toBe(false);
  });

  test("the cap-range chip is India-only: no USD chip for a bound the snapshot drops", () => {
    // mcap_min/max are omitted for USD universes (US-floor decision), so a
    // "$x B" chip would claim a filter that is never applied.
    expect(buildMarketFilterChips(filters({ mcapMinCr: 10 }), "us")).toEqual([]);
    expect(buildMarketFilterChips(filters({ mcapMinCr: 500, mcapMaxCr: 2000 }), "us")).toEqual([]);
    expect(countActiveMarketFilters(filters({ mcapMaxCr: 200 }), "us")).toBe(0);
    expect(buildMarketFilterChips(filters({ mcapMinCr: 5000 }))).toEqual([
      { key: "mcap", label: "MCap ≥ 5000 Cr" },
    ]);
  });

  test("cap-tier chips show the US threshold", () => {
    expect(buildMarketFilterChips(filters({ capTiers: new Set(["large"]) }), "us")).toEqual([
      { key: "capTier:large", label: "Cap: Large 10–200B" },
    ]);
  });

  test("mcap_desc sorts US rows by $B", () => {
    expect(sortMarketRows(US_ROWS, "mcap_desc").map((r) => r.symbol)).toEqual([
      "NVDA",
      "LLY",
      "SMALL",
    ]);
  });

  test("sector options are derived from the loaded US rows only", () => {
    expect(marketSectorOptions(US_ROWS)).toEqual([
      { value: "Pharmaceuticals", label: "Pharmaceuticals" },
      { value: "Semiconductors", label: "Semiconductors" },
      { value: "Software", label: "Software" },
    ]);
    expect(marketSectorOptions(US_ROWS).map((o) => o.value)).not.toContain("Banking");
  });

  test("reset drops unit-bound and India-specific filters but keeps unit-neutral ones", () => {
    const before = filters({
      priceMin: 100,
      mcapMinCr: 5000,
      capTiers: new Set(["large"]),
      sectors: ["IT"],
      fnoOnly: true,
      rsiMin: 40,
      relVolMax: 5,
      aboveSma200: true,
      dayChangeMin: -2,
      sort: "relvol_desc",
    });
    const after = resetUniverseSpecificFilters(before, "us");
    expect(after.priceMin).toBeNull();
    expect(after.mcapMinCr).toBeNull();
    expect(after.capTiers.size).toBe(0);
    expect(after.sectors).toEqual([]);
    expect(after.fnoOnly).toBe(false);
    expect(after.rsiMin).toBe(40);
    expect(after.relVolMax).toBe(5);
    expect(after.aboveSma200).toBe(true);
    expect(after.dayChangeMin).toBe(-2);
    expect(after.sort).toBe("relvol_desc");
  });

  test("reset clears fnoOnly and cap tiers in either direction", () => {
    const indiaToUs = resetUniverseSpecificFilters(
      filters({ fnoOnly: true, capTiers: new Set(["etf"]) }),
      "us",
    );
    expect(indiaToUs.fnoOnly).toBe(false);
    expect(indiaToUs.capTiers.size).toBe(0);

    const usToIndia = resetUniverseSpecificFilters(
      filters({ fnoOnly: true, capTiers: new Set(["etf"]) }),
      "all_equity",
    );
    expect(usToIndia.fnoOnly).toBe(false);
    expect(usToIndia.capTiers.size).toBe(0);
  });

  test("a US reset leaves no active F&O chip behind", () => {
    const after = resetUniverseSpecificFilters(filters({ fnoOnly: true }), "us");
    expect(buildMarketFilterChips(after, "us").map((c) => c.key)).not.toContain("fno");
  });

  test("a persisted F&O filter emits no chip in the US universe, but still does in India", () => {
    expect(buildMarketFilterChips(filters({ fnoOnly: true }), "us").map((c) => c.key)).not.toContain(
      "fno",
    );
    expect(countActiveMarketFilters(filters({ fnoOnly: true }), "us")).toBe(0);
    expect(buildMarketFilterChips(filters({ fnoOnly: true }), "all_equity").map((c) => c.key)).toContain(
      "fno",
    );
    expect(countActiveMarketFilters(filters({ fnoOnly: true }), "all_equity")).toBe(1);
  });
});

const VALUE_FIELDS = [
  "peMax",
  "psMax",
  "pbMax",
  "roeMin",
  "divYieldMin",
  "fcfYieldMin",
  "debtToEquityMax",
  "revYoyMin",
  "epsYoyMin",
] as const;

const VALUE_CHIP_KEYS = [
  "pe",
  "ps",
  "pb",
  "roe",
  "divYield",
  "fcfYield",
  "debtToEquity",
  "revYoy",
  "epsYoy",
] as const;

const FIELD_BY_CHIP: Record<(typeof VALUE_CHIP_KEYS)[number], (typeof VALUE_FIELDS)[number]> = {
  pe: "peMax",
  ps: "psMax",
  pb: "pbMax",
  roe: "roeMin",
  divYield: "divYieldMin",
  fcfYield: "fcfYieldMin",
  debtToEquity: "debtToEquityMax",
  revYoy: "revYoyMin",
  epsYoy: "epsYoyMin",
};

describe("value bounds — chips, reset and builder params", () => {
  const BOUNDS: Partial<MarketFilterState> = {
    peMax: 18,
    psMax: 2,
    pbMax: 3,
    roeMin: 15,
    divYieldMin: 1,
    fcfYieldMin: 0,
    debtToEquityMax: 1.5,
    revYoyMin: 10,
    epsYoyMin: 10,
  };

  test("every value bound is off by default", () => {
    const defaults = defaultMarketFilters();
    for (const field of VALUE_FIELDS) expect(defaults[field]).toBeNull();
  });

  test("value bounds are unit-neutral and survive a universe reset", () => {
    const after = resetUniverseSpecificFilters(filters(BOUNDS), "us");
    for (const field of VALUE_FIELDS) expect(after[field]).toBe(BOUNDS[field]);
  });

  test("each active value bound emits its own removable chip and raises the count", () => {
    const f = filters(BOUNDS);
    const chips = buildMarketFilterChips(f);
    expect(chips.map((c) => c.key)).toEqual([...VALUE_CHIP_KEYS]);
    expect(chips.map((c) => c.label)).toEqual([
      "P/E ≤ 18",
      "P/S ≤ 2",
      "P/B ≤ 3",
      "ROE ≥ 15%",
      "Div yield ≥ 1%",
      "FCF yield ≥ 0%",
      "D/E ≤ 1.5",
      "Rev growth ≥ 10%",
      "EPS growth ≥ 10%",
    ]);
    expect(countActiveMarketFilters(f)).toBe(VALUE_FIELDS.length);

    for (const chip of chips) {
      const field = FIELD_BY_CHIP[chip.key as (typeof VALUE_CHIP_KEYS)[number]];
      const cleared = clearMarketFilterChip(f, chip.key);
      expect(cleared[field]).toBeNull();
      const others = VALUE_FIELDS.filter((other) => other !== field);
      for (const other of others) expect(cleared[other]).toBe(BOUNDS[other]);
    }
  });

  test("each active value bound becomes its backend param", () => {
    expect(buildSnapshotFilterParams(filters(BOUNDS))).toEqual({
      pe_max: "18",
      ps_max: "2",
      pb_max: "3",
      roe_min: "15",
      div_yield_min: "1",
      fcf_yield_min: "0",
      debt_to_equity_max: "1.5",
      rev_yoy_min: "10",
      eps_yoy_min: "10",
    });
  });

  test("an undefined value bound emits no chip and cannot throw", () => {
    const f = filters({ peMax: undefined as unknown as null });
    expect(() => buildMarketFilterChips(f)).not.toThrow();
    expect(buildMarketFilterChips(f)).toEqual([]);
    expect(countActiveMarketFilters(f)).toBe(0);
    expect(buildSnapshotFilterParams(f)).toEqual({});
  });

  test("the deep value preset is the documented one-click bundle", () => {
    // Sector percentiles, not absolute thresholds: a flat ROE >= 15 rejected
    // SBIN (14.58) and NTPC (14.66) while admitting a 4200%-ROE one-off gain.
    expect(DEEP_VALUE_PRESET).toEqual({
      pePctMax: 0.35,
      roePctMin: 0.55,
      dePctMax: null,
    });
    expect("fcfYieldMin" in DEEP_VALUE_PRESET).toBe(false);
  });

  test("the preset chip appears only for the whole bundle and clears all bounds", () => {
    const f = filters(DEEP_VALUE_PRESET);
    expect(deepValuePresetActive(f)).toBe(true);
    const chips = buildMarketFilterChips(f);
    expect(chips.some((c) => c.key === "deepValue")).toBe(true);
    expect(chips.find((c) => c.key === "deepValue")?.label).toBe("Deep value preset");

    const cleared = clearMarketFilterChip(f, "deepValue");
    expect(cleared.pePctMax).toBeNull();
    expect(cleared.roePctMin).toBeNull();
    expect(cleared.dePctMax).toBeNull();
    expect(cleared.psMax).toBeNull();
    expect(cleared.peMax).toBeNull();
    expect(clearDeepValuePresetPatch()).toEqual({
      pePctMax: null,
      roePctMin: null,
      dePctMax: null,
    });

    const tweaked = filters({ ...DEEP_VALUE_PRESET, pePctMax: 0.2 });
    expect(deepValuePresetActive(tweaked)).toBe(false);
    expect(buildMarketFilterChips(tweaked).some((c) => c.key === "deepValue")).toBe(false);
  });

  test("removing an individual preset bound drops the preset chip but keeps the rest", () => {
    const f = filters(DEEP_VALUE_PRESET);
    const after = clearMarketFilterChip(f, "pePct");
    expect(after.pePctMax).toBeNull();
    expect(after.roePctMin).toBe(0.55);
    expect(deepValuePresetActive(after)).toBe(false);
    expect(buildMarketFilterChips(after).some((c) => c.key === "deepValue")).toBe(false);
  });
});

function applyPreset(preset: MoverPreset): MarketFilterState {
  return filters({ ...preset.filters, sort: preset.sort });
}

test("switching from Gap Up to Gainers clears the previous preset's bounds", () => {
  const gapUp = MOVER_PRESETS.find((preset) => preset.id === "gapUp")!;
  const gainers = MOVER_PRESETS.find((preset) => preset.id === "gainers")!;
  const withUserFilter = { ...applyPreset(gapUp), sectors: ["IT"] };
  const next = mergeMoverPresetFilters(withUserFilter, gainers.filters);
  expect(next.gapMin).toBeNull();
  expect(next.mcapMinCr).toBe(gapUp.filters.mcapMinCr);
  expect(next.sectors).toEqual(["IT"]);
  expect(next.gapMax).toBeNull();
  expect(next.relVolMin).toBeNull();
  expect(next.to52wHighMin).toBeNull();
});

describe("MOVER_PRESETS — dashboard.py thresholds and report panels", () => {
  test("there is exactly one preset per mover panel id", () => {
    expect(MOVER_PRESETS.map((p) => p.id)).toEqual([
      "gainers",
      "losers",
      "nearHigh",
      "newHigh",
      "nearLow",
      "newLow",
      "volumeSurge",
      "mostActive",
      "turnover",
      "gapUp",
      "gapDown",
      "rangeExpansion",
    ]);
    for (const preset of MOVER_PRESETS) {
      expect(preset.label.trim().length).toBeGreaterThan(3);
      expect(preset.description.trim().length).toBeGreaterThan(10);
    }
  });

  test("every threshold matches its source panel, floor included", () => {
    expect(MOVER_PRESETS.map((p) => [p.id, p.filters, p.sort])).toEqual([
      ["gainers", { mcapMinCr: 500 }, "day_desc"],
      ["losers", { mcapMinCr: 500 }, "day_asc"],
      ["nearHigh", { mcapMinCr: 500, to52wHighMin: -5, to52wHighMax: 0.5 }, "to_52w_high_desc"],
      ["newHigh", { mcapMinCr: 500, to52wHighMin: 0 }, "to_52w_high_desc"],
      ["nearLow", { mcapMinCr: 500, from52wLowMin: -0.5, from52wLowMax: 5 }, "from_52w_low_asc"],
      ["newLow", { mcapMinCr: 500, from52wLowMax: 0 }, "from_52w_low_asc"],
      ["volumeSurge", { mcapMinCr: 500, relVolMin: 3 }, "relvol_desc"],
      ["mostActive", { mcapMinCr: 500 }, "volume_desc"],
      ["turnover", { mcapMinCr: 500 }, "value_traded_desc"],
      ["gapUp", { mcapMinCr: 500, gapMin: 3 }, "gap_desc"],
      ["gapDown", { mcapMinCr: 500, gapMax: -3 }, "gap_asc"],
      ["rangeExpansion", { mcapMinCr: 500 }, "range_vs_atr_desc"],
    ]);
  });

  test("pure top-N sorts carry only the shared market-cap floor", () => {
    const pureSorts = MOVER_PRESETS.filter(
      (p) => Object.keys(p.filters).every((k) => k === "mcapMinCr"),
    );
    expect(pureSorts.map((p) => p.id)).toEqual([
      "gainers",
      "losers",
      "mostActive",
      "turnover",
      "rangeExpansion",
    ]);
    for (const preset of pureSorts) {
      expect(preset.description.toLowerCase()).toContain("sort");
    }
  });

  test("preset bounds become backend params for India and drop the floor for the US", () => {
    const gapUp = MOVER_PRESETS.find((preset) => preset.id === "gapUp")!;
    expect(buildSnapshotFilterParams(applyPreset(gapUp), "all_equity")).toEqual({
      mcap_min: "500",
      gap_min: "3",
    });
    expect(buildSnapshotFilterParams(applyPreset(gapUp), "us")).toEqual({ gap_min: "3" });

    const nearHigh = MOVER_PRESETS.find((preset) => preset.id === "nearHigh")!;
    expect(buildSnapshotFilterParams(applyPreset(nearHigh), "all_equity")).toEqual({
      mcap_min: "500",
      to_52w_high_min: "-5",
      to_52w_high_max: "0.5",
    });
  });
});

const MOVER_FIELD_KEYS = [
  "gapMin",
  "gapMax",
  "rangeVsAtrMin",
  "to52wHighMin",
  "to52wHighMax",
  "from52wLowMin",
  "from52wLowMax",
  "volumeMin",
  "valueTradedMin",
] as const;

describe("mover filter state — defaults, chips and patches", () => {
  test("every mover bound is null by default", () => {
    const defaults = defaultMarketFilters();
    for (const key of MOVER_FIELD_KEYS) expect(defaults[key]).toBeNull();
    expect(buildMarketFilterChips(defaults)).toEqual([]);
    expect(buildSnapshotFilterParams(defaults)).toEqual({});
  });

  test("each preset emits one removable chip that clears its filters and sort", () => {
    for (const preset of MOVER_PRESETS) {
      const f = applyPreset(preset);
      const key = `mover:${preset.id}`;
      const chips = buildMarketFilterChips(f);
      const chip = chips.find((c) => c.key === key);
      expect(chip?.label).toBe(`${preset.label} preset`);

      const cleared = clearMarketFilterChip(f, key);
      for (const field of Object.keys(preset.filters) as (keyof MarketFilterState)[]) {
        expect(cleared[field]).toBeNull();
      }
      expect(cleared.sort).toBe(DEFAULT_MARKET_SORT);
      expect(buildMarketFilterChips(cleared).some((c) => c.key === key)).toBe(false);

      const patch = clearMoverPresetPatch(preset);
      for (const field of Object.keys(preset.filters) as (keyof MarketFilterState)[]) {
        expect(patch[field]).toBeNull();
      }
      expect(patch.sort).toBe(DEFAULT_MARKET_SORT);
    }
  });

  test("new bound keys build chips and are cleared by their own key", () => {
    const f = filters({
      gapMin: 3,
      gapMax: 8,
      rangeVsAtrMin: 2,
      to52wHighMin: -5,
      to52wHighMax: 0.5,
      from52wLowMin: -0.5,
      from52wLowMax: 5,
      volumeMin: 1000,
      valueTradedMin: 5000,
    });
    const keys = buildMarketFilterChips(f).map((c) => c.key);
    for (const key of ["gap", "rangeVsAtr", "to52wHigh", "from52wLow", "volume", "valueTraded"]) {
      expect(keys).toContain(key);
      const cleared = clearMarketFilterChip(f, key);
      expect(buildMarketFilterChips(cleared).map((c) => c.key)).not.toContain(key);
    }
    expect(buildSnapshotFilterParams(f)).toEqual({
      gap_min: "3",
      gap_max: "8",
      range_vs_atr_min: "2",
      to_52w_high_min: "-5",
      to_52w_high_max: "0.5",
      from_52w_low_min: "-0.5",
      from_52w_low_max: "5",
      volume_min: "1000",
      value_traded_min: "5000",
    });
  });
});

describe("mover floor label (US-floor decision)", () => {
  test("India states the ₹500 Cr floor; the US states no floor (never $500B)", () => {
    expect(moverFloorLabel("all_equity")).toBe("₹500Cr");
    expect(moverFloorLabel("nifty50")).toBe("₹500Cr");
    expect(moverFloorLabel("us")).toBe("");
    expect(MOVER_MIN_MCAP_CR).toBe(500);
  });
});

describe("mover presets — sorts must actually differ", () => {
  const MOVER_ROWS: MarketRow[] = [
    row("WIN", { change: 5, gap: 1, relativeVolume: 1, volume: 100, valueTraded: 1000, to52wHighPct: -0.2, from52wLowPct: 60, rangeVsAtr: 0.5 }),
    row("LOSE", { change: -5, gap: -1, relativeVolume: 1, volume: 200, valueTraded: 2000, to52wHighPct: -30, from52wLowPct: 20, rangeVsAtr: 0.6 }),
    row("SURGE", { change: 1, gap: 0.5, relativeVolume: 4, volume: 500, valueTraded: 5000, to52wHighPct: -10, from52wLowPct: 30, rangeVsAtr: 0.9 }),
    row("ACTIVE", { change: 0.3, gap: 0.2, relativeVolume: 1, volume: 9000, valueTraded: 6000, to52wHighPct: -15, from52wLowPct: 25, rangeVsAtr: 1 }),
    row("TURNOV", { change: 0.4, gap: 0.1, relativeVolume: 1, volume: 600, valueTraded: 99000, to52wHighPct: -12, from52wLowPct: 28, rangeVsAtr: 1.1 }),
    row("GAPUP", { change: 2, gap: 4, relativeVolume: 1, volume: 700, valueTraded: 7000, to52wHighPct: -8, from52wLowPct: 35, rangeVsAtr: 1.2 }),
    row("RANGE", { change: 0.6, gap: 0, relativeVolume: 1, volume: 850, valueTraded: 8500, to52wHighPct: -18, from52wLowPct: 22, rangeVsAtr: 5 }),
  ];

  test("each preset's sort orders the frame differently", () => {
    const distinct = MOVER_PRESETS.filter((p) => p.sort !== "day_desc").map((p) => p.sort);
    const tops = new Set<string>();
    for (const key of new Set(distinct)) {
      const ordered = sortMarketRows(MOVER_ROWS, key);
      tops.add(ordered.slice(0, 3).map((r) => r.symbol).join(","));
    }
    expect(tops.size).toBeGreaterThanOrEqual(Math.min(3, new Set(distinct).size));
  });
});
