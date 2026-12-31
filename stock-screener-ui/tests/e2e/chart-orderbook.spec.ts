import { expect, test, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupMarketSnapshotMocks,
} from "../mocks/apiResponses";
import { apiRoute, json } from "../mocks/routeHelper";

const AS_OF = "2026-12-31T12:39:58.486+05:30";

const INDIA_ROW = {
  symbol: "RELIANCE",
  name: "Reliance Industries",
  sector: "Energy",
  close: 1216.0,
  change: 0.91,
  relative_volume: 1.4,
  market_cap_cr: 1900000,
  cap_tier: "large",
  rsi: 58,
  adx: 24,
  pos_52w: 0.72,
  fno: true,
  etf: false,
  exchange: "NSE",
};

const US_ROW = {
  symbol: "AAPL",
  name: "Apple Inc",
  sector: "Technology",
  exchange: "NASDAQ",
  close: 189.5,
  change: 0.8,
  relative_volume: 1.4,
  marketCapUsdB: 2950,
  cap_tier: "large",
  rsi: 61,
  adx: 26,
  pos_52w: 0.87,
  fno: false,
  etf: false,
  currency: "USD",
};

const DEPTH_OK = {
  symbol: "RELIANCE",
  instrument_key: "NSE_EQ|INE002A01018",
  source: "upstox_v3_quotes",
  as_of: AS_OF,
  latency_seconds: null,
  delayed: false,
  delay_label: "live",
  market_state: "open",
  depth_levels: 5,
  bids: [
    { price: 1215.7, quantity: 676, orders: 3 },
    { price: 1215.6, quantity: 1420, orders: 7 },
    { price: 1215.5, quantity: 2250, orders: 11 },
    { price: 1215.4, quantity: 3100, orders: 14 },
    { price: 1215.3, quantity: 4900, orders: 19 },
  ],
  asks: [
    { price: 1216.0, quantity: 41, orders: 2 },
    { price: 1216.1, quantity: 880, orders: 5 },
    { price: 1216.2, quantity: 1740, orders: 9 },
    { price: 1216.3, quantity: 2600, orders: 12 },
    { price: 1216.4, quantity: 3800, orders: 16 },
  ],
  ltp: 1216.0,
  prev_close: 1205.0,
  total_buy_quantity: 544165,
  total_sell_quantity: 623798,
  circuit_status: "none",
  cached: false,
  cache_age_seconds: 0,
};

type DepthVariant = "ok" | "empty" | "error" | "hold";

interface DepthControl {
  release: () => void;
  depthRequests: () => number;
}

/** Isolate the page from live API calls; only the depth route varies per test. */
async function setup(page: Page, variant: DepthVariant, rows: unknown[] = [INDIA_ROW]): Promise<DepthControl> {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__E2E_MOCK_MARKET_OPEN__ = true;
  });
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupMarketSnapshotMocks(page, { rows, recomputeFacets: true });
  await page.route(apiRoute("chart-patterns/patterns/lookup"), (route) =>
    route.fulfill(json({ timeframe: "1D", session: "2026-12-31", source: "stored", items: [] })),
  );

  let count = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  await page.route(apiRoute("chart/depth/**"), async (route) => {
    count += 1;
    if (variant === "hold") await gate;
    if (variant === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          detail: { code: "upstream_unavailable", message: "Live order-book depth is unavailable right now." },
        }),
      });
      return;
    }
    const body = variant === "empty" ? { ...DEPTH_OK, bids: [], asks: [], total_buy_quantity: 0, total_sell_quantity: 0 } : DEPTH_OK;
    await route.fulfill(json(body));
  });

  return { release: () => release(), depthRequests: () => count };
}

async function openOrderBook(page: Page, symbol = "RELIANCE") {
  await page.goto("/?tab=market");
  await expect(page.getByTestId(`market-row-${symbol}`)).toBeVisible();
  await page.getByTestId(`symbol-orderbook-${symbol}`).first().click();
}

test("loaded order book shows the 5-level ladder, aggregates and provenance", async ({ page }) => {
  await setup(page, "ok");
  await openOrderBook(page);

  const panel = page.getByTestId("chart-orderbook-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("symbol-dock")).toHaveAttribute("data-mode", "orderbook");
  await expect(page.getByTestId("chart-orderbook-ltp")).toContainText("₹1,216.00");
  await expect(page.getByTestId("chart-orderbook-change")).toContainText("+0.91%");
  await expect(page.getByTestId("chart-orderbook-best-bid")).toContainText("₹1,215.70");
  await expect(page.getByTestId("chart-orderbook-best-ask")).toContainText("₹1,216.00");
  await expect(page.getByTestId("chart-orderbook-spread")).toContainText("₹0.30");
  await expect(page.getByTestId("chart-orderbook-bid-share")).toContainText("46.6%");
  await expect(page.getByTestId("book-ask-level-5")).toBeVisible();
  await expect(page.getByTestId("book-bid-level-5")).toBeVisible();
  await expect(page.getByTestId("book-sell-queue-caveat")).toContainText(
    "Resting sell queue (not derivative shorts)",
  );
  await expect(page.getByTestId("chart-orderbook-imbalance")).toContainText("5.44 L");
  await expect(page.getByTestId("chart-orderbook-imbalance")).toContainText("6.24 L");
  await expect(page.getByTestId("chart-orderbook-source")).toContainText("upstox_v3_quotes");
  await expect(page.getByTestId("chart-orderbook-asof")).toContainText("31 Dec, 12:39 IST");
  await expect(page.getByTestId("chart-orderbook-poll")).toContainText("5s poll");
});

test("loading state is web-first asserted while the depth request is held", async ({ page }) => {
  const control = await setup(page, "hold");
  try {
    await openOrderBook(page);
    await expect(page.getByTestId("chart-orderbook-loading")).toBeVisible();
    await expect(page.getByTestId("chart-orderbook-ladder")).toHaveCount(0);
    control.release();
    await expect(page.getByTestId("chart-orderbook-ladder")).toBeVisible();
    await expect(page.getByTestId("chart-orderbook-loading")).toHaveCount(0);
  } finally {
    control.release();
  }
});

test("upstream error surfaces a retry without an empty book", async ({ page }) => {
  await setup(page, "error");
  await openOrderBook(page);

  await expect(page.getByTestId("chart-orderbook-error")).toBeVisible();
  await expect(page.getByTestId("chart-orderbook-error")).toContainText(
    "Live order-book depth is unavailable right now.",
  );
  await expect(page.getByTestId("chart-orderbook-ladder")).toHaveCount(0);
  await expect(page.getByTestId("chart-orderbook-retry")).toBeVisible();
});

test("empty book is distinct from an upstream error", async ({ page }) => {
  await setup(page, "empty");
  await openOrderBook(page);

  await expect(page.getByTestId("chart-orderbook-empty")).toBeVisible();
  await expect(page.getByTestId("chart-orderbook-error")).toHaveCount(0);
  await expect(page.getByTestId("chart-orderbook-ladder")).toHaveCount(0);
});

test("US listings never offer or request the order book", async ({ page }) => {
  const control = await setup(page, "ok", [US_ROW]);
  await page.goto("/?tab=market");
  await expect(page.getByTestId("market-row-AAPL")).toBeVisible();
  await expect(page.getByTestId("symbol-orderbook-AAPL")).toHaveCount(0);
  await page.getByTestId("market-chart-AAPL").first().click();
  await expect(page).toHaveURL(/\/chart\/AAPL\?market=usa/);
  await expect(page.getByTestId("chart-orderbook-panel")).toHaveCount(0);
  expect(control.depthRequests()).toBe(0);
});
