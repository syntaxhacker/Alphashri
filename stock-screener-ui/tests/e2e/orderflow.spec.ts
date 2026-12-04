import { test, expect } from "@playwright/test";
import { loginAsTestUser, setupApiMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

const STATUS_OPEN = {
  running: false,
  symbol: "NIFTY-FUT",
  underlying: "NIFTY",
  contract: "NIFTY26DECFUT",
  broker_symbol: "NSE:NIFTY26DECFUT",
  expiry: "2026-12-31",
  feed: "fyers",
  date: "2026-12-03",
  started_at: null,
  last_tick: null,
  ticks: 0,
  records: 0,
  last_error: null,
  file: null,
  market_open: true,
  capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
  sessions: [],
  underlyings: ["NIFTY", "BANKNIFTY", "FINNIFTY"],
  data_root: "experiments/data/orderflow",
};

const STATUS_CLOSED = { ...STATUS_OPEN, market_open: false };

const SESSION_EMPTY_OPEN = {
  live: false,
  session: null,
  symbol: "NIFTY-FUT",
  reason: "no_session",
  market_open: true,
  capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
};

const SESSION_EMPTY_CLOSED = { ...SESSION_EMPTY_OPEN, market_open: false };

const SESSION_LOADED = {
  symbol: "NIFTY-FUT",
  contract: "NIFTY26DECFUT",
  feed: "fyers",
  live: true,
  market_open: true,
  capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
  session: {
    first_ts: "2026-12-03T09:15:00+05:30",
    last_ts: "2026-12-03T09:16:00+05:30",
    open: 25750,
    high: 25751,
    low: 25749.5,
    last: 25750.5,
    prev_close: 25700,
    change_pct: 0.1965,
    volume: 500,
    day_volume: 2100000,
    buy: 300,
    sell: 180,
    unknown: 20,
    delta: 120,
    cvd: 120,
    prints: 12,
    coalesced: 0,
    unknown_pct: 4,
  },
  bars: [
    {
      t: "2026-12-03T09:15",
      open: 25750,
      high: 25750.5,
      low: 25749.5,
      close: 25750.5,
      volume: 200,
      buy: 120,
      sell: 80,
      unknown: 0,
      delta: 40,
      cvd: 40,
      coalesced: 0,
      levels: [
        { price: 25749.5, buy: 0, sell: 80, unknown: 0 },
        { price: 25750, buy: 60, sell: 20, unknown: 0 },
        { price: 25750.5, buy: 60, sell: 0, unknown: 0 },
      ],
    },
    {
      t: "2026-12-03T09:16",
      open: 25750.5,
      high: 25751,
      low: 25750,
      close: 25751,
      volume: 300,
      buy: 180,
      sell: 100,
      unknown: 20,
      delta: 80,
      cvd: 120,
      coalesced: 1,
      levels: [
        { price: 25750, buy: 40, sell: 40, unknown: 20 },
        { price: 25750.5, buy: 60, sell: 20, unknown: 0 },
        { price: 25751, buy: 80, sell: 40, unknown: 0 },
      ],
    },
  ],
  profile: [
    { price: 25749.5, buy: 0, sell: 80, unknown: 0, total: 80 },
    { price: 25750, buy: 100, sell: 60, unknown: 20, total: 180 },
    { price: 25750.5, buy: 120, sell: 20, unknown: 0, total: 140 },
    { price: 25751, buy: 80, sell: 40, unknown: 0, total: 120 },
  ],
  book: {
    t: "2026-12-03T09:16:00+05:30",
    bids: [
      { price: 25750.5, quantity: 75, orders: 3 },
      { price: 25750.45, quantity: 150, orders: 4 },
    ],
    asks: [
      { price: 25750.55, quantity: 90, orders: 2 },
      { price: 25750.6, quantity: 210, orders: 5 },
    ],
  },
  book_series: [
    {
      t: "2026-12-03T09:15:00+05:30",
      b: [[25750.5, 75, 3], [25750.45, 150, 4]],
      a: [[25750.55, 90, 2], [25750.6, 210, 5]],
    },
    {
      t: "2026-12-03T09:16:00+05:30",
      b: [[25750.5, 130, 5], [25750.45, 95, 2]],
      a: [[25750.55, 110, 3], [25750.6, 180, 4]],
    },
  ],
  limits: { side: "inferred from best bid/ask at print time" },
};

async function baseSetup(page: any) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await page.route(/\/ws\//, (route: any) => route.abort());
  await page.route(apiRoute("orderflow/start"), async (route: any) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ started: true }) });
  });
  await page.route(apiRoute("orderflow/stop"), async (route: any) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ stopped: true }) });
  });
}

test.describe("Order Flow page", () => {
  test("loading skeleton appears then resolves to footprint", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_OPEN) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_LOADED) });
    });
    await page.goto("/orderflow");
    await expect(page.getByTestId("orderflow-loading")).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
  });

  test("empty market closed shows Market closed and disabled start", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_CLOSED) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_EMPTY_CLOSED) });
    });
    await page.goto("/orderflow");
    const empty = page.getByTestId("orderflow-empty");
    await expect(empty).toBeVisible({ timeout: 10000 });
    await expect(empty).toContainText("Market closed");
    const start = page.getByTestId("orderflow-start");
    await expect(start).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(start).toContainText("Market closed");
  });

  test("error 503 shows visible alert", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "orderflow backend unavailable" }) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "orderflow backend unavailable" }) });
    });
    await page.goto("/orderflow");
    const err = page.getByTestId("orderflow-error");
    await expect(err).toBeVisible({ timeout: 10000 });
    await expect(err).toContainText("orderflow backend unavailable");
  });

  test("loaded footprint renders header stats and stats table", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_OPEN) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_LOADED) });
    });
    await page.goto("/orderflow");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("orderflow-stat-last")).toContainText("25,750.50");
    await expect(page.getByTestId("orderflow-stat-delta")).toContainText("+120");
    await expect(page.getByTestId("orderflow-stats-table")).toBeVisible();
    // start button enabled when market open
    const start = page.getByTestId("orderflow-start");
    await expect(start).toBeVisible();
    await expect(start).toBeEnabled();
    await expect(start).toContainText("Start recorder");
  });

  test("switches Footprint -> Candles and back", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_OPEN) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_LOADED) });
    });
    await page.goto("/orderflow");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
    await page.getByTestId("orderflow-view-toggle").getByRole("button", { name: "Candles" }).click();
    await expect(page.getByTestId("orderflow-candle-chart")).toBeVisible({ timeout: 10000 });
    await page.getByTestId("orderflow-view-toggle").getByRole("button", { name: "Footprint" }).click();
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
  });

  test("cell mode select renders and switching keeps footprint", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_OPEN) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_LOADED) });
    });
    await page.goto("/orderflow");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
    const cellMode = page.getByLabel("Cell mode");
    await expect(cellMode).toBeVisible();
    await cellMode.selectOption("delta");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible();
    await cellMode.selectOption("total");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible();
    await cellMode.selectOption("split");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible();
  });

  test("mobile viewport renders page and stats table without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await baseSetup(page);
    await page.route(apiRoute("orderflow/status"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STATUS_OPEN) });
    });
    await page.route(apiRoute("orderflow/session"), async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SESSION_LOADED) });
    });
    await page.goto("/orderflow");
    await expect(page.getByTestId("orderflow-footprint-canvas")).toBeVisible({ timeout: 10000 });
    // stats table may be hidden on mobile? In page, FootprintStatsTable shown when view footprint && model(). On mobile compact true, canvas still; stats table rendered? Line 539 Show when view footprint && model() -> yes regardless compact. Good.
    await expect(page.getByTestId("orderflow-stats-table")).toBeVisible({ timeout: 10000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
