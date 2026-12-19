import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupUserConfigMocks,
  setupMarketSnapshotMocks,
  mockOptionDockUnderlying,
} from "../mocks/apiResponses";
import { apiRoute, json } from "../mocks/routeHelper";

/**
 * Hermetic page-level E2E for Market → Vis "Trend alignment" (`/screener?view=vis`,
 * Vis tab `Quadrant` → preset `Trend`), driven by a mocked `/api/market/snapshot` fixture.
 *
 * Fixture shape (25 aligned rows, 24 plotted):
 * - 22 bulk rows (TRD01–TRD22) with dist200 = close vs SMA200 in +1%…+11.5%
 *   (all *above* SMA200, like every other row here, so `below200` is empty);
 *   TRD01–TRD12 and hero TRD22 are 3/3, TRD13–TRD21 are 2/3. TRD22 is the
 *   topmost point (change +4.8%) and carries the click target in test 4.
 * - ETF NIFTYBEES (2/3, null cap) and outlier OUTBULL (+87% vs SMA200, 1/3 —
 *   the only 1/3 point, so its count colour is unique on the canvas; +87%
 *   keeps it just inside the [0%, 90%] snapped extent once zoomed out,
 *   instead of centred on the axis edge where ECharts drops it).
 * - NOSMA200 has sma20/sma50 but a null sma200: aligned (2/3, in the table)
 *   but excluded from the chart, so the footer reads "excluded 1".
 *
 * 24 plotted points matters: `TREND_X_WINDOW_MIN_POINTS` is 20, so the
 * p2–p98 initial X window only clamps at >=20 points (a ~15-row fixture
 * would always open at the full extent and test 4 could not observe a
 * clamp). With this fixture the full X extent is [0%, 90%] and the initial
 * window is [0%, 55%]: OUTBULL starts off-view, wheel zoom-out reveals it,
 * and Reset view hides it again.
 *
 * Every `/api/**` call is intercepted (a `{}` catch-all registered first,
 * then the shared auth/config mocks, then the snapshot/dock specifics), so
 * the spec is deterministic offline. No `waitForTimeout` — web-first
 * assertions and `expect.poll` canvas scans (ECharts paints axis labels,
 * the dataZoom slider and the points themselves to canvas, so none of
 * them exist as DOM nodes to assert on directly).
 */

type SnapshotRow = Record<string, unknown>;

function trendRow(symbol: string, overrides: SnapshotRow = {}): SnapshotRow {
  const row: SnapshotRow = {
    symbol,
    name: `${symbol} Ltd`,
    sector: "Technology",
    exchange: "NSE",
    currency: "INR",
    close: 100,
    change: 1,
    relative_volume: 1.2,
    market_cap_cr: 50_000,
    cap_tier: "mid",
    logoid: null,
    rsi: 55,
    adx: 22,
    sma20: 95,
    sma50: 92,
    sma200: 90,
    perf_w: 1,
    perf_1m: 2,
    pe_ratio: 20,
    pb_ratio: 2,
    roe: 15,
    dividend_yield: 1,
    high_52w: 120,
    low_52w: 80,
    pos_52w: 50,
    to_52w_high_pct: -10,
    from_52w_low_pct: 25,
    volume: 1_000_000,
    avg_volume: 800_000,
    value_traded: 100_000_000,
    gap: 0,
    atr: 2,
    high: 102,
    low: 99,
    fno: false,
    etf: false,
    ...overrides,
  };
  // Backend SMA flags: strict close > sma, null when the average is null.
  const flag = (sma: unknown) =>
    typeof sma === "number" && Number.isFinite(sma)
      ? (row.close as number) > sma
      : null;
  const above20 = flag(row.sma20);
  const above50 = flag(row.sma50);
  const above200 = flag(row.sma200);
  row.above_sma20 = above20;
  row.above_sma50 = above50;
  row.above_sma200 = above200;
  row.sma_count =
    above20 === null || above50 === null || above200 === null
      ? null
      : [above20, above50, above200].filter(Boolean).length;
  return row;
}

const BULK_ROWS: SnapshotRow[] = Array.from({ length: 22 }, (_, i) => {
  const hero = i === 21;
  const threeOfThree = hero || i < 12;
  const close = 101 + i * 0.5; // sma200 = 100, so dist200 = +1% … +11.5%
  return trendRow(`TRD${String(i + 1).padStart(2, "0")}`, {
    close,
    change: hero ? 4.8 : Number((-1.8 + (i % 7) * 0.7).toFixed(2)),
    sma20: threeOfThree ? close - 2 : close + 3,
    sma50: threeOfThree ? close - 5 : close - 4,
    sma200: 100,
    market_cap_cr: hero ? 500_000 : 10_000 + i * 5_000,
    cap_tier: hero ? "large" : "mid",
  });
});

const ETF_ROW = trendRow("NIFTYBEES", {
  name: "Nippon India ETF Nifty BeES",
  sector: "ETF",
  close: 103.5,
  change: 0.5,
  sma20: 106,
  sma50: 99,
  sma200: 100,
  market_cap_cr: null,
  cap_tier: "etf",
  etf: true,
});

// The only 1/3 point: above SMA200 alone, at +87% vs SMA200.
const OUTLIER_ROW = trendRow("OUTBULL", {
  close: 187,
  change: 1,
  sma20: 195,
  sma50: 192,
  sma200: 100,
  market_cap_cr: 900_000,
  cap_tier: "large",
});

const NO_SMA200_ROW = trendRow("NOSMA200", {
  close: 100,
  change: 0.9,
  sma20: 95,
  sma50: 90,
  sma200: null,
  market_cap_cr: 20_000,
  logoid: "no-sma200-co",
});

const TREND_ROWS: SnapshotRow[] = [...BULK_ROWS, ETF_ROW, OUTLIER_ROW, NO_SMA200_ROW];

/** Hand-counted from the fixture above; asserted literally in the tests. */
const EXPECTED = {
  aligned: 25,
  plottedAll: 24,
  threeOfThree: 13,
  twoPlus: 24,
  below200: 0,
} as const;

/**
 * Dock + table-supplement reads, mirroring patterns-page.spec: LevelBook
 * (empty is the proven minimal payload) and the implied-move underlying
 * answered non-F&O so no chain fetch follows. The PATTERNS column lookup
 * answers empty so no real API call leaks a 401.
 */
async function setupTrendDockMocks(page: Page): Promise<void> {
  await page.route(apiRoute("chart-patterns/patterns/lookup"), (route) =>
    route.fulfill(
      json({
        timeframe: "1D",
        session: "2026-11-14",
        source: "stored",
        data_through: "2026-11-14",
        items: [],
      }),
    ),
  );
  await page.route(apiRoute("levels/bulk/week52"), (route) => route.fulfill(json({ rows: {} })));
  await page.route(apiRoute("levels/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({
        schema_version: 1,
        symbol,
        timeframe: url.searchParams.get("timeframe") || "1D",
        as_of: "2026-11-14",
        spot: null,
        sources: [],
        levels: [],
      }),
    );
  });
  await page.route(apiRoute("options/underlying/[^/]+"), (route) => {
    const url = new URL(route.request().url());
    const symbol = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return route.fulfill(
      json({ ...mockOptionDockUnderlying, symbol, fno: false, expiries: [], default_expiry: null }),
    );
  });
}

async function setupTrendMocks(page: Page): Promise<void> {
  // Catch-all first (lowest priority; later routes win), anchored to the API
  // origin so Vite source modules under `/src/api/…` are never fulfilled.
  await page.route(
    new RegExp(String.raw`(?:localhost|127\.0\.0\.1):(?:5173|8765|5197)/api/`),
    (route) => route.fulfill(json({})),
  );
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  await setupMarketSnapshotMocks(page, {
    rows: TREND_ROWS,
    recomputeFacets: true,
    recomputeAggregates: true,
  });
  await setupTrendDockMocks(page);
}

type CanvasScanMode = "painted" | "outlier" | "sliderStrip";

/** Count canvas pixels for `mode`; 0 when the canvas has not mounted yet. */
async function scanTrendCanvas(page: Page, mode: CanvasScanMode): Promise<number> {
  return page.evaluate((scanMode: string) => {
    const canvas = document
      .querySelector('[data-testid="trend-chart-canvas"]')
      ?.querySelector("canvas") as HTMLCanvasElement | null;
    if (!canvas) return 0;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 0;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const bgR = data[0] ?? 0;
    const bgG = data[1] ?? 0;
    const bgB = data[2] ?? 0;
    const yStart = scanMode === "sliderStrip" ? Math.max(0, height - 26) : 0;
    const yEnd = scanMode === "sliderStrip" ? height - 4 : height;
    let count = 0;
    for (let y = yStart; y < yEnd; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const r = data[idx] ?? 0;
        const g = data[idx + 1] ?? 0;
        const b = data[idx + 2] ?? 0;
        if (scanMode === "outlier") {
          // Count-1/3 ink (dusty rose): strongly red-dominant. Every other
          // ink on this canvas is green-dominant (2/3, 3/3) or near-grey
          // (grid, axes, slider), so this isolates OUTBULL's cluster.
          if (r > 120 && r - g > 35 && r - b > 25 && g < 140) count += 1;
        } else if (
          Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 24 ||
          Math.abs((data[idx + 3] ?? 255) - (data[3] ?? 255)) > 8
        ) {
          count += 1;
        }
      }
    }
    return count;
  }, mode);
}

/**
 * Centroid (canvas fractions) of the topmost green cluster — hero TRD22,
 * the only point at change +4.8%, sits a full band above every other
 * point (next change is +2.4%), so its cluster is unambiguous.
 */
async function heroPointFraction(
  page: Page,
): Promise<{ fx: number; fy: number } | null> {
  return page.evaluate(() => {
    const canvas = document
      .querySelector('[data-testid="trend-chart-canvas"]')
      ?.querySelector("canvas") as HTMLCanvasElement | null;
    if (!canvas) return null;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const greens: Array<[number, number]> = [];
    let minY = Number.POSITIVE_INFINITY;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = (y * width + x) * 4;
        const r = data[idx] ?? 0;
        const g = data[idx + 1] ?? 0;
        const b = data[idx + 2] ?? 0;
        if (g > r + 40 && g > b + 15 && g > 100) {
          greens.push([x, y]);
          if (y < minY) minY = y;
        }
      }
    }
    if (greens.length === 0) return null;
    const cluster = greens.filter(([, y]) => y <= minY + 30);
    const sumX = cluster.reduce((sum, [x]) => sum + x, 0);
    const sumY = cluster.reduce((sum, [, y]) => sum + y, 0);
    return { fx: sumX / cluster.length / width, fy: sumY / cluster.length / height };
  });
}

/**
 * Open /screener?view=vis and pick Trend alignment.
 * The vis is the unified Quadrant tab; Trend is one of its presets (the old
 * standalone `trend` vis id is a legacy alias that normalizes to Quadrant).
 */
async function selectTrendVis(page: Page): Promise<void> {
  const selector = page.getByTestId("market-vis-selector");
  await expect(selector).toBeVisible();
  const tab = selector.locator('[data-value="quadrant"]');
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  const preset = page.getByTestId("market-quadrant-preset");
  const trend = preset.locator('[data-value="trend"]');
  await expect(trend).toBeVisible();
  await trend.click();
  await expect(trend).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("trend-alignment-view")).toBeVisible();
}

async function openTrendChart(page: Page): Promise<void> {
  await page.goto("/screener?view=vis");
  await selectTrendVis(page);
  await expect(page.getByTestId("trend-chart-canvas")).toBeVisible();
  await expect
    .poll(() => scanTrendCanvas(page, "painted"), {
      message: "trend scatter never painted",
    })
    .toBeGreaterThan(150);
}

const trendToggleButton = (page: Page, label: "Chart" | "Table") =>
  page.getByTestId("trend-view-toggle").getByRole("button", { name: label });

test.describe("Trend alignment chart (hermetic)", () => {
  test.beforeEach(async ({ page }) => {
    await setupTrendMocks(page);
    await page.setViewportSize({ width: 1600, height: 1000 });
  });

  test("1. default view is Chart: toggle pressed, canvas chart present, table absent @smoke", async ({
    page,
  }) => {
    await openTrendChart(page);

    await expect(trendToggleButton(page, "Chart")).toHaveAttribute("aria-pressed", "true");
    await expect(trendToggleButton(page, "Table")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("trend-chart-canvas").locator("canvas").first()).toBeVisible();
    await expect(page.getByTestId("trend-row")).toHaveCount(0);
    await expect(page.getByTestId("trend-scroll")).toHaveCount(0);

    await expect(page.getByTestId("trend-showing")).toContainText(
      `plotted ${EXPECTED.plottedAll} of ${EXPECTED.aligned} filtered`,
    );
    await expect(page.getByTestId("trend-chart-excluded")).toContainText(
      "excluded 1 · missing close/SMA200/1D change",
    );
    await expect(page.getByTestId("trend-filter-all")).toContainText(`All · ${EXPECTED.aligned}`);
    await expect(page.getByTestId("trend-filter-3/3")).toContainText(
      `3/3 · ${EXPECTED.threeOfThree}`,
    );
    await expect(page.getByTestId("trend-filter-2+")).toContainText(`2+ · ${EXPECTED.twoPlus}`);
    await expect(page.getByTestId("trend-filter-below200")).toContainText(
      `below 200 · ${EXPECTED.below200}`,
    );
  });

  test("2. Toggle Table renders rows; reload keeps Table (localStorage)", async ({ page }) => {
    await openTrendChart(page);

    await trendToggleButton(page, "Table").click();

    await expect(trendToggleButton(page, "Table")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("trend-row")).toHaveCount(EXPECTED.aligned);
    await expect(page.getByTestId("trend-chart-canvas")).toHaveCount(0);
    // Hero TRD22 (+4.8%) leads the 3/3 group; the null-SMA200 row still
    // lists, with a muted 200D dot, and the ETF row is present too.
    await expect
      .poll(() =>
        page.locator('[data-testid="trend-row"]').first().getAttribute("data-symbol"),
      )
      .toBe("TRD22");
    await expect(page.locator('[data-testid="trend-row"][data-symbol="NOSMA200"]')).toBeVisible();
    await expect(
      page
        .locator('[data-testid="trend-row"][data-symbol="NOSMA200"]')
        .locator('[data-testid="trend-dot"][data-ma="200"]'),
    ).toHaveAttribute("data-state", "null");
    await expect(page.locator('[data-testid="trend-row"][data-symbol="NIFTYBEES"]')).toBeVisible();
    await expect(page.getByTestId("trend-showing")).toContainText(
      `showing ${EXPECTED.aligned} of ${EXPECTED.aligned}`,
    );
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("trend-alignment-view")))
      .toBe("table");

    await page.reload();
    await selectTrendVis(page);

    await expect(trendToggleButton(page, "Table")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("trend-row")).toHaveCount(EXPECTED.aligned);
    await expect(page.getByTestId("trend-chart-canvas")).toHaveCount(0);
  });

  test("3. Filter chips on the chart drop the plotted count; footer counts stay consistent", async ({
    page,
  }) => {
    await openTrendChart(page);
    await expect(page.getByTestId("trend-showing")).toContainText(
      `plotted ${EXPECTED.plottedAll} of ${EXPECTED.aligned} filtered`,
    );

    await page.getByTestId("trend-filter-3/3").click();
    await expect(page.getByTestId("trend-filter-3/3")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("trend-showing")).toContainText(
      `plotted ${EXPECTED.threeOfThree} of ${EXPECTED.threeOfThree} filtered`,
    );
    await expect(page.getByTestId("trend-chart-excluded")).toHaveCount(0);
    await expect(page.getByTestId("trend-chart-canvas").locator("canvas").first()).toBeVisible();
    await expect.poll(() => scanTrendCanvas(page, "painted")).toBeGreaterThan(150);

    await page.getByTestId("trend-filter-2+").click();
    // 2+ keeps NOSMA200 (count 2/3) in the filtered set but off the chart.
    await expect(page.getByTestId("trend-showing")).toContainText(
      `plotted ${EXPECTED.twoPlus - 1} of ${EXPECTED.twoPlus} filtered`,
    );
    await expect(page.getByTestId("trend-chart-excluded")).toContainText("excluded 1");

    await page.getByTestId("trend-filter-all").click();
    await expect(page.getByTestId("trend-filter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("trend-showing")).toContainText(
      `plotted ${EXPECTED.plottedAll} of ${EXPECTED.aligned} filtered`,
    );
    await expect(page.getByTestId("trend-chart-excluded")).toContainText("excluded 1");
  });

  test("4. Initial X window is clamped (outlier hidden), Reset view restores it, point click opens the dock", async ({
    page,
  }) => {
    await openTrendChart(page);

    // The dataZoom slider is painted on the canvas above its bottom edge,
    // so its track/handles show up as non-background pixels in that strip.
    await expect
      .poll(() => scanTrendCanvas(page, "sliderStrip"), {
        message: "no dataZoom slider painted at the canvas bottom",
      })
      .toBeGreaterThan(100);

    // Clamped opening window: OUTBULL (+87%, the only 1/3 ink) is off-view.
    await expect
      .poll(() => scanTrendCanvas(page, "outlier"), {
        message: "outlier already visible in the opening window (not clamped)",
      })
      .toBeLessThanOrEqual(5);

    const canvas = page.getByTestId("trend-chart-canvas").locator("canvas").first();
    const box = await canvas.boundingBox();
    expect(box, "trend canvas has no box").not.toBeNull();

    // Wheel zoom-out expands the inside dataZoom toward the full extent,
    // which paints OUTBULL near the right edge. Each wheel notch widens
    // the span only slightly, so fire a batch before polling for it.
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    for (let attempt = 0; attempt < 16; attempt += 1) {
      await page.mouse.wheel(0, 1200);
    }
    await expect
      .poll(() => scanTrendCanvas(page, "outlier"), {
        message: "wheel zoom-out never revealed the +87% outlier",
      })
      .toBeGreaterThan(40);

    // Reset view (footer button) restores the clamped opening window.
    const reset = page.getByTestId("trend-chart-zoom-reset");
    await expect(reset).toBeVisible();
    await expect(reset).toContainText("Reset view");
    await reset.click();
    await expect
      .poll(() => scanTrendCanvas(page, "outlier"), {
        message: "Reset view did not restore the clamped window",
      })
      .toBeLessThanOrEqual(5);

    // A plotted point click (hero TRD22, located by its topmost cluster)
    // opens the symbol dock on that symbol.
    const hero = await heroPointFraction(page);
    expect(hero, "hero point cluster not found on canvas").not.toBeNull();
    const clickX = box!.x + hero!.fx * box!.width;
    const clickY = box!.y + hero!.fy * box!.height;
    await page.mouse.move(clickX, clickY);
    await page.mouse.click(clickX, clickY);

    const dock = page.getByTestId("symbol-dock");
    await expect(dock).toBeVisible();
    await expect(dock).toContainText("TRD22");
  });

  test("5. below200 filter with no matches shows the empty-filter copy and no canvas errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (error) => errors.push(`pageerror: ${String(error)}`));

    await openTrendChart(page);

    await page.getByTestId("trend-filter-below200").click();

    await expect(page.getByTestId("trend-filter-below200")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("trend-empty-filter")).toBeVisible();
    await expect(page.getByTestId("trend-empty-filter")).toContainText(
      "No stocks match this filter.",
    );
    await expect(page.getByTestId("trend-chart-canvas")).toHaveCount(0);
    await expect(page.getByTestId("trend-showing")).toContainText("plotted 0 of 0 filtered");
    expect(errors.filter((text) => /canvas|echarts|webgl|TypeError|ReferenceError/i.test(text))).toEqual(
      [],
    );
  });
});
