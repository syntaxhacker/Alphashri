import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { AuthContext } from "@/components/auth/AuthProvider";
import type { AdminPatternTimeframe, LLMStats, Week52RangeAdminStatus } from "@/types/admin";

/**
 * Visible labelled section painted into the canvas. StoryFrame's DemoPanel /
 * Specimen no longer paint their title/label, so sections here always paint
 * their heading + note above the specimen at a deliberate page width.
 */
export function Section(props: {
  label: string;
  note?: string;
  width?: number;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      style={{
        width: props.width != null ? `min(${props.width}px, 100%)` : "100%",
        "max-width": "100%",
        "min-width": 0,
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface)",
        padding: "12px",
        "box-sizing": "border-box",
        "overflow-x": "auto",
      }}
    >
      <Stack gap="sm">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="primary">{props.label}</Text>
          {props.note ? (
            <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{props.note}</Text>
          ) : null}
        </Stack>
        {props.children}
      </Stack>
    </Box>
  );
}

/** Dark provider frame at a deliberate specimen width (replay-fixtures precedent). */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 880}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
          "overflow-x": "auto",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

export type StubFetchWithAuth = (url: string, options?: RequestInit) => Promise<Response>;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A fetch that never settles, holding a panel in its initial loading state. */
export function neverResolvingFetch(): Promise<Response> {
  return new Promise<Response>(() => {});
}

/**
 * Supplies the AuthContext the admin panels read via useAuth(), with the same
 * fetchWithAuth boundary their unit tests mock in AuthProvider. No network is
 * reachable through this stub: every response comes from the story fixture.
 * @/ui is never mocked.
 */
export function StubAuth(props: {
  fetchWithAuth: StubFetchWithAuth;
  children: JSX.Element;
}): JSX.Element {
  return (
    <AuthContext.Provider
      value={{
        user: null,
        isAuthenticated: false,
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

const WEEK52_DATABASE = {
  db_row_count: 2466,
  coverage_pct: 100,
  expected_universe: 2466,
  db_latest_updated_at: "2026-01-01T10:00:00Z",
};

/** makeStatus() shape from Admin52wRangePanel.test.tsx, plus its release_sync block. */
export const WEEK52_COMPLETED: Week52RangeAdminStatus = {
  job: {
    status: "completed",
    total: 100,
    processed: 100,
    ok: 90,
    failed: 0,
    skipped: 10,
    progress_pct: 100,
    elapsed_sec: 12,
    finished_at: "2026-01-01T10:00:00Z",
    message: "done",
  },
  database: WEEK52_DATABASE,
  fetched_at: "2026-01-01T10:00:00Z",
  run_hint: "python scripts/run_52w.py",
  release_sync: {
    last_synced_at: "2026-12-02T09:00:00.000Z",
    status: "applied",
    levels_as_of: "2026-12-02",
    levels_symbols: 2466,
    week52_dates: ["2026-12-02"],
    agri_dates: ["2026-12-02"],
    errors: [],
  },
};

export const WEEK52_RUNNING: Week52RangeAdminStatus = {
  ...WEEK52_COMPLETED,
  job: {
    status: "running",
    total: 100,
    processed: 40,
    ok: 30,
    failed: 2,
    skipped: 8,
    progress_pct: 40,
    last_symbol: "INFY",
    message: "Refreshing LevelBook rows",
  },
};

export const WEEK52_FAILED: Week52RangeAdminStatus = {
  ...WEEK52_COMPLETED,
  job: {
    status: "failed",
    total: 100,
    processed: 40,
    ok: 30,
    failed: 10,
    skipped: 60,
    elapsed_sec: 3,
    finished_at: "2026-01-01T10:00:00Z",
    error: "upstream levels request timed out",
  },
};

/** Empty aggregate verbatim from LLMStatsPanel.test.tsx. */
export const LLM_EMPTY: LLMStats = {
  aggregate: {
    total_runs: 0,
    total_tokens: 0,
    total_cost_usd: 0,
    avg_response_time_ms: 0,
    models_used: [],
  },
  recent_runs: [],
};

export const LLM_LOADED: LLMStats = {
  aggregate: {
    total_runs: 1284,
    total_tokens: 842310,
    total_cost_usd: 12.4831,
    avg_response_time_ms: 1840,
    models_used: [
      { model: "openai/gpt-5-mini", count: 1102 },
      { model: "anthropic/claude-haiku", count: 182 },
    ],
  },
  recent_runs: [
    {
      id: 3,
      url: "https://example.com/markets/reliance-results-q2",
      model: "openai/gpt-5-mini",
      input_tokens: 1240,
      output_tokens: 310,
      cost_usd: 0.0124,
      response_time_ms: 1620,
      status: "success",
      created_at: "2026-12-02T09:15:00.000Z",
    },
    {
      id: 2,
      url: "https://example.com/markets/nifty-closing-bell",
      model: "anthropic/claude-haiku",
      input_tokens: 980,
      output_tokens: 240,
      cost_usd: 0.0098,
      response_time_ms: 2210,
      status: "success",
      created_at: "2026-12-02T09:12:00.000Z",
    },
    {
      id: 1,
      url: "https://example.com/markets/-a-very-long-headline-that-will-be-truncated-in-the-table-cell",
      model: "openai/gpt-5-mini",
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      response_time_ms: 0,
      status: "error",
      created_at: "2026-12-02T09:10:00.000Z",
    },
  ],
};

/** BUILTIN_FIXTURES + CUSTOM_ROW verbatim from AdminPatternTimeframesPanel.test.tsx. */
function timeframe(overrides: Partial<AdminPatternTimeframe> = {}): AdminPatternTimeframe {
  return {
    id: "1m",
    label: "1m",
    minutes: 1,
    native: true,
    source_tf: null,
    max_lookback_days: 30,
    min_bars: 60,
    enabled: true,
    sort_order: 0,
    custom: false,
    ...overrides,
  };
}

export const TIMEFRAMES: AdminPatternTimeframe[] = [
  timeframe({ id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, enabled: true, sort_order: 0 }),
  timeframe({ id: "3m", label: "3m", minutes: 3, native: false, source_tf: "1m", enabled: false, sort_order: 1 }),
  timeframe({ id: "2h", label: "2h", minutes: 120, native: false, source_tf: "1h", enabled: false, sort_order: 2 }),
  timeframe({ id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, enabled: true, sort_order: 3 }),
  timeframe({
    id: "45m",
    label: "45m",
    minutes: 45,
    native: false,
    source_tf: "15m",
    enabled: true,
    sort_order: 4,
    custom: true,
  }),
];
