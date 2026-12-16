import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { RangeInput } from "@/components/common/RangeInput";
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

const FIXTURE_LABEL = "frozen 52-week range filter · 2026-11-20 09:15 IST";

type RangeArgs = {
  label: string;
  domain: [number, number];
  step: number;
  disabled: boolean;
  commitOnRelease: boolean;
};

const meta: Meta<RangeArgs> = {
  title: "App/Components/RangeInput",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A dual-thumb range control plus paired exact-entry fields from " +
          "src/components/common/RangeInput.tsx. The open ends mean unbounded: an untouched " +
          "range stays `null` on both sides instead of clamping to the domain. The numeric " +
          "fields carry `<label>`-derived aria labels (`<label> minimum` / `maximum`).",
      },
    },
  },
  args: {
    label: "52-week distance",
    domain: [0, 100],
    step: 5,
    disabled: false,
    commitOnRelease: false,
  },
  argTypes: {
    label: { control: "text", description: "Visible label; also prefixes both input aria labels." },
    domain: { control: "object", description: "Required slider axis [min, max]." },
    step: { control: { type: "range", min: 1, max: 25, step: 1 }, description: "Slider / input step." },
    disabled: { control: "boolean", description: "Disables slider and both numeric fields." },
    commitOnRelease: { control: "boolean", description: "Preview during drag, notify once on release." },
  },
};
export default meta;
type Story = StoryObj<RangeArgs>;

/**
 * The shared slider centres an end thumb on its track edge; a half-thumb
 * gutter keeps that thumb inside the box when the canvas narrows.
 */
const rangeBoxStyle = (maxWidth: string) => ({
  width: "100%",
  "min-width": "0",
  "max-width": maxWidth,
  "padding-inline": "8px",
});

/** Controls bind to real RangeInputProps; min/max live in a frozen local signal. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => {
      const [min, setMin] = createSignal<number | null>(10);
      const [max, setMax] = createSignal<number | null>(80);
      return (
        <Gallery title="Range input — playground" note={`${FIXTURE_LABEL} · step ${args.step} · ${args.disabled ? "disabled" : "enabled"}`}>
          <Section title="52-week distance band" note="Open ends stay null instead of clamping to the domain. Drag a thumb or type an exact bound.">
            <Specimen label={`Selection: ${min() ?? "unbounded"}% – ${max() ?? "unbounded"}%`} fill>
              <div style={rangeBoxStyle("460px")}>
                <RangeInput
                  label={args.label}
                  domain={args.domain}
                  min={min()}
                  max={max()}
                  onMinChange={setMin}
                  onMaxChange={setMax}
                  step={args.step}
                  disabled={args.disabled}
                  commitOnRelease={args.commitOnRelease}
                  formatValue={(value) => `${value}%`}
                  testId="story-range-playground"
                />
              </div>
              <Text size="xs" c="secondary" aria-live="polite">
                {`Selection: ${min() ?? "unbounded"}% – ${max() ?? "unbounded"}%`}
              </Text>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

/** No selection is a real state, not the domain endpoints. */
export const Unbounded: Story = {
  render: () =>
    solidStory(() => {
      const [min, setMin] = createSignal<number | null>(null);
      const [max, setMax] = createSignal<number | null>(null);
      return (
        <Gallery title="Range input — unbounded" note={`${FIXTURE_LABEL} · P/E band with both ends open.`}>
          <Section title="No floor, no ceiling" note="An untouched range reads as unbounded on both sides — drag a thumb to set a bound.">
            <Specimen label={`Min: ${min() ?? "unbounded"}x · Max: ${max() ?? "unbounded"}x`} fill>
              <div style={rangeBoxStyle("420px")}>
                <RangeInput
                  label="P/E band"
                  domain={[0, 60]}
                  min={min()}
                  max={max()}
                  onMinChange={setMin}
                  onMaxChange={setMax}
                  step={1}
                  formatValue={(value) => `${value}x`}
                  testId="story-range-unbounded"
                />
              </div>
              <Text size="xs" c="secondary" aria-live="polite">
                {`P/E band: ${min() === null ? "no floor" : `${min()}x`} · ${max() === null ? "no ceiling" : `${max()}x`}`}
              </Text>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const WithMarks: Story = {
  render: () =>
    solidStory(() => {
      const [min, setMin] = createSignal<number | null>(20);
      const [max, setMax] = createSignal<number | null>(null);
      return (
        <Gallery title="Range input — marks" note={`${FIXTURE_LABEL} · RSI filter with oversold / neutral / overbought marks at 30 · 50 · 70.`}>
          <Section title="RSI band with marks" note="Marks label the scale without constraining the selection to them.">
            <Specimen label={`Selection: ${min() ?? "unbounded"} – ${max() ?? "unbounded"}`} fill>
              <div style={rangeBoxStyle("460px")}>
                <RangeInput
                  label="RSI"
                  domain={[0, 100]}
                  min={min()}
                  max={max()}
                  onMinChange={setMin}
                  onMaxChange={setMax}
                  step={1}
                  marks={[
                    { value: 30, label: "30" },
                    { value: 50, label: "50" },
                    { value: 70, label: "70" },
                  ]}
                  formatValue={(value) => String(value)}
                  testId="story-range-marks"
                />
              </div>
              <Text size="xs" c="secondary" aria-live="polite">
                {`RSI band: ${min() ?? "unbounded"} – ${max() ?? "unbounded"}`}
              </Text>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const Disabled: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Range input — disabled" note={`${FIXTURE_LABEL} · volume filter locked by the active preset.`}>
        <Section title="Locked by preset" note="Slider and both numeric fields are disabled together.">
          <Specimen label="25M – 90M · locked" fill>
            <div style={rangeBoxStyle("420px")}>
              <RangeInput
                label="Volume (locked)"
                domain={[0, 100]}
                min={25}
                max={90}
                step={5}
                disabled
                formatValue={(value) => `${value}M`}
                testId="story-range-disabled"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
