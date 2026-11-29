/**
 * Visual evidence for PR #425 — the Market Vis `VisFrame`/`visScale` extraction
 * across Money flow, 52W range, Relative volume, RSI × ADX and Sector 52W.
 *
 * Every frame is a real `/screener?view=vis` render driven by a mocked QA login
 * and a deterministic NSE-shaped `/api/market/snapshot` fixture. The matrix
 * covers loaded, empty, loading, error and every non-default selector option
 * for each of the five modes at both viewports.
 *
 * Loading is a held-open snapshot request and error is a 500 consumed by the
 * app's own `market-error` panel. Both are panel-level states: the shared
 * MarketScreenerPanel replaces the entire Vis region with its skeleton/alert,
 * so a per-mode frame is the truthful capture of that mode's pending/failed
 * snapshot even though the resulting pixels are the same within a viewport.
 *
 * Motion is frozen and every capture waits for four identical canvas/SVG
 * frames, so two consecutive runs produce byte-identical PNGs.
 *
 * Run:
 *   EVIDENCE_BASE_URL=http://127.0.0.1:5182 \
 *   SCREENSHOT_EVIDENCE_DIR=/workspaces/test-rag/.agent-artifacts/viz2-evidence/final1 \
 *     npx playwright test tests/e2e/viz-market-vis-evidence.spec.ts \
 *     -c playwright.evidence.deterministic.config.ts --workers=1
 */
import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  setupApiMocks,
  setupUserConfigMocks,
} from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { freezeMotion, waitForSettled } from "./helpers/evidenceFast";

const SHOT_DIR = process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/viz-market-vis";
const MARKET_VIS_PATH = "/screener?view=vis";
const ERROR_DETAIL = "E2E market snapshot failure";

const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

interface ModeSpec {
  /** Exact `data-value` on the Vis segmented control (VIS_OPTIONS). */
  value: string;
  /** Exact visible tab label. */
  label: string;
  slug: string;
  rootTestId: string;
  primaryTestId: string;
  emptyTestId: string;
  emptyMessage: string;
  fixture: FixtureKind;
}

const MODES: readonly ModeSpec[] = [
  {
    value: "flow",
    label: "Money flow",
    slug: "money-flow",
    rootTestId: "market-flow-view",
    primaryTestId: "market-flow-svg",
    emptyTestId: "market-flow-empty",
    emptyMessage: "No sector data in the current filter.",
    fixture: "no-flow",
  },
  {
    value: "range52",
    label: "52W range",
    slug: "range-52",
    rootTestId: "range52-view",
    primaryTestId: "range52-list",
    emptyTestId: "range52-empty",
    emptyMessage: "No 52-week data in the current filter.",
    fixture: "no-range52",
  },
  {
    value: "relvol",
    label: "Relative volume",
    slug: "rel-vol",
    rootTestId: "relvol-view",
    primaryTestId: "relvol-list",
    emptyTestId: "relvol-empty",
    emptyMessage: "No relative-volume data in the current filter.",
    fixture: "no-relvol",
  },
  {
    value: "rsiadx",
    label: "RSI × ADX",
    slug: "rsi-adx",
    rootTestId: "rsi-adx-view",
    primaryTestId: "rsi-adx-canvas",
    emptyTestId: "rsi-adx-empty",
    emptyMessage: "No RSI/ADX data in the current filter.",
    fixture: "no-rsiadx",
  },
  {
    value: "sector52",
    label: "Sector 52W",
    slug: "sector-52-breadth",
    rootTestId: "sector-52w-breadth-view",
    primaryTestId: "sector-52w-breadth",
    emptyTestId: "sector-52w-breadth-empty",
    emptyMessage: "No 52-week breadth data.",
    fixture: "no-sector52",
  },
] as const;

const MODE_BY_VALUE = new Map(MODES.map((mode) => [mode.value, mode]));

type FixtureKind =
  | "full"
  | "no-flow"
  | "no-range52"
  | "no-relvol"
  | "no-rsiadx"
  | "no-sector52";
type ApiMode = "loaded" | "loading" | "error";

/** NSE large-caps with plausible, varied values for every Vis scale. */
const NSE_ROWS = [
  { symbol: "RELIANCE", name: "Reliance Industries Ltd", sector: "Energy", close: 2956.4, change: 1.82, high: 3100, low: 2201, pos: 84.1, toHigh: -4.6, fromLow: 34.4, rsi: 62.4, adx: 31.2, relVol: 2.8, cap: 1994300, perfW: 2.4, perf1m: 6.1, sma20: 2921, sma50: 2860, sma200: 2610, volume: 18_400_000, traded: 54_300_000_000 },
  { symbol: "HDFCBANK", name: "HDFC Bank Ltd", sector: "Financials", close: 1712.3, change: -0.74, high: 1792, low: 1421, pos: 76.8, toHigh: -4.5, fromLow: 20.5, rsi: 55.1, adx: 24.8, relVol: 1.7, cap: 1301200, perfW: -0.9, perf1m: 3.2, sma20: 1724, sma50: 1690, sma200: 1580, volume: 21_200_000, traded: 36_300_000_000 },
  { symbol: "TCS", name: "Tata Consultancy Services Ltd", sector: "Technology", close: 4128.6, change: 0.93, high: 4295, low: 3350, pos: 81.8, toHigh: -3.9, fromLow: 23.2, rsi: 58.7, adx: 28.4, relVol: 1.3, cap: 1496000, perfW: 1.6, perf1m: 4.8, sma20: 4088, sma50: 4010, sma200: 3720, volume: 5_600_000, traded: 23_100_000_000 },
  // Two names sit inside the 2% band so the narrowest Range52 option has real
  // marks instead of falling through to the empty state.
  { symbol: "INFY", name: "Infosys Ltd", sector: "Technology", close: 1876.5, change: 2.41, high: 1923, low: 1412, pos: 91.3, toHigh: -1.4, fromLow: 9.1, rsi: 71.2, adx: 38.6, relVol: 3.9, cap: 778400, perfW: 4.1, perf1m: 8.7, sma20: 1832, sma50: 1775, sma200: 1620, volume: 14_800_000, traded: 27_700_000_000 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Financials", close: 812.45, change: -1.26, high: 921, low: 566, pos: 70.1, toHigh: -11.8, fromLow: 43.4, rsi: 47.8, adx: 19.6, relVol: 2.2, cap: 724600, perfW: -2.3, perf1m: -1.4, sma20: 821, sma50: 833, sma200: 764, volume: 26_400_000, traded: 21_500_000_000 },
  { symbol: "ICICIBANK", name: "ICICI Bank Ltd", sector: "Financials", close: 1284.7, change: 0.58, high: 1326, low: 938, pos: 90.1, toHigh: -3.1, fromLow: 11.9, rsi: 66.3, adx: 33.5, relVol: 1.9, cap: 913200, perfW: 1.2, perf1m: 3.9, sma20: 1261, sma50: 1230, sma200: 1120, volume: 19_100_000, traded: 24_500_000_000 },
  { symbol: "KOTAKBANK", name: "Kotak Mahindra Bank Ltd", sector: "Financials", close: 1782.9, change: -2.08, high: 1988, low: 1544, pos: 53.9, toHigh: -10.3, fromLow: 17.7, rsi: 41.6, adx: 26.1, relVol: 3.2, cap: 354200, perfW: -3.4, perf1m: -5.2, sma20: 1811, sma50: 1846, sma200: 1763, volume: 8_900_000, traded: 15_900_000_000 },
  { symbol: "HINDUNILVR", name: "Hindustan Unilever Ltd", sector: "FMCG", close: 2418.1, change: 0.34, high: 2589, low: 2103, pos: 65.4, toHigh: -6.6, fromLow: 15.0, rsi: 52.4, adx: 17.8, relVol: 0.9, cap: 568100, perfW: 0.5, perf1m: 1.8, sma20: 2402, sma50: 2391, sma200: 2340, volume: 3_700_000, traded: 8_900_000_000 },
  { symbol: "ITC", name: "ITC Ltd", sector: "FMCG", close: 462.85, change: 1.12, high: 484, low: 392, pos: 77.0, toHigh: -4.4, fromLow: 18.0, rsi: 59.8, adx: 22.3, relVol: 2.5, cap: 578400, perfW: 1.9, perf1m: 2.6, sma20: 457, sma50: 450, sma200: 438, volume: 32_100_000, traded: 14_800_000_000 },
  { symbol: "LT", name: "Larsen & Toubro Ltd", sector: "Construction", close: 3642.5, change: -0.45, high: 3910, low: 2778, pos: 76.4, toHigh: -6.8, fromLow: 31.1, rsi: 54.2, adx: 20.7, relVol: 1.4, cap: 499700, perfW: -0.8, perf1m: 2.1, sma20: 3660, sma50: 3612, sma200: 3325, volume: 4_300_000, traded: 15_600_000_000 },
  { symbol: "ASIANPAINT", name: "Asian Paints Ltd", sector: "FMCG", close: 2874.2, change: -3.17, high: 3420, low: 2615, pos: 32.5, toHigh: -15.9, fromLow: 9.9, rsi: 36.9, adx: 29.8, relVol: 4.3, cap: 275300, perfW: -5.2, perf1m: -8.4, sma20: 2952, sma50: 3021, sma200: 3106, volume: 6_100_000, traded: 17_600_000_000 },
  { symbol: "MARUTI", name: "Maruti Suzuki India Ltd", sector: "Automobile", close: 12486.0, change: 1.76, high: 13130, low: 10112, pos: 78.9, toHigh: -4.9, fromLow: 23.5, rsi: 63.5, adx: 27.2, relVol: 1.6, cap: 392800, perfW: 2.8, perf1m: 5.4, sma20: 12284, sma50: 12010, sma200: 11420, volume: 1_100_000, traded: 13_700_000_000 },
  { symbol: "BHARTIARTL", name: "Bharti Airtel Ltd", sector: "Telecom", close: 1634.8, change: 2.94, high: 1672, low: 1040, pos: 94.3, toHigh: -1.2, fromLow: 57.2, rsi: 74.1, adx: 41.7, relVol: 4.8, cap: 920400, perfW: 5.1, perf1m: 9.3, sma20: 1588, sma50: 1532, sma200: 1320, volume: 16_700_000, traded: 27_300_000_000 },
  { symbol: "BAJFINANCE", name: "Bajaj Finance Ltd", sector: "Financials", close: 6842.5, change: -1.54, high: 7589, low: 5510, pos: 63.8, toHigh: -9.8, fromLow: 24.2, rsi: 45.3, adx: 23.4, relVol: 2.1, cap: 425100, perfW: -2.1, perf1m: -3.8, sma20: 6912, sma50: 7010, sma200: 6605, volume: 2_300_000, traded: 15_800_000_000 },
  { symbol: "SUNPHARMA", name: "Sun Pharmaceutical Industries Ltd", sector: "Healthcare", close: 1783.6, change: 0.72, high: 1832, low: 1388, pos: 88.6, toHigh: -2.6, fromLow: 28.5, rsi: 64.8, adx: 30.1, relVol: 3.4, cap: 418200, perfW: 1.7, perf1m: 4.2, sma20: 1756, sma50: 1712, sma200: 1588, volume: 5_200_000, traded: 9_300_000_000 },
];

/** Every chart series the five Vis modes can render — none may survive an empty/pending/failed frame. */
const SERIES_SELECTOR = [
  "canvas",
  '[data-testid="market-flow-svg"]',
  '[data-testid^="market-flow-arc-"]',
  '[data-testid^="market-flow-tile-"]',
  '[data-testid^="range52-row-"]',
  '[data-testid^="range52-histogram-bar-"]',
  '[data-testid^="relvol-row-"]',
  '[data-testid^="relvol-track"]',
  '[data-testid^="relvol-dot"]',
  '[data-testid="rsi-adx-canvas"]',
  '[data-testid^="sector-52w-row-"]',
  '[data-testid^="sector-52w-bar-"]',
].join(", ");

function snapshotRows(fixture: FixtureKind): Record<string, unknown>[] {
  if (fixture === "no-range52") return [];
  const rows: Record<string, unknown>[] = NSE_ROWS.map((stock, index) => ({
    symbol: stock.symbol,
    name: stock.name,
    sector: fixture === "no-flow" ? null : stock.sector,
    exchange: "NSE",
    currency: "INR",
    close: stock.close,
    change: fixture === "no-flow" ? null : stock.change,
    high_52w: stock.high,
    low_52w: stock.low,
    pos_52w: stock.pos,
    to_52w_high_pct:
      fixture === "no-sector52" ? null : stock.toHigh,
    from_52w_low_pct:
      fixture === "no-sector52" ? null : stock.fromLow,
    rsi: fixture === "no-rsiadx" ? null : stock.rsi,
    adx: fixture === "no-rsiadx" ? null : stock.adx,
    relative_volume: fixture === "no-relvol" ? null : stock.relVol,
    market_cap_cr: stock.cap,
    cap_tier: "large",
    perf_w: stock.perfW,
    perf_1m: stock.perf1m,
    sma20: stock.sma20,
    sma50: stock.sma50,
    sma200: stock.sma200,
    volume: stock.volume,
    avg_volume: Math.round(stock.volume / stock.relVol),
    value_traded: stock.traded,
    gap: index % 3 === 0 ? 0.4 : -0.2,
    atr: Number((stock.close * 0.018).toFixed(2)),
    high: Number((stock.close * 1.008).toFixed(2)),
    low: Number((stock.close * 0.991).toFixed(2)),
    fno: true,
    etf: false,
  }));
  return rows;
}

function snapshotBody(fixture: FixtureKind): string {
  const rows = snapshotRows(fixture);
  return JSON.stringify({
    as_of: "2026-11-28T09:15:00+05:30",
    universe: "all_equity",
    total: rows.length,
    update_mode: "intraday",
    rows,
  });
}

async function enterVis(page: Page, fixture: FixtureKind, apiMode: ApiMode): Promise<void> {
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  if (apiMode === "loading") {
    // Never fulfil: the app stays in the real pending state, with no harness
    // sleep and no synthetic component state.
    await page.route(apiRoute("market/snapshot"), async () => {});
  } else if (apiMode === "error") {
    await page.route(apiRoute("market/snapshot"), (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: ERROR_DETAIL }),
      }),
    );
  } else {
    await page.route(apiRoute("market/snapshot"), (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: snapshotBody(fixture),
      }),
    );
  }

  await page.goto(MARKET_VIS_PATH);
  if (apiMode === "loading") {
    await expect(page.getByTestId("market-skeleton")).toBeVisible({ timeout: 30_000 });
  } else if (apiMode === "error") {
    await expect(page.getByTestId("market-error")).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(page.getByTestId("market-vis-selector")).toBeVisible({ timeout: 30_000 });
    const expected = fixture === "no-range52" ? 0 : 15;
    await expect
      .poll(async () => (await page.getByTestId("market-result-count").textContent()) ?? "", {
        timeout: 30_000,
        message: `mocked NSE snapshot (${expected} rows) never reached the Market panel`,
      })
      .toMatch(new RegExp(`^\\s*${expected}\\s*/\\s*${expected}\\s*$`));
  }
}

async function selectMode(page: Page, mode: ModeSpec, primaryTestId = mode.primaryTestId): Promise<void> {
  const tab = page.getByTestId("market-vis-selector").locator(`[data-value="${mode.value}"]`);
  await expect(tab, `Vis tab "${mode.label}" is missing`).toBeVisible({ timeout: 30_000 });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId(mode.rootTestId)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(primaryTestId)).toBeVisible({ timeout: 30_000 });
  await waitForSettled(page, `[data-testid="${mode.rootTestId}"]`);
}

const MIN_PAINTED_PIXELS = 150;

/** The ECharts scatter paints on its own canvas, outside the DOM animations. */
async function assertScatterPainted(page: Page): Promise<void> {
  const canvas = page.getByTestId("rsi-adx-canvas").locator("canvas").first();
  await expect(canvas, "RSI × ADX must contain an ECharts canvas").toBeVisible();
  await expect
    .poll(
      async () =>
        await canvas.evaluate((element: HTMLCanvasElement) => {
          const ctx = element.getContext("2d", { willReadFrequently: true });
          if (!ctx) return 0;
          const { data } = ctx.getImageData(0, 0, element.width, element.height);
          if (data.length === 0) return 0;
          const bg = [data[0], data[1], data[2], data[3]];
          let painted = 0;
          for (let i = 0; i < data.length; i += 4) {
            const alphaDiff = Math.abs(data[i + 3]! - bg[3]!);
            const rgbDiff =
              Math.abs(data[i]! - bg[0]!) +
              Math.abs(data[i + 1]! - bg[1]!) +
              Math.abs(data[i + 2]! - bg[2]!);
            if (alphaDiff > 8 || rgbDiff > 24) painted += 1;
          }
          return painted;
        }),
      { timeout: 20_000, message: "RSI × ADX scatter never painted real marks" },
    )
    .toBeGreaterThan(MIN_PAINTED_PIXELS);
}

async function assertLoaded(page: Page, mode: ModeSpec, expectedRows?: number): Promise<void> {
  const rowCount = expectedRows ?? (mode.value === "sector52" ? 8 : 15);
  switch (mode.value) {
    case "flow": {
      const arcs = await page.locator('[data-testid^="market-flow-arc-"]').count();
      const tiles = await page.locator('[data-testid^="market-flow-tile-"]').count();
      expect(arcs, `money flow rendered ${arcs} arcs`).toBeGreaterThan(0);
      expect(tiles, `money flow rendered ${tiles} tiles`).toBeGreaterThan(0);
      await expect(page.getByTestId("market-flow-legend")).toBeVisible();
      break;
    }
    case "range52": {
      const rows = await page.locator('[data-testid^="range52-row-"]').count();
      const bars = await page.locator('[data-testid^="range52-histogram-bar-"]').count();
      expect(rows, `52W range rendered ${rows} rows`).toBe(rowCount);
      expect(bars, `52W range histogram rendered ${bars} bars`).toBe(10);
      await expect(page.getByTestId("range52-count")).toHaveText(
        new RegExp(`showing ${rowCount} of ${rowCount}`, "i"),
      );
      break;
    }
    case "relvol": {
      const rows = await page.locator('[data-testid^="relvol-row-"]').count();
      const tracks = await page.locator('[data-testid^="relvol-track"]').count();
      const dots = await page.locator('[data-testid^="relvol-dot"]').count();
      expect(rows, `relative volume rendered ${rows} rows`).toBe(rowCount);
      expect(tracks, `relative volume rendered ${tracks} tracks`).toBe(rowCount);
      expect(dots, `relative volume rendered ${dots} dots`).toBe(rowCount);
      await expect(page.getByTestId("relvol-legend")).toBeVisible();
      await expect(page.getByTestId("relvol-count")).toHaveText(
        new RegExp(`showing ${rowCount} of ${rowCount}`, "i"),
      );
      break;
    }
    case "rsiadx": {
      await expect(page.getByTestId("rsi-adx-count")).toHaveAttribute(
        "title",
        /15 of 15 eligible rows plotted/,
      );
      await assertScatterPainted(page);
      break;
    }
    case "sector52": {
      const rows = await page.locator('[data-testid^="sector-52w-row-"]').count();
      const bars = await page.locator('[data-testid^="sector-52w-bar-"]').count();
      expect(rows, `sector breadth rendered ${rows} rows`).toBe(8);
      expect(bars, `sector breadth rendered ${bars} bars`).toBe(8);
      await expect(page.getByTestId("sector-52w-breadth-count")).toHaveText(/8 sectors/i);
      break;
    }
  }
}

async function assertNoSeries(page: Page): Promise<void> {
  await expect(
    page.locator(SERIES_SELECTOR),
    "empty/loading/error frame must not contain a chart series",
  ).toHaveCount(0);
}

async function assertEmpty(page: Page, mode: ModeSpec): Promise<void> {
  const empty = page.getByTestId(mode.emptyTestId);
  await expect(empty).toBeVisible();
  await expect(empty, `${mode.emptyTestId} must show the exact empty message`).toHaveText(
    mode.emptyMessage,
  );
  await assertNoSeries(page);
}

async function assertPanelState(page: Page, kind: "loading" | "error"): Promise<void> {
  if (kind === "loading") {
    const skeleton = page.getByTestId("market-skeleton");
    await expect(skeleton).toBeVisible();
    expect(await skeleton.locator("div").count(), "skeleton must render real bars").toBeGreaterThan(0);
    // The warming hint is a later phase of a slow request, not the initial
    // pending frame; it must not have appeared in this capture.
    await expect(page.getByTestId("market-warming-hint")).toHaveCount(0);
  } else {
    const alert = page.getByTestId("market-error");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("Couldn’t load the market snapshot");
    await expect(page.getByTestId("market-error-message")).toHaveText(ERROR_DETAIL);
    await expect(page.getByTestId("market-retry")).toBeVisible();
  }
  await assertNoSeries(page);
}

interface OptionSpec {
  id: string;
  modeValue: string;
  controlTestId: string;
  optionValue: string;
  kind: "segmented" | "chip";
  pressedAttribute: "aria-pressed" | "aria-checked";
  countTestId: string;
  countText: RegExp;
  rows: number;
  /** Compare a plotted bar's style before/after the switch. */
  witness?: "bar-style";
}

const OPTION_STATES: readonly OptionSpec[] = [
  { id: "range-52-all", modeValue: "range52", controlTestId: "range52-filter-selector", optionValue: "all", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "range52-count", countText: /showing 15 of 15/i, rows: 15 },
  { id: "range-52-within-2", modeValue: "range52", controlTestId: "range52-filter-selector", optionValue: "2", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "range52-count", countText: /showing 2 of 2/i, rows: 2 },
  { id: "range-52-within-5", modeValue: "range52", controlTestId: "range52-filter-selector", optionValue: "5", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "range52-count", countText: /showing 9 of 9/i, rows: 9 },
  { id: "range-52-within-10", modeValue: "range52", controlTestId: "range52-filter-selector", optionValue: "10", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "range52-count", countText: /showing 12 of 12/i, rows: 12 },
  { id: "rel-vol-all", modeValue: "relvol", controlTestId: "relvol-filter-all", optionValue: "all", kind: "chip", pressedAttribute: "aria-checked", countTestId: "relvol-count", countText: /showing 15 of 15/i, rows: 15 },
  { id: "rel-vol-gte2", modeValue: "relvol", controlTestId: "relvol-filter-gte2", optionValue: "gte2", kind: "chip", pressedAttribute: "aria-checked", countTestId: "relvol-count", countText: /showing 9 of 9/i, rows: 9 },
  { id: "rel-vol-gte3", modeValue: "relvol", controlTestId: "relvol-filter-gte3", optionValue: "gte3", kind: "chip", pressedAttribute: "aria-checked", countTestId: "relvol-count", countText: /showing 5 of 5/i, rows: 5 },
  { id: "sector-52-breadth-near-high", modeValue: "sector52", controlTestId: "sector-52w-breadth-toggle", optionValue: "high", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "sector-52w-breadth-count", countText: /8 sectors/i, rows: 8 },
  { id: "sector-52-breadth-near-low", modeValue: "sector52", controlTestId: "sector-52w-breadth-toggle", optionValue: "low", kind: "segmented", pressedAttribute: "aria-pressed", countTestId: "sector-52w-breadth-count", countText: /8 sectors/i, rows: 8, witness: "bar-style" },
] as const;

async function firstBarStyle(page: Page): Promise<string> {
  return await page
    .locator('[data-testid^="sector-52w-bar-"]')
    .first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
}

async function applyOption(page: Page, option: OptionSpec): Promise<void> {
  const mode = MODE_BY_VALUE.get(option.modeValue)!;
  const control = page.getByTestId(option.controlTestId);
  await expect(control).toBeVisible();
  const target =
    option.kind === "segmented"
      ? control.locator(`[data-value="${option.optionValue}"]`)
      : control;
  await expect(target, `${option.id}: option ${option.optionValue} missing`).toBeVisible();
  const beforeStyle = option.witness === "bar-style" ? await firstBarStyle(page) : null;

  await target.click();
  await expect(target, `${option.id}: option never became active`).toHaveAttribute(
    option.pressedAttribute,
    "true",
  );
  await expect(page.getByTestId(option.countTestId), `${option.id}: count did not update`).toHaveText(
    option.countText,
  );
  const rows = page.locator(
    option.modeValue === "range52"
      ? '[data-testid^="range52-row-"]'
      : option.modeValue === "relvol"
        ? '[data-testid^="relvol-row-"]'
        : '[data-testid^="sector-52w-row-"]',
  );
  await expect
    .poll(async () => await rows.count(), {
      timeout: 20_000,
      message: `${option.id}: expected ${option.rows} plotted rows`,
    })
    .toBe(option.rows);
  if (beforeStyle !== null) {
    await expect
      .poll(async () => await firstBarStyle(page), {
        timeout: 20_000,
        message: `${option.id}: bars did not repaint for the new measure`,
      })
      .not.toBe(beforeStyle);
  }
  await assertLoaded(page, mode, option.rows);
  await waitForSettled(page, `[data-testid="${mode.rootTestId}"]`);
}

/**
 * scrollIntoViewIfNeeded scrolls by the minimum needed at that instant, so a
 * chart that moved a few pixels during layout lands at a different offset in
 * each run. Reset every scroll container, then centre the target instantly.
 */
/** A scrolled rail may not start mid-label; min-w-max chips give real seams. */
async function assertRailSeam(page: Page, testId: string, captureId: string, width: number): Promise<void> {
  const rail = await page.getByTestId(testId).evaluate((track: HTMLElement) => ({
    scrollLeft: track.scrollLeft,
    maxScroll: track.scrollWidth - track.clientWidth,
    seams: [...track.querySelectorAll<HTMLElement>("button")].map((chip) => chip.offsetLeft),
  }));
  if (rail.scrollLeft <= 0 || rail.scrollLeft >= rail.maxScroll - 1) return;
  expect(
    rail.seams,
    `${captureId} @${width}: ${testId} starts mid-chip at ${rail.scrollLeft}px`,
  ).toContain(rail.scrollLeft);
}

/** Overflow cues are DOM-visible affordances, not decoration: gate them at capture. */
async function assertScrollCues(page: Page, width: number, capture: Capture): Promise<void> {
  if (capture.kind === "loading" || capture.kind === "error") return;
  const breadthCues = await page.locator('[data-testid="market-breadth-scroll"]').count();
  const filterCues = await page.locator('[data-testid="range52-filter-scroll"]').count();
  const visCues = await page.locator('[data-testid="market-vis-scroll"]').count();
  const narrow = width === 390;
  // The zero-row fixture leaves the breadth strip in its no-data state: there
  // is no scroller to cue. Every other fixture has loaded breadth rows.
  expect(breadthCues, `${capture.id} @${width}: breadth scroll cues`).toBe(
    narrow && capture.fixture !== "no-range52" ? 1 : 0,
  );
  if (capture.mode.value === "range52") {
    await assertRailSeam(page, "range52-filter-selector", capture.id, width);
    // The cue retires once the selected chip has been scrolled to the rail
    // end; that is the same overflow-and-not-at-end contract as the primitive.
    const filterExpected = await page.getByTestId("range52-filter-selector").evaluate((track) => {
      const overflows = track.scrollWidth > track.clientWidth + 1;
      const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
      return overflows && !atEnd ? 1 : 0;
    });
    expect(filterCues, `${capture.id} @${width}: proximity filter scroll cues`).toBe(filterExpected);
    if (narrow) {
      const filter = await page.getByTestId("range52-filter-selector").evaluate((track) => {
        const active = track.querySelector<HTMLElement>('button[aria-pressed="true"]');
        return {
          left: active ? active.offsetLeft - track.scrollLeft : -1,
          right: active ? active.offsetLeft + active.offsetWidth - track.scrollLeft : -1,
          clientWidth: track.clientWidth,
        };
      });
      expect(filter.left, `${capture.id} @${width}: active proximity chip clipped`).toBeGreaterThanOrEqual(0);
      expect(filter.right, `${capture.id} @${width}: active proximity chip under the cue`).toBeLessThanOrEqual(
        filter.clientWidth - 32,
      );
    }
  }
  // Eleven vis options always overflow at 390 and never at 1600. The cue
  // paints over the rightmost 32px, so the active label must clear that band.
  expect(visCues, `${capture.id} @${width}: vis selector scroll cues`).toBe(narrow ? 1 : 0);
  await assertRailSeam(page, "market-vis-selector", capture.id, width);
  // The selection carries a 1px inset ring, so it stays identifiable when the
  // fill tint is flattened out (print, greyscale, low-contrast displays).
  const ring = await page.getByTestId("market-vis-selector").evaluate((track: HTMLElement) => {
    const active = track.querySelector<HTMLElement>('button[aria-pressed="true"]')!;
    const inactive = track.querySelector<HTMLElement>('button[aria-pressed="false"]')!;
    return {
      active: getComputedStyle(active).boxShadow,
      inactive: getComputedStyle(inactive).boxShadow,
    };
  });
  expect(ring.active, `${capture.id} @${width}: active chip has no inset ring`).toContain("inset");
  expect(ring.inactive, `${capture.id} @${width}: inactive chip gained a ring`).not.toContain("inset");
  if (!narrow) return;
  const vis = await page.getByTestId("market-vis-selector").evaluate((track) => {
    const active = track.querySelector<HTMLElement>('button[aria-pressed="true"]');
    return {
      left: active ? active.offsetLeft - track.scrollLeft : -1,
      right: active ? active.offsetLeft + active.offsetWidth - track.scrollLeft : -1,
      clientWidth: track.clientWidth,
      scrollX: window.scrollX,
    };
  });
  expect(vis.left, `${capture.id} @${width}: active vis tab clipped on the left`).toBeGreaterThanOrEqual(0);
  expect(vis.right, `${capture.id} @${width}: active vis tab under the cue`).toBeLessThanOrEqual(
    vis.clientWidth - 32,
  );
  expect(vis.scrollX, `${capture.id} @${width}: document scrolled horizontally`).toBe(0);
}

async function settleScroll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const scrollers = () => [
      ...Array.from(document.querySelectorAll<HTMLElement>("*")),
      document.documentElement,
      document.body,
    ];
    for (const el of scrollers()) {
      el.scrollTop = 0;
      // Segmented tracks own a deliberate scroll-to-active offset; clearing it
      // would put the selected chip back under the overflow cue in the capture.
      if (!el.matches("[data-segmented-scroll-track]")) el.scrollLeft = 0;
    }
    // Give any pending programmatic scroll a frame to apply, then pin every
    // offset to whole pixels so dense text rasterises identically.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    for (const el of scrollers()) {
      el.scrollTop = Math.round(el.scrollTop);
      el.scrollLeft = Math.round(el.scrollLeft);
    }
  });
}

/** Visual defects found in the first capture pass, pinned at the real viewport. */
async function assertDefectGeometry(page: Page, capture: Capture, width: number): Promise<void> {
  if (width !== 390) return;
  if (capture.id === "money-flow") {
    const box = await page.evaluate(() => {
      const rect = (id: string) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      };
      const layout = document.querySelector<HTMLElement>('[data-testid="market-flow-layout"]')!;
      return {
        ramp: rect("market-flow-legend-ramp"),
        note: rect("market-flow-note"),
        legend: rect("market-flow-legend"),
        layoutBottom: layout.getBoundingClientRect().bottom,
      };
    });
    expect(box.ramp, `${capture.id} @${width}: legend ramp missing`).not.toBeNull();
    expect(box.note, `${capture.id} @${width}: signed-turnover note missing`).not.toBeNull();
    expect(box.ramp!.bottom, `${capture.id} @${width}: legend ramp below the fold`).toBeLessThanOrEqual(844);
    expect(box.note!.bottom, `${capture.id} @${width}: disclaimer below the fold`).toBeLessThanOrEqual(844);
    expect(box.legend!.top, `${capture.id} @${width}: legend overlaps the scrollport`).toBeGreaterThanOrEqual(
      box.layoutBottom - 1,
    );

    // D3: the narrow caption owns a band between the ring and the tiles. Its
    // box must clear the ring plot (including rotated labels), and stay inside
    // the panel — a getBoundingClientRect intersection is the exact defect.
    // Empty/pending/failed captures replace the chart and have no caption.
    if (await page.getByTestId("market-flow-heat-sub").count() === 0) return;
    const geometry = await page.evaluate(() => {
      const rect = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, right: r.right, bottom: r.bottom, left: r.left };
      };
      const find = (id: string) => document.querySelector(`[data-testid="${id}"]`);
      const caption = find("market-flow-heat-sub")!;
      const svg = find("market-flow-svg")!;
      const panel = find("market-flow-view")!;
      const tiles = find("market-flow-heat")!;
      const layout = find("market-flow-layout")!;
      return {
        caption: rect(caption),
        svg: rect(svg),
        panel: rect(panel),
        tiles: rect(tiles),
        scrollOverflow: layout.scrollHeight > layout.clientHeight + 1,
        tileCount: [...tiles.children].filter((el) =>
          /^market-flow-tile-\d+$/.test(el.getAttribute("data-testid") ?? ""),
        ).length,
        scrollCue: (find("market-flow-count")?.textContent ?? "").includes("↓ scroll"),
        labels: [...document.querySelectorAll<SVGTextElement>(".mf-lbl")].map((el) => ({
          text: el.textContent ?? "",
          rect: rect(el),
        })),
      };
    });
    const overlaps = (a: typeof geometry.caption, b: typeof geometry.caption) =>
      a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
    const describe = (g: typeof geometry) =>
      `caption=${JSON.stringify(g.caption)} svg=${JSON.stringify(g.svg)} tiles=${JSON.stringify(g.tiles)} panel=${JSON.stringify(g.panel)} labels=${JSON.stringify(g.labels)}`;
    expect(
      overlaps(geometry.caption, geometry.svg),
      `${capture.id} @${width}: caption intersects the ring plot — ${describe(geometry)}`,
    ).toBe(false);
    const collidingLabel = geometry.labels.find((label) => overlaps(geometry.caption, label.rect));
    expect(
      collidingLabel,
      `${capture.id} @${width}: caption crosses rotated ring label — ${describe(geometry)}`,
    ).toBeUndefined();
    expect(overlaps(geometry.caption, geometry.tiles), `${capture.id} @${width}: caption sits under the tile grid`).toBe(false);
    expect(
      geometry.caption.top >= geometry.panel.top && geometry.caption.bottom <= geometry.panel.bottom,
      `${capture.id} @${width}: caption outside the panel — ${describe(geometry)}`,
    ).toBe(true);
    expect(geometry.tileCount, `${capture.id} @${width}: missing tiles`).toBe(8);
    expect(geometry.scrollOverflow, `${capture.id} @${width}: scrollport no longer overflows`).toBe(true);
    expect(geometry.scrollCue, `${capture.id} @${width}: scroll cue not shown while content overflows`).toBe(true);
  }
  if (capture.id === "rsi-adx") {
    const rail = await page.evaluate(() => {
      const ranks = document.querySelector<HTMLElement>('[data-testid="rsi-adx-ranks"]')!;
      const bottom = ranks.getBoundingClientRect().bottom;
      const rows = [...ranks.querySelectorAll<HTMLElement>("[data-testid^='rsi-adx-rank-']")].map(
        (row) => row.getBoundingClientRect(),
      );
      return {
        clientHeight: ranks.clientHeight,
        clipped: rows.filter((row) => row.top < bottom - 0.5 && row.bottom > bottom + 0.5).length,
      };
    });
    expect(rail.clipped, `${capture.id} @${width}: a rank row is cut through its glyphs`).toBe(0);
    expect(rail.clientHeight, `${capture.id} @${width}: rail is not a whole number of rows`).toBe(100);
  }
  if (capture.id === "rel-vol") {
    const strip = await page.evaluate(() => {
      const avg = document.querySelector<HTMLElement>('[data-testid="market-breadth-avg"]')!;
      const cue = document.querySelector<HTMLElement>('[data-testid="market-breadth-scroll"]')!;
      const avgBox = avg.getBoundingClientRect();
      const cueBox = cue.parentElement!.getBoundingClientRect();
      return { avgRight: avgBox.right, avgWidth: avgBox.width, cueLeft: cueBox.left };
    });
    expect(strip.avgWidth, `${capture.id} @${width}: Avg stat collapsed`).toBeGreaterThan(30);
    expect(
      strip.avgRight,
      `${capture.id} @${width}: Avg value runs under the overflow cue`,
    ).toBeLessThanOrEqual(strip.cueLeft - 1);
  }
}

type CaptureKind = "loaded" | "empty" | "loading" | "error" | "option";

interface Capture {
  id: string;
  kind: CaptureKind;
  mode: ModeSpec;
  fixture: FixtureKind;
  apiMode: ApiMode;
  option?: OptionSpec;
}

const CAPTURES: readonly Capture[] = [
  ...MODES.map((mode) => ({
    id: mode.slug,
    kind: "loaded" as const,
    mode,
    fixture: "full" as const,
    apiMode: "loaded" as const,
  })),
  ...MODES.map((mode) => ({
    id: `${mode.slug}-empty`,
    kind: "empty" as const,
    mode,
    fixture: mode.fixture,
    apiMode: "loaded" as const,
  })),
  ...MODES.map((mode) => ({
    id: `${mode.slug}-loading`,
    kind: "loading" as const,
    mode,
    fixture: "full" as const,
    apiMode: "loading" as const,
  })),
  ...MODES.map((mode) => ({
    id: `${mode.slug}-error`,
    kind: "error" as const,
    mode,
    fixture: "full" as const,
    apiMode: "error" as const,
  })),
  ...OPTION_STATES.map((option) => ({
    id: option.id,
    kind: "option" as const,
    mode: MODE_BY_VALUE.get(option.modeValue)!,
    fixture: "full" as const,
    apiMode: "loaded" as const,
    option,
  })),
];

for (const capture of CAPTURES) {
  for (const viewport of VIEWPORTS) {
    test(`captures ${capture.id} at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // A deliberate HTTP 500 makes Chromium log its own resource-load line;
      // the app's own console/page errors still fail the capture.
      const consoleErrors = collectConsoleErrors(
        page,
        capture.kind === "error" ? ["Failed to load resource", "status of 500"] : [],
      );

      await enterVis(page, capture.fixture, capture.apiMode);

      if (capture.kind === "loading" || capture.kind === "error") {
        const selector = `[data-testid="${capture.kind === "loading" ? "market-skeleton" : "market-error"}"]`;
        await waitForSettled(page, selector);
        await assertPanelState(page, capture.kind);
      } else {
        const primary =
          capture.kind === "empty" ? capture.mode.emptyTestId : capture.mode.primaryTestId;
        await selectMode(page, capture.mode, primary);
        if (capture.kind === "empty") await assertEmpty(page, capture.mode);
        else await assertLoaded(page, capture.mode);
        if (capture.kind === "option") await applyOption(page, capture.option!);
      }

      await settleScroll(page);
      await assertScrollCues(page, viewport.width, capture);
      await assertDefectGeometry(page, capture, viewport.width);
      // A leftover hover from the tab/option click changes badges between runs.
      await page.mouse.move(-10, -10);
      await freezeMotion(page);

      fs.mkdirSync(SHOT_DIR, { recursive: true });
      const captureFile = `${capture.id}-${viewport.width}.png`;
      await page.screenshot({
        path: `${SHOT_DIR}/${captureFile}`,
        fullPage: false,
        animations: "disabled",
        caret: "hide",
      });

      expect(
        consoleErrors,
        `${captureFile}: browser logged console/page errors: ${consoleErrors.join(" | ")}`,
      ).toEqual([]);
    });
  }
}
