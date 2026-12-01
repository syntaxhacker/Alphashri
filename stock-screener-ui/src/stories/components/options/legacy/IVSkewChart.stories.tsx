import type { Meta, StoryObj } from "@storybook/html-vite";
import { IVSkewChart } from "@/components/options/OptionChain/IVSkewChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "Options/Legacy/IV Skew Chart",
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
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="IV skew · NIFTY 24DEC" detail={`Spot ${SPOT} · OTM CE vs PE`} meta="2 rows without greeks stay blank">
          <IVSkewChart strikeMatrix={CHAIN_ROWS} spotPrice={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSpot: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="IV skew · no spot" detail="Moneyness filter falls back to zero" meta="All quoted strikes plotted">
          <IVSkewChart strikeMatrix={CHAIN_ROWS} spotPrice={null} />
        </DemoPanel>
      </DemoStack>
    )),
};
