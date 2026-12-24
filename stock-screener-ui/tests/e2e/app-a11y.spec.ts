/**
 * Real-browser axe audits for the honest app routes.
 *
 * Gated behind APP_A11Y=1 so normal CI stays stable; run explicitly with
 * `APP_A11Y=1 npx playwright test tests/e2e/app-a11y.spec.ts`. These are the
 * same real routes and shared mocks used by `design-evidence.spec.ts` (plus the
 * Screener evidence mock) — app pages, not Storybook substitutes.
 *
 * The audit is desktop-only (1600×1000) across all eleven routes. Options has
 * its own feature spec. All routes reuse the same mocks, navigation and
 * honesty guards, and only serious/critical violations block.
 *
 * `@axe-core/playwright` is not installed here, so this file injects the
 * already-installed `axe-core` browser bundle from node_modules, the same
 * approach as `scripts/storybook-a11y.mjs`. No new dependency is added.
 *
 * Gate policy: fail on serious/critical violations only (WCAG 2.0/2.1 A+AA
 * tags). `color-contrast` frequently lands in axe's `incomplete` bucket
 * ("needs review") on chart/gradient-heavy surfaces; that is documented and
 * allowed here. Incomplete results are never violations in their own right, so
 * they are surfaced in logs/attachments for manual triage but do not block.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import {
  loginAsTestUser,
  setupApiMocks,
  setupMarketSnapshotMocks,
  setupHomeDeskMocks,
  setupNiftyReportMocks,
  setupOptionDockMocks,
  setupOptionsMocks,
  setupPaperTradingMocks,
  setupMultiStrategyBotMocks,
  setupUserConfigMocks,
  setupSectorMocks,
  testUser,
} from "../mocks/apiResponses";
import {
  SCREENER_EVIDENCE_PATH,
  setupScreenerEvidenceMocks,
} from "../mocks/screenerEvidence";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import {
  PATTERNS_EVIDENCE_PATH,
  setupPatternEvidenceMocks,
} from "../mocks/patternEvidence";
import { apiRoute } from "../mocks/routeHelper";
import { collectConsoleErrors } from "./helpers/flowsB";
import { setupNewsMocks } from "./helpers/newsHelpers";
import { mockBacktestStrategies } from "./helpers/backtestHelpers";

const A11Y = process.env.APP_A11Y === "1";
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const DOCUMENTED_INCOMPLETE = new Set(["color-contrast"]);
const TABLE_ROWS = '[data-testid="screener-table"] tbody tr';
const VIEWPORTS = [{ width: 1600, height: 1000 }] as const;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AXE_PATH = path.resolve(HERE, "../../node_modules/axe-core/axe.min.js");

type AxeRuleResult = {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: number;
  targets: string[];
};

type AxeSummary = {
  counts: {
    passes: number;
    violations: number;
    incomplete: number;
    inapplicable: number;
  };
  violations: AxeRuleResult[];
  incomplete: AxeRuleResult[];
};

/** Inject the installed axe-core bundle and run it inside the live app page. */
async function auditPage(page: Page): Promise<AxeSummary> {
  // Read lazily: with APP_A11Y unset the spec never touches this file, so a
  // missing optional bundle cannot break the normal CI run at import time.
  const axeSource = readFileSync(AXE_PATH, "utf8");
  // The dev server sends DEV_CSP, whose script-src only allows 'self' plus the
  // two index.html bootstrap hashes - an injected inline <script> tag is
  // refused. CDP evaluation (page.evaluate) is not subject to page CSP, and a
  // preview/production server without the header accepts it just the same.
  await page.evaluate(axeSource);

  return page.evaluate(async (tags) => {
    type RuleResult = {
      id: string;
      impact: string | null;
      help: string;
      helpUrl: string;
      nodes: Array<{ target: unknown[] }>;
    };
    type Results = {
      passes: RuleResult[];
      violations: RuleResult[];
      incomplete: RuleResult[];
      inapplicable: RuleResult[];
    };
    type AxeLike = {
      run: (
        context: Document,
        options: { runOnly: { type: string; values: string[] } },
      ) => Promise<Results>;
    };

    const axe = (window as unknown as { axe?: AxeLike }).axe;
    if (!axe || typeof axe.run !== "function") {
      throw new Error("axe-core did not initialise inside the app page");
    }
    const results = await axe.run(document, {
      runOnly: { type: "tag", values: tags },
    });

    const format = (rule: RuleResult) => ({
      id: rule.id,
      impact: rule.impact ?? null,
      help: rule.help,
      helpUrl: rule.helpUrl,
      nodes: rule.nodes.length,
      targets: rule.nodes.map((node) => node.target.map(String).join(" ")),
    });

    return {
      counts: {
        passes: results.passes.length,
        violations: results.violations.length,
        incomplete: results.incomplete.length,
        inapplicable: results.inapplicable.length,
      },
      violations: results.violations.map(format),
      incomplete: results.incomplete.map(format),
    };
  }, A11Y_TAGS);
}

function formatRule(rule: AxeRuleResult): string {
  const note = DOCUMENTED_INCOMPLETE.has(rule.id) ? " [documented/allowed]" : "";
  return (
    `  - ${rule.id} [impact=${rule.impact ?? "n/a"}, nodes=${rule.nodes}]${note}\n` +
    `    ${rule.help}\n` +
    `    ${rule.helpUrl}\n` +
    `    targets: ${rule.targets.slice(0, 10).join(" | ") || "(none)"}`
  );
}

function describeSummary(route: AuditRoute, summary: AxeSummary): string {
  const lines = [
    `${route.name} (${route.path}) axe rules: ` +
      `passes=${summary.counts.passes}, violations=${summary.counts.violations}, ` +
      `incomplete=${summary.counts.incomplete}, inapplicable=${summary.counts.inapplicable}`,
    "Violations:",
    ...(summary.violations.length ? summary.violations.map(formatRule) : ["  (none)"]),
    "Incomplete (needs review, informational):",
    ...(summary.incomplete.length ? summary.incomplete.map(formatRule) : ["  (none)"]),
  ];
  return lines.join("\n");
}

type AuditRoute = {
  name: string;
  path: string;
  ready?: string;
  setup?: (page: Page) => Promise<void>;
  navigate?: (page: Page) => Promise<void>;
  verify?: (page: Page) => Promise<void>;
  waitForNetworkIdle?: boolean;
};

const consoleErrors = new WeakMap<Page, string[]>();

// Theme Board / Range52 fixture setups are local to their evidence specs
// (not exported, and importing a spec would register its tests here), so the
// loaded-route mocks are mirrored below from theme-board-evidence.spec.ts /
// range52-evidence.spec.ts. The harness above already ran setupApiMocks +
// login, so these only add the route-specific feeds. Loaded state only.

const THEME_AS_OF = "2026-12-04T09:15:00+05:30";

const THEME_GROUPS = [
  { name: "Wires & Cables", change: 3.4, stock_count: 12, advances: 9, declines: 3, slug: "wires-cables", near_high_pct: 71, near_low_pct: 4, median_pos_52w: 68 },
  { name: "Data Centres & Cloud", change: 3.0, stock_count: 8, advances: 6, declines: 2, slug: "data-centres-cloud", near_high_pct: 68, near_low_pct: 7, median_pos_52w: 63 },
  { name: "Defence", change: 2.6, stock_count: 13, advances: 10, declines: 3, slug: "defence", near_high_pct: 66, near_low_pct: 9, median_pos_52w: 61 },
  { name: "EMS / Electronics Manufacturing", change: 2.2, stock_count: 12, advances: 7, declines: 5, slug: "ems-electronics", near_high_pct: 61, near_low_pct: 12, median_pos_52w: 57 },
  { name: "Building Materials", change: null, stock_count: 17, advances: 0, declines: 0, slug: "building-materials", near_high_pct: null, near_low_pct: null, median_pos_52w: null },
  { name: "Drones & Space", change: -0.34, stock_count: 6, advances: 2, declines: 4, slug: "drones-space", near_high_pct: 48, near_low_pct: 18, median_pos_52w: 43 },
  { name: "Semiconductors", change: -2.0, stock_count: 4, advances: 1, declines: 3, slug: "semiconductors", near_high_pct: 39, near_low_pct: 22, median_pos_52w: 44 },
];

const DRONE_SYMBOLS = ["DATAPATTNS", "IDEAFORGE", "ASTRAMICRO", "MTARTECH", "PARAS", "ZENTEC"];

// Both snapshot feeds below delegate to setupMarketSnapshotMocks with
// `recomputeFacets` (F62): facets derive from the fixture rows, aggregates
// stay at the shared-fixture values (neither the theme board nor range52
// reads aggregates; both render from rows). `above_sma*` are strict
// close > sma. The helper supports asOf/updateMode (F76); both call sites
// pin them to the prior local literals (`2026-12-04T09:15:00+05:30` /
// `"intraday"`; theme via THEME_AS_OF) rather than the fixture defaults.
function themeSnapshotRows() {
  const row = (symbol: string, name: string, change: number | null, relVol: number | null, cap: number) => ({
    symbol, name, sector: "Technology", exchange: "NSE", currency: "INR", close: 100, change,
    high_52w: 140, low_52w: 70, pos_52w: 55, to_52w_high_pct: -28.6, from_52w_low_pct: 42.9,
    relative_volume: relVol, market_cap_cr: cap, cap_tier: "mid", volume: 1000, avg_volume: 1000, fno: false, etf: false,
    sma20: 98, sma50: 102, sma200: 95, above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2,
  });
  const rows = [
    row("DATAPATTNS", "Data Patterns (India) Ltd", 3.42, 2.6, 8500),
    row("IDEAFORGE", "Ideaforge Technology Ltd", 1.25, null, 5200),
    row("ASTRAMICRO", "Astra Microwave Products (India) Ltd", -0.75, null, 3100),
    row("MTARTECH", "Mtar Technologies Ltd", -1.08, 1.1, 2800),
    row("PARAS", "Paras Defence and Space Technologies Ltd", null, null, 1900),
    row("ZENTEC", "Zen Technologies Ltd", null, 1.4, 4600),
    row("RELIANCE", "Reliance Industries Ltd", 1.82, 2.8, 1994300),
    row("TCS", "Tata Consultancy Services Ltd", 0.93, 1.3, 1496000),
    row("INFY", "Infosys Ltd", 2.41, 3.9, 913200),
    row("SBIN", "State Bank of India", 0.3, 1.8, 432000),
    row("ONGC", "ONGC Ltd", 0.8, 2.1, 248000),
    row("COALINDIA", "Coal India Ltd", 0.2, 0.9, 231000),
  ];
  return rows;
}

async function setupThemeBoardMocks(page: Page): Promise<void> {
  await setupUserConfigMocks(page);
  await setupMarketSnapshotMocks(page, { rows: themeSnapshotRows(), recomputeFacets: true, asOf: THEME_AS_OF, updateMode: "intraday" });
  await page.route(apiRoute("sector/groups"), (route) => {
    if (!route.request().url().includes("classify=theme")) return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ classify: "theme", period: "1D", market: "india", last_updated: THEME_AS_OF, groups: THEME_GROUPS }),
    });
  });
  await page.route(apiRoute("sector/themes/drones-space"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        theme: { slug: "drones-space", name: "Drones & Space", category: "Theme", description: "Defence drones and space technology names", member_count: DRONE_SYMBOLS.length },
        constituents: DRONE_SYMBOLS,
        members: [
          { symbol: "DATAPATTNS", name: "Data Patterns (India) Ltd", price: 100, change: 3.42, relative_volume: 2.6, logoid: null },
          { symbol: "IDEAFORGE", name: "Ideaforge Technology Ltd", price: 100, change: 1.25, relative_volume: null, logoid: null },
          { symbol: "ASTRAMICRO", name: "Astra Microwave Products (India) Ltd", price: 100, change: -0.75, relative_volume: null, logoid: null },
          { symbol: "MTARTECH", name: "Mtar Technologies Ltd", price: 100, change: -1.08, relative_volume: 1.1, logoid: null },
          { symbol: "PARAS", name: "Paras Defence and Space Technologies Ltd", price: 100, change: null, relative_volume: null, logoid: null },
          { symbol: "ZENTEC", name: "Zen Technologies Ltd", price: 100, change: null, relative_volume: 1.4, logoid: null },
        ],
      }),
    }),
  );
}

const RANGE52_SNAPSHOT_ROWS = [
  { symbol: "RELIANCE", name: "Reliance Industries Ltd", sector: "ETF", close: 240, change: 0.5, high: 246, low: 200, pos: 88, toHigh: -2.4, fromLow: 20, cap: 5000 },
  { symbol: "TCS", name: "Tata Consultancy Services Ltd", sector: "Technology", close: 100, change: -0.2, high: 102.5, low: 80, pos: 78, toHigh: -2.49, fromLow: 25, cap: 1000 },
  { symbol: "INFY", name: "Infosys Ltd", sector: "Energy", close: 50, change: 1.0, high: 51.6, low: 40, pos: 62, toHigh: -3.13, fromLow: 25, cap: 800 },
  { symbol: "HDFCBANK", name: "HDFC Bank Ltd", sector: "ETF", close: 1000, change: 0.1, high: 1010, low: 995, pos: 33, toHigh: -1.0, fromLow: 0.5, cap: 2000 },
  { symbol: "SBIN", name: "State Bank of India", sector: "Finance", close: 200, change: 0.3, high: 210, low: 180, pos: 67, toHigh: -4.8, fromLow: 11.1, cap: 900 },
  { symbol: "ONGC", name: "ONGC Ltd", sector: "Energy", close: 260, change: 0.8, high: 270, low: 220, pos: 72, toHigh: -3.7, fromLow: 18.2, cap: 1200 },
  { symbol: "COALINDIA", name: "Coal India Ltd", sector: "Energy", close: 400, change: 0.2, high: 420, low: 350, pos: 58, toHigh: -4.8, fromLow: 14.3, cap: 3000 },
  { symbol: "TATAPOWER", name: "Tata Power Ltd", sector: "Materials", close: 150, change: 0.4, high: 180, low: 120, pos: 50, toHigh: -16.7, fromLow: 25, cap: 600 },
  { symbol: "ITC", name: "ITC Ltd", sector: "FMCG", close: 420, change: 0.8, high: 440, low: 350, pos: 78, toHigh: -4.5, fromLow: 20, cap: 4500 },
  { symbol: "TITAN", name: "Titan Company Ltd", sector: "Consumer Durables", close: 3300, change: -0.6, high: 3600, low: 2700, pos: 62, toHigh: -8.3, fromLow: 22.2, cap: 3000 },
  { symbol: "SUNPHARMA", name: "Sun Pharmaceutical Industries Ltd", sector: "Pharma", close: 1650, change: 1.4, high: 1720, low: 1300, pos: 83, toHigh: -4.1, fromLow: 26.9, cap: 2500 },
  { symbol: "POWERGRID", name: "Power Grid Corporation of India Ltd", sector: "Power", close: 290, change: 0.3, high: 305, low: 240, pos: 77, toHigh: -4.9, fromLow: 20.8, cap: 2200 },
];

// [symbol, highDays, highDate, lowDays, lowDate] — range52-evidence FULL_BULK.
const RANGE52_BULK_ENTRIES: Array<[string, number, string, number, string]> = [
  ["RELIANCE", 0, "2026-12-04", 9, "2026-11-25"],
  ["TCS", 0, "2026-12-04", 20, "2026-11-14"],
  ["INFY", 1, "2026-12-03", 5, "2026-11-29"],
  ["HDFCBANK", 7, "2026-11-27", 30, "2026-11-04"],
  ["SBIN", 14, "2026-11-20", 4, "2026-11-30"],
  ["ONGC", 45, "2026-10-20", 40, "2026-10-25"],
  ["COALINDIA", 33, "2026-11-01", 50, "2026-10-15"],
  ["TATAPOWER", 90, "2026-09-05", 60, "2026-10-05"],
  ["ITC", 3, "2026-12-01", 25, "2026-11-09"],
  ["TITAN", 12, "2026-11-22", 2, "2026-12-02"],
  ["SUNPHARMA", 6, "2026-11-28", 18, "2026-11-16"],
  ["POWERGRID", 21, "2026-11-13", 0, "2026-12-04"],
];

function range52SnapshotRows() {
  return RANGE52_SNAPSHOT_ROWS.map((s) => ({
    symbol: s.symbol, name: s.name, sector: s.sector, exchange: "NSE", currency: "INR",
    close: s.close, change: s.change, high_52w: s.high, low_52w: s.low, pos_52w: s.pos,
    to_52w_high_pct: s.toHigh, from_52w_low_pct: s.fromLow, market_cap_cr: s.cap,
    cap_tier: "large", volume: 1000, avg_volume: 1000, fno: false, etf: s.symbol.includes("ETF"),
    sma20: s.close - 2, sma50: s.close + 3, sma200: s.close - 5,
    above_sma20: true, above_sma50: false, above_sma200: true, sma_count: 2,
  }));
}

function range52BulkBody(): string {
  const rows = Object.fromEntries(
    RANGE52_BULK_ENTRIES.map(([symbol, highDays, highDate, lowDays, lowDate]) => {
      const row = RANGE52_SNAPSHOT_ROWS.find((s) => s.symbol === symbol)!;
      return [symbol, {
        high: row.high, low: row.low, close: row.close,
        days_ago: highDays, low_days_ago: lowDays, high_touches: 1, low_touches: 1,
        high_last_touch: highDate, low_last_touch: lowDate,
      }];
    }),
  );
  return JSON.stringify({ as_of: "2026-12-04", source_hash: "x", rows });
}

async function setupRange52Mocks(page: Page): Promise<void> {
  await setupUserConfigMocks(page);
  await setupMarketSnapshotMocks(page, { rows: range52SnapshotRows(), recomputeFacets: true, asOf: "2026-12-04T09:15:00+05:30", updateMode: "intraday" });
  await page.route(/levels\/bulk\/week52/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: range52BulkBody() }),
  );
}

// The three audit routes below reuse the shared API mocks and only add the
// feeds each page reads on mount. None of them depends on a live backend.

async function setupBacktestAuditMocks(page: Page): Promise<void> {
  // Table prefs (`backtest.trades`) hydrate from user-configs on mount.
  await setupUserConfigMocks(page);
  await mockBacktestStrategies(page);
  await page.route(apiRoute("holidays"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ holidays: [] }),
    }),
  );
}

const PAPER_BOT_ID = "550e8400-e29b-41d4-a716-446655440000";

async function setupPaperAuditMocks(page: Page): Promise<void> {
  await setupUserConfigMocks(page);
  await setupPaperTradingMocks(page);
  await setupMultiStrategyBotMocks(page);
  // setupMultiStrategyBotMocks covers the bot sub-resources but not the bare
  // GET /api/bots/<id> that refreshBotLiveData reads first. Anchor the regex so
  // it cannot shadow /portfolio, /positions or /scan.
  await page.route(new RegExp(`${apiRoute("bots/[a-f0-9-]+").source}$`), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: PAPER_BOT_ID,
        name: "Multi-Strategy Bot",
        is_active: true,
        is_running: false,
        pid: null,
        strategies: [],
      }),
    }),
  );
}

const LLM_STATS_FIXTURE = {
  aggregate: {
    total_runs: 2,
    total_tokens: 5400,
    total_cost_usd: 0.0123,
    avg_response_time_ms: 820,
    models_used: [{ model: "openai/gpt-5-mini", count: 2 }],
  },
  recent_runs: [
    {
      id: 1,
      url: "https://example.com/news/article-a",
      model: "openai/gpt-5-mini",
      input_tokens: 2000,
      output_tokens: 400,
      cost_usd: 0.008,
      response_time_ms: 900,
      status: "success",
      created_at: "2026-12-23T09:00:00Z",
    },
    {
      id: 2,
      url: "https://example.com/news/article-b",
      model: "openai/gpt-5-mini",
      input_tokens: 2500,
      output_tokens: 500,
      cost_usd: 0.0043,
      response_time_ms: 740,
      status: "error",
      created_at: "2026-12-23T08:30:00Z",
    },
  ],
};

async function setupAdminAuditMocks(page: Page): Promise<void> {
  // The console renders only for an admin; the shared login user is not one.
  // Registered after loginAsTestUser so this handler wins for /api/auth/me.
  await page.route(apiRoute("auth/me"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...testUser, is_admin: true }),
    }),
  );
  await page.route(apiRoute("admin/llm-stats"), (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(LLM_STATS_FIXTURE),
    }),
  );
}

const ROUTES: readonly AuditRoute[] = [
  {
    name: "report",
    path: "/report/index",
    ready: '[data-testid="nifty-report-panel"]',
    // The report keeps live streams/polls open, so networkidle never settles
    // against a real API (it timed the audit out at 30s in CI). Readiness is
    // the loaded report content below.
    waitForNetworkIdle: false,
    setup: (page) => setupNiftyReportMocks(page),
    verify: async (page) => {
      await expect(page.getByTestId("nifty-report-content")).toBeVisible();
      await expect(page.getByTestId("nifty-report-loading")).toHaveCount(0);
      await expect(page.getByTestId("nifty-report-error")).toHaveCount(0);
      await expect(page.getByTestId("report-stream-error")).toHaveCount(0);
    },
  },
  {
    name: "sector",
    path: "/sector",
    ready: '[data-testid="sector-analysis-view"]',
    // The sector desk polls every 5s, so networkidle is not a stable readiness
    // signal; the loaded overview data is.
    waitForNetworkIdle: false,
    setup: (page) => setupSectorMocks(page),
    verify: async (page) => {
      await expect(page.getByTestId("sector-context-bar")).toBeVisible();
      await expect(page.getByTestId("sector-overview-loading")).toHaveCount(0);
      await expect(page.getByTestId("sector-overview-error")).toHaveCount(0);
    },
  },
  {
    name: "options",
    path: "/options",
    // /options mounts the unified workspace: the legacy `options-view` /
    // `options-chain-panel` selectors never appear and timed out the audit.
    ready: '[data-testid="options-workspace-shell"]',
    // The dock polls its chain while mounted, so networkidle never settles;
    // the loaded chain summary below is the real readiness state.
    waitForNetworkIdle: false,
    setup: async (page) => {
      // The unified container reads the dock endpoints (/options/underlying/*,
      // /options/chain/*), not the legacy plural routes setupOptionsMocks
      // covers. Reuse the existing dock mocks, registered last so they win,
      // and keep the market closed so the loaded shell does not poll.
      await setupOptionsMocks(page);
      await setupOptionDockMocks(page, { marketState: "closed" });
    },
    verify: async (page) => {
      await expect(page.getByTestId("options-toolbar")).toBeVisible();
      await expect(page.getByTestId("options-workspace-content")).toBeVisible();
      // The chain grid's own summary only reports "<n> strikes" once the
      // chain is ready ("loading" / "no strikes" do not match).
      await expect(
        page.getByTestId("option-chain-grid-summary").first(),
      ).toContainText(/\d+ strikes/);
      await expect(page.getByTestId("workspace-chain-loading")).toHaveCount(0);
      await expect(page.getByTestId("workspace-chain-error")).toHaveCount(0);
    },
  },
  {
    name: "home",
    path: "/home",
    ready: '[data-testid="window-manager-canvas"]',
    // The desk's seeded panels poll every 5s, so networkidle is not a stable
    // readiness signal; the desk root plus the panel assertions below are.
    waitForNetworkIdle: false,
    setup: async (page) => {
      consoleErrors.set(page, collectConsoleErrors(page));
      // Same order as home-desk.spec.ts / design-evidence.spec.ts: later
      // route handlers take priority in Playwright.
      await setupNewsMocks(page);
      // user.sections is requested by the Home section-window registry; without
      // this the real API returns 401 and the audit fails on console noise.
      await setupUserConfigMocks(page);
      await setupHomeDeskMocks(page);
    },
    // Load the real /home route directly (as design-evidence.spec.ts does)
    // rather than clicking `nav-home` from "/"; the rail is behind a drawer at
    // narrow widths and the desk root/window-manager are the real readiness
    // signals. Switch to the desk view before the axe audit.
    navigate: async (page) => {
      await page.goto("/home");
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
      expect(consoleErrors.get(page)).toEqual([]);
    },
  },
  {
    name: "screener",
    path: SCREENER_EVIDENCE_PATH,
    ready: TABLE_ROWS,
    // `setupScreenerEvidenceMocks` is exported by screener-evidence.spec.ts's
    // fixture module, so the Screener route can be audited honestly too.
    setup: async (page) => {
      consoleErrors.set(page, collectConsoleErrors(page));
      await setupScreenerEvidenceMocks(page);
    },
    verify: async (page) => {
      await expect(page.locator(TABLE_ROWS).first()).toBeVisible();
      await expect(page.getByTestId("group-performance-panel")).toBeVisible();
      await expect(page.getByTestId("group-performance-error")).toHaveCount(0);
      await expect(page.getByTestId("screener-error-container")).toHaveCount(0);
      expect(
        consoleErrors.get(page)?.filter((text) => text.includes("Failed to fetch")),
      ).toEqual([]);
    },
  },
  {
    name: "patterns",
    path: PATTERNS_EVIDENCE_PATH,
    ready: '[data-testid="patterns-page"]',
    // Same order as patterns-evidence.spec.ts: later handlers win.
    waitForNetworkIdle: false,
    setup: async (page) => {
      consoleErrors.set(page, collectConsoleErrors(page));
      await setupHomePatternMocks(page);
      await setupPatternEvidenceMocks(page);
    },
    verify: async (page) => {
      const rows = page.locator('[data-testid="patterns-symbol-matrix"] [data-testid^="patterns-matrix-row-"]');
      await expect(rows.first()).toBeVisible();
      await expect(page.getByTestId("patterns-error")).toHaveCount(0);
      await expect(page.getByTestId("patterns-matrix-error")).toHaveCount(0);
      expect(
        consoleErrors.get(page)?.filter((text) => text.includes("Failed to fetch")),
      ).toEqual([]);
    },
  },
  {
    name: "theme-board",
    path: "/screener?tab=market&view=vis&vis=themes",
    ready: '[data-testid="theme-board"]',
    // Snapshot-backed board polls; readiness is the board + row assertions.
    waitForNetworkIdle: false,
    setup: setupThemeBoardMocks,
    verify: async (page) => {
      await expect(page.getByTestId("theme-board-col-header")).toBeVisible();
      await expect(page.locator('[data-testid^="theme-board-row-"]')).toHaveCount(THEME_GROUPS.length);
    },
  },
  {
    name: "range52",
    path: "/screener?tab=market&view=vis&vis=range52",
    ready: '[data-testid="range52-view"]',
    // Snapshot-backed view polls; readiness is the merged row assertions.
    waitForNetworkIdle: false,
    setup: setupRange52Mocks,
    verify: async (page) => {
      await expect(page.locator('[data-testid^="range52-row-"]').first()).toBeVisible();
      await expect(page.getByTestId("range52-histogram-panel")).toBeVisible();
    },
  },
  {
    name: "backtest",
    path: "/backtest",
    ready: '[data-testid="backtest-view"]',
    // The shell keeps streams open and the page polls progress while a run is
    // active; readiness is the loaded console below.
    waitForNetworkIdle: false,
    setup: setupBacktestAuditMocks,
    verify: async (page) => {
      // Chart is the default stage, so the empty-state card is the loaded body.
      await expect(page.getByTestId("backtest-empty-state")).toBeVisible();
      await expect(page.getByTestId("backtest-toolbar")).toBeVisible();
      await expect(page.getByTestId("run-card")).toBeVisible();
      await expect(page.getByTestId("config-band")).toBeVisible();
      await expect(page.getByTestId("symbol-multiselect")).toBeVisible();
      // Strategies mock resolved: the run card names the strategy, not the raw
      // slug and not the "No strategy" fallback.
      await expect(page.getByTestId("run-card-strategy")).toHaveText("ORB Strategy");
      await expect(page.getByTestId("backtest-error")).toHaveCount(0);
    },
  },
  {
    name: "paper",
    path: "/paper",
    ready: '[data-testid="live-view-grid"]',
    // LivePriceUpdater keeps an SSE stream open, so networkidle never settles.
    waitForNetworkIdle: false,
    setup: setupPaperAuditMocks,
    verify: async (page) => {
      await expect(page.getByTestId("paper-header")).toBeVisible();
      await expect(page.getByTestId("tab-live")).toBeVisible();
      // Bot mocks resolved: the positions table replaced its loading panel and
      // the portfolio card carries real numbers.
      await expect(page.getByTestId("positions-table-container")).toBeVisible();
      await expect(page.getByTestId("portfolio-card")).toBeVisible();
      await expect(page.getByTestId("paper-chart-empty")).toBeVisible();
      await expect(page.getByTestId("watchlist-scan-card").first()).toBeVisible();
      await expect(page.getByTestId("paper-error")).toHaveCount(0);
      await expect(page.getByTestId("paper-view-loading")).toHaveCount(0);
    },
  },
  {
    name: "admin",
    path: "/admin",
    ready: '[data-testid="admin-llm-panel"]',
    // The shell keeps its notification stream open; readiness is the panel.
    waitForNetworkIdle: false,
    setup: setupAdminAuditMocks,
    verify: async (page) => {
      await expect(page.getByTestId("admin-page")).toBeVisible();
      await expect(page.getByTestId("admin-toolbar")).toBeVisible();
      await expect(page.getByTestId("admin-llm-panel")).toBeVisible();
      await expect(page.getByTestId("runs-table")).toBeVisible();
      await expect(page.getByTestId("admin-llm-loading")).toHaveCount(0);
      await expect(page.getByTestId("admin-llm-error")).toHaveCount(0);
    },
  },
];

for (const viewport of VIEWPORTS) {
  for (const route of ROUTES) {
    test(`axe audit: ${route.name} (${route.path}) @${viewport.width}x${viewport.height}`, async ({ page }) => {
      test.skip(!A11Y, "set APP_A11Y=1 to run real-browser axe audits");

      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await setupApiMocks(page);
      await loginAsTestUser(page);
      await route.setup?.(page);

      if (route.navigate) await route.navigate(page);
      else await page.goto(route.path);

      if (route.ready) await page.waitForSelector(route.ready, { timeout: 20000 });
      if (route.waitForNetworkIdle !== false) await page.waitForLoadState("networkidle");
      await page.waitForTimeout(400);
      await route.verify?.(page);

      const summary = await auditPage(page);
      await test.info().attach(`axe-summary-${viewport.width}`, {
        body: JSON.stringify(summary, null, 2),
        contentType: "application/json",
      });

      for (const rule of summary.incomplete) {
        const note = DOCUMENTED_INCOMPLETE.has(rule.id) ? "documented/allowed" : "needs review";
        console.log(
          `[app-a11y] ${route.name}@${viewport.width}: incomplete ${rule.id} (${note}, ${rule.nodes} nodes)`,
        );
      }

      const blocking = summary.violations.filter(
        (violation) => violation.impact === "serious" || violation.impact === "critical",
      );
      expect(blocking, describeSummary(route, summary)).toEqual([]);
    });
  }
}
