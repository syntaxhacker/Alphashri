import { test, expect, type Page, type Route } from "@playwright/test";
import { apiRoute } from "../mocks/routeHelper";
import { setupSectorTest } from "./helpers/sectorHelpers";

const MONTHS = Array.from(
  { length: 12 },
  (_, index) => `2025-${String(index + 1).padStart(2, "0")}`,
);

type Market = "india" | "america";

// Hand-compounded base-100 indexes (2dp) for each generated series' rounded
// monthly_returns, in sector order; the benchmark compounds +1% monthly.
const COMPOUNDED_INDEXES = [
  [97, 95.06, 94.11, 94.11, 95.05, 96.95, 99.86, 96.86, 94.93, 93.98, 93.98, 94.92],
  [98, 97.02, 97.02, 97.99, 99.95, 102.95, 99.86, 97.86, 96.88, 96.88, 97.85, 99.81],
  [99, 99, 99.99, 101.99, 105.05, 101.9, 99.86, 98.86, 98.86, 99.85, 101.85, 104.9],
];

function historyFixture(market: Market, years: number) {
  const names = ["Technology", "Financials", "Energy"].map((name) =>
    market === "america" ? `US ${name}` : name,
  );
  const series: Array<{
    name: string;
    is_benchmark: boolean;
    monthly_returns: number[];
    compounded_index: (number | null)[];
    ranks: (number | null)[];
  }> = names.map((name, index) => ({
    name,
    is_benchmark: false,
    monthly_returns: MONTHS.map((_, month) => ((index + month) % 7) - 3),
    compounded_index: COMPOUNDED_INDEXES[index] ?? [],
    ranks: MONTHS.map((_, month) => ((index + month) % 3) + 1),
  }));
  series.push({
    name: market === "america" ? "S&P 500" : "NIFTY 50",
    is_benchmark: true,
    monthly_returns: MONTHS.map(() => 1),
    compounded_index: [
      101, 102.01, 103.03, 104.06, 105.1, 106.15, 107.21, 108.29, 109.37, 110.46, 111.57, 112.68,
    ],
    ranks: MONTHS.map(() => null),
  });
  return {
    market,
    years,
    cached: false,
    months: MONTHS,
    as_of: market === "america" ? `2027-${String(years).padStart(2, "0")}-28` : "2026-06-30",
    last_updated: "2026-01-01T00:00:00Z",
    source: "fixture",
    disclaimer: "Past performance is not indicative of future results.",
    universe: names,
    series,
    risk: names.map((name, index) => ({
      name,
      max_drawdown: -10 - index,
      current_drawdown: index === 0 ? -2 : 0,
      recovery_days: index,
      sharpe: index === 2 ? null : 0.5 + index,
      volatility: index === 2 ? null : 15 + index,
    })),
    seasonality: names.flatMap((name) =>
      Array.from({ length: 12 }, (_, month) => ({
        name,
        month: month + 1,
        avg_return: ((month + name.length) % 5) - 2,
        hit_rate: 0.5,
        n: years,
      })),
    ),
    persistence: {
      by_sector: [],
      transition_matrix: [
        [0.6, 0.3, 0.1],
        [0.2, 0.5, 0.3],
        [0.1, 0.2, 0.7],
      ],
      // 3 sectors x 11 adjacent observed pairs (benchmark ranks are null) = 33;
      // for a 3-sector universe every rank lands in the single Top 3 band.
      transition_n: 33,
      bands: [{ id: "top", label: "Top 3", min_rank: 1, max_rank: 3 }],
      band_transitions: [{ source_band: "top", target_band: "top", count: 33 }],
    },
  };
}

async function mockHistory(
  page: Page,
  handler: (params: URLSearchParams, route: Route) => Promise<void>,
) {
  const requests: URLSearchParams[] = [];
  await page.route(apiRoute("sector/history**"), async (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    await handler(params, route);
  });
  return requests;
}

function paramsFrom(params: URLSearchParams) {
  return {
    market: params.get("market") as Market,
    years: Number(params.get("years")),
  };
}

async function fulfillFixture(params: URLSearchParams, route: Route) {
  const { market, years } = paramsFrom(params);
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(historyFixture(market, years)),
  });
}

test.describe("Sector History", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("renders overview charts and the rotation lab", async ({ page }) => {
    await mockHistory(page, fulfillFixture);
    await page.goto("/sector?tab=history");

    await expect(page.getByTestId("sector-history-tab")).toBeVisible();
    await expect(page.getByTestId("history-rank-heatmap")).toBeVisible();
    await expect(page.getByTestId("history-seasonality")).toBeVisible();
    await expect(page.getByTestId("history-persistence")).toBeVisible();
    await expect(page.getByTestId("history-rotation-timeline")).toBeVisible();
    await expect(page.getByTestId("sector-history-risk-table")).toBeVisible();
    // The header reports the newest month that actually carries a rank, not
    // the fixture's `as_of` metadata (which can lead or lag the payload).
    await expect(page.getByTestId("sector-history-asof")).toHaveText("As of 2025-12-31");

    const labToggle = page
      .getByTestId("sector-history-view-toggle")
      .getByRole("button", { name: "Rotation Lab" });
    await expect(labToggle).toBeVisible();
    await labToggle.click();
    for (const testId of [
      "sector-history-lab-sankey-panel",
      "sector-history-lab-movers-panel",
      "sector-history-lab-drawdown-panel",
      "sector-history-lab-seasonality-panel",
      "sector-history-lab-rs-panel",
      "sector-history-lab-trail-panel",
    ]) {
      await expect(page.getByTestId(testId)).toBeVisible();
    }
    await expect(page.getByTestId("sector-history-lab-sankey-panel")).toContainText(
      "Rank transitions",
    );
    await expect(page.getByTestId("sector-history-lab-sankey-panel")).toContainText(
      "n=33 monthly transitions",
    );
    await expect(page.getByTestId("sector-history-lab-sankey-panel")).toContainText("Top 3");
    await expect(page.getByTestId("sector-history-lab-movers-panel")).toContainText(
      "Monthly movers",
    );
    await expect(page.getByTestId("sector-history-lab-drawdown-panel")).toContainText(
      "Monthly drawdown · Financials",
    );
    await expect(page.getByTestId("sector-history-lab-seasonality-panel")).toContainText(
      "Seasonality · Financials",
    );
    await expect(page.getByTestId("sector-history-lab-rs-panel")).toContainText(
      "Relative strength · Financials vs NIFTY 50",
    );
    // Both charts render only from the backend compounded_index legs.
    await expect(page.getByTestId("history-underwater-chart")).toBeVisible();
    await expect(page.getByTestId("history-relative-strength-chart")).toBeVisible();
    await expect(page.getByTestId("sector-history-lab-trail-panel")).toContainText(
      "RS momentum trail · Financials",
    );

    const sector = page.getByTestId("sector-history-lab-sector").locator("select");
    await expect(sector).toHaveValue("Financials");
    await expect(sector.locator("option")).toHaveCount(3);
    await sector.selectOption({ label: "Energy" });
    await expect(page.getByTestId("sector-history-lab-drawdown-panel")).toContainText(
      "Monthly drawdown · Energy",
    );
  });

  test("keeps the last risk row above the 1600×1000 evidence viewport edge", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await mockHistory(page, fulfillFixture);
    await page.goto("/sector?tab=history");
    await expect(page.getByTestId("sector-history-risk-table")).toBeVisible();
    const lastRow = page.getByTestId(/^sector-history-risk-row-/).last();
    await expect(lastRow).toBeVisible();

    // Develop layout: single-page SectorPage sizes history to its content
    // (SectorPage.tsx SectionShell overflow-visible), so the page scroller —
    // not the overview box — is the scrollport. Its content ends with the
    // overview's pb-6 (24px) below the disclaimer, then gap-2 (8px) and the
    // risk panel body's p-2 (8px). Scrolling the panel into view once races
    // the panels above it settling, so drive the page scroller to its bottom
    // on every poll and require the last row fully inside that viewport: at
    // least the 24+8+8 padding stack above the scroller's bottom edge, its
    // own 8px panel padding intact below it, and not past the 1000px edge.
    const scroller = page.getByTestId("sector-tab-content");
    const rowTestId = await lastRow.getAttribute("data-testid");
    expect(rowTestId).not.toBeNull();
    await expect
      .poll(() =>
        scroller.evaluate((node, testId) => {
          node.scrollTop = node.scrollHeight;
          const row = node.querySelector(`[data-testid="${testId}"]`);
          const panel = node.querySelector('[data-testid="sector-history-risk-panel"]');
          if (!row || !panel) return false;
          const rowRect = row.getBoundingClientRect();
          const panelRect = panel.getBoundingClientRect();
          const boxRect = node.getBoundingClientRect();
          return (
            rowRect.top >= boxRect.top &&
            boxRect.bottom - rowRect.bottom >= 40 &&
            panelRect.bottom - rowRect.bottom >= 7.5 &&
            rowRect.bottom <= window.innerHeight
          );
        }, rowTestId),
      )
      .toBe(true);
  });

  test("refetches with market and years params and updates rendered data", async ({ page }) => {
    const requests = await mockHistory(page, fulfillFixture);
    await page.goto("/sector?tab=history");
    await expect(page.getByTestId("history-rank-heatmap")).toBeVisible();
    await expect
      .poll(() => requests.map((params) => params.toString()))
      .toEqual(["market=india&years=5"]);

    const labToggle = page
      .getByTestId("sector-history-view-toggle")
      .getByRole("button", { name: "Rotation Lab" });
    await expect(labToggle).toBeVisible();
    await labToggle.click();
    await page.getByTestId("sector-market-selector").getByText("US").click();

    // Market/year switches change the feed and the rendered data; the as-of
    // date stays pinned to the last ranked month in the fixture (2025-12).
    await expect(page.getByTestId("sector-history-asof")).toHaveText("As of 2025-12-31");
    await expect
      .poll(() => requests.map((params) => params.toString()))
      .toEqual(["market=india&years=5", "market=america&years=5"]);
    await expect(page.getByTestId("sector-history-lab-drawdown-panel")).toContainText(
      "Monthly drawdown · US Financials",
    );

    await page.getByTestId("sector-history-years").locator("select").selectOption({ label: "10Y" });
    await expect(page.getByTestId("sector-history-asof")).toHaveText("As of 2025-12-31");
    await expect
      .poll(() => requests.map((params) => params.toString()))
      .toEqual(["market=india&years=5", "market=america&years=5", "market=america&years=10"]);
    await expect(page.getByTestId("sector-history-lab-sankey-panel")).toContainText("10Y");
    await expect(page.getByTestId("sector-history-lab-sankey-panel")).toContainText(
      "n=33 monthly transitions",
    );
  });

  test("shows the loading state until the first response arrives", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mockHistory(page, async (params, route) => {
      await gate;
      await fulfillFixture(params, route);
    });

    await page.goto("/sector?tab=history");
    await expect(page.getByTestId("sector-history-loading")).toBeVisible();
    await expect(page.getByTestId("sector-history-loading")).toContainText(
      "Loading sector history",
    );

    release();
    await expect(page.getByTestId("history-rank-heatmap")).toBeVisible();
    await expect(page.getByTestId("sector-history-loading")).toHaveCount(0);
  });

  test("shows the error state for an unavailable backend", async ({ page }) => {
    await mockHistory(page, async (_params, route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "sector_history_unavailable" }),
      });
    });

    await page.goto("/sector?tab=history");
    const error = page.getByTestId("sector-history-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("Sector history is temporarily unavailable. Try again.");
    await expect(page.getByTestId("sector-history-retry")).toBeVisible();
  });

  test("shows the empty state for a malformed payload", async ({ page }) => {
    await mockHistory(page, async (_params, route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({}),
      });
    });

    await page.goto("/sector?tab=history");
    await expect(page.getByTestId("sector-history-empty")).toContainText("No sector history");
    await expect(page.getByTestId("sector-history-empty")).toContainText(
      "No history is available for India over 5Y.",
    );
  });
});
