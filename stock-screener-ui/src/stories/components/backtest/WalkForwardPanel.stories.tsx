import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { WalkForwardPanel } from "@/components/backtest/WalkForwardPanel";
import type { Strategy } from "@/types/backtest";
import type { WalkForwardResponse, WalkForwardWindowSummary } from "@/types/walkforward";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./fixtures";

// Panel-local strategies: BT_STRATEGIES carries only "orb"; the select needs a
// second live option and proves the week-42 exclusion (accum_breakout is
// filtered out of the walk-forward select only, never the normal backtest one).
const WFO_STRATEGIES: Strategy[] = [
  { id: "orb", name: "ORB Breakout", description: "Opening range breakout", params: [] },
  { id: "ema_cross", name: "EMA Cross", description: "EMA crossover", params: [] },
  { id: "sr_breakout", name: "SR Breakout", description: "Support/resistance breakout", params: [] },
  { id: "accum_breakout", name: "Accum Breakout (week42)", description: "Week-42 strategy, excluded from walk-forward v1", params: [] },
];

function wfoWindow(windowIdx: number, overrides: Partial<WalkForwardWindowSummary> = {}): WalkForwardWindowSummary {
  return {
    window_idx: windowIdx,
    train_start: 0,
    train_end: 0,
    test_start: 0,
    test_end: 0,
    train_start_time: "2026-01-05T09:15:00",
    test_start_time: "2026-01-19T09:15:00",
    chosen_params: {},
    train_score: 2500,
    test_trade_count: 2,
    test_net_pnl: 1500,
    test_dropped_count: 0,
    ...overrides,
  };
}

// Frozen WFO response for the results play: three windows, window 2 carrying
// the backend-sanitised null score/PnL that the columns render as "—".
const WFO_FIXTURE_RESPONSE: WalkForwardResponse = {
  strategy: "orb",
  requested_strategy: "orb",
  variation_id: null,
  config: {
    strategy: "orb",
    requested_strategy: "orb",
    symbols: ["NETWEB", "SBILIFE"],
    days: 90,
    start: null,
    end: null,
    params: {},
    param_grid: [{}],
    window_mode: "days",
    train_days: 10,
    test_days: 5,
    step_days: 5,
    warmup_bars: 0,
    warmup_days: null,
    include_costs: true,
    timeframe: 5,
    score: "net_pnl",
  },
  per_symbol: {
    NETWEB: {
      windows: [
        wfoWindow(0),
        wfoWindow(1, {
          train_start_time: "2026-01-19T09:15:00",
          test_start_time: "2026-02-02T09:15:00",
          train_score: null,
          test_trade_count: 0,
          test_net_pnl: null,
        }),
      ],
      oos_trades: [],
      oos_trade_count: 2,
      total_oos_net_pnl: 1500,
      oos_gross_pnl: 1800,
      window_count: 2,
      bars: 1000,
      sessions: 40,
    },
    SBILIFE: {
      windows: [
        wfoWindow(0, {
          train_start_time: "2026-01-06T09:15:00",
          test_start_time: "2026-01-20T09:15:00",
          train_score: 1800,
          test_trade_count: 3,
          test_net_pnl: -400,
        }),
      ],
      oos_trades: [],
      oos_trade_count: 3,
      total_oos_net_pnl: -400,
      oos_gross_pnl: -200,
      window_count: 1,
      bars: 980,
      sessions: 40,
    },
  },
  oos_trades: [],
  totals: {
    oos_net_pnl: 1100,
    oos_gross_pnl: 1600,
    oos_trades: 5,
    windows: 3,
    symbols_tested: 2,
    symbols_succeeded: 2,
    symbols_skipped: 0,
  },
  skipped_symbols: [],
  cache_key: "storybook-fixture",
  run_time: "2026-02-20T00:00:00Z",
};

async function waitForElement(from: ParentNode, selector: string, timeoutMs = 3000): Promise<Element> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const el = from.querySelector(selector);
    if (el) return el;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

const meta: Meta = {
  title: "App/Backtest/Walk-Forward Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Rolling walk-forward panel (POST /api/backtest/walkforward): pick a strategy, symbols and day/bar windows; parameters are chosen on each train " +
          "window only and applied to the following test window. In the app the panel mounts inside the right rail's default-closed \"Walk-forward\" " +
          "CollapsiblePanel (useBacktestLayout DEFAULT_PANELS.walkforward = false), so the collapsed story wraps it the same way. The component takes " +
          "no result/error props — error and results are internal state reached only by submitting — so those two stories drive the real controls with " +
          "play functions (PatternControls precedent): the fractional story types 2.5 into Train days and clicks Run (validation blocks before any fetch), " +
          "and the results story stubs window.fetch with the frozen response below for the click only, restoring fetch afterwards. No component code is " +
          "hacked and no live backtest runs. Week-42 strategy ids are filtered out of the select (WFO_EXCLUDED_IDS); accum_breakout is included in the " +
          "fixture strategies to prove it never appears as an option.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const CollapsedByDefault: Story = {
  name: "Collapsed · page default (closed)",
  parameters: {
    docs: {
      description: {
        story:
          "Exactly how BacktestPage mounts it: a CollapsiblePanel (id walkforward) starting closed, panel body unmounted. Click the header to expand — " +
          "the open state here is a local signal mirroring useBacktestLayout's toggle.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(false);
      return (
        <Frame width={560}>
          <Stack gap="md">
            <CollapsiblePanel id="walkforward" title="Walk-forward" open={open()} onToggle={() => setOpen((v) => !v)}>
              <WalkForwardPanel strategies={WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
            </CollapsiblePanel>
            <Text size="xs" c="dimmed">
              Closed by default on the backtest page; the form mounts only after expanding. Click the header above to expand it here.
            </Text>
          </Stack>
        </Frame>
      );
    }),
};

export const ExpandedFormDefaults: Story = {
  name: "Expanded · form defaults (10/5/5 days)",
  parameters: {
    docs: {
      description: {
        story:
          "The bare mounted form: ORB Breakout selected, NETWEB + SBILIFE seeded, day windows at the component's real defaults — train 10 / test 5 / " +
          "step 5 days (bar mode defaults 100/50/50). Switch Window mode to bars to see the second triplet; the Run button is live but this story " +
          "never clicks it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={560}>
        <Stack gap="md">
          <WalkForwardPanel strategies={WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            Day defaults are the mounted 10/5/5 (DEFAULT_DAY_WINDOW in WalkForwardPanel.tsx); bar mode swaps to 100/50/50 without losing the day values.
          </Text>
        </Stack>
      </Frame>
    )),
};

export const FractionalWindowBlocked: Story = {
  name: "Validation · fractional window blocked",
  parameters: {
    docs: {
      description: {
        story:
          "Play types 2.5 into Train days and clicks Run walk-forward: the panel's whole-number guard fires inline (\"Train, test and step must be " +
          "whole numbers (no decimals).\") and no request is sent. Correcting the value clears the error without resubmitting.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={560}>
        <Stack gap="md">
          <WalkForwardPanel strategies={WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            The play function sets Train days to 2.5 and clicks Run — the error below the button is the panel's real validation state.
          </Text>
        </Stack>
      </Frame>
    )),
  play: async ({ canvasElement }) => {
    const train = canvasElement.querySelector<HTMLInputElement>('[data-testid="wfo-train-input"] input');
    if (!train) throw new Error("wfo-train-input not found");
    train.focus();
    setInputValue(train, "2.5");
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="wfo-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="wfo-error"]');
  },
};

export const ResultsFrozenResponse: Story = {
  name: "Results · frozen response, null score shows —",
  parameters: {
    docs: {
      description: {
        story:
          "Play stubs window.fetch for the walk-forward endpoint with a frozen 3-window response (NETWEB ×2, SBILIFE ×1) and clicks Run: totals line, " +
          "then the windows table. NETWEB window 2 has sanitised-null train_score/test_net_pnl, rendered as an em dash — never 0.0K or NaN. The stub " +
          "is removed as soon as the results land; no real request leaves Storybook.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <WalkForwardPanel strategies={WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            Frozen fixture response delivered through a play-scoped fetch stub (the panel has no result prop); window 2's null score/PnL cells are em dashes.
          </Text>
        </Stack>
      </Frame>
    )),
  play: async ({ canvasElement }) => {
    const originalFetch = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/backtest/walkforward")) {
        return new Response(JSON.stringify(WFO_FIXTURE_RESPONSE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;
    try {
      canvasElement.querySelector<HTMLButtonElement>('[data-testid="wfo-run-btn"]')?.click();
      await waitForElement(canvasElement, '[data-testid="wfo-results"]');
    } finally {
      window.fetch = originalFetch;
    }
  },
};
