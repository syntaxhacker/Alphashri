// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemoryHistory, MemoryRouter, Route } from "@solidjs/router";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createOptionsWorkspace, type OptionsWorkspaceStore } from "@/state/optionsWorkspace";
import { getOptionsPaperState, setPendingOrder } from "@/state/optionsPaper";
import { createDefaultOptionsWorkspaceState } from "@/types/optionsWorkspace";
import { decodeOptionsWorkspace, encodeOptionsWorkspace } from "@/utils/optionsWorkspaceUrl";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import type {
  OptionPaperPendingOrder,
  OptionPaperPosition,
  ReplaySession,
} from "@/types/optionsPaper";
import type { UnderlyingInfo } from "@/api/optionsDock";
// Preload the deferred order module so its co-located spec registers at suite
// scope, not from the lazy import triggered by the first render.
import "./order/OrderTicket";
import { OptionsWorkspaceContainer } from "./OptionsWorkspaceContainer";

const chartStub = () => ({
  setOption: () => {},
  resize: () => {},
  dispose: () => {},
  on: () => {},
  off: () => {},
  getOption: () => ({}),
  showLoading: () => {},
  hideLoading: () => {},
  getZr: () => ({ on: () => {}, off: () => {}, setCursorStyle: () => {} }),
  getWidth: () => 800,
  getHeight: () => 400,
  convertToPixel: () => [0, 0],
  dispatchAction: () => {},
});

const mocks = vi.hoisted(() => ({
  fetchUnderlying: vi.fn(),
  fetchUnderlyings: vi.fn(),
  fetchChain: vi.fn(),
  placeOrder: vi.fn(),
  fetchPositions: vi.fn(),
  loadAnalytics: vi.fn(),
  refreshAnalytics: vi.fn(),
  upsertPosition: vi.fn(),
  fetchReplaySessions: vi.fn(),
  previewReplay: vi.fn(),
  searchSymbols: vi.fn(),
}));

vi.mock("@/api/optionsDock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/optionsDock")>();
  return {
    ...actual,
    fetchUnderlying: mocks.fetchUnderlying,
    fetchUnderlyings: mocks.fetchUnderlyings,
    fetchChain: mocks.fetchChain,
  };
});

vi.mock("@/api/optionsPaper", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/optionsPaper")>();
  return {
    ...actual,
    placeOptionPaperOrder: mocks.placeOrder,
    fetchOptionPaperPositions: mocks.fetchPositions,
    closeOptionPaperPosition: vi.fn(),
    addOptionPaperLeg: vi.fn(),
    fetchReplayFrames: vi.fn(),
    fetchReplaySessions: mocks.fetchReplaySessions,
    fetchChainAt: vi.fn(),
    fetchOptionPaperPosition: vi.fn(),
    previewOptionPaperOrder: mocks.previewReplay,
  };
});

vi.mock("@/state/optionsPaper", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/optionsPaper")>();
  return { ...actual, upsertPosition: mocks.upsertPosition };
});

vi.mock("@/state/optionsAnalytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/optionsAnalytics")>();
  return {
    ...actual,
    loadAnalytics: mocks.loadAnalytics,
    refreshAnalytics: mocks.refreshAnalytics,
  };
});

vi.mock("@/api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => mocks.searchSymbols(...args),
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: chartStub,
    use: () => {},
    registerTheme: () => {},
    graphic: {},
  }),
}));

const EXPIRY = "2026-11-27";

/** Backend order (INDEX_ALIASES): SENSEX rides a BSE key, hence `_INDEX|`. */
const INDEX_ENTRIES = [
  { symbol: "NIFTY", name: "Nifty 50", instrumentKey: "NSE_INDEX|Nifty 50", lotSize: 75, tickSize: 0.05 },
  { symbol: "BANKNIFTY", name: "Nifty Bank", instrumentKey: "NSE_INDEX|Nifty Bank", lotSize: 30, tickSize: 0.05 },
  { symbol: "FINNIFTY", name: "Nifty Fin Service", instrumentKey: "NSE_INDEX|Nifty Fin Service", lotSize: 65, tickSize: 0.05 },
  { symbol: "MIDCPNIFTY", name: "NIFTY MID SELECT", instrumentKey: "NSE_INDEX|NIFTY MID SELECT", lotSize: 75, tickSize: 0.05 },
  { symbol: "SENSEX", name: "SENSEX", instrumentKey: "BSE_INDEX|SENSEX", lotSize: 20, tickSize: 0.05 },
];

function listing(): UnderlyingInfo {
  return {
    symbol: "NIFTY",
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_INDEX|Nifty 50",
    spot: 24850,
    expiries: [{ date: EXPIRY, weekly: true, dteDays: 7, lotSize: 75, tickSize: 0.05 }],
    defaultExpiry: EXPIRY,
    marketState: "open",
  };
}

function chain(
  rows: Array<{ strike: number; ltp?: number; bid?: number | null; ask?: number | null }> = [
    { strike: 25000, ltp: 12.5 },
  ],
) {
  return {
    expiry: EXPIRY,
    spot: 24850,
    pcr: 1,
    atmIv: 15,
    spotChangePct: 0.4,
    expectedMove: { upper: 25200, lower: 24850, range: 350 },
    asOf: "2026-11-27T09:15:00+05:30",
    rows: rows.map((row) => ({
      strike: row.strike,
      ce: {
        ltp: row.ltp ?? null,
        oi: 100,
        prevOi: 90,
        volume: 10,
        iv: 15,
        delta: 0.5,
        gamma: 0.01,
        theta: -1,
        vega: 2,
        pop: null,
        bid: row.bid ?? null,
        ask: row.ask ?? null,
        instrumentKey: "ce",
      },
      pe: {
        ltp: 8,
        oi: 100,
        prevOi: 90,
        volume: 10,
        iv: 16,
        delta: -0.4,
        gamma: 0.01,
        theta: -1,
        vega: 2,
        pop: null,
        bid: null,
        ask: null,
        instrumentKey: "pe",
      },
    })),
  };
}

function bookedPosition(): OptionPaperPosition {
  return {
    id: 7,
    uuid: "position-7",
    userId: 3,
    source: "live",
    status: "open",
    underlying: "NIFTY",
    expiry: EXPIRY,
    name: "Custom",
    entryTs: "2026-11-27T09:15:00+05:30",
    entrySpot: 24850,
    lots: 1,
    netDebit: 937.5,
    costsEst: 30,
    maxProfit: null as unknown as number,
    maxLoss: 937.5,
    breakevens: [],
    realizedPnl: 0,
    closeReason: null,
    closedAt: null,
    notes: "",
    legs: [],
    unrealizedPnl: 0,
    totalPnl: 0,
    markSpot: 24850,
    markTs: null,
    dte: 7,
    createdAt: "2026-11-27T09:15:00+05:30",
    updatedAt: "2026-11-27T09:15:00+05:30",
  };
}

function makeStore(underlying = "NIFTY"): OptionsWorkspaceStore {
  const base = createDefaultOptionsWorkspaceState();
  return createOptionsWorkspace({
    urlEncoded: null,
    persist: false,
    initialState: {
      ...base,
      strategy: { ...base.strategy, underlying, legs: [] },
    },
  });
}

function renderContainer(store = makeStore()) {
  const history = createMemoryHistory();
  history.set({ value: "/options", replace: true });
  return renderWithProviders(() => (
    <MemoryRouter history={history}>
      <Route path="*" component={() => <OptionsWorkspaceContainer store={store} />} />
    </MemoryRouter>
  ));
}

function futureDate(): string {
  return new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function recordedSession(overrides: Partial<ReplaySession> = {}): ReplaySession {
  return {
    underlying: "NIFTY",
    expiry: EXPIRY,
    date: "2026-11-17",
    source: "snapshot",
    frames: 120,
    ...overrides,
  };
}

function storeWithLegs(underlying = "NIFTY", expiry = EXPIRY): OptionsWorkspaceStore {
  const store = makeStore(underlying);
  store.applyPreset({
    name: "Test structure",
    legs: [
      {
        symbol: underlying,
        expiry,
        strike: 25000,
        right: "C",
        side: "buy",
        qty: 1,
        multiplier: 75,
      },
    ],
  });
  return store;
}

function selectValue(testId: string, value: string): void {
  fireEvent.input(within(screen.getByTestId(testId)).getByRole("combobox"), { target: { value } });
}

/**
 * Container seeding fetches are the ones carrying an AbortSignal; ReplayPanel
 * additionally fetches the same list on mount to clamp the entry instant to
 * the earliest recorded snapshot (ReplayPanel.tsx load path, no signal).
 * Seeding counts must therefore scope to signalled calls — the panel's clamp
 * lookup is a separate layer's fetch, not a container cache miss.
 */
function containerSessionCalls(): number {
  return mocks.fetchReplaySessions.mock.calls.filter(
    ([signal]) => signal instanceof AbortSignal,
  ).length;
}

beforeEach(() => {
  window.history.replaceState(null, "", "/options");
  localStorage.clear();
  vi.clearAllMocks();
  mocks.fetchUnderlying.mockResolvedValue(listing());
  mocks.fetchUnderlyings.mockResolvedValue(INDEX_ENTRIES);
  mocks.fetchChain.mockResolvedValue(chain());
  mocks.fetchPositions.mockResolvedValue([]);
  mocks.placeOrder.mockResolvedValue({ dryRun: false, position: bookedPosition(), replay: null });
  mocks.loadAnalytics.mockResolvedValue(undefined);
  mocks.fetchReplaySessions.mockResolvedValue([]);
  mocks.searchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
  // A mounted preview must not race the shape assertions; no replay frames are
  // needed to verify that the container seeds the global pending order.
  mocks.previewReplay.mockImplementation(() => new Promise(() => undefined));
  setPendingOrder(null);
});

afterEach(() => {
  cleanup();
  setPendingOrder(null);
});

describe("OptionsWorkspaceContainer", () => {
  it("hydrates the incoming ?s= before painting the toolbar and view", () => {
    const incoming = createDefaultOptionsWorkspaceState();
    incoming.strategy.underlying = "BANKNIFTY";
    incoming.strategy.legs = [
      {
        id: "leg-hydrated",
        symbol: "BANKNIFTY",
        expiry: "2026-12-24",
        strike: 50000,
        right: "C",
        side: "buy",
        qty: 1,
        multiplier: 75,
      },
    ];
    incoming.view = "analytics";
    window.history.replaceState(null, "", `/options?s=${encodeOptionsWorkspace(incoming)}&legacy=0`);

    renderContainer();

    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("BANKNIFTY");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("24 DEC");
    expect(screen.getByTestId("options-view-tab-analytics")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("workspace-analytics")).toBeInTheDocument();
    expect(window.location.search).toContain("legacy=0");
  });

  it("mirrors state changes into ?s= without dropping unrelated deep-link params", async () => {
    window.history.replaceState(null, "", "/options?underlying=NIFTY&expiry=2026-11-27&foo=bar");
    renderContainer();

    fireEvent.click(screen.getByTestId("options-view-tab-analytics"));

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("s")).toBeTruthy();
    });
    const params = new URLSearchParams(window.location.search);
    expect(decodeOptionsWorkspace(params.get("s"))?.view).toBe("analytics");
    expect(params.get("foo")).toBe("bar");
    expect(params.get("underlying")).toBe("NIFTY");
  });

  it("keeps positions book-wide: strips plain underlying/expiry, still shows every row", async () => {
    mocks.fetchPositions.mockResolvedValueOnce([
      bookedPosition(),
      { ...bookedPosition(), id: 8, underlying: "RELIANCE" },
    ]);
    window.history.replaceState(
      null,
      "",
      "/options?view=positions&underlying=BANKNIFTY&expiry=2026-11-27&foo=bar",
    );
    renderContainer();

    // The plain chain-builder params are not a book filter: both underlyings show.
    expect(await screen.findByTestId("positions-row-7")).toBeInTheDocument();
    expect(screen.getByTestId("positions-row-8")).toBeInTheDocument();

    await waitFor(() => {
      const params = new URLSearchParams(window.location.search);
      expect(params.get("underlying")).toBeNull();
      expect(params.get("expiry")).toBeNull();
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("view")).toBe("positions");
    expect(params.get("foo")).toBe("bar");
    expect(params.get("s")).toBeTruthy();
  });

  it("switches between the four Wave 2 views without re-fetching the chain", async () => {
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-positions"));
    expect(screen.getByTestId("workspace-positions")).toBeInTheDocument();
    expect(screen.queryByTestId("payoff-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    expect(screen.getByTestId("workspace-replay")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-view-tab-analytics"));
    expect(screen.getByTestId("workspace-analytics")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    expect(screen.getByTestId("payoff-panel")).toBeInTheDocument();
    expect(mocks.fetchChain).toHaveBeenCalledTimes(1);
  });

  it("offers a one-click replay path once the structure has legs", async () => {
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    // Compact visible text keeps the right cluster narrow enough that the
    // hero meta never wraps to a third line; full label stays on aria.
    const cta = screen.getByTestId("workspace-replay-cta");
    expect(cta.textContent?.trim()).toBe("Replay");
    expect(cta).toHaveAttribute("aria-label", "Replay this structure");

    fireEvent.click(cta);

    expect(screen.getByTestId("workspace-replay")).toBeInTheDocument();
  });

  it("keeps one stable tab row at 390 across loaded and legs states (D4)", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });

    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    const loadedGroupClass = screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!.className;
    const loadedCellClass =
      screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!.parentElement!.className;
    expect(screen.queryByTestId("workspace-replay-cta")).not.toBeInTheDocument();
    cleanup();
    // The first mount mirrored its (leg-less) state into ?s=; reset the URL
    // so the second mount hydrates the legs store, not the first mount's.
    window.history.replaceState(null, "", "/options");

    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    // The tab group and its cell are byte-identical with and without legs:
    // adding a leg only appends the CTA on the expiry row, never reflows tabs.
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!.className).toBe(
      loadedGroupClass,
    );
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!.parentElement!.className).toBe(
      loadedCellClass,
    );
    const selectors = screen.getByTestId("options-toolbar-selectors");
    const tabCell = screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!.parentElement!;
    const expiryCell = screen.getByTestId("workspace-expiry-select").parentElement!;
    const cta = screen.getByTestId("workspace-replay-cta");
    expect(selectors).toContainElement(tabCell);
    expect(selectors).toContainElement(expiryCell);
    expect(selectors).toContainElement(cta);
    expect(tabCell.parentElement).toBe(selectors);
    expect(expiryCell.parentElement).toBe(selectors);
    expect(cta.parentElement).toBe(selectors);
    expect(tabCell.compareDocumentPosition(expiryCell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(expiryCell.compareDocumentPosition(cta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cta.className.split(/\s+/)).toContain("shrink-0");

    fireEvent.click(cta);
    expect(screen.getByTestId("workspace-replay")).toBeInTheDocument();
  });

  it("shows one loading surface while the chain is in flight", async () => {
    mocks.fetchChain.mockImplementationOnce(() => new Promise(() => undefined));
    renderContainer();

    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("workspace-chain-loading")).toHaveTextContent("Loading chain");
    // The chain slot keeps its ready box geometry with skeleton rows inside
    // it, instead of a banner-only swap that shifts legs and the ticket.
    const box = screen.getByTestId("workspace-chain-box");
    for (const cls of ["h-[360px]", "lg:h-auto", "lg:flex-1", "order-3", "lg:order-1"]) {
      expect(box.className).toContain(cls);
    }
    expect(box).toContainElement(screen.getByTestId("workspace-chain-loading"));
    expect(box.querySelectorAll('[data-testid^="chain-skeleton-row-"]')).toHaveLength(8);
    expect(screen.queryByTestId("chain-row-25000")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-25000-CE-last")).not.toBeInTheDocument();
  });

  it("shows the chain error with a retry action, then recovers", async () => {
    mocks.fetchUnderlying.mockRejectedValueOnce(new Error("Broker offline"));
    renderContainer();

    await waitFor(() => expect(screen.getByTestId("workspace-chain-error")).toHaveTextContent("Broker offline"));
    // The long credential sentence must wrap at 390px on the cold panel too,
    // not ellipsize behind WorkspaceState's single-line truncate.
    expect(screen.getByTestId("workspace-chain-error").className).toContain("whitespace-normal");
    // Retry stays pinned right regardless of message length.
    expect(screen.getByTestId("workspace-chain-error").className).toContain("[&>span]:flex-1");
    // No-data error keeps the reserved chain box: the message fills the same
    // ready geometry instead of collapsing to a banner and jumping on retry.
    const box = screen.getByTestId("workspace-chain-box");
    expect(box).toContainElement(screen.getByTestId("workspace-chain-error"));
    for (const cls of ["h-[360px]", "lg:h-auto", "lg:flex-1", "order-3", "lg:order-1"]) {
      expect(box.className).toContain(cls);
    }
    expect(screen.getByTestId("workspace-chain-error").className).toContain("h-full");
    expect(screen.queryByTestId("option-chain-grid")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-skeleton-row-0")).not.toBeInTheDocument();
    // Scoped to the error: LegEditor's empty state renders its own
    // workspace-state-action ("Add leg") in the same rail.
    fireEvent.click(
      within(screen.getByTestId("workspace-chain-error")).getByTestId("workspace-state-action"),
    );
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
  });

  it("keeps the painted chain on a failed refresh and offers an inline retry", async () => {
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    mocks.fetchChain.mockRejectedValueOnce(
      new Error("Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart"),
    );
    fireEvent.click(screen.getByTestId("options-toolbar-refresh"));

    await waitFor(() =>
      expect(screen.getByTestId("workspace-chain-refresh-error")).toHaveTextContent(
        "UPSTOX_ANALYTICS_TOKEN",
      ),
    );
    // The long credential sentence must wrap at 390px, not ellipsize: the
    // refresh-error variant overrides WorkspaceState's single-line truncate.
    expect(screen.getByTestId("workspace-chain-refresh-error").className).toContain(
      "whitespace-normal",
    );
    // Retry stays pinned right regardless of message length.
    expect(screen.getByTestId("workspace-chain-refresh-error").className).toContain("[&>span]:flex-1");
    // The working frame stays painted behind the inline notice (no blanking).
    expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument();

    const before = mocks.fetchChain.mock.calls.length;
    fireEvent.click(
      within(screen.getByTestId("workspace-chain-refresh-error")).getByTestId("workspace-state-action"),
    );
    await waitFor(() => expect(mocks.fetchChain.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() =>
      expect(screen.queryByTestId("workspace-chain-refresh-error")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument();
  });

  it("shows the chain's empty state instead of a stale frame", async () => {
    mocks.fetchChain.mockResolvedValueOnce(chain([]));
    renderContainer();

    await waitFor(() => expect(screen.getByTestId("chain-empty")).toHaveTextContent("No chain"));
    expect(screen.queryByTestId("chain-row-25000")).not.toBeInTheDocument();
  });

  it("uses one chain query per mount and prices a picked leg from the feed", async () => {
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-25000-CE-last")).toHaveTextContent("12.5"));
    expect(mocks.fetchChain).toHaveBeenCalledTimes(1);
    expect(mocks.fetchChain).toHaveBeenCalledWith("NIFTY", EXPIRY, expect.any(AbortSignal));

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));

    const legs = store.state().strategy.legs;
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({
      strike: 25000,
      right: "C",
      side: "buy",
      entryPrice: 12.5,
      multiplier: 75,
    });
  });

  it("selects the leg added by a chain pick and highlights that strike", async () => {
    mocks.fetchChain.mockResolvedValueOnce(
      chain([
        { strike: 25000, ltp: 12.5 },
        { strike: 25100, ltp: 9 },
      ]),
    );
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25100")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));

    const added = store.state().strategy.legs[0];
    expect(store.state().selection).toEqual({ legId: added.id, strike: 25000 });
    expect(screen.getByTestId("chain-row-25000")).toHaveAttribute("data-selected", "true");
    expect(screen.getByTestId("chain-row-25100")).toHaveAttribute("data-selected", "false");
  });

  it("moves the selection to the second picked leg", async () => {
    mocks.fetchChain.mockResolvedValueOnce(
      chain([
        { strike: 25000, ltp: 12.5 },
        { strike: 25100, ltp: 9 },
      ]),
    );
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25100")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));
    fireEvent.click(screen.getByTestId("chain-25100-CE-last"));

    const legs = store.state().strategy.legs;
    expect(legs).toHaveLength(2);
    expect(store.state().selection).toEqual({ legId: legs[1].id, strike: 25100 });
    expect(screen.getByTestId("chain-row-25000")).toHaveAttribute("data-selected", "false");
    expect(screen.getByTestId("chain-row-25100")).toHaveAttribute("data-selected", "true");
  });

  it("highlights the chain-picked leg chip and shows that leg's fields in the editor", async () => {
    const store = makeStore();
    store.addLeg({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 24700,
      right: "P",
      side: "sell",
      qty: 2,
      multiplier: 75,
    });
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));

    const legs = store.state().strategy.legs;
    const added = legs[1];
    expect(legs).toHaveLength(2);
    expect(store.state().selection.legId).toBe(added.id);
    expect(screen.getByTestId(`leg-chip-${added.id}`)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId(`leg-chip-${legs[0].id}`)).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("25000");
    expect(screen.getByTestId("leg-qty-input-input")).toHaveValue(1);
  });

  it("clicking a leg chip moves canonical selection without changing the leg list", async () => {
    mocks.fetchChain.mockResolvedValueOnce(
      chain([
        { strike: 25000, ltp: 12.5 },
        { strike: 25100, ltp: 9 },
      ]),
    );
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25100")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));
    fireEvent.click(screen.getByTestId("chain-25100-CE-last"));
    const before = store.state().strategy.legs.map((leg) => leg.id);
    expect(before).toHaveLength(2);

    fireEvent.click(screen.getByTestId(`leg-chip-${before[0]}`));

    expect(store.state().selection).toEqual({ legId: before[0], strike: 25000 });
    expect(store.state().strategy.legs.map((leg) => leg.id)).toEqual(before);
    expect(screen.getByTestId(`leg-chip-${before[0]}`)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId(`leg-chip-${before[1]}`)).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("25000");
    expect(screen.getByTestId("chain-row-25000")).toHaveAttribute("data-selected", "true");
  });

  it("clears the selected leg through the container when that leg is removed", async () => {
    mocks.fetchChain.mockResolvedValueOnce(
      chain([
        { strike: 25000, ltp: 12.5 },
        { strike: 25100, ltp: 9 },
      ]),
    );
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25100")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("chain-25000-CE-last"));
    fireEvent.click(screen.getByTestId("chain-25100-CE-last"));
    const selectedId = store.state().selection.legId!;
    fireEvent.click(screen.getByTestId(`leg-chip-${selectedId}`));
    fireEvent.click(screen.getByTestId("leg-remove"));

    expect(store.state().strategy.legs).toHaveLength(1);
    expect(store.state().selection).toEqual({});
    expect(screen.getByTestId("chain-row-25100")).toHaveAttribute("data-selected", "false");
  });

  it("routes the order ticket through the paper API and books the returned position", async () => {
    const store = makeStore();
    store.applyPreset({
      name: "Long call",
      legs: [
        {
          symbol: "NIFTY",
          expiry: EXPIRY,
          strike: 25000,
          right: "C",
          side: "buy",
          qty: 1,
          entryPrice: 10,
          multiplier: 75,
        },
      ],
    });
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("order-submit")).toBeEnabled());

    fireEvent.click(screen.getByTestId("order-submit"));

    await waitFor(() => expect(mocks.placeOrder).toHaveBeenCalledTimes(1));
    const request = mocks.placeOrder.mock.calls[0][0];
    expect(request).toMatchObject({
      underlying: "NIFTY",
      expiry: EXPIRY,
      source: "live",
      legs: [{ action: "BUY", opt: "CE", strike: 25000, premium: 10, lots: 1 }],
    });
    expect(request.dryRun).not.toBe(true);
    expect(mocks.upsertPosition).toHaveBeenCalledWith(bookedPosition());
  });

  it.each([1600, 390])("keeps the shell and chain/leg sections responsive at %ipx", async (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const shell = screen.getByTestId("options-workspace-shell");
    const content = screen.getByTestId("options-workspace-content");
    expect(shell.className).toContain("h-[100dvh]");
    expect(shell.className).toContain("min-h-0");
    expect(shell.className).toContain("overflow-hidden");
    expect(content.className).toContain("grid-cols-1");
    expect(content.className).toContain("lg:grid-cols-[264px_minmax(0,1fr)_440px]");

    for (const node of Array.from(shell.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      // The underlying tab group is the one sanctioned inner scroller (D4):
      // flex-nowrap + overflow-x-auto + hidden scrollbar, like OptionsNav.
      // Every other node keeps the no-page-horizontal-scroll ban.
      const isTabScroller = node.getAttribute("aria-label") === "Underlying";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-auto", "overflow-x-scroll"]) {
        if (isTabScroller && banned.startsWith("overflow-x")) continue;
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
    const chainBox = screen.getByTestId("option-chain-grid").parentElement?.className ?? "";
    // Ready state is byte-identical apart from the box testid: same element
    // the loading/error branches reserve, and no skeleton/loading surface.
    expect(screen.getByTestId("workspace-chain-box")).toBe(
      screen.getByTestId("option-chain-grid").parentElement,
    );
    expect(screen.queryByTestId("chain-skeleton-row-0")).not.toBeInTheDocument();
    expect(screen.queryByTestId("workspace-chain-loading")).not.toBeInTheDocument();
    expect(chainBox).toContain("h-[360px]");
    expect(chainBox).toContain("lg:h-auto");
    expect(chainBox).toContain("lg:flex-1");
    // Mobile (<lg): legs + order before chain; desktop: chain → legs → order.
    expect(chainBox.split(/\s+/)).toContain("order-3");
    expect(chainBox.split(/\s+/)).toContain("lg:order-1");
    const legBox = screen.getByTestId("leg-editor").parentElement?.className ?? "";
    expect(legBox).toContain("h-[260px]");
    expect(legBox).toContain("lg:h-auto");
    expect(legBox).toContain("lg:flex-1");
    expect(legBox.split(/\s+/)).toContain("order-1");
    expect(legBox.split(/\s+/)).toContain("lg:order-2");

    const centerClasses = screen.getByTestId("options-workspace-center-slot").className.split(/\s+/);
    // Build centre sizes to content on mobile via automatic minimum (the old
    // fixed floor sat below the content height and collapsed the row), so
    // there is no mobile min-height token; every min-h-* token is lg:-prefixed.
    expect(centerClasses).not.toContain("min-h-[340px]");
    expect(centerClasses).not.toContain("min-h-[260px]");
    expect(centerClasses).not.toContain("min-h-max");
    expect(centerClasses.filter((name) => name.includes("min-h-"))).toEqual(["lg:min-h-0"]);
    expect(centerClasses).toContain("flex");
    expect(centerClasses).toContain("flex-col");
    expect(centerClasses).toContain("lg:min-h-0");
    expect(centerClasses).not.toContain("lg:block");
  });

  it.each([1600, 390])("lays out the toolbar selectors at %ipx without clipping the expiry", async (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const toolbar = screen.getByTestId("options-toolbar");
    const meta = screen.getByTestId("options-toolbar-meta");
    const selectors = screen.getByTestId("options-toolbar-selectors");
    const expiry = screen.getByTestId("workspace-expiry-select");
    const toolbarClasses = toolbar.className.split(/\s+/);
    const metaClasses = meta.className.split(/\s+/);
    const selectorClasses = selectors.className.split(/\s+/);

    expect(toolbarClasses).toContain("lg:flex-nowrap");
    expect(toolbarClasses).not.toContain("overflow-hidden");
    expect(metaClasses).not.toContain("lg:flex-nowrap");
    expect(metaClasses).toContain("flex-wrap");
    expect(selectorClasses).toContain("lg:w-auto");
    expect(toolbar).toContainElement(meta);
    expect(toolbar).toContainElement(selectors);

    // Underlying is a segmented tab group now, not a select.
    expect(screen.queryByTestId("workspace-underlying-select")).not.toBeInTheDocument();
    for (const value of ["NIFTY", "BANKNIFTY", "FINNIFTY"]) {
      const tab = screen.getByTestId(`workspace-underlying-tab-${value}`);
      expect(tab.className.split(/\s+/)).toContain("min-h-[34px]");
      expect(tab).toHaveAttribute("aria-pressed", value === "NIFTY" ? "true" : "false");
      // D4: tabs never shrink or wrap mid-group; the group scrolls instead.
      expect(tab.className.split(/\s+/)).toContain("shrink-0");
      expect(tab.className.split(/\s+/)).toContain("whitespace-nowrap");
      // tab → group (role=group) → flex cell. D4: the cell owns a full
      // mobile row (basis-full) so FINNIFTY cannot orphan and the Replay
      // CTA (next row, with expiry) can never reflow the tabs.
      const cellClasses = (tab.parentElement?.parentElement?.className ?? "").split(/\s+/);
      expect(cellClasses).toContain("min-w-0");
      expect(cellClasses).toContain("basis-full");
      expect(cellClasses).toContain("lg:basis-auto");
      expect(cellClasses).toContain("lg:flex-none");
    }
    const tabGroup = screen.getByTestId("workspace-underlying-tab-NIFTY").parentElement!;
    expect(tabGroup).toHaveAttribute("aria-label", "Underlying");
    const groupClasses = (tabGroup.className ?? "").split(/\s+/);
    expect(groupClasses).toContain("flex-nowrap");
    expect(groupClasses).not.toContain("flex-wrap");
    expect(groupClasses).toContain("overflow-x-auto");
    expect(groupClasses).toContain("[&::-webkit-scrollbar]:hidden");

    const expiryClasses = expiry.className.split(/\s+/);
    expect(expiryClasses).toContain("w-[140px]");
    expect(expiry.style.width).toBe("");
    const expiryCellClasses = (expiry.parentElement?.className ?? "").split(/\s+/);
    expect(expiryCellClasses).toContain("min-w-0");
    expect(expiryCellClasses).toContain("flex-1");
    expect(expiryCellClasses).toContain("lg:flex-none");

    expect(within(expiry).getByRole("combobox")).toHaveValue(EXPIRY);
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("27 NOV");
    const asOf = screen.getByTestId("options-toolbar-as-of");
    // Human label in the row, exact ISO kept for debugging in the tooltip.
    expect(asOf).toHaveTextContent("IST");
    expect(asOf).not.toHaveTextContent("2026-11-27T09:15:00+05:30");
    expect(asOf).toHaveAttribute("title", "2026-11-27T09:15:00+05:30");

    if (width < 1024) {
      expect(toolbarClasses).toContain("flex-wrap");
      expect(metaClasses).toContain("flex-wrap");
      expect(selectorClasses).toContain("w-full");
      // Meta and selectors sit in the toolbar's two direct-child boxes,
      // meta's box first in DOM order.
      const metaBox = meta.parentElement!;
      const selectorsBox = selectors.parentElement!;
      expect(Array.from(toolbar.children).indexOf(metaBox)).toBeLessThan(
        Array.from(toolbar.children).indexOf(selectorsBox),
      );
    } else {
      expect(selectorClasses).toContain("lg:shrink-0");
      expect(
        screen.getByTestId("workspace-underlying-tab-NIFTY").className.split(/\s+/),
      ).toContain("min-h-[34px]");
      expect(expiry.className.split(/\s+/)).toContain("w-[140px]");
    }
  });

  it("passes chain hero fields to the toolbar (spot change, dte, atmIv, expected move)", async () => {
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    // chain(): spotChangePct 0.4, atmIv 15; listing(): dteDays 7 for EXPIRY.
    expect(screen.getByTestId("options-toolbar-spot-change")).toHaveTextContent("+0.40%");
    expect(screen.getByTestId("options-toolbar-dte")).toHaveTextContent("7d");
    expect(screen.getByTestId("options-toolbar-iv")).toHaveTextContent("15%");
    expect(screen.getByTestId("options-toolbar-expected-move")).toHaveTextContent("±1σ ₹350");
  });

  it("omits hero toolbar segments when the chain hero fields are null", async () => {
    mocks.fetchChain.mockResolvedValueOnce({
      ...chain(),
      spotChangePct: null,
      atmIv: null,
      expectedMove: null,
    });
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    expect(screen.queryByTestId("options-toolbar-spot-change")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-iv")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-expected-move")).not.toBeInTheDocument();
    // dte comes from the listing, not the chain, so it stays.
    expect(screen.getByTestId("options-toolbar-dte")).toHaveTextContent("7d");
  });

  it("switches underlying from a segmented tab and mirrors it to the URL", async () => {
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("workspace-underlying-tab-BANKNIFTY")).toHaveAttribute("aria-pressed", "false");
    // Clicking the active tab is a no-op: no second chain fetch.
    const chainCalls = mocks.fetchChain.mock.calls.length;
    fireEvent.click(screen.getByTestId("workspace-underlying-tab-NIFTY"));
    expect(mocks.fetchChain.mock.calls.length).toBe(chainCalls);

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-BANKNIFTY"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("BANKNIFTY"));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("underlying")).toBe("BANKNIFTY"),
    );
    expect(screen.getByTestId("workspace-underlying-tab-BANKNIFTY")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "false");
    expect(mocks.fetchUnderlying).toHaveBeenCalledWith("BANKNIFTY", expect.any(AbortSignal));
  });

  it("renders five index tabs from the fetched underlyings, in backend order", async () => {
    renderContainer(makeStore());
    await waitFor(() => expect(screen.getByTestId("workspace-underlying-tab-SENSEX")).toBeInTheDocument());

    const tabs = screen
      .getAllByTestId(/^workspace-underlying-tab-/)
      .map((el) => el.getAttribute("data-testid"));
    expect(tabs).toEqual([
      "workspace-underlying-tab-NIFTY",
      "workspace-underlying-tab-BANKNIFTY",
      "workspace-underlying-tab-FINNIFTY",
      "workspace-underlying-tab-MIDCPNIFTY",
      "workspace-underlying-tab-SENSEX",
    ]);
    expect(screen.getByTestId("workspace-underlying-tab-MIDCPNIFTY")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "true");
  });

  it("clicking the SENSEX tab switches underlying, mirrors to URL and clears legs", async () => {
    mocks.fetchUnderlying.mockImplementation((symbolValue: string) =>
      Promise.resolve({ ...listing(), symbol: symbolValue }),
    );
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("workspace-underlying-tab-SENSEX")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(store.state().strategy.legs).toHaveLength(1);

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-SENSEX"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("SENSEX"));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("underlying")).toBe("SENSEX"),
    );
    expect(store.state().strategy.legs).toEqual([]);
    expect(screen.getByTestId("workspace-underlying-tab-SENSEX")).toHaveAttribute("aria-pressed", "true");
    expect(mocks.fetchUnderlying).toHaveBeenCalledWith("SENSEX", expect.any(AbortSignal));
    // A tab index is not a stock: the search field stays empty for it.
    expect(screen.getByTestId("workspace-underlying-search")).toHaveValue("");
  });

  it("fetched stock entries never become tabs (index keys only)", async () => {
    mocks.fetchUnderlyings.mockResolvedValue([
      ...INDEX_ENTRIES,
      {
        symbol: "RELIANCE",
        name: "Reliance Industries",
        instrumentKey: "NSE_EQ|INE002A01018",
        lotSize: 1,
        tickSize: 0.05,
      },
    ]);
    renderContainer(makeStore());
    await waitFor(() => expect(screen.getByTestId("workspace-underlying-tab-SENSEX")).toBeInTheDocument());

    expect(screen.queryByTestId("workspace-underlying-tab-RELIANCE")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^workspace-underlying-tab-/)).toHaveLength(5);
  });

  it("keeps the three hard-coded tabs when the underlyings fetch rejects", async () => {
    mocks.fetchUnderlyings.mockRejectedValueOnce(new Error("underlyings down"));
    renderContainer(makeStore());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    expect(screen.getAllByTestId(/^workspace-underlying-tab-/)).toHaveLength(3);
    expect(screen.queryByTestId("workspace-underlying-tab-SENSEX")).not.toBeInTheDocument();
    expect(screen.queryByTestId("workspace-underlying-tab-MIDCPNIFTY")).not.toBeInTheDocument();
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("workspace-chain-error")).not.toBeInTheDocument();
  });

  it("switching underlying tab clears legs and resets the structure", async () => {
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(store.state().strategy.legs).toHaveLength(1);
    store.setSelection({ legId: store.state().strategy.legs[0]!.id, strike: 25000 });

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-BANKNIFTY"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("BANKNIFTY"));
    // Strikes belong to one underlying: a switch starts a clean structure
    // instead of retagging NIFTY strikes as BANKNIFTY legs.
    expect(store.state().strategy.legs).toEqual([]);
    expect(store.state().strategy.name).toBe("Custom");
    expect(store.state().selection.legId).toBeUndefined();
    expect(screen.getByTestId("leg-empty")).toBeInTheDocument();
  });

  it("clicking the active underlying tab keeps legs (no-op switch)", async () => {
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const chainCalls = mocks.fetchChain.mock.calls.length;
    fireEvent.click(screen.getByTestId("workspace-underlying-tab-NIFTY"));

    expect(store.state().strategy.legs).toHaveLength(1);
    expect(mocks.fetchChain.mock.calls.length).toBe(chainCalls);
  });

  it("selecting a stock from search clears the index legs", async () => {
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.input(screen.getByTestId("workspace-underlying-search"), { target: { value: "RELI" } });
    fireEvent.click(await screen.findByTestId("workspace-underlying-search-option-RELIANCE"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("RELIANCE"));
    expect(store.state().strategy.legs).toEqual([]);
    expect(screen.getByTestId("leg-empty")).toBeInTheDocument();
  });

  it("switching the expiry view keeps legs (legs carry their own expiries)", async () => {
    mocks.fetchUnderlying.mockResolvedValue({
      ...listing(),
      expiries: [
        { date: EXPIRY, weekly: true, dteDays: 7, lotSize: 75, tickSize: 0.05 },
        { date: "2026-12-04", weekly: true, dteDays: 14, lotSize: 75, tickSize: 0.05 },
      ],
    });
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    selectValue("workspace-expiry-select", "2026-12-04");

    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(2));
    expect(store.state().strategy.legs).toHaveLength(1);
  });

  it("deep link with matching underlying and legs in s= preserves legs on load", async () => {
    const incoming = createDefaultOptionsWorkspaceState();
    incoming.strategy.underlying = "NIFTY";
    incoming.strategy.legs = [
      {
        id: "leg-deep-link",
        symbol: "NIFTY",
        expiry: EXPIRY,
        strike: 25000,
        right: "C",
        side: "buy",
        qty: 1,
        multiplier: 75,
      },
    ];
    window.history.replaceState(
      null,
      "",
      `/options?s=${encodeOptionsWorkspace(incoming)}&underlying=NIFTY`,
    );
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    expect(store.state().strategy.legs).toHaveLength(1);
    expect(screen.queryByTestId("leg-empty")).not.toBeInTheDocument();
  });

  it("deep link to a different underlying clears saved legs instead of retagging them", async () => {
    window.history.replaceState(null, "", "/options?underlying=BANKNIFTY");
    const store = storeWithLegs();
    renderContainer(store);
    await waitFor(() => expect(store.state().strategy.underlying).toBe("BANKNIFTY"));

    expect(store.state().strategy.legs).toEqual([]);
    expect(screen.getByTestId("leg-empty")).toBeInTheDocument();
  });

  it("renders the F&O stock search beside the index tabs in the index state too", async () => {
    renderContainer(makeStore());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const search = screen.getByTestId("workspace-underlying-search");
    expect(search).toHaveAttribute("placeholder", "Index or F&O stock");
    expect(search).toHaveValue("");
    // sm field (30px) matches the sm expiry select beside the 34px tabs.
    expect((search as HTMLElement).style.height).toBe("30px");
    // 160px field keeps the right cluster narrow enough at 1600 that the
    // hero meta stays on two lines even with the Replay CTA present.
    expect((screen.getByTestId("workspace-underlying-search-wrap") as HTMLElement).style.width).toBe(
      "160px",
    );
    // Always rendered (no mount/unmount reflow between index and stock): its
    // cell owns a full mobile row and sits inline on desktop, like the tabs.
    const cellClasses = (
      screen.getByTestId("workspace-underlying-search-wrap").parentElement?.parentElement?.className ?? ""
    ).split(/\s+/);
    expect(cellClasses).toContain("basis-full");
    expect(cellClasses).toContain("lg:basis-auto");
    expect(cellClasses).toContain("lg:flex-none");
    expect(screen.getByRole("group", { name: "Search F&O stocks" })).toContainElement(search);
  });

  it("typing in the F&O search without selecting does not change the underlying", async () => {
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const underlyingCalls = mocks.fetchUnderlying.mock.calls.length;
    fireEvent.input(screen.getByTestId("workspace-underlying-search"), { target: { value: "RELI" } });

    // fnoOnly reaches the symbols API as the third argument.
    await waitFor(() => expect(mocks.searchSymbols).toHaveBeenCalledWith("RELI", 10, true));
    expect(store.state().strategy.underlying).toBe("NIFTY");
    expect(mocks.fetchUnderlying.mock.calls.length).toBe(underlyingCalls);
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "true");
  });

  it("selecting an F&O stock switches the underlying and unpresses every index tab", async () => {
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.input(screen.getByTestId("workspace-underlying-search"), { target: { value: "RELI" } });
    fireEvent.click(await screen.findByTestId("workspace-underlying-search-option-RELIANCE"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("RELIANCE"));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("underlying")).toBe("RELIANCE"),
    );
    expect(mocks.fetchUnderlying).toHaveBeenCalledWith("RELIANCE", expect.any(AbortSignal));
    for (const value of ["NIFTY", "BANKNIFTY", "FINNIFTY"]) {
      expect(screen.getByTestId(`workspace-underlying-tab-${value}`)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
    expect(screen.getByTestId("workspace-underlying-search")).toHaveValue("RELIANCE");
  });

  it("loads a stock underlying from ?underlying=RELIANCE with tabs unpressed and search showing it", async () => {
    mocks.fetchUnderlying.mockImplementation((symbolValue: string) =>
      Promise.resolve({ ...listing(), symbol: symbolValue }),
    );
    window.history.replaceState(null, "", "/options?underlying=RELIANCE");
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    expect(store.state().strategy.underlying).toBe("RELIANCE");
    expect(mocks.fetchUnderlying).toHaveBeenCalledWith("RELIANCE", expect.any(AbortSignal));
    for (const value of ["NIFTY", "BANKNIFTY", "FINNIFTY"]) {
      expect(screen.getByTestId(`workspace-underlying-tab-${value}`)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
    expect(screen.getByTestId("workspace-underlying-search")).toHaveValue("RELIANCE");
  });

  it("clicking an index tab from a stock underlying returns to the index and clears the search", async () => {
    mocks.fetchUnderlying.mockImplementation((symbolValue: string) =>
      Promise.resolve({ ...listing(), symbol: symbolValue }),
    );
    window.history.replaceState(null, "", "/options?underlying=RELIANCE");
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(screen.getByTestId("workspace-underlying-search")).toHaveValue("RELIANCE");

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-NIFTY"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("NIFTY"));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("underlying")).toBe("NIFTY"),
    );
    expect(screen.getByTestId("workspace-underlying-tab-NIFTY")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("workspace-underlying-search")).toHaveValue("");
  });

  it("keeps the payoff chart and all three toggles usable at 390", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const center = screen.getByTestId("options-workspace-center-slot");
    expect(center).toContainElement(screen.getByTestId("payoff-panel"));
    expect(screen.getByTestId("payoff-graph")).toBeInTheDocument();
    for (const id of ["payoff-toggle-payoff", "payoff-toggle-heatmap", "payoff-toggle-table"]) {
      expect(screen.getByTestId(id)).toBeEnabled();
    }

    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(screen.getByTestId("payoff-heatmap-grid")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    expect(screen.getByTestId("payoff-surface-table")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("payoff-toggle-payoff"));
    expect(screen.getByTestId("payoff-graph")).toBeInTheDocument();
  });

  it("keeps order actions in the right rail and risk stats in the payoff footer at 390", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const content = screen.getByTestId("options-workspace-content");
    const right = screen.getByTestId("options-workspace-right-slot");
    expect(content).toContainElement(right);
    await waitFor(() => expect(right).toContainElement(screen.getByTestId("workspace-order-ticket")));
    // No bottom slot at all in build view: the shell renders its bottom
    // wrapper only when a `bottom` prop is passed, and the container passes none.
    expect(screen.queryByTestId("options-workspace-bottom-slot")).not.toBeInTheDocument();
    // The standalone bottom RiskStrip is gone; the payoff footer grid is the one strip.
    expect(screen.queryByTestId("risk-strip")).not.toBeInTheDocument();
    expect(screen.getByTestId("payoff-panel")).toContainElement(screen.getByTestId("payoff-risk-strip"));
    expect(screen.getByTestId("payoff-risk-footer")).toContainElement(screen.getByTestId("payoff-risk-strip"));
    expect(screen.getByTestId("order-submit")).toBeEnabled();
    // Mobile order inside the rail: legs (1) → order (2) → chain (3).
    const orderWrapClasses = (
      screen.getByTestId("workspace-order-ticket").parentElement?.className ?? ""
    ).split(/\s+/);
    expect(orderWrapClasses).toContain("order-2");
    expect(orderWrapClasses).toContain("lg:order-3");
  });

  it("seeds the replay preview from canonical legs with the newest recorded entry time", async () => {
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([
      recordedSession({ date: "2026-11-10" }),
      recordedSession({ date: futureDate() }),
      recordedSession({ date: "2026-11-17" }),
    ]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    await waitFor(() => expect(getOptionsPaperState().pendingOrder).not.toBeNull());
    expect(getOptionsPaperState().pendingOrder).toEqual({
      underlying: "NIFTY",
      expiry: EXPIRY,
      source: "replay",
      entryTs: "2026-11-17T09:15:00+05:30",
      legs: [{ action: "BUY", opt: "CE", strike: 25000, lots: 1, instrumentKey: "ce" }],
      atmIv: 15,
    });
    // Container seeding fetch once; ReplayPanel's mount clamp lookup is separate.
    expect(containerSessionCalls()).toBe(1);
    await waitFor(() => expect(screen.getByTestId("options-replay-panel")).toBeInTheDocument());
    await waitFor(() =>
      expect(mocks.previewReplay).toHaveBeenCalledWith(
        expect.objectContaining({ source: "replay", entryTs: "2026-11-17T09:15:00+05:30" }),
      ),
    );
  });

  it("shows payoff footer risk stats in build and hides them in replay", async () => {
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([recordedSession()]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    // Build view: the payoff-footer RiskStrip grid is the only risk strip.
    expect(screen.getByTestId("payoff-risk-strip")).toBeInTheDocument();
    expect(screen.queryByTestId("risk-strip")).not.toBeInTheDocument();
    expect(screen.getByTestId("payoff-hero-pop")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    await waitFor(() => expect(screen.getByTestId("options-replay-panel")).toBeInTheDocument());
    // Replay view: neither the payoff footer nor the static greeks strip
    // inside ReplayWorkspace renders — only playhead-driven KPIs remain.
    expect(screen.queryByTestId("payoff-risk-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("risk-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("risk-pop")).not.toBeInTheDocument();
    expect(screen.queryByTestId("replay-workspace-greeks")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("POP flat vol");

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    await waitFor(() => expect(screen.getByTestId("payoff-risk-strip")).toBeInTheDocument());
  });

  it("shows a Build empty state instead of the replay self-link when there are no legs", async () => {
    renderContainer();
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    const panel = screen.getByTestId("workspace-replay-empty");
    expect(panel).toHaveTextContent("Build a structure to replay");
    expect(panel).toHaveTextContent("Replay needs a recorded chain session.");
    for (const cls of ["h-full", "min-h-[180px]", "flex-col", "items-center", "justify-center"]) {
      expect(panel.className).toContain(cls);
    }
    expect(screen.getByTestId("workspace-state-action")).toHaveTextContent("Build");
    expect(screen.queryByTestId("options-replay-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("replay-open-dock")).not.toBeInTheDocument();
    expect(mocks.fetchReplaySessions).not.toHaveBeenCalled();
    expect(mocks.previewReplay).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("workspace-state-action"));
    expect(screen.getByTestId("payoff-panel")).toBeInTheDocument();
  });

  it("does not invent an entry time when no recorded session qualifies", async () => {
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([recordedSession({ date: futureDate() })]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    await waitFor(() =>
      expect(screen.getByTestId("workspace-replay-empty")).toHaveTextContent("No recorded session for NIFTY"),
    );
    const detail = screen.getByTestId("workspace-replay-empty-detail");
    expect(detail).toHaveTextContent("Replay needs a recorded chain session.");
    expect(detail.className).toContain("break-words");
    expect(getOptionsPaperState().pendingOrder).toBeNull();
    expect(mocks.previewReplay).not.toHaveBeenCalled();
    expect(screen.queryByTestId("options-replay-panel")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("workspace-state-action"));
    expect(store.state().view).toBe("build");
  });

  it("shows a centered loading panel while recorded sessions are looked up", async () => {
    mocks.fetchReplaySessions.mockImplementationOnce(() => new Promise(() => undefined));
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    const panel = screen.getByTestId("workspace-replay-empty");
    expect(panel).toHaveTextContent("Loading recorded sessions");
    expect(panel.className).toContain("items-center");
    expect(panel.className).toContain("justify-center");
    expect(screen.queryByTestId("workspace-replay-empty-detail")).not.toBeInTheDocument();
    expect(screen.getByTestId("workspace-state-action")).toHaveTextContent("Build");
  });

  it("shows the lookup error detail in the replay empty panel", async () => {
    mocks.fetchReplaySessions.mockRejectedValueOnce(new Error("Sessions unavailable (HTTP 503)"));
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    await waitFor(() =>
      expect(screen.getByTestId("workspace-replay-empty")).toHaveTextContent("No recorded session for NIFTY"),
    );
    const detail = screen.getByTestId("workspace-replay-empty-detail");
    expect(detail).toHaveTextContent("Sessions unavailable (HTTP 503)");
    expect(detail.className).toContain("break-words");
    expect(screen.queryByTestId("options-replay-panel")).not.toBeInTheDocument();
  });

  it("caches the session lookup across tab switches and leg edits, refetching on underlying change", async () => {
    const store = storeWithLegs();
    mocks.fetchUnderlying.mockImplementation((symbolValue: string) =>
      Promise.resolve({ ...listing(), symbol: symbolValue }),
    );
    mocks.fetchReplaySessions.mockResolvedValue([
      recordedSession(),
      recordedSession({ underlying: "BANKNIFTY" }),
    ]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    await waitFor(() => expect(getOptionsPaperState().pendingOrder?.underlying).toBe("NIFTY"));
    expect(containerSessionCalls()).toBe(1);

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    store.updateLeg(store.state().strategy.legs[0].id, { qty: 2 });
    expect(containerSessionCalls()).toBe(1);

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-BANKNIFTY"));
    // The switch cleared the NIFTY legs; a rebuilt BANKNIFTY leg re-seeds replay.
    expect(store.state().strategy.legs).toEqual([]);
    store.addLeg({
      symbol: "BANKNIFTY",
      expiry: EXPIRY,
      strike: 50000,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 75,
    });
    await waitFor(() => expect(getOptionsPaperState().pendingOrder?.underlying).toBe("BANKNIFTY"));
    expect(containerSessionCalls()).toBe(2);
    expect(getOptionsPaperState().pendingOrder?.legs[0].lots).toBe(1);

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-NIFTY"));
    store.addLeg({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 25000,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 75,
    });
    await waitFor(() => expect(getOptionsPaperState().pendingOrder?.underlying).toBe("NIFTY"));
    expect(containerSessionCalls()).toBe(3);
  });

  it("aborts an in-flight session fetch on unmount", async () => {
    let sessionSignal: AbortSignal | undefined;
    mocks.fetchReplaySessions.mockImplementation((signal?: AbortSignal) => {
      sessionSignal = signal;
      return new Promise(() => undefined);
    });
    const mounted = renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    await waitFor(() => expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(1));
    expect(sessionSignal?.aborted).toBe(false);

    mounted.unmount();
    expect(sessionSignal?.aborted).toBe(true);
  });

  it("clears a workspace-seeded preview when leaving replay", async () => {
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([recordedSession()]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    await waitFor(() => expect(getOptionsPaperState().pendingOrder).not.toBeNull());

    fireEvent.click(screen.getByTestId("options-view-tab-build"));

    await waitFor(() => expect(getOptionsPaperState().pendingOrder).toBeNull());
  });

  it("does not clear a pending order that existed on mount", async () => {
    const existing: OptionPaperPendingOrder = {
      underlying: "NIFTY",
      expiry: EXPIRY,
      source: "replay",
      entryTs: "2026-11-17T09:15:00+05:30",
      legs: [{ action: "BUY", opt: "CE", strike: 25000, lots: 1, instrumentKey: "ce" }],
      atmIv: 15,
    };
    setPendingOrder(existing);
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([recordedSession()]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    await waitFor(() => expect(screen.getByTestId("options-replay-panel")).toBeInTheDocument());
    expect(getOptionsPaperState().pendingOrder).toBe(existing);

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    expect(getOptionsPaperState().pendingOrder).toBe(existing);
  });

  it("lets an explicit ?expiry= override a saved leg's expiry", () => {
    const saved = createDefaultOptionsWorkspaceState();
    saved.strategy.underlying = "NIFTY";
    saved.strategy.legs = [
      {
        id: "saved-leg",
        symbol: "NIFTY",
        expiry: "2026-12-24",
        strike: 25000,
        right: "C",
        side: "buy",
        qty: 1,
        multiplier: 75,
      },
    ];
    const store = createOptionsWorkspace({ urlEncoded: null, persist: false, initialState: saved });
    // Same underlying as the saved leg: the expiry override retags the leg's
    // expiry. A different underlying would clear the legs instead (switch rule).
    window.history.replaceState(null, "", "/options?expiry=2026-12-04&underlying=NIFTY&view=analytics&foo=bar");

    renderContainer(store);

    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("4 DEC");
    expect(store.state().strategy.legs[0].expiry).toBe("2026-12-04");
    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("NIFTY");
    expect(screen.getByTestId("options-view-tab-analytics")).toHaveAttribute("aria-selected", "true");
    expect(new URLSearchParams(window.location.search).get("foo")).toBe("bar");
  });

  it("mirrors the expiry with zero legs and keeps it across a reload", async () => {
    mocks.fetchUnderlying.mockResolvedValueOnce({
      ...listing(),
      expiries: [
        { date: EXPIRY, weekly: true, dteDays: 7, lotSize: 75, tickSize: 0.05 },
        { date: "2026-12-04", weekly: true, dteDays: 14, lotSize: 75, tickSize: 0.05 },
      ],
    });
    window.history.replaceState(null, "", "/options?foo=bar");
    renderContainer(makeStore());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    selectValue("workspace-expiry-select", "2026-12-04");

    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("expiry")).toBe("2026-12-04"),
    );
    const params = new URLSearchParams(window.location.search);
    expect(params.get("foo")).toBe("bar");
    expect(params.get("underlying")).toBe("NIFTY");
    expect(params.get("view")).toBe("build");
    expect(decodeOptionsWorkspace(params.get("s"))?.strategy.legs).toHaveLength(0);

    cleanup();
    const reloaded = createOptionsWorkspace({ urlEncoded: params.get("s"), persist: false });
    window.history.replaceState(null, "", `/options?${params.toString()}`);
    renderContainer(reloaded);
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("4 DEC");
  });

  it("ignores a late chain response after an expiry switch", async () => {
    let resolveOld: ((value: ReturnType<typeof chain>) => void) | undefined;
    const oldSignal = vi.fn();
    mocks.fetchUnderlying.mockResolvedValue({
      ...listing(),
      expiries: [
        { date: EXPIRY, weekly: true, dteDays: 7, lotSize: 75, tickSize: 0.05 },
        { date: "2026-12-04", weekly: true, dteDays: 14, lotSize: 75, tickSize: 0.05 },
      ],
    });
    mocks.fetchChain.mockImplementationOnce((_symbol: string, _expiry: string, signal?: AbortSignal) => {
      oldSignal(signal);
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    });
    renderContainer();
    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(1));

    selectValue("workspace-expiry-select", "2026-12-04");

    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(2));
    expect((oldSignal.mock.calls[0][0] as AbortSignal).aborted).toBe(true);
    resolveOld?.(chain([{ strike: 99999, ltp: 1 }]));
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(screen.queryByTestId("chain-row-99999")).not.toBeInTheDocument();
  });

  it("clears as-of and chain-derived state before an underlying switch", async () => {
    const store = storeWithLegs();
    let resolveOld: ((value: ReturnType<typeof chain>) => void) | undefined;
    mocks.fetchChain.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOld = resolve;
    }));
    mocks.fetchUnderlying.mockImplementation((symbolValue: string) =>
      Promise.resolve({ ...listing(), symbol: symbolValue }),
    );
    renderContainer(store);
    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("workspace-underlying-tab-BANKNIFTY"));

    await waitFor(() => expect(store.state().strategy.underlying).toBe("BANKNIFTY"));
    expect(screen.queryByTestId("chain-row-25000")).not.toBeInTheDocument();
    // D6: cleared as-of omits the segment entirely (no "CHAIN AS OF —" dash).
    expect(screen.queryByTestId("options-toolbar-as-of")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-meta")).not.toHaveTextContent("Chain as of");
    expect(screen.queryByTestId("risk-delta-value")).not.toBeInTheDocument();
    resolveOld?.(chain([{ strike: 99999, ltp: 1 }]));
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(screen.queryByTestId("chain-row-99999")).not.toBeInTheDocument();
    // A fresh underlying fetch restored the chain timestamp segment.
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("IST");
  });

  it.each([
    ["open", "live"],
    ["pre_open", "delayed"],
    ["closed", "snapshot"],
  ])("maps API market state %s to toolbar %s", async (apiStatus, toolbarStatus) => {
    mocks.fetchUnderlying.mockResolvedValue({
      ...listing(),
      marketState: apiStatus as UnderlyingInfo["marketState"],
    });
    renderContainer();
    await waitFor(() =>
      expect(screen.getByTestId("options-toolbar-status")).toHaveAttribute("data-status", toolbarStatus),
    );
    expect(screen.getByTestId("options-toolbar-status")).not.toHaveTextContent("pre_open");
  });

  it("prices each leg from its chain quote with the symbol lot size", async () => {
    const base = createDefaultOptionsWorkspaceState();
    const store = createOptionsWorkspace({
      urlEncoded: null,
      persist: false,
      initialState: {
        ...base,
        strategy: {
          ...base.strategy,
          underlying: "BANKNIFTY",
          legs: [
            {
              id: "leg-a",
              symbol: "BANKNIFTY",
              expiry: EXPIRY,
              strike: 50000,
              right: "C",
              side: "buy",
              qty: 1,
              multiplier: 25,
            },
            {
              id: "leg-b",
              symbol: "BANKNIFTY",
              expiry: EXPIRY,
              strike: 50100,
              right: "C",
              side: "sell",
              qty: 1,
              multiplier: 25,
            },
          ],
        },
      },
    });
    mocks.fetchUnderlying.mockResolvedValue({
      ...listing(),
      symbol: "BANKNIFTY",
      spot: 50000,
      expiries: [{ date: EXPIRY, weekly: true, dteDays: 7, lotSize: 25, tickSize: 0.05 }],
      defaultExpiry: EXPIRY,
    });
    mocks.fetchChain.mockResolvedValue(
      chain([
        { strike: 50000, ltp: 12, bid: 11, ask: 13 },
        { strike: 50100, ltp: 7, bid: 6, ask: 7 },
      ]),
    );
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("order-leg-price-leg-a")).toHaveTextContent("12.00"));
    expect(screen.getByTestId("order-leg-price-leg-b")).toHaveTextContent("7.00");

    selectValue("order-price-mode", "bid-ask");

    expect(screen.getByTestId("order-leg-price-leg-a")).toHaveTextContent("11.00 / 13.00 → 13.00");
    expect(screen.getByTestId("order-leg-price-leg-b")).toHaveTextContent("6.00 / 7.00 → 6.00");
    expect(screen.getByTestId("order-estimate")).toHaveTextContent(formatCurrencyCompact(175));
    expect(screen.getByTestId("order-costs")).toHaveTextContent(
      formatCurrencyCompact(60 + 25 * 6 * 0.0015),
    );
    fireEvent.click(screen.getByTestId("order-submit"));
    await waitFor(() => expect(mocks.placeOrder).toHaveBeenCalledTimes(1));
    expect(mocks.placeOrder.mock.calls[0][0]).toMatchObject({
      underlying: "BANKNIFTY",
      legs: [
        { action: "BUY", opt: "CE", strike: 50000, premium: 13, lots: 1 },
        { action: "SELL", opt: "CE", strike: 50100, premium: 6, lots: 1 },
      ],
    });
  });

  it("payoff columns are the leg/selected expiries only, not every listing expiry", async () => {
    // A long listing (weekly expiries spilling years out) must not become
    // payoff columns: the leg sits on EXPIRY, which is also the selected view
    // expiry, so the table has exactly one dated column.
    mocks.fetchUnderlying.mockResolvedValue({
      ...listing(),
      expiries: [
        EXPIRY,
        "2026-12-04",
        "2026-12-11",
        "2026-12-18",
        "2026-12-25",
        "2027-01-01",
        "2027-01-08",
        "2027-01-15",
      ].map((date, index) => ({
        date,
        weekly: true,
        dteDays: 7 * (index + 1),
        lotSize: 75,
        tickSize: 0.05,
      })),
    });
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    const headers = screen.getByTestId("payoff-surface-table").querySelectorAll("thead th");
    expect(headers).toHaveLength(2);
    expect(headers[1]?.textContent).toContain("27 Nov");
  });

  it("replaces store state on popstate without pushing a new history entry", async () => {
    const store = makeStore();
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    const popped = createDefaultOptionsWorkspaceState();
    popped.view = "analytics";
    window.history.replaceState(
      null,
      "",
      `/options?s=${encodeOptionsWorkspace(popped)}&expiry=2026-12-04&foo=bar`,
    );
    const historyLength = window.history.length;

    window.dispatchEvent(new Event("popstate"));

    await waitFor(() => expect(screen.getByTestId("workspace-analytics")).toBeInTheDocument());
    expect(store.state().view).toBe("analytics");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("4 DEC");
    expect(window.history.length).toBe(historyLength);
    expect(new URLSearchParams(window.location.search).get("foo")).toBe("bar");
  });
});
