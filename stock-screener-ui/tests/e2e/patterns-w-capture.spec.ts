/**
 * Capture-only evidence for the W Pattern / Inverse W detectors in the app.
 *
 * Drives the real `/patterns` page (Vite app) with the detector's own
 * confirmed hits as API fixtures (`tests/mocks/wPatternEvidence.ts`:
 * HAL `w_pattern` (8/9-bar legs), ADANIENT `inverse_w` (7/5-bar legs),
 * real Upstox 1D candles + trendlines/pivots/key_points from the audit
 * scan, framed around the pattern so the W/M fills the chart). No app code
 * is mocked — only the HTTP layer, same arrangement as
 * `patterns-live-capture.spec.ts`.
 *
 * Captures (1600x1000 viewport-only, per `docs/SCREENSHOT_EVIDENCE.md`):
 *   - grid: both cards in the results grid (mini-charts painted)
 *   - hal-chart: HAL W Pattern docked chart (neckline/support
 *     trendlines, B1/N1/B2 key points, breakout/target/stop)
 *   - adanient-chart: ADANIENT Inverse W docked chart (T1/N1/T2)
 *
 * Run from `stock-screener-ui/`:
 *   PLAYWRIGHT_BASE_URL=http://127.0.0.1:5273 SCREENSHOT_EVIDENCE=1 \
 *     npx playwright test tests/e2e/patterns-w-capture.spec.ts --workers=1
 */
import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  mockOptionDockUnderlying,
} from "../mocks/apiResponses";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import { W_PATTERN_HITS } from "../mocks/wPatternEvidence";
import { EVIDENCE_SESSION_DATE } from "../mocks/sessionDates";
import { PATTERN_CATALOG } from "../../src/config/patternCatalog";
import { apiRoute, json } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";

const CAPTURE = process.env.SCREENSHOT_EVIDENCE === "1";
const DIR =
  process.env.PATTERNS_W_CAPTURE_DIR ?? "docs/screenshots/w-pattern";
const DATA_THROUGH = EVIDENCE_SESSION_DATE;

const TIMEFRAMES = {
  timeframes: [
    { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
    { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null, max_lookback_days: 365, min_bars: 60 },
  ],
};

const SUMMARY = {
  scanned: 100,
  patterns: W_PATTERN_HITS.length,
  in_view: W_PATTERN_HITS.length,
  confirmed: W_PATTERN_HITS.filter((h) => h.status === "confirmed").length,
  bullish: W_PATTERN_HITS.filter((h) => h.direction === "bullish").length,
  bearish: W_PATTERN_HITS.filter((h) => h.direction === "bearish").length,
  data_through: DATA_THROUGH,
  last_scan_at: new Date().toISOString(),
};

const MATRIX = {
  universe: "nifty50",
  timeframes: ["1D"],
  data_through: DATA_THROUGH,
  rows: W_PATTERN_HITS.map((hit) => ({
    symbol: hit.symbol,
    name: hit.name,
    ltp: hit.last_close,
    day_change_pct: hit.day_change_pct,
    timeframes: {
      "1D": {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_name],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
  })),
};

const STREAM_BODY = [
  `event: meta\ndata: ${JSON.stringify({ total: W_PATTERN_HITS.length, summary: SUMMARY, data_through: DATA_THROUGH })}\n\n`,
  ...W_PATTERN_HITS.map((hit) => `event: item\ndata: ${JSON.stringify(hit)}\n\n`),
  "event: done\ndata: {}\n\n",
].join("");

/** Spec-local HTTP fixtures (registered last, so they win over home mocks). */
async function setupWPatternMocks(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns/timeframes"), (route) =>
    route.fulfill(json(TIMEFRAMES)),
  );
  await page.route(apiRoute("chart-patterns/universes"), (route) =>
    route.fulfill(
      json({
        universes: [{ id: "nifty50", label: "NIFTY 50", count: 50 }],
        default: "nifty50",
      }),
    ),
  );
  await page.route(apiRoute("chart-patterns/patterns"), (route) =>
    route.fulfill(
      json({
        families: [
          { id: "reversal", label: "Reversal" },
          { id: "continuation", label: "Continuation" },
          { id: "curve_cup", label: "Curve & Cup" },
        ],
        patterns: PATTERN_CATALOG.map((p) => ({
          pattern_id: p.id,
          name: p.name,
          family: p.family,
          direction: p.id === "inverse_w" ? "bearish" : "bullish",
          description: "",
        })),
      }),
    ),
  );
  await page.route(apiRoute("chart-patterns/summary"), (route) =>
    route.fulfill(json(SUMMARY)),
  );
  await page.route(apiRoute("chart-patterns/matrix"), (route) =>
    route.fulfill(json(MATRIX)),
  );
  await page.route(apiRoute("chart-patterns/results"), async (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/stream")) {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: STREAM_BODY,
      });
      return;
    }
    await route.fulfill(
      json({
        items: W_PATTERN_HITS,
        total: W_PATTERN_HITS.length,
        summary: SUMMARY,
        data_through: DATA_THROUGH,
      }),
    );
  });
  await page.route(apiRoute("chart-patterns/jobs"), (route) =>
    route.fulfill(json({ jobs: [] })),
  );
  await page.route(apiRoute("chart-patterns/market-status"), (route) =>
    route.fulfill(json({ open: false, holiday: false })),
  );
  await page.route(apiRoute("chart-patterns/watch"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/stream")) {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
    } else {
      await route.fulfill(json({ items: [], total: 0 }));
    }
  });
  await page.route(apiRoute("chart-patterns/patterns/lookup"), (route) =>
    route.fulfill(
      json({ timeframe: "1D", session: DATA_THROUGH, source: "stored", items: [] }),
    ),
  );
  // Symbol detail first; the chart handler registered after it wins for
  // `/symbol/{sym}/chart` (Playwright: last registered wins).
  await page.route(apiRoute("chart-patterns/symbol/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    const hit =
      W_PATTERN_HITS.find((h) => h.symbol === symbol) ?? W_PATTERN_HITS[0];
    return route.fulfill(
      json({
        symbol: hit.symbol,
        name: hit.name,
        last_close: hit.last_close,
        day_change_pct: hit.day_change_pct,
        history_bars: 250,
        timeframes: TIMEFRAMES.timeframes,
        counts: { confirmed: 1, forming: 0 },
        patterns: [hit],
      }),
    );
  });
  await page.route(apiRoute("chart-patterns/symbol/[^/]+/chart"), (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const symbol = decodeURIComponent(parts[parts.indexOf("symbol") + 1]);
    const tf = url.searchParams.get("timeframe") || "1D";
    const hit =
      W_PATTERN_HITS.find((h) => h.symbol === symbol) ?? W_PATTERN_HITS[0];
    return route.fulfill(
      json({
        symbol,
        timeframe: tf,
        candles: hit.candles,
        overlays: [
          {
            pattern_id: hit.pattern_id,
            pattern_name: hit.pattern_name,
            trendlines: hit.trendlines,
            start_date: hit.start_date,
          },
        ],
        hits: [hit],
        indicators: null,
        sr_zones: [],
      }),
    );
  });
  await page.route(apiRoute("chart-patterns/hit/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const id = Number(url.pathname.split("/").pop());
    return route.fulfill(
      json(W_PATTERN_HITS.find((h) => h.id === id) ?? W_PATTERN_HITS[0]),
    );
  });
  await page.route(apiRoute("levels/bulk/week52"), (route) =>
    route.fulfill(json({ rows: {} })),
  );
  await page.route(apiRoute("levels/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({
        schema_version: 1,
        symbol,
        timeframe: "1D",
        as_of: DATA_THROUGH,
        spot: null,
        sources: [],
        levels: [],
      }),
    );
  });
  await page.route(apiRoute("options/underlying/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({
        ...mockOptionDockUnderlying,
        symbol,
        fno: false,
        expiries: [],
        default_expiry: null,
      }),
    );
  });
}

/** Poll until some canvas under `scope` has painted (>2 sampled colours). */
async function expectCanvasPainted(page: Page, scope: string): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate((sel) => {
          const root = document.querySelector(sel);
          if (!root) return 0;
          const canvases = root.querySelectorAll("canvas");
          for (const canvas of canvases) {
            if (!(canvas instanceof HTMLCanvasElement)) continue;
            const ctx = canvas.getContext("2d");
            if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const colours = new Set<string>();
            for (let i = 0; i < pixels.length; i += 64) {
              colours.add(`${pixels[i]},${pixels[i + 1]},${pixels[i + 2]},${pixels[i + 3]}`);
              if (colours.size > 2) return 1;
            }
          }
          return 0;
        }, scope),
      { timeout: 20000 },
    )
    .toBe(1);
}

test("captures W Pattern and Inverse W in the app", async ({ page }) => {
  test.skip(!CAPTURE, "set SCREENSHOT_EVIDENCE=1 to write captures");
  await page.setViewportSize({ width: 1600, height: 1000 });
  const consoleErrors = collectConsoleErrors(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupHomePatternMocks(page);
  await setupWPatternMocks(page);

  await page.goto("/patterns?view=grid");
  await page.waitForSelector('[data-testid="patterns-page"]', { timeout: 30000 });
  await expect(page.getByTestId("patterns-card-HAL-w_pattern")).toBeVisible();
  await expect(page.getByTestId("patterns-card-ADANIENT-inverse_w")).toBeVisible();
  await expectCanvasPainted(page, '[data-testid="patterns-grid"]');
  expect(consoleErrors.filter((text) => text.includes("Failed to fetch"))).toEqual([]);
  await page.screenshot({ path: `${DIR}/w-pattern-grid-1600.png` });

  // HAL W Pattern docked chart.
  await page.getByTestId("patterns-card-open-HAL-w_pattern").click();
  const dock = page.getByTestId("patterns-chart-dock");
  await expect(dock).toBeVisible();
  await expect(dock).toContainText("HAL");
  await expectCanvasPainted(page, '[data-testid="patterns-chart-dock"]');
  await page.screenshot({ path: `${DIR}/w-pattern-hal-chart-1600.png` });

  // ADANIENT Inverse W docked chart.
  const adanientOpen = page.getByTestId("patterns-card-open-ADANIENT-inverse_w");
  await adanientOpen.scrollIntoViewIfNeeded();
  await adanientOpen.click();
  await expect(dock).toContainText("ADANIENT");
  await expectCanvasPainted(page, '[data-testid="patterns-chart-dock"]');
  await page.screenshot({ path: `${DIR}/w-pattern-adanient-chart-1600.png` });
});
