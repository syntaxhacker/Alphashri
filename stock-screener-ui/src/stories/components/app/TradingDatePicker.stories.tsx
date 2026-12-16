import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { TradingDatePicker } from "@/components/common/TradingDatePicker";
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

const SAMPLE_LABEL = "trading-date control · sample session";

/** Render the stored YYYY-MM-DD string as a date a trader would say out loud. */
const formatSession = (iso: string): string => {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
};

type DatePickerArgs = {
  value: string;
  minDate: string;
  maxDate: string;
  w: number;
};

const meta: Meta<DatePickerArgs> = {
  title: "App/Components/TradingDatePicker",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A string-in/string-out date picker from src/components/common/TradingDatePicker.tsx. " +
          "Trading filters store `YYYY-MM-DD` strings, so the local-midnight `Date` conversion " +
          "lives here. Exchange holidays come from the shared holiday store; `excludeDate` adds " +
          "extra non-trading days. No network request is made by the story.",
      },
    },
  },
  args: { value: "2026-11-20", minDate: "2026-11-01", maxDate: "2026-11-30", w: 220 },
  argTypes: {
    value: { control: "text", description: "Selected day as YYYY-MM-DD." },
    minDate: { control: "text", description: "Earliest selectable day as YYYY-MM-DD." },
    maxDate: { control: "text", description: "Latest selectable day as YYYY-MM-DD." },
    w: { control: { type: "range", min: 160, max: 320, step: 20 }, description: "Explicit control width in px." },
  },
};
export default meta;
type Story = StoryObj<DatePickerArgs>;

/** The story owns the frozen string value; no system clock is read. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => {
      const [value, setValue] = createSignal(args.value);
      return (
        <Gallery title="Trading date picker — playground" note={`${SAMPLE_LABEL} · ${args.minDate} → ${args.maxDate}`}>
          <Section title="Session selector" note="String in, string out; the holiday store supplies the disabled days. Open the calendar to pick a session.">
            <Specimen label={`Selected session: ${formatSession(value())}`} fill>
              <div style={{ width: "420px", "max-width": "100%" }}>
                <TradingDatePicker
                  value={value()}
                  onChange={setValue}
                  minDate={args.minDate}
                  maxDate={args.maxDate}
                  w={args.w}
                  aria-label="Frozen trading date"
                />
              </div>
              <Text size="xs" c="secondary" aria-live="polite">{`Selected session: ${formatSession(value())}`}</Text>
            </Specimen>
          </Section>
        </Gallery>
      );
    }),
};

export const DefaultValueAndNoBounds: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trading date picker — unbounded" note={`${SAMPLE_LABEL} · uncontrolled defaultValue, no min/max.`}>
        <Section title="No bounds" note="With no min/max the calendar is unbounded; the frozen default is 20 Nov 2026.">
          <Specimen label="Default: 20 Nov 2026 · no bounds" fill>
            <div style={{ width: "420px", "max-width": "100%" }}>
              <TradingDatePicker defaultValue="2026-11-20" w={220} aria-label="Frozen date, unbounded" />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Extra excluded days layer on top of the exchange holiday calendar. */
export const ExcludedDays: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trading date picker — excluded days" note={`${SAMPLE_LABEL} · 2026-11-24 and 2026-11-26 excluded on top of the holiday calendar.`}>
        <Section title="Extra non-trading days" note="Open the calendar: 24 and 26 Nov are disabled alongside exchange holidays.">
          <Specimen label="20 Nov 2026 · 24 + 26 Nov excluded" fill>
            <div style={{ width: "420px", "max-width": "100%" }}>
              <TradingDatePicker
                value="2026-11-20"
                minDate="2026-11-16"
                maxDate="2026-11-30"
                excludeDate={(day) => day === "2026-11-24" || day === "2026-11-26"}
                w={220}
                aria-label="Frozen date with exclusions"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
