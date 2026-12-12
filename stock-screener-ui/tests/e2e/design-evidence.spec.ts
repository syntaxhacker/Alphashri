/**
 * Route-level visual evidence for the design-system review.
 *
 * Screenshots are written only when SCREENSHOT_EVIDENCE=1 so normal CI runs
 * leave the tree untouched. These are real app routes with the shared API mocks,
 * not Storybook substitutes: the review gate needs both.
 *
 * Index Report, Sector and Home are verified: their shared mocks render
 * honestly. The `/options` route is explicitly out of scope for the
 * design-system evidence wave (it has its own feature spec) — not an
 * unverified gap. The loaded `/screener` and `/patterns` frames live in their
 * own capture specs; this file adds their loading/error/empty state frames
 * (plus Report's) from the same evidence mocks those specs use.
 *
 * Every capture is viewport-true (`fullPage: false`): exactly 1600×1000.
 * Sector also captures its loading, empty, error and keyboard-focus
 * states from the same route mocks (a held `/api/sector` gate, a successful
 * zero-sector response and a 500), so the state surfaces are evidence, not
 * captions. Report, Screener and Patterns capture loading (gated feed),
 * error (exact-path 500) and empty (zero-row 200) the same way.
 */
import { test, expect, type Page, type Locator } from "@playwright/test";
import {
  loginAsTestUser,
  mockNiftyReport,
  setupApiMocks,
  setupHomeDeskMocks,
  setupMarketSnapshotMocks,
  setupNiftyTapeMocks,
  setupSectorMocks,
} from "../mocks/apiResponses";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";
import { apiRoute } from "../mocks/routeHelper";
import { EVIDENCE_SESSION_DATE } from "../mocks/sessionDates";
import { waitForSettled } from "./helpers/evidenceFast";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import { setupPatternEvidenceMocks } from "../mocks/patternEvidence";
import {
  SCREENER_EVIDENCE_PATH,
  setupScreenerEvidenceMocks,
} from "../mocks/screenerEvidence";

const EVIDENCE = process.env.SCREENSHOT_EVIDENCE === "1";

const EVIDENCE_STRIKES = [22_100, 22_200, 22_300, 22_400, 22_500];

function evidenceTape() {
  const rows = Array.from({ length: 46 }, (_, i) => {
    const minute = 15 + i;
    const t = `${String(9 + Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    const spot = 22_300 + i * 1.4;
    const chain = Object.fromEntries(
      EVIDENCE_STRIKES.map((strike, k) => {
        const distance = Math.abs(strike - spot) / 50;
        // Alternating OI builds/unwinds make the heatmap cells read as a
        // two-sided tape rather than one flat blue wash.
        const wave = Math.round(Math.sin((i + k) / 2.2) * 420);
        const ceOi = 1_600 + i * 16 + k * 90 + wave;
        const peOi = 2_100 + i * 10 + (4 - k) * 110 + distance * 40 - wave;
        return [
          String(strike),
          [Math.max(8, 180 - Math.abs(strike - spot) * 0.5), Math.max(8, 170 - Math.abs(strike - spot) * 0.45), ceOi, peOi, 400 + i * 3, 500 + i * 2],
        ];
      }),
    );
    return {
      t,
      spot,
      atm_strike: 22_400,
      max_pain: 22_400,
      flip: 22_350,
      walls: { call: 22_500, put: 22_200 },
      chain,
    };
  });
  return { date: "2026-10-12", interval_sec: 60, rows };
}

function evidenceReport() {
  return {
    ...mockNiftyReport,
    wallsNear: {
      calls: [{ strike: 22_450, oi: 4_200 }],
      puts: [{ strike: 22_350, oi: 4_800 }],
    },
    strikes: mockNiftyReport.strikes.map((strike, i) => {
      const ceChange = [220, -160, 310, -240, 140][i] ?? 0;
      const peChange = [-90, 180, -220, 260, -130][i] ?? 0;
      return {
        ...strike,
        ce: {
          ...strike.ce,
          oi: 1_800 + i * 120 + ceChange,
          prev_oi: 1_800 + i * 120,
          oi_change: ceChange,
          sentiment: ceChange >= 0 ? "Bullish" : "Bearish",
        },
        pe: {
          ...strike.pe,
          oi: 2_200 + (4 - i) * 110 + peChange,
          prev_oi: 2_200 + (4 - i) * 110,
          oi_change: peChange,
          sentiment: peChange >= 0 ? "Bullish" : "Bearish",
        },
      };
    }),
  };
}

function evidenceWalls() {
  return {
    symbol: "NIFTY",
    date: "2026-10-12",
    expiry: "2026-10-14",
    dte: 2,
    spot: 22_363.35,
    max_pain: 22_400,
    max_pain_drift: 0,
    atm: 22_400,
    net_gex: null,
    flip: 22_350,
    gex_degraded: false,
    pin_distance_pts: 36.65,
    pin_distance_pct: 0.16,
    state: "QUIET",
    expiry_day: false,
    alert_eligible: false,
    alert: null,
    reasons: [],
    call_wall: { strike: 22_500, oi: 5_000 },
    put_wall: { strike: 22_200, oi: 6_000 },
    tracked_call_erosion_30m: null,
    tracked_call_erosion_5m: null,
    tracked_put_build_30m: null,
    near: true,
    cross: false,
    calls: [{ strike: 22_500, oi: 5_000, oi_open: 4_800, new_oi: 200, new_oi_pct: 0.04, distance_pct: 0.61 }],
    puts: [{ strike: 22_200, oi: 6_000, oi_open: 6_100, new_oi: -100, new_oi_pct: -0.02, distance_pct: -0.73 }],
    events: [],
    history: [
      { t: "2026-10-12T09:59:00+05:30", spot: 22_360, max_pain: 22_400, call_oi: 4_800, put_oi: 6_100 },
      { t: "2026-10-12T10:00:00+05:30", spot: 22_363.35, max_pain: 22_400, call_oi: 5_000, put_oi: 6_000 },
    ],
    freshness: { last_t: "2026-10-12T10:00:00+05:30", age_sec: 60, stale: false, rows: 46, gaps: [] },
    window_min: 60,
    top: 3,
    read: "call wall 22,500 · put wall 22,200",
  };
}

type PaintedHost = {
  /** CSS selector for the canvas itself. */
  selector: string;
  /** The host only mounts at this viewport width and above. */
  minWidth?: number;
};

type EvidenceRoute = {
  name: string;
  path: string;
  ready?: string;
  setup?: (page: Page) => Promise<void>;
  afterGoto?: (page: Page) => Promise<void>;
  verify?: (page: Page) => Promise<void>;
  /** Runs after the painted/settled waits, immediately before the capture. */
  beforeScreenshot?: (page: Page) => Promise<void>;
  /** Releases anything the setup deliberately held open (the loading gate). */
  teardown?: (page: Page) => Promise<void>;
  waitForNetworkIdle?: boolean;
  /**
   * Chart hosts that must exist and have painted pixels before the capture.
   * ECharts and lightweight-charts load through lazy chunks, so the route root
   * can be visible while every chart is still blank; `waitForSettled` alone
   * accepts an empty or not-yet-mounted canvas as stable.
   */
  painted?: readonly PaintedHost[];
};

const PAINTED_PIXEL_FLOOR = 150;
const PAINT_TIMEOUT_MS = 45_000;

/** Non-background pixels on a canvas (same read as range52-evidence). */
function paintedPixels(element: HTMLCanvasElement): number {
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
}

async function expectChartsPainted(
  page: Page,
  hosts: readonly PaintedHost[] | undefined,
  width: number,
): Promise<void> {
  for (const host of hosts ?? []) {
    if (host.minWidth !== undefined && width < host.minWidth) continue;
    const canvas = page.locator(host.selector).first();
    await expect(canvas).toBeAttached({ timeout: PAINT_TIMEOUT_MS });
    await expect
      .poll(async () => canvas.evaluate(paintedPixels), { timeout: PAINT_TIMEOUT_MS })
      .toBeGreaterThan(PAINTED_PIXEL_FLOOR);
  }
}

/** Holds a response until released, so the loading frame needs no sleep. */
function deferredGate() {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

/** Exact-path matcher keeps the broad `/api/sector` mock out of the overrides. */
function sectorApiPath(url: URL): boolean {
  return url.pathname === "/api/sector";
}

const heldGates = new WeakMap<Page, () => void>();

async function setupSectorLoading(page: Page): Promise<void> {
  await setupSectorMocks(page);
  const { gate, release } = deferredGate();
  heldGates.set(page, release);
  await page.route(sectorApiPath, async (route) => {
    await gate;
    // Teardown/navigation can abort the held request before the gate opens.
    await route
      .fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          market: "india",
          sectors: [],
          top_stock_movers: [],
          last_updated: "2026-10-12T10:00:00+05:30",
        }),
      })
      .catch(() => {});
  });
}

async function setupSectorEmpty(page: Page): Promise<void> {
  await setupSectorMocks(page);
  await page.route(sectorApiPath, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        market: "india",
        sectors: [],
        top_stock_movers: [],
        last_updated: "2026-10-12T10:00:00+05:30",
      }),
    }),
  );
}

async function setupSectorError(page: Page): Promise<void> {
  await setupSectorMocks(page);
  await page.route(sectorApiPath, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ detail: "evidence fixture: upstream 500" }),
    }),
  );
}

/** Releases whichever feed a loading setup held open; runs after the capture. */
async function releaseHeldGate(page: Page): Promise<void> {
  heldGates.get(page)?.();
}

/** The loaded Report route's mocks, shared by its state captures below. */
async function setupReportEvidence(page: Page): Promise<void> {
  // Hold the report sockets open and silent (ui-a-plus-states precedent):
  // the mocked-auth token is rejected by the real backend's WS upgrade with
  // close 1008, which niftyStreamSolid maps to the stream-error banner and
  // pollutes every frame. Accepting (never closing, never error-framing)
  // keeps onOpen's clean state; the REST fixtures drive the canvas.
  await page.routeWebSocket(/\/ws\/nifty\//, (ws) => {
    ws.onMessage(() => {
      /* the client sends no frames these evidence captures consume */
    });
  });
  await setupNiftyTapeMocks(page);
  // The shared tape fixture has no per-strike chain, so the heatmap would
  // honestly render an empty panel. Give the evidence route a full minute
  // chain so the captured A++ composition shows the surface working.
  await page.route(apiRoute("reports/nifty/tape"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(evidenceTape()),
    }),
  );
  await page.route(apiRoute("reports/nifty/live"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(evidenceReport()),
    }),
  );
  await page.route(apiRoute("reports/options/NIFTY/walls"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(evidenceWalls()),
    }),
  );
}

/** Honest empty report: every collection empty, no field dropped. */
function emptyReport() {
  return {
    ...mockNiftyReport,
    strikes: [],
    timeline: [],
    candles: [],
    intraday: [],
    walls: { calls: [], puts: [] },
    walls_near: { calls: [], puts: [] },
    fetched_at: "2026-10-12T10:00:00+05:30",
  };
}

async function setupReportLoading(page: Page): Promise<void> {
  await setupReportEvidence(page);
  const { gate, release } = deferredGate();
  heldGates.set(page, release);
  await page.route(apiRoute("reports/nifty/live"), async (route) => {
    await gate;
    await route
      .fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(evidenceReport()),
      })
      .catch(() => {});
  });
}

async function setupReportError(page: Page): Promise<void> {
  await setupReportEvidence(page);
  await page.route(apiRoute("reports/nifty/live"), (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ detail: "evidence fixture: Nifty report feed down" }),
    }),
  );
}

async function setupReportEmpty(page: Page): Promise<void> {
  await setupReportEvidence(page);
  await page.route(apiRoute("reports/nifty/live"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(emptyReport()),
    }),
  );
  // Zero tape rows too, or the chart honestly rebuilds candles from the
  // tape fallback and the frame is not empty.
  await page.route(apiRoute("reports/nifty/tape"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ date: "2026-10-12", interval_sec: 60, rows: [] }),
    }),
  );
}

/** Exact `/api/screener` path — the broad mock would also eat dashboard/list. */
function screenerApiPath(url: URL): boolean {
  return url.pathname === "/api/screener";
}

const EMPTY_SCREENER_RESPONSE = {
  approaching: [],
  touched: [],
  last_updated: "2026-10-12T10:00:00+05:30",
  provider: "upstox",
  mode: "intraday",
  screener: "trending",
};

async function setupScreenerLoading(page: Page): Promise<void> {
  await setupScreenerEvidenceMocks(page);
  const { gate, release } = deferredGate();
  heldGates.set(page, release);
  await page.route(screenerApiPath, async (route) => {
    await gate;
    await route
      .fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(EMPTY_SCREENER_RESPONSE),
      })
      .catch(() => {});
  });
}

async function setupScreenerError(page: Page): Promise<void> {
  await setupScreenerEvidenceMocks(page);
  await page.route(screenerApiPath, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ detail: "evidence fixture: screener feed exploded" }),
    }),
  );
}

async function setupScreenerEmpty(page: Page): Promise<void> {
  await setupScreenerEvidenceMocks(page);
  await page.route(screenerApiPath, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(EMPTY_SCREENER_RESPONSE),
    }),
  );
}

const EMPTY_PATTERN_SUMMARY = {
  scanned: 0,
  patterns: 0,
  in_view: 0,
  confirmed: 0,
  bullish: 0,
  bearish: 0,
  data_through: EVIDENCE_SESSION_DATE,
  last_scan_at: `${EVIDENCE_SESSION_DATE}T10:00:00+05:30`,
};

const EMPTY_PATTERN_STREAM = [
  `event: meta\ndata: ${JSON.stringify({ total: 0, summary: EMPTY_PATTERN_SUMMARY, data_through: EMPTY_PATTERN_SUMMARY.data_through })}\n\n`,
  "event: done\ndata: {}\n\n",
].join("");

async function setupPatternsBase(page: Page): Promise<void> {
  await setupHomePatternMocks(page);
  await setupPatternEvidenceMocks(page);
}

async function setupPatternsLoading(page: Page): Promise<void> {
  await setupPatternsBase(page);
  // The skeleton is gated by the catalog bootstrap AND the results load, so
  // hold every feed the bootstrap awaits; on release each falls through to
  // the evidence mocks registered above. No timer: the gate is the wait.
  const { gate, release } = deferredGate();
  heldGates.set(page, release);
  const gated = [
    apiRoute("chart-patterns/timeframes"),
    apiRoute("chart-patterns/universes"),
    apiRoute("chart-patterns/patterns"),
    apiRoute("chart-patterns/summary"),
    apiRoute("chart-patterns/matrix"),
    apiRoute("chart-patterns/jobs"),
    apiRoute("chart-patterns/results"),
  ];
  for (const matcher of gated) {
    await page.route(matcher, async (route) => {
      await gate;
      await route.fallback().catch(() => {});
    });
  }
}

async function setupPatternsError(page: Page): Promise<void> {
  await setupPatternsBase(page);
  await page.route(apiRoute("chart-patterns/results"), (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ detail: "evidence fixture: pattern results feed exploded" }),
    }),
  );
}

async function setupPatternsEmpty(page: Page): Promise<void> {
  await setupPatternsBase(page);
  await page.route(apiRoute("chart-patterns/results"), (route) => {
    if (new URL(route.request().url()).pathname.endsWith("/stream")) {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: EMPTY_PATTERN_STREAM,
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [],
        total: 0,
        summary: EMPTY_PATTERN_SUMMARY,
        data_through: EMPTY_PATTERN_SUMMARY.data_through,
      }),
    });
  });
}

/**
 * Land real keyboard focus on a control: blur whatever holds focus, then Tab
 * until the target is the active element. The press count is a property of
 * the app shell's tab order, so it is asserted, never counted or slept out.
 */
async function focusByKeyboard(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  let focused = false;
  for (let attempt = 0; attempt < 80 && !focused; attempt++) {
    await page.keyboard.press("Tab");
    focused = await target.evaluate((el) => document.activeElement === el);
  }
  expect(focused, "Tab never reached the focus target").toBe(true);
  await expect.poll(() => target.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
  await target.scrollIntoViewIfNeeded();
}

const homeConsoleErrors = new WeakMap<Page, string[]>();

/** Same registration order as the loaded home route (home-desk.spec.ts). */
async function setupHomeEvidence(page: Page): Promise<void> {
  homeConsoleErrors.set(page, collectConsoleErrors(page));
  await setupNewsMocks(page);
  await setupHomeDeskMocks(page);
}

/** The rail is behind a drawer below 900px, so load /home directly and
 * switch it to the desk view (same step as the loaded home route). */
async function gotoHomeDesk(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId("home-page")).toBeVisible();
  await page.getByTestId("home-view-desk").click();
}

/**
 * State-route console guard: the desk polls many feeds and the loaded route
 * already owns the strict zero-console-error assertion, so state frames
 * guard only against failed fetches (the network-failure honesty check the
 * screener/patterns evidence specs use).
 */
function expectNoFailedFetches(page: Page): void {
  expect((homeConsoleErrors.get(page) ?? []).filter((text) => text.includes("Failed to fetch"))).toEqual([]);
}

const EMPTY_HOME_SNAPSHOT = {
  as_of: "2026-10-12T10:00:00+05:30",
  universe: "all_equity",
  total: 0,
  update_mode: "streaming",
  rows: [],
};

async function setupHomeLoading(page: Page): Promise<void> {
  await setupHomeEvidence(page);
  // Teardown releases this deferred gate after the capture; the helper
  // awaits `gate` before fulfilling, so the held-open loading frame and its
  // release semantics are unchanged from the prior local handler.
  const { gate, release } = deferredGate();
  heldGates.set(page, release);
  await setupMarketSnapshotMocks(page, { gate, body: EMPTY_HOME_SNAPSHOT });
}

async function setupHomeError(page: Page): Promise<void> {
  await setupHomeEvidence(page);
  // The panel renders the upstream `detail` under its fixed title, so the
  // detail is a realistic service sentence, not fixture-labelled text;
  // `body`/`status` serve it through the shared helper.
  await setupMarketSnapshotMocks(page, {
    status: 500,
    body: { detail: "Market data service unavailable" },
  });
}

async function setupHomeEmpty(page: Page): Promise<void> {
  await setupHomeEvidence(page);
  // aggregates:null keeps the base fixture's breadth/domains out of the
  // empty frame (the prior minimal payload mapped aggregates to null).
  await setupMarketSnapshotMocks(page, {
    rows: [],
    totalBeforeFilter: 0,
    sectors: [],
    capTierCounts: {},
    aggregates: null,
  });
}

const ROUTES: readonly EvidenceRoute[] = [
  {
    name: "report",
    path: "/report/index",
    ready: '[data-testid="nifty-report-content"]',
    // The candle chart is the primary surface at every width; the ΔOI heatmap
    // owns the side column at desktop widths (it replaced the old OI heatmap
    // and chain tab — see NiftyDoiHeatmap's `doi-heatmap-canvas`).
    painted: [
      { selector: '[data-testid="nifty-chart-wrap"] canvas' },
      { selector: 'canvas[data-testid="doi-heatmap-canvas"]', minWidth: 601 },
    ],
    setup: setupReportEvidence,
    verify: async (page) => {
      await expect(page.getByTestId("report-stream-error")).toHaveCount(0);
    },
  },
  {
    // Held `/api/reports/nifty/live` gate: the shell stays on its loading
    // line until teardown releases the request after the capture.
    name: "report-loading",
    path: "/report/index",
    ready: '[data-testid="nifty-report-loading"]',
    setup: setupReportLoading,
    teardown: releaseHeldGate,
    verify: async (page) => {
      await expect(page.getByTestId("nifty-report-loading")).toBeVisible();
      await expect(page.getByTestId("nifty-report-content")).toHaveCount(0);
      await expect(page.getByTestId("report-stream-error")).toHaveCount(0);
    },
  },
  {
    // Fixed-copy contract: every load failure shows the one human message
    // (`nifty-report-error`), the raw fixture detail stays in the console
    // only, and the empty/loading states below stay silent instead of
    // repeating the failure in second copy.
    name: "report-error",
    path: "/report/index",
    ready: '[data-testid="nifty-report-error"]',
    setup: setupReportError,
    verify: async (page) => {
      const banner = page.getByTestId("nifty-report-error");
      await expect(banner).toHaveCount(1);
      await expect(banner).toBeVisible();
      await expect(page.getByTestId("nifty-report-error-message")).toHaveText(
        "The report could not be loaded. Try again.",
      );
      await expect(page.getByTestId("nifty-report-error-retry")).toBeVisible();
      await expect(page.getByTestId("nifty-report-empty")).toHaveCount(0);
      await expect(page.getByTestId("nifty-report-loading")).toHaveCount(0);
      await expect(page.getByTestId("report-stream-error")).toHaveCount(0);
      const bodyText = await page.evaluate(() => document.body.textContent ?? "");
      expect(bodyText).not.toContain("evidence fixture");
      expect(bodyText).not.toContain("Nifty report feed down");
      expect(bodyText).not.toContain("websocket closed by server (1008");
    },
  },
  {
    // Zero-row live + tape: a valid empty report. The desktop rail is
    // heatmap-only since the ΔOI redesign (the chain, and with it the
    // "No strikes for this expiry" table emptyMessage, now lives in the
    // drawer/windowed desk and the phone slot), so the empty state at
    // 1600 is asserted by the ΔOI heatmap's empty panel in that rail.
    // Its title is clock-dependent (market-closed vs no-data), so only
    // the panel itself is pinned, not the copy.
    name: "report-empty",
    path: "/report/index",
    ready: '[data-testid="nifty-report-content"]',
    setup: setupReportEmpty,
    verify: async (page) => {
      await expect(page.getByTestId("nifty-report-content")).toBeVisible();
      await expect(page.getByTestId("doi-heatmap-empty")).toBeVisible();
      await expect(page.getByTestId("nifty-report-loading")).toHaveCount(0);
      await expect(page.getByTestId("report-stream-error")).toHaveCount(0);
    },
  },
  {
    name: "sector",
    path: "/sector",
    ready: '[data-testid="sector-analysis-view"]',
    // Treemap tiles are drawn asynchronously after the lazy ECharts chunk
    // resolves; the legend renders from props before the canvas has a tile.
    painted: [
      { selector: '[data-testid="sector-heatmap-canvas"] canvas' },
      { selector: '[data-testid="rotation-rrg-chart"] canvas' },
    ],
    setup: (page) => setupSectorMocks(page),
  },
  {
    // Held `/api/sector` gate: the overview stays on its loading panel until
    // teardown releases the request after the capture.
    name: "sector-loading",
    path: "/sector",
    ready: '[data-testid="sector-overview-loading"]',
    // The rotation chart below the loading panel loads independently of the
    // held overview; without this wait the 390 frame can catch its mount
    // still blank (the section mounts whether or not its canvas painted).
    painted: [{ selector: '[data-testid="rotation-rrg-chart"] canvas' }],
    setup: setupSectorLoading,
    teardown: releaseHeldGate,
    verify: async (page) => {
      await expect(page.getByTestId("sector-overview-loading")).toBeVisible();
      await expect(page.getByTestId("sector-summary-strip")).toHaveCount(0);
      await expect(page.getByTestId("sector-heatmap-panel")).toHaveCount(0);
    },
  },
  {
    // Empty result, not an error: a successful response with zero sectors
    // renders the overview's empty panel in place of the dashboard.
    name: "sector-empty",
    path: "/sector",
    ready: '[data-testid="sector-overview-empty"]',
    // The rotation section below the empty panel loads from the same mocks;
    // wait for its canvas like the focus route does, or a cold first capture
    // can land while it is still on its loading spinner.
    painted: [{ selector: '[data-testid="rotation-rrg-chart"] canvas' }],
    setup: setupSectorEmpty,
    verify: async (page) => {
      const panel = page.getByTestId("sector-overview-empty");
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("role", "status");
      await expect(page.getByTestId("sector-overview-loading")).toHaveCount(0);
      await expect(page.getByTestId("sector-overview-error")).toHaveCount(0);
      await expect(page.getByTestId("sector-summary-strip")).toHaveCount(0);
    },
  },
  {
    name: "sector-error",
    path: "/sector",
    ready: '[data-testid="sector-overview-error"]',
    // The rotation chart below the error panel loads independently of the
    // failed overview; without this wait the 390 frame can catch its mount
    // still blank (the section mounts whether or not its canvas painted).
    painted: [{ selector: '[data-testid="rotation-rrg-chart"] canvas' }],
    setup: setupSectorError,
    verify: async (page) => {
      const panel = page.getByTestId("sector-overview-error");
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
    },
  },
  {
    // Real Tab-key focus on the error panel's Retry button — the recovery
    // action a keyboard user lands on when data fails. Its @/ui focus ring
    // paints unclipped (the header toggles sit in overflow-hidden groups
    // that clip theirs to a single edge), and the ring is asserted via
    // :focus-visible so the PNG cannot claim a state that is not painted.
    name: "sector-focus",
    path: "/sector",
    ready: '[data-testid="sector-overview-error"]',
    // The rotation chart below the error panel loads from the same mocks;
    // wait for its canvas like the loaded route does, or the frame can
    // catch the section still on its loading spinner.
    painted: [{ selector: '[data-testid="rotation-rrg-chart"] canvas' }],
    setup: setupSectorError,
    verify: async (page) => {
      await expect(page.getByTestId("sector-overview-error")).toBeVisible();
    },
    beforeScreenshot: (page) =>
      focusByKeyboard(
        page,
        page.getByTestId("sector-overview-error").getByRole("button", { name: "Retry" }),
      ),
  },
  {
    name: "screener-loading",
    path: SCREENER_EVIDENCE_PATH,
    ready: '[data-testid="screener-loading"]',
    setup: setupScreenerLoading,
    teardown: releaseHeldGate,
    verify: async (page) => {
      await expect(page.getByTestId("screener-loading")).toBeVisible();
      await expect(page.getByTestId("screener-error-container")).toHaveCount(0);
    },
  },
  {
    name: "screener-error",
    path: SCREENER_EVIDENCE_PATH,
    ready: '[data-testid="screener-error-container"]',
    setup: setupScreenerError,
    verify: async (page) => {
      const panel = page.getByTestId("screener-error-container");
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
    },
  },
  {
    name: "screener-empty",
    path: SCREENER_EVIDENCE_PATH,
    ready: '[data-testid="screener-empty"]',
    setup: setupScreenerEmpty,
    verify: async (page) => {
      await expect(page.getByTestId("screener-empty")).toBeVisible();
      await expect(page.getByTestId("screener-loading")).toHaveCount(0);
      await expect(page.getByTestId("screener-error-container")).toHaveCount(0);
    },
  },
  {
    // Canonical params: the bare form rewrites search params on mount and
    // aborts the gated bootstrap fetch the skeleton depends on.
    name: "patterns-loading",
    path: "/patterns?avgvol=150&universe=nifty50&family=reversal",
    ready: '[data-testid="patterns-loading"]',
    setup: setupPatternsLoading,
    teardown: releaseHeldGate,
    verify: async (page) => {
      await expect(page.getByTestId("patterns-loading")).toBeVisible();
      await expect(page.getByTestId("patterns-error")).toHaveCount(0);
    },
  },
  {
    // A non-default family filter suppresses the auto-scan whose
    // error-clearing side effect would otherwise hide the error surface.
    name: "patterns-error",
    path: "/patterns?family=reversal",
    ready: '[data-testid="patterns-error"]',
    setup: setupPatternsError,
    verify: async (page) => {
      await expect(page.getByTestId("patterns-error")).toBeVisible();
      await expect(page.getByTestId("patterns-error-retry")).toBeVisible();
      await expect(page.getByTestId("patterns-loading")).toHaveCount(0);
    },
  },
  {
    name: "patterns-empty",
    path: "/patterns?family=reversal",
    ready: '[data-testid="patterns-empty"]',
    setup: setupPatternsEmpty,
    verify: async (page) => {
      await expect(page.getByTestId("patterns-empty")).toBeVisible();
      await expect(page.getByTestId("patterns-loading")).toHaveCount(0);
      await expect(page.getByTestId("patterns-error")).toHaveCount(0);
    },
  },
  {
    name: "home",
    path: "/home",
    ready: '[data-testid="window-manager-canvas"]',
    // The desk's seeded panels poll every 5s, so networkidle is not a stable
    // readiness signal; the desk root plus the panel assertions below are.
    waitForNetworkIdle: false,
    // The heatmap's immediate-tiles overlay paints synchronously over an
    // unpainted ECharts canvas, so panel-ready alone can capture the strip
    // overlay over a void. Wait for the treemap canvas itself to paint.
    painted: [{ selector: '[data-testid="market-map-canvas"] canvas' }],
    setup: async (page) => {
      homeConsoleErrors.set(page, collectConsoleErrors(page));
      // Same order as home-desk.spec.ts: Playwright gives later routes priority.
      await setupNewsMocks(page);
      await setupHomeDeskMocks(page);
    },
    // The rail is behind a drawer below 900px, so `nav-home` is not clickable
    // at 390. Load the real route directly, then switch it to the desk view.
    afterGoto: async (page) => {
      await expect(page).toHaveURL(/\/home$/);
      await expect(page.getByTestId("home-page")).toBeVisible();
      await page.getByTestId("home-view-desk").click();
    },
    verify: async (page) => {
      await expect(page.getByTestId("market-heatmap-panel")).toHaveCount(1);
      await expect(page.getByTestId("market-heatmap-loading")).toHaveCount(0);
      await expect(page.getByTestId("market-heatmap-error")).toHaveCount(0);
      await expect(page.getByTestId("options-chain-window")).toHaveCount(1);
      await expect(page.getByTestId("options-chain-loading")).toHaveCount(0);
      await expect(page.getByTestId("options-chain-empty")).toHaveCount(0);
      await expect(page.getByTestId("options-chain-error")).toHaveCount(0);
      expect(homeConsoleErrors.get(page)).toEqual([]);
    },
  },
  {
    // Held `/api/market/snapshot` gate: the desk's heatmap panel stays on
    // its loading skeleton until teardown releases the request.
    name: "home-loading",
    path: "/home",
    ready: '[data-testid="market-heatmap-loading"]',
    waitForNetworkIdle: false,
    setup: setupHomeLoading,
    teardown: releaseHeldGate,
    afterGoto: gotoHomeDesk,
    verify: async (page) => {
      await expect(page.getByTestId("market-heatmap-loading")).toBeVisible();
      await expect(page.getByTestId("market-heatmap-error")).toHaveCount(0);
      expectNoFailedFetches(page);
    },
  },
  {
    name: "home-error",
    path: "/home",
    ready: '[data-testid="market-heatmap-error"]',
    waitForNetworkIdle: false,
    setup: setupHomeError,
    afterGoto: gotoHomeDesk,
    verify: async (page) => {
      await expect(page.getByTestId("market-heatmap-error")).toBeVisible();
      await expect(page.getByTestId("market-heatmap-error-retry")).toBeVisible();
      await expect(page.getByTestId("market-heatmap-loading")).toHaveCount(0);
      const bodyText = await page.evaluate(() => document.body.textContent ?? "");
      expect(bodyText).not.toContain("evidence fixture");
      expectNoFailedFetches(page);
    },
  },
  {
    // Zero-content snapshot: the heatmap panel owns its empty state
    // ("No stocks in this snapshot.") while the other desk panels render
    // their mocked content — the same primary-feed scoping as sector-empty.
    name: "home-empty",
    path: "/home",
    ready: '[data-testid="market-heatmap-empty"]',
    waitForNetworkIdle: false,
    setup: setupHomeEmpty,
    afterGoto: gotoHomeDesk,
    verify: async (page) => {
      await expect(page.getByTestId("market-heatmap-empty")).toBeVisible();
      await expect(page.getByTestId("market-heatmap-loading")).toHaveCount(0);
      await expect(page.getByTestId("market-heatmap-error")).toHaveCount(0);
      expectNoFailedFetches(page);
    },
  },
];

for (const [width, height] of [[1600, 1000]] as const) {
  for (const route of ROUTES) {
    test(`captures ${route.name} at ${width}`, async ({ page }) => {
      test.skip(!EVIDENCE, "set SCREENSHOT_EVIDENCE=1 to write evidence captures");
      // A cold dev server transforms the lazy chart chunks on first request,
      // which can outlast the config's 60s cap while the paint poll waits.
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height });
      await setupApiMocks(page);
      await loginAsTestUser(page);
      await route.setup?.(page);
      await page.goto(route.path);
      await route.afterGoto?.(page);
      if (route.ready) await page.waitForSelector(route.ready, { timeout: 20000 });
      await expectChartsPainted(page, route.painted, width);
      await waitForSettled(page, route.ready ?? "body");
      await route.verify?.(page);
      await route.beforeScreenshot?.(page);
      // Viewport-true only: `fullPage` expands to the overflowing content
      // (2000px wide, full scroll height), which hides exactly the overflow
      // the 1600×1000 evidence contract exists to catch.
      await page.screenshot({
        path: `docs/screenshots/app/${route.name}-${width}.png`,
        fullPage: false,
      });
      await route.teardown?.(page);
    });
  }
}
