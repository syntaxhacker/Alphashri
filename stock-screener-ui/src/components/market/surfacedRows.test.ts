// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { surfacedRows, type SurfacedRowsFilters } from "./surfacedRows";
import { defaultMarketFilters, type MarketFilterState } from "./marketFilters";
import {
  defaultMarketConfig,
  parseMarketConfig,
  serializeMarketConfig,
} from "./useMarketConfig";

interface Row {
  symbol: string;
  sector?: string | null;
  name?: string;
  close?: number | null;
  high52w?: number | null;
  low52w?: number | null;
  to52wHighPct?: number | null;
  from52wLowPct?: number | null;
  change?: number | null;
  volume?: number | null;
  avgVolume?: number | null;
  high?: number | null;
  low?: number | null;
}

const ROWS: Row[] = [
  { symbol: "RELIANCE", sector: "Energy", name: "Reliance Industries" },
  { symbol: "TCS", sector: "IT", name: "Tata Consultancy Services" },
  { symbol: "INFY", sector: "IT", name: "Infosys" },
  { symbol: "SBIN", sector: "Financials", name: "State Bank of India" },
  { symbol: "ITC", sector: null, name: "ITC Ltd" },
];
const ALL = ROWS.map((r) => r.symbol);

const THEMES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["AI picks", new Set(["TCS", "INFY"])],
  ["Banks", new Set(["SBIN"])],
]);
const INDEX = new Set(["RELIANCE", "TCS", "SBIN"]);

const syms = (rows: readonly { symbol: string }[]): string[] => rows.map((r) => r.symbol);

describe("surfacedRows — inactive dimensions", () => {
  test("empty filters return every row in input order, as a new array", () => {
    const out = surfacedRows(ROWS, {});
    expect(syms(out)).toEqual(ALL);
    expect(out).not.toBe(ROWS);
    expect(syms(surfacedRows(ROWS, { sectors: [], themes: [], indexId: null, symbolQuery: "" })))
      .toEqual(ALL);
  });

  test("inactive themes/indexId never consult their (missing) maps", () => {
    expect(syms(surfacedRows(ROWS, { themes: [] }, null, null))).toEqual(ALL);
    expect(syms(surfacedRows(ROWS, { indexId: "" }, null, null))).toEqual(ALL);
    expect(syms(surfacedRows(ROWS, { indexId: null }, null, null))).toEqual(ALL);
    expect(syms(surfacedRows(ROWS, { symbolQuery: "   " }))).toEqual(ALL);
  });

  test("pure: frozen inputs are not mutated", () => {
    const rows = Object.freeze(ROWS.map((r) => Object.freeze({ ...r })));
    const filters: SurfacedRowsFilters = Object.freeze({
      sectors: Object.freeze(["IT"]),
      themes: Object.freeze(["AI picks"]),
      indexId: "nifty50",
      symbolQuery: "tcs",
    });
    expect(syms(surfacedRows(rows, filters, THEMES, INDEX))).toEqual(["TCS"]);
    expect(syms(rows)).toEqual(ALL);
    expect(filters.sectors).toEqual(["IT"]);
  });
});

describe("surfacedRows — sectors (OR within)", () => {
  test("single and multiple sectors, null-sector row excluded while active", () => {
    expect(syms(surfacedRows(ROWS, { sectors: ["IT"] }))).toEqual(["TCS", "INFY"]);
    expect(syms(surfacedRows(ROWS, { sectors: ["Energy", "IT"] }))).toEqual([
      "RELIANCE",
      "TCS",
      "INFY",
    ]);
    expect(syms(surfacedRows(ROWS, { sectors: ["Nope"] }))).toEqual([]);
  });
});

describe("surfacedRows — themes (OR within, union across names)", () => {
  test("one theme, and the union of two themes", () => {
    expect(syms(surfacedRows(ROWS, { themes: ["AI picks"] }, THEMES))).toEqual(["TCS", "INFY"]);
    expect(syms(surfacedRows(ROWS, { themes: ["AI picks", "Banks"] }, THEMES))).toEqual([
      "TCS",
      "INFY",
      "SBIN",
    ]);
  });

  test("a theme name missing from the map contributes an empty set", () => {
    expect(syms(surfacedRows(ROWS, { themes: ["Retired theme"] }, THEMES))).toEqual([]);
    expect(syms(surfacedRows(ROWS, { themes: ["Retired theme", "Banks"] }, THEMES))).toEqual([
      "SBIN",
    ]);
  });

  test("active themes with a missing/empty map fail closed to no rows", () => {
    expect(surfacedRows(ROWS, { themes: ["AI picks"] }, null)).toEqual([]);
    expect(surfacedRows(ROWS, { themes: ["AI picks"] }, undefined)).toEqual([]);
    expect(surfacedRows(ROWS, { themes: ["AI picks"] }, new Map())).toEqual([]);
    // Fail-closed wins even when another dimension would pass.
    expect(surfacedRows(ROWS, { sectors: ["IT"], themes: ["AI picks"] }, null)).toEqual([]);
  });
});

describe("surfacedRows — indexId", () => {
  test("active indexId restricts to indexMembers", () => {
    expect(syms(surfacedRows(ROWS, { indexId: "nifty50" }, null, INDEX))).toEqual([
      "RELIANCE",
      "TCS",
      "SBIN",
    ]);
    expect(surfacedRows(ROWS, { indexId: "nifty50" }, null, new Set())).toEqual([]);
  });

  test("active indexId with a missing members set fails closed to no rows", () => {
    expect(surfacedRows(ROWS, { indexId: "nifty50" }, null, null)).toEqual([]);
    expect(surfacedRows(ROWS, { indexId: "nifty50" })).toEqual([]);
  });
});

describe("surfacedRows — symbolQuery (panel free-text `q` semantics)", () => {
  // Backend: needle = q.strip().lower(); haystack = "symbol name sector".lower()
  // (api/market_screen/snapshot.py apply_snapshot_filters).
  test("case-insensitive substring over symbol, trimmed", () => {
    expect(syms(surfacedRows(ROWS, { symbolQuery: "rel" }))).toEqual(["RELIANCE"]);
    expect(syms(surfacedRows(ROWS, { symbolQuery: "iNfY" }))).toEqual(["INFY"]);
    expect(syms(surfacedRows(ROWS, { symbolQuery: "  tcs  " }))).toEqual(["TCS"]);
  });

  test("matches name text, not only the symbol", () => {
    expect(syms(surfacedRows(ROWS, { symbolQuery: "infosys" }))).toEqual(["INFY"]);
    expect(syms(surfacedRows(ROWS, { symbolQuery: "state bank" }))).toEqual(["SBIN"]);
    expect(syms(surfacedRows(ROWS, { symbolQuery: "consultancy" }))).toEqual(["TCS"]);
  });

  test("matches sector text too — the backend haystack includes sector", () => {
    expect(syms(surfacedRows(ROWS, { symbolQuery: "energy" }))).toEqual(["RELIANCE"]);
  });

  test("no match yields no rows; rows without a name match on symbol+sector", () => {
    expect(surfacedRows(ROWS, { symbolQuery: "zzz" })).toEqual([]);
    const minimal = [
      { symbol: "ABC", sector: "IT" },
      { symbol: "XYZ", sector: "Energy" },
    ];
    expect(syms(surfacedRows(minimal, { symbolQuery: "abc" }))).toEqual(["ABC"]);
    expect(syms(surfacedRows(minimal, { symbolQuery: "energy" }))).toEqual(["XYZ"]);
  });
});

describe("surfacedRows — breadthKind (backend _breadth semantics)", () => {
  // Mirrors api/market_screen/snapshot.py _breadth: newHighs counts
  // close >= high_52w (or to_52w_high_pct >= 0) — NOT the session high —
  // and up/down volume counts signed change with volume >= avg_volume.
  const BREADTH_ROWS: Row[] = [
    { symbol: "ATHIGH", close: 120, high52w: 120, low52w: 60 },
    { symbol: "BELOW", close: 119, high52w: 120, low52w: 60 },
    { symbol: "TOUCHEDONLY", close: 100, high: 130, high52w: 120, low52w: 60 },
    { symbol: "PCTHIGH", close: null, high52w: null, low52w: null, to52wHighPct: 0 },
    { symbol: "ATLOW", close: 60, high52w: 120, low52w: 60 },
    { symbol: "PCTLOW", close: null, high52w: null, low52w: null, from52wLowPct: -1 },
    { symbol: "INVERTED", close: 100, high52w: 50, low52w: 60 },
    { symbol: "UPVOL", close: 100, change: 2, volume: 2000, avgVolume: 1000 },
    { symbol: "UPQUIET", close: 100, change: 2, volume: 500, avgVolume: 1000 },
    { symbol: "DOWNVOL", close: 100, change: -2, volume: 1000, avgVolume: 1000 },
    { symbol: "FLATVOL", close: 100, change: 0, volume: 5000, avgVolume: 1000 },
    { symbol: "NOVOL", close: 100, change: 3, volume: null, avgVolume: null },
  ];

  test("inactive breadthKind (absent/null) passes every row", () => {
    expect(syms(surfacedRows(BREADTH_ROWS, {}))).toHaveLength(BREADTH_ROWS.length);
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: null }))).toHaveLength(BREADTH_ROWS.length);
  });

  test("newHighs: close at/above the 52W high, or to52wHighPct >= 0 — session high alone does not count", () => {
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "newHighs" }))).toEqual([
      "ATHIGH",
      "PCTHIGH",
    ]);
  });

  test("newLows: close at/below the 52W low, or from52wLowPct <= 0", () => {
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "newLows" }))).toEqual([
      "ATLOW",
      "PCTLOW",
    ]);
  });

  test("an inverted 52W range never matches via the close path", () => {
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "newHighs" }))).not.toContain("INVERTED");
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "newLows" }))).not.toContain("INVERTED");
  });

  test("upVolume/downVolume: signed change with volume at/above average, fail-closed on missing volume", () => {
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "upVolume" }))).toEqual(["UPVOL"]);
    expect(syms(surfacedRows(BREADTH_ROWS, { breadthKind: "downVolume" }))).toEqual(["DOWNVOL"]);
  });

  test("breadthKind ANDs with the other dimensions", () => {
    const rows: Row[] = [
      { symbol: "AAA", sector: "IT", close: 120, high52w: 120, low52w: 60 },
      { symbol: "BBB", sector: "Energy", close: 120, high52w: 120, low52w: 60 },
    ];
    expect(syms(surfacedRows(rows, { sectors: ["IT"], breadthKind: "newHighs" }))).toEqual(["AAA"]);
  });
});

describe("surfacedRows — AND across dimensions", () => {
  test("sectors x themes, sectors x index, themes x index x query", () => {
    expect(syms(surfacedRows(ROWS, { sectors: ["IT"], themes: ["AI picks"] }, THEMES)))
      .toEqual(["TCS", "INFY"]);
    expect(surfacedRows(ROWS, { sectors: ["Energy"], themes: ["AI picks"] }, THEMES)).toEqual([]);
    expect(syms(surfacedRows(ROWS, { sectors: ["IT"], indexId: "nifty50" }, null, INDEX)))
      .toEqual(["TCS"]);
    expect(
      syms(
        surfacedRows(
          ROWS,
          { themes: ["AI picks", "Banks"], indexId: "nifty50", symbolQuery: "tata" },
          THEMES,
          INDEX,
        ),
      ),
    ).toEqual(["TCS"]);
    // A query pass via name/sector text does not bypass an active sector gate.
    expect(surfacedRows(ROWS, { sectors: ["IT"], symbolQuery: "reliance" })).toEqual([]);
  });
});

describe("market.filters persistence — themes/indexId/symbolQuery", () => {
  const wire = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...serializeMarketConfig(defaultMarketConfig()),
    ...overrides,
  });

  test("defaults: empty themes, null indexId, empty symbolQuery — all emitted", () => {
    const out = serializeMarketConfig(defaultMarketConfig());
    expect(out.themes).toEqual([]);
    expect(out.indexId).toBeNull();
    expect(out.symbolQuery).toBe("");
    const parsed = parseMarketConfig(wire())!;
    expect(parsed.filters.themes).toEqual([]);
    expect(parsed.filters.indexId).toBeNull();
    expect(parsed.filters.symbolQuery).toBe("");
    expect(defaultMarketFilters()).toMatchObject({ themes: [], indexId: null, symbolQuery: "" });
  });

  test("active values survive serialize -> JSON -> parse, incl. nested shape", () => {
    const value = defaultMarketConfig();
    value.filters.themes = ["AI picks", "Banks"];
    value.filters.indexId = "nifty50";
    value.filters.symbolQuery = "rel";
    const parsed = parseMarketConfig(
      JSON.parse(JSON.stringify(serializeMarketConfig(value))),
    )!;
    expect(parsed.filters.themes).toEqual(["AI picks", "Banks"]);
    expect(parsed.filters.indexId).toBe("nifty50");
    expect(parsed.filters.symbolQuery).toBe("rel");

    const nested = parseMarketConfig({ universe: "nifty500", filters: wire({ themes: ["Banks"], indexId: "sensex", symbolQuery: "sbin" }) })!;
    expect(nested.filters.themes).toEqual(["Banks"]);
    expect(nested.filters.indexId).toBe("sensex");
    expect(nested.filters.symbolQuery).toBe("sbin");
  });

  test("junk degrades per-field without losing the rest of the payload", () => {
    const parsed = parseMarketConfig(
      wire({
        themes: [123, null, "AI picks", "", "AI picks", true, {}],
        indexId: 42,
        symbolQuery: 7,
        rsiMin: 55,
      }),
    )!;
    expect(parsed.filters.themes).toEqual(["AI picks"]);
    expect(parsed.filters.indexId).toBeNull();
    expect(parsed.filters.symbolQuery).toBe("");
    expect(parsed.filters.rsiMin).toBe(55);
  });

  test("non-array themes, non-string indexId shapes, and absent keys read as inactive", () => {
    expect(parseMarketConfig(wire({ themes: "AI picks" }))!.filters.themes).toEqual([]);
    for (const junk of [42, true, {}, [], null]) {
      expect(parseMarketConfig(wire({ indexId: junk }))!.filters.indexId).toBeNull();
    }
    expect(parseMarketConfig(wire({ indexId: "" }))!.filters.indexId).toBeNull();
    expect(parseMarketConfig(wire({ symbolQuery: null }))!.filters.symbolQuery).toBe("");
    const { themes: _t, indexId: _i, symbolQuery: _s, ...absent } = wire();
    const parsed = parseMarketConfig(absent)!;
    expect(parsed.filters.themes).toEqual([]);
    expect(parsed.filters.indexId).toBeNull();
    expect(parsed.filters.symbolQuery).toBe("");
  });

  test("session-local `search` still never persists; symbolQuery stays separate", () => {
    const value = defaultMarketConfig();
    value.filters.search = "reliance";
    const out = serializeMarketConfig(value);
    expect(out).not.toHaveProperty("search");
    expect(out.symbolQuery).toBe("");
    expect(parseMarketConfig(out)!.filters.search).toBe("");
  });

  test("existing state literals without the new optional fields still type-check and serialize", () => {
    const legacy: MarketFilterState = { ...defaultMarketFilters(), themes: undefined, indexId: undefined, symbolQuery: undefined };
    const out = serializeMarketConfig({ ...defaultMarketConfig(), filters: legacy });
    expect(out.themes).toEqual([]);
    expect(out.indexId).toBeNull();
    expect(out.symbolQuery).toBe("");
  });
});
