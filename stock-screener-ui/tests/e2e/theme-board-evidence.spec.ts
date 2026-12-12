/**
 * Theme Board evidence captures for docs/screenshots/theme-board-quotes
 * (manifest.json states: board-list, drones-resolved, drones-fallback-empty;
 * plus loading/error states named `theme-board-loading-*`/`theme-board-error-*`).
 * Filenames below are exactly the manifest's, per state and viewport,
 * except the loading/error pair which follows the same stem pattern.
 *
 * Deterministic route mocks only: the sector/groups payload and the
 * Drones & Space detail are fixed fixtures. The detail carries
 * backend-enriched `members` (quotes), and the mocked market snapshot
 * (the all-equity snapshot ThemeBoard joins against) only enriches.
 * `drones-resolved` quotes all six members; `drones-fallback-empty`
 * leaves IDEAFORGE/ASTRAMICRO/PARAS unquoted in BOTH sources, so they
 * render as dash tiles — members present, quotes missing, never dropped.
 *
 * Run (writes the committed evidence PNGs):
 *   SCREENSHOT_EVIDENCE=1 npx playwright test tests/e2e/theme-board-evidence.spec.ts \
 *     -c playwright.evidence.config.ts
 */
import { expect, test, type Page } from "@playwright/test";
import { loginAsTestUser, setupApiMocks, setupMarketSnapshotMocks, setupUserConfigMocks } from "../mocks/apiResponses";
import { apiRoute } from "../mocks/routeHelper";
import { blockCaptureNoise, waitForSettled } from "./helpers/evidenceFast";

const SHOT_DIR = "docs/screenshots/theme-board-quotes";
const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";
const AS_OF = "2026-12-04T09:15:00+05:30";
const THEMES_PATH = "/screener?tab=market&view=vis&vis=themes";

const VIEWPORTS = [{ width: 1600, height: 1000 }] as const;

/** Mirrors manifest.json `states[].files` exactly — keep in sync with it. */
const STATE_FILES = {
  "board-list": { 1600: "theme-board-board-list-1600.png" },
  "drones-resolved": { 1600: "theme-board-drones-resolved-1600.png" },
  "drones-fallback-empty": { 1600: "theme-board-drones-fallback-empty-1600.png" },
  loading: { 1600: "theme-board-loading-1600.png" },
  error: { 1600: "theme-board-error-1600.png" },
} as const;

type StateId = keyof typeof STATE_FILES;

// Magnitudes are compressed toward the max so every bar renders visibly at
// 390px; Drones keeps a deliberately small change to prove the stub case.
// Seven rows (Private Banks trimmed) so the board fits the 390 frame.
const GROUPS = [
  { name: "Wires & Cables", change: 3.4, stock_count: 12, advances: 9, declines: 3, slug: "wires-cables", near_high_pct: 71, near_low_pct: 4, median_pos_52w: 68 },
  { name: "Data Centres & Cloud", change: 3.0, stock_count: 8, advances: 6, declines: 2, slug: "data-centres-cloud", near_high_pct: 68, near_low_pct: 7, median_pos_52w: 63 },
  { name: "Defence", change: 2.6, stock_count: 13, advances: 10, declines: 3, slug: "defence", near_high_pct: 66, near_low_pct: 9, median_pos_52w: 61 },
  { name: "EMS / Electronics Manufacturing", change: 2.2, stock_count: 12, advances: 7, declines: 5, slug: "ems-electronics", near_high_pct: 61, near_low_pct: 12, median_pos_52w: 57 },
  { name: "Building Materials", change: null, stock_count: 17, advances: 0, declines: 0, slug: "building-materials", near_high_pct: null, near_low_pct: null, median_pos_52w: null },
  { name: "Drones & Space", change: -0.34, stock_count: 6, advances: 2, declines: 4, slug: "drones-space", near_high_pct: 48, near_low_pct: 18, median_pos_52w: 43 },
  { name: "Semiconductors", change: -2.0, stock_count: 4, advances: 1, declines: 3, slug: "semiconductors", near_high_pct: 39, near_low_pct: 22, median_pos_52w: 44 },
];

const DRONE_MEMBERS: Array<{
  symbol: string;
  name: string;
  change: number | null;
  relVol: number | null;
  cap: number;
}> = [
  { symbol: "DATAPATTNS", name: "Data Patterns (India) Ltd", change: 3.42, relVol: 2.6, cap: 8500 },
  { symbol: "IDEAFORGE", name: "Ideaforge Technology Ltd", change: 1.25, relVol: null, cap: 5200 },
  { symbol: "ASTRAMICRO", name: "Astra Microwave Products (India) Ltd", change: -0.75, relVol: null, cap: 3100 },
  { symbol: "MTARTECH", name: "Mtar Technologies Ltd", change: -1.08, relVol: 1.1, cap: 2800 },
  { symbol: "PARAS", name: "Paras Defence and Space Technologies Ltd", change: null, relVol: null, cap: 1900 },
  { symbol: "ZENTEC", name: "Zen Technologies Ltd", change: null, relVol: 1.4, cap: 4600 },
];

const FALLBACK_MISSING = new Set(["IDEAFORGE", "ASTRAMICRO", "PARAS"]);

function snapshotRow(symbol: string, name: string, change: number | null, relVol: number | null, cap: number) {
  return {
    symbol,
    name,
    sector: "Technology",
    exchange: "NSE",
    currency: "INR",
    close: 100,
    change,
    high_52w: 140,
    low_52w: 70,
    pos_52w: 55,
    to_52w_high_pct: -28.6,
    from_52w_low_pct: 42.9,
    relative_volume: relVol,
    market_cap_cr: cap,
    cap_tier: "mid",
    volume: 1000,
    avg_volume: 1000,
    fno: false,
    etf: false,
  };
}

function snapshotRows(includeFallbackMembers: boolean) {
  const droneRows = DRONE_MEMBERS.filter(
    (m) => includeFallbackMembers || !FALLBACK_MISSING.has(m.symbol),
  ).map((m) => snapshotRow(m.symbol, m.name, m.change, m.relVol, m.cap));
  // Change-bearing extras keep day-change coverage ≥80% (10/12 resolved,
  // 8/9 fallback) so the breadth strip does not fall to coverage-gate dashes;
  // PARAS/ZENTEC keep null change above so the dash-tile demo still exists.
  const extraRows = [
    snapshotRow("RELIANCE", "Reliance Industries Ltd", 1.82, 2.8, 1994300),
    snapshotRow("TCS", "Tata Consultancy Services Ltd", 0.93, 1.3, 1496000),
    snapshotRow("INFY", "Infosys Ltd", 2.41, 3.9, 913200),
    snapshotRow("SBIN", "State Bank of India", 0.3, 1.8, 432000),
    snapshotRow("ONGC", "ONGC Ltd", 0.8, 2.1, 248000),
    snapshotRow("COALINDIA", "Coal India Ltd", 0.2, 0.9, 231000),
  ];
  return [...droneRows, ...extraRows];
}

// aggregates.breadth is recomputed from these rows (resolved: 8 advances/
// 2 declines, 9.3 over 10 changes; fallback: 7/1, 8.8 over 8 — median
// 0.865 both; unchanged counts null-change rows, per backend _breadth).
// It ships as the sole aggregates block so no 9-row fixture domains leak in.
function snapshotBreadth(includeFallbackMembers: boolean) {
  return includeFallbackMembers
    ? {
        total: 12,
        loaded_rows: 12,
        etfs_excluded: 0,
        advances: 8,
        declines: 2,
        unchanged: 2,
        change_coverage: { covered: 10, total: 12, ratio: 10 / 12, reliable: true },
        new_highs: 0,
        new_lows: 0,
        high52_coverage: { covered: 12, total: 12, ratio: 1, reliable: true },
        low52_coverage: { covered: 12, total: 12, ratio: 1, reliable: true },
        avg_change: 0.93,
        median_change: 0.865,
        up_volume_count: 8,
        down_volume_count: 2,
        volume_coverage: { covered: 12, total: 12, ratio: 1, reliable: true },
      }
    : {
        total: 9,
        loaded_rows: 9,
        etfs_excluded: 0,
        advances: 7,
        declines: 1,
        unchanged: 1,
        change_coverage: { covered: 8, total: 9, ratio: 8 / 9, reliable: true },
        new_highs: 0,
        new_lows: 0,
        high52_coverage: { covered: 9, total: 9, ratio: 1, reliable: true },
        low52_coverage: { covered: 9, total: 9, ratio: 1, reliable: true },
        avg_change: 1.1,
        median_change: 0.865,
        up_volume_count: 7,
        down_volume_count: 1,
        volume_coverage: { covered: 9, total: 9, ratio: 1, reliable: true },
      };
}

type GroupsMode = "ok" | "loading" | "error";

/** Holds a response until released, so the loading frame needs no sleep. */
function deferredGate() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

/** Exact-path matcher (plus the theme classify) keeps the broad sector mocks out of the overrides. */
function themeGroupsPath(url: URL): boolean {
  return url.pathname === "/api/sector/groups" && url.searchParams.get("classify") === "theme";
}

function groupsBody(): string {
  return JSON.stringify({
    classify: "theme",
    period: "1D",
    market: "india",
    last_updated: AS_OF,
    groups: GROUPS,
  });
}

async function setupThemesPage(
  page: Page,
  includeFallbackMembers: boolean,
  mode: GroupsMode = "ok",
): Promise<() => void> {
  const { gate, release } = deferredGate();
  await blockCaptureNoise(page);
  await setupApiMocks(page);
  await setupUserConfigMocks(page);
  await loginAsTestUser(page);
  // Fixed AS_OF/intraday are load-bearing for these frames; facets are
  // recomputed from these rows and aggregates ships only the breadth above.
  await setupMarketSnapshotMocks(page, {
    rows: snapshotRows(includeFallbackMembers),
    asOf: AS_OF,
    updateMode: "intraday",
    aggregates: { breadth: snapshotBreadth(includeFallbackMembers) },
    recomputeFacets: true,
  });
  if (mode === "loading") {
    await page.route(themeGroupsPath, async (route) => {
      await gate;
      // Teardown/navigation can abort the held request before the gate opens.
      await route
        .fulfill({ status: 200, contentType: "application/json", body: groupsBody() })
        .catch(() => {});
    });
  } else if (mode === "error") {
    await page.route(themeGroupsPath, (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "evidence fixture: upstream 500" }),
      }),
    );
  } else {
    await page.route(apiRoute("sector/groups"), (route) => {
      if (!route.request().url().includes("classify=theme")) return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: groupsBody(),
      });
    });
  }
  await page.route(apiRoute("sector/themes/drones-space"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        theme: {
          slug: "drones-space",
          name: "Drones & Space",
          category: "Theme",
          description: "Defence drones and space technology names",
          member_count: DRONE_MEMBERS.length,
        },
        constituents: DRONE_MEMBERS.map((m) => m.symbol),
        members: DRONE_MEMBERS.map((m) => {
          const unquoted = !includeFallbackMembers && FALLBACK_MISSING.has(m.symbol);
          return {
            symbol: m.symbol,
            name: m.name,
            price: unquoted ? null : 100,
            change: unquoted ? null : m.change,
            relative_volume: unquoted ? null : m.relVol,
            logoid: null,
          };
        }),
      }),
    }),
  );
  await page.goto(THEMES_PATH);
  if (mode === "ok") {
    await expect(page.getByTestId("theme-board")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("theme-board-col-header")).toBeVisible();
    await expect(page.locator('[data-testid^="theme-board-row-"]')).toHaveCount(GROUPS.length);
  }
  return release;
}

async function openDronesDetail(page: Page): Promise<void> {
  await page.getByTestId("theme-board-row-drones-space").click();
  await expect(page.getByTestId("theme-board-detail")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("theme-board-detail-name")).toHaveText("Drones & Space");
  await expect(page.getByTestId("theme-board-member-tiles")).toBeVisible();
  // At 1600 board and detail sit side by side, both visible.
  await expect(page.getByTestId("theme-board-board-region")).toBeVisible();
}

type ViewportWidth = (typeof VIEWPORTS)[number]["width"];

async function shoot(
  page: Page,
  stateId: StateId,
  width: ViewportWidth,
  settleSelector = '[data-testid="theme-board"]',
): Promise<void> {
  await waitForSettled(page, settleSelector);
  await page.screenshot({ path: `${SHOT_DIR}/${STATE_FILES[stateId][width]}` });
}

test.describe("theme board evidence", () => {
  for (const vp of VIEWPORTS) {
    test(`board-list ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupThemesPage(page, true);
      await shoot(page, "board-list", vp.width);
    });

    test(`drones-resolved ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupThemesPage(page, true);
      await openDronesDetail(page);
      await expect(page.locator('button[data-testid^="theme-board-member-"]')).toHaveCount(6);
      await expect(page.getByTestId("theme-board-no-quote")).toHaveCount(0);
      await shoot(page, "drones-resolved", vp.width);
    });

    test(`drones-fallback-empty ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupThemesPage(page, false);
      await openDronesDetail(page);
      // All six members listed; the three unquoted ones are dash tiles.
      await expect(page.locator('button[data-testid^="theme-board-member-"]')).toHaveCount(6);
      for (const symbol of FALLBACK_MISSING) {
        await expect(page.getByTestId(`theme-board-member-${symbol}`)).toContainText("—");
      }
      await expect(page.getByTestId("theme-board-no-quote")).toHaveCount(0);
      await expect(page.getByTestId("theme-board-members-empty")).toHaveCount(0);
      await shoot(page, "drones-fallback-empty", vp.width);
    });

    test(`loading ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      const release = await setupThemesPage(page, true, "loading");
      try {
        await expect(page.getByTestId("theme-board-loading")).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId("theme-board-error")).toHaveCount(0);
        await shoot(page, "loading", vp.width, '[data-testid="theme-board-loading"]');
      } finally {
        release();
      }
    });

    test(`error ${vp.width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      await page.setViewportSize(vp);
      await setupThemesPage(page, true, "error");
      await expect(page.getByTestId("theme-board-error")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("theme-board-retry")).toBeVisible();
      await expect(page.getByTestId("theme-board-loading")).toHaveCount(0);
      await shoot(page, "error", vp.width, '[data-testid="theme-board-error"]');
    });
  }
});
