import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Text, UIProvider } from "@/ui";
import {
  OptionsWorkspace,
  type OptionsView,
} from "@/components/options/workspace/shell/OptionsWorkspace";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Containers/OptionsWorkspaceShell",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Options workspace shell (also exported as OptionsWorkspace): toolbar slot, view tabs, " +
          "left/center/right/bottom slots. Props-only layout — the slot children below are labelled " +
          "placeholder blocks exactly as OptionsWorkspaceShell.test.tsx mounts it; the real panels " +
          "(OptionsWorkspaceContainer) fetch the underlying/chain on mount and are not staged. " +
          "Clicking a view tab switches the controlled view between the three-column Build grid " +
          "and the single-pane views.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Slot(props: { label: string; testId: string }) {
  return (
    <Box
      data-testid={props.testId}
      className="flex h-full min-h-[120px] items-center justify-center border border-fin-border bg-fin-surface-alt p-3"
    >
      <Text size="xs" c="dimmed">
        {props.label}
      </Text>
    </Box>
  );
}

export const BuildAndAnalytics: Story = {
  name: "OptionsWorkspaceShell · build grid + single-pane views (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "The shell chrome at its real 1440px page width: clicking a view tab switches the controlled view between the 264/1fr/440 three-column Build grid and the single-pane views; slots are the labelled placeholders from OptionsWorkspaceShell.test.tsx.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [view, setView] = createSignal<OptionsView>("build");
      return (
        <UIProvider>
          <DemoStack width={1440}>
            <Specimen
              label="OptionsWorkspaceShell · controlled view"
              detail="Slot placeholders stand in for the container's toolbar, picker, payoff, chain, legs and order ticket"
            >
              <Box style={{ height: "640px" }}>
                <OptionsWorkspace
                  toolbar={
                    <Box style={{ height: "44px" }}>
                      <Slot label="toolbar slot" testId="slot-toolbar" />
                    </Box>
                  }
                  leftRail={<Slot label="left rail (strategy picker)" testId="slot-left" />}
                  center={<Slot label="center (payoff / positions / replay / analytics)" testId="slot-center" />}
                  right={<Slot label="right (chain + leg editor)" testId="slot-right" />}
                  bottom={<Slot label="bottom (risk strip + order ticket)" testId="slot-bottom" />}
                  view={view()}
                  onViewChange={setView}
                />
              </Box>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};
