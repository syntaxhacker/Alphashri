import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { BacktestHistory } from "@/components/backtest/BacktestHistory";
import type { BacktestHistoryItem } from "@/types/backtest";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./fixtures";

// Rows mirror BacktestHistory.test.tsx's fixture shape: one with Sharpe/MaxDD
// populated, one with null Sharpe/MaxDD (rendered as dashes), one with no timestamp.
const HISTORY_ROWS: BacktestHistoryItem[] = [
  {
    id: "bt-1",
    user_id: 1,
    strategy_id: "orb",
    strategy_name: "ORB Best",
    parameters: { days: 90 },
    symbols: ["RELIANCE", "TCS"],
    metrics: { total_pnl: 12500, total_pnl_pct: 8.4, win_rate: 62.5, total_trades: 16, sharpe_ratio: 1.25, max_drawdown_pct: -12.34 },
    created_at: "2026-11-10T10:30:00.000Z",
  },
  {
    id: "bt-2",
    user_id: 1,
    strategy_id: "ema_cross",
    strategy_name: "EMA Cross",
    parameters: { days: 180 },
    symbols: ["NETWEB", "INFY", "SBILIFE", "POWERGRID"],
    metrics: { total_pnl: -4200, total_pnl_pct: -3.1, win_rate: 44.0, total_trades: 27, sharpe_ratio: null, max_drawdown_pct: null },
    created_at: "2026-11-12T09:15:00.000Z",
  },
  {
    id: "bt-3",
    user_id: 1,
    strategy_id: "52w_chaser",
    strategy_name: "52W Chaser",
    parameters: { days: 365 },
    symbols: ["NETWEB"],
    metrics: { total_pnl: 6800, total_pnl_pct: 5.2, win_rate: 58.3, total_trades: 12, sharpe_ratio: 0.86, max_drawdown_pct: -8.2 },
    created_at: null,
  },
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * BacktestHistory has no data prop: it loads rows itself via
 * fetchBacktestHistory() when `active` (setActiveTab in the app). The unit
 * test vi.mocks the api + store modules, which Storybook cannot reuse, so
 * this story intercepts only the `/api/backtest/history*` paths at the
 * network boundary (same pattern as ThemeBoard/MarketGrid stories) and
 * delegates everything else. Restored on cleanup; no request leaves the page.
 */
function stubHistoryFetch(rows: BacktestHistoryItem[]): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/backtest/history/")) {
      if (method === "DELETE") return Promise.resolve(new Response(null, { status: 200 }));
      const id = decodeURIComponent(url.split("/api/backtest/history/")[1] ?? "");
      const row = rows.find((r) => r.id === id) ?? rows[0];
      return Promise.resolve(
        jsonResponse({
          ...row,
          results: [],
          totals: { gross_pnl: 0, total_costs: 0, net_pnl: 0, trades: 0, win_rate: 0 },
          variation_id: null,
        }),
      );
    }
    if (url.includes("/api/backtest/history")) return Promise.resolve(jsonResponse({ history: rows }));
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Backtest/History",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Saved backtest runs (src/components/backtest/BacktestHistory.tsx), shown when the History tab activates. " +
          "The component owns its fetch (fetchBacktestHistory), so the story stubs only the /api/backtest/history* paths " +
          "with frozen rows (see stubHistoryFetch) — the same network-boundary pattern as ThemeBoard/MarketGrid. " +
          "Load/Delete/Clear-all stay wired as in the app: Load fetches the stubbed details and writes the global backtest " +
          "store; Delete/Clear-all still ask window.confirm first. Rows include Sharpe/MaxDD values, null metrics (dash) " +
          "and a null created_at (date dash).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function historyStory(rows: BacktestHistoryItem[]) {
  const restore = stubHistoryFetch(rows);
  return solidStory(() => {
    onCleanup(restore);
    return (
      <Frame width={1024}>
        <BacktestHistory active onLoad={() => undefined} />
      </Frame>
    );
  });
}

export const HistoryLoaded: Story = {
  name: "History · saved rows (Sharpe/MaxDD + null metrics)",
  parameters: {
    docs: {
      description: {
        story:
          "Three frozen saved runs: ORB Best with Sharpe 1.25 / MaxDD -12.3%, EMA Cross with null Sharpe/MaxDD rendering as dashes, " +
          "and a 52W Chaser run with no timestamp. The symbols cell truncates after three names; Refresh re-reads the stub.",
      },
    },
  },
  render: () => historyStory(HISTORY_ROWS),
};

export const HistoryEmpty: Story = {
  name: "History · empty",
  parameters: {
    docs: {
      description: {
        story: "The stubbed history list is empty, so the component shows its No backtest history empty state.",
      },
    },
  },
  render: () => historyStory([]),
};
