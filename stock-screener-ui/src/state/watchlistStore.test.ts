// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemo, createRoot } from "solid-js";

const { mockFetchWatchlist, mockSaveWatchlist, mockResetWatchlistApiCache } = vi.hoisted(() => ({
  mockFetchWatchlist: vi.fn(),
  mockSaveWatchlist: vi.fn(),
  mockResetWatchlistApiCache: vi.fn(),
}));

vi.mock("../api/watchlist", () => ({
  fetchWatchlist: (...args: unknown[]) => mockFetchWatchlist(...args),
  saveWatchlist: (...args: unknown[]) => mockSaveWatchlist(...args),
  resetWatchlistApiCache: (...args: unknown[]) => mockResetWatchlistApiCache(...args),
  WATCHLIST_MAX_ITEMS: 100,
  isWatchlistConflictError: (error: unknown) =>
    Boolean(
      error !== null && typeof error === "object" && (error as { status?: unknown }).status === 409,
    ),
}));

import { ApiError } from "../api/apiError";
import type {
  WatchPctRule,
  WatchPriceRule,
  WatchSmaRule,
  WatchlistAlert,
  WatchlistItem,
  WatchlistResponse,
} from "../api/watchlist";
import {
  __resetWatchlistStore,
  addRule,
  addRuleOptimistic,
  addSymbol,
  bulkAdd,
  loadWatchlist,
  newItemId,
  newRuleId,
  removeItems,
  removeRule,
  removeRules,
  removeSymbol,
  resolveConflictReload,
  ruleSummary,
  symbolKey,
  toggleRuleEnabled,
  updateRule,
  updateRuleOptimistic,
  useWatchlistStore,
  watchlistStore,
  type WatchlistRulePatch,
} from "./watchlistStore";

interface SaveCall {
  items: WatchlistItem[];
  baseRevision: string | null;
}

interface FakeServer {
  items: WatchlistItem[];
  revision: string | null;
  saveCalls: SaveCall[];
}

let server: FakeServer;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function makeItem(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
  return { id: "item-reliance", symbol: "RELIANCE", market: "india", alerts: [], ...overrides };
}

function priceRule(overrides: Partial<WatchPriceRule> = {}): WatchPriceRule {
  return {
    id: "rule-1",
    kind: "price_above",
    enabled: true,
    cooldown_sec: null,
    severity_floor: null,
    telegram: false,
    params: { threshold: 2500 },
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flush(): Promise<void> {
  return new Promise((done) => setTimeout(done, 0));
}

function symbols(): string[] {
  return watchlistStore.items.map((item) => item.symbol);
}

beforeEach(() => {
  __resetWatchlistStore();
  mockFetchWatchlist.mockReset();
  mockSaveWatchlist.mockReset();
  mockResetWatchlistApiCache.mockReset();
  server = { items: [], revision: "r1", saveCalls: [] };
  mockFetchWatchlist.mockImplementation(async () => ({
    items: clone(server.items),
    revision: server.revision,
  }));
  mockSaveWatchlist.mockImplementation(
    async (items: WatchlistItem[], baseRevision?: string | null) => {
      server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
      server.items = clone(items);
      server.revision = "r2";
      return { items: clone(server.items), revision: server.revision };
    },
  );
});

afterEach(() => {
  __resetWatchlistStore();
});

describe("loadWatchlist", () => {
  it("adopts the server items and revision", async () => {
    server.items = [makeItem(), makeItem({ id: "item-tcs", symbol: "TCS" })];
    server.revision = "r1";

    const items = await loadWatchlist();

    expect(items?.map((item) => item.symbol)).toEqual(["RELIANCE", "TCS"]);
    expect(symbols()).toEqual(["RELIANCE", "TCS"]);
    expect(watchlistStore.lastRevision).toBe("r1");
    expect(watchlistStore.loading).toBe(false);
    expect(watchlistStore.error).toBeNull();
    expect(mockFetchWatchlist).toHaveBeenCalledTimes(1);
  });

  it("dedupes concurrent loads onto one in-flight GET", async () => {
    const gate = deferred<WatchlistResponse>();
    mockFetchWatchlist.mockImplementation(() => gate.promise);

    const first = loadWatchlist();
    const second = loadWatchlist();
    expect(first).toBe(second);
    expect(watchlistStore.loading).toBe(true);

    gate.resolve({ items: [makeItem()], revision: "r1" });
    await first;

    expect(mockFetchWatchlist).toHaveBeenCalledTimes(1);
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.loading).toBe(false);
  });

  it("keeps the last good items and surfaces the error when a load fails", async () => {
    server.items = [makeItem()];
    await loadWatchlist();
    expect(symbols()).toEqual(["RELIANCE"]);

    mockFetchWatchlist.mockRejectedValue(new ApiError("watchlist service down", 500));
    const result = await loadWatchlist();

    expect(result).toBeNull();
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.error).toContain("watchlist service down");
    expect(watchlistStore.loading).toBe(false);
  });

  it("does not re-run items subscribers when a reload returns the same list", async () => {
    server.items = [makeItem(), makeItem({ id: "item-tcs", symbol: "TCS" })];
    let runs = 0;
    let read!: () => unknown;
    const dispose = createRoot((d) => {
      const seen = createMemo(() => {
        runs += 1;
        return watchlistStore.items;
      });
      read = seen;
      return d;
    });
    try {
      read();
      await loadWatchlist();
      read();
      await loadWatchlist();
      read();
      expect(runs).toBe(2);
    } finally {
      dispose();
    }
  });
});

describe("symbol mutations", () => {
  it("applies addSymbol optimistically, PUTs the whole list, and adopts the canonical copy", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        return gate.promise;
      },
    );

    const pending = addSymbol("tcs", "india");

    // Optimistic: visible synchronously, before the PUT settles.
    expect(symbols()).toEqual(["RELIANCE", "TCS"]);
    expect(watchlistStore.saving).toBe(true);
    const optimistic = watchlistStore.items[1];
    expect(optimistic.id).toBeTruthy();
    expect(optimistic.market).toBe("india");
    expect(optimistic.alerts).toEqual([]);

    const call = server.saveCalls[0];
    expect(call.baseRevision).toBe("r1");
    expect(call.items.map((item) => item.symbol)).toEqual(["RELIANCE", "TCS"]);
    expect(call.items[1]).toMatchObject({ symbol: "TCS", market: "india", alerts: [] });

    // Server canonical copy wins on success (here: a normalised rule list).
    const canonicalRule = priceRule({ id: "rule-server" });
    gate.resolve({
      items: [makeItem(), makeItem({ id: optimistic.id, symbol: "TCS", alerts: [canonicalRule] })],
      revision: "r2",
    });

    await expect(pending).resolves.toBe(true);
    expect(watchlistStore.items[1].alerts).toEqual([canonicalRule]);
    expect(watchlistStore.lastRevision).toBe("r2");
    expect(watchlistStore.saving).toBe(false);
    expect(watchlistStore.error).toBeNull();
  });

  it("rejects a case-insensitive duplicate locally without a PUT", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    await expect(addSymbol("reliance", "india")).resolves.toBe(false);

    expect(server.saveCalls).toHaveLength(0);
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.error).toContain("already in watchlist");
  });

  it("serialises double mutations: the second PUT waits for the first and bodies are sequential snapshots", async () => {
    server.items = [];
    await loadWatchlist();

    const firstSave = deferred<WatchlistResponse>();
    let saveCount = 0;
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        saveCount += 1;
        if (saveCount === 1) return firstSave.promise;
        return { items: clone(items), revision: "r3" };
      },
    );

    const pendingA = addSymbol("AAA", "india");
    const pendingB = addSymbol("BBB", "india");

    expect(symbols()).toEqual(["AAA", "BBB"]);
    await flush();
    expect(server.saveCalls).toHaveLength(1);
    expect(server.saveCalls[0].items.map((item) => item.symbol)).toEqual(["AAA"]);
    expect(server.saveCalls[0].baseRevision).toBe("r1");

    firstSave.resolve({ items: clone(server.saveCalls[0].items), revision: "r2" });
    await flush();

    expect(server.saveCalls).toHaveLength(2);
    expect(server.saveCalls[1].items.map((item) => item.symbol)).toEqual(["AAA", "BBB"]);
    expect(server.saveCalls[1].baseRevision).toBe("r2");
    // The pending optimistic list was not clobbered by the first canonical copy.
    expect(symbols()).toEqual(["AAA", "BBB"]);

    await expect(pendingA).resolves.toBe(true);
    await expect(pendingB).resolves.toBe(true);
    expect(watchlistStore.lastRevision).toBe("r3");
    expect(watchlistStore.saving).toBe(false);
  });

  it("rolls back to the pre-mutation snapshot on a 500", async () => {
    server.items = [makeItem()];
    await loadWatchlist();
    mockSaveWatchlist.mockRejectedValue(new ApiError("save exploded", 500));

    const pending = addSymbol("YYY", "india");
    expect(symbols()).toEqual(["RELIANCE", "YYY"]);

    await expect(pending).resolves.toBe(false);
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.error).toContain("save exploded");
    expect(watchlistStore.lastRevision).toBe("r1");
    expect(watchlistStore.saving).toBe(false);
    expect(watchlistStore.conflict).toBeNull();
  });

  it("removes a symbol through the whole-list PUT (unknown id is a no-op)", async () => {
    server.items = [makeItem(), makeItem({ id: "item-tcs", symbol: "TCS" })];
    await loadWatchlist();

    await expect(removeSymbol("missing-id")).resolves.toBe(false);
    expect(server.saveCalls).toHaveLength(0);

    await expect(removeSymbol("item-tcs")).resolves.toBe(true);
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(server.saveCalls).toHaveLength(1);
    expect(server.saveCalls[0].items.map((item) => item.symbol)).toEqual(["RELIANCE"]);
    expect(server.saveCalls[0].baseRevision).toBe("r1");
  });
});

describe("bulkAdd", () => {
  it("adds fresh symbols in exactly one PUT, skips existing ones, and shapes alerts", async () => {
    server.items = [
      makeItem(),
      makeItem({ id: "item-tcs", symbol: "TCS" }),
    ];
    await loadWatchlist();

    const result = await bulkAdd([
      { symbol: "RELIANCE", market: "india" },
      {
        symbol: "INFY",
        market: "india",
        alerts: [
          { kind: "pct_move_1m", params: { threshold_pct: 0.5, direction: "any" } },
        ],
      },
      { symbol: "ONGC", market: "india" },
      { symbol: "TCS", market: "india" },
      { symbol: "SBIN", market: "india" },
    ]);

    expect(result).toEqual({ added: 3, skipped: 2, saved: true, error: null });
    expect(mockSaveWatchlist).toHaveBeenCalledTimes(1);
    expect(server.saveCalls).toHaveLength(1);
    expect(symbols()).toEqual(["RELIANCE", "TCS", "INFY", "ONGC", "SBIN"]);
    const infy = server.saveCalls[0].items.find((item) => item.symbol === "INFY");
    expect(infy?.alerts).toHaveLength(1);
    expect(infy?.alerts[0]).toMatchObject({
      kind: "pct_move_1m",
      enabled: true,
      cooldown_sec: null,
      params: { threshold_pct: 0.5, direction: "any" },
    });
    expect(infy?.alerts[0].id).toBeTruthy();
  });

  it("refuses the whole batch (no PUT) when it would exceed the 100-symbol cap", async () => {
    server.items = Array.from({ length: 98 }, (_, n) =>
      makeItem({ id: `item-${n}`, symbol: `SYM${n}` }),
    );
    await loadWatchlist();

    const result = await bulkAdd([
      { symbol: "NEW1", market: "india" },
      { symbol: "NEW2", market: "india" },
      { symbol: "NEW3", market: "india" },
      { symbol: "NEW4", market: "india" },
      { symbol: "NEW5", market: "india" },
    ]);

    expect(result.added).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.saved).toBe(false);
    expect(result.error).toContain("100");
    expect(server.saveCalls).toHaveLength(0);
    expect(watchlistStore.items).toHaveLength(98);
    expect(watchlistStore.error).toContain("100");
  });

  it("rolls back and reports saved:false when the bulk PUT fails", async () => {
    server.items = [makeItem()];
    await loadWatchlist();
    mockSaveWatchlist.mockRejectedValue(new ApiError("save exploded", 500));

    const result = await bulkAdd([{ symbol: "INFY", market: "india" }]);

    expect(result).toMatchObject({ added: 0, skipped: 0, saved: false });
    expect(result.error).toContain("save exploded");
    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.saving).toBe(false);
  });
});

describe("409 conflict", () => {
  it("rolls back, refetches the server copy into conflict, and resolveConflictReload adopts it", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    // Another tab saved first: the server copy now also holds ZED at r9.
    server.items = [makeItem(), makeItem({ id: "item-zed", symbol: "ZED" })];
    server.revision = "r9";
    mockSaveWatchlist.mockRejectedValue(new ApiError("watchlist_conflict", 409));

    await expect(addSymbol("YYY", "india")).resolves.toBe(false);

    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.error).toBeNull();
    expect(watchlistStore.saving).toBe(false);
    expect(watchlistStore.conflict).not.toBeNull();
    expect(watchlistStore.conflict?.serverItems.map((item) => item.symbol)).toEqual([
      "RELIANCE",
      "ZED",
    ]);
    expect(watchlistStore.conflict?.serverRevision).toBe("r9");
    expect(watchlistStore.conflict?.draftItems.map((item) => item.symbol)).toEqual([
      "RELIANCE",
      "YYY",
    ]);

    await expect(resolveConflictReload()).resolves.toBe(true);
    expect(symbols()).toEqual(["RELIANCE", "ZED"]);
    expect(watchlistStore.lastRevision).toBe("r9");
    expect(watchlistStore.conflict).toBeNull();
  });

  it("uses server items carried on the 409 error without refetching", async () => {
    server.items = [makeItem()];
    await loadWatchlist();
    mockFetchWatchlist.mockClear();

    const carried = [makeItem({ id: "item-zed", symbol: "ZED" })];
    const error = Object.assign(new ApiError("watchlist_conflict", 409), {
      serverRevision: "r9",
      serverItems: carried,
    });
    mockSaveWatchlist.mockRejectedValue(error);

    await expect(addSymbol("YYY", "india")).resolves.toBe(false);

    expect(watchlistStore.conflict?.serverItems.map((item) => item.symbol)).toEqual(["ZED"]);
    expect(watchlistStore.conflict?.serverRevision).toBe("r9");
    expect(mockFetchWatchlist).not.toHaveBeenCalled();
  });
});

describe("rule mutations", () => {
  it("toggleRuleEnabled PUTs the flipped rule with all other fields intact", async () => {
    const rule = priceRule({ cooldown_sec: 900, severity_floor: "high", telegram: true });
    server.items = [makeItem({ alerts: [rule] })];
    await loadWatchlist();

    const pending = toggleRuleEnabled("item-reliance", "rule-1");
    expect(watchlistStore.items[0].alerts[0].enabled).toBe(false);

    await expect(pending).resolves.toBe(true);
    const bodyRule = server.saveCalls[0].items[0].alerts[0] as WatchPriceRule;
    expect(bodyRule).toMatchObject({
      id: "rule-1",
      kind: "price_above",
      enabled: false,
      cooldown_sec: 900,
      severity_floor: "high",
      telegram: true,
      params: { threshold: 2500 },
    });

    // Explicitly setting the current value is a no-op: no second PUT.
    await expect(toggleRuleEnabled("item-reliance", "rule-1", false)).resolves.toBe(false);
    expect(server.saveCalls).toHaveLength(1);
  });

  it("addRule generates an id and defaults; updateRule merges params and never patches id", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    await expect(
      addRule("missing-item", { kind: "price_above", params: { threshold: 100 } }),
    ).resolves.toBe(false);
    expect(server.saveCalls).toHaveLength(0);

    const pending = addRule("item-reliance", {
      kind: "sma_cross",
      params: { period: 20, timeframe: "15m", direction: "above" },
    });
    expect(watchlistStore.items[0].alerts).toHaveLength(1);
    const added = watchlistStore.items[0].alerts[0] as WatchSmaRule;
    expect(added.id).toBeTruthy();
    expect(added.enabled).toBe(true);
    expect(added.kind).toBe("sma_cross");

    await expect(pending).resolves.toBe(true);
    expect(server.saveCalls[0].items[0].alerts[0]).toMatchObject({
      kind: "sma_cross",
      params: { period: 20, timeframe: "15m", direction: "above" },
    });

    const sneakyPatch = {
      params: { period: 50 },
      id: "hacked-id",
    } as unknown as WatchlistRulePatch;
    await expect(updateRule("item-reliance", added.id, sneakyPatch)).resolves.toBe(true);
    const updated = watchlistStore.items[0].alerts[0] as WatchSmaRule;
    expect(updated.id).toBe(added.id);
    expect(updated.params).toEqual({ period: 50, timeframe: "15m", direction: "above" });
  });

  it("removeRules clears all listed rules in exactly one PUT and keeps the symbol", async () => {
    const rules = [
      priceRule({ id: "rule-1" }),
      priceRule({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      priceRule({ id: "rule-3", kind: "price_crosses", params: { threshold: 1500 } }),
    ];
    server.items = [makeItem({ alerts: rules })];
    await loadWatchlist();

    await expect(removeRules("item-reliance", ["rule-1", "rule-2", "rule-3"])).resolves.toBe(true);

    expect(mockSaveWatchlist).toHaveBeenCalledTimes(1);
    expect(server.saveCalls).toHaveLength(1);
    expect(server.saveCalls[0].items[0].alerts).toEqual([]);
    expect(watchlistStore.items).toHaveLength(1);
    expect(watchlistStore.items[0].symbol).toBe("RELIANCE");
    expect(watchlistStore.items[0].alerts).toEqual([]);
  });

  it("removeRules with an empty list resolves true without a PUT", async () => {
    server.items = [makeItem({ alerts: [priceRule()] })];
    await loadWatchlist();

    await expect(removeRules("item-reliance", [])).resolves.toBe(true);

    expect(server.saveCalls).toHaveLength(0);
    expect(watchlistStore.items[0].alerts).toHaveLength(1);
  });

  it("removeRules rolls back all listed rules when the PUT fails", async () => {
    const rules = [
      priceRule({ id: "rule-1" }),
      priceRule({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      priceRule({ id: "rule-3", kind: "price_crosses", params: { threshold: 1500 } }),
    ];
    server.items = [makeItem({ alerts: rules })];
    await loadWatchlist();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        throw new ApiError("save exploded", 500);
      },
    );

    await expect(removeRules("item-reliance", ["rule-1", "rule-2", "rule-3"])).resolves.toBe(false);

    expect(server.saveCalls).toHaveLength(1);
    expect(watchlistStore.items[0].alerts.map((alert) => alert.id)).toEqual([
      "rule-1",
      "rule-2",
      "rule-3",
    ]);
    expect(watchlistStore.error).toContain("save exploded");
    expect(watchlistStore.saving).toBe(false);
  });

  it("removeItems removes all listed items in exactly one PUT and keeps the rest", async () => {
    server.items = [
      makeItem(),
      makeItem({ id: "item-tcs", symbol: "TCS" }),
      makeItem({ id: "item-infy", symbol: "INFY" }),
    ];
    await loadWatchlist();

    await expect(removeItems(["item-reliance", "item-infy"])).resolves.toBe(true);

    expect(mockSaveWatchlist).toHaveBeenCalledTimes(1);
    expect(server.saveCalls).toHaveLength(1);
    expect(server.saveCalls[0].items.map((item) => item.id)).toEqual(["item-tcs"]);
    expect(watchlistStore.items.map((item) => item.symbol)).toEqual(["TCS"]);
  });

  it("removeItems with an empty list resolves true without a PUT", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    await expect(removeItems([])).resolves.toBe(true);

    expect(server.saveCalls).toHaveLength(0);
    expect(watchlistStore.items).toHaveLength(1);
  });

  it("removeItems rolls back all listed items when the PUT fails", async () => {
    server.items = [makeItem(), makeItem({ id: "item-tcs", symbol: "TCS" })];
    await loadWatchlist();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        throw new ApiError("save exploded", 500);
      },
    );

    await expect(removeItems(["item-reliance", "item-tcs"])).resolves.toBe(false);

    expect(server.saveCalls).toHaveLength(1);
    expect(watchlistStore.items.map((item) => item.id)).toEqual(["item-reliance", "item-tcs"]);
    expect(watchlistStore.error).toContain("save exploded");
    expect(watchlistStore.saving).toBe(false);
  });

  it("addRuleOptimistic resolves on optimistic apply while the PUT is pending, then rolls back + errors on PUT failure", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        return gate.promise;
      },
    );

    const optimistic = addRuleOptimistic("item-reliance", {
      kind: "price_above",
      params: { threshold: 2500 },
    });

    expect(watchlistStore.items[0].alerts).toHaveLength(1);
    await expect(optimistic).resolves.toBe(true);
    expect(watchlistStore.saving).toBe(true);
    expect(server.saveCalls).toHaveLength(1);

    gate.reject(new ApiError("save exploded", 500));
    await flush();
    await flush();

    expect(watchlistStore.items[0].alerts).toEqual([]);
    expect(watchlistStore.error).toContain("save exploded");
    expect(watchlistStore.saving).toBe(false);
  });

  it("updateRuleOptimistic applies synchronously and resolves true before ack; missing rule/item is a no-PUT false", async () => {
    server.items = [makeItem({ alerts: [priceRule()] })];
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        return gate.promise;
      },
    );

    const optimistic = updateRuleOptimistic("item-reliance", "rule-1", {
      params: { threshold: 3000 },
    });
    expect((watchlistStore.items[0].alerts[0].params as { threshold: number }).threshold).toBe(3000);
    await expect(optimistic).resolves.toBe(true);
    expect(watchlistStore.saving).toBe(true);

    gate.resolve({ items: clone(server.saveCalls[0].items), revision: "r2" });
    for (let i = 0; i < 10 && watchlistStore.saving; i += 1) await flush();
    expect(watchlistStore.saving).toBe(false);

    await expect(
      updateRuleOptimistic("item-reliance", "missing-rule", { params: { threshold: 1 } }),
    ).resolves.toBe(false);
    await expect(
      addRuleOptimistic("missing-item", { kind: "price_above", params: { threshold: 1 } }),
    ).resolves.toBe(false);
    expect(server.saveCalls).toHaveLength(1);
  });

  it("removeRule of the last alert keeps the symbol item with alerts: []", async () => {
    const rule = priceRule();
    server.items = [makeItem({ alerts: [rule] })];
    await loadWatchlist();

    // Object form of the rule reference is accepted as well as the id string.
    await expect(removeRule("item-reliance", rule)).resolves.toBe(true);

    expect(watchlistStore.items).toHaveLength(1);
    expect(watchlistStore.items[0].symbol).toBe("RELIANCE");
    expect(watchlistStore.items[0].alerts).toEqual([]);
    expect(server.saveCalls[0].items[0].alerts).toEqual([]);
  });
});

describe("pure helpers", () => {
  it("newItemId/newRuleId return unique non-empty ids; symbolKey normalises case", () => {
    const itemIds = new Set(Array.from({ length: 100 }, () => newItemId()));
    const ruleIds = new Set(Array.from({ length: 100 }, () => newRuleId()));
    expect(itemIds.size).toBe(100);
    expect(ruleIds.size).toBe(100);
    for (const id of [...itemIds, ...ruleIds]) {
      expect(id.length).toBeGreaterThan(0);
      expect(id.length).toBeLessThanOrEqual(36);
    }

    expect(symbolKey({ symbol: " reliance ", market: "india" })).toBe("india:RELIANCE");
    expect(symbolKey({ symbol: "AAPL", market: "usa" })).toBe("usa:AAPL");
    expect(symbolKey({ symbol: "RELIANCE", market: "usa" })).not.toBe(
      symbolKey({ symbol: "RELIANCE", market: "india" }),
    );
  });

  it("ruleSummary renders price and pct-move labels", () => {
    expect(ruleSummary(priceRule(), "₹")).toBe("Price crosses above ₹2,500");
    expect(ruleSummary(priceRule({ kind: "price_below", params: { threshold: 1000.5 } }))).toBe(
      "Price crosses below 1,000.5",
    );
    expect(ruleSummary(priceRule({ kind: "price_crosses", params: { threshold: 500 } }))).toBe(
      "Price crosses 500 · either direction",
    );

    const pct5: WatchPctRule = {
      id: "r-pct5",
      kind: "pct_move_5m",
      enabled: true,
      cooldown_sec: null,
      severity_floor: null,
      telegram: false,
      params: { threshold_pct: 3, direction: "up" },
    };
    expect(ruleSummary(pct5)).toBe("Up 5m move ≥ 3%");

    const pctDay: WatchPctRule = {
      ...pct5,
      id: "r-pctday",
      kind: "pct_move_day",
      params: { threshold_pct: null, direction: "any" },
    };
    expect(ruleSummary(pctDay)).toBe("Any-direction 1D move ≥ catalog %");
  });

  it("ruleSummary renders SMA crosses (with defaults) and unknown kinds", () => {
    const sma: WatchSmaRule = {
      id: "r-sma",
      kind: "sma_cross",
      enabled: true,
      cooldown_sec: null,
      severity_floor: null,
      telegram: false,
      params: { period: 20, timeframe: "15m", direction: "above" },
    };
    expect(ruleSummary(sma)).toBe("Price crosses above SMA20 · 15m");

    const smaDefaults: WatchSmaRule = { ...sma, params: { timeframe: "1D", direction: "below" } };
    expect(ruleSummary(smaDefaults)).toBe("Price crosses below SMA20 · 1D");

    const unknown = { ...priceRule(), kind: "rsi_cross" } as unknown as WatchlistAlert;
    expect(ruleSummary(unknown)).toBe("Alert (rsi_cross)");
  });
});

describe("lifecycle", () => {
  it("does not let a late save response repopulate the store after reset", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    mockSaveWatchlist.mockImplementation(() => gate.promise);
    const pending = addSymbol("YYY", "india");
    expect(symbols()).toEqual(["RELIANCE", "YYY"]);

    __resetWatchlistStore();
    await expect(pending).resolves.toBe(false);

    gate.resolve({ items: [makeItem({ symbol: "YYY" })], revision: "rX" });
    await flush();

    expect(watchlistStore.items).toEqual([]);
    expect(watchlistStore.lastRevision).toBeNull();
    expect(watchlistStore.saving).toBe(false);
  });

  it("useWatchlistStore hands every consumer the same store and actions", () => {
    const first = useWatchlistStore();
    const second = useWatchlistStore();
    expect(first).toBe(second);
    expect(first.store).toBe(watchlistStore);
    expect(first.load).toBe(loadWatchlist);
    expect(first.addSymbol).toBe(addSymbol);
    expect(first.removeSymbol).toBe(removeSymbol);
    expect(first.removeItems).toBe(removeItems);
    expect(first.bulkAdd).toBe(bulkAdd);
    expect(first.addRule).toBe(addRule);
    expect(first.addRuleOptimistic).toBe(addRuleOptimistic);
    expect(first.updateRule).toBe(updateRule);
    expect(first.updateRuleOptimistic).toBe(updateRuleOptimistic);
    expect(first.removeRule).toBe(removeRule);
    expect(first.removeRules).toBe(removeRules);
    expect(first.toggleRuleEnabled).toBe(toggleRuleEnabled);
    expect(first.resolveConflictReload).toBe(resolveConflictReload);
  });
});

describe("queued mutation failures (W7 port)", () => {
  it("queue-discard on first failure: no second PUT, both resolve false, rollback to pre-job1", async () => {
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        return gate.promise;
      },
    );

    const pendingA = addSymbol("AAA", "india");
    const pendingB = addSymbol("BBB", "india");
    expect(symbols()).toEqual(["AAA", "BBB"]);

    await flush();
    expect(server.saveCalls).toHaveLength(1);

    gate.reject(new ApiError("boom500", 500));
    await expect(pendingA).resolves.toBe(false);
    await expect(pendingB).resolves.toBe(false);
    await flush();

    expect(server.saveCalls).toHaveLength(1);
    expect(symbols()).toEqual([]);
    expect(watchlistStore.error).toContain("boom500");
    expect(watchlistStore.saving).toBe(false);
  });

  it("job2 failure rolls back to job1 canonical copy (server-only rule present after rollback)", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    const serverRule = priceRule({ id: "rule-server", params: { threshold: 42 } });
    const firstSave = deferred<WatchlistResponse>();
    const secondSave = deferred<WatchlistResponse>();
    let saveCount = 0;
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        saveCount += 1;
        return saveCount === 1 ? firstSave.promise : secondSave.promise;
      },
    );

    const pendingA = addSymbol("AAA", "india");
    const aaaId = watchlistStore.items[1].id;
    const pendingB = addSymbol("BBB", "india");

    await flush();
    expect(server.saveCalls).toHaveLength(1);
    expect(server.saveCalls[0].baseRevision).toBe("r1");

    const canonical = [
      makeItem(),
      makeItem({ id: aaaId, symbol: "AAA", alerts: [serverRule] }),
    ];
    firstSave.resolve({ items: clone(canonical), revision: "r2" });
    await flush();

    expect(server.saveCalls).toHaveLength(2);
    expect(server.saveCalls[1].baseRevision).toBe("r2");
    // job2 snapshot is optimistic (no serverRule) - by design
    expect(server.saveCalls[1].items.map((item) => item.symbol)).toEqual([
      "RELIANCE",
      "AAA",
      "BBB",
    ]);
    expect(symbols()).toEqual(["RELIANCE", "AAA", "BBB"]);

    secondSave.reject(new ApiError("second boom", 500));
    await expect(pendingA).resolves.toBe(true);
    await expect(pendingB).resolves.toBe(false);

    expect(symbols()).toEqual(["RELIANCE", "AAA"]);
    expect(watchlistStore.items[1].alerts).toEqual([serverRule]);
    expect(watchlistStore.lastRevision).toBe("r2");
    expect(watchlistStore.error).toContain("second boom");
  });
});

describe("409 refetch failure fallbacks (W7 port)", () => {
  it("409 refetch GET failure falls back to rollback snapshot, keeps draft and error revision", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    mockFetchWatchlist.mockRejectedValue(new Error("get down"));
    const error = Object.assign(new ApiError("watchlist_conflict", 409), {
      serverRevision: "r9",
    });
    mockSaveWatchlist.mockRejectedValue(error);

    await expect(addSymbol("YYY", "india")).resolves.toBe(false);

    expect(symbols()).toEqual(["RELIANCE"]);
    expect(watchlistStore.error).toBeNull();
    expect(watchlistStore.conflict?.serverItems.map((item) => item.symbol)).toEqual([
      "RELIANCE",
    ]);
    expect(watchlistStore.conflict?.serverRevision).toBe("r9");
    expect(watchlistStore.conflict?.draftItems.map((item) => item.symbol)).toEqual([
      "RELIANCE",
      "YYY",
    ]);
  });

  it("resolveConflictReload GET failure adopts conflict serverItems, clears conflict, sets error, returns true", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    server.items = [makeItem(), makeItem({ id: "item-zed", symbol: "ZED" })];
    server.revision = "r9";
    mockSaveWatchlist.mockRejectedValue(new ApiError("watchlist_conflict", 409));

    await expect(addSymbol("YYY", "india")).resolves.toBe(false);
    expect(watchlistStore.conflict?.serverItems.map((item) => item.symbol)).toEqual([
      "RELIANCE",
      "ZED",
    ]);

    mockFetchWatchlist.mockRejectedValue(new Error("reload down"));
    await expect(resolveConflictReload()).resolves.toBe(true);

    expect(symbols()).toEqual(["RELIANCE", "ZED"]);
    expect(watchlistStore.lastRevision).toBe("r9");
    expect(watchlistStore.conflict).toBeNull();
    expect(watchlistStore.error).toContain("reload down");
  });
});

describe("reset during in-flight work (W7 port)", () => {
  it("reset during 409 refetch: late GET ignored, cache reset called, pending settles false", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    mockSaveWatchlist.mockRejectedValue(new ApiError("watchlist_conflict", 409));
    const gate = deferred<WatchlistResponse>();
    let fetchCount = 0;
    mockFetchWatchlist.mockImplementation(() => {
      fetchCount += 1;
      return gate.promise;
    });

    const pending = addSymbol("YYY", "india");
    for (let i = 0; i < 10 && fetchCount < 1; i += 1) await flush();
    expect(fetchCount).toBeGreaterThanOrEqual(1);

    __resetWatchlistStore();
    expect(mockResetWatchlistApiCache).toHaveBeenCalled();

    gate.resolve({ items: [makeItem({ symbol: "ZED" })], revision: "r9" });
    await flush();
    await expect(pending).resolves.toBe(false);

    expect(watchlistStore.items).toEqual([]);
    expect(watchlistStore.conflict).toBeNull();
    expect(watchlistStore.lastRevision).toBeNull();
    expect(watchlistStore.saving).toBe(false);
  });

  it("post-reset drain restart: mutation enqueued after reset still PUTs and succeeds", async () => {
    server.items = [makeItem()];
    await loadWatchlist();

    const gate = deferred<WatchlistResponse>();
    let saveCount = 0;
    mockSaveWatchlist.mockImplementation(
      async (items: WatchlistItem[], baseRevision?: string | null) => {
        server.saveCalls.push({ items: clone(items), baseRevision: baseRevision ?? null });
        saveCount += 1;
        if (saveCount === 1) return gate.promise;
        return { items: clone(items), revision: "rPost" };
      },
    );

    const pendingOld = addSymbol("OLD", "india");
    await flush();
    expect(server.saveCalls).toHaveLength(1);

    __resetWatchlistStore();
    await expect(pendingOld).resolves.toBe(false);

    const pendingNew = addSymbol("NEW", "india");
    await flush();
    expect(server.saveCalls).toHaveLength(1);

    gate.resolve({ items: [makeItem({ symbol: "OLD" })], revision: "rOldLate" });
    await flush();
    await flush();

    expect(server.saveCalls).toHaveLength(2);
    expect(server.saveCalls[1].items.map((item) => item.symbol)).toEqual(["NEW"]);
    expect(server.saveCalls[1].baseRevision).toBeNull();
    await expect(pendingNew).resolves.toBe(true);
    expect(symbols()).toEqual(["NEW"]);
    expect(watchlistStore.lastRevision).toBe("rPost");
    expect(watchlistStore.saving).toBe(false);
  });
});

describe("bulkAdd/removeRules edges (V879)", () => {
  it("bulkAdd with only duplicates/blank inputs makes no PUT and reports saved with all skipped", async () => {
    server.items = [
      makeItem(),
      makeItem({ id: "item-tcs", symbol: "TCS" }),
    ];
    await loadWatchlist();

    const result = await bulkAdd([
      { symbol: "RELIANCE", market: "india" },
      { symbol: "reliance", market: "india" },
      { symbol: "  ", market: "india" },
      { symbol: "TCS", market: "india" },
    ]);

    expect(result).toEqual({ added: 0, skipped: 4, saved: true, error: null });
    expect(server.saveCalls).toHaveLength(0);
    expect(mockSaveWatchlist).not.toHaveBeenCalled();
    expect(symbols()).toEqual(["RELIANCE", "TCS"]);
    expect(watchlistStore.error).toBeNull();
    expect(watchlistStore.saving).toBe(false);
  });

  it("bulkAdd landing exactly on the 100-symbol cap saves in one PUT", async () => {
    server.items = Array.from({ length: 98 }, (_, n) =>
      makeItem({ id: `item-${n}`, symbol: `SYM${n}` }),
    );
    await loadWatchlist();

    const result = await bulkAdd([
      { symbol: "NEW1", market: "india" },
      { symbol: "SYM0", market: "india" },
      { symbol: "new2", market: "india" },
    ]);

    expect(result).toEqual({ added: 2, skipped: 1, saved: true, error: null });
    expect(server.saveCalls).toHaveLength(1);
    expect(watchlistStore.items).toHaveLength(100);
    expect(symbols().slice(-2)).toEqual(["NEW1", "NEW2"]);
  });

  it("removeRules with only unknown ids is a no-PUT false; a partial match removes just the matched rule", async () => {
    server.items = [
      makeItem({
        alerts: [
          priceRule({ id: "rule-1" }),
          priceRule({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
        ],
      }),
    ];
    await loadWatchlist();

    await expect(removeRules("item-reliance", ["missing-1", "missing-2"])).resolves.toBe(false);
    await expect(removeRules("missing-item", ["rule-1"])).resolves.toBe(false);
    expect(server.saveCalls).toHaveLength(0);
    expect(watchlistStore.items[0].alerts.map((alert) => alert.id)).toEqual(["rule-1", "rule-2"]);

    await expect(removeRules("item-reliance", ["rule-1", "missing-1"])).resolves.toBe(true);
    expect(server.saveCalls).toHaveLength(1);
    expect(watchlistStore.items[0].alerts.map((alert) => alert.id)).toEqual(["rule-2"]);
  });
});
