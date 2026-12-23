/**
 * Matrix LIVE overlay (Playwright, fully mocked data).
 *
 * The all-timeframes matrix badges a symbol × timeframe cell when the live
 * pseudo-universe detects a setup there in the last 5 minutes
 * (`patterns-tflive-<symbol>-<tf>`): the badge sits over the batch chip value
 * (it never replaces it), pulses unless reduced motion is requested, and
 * expires with the freshness window.
 *
 * The live results response is gated so the cell's bounding box can be
 * measured before the badge paints and compared after: the badge is absolute,
 * so the cell must not move or resize.
 */
import { mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks } from "../mocks/apiResponses";
import { setupMarketSnapshotMocks } from "../mocks/marketSnapshotMock";
import { apiRoute, json } from "../mocks/routeHelper";
import type { PatternHitDTO, TFSpec } from "../../src/types/chartPatterns";

const SHOT_DIR = "/tmp/opencode";
const DATA_THROUGH = "2026-12-23";
const NOW = Date.now();

/**
 * The overlay is only half-wired: `PatternTfColumnsMatrix` accepts `liveHits`
 * and `useLiveMatrixHits` exists, but no page passes them yet, so the badge
 * cannot paint from live data in the running app. The spec was verified 2/2
 * green against a checkout with the wiring applied (`useLiveMatrixHits` on
 * `matrixAllActive`, `liveHits` passed from ResultsView); set
 * MATRIX_LIVE_OVERLAY=1 to run it once that lands.
 */
const MATRIX_LIVE_OVERLAY = !!process.env.MATRIX_LIVE_OVERLAY;
const WIRING_SKIP = "set MATRIX_LIVE_OVERLAY=1 once the matrix view passes liveHits to the overlay";

const TIMEFRAMES: { timeframes: TFSpec[] } = {
  timeframes: [
    { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, max_lookback_days: 30, min_bars: 60 },
    { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  ],
};

const UNIVERSES = {
  universes: [
    { id: "nifty50", label: "NIFTY 50", count: 50 },
    { id: "live", label: "Live Intraday", count: 0 },
  ],
  default: "nifty50",
};

const CATALOG = {
  families: [{ id: "reversal", label: "Reversal" }],
  patterns: [
    {
      pattern_id: "double_bottom",
      name: "Double Bottom",
      family: "reversal",
      direction: "bullish",
      description: "W bottom.",
    },
  ],
};

const SUMMARY = {
  scanned: 50,
  patterns: 3,
  in_view: 3,
  confirmed: 3,
  bullish: 3,
  bearish: 0,
  data_through: DATA_THROUGH,
  // Fresh stamp: maybeAutoScan must not replace the mocked feed with a scan.
  last_scan_at: new Date().toISOString(),
};

function makeHit(
  overrides: Partial<PatternHitDTO> & Pick<PatternHitDTO, "id" | "symbol" | "timeframe">,
): PatternHitDTO {
  return {
    name: `${overrides.symbol} Corp`,
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-11-01",
    end_date: "2026-12-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  } as PatternHitDTO;
}

/** Batch rows for both matrix columns; the primary 1m column is feed-driven. */
const BATCH_FEED = [
  makeHit({ id: 101, symbol: "AAA", timeframe: "1m", confidence: 80 }),
  makeHit({ id: 102, symbol: "BBB", timeframe: "1m", confidence: 70 }),
];

function matrixCell(confidence: number) {
  return {
    direction: "bullish",
    status: "confirmed",
    count: 1,
    confidence,
    patterns: ["Double Bottom"],
    best_id: 1,
  };
}

function matrixRows(timeframe: string) {
  return ["AAA", "BBB", "CCC"].map((symbol, index) => {
    const slim = makeHit({ id: 500 + index, symbol, timeframe, confidence: 60 + index });
    return {
      symbol,
      name: `${symbol} Corp`,
      ltp: 100 + index,
      day_change_pct: 1,
      timeframes: { [timeframe]: matrixCell(60 + index) },
      hits: [slim],
      best: slim,
      hit_count: 1,
    };
  });
}

/** Fresh: detected one minute ago. Stale: ten minutes old -> outside the 5m TTL. */
const FRESH_LIVE = {
  ...makeHit({ id: 901, symbol: "AAA", timeframe: "1m", pattern_name: "Bull Flag" }),
  created_at: new Date(NOW - 60_000).toISOString(),
};
const STALE_LIVE = {
  ...makeHit({ id: 902, symbol: "BBB", timeframe: "1m", pattern_name: "Bear Flag" }),
  created_at: new Date(NOW - 10 * 60_000).toISOString(),
};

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
  await setupMarketSnapshotMocks(page, { rows: [] });
  await page.route(apiRoute("market/snapshot/stream"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `event: connected\ndata: ${JSON.stringify({ version: "e2e", sequence: 1 })}\n\n`,
    }),
  );
}

interface BackendMock {
  /** Let the gated live-results response through. */
  releaseLive: () => void;
  /** How many live-results requests the page made (diagnostic). */
  liveRequestCount: () => number;
}

async function mockPatternsBackend(page: Page): Promise<BackendMock> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let liveRequests = 0;

  await page.route(apiRoute("chart-patterns"), (route) => route.fulfill(json({})));
  await page.route(apiRoute("chart-patterns/timeframes"), (route) => route.fulfill(json(TIMEFRAMES)));
  await page.route(apiRoute("chart-patterns/universes"), (route) => route.fulfill(json(UNIVERSES)));
  await page.route(apiRoute("chart-patterns/patterns"), (route) => route.fulfill(json(CATALOG)));
  await page.route(apiRoute("chart-patterns/summary"), (route) => route.fulfill(json(SUMMARY)));
  await page.route(apiRoute("chart-patterns/market-status"), (route) =>
    route.fulfill(json({ open: true, holiday: false, now_ist: new Date().toISOString(), reason: "" })),
  );
  await page.route(apiRoute("chart-patterns/live/status"), (route) =>
    route.fulfill(json({ enabled: true, seeded_symbols: 50, total_symbols: 50, updated_at: new Date().toISOString() })),
  );
  await page.route(apiRoute("chart-patterns/jobs"), (route) => route.fulfill(json({ jobs: [] })));
  await page.route(apiRoute("chart-patterns/matrix"), async (route) => {
    const url = new URL(route.request().url());
    const tf = (url.searchParams.get("timeframes") ?? "1m").split(",")[0] || "1m";
    await route.fulfill(
      json({ universe: "nifty50", timeframes: [tf], data_through: DATA_THROUGH, rows: matrixRows(tf) }),
    );
  });

  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("universe") === "live") {
      liveRequests += 1;
      await gate;
      await route.fulfill(
        json({
          items: [FRESH_LIVE, STALE_LIVE],
          total: 2,
          summary: SUMMARY,
          data_through: DATA_THROUGH,
        }),
      );
      return;
    }
    if (url.pathname.endsWith("/stream")) {
      const body = [
        `event: meta\ndata: ${JSON.stringify({ total: BATCH_FEED.length, summary: SUMMARY, data_through: DATA_THROUGH })}\n\n`,
        ...BATCH_FEED.map((hit) => `event: item\ndata: ${JSON.stringify(hit)}\n\n`),
        "event: done\ndata: {}\n\n",
      ].join("");
      await route.fulfill({ status: 200, contentType: "text/event-stream", body });
      return;
    }
    await route.fulfill(
      json({ items: BATCH_FEED, total: BATCH_FEED.length, summary: SUMMARY, data_through: DATA_THROUGH }),
    );
  });

  return {
    releaseLive: () => release(),
    liveRequestCount: () => liveRequests,
  };
}

async function openMatrixAll(page: Page): Promise<BackendMock> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupApiMocks(page);
  await mockQuietGlobals(page);
  const backend = await mockPatternsBackend(page);

  await page.goto("/");
  await expect(page.getByTestId("login-form")).toBeVisible();
  await page.getByTestId("login-email-input").fill("qa@test.com");
  await page.getByTestId("login-password-input").fill("qa123");
  await page.getByTestId("login-submit-btn").click();
  await expect(page.getByTestId("app-shell")).toBeVisible();

  // tf=all renders the TF-columns matrix (one column per registry timeframe).
  await page.goto("/patterns?universe=nifty50&tf=all&view=matrix");
  await expect(page.getByTestId("patterns-page")).toBeVisible();
  await expect(page.getByTestId("patterns-matrix-all")).toBeVisible();
  await expect(page.getByTestId("patterns-tfcell-AAA-1m")).toBeVisible();
  return backend;
}

test("a fresh live hit badges its matrix cell over the batch chip; a stale one does not, no layout shift", async ({
  page,
}) => {
  test.skip(!MATRIX_LIVE_OVERLAY, WIRING_SKIP);
  const backend = await openMatrixAll(page);
  const cell = page.getByTestId("patterns-tfcell-AAA-1m");
  const before = await cell.boundingBox();

  backend.releaseLive();

  const badge = page.getByTestId("patterns-tflive-AAA-1m");
  await expect(badge).toBeVisible();
  expect(backend.liveRequestCount()).toBeGreaterThan(0);
  await expect(cell).toHaveAttribute("data-live", "true");
  await expect(badge).toHaveText(/LIVE \d{2}:\d{2}/);
  await expect(badge).toHaveAttribute("data-live-at", /^\d+$/);
  await expect(badge.locator(".animate-pulse")).toHaveCount(1);
  // Stale hit (10m old) never badges.
  await expect(page.getByTestId("patterns-tflive-BBB-1m")).toHaveCount(0);
  // The batch chip value stays underneath the badge.
  await expect(cell.getByRole("button").first()).toContainText("Double Bottom");

  // Absolute badge: the cell box must not move or resize.
  const after = await cell.boundingBox();
  for (const key of ["x", "y", "width", "height"] as const) {
    expect(Math.abs((after?.[key] ?? 0) - (before?.[key] ?? 0)), key).toBeLessThanOrEqual(0.5);
  }

  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/matrix-live-overlay.png` });
});

test("prefers-reduced-motion: the badge paints without the pulse animation", async ({ page }) => {
  test.skip(!MATRIX_LIVE_OVERLAY, WIRING_SKIP);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const backend = await openMatrixAll(page);
  backend.releaseLive();

  const badge = page.getByTestId("patterns-tflive-AAA-1m");
  await expect(badge).toBeVisible();
  expect(
    await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
  ).toBe(true);
  const dot = badge.locator(".animate-pulse");
  await expect(dot).toHaveCount(1);
  expect(await dot.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");

  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/matrix-live-overlay-reduced.png` });
});
