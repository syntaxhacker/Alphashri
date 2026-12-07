import type { Meta, StoryObj } from "@storybook/html-vite";
import { LLMStatsPanel } from "@/pages/admin/LLMStatsPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import {
  LLM_EMPTY,
  LLM_LOADED,
  StubAuth,
  jsonResponse,
  neverResolvingFetch,
  type StubFetchWithAuth,
} from "./fixtures";

const meta: Meta = {
  title: "App/Admin/LLMStatsPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "LLM usage panel from src/pages/admin/LLMStatsPanel.tsx. It takes no props: onMount it calls " +
          "useAuth().fetchWithAuth(GET /api/admin/llm-stats), and Clear logs POSTs /api/admin/llm-stats/reset " +
          "behind a window.confirm. The unit test mocks exactly that AuthProvider boundary, so these stories " +
          "supply StubAuth with a fixture fetchWithAuth — no network, and @/ui is never mocked. The empty " +
          "fixture is verbatim from LLMStatsPanel.test.tsx; the loaded rows follow the LLMStats type.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function panelWith(fetchWithAuth: StubFetchWithAuth, title: string, testId: string) {
  return solidStory(() => (
    <DemoStack width={1024}>
      <DemoPanel title={title} testId={testId}>
        <StubAuth fetchWithAuth={fetchWithAuth}>
          <LLMStatsPanel />
        </StubAuth>
      </DemoPanel>
    </DemoStack>
  ));
}

const statsFetch = (stats: unknown): StubFetchWithAuth => async (url) =>
  String(url).includes("/reset") ? jsonResponse({}) : jsonResponse(stats);

export const Loaded: Story = {
  name: "Loaded · runs and models",
  parameters: {
    docs: {
      description: {
        story:
          "Aggregate stats (1,284 runs, 842,310 tokens), both model badges, and three recent runs " +
          "including a zero-token error row and an over-long URL that truncates in its cell.",
      },
    },
  },
  render: () => panelWith(statsFetch(LLM_LOADED), "LLM stats · loaded", "story-admin-llm-loaded-frame"),
};

export const Empty: Story = {
  name: "Empty · no runs",
  parameters: {
    docs: {
      description: {
        story:
          "The zeroed aggregate from the unit test: dashes where the panel has no value, no models " +
          "panel, and a single No recent runs empty message inside the table.",
      },
    },
  },
  render: () => panelWith(statsFetch(LLM_EMPTY), "LLM stats · empty", "story-admin-llm-empty-frame"),
};

export const Loading: Story = {
  name: "Loading",
  parameters: {
    docs: {
      description: {
        story: "The stats fetch never settles, holding the Loading LLM stats… loader.",
      },
    },
  },
  render: () => panelWith(neverResolvingFetch, "LLM stats · loading", "story-admin-llm-loading-frame"),
};

export const ErrorFetch: Story = {
  name: "Error · stats fetch fails",
  render: () =>
    panelWith(
      async () => jsonResponse({ detail: "llm stats down" }, 500),
      "LLM stats · error",
      "story-admin-llm-error-frame",
    ),
};
