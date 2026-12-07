import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import type { ValueFilters as ValueFilterState } from "@/api/valueScan";
import { ValueDetailDrawer } from "@/components/value/ValueDetailDrawer";
import { ValueFilters } from "@/components/value/ValueFilters";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_VALUE_FILTERS, STORY_VALUE_ROWS, STORY_VALUE_SECTORS } from "./fixtures";

const meta: Meta = {
  title: "App/Value/Filters & Drawer",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "ValueFilters toolbar (signal-wired, so gates/sort/limit update it; 'More filters' opens its modal) and ValueDetailDrawer for a flagged row vs a distorted-P/E, flag-less row. Drawer specimens stay open — onClose is a no-op in the story, so close/Escape/backdrop dismissal is not exercised. No fetch in either surface.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const FiltersToolbar: Story = {
  name: "Filters toolbar · wired",
  render: () =>
    solidStory(() => {
      const [filters, setFilters] = createSignal<ValueFilterState>(STORY_VALUE_FILTERS);
      return (
        <Frame>
          <Stack gap="xs">
            <ValueFilters
              filters={filters()}
              onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
              sectorOptions={STORY_VALUE_SECTORS}
            />
            <Text size="xs" c="dimmed">{`max_pe=${String(filters().max_pe ?? "—")} · above_200dma=${String(filters().above_200dma ?? false)} · sectors=${(filters().sectors ?? []).join(",") || "—"}`}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const DetailDrawerFlagged: Story = {
  name: "Detail drawer · flagged row",
  render: () =>
    solidStory(() => (
      <ValueDetailDrawer row={STORY_VALUE_ROWS[0]} onClose={() => undefined} />
    )),
};

export const DetailDrawerNoFlagsDistorted: Story = {
  name: "Detail drawer · no flags, distorted P/E",
  render: () =>
    solidStory(() => (
      <ValueDetailDrawer row={STORY_VALUE_ROWS[2]} onClose={() => undefined} />
    )),
};

export const DetailDrawerClosedIsEmptyFrame: Story = {
  name: "Detail drawer · closed (null row)",
  parameters: {
    docs: {
      description: {
        story: "With row=null the Modal is closed, so only the story frame text is visible — this specimen documents the closed state rather than a blank canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="xs">
          <Text size="xs" c="dimmed">Closed drawer — ValuePanel opens it on row click.</Text>
          <ValueDetailDrawer row={null} onClose={() => undefined} />
        </Stack>
      </Frame>
    )),
};
