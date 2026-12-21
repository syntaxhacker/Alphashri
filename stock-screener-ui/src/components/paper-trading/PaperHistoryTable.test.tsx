// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@solidjs/testing-library";

const mockStateStore: any = {
  currentView: "history",
  positions: [],
  portfolio: null,
  trades: [],
  dailySummary: null,
  symbolPerformance: [],
  filterDate: null,
  filterFromDate: null,
  filterToDate: null,
  filterSymbol: null,
  filterStrategy: null,
  filterBot: null,
  filterSource: "all",
  selectedSymbol: null,
  selectedStrategyId: null,
  selectedStrategyTab: null,
  selectedTradeId: null,
  showAllTrades: false,
  showOrbLines: false,
  showPivotLines: false,
  show52wLines: false,
  showEmaLines: false,
  chartData: null,
  chartLoading: false,
  chartTimeframe: "5min",
  isLoading: false,
  error: null,
  autoRefreshEnabled: true,
  botRunning: false,
  botPid: null,
  botLogFile: null,
  botSnapshot: null,
  strategyConfig: null,
  configLoading: false,
  configError: null,
  configDirty: false,
  availableBots: [],
};

const initialMockState = { ...mockStateStore };
function resetMockStateStore() {
  Object.assign(mockStateStore, JSON.parse(JSON.stringify(initialMockState)));
}

vi.mock("../../state/paperTrading", () => ({
  getPaperTradingState: vi.fn(() => mockStateStore),
  subscribe: vi.fn(() => vi.fn()),
  setSelectedSymbol: vi.fn(),
  setFilterStrategy: vi.fn(),
  setFilterBot: vi.fn(),
  setFilterSource: vi.fn(),
  setFilterFromDate: vi.fn(),
  setFilterToDate: vi.fn(),
  setSelectedTradeId: vi.fn(),
  setShowAllTrades: vi.fn(),
  deleteTradeAction: vi.fn(),
  updateTradeNotesAction: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  mockFetchPaperChart: vi.fn().mockResolvedValue(undefined),
  mockRefreshHistoryData: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../api/paperTrading", () => ({
  fetchPaperChart: mocks.mockFetchPaperChart,
  refreshHistoryData: mocks.mockRefreshHistoryData,
}));

vi.mock("../common/PreviewChartProvider", () => ({
  usePreviewChart: vi.fn(() => ({
    showPreviewChart: vi.fn(),
    hidePreviewChart: vi.fn(),
  })),
}));

const dockMock = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  preview: vi.fn(),
  endPreview: vi.fn(),
  setOutlet: vi.fn(),
}));

vi.mock("@/components/common/symbolDockContext", () => ({
  useSymbolDock: () => ({ ...dockMock, pinned: false }),
}));

vi.mock("@solidjs/router", () => ({
  useNavigate: vi.fn(() => vi.fn()),
}));

vi.mock("../../hooks/useStoreSubscription", () => ({
  useStoreSubscription: vi.fn(),
}));

type Sorting = Array<{ id: string; desc: boolean }>;
const prefsMock = vi.hoisted(() => ({
  ids: [] as string[],
  calls: [] as Sorting[],
  write: null as ((next: Sorting) => void) | null,
}));

vi.mock("../common/useTablePrefs", async () => {
  const { createSignal } = await import("solid-js");
  const [get, set] = createSignal<Sorting>([]);
  prefsMock.write = set;
  return {
    useTablePrefs: (tableId: string) => {
      prefsMock.ids.push(tableId);
      return {
        prefs: () => ({ sorting: get(), order: [], hidden: [] }),
        setSorting: (next: Sorting) => {
          prefsMock.calls.push(next);
          set(next);
        },
        status: () => "ready",
        error: () => null,
        hydrated: () => true,
        setColumnPrefs: () => {},
        retry: () => {},
      };
    },
  };
});

// Migration to @/ui primitives is complete.

import { PaperHistoryTable } from "./PaperHistoryTable";
import { mockTrade } from "./testFixtures";

beforeEach(() => {
  resetMockStateStore();
  vi.clearAllMocks();
  prefsMock.ids.length = 0;
  prefsMock.calls.length = 0;
  prefsMock.write!([]);
});

afterEach(() => {
  cleanup();
});

function r() {
  return render(() => <PaperHistoryTable />);
}

describe("PaperHistoryTable", () => {
  describe("loading state", () => {
    test("renders loading state when isLoading and no trades", () => {
      mockStateStore.isLoading = true;
      mockStateStore.trades = [];
      r();
      expect(screen.getByTestId("history-panel")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toBeInTheDocument();
    });

    test("does not show loading when isLoading but trades exist", () => {
      mockStateStore.isLoading = true;
      mockStateStore.trades = [mockTrade()];
      r();
      expect(screen.getByTestId("trades-header")).toBeInTheDocument();
      expect(screen.queryByText("Loading trade history...")).not.toBeInTheDocument();
    });
  });

  describe("empty state", () => {
    test("shows empty state with 'No trades found' when no trades", () => {
      mockStateStore.trades = [];
      r();
      expect(screen.getByText("No trades found")).toBeInTheDocument();
    });
  });

  describe("history filters", () => {
    test("renders bot filter select when multiple bots exist", () => {
      mockStateStore.trades = [
        mockTrade({ bot_id: "bot-1", bot_name: "Bot Alpha" }),
        mockTrade({ bot_id: "bot-2", bot_name: "Bot Beta", symbol: "TCS" }),
      ];
      r();
      expect(screen.getByTestId("bot-filter-select")).toBeInTheDocument();
    });

    test("does not render bot filter when only one bot", () => {
      mockStateStore.trades = [mockTrade({ bot_id: "bot-1", bot_name: "Bot Alpha" })];
      r();
      expect(screen.queryByTestId("bot-filter-select")).not.toBeInTheDocument();
    });

    test("does not render bot filter when no bot info", () => {
      mockStateStore.trades = [mockTrade({ bot_id: null, bot_name: null })];
      r();
      expect(screen.queryByTestId("bot-filter-select")).not.toBeInTheDocument();
    });

    test("renders strategy filter select when multiple strategies exist", () => {
      mockStateStore.trades = [
        mockTrade({ strategy_id: 1, strategy_name: "ORB" }),
        mockTrade({ strategy_id: 2, strategy_name: "SR Breakout", symbol: "TCS" }),
      ];
      r();
      expect(screen.getByTestId("strategy-filter-select")).toBeInTheDocument();
    });

    test("does not render strategy filter when only one strategy", () => {
      mockStateStore.trades = [mockTrade({ strategy_id: 1, strategy_name: "ORB" })];
      r();
      expect(screen.queryByTestId("strategy-filter-select")).not.toBeInTheDocument();
    });
  });

  describe("source filter (books)", () => {
    test("renders the source filter select next to bot/strategy filters", () => {
      mockStateStore.trades = [mockTrade()];
      r();
      expect(screen.getByTestId("source-filter-select")).toBeInTheDocument();
    });

    test("selecting Options calls setFilterSource with 'options'", async () => {
      mockStateStore.trades = [mockTrade()];
      r();
      const select = screen.getByTestId("source-filter-select");
      fireEvent.input(within(select).getByRole("combobox"), { target: { value: "options" } });
      const { setFilterSource } = await import("../../state/paperTrading");
      expect(setFilterSource).toHaveBeenCalledWith("options");
    });

    test("selecting Equity calls setFilterSource with 'equity'", async () => {
      mockStateStore.trades = [mockTrade()];
      r();
      const select = screen.getByTestId("source-filter-select");
      fireEvent.input(within(select).getByRole("combobox"), { target: { value: "equity" } });
      const { setFilterSource } = await import("../../state/paperTrading");
      expect(setFilterSource).toHaveBeenCalledWith("equity");
    });

    test("filterSource=options shows only option trades", () => {
      mockStateStore.filterSource = "options";
      mockStateStore.trades = [
        mockTrade({ trade_id: "o1", symbol: "NIFTY 2026-10-19 22900CE", source: "options_paper" }),
        mockTrade({ trade_id: "e1" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-o1")).toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-e1")).not.toBeInTheDocument();
    });

    test("filterSource=equity shows only equity trades", () => {
      mockStateStore.filterSource = "equity";
      mockStateStore.trades = [
        mockTrade({ trade_id: "o1", symbol: "NIFTY26OCT23000PE", source: "options_paper" }),
        mockTrade({ trade_id: "e1" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-e1")).toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-o1")).not.toBeInTheDocument();
    });

    test("option symbol without source still counts as options", () => {
      mockStateStore.filterSource = "options";
      mockStateStore.trades = [mockTrade({ trade_id: "o2", symbol: "NIFTY26OCT23000PE" })];
      r();
      expect(screen.getByTestId("trade-row-o2")).toBeInTheDocument();
    });

    test("offers a Futures book when a futures trade is present", async () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "e1" }),
        mockTrade({ trade_id: "f1", symbol: "NIFTY", source: "futures_paper" }),
      ];
      r();
      const select = screen.getByTestId("source-filter-select");
      fireEvent.mouseDown(within(select).getByRole("combobox"));
      expect(await screen.findByRole("option", { name: "Futures" })).toBeInTheDocument();
    });

    test("does not offer a Futures book when no futures trade is present", async () => {
      mockStateStore.trades = [mockTrade({ trade_id: "e1" })];
      r();
      const select = screen.getByTestId("source-filter-select");
      fireEvent.mouseDown(within(select).getByRole("combobox"));
      await screen.findByRole("option", { name: "Options" });
      expect(screen.queryByRole("option", { name: "Futures" })).not.toBeInTheDocument();
    });

    test("selecting Futures calls setFilterSource with 'futures'", async () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "f1", symbol: "NIFTY", source: "futures_paper" }),
      ];
      r();
      const select = screen.getByTestId("source-filter-select");
      fireEvent.input(within(select).getByRole("combobox"), { target: { value: "futures" } });
      const { setFilterSource } = await import("../../state/paperTrading");
      expect(setFilterSource).toHaveBeenCalledWith("futures");
    });

    test("filterSource=futures shows only futures trades", () => {
      mockStateStore.filterSource = "futures";
      mockStateStore.trades = [
        mockTrade({ trade_id: "f1", symbol: "NIFTY", source: "futures_paper" }),
        mockTrade({ trade_id: "e1" }),
        mockTrade({ trade_id: "o1", symbol: "NIFTY26OCT23000PE", source: "options_paper" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-f1")).toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-e1")).not.toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-o1")).not.toBeInTheDocument();
    });

    test("filterSource=equity excludes futures trades", () => {
      mockStateStore.filterSource = "equity";
      mockStateStore.trades = [
        mockTrade({ trade_id: "f1", symbol: "NIFTY", source: "futures_paper" }),
        mockTrade({ trade_id: "e1" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-e1")).toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-f1")).not.toBeInTheDocument();
    });

    test("filterSource=commodities shows only commodities trades", () => {
      mockStateStore.filterSource = "commodities";
      mockStateStore.trades = [
        mockTrade({ trade_id: "c1", symbol: "XAU", source: "commodities_paper" }),
        mockTrade({ trade_id: "e1" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-c1")).toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-e1")).not.toBeInTheDocument();
    });
  });

  describe("option trade chart selection", () => {
    test("clicking an option trade fetches the underlying chart (no spaces)", async () => {
      mockStateStore.trades = [
        mockTrade({
          trade_id: "opt-1",
          symbol: "NIFTY 2026-10-19 22900CE",
          source: "options_paper",
        }),
      ];
      r();
      await fireEvent.click(screen.getByTestId("trade-row-opt-1"));
      await vi.waitFor(() => {
        expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
      });
      expect(mocks.mockFetchPaperChart.mock.calls[0][0]).toBe("NIFTY");
      const { setSelectedSymbol } = await import("../../state/paperTrading");
      expect(setSelectedSymbol).toHaveBeenCalledWith("NIFTY");
    });

    test("clicking a compact-format option trade resolves the underlying too", async () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "opt-2", symbol: "RELIANCE26OCT3000CE", source: "options_paper" }),
      ];
      r();
      await fireEvent.click(screen.getByTestId("trade-row-opt-2"));
      await vi.waitFor(() => {
        expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
      });
      expect(mocks.mockFetchPaperChart.mock.calls[0][0]).toBe("RELIANCE");
    });

    test("clicking the symbol cell resolves the underlying like the row and never opens the dock with a raw contract", async () => {
      const symbol = "NIFTY 2026-10-19 22900CE";
      mockStateStore.trades = [
        mockTrade({ trade_id: "opt-sym-1", symbol, source: "options_paper" }),
      ];
      r();
      await fireEvent.click(screen.getByTestId(`symbol-link-${symbol}`));
      await vi.waitFor(() => {
        expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
      });
      expect(mocks.mockFetchPaperChart.mock.calls[0][0]).toBe("NIFTY");
      const { setSelectedSymbol } = await import("../../state/paperTrading");
      expect(setSelectedSymbol).toHaveBeenCalledWith("NIFTY");
      expect(dockMock.open).not.toHaveBeenCalled();
      expect(dockMock.open).not.toHaveBeenCalledWith(symbol);
    });

    test("clicking the symbol cell of a compact option trade resolves the underlying", async () => {
      const symbol = "RELIANCE26OCT3000CE";
      mockStateStore.trades = [
        mockTrade({ trade_id: "opt-sym-2", symbol, source: "options_paper" }),
      ];
      r();
      await fireEvent.click(screen.getByTestId(`symbol-link-${symbol}`));
      await vi.waitFor(() => {
        expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
      });
      expect(mocks.mockFetchPaperChart.mock.calls[0][0]).toBe("RELIANCE");
    });
  });

  describe("quick filter dates", () => {
    test("renders quick filter segmented control", () => {
      mockStateStore.trades = [mockTrade()];
      r();
      expect(screen.getByTestId("quick-filter")).toBeInTheDocument();
    });

    test("shows 'Trade History' header", () => {
      mockStateStore.trades = [mockTrade()];
      r();
      expect(screen.getByTestId("trades-header")).toBeInTheDocument();
      expect(screen.getByText("Trade History")).toBeInTheDocument();
    });
  });

  describe("trade history table rendering", () => {
    test("renders a day group row for each date with trades", () => {
      mockStateStore.filterFromDate = null;
      mockStateStore.filterToDate = null;
      mockStateStore.trades = [
        mockTrade({ trade_id: "t1", exit_time: "2026-05-09T10:30:00Z" }),
        mockTrade({ trade_id: "t2", exit_time: "2026-05-08T10:30:00Z", symbol: "TCS" }),
      ];
      r();
      expect(screen.getByTestId("day-group-2026-05-09")).toBeInTheDocument();
      expect(screen.getByTestId("day-group-2026-05-08")).toBeInTheDocument();
    });

    test("renders multiple trades on same date in one day group", () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "t1", exit_time: "2026-05-09T10:30:00Z" }),
        mockTrade({ trade_id: "t2", exit_time: "2026-05-09T11:30:00Z", symbol: "TCS" }),
      ];
      r();
      expect(screen.getByTestId("day-group-2026-05-09")).toBeInTheDocument();
    });

    test("day header counts zero-net trade as neither win nor loss", () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "w1", exit_time: "2026-05-09T10:30:00Z", net_pnl: 10000 }),
        mockTrade({ trade_id: "l1", exit_time: "2026-05-09T11:30:00Z", net_pnl: -5000, symbol: "TCS" }),
        mockTrade({ trade_id: "z1", exit_time: "2026-05-09T12:30:00Z", net_pnl: 0, symbol: "INFY" }),
      ];
      r();
      const header = screen.getByTestId("day-group-2026-05-09");
      expect(header.textContent).toContain("▲1");
      expect(header.textContent).toContain("▼1");
      expect(header.textContent).not.toContain("▼2");
      expect(header.textContent).toContain("+₹5.0K");
    });

    test("day header badges keep semantic colours (wins positive, losses negative)", () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "w1", exit_time: "2026-05-09T10:30:00Z", net_pnl: 10000 }),
        mockTrade({ trade_id: "l1", exit_time: "2026-05-09T11:30:00Z", net_pnl: -5000, symbol: "TCS" }),
      ];
      r();
      const header = screen.getByTestId("day-group-2026-05-09");
      const wins = header.querySelector(".paper-day-summary-wins") as HTMLElement;
      const losses = header.querySelector(".paper-day-summary-losses") as HTMLElement;
      expect(wins.style.backgroundColor).toContain("ui-badge-positive-main");
      expect(losses.style.backgroundColor).toContain("ui-badge-negative-main");
    });

    test("day header zero-count badges are muted, not green/red", () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "w1", exit_time: "2026-05-09T10:30:00Z", net_pnl: 10000 }),
      ];
      r();
      const header = screen.getByTestId("day-group-2026-05-09");
      const losses = header.querySelector(".paper-day-summary-losses") as HTMLElement;
      expect(losses.style.backgroundColor).toContain("ui-badge-muted-main");
    });

    test("day header totals describe only the filtered rows, not the full day", () => {
      mockStateStore.filterStrategy = 1;
      mockStateStore.trades = [
        mockTrade({ trade_id: "s1", exit_time: "2026-05-09T10:30:00Z", net_pnl: 10000, strategy_id: 1 }),
        mockTrade({ trade_id: "s2", exit_time: "2026-05-09T11:30:00Z", net_pnl: 5000, strategy_id: 2, symbol: "TCS" }),
      ];
      r();
      const header = screen.getByTestId("day-group-2026-05-09");
      // Filtered subset (+10000 only), not the unfiltered day sum (+15000).
      expect(header.textContent).toContain("+₹10.0K");
      expect(header.textContent).not.toContain("15.0K");
      expect(header.textContent).toContain("▲1");
    });

    test("groups by IST calendar date of exit_time, not the UTC date slice", () => {
      // 19:00Z on 9 May is 00:30 IST on 10 May.
      mockStateStore.trades = [
        mockTrade({ trade_id: "ist1", exit_time: "2026-05-09T19:00:00Z" }),
      ];
      r();
      expect(screen.getByTestId("day-group-2026-05-10")).toBeInTheDocument();
      expect(screen.queryByTestId("day-group-2026-05-09")).not.toBeInTheDocument();
    });

    test("does not call fetchPaperChart for table rendering", () => {
      mockStateStore.trades = [mockTrade()];
      r();
      expect(mocks.mockFetchPaperChart).not.toHaveBeenCalled();
    });

    test("renders all trades in a single table (no per-day tables)", () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "t1", exit_time: "2026-05-09T10:30:00Z" }),
        mockTrade({ trade_id: "t2", exit_time: "2026-05-09T11:30:00Z", symbol: "TCS" }),
        mockTrade({ trade_id: "t3", exit_time: "2026-05-08T10:30:00Z", symbol: "INFY" }),
      ];
      r();
      expect(document.querySelectorAll("table").length).toBe(1);
      expect(screen.getByTestId("trade-row-t1")).toBeInTheDocument();
      expect(screen.getByTestId("trade-row-t2")).toBeInTheDocument();
      expect(screen.getByTestId("trade-row-t3")).toBeInTheDocument();
    });

    test("uses content-sized (auto) layout so trailing columns are not squeezed", () => {
      mockStateStore.trades = [mockTrade()];
      r();
      const table = document.querySelector("table")!;
      // No explicit column sizes → auto layout → columns fit content instead
      // of being squeezed into the panel (which caused trailing-column overlap).
      expect(table.style.tableLayout).toBe("auto");
      // The date is shown by the day group header, not repeated in every row.
      expect(screen.queryByText(/^2026-03-20$/)).not.toBeInTheDocument();
    });

    test("collapses a day group when its header row is clicked", async () => {
      mockStateStore.trades = [
        mockTrade({ trade_id: "t1", exit_time: "2026-05-09T10:30:00Z" }),
        mockTrade({ trade_id: "t2", exit_time: "2026-05-09T11:30:00Z", symbol: "TCS" }),
      ];
      r();
      expect(screen.getByTestId("trade-row-t1")).toBeInTheDocument();
      await fireEvent.click(screen.getByTestId("day-header-2026-05-09"));
      expect(screen.queryByTestId("trade-row-t1")).not.toBeInTheDocument();
      expect(screen.queryByTestId("trade-row-t2")).not.toBeInTheDocument();
      // Day summary row stays visible
      expect(screen.getByTestId("day-group-2026-05-09")).toBeInTheDocument();
    });

    test("expands a trade row to show detail", async () => {
      mockStateStore.trades = [mockTrade({ trade_id: "trade-1" })];
      r();
      expect(screen.queryByTestId("trade-reason-trade-1")).not.toBeInTheDocument();
      await fireEvent.click(screen.getByTestId("trade-detail-toggle-trade-1"));
      expect(screen.getByTestId("trade-reason-trade-1")).toBeInTheDocument();
    });
  });
});

describe("groupTradesByDate with sorting", () => {
  test("sorts by specified column", async () => {
    const { groupTradesByDate } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", symbol: "AAPL", exit_time: "2026-05-09T10:30:00Z" }),
      mockTrade({ trade_id: "t2", symbol: "ZOO", exit_time: "2026-05-09T11:00:00Z" }),
    ];
    const result = groupTradesByDate(trades, "symbol", "asc");
    expect(result["2026-05-09"][0].trade_id).toBe("t1");
    expect(result["2026-05-09"][1].trade_id).toBe("t2");
  });
});

describe("tradeHistoryUtils edge cases", () => {
  test("filterByRange excludes exit_time=\"\" ", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", exit_time: "" as any }),
      mockTrade({ trade_id: "t2", exit_time: "2026-03-20T10:00:00Z" }),
    ];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.find(t=>t.trade_id==="t1")).toBeUndefined();
    expect(res.find(t=>t.trade_id==="t2")).toBeDefined();
  });

  test("filterByRange excludes null exit_time", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", exit_time: null as any }),
      mockTrade({ trade_id: "t2", exit_time: "2026-03-20T10:00:00Z" }),
    ];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.find(t=>t.trade_id==="t1")).toBeUndefined();
  });

  test("filterByRange excludes Invalid Date", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", exit_time: "Invalid Date" as any }),
      mockTrade({ trade_id: "t2", exit_time: "2026-03-20T10:00:00Z" }),
    ];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.find(t=>t.trade_id==="t1")).toBeUndefined();
  });

  test("IST boundary: fromDate 2026-03-20 includes 2026-03-20T00:00:00Z (05:30 IST)", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [mockTrade({ trade_id: "t1", exit_time: "2026-03-20T00:00:00Z" })];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.length).toBe(1);
  });

  test("IST boundary: fromDate 2026-03-20 includes 2026-03-19T18:30:00Z (=00:00 IST)", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [mockTrade({ trade_id: "t1", exit_time: "2026-03-19T18:30:00Z" })];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.length).toBe(1);
  });

  test("IST boundary: fromDate 2026-03-20 excludes 2026-03-19T18:29:59Z (just before IST midnight)", async () => {
    const { filterByRange } = await import("../../utils/tradeHistoryUtils");
    const trades = [mockTrade({ trade_id: "t1", exit_time: "2026-03-19T18:29:59Z" })];
    const res = filterByRange(trades as any, "2026-03-20", "2026-03-20");
    expect(res.length).toBe(0);
  });

  test("groupTradesByDate with \"\" creates safe skip", async () => {
    const { groupTradesByDate } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", exit_time: "" as any }),
      mockTrade({ trade_id: "t2", exit_time: "2026-05-09T10:30:00Z" }),
    ];
    const groups = groupTradesByDate(trades as any);
    expect(groups[""]).toBeUndefined();
    expect(groups["2026-05-09"].length).toBe(1);
    expect(groups["2026-05-09"][0].trade_id).toBe("t2");
  });

  test("groupTradesByDate skips null and Invalid Date", async () => {
    const { groupTradesByDate } = await import("../../utils/tradeHistoryUtils");
    const trades = [
      mockTrade({ trade_id: "t1", exit_time: null as any }),
      mockTrade({ trade_id: "t2", exit_time: "Invalid Date" as any }),
      mockTrade({ trade_id: "t3", exit_time: "2026-05-09T10:30:00Z" }),
    ];
    const groups = groupTradesByDate(trades as any);
    expect(Object.keys(groups)).toEqual(["2026-05-09"]);
  });

  test("large-data 10k smoke: filterByRange+groupTradesByDate completes", async () => {
    const { filterByRange, groupTradesByDate } = await import("../../utils/tradeHistoryUtils");
    const trades = Array.from({ length: 10000 }, (_, i) => mockTrade({
      trade_id: `t${i}`,
      exit_time: `2026-03-${String(10 + (i % 20)).padStart(2,"0")}T10:00:00Z`,
      symbol: `SYM${i%100}`,
    }));
    const filtered = filterByRange(trades as any, "2026-03-15", "2026-03-25");
    expect(filtered.length).toBeGreaterThan(0);
    const groups = groupTradesByDate(filtered as any);
    expect(Object.keys(groups).length).toBeGreaterThan(0);
    // ensure no throw and groups sum equals filtered
    const total = Object.values(groups).reduce((s,a)=>s+a.length,0);
    expect(total).toBe(filtered.length);
  });
});

describe("PaperHistoryTable interactions", () => {
  test("quick filter triggers refreshHistoryData", async () => {
    mockStateStore.trades = [mockTrade()];
    r();
    const segControl = screen.getByTestId("quick-filter");
    const todayBtn = segControl.querySelector("button");
    expect(todayBtn).not.toBeNull();
    await fireEvent.click(todayBtn!);
    expect(mocks.mockRefreshHistoryData).toHaveBeenCalled();
  });

  test("quick filter sets date filters", async () => {
    mockStateStore.trades = [mockTrade()];
    r();
    const { setFilterFromDate, setFilterToDate } = await import("../../state/paperTrading");
    const segControl = screen.getByTestId("quick-filter");
    const todayBtn = segControl.querySelector("button");
    expect(todayBtn).not.toBeNull();
    await fireEvent.click(todayBtn!);
    const dayjs = (await import("dayjs")).default;
    const today = dayjs().format("YYYY-MM-DD");
    expect(setFilterFromDate).toHaveBeenCalledWith(today);
    expect(setFilterToDate).toHaveBeenCalledWith(today);
  });

  test("handleSelectSymbol calls fetchPaperChart on row click", async () => {
    mockStateStore.trades = [mockTrade({ trade_id: "trade-1" })];
    r();
    const row = screen.getByTestId("trade-row-trade-1");
    await fireEvent.click(row);
    await vi.waitFor(() => {
      expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
    });
  });

  test("handleSelectSymbol fetches the IST chart date matching the day-group key", async () => {
    // 19:00Z on 9 May is 00:30 IST on 10 May — group and chart must agree.
    mockStateStore.trades = [
      mockTrade({
        trade_id: "ist-chart-1",
        entry_time: "2026-05-09T19:00:00Z",
        exit_time: "2026-05-09T19:00:00Z",
      }),
    ];
    r();
    expect(screen.getByTestId("day-group-2026-05-10")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("trade-row-ist-chart-1"));
    await vi.waitFor(() => {
      expect(mocks.mockFetchPaperChart).toHaveBeenCalled();
    });
    expect(mocks.mockFetchPaperChart.mock.calls[0][1]).toBe("2026-05-10");
    // Entry-based lookback window also keys off the IST entry date (10 May − 7d).
    expect(mocks.mockFetchPaperChart.mock.calls[0][4]).toBe("2026-05-03");
  });

  test("handleSelectSymbol sets selectedTradeId", async () => {
    mockStateStore.trades = [mockTrade({ trade_id: "trade-1", symbol: "RELIANCE" })];
    r();
    const row = screen.getByTestId("trade-row-trade-1");
    await fireEvent.click(row);
    const { setSelectedTradeId } = await import("../../state/paperTrading");
    expect(setSelectedTradeId).toHaveBeenCalled();
  });

  test("clicking a trade always sets showAllTrades false via setSelectedTradeId", async () => {
    mockStateStore.trades = [
      mockTrade({ trade_id: "t1", symbol: "RELIANCE", exit_time: "2026-05-09T10:00:00Z" }),
      mockTrade({ trade_id: "t2", symbol: "RELIANCE", exit_time: "2026-05-09T11:00:00Z" }),
    ];
    r();
    const { setSelectedTradeId } = await import("../../state/paperTrading");
    const row = screen.getByTestId("trade-row-t1");
    await fireEvent.click(row);
    expect(setSelectedTradeId).toHaveBeenCalled();
  });

  test("single symbol trade does not set showAllTrades", async () => {
    mockStateStore.trades = [mockTrade({ trade_id: "t1", symbol: "RELIANCE" })];
    r();
    const { setShowAllTrades } = await import("../../state/paperTrading");
    const row = screen.getByTestId("trade-row-t1");
    await fireEvent.click(row);
    expect(setShowAllTrades).not.toHaveBeenCalledWith(true);
  });

  test("table sorting does not trigger chart fetch", async () => {
    mockStateStore.trades = [
      mockTrade({ trade_id: "t1", symbol: "AAPL" }),
      mockTrade({ trade_id: "t2", symbol: "ZOO" }),
    ];
    r();
    expect(screen.getByText("Symbol")).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(mocks.mockFetchPaperChart).not.toHaveBeenCalled();
    });
  });
});

describe("PaperHistoryTable saved sort", () => {
  const stockRowIds = () =>
    Array.from(document.querySelectorAll("tbody tr[data-row='stock']")).map(
      (tr) => (tr as HTMLElement).dataset.testid,
    );

  test("restores a saved sort on first render and reflects it in aria-sort", () => {
    mockStateStore.trades = [
      mockTrade({ trade_id: "t1", symbol: "ZOO", exit_time: "2026-05-09T10:30:00Z", net_pnl: 100 }),
      mockTrade({ trade_id: "t2", symbol: "AAPL", exit_time: "2026-05-09T11:30:00Z", net_pnl: 300 }),
      mockTrade({ trade_id: "t3", symbol: "RELIANCE", exit_time: "2026-05-09T12:30:00Z", net_pnl: 200 }),
    ];
    prefsMock.write!([{ id: "symbol", desc: false }]);
    r();

    expect(prefsMock.ids).toContain("paper.trades");
    expect(stockRowIds()).toEqual(["trade-row-t2", "trade-row-t3", "trade-row-t1"]);
    expect(document.getElementById("paper-tanstack-header-symbol")).toHaveAttribute("aria-sort", "ascending");
  });

  test("a header click persists the new sort and reorders rows", () => {
    mockStateStore.trades = [
      mockTrade({ trade_id: "t1", symbol: "ZOO", exit_time: "2026-05-09T12:30:00Z", net_pnl: 100 }),
      mockTrade({ trade_id: "t2", symbol: "AAPL", exit_time: "2026-05-09T11:30:00Z", net_pnl: 300 }),
      mockTrade({ trade_id: "t3", symbol: "RELIANCE", exit_time: "2026-05-09T10:30:00Z", net_pnl: 200 }),
    ];
    r();
    // Empty saved prefs keep the current newest-first default order.
    expect(stockRowIds()).toEqual(["trade-row-t1", "trade-row-t2", "trade-row-t3"]);

    fireEvent.click(document.getElementById("paper-tanstack-header-net_pnl")!);
    expect(prefsMock.calls.length).toBeGreaterThan(0);
    expect(prefsMock.calls.at(-1)![0]).toMatchObject({ id: "net_pnl", desc: true });
    expect(stockRowIds()).toEqual(["trade-row-t2", "trade-row-t3", "trade-row-t1"]);
  });
});
