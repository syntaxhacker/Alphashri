// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";
import {
  SPOTLIGHT_CACHE_MAX_CHARS,
  SPOTLIGHT_CACHE_TTL_MS,
  SPOTLIGHT_CACHE_VERSION,
  loadSpotlightCache,
  saveSpotlightCache,
  spotlightCacheKey,
  type SpotlightStorageLike,
} from "./spotlightCache";

const T0 = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

function makeItem(overrides: Partial<SpotlightItem> = {}): SpotlightItem {
  return {
    id: "stock:NSE:RELIANCE",
    kind: "stock",
    title: "Reliance Industries",
    subtitle: "NSE · Energy",
    symbol: "RELIANCE",
    exchange: "NSE",
    sector: "Energy",
    keywords: "reliance ril energy",
    ...overrides,
  };
}

function makeIndex(universe = "india", items: SpotlightItem[] = [makeItem()]): SpotlightIndex {
  return { universe, builtAt: T0, items };
}

function memoryStorage(): SpotlightStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

function seed(storage: SpotlightStorageLike, universe: string, overrides: object = {}): void {
  storage.setItem(
    spotlightCacheKey(universe),
    JSON.stringify({
      v: 1,
      savedAt: T0,
      universe,
      builtAt: T0,
      items: [makeItem()],
      ...overrides,
    }),
  );
}

describe("spotlightCacheKey and constants", () => {
  test("builds the versioned key and exports version/TTL values", () => {
    expect(SPOTLIGHT_CACHE_VERSION).toBe(1);
    expect(spotlightCacheKey("india")).toBe("spotlight.index.v1.india");
    expect(spotlightCacheKey("usa")).toBe("spotlight.index.v1.usa");
    expect(SPOTLIGHT_CACHE_TTL_MS.india).toBe(24 * HOUR);
    expect(SPOTLIGHT_CACHE_TTL_MS.usa).toBe(1 * HOUR);
    expect(SPOTLIGHT_CACHE_MAX_CHARS).toBe(2_500_000);
  });
});

describe("save/load round-trip", () => {
  test("preserves universe, builtAt and full plain items", () => {
    const storage = memoryStorage();
    const index = makeIndex("india", [
      makeItem(),
      makeItem({ id: "sector:Energy", kind: "sector", title: "Energy", memberCount: 42 }),
    ]);
    expect(saveSpotlightCache(index, storage, T0)).toBe(true);
    const raw = JSON.parse(storage.map.get(spotlightCacheKey("india")) ?? "{}");
    expect(raw).toMatchObject({ v: 1, savedAt: T0, universe: "india", builtAt: T0 });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toEqual(index);
  });

  test("falls back to savedAt for builtAt when a seeded payload omits it", () => {
    const storage = memoryStorage();
    seed(storage, "india", { builtAt: undefined });
    // JSON.stringify drops undefined, so the stored payload has no builtAt.
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toEqual(makeIndex("india"));
  });

  test("uses default localStorage when no storage is injected", () => {
    const key = spotlightCacheKey("india");
    localStorage.removeItem(key);
    try {
      expect(saveSpotlightCache(makeIndex("india"), undefined, T0)).toBe(true);
      expect(loadSpotlightCache("india", undefined, T0 + 1000)).toEqual(makeIndex("india"));
    } finally {
      localStorage.removeItem(key);
    }
  });
});

describe("loadSpotlightCache validation", () => {
  test("returns null when the key is missing", () => {
    expect(loadSpotlightCache("india", memoryStorage(), T0)).toBeNull();
  });

  test("returns null on version mismatch", () => {
    const storage = memoryStorage();
    seed(storage, "india", { v: 2 });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
  });

  test("returns null on universe mismatch", () => {
    const storage = memoryStorage();
    seed(storage, "india", { universe: "usa" });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
    expect(loadSpotlightCache("usa", storage, T0 + 1000)).toBeNull();
  });

  test("returns null on corrupt JSON", () => {
    const storage = memoryStorage();
    storage.setItem(spotlightCacheKey("india"), "{not json");
    expect(loadSpotlightCache("india", storage, T0)).toBeNull();
  });

  test("returns null when savedAt is not a finite number", () => {
    const storage = memoryStorage();
    seed(storage, "india", { savedAt: "yesterday" });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
  });

  test("returns null when savedAt is in the future", () => {
    const storage = memoryStorage();
    seed(storage, "india", { savedAt: T0 + HOUR });
    expect(loadSpotlightCache("india", storage, T0)).toBeNull();
  });

  test("returns null when items is not an array", () => {
    const storage = memoryStorage();
    seed(storage, "india", { items: { id: "x" } });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
  });

  test("drops malformed items and keeps valid ones in order", () => {
    const storage = memoryStorage();
    const validA = makeItem();
    const validB = makeItem({ id: "stock:NASDAQ:AAPL", title: "Apple", symbol: "AAPL" });
    seed(storage, "india", {
      items: [
        validA,
        null,
        "nope",
        { ...makeItem(), id: 123 },
        { ...makeItem(), kind: "bogus" },
        { ...makeItem(), kind: "recent" },
        { id: "x", kind: "stock", title: "No keywords" },
        { ...makeItem(), keywords: ["reliance"] },
        { ...makeItem(), memberCount: "many" },
        validB,
      ],
    });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toEqual({
      universe: "india",
      builtAt: T0,
      items: [validA, validB],
    });
  });

  test("returns null when no valid items remain", () => {
    const storage = memoryStorage();
    seed(storage, "india", { items: [null, { id: 1 }] });
    expect(loadSpotlightCache("india", storage, T0 + 1000)).toBeNull();
  });

  test("returns null for an empty universe", () => {
    const storage = memoryStorage();
    seed(storage, "india");
    expect(loadSpotlightCache("", storage, T0)).toBeNull();
    expect(loadSpotlightCache("  ", storage, T0)).toBeNull();
  });
});

describe("TTL expiry", () => {
  test("india: valid just before 24h, expired at 24h", () => {
    const storage = memoryStorage();
    seed(storage, "india");
    expect(loadSpotlightCache("india", storage, T0 + 24 * HOUR - 1)).not.toBeNull();
    expect(loadSpotlightCache("india", storage, T0 + 24 * HOUR)).toBeNull();
  });

  test("usa: valid just before 1h, expired at 1h while india is still valid", () => {
    const storage = memoryStorage();
    seed(storage, "usa");
    seed(storage, "india");
    expect(loadSpotlightCache("usa", storage, T0 + HOUR - 1)).not.toBeNull();
    expect(loadSpotlightCache("usa", storage, T0 + HOUR)).toBeNull();
    expect(loadSpotlightCache("usa", storage, T0 + 2 * HOUR)).toBeNull();
    expect(loadSpotlightCache("india", storage, T0 + 2 * HOUR)).not.toBeNull();
  });

  test("unknown universe falls back to the 1h default TTL", () => {
    const storage = memoryStorage();
    seed(storage, "global");
    expect(loadSpotlightCache("global", storage, T0 + HOUR - 1)).not.toBeNull();
    expect(loadSpotlightCache("global", storage, T0 + HOUR)).toBeNull();
  });

  test("non-finite now falls back to Date.now()", () => {
    const storage = memoryStorage();
    storage.setItem(
      spotlightCacheKey("usa"),
      JSON.stringify({ v: 1, savedAt: Date.now(), universe: "usa", items: [makeItem()] }),
    );
    expect(loadSpotlightCache("usa", storage, Number.NaN)).not.toBeNull();
  });
});

describe("saveSpotlightCache guards", () => {
  test("skips oversize payloads without calling setItem", () => {
    const setItem = vi.fn();
    const storage: SpotlightStorageLike = { getItem: () => null, setItem };
    const huge = makeIndex("india", [makeItem({ keywords: "x".repeat(2_500_001) })]);
    expect(saveSpotlightCache(huge, storage, T0)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });

  test("swallows storage setItem throws (quota) and returns false", () => {
    const storage: SpotlightStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => saveSpotlightCache(makeIndex(), storage, T0)).not.toThrow();
    expect(saveSpotlightCache(makeIndex(), storage, T0)).toBe(false);
  });

  test("load swallows storage getItem throws and returns null", () => {
    const storage: SpotlightStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => undefined,
    };
    expect(() => loadSpotlightCache("india", storage, T0)).not.toThrow();
    expect(loadSpotlightCache("india", storage, T0)).toBeNull();
  });

  test("rejects malformed index inputs without writing", () => {
    const storage = memoryStorage();
    expect(saveSpotlightCache(null as unknown as SpotlightIndex, storage, T0)).toBe(false);
    expect(
      saveSpotlightCache({ universe: "india", items: "nope" } as unknown as SpotlightIndex, storage, T0),
    ).toBe(false);
    expect(saveSpotlightCache(makeIndex(""), storage, T0)).toBe(false);
    expect(storage.map.size).toBe(0);
  });
});
