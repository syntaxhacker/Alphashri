import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button, Text } from "@/ui";
import { WorkspacePanel } from "@/components/options/workspace/common/WorkspacePanel";
import { solidStory } from "@/stories/solidStory";
import { NARROW, Specimen, WS_AS_OF, WS_CENTER_W, WS_EXPIRY } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/WorkspacePanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One bordered section of the workspace: raised header with kicker/title/actions and a single body. " +
          "No data or model is owned here; the body specimen below uses the frozen NIFTY 26-Nov chain as of " +
          "2026-11-20 09:15 IST.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Panel: Story = {
  name: "Panel · header + body",
  parameters: {
    docs: { description: { story: "Kicker, trailing action and static body; no units in the chrome itself." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_CENTER_W}>
        <WorkspacePanel
          title="Chain"
          kicker={`${WS_EXPIRY} · ${WS_AS_OF}`}
          actions={<Button size="xs" variant="subtle">All</Button>}
        >
          <Text size="xs" c="muted">17 strikes · 50-point step · OI in contracts</Text>
        </WorkspacePanel>
      </Specimen>
    )),
};

export const ScrollingPanelNarrow: Story = {
  name: "Panel · scroll body 390",
  parameters: {
    docs: { description: { story: "Scroll body at 390px; overflow is confined to the panel body." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW} height={220}>
        <WorkspacePanel title="Legs" kicker="1 lot × 75" scroll>
          {Array.from({ length: 12 }, (_, index) => (
            <Text size="xs" c="muted">{`row ${index + 1} · ₹${168 + index} per unit`}</Text>
          ))}
        </WorkspacePanel>
      </Specimen>
    )),
};
