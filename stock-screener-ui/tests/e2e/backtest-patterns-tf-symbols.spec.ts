import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser, setupUserConfigMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import {
  mockBacktestStrategies,
  mockBacktestHistory,
  mockSymbolSearch,
  waitForBacktestResult,
} from "./helpers/backtestHelpers";

// Each test boots a fresh browser context against the dev bundle and mounts
// lightweight-charts; parallel workers exhaust 2-vCPU runners (renderer page
// crashes / load timeouts), while tests remain independent per page.
test.describe.configure({ mode: "serial" });

const NAV_ITEMS = [
  { testId: "nav-home", label: "HOME", href: "/home" },
  { testId: "nav-screener", label: "Screener", href: "/screener" },
  { testId: "nav-news", label: "News", href: "/news" },
  { testId: "nav-backtest", label: "Backtest", href: "/backtest" },
  { testId: "nav-paper", label: "Paper Trading", href: "/paper" },
  { testId: "nav-replay", label: "Replay", href: "/replay" },
  { testId: "nav-strategy-runner", label: "Strategy Runner", href: "/strategy-runner" },
  { testId: "nav-sector", label: "Sector Analysis", href: "/sector" },
  { testId: "nav-agri-prices", label: "Agri Prices", href: "/agri" },
  { testId: "nav-patterns", label: "Patterns", href: "/patterns" },
  { testId: "nav-strategies", label: "Strategies", href: "/strategies" },
  { testId: "nav-bots", label: "Bots", href: "/bots" },
  { testId: "nav-options", label: "Options", href: "/options" },
  { testId: "nav-index-report", label: "Index Report", href: "/report/index" },
  { testId: "nav-order-flow", label: "Order Flow", href: "/orderflow" },
  { testId: "nav-profitability", label: "Profitability", href: "/report/profit" },
  { testId: "nav-settings", label: "Settings", href: "/settings" },
];

const SEARCH_SYMBOLS = [
  { symbol: "WAAREEENER", name: "Waaree Energies Ltd" },
  { symbol: "TATASTEEL", name: "Tata Steel Ltd" },
  { symbol: "RELIANCE", name: "Reliance Industries Ltd" },
];

const DAILY_CANDLES = [
  {
    time: "2025-08-18T09:15:00",
    date: "2025-08-18",
    date_raw: "2025-08-18",
    open: 2500,
    high: 2540,
    low: 2490,
    close: 2530,
    volume: 120000,
    time_str: "09:15",
  },
  {
    time: "2025-08-19T09:15:00",
    date: "2025-08-19",
    date_raw: "2025-08-19",
    open: 2530,
    high: 2560,
    low: 2520,
    close: 2550,
    volume: 118000,
    time_str: "09:15",
  },
  {
    time: "2025-08-20T09:15:00",
    date: "2025-08-20",
    date_raw: "2025-08-20",
    open: 2550,
    high: 2580,
    low: 2540,
    close: 2570,
    volume: 126000,
    time_str: "09:15",
  },
  {
    time: "2025-08-21T09:15:00",
    date: "2025-08-21",
    date_raw: "2025-08-21",
    open: 2570,
    high: 2590,
    low: 2550,
    close: 2560,
    volume: 122000,
    time_str: "09:15",
  },
  {
    time: "2025-08-22T09:15:00",
    date: "2025-08-22",
    date_raw: "2025-08-22",
    open: 2560,
    high: 2580,
    low: 2530,
    close: 2540,
    volume: 115000,
    time_str: "09:15",
  },
  {
    time: "2025-08-25T09:15:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 2540,
    high: 2560,
    low: 2520,
    close: 2550,
    volume: 121000,
    time_str: "09:15",
  },
];

const INTRADAY_15M_CANDLES = [
  {
    time: "2025-08-25T09:15:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 3000,
    high: 3040,
    low: 2990,
    close: 3030,
    volume: 15000,
    time_str: "09:15",
  },
  {
    time: "2025-08-25T09:30:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 3030,
    high: 3060,
    low: 3020,
    close: 3050,
    volume: 14000,
    time_str: "09:30",
  },
  {
    time: "2025-08-25T09:45:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 3050,
    high: 3070,
    low: 3030,
    close: 3060,
    volume: 13500,
    time_str: "09:45",
  },
  {
    time: "2025-08-25T10:00:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 3060,
    high: 3080,
    low: 3040,
    close: 3070,
    volume: 13000,
    time_str: "10:00",
  },
  {
    time: "2025-08-25T10:15:00",
    date: "2025-08-25",
    date_raw: "2025-08-25",
    open: 3070,
    high: 3090,
    low: 3050,
    close: 3080,
    volume: 14200,
    time_str: "10:15",
  },
];

const DAILY_CHART_DATA = {
  symbol: "RELIANCE",
  timeframe: 1440,
  candles: DAILY_CANDLES,
  orb_zones: [],
  pivot_levels: [],
  week52_levels: [],
  trades: [],
  date_range: { start: "2025-08-18", end: "2025-08-25" },
  total_candles: DAILY_CANDLES.length,
  total_trades: 0,
};

const INTRADAY_15M_CHART_DATA = {
  symbol: "RELIANCE",
  timeframe: 15,
  candles: INTRADAY_15M_CANDLES,
  orb_zones: [],
  pivot_levels: [],
  week52_levels: [],
  trades: [],
  date_range: { start: "2025-08-25", end: "2025-08-25" },
  total_candles: INTRADAY_15M_CANDLES.length,
  total_trades: 0,
};

const PATTERN_CANDLES = [
  {
    time: "2025-08-04T09:15:00",
    date: "2025-08-04",
    date_raw: "2025-08-04",
    open: 101,
    high: 104,
    low: 100,
    close: 103,
    volume: 110000,
    time_str: "09:15",
  },
  {
    time: "2025-08-05T09:15:00",
    date: "2025-08-05",
    date_raw: "2025-08-05",
    open: 103,
    high: 106,
    low: 102,
    close: 105,
    volume: 115000,
    time_str: "09:15",
  },
  {
    time: "2025-08-06T09:15:00",
    date: "2025-08-06",
    date_raw: "2025-08-06",
    open: 105,
    high: 108,
    low: 104,
    close: 107,
    volume: 125000,
    time_str: "09:15",
  },
  {
    time: "2025-08-07T09:15:00",
    date: "2025-08-07",
    date_raw: "2025-08-07",
    open: 107,
    high: 108,
    low: 103,
    close: 104,
    volume: 132000,
    time_str: "09:15",
  },
  {
    time: "2025-08-08T09:15:00",
    date: "2025-08-08",
    date_raw: "2025-08-08",
    open: 104,
    high: 105,
    low: 99,
    close: 100,
    volume: 140000,
    time_str: "09:15",
  },
  {
    time: "2025-08-11T09:15:00",
    date: "2025-08-11",
    date_raw: "2025-08-11",
    open: 100,
    high: 101,
    low: 95,
    close: 96,
    volume: 138000,
    time_str: "09:15",
  },
];

const PATTERN_TRADE_DETAIL = {
  side: "SHORT",
  entry_price: 100,
  exit_price: 96,
  sl_price: 102,
  tp_price: 95,
  entry_time: "2025-08-08T09:15:00",
  exit_time: "2025-08-11T09:15:00",
  quantity: 10,
  gross_pnl: 40,
  trading_costs: 2,
  net_pnl: 38,
  net_pnl_pct: 3.8,
  exit_reason: "TP",
  hold_duration_minutes: 1440,
  matched_pattern_names: ["Bear Flag"],
  pattern_name: "Bear Flag",
  pattern_id: "bear_flag",
  match_mode: "any",
};

const PATTERN_CHART_DATA = {
  symbol: "RELIANCE",
  timeframe: 1440,
  candles: PATTERN_CANDLES,
  orb_zones: [],
  pivot_levels: [],
  week52_levels: [],
  trades: [
    {
      trade_id: 1,
      type: "entry",
      time: "2025-08-08T09:15:00",
      date: "2025-08-08",
      candle_idx: 4,
      price: 100,
      marker: { symbol: "triangle", color: "#f97316", size: 10 },
      trade: PATTERN_TRADE_DETAIL,
    },
    {
      trade_id: 1,
      type: "exit",
      time: "2025-08-11T09:15:00",
      date: "2025-08-11",
      candle_idx: 5,
      price: 96,
      marker: { symbol: "circle", color: "#22c55e", size: 10 },
      trade: PATTERN_TRADE_DETAIL,
    },
  ],
  pattern_overlays: [
    {
      trade_id: 1,
      pattern_id: "bear_flag",
      pattern_name: "Bear Flag",
      signal_date: "2025-08-08",
      match_mode: "any",
      patterns: [
        {
          pattern_id: "bear_flag",
          pattern_name: "Bear Flag",
          direction: "short",
          status: "confirmed",
          quality: "high",
          confidence: 78,
          start_date: "2025-08-06",
          end_date: "2025-08-11",
          breakout_level: 100,
          target: 95,
          stop: 102,
          rr: 2.5,
          trendlines: [
            [
              { t: "2025-08-06T09:15:00", price: 108 },
              { t: "2025-08-08T09:15:00", price: 105 },
            ],
            [
              { t: "2025-08-06T09:15:00", price: 104 },
              { t: "2025-08-08T09:15:00", price: 100 },
            ],
          ],
          pivots: [
            { t: "2025-08-06T09:15:00", price: 108, kind: "high" },
            { t: "2025-08-08T09:15:00", price: 100, kind: "low" },
          ],
        },
      ],
    },
  ],
  date_range: { start: "2025-08-04", end: "2025-08-11" },
  total_candles: PATTERN_CANDLES.length,
  total_trades: 1,
};

const ZERO_TOTALS = {
  gross_pnl: 0,
  total_costs: 0,
  net_pnl: 0,
  trades: 0,
  win_rate: 0,
  pf: 0,
  expectancy: 0,
  max_drawdown: { abs_inr: 0, pct: 0, peak_inr: 0 },
  sharpe_ratio: 0,
};

function resultRow(symbol: string, overrides: Record<string, unknown> = {}) {
  return {
    symbol,
    trades: 0,
    wins: 0,
    losses: 0,
    win_rate: 0,
    gross_pnl: 0,
    total_costs: 0,
    net_pnl: 0,
    pf: 0,
    expectancy: 0,
    max_drawdown: { abs_inr: 0, pct: 0, peak_inr: 0 },
    sharpe_ratio: 0,
    tp_exits: 0,
    sl_exits: 0,
    eod_exits: 0,
    ...overrides,
  };
}

function runResponse(
  symbol: string,
  chartData: object,
  rowOverrides: Record<string, unknown> = {},
  totalsOverrides: Record<string, unknown> = {},
) {
  return {
    results: [resultRow(symbol, rowOverrides)],
    totals: { ...ZERO_TOTALS, ...totalsOverrides },
    run_time: "2025-08-25T00:00:00Z",
    chart_data: { [symbol]: chartData },
  };
}

async function openBacktestPage(page: Page) {
  await page.goto("/backtest");
  await expect(page.locator('[data-testid="backtest-view"]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-testid="symbol-multiselect"] input')).toBeVisible({
    timeout: 15000,
  });
}

async function selectOnlySymbolAndRun(page: Page, symbol: string) {
  const input = page.locator('[data-testid="symbol-multiselect"] input');
  await input.click();
  await expect(page.locator('[data-part="multiselect-listbox"]')).toBeVisible({ timeout: 5000 });
  const clearBtn = page
    .locator('[data-testid="symbol-multiselect"]')
    .getByRole("button", { name: "Clear selection" });
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click({ force: true });
    await expect(clearBtn).toBeHidden({ timeout: 5000 });
  }
  await input.focus();
  await page.keyboard.type(symbol, { delay: 30 });
  const option = page.locator('[role="option"]', { hasText: symbol }).first();
  await expect(option).toBeVisible({ timeout: 5000 });
  await option.click();
  const runBtn = page.locator('[data-testid="run-backtest-btn"]');
  await expect(runBtn).toBeEnabled({ timeout: 5000 });
  await runBtn.click();
}

async function mockHolidays(page: Page) {
  await page.route(apiRoute("holidays"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ holidays: [] }),
    });
  });
}

async function setupBacktestMocks(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupUserConfigMocks(page);
  await mockHolidays(page);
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
  await mockBacktestHistory(page);
}

async function mockCustomSymbolSearch(page: Page) {
  const searches: string[] = [];
  await page.route(apiRoute("symbols/search"), async (route) => {
    const url = new URL(route.request().url());
    const query = url.searchParams.get("q") ?? "";
    searches.push(query);
    const needle = query.trim().toLowerCase();
    const results = SEARCH_SYMBOLS.filter(
      (item) =>
        item.symbol.toLowerCase().includes(needle) ||
        item.name.toLowerCase().includes(needle),
    );
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results, query, total: results.length }),
    });
  });
  return searches;
}

async function expectPickerSettledAfterSelect(
  page: Page,
  symbol: string,
  expectedTagCount: number,
) {
  const input = page.locator('[data-testid="symbol-multiselect"] input');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute("aria-expanded", "false");
  await expect(input).toHaveValue("");
  await expect(page.locator('[data-part="multiselect-listbox"]')).toHaveCount(0);
  const tags = page.locator('[data-testid="symbol-multiselect"] [data-part="multiselect-tag"]');
  await expect(tags).toHaveCount(expectedTagCount);
  await expect(tags.filter({ hasText: symbol })).toBeVisible();
  // The setup summary lives on backtest-empty-card and counts the selected
  // symbols as "N symbol(s)" (the old backtest-empty-setup "N selected" copy
  // was removed in the rail redesign).
  await expect(page.locator('[data-testid="backtest-empty-card"]')).toContainText(
    new RegExp(`\\b${expectedTagCount} symbol${expectedTagCount === 1 ? "" : "s"}\\b`),
  );
}

async function searchAndPickWithoutRefocus(page: Page, query: string, symbol: string) {
  await page.keyboard.type(query, { delay: 30 });
  const option = page.locator('[role="option"]', { hasText: symbol }).first();
  await expect(option).toBeVisible({ timeout: 5000 });
  await option.click();
}

test.describe("Sidebar navigation anchors", () => {
  test("renders nav items as real anchors with href attributes and link role", async ({
    page,
  }) => {
    await setupBacktestMocks(page);
    await openBacktestPage(page);
    await expect(page.locator('[data-testid="sidemenu"]')).toBeVisible({ timeout: 15000 });

    for (const item of NAV_ITEMS) {
      const link = page.locator(`[data-testid="${item.testId}"]`);
      await expect(link).toBeAttached();
      const tagName = await link.evaluate((el) => el.tagName);
      expect(tagName, `${item.testId} should render a native <a>`).toBe("A");
      await expect(link).toHaveAttribute("href", item.href);
      await expect(link).toHaveAttribute("aria-label", item.label);

      const roleLinks = page.getByRole("link", { name: item.label, exact: true });
      const matchingTestIds = await roleLinks.evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-testid")),
      );
      expect(matchingTestIds, `${item.label} should expose the link role`).toContain(item.testId);
    }

    await expect(page.locator('[data-testid="nav-backtest"]')).toBeVisible();
    await expect(page.locator('[data-testid="nav-backtest"]')).toHaveAttribute("href", "/backtest");
    await expect(page.locator('[data-testid="nav-patterns"]')).toBeVisible();
    await expect(page.locator('[data-testid="nav-patterns"]')).toHaveAttribute("href", "/patterns");
    await expect(page.getByRole("link", { name: "Backtest", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Patterns", exact: true })).toBeVisible();
  });
});

test.describe("Backtest symbol multi-search", () => {
  test("keeps focus and closes the picker after each pick, then searches again without refocusing", async ({
    page,
  }) => {
    await setupBacktestMocks(page);
    const searches = await mockCustomSymbolSearch(page);
    const runPayloads: Array<{ symbols?: string[] }> = [];
    await page.route(apiRoute("backtest/run"), async (route) => {
      const payload = (route.request().postDataJSON() ?? {}) as { symbols?: string[] };
      runPayloads.push(payload);
      const symbols = Array.isArray(payload.symbols) ? payload.symbols : [];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: symbols.map((symbol) => resultRow(symbol)),
          totals: ZERO_TOTALS,
          run_time: "2025-08-25T00:00:00Z",
          chart_data: {},
        }),
      });
    });

    await openBacktestPage(page);
    const input = page.locator('[data-testid="symbol-multiselect"] input');
    // The store starts with NETWEB + SBILIFE; clear them so the tags below
    // show only the symbols added through the sequential searches.
    const clearBtn = page
      .locator('[data-testid="symbol-multiselect"]')
      .getByRole("button", { name: "Clear selection" });
    if (await clearBtn.isVisible().catch(() => false)) {
      await clearBtn.click();
      await expect(clearBtn).toBeHidden();
    }
    await expect(
      page.locator('[data-testid="symbol-multiselect"] [data-part="multiselect-tag"]'),
    ).toHaveCount(0);

    await input.click();
    await expect(page.locator('[data-part="multiselect-listbox"]')).toBeVisible();

    await page.keyboard.type("WAA", { delay: 30 });
    const firstOption = page.locator('[role="option"]', { hasText: "WAAREEENER" }).first();
    await expect(firstOption).toBeVisible({ timeout: 5000 });
    await firstOption.click();
    await expectPickerSettledAfterSelect(page, "WAAREEENER", 1);

    // The picker must stay focused after a pick so typing immediately opens it
    // again with a fresh query — no second click on the input.
    await searchAndPickWithoutRefocus(page, "TATA", "TATASTEEL");
    await expectPickerSettledAfterSelect(page, "TATASTEEL", 2);

    await searchAndPickWithoutRefocus(page, "RELI", "RELIANCE");
    await expectPickerSettledAfterSelect(page, "RELIANCE", 3);

    expect(searches).toEqual(["WAA", "TATA", "RELI"]);
    await expect(
      page
        .locator('[data-testid="symbol-multiselect"]')
        .getByRole("button", { name: "Clear selection" }),
    ).toBeVisible();

    const runRequestPromise = page.waitForRequest(
      (request) =>
        request.url().includes("/api/backtest/run") && request.method() === "POST",
    );
    await page.locator('[data-testid="run-backtest-btn"]').click();
    const runRequest = await runRequestPromise;
    expect((runRequest.postDataJSON() as { symbols?: string[] }).symbols).toEqual([
      "WAAREEENER",
      "TATASTEEL",
      "RELIANCE",
    ]);
    await waitForBacktestResult(page, "results-summary");
    expect(runPayloads).toHaveLength(1);
    expect(runPayloads[0]?.symbols).toEqual(["WAAREEENER", "TATASTEEL", "RELIANCE"]);
  });
});

test.describe("Backtest timeframe switching", () => {
  test("fetches chart data for 15m, updates tab badge, and keeps chart visible", async ({
    page,
  }) => {
    await setupBacktestMocks(page);
    await mockSymbolSearch(page);
    const chartRequests: string[] = [];

    await page.route(apiRoute("backtest/run"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(runResponse("RELIANCE", DAILY_CHART_DATA)),
      });
    });
    await page.route(apiRoute("backtest/chart/"), async (route) => {
      const url = new URL(route.request().url());
      chartRequests.push(`${url.pathname}${url.search}`);
      if (url.searchParams.get("tf") === "15") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(INTRADAY_15M_CHART_DATA),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(DAILY_CHART_DATA),
      });
    });

    await openBacktestPage(page);
    await selectOnlySymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");

    const chart = page.locator('[data-testid="echarts-container"]');
    await expect(chart).toBeVisible({ timeout: 15000 });
    await expect(chart).toHaveAttribute("data-symbol", "RELIANCE");
    await expect(page.locator('[data-testid="tradingview-chart"]')).toBeVisible({
      timeout: 15000,
    });

    const tfBadge = page.locator('[data-testid="chart-tab-tf-RELIANCE"]');
    await expect(tfBadge).toHaveText("1D");
    const tfSelect = page.locator('[data-testid="chart-tf-select"] select');
    await expect(tfSelect).toBeVisible();
    await expect(tfSelect).toHaveValue("");
    await expect(tfSelect.locator('option[value=""]')).toHaveText("Native (1D)");

    const chartResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/backtest/chart/RELIANCE?tf=15") &&
        response.request().method() === "GET",
    );
    await tfSelect.selectOption("15");
    const chartResponse = await chartResponsePromise;
    expect(chartResponse.status()).toBe(200);
    expect(((await chartResponse.json()) as { timeframe?: number }).timeframe).toBe(15);

    expect(chartRequests).toContain("/api/backtest/chart/RELIANCE?tf=15");
    await expect(tfSelect).toHaveValue("15");
    await expect(tfBadge).toHaveText("15m");
    await expect(chart).toBeVisible();
    await expect(chart).toHaveAttribute("data-symbol", "RELIANCE");
    await expect(page.locator('[data-testid="tradingview-chart"] canvas').first()).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="backtest-error"]')).toHaveCount(0);
  });

  test("reverts the selector to Native (1D) and shows an error when the tf request fails", async ({
    page,
  }) => {
    await setupBacktestMocks(page);
    await mockSymbolSearch(page);
    const chartRequests: string[] = [];

    await page.route(apiRoute("backtest/run"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(runResponse("RELIANCE", DAILY_CHART_DATA)),
      });
    });
    await page.route(apiRoute("backtest/chart/"), async (route) => {
      const url = new URL(route.request().url());
      chartRequests.push(`${url.pathname}${url.search}`);
      if (url.searchParams.get("tf") === "15") {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ detail: "15m candles unavailable" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(DAILY_CHART_DATA),
      });
    });

    await openBacktestPage(page);
    await selectOnlySymbolAndRun(page, "RELIANCE");
    await waitForBacktestResult(page, "results-summary");

    const chart = page.locator('[data-testid="echarts-container"]');
    await expect(chart).toBeVisible({ timeout: 15000 });
    const tfBadge = page.locator('[data-testid="chart-tab-tf-RELIANCE"]');
    await expect(tfBadge).toHaveText("1D");
    const tfSelect = page.locator('[data-testid="chart-tf-select"] select');
    await expect(tfSelect).toHaveValue("");
    await expect(tfSelect.locator('option[value=""]')).toHaveText("Native (1D)");

    const failedResponsePromise = page.waitForResponse(
      (response) => response.url().includes("/api/backtest/chart/RELIANCE?tf=15"),
    );
    await tfSelect.selectOption("15");
    const failedResponse = await failedResponsePromise;
    expect(failedResponse.status()).toBe(503);

    expect(chartRequests).toContain("/api/backtest/chart/RELIANCE?tf=15");
    const error = page.locator('[data-testid="backtest-error"]');
    await expect(error).toBeVisible({ timeout: 10000 });
    await expect(error).toContainText(
      "Could not load 15m candles for RELIANCE. Keeping the previous chart.",
    );
    await expect(tfSelect).toHaveValue("");
    await expect(tfSelect.locator('option[value=""]')).toHaveText("Native (1D)");
    await expect(tfBadge).toHaveText("1D");
    await expect(chart).toBeVisible();
    await expect(page.locator('[data-testid="tradingview-chart"]')).toBeVisible({
      timeout: 15000,
    });
  });
});

test.describe("Backtest pattern overlays", () => {
  test("shows the pattern overlay label and per-trade pattern badge", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await setupBacktestMocks(page);
    await mockSymbolSearch(page);

    await page.route(apiRoute("backtest/run"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          runResponse(
            "RELIANCE",
            PATTERN_CHART_DATA,
            {
              trades: 1,
              wins: 1,
              losses: 0,
              win_rate: 100,
              gross_pnl: 40,
              total_costs: 2,
              net_pnl: 38,
              pf: 1.5,
              expectancy: 38,
              max_drawdown: { abs_inr: 0, pct: 0, peak_inr: 38 },
              sharpe_ratio: 1.0,
              tp_exits: 1,
              sl_exits: 0,
              eod_exits: 0,
            },
            {
              gross_pnl: 40,
              total_costs: 2,
              net_pnl: 38,
              trades: 1,
              win_rate: 100,
              pf: 1.5,
              expectancy: 38,
              max_drawdown: { abs_inr: 0, pct: 0, peak_inr: 38 },
              sharpe_ratio: 1.0,
            },
          ),
        ),
      });
    });
    await page.route(apiRoute("backtest/chart/"), async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PATTERN_CHART_DATA),
      });
    });

    await openBacktestPage(page);
    const runResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/backtest/run") &&
        response.request().method() === "POST",
    );
    await selectOnlySymbolAndRun(page, "RELIANCE");
    const runBody = (await (await runResponsePromise).json()) as {
      chart_data?: {
        RELIANCE?: {
          pattern_overlays?: Array<{
            trade_id: number;
            patterns?: Array<{ pattern_name?: string; trendlines?: unknown[][] }>;
          }>;
        };
      };
    };
    await waitForBacktestResult(page, "results-summary");

    // Canvas trendlines are drawn by lightweight-charts and aren't inspectable
    // from the DOM; assert the geometry reached the chart payload plus the UI
    // label/badge that exposes the active overlay.
    const overlay = runBody.chart_data?.RELIANCE?.pattern_overlays?.[0];
    expect(overlay?.trade_id).toBe(1);
    expect(overlay?.patterns?.[0]?.pattern_name).toBe("Bear Flag");
    expect(overlay?.patterns?.[0]?.trendlines?.length).toBeGreaterThanOrEqual(2);

    const chart = page.locator('[data-testid="echarts-container"]');
    await expect(chart).toBeVisible({ timeout: 15000 });
    await expect(chart).toHaveAttribute("data-symbol", "RELIANCE");
    await expect(page.locator('[data-testid="tradingview-chart"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="tradingview-chart"] canvas').first()).toBeVisible({
      timeout: 15000,
    });

    const overlayLabel = page.locator('[data-testid="chart-pattern-overlay-label"]');
    await expect(overlayLabel).toBeVisible();
    await expect(overlayLabel).toContainText("#1 Bear Flag");

    const tradesBtn = page.locator('[data-testid="chart-mode-trades"]');
    await tradesBtn.click();
    await expect(tradesBtn).toHaveAttribute("data-state", "active");
    await expect(page.locator('[data-testid="trade-charts"]')).toBeVisible({ timeout: 15000 });

    const patternBadge = page.locator('[data-testid="trade-pattern-badge-0"]');
    await expect(patternBadge).toBeVisible({ timeout: 15000 });
    await expect(patternBadge).toHaveText("Bear Flag");
    const tradeCard = page.locator('[data-trade-number="1"]');
    await expect(tradeCard).toBeVisible();
    await expect(tradeCard).toContainText("#1");
    await expect(tradeCard).toContainText("RELIANCE");
    await expect(tradeCard.locator('[data-testid="tradingview-chart"]')).toBeVisible({
      timeout: 15000,
    });
    await expect(
      tradeCard.locator('[data-testid="tradingview-chart"] canvas').first(),
    ).toBeVisible({ timeout: 15000 });
  });
});
