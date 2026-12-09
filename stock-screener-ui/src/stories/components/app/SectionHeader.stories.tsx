import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack } from "@/ui";
import { SectionHeader } from "@/components/common/SectionHeader";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "./StoryFrame";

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

/** A header sits on a raised strip, the way it appears above a table. */
const SectionStrip = (props: { children: import("solid-js").JSX.Element }) => (
  <Box style={{ padding: "8px 12px", "background-color": "var(--color-fin-surface-alt)", "border-radius": "4px" }}>
    {props.children}
  </Box>
);

/** Controls are bound to the real SectionHeaderProps. */
export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Section header · playground"
          detail={SAMPLE_LABEL}
          meta="Title with an optional badge"
          testId="story-section-header-frame"
        >
          <SectionStrip>
            <SectionHeader title={args.title} badge={args.badge} color={args.color} data-testid="story-section-header" />
          </SectionStrip>
        </DemoPanel>
      </DemoStack>
    )),
};

/** Each badge uses a semantic tone; the labels describe real market states. */
export const BadgeTones: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Section header · badge tones"
          detail={SAMPLE_LABEL}
          meta="Six semantic tones"
          testId="story-section-accents-frame"
        >
          <Specimen label="Count and status badges">
            <Stack gap="xs">
              <SectionStrip><SectionHeader title="Market breadth" badge={12} /></SectionStrip>
              <SectionStrip><SectionHeader title="Feed status" badge="INFO" color="info" /></SectionStrip>
              <SectionStrip><SectionHeader title="Session" badge="LIVE" color="success" /></SectionStrip>
              <SectionStrip><SectionHeader title="Risk checks" badge="STOP" color="error" /></SectionStrip>
              <SectionStrip><SectionHeader title="Order flow" badge="WARN" color="warning" /></SectionStrip>
              <SectionStrip><SectionHeader title="Unavailable data" badge="NO DATA" color="secondary" /></SectionStrip>
              <SectionStrip><SectionHeader title="Previous close" badge="CLOSED" color="info" /></SectionStrip>
              <SectionStrip><SectionHeader title="Watchlist" badge="8" color="secondary" /></SectionStrip>
              <SectionStrip><SectionHeader title="Reports" badge="READY" color="primary" /></SectionStrip>
            </Stack>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const WithoutBadges: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Section header · no badge"
          detail={SAMPLE_LABEL}
          meta="Title-only variants"
          testId="story-section-no-badges-frame"
        >
          <Stack gap="xs">
            <SectionStrip><SectionHeader title="Risk" color="warning" /></SectionStrip>
            <SectionStrip><SectionHeader title="Execution" color="info" /></SectionStrip>
            <SectionStrip><SectionHeader title="Sector rotation" /></SectionStrip>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
