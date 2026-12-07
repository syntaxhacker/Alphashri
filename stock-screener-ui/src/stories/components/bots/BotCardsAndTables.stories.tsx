import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { PortfolioSummaryCard, PositionsTable, StrategyStatusCard, TradesTable, BotSummaryCell } from "@/components/bots/BotHelpers";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
  STORY_PORTFOLIO,
  STORY_PORTFOLIO_LOSS,
  STORY_POSITIONS,
  STORY_TRADES,
  makeBot,
  makeStrategyStatus,
} from "./fixtures";

const meta: Meta = {
  title: "App/Bots/Cards & Tables",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Props-driven surfaces from BotHelpers.tsx: portfolio summary (profit/loss), per-strategy status cards, open-positions and trade-history tables, and the bot strategies summary cell. " +
          "BotActionButtons is shown inside the narrow-cards story (its Start affordance also reads the live IST market clock via isMarketOpenNow, so its disabled state is time-dependent). " +
          "BotsPage itself is a zero-prop store/router container (initBotsState fetch + search-param sync) and src/pages/bots/index.tsx is a pure re-export of it — both excluded; their separable children are storied here and in the narrow-cards/config/status stories.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PortfolioSummaryStates: Story = {
  name: "Portfolio summary · profit / loss",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="sm">
          <PortfolioSummaryCard portfolio={STORY_PORTFOLIO} />
          <PortfolioSummaryCard portfolio={STORY_PORTFOLIO_LOSS} />
        </Stack>
      </Frame>
    )),
};

export const StrategyStatusCards: Story = {
  name: "Strategy status cards · running / stopped",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="sm">
          <StrategyStatusCard strategy={makeStrategyStatus()} isRunning />
          <StrategyStatusCard
            strategy={makeStrategyStatus({
              strategy_id: "s-sr",
              strategy_name: "SR Breakout",
              status: "stopped",
              positions_count: 0,
              allocated_capital: 150000,
              capital_used: 0,
              capital_used_pct: 0,
              total_pnl: -850,
              trades_count: 6,
            })}
            isRunning={false}
          />
        </Stack>
      </Frame>
    )),
};

export const PositionsAndTradesTables: Story = {
  name: "Positions & trades tables",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <PositionsTable positions={STORY_POSITIONS} />
          <TradesTable trades={STORY_TRADES} onRefresh={() => undefined} />
        </Stack>
      </Frame>
    )),
};

export const EmptyTablesAndSummaryCell: Story = {
  name: "Trades empty · summary cell",
  parameters: {
    docs: {
      description: {
        story:
          "TradesTable renders its captioned empty card for []. PositionsTable renders nothing for [] (its panel mounts BotStatusPanel only when positions exist), so it is not shown here. BotSummaryCell lists the bot's allocations with shorts tinted info.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <TradesTable trades={[]} onRefresh={() => undefined} />
          <BotSummaryCell bot={makeBot()} />
        </Stack>
      </Frame>
    )),
};
