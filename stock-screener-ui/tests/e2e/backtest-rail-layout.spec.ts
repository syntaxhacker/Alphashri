import { test, expect, Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../mocks/apiResponses";
import {
  gotoBacktest,
  mockBacktestStrategies,
  mockSymbolSearch,
  mockBacktestRun,
  mockBacktestChart,
  mockBacktestHistory,
  mockWalkForwardRun,
  waitForBacktestResult,
} from "./helpers/backtestHelpers";

const EXIT_REASONS = ["TP", "SL", "TRAILING_STOP", "EOD"] as const;
const HOURS = [9, 10, 11, 12, 13, 14];
const HOLD_MINUTES = [15, 45, 90, 150, 240, 360, 480, 600];

const trades = Array.from({ length: 8 }, (_, i) => {
  const hour = HOURS[i % HOURS.length];
  const entry = `2024-01-${String(8 + i).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${i % 2 ? "30" : "15"}`;
  const exit = `2024-01-${String(8 + i).padStart(2, "0")}T14:30`;
  const win = i % 2 === 0;
  return {
    trade_id: i + 1,
    side: i % 3 === 0 ? "SHORT" : "LONG",
    entry_price: 2450 + i * 10,
    exit_price: 2520 + i * 10,
    entry_time: entry,
    exit_time: exit,
    quantity: 100,
    gross_pnl: win ? 7000 : -2000,
    trading_costs: 500,
    net_pnl: win ? 6500 : -2500,
    net_pnl_pct: win ? 2.65 : -0.81,
    exit_reason: EXIT_REASONS[i % EXIT_REASONS.length],
    hold_duration_minutes: HOLD_MINUTES[i],
    or_high: 2525,
    or_low: 2440,
    sl_price: 2440.2,
    tp_price: 2479.4,
  };
});

const chartData = {
  symbol: "RELIANCE",
  candles: [
    { time: "2024-01-15T09:15", date: "2024-01-15", date_raw: "2024-01-15", open: 2445, high: 2455, low: 2440, close: 2450, volume: 100000, time_str: "09:15" },
    { time: "2024-01-15T09:30", date: "2024-01-15", date_raw: "2024-01-15", open: 2450, high: 2460, low: 2448, close: 2455, volume: 120000, time_str: "09:30" },
    { time: "2024-01-15T09:45", date: "2024-01-15", date_raw: "2024-01-15", open: 2455, high: 2470, low: 2452, close: 2465, volume: 110000, time_str: "09:45" },
    { time: "2024-01-15T10:00", date: "2024-01-15", date_raw: "2024-01-15", open: 2465, high: 2480, low: 2460, close: 2475, volume: 130000, time_str: "10:00" },
    { time: "2024-01-15T14:30", date: "2024-01-15", date_raw: "2024-01-15", open: 2510, high: 2525, low: 2515, close: 2520, volume: 150000, time_str: "14:30" },
  ],
  orb_zones: [],
  pivot_levels: [],
  trades: trades.flatMap((trade) => [
    { trade_id: trade.trade_id, type: "entry", time: trade.entry_time, date: trade.entry_time.slice(0, 10), price: trade.entry_price, trade },
    { trade_id: trade.trade_id, type: "exit", time: trade.exit_time, date: trade.exit_time.slice(0, 10), price: trade.exit_price, trade },
  ]),
  date_range: { start: "2024-01-01", end: "2024-01-31" },
  total_candles: 100,
  total_trades: trades.length,
};

const netPnl = trades.reduce((sum, t) => sum + t.net_pnl, 0);

const runBody = {
  results: [
    {
      symbol: "RELIANCE",
      trades: trades.length,
      wins: 4,
      losses: 4,
      win_rate: 50,
      gross_pnl: 20000,
      total_costs: 4000,
      net_pnl: netPnl,
      pf: 1.5,
      expectancy: netPnl / trades.length,
      max_drawdown: { abs_inr: 2500, pct: 20, peak_inr: 6500 },
      sharpe_ratio: 1.25,
      tp_exits: 2,
      sl_exits: 2,
      eod_exits: 2,
    },
  ],
  totals: {
    gross_pnl: 20000,
    total_costs: 4000,
    net_pnl: netPnl,
    trades: trades.length,
    win_rate: 50,
    pf: 1.5,
    expectancy: netPnl / trades.length,
    max_drawdown: { abs_inr: 2500, pct: 20, peak_inr: 6500 },
    sharpe_ratio: 1.25,
  },
  run_time: "2024-01-01T00:00:00Z",
  chart_data: { RELIANCE: chartData },
};

async function setupBacktest(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockBacktestStrategies(page);
  await mockSymbolSearch(page);
  await mockBacktestRun(page, runBody);
  await mockBacktestChart(page, chartData);
  await mockBacktestHistory(page);
}

/** Open /backtest with RELIANCE pre-selected through the page's URL config. */
async function gotoBacktestWithSymbol(page: Page, symbol = "RELIANCE") {
  await page.goto(`/backtest?symbols=${symbol}`);
  await page.waitForSelector('[data-testid="backtest-view"]', { timeout: 15000 });
  await page.reload();
  await page.waitForSelector('[data-testid="backtest-view"]', { timeout: 15000 });
  await expect(page.locator('[data-testid="symbol-multiselect"]')).toContainText(symbol, {
    timeout: 10000,
  });
}

/** Run RELIANCE and wait for the mocked POST response, not just the UI. */
async function runReliance(page: Page) {
  const response = page.waitForResponse(
    (r) => /\/api\/backtest\/run/.test(r.url()) && r.request().method() === "POST",
  );
  const runBtn = page.locator('[data-testid="run-backtest-btn"]');
  await expect(runBtn).toBeEnabled();
  await runBtn.click();
  const res = await response;
  expect(res.ok()).toBeTruthy();
  // The results table row is the post-run anchor; the summary header is owned
  // by a separate layout lane, so this rail spec does not depend on it.
  await waitForBacktestResult(page, "results-table");
  await expect(page.locator('[data-testid="result-row-RELIANCE"]')).toBeVisible();
}

/** Select a stage tab and wait for the one body it mounts. Idempotent. */
async function selectStage(page: Page, id: string) {
  const toggle = page.locator(`[data-testid="panel-toggle-${id}"]`);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-selected")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`[data-testid="stage-body-${id}"]`)).toBeVisible();
  return toggle;
}

/** Select a Robustness sub-tab (Walk-forward / Monte Carlo). Idempotent. */
async function selectRobustnessTab(page: Page, id: "walkforward" | "montecarlo") {
  await selectStage(page, "robustness");
  const tab = page.locator(`[data-testid="panel-toggle-${id}"]`);
  await expect(tab).toBeVisible();
  if ((await tab.getAttribute("aria-selected")) !== "true") {
    await tab.click();
  }
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`[data-testid="panel-body-${id}"]`)).toBeVisible();
  return tab;
}

// Shared-container /dev/shm is 64MB; keep Chromium off it so heavy pages
// under parallel agent load do not crash the renderer.
test.use({ launchOptions: { args: ["--disable-dev-shm-usage"] } });

test.describe("Backtest right rail layout", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(async ({ page }) => {
    await setupBacktest(page);
  });

  test("1600x1000: Run card + Config fit in the rail and the post-run Results stage fills the workspace", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await gotoBacktestWithSymbol(page);
    await runReliance(page);
    await selectStage(page, "results");

    const rail = page.locator('[data-testid="backtest-rail"]');
    const railScroll = page.locator('[data-testid="backtest-rail-scroll"]');
    await expect(rail).toBeVisible();
    await expect(railScroll).toBeVisible();
    const scrollBox = (await railScroll.boundingBox())!;

    // The rail owns the controls (Run card, Config, Run index); Results owns
    // the workspace stage. Config stays mounted and consumes the free height.
    const runCard = (await page.locator('[data-testid="run-card"]').boundingBox())!;
    const configBand = (await page.locator('[data-testid="config-band"]').boundingBox())!;
    const resultsBody = (await page.locator('[data-testid="stage-body-results"]').boundingBox())!;
    expect(configBand.height).toBeGreaterThan(200);
    expect(resultsBody.height).toBeGreaterThan(200);
    expect(runCard.y).toBeGreaterThanOrEqual(scrollBox.y);
    expect(configBand.y + configBand.height).toBeLessThanOrEqual(scrollBox.y + scrollBox.height);

    // Every stage tab stays visible on one strip.
    const tabBoxes = [];
    for (const id of ["chart", "results", "trades", "edge", "robustness"]) {
      const toggle = page.locator(`[data-testid="panel-toggle-${id}"]`);
      await expect(toggle).toBeVisible();
      tabBoxes.push((await toggle.boundingBox())!);
    }
    for (const box of tabBoxes) {
      expect(Math.abs(box.y - tabBoxes[0].y)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(box.height - tabBoxes[0].height)).toBeLessThanOrEqual(0.5);
    }
    await expect(page.locator('[data-testid="results-table"]')).toBeVisible();

    // No horizontal overflow anywhere along the page / view / rail chain.
    const widths = await page.evaluate(() => ({
      inner: window.innerWidth,
      doc: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      view: (document.querySelector('[data-testid="backtest-view"]') as HTMLElement).scrollWidth,
      viewClient: (document.querySelector('[data-testid="backtest-view"]') as HTMLElement).clientWidth,
      rail: (document.querySelector('[data-testid="backtest-rail"]') as HTMLElement).scrollWidth,
      railClient: (document.querySelector('[data-testid="backtest-rail"]') as HTMLElement).clientWidth,
    }));
    expect(widths.doc).toBeLessThanOrEqual(widths.inner);
    expect(widths.body).toBeLessThanOrEqual(widths.inner);
    expect(widths.view).toBeLessThanOrEqual(widths.viewClient + 1);
    expect(widths.rail).toBeLessThanOrEqual(widths.railClient + 1);
  });

  test("440px rail: trade ledger keeps outcome columns readable and advertises horizontal scroll", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await gotoBacktestWithSymbol(page);
    await runReliance(page);
    // The rail defaults to 360px; drive the real resizer to 440 (ArrowLeft
    // widens by 16px) so this measures the same rail the old accordion did.
    const resizer = page.locator('[data-testid="backtest-rail-resizer"]');
    await resizer.focus();
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press("ArrowLeft");
    }
    await expect(resizer).toHaveAttribute("aria-valuenow", "440");
    await expect(page.locator('[data-testid="backtest-rail"]')).toBeVisible();
    expect((await page.locator('[data-testid="backtest-rail"]').boundingBox())!.width).toBeCloseTo(440, 0);
    // Trades is its own stage now (the rail no longer hosts the ledger).
    await selectStage(page, "trades");

    await expect(page.locator('[data-testid="trade-history-panel"]')).toBeVisible();
    const table = page.locator('[data-testid="trade-history-table"]');
    await expect(table).toBeVisible();

    const region = page.locator('[data-testid="trade-history-panel"] [data-scroll="horizontal"]');
    await expect(region).toHaveAttribute("data-scroll", "horizontal");
    const hint = page.locator('[data-testid="trade-history-table-scroll-hint"]');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(/Scroll →/);

    for (const id of ["#", "net_pnl", "net_pnl_pct", "side", "pattern", "entry_time"]) {
      await expect(table.locator(`th[id="paper-tanstack-header-${id}"]`)).toBeAttached();
    }

    expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);

    // Read the region and every header rect in one DOM snapshot so a concurrent
    // reflow cannot shift the table between the two measurements.
    const snapshot = async () =>
      page.evaluate(() => {
        const regionEl = document.querySelector(
          '[data-testid="trade-history-panel"] [data-scroll="horizontal"]',
        ) as HTMLElement;
        const rr = regionEl.getBoundingClientRect();
        const header = (id: string) => {
          const el = document.querySelector(
            `[data-testid="trade-history-table"] th[id="paper-tanstack-header-${id}"]`,
          ) as HTMLElement | null;
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, width: r.width };
        };
        const ids = ["#", "net_pnl", "net_pnl_pct", "side", "pattern", "entry_time"];
        return {
          region: { x: rr.x, width: rr.width },
          headers: Object.fromEntries(ids.map((id) => [id, header(id)])),
        };
      });

    const first = await snapshot();
    for (const id of ["#", "net_pnl", "net_pnl_pct", "side", "pattern"]) {
      const b = first.headers[id]!;
      expect(b, `${id} header exists`).not.toBeNull();
      expect(b.x, `${id} left edge`).toBeGreaterThanOrEqual(first.region.x - 1);
      expect(b.x + b.width, `${id} right edge`).toBeLessThanOrEqual(
        first.region.x + first.region.width + 1,
      );
    }
    expect(first.headers.entry_time!.x).toBeLessThan(first.region.x + first.region.width);

    // Keyboard parity: the focused scroll region really moves sideways.
    await region.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);

    const after = await snapshot();
    expect(after.headers.entry_time!.x + after.headers.entry_time!.width).toBeLessThanOrEqual(
      after.region.x + after.region.width + 1,
    );
  });

  test("Edge AI: sections render and the profile fits at 1366x768", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await gotoBacktestWithSymbol(page);
    await runReliance(page);
    await selectStage(page, "edge");

    const edge = page.locator('[data-testid="edge-panel"]');
    await expect(edge).toBeVisible();
    await expect(edge).toHaveAttribute("role", "region");
    for (const section of ["time-of-day", "weekday", "hold"]) {
      await expect(page.locator(`[data-testid="edge-section-${section}"]`)).toBeAttached();
    }
    // Measured: the Edge profile fits the stage at 768px, so nothing is
    // clipped and the last section is reachable without scrolling.
    const body = page.locator('[data-testid="stage-body-edge"]');
    expect(await body.evaluate((el) => el.scrollHeight <= el.clientHeight + 2)).toBe(true);

    const lastSection = page.locator('[data-testid="edge-section-hold"]');
    await lastSection.scrollIntoViewIfNeeded();
    await expect(lastSection).toBeVisible();
    await expect(lastSection).toBeInViewport();
  });

  test("Walk-forward: compact before a run, results land in the stage, Run stays available", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await gotoBacktest(page);
    await selectRobustnessTab(page, "walkforward");
    await mockWalkForwardRun(page);

    const body = page.locator('[data-testid="panel-body-walkforward"]');
    const runBtn = page.locator('[data-testid="wfo-run-btn"]');
    await expect(runBtn).toBeVisible();
    const before = await body.evaluate((el) => {
      const scrollport = el.parentElement as HTMLElement;
      return { sh: scrollport.scrollHeight, ch: scrollport.clientHeight };
    });
    // Compact before any result: the content hugs its form instead of
    // stretching with blank space, so nothing is clipped yet.
    expect(before.sh).toBeLessThanOrEqual(before.ch + 2);

    await page.locator('[data-testid="wfo-symbols-input"]').fill("RELIANCE, TCS, INFY");
    const response = page.waitForResponse(
      (r) => r.url().includes("/api/backtest/walkforward") && r.request().method() === "POST",
    );
    await runBtn.click();
    expect((await response).ok()).toBeTruthy();
    await expect(page.locator('[data-testid="wfo-results"]')).toBeVisible();
    await expect(page.locator('[data-testid="wfo-windows-table"]')).toBeVisible();

    const after = await body.evaluate((el) => {
      const scrollport = el.parentElement as HTMLElement;
      return { sh: scrollport.scrollHeight, ch: scrollport.clientHeight };
    });
    // The stage is tall enough for the mocked window table: results expand
    // inside it without clipping, and the run bar stays reachable.
    expect(after.sh).toBeLessThanOrEqual(after.ch + 2);
    await expect(page.locator('[data-testid="wfo-windows-table-frame"]')).toBeVisible();
    await expect(runBtn).toBeVisible();
    await expect(runBtn).toBeEnabled();
  });

  test("Stage tabs switch exactly one mounted body and keep the strip aligned", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await gotoBacktest(page);

    const ids = ["chart", "results", "trades", "edge", "robustness"];
    const boxes = async () =>
      Promise.all(
        ids.map(async (id) => {
          const b = (await page.locator(`[data-testid="panel-toggle-${id}"]`).boundingBox())!;
          return { id, y: b.y, height: b.height };
        }),
      );
    const rows = await boxes();
    for (const row of rows) {
      expect(Math.abs(row.y - rows[0].y)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(row.height - rows[0].height)).toBeLessThanOrEqual(0.5);
    }

    // One selection, one body: switching stages unmounts the previous panel.
    const chartToggle = page.locator('[data-testid="panel-toggle-chart"]');
    const resultsToggle = page.locator('[data-testid="panel-toggle-results"]');
    await expect(chartToggle).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-testid="stage-body-chart"]')).toBeVisible();

    await resultsToggle.click();
    await expect(resultsToggle).toHaveAttribute("aria-selected", "true");
    await expect(chartToggle).toHaveAttribute("aria-selected", "false");
    await expect(page.locator('[data-testid="stage-body-results"]')).toBeVisible();
    await expect(page.locator('[data-testid="stage-body-chart"]')).toHaveCount(0);

    // Robustness nests its own sub-tab strip with the same one-body contract.
    await selectStage(page, "robustness");
    await selectRobustnessTab(page, "walkforward");
    await page.locator('[data-testid="panel-toggle-montecarlo"]').click();
    await expect(page.locator('[data-testid="panel-body-montecarlo"]')).toBeVisible();
    await expect(page.locator('[data-testid="panel-body-walkforward"]')).toHaveCount(0);
  });
});
