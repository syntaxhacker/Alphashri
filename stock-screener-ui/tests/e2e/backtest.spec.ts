import { test, expect } from "@playwright/test";
import { loginAsTestUser } from "../mocks/apiResponses";
import { runBacktest } from "./helpers/flowsB";
import {
  setupFullBacktestMocks,
  mockBacktestStrategies,
  gotoBacktest,
  selectSymbolAndRun,
  selectSymbolFromMultiselect,
  waitForBacktestResult,
} from "./helpers/backtestHelpers";

test.describe("Backtest View - Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await setupFullBacktestMocks(page);
  });

  test("should display symbol multiselect", async ({ page }) => {
    await gotoBacktest(page);
    await expect(page.locator('[data-testid="symbol-multiselect"]')).toBeVisible();
  });

  test("should add symbol to list", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolFromMultiselect(page, "RELIANCE");
    const runBtn = page.locator('[data-testid="run-backtest-btn"]');
    await runBtn.click();
    await expect(page.locator('[data-testid="results-table"]')).toBeVisible({
      timeout: 15000,
    });
  });

  test.beforeEach(async ({ page }) => {
    await loginAsTestUser(page);
    await mockBacktestStrategies(page);
  });

  test("should display strategy config section", async ({ page }) => {
    await gotoBacktest(page);
    await expect(page.locator('[data-testid="strategy-config"]')).toBeVisible();
  });

  test("should display days input", async ({ page }) => {
    await gotoBacktest(page);
    await expect(page.locator('[data-testid="days-input"]')).toBeVisible();
  });

  test("should display include costs checkbox", async ({ page }) => {
    await gotoBacktest(page);
    await expect(page.locator('[data-testid="include-costs-checkbox"]')).toBeVisible();
  });

  test("should have reset option in run menu", async ({ page }) => {
    await gotoBacktest(page);

    await selectSymbolFromMultiselect(page, "RELIANCE");

    const runMenuBtn = page.locator('[data-testid="run-menu-btn"]');
    await expect(runMenuBtn).toBeEnabled({ timeout: 5000 });
    await runMenuBtn.click();

    const resetBtn = page.locator('[data-testid="reset-btn"]');
    await expect(resetBtn).toBeVisible({ timeout: 5000 });
  });
});

test.describe("Backtest View - Run Backtest", () => {
  test.beforeEach(async ({ page }) => {
    await setupFullBacktestMocks(page);
  });

  test("should have run backtest button", async ({ page }) => {
    await gotoBacktest(page);
    await expect(page.locator('[data-testid="run-backtest-btn"]')).toBeVisible();
  });

  test("should run backtest and display results", async ({ page }) => {
    // flowsB.runBacktest defaults to waiting on results-table-wrapper, whose
    // flex-1 height collapses to 0 while Config+Results share the rail
    // equally and the summary (shrink-0, ~324px at the default 440px rail)
    // consumes the Results panel — measured wrapper h=0, table at y≈773 on a
    // 720px viewport. Wait on the summary (the contract every other caller
    // uses), then collapse Config via its real toggle so Results gets the
    // rail height and the table wrapper is genuinely visible.
    await runBacktest(page, "results-summary");
    const configPanel = page.locator('[data-testid="panel-config"]');
    if ((await configPanel.getAttribute("data-open")) === "true") {
      await page.locator('[data-testid="panel-toggle-config"]').click();
      await expect(configPanel).toHaveAttribute("data-open", "false", { timeout: 10000 });
    }
    await expect(page.locator('[data-testid="results-table-wrapper"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="result-row-RELIANCE"]')).toBeVisible({
      timeout: 15000,
    });
  });
});

test.describe("Backtest View - Charts", () => {
  test.beforeEach(async ({ page }) => {
    await setupFullBacktestMocks(page);
  });

  test("should display chart tabs after backtest", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page);
    await waitForBacktestResult(page, "chart-tabs");
  });

  test("should display zoom select after backtest", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page);
    await waitForBacktestResult(page, "results-summary");
    await expect(page.locator('[data-testid="chart-zoom-select"]')).toBeVisible({ timeout: 5000 });
  });
});

test.describe("Backtest View - Summary", () => {
  test.beforeEach(async ({ page }) => {
    await setupFullBacktestMocks(page);
  });

  test("should display results summary after backtest", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page);
    await waitForBacktestResult(page, "results-summary");
  });
});
