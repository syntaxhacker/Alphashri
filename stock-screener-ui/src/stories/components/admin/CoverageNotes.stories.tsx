import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Admin/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the admin story lane under src/stories/components/admin. The three tested panels " +
          "take no props and fetch on mount, so their stories supply the AuthContext boundary their unit " +
          "tests mock (StubAuth in ./fixtures.tsx) with frozen payloads copied from those tests — no network, " +
          "@ui never mocked. NewsQueuePanel has no such harness and is excluded below.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "Admin52wRangePanel",
    "new: no props; useAuth().fetchWithAuth polls GET /api/admin/levels/status every 5s (usePolling) and POSTs /api/admin/levels/run + /api/admin/release-sync and DELETEs /api/admin/levels/cache. Its test mocks AuthProvider (mockFetchWithAuth) and stubs @/ui via solidTestStubs; the story reuses only the AuthProvider boundary via StubAuth (fixtures from makeStatus in the test) — completed, running, failed-job, loading and error stories in Admin52wRangePanel.stories.tsx.",
  ],
  [
    "AdminPatternTimeframesPanel",
    "new: no props; onMount calls api/adminPatternTimeframes (GET /api/admin/pattern-timeframes) via useAuth().fetchWithAuth, plus PATCH enabled, PUT order, POST add and DELETE remove. Its test mocks that api module and AuthProvider; the story answers the same routes through StubAuth.fetchWithAuth from the test's TIMEFRAMES fixtures, so toggles/reorder/add/delete move real state — loaded, empty, loading and load-error stories in AdminPatternTimeframesPanel.stories.tsx.",
  ],
  [
    "LLMStatsPanel",
    "new: no props; onMount calls useAuth().fetchWithAuth(GET /api/admin/llm-stats), Clear logs POSTs /api/admin/llm-stats/reset behind window.confirm. Its test mocks AuthProvider (plus compact/table stubs, not reused here); the story reuses only the AuthProvider boundary via StubAuth — loaded, empty (verbatim zeroed aggregate), loading and error stories in LLMStatsPanel.stories.tsx.",
  ],
  [
    "NewsQueuePanel (src/pages/admin/NewsQueuePanel.tsx)",
    "excluded: no props and no dedicated test/fixture harness to reuse — src/pages/AdminPage.test.tsx mocks the whole panel module, which establishes no fetch boundary or payload fixture for this component. Exact coupling if storied later: useAuth().fetchWithAuth polls GET /api/admin/news-queue/status every 5s (usePolling) and POSTs /api/admin/news-queue/enqueue|process for its actions; all state (queue/needs/failures/result) is internal signals with no exported presentational child to story instead. Separable children: none exported.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Admin coverage · exclusions"
          detail="Why the unstaged panel is absent"
          testId="story-admin-coverage-frame"
        >
          <div class="flex flex-col gap-2">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-admin-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </div>
        </DemoPanel>
      </DemoStack>
    )),
};
