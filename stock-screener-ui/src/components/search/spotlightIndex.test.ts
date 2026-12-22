import { describe, expect, test, vi } from "vitest";
import { buildSpotlightIndex, updateSpotlightIndex } from "./spotlightIndex";
import { querySpotlightIndex } from "./spotlightRanking";
import type {
  SpotlightIndex,
  SpotlightIndexDef,
  SpotlightRowInput,
  SpotlightThemeInput,
} from "./spotlightTypes";

// Runtime payloads can carry nulls the static types exclude; cast through
// unknown to exercise the tolerated-null paths.
const asRow = (row: unknown): SpotlightRowInput => row as SpotlightRowInput;
const asRows = (rows: unknown): SpotlightRowInput[] => rows as SpotlightRowInput[];
const asIndices = (defs: unknown): SpotlightIndexDef[] => defs as SpotlightIndexDef[];
const asThemes = (themes: unknown): SpotlightThemeInput[] => themes as SpotlightThemeInput[];
const asPrev = (prev: unknown): SpotlightIndex => prev as SpotlightIndex;

const byId = (index: ReturnType<typeof buildSpotlightIndex>, id: string) =>
  index.items.find((item) => item.id === id);

describe("buildSpotlightIndex stocks", () => {
  test("maps a row to a stock item with id, title, subtitle and passthrough fields", () => {
    const index = buildSpotlightIndex([
      {
        symbol: "RELIANCE",
        name: "Reliance Industries",
        sector: "Oil & Gas",
        exchange: "NSE",
        logoid: "reliance-industries",
      },
    ]);
    const item = byId(index, "stock:NSE:RELIANCE");
    expect(item).toMatchObject({
      kind: "stock",
      title: "Reliance Industries",
      subtitle: "NSE · Oil & Gas",
      symbol: "RELIANCE",
      exchange: "NSE",
      sector: "Oil & Gas",
      logoid: "reliance-industries",
    });
    expect(item?.keywords).toContain("reliance");
    expect(item?.keywords).toContain("oil & gas");
  });

  test("falls back to the symbol as title when name is missing or blank", () => {
    const index = buildSpotlightIndex([
      { symbol: "AAA" },
      { symbol: "BBB", name: "   " },
      asRow({ symbol: "CCC", name: null }),
    ]);
    expect(byId(index, "stock::AAA")?.title).toBe("AAA");
    expect(byId(index, "stock::BBB")?.title).toBe("BBB");
    expect(byId(index, "stock::CCC")?.title).toBe("CCC");
  });

  test("etf rows become kind etf with the stock: id prefix", () => {
    const index = buildSpotlightIndex([
      { symbol: "NIFTYBEES", name: "ICICI Prudential Nifty ETF", exchange: "NSE", etf: true },
      { symbol: "PLAIN", exchange: "NSE", etf: false },
      { symbol: "NULLABLE", exchange: "NSE", etf: null },
    ]);
    expect(byId(index, "stock:NSE:NIFTYBEES")?.kind).toBe("etf");
    expect(byId(index, "stock:NSE:PLAIN")?.kind).toBe("stock");
    expect(byId(index, "stock:NSE:NULLABLE")?.kind).toBe("stock");
  });

  test("subtitle joins only the present parts", () => {
    const index = buildSpotlightIndex([
      { symbol: "BOTH", exchange: "NSE", sector: "Banking" },
      { symbol: "EXCH", exchange: "NASDAQ" },
      { symbol: "SECT", sector: "Banking" },
      { symbol: "NONE" },
      asRow({ symbol: "NULLS", exchange: null, sector: null }),
    ]);
    expect(byId(index, "stock:NSE:BOTH")?.subtitle).toBe("NSE · Banking");
    expect(byId(index, "stock:NASDAQ:EXCH")?.subtitle).toBe("NASDAQ");
    expect(byId(index, "stock::SECT")?.subtitle).toBe("Banking");
    expect(byId(index, "stock::NONE")?.subtitle).toBeUndefined();
    expect(byId(index, "stock::NULLS")?.subtitle).toBeUndefined();
  });

  test("dedupes by id with first row winning, but keeps the same symbol on another exchange", () => {
    const index = buildSpotlightIndex([
      { symbol: "TCS", name: "First Name", exchange: "NSE", sector: "IT", logoid: "first" },
      { symbol: "TCS", name: "Second Name", exchange: "NSE", sector: "Other", logoid: "second" },
      { symbol: "TCS", name: "BSE Name", exchange: "BSE", sector: "IT" },
    ]);
    expect(index.items.filter((item) => item.kind === "stock")).toHaveLength(2);
    expect(byId(index, "stock:NSE:TCS")).toMatchObject({
      title: "First Name",
      sector: "IT",
      logoid: "first",
    });
    expect(byId(index, "stock:BSE:TCS")?.title).toBe("BSE Name");
  });

  test("keywords are lowercase symbol+name+sector plus the name acronym", () => {
    const index = buildSpotlightIndex([
      { symbol: "ICICIBANK", name: "ICICI Bank", sector: "Banking", exchange: "NSE" },
      { symbol: "SBIN", name: "State Bank of India", sector: "Banking", exchange: "NSE" },
    ]);
    const icici = byId(index, "stock:NSE:ICICIBANK");
    expect(icici?.keywords.split(" ")).toContain("ib");
    expect(icici?.keywords).toContain("icicibank");
    expect(icici?.keywords).toContain("icici bank");
    expect(icici?.keywords).toContain("banking");
    expect(icici?.keywords).toBe(icici?.keywords.toLowerCase());
    expect(byId(index, "stock:NSE:SBIN")?.keywords.split(" ")).toContain("sboi");
  });

  test("skips blank-symbol and null rows and tolerates null fields without leaking 'null' text", () => {
    const index = buildSpotlightIndex(
      asRows([
        { symbol: "", name: "Empty" },
        { symbol: "   ", name: "Spaces" },
        { symbol: null, name: "NullSymbol" },
        null,
        {
          symbol: "INFY",
          name: null,
          sector: null,
          exchange: null,
          etf: null,
          logoid: null,
        },
      ]),
    );
    const stocks = index.items.filter((item) => item.kind === "stock");
    expect(stocks).toHaveLength(1);
    expect(stocks[0]).toMatchObject({ symbol: "INFY", title: "INFY", id: "stock::INFY" });
    expect(stocks[0]?.exchange).toBeUndefined();
    expect(stocks[0]?.sector).toBeUndefined();
    expect(stocks[0]?.logoid).toBeUndefined();
    expect(stocks[0]?.keywords).not.toContain("null");
    expect(stocks[0]?.keywords).not.toContain("undefined");
  });

  test("tolerates a null rows array", () => {
    const index = buildSpotlightIndex(asRows(null));
    expect(index.items).toEqual([]);
  });
});

describe("buildSpotlightIndex sectors", () => {
  test("builds one sector item per distinct sector with member counts", () => {
    const index = buildSpotlightIndex([
      { symbol: "A", sector: "Banking", exchange: "NSE" },
      { symbol: "B", sector: "Banking", exchange: "NSE" },
      { symbol: "C", sector: "IT", exchange: "NSE" },
      { symbol: "D", exchange: "NSE" },
      asRow({ symbol: "E", sector: null, exchange: "NSE" }),
    ]);
    expect(byId(index, "sector:Banking")).toMatchObject({
      kind: "sector",
      title: "Banking",
      subtitle: "2 stocks",
      sector: "Banking",
      memberCount: 2,
      keywords: "banking",
    });
    expect(byId(index, "sector:IT")).toMatchObject({
      subtitle: "1 stock",
      memberCount: 1,
    });
    expect(index.items.filter((item) => item.kind === "sector")).toHaveLength(2);
  });

  test("deduped rows do not double-count their sector", () => {
    const index = buildSpotlightIndex([
      { symbol: "A", sector: "Banking", exchange: "NSE" },
      { symbol: "A", sector: "Banking", exchange: "NSE" },
      { symbol: "B", sector: "Banking", exchange: "NSE" },
    ]);
    expect(byId(index, "sector:Banking")?.memberCount).toBe(2);
  });

  test("single-member sector uses singular subtitle wording", () => {
    const index = buildSpotlightIndex([{ symbol: "ONLY", sector: "Solo", exchange: "NSE" }]);
    expect(byId(index, "sector:Solo")).toMatchObject({ subtitle: "1 stock", memberCount: 1 });
  });
});

describe("buildSpotlightIndex themes and indices", () => {
  test("includes themes with memberCount passthrough and skips blank names", () => {
    const index = buildSpotlightIndex([], {
      themes: [
        { name: "Artificial Intelligence", memberCount: 42 },
        { name: "EV", memberCount: null },
        { name: "  " },
        { name: "Artificial Intelligence", memberCount: 7 },
      ],
    });
    const themes = index.items.filter((item) => item.kind === "theme");
    expect(themes).toHaveLength(2);
    expect(byId(index, "theme:Artificial Intelligence")).toMatchObject({
      title: "Artificial Intelligence",
      memberCount: 42,
      keywords: "artificial intelligence",
    });
    expect(byId(index, "theme:EV")?.memberCount).toBeUndefined();
  });

  test("includes indices filtered by universe, or all when universe is absent", () => {
    const indices: SpotlightIndexDef[] = [
      { id: "nifty50", title: "Nifty 50", universe: "india", memberCount: 50 },
      { id: "sensex", title: "Sensex", universe: "india" },
      { id: "sp500", title: "S&P 500", universe: "usa", memberCount: 500 },
    ];

    const all = buildSpotlightIndex([], { indices });
    expect(all.items.filter((item) => item.kind === "index")).toHaveLength(3);
    expect(byId(all, "index:nifty50")).toMatchObject({
      title: "Nifty 50",
      memberCount: 50,
    });
    expect(byId(all, "index:nifty50")?.keywords).toContain("nifty 50");

    const india = buildSpotlightIndex([], { indices, universe: "india" });
    expect(india.items.map((item) => item.id)).toEqual(["index:nifty50", "index:sensex"]);

    const usa = buildSpotlightIndex([], { indices, universe: "usa" });
    expect(usa.items.map((item) => item.id)).toEqual(["index:sp500"]);
  });

  test("index def keywords join the search blob but never the title", () => {
    const index = buildSpotlightIndex([], {
      universe: "india",
      indices: [
        { id: "NIFTY", title: "NIFTY", universe: "india", keywords: ["50"] },
        { id: "SENSEX", title: "SENSEX", universe: "india" },
      ],
    });
    const nifty = byId(index, "index:NIFTY");
    expect(nifty?.title).toBe("NIFTY");
    expect(nifty?.keywords.split(" ")).toContain("50");
    expect(nifty?.keywords.split(" ")).toContain("nifty");
    expect(byId(index, "index:SENSEX")?.keywords).toBe("sensex sensex india");
  });

  test("tolerates non-array index def keywords without leaking junk text", () => {
    const index = buildSpotlightIndex([], {
      indices: asIndices([
        { id: "NIFTY", title: "NIFTY", universe: "india", keywords: null },
        { id: "SENSEX", title: "SENSEX", universe: "india", keywords: [null, "30", 42] },
      ]),
    });
    expect(byId(index, "index:NIFTY")?.keywords).toBe("nifty nifty india");
    expect(byId(index, "index:SENSEX")?.keywords.split(" ")).toContain("30");
    expect(byId(index, "index:SENSEX")?.keywords).not.toContain("null");
    expect(byId(index, "index:SENSEX")?.keywords).not.toContain("42");
  });

  test("skips blank index ids and tolerates null entries", () => {
    const index = buildSpotlightIndex([], {
      indices: asIndices([null, { id: " ", title: "Blank", universe: "india" }]),
      themes: asThemes(null),
    });
    expect(index.items).toEqual([]);
  });
});

describe("buildSpotlightIndex envelope", () => {
  test("passes builtAt (now) and universe through", () => {
    const index = buildSpotlightIndex([], { universe: "india", now: 12345 });
    expect(index.builtAt).toBe(12345);
    expect(index.universe).toBe("india");
  });

  test("defaults builtAt to now (0 preserved) and universe to empty string", () => {
    const epoch = buildSpotlightIndex([], { now: 0 });
    expect(epoch.builtAt).toBe(0);
    expect(epoch.universe).toBe("");

    const timed = buildSpotlightIndex([]);
    expect(typeof timed.builtAt).toBe("number");
    expect(timed.builtAt).toBeGreaterThan(0);
    expect(timed.universe).toBe("");
  });

  test("empty input yields an empty index", () => {
    const index = buildSpotlightIndex([]);
    expect(index.items).toEqual([]);
  });

  test("builds a 6000-row index with correct counts", () => {
    const rows: SpotlightRowInput[] = Array.from({ length: 6000 }, (_, i) => ({
      symbol: `SYM${i}`,
      name: `Company ${i}`,
      sector: `Sector${i % 10}`,
      exchange: "NSE",
      etf: i % 10 === 0,
    }));
    const index = buildSpotlightIndex(rows, { universe: "india" });
    const stocks = index.items.filter((item) => item.kind === "stock" || item.kind === "etf");
    const sectors = index.items.filter((item) => item.kind === "sector");
    expect(stocks).toHaveLength(6000);
    expect(sectors).toHaveLength(10);
    expect(index.items).toHaveLength(6010);
    expect(sectors.every((item) => item.memberCount === 600)).toBe(true);
    expect(sectors.reduce((sum, item) => sum + (item.memberCount ?? 0), 0)).toBe(6000);
    expect(byId(index, "stock:NSE:SYM5999")?.title).toBe("Company 5999");
  });
});

describe("updateSpotlightIndex", () => {
  const baseRows = (): SpotlightRowInput[] => [
    {
      symbol: "RELIANCE",
      name: "Reliance Industries",
      sector: "Energy",
      exchange: "NSE",
      logoid: "reliance",
    },
    { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Banking", exchange: "NSE" },
    { symbol: "INFY", name: "Infosys", sector: "IT", exchange: "NSE" },
  ];
  const baseOpts = (now: number) => ({
    universe: "india",
    now,
    themes: [{ name: "AI", memberCount: 3 }, { name: "EV" }] as SpotlightThemeInput[],
    indices: [
      { id: "NIFTY", title: "Nifty 50", universe: "india", memberCount: 50 },
      { id: "SPX", title: "S&P 500", universe: "usa", memberCount: 500 },
    ] as SpotlightIndexDef[],
  });

  test("same rows yield a deep-equal index reusing every previous item object", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const prevItemsRef = prev.items;
    const next = updateSpotlightIndex(prev, baseRows(), baseOpts(2000));

    expect(next.items).toEqual(prev.items);
    expect(next).toEqual(buildSpotlightIndex(baseRows(), baseOpts(2000)));
    expect(next.items).not.toBe(prevItemsRef);
    for (const item of prev.items) {
      expect(byId(next, item.id)).toBe(item);
    }
    expect(next.builtAt).toBe(2000);
    expect(next.universe).toBe("india");
    // prev is untouched
    expect(prev.items).toBe(prevItemsRef);
    expect(prev.builtAt).toBe(1000);
  });

  test("changed rows are rebuilt while unchanged items keep identity", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const rows = baseRows();
    rows[1] = { ...rows[1], name: "HDFC Bank Limited" };
    rows[2] = { ...rows[2], etf: true };
    rows[0] = { ...rows[0], logoid: "reliance-new" };
    const next = updateSpotlightIndex(prev, rows, baseOpts(2000));

    const reliance = byId(next, "stock:NSE:RELIANCE");
    expect(reliance).not.toBe(byId(prev, "stock:NSE:RELIANCE"));
    expect(reliance?.logoid).toBe("reliance-new");

    const hdfc = byId(next, "stock:NSE:HDFCBANK");
    expect(hdfc).not.toBe(byId(prev, "stock:NSE:HDFCBANK"));
    expect(hdfc?.title).toBe("HDFC Bank Limited");
    expect(hdfc?.keywords).toContain("hbl");

    const infy = byId(next, "stock:NSE:INFY");
    expect(infy).not.toBe(byId(prev, "stock:NSE:INFY"));
    expect(infy?.kind).toBe("etf");

    expect(byId(next, "sector:Energy")).toBe(byId(prev, "sector:Energy"));
    expect(next).toEqual(buildSpotlightIndex(rows, baseOpts(2000)));
  });

  test("removed rows are dropped and new rows are fresh items", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const rows: SpotlightRowInput[] = [
      baseRows()[0],
      baseRows()[1],
      { symbol: "TCS", name: "Tata Consultancy", sector: "IT", exchange: "NSE" },
    ];
    const next = updateSpotlightIndex(prev, rows, baseOpts(2000));

    expect(byId(next, "stock:NSE:INFY")).toBeUndefined();
    expect(byId(next, "stock:NSE:TCS")?.title).toBe("Tata Consultancy");
    // IT still has exactly one member, so its sector item is reused as-is
    expect(byId(next, "sector:IT")).toBe(byId(prev, "sector:IT"));
    expect(next).toEqual(buildSpotlightIndex(rows, baseOpts(2000)));
  });

  test("sector counts are recomputed each update and changed sector items are rebuilt", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const rows = [
      ...baseRows(),
      { symbol: "ICICIBANK", name: "ICICI Bank", sector: "Banking", exchange: "NSE" },
    ];
    const next = updateSpotlightIndex(prev, rows, baseOpts(2000));

    const banking = byId(next, "sector:Banking");
    expect(banking).not.toBe(byId(prev, "sector:Banking"));
    expect(banking).toMatchObject({ memberCount: 2, subtitle: "2 stocks" });
    expect(byId(next, "sector:IT")).toBe(byId(prev, "sector:IT"));
    expect(byId(next, "sector:Energy")).toBe(byId(prev, "sector:Energy"));
  });

  test("reordered rows produce the new order with the same item objects", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const rows = [...baseRows()].reverse();
    const next = updateSpotlightIndex(prev, rows, baseOpts(2000));

    expect(next.items.filter((item) => item.kind === "stock").map((item) => item.id)).toEqual([
      "stock:NSE:INFY",
      "stock:NSE:HDFCBANK",
      "stock:NSE:RELIANCE",
    ]);
    for (const item of prev.items) {
      expect(byId(next, item.id)).toBe(item);
    }
    expect(next).toEqual(buildSpotlightIndex(rows, baseOpts(2000)));
  });

  test("themes and indices follow the same passthrough and universe rules as build", () => {
    const prev = buildSpotlightIndex(baseRows(), baseOpts(1000));
    const opts = baseOpts(2000);
    opts.themes = [{ name: "AI", memberCount: 9 }, { name: "EV" }];
    const next = updateSpotlightIndex(prev, baseRows(), opts);

    const ai = byId(next, "theme:AI");
    expect(ai).not.toBe(byId(prev, "theme:AI"));
    expect(ai?.memberCount).toBe(9);
    expect(byId(next, "theme:EV")).toBe(byId(prev, "theme:EV"));
    expect(byId(next, "index:NIFTY")).toBe(byId(prev, "index:NIFTY"));

    const usaOpts = { ...baseOpts(3000), universe: "usa" };
    const usa = updateSpotlightIndex(prev, baseRows(), usaOpts);
    expect(byId(usa, "index:NIFTY")).toBeUndefined();
    expect(byId(usa, "index:SPX")).toMatchObject({ title: "S&P 500", memberCount: 500 });
    expect(usa).toEqual(buildSpotlightIndex(baseRows(), usaOpts));
    // Stocks are universe-independent, so they are still reused
    expect(byId(usa, "stock:NSE:INFY")).toBe(byId(prev, "stock:NSE:INFY"));
  });

  test("tolerates a null previous index and behaves like build", () => {
    const next = updateSpotlightIndex(asPrev(null), baseRows(), baseOpts(2000));
    expect(next).toEqual(buildSpotlightIndex(baseRows(), baseOpts(2000)));
  });
});

describe("updateSpotlightIndex work counters (6000-row poll frame)", () => {
  const bigRows = (): SpotlightRowInput[] =>
    Array.from({ length: 6000 }, (_, i) => ({
      symbol: `SYM${i}`,
      name: `Company ${i}`,
      sector: `Sector${i % 10}`,
      exchange: "NSE",
      etf: i % 10 === 0,
      logoid: `logo-${i}`,
    }));

  test("an unchanged poll frame does not re-derive per-row keywords or acronyms", () => {
    const opts = { universe: "india" };
    const prev = buildSpotlightIndex(bigRows(), opts);
    // Fresh row objects with identical fields: exactly what a snapshot poll
    // hands the update path.
    const fresh = bigRows();

    const lower = vi.spyOn(String.prototype, "toLowerCase");
    const split = vi.spyOn(String.prototype, "split");
    let lowerCalls: number;
    let splitCalls: number;
    try {
      updateSpotlightIndex(prev, fresh, { ...opts, now: 2 });
      lowerCalls = lower.mock.calls.length;
      splitCalls = split.mock.calls.length;
    } finally {
      lower.mockRestore();
      split.mockRestore();
    }

    // Legacy: 6000 joinKeywords lowercases + 10 sector-name lowercases.
    expect.soft(lowerCalls).toBeLessThanOrEqual(10);
    // Legacy: 6000 acronym() splits.
    expect.soft(splitCalls).toBe(0);

    // Parity: same ids/order/content as a cold build, and every item is the
    // previous object (the pinned identity contract).
    const next = updateSpotlightIndex(prev, fresh, { ...opts, now: 2 });
    const rebuilt = buildSpotlightIndex(fresh, { ...opts, now: 2 });
    expect(next).toEqual(rebuilt);
    expect(next.items.map((item) => item.id)).toEqual(prev.items.map((item) => item.id));
    for (const item of prev.items) expect(byId(next, item.id)).toBe(item);
    // Search results are identical too (ids and order per group).
    const flatten = (groups: { items: { id: string }[] }[]) =>
      groups.flatMap((group) => group.items.map((item) => item.id));
    expect(flatten(querySpotlightIndex(next, "company"))).toEqual(
      flatten(querySpotlightIndex(rebuilt, "company")),
    );
  });
});
