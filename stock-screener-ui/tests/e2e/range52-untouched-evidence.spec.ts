import { expect, test, type Page } from "@playwright/test";
import { loginAsTestUser, setupApiMocks, setupUserConfigMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

const SHOT_DIR = "docs/screenshots/range52-lab";

// Real NSE tickers/companies with deterministic mock values (route-mocked
// snapshot/bulk), matching range52-evidence.spec.ts symbol-for-symbol.
const SNAPSHOT_ROWS = [
  { symbol: "RELIANCE", name: "Reliance Industries Ltd", sector: "ETF", close: 240, change: 0.5, high: 246, low: 200, pos: 88, toHigh: -2.4, fromLow: 20, cap: 5000 },
  { symbol: "TCS", name: "Tata Consultancy Services Ltd", sector: "Technology", close: 100, change: -0.2, high: 102.5, low: 80, pos: 78, toHigh: -2.49, fromLow: 25, cap: 1000 },
  { symbol: "INFY", name: "Infosys Ltd", sector: "Energy", close: 50, change: 1.0, high: 51.6, low: 40, pos: 62, toHigh: -3.13, fromLow: 25, cap: 800 },
  { symbol: "HDFCBANK", name: "HDFC Bank Ltd", sector: "ETF", close: 1000, change: 0.1, high: 1010, low: 995, pos: 33, toHigh: -1.0, fromLow: 0.5, cap: 2000 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", close: 200, change: 0.3, high: 210, low: 180, pos: 67, toHigh: -4.8, fromLow: 11.1, cap: 900 },
  { symbol: "ONGC", name: "ONGC Ltd", sector: "Energy", close: 260, change: 0.8, high: 270, low: 220, pos: 72, toHigh: -3.7, fromLow: 18.2, cap: 1200 },
  { symbol: "COALINDIA", name: "Coal India Ltd", sector: "Energy", close: 400, change: 0.2, high: 420, low: 350, pos: 58, toHigh: -4.8, fromLow: 14.3, cap: 3000 },
  { symbol: "TATAPOWER", name: "Tata Power Ltd", sector: "Materials", close: 150, change: 0.4, high: 180, low: 120, pos: 50, toHigh: -16.7, fromLow: 25, cap: 600 },
  { symbol: "ITC", name: "ITC Ltd", sector: "FMCG", close: 420, change: 0.8, high: 440, low: 350, pos: 78, toHigh: -4.5, fromLow: 20, cap: 4500 },
  { symbol: "TITAN", name: "Titan Company Ltd", sector: "Consumer Durables", close: 3300, change: -0.6, high: 3600, low: 2700, pos: 62, toHigh: -8.3, fromLow: 22.2, cap: 3000 },
  { symbol: "SUNPHARMA", name: "Sun Pharmaceutical Industries Ltd", sector: "Pharma", close: 1650, change: 1.4, high: 1720, low: 1300, pos: 83, toHigh: -4.1, fromLow: 26.9, cap: 2500 },
  { symbol: "POWERGRID", name: "Power Grid Corporation of India Ltd", sector: "Power", close: 290, change: 0.3, high: 305, low: 240, pos: 77, toHigh: -4.9, fromLow: 20.8, cap: 2200 },
];

function snapshotBody() {
  const rows = SNAPSHOT_ROWS.map((s) => ({
    symbol: s.symbol,
    name: s.name,
    sector: s.sector,
    exchange: "NSE",
    currency: "INR",
    close: s.close,
    change: s.change,
    high_52w: s.high,
    low_52w: s.low,
    pos_52w: s.pos,
    to_52w_high_pct: s.toHigh,
    from_52w_low_pct: s.fromLow,
    market_cap_cr: s.cap,
    cap_tier: "large",
    volume: 1000,
    avg_volume: 1000,
    fno: false,
    etf: s.symbol.includes("ETF"),
  }));
  return JSON.stringify({ as_of: "2026-12-04T09:15:00+05:30", universe: "all_equity", total: rows.length, update_mode: "intraday", rows });
}

async function setup(page: Page, bulkRows: Record<string, any>) {
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  await page.route(apiRoute("market/snapshot"), (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: snapshotBody() }),
  );
  await page.route(/levels\/bulk\/week52/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ as_of: "2026-12-04", source_hash: "x", rows: bulkRows }) }),
  );
  await page.goto("/screener?view=vis&vis=range52");
  await expect(page.getByTestId("range52-view")).toBeVisible({ timeout: 30000 });
}

/**
 * The touch rail auto-reveals its active chip, so clicking a mid-rail chip
 * strands the first chips out of the 390 frame (first chip clipped).
 * Reset the rail to its start after all interactions, immediately before
 * capture, and wait for the left-cue gutter to clear. Mirrors
 * range52-evidence.spec.ts `resetTouchRail`.
 */
async function resetTouchRail(page: Page): Promise<void> {
  await page.getByTestId("range52-touch-selector").evaluate((el) => {
    el.scrollLeft = 0;
  });
  await expect(page.getByTestId("range52-touch-scroll-left")).toHaveCount(0, { timeout: 5_000 });
}

test.describe("range52 untouched/30d+ evidence", () => {
  for (const vp of [{ width: 1600, height: 1000 }, { width: 390, height: 844 }]) {
    test(`untouched ${vp.width}`, async ({ page }) => {
      await page.setViewportSize(vp);
      // Bulk empty => no dated touch for any row: the date-window taxonomy
      // (b9e951c5) names that population "undated" (was "untouched").
      await setup(page, {});
      await page.getByTestId("range52-touch-selector").locator('button[data-value="undated"]').click();
      await page.waitForTimeout(500);
      if (vp.width === 390) {
        await resetTouchRail(page);
      }
      await page.screenshot({ path: `${SHOT_DIR}/range52-timeline-untouched-${vp.width}x${vp.height}.png` });
    });

    test(`30d+ ${vp.width}`, async ({ page }) => {
      await page.setViewportSize(vp);
      const bulkRows: Record<string, any> = {};
      for (const s of ["RELIANCE", "TCS", "INFY", "TITAN", "SUNPHARMA"]) {
        bulkRows[s] = { high: SNAPSHOT_ROWS.find((r) => r.symbol === s)!.high, low: SNAPSHOT_ROWS.find((r) => r.symbol === s)!.low, close: SNAPSHOT_ROWS.find((r) => r.symbol === s)!.close, days_ago: 40, low_days_ago: 5, high_touches: 1, low_touches: 1, high_last_touch: "2026-10-20", low_last_touch: "2026-11-25" };
      }
      await setup(page, bulkRows);
      // The date-window taxonomy (b9e951c5) names the 30d+ window "older30".
      await page.getByTestId("range52-touch-selector").locator('button[data-value="older30"]').click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOT_DIR}/range52-timeline-30dplus-${vp.width}x${vp.height}.png` });
    });
  }
});
