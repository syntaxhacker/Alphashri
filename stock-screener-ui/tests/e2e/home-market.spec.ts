import { test, expect, type Page } from "@playwright/test";
import {
  mockSectorResponse,
  setupApiMocks,
  setupMarketSnapshotMocks,
  loginAsTestUser,
  setupHomeConfigMocks,
  setupUserConfigMocks,
} from "../mocks/apiResponses";
import { apiRoute, json } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";

/**
 * /home market switch (india / usa). The Home toolbar select re-targets every
 * seeded surface: the catalyst feed (`market=india|america`), the Monitor
 * pulse bar labels, the sector/snapshot seeds and the URL (`?market=usa`).
 *
 * Everything is mocked at the network boundary and every handler keys off the
 * request URL params, mirroring home-desk.spec.ts — one static fixture for
 * both markets would hide a switch that never re-fetches.
 */

const CHAIN_EXPIRY = "2026-11-27";

// Same 3-row shape as home-desk.spec.ts (INFY is not in the shared fixture).
const INDIA_SNAPSHOT_ROWS = [
  { symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", close: 1412.5, change: 1.2, relative_volume: 1.8, market_cap_cr: 1900000, cap_tier: "large", rsi: 62, adx: 28, pos_52w: 0.82, fno: true, etf: false, sma20: 1380, sma50: 1450, sma200: 1320, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2 },
  { symbol: "TCS", name: "Tata Consultancy Services", sector: "IT", close: 3288.0, change: -0.4, relative_volume: 1.1, market_cap_cr: 1200000, cap_tier: "large", rsi: 45, adx: 22, pos_52w: 0.61, fno: true, etf: false, sma20: 3350, sma50: 3200, sma200: 3400, above_sma20: false, above_sma50: true, above_sma200: false, sma_count: 1 },
  { symbol: "INFY", name: "Infosys", sector: "IT", close: 1534.0, change: 2.1, relative_volume: 2.4, market_cap_cr: 780000, cap_tier: "large", rsi: 71, adx: 31, pos_52w: 0.88, fno: true, etf: false, sma20: 1510, sma50: 1550, sma200: 1490, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2 },
];

// Served only when the request carries `universe=us` (setupMarketSnapshotMocks
// selects `universeRows[universe]` by param); india requests fall back to the
// rows above. Same snapshot-row shape so the heatmap panel renders both.
const US_SNAPSHOT_ROWS = [
  { symbol: "AAPL", name: "Apple Inc.", sector: "Technology", close: 232.5, change: 1.1, relative_volume: 1.6, market_cap_cr: 340000000, currency: "USD", marketCapUsdB: 3400, cap_tier: "large", rsi: 58, adx: 24, pos_52w: 0.74, fno: true, etf: false, sma20: 228, sma50: 240, sma200: 220, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2 },
  { symbol: "MSFT", name: "Microsoft Corporation", sector: "Technology", close: 428.0, change: -0.3, relative_volume: 1.0, market_cap_cr: 310000000, currency: "USD", marketCapUsdB: 3100, cap_tier: "large", rsi: 49, adx: 21, pos_52w: 0.55, fno: true, etf: false, sma20: 435, sma50: 420, sma200: 445, above_sma20: false, above_sma50: true, above_sma200: false, sma_count: 1 },
];

const OPTION_CHAIN = {
  expiry: CHAIN_EXPIRY,
  spot: 24000.5,
  timestamp: new Date().toISOString(),
  spot_change_pct: 0.4,
  summary: { pcr: 0.95 },
  levels: null,
  chain: [
    {
      strike: 24000,
      ce: {
        instrument_key: "NSE_FO|NIFTY26NOV24000CE",
        market_data: { ltp: 80, oi: 10000, prev_oi: 8000, volume: 2000, bid_price: 78, ask_price: 82 },
        option_greeks: { iv: 17, delta: 0.5, gamma: 0.002, theta: -6, vega: 12 },
      },
      pe: {
        instrument_key: "NSE_FO|NIFTY26NOV24000PE",
        market_data: { ltp: 80, oi: 8000, prev_oi: 7500, volume: 1500, bid_price: 78, ask_price: 82 },
        option_greeks: { iv: 19, delta: -0.5, gamma: 0.002, theta: -5, vega: 11 },
      },
    },
  ],
};

const INDIA_CATALYST = {
  as_of: new Date().toISOString(),
  market_id: "india",
  market: {
    nifty: { last: 25000, change_pct: 0.4 },
    sensex: { last: 82000, change_pct: 0.3 },
    vix: 14.1,
    indices: [
      { id: "nifty", label: "NIFTY", last: 25000, change_pct: 0.4 },
      { id: "sensex", label: "SENSEX", last: 82000, change_pct: 0.3 },
    ],
  },
  sector: {
    id: "all",
    label: "ALL",
    change_pct: 0.4,
    relative_strength_pct: 0.2,
    breadth: { advancing: 10, declining: 5, total: 15 },
  },
  available_sectors: [],
  rows: [],
  counts: { high: 0, medium: 0, low: 0, total: 0 },
  warnings: [],
};

const AMERICA_CATALYST = {
  as_of: new Date().toISOString(),
  market_id: "america",
  market: {
    // Legacy named quotes stay null: the america pulse must come from
    // `indices`, never from the india fields.
    nifty: null,
    sensex: null,
    spx: { last: 6000, change_pct: 0.5 },
    ndx: { last: 21000, change_pct: -0.2 },
    vix: 15.2,
    indices: [
      { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
      { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
    ],
  },
  sector: {
    id: "all",
    label: "ALL",
    change_pct: 0.3,
    relative_strength_pct: 0.1,
    breadth: { advancing: 8, declining: 7, total: 15 },
  },
  available_sectors: [],
  rows: [],
  counts: { high: 0, medium: 0, low: 0, total: 0 },
  warnings: [],
};

const INDIA_SECTOR_RESPONSE = {
  ...mockSectorResponse,
  top_stock_movers: mockSectorResponse.top_stock_movers.map((mover) => ({
    ...mover,
    prev_change: Number((mover.change * 0.4).toFixed(2)),
  })),
};

const AMERICA_SECTOR_RESPONSE = {
  sectors: [
    {
      sector: "Technology",
      avg_change: 0.6,
      stock_count: 10,
      advances: 6,
      declines: 4,
      avg_rsi: 55,
      avg_adx: 20,
      top_movers: "AAPL(+1.1%) MSFT(-0.3%)",
    },
  ],
  top_stock_movers: [
    { symbol: "AAPL", change: 1.1, prev_change: 0.44 },
    { symbol: "MSFT", change: -0.3, prev_change: -0.12 },
  ],
  last_updated: new Date().toISOString(),
  market: "america",
};

interface SeenUrls {
  catalyst: string[];
  sector: string[];
  snapshot: string[];
  chain: string[];
}

const isAmericaParam = (value: string | null) => value === "america" || value === "usa";


/** Copied from home-desk.spec.ts: the patterns panel bootstraps on mount. */
async function mockChartPatterns(page: Page) {
  const empty = (body: object) => async (route: { fulfill: (r: object) => Promise<void> }) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  };
  await page.route(apiRoute("chart-patterns/timeframes"), empty({ timeframes: [{ id: "1d", label: "1D" }] }));
  await page.route(apiRoute("chart-patterns/universes"), empty({ universes: [{ id: "nifty50", label: "NIFTY 50" }], default: "nifty50" }));
  await page.route(apiRoute("chart-patterns/patterns"), empty({ families: [], patterns: [] }));
  await page.route(apiRoute("chart-patterns/results"), empty({ hits: [], total: 0, scanned: 0, as_of: null }));
  await page.route(/chart-patterns\/jobs(\?|$|\/)/, (route) =>
    route.request().url().includes("active=1")
      ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jobs: [] }) })
      : route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ job_id: "e2e-job", status: "completed", hits: 0 }),
        }),
  );
  await page.route(apiRoute("chart-patterns/scan"), empty({ job_id: "e2e-job", status: "queued", queue_position: 1 }));
  await page.route(/chart-patterns\/scan\//, empty({ job_id: "e2e-job", status: "completed", hits: 0 }));
  await page.route(apiRoute("chart-patterns/health"), empty({ ok: true }));
  await page.route(apiRoute("chart-patterns/market-status"), empty({ open: false, session: null }));
}

async function mockHomeMarketNetwork(page: Page): Promise<SeenUrls> {
  const seen: SeenUrls = { catalyst: [], sector: [], snapshot: [], chain: [] };

  await page.route(apiRoute("reports/nifty/expiries"), async (route) => {
    await route.fulfill(json({ expiries: [{ date: CHAIN_EXPIRY }] }));
  });
  await page.route(apiRoute("options/expiries"), async (route) => {
    await route.fulfill(
      json({
        underlying: "NIFTY",
        expiries: [{ date: CHAIN_EXPIRY, weekly: true, days_to_expiry: 2 }],
      }),
    );
  });

  // The market switch is proven here: the payload is chosen from the
  // request's `market` param, exactly like the backend chooses its frame.
  await page.route(apiRoute("catalysts/today"), async (route) => {
    const url = new URL(route.request().url());
    seen.catalyst.push(url.href);
    const body = isAmericaParam(url.searchParams.get("market")) ? AMERICA_CATALYST : INDIA_CATALYST;
    await route.fulfill(json(body));
  });

  // Keyed by `universe` inside the helper: `us` rows for the USA switch,
  // india rows otherwise. `onRequest` records every URL at the boundary.
  await setupMarketSnapshotMocks(page, {
    rows: INDIA_SNAPSHOT_ROWS,
    universeRows: { us: US_SNAPSHOT_ROWS, usa: US_SNAPSHOT_ROWS, america: US_SNAPSHOT_ROWS },
    recomputeFacets: true,
    onRequest: (url) => seen.snapshot.push(url.href),
  });

  // Generic chain handler: the seeded options windows may re-target an
  // underlying when the market flips, so match any `/options/chain/<x>`.
  await page.route(/\/options\/chain\//, async (route) => {
    seen.chain.push(route.request().url());
    await route.fulfill(json(OPTION_CHAIN));
  });
  await page.route(apiRoute("options/positioning"), async (route) => {
    await route.fulfill(
      json({
        status: "ok",
        underlying: "NIFTY",
        expiry: CHAIN_EXPIRY,
        spot: 24000.5,
        lot_size: 50,
        timestamp: new Date().toISOString(),
        baseline: "since_open",
        baseline_note: "Since open",
        verdict: { label: "NEUTRAL", tone: "neutral", note: "" },
        initiated_cr: 0,
        lean_pct: 0,
        state: { calls_cr: 0, puts_cr: 0, note: "" },
        flow: { calls_cr: 0, puts_cr: 0, note: "" },
        initiated: { bearish_cr: 0, bullish_cr: 0, note: "" },
        split: { bearish_cr: 0, bearish_pct: 0, bullish_cr: 0, bullish_pct: 0 },
        read: { pct: 0, readable_shares: 0, total_shares: 0 },
        biggest_move: null,
        rows: [],
      }),
    );
  });

  await page.route(apiRoute("sector"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/sector") {
      await route.fallback();
      return;
    }
    seen.sector.push(url.href);
    const body = isAmericaParam(url.searchParams.get("market")) ? AMERICA_SECTOR_RESPONSE : INDIA_SECTOR_RESPONSE;
    await route.fulfill(json(body));
  });

  await page.route(apiRoute("rotation/overview"), async (route) => {
    const url = new URL(route.request().url());
    const america = isAmericaParam(url.searchParams.get("market"));
    await route.fulfill(
      json({
        market: america ? "america" : "india",
        kind: "sector",
        period: "1M",
        benchmark: america ? "S&P 500" : "NIFTY 50",
        last_updated: new Date().toISOString(),
        regime: {
          benchmark: america ? "S&P 500" : "NIFTY 50",
          benchmark_change: 0.4,
          benchmark_1m: 1.1,
          vix: america ? 15.2 : null,
          vix_change: null,
          breadth: 0.5,
          label: "Neutral",
        },
        counts: { booming: 0, heating: 0, cooling: 0, dumping: 0, neutral: 0 },
        rows: [],
      }),
    );
  });
  await page.route(apiRoute("sector/correlation"), async (route) => {
    await route.fulfill(
      json({ sectors: [], correlation_matrix: [], sector_names: [], last_updated: new Date().toISOString() }),
    );
  });
  return seen;
}

// The Select may carry its testid on the wrapper or on the <select> itself
// (the desk panel picker puts it on the wrapper) — match either, like
// home-desk.spec.ts does for `home-panel-picker`.
const marketSelectEl = (page: Page) =>
  page.locator('[data-testid="home-market-select"] select, select[data-testid="home-market-select"]');
const panelPickerEl = (page: Page) =>
  page.locator('[data-testid="home-panel-picker"] select, select[data-testid="home-panel-picker"]');
const pulseBar = (page: Page) => page.getByTestId("home-pulse-bar");

const paramOf = (url: string, key: string): string | null => {
  try {
    return new URL(url).searchParams.get(key);
  } catch {
    return null;
  }
};

async function gotoHome(page: Page) {
  await page.goto("/");
  await page.getByTestId("nav-home").click();
  await expect(page).toHaveURL(/\/home([?#]|$)/);
  await expect(page.getByTestId("home-page")).toBeVisible();
  await expect(page.getByTestId("home-market-select")).toBeVisible();
}

async function selectMarket(page: Page, value: "india" | "usa") {
  await marketSelectEl(page).selectOption(value);
  await expect(marketSelectEl(page)).toHaveValue(value);
}

test.describe("/home market switch (india / usa)", () => {
  let consoleErrors: string[];
  let seen: SeenUrls;

  test.beforeEach(async ({ page }) => {
    consoleErrors = collectConsoleErrors(page);
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupUserConfigMocks(page);
    await setupNewsMocks(page);
    await setupHomeConfigMocks(page);
    seen = await mockHomeMarketNetwork(page);
    await mockChartPatterns(page);
    await gotoHome(page);
  });

  test.afterEach(() => {
    expect(consoleErrors).toEqual([]);
  });

  test("default: INDIA select, india catalyst request and NIFTY/SENSEX/INDIA VIX pulse labels", async ({ page }) => {
    // @/ui Select puts the testid on its wrapper and the aria-label on the
    // inner <select> (same split as the desk panel picker); accept either
    // arrangement, but the combobox must be named "Home market".
    await expect(
      page.locator(
        '[data-testid="home-market-select"] select[aria-label="Home market"], select[data-testid="home-market-select"][aria-label="Home market"]',
      ),
    ).toHaveCount(1);
    await expect(marketSelectEl(page)).toHaveValue("india");

    const optionValues = await marketSelectEl(page)
      .locator("option")
      .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value));
    expect(optionValues).toEqual(["india", "usa"]);

    await expect
      .poll(() => seen.catalyst.some((url) => paramOf(url, "market") === "india"), { timeout: 10000 })
      .toBe(true);

    await expect(page.getByTestId("home-monitor-view")).toBeVisible();
    await expect(pulseBar(page).getByText("NIFTY", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("SENSEX", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("INDIA VIX", { exact: true })).toBeVisible();
  });

  test("switch to USA: america catalyst request, S&P 500/NASDAQ 100/VIX pulse labels and ?market=usa in the URL", async ({ page }) => {
    await selectMarket(page, "usa");

    await expect
      .poll(
        () =>
          seen.catalyst.some(
            (url) => paramOf(url, "market") === "america" && paramOf(url, "sector") === "all",
          ),
        { timeout: 10000 },
      )
      .toBe(true);
    await expect.poll(() => page.url()).toContain("market=usa");

    await expect(page.getByTestId("home-monitor-view")).toBeVisible();
    await expect(pulseBar(page).getByText("S&P 500", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("NASDAQ 100", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("VIX", { exact: true })).toBeVisible();
  });

  test("switch back to INDIA: a fresh india catalyst request and india pulse labels return", async ({ page }) => {
    await selectMarket(page, "usa");
    await expect
      .poll(() => seen.catalyst.some((url) => paramOf(url, "market") === "america"), { timeout: 10000 })
      .toBe(true);
    await expect(pulseBar(page).getByText("S&P 500", { exact: true })).toBeVisible();
    const americaAt = seen.catalyst.findIndex((url) => paramOf(url, "market") === "america");
    expect(americaAt).toBeGreaterThanOrEqual(0);

    await selectMarket(page, "india");

    // The india request must be a NEW fetch after the america one, not the
    // default-load request still sitting in the seen list.
    await expect
      .poll(
        () =>
          seen.catalyst.findIndex(
            (url, index) => index > americaAt && paramOf(url, "market") === "india",
          ) > americaAt,
        { timeout: 10000 },
      )
      .toBe(true);

    await expect(page.getByTestId("home-monitor-view")).toBeVisible();
    await expect(pulseBar(page).getByText("NIFTY", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("SENSEX", { exact: true })).toBeVisible();
    await expect(pulseBar(page).getByText("INDIA VIX", { exact: true })).toBeVisible();
  });

  test("USA desk: switching to Desk in USA mounts the canvas and the panel picker", async ({ page }) => {
    await selectMarket(page, "usa");
    await expect
      .poll(() => seen.catalyst.some((url) => paramOf(url, "market") === "america"), { timeout: 10000 })
      .toBe(true);
    await expect.poll(() => page.url()).toContain("market=usa");

    await page.getByTestId("home-view-desk").click();

    await expect(page.getByTestId("home-desk-canvas")).toBeVisible();
    await expect(page.getByTestId("home-panel-picker")).toBeVisible();
    await expect(panelPickerEl(page)).toBeVisible();
    await expect
      .poll(() => page.getByTestId("home-desk-canvas").locator("[data-window-id]").count())
      .toBeGreaterThan(0);
    // Any snapshot seed the desk fired in USA must have asked for the US
    // universe boundary (or not fired at all until a panel mounts) — a
    // `universe=us` request is the only USA snapshot this spec serves US rows to.
    for (const url of seen.snapshot) {
      const universe = paramOf(url, "universe");
      expect(universe === null || universe === "us" || universe === "usa" || universe === "america" || universe === "all_equity", url).toBe(true);
    }
  });
});
