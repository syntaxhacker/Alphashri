// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { querySpotlightIndex, scoreSpotlightItem } from "./spotlightRanking";
import { buildSpotlightIndex } from "./spotlightIndex";
import {
  SPOTLIGHT_CACHE_MAX_CHARS,
  loadSpotlightCache,
  saveSpotlightCache,
  spotlightCacheKey,
  type SpotlightStorageLike,
} from "./spotlightCache";
import {
  loadRecents,
  pushRecent,
  recentsStorageKey,
  type StorageLike,
} from "./spotlightRecents";
import { spotlightApplyPatch } from "./spotlightApply";
import type {
  SpotlightIndex,
  SpotlightIndexDef,
  SpotlightItem,
  SpotlightRowInput,
  SpotlightThemeInput,
} from "./spotlightTypes";

const T0 = 1_700_000_000_000;

function makeItem(overrides: Partial<SpotlightItem> & { id: string; title: string }): SpotlightItem {
  return { kind: "stock", keywords: "", ...overrides };
}

function makeIndex(items: SpotlightItem[]): SpotlightIndex {
  return { items, builtAt: 0, universe: "india" };
}

function flatIds(groups: ReturnType<typeof querySpotlightIndex>): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

const asItem = (value: unknown): SpotlightItem => value as SpotlightItem;
const asRow = (row: unknown): SpotlightRowInput => row as SpotlightRowInput;
const asIndexDef = (def: unknown): SpotlightIndexDef => def as SpotlightIndexDef;

describe("edge-pin: ranking empty / unicode queries", () => {
  test("edge-pin: blank, punctuation-only and emoji-only queries all take the empty path", () => {
    const items = [
      makeItem({ id: "s1", title: "Alpha Stock", symbol: "ALPHA" }),
      makeItem({ id: "sec1", title: "Banking", kind: "sector" }),
    ];
    const index = makeIndex(items);
    const empty = flatIds(querySpotlightIndex(index, ""));
    for (const query of ["   ", "!!!", "— —", "🚀✨", ".,;: \t"]) {
      expect(flatIds(querySpotlightIndex(index, query))).toEqual(empty);
    }
    expect(scoreSpotlightItem(items[0], ["!!!", "🚀"])).toBe(0);
  });

  test("edge-pin: accented latin matches its ascii stem; cyrillic-only query has no tokens (empty path)", () => {
    const accented = makeItem({ id: "cafe", title: "Café Reliance", symbol: "ZZZ" });
    // "café" tokenizes to "caf" (é is a separator), matching the title word stem.
    expect(scoreSpotlightItem(accented, ["café"])).toBe(500);

    const mixed = makeItem({ id: "mixed", title: "Привет Corp", symbol: "QQQ" });
    // Latin words in a mixed-script title stay searchable.
    expect(scoreSpotlightItem(mixed, ["corp"])).toBe(500);
    // A cyrillic-only query yields no [a-z0-9] tokens, so it behaves like "".
    const index = makeIndex([mixed]);
    expect(flatIds(querySpotlightIndex(index, "привет"))).toEqual(
      flatIds(querySpotlightIndex(index, "")),
    );
  });
});

describe("edge-pin: ranking fuzzy bounds, acronyms, long queries", () => {
  test("edge-pin: fuzzy subsequence spanning exactly 4x token length matches; 4x+1 does not", () => {
    const within = makeItem({ id: "in", title: `a${"x".repeat(9)}bc`, symbol: "ZZZ" });
    const beyond = makeItem({ id: "out", title: `a${"x".repeat(10)}bc`, symbol: "ZZZ" });
    // Token "abc": first match spans 12 chars (allowed) vs 13 chars (> 4*3, rejected).
    expect(scoreSpotlightItem(within, ["abc"])).toBe(100);
    expect(scoreSpotlightItem(beyond, ["abc"])).toBe(0);
  });

  test("edge-pin: acronym collisions tie at 450 and fall back to title order", () => {
    const alphaBeta = makeItem({ id: "ab1", title: "Alpha Beta", symbol: "ZZZ" });
    const aardvark = makeItem({ id: "ab2", title: "Aardvark Badger", symbol: "ZZZ" });
    expect(scoreSpotlightItem(alphaBeta, ["ab"])).toBe(450);
    expect(scoreSpotlightItem(aardvark, ["ab"])).toBe(450);
    expect(flatIds(querySpotlightIndex(makeIndex([alphaBeta, aardvark]), "ab"))).toEqual([
      "ab2",
      "ab1",
    ]);
  });

  test("edge-pin: 200-char queries (exact long symbol, punct-padded, unmatched token) behave sanely", () => {
    const longSymbol = "A".repeat(200);
    const exact = makeItem({ id: "long", title: "Zzz Holdings", symbol: longSymbol });
    expect(scoreSpotlightItem(exact, [longSymbol])).toBe(1000);
    expect(flatIds(querySpotlightIndex(makeIndex([exact]), longSymbol))).toEqual(["long"]);

    const alpha = makeItem({ id: "a1", title: "Alpha Corp", symbol: "ZZZ" });
    const padded = `${"!".repeat(98)}alpha${"!".repeat(97)}`;
    expect(padded).toHaveLength(200);
    expect(flatIds(querySpotlightIndex(makeIndex([alpha]), padded))).toEqual(["a1"]);
    // One unmatched long token zeroes the whole AND query.
    expect(querySpotlightIndex(makeIndex([alpha]), `alpha ${"x".repeat(194)}`)).toEqual([]);
    expect(querySpotlightIndex(makeIndex([alpha]), "z".repeat(200))).toEqual([]);
  });
});

describe("ranking duplicate ids and malformed items (bugs)", () => {
  test("bug: duplicate ids across kinds appear once on a scored query (highest-ranked occurrence wins)", () => {
    const dupStock = makeItem({ id: "dup", title: "Alpha Stock", symbol: "ZZZ" });
    const dupTheme = makeItem({ id: "dup", kind: "theme", title: "Alpha Theme" });
    const other = makeItem({ id: "other", title: "Alpha Other", symbol: "ZZZ" });
    const groups = querySpotlightIndex(makeIndex([dupStock, dupTheme, other]), "alpha");
    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
    // Equal scores: title asc puts the stock occurrence first, so it wins the id.
    expect(ids).toEqual(["other", "dup"]);
    expect(groups.map((group) => group.kind)).toEqual(["stock"]);
  });

  test("bug: duplicate ids in recents and across index kinds stay unique on the empty path (dedupe before cap)", () => {
    const stockDup = makeItem({ id: "dup", title: "Dup Stock" });
    const themeDup = makeItem({ id: "dup", kind: "theme", title: "Dup Theme" });
    const s3 = makeItem({ id: "s3", title: "Stock Three" });
    const sectorRy = makeItem({ id: "ry", kind: "sector", title: "Sector Ry" });
    const index = makeIndex([stockDup, themeDup, s3, sectorRy]);

    const recentDupA = { ...stockDup };
    const recentDupB = { ...themeDup, title: "Dup Again" };
    const recentY = makeItem({ id: "ry", title: "Recent Y" });
    const groups = querySpotlightIndex(index, "", {
      perGroup: 2,
      recents: [recentDupA, recentDupB, recentY],
    });
    const ids = flatIds(groups);
    expect(new Set(ids).size).toBe(ids.length);
    // Dedupe-then-cap: the second "dup" recent does not consume a recent slot.
    expect(groups[0].kind).toBe("recent");
    expect(groups[0].items.map((item) => item.id)).toEqual(["dup", "ry"]);
    expect(groups[0].items[0]).toBe(recentDupA);
    expect(groups[0].items[1]).toBe(recentY);
    expect(flatIds(groups)).toEqual(["dup", "ry", "s3"]);
  });

  test("bug: null / non-object index items do not crash scoring or querying", () => {
    expect(scoreSpotlightItem(asItem(null), ["alpha"])).toBe(0);
    const valid = makeItem({ id: "v1", title: "Alpha Corp", symbol: "ZZZ" });
    const index = makeIndex([asItem(null), valid, asItem(undefined), asItem("junk")]);
    expect(flatIds(querySpotlightIndex(index, "alpha"))).toEqual(["v1"]);
    expect(flatIds(querySpotlightIndex(index, ""))).toEqual(["v1"]);
  });
});

describe("edge-pin: index builder collisions", () => {
  const byId = (index: ReturnType<typeof buildSpotlightIndex>, id: string) =>
    index.items.find((item) => item.id === id);

  test("edge-pin: etf+stock same symbol on different exchanges both kept; same exchange collides (first wins)", () => {
    const index = buildSpotlightIndex([
      { symbol: "X", name: "Stock X", exchange: "NSE", etf: false },
      { symbol: "X", name: "ETF X Same Exchange", exchange: "NSE", etf: true },
      { symbol: "X", name: "ETF X BSE", exchange: "BSE", etf: true },
    ]);
    expect(byId(index, "stock:NSE:X")).toMatchObject({ kind: "stock", title: "Stock X" });
    expect(byId(index, "stock:BSE:X")).toMatchObject({ kind: "etf", title: "ETF X BSE" });
    expect(index.items.filter((item) => item.kind === "stock" || item.kind === "etf")).toHaveLength(2);
  });

  test("edge-pin: whitespace-trimmed duplicate rows/themes dedupe and do not double-count sectors", () => {
    const index = buildSpotlightIndex(
      [
        { symbol: " TCS ", name: "First", exchange: "NSE", sector: "IT" },
        { symbol: "TCS", name: "Second", exchange: "NSE", sector: "Banking" },
        { symbol: "INFY", name: "Infosys", exchange: "NSE", sector: "IT" },
        asRow({ symbol: 123, name: "Numeric Symbol" }),
      ],
      {
        themes: [
          { name: " AI ", memberCount: 1 },
          { name: "AI", memberCount: 2 },
        ] as SpotlightThemeInput[],
      },
    );
    expect(byId(index, "stock:NSE:TCS")?.title).toBe("First");
    expect(byId(index, "sector:IT")?.memberCount).toBe(2);
    expect(byId(index, "sector:Banking")).toBeUndefined();
    expect(byId(index, "theme:AI")?.memberCount).toBe(1);
    expect(index.items.some((item) => item.title === "Numeric Symbol")).toBe(false);
  });

  test("edge-pin: duplicate index defs dedupe (first wins) and blank index title falls back to the def id", () => {
    const index = buildSpotlightIndex([], {
      indices: [
        asIndexDef({ id: "nifty", title: " ", universe: "india" }),
        asIndexDef({ id: " nifty ", title: "Duplicate Title", universe: "india" }),
      ],
    });
    const indices = index.items.filter((item) => item.kind === "index");
    expect(indices).toHaveLength(1);
    expect(indices[0]).toMatchObject({ id: "index:nifty", title: "nifty" });
  });

  test("edge-pin: a 1-stock sector builds and ranks (stock via keywords, sector via title)", () => {
    const index = buildSpotlightIndex([
      { symbol: "ONLY", name: "Only Corp", sector: "Solo", exchange: "NSE" },
    ]);
    expect(byId(index, "sector:Solo")).toMatchObject({
      subtitle: "1 stock",
      memberCount: 1,
    });
    const groups = querySpotlightIndex(index, "solo");
    expect(groups.map((group) => group.kind)).toEqual(["stock", "sector"]);
    expect(flatIds(groups)).toEqual(["stock:NSE:ONLY", "sector:Solo"]);
  });
});

// --- cache / recents helpers ---
function cacheItem(overrides: Partial<SpotlightItem> = {}): SpotlightItem {
  return {
    id: "stock:NSE:AAA",
    kind: "stock",
    title: "AAA Corp",
    symbol: "AAA",
    exchange: "NSE",
    keywords: "aaa corp",
    ...overrides,
  };
}

function memoryCacheStorage(): SpotlightStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

function seedCache(storage: SpotlightStorageLike, universe: string, payload: unknown): void {
  storage.setItem(spotlightCacheKey(universe), JSON.stringify(payload));
}

function cachePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    savedAt: T0,
    universe: "india",
    builtAt: T0,
    items: [cacheItem()],
    ...overrides,
  };
}

describe("spotlightCache corrupt payloads (bugs + pins)", () => {
  test("bug: oversize cached payload (> MAX_CHARS) is rejected on load, mirroring the save guard", () => {
    const storage = memoryCacheStorage();
    const pad = SPOTLIGHT_CACHE_MAX_CHARS;
    const hugeItem = cacheItem({ keywords: "x".repeat(pad) });
    const raw = JSON.stringify(cachePayload({ items: [hugeItem] }));
    expect(raw.length).toBeGreaterThan(SPOTLIGHT_CACHE_MAX_CHARS);
    storage.setItem(spotlightCacheKey("india"), raw);
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
  });

  test("bug: duplicate ids in cached items are deduped, first occurrence wins", () => {
    const storage = memoryCacheStorage();
    const first = cacheItem({ id: "dup", title: "First" });
    const second = cacheItem({ id: "dup", title: "Second" });
    const unique = cacheItem({ id: "stock:NSE:BBB", title: "BBB Corp", symbol: "BBB" });
    seedCache(storage, "india", cachePayload({ items: [first, second, unique] }));
    expect(loadSpotlightCache("india", storage, T0 + 1000)?.items).toEqual([first, unique]);
  });

  test("bug: whitespace-only cached id/title items are dropped; padded valid titles are kept verbatim", () => {
    const storage = memoryCacheStorage();
    const valid = cacheItem();
    const blankId = cacheItem({ id: "   ", title: "Blank Id" });
    const blankTitle = cacheItem({ id: "stock:NSE:BBB", title: "  " });
    const padded = cacheItem({ id: "stock:NSE:CCC", title: "  Padded  ", symbol: "CCC" });
    seedCache(storage, "india", cachePayload({ items: [blankId, valid, blankTitle, padded] }));
    expect(loadSpotlightCache("india", storage, T0 + 1000)?.items).toEqual([valid, padded]);
  });

  test("edge-pin: array root and wrong-typed root fields load as null", () => {
    const raws = [
      "[]",
      JSON.stringify([cacheItem()]),
      JSON.stringify(cachePayload({ v: "1" })),
      JSON.stringify(cachePayload({ universe: 42 })),
      JSON.stringify(cachePayload({ savedAt: null })),
      JSON.stringify(cachePayload({ savedAt: true })),
      JSON.stringify(cachePayload({ items: "nope" })),
    ];
    for (const raw of raws) {
      const storage = memoryCacheStorage();
      storage.setItem(spotlightCacheKey("india"), raw);
      expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
    }
  });

  test("edge-pin: savedAt exactly now is valid, 1ms in the future is rejected; wrong-typed builtAt falls back to savedAt", () => {
    const storage = memoryCacheStorage();
    seedCache(storage, "india", cachePayload({ savedAt: T0, builtAt: "junk" }));
    const loaded = loadSpotlightCache("india", storage, T0);
    expect(loaded?.builtAt).toBe(T0);

    seedCache(storage, "india", cachePayload({ savedAt: T0 + 1 }));
    expect(loadSpotlightCache("india", storage, T0)).toBeNull();
  });

  test("edge-pin: page/action kinds (valid recents kinds) are unknown to the market cache and dropped", () => {
    const storage = memoryCacheStorage();
    const page = cacheItem({ id: "page:screener", kind: "page", title: "Screener" });
    const action = cacheItem({ id: "action:x", kind: "action", title: "Act" });
    const stock = cacheItem();
    seedCache(storage, "india", cachePayload({ items: [page, stock, action] }));
    expect(loadSpotlightCache("india", storage, T0 + 1000)?.items).toEqual([stock]);
  });
});

describe("spotlightRecents malformed entries + quota (pins)", () => {
  function memoryRecentsStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    return {
      map,
      getItem: vi.fn((key: string): string | null => map.get(key) ?? null),
      setItem: vi.fn((key: string, value: string): void => void map.set(key, value)),
    };
  }

  test("edge-pin: missing keywords defaults to '', huge finite memberCount preserved, stored 'recent' kind dropped", () => {
    const storage = memoryRecentsStorage({
      [recentsStorageKey("india")]: JSON.stringify([
        { id: "sector:Energy", kind: "sector", title: "Energy", memberCount: 1_000_000_000 },
        { id: "r1", kind: "recent", title: "Stored Recent Group", keywords: "x" },
      ]),
    });
    expect(loadRecents("india", storage)).toEqual([
      { id: "sector:Energy", kind: "sector", title: "Energy", keywords: "", memberCount: 1_000_000_000 },
    ]);

    // Pushing a kind:"recent" item is likewise ignored, storage untouched.
    storage.setItem.mockClear();
    const result = pushRecent(
      asItem({ id: "r2", kind: "recent", title: "Recent", keywords: "" }),
      "india",
      storage,
    );
    expect(result.map((entry) => entry.id)).toEqual(["sector:Energy"]);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("edge-pin: quota-throwing storage never throws on cache or recents load/save paths", () => {
    const throwingCache: SpotlightStorageLike = {
      getItem: () => {
        throw new Error("QuotaExceededError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => loadSpotlightCache("india", throwingCache, T0)).not.toThrow();
    expect(loadSpotlightCache("india", throwingCache, T0)).toBeNull();
    expect(() =>
      saveSpotlightCache({ universe: "india", builtAt: T0, items: [cacheItem()] }, throwingCache, T0),
    ).not.toThrow();
    expect(
      saveSpotlightCache({ universe: "india", builtAt: T0, items: [cacheItem()] }, throwingCache, T0),
    ).toBe(false);

    const throwingRecents: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => loadRecents("india", throwingRecents)).not.toThrow();
    expect(loadRecents("india", throwingRecents)).toEqual([]);
    expect(() => pushRecent(cacheItem(), "india", throwingRecents)).not.toThrow();
    expect(pushRecent(cacheItem(), "india", throwingRecents).map((entry) => entry.id)).toEqual([
      "stock:NSE:AAA",
    ]);
  });
});

describe("edge-pin: spotlightApplyPatch blank / id forms", () => {
  test("edge-pin: sector with blank sector field and blank title returns null", () => {
    const item = makeItem({ id: "sector:x", kind: "sector", title: "   ", sector: "  " });
    expect(spotlightApplyPatch(item)).toBeNull();
  });

  test("edge-pin: index symbol wins over a bare id; whitespace-only index suffix returns null", () => {
    expect(
      spotlightApplyPatch(
        makeItem({ id: "sensex", kind: "index", title: "Sensex", symbol: "IDXSYM" }),
      ),
    ).toEqual({ type: "index", indexId: "IDXSYM" });
    expect(
      spotlightApplyPatch(makeItem({ id: "index:   ", kind: "index", title: "Blank Suffix" })),
    ).toBeNull();
  });
});
