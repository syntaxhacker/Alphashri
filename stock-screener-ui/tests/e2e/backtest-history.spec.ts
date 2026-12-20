import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  makeBacktestHistoryItem,
  makeBacktestHistoryDetails,
  mockBacktestHistoryApi,
  type BacktestHistoryApiMockOptions,
} from "../mocks/apiResponses";
import { mockBacktestStrategies } from "./helpers/backtestHelpers";

const SAVED_RUN_ID = "5f0c4f5e-5a4e-4b6a-9f5e-0d4c3b2a1f00";
const SECOND_RUN_ID = "6a1d5f6e-6b5f-4c7b-8a6f-1e5d4c3b2a11";

const STRATEGIES = {
  strategies: [{ id: "orb", name: "ORB Strategy", type: "orb", params: [] }],
};
const VARIATIONS = [
  { id: "orb-default", name: "ORB Best", strategy_type: "orb" },
  { id: "orb-aggressive", name: "ORB Aggressive", strategy_type: "orb" },
];

/** Two saved runs, newest first, as the list endpoint returns them. */
function twoSavedRuns() {
  return [
    makeBacktestHistoryItem({ id: SAVED_RUN_ID, strategy_name: "ORB Best" }),
    makeBacktestHistoryItem({
      id: SECOND_RUN_ID,
      strategy_name: "VWAP Reclaim",
      symbols: ["INFY"],
      metrics: {
        total_pnl: -2400,
        total_pnl_pct: -2.1,
        win_rate: 41.7,
        total_trades: 12,
        sharpe_ratio: -0.4,
        max_drawdown_pct: 6.2,
      },
    }),
  ];
}

/**
 * Boot /backtest with the shared shell mocks, the backtest config endpoints and
 * the history HTTP mock, then open the History tab the way a user does
 * (Results panel first, then the History tab inside it).
 */
async function openHistory(page: Page, options: BacktestHistoryApiMockOptions = {}) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockBacktestStrategies(page, {
    strategies: STRATEGIES,
    variations: VARIATIONS,
  });
  const history = await mockBacktestHistoryApi(page, options);

  await page.goto("/backtest");
  const backtestView = page.getByTestId("backtest-view");
  try {
    await expect(backtestView).toBeVisible({ timeout: 20000 });
  } catch {
    // The Vite dev server occasionally fails to mount the route's module graph
    // on a cold parallel load (the shared backtest helper reloads for the same
    // reason); one reload recovers it.
    await page.reload();
    await expect(backtestView).toBeVisible({ timeout: 20000 });
  }

  // A history load restores the variation only when the variation list is
  // already in the store. The picker lists a variation only after both the
  // strategies and variations fetches land, so this is the user-visible
  // readiness signal (no network-timing race).
  const variationInput = page.getByTestId("variation-select").getByRole("combobox");
  await variationInput.click();
  await expect(page.getByRole("option", { name: "ORB Best" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The Results panel (which owns the Results/History tabs) is closed by
  // default; a saved run is only reachable after opening it.
  const resultsPanel = page.getByTestId("panel-results");
  if ((await resultsPanel.getAttribute("data-open")) !== "true") {
    await page.getByTestId("panel-toggle-results").click();
    await expect(resultsPanel).toHaveAttribute("data-open", "true");
  }
  await page.getByTestId("backtest-tab-history").click();
  await expect(page.getByTestId("backtest-history")).toBeVisible();
  return history;
}

/** Collapse Config so the Results table gets the rail height (same as backtest.spec). */
async function collapseConfig(page: Page) {
  const panel = page.getByTestId("panel-config");
  await expect(panel).toBeVisible();
  if ((await panel.getAttribute("data-open")) === "true") {
    await page.getByTestId("panel-toggle-config").click();
    await expect(panel).toHaveAttribute("data-open", "false");
  }
}

test.describe("Backtest history", () => {
  test("loads a saved run: results, chart, variation and symbols are restored and the view switches to Results", async ({
    page,
  }) => {
    const details = makeBacktestHistoryDetails({
      id: SAVED_RUN_ID,
      variation_id: "orb-default",
      symbols: ["RELIANCE", "TCS"],
      parameters: { days: 45 },
    });
    await openHistory(page, {
      history: [makeBacktestHistoryItem({ id: SAVED_RUN_ID })],
      details: { [SAVED_RUN_ID]: details },
    });

    await page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`).click();

    // The History panel closes and Results becomes the active tab.
    await expect(page.getByTestId("backtest-tab-results")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("backtest-panel-results")).toBeVisible();

    // Configuration restored: variation + symbols. Config must still be open
    // here because a collapsed panel unmounts its body.
    await expect(page.getByTestId("variation-select").getByRole("combobox")).toHaveValue(
      "ORB Best",
    );
    const symbolField = page.getByTestId("symbol-multiselect");
    await expect(symbolField.getByText("RELIANCE", { exact: true })).toBeVisible();
    await expect(symbolField.getByText("TCS", { exact: true })).toBeVisible();

    // Results restored from the saved payload.
    await expect(page.getByTestId("results-summary")).toBeVisible();
    await collapseConfig(page);
    const relianceRow = page.getByTestId("result-row-RELIANCE");
    await expect(relianceRow).toBeVisible();
    await relianceRow.scrollIntoViewIfNeeded();
    await expect(page.getByTestId("result-row-TCS")).toBeVisible();

    // Chart restored for the saved symbols.
    await expect(page.getByTestId("chart-tab-RELIANCE")).toBeVisible();
    await expect(page.getByTestId("chart-tab-TCS")).toBeVisible();
    await expect(page.getByTestId("chart-tab-RELIANCE")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("echarts-container")).toHaveAttribute("data-symbol", "RELIANCE");
  });

  test("delete: the named confirm removes the row, a failed delete keeps it and shows the inline error", async ({
    page,
  }) => {
    const history = await openHistory(page, {
      history: twoSavedRuns(),
      deleteStatus: 500,
    });

    const confirmMessages: string[] = [];
    page.on("dialog", async (dialog) => {
      confirmMessages.push(dialog.message());
      await dialog.accept();
    });

    await page.getByTestId(`history-delete-btn-${SAVED_RUN_ID}`).click();
    const actionError = page.getByTestId("history-action-error");
    await expect(actionError).toBeVisible();
    await expect(actionError).toContainText(/Couldn't delete/);
    // The failed delete must not drop the row.
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toBeVisible();
    expect(confirmMessages[0]).toContain("ORB Best");

    // Same row, now a successful delete: it disappears and its neighbour stays.
    history.setDeleteStatus(200);
    await page.getByTestId(`history-delete-btn-${SAVED_RUN_ID}`).click();
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toHaveCount(0);
    await expect(page.getByTestId(`history-load-btn-${SECOND_RUN_ID}`)).toBeVisible();
    expect(confirmMessages).toHaveLength(2);
  });

  test("clear all removes every saved run and shows the empty state", async ({ page }) => {
    await openHistory(page, { history: twoSavedRuns() });

    const confirmMessages: string[] = [];
    page.on("dialog", async (dialog) => {
      confirmMessages.push(dialog.message());
      await dialog.accept();
    });

    await page.getByTestId("history-clear-all-btn").click();
    await expect(page.getByTestId("backtest-history-empty")).toBeVisible();
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toHaveCount(0);
    await expect(page.getByTestId(`history-load-btn-${SECOND_RUN_ID}`)).toHaveCount(0);
    await expect(page.getByTestId("history-clear-all-btn")).toBeDisabled();
    expect(confirmMessages).toHaveLength(1);
  });

  test("clear all partial failure keeps the failed row and reports the count", async ({ page }) => {
    const history = await openHistory(page, {
      history: twoSavedRuns(),
      deleteStatus: (id) => (id === SECOND_RUN_ID ? 500 : 200),
    });

    page.on("dialog", (dialog) => dialog.accept());
    await page.getByTestId("history-clear-all-btn").click();

    await expect(page.getByTestId("history-action-error")).toContainText(/Couldn't delete 1 of 2/);
    await expect(page.getByTestId(`history-load-btn-${SECOND_RUN_ID}`)).toBeVisible();
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toHaveCount(0);
    expect(history.deletedIds).toEqual([SAVED_RUN_ID]);
  });

  test("refresh error keeps the loaded rows in state and offers Retry", async ({ page }) => {
    const history = await openHistory(page, { history: twoSavedRuns() });
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toBeVisible();

    history.setListStatus(500);
    await page.getByTestId("history-refresh-btn").click();

    await expect(page.getByTestId("backtest-history-error")).toBeVisible();
    await expect(page.getByTestId("history-retry-btn")).toBeVisible();
    // Rows are kept in state: Clear All is only enabled while rows exist. The
    // error panel replaces the table while it is shown, so the rows themselves
    // are asserted after a successful Retry.
    await expect(page.getByTestId("history-clear-all-btn")).toBeEnabled();

    history.setListStatus(200);
    await page.getByTestId("history-retry-btn").click();
    await expect(page.getByTestId(`history-load-btn-${SAVED_RUN_ID}`)).toBeVisible();
    await expect(page.getByTestId(`history-load-btn-${SECOND_RUN_ID}`)).toBeVisible();
  });

  test("empty history shows the empty state", async ({ page }) => {
    await openHistory(page, { history: [] });

    await expect(page.getByTestId("backtest-history-empty")).toBeVisible();
    await expect(page.getByTestId("history-table")).toHaveCount(0);
    await expect(page.getByTestId("history-clear-all-btn")).toBeDisabled();
    await expect(page.getByTestId("history-refresh-btn")).toBeEnabled();
  });
});
