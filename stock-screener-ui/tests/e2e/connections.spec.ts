import { expect, test, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  setupApiMocks,
  setupMarketSnapshotMocks,
  setupUserConfigMocks,
} from "../mocks/apiResponses";
import { apiRoute, json } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { blockCaptureNoise } from "./helpers/evidenceFast";

/**
 * Hermetic E2E for Market -> Connections (Sankey / Matrix) at
 * `/screener?tab=market&view=vis&vis=connections`.
 *
 * The graph endpoint (`GET /api/market/connections`, see
 * `src/api/marketConnections.ts`) is route-mocked with the same payload
 * shape as `ConnectionsView.test.tsx` (GRAPH fixture), so the spec is
 * deterministic offline. Every other `/api/**` call is either covered by
 * the shared shell/snapshot mocks or answered `{}` by the catch-all
 * registered first (lowest priority). No `waitForTimeout` — web-first
 * assertions and `expect.poll` only.
 */

const CONNECTIONS_PATH = "/screener?tab=market&view=vis&vis=connections";

const m = (symbol: string, sector: string, mcap_cr: number | null) => ({ symbol, sector, mcap_cr });

const GRAPH = {
  meta: { generated_at: "2026-12-11T01:58:56+05:30", snapshot_as_of: "2026-12-11T01:43:36+05:30" },
  nodes: [
    {
      id: "NIFTY500",
      label: "NIFTY 500",
      kind: "index",
      members_count: 4,
      in_snapshot_count: 4,
      mcap_cr: 1000,
      empty: false,
      members: [m("AAA", "Energy", 100), m("BBB", "Energy", 300), m("CCC", "Finance", 200), m("DDD", "Finance", 400)],
    },
    {
      id: "Energy",
      label: "Energy",
      kind: "sector",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 1399,
      empty: false,
      members: [m("AAA", "Energy", 100), m("BBB", "Energy", 300), m("EEE", "Energy", 999)],
    },
    {
      id: "Finance",
      label: "Finance",
      kind: "sector",
      members_count: 2,
      in_snapshot_count: 2,
      mcap_cr: 600,
      empty: false,
      members: [m("CCC", "Finance", 200), m("DDD", "Finance", 400)],
    },
    {
      id: "NIFTY50",
      label: "NIFTY 50",
      kind: "index",
      members_count: 3,
      in_snapshot_count: 3,
      mcap_cr: 350,
      empty: false,
      members: [m("AAA", "Energy", 100), m("CCC", "Finance", 200), m("XXX", "Finance", 50)],
    },
  ],
  edges: [
    { source: "NIFTY500", target: "Energy", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 400, top_symbols: ["AAA", "BBB"] },
    { source: "NIFTY500", target: "Finance", pair: "index-sector", shared_symbols: 2, shared_mcap_cr: 600, top_symbols: ["CCC", "DDD"] },
    { source: "NIFTY500", target: "NIFTY50", pair: "index-index", shared_symbols: 2, shared_mcap_cr: 300, top_symbols: ["AAA", "CCC"] },
    { source: "Energy", target: "NIFTY50", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 100, top_symbols: ["AAA"] },
    { source: "Finance", target: "NIFTY50", pair: "sector-index", shared_symbols: 1, shared_mcap_cr: 200, top_symbols: ["CCC"] },
  ],
};

/** Matrix geometry the builder hands ECharts (grid px insets in `buildConnectionsMatrix`). */
const MATRIX_GRID = { left: 120, right: 16, top: 40, bottom: 100, nodeCount: 4 } as const;

/**
 * Pair title (`A ∩ B`, either order) -> exact shared symbols. Energy ∩ Finance
 * shares none, so its cells never drill and are excluded from the sweep.
 */
const PAIR_MEMBERS: Record<string, string[]> = {
  "NIFTY 500 ∩ Finance": ["CCC", "DDD"],
  "Finance ∩ NIFTY 500": ["CCC", "DDD"],
  "NIFTY 500 ∩ NIFTY 50": ["AAA", "CCC"],
  "NIFTY 50 ∩ NIFTY 500": ["AAA", "CCC"],
  "NIFTY 500 ∩ Energy": ["AAA", "BBB"],
  "Energy ∩ NIFTY 500": ["AAA", "BBB"],
  "Finance ∩ NIFTY 50": ["CCC"],
  "NIFTY 50 ∩ Finance": ["CCC"],
  "Energy ∩ NIFTY 50": ["AAA"],
  "NIFTY 50 ∩ Energy": ["AAA"],
};

function segButton(page: Page, testId: string, value: string) {
  return page.getByTestId(testId).locator(`button[data-value="${value}"]`);
}

/** ECharts paints on canvas: container visibility alone does not prove a render. */
async function expectChartPainted(page: Page, testId: string): Promise<void> {
  const canvas = page.getByTestId(testId).locator("canvas").first();
  await expect(canvas).toBeAttached({ timeout: 30_000 });
  await expect
    .poll(
      async () =>
        await canvas.evaluate((element: HTMLCanvasElement) => {
          if (element.width === 0 || element.height === 0) return 0;
          const ctx = element.getContext("2d", { willReadFrequently: true });
          if (!ctx) return 0;
          const { data } = ctx.getImageData(0, 0, element.width, element.height);
          if (!data.length) return 0;
          const bg = [data[0], data[1], data[2], data[3]];
          let painted = 0;
          for (let i = 0; i < data.length; i += 4) {
            const alphaDiff = Math.abs(data[i + 3]! - bg[3]!);
            const rgbDiff =
              Math.abs(data[i]! - bg[0]!) + Math.abs(data[i + 1]! - bg[1]!) + Math.abs(data[i + 2]! - bg[2]!);
            if (alphaDiff > 8 || rgbDiff > 24) painted += 1;
          }
          return painted;
        }),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(150);
}

async function openSankey(page: Page): Promise<void> {
  await page.goto(CONNECTIONS_PATH);
  await expect(page.getByTestId("connections-sankey")).toBeVisible({ timeout: 30_000 });
}

/**
 * Click matrix cells (real canvas hit-testing) until the drill panel opens.
 * Starts at row 0 / col 1 (NIFTY 500 ∩ Finance) from the builder's grid
 * geometry; falls back to the remaining intersecting cells so a margin
 * mis-estimate cannot strand the test on one dead pixel.
 */
async function clickMatrixCellUntilDrill(page: Page): Promise<void> {
  const matrix = page.getByTestId("connections-matrix");
  await matrix.scrollIntoViewIfNeeded({ timeout: 15_000 });
  const box = await matrix.boundingBox();
  if (!box) throw new Error("connections-matrix has no bounding box");
  const { left, right, top, bottom, nodeCount } = MATRIX_GRID;
  const cellW = (box.width - left - right) / nodeCount;
  const cellH = (box.height - top - bottom) / nodeCount;
  expect(cellW).toBeGreaterThan(20);
  expect(cellH).toBeGreaterThan(20);

  const cells: Array<[number, number]> = [
    [0, 1], [0, 2], [0, 3], [1, 0], [2, 0], [3, 0], [1, 2], [2, 1], [2, 3], [3, 2],
  ];
  const drill = page.getByTestId("connections-drill");
  for (const [row, col] of cells) {
    await page.mouse.click(box.x + left + (col + 0.5) * cellW, box.y + top + (row + 0.5) * cellH);
    const opened = await drill
      .waitFor({ state: "visible", timeout: 2_000 })
      .then(() => true)
      .catch(() => false);
    if (opened) return;
  }
  await expect(drill).toBeVisible();
}

test.describe("Market Connections (hermetic Sankey/Matrix flows)", () => {
  test.setTimeout(120_000);
  let consoleErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    // The pixel probe below reads the ECharts canvas back with getImageData,
    // which makes Chrome log a willReadFrequently hint about the test's own
    // readback; that hint is not an app error.
    consoleErrors = collectConsoleErrors(page, ["Canvas2D: Multiple readback operations"]);
    // Catch-all first (lowest priority), then the shared mocks override it.
    await page.route(
      new RegExp(String.raw`(?:localhost|127\.0\.0\.1):(?:5173|8765|5197)/api/`),
      (route) => route.fulfill(json({})),
    );
    await blockCaptureNoise(page);
    await setupApiMocks(page);
    await setupUserConfigMocks(page);
    await loginAsTestUser(page);
    await setupMarketSnapshotMocks(page);
    // Shell spotlight-search themes: the catch-all `{}` is not a valid themes
    // payload (`{ themes: [...] }`), so serve the valid empty shape.
    await page.route(apiRoute("sector/themes"), (route) => route.fulfill(json({ themes: [] })));
    await page.route(apiRoute("market/connections"), (route) => route.fulfill(json(GRAPH)));
  });

  test.afterEach(() => {
    expect(consoleErrors).toEqual([]);
  });

  test("1. Sankey default shows source picker, min-flow control and a painted sankey chart", async ({ page }) => {
    await openSankey(page);

    await expect(page.getByTestId("connections-source")).toBeVisible();
    await expect(page.getByTestId("connections-source-chip-NIFTY500")).toContainText("NIFTY 500");
    await expect(page.getByTestId("connections-min-flow")).toBeVisible();
    await expect(segButton(page, "connections-mode", "sankey")).toHaveAttribute("aria-pressed", "true");
    await expect(segButton(page, "connections-mode", "matrix")).toHaveAttribute("aria-pressed", "false");
    await expect(segButton(page, "connections-min-flow", "3")).toHaveAttribute("aria-pressed", "true");
    await expect(segButton(page, "connections-min-flow", "5")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("connections-sankey-note")).toContainText("Flow = shared market cap (₹Cr)");
    await expect(page.getByTestId("connections-error")).toHaveCount(0);
    await expectChartPainted(page, "connections-sankey");
  });

  test("2. Matrix switch hides source picker and min-flow, shows kind legend and matrix", async ({ page }) => {
    await openSankey(page);

    await segButton(page, "connections-mode", "matrix").click();

    await expect(page.getByTestId("connections-matrix")).toBeVisible();
    await expect(page.getByTestId("connections-source")).toHaveCount(0);
    await expect(page.getByTestId("connections-min-flow")).toHaveCount(0);
    await expect(page.getByTestId("connections-sankey")).toHaveCount(0);
    await expect(segButton(page, "connections-mode", "matrix")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("connections-kind-legend")).toBeVisible();
    await expect(page.getByTestId("connections-kind-legend")).toContainText("Index (2)");
    await expect(page.getByTestId("connections-kind-legend")).toContainText("Sector (2)");
    await expectChartPainted(page, "connections-matrix");
  });

  test("3. Source choice survives Sankey -> Matrix -> Sankey (Energy chip preserved)", async ({ page }) => {
    await openSankey(page);

    await page.getByTestId("connections-source-trigger").click();
    await expect(page.getByTestId("connections-source-leaf-Energy")).toBeVisible();
    await page.getByTestId("connections-source-leaf-Energy").click();
    await expect(page.getByTestId("connections-source-chip-Energy")).toContainText("Energy");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("connections-source-panel")).toHaveCount(0);

    await segButton(page, "connections-mode", "matrix").click();
    await expect(page.getByTestId("connections-matrix")).toBeVisible();
    await expect(page.getByTestId("connections-source")).toHaveCount(0);

    await segButton(page, "connections-mode", "sankey").click();
    await expect(page.getByTestId("connections-sankey")).toBeVisible();
    await expect(page.getByTestId("connections-source")).toBeVisible();
    await expect(page.getByTestId("connections-source-chip-Energy")).toContainText("Energy");
    await expect(page.getByTestId("connections-source-chip-NIFTY500")).toHaveCount(0);
  });

  test("4. Matrix cell click opens the drill panel with the pair intersection members", async ({ page }) => {
    await openSankey(page);
    await segButton(page, "connections-mode", "matrix").click();
    await expect(page.getByTestId("connections-matrix")).toBeVisible();
    await expectChartPainted(page, "connections-matrix");

    await clickMatrixCellUntilDrill(page);

    const title = (await page.getByTestId("connections-drill-title").textContent())?.trim() ?? "";
    expect(title).toContain("∩");
    const expected = PAIR_MEMBERS[title];
    if (!expected) throw new Error(`unexpected drill title ${JSON.stringify(title)}`);
    const symbols = await page
      .getByTestId("connections-drill-row")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-symbol")));
    expect([...symbols].sort()).toEqual([...expected].sort());
    await expect(page.getByTestId("connections-drill-count")).toContainText(`${expected.length} symbols`);
  });

  test("5. Min-flow >=5% applies (pressed state flips) with the sankey still painted and no error", async ({ page }) => {
    await openSankey(page);
    await expectChartPainted(page, "connections-sankey");
    await expect(segButton(page, "connections-min-flow", "3")).toHaveAttribute("aria-pressed", "true");

    await segButton(page, "connections-min-flow", "5").click();

    await expect(segButton(page, "connections-min-flow", "5")).toHaveAttribute("aria-pressed", "true");
    await expect(segButton(page, "connections-min-flow", "3")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("connections-sankey")).toBeVisible();
    await expect(page.getByTestId("connections-error")).toHaveCount(0);
    await expectChartPainted(page, "connections-sankey");
  });
});
