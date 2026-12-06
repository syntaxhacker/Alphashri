import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { HistoryHeader, type HistoryView } from "@/components/sector/history/HistoryHeader";
import { HistoryOverview } from "@/components/sector/history/HistoryOverview";
import { HistoryLab } from "@/components/sector/history/HistoryLab";
import { HistoryScroller } from "@/components/sector/history/HistoryScroller";
import {
  HistoryEmptyState,
  HistoryErrorState,
  HistoryLoadingState,
  HistoryPanelEmpty,
} from "@/components/sector/history/HistoryStates";
import { RiskDrawdownPanel } from "@/components/sector/history/risk/RiskDrawdownPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  HISTORY_MONTHS,
  HISTORY_PERSISTENCE_MATRIX,
  HISTORY_RISK,
  HISTORY_SEASONALITY,
  HISTORY_SERIES,
  HISTORY_TRANSITION_N,
  HISTORY_UNIVERSE,
} from "./fixtures";

const meta: Meta = {
  title: "App/Sector/History",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Presentational sector-history surfaces from src/components/sector/history: " +
          "HistoryHeader, HistoryOverview, HistoryLab (with its HistoryPanel shell), " +
          "HistoryScroller, the HistoryStates loading/empty/error panels, and RiskDrawdownPanel. " +
          "Every surface takes plain props from one frozen 18-month fixture — no fetch, no clock. " +
          "The fetch-owning SectorHistoryTab container is excluded — see Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const HeaderOverview: Story = {
  name: "HistoryHeader · overview, cached",
  parameters: {
    docs: {
      description: {
        story:
          "Lookback select, Overview/Rotation Lab toggle and the CACHED read. The years and view " +
          "controls are live signals in this story.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [years, setYears] = createSignal(5);
      const [view, setView] = createSignal<HistoryView>("overview");
      return (
        <DemoStack width={1024}>
          <DemoPanel title="Sector history header" testId="story-history-header-frame">
            <HistoryHeader
              market="india"
              years={years()}
              view={view()}
              loading={false}
              asOf="2026-06-30"
              cached
              onYearsChange={setYears}
              onViewChange={setView}
              onRefresh={() => undefined}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const HeaderLabLoadingLatest: Story = {
  name: "HistoryHeader · lab, loading, latest",
  parameters: {
    docs: {
      description: {
        story:
          "Rotation Lab view with the refresh spinner lit and the LATEST (uncached) read for " +
          "the US market.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Sector history header · lab" testId="story-history-header-lab-frame">
          <HistoryHeader
            market="america"
            years={10}
            view="lab"
            loading
            asOf="2026-06-30"
            cached={false}
            onYearsChange={() => undefined}
            onViewChange={() => undefined}
            onRefresh={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const OverviewLoaded: Story = {
  name: "HistoryOverview · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "The full overview stack: rank heatmap pinned to the newest months, seasonality and " +
          "persistence panels, rotation timeline and the risk bars, over the frozen fixture.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Sector history · overview" testId="story-history-overview-frame">
          <HistoryOverview
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            universe={[...HISTORY_UNIVERSE]}
            seasonality={HISTORY_SEASONALITY}
            transitionMatrix={HISTORY_PERSISTENCE_MATRIX}
            transitionN={HISTORY_TRANSITION_N}
            risk={HISTORY_RISK}
            disclaimer="Source: fixture · Past performance is not indicative of future results."
            rankResetKey="india:5:18:2026-06"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const OverviewEmptySections: Story = {
  name: "HistoryOverview · empty sections",
  parameters: {
    docs: {
      description: {
        story:
          "With rank data present but seasonality, persistence and risk missing, only those " +
          "three panels fall back to their per-panel empty copy; the rest still renders.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector history · empty sections"
          testId="story-history-overview-empty-frame"
        >
          <HistoryOverview
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            universe={[...HISTORY_UNIVERSE]}
            seasonality={[]}
            transitionMatrix={[]}
            transitionN={undefined}
            risk={[]}
            disclaimer=""
            rankResetKey="india:5:18:2026-06"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const LabLoaded: Story = {
  name: "HistoryLab · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Rotation Lab grid: rank-transition sankey, monthly movers, underwater drawdown, " +
          "seasonality radial, relative strength and its momentum trail. The sector select " +
          "defaults to Technology (latest rank #1) and re-points the per-sector panels.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Sector history · rotation lab" testId="story-history-lab-frame">
          <HistoryLab
            market="india"
            years={3}
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            universe={[...HISTORY_UNIVERSE]}
            seasonality={HISTORY_SEASONALITY}
            transitionN={HISTORY_TRANSITION_N}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ScrollerPinnedToNewest: Story = {
  name: "HistoryScroller · pinned to newest",
  parameters: {
    docs: {
      description: {
        story:
          "The single horizontal scrollport history panels share, opened at the newest edge " +
          "with a wide child so the Scroll ← older hint has something to point at.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="History scroller" testId="story-history-scroller-frame">
          <Specimen label="420px scrollport, 900px content" width="420px">
            <HistoryScroller
              testId="story-history-scroll"
              label="Monthly ranks. Scroll sideways for older months."
              startAtEnd
              resetKey="india:5"
            >
              <div style={{ width: "900px", padding: "8px" }}>
                2025-01 → 2026-06 · newest months sit at the right edge
              </div>
            </HistoryScroller>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const LoadingState: Story = {
  name: "HistoryStates · loading",
  parameters: {
    docs: {
      description: { story: "Initial fetch: titled panel with the loader in the action slot." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · loading" testId="story-history-loading-frame">
          <HistoryLoadingState />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyState: Story = {
  name: "HistoryStates · empty",
  parameters: {
    docs: {
      description: {
        story: "A well-formed but hollow payload names the market and lookback in the empty copy.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · empty" testId="story-history-empty-frame">
          <HistoryEmptyState market="india" years={5} onRefresh={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorState: Story = {
  name: "HistoryStates · error",
  parameters: {
    docs: {
      description: {
        story:
          "Fetch failures collapse to one plain sentence with the raw code kept behind a " +
          "Details disclosure, so the retry action stays the obvious path.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · error" testId="story-history-error-frame">
          <HistoryErrorState
            error="sector_history_unavailable: upstream timeout"
            onRetry={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const PanelEmptyState: Story = {
  name: "HistoryStates · one empty panel",
  parameters: {
    docs: {
      description: {
        story:
          "The per-section fallback used inside HistoryOverview when a single dataset is missing.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · panel empty" testId="story-history-panel-empty-frame">
          <HistoryPanelEmpty
            testId="story-history-panel-empty"
            message="No seasonality data for this lookback."
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RiskLoaded: Story = {
  name: "RiskDrawdownPanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Worst drawdown first with bars growing left from the zero edge. Banking keeps its " +
          "true 0 current drawdown distinct from Pharma's missing metrics (em dashes).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · risk" testId="story-history-risk-frame">
          <RiskDrawdownPanel risk={HISTORY_RISK} series={HISTORY_SERIES} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RiskEmpty: Story = {
  name: "RiskDrawdownPanel · empty",
  parameters: {
    docs: {
      description: { story: "No risk rows renders the panel's own No risk metrics empty state." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector history · risk empty" testId="story-history-risk-empty-frame">
          <RiskDrawdownPanel risk={[]} series={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};
