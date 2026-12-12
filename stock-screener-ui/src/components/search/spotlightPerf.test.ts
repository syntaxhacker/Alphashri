import { describe, expect, test } from "vitest";
import { SPOTLIGHT_INDICES } from "@/config/spotlightIndices";
import {
  buildGlobalSpotlightIndex,
  globalSpotlightPageActionItems,
  updateGlobalSpotlightIndex,
} from "./globalSpotlightIndex";
import { querySpotlightIndex, scoreSpotlightItem } from "./spotlightRanking";
import type {
  SpotlightIndex,
  SpotlightRowInput,
  SpotlightThemeInput,
} from "./spotlightTypes";

// G08 perf budgets for the global spotlight path. Deterministic identity /
// count assertions are the primary gate (they hold on any machine); the
// wall-clock budgets are secondary, set generously above the idle-machine
// measurements recorded at the budget constants below so a loaded CI host
// does not flake, while a real regression (extra full-index scans, fresh
// objects defeating the views cache) still trips them by a wide margin.

// Wall-clock budgets (ms), each ~10-15x the best-of-5 measurement on an
// idle host recorded 2026-12-12 (>=90% idle, 6000-row global index):
// build ~17ms, poll update ~20ms, cold first query ~35ms, warm queries
// ~1-3ms. Re-measure before raising any of these.
const BUILD_BUDGET_MS = 250;
const UPDATE_BUDGET_MS = 250;
const COLD_QUERY_BUDGET_MS = 400;
const QUERY_BUDGET_MS = 30;
const EMPTY_QUERY_BUDGET_MS = 15;

const SECTORS = [
  "Banking",
  "Energy",
  "IT",
  "Pharma",
  "Auto",
  "Metals",
  "FMCG",
  "Telecom",
  "Infra",
  "Media",
  "Realty",
  "Chemicals",
] as const;

function makeRows(count = 6000): SpotlightRowInput[] {
  return Array.from({ length: count }, (_, i) => ({
    symbol: `SYM${i}`,
    name: SECTORS[i % SECTORS.length] === "Banking" ? `Bank Corp ${i}` : `Company ${i}`,
    sector: SECTORS[i % SECTORS.length],
    exchange: "NSE",
    etf: i % 100 === 0,
    logoid: `logo-${i}`,
  }));
}

const THEMES: SpotlightThemeInput[] = [
  { name: "AI", memberCount: 42 },
  { name: "Defence", memberCount: 12 },
];

function byId(index: SpotlightIndex, id: string) {
  return index.items.find((item) => item.id === id);
}

function bestOfRuns(runs: number, fn: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

describe("spotlight perf: identity-preserving refresh (primary, deterministic)", () => {
  test("default page/action items are module-stable across calls and builds", () => {
    const first = globalSpotlightPageActionItems("india");
    const second = globalSpotlightPageActionItems("india");
    expect(second).not.toBe(first);
    expect(second).toHaveLength(first.length);
    first.forEach((item, i) => expect(second[i]).toBe(item));

    const buildA = buildGlobalSpotlightIndex({ universe: "india", rows: [], now: 1 });
    const buildB = buildGlobalSpotlightIndex({ universe: "india", rows: [], now: 2 });
    for (const item of buildA.items) {
      expect(byId(buildB, item.id)).toBe(item);
    }

    // Pages are shared across universes; only the switch action differs.
    const usa = buildGlobalSpotlightIndex({ universe: "usa", rows: [], now: 3 });
    expect(byId(usa, "page:home")).toBe(byId(buildA, "page:home"));
    expect(byId(usa, "action:switch-universe-india")).toBeDefined();
    expect(byId(buildA, "action:switch-universe-usa")).toBeDefined();
  });

  test("update with fresh-but-equal rows reuses 100% of item objects", () => {
    const prev = buildGlobalSpotlightIndex({
      universe: "india",
      rows: makeRows(),
      themes: THEMES,
      indices: SPOTLIGHT_INDICES,
      now: 1000,
    });
    const next = updateGlobalSpotlightIndex(prev, {
      universe: "india",
      rows: makeRows(),
      themes: THEMES.map((theme) => ({ ...theme })),
      indices: SPOTLIGHT_INDICES,
      now: 2000,
    });

    expect(next.items).not.toBe(prev.items);
    expect(next.builtAt).toBe(2000);
    expect(next).toEqual(
      buildGlobalSpotlightIndex({
        universe: "india",
        rows: makeRows(),
        themes: THEMES,
        indices: SPOTLIGHT_INDICES,
        now: 2000,
      }),
    );

    const prevById = new Map(prev.items.map((item) => [item.id, item]));
    let preserved = 0;
    for (const item of next.items) {
      if (prevById.get(item.id) === item) preserved += 1;
    }
    expect(preserved).toBe(next.items.length);
    expect(preserved / next.items.length).toBe(1);
  });

  test("update replaces only changed/new items and keeps unchanged identity", () => {
    const rows: SpotlightRowInput[] = [
      { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE", logoid: "rel" },
      { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Banking", exchange: "NSE" },
      { symbol: "INFY", name: "Infosys", sector: "IT", exchange: "NSE" },
      { symbol: "TCS", name: "Tata Consultancy", sector: "IT", exchange: "NSE" },
    ];
    const prev = buildGlobalSpotlightIndex({
      universe: "india",
      rows,
      themes: THEMES,
      indices: SPOTLIGHT_INDICES,
      now: 1000,
    });

    const nextRows: SpotlightRowInput[] = [
      rows[0],
      { ...rows[1], name: "HDFC Bank Limited" },
      // INFY removed; TCS unchanged; a new Banking row shifts that sector count.
      rows[3],
      { symbol: "ICICIBANK", name: "ICICI Bank", sector: "Banking", exchange: "NSE" },
    ];
    const next = updateGlobalSpotlightIndex(prev, {
      universe: "india",
      rows: nextRows,
      themes: [{ name: "AI", memberCount: 99 }, { name: "Defence", memberCount: 12 }],
      indices: SPOTLIGHT_INDICES,
      now: 2000,
    });

    // Unchanged rows/items keep identity.
    expect(byId(next, "stock:NSE:RELIANCE")).toBe(byId(prev, "stock:NSE:RELIANCE"));
    expect(byId(next, "stock:NSE:TCS")).toBe(byId(prev, "stock:NSE:TCS"));
    // Removing INFY drops IT from 2 members to 1, so that sector rebuilds.
    expect(byId(next, "sector:IT")).not.toBe(byId(prev, "sector:IT"));
    expect(byId(next, "sector:IT")?.memberCount).toBe(1);
    expect(byId(next, "sector:Energy")).toBe(byId(prev, "sector:Energy"));
    expect(byId(next, "theme:Defence")).toBe(byId(prev, "theme:Defence"));
    expect(byId(next, "page:home")).toBe(byId(prev, "page:home"));

    // Changed rows are fresh objects carrying the new fields.
    const hdfc = byId(next, "stock:NSE:HDFCBANK");
    expect(hdfc).not.toBe(byId(prev, "stock:NSE:HDFCBANK"));
    expect(hdfc?.title).toBe("HDFC Bank Limited");
    expect(byId(next, "sector:Banking")).not.toBe(byId(prev, "sector:Banking"));
    expect(byId(next, "sector:Banking")?.memberCount).toBe(2);
    expect(byId(next, "theme:AI")).not.toBe(byId(prev, "theme:AI"));
    expect(byId(next, "theme:AI")?.memberCount).toBe(99);

    expect(byId(next, "stock:NSE:INFY")).toBeUndefined();
    expect(byId(next, "stock:NSE:ICICIBANK")?.title).toBe("ICICI Bank");
    expect(next).toEqual(
      buildGlobalSpotlightIndex({
        universe: "india",
        rows: nextRows,
        themes: [{ name: "AI", memberCount: 99 }, { name: "Defence", memberCount: 12 }],
        indices: SPOTLIGHT_INDICES,
        now: 2000,
      }),
    );
  });

  test("null or other-universe previous index builds fresh market items, pages stay stable", () => {
    const rows = makeRows(50);
    const prev = buildGlobalSpotlightIndex({
      universe: "india",
      rows,
      indices: SPOTLIGHT_INDICES,
      now: 1,
    });

    const fromNull = updateGlobalSpotlightIndex(null, {
      universe: "india",
      rows: makeRows(50),
      indices: SPOTLIGHT_INDICES,
      now: 2,
    });
    expect(fromNull).toEqual(
      buildGlobalSpotlightIndex({ universe: "india", rows: makeRows(50), indices: SPOTLIGHT_INDICES, now: 2 }),
    );

    const usa = updateGlobalSpotlightIndex(prev, {
      universe: "usa",
      rows: makeRows(50),
      indices: SPOTLIGHT_INDICES,
      now: 3,
    });
    expect(byId(usa, "stock:NSE:SYM0")).not.toBe(byId(prev, "stock:NSE:SYM0"));
    expect(byId(usa, "page:home")).toBe(byId(prev, "page:home"));
    expect(byId(usa, "index:nifty50")).toBeUndefined();
  });

  test("views cache hits by identity after a refresh: re-query returns the same objects", () => {
    const rows: SpotlightRowInput[] = [
      { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE" },
      { symbol: "HDFCBANK", name: "HDFC Bank", sector: "Banking", exchange: "NSE" },
    ];
    const prev = buildGlobalSpotlightIndex({ universe: "india", rows, now: 1 });
    const reliance = byId(prev, "stock:NSE:RELIANCE")!;
    // Prime the ranking views cache for this exact object.
    expect(scoreSpotlightItem(reliance, ["industries"])).toBe(500);

    const next = updateGlobalSpotlightIndex(prev, {
      universe: "india",
      rows: rows.map((row) => ({ ...row })),
      now: 2,
    });
    const refreshed = byId(next, "stock:NSE:RELIANCE")!;
    expect(refreshed).toBe(reliance);

    // In-place mutation is invisible to the identity-keyed views cache, so
    // the refreshed object still scores from its cached (old-title) views,
    // while a fresh copy of the mutated fields scores differently.
    const originalTitle = refreshed.title;
    try {
      refreshed.title = "Zzz Changed";
      expect(scoreSpotlightItem(refreshed, ["industries"])).toBe(500);
      expect(scoreSpotlightItem(refreshed, ["changed"])).toBe(0);
      expect(scoreSpotlightItem({ ...refreshed }, ["industries"])).toBe(450);
      expect(scoreSpotlightItem({ ...refreshed }, ["changed"])).toBe(500);
    } finally {
      refreshed.title = originalTitle;
    }

    const beforeIds = querySpotlightIndex(prev, "bank").flatMap((g) => g.items.map((i) => i.id));
    const afterGroups = querySpotlightIndex(next, "bank");
    expect(afterGroups.flatMap((g) => g.items.map((i) => i.id))).toEqual(beforeIds);
    for (const group of afterGroups) {
      for (const item of group.items) {
        expect(byId(prev, item.id)).toBe(item);
      }
    }
  });
});

describe("spotlight perf: 6000-row wall-clock budgets (secondary, generous)", () => {
  test("builds, counts and queries a 6000-row global index within budget", () => {
    const rows = makeRows();
    const indiaIndexCount = SPOTLIGHT_INDICES.filter((def) => def.universe === "india").length;

    // Warm-up so JIT / module init does not pollute the best-of measurement.
    buildGlobalSpotlightIndex({ universe: "india", rows, themes: THEMES, indices: SPOTLIGHT_INDICES });

    const buildMs = bestOfRuns(5, () => {
      buildGlobalSpotlightIndex({
        universe: "india",
        rows,
        themes: THEMES,
        indices: SPOTLIGHT_INDICES,
      });
    });

    const index = buildGlobalSpotlightIndex({
      universe: "india",
      rows,
      themes: THEMES,
      indices: SPOTLIGHT_INDICES,
      now: 12345,
    });

    // Counts first (deterministic): 6000 stocks/etfs + 12 sectors + themes +
    // india indices + 20 pages + 1 switch action.
    expect(index.items.filter((i) => i.kind === "stock" || i.kind === "etf")).toHaveLength(6000);
    expect(index.items.filter((i) => i.kind === "sector")).toHaveLength(SECTORS.length);
    expect(index.items.filter((i) => i.kind === "theme")).toHaveLength(THEMES.length);
    expect(index.items.filter((i) => i.kind === "index")).toHaveLength(indiaIndexCount);
    expect(index.items.filter((i) => i.kind === "page")).toHaveLength(20);
    expect(index.items.filter((i) => i.kind === "action")).toHaveLength(1);
    expect(index.items).toHaveLength(6000 + SECTORS.length + THEMES.length + indiaIndexCount + 21);

    // Correctness of the budgeted queries, independent of timing.
    expect(
      querySpotlightIndex(index, "nifty 200").some((g) =>
        g.items.some((i) => i.id === "index:NIFTY200"),
      ),
    ).toBe(true);
    const bankGroups = querySpotlightIndex(index, "bank");
    expect(bankGroups.some((g) => g.items.some((i) => i.id === "sector:Banking"))).toBe(true);
    expect(querySpotlightIndex(index, "")).not.toEqual([]);

    // Cold query: the first query per index pays views-cache construction.
    const coldIndex = buildGlobalSpotlightIndex({
      universe: "india",
      rows,
      themes: THEMES,
      indices: SPOTLIGHT_INDICES,
    });
    const coldStart = performance.now();
    querySpotlightIndex(coldIndex, "bank");
    const coldQueryMs = performance.now() - coldStart;

    const queryMs = (query: string) =>
      bestOfRuns(5, () => {
        querySpotlightIndex(index, query);
      });
    const nifty200Ms = queryMs("nifty 200");
    const bankMs = queryMs("bank");
    const emptyMs = queryMs("");

    // Bounds are ~10-15x the idle-host measurements recorded at the budget
    // constants above (best-of-5, >=90% idle): build ~17ms, cold
    // "bank" ~35ms, warm "nifty 200" ~2.8ms, warm "bank" ~2.1ms, warm ""
    // ~1.2ms. A bound this loose only trips on a real regression (e.g. a
    // full re-scan per keystroke), not on a loaded CI host.
    expect(buildMs).toBeLessThan(BUILD_BUDGET_MS);
    expect(nifty200Ms).toBeLessThan(QUERY_BUDGET_MS);
    expect(bankMs).toBeLessThan(QUERY_BUDGET_MS);
    expect(emptyMs).toBeLessThan(EMPTY_QUERY_BUDGET_MS);
    expect(coldQueryMs).toBeLessThan(COLD_QUERY_BUDGET_MS);
  });

  test("poll-refresh update of a 6000-row index stays within budget", () => {
    const prev = buildGlobalSpotlightIndex({
      universe: "india",
      rows: makeRows(),
      themes: THEMES,
      indices: SPOTLIGHT_INDICES,
    });
    const freshRows = makeRows();

    const updateMs = bestOfRuns(5, () => {
      updateGlobalSpotlightIndex(prev, {
        universe: "india",
        rows: freshRows,
        themes: THEMES,
        indices: SPOTLIGHT_INDICES,
      });
    });
    // ~12x the measured best-of-5 update time (~20ms on an idle host).
    expect(updateMs).toBeLessThan(UPDATE_BUDGET_MS);
  });
});
