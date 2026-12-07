import type { Meta, StoryObj } from "@storybook/html-vite";
import { LiveSpotChart } from "@/components/options/OptionChain/LiveSpotChart";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { UNDERLYING } from "../shared/fixtures";
import {
  renderWithSpotHistory,
  SPOT_DOWNTREND,
  SPOT_UPTREND,
  type SpotHistoryPoint,
} from "./spotHistoryStub";

const meta: Meta = {
  title: "Options/Legacy/Live Spot Chart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Sparkline of the underlying's spot history with first/last range and the 5-minute trend " +
          "label. The component fetches `/api/options/spot-history/:underlying` on mount, so each " +
          "story installs a scoped fetch stub returning frozen 09:15–09:45 IST points (no API is " +
          "called). Fewer than two points renders nothing — that blank state is the third story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function renderChart(history: SpotHistoryPoint[]): HTMLElement {
  return renderWithSpotHistory(history, () =>
    solidStory(() => (
      <DemoStack width={420}>
        <DemoPanel title="Live spot chart" detail={`${UNDERLYING} · 09:15–09:45 IST`} meta="Stubbed spot-history">
          <LiveSpotChart underlying={UNDERLYING} />
        </DemoPanel>
      </DemoStack>
    )),
  );
}

export const Uptrend: Story = {
  render: () => renderChart(SPOT_UPTREND),
};

export const Downtrend: Story = {
  render: () => renderChart(SPOT_DOWNTREND),
};

export const SinglePoint: Story = {
  render: () => renderChart([{ time: "2026-11-27T09:15:00+05:30", price: 24350 }]),
};
