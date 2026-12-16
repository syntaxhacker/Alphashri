import type { Meta, StoryObj } from "@storybook/html-vite";
import { IVSkewChart } from "@/components/options/OptionChain/IVSkewChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/IV Skew Chart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "OTM call/put IV smile from the chain rows already on screen. CE and PE stay separate " +
          "series; absent greeks remain gaps instead of a drawn zero. No network — ECharts is " +
          "loaded from the local bundle.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Smile: Story = {
  name: "IVSkewChart · smile (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "OTM CE vs PE IV smile at deep-OI page width over the frozen 24,350 chain; the two rows without greeks stay gaps, never drawn zeros.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="IV skew · NIFTY 24DEC" detail={`Spot ${SPOT} · OTM CE vs PE`} meta="2 rows without greeks stay blank">
          <IVSkewChart strikeMatrix={CHAIN_ROWS} spotPrice={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSpot: Story = {
  name: "IVSkewChart · no spot",
  parameters: {
    docs: {
      description: {
        story: "spotPrice null: the moneyness filter falls back to zero and every quoted strike is plotted.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="IV skew · no spot" detail="Moneyness filter falls back to zero" meta="All quoted strikes plotted">
          <IVSkewChart strikeMatrix={CHAIN_ROWS} spotPrice={null} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyChain: Story = {
  name: "IVSkewChart · empty chain",
  parameters: {
    docs: {
      description: {
        story: "No strikes: the chart's empty state (no fabricated smile from zero rows).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="IV skew · empty chain" detail="No rows" meta="Empty state">
          <IVSkewChart strikeMatrix={[]} spotPrice={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};
