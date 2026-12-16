import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECENTS_MAX,
  loadRecents,
  pushRecent,
  recentsStorageKey,
  type StorageLike,
} from "./spotlightRecents";
import type { SpotlightItem } from "./spotlightTypes";

function makeItem(id: string, overrides: Partial<SpotlightItem> = {}): SpotlightItem {
  return {
    id,
    kind: "stock",
    title: `Title ${id}`,
    subtitle: "NSE",
    symbol: id,
    exchange: "NSE",
    sector: "Energy",
    logoid: "reliance.png",
    keywords: `kw ${id}`,
    ...overrides,
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: vi.fn((key: string): string | null => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string): void => {
      map.set(key, value);
    }),
  };
}

function storedWith(entries: unknown[], universe = "india"): ReturnType<typeof memoryStorage> {
  return memoryStorage({
    [recentsStorageKey(universe)]: JSON.stringify(entries),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("recentsStorageKey / RECENTS_MAX", () => {
  it("versions the key and namespaces it per universe", () => {
    expect(RECENTS_MAX).toBe(8);
    expect(recentsStorageKey("india")).toBe("spotlight.recents.v1.india");
    expect(recentsStorageKey("usa")).toBe("spotlight.recents.v1.usa");
    expect(recentsStorageKey("india")).not.toBe(recentsStorageKey("usa"));
  });
});

describe("pushRecent", () => {
  it("unshifts newest first (MRU order)", () => {
    const storage = memoryStorage();
    pushRecent(makeItem("RELIANCE"), "india", storage);
    pushRecent(makeItem("TCS"), "india", storage);
    const result = pushRecent(makeItem("INFY"), "india", storage);

    expect(result.map((entry) => entry.id)).toEqual(["INFY", "TCS", "RELIANCE"]);
  });

  it("dedupes by id: re-pushing moves the entry to the front with the new snapshot", () => {
    const storage = memoryStorage();
    pushRecent(makeItem("RELIANCE", { title: "Old title" }), "india", storage);
    pushRecent(makeItem("TCS"), "india", storage);
    const result = pushRecent(
      makeItem("RELIANCE", { title: "New title", sector: "Conglomerate" }),
      "india",
      storage,
    );

    expect(result).toHaveLength(2);
    expect(result.map((entry) => entry.id)).toEqual(["RELIANCE", "TCS"]);
    expect(result[0].title).toBe("New title");
    expect(result[0].sector).toBe("Conglomerate");
  });

  it("caps the list at RECENTS_MAX, dropping the oldest entries", () => {
    const storage = memoryStorage();
    for (let i = 0; i < RECENTS_MAX + 2; i += 1) {
      pushRecent(makeItem(`S${i}`), "india", storage);
    }

    const loaded = loadRecents("india", storage);
    expect(loaded).toHaveLength(RECENTS_MAX);
    expect(loaded.map((entry) => entry.id)).toEqual([
      "S9",
      "S8",
      "S7",
      "S6",
      "S5",
      "S4",
      "S3",
      "S2",
    ]);
  });

  it("returns a snapshot copy, not the caller's object", () => {
    const storage = memoryStorage();
    const source = makeItem("RELIANCE");
    const result = pushRecent(source, "india", storage);
    source.title = "Mutated after push";

    expect(result[0]).not.toBe(source);
    expect(result[0].title).toBe("Title RELIANCE");
  });

  it("ignores a runtime-invalid item and leaves storage untouched", () => {
    const existing = makeItem("TCS");
    const storage = storedWith([existing]);
    storage.setItem.mockClear();

    const bogus = { id: "", kind: "bogus", title: 42 } as unknown as SpotlightItem;
    const result = pushRecent(bogus, "india", storage);

    expect(result).toEqual([existing]);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("swallows a setItem quota throw but still returns the computed MRU list", () => {
    const existing = makeItem("TCS");
    const backing = memoryStorage({
      [recentsStorageKey("india")]: JSON.stringify([existing]),
    });
    const storage: StorageLike = {
      getItem: backing.getItem,
      setItem: vi.fn((): void => {
        throw new Error("QuotaExceededError");
      }),
    };

    const result = pushRecent(makeItem("INFY"), "india", storage);

    expect(result.map((entry) => entry.id)).toEqual(["INFY", "TCS"]);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(vi.mocked(storage.setItem).mock.calls[0][1]) as SpotlightItem[];
    expect(persisted.map((entry) => entry.id)).toEqual(["INFY", "TCS"]);
  });

  it("swallows a getItem throw (private mode): load is [] and push still returns the new item", () => {
    const storage: StorageLike = {
      getItem: vi.fn((): string | null => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn((): void => {
        throw new Error("SecurityError");
      }),
    };

    expect(loadRecents("india", storage)).toEqual([]);
    expect(pushRecent(makeItem("INFY"), "india", storage).map((entry) => entry.id)).toEqual([
      "INFY",
    ]);
  });
});

describe("per-universe isolation", () => {
  it("keeps india and usa recents in separate keys with separate lists", () => {
    const storage = memoryStorage();
    pushRecent(makeItem("RELIANCE"), "india", storage);
    pushRecent(makeItem("AAPL", { exchange: "NASDAQ" }), "usa", storage);
    pushRecent(makeItem("TCS"), "india", storage);

    expect(loadRecents("india", storage).map((entry) => entry.id)).toEqual(["TCS", "RELIANCE"]);
    expect(loadRecents("usa", storage).map((entry) => entry.id)).toEqual(["AAPL"]);
    expect([...storage.map.keys()].sort()).toEqual([
      recentsStorageKey("india"),
      recentsStorageKey("usa"),
    ]);
  });
});

describe("global mixed recents (page/action/symbol)", () => {
  it("round-trips page and action items mixed with stocks, preserving path/actionId", () => {
    const storage = memoryStorage();
    const page: SpotlightItem = {
      id: "page:screener",
      kind: "page",
      title: "Screener",
      path: "/screener?tab=deepvalue",
      keywords: "screener deep value",
    };
    const action: SpotlightItem = {
      id: "action:toggle-theme",
      kind: "action",
      title: "Toggle theme",
      actionId: "toggle-theme",
      keywords: "toggle theme dark",
    };

    pushRecent(page, "global", storage);
    pushRecent(makeItem("RELIANCE"), "global", storage);
    const result = pushRecent(action, "global", storage);

    expect(result.map((entry) => entry.id)).toEqual([
      "action:toggle-theme",
      "RELIANCE",
      "page:screener",
    ]);
    const loaded = loadRecents("global", storage);
    expect(loaded).toEqual([action, makeItem("RELIANCE"), page]);
    expect(loaded[0].kind).toBe("action");
    expect(loaded[0].actionId).toBe("toggle-theme");
    expect(loaded[2].kind).toBe("page");
    expect(loaded[2].path).toBe("/screener?tab=deepvalue");

    const raw = JSON.parse(storage.map.get(recentsStorageKey("global")) ?? "[]") as Record<
      string,
      unknown
    >[];
    expect(raw[0]).toEqual(action);
    expect(Object.keys(raw[0]).sort()).toEqual(["actionId", "id", "keywords", "kind", "title"]);
    expect(Object.keys(raw[2]).sort()).toEqual(["id", "keywords", "kind", "path", "title"]);
  });
});

describe("loadRecents round-trip and snapshot shape", () => {
  it("round-trips through storage and strips non-snapshot fields", () => {
    const storage = memoryStorage();
    const bloated = {
      ...makeItem("RELIANCE"),
      memberCount: 120,
      score: 99,
      href: "/chart/RELIANCE",
    } as unknown as SpotlightItem;

    pushRecent(bloated, "india", storage);

    const raw = JSON.parse(storage.map.get(recentsStorageKey("india")) ?? "[]") as Record<
      string,
      unknown
    >[];
    expect(Object.keys(raw[0]).sort()).toEqual([
      "exchange",
      "id",
      "keywords",
      "kind",
      "logoid",
      "memberCount",
      "sector",
      "subtitle",
      "symbol",
      "title",
    ]);
    expect(loadRecents("india", storage)).toEqual([{ ...makeItem("RELIANCE"), memberCount: 120 }]);
  });

  it("omits undefined optional fields instead of persisting them", () => {
    const storage = memoryStorage();
    const sector: SpotlightItem = {
      id: "sector:Energy",
      kind: "sector",
      title: "Energy",
      memberCount: 28,
      keywords: "energy oil",
    };

    pushRecent(sector, "usa", storage);

    const raw = JSON.parse(storage.map.get(recentsStorageKey("usa")) ?? "[]") as Record<
      string,
      unknown
    >[];
    expect(Object.keys(raw[0]).sort()).toEqual(["id", "keywords", "kind", "memberCount", "title"]);
    expect(loadRecents("usa", storage)).toEqual([sector]);
  });

  it("uses localStorage by default when no storage is passed", () => {
    localStorage.clear();
    pushRecent(makeItem("RELIANCE"), "india");

    expect(localStorage.getItem(recentsStorageKey("india"))).toContain("RELIANCE");
    expect(loadRecents("india").map((entry) => entry.id)).toEqual(["RELIANCE"]);
    localStorage.clear();
  });

  it("is SSR-safe: no storage at all loads [] and push returns the in-memory list", () => {
    vi.stubGlobal("localStorage", undefined);

    expect(loadRecents("india")).toEqual([]);
    expect(pushRecent(makeItem("INFY"), "india")).toEqual([makeItem("INFY")]);
    expect(loadRecents("india")).toEqual([]);
  });
});

describe("loadRecents defensive parsing", () => {
  it("returns [] for a missing key", () => {
    expect(loadRecents("india", memoryStorage())).toEqual([]);
  });

  it("returns [] for corrupt JSON, and a later push heals the stored value", () => {
    const storage = memoryStorage({
      [recentsStorageKey("india")]: "{not json{{{",
    });

    expect(loadRecents("india", storage)).toEqual([]);

    pushRecent(makeItem("INFY"), "india", storage);
    expect(loadRecents("india", storage).map((entry) => entry.id)).toEqual(["INFY"]);
  });

  it("returns [] when the stored JSON is not an array", () => {
    for (const raw of ["{}", "42", '"RELIANCE"', "null"]) {
      const storage = memoryStorage({ [recentsStorageKey("india")]: raw });
      expect(loadRecents("india", storage)).toEqual([]);
    }
  });

  it("drops malformed entries, strips bad optionals/extras, and keeps valid order", () => {
    const valid = makeItem("RELIANCE");
    const storage = storedWith([
      valid,
      null,
      "TCS",
      42,
      [],
      { kind: "stock", title: "Missing id", keywords: "x" },
      { id: 7, kind: "stock", title: "Numeric id", keywords: "x" },
      { id: "", kind: "stock", title: "Empty id", keywords: "x" },
      { id: "  ", kind: "stock", title: "Blank id", keywords: "x" },
      { id: "n1", kind: "stock", keywords: "x" },
      { id: "n2", kind: "stock", title: 42, keywords: "x" },
      { id: "n3", kind: "stock", title: "", keywords: "x" },
      { id: "n4", kind: "recent", title: "Display group", keywords: "x" },
      { id: "n5", kind: "watchlist", title: "Unknown kind", keywords: "x" },
      { id: "n6", kind: 1, title: "Numeric kind", keywords: "x" },
      {
        id: "sector:Energy",
        kind: "sector",
        title: "Energy",
        subtitle: 42,
        symbol: null,
        memberCount: "28",
        keywords: 99,
        score: 1,
      },
      { id: "page:bad", kind: "page", title: "Bad path", path: 123, keywords: "page" },
      { id: "action:bad", kind: "action", title: "Bad action", actionId: {}, keywords: "action" },
    ]);

    expect(loadRecents("india", storage)).toEqual([
      valid,
      { id: "sector:Energy", kind: "sector", title: "Energy", keywords: "" },
      { id: "page:bad", kind: "page", title: "Bad path", keywords: "page" },
      { id: "action:bad", kind: "action", title: "Bad action", keywords: "action" },
    ]);
  });

  it("keeps every stored kind (stock/etf/sector/theme/index/page/action) with path/actionId", () => {
    const entries: SpotlightItem[] = [
      { id: "stock:1", kind: "stock", title: "stock", keywords: "stock" },
      { id: "etf:1", kind: "etf", title: "etf", keywords: "etf" },
      { id: "sector:1", kind: "sector", title: "sector", keywords: "sector" },
      { id: "theme:1", kind: "theme", title: "theme", keywords: "theme" },
      { id: "index:1", kind: "index", title: "index", keywords: "index" },
      { id: "page:1", kind: "page", title: "page", path: "/screener", keywords: "page" },
      { id: "action:1", kind: "action", title: "action", actionId: "toggle-theme", keywords: "action" },
    ];
    const storage = storedWith(entries);

    const loaded = loadRecents("india", storage);
    expect(loaded.map((entry) => entry.kind)).toEqual([
      "stock",
      "etf",
      "sector",
      "theme",
      "index",
      "page",
      "action",
    ]);
    expect(loaded).toEqual(entries);
  });

  it("dedupes by id keeping the first (most recent) entry, then caps at RECENTS_MAX", () => {
    const entries = [
      { id: "id-0", kind: "stock", title: "First id-0", keywords: "kw" },
      { id: "id-1", kind: "stock", title: "Title id-1", keywords: "kw" },
      { id: "id-0", kind: "stock", title: "Duplicate id-0", keywords: "kw" },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `id-${i + 2}`,
        kind: "stock",
        title: `Title id-${i + 2}`,
        keywords: "kw",
      })),
    ];
    const storage = storedWith(entries);

    const loaded = loadRecents("india", storage);
    expect(loaded).toHaveLength(RECENTS_MAX);
    expect(loaded.map((entry) => entry.id)).toEqual([
      "id-0",
      "id-1",
      "id-2",
      "id-3",
      "id-4",
      "id-5",
      "id-6",
      "id-7",
    ]);
    expect(loaded[0].title).toBe("First id-0");
  });
});
