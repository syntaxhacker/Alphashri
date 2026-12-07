import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import {
  setupApiMocks,
  loginAsTestUser,
  setupOptionDockMocks,
  setupFnoScreenerMocks,
  setupOptionsMocks,
} from "../mocks/apiResponses";
import { analyticsBody } from "../mocks/analyticsResponse";
import { apiRoute } from "../mocks/routeHelper";
import { freezeMotion, waitForSettled } from "./helpers/evidenceFast";

/**
 * Visual evidence for the shared chart defaults / payoff math consolidation in
 * the options dock. Every capture comes from the running app with route-mocked
 * chain, analytics and contract-chart payloads; the browser is never resized
 * after navigation (each viewport gets its own Playwright context).
 *
 * Run with:
 *   EVIDENCE_BASE_URL=http://127.0.0.1:5175 npx playwright test \
 *     tests/e2e/viz-options-dock-evidence.spec.ts --workers=2 --output=/tmp/opencode/viz4-pw
 */

const BASE_URL = process.env.EVIDENCE_BASE_URL ?? "http://127.0.0.1:5173";
const SHOT_DIR = process.env.SCREENSHOT_EVIDENCE_DIR ?? "docs/screenshots/viz-options-dock";
const METRICS_PATH = "/tmp/opencode/viz-options-dock-evidence.json";
const PAINT_METRICS_PATH = "/tmp/opencode/viz-options-dock-paint.jsonl";
const VIEWPORTS = [
  { width: 1600, height: 1000 },
  { width: 390, height: 844 },
] as const;

interface ConsoleEvent {
  viewport: string;
  state: string;
  type: string;
  text: string;
}

interface PaintSample {
  viewport: string;
  state: string;
  testId: string;
  painted: number;
  colours: number;
  width: number;
  height: number;
}

const consoleEvents: ConsoleEvent[] = [];
const paintSamples: PaintSample[] = [];
const FIXED_AS_OF = "2026-03-12T09:15:00+05:30";

fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(path.dirname(PAINT_METRICS_PATH), { recursive: true });

test.afterAll(() => {
  fs.mkdirSync(path.dirname(METRICS_PATH), { recursive: true });
  fs.writeFileSync(
    METRICS_PATH,
    JSON.stringify(
      {
        baseUrl: BASE_URL,
        consoleEvents,
        paintSamples,
        noiseCount: consoleEvents.filter((event) => event.text.includes("Failed to load resource"))
          .length,
      },
      null,
      2,
    ),
  );
  if (consoleEvents.length) {
    console.log(`[viz-options-dock] ${consoleEvents.length} console error/warning event(s):`);
    for (const event of consoleEvents) console.log(`  ${event.viewport} ${event.state}: ${event.text}`);
  } else {
    console.log("[viz-options-dock] no console errors or warnings");
  }
});

/** Async init/dispose failures are a failed capture, not just recorded noise. */
function expectNoPageErrors(viewport: string) {
  const errors = consoleEvents.filter(
    (event) => event.viewport === viewport && event.type === "pageerror",
  );
  expect(errors).toEqual([]);
}

/** All console errors are recorded, including Chromium's resource-load noise. */
function watchConsole(page: Page, viewport: string, state: () => string) {
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    consoleEvents.push({ viewport, state: state(), type: message.type(), text: message.text() });
  });
  page.on("pageerror", (error) => {
    consoleEvents.push({ viewport, state: state(), type: "pageerror", text: String(error) });
  });
}

const MOCK_ROWS = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy",
    exchange: "NSE",
    close: 1417.4,
    change: 0.8,
    relative_volume: 1.4,
    market_cap_cr: 1900000,
    cap_tier: "large",
    rsi: 58,
    adx: 24,
    pos_52w: 0.72,
    fno: true,
    etf: false,
  },
];

async function mockMarketSnapshot(page: Page) {
  await page.route(apiRoute("market/snapshot"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        as_of: FIXED_AS_OF,
        universe: "all_equity",
        total: MOCK_ROWS.length,
        update_mode: "streaming",
        rows: MOCK_ROWS,
      }),
    });
  });
}

async function mockPatternLookup(page: Page) {
  await page.route(apiRoute("chart-patterns/patterns/lookup"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        timeframe: "1D",
        session: "2026-11-16",
        source: "stored",
        data_through: "2026-11-14",
        items: [],
      }),
    });
  });
}

async function mockAnalytics(page: Page) {
  await page.route(apiRoute("options/analytics/**"), async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(analyticsBody()),
    });
  });
}

/** One minute grid around the chain's 1420 CE premium (15.4), with real OI. */
function contractCandles(instrumentKey: string, interval: string) {
  const stepMs = interval === "1m" ? 60_000 : interval === "5m" ? 300_000 : 900_000;
  const first = Date.parse("2026-11-16T09:15:00+05:30");
  return {
    instrument_key: instrumentKey,
    interval,
    source: "e2e",
    cached: false,
    empty_reason: null,
    candles: Array.from({ length: 48 }, (_, index) => {
      const base = 15.4 + Math.sin(index / 5) * 1.6 + index * 0.02;
      const open = Number(base.toFixed(2));
      const close = Number((base + Math.cos(index / 4) * 0.35).toFixed(2));
      return {
        t: new Date(first + index * stepMs).toISOString(),
        o: open,
        h: Number((Math.max(open, close) + 0.42).toFixed(2)),
        l: Number((Math.min(open, close) - 0.38).toFixed(2)),
        c: close,
        v: 180 + (index % 7) * 45,
        oi: 84_000 + index * 130,
      };
    }),
  };
}

async function mockContractChart(page: Page) {
  await page.route(apiRoute("options/contract-chart**"), async (route) => {
    const url = new URL(route.request().url());
    const instrumentKey = url.searchParams.get("instrument_key") ?? "NSE_FO|86000";
    const interval = url.searchParams.get("interval") ?? "1m";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(contractCandles(instrumentKey, interval)),
    });
  });
}

function isNarrow(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 900;
}

async function enterWithDock(page: Page) {
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await mockMarketSnapshot(page);
  await mockPatternLookup(page);
  if (isNarrow(page)) await setupFnoScreenerMocks(page);
  await setupOptionDockMocks(page, { marketState: "closed" });
  // Registered last: the analytics / contract routes must win over any
  // app-shell catch-all installed by setupApiMocks.
  await mockAnalytics(page);
  await mockContractChart(page);
}

async function openDock(page: Page) {
  const narrow = isNarrow(page);
  await page.goto(`${BASE_URL}${narrow ? "/screener/fno" : "/?tab=market"}`);
  const row = narrow ? "fno-row-RELIANCE" : "market-row-RELIANCE";
  await expect(page.getByTestId(row)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("symbol-options-RELIANCE").first().click();
  await expect(page.getByTestId("options-dock")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("options-chain-table")).toBeVisible();
}

/**
 * The chain centres itself with a smooth scroll after a leg mounts, so the
 * sticky header can intercept a normal click. Centre the target row first and
 * dispatch the click on the DOM node, like the functional dock spec does.
 */
async function clickChainCell(page: Page, testId: string) {
  const cell = page.getByTestId(testId);
  await expect(cell).toBeVisible();
  let lastTop: number | null = null;
  await expect
    .poll(
      async () => {
        const top = await page.evaluate(() => {
          const scroller = document.querySelector(
            '[data-testid="options-chain-table"] .paper-tanstack-scroll',
          ) as HTMLElement | null;
          return scroller ? Math.round(scroller.scrollTop) : -1;
        });
        const stable = lastTop === top;
        lastTop = top;
        return stable;
      },
      { timeout: 5_000, intervals: [100] },
    )
    .toBe(true);
  await cell.evaluate((node) => {
    const scroller = node.closest(".paper-tanstack-scroll") as HTMLElement | null;
    const row = node.closest("tr") as HTMLElement | null;
    if (!scroller || !row) return;
    const scrollTop = scroller.scrollTop;
    const rowTop = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scrollTop;
    scroller.scrollTop = rowTop - (scroller.clientHeight - row.getBoundingClientRect().height) / 2;
  });
  await cell.evaluate((node) => (node as HTMLElement).click());
}

/** A sized canvas is not a painted canvas: a blank frame has zero opaque pixels. */
const MIN_PAINTED_PIXELS = 1_000;
// The floor rejects a solid-fill frame (background, or background + one flat
// colour), not a flat-rect engine: the lightweight-charts contract pane paints
// candles/volume as snapped rects, so its whole palette is background + up +
// down + volume blends + the last-price line — 8 colours at 390px and 9 at
// 1600px measured on the CI failure screenshots. Three is the two-sided
// minimum (background + up + down) that a real pane must clear.
const MIN_PAINT_COLOURS = 3;

async function expectChartPainted(page: Page, testId: string, state: string) {
  const viewport = `${page.viewportSize()?.width ?? 0}`;
  await expect
    .poll(
      async () => {
        const sample = await page.evaluate((id) => {
          const host = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
          // First *sized* canvas, like the workspace-evidence probe: engines
          // mount helper canvases (axis strips, crosshair tops, overlays)
          // beside the plot, and document order alone is not a contract.
          const canvases = host
            ? Array.from(host.querySelectorAll("canvas"))
            : ([] as HTMLCanvasElement[]);
          const canvas =
            canvases.find((candidate) => {
              const rect = candidate.getBoundingClientRect();
              return rect.width > 100 && rect.height > 80;
            }) ??
            (canvases[0] as HTMLCanvasElement | undefined) ??
            null;
          if (!canvas || !canvas.width || !canvas.height) return null;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) return null;
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const colours = new Set<number>();
          let painted = 0;
          for (let i = 0; i < data.length; i += 4) {
            // CHART_BASE paints on a transparent background; alpha 0 is blank.
            if (data[i + 3] === 0) continue;
            painted += 1;
            colours.add(((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) >>> 0);
          }
          return { painted, colours: colours.size, width: canvas.width, height: canvas.height };
        }, testId) as Omit<PaintSample, "viewport" | "state" | "testId"> | null;
        if (sample) {
          const record = { viewport, state, testId, ...sample };
          paintSamples.push(record);
          fs.appendFileSync(PAINT_METRICS_PATH, `${JSON.stringify(record)}\n`);
        }
        return (
          sample != null &&
          sample.painted > MIN_PAINTED_PIXELS &&
          sample.colours >= MIN_PAINT_COLOURS &&
          sample.width > 0 &&
          sample.height > 0
        );
      },
      { timeout: 20_000, intervals: [150] },
    )
    .toBe(true);
}

/**
 * `scrollIntoView({ inline: "nearest" })` on the analytics tab strip scrolls
 * every overflow ancestor, including the `overflow-x-hidden` dock and the
 * document itself. That silently shifts the whole 390px frame left even though
 * no label is actually clipped. Park every scroller at the left edge and prove
 * it before taking the shot, so the PNG records the layout and not a stray
 * horizontal scroll offset.
 */
async function resetHorizontalScroll(page: Page): Promise<void> {
  const check = await page.evaluate(() => {
    const nodes: HTMLElement[] = [
      document.documentElement,
      document.body,
      ...Array.from(document.querySelectorAll<HTMLElement>("*")),
    ];
    const describe = (node: HTMLElement) => ({
      tag: node.tagName,
      testId: node.getAttribute("data-testid"),
      left: node.scrollLeft,
    });
    const moved = nodes.filter((node) => node.scrollLeft !== 0).map(describe);
    for (const node of nodes) node.scrollLeft = 0;
    return {
      moved,
      remaining: nodes.filter((node) => node.scrollLeft !== 0).map(describe),
      scrollX: window.scrollX,
    };
  });
  expect(
    check.remaining,
    `scrollLeft must be 0 before capture (reset ${JSON.stringify(check.moved)})`,
  ).toEqual([]);
  expect(check.scrollX, "window.scrollX must be 0 before capture").toBe(0);
}

/**
 * A click leaves the pointer over its target and its tooltip up; the next
 * screenshot then records a transient hover that is not part of the layout.
 * Park the pointer outside the viewport and drop focus immediately before the
 * frame, the same way the viz1 evidence harness does.
 */
async function parkPointer(page: Page): Promise<void> {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && typeof active.blur === "function") active.blur();
  });
}

async function capture(page: Page, name: string) {
  const width = page.viewportSize()?.width ?? 1600;
  const file = path.join(SHOT_DIR, `${name}-${width}.png`);
  await waitForSettled(page, "body");
  await freezeMotion(page);
  await resetHorizontalScroll(page);
  await parkPointer(page);
  await page.screenshot({ path: file, fullPage: false, animations: "disabled", caret: "hide" });
  return file;
}

/**
 * The dock is the vertical scroll owner at 390. Playwright's `toBeVisible`
 * only checks CSS visibility, so the no-legs caption can pass while sitting
 * below the fold; bring it into the dock's viewport before the empty capture.
 */
async function revealPayoffEmptyHint(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const dock = document.querySelector('[data-testid="options-dock"]') as HTMLElement | null;
          const hint = document.querySelector(
            '[data-testid="options-payoff-placeholder"]',
          ) as HTMLElement | null;
          if (!dock || !hint) return false;
          const dockBox = dock.getBoundingClientRect();
          const hintBox = hint.getBoundingClientRect();
          // Sub-pixel layout can leave a hairline overhang at max scroll.
          const inView = hintBox.top >= dockBox.top - 1 && hintBox.bottom <= dockBox.bottom + 1;
          if (!inView) dock.scrollTop += Math.max(8, hintBox.bottom - dockBox.bottom + 8);
          return inView;
        }),
      { timeout: 5_000, intervals: [100] },
    )
    .toBe(true);
}

/** A smooth chain re-centre can still be moving at screenshot time. */
async function pinScrollBehaviour(page: Page): Promise<void> {
  await page.addInitScript({
    content: `(() => {
      const native = Element.prototype.scrollTo;
      Element.prototype.scrollTo = function (...args) {
        const first = args[0];
        if (first && typeof first === "object" && "top" in first) {
          return native.call(this, { ...first, behavior: "instant" });
        }
        return native.apply(this, args);
      };
    })();`,
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A held response is a real loading state; no test-side sleep is involved. */
async function gateRoute(page: Page, pattern: string, body: unknown): Promise<() => void> {
  const gate = deferred();
  await page.route(apiRoute(pattern), async (route) => {
    await gate.promise;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  return gate.resolve;
}

async function failRoute(page: Page, pattern: string, detail: string): Promise<void> {
  await page.route(apiRoute(pattern), async (route) => {
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail }) });
  });
}

async function openContractChart(page: Page): Promise<void> {
  await clickChainCell(page, "options-ce-1420");
  await expect(page.getByTestId("options-payoff")).toBeVisible();
  await page.getByTestId("options-maximize").click();
  await expect(page.getByTestId("options-dock")).toHaveAttribute("role", "dialog");
  await clickChainCell(page, "options-ce-1420-chart");
  await expect(page.getByTestId("contract-chart-panel")).toBeVisible();
}

for (const viewport of VIEWPORTS) {
  const tag = `${viewport.width}`;

  test.describe(`options dock evidence · ${tag}px`, () => {
    test.use({ viewport, baseURL: BASE_URL });

    let currentState = "boot";

    test.beforeEach(async ({ page }) => {
      currentState = "boot";
      await pinScrollBehaviour(page);
      watchConsole(page, tag, () => currentState);
    });

    test("payoff empty, payoff, smile, position odds and contract chart", async ({ page }) => {
      await enterWithDock(page);
      await openDock(page);

      // The no-legs placeholder owns its own PAYOFF band; no canvas exists yet.
      currentState = "payoff-empty";
      await expect(page.getByTestId("options-payoff-placeholder")).toBeVisible();
      await expect(page.getByTestId("options-payoff-placeholder")).toContainText(
        "add a leg to see the payoff",
      );
      await revealPayoffEmptyHint(page);
      await capture(page, "payoff-empty");
      // The hint capture scrolled the dock; restore its scroll so the chain
      // interactions below start from the same position as every other state.
      await page.evaluate(() => {
        const dock = document.querySelector('[data-testid="options-dock"]') as HTMLElement | null;
        if (dock) dock.scrollTop = 0;
      });

      currentState = "payoff";
      await clickChainCell(page, "options-ce-1420");
      await expect(page.getByTestId("options-payoff")).toBeVisible();
      // The rail leaves the 206px band half below the fold at 1000px; the
      // maximized dock gives the shared chart cores their full plot area.
      await page.getByTestId("options-maximize").click();
      await expect(page.getByTestId("options-dock")).toHaveAttribute("role", "dialog");
      await expectChartPainted(page, "options-payoff-chart", currentState);
      await expect(page.getByTestId("options-breakevens-value")).toBeVisible();
      await capture(page, "payoff");

      currentState = "smile";
      await page.getByTestId("analytics-tab-smile").click();
      await expect(page.getByTestId("analytics-smile")).toBeVisible();
      await expectChartPainted(page, "smile-chart", currentState);
      await expect(page.getByTestId("smile-metric-atm-value")).toBeVisible();
      await capture(page, "smile");

      currentState = "prob";
      await page.getByTestId("analytics-tab-prob").click();
      await expect(page.getByTestId("analytics-prob")).toBeVisible();
      await expect(page.getByTestId("prob-chart")).toBeVisible();
      await expectChartPainted(page, "prob-chart", currentState);
      await capture(page, "prob");

      currentState = "contract";
      await page.getByTestId("analytics-tab-payoff").click();
      await expect(page.getByTestId("options-payoff")).toBeVisible();
      await clickChainCell(page, "options-ce-1420-chart");
      await expect(page.getByTestId("options-contract-chart")).toBeVisible();
      await expect(page.getByTestId("contract-chart-panel")).toBeVisible();
      await expectChartPainted(page, "contract-chart", currentState);
      await expect(page.getByTestId("contract-chart-title")).toContainText("1,420 CE");
      await capture(page, "contract");

      await page.getByTestId("contract-chart-back").click();
      await expect(page.getByTestId("options-dock")).toBeVisible();
      await expect(page.getByTestId("options-chain-table")).toBeVisible();
      expectNoPageErrors(tag);
    });

    test("analytics loading state while the payload is in flight", async ({ page }) => {
      await enterWithDock(page);
      const release = await gateRoute(page, "options/analytics/**", analyticsBody());
      await openDock(page);
      await page.getByTestId("options-maximize").click();
      await expect(page.getByTestId("options-dock")).toHaveAttribute("role", "dialog");

      currentState = "analytics-loading";
      // TERM needs the payload; SMILE/PROB paint from the chain and would fake it.
      await page.getByTestId("analytics-tab-term").click();
      await expect(page.getByTestId("analytics-loading")).toBeVisible();
      await expect(page.getByTestId("analytics-term")).toHaveCount(0);
      await expect(page.getByTestId("analytics-error")).toHaveCount(0);
      await capture(page, "analytics-loading");

      release();
      await expect(page.getByTestId("analytics-term")).toBeVisible();
      expectNoPageErrors(tag);
    });

    test("analytics error state from a failing payload", async ({ page }) => {
      await enterWithDock(page);
      await failRoute(page, "options/analytics/**", "options_analytics_unavailable");
      await openDock(page);
      await page.getByTestId("options-maximize").click();
      await expect(page.getByTestId("options-dock")).toHaveAttribute("role", "dialog");

      currentState = "analytics-error";
      await page.getByTestId("analytics-tab-smile").click();
      await expect(page.getByTestId("analytics-error")).toBeVisible();
      await expect(page.getByTestId("analytics-error")).toContainText("options_analytics_unavailable");
      // The chain-only plot still paints; the banner, not a blank, is the error.
      await expectChartPainted(page, "smile-chart", currentState);
      await capture(page, "analytics-error");
      expectNoPageErrors(tag);
    });

    test("contract chart loading state while candles are in flight", async ({ page }) => {
      await enterWithDock(page);
      const release = await gateRoute(page, "options/contract-chart**", contractCandles("NSE_FO|86000", "1m"));
      await openDock(page);

      currentState = "contract-loading";
      await openContractChart(page);
      await expect(page.getByTestId("contract-chart-loading")).toBeVisible();
      await expect(page.getByTestId("contract-chart")).toHaveCount(0);
      await capture(page, "contract-loading");

      release();
      await expectChartPainted(page, "contract-chart", "contract-loaded-after-wait");
      expectNoPageErrors(tag);
    });

    test("contract chart error state from a failing candle fetch", async ({ page }) => {
      await enterWithDock(page);
      await failRoute(page, "options/contract-chart**", "options_contract_chart_unavailable");
      await openDock(page);

      currentState = "contract-error";
      await openContractChart(page);
      await expect(page.getByTestId("contract-chart-error")).toBeVisible();
      await expect(page.getByTestId("contract-chart-error")).toContainText(
        "The option chart service is unavailable right now",
      );
      await expect(page.getByTestId("contract-chart-retry")).toBeVisible();
      await expect(page.getByTestId("contract-chart")).toHaveCount(0);
      await capture(page, "contract-error");
      expectNoPageErrors(tag);
    });
  });
}

/**
 * The dock's Smile plot uses the shared canvas core introduced by this PR. The
 * legacy SVG-rendered IVSkewChart lives in the standalone `/options` chain view
 * (OI Analysis tab) — capture it too so the SVG renderer's painted paths (not a
 * flat, failed-to-init frame) are on record.
 */
for (const viewport of VIEWPORTS) {
  const tag = `${viewport.width}`;

  test.describe(`IV skew SVG renderer evidence · ${tag}px`, () => {
    test.use({ viewport, baseURL: BASE_URL });

    let currentState = "boot";

    test.beforeEach(async ({ page }) => {
      currentState = "boot";
      await pinScrollBehaviour(page);
      watchConsole(page, tag, () => currentState);
    });

    test("OI Analysis IV skew chart renders as SVG", async ({ page }) => {
      await setupApiMocks(page);
      await loginAsTestUser(page);
      await setupOptionsMocks(page);
      await page.goto(`${BASE_URL}/options?legacy=1`);

      currentState = "iv-skew";
      await expect(page.getByTestId("options-chain-panel")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("chain-tab-analysis").click();
      await expect(page.getByTestId("oi-analysis")).toBeVisible();
      const root = page.getByTestId("options-iv-skew-chart");
      await expect(root).toBeVisible();
      await expect
        .poll(
          async () => {
            const host = page.getByTestId("options-iv-skew-chart-canvas");
            return host.locator("svg path").count();
          },
          { timeout: 10_000, intervals: [150] },
        )
        .toBeGreaterThan(2);
      await expect(root).toContainText("VOLATILITY SMILE (OTM IV)");
      await capture(page, "iv-skew");
      expectNoPageErrors(tag);
    });
  });
}
