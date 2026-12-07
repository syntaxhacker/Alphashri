import type { Meta, StoryObj } from "@storybook/html-vite";
import { Admin52wRangePanel } from "@/pages/admin/Admin52wRangePanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import {
  StubAuth,
  WEEK52_COMPLETED,
  WEEK52_FAILED,
  WEEK52_RUNNING,
  jsonResponse,
  neverResolvingFetch,
  type StubFetchWithAuth,
} from "./fixtures";

const meta: Meta = {
  title: "App/Admin/Admin52wRangePanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "LevelBook 52W refresh panel from src/pages/admin/Admin52wRangePanel.tsx. It takes no props: " +
          "useAuth().fetchWithAuth polls GET /api/admin/levels/status every 5s, and the run/release-sync/" +
          "clear buttons POST or DELETE their admin routes. The unit tests mock exactly that AuthProvider " +
          "boundary, so these stories supply StubAuth with a fixture fetchWithAuth (see ./fixtures.tsx) — " +
          "no network, and @/ui is never mocked. Panel-internal actions answer with empty ok payloads; the " +
          "status fixture is simply re-served on the next poll. NewsQueuePanel has no such test harness and " +
          "is excluded — see Admin Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function panelWith(fetchWithAuth: StubFetchWithAuth, title: string, testId: string) {
  return solidStory(() => (
    <DemoStack width={880}>
      <DemoPanel title={title} testId={testId}>
        <StubAuth fetchWithAuth={fetchWithAuth}>
          <Admin52wRangePanel />
        </StubAuth>
      </DemoPanel>
    </DemoStack>
  ));
}

const statusFetch = (status: unknown): StubFetchWithAuth => async (url) =>
  String(url).includes("/api/admin/levels/status") ? jsonResponse(status) : jsonResponse({});

export const LoadedCompleted: Story = {
  name: "Loaded · completed + release sync",
  parameters: {
    docs: {
      description: {
        story:
          "2,466 DB rows at 100% coverage, the completed-job success alert, the latest DB update footer, " +
          "and the Applied release-sync block (LevelBook 2,466 symbols, 52W/agri 2026-12-02).",
      },
    },
  },
  render: () => panelWith(statusFetch(WEEK52_COMPLETED), "LevelBook refresh · completed", "story-admin-52w-loaded-frame"),
};

export const Running: Story = {
  name: "Running · progress, actions disabled",
  parameters: {
    docs: {
      description: {
        story:
          "The running job shows the 40% progress panel (40/100, last INFY) and disables the refresh/" +
          "clear actions until it finishes.",
      },
    },
  },
  render: () => panelWith(statusFetch(WEEK52_RUNNING), "LevelBook refresh · running", "story-admin-52w-running-frame"),
};

export const FailedJob: Story = {
  name: "Loaded · failed job",
  render: () => panelWith(statusFetch(WEEK52_FAILED), "LevelBook refresh · failed", "story-admin-52w-failed-frame"),
};

export const Loading: Story = {
  name: "Loading",
  parameters: {
    docs: {
      description: {
        story:
          "The status fetch never settles, holding the initial Loading LevelBook refresh status… loader.",
      },
    },
  },
  render: () => panelWith(neverResolvingFetch, "LevelBook refresh · loading", "story-admin-52w-loading-frame"),
};

export const ErrorFetch: Story = {
  name: "Error · status fetch fails",
  parameters: {
    docs: {
      description: {
        story:
          "A 401 {detail} from the status route surfaces the Auth failed alert above the dashed stats.",
      },
    },
  },
  render: () =>
    panelWith(
      async () => jsonResponse({ detail: "Auth failed" }, 401),
      "LevelBook refresh · error",
      "story-admin-52w-error-frame",
    ),
};
