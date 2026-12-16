import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import { OptionsNav } from "@/components/options/OptionsNav";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Containers/OptionsNav",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Legacy options tab strip (chain / positions / premium / simulator / positioning) plus the " +
          "Analytics dock link. Props-only: activeTab + onTabChange. useSymbolDock() has an inert " +
          "default outside its provider (see symbolDockContext), so the strip renders standalone; the " +
          "Analytics link is a no-op here because no dock host is mounted. " +
          "Spec: OptionsNav.test.tsx renders it the same way (provider only for the click assertion).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const InteractiveTabs: Story = {
  name: "OptionsNav · interactive tabs (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Legacy tab strip (chain / positions / premium / simulator / positioning + Analytics dock link) at page width; clicking tabs moves the signal-backed aria-selected state.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [activeTab, setActiveTab] = createSignal("chain");
      return (
        <UIProvider>
          <DemoStack width={1180}>
            <Specimen label="OptionsNav · signal-backed active tab" detail="Click tabs — aria-selected follows the signal, as in OptionsNav.test.tsx">
              <OptionsNav activeTab={activeTab()} onTabChange={setActiveTab} />
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const EachActiveTab: Story = {
  name: "OptionsNav · each tab active",
  parameters: {
    docs: {
      description: {
        story: "One frozen specimen per selected tab (positions / premium / simulator / positioning) in a single stack.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={1180}>
          <Specimen label="OptionsNav · positions active" detail="Frozen props, one specimen per selected tab">
            <OptionsNav activeTab="positions" onTabChange={() => undefined} />
          </Specimen>
          <Specimen label="OptionsNav · premium active">
            <OptionsNav activeTab="premium" onTabChange={() => undefined} />
          </Specimen>
          <Specimen label="OptionsNav · simulator active">
            <OptionsNav activeTab="simulator" onTabChange={() => undefined} />
          </Specimen>
          <Specimen label="OptionsNav · positioning active">
            <OptionsNav activeTab="positioning" onTabChange={() => undefined} />
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
