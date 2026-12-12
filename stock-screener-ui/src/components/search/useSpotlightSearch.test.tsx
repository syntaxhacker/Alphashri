// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { SpotlightGroup, SpotlightIndex, SpotlightItem } from "./spotlightTypes";
import { useSpotlightSearch, type UseSpotlightSearchResult } from "./useSpotlightSearch";

type QueryFn = (
  index: SpotlightIndex,
  query: string,
  opts?: { perGroup?: number; recents?: SpotlightItem[] },
) => SpotlightGroup[];

// Real ranking, wrapped in a spy: most tests exercise the shipped
// `querySpotlightIndex`; the two ordering tests override the implementation
// to pin hook behaviour that real scoring cannot produce on demand.
const ranking = vi.hoisted(() => ({
  querySpotlightIndex: vi.fn<QueryFn>(),
  realQuerySpotlightIndex: null as QueryFn | null,
}));

vi.mock("./spotlightRanking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./spotlightRanking")>();
  ranking.realQuerySpotlightIndex = actual.querySpotlightIndex;
  ranking.querySpotlightIndex.mockImplementation(actual.querySpotlightIndex);
  return { querySpotlightIndex: ranking.querySpotlightIndex };
});

type ServerSearchFn = (
  query: string,
  opts?: { universe?: string },
) => Promise<SpotlightItem[]>;

// Server search boundary: the factory is mocked so the hook gets a fully
// controlled debounced searcher (no network, no wall-clock debounce) except
// the rapid-typing test, which opts back into the real debouncer via
// `realCreateSpotlightServerSearch` with a fake fetcher. Mapper/merge stay
// real (spread of the actual module) so dedupe behaviour is the shipped one.
const server = vi.hoisted(() => ({
  search: vi.fn<ServerSearchFn>(),
  create: vi.fn<() => ServerSearchFn>(),
  realCreateSpotlightServerSearch: null as
    | ((opts?: { debounceMs?: number; fetcher?: (url: string, init?: RequestInit) => Promise<unknown> }) => ServerSearchFn)
    | null,
}));

vi.mock("./spotlightServerSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./spotlightServerSearch")>();
  server.realCreateSpotlightServerSearch = actual.createSpotlightServerSearch;
  server.create.mockImplementation(() => server.search);
  return { ...actual, createSpotlightServerSearch: server.create };
});

function realRanking(): QueryFn {
  if (!ranking.realQuerySpotlightIndex) {
    throw new Error("real querySpotlightIndex was not captured by the mock factory");
  }
  return ranking.realQuerySpotlightIndex;
}

const RELIANCE: SpotlightItem = {
  id: "stock:NSE:RELIANCE",
  kind: "stock",
  title: "Reliance Industries",
  symbol: "RELIANCE",
  exchange: "NSE",
  sector: "Energy",
  keywords: "reliance reliance industries energy rel",
};
const INFY: SpotlightItem = {
  id: "stock:NSE:INFY",
  kind: "stock",
  title: "Infosys",
  symbol: "INFY",
  exchange: "NSE",
  sector: "Information Technology",
  keywords: "infy infosys software it",
};
const TCS: SpotlightItem = {
  id: "stock:NSE:TCS",
  kind: "stock",
  title: "Tata Consultancy Services",
  symbol: "TCS",
  exchange: "NSE",
  sector: "Information Technology",
  keywords: "tcs tata consultancy software it",
};
const SECTOR_IT: SpotlightItem = {
  id: "sector:Information Technology",
  kind: "sector",
  title: "Information Technology",
  sector: "Information Technology",
  keywords: "information technology sector",
};
const NIFTY: SpotlightItem = {
  id: "index:NIFTY",
  kind: "index",
  title: "Nifty 50",
  keywords: "nifty nifty 50 index india",
};
const SBIN: SpotlightItem = {
  id: "stock:NSE:SBIN",
  kind: "stock",
  title: "State Bank of India",
  symbol: "SBIN",
  exchange: "NSE",
  sector: "Banking",
  keywords: "sbin state bank india banking",
};

const INDEX: SpotlightIndex = {
  items: [RELIANCE, INFY, TCS, SECTOR_IT, NIFTY],
  builtAt: 1,
  universe: "india",
};
const INDEX_2: SpotlightIndex = {
  items: [SBIN],
  builtAt: 2,
  universe: "india-2",
};
// Server-only long-tail items (mapper-shaped: ids are `stock:<exchange>:<symbol>`).
const ZYDUS: SpotlightItem = {
  id: "stock:NSE:ZYDUSLIFE",
  kind: "stock",
  title: "Zydus Lifesciences",
  symbol: "ZYDUSLIFE",
  exchange: "NSE",
  keywords: "zyduslife zydus lifesciences nse",
};
const ZYDUS2: SpotlightItem = {
  id: "stock:NSE:ZYDEL",
  kind: "stock",
  title: "Zydel Wellness",
  symbol: "ZYDEL",
  exchange: "NSE",
  keywords: "zydel zydel wellness nse",
};
const USA_INDEX: SpotlightIndex = {
  items: [
    {
      id: "stock:NASDAQ:AAPL",
      kind: "stock",
      title: "Apple Inc",
      symbol: "AAPL",
      exchange: "NASDAQ",
      keywords: "aapl apple inc technology",
    },
  ],
  builtAt: 3,
  universe: "usa",
};
const RECENTS: SpotlightItem[] = [INFY, RELIANCE];

/** Flush scheduled Solid effects (microtasks), never wall-clock timers. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

/** Flush effects plus a resolved/rejected server promise chain. */
async function flushServer() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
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

beforeEach(() => {
  ranking.querySpotlightIndex.mockClear();
  ranking.querySpotlightIndex.mockImplementation(realRanking());
  server.create.mockClear();
  server.search.mockReset();
  server.search.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(
  index: () => SpotlightIndex | null,
  recents?: () => SpotlightItem[],
  serverSearch?: ServerSearchFn,
): UseSpotlightSearchResult {
  let result!: UseSpotlightSearchResult;
  render(() => {
    result = useSpotlightSearch(
      index,
      recents || serverSearch ? { recents, serverSearch } : undefined,
    );
    return <div data-testid="hook-host" />;
  });
  return result;
}

function flatIds(result: UseSpotlightSearchResult): string[] {
  return result.groups().flatMap((group) => group.items.map((item) => item.id));
}

describe("useSpotlightSearch — groups & query", () => {
  test("empty query: recents group first, then kind groups in order; ranking receives index, query and recents", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    expect(result.query()).toBe("");
    expect(result.groups().map((group) => group.kind)).toEqual([
      "recent",
      "stock",
      "sector",
      "index",
    ]);
    expect(result.groups()[0]?.items.map((item) => item.id)).toEqual([INFY.id, RELIANCE.id]);
    // Recents live only in the recent group — RELIANCE/INFY are not repeated
    // in the stock group, so the deduped flat list has the 5 unique items.
    expect(result.groups()[1]?.items.map((item) => item.id)).toEqual([TCS.id]);
    expect(result.resultCount()).toBe(5);

    const calls = ranking.querySpotlightIndex.mock.calls;
    const last = calls[calls.length - 1];
    expect(last[0]).toBe(INDEX);
    expect(last[1]).toBe("");
    expect(last[2]?.recents).toEqual(RECENTS);
  });

  test("empty query without a recents accessor falls back to the index groups only", async () => {
    const result = mount(() => INDEX);
    await flush();

    expect(flatIds(result)).toEqual([RELIANCE.id, INFY.id, TCS.id, SECTOR_IT.id, NIFTY.id]);
    expect(result.activeId()).toBe(RELIANCE.id);
  });

  test("typing filters through ranking and drops the recents group", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.setQuery("tcs");
    await flush();
    expect(result.query()).toBe("tcs");
    expect(result.groups().map((group) => group.kind)).toEqual(["stock"]);
    expect(flatIds(result)).toEqual([TCS.id]);

    result.setQuery("infosys");
    await flush();
    expect(flatIds(result)).toEqual([INFY.id]);
  });

  test("recents accessor changes re-run grouping on an empty query (first recent becomes active)", async () => {
    const [recents, setRecents] = createSignal<SpotlightItem[]>([INFY]);
    const result = mount(
      () => INDEX,
      recents,
    );
    await flush();
    expect(result.groups()[0]?.kind).toBe("recent");
    expect(result.activeId()).toBe(INFY.id);

    setRecents([RELIANCE, TCS]);
    await flush();
    expect(result.groups()[0]?.items.map((item) => item.id)).toEqual([RELIANCE.id, TCS.id]);
    expect(result.activeId()).toBe(RELIANCE.id);
  });

  test("resultCount tracks the deduped flat list (0 for a null index and for no matches)", async () => {
    const [index, setIndex] = createSignal<SpotlightIndex | null>(null);
    const result = mount(index);
    await flush();
    expect(result.resultCount()).toBe(0);
    expect(result.activeId()).toBeNull();

    setIndex(INDEX);
    await flush();
    expect(result.resultCount()).toBe(5);

    result.setQuery("tcs");
    await flush();
    expect(result.resultCount()).toBe(1);

    result.setQuery("zzz-no-match");
    await flush();
    expect(result.resultCount()).toBe(0);
  });

  test("null index: groups are empty, ranking is not consulted, active clears; restoring the index re-seeds active", async () => {
    const [index, setIndex] = createSignal<SpotlightIndex | null>(INDEX);
    const result = mount(index, () => RECENTS);
    await flush();
    expect(result.activeId()).toBe(INFY.id);

    const callsBefore = ranking.querySpotlightIndex.mock.calls.length;
    setIndex(null);
    await flush();
    expect(result.groups()).toEqual([]);
    expect(result.activeId()).toBeNull();
    expect(result.pick()).toBeNull();
    expect(ranking.querySpotlightIndex.mock.calls.length).toBe(callsBefore);

    setIndex(INDEX);
    await flush();
    expect(result.groups().map((group) => group.kind)).toEqual([
      "recent",
      "stock",
      "sector",
      "index",
    ]);
    expect(result.activeId()).toBe(INFY.id);
  });
});

describe("useSpotlightSearch — active selection", () => {
  test("active auto-sets to the first flat item on mount", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();
    expect(result.activeId()).toBe(INFY.id);
    expect(result.pick()).toBe(INFY);
  });

  test("query change invalidating the active item resets active to the new first item", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();
    result.setActiveId(RELIANCE.id);
    expect(result.activeId()).toBe(RELIANCE.id);

    result.setQuery("tcs");
    await flush();
    expect(result.activeId()).toBe(TCS.id);
    expect(result.pick()).toBe(TCS);
  });

  test("query change keeping the active item in the list preserves it (no forced reset)", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();
    result.setActiveId(RELIANCE.id);

    // Ranking now returns RELIANCE second — a still-valid active must survive.
    const real = realRanking();
    ranking.querySpotlightIndex.mockImplementation((idx, query, opts) =>
      query === "" ? real(idx, query, opts) : [{ kind: "stock", label: "Stocks", items: [INFY, RELIANCE] }],
    );
    result.setQuery("rel");
    await flush();
    expect(flatIds(result)).toEqual([INFY.id, RELIANCE.id]);
    expect(result.activeId()).toBe(RELIANCE.id);
  });

  test("index change that drops the active item clears active when nothing matches", async () => {
    const [index, setIndex] = createSignal<SpotlightIndex | null>(INDEX);
    const result = mount(index, () => RECENTS);
    await flush();
    result.setQuery("tcs");
    await flush();
    expect(result.activeId()).toBe(TCS.id);

    setIndex(INDEX_2);
    await flush();
    expect(result.groups()).toEqual([]);
    expect(result.activeId()).toBeNull();
    expect(result.pick()).toBeNull();
  });

  test("setActiveId honours only ids in the flat list; null clears", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.setActiveId(TCS.id);
    expect(result.activeId()).toBe(TCS.id);

    result.setActiveId("stock:NSE:DOES-NOT-EXIST");
    expect(result.activeId()).toBe(TCS.id);

    result.setActiveId(null);
    expect(result.activeId()).toBeNull();
    expect(result.pick()).toBeNull();
  });

  test("clear() empties the query and resets active to the first item even though the old active is still listed", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();
    result.setActiveId(TCS.id);
    result.setQuery("tcs");
    await flush();
    expect(result.activeId()).toBe(TCS.id);

    result.clear();
    await flush();
    expect(result.query()).toBe("");
    expect(result.groups()[0]?.kind).toBe("recent");
    expect(result.activeId()).toBe(INFY.id);
    expect(result.pick()).toBe(INFY);
  });
});

describe("useSpotlightSearch — navigation (move/pick)", () => {
  test("move advances and retreats through the flat list in group order", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    // Groups in order: recent [INFY, RELIANCE], then kind groups — navigation
    // advances INFY -> RELIANCE -> TCS across the group boundary.
    result.move(1);
    expect(result.activeId()).toBe(RELIANCE.id);
    result.move(1);
    expect(result.activeId()).toBe(TCS.id);
    result.move(-1);
    expect(result.activeId()).toBe(RELIANCE.id);
    result.move(2);
    expect(result.activeId()).toBe(SECTOR_IT.id);
  });

  test("move wraps around both ends (last -> first, first -> last)", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.move(-1);
    expect(result.activeId()).toBe(NIFTY.id);
    result.move(1);
    expect(result.activeId()).toBe(INFY.id);
  });

  test("move from no active item starts at the first (forward) or last (backward) item", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.setActiveId(null);
    result.move(1);
    expect(result.activeId()).toBe(INFY.id);

    result.setActiveId(null);
    result.move(-1);
    expect(result.activeId()).toBe(NIFTY.id);
  });

  test("move(0) and non-finite deltas are no-ops; move on an empty list is a no-op", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.setActiveId(TCS.id);
    result.move(0);
    expect(result.activeId()).toBe(TCS.id);
    result.move(Number.NaN);
    expect(result.activeId()).toBe(TCS.id);
    result.move(Number.POSITIVE_INFINITY);
    expect(result.activeId()).toBe(TCS.id);

    result.setQuery("zzz-no-match");
    await flush();
    expect(result.groups()).toEqual([]);
    expect(result.activeId()).toBeNull();
    result.move(1);
    result.move(-1);
    expect(result.activeId()).toBeNull();
    expect(result.pick()).toBeNull();
  });

  test("pick follows move: the picked item is the one move landed on", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    expect(result.pick()).toBe(INFY);
    result.move(1);
    expect(result.pick()).toBe(RELIANCE);
    result.move(-1);
    result.move(-1);
    expect(result.pick()).toBe(NIFTY);
  });

  test("moveToFirst/moveToLast jump to the flat ends and are no-ops when empty", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();

    result.setActiveId(TCS.id);
    result.moveToFirst();
    expect(result.activeId()).toBe(INFY.id);
    expect(result.pick()).toBe(INFY);

    result.moveToLast();
    expect(result.activeId()).toBe(NIFTY.id);
    expect(result.pick()).toBe(NIFTY);

    result.setActiveId(null);
    result.moveToLast();
    expect(result.activeId()).toBe(NIFTY.id);

    result.setQuery("zzz-no-match");
    await flush();
    expect(result.resultCount()).toBe(0);
    result.moveToFirst();
    result.moveToLast();
    expect(result.activeId()).toBeNull();
    expect(result.pick()).toBeNull();
  });

  test("flat order is the groups' returned order, not the index order", async () => {
    const result = mount(
      () => INDEX,
      () => RECENTS,
    );
    await flush();
    const real = realRanking();
    ranking.querySpotlightIndex.mockImplementation((idx, query, opts) =>
      query === ""
        ? real(idx, query, opts)
        : [
            { kind: "sector", label: "Sectors", items: [SECTOR_IT] },
            { kind: "stock", label: "Stocks", items: [TCS, RELIANCE] },
          ],
    );

    result.setQuery("x");
    await flush();
    expect(flatIds(result)).toEqual([SECTOR_IT.id, TCS.id, RELIANCE.id]);
    // Active was INFY (not in the new list) -> auto-set to the first returned item.
    expect(result.activeId()).toBe(SECTOR_IT.id);
    result.move(1);
    expect(result.pick()).toBe(TCS);
    result.move(1);
    expect(result.pick()).toBe(RELIANCE);
    result.move(1);
    expect(result.pick()).toBe(SECTOR_IT);
  });
});

describe("useSpotlightSearch — server long-tail merge", () => {
  test("local-miss query: server items appear in a Stocks group with the current universe, then clear() drops them", async () => {
    server.search.mockResolvedValue([ZYDUS, ZYDUS2]);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("zydus");
    await flushServer();

    expect(server.search).toHaveBeenCalledWith("zydus", { universe: "india" });
    expect(result.groups().map((group) => group.kind)).toEqual(["stock"]);
    expect(flatIds(result)).toEqual([ZYDUS.id, ZYDUS2.id]);
    expect(result.resultCount()).toBe(2);
    expect(result.activeId()).toBe(ZYDUS.id);
    expect(result.pick()).toBe(ZYDUS);

    result.clear();
    await flushServer();
    expect(flatIds(result)).not.toContain(ZYDUS.id);
    expect(result.query()).toBe("");
  });

  test("local-hit query: local items stay first, server tail appends deduped by id and symbol+exchange (fill without mutating local)", async () => {
    const remoteReliance: SpotlightItem = {
      id: "stock:RELIANCE",
      kind: "stock",
      title: "Reliance Industries Ltd (server)",
      symbol: "RELIANCE",
      exchange: "NSE",
      logoid: "reliance-logo",
      keywords: "reliance reliance industries ltd nse",
    };
    const remoteDup: SpotlightItem = { ...ZYDUS, title: "Zydus (server copy)" };
    server.search.mockResolvedValue([remoteReliance, SBIN, ZYDUS, remoteDup]);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("reliance");
    await flushServer();

    const ids = flatIds(result);
    expect(ids).toEqual([RELIANCE.id, SBIN.id, ZYDUS.id]);
    expect(new Set(ids).size).toBe(ids.length);
    // Symbol+exchange dedupe filled the missing logoid on a copy; the local
    // fixture object itself is untouched and the extra tail kept server order.
    const stockGroup = result.groups().find((group) => group.kind === "stock");
    expect(stockGroup?.items[0]?.logoid).toBe("reliance-logo");
    expect(RELIANCE.logoid).toBeUndefined();
    expect(stockGroup?.items.map((item) => item.symbol)).toEqual(["RELIANCE", "SBIN", "ZYDUSLIFE"]);
  });

  test("exchange-less server row for a local NSE stock does not duplicate it (logoid fills the local copy)", async () => {
    const remoteExchangeLess: SpotlightItem = {
      id: "stock::RELIANCE",
      kind: "stock",
      title: "Reliance Industries Ltd (server)",
      symbol: "RELIANCE",
      logoid: "reliance-logo",
      keywords: "reliance reliance industries ltd",
    };
    server.search.mockResolvedValue([remoteExchangeLess]);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("reliance");
    await flushServer();

    expect(flatIds(result)).toEqual([RELIANCE.id]);
    expect(result.resultCount()).toBe(1);
    const stockGroup = result.groups().find((group) => group.kind === "stock");
    expect(stockGroup?.items).toHaveLength(1);
    expect(stockGroup?.items[0]?.logoid).toBe("reliance-logo");
    expect(stockGroup?.items[0]?.id).toBe("stock:NSE:RELIANCE");
    expect(RELIANCE.logoid).toBeUndefined();
  });

  test("server tail is capped at 10 items after the local hits", async () => {
    const extras: SpotlightItem[] = Array.from({ length: 12 }, (_, i) => ({
      id: `stock:NSE:TAIL${i}`,
      kind: "stock",
      title: `Tail ${i}`,
      symbol: `TAIL${i}`,
      exchange: "NSE",
      keywords: `tail${i}`,
    }));
    server.search.mockResolvedValue(extras);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("tcs");
    await flushServer();

    const stockGroup = result.groups().find((group) => group.kind === "stock");
    expect(stockGroup?.items).toHaveLength(11);
    expect(stockGroup?.items[0]?.id).toBe(TCS.id);
    expect(stockGroup?.items.at(-1)?.id).toBe("stock:NSE:TAIL9");
  });

  test("server rejects: local results remain intact and silent", async () => {
    server.search.mockRejectedValue(new Error("network down"));
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("tcs");
    await flushServer();

    expect(flatIds(result)).toEqual([TCS.id]);
    expect(result.resultCount()).toBe(1);
    expect(result.activeId()).toBe(TCS.id);
    expect(result.pick()).toBe(TCS);
  });

  test("empty server result leaves the local groups unchanged", async () => {
    server.search.mockResolvedValue([]);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("tcs");
    await flushServer();

    expect(result.groups().map((group) => group.kind)).toEqual(["stock"]);
    expect(flatIds(result)).toEqual([TCS.id]);
  });

  test("universe switch mid-flight: the old-universe tail never merges", async () => {
    const indiaCall = deferred<SpotlightItem[]>();
    const usaCall = deferred<SpotlightItem[]>();
    server.search
      .mockImplementationOnce(() => indiaCall.promise)
      .mockImplementationOnce(() => usaCall.promise)
      .mockResolvedValue([]);
    const [index, setIndex] = createSignal<SpotlightIndex | null>(INDEX);
    const result = mount(index);
    await flush();

    result.setQuery("zydus");
    await flushServer();
    expect(server.search).toHaveBeenCalledWith("zydus", { universe: "india" });

    // Switch universe while the india search is still in flight.
    setIndex(USA_INDEX);
    await flushServer();
    expect(server.search).toHaveBeenCalledWith("zydus", { universe: "usa" });

    indiaCall.resolve([ZYDUS]);
    await flushServer();
    expect(flatIds(result)).not.toContain(ZYDUS.id);
    expect(result.groups()).toEqual([]);

    usaCall.resolve([]);
    await flushServer();
    expect(flatIds(result)).not.toContain(ZYDUS.id);
  });

  test("active item is preserved when the server tail appends after the user arrowed", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("in");
    await flushServer();
    // Local flat list for "in": INFY (symbol prefix) first, then RELIANCE, TCS
    // (sector match), then the sector and index groups.
    expect(flatIds(result)).toEqual([INFY.id, RELIANCE.id, TCS.id, SECTOR_IT.id, NIFTY.id]);
    // A still-valid active survives the query change, so step to INFY first,
    // then arrow once — the position a user would actually be in.
    result.setActiveId(INFY.id);
    result.move(1);
    expect(result.activeId()).toBe(RELIANCE.id);

    pending.resolve([SBIN]);
    await flushServer();

    expect(flatIds(result)).toEqual([INFY.id, RELIANCE.id, TCS.id, SBIN.id, SECTOR_IT.id, NIFTY.id]);
    expect(result.activeId()).toBe(RELIANCE.id);
    expect(result.pick()).toBe(RELIANCE);
  });

  test("queries shorter than 2 characters never reach the server searcher", async () => {
    const result = mount(() => INDEX);
    await flush();
    server.search.mockClear();

    result.setQuery("z");
    await flushServer();
    expect(server.search).not.toHaveBeenCalledWith("z", expect.anything());

    result.setQuery("zy");
    await flushServer();
    expect(server.search).toHaveBeenCalledWith("zy", { universe: "india" });
  });

  test("rapid typing coalesces into a single debounced server fetch for the final query", async () => {
    vi.useFakeTimers();
    try {
      if (!server.realCreateSpotlightServerSearch) {
        throw new Error("real createSpotlightServerSearch was not captured by the mock factory");
      }
      const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => ({
        results: [{ symbol: "ZYDUSLIFE", name: "Zydus Lifesciences", exchange: "NSE" }],
      }));
      const debounced = server.realCreateSpotlightServerSearch({ fetcher, debounceMs: 20 });
      const result = mount(() => INDEX, undefined, debounced);
      await flush();

      for (const partial of ["z", "zy", "zyd", "zydu", "zydus"]) {
        result.setQuery(partial);
        await flush();
      }
      await vi.advanceTimersByTimeAsync(19);
      expect(fetcher).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await flushServer();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]?.[0]).toContain("q=zydus");
      expect(flatIds(result)).toEqual(["stock:NSE:ZYDUSLIFE"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useSpotlightSearch — serverPending", () => {
  test("local-miss query: pending is true during flight, false after the server resolves empty", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();
    expect(result.serverPending()).toBe(false);

    result.setQuery("zydus");
    await flushServer();
    expect(server.search).toHaveBeenCalledWith("zydus", { universe: "india" });
    // Local snapshot missed entirely, so groups are empty while the tail is
    // still in flight — this is exactly the window where the palette must
    // not flash its no-matches line.
    expect(result.groups()).toEqual([]);
    expect(result.serverPending()).toBe(true);

    pending.resolve([]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(result.groups()).toEqual([]);
  });

  test("local-miss query: pending clears when the server tail lands and the tail merges", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("zydus");
    await flushServer();
    expect(result.serverPending()).toBe(true);
    expect(result.groups()).toEqual([]);

    pending.resolve([ZYDUS]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(flatIds(result)).toEqual([ZYDUS.id]);
  });

  test("local-hit query: pending is true during flight but local results stay visible throughout", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("tcs");
    await flushServer();
    expect(result.serverPending()).toBe(true);
    // The local hit is real results, not an empty state: it must not be
    // hidden just because the tail search is still in flight.
    expect(flatIds(result)).toEqual([TCS.id]);
    expect(result.resultCount()).toBe(1);

    pending.resolve([]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(flatIds(result)).toEqual([TCS.id]);
  });

  test("server rejects: pending turns false and local results remain", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("tcs");
    await flushServer();
    expect(result.serverPending()).toBe(true);

    pending.reject(new Error("network down"));
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(flatIds(result)).toEqual([TCS.id]);
  });

  test("clearing the query mid-flight: pending turns false and the late tail never merges", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const result = mount(() => INDEX);
    await flush();

    result.setQuery("zydus");
    await flushServer();
    expect(result.serverPending()).toBe(true);

    result.clear();
    await flushServer();
    expect(result.query()).toBe("");
    expect(result.serverPending()).toBe(false);

    pending.resolve([ZYDUS]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(flatIds(result)).not.toContain(ZYDUS.id);
  });

  test("query shorter than 2 characters: pending stays false and no search is dispatched", async () => {
    const result = mount(() => INDEX);
    await flush();
    server.search.mockClear();

    result.setQuery("z");
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(server.search).not.toHaveBeenCalledWith("z", expect.anything());
  });

  test("universe switch mid-flight: pending tracks the new universe, the stale tail cannot clear it", async () => {
    const indiaCall = deferred<SpotlightItem[]>();
    const usaCall = deferred<SpotlightItem[]>();
    server.search
      .mockImplementationOnce(() => indiaCall.promise)
      .mockImplementationOnce(() => usaCall.promise)
      .mockResolvedValue([]);
    const [index, setIndex] = createSignal<SpotlightIndex | null>(INDEX);
    const result = mount(index);
    await flush();

    result.setQuery("zydus");
    await flushServer();
    expect(result.serverPending()).toBe(true);

    // The new universe dispatches its own search, so pending stays true —
    // keyed to the current query+universe, not the stale india flight.
    setIndex(USA_INDEX);
    await flushServer();
    expect(server.search).toHaveBeenCalledWith("zydus", { universe: "usa" });
    expect(result.serverPending()).toBe(true);

    indiaCall.resolve([ZYDUS]);
    await flushServer();
    expect(result.serverPending()).toBe(true);
    expect(flatIds(result)).not.toContain(ZYDUS.id);

    usaCall.resolve([]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
  });

  test("index becoming null mid-flight: pending turns false", async () => {
    const pending = deferred<SpotlightItem[]>();
    server.search.mockImplementationOnce(() => pending.promise);
    const [index, setIndex] = createSignal<SpotlightIndex | null>(INDEX);
    const result = mount(index);
    await flush();

    result.setQuery("zydus");
    await flushServer();
    expect(result.serverPending()).toBe(true);

    setIndex(null);
    await flushServer();
    expect(result.serverPending()).toBe(false);

    pending.resolve([ZYDUS]);
    await flushServer();
    expect(result.serverPending()).toBe(false);
    expect(result.groups()).toEqual([]);
  });
});
