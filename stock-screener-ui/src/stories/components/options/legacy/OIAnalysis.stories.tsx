import type { Meta, StoryObj } from "@storybook/html-vite";
import { OIAnalysis } from "@/components/options/OptionChain/OIAnalysis";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, CHAIN_SUMMARY, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/OI Analysis",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Deep-OI tab contents: OI spike list, IV skew, OI-change distribution and PCR read. " +
          "Composed from the same frozen chain fixture as the table story; no API calls.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const FullAnalysis: Story = {
  name: "OIAnalysis · full (PCR 1.14)",
  parameters: {
    docs: {
      description: {
        story: "Deep-OI tab at full width: spike list, IV skew, OI-change distribution and the PCR read over the frozen chain.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="OI analysis · full" detail="NIFTY · 24DEC · spot 24,350" meta={`PCR ${CHAIN_SUMMARY.pcr}`}>
          <OIAnalysis strikeMatrix={CHAIN_ROWS} spotPrice={SPOT} summary={CHAIN_SUMMARY} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSummary: Story = {
  name: "OIAnalysis · PCR unavailable",
  parameters: {
    docs: {
      description: {
        story: "Summary omitted: market context reads PCR unavailable while the OI panels still paint.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="OI analysis · PCR unavailable" detail="Summary omitted" meta="Market context reads PCR unavailable">
          <OIAnalysis strikeMatrix={CHAIN_ROWS} spotPrice={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSpikes: Story = {
  name: "OIAnalysis · no OI builds (empty spikes)",
  parameters: {
    docs: {
      description: {
        story: "Every row has prev_oi equal to oi: empty spike list and empty distribution, summary still shown.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="OI analysis · no OI builds" detail="All rows have prev_oi equal to oi" meta="Empty spike list, empty distribution">
          <OIAnalysis
            strikeMatrix={CHAIN_ROWS.map((row) => ({
              ...row,
              ce: row.ce && {
                ...row.ce,
                market_data: row.ce.market_data && { ...row.ce.market_data, prev_oi: row.ce.market_data.oi },
              },
              pe: row.pe && {
                ...row.pe,
                market_data: row.pe.market_data && { ...row.pe.market_data, prev_oi: row.pe.market_data.oi },
              },
            }))}
            spotPrice={SPOT}
            summary={CHAIN_SUMMARY}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
