import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, Show } from "solid-js";
import { Text } from "@/ui";
import { SectionManagerModal } from "@/components/market/SectionManagerModal";
import { DEFAULT_SECTIONS } from "@/state/sections/presets";
import type { SectionDefinition } from "@/state/sections/types";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, jsonResponse, stubFetchPath } from "../charts/chartStoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

type Scenario = "populated" | "empty";

/**
 * The modal reads/writes through the singleton saved-config store
 * (`useSectionsConfig`), whose unit tests mock the hook itself. The story
 * intercepts only `/api/user-configs/user.sections` at the network boundary:
 * GET serves the scenario fixture and PUT/DELETE echo back, so edits made
 * in the story never leave the page and never persist across a remount.
 * The stub is installed per story render (story-mode navigation disposes
 * the Solid root, which releases the singleton store for re-hydration).
 */
function stubSectionsConfigFetch(scenario: Scenario): () => void {
  const fixtureConfig = () =>
    scenario === "empty" ? { v: 1, sections: [] } : { v: 1, sections: DEFAULT_SECTIONS };
  const envelope = (config: unknown) => ({
    scope: "user.sections",
    version: 1,
    saved: true,
    updated_at: "2026-11-20T15:30:00Z",
    config,
  });
  return stubFetchPath("/api/user-configs/user.sections", (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    void url;
    if (method === "PUT") {
      try {
        const body = JSON.parse(String(init?.body ?? "{}")) as { config?: unknown };
        return jsonResponse(envelope(body.config ?? fixtureConfig()));
      } catch {
        return jsonResponse(envelope(fixtureConfig()));
      }
    }
    return jsonResponse(envelope(fixtureConfig()));
  });
}

const meta: Meta = {
  title: "App/Market/SectionManagerModal",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Signal Sections manager from src/components/market/SectionManagerModal.tsx: saved-section list, " +
          "concept/side editors, condition rows with number/field/concept value sources, the usage summary, " +
          "JSON export/import and pin/delete with confirmation. It hydrates from the saved-config store, so " +
          "this story stubs only the user.sections endpoint — writes are echoed to the stub and never persist. " +
          "A failed or pending hydrate falls back to the default sections in the store, so there is no distinct " +
          "loading/error paint to show; the honest extra state is an empty saved config. Preview lands on the " +
          "readout below.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const sectionManagerStory = (scenario: Scenario, title: string) => {
  const restore = stubSectionsConfigFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [opened, setOpened] = createSignal(true);
    const [previewed, setPreviewed] = createSignal<string | null>(null);
    return (
      <ChartStoryFrame width={1200} title={title} detail={`${SNAPSHOT_LABEL} · stubbed /api/user-configs/user.sections`}>
        <Show when={!opened()}>
          <Text size="xs" c="dimmed">Manager closed — remount the story to reopen it.</Text>
        </Show>
        <Show when={previewed()}>
          <Text size="xs" c="dimmed">Preview requested: {previewed()}</Text>
        </Show>
        <SectionManagerModal
          opened={opened()}
          onClose={() => setOpened(false)}
          onPreview={(section: SectionDefinition) => setPreviewed(section.name)}
        />
      </ChartStoryFrame>
    );
  });
};

/** Hydrated from the DEFAULT_SECTIONS fixture: list, editor and usage summary. */
export const Populated: Story = {
  name: "Populated · default sections",
  render: () => sectionManagerStory("populated", "Signal Sections manager"),
};

/** Saved config resolves with zero sections: the manager opens with no sections to edit. */
export const EmptySections: Story = {
  name: "Empty · no saved sections",
  render: () => sectionManagerStory("empty", "Signal Sections manager · empty"),
};
