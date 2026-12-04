import type { Meta, StoryObj } from "@storybook/html-vite";
import { ChainSummary } from "@/components/options/OptionChain/ChainSummary";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, CHAIN_SUMMARY, EXPIRY_LABEL, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "Options/Legacy/Chain Summary",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "PCR ring, expected-move band, CE/PE support-resistance pair and max pain from one " +
          "frozen summary payload. The strike-matrix-only fallback derives support/resistance " +
          "from the largest side OI.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const WithSummary: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain summary · full payload" detail={`NIFTY · ${EXPIRY_LABEL} · spot ${SPOT}`} meta="PCR 1.14 · bullish bias">
          <ChainSummary
            strikeMatrix={CHAIN_ROWS}
            spotPrice={SPOT}
            selectedExpiry={EXPIRY_LABEL}
            summary={CHAIN_SUMMARY}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const DerivedFromChain: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain summary · no summary payload" detail="Support/resistance from strike OI only" meta="Expected move reads Data pending">
          <ChainSummary
            strikeMatrix={CHAIN_ROWS}
            spotPrice={SPOT}
            selectedExpiry={EXPIRY_LABEL}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
