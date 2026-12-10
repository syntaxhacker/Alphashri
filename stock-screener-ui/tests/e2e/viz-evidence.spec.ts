/**
 * Route-level visual evidence for the four charts migrated onto the shared
 * `EChartsHost`: IVSkewChart, PayoffChart, PositioningChart and EChartSolid.
 *
 * Each frame drives a real app route with the shared API mocks plus spec-local
 * fixtures for the endpoints those panels own. Screenshots are viewport-sized
 * (not fullPage) so the 1600x1000 contract is exact. Written only
 * when SCREENSHOT_EVIDENCE=1; CI runs leave the tree untouched.
 *
 * Loaded states prove painted chart content, not merely a chart host. Empty,
 * loading and error states prove the app's real fallback UI and the absence
 * of chart series. Motion is pinned so two runs produce identical PNGs.
 */
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import {
  loginAsTestUser,
  setupApiMocks,
  setupOptionsMocks,
  setupPaperTradingMocks,
  setupMultiStrategyBotMocks,
  setupUserConfigMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { premiumTrackerSnapshot } from "./helpers/premiumFixture";
import { collectConsoleErrors } from "./helpers/flowsB";
import { freezeMotion, waitForSettled } from "./helpers/evidenceFast";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const SHOT_DIR = "docs/screenshots/viz-echartshost";

const VIEWPORTS = [{ width: 1600, height: 1000 }] as const;

type Raw = Record<string, unknown>;

function json(body: unknown) {
  return {
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  };
}

function positioningRow(strike: number, netCr: number): Raw {
  return {
    strike,
    ce_class: netCr >= 0 ? "bullish" : "bearish",
    ce_doi_shares: 1200 + strike,
    ce_cr: Math.abs(netCr) + 120,
    pe_class: netCr >= 0 ? "bearish" : "bullish",
    pe_doi_shares: 900 + strike,
    pe_cr: Math.abs(netCr) + 90,
    net_cr: netCr,
  };
}

function positioningPayload(rows: Raw[]): Raw {
  return {
    status: "ok",
    underlying: "NIFTY",
    expiry: "2026-03-12",
    spot: 24000.5,
    lot_size: 50,
    timestamp: "2026-03-10T10:15:00+05:30",
    baseline: "since_open",
    baseline_note: "Since open",
    verdict: "bullish",
    initiated_cr: 1180,
    lean_pct: 62.4,
    state: { calls_cr: 1840, puts_cr: 660, note: "Call-side initiated build" },
    flow: { calls_cr: 620, puts_cr: -280, note: "Call OI leading" },
    initiated: { bearish_cr: 210, bullish_cr: 1180, note: "Bullish delta" },
    split: { bearish_cr: 210, bearish_pct: 15.1, bullish_cr: 1180, bullish_pct: 84.9 },
    read: { pct: 78, readable_shares: 3900, total_shares: 5000 },
    biggest_move: {
      strike: 24000,
      side: "CE",
      sentiment: "bullish",
      label: "24,000 CE",
      cr: 420,
    },
    rows,
  };
}

const POSITIONING_ROWS: Raw[] = [
  positioningRow(23800, 320),
  positioningRow(23900, 610),
  positioningRow(24000, 420),
  positioningRow(24100, -180),
  positioningRow(24200, -260),
];

function dashboardPayload(totalTrades: number): Raw {
  return {
    period: { preset: "30D", from_date: "2026-06-15", to_date: "2026-07-15", bot_id: "all", trade_count: totalTrades },
    summary: {
      total_trades: totalTrades,
      winners: 2,
      losers: 2,
      win_rate: totalTrades ? 50 : 0,
      total_gross_pnl: 12000,
      total_net_pnl: 9840,
      total_costs: 2160,
      avg_win: 4300,
      avg_loss: -1380,
      profit_factor: 3.12,
      avg_hold_minutes: 72,
      max_drawdown: 2100,
      max_drawdown_pct: 12.5,
      best_day: { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
      worst_day: { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
    },
    bot_rankings: [
      {
        bot_id: "bot-1", bot_name: "ORB Bot", running: true, total_net_pnl: 12800,
        total_trades: 42, win_rate: 61.9, profit_factor: 1.92, max_drawdown: 2100,
        max_drawdown_pct: 8.3, avg_hold_minutes: 55,
      },
    ],
    strategy_rankings: [
      {
        bot_id: "bot-1", bot_name: "ORB Bot", strategy_id: 1, strategy_name: "ORB Best",
        total_net_pnl: 12800, total_trades: 42, win_rate: 61.9, profit_factor: 1.92,
        avg_hold_minutes: 55,
      },
    ],
    daily_pnl: [
      { date: "2026-07-12", net_pnl: 4250, trades: 1, winners: 1, losers: 0 },
      { date: "2026-07-14", net_pnl: -2100, trades: 1, winners: 0, losers: 1 },
    ],
    equity_curve: [
      { date: "2026-07-12", cumulative_pnl: 4250 },
      { date: "2026-07-14", cumulative_pnl: 2150 },
    ],
    drawdown: [
      { date: "2026-07-12", drawdown: 0, drawdown_pct: 0 },
      { date: "2026-07-14", drawdown: 2100, drawdown_pct: 49.41 },
    ],
    biggest_winners: [
      {
        trade_id: "TRADE-1", symbol: "RELIANCE", bot_id: "bot-1", bot_name: "ORB Bot",
        strategy_id: 1, strategy_name: "ORB Best", side: "BUY",
        entry_time: "2026-07-12T09:20:00+05:30", exit_time: "2026-07-12T10:20:00+05:30",
        net_pnl: 4250, pnl_pct: 2.4, exit_reason: "TP", hold_duration_minutes: 60,
      },
    ],
    biggest_losers: [
      {
        trade_id: "TRADE-2", symbol: "TCS", bot_id: "bot-2", bot_name: "EMA Bot",
        strategy_id: 2, strategy_name: "EMA Cross", side: "SELL",
        entry_time: "2026-07-14T09:20:00+05:30", exit_time: "2026-07-14T10:20:00+05:30",
        net_pnl: -2100, pnl_pct: -1.1, exit_reason: "SL", hold_duration_minutes: 60,
      },
    ],
    symbol_performance: [
      { symbol: "RELIANCE", total_net_pnl: 4250, total_trades: 1, win_rate: 100 },
      { symbol: "TCS", total_net_pnl: -2100, total_trades: 1, win_rate: 0 },
    ],
    exit_reasons: [
      { reason: "TP", count: 1, pct: 50 },
      { reason: "SL", count: 1, pct: 50 },
    ],
  };
}

type ApiMode = "loaded" | "loading" | "error";

/** Hold the request open so the app shows its genuine loading UI. */
async function hangApi(page: Page, path: RegExp): Promise<void> {
  await page.route(path, async () => {
    // Intentionally never fulfil: the app stays in the state it really enters
    // while an upstream request is still in flight.
  });
}

async function failApi(page: Page, path: RegExp, detail: string): Promise<void> {
  await page.route(path, async (route) => {
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ detail }),
    });
  });
}

/** The PATTERNS column lookups would otherwise hit the real API and log a 401. */
async function mockPatternLookup(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns/patterns/lookup"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        timeframe: "1D",
        session: "2026-11-16",
        source: "stored",
        data_through: "2026-11-14",
        items: [],
      }),
    });
  });
}

async function optionsSetup(page: Page, rows: Raw[], chain: ApiMode = "loaded"): Promise<void> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockPatternLookup(page);
  await setupOptionsMocks(page);
  await page.route(apiRoute("options/premium-tracker"), (route) =>
    route.fulfill(json(premiumTrackerSnapshot())));
  await page.route(apiRoute("options/positioning"), (route) =>
    route.fulfill(json(positioningPayload(rows))));
  if (chain === "loading") await hangApi(page, apiRoute("options/chain"));
  if (chain === "error") await failApi(page, apiRoute("options/chain"), "E2E chain failure");
}

async function premiumSetup(page: Page, mode: ApiMode = "loaded"): Promise<void> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockPatternLookup(page);
  await setupOptionsMocks(page);
  if (mode === "loading") await hangApi(page, apiRoute("options/premium-tracker"));
  else if (mode === "error")
    await failApi(page, apiRoute("options/premium-tracker"), "E2E premium failure");
  else
    await page.route(apiRoute("options/premium-tracker"), (route) =>
      route.fulfill(json(premiumTrackerSnapshot())));
}

async function paperSetup(page: Page, analytics: ApiMode = "loaded"): Promise<void> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockPatternLookup(page);
  // The positions table reads its saved prefs (`table.paper.positions`);
  // unmocked, that GET reaches the real API and logs a 401 (plus a refresh 401).
  await setupUserConfigMocks(page);
  await setupPaperTradingMocks(page);
  await setupMultiStrategyBotMocks(page);
  // Bot refresh reads trades outside the shared multi-strategy fixture; an
  // unhandled request would surface as a console error in the captured frame.
  await page.route(apiRoute("paper/trades"), (route) =>
    route.fulfill(json({ trades: [], count: 0 })));
  if (analytics === "loading") await hangApi(page, apiRoute("paper/dashboard/analytics"));
  else if (analytics === "error")
    await failApi(page, apiRoute("paper/dashboard/analytics"), "E2E analytics failure");
  else
    await page.route(apiRoute("paper/dashboard/analytics"), (route) =>
      route.fulfill(json(dashboardPayload(4))));
}

const MIN_PAINTED_PIXELS = 150;

async function assertDrawn(page: Page, selector: string): Promise<void> {
  const host = page.locator(selector).first();
  await expect(host, `${selector} must be on screen`).toBeVisible();
  const surface = host.locator("canvas, svg").first();
  await expect(surface, `${selector} must contain a rendered chart`).toBeVisible();
  // Measure the drawing surface, not the host: a 0x0 canvas inside a sized
  // div used to satisfy the old box check.
  const box = await surface.boundingBox();
  expect(
    box && box.width > 0 && box.height > 0,
    `${selector} canvas/SVG must have real dimensions`,
  ).toBeTruthy();
  if ((await surface.evaluate((el) => el.tagName.toLowerCase())) === "svg") {
    const paths = await surface.locator("path").count();
    expect(paths, `${selector} SVG must contain plotted paths (got ${paths})`).toBeGreaterThan(2);
    return;
  }
  const painted = await surface.evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const bg = [data[0], data[1], data[2], data[3]];
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const alphaDiff = Math.abs(data[i + 3] - bg[3]);
      const rgbDiff =
        Math.abs(data[i] - bg[0]) +
        Math.abs(data[i + 1] - bg[1]) +
        Math.abs(data[i + 2] - bg[2]);
      if (alphaDiff > 8 || rgbDiff > 24) count++;
    }
    return count;
  });
  expect(
    painted,
    `${selector} canvas must have painted content (got ${painted} px, need > ${MIN_PAINTED_PIXELS})`,
  ).toBeGreaterThan(MIN_PAINTED_PIXELS);
}

const CHART_SURFACE_SELECTOR = [
  "canvas",
  '[data-testid="options-iv-skew-chart-canvas"]',
  '[data-testid="positioning-chart"]',
  '[data-testid="equity-curve-chart"]',
  '[data-testid^="setup-payoff-"]',
].join(", ");

async function assertNoSeries(page: Page): Promise<void> {
  await expect(
    page.locator(CHART_SURFACE_SELECTOR),
    "empty/loading/error state must not render a chart series",
  ).toHaveCount(0);
}

/**
 * scrollIntoViewIfNeeded scrolls by the minimum needed at that instant, so a
 * chart that moved a few pixels during layout lands at a different offset in
 * each run. Reset every scroll container, then centre the target instantly.
 */
async function settleScroll(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        el.scrollTop = 0;
        el.scrollLeft = 0;
      }
    }
    document
      .querySelector(sel)
      ?.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
    // Fractional scroll offsets shift subpixel text/border antialiasing by one
    // RGB step between runs; pin to whole device pixels.
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
      el.scrollTop = Math.round(el.scrollTop);
      el.scrollLeft = Math.round(el.scrollLeft);
    }
  }, selector);
}

type Expectation =
  | { kind: "drawn" }
  | { kind: "empty" | "loading" | "error"; text?: string };

async function assertState(
  page: Page,
  selector: string,
  expectation: Expectation,
): Promise<void> {
  const host = page.locator(selector).first();
  await expect(host, `${selector} must be on screen`).toBeVisible();
  if (expectation.kind === "drawn") {
    await assertDrawn(page, selector);
    return;
  }
  if (expectation.text) {
    await expect(host, `${selector} must show "${expectation.text}"`).toContainText(
      expectation.text,
    );
  }
  await assertNoSeries(page);
}

type Variant = {
  suffix: string;
  mode: ApiMode;
  reveal: (page: Page) => Promise<string>;
  expectation: Expectation;
  consoleIgnores?: string[];
};

type ChartSpec = {
  id: string;
  route: string;
  setup: (page: Page, mode: ApiMode) => Promise<void>;
  variants: Variant[];
};

const CHART_SPECS: readonly ChartSpec[] = [
  {
    id: "iv-skew",
    route: "/options?legacy=1",
    setup: (page, mode) => optionsSetup(page, POSITIONING_ROWS, mode),
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          await page.getByTestId("chain-tab-analysis").click();
          await expect(page.getByTestId("oi-analysis")).toBeVisible();
          await expect(page.getByTestId("options-iv-skew-chart")).toBeVisible();
          return '[data-testid="options-iv-skew-chart-canvas"]';
        },
        expectation: { kind: "drawn" },
      },
      {
        suffix: "-loading",
        mode: "loading",
        reveal: async (page) => {
          await expect(page.getByTestId("chain-loading")).toBeVisible();
          return '[data-testid="options-chain-panel"]';
        },
        expectation: { kind: "loading", text: "Loading option chain..." },
      },
      {
        suffix: "-error",
        mode: "error",
        reveal: async (page) => {
          await expect(page.getByTestId("chain-error-alert")).toBeVisible();
          return '[data-testid="options-chain-panel"]';
        },
        expectation: { kind: "error", text: "E2E chain failure" },
        consoleIgnores: ["Failed to load resource"],
      },
    ],
  },
  {
    id: "payoff",
    route: "/options?legacy=1",
    setup: (page, mode) => premiumSetup(page, mode),
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-premium").click();
          await expect(page.getByTestId("premium-tracker-panel")).toBeVisible();
          await page
            .getByTestId("strategy-row-template-BUY")
            .locator("select")
            .selectOption("long-straddle");
          await page.getByTestId("strategy-row-add-BUY").click();
          await expect(page.locator('[data-testid^="setup-card-"]').first()).toBeVisible();
          return '[data-testid^="setup-payoff-"]';
        },
        expectation: { kind: "drawn" },
      },
      {
        suffix: "-loading",
        mode: "loading",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-premium").click();
          await expect(page.getByTestId("premium-loading")).toBeVisible();
          return '[data-testid="premium-tracker-panel"]';
        },
        expectation: { kind: "loading", text: "Loading premium snapshot..." },
      },
      {
        suffix: "-error",
        mode: "error",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-premium").click();
          await expect(page.getByTestId("premium-error")).toBeVisible();
          return '[data-testid="premium-tracker-panel"]';
        },
        expectation: { kind: "error", text: "E2E premium failure" },
        consoleIgnores: ["Failed to load resource"],
      },
    ],
  },
  {
    id: "payoff-empty",
    route: "/options?legacy=1",
    setup: (page) => optionsSetup(page, POSITIONING_ROWS),
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-simulator").click();
          await expect(page.getByTestId("simulator-panel")).toBeVisible();
          await expect(page.getByTestId("simulator-payoff")).toContainText(
            "Add a leg to see payoff",
          );
          return '[data-testid="simulator-payoff"]';
        },
        expectation: { kind: "empty", text: "Add a leg to see payoff" },
      },
    ],
  },
  {
    id: "positioning",
    route: "/options?legacy=1",
    setup: (page, mode) => {
      const rows = mode === "loaded" ? POSITIONING_ROWS : [];
      return optionsSetup(page, rows).then(async () => {
        if (mode === "loading") await hangApi(page, apiRoute("options/positioning"));
        if (mode === "error")
          await failApi(page, apiRoute("options/positioning"), "E2E positioning failure");
      });
    },
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-positioning").click();
          await expect(page.getByTestId("positioning-panel")).toBeVisible();
          await expect(page.getByTestId("positioning-verdict")).toBeVisible();
          await page.getByTestId("positioning-view").getByText("Chart", { exact: true }).click();
          await expect(page.getByTestId("positioning-chart")).toBeVisible();
          return '[data-testid="positioning-chart"]';
        },
        expectation: { kind: "drawn" },
      },
      {
        suffix: "-loading",
        mode: "loading",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-positioning").click();
          await expect(page.getByTestId("positioning-loading")).toBeVisible();
          return '[data-testid="positioning-loading"]';
        },
        expectation: { kind: "loading" },
      },
      {
        suffix: "-error",
        mode: "error",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-positioning").click();
          await expect(page.getByTestId("positioning-error")).toBeVisible();
          return '[data-testid="positioning-error"]';
        },
        expectation: { kind: "error", text: "E2E positioning failure" },
        consoleIgnores: ["Failed to load resource"],
      },
    ],
  },
  {
    id: "positioning-empty",
    route: "/options?legacy=1",
    setup: (page) => optionsSetup(page, []),
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          await page.getByTestId("nav-tab-positioning").click();
          await expect(page.getByTestId("positioning-panel")).toBeVisible();
          await expect(page.getByTestId("positioning-empty")).toBeVisible();
          return '[data-testid="positioning-empty"]';
        },
        expectation: { kind: "empty", text: "No positioning data" },
      },
    ],
  },
  {
    id: "echart-solid",
    route: "/paper?view=aggregated",
    setup: (page, mode) => paperSetup(page, mode),
    variants: [
      {
        suffix: "",
        mode: "loaded",
        reveal: async (page) => {
          // The paper store restores its own view after mount, so the URL param
          // alone is not a reliable route to the dashboard; activate the real tab.
          await expect(page.getByTestId("paper-trading-view")).toBeVisible();
          await page.getByTestId("tab-aggregated").click();
          await expect(page.getByTestId("paper-dashboard")).toBeVisible();
          await expect(page.getByTestId("equity-curve-chart")).toBeVisible();
          return '[data-testid="equity-curve-chart"]';
        },
        expectation: { kind: "drawn" },
      },
      {
        suffix: "-loading",
        mode: "loading",
        reveal: async (page) => {
          await expect(page.getByTestId("paper-trading-view")).toBeVisible();
          await page.getByTestId("tab-aggregated").click();
          await expect(page.locator(".paper-dashboard-loading")).toBeVisible();
          return '[data-testid="paper-dashboard"]';
        },
        expectation: { kind: "loading", text: "Loading dashboard..." },
      },
      {
        suffix: "-error",
        mode: "error",
        reveal: async (page) => {
          await expect(page.getByTestId("paper-trading-view")).toBeVisible();
          await page.getByTestId("tab-aggregated").click();
          await expect(page.getByTestId("paper-error")).toBeVisible();
          return '[data-testid="paper-trading-view"]';
        },
        expectation: { kind: "error", text: "E2E analytics failure" },
        consoleIgnores: [
          "Failed to load resource",
          "Failed to fetch dashboard analytics",
        ],
      },
    ],
  },
];

type ChartState = {
  id: string;
  route: string;
  setup: (page: Page) => Promise<void>;
  reveal: (page: Page) => Promise<string>;
  expectation: Expectation;
  consoleIgnores?: string[];
};

const STATES: readonly ChartState[] = CHART_SPECS.flatMap((spec) =>
  spec.variants.map((variant) => ({
    id: `${spec.id}${variant.suffix}`,
    route: spec.route,
    setup: (page: Page) => spec.setup(page, variant.mode),
    reveal: variant.reveal,
    expectation: variant.expectation,
    consoleIgnores: variant.consoleIgnores,
  })),
);

for (const state of STATES) {
  for (const viewport of VIEWPORTS) {
    test(`captures ${state.id} at ${viewport.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      const consoleErrors = collectConsoleErrors(page, state.consoleIgnores ?? []);
      await state.setup(page);
      await page.goto(state.route);
      const selector = await state.reveal(page);
      await waitForSettled(page, selector);
      await assertState(page, selector, state.expectation);
      await settleScroll(page, selector);
      // A leftover hover from the tab click changes badges/buttons between
      // runs; park the pointer outside the viewport before the frame.
      await page.mouse.move(-10, -10);
      // Scrolling can start sticky/underline transitions; pin again right
      // before the frame is written.
      await freezeMotion(page);

      if (EVIDENCE) mkdirSync(SHOT_DIR, { recursive: true });
      await page.screenshot({
        path: `${SHOT_DIR}/${state.id}-${viewport.width}.png`,
        fullPage: false,
      });

      expect(
        consoleErrors,
        `console/page errors in ${state.id} at ${viewport.width}: ${consoleErrors.join(" | ")}`,
      ).toEqual([]);
    });
  }
}
