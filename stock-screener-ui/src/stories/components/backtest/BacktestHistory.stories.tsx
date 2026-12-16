import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { BacktestHistory } from "@/components/backtest/BacktestHistory";
import type { BacktestHistoryItem } from "@/types/backtest";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_HISTORY_ROWS,
  STORY_RAIL_WIDTH,
  jsonResponse,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/History",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Saved backtest runs (BacktestHistory.tsx) as shown in the left panel's History tab at the 440px rail " +
          "width. The component owns its fetch (fetchBacktestHistory when active), so stories stub only the " +
          "/api/backtest/history* paths at the window.fetch boundary. The nine-column table's 984px minimum is " +
          "afforded by its own internal scrollport + hint inside the rail. Note: the api helper swallows fetch " +
          "failures to an empty list, so there is no reachable error surface to story — a failed load reads as Empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

type HistoryScenario = "loaded" | "empty" | "pending";

/**
 * BacktestHistory has no data prop: it loads rows itself via fetchBacktestHistory()
 * when `active`. The unit test vi.mocks the api + store modules, which Storybook
 * cannot reuse, so these stories intercept only the /api/backtest/history* paths
 * at the network boundary and delegate everything else. Restored on cleanup.
 */
function stubHistoryFetch(scenario: HistoryScenario, rows: BacktestHistoryItem[]): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/backtest/history")) {
      if (scenario === "pending") return new Promise<Response>(() => {});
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
      return Promise.resolve(jsonResponse({ history: scenario === "empty" ? [] : rows }));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

function historyStory(scenario: HistoryScenario, rows: BacktestHistoryItem[] = STORY_HISTORY_ROWS, height = 520) {
  const restore = stubHistoryFetch(scenario, rows);
  return solidStory(() => {
    onCleanup(restore);
    return (
      // padded=false: the rail panel body is edge-to-edge in the app, so the frame
      // must not eat 32px the real panel never spends (D6 framing).
      <BacktestFrame width={STORY_RAIL_WIDTH} height={height} padded={false}>
        <BacktestHistory active onLoad={() => undefined} />
      </BacktestFrame>
    );
  });
}

export const HistoryLoaded: Story = {
  name: "Loaded · saved runs with null metrics at rail width",
  parameters: {
    docs: {
      description: {
        story:
          "Three frozen saved runs: ORB Best with Sharpe 1.25 / MaxDD −12.3%, EMA Cross with null Sharpe/MaxDD " +
          "rendering as dashes, and a 52W Chaser run with no timestamp. Load/Delete/Clear-all stay wired as in " +
          "the app; the symbols cell truncates after three names.",
      },
    },
  },
  render: () => historyStory("loaded"),
};

export const HistoryEmpty: Story = {
  name: "Empty · no saved runs",
  parameters: {
    docs: {
      description: {
        story: "The stubbed history list is empty, so the component shows its No backtest history empty state at rail width.",
      },
    },
  },
  render: () => historyStory("empty", [], 320),
};

export const HistoryLoading: Story = {
  name: "Loading · history request in flight",
  parameters: {
    docs: {
      description: {
        story:
          "The history request never settles (pending stub): the component holds its InlineLoader state — the same " +
          "never-resolving precedent as the loading stories in other groups.",
      },
    },
  },
  render: () => historyStory("pending", [], 260),
};
