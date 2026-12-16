import type { Meta, StoryObj } from "@storybook/html-vite";
import { BetaDotPlot } from "@/components/sector/correlation/BetaDotPlot";
import { CorrelationMatrixBoard } from "@/components/sector/correlation/CorrelationMatrixBoard";
import { RankChangeBoard } from "@/components/sector/correlation/RankChangeBoard";
import { RelativeStrengthBoard } from "@/components/sector/correlation/RelativeStrengthBoard";
import { solidStory } from "@/stories/solidStory";
import { NarrowSpecimen, SectorFrame, SectorSection } from "./SectorFrame";
import {
  CORRELATION_MATRIX,
  CORRELATION_NAMES,
  CORRELATION_SECTORS,
  SECTOR_SNAPSHOT_LABEL,
} from "./fixtures";

const meta: Meta = {
  title: "App/Sector/Correlation",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Presentational correlation boards from src/components/sector/correlation at full page " +
          "width (1600px specimen): BetaDotPlot, CorrelationMatrixBoard, RankChangeBoard and " +
          "RelativeStrengthBoard. All four are display-only DOM boards fed by the same five-sector " +
          "fixture (NIFTY BANK/IT/FMCG/PHARMA/AUTO); the fetch-owning SectorCorrelationTab container " +
          "is excluded — see Coverage Notes. isDark is pinned true to match the dark-only theme.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const BetaLoaded: Story = {
  name: "BetaDotPlot · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Betas sorted descending against the dashed 1.0 benchmark rail; NIFTY PHARMA sits exactly " +
          "on the rail at 1.00.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-beta-frame">
        <SectorSection title="Beta vs benchmark" detail={SECTOR_SNAPSHOT_LABEL} badge={CORRELATION_SECTORS.length} testId="story-beta-section">
          <BetaDotPlot sectors={CORRELATION_SECTORS} benchmark="NIFTY 50" isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const BetaEmpty: Story = {
  name: "BetaDotPlot · empty",
  parameters: {
    docs: {
      description: { story: "No sectors keeps the header and the 1.0 rail label with an empty track." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-beta-empty-frame">
        <SectorSection title="Beta vs benchmark" detail="empty · header and rail only" testId="story-beta-empty-section">
          <BetaDotPlot sectors={[]} benchmark="NIFTY 50" isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MatrixLoaded: Story = {
  name: "CorrelationMatrixBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "90-day correlation % grid at page width: diagonal reads 100 with the gold outline, headers " +
          "use NIFTY shorthand while titles keep full names.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-matrix-frame">
        <SectorSection title="Correlation matrix · 90D" detail={SECTOR_SNAPSHOT_LABEL} testId="story-correlation-matrix-section">
          <CorrelationMatrixBoard matrix={CORRELATION_MATRIX} symbols={CORRELATION_NAMES} isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MatrixMissingCell: Story = {
  name: "CorrelationMatrixBoard · missing cell",
  parameters: {
    docs: {
      description: {
        story:
          "A missing (NaN) pair renders an em dash cell labelled no data, distinct from a genuine 0% " +
          "reading.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-matrix-missing-frame">
        <SectorSection title="Correlation matrix · missing pair" detail="NaN pair · em dash vs genuine 0%" testId="story-correlation-matrix-missing-section">
          <CorrelationMatrixBoard
            matrix={[
              [1, Number.NaN, 0.42],
              [Number.NaN, 1, 0.61],
              [0.42, 0.61, 1],
            ]}
            symbols={["NIFTY BANK", "NIFTY IT", "NIFTY AUTO"]}
            isDark
          />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MatrixNarrow390: Story = {
  name: "CorrelationMatrixBoard · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "Deliberate 390px specimen: the board keeps its 48px cell floor and scrolls inside its own " +
          "region instead of widening the canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-matrix-narrow-frame">
        <SectorSection title="Correlation matrix · 90D" detail="390px specimen · 48px cell floor scrolls" testId="story-correlation-matrix-narrow-section">
          <NarrowSpecimen testId="story-correlation-matrix-narrow-390">
            <CorrelationMatrixBoard matrix={CORRELATION_MATRIX} symbols={CORRELATION_NAMES} isDark />
          </NarrowSpecimen>
        </SectorSection>
      </SectorFrame>
    )),
};

export const MatrixEmpty: Story = {
  name: "CorrelationMatrixBoard · empty",
  parameters: {
    docs: {
      description: { story: "No symbols keeps the −1…+1 ramp key with a single empty corner cell." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-matrix-empty-frame">
        <SectorSection title="Correlation matrix · 90D" detail="empty · ramp key only" testId="story-correlation-matrix-empty-section">
          <CorrelationMatrixBoard matrix={[]} symbols={[]} isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RankChangeLoaded: Story = {
  name: "RankChangeBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "One-month rank change sorted best-improvement first; gold badges mark the top 3 and NIFTY " +
          "PHARMA's flat 0 reads neutral without a bar.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rank-change-frame">
        <SectorSection title="Rank change · 1M" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rank-change-section">
          <RankChangeBoard sectors={CORRELATION_SECTORS} isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RankChangeEmpty: Story = {
  name: "RankChangeBoard · empty",
  parameters: {
    docs: { description: { story: "No sectors keeps the rose/fell key and an empty board." } },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rank-change-empty-frame">
        <SectorSection title="Rank change · 1M" detail="empty · rose/fell key only" testId="story-rank-change-empty-section">
          <RankChangeBoard sectors={[]} isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthLoaded: Story = {
  name: "RelativeStrengthBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Full-width board ranked by current rank with self-labelled 5D/1M/3M, beta and Δ1M values " +
          "on every row — no rotated header, so the narrow layout wraps cells instead.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-rs-frame">
        <SectorSection title="Relative strength board" detail={SECTOR_SNAPSHOT_LABEL} testId="story-correlation-rs-section">
          <RelativeStrengthBoard sectors={CORRELATION_SECTORS} isDark />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RelativeStrengthNarrow390: Story = {
  name: "RelativeStrengthBoard · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "Deliberate 390px specimen: each row's metrics wrap under the sector label as labelled " +
          "chips; nothing is truncated to fit.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-correlation-rs-narrow-frame">
        <SectorSection title="Relative strength board" detail="390px specimen · rows wrap as chips" testId="story-correlation-rs-narrow-section">
          <NarrowSpecimen testId="story-correlation-rs-narrow-390">
            <RelativeStrengthBoard sectors={CORRELATION_SECTORS} isDark />
          </NarrowSpecimen>
        </SectorSection>
      </SectorFrame>
    )),
};
