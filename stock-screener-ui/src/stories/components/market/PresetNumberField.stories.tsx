import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For } from "solid-js";
import { Box, Text } from "@/ui";
import {
  PresetNumberField,
  VALUE_FIELDS,
  VALUE_SCAN_FIELDS,
} from "@/components/market/presets/presetFields";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const meta: Meta = {
  title: "App/Market/PresetNumberField",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One manual preset bound from src/components/market/presets/presetFields.tsx: a labelled number input " +
          "where empty means 'off' (Any) and in-progress keystrokes like '1.' are not bounds. External changes " +
          "(a preset apply or chip removal) repaint the field without stomping typing. The grids below are the " +
          "real VALUE_FIELDS and VALUE_SCAN_FIELDS definitions the gallery renders, at gallery-dialog width.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const fieldsStory = (initial: Record<string, number | null>, title: string) =>
  solidStory(() => {
    const [bounds, setBounds] = createSignal<Record<string, number | null>>(initial);
    const setBound = (key: string, value: number | null) =>
      setBounds((current) => ({ ...current, [key]: value }));
    const activeKeys = () =>
      Object.entries(bounds())
        .filter(([, value]) => value !== null)
        .map(([key, value]) => `${key}=${value}`)
        .join(" · ");
    return (
      <ChartStoryFrame width={1024} title={title} detail={`${SNAPSHOT_LABEL} · empty = off (Any)`}>
        <Box className="flex flex-col gap-4">
          <Text size="xs" c="dimmed" data-testid="story-preset-field-readout">
            Active bounds: {activeKeys() || "none"}
          </Text>
          <Box>
            <Text size="xs" fw={700} c="secondary">Market value fields (VALUE_FIELDS)</Text>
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
          </Box>
          <Box>
            <Text size="xs" fw={700} c="secondary">Value-scan fields (VALUE_SCAN_FIELDS)</Text>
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
          </Box>
        </Box>
      </ChartStoryFrame>
    );
  });

/** Some bounds preset across both field definitions. */
export const MixedBounds: Story = {
  name: "Populated · some bounds preset",
  render: () =>
    fieldsStory({ pePctMax: 0.35, roeMin: 12, max_pe: 20 }, "Preset number fields · manual bounds"),
};

/** Every field off: the Any placeholder is the bound. */
export const AllOff: Story = {
  name: "Empty · every bound off (Any)",
  render: () => fieldsStory({}, "Preset number fields · all off"),
};
