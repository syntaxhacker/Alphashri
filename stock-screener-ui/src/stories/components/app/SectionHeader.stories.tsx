import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { SectionHeader } from "@/components/common/SectionHeader";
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

const SAMPLE_LABEL = "section headings · sample market data";

type SectionHeaderArgs = {
  title: string;
  badge: string;
  color: string;
};

const meta: Meta<SectionHeaderArgs> = {
  title: "App/Components/SectionHeader",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A section title with an optional count or status badge " +
          "(src/components/common/SectionHeader.tsx). The colour argument selects a semantic " +
          "badge tone; there is no decorative rail beside the title.",
      },
    },
  },
  args: { title: "Market breadth", badge: "12", color: "primary" },
  argTypes: {
    title: { control: "text", description: "Section title text." },
    badge: { control: "text", description: "Optional badge content (number or short status word)." },
    color: {
      control: "select",
      options: ["primary", "success", "error", "warning", "info", "secondary"],
      description: "Semantic badge tone; unsupported names fall back to primary.",
    },
  },
};
export default meta;
type Story = StoryObj<SectionHeaderArgs>;

/** Controls are bound to the real SectionHeaderProps. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Section header — playground" note={`${SAMPLE_LABEL} · the controls above drive this header.`}>
        <Section title="Playground" note="Title with an optional count or status badge.">
          <Specimen label={`${args.title} · badge ${args.badge} · ${args.color}`} fill>
            <SectionHeader title={args.title} badge={args.badge} color={args.color} data-testid="story-section-header" />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Each badge uses a semantic tone; the labels describe real market states. */
export const BadgeTones: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Section header — badge tones" note={`${SAMPLE_LABEL} · six semantic tones on real section titles.`}>
        <Section title="Count and status badges" note="Each header sits on a raised strip, the way it appears above a table.">
          <Stack gap="sm">
            <Specimen label="Market breadth · 12" fill><SectionHeader title="Market breadth" badge={12} /></Specimen>
            <Specimen label="Feed status · INFO" fill><SectionHeader title="Feed status" badge="INFO" color="info" /></Specimen>
            <Specimen label="Session · LIVE" fill><SectionHeader title="Session" badge="LIVE" color="success" /></Specimen>
            <Specimen label="Risk checks · STOP" fill><SectionHeader title="Risk checks" badge="STOP" color="error" /></Specimen>
            <Specimen label="Order flow · WARN" fill><SectionHeader title="Order flow" badge="WARN" color="warning" /></Specimen>
            <Specimen label="Unavailable data · NO DATA" fill><SectionHeader title="Unavailable data" badge="NO DATA" color="secondary" /></Specimen>
            <Specimen label="Previous close · CLOSED" fill><SectionHeader title="Previous close" badge="CLOSED" color="info" /></Specimen>
            <Specimen label="Watchlist · 8" fill><SectionHeader title="Watchlist" badge="8" color="secondary" /></Specimen>
            <Specimen label="Reports · READY" fill><SectionHeader title="Reports" badge="READY" color="primary" /></Specimen>
          </Stack>
        </Section>
      </Gallery>
    )),
};

export const WithoutBadges: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Section header — no badge" note={`${SAMPLE_LABEL} · title-only headers; the colour only matters when a badge is present.`}>
        <Section title="Title-only headers" note="A bare title above a panel or table.">
          <Stack gap="sm">
            <Specimen label="Risk" fill><SectionHeader title="Risk" color="warning" /></Specimen>
            <Specimen label="Execution" fill><SectionHeader title="Execution" color="info" /></Specimen>
            <Specimen label="Sector rotation" fill><SectionHeader title="Sector rotation" /></Specimen>
          </Stack>
        </Section>
      </Gallery>
    )),
};
