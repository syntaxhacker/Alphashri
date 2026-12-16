import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { ReplayTradeTable } from "@/components/replay/tick/ReplayTradeTable";
import TradeReplayCard from "@/components/replay/tick/TradeReplayCard";
import { fmtClock } from "@/components/replay/format";
import { solidStory } from "@/stories/solidStory";
import { Frame, TICK_BARS, TICK_TRADES } from "./fixtures";

const DETAIL = "frozen tick bars/trades · clock is a fixed signal, no playback";

const meta: Meta = {
  title: "App/Replay/Tick",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Tick-replay trade table and per-trade replay card over frozen bars/trades. The clock is a fixed signal, so closed/open rows are deterministic and no playback timer runs. " +
          "NtChart, OverlayCanvas and TickReplayChart are imperative chart hosts; they are covered composed through TradeReplayCard rather than as standalone stories. " +
          "The table's real common TanStackTable renders here (its unit test stubs that table to assert cell logic).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TradeTableClosedAndOpen: Story = {
  name: "ReplayTradeTable · closed + open at fixed clock",
  parameters: {
    docs: {
      description: {
        story:
          "Clock sits after trade 1's exit (TP at +16 pts) and before trade 2's, so one row reads " +
          "closed TP and one reads OPEN. Clicking a row jumps the clock signal to its entry.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [clock, setClock] = createSignal(TICK_TRADES[0].exit_time + 600);
      return (
        <Frame width={1180} title="Trade table · closed + open at fixed clock" detail={DETAIL} testId="story-replay-tick-table-frame">
          <Stack gap="sm">
            <ReplayTradeTable trades={TICK_TRADES} clock={clock()} onSelectTime={setClock} />
            <Text size="xs" c="dimmed">Clock: {fmtClock(clock())} — click a row to jump to its entry.</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const TradeTableEmpty: Story = {
  name: "ReplayTradeTable · empty",
  parameters: {
    docs: {
      description: {
        story: "No tick trades yet: the table's empty read at a zero clock.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} title="Trade table · empty" detail={DETAIL} testId="story-replay-tick-table-empty-frame">
        <ReplayTradeTable trades={[]} clock={0} onSelectTime={() => undefined} />
      </Frame>
    )),
};

export const TradeCardLongTp: Story = {
  name: "TradeReplayCard · long TP",
  parameters: {
    docs: {
      description: {
        story:
          "Header chips, stats, explainer and the composed tick chart for one frozen long TP trade — " +
          "the surface NtChart/OverlayCanvas/TickReplayChart appear through.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180} height={460} title="Trade replay card · long TP" detail={DETAIL} testId="story-replay-tick-card-frame">
        <TradeReplayCard
          bars={TICK_BARS}
          trade={TICK_TRADES[0]}
          index={0}
          timeLabel={(ts) => fmtClock(ts)}
          explainer={() => "Breakout above the opening range with a VWAP reclaim."}
          chartHeight={280}
        />
      </Frame>
    )),
};
