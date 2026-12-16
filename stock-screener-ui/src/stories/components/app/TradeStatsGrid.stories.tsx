import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Badge, Stack, Text } from "@/ui";
import {
  TradeStatsGrid,
  computeTradeStats,
  type TradeStatsSummaryLike,
  type TradeStatsTradeLike,
} from "@/components/common/TradeStatsGrid";
import { solidStory } from "@/stories/solidStory";

/** Gallery frame local to this file (StoryFrame's DemoPanel hides its chrome). */
function Gallery(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <Stack gap="md" style={{ width: "100%", "max-width": "1120px", margin: "0 auto" }}>
      <Stack gap="xs">
        <Text size="lg" fw={700}>{props.title}</Text>
        <Text size="xs" c="dimmed">{props.note}</Text>
      </Stack>
      {props.children}
    </Stack>
  );
}

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <div
      class="flex flex-col gap-2 rounded-md border p-4"
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface-alt)" }}
    >
      <Stack gap="xs">
        <Text size="sm" fw={700} tt="uppercase" style={{ "letter-spacing": "0.08em" }}>{props.title}</Text>
        {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
      </Stack>
      {props.children}
    </div>
  );
}

function Specimen(props: { label: string; fill?: boolean; children: JSX.Element }) {
  return (
    <div
      class={`flex min-h-20 flex-col justify-center gap-2 p-4 ${props.fill ? "items-stretch" : "items-center"}`}
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface)", "border-radius": "4px" }}
    >
      <div class={props.fill ? "w-full min-w-0" : ""}>{props.children}</div>
      <Text size="xs" c="dimmed" ta={props.fill ? "left" : "center"}>{props.label}</Text>
    </div>
  );
}

const SAMPLE_LABEL = "paper trade ledger · 20 Nov 2026, 15:10 IST";

const FROZEN_TRADES: readonly TradeStatsTradeLike[] = [
  Object.freeze({ pnl: 120, net_pnl: 110 }),
  Object.freeze({ pnl: -40, net_pnl: -48 }),
  Object.freeze({ pnl: 80, net_pnl: 72 }),
];

// Gross profit 200 / gross loss 40 = 5.0; net P&L 110 - 48 + 72 = 134.
const FROZEN_SUMMARY: TradeStatsSummaryLike = Object.freeze({
  win_rate: 66.7,
  profit_factor: 5.0,
  net_pnl: 134,
  winners: 2,
  losers: 1,
});

type TradeStatsArgs = {
  isRunning: boolean;
  emptyText: string;
};

const meta: Meta<TradeStatsArgs> = {
  title: "App/Components/TradeStatsGrid",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A compact stat strip for trade outcomes (src/components/common/TradeStatsGrid.tsx). " +
          "It accepts either an explicit summary or derives one with `computeTradeStats` from " +
          "the trade rows; `profit_factor: null` is a valid replay summary. `formatCurrencySigned` " +
          "is the shared INR sign formatter. No values are generated at render time.",
      },
    },
  },
  args: {
    isRunning: false,
    emptyText: "No closed trades yet",
  },
  argTypes: {
    isRunning: { control: "boolean", description: "With no trades, keeps the grid mounted and enables the progress stat." },
    emptyText: { control: "text", description: "Copy shown when there are no trades and nothing is running." },
  },
};
export default meta;
type Story = StoryObj<TradeStatsArgs>;

export const Populated: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Trade stats — explicit summary" note={`${SAMPLE_LABEL} · 3 closed trades · net +₹134.00`}>
        <Section title="Ledger outcome strip" note="Summary is passed explicitly; nothing is derived at render. Two winners, one loss — the ledger ends positive.">
          <Specimen label="Win rate 66.7% · profit factor 5.0 · net +₹134.00" fill>
            <TradeStatsGrid
              trades={FROZEN_TRADES}
              summary={FROZEN_SUMMARY}
              isRunning={args.isRunning}
              emptyText={args.emptyText}
              testId="story-trade-stats"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const DerivedFromTrades: Story = {
  render: () =>
    solidStory(() => {
      const derived = computeTradeStats(FROZEN_TRADES, null);
      return (
        <Gallery title="Trade stats — derived summary" note={`${SAMPLE_LABEL} · ${derived.winners} wins and ${derived.losers} loss in this ledger.`}>
          <Section title="Derived from the trade rows" note="Passing summary={null} derives win rate, net P&L and win/loss counts from the same three trades; profit factor stays — without an explicit summary.">
            <Specimen label="Derived · 3 closed trades" fill>
              <TradeStatsGrid
                trades={FROZEN_TRADES}
                summary={null}
                isRunning={false}
                emptyText="No closed trades yet"
                testId="story-trade-stats-derived"
              />
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const Empty: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Trade stats — empty ledger" note={`${SAMPLE_LABEL} · no trades.`}>
        <Section title="Nothing closed yet" note="With no trades and nothing running, the strip shows the empty copy instead of zeroed stats.">
          <Specimen label="0 closed trades" fill>
            <TradeStatsGrid trades={[]} summary={null} isRunning={args.isRunning} emptyText={args.emptyText} testId="story-trade-stats-empty" />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const Running: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trade stats — running" note={`${SAMPLE_LABEL} · running with progress slots: 18 / 24 scanned.`}>
        <Section title="Live scan in progress" note="The SCANNING badge, scanned count and progress bar ride along with the settled stats.">
          <Specimen label="18 / 24 tickers scanned · 75%" fill>
            <TradeStatsGrid
              trades={FROZEN_TRADES}
              summary={FROZEN_SUMMARY}
              isRunning
              emptyText="No closed trades yet"
              extraStats={<Badge color="info" variant="light" size="sm">SCANNING</Badge>}
              progressStat={{ value: "18 / 24", hint: "tickers scanned" }}
              progressBar={{ percent: 75 }}
              testId="story-trade-stats-running"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Replay summaries legitimately carry a null profit factor. */
export const NullProfitFactor: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trade stats — null profit factor" note={`${SAMPLE_LABEL} · replay summary with no profit factor (PF = —).`}>
        <Section title="Replay summary" note="A null profit factor is a valid replay result — it renders as an em dash, never as 0 or ∞.">
          <Specimen label="1 win · 1 loss · PF —" fill>
            <TradeStatsGrid
              trades={[]}
              summary={{ win_rate: 50, profit_factor: null, net_pnl: 0, winners: 1, losers: 1 }}
              isRunning
              emptyText="No closed trades yet"
              testId="story-trade-stats-null-pf"
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};
