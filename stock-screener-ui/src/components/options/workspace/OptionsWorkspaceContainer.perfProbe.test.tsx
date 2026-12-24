// @vitest-environment happy-dom
/**
 * PERF PROBE (lane 34): render cost of the Options workspace chain under a
 * refresh tick. A refresh re-parses the chain DTO, so every strike row arrives
 * as a fresh object even when no quote changed. Counts real DOM commits
 * (MutationObserver records inside the chain box), not wall time.
 *
 * Chain: 2 expiries x 40 strikes, expanded so every row is mounted. Each row
 * renders the wide ladder (7 quote fields per side + strike) and the narrow
 * ladder, so one rebuilt strike row is ~19 buttons.
 *
 * Pinned invariants after content-aware row reuse:
 * - an equal refresh writes nothing to the chain DOM;
 * - a 1-strike tick rebuilds exactly that strike's row;
 * - a 10-strike tick rebuilds exactly those 10 rows;
 * - an expiry switch still replaces every row with the new expiry's quotes.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemoryHistory, MemoryRouter, Route } from "@solidjs/router";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createOptionsWorkspace, type OptionsWorkspaceStore } from "@/state/optionsWorkspace";
import { createDefaultOptionsWorkspaceState } from "@/types/optionsWorkspace";
import type { UnderlyingInfo } from "@/api/optionsDock";
import type { OptionPaperPosition } from "@/types/optionsPaper";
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

const EXPIRY_A = "2026-11-27";
const EXPIRY_B = "2026-12-24";
const STRIKES = Array.from({ length: 40 }, (_, i) => 24800 + i * 50);

const INDEX_ENTRIES = [
  { symbol: "NIFTY", name: "Nifty 50", instrumentKey: "NSE_INDEX|Nifty 50", lotSize: 75, tickSize: 0.05 },
  { symbol: "BANKNIFTY", name: "Nifty Bank", instrumentKey: "NSE_INDEX|Nifty Bank", lotSize: 30, tickSize: 0.05 },
];

function listing(): UnderlyingInfo {
  return {
    symbol: "NIFTY",
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_INDEX|Nifty 50",
    spot: 25700,
    expiries: [
      { date: EXPIRY_A, weekly: true, dteDays: 7, lotSize: 75, tickSize: 0.05 },
      { date: EXPIRY_B, weekly: false, dteDays: 34, lotSize: 75, tickSize: 0.05 },
    ],
    defaultExpiry: EXPIRY_A,
    marketState: "open",
  };
}

interface TickOverrides {
  /** strike -> new ltp/oi applied to both legs. */
  changed?: Map<number, { ltp: number; oi: number }>;
  expiry?: string;
  spot?: number;
}

/**
 * One re-parsed chain frame. Every call builds brand-new objects (like the
 * JSON parse in the real client) even when the values are identical.
 */
function chainFrame({ changed, expiry = EXPIRY_A, spot = 25700 }: TickOverrides = {}) {
  const base = expiry === EXPIRY_A ? 0 : 500;
  return {
    expiry,
    spot,
    pcr: 1,
    atmIv: 15,
    spotChangePct: 0.4,
    expectedMove: { upper: 26000, lower: 25400, range: 600 },
    asOf: "2026-11-27T09:15:00+05:30",
    rows: STRIKES.map((strike, i) => {
      const tick = changed?.get(strike);
      const leg = (side: "ce" | "pe") => ({
        ltp: (tick ? tick.ltp : 100 + i) + (side === "pe" ? 20 : 0),
        oi: (tick ? tick.oi : 1000 + i * 10) + (side === "pe" ? 5 : 0),
        prevOi: 900 + i * 10,
        volume: 50 + i,
        iv: 15 + (i % 5),
        delta: side === "ce" ? 0.5 : -0.4,
        gamma: 0.01,
        theta: -1,
        vega: 2,
        pop: null,
        bid: 99 + i,
        ask: 101 + i,
        instrumentKey: `${side}-${strike}${base}`,
      });
      return { strike, ce: leg("ce"), pe: leg("pe") };
    }),
  };
}

function makeStore(): OptionsWorkspaceStore {
  const base = createDefaultOptionsWorkspaceState();
  return createOptionsWorkspace({
    urlEncoded: null,
    persist: false,
    initialState: { ...base, strategy: { ...base.strategy, underlying: "NIFTY", legs: [] } },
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

function bookedPosition(): OptionPaperPosition {
  return {
    id: 7,
    uuid: "position-7",
    userId: 3,
    source: "live",
    status: "open",
    underlying: "NIFTY",
    expiry: EXPIRY_A,
    name: "Custom",
    entryTs: "2026-11-27T09:15:00+05:30",
    entrySpot: 25700,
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
    markSpot: 25700,
    markTs: null,
    dte: 7,
    createdAt: "2026-11-27T09:15:00+05:30",
    updatedAt: "2026-11-27T09:15:00+05:30",
  };
}

const flush = async () => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

interface PhaseStats {
  records: number;
  rowsAdded: number;
  rowsRemoved: number;
  cellsAdded: number;
  cellsRemoved: number;
  textWrites: number;
  attrWrites: number;
}

function startObserver(root: HTMLElement) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  return {
    async stop(): Promise<PhaseStats> {
      await flush();
      observer.disconnect();
      const stats: PhaseStats = {
        records: records.length,
        rowsAdded: 0,
        rowsRemoved: 0,
        cellsAdded: 0,
        cellsRemoved: 0,
        textWrites: 0,
        attrWrites: 0,
      };
      const buttonsIn = (node: Node): number => {
        if (node.nodeType !== 1) return 0;
        const el = node as Element;
        return el.matches("button") ? 1 : el.querySelectorAll("button").length;
      };
      for (const record of records) {
        if (record.type === "attributes") {
          stats.attrWrites += 1;
          continue;
        }
        if (record.type === "characterData") {
          stats.textWrites += 1;
          continue;
        }
        for (const node of Array.from(record.addedNodes)) {
          if (node.nodeType !== 1) continue;
          const el = node as Element;
          if (el.matches('tr[data-testid^="chain-row-"]')) {
            stats.rowsAdded += 1;
            stats.cellsAdded += buttonsIn(el);
          } else {
            stats.cellsAdded += buttonsIn(el);
          }
        }
        for (const node of Array.from(record.removedNodes)) {
          if (node.nodeType !== 1) continue;
          const el = node as Element;
          if (el.matches('tr[data-testid^="chain-row-"]')) {
            stats.rowsRemoved += 1;
            stats.cellsRemoved += buttonsIn(el);
          } else {
            stats.cellsRemoved += buttonsIn(el);
          }
        }
      }
      return stats;
    },
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/options");
  localStorage.clear();
  vi.clearAllMocks();
  mocks.fetchUnderlying.mockResolvedValue(listing());
  mocks.fetchUnderlyings.mockResolvedValue(INDEX_ENTRIES);
  mocks.fetchChain.mockImplementation(async () => chainFrame());
  mocks.fetchPositions.mockResolvedValue([]);
  mocks.placeOrder.mockResolvedValue({ dryRun: false, position: bookedPosition(), replay: null });
  mocks.loadAnalytics.mockResolvedValue(undefined);
  mocks.fetchReplaySessions.mockResolvedValue([]);
  mocks.searchSymbols.mockResolvedValue([]);
  mocks.previewReplay.mockImplementation(() => new Promise(() => undefined));
});

afterEach(() => {
  cleanup();
});

describe("Options workspace chain render cost (probe)", () => {
  it("40 strikes: equal refresh, 1-strike tick, 10-strike tick, expiry switch", async () => {
    renderContainer();
    await waitFor(() => expect(screen.getAllByTestId(/^chain-row-/).length).toBeGreaterThan(0));
    // Expand the ATM window so every strike row is mounted.
    fireEvent.click(screen.getByTestId("chain-expand"));
    await flush();
    expect(screen.getAllByTestId(/^chain-row-/)).toHaveLength(STRIKES.length);

    const box = screen.getByTestId("workspace-chain-box");
    // The probe's feed is stateful like the real one: a tick updates the
    // current frame, it does not reset the fields it does not mention.
    const feed = { changed: new Map<number, { ltp: number; oi: number }>(), spot: 25700, expiry: EXPIRY_A };
    const refresh = async (overrides: TickOverrides) => {
      if (overrides.changed) for (const [strike, tick] of overrides.changed) feed.changed.set(strike, tick);
      if (overrides.spot != null) feed.spot = overrides.spot;
      if (overrides.expiry) {
        feed.expiry = overrides.expiry;
        feed.changed = new Map();
      }
      mocks.fetchChain.mockImplementation(async () =>
        chainFrame({ changed: feed.changed, spot: feed.spot, expiry: feed.expiry }),
      );
      const calls = mocks.fetchChain.mock.calls.length;
      const observer = startObserver(box);
      fireEvent.click(screen.getByTestId("options-toolbar-refresh"));
      await waitFor(() => expect(mocks.fetchChain.mock.calls.length).toBeGreaterThan(calls));
      return observer.stop();
    };

    const equal = await refresh({});
    const one = await refresh({ changed: new Map([[STRIKES[7], { ltp: 999, oi: 4321 }]]) });
    // The changed strike is on screen with its new value (reuse did not
    // swallow the update).
    expect(screen.getByTestId(`chain-${STRIKES[7]}-CE-last`)).toHaveTextContent("999");
    const ten = await refresh({
      changed: new Map(
        [0, 3, 7, 11, 15, 19, 23, 27, 31, 35].map((i) => [STRIKES[i], { ltp: 500 + i, oi: 9000 + i }]),
      ),
    });
    // A spot-only tick: no quote changed, but the ATM row moves. Rows must not
    // be rebuilt; the ATM attribute/style must still follow the new spot.
    const spotOnly = await refresh({ spot: 25800 });
    expect(spotOnly.rowsAdded).toBe(0);
    expect(spotOnly.rowsRemoved).toBe(0);
    expect(screen.getByTestId("chain-row-25800")).toHaveAttribute("data-atm", "true");
    expect(screen.getByTestId("chain-row-25700")).not.toHaveAttribute("data-atm", "true");

    // Expiry switch goes through the toolbar select, not the refresh path.
    const switchCalls = mocks.fetchChain.mock.calls.length;
    const switchObserver = startObserver(box);
    fireEvent.input(within(screen.getByTestId("workspace-expiry-select")).getByRole("combobox"), {
      target: { value: EXPIRY_B },
    });
    // The switch clears the painted frame while the new expiry loads, then the
    // grid remounts collapsed on the ATM window: wait for the new rows.
    await waitFor(() => expect(screen.getAllByTestId(/^chain-row-/).length).toBeGreaterThan(0));
    await waitFor(() => expect(mocks.fetchChain.mock.calls.length).toBeGreaterThan(switchCalls));
    const switched = await switchObserver.stop();

    // eslint-disable-next-line no-console
    console.log("[PERF] options-workspace chain", JSON.stringify({ equal, one, ten, spotOnly, switched }));

    // Pinned counts (40 strikes, expanded; before -> after content-aware reuse):
    //   equal refresh:  160 records / 80 rows / 440 buttons -> 0 / 0 / 0
    //   1-strike tick:  160 records / 80 rows / 440 buttons -> 4 / 2 / 22
    //   10-strike tick: 160 records / 80 rows / 440 buttons -> 40 / 20 / 220
    // Each rebuilt strike row appears twice (wide ladder + narrow ladder):
    // 11 buttons per strike (7 wide + 4 narrow). A spot-only tick rebuilds no
    // row; its attribute writes are the ATM/proximity restyle.
    expect(equal).toMatchObject({ records: 0, rowsAdded: 0, rowsRemoved: 0, cellsAdded: 0 });
    expect(one).toMatchObject({ rowsAdded: 1, rowsRemoved: 1, cellsAdded: 11, cellsRemoved: 11 });
    expect(ten).toMatchObject({ rowsAdded: 10, rowsRemoved: 10, cellsAdded: 110, cellsRemoved: 110 });
    // An expiry switch replaces the frame (the old grid unmounts, the new
    // expiry's grid mounts fresh): it is not a reuse case and must never show
    // stale quotes. The remount inserts one subtree, so per-row added records
    // are not reported; pin the old frame's full removal instead.
    expect(switched.rowsRemoved).toBe(STRIKES.length);
    expect(switched.cellsRemoved).toBeGreaterThan(0);
    expect(switched.cellsAdded).toBeGreaterThan(0);
    // Expiry B quotes carry the +500 base: a stale row would still read 999.
    const firstRow = screen.getAllByTestId(/^chain-row-/)[0];
    expect(firstRow).not.toHaveTextContent("999");
  }, 120000);
});
