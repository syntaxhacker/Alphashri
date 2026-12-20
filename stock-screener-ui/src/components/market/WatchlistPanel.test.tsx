// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { renderWithProviders } from "../../test-utils/renderWithProviders";
import type { MarketRow, MarketUniverse } from "../../types/marketScreener";
import type {
  WatchlistAlert,
  WatchlistItem,
  WatchlistState,
  WatchlistStoreHandle,
} from "../../state/watchlistStore";
import type {
  NotifierEvent,
  NotifierEventsParams,
  NotifierEventsResponse,
} from "../../api/notifier";
import {
  WatchlistPanel,
  WATCHLIST_UI_STORAGE_KEY,
  alertRuleDraftToStoreDraft,
  watchEventRuleId,
  watchTriggeredSymbol,
  watchlistRuleToDialogDraft,
} from "./WatchlistPanel";

const searchSymbols = vi.fn();
vi.mock("@/api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));

const hookCtl = vi.hoisted(() => ({ handle: null as unknown as WatchlistStoreHandle }));
vi.mock("../../state/watchlistStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/watchlistStore")>();
  return { ...actual, useWatchlistStore: () => hookCtl.handle };
});

const notifierCtl = vi.hoisted(() => ({ events: [] as NotifierEvent[] }));
vi.mock("../../state/notifierStore", () => ({
  useNotifierStore: () => ({ store: { events: notifierCtl.events } }),
}));

const notifierEventsFetchCtl = vi.hoisted(() => ({
  fetchNotifierEvents: vi.fn(
    async (_params: NotifierEventsParams, _signal?: AbortSignal): Promise<NotifierEventsResponse> => ({
      events: [],
      unread_count: 0,
      next_cursor: null,
    }),
  ),
}));
vi.mock("../../api/notifier", () => ({
  fetchNotifierEvents: (params: NotifierEventsParams, signal?: AbortSignal) =>
    notifierEventsFetchCtl.fetchNotifierEvents(params, signal),
}));

const hubCtl = vi.hoisted(() => ({
  rows: { all_equity: [] as MarketRow[], us: [] as MarketRow[] },
  updateMode: null as string | null,
  asOf: null as string | null,
  acquire: vi.fn(),
  release: vi.fn(),
}));
vi.mock("../window/panels/marketSnapshotHub", () => ({
  acquireMarketSnapshot: (universe: MarketUniverse) => {
    hubCtl.acquire(universe);
    return {
      refs: 1,
      dispose: () => {},
      hook: {
        rows: () => hubCtl.rows[universe] ?? [],
        snapshot: () => null,
        total: () => (hubCtl.rows[universe] ?? []).length,
        updateMode: () => hubCtl.updateMode,
        asOf: () => hubCtl.asOf,
        isLoading: () => false,
        error: () => null,
        refresh: () => {},
        lastUpdated: () => null,
        stale: () => false,
        ageSec: () => null,
        warming: () => false,
      },
    };
  },
  releaseMarketSnapshot: (entry: unknown) => hubCtl.release(entry),
}));

// Default-dock path (no onOpenSymbol prop) spies here; `isUsMarket` stays real
// via the spread (same-dir sections suite precedent).
const dockCtl = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../common/symbolDockContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../common/symbolDockContext")>();
  return {
    ...actual,
    useSymbolDock: () => ({
      preview: vi.fn(),
      endPreview: vi.fn(),
      open: dockCtl.open,
      close: vi.fn(),
      pinned: false,
      setOutlet: vi.fn(),
      symbol: () => null,
      mode: () => "chart" as const,
    }),
  };
});

function makeRow(overrides: Partial<MarketRow>): MarketRow {
  return {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy",
    exchange: "NSE",
    close: 2431.55,
    change: 1.24,
    relativeVolume: 1.2,
    marketCapCr: 1600000,
    marketCapUsdB: null,
    currency: "INR",
    capTier: "mega",
    rsi: 62,
    adx: 28,
    sma20: 2398.1,
    sma50: 2350,
    sma200: 2200,
    perfW: 2.1,
    perf1m: 4.2,
    high52w: 2600,
    low52w: 2100,
    pos52w: 66,
    peRatio: 28,
    pbRatio: 2.4,
    dividendYield: 0.4,
    roe: 9,
    psRatio: 2.1,
    fcfYield: 0.02,
    revenue: 100000,
    netIncome: 18000,
    debtToEquity: 0.4,
    currentRatio: 1.3,
    grossMargin: 35,
    operatingMargin: 18,
    fno: true,
    etf: false,
    volume: 5000000,
    avgVolume: 4000000,
    gap: 0.3,
    atr: 45,
    high: 2450,
    low: 2400,
    valueTraded: 1200000000,
    to52wHighPct: -6.5,
    from52wLowPct: 15.8,
    rangeVsAtr: 11.1,
    ...overrides,
  };
}

function makeAlert(overrides: Partial<WatchlistAlert> = {}): WatchlistAlert {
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

function makeEvent(overrides: Partial<NotifierEvent> = {}): NotifierEvent {
  return {
    id: 1,
    uuid: null,
    event_type: "watch_price_cross",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: null,
    severity: "warning",
    title: "RELIANCE crossed above 2,500.00",
    body: null,
    payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-1" },
    payload_json: "",
    dedupe_key: null,
    user_id: 1,
    source_job_id: null,
    // Today-IST by construction (panel's today check uses the real clock);
    // a minute ago keeps the instant in the past at any time of day.
    occurred_at: new Date(Date.now() - 60_000).toISOString(),
    created_at: null,
    updated_at: null,
    read: false,
    read_at: null,
    ...overrides,
  };
}

function makeItem(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
  return {
    id: "item-reliance",
    symbol: "RELIANCE",
    market: "india",
    alerts: [],
    ...overrides,
  };
}

const DAY_MS = 86_400_000;

/** IST calendar date (`YYYY-MM-DD`) of an instant, for IST-boundary fixtures. */
function istDateKeyFor(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function makeHandle(stateOverrides: Partial<WatchlistState> = {}): WatchlistStoreHandle {
  const state: WatchlistState = {
    items: [],
    loading: false,
    error: null,
    saving: false,
    conflict: null,
    lastRevision: null,
    ...stateOverrides,
  };
  return {
    store: state,
    load: vi.fn(async () => state.items),
    addSymbol: vi.fn(async () => true),
    removeSymbol: vi.fn(async () => true),
    removeItems: vi.fn(async () => true),
    addRule: vi.fn(async () => true),
    addRuleOptimistic: vi.fn(async () => true),
    updateRule: vi.fn(async () => true),
    updateRuleOptimistic: vi.fn(async () => true),
    removeRule: vi.fn(async () => true),
    removeRules: vi.fn(async () => true),
    toggleRuleEnabled: vi.fn(async () => true),
    resolveConflictReload: vi.fn(async () => true),
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Real-store behaviour (optimistic item replacement) needs a reactive
// state object; the default plain-object mock never re-renders mutations.
// serverGate stands in for the queued PUT: the facet resolves at apply,
// and a later `false` rolls back + sets the store error like the real queue.
function makeReactiveHandle(
  initialItems: WatchlistItem[],
  ctl: { serverGate: ReturnType<typeof makeDeferred<boolean>> | null } = { serverGate: null },
): WatchlistStoreHandle {
  return createRoot(() => {
    const [state, setState] = createStore<WatchlistState>({
      items: initialItems,
      loading: false,
      error: null,
      saving: false,
      conflict: null,
      lastRevision: null,
    });
    const handle = makeHandle();
    handle.store = state;
    handle.removeRule = vi.fn(
      async (itemId: string, rule: Parameters<WatchlistStoreHandle["removeRule"]>[1]) => {
        const ruleId = typeof rule === "string" ? rule : rule.id;
        const next = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
        for (const item of next) {
          if (item.id === itemId) {
            item.alerts = (item.alerts ?? []).filter((alert) => alert.id !== ruleId);
          }
        }
        setState("items", next);
        return true;
      },
    );
    handle.removeRules = vi.fn(async (itemId: string, ruleIds: string[]) => {
      const ids = new Set(ruleIds);
      const next = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
      for (const item of next) {
        if (item.id === itemId) {
          item.alerts = (item.alerts ?? []).filter((alert) => !ids.has(alert.id));
        }
      }
      setState("items", next);
      return true;
    });
    handle.removeSymbol = vi.fn(async (id: string) => {
      const next = (JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[]).filter(
        (item) => item.id !== id,
      );
      setState("items", next);
      return true;
    });
    handle.removeItems = vi.fn(async (ids: string[]) => {
      const remove = new Set(ids);
      const next = (JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[]).filter(
        (item) => !remove.has(item.id),
      );
      setState("items", next);
      return true;
    });
    handle.addRuleOptimistic = vi.fn(
      (itemId: string, draft: Parameters<WatchlistStoreHandle["addRuleOptimistic"]>[1]) => {
        const before = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
        const next = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
        const item = next.find((candidate) => candidate.id === itemId);
        if (!item) return Promise.resolve(false);
        item.alerts = [
          ...(item.alerts ?? []),
          {
            id: draft.id ?? "rule-optimistic",
            kind: draft.kind,
            enabled: draft.enabled ?? true,
            cooldown_sec: draft.cooldown_sec ?? null,
            severity_floor: draft.severity_floor ?? null,
            telegram: draft.telegram ?? false,
            params: { ...draft.params },
          } as unknown as WatchlistAlert,
        ];
        setState("items", next);
        if (ctl.serverGate) {
          const gate = ctl.serverGate;
          void gate.promise.then((saved) => {
            if (!saved) {
              setState("items", before);
              setState("error", "save exploded");
            }
          });
        }
        return Promise.resolve(true);
      },
    );
    handle.updateRuleOptimistic = vi.fn(
      (
        itemId: string,
        rule: Parameters<WatchlistStoreHandle["updateRuleOptimistic"]>[1],
        patch: Parameters<WatchlistStoreHandle["updateRuleOptimistic"]>[2],
      ) => {
        const ruleId = typeof rule === "string" ? rule : rule.id;
        const next = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
        const item = next.find((candidate) => candidate.id === itemId);
        const target = item?.alerts.find((alert) => alert.id === ruleId);
        if (!item || !target) return Promise.resolve(false);
        Object.assign(target, { ...patch, params: { ...target.params, ...patch.params } });
        setState("items", next);
        return Promise.resolve(true);
      },
    );
    handle.toggleRuleEnabled = vi.fn(
      (
        itemId: string,
        rule: Parameters<WatchlistStoreHandle["toggleRuleEnabled"]>[1],
        enabled?: boolean,
      ) => {
        const ruleId = typeof rule === "string" ? rule : rule.id;
        const next = JSON.parse(JSON.stringify(state.items ?? [])) as WatchlistItem[];
        const item = next.find((candidate) => candidate.id === itemId);
        const target = item?.alerts.find((alert) => alert.id === ruleId);
        if (!item || !target) return Promise.resolve(false);
        target.enabled = enabled ?? !target.enabled;
        setState("items", next);
        return Promise.resolve(true);
      },
    );
    return handle;
  });
}

function mount(ui: () => JSX.Element) {
  return renderWithProviders(ui);
}

beforeEach(() => {
  window.sessionStorage.clear();
  searchSymbols.mockReset();
  searchSymbols.mockResolvedValue([]);
  hubCtl.rows = { all_equity: [], us: [] };
  hubCtl.updateMode = null;
  hubCtl.asOf = null;
  hubCtl.acquire.mockClear();
  hubCtl.release.mockClear();
  hookCtl.handle = makeHandle();
  notifierCtl.events = [];
  notifierEventsFetchCtl.fetchNotifierEvents.mockReset();
  notifierEventsFetchCtl.fetchNotifierEvents.mockResolvedValue({
    events: [],
    unread_count: 0,
    next_cursor: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("WatchlistPanel", () => {
  it("renders items in insertion order with quotes, market tags and dock-open spy", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    hubCtl.rows.us = [
      makeRow({
        symbol: "AAPL",
        name: "Apple Inc",
        exchange: "NASDAQ",
        close: 231.4,
        change: -0.82,
        sma20: 228,
        currency: "USD",
        marketCapCr: null,
        marketCapUsdB: 3400,
      }),
    ];
    const reliance = makeItem({});
    const apple = makeItem({ id: "item-apple", symbol: "AAPL", market: "usa" });
    const handle = makeHandle({ items: [reliance, apple] });
    const onOpenSymbol = vi.fn();
    mount(() => <WatchlistPanel store={handle} onOpenSymbol={onOpenSymbol} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-row-AAPL")).toBeInTheDocument();
    // Insertion order preserved (no client sorting).
    const rows = screen.getAllByTestId(/^watchlist-row-/);
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "watchlist-row-RELIANCE",
      "watchlist-row-AAPL",
    ]);
    expect(screen.getByTestId("watchlist-market-RELIANCE")).toHaveTextContent("INDIA");
    expect(screen.getByTestId("watchlist-market-AAPL")).toHaveTextContent("USA");
    expect(screen.getByTestId("watchlist-price-RELIANCE")).toHaveTextContent("₹2,431.55");
    expect(screen.getByTestId("watchlist-price-AAPL")).toHaveTextContent("$231.40");
    expect(screen.getByTestId("watchlist-change-RELIANCE")).toHaveTextContent("+1.24%");
    expect(screen.getByTestId("watchlist-vs-sma20-RELIANCE")).toHaveTextContent("+1.39%");
    expect(screen.getByTestId("watchlist-52w-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-count")).toHaveTextContent("2 of 100 symbols");

    fireEvent.click(screen.getByTestId("watchlist-symbol-RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledWith(reliance);
  });

  it("renders a flat change as neutral instead of green", async () => {
    hubCtl.rows.all_equity = [makeRow({ change: 0 })];
    const handle = makeHandle({ items: [makeItem({})] });
    mount(() => <WatchlistPanel store={handle} />);

    const change = await screen.findByTestId("watchlist-change-RELIANCE");
    expect(change).toHaveTextContent("0.00%");
    expect(change.className).not.toContain("text-fin-positive");
    expect(change.className).not.toContain("text-fin-negative");
  });

  it("shows honest dashes when a symbol has no quote in the hub frame", async () => {
    const handle = makeHandle({
      items: [makeItem({ id: "item-delisted", symbol: "DELISTED" })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-DELISTED")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-dash-DELISTED-price")).toHaveTextContent("–");
    expect(screen.getByTestId("watchlist-dash-DELISTED-change")).toHaveTextContent("–");
    expect(screen.getByTestId("watchlist-dash-DELISTED-vs-sma20")).toHaveTextContent("–");
    expect(
      screen.getByRole("button", { name: "Remove DELISTED from watchlist" }),
    ).toBeInTheDocument();
  });

  it("adds an India symbol through the autocomplete select", async () => {
    searchSymbols.mockResolvedValue([{ symbol: "TCS", name: "Tata Consultancy" }]);
    const handle = makeHandle({ items: [] });
    mount(() => <WatchlistPanel store={handle} />);

    const input = screen.getByTestId("watchlist-add-symbol");
    await fireEvent.input(input, { target: { value: "TCS" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("TCS", 10), {
      timeout: 3000,
    });
    fireEvent.click(await screen.findByTestId("watchlist-add-symbol-option-TCS"));
    fireEvent.click(screen.getByTestId("watchlist-add-button"));

    await waitFor(() =>
      expect(handle.addSymbol).toHaveBeenCalledWith("TCS", "india"),
    );
  });

  it("blocks a duplicate symbol client-side without a store call", async () => {
    searchSymbols.mockResolvedValue([{ symbol: "TCS", name: "Tata Consultancy" }]);
    const handle = makeHandle({
      items: [makeItem({ id: "item-tcs", symbol: "TCS" })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    await fireEvent.input(screen.getByTestId("watchlist-add-symbol"), {
      target: { value: "TCS" },
    });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("TCS", 10), {
      timeout: 3000,
    });
    fireEvent.click(await screen.findByTestId("watchlist-add-symbol-option-TCS"));
    fireEvent.click(screen.getByTestId("watchlist-add-button"));

    expect(await screen.findByTestId("watchlist-add-message")).toHaveTextContent(
      "TCS already in your watchlist",
    );
    expect(handle.addSymbol).not.toHaveBeenCalled();
  });

  it("removes a symbol by id", async () => {
    const item = makeItem({});
    const handle = makeHandle({ items: [item] });
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove RELIANCE from watchlist" }),
    );
    expect(handle.removeSymbol).toHaveBeenCalledWith("item-reliance");
  });

  it("shows the alerts count chip and delegates manage when onManageAlerts is supplied", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeHandle({ items: [item] });
    const onManageAlerts = vi.fn();
    mount(() => <WatchlistPanel store={handle} onManageAlerts={onManageAlerts} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^2$/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage alerts for RELIANCE" }));
    expect(onManageAlerts).toHaveBeenCalledWith(item);
    expect(screen.queryByTestId("alert-rule-dialog")).not.toBeInTheDocument();
  });

  it("opens the W9 AlertRuleDialog when no host handler is supplied and saves via addRuleOptimistic", async () => {
    const item = makeItem({});
    const handle = makeHandle({ items: [item] });
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Manage alerts for RELIANCE" }),
    );
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    fireEvent.input(screen.getByTestId("alert-rule-threshold-input"), {
      target: { value: "2500" },
    });
    fireEvent.click(screen.getByTestId("alert-rule-save"));

    await waitFor(() => expect(handle.addRuleOptimistic).toHaveBeenCalled());
    expect(handle.addRuleOptimistic).toHaveBeenCalledWith(
      "item-reliance",
      expect.objectContaining({
        kind: "price_above",
        params: { threshold: 2500 },
      }),
    );
    expect(handle.addRule).not.toHaveBeenCalled();
  });

  it("renders the empty state copy", async () => {
    const handle = makeHandle({ items: [] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-empty")).toHaveTextContent(
      "No symbols yet — add one above",
    );
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("renders loading skeletons without empty copy", async () => {
    const handle = makeHandle({ loading: true });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-loading")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading watchlist…");
    expect(screen.queryByTestId("watchlist-empty")).not.toBeInTheDocument();
  });

  it("renders the load error with retry calling load (never empty copy)", async () => {
    const handle = makeHandle({ error: "Feed down" });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-error")).toHaveTextContent("Watchlist unavailable");
    expect(screen.queryByTestId("watchlist-empty")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-error-retry"));
    await waitFor(() => expect(handle.load).toHaveBeenCalled());
  });

  it("shows the 409 conflict banner and Reload resolves it", async () => {
    const item = makeItem({});
    const handle = makeHandle({
      items: [item],
      conflict: { serverItems: [item], serverRevision: "rev-2", draftItems: [item] },
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-conflict")).toHaveTextContent(
      "Watchlist changed in another tab.",
    );
    fireEvent.click(screen.getByTestId("watchlist-conflict-reload"));
    await waitFor(() => expect(handle.resolveConflictReload).toHaveBeenCalled());
  });

  it("shows the Delayed chip when the hub feed mode is delayed", async () => {
    hubCtl.updateMode = "delayed_streaming_900";
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({ items: [makeItem({})] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-delayed")).toHaveTextContent("Delayed");
  });

  it("USA picker is a combobox whose arrow keys move the active option", async () => {
    hubCtl.rows.us = [
      makeRow({ symbol: "APP", name: "AppLovin Corp", exchange: "NASDAQ", currency: "USD" }),
      makeRow({ symbol: "APLE", name: "Apple Hospitality", exchange: "NYSE", currency: "USD" }),
    ];
    const handle = makeHandle({ items: [] });
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(screen.getByText("USA"));
    const input = screen.getByTestId("watchlist-add-symbol");
    await fireEvent.input(input, { target: { value: "AP" } });

    const list = await screen.findByTestId("watchlist-add-symbol-list");
    expect(input).toHaveAttribute("role", "combobox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", list.id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", "watchlist-add-symbol-option-0");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", "watchlist-add-symbol-option-1");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("watchlist-add-symbol-list")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-add-button"));
    await waitFor(() => expect(handle.addSymbol).toHaveBeenCalledWith("APLE", "usa"));
  });

  it("adds a USA symbol via hub-row search after switching the segmented toggle", async () => {
    hubCtl.rows.us = [
      makeRow({
        symbol: "APP",
        name: "AppLovin Corp",
        exchange: "NASDAQ",
        close: 320.5,
        currency: "USD",
        marketCapCr: null,
        marketCapUsdB: 110,
      }),
    ];
    const handle = makeHandle({ items: [] });
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(screen.getByText("USA"));
    await waitFor(() => expect(hubCtl.acquire).toHaveBeenCalledWith("us"));
    const input = screen.getByTestId("watchlist-add-symbol");
    await fireEvent.input(input, { target: { value: "APP" } });
    fireEvent.click(await screen.findByTestId("watchlist-add-symbol-option-APP"));
    fireEvent.click(screen.getByTestId("watchlist-add-button"));

    await waitFor(() =>
      expect(handle.addSymbol).toHaveBeenCalledWith("APP", "usa"),
    );
  });

  it("falls back to the useWatchlistStore hook handle when no store prop is passed", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    hookCtl.handle = makeHandle({ items: [makeItem({})] });
    mount(() => <WatchlistPanel />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
  });

  it("opens the default dock chart when no onOpenSymbol is supplied (india and usa)", async () => {
    dockCtl.open.mockClear();
    const reliance = makeItem({});
    const apple = makeItem({ id: "item-apple", symbol: "AAPL", market: "usa" });
    const handle = makeHandle({ items: [reliance, apple] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-symbol-RELIANCE"));
    expect(dockCtl.open).toHaveBeenCalledWith("RELIANCE", "chart", "india");

    fireEvent.click(screen.getByTestId("watchlist-symbol-AAPL"));
    expect(dockCtl.open).toHaveBeenCalledWith("AAPL", "chart", "usa");
  });

  it("keeps the alert dialog open with draft and error when the optimistic apply is a no-op", async () => {
    const item = makeItem({});
    const handle = makeHandle({ items: [item] });
    vi.mocked(handle.addRuleOptimistic).mockResolvedValue(false);
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Manage alerts for RELIANCE" }),
    );
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    fireEvent.input(screen.getByTestId("alert-rule-threshold-input"), {
      target: { value: "2500" },
    });
    fireEvent.click(screen.getByTestId("alert-rule-save"));

    expect(await screen.findByTestId("alert-rule-save-error")).toHaveTextContent(
      "Could not save the alert.",
    );
    expect(handle.addRuleOptimistic).toHaveBeenCalledWith(
      "item-reliance",
      expect.objectContaining({
        kind: "price_above",
        params: { threshold: 2500 },
      }),
    );
    // Dialog stays open and the entered draft is retained for correction.
    expect(screen.getByTestId("alert-rule-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("alert-rule-threshold-input")).toHaveValue(2500);
  });

  it("deletes one alert rule behind an inline two-step confirm and decrements the count", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^2$/,
    );
    const deleteButton = screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-1");
    expect(deleteButton).toHaveAttribute("aria-label", "Delete alert for RELIANCE");

    // First click only arms the confirm — no store call yet.
    fireEvent.click(deleteButton);
    const confirm = await screen.findByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-1");
    expect(confirm).toHaveTextContent("Delete?");
    expect(handle.removeRule).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-1"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
        /^1$/,
      ),
    );
    expect(screen.queryByTestId("watchlist-alert-edit-RELIANCE-rule-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-alert-delete-RELIANCE-rule-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alert-edit-RELIANCE-rule-2")).toBeInTheDocument();
  });

  it("cancelling the delete confirm keeps the rule and makes no store call", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^2$/,
    );
    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-2"));
    fireEvent.click(
      await screen.findByTestId("watchlist-alert-delete-cancel-RELIANCE-rule-2"),
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-2"),
      ).not.toBeInTheDocument(),
    );
    expect(handle.removeRule).not.toHaveBeenCalled();
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^2$/);
    expect(screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-2")).toBeInTheDocument();
  });

  it("deletes a disabled rule (edit opens the dialog seeded disabled; delete stays available)", async () => {
    const item = makeItem({
      alerts: [makeAlert({ id: "rule-disabled", enabled: false })],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^1$/,
    );
    const editButton = screen.getByTestId("watchlist-alert-edit-RELIANCE-rule-disabled");
    expect(editButton).not.toBeDisabled();

    // Editing a disabled rule seeds the dialog with Enabled unchecked.
    fireEvent.click(editButton);
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("alert-rule-enabled")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("alert-rule-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("alert-rule-dialog")).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-disabled"));
    fireEvent.click(
      await screen.findByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-disabled"),
    );

    await waitFor(() =>
      expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-disabled"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("watchlist-alert-edit-RELIANCE-rule-disabled")).not.toBeInTheDocument();
    // Symbol row remains with zero alerts.
    expect(screen.getByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
  });

  it("clears all alerts for a symbol behind a two-step confirm and keeps the symbol row", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^2$/,
    );
    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-alert-clear-all-RELIANCE"));
    const confirm = await screen.findByTestId("watchlist-alert-clear-all-confirm-RELIANCE");
    expect(confirm).toHaveTextContent("Clear all?");
    expect(handle.removeRules).not.toHaveBeenCalled();
    expect(handle.removeRule).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    await waitFor(() => expect(handle.removeRules).toHaveBeenCalledTimes(1));
    expect(handle.removeRules).toHaveBeenCalledWith("item-reliance", ["rule-1", "rule-2"]);
    expect(handle.removeRule).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-alert-clear-all-RELIANCE")).not.toBeInTheDocument();
  });

  it("surfaces the save-error surface when removeRule resolves false", async () => {
    const item = makeItem({ alerts: [makeAlert({ id: "rule-1" })] });
    const handle = makeHandle({ items: [item] });
    vi.mocked(handle.removeRule).mockResolvedValue(false);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^1$/,
    );
    fireEvent.click(screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-1"));
    fireEvent.click(
      await screen.findByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-1"),
    );

    expect(await screen.findByTestId("watchlist-save-error")).toHaveTextContent(
      "Could not delete the alert.",
    );
    expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-1");
    // Rule remains (the mock store did not mutate) and the armed confirm
    // stays available for a retry or cancel.
    expect(
      screen.getByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-1"),
    ).toBeInTheDocument();
  });

  it("clear-all issues a single bulk removeRules call with every rule id", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
        makeAlert({ id: "rule-3", kind: "price_crosses", params: { threshold: 1500 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^3$/,
    );
    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-alert-clear-all-RELIANCE"));
    fireEvent.click(
      await screen.findByTestId("watchlist-alert-clear-all-confirm-RELIANCE"),
    );

    await waitFor(() =>
      expect(handle.removeRules).toHaveBeenCalledWith("item-reliance", [
        "rule-1",
        "rule-2",
        "rule-3",
      ]),
    );
    expect(handle.removeRules).toHaveBeenCalledTimes(1);
    expect(handle.removeRule).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
  });

  it("surfaces the save-error banner when the bulk clear resolves false", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeHandle({ items: [item] });
    vi.mocked(handle.removeRules).mockResolvedValue(false);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      /^2$/,
    );
    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-alert-clear-all-RELIANCE"));
    fireEvent.click(
      await screen.findByTestId("watchlist-alert-clear-all-confirm-RELIANCE"),
    );

    expect(await screen.findByTestId("watchlist-save-error")).toHaveTextContent(
      "Could not delete all alerts.",
    );
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^2$/);
  });

  it("closes the alert dialog on optimistic apply while the PUT is still pending, with the rule visible", async () => {
    const ctl = {
      serverGate: null as ReturnType<typeof makeDeferred<boolean>> | null,
    };
    const handle = makeReactiveHandle([makeItem({ alerts: [] })], ctl);
    ctl.serverGate = makeDeferred<boolean>();
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Manage alerts for RELIANCE" }),
    );
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    fireEvent.input(screen.getByTestId("alert-rule-threshold-input"), {
      target: { value: "2500" },
    });
    fireEvent.click(screen.getByTestId("alert-rule-save"));
    await waitFor(() =>
      expect(screen.queryByTestId("alert-rule-dialog")).not.toBeInTheDocument(),
    );
    expect(handle.addRuleOptimistic).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^1$/);

    ctl.serverGate.resolve(true);
  });

  it("shows the save-error banner and rolls back the optimistic rule when the PUT fails after the dialog closed", async () => {
    const ctl = {
      serverGate: null as ReturnType<typeof makeDeferred<boolean>> | null,
    };
    const handle = makeReactiveHandle([makeItem({ alerts: [] })], ctl);
    ctl.serverGate = makeDeferred<boolean>();
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Manage alerts for RELIANCE" }),
    );
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    fireEvent.input(screen.getByTestId("alert-rule-threshold-input"), {
      target: { value: "2500" },
    });
    fireEvent.click(screen.getByTestId("alert-rule-save"));

    await waitFor(() =>
      expect(screen.queryByTestId("alert-rule-dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^1$/);

    ctl.serverGate.resolve(false);

    expect(await screen.findByTestId("watchlist-save-error")).toHaveTextContent("save exploded");
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("watchlist-alerts-count-RELIANCE")).not.toBeInTheDocument();
  });
});

describe("pct_move_1m dialog mapping", () => {
  it("seeds an explicit-threshold 1m rule into the dialog with the 300s effective cooldown", () => {
    const seed = watchlistRuleToDialogDraft(
      makeAlert({
        kind: "pct_move_1m",
        params: { threshold_pct: 0.8, direction: "any" },
      } as Partial<WatchlistAlert>),
    );
    expect(seed.excludedFromEdit).toBe(false);
    expect(seed.draft).toMatchObject({ kind: "pct_move_1m", threshold: 0.8, cooldown_sec: 300 });
  });

  it("excludes null-threshold (catalog-following) and directional 1m rules like other pct kinds", () => {
    const nullSeed = watchlistRuleToDialogDraft(
      makeAlert({
        kind: "pct_move_1m",
        params: { threshold_pct: null, direction: "any" },
      } as Partial<WatchlistAlert>),
    );
    expect(nullSeed.excludedFromEdit).toBe(true);
    expect(nullSeed.draft).toBeNull();

    const upSeed = watchlistRuleToDialogDraft(
      makeAlert({
        kind: "pct_move_1m",
        params: { threshold_pct: 0.5, direction: "up" },
      } as Partial<WatchlistAlert>),
    );
    expect(upSeed.excludedFromEdit).toBe(true);
    expect(upSeed.draft).toBeNull();
  });

  it("treats the 1m threshold bounds 0.1 and 50 as inclusive and rejects just outside them", () => {
    for (const threshold of [0.1, 50]) {
      const seed = watchlistRuleToDialogDraft(
        makeAlert({
          kind: "pct_move_1m",
          params: { threshold_pct: threshold, direction: "any" },
        } as Partial<WatchlistAlert>),
      );
      expect(seed.excludedFromEdit).toBe(false);
      expect(seed.draft).toMatchObject({ kind: "pct_move_1m", threshold });
    }
    for (const threshold of [0, 0.09, 50.1]) {
      const seed = watchlistRuleToDialogDraft(
        makeAlert({
          kind: "pct_move_1m",
          params: { threshold_pct: threshold, direction: "any" },
        } as Partial<WatchlistAlert>),
      );
      expect(seed.excludedFromEdit).toBe(true);
      expect(seed.draft).toBeNull();
      expect(seed.excludedReason).toContain("0.1–50%");
    }
  });

  it("maps a dialog pct_move_1m draft onto store params", () => {
    const draft = alertRuleDraftToStoreDraft({
      kind: "pct_move_1m",
      threshold: 0.5,
      enabled: true,
      cooldown_sec: 300,
      severity: "warning",
      telegram: false,
    });
    expect(draft).toMatchObject({
      kind: "pct_move_1m",
      params: { threshold_pct: 0.5 },
    });
  });
});

describe("alert rule enabled mapping", () => {
  it("seeds a disabled stored rule into the dialog with enabled:false (not excluded)", () => {
    const seed = watchlistRuleToDialogDraft(makeAlert({ enabled: false }));
    expect(seed.excludedFromEdit).toBe(false);
    expect(seed.draft).toMatchObject({ enabled: false });
  });

  it("maps a disabled dialog draft onto the store draft with enabled:false", () => {
    const draft = alertRuleDraftToStoreDraft({
      kind: "price_above",
      threshold: 2500,
      enabled: false,
      cooldown_sec: 300,
      severity: "warning",
      telegram: false,
    });
    expect(draft.enabled).toBe(false);
  });
});

describe("WatchlistPanel partial hub frame (V879)", () => {
  it("renders real quotes for hub-present symbols and dashes only for the missing one", async () => {
    hubCtl.rows.all_equity = [makeRow({ symbol: "RELIANCE" })];
    hubCtl.rows.us = [
      makeRow({
        symbol: "AAPL",
        name: "Apple Inc",
        exchange: "NASDAQ",
        close: 231.4,
        change: -0.82,
        currency: "USD",
        marketCapCr: null,
        marketCapUsdB: 3400,
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ id: "item-reliance", symbol: "RELIANCE" }),
        makeItem({ id: "item-tcs", symbol: "TCS" }),
        makeItem({ id: "item-apple", symbol: "AAPL", market: "usa" }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-price-RELIANCE")).toHaveTextContent("₹2,431.55");
    expect(screen.getByTestId("watchlist-price-AAPL")).toHaveTextContent("$231.40");
    expect(screen.queryByTestId("watchlist-dash-RELIANCE-price")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-dash-AAPL-price")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-dash-TCS-price")).toHaveTextContent("–");
    expect(screen.getByTestId("watchlist-dash-TCS-change")).toHaveTextContent("–");
    expect(screen.getByTestId("watchlist-dash-TCS-vs-sma20")).toHaveTextContent("–");
    expect(screen.getByTestId("watchlist-dash-TCS-week52")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-name-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-count")).toHaveTextContent("3 of 100 symbols");
  });
});

describe("WatchlistPanel alert proximity (V897)", () => {
  it("shows the closest rule bar and distance label under the alerts chip when a quote exists", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-1", params: { threshold: 2450 } })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alert-proximity-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alert-proximity-label-RELIANCE")).toHaveTextContent(
      "0.8% away",
    );
    const bar = screen.getByTestId("watchlist-alert-proximity-bar-RELIANCE");
    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.className).toContain("bg-fin-negative");
    expect(Number.parseFloat(fill.style.width)).toBeCloseTo(92.41, 1);
    expect(screen.getByTestId("watchlist-alert-proximity-RELIANCE")).toHaveAttribute(
      "title",
      expect.stringContaining("18.45"),
    );
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^1$/);
  });

  it("shows no proximity when the symbol has no quote, leaving the chip alone", async () => {
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-delisted",
          symbol: "DELISTED",
          alerts: [makeAlert({ id: "rule-1", params: { threshold: 2450 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-DELISTED")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alerts-count-DELISTED")).toHaveTextContent(/^1$/);
    expect(screen.queryByTestId("watchlist-alert-proximity-DELISTED")).not.toBeInTheDocument();
  });

  it("shows only the closest rule proximity plus a muted +N for the remaining rules", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({
      items: [
        makeItem({
          alerts: [
            makeAlert({ id: "rule-far", params: { threshold: 3000 } }),
            makeAlert({
              id: "rule-near",
              kind: "price_below",
              params: { threshold: 2400 },
            }),
          ],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    const proximity = await screen.findByTestId("watchlist-alert-proximity-RELIANCE");
    expect(screen.getAllByTestId(/watchlist-alert-proximity-label-/)).toHaveLength(1);
    expect(screen.getByTestId("watchlist-alert-proximity-label-RELIANCE")).toHaveTextContent(
      "1.3% away",
    );
    expect(proximity).toHaveTextContent("+1");
    expect(screen.getByTestId("watchlist-alert-proximity-more-RELIANCE")).toHaveAttribute(
      "title",
      expect.stringContaining("Price crosses above"),
    );
    expect(proximity).not.toHaveTextContent("23.4% away");
    const fill = screen.getByTestId("watchlist-alert-proximity-bar-RELIANCE")
      .firstElementChild as HTMLElement;
    expect(fill.className).toContain("bg-fin-warning");
  });

  it("sort toggle reorders rows closest-first with uncomputable rows last", async () => {
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-far", params: { threshold: 3000 } })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-close", params: { threshold: 4020 } })],
        }),
        makeItem({ id: "item-infy", symbol: "INFY", alerts: [makeAlert({ id: "rule-infy" })] }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-sort-mode")).toBeInTheDocument();
    expect(
      screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
    ).toEqual(["watchlist-row-RELIANCE", "watchlist-row-TCS", "watchlist-row-INFY"]);

    fireEvent.click(screen.getByText("Closest first"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-TCS", "watchlist-row-RELIANCE", "watchlist-row-INFY"]),
    );
  });
});

describe("WatchlistPanel alerts cell overflow guard (V897)", () => {
  it("keeps a long SMA200 label inside a fixed nowrap cell with a truncated shortened label", async () => {
    hubCtl.rows.all_equity = [makeRow({ symbol: "LONGITEM", sma200: 2400 })];
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-long",
          symbol: "LONGITEM",
          alerts: [
            makeAlert({
              id: "rule-sma200",
              kind: "sma_cross",
              params: { period: 200, timeframe: "1D", direction: "above" },
            }),
          ],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    const cell = await screen.findByTestId("watchlist-alerts-cell-LONGITEM");
    expect(cell.className).toContain("min-w-0");
    expect(cell.className).toContain("flex-nowrap");
    expect(cell.className).not.toContain("flex-col");
    expect(cell.className).not.toContain("flex-wrap");
    expect(cell.querySelector('[class*="basis-full"]')).toBeNull();
    expect(screen.queryByTestId("watchlist-alerts-extra-LONGITEM")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alerts-LONGITEM").className).toContain("shrink-0");
    expect(screen.getByTestId("watchlist-alert-edit-LONGITEM-rule-sma200").className).toContain(
      "shrink-0",
    );
    expect(screen.getByTestId("watchlist-alert-delete-LONGITEM-rule-sma200").className).toContain(
      "shrink-0",
    );
    const pill = screen.getByTestId("watchlist-alerts-count-LONGITEM");
    expect(pill).toHaveTextContent(/^1$/);
    expect(pill).toHaveAttribute("title", "Alerts · 1");
    const proximity = screen.getByTestId("watchlist-alert-proximity-LONGITEM");
    expect(proximity.className).toContain("flex-nowrap");
    expect(proximity.className).toContain("min-w-0");
    expect(proximity).not.toHaveTextContent("cross");
    expect(proximity).toHaveAttribute("title", expect.stringContaining("SMA200 cross"));
    const bar = screen.getByTestId("watchlist-alert-proximity-bar-LONGITEM");
    expect(bar.className).toContain("w-10");
    expect(bar.className).toContain("shrink-0");
    expect(bar.className).not.toContain("w-16");
    const label = screen.getByTestId("watchlist-alert-proximity-label-LONGITEM");
    expect(label).toHaveTextContent("1.3% SMA200");
    expect(label.className).toContain("truncate");
    expect(label.className).toContain("min-w-0");
  });

  it("shortens a past-trigger label to 'past' while the tooltip keeps the distance", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-past", params: { threshold: 2400 } })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    const label = await screen.findByTestId("watchlist-alert-proximity-label-RELIANCE");
    expect(label).toHaveTextContent("past");
    expect(label).not.toHaveTextContent("past trigger");
    const proximity = screen.getByTestId("watchlist-alert-proximity-RELIANCE");
    expect(proximity).toHaveAttribute("title", expect.stringContaining("past trigger"));
    expect(proximity).toHaveAttribute("title", expect.stringContaining("31.55"));
  });
});

describe("WatchlistPanel triggered filter (V897)", () => {
  it("matches watch price/SMA events and watch-stamped pct clones, never global spikes", () => {
    expect(watchTriggeredSymbol(makeEvent())).toEqual({ symbol: "RELIANCE", market: "india" });
    expect(
      watchTriggeredSymbol(
        makeEvent({
          id: 2,
          event_type: "watch_sma_cross",
          symbol: null,
          entity_id: "INFY",
          payload: { watch: true, watch_rule: { symbol: "INFY", market: "usa" } },
        }),
      ),
    ).toEqual({ symbol: "INFY", market: "usa" });
    expect(
      watchTriggeredSymbol(
        makeEvent({
          id: 3,
          event_type: "price_move_spike",
          symbol: "TCS",
          payload: { watch: true, symbol: "TCS", market: "india" },
        }),
      ),
    ).toEqual({ symbol: "TCS", market: "india" });
    expect(
      watchTriggeredSymbol(
        makeEvent({
          id: 4,
          event_type: "price_move_spike",
          symbol: "TCS",
          payload: { symbol: "TCS", market: "india" },
        }),
      ),
    ).toBeNull();
    expect(
      watchTriggeredSymbol(
        makeEvent({ id: 5, event_type: "price_surge", symbol: "TCS", payload: {} }),
      ),
    ).toBeNull();
    expect(
      watchTriggeredSymbol(makeEvent({ id: 6, symbol: null, entity_id: null, payload: { watch: true } })),
    ).toBeNull();
  });

  it("watchEventRuleId prefers payload.watch_rule_id, then alert_id, then watch_rule id fields", () => {
    expect(
      watchEventRuleId(
        makeEvent({
          payload: {
            watch_rule_id: " rule-a ",
            alert_id: "rule-b",
            watch_rule: { id: "rule-c", alert_id: "rule-d" },
          },
        }),
      ),
    ).toBe("rule-a");
    expect(watchEventRuleId(makeEvent({ payload: { alert_id: "rule-b", watch_rule: { id: "rule-c" } } }))).toBe(
      "rule-b",
    );
    expect(watchEventRuleId(makeEvent({ payload: { watch_rule: { id: "rule-c", alert_id: "rule-d" } } }))).toBe(
      "rule-c",
    );
    expect(watchEventRuleId(makeEvent({ payload: { watch_rule: { alert_id: "rule-d" } } }))).toBe("rule-d");
    // Blank ids fall through; id-less and non-string ids never yield a rule.
    expect(watchEventRuleId(makeEvent({ payload: { watch_rule_id: "  ", alert_id: " rule-b " } }))).toBe(
      "rule-b",
    );
    expect(watchEventRuleId(makeEvent({ payload: { watch: true, symbol: "RELIANCE" } }))).toBeNull();
    expect(watchEventRuleId(makeEvent({ payload: { watch_rule_id: 7 } }))).toBeNull();
  });

  it("Triggered today shows only items owning a rule triggered today, counts items, and All restores", async () => {
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
    ];
    notifierCtl.events = [
      makeEvent({
        id: 11,
        event_type: "price_move_spike",
        symbol: "RELIANCE",
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
      makeEvent({
        id: 12,
        event_type: "price_move_spike",
        symbol: "TCS",
        payload: { symbol: "TCS", market: "india" },
      }),
      makeEvent({
        id: 13,
        symbol: "INFY",
        entity_id: "INFY",
        payload: { watch: true, symbol: "INFY", market: "india", watch_rule_id: "rule-infy" },
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
        makeItem({ id: "item-infy", symbol: "INFY", alerts: [] }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-triggered-filter")).toBeInTheDocument();
    expect(screen.getByText("Triggered today (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today (1)"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-RELIANCE"]),
    );

    fireEvent.click(screen.getByText("All"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-RELIANCE", "watchlist-row-TCS", "watchlist-row-INFY"]),
    );
  });

  it("shows the triggered empty state when the filter is on and no item matches", async () => {
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("Triggered today")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));

    expect(await screen.findByTestId("watchlist-triggered-empty")).toHaveTextContent(
      "No triggered alerts yet",
    );
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-TCS")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("All"));

    await waitFor(() =>
      expect(screen.getByTestId("watchlist-row-RELIANCE")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("watchlist-triggered-empty")).not.toBeInTheDocument();
  });

  it("unions fetched watch_price_cross events when the store window is empty, refetching on switch", async () => {
    hubCtl.rows.all_equity = [
      makeRow({ symbol: "AAREYDRUGS", name: "Aarey Drugs", close: 900 }),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
    ];
    notifierEventsFetchCtl.fetchNotifierEvents.mockImplementation(async (params) =>
      params.type === "watch_price_cross"
        ? {
            events: [
              makeEvent({
                id: 21,
                symbol: "AAREYDRUGS",
                entity_id: "AAREYDRUGS",
                payload: {
                  watch: true,
                  symbol: "AAREYDRUGS",
                  market: "india",
                  watch_rule_id: "rule-aarey",
                },
              }),
            ],
            unread_count: 0,
            next_cursor: null,
          }
        : { events: [], unread_count: 0, next_cursor: null },
    );
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-aarey",
          symbol: "AAREYDRUGS",
          alerts: [makeAlert({ id: "rule-aarey", params: { threshold: 950 } })],
        }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-AAREYDRUGS")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Triggered today (1)")).toBeInTheDocument());
    const mountTypes = notifierEventsFetchCtl.fetchNotifierEvents.mock.calls.map(
      (call) => (call[0] as NotifierEventsParams).type,
    );
    expect(mountTypes).toEqual(
      expect.arrayContaining(["watch_price_cross", "watch_sma_cross", "price_move_spike"]),
    );
    expect(notifierEventsFetchCtl.fetchNotifierEvents).toHaveBeenCalledWith(
      expect.objectContaining({ type: "watch_price_cross", limit: 100 }),
      expect.any(AbortSignal),
    );
    const callsBeforeSwitch = notifierEventsFetchCtl.fetchNotifierEvents.mock.calls.length;

    fireEvent.click(screen.getByText("Triggered today (1)"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-AAREYDRUGS"]),
    );
    await waitFor(() =>
      expect(notifierEventsFetchCtl.fetchNotifierEvents.mock.calls.length).toBeGreaterThan(
        callsBeforeSwitch,
      ),
    );
  });

  it("matches a fetched USA watch event only to the item owning its rule", async () => {
    notifierEventsFetchCtl.fetchNotifierEvents.mockImplementation(async (params) =>
      params.type === "watch_sma_cross"
        ? {
            events: [
              makeEvent({
                id: 22,
                event_type: "watch_sma_cross",
                symbol: "AAPL",
                entity_id: "AAPL",
                payload: { watch: true, symbol: "AAPL", market: "usa", watch_rule_id: "rule-apple" },
              }),
            ],
            unread_count: 0,
            next_cursor: null,
          }
        : { events: [], unread_count: 0, next_cursor: null },
    );
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-apple",
          symbol: "AAPL",
          market: "usa",
          alerts: [makeAlert({ id: "rule-apple", params: { threshold: 250 } })],
        }),
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-AAPL")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Triggered today (1)")).toBeInTheDocument());

    fireEvent.click(screen.getByText("Triggered today (1)"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-AAPL"]),
    );
  });

  it("falls back to store-only triggered rules when the fetched pages fail", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 23,
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
    ];
    notifierEventsFetchCtl.fetchNotifierEvents.mockRejectedValue(new Error("down"));
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Triggered today (1)")).toBeInTheDocument());
    expect(screen.queryByTestId("watchlist-error")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today (1)"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-RELIANCE"]),
    );
    expect(screen.queryByTestId("watchlist-triggered-empty")).not.toBeInTheDocument();
  });

  it("does not badge a yesterday own-rule event (today-IST only)", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 41,
        occurred_at: new Date(Date.now() - DAY_MS).toISOString(),
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
    ];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("Triggered today")).toBeInTheDocument();
    expect(screen.queryByText("Triggered today (1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));
    expect(await screen.findByTestId("watchlist-triggered-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("does not badge when today's event names a deleted rule and a new rule replaced it", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 42,
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-deleted" },
      }),
    ];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-new" })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByText("Triggered today (1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));
    expect(await screen.findByTestId("watchlist-triggered-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("badges a today own-rule event even when it is already read", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 43,
        read: true,
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("Triggered today (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today (1)"));
    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-RELIANCE"]),
    );
  });

  it("does not badge when the only matching rule is disabled", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 44,
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
    ];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-reliance", enabled: false })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByText("Triggered today (1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));
    expect(await screen.findByTestId("watchlist-triggered-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("strictly drops a today watch event with no rule id (no symbol fallback)", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 45,
        payload: { watch: true, symbol: "RELIANCE", market: "india" },
      }),
    ];
    const handle = makeHandle({
      items: [makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] })],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByText("Triggered today (1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));
    expect(await screen.findByTestId("watchlist-triggered-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("USA: yesterday 23:59 IST boundary event does not badge (IST date governs)", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 46,
        event_type: "watch_sma_cross",
        symbol: "AAPL",
        entity_id: "AAPL",
        occurred_at: `${istDateKeyFor(new Date(Date.now() - DAY_MS))}T23:59:00+05:30`,
        payload: { watch: true, symbol: "AAPL", market: "usa", watch_rule_id: "rule-apple" },
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-apple",
          symbol: "AAPL",
          market: "usa",
          alerts: [makeAlert({ id: "rule-apple", params: { threshold: 250 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-AAPL")).toBeInTheDocument();
    expect(screen.queryByText("Triggered today (1)")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Triggered today"));
    expect(await screen.findByTestId("watchlist-triggered-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-row-AAPL")).not.toBeInTheDocument();
  });

  it("USA: today 00:01 IST boundary event badges (IST date, not the US date)", async () => {
    notifierCtl.events = [
      makeEvent({
        id: 47,
        event_type: "watch_sma_cross",
        symbol: "AAPL",
        entity_id: "AAPL",
        occurred_at: `${istDateKeyFor(new Date())}T00:01:00+05:30`,
        payload: { watch: true, symbol: "AAPL", market: "usa", watch_rule_id: "rule-apple" },
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({
          id: "item-apple",
          symbol: "AAPL",
          market: "usa",
          alerts: [makeAlert({ id: "rule-apple", params: { threshold: 250 } })],
        }),
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-AAPL")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Triggered today (1)")).toBeInTheDocument());

    fireEvent.click(screen.getByText("Triggered today (1)"));
    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-AAPL"]),
    );
  });
});

describe("WatchlistPanel table scroll chain (V897)", () => {
  it("wraps the table in a flex column scroll chain with the internal scrollport present", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({ items: [makeItem({})] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    const root = screen.getByTestId("watchlist-panel");
    expect(root.className).toContain("flex-col");
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("flex-1");
    const scroll = screen.getByTestId("watchlist-table-scroll");
    expect(scroll.className).toContain("flex");
    expect(scroll.className).toContain("flex-col");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.className).toContain("flex-1");
    expect(scroll.className).toContain("overflow-hidden");
    expect(scroll.querySelector(".paper-tanstack-scroll")).not.toBeNull();
  });
});

describe("WatchlistPanel canonical symbol cell + density (V897)", () => {
  it("opens the chart from the row body and symbol text, but not from checkbox or copy", async () => {
    const writeText = stubClipboard();
    hubCtl.rows.all_equity = [makeRow({})];
    const item = makeItem({});
    const handle = makeHandle({ items: [item] });
    const onOpenSymbol = vi.fn();
    mount(() => <WatchlistPanel store={handle} onOpenSymbol={onOpenSymbol} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watchlist-price-RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledTimes(1);
    expect(onOpenSymbol).toHaveBeenCalledWith(item);

    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("watchlist-select-RELIANCE")).toBeChecked();

    fireEvent.click(screen.getByTestId("symbol-copy-RELIANCE"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("watchlist-symbol-RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledTimes(2);
  });

  it("renders the screener symbol cell: avatar logo, copy without side effects, chart and options affordances", async () => {
    const writeText = stubClipboard();
    dockCtl.open.mockClear();
    hubCtl.rows.all_equity = [makeRow({ logoid: "reliance" })];
    const item = makeItem({});
    const handle = makeHandle({ items: [item] });
    const onOpenSymbol = vi.fn();
    mount(() => <WatchlistPanel store={handle} onOpenSymbol={onOpenSymbol} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    const avatar = screen.getByTestId("symbol-avatar");
    expect(avatar).toHaveAttribute("data-symbol", "RELIANCE");
    expect(avatar.querySelector("img")).toHaveAttribute("src", "/api/logos/reliance.svg?v=2");
    expect(screen.getByTestId("watchlist-symbol-RELIANCE")).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("watchlist-fno-RELIANCE")).toHaveTextContent("F&O");

    fireEvent.click(screen.getByTestId("symbol-copy-RELIANCE"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("RELIANCE"));
    expect(screen.getByTestId("watchlist-select-RELIANCE")).not.toBeChecked();
    expect(onOpenSymbol).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("watchlist-chart-RELIANCE"));
    expect(onOpenSymbol).toHaveBeenCalledWith(item);

    fireEvent.click(screen.getByTestId("symbol-options-RELIANCE"));
    expect(dockCtl.open).toHaveBeenCalledWith("RELIANCE", "options");
  });

  it("aligns headers and numeric cells per the table checklist", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({ items: [makeItem({ alerts: [makeAlert({ id: "rule-1" })] })] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    const alignOf = (id: string) =>
      document.getElementById(`paper-tanstack-header-${id}`)?.style.textAlign;
    expect(alignOf("__bulk_select")).toBe("center");
    expect(alignOf("symbol")).toBe("left");
    expect(alignOf("price")).toBe("right");
    expect(alignOf("change")).toBe("right");
    expect(alignOf("vs_sma20")).toBe("right");
    expect(alignOf("week52")).toBe("center");
    expect(alignOf("alerts")).toBe("center");
    expect(alignOf("actions")).toBe("center");
    expect(screen.getByTestId("watchlist-price-RELIANCE").className).toContain("tabular-nums");
    expect(screen.getByTestId("watchlist-change-RELIANCE").className).toContain("tabular-nums");
    const label = screen.getByTestId("watchlist-alert-proximity-label-RELIANCE");
    expect(label.className).toContain("tabular-nums");
  });

  it("keeps extra-rule edit/delete reachable in the alerts popover on the count pill", async () => {
    const handle = makeReactiveHandle([
      makeItem({
        alerts: [
          makeAlert({ id: "rule-1" }),
          makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
        ],
      }),
    ]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^2$/);
    expect(screen.queryByTestId("watchlist-alert-edit-RELIANCE-rule-2")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alert-edit-RELIANCE-rule-1")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));

    expect(await screen.findByTestId("watchlist-alerts-popover-RELIANCE")).toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Show all alerts for RELIANCE" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("watchlist-alerts-popover-RELIANCE")).toHaveAttribute("role", "dialog");
    expect(screen.getByTestId("watchlist-alert-edit-RELIANCE-rule-2")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-alert-edit-RELIANCE-rule-1")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watchlist-alert-delete-RELIANCE-rule-2"));
    fireEvent.click(await screen.findByTestId("watchlist-alert-delete-confirm-RELIANCE-rule-2"));

    await waitFor(() => expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-2"));
    await waitFor(() =>
      expect(screen.queryByTestId("watchlist-alert-edit-RELIANCE-rule-2")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^1$/);
  });

  it("toggles an extra rule from the alerts popover without opening the row or dialog", async () => {
    dockCtl.open.mockClear();
    const handle = makeReactiveHandle([
      makeItem({
        alerts: [
          makeAlert({ id: "rule-1" }),
          makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
        ],
      }),
    ]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(/^2$/);
    fireEvent.click(screen.getByTestId("watchlist-alerts-count-RELIANCE"));
    expect(await screen.findByTestId("watchlist-alerts-popover-RELIANCE")).toBeInTheDocument();

    const toggle = screen.getByTestId("watchlist-rule-enabled-rule-2") as HTMLInputElement;
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAttribute("aria-label", "Disable price_below alert for RELIANCE");

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(handle.toggleRuleEnabled).toHaveBeenCalledWith("item-reliance", "rule-2", false),
    );
    await waitFor(() => {
      const rerendered = screen.getByTestId("watchlist-rule-enabled-rule-2") as HTMLInputElement;
      expect(rerendered).not.toBeChecked();
      expect(rerendered).toHaveAttribute("aria-label", "Enable price_below alert for RELIANCE");
    });
    // The toggle click must not activate the row or open the dialog.
    expect(dockCtl.open).not.toHaveBeenCalled();
    expect(screen.queryByTestId("alert-rule-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-alerts-popover-RELIANCE")).toBeInTheDocument();
  });

  it("saves enabled:false via updateRuleOptimistic when Enabled is unchecked in the edit dialog", async () => {
    const handle = makeReactiveHandle([makeItem({ alerts: [makeAlert({ id: "rule-1" })] })]);
    mount(() => <WatchlistPanel store={handle} />);

    fireEvent.click(
      await screen.findByTestId("watchlist-alert-edit-RELIANCE-rule-1"),
    );
    expect(await screen.findByTestId("alert-rule-dialog")).toBeInTheDocument();
    const enabled = screen.getByTestId("alert-rule-enabled") as HTMLInputElement;
    expect(enabled).toBeChecked();

    fireEvent.click(enabled);
    await waitFor(() => expect(enabled).not.toBeChecked());
    fireEvent.click(screen.getByTestId("alert-rule-save"));

    await waitFor(() =>
      expect(handle.updateRuleOptimistic).toHaveBeenCalledWith(
        "item-reliance",
        "rule-1",
        expect.objectContaining({ enabled: false }),
      ),
    );
  });
});

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

describe("WatchlistPanel bulk selection (V897)", () => {
  it("shows the bulk bar with the selected count and clears the selection from the bar", async () => {
    const handle = makeHandle({
      items: [
        makeItem({}),
        makeItem({ id: "item-tcs", symbol: "TCS", alerts: [makeAlert({ id: "rule-tcs" })] }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("watchlist-bulk-bar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected");

    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("2 selected");

    fireEvent.click(screen.getByTestId("watchlist-bulk-clear"));
    expect(screen.queryByTestId("watchlist-bulk-bar")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-select-RELIANCE")).not.toBeChecked();
    expect(screen.getByTestId("watchlist-select-TCS")).not.toBeChecked();
  });

  it("select-all toggles visible rows and reports the indeterminate state", async () => {
    const handle = makeHandle({
      items: [
        makeItem({}),
        makeItem({ id: "item-tcs", symbol: "TCS" }),
        makeItem({ id: "item-infy", symbol: "INFY" }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    const selectAll = screen.getByTestId("watchlist-select-all") as HTMLInputElement;
    expect(selectAll).not.toBeChecked();

    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    expect(selectAll.indeterminate).toBe(true);
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected");

    fireEvent.click(selectAll);
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("3 selected");
    expect(selectAll).toBeChecked();
    expect(selectAll.indeterminate).toBe(false);

    fireEvent.click(selectAll);
    expect(screen.queryByTestId("watchlist-bulk-bar")).not.toBeInTheDocument();
  });

  it("bulk delete arms a two-step confirm, removes once via removeItems, and clears selection", async () => {
    const handle = makeReactiveHandle([
      makeItem({}),
      makeItem({ id: "item-tcs", symbol: "TCS" }),
      makeItem({ id: "item-infy", symbol: "INFY" }),
    ]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));

    fireEvent.click(screen.getByTestId("watchlist-bulk-delete"));
    const confirm = await screen.findByTestId("watchlist-bulk-delete-confirm");
    expect(confirm).toHaveTextContent("Delete?");
    expect(handle.removeItems).not.toHaveBeenCalled();

    fireEvent.click(confirm);

    await waitFor(() => expect(handle.removeItems).toHaveBeenCalledTimes(1));
    expect(handle.removeItems).toHaveBeenCalledWith(["item-reliance", "item-tcs"]);
    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual(["watchlist-row-INFY"]),
    );
    expect(screen.queryByTestId("watchlist-bulk-bar")).not.toBeInTheDocument();
  });

  it("keeps the selection and surfaces the save error when bulk delete resolves false", async () => {
    const handle = makeHandle({ items: [makeItem({}), makeItem({ id: "item-tcs", symbol: "TCS" })] });
    vi.mocked(handle.removeItems).mockResolvedValue(false);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-bulk-delete"));
    fireEvent.click(await screen.findByTestId("watchlist-bulk-delete-confirm"));

    expect(await screen.findByTestId("watchlist-save-error")).toHaveTextContent(
      "Could not delete selected symbols.",
    );
    expect(handle.removeItems).toHaveBeenCalledWith(["item-reliance"]);
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected");
  });

  it("prunes a removed item from the selection", async () => {
    const handle = makeReactiveHandle([makeItem({}), makeItem({ id: "item-tcs", symbol: "TCS" })]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("2 selected");

    fireEvent.click(screen.getByRole("button", { name: "Remove RELIANCE from watchlist" }));

    await waitFor(() => expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected"));
    expect(screen.queryByTestId("watchlist-row-RELIANCE")).not.toBeInTheDocument();
  });

  it("copies the selected rows as exact CSV (quotes escaped) with transient feedback", async () => {
    const writeText = stubClipboard();
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "A,B", name: "Comma Co", close: 10, change: 0 }),
    ];
    hubCtl.rows.us = [
      makeRow({
        symbol: "AAPL",
        name: "Apple Inc",
        exchange: "NASDAQ",
        close: 231.4,
        change: -0.82,
        currency: "USD",
        marketCapCr: null,
        marketCapUsdB: 3400,
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-1" })] }),
        makeItem({
          id: "item-comma",
          symbol: "A,B",
          alerts: [],
        }),
        makeItem({
          id: "item-apple",
          symbol: "AAPL",
          market: "usa",
          alerts: [
            makeAlert({ id: "rule-a1" }),
            makeAlert({ id: "rule-a2", kind: "price_below", params: { threshold: 200 } }),
          ],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-all"));
    fireEvent.click(screen.getByTestId("watchlist-bulk-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toBe(
      [
        "Symbol,Market,Close,Change%,Alerts",
        "RELIANCE,INDIA,2431.55,1.24,1",
        '"A,B",INDIA,10,0,0',
        "AAPL,USA,231.4,-0.82,2",
      ].join("\n"),
    );
    expect(await screen.findByTestId("watchlist-bulk-copy-status")).toHaveTextContent(
      "Copied 3 rows",
    );
  });

  it("falls back to the textarea copy path when navigator.clipboard is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    const handle = makeHandle({ items: [makeItem({})] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-bulk-copy"));

    expect(await screen.findByTestId("watchlist-bulk-copy-status")).toHaveTextContent(
      "Copied 1 row",
    );
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("keeps selection across the Triggered filter and copies hidden selected rows", async () => {
    const writeText = stubClipboard();
    notifierCtl.events = [
      makeEvent({
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
    ];
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000, change: -0.5 }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance" })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4100 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));

    fireEvent.click(screen.getByText("Triggered today (1)"));
    await waitFor(() => expect(screen.queryByTestId("watchlist-row-TCS")).not.toBeInTheDocument());
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected");

    fireEvent.click(screen.getByTestId("watchlist-select-all"));
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("2 selected");

    fireEvent.click(screen.getByTestId("watchlist-bulk-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("TCS,INDIA,4000,-0.5,1");
    expect(writeText.mock.calls[0][0]).toContain("RELIANCE,INDIA,2431.55,1.24,1");
  });
});

describe("WatchlistPanel UI state persistence (V1008)", () => {
  const rowTestIds = () =>
    screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid"));

  it("restores sort, triggered filter and selection after unmount/remount", async () => {
    expect(WATCHLIST_UI_STORAGE_KEY).toBe("alphashri.watchlist_ui.v1");
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
    ];
    notifierCtl.events = [
      makeEvent({
        id: 31,
        payload: { watch: true, symbol: "RELIANCE", market: "india", watch_rule_id: "rule-reliance" },
      }),
      makeEvent({
        id: 32,
        symbol: "TCS",
        entity_id: "TCS",
        payload: { watch: true, symbol: "TCS", market: "india", watch_rule_id: "rule-tcs" },
      }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-reliance", params: { threshold: 3000 } })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-tcs", params: { threshold: 4020 } })],
        }),
        makeItem({ id: "item-infy", symbol: "INFY", alerts: [makeAlert({ id: "rule-infy" })] }),
      ],
    });
    const first = mount(() => <WatchlistPanel store={handle} />);
    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("Triggered today (2)")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Closest first"));
    await waitFor(() => expect(rowTestIds()).toEqual([
      "watchlist-row-TCS",
      "watchlist-row-RELIANCE",
      "watchlist-row-INFY",
    ]));
    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));
    fireEvent.click(screen.getByText("Triggered today (2)"));
    await waitFor(() => expect(rowTestIds()).toEqual([
      "watchlist-row-TCS",
      "watchlist-row-RELIANCE",
    ]));
    await waitFor(() =>
      expect(JSON.parse(window.sessionStorage.getItem(WATCHLIST_UI_STORAGE_KEY) ?? "null")).toEqual({
        sortMode: "closest",
        triggeredOnly: true,
        selectedItemIds: ["item-tcs"],
      }),
    );
    first.unmount();

    mount(() => <WatchlistPanel store={handle} />);
    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(rowTestIds()).toEqual(["watchlist-row-TCS", "watchlist-row-RELIANCE"]);
    expect(screen.queryByTestId("watchlist-row-INFY")).not.toBeInTheDocument();
    expect(screen.getByTestId("watchlist-select-TCS")).toBeChecked();
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected");
  });

  it("prunes restored selection when an item was removed while away", async () => {
    const firstHandle = makeHandle({
      items: [makeItem({}), makeItem({ id: "item-tcs", symbol: "TCS" })],
    });
    const first = mount(() => <WatchlistPanel store={firstHandle} />);
    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("watchlist-select-RELIANCE"));
    fireEvent.click(screen.getByTestId("watchlist-select-TCS"));
    expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("2 selected");
    await waitFor(() =>
      expect(
        JSON.parse(window.sessionStorage.getItem(WATCHLIST_UI_STORAGE_KEY) ?? "null")
          .selectedItemIds,
      ).toEqual(["item-reliance", "item-tcs"]),
    );
    first.unmount();

    const secondHandle = makeHandle({ items: [makeItem({ id: "item-tcs", symbol: "TCS" })] });
    mount(() => <WatchlistPanel store={secondHandle} />);
    expect(await screen.findByTestId("watchlist-row-TCS")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("watchlist-bulk-bar")).toHaveTextContent("1 selected"));
    expect(screen.getByTestId("watchlist-select-TCS")).toBeChecked();
    await waitFor(() =>
      expect(
        JSON.parse(window.sessionStorage.getItem(WATCHLIST_UI_STORAGE_KEY) ?? "null")
          .selectedItemIds,
      ).toEqual(["item-tcs"]),
    );
  });

  it("discards malformed persisted UI state and mounts with defaults", async () => {
    window.sessionStorage.setItem(WATCHLIST_UI_STORAGE_KEY, "{oops");
    const handle = makeHandle({
      items: [makeItem({}), makeItem({ id: "item-tcs", symbol: "TCS" })],
    });
    mount(() => <WatchlistPanel store={handle} />);
    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(rowTestIds()).toEqual(["watchlist-row-RELIANCE", "watchlist-row-TCS"]);
    expect(screen.queryByTestId("watchlist-bulk-bar")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(JSON.parse(window.sessionStorage.getItem(WATCHLIST_UI_STORAGE_KEY) ?? "null")).toEqual({
        sortMode: "added",
        triggeredOnly: false,
        selectedItemIds: [],
      }),
    );
  });
});

describe("WatchlistPanel closest-past proximity (V1008)", () => {
  it("shows the near rule label and title, not 'past', when a past rule also exists", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({
      items: [
        makeItem({
          alerts: [
            makeAlert({ id: "rule-past", params: { threshold: 2400 } }),
            makeAlert({ id: "rule-near", params: { threshold: 2450 } }),
          ],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    const label = await screen.findByTestId("watchlist-alert-proximity-label-RELIANCE");
    expect(label).toHaveTextContent("0.8% away");
    expect(label).not.toHaveTextContent("past");
    const proximity = screen.getByTestId("watchlist-alert-proximity-RELIANCE");
    expect(proximity).toHaveAttribute("title", expect.stringContaining("18.45"));
    expect(proximity).not.toHaveAttribute("title", expect.stringContaining("past trigger"));
    expect(proximity).toHaveTextContent("+1");
  });

  it("sorts past-only rows last in stable order under Closest first", async () => {
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
      makeRow({ symbol: "INFY", name: "Infosys", close: 900 }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [makeAlert({ id: "rule-past-1", params: { threshold: 2400 } })] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-near", params: { threshold: 4020 } })],
        }),
        makeItem({
          id: "item-infy",
          symbol: "INFY",
          alerts: [makeAlert({ id: "rule-past-2", params: { threshold: 850 } })],
        }),
        makeItem({
          id: "item-delisted",
          symbol: "DELISTED",
          alerts: [makeAlert({ id: "rule-delisted" })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);
    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Closest first"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^watchlist-row-/).map((row) => row.getAttribute("data-testid")),
      ).toEqual([
        "watchlist-row-TCS",
        "watchlist-row-RELIANCE",
        "watchlist-row-INFY",
        "watchlist-row-DELISTED",
      ]),
    );
  });
});
