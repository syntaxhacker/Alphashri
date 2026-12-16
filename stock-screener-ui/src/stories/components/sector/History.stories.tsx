import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box } from "@/ui";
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
import { SectorFrame, SectorSection, SECTOR_PANEL_WIDTH, SECTOR_SPECIMEN_WIDTH } from "./SectorFrame";
import {
  HISTORY_MONTHS,
  HISTORY_PERSISTENCE,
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
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Presentational sector-history surfaces from src/components/sector/history at full page " +
          "width (1600px specimen): HistoryHeader, HistoryOverview, HistoryLab (with its HistoryPanel " +
          "shell), HistoryScroller, the HistoryStates loading/empty/error panels, and " +
          "RiskDrawdownPanel. Every surface takes plain props from one frozen 18-month fixture — no " +
          "fetch, no clock. The fetch-owning SectorHistoryTab container is excluded — see Coverage " +
          "Notes.",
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
          "Full-width band: lookback select, Overview/Rotation Lab toggle and the CACHED read. The " +
          "years and view controls are live signals in this story.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [years, setYears] = createSignal(5);
      const [view, setView] = createSignal<HistoryView>("overview");
      return (
        <SectorFrame testId="story-history-header-frame">
          <SectorSection title="Sector history header" detail="overview · cached · live controls" testId="story-history-header-section">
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
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const HeaderLabLoadingLatest: Story = {
  name: "HistoryHeader · lab, loading, latest",
  parameters: {
    docs: {
      description: {
        story:
          "Full-width band in Rotation Lab view with the refresh spinner lit and the LATEST (uncached) " +
          "read for the US market.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-history-header-lab-frame">
        <SectorSection title="Sector history header" detail="lab · loading · latest (US)" testId="story-history-header-lab-section">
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
        </SectorSection>
      </SectorFrame>
    )),
};

export const OverviewLoaded: Story = {
  name: "HistoryOverview · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "The full overview stack at page width: rank heatmap pinned to the newest months, seasonality " +
          "and persistence panels, rotation timeline and the risk bars, over the 18-month fixture.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-history-overview-frame">
        <SectorSection title="Sector history · overview" detail={`${HISTORY_MONTHS.length} months · ${HISTORY_UNIVERSE.length} sectors`} testId="story-history-overview-section">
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
        </SectorSection>
      </SectorFrame>
    )),
};

export const OverviewEmptySections: Story = {
  name: "HistoryOverview · empty sections",
  parameters: {
    docs: {
      description: {
        story:
          "With rank data present but seasonality, persistence and risk missing, only those three panels " +
          "fall back to their per-panel empty copy; the rest still renders.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-history-overview-empty-frame">
        <SectorSection title="Sector history · overview" detail="seasonality / persistence / risk missing" testId="story-history-overview-empty-section">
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
        </SectorSection>
      </SectorFrame>
    )),
};

export const LabLoaded: Story = {
  name: "HistoryLab · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Rotation Lab grid at page width: rank-transition sankey, monthly movers, underwater drawdown, " +
          "seasonality radial, relative strength and its momentum trail. The sector select defaults to " +
          "Technology (latest rank #1) and re-points the per-sector panels.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-history-lab-frame">
        <SectorSection title="Sector history · rotation lab" detail={`${HISTORY_MONTHS.length} months · Technology selected`} testId="story-history-lab-section">
          <HistoryLab
            market="india"
            years={3}
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            universe={[...HISTORY_UNIVERSE]}
            seasonality={HISTORY_SEASONALITY}
            transitionN={HISTORY_TRANSITION_N}
            bands={HISTORY_PERSISTENCE.bands}
            bandTransitions={HISTORY_PERSISTENCE.band_transitions}
          />
        </SectorSection>
      </SectorFrame>
    )),
};

export const ScrollerPinnedToNewest: Story = {
  name: "HistoryScroller · pinned to newest",
  parameters: {
    docs: {
      description: {
        story:
          "The single horizontal scrollport history panels share, opened at the newest edge with a wide " +
          "child so the Scroll ← older hint has something to point at. Deliberate 420px scrollport.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_SPECIMEN_WIDTH} testId="story-history-scroller-frame">
        <SectorSection title="History scroller" detail="420px scrollport · 900px content · pinned to newest" testId="story-history-scroller-section">
          <Box style={{ width: "420px", "max-width": "100%", "overflow-x": "auto" }}>
            <HistoryScroller
              testId="story-history-scroll"
              label="Monthly ranks. Scroll sideways for older months."
              startAtEnd
              resetKey="india:5"
            >
              <div style={{ width: "900px", padding: "8px" }}>2025-01 → 2026-06 · newest months sit at the right edge</div>
            </HistoryScroller>
          </Box>
        </SectorSection>
      </SectorFrame>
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
      <SectorFrame width={SECTOR_SPECIMEN_WIDTH} testId="story-history-loading-frame">
        <SectorSection title="Sector history" detail="loading state" testId="story-history-loading-section">
          <HistoryLoadingState />
        </SectorSection>
      </SectorFrame>
    )),
};

export const EmptyState: Story = {
  name: "HistoryStates · empty",
  parameters: {
    docs: {
      description: { story: "A well-formed but hollow payload names the market and lookback in the empty copy." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_SPECIMEN_WIDTH} testId="story-history-empty-frame">
        <SectorSection title="Sector history" detail="empty · india · 5Y" testId="story-history-empty-section">
          <HistoryEmptyState market="india" years={5} onRefresh={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const ErrorState: Story = {
  name: "HistoryStates · error",
  parameters: {
    docs: {
      description: {
        story:
          "Fetch failures collapse to one plain sentence with the raw code kept behind a Details " +
          "disclosure, so the retry action stays the obvious path.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_SPECIMEN_WIDTH} testId="story-history-error-frame">
        <SectorSection title="Sector history" detail="error · details disclosure" testId="story-history-error-section">
          <HistoryErrorState error="sector_history_unavailable: upstream timeout" onRetry={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const PanelEmptyState: Story = {
  name: "HistoryStates · one empty panel",
  parameters: {
    docs: {
      description: {
        story: "The per-section fallback used inside HistoryOverview when a single dataset is missing.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_SPECIMEN_WIDTH} testId="story-history-panel-empty-frame">
        <SectorSection title="Sector history" detail="one empty panel" testId="story-history-panel-empty-section">
          <HistoryPanelEmpty testId="story-history-panel-empty" message="No seasonality data for this lookback." />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RiskLoaded: Story = {
  name: "RiskDrawdownPanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Worst drawdown first with bars growing left from the zero edge. Banking keeps its true 0 " +
          "current drawdown distinct from Pharma's missing metrics (em dashes).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_PANEL_WIDTH} testId="story-history-risk-frame">
        <SectorSection title="Sector history · risk" detail={`${HISTORY_RISK.length} sectors · worst drawdown first`} testId="story-history-risk-section">
          <RiskDrawdownPanel risk={HISTORY_RISK} series={HISTORY_SERIES} />
        </SectorSection>
      </SectorFrame>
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
      <SectorFrame width={SECTOR_PANEL_WIDTH} testId="story-history-risk-empty-frame">
        <SectorSection title="Sector history · risk" detail="empty · no risk rows" testId="story-history-risk-empty-section">
          <RiskDrawdownPanel risk={[]} series={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};
