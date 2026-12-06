import type { Meta, StoryObj } from "@storybook/html-vite";
import { StrategyRunnerTabs } from "@/components/strategy-runner/StrategyRunnerTabs";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_BOTS, STORY_SUMMARY, STORY_TRADES } from "./fixtures";

const meta: Meta = {
  title: "App/Strategy Runner/Tabs",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "StrategyRunnerTabs over fixture trades/summary: By Bot is the default panel; By Symbol, Trade Log and Correlation are the other tabs in the same specimen (click through in Storybook). Empty props render each panel's no-data copy. " +
          "TradeChart is excluded as a direct story: on mount it loadEcharts() and fetchChartPreview()s candles — a network/echarts surface with no props injection for the candle payload. It is also not expanded here: the Trade Log chart-toggle mounts TradeChart, so that interaction is deliberately not exercised.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TabsWithTrades: Story = {
  name: "Tabs · by bot / symbol / trade log / correlation",
  render: () =>
    solidStory(() => (
      <Frame height={480}>
        <StrategyRunnerTabs trades={STORY_TRADES} summary={STORY_SUMMARY} bots={STORY_BOTS} />
      </Frame>
    )),
};

export const TabsEmpty: Story = {
  name: "Tabs · empty",
  render: () =>
    solidStory(() => (
      <Frame height={360}>
        <StrategyRunnerTabs trades={[]} summary={null} bots={[]} />
      </Frame>
    )),
};
