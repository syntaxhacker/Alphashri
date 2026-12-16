import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Text } from "@/ui";
import { VisEmpty, VisFrame, VisTitle, VisToolbar } from "@/components/market/vis/VisFrame";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "./chartStoryFrame";
import { SNAPSHOT_LABEL } from "./market.fixtures";

const meta: Meta = {
  title: "App/Charts/VisFrame",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared Vis chrome from src/components/market/vis/VisFrame.tsx: VisFrame is the flex-1 " +
          "fill wrapper, VisToolbar the h-10 bordered toolbar row, VisTitle its title opener and " +
          "VisEmpty the centred empty message. Views with a different toolbar or empty contract keep " +
          "their own markup (see the module note), so this specimen composes only the identical pieces " +
          "at real panel size. There is no loading/error contract on the chrome itself — those live " +
          "in the owning views.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/** Toolbar plus a body slot at real Vis panel width/height. */
export const Loaded: Story = {
  name: "Loaded · toolbar + body slot",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Vis chrome · frame / toolbar" detail={SNAPSHOT_LABEL}>
        <Box style={{ height: "440px", display: "flex", "flex-direction": "column", border: "1px solid var(--color-fin-border)", "border-radius": "4px", overflow: "hidden" }}>
          <VisFrame testId="story-vis-frame">
            <VisToolbar testId="story-vis-toolbar">
              <VisTitle>52-week breadth</VisTitle>
              <Box className="flex-1 min-w-0" />
              <Text span size="xs" c="dimmed">
                18 stocks
              </Text>
            </VisToolbar>
            <Box className="flex flex-1 items-center justify-center px-4 py-6">
              <Text span size="sm" c="dimmed">
                Body slot — a real renderer fills this in the app; the chrome is what is under review here.
              </Text>
            </Box>
          </VisFrame>
        </Box>
      </ChartStoryFrame>
    )),
};

/** VisEmpty replaces the body only; the toolbar above it stays mounted. */
export const Empty: Story = {
  name: "Empty · VisEmpty body",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame title="Vis chrome · empty body" detail={SNAPSHOT_LABEL}>
        <Box style={{ height: "440px", display: "flex", "flex-direction": "column", border: "1px solid var(--color-fin-border)", "border-radius": "4px", overflow: "hidden" }}>
          <VisFrame testId="story-vis-frame">
            <VisToolbar testId="story-vis-toolbar">
              <VisTitle>52-week breadth</VisTitle>
              <Box className="flex-1 min-w-0" />
              <Text span size="xs" c="dimmed">
                18 stocks
              </Text>
            </VisToolbar>
            <VisEmpty testId="story-vis-empty" message="No 52-week data in the current filter." />
          </VisFrame>
        </Box>
      </ChartStoryFrame>
    )),
};
