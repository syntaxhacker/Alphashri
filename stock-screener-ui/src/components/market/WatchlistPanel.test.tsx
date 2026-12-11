// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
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
import {
  WatchlistPanel,
  alertRuleDraftToStoreDraft,
  watchlistRuleToDialogDraft,
} from "./WatchlistPanel";

const searchSymbols = vi.fn();
vi.mock("@/api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));

const hookCtl = vi.hoisted(() => ({ handle: null as unknown as WatchlistStoreHandle }));
vi.mock("../../state/watchlistStore", () => ({
  useWatchlistStore: () => hookCtl.handle,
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

function makeItem(overrides: Partial<WatchlistItem> = {}): WatchlistItem {
  return {
    id: "item-reliance",
    symbol: "RELIANCE",
    market: "india",
    alerts: [],
    ...overrides,
  };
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
    return handle;
  });
}

function mount(ui: () => JSX.Element) {
  return renderWithProviders(ui);
}

// --- Two-line alerts-cell contract (fix/watchlist-alerts-alignment) ---
// The row cell is only: line 1 = Alerts badge (or dash) + bell manage button,
// line 2 = proximity slot (bar/label/+N, or an empty placeholder). Per-rule
// edit/delete and clear-all live in the manage dialog opened by the bell
// (`watchlist-alerts-{symbol}`), never inside the row/cell.

function watchlistRow(symbol: string): HTMLElement {
  return screen.getByTestId(`watchlist-row-${symbol}`);
}

function expectNoInlineAlertActions(symbol: string) {
  const row = watchlistRow(symbol);
  expect(
    within(row).queryAllByTestId(/^watchlist-alert-(edit|delete|clear-all)-/),
  ).toEqual([]);
  expect(within(row).queryByText("Clear all alerts")).toBeNull();
  expect(within(row).queryByText("Delete?")).toBeNull();
  expect(within(row).queryByText("Clear all?")).toBeNull();
}

/** The fixed-height line-2 slot every row carries, with or without a computable proximity. */
function expectProximitySlot(symbol: string): HTMLElement {
  const row = watchlistRow(symbol);
  const slot =
    within(row).queryByTestId(`watchlist-alert-proximity-${symbol}`) ??
    within(row).queryByTestId(`watchlist-alert-proximity-placeholder-${symbol}`) ??
    within(row).queryByTestId(`watchlist-alert-proximity-empty-${symbol}`);
  expect(slot).not.toBeNull();
  return slot as HTMLElement;
}

function expectEmptyProximitySlot(symbol: string) {
  expectProximitySlot(symbol);
  const row = watchlistRow(symbol);
  expect(within(row).queryByTestId(`watchlist-alert-proximity-bar-${symbol}`)).toBeNull();
  expect(within(row).queryByTestId(`watchlist-alert-proximity-label-${symbol}`)).toBeNull();
  expect(within(row).queryByTestId(`watchlist-alert-proximity-more-${symbol}`)).toBeNull();
}

function manageDialogScope(): HTMLElement {
  const byTestId = screen.queryByTestId("alert-rule-dialog");
  if (byTestId) return byTestId;
  const byRole = screen.queryByRole("dialog");
  if (byRole) return byRole;
  throw new Error("manage alerts dialog not found");
}

async function openManageDialog(symbol: string) {
  fireEvent.click(screen.getByTestId(`watchlist-alerts-${symbol}`));
  await waitFor(() => expect(manageDialogScope()).toBeTruthy());
}

function queryDialogControl(
  candidates: string[],
  ariaLabel?: string,
  ariaIndex = 0,
): HTMLElement | null {
  let scope: HTMLElement;
  try {
    scope = manageDialogScope();
  } catch {
    return null;
  }
  for (const testId of candidates) {
    const el = within(scope).queryByTestId(testId);
    if (el) return el as HTMLElement;
  }
  if (ariaLabel) {
    const matches = within(scope).queryAllByRole("button", { name: ariaLabel });
    if (matches[ariaIndex]) return matches[ariaIndex] as HTMLElement;
  }
  return null;
}

async function findDialogControl(
  candidates: string[],
  ariaLabel?: string,
  ariaIndex = 0,
): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await waitFor(
    () => {
      found = queryDialogControl(candidates, ariaLabel, ariaIndex);
      expect(found).not.toBeNull();
    },
    { timeout: 3000 },
  );
  return found as HTMLElement;
}

// Agent 1's final dialog locators in AlertRuleDialog.tsx
// (`alert-rule-edit-{id}`, `alert-rule-delete-{id}`, `alert-rule-clear-all-{symbol}`, …)
// come first; earlier spellings remain as fallbacks only.
const dialogEditCandidates = (symbol: string, ruleId: string) => [
  `alert-rule-edit-${ruleId}`,
  `alert-rule-existing-edit-${ruleId}`,
  `watchlist-alert-edit-${symbol}-${ruleId}`,
  `alert-rule-edit-${symbol}-${ruleId}`,
  `alert-manage-edit-${symbol}-${ruleId}`,
  `watchlist-alerts-edit-${symbol}-${ruleId}`,
];
const dialogDeleteCandidates = (symbol: string, ruleId: string) => [
  `alert-rule-delete-${ruleId}`,
  `alert-rule-existing-delete-${ruleId}`,
  `watchlist-alert-delete-${symbol}-${ruleId}`,
  `alert-rule-delete-${symbol}-${ruleId}`,
  `alert-manage-delete-${symbol}-${ruleId}`,
  `watchlist-alerts-delete-${symbol}-${ruleId}`,
];
const dialogDeleteConfirmCandidates = (symbol: string, ruleId: string) => [
  `alert-rule-delete-confirm-${ruleId}`,
  `alert-rule-existing-delete-confirm-${ruleId}`,
  `watchlist-alert-delete-confirm-${symbol}-${ruleId}`,
  `alert-rule-delete-confirm-${symbol}-${ruleId}`,
  `alert-manage-delete-confirm-${symbol}-${ruleId}`,
];
const dialogDeleteCancelCandidates = (symbol: string, ruleId: string) => [
  `alert-rule-delete-cancel-${ruleId}`,
  `alert-rule-existing-delete-cancel-${ruleId}`,
  `watchlist-alert-delete-cancel-${symbol}-${ruleId}`,
  `alert-rule-delete-cancel-${symbol}-${ruleId}`,
  `alert-manage-delete-cancel-${symbol}-${ruleId}`,
];
const dialogClearAllCandidates = (symbol: string) => [
  `alert-rule-clear-all-${symbol}`,
  `alert-rule-clear-all`,
  `watchlist-alert-clear-all-${symbol}`,
  `alert-manage-clear-all-${symbol}`,
  `watchlist-alerts-clear-all-${symbol}`,
];
const dialogClearAllConfirmCandidates = (symbol: string) => [
  `alert-rule-clear-all-confirm-${symbol}`,
  `alert-rule-clear-all-confirm`,
  `watchlist-alert-clear-all-confirm-${symbol}`,
  `alert-manage-clear-all-confirm-${symbol}`,
];
/** Delete/clear failures surface on the panel banner and/or in the dialog. */
async function expectDeleteErrorSurface(message: string) {
  await waitFor(
    () => {
      const banner = screen.queryByTestId("watchlist-save-error");
      const dialogError = screen.queryByTestId("alert-rule-delete-error");
      const texts = [banner?.textContent, dialogError?.textContent]
        .filter(Boolean)
        .join(" ");
      expect(texts).toContain(message);
    },
    { timeout: 3000 },
  );
}

beforeEach(() => {
  searchSymbols.mockReset();
  searchSymbols.mockResolvedValue([]);
  hubCtl.rows = { all_equity: [], us: [] };
  hubCtl.updateMode = null;
  hubCtl.asOf = null;
  hubCtl.acquire.mockClear();
  hubCtl.release.mockClear();
  hookCtl.handle = makeHandle();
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

    fireEvent.click(screen.getByRole("button", { name: "Open RELIANCE chart" }));
    expect(onOpenSymbol).toHaveBeenCalledWith(reliance);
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
      "Alerts · 2",
    );
    expect(screen.getByTestId("watchlist-alerts-RELIANCE")).toBeInTheDocument();
    expectNoInlineAlertActions("RELIANCE");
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
    fireEvent.click(screen.getByRole("button", { name: "Open RELIANCE chart" }));
    expect(dockCtl.open).toHaveBeenCalledWith("RELIANCE", "chart", "india");

    fireEvent.click(screen.getByRole("button", { name: "Open AAPL chart" }));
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

  it("deletes one alert rule through the manage dialog behind a two-step confirm and decrements the count", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 2",
    );
    // No per-rule actions in the cell itself.
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    const deleteButton = await findDialogControl(
      dialogDeleteCandidates("RELIANCE", "rule-1"),
      "Delete alert for RELIANCE",
      0,
    );
    expect(
      deleteButton.getAttribute("aria-label") ?? deleteButton.getAttribute("title") ?? "",
    ).toContain("Delete alert for RELIANCE");

    // First click only arms the confirm — no store call yet.
    fireEvent.click(deleteButton);
    const confirm = await findDialogControl(
      dialogDeleteConfirmCandidates("RELIANCE", "rule-1"),
      "Confirm delete alert for RELIANCE",
      0,
    );
    expect(confirm).toHaveTextContent("Delete?");
    expect(handle.removeRule).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-1"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
        "Alerts · 1",
      ),
    );
    expectNoInlineAlertActions("RELIANCE");
    // The deleted rule's dialog controls are gone (dialog list updated or closed).
    await waitFor(() =>
      expect(
        queryDialogControl(dialogDeleteCandidates("RELIANCE", "rule-1")),
      ).toBeNull(),
    );
  });

  it("edits a rule through the manage dialog and saves via updateRuleOptimistic with the id preserved", async () => {
    const item = makeItem({ alerts: [makeAlert({ id: "rule-1", params: { threshold: 2500 } })] });
    const handle = makeHandle({ items: [item] });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 1",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    const editButton = await findDialogControl(
      dialogEditCandidates("RELIANCE", "rule-1"),
      "Edit alert for RELIANCE",
      0,
    );
    fireEvent.click(editButton);

    const threshold = await screen.findByTestId("alert-rule-threshold-input");
    await waitFor(() => expect(threshold).toHaveValue(2500));
    fireEvent.input(threshold, { target: { value: "2600" } });
    fireEvent.click(screen.getByTestId("alert-rule-save"));

    await waitFor(() => expect(handle.updateRuleOptimistic).toHaveBeenCalled());
    expect(handle.updateRuleOptimistic).toHaveBeenCalledWith(
      "item-reliance",
      "rule-1",
      expect.objectContaining({
        kind: "price_above",
        params: expect.objectContaining({ threshold: 2600 }),
      }),
    );
    expect(handle.addRuleOptimistic).not.toHaveBeenCalled();
    expect(handle.addRule).not.toHaveBeenCalled();
  });

  it("cancelling the dialog delete confirm keeps the rule and makes no store call", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 2",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    fireEvent.click(
      await findDialogControl(
        dialogDeleteCandidates("RELIANCE", "rule-2"),
        "Delete alert for RELIANCE",
        1,
      ),
    );
    fireEvent.click(
      await findDialogControl(
        dialogDeleteCancelCandidates("RELIANCE", "rule-2"),
        "Cancel delete alert for RELIANCE",
        0,
      ),
    );

    await waitFor(() =>
      expect(
        queryDialogControl(dialogDeleteConfirmCandidates("RELIANCE", "rule-2")),
      ).toBeNull(),
    );
    expect(handle.removeRule).not.toHaveBeenCalled();
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 2");
    expect(
      await findDialogControl(
        dialogDeleteCandidates("RELIANCE", "rule-2"),
        "Delete alert for RELIANCE",
        1,
      ),
    ).toBeInTheDocument();
    expectNoInlineAlertActions("RELIANCE");
  });

  it("deletes an excluded-from-edit rule through the manage dialog (delete is the escape hatch for lossy rules)", async () => {
    const item = makeItem({
      alerts: [makeAlert({ id: "rule-disabled", enabled: false })],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 1",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    expect(
      await findDialogControl(dialogEditCandidates("RELIANCE", "rule-disabled")),
    ).toBeDisabled();

    fireEvent.click(
      await findDialogControl(
        dialogDeleteCandidates("RELIANCE", "rule-disabled"),
        "Delete alert for RELIANCE",
        0,
      ),
    );
    fireEvent.click(
      await findDialogControl(
        dialogDeleteConfirmCandidates("RELIANCE", "rule-disabled"),
        "Confirm delete alert for RELIANCE",
        0,
      ),
    );

    await waitFor(() =>
      expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-disabled"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expectNoInlineAlertActions("RELIANCE");
    // Symbol row remains with zero alerts.
    expect(screen.getByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
  });

  it("clears all alerts through the manage dialog behind a two-step confirm and keeps the symbol row", async () => {
    const item = makeItem({
      alerts: [
        makeAlert({ id: "rule-1" }),
        makeAlert({ id: "rule-2", kind: "price_below", params: { threshold: 2000 } }),
      ],
    });
    const handle = makeReactiveHandle([item]);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 2",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    fireEvent.click(
      await findDialogControl(
        dialogClearAllCandidates("RELIANCE"),
        "Clear all alerts for RELIANCE",
        0,
      ),
    );
    const confirm = await findDialogControl(
      dialogClearAllConfirmCandidates("RELIANCE"),
      "Confirm clear all alerts for RELIANCE",
      0,
    );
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
    expectNoInlineAlertActions("RELIANCE");
  });

  it("surfaces the save-error surface when the dialog removeRule resolves false", async () => {
    const item = makeItem({ alerts: [makeAlert({ id: "rule-1" })] });
    const handle = makeHandle({ items: [item] });
    vi.mocked(handle.removeRule).mockResolvedValue(false);
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 1",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    fireEvent.click(
      await findDialogControl(
        dialogDeleteCandidates("RELIANCE", "rule-1"),
        "Delete alert for RELIANCE",
        0,
      ),
    );
    fireEvent.click(
      await findDialogControl(
        dialogDeleteConfirmCandidates("RELIANCE", "rule-1"),
        "Confirm delete alert for RELIANCE",
        0,
      ),
    );

    // Error may surface on the panel banner or inside the dialog; the exact
    // copy is the contract either way.
    await expectDeleteErrorSurface("Could not delete the alert.");
    expect(handle.removeRule).toHaveBeenCalledWith("item-reliance", "rule-1");
    // Rule remains (the mock store did not mutate).
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 1");
    expectNoInlineAlertActions("RELIANCE");
  });

  it("dialog clear-all issues a single bulk removeRules call with every rule id", async () => {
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
      "Alerts · 3",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    fireEvent.click(
      await findDialogControl(
        dialogClearAllCandidates("RELIANCE"),
        "Clear all alerts for RELIANCE",
        0,
      ),
    );
    fireEvent.click(
      await findDialogControl(
        dialogClearAllConfirmCandidates("RELIANCE"),
        "Confirm clear all alerts for RELIANCE",
        0,
      ),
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
    expectNoInlineAlertActions("RELIANCE");
  });

  it("surfaces the save-error banner when the dialog bulk clear resolves false", async () => {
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
      "Alerts · 2",
    );
    expectNoInlineAlertActions("RELIANCE");

    await openManageDialog("RELIANCE");
    fireEvent.click(
      await findDialogControl(
        dialogClearAllCandidates("RELIANCE"),
        "Clear all alerts for RELIANCE",
        0,
      ),
    );
    fireEvent.click(
      await findDialogControl(
        dialogClearAllConfirmCandidates("RELIANCE"),
        "Confirm clear all alerts for RELIANCE",
        0,
      ),
    );

    await expectDeleteErrorSurface("Could not delete all alerts.");
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 2");
    expectNoInlineAlertActions("RELIANCE");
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
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 1");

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
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 1");

    ctl.serverGate.resolve(false);

    expect(await screen.findByTestId("watchlist-save-error")).toHaveTextContent("save exploded");
    await waitFor(() =>
      expect(screen.getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("watchlist-alerts-count-RELIANCE")).not.toBeInTheDocument();
  });

  it("alerts cell renders badge, bell and the proximity line with no inline per-rule or clear-all actions", async () => {
    hubCtl.rows.all_equity = [makeRow({})];
    const handle = makeHandle({
      items: [
        makeItem({
          alerts: [
            makeAlert({ id: "rule-far", params: { threshold: 3000 } }),
            makeAlert({ id: "rule-near", kind: "price_below", params: { threshold: 2400 } }),
          ],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent(
      "Alerts · 2",
    );
    const row = watchlistRow("RELIANCE");
    // Line 1: badge + bell manage button.
    expect(within(row).getByTestId("watchlist-alerts-RELIANCE")).toBeInTheDocument();
    expect(within(row).queryByTestId("watchlist-dash-RELIANCE-alerts")).toBeNull();
    // Line 2: proximity bar + label + muted +N for the remaining rule.
    expectProximitySlot("RELIANCE");
    expect(within(row).getByTestId("watchlist-alert-proximity-bar-RELIANCE")).toBeInTheDocument();
    expect(within(row).getByTestId("watchlist-alert-proximity-label-RELIANCE")).toBeInTheDocument();
    expect(within(row).getByTestId("watchlist-alert-proximity-more-RELIANCE")).toHaveTextContent(
      "+1",
    );
    // Per-rule edit/delete and clear-all never live in the cell.
    expectNoInlineAlertActions("RELIANCE");
  });

  it("alerts cell for a symbol with no alerts renders dash, bell and an empty proximity placeholder in the same slot as alert rows", async () => {
    hubCtl.rows.all_equity = [
      makeRow({}),
      makeRow({ symbol: "TCS", name: "Tata Consultancy", close: 4000 }),
    ];
    const handle = makeHandle({
      items: [
        makeItem({ alerts: [] }),
        makeItem({
          id: "item-tcs",
          symbol: "TCS",
          alerts: [makeAlert({ id: "rule-close", params: { threshold: 4020 } })],
        }),
      ],
    });
    mount(() => <WatchlistPanel store={handle} />);

    expect(await screen.findByTestId("watchlist-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watchlist-row-TCS")).toBeInTheDocument();

    // No-alert row: dash (not badge) + bell + empty line-2 placeholder slot.
    const relianceRow = watchlistRow("RELIANCE");
    expect(within(relianceRow).getByTestId("watchlist-dash-RELIANCE-alerts")).toBeInTheDocument();
    expect(within(relianceRow).queryByTestId("watchlist-alerts-count-RELIANCE")).toBeNull();
    expect(within(relianceRow).getByTestId("watchlist-alerts-RELIANCE")).toBeInTheDocument();
    expectEmptyProximitySlot("RELIANCE");
    expectNoInlineAlertActions("RELIANCE");

    // Alert row in the same render: badge + bell + filled line-2 slot — the
    // same bell/proximity testids and structure, so rows keep one height.
    const tcsRow = watchlistRow("TCS");
    expect(within(tcsRow).getByTestId("watchlist-alerts-count-TCS")).toHaveTextContent("Alerts · 1");
    expect(within(tcsRow).getByTestId("watchlist-alerts-TCS")).toBeInTheDocument();
    expectProximitySlot("TCS");
    expect(within(tcsRow).getByTestId("watchlist-alert-proximity-bar-TCS")).toBeInTheDocument();
    expect(within(tcsRow).getByTestId("watchlist-alert-proximity-label-TCS")).toBeInTheDocument();
    expect(within(tcsRow).queryByTestId("watchlist-alert-proximity-more-TCS")).toBeNull();
    expectNoInlineAlertActions("TCS");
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
    expect(screen.getByTestId("watchlist-alerts-count-RELIANCE")).toHaveTextContent("Alerts · 1");
    expect(screen.getByTestId("watchlist-alerts-RELIANCE")).toBeInTheDocument();
    expectNoInlineAlertActions("RELIANCE");
  });

  it("renders the empty proximity placeholder slot when the symbol has no quote", async () => {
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
    expect(screen.getByTestId("watchlist-alerts-count-DELISTED")).toHaveTextContent("Alerts · 1");
    expect(screen.getByTestId("watchlist-alerts-DELISTED")).toBeInTheDocument();
    // Line 2 still occupies its slot (empty placeholder) — no bar/label/more.
    expectEmptyProximitySlot("DELISTED");
    expectNoInlineAlertActions("DELISTED");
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
    expect(screen.getByTestId("watchlist-alert-proximity-more-RELIANCE")).toHaveTextContent("+1");
    expect(screen.getByTestId("watchlist-alerts-RELIANCE")).toBeInTheDocument();
    expectNoInlineAlertActions("RELIANCE");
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
