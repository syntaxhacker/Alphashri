import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup, type JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import AdminPage from "@/pages/AdminPage";
import { AuthContext, type User } from "@/components/auth/AuthProvider";
import type { NewsAnalysisQueueStatusResponse } from "@/types/admin";
import { solidStory } from "@/stories/solidStory";
import { DemoStack } from "../app/StoryFrame";
import {
  LLM_LOADED,
  TIMEFRAMES,
  WEEK52_COMPLETED,
  jsonResponse,
  neverResolvingFetch,
  type StubFetchWithAuth,
} from "./fixtures";

/**
 * Page-level Auth boundary. ./fixtures StubAuth hardcodes `user: null`
 * (right for the panel stories, which never read the user), so AdminPage —
 * which gates on `auth.user?.is_admin` — needs the same context shape with a
 * configurable user. Payloads are the frozen fixtures from ./fixtures (copied
 * from the panel tests) plus a type-shaped NewsQueue payload: NewsQueuePanel
 * has no unit test, so its shape follows NewsAnalysisQueueStatusResponse in
 * @/types/admin.
 */
function PageAuth(props: {
  user: User | null;
  fetchWithAuth: StubFetchWithAuth;
  children: JSX.Element;
}): JSX.Element {
  return (
    <AuthContext.Provider
      value={{
        user: props.user,
        isAuthenticated: props.user != null,
        loading: false,
        error: null,
        retryAfterMs: null,
        login: async () => ({ success: false, error: "story stub" }),
        register: async () => ({ success: false, error: "story stub" }),
        logout: async () => undefined,
        getAccessToken: () => null,
        fetchWithAuth: props.fetchWithAuth,
        clearError: () => undefined,
      }}
    >
      {props.children}
    </AuthContext.Provider>
  );
}

const ADMIN_USER: User = {
  id: 1,
  email: "admin@test.com",
  display_name: "QA Admin",
  initial_capital: 100000,
  created_at: "2026-01-01T00:00:00.000Z",
  is_admin: true,
};

/** Non-admin from AdminPage.test.tsx, completed to the full User shape. */
const USER: User = {
  id: 2,
  email: "user@test.com",
  display_name: "QA User",
  initial_capital: 100000,
  created_at: "2026-01-01T00:00:00.000Z",
  is_admin: false,
};

const NEWS_QUEUE_LOADED: NewsAnalysisQueueStatusResponse = {
  queue: { pending: 3, processing: 1, done: 120, failed: 2, total: 126 },
  needs_analysis: { broken_summary: 1, null_analysis: 2 },
  recent_failures: [
    {
      queue_id: 11,
      article_id: 7,
      headline: "Reliance Q2 results wrap",
      error: "summary provider timed out",
      updated_at: "2026-12-02T09:10:00.000Z",
    },
  ],
};

/**
 * One fetchWithAuth answering every route the five AdminPage tabs mount, so
 * tab switching stays live in the specimen: LLM stats (default tab), LevelBook
 * status/run/release-sync/cache, News Queue status/actions, and pattern
 * timeframes (loaded rows from ./fixtures; toggle/reorder/add/delete answered
 * from the same rows, as in AdminPatternTimeframesPanel.stories.tsx).
 */
const adminFetch: StubFetchWithAuth = async (url, options) => {
  const path = String(url);
  const method = options?.method ?? "GET";
  if (path.includes("/api/admin/llm-stats/reset")) return jsonResponse({});
  if (path.includes("/api/admin/llm-stats")) return jsonResponse(LLM_LOADED);
  if (path.includes("/api/admin/levels/status")) return jsonResponse(WEEK52_COMPLETED);
  if (path.includes("/api/admin/levels/run")) return jsonResponse({});
  if (path.includes("/api/admin/release-sync")) return jsonResponse({});
  if (path.includes("/api/admin/levels/cache")) return jsonResponse({});
  if (path.includes("/api/admin/news-queue/status")) return jsonResponse(NEWS_QUEUE_LOADED);
  if (path.includes("/api/admin/news-queue/")) {
    return jsonResponse({ message: "1 article queued for analysis" });
  }
  if (path.includes("/api/admin/pattern-timeframes")) {
    if (method === "PATCH") {
      const id = decodeURIComponent(path.split("/").pop() ?? "");
      const body = JSON.parse(String(options?.body ?? "{}")) as { enabled?: boolean };
      const row = TIMEFRAMES.find((tf) => tf.id === id);
      return jsonResponse({
        timeframe: { ...(row ?? TIMEFRAMES[0]), enabled: body.enabled ?? row?.enabled },
      });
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
  }
  return jsonResponse({});
};

/**
 * PatternImageManager (the fifth tab) does not read AuthContext: api/patternImages
 * calls fetchWithAuth from @/state/auth, which ends at global fetch. Scope a
 * window.fetch stub to that one GET (ThemeBoard/BacktestHistory precedent) and
 * delegate everything else; restored on cleanup.
 */
function stubPatternImagesFetch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/chart-patterns/images")) {
      return Promise.resolve(jsonResponse({ images: {} }));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Admin/AdminPage",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Page-level admin console (src/pages/AdminPage.tsx): useAuth().user?.is_admin gates the " +
          "tabbed console (LLM stats, LevelBook refresh, News Queue, Pattern timeframes, Pattern " +
          "images); non-admins get the Access denied view with a link home. AdminPage.test.tsx " +
          "mocks useAuth and all five child panels; these stories instead supply the real " +
          "AuthContext boundary with a configurable user (PageAuth above — ./fixtures StubAuth " +
          "hardcodes user: null) answering every tab's routes from the frozen panel fixtures, so " +
          "the page, its chrome and tab switching are the real composition. Pattern images answer " +
          "through a scoped window.fetch stub because that tab fetches via @/state/auth. " +
          "Panel-internal states remain in their own stories under App/Admin/*.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function adminPageStory(user: User, fetchWithAuth: StubFetchWithAuth, label: string, note: string) {
  const restore = stubPatternImagesFetch();
  return solidStory(() => {
    onCleanup(restore);
    return (
      <UIProvider>
        <DemoStack width={1180}>
          <Stack gap="sm">
            <Stack gap="xs">
              <Text size="xs" fw={700} tt="uppercase" c="primary">{label}</Text>
              <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{note}</Text>
            </Stack>
            <Box
              data-testid="story-admin-page-frame"
              style={{
                height: "760px",
                "min-height": 0,
                "min-width": 0,
                border: "1px solid var(--color-fin-border)",
                "border-radius": "4px",
                "background-color": "var(--color-fin-surface)",
                overflow: "hidden",
              }}
            >
              <PageAuth user={user} fetchWithAuth={fetchWithAuth}>
                <AdminPage />
              </PageAuth>
            </Box>
          </Stack>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const AdminLoaded: Story = {
  name: "Admin · LLM stats tab (default), tabs live",
  parameters: {
    docs: {
      story:
        "Admin user (AdminPage.test.tsx fixture): the Admin toolbar with all five tabs, defaulting " +
        "to LLM stats loaded (1,284 runs). Switching tabs mounts LevelBook refresh (completed + " +
        "release sync), News Queue (3 pending / 126 total, one recent failure), Pattern timeframes " +
        "(TIMEFRAMES rows) and Pattern images (empty catalog) against the same stubs.",
    },
  },
  render: () =>
    adminPageStory(
      ADMIN_USER,
      adminFetch,
      "Admin page · LLM stats tab (default)",
      "Real AdminPage at 1180×760 · AuthContext boundary stubbed · all five tabs live against frozen fixtures",
    ),
};

export const DeniedNonAdmin: Story = {
  name: "Denied · non-admin",
  parameters: {
    docs: {
      story:
        "Non-admin user (is_admin: false, from AdminPage.test.tsx): Access denied — admin only, " +
        "no tabs or panel controls, with the Back to dashboard link.",
    },
  },
  render: () =>
    adminPageStory(USER, adminFetch, "Admin page · denied (non-admin)", "is_admin: false · Access denied view, no tabs"),
};

export const AdminLoading: Story = {
  name: "Admin · loading (stats pending)",
  parameters: {
    docs: {
      story:
        "Admin user with a fetchWithAuth that never settles: the page chrome and tabs render while " +
        "the default LLM tab holds its Loading LLM stats… state.",
    },
  },
  render: () =>
    adminPageStory(
      ADMIN_USER,
      neverResolvingFetch,
      "Admin page · loading",
      "fetchWithAuth never settles · chrome + tabs render, LLM tab holds its loader",
    ),
};
