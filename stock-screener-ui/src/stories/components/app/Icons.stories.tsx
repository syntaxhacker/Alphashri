import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import {
  Icon,
  IconActivity,
  IconAlertCircle,
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconChartCandle,
  IconChartLine,
  IconCheck,
  IconChevronRight,
  IconDatabaseOff,
  IconExternalLink,
  IconMoon,
  IconSearch,
  IconSettings,
} from "@/components/common/Icons";
import * as palette from "@/ui/palette";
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

const SAMPLE_LABEL = "icon set · semantic colours";

type IconArgs = {
  size: number;
  stroke: number;
  color: string;
  name: string;
};

/** Plain-language captions for registered icon names. */
const ICON_LABELS: Record<string, string> = {
  activity: "Activity",
  "chart-candle": "Candlestick chart",
  "chart-line": "Line chart",
  "arrow-up": "Up arrow",
  "arrow-down": "Down arrow",
  check: "Check",
  "alert-circle": "Alert",
  "alert-triangle": "Warning",
  "database-off": "No data",
  moon: "Closed session",
  "chevron-right": "Next",
  search: "Search",
  settings: "Settings",
  "external-link": "External link",
};

const labelFor = (name: string): string => ICON_LABELS[name] ?? "Selected icon";

const meta: Meta<IconArgs> = {
  title: "App/Components/Icons",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared inline SVG icon set from src/components/common/Icons.tsx. `Icon` takes a " +
          "name and the exported `IconX` components are thin wrappers. Paths are merged at " +
          "module load so a grid of icons costs one node each; `color` accepts a palette export " +
          "or CSS variable, never a literal hex.",
      },
    },
  },
  args: { size: 18, stroke: 2, color: palette.TEXT, name: "activity" },
  argTypes: {
    name: { control: "text", description: "Registered tabler-style icon name (kebab or camel case)." },
    size: { control: { type: "range", min: 12, max: 32, step: 2 }, description: "Rendered size." },
    stroke: { control: { type: "range", min: 1, max: 3, step: 0.5 }, description: "Stroke width override." },
    color: { control: "text", description: "Stroke colour (palette export or CSS variable)." },
  },
};
export default meta;
type Story = StoryObj<IconArgs>;

export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Icons — generic Icon component" note={`${SAMPLE_LABEL} · the controls above drive the named specimen.`}>
        <Section title="Playground" note="Generic Icon by registered name, with size, stroke and colour from the controls.">
          <Specimen label={`${labelFor(args.name)} · ${args.size}px · stroke ${args.stroke}`}>
            <Icon name={args.name} size={args.size} stroke={args.stroke} color={args.color} data-testid="story-icon-generic" />
          </Specimen>
        </Section>
        <Section title="Rendered sizes" note="The same glyph at the sizes used by dense toolbars, rows and headers.">
          <SpecimenGrid min={160}>
            <Specimen label="14px · dense toolbar"><IconActivity size={14} color={palette.PRIMARY} /></Specimen>
            <Specimen label="18px · default row"><IconActivity size={18} color={palette.PRIMARY} /></Specimen>
            <Specimen label="24px · header"><IconActivity size={24} color={palette.PRIMARY} /></Specimen>
            <Specimen label="32px · empty state"><IconActivity size={32} color={palette.PRIMARY} /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};

export const SemanticSet: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Icons — semantic colour set" note={`${SAMPLE_LABEL} · 14 glyphs in three groups; colour carries the meaning.`}>
        <Section title="Trend and status" note="Direction and confirmation glyphs in their semantic tones.">
          <SpecimenGrid min={160}>
            <Specimen label={labelFor("activity")}><IconActivity size={20} color={palette.PRIMARY} /></Specimen>
            <Specimen label={labelFor("chart-candle")}><IconChartCandle size={20} color={palette.INFO} /></Specimen>
            <Specimen label={labelFor("chart-line")}><IconChartLine size={20} color={palette.POSITIVE} /></Specimen>
            <Specimen label={labelFor("arrow-up")}><IconArrowUp size={20} color={palette.POSITIVE} /></Specimen>
            <Specimen label={labelFor("arrow-down")}><IconArrowDown size={20} color={palette.NEGATIVE} /></Specimen>
            <Specimen label={labelFor("check")}><IconCheck size={20} color={palette.POSITIVE} /></Specimen>
          </SpecimenGrid>
        </Section>
        <Section title="Alerts and navigation" note="Warnings reuse the negative/warning tones; muted glyphs stay in the chrome.">
          <SpecimenGrid min={160}>
            <Specimen label={labelFor("alert-circle")}><IconAlertCircle size={20} color={palette.NEGATIVE} /></Specimen>
            <Specimen label={labelFor("alert-triangle")}><IconAlertTriangle size={20} color={palette.WARNING} /></Specimen>
            <Specimen label={labelFor("database-off")}><IconDatabaseOff size={20} color={palette.TEXT_MUTED} /></Specimen>
            <Specimen label={labelFor("moon")}><IconMoon size={20} color={palette.INFO} /></Specimen>
            <Specimen label={labelFor("chevron-right")}><IconChevronRight size={20} color={palette.TEXT_MUTED} /></Specimen>
          </SpecimenGrid>
        </Section>
        <Section title="Neutral chrome" note="Uncoloured glyphs inherit the surrounding text colour.">
          <SpecimenGrid min={160}>
            <Specimen label={labelFor("search")}><IconSearch size={20} /></Specimen>
            <Specimen label={labelFor("settings")}><IconSettings size={20} /></Specimen>
            <Specimen label={labelFor("external-link")}><IconExternalLink size={20} /></Specimen>
          </SpecimenGrid>
        </Section>
      </Gallery>
    )),
};
