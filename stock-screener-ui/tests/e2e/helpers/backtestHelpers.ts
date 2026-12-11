import { Page, expect } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../../mocks/apiResponses";
import { apiRoute } from "../../mocks/routeHelper";

export async function mockSymbolSearch(page: Page) {
  await page.route(apiRoute("symbols/search"), async (route) => {
    const url = route.request().url();
    const queryMatch = url.match(/[?&]q=([^&]+)/);
    const query = queryMatch ? queryMatch[1].toLowerCase() : "";

    const symbols = [
      { symbol: "RELIANCE", name: "Reliance Industries Ltd" },
      { symbol: "TCS", name: "Tata Consultancy Services" },
      { symbol: "INFY", name: "Infosys Ltd" },
      { symbol: "HDFC", name: "HDFC Bank Ltd" },
    ];

    const results = symbols.filter(
      (s) => s.symbol.toLowerCase().includes(query) || s.name.toLowerCase().includes(query),
    );

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, query, total: results.length }),
    });
  });
}

export async function mockBacktestRun(page: Page, body?: object) {
  await page.route(apiRoute("backtest/run"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        body ?? {
          // Single-row fixture: totals mirror the row (expectancy = 5000/10,
          // max_drawdown pct = 1000/10000*100). PF stays 1.5 — rows carry no
          // gross profit/loss split to derive it from.
          results: [
            {
              symbol: "RELIANCE",
              trades: 10,
              wins: 6,
              losses: 4,
              win_rate: 60,
              gross_pnl: 6000,
              total_costs: 1000,
              net_pnl: 5000,
              pf: 1.5,
              expectancy: 500,
              max_drawdown: { abs_inr: 1000, pct: 10, peak_inr: 10000 },
              sharpe_ratio: 1.25,
              tp_exits: 5,
              sl_exits: 3,
              eod_exits: 2,
            },
          ],
          totals: {
            gross_pnl: 6000,
            total_costs: 1000,
            net_pnl: 5000,
            trades: 10,
            win_rate: 60,
            pf: 1.5,
            expectancy: 500,
            max_drawdown: { abs_inr: 1000, pct: 10, peak_inr: 10000 },
            sharpe_ratio: 1.25,
          },
          run_time: "2024-01-01T00:00:00Z",
        },
      ),
    });
  });
}

export async function mockBacktestChart(page: Page, body?: object) {
  await page.route(apiRoute("backtest/chart"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        body ?? {
          symbol: "RELIANCE",
          candles: [],
          orb_zones: [],
          pivot_levels: [],
          trades: [],
          date_range: { start: "2024-01-01", end: "2024-01-31" },
          total_candles: 100,
          total_trades: 10,
        },
      ),
    });
  });
}

export async function mockBacktestStrategies(
  page: Page,
  opts?: { strategies?: object; variations?: object[]; costs?: object },
) {
  await page.route(apiRoute("backtest/strategies"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        opts?.strategies ?? {
          strategies: [
            { id: "orb", name: "ORB Strategy", type: "orb", params: [] },
            { id: "52w_chaser", name: "52W Chaser", type: "52w_chaser", params: [] },
          ],
        },
      ),
    });
  });

  await page.route(apiRoute("strategies/variations"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        opts?.variations ?? [
          { id: "default", name: "Default ORB", strategy_type: "orb" },
          { id: "conservative", name: "Conservative ORB", strategy_type: "orb" },
        ],
      ),
    });
  });

  await page.route(apiRoute("backtest/costs"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        opts?.costs ?? {
          costs: {
            brokerage_pct: 0.0003,
            min_brokerage: 20,
            stt_pct: 0.00025,
            exchange_pct: 0.0000297,
            sebi_pct: 0.000001,
            stamp_pct: 0.00003,
            gst_pct: 0.18,
          },
        },
      ),
    });
  });
}

export async function mockBacktestHistory(page: Page, body?: object) {
  await page.route(apiRoute("backtest/history"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body ?? { history: [] }),
    });
  });
}

export async function selectSymbolFromMultiselect(
  page: Page,
  symbol: string = "RELIANCE",
  delay: number = 50,
) {
  // Click the <input>, not the wrapper div: the wrapper click lands on padding,
  // leaves focus on <body> and never opens the listbox (aria-expanded stays
  // false), so the typed keys go nowhere and no option ever appears.
  const searchInput = page.locator('[data-testid="symbol-multiselect"] input');
  await searchInput.click();
  await expect(page.locator('[data-part="multiselect-listbox"]')).toBeVisible({ timeout: 5000 });
  await page.keyboard.type(symbol, { delay });
  // The dropdown renders a "No symbols found" placeholder (role=option)
  // before the 300 ms search debounce resolves; match the real row by text
  // or the click lands on the placeholder and no symbol is selected.
  const option = page.locator('[role="option"]', { hasText: symbol }).first();
  await expect(option).toBeVisible({ timeout: 5000 });
  await option.click();
}

export async function withTradeHistoryPanel(page: Page, fn: () => Promise<void>) {
  const tradeHistoryPanel = page.locator('[data-testid="trade-history-panel"]');
  if (await tradeHistoryPanel.isVisible()) {
    await fn();
  }
}

export async function setupFullBacktestMocks(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockBacktestStrategies(page);
  await mockSymbolSearch(page);
  await mockBacktestRun(page);
  await mockBacktestChart(page);
}

export async function gotoBacktest(page: Page) {
  await page.goto("/backtest");
  await page.waitForSelector('[data-testid="backtest-view"]', { timeout: 10000 });
  await page.reload();
  await page.waitForSelector('[data-testid="backtest-view"]', { timeout: 10000 });
}

export async function selectSymbolAndRun(page: Page, symbol: string = "RELIANCE") {
  await page.waitForLoadState("networkidle");

  const searchInput = page.locator('[data-testid="symbol-multiselect"] input');
  await searchInput.click();
  await expect(page.locator('[data-part="multiselect-listbox"]')).toBeVisible({ timeout: 5000 });

  const clearBtn = page.locator('[data-testid="clear-symbols-btn"]');
  const clearBtnVisible = await clearBtn.isVisible().catch(() => false);
  if (clearBtnVisible) {
    await clearBtn.click({ force: true });
    await expect(clearBtn).toBeHidden({ timeout: 5000 });
  }

  for (const sym of ["NETWEB", "SBILIFE"]) {
    const chip = page.locator(`[data-testid="chip-${sym}"]`);
    const chipVisible = await chip.isVisible().catch(() => false);
    if (chipVisible) {
      const removeBtn = chip.locator("button");
      const count = await removeBtn.count();
      if (count > 0) {
        await removeBtn.first().click({ force: true });
        await expect(chip).toBeHidden({ timeout: 5000 });
      } else {
        const svg = chip.locator("svg");
        const svgCount = await svg.count();
        if (svgCount > 0) {
          await svg.first().click({ force: true });
          await expect(chip).toBeHidden({ timeout: 5000 });
        }
      }
    }
  }

  await searchInput.focus();
  await page.keyboard.type(symbol, { delay: 50 });
  // Match the real row: the dropdown shows a "No symbols found" placeholder
  // (role=option) until the 300 ms search debounce resolves.
  const option = page.locator('[role="option"]', { hasText: symbol }).first();
  await option.waitFor({ state: "visible", timeout: 5000 });
  await option.click();
  const runBtn = page.locator('[data-testid="run-backtest-btn"]');
  await expect(runBtn).toBeEnabled({ timeout: 5000 });
  await runBtn.click();
}

export async function waitForBacktestResult(page: Page, testId: string = "results-table-wrapper") {
  try {
    await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 15000 });
  } catch (e) {
    const errorAlert = page.locator('[data-testid="backtest-error"]');
    if (await errorAlert.isVisible()) {
      const errorText = await errorAlert.textContent();
      throw new Error(`Backtest failed with error: ${errorText}`);
    }
    throw e;
  }
  await expect(page.locator(`[data-testid="${testId}"]`)).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-testid="backtest-error"]')).not.toBeVisible({ timeout: 5000 });
}

/**
 * The backtest right rail is a set of collapsible panels and Results starts
 * collapsed (useBacktestLayout DEFAULT_PANELS has `results: false`); it only
 * auto-opens once a run produces results. CollapsiblePanel renders nothing while
 * closed, so the results empty state is absent from the DOM until it is opened.
 * Idempotent: expands only when the panel is currently collapsed.
 */
export async function ensureResultsPanelOpen(page: Page) {
  const panel = page.locator('[data-testid="panel-results"]');
  await expect(panel).toBeVisible({ timeout: 10000 });
  if ((await panel.getAttribute("data-open")) !== "true") {
    await page.getByRole("button", { name: /Expand Results/i }).click();
    await expect(panel).toHaveAttribute("data-open", "true");
  }
}
