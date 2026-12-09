import type { Meta, StoryObj } from "@storybook/html-vite";
import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { VisEmpty, VisFrame, VisTitle, VisToolbar } from "@/components/market/vis/VisFrame";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "./market.fixtures";

type VisFrameArgs = { state: "loaded" | "empty" };

const meta: Meta<VisFrameArgs> = {
  title: "App/Components/VisFrame",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared Vis chrome from src/components/market/vis/VisFrame.tsx: VisFrame is the flex-1 " +
          "fill wrapper, VisToolbar the h-10 bordered toolbar row, VisTitle its title opener and " +
          "VisEmpty the centred empty message. Views with a different toolbar or empty contract keep " +
          "their own markup (see the module note), so this specimen composes only the identical pieces.",
      },
    },
  },
  args: { state: "loaded" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["loaded", "empty"],
      description: "Toolbar plus body, or toolbar plus the VisEmpty message.",
    },
  },
};
export default meta;
type Story = StoryObj<VisFrameArgs>;

const visFrameStory = (args: VisFrameArgs) =>
  solidStory(() => (
    <DemoStack width={720}>
      <DemoPanel
        title="Vis chrome · frame / toolbar / empty"
        detail={SNAPSHOT_LABEL}
        meta="the same primitives the RSI×ADX and sector-52W views open with"
        testId="story-vis-frame-panel"
      >
        <Box style={{ height: "300px", display: "flex", "flex-direction": "column" }}>
          <VisFrame testId="story-vis-frame">
            <VisToolbar testId="story-vis-toolbar">
              <VisTitle>52-week breadth</VisTitle>
              <Box className="flex-1 min-w-0" />
              <Text span size="xs" c="dimmed">18 stocks</Text>
            </VisToolbar>
            <Show
              when={args.state === "loaded"}
              fallback={<VisEmpty testId="story-vis-empty" message="No 52-week data in the current filter." />}
            >
              <Box className="flex flex-1 items-center justify-center px-4 py-6">
                <Text span size="sm" c="dimmed">
                  Body slot — a real renderer fills this in the app; the chrome is what is under review here.
                </Text>
              </Box>
            </Show>
          </VisFrame>
        </Box>
      </DemoPanel>
    </DemoStack>
  ));

export const Playground: Story = {
  render: (args) => visFrameStory(args),
};

/** VisEmpty replaces the body only; the toolbar above it stays mounted. */
export const Empty: Story = {
  render: (args) => visFrameStory({ ...args, state: "empty" }),
};
