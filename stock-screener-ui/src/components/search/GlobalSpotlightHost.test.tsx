// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// The host's boundaries are stubbed with argument-reflecting spies: the hub
// serves per-universe row signals, the builder derives its index from the
// universe it was handed, and recents/cache behave like the real stores.
type CapturedGlobalProps = {
  open: boolean;
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
  onClose: () => void;
  onNavigate: (path: string) => void;
  onOpenSymbol: (item: SpotlightItem) => void;
  onAction: (actionId: string, item: SpotlightItem) => void;
  onMarketItem?: (item: SpotlightItem) => void;
};

const mocks = vi.hoisted(() => ({
  sentinelIndices: [
    { id: "sentinel-nifty", title: "Sentinel Nifty", universe: "india" as const, memberCount: 50 },
    { id: "sentinel-sp500", title: "Sentinel S&P", universe: "usa" as const, memberCount: 503 },
  ],
  navigate: vi.fn(),
  dockOpen: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  loadCache: vi.fn(),
  saveCache: vi.fn(),
  loadRecents: vi.fn(),
  pushRecent: vi.fn(),
  fetchThemes: vi.fn(),
  buildIndex: vi.fn(),
  updateIndex: vi.fn(),
  pageActionItems: vi.fn(),
  globalProps: null as CapturedGlobalProps | null,
  cachedByUniverse: {} as Record<string, SpotlightIndex | null>,
  recentsByUniverse: {} as Record<string, SpotlightItem[]>,
  themesByUniverse: {} as Record<string, { name: string; memberCount?: number }[]>,
  indiaRows: [] as unknown[],
  usaRows: [] as unknown[],
  hubEntries: new Map<string, unknown>(),
  hubSetRows: new Map<string, (rows: unknown[]) => void>(),
}));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock("../common/symbolDockContext", () => ({
  useSymbolDock: () => ({ open: mocks.dockOpen, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }),
}));

vi.mock("@/config/spotlightIndices", () => ({
  SPOTLIGHT_INDICES: mocks.sentinelIndices,
  loadSpotlightIndexMembers: vi.fn(async () => []),
}));

vi.mock("@/components/window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const entryFor = (universe: string) => {
    let entry = mocks.hubEntries.get(universe);
    if (!entry) {
      const [rows, setRows] = createSignal<unknown[]>(
        universe === "us" ? mocks.usaRows : mocks.indiaRows,
      );
      mocks.hubSetRows.set(universe, setRows);
      entry = {
        refs: 1,
        dispose: () => {},
        hook: {
          snapshot: () => null,
          rows,
          total: () => rows().length,
          updateMode: () => null,
          asOf: () => null,
          isLoading: () => false,
          error: () => null,
          refresh: () => {},
          lastUpdated: () => null,
          stale: () => false,
          ageSec: () => null,
          warming: () => false,
          snapshotVersion: () => null,
          applyExternalFrame: () => false,
        },
      };
      mocks.hubEntries.set(universe, entry);
    }
    return entry;
  };
  return {
    acquireMarketSnapshot: (universe: string) => {
      mocks.acquire(universe);
      return entryFor(universe);
    },
    releaseMarketSnapshot: (entry: unknown) => {
      mocks.release(entry);
    },
  };
});

vi.mock("./spotlightCache", () => ({
  loadSpotlightCache: mocks.loadCache,
  saveSpotlightCache: mocks.saveCache,
}));

vi.mock("./spotlightRecents", () => ({
  loadRecents: mocks.loadRecents,
  pushRecent: mocks.pushRecent,
}));

vi.mock("./spotlightThemes", () => ({
  fetchSpotlightThemes: mocks.fetchThemes,
}));

vi.mock("./globalSpotlightIndex", () => ({
  buildGlobalSpotlightIndex: mocks.buildIndex,
  updateGlobalSpotlightIndex: mocks.updateIndex,
  globalSpotlightPageActionItems: mocks.pageActionItems,
}));

vi.mock("./GlobalSpotlight", () => ({
  GlobalSpotlight: (props: CapturedGlobalProps) => {
    mocks.globalProps = props;
    return (
      <div
        data-testid="global-spotlight-mock"
        data-open={String(props.open)}
        data-universe={props.universe}
        data-index-ids={(props.index?.items.map((item) => item.id) ?? []).join(",")}
        data-recents-ids={(props.recents ?? []).map((item) => item.id).join(",")}
      />
    );
  },
}));

import {
  GlobalSpotlightHost,
  SPOTLIGHT_PENDING_PATCH_KEY,
  storePendingSpotlightPatch,
  takePendingSpotlightPatch,
} from "./GlobalSpotlightHost";

const reliance: SpotlightItem = {
  id: "stock:NSE:RELIANCE",
  kind: "stock",
  title: "Reliance Industries",
  symbol: "RELIANCE",
  exchange: "NSE",
  keywords: "reliance reliance industries",
};
const financeSector: SpotlightItem = {
  id: "sector:Finance",
  kind: "sector",
  title: "Finance",
  sector: "Finance",
  keywords: "finance",
};
const settingsPage: SpotlightItem = {
  id: "page:settings",
  kind: "page",
  title: "Settings",
  path: "/settings",
  keywords: "settings /settings",
};
const switchUsaAction: SpotlightItem = {
  id: "action:switch-universe-usa",
  kind: "action",
  title: "Switch search universe to USA",
  actionId: "switch-universe-usa",
  keywords: "switch search universe to usa",
};
const switchIndiaAction: SpotlightItem = {
  id: "action:switch-universe-india",
  kind: "action",
  title: "Switch search universe to India",
  actionId: "switch-universe-india",
  keywords: "switch search universe to india",
};

const indiaRowsFixture = [
  { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE", etf: false },
];
const usaRowsFixture = [
  { symbol: "AAPL", name: "Apple", sector: "Technology", exchange: "NASDAQ", etf: false },
];

function renderHost(props: { initialUniverse?: "india" | "usa" } = {}) {
  render(() => <GlobalSpotlightHost initialUniverse={props.initialUniverse} />);
  return screen.getByTestId("global-spotlight-mock");
}

function globalProps(): CapturedGlobalProps {
  if (!mocks.globalProps) throw new Error("GlobalSpotlight mock was not rendered");
  return mocks.globalProps;
}

function pressHotkey() {
  fireEvent.keyDown(document.body, { key: "k", metaKey: true });
}

function setMarketOpener(opener: ((item?: SpotlightItem) => boolean) | undefined) {
  const win = window as unknown as Record<string, unknown>;
  if (opener) win.__alphashriMarketSpotlightOpener = opener;
  else delete win.__alphashriMarketSpotlightOpener;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.globalProps = null;
  mocks.hubEntries.clear();
  mocks.hubSetRows.clear();
  mocks.cachedByUniverse = {};
  mocks.recentsByUniverse = {};
  mocks.themesByUniverse = {};
  mocks.indiaRows = indiaRowsFixture;
  mocks.usaRows = usaRowsFixture;
  sessionStorage.clear();
  setMarketOpener(undefined);

  mocks.loadCache.mockImplementation((universe: string) => mocks.cachedByUniverse[universe] ?? null);
  mocks.saveCache.mockImplementation(() => true);
  mocks.loadRecents.mockImplementation(
    (universe: string) => mocks.recentsByUniverse[universe] ?? [],
  );
  mocks.pushRecent.mockImplementation((item: SpotlightItem, universe: string) => {
    const existing = mocks.recentsByUniverse[universe] ?? [];
    const next = [item, ...existing.filter((entry) => entry.id !== item.id)];
    mocks.recentsByUniverse[universe] = next;
    return next;
  });
  mocks.fetchThemes.mockImplementation(
    async (_fetcher: unknown, opts?: { universe?: string }) =>
      mocks.themesByUniverse[opts?.universe ?? ""] ?? [],
  );
  mocks.pageActionItems.mockImplementation(() => [settingsPage, switchUsaAction, switchIndiaAction]);
  // Reflects its universe argument so a wrong-universe build cannot pass.
  mocks.buildIndex.mockImplementation(
    (opts: { universe?: string }) => ({
      universe: opts.universe ?? "",
      builtAt: 4242,
      items: [
        { id: "page:home", kind: "page", title: "Home", path: "/home", keywords: "home" },
        {
          id: `stock:BUILT:${opts.universe}`,
          kind: "stock",
          title: `Built ${opts.universe}`,
          symbol: opts.universe === "usa" ? "AAPL" : "RELIANCE",
          exchange: opts.universe === "usa" ? "NASDAQ" : "NSE",
          keywords: "built",
        },
        {
          id: "action:switch-universe-usa",
          kind: "action",
          title: "Switch search universe to USA",
          actionId: "switch-universe-usa",
          keywords: "switch",
        },
      ],
    }),
  );
  // The host now reconciles through the update entry point; by default it
  // delegates to the build spy above so universe/rows assertions keep
  // reading the build call. Tests that assert identity preservation install
  // a reconciling implementation instead.
  mocks.updateIndex.mockImplementation(
    (_prev: SpotlightIndex | null, opts: { universe?: string }) => mocks.buildIndex(opts),
  );
});

afterEach(() => {
  cleanup();
  setMarketOpener(undefined);
  sessionStorage.clear();
  vi.useRealTimers();
});

describe("GlobalSpotlightHost", () => {
  test("hotkey opens when no market opener is registered, and toggles closed", () => {
    const el = renderHost();
    expect(el).toHaveAttribute("data-open", "false");
    expect(el).toHaveAttribute("data-universe", "india");

    pressHotkey();
    expect(screen.getByTestId("global-spotlight-mock")).toHaveAttribute("data-open", "true");

    pressHotkey();
    expect(screen.getByTestId("global-spotlight-mock")).toHaveAttribute("data-open", "false");
  });

  test("market opener present: hotkey calls it with no item and the global palette stays closed", () => {
    const opener = vi.fn((_item?: SpotlightItem) => true);
    setMarketOpener(opener);
    const el = renderHost();

    pressHotkey();

    expect(opener).toHaveBeenCalledTimes(1);
    expect(opener.mock.calls[0]).toEqual([]);
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("market opener returning false falls through to opening the global palette", () => {
    setMarketOpener(vi.fn(() => false));
    const el = renderHost();

    pressHotkey();

    expect(el).toHaveAttribute("data-open", "true");
  });

  test("initialUniverse usa acquires the us hub frame and loads usa cache/recents", () => {
    mocks.recentsByUniverse.usa = [reliance];
    const el = renderHost({ initialUniverse: "usa" });

    expect(mocks.acquire).toHaveBeenCalledWith("us");
    expect(mocks.loadCache).toHaveBeenCalledWith("usa");
    expect(el).toHaveAttribute("data-universe", "usa");
    expect(el).toHaveAttribute("data-recents-ids", reliance.id);
  });

  test("initial index merges the cached market items with page/action items, dropping cached globals", () => {
    mocks.cachedByUniverse.india = {
      universe: "india",
      builtAt: 777,
      items: [
        reliance,
        financeSector,
        { id: "page:stale", kind: "page", title: "Stale", path: "/stale", keywords: "stale" },
      ],
    };
    mocks.indiaRows = [];
    const el = renderHost();

    expect(el).toHaveAttribute(
      "data-index-ids",
      [reliance.id, financeSector.id, settingsPage.id, switchUsaAction.id, switchIndiaAction.id].join(","),
    );
    expect(globalProps().index?.builtAt).toBe(777);
  });

  test("no cached index and no hub rows leaves the index null (indexing state)", () => {
    mocks.indiaRows = [];
    const el = renderHost();

    expect(el).toHaveAttribute("data-index-ids", "");
    expect(globalProps().index).toBeNull();
  });

  test("builds from hub rows + themes + indices after the debounce and saves the market-only cache subset", async () => {
    mocks.themesByUniverse.india = [{ name: "Defence", memberCount: 3 }];
    const el = renderHost();

    await waitFor(() => expect(mocks.buildIndex).toHaveBeenCalledTimes(1));
    const opts = mocks.buildIndex.mock.calls[0][0];
    expect(opts.universe).toBe("india");
    expect(opts.rows).toEqual(indiaRowsFixture);
    expect(opts.themes).toEqual([{ name: "Defence", memberCount: 3 }]);
    expect(opts.indices).toBe(mocks.sentinelIndices);
    expect(el).toHaveAttribute("data-index-ids", "page:home,stock:BUILT:india,action:switch-universe-usa");

    await waitFor(() => expect(mocks.saveCache).toHaveBeenCalledTimes(1));
    const saved = mocks.saveCache.mock.calls[0][0] as SpotlightIndex;
    expect(saved.universe).toBe("india");
    expect(saved.items.map((item) => item.id)).toEqual(["stock:BUILT:india"]);
  });

  test("poll refresh reconciles through update with the settled index as previous", async () => {
    // A reconciling update double: field-identical built items reuse the
    // previous objects, exactly the contract the real builder implements.
    mocks.updateIndex.mockImplementation((prev: SpotlightIndex | null, opts: { universe?: string }) => {
      const built = mocks.buildIndex(opts);
      if (!prev || prev.universe !== built.universe) return built;
      const prevById = new Map(prev.items.map((item) => [item.id, item]));
      return {
        ...built,
        items: built.items.map((item: SpotlightItem) => {
          const previous = prevById.get(item.id);
          return previous && JSON.stringify(previous) === JSON.stringify(item) ? previous : item;
        }),
      };
    });
    renderHost();
    await waitFor(() => expect(mocks.updateIndex).toHaveBeenCalledTimes(1));
    const firstIndex = globalProps().index;
    expect(firstIndex).not.toBeNull();
    const firstItems = firstIndex!.items;
    const callsBeforePoll = mocks.updateIndex.mock.calls.length;

    // Same hub fields, fresh row objects — the next poll frame.
    mocks.hubSetRows.get("all_equity")?.([{ ...indiaRowsFixture[0] }]);

    await waitFor(() =>
      expect(mocks.updateIndex.mock.calls.length).toBeGreaterThan(callsBeforePoll),
    );
    const pollCall = mocks.updateIndex.mock.calls[mocks.updateIndex.mock.calls.length - 1];
    expect(pollCall[0]).toBe(firstIndex);
    expect(pollCall[1]).toMatchObject({ universe: "india", rows: indiaRowsFixture });

    const secondIndex = globalProps().index;
    expect(secondIndex).not.toBe(firstIndex);
    expect(secondIndex?.items).toHaveLength(firstItems.length);
    secondIndex?.items.forEach((item, i) => expect(item).toBe(firstItems[i]));
    expect(secondIndex?.items.filter((item, i) => item === firstItems[i])).toHaveLength(
      firstItems.length,
    );
  });

  test("a poll frame with no item changes does not re-persist the spotlight cache", async () => {
    // Same reconciling update double as above: field-identical items reuse the
    // previous objects, so the rebuilt market index is unchanged.
    mocks.updateIndex.mockImplementation((prev: SpotlightIndex | null, opts: { universe?: string }) => {
      const built = mocks.buildIndex(opts);
      if (!prev || prev.universe !== built.universe) return built;
      const prevById = new Map(prev.items.map((item) => [item.id, item]));
      return {
        ...built,
        items: built.items.map((item: SpotlightItem) => {
          const previous = prevById.get(item.id);
          return previous && JSON.stringify(previous) === JSON.stringify(item) ? previous : item;
        }),
      };
    });
    renderHost();
    await waitFor(() => expect(mocks.saveCache).toHaveBeenCalledTimes(1));

    // A poll frame with fresh row objects but identical fields.
    mocks.hubSetRows.get("all_equity")?.([{ ...indiaRowsFixture[0] }]);
    await waitFor(() => expect(mocks.updateIndex).toHaveBeenCalledTimes(2));

    // The index was reconciled but is item-identical: the multi-MB cache
    // serialization is skipped instead of repeating on every snapshot tick.
    expect(mocks.saveCache).toHaveBeenCalledTimes(1);
  });

  test("universe switch action re-acquires the hub for usa and rebuilds", async () => {
    const el = renderHost();
    await waitFor(() => expect(mocks.buildIndex).toHaveBeenCalledWith(expect.objectContaining({ universe: "india" })));

    vi.clearAllMocks();
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    globalProps().onAction("switch-universe-usa", switchUsaAction);

    expect(el).toHaveAttribute("data-universe", "usa");
    expect(el).toHaveAttribute("data-open", "false");
    expect(mocks.acquire).toHaveBeenCalledWith("us");
    expect(mocks.fetchThemes).toHaveBeenCalledWith(undefined, { universe: "usa" });
    expect(mocks.loadRecents).toHaveBeenCalledWith("usa");

    await waitFor(() =>
      expect(mocks.buildIndex).toHaveBeenCalledWith(
        expect.objectContaining({ universe: "usa", rows: usaRowsFixture }),
      ),
    );
  });

  test("onNavigate navigates, closes, and pushes the matched page item to recents", () => {
    mocks.cachedByUniverse.india = { universe: "india", builtAt: 1, items: [reliance] };
    mocks.indiaRows = [];
    const el = renderHost();
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    globalProps().onNavigate("/settings");

    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith("/settings");
    expect(mocks.pushRecent).toHaveBeenCalledWith(settingsPage, "india");
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("onOpenSymbol opens the symbol dock with chart mode + exchange, pushes recents, and closes", () => {
    mocks.recentsByUniverse.india = [];
    const el = renderHost();
    pressHotkey();

    globalProps().onOpenSymbol(reliance);

    expect(mocks.dockOpen).toHaveBeenCalledTimes(1);
    expect(mocks.dockOpen).toHaveBeenCalledWith("RELIANCE", "chart", "NSE");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.pushRecent).toHaveBeenCalledWith(reliance, "india");
    expect(el).toHaveAttribute("data-recents-ids", reliance.id);
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("unknown action pushes recents, keeps the universe, and closes without navigating", () => {
    const el = renderHost();
    pressHotkey();

    globalProps().onAction("refresh-market", reliance);

    expect(mocks.pushRecent).toHaveBeenCalledWith(reliance, "india");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.acquire).not.toHaveBeenCalledWith("us");
    expect(el).toHaveAttribute("data-universe", "india");
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("onMarketItem with no opener stores the pending patch, navigates to the market route, and closes", () => {
    const el = renderHost();
    pressHotkey();

    globalProps().onMarketItem?.(financeSector);

    const stored = JSON.parse(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY) ?? "null") as unknown;
    expect(stored).toEqual({ type: "sectors", sectors: ["Finance"], universe: "india" });
    expect(mocks.navigate).toHaveBeenCalledWith("/screener/market");
    expect(mocks.pushRecent).toHaveBeenCalledWith(financeSector, "india");
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("onMarketItem defers to a handled opener: no pending patch, no navigation", () => {
    const opener = vi.fn((_item?: SpotlightItem) => true);
    setMarketOpener(opener);
    const el = renderHost();
    pressHotkey();
    // The opener handled the hotkey too; open state is irrelevant to the assert below.

    globalProps().onMarketItem?.(financeSector);

    expect(opener).toHaveBeenCalledWith(financeSector, "india");
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("onMarketItem falls through to the pending patch when the opener returns false", () => {
    setMarketOpener(vi.fn(() => false));
    renderHost();

    globalProps().onMarketItem?.(financeSector);

    expect(JSON.parse(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY) ?? "null")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "india",
    });
    expect(mocks.navigate).toHaveBeenCalledWith("/screener/market");
  });
});

describe("pending spotlight patch storage", () => {
  test("store/take round-trips a patch and take is one-shot", () => {
    storePendingSpotlightPatch({ type: "index", indexId: "nifty50" });

    expect(takePendingSpotlightPatch()).toEqual({ type: "index", indexId: "nifty50" });
    expect(takePendingSpotlightPatch()).toBeNull();
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
  });

  test("a stamped patch is dropped on a cross-universe take and returned on a same-universe take; legacy unstamped patches read through", () => {
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"], universe: "usa" });
    expect(takePendingSpotlightPatch("india")).toBeNull();
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();

    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"], universe: "usa" });
    expect(takePendingSpotlightPatch("usa")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "usa",
    });

    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"] });
    expect(takePendingSpotlightPatch("usa")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
    });
  });

  test("malformed stored content is cleared and reads as null", () => {
    sessionStorage.setItem(SPOTLIGHT_PENDING_PATCH_KEY, "{not json");

    expect(takePendingSpotlightPatch()).toBeNull();
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();

    sessionStorage.setItem(SPOTLIGHT_PENDING_PATCH_KEY, JSON.stringify({ type: "bogus" }));
    expect(takePendingSpotlightPatch()).toBeNull();
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
  });

  test("storage failures are guarded: store and take never throw", () => {
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    try {
      expect(() => storePendingSpotlightPatch({ type: "symbol", symbol: "RELIANCE" })).not.toThrow();
    } finally {
      setSpy.mockRestore();
    }

    const getSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    try {
      expect(() => takePendingSpotlightPatch()).not.toThrow();
      expect(takePendingSpotlightPatch()).toBeNull();
    } finally {
      getSpy.mockRestore();
    }
  });
});
