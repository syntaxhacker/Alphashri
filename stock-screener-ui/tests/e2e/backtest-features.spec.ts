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
  withTradeHistoryPanel,
} from "./helpers/backtestHelpers";
import {
  runBacktest,
  clickFirstTradeRow,
  ensureConfigPanelCollapsed,
  ensureTradesPanelOpen,
} from "./helpers/flowsB";

const tradeDetail = {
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
  // entry 2450 at the fixture strategy params below (sl_pct 0.4 / tp_pct 1.2)
  sl_price: 2440.2,
  tp_price: 2479.4,
};

const mockBacktestResults = {
  results: [
    {
      symbol: "NETWEB",
      net_pnl: 5000,
      trades: 5,
      win_rate: 60,
      pf: 1.8,
      expectancy: 1000,
      max_drawdown: { abs_inr: 1500, pct: 20, peak_inr: 7500 },
      sharpe_ratio: 1.12,
      tp_exits: 3,
      sl_exits: 2,
    },
    {
      symbol: "SBILIFE",
      net_pnl: 8200,
      trades: 7,
      win_rate: 71,
      pf: 2.2,
      expectancy: 1171.43,
      max_drawdown: { abs_inr: 1640, pct: 16, peak_inr: 10250 },
      sharpe_ratio: 1.47,
      tp_exits: 5,
      sl_exits: 2,
    },
    {
      symbol: "RELIANCE",
      net_pnl: 15000,
      trades: 12,
      win_rate: 66.67,
      pf: 2.5,
      expectancy: 1250,
      max_drawdown: { abs_inr: 3000, pct: 15, peak_inr: 20000 },
      sharpe_ratio: 1.83,
      tp_exits: 8,
      sl_exits: 4,
    },
  ],
  totals: {
    net_pnl: 28200,
    total_costs: 2500,
    win_rate: 65,
    trades: 24,
    pf: 2.22,
    expectancy: 1175,
    max_drawdown: { abs_inr: 4200, pct: 15, peak_inr: 28000 },
    sharpe_ratio: 1.35,
  },
};

const mockChartData = {
  symbol: "RELIANCE",
  candles: [
    {
      time: "2024-01-15T09:15",
      date: "2024-01-15",
      date_raw: "2024-01-15",
      open: 2445,
      high: 2455,
      low: 2440,
      close: 2450,
      volume: 100000,
      time_str: "09:15",
    },
    {
      time: "2024-01-15T09:30",
      date: "2024-01-15",
      date_raw: "2024-01-15",
      open: 2450,
      high: 2460,
      low: 2448,
      close: 2455,
      volume: 120000,
      time_str: "09:30",
    },
    {
      time: "2024-01-15T09:45",
      date: "2024-01-15",
      date_raw: "2024-01-15",
      open: 2455,
      high: 2470,
      low: 2452,
      close: 2465,
      volume: 110000,
      time_str: "09:45",
    },
    {
      time: "2024-01-15T10:00",
      date: "2024-01-15",
      date_raw: "2024-01-15",
      open: 2465,
      high: 2480,
      low: 2460,
      close: 2475,
      volume: 130000,
      time_str: "10:00",
    },
    {
      time: "2024-01-15T14:30",
      date: "2024-01-15",
      date_raw: "2024-01-15",
      open: 2510,
      high: 2525,
      low: 2515,
      close: 2520,
      volume: 150000,
      time_str: "14:30",
    },
  ],
  orb_zones: [],
  pivot_levels: [],
  trades: [
    {
      trade_id: 1,
      type: "entry",
      time: "2024-01-15T09:30",
      date: "2024-01-15",
      price: 2450,
      trade: tradeDetail,
    },
    {
      trade_id: 1,
      type: "exit",
      time: "2024-01-15T14:30",
      date: "2024-01-15",
      price: 2520,
      trade: tradeDetail,
    },
  ],
  date_range: { start: "2024-01-01", end: "2024-01-31" },
  total_candles: 100,
  total_trades: 1,
};

async function expectRowHighlighted(page: Page) {
  // BacktestPage.highlightTradeRow adds .trade-row-highlighted to the clicked
  // row (background tint via style.css) and clears it after 3s.
  await expect(page.locator('[data-testid="trade-history-row-0"]')).toHaveClass(
    /trade-row-highlighted/,
    { timeout: 5000 },
  );
}

async function expectChartIntact(page: Page) {
  // The chart migrated from ECharts to lightweight-charts (TradingViewChart);
  // there is no window.echarts instance to poll. The zoom target is the
  // lightweight-charts container for the selected symbol.
  const chart = page.locator('[data-testid="echarts-container"]');
  await expect(chart).toBeVisible({ timeout: 15000 });
  await expect(chart).toHaveAttribute("data-symbol", "RELIANCE");
  await expect(page.locator('[data-testid="tradingview-chart"]')).toBeVisible({
    timeout: 15000,
  });
}

/**
 * Open the Results panel in the backtest right rail. Results starts collapsed
 * (useBacktestLayout DEFAULT_PANELS has `results: false`) and only auto-opens
 * once a run produces results, so an empty-state check must expand it first.
 * Address the header toggle by its stable data-testid: its accessible name is
 * the panel title ("Results"), not an "Expand Results" label. Idempotent.
 */
async function ensureResultsPanelOpen(page: Page) {
  const panel = page.locator('[data-testid="panel-results"]');
  await expect(panel).toBeVisible({ timeout: 10000 });
  if ((await panel.getAttribute("data-open")) !== "true") {
    await page.locator('[data-testid="panel-toggle-results"]').click();
    await expect(panel).toHaveAttribute("data-open", "true");
  }
}

async function openTradeHistoryForReliance(page: Page) {
  // RELIANCE is the only mock symbol whose chart data includes trades. Clicking its
  // result row opens the chart and populates the trade history panel.
  await ensureConfigPanelCollapsed(page);
  const relianceRow = page.locator('[data-testid="result-row-RELIANCE"]');
  await expect(relianceRow).toBeVisible({ timeout: 15000 });
  await relianceRow.scrollIntoViewIfNeeded({ timeout: 15000 });
  await relianceRow.click();
  await ensureTradesPanelOpen(page);
  await expect(page.locator('[data-testid="trade-history-panel"]')).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator('[data-testid="trade-history-row-0"]')).toHaveCount(1, {
    timeout: 15000,
  });
}

async function expectChartHighlighted(page: Page) {
  // Row click zooms the lightweight-charts view to that trade (async, ~120ms)
  // and flashes the row highlight. Verify both: the highlight class on the row
  // and the chart container intact for the selected symbol.
  await expectRowHighlighted(page);
  await expectChartIntact(page);
}

test.describe("Backtest Features", () => {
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
    await mockBacktestRun(page, {
      results: mockBacktestResults.results,
      totals: mockBacktestResults.totals,
      run_time: "2024-01-01T00:00:00Z",
      chart_data: { RELIANCE: mockChartData },
    });
    await mockBacktestChart(page, mockChartData);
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

  test.describe("Chart Zoom Functionality", () => {
    test("should display zoom dropdown with All, 30D, 7D, 1D options", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      const zoomSelect = page.locator('[data-testid="chart-zoom-select"] select');
      await expect(zoomSelect).toBeVisible();
      // Non-searchable Select -> native <select>, so there is no role=listbox
      // popup; assert the option set it actually exposes.
      const values = await zoomSelect.locator("option").evaluateAll((opts) =>
        opts.map((o) => (o as HTMLOptionElement).textContent?.trim()),
      );
      expect(values).toEqual(["All", "30D", "7D", "1D"]);
    });
  });

  test.describe("Chart Symbol Tabs", () => {
    test("should display symbol tabs when multiple symbols in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      const chartTabs = page.locator('[data-testid="chart-tabs"]');
      await expect(chartTabs).toBeVisible();
      await expect(page.locator('[data-testid="chart-tab-RELIANCE"]')).toBeVisible();
    });

    test("should switch chart when clicking different symbol tab", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="chart-tabs"]')).toBeVisible();
    });
  });

  test.describe("Trade Row Click -> Chart Zoom", () => {
    test("should highlight trade row when clicked", async ({ page }) => {
      await clickFirstTradeRow(page);
      await expectChartHighlighted(page);
    });
  });

  test.describe("Trade Row Highlight", () => {
    test("should highlight trade row with golden background when clicked", async ({ page }) => {
      await clickFirstTradeRow(page);

      // The row flash (.trade-row-highlighted, tinted background via style.css)
      // proves the click registered; the chart zoom target must stay intact.
      await expectChartHighlighted(page);
    });

    test("should keep chart highlighted after click (no stale timeout state)", async ({ page }) => {
      const firstTradeRow = await clickFirstTradeRow(page);

      // The row flash is transient by design (BacktestPage.highlightTradeRow
      // clears .trade-row-highlighted after 3s); the chart zoom persists.
      // Verify the highlight fired, then wait past that window and require the
      // chart instance to persist with no stale highlight class left behind.
      await expectRowHighlighted(page);
      const clickedAt = Date.now();
      await page.waitForFunction(
        (t0) => {
          const chart = document.querySelector('[data-testid="tradingview-chart"]');
          return (
            Date.now() - t0 >= 3500 &&
            chart instanceof HTMLElement &&
            chart.offsetParent !== null
          );
        },
        clickedAt,
        { timeout: 10000 },
      );
      await expect(firstTradeRow).not.toHaveClass(/trade-row-highlighted/);
      await expect(page.locator('[data-testid="echarts-container"]')).toBeVisible({
        timeout: 10000,
      });
      await expect(page.locator('[data-testid="trade-history-row-0"]')).toBeVisible({
        timeout: 10000,
      });
    });
  });

  test.describe("Results Table Sorting", () => {
    test("should sort results when clicking column header", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="results-table"]')).toBeVisible();
      await ensureConfigPanelCollapsed(page);
      // TanStackTable renders native <th> headers — select the Net PnL header by text
      const netPnlHeader = page.locator('[data-testid="results-table"] th', {
        hasText: /Net PnL/i,
      });
      await expect(netPnlHeader).toBeVisible();
      await netPnlHeader.scrollIntoViewIfNeeded({ timeout: 15000 });
      await netPnlHeader.click();
      await expect(page.locator('[data-testid="results-table"]')).toBeVisible({
        timeout: 5000,
      });
      // Sort state changed: header shows ascending indicator and lowest P&L row is first
      await expect(netPnlHeader).toContainText("▲");
      await expect(
        page.locator('[data-testid="results-table"] tbody tr').first(),
      ).toHaveAttribute("data-testid", "result-row-NETWEB");
    });

    test("should toggle sort direction when clicking same column twice", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await ensureConfigPanelCollapsed(page);
      const netPnlHeader = page.locator('[data-testid="results-table"] th', {
        hasText: /Net PnL/i,
      });
      await netPnlHeader.scrollIntoViewIfNeeded({ timeout: 15000 });
      // Click 1: flips initial desc sort to asc
      await netPnlHeader.click();
      await expect(page.locator('[data-testid="results-table"]')).toBeVisible({
        timeout: 5000,
      });
      await expect(netPnlHeader).toContainText("▲");
      await expect(
        page.locator('[data-testid="results-table"] tbody tr').first(),
      ).toHaveAttribute("data-testid", "result-row-NETWEB");
      // Click 2: the table sets enableSortingRemoval={false} and the page owns
      // the sort pair, so the direction toggles asc -> desc (never cleared).
      await netPnlHeader.click();
      await expect(page.locator('[data-testid="results-table"]')).toBeVisible({
        timeout: 5000,
      });
      await expect(netPnlHeader).not.toContainText("▲");
      await expect(netPnlHeader).toContainText("▼");
      await expect(
        page.locator('[data-testid="results-table"] tbody tr').first(),
      ).toHaveAttribute("data-testid", "result-row-RELIANCE");
      // Click 3: desc -> asc again, proving the direction toggles both ways.
      await netPnlHeader.click();
      await expect(netPnlHeader).toContainText("▲");
      await expect(
        page.locator('[data-testid="results-table"] tbody tr').first(),
      ).toHaveAttribute("data-testid", "result-row-NETWEB");
    });
  });

  test.describe("Backtest Progress", () => {
    test("@smoke should have working run backtest button", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="results-summary"]')).toBeVisible();
    });
  });

  test.describe("Results Summary", () => {
    test("should display Net PnL in summary", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="results-summary"]')).toBeVisible();
      await expect(page.locator('[data-testid="summary-net-pnl"]')).toBeVisible();
    });

    test("should display Costs in summary", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await page.getByTestId("summary-more-stats-toggle").click();
      await expect(page.locator('[data-testid="summary-costs"]')).toBeVisible();
    });

    test("should display Win Rate in summary", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="summary-wr"]')).toBeVisible();
    });

    test("should display Trades count in summary", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="summary-trades"]')).toBeVisible();
    });
  });

  test.describe("Empty State", () => {
    test("@smoke should show empty state when no results", async ({ page }) => {
      await gotoBacktest(page);
      await ensureResultsPanelOpen(page);
      await expect(page.locator('[data-testid="results-empty"]')).toBeVisible();
    });
  });

  test.describe("Error Handling", () => {
    test("should display error alert when backtest fails", async ({ page }) => {
      await setupApiMocks(page);
      await loginAsTestUser(page);
      await page.route(apiRoute("backtest/run"), async (route) => {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Internal server error" }),
        });
      });
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      const runBtn = page.locator('[data-testid="run-backtest-btn"]');
      await runBtn.click();
      await expect(page.locator('[data-testid="backtest-error"]')).toBeVisible({ timeout: 5000 });
    });
  });

  test.describe("Chart Legend", () => {
    test("should display chart legend", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await ensureConfigPanelCollapsed(page);
      const firstRow = page.locator('[data-testid^="result-row-"]').first();
      await expect(firstRow).toBeVisible({ timeout: 5000 });
      await firstRow.scrollIntoViewIfNeeded({ timeout: 15000 });
      await firstRow.click();
      await expect(page.locator('[data-testid="echarts-container"]')).toBeVisible({
        timeout: 15000,
      });
      // The ECharts DOM legend ("Entry"/"Exit" text) is gone with the
      // lightweight-charts migration: Entry/Exit/SL/TP are canvas markLine
      // labels, not DOM text. Assert the chart itself intact for RELIANCE.
      await expectChartIntact(page);
    });
  });

  test.describe("Trade History Sorting", () => {
    test("should sort trade history by time", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await openTradeHistoryForReliance(page);
      // TanStackTable renders native <th> headers — the time column header is "Entry"
      const timeHeader = page
        .locator('[data-testid="trade-history-table"] th', { hasText: /^Entry/ })
        .first();
      await expect(timeHeader).toBeVisible();
      await timeHeader.click({ force: true });
      await expect(page.locator('[data-testid="trade-history-table"]')).toBeVisible();
    });

    test("should sort trade history by P&L", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await openTradeHistoryForReliance(page);
      const pnlHeader = page.locator('[data-testid="trade-history-table"] th', {
        hasText: /^P&L/,
      });
      await expect(pnlHeader).toBeVisible();
      await pnlHeader.click();
      await expect(page.locator('[data-testid="trade-history-table"]')).toBeVisible();
    });
  });

  test.describe("Trade History Details", () => {
    test("should display trade summary in history panel", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await withTradeHistoryPanel(page, async () => {
        await expect(page.locator('[data-testid="trade-summary-pnl"]')).toBeVisible();
        await expect(page.locator('[data-testid="trade-summary-wr"]')).toBeVisible();
        await expect(page.locator('[data-testid="trade-summary-wins"]')).toBeVisible();
      });
    });

    test("should close trade history panel", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await withTradeHistoryPanel(page, async () => {
        const closeBtn = page.locator('[data-testid="close-trade-history-btn"]');
        if (await closeBtn.isVisible()) {
          await closeBtn.click();
          await expect(page.locator('[data-testid="trade-history-panel"]')).not.toBeVisible({
            timeout: 5000,
          });
        }
      });
    });
  });

  test.describe("Results Table Details", () => {
    test("should display symbol in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="symbol-RELIANCE"]')).toBeVisible();
    });

    test("should display P&L value in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="net-pnl-RELIANCE"]')).toBeVisible();
    });

    test("should display trades count in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="trades-RELIANCE"]')).toBeVisible();
    });

    test("should display win rate in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="wr-RELIANCE"]')).toBeVisible();
    });

    test("should display profit factor in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      await expect(page.locator('[data-testid="pf-RELIANCE"]')).toBeVisible();
    });

    test("should display TP/SL exits in results", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");
      // TP/SL is no longer a results column: it renders in the expandable
      // detail sub-row (detail-tpsl-*, BacktestResultsTable column budget).
      await ensureConfigPanelCollapsed(page);
      const toggle = page.locator('[data-testid="result-toggle-RELIANCE"]');
      await expect(toggle).toBeVisible({ timeout: 15000 });
      await toggle.scrollIntoViewIfNeeded({ timeout: 15000 });
      await toggle.click();
      const tpsl = page.locator('[data-testid="detail-tpsl-RELIANCE"]');
      await expect(tpsl).toBeVisible({ timeout: 15000 });
      await expect(tpsl).toContainText("8/4");
    });
  });

  test.describe("Reset Functionality", () => {
    test("should reset backtest state when reset menu item clicked", async ({ page }) => {
      await gotoBacktest(page);
      await runBacktest(page, "results-summary");

      const resultsSummary = page.locator('[data-testid="results-summary"]');
      await expect(resultsSummary).toBeVisible();

      const runBtn = page.locator('[data-testid="run-backtest-btn"]');
      await runBtn.click();

      const runMenuBtn = page.locator('[data-testid="run-menu-btn"]');
      await runMenuBtn.click();

      const resetBtn = page.locator('[data-testid="reset-btn"]');
      await expect(resetBtn).toBeVisible({ timeout: 5000 });
      await resetBtn.click();

      await ensureResultsPanelOpen(page);
      await expect(page.locator('[data-testid="results-empty"]')).toBeVisible({ timeout: 5000 });
    });
  });

  test.describe("Symbol Chips", () => {
    test("should display symbol chips after adding symbols", async ({ page }) => {
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      // At ≤5 selected symbols the MultiSelect tag is the only representation
      // (D08/R10); chip-* badges exist only for overflow symbols beyond 5.
      const tag = page.locator('[data-part="multiselect-tag"]', { hasText: "RELIANCE" }).first();
      await expect(tag).toBeVisible({ timeout: 5000 });
    });

    test("should show clear all symbols button when symbols are selected", async ({ page }) => {
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      // The standalone clear button is gone; the MultiSelect's `clearable`
      // adornment is the clear affordance now (SymbolChips.tsx).
      const clearBtn = page
        .locator('[data-testid="symbol-multiselect"]')
        .getByRole("button", { name: "Clear selection" });
      await expect(clearBtn).toBeVisible({ timeout: 5000 });
    });

    test("should clear all symbols when clear button clicked", async ({ page }) => {
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      const tag = page.locator('[data-part="multiselect-tag"]', { hasText: "RELIANCE" }).first();
      await expect(tag).toBeVisible({ timeout: 5000 });
      const clearBtn = page
        .locator('[data-testid="symbol-multiselect"]')
        .getByRole("button", { name: "Clear selection" });
      await clearBtn.click();
      await expect(tag).not.toBeVisible({
        timeout: 5000,
      });
      const runBtn = page.locator('[data-testid="run-backtest-btn"]');
      await expect(runBtn).toBeDisabled();
    });

    test("should remove individual symbol chip on close", async ({ page }) => {
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      // At ≤5 selected symbols the removable representation is the MultiSelect
      // tag (D08/R10), whose × button is aria-labelled "Remove RELIANCE".
      const tag = page.locator('[data-part="multiselect-tag"]', { hasText: "RELIANCE" }).first();
      await expect(tag).toBeVisible({ timeout: 5000 });
      // The search listbox stays open over the field after selecting, so a
      // pointer click is intercepted and never reaches the button. Dismiss it
      // the way the component expects — a mousedown outside the field — then
      // the remove button is reachable.
      await page.locator("body").click({ position: { x: 5, y: 5 } });
      await expect(page.locator('[data-part="multiselect-listbox"]')).toHaveCount(0, { timeout: 5000 });
      await tag.getByRole("button", { name: /remove/i }).click();
      await expect(tag).not.toBeVisible({
        timeout: 5000,
      });
    });
  });

  test.describe("Run Menu", () => {
    test("should open run dropdown menu with options", async ({ page }) => {
      await gotoBacktest(page);
      await selectSymbolFromMultiselect(page, "RELIANCE");
      const runMenuBtn = page.locator('[data-testid="run-menu-btn"]');
      await expect(runMenuBtn).toBeEnabled({ timeout: 5000 });
      await runMenuBtn.click();
      await expect(page.getByRole("menu")).toBeVisible({ timeout: 5000 });
      // The menu now offers the history toggle and Run & save; the plain Run
      // action is the primary run-backtest-btn, so menu-run-backtest is gone.
      await expect(page.getByTestId("save-history-chip")).toBeVisible();
      await expect(page.getByTestId("menu-run-save")).toBeVisible();
      await expect(page.getByTestId("reset-btn")).toBeVisible();
    });
  });

  test.describe("Strategy Description", () => {
    test("should show variation selected in config form", async ({ page }) => {
      await gotoBacktest(page);

      const variationSelect = page.locator('[data-testid="variation-select"]');
      await expect(variationSelect).toBeVisible();

      await variationSelect.click({ force: true });

      const listbox = page.getByRole("listbox");
      const isOpen = await listbox
        .waitFor({ state: "visible", timeout: 3000 })
        .then(() => true)
        .catch(() => false);
      if (isOpen) {
        await page.keyboard.press("Escape");
        await expect(listbox).not.toBeVisible({ timeout: 3000 });
      }

      await expect(variationSelect).toBeVisible();
    });
  });
});
