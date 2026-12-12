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
const RECENTS: SpotlightItem[] = [INFY, RELIANCE];

/** Flush scheduled Solid effects (microtasks), never wall-clock timers. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  ranking.querySpotlightIndex.mockClear();
  ranking.querySpotlightIndex.mockImplementation(realRanking());
});

afterEach(() => {
  cleanup();
});

function mount(
  index: () => SpotlightIndex | null,
  recents?: () => SpotlightItem[],
): UseSpotlightSearchResult {
  let result!: UseSpotlightSearchResult;
  render(() => {
    result = useSpotlightSearch(index, recents ? { recents } : undefined);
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
