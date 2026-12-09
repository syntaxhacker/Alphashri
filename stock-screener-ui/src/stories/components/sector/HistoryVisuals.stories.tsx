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
import { DemoPanel, DemoStack } from "../app/StoryFrame";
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
    docs: {
      description: {
        component:
          "History visuals from src/components/sector/history/visuals, storied standalone against " +
          "the shared 18-month fixture: MiniSparkline, MonthlyMovers, PersistenceMatrix, " +
          "RankTransitionSankey, RelativeStrength, RelativeStrengthTrail, RotationTimeline, " +
          "SeasonalityHeatmap, SeasonalityRadial, SectorRankHeatmap/SectorRankSummary and " +
          "UnderwaterDrawdown. SVG matrices paint directly; EChart surfaces load lazily in the " +
          "browser exactly as in the app. Each visual gets its explicit empty rendering.",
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
          "Precomputed cumulative percent (backend-compounded fixture series) in sign tone: " +
          "orange above zero, blue below, and the null month breaks the line instead of " +
          "bridging it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Mini sparkline" testId="story-mini-sparkline-frame">
          <MiniSparkline values={SPARK_CUMULATIVE_VALUES} width={240} height={56} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MiniSparklineNeutralAndEmpty: Story = {
  name: "MiniSparkline · neutral tone and no values",
  parameters: {
    docs: {
      description: {
        story:
          "Neutral tone (the risk-row treatment) paints every segment muted; all-null values " +
          "leave only the zero baseline and the no-final-value title.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Mini sparkline · neutral" testId="story-mini-sparkline-neutral-frame">
          <MiniSparkline values={SPARK_CUMULATIVE_VALUES} width={240} height={56} tone="neutral" />
        </DemoPanel>
        <DemoPanel title="Mini sparkline · empty" testId="story-mini-sparkline-empty-frame">
          <MiniSparkline values={[null, null, null]} width={240} height={56} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MonthlyMoversLoaded: Story = {
  name: "MonthlyMovers · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Latest-month rank change as a dumbbell: muted dot is the previous rank, the arrow " +
          "lands on the current rank repeated in the right column.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Monthly movers" testId="story-monthly-movers-frame">
          <MonthlyMovers months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MonthlyMoversEmpty: Story = {
  name: "MonthlyMovers · empty",
  parameters: {
    docs: { description: { story: "No ranked months renders the No rank change to show state." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Monthly movers · empty" testId="story-monthly-movers-empty-frame">
          <MonthlyMovers months={[]} series={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const PersistenceLoaded: Story = {
  name: "PersistenceMatrix · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Top-3 rank-band stickiness: rows are the previous rank, columns the next, with the " +
          "stickiness footer computed from the top-left band.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Persistence matrix" testId="story-persistence-frame">
          <PersistenceMatrix
            names={[...HISTORY_UNIVERSE]}
            matrix={HISTORY_PERSISTENCE.transition_matrix}
            transitionCount={HISTORY_PERSISTENCE.transition_n}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const PersistenceEmpty: Story = {
  name: "PersistenceMatrix · empty",
  parameters: {
    docs: { description: { story: "No transition matrix renders the framed empty shell." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Persistence matrix · empty" testId="story-persistence-empty-frame">
          <PersistenceMatrix names={[]} matrix={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RankTransitionSankeyLoaded: Story = {
  name: "RankTransitionSankey · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Backend band flows from the fixture `persistence` payload (bands + pre-aggregated " +
          "band_transitions + transition_n): link thickness counts monthly moves, summing " +
          "to 68 across the fixture window.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rank transitions" testId="story-rank-transition-frame">
          <RankTransitionSankey
            bands={HISTORY_PERSISTENCE.bands}
            bandTransitions={HISTORY_PERSISTENCE.band_transitions}
            transitionN={HISTORY_PERSISTENCE.transition_n}
            years={3}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RankTransitionSankeyEmpty: Story = {
  name: "RankTransitionSankey · empty",
  parameters: {
    docs: {
      description: {
        story: "No backend bands/transitions renders No rank transitions to show.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rank transitions · empty" testId="story-rank-transition-empty-frame">
          <RankTransitionSankey bands={[]} bandTransitions={[]} transitionN={0} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthLoaded: Story = {
  name: "RelativeStrength · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Technology's fixture `compounded_index` indexed against NIFTY 50's at 100 on the " +
          "first common month; values above 100 outperform. Technology's missing month gaps " +
          "the line.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Relative strength · Technology" testId="story-relative-strength-frame">
          <RelativeStrength months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Technology" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthEmpty: Story = {
  name: "RelativeStrength · unknown sector empty",
  parameters: {
    docs: { description: { story: "A sector outside the series renders the empty chart shell." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Relative strength · empty" testId="story-relative-strength-empty-frame">
          <RelativeStrength
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            sector="Infrastructure"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthTrailLoaded: Story = {
  name: "RelativeStrengthTrail · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "RS ratio against its own 6-month momentum with quadrant captions; the trail keeps " +
          "the last 12 momentum observations. Descriptive, not a JdK RRG.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="RS momentum trail · Technology" testId="story-rs-trail-frame">
          <RelativeStrengthTrail
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            sector="Technology"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthTrailInsufficientHistory: Story = {
  name: "RelativeStrengthTrail · insufficient history",
  parameters: {
    docs: {
      description: {
        story:
          "Four months cannot form a 6-month momentum lookback, so the trail renders its " +
          "not-enough-history empty state instead of a two-point chart.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="RS momentum trail · short window" testId="story-rs-trail-short-frame">
          <RelativeStrengthTrail months={SHORT_MONTHS} series={SHORT_SERIES} sector="Technology" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RotationTimelineLoaded: Story = {
  name: "RotationTimeline · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Rank trajectory per sector with the shaded top-3 band, current-rank badges and a " +
          "hover inspector over the latest month.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation timeline" testId="story-rotation-timeline-frame">
          <RotationTimeline months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RotationTimelineEmpty: Story = {
  name: "RotationTimeline · empty",
  parameters: { docs: { description: { story: "No ranked months renders No rotation history." } } },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation timeline · empty" testId="story-rotation-timeline-empty-frame">
          <RotationTimeline months={[]} series={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SeasonalityHeatmapLoaded: Story = {
  name: "SeasonalityHeatmap · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Average return by calendar month per sector with the hit-rate bar inset in each " +
          "cell; Pharma July is the explicit no-data cell.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Seasonality heatmap" testId="story-seasonality-heatmap-frame">
          <SeasonalityHeatmap cells={HISTORY_SEASONALITY} names={[...HISTORY_UNIVERSE]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SeasonalityHeatmapEmpty: Story = {
  name: "SeasonalityHeatmap · empty",
  parameters: { docs: { description: { story: "No cells renders the framed empty shell." } } },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Seasonality heatmap · empty"
          testId="story-seasonality-heatmap-empty-frame"
        >
          <SeasonalityHeatmap cells={[]} names={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SeasonalityRadialLoaded: Story = {
  name: "SeasonalityRadial · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "One sector's calendar-month averages as polar bars (orange positive, blue " +
          "negative) with every value repeated as text below the chart.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Seasonality radial · Technology" testId="story-seasonality-radial-frame">
          <SeasonalityRadial cells={HISTORY_SEASONALITY} sector="Technology" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SeasonalityRadialEmpty: Story = {
  name: "SeasonalityRadial · empty",
  parameters: {
    docs: { description: { story: "No cells for the sector renders the radial empty state." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Seasonality radial · empty" testId="story-seasonality-radial-empty-frame">
          <SeasonalityRadial cells={[]} sector="Technology" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorRankHeatmapLoaded: Story = {
  name: "SectorRankHeatmap · loaded with summary",
  parameters: {
    docs: {
      description: {
        story:
          "Monthly rank grid with the current-month dashed outline and the latest-month top-3 " +
          "summary (summary included by default).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Sector rank history" testId="story-sector-rank-heatmap-frame">
          <SectorRankHeatmap months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorRankSummaryDirect: Story = {
  name: "SectorRankSummary · direct",
  parameters: {
    docs: {
      description: {
        story:
          "The latest-month key and legend storied on their own — the piece HistoryOverview " +
          "renders outside the rank scrollport.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector rank summary" testId="story-sector-rank-summary-frame">
          <SectorRankSummary months={HISTORY_MONTHS} series={HISTORY_SERIES} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorRankHeatmapEmpty: Story = {
  name: "SectorRankHeatmap · empty",
  parameters: {
    docs: { description: { story: "No months or sectors renders the heatmap empty shell." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector rank history · empty"
          testId="story-sector-rank-heatmap-empty-frame"
        >
          <SectorRankHeatmap months={[]} series={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const UnderwaterLoaded: Story = {
  name: "UnderwaterDrawdown · Technology loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Drawdown from the running peak of Technology's backend `compounded_index` fixture " +
          "series, deepest month marked; the missing month breaks the line.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Monthly drawdown · Technology" testId="story-underwater-frame">
          <UnderwaterDrawdown months={HISTORY_MONTHS} series={HISTORY_SERIES} sector="Technology" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const UnderwaterEmpty: Story = {
  name: "UnderwaterDrawdown · empty",
  parameters: {
    docs: { description: { story: "An unknown sector renders the drawdown empty state." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Monthly drawdown · empty" testId="story-underwater-empty-frame">
          <UnderwaterDrawdown
            months={HISTORY_MONTHS}
            series={HISTORY_SERIES}
            sector="Infrastructure"
          />
        </DemoPanel>
      </DemoStack>
    )),
};
