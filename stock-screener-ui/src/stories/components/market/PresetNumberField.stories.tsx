import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For } from "solid-js";
import { Box, Text } from "@/ui";
import {
  PresetNumberField,
  VALUE_FIELDS,
  VALUE_SCAN_FIELDS,
} from "@/components/market/presets/presetFields";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

type FieldArgs = { state: "mixed" | "empty" };

const meta: Meta<FieldArgs> = {
  title: "App/Components/PresetNumberField",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One manual preset bound from src/components/market/presets/presetFields.tsx: a labelled number input " +
          "where empty means 'off' (Any) and in-progress keystrokes like '1.' are not bounds. External changes " +
          "(a preset apply or chip removal) repaint the field without stomping typing. The grids below are the " +
          "real VALUE_FIELDS and VALUE_SCAN_FIELDS definitions the gallery renders.",
      },
    },
  },
  args: { state: "mixed" },
  argTypes: {
    state: {
      control: "inline-radio",
      options: ["mixed", "empty"],
      description: "Some bounds preset, or every bound off.",
    },
  },
};
export default meta;
type Story = StoryObj<FieldArgs>;

const fieldsStory = (args: FieldArgs) =>
  solidStory(() => {
    const [bounds, setBounds] = createSignal<Record<string, number | null>>(
      args.state === "mixed" ? { pePctMax: 0.35, roeMin: 12, max_pe: 20 } : {},
    );
    const setBound = (key: string, value: number | null) =>
      setBounds((current) => ({ ...current, [key]: value }));
    const activeKeys = () =>
      Object.entries(bounds())
        .filter(([, value]) => value !== null)
        .map(([key, value]) => `${key}=${value}`)
        .join(" · ");
    return (
      <DemoStack width={880}>
        <DemoPanel
          title="Preset number fields · manual bounds"
          detail={SNAPSHOT_LABEL}
          meta="empty = off (Any) · suffix/min/step come from each field definition"
          testId="story-preset-number-field-frame"
        >
          <Box className="flex flex-col gap-4">
            <Text size="xs" c="dimmed" data-testid="story-preset-field-readout">
              Active bounds: {activeKeys() || "none"}
            </Text>
            <Specimen label="Market value fields (VALUE_FIELDS)">
              <Box className="grid grid-cols-2 gap-2 min-w-0 sm:grid-cols-3 lg:grid-cols-4">
                <For each={VALUE_FIELDS}>
                  {(def) => (
                    <PresetNumberField
                      def={def}
                      value={bounds()[def.key] ?? null}
                      onChange={(value) => setBound(def.key, value)}
                    />
                  )}
                </For>
              </Box>
            </Specimen>
            <Specimen label="Value-scan fields (VALUE_SCAN_FIELDS)">
              <Box className="grid grid-cols-2 gap-2 min-w-0 sm:grid-cols-3 lg:grid-cols-4">
                <For each={VALUE_SCAN_FIELDS}>
                  {(def) => (
                    <PresetNumberField
                      def={def}
                      value={bounds()[def.key] ?? null}
                      testIdPrefix="value-filter"
                      onChange={(value) => setBound(def.key, value)}
                    />
                  )}
                </For>
              </Box>
            </Specimen>
          </Box>
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: (args) => fieldsStory(args),
};

/** Every field off: the Any placeholder is the bound. */
export const AllOff: Story = {
  render: (args) => fieldsStory({ ...args, state: "empty" }),
};
