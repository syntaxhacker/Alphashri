import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { WorkspaceViewTabs, type OptionsView } from "@/components/options/workspace/shell/WorkspaceViewTabs";
import { solidStory } from "@/stories/solidStory";
import { NARROW, Specimen, WS_PAGE_W } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/WorkspaceViewTabs",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Controlled tab strip over the four workspace views (build, positions, replay, analytics). " +
          "No data, units or as-of apply; the value is a local signal and no URL is written.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function ControlledTabs(props: { initial: OptionsView }) {
  const [view, setView] = createSignal<OptionsView>(props.initial);
  return (
    <>
      <WorkspaceViewTabs value={view()} onChange={setView} />
      <Text size="xs" c="muted" className="font-mono tabular-nums">{`active: ${view()}`}</Text>
    </>
  );
}

export const BuildActive: Story = {
  name: "Tabs · build active",
  parameters: {
    docs: { description: { story: "Build is the initial view; click any tab to move the local signal." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W}>
        <ControlledTabs initial="build" />
      </Specimen>
    )),
};

export const AnalyticsActiveNarrow: Story = {
  name: "Tabs · analytics active 390",
  parameters: {
    docs: { description: { story: "Analytics selected at 390px; the strip scrolls rather than clipping." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW}>
        <ControlledTabs initial="analytics" />
      </Specimen>
    )),
};
