/**
 * Screener Watchlist tab (`/screener/watchlist`): tab-click load, loading,
 * empty, India/USA selector, add-IN/add-US PUT, error→retry, and per-kind
 * alert-dialog open (V796 SPEC_PLAN §5 port-time spec).
 *
 * Every `/api/notifications/watchlist` call is route-mocked locally: the
 * running backend predates the watchlist routes, so unmocked requests 404.
 * Registered after `loginAsTestUser` with the exact route — a broad
 * `notifications/**` handler would shadow the bell's surge mock. GET
 * responses omit `ETag` on purpose: the client caches by validator, and a
 * mock-issued ETag can answer a later GET with a stale 304.
 */
import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, loginAsTestUser } from "../mocks/apiResponses";
import { setupMarketSnapshotMocks } from "../mocks/marketSnapshotMock";
import { apiRoute, json } from "../mocks/routeHelper";

interface MockRule {
  id: string;
  kind: string;
  enabled: boolean;
  cooldown_sec: number | null;
  severity_floor: string | null;
  telegram: boolean;
  params: Record<string, unknown>;
}

interface MockWatchItem {
  id: string;
  symbol: string;
  market: "india" | "usa";
  alerts: MockRule[];
}

interface WatchlistPutItem {
  id?: string;
  symbol?: string;
  market?: string;
  alerts?: unknown[];
  [key: string]: unknown;
}

interface WatchlistPutBody {
  items: WatchlistPutItem[];
  base_revision?: string;
}

const revisionRev1 = "rev-1";

function rule(id: string, kind: string, params: Record<string, unknown>): MockRule {
  return {
    id,
    kind,
    enabled: true,
    cooldown_sec: null,
    severity_floor: null,
    telegram: false,
    params,
  };
}

const SEEDED_ITEMS: MockWatchItem[] = [
  {
    id: "w-in-1",
    symbol: "RELIANCE",
    market: "india",
    alerts: [rule("r-price", "price_above", { threshold: 3000 })],
  },
  { id: "w-us-1", symbol: "AAPL", market: "usa", alerts: [] },
];

/** Wire-shaped snapshot rows for the panel's quote join (fields per marketScreener.ts normalize). */
const INDIA_ROWS = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy",
    exchange: "NSE",
    close: 1412.5,
    change: 1.2,
    relative_volume: 1.8,
    market_cap_cr: 1900000,
    cap_tier: "large",
    rsi: 62,
    adx: 28,
    sma20: 1380,
    sma50: 1450,
    sma200: 1320,
    high_52w: 1481.1,
    low_52w: 1100,
    pos_52w: 0.82,
    volume: 8500000,
    fno: true,
    etf: false,
    currency: "INR",
  },
  {
    symbol: "INFY",
    name: "Infosys",
    sector: "IT",
    exchange: "NSE",
    close: 1520,
    change: 0.6,
    relative_volume: 1.1,
    market_cap_cr: 630000,
    cap_tier: "large",
    rsi: 54,
    adx: 21,
    sma20: 1500,
    sma50: 1480,
    sma200: 1440,
    high_52w: 1620,
    low_52w: 1350,
    pos_52w: 0.63,
    volume: 4200000,
    fno: true,
    etf: false,
    currency: "INR",
  },
];

const USA_ROWS = [
  {
    symbol: "AAPL",
    name: "Apple Inc",
    sector: "Technology",
    exchange: "NASDAQ",
    close: 189.5,
    change: 0.8,
    relative_volume: 1.4,
    market_cap_cr: null,
    marketCapUsdB: 2950,
    cap_tier: "large",
    rsi: 61,
    adx: 26,
    sma20: 185,
    sma50: 180,
    sma200: 175,
    high_52w: 220,
    low_52w: 165,
    pos_52w: 0.45,
    volume: 51000000,
    fno: false,
    etf: false,
    currency: "USD",
  },
  {
    symbol: "MSFT",
    name: "Microsoft Corp",
    sector: "Technology",
    exchange: "NASDAQ",
    close: 415.2,
    change: -0.3,
    relative_volume: 1.0,
    market_cap_cr: null,
    marketCapUsdB: 3080,
    cap_tier: "large",
    rsi: 57,
    adx: 24,
    sma20: 420,
    sma50: 410,
    sma200: 400,
    high_52w: 430,
    low_52w: 340,
    pos_52w: 0.83,
    volume: 21000000,
    fno: false,
    etf: false,
    currency: "USD",
  },
];

/** Local catalog for the India picker; results mirror the `q`/`limit` params. */
const SYMBOL_CATALOG = [
  { symbol: "RELIANCE", name: "Reliance Industries" },
  { symbol: "INFY", name: "Infosys" },
  { symbol: "TCS", name: "Tata Consultancy Services" },
  { symbol: "HDFCBANK", name: "HDFC Bank" },
];

interface WatchlistMockHandle {
  puts: WatchlistPutBody[];
  state: { failGet: boolean };
  releaseGate: () => void;
}

interface WatchlistMockOptions {
  items?: MockWatchItem[];
  revision?: string | null;
  gated?: boolean;
  failGet?: boolean;
}

async function mockWatchlistApi(
  page: Page,
  opts: WatchlistMockOptions = {},
): Promise<WatchlistMockHandle> {
  const handle: WatchlistMockHandle = {
    puts: [],
    state: { failGet: opts.failGet ?? false },
    releaseGate: () => {},
  };
  // Stateful mirror: GETs serve the latest PUT echo, so a post-save refetch
  // (or an error retry) returns the list the test actually saved.
  let currentItems: MockWatchItem[] = (opts.items ?? SEEDED_ITEMS).map((item) => ({
    ...item,
    alerts: item.alerts.map((r) => ({ ...r, params: { ...r.params } })),
  }));
  let currentRevision: string | null =
    opts.revision ?? (currentItems.length > 0 ? revisionRev1 : null);
  const gate = opts.gated
    ? new Promise<void>((resolve) => {
        handle.releaseGate = resolve;
      })
    : null;

  await page.route(apiRoute("notifications/watchlist"), async (route) => {
    const request = route.request();
    if (request.method() === "PUT") {
      const body = request.postDataJSON() as WatchlistPutBody;
      handle.puts.push(body);
      currentItems = body.items as MockWatchItem[];
      currentRevision = "rev-2";
      // Echo the canonical request items (notifier-evidence PUT-mirror
      // precedent) — a fixed sample would roll back the store's optimistic row.
      return route.fulfill(
        json({ items: body.items, revision: "rev-2", base_revision: "rev-2" }),
      );
    }
    if (gate) await gate;
    if (handle.state.failGet) {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ detail: "watchlist service down" }),
      });
    }
    // No ETag header: the client only caches validators we send.
    return route.fulfill(
      json({ items: currentItems, revision: currentRevision, base_revision: currentRevision }),
    );
  });

  await page.route(apiRoute("symbols/search"), async (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? "10") || 10;
    const needle = q.trim().toUpperCase();
    const results = SYMBOL_CATALOG.filter(
      (entry) =>
        entry.symbol.toUpperCase().includes(needle) ||
        entry.name.toUpperCase().includes(needle),
    ).slice(0, limit);
    return route.fulfill(json({ results, query: q, total: results.length }));
  });

  return handle;
}

async function setupWatchlistPage(
  page: Page,
  opts: WatchlistMockOptions = {},
): Promise<WatchlistMockHandle> {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  const handle = await mockWatchlistApi(page, opts);
  await setupMarketSnapshotMocks(page, {
    universeRows: { all_equity: INDIA_ROWS, us: USA_ROWS },
    recomputeFacets: true,
  });
  return handle;
}

async function openWatchlistViaTab(page: Page) {
  await page.goto("/screener");
  await expect(page.getByTestId("tab-watchlist")).toBeVisible();
  await page.getByTestId("tab-watchlist").click();
  await expect(page).toHaveURL(/\/screener\/watchlist/);
  await expect(page.getByTestId("watchlist-tab-panel")).toBeVisible();
  await expect(page.getByTestId("watchlist-panel")).toBeVisible();
}

async function switchAddMarket(page: Page, value: "india" | "usa") {
  const segment = page
    .getByTestId("watchlist-add-market")
    .locator(`button[data-value="${value}"]`);
  await segment.click();
  await expect(segment).toHaveAttribute("aria-pressed", "true");
}

const DIALOG_KINDS: Array<{ ruleId: string; dialogKind: string }> = [
  { ruleId: "r-price-above", dialogKind: "price_above" },
  { ruleId: "r-price-below", dialogKind: "price_below" },
  { ruleId: "r-price-crosses", dialogKind: "price_crosses" },
  { ruleId: "r-pct-5m", dialogKind: "pct_move_5m" },
  { ruleId: "r-pct-day", dialogKind: "pct_move_day" },
  { ruleId: "r-sma", dialogKind: "sma20_daily_cross" },
];

function dialogSeedItems(): MockWatchItem[] {
  return [
    {
      id: "w-in-1",
      symbol: "RELIANCE",
      market: "india",
      // Every rule is dialog-representable (WatchlistPanel constraints):
      // price threshold only, pct explicit any-direction, SMA20/1D/0.1.
      alerts: [
        rule("r-price-above", "price_above", { threshold: 1600 }),
        rule("r-price-below", "price_below", { threshold: 1300 }),
        rule("r-price-crosses", "price_crosses", { threshold: 1450 }),
        rule("r-pct-5m", "pct_move_5m", { threshold_pct: 3, direction: "any" }),
        rule("r-pct-day", "pct_move_day", { threshold_pct: 5, direction: "any" }),
        rule("r-sma", "sma_cross", {
          period: 20,
          timeframe: "1D",
          direction: "above",
          hysteresis_pct: 0.1,
        }),
      ],
    },
    { id: "w-us-1", symbol: "AAPL", market: "usa", alerts: [] },
  ];
}

test.describe("Screener Watchlist tab", () => {
  test("@smoke watchlist tab loads seeded rows via tab click", async ({ page }) => {
    await setupWatchlistPage(page);
    await page.goto("/screener");
    await expect(page.getByTestId("tab-watchlist")).toBeVisible();
    await page.getByTestId("tab-watchlist").click();
    await expect(page).toHaveURL(/\/screener\/watchlist/);
    await expect(page.getByTestId("watchlist-tab-panel")).toBeVisible();
    await expect(page.getByTestId("watchlist-panel")).toBeVisible();
    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeVisible();
    await expect(page.getByTestId("watchlist-symbol-RELIANCE")).toHaveText("RELIANCE");
    await expect(page.getByTestId("watchlist-market-RELIANCE")).toHaveText("INDIA");
    await expect(page.getByTestId("watchlist-market-AAPL")).toHaveText("USA");
    await expect(page.getByTestId("watchlist-row-AAPL")).toBeVisible();
    await expect(page.getByTestId("watchlist-count")).toHaveText("2 of 100 symbols");
    // Quote join against the mocked snapshots (not dash cells).
    await expect(page.getByTestId("watchlist-price-RELIANCE")).toContainText("1,412.50");
    await expect(page.getByTestId("watchlist-price-AAPL")).toContainText("189.50");
  });

  test("watchlist shows loading gate until GET resolves", async ({ page }) => {
    const handle = await setupWatchlistPage(page, { gated: true });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-loading")).toBeVisible();
    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeHidden();
    handle.releaseGate();
    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeVisible();
    await expect(page.getByTestId("watchlist-loading")).toBeHidden();
  });

  test("watchlist shows empty state for a first-use list", async ({ page }) => {
    await setupWatchlistPage(page, { items: [], revision: null });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-empty")).toBeVisible();
    await expect(page.getByTestId("watchlist-empty")).toContainText("No symbols yet");
    await expect(page.getByTestId("watchlist-count")).toHaveText("0 of 100 symbols");
    await expect(page.getByTestId("watchlist-error")).toBeHidden();
  });

  test("watchlist market selector switches India/USA and clears the draft", async ({ page }) => {
    await setupWatchlistPage(page);
    await openWatchlistViaTab(page);
    await expect(
      page.getByTestId("watchlist-add-market").locator('button[data-value="india"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("watchlist-add-symbol-wrap")).toBeVisible();

    await switchAddMarket(page, "usa");
    await expect(page.getByTestId("watchlist-add-symbol-wrap")).toBeHidden();
    await expect(page.getByTestId("watchlist-add-symbol")).toBeVisible();
    await page.getByTestId("watchlist-add-symbol").fill("AAP");

    await switchAddMarket(page, "india");
    await expect(page.getByTestId("watchlist-add-symbol-wrap")).toBeVisible();
    await expect(page.getByTestId("watchlist-add-symbol")).toHaveValue("");

    await switchAddMarket(page, "usa");
    await expect(page.getByTestId("watchlist-add-symbol")).toHaveValue("");
  });

  test("adding an India symbol PUTs the mirrored list with base_revision", async ({ page }) => {
    const handle = await setupWatchlistPage(page, {
      items: [{ id: "w-us-1", symbol: "AAPL", market: "usa", alerts: [] }],
      revision: revisionRev1,
    });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-count")).toHaveText("1 of 100 symbols");
    const indiaInput = page.getByTestId("watchlist-add-symbol");
    await indiaInput.fill("REL");
    const option = page.getByTestId("watchlist-add-symbol-option-RELIANCE");
    await expect(option).toBeVisible();
    await option.click();
    await expect(page.getByTestId("watchlist-add-button")).toBeEnabled();

    const putResponse = page.waitForResponse(
      (r) => r.url().includes("/notifications/watchlist") && r.request().method() === "PUT",
    );
    await page.getByTestId("watchlist-add-button").click();
    await putResponse;

    expect(handle.puts).toHaveLength(1);
    const body = handle.puts[0]!;
    expect(body.base_revision).toBe(revisionRev1);
    expect(body.items).toHaveLength(2);
    const added = body.items.find((item) => item.symbol === "RELIANCE");
    expect(added?.symbol).toBe("RELIANCE");
    expect(added?.market).toBe("india");
    expect(body.items.some((item) => item.symbol === "AAPL")).toBe(true);

    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeVisible();
    await expect(page.getByTestId("watchlist-market-RELIANCE")).toHaveText("INDIA");
    await expect(page.getByTestId("watchlist-count")).toHaveText("2 of 100 symbols");
    await expect(indiaInput).toHaveValue("");
  });

  test("adding a USA symbol PUTs market usa", async ({ page }) => {
    const handle = await setupWatchlistPage(page, {
      items: [{ id: "w-in-1", symbol: "RELIANCE", market: "india", alerts: [] }],
      revision: revisionRev1,
    });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-count")).toHaveText("1 of 100 symbols");
    await switchAddMarket(page, "usa");
    const usaInput = page.getByTestId("watchlist-add-symbol");
    await usaInput.fill("AAP");
    const option = page.getByTestId("watchlist-add-symbol-option-AAPL");
    await expect(option).toBeVisible();
    await option.click();
    await expect(page.getByTestId("watchlist-add-button")).toBeEnabled();

    const putResponse = page.waitForResponse(
      (r) => r.url().includes("/notifications/watchlist") && r.request().method() === "PUT",
    );
    await page.getByTestId("watchlist-add-button").click();
    await putResponse;

    expect(handle.puts).toHaveLength(1);
    const body = handle.puts[0]!;
    expect(body.base_revision).toBe(revisionRev1);
    expect(body.items).toHaveLength(2);
    const added = body.items.find((item) => item.symbol === "AAPL");
    expect(added?.symbol).toBe("AAPL");
    expect(added?.market).toBe("usa");
    expect(body.items.some((item) => item.symbol === "RELIANCE")).toBe(true);

    await expect(page.getByTestId("watchlist-row-AAPL")).toBeVisible();
    await expect(page.getByTestId("watchlist-market-AAPL")).toHaveText("USA");
    await expect(page.getByTestId("watchlist-count")).toHaveText("2 of 100 symbols");
    await expect(usaInput).toHaveValue("");
  });

  test("watchlist error state retries into loaded rows", async ({ page }) => {
    const handle = await setupWatchlistPage(page, { failGet: true });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-error")).toBeVisible();
    await expect(page.getByTestId("watchlist-error")).toContainText("Watchlist unavailable");
    handle.state.failGet = false;
    await page.getByTestId("watchlist-error-retry").click();
    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeVisible();
    await expect(page.getByTestId("watchlist-row-AAPL")).toBeVisible();
    await expect(page.getByTestId("watchlist-error")).toBeHidden();
  });

  test("alert dialog opens per representable rule kind and for create", async ({ page }) => {
    await setupWatchlistPage(page, { items: dialogSeedItems(), revision: revisionRev1 });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-row-RELIANCE")).toBeVisible();

    for (const { ruleId, dialogKind } of DIALOG_KINDS) {
      const edit = page.getByTestId(`watchlist-alert-edit-RELIANCE-${ruleId}`);
      // Only the closest (primary) rule's edit pair is inline in the row;
      // extra rules' edit buttons mount in the count-badge popover
      // (WatchlistPanel extraRulesForItem), so open it when absent inline.
      if ((await edit.count()) === 0) {
        await page.getByTestId("watchlist-alerts-count-RELIANCE").click();
        await expect(page.getByTestId("watchlist-alerts-popover-RELIANCE")).toBeVisible();
      }
      await expect(edit).toBeVisible();
      await edit.click();
      await expect(page.getByTestId("alert-rule-dialog")).toBeVisible();
      await expect(page.getByTestId("alert-rule-kind").locator("select")).toHaveValue(
        dialogKind,
      );
      if (dialogKind === "sma20_daily_cross") {
        await expect(page.getByTestId("alert-rule-direction").locator("select")).toHaveValue(
          "crosses_above",
        );
        await expect(page.getByTestId("alert-rule-period")).toHaveValue("20");
      }
      await page.getByTestId("alert-rule-cancel").click();
      await expect(page.getByTestId("alert-rule-dialog")).toBeHidden();
    }

    // Create path on the rule-less item defaults to price_above.
    await page.getByTestId("watchlist-alerts-AAPL").click();
    await expect(page.getByTestId("alert-rule-dialog")).toBeVisible();
    await expect(page.getByTestId("alert-rule-kind").locator("select")).toHaveValue(
      "price_above",
    );
    await page.getByTestId("alert-rule-cancel").click();
    await expect(page.getByTestId("alert-rule-dialog")).toBeHidden();
  });

  test("watchlist table body scrolls vertically to the last row", async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 700 });
    const items: MockWatchItem[] = Array.from({ length: 41 }, (_, i) => ({
      id: `w-scroll-${i}`,
      symbol: `WATCH${String(i).padStart(2, "0")}`,
      market: "india",
      alerts: [],
    }));
    await setupWatchlistPage(page, { items, revision: revisionRev1 });
    await openWatchlistViaTab(page);
    await expect(page.getByTestId("watchlist-row-WATCH00")).toBeVisible();
    await expect(page.getByTestId("watchlist-count")).toHaveText("41 of 100 symbols");

    const scroller = page.locator("[data-testid='watchlist-table-scroll'] .paper-tanstack-scroll");
    await expect(scroller).toBeVisible();
    const before = await scroller.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }));
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);

    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByTestId("watchlist-row-WATCH40")).toBeVisible();
    const afterTop = await scroller.evaluate((el) => el.scrollTop);
    expect(afterTop).toBeGreaterThan(0);
  });
});
