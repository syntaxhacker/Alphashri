// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";

// Live ticks replace the snapshot object while every field keeps its value.
// The harness reproduces that and lets a test drive the notifications.
const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const holder: { state: any } = { state: null };
  return {
    holder,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    tick: () => listeners.forEach((cb) => cb()),
  };
});

vi.mock("../../state/paperTrading", () => ({
  getPaperTradingState: () => store.holder.state,
  subscribe: (cb: () => void) => store.subscribe(cb),
  subscribeToFields: (_fields: string[], cb: () => void) => store.subscribe(cb),
  setError: vi.fn(),
  setAvailableBots: vi.fn(),
  setSelectedSymbol: vi.fn(),
  setSelectedStrategyTab: vi.fn(),
  setSelectedTradeId: vi.fn(),
  setShowAllTrades: vi.fn(),
  setFilterBot: vi.fn(),
  setFilterStrategy: vi.fn(),
  setFilterFromDate: vi.fn(),
  setFilterToDate: vi.fn(),
  setPaperTradingView: vi.fn(),
  setChartData: vi.fn(),
  setChartTimeframe: vi.fn(),
  setChartFromDate: vi.fn(),
  setChartDataLive: vi.fn(),
  setChartTimeframeLive: vi.fn(),
  setChartFromDateLive: vi.fn(),
  setChartDataHistory: vi.fn(),
  setChartTimeframeHistory: vi.fn(),
  setChartFromDateHistory: vi.fn(),
}));

vi.mock("../../api/paperTrading", () => ({
  refreshLiveData: vi.fn().mockResolvedValue(undefined),
  initLiveAutoRefresh: vi.fn(),
  initBotAutoRefresh: vi.fn(),
  stopLiveAutoRefresh: vi.fn(),
  refreshBotLiveData: vi.fn().mockResolvedValue(undefined),
  listBots: vi.fn().mockResolvedValue([]),
  refreshHistoryData: vi.fn().mockResolvedValue(undefined),
  fetchStrategyConfig: vi.fn().mockResolvedValue({}),
  startBot: vi.fn().mockResolvedValue(undefined),
  stopBot: vi.fn().mockResolvedValue(undefined),
  startPaperBot: vi.fn().mockResolvedValue(undefined),
  stopPaperBot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../api/botControlApi", () => ({
  fetchBotSummaries: vi.fn().mockResolvedValue([]),
}));

vi.mock("./LivePriceUpdater", () => ({
  LivePriceUpdater: () => <div data-testid="live-price-updater" />,
}));
vi.mock("./PaperPortfolioCard", () => ({
  PaperPortfolioCard: () => <div data-testid="paper-portfolio-card" />,
}));
vi.mock("./PaperPositionsTable", () => ({
  PaperPositionsTable: () => <div data-testid="paper-positions-table" />,
}));
vi.mock("./PaperChart", () => ({
  PaperChart: () => <div data-testid="paper-chart" />,
}));
vi.mock("./PaperHistoryTable", () => ({
  PaperHistoryTable: () => <div data-testid="paper-history-table" />,
}));
vi.mock("./PaperSettings", () => ({
  PaperSettings: () => <div data-testid="paper-settings" />,
}));

vi.mock("@solidjs/router", () => ({
  useNavigate: vi.fn(() => vi.fn()),
  useLocation: vi.fn(() => ({ pathname: "/" })),
  useSearchParams: vi.fn(() => [new URLSearchParams(), vi.fn()]),
}));

vi.mock("../../hooks/useStoreSubscription", () => ({
  useStoreSubscription: vi.fn(),
}));

vi.mock("../common/BadgeComponents", () => ({
  StatusBadge: () => <div data-testid="bot-status" />,
}));

import { PaperTradingView } from "./PaperTradingView";

function setState(overrides: Record<string, unknown> = {}) {
  store.holder.state = {
    currentView: "live",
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
    filterSource: "equity",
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
    chartFromDate: null,
    chartDataLive: null,
    chartTimeframeLive: "5min",
    chartFromDateLive: null,
    chartDataHistory: null,
    chartTimeframeHistory: "5min",
    chartFromDateHistory: null,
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
    ...overrides,
  };
}

async function summaryCalls() {
  const { fetchBotSummaries } = await import("../../api/botControlApi");
  return vi.mocked(fetchBotSummaries);
}

describe("PaperTradingView live-tick timer", () => {
  beforeEach(() => {
    setState();
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("live ticks do not re-arm the delayed bot-summary refresh", async () => {
    vi.useFakeTimers();
    render(() => <PaperTradingView />);
    // Flush the mount loads (which already fetch summaries once).
    await vi.advanceTimersByTimeAsync(0);
    const calls = await summaryCalls();
    const afterMount = calls.mock.calls.length;
    expect(afterMount).toBe(1);

    // Ticks every 500ms for 2s: the trailing refresh must still land at 2s
    // instead of being pushed out by each tick.
    for (let i = 0; i < 4; i += 1) {
      store.holder.state = { ...store.holder.state };
      store.tick();
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(calls.mock.calls.length).toBe(afterMount + 1);
  });

  test("a botRunning flip re-arms the delayed refresh", async () => {
    vi.useFakeTimers();
    render(() => <PaperTradingView />);
    await vi.advanceTimersByTimeAsync(0);
    const calls = await summaryCalls();
    const afterMount = calls.mock.calls.length;

    store.holder.state = { ...store.holder.state, botRunning: true };
    store.tick();
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls.mock.calls.length).toBe(afterMount);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.mock.calls.length).toBe(afterMount + 1);
  });
});
