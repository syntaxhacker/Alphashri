import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Group, Stack, Text } from "@/ui";
import { AnimatedValue } from "@/components/common/AnimatedValue";
import { BrokerAuthNotice } from "@/components/common/BrokerAuthNotice";
import { Delta } from "@/components/common/KeyValue";
import { PnlText } from "@/components/common/PnlText";
import { TableEmptyState } from "@/components/common/TableEmptyState";
import { TableLoadingState } from "@/components/common/TableLoadingState";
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

const FIXTURE_LABEL = "frozen quote values · 2026-11-20 09:15 IST";
const PRICE_SEQUENCE = [23450.85, 23480.1, 23412.4, 23450.85] as const;
const priceFormat = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
/** One grouping/spelling rule for every signed number in this specimen. */
const signedPrice = (value: number) =>
  `${value > 0 ? "+" : value < 0 ? "-" : ""}${priceFormat.format(Math.abs(value))}`;

type ValuesArgs = {
  showNull: boolean;
  withFormat: boolean;
};

const meta: Meta<ValuesArgs> = {
  title: "App/Components/ValuesAndStates",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The value-and-state cluster shared across pages: `AnimatedValue` (direction flash on " +
          "a real change only), `Delta` (spoken P&L phrase), `PnlText`, the broker-auth notice and " +
          "the two table state wrappers. The story drives the animated value from a frozen, " +
          "cycled sequence — no timers, no random numbers, no network.",
      },
    },
  },
  args: { showNull: false, withFormat: true },
  argTypes: {
    showNull: { control: "boolean", description: "Render the null (em-dash) variant alongside the live value." },
    withFormat: { control: "boolean", description: "Apply the frozen en-IN price formatter." },
  },
};
export default meta;
type Story = StoryObj<ValuesArgs>;

/** A button cycles a frozen sequence, so the flash branch is observable without timers. */
export const AnimatedValues: Story = {
  render: (args) =>
    solidStory(() => {
      const [step, setStep] = createSignal(0);
      const value = () => PRICE_SEQUENCE[step() % PRICE_SEQUENCE.length];
      const format = args.withFormat ? (v: number) => priceFormat.format(v) : undefined;
      return (
        <Gallery title="Values — animated quote" note={`${FIXTURE_LABEL} · frozen sequence step ${step() + 1}/${PRICE_SEQUENCE.length}`}>
          <Section title="Live value and null variant" note="The flash fires only when the frozen value really changes. Next quote cycles the sequence.">
            <Stack gap="sm">
              <Specimen label={`sample quote ${step() + 1}/${PRICE_SEQUENCE.length} · NIFTY last traded price`} fill>
                <Group gap="lg" align="center">
                  <AnimatedValue value={value()} format={format} testId="story-animated-live" />
                  {args.showNull && <AnimatedValue value={null} format={format} testId="story-animated-null" />}
                  <Text size="xs" c="secondary">NIFTY · last traded price</Text>
                </Group>
              </Specimen>
              <Text size="xs" c="secondary" aria-live="polite">{`sample quote ${step() + 1}/${PRICE_SEQUENCE.length}`}</Text>
              <div class="w-fit"><Button size="xs" onClick={() => setStep((n) => n + 1)}>Next quote</Button></div>
            </Stack>
          </Section>
        </Gallery>
      );
    }),
};

export const ValueVocabulary: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Values — P&L and notice vocabulary" note={`${FIXTURE_LABEL} · 3 P&L tones · 2 animated values · 1 delta`}>
        <Section title="P&L text and animated values" note="Gain, loss and flat under one signed-price spelling rule.">
          <Specimen label="P&L tones + animated / null values" fill>
            <Group gap="lg" align="center" wrap="wrap">
              <PnlText value={1240.5}>{signedPrice(1240.5)}</PnlText>
              <PnlText value={-318.25}>{signedPrice(-318.25)}</PnlText>
              <PnlText value={0}>{signedPrice(0)}</PnlText>
              <AnimatedValue value={23450.85} format={(v) => priceFormat.format(v)} />
              <AnimatedValue value={null} />
            </Group>
          </Specimen>
        </Section>
        <Section title="Spoken delta phrase" note="Entry → mark with the signed P&L spoken as one aria-labelled phrase.">
          <Specimen label="Delta · +38.45" fill>
            <Delta
              entry="23,412.40"
              mark="23,450.85"
              pnl="+38.45"
              value={38.45}
              mono
              ariaLabel="Entry 23,412.40 to mark 23,450.85, profit 38.45"
              testId="story-value-delta"
            />
          </Specimen>
        </Section>
        <Section title="Broker connection notice" note="The typed-auth-error notice as it appears above a positions table.">
          <Specimen label="Connect required" fill>
            <div style={{ "max-width": "520px" }}>
              <BrokerAuthNotice connectTestId="story-values-connect" />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const TableStateWrappers: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Table states — empty and loading wrappers" note={`${FIXTURE_LABEL} · wrappers around EmptyCompact / InlineLoader`}>
        <Section title="Empty body" note="Optional icon and action are real props.">
          <Specimen label="No rows for this filter" fill>
            <TableEmptyState
              message="No rows for this filter"
              icon={<span aria-hidden="true">○</span>}
              action={<Text size="xs" c="secondary">Widen the universe</Text>}
            />
          </Specimen>
        </Section>
        <Section title="Loading body" note="Inline loader with a frozen message, centred in the table body.">
          <Specimen label="Loading latest quotes" fill>
            <TableLoadingState message="Loading latest quotes" />
          </Specimen>
        </Section>
        <Section title="Custom loading slot" note="Spinner suppressed; the caller supplies the copy.">
          <Specimen label="Reading the last saved quotes…" fill>
            <TableLoadingState showSpinner={false}>
              <Text size="xs" c="secondary">Reading the last saved quotes…</Text>
            </TableLoadingState>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
