// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";

const mockState = {
    config: { date: "2025-01-15", strategy: "ALL", symbols: "DEFAULT", refresh_cache: false, bot_uuid: "" },
    isRunning: false,
    progress: null,
    trades: [],
    openPositions: [],
    orLevels: [],
    pivotLevels: [],
    high52wLevels: [],
    emaData: {},
    summary: null,
    candlesBySymbol: {},
    selectedSymbol: "",
    strategyFilter: "ALL",
    error: null,
    totalCandles: 0,
    totalSymbols: 0,
    chartOptions: { show_orb_zones: false, show_pivot_levels: false, show_52w_high: false, show_ema: false, show_markers: false, show_all_trades: false },
    highlightedTradeId: null,
    setConfig: vi.fn(),
    startReplay: vi.fn(),
    stopReplay: vi.fn(),
    reset: vi.fn(),
    setSelectedSymbol: vi.fn(),
    setStrategyFilter: vi.fn(),
    setChartOptions: vi.fn(),
    setHighlightedTrade: vi.fn(),
    loadSymbols: vi.fn(),
};

const { mockUseReplayState } = vi.hoisted(() => ({
  mockUseReplayState: vi.fn(() => ({
    state: () => mockState,
    setConfig: vi.fn(),
    startReplay: vi.fn(),
    stopReplay: vi.fn(),
    reset: vi.fn(),
    setSelectedSymbol: vi.fn(),
    setStrategyFilter: vi.fn(),
    setChartOptions: vi.fn(),
    setHighlightedTrade: vi.fn(),
    loadSymbols: vi.fn(),
  })),
}));

vi.mock("./useReplayState", () => ({
  useReplayState: mockUseReplayState,
}));

vi.mock("./ReplayConfig", () => ({
  ReplayConfigBar: (_props: any) => <div data-testid="replay-config">ReplayConfig</div>,
}));

vi.mock("./ReplayStats", () => ({
  ReplayStats: (_props: any) => <div data-testid="replay-stats">ReplayStats</div>,
}));

vi.mock("./ReplayPositions", () => ({
  ReplayPositions: (_props: any) => _props.positions.length > 0 ? <div data-testid="replay-positions">ReplayPositions</div> : null,
}));

vi.mock("./ReplayMainView", () => ({
  ReplayMainView: (_props: any) => <div data-testid="replay-main-view">ReplayMainView</div>,
}));

vi.mock("./ReplaySummary", () => ({
  ReplaySummaryPanel: (props: any) => props.summary ? <div data-testid="replay-summary">ReplaySummary</div> : null,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ReplayPage", () => {
  it("renders title and description text", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.getByText("Replay Trading Day")).toBeInTheDocument();
    expect(screen.getByText("Simulate paper trading using historical candles")).toBeInTheDocument();
  });

  it("keeps the route shell fixed around the replay work area", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    const shell = screen.getByTestId("replay-page");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex", "flex-col", "overflow-hidden");
    expect(screen.getByTestId("replay-main-view")).toBeInTheDocument();
  });

  it("renders ReplayConfigBar component", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-config")).toBeInTheDocument();
  });

  it("renders ReplayStats component", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-stats")).toBeInTheDocument();
  });

  it("hides ReplayPositions when no open positions", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.queryByTestId("replay-positions")).not.toBeInTheDocument();
  });

  it("renders ReplayMainView component", async () => {
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-main-view")).toBeInTheDocument();
  });

  it("auto-selects first trade on replay completion", async () => {
    const setSelectedSymbol = vi.fn();
    const setHighlightedTrade = vi.fn();
    mockUseReplayState.mockReturnValue({
      state: () => ({
        config: { date: "2025-01-15", strategy: "ALL", symbols: "DEFAULT", refresh_cache: false, bot_uuid: "" },
      isRunning: false,
      progress: null,
      trades: [{ id: 1, symbol: "TCS", strategy: "ORB", side: "LONG", entry_price: 100, exit_price: 110, entry_time: "09:15", exit_time: "09:30", pnl: 10, net_pnl: 9.5, costs: 0.5, exit_reason: "TP", quantity: 100 }],
      openPositions: [],
      orLevels: [],
      pivotLevels: [],
      high52wLevels: [],
      emaData: {},
      summary: null,
      candlesBySymbol: {},
      selectedSymbol: "",
      strategyFilter: "ALL",
      error: null,
      totalCandles: 0,
      totalSymbols: 0,
      chartOptions: { show_orb_zones: false, show_pivot_levels: false, show_52w_high: false, show_ema: false, show_markers: false, show_all_trades: false },
      highlightedTradeId: null,
      }),
      setConfig: vi.fn(),
      startReplay: vi.fn(),
      stopReplay: vi.fn(),
      reset: vi.fn(),
      setSelectedSymbol,
      setStrategyFilter: vi.fn(),
      setChartOptions: vi.fn(),
      setHighlightedTrade,
      loadSymbols: vi.fn(),
    });
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(setSelectedSymbol).toHaveBeenCalledWith("TCS");
    expect(setHighlightedTrade).toHaveBeenCalledWith(1);
  });

  it("renders ReplayPositions when open positions exist", async () => {
    mockUseReplayState.mockReturnValue({
      state: () => ({
        config: { date: "2025-01-15", strategy: "ALL", symbols: "DEFAULT", refresh_cache: false, bot_uuid: "" },
      isRunning: false,
      progress: null,
      trades: [],
      openPositions: [{ id: 1, symbol: "TCS", strategy: "ORB", side: "LONG", entry_price: 100, sl: 90, tp: 110, entry_time: "09:15", quantity: 100 }],
      orLevels: [],
      pivotLevels: [],
      high52wLevels: [],
      emaData: {},
      summary: null,
      candlesBySymbol: {},
      selectedSymbol: "",
      strategyFilter: "ALL",
      error: null,
      totalCandles: 0,
      totalSymbols: 0,
      chartOptions: { show_orb_zones: false, show_pivot_levels: false, show_52w_high: false, show_ema: false, show_markers: false, show_all_trades: false },
      highlightedTradeId: null,
      }),
      setConfig: vi.fn(),
      startReplay: vi.fn(),
      stopReplay: vi.fn(),
      reset: vi.fn(),
      setSelectedSymbol: vi.fn(),
      setStrategyFilter: vi.fn(),
      setChartOptions: vi.fn(),
      setHighlightedTrade: vi.fn(),
      loadSymbols: vi.fn(),
    });
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-positions")).toBeInTheDocument();
  });

  it("clears the pending trade-zoom timer when disposed", async () => {
    vi.useFakeTimers();
    try {
      mockUseReplayState.mockReturnValue({
        state: () => ({
          ...mockState,
          trades: [{ id: 1, symbol: "TCS", strategy: "ORB", side: "LONG", entry_price: 100, exit_price: 110, entry_time: "09:15", exit_time: "09:30", pnl: 10, net_pnl: 9.5, costs: 0.5, exit_reason: "TP", quantity: 100 }],
          highlightedTradeId: null,
        }),
        setConfig: vi.fn(),
        startReplay: vi.fn(),
        stopReplay: vi.fn(),
        reset: vi.fn(),
        setSelectedSymbol: vi.fn(),
        setStrategyFilter: vi.fn(),
        setChartOptions: vi.fn(),
        setHighlightedTrade: vi.fn(),
        loadSymbols: vi.fn(),
      });
      const { ReplayPage } = await import("./ReplayPage");
      const view = render(() => <UIProvider>
          <ReplayPage />
        </UIProvider>,
      );
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      view.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not auto-select when highlightedTradeId already set", async () => {
    const setSelectedSymbol = vi.fn();
    const setHighlightedTrade = vi.fn();
    mockUseReplayState.mockReturnValue({
      state: () => ({
        config: { date: "2025-01-15", strategy: "ALL", symbols: "DEFAULT", refresh_cache: false, bot_uuid: "" },
      isRunning: false,
      progress: null,
      trades: [{ id: 1, symbol: "TCS", strategy: "ORB", side: "LONG", entry_price: 100, exit_price: 110, entry_time: "09:15", exit_time: "09:30", pnl: 10, net_pnl: 9.5, costs: 0.5, exit_reason: "TP", quantity: 100 }],
      openPositions: [],
      orLevels: [],
      pivotLevels: [],
      high52wLevels: [],
      emaData: {},
      summary: null,
      candlesBySymbol: {},
      selectedSymbol: "",
      strategyFilter: "ALL",
      error: null,
      totalCandles: 0,
      totalSymbols: 0,
      chartOptions: { show_orb_zones: false, show_pivot_levels: false, show_52w_high: false, show_ema: false, show_markers: false, show_all_trades: false },
      highlightedTradeId: 5,
      }),
      setConfig: vi.fn(),
      startReplay: vi.fn(),
      stopReplay: vi.fn(),
      reset: vi.fn(),
      setSelectedSymbol,
      setStrategyFilter: vi.fn(),
      setChartOptions: vi.fn(),
      setHighlightedTrade,
      loadSymbols: vi.fn(),
    });
    const { ReplayPage } = await import("./ReplayPage");
    render(() => <UIProvider>
        <ReplayPage />
      </UIProvider>,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(setSelectedSymbol).not.toHaveBeenCalled();
  });
});
