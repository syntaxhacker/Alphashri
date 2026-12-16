import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { OptionPayoffCard, OptionPayoffChart } from "@/components/paper-trading/OptionPayoffChart";
import { computeTradePayoffSeries, optionBreakeven, parseOptionSymbol } from "@/components/paper-trading/optionTradeUtils";
import { solidStory } from "@/stories/solidStory";
import { Frame, PAGE_W, paperEquityTrade, paperOptionTrade } from "./fixtures";

const meta: Meta = {
  title: "App/Paper Trading/Option Payoff",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper option-trade payoff at expiry (₹ per lot, long NIFTY 24DEC 24,350 CE @142.5, qty 75 — the shared options fixture contract). The real lazy ECharts loader draws in the browser, as in the legacy payoff stories; " +
          "equity trades render nothing by design. Series are computed with the component’s own pure helpers from the frozen trade. Frames are the history-detail width (1180px).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PayoffChartLong: Story = {
  name: "Payoff chart · long CE series (24,350 strike)",
  parameters: {
    docs: {
      description: {
        story:
          "Expiry payoff series for the long 24,350 CE @142.5 (breakeven 24,492.50) computed by the component's own pure helpers from the frozen trade.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const trade = paperOptionTrade();
      const contract = parseOptionSymbol(trade.symbol)!;
      const series = computeTradePayoffSeries(trade) ?? [];
      return (
        <Frame width={PAGE_W} height={280}>
          <OptionPayoffChart series={series} strike={contract.strike} breakeven={optionBreakeven(contract.optionType, contract.strike, trade.entry_price)} underlying={contract.underlying} />
        </Frame>
      );
    }),
};

export const PayoffChartEmpty: Story = {
  name: "Payoff chart · empty series",
  parameters: { docs: { description: { story: "Empty series renders nothing (captioned so the story is not blank)." } } },
  render: () =>
    solidStory(() => (
      <Frame width={PAGE_W}>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">No series — the chart surface is absent:</Text>
          <OptionPayoffChart series={[]} strike={24350} breakeven={null} underlying="NIFTY" />
        </Stack>
      </Frame>
    )),
};

export const PayoffCardLong: Story = {
  name: "Payoff card · long CE (TP exit +₹1,135.50 net)",
  parameters: {
    docs: {
      description: {
        story: "The card form of the same trade: entry 142.5 → TP exit 158.2, gross +₹1,177.50, net +₹1,135.50 after ₹42 costs.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={PAGE_W} height={340}>
        <OptionPayoffCard trade={paperOptionTrade()} />
      </Frame>
    )),
};

export const PayoffCardShortAndEquity: Story = {
  name: "Payoff card · short CE / equity hidden",
  render: () =>
    solidStory(() => (
      <Frame width={PAGE_W}>
        <Stack gap="md">
          <OptionPayoffCard trade={paperOptionTrade({ side: "SELL", trade_id: "opt-2" })} />
          <Text size="xs" c="dimmed">Equity trade below renders nothing:</Text>
          <OptionPayoffCard trade={paperEquityTrade()} />
        </Stack>
      </Frame>
    )),
};
