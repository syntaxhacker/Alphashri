import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { BacktestPage } from "@/components/backtest/BacktestPage";
import { resetBacktestState } from "@/state/backtest";
import { resetHolidays } from "@/state/holidays";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestPageFrame,
  stubBacktestPageFetch,
  type BacktestFetchScenario,
} from "./BacktestStoryFixtures";

// Full-shell page stories for BacktestPage (src/components/backtest/BacktestPage.tsx):
// toolbar + chart surface + the right rail (Config / Results / Trades / Edge /
// Walk-forward) composed exactly as the route mounts it, at 1440×900.
//
// The page owns no data props: it reads the global backtest + holiday stores and
// its mount effects call the api modules, all of which funnel through
// fetchWithAuth -> global fetch (src/state/auth.ts). Vitest mocks those api
// modules with vi.mock, which Storybook cannot reuse, so these stories intercept
// window.fetch at the network boundary instead (see stubBacktestPageFetch in
// BacktestStoryFixtures) and answer every /api/* path the shell can fire with
// frozen payloads. The stub is restored on cleanup.
//
// The backtest store is module-global, so each story resets it (and the holiday
// store + persisted layout) before mount and again on teardown. Note on Docs
// mode: Storybook renders every story in the group into one page, and all
// instances share the one global store, so the Docs page converges them to the
// last state — view these stories in Canvas (story) mode, where each mounts
// alone after a reset.

const LAYOUT_STORAGE_KEY = "alphashri.backtest.layout.v1";

function resetPageStores(): void {
  localStorage.removeItem(LAYOUT_STORAGE_KEY);
  resetBacktestState();
  resetHolidays();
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

function pageStory(runScenario: BacktestFetchScenario) {
  resetPageStores();
  const restore = stubBacktestPageFetch(runScenario);
  return solidStory(() => {
    onCleanup(() => {
      restore();
      resetPageStores();
    });
    return (
      <BacktestPageFrame>
        <BacktestPage />
      </BacktestPageFrame>
    );
  });
}

const meta: Meta = {
  title: "App/Backtest/Page",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The backtest route shell (BacktestPage.tsx) composed whole at 1440×900: toolbar, full-bleed chart " +
          "surface with the post-run equity section, and the right rail (Config / Results / Trades / Edge AI / " +
          "Walk-forward). Its children have their own stories; here the real page mounts over the real global " +
          "stores after a reset (ORB selected, NETWEB + SBILIFE, 90 days, costs on) with every api call answered " +
          "at the window.fetch boundary from frozen payloads (BacktestStoryFixtures). View in Canvas mode: the " +
          "Docs page mounts all stories over the one shared global store, so they converge there.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const EmptyPreRun: Story = {
  name: "Empty · pre-run, ORB defaults with NETWEB + SBILIFE",
  parameters: {
    docs: {
      description: {
        story:
          "Before any run: toolbar shows ORB with 2 symbols / 90d, the chart surface shows the \"Ready to backtest\" " +
          "empty card with the strategy and symbols steps already done, Config is open with generated ORB params, " +
          "and Results / Trades / Edge / Walk-forward sit collapsed in the rail. Clicking Run in this story uses " +
          "the same frozen run response as the results story.",
      },
    },
  },
  render: () => pageStory("immediate"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="backtest-empty-state"]');
  },
};

export const ResultsLoaded: Story = {
  name: "Loaded · after fixture run, chart + equity + trades",
  parameters: {
    docs: {
      description: {
        story:
          "Play clicks the real toolbar Run button: the stubbed POST /api/backtest/run returns the frozen " +
          "two-symbol response (net +₹19,500 over 60 trades) and the real api normaliser seeds the stores, so " +
          "Results auto-opens with the provenance line and totals, the chart shows the NETWEB session with ORB " +
          "zone and markers, the pooled equity curve appears under the chart, and play then opens the Trades " +
          "panel to show NETWEB's trade row and parks Config shut — with Results+Trades open in the 900px page, " +
          "Config's flex share is shorter than its form and its param inputs clip at the Days row (D4).",
      },
    },
  },
  render: () => pageStory("immediate"),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="toolbar-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="results-badge"]');
    await waitForElement(canvasElement, '[data-testid="chart-container"]');
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="panel-toggle-trades"]')?.click();
    await waitForElement(canvasElement, '[data-testid="trade-history-panel"]');
    // Park Config (D4): at this panel mix its body is squeezed under the Days
    // row; a parked header is the honest post-run rail state, not a clipped form.
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="panel-toggle-config"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
  },
};

export const LoadingRunInFlight: Story = {
  name: "Loading · run in flight, progress overlay",
  parameters: {
    docs: {
      description: {
        story:
          "Play clicks Run with the run request held pending forever: the page shows the \"Running…\" toolbar " +
          "state and the centred progress overlay over the suppressed empty card — the single progress surface " +
          "while runBacktest is in flight. The loading state is the real in-flight state, not a seeded flag.",
      },
    },
  },
  render: () => pageStory("pending"),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="toolbar-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="progress-overlay"]');
  },
};

export const ErrorRunFailed: Story = {
  name: "Error · run request failed, backtest-error banner",
  parameters: {
    docs: {
      description: {
        story:
          "Play clicks Run with the run request answered 500: the page surfaces the failure in its backtest-error " +
          "banner over the chart surface, keeping the pre-run config intact for a retry.",
      },
    },
  },
  render: () => pageStory("failing"),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="toolbar-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="backtest-error"]');
  },
};
