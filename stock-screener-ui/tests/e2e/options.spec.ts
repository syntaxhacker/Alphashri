import { test, expect } from "@playwright/test";
import { setupApiMocks, loginAsTestUser, setupOptionsMocks } from "../mocks/apiResponses";

// `/options` now mounts the unified workspace; the legacy option view these
// specs exercise is reachable only behind the rollback flag.
const OPTIONS_LEGACY_URL = "/options?legacy=1";

async function setupOptionsPage(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupOptionsMocks(page);
  await page.goto(OPTIONS_LEGACY_URL);
  await page.waitForSelector('[data-testid="options-chain-panel"]', { timeout: 10000 });
}

test.describe("Options View - Navigation and Basic Display", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupOptionsMocks(page);
  });

  test("should navigate to options view via side menu", async ({ page }) => {
    await page.goto("/");
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 10000 });

    await page.locator('[data-testid="nav-options"]').click();
    await expect(page).toHaveURL(/\/options/);
    // The side menu now opens the unified workspace; load the legacy view for
    // the option-view assertions below.
    await page.goto(OPTIONS_LEGACY_URL);
    await expect(page.locator('[data-testid="options-view"]')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-testid="options-nav"]')).toBeVisible();
  });

  test("@smoke should load options view directly from URL", async ({ page }) => {
    await page.goto(OPTIONS_LEGACY_URL);
    await page.waitForSelector('[data-testid="options-view"]', { timeout: 10000 });
    await expect(page.locator('[data-testid="options-view"]')).toBeVisible();
  });

  test("should display option chain panel by default", async ({ page }) => {
    await page.goto(OPTIONS_LEGACY_URL);
    await page.waitForSelector('[data-testid="options-chain-panel"]', { timeout: 10000 });
    await expect(page.locator('[data-testid="options-chain-panel"]')).toBeVisible();
  });
});

test.describe("Options View - Option Chain", () => {
  test.beforeEach(async ({ page }) => {
    await setupOptionsPage(page);
  });

  test("should display underlying and expiry selectors", async ({ page }) => {
    await expect(page.locator('[data-testid="underlying-select"]')).toBeVisible();
    await expect(page.locator('[data-testid="expiry-select"]')).toBeVisible();
  });

  test("@smoke should display chain summary with PCR and Max Pain", async ({ page }) => {
    const summary = page.locator('[data-testid="chain-summary"]');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("PCR");
    await expect(summary).toContainText("Max Pain");
  });

  test("should display option chain table", async ({ page }) => {
    await expect(page.locator('[data-testid="options-chain-table"]')).toBeVisible();

    // Check for some strike prices in the table using data-testid.
    // NOTE: the ATM strike cell also renders an "ATM" badge, so its text
    // content is e.g. "24000ATM" — assert per-cell containment, not exact
    // array equality.
    const strikeCells = page.locator('[data-testid="strike-cell"]');
    await expect(strikeCells.first()).toBeVisible({ timeout: 10000 });
    await expect(strikeCells).toHaveCount(6);

    const strikes = (await strikeCells.allTextContents())
      .map((text) => text.replace("ATM", "").trim())
      .sort();
    expect(strikes).toEqual(["23700", "23800", "23900", "24000", "24100", "24200"]);
    await expect(page.locator('[data-testid="options-chain-atm-badge"]')).toBeVisible();
  });

  test("should open user guide modal", async ({ page }) => {
    await page.locator('[data-testid="open-guide-btn"]').click();
    await expect(page.locator('[data-testid="options-guide-content"]')).toBeVisible({
      timeout: 10000,
    });
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-testid="options-guide-content"]')).not.toBeVisible();
  });

  test("should switch between table and analysis views", async ({ page }) => {
    await page.locator('[data-testid="chain-tab-analysis"]').click();
    await expect(page.locator('[data-testid="oi-analysis"]')).toBeVisible();

    await page.locator('[data-testid="chain-tab-table"]').click();
    await expect(page.locator('[data-testid="options-chain-table"]')).toBeVisible();
  });
});

test.describe("Options View - Filters", () => {
  test.beforeEach(async ({ page }) => {
    await setupOptionsPage(page);
  });

  test("should filter by option type", async ({ page }) => {
    const typeSelect = page.locator('[data-testid="option-type-select"] select');
    await expect(typeSelect).toBeVisible();

    await expect(page.getByText("CALLS (CE)")).toBeVisible();
    await expect(page.getByText("PUTS (PE)")).toBeVisible();

    // A native <select>'s <option> is only "visible" while the popup is open,
    // which Playwright cannot observe — select by label instead of asserting
    // toBeVisible on the option element.
    await typeSelect.selectOption({ label: "Calls" });
    await expect(typeSelect).toHaveValue("CE");
  });
});
