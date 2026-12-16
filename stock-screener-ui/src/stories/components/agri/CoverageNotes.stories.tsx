import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "App/Agri/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the agri story lane under src/stories/components/agri. The presentational grids " +
          "render from frozen fixtures in ./fixtures.ts (copied from the component tests); the page is " +
          "storied through a scoped window.fetch stub over the same frozen payloads its test uses. Nothing " +
          "calls a production endpoint.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "AgriFluctuationMatrix — storied",
    "pure props (rows/loading/error/onRetry/onSelect/selected) — loaded with gaps and tiers, selected-interactive, loading+empty and error stories in AgriFluctuationMatrix.stories.tsx.",
  ],
  [
    "AgriGroupOverview — storied",
    "pure props (groups/loading/error/onRetry/onSelect/selected) — loaded (Tier A / dashed / thin Tier C), selected-interactive, loading+empty and error-with-data stories in AgriGroupOverview.stories.tsx.",
  ],
  [
    "AgriSparkGrid — storied",
    "pure required props (rows/selected/onSelect) — loaded-selected, interactive (click/Enter/Space) and empty stories in AgriSparkGrid.stories.tsx. No loading/error props exist, so none are invented.",
  ],
  [
    "AgriPage (src/pages/agri/AgriPage.tsx) — storied (page composition)",
    "the /agri route surface is storied in AgriPage.stories.tsx: MemoryRouter + scoped window.fetch stub answering only /api/agri/filters|sources|prices with the AgriPage.test.tsx payloads verbatim (the test's vi.mock boundary, translated to the network boundary per the ThemeBoard/BacktestHistory precedent), real EChart drawing. Loaded overview, wheat deep-link hydration and prices-error-with-retry stories.",
  ],
  [
    "AgriContainer (src/pages/agri/AgriContainer.tsx) — indirect",
    "six-line route entry that renders <AgriPage /> with no props of its own, so storying it would be storying AgriPage with identical router/fetch/EChart coupling. Covered by mounting AgriPage directly in AgriPage.stories.tsx.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Current coverage for the agri lane: the three presentational grids from frozen fixtures, the page itself through a scoped fetch stub, and the passthrough container covered indirectly. Each surface is its own labelled section.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Agri coverage · grouped" note="Presentational grids + page composition; container covered indirectly">
            <Stack gap="md">
              <For each={NOTES}>
                {([surface, reason]) => (
                  <Stack gap="xs">
                    <Text size="sm" fw={700}>{surface}</Text>
                    <Text size="sm" c="dimmed" style={{ "line-height": 1.6 }}>{reason}</Text>
                  </Stack>
                )}
              </For>
            </Stack>
          </Section>
        </Stack>
      </Frame>
    )),
};
