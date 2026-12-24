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

  // While a run is in flight the page polls GET /api/backtest/progress. Left
  // unmocked it reaches the real backend, whose 401 with a Bearer challenge
  // ends the mocked session and bounces the page to /login mid-test. An idle
  // frame (running: false) is ignored by the poller, so the mocked run's own
  // response still drives the UI.
  await page.route(apiRoute("backtest/progress"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ current: 0, total: 0, message: "", running: false }),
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
  // One navigation per call. The old goto + reload (and callers that also
  // called gotoBacktest before runBacktest/clickFirstTradeRow, which navigate
  // themselves) loaded the lazy /backtest route chunk up to four times. On a
  // cold or contended shared dev server that left the route on its Suspense
  // spinner and the stage strip (`panel-toggle-results`) never mounted inside
  // the test timeout. Wait for the strip itself, not just the page shell.
  await page.goto("/backtest");
  await page.waitForSelector('[data-testid="backtest-view"]', { timeout: 30000 });
  await page.waitForSelector('[data-testid="stage-tabs"]', { timeout: 30000 });
}

export async function selectSymbolAndRun(page: Page, symbol: string = "RELIANCE") {
  // Do not wait for load-state "networkidle": the app shell keeps SSE streams
  // and background pollers open, so the page can stay non-idle forever even
  // though it is fully usable (CI proved it: networkidle timed out after 30s
  // with the Backtest form rendered). Wait for the real state the next step
  // needs - the symbol input present and editable - and let Playwright's
  // actionability checks cover the rest.
  const searchInput = page.locator('[data-testid="symbol-multiselect"] input');
  await expect(searchInput).toBeVisible();
  await expect(searchInput).toBeEditable();
  await searchInput.click();
  await expect(page.locator('[data-part="multiselect-listbox"]')).toBeVisible({ timeout: 5000 });

  const clearBtn = page
    .locator('[data-testid="symbol-multiselect"]')
    .getByRole("button", { name: "Clear selection" });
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
 * The backtest stage mounts exactly one body at a time and Chart is the
 * default, so an empty-state check must select the Results tab first. Address
 * the tab by its stable data-testid and wait for the body it controls:
 * aria-selected is the tab's own state, stage-body-results the mounted panel.
 * Idempotent: selects only when Results is not already active.
 */
export async function ensureResultsPanelOpen(page: Page) {
  const tab = page.locator('[data-testid="panel-toggle-results"]');
  await expect(tab).toBeVisible({ timeout: 10000 });
  if ((await tab.getAttribute("aria-selected")) !== "true") {
    await tab.click();
  }
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-testid="stage-body-results"]')).toBeVisible({ timeout: 10000 });
}

export interface MockWalkForwardRunHandle {
  /** Every POST body captured by the route handler, in arrival order. */
  requests: Array<Record<string, unknown>>;
}

export interface MockWalkForwardRunOptions {
  /** Route-handler delay (ms) before fulfilling — drives loading-state tests. */
  delayMs?: number;
  /** Non-2xx status to fulfil with `{ detail }` (walk-forward error tests). */
  status?: number;
  detail?: string;
  /** Fulfil a schema-valid response whose per-symbol windows are empty and totals are zero. */
  emptyWindows?: boolean;
}

/**
 * Echo mock for POST /api/backtest/walkforward: the response is built from
 * the captured request body (strategy/symbols echoed, window sessions spaced
 * by the submitted train/test/step triplet), mirroring the response shape in
 * src/types/walkforward.ts. Register after gotoBacktest is fine too — later
 * registrations take precedence over earlier ones for the same route.
 */
export async function mockWalkForwardRun(
  page: Page,
  opts: MockWalkForwardRunOptions = {},
): Promise<MockWalkForwardRunHandle> {
  const handle: MockWalkForwardRunHandle = { requests: [] };
  await page.route(apiRoute("backtest/walkforward"), async (route) => {
    let body: Record<string, unknown> = {};
    try {
      body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    } catch {
      body = {};
    }
    handle.requests.push(body);

    if (opts.delayMs && opts.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    }

    if (opts.status && opts.status >= 400) {
      await route.fulfill({
        status: opts.status,
        contentType: "application/json",
        body: JSON.stringify({ detail: opts.detail ?? "Walk-forward request failed in mock" }),
      });
      return;
    }

    const strategy =
      typeof body.strategy_id === "string" && body.strategy_id
        ? body.strategy_id
        : typeof body.strategy === "string" && body.strategy
          ? body.strategy
          : "orb";
    const symbols =
      Array.isArray(body.symbols) && body.symbols.length > 0
        ? body.symbols.map(String)
        : ["NETWEB"];
    const barMode = typeof body.train_bars === "number";
    const positiveInt = (v: unknown, fallback: number) =>
      typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.trunc(v) : fallback;
    const train = barMode ? positiveInt(body.train_bars, 100) : positiveInt(body.train_days, 10);
    const test = barMode ? positiveInt(body.test_bars, 50) : positiveInt(body.test_days, 5);
    const step = barMode ? positiveInt(body.step_bars, 50) : positiveInt(body.step_days, 5);

    const windowFor = (windowIdx: number) => ({
      window_idx: windowIdx,
      train_start: 0,
      train_end: 0,
      test_start: 0,
      test_end: 0,
      train_start_time: "2026-01-05T09:15:00",
      test_start_time: "2026-01-19T09:15:00",
      chosen_params: {},
      train_score: 2500,
      test_trade_count: windowIdx === 0 ? 2 : 1,
      test_net_pnl: windowIdx === 0 ? 1500 : -500,
      test_dropped_count: 0,
      ...(barMode
        ? {}
        : {
            train_session: windowIdx * step,
            test_session: windowIdx * step + train + test - 1,
          }),
    });

    const perSymbol: Record<string, unknown> = {};
    for (const symbol of symbols) {
      const windows = opts.emptyWindows ? [] : [windowFor(0), windowFor(1)];
      perSymbol[symbol] = {
        windows,
        oos_trades: [],
        oos_trade_count: opts.emptyWindows ? 0 : 3,
        total_oos_net_pnl: opts.emptyWindows ? 0 : 1000,
        oos_gross_pnl: opts.emptyWindows ? 0 : 1300,
        window_count: windows.length,
        bars: 1000,
        sessions: 40,
      };
    }

    const response = {
      strategy,
      requested_strategy: strategy,
      variation_id: typeof body.variation_id === "string" ? body.variation_id : null,
      config: {
        strategy,
        requested_strategy: strategy,
        symbols,
        days: typeof body.days === "number" ? body.days : 90,
        start: null,
        end: null,
        params:
          body.params && typeof body.params === "object" && !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {},
        param_grid: Array.isArray(body.param_grid) ? body.param_grid : [{}],
        window_mode: barMode ? "bars" : "days",
        ...(barMode
          ? { train_bars: train, test_bars: test, step_bars: step }
          : { train_days: train, test_days: test, step_days: step }),
        warmup_bars: 0,
        warmup_days: null,
        include_costs: typeof body.include_costs === "boolean" ? body.include_costs : true,
        timeframe: 5,
        score: "net_pnl",
      },
      per_symbol: perSymbol,
      oos_trades: [],
      totals: {
        oos_net_pnl: opts.emptyWindows ? 0 : symbols.length * 1000,
        oos_gross_pnl: opts.emptyWindows ? 0 : symbols.length * 1300,
        oos_trades: opts.emptyWindows ? 0 : symbols.length * 3,
        windows: opts.emptyWindows ? 0 : symbols.length * 2,
        symbols_tested: symbols.length,
        symbols_succeeded: opts.emptyWindows ? 0 : symbols.length,
        symbols_skipped: opts.emptyWindows ? symbols.length : 0,
      },
      skipped_symbols: [],
      cache_key: "e2e-walkforward-cache-key",
      run_time: "2026-01-01T00:00:00Z",
    };

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(response),
    });
  });
  return handle;
}
