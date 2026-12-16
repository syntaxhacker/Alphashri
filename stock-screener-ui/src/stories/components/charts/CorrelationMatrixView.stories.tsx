import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { CorrelationMatrixView } from "@/components/market/CorrelationMatrixView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT, jsonResponse, stubFetchPath } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { SNAPSHOT_LABEL } from "./market.fixtures";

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

type Scenario = "data" | "empty" | "loading" | "error";

/**
 * CorrelationMatrixView fetches via `fetchWithAuth` (the unit tests mock that
 * module), so the story intercepts only the correlation path at the network
 * boundary and delegates everything else. No request leaves the page.
 */
function stubCorrelationFetch(scenario: Scenario): () => void {
  return stubFetchPath("/api/sector/correlation", () => {
    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") return jsonResponse({ detail: "correlation down" }, 503);
    if (scenario === "empty") {
      return jsonResponse({ sectors: [], sector_names: [], correlation_matrix: [], last_updated: "2026-11-20T15:30:00+05:30" });
    }
    return jsonResponse({
      sectors: [],
      sector_names: [...SECTOR_NAMES],
      correlation_matrix: MATRIX,
      last_updated: "2026-11-20T15:30:00+05:30",
    });
  });
}

const meta: Meta = {
  title: "App/Charts/CorrelationMatrixView",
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
};
export default meta;
type Story = StoryObj;

const correlationStory = (scenario: Scenario, title: string) => {
  const restore = stubCorrelationFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · stubbed /api/sector/correlation`}>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <CorrelationMatrixView rows={[]} currency="INR" />
        </ChartStage>
      </ChartStoryFrame>
    );
  });
};

/** Frozen 6×6 payload: red inverse cells (pharma vs auto −0.34) beside green co-movement. */
export const Populated: Story = {
  name: "Populated · frozen 6×6 correlation",
  render: () => correlationStory("data", "Sector correlation · 90-day lookback"),
};

/** An empty names/matrix payload is the explicit empty state, never a blank grid. */
export const Empty: Story = {
  name: "Empty · no sector names",
  render: () => correlationStory("empty", "Sector correlation · empty"),
};

/** The correlation request never settles, holding the skeleton grid. */
export const Loading: Story = {
  name: "Loading · skeleton grid",
  render: () => correlationStory("loading", "Sector correlation · loading"),
};

export const Error: Story = {
  name: "Error · request failed",
  render: () => correlationStory("error", "Sector correlation · error"),
};
