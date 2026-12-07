import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, Show } from "solid-js";
import { Text } from "@/ui";
import { SectionManagerModal } from "@/components/market/SectionManagerModal";
import { DEFAULT_SECTIONS } from "@/state/sections/presets";
import type { SectionDefinition } from "@/state/sections/types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fixtureConfig = () => ({ v: 1, sections: DEFAULT_SECTIONS });

const envelope = (config: unknown) => ({
  scope: "user.sections",
  version: 1,
  saved: true,
  updated_at: "2026-11-20T15:30:00Z",
  config,
});

/**
 * The modal reads/writes through the singleton saved-config store
 * (`useSectionsConfig`), whose unit tests mock the hook itself. The story
 * intercepts only `/api/user-configs/user.sections` at the network boundary:
 * GET always serves DEFAULT_SECTIONS and PUT/DELETE echo back, so edits made
 * in the story never leave the page and never persist across a remount.
 */
function stubSectionsConfigFetch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/user-configs/")) return original(input, init);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PUT") {
      try {
        const body = JSON.parse(String(init?.body ?? "{}")) as { config?: unknown };
        return Promise.resolve(jsonResponse(envelope(body.config ?? fixtureConfig())));
      } catch {
        return Promise.resolve(jsonResponse(envelope(fixtureConfig())));
      }
    }
    return Promise.resolve(jsonResponse(envelope(fixtureConfig())));
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Components/SectionManagerModal",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Signal Sections manager from src/components/market/SectionManagerModal.tsx: saved-section list, " +
          "concept/side editors, condition rows with number/field/concept value sources, the usage summary, " +
          "JSON export/import and pin/delete with confirmation. It hydrates from the saved-config store, so " +
          "this story stubs only the user-configs endpoint with DEFAULT_SECTIONS — writes are echoed to the " +
          "stub and never persist. Preview lands on the readout below.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const sectionManagerStory = () => {
  const restore = stubSectionsConfigFetch();
  return solidStory(() => {
    onCleanup(restore);
    const [opened, setOpened] = createSignal(true);
    const [previewed, setPreviewed] = createSignal<string | null>(null);
    return (
      <DemoStack width={880}>
        <DemoPanel
          title="Signal Sections manager"
          detail={SNAPSHOT_LABEL}
          meta="stubbed /api/user-configs/user.sections · DEFAULT_SECTIONS fixture"
          testId="story-section-manager-frame"
        >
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
        </DemoPanel>
      </DemoStack>
    );
  });
};

export const Playground: Story = {
  render: () => sectionManagerStory(),
};
