// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// Edge-case lane over the same module boundaries as GlobalSpotlightHost.test:
// the hub is a refcounted fake (acquire/release must balance), the builder
// reflects its universe argument, and cache/recents/themes are argument-
// reflecting spies the individual tests can make fail at the boundary.
type CapturedGlobalProps = {
  open: boolean;
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
  onClose: () => void;
  onNavigate: (path: string) => void;
  onOpenSymbol: (item: SpotlightItem) => void;
  onAction: (actionId: string, item?: SpotlightItem) => void;
  onMarketItem?: (item: SpotlightItem) => void;
};

interface TestHubEntry {
  hubUniverse: string;
  refs: number;
  disposed: boolean;
  dispose: () => void;
  hook: {
    snapshot: () => null;
    rows: () => unknown[];
    total: () => number;
    updateMode: () => null;
    asOf: () => null;
    isLoading: () => false;
    error: () => null;
    refresh: () => void;
    lastUpdated: () => null;
    stale: () => false;
    ageSec: () => null;
    warming: () => false;
    snapshotVersion: () => null;
    applyExternalFrame: () => boolean;
  };
}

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
  acquireReturnsNull: false,
  cachedByUniverse: {} as Record<string, SpotlightIndex | null>,
  recentsByUniverse: {} as Record<string, SpotlightItem[]>,
  themesByUniverse: {} as Record<string, { name: string; memberCount?: number }[]>,
  indiaRows: [] as unknown[],
  usaRows: [] as unknown[],
  hubEntries: new Map<string, TestHubEntry>(),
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
  const entryFor = (universe: string): TestHubEntry => {
    let entry = mocks.hubEntries.get(universe);
    if (!entry) {
      const [rows, setRows] = createSignal<unknown[]>(
        universe === "us" ? mocks.usaRows : mocks.indiaRows,
      );
      mocks.hubSetRows.set(universe, setRows);
      entry = {
        hubUniverse: universe,
        refs: 0,
        disposed: false,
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
      if (mocks.acquireReturnsNull) return null;
      const entry = entryFor(universe);
      entry.refs += 1;
      return entry;
    },
    releaseMarketSnapshot: (entry: unknown) => {
      mocks.release(entry);
      if (!entry || typeof entry !== "object") return;
      const target = entry as TestHubEntry;
      target.refs -= 1;
      if (target.refs <= 0) {
        target.disposed = true;
        if (mocks.hubEntries.get(target.hubUniverse) === entry) {
          mocks.hubEntries.delete(target.hubUniverse);
        }
      }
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
  mocks.acquireReturnsNull = false;
  mocks.hubEntries.clear();
  mocks.hubSetRows.clear();
  mocks.cachedByUniverse = {};
  mocks.recentsByUniverse = {};
  mocks.themesByUniverse = {};
  mocks.indiaRows = indiaRowsFixture;
  mocks.usaRows = usaRowsFixture;
  sessionStorage.clear();
  setMarketOpener(undefined);

  mocks.acquire.mockImplementation(() => {});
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

describe("GlobalSpotlightHost edge cases: market opener", () => {
  test("opener throwing on the hotkey falls through to the global toggle in both directions", () => {
    const opener = vi.fn((..._args: unknown[]): boolean => {
      throw new Error("market palette boom");
    });
    setMarketOpener(opener as unknown as (item?: SpotlightItem) => boolean);
    const el = renderHost();

    expect(() => pressHotkey()).not.toThrow();
    expect(el).toHaveAttribute("data-open", "true");
    expect(opener).toHaveBeenCalledTimes(1);

    expect(() => pressHotkey()).not.toThrow();
    expect(el).toHaveAttribute("data-open", "false");
    expect(opener).toHaveBeenCalledTimes(2);
  });

  test("opener throwing on onMarketItem falls through to the pending patch + navigation", () => {
    const opener = vi.fn((..._args: unknown[]): boolean => {
      throw new Error("market palette boom");
    });
    setMarketOpener(opener as unknown as (item?: SpotlightItem) => boolean);
    const el = renderHost();
    pressHotkey();

    expect(() => globalProps().onMarketItem?.(financeSector)).not.toThrow();

    expect(JSON.parse(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY) ?? "null")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "india",
    });
    expect(mocks.navigate).toHaveBeenCalledWith("/screener/market");
    expect(mocks.pushRecent).toHaveBeenCalledWith(financeSector, "india");
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("opener returning undefined (falsy) falls through to opening and closing the global palette", () => {
    setMarketOpener(vi.fn(() => undefined as unknown as boolean));
    const el = renderHost();

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("opener registered after mount (while closed) delegates the next hotkey press", () => {
    const el = renderHost();
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "false");

    const opener = vi.fn((_item?: SpotlightItem) => true);
    setMarketOpener(opener);
    pressHotkey();

    expect(opener).toHaveBeenCalledTimes(1);
    expect(opener.mock.calls[0]).toEqual([]);
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("opener registered while the global palette is open delegates the next press and closes the global palette", () => {
    const el = renderHost();
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    const opener = vi.fn((_item?: SpotlightItem) => true);
    setMarketOpener(opener);
    pressHotkey();

    expect(opener).toHaveBeenCalledTimes(1);
    expect(opener.mock.calls[0]).toEqual([]);
    expect(el).toHaveAttribute("data-open", "false");
  });
});

describe("GlobalSpotlightHost edge cases: hub and index build", () => {
  test("universe switch during the debounced build never builds the stale india index", async () => {
    const el = renderHost();
    // Synchronous switch beats the 250ms debounce timer for india.
    globalProps().onAction("switch-universe-usa", switchUsaAction);
    expect(el).toHaveAttribute("data-universe", "usa");

    await waitFor(() =>
      expect(mocks.buildIndex).toHaveBeenCalledWith(
        expect.objectContaining({ universe: "usa", rows: usaRowsFixture }),
      ),
    );
    const builtUniverses = mocks.buildIndex.mock.calls.map((call) => call[0].universe);
    expect(builtUniverses).not.toContain("india");
    expect(el).toHaveAttribute("data-index-ids", "page:home,stock:BUILT:usa,action:switch-universe-usa");
    const savedUniverses = mocks.saveCache.mock.calls.map(
      (call) => (call[0] as SpotlightIndex).universe,
    );
    expect(savedUniverses.length).toBeGreaterThan(0);
    expect(savedUniverses).not.toContain("india");
  });

  test("rapid india->usa->india toggle keeps acquire/release balanced and disposes every entry on unmount", () => {
    const el = renderHost();
    globalProps().onAction("switch-universe-usa", switchUsaAction);
    expect(el).toHaveAttribute("data-universe", "usa");
    globalProps().onAction("switch-universe-india", switchIndiaAction);
    expect(el).toHaveAttribute("data-universe", "india");

    cleanup();
    const acquireUniverses = mocks.acquire.mock.calls.map((call) => call[0] as string);
    const nonNullReleases = mocks.release.mock.calls
      .map((call) => call[0])
      .filter((entry) => entry != null);
    expect(acquireUniverses).toContain("all_equity");
    expect(acquireUniverses).toContain("us");
    expect(nonNullReleases).toHaveLength(acquireUniverses.length);
    expect(mocks.hubEntries.size).toBe(0);
  });

  test("empty hub rows with no cache stays in the indexing state and never builds", async () => {
    vi.useFakeTimers();
    mocks.indiaRows = [];
    const el = renderHost();

    await vi.advanceTimersByTimeAsync(1000);
    expect(globalProps().index).toBeNull();
    expect(el).toHaveAttribute("data-index-ids", "");
    expect(mocks.buildIndex).not.toHaveBeenCalled();
    expect(mocks.saveCache).not.toHaveBeenCalled();

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
  });

  test("hub acquire throwing at mount serves the cached index (pages present) and never builds", () => {
    mocks.cachedByUniverse.india = { universe: "india", builtAt: 9, items: [reliance] };
    mocks.acquire.mockImplementation(() => {
      throw new Error("hub down");
    });
    const el = renderHost();

    expect(el).toHaveAttribute(
      "data-index-ids",
      [reliance.id, settingsPage.id, switchUsaAction.id, switchIndiaAction.id].join(","),
    );
    expect(mocks.buildIndex).not.toHaveBeenCalled();

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
  });

  test("hub acquire throwing on a universe switch releases the previous entry and builds nothing for the new universe", async () => {
    const el = renderHost();
    await waitFor(() =>
      expect(mocks.buildIndex).toHaveBeenCalledWith(expect.objectContaining({ universe: "india" })),
    );
    const indiaEntry = mocks.hubEntries.get("all_equity");
    expect(indiaEntry).toBeDefined();

    vi.clearAllMocks();
    mocks.acquire.mockImplementation((universe: string) => {
      if (universe === "us") throw new Error("us hub down");
    });
    mocks.loadCache.mockImplementation((universe: string) => mocks.cachedByUniverse[universe] ?? null);

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
    expect(() => globalProps().onAction("switch-universe-usa", switchUsaAction)).not.toThrow();

    expect(el).toHaveAttribute("data-universe", "usa");
    expect(el).toHaveAttribute("data-open", "false");
    expect(mocks.acquire).toHaveBeenCalledWith("us");
    expect(mocks.fetchThemes).toHaveBeenCalledWith(undefined, { universe: "usa" });
    expect(mocks.loadRecents).toHaveBeenCalledWith("usa");
    expect(mocks.buildIndex).not.toHaveBeenCalled();
    expect(globalProps().index).toBeNull();
    expect(indiaEntry?.disposed).toBe(true);
    expect(mocks.hubEntries.has("all_equity")).toBe(false);
  });

  test("hub acquire returning null leaves the host in the indexing state without crashing", () => {
    mocks.acquireReturnsNull = true;
    const el = renderHost();

    expect(globalProps().index).toBeNull();
    expect(mocks.buildIndex).not.toHaveBeenCalled();
    expect(mocks.hubEntries.size).toBe(0);

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
  });

  test("themes fetch rejecting degrades to [] and the index still builds", async () => {
    mocks.fetchThemes.mockRejectedValue(new Error("themes down"));
    const el = renderHost();

    await waitFor(() => expect(mocks.buildIndex).toHaveBeenCalledTimes(1));
    expect(mocks.buildIndex.mock.calls[0][0].themes).toEqual([]);
    expect(el).toHaveAttribute("data-index-ids", "page:home,stock:BUILT:india,action:switch-universe-usa");
  });

  test("themes fetch throwing synchronously degrades to [] and the index still builds", async () => {
    mocks.fetchThemes.mockImplementation(() => {
      throw new Error("themes sync boom");
    });
    const el = renderHost();

    await waitFor(() => expect(mocks.buildIndex).toHaveBeenCalledTimes(1));
    expect(mocks.buildIndex.mock.calls[0][0].themes).toEqual([]);
    expect(el).toHaveAttribute("data-index-ids", "page:home,stock:BUILT:india,action:switch-universe-usa");
  });

  test("saveSpotlightCache throwing does not lose the built index", async () => {
    mocks.saveCache.mockImplementation(() => {
      throw new Error("quota");
    });
    const el = renderHost();

    await waitFor(() =>
      expect(el).toHaveAttribute(
        "data-index-ids",
        "page:home,stock:BUILT:india,action:switch-universe-usa",
      ),
    );
    expect(mocks.saveCache).toHaveBeenCalledTimes(1);
  });
});

describe("GlobalSpotlightHost edge cases: corrupt cache and recents storage", () => {
  test("cache load throwing at mount yields a null (indexing) index, then the hub build recovers it", async () => {
    mocks.cachedByUniverse.india = { universe: "india", builtAt: 5, items: [reliance] };
    mocks.loadCache.mockImplementation(() => {
      throw new SyntaxError("corrupt cache payload");
    });
    const el = renderHost();

    expect(globalProps().index).toBeNull();
    expect(el).toHaveAttribute("data-index-ids", "");
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    await waitFor(() =>
      expect(el).toHaveAttribute(
        "data-index-ids",
        "page:home,stock:BUILT:india,action:switch-universe-usa",
      ),
    );
  });

  test("cache load returning corrupt shapes yields a null index for every variant, with no crash", () => {
    const variants: unknown[] = [
      { universe: "india", builtAt: 1, items: null },
      { universe: "india", builtAt: 1, items: "junk" },
      { universe: "india", builtAt: 1 },
      "corrupt-string",
      42,
      null,
    ];
    for (const variant of variants) {
      mocks.loadCache.mockImplementation(() => variant as SpotlightIndex);
      renderHost();
      expect(globalProps().index, `variant=${JSON.stringify(variant)}`).toBeNull();
      cleanup();
      mocks.globalProps = null;
    }
  });

  test("pushRecent throwing still opens the dock, closes, and falls back to the stored recents", () => {
    mocks.recentsByUniverse.india = [financeSector];
    const el = renderHost();
    expect(el).toHaveAttribute("data-recents-ids", financeSector.id);

    mocks.pushRecent.mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    pressHotkey();
    expect(() => globalProps().onOpenSymbol(reliance)).not.toThrow();

    expect(mocks.dockOpen).toHaveBeenCalledWith("RELIANCE", "chart", "NSE");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(el).toHaveAttribute("data-open", "false");
    expect(el).toHaveAttribute("data-recents-ids", financeSector.id);
  });

  test("loadRecents throwing at mount yields empty recents and does not block opening a symbol", () => {
    mocks.loadRecents.mockImplementation(() => {
      throw new Error("storage denied");
    });
    const el = renderHost();
    expect(el).toHaveAttribute("data-recents-ids", "");

    pressHotkey();
    expect(() => globalProps().onOpenSymbol(reliance)).not.toThrow();

    expect(mocks.dockOpen).toHaveBeenCalledWith("RELIANCE", "chart", "NSE");
    expect(el).toHaveAttribute("data-recents-ids", reliance.id);
    expect(el).toHaveAttribute("data-open", "false");
  });
});

describe("GlobalSpotlightHost edge cases: handlers", () => {
  test("onOpenSymbol with a missing or blank symbol makes no dock call but still closes", () => {
    const el = renderHost();
    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");

    globalProps().onOpenSymbol({
      id: "stock:NOPE",
      kind: "stock",
      title: "No Symbol",
      keywords: "nope",
    });
    expect(mocks.dockOpen).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(el).toHaveAttribute("data-open", "false");

    pressHotkey();
    expect(el).toHaveAttribute("data-open", "true");
    globalProps().onOpenSymbol({
      id: "stock:BLANK",
      kind: "stock",
      title: "Blank Symbol",
      symbol: "   ",
      keywords: "blank",
    });
    expect(mocks.dockOpen).not.toHaveBeenCalled();
    expect(el).toHaveAttribute("data-open", "false");
  });

  test("unknown action ids without an item keep the universe, close, and touch nothing else", () => {
    const el = renderHost();
    pressHotkey();

    globalProps().onAction("bogus-action", undefined);
    expect(el).toHaveAttribute("data-universe", "india");
    expect(el).toHaveAttribute("data-open", "false");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.dockOpen).not.toHaveBeenCalled();
    expect(mocks.acquire).not.toHaveBeenCalledWith("us");
    expect(mocks.pushRecent).not.toHaveBeenCalled();

    pressHotkey();
    globalProps().onAction("", undefined);
    expect(el).toHaveAttribute("data-universe", "india");
    expect(el).toHaveAttribute("data-open", "false");
    expect(mocks.pushRecent).not.toHaveBeenCalled();
  });
});

describe("pending spotlight patch edge cases", () => {
  test("malformed stored variants all read as null, are cleared, and a second take stays null", () => {
    const raws = [
      "{not json",
      "",
      "null",
      "[]",
      "42",
      '"RELIANCE"',
      "{}",
      JSON.stringify({ type: "symbol" }),
      JSON.stringify({ type: "symbol", symbol: "   " }),
      JSON.stringify({ type: "symbol", symbol: 123 }),
      JSON.stringify({ type: "sectors", sectors: [] }),
      JSON.stringify({ type: "sectors", sectors: [123, "", null] }),
      JSON.stringify({ type: "themes", themes: "Finance" }),
      JSON.stringify({ type: "themes", themes: [false] }),
      JSON.stringify({ type: "index", indexId: "   " }),
      JSON.stringify({ type: "index", indexId: 7 }),
      JSON.stringify({ type: "unknown", symbol: "RELIANCE" }),
    ];
    for (const raw of raws) {
      sessionStorage.setItem(SPOTLIGHT_PENDING_PATCH_KEY, raw);
      expect(takePendingSpotlightPatch(), `raw=${raw}`).toBeNull();
      expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY), `raw=${raw}`).toBeNull();
      expect(takePendingSpotlightPatch(), `raw=${raw}`).toBeNull();
    }
  });

  test("stored patches are cleaned on the way in: trimmed strings, junk entries dropped, blank exchange omitted", () => {
    storePendingSpotlightPatch({ type: "symbol", symbol: "  RELIANCE  ", exchange: "   " });
    expect(takePendingSpotlightPatch()).toEqual({ type: "symbol", symbol: "RELIANCE" });

    storePendingSpotlightPatch({
      type: "sectors",
      sectors: [" Finance ", 123 as unknown as string, "", "Energy"],
    });
    expect(takePendingSpotlightPatch()).toEqual({ type: "sectors", sectors: ["Finance", "Energy"] });

    storePendingSpotlightPatch({
      type: "themes",
      themes: [" Defence ", null as unknown as string],
    });
    expect(takePendingSpotlightPatch()).toEqual({ type: "themes", themes: ["Defence"] });

    storePendingSpotlightPatch({ type: "index", indexId: "  nifty50  " });
    expect(takePendingSpotlightPatch()).toEqual({ type: "index", indexId: "nifty50" });
  });

  test("store(null) and store(invalid) clear any stored patch; a taken patch cannot be taken twice", () => {
    storePendingSpotlightPatch({ type: "index", indexId: "nifty50" });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).not.toBeNull();

    storePendingSpotlightPatch(null);
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
    expect(takePendingSpotlightPatch()).toBeNull();

    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"] });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).not.toBeNull();
    storePendingSpotlightPatch({ type: "sectors", sectors: [] });
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();

    storePendingSpotlightPatch({ type: "themes", themes: ["Defence"] });
    expect(takePendingSpotlightPatch()).toEqual({ type: "themes", themes: ["Defence"] });
    expect(takePendingSpotlightPatch()).toBeNull();
    expect(takePendingSpotlightPatch()).toBeNull();
  });

  // G02 flip: previously this pin asserted the india patch was taken
  // verbatim under usa. The store-time stamp now travels with the patch and
  // a usa take drops it cross-universe.
  test("a patch stored under india keeps its india stamp across a host switch to usa and is dropped on a usa take", () => {
    const el = renderHost();
    pressHotkey();
    globalProps().onMarketItem?.(financeSector);
    expect(JSON.parse(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY) ?? "null")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "india",
    });

    globalProps().onAction("switch-universe-usa", switchUsaAction);
    expect(el).toHaveAttribute("data-universe", "usa");

    expect(takePendingSpotlightPatch("usa")).toBeNull();
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
    expect(takePendingSpotlightPatch()).toBeNull();
  });

  test("store stamps an explicit universe, a carried stamp survives without one, and a same-universe take returns the stamp", () => {
    storePendingSpotlightPatch({ type: "sectors", sectors: ["Finance"] }, "usa");
    expect(takePendingSpotlightPatch("usa")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "usa",
    });

    storePendingSpotlightPatch({ type: "index", indexId: "sp500", universe: "usa" });
    expect(takePendingSpotlightPatch()).toEqual({
      type: "index",
      indexId: "sp500",
      universe: "usa",
    });

    sessionStorage.setItem(
      SPOTLIGHT_PENDING_PATCH_KEY,
      JSON.stringify({ type: "sectors", sectors: ["Finance"], universe: "india" }),
    );
    expect(takePendingSpotlightPatch("india")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
      universe: "india",
    });
  });

  test("legacy unstamped and invalid-stamp patches read through any universe take", () => {
    sessionStorage.setItem(
      SPOTLIGHT_PENDING_PATCH_KEY,
      JSON.stringify({ type: "sectors", sectors: ["Finance"] }),
    );
    expect(takePendingSpotlightPatch("usa")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
    });

    sessionStorage.setItem(
      SPOTLIGHT_PENDING_PATCH_KEY,
      JSON.stringify({ type: "sectors", sectors: ["Finance"], universe: "moon" }),
    );
    expect(takePendingSpotlightPatch("usa")).toEqual({
      type: "sectors",
      sectors: ["Finance"],
    });
  });

  test("a usa host stamps delegation with usa: the opener receives (item, usa) and no patch is stored when handled", () => {
    const opener = vi.fn((_item?: SpotlightItem, _universe?: "india" | "usa") => true);
    setMarketOpener(opener);
    renderHost({ initialUniverse: "usa" });

    globalProps().onMarketItem?.(financeSector);

    expect(opener).toHaveBeenCalledWith(financeSector, "usa");
    expect(sessionStorage.getItem(SPOTLIGHT_PENDING_PATCH_KEY)).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
