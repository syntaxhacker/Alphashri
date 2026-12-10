import { test, expect } from "@playwright/test";
import { setupApiMocks, loginAsTestUser, setupNiftyReportMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

async function setupNiftyReportPage(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupNiftyReportMocks(page);
  await page.goto("/report/index");
  await page.waitForSelector('[data-testid="nifty-report-panel"]', { timeout: 10000 });
}

// Chain-backed tape for the ΔOI heatmap, mirroring report-detail.spec.ts's
// tapeFixture: same strikes as mockNiftyReport, per-frame chain tuples so the
// heatmap read line has real extremes. Without this route the desktop rail
// renders its honest empty state (no recorder tape in CI), not doi-heatmap.
const HEATMAP_STRIKES = [22_100, 22_200, 22_300, 22_400, 22_500];

function heatmapTapeFixture() {
  const rows = Array.from({ length: 46 }, (_, i) => {
    const minute = 15 + i;
    const t = `${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    const spot = 22_300 + i * 1.4;
    const chain = Object.fromEntries(
      HEATMAP_STRIKES.map((strike, k) => {
        const distance = Math.abs(strike - spot) / 50;
        const wave = Math.round(Math.sin((i + k) / 2.2) * 420);
        return [
          String(strike),
          [
            Math.max(8, 180 - Math.abs(strike - spot) * 0.5),
            Math.max(8, 170 - Math.abs(strike - spot) * 0.45),
            1_600 + i * 16 + k * 90 + wave,
            2_100 + i * 10 + (4 - k) * 110 + distance * 40 - wave,
            400 + i * 3,
            500 + i * 2,
          ],
        ];
      }),
    );
    return {
      t,
      spot,
      atm_strike: 22_400,
      max_pain: 22_400,
      flip: 22_350,
      walls: { call: 22_500, put: 22_200 },
      chain,
    };
  });
  return { date: "2026-10-12", interval_sec: 60, rows };
}

test.describe("Index Report - Live mode", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(apiRoute("reports/nifty/tape"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(heatmapTapeFixture()),
      });
    });
    await setupNiftyReportPage(page);
  });

  test("@smoke live mode renders stat strip + chart + ΔOI heatmap from mock", async ({ page }) => {
    const strip = page.locator('[data-testid="nifty-stat-strip"]');
    await expect(strip).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="nifty-stat-spot"]')).toContainText("22,363.35");
    await expect(page.locator('[data-testid="nifty-stat-pcr-oi"]')).toContainText("0.60");
    await expect(page.locator('[data-testid="nifty-stat-pcr-vol"]')).toContainText("1.21");
    await expect(page.locator('[data-testid="nifty-stat-max-pain"]')).toContainText("22,400");

    await expect(page.locator('[data-testid="nifty-chart-wrap"]')).toBeVisible();

    // Desktop rail is heatmap-only since #611: the OI table no longer renders
    // there (it lives in the mobile slot + expanded drawer). The read line is
    // the strike-content surface now: extremes read "▲ +X @STRIKE HH:MM · ▼ …".
    await expect(page.getByTestId("doi-heatmap")).toBeVisible();
    await expect(page.getByTestId("doi-heatmap-title")).toContainText("ΔOI heatmap");
    const read = page.getByTestId("doi-heatmap-read");
    await expect(read).toBeVisible();
    await expect(read).toContainText(/▲|▼/);
    await expect(read).toContainText(/@22,\d{3}/);
    await page.getByTestId("doi-heatmap-mode-since").click();
    await expect(page.getByTestId("doi-heatmap-mode-since")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(read).toBeVisible();
  });
});

test.describe("Index Report - EOD mode", () => {
  test.beforeEach(async ({ page }) => {
    await setupNiftyReportPage(page);
  });

  test("EOD mode: pick date and reload renders the EOD report", async ({ page }) => {
    await expect(page.locator('[data-testid="nifty-stat-strip"]')).toBeVisible({
      timeout: 10000,
    });

    await page
      .locator('[data-testid="nifty-mode-toggle"]')
      .getByRole("button", { name: "EOD" })
      .click();
    const dateInput = page.locator('[data-testid="nifty-date-input"]');
    await expect(dateInput).toBeVisible();

    // Picking a date must make the code build the by-date EOD URL.
    const eodRequest = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return (
        url.pathname === "/api/reports/nifty" &&
        url.searchParams.get("date") === "2026-10-10"
      );
    });
    await dateInput.fill("2026-10-10");
    await eodRequest;

    // The auto-load on a date change can lose a race with the mode-change
    // context reset; the Refresh control re-runs the load for the chosen date.
    await page.locator('[data-testid="nifty-refresh-button"]').dispatchEvent("click");

    // The old nifty-timeline items were removed with the React report. EOD now
    // re-renders the same decision strip from the by-date snapshot. The stat
    // cells live behind ALL STATS in the A++ composition.
    const strip = page.locator('[data-testid="nifty-stat-strip"]');
    await expect(strip).toBeVisible({ timeout: 10000 });
    await page.getByTestId("nifty-live-tape-toggle").first().click();
    await expect(page.locator('[data-testid="nifty-stat-spot"]')).toContainText("22,363.35");
    await expect(page.locator('[data-testid="nifty-stat-pcr-oi"]')).toContainText("0.60");
    await expect(page.locator('[data-testid="nifty-stat-max-pain"]')).toContainText("22,400");
  });

  test("missing-date EOD shows error state", async ({ page }) => {
    // Override the EOD endpoint with a 404 non-trading-day AFTER the base mocks
    // (later handlers take priority in Playwright). Mirror the real backend
    // envelope; the fixed-copy banner never renders this detail (console only).
    await page.route(apiRoute("reports/nifty"), async (route) => {
      const url = route.request().url();
      const path = new URL(url).pathname;
      if (path === "/api/reports/nifty" && url.includes("date=")) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({
            detail: {
              is_trading_day: false,
              date: "2026-10-11",
              message: "no Nifty snapshot for 2026-10-11",
            },
          }),
        });
      } else {
        await route.fallback();
      }
    });

    await expect(page.locator('[data-testid="nifty-stat-strip"]')).toBeVisible({
      timeout: 10000,
    });

    await page
      .locator('[data-testid="nifty-mode-toggle"]')
      .getByRole("button", { name: "EOD" })
      .click();
    const dateInput = page.locator('[data-testid="nifty-date-input"]');
    await expect(dateInput).toBeVisible();
    const eodRequest = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return (
        url.pathname === "/api/reports/nifty" &&
        url.searchParams.get("date") === "2026-10-11"
      );
    });
    await dateInput.fill("2026-10-11");
    await eodRequest;

    // Re-run the load for the chosen date (the date-change auto-load can be
    // aborted by the mode-change context reset).
    await page.locator('[data-testid="nifty-refresh-button"]').dispatchEvent("click");

    // Fixed-copy contract (#559): every load failure — including a
    // non-trading-day EOD date — shows the one human banner; the raw
    // backend detail stays in the console, never in rendered copy.
    const banner = page.getByTestId("nifty-report-error");
    await expect(banner).toHaveCount(1);
    await expect(banner).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("nifty-report-error-message")).toHaveText(
      "The report could not be loaded. Try again.",
    );
    await expect(page.getByTestId("nifty-report-error-retry")).toBeVisible();
    await expect(page.getByTestId("nifty-report-empty")).toHaveCount(0);
  });
});

test.describe("Index Report - Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupNiftyReportMocks(page);
  });

  test("sidemenu nav-index-report navigates to the page", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 10000 });

    await page.locator('[data-testid="nav-index-report"]').click();
    await expect(page.locator('[data-testid="nifty-report-panel"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page).toHaveURL(/\/report\/index/);
  });
});
