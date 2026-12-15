import { test, expect, type Page } from "@playwright/test";
import {
  mockOptionDockUnderlying,
  setupApiMocks,
  setupMarketSnapshotMocks,
  loginAsTestUser,
  setupHomeConfigMocks,
  setupUserConfigMocks,
  type HomeConfigMockHandle,
} from "../mocks/apiResponses";
import { setupHomeNetworkMocks, setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";

/**
 * Intraday Desk click-all (spec §13–14, Lane G). Everything is mocked at the
 * network boundary, mirroring home-desk.spec.ts: login, user/home config,
 * news, the Home desk network + pattern catalogs, then — registered last so
 * they win — a custom snapshot, the chart-patterns matrix (per `timeframes=`
 * param), notifier events, the watchlist, and the symbol-dock chart reads.
 *
 * Gate: the Intraday preset must exist on Home (Lane E). Every scenario
 * applies it via `home-preset-intraday`; if that testid is absent the preset
 * has not landed and the spec fails loudly at that assertion — do not weaken.
 *
 * Web-first assertions / expect.poll only — no fixed sleeps anywhere.
 */

type Tf = "5m" | "15m";
type MatrixMode = "ready" | "empty" | "oneTfError15" | "bothErrorThenReady" | "delayed" | "emptyDelayed";

interface DeskControl {
  mode: MatrixMode;
  matrixRequests: string[];
  /** Typed events requests only (`type=` present, i.e. the alerts panel). */
  eventRequests: string[];
  watchlistRequests: string[];
  gate: Promise<void>;
  releaseGate: () => void;
  /** Replace the gate with a fresh pending hold (delayed modes await it). */
  armGate: () => void;
  /** While true in bothErrorThenReady mode every matrix request 500s. */
  failBoth: boolean;
  /** Intraday scan POST timeframes (nifty500 5m/15m only), in arrival order. */
  scanRequests: string[];
  /** Once a scan lands, `empty` mode serves ready rows (the scan stored hits). */
  scanned: boolean;
  /** While true, scan job streams are held open at the gate. */
  holdJobStream: boolean;
  jobGate: Promise<void>;
  releaseJobGate: () => void;
  armJobGate: () => void;
}

function freshControl(): DeskControl {
  const ctl: DeskControl = {
    mode: "ready",
    matrixRequests: [],
    eventRequests: [],
    watchlistRequests: [],
    gate: Promise.resolve(),
    releaseGate: () => {},
    armGate: () => {
      ctl.gate = new Promise<void>((resolve) => {
        ctl.releaseGate = resolve;
      });
    },
    failBoth: false,
    scanRequests: [],
    scanned: false,
    holdJobStream: false,
    jobGate: Promise.resolve(),
    releaseJobGate: () => {},
    armJobGate: () => {
      ctl.jobGate = new Promise<void>((resolve) => {
        ctl.releaseJobGate = resolve;
      });
    },
  };
  // The initial gate starts pending so `delayed` holds the first load (4a);
  // armGate() re-arms a fresh hold for later refetch phases (13).
  ctl.armGate();
  return ctl;
}

/* ------------------------------------------------------------------ */
/* Matrix fixtures — shape from patternMatrix types + panel unit tests */
/* (PatternMatrixResponse {universe,timeframes,rows,data_through};     */
/* row {symbol,name,ltp,day_change_pct,timeframes{tf:{direction,       */
/* status,count,confidence,patterns,best_id}},hits[slim],best,         */
/* hit_count}; slim hit carries the fields the board criteria read).   */
/* Board ≥4/6 pool (All=6): ALPHA 6/6, BRAVO 4/6, CHARLIE 6/6,          */
/* SOLO5 4/6, ECHO15 5/6, SOLO15 4/6; WEAK5 fails criteria (patterns   */
/* only). Filters: All 6 · 5m 4 · 15m 4 · Both 2. Patterns flatten:    */
/* All 9 · 5m 5 · 15m 4. Pool union = 7 symbols.                       */
/* ------------------------------------------------------------------ */

const DATA_THROUGH = "2026-12-12T10:00:00+05:30";

function slimHit(
  id: number,
  symbol: string,
  tf: Tf,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    symbol,
    name: `${symbol} Ltd`,
    timeframe: tf,
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 85,
    start_date: "2026-12-12T09:30:00+05:30",
    end_date: "2026-12-12T10:00:00+05:30",
    start_price: 98,
    end_price: 102,
    bars_ago: 2,
    volume_confirmed: false,
    range_pos: null,
    to_52w_high: null,
    tags: [],
    trendlines: [],
    notes: "",
    ...over,
  };
}

function matrixRow(
  id: number,
  symbol: string,
  tf: Tf,
  hitOver: Record<string, unknown>,
  dayChangePct: number,
  ltp = 100,
): Record<string, unknown> {
  const hit = slimHit(id, symbol, tf, hitOver);
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp,
    day_change_pct: dayChangePct,
    timeframes: {
      [tf]: {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_id],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
  };
}

const ROWS_5M: Record<string, unknown>[] = [
  matrixRow(101, "ALPHA", "5m", { confidence: 90, bars_ago: 2, volume_confirmed: true }, 3.0, 110),
  matrixRow(102, "BRAVO", "5m", { confidence: 85, bars_ago: 1 }, 1.5, 55),
  matrixRow(103, "CHARLIE", "5m", { confidence: 80, bars_ago: 3, volume_confirmed: true }, 2.0, 220),
  matrixRow(104, "SOLO5", "5m", { confidence: 84, bars_ago: 2 }, 1.2, 75),
  matrixRow(
    105,
    "WEAK5",
    "5m",
    { confidence: 40, bars_ago: 30, direction: "bearish", pattern_id: "double_top", pattern_name: "Double Top" },
    -1.0,
    40,
  ),
];

const ROWS_15M: Record<string, unknown>[] = [
  matrixRow(201, "ALPHA", "15m", { confidence: 82, bars_ago: 2, volume_confirmed: true }, 3.0, 110),
  matrixRow(202, "CHARLIE", "15m", { confidence: 78, bars_ago: 4 }, 2.0, 220),
  matrixRow(203, "ECHO15", "15m", { confidence: 88, bars_ago: 1, volume_confirmed: true }, 2.5, 300),
  matrixRow(204, "SOLO15", "15m", { confidence: 83, bars_ago: 2 }, 0.8, 180),
];

/* Snapshot join: sectors feed the intraday tailwind. Resolved day change is
 * matrix-first, so sector medians: Energy (3.0,1.5)=2.25 · Finance
 * (2.5,0.8)=1.65 · IT (2.0,1.2,-1.0)=1.2 — desc order Energy>Finance>IT. */
function snapshotRow(symbol: string, sector: string, close: number, change: number) {
  return {
    symbol,
    name: `${symbol} Ltd`,
    sector,
    exchange: "NSE",
    close,
    change,
    relative_volume: 1.6,
    market_cap_cr: 100000,
    cap_tier: "large",
    rsi: 58,
    adx: 26,
    pos_52w: 0.7,
    fno: true,
    etf: false,
    sma20: close * 0.98,
    sma50: close * 0.95,
    sma200: close * 0.9,
    above_sma20: true,
    above_sma50: true,
    above_sma200: true,
    sma_count: 3,
  };
}

const SNAPSHOT_ROWS = [
  snapshotRow("ALPHA", "Energy", 110, 3.0),
  snapshotRow("BRAVO", "Energy", 55, 1.5),
  snapshotRow("CHARLIE", "IT", 220, 2.0),
  snapshotRow("SOLO5", "IT", 75, 1.2),
  snapshotRow("WEAK5", "IT", 40, -1.0),
  snapshotRow("ECHO15", "Finance", 300, 2.5),
  snapshotRow("SOLO15", "Finance", 180, 0.8),
];

const USA_SNAPSHOT_ROWS = [
  { ...snapshotRow("AAPL", "Technology", 190, 0.8), exchange: "NASDAQ", currency: "USD" },
  { ...snapshotRow("MSFT", "Technology", 415, -0.3), exchange: "NASDAQ", currency: "USD" },
];

/* --------------------------------------------------------------- */
/* Alerts fixtures — today-IST relative to the run clock so the    */
/* panel's IST-today filter (future events excluded) is stable.    */
/* --------------------------------------------------------------- */

function istTodayStartMs(now: Date): number {
  const IST_MS = 5.5 * 3600_000;
  const ist = new Date(now.getTime() + IST_MS);
  return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_MS;
}

function notifierEvent(id: number, over: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    uuid: null,
    event_type: "watch_price_cross",
    entity_kind: "symbol",
    entity_id: "ALPHA",
    symbol: "ALPHA",
    sector: null,
    direction: null,
    severity: "warning",
    title: "ALPHA crossed above 110",
    body: null,
    payload: {},
    payload_json: "{}",
    dedupe_key: null,
    user_id: 1,
    source_job_id: null,
    occurred_at: null,
    created_at: null,
    updated_at: null,
    read: false,
    read_at: null,
    ...over,
  };
}

const WATCHLIST_BODY = {
  items: [
    {
      id: "item-alpha",
      symbol: "ALPHA",
      market: "india",
      alerts: [
        {
          id: "rule-a1",
          kind: "price_above",
          enabled: true,
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
          params: { threshold: 110, hysteresis_pct: 0 },
        },
      ],
    },
    {
      id: "item-bravo",
      symbol: "BRAVO",
      market: "india",
      alerts: [
        {
          id: "rule-b1",
          kind: "sma_cross",
          enabled: true,
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
          params: { period: 20, timeframe: "1D", direction: "above", hysteresis_pct: 0.1 },
        },
        {
          id: "rule-b2",
          kind: "pct_move_5m",
          enabled: false,
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
          params: { threshold_pct: 2, direction: "up" },
        },
      ],
    },
  ],
  revision: "e2e-rev-1",
};

async function mockIntradayMatrix(page: Page, ctl: DeskControl) {
  await page.route(apiRoute("chart-patterns/matrix"), async (route) => {
    const url = new URL(route.request().url());
    ctl.matrixRequests.push(url.href);
    const tf = (url.searchParams.get("timeframes") ?? "").split(",")[0].trim() as Tf;
    if (ctl.mode === "delayed" || ctl.mode === "emptyDelayed") await ctl.gate;
    if (ctl.mode === "bothErrorThenReady" && ctl.failBoth) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: `${tf} matrix down` }),
      });
      return;
    }
    if (ctl.mode === "oneTfError15" && tf === "15m") {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "15m matrix down" }),
      });
      return;
    }
    const rows =
      ctl.mode === "emptyDelayed" || (ctl.mode === "empty" && !ctl.scanned)
        ? []
        : tf === "15m"
          ? ROWS_15M
          : ROWS_5M;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        universe: "nifty500",
        timeframes: [tf],
        rows,
        data_through: DATA_THROUGH,
        truncated: false,
      }),
    });
  });
}

/**
 * Intraday scan lane (registered after `setupHomePatternMocks`, so it wins):
 * records nifty500 5m/15m POSTs and flips `empty` matrix mode to ready rows,
 * as if the scan stored hits. Job streams can be held at the gate so the
 * cross-panel scanning state is observable mid-scan; on release the stream
 * fulfills like the base mock and the store's poll loop settles the job.
 * Non-intraday POSTs (catalog auto-scan) keep the base queued-job shape.
 */
async function mockIntradayScan(page: Page, ctl: DeskControl) {
  await page.route(apiRoute("chart-patterns/scan"), async (route) => {
    let body: { universe?: string; timeframe?: string } = {};
    try {
      body = JSON.parse(route.request().postData() ?? "{}") as typeof body;
    } catch {
      body = {};
    }
    const intraday = body.universe === "nifty500" && (body.timeframe === "5m" || body.timeframe === "15m");
    if (intraday) {
      ctl.scanRequests.push(body.timeframe ?? "");
      ctl.scanned = true;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        job_id: intraday ? `job-${body.timeframe}` : "e2e-job",
        status: "queued",
        queue_position: 1,
      }),
    });
  });
  await page.route(/chart-patterns\/jobs\/stream/, async (route) => {
    if (ctl.holdJobStream) await ctl.jobGate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ job_id: "e2e-job", status: "completed", hits: 0 }),
    });
  });
}

async function mockIntradayAlerts(page: Page, ctl: DeskControl) {
  const now = new Date();
  const start = istTodayStartMs(now);
  const tWatch = Math.min(now.getTime() - 10_000, Math.max(start + 60_000, now.getTime() - 90 * 60_000));
  const tSpike = Math.min(now.getTime() - 5_000, Math.max(start + 120_000, now.getTime() - 45 * 60_000));
  const iso = (ms: number) => new Date(ms).toISOString();
  const eventsByType: Record<string, Record<string, unknown>[]> = {
    watch_price_cross: [
      notifierEvent(101, {
        symbol: "ALPHA",
        entity_id: "ALPHA",
        title: "ALPHA crossed above 110",
        occurred_at: iso(tWatch),
        created_at: iso(tWatch + 5_000),
        read: false,
      }),
      notifierEvent(103, {
        symbol: "BRAVO",
        entity_id: "BRAVO",
        title: "BRAVO yesterday cross",
        occurred_at: iso(start - 3600_000),
        created_at: iso(start - 3600_000 + 5_000),
        read: false,
      }),
    ],
    watch_sma_cross: [],
    price_move_spike: [
      notifierEvent(102, {
        event_type: "price_move_spike",
        symbol: "CHARLIE",
        entity_id: "CHARLIE",
        title: "CHARLIE spike +2.0%",
        severity: "high",
        occurred_at: iso(tSpike),
        created_at: iso(tSpike + 5_000),
        read: true,
      }),
    ],
  };
  // Registered after loginAsTestUser, whose empty events handler it replaces
  // for typed panel requests; untyped (global bell) requests stay empty.
  await page.route(apiRoute("notifications/events"), async (route) => {
    const url = new URL(route.request().url());
    const type = url.searchParams.get("type");
    if (type !== null) ctl.eventRequests.push(url.href);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        events: type ? (eventsByType[type] ?? []) : [],
        unread_count: 0,
        next_cursor: null,
      }),
    });
  });
  await page.route(apiRoute("notifications/watchlist"), async (route) => {
    ctl.watchlistRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(WATCHLIST_BODY),
    });
  });
}

/**
 * USA desk scope (`window.home.usa`): Home keeps a per-market desk store, and
 * setupHomeConfigMocks only serves `window.home` — the broad user-config
 * handler 404s the USA scope, so layout saves there would error. Same
 * envelope shape, local to this page.
 */
async function mockUsaHomeConfig(page: Page) {
  const scope = "window.home.usa";
  let saved: Record<string, unknown> | null = null;
  await page.route(apiRoute(`user-configs/${scope}`), async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      let body: Record<string, unknown> = {};
      try {
        body = (JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>) ?? {};
      } catch {
        body = {};
      }
      saved = (body.config as Record<string, unknown>) ?? body;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ scope, version: 1, saved: true, updated_at: new Date().toISOString(), config: saved }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scope,
        version: 1,
        saved: saved !== null,
        updated_at: null,
        config: saved ?? { v: 1, active: "Main", layouts: [] },
      }),
    });
  });
}

/** Dock chart reads (global-spotlight pattern): candles echo the symbol. */
async function mockDockChart(page: Page) {
  const candles = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10);
    const base = 100 + i * 2;
    return { t: `${day}T15:30:00+05:30`, o: base, h: base + 5, l: base - 4, c: base + 2, v: 1000 + i };
  });
  const symbolOf = (route: { request: () => { url: () => string } }) =>
    new URL(route.request().url()).pathname.split("/").filter(Boolean).pop() ?? "";
  await page.route(apiRoute("chart-patterns/symbol/[^/]+/chart"), async (route) => {
    const url = new URL(route.request().url());
    const symbol = url.pathname.split("/").slice(-2)[0] ?? "ALPHA";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        symbol,
        timeframe: url.searchParams.get("timeframe") ?? "1D",
        candles,
        overlays: [],
        hits: [],
        indicators: null,
        sr_zones: [],
      }),
    });
  });
  await page.route(apiRoute("chart-patterns/patterns/lookup"), async (route) => {
    const raw = route.request().postData();
    let symbols: string[] = [];
    try {
      symbols = (JSON.parse(raw || "{}") as { symbols?: string[] }).symbols ?? [];
    } catch {
      symbols = [];
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        timeframe: "1D",
        session: new Date().toISOString().slice(0, 10),
        source: "stored",
        items: symbols.map((symbol) => ({ symbol, count: 0, patterns: [] })),
      }),
    });
  });
  await page.route(apiRoute("levels/[^/]+"), async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        schema_version: 1,
        symbol: url.pathname.split("/").filter(Boolean).pop() ?? "",
        timeframe: url.searchParams.get("timeframe") ?? "1D",
        as_of: new Date().toISOString().slice(0, 10),
        spot: 100,
        sources: ["session"],
        levels: [],
      }),
    });
  });
  await page.route(apiRoute("options/underlying/[^/]+"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...mockOptionDockUnderlying,
        symbol: symbolOf(route),
        fno: false,
        expiries: [],
        default_expiry: null,
      }),
    });
  });
}

/* ------------------------------- helpers ------------------------------- */

const windows = (page: Page) => page.getByTestId("window-manager-canvas").locator("[data-window-id]");
const win = (page: Page, id: string) => page.getByTestId(`window-${id}`);

async function newestWindowId(page: Page, panelId: string): Promise<string> {
  const match = async () =>
    (await windows(page).evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-window-id") ?? ""),
    )).find((id) => id.startsWith(`${panelId}-`)) ?? "";
  await expect.poll(match, { timeout: 10000 }).not.toBe("");
  return match();
}

async function windowTitles(page: Page): Promise<string[]> {
  const labels = await windows(page).evaluateAll((els) =>
    els.map((el) => el.getAttribute("aria-label") ?? ""),
  );
  return labels.sort();
}

const INTRADAY_TITLES = [
  "INTRADAY ALERTS",
  "INTRADAY PATTERNS",
  "INTRADAY SECTOR TAILWIND",
  "INTRADAY SETUP BOARD",
];

async function applyIntradayPreset(page: Page): Promise<void> {
  await page.getByTestId("home-preset-menu-trigger").click();
  // Lane E gate: fails loudly until `home-preset-intraday` exists on Home.
  await expect(page.getByTestId("home-preset-intraday")).toBeVisible();
  await page.getByTestId("home-preset-intraday").click();
  await expect(page.getByTestId("home-layout-tab-intraday")).toHaveAttribute("aria-selected", "true");
  await expect(windows(page)).toHaveCount(4);
  await expect.poll(() => windowTitles(page)).toEqual(INTRADAY_TITLES);
}

const boardRows = (page: Page) => page.locator('[data-testid^="intraday-setup-row-"]');
const boardRow = (page: Page, symbol: string) => page.getByTestId(`intraday-setup-row-${symbol}`);
const patternRows = (page: Page) => page.locator('[data-testid^="intraday-patterns-row-"]');

async function expectDockSymbol(page: Page, symbol: string): Promise<void> {
  const dock = page.getByTestId("symbol-dock");
  await expect(dock).toHaveCount(1);
  await expect(dock).toContainText(symbol);
  await expect(page.getByTestId("patterns-chart-dock")).toBeVisible();
}

async function closeDock(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("symbol-dock")).toHaveCount(0);
}

const marketSelectEl = (page: Page) =>
  page.locator('[data-testid="home-market-select"] select, select[data-testid="home-market-select"]');

/** Title-bar buttons via keyboard: a physical click is swallowed (home-desk). */
async function activateButton(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).press("Enter");
}

/* -------------------------------- spec -------------------------------- */

test.describe("Intraday Desk click-all (spec §13–14)", () => {
  let consoleErrors: string[];
  let config: HomeConfigMockHandle;
  let control: DeskControl;
  // The mocked-500 scenarios (4c/4d) make Chromium log its own
  // "Failed to load resource … 500" line; the panel error states are
  // asserted directly, and every other console error still fails.
  let allowFailedResource = false;
  // Test 14 asserts the raw scan detail reaches console.error only; that
  // expected diagnostic line is filtered here, everything else still fails.
  let allowIntradayScanConsole = false;

  test.beforeEach(async ({ page }) => {
    allowFailedResource = false;
    allowIntradayScanConsole = false;
    control = freshControl();
    consoleErrors = collectConsoleErrors(page);
    await setupApiMocks(page);
    await loginAsTestUser(page);
    await setupUserConfigMocks(page);
    await setupNewsMocks(page);
    config = await setupHomeConfigMocks(page);
    await mockUsaHomeConfig(page);
    await setupHomeNetworkMocks(page);
    await setupHomePatternMocks(page);
    // Later than the Home-network snapshot handler, so these rows win.
    await setupMarketSnapshotMocks(page, {
      rows: SNAPSHOT_ROWS,
      universeRows: { us: USA_SNAPSHOT_ROWS },
      recomputeFacets: true,
      recomputeAggregates: true,
    });
    await mockIntradayMatrix(page, control);
    await mockIntradayScan(page, control);
    await mockIntradayAlerts(page, control);
    await mockDockChart(page);
    await page.goto("/");
    await page.getByTestId("nav-home").click();
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByTestId("home-page")).toBeVisible();
    await page.getByTestId("home-view-desk").click();
    await expect(windows(page)).toHaveCount(2);
  });

  test.afterEach(() => {
    let errors = allowFailedResource
      ? consoleErrors.filter((text) => !text.includes("Failed to load resource"))
      : consoleErrors;
    if (allowIntradayScanConsole) {
      errors = errors.filter((text) => !text.includes("[intraday] scan failed"));
    }
    expect(errors).toEqual([]);
  });

  test("1. apply Intraday preset: tab created, 4 panels, geometry, settings persist across tabs", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-panel")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-panel")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-panel")).toBeVisible();
    await expect(page.getByTestId("intraday-alerts-panel")).toBeVisible();
    await expect.poll(() => config.requests().some((u) => u.includes("/api/user-configs/window.home"))).toBe(true);

    // 2x2 preset geometry: board top-left of patterns, above tailwind.
    const boardBox = await win(page, await newestWindowId(page, "screener.intradayboard")).boundingBox();
    const patternsBox = await win(page, await newestWindowId(page, "patterns.intraday")).boundingBox();
    const tailwindBox = await win(page, await newestWindowId(page, "sector.intradaytailwind")).boundingBox();
    expect(boardBox).not.toBeNull();
    expect(patternsBox).not.toBeNull();
    expect(tailwindBox).not.toBeNull();
    expect(boardBox!.x).toBeLessThan(patternsBox!.x);
    expect(boardBox!.y).toBeLessThan(tailwindBox!.y);

    // Settings: Both filter persists in the settings bag across tab switches.
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await page.getByTestId("intraday-setup-filter-both").click();
    await expect(boardRows(page)).toHaveCount(2);
    await page.getByTestId("home-layout-tab-main").click();
    await expect(windows(page)).toHaveCount(2);
    await page.getByTestId("home-layout-tab-intraday").click();
    await expect(page.getByTestId("intraday-setup-filter-both")).toHaveAttribute("aria-pressed", "true");
    await expect(boardRows(page)).toHaveCount(2);
  });

  test("2. board ready: ≥4/6 rows, criterion chips, row click → dock, Esc closes", async ({ page }) => {
    await applyIntradayPreset(page);
    const alpha = boardRow(page, "ALPHA");
    await expect(alpha).toBeVisible();
    await expect(boardRows(page)).toHaveCount(6);
    await expect(page.getByTestId("intraday-setup-count")).toHaveText("6 setups");
    await expect(page.getByTestId("intraday-setup-subtitle")).toContainText("7 symbols with hits");
    await expect(page.getByTestId("intraday-setup-subtitle")).toContainText("≥4 of 6 criteria pass");

    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-fresh")).toContainText("Fresh 2b");
    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-score")).toContainText("Score 90");
    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-bullish")).toContainText("Bullish ▲");
    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-dayBand")).toContainText("Day +3.0%");
    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-volume")).toContainText("Vol confirmed");
    await expect(alpha.getByTestId("intraday-setup-chip-ALPHA-multiTf")).toContainText("5m+15m");
    await expect(alpha.getByTestId("intraday-setup-passed-ALPHA")).toHaveText("6/6");
    await expect(alpha.getByTestId("intraday-setup-pattern-ALPHA")).toContainText("Double Bottom 5m");

    await alpha.click();
    await expectDockSymbol(page, "ALPHA");
    await closeDock(page);
  });

  test("3. board filters All/5m/15m/Both re-slice; criterion chips are spans that open the dock", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();

    await expect(page.getByTestId("intraday-setup-filter-all")).toContainText("All (6)");
    await expect(page.getByTestId("intraday-setup-filter-5m")).toContainText("5m (4)");
    await expect(page.getByTestId("intraday-setup-filter-15m")).toContainText("15m (4)");
    await expect(page.getByTestId("intraday-setup-filter-both")).toContainText("Both (2)");

    await page.getByTestId("intraday-setup-filter-both").click();
    await expect(boardRows(page)).toHaveCount(2);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(boardRow(page, "CHARLIE")).toBeVisible();
    await expect(boardRow(page, "BRAVO")).toHaveCount(0);
    await expect(page.getByTestId("intraday-setup-count")).toHaveText("2 setups");
    // Criteria never change with the view filter.
    await expect(boardRow(page, "ALPHA").getByTestId("intraday-setup-passed-ALPHA")).toHaveText("6/6");
    await expect(page.getByTestId("intraday-setup-subtitle")).toContainText("7 symbols with hits");

    // Criterion chip is a span inside the row button: clicking it opens the dock.
    const chip = boardRow(page, "CHARLIE").getByTestId("intraday-setup-chip-CHARLIE-score");
    const tag = await chip.evaluate((el) => el.tagName);
    expect(tag).toBe("SPAN");
    await chip.click();
    await expectDockSymbol(page, "CHARLIE");
    await closeDock(page);

    await page.getByTestId("intraday-setup-filter-5m").click();
    await expect(boardRows(page)).toHaveCount(4);
    await expect(boardRow(page, "BRAVO")).toBeVisible();
    await expect(boardRow(page, "ECHO15")).toHaveCount(0);

    await page.getByTestId("intraday-setup-filter-15m").click();
    await expect(boardRows(page)).toHaveCount(4);
    await expect(boardRow(page, "ECHO15")).toBeVisible();
    await expect(boardRow(page, "BRAVO")).toHaveCount(0);

    await page.getByTestId("intraday-setup-filter-all").click();
    await expect(boardRows(page)).toHaveCount(6);
    await expect(page.getByTestId("intraday-setup-filter-all")).toHaveAttribute("aria-pressed", "true");
  });

  test("4a. board states — loading while matrix delayed, chrome usable, then ready", async ({ page }) => {
    control.mode = "delayed";
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-loading")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-loading")).toBeVisible();
    const boardWindowId = await newestWindowId(page, "screener.intradayboard");
    await expect(page.getByTestId(`window-title-${boardWindowId}`)).toBeVisible();

    control.releaseGate();
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-loading")).toHaveCount(0);
  });

  test("4b. board states — empty pool copy on board/patterns/tailwind, alerts unaffected", async ({
    page,
  }) => {
    control.mode = "empty";
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-empty")).toContainText(
      "No 5m/15m pattern hits stored for NIFTY 500 yet",
    );
    await expect(page.getByTestId("intraday-setup-empty-refresh")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-scan-now")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-scan-now")).toContainText("Scan 5m & 15m now");
    await expect(page.getByTestId("intraday-patterns-empty")).toContainText(
      "No 5m/15m pattern hits stored for NIFTY 500 yet",
    );
    await expect(page.getByTestId("intraday-patterns-scan-now")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-empty")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-scan-now")).toBeVisible();
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toBeVisible();
  });

  test("4c. board states — 15m 500: board from 5m with unavailable note", async ({ page }) => {
    allowFailedResource = true;
    control.mode = "oneTfError15";
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(boardRows(page)).toHaveCount(4);
    await expect(boardRow(page, "ECHO15")).toHaveCount(0);
    await expect(page.getByTestId("intraday-setup-section-error-15m")).toContainText("15m unavailable");
    await expect(page.getByTestId("intraday-setup-subtitle")).toContainText("15m unavailable — showing 5m");
    await expect(page.getByTestId("intraday-setup-error")).toHaveCount(0);
    await expect(page.getByTestId("intraday-patterns-section-error-15m")).toBeVisible();
  });

  test("4d. board states — both TFs 500 → Retry flips routes to 200 and board recovers", async ({
    page,
  }) => {
    allowFailedResource = true;
    control.mode = "bothErrorThenReady";
    control.failBoth = true;
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-error")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-error")).toBeVisible();

    // Endpoint recovers, then Retry swaps the error for the board.
    control.failBoth = false;
    await page.getByTestId("intraday-setup-error-retry").click();
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-error")).toHaveCount(0);
  });

  test("5. tailwind: sectors sorted, header sort toggles aria-sort, row click navigates to sector screener", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-count")).toHaveText("3 sectors · 7 hit stocks");
    const rowOrder = () =>
      page
        .locator('[data-testid^="intraday-sector-tailwind-row-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid") ?? ""));
    await expect.poll(rowOrder).toEqual([
      "intraday-sector-tailwind-row-energy",
      "intraday-sector-tailwind-row-finance",
      "intraday-sector-tailwind-row-it",
    ]);

    const head = page.getByTestId("intraday-sector-tailwind-head-1D");
    const ariaSort = () => head.evaluate((el) => el.closest("[aria-sort]")?.getAttribute("aria-sort") ?? "");
    await expect.poll(ariaSort).toBe("descending");
    await head.click();
    await expect.poll(ariaSort).toBe("ascending");
    await expect.poll(rowOrder).toEqual([
      "intraday-sector-tailwind-row-it",
      "intraday-sector-tailwind-row-finance",
      "intraday-sector-tailwind-row-energy",
    ]);

    // QA D1 ruling: row click drills to the market screener seeded with
    // the clicked sector (no dock) — last, since it leaves /home.
    await page.getByTestId("intraday-sector-tailwind-row-it").click();
    await expect(page).toHaveURL(/\/screener\/market(?:\?|$)/);
    const navigated = new URL(page.url());
    expect(navigated.pathname).toBe("/screener/market");
    expect(navigated.searchParams.get("sector")).toBe("IT");
    await expect(page.getByTestId("symbol-dock")).toHaveCount(0);
  });

  test("6. patterns: TF chips re-slice with NO extra matrix fetch; row click opens dock", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-patterns-row-ALPHA-5m")).toBeVisible();
    await expect(patternRows(page)).toHaveCount(9);
    await expect(page.getByTestId("intraday-patterns-filter-all")).toContainText("All (9)");
    await expect(page.getByTestId("intraday-patterns-filter-5m")).toContainText("5m (5)");
    await expect(page.getByTestId("intraday-patterns-filter-15m")).toContainText("15m (4)");
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThanOrEqual(2);
    const fetchedBefore = control.matrixRequests.length;

    const tfChips = () =>
      page
        .locator('[data-testid^="intraday-patterns-tf-"]')
        .evaluateAll((els) => els.map((el) => (el.textContent ?? "").trim()));

    await page.getByTestId("intraday-patterns-filter-5m").click();
    await expect(patternRows(page)).toHaveCount(5);
    expect(await tfChips()).toEqual(["5m", "5m", "5m", "5m", "5m"]);

    await page.getByTestId("intraday-patterns-filter-15m").click();
    await expect(patternRows(page)).toHaveCount(4);
    expect(await tfChips()).toEqual(["15m", "15m", "15m", "15m"]);

    await page.getByTestId("intraday-patterns-filter-all").click();
    await expect(patternRows(page)).toHaveCount(9);
    expect(control.matrixRequests.length).toBe(fetchedBefore);

    await page.getByTestId("intraday-patterns-row-BRAVO-5m").click();
    await expectDockSymbol(page, "BRAVO");
  });

  test("7. alerts: today-only triggered, type chips, watching + badge, refresh", async ({ page }) => {
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toBeVisible();
    await expect(page.getByTestId("intraday-alerts-triggered-row-102")).toBeVisible();
    const alerts = page.getByTestId("intraday-alerts-panel");
    await expect(alerts).not.toContainText("yesterday");
    await expect(page.getByTestId("intraday-alerts-footer")).toContainText("2 triggered today");
    await expect(page.getByTestId("intraday-alerts-tab-triggered")).toContainText("Triggered (2)");
    await expect(page.getByTestId("intraday-alerts-tab-watching")).toContainText("Watching (2)");

    await page.getByTestId("intraday-alerts-type-spike").click();
    await expect(page.getByTestId("intraday-alerts-triggered-row-102")).toBeVisible();
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toHaveCount(0);
    await page.getByTestId("intraday-alerts-type-all").click();
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toBeVisible();

    await page.getByTestId("intraday-alerts-tab-watching").click();
    await expect(page.getByTestId("intraday-alerts-tab-watching")).toHaveAttribute("aria-pressed", "true");
    const alphaRule = page.getByTestId("intraday-alerts-watching-row-item-alpha:rule-a1");
    const bravoRule = page.getByTestId("intraday-alerts-watching-row-item-bravo:rule-b1");
    await expect(alphaRule).toBeVisible();
    await expect(bravoRule).toBeVisible();
    await expect(alphaRule.getByTestId("intraday-alerts-watching-triggered-rule-a1")).toContainText(
      "Triggered today",
    );
    await expect(bravoRule.getByTestId("intraday-alerts-watching-triggered-rule-b1")).toHaveCount(0);
    // Disabled rule is excluded from Watching.
    await expect(page.getByTestId("intraday-alerts-watching-row-item-bravo:rule-b2")).toHaveCount(0);

    const eventsBefore = control.eventRequests.length;
    const watchlistBefore = control.watchlistRequests.length;
    await page.getByTestId("intraday-alerts-refresh").click();
    await expect.poll(() => control.eventRequests.length).toBeGreaterThan(eventsBefore);
    await expect.poll(() => control.watchlistRequests.length).toBeGreaterThan(watchlistBefore);
    await expect(alphaRule).toBeVisible();
  });

  test("8. rapid TF chip spam on board (×5): last filter wins, no stale rows", async ({ page }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    for (const filter of ["5m", "15m", "both", "all", "5m"]) {
      await page.getByTestId(`intraday-setup-filter-${filter}`).click();
    }
    await expect(page.getByTestId("intraday-setup-filter-5m")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("intraday-setup-filter-all")).toHaveAttribute("aria-pressed", "false");
    await expect(boardRows(page)).toHaveCount(4);
    await expect(boardRow(page, "BRAVO")).toBeVisible();
    await expect(boardRow(page, "ECHO15")).toHaveCount(0);
    await expect(page.getByTestId("intraday-setup-count")).toHaveText("4 setups");
    await expect(page.getByTestId("symbol-dock")).toHaveCount(0);
  });

  test("9. USA: Intraday preset hidden in menu; forced panels show unavailable copy", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();

    // Home keeps a per-market desk store: switching swaps the whole desk to
    // the USA store, so the India Intraday tab is not carried over. The
    // honest USA states are therefore reached by force-adding panels.
    await marketSelectEl(page).selectOption("usa");
    await expect(page).toHaveURL(/market=usa/);
    await expect(page.getByTestId("home-layout-tab-intraday")).toHaveCount(0);
    await expect(boardRow(page, "ALPHA")).toHaveCount(0);

    await page.getByTestId("home-preset-menu-trigger").click();
    await expect(page.getByTestId("home-preset-swing")).toBeVisible();
    await expect(page.getByTestId("home-preset-intraday")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const picker = page.getByTestId("home-panel-picker").locator("select");
    await picker.selectOption("screener.intradayboard");
    await expect(page.getByTestId("intraday-setup-unavailable")).toContainText(
      "Intraday desk is available for India (NIFTY 500) only",
    );
    // Unavailable: header refresh and filter chips are disabled, not no-ops.
    await expect(page.getByTestId("intraday-setup-refresh")).toBeDisabled();
    await expect(page.getByTestId("intraday-setup-refresh")).toHaveAttribute("aria-disabled", "true");
    for (const id of ["all", "5m", "15m", "both"]) {
      await expect(page.getByTestId(`intraday-setup-filter-${id}`)).toBeDisabled();
      await expect(page.getByTestId(`intraday-setup-filter-${id}`)).toHaveAttribute("aria-disabled", "true");
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByTestId("window-fit-all").click();
    await expect(page.getByTestId("intraday-setup-unavailable")).toBeVisible();
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-p3-usa-board.png" });
    await picker.selectOption("patterns.intraday");
    await expect(page.getByTestId("intraday-patterns-unavailable")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-refresh")).toBeDisabled();
    await expect(page.getByTestId("intraday-patterns-refresh")).toHaveAttribute("aria-disabled", "true");
    for (const id of ["all", "5m", "15m"]) {
      await expect(page.getByTestId(`intraday-patterns-filter-${id}`)).toBeDisabled();
      await expect(page.getByTestId(`intraday-patterns-filter-${id}`)).toHaveAttribute("aria-disabled", "true");
    }
    await picker.selectOption("sector.intradaytailwind");
    await expect(page.getByTestId("intraday-sector-tailwind-unavailable")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-refresh")).toBeDisabled();
    await expect(page.getByTestId("intraday-sector-tailwind-refresh")).toHaveAttribute("aria-disabled", "true");
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByTestId("window-fit-all").click();
    await expect(page.getByTestId("intraday-patterns-unavailable")).toBeVisible();
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-p3-usa-unavailable.png" });
    // Alerts is market-agnostic in v1 and keeps rendering (§8.4).
    await picker.selectOption("alerts.intraday");
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toBeVisible();
  });

  test("10. dock spam: 3 rapid row clicks end pinned on the last symbol, single dock", async ({
    page,
  }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await boardRow(page, "ALPHA").click();
    await boardRow(page, "BRAVO").click();
    await boardRow(page, "CHARLIE").click();
    await expectDockSymbol(page, "CHARLIE");
    await expect(windows(page)).toHaveCount(4);
  });

  test("11. resize to 900px: panels present, no horizontal page overflow", async ({ page }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(page.getByTestId("intraday-setup-panel")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-panel")).toHaveCount(1);
    await expect(page.getByTestId("intraday-sector-tailwind-panel")).toHaveCount(1);
    await expect(page.getByTestId("intraday-alerts-panel")).toHaveCount(1);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body?.scrollWidth ?? 0,
      bodyClientWidth: document.body?.clientWidth ?? 0,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
    expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(overflow.bodyClientWidth + 1);
  });

  test("12. window chrome: close board panel, reopen from picker by title", async ({ page }) => {
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    const boardWindowId = await newestWindowId(page, "screener.intradayboard");
    await page.getByTestId("window-fit-all").click();
    await expect.poll(() => config.puts().length).toBeGreaterThan(0);

    await activateButton(page, `window-close-${boardWindowId}`);
    await expect(windows(page)).toHaveCount(3);
    await expect(page.getByTestId("intraday-setup-panel")).toHaveCount(0);

    await page.getByTestId("home-panel-picker").locator("select").selectOption("screener.intradayboard");
    await expect(windows(page)).toHaveCount(4);
    const reopenedId = await newestWindowId(page, "screener.intradayboard");
    await expect(win(page, reopenedId)).toHaveAttribute("aria-label", "INTRADAY SETUP BOARD");
    await expect(boardRow(page, "ALPHA")).toBeVisible();
  });

  test("13. refresh feedback: header + empty Refresh busy/disabled while refetch in flight; request fires", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThanOrEqual(2);

    // Phase A: header refresh in the ready state with the refetch held open.
    // The shared matrix cache replays the initial unstamped entry for clicks
    // inside its 5s grace window (no network request fires); the bounded
    // poll consumes that window and the retry clicks past it.
    const header = page.getByTestId("intraday-setup-refresh");
    await expect(header).not.toBeDisabled();
    const before = control.matrixRequests.length;
    control.armGate();
    control.mode = "delayed";
    await header.click();
    await expect(header).toBeDisabled();
    await expect(header).toHaveAttribute("aria-busy", "true");
    try {
      await expect
        .poll(() => control.matrixRequests.length, { timeout: 6000 })
        .toBeGreaterThan(before);
    } catch {
      control.releaseGate();
      await expect(header).not.toBeDisabled();
      control.armGate();
      await header.click();
      await expect(header).toBeDisabled();
      await expect(header).toHaveAttribute("aria-busy", "true");
      await expect.poll(() => control.matrixRequests.length).toBeGreaterThan(before);
    }
    // Still held open by the gate: busy state with the spinner swapped in.
    await expect(header).toBeDisabled();
    await expect(header).toHaveAttribute("aria-busy", "true");
    await expect(header.locator(".animate-spin")).toBeVisible();
    control.releaseGate();
    await expect(header).not.toBeDisabled();
    await expect(header).not.toHaveAttribute("aria-busy", "true");
    await expect(boardRow(page, "ALPHA")).toBeVisible();

    // Phase B: drive the desk to the no-hits empty state (held, then released).
    const beforeEmpty = control.matrixRequests.length;
    control.armGate();
    control.mode = "emptyDelayed";
    await header.click();
    await expect(header).toBeDisabled();
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThan(beforeEmpty);
    control.releaseGate();
    await expect(page.getByTestId("intraday-setup-empty")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-scan-now")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-scan-now")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-scan-now")).toBeVisible();

    // Empty-state Refresh with the refetch held open: button busy, request fires.
    const emptyRefresh = page.getByTestId("intraday-setup-empty-refresh");
    await expect(emptyRefresh).toBeEnabled();
    await expect(emptyRefresh).toContainText("Refresh matrix");
    const beforeEmptyRefresh = control.matrixRequests.length;
    control.armGate();
    await emptyRefresh.click();
    await expect(emptyRefresh).toBeDisabled();
    await expect(emptyRefresh).toHaveAttribute("aria-busy", "true");
    await expect(emptyRefresh).toContainText("Refreshing…");
    await expect(header).toBeDisabled();
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThan(beforeEmptyRefresh);
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-refresh-feedback.png" });
    control.releaseGate();
    await expect(emptyRefresh).not.toBeDisabled();
    await expect(emptyRefresh).toContainText("Refresh matrix");
    await expect(header).not.toBeDisabled();
  });

  test("14. scan-now 500: all 3 empty panels show generic error, no raw detail in DOM, buttons re-enable", async ({
    page,
  }) => {
    allowFailedResource = true;
    allowIntradayScanConsole = true;
    await page.setViewportSize({ width: 1600, height: 1000 });
    control.mode = "empty";
    // Registered last so the 500 wins over the Home-network queued mock.
    await page.route(apiRoute("chart-patterns/scan"), async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "scan boom intraday" }),
      });
    });
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-scan-now")).toBeVisible();

    const panels = [
      ["intraday-setup-scan-now", "intraday-setup-scan-error"],
      ["intraday-patterns-scan-now", "intraday-patterns-scan-error"],
      ["intraday-sector-tailwind-scan-now", "intraday-sector-tailwind-scan-error"],
    ] as const;
    for (const [scanNowId, scanErrorId] of panels) {
      const scanNow = page.getByTestId(scanNowId);
      await expect(scanNow).toBeVisible();
      await expect(scanNow).toBeEnabled();
      await scanNow.click();
      const scanError = page.getByTestId(scanErrorId);
      await expect(scanError).toBeVisible();
      await expect(scanError).toHaveText("Scan failed — try again.");
      await expect(scanError).toHaveAttribute("role", "alert");
      await expect(scanNow).toBeEnabled();
      await expect(scanNow).toContainText("Scan 5m & 15m now");
    }

    // Raw backend detail is console-only: nowhere in the rendered DOM.
    await expect(page.locator("body")).not.toContainText("scan boom intraday");
    await expect(page.locator("body")).not.toContainText("boom");
    expect(
      consoleErrors.some(
        (text) => text.includes("[intraday] scan failed") && text.includes("scan boom intraday"),
      ),
    ).toBe(true);
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-scan-error.png" });
  });

  test("15. scan broadcast: Patterns Scan populates all panels; sibling Scan buttons disable; header refresh fires first click", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    control.mode = "empty";
    await applyIntradayPreset(page);
    await expect(page.getByTestId("intraday-setup-empty")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-empty")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-empty")).toBeVisible();
    const matrixBeforeScan = control.matrixRequests.length;
    expect(matrixBeforeScan).toBeGreaterThanOrEqual(2);

    // Hold the first job stream open: the 5m scan is in flight, the 15m
    // trigger has not fired (sequential), and every panel's Scan button
    // is disabled by the shared scanning state.
    control.armJobGate();
    control.holdJobStream = true;
    await page.getByTestId("intraday-patterns-scan-now").click();
    await expect(page.getByTestId("intraday-patterns-scan-now")).toBeDisabled();
    await expect(page.getByTestId("intraday-patterns-scan-now")).toContainText("Scanning…");
    await expect(page.getByTestId("intraday-setup-scan-now")).toBeDisabled();
    await expect(page.getByTestId("intraday-sector-tailwind-scan-now")).toBeDisabled();
    await expect.poll(() => control.scanRequests).toEqual(["5m"]);

    // Release: both TF jobs settle, then the broadcast refresh populates
    // board, patterns and tailwind with no manual refresh anywhere.
    control.releaseJobGate();
    control.holdJobStream = false;
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await expect(page.getByTestId("intraday-patterns-row-ALPHA-5m")).toBeVisible();
    await expect(page.getByTestId("intraday-sector-tailwind-row-energy")).toBeVisible();
    await expect(page.getByTestId("intraday-setup-empty")).toHaveCount(0);
    await expect(page.getByTestId("intraday-patterns-empty")).toHaveCount(0);
    await expect.poll(() => control.scanRequests).toEqual(["5m", "15m"]);
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThan(matrixBeforeScan);
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-broadcast.png" });

    // Header refresh: first click fires a matrix request and shows busy
    // (no cache-grace dead click) while the refetch is held open.
    const header = page.getByTestId("intraday-setup-refresh");
    await expect(header).not.toBeDisabled();
    const beforeHeader = control.matrixRequests.length;
    control.armGate();
    control.mode = "delayed";
    await header.click();
    await expect(header).toBeDisabled();
    await expect(header).toHaveAttribute("aria-busy", "true");
    await expect.poll(() => control.matrixRequests.length).toBeGreaterThan(beforeHeader);
    control.releaseGate();
    await expect(header).not.toBeDisabled();
    await expect(boardRow(page, "ALPHA")).toBeVisible();
  });

  test("16. P3 polish: board filter-empty actions, alerts refresh busy, pop-out snapshot label", async ({
    page,
  }) => {
    allowFailedResource = true;
    await page.setViewportSize({ width: 1600, height: 1000 });
    // 5m-only board (15m 500s): the 15m filter slices a non-empty board to 0.
    control.mode = "oneTfError15";
    await applyIntradayPreset(page);
    await expect(boardRow(page, "ALPHA")).toBeVisible();
    await page.getByTestId("intraday-setup-filter-15m").click();
    const filterEmpty = page.getByTestId("intraday-setup-filter-empty");
    await expect(filterEmpty).toBeVisible();
    await expect(filterEmpty).toContainText("No 15m setups right now.");
    await expect(filterEmpty).toContainText("Clear the filter chip above to see all setups");
    await expect(page.getByTestId("intraday-setup-filter-empty-refresh")).toContainText("Refresh matrix");
    await expect(page.getByTestId("intraday-setup-filter-empty-refresh")).toBeEnabled();
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-p3-board-filter-empty.png" });

    // Pop-out honesty: the chrome button names the snapshot it opens.
    const boardWindowId = await newestWindowId(page, "screener.intradayboard");
    const popout = page.getByTestId(`window-popout-${boardWindowId}`);
    await expect(popout).toHaveAttribute("aria-label", "Pop out snapshot INTRADAY SETUP BOARD");
    await expect(popout).toHaveAttribute("title", "Pop out snapshot INTRADAY SETUP BOARD");

    // Alerts refresh busy probe: hold typed events at a gate, refresh stays
    // disabled + aria-busy with the spinner swapped in until release.
    await expect(page.getByTestId("intraday-alerts-triggered-row-101")).toBeVisible();
    let releaseEvents!: () => void;
    const eventsGate = new Promise<void>((resolve) => {
      releaseEvents = resolve;
    });
    await page.route(apiRoute("notifications/events"), async (route) => {
      await eventsGate;
      await route.fallback();
    });
    const alertsRefresh = page.getByTestId("intraday-alerts-refresh");
    await expect(alertsRefresh).not.toBeDisabled();
    await alertsRefresh.click();
    await expect(alertsRefresh).toBeDisabled();
    await expect(alertsRefresh).toHaveAttribute("aria-busy", "true");
    await expect(alertsRefresh.locator(".animate-spin")).toBeVisible();
    await page.screenshot({ path: ".artifacts-pr658/qa-intraday-p3-alerts-busy.png" });
    releaseEvents();
    await expect(alertsRefresh).not.toBeDisabled();
    await expect(alertsRefresh).not.toHaveAttribute("aria-busy", "true");
  });
});
