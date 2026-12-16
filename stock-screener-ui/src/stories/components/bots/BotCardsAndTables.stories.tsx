import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { PortfolioSummaryCard, PositionsTable, StrategyStatusCard, TradesTable, BotSummaryCell } from "@/components/bots/BotHelpers";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
  Section,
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
  parameters: {
    docs: {
      description: {
        story:
          "PortfolioSummaryCard in both tones at its real full-width size inside labelled sections: ₹5.0L capital, +₹12,400 (+2.48%) profit day first, then the −₹8,500 (−1.7%) loss variant. There is no loading prop on this card — panels own that chrome (see Config & Status).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Portfolio · profit day" note="Cash ₹2,12,500 · margin used ₹85,000 · 3 open positions · daily P&L +₹1,800">
            <PortfolioSummaryCard portfolio={STORY_PORTFOLIO} />
          </Section>
          <Section label="Portfolio · loss day" note="Cash ₹4,80,000 · total value ₹4,91,500 · −1.7% on capital · 2 open positions">
            <PortfolioSummaryCard portfolio={STORY_PORTFOLIO_LOSS} />
          </Section>
        </Stack>
      </Frame>
    )),
};

export const StrategyStatusCards: Story = {
  name: "Strategy status cards · running / stopped",
  parameters: {
    docs: {
      description: {
        story:
          "StrategyStatusCard running (ORB, 2/5 positions, ₹1.25L of ₹2.5L allocated, +₹3,400) above the stopped SR Breakout card (0 positions, no capital used, −₹850 over 6 trades) — the isRunning chrome difference is visible in the badge and bar.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Running strategy" note="ORB Strategy · status running · 14 trades · +₹3,400">
            <StrategyStatusCard strategy={makeStrategyStatus()} isRunning />
          </Section>
          <Section label="Stopped strategy" note="SR Breakout · status stopped · 0/3 positions · −₹850 over 6 trades">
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
          </Section>
        </Stack>
      </Frame>
    )),
};

export const PositionsAndTradesTables: Story = {
  name: "Positions & trades tables · populated",
  parameters: {
    docs: {
      description: {
        story:
          "PositionsTable (RELIANCE long +₹1,100, TCS short −₹456, with SL/TP columns) above TradesTable (NETWEB TP +₹1,769 net, TATASTEEL SL −₹728 net), framed at 1024px — the width the bots page gives these tables, so no column is clipped.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Stack gap="md">
          <Section label="Open positions" note="2 positions · BUY RELIANCE 40 @ ₹2,485 · SELL TCS 12 @ ₹4,020">
            <PositionsTable positions={STORY_POSITIONS} />
          </Section>
          <Section label="Trade history" note="2 closed trades · TP and SL exits with gross/net P&L">
            <TradesTable trades={STORY_TRADES} onRefresh={() => undefined} />
          </Section>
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
          "TradesTable renders its captioned empty card for []. PositionsTable renders nothing for [] (its panel mounts BotStatusPanel only when positions exist), so it is not shown here — the empty positions state is the idle BotStatusPanel in Config & Status. BotSummaryCell lists the bot's allocations with shorts tinted info.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Stack gap="md">
          <Section label="Trade history · empty" note="No closed trades yet — captioned empty card, no blank hole">
            <TradesTable trades={[]} onRefresh={() => undefined} />
          </Section>
          <Section label="Bot summary cell" note="ORB Morning · ORB 50% + SR Breakout 30% (shorts enabled, info tint)">
            <BotSummaryCell bot={makeBot()} />
          </Section>
        </Stack>
      </Frame>
    )),
};
