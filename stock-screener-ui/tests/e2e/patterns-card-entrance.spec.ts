/**
 * Card entrance animation regression (Playwright, fully mocked data).
 *
 * The bug (fixed in 0c38f25de): selecting a card set `animate=true` on its mini
 * chart, whose ECharts option memo then returned undefined and whose effect
 * called `chart.clear()` - the pattern ink (boundaries, guides, pivots) was
 * wiped while the Anime.js candle/MA overlay animated, so the user's pattern
 * view vanished under the entrance.
 *
 * This spec opens the Patterns grid, selects a card, and samples the DOM every
 * frame for ~2s:
 *   - the mini-chart container stays present, visible and opaque;
 *   - its ECharts canvases never stay blank (a sustained run of zero-ink
 *     frames fails; the pre-fix build is blank for the whole window);
 *   - the entrance overlay really ran (intermediate opacities) and ends at
 *     opacity 1 with the MA draw-in finished.
 * It then repeats under `prefers-reduced-motion: reduce`, where the final state
 * must be there immediately (no Anime.js timeline at all).
 */
import { mkdirSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks } from "../mocks/apiResponses";
import { setupMarketSnapshotMocks } from "../mocks/marketSnapshotMock";
import { apiRoute, json } from "../mocks/routeHelper";
import type { ChartCandle, PatternHitDTO, TFSpec } from "../../src/types/chartPatterns";

const SHOT_DIR = "/tmp/opencode";

const TIMEFRAMES: { timeframes: TFSpec[] } = {
  timeframes: [
    { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, max_lookback_days: 30, min_bars: 60 },
    { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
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
  ],
};

const SUMMARY = {
  scanned: 180,
  patterns: 2,
  in_view: 2,
  confirmed: 2,
  bullish: 1,
  bearish: 0,
  data_through: "2026-12-23",
  // Fresh stamp: maybeAutoScan must not replace the mocked feed with a scan.
  last_scan_at: new Date().toISOString(),
};

/** 60 bars = the mini chart's draw cap, enough for MA20 and MA50 paths. */
const CANDLES: ChartCandle[] = Array.from({ length: 60 }, (_, index) => {
  const open = 100 + Math.sin(index / 5) * 4 + index * 0.05;
  const close = open + Math.cos(index / 4) * 1.5;
  return {
    t: new Date(Date.UTC(2026, 11, 23, 9, 15 + index)).toISOString(),
    o: open,
    h: Math.max(open, close) + 1,
    l: Math.min(open, close) - 1,
    c: close,
    v: 1000 + index,
  };
});

const NOW = Date.now();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function makeHit(
  overrides: Partial<PatternHitDTO> & Pick<PatternHitDTO, "id" | "symbol" | "pattern_id">,
): PatternHitDTO {
  return {
    name: `${overrides.symbol} Ltd.`,
    timeframe: "1m",
    pattern_name: "Bull Flag",
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: minutesAgo(90),
    end_date: minutesAgo(10),
    start_price: 100,
    end_price: 104,
    breakout_level: 105,
    target: 112,
    stop: 98,
    rr: 2,
    bars_ago: 0,
    volume_confirmed: true,
    trendlines: [
      [
        { t: minutesAgo(90), price: 99 },
        { t: minutesAgo(10), price: 103 },
      ],
      [
        { t: minutesAgo(90), price: 105 },
        { t: minutesAgo(10), price: 104 },
      ],
    ],
    notes: "",
    candles: CANDLES,
    last_close: 104,
    day_change_pct: 1.2,
    ...overrides,
  } as PatternHitDTO;
}

const ALPHA = makeHit({ id: 9201, symbol: "ALPHA", pattern_id: "bull_flag", confidence: 80 });
const BETA = makeHit({ id: 9202, symbol: "BETA", pattern_id: "bull_flag", confidence: 70 });

const CHART_PAYLOAD = {
  symbol: "ALPHA",
  timeframe: "1m",
  candles: CANDLES,
  overlays: [],
  indicators: null,
  sr_zones: [],
  as_of: null,
  detection_as_of: null,
  market_open: true,
};

function sseBody(hits: PatternHitDTO[]): string {
  return [
    `event: meta\ndata: ${JSON.stringify({ total: hits.length, summary: SUMMARY, data_through: SUMMARY.data_through })}\n\n`,
    ...hits.map((hit) => `event: item\ndata: ${JSON.stringify(hit)}\n\n`),
    "event: done\ndata: {}\n\n",
  ].join("");
}

/**
 * 200s for the app-wide bootstrap calls a logged-in shell fires outside the
 * patterns page (same set the live-patterns spec mocks).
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
  await setupMarketSnapshotMocks(page, { rows: [] });
  await page.route(apiRoute("market/snapshot/stream"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `event: connected\ndata: ${JSON.stringify({ version: "e2e", sequence: 1 })}\n\n`,
    }),
  );
}

async function mockPatternsBackend(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns"), (route) => route.fulfill(json({})));
  await page.route(apiRoute("chart-patterns/timeframes"), (route) => route.fulfill(json(TIMEFRAMES)));
  await page.route(apiRoute("chart-patterns/universes"), (route) => route.fulfill(json(UNIVERSES)));
  await page.route(apiRoute("chart-patterns/patterns"), (route) => route.fulfill(json(CATALOG)));
  await page.route(apiRoute("chart-patterns/summary"), (route) => route.fulfill(json(SUMMARY)));
  await page.route(apiRoute("chart-patterns/matrix"), (route) =>
    route.fulfill(json({ universe: "nifty50", timeframes: ["1m"], data_through: SUMMARY.data_through, rows: [] })),
  );
  await page.route(apiRoute("chart-patterns/market-status"), (route) =>
    route.fulfill(json({ open: true, holiday: false, now_ist: new Date().toISOString(), reason: "" })),
  );
  await page.route(apiRoute("chart-patterns/live/status"), (route) =>
    route.fulfill(json({ enabled: true, seeded_symbols: 180, total_symbols: 180, updated_at: new Date().toISOString() })),
  );
  await page.route(apiRoute("chart-patterns/jobs"), (route) => route.fulfill(json({ jobs: [] })));

  // The results feed (SSE + plain twin): two cards, both with candles so the
  // selected card's animated overlay exists.
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    const url = new URL(route.request().url());
    const hits = [ALPHA, BETA];
    if (url.pathname.endsWith("/stream")) {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(hits) });
      return;
    }
    await route.fulfill(
      json({ items: hits, total: hits.length, summary: SUMMARY, data_through: SUMMARY.data_through }),
    );
  });

  // The dock a selected card opens: hit detail, symbol chart, symbol detail.
  await page.route(apiRoute("chart-patterns/hit/[0-9]+"), (route) => route.fulfill(json(ALPHA)));
  await page.route(apiRoute("chart-patterns/symbol/*/chart"), (route) =>
    route.fulfill(json(CHART_PAYLOAD)),
  );
  await page.route(apiRoute("chart-patterns/symbol/*"), (route) =>
    route.fulfill(
      json({
        symbol: "ALPHA",
        name: "ALPHA Ltd.",
        last_close: 104,
        day_change_pct: 1.2,
        history_bars: CANDLES.length,
        timeframes: [{ timeframe: "1m", count: 1 }],
        counts: { confirmed: 1, forming: 0 },
        patterns: [ALPHA],
      }),
    ),
  );
}

interface FrameSample {
  container: boolean;
  visible: boolean;
  containerOpacity: number;
  /** Non-transparent canvas pixels across the mini chart's layers. */
  ink: number;
  overlay: boolean;
  bodyMin: number;
  wickMin: number;
  maDashOffset: number;
}

/** Sample the card's mini chart once per animation frame for `durationMs`. */
async function sampleFrames(
  page: Page,
  testId: string,
  durationMs: number,
): Promise<FrameSample[]> {
  return page.evaluate(
    async ({ testId, durationMs }) => {
      const chartEl = () =>
        document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      const minOpacity = (root: Element | null, selector: string): number => {
        const nodes = root ? Array.from(root.querySelectorAll(selector)) : [];
        if (nodes.length === 0) return 1;
        return Math.min(...nodes.map((node) => Number(getComputedStyle(node).opacity)));
      };
      const ink = (root: HTMLElement | null): number => {
        let total = 0;
        for (const canvas of root ? Array.from(root.querySelectorAll("canvas")) : []) {
          const ctx = canvas.getContext("2d");
          if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] !== 0) total += 1;
          }
        }
        return total;
      };
      const samples: FrameSample[] = [];
      const start = performance.now();
      while (performance.now() - start < durationMs) {
        const el = chartEl();
        const wrapper = el?.parentElement ?? null;
        const overlay = wrapper?.querySelector<SVGElement>("svg[data-testid^='patterns-mini-chart-ma-']") ?? null;
        const box = el?.getBoundingClientRect();
        const maLines = overlay ? Array.from(overlay.querySelectorAll<SVGPathElement>("[data-ma-line]")) : [];
        samples.push({
          container: el !== null,
          visible: !!box && box.width > 0 && box.height > 0,
          containerOpacity: el ? Number(getComputedStyle(el).opacity) : 0,
          ink: ink(el),
          overlay: overlay !== null,
          bodyMin: minOpacity(overlay, "[data-candle-body]"),
          wickMin: minOpacity(overlay, "[data-candle-wick]"),
          maDashOffset: maLines.reduce(
            (max, path) =>
              Math.max(max, Math.abs(Number.parseFloat(getComputedStyle(path).strokeDashoffset) || 0)),
            0,
          ),
        });
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return samples;
    },
    { testId, durationMs },
  );
}

/** Longest run of consecutive samples matching `predicate`. */
function longestRun(samples: FrameSample[], predicate: (sample: FrameSample) => boolean): number {
  let best = 0;
  let current = 0;
  for (const sample of samples) {
    current = predicate(sample) ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return best;
}

async function openPatternsGrid(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupApiMocks(page);
  await mockQuietGlobals(page);
  await mockPatternsBackend(page);

  await page.goto("/");
  await expect(page.getByTestId("login-form")).toBeVisible();
  await page.getByTestId("login-email-input").fill("qa@test.com");
  await page.getByTestId("login-password-input").fill("qa123");
  await page.getByTestId("login-submit-btn").click();
  await expect(page.getByTestId("app-shell")).toBeVisible();

  await page.goto("/patterns?universe=nifty50&tf=1m&view=grid");
  await expect(page.getByTestId("patterns-page")).toBeVisible();
  await expect(page.getByTestId("patterns-card-ALPHA-bull_flag")).toBeVisible();
  // Wait for the ECharts ink before selecting: the probe measures the
  // transition from painted to (pre-fix) wiped.
  await expect
    .poll(async () => (await sampleFrames(page, "patterns-mini-chart-ALPHA-bull_flag", 80)).at(-1)?.ink ?? 0)
    .toBeGreaterThan(0);
}

test("selecting a card keeps the pattern painted under the entrance animation", async ({
  page,
}) => {
  await openPatternsGrid(page);
  await page.getByTestId("patterns-card-open-ALPHA-bull_flag").click();

  // The animated overlay only exists for the selected card; its appearance is
  // the start signal for the entrance.
  await expect(page.getByTestId("patterns-mini-chart-ma-ALPHA-bull_flag")).toBeVisible();
  const samples = await sampleFrames(page, "patterns-mini-chart-ALPHA-bull_flag", 2000);
  const final = samples[samples.length - 1];

  // The chart container never disappears or goes transparent.
  expect(samples.every((sample) => sample.container && sample.visible)).toBe(true);
  expect(samples.every((sample) => sample.containerOpacity === 1)).toBe(true);
  // The ECharts pattern is never wiped for a sustained stretch. A handful of
  // frames can be blank mid-resize; the pre-fix build is blank for the whole
  // window because the option memo returns undefined while animating.
  expect(longestRun(samples, (sample) => sample.ink === 0)).toBeLessThan(10);
  expect(final.ink).toBeGreaterThan(0);
  // The entrance really ran: the overlay animated from a partial opacity...
  expect(samples.some((sample) => sample.bodyMin < 1)).toBe(true);
  // ...and ended fully visible with the MA draw-in over.
  expect(final.overlay).toBe(true);
  expect(final.bodyMin).toBe(1);
  expect(final.wickMin).toBe(1);
  expect(final.maDashOffset).toBe(0);

  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/patterns-card-entrance.png` });
});

test("prefers-reduced-motion: the pattern is visible immediately, no entrance", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openPatternsGrid(page);
  await page.getByTestId("patterns-card-open-ALPHA-bull_flag").click();
  await expect(page.getByTestId("patterns-mini-chart-ma-ALPHA-bull_flag")).toBeVisible();
  expect(
    await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
  ).toBe(true);

  // No timeline: every sampled frame is already the final state.
  const samples = await sampleFrames(page, "patterns-mini-chart-ALPHA-bull_flag", 600);
  expect(samples.every((sample) => sample.container && sample.visible)).toBe(true);
  expect(samples.every((sample) => sample.ink > 0)).toBe(true);
  expect(samples.every((sample) => sample.bodyMin === 1)).toBe(true);
  expect(samples.every((sample) => sample.wickMin === 1)).toBe(true);
  expect(samples.every((sample) => sample.maDashOffset === 0)).toBe(true);
});
