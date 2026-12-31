import { expect, test, type Page } from "@playwright/test";

const USER = {
  id: 1,
  email: "qa@test.com",
  display_name: "QA Test User",
  is_admin: true,
  initial_capital: 1_000_000,
  created_at: "2026-01-01T00:00:00",
};

const TOKEN = "e2e_abnormal_radar_token";

const SCAN_ITEM = {
  symbol: "RELIANCE",
  instrument_key: "NSE_EQ|INE002A01018",
  score: 86,
  severity: "high",
  state: "confirmed",
  tags: ["circuit_lock", "queue_imbalance"],
  title: "RELIANCE locked upper circuit",
  change_pct: 19.98,
  ltp: 1488.5,
  circuit_status: "upper_lock",
  buy_share_ratio: 0.82,
  evidence: { rule_id: "circuit_lock" },
  caveats: [],
  source: "upstox_v3_quotes",
  as_of: "2026-12-30T14:45:00+05:30",
  delayed: false,
};

const SCAN_ITEM_2 = {
  ...SCAN_ITEM,
  symbol: "POWERGRID",
  instrument_key: "NSE_EQ|INE732A01036",
  score: 71,
  severity: "warning",
  tags: ["vwap_dislocation"],
  title: "POWERGRID VWAP dislocation",
  change_pct: -4.6,
  ltp: 318.4,
  circuit_status: "none",
  buy_share_ratio: 0.44,
};

const SCAN_OK = {
  status: "ok",
  as_of: "2026-12-30T14:45:00+05:30",
  session_date: "2026-12-30",
  market_state: "open",
  source: "upstox_v3_quotes",
  latency_seconds: 1.4,
  delayed: false,
  count: 2,
  items: [SCAN_ITEM, SCAN_ITEM_2],
};

const SCAN_EMPTY = { ...SCAN_OK, count: 0, items: [] };

const EVENTS_OK = {
  status: "ok",
  count: 2,
  items: [
    {
      dedupe_key: "circuit_lock:RELIANCE:2026-12-30",
      symbol: "RELIANCE",
      rule_id: "circuit_lock",
      severity: "high",
      direction: "up",
      state: "confirmed",
      title: SCAN_ITEM.title,
      body: "Upper circuit lock with buy queue imbalance",
      occurred_at: "2026-12-30T14:40:00+05:30",
    },
    {
      dedupe_key: "vwap_dislocation:POWERGRID:2026-12-30",
      symbol: "POWERGRID",
      rule_id: "vwap_dislocation",
      severity: "warning",
      direction: "down",
      state: "watching",
      title: SCAN_ITEM_2.title,
      body: "Price dislocated from VWAP",
      occurred_at: "2026-12-30T14:35:00+05:30",
    },
  ],
};

const EVENTS_EMPTY = { status: "ok", count: 0, items: [] };

const PLAYBOOK_OK = {
  status: "ok",
  symbol: "RELIANCE",
  as_of: SCAN_OK.as_of,
  session_date: "2026-12-30",
  quote: { ltp: 1488.5, change_pct: 19.98 },
  timeline: [],
  depth: {},
  derivatives: {},
  catalyst: [],
  linked_names: [],
  levels: {},
  assessment: { score: 86, severity: "high", tags: ["circuit_lock"], caveats: [] },
  source: "upstox_v3_quotes",
  delayed: false,
};

const API = /^https?:\/\/[^/]+\/api\//;

interface MockOptions {
  scan?: unknown;
  scanStatus?: number;
  events?: unknown;
  holdScan?: boolean;
}

/** Isolate the page from the live API; every abnormal-radar read is mocked. */
async function installMocks(page: Page, options: MockOptions = {}): Promise<() => void> {
  await page.addInitScript(
    ({ user, token }) => {
      localStorage.setItem("alphashri_token", token);
      localStorage.setItem("alphashri_user", JSON.stringify(user));
    },
    { user: USER, token: TOKEN },
  );

  const json = (body: unknown, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

  // The preview server serves DEV_CSP on the document while the built bundle
  // points at the Railway API origin. Strip CSP from document responses first
  // so the /api/ routes below can answer the app's cross-origin requests.
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers["content-security-policy"];
    delete headers["content-security-policy-report-only"];
    await route.fulfill({ response, headers });
  });

  await page.route(API, (route) => route.fulfill(json({})));
  await page.route(/^https?:\/\/[^/]+\/api\/auth\/me$/, (route) => route.fulfill(json(USER)));
  await page.route(/^https?:\/\/[^/]+\/api\/holidays/, (route) => route.fulfill(json({ holidays: [] })));
  await page.route(/^https?:\/\/[^/]+\/api\/notifications\/surge/, (route) =>
    route.fulfill(json({ total: 0, events: [] })),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/notifications\/unread-count/, (route) =>
    route.fulfill(json({ unread: 0, today_count: 0 })),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/abnormal\/events/, (route) =>
    route.fulfill(json(options.events ?? EVENTS_OK)),
  );
  await page.route(/^https?:\/\/[^/]+\/api\/abnormal\/playbook\//, (route) =>
    route.fulfill(json(PLAYBOOK_OK)),
  );

  let releaseScan: (() => void) | null = null;
  await page.route(/^https?:\/\/[^/]+\/api\/abnormal\/scan/, async (route) => {
    if (options.holdScan) {
      await new Promise<void>((resolve) => {
        releaseScan = resolve;
      });
    }
    await route.fulfill(
      json(options.scan ?? SCAN_OK, options.scanStatus ?? 200),
    );
  });
  return () => releaseScan?.();
}

function loadingMarker(page: Page) {
  const panel = page.getByTestId("abnormal-radar-panel");
  return panel
    .locator('[data-testid="abnormal-loading"], [data-testid="abnormal-radar-loading"]')
    .or(panel.getByText(/loading abnormal/i))
    .first();
}

function errorMarker(page: Page) {
  const panel = page.getByTestId("abnormal-radar-panel");
  return panel
    .locator('[data-testid="abnormal-error"], [data-testid="abnormal-radar-error"]')
    .or(panel.getByText(/unavailable|failed to load/i))
    .first();
}

function emptyMarker(page: Page) {
  const panel = page.getByTestId("abnormal-radar-panel");
  return panel
    .locator('[data-testid="abnormal-empty"], [data-testid="abnormal-radar-empty"]')
    .or(panel.getByText(/no abnormal|no events|no signals/i))
    .first();
}

test("abnormal radar loads and renders symbols with bearer auth", async ({ page }) => {
  await installMocks(page);
  const scanRequest = page.waitForRequest(/api\/abnormal\/scan/);
  await page.goto("/screener/abnormal");

  const request = await scanRequest;
  expect(request.headers()["authorization"]).toBe(`Bearer ${TOKEN}`);
  await expect(page.getByTestId("abnormal-radar-panel")).toBeVisible();
  await expect(page.getByTestId("abnormal-radar-table")).toBeVisible();
  await expect(page.getByTestId("abnormal-radar-table")).toContainText("RELIANCE");
  await expect(page.getByTestId("abnormal-radar-table")).toContainText("POWERGRID");
  await expect(errorMarker(page)).toHaveCount(0);
});

test("abnormal radar shows a loading state while the scan is in flight", async ({ page }) => {
  const release = await installMocks(page, { holdScan: true });
  try {
    await page.goto("/screener/abnormal");
    await expect(page.getByTestId("abnormal-radar-panel")).toBeVisible();
    await expect(loadingMarker(page)).toBeVisible();
  } finally {
    release();
  }
});

test("abnormal radar surfaces upstream errors instead of an empty scan", async ({ page }) => {
  await installMocks(page, {
    scanStatus: 503,
    scan: {
      detail: {
        code: "abnormal_upstream_unavailable",
        message: "Abnormal radar upstream market data is unavailable.",
      },
    },
  });
  await page.goto("/screener/abnormal");

  await expect(page.getByTestId("abnormal-radar-panel")).toBeVisible();
  await expect(errorMarker(page)).toBeVisible();
  await expect(page.getByTestId("abnormal-radar-table")).toHaveCount(0);
});

test("abnormal radar renders the empty state without inventing rows", async ({ page }) => {
  await installMocks(page, { scan: SCAN_EMPTY, events: EVENTS_EMPTY });
  await page.goto("/screener/abnormal");

  await expect(page.getByTestId("abnormal-radar-panel")).toBeVisible();
  await expect(emptyMarker(page)).toBeVisible();
  await expect(page.getByTestId("abnormal-radar-table")).toHaveCount(0);
});
