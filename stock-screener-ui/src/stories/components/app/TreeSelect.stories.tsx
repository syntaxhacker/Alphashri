import type { Meta, StoryObj } from "@storybook/html-vite";
import { Show, createSignal } from "solid-js";
import { Box, Text } from "@/ui";
import { TreeSelect } from "@/components/common/TreeSelect";
import { INDIAN_MARKET_TREE, flattenIndiaLeaves } from "@/config/indianMarketTree";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "./StoryFrame";

type TreeArgs = {
  placeholder: string;
  maxChips: number;
};

const meta: Meta<TreeArgs> = {
  title: "App/Components/TreeSelect",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A searchable grouped multi-select over the Indian market tree from " +
          "src/components/common/TreeSelect.tsx. Selection is controlled leaf ids; " +
          "group headers only expand or collapse and never select descendants.",
      },
    },
  },
  args: {
    placeholder: "Select sectors, indices or themes",
    maxChips: 2,
  },
  argTypes: {
    placeholder: { control: "text", description: "Shown on the trigger when nothing is selected." },
    maxChips: {
      control: { type: "number", min: 0, max: 6, step: 1 },
      description: "Chips shown before +N more.",
    },
  },
};
export default meta;
type Story = StoryObj<TreeArgs>;

const allLeaves = flattenIndiaLeaves(INDIAN_MARKET_TREE);
const sectorIds = allLeaves.filter((leaf) => leaf.kind === "sector").map((leaf) => leaf.id);
const preselectedIds = sectorIds.slice(0, 2);
const manyIds = [
  ...preselectedIds,
  ...allLeaves
    .filter((leaf) => leaf.kind !== "sector")
    .slice(0, 3)
    .map((leaf) => leaf.id),
];

function TreeSelectDemo(props: {
  initial: string[];
  defaultOpen?: boolean;
  placeholder?: string;
  maxChips?: number;
  testId: string;
  minHeight?: string;
}) {
  const [value, setValue] = createSignal<string[]>(props.initial);
  return (
    <Box style={props.minHeight ? { "min-height": props.minHeight } : undefined}>
      <TreeSelect
        tree={INDIAN_MARKET_TREE}
        value={value()}
        onChange={setValue}
        placeholder={props.placeholder}
        maxChips={props.maxChips}
        defaultOpen={props.defaultOpen}
        testId={props.testId}
      />
      <Show when={props.defaultOpen}>
        <Box style={{ height: "346px" }} />
      </Show>
      <Text size="xs" c="secondary" aria-live="polite">
        {`${value().length} selected`}
      </Text>
    </Box>
  );
}

export const Default: Story = {
  render: (args) =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Tree select · default"
          detail="Indian market tree · closed with two preselected leaves"
          testId="story-tree-default-frame"
        >
          <Specimen label="Market" detail="Chips remove on × without opening the panel.">
            <Box style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={preselectedIds}
                placeholder={args.placeholder}
                maxChips={args.maxChips}
                testId="story-tree-default"
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const OpenPanel: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Tree select · open panel"
          detail="Indian market tree · search, groups and leaf hints"
          testId="story-tree-open-frame"
        >
          <Specimen
            label="Market"
            detail="Type in search to filter leaves; ancestors stay visible."
          >
            <Box style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={preselectedIds}
                defaultOpen
                placeholder="Select sectors, indices or themes"
                testId="story-tree-open"
                minHeight="420px"
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ManySelected: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Tree select · many selected"
          detail="Indian market tree · chip overflow"
          meta="+N more after the visible chips"
          testId="story-tree-many-frame"
        >
          <Specimen
            label="Market"
            detail="Overflow leaves are still listed in the panel footer count."
          >
            <Box style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={manyIds}
                placeholder="Select sectors, indices or themes"
                testId="story-tree-many"
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel
          title="Tree select · empty"
          detail="Indian market tree · no selection"
          testId="story-tree-empty-frame"
        >
          <Specimen label="Market" detail="Placeholder shows until a leaf is picked.">
            <Box style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={[]}
                placeholder="Select sectors, indices or themes"
                testId="story-tree-empty"
              />
            </Box>
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};
