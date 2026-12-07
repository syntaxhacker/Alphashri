import type { Meta, StoryObj } from "@storybook/html-vite";
import { BetaDotPlot } from "@/components/sector/correlation/BetaDotPlot";
import { CorrelationMatrixBoard } from "@/components/sector/correlation/CorrelationMatrixBoard";
import { RankChangeBoard } from "@/components/sector/correlation/RankChangeBoard";
import { RelativeStrengthBoard } from "@/components/sector/correlation/RelativeStrengthBoard";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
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
    docs: {
      description: {
        component:
          "Presentational correlation boards from src/components/sector/correlation: BetaDotPlot, " +
          "CorrelationMatrixBoard, RankChangeBoard and RelativeStrengthBoard. All four are " +
          "display-only DOM boards fed by the same five-sector fixture; the fetch-owning " +
          "SectorCorrelationTab container is excluded — see Coverage Notes. isDark is pinned " +
          "true to match the dark-only storybook theme.",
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
          "Betas sorted descending against the dashed 1.0 benchmark rail; NIFTY PHARMA sits " +
          "exactly on the rail at 1.00.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel
          title="Beta vs benchmark"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-beta-frame"
        >
          <BetaDotPlot sectors={CORRELATION_SECTORS} benchmark="NIFTY 50" isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const BetaEmpty: Story = {
  name: "BetaDotPlot · empty",
  parameters: {
    docs: {
      description: {
        story: "No sectors keeps the header and the 1.0 rail label with an empty track.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Beta vs benchmark · empty" testId="story-beta-empty-frame">
          <BetaDotPlot sectors={[]} benchmark="NIFTY 50" isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixLoaded: Story = {
  name: "CorrelationMatrixBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "90-day correlation % grid: diagonal reads 100 with the gold outline, headers use " +
          "NIFTY shorthand while titles keep full names.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel
          title="Correlation matrix · 90D"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-correlation-matrix-frame"
        >
          <CorrelationMatrixBoard matrix={CORRELATION_MATRIX} symbols={CORRELATION_NAMES} isDark />
        </DemoPanel>
      </DemoStack>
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
      <DemoStack width={880}>
        <DemoPanel
          title="Correlation matrix · missing pair"
          testId="story-correlation-matrix-missing-frame"
        >
          <CorrelationMatrixBoard
            matrix={[
              [1, Number.NaN, 0.42],
              [Number.NaN, 1, 0.61],
              [0.42, 0.61, 1],
            ]}
            symbols={["NIFTY BANK", "NIFTY IT", "NIFTY AUTO"]}
            isDark
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixNarrow390: Story = {
  name: "CorrelationMatrixBoard · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "At 390px the board keeps its 48px cell floor and scrolls inside its own region " +
          "instead of widening the canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · 390" testId="story-correlation-matrix-narrow-frame">
          <Specimen label="390px viewport" width="390px">
            <CorrelationMatrixBoard
              matrix={CORRELATION_MATRIX}
              symbols={CORRELATION_NAMES}
              isDark
            />
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixEmpty: Story = {
  name: "CorrelationMatrixBoard · empty",
  parameters: {
    docs: {
      description: {
        story: "No symbols keeps the −1…+1 ramp key with a single empty corner cell.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · empty" testId="story-correlation-matrix-empty-frame">
          <CorrelationMatrixBoard matrix={[]} symbols={[]} isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RankChangeLoaded: Story = {
  name: "RankChangeBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "One-month rank change sorted best-improvement first; gold badges mark the top 3 and " +
          "NIFTY PHARMA's flat 0 reads neutral without a bar.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel
          title="Rank change · 1M"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-rank-change-frame"
        >
          <RankChangeBoard sectors={CORRELATION_SECTORS} isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RankChangeEmpty: Story = {
  name: "RankChangeBoard · empty",
  parameters: {
    docs: { description: { story: "No sectors keeps the rose/fell key and an empty board." } },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Rank change · empty" testId="story-rank-change-empty-frame">
          <RankChangeBoard sectors={[]} isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthLoaded: Story = {
  name: "RelativeStrengthBoard · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Ranked by current rank with self-labelled 5D/1M/3M, beta and Δ1M values on every " +
          "row — no rotated header, so the narrow layout wraps cells instead.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Relative strength board"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-correlation-rs-frame"
        >
          <RelativeStrengthBoard sectors={CORRELATION_SECTORS} isDark />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RelativeStrengthNarrow390: Story = {
  name: "RelativeStrengthBoard · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "At 390px each row's metrics wrap under the sector label as labelled chips; nothing " +
          "is truncated to fit.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Relative strength board · 390" testId="story-correlation-rs-narrow-frame">
          <Specimen label="390px viewport" width="390px">
            <RelativeStrengthBoard sectors={CORRELATION_SECTORS} isDark />
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};
