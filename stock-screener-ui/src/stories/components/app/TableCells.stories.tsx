import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Group, Stack, Text } from "@/ui";
import {
  BadgeCell,
  DashCell,
  FlashValue,
  NumCell,
  SymbolCell,
  TextCell,
} from "@/components/common/tableCells";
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

const FIXTURE_LABEL = "NIFTY option chain · 2026-11-20 09:15 IST";
const priceFormat = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

type CellArgs = {
  value: number;
  signed: boolean;
  dimmed: boolean;
};

const meta: Meta<CellArgs> = {
  title: "App/Components/TableCells",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Shared cell renderers from src/components/common/tableCells.tsx. Numbers are mono and " +
          "tabular everywhere so columns line up across surfaces; `NumCell` handles missing values " +
          "and signed P&L tones, `FlashValue` tints on a real change, `SymbolCell` is the identity " +
          "column with a keyboard-accessible open action, and `BadgeCell` centres status badges.",
      },
    },
  },
  args: { value: 1240.5, signed: true, dimmed: false },
  argTypes: {
    value: { control: "number", description: "Numeric value (set to a negative number for the loss tone)." },
    signed: { control: "boolean", description: "Colour by P&L semantics via getPnLTextColor." },
    dimmed: { control: "boolean", description: "Dimmed TextCell variant." },
  },
};
export default meta;
type Story = StoryObj<CellArgs>;

export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Table cells — playground" note={`${FIXTURE_LABEL} · frozen execution snapshot; the controls above bind to the real NumCell / TextCell props.`}>
        <Section title="Identity + numeric cells" note="Identity reads first, then its price in ₹ on the right.">
          <Specimen label="RELIANCE INDUSTRIES · ₹ price (right-aligned)" fill>
            <div class="flex min-w-0 items-center gap-4">
              <div class="min-w-0 flex-1">
                <TextCell value="RELIANCE INDUSTRIES" dimmed={args.dimmed} testId="story-text-cell" />
              </div>
              <div class="w-[180px] shrink-0">
                <NumCell
                  value={args.value}
                  signed={args.signed}
                  format={(v) => `₹${priceFormat.format(v)}`}
                  title="Frozen P&L cell"
                  testId="story-num-cell"
                />
              </div>
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const NumericAndDash: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Table cells — numeric and dash" note={`${FIXTURE_LABEL} · right-aligned mono; an explicit dash means no quote, never a zero.`}>
        <Section title="Numeric states" note="Seven cells: LTP, loss, signed gain, flat zero, null, NaN with a custom dash, and the standalone DashCell.">
          <SpecimenGrid min={260}>
            <Specimen label="LTP · ₹23,450.85" fill><NumCell value={23450.85} format={(v) => `₹${priceFormat.format(v)}`} testId="story-cell-ltp" /></Specimen>
            <Specimen label="Loss · signed" fill><NumCell value={-318.25} signed format={(v) => `−₹${priceFormat.format(Math.abs(v))}`} testId="story-cell-loss" /></Specimen>
            <Specimen label="Gain · explicit success tone" fill><NumCell value={1240.5} signed tone="success" format={(v) => `+₹${priceFormat.format(v)}`} /></Specimen>
            <Specimen label="Flat zero · signed" fill><NumCell value={0} signed format={(v) => `₹${priceFormat.format(v)}`} /></Specimen>
            <Specimen label="Null · default dash" fill><NumCell value={null} testId="story-cell-null" /></Specimen>
            <Specimen label="NaN · custom dash 'n/a'" fill><NumCell value={Number.NaN} dash="n/a" /></Specimen>
            <Specimen label="DashCell · no listing in this universe" fill><DashCell testId="story-dash-cell" title="No listing in this universe" /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

/** A button moves between two frozen values so the tint branch is observable. */
export const FlashValues: Story = {
  render: () =>
    solidStory(() => {
      const [tick, setTick] = createSignal(0);
      const value = () => (tick() % 2 === 0 ? 23450.85 : 23480.1);
      return (
        <Gallery title="Table cells — flash on change" note={`${FIXTURE_LABEL} · frozen tick ${tick()} · rupee LTP tinted only on a real change.`}>
          <Section title="Flashing LTP" note="Next frozen tick swaps ₹23,450.85 ↔ ₹23,480.10 so the flash branch is observable without timers.">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Frozen tick ${tick()} · rupee LTP, tinted only on a real change`}</Text>
              <Specimen label="Right-aligned LTP" fill>
                <FlashValue value={value()} flashKey="story-flash-ltp" testId="story-flash-cell">
                  {`₹${priceFormat.format(value())}`}
                </FlashValue>
              </Specimen>
              <Specimen label="Left-aligned labelled LTP" fill>
                <FlashValue value={value()} flashKey="story-flash-labelled" title="Frozen live LTP" align="left">
                  {`LTP ₹${priceFormat.format(value())}`}
                </FlashValue>
              </Specimen>
              <div class="w-fit"><Button size="xs" onClick={() => setTick((n) => n + 1)}>Next frozen tick</Button></div>
            </Stack>
          </Section>
        </Gallery>
      );
    }),
};

export const TextSymbolAndBadges: Story = {
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal("none");
      return (
        <Gallery title="Table cells — identity, symbol and badges" note={`${FIXTURE_LABEL} · last opened: ${opened()}`}>
          <Section title="Text cells" note={opened() === "none" ? "No symbol opened yet · click a ticker below to record it." : `Last opened: ${opened()}`}>
            <Specimen label="Bold · dimmed · mono" fill>
              <Group gap="lg" align="center" wrap="wrap">
                <TextCell value="NIFTY 24SEP FUT" fw={700} />
                <TextCell value="BANKNIFTY" dimmed />
                <TextCell value="₹23,450.85" mono />
              </Group>
            </Specimen>
          </Section>
          <Section title="Symbol cells with open action" note="Both tickers record the open action locally — no navigation leaves the story.">
            <Stack gap="sm">
              <Specimen label="NIFTY · Nifty 50 index" fill>
                <SymbolCell symbol="NIFTY" name="Nifty 50 index" onOpen={(symbol) => setOpened(symbol)} testId="story-symbol-cell" />
              </Specimen>
              <Specimen label="RELIANCE · Reliance Industries" fill>
                <SymbolCell symbol="RELIANCE" name="Reliance Industries" onOpen={(symbol) => setOpened(symbol)} testId="story-symbol-cell-reliance" />
              </Specimen>
            </Stack>
          </Section>
          <Section title="Status badges" note="Centred in their column: live feed, paper mode, delayed and stale.">
            <Specimen label="LIVE · PAPER · DELAYED · STALE" fill>
              <Group gap="md" align="center" wrap="wrap">
                <BadgeCell label="LIVE" color="error" variant="filled" title="Live feed" />
                <BadgeCell label="PAPER" color="success" />
                <BadgeCell label="DELAYED" color="warning" variant="outline" />
                <BadgeCell label="STALE" color="info" variant="light" />
              </Group>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};
