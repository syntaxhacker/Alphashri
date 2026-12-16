import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { WalkForwardPanel } from "@/components/backtest/WalkForwardPanel";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_RAIL_WIDTH,
  STORY_WFO_RESPONSE,
  STORY_WFO_STRATEGIES,
  jsonResponse,
} from "./BacktestStoryFixtures";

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

/** Play-scoped fetch stub for the walk-forward endpoint only; restored after the click lands. */
function stubWalkforwardFetch(body: unknown, status = 200): () => void {
  const originalFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/backtest/walkforward")) return jsonResponse(body, status);
    return originalFetch(input, init);
  }) as typeof fetch;
  return () => {
    window.fetch = originalFetch;
  };
}

const meta: Meta = {
  title: "App/Backtest/Walk-Forward Panel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Rolling walk-forward panel (POST /api/backtest/walkforward) at its real 440px rail width: pick a " +
          "strategy, symbols and day/bar windows; parameters are chosen on each train window only and applied to " +
          "the following test window. In the app it mounts inside the right rail's default-closed \"Walk-forward\" " +
          "panel. The component takes no result/error props — those states are internal and reached only by " +
          "submitting — so the validation, results and error stories drive the real controls with play functions " +
          "and a fetch stub scoped to the click. Week-42 ids are filtered out of the select (accum_breakout is in " +
          "the fixture strategies to prove it never appears).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const CollapsedByDefault: Story = {
  name: "Collapsed · page default, panel closed",
  parameters: {
    docs: {
      description: {
        story:
          "Exactly how BacktestPage mounts it: a CollapsiblePanel (id walkforward) starting closed, panel body " +
          "unmounted. Click the header to expand — the open state here is a local signal mirroring useBacktestLayout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(false);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH}>
          <Stack gap="md">
            <CollapsiblePanel id="walkforward" title="Walk-forward" open={open()} onToggle={() => setOpen((v) => !v)}>
              <WalkForwardPanel strategies={STORY_WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
            </CollapsiblePanel>
            <Text size="xs" c="dimmed">
              Closed by default on the backtest page; the form mounts only after expanding. Click the header above to expand it here.
            </Text>
          </Stack>
        </BacktestFrame>
      );
    }),
};

export const ExpandedFormDefaults: Story = {
  name: "Default · expanded form, 10/5/5 day windows",
  parameters: {
    docs: {
      description: {
        story:
          "The bare mounted form at rail width: ORB Breakout selected, NETWEB + SBILIFE seeded, day windows at the " +
          "component's real defaults — train 10 / test 5 / step 5 days (bar mode defaults 100/50/50). Switch Window " +
          "mode to bars to see the second triplet; this story never clicks Run.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="md">
          <WalkForwardPanel strategies={STORY_WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            Day defaults are the mounted 10/5/5 (DEFAULT_DAY_WINDOW in WalkForwardPanel.tsx); bar mode swaps to 100/50/50 without losing the day values.
          </Text>
        </Stack>
      </BacktestFrame>
    )),
};

export const FractionalWindowBlocked: Story = {
  name: "Validation · fractional window blocked before fetch",
  parameters: {
    docs: {
      description: {
        story:
          "Play types 2.5 into Train days and clicks Run walk-forward: the panel's whole-number guard fires inline " +
          "(\"Train, test and step must be whole numbers (no decimals).\") and no request is sent.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="md">
          <WalkForwardPanel strategies={STORY_WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            The play function sets Train days to 2.5 and clicks Run — the error below the button is the panel's real validation state.
          </Text>
        </Stack>
      </BacktestFrame>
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
  name: "Loaded · frozen results, null score renders as dash",
  parameters: {
    docs: {
      description: {
        story:
          "Play stubs window.fetch with the frozen 3-window response (NETWEB ×2, SBILIFE ×1) and clicks Run: totals " +
          "line (OOS net +₹398 over 5 trades), then the windows table. NETWEB window 2 has sanitised-null " +
          "train_score/test_net_pnl rendered as an em dash — never 0.0K or NaN. The stub is removed once results land.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="md">
          <WalkForwardPanel strategies={STORY_WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            Frozen fixture response delivered through a play-scoped fetch stub (the panel has no result prop); window 2's null score/PnL cells are em dashes.
          </Text>
        </Stack>
      </BacktestFrame>
    )),
  play: async ({ canvasElement }) => {
    const restore = stubWalkforwardFetch(STORY_WFO_RESPONSE);
    try {
      canvasElement.querySelector<HTMLButtonElement>('[data-testid="wfo-run-btn"]')?.click();
      await waitForElement(canvasElement, '[data-testid="wfo-results"]');
    } finally {
      restore();
    }
  },
};

export const RunRequestFailed: Story = {
  name: "Error · walk-forward request failed",
  parameters: {
    docs: {
      description: {
        story:
          "Play stubs the endpoint with a 500 and clicks Run: the panel's catch surfaces the failure in its " +
          "wfo-error alert (the api layer's message), keeping the entered form intact for a retry.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="md">
          <WalkForwardPanel strategies={STORY_WFO_STRATEGIES} initialSymbols={["NETWEB", "SBILIFE"]} />
          <Text size="xs" c="dimmed">
            The play function answers the run request with a 500 — the error alert below the button is the panel's real failure state.
          </Text>
        </Stack>
      </BacktestFrame>
    )),
  play: async ({ canvasElement }) => {
    const restore = stubWalkforwardFetch({ detail: "Walk-forward engine unavailable" }, 500);
    try {
      canvasElement.querySelector<HTMLButtonElement>('[data-testid="wfo-run-btn"]')?.click();
      await waitForElement(canvasElement, '[data-testid="wfo-error"]');
    } finally {
      restore();
    }
  },
};
