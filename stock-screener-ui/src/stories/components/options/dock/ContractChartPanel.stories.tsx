import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import { Box, Text } from "@/ui";
import { ContractChartPanel, type ContractChartSelection } from "@/components/options-dock/contract/ContractChartPanel";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen } from "../workspace/workspaceStoryFixtures";

const FIXTURE_LABEL =
  "frozen contract candles (IRFC 90 CE · 23 Nov) through a scoped /api/options/contract-chart stub · no network";

/** Selection mirrors ContractChartPanel.test.tsx (SELECTION) so story and test pin the same chrome. */
const SELECTION: ContractChartSelection = {
  instrumentKey: "NSE_FO|123",
  symbol: "IRFC",
  expiry: "2026-11-23",
  strike: 90,
  side: "CE",
  ltp: 3.45,
  spot: 89.2,
};

type ContractScenario = "data" | "empty" | "loading" | "error-once";

/**
 * Deterministic premium candles on the 5m grid from 09:15 IST: a gentle drift
 * up with a mid-session dip, so the loaded chart shows real bodies and wicks.
 * Timestamps stay ISO (+05:30) exactly like the wire payload the panel's
 * decoder accepts; interval only echoes back into the envelope.
 */
function fixtureCandles(): { t: string; o: number; h: number; l: number; c: number; v: number; oi: number }[] {
  return Array.from({ length: 48 }, (_, i) => {
    const minutes = 9 * 60 + 15 + i * 5;
    const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
    const mm = String(minutes % 60).padStart(2, "0");
    const open = 3.2 + i * 0.045 + Math.sin(i / 5) * 0.28 + (i >= 20 && i <= 30 ? -0.35 : 0);
    const close = open + (i % 4 === 3 ? -0.18 : 0.22);
    return {
      t: `2026-11-17T${hh}:${mm}:00+05:30`,
      o: +open.toFixed(2),
      h: +(Math.max(open, close) + 0.12).toFixed(2),
      l: +(Math.min(open, close) - 0.12).toFixed(2),
      c: +close.toFixed(2),
      v: 900 + ((i * 137) % 1100),
      oi: 4500 + i * 55,
    };
  });
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * The panel owns its fetch (fetchContractCandles on mount/interval/refresh, no
 * data prop; its test vi.mocks @/api/optionsContractChart + TradingViewChart,
 * which Storybook cannot reuse). These stories intercept only the
 * contract-chart path at the network boundary — the spotHistoryStub /
 * BacktestHistory precedent — and delegate everything else. The real
 * TradingViewChart paints the stubbed candles. Restored on cleanup
 * (disposeSolidStories), so interval switches and Retry stay stubbed for the
 * life of the story. "error-once" fails the first request with the backend's
 * unavailable code so Retry visibly recovers.
 */
function stubContractFetch(scenario: ContractScenario): () => void {
  const original = window.fetch;
  let attempts = 0;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/options/contract-chart")) return original(input, init);
    if (scenario === "loading") return new Promise<Response>(() => {});
    attempts += 1;
    if (scenario === "error-once" && attempts === 1) {
      return Promise.resolve(jsonResponse({ detail: "options_contract_chart_unavailable" }, 503));
    }
    const interval = new URL(url, window.location.origin).searchParams.get("interval") ?? "5m";
    return Promise.resolve(
      jsonResponse({
        instrument_key: SELECTION.instrumentKey,
        interval,
        candles: scenario === "empty" ? [] : fixtureCandles(),
        source: "chain10s",
        cached: false,
        empty_reason: scenario === "empty" ? "no_chain_data" : null,
      }),
    );
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Options/Dock/ContractChartPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The single-contract premium chart (src/components/options-dock/contract/ContractChartPanel.tsx): " +
          "back chrome with the contract title, LTP/spot readouts, 1m/5m/15m interval chips and refresh, over " +
          "a TradingViewChart candle series fetched from GET /api/options/contract-chart. It owns its fetch " +
          "(no data prop), so each story installs a scoped window.fetch stub for that one path with frozen " +
          "candles mirroring ContractChartPanel.test.tsx — no API is called and @/ui/the chart are never mocked. " +
          "Back echoes into the readout above the panel.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function contractStory(scenario: ContractScenario, selection: ContractChartSelection = SELECTION) {
  const restore = stubContractFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [last, setLast] = createSignal("—");
    return (
      <Specimen width={DOCK_W} height={640}>
        <Box className="flex h-full min-h-0 flex-col">
          <Text size="xs" c="dimmed" className="px-2 py-1" aria-live="polite">
            {`${FIXTURE_LABEL} · last action: ${last()}`}
          </Text>
          <Box className="flex min-h-0 flex-1 flex-col">
            <ContractChartPanel
              selection={selection}
              onBack={() => setLast("back to option chain")}
            />
          </Box>
        </Box>
      </Specimen>
    );
  });
}

export const Loaded: Story = {
  name: "ContractChartPanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "IRFC 90 CE · 23 Nov at the frozen LTP ₹3.45 / spot 89.20: the 5m default series paints real " +
          "candles; switching 1m/15m re-fetches through the stub (previous chart dims while loading), " +
          "refresh re-fetches the current interval, and Back echoes above the panel.",
      },
    },
  },
  render: () => contractStory("data"),
};

export const LoadedNoLtp: Story = {
  name: "ContractChartPanel · loaded, no LTP",
  parameters: {
    docs: {
      description: {
        story: "A selection with ltp null renders the LTP readout as an em dash while spot and chart still paint.",
      },
    },
  },
  render: () => contractStory("data", { ...SELECTION, ltp: null }),
};

export const Empty: Story = {
  name: "ContractChartPanel · empty",
  parameters: {
    docs: {
      description: {
        story:
          "A successful response with zero candles (empty_reason no_chain_data) swaps the chart for the " +
          "“No recorded prints for this contract yet” empty state inside the chart frame.",
      },
    },
  },
  render: () => contractStory("empty"),
};

export const Loading: Story = {
  name: "ContractChartPanel · loading",
  parameters: {
    docs: {
      description: {
        story:
          "The contract-chart request never settles: the header chrome stays live (refresh disabled) over " +
          "the loading skeleton — the same state shown before the first frame on a slow feed.",
      },
    },
  },
  render: () => contractStory("loading"),
};

export const ErrorRetryRecovers: Story = {
  name: "ContractChartPanel · error, retry recovers",
  parameters: {
    docs: {
      description: {
        story:
          "The first request fails 503 (options_contract_chart_unavailable → “The option chart service is " +
          "unavailable right now”) and paints the error state with Retry; clicking Retry re-fetches through " +
          "the stub and the candles land.",
      },
    },
  },
  render: () => contractStory("error-once"),
};
