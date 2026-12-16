import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { AggregatedDashboard } from "@/components/paper-trading/AggregatedDashboard";
import { PerformanceAnalytics } from "@/components/paper-trading/PerformanceAnalytics";
import { resetPaperTradingState, setAvailableBots } from "@/state/paperTrading";
import type { AnalyticsData, PaperDashboardAnalyticsData } from "@/types/paperTrading";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./fixtures";

// Full-page stories for the two fetch-owning paper-trading analytics surfaces
// (AggregatedDashboard.tsx, PerformanceAnalytics.tsx), previously recorded only
// as excluded in the containers/paper-containers CoverageNotes: both are
// zero-prop, read the global paper-trading store, and fire their fetch from an
// effect on mount (fetchDashboardAnalytics / fetchAnalytics). Their unit tests
// vi.mock ../../api/paperTrading and the ECharts host, which Storybook cannot
// reuse. These stories follow the BacktestPage/AgriPage precedent instead:
// reset the global store (and seed availableBots, the test's bot-filter seed),
// then intercept window.fetch — the boundary apiFetch -> fetchWithAuth funnels
// into (src/state/auth.ts) — and answer the two analytics paths with frozen
// payloads copied from the components' own tests. The real ECharts host draws
// (WatchlistAndSymbols precedent). Unstubbed /api paths get a deterministic
// 404; non-/api requests delegate to the original fetch. Both the stub and the
// store are restored/reset on cleanup. Note on Docs mode: Storybook renders
// every story in the group over the one shared global store, so they converge
// there — view in Canvas mode, where each mounts alone after a reset.

const DASHBOARD_LOADED: PaperDashboardAnalyticsData = {
  period: { preset: "30D", from_date: "2026-06-15", to_date: "2026-07-15", bot_id: "all", trade_count: 4 },
  summary: {
    total_trades: 4,
    winners: 2,
    losers: 2,
    win_rate: 50,
    total_gross_pnl: 12000,
    total_net_pnl: 9840,
    total_costs: 2160,
    avg_win: 4300,
    avg_loss: -1380,
    profit_factor: 3.12,
    avg_hold_minutes: 72,
    max_drawdown: 2100,
    max_drawdown_pct: 12.5,
    best_day: { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
    worst_day: { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
  },
  bot_rankings: [
    {
      bot_id: "bot-1",
      bot_name: "ORB Bot",
      running: true,
      total_net_pnl: 12800,
      total_trades: 42,
      win_rate: 61.9,
      profit_factor: 1.92,
      max_drawdown: 2100,
      max_drawdown_pct: 8.3,
      avg_hold_minutes: 55,
    },
    {
      bot_id: "bot-2",
      bot_name: "EMA Bot",
      running: false,
      total_net_pnl: -3050,
      total_trades: 19,
      win_rate: 47.4,
      profit_factor: 0.82,
      max_drawdown: 2400,
      max_drawdown_pct: 11.1,
      avg_hold_minutes: 80,
    },
  ],
  strategy_rankings: [
    {
      bot_id: "bot-1",
      bot_name: "ORB Bot",
      strategy_id: 1,
      strategy_name: "ORB Best",
      total_net_pnl: 12800,
      total_trades: 42,
      win_rate: 61.9,
      profit_factor: 1.92,
      avg_hold_minutes: 55,
    },
  ],
  daily_pnl: [
    { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
    { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
  ],
  equity_curve: [
    { date: "2026-07-12", cumulative_pnl: 4250 },
    { date: "2026-07-14", cumulative_pnl: 2150 },
  ],
  drawdown: [
    { date: "2026-07-12", drawdown: 0, drawdown_pct: 0 },
    { date: "2026-07-14", drawdown: 2100, drawdown_pct: 49.41 },
  ],
  biggest_winners: [
    {
      trade_id: "TRADE-000001",
      symbol: "RELIANCE",
      bot_id: "bot-1",
      bot_name: "ORB Bot",
      strategy_id: 1,
      strategy_name: "ORB Best",
      side: "BUY",
      entry_time: "2026-07-12T09:20:00+05:30",
      exit_time: "2026-07-12T10:20:00+05:30",
      net_pnl: 4250,
      pnl_pct: 2.4,
      exit_reason: "TP",
      hold_duration_minutes: 60,
    },
  ],
  biggest_losers: [
    {
      trade_id: "TRADE-000002",
      symbol: "TCS",
      bot_id: "bot-2",
      bot_name: "EMA Bot",
      strategy_id: 2,
      strategy_name: "EMA Cross",
      side: "SELL",
      entry_time: "2026-07-14T09:20:00+05:30",
      exit_time: "2026-07-14T10:20:00+05:30",
      net_pnl: -2100,
      pnl_pct: -1.1,
      exit_reason: "SL",
      hold_duration_minutes: 60,
    },
  ],
  symbol_performance: [
    { symbol: "RELIANCE", total_net_pnl: 4250, total_trades: 1, win_rate: 100 },
    { symbol: "TCS", total_net_pnl: -2100, total_trades: 1, win_rate: 0 },
  ],
  exit_reasons: [
    { reason: "TP", count: 1, pct: 50 },
    { reason: "SL", count: 1, pct: 50 },
  ],
};

// The zero-trade collapse pinned by AggregatedDashboard.test: the component
// folds any payload whose summary.total_trades is 0 into its single empty state.
const DASHBOARD_EMPTY: PaperDashboardAnalyticsData = {
  ...DASHBOARD_LOADED,
  summary: { ...DASHBOARD_LOADED.summary, total_trades: 0 },
  period: { ...DASHBOARD_LOADED.period, trade_count: 0 },
};

const ANALYTICS_LOADED: AnalyticsData = {
  summary: {
    total_trades: 10,
    winners: 6,
    losers: 4,
    win_rate: 60,
    total_gross_pnl: 5000,
    total_net_pnl: 4500,
    total_costs: 500,
    avg_win: 1000,
    avg_loss: -375,
    profit_factor: 2.0,
    max_drawdown: 500,
    max_drawdown_pct: 10,
    final_pnl: 4500,
  },
  daily_pnl: [
    { date: "2026-05-01", pnl: 500, net_pnl: 500, trades: 1, winners: 1, losers: 0 },
    { date: "2026-05-02", pnl: -200, net_pnl: -200, trades: 1, winners: 0, losers: 1 },
  ],
  equity_curve: [
    { date: "2026-05-01", cumulative_pnl: 500 },
    { date: "2026-05-02", cumulative_pnl: 300 },
    { date: "2026-05-03", cumulative_pnl: 800 },
  ],
  drawdown: [
    { date: "2026-05-01", drawdown: 0, drawdown_pct: 0 },
    { date: "2026-05-02", drawdown: 500, drawdown_pct: -5 },
  ],
  monthly_pnl: [{ month: "2026-05", pnl: 4500 }],
  symbol_performance: [
    { symbol: "RELIANCE", trades: 10, winners: 6, losers: 4, win_rate: 60, net_pnl: 4500, total_costs: 500 },
  ],
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type PaperAnalyticsScenario =
  | "dashboard-loaded"
  | "dashboard-empty"
  | "dashboard-loading"
  | "analytics-loaded"
  | "analytics-error"
  | "analytics-loading";

/**
 * Network-boundary stub for the two analytics paths. "loading" never settles
 * the request (the BacktestPage loading precedent), holding the page in its
 * genuine in-flight state; "analytics-error" answers 500, which fetchAnalytics
 * turns into analyticsLoading=false with analyticsData still null — the
 * component's designed empty state.
 */
function stubPaperAnalyticsFetch(scenario: PaperAnalyticsScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/paper/dashboard/analytics")) {
      if (scenario === "dashboard-loading") return new Promise<Response>(() => {});
      return Promise.resolve(
        jsonResponse(scenario === "dashboard-empty" ? DASHBOARD_EMPTY : DASHBOARD_LOADED),
      );
    }
    if (url.includes("/api/paper/analytics")) {
      if (scenario === "analytics-loading") return new Promise<Response>(() => {});
      if (scenario === "analytics-error") {
        return Promise.resolve(jsonResponse({ detail: "analytics unavailable" }, 500));
      }
      return Promise.resolve(jsonResponse(ANALYTICS_LOADED));
    }
    if (url.includes("/api/")) {
      return Promise.resolve(jsonResponse({ detail: "Not stubbed in the DashboardAndAnalytics story" }, 404));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

function resetPaperStores(): void {
  resetPaperTradingState();
  setAvailableBots([{ id: "bot-1", name: "ORB Bot", strategies: [], is_active: true, live_trading: false }]);
}

async function waitForElement(from: ParentNode, selector: string, timeoutMs = 3000): Promise<Element> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const el = from.querySelector(selector);
    if (el) return el;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function waitForText(from: ParentNode, text: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((from as HTMLElement).textContent?.includes(text)) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for text ${text}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function dashboardStory(scenario: PaperAnalyticsScenario) {
  resetPaperStores();
  const restore = stubPaperAnalyticsFetch(scenario);
  return solidStory(() => {
    onCleanup(() => {
      restore();
      resetPaperStores();
    });
    return (
      <Frame width={1440}>
        <AggregatedDashboard />
      </Frame>
    );
  });
}

function analyticsStory(scenario: PaperAnalyticsScenario) {
  resetPaperStores();
  const restore = stubPaperAnalyticsFetch(scenario);
  return solidStory(() => {
    onCleanup(() => {
      restore();
      resetPaperStores();
    });
    return (
      <Frame width={1200}>
        <PerformanceAnalytics />
      </Frame>
    );
  });
}

const meta: Meta = {
  title: "App/Paper Trading/Dashboard & Analytics",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The two fetch-owning paper-trading analytics pages composed whole: AggregatedDashboard (summary strip, equity curve, " +
          "bot ranking/comparison, daily P&L, drawdown, exit mix, strategy table, biggest winners/losers, symbol performance) and " +
          "PerformanceAnalytics (summary cards, equity curve, daily P&L, drawdown, monthly P&L). Both were previously recorded only " +
          "as excluded in the containers/paper-containers CoverageNotes — zero-prop store readers whose mount effects call " +
          "fetchDashboardAnalytics / fetchAnalytics. Here each mounts over the real global store after resetPaperTradingState() " +
          "(plus the unit test's setAvailableBots seed for the bot filter), and every api-module call is answered at the " +
          "window.fetch boundary that apiFetch -> fetchWithAuth funnels into (src/state/auth.ts), with frozen payloads copied from " +
          "AggregatedDashboard.test.tsx / PerformanceAnalytics.test.tsx. The real ECharts host draws. No request leaves the page. " +
          "View in Canvas mode: the Docs page mounts all stories over the one shared global store, so they converge there.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DashboardLoaded: Story = {
  name: "AggregatedDashboard · loaded (30D, all bots)",
  parameters: {
    docs: {
      description: {
        story:
          "The mount effect fires fetchDashboardAnalytics(preset 30D, botId all); the stub answers the frozen dashboard payload, " +
          "so the summary strip (Net P&L, Win Rate, Profit Factor, Max DD, Trades, Costs), equity curve, bot ranking and comparison, " +
          "daily P&L, drawdown, exit mix, strategy table, winners/losers and symbol tables render over the real store. The bot " +
          "filter is seeded with ORB Bot, and Refresh / preset buttons stay wired against the same stubbed payload.",
      },
    },
  },
  render: () => dashboardStory("dashboard-loaded"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="equity-curve-chart"]');
    await waitForText(canvasElement, "Bot Ranking");
  },
};

export const DashboardEmpty: Story = {
  name: "AggregatedDashboard · empty (zero trades)",
  parameters: {
    docs: {
      description: {
        story:
          "The stub answers a payload whose summary.total_trades is 0: the dashboard collapses it to its single designed empty " +
          "state (\"No closed trades found for this period.\") under the filter row, with no charts or tables (the zero-trade " +
          "collapse pinned by AggregatedDashboard.test).",
      },
    },
  },
  render: () => dashboardStory("dashboard-empty"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, ".paper-dashboard-empty");
  },
};

export const DashboardLoading: Story = {
  name: "AggregatedDashboard · loading (request in flight)",
  parameters: {
    docs: {
      description: {
        story:
          "The dashboard-analytics request never settles (the BacktestPage loading precedent), so with no data yet the page shows " +
          "its genuine initial-loading state: centred Loader with \"Loading dashboard...\" under the header and filters. No seeded " +
          "loading flag — this is the real in-flight state.",
      },
    },
  },
  render: () => dashboardStory("dashboard-loading"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, ".paper-dashboard-loading");
  },
};

export const AnalyticsLoaded: Story = {
  name: "PerformanceAnalytics · loaded (30d)",
  parameters: {
    docs: {
      description: {
        story:
          "The mount effect fires fetchAnalytics(30); the stub answers the frozen analytics payload, so the eight summary cards " +
          "(Total, Win Rate, PF, Trades, Max DD, Avg Win, Avg Loss, Costs) and the Equity Curve / Daily P&L / Drawdown / Monthly " +
          "P&L charts render over the real store. The 7d/30d/90d SegmentedControl stays wired against the same stubbed " +
          "/api/paper/analytics payload — the stub ignores days_back, exactly like the test's module mock.",
      },
    },
  },
  render: () => analyticsStory("analytics-loaded"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="monthly-pnl-chart"]');
    await waitForText(canvasElement, "Performance Analytics");
  },
};

export const AnalyticsEmpty: Story = {
  name: "PerformanceAnalytics · empty (fetch failed, no data)",
  parameters: {
    docs: {
      description: {
        story:
          "/api/paper/analytics answers 500: fetchAnalytics catches, clears analyticsLoading and leaves analyticsData null, so the " +
          "component shows its designed empty state (\"No analytics data available yet.\"). This is the same surface a first visit " +
          "with no closed trades reaches.",
      },
    },
  },
  render: () => analyticsStory("analytics-error"),
  play: async ({ canvasElement }) => {
    await waitForText(canvasElement, "No analytics data available yet.");
  },
};

export const AnalyticsLoading: Story = {
  name: "PerformanceAnalytics · loading (request in flight)",
  parameters: {
    docs: {
      description: {
        story:
          "The analytics request never settles (the BacktestPage loading precedent): analyticsLoading stays true and the component " +
          "shows its centred Loader — the genuine in-flight state, not a seeded flag.",
      },
    },
  },
  render: () => analyticsStory("analytics-loading"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[role="progressbar"]');
  },
};
