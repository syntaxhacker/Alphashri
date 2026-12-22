import { test, expect } from "@playwright/test";
import { navigateToPaperTrading, setupPaperTradingTestMocks } from "./helpers/paperTradingHelpers";
import { createLivePosition, mockPositionsRoute } from "./helpers/botHelpers";
import { apiRoute } from "../mocks/routeHelper";

const SEEDED_SYMBOL = "TCS";
const SEEDED_PRICE = 3800;
const STREAMED_PRICE = 3900;

/**
 * One deterministic open position, built from the documented live-position
 * fixture and completed with the fields the positions table reads.
 */
const SEEDED_POSITION = {
  ...createLivePosition({
    symbol: SEEDED_SYMBOL,
    side: "BUY",
    quantity: 10,
    entry_price: 3750,
    current_price: SEEDED_PRICE,
    pnl: 500,
    pnl_pct: 1.33,
  }),
  entry_time: "2026-12-22T09:30:00+05:30",
  margin_used: 50000,
  order_id: "seed-order-1",
  strategy_id: 1,
  strategy_name: "ORB Conservative",
  strategy_type: "ORB",
};

test.describe("Live Price Streaming", () => {
  test.beforeEach(async ({ page }) => {
    // The live-price SSE subscription (and refreshLiveData) only runs while the
    // market is open; pin that so the test is time-of-day independent.
    await page.addInitScript(() => {
      (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    });

    await setupPaperTradingTestMocks(page);

    // The shared paper fixture returns no positions. Seed one through the
    // documented live-position fixture so the price assertion always runs.
    await mockPositionsRoute(page, "paper/positions", [SEEDED_POSITION]);
    await mockPositionsRoute(page, "bots/[a-f0-9-]+/positions", [SEEDED_POSITION]);

    // Controlled SSE stream: repeat the tick for the seeded symbol so it can
    // never race the initial positions fetch that mounts the row. The body is
    // a finite string (Playwright does not deliver an open stream body), and
    // LivePriceUpdater reconnects with backoff, replaying the tick.
    await page.route(apiRoute("paper/live/stream"), async (route) => {
      await route.fulfill({
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
        body:
          "event: connected\ndata: {}\n\n" +
          `event: price\ndata: ${JSON.stringify({
            type: "price",
            instrument_key: "NSE_EQ|INE467B01029",
            symbol: SEEDED_SYMBOL,
            ltp: STREAMED_PRICE,
            ltq: "1",
          })}\n\n`,
      });
    });
  });

  test("should have live price updater component mounted", async ({ page }) => {
    await navigateToPaperTrading(page);

    const updater = page.locator('[data-testid="live-price-updater"]');
    await expect(updater).toBeAttached({ timeout: 10000 });
  });

  test("should update position current_price from live prices", async ({ page }) => {
    await navigateToPaperTrading(page);

    const positionsTable = page.locator('[data-testid="positions-table-container"]');
    await expect(positionsTable).toBeVisible({ timeout: 15000 });

    const row = page.locator('[data-testid^="position-row-"]').first();
    await expect(row).toBeVisible();

    // The seed starts at SEEDED_PRICE; only the streamed tick can produce
    // STREAMED_PRICE in the row. No `if`: a missing row or a missed update
    // fails here instead of passing silently.
    await expect(row).toContainText(`₹${STREAMED_PRICE.toFixed(2)}`, { timeout: 15000 });
  });
});
