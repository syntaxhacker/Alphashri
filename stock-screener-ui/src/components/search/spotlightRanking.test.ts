import { describe, expect, test, vi } from "vitest";
import { buildSpotlightIndex } from "./spotlightIndex";
import { querySpotlightIndex, scoreSpotlightItem } from "./spotlightRanking";
import { SPOTLIGHT_INDICES } from "@/config/spotlightIndices";
import {
  SPOTLIGHT_GROUP_LABELS,
  type SpotlightGroup,
  type SpotlightIndex,
  type SpotlightItem,
} from "./spotlightTypes";

function makeItem(
  overrides: Partial<SpotlightItem> & { id: string; title: string },
): SpotlightItem {
  return { kind: "stock", keywords: "", ...overrides };
}

function makeIndex(items: SpotlightItem[]): SpotlightIndex {
  return { items, builtAt: 0, universe: "india" };
}

function flatIds(groups: SpotlightGroup[]): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

function groupIds(group: SpotlightGroup | undefined): string[] {
  return group?.items.map((item) => item.id) ?? [];
}

describe("scoreSpotlightItem tiers", () => {
  test("ranks exact > symbol prefix > symbol substring > title word > acronym/keyword > title substring > keywords > sector > fuzzy > no match", () => {
    const token = ["alpha"];
    const exact = makeItem({ id: "exact", title: "Zzz Holdings", symbol: "ALPHA" });
    const symbolPrefix = makeItem({ id: "prefix", title: "Zzz Holdings", symbol: "ALPHABET" });
    const symbolSubstring = makeItem({ id: "substr", title: "Zzz Holdings", symbol: "XALPHA" });
    const titleWord = makeItem({ id: "word", title: "Alpha Corp", symbol: "ZZZ" });
    const acronym = makeItem({
      id: "acronym",
      title: "Aardvark Lion Panda Horse Ant",
      symbol: "ZZZ",
    });
    const keywordPrefix = makeItem({
      id: "kw-prefix",
      title: "Zzz Holdings",
      symbol: "ZZZ",
      keywords: "alphabet soup",
    });
    const titleSubstring = makeItem({ id: "title-sub", title: "Xalpha Corp", symbol: "ZZZ" });
    const keywordSubstring = makeItem({
      id: "kw-sub",
      title: "Zzz Holdings",
      symbol: "ZZZ",
      keywords: "xalpha soup",
    });
    const sector = makeItem({
      id: "sector",
      title: "Zzz Holdings",
      symbol: "ZZZ",
      sector: "Alpha Sector",
    });
    const fuzzy = makeItem({ id: "fuzzy", title: "Axxlxxpxxhxax", symbol: "ZZZ" });
    const none = makeItem({
      id: "none",
      title: "Beta Corp",
      symbol: "BETA",
      keywords: "beta corp",
      sector: "Energy",
    });

    const scores = [
      exact,
      symbolPrefix,
      symbolSubstring,
      titleWord,
      acronym,
      keywordPrefix,
      titleSubstring,
      keywordSubstring,
      sector,
      fuzzy,
      none,
    ].map((item) => scoreSpotlightItem(item, token));

    expect(scores).toEqual([1000, 800, 600, 500, 450, 450, 350, 250, 200, 100, 0]);
    expect(scores[0]).toBeGreaterThan(scores[1]);
    expect(scores[3]).toBeGreaterThan(scores[4]);
    expect(scores[8]).toBeGreaterThan(scores[9]);
    expect(scores[9]).toBeGreaterThan(scores[10]);
  });

  test("multi-token scores sum per token and any unmatched token zeroes the item", () => {
    const item = makeItem({
      id: "reliance",
      title: "Reliance Industries",
      symbol: "RELIANCE",
      keywords: "reliance industries",
    });
    expect(scoreSpotlightItem(item, ["reliance", "industries"])).toBe(1500);
    expect(scoreSpotlightItem(item, ["reliance", "banking"])).toBe(0);
    expect(scoreSpotlightItem(item, ["banking", "reliance"])).toBe(0);
    expect(scoreSpotlightItem(item, [])).toBe(0);
    expect(scoreSpotlightItem(item, ["", "  "])).toBe(0);
  });

  test("is case-insensitive, strips an exchange prefix, and scores title-only items", () => {
    const prefixed = makeItem({ id: "nse", title: "Other Name", symbol: "NSE:RELIANCE" });
    expect(scoreSpotlightItem(prefixed, ["reliance"])).toBe(1000);
    expect(scoreSpotlightItem(prefixed, ["RELIANCE"])).toBe(1000);
    expect(scoreSpotlightItem(prefixed, ["ReLiAnCe!"])).toBe(1000);

    const titleOnly = makeItem({ id: "sun", title: "Sun Pharma" });
    expect(scoreSpotlightItem(titleOnly, ["sun"])).toBe(500);
    expect(scoreSpotlightItem(titleOnly, ["missing"])).toBe(0);
  });

  test("fuzzy subsequence is length-gated, order-sensitive, and window-bounded", () => {
    const reliance = makeItem({ id: "rel", title: "Reliance", symbol: "ZZZ" });
    expect(scoreSpotlightItem(reliance, ["rlnc"])).toBe(100);
    // Below the minimum token length fuzzy never fires, even though "rl"
    // is a subsequence of "reliance".
    expect(scoreSpotlightItem(reliance, ["rl"])).toBe(0);
    // Subsequence letters out of order must not match.
    expect(scoreSpotlightItem(reliance, ["ecn"])).toBe(0);

    const symbolFuzzy = makeItem({ id: "sym", title: "Zzz", symbol: "RXLXNXC" });
    expect(scoreSpotlightItem(symbolFuzzy, ["rlnc"])).toBe(100);

    // The subsequence exists in the full title but spans 63 chars, far
    // beyond the 4 x 3 window for a 3-char token, so it must not match.
    const scattered = makeItem({
      id: "scattered",
      title: `R${"x".repeat(30)}L${"x".repeat(30)}N`,
      symbol: "ZZZ",
    });
    expect(scoreSpotlightItem(scattered, ["rln"])).toBe(0);

    // An early spurious first letter must not hide a tight later window
    // (kept non-contiguous so no substring tier fires first).
    const tightLater = makeItem({
      id: "tight",
      title: `R${"x".repeat(20)}RxLxN`,
      symbol: "ZZZ",
    });
    expect(scoreSpotlightItem(tightLater, ["rln"])).toBe(100);
  });
});

describe("querySpotlightIndex empty query", () => {
  test("returns top items per group in group order, index order preserved, caps applied", () => {
    const items = [
      makeItem({ id: "s1", title: "Stock One" }),
      makeItem({ id: "sec1", title: "Banking", kind: "sector" }),
      makeItem({ id: "s2", title: "Stock Two" }),
      makeItem({ id: "idx1", title: "Nifty", kind: "index" }),
      makeItem({ id: "sec2", title: "Energy", kind: "sector" }),
      makeItem({ id: "s3", title: "Stock Three" }),
    ];
    const groups = querySpotlightIndex(makeIndex(items), "", { perGroup: 2 });

    expect(groups.map((group) => group.kind)).toEqual(["stock", "sector", "index"]);
    expect(groups.map((group) => group.label)).toEqual([
      SPOTLIGHT_GROUP_LABELS.stock,
      SPOTLIGHT_GROUP_LABELS.sector,
      SPOTLIGHT_GROUP_LABELS.index,
    ]);
    expect(groupIds(groups[0])).toEqual(["s1", "s2"]);
    expect(groupIds(groups[1])).toEqual(["sec1", "sec2"]);
    expect(groupIds(groups[2])).toEqual(["idx1"]);

    // Whitespace-only queries take the same empty path.
    expect(flatIds(querySpotlightIndex(makeIndex(items), "  \t ", { perGroup: 2 }))).toEqual(
      flatIds(groups),
    );
  });

  test("default cap is 8 per group and empty-query order is index order, not alphabetical", () => {
    const items = Array.from({ length: 10 }, (_, i) =>
      makeItem({ id: `s${i}`, title: `Stock ${9 - i}` }),
    );
    const groups = querySpotlightIndex(makeIndex(items), "");
    expect(groups).toHaveLength(1);
    expect(groupIds(groups[0])).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  });

  test("recents pass through as-is in the recent group, capped at 8 and by perGroup", () => {
    const stock = makeItem({ id: "s1", title: "Stock One" });
    const sector = makeItem({ id: "sec1", title: "Banking", kind: "sector" });
    const recentC = makeItem({ id: "recent-c", title: "Recent C", kind: "theme" });
    const recentA = makeItem({ id: "recent-a", title: "Recent A" });
    const index = makeIndex([stock, sector]);

    const groups = querySpotlightIndex(index, "", { recents: [recentC, recentA] });
    expect(groups.map((group) => group.kind)).toEqual(["recent", "stock", "sector"]);
    expect(groups[0].label).toBe(SPOTLIGHT_GROUP_LABELS.recent);
    expect(groupIds(groups[0])).toEqual(["recent-c", "recent-a"]);
    // As-is: the very same objects, in the caller's order.
    expect(groups[0].items[0]).toBe(recentC);
    expect(groups[0].items[1]).toBe(recentA);

    const manyRecents = Array.from({ length: 10 }, (_, i) =>
      makeItem({ id: `r${i}`, title: `Recent ${i}` }),
    );
    const capped = querySpotlightIndex(index, "", { recents: manyRecents });
    expect(groupIds(capped[0])).toEqual(["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
    const perGroupCapped = querySpotlightIndex(index, "", { recents: manyRecents, perGroup: 3 });
    expect(groupIds(perGroupCapped[0])).toEqual(["r0", "r1", "r2"]);
    // The caller's recents array is never mutated by capping.
    expect(manyRecents).toHaveLength(10);

    const noRecents = querySpotlightIndex(index, "", { recents: [] });
    expect(noRecents.map((group) => group.kind)).toEqual(["stock", "sector"]);
  });

  test("recents overlapping kind groups appear only in recent: ids unique, kind count = cap minus recents taken", () => {
    const s1 = makeItem({ id: "s1", title: "Stock One" });
    const s2 = makeItem({ id: "s2", title: "Stock Two" });
    const s3 = makeItem({ id: "s3", title: "Stock Three" });
    const sec1 = makeItem({ id: "sec1", title: "Banking", kind: "sector" });
    const index = makeIndex([s1, sec1, s2, s3]);
    // Recents are snapshots: distinct objects carrying the index rows' ids.
    const recents = [{ ...s2 }, { ...s1 }];

    const groups = querySpotlightIndex(index, "", { perGroup: 3, recents });
    expect(groups.map((group) => group.kind)).toEqual(["recent", "stock", "sector"]);
    expect(groupIds(groups[0])).toEqual(["s2", "s1"]);
    expect(groups[0].items[0]).toBe(recents[0]);
    // Stock pool is exactly the cap (3) and 2 were taken as recents, so
    // the stock group holds cap - taken = 1 item; sector is untouched.
    expect(groupIds(groups[1])).toEqual(["s3"]);
    expect(groupIds(groups[2])).toEqual(["sec1"]);

    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("kind groups backfill from remaining items when the pool exceeds the cap", () => {
    const stocks = Array.from({ length: 6 }, (_, i) =>
      makeItem({ id: `s${i + 1}`, title: `Stock ${i + 1}` }),
    );
    const recents = [{ ...stocks[0] }, { ...stocks[1] }];

    const groups = querySpotlightIndex(makeIndex(stocks), "", { perGroup: 3, recents });
    expect(groups.map((group) => group.kind)).toEqual(["recent", "stock"]);
    expect(groupIds(groups[0])).toEqual(["s1", "s2"]);
    expect(groupIds(groups[1])).toEqual(["s3", "s4", "s5"]);

    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("only projected recents are excluded: overflow recents may still fill their kind group", () => {
    const stocks = Array.from({ length: 6 }, (_, i) =>
      makeItem({ id: `s${i + 1}`, title: `Stock ${i + 1}` }),
    );
    const recents = stocks.map((item) => ({ ...item }));

    // perGroup 3 projects only the first 3 recents into the recent group;
    // ids stay unique because the rest surface once, in their kind group.
    const groups = querySpotlightIndex(makeIndex(stocks), "", { perGroup: 3, recents });
    expect(groupIds(groups[0])).toEqual(["s1", "s2", "s3"]);
    expect(groupIds(groups[1])).toEqual(["s4", "s5", "s6"]);

    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("non-empty queries ignore recents (empty-query shortcut only)", () => {
    const stock = makeItem({ id: "s1", title: "Alpha Stock", symbol: "ZZZ" });
    const recent = makeItem({ id: "r1", title: "Alpha Recent" });
    const groups = querySpotlightIndex(makeIndex([stock]), "alpha", { recents: [recent] });
    expect(groups.map((group) => group.kind)).toEqual(["stock"]);
    expect(flatIds(groups)).toEqual(["s1"]);
  });

  test("page/action items group in global order on an empty query, labels set", () => {
    const items = [
      makeItem({ id: "s1", title: "Stock One" }),
      makeItem({ id: "act1", title: "Toggle Theme", kind: "action", actionId: "toggle-theme" }),
      makeItem({ id: "page1", title: "Settings", kind: "page", path: "/settings" }),
      makeItem({ id: "page2", title: "Screener", kind: "page", path: "/screener" }),
    ];
    const groups = querySpotlightIndex(makeIndex(items), "");

    expect(groups.map((group) => group.kind)).toEqual(["page", "action", "stock"]);
    expect(groups.map((group) => group.label)).toEqual([
      SPOTLIGHT_GROUP_LABELS.page,
      SPOTLIGHT_GROUP_LABELS.action,
      SPOTLIGHT_GROUP_LABELS.stock,
    ]);
    // Index order preserved within each group.
    expect(groupIds(groups[0])).toEqual(["page1", "page2"]);
    expect(groupIds(groups[1])).toEqual(["act1"]);
    expect(groupIds(groups[2])).toEqual(["s1"]);
  });

  test("a recent page snapshot is deduped out of the page group (ids stay unique)", () => {
    const page1 = makeItem({ id: "page:settings", title: "Settings", kind: "page" });
    const page2 = makeItem({ id: "page:screener", title: "Screener", kind: "page" });
    const stock = makeItem({ id: "s1", title: "Stock One" });
    const recents = [{ ...page1 }];

    const groups = querySpotlightIndex(makeIndex([page1, page2, stock]), "", { recents });
    expect(groups.map((group) => group.kind)).toEqual(["recent", "page", "stock"]);
    expect(groupIds(groups[0])).toEqual(["page:settings"]);
    expect(groups[0].items[0]).toBe(recents[0]);
    expect(groupIds(groups[1])).toEqual(["page:screener"]);

    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("querySpotlightIndex non-empty query", () => {
  test("groups follow group order regardless of score or insertion order, labels set", () => {
    const items = [
      makeItem({ id: "idx", title: "Zulu Index", symbol: "ALPHA", kind: "index" }),
      makeItem({ id: "sec", title: "Alpha Sector", symbol: "ZZZ", kind: "sector" }),
      makeItem({ id: "stk-b", title: "Alpha Beta", symbol: "ZZZ" }),
      makeItem({ id: "stk-a", title: "Alpha Alpha", symbol: "ZZZ" }),
    ];
    const groups = querySpotlightIndex(makeIndex(items), "alpha");

    expect(groups.map((group) => group.kind)).toEqual(["stock", "sector", "index"]);
    expect(groups.map((group) => group.label)).toEqual([
      SPOTLIGHT_GROUP_LABELS.stock,
      SPOTLIGHT_GROUP_LABELS.sector,
      SPOTLIGHT_GROUP_LABELS.index,
    ]);
    // Equal scores inside a group fall back to title ascending.
    expect(groupIds(groups[0])).toEqual(["stk-a", "stk-b"]);
    expect(groupIds(groups[2])).toEqual(["idx"]);
  });

  test("page/action items score on query and group before market kinds regardless of score", () => {
    const items = [
      // Exact-symbol stock scores highest (1000) but groups last: group
      // order, not score, decides cross-kind placement.
      makeItem({ id: "stk", title: "Zulu Holdings", symbol: "SETTINGS" }),
      makeItem({
        id: "act",
        title: "Open Settings",
        kind: "action",
        actionId: "open-settings",
        keywords: "open settings preferences",
      }),
      // No symbol: the title-word tier (500) is what matches a page.
      makeItem({
        id: "page",
        title: "Settings",
        kind: "page",
        path: "/settings",
        keywords: "settings preferences",
      }),
      makeItem({ id: "other", title: "Unrelated Corp", symbol: "OTHER", kind: "page" }),
    ];
    const groups = querySpotlightIndex(makeIndex(items), "settings");

    expect(groups.map((group) => group.kind)).toEqual(["page", "action", "stock"]);
    expect(groups.map((group) => group.label)).toEqual(["Pages", "Actions", "Stocks"]);
    expect(flatIds(groups)).toEqual(["page", "act", "stk"]);
    expect(scoreSpotlightItem(items[2], ["settings"])).toBe(500);
  });

  test("sorts by score desc before title asc within a group", () => {
    const items = [
      makeItem({ id: "word", title: "Alpha Aardvark", symbol: "ZZZ" }),
      makeItem({ id: "exact", title: "Zulu Holdings", symbol: "ALPHA" }),
    ];
    const groups = querySpotlightIndex(makeIndex(items), "alpha");
    expect(groupIds(groups[0])).toEqual(["exact", "word"]);
  });

  test("a repeated query does not re-lowercase titles inside the sort comparator", () => {
    const items = Array.from({ length: 200 }, (_, i) =>
      makeItem({
        id: `s${String(i).padStart(3, "0")}`,
        title: `Bank ${String.fromCharCode(65 + (i % 26))}${i}`,
        symbol: `ZZZ${i}`,
      }),
    );
    const index = makeIndex(items);
    // Uncapped so the whole title order is visible, not just the first 8.
    const perGroup = items.length;
    const groupedIds = (groups: SpotlightGroup[]) =>
      groups.map((group) => ({ kind: group.kind, ids: group.items.map((item) => item.id) }));

    // First pass builds the identity-keyed views cache (titleLower included).
    const first = querySpotlightIndex(index, "bank", { perGroup });
    expect(flatIds(first).length).toBe(200);

    const lower = vi.spyOn(String.prototype, "toLowerCase");
    try {
      const second = querySpotlightIndex(index, "bank", { perGroup });
      // Only the query text itself may be lowercased: every title compare must
      // read the cached view instead of calling toLowerCase again.
      expect(lower.mock.calls.length).toBeLessThanOrEqual(1);

      // The counter alone would also pass if the title comparator were
      // dropped, so pin the actual result: same groups, same ids, same order
      // on the repeat.
      expect(groupedIds(second)).toEqual(groupedIds(first));

      // ...and pin that order against an independent oracle (every item scores
      // the same tier here, so the title ascending tiebreak decides). A
      // score-only sort would keep insertion order and fail this.
      const expectedIds = [...items]
        .sort((a, b) =>
          a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
        )
        .map((item) => item.id);
      expect(second.flatMap((group) => group.items.map((item) => item.id))).toEqual(expectedIds);
    } finally {
      lower.mockRestore();
    }
  });

  test("caps each group at perGroup (default 8)", () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      makeItem({ id: `a${i}`, title: `Alpha Item ${String(i).padStart(2, "0")}`, symbol: "ZZZ" }),
    );
    const index = makeIndex(items);

    const defaulted = querySpotlightIndex(index, "alpha");
    expect(groupIds(defaulted[0])).toEqual(["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7"]);

    const capped = querySpotlightIndex(index, "alpha", { perGroup: 3 });
    expect(groupIds(capped[0])).toEqual(["a0", "a1", "a2"]);
  });

  test("multi-token AND, case-insensitive tokenization on non-alphanumerics", () => {
    const items = [
      makeItem({
        id: "rel-ind",
        title: "Reliance Industries",
        symbol: "RELIANCE",
        keywords: "reliance industries",
      }),
      makeItem({ id: "rel-bank", title: "Reliance Bank", symbol: "RELBANK" }),
      makeItem({ id: "ind-only", title: "Industries Corp", symbol: "IND" }),
    ];
    const index = makeIndex(items);

    expect(flatIds(querySpotlightIndex(index, "  ReLiAnCe,  INDUSTRIES!! "))).toEqual(["rel-ind"]);
    expect(flatIds(querySpotlightIndex(index, "RELIANCE"))).toEqual(
      flatIds(querySpotlightIndex(index, "reliance")),
    );
    expect(querySpotlightIndex(index, "reliance missingword")).toEqual([]);
    expect(querySpotlightIndex(index, "zzzznope")).toEqual([]);
  });

  test("items with a kind missing from the group order are appended last", () => {
    const mystery = makeItem({
      id: "mystery",
      title: "Alpha Mystery",
      symbol: "ZZZ",
      kind: "mystery" as unknown as SpotlightItem["kind"],
    });
    const stock = makeItem({ id: "stock", title: "Alpha Stock", symbol: "ZZZ" });
    const index = makeIndex([mystery, stock]);

    const searched = querySpotlightIndex(index, "alpha");
    expect(searched.map((group) => group.kind)).toEqual(["stock", "mystery"]);
    expect(searched[1].label).toBe("mystery");

    const empty = querySpotlightIndex(index, "");
    expect(empty.map((group) => group.kind)).toEqual(["stock", "mystery"]);
  });

  test("empty index and zero cap yield no groups, and the index is never mutated", () => {
    expect(querySpotlightIndex(makeIndex([]), "")).toEqual([]);
    expect(querySpotlightIndex(makeIndex([]), "alpha")).toEqual([]);

    const items = [
      makeItem({ id: "b", title: "Alpha Beta", symbol: "ZZZ" }),
      makeItem({ id: "a", title: "Alpha Alpha", symbol: "ZZZ" }),
      makeItem({ id: "c", title: "Other Corp", symbol: "OTHER" }),
    ];
    const index = makeIndex(items);
    expect(querySpotlightIndex(index, "alpha", { perGroup: 0 })).toEqual([]);
    expect(querySpotlightIndex(index, "", { perGroup: 0 })).toEqual([]);

    querySpotlightIndex(index, "alpha");
    querySpotlightIndex(index, "");
    expect(index.items.map((item) => item.id)).toEqual(["b", "a", "c"]);
  });
});

describe("querySpotlightIndex at scale (6000 synthetic items)", () => {
  test("finds exactly the planted matches across kinds, with no zero-score leakage", () => {
    const kinds: SpotlightItem["kind"][] = ["stock", "etf", "sector", "theme", "index"];
    const items: SpotlightItem[] = Array.from({ length: 6000 }, (_, i) => {
      const reliance = i % 997 === 0;
      return makeItem({
        id: `item-${i}`,
        kind: kinds[i % kinds.length],
        title: reliance ? `Reliance Item ${i}` : `Company ${i}`,
        symbol: `SYM${i}`,
        keywords: reliance ? `sym${i} reliance item ${i}` : `sym${i} company ${i}`,
        sector: "Energy",
      });
    });
    const index = makeIndex(items);

    const relianceGroups = querySpotlightIndex(index, "reliance", { perGroup: 100 });
    expect(relianceGroups.map((group) => group.kind)).toEqual([
      "stock",
      "etf",
      "sector",
      "theme",
      "index",
    ]);
    expect([...flatIds(relianceGroups)].sort()).toEqual(
      [0, 997, 1994, 2991, 3988, 4985, 5982].map((i) => `item-${i}`).sort(),
    );
    expect(
      relianceGroups.every((group) =>
        group.items.every((item) => item.title.startsWith("Reliance")),
      ),
    ).toBe(true);

    // Exact-symbol lookup lands on exactly one of the 6000.
    expect(flatIds(querySpotlightIndex(index, "sym5999"))).toEqual(["item-5999"]);

    // A broad token returns every non-Reliance item (6000 - 7 planted).
    const companyGroups = querySpotlightIndex(index, "company", { perGroup: 10000 });
    const companyItems = companyGroups.flatMap((group) => group.items);
    expect(companyItems).toHaveLength(5993);
    expect(companyItems.every((item) => item.title.startsWith("Company"))).toBe(true);

    expect(querySpotlightIndex(index, "zzzznope")).toEqual([]);
  });
});

describe("real SPOTLIGHT_INDICES registry queries", () => {
  const indiaIndex = buildSpotlightIndex([], {
    universe: "india",
    indices: SPOTLIGHT_INDICES,
  });
  const usaIndex = buildSpotlightIndex([], {
    universe: "usa",
    indices: SPOTLIGHT_INDICES,
  });

  const hasIndexItem = (groups: SpotlightGroup[], id: string) =>
    groups.some((group) => group.items.some((item) => item.kind === "index" && item.id === id));

  test.each([
    ["nifty 200", "index:NIFTY200"],
    ["nifty200", "index:NIFTY200"],
    ["NIFTY 200", "index:NIFTY200"],
    ["nifty 500", "index:NIFTY500"],
    ["midcap 150", "index:NIFTYMIDCAP150"],
    ["bank nifty", "index:BANKNIFTY"],
    ["sensex", "index:SENSEX"],
    ["india vix", "index:INDIAVIX"],
  ])("india query %j finds %s", (query, id) => {
    expect(hasIndexItem(querySpotlightIndex(indiaIndex, query), id)).toBe(true);
  });

  test.each([
    ["nasdaq 100", "index:nasdaq100"],
    ["s&p 500", "index:sp500"],
  ])("usa query %j finds %s", (query, id) => {
    expect(hasIndexItem(querySpotlightIndex(usaIndex, query), id)).toBe(true);
  });

  // The reported bug: "nifty 200" must score the spaceless NIFTY200 title as
  // two word-prefix hits (500 + 500), like the spaced title "Nifty 200" —
  // not word-prefix + substring (500 + 350).
  test("spaceless index titles score digit tokens at the word-prefix tier", () => {
    const byId = (id: string) => indiaIndex.items.find((item) => item.id === id);
    expect(scoreSpotlightItem(byId("index:NIFTY200")!, ["nifty", "200"])).toBe(1000);
    expect(scoreSpotlightItem(byId("index:NIFTY500")!, ["nifty", "500"])).toBe(1000);
    // "midcap" is mid-word in NIFTYMIDCAP150 (substring 350); "150" is its
    // trailing digit run and must reach the title word-prefix tier (500).
    expect(scoreSpotlightItem(byId("index:NIFTYMIDCAP150")!, ["midcap", "150"])).toBe(850);
  });
});

describe("digit-boundary title words", () => {
  test("alpha<->digit runs tokenize like spaced words (parity spaceless vs spaced)", () => {
    const spaceless = makeItem({ id: "idx", title: "NIFTY200", kind: "index", keywords: "nifty200 india" });
    const spaced = makeItem({ id: "idx2", title: "Nifty 200", kind: "index", keywords: "nifty 200 india" });
    expect(scoreSpotlightItem(spaceless, ["nifty", "200"])).toBe(1000);
    expect(scoreSpotlightItem(spaced, ["nifty", "200"])).toBe(1000);
    // A single spaceless query token still matches via the word-prefix tier.
    expect(scoreSpotlightItem(spaceless, ["nifty200"])).toBe(500);
  });

  test("stock names keep working across digit boundaries (360ONE, M&M)", () => {
    // Title "360ONE": digit run + alpha run. "one" is a word-prefix hit.
    const one = makeItem({ id: "one", title: "360ONE", symbol: "ZZZ" });
    expect(scoreSpotlightItem(one, ["one"])).toBe(500);
    expect(scoreSpotlightItem(one, ["360"])).toBe(500);
    // Symbol exact-match tier is untouched by title digit splitting.
    const symbolItem = makeItem({ id: "one2", title: "Other", symbol: "360ONE" });
    expect(scoreSpotlightItem(symbolItem, ["360one"])).toBe(1000);
    // Punctuation-separated letters behave as before.
    const mm = makeItem({ id: "mm", title: "M&M", symbol: "ZZZ" });
    expect(scoreSpotlightItem(mm, ["m"])).toBe(500);
  });
});

describe("derived-views cache", () => {
  test("repeated queries on the same item objects return identical results", () => {
    const items = [
      makeItem({ id: "rel", title: "Reliance Industries", symbol: "RELIANCE" }),
      makeItem({ id: "oth", title: "Other Corp", symbol: "OTHER" }),
    ];
    const index = makeIndex(items);
    const first = flatIds(querySpotlightIndex(index, "reliance"));
    const second = flatIds(querySpotlightIndex(index, "reliance"));
    expect(first).toEqual(["rel"]);
    expect(second).toEqual(first);
    // A different token against the same cached objects still scores fresh.
    expect(scoreSpotlightItem(items[0], ["industries"])).toBe(500);
    expect(scoreSpotlightItem(items[0], ["reliance"])).toBe(1000);
  });

  test("a replaced item object (incremental index row) is scored from its new fields", () => {
    const original = makeItem({ id: "x", title: "Alpha Corp", symbol: "ZZZ" });
    expect(scoreSpotlightItem(original, ["alpha"])).toBe(500);

    const replaced: SpotlightItem = { ...original, title: "Beta Corp", symbol: "BETA" };
    expect(scoreSpotlightItem(replaced, ["alpha"])).toBe(0);
    expect(scoreSpotlightItem(replaced, ["beta"])).toBe(1000);
  });
});
