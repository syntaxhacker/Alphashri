import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupNiftyReportMocks,
  setupOptionsMocks,
  setupSectorMocks,
} from "../mocks/apiResponses";
import { json } from "../mocks/routeHelper";
import { setupBotApiMocks } from "./helpers/botHelpers";

/**
 * One case per route in src/App.tsx. Param routes use a representative value
 * (they need a symbol/id to mount); redirect routes assert where they land.
 * `ready` is the route-owned marker that proves the lazy page chunk painted.
 */
type RouteCase = {
  path: string;
  ready: string;
  /** Expected URL after the route redirects. */
  finalUrl?: RegExp;
  /** Extra data mocks this route needs before its surface paints. */
  setup?: (page: Page) => Promise<void>;
};

/** Minimal chart-patterns surface so /patterns and /chart/<symbol> paint. */
async function setupPatternMocks(page: Page) {
  await page.route(
    /chart-patterns\/timeframes/,
    (route) =>
      route.fulfill(
        json({
          timeframes: [
            {
              id: "1D",
              label: "1D",
              minutes: 1440,
              native: "days/1",
              source_tf: null,
              max_lookback_days: 730,
              min_bars: 60,
            },
          ],
        }),
      ),
  );
  await page.route(
    /chart-patterns\/universes/,
    (route) =>
      route.fulfill(
        json({
          universes: [{ id: "nifty500", label: "Nifty 500", count: 500 }],
          default: "nifty500",
        }),
      ),
  );
  await page.route(/chart-patterns\/patterns/, (route) =>
    route.fulfill(json({ families: [], patterns: [] })),
  );
  await page.route(/chart-patterns\/summary/, (route) =>
    route.fulfill(
      json({ scanned: 0, patterns: 0, in_view: 0, confirmed: 0, bullish: 0, bearish: 0 }),
    ),
  );
  await page.route(/chart-patterns\/results(\?|$)/, (route) =>
    route.fulfill(json({ items: [], total: 0, data_through: null })),
  );
  await page.route(/chart-patterns\/results\/stream/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: 'event: meta\ndata: {"total":0,"data_through":null}\n\nevent: done\ndata: {}\n\n',
    }),
  );
  await page.route(/chart-patterns\/matrix/, (route) =>
    route.fulfill(
      json({ universe: "nifty500", timeframes: ["1D"], rows: [], data_through: null }),
    ),
  );
  await page.route(/chart-patterns\/jobs(\?|$)/, (route) => route.fulfill(json({ jobs: [] })));
  await page.route(/chart-patterns\/jobs\/[^/]+/, (route) =>
    route.fulfill(json({ job_id: "route-smoke", status: "completed" })),
  );
  await page.route(/chart-patterns\/scan(\?|$)/, (route) =>
    route.fulfill(json({ job_id: "route-smoke", status: "completed" })),
  );
  await page.route(/chart-patterns\/scan\/[^/]+/, (route) =>
    route.fulfill(json({ job_id: "route-smoke", status: "completed" })),
  );
  await page.route(/chart-patterns\/watch\/setups/, (route) =>
    route.fulfill(json({ setups: [] })),
  );
  await page.route(/chart-patterns\/watch(\?|$)/, (route) =>
    route.fulfill(json({ items: [], total: 0 })),
  );
  await page.route(/chart-patterns\/watch\/stream/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: 'event: meta\ndata: {"total":0}\n\nevent: done\ndata: {}\n\n',
    }),
  );
  await page.route(/chart-patterns\/market-status/, (route) =>
    route.fulfill(json({ open: false, holiday: false })),
  );
  await page.route(/chart-patterns\/health/, (route) => route.fulfill(json({ ok: true })));
  await page.route(/chart-patterns\/symbol\/[^/]+\/chart/, (route) =>
    route.fulfill(
      json({
        symbol: "RELIANCE",
        timeframe: "1D",
        candles: [],
        hits: [],
        trend_lines: [],
        data_through: null,
      }),
    ),
  );
}

const CRITICAL_ROUTES: RouteCase[] = [
  // "/" is a back-compat alias; RootRedirect sends it to /screener.
  { path: "/", ready: '[data-testid="screener-page"]', finalUrl: /\/screener$/ },
  { path: "/home", ready: '[data-testid="home-page"]' },
  { path: "/screener", ready: '[data-testid="screener-page"]' },
  { path: "/backtest", ready: '[data-testid="backtest-view"]' },
  { path: "/paper", ready: '[data-testid="paper-trading-view"]', setup: setupBotApiMocks },
  { path: "/replay", ready: '[data-testid="replay-page"]' },
  { path: "/strategy-runner", ready: '[data-testid="strategy-runner-page"]' },
  { path: "/sector", ready: '[data-testid="sector-analysis-view"]', setup: setupSectorMocks },
  { path: "/strategies", ready: '[data-testid="strategies-view"]' },
  { path: "/bots", ready: '[data-testid="bots-view"]' },
  // Param routes: representative symbol / position id.
  { path: "/options/analytics/RELIANCE", ready: '[data-testid="options-analytics-page"]', setup: setupOptionsMocks },
  { path: "/options/replay", ready: '[data-testid="options-replay-page"]' },
  { path: "/options/replay/1", ready: '[data-testid="options-replay-page"]' },
  { path: "/options", ready: '[data-testid="options-workspace-page"]', setup: setupOptionsMocks },
  // /report/nifty redirects to /report/index.
  {
    path: "/report/nifty",
    ready: '[data-testid="nifty-report-panel"]',
    finalUrl: /\/report\/index$/,
    setup: setupNiftyReportMocks,
  },
  {
    path: "/report/index",
    ready: '[data-testid="nifty-report-panel"]',
    setup: setupNiftyReportMocks,
  },
  { path: "/settings", ready: '[data-testid="settings-page"]' },
  { path: "/news", ready: '[data-testid="news-page"]' },
  { path: "/admin", ready: '[data-testid="admin-page"]' },
  { path: "/agri", ready: '[data-testid="agri-page"]' },
  { path: "/patterns", ready: '[data-testid="patterns-page"]', setup: setupPatternMocks },
  { path: "/orderflow", ready: '[data-testid="orderflow-page"]' },
  // /report redirects to /screener.
  { path: "/report", ready: '[data-testid="screener-page"]', finalUrl: /\/screener$/ },
  { path: "/report/profit", ready: '[data-testid="profitability-report"]' },
  { path: "/poc/kit", ready: '[data-testid="kit-poc"]' },
  { path: "/poc/smc", ready: '[data-testid="smc-poc"]' },
  { path: "/poc/smc-trades", ready: '[data-testid="smc-trades-page"]' },
  { path: "/poc/tick-replay", ready: '[data-testid="tick-replay-page"]' },
  { path: "/poc/replay", ready: '[data-testid="replay-index"]' },
  { path: "/poc/replay/smc-ifvg", ready: '[data-testid="replay-strategy-page"]' },
  { path: "/chart/RELIANCE", ready: '[data-testid="chart-view"]', setup: setupPatternMocks },
  // "*" fallback sends unknown paths back to the screener.
  { path: "/definitely-not-a-route", ready: '[data-testid="screener-page"]', finalUrl: /\/screener$/ },
];

const IGNORED_CONSOLE = [
  "Failed to load resource",
  "net::ERR",
  "status of 4",
  "status of 5",
  "WebSocket",
  "ws/",
  "ERR_CONNECTION_REFUSED",
  "Access to fetch",
  "Failed to fetch",
  "AbortError",
  "CORS policy",
  "Maximum update depth",
  "React does not recognize",
  "hydration error",
];

const BASE_URL = process.env.ROUTE_SMOKE_BASE_URL ?? "";

/**
 * Documented "data unavailable" console errors. In CI (and any run without
 * broker credentials, or with an expired token) the report and patterns pages
 * cannot load live market data and log these recoverable messages:
 *   [nifty-report] load failed: Upstox isn't connected, so live market data can't load.
 *   [patterns] Invalid or expired token
 * The pages still render their own unavailable/empty state, so these are not
 * runtime bugs. This allowlist is deliberately narrow: anything else - an
 * uncaught exception, a pageerror, an "undefined"/NaN message - is still
 * collected and fails the `toEqual([])` assertion below.
 */
const DATA_UNAVAILABLE_CONSOLE =
  /Upstox isn't connected|Invalid or expired token|market data (?:is )?unavailable/i;

function watchRuntimeErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => text.includes(pattern))) return;
    if (DATA_UNAVAILABLE_CONSOLE.test(text)) return;
    errors.push(`console: ${text}`);
  });
  return errors;
}

async function visit(page: Page, route: RouteCase): Promise<string[]> {
  const errors = watchRuntimeErrors(page);
  await setupApiMocks(page);
  await loginAsTestUser(page);
  if (route.setup) await route.setup(page);
  await page.goto(`${BASE_URL}${route.path}`);
  await expect(page.locator("#app")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("#app")?.children.length ?? 0) > 0, undefined, {
    timeout: 20000,
  });
  if (route.finalUrl) await expect(page).toHaveURL(route.finalUrl);
  await expect(page.locator(route.ready)).toBeVisible({ timeout: 20000 });
  return errors;
}

test.describe("route smoke", () => {
  for (const route of CRITICAL_ROUTES) {
    test(`${route.path} renders without a runtime error @smoke`, async ({ page }) => {
      const errors = await visit(page, route);
      expect(errors, `${route.path} threw:\n${errors.join("\n")}`).toEqual([]);
    });
  }
});
