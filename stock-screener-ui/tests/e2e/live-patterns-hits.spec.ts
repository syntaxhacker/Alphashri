/**
 * Live pattern hits in the UI (deterministic, fully mocked).
 *
 * The Live Intraday scope is the client-side pseudo-universe
 * `LIVE_UNIVERSE = "live"` from `src/state/chartPatterns.ts`: it has no backend
 * registry entry and nothing to scan, its hits arrive through the ordinary
 * `/api/chart-patterns/results/stream?universe=live` SSE feed (the live loop
 * persists detections under the `live` job universe and re-emits the same hit
 * on every TF close). This spec opens the page with the requested filters,
 * switches to the live pill, and feeds that stream three synthetic hits:
 *
 *   - fresh long  (bullish, 0 bars ago)  -> paints a card
 *   - fresh short (bearish, 1 bar ago)   -> paints a card
 *   - stale copy  (same symbol/TF/pattern as the fresh long, 40 bars ago,
 *                  higher confidence)   -> dropped by the history=1 selection
 *                  (`lastNHitsPerTimeframe` -> `selectLastN` keeps the newest
 *                  hit per symbol/timeframe), so it can never paint over it.
 *
 * The first live stream completes empty so the "Waiting for live hits"
 * placeholder is observed, then Refresh delivers the hits and the placeholder
 * must disappear. No `waitForTimeout` - web-first assertions only.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks } from "../mocks/apiResponses";
import { setupMarketSnapshotMocks } from "../mocks/marketSnapshotMock";
import { apiRoute, json } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import type { PatternHitDTO, TFSpec } from "../../src/types/chartPatterns";

const DATA_THROUGH = "2026-12-23";
const SHOT_PATH =
  process.env.LIVE_PATTERNS_SHOT ?? "/tmp/opencode/live-patterns-hits-lane34-1600.png";

const TIMEFRAMES: { timeframes: TFSpec[] } = {
  timeframes: [
    { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, max_lookback_days: 30, min_bars: 60 },
    { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
    { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
    { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  ],
};

const UNIVERSES = {
  universes: [
    { id: "nse_fo", label: "NSE F&O", count: 180 },
    { id: "nifty50", label: "NIFTY 50", count: 50 },
  ],
  default: "nifty50",
};

const CATALOG = {
  families: [{ id: "continuation", label: "Continuation" }],
  patterns: [
    {
      pattern_id: "bull_flag",
      name: "Bull Flag",
      family: "continuation",
      direction: "bullish",
      description: "Pole + consolidation.",
    },
    {
      pattern_id: "bear_flag",
      name: "Bear Flag",
      family: "continuation",
      direction: "bearish",
      description: "Inverse pole + consolidation.",
    },
  ],
};

const SUMMARY = {
  scanned: 180,
  patterns: 2,
  in_view: 2,
  confirmed: 2,
  bullish: 1,
  bearish: 1,
  data_through: DATA_THROUGH,
  // Fresh stamp: maybeAutoScan must not replace the mocked feed with a scan.
  last_scan_at: new Date().toISOString(),
};

const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

function makeHit(
  overrides: Partial<PatternHitDTO> &
    Pick<PatternHitDTO, "id" | "symbol" | "pattern_id" | "direction" | "bars_ago" | "end_date">,
): PatternHitDTO {
  return {
    name: `${overrides.symbol} Ltd.`,
    timeframe: "1m",
    pattern_name: overrides.pattern_id === "bear_flag" ? "Bear Flag" : "Bull Flag",
    family: "continuation",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: minutesAgo(30),
    start_price: 100,
    end_price: 104,
    breakout_level: 105,
    target: 112,
    stop: 98,
    rr: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    last_close: 104,
    day_change_pct: 1.2,
    ...overrides,
  } as PatternHitDTO;
}

/** A stored nse_fo row so the pre-live page is not empty (no auto-scan). */
const SEED_HIT = makeHit({
  id: 8001,
  symbol: "SEED1",
  pattern_id: "bull_flag",
  direction: "bullish",
  bars_ago: 0,
  end_date: minutesAgo(1),
});

const FRESH_LONG = makeHit({
  id: 9101,
  symbol: "ALPHA",
  pattern_id: "bull_flag",
  direction: "bullish",
  bars_ago: 0,
  end_date: minutesAgo(1),
  confidence: 80,
  notes: "fresh long",
});

const FRESH_SHORT = makeHit({
  id: 9102,
  symbol: "BETA",
  pattern_id: "bear_flag",
  direction: "bearish",
  bars_ago: 1,
  end_date: minutesAgo(2),
  confidence: 75,
  notes: "fresh short",
});

/**
 * Older re-detection of ALPHA's bull flag. It carries the HIGHEST confidence,
 * so it sorts first in the feed - only the newest-per-symbol/timeframe
 * selection can drop it.
 */
const STALE_COPY = makeHit({
  ...FRESH_LONG,
  id: 9001,
  start_date: daysAgo(6),
  end_date: daysAgo(5),
  bars_ago: 40,
  confidence: 95,
  notes: "stale re-detection",
});

function sseBody(hits: PatternHitDTO[]): string {
  return [
    `event: meta\ndata: ${JSON.stringify({ total: hits.length, summary: SUMMARY, data_through: DATA_THROUGH })}\n\n`,
    ...hits.map((hit) => `event: item\ndata: ${JSON.stringify(hit)}\n\n`),
    "event: done\ndata: {}\n\n",
  ].join("");
}

interface BackendMock {
  /** Flip the live stream from empty (placeholder) to the three synthetic hits. */
  deliverLiveHits: () => void;
}

/**
 * 200s for the app-wide bootstrap calls a logged-in shell fires outside the
 * patterns page. They are unrelated to this spec's subject but an unmocked
 * one hits the real backend with the fake token and logs a console 401.
 */
async function mockQuietGlobals(page: Page): Promise<void> {
  await page.route(apiRoute("auth/refresh"), (route) =>
    route.fulfill(
      json({
        access_token: "test_access_token_12345",
        refresh_token: "test_refresh_token_12345",
        token_type: "bearer",
        expires_in: 86400,
      }),
    ),
  );
  await page.route(apiRoute("notifications/surge"), (route) =>
    route.fulfill(json({ total: 0, today_count: 0, offset: 0, limit: 10, events: [] })),
  );
  await page.route(apiRoute("notifications/events"), (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill(json({ events: [], unread_count: 0, next_cursor: null }));
  });
  await page.route(apiRoute("notifications/unread-count"), (route) =>
    route.fulfill(json({ unread: 0, today_count: 0 })),
  );
  await page.route(apiRoute("notifications/prefs"), (route) =>
    route.fulfill(json({ types: {}, cooldown_scale: 1, telegram_chat_ref: null })),
  );
  await page.route(apiRoute("notifications/stream"), (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  // The market hub preloads its snapshot + SSE. A connected frame keeps the
  // stream a clean 200 (the hub reconnects on close, but never errors).
  await setupMarketSnapshotMocks(page, { rows: [] });
  await page.route(apiRoute("market/snapshot/stream"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `event: connected\ndata: ${JSON.stringify({ version: "e2e", sequence: 1 })}\n\n`,
    }),
  );
}

async function mockPatternsBackend(page: Page): Promise<BackendMock> {
  let livePhase: "waiting" | "hits" = "waiting";
  const hitsFor = (url: URL): PatternHitDTO[] => {
    if (url.searchParams.get("universe") !== "live") return [SEED_HIT];
    return livePhase === "waiting" ? [] : [STALE_COPY, FRESH_LONG, FRESH_SHORT];
  };

  // Broad backstop first; specific handlers below win (last registered wins).
  await page.route(apiRoute("chart-patterns"), (route) => route.fulfill(json({})));
  await page.route(apiRoute("chart-patterns/timeframes"), (route) => route.fulfill(json(TIMEFRAMES)));
  await page.route(apiRoute("chart-patterns/universes"), (route) => route.fulfill(json(UNIVERSES)));
  await page.route(apiRoute("chart-patterns/patterns"), (route) => route.fulfill(json(CATALOG)));
  await page.route(apiRoute("chart-patterns/summary"), (route) => route.fulfill(json(SUMMARY)));
  await page.route(apiRoute("chart-patterns/matrix"), (route) =>
    route.fulfill(json({ universe: "nifty50", timeframes: ["1m"], data_through: DATA_THROUGH, rows: [] })),
  );
  await page.route(apiRoute("chart-patterns/market-status"), (route) =>
    route.fulfill(json({ open: true, holiday: false, now_ist: new Date().toISOString(), reason: "" })),
  );
  await page.route(apiRoute("chart-patterns/live/status"), (route) =>
    route.fulfill(
      json({
        enabled: true,
        last_poll_at: new Date().toISOString(),
        last_poll_duration_s: 0.4,
        seeded_symbols: 180,
        total_symbols: 180,
        appended_last: 0,
        detections_last: 3,
        detections_per_min: 3,
        gaps_total: 0,
        stale_total: 0,
        executor_fallback_total: 0,
        pool_workers: 2,
        updated_at: new Date().toISOString(),
      }),
    ),
  );
  await page.route(apiRoute("chart-patterns/jobs"), (route) =>
    route.fulfill(json({ jobs: [] })),
  );

  // The live-hits SSE (and its plain-GET twin) for the live pseudo-universe.
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    const hits = hitsFor(url);
    if (url.pathname.endsWith("/stream")) {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(hits) });
      return;
    }
    await route.fulfill(
      json({ items: hits, total: hits.length, summary: SUMMARY, data_through: DATA_THROUGH }),
    );
  });

  return {
    deliverLiveHits: () => {
      livePhase = "hits";
    },
  };
}

test("live pattern hits appear in the live pane and stale re-detections are dropped", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const consoleErrors = collectConsoleErrors(page);
  await setupApiMocks(page);
  await mockQuietGlobals(page);
  const backend = await mockPatternsBackend(page);

  // Login through the real form with the shared QA credentials.
  await page.goto("/");
  await expect(page.getByTestId("login-form")).toBeVisible();
  await page.getByTestId("login-email-input").fill("qa@test.com");
  await page.getByTestId("login-password-input").fill("qa123");
  await page.getByTestId("login-submit-btn").click();
  await expect(page.getByTestId("app-shell")).toBeVisible();

  await page.goto("/patterns?universe=nse_fo&avgvol=150&tf=1m%2C5m&view=grid");
  await expect(page.getByTestId("patterns-page")).toBeVisible();
  // URL hydration adopted the nse_fo scope (1m primary, grid view) and painted.
  await expect(page.getByTestId("patterns-card-SEED1-bull_flag")).toBeVisible();

  // Enter the live pseudo-universe: its first stream completes empty, so the
  // waiting placeholder is the honest state (not a loading skeleton).
  await page.getByTestId("patterns-universe-live").click();
  await expect(page.getByTestId("patterns-live-note")).toBeVisible();
  await expect(page.getByTestId("patterns-empty")).toContainText("Waiting for live hits");

  // Next live stream carries the three synthetic hits.
  backend.deliverLiveHits();
  await page.getByTestId("patterns-empty").getByRole("button", { name: "Refresh" }).click();

  // Fresh long + fresh short paint.
  await expect(page.getByTestId("patterns-card-ALPHA-bull_flag")).toBeVisible();
  await expect(page.getByTestId("patterns-card-BETA-bear_flag")).toBeVisible();
  await expect(page.getByTestId("patterns-card-direction-ALPHA")).toContainText("Bullish");
  await expect(page.getByTestId("patterns-card-direction-BETA")).toContainText("Bearish");

  // Badges at this head: per-card freshness dot + the live-loop status badge.
  await expect(page.getByTestId("patterns-card-freshness-ALPHA")).toHaveAttribute(
    "data-freshness",
    "fresh",
  );
  await expect(page.getByTestId("patterns-card-freshness-BETA")).toHaveAttribute(
    "data-freshness",
    "fresh",
  );
  await expect(page.getByTestId("patterns-live-status")).toContainText("seeded 180/180");

  // Stale copy dropped: exactly one ALPHA card, carrying the FRESH hit's age -
  // the 40-bar-old re-detection never paints over it.
  await expect(page.getByTestId("patterns-card-ALPHA-bull_flag")).toHaveCount(1);
  await expect(page.getByTestId("patterns-card-age-ALPHA")).toHaveText("just formed");
  await expect(page.getByText("formed 40 bars ago")).toHaveCount(0);

  // Placeholder is gone while hits exist.
  await expect(page.getByText("Waiting for live hits")).toHaveCount(0);

  mkdirSync(dirname(SHOT_PATH), { recursive: true });
  await page.screenshot({ path: SHOT_PATH });

  expect(consoleErrors).toEqual([]);
});
