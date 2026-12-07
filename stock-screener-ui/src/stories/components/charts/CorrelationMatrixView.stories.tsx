import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { CorrelationMatrixView } from "@/components/market/CorrelationMatrixView";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { SNAPSHOT_LABEL } from "./market.fixtures";

type CorrelationScenario = "data" | "empty" | "loading" | "error";
type CorrelationArgs = { scenario: CorrelationScenario };

const SECTOR_NAMES = [
  "NIFTY 50",
  "NIFTY BANK",
  "NIFTY IT",
  "NIFTY PHARMA",
  "NIFTY AUTO",
  "NIFTY ENERGY",
] as const;

const MATRIX: number[][] = [
  [1, 0.82, 0.61, 0.24, 0.47, 0.58],
  [0.82, 1, 0.38, 0.12, 0.29, 0.44],
  [0.61, 0.38, 1, -0.18, 0.22, 0.31],
  [0.24, 0.12, -0.18, 1, -0.34, -0.12],
  [0.47, 0.29, 0.22, -0.34, 1, 0.66],
  [0.58, 0.44, 0.31, -0.12, 0.66, 1],
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * CorrelationMatrixView fetches via `fetchWithAuth` (the unit tests mock that
 * module), so the story intercepts only the correlation path at the network
 * boundary and delegates everything else. No request leaves the page.
 */
function stubCorrelationFetch(scenario: CorrelationScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/sector/correlation")) return original(input, init);
    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") return Promise.resolve(jsonResponse({ detail: "correlation down" }, 503));
    if (scenario === "empty") {
      return Promise.resolve(
        jsonResponse({ sectors: [], sector_names: [], correlation_matrix: [], last_updated: "2026-11-20T15:30:00+05:30" }),
      );
    }
    return Promise.resolve(
      jsonResponse({
        sectors: [],
        sector_names: [...SECTOR_NAMES],
        correlation_matrix: MATRIX,
        last_updated: "2026-11-20T15:30:00+05:30",
      }),
    );
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta<CorrelationArgs> = {
  title: "App/Components/CorrelationMatrixView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Sector correlation' renderer from src/components/market/CorrelationMatrixView.tsx: " +
          "a sector × sector heatmap on the non-P&L VIZ_SCALE ramp (−1 inverse · +1 co-movement), with short " +
          "column codes and full row names. It owns its fetch, so this story stubs only that one path with a " +
          "frozen 6×6 payload — no network. Refresh replays the same fixture.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty", "loading", "error"],
      description: "Frozen 6×6 payload, or the empty / loading / error state.",
    },
  },
};
export default meta;
type Story = StoryObj<CorrelationArgs>;

const correlationStory = (args: CorrelationArgs) => {
  const restore = stubCorrelationFetch(args.scenario);
  return solidStory(() => {
    onCleanup(restore);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector correlation · 90-day lookback"
          detail={SNAPSHOT_LABEL}
          meta="stubbed /api/sector/correlation · correlation, not gain/loss"
          testId="story-correlation-frame"
        >
          <ChartStage>
            <CorrelationMatrixView rows={[]} currency="INR" />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });
};

export const Playground: Story = {
  render: (args) => correlationStory(args),
};

/** An empty names/matrix payload is the explicit empty state, never a blank grid. */
export const Empty: Story = {
  render: (args) => correlationStory({ ...args, scenario: "empty" }),
};

/** The correlation request never settles, holding the skeleton grid. */
export const Loading: Story = {
  render: (args) => correlationStory({ ...args, scenario: "loading" }),
};

export const Error: Story = {
  render: (args) => correlationStory({ ...args, scenario: "error" }),
};
