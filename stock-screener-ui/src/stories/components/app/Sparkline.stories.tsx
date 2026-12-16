import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { Sparkline } from "@/components/common/Sparkline";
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

const FIXTURE_LABEL = "frozen intraday paths · 2026-11-20 09:15→15:10 IST";
const AS_OF = "20 Nov 2026, 15:10 IST";
const UP_PATH = [3, 4, 3.5, 6, 5, 7, 8, 8.5];
const DOWN_PATH = [8, 7.5, 7, 7.2, 6, 5, 4, 3.2];
const FLAT_PATH = [5, 5.1, 4.9, 5, 5.2, 5, 5.1, 5];

type SparklineArgs = {
  width: number;
  height: number;
  color: string;
  animate: boolean;
  responsive: boolean;
};

const meta: Meta<SparklineArgs> = {
  title: "App/Components/Sparkline",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A tiny dependency-free SVG trend line from src/components/common/Sparkline.tsx. " +
          "Non-finite entries are filtered before plotting; fewer than two finite points renders " +
          "nothing. `responsive` drops the width/height attributes so the parent viewBox controls " +
          "the size. Colours come from palette exports or CSS variables, never literal hex.",
      },
    },
  },
  args: {
    width: 120,
    height: 32,
    color: "var(--color-fin-primary)",
    animate: false,
    responsive: false,
  },
  argTypes: {
    width: { control: { type: "range", min: 40, max: 240, step: 4 }, description: "SVG coordinate width." },
    height: { control: { type: "range", min: 12, max: 64, step: 2 }, description: "SVG coordinate height." },
    color: { control: "text", description: "Stroke colour — CSS variable or palette export." },
    animate: { control: "boolean", description: "One-time draw-in animation on mount." },
    responsive: { control: "boolean", description: "Omit width/height attributes; parent CSS sizes it." },
  },
};
export default meta;
type Story = StoryObj<SparklineArgs>;

/** `meta` is not painted in a canvas, so the as-of stamp has to be real text. */
const AsOf = () => (
  <Text size="xs" c="dimmed" data-testid="story-spark-asof">
    As of {AS_OF} · frozen intraday paths, session close
  </Text>
);

/** A quote card gives the tiny SVG a readable label and scale. */
const QuoteCard = (props: { name: string; value: string; tone?: string; children: JSX.Element }) => (
  <Stack gap="xs" align="flex-start">
    <Text size="xs" fw={700} c="secondary">{props.name}</Text>
    <Text size="sm" fw={700} c={props.tone ?? "default"}>{props.value}</Text>
    {props.children}
  </Stack>
);

/** Controls are bound to the real Sparkline props. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Sparkline — playground" note={`${FIXTURE_LABEL} · ${args.width}×${args.height} · ${args.responsive ? "responsive" : "fixed"}`}>
        <Section title="Quote card" note="The controls above drive size, colour, animation and responsive mode.">
          <Specimen label={`NIFTY · 23,450.85 · +0.08% · as of ${AS_OF}`} fill>
            <Stack gap="sm">
              <AsOf />
              <QuoteCard name="NIFTY · intraday path" value="23,450.85 · +0.08%" tone="success">
                <Sparkline
                  values={UP_PATH}
                  width={args.width}
                  height={args.height}
                  color={args.color}
                  animate={args.animate}
                  responsive={args.responsive}
                  testId="story-spark-playground"
                />
              </QuoteCard>
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const Directions: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Sparkline — semantic stroke colours" note={`${FIXTURE_LABEL} · up · down · flat · animated draw-in.`}>
        <Section title="Frozen index paths" note="Stroke colour follows the day's sign; the animated card draws in once on mount.">
          <SpecimenGrid min={240}>
            <Specimen label="NIFTY · rising · positive" fill>
              <QuoteCard name="NIFTY" value="+8.5 pts" tone="success">
                <Sparkline values={UP_PATH} width={200} height={44} color="var(--color-fin-positive)" testId="story-spark-up" />
              </QuoteCard>
            </Specimen>
            <Specimen label="BANKNIFTY · falling · negative" fill>
              <QuoteCard name="BANKNIFTY" value="-4.8 pts" tone="error">
                <Sparkline values={DOWN_PATH} width={200} height={44} color="var(--color-fin-negative)" testId="story-spark-down" />
              </QuoteCard>
            </Specimen>
            <Specimen label="MIDCPNIFTY · flat · muted" fill>
              <QuoteCard name="MIDCPNIFTY" value="flat" tone="secondary">
                <Sparkline values={FLAT_PATH} width={200} height={44} color="var(--color-fin-text-muted)" testId="story-spark-flat" />
              </QuoteCard>
            </Specimen>
            <Specimen label="FINNIFTY · draw-in on mount · warning" fill>
              <QuoteCard name="FINNIFTY" value="draw-in on mount" tone="warning">
                <Sparkline values={UP_PATH} width={200} height={44} color="var(--color-fin-warning)" animate testId="story-spark-animated" />
              </QuoteCard>
            </Specimen>
          </SpecimenGrid>
          <AsOf />
        </Section>
      </Gallery>
    )),
};

/** Nulls and non-finite numbers are dropped before scaling. */
export const SparseValues: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Sparkline — sparse values" note={`${FIXTURE_LABEL} · nulls filtered before plotting; too-short series render nothing.`}>
        <Section title="Edge cases" note="Fewer than two finite points renders nothing — the card keeps its label so the gap is visible, not silent.">
          <SpecimenGrid min={240}>
            <Specimen label="Gapped feed · 4 finite points" fill>
              <QuoteCard name="Gapped feed" value="4 finite points">
                <Sparkline values={[4, null, 6, undefined, 8, 7]} width={200} height={44} color="var(--color-fin-info)" testId="story-spark-nulls" />
              </QuoteCard>
            </Specimen>
            <Specimen label="Single point · renders nothing" fill>
              <QuoteCard name="Single point" value="renders nothing">
                <Sparkline values={[5]} color="var(--color-fin-primary)" testId="story-spark-single" />
              </QuoteCard>
            </Specimen>
            <Specimen label="Empty series · renders nothing" fill>
              <QuoteCard name="Empty series" value="renders nothing">
                <Sparkline values={[]} color="var(--color-fin-primary)" testId="story-spark-empty" />
              </QuoteCard>
            </Specimen>
          </SpecimenGrid>
          <AsOf />
        </Section>
      </Gallery>
    )),
};

export const Responsive: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Sparkline — responsive viewBox" note={`${FIXTURE_LABEL} · viewBox-driven sizing, parent width controls the stretch.`}>
        <Section title="Stretched to the card" note="With responsive set, the 520px card — not the coordinate width — sets the rendered size.">
          <Stack gap="sm">
            <Specimen label="NIFTY · rising · primary" fill>
              <div style={{ width: "520px", "max-width": "100%" }}>
                <Text size="xs" fw={700} c="secondary">NIFTY · rising</Text>
                <Sparkline values={UP_PATH} responsive width={200} height={40} color="var(--color-fin-primary)" />
              </div>
            </Specimen>
            <Specimen label="BANKNIFTY · falling · negative" fill>
              <div style={{ width: "520px", "max-width": "100%" }}>
                <Text size="xs" fw={700} c="secondary">BANKNIFTY · falling</Text>
                <Sparkline values={DOWN_PATH} responsive width={200} height={40} color="var(--color-fin-negative)" />
              </div>
            </Specimen>
            <AsOf />
          </Stack>
        </Section>
      </Gallery>
    )),
};
