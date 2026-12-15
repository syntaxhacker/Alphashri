import { test, expect, Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import {
  gotoBacktest,
  mockBacktestStrategies,
  mockSymbolSearch,
  mockBacktestRun,
  mockBacktestChart,
  mockBacktestHistory,
  selectSymbolFromMultiselect,
  selectSymbolAndRun,
  waitForBacktestResult,
  mockWalkForwardRun,
} from "./helpers/backtestHelpers";

// Standard-run fixture shared by every test: one RELIANCE result row whose
// chart_data carries entry+exit marker PAIRS (the backend shape the pooled
// equity extractor dedupes on), mirroring backtest-features' chart fixture.
const winningTrade = {
  side: "LONG",
  entry_price: 2450,
  exit_price: 2520,
  entry_time: "2024-01-15T09:30",
  exit_time: "2024-01-15T14:30",
  quantity: 100,
  gross_pnl: 7000,
  trading_costs: 500,
  net_pnl: 6500,
  net_pnl_pct: 2.65,
  exit_reason: "TP",
  hold_duration_minutes: 300,
  or_high: 2525,
  or_low: 2440,
  sl_price: 2440.2,
  tp_price: 2479.4,
};

const losingTrade = {
  ...winningTrade,
  entry_price: 2460,
  exit_price: 2440,
  entry_time: "2024-01-15T10:00",
  exit_time: "2024-01-15T14:30",
  gross_pnl: -2000,
  net_pnl: -2500,
  net_pnl_pct: -0.81,
  exit_reason: "SL",
};

const relianceChartData = {
  symbol: "RELIANCE",
  candles: [
    { time: "2024-01-15T09:15", date: "2024-01-15", date_raw: "2024-01-15", open: 2445, high: 2455, low: 2440, close: 2450, volume: 100000, time_str: "09:15" },
    { time: "2024-01-15T09:30", date: "2024-01-15", date_raw: "2024-01-15", open: 2450, high: 2460, low: 2448, close: 2455, volume: 120000, time_str: "09:30" },
    { time: "2024-01-15T09:45", date: "2024-01-15", date_raw: "2024-01-15", open: 2455, high: 2470, low: 2452, close: 2465, volume: 110000, time_str: "09:45" },
    { time: "2024-01-15T10:00", date: "2024-01-15", date_raw: "2024-01-15", open: 2465, high: 2480, low: 2460, close: 2475, volume: 130000, time_str: "10:00" },
    { time: "2024-01-15T14:30", date: "2024-01-15", date_raw: "2024-01-15", open: 2510, high: 2525, low: 2515, close: 2520, volume: 150000, time_str: "14:30" },
  ],
  // Empty-but-present level arrays: the run normaliser seeds chart_data into
  // the chart store only when one of these keys is truthy (api/backtest.ts).
  orb_zones: [],
  pivot_levels: [],
  trades: [
    { trade_id: 1, type: "entry", time: "2024-01-15T09:30", date: "2024-01-15", price: 2450, trade: winningTrade },
    { trade_id: 1, type: "exit", time: "2024-01-15T14:30", date: "2024-01-15", price: 2520, trade: winningTrade },
    { trade_id: 2, type: "entry", time: "2024-01-15T10:00", date: "2024-01-15", price: 2460, trade: losingTrade },
    { trade_id: 2, type: "exit", time: "2024-01-15T14:30", date: "2024-01-15", price: 2440, trade: losingTrade },
  ],
  date_range: { start: "2024-01-01", end: "2024-01-31" },
  total_candles: 100,
  total_trades: 2,
};

const standardRunBody = {
  results: [
    {
      symbol: "RELIANCE",
      trades: 2,
      wins: 1,
      losses: 1,
      win_rate: 50,
      gross_pnl: 5000,
      total_costs: 1000,
      net_pnl: 4000,
      pf: 1.5,
      expectancy: 2000,
      max_drawdown: { abs_inr: 2500, pct: 20, peak_inr: 6500 },
      sharpe_ratio: 1.25,
      tp_exits: 1,
      sl_exits: 1,
      eod_exits: 0,
    },
  ],
  totals: {
    gross_pnl: 5000,
    total_costs: 1000,
    net_pnl: 4000,
    trades: 2,
    win_rate: 50,
    pf: 1.5,
    expectancy: 2000,
    max_drawdown: { abs_inr: 2500, pct: 20, peak_inr: 6500 },
    sharpe_ratio: 1.25,
  },
  run_time: "2024-01-01T00:00:00Z",
  chart_data: { RELIANCE: relianceChartData },
};

/** Delayed standard-run fulfilment — registered after the beforeEach mock, so it wins (Playwright LIFO routes). */
async function mockDelayedStandardRun(page: Page, delayMs: number) {
  await page.route(apiRoute("backtest/run"), async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(standardRunBody),
    });
  });
}

async function openWalkForwardPanel(page: Page) {
  const toggle = page.locator('[data-testid="panel-toggle-walkforward"]');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('[data-testid="walkforward-panel"]')).toBeVisible();
}

async function fillNumberInput(page: Page, testId: string, value: string) {
  // NumberInput puts the testid on the wrapper; the spinbutton is the inner <input type=number>.
  await page.locator(`[data-testid="${testId}"]`).getByRole("spinbutton").fill(value);
}

test.describe("Backtest walk-forward, equity curve and stale badge", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await mockBacktestStrategies(page, {
      strategies: {
        strategies: [
          {
            id: "orb",
            name: "ORB Strategy",
            params: [
              { key: "or_minutes", label: "OR Minutes", type: "number", default: 45 },
              { key: "sl_pct", label: "Stop Loss %", type: "number", default: 0.4 },
              { key: "tp_pct", label: "Take Profit %", type: "number", default: 1.2 },
            ],
          },
        ],
      },
      variations: [
        { id: "default-variation", name: "Default", strategy_type: "ORB", is_template: true },
      ],
    });
    await mockSymbolSearch(page);
    await mockBacktestRun(page, standardRunBody);
    await mockBacktestChart(page, relianceChartData);
    await mockBacktestHistory(page);
    await page.route(apiRoute("auth/me"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: 1,
          email: "test@alphashri.dev",
          display_name: "TestUser",
          initial_capital: 1000000,
          created_at: "2026-01-01T00:00:00",
        }),
      });
    });
  });

  test("loads the walk-forward panel collapsed by default and expands it (aria-expanded)", async ({ page }) => {
    await gotoBacktest(page);
    const toggle = page.locator('[data-testid="panel-toggle-walkforward"]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Collapsed panels render no body, so the panel surface itself is absent.
    await expect(page.locator('[data-testid="walkforward-panel"]')).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-testid="walkforward-panel"]')).toBeVisible();
    const runBtn = page.locator('[data-testid="wfo-run-btn"]');
    await expect(runBtn).toBeVisible();
    await expect(runBtn).toHaveText("Run walk-forward");
    await expect(runBtn).toBeEnabled();
  });

  test("reflects changed train/test/step selectors in the submitted walk-forward request", async ({ page }) => {
    const wfo = await mockWalkForwardRun(page);
    await gotoBacktest(page);
    await openWalkForwardPanel(page);

    await page.locator('[data-testid="wfo-symbols-input"]').fill("RELIANCE, TCS");
    await fillNumberInput(page, "wfo-train-input", "20");
    await fillNumberInput(page, "wfo-test-input", "7");
    await fillNumberInput(page, "wfo-step-input", "3");
    await page.locator('[data-testid="wfo-run-btn"]').click();

    await expect(page.locator('[data-testid="wfo-results"]')).toBeVisible();
    expect(wfo.requests).toHaveLength(1);
    expect(wfo.requests[0]).toMatchObject({
      strategy_id: "orb",
      symbols: ["RELIANCE", "TCS"],
      train_days: 20,
      test_days: 7,
      step_days: 3,
    });
    expect(wfo.requests[0]).not.toHaveProperty("train_bars");
  });

  test("shows Running… / disabled while a walk-forward run is in flight, then renders per-window results", async ({ page }) => {
    const wfo = await mockWalkForwardRun(page, { delayMs: 2000 });
    await gotoBacktest(page);
    await openWalkForwardPanel(page);
    await page.locator('[data-testid="wfo-symbols-input"]').fill("RELIANCE");

    const runBtn = page.locator('[data-testid="wfo-run-btn"]');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    await expect(runBtn).toHaveText(/Running…/);
    await expect(runBtn).toBeDisabled();
    const loading = page.locator('[data-testid="wfo-loading"]');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveText(/Running walk-forward…/);

    await expect(page.locator('[data-testid="wfo-results"]')).toBeVisible({ timeout: 15000 });
    await expect(loading).toBeHidden();
    await expect(runBtn).toBeEnabled();
    await expect(runBtn).toHaveText("Run walk-forward");

    await expect(page.locator('[data-testid="wfo-totals"]')).toContainText("2 windows");
    await expect(page.locator('[data-testid="wfo-windows-table"]')).toBeVisible();
    const firstRow = page.locator('[data-testid="wfo-window-row-RELIANCE-0"]');
    await expect(firstRow).toBeVisible();
    await expect(firstRow).toContainText("RELIANCE");
    await expect(page.locator('[data-testid="wfo-window-row-RELIANCE-1"]')).toBeVisible();
    expect(wfo.requests).toHaveLength(1);
  });

  test("shows the equity curve after a standard backtest run", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");

    await expect(page.locator('[data-testid="backtest-equity-curve"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="backtest-equity-maxdd"]')).toBeVisible();
  });

  test("shows the stale badge after a settings change and hides it after a fresh run", async ({ page }) => {
    await mockDelayedStandardRun(page, 400);
    await gotoBacktest(page);
    await selectSymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");

    const badge = page.locator('[data-testid="stale-results-badge"]');
    const headerDot = page.locator('[data-testid="stale-results-header-dot"]');
    await expect(badge).toBeHidden();
    await expect(headerDot).toBeHidden();

    // Days 90 (default) -> 60 diverges from the submitted config signature.
    await fillNumberInput(page, "days-input", "60");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("results from previous run are stale");
    await expect(headerDot).toBeVisible();

    const runBtn = page.locator('[data-testid="run-backtest-btn"]');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();
    await expect(badge).toBeHidden();
    await expect(headerDot).toBeHidden();
    await waitForBacktestResult(page, "results-summary");
  });

  test("rejects a fractional train window (integer guard) and does not submit", async ({ page }) => {
    const wfo = await mockWalkForwardRun(page);
    await gotoBacktest(page);
    await openWalkForwardPanel(page);

    await fillNumberInput(page, "wfo-train-input", "2.5");
    await page.locator('[data-testid="wfo-run-btn"]').click();

    const error = page.locator('[data-testid="wfo-error"]');
    await expect(error).toBeVisible();
    await expect(error).toContainText("whole numbers");
    await expect(page.locator('[data-testid="wfo-results"]')).toBeHidden();
    expect(wfo.requests).toHaveLength(0);
  });

  test("rejects a zero test window (integer guard) and does not submit", async ({ page }) => {
    const wfo = await mockWalkForwardRun(page);
    await gotoBacktest(page);
    await openWalkForwardPanel(page);

    await fillNumberInput(page, "wfo-test-input", "0");
    // A pointer click would blur the field first and NumberInput's blur-commit
    // would clamp 0 up to its min (1) before the click lands, so the panel
    // guard itself is exercised with a dispatched click (same no-blur path the
    // WalkForwardPanel unit tests use via fireEvent.input).
    await page.locator('[data-testid="wfo-run-btn"]').dispatchEvent("click");

    const error = page.locator('[data-testid="wfo-error"]');
    await expect(error).toBeVisible();
    await expect(error).toContainText("at least 1");
    await expect(page.locator('[data-testid="wfo-results"]')).toBeHidden();
    expect(wfo.requests).toHaveLength(0);
  });

  test("shows an error when the walk-forward API fails and keeps standard results intact", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");
    await expect(page.locator('[data-testid="result-row-RELIANCE"]')).toBeVisible();

    const wfo = await mockWalkForwardRun(page, {
      status: 500,
      detail: "walk-forward exploded (mock)",
    });
    await openWalkForwardPanel(page);
    await page.locator('[data-testid="wfo-run-btn"]').click();

    const error = page.locator('[data-testid="wfo-error"]');
    await expect(error).toBeVisible();
    await expect(error).toContainText("walk-forward exploded");
    await expect(page.locator('[data-testid="wfo-results"]')).toBeHidden();
    expect(wfo.requests).toHaveLength(1);

    // The panel-local failure must not clobber the standard run's results.
    await expect(page.locator('[data-testid="results-summary"]')).toBeVisible();
    await expect(page.locator('[data-testid="result-row-RELIANCE"]')).toBeVisible();
    await expect(page.locator('[data-testid="backtest-error"]')).toBeHidden();
  });

  test("shows the empty state when walk-forward returns no windows", async ({ page }) => {
    await mockWalkForwardRun(page, { emptyWindows: true });
    await gotoBacktest(page);
    await openWalkForwardPanel(page);
    await page.locator('[data-testid="wfo-run-btn"]').click();

    await expect(page.locator('[data-testid="wfo-results"]')).toBeVisible();
    const empty = page.locator('[data-testid="wfo-windows-empty"]');
    await expect(empty).toBeVisible();
    await expect(empty).toHaveText("No windows returned.");
    await expect(page.locator('[data-testid="wfo-totals"]')).toContainText("0 windows");
    await expect(page.locator('[data-testid="wfo-windows-table"]')).toBeHidden();
  });

  test("toggles per-trade vs aggregate chart mode after a run", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");

    const allBtn = page.locator('[data-testid="chart-mode-all"]');
    const tradesBtn = page.locator('[data-testid="chart-mode-trades"]');
    await expect(allBtn).toHaveAttribute("data-state", "active");

    await tradesBtn.click();
    await expect(tradesBtn).toHaveAttribute("data-state", "active");
    await expect(page.locator('[data-testid="trade-charts"]')).toBeVisible({ timeout: 15000 });
  });

  test("shows Running… on the standard run button, then results", async ({ page }) => {
    await gotoBacktest(page);
    await selectSymbolFromMultiselect(page, "RELIANCE");
    await mockDelayedStandardRun(page, 2000);

    const runBtn = page.locator('[data-testid="run-backtest-btn"]');
    await expect(runBtn).toBeEnabled();
    await runBtn.click();

    await expect(runBtn).toHaveText(/Running…/);
    await expect(runBtn).toBeDisabled();
    await expect(page.locator('[data-testid="toolbar-run-btn"]')).toHaveText(/Running…/);

    await waitForBacktestResult(page, "results-summary");
    await expect(runBtn).toHaveText(/^Run$/);
    await expect(runBtn).toBeEnabled();
  });
});
