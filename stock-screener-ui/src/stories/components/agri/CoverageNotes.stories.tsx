import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Agri/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the agri story lane under src/stories/components/agri. Every staged story renders " +
          "from frozen fixtures in ./fixtures.ts (copied from the component tests); nothing calls an API. " +
          "The page containers that own their fetch are excluded below and their presentational children " +
          "are storied instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "AgriFluctuationMatrix",
    "new: pure props (rows/loading/error/onRetry/onSelect/selected) — loaded with gaps and tiers, selected-interactive, loading, empty and error stories in AgriFluctuationMatrix.stories.tsx.",
  ],
  [
    "AgriGroupOverview",
    "new: pure props (groups/loading/error/onRetry/onSelect/selected) — loaded (Tier A / dashed / thin Tier C), selected-interactive, loading, empty and error-with-data stories in AgriGroupOverview.stories.tsx.",
  ],
  [
    "AgriSparkGrid",
    "new: pure required props (rows/selected/onSelect) — loaded-selected, interactive (click/Enter/Space) and empty stories in AgriSparkGrid.stories.tsx. No loading/error props exist, so none are invented.",
  ],
  [
    "AgriPage (src/pages/agri/AgriPage.tsx)",
    "excluded: fetch-on-mount page container, not a props surface. Coupling: useSearchParams (@solidjs/router) for commodity/group/state/district/market/range/mode/source; fetchAgriSources, fetchAgriFilters and fetchAgriPrices (@/api/agri) in onMount/createEffect with AbortControllers; useColorScheme/useMediaQuery (@/ui); EChart (@/components/common/EChart) for hero/rank/season/dispersion charts; local signals for compare set and filters. Its test harness mocks @/api/agri and EChart and wraps MemoryRouter — vi.mock is unavailable in Storybook and mocking EChart would fake the visual under review, so the harness is not clean to transplant. Separable children storied instead: AgriGroupOverview, AgriFluctuationMatrix, AgriSparkGrid.",
  ],
  [
    "AgriContainer (src/pages/agri/AgriContainer.tsx)",
    "excluded (indirect): six-line route entry that renders <AgriPage /> with no props of its own, so storying it would be storying AgriPage with identical router/fetch/EChart coupling. Its presentational children are storied above.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Agri coverage · exclusions"
          detail="Why the unstaged page surfaces are absent"
          testId="story-agri-coverage-frame"
        >
          <div class="flex flex-col gap-2">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-agri-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </div>
        </DemoPanel>
      </DemoStack>
    )),
};
