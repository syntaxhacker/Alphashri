/**
 * Index Report alert drawer (`report-alert-panel`) at 1600×1000 and
 * 390×844, plus EOD history.
 *
 * Reuses the shared nifty-report mocks (`setupApiMocks`, `loginAsTestUser`,
 * `setupNiftyReportMocks`) and `apiRoute` from `tests/mocks/`, following the
 * patterns in `tests/e2e/nifty-report.spec.ts`.
 *
 * The drawer is a non-modal fixed panel portalled to `document.body`, opened
 * from `[data-testid="nifty-alerts-button"]` in the report toolbar.
 */
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser, setupNiftyReportMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";

const ALERT_DATE = "2026-10-10";

/** 10s chain summary poll — the live OI strip's only source. Without this mock
 * the strip stays empty, so the live drawer can never show `nifty-10s-strip`. */
const chain10sSummary = {
  date: "2026-10-12",
  count: 3,
  summary: [
    { t: "2026-10-12T09:16:00+05:30", spot: 22310, ce_oi: 1_000_000, pe_oi: 900_000, ce_vol: 1_200, pe_vol: 1_100 },
    { t: "2026-10-12T09:17:00+05:30", spot: 22325, ce_oi: 1_010_000, pe_oi: 895_000, ce_vol: 1_400, pe_vol: 1_300 },
    { t: "2026-10-12T09:18:00+05:30", spot: 22340, ce_oi: 1_020_000, pe_oi: 890_000, ce_vol: 1_600, pe_vol: 1_500 },
  ],
};

/** Flow tape for the live chart — `buildFlowSeries` turns `call_doi`/`put_doi`
 *  rows into cumulative-flow points, which makes `nifty-flowchart` render
 *  instead of `nifty-flowchart-empty`. */
const niftyTape = {
  date: "2026-10-12",
  interval_sec: 60,
  rows: [
    { t: "09:16", spot: 22310, call_doi: 1_000_000, put_doi: 900_000, net_gex: 12 },
    { t: "09:17", spot: 22325, call_doi: 1_010_000, put_doi: 895_000, net_gex: -8 },
    { t: "09:18", spot: 22340, call_doi: 1_020_000, put_doi: 890_000, net_gex: 5 },
  ],
};

/** One recorded setup-arming event (shape: NiftyArmingEvent). */
const armingEvent = {
  id: `arm:${ALERT_DATE}:10:00`,
  date: ALERT_DATE,
  t: `${ALERT_DATE}T10:00:00+05:30`,
  score: 8,
  max: 13,
  reasons: ["puts sold", "pressure up"],
  spot: 22350,
  phase: "historical",
};

/** One recorded fast move (shape: NiftyBlast). */
const fastBlast = {
  kind: "oi",
  t: `${ALERT_DATE}T10:15:00+05:30`,
  side: "CE",
  delta: 5,
  label: "CE OI +5M / 10s",
  detail: "22,700 CE build",
  severity: "alert",
  bias: "bull",
};

async function setupLivePage(page: Page, width: number, height: number) {
  // Flow tape — NIFTY live fetches GET /api/reports/nifty/tape (no date).
  await page.route(apiRoute("reports/nifty/tape"), async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/reports/nifty/tape") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(niftyTape),
      });
    } else {
      await route.fallback();
    }
  });

  await page.route(apiRoute("reports/nifty/chain10s"), async (route) => {
    const url = route.request().url();
    if (!url.includes("summary=1")) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(chain10sSummary),
    });
  });

  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupNiftyReportMocks(page);
  await page.setViewportSize({ width, height });
  await page.goto("/report/index");
  await page.waitForSelector('[data-testid="nifty-report-panel"]', { timeout: 10000 });
}

/** Opens the report, switches to EOD for ALERT_DATE and reloads, mirroring
 * the existing EOD test pattern in nifty-report.spec.ts. */
async function openEodReport(page: Page) {
  // Recorded EOD history — registered before goto so the handlers are in place
  // when the drawer mounts; later registration wins over the base mocks'
  // reports/nifty fallback.
  await page.route(apiRoute("reports/nifty/arming"), async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("date") === ALERT_DATE) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ date: ALERT_DATE, count: 1, events: [armingEvent] }),
      });
    } else {
      await route.fallback();
    }
  });

  await page.route(apiRoute("reports/nifty/blasts"), async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("date") === ALERT_DATE && params.get("lookback_min") === "1440") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ blasts: [fastBlast] }),
      });
    } else {
      await route.fallback();
    }
  });

  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupNiftyReportMocks(page);
  await page.goto("/report/index");
  await page.waitForSelector('[data-testid="nifty-report-panel"]', { timeout: 10000 });

  await page.locator('[data-testid="nifty-mode-toggle"]').getByRole("button", { name: "EOD" }).click();
  const dateInput = page.locator('[data-testid="nifty-date-input"]');
  await expect(dateInput).toBeVisible();

  const eodRequest = page.waitForRequest((req) => {
    const url = new URL(req.url());
    return url.pathname === "/api/reports/nifty" && url.searchParams.get("date") === ALERT_DATE;
  });
  await dateInput.fill(ALERT_DATE);
  await eodRequest;

  // Re-run the load for the chosen date (the date-change auto-load can be
  // aborted by the mode-change context reset).
  await page.locator('[data-testid="nifty-refresh-button"]').dispatchEvent("click");
  await expect(page.locator('[data-testid="nifty-stat-strip"]')).toBeVisible({ timeout: 10000 });
}

test.describe("Index Report - alert panel", () => {
  test("@smoke 1600 live: drawer opens with live flow, strip, chart, PRE line and filters", async ({
    page,
  }) => {
    await setupLivePage(page, 1600, 1000);

    await page.locator('[data-testid="nifty-alerts-button"]').click();

    const panel = page.locator('[data-testid="report-alert-panel"]');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("role", "dialog");

    // Live flow block is always rendered; strip/chart need feed points.
    await expect(page.locator('[data-testid="report-alert-flow"]')).toBeVisible();
    await expect(page.locator('[data-testid="nifty-10s-strip"]')).toBeVisible();
    // With the flow tape mocked, the chart renders (not the empty placeholder).
    await expect(page.locator('[data-testid="nifty-flowchart"]')).toBeVisible();
    await expect(page.locator('[data-testid="nifty-flowchart-empty"]')).toBeHidden();

    // PRE arming line is always rendered (empty/quiet state included).
    await expect(page.locator('[data-testid="report-alert-premove"]')).toBeVisible();

    // Filter buttons + count.
    for (const id of [
      "report-alert-filter-all",
      "report-alert-filter-arming",
      "report-alert-filter-oi",
      "report-alert-filter-fast",
    ]) {
      await expect(page.locator(`[data-testid="${id}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="report-alert-count"]')).toBeVisible();

    // Arming filter hides the OI/Fast sections but keeps the flow block.
    await page.locator('[data-testid="report-alert-filter-arming"]').click();
    await expect(page.locator('[data-testid="report-alert-section-arming"]')).toBeVisible();
    await expect(page.locator('[data-testid="report-alert-section-oi"]')).toBeHidden();
    await expect(page.locator('[data-testid="report-alert-section-fast"]')).toBeHidden();
    await expect(page.locator('[data-testid="report-alert-flow"]')).toBeVisible();
  });

  test("390 live: drawer opens narrow with flow visible and no horizontal overflow", async ({
    page,
  }) => {
    await setupLivePage(page, 390, 844);

    await page.locator('[data-testid="nifty-alerts-button"]').click();

    await expect(page.locator('[data-testid="report-alert-panel"]')).toBeVisible();
    await expect(page.locator('[data-testid="report-alert-flow"]')).toBeVisible();

    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
  });

  test("EOD history: recorded arming log and fast moves show in the drawer", async ({ page }) => {
    await openEodReport(page);

    await page.locator('[data-testid="nifty-alerts-button"]').click();
    await expect(page.locator('[data-testid="report-alert-panel"]')).toBeVisible();

    await expect(page.locator('[data-testid="report-alert-source"]')).toHaveText(`Recorded ${ALERT_DATE}`);

    await expect(page.locator('[data-testid="report-alert-arming-row"]')).toBeVisible();
    await expect(page.locator('[data-testid="report-alert-fast-row"]')).toBeVisible();
  });
});
