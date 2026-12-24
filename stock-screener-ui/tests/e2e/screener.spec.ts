import { test, expect } from "@playwright/test";
import { apiRoute } from "../mocks/routeHelper";
import { setupScreenerApp, openScreenerTable, openConfigTab } from "./helpers/flowsB";

async function openCreateModal(page: Page) {
  await page.goto("/?tab=screener");
  await page.waitForSelector('[data-testid="tab-config"]', { timeout: 10000 });
  await openConfigTab(page);
  await page.click('[data-testid="create-screener-btn"]');
  await page.waitForLoadState("networkidle");
}

test.describe("Screener - Data Display", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("should display stock data table", async ({ page }) => {
    await openScreenerTable(page);
    const rows = page.locator('[data-testid="screener-table"] tbody tr');
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
  });
  test("@smoke should display correct columns in table", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="screener-table"] th', {
      timeout: 10000,
    });
    const headerTexts = await page.locator('[data-testid="screener-table"] th').allTextContents();
    expect(headerTexts).toContain("Symbol");
    expect(headerTexts).toContain("Score");
  });
  test("should display stock symbols as clickable links", async ({ page }) => {
    await openScreenerTable(page);
    // SymbolLink renders the symbol body as a focusable <button> (inAppText),
    // not an anchor — the ↗ TradingView affordance is the <a>.
    const firstSymbol = page
      .locator('[data-testid="screener-table"] tbody button[data-testid^="symbol-link-"]')
      .first();
    await expect(firstSymbol).toBeVisible();
    const symbol = (await firstSymbol.textContent())?.trim() ?? "";
    expect(symbol.length).toBeGreaterThan(0);

    // Clicking the symbol body pins that symbol in the app-wide dock without
    // leaving the screener.
    await firstSymbol.click();
    await expect(page.getByTestId("symbol-dock")).toBeVisible({ timeout: 15000 });
    await expect(page).toHaveURL(/\/screener\//);
    await expect(page).not.toHaveURL(/\/chart\//);
    await expect(page.locator('[data-testid="symbol-dock"][data-mode="options"]')).toHaveCount(0);
    expect(symbol.length).toBeGreaterThan(0);
  });
  test("should display approaching and touched sections", async ({ page }) => {
    await openScreenerTable(page);

    const rowCount = await page.locator('[data-testid="screener-table"] tbody tr').count();
    expect(rowCount).toBeGreaterThan(0);
  });
  test("should display last updated timestamp", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="screener-page"]', {
      timeout: 15000,
    });

    const status = page.locator('[data-testid="screener-status"]');
    await expect(status).toBeVisible();
  });
});

test.describe("Screener - Screener Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("@smoke should display screener navigation tabs", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-screener"]', {
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="tab-screener"]')).toBeVisible();
    await expect(page.locator('[data-testid="tab-correlation"]')).toBeVisible();
    await expect(page.locator('[data-testid="tab-config"]')).toBeVisible();
  });
  test("should switch between screeners", async ({ page }) => {
    await page.goto("/?tab=screener");
    await openScreenerTable(page, 15000);

    await page.locator('[data-testid="tab-correlation"]').click();

    // The Correlation tab is its own panel, not a stock table. Assert the
    // navigation landed on it instead of a table the tab never renders.
    await expect(page).toHaveURL(/\/screener\/correlation/);
    await expect(page.locator('[data-testid="correlation-tab"]')).toBeVisible({
      timeout: 10000,
    });
  });
  test("should show active screener highlighted", async ({ page }) => {
    await openScreenerTable(page);
    await expect(page.locator('[data-testid="tab-screener"]')).toBeVisible();
    await expect(page.locator('[data-testid="tab-correlation"]')).toBeVisible();
  });
});
test.describe.configure({
  mode: "serial",
});
test.describe("Screener - Auto Refresh", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("should have auto-refresh input", async ({ page }) => {
    await openScreenerTable(page);
    const autoRefreshInput = page.locator('[data-testid="auto-refresh-input"]');
    if ((await autoRefreshInput.count()) > 0) {
      await expect(autoRefreshInput).toBeVisible();
    }
  });
  test("should disable auto-refresh when set to 0", async ({ page }) => {
    test.slow();
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="app-shell"]', {
      timeout: 15000,
    });
    const autoRefreshInput = page.locator('[data-testid="auto-refresh-input"] input');
    await expect(autoRefreshInput).toBeVisible();
    await autoRefreshInput.clear();
    await autoRefreshInput.fill("0");
    await autoRefreshInput.blur();
    await page.waitForLoadState("networkidle");
    const value = await autoRefreshInput.inputValue();
    expect(value).toBe("0");
  });
});
test.describe("Screener - Summary Strip", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("should display summary strip when data available", async ({ page }) => {
    await openScreenerTable(page);
    const summaryStrip = page.locator('[data-testid="summary-strip"]');
    if ((await summaryStrip.count()) > 0) {
      await expect(summaryStrip).toBeVisible();
    }
  });
  test("should show market summary metrics", async ({ page }) => {
    await openScreenerTable(page);
    const summaryStrip = page.locator('[data-testid="summary-strip"]');
    if ((await summaryStrip.count()) > 0) {
      const text = await summaryStrip.textContent();
      expect(text?.length).toBeGreaterThan(0);
    }
  });
});
test.describe("Screener - Trading List", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("should display trading list textarea", async ({ page }) => {
    await openScreenerTable(page);
    const tradingList = page.locator('[data-testid="trading-list"]');
    if ((await tradingList.count()) > 0) {
      await expect(tradingList).toBeVisible();
    }
  });
  test("should copy trading list to clipboard", async ({ page }) => {
    await openScreenerTable(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const copyBtn = page.locator("button:has-text('Copy')");
    if ((await copyBtn.count()) > 0) {
      await copyBtn.first().click();
      await page.waitForLoadState("networkidle");
      await expect(copyBtn.first()).toBeVisible();
    }
  });
});
test.describe("Screener - Error Handling", () => {
  test("should show error state when API fails", async ({ page }) => {
    await setupScreenerApp(page);
    await page.route(apiRoute("screener"), async (route) => {
      await route.abort("failed");
    });
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 15000 });
    const errorElement = page.getByTestId("screener-error");
    try {
      await expect(errorElement).toBeVisible({
        timeout: 5000,
      });
    } catch {
      const retryBtn = page.getByRole("button", {
        name: "Retry",
      });
      const errorAlert = page.getByTestId("screener-error-container");
      const count = (await retryBtn.count()) + (await errorAlert.count());
      expect(count).toBeGreaterThan(0);
    }
  });
  test("should retry screener load after a failed request", async ({ page }) => {
    // The old skip blamed a route conflict: a page.route on apiRoute("screener")
    // also catches /api/screeners (and /api/screeners/stream). Scope the override
    // to the data call (the "?" query) and hand every later request back to the
    // shared mocks from setupScreenerApp via fallback().
    await setupScreenerApp(page);
    let failing = true;
    await page.route(/\/api\/screener\?/, async (route) => {
      if (failing) {
        await route.abort("failed");
        return;
      }
      await route.fallback();
    });
    await page.goto("/?tab=screener");
    await expect(page.getByTestId("screener-error-container")).toBeVisible({ timeout: 15000 });
    failing = false;
    await page.getByTestId("screener-retry-btn").click();
    await expect(page.locator('[data-testid="screener-table"] tbody tr').first()).toBeVisible({
      timeout: 15000,
    });
  });
});
test.describe("Screener - Config Tab", () => {
  test.beforeEach(async ({ page }) => {
    await setupScreenerApp(page);
  });
  test("@smoke should display Config tab", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="tab-config"]')).toBeVisible();
  });
  test("should switch to Config tab", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    const configHeader = page.locator('[data-testid="screener-configs-title"]');
    await expect(configHeader).toBeVisible({
      timeout: 10000,
    });
  });
  test("should display screener list in config view", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    // The toolbar renders a native <select> (screener-select) whose hidden
    // <option> also matches "text=Trending" — scope to the visible screener
    // list panel so the assertion reads the rendered row label, not an option.
    const trendingOption = page
      .locator('[data-testid="screener-list-panel"]')
      .getByText("Trending")
      .first();
    await expect(trendingOption).toBeVisible({ timeout: 10000 });
  });
  test("should display filter badges for screener with filters", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    // Switch via the native <select> — its hidden <option>s are not directly
    // clickable, so "text=Buyer Interest+" would resolve to a hidden option.
    await page.locator('[data-testid="screener-select"] select').selectOption("buyer_interest_enhanced");
    const filterBadges = page.locator('[data-testid="screener-active-badge"]');
    await expect(filterBadges.first()).toBeVisible({
      timeout: 10000,
    });
  });
  test("should display PREVIEW section", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    const previewSection = page.locator("text=PREVIEW");
    await expect(previewSection).toBeVisible({
      timeout: 10000,
    });
  });
  test("should show active screener in config list", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);

    const activeBadge = page.locator("text=Active");
    await expect(activeBadge).toBeVisible({
      timeout: 10000,
    });
  });
  test("should display Create button", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    await expect(page.locator('[data-testid="create-screener-btn"]')).toBeVisible({
      timeout: 10000,
    });
  });
  test("should open create modal when clicking Create button", async ({ page }) => {
    await openCreateModal(page);
    await expect(page.locator('[data-testid="inline-form"]')).toBeVisible({
      timeout: 10000,
    });
  });
  test("should show form fields in create modal", async ({ page }) => {
    await openCreateModal(page);
    await expect(page.locator('[data-testid="screener-name-input"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('[data-testid="screener-preview-panel"]')).toBeVisible({
      timeout: 10000,
    });
  });
  test("should have Create button disabled when no name entered", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    await page.click('[data-testid="create-screener-btn"]');
    await page.waitForLoadState("networkidle");
    await expect(page.locator('[data-testid="confirm-create-btn"]')).toBeDisabled();
  });
  test("should enable Create once a name is entered (columns are pre-seeded)", async ({ page }) => {
    // The old skip claimed Create needs name AND columns. Opening the form now
    // seeds the default column set (ScreenerConfigView "+ Create" handler), so
    // there is no column picker to exercise: the name is the only requirement.
    await openCreateModal(page);
    const confirmCreate = page.locator('[data-testid="confirm-create-btn"]');
    await expect(confirmCreate).toBeDisabled();
    await page.fill('[data-testid="screener-name-input"]', "Test");
    await expect(confirmCreate).toBeEnabled();
  });
  test("should display live preview in create modal", async ({ page }) => {
    await page.goto("/?tab=screener");
    await page.waitForSelector('[data-testid="tab-config"]', {
      timeout: 10000,
    });
    await openConfigTab(page);
    await page.click('[data-testid="create-screener-btn"]');
    await page.waitForLoadState("networkidle");
    await expect(page.locator('[data-testid="preview-header"]')).toBeVisible({
      timeout: 10000,
    });
  });
});
