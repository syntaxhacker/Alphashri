import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import {
  ExitReasonBadge,
  SideBadge,
  StatusBadge,
  TradingModeBadge,
} from "@/components/common/BadgeComponents";
import { PnlBadge, PnlText } from "@/components/common/PnlText";
import { BadgeCell } from "@/components/common/tableCells";
import { solidStory } from "@/stories/solidStory";

/**
 * Gallery frame for this file. StoryFrame's DemoPanel hides its chrome, so
 * each story here paints its own title/section headings on the dark surface.
 */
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

function SpecimenGrid(props: { children: JSX.Element; min?: number }) {
  return (
    <div
      class="grid gap-2"
      style={{ "grid-template-columns": `repeat(auto-fill, minmax(min(100%, ${props.min ?? 220}px), 1fr))` }}
    >
      {props.children}
    </div>
  );
}

const FIXTURE_LABEL = "frozen trade + feed badges · 2026-11-20 15:10 IST";
const inrFormat = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** Flat zero gets no gain sign — the tone is neutral too. */
const signedInr = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "-" : ""}₹${inrFormat.format(Math.abs(value))}`;

type BadgeArgs = {
  side: string;
  reason: string;
  liveTrading: boolean;
  running: boolean;
  statusUnknown: boolean;
  pid: number;
  pnl: number;
};

const meta: Meta<BadgeArgs> = {
  title: "App/Components/Badges",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared trading/market badge family from src/components/common/BadgeComponents.tsx " +
          "plus P&L and table badges. These are the components the existing catalog calls " +
          "'market badges' — there is no literal `MarketBadge` component in the tree. " +
          "Side, exit reason, status and trading mode are derived from typed inputs, never from " +
          "string-matched error copy.",
      },
    },
  },
  args: {
    side: "BUY",
    reason: "TP",
    liveTrading: false,
    running: true,
    statusUnknown: false,
    pid: 4821,
    pnl: 1240.5,
  },
  argTypes: {
    side: { control: "select", options: ["BUY", "SELL", "LONG", "SHORT"], description: "SideBadge side; BUY/LONG are success, others error." },
    reason: {
      control: "select",
      options: ["TP", "SL", "TRAILING_STOP", "MAX_HOLD", "FORCE_CLOSE", "52W Target", "MANUAL"],
      description: "ExitReasonBadge code; tone and compact label are derived from the reason.",
    },
    liveTrading: { control: "boolean", description: "TradingModeBadge: LIVE (error) vs PAPER (success)." },
    running: { control: "boolean", description: "StatusBadge: RUNNING vs STOPPED/UNKNOWN." },
    statusUnknown: { control: "boolean", description: "StatusBadge unknown state (warning). Only matters when not running." },
    pid: { control: "number", description: "Optional process id appended to the status label." },
    pnl: { control: "number", description: "Signed P&L used to pick the semantic text colour." },
  },
};
export default meta;
type Story = StoryObj<BadgeArgs>;

/** All market/trade badges together, mirroring the existing catalog's group. */
export const MarketBadges: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Badges — market and trade family" note={`${FIXTURE_LABEL} · side ${args.side} · reason ${args.reason} · pid ${args.pid}`}>
        <Section title="Run-time badges" note="The controls above drive the side, exit-reason, status and mode specimens.">
          <SpecimenGrid min={200}>
            <Specimen label={`SideBadge · ${args.side}`}><SideBadge side={args.side} /></Specimen>
            <Specimen label="SideBadge · SELL"><SideBadge side="SELL" /></Specimen>
            <Specimen label={`ExitReasonBadge · ${args.reason}`}><ExitReasonBadge reason={args.reason} /></Specimen>
            <Specimen label="StatusBadge"><StatusBadge running={args.running} statusUnknown={args.statusUnknown} pid={args.pid} /></Specimen>
            <Specimen label="TradingModeBadge"><TradingModeBadge liveTrading={args.liveTrading} /></Specimen>
          </SpecimenGrid>
        </Section>
        <Section title="P&L text tones" note="The gain specimen follows the pnl control; loss and flat sit beside it.">
          <SpecimenGrid min={200}>
            <Specimen label="Gain"><PnlText value={args.pnl}>{signedInr(args.pnl)}</PnlText></Specimen>
            <Specimen label="Loss"><PnlText value={-318.25}>{signedInr(-318.25)}</PnlText></Specimen>
            <Specimen label="Flat (no sign)"><PnlText value={0}>{signedInr(0)}</PnlText></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

export const Sides: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Badges — sides" note={`${FIXTURE_LABEL} · BUY/LONG read as success, SELL/SHORT as error.`}>
        <Section title="Side tokens" note="One specimen per token so the tone pairing is readable at a glance.">
          <SpecimenGrid min={180}>
            <Specimen label="BUY"><SideBadge side="BUY" data-testid="story-side-buy" /></Specimen>
            <Specimen label="SELL"><SideBadge side="SELL" data-testid="story-side-sell" /></Specimen>
            <Specimen label="LONG"><SideBadge side="LONG" /></Specimen>
            <Specimen label="SHORT"><SideBadge side="SHORT" /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

/** Every compact exit label / tone branch with a frozen reason string. */
export const ExitReasons: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Badges — exit reasons" note={`${FIXTURE_LABEL} · 11 frozen reason strings, each labelled with its raw input.`}>
        <Section title="Reason → label and tone" note="Aliases collapse to the same compact label; unclassified and empty stay neutral.">
          <SpecimenGrid min={180}>
            <Specimen label='"TP"'><ExitReasonBadge reason="TP" /></Specimen>
            <Specimen label='"take profit"'><ExitReasonBadge reason="take profit" /></Specimen>
            <Specimen label='"SL"'><ExitReasonBadge reason="SL" /></Specimen>
            <Specimen label='"stop_loss"'><ExitReasonBadge reason="stop_loss" /></Specimen>
            <Specimen label="TRAILING_STOP"><ExitReasonBadge reason="TRAILING_STOP" /></Specimen>
            <Specimen label="MAX_HOLD"><ExitReasonBadge reason="MAX_HOLD" /></Specimen>
            <Specimen label="FORCE_CLOSE"><ExitReasonBadge reason="FORCE_CLOSE" /></Specimen>
            <Specimen label="52W Target"><ExitReasonBadge reason="52W Target" /></Specimen>
            <Specimen label="MANUAL"><ExitReasonBadge reason="MANUAL" /></Specimen>
            <Specimen label="unclassified"><ExitReasonBadge reason="unclassified" /></Specimen>
            <Specimen label='"" (empty)'><ExitReasonBadge reason="" /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

export const StatusAndMode: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Badges — status and mode" note={`${FIXTURE_LABEL} · bot run state beside the live/paper trading mode.`}>
        <Section title="Status" note="Running carries the pid; stopped is neutral and unknown is a warning.">
          <SpecimenGrid min={200}>
            <Specimen label="Running · pid 4821"><StatusBadge running pid={4821} /></Specimen>
            <Specimen label="Stopped"><StatusBadge running={false} /></Specimen>
            <Specimen label="Unknown"><StatusBadge running={false} statusUnknown /></Specimen>
          </SpecimenGrid>
        </Section>
        <Section title="Trading mode" note="LIVE is the error tone so a real-money session never reads as the safe default.">
          <SpecimenGrid min={200}>
            <Specimen label="Live trading"><TradingModeBadge liveTrading /></Specimen>
            <Specimen label="Paper trading"><TradingModeBadge liveTrading={false} /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

export const PnlBadgesAndCells: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Badges — P&L and table cells" note={`${FIXTURE_LABEL} · pill P&L beside the centred table badge cells.`}>
        <Section title="P&L badges" note="Gain, loss and flat — flat carries no sign.">
          <SpecimenGrid min={200}>
            <Specimen label="+₹1,240.50"><PnlBadge value={1240.5}>{signedInr(1240.5)}</PnlBadge></Specimen>
            <Specimen label="−₹318.25"><PnlBadge value={-318.25}>{signedInr(-318.25)}</PnlBadge></Specimen>
            <Specimen label="₹0.00"><PnlBadge value={0}>{signedInr(0)}</PnlBadge></Specimen>
          </SpecimenGrid>
        </Section>
        <Section title="Table badge cells" note="Feed/status cells as they sit centred in a TanStackTable column.">
          <SpecimenGrid min={180}>
            <Specimen label="LIVE · filled error"><BadgeCell label="LIVE" color="error" variant="filled" title="Live feed" /></Specimen>
            <Specimen label="PAPER · success"><BadgeCell label="PAPER" color="success" /></Specimen>
            <Specimen label="DELAYED · outline warning"><BadgeCell label="DELAYED" color="warning" variant="outline" /></Specimen>
            <Specimen label="STALE · light info"><BadgeCell label="STALE" color="info" variant="light" /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};
