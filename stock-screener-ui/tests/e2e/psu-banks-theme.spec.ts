import { test, expect } from "@playwright/test";
import { setupSectorTest } from "./helpers/sectorHelpers";
import { apiRoute } from "../mocks/routeHelper";

const DEEP_LINK = "/sector?kind=theme&period=1M&group=theme:psu-banks#rotation";

const PERIODS = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"] as const;

const MEMBERS = [
  "BANKINDIA",
  "SBIN",
  "BANKBARODA",
  "PNB",
  "CANBK",
  "UNIONBANK",
  "INDIANB",
  "MAHABANK",
  "CENTRALBK",
  "IOB",
  "UCOBANK",
  "PSB",
];

const ROTATION_OVERVIEW = {
  market: "india",
  kind: "theme",
  period: "1M",
  benchmark: "NIFTY 50",
  last_updated: new Date().toISOString(),
  regime: {
    benchmark: "NIFTY 50",
    benchmark_change: 0.42,
    benchmark_1m: 1.15,
    vix: 13.4,
    vix_change: -0.2,
    breadth: 58.0,
    label: "Risk-on",
  },
  counts: { booming: 0, heating: 1, cooling: 0, dumping: 0, neutral: 0 },
  rows: [
    {
      id: "theme:psu-banks",
      name: "PSU Banks",
      kind: "theme",
      slug: "psu-banks",
      category: "Financial",
      members: 12,
      covered: 12,
      returns: {
        "1D": 0.12,
        "1W": 0.45,
        "1M": 2.34,
        "3M": 6.78,
        "6M": 9.12,
        YTD: 11.4,
        "1Y": 14.2,
      },
      rs_1m: 2.34,
      rs_1w: 0.87,
      rs_pct: 68,
      mom_pct: 64,
      rank: 1,
      rank_delta: 2,
      breadth: 72.0,
      rel_volume: 1.4,
      quadrant: "leading",
      status: "heating",
      top_movers: [
        { symbol: "BANKINDIA", change: 3.2 },
        { symbol: "PNB", change: 2.1 },
        { symbol: "SBIN", change: 1.4 },
      ],
    },
  ],
};

const THEME_DETAIL = {
  theme: {
    slug: "psu-banks",
    name: "PSU Banks",
    category: "Financial",
    description: "Public sector banks listed on the NSE",
    member_count: 12,
  },
  constituents: MEMBERS,
};

function json(body: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

test.describe("PSU Banks theme (DB-backed)", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
    // Registered after the shared setup so these specific routes win over the
    // broad `/api/sector` mock installed by setupSectorMocks.
    await page.route(apiRoute("rotation/overview"), (route) =>
      route.fulfill(json(ROTATION_OVERVIEW)),
    );
    await page.route(apiRoute("sector/themes/psu-banks"), (route) =>
      route.fulfill(json(THEME_DETAIL)),
    );
  });

  test("opens the PSU Banks theme via the rotation deep link with 1M and 3M detail", async ({
    page,
  }) => {
    await page.goto(DEEP_LINK, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("sector-analysis-view")).toBeVisible();
    await expect(page.getByTestId("sector-section-rotation")).toBeInViewport();
    await expect(page.getByTestId("rotation-tab")).toBeVisible();

    const detail = page.getByTestId("rotation-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("PSU Banks");
    await expect(detail).toContainText("1M");
    await expect(detail).toContainText("3M");
    for (const period of PERIODS) {
      await expect(detail.getByTestId(`rotation-detail-return-${period}`)).toBeVisible();
    }
  });

  test("opens the 12-member PSU Banks drawer from the rotation detail", async ({ page }) => {
    await page.goto(DEEP_LINK, { waitUntil: "domcontentloaded" });
    const membersButton = page.getByTestId("rotation-detail-members");
    await expect(membersButton).toBeVisible();
    await membersButton.click();

    const drawer = page.getByTestId("theme-members-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("PSU Banks");
    await expect(drawer).toContainText("12 members");
    for (const symbol of [
      "BANKINDIA",
      "PNB",
      "SBIN",
      "CANBK",
      "BANKBARODA",
      "UCOBANK",
    ]) {
      await expect(page.getByTestId(`theme-member-${symbol}`)).toBeVisible();
    }
  });
});
