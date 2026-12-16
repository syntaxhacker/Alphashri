import type { Meta, StoryObj } from "@storybook/html-vite";
import { MiniSparkline } from "@/components/sector/history/visuals/MiniSparkline";
import { MonthlyMovers } from "@/components/sector/history/visuals/MonthlyMovers";
import { PersistenceMatrix } from "@/components/sector/history/visuals/PersistenceMatrix";
import { RankTransitionSankey } from "@/components/sector/history/visuals/RankTransitionSankey";
import { RelativeStrength } from "@/components/sector/history/visuals/RelativeStrength";
import { RelativeStrengthTrail } from "@/components/sector/history/visuals/RelativeStrengthTrail";
import { RotationTimeline } from "@/components/sector/history/visuals/RotationTimeline";
import { SeasonalityHeatmap } from "@/components/sector/history/visuals/SeasonalityHeatmap";
import { SeasonalityRadial } from "@/components/sector/history/visuals/SeasonalityRadial";
import {
  SectorRankHeatmap,
  SectorRankSummary,
} from "@/components/sector/history/visuals/SectorRankHeatmap";
import { UnderwaterDrawdown } from "@/components/sector/history/visuals/UnderwaterDrawdown";
import { solidStory } from "@/stories/solidStory";
import { SectorFrame, SectorSection, SECTOR_PANEL_WIDTH } from "./SectorFrame";
import {
  HISTORY_MONTHS,
  HISTORY_PERSISTENCE,
  HISTORY_SEASONALITY,
  HISTORY_SERIES,
  HISTORY_UNIVERSE,
  SPARK_CUMULATIVE_VALUES,
} from "./fixtures";

const meta: Meta = {
  title: "App/Sector/HistoryVisuals",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "History visuals from src/components/sector/history/visuals, storied standalone against " +
          "the shared 18-month fixture at deliberate sizes — full page width (1600px) for the " +
          "timelines and ECharts panels, panel width for the fixed-cell grids, genuine small widths " +
          "for the small SVG pieces: " +
          "MiniSparkline, MonthlyMovers, PersistenceMatrix, RankTransitionSankey, RelativeStrength, " +
          "RelativeStrengthTrail, RotationTimeline, SeasonalityHeatmap, SeasonalityRadial, " +
          "SectorRankHeatmap/SectorRankSummary and UnderwaterDrawdown. SVG matrices paint directly; " +
          "EChart surfaces load lazily in the browser exactly as in the app. Each visual gets its " +
          "explicit empty rendering.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SHORT_MONTHS = HISTORY_MONTHS.slice(0, 4);
const SHORT_SERIES = HISTORY_SERIES.map((item) => ({
  ...item,
  monthly_returns: item.monthly_returns.slice(0, 4),
  compounded_index: item.compounded_index?.slice(0, 4),
  ranks: item.ranks.slice(0, 4),
}));

export const MiniSparklineLoaded: Story = {
  name: "MiniSparkline · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Precomputed cumulative percent in sign tone (orange above zero, blue below); the null month " +
          "breaks the line instead of bridging it. Deliberate 560px specimen around the 240px sparkline.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={560} testId="story-mini-sparkline-frame">
        <SectorSection title="Mini sparkline" detail="cumulative % · sign tone" testId="story-mini-sparkline-section">
          <MiniSparkline values={SPARK_CUMULATIVE_VALUES} width={240} height={56} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MiniSparklineNeutralAndEmpty: Story = {
  name: "MiniSparkline · neutral tone and no values",
  parameters: {
    docs: {
      description: {
        story:
          "Neutral tone (the risk-row treatment) paints every segment muted; all-null values leave only " +
          "the zero baseline and the no-final-value title.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={560} testId="story-mini-sparkline-neutral-frame">
        <SectorSection title="Mini sparkline" detail="neutral tone" testId="story-mini-sparkline-neutral-section">
          <MiniSparkline values={SPARK_CUMULATIVE_VALUES} width={240} height={56} tone="neutral" />
        </SectorSection>
        <SectorSection title="Mini sparkline" detail="empty · all-null values" testId="story-mini-sparkline-empty-section">
          <MiniSparkline values={[null, null, null]} width={240} height={56} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MonthlyMoversLoaded: Story = {
  name: "MonthlyMovers · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Latest-month rank change as a dumbbell: muted dot is the previous rank, the arrow lands on " +
          "the current rank repeated in the right column.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={880} testId="story-monthly-movers-frame">
        <SectorSection title="Monthly movers" detail="latest-month rank change" testId="story-monthly-movers-section">
          <MonthlyMovers months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MonthlyMoversEmpty: Story = {
  name: "MonthlyMovers · empty",
  parameters: {
    docs: { description: { story: "No ranked months renders the No rank change to show state." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={880} testId="story-monthly-movers-empty-frame">
        <SectorSection title="Monthly movers" detail="empty · no ranked months" testId="story-monthly-movers-empty-section">
          <MonthlyMovers months={[]} series={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const PersistenceLoaded: Story = {
  name: "PersistenceMatrix · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Top-3 rank-band stickiness: rows are the previous rank, columns the next, with the stickiness " +
          "footer computed from the top-left band.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={880} testId="story-persistence-frame">
        <SectorSection title="Persistence matrix" detail="top-3 rank-band transitions" testId="story-persistence-section">
          <PersistenceMatrix
            names={[...HISTORY_UNIVERSE]}
            matrix={HISTORY_PERSISTENCE.transition_matrix}
            transitionCount={HISTORY_PERSISTENCE.transition_n}
          />
        </SectorSection>
      </SectorFrame>
    )),
};

export const PersistenceEmpty: Story = {
  name: "PersistenceMatrix · empty",
  parameters: {
    docs: { description: { story: "No transition matrix renders the framed empty shell." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={880} testId="story-persistence-empty-frame">
        <SectorSection title="Persistence matrix" detail="empty · no transition matrix" testId="story-persistence-empty-section">
          <PersistenceMatrix names={[]} matrix={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RankTransitionSankeyLoaded: Story = {
  name: "RankTransitionSankey · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Backend band flows from the fixture `persistence` payload (bands + pre-aggregated " +
          "band_transitions + transition_n): link thickness counts monthly moves, summing to 68 across " +
          "the fixture window. Full page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rank-transition-frame">
        <SectorSection title="Rank transitions" detail="band flows · n=68 transitions" testId="story-rank-transition-section">
          <RankTransitionSankey
            bands={HISTORY_PERSISTENCE.bands}
            bandTransitions={HISTORY_PERSISTENCE.band_transitions}
            transitionN={HISTORY_PERSISTENCE.transition_n}
            years={3}
          />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RankTransitionSankeyEmpty: Story = {
  name: "RankTransitionSankey · empty",
  parameters: {
    docs: { description: { story: "No backend bands/transitions renders No rank transitions to show." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rank-transition-empty-frame">
        <SectorSection title="Rank transitions" detail="empty · no bands" testId="story-rank-transition-empty-section">
          <RankTransitionSankey bands={[]} bandTransitions={[]} transitionN={0} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthLoaded: Story = {
  name: "RelativeStrength · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Technology's fixture `compounded_index` indexed against NIFTY 50's at 100 on the first common " +
          "month; values above 100 outperform. Technology's missing month gaps the line. Full page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-relative-strength-frame">
        <SectorSection title="Relative strength · Technology" detail="indexed to NIFTY 50 = 100" testId="story-relative-strength-section">
          <RelativeStrength months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthEmpty: Story = {
  name: "RelativeStrength · unknown sector empty",
  parameters: {
    docs: { description: { story: "A sector outside the series renders the empty chart shell." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-relative-strength-empty-frame">
        <SectorSection title="Relative strength" detail="empty · unknown sector" testId="story-relative-strength-empty-section">
          <RelativeStrength months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Infrastructure" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthTrailLoaded: Story = {
  name: "RelativeStrengthTrail · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "RS ratio against its own 6-month momentum with quadrant captions; the trail keeps the last 12 " +
          "momentum observations. Descriptive, not a JdK RRG. Full page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rs-trail-frame">
        <SectorSection title="RS momentum trail · Technology" detail="RS ratio vs 6m momentum" testId="story-rs-trail-section">
          <RelativeStrengthTrail months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthTrailInsufficientHistory: Story = {
  name: "RelativeStrengthTrail · insufficient history",
  parameters: {
    docs: {
      description: {
        story:
          "Four months cannot form a 6-month momentum lookback, so the trail renders its not-enough-history " +
          "empty state instead of a two-point chart.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rs-trail-short-frame">
        <SectorSection title="RS momentum trail" detail="empty · 4 months, needs 6m lookback" testId="story-rs-trail-short-section">
          <RelativeStrengthTrail months={SHORT_MONTHS} series={SHORT_SERIES} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RotationTimelineLoaded: Story = {
  name: "RotationTimeline · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Rank trajectory per sector with the shaded top-3 band, current-rank badges and a hover inspector " +
          "over the latest month. Full page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rotation-timeline-frame">
        <SectorSection title="Rotation timeline" detail="rank trajectory · top-3 band shaded" testId="story-rotation-timeline-section">
          <RotationTimeline months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RotationTimelineEmpty: Story = {
  name: "RotationTimeline · empty",
  parameters: { docs: { description: { story: "No ranked months renders No rotation history." } } },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rotation-timeline-empty-frame">
        <SectorSection title="Rotation timeline" detail="empty · no ranked months" testId="story-rotation-timeline-empty-section">
          <RotationTimeline months={[]} series={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SeasonalityHeatmapLoaded: Story = {
  name: "SeasonalityHeatmap · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Average return by calendar month per sector with the hit-rate bar inset in each cell; Pharma " +
          "July is the explicit no-data cell. Panel width (1180px).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_PANEL_WIDTH} testId="story-seasonality-heatmap-frame">
        <SectorSection title="Seasonality heatmap" detail="avg return by calendar month" testId="story-seasonality-heatmap-section">
          <SeasonalityHeatmap cells={HISTORY_SEASONALITY} names={[...HISTORY_UNIVERSE]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SeasonalityHeatmapEmpty: Story = {
  name: "SeasonalityHeatmap · empty",
  parameters: { docs: { description: { story: "No cells renders the framed empty shell." } } },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-seasonality-heatmap-empty-frame">
        <SectorSection title="Seasonality heatmap" detail="empty · no cells" testId="story-seasonality-heatmap-empty-section">
          <SeasonalityHeatmap cells={[]} names={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SeasonalityRadialLoaded: Story = {
  name: "SeasonalityRadial · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "One sector's calendar-month averages as polar bars (orange positive, blue negative) with every " +
          "value repeated as text below the chart. Deliberate 720px panel width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={720} testId="story-seasonality-radial-frame">
        <SectorSection title="Seasonality radial · Technology" detail="polar bars · values repeated as text" testId="story-seasonality-radial-section">
          <SeasonalityRadial cells={HISTORY_SEASONALITY} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SeasonalityRadialEmpty: Story = {
  name: "SeasonalityRadial · empty",
  parameters: {
    docs: { description: { story: "No cells for the sector renders the radial empty state." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={720} testId="story-seasonality-radial-empty-frame">
        <SectorSection title="Seasonality radial" detail="empty · no cells" testId="story-seasonality-radial-empty-section">
          <SeasonalityRadial cells={[]} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SectorRankHeatmapLoaded: Story = {
  name: "SectorRankHeatmap · loaded with summary",
  parameters: {
    docs: {
      description: {
        story:
          "Monthly rank grid with the current-month dashed outline and the latest-month top-3 summary " +
          "(summary included by default). Panel width (1180px).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={SECTOR_PANEL_WIDTH} testId="story-sector-rank-heatmap-frame">
        <SectorSection title="Sector rank history" detail="monthly ranks · latest top-3 summary" testId="story-sector-rank-heatmap-section">
          <SectorRankHeatmap months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SectorRankSummaryDirect: Story = {
  name: "SectorRankSummary · direct",
  parameters: {
    docs: {
      description: {
        story:
          "The latest-month key and legend storied on their own — the piece HistoryOverview renders " +
          "outside the rank scrollport.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={880} testId="story-sector-rank-summary-frame">
        <SectorSection title="Sector rank summary" detail="latest-month key and legend" testId="story-sector-rank-summary-section">
          <SectorRankSummary months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SectorRankHeatmapEmpty: Story = {
  name: "SectorRankHeatmap · empty",
  parameters: {
    docs: { description: { story: "No months or sectors renders the heatmap empty shell." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-sector-rank-heatmap-empty-frame">
        <SectorSection title="Sector rank history" detail="empty · no months" testId="story-sector-rank-heatmap-empty-section">
          <SectorRankHeatmap months={[]} series={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const UnderwaterLoaded: Story = {
  name: "UnderwaterDrawdown · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Drawdown from the running peak of Technology's backend `compounded_index` fixture series, " +
          "deepest month marked; the missing month breaks the line. Full page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-underwater-frame">
        <SectorSection title="Monthly drawdown · Technology" detail="from running peak · deepest marked" testId="story-underwater-section">
          <UnderwaterDrawdown months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Technology" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const UnderwaterEmpty: Story = {
  name: "UnderwaterDrawdown · empty",
  parameters: {
    docs: { description: { story: "An unknown sector renders the drawdown empty state." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-underwater-empty-frame">
        <SectorSection title="Monthly drawdown" detail="empty · unknown sector" testId="story-underwater-empty-section">
          <UnderwaterDrawdown months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Infrastructure" />
        </SectorSection>
      </SectorFrame>
    )),
};
