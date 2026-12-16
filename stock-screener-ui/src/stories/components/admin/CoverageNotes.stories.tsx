import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./fixtures";

const meta: Meta = {
  title: "App/Admin/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the admin story lane under src/stories/components/admin. The tested panels " +
          "take no props and fetch on mount, so their stories supply the AuthContext boundary their unit " +
          "tests mock (StubAuth in ./fixtures.tsx) with frozen payloads copied from those tests — no network, " +
          "@ui never mocked. NewsQueuePanel has no standalone harness and is covered composed inside AdminPage.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "Admin52wRangePanel — storied",
    "no props; useAuth().fetchWithAuth polls GET /api/admin/levels/status every 5s (usePolling) and POSTs /api/admin/levels/run + /api/admin/release-sync and DELETEs /api/admin/levels/cache. Its test mocks AuthProvider (mockFetchWithAuth) and stubs @/ui via solidTestStubs; the story reuses only the AuthProvider boundary via StubAuth (fixtures from makeStatus in the test) — completed, running, failed-job, loading and error stories in Admin52wRangePanel.stories.tsx.",
  ],
  [
    "AdminPatternTimeframesPanel — storied",
    "no props; onMount calls api/adminPatternTimeframes (GET /api/admin/pattern-timeframes) via useAuth().fetchWithAuth, plus PATCH enabled, PUT order, POST add and DELETE remove. Its test mocks that api module and AuthProvider; the story answers the same routes through StubAuth.fetchWithAuth from the test's TIMEFRAMES fixtures, so toggles/reorder/add/delete move real state — loaded, empty, loading and load-error stories in AdminPatternTimeframesPanel.stories.tsx.",
  ],
  [
    "LLMStatsPanel — storied",
    "no props; onMount calls useAuth().fetchWithAuth(GET /api/admin/llm-stats), Clear logs POSTs /api/admin/llm-stats/reset behind window.confirm. Its test mocks AuthProvider (plus compact/table stubs, not reused here); the story reuses only the AuthProvider boundary via StubAuth — loaded, empty (verbatim zeroed aggregate), loading and error stories in LLMStatsPanel.stories.tsx.",
  ],
  [
    "AdminPage — storied (page composition)",
    "the tabbed console itself is storied in AdminPage.stories.tsx: a configurable-user AuthContext (PageAuth) answers every tab's routes from the same frozen fixtures, and Pattern images (which fetch via @/state/auth → global fetch) answer through a scoped window.fetch stub. Loaded (LLM default, tabs live), denied-non-admin and loading stories.",
  ],
  [
    "NewsQueuePanel (src/pages/admin/NewsQueuePanel.tsx) — indirect",
    "excluded as a standalone story: no props and no dedicated test/fixture harness to reuse — src/pages/AdminPage.test.tsx mocks the whole panel module. Exact coupling: useAuth().fetchWithAuth polls GET /api/admin/news-queue/status every 5s (usePolling) and POSTs /api/admin/news-queue/enqueue|process for its actions; all state is internal signals with no exported presentational child. It IS composed live inside AdminPage's News Queue tab story (3 pending / 126 total, one recent failure) against the same StubAuth boundary — switch tabs in the AdminPage loaded story to see it.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Why NewsQueuePanel has no standalone story (it is composed inside AdminPage) and how the three tested panels are staged through the AuthContext boundary their unit tests mock. Each surface is its own labelled section at the lane's 980px reading width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Admin coverage · exclusions" note="Why the unstaged panel is absent — and where it is composed instead">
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
