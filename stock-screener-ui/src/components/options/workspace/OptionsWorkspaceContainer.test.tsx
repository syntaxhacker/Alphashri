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
  fetchChain: vi.fn(),
  placeOrder: vi.fn(),
  fetchPositions: vi.fn(),
  loadAnalytics: vi.fn(),
  refreshAnalytics: vi.fn(),
  upsertPosition: vi.fn(),
  fetchReplaySessions: vi.fn(),
  previewReplay: vi.fn(),
}));

vi.mock("@/api/optionsDock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/optionsDock")>();
  return { ...actual, fetchUnderlying: mocks.fetchUnderlying, fetchChain: mocks.fetchChain };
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

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: chartStub,
    use: () => {},
    registerTheme: () => {},
    graphic: {},
  }),
}));

const EXPIRY = "2026-11-27";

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

beforeEach(() => {
  window.history.replaceState(null, "", "/options");
  localStorage.clear();
  vi.clearAllMocks();
  mocks.fetchUnderlying.mockResolvedValue(listing());
  mocks.fetchChain.mockResolvedValue(chain());
  mocks.fetchPositions.mockResolvedValue([]);
  mocks.placeOrder.mockResolvedValue({ dryRun: false, position: bookedPosition(), replay: null });
  mocks.loadAnalytics.mockResolvedValue(undefined);
  mocks.fetchReplaySessions.mockResolvedValue([]);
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
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-12-24");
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

    fireEvent.click(screen.getByTestId("workspace-replay-cta"));

    expect(screen.getByTestId("workspace-replay")).toBeInTheDocument();
  });

  it("shows one loading surface while the chain is in flight", async () => {
    mocks.fetchChain.mockImplementationOnce(() => new Promise(() => undefined));
    renderContainer();

    await waitFor(() => expect(mocks.fetchChain).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("workspace-chain-loading")).toHaveTextContent("Loading chain");
    expect(screen.queryByTestId("chain-grid-wide")).not.toBeInTheDocument();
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
    fireEvent.click(screen.getByTestId("workspace-state-action"));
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
    expect(content.className).toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");

    for (const node of Array.from(shell.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-auto", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
    const chainBox = screen.getByTestId("option-chain-grid").parentElement?.className ?? "";
    expect(chainBox).toContain("h-[360px]");
    expect(chainBox).toContain("lg:h-auto");
    expect(chainBox).toContain("lg:flex-1");
    const legBox = screen.getByTestId("leg-editor").parentElement?.className ?? "";
    expect(legBox).toContain("h-[260px]");
    expect(legBox).toContain("lg:h-auto");
    expect(legBox).toContain("lg:flex-1");

    const centerClasses = screen.getByTestId("options-workspace-center-slot").className.split(/\s+/);
    expect(centerClasses).toContain("min-h-[340px]");
    expect(centerClasses).not.toContain("min-h-[260px]");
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
    const underlying = screen.getByTestId("workspace-underlying-select");
    const expiry = screen.getByTestId("workspace-expiry-select");
    const toolbarClasses = toolbar.className.split(/\s+/);
    const metaClasses = meta.className.split(/\s+/);
    const selectorClasses = selectors.className.split(/\s+/);

    expect(toolbarClasses).toContain("xl:flex-nowrap");
    expect(toolbarClasses).not.toContain("overflow-hidden");
    expect(metaClasses).toContain("xl:flex-nowrap");
    expect(selectorClasses).toContain("lg:w-auto");
    expect(toolbar).toContainElement(meta);
    expect(toolbar).toContainElement(selectors);

    for (const select of [underlying, expiry]) {
      const classes = select.className.split(/\s+/);
      expect(classes).toContain("w-full");
      expect(select.style.width).toBe("");
      const cellClasses = (select.parentElement?.className ?? "").split(/\s+/);
      expect(cellClasses).toContain("min-w-0");
      expect(cellClasses).toContain("flex-1");
      expect(cellClasses).toContain("lg:flex-none");
    }
    expect(underlying.className.split(/\s+/)).toContain("lg:w-[104px]");
    expect(expiry.className.split(/\s+/)).toContain("lg:w-[128px]");

    expect(within(expiry).getByRole("combobox")).toHaveValue(EXPIRY);
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent(EXPIRY);
    const asOf = screen.getByTestId("options-toolbar-as-of");
    // Human label in the row, exact ISO kept for debugging in the tooltip.
    expect(asOf).toHaveTextContent("IST");
    expect(asOf).not.toHaveTextContent("2026-11-27T09:15:00+05:30");
    expect(asOf).toHaveAttribute("title", "2026-11-27T09:15:00+05:30");

    if (width < 1024) {
      expect(toolbarClasses).toContain("flex-wrap");
      expect(metaClasses).toContain("flex-wrap");
      expect(selectorClasses).toContain("w-full");
      expect(Array.from(toolbar.children).indexOf(meta)).toBeLessThan(
        Array.from(toolbar.children).indexOf(selectors),
      );
    } else {
      expect(selectorClasses).toContain("lg:shrink-0");
      expect(underlying.className.split(/\s+/)).toContain("lg:w-[104px]");
    }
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

  it("keeps the risk strip and order actions outside the 390 scroll container", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderContainer(storeWithLegs());
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());

    const root = screen.getByTestId("options-workspace-shell");
    const content = screen.getByTestId("options-workspace-content");
    const bottom = screen.getByTestId("options-workspace-bottom-slot");
    expect(bottom.parentElement).toBe(root);
    expect(content).not.toContainElement(bottom);
    expect(bottom).toContainElement(screen.getByTestId("risk-strip"));
    await waitFor(() => expect(bottom).toContainElement(screen.getByTestId("workspace-order-ticket")));
    expect(screen.getByTestId("order-submit")).toBeEnabled();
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
    expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("options-replay-panel")).toBeInTheDocument());
    expect(mocks.previewReplay).toHaveBeenCalledWith(
      expect.objectContaining({ source: "replay", entryTs: "2026-11-17T09:15:00+05:30" }),
    );
  });

  it("hides the static risk strip in replay view while keeping it in build", async () => {
    const store = storeWithLegs();
    mocks.fetchReplaySessions.mockResolvedValue([recordedSession()]);
    renderContainer(store);
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    // Build view: the bottom RiskStrip is present.
    expect(screen.getByTestId("risk-strip")).toBeInTheDocument();
    expect(screen.getByTestId("risk-pop")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));

    await waitFor(() => expect(screen.getByTestId("options-replay-panel")).toBeInTheDocument());
    // Replay view: neither the shell bottom strip nor the static greeks strip
    // inside ReplayWorkspace renders — only playhead-driven KPIs remain.
    expect(screen.queryByTestId("risk-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("risk-pop")).not.toBeInTheDocument();
    expect(screen.queryByTestId("replay-workspace-greeks")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("POP flat vol");

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    await waitFor(() => expect(screen.getByTestId("risk-strip")).toBeInTheDocument());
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
    expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("options-view-tab-build"));
    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    store.updateLeg(store.state().strategy.legs[0].id, { qty: 2 });
    expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(1);

    selectValue("workspace-underlying-select", "BANKNIFTY");
    await waitFor(() => expect(getOptionsPaperState().pendingOrder?.underlying).toBe("BANKNIFTY"));
    expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(2);
    expect(getOptionsPaperState().pendingOrder?.legs[0].lots).toBe(2);

    selectValue("workspace-underlying-select", "NIFTY");
    await waitFor(() => expect(getOptionsPaperState().pendingOrder?.underlying).toBe("NIFTY"));
    expect(mocks.fetchReplaySessions).toHaveBeenCalledTimes(3);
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
    window.history.replaceState(null, "", "/options?expiry=2026-12-04&underlying=BANKNIFTY&view=analytics&foo=bar");

    renderContainer(store);

    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-12-04");
    expect(store.state().strategy.legs[0].expiry).toBe("2026-12-04");
    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("BANKNIFTY");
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
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-12-04");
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

    selectValue("workspace-underlying-select", "BANKNIFTY");

    await waitFor(() => expect(store.state().strategy.underlying).toBe("BANKNIFTY"));
    expect(screen.queryByTestId("chain-row-25000")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("—");
    expect(screen.getByTestId("risk-delta-value")).not.toHaveTextContent("0.50");
    resolveOld?.(chain([{ strike: 99999, ltp: 1 }]));
    await waitFor(() => expect(screen.getByTestId("chain-row-25000")).toBeInTheDocument());
    expect(screen.queryByTestId("chain-row-99999")).not.toBeInTheDocument();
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
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("2026-12-04");
    expect(window.history.length).toBe(historyLength);
    expect(new URLSearchParams(window.location.search).get("foo")).toBe("bar");
  });
});
