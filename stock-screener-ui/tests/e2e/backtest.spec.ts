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

    const runMenuBtn = page.locator('[data-testid="run-card-menu-btn"]');
    await expect(runMenuBtn).toBeEnabled({ timeout: 5000 });
    await runMenuBtn.click();

    const resetBtn = page.locator('[data-testid="run-card-clear"]');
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
    // A run from the Chart stage stages Results, whose body now owns the full
    // workspace height (the Config band lives in the right rail and never
    // collapses), so the table wrapper is genuinely visible after the run.
    await runBacktest(page, "results-summary");
    await expect(page.locator('[data-testid="stage-body-results"]')).toBeVisible({
      timeout: 15000,
    });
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
    // A run stages Results; the chart tabs live in the Chart stage.
    await waitForBacktestResult(page, "results-summary");
    await page.locator('[data-testid="panel-toggle-chart"]').click();
    await expect(page.locator('[data-testid="stage-body-chart"]')).toBeVisible({ timeout: 15000 });
    await waitForBacktestResult(page, "chart-tabs");
  });

  test("should display zoom select after backtest", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page);
    await waitForBacktestResult(page, "results-summary");
    // The zoom select belongs to the Chart stage, not the Results body.
    await page.locator('[data-testid="panel-toggle-chart"]').click();
    await expect(page.locator('[data-testid="stage-body-chart"]')).toBeVisible({ timeout: 15000 });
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
