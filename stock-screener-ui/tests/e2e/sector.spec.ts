/**
 * Sector single-page E2E + visual evidence.
 *
 * `/sector` is one scrollport with four stacked sections and an anchor rail; the
 * old tab locators no longer describe the page. Screenshots are written only
 * with SCREENSHOT_EVIDENCE=1 so ordinary runs leave the evidence folder alone.
 */
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupSectorTest, gotoSector } from "./helpers/sectorHelpers";
import { navigateToSectorViaSidebar } from "./helpers/flowsB";
import { apiRoute } from "../mocks/routeHelper";

const SECTION_IDS = ["overview", "rotation", "correlation", "history"] as const;
type SectionId = (typeof SECTION_IDS)[number];

test.describe("Sector Dashboard - Navigation and Display", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should navigate to sector dashboard view", async ({ page }) => {
    await navigateToSectorViaSidebar(page);
    expect(page.url()).toContain("/sector");
  });

  test("should display Sector Dashboard title", async ({ page }) => {
    await gotoSector(page);
    const sectorView = page.getByTestId("sector-analysis-view");
    await expect(sectorView).toBeVisible();
    await expect(sectorView).toContainText("Sector Dashboard");
  });

  test("should display subtitle about real-time performance", async ({ page }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-header")).toBeVisible();
    await expect(page.getByTestId("sector-analysis-view")).toContainText(
      "Real-time sector performance",
    );
  });

  test("should display market toggle buttons India and US", async ({ page }) => {
    await gotoSector(page);
    const header = page.getByTestId("sector-header");
    await expect(header.getByRole("button", { name: "India" })).toBeVisible();
    await expect(header.getByRole("button", { name: "US" })).toBeVisible();
  });

  test("should expose an anchor rail of four section links and no tab bar", async ({ page }) => {
    await gotoSector(page);
    const nav = page.getByTestId("sector-section-nav");
    await expect(nav).toBeVisible();
    await expect(nav).toHaveAttribute("aria-label", "Sector sections");
    for (const id of SECTION_IDS) {
      const anchor = page.getByTestId(`sector-nav-${id}`);
      await expect(anchor).toBeVisible();
      await expect(anchor).toHaveAttribute("href", `#${id}`);
    }
    await expect(
      page.locator(
        '[data-testid="sector-analysis-view"] [role="tablist"], [data-testid="sector-analysis-view"] [role="tab"]',
      ),
    ).toHaveCount(0);
  });

  test("should render all four stacked, focusable section wrappers", async ({ page }) => {
    await gotoSector(page);
    const wrappers = page.locator('[data-testid="sector-analysis-view"] section[data-section]');
    await expect(wrappers).toHaveCount(4);
    expect(
      await wrappers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-section"))),
    ).toEqual([...SECTION_IDS]);
    expect(
      await wrappers.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("tabindex"))),
    ).toEqual(["-1", "-1", "-1", "-1"]);
    for (const id of SECTION_IDS) {
      await expect(page.getByTestId(`sector-section-${id}`)).toBeAttached();
    }
  });

  test("should display Refresh button", async ({ page }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-heatmap-view")).toBeVisible({
      timeout: 15000,
    });
    const refreshBtn = page.getByTestId("sector-refresh-btn");
    await expect(refreshBtn).toBeVisible();
    await expect(refreshBtn).toBeEnabled();
  });
});

test.describe("Sector Dashboard - Overview Section", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should treat overview as the active section by default", async ({ page }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-nav-overview")).toHaveAttribute(
      "aria-current",
      "location",
    );
    await expect(page.getByTestId("sector-section-overview")).toBeVisible();
    await expect(page).toHaveURL(/\/sector#overview$/);
  });

  test("should default to the visual overview with the heatmap and no performance table", async ({
    page,
  }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-heatmap-view")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("sector-visual-layout")).toBeVisible();
    await expect(page.getByTestId("sector-table-container")).toHaveCount(0);
  });

  test("heatmap canvas keeps a real height at 1600 and 390", async ({ page }) => {
    for (const viewport of [
      { width: 1600, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await gotoSector(page);
      const chart = page.getByTestId("sector-heatmap-chart");
      const canvas = chart.locator("canvas").first();
      await expect(chart).toBeVisible({ timeout: 15000 });
      await expect(canvas).toBeVisible({ timeout: 15000 });

      const chartBox = await chart.boundingBox();
      expect(chartBox, `chart box at ${viewport.width}`).not.toBeNull();
      expect(chartBox!.height, `chart height at ${viewport.width}`).toBeGreaterThan(100);

      const canvasBox = await canvas.boundingBox();
      expect(canvasBox, `canvas box at ${viewport.width}`).not.toBeNull();
      expect(canvasBox!.height, `canvas height at ${viewport.width}`).toBeGreaterThan(100);

      if (viewport.width === 1600) {
        expect(chartBox!.height).toBeGreaterThanOrEqual(300);
      }
    }
  });

  test("should display sector performance table with headers in table mode", async ({ page }) => {
    await gotoSector(page);
    await page
      .getByTestId("sector-dashboard-view-toggle")
      .getByRole("button", { name: "Table", exact: true })
      .click();
    const table = page.getByTestId("sector-table-container").locator("table");
    await expect(table).toBeVisible();
    for (const header of ["Sector", "Change", "A/D", "ADX"]) {
      await expect(table.locator("th", { hasText: header }).first()).toBeVisible();
    }
  });

  test("should show a MOVE scale and signed deltas on the bars in table mode", async ({ page }) => {
    await gotoSector(page);
    await page
      .getByTestId("sector-dashboard-view-toggle")
      .getByRole("button", { name: "Table", exact: true })
      .click();
    await expect(page.getByTestId("sector-move-scale")).toHaveText("MOVE −3% · 0 · +3%");
    const delta = page.getByTestId("sector-move-delta").first();
    await expect(delta).toBeVisible();
    await expect(delta).toHaveText(/^Δ [+-]\d+\.\d{2}%$/);
  });

  test("should display top sector and market breadth in the summary strip", async ({ page }) => {
    await gotoSector(page);
    const strip = page.getByTestId("sector-summary-strip");
    await expect(strip).toContainText("Top Sector");
    await expect(strip).toContainText("Market Breadth");
    await expect(strip).toContainText(/\d+ UP/);
    await expect(strip).toContainText(/\d+ DOWN/);
    await expect(strip).toContainText("Weakest Sector");
  });

  test("should display real-time alerts and interval movers", async ({ page }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-alerts-card")).toContainText("Real-time Alerts");
    await expect(page.getByTestId("sector-interval-movers-card")).toContainText(
      "Interval Movers",
    );
  });
});

test.describe("Sector Dashboard - Section Navigation", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("clicking the correlation anchor mounts and scrolls to its section", async ({ page }) => {
    await gotoSector(page);
    const scroller = page.locator("#sector-page");
    await page.getByTestId("sector-nav-correlation").click();

    await expect(page.getByTestId("sector-section-correlation")).toBeInViewport();
    await expect(page.getByTestId("sector-section-correlation-skeleton")).toHaveCount(0);
    await expect(page.getByTestId("sector-correlation-header")).toBeVisible();
    await expect(page.getByTestId("sector-nav-correlation")).toHaveAttribute(
      "aria-current",
      "location",
    );
    await expect(page).toHaveURL(/\/sector#correlation$/);
    expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    // Sections stack: navigating does not unmount the earlier section.
    await expect(page.getByTestId("sector-section-overview")).toBeAttached();
    await expect(page.getByTestId("sector-visual-layout")).toBeAttached();
  });

  test("a deep hash mounts the target section directly", async ({ page }) => {
    await page.goto("/sector#rotation", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("sector-analysis-view")).toBeVisible();
    await expect(page.getByTestId("sector-section-rotation")).toBeInViewport();
    await expect(page.getByTestId("rotation-tab")).toBeVisible();
    await expect(page.getByTestId("sector-nav-rotation")).toHaveAttribute(
      "aria-current",
      "location",
    );
  });

  test("legacy ?tab=rotation maps to the rotation section and drops tab", async ({ page }) => {
    await page.goto("/sector?tab=rotation", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("sector-analysis-view")).toBeVisible();
    await expect(page.getByTestId("sector-section-rotation")).toBeInViewport();
    await expect(page.getByTestId("rotation-tab")).toBeVisible();
    await expect(page).toHaveURL(/\/sector#rotation$/);
    expect(new URL(page.url()).searchParams.has("tab")).toBe(false);
    await expect(page.getByTestId("sector-nav-rotation")).toHaveAttribute(
      "aria-current",
      "location",
    );
  });

  test("unknown ?tab values and hashes resolve to overview", async ({ page }) => {
    await page.goto("/sector?tab=does-not-exist", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/sector#overview$/);
    expect(new URL(page.url()).searchParams.has("tab")).toBe(false);

    await page.goto("/sector#does-not-exist", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("sector-nav-overview")).toHaveAttribute(
      "aria-current",
      "location",
    );
  });
});

test.describe("Sector Dashboard - Market Selector", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should have India and US buttons visible and toggle between them", async ({ page }) => {
    await gotoSector(page);
    const header = page.getByTestId("sector-header");
    const indiaBtn = header.getByRole("button", { name: "India" });
    const usBtn = header.getByRole("button", { name: "US" });
    await expect(indiaBtn).toHaveAttribute("aria-pressed", "true");
    await usBtn.click();
    await expect(usBtn).toHaveAttribute("aria-pressed", "true");
    await expect(indiaBtn).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("sector-analysis-view")).toBeVisible();
    await indiaBtn.click();
    await expect(indiaBtn).toHaveAttribute("aria-pressed", "true");
    await expect(usBtn).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("Sector Dashboard - Refresh Button", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should display refresh button and be clickable", async ({ page }) => {
    await gotoSector(page);
    await expect(page.getByTestId("sector-heatmap-view")).toBeVisible({
      timeout: 15000,
    });
    const refreshBtn = page.getByTestId("sector-refresh-btn");
    await expect(refreshBtn).toBeVisible();
    await expect(refreshBtn).toBeEnabled();
    await refreshBtn.click();
    await expect(refreshBtn).toBeVisible();
  });
});

test.describe("Sector Dashboard - Responsive Layout", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should display properly on desktop and tablet viewports", async ({ page }) => {
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      await gotoSector(page);
      await expect(page.getByTestId("sector-analysis-view")).toContainText("Sector Dashboard");
      await expect(page.getByTestId("sector-section-nav")).toBeVisible();
      await expect(page.getByTestId("sector-section-overview")).toBeVisible();
    }
  });

  test("390 keeps the summary strip, header and Refresh fully visible", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoSector(page);
    const strip = page.getByTestId("sector-summary-strip");
    await expect(strip).toContainText("Top Sector");
    await expect(strip).toContainText("Market Breadth");
    await expect(strip).toContainText("Weakest Sector");
    await expect(page.getByTestId("sector-refresh-btn")).toBeVisible();

    const layout = await page.evaluate(() => {
      type Box = {
        left: number;
        right: number;
        top: number;
        width: number;
        height: number;
        scrollWidth: number;
        clientWidth: number;
      };
      const box = (element: Element | null): Box | null => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      };
      const nav = document.querySelector('[data-testid="sector-section-nav"]');
      return {
        viewportWidth: window.innerWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        header: box(document.querySelector('[data-testid="sector-header"]')),
        refresh: box(document.querySelector('[data-testid="sector-refresh-btn"]')),
        summaryGroups: Array.from(
          document.querySelectorAll('[data-testid="sector-summary-strip"] > div'),
        ).map(box),
        nav: box(nav),
        navOverflowX: nav ? getComputedStyle(nav).overflowX : "",
        anchors: Array.from(nav?.querySelectorAll("a") ?? []).map(box),
      };
    });

    expect(layout.pageOverflow).toBeLessThanOrEqual(1);
    for (const element of [layout.header, layout.refresh]) {
      expect(element).not.toBeNull();
      expect(element!.left).toBeGreaterThanOrEqual(-1);
      expect(element!.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
    }
    expect(layout.refresh!.width).toBeGreaterThan(40);
    expect(layout.summaryGroups).toHaveLength(3);
    for (const group of layout.summaryGroups) {
      expect(group.width).toBeGreaterThan(0);
      expect(group.left).toBeGreaterThanOrEqual(-1);
      expect(group.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
      expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth + 1);
    }
    expect(layout.navOverflowX).toBe("auto");
    expect(layout.anchors).toHaveLength(4);
    expect(layout.nav!.height).toBeLessThanOrEqual(40);
    expect(new Set(layout.anchors.map((anchor) => Math.round(anchor.top))).size).toBe(1);
  });
});

test.describe("Sector Dashboard - Navigation State", () => {
  test.beforeEach(async ({ page }) => {
    await setupSectorTest(page);
  });

  test("should update navigation active state when navigating to sector view", async ({ page }) => {
    await navigateToSectorViaSidebar(page);
    await expect(page.getByTestId("sector-nav-overview")).toHaveAttribute(
      "aria-current",
      "location",
    );
  });

  test("should navigate to sector view from other views", async ({ page }) => {
    await page.goto("/paper", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20000 });
    await page.getByTestId("nav-sector").click();
    await expect(page.getByTestId("sector-analysis-view")).toBeVisible();
    expect(page.url()).toContain("/sector");
  });

  test("should navigate away from sector view to other views", async ({ page }) => {
    await gotoSector(page);
    await page.getByRole("button", { name: "Screener", exact: true }).click();
    await expect(page.getByTestId("app-shell")).toBeVisible();
    await expect(page).not.toHaveURL(/\/sector/);
  });
});

// --- Gated evidence captures -------------------------------------------------

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const REPO_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const EVIDENCE_DIR = path.join(REPO_ROOT, "docs", "screenshots", "sector-single-page");
const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;
type EvidenceStateId =
  | SectionId
  | "rotation-board"
  | "correlation-rs"
  | "history-risk";

interface EvidenceState {
  id: EvidenceStateId;
  section: SectionId;
  ready: string;
  covers: string;
}

const EVIDENCE_STATES: readonly EvidenceState[] = [
  {
    id: "overview",
    section: "overview",
    ready: "sector-summary-strip",
    covers:
      "Overview at the top of /sector: summary strip, full-width sector heatmap and the alerts/movers column.",
  },
  {
    id: "rotation",
    section: "rotation",
    ready: "rotation-tab",
    covers: "Rotation section after anchor navigation: regime, board and matrix.",
  },
  {
    id: "rotation-board",
    section: "rotation",
    ready: "rotation-board-panel",
    covers:
      "Rotation board after scrolling it into view: every RRG quadrant and the sorted group rows.",
  },
  {
    id: "correlation",
    section: "correlation",
    ready: "sector-correlation-header",
    covers: "Correlation section after anchor navigation: heatmap and relative strength.",
  },
  {
    id: "correlation-rs",
    section: "correlation",
    ready: "relative-strength-table",
    covers:
      "Relative Strength Rankings after scrolling the board into view: rank, 5D/1M/3M RS and beta.",
  },
  {
    id: "history",
    section: "history",
    ready: "sector-history-overview",
    covers: "History section after anchor navigation: lazy chunk mounted with overview data.",
  },
  {
    id: "history-risk",
    section: "history",
    ready: "sector-history-risk-panel",
    covers:
      "History risk panel after scrolling it into view: max/current drawdown, recovery, Sharpe and volatility.",
  },
];

function json(body: unknown) {
  return { status: 200, contentType: "application/json", body: JSON.stringify(body) };
}

/** Rotation and history own endpoints outside setupSectorMocks; keep panels non-blank. */
async function mockLazySectionApis(page: Page) {
  const periods = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"];
  const names = ["Technology", "Financials", "Energy", "Healthcare", "Industrials", "Materials"];
  // RRG coordinates are percentiles (0–100), not percent changes: keep the
  // groups spread across all four quadrants instead of clustering at zero.
  const rrg: Array<[rs: number, mom: number, quadrant: string, status: string]> = [
    [72, 68, "leading", "booming"],
    [58, 55, "leading", "heating"],
    [45, 52, "improving", "heating"],
    [38, 44, "lagging", "dumping"],
    [62, 35, "weakening", "cooling"],
    [28, 20, "lagging", "neutral"],
  ];
  const rows = names.map((name, index) => {
    const [rsPct, momPct, quadrant, status] = rrg[index] ?? [50, 50, "neutral", "neutral"];
    return {
      id: `sector-${index}`,
      name,
      kind: "sector",
      members: 12 + index,
      covered: 12 + index,
      returns: Object.fromEntries(periods.map((period, i) => [period, (index + i) % 5 - 2])),
      rs_1m: 1.2 - index * 0.3,
      rs_1w: 0.4 - index * 0.2,
      rs_pct: rsPct,
      mom_pct: momPct,
      rank: index + 1,
      rank_delta: index % 2 === 0 ? 1 : -1,
      breadth: 0.6 - index * 0.05,
      rel_volume: 1.1 - index * 0.1,
      quadrant,
      status,
      top_movers: [
        { symbol: "TCS", change: 1.5 },
        { symbol: "INFY", change: 0.8 },
      ],
    };
  });
  await page.route(apiRoute("rotation/overview"), (route) =>
    route.fulfill(
      json({
        market: "india",
        kind: "sector",
        period: "1M",
        benchmark: "NIFTY 50",
        last_updated: new Date().toISOString(),
        regime: {
          benchmark: "NIFTY 50",
          benchmark_change: 0.4,
          benchmark_1m: 1.1,
          vix: 13.5,
          vix_change: -0.2,
          breadth: 0.55,
          label: "Risk-on",
        },
        counts: { booming: 1, heating: 2, cooling: 1, dumping: 1, neutral: 1 },
        rows,
      }),
    ),
  );

  // setupSectorMocks only supplies three sectors; a six-sector board keeps the
  // visual overview evidence from looking artificially sparse. Registered
  // before the correlation/history routes so their specific matches win.
  await page.route(apiRoute("sector"), (route) =>
    route.fulfill(
      json({
        market: "india",
        sectors: [
          { sector: "Technology", avg_change: 2.45, stock_count: 45, advances: 35, declines: 10, avg_rsi: 62.5, avg_adx: 28.3, top_movers: "TCS(+3.2%) INFY(+2.8%) WIPRO(+1.9%)" },
          { sector: "Finance", avg_change: 1.2, stock_count: 38, advances: 25, declines: 13, avg_rsi: 58.0, avg_adx: 22.1, top_movers: "HDFC(+2.1%) ICICI(+1.5%) SBI(+0.8%)" },
          { sector: "Energy", avg_change: -0.85, stock_count: 22, advances: 8, declines: 14, avg_rsi: 45.2, avg_adx: 18.5, top_movers: "RELIANCE(+0.5%) ONGC(-1.2%) BPCL(-2.0%)" },
          { sector: "Healthcare", avg_change: 0.65, stock_count: 28, advances: 16, declines: 12, avg_rsi: 54.0, avg_adx: 21.4, top_movers: "SUNPHARMA(+1.8%) CIPLA(+0.9%) DRREDDY(-0.4%)" },
          { sector: "Auto", avg_change: 1.75, stock_count: 24, advances: 18, declines: 6, avg_rsi: 60.2, avg_adx: 25.7, top_movers: "MARUTI(+2.4%) M&M(+1.9%) TATAMOTORS(+1.2%)" },
          { sector: "Metals", avg_change: -1.4, stock_count: 20, advances: 7, declines: 13, avg_rsi: 42.8, avg_adx: 17.9, top_movers: "TATASTEEL(-1.8%) HINDALCO(-1.4%) JSWSTEEL(-0.9%)" },
        ],
        top_stock_movers: [
          { symbol: "TCS", change: 3.2 },
          { symbol: "INFY", change: 2.8 },
          { symbol: "HDFC", change: 2.1 },
          { symbol: "MARUTI", change: 1.9 },
          { symbol: "ICICI", change: 1.5 },
          { symbol: "RELIANCE", change: 0.5 },
        ],
        last_updated: new Date().toISOString(),
      }),
    ),
  );

  const correlationNames = [
    "NIFTY 50",
    "NIFTY BANK",
    "NIFTY IT",
    "NIFTY FMCG",
    "NIFTY AUTO",
    "NIFTY PHARMA",
    "NIFTY METAL",
  ];
  const correlationMatrix = [
    [1.0, 0.88, 0.64, 0.52, 0.71, 0.43, 0.66],
    [0.88, 1.0, 0.55, 0.41, 0.67, 0.32, 0.58],
    [0.64, 0.55, 1.0, 0.47, 0.38, 0.34, 0.29],
    [0.52, 0.41, 0.47, 1.0, 0.36, 0.44, 0.22],
    [0.71, 0.67, 0.38, 0.36, 1.0, 0.31, 0.63],
    [0.43, 0.32, 0.34, 0.44, 0.31, 1.0, 0.18],
    [0.66, 0.58, 0.29, 0.22, 0.63, 0.18, 1.0],
  ];
  const correlationRows = [
    { name: "NIFTY 50", beta_vs_index: 1.0, relative_strength_5d: 0.42, relative_strength_1m: 1.15, relative_strength_3m: 2.3, rank_current: 3, rank_change_1m: 0 },
    { name: "NIFTY BANK", beta_vs_index: 1.18, relative_strength_5d: 1.05, relative_strength_1m: 2.4, relative_strength_3m: 3.8, rank_current: 1, rank_change_1m: 1 },
    { name: "NIFTY IT", beta_vs_index: 0.92, relative_strength_5d: -0.28, relative_strength_1m: 0.65, relative_strength_3m: 1.45, rank_current: 4, rank_change_1m: -1 },
    { name: "NIFTY FMCG", beta_vs_index: 0.74, relative_strength_5d: 0.18, relative_strength_1m: 0.55, relative_strength_3m: 0.95, rank_current: 5, rank_change_1m: 0 },
    { name: "NIFTY AUTO", beta_vs_index: 1.09, relative_strength_5d: 0.86, relative_strength_1m: 1.72, relative_strength_3m: 2.6, rank_current: 2, rank_change_1m: 2 },
    { name: "NIFTY PHARMA", beta_vs_index: 0.68, relative_strength_5d: -0.35, relative_strength_1m: -0.8, relative_strength_3m: -1.2, rank_current: 6, rank_change_1m: -1 },
    { name: "NIFTY METAL", beta_vs_index: 1.22, relative_strength_5d: -0.95, relative_strength_1m: -1.85, relative_strength_3m: -2.7, rank_current: 7, rank_change_1m: 0 },
  ];
  await page.route(apiRoute("sector/correlation"), (route) =>
    route.fulfill(
      json({
        sectors: correlationRows,
        correlation_matrix: correlationMatrix,
        sector_names: correlationNames,
        last_updated: new Date().toISOString(),
      }),
    ),
  );

  const months = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);
  const names3 = ["Technology", "Financials", "Energy"];
  const series = names3.map((name, index) => ({
    name,
    is_benchmark: false,
    monthly_returns: months.map((_, month) => ((index + month) % 7) - 3),
    ranks: months.map((_, month) => ((index + month) % 3) + 1),
  }));
  series.push({
    name: "NIFTY 50",
    is_benchmark: true,
    monthly_returns: months.map(() => 1),
    ranks: months.map(() => null),
  });
  await page.route(apiRoute("sector/history**"), (route) =>
    route.fulfill(
      json({
        market: "india",
        years: 3,
        cached: false,
        months,
        as_of: "2026-06-30",
        last_updated: "2026-01-01T00:00:00Z",
        source: "evidence-fixture",
        disclaimer: "Past performance is not indicative of future results.",
        universe: names3,
        series,
        risk: names3.map((name, index) => ({
          name,
          max_drawdown: -10 - index,
          current_drawdown: index === 0 ? -2 : 0,
          recovery_days: index,
          sharpe: index === 2 ? null : 0.5 + index,
          volatility: index === 2 ? null : 15 + index,
        })),
        seasonality: names3.flatMap((name) =>
          Array.from({ length: 12 }, (_, month) => ({
            name,
            month: month + 1,
            avg_return: ((month + name.length) % 5) - 2,
            hit_rate: 0.5,
            n: 3,
          })),
        ),
        persistence: {
          by_sector: [],
          transition_matrix: [
            [0.6, 0.3, 0.1],
            [0.2, 0.5, 0.3],
            [0.1, 0.2, 0.7],
          ],
        },
      }),
    ),
  );
}

test.describe.serial("Sector single-page evidence", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    await setupSectorTest(page);
    await mockLazySectionApis(page);
    await gotoSector(page);
    await expect(page.getByTestId("sector-summary-strip")).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId("sector-heatmap-view")).toBeVisible({
      timeout: 20000,
    });
  });

  for (const viewport of VIEWPORTS) {
    test(`captures ${viewport.width}x${viewport.height} overview and the three section boards`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      for (const state of EVIDENCE_STATES) {
        await page.locator("#sector-page").evaluate((node) => {
          node.scrollTop = 0;
        });
        if (state.section === "overview") {
          await expect(page.getByTestId("sector-nav-overview")).toHaveAttribute(
            "aria-current",
            "location",
          );
        } else {
          await page.getByTestId(`sector-nav-${state.section}`).click();
          await expect(page.getByTestId(`sector-section-${state.section}`)).toBeInViewport();
          await expect(page.getByTestId(`sector-nav-${state.section}`)).toHaveAttribute(
            "aria-current",
            "location",
          );
          await expect(page.getByTestId(state.ready)).toBeVisible({ timeout: 20000 });
        }

        // Reject an evidence frame whose panel body never mounted.
        if (state.section === "overview") {
          await expect(page.getByTestId("sector-summary-strip")).toBeVisible();
          await expect(page.getByTestId("sector-heatmap-view")).toBeVisible();
          await expect(
            page.getByTestId("sector-heatmap-chart").locator("canvas").first(),
          ).toBeVisible({ timeout: 20000 });
          await expect(page.getByTestId("sector-alerts-card")).toBeAttached();
        } else if (state.section === "rotation") {
          await expect(page.getByTestId("rotation-grid")).toBeVisible();
          await expect(page.getByTestId("rotation-empty")).toHaveCount(0);
        } else if (state.section === "correlation") {
          const matrix = page
            .getByTestId("sector-correlation-heatmap")
            .getByTestId("correlation-matrix-board");
          await expect(matrix).toBeVisible();
          await expect(matrix.locator('[data-diagonal="true"]').first()).toBeVisible();
          expect(
            await page
              .getByTestId("relative-strength-table")
              .locator('[data-testid^="correlation-rs-row-"]')
              .count(),
          ).toBeGreaterThan(0);
        } else {
          await expect(page.getByTestId("sector-history-error-details")).toHaveCount(0);
          await expect(page.getByTestId("sector-history-overview")).toBeVisible();
        }

        // The base section shots stay at the section top; the board/risk shots
        // scroll their panel into view so the 390 frame grades the actual panel.
        // At 1600 the board is already on screen, so scrollIntoViewIfNeeded is a
        // no-op and the frame would byte-match the base section shot; align the
        // panel to the top of its scroll parent instead.
        if (state.id === "rotation-board") {
          const board = page.getByTestId("rotation-board-panel");
          if (viewport.width === 1600) {
            await board.evaluate((node) =>
              node.scrollIntoView({ block: "start", inline: "nearest" }),
            );
          } else {
            await board.scrollIntoViewIfNeeded();
          }
          await expect(board).toBeInViewport();
        } else if (state.id === "correlation-rs") {
          const rsBoard = page.getByTestId("relative-strength-table");
          if (viewport.width === 1600) {
            await rsBoard.evaluate((node) =>
              node.scrollIntoView({ block: "start", inline: "nearest" }),
            );
          } else {
            await rsBoard.scrollIntoViewIfNeeded();
          }
          await expect(rsBoard).toBeInViewport();
        } else if (state.id === "history-risk") {
          const historyScroller = page.getByTestId("sector-history-overview");
          await historyScroller.evaluate((node) => {
            node.scrollTop = node.scrollHeight;
          });
          const riskPanel = page.getByTestId("sector-history-risk-panel");
          await riskPanel.evaluate((node) =>
            node.scrollIntoView({ block: "end", inline: "nearest" }),
          );
          await expect(riskPanel).toBeInViewport();

          const riskRows = riskPanel.locator('[data-testid^="sector-history-risk-row-"]');
          await expect(riskRows.first()).toBeVisible();
          const riskRowCount = await riskRows.count();
          expect(riskRowCount).toBeGreaterThan(0);
          for (let index = 0; index < riskRowCount; index++) {
            await expect(riskRows.nth(index)).toBeInViewport({ ratio: 1 });
          }
        }

        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: path.join(EVIDENCE_DIR, `${state.id}-${viewport.width}.png`),
          animations: "disabled",
        });
      }
    });
  }

  test("writes the manifest for the fourteen captured frames", async () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    const sha256 = Object.fromEntries(
      VIEWPORTS.flatMap((viewport) =>
        EVIDENCE_STATES.map((state) => {
          const name = `${state.id}-${viewport.width}.png`;
          const digest = createHash("sha256")
            .update(readFileSync(path.join(EVIDENCE_DIR, name)))
            .digest("hex");
          return [name, digest] as const;
        }),
      ),
    );
    const states = EVIDENCE_STATES.map((state) => ({
      id: `${state.id}-loaded`,
      files: Object.fromEntries(VIEWPORTS.map((viewport) => [String(viewport.width), `${state.id}-${viewport.width}.png`])),
      covers: state.covers,
    }));
    writeFileSync(
      path.join(EVIDENCE_DIR, "manifest.json"),
      `${JSON.stringify(
        {
          feature: "sector-single-page",
          route: "/sector",
          head,
          viewports: VIEWPORTS.map((viewport) => viewport.width),
          sha256,
          states,
        },
        null,
        2,
      )}\n`,
    );
    expect(Object.keys(sha256)).toHaveLength(14);
  });
});
