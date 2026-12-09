import type { Meta, StoryObj } from "@storybook/html-vite";
import { AdminPatternTimeframesPanel } from "@/pages/admin/AdminPatternTimeframesPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import {
  StubAuth,
  TIMEFRAMES,
  jsonResponse,
  neverResolvingFetch,
  type StubFetchWithAuth,
} from "./fixtures";

const meta: Meta = {
  title: "App/Admin/AdminPatternTimeframesPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pattern-timeframe settings table from src/pages/admin/AdminPatternTimeframesPanel.tsx. It takes " +
          "no props: api/adminPatternTimeframes is called with useAuth().fetchWithAuth on mount (GET " +
          "/api/admin/pattern-timeframes) and for toggle/reorder/add/delete. The unit tests mock " +
          "fetchAdminPatternTimeframes et al. at that boundary, so these stories supply StubAuth with a " +
          "fixture fetchWithAuth that also answers PATCH/PUT/POST/DELETE from the same rows — toggles, " +
          "reorder and add/delete therefore move real panel state in the specimen. No network; @/ui is " +
          "never mocked. Fixtures are verbatim from AdminPatternTimeframesPanel.test.tsx.",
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
          <AdminPatternTimeframesPanel />
        </StubAuth>
      </DemoPanel>
    </DemoStack>
  ));
}

/** Answers the timeframe routes the way api/adminPatternTimeframes expects. */
const timeframeFetch: StubFetchWithAuth = async (url, options) => {
  const path = String(url);
  const method = options?.method ?? "GET";
  if (method === "PATCH") {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    const body = JSON.parse(String(options?.body ?? "{}")) as { enabled?: boolean };
    const row = TIMEFRAMES.find((tf) => tf.id === id);
    return jsonResponse({ timeframe: { ...(row ?? TIMEFRAMES[0]), enabled: body.enabled ?? row?.enabled } });
  }
  if (method === "PUT") {
    const body = JSON.parse(String(options?.body ?? "{}")) as { ids?: string[] };
    const timeframes = (body.ids ?? []).map((id, index) => ({
      ...(TIMEFRAMES.find((tf) => tf.id === id) ?? TIMEFRAMES[0]),
      sort_order: index,
    }));
    return jsonResponse({ timeframes });
  }
  if (method === "POST") {
    const body = JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>;
    return jsonResponse({
      timeframe: {
        id: body.id,
        label: body.label,
        minutes: body.minutes,
        native: body.source_tf == null,
        source_tf: (body.source_tf as string | undefined) ?? null,
        max_lookback_days: 30,
        min_bars: 60,
        enabled: true,
        sort_order: TIMEFRAMES.length,
        custom: true,
      },
    });
  }
  if (method === "DELETE") return jsonResponse({ deleted: path.split("/").pop() ?? "" });
  return jsonResponse({ timeframes: TIMEFRAMES });
};

export const Loaded: Story = {
  name: "Loaded · 3 enabled / 5 total",
  parameters: {
    docs: {
      description: {
        story:
          "Built-ins plus the custom 45m row (the only one with a delete action): 3m/2h are resampled " +
          "and off by default, every toggle, move button and the add row are live against the stub.",
      },
    },
  },
  render: () => panelWith(timeframeFetch, "Pattern timeframes · loaded", "story-admin-tf-loaded-frame"),
};

export const Empty: Story = {
  name: "Empty",
  render: () =>
    panelWith(
      async () => jsonResponse({ timeframes: [] }),
      "Pattern timeframes · empty",
      "story-admin-tf-empty-frame",
    ),
};

export const Loading: Story = {
  name: "Loading",
  parameters: {
    docs: {
      description: {
        story: "The list fetch never settles, holding the Loading pattern timeframes… loader.",
      },
    },
  },
  render: () => panelWith(neverResolvingFetch, "Pattern timeframes · loading", "story-admin-tf-loading-frame"),
};

export const LoadError: Story = {
  name: "Error · load fails",
  render: () =>
    panelWith(
      async () => jsonResponse({ detail: "admin unavailable" }, 503),
      "Pattern timeframes · error",
      "story-admin-tf-error-frame",
    ),
};
