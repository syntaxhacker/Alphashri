import type { JSX } from "solid-js";
import { Show, createSignal } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { TreeSelect } from "@/components/common/TreeSelect";
import { INDIAN_MARKET_TREE, flattenIndiaLeaves } from "@/config/indianMarketTree";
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
    <div style={props.minHeight ? { "min-height": props.minHeight } : undefined}>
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
        <div style={{ height: "346px" }} />
      </Show>
      <Text size="xs" c="secondary" aria-live="polite">
        {`${value().length} selected`}
      </Text>
    </div>
  );
}

export const Default: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Tree select — default" note="Indian market tree · closed with two preselected sector leaves.">
        <Section title="Market" note="Chips remove on × without opening the panel; open the trigger to search and pick more.">
          <Specimen label="2 sectors preselected" fill>
            <div style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={preselectedIds}
                placeholder={args.placeholder}
                maxChips={args.maxChips}
                testId="story-tree-default"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const OpenPanel: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Tree select — open panel" note="Indian market tree · search, collapsible groups and leaf hints.">
        <Section title="Market" note="Type in search to filter leaves; ancestors stay visible. Group headers expand/collapse only — they never select descendants.">
          <Specimen label="Panel open · 2 selected" fill>
            <div style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={preselectedIds}
                defaultOpen
                placeholder="Select sectors, indices or themes"
                testId="story-tree-open"
                minHeight="420px"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const ManySelected: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Tree select — many selected" note="Indian market tree · chip overflow collapses to +N more.">
        <Section title="Chip overflow" note="Overflow leaves are still counted in the panel footer; open the trigger to see every selected leaf.">
          <Specimen label="5 selected · chips overflow" fill>
            <div style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={manyIds}
                placeholder="Select sectors, indices or themes"
                testId="story-tree-many"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const Empty: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Tree select — empty" note="Indian market tree · no selection.">
        <Section title="Placeholder" note="The placeholder shows until a leaf is picked; the count readout stays at zero.">
          <Specimen label="0 selected" fill>
            <div style={{ "max-width": "420px" }}>
              <TreeSelectDemo
                initial={[]}
                placeholder="Select sectors, indices or themes"
                testId="story-tree-empty"
              />
            </div>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
