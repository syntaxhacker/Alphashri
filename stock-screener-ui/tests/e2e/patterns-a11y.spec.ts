/**
 * Real-browser axe + keyboard audit for the Patterns route across all four
 * result views (Matrix, List, Grid, Matrix-All) at 1600.
 *
 * Gated behind PATTERNS_A11Y=1 or CI (mirrors APP_A11Y in app-a11y.spec.ts,
 * whose patterns route only audits the default Matrix view). GitHub Actions
 * sets CI automatically, and every test title carries @smoke, so the
 * PR-to-develop smoke job picks this audit up; locally run with:
 * `PATTERNS_A11Y=1 npx playwright test tests/e2e/patterns-a11y.spec.ts --workers=1`
 *
 * Same shared mocks as patterns-evidence.spec.ts / app-a11y.spec.ts, and the
 * same axe injection (installed axe-core bundle, no new dependency).
 * Gate: fail on serious/critical violations; `color-contrast` incomplete
 * (chart/gradient surfaces) is documented/allowed, as in app-a11y.spec.ts.
 *
 * The keyboard probe records Tab order, focus-visible styling on the card
 * and timeframe select, Escape behaviour (filter dialog, docked chart), and
 * aria-pressed correctness on the view toggle. Findings that belong to the
 * TimeframeSelect/ResultsToolbar wiring lane are logged, not asserted.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { loginAsTestUser, setupApiMocks } from "../mocks/apiResponses";
import { setupHomePatternMocks } from "../mocks/homeDeskFixtures";
import {
  PATTERNS_EVIDENCE_PATH,
  setupPatternEvidenceMocks,
} from "../mocks/patternEvidence";

const A11Y = process.env.PATTERNS_A11Y === "1" || Boolean(process.env.CI);
const A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const DOCUMENTED_INCOMPLETE = new Set(["color-contrast"]);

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
  counts: { passes: number; violations: number; incomplete: number; inapplicable: number };
  violations: AxeRuleResult[];
  incomplete: AxeRuleResult[];
};

async function auditPage(page: Page): Promise<AxeSummary> {
  const axeSource = readFileSync(AXE_PATH, "utf8");
  // The dev server sends DEV_CSP, whose script-src only allows 'self' plus the
  // index.html bootstrap hashes, so an injected inline <script> tag is refused.
  // CDP evaluation (page.evaluate) is not subject to page CSP.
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

function blocking(summary: AxeSummary): AxeRuleResult[] {
  return summary.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
}

async function setupPatterns(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupApiMocks(page);
  await loginAsTestUser(page);
  await setupHomePatternMocks(page);
  await setupPatternEvidenceMocks(page);
  await page.goto(PATTERNS_EVIDENCE_PATH);
  await page.waitForSelector('[data-testid="patterns-page"]', { timeout: 20000 });
  await expect(
    page.locator('[data-testid="patterns-symbol-matrix"] [data-testid^="patterns-matrix-row-"]').first(),
  ).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("patterns-error")).toHaveCount(0);
  await expect(page.getByTestId("patterns-matrix-error")).toHaveCount(0);
}

async function switchView(page: Page, name: "Matrix" | "List" | "Grid"): Promise<void> {
  await page
    .locator('[data-testid="patterns-view-toggle"] button')
    .filter({ hasText: new RegExp(`^${name}$`) })
    .click();
}

type TabStop = {
  testid: string | null;
  role: string | null;
  label: string | null;
  text: string;
  outlineStyle: string;
  outlineWidth: string;
};

/** Tab from the top of the page, recording each stop (max 40) until `untilTestid`. */
async function tabProbe(page: Page, maxStops = 40): Promise<TabStop[]> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const stops: TabStop[] = [];
  for (let i = 0; i < maxStops; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return {
        testid: el.getAttribute("data-testid"),
        role: el.getAttribute("role") ?? el.tagName.toLowerCase(),
        label: el.getAttribute("aria-label"),
        text: (el.textContent ?? "").trim().slice(0, 40),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
      };
    });
    if (!stop) continue;
    stops.push(stop);
  }
  return stops;
}

for (const view of ["matrix", "list", "grid", "matrixAll"] as const) {
  test(`patterns axe: ${view} @1600 @smoke`, async ({ page }) => {
    test.skip(!A11Y, "set PATTERNS_A11Y=1 (or run under CI) to run the patterns axe audit");
    await setupPatterns(page);

    if (view === "list") {
      await switchView(page, "List");
      await expect(page.getByTestId("patterns-list")).toBeVisible();
    } else if (view === "grid") {
      await switchView(page, "Grid");
      await expect(page.getByTestId("patterns-grid")).toBeVisible();
      await expect(page.locator('[data-testid^="patterns-card-"]').first()).toBeVisible();
    } else if (view === "matrixAll") {
      await page.getByTestId("patterns-timeframe-select").click();
      await page.getByTestId("patterns-timeframe-option-all").click();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("patterns-matrix-all")).toBeVisible({ timeout: 20000 });
    }

    const summary = await auditPage(page);
    await test.info().attach(`axe-patterns-${view}`, {
      body: JSON.stringify(summary, null, 2),
      contentType: "application/json",
    });
    console.log(
      `[patterns-a11y] ${view}: violations=${summary.counts.violations} ` +
        `incomplete=${summary.counts.incomplete} passes=${summary.counts.passes}`,
    );
    for (const rule of summary.incomplete) {
      const note = DOCUMENTED_INCOMPLETE.has(rule.id) ? "documented/allowed" : "needs review";
      console.log(`[patterns-a11y] ${view}: incomplete ${rule.id} (${note}, ${rule.nodes} nodes)`);
      if (!DOCUMENTED_INCOMPLETE.has(rule.id)) {
        console.log(`[patterns-a11y] ${view}: incomplete ${rule.id} targets: ${rule.targets.join(" | ")}`);
      }
    }
    expect(blocking(summary), JSON.stringify(summary.violations, null, 2)).toEqual([]);
  });
}

test("patterns keyboard: tab order, focus-visible, Esc, aria-pressed, live regions @smoke", async ({
  page,
}) => {
  test.skip(!A11Y, "set PATTERNS_A11Y=1 (or run under CI) to run the patterns keyboard probe");
  await setupPatterns(page);

  const report: Record<string, unknown> = {};

  // View toggle aria-pressed follows the active view.
  const pressed = await page.evaluate(() => {
    const btns = Array.from(
      document.querySelectorAll('[data-testid="patterns-view-toggle"] button'),
    );
    return btns.map((b) => ({
      text: (b.textContent ?? "").trim(),
      pressed: b.getAttribute("aria-pressed"),
    }));
  });
  report.viewTogglePressedMatrix = pressed;
  expect(pressed.find((b) => b.text === "Matrix")?.pressed).toBe("true");
  expect(pressed.find((b) => b.text === "List")?.pressed).toBe("false");
  expect(pressed.find((b) => b.text === "Grid")?.pressed).toBe("false");

  await switchView(page, "Grid");
  await expect(page.getByTestId("patterns-grid")).toBeVisible();
  const pressedGrid = await page.evaluate(() => {
    const btns = Array.from(
      document.querySelectorAll('[data-testid="patterns-view-toggle"] button'),
    );
    return btns.map((b) => ({
      text: (b.textContent ?? "").trim(),
      pressed: b.getAttribute("aria-pressed"),
    }));
  });
  report.viewTogglePressedGrid = pressedGrid;
  expect(pressedGrid.find((b) => b.text === "Grid")?.pressed).toBe("true");

  // Tab order through toolbar + first card; focus-visible outline on
  // keyboard focus for the timeframe select and the card/expand controls.
  const stops = await tabProbe(page);
  report.tabStops = stops;
  console.log("[patterns-a11y] tabStops:", JSON.stringify(stops, null, 1));
  const tfStop = stops.find((s) => s.testid === "patterns-timeframe-select");
  report.timeframeSelectStop = tfStop ?? null;

  const cardStop = stops.find((s) => (s.testid ?? "").startsWith("patterns-card-"));
  report.firstCardStop = cardStop ?? null;
  console.log(
    "[patterns-a11y] timeframeStop:",
    JSON.stringify(tfStop),
    "cardStop:",
    JSON.stringify(cardStop),
  );

  // Live regions present on the loaded page (result-count announcements).
  const live = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-live], [role="status"], [role="log"]')).map(
      (el) => ({
        testid: el.getAttribute("data-testid"),
        role: el.getAttribute("role"),
        live: el.getAttribute("aria-live"),
        text: (el.textContent ?? "").trim().slice(0, 80),
      }),
    ),
  );
  report.liveRegions = live;
  console.log("[patterns-a11y] liveRegions:", JSON.stringify(live));
  // The settled result count rides a persistent polite live region.
  const countLive = live.find((r) => r.testid === "patterns-result-count-live");
  expect(countLive?.live).toBe("polite");
  expect(countLive?.text ?? "").toMatch(/patterns|symbols/);

  // Esc closes the filter dialog.
  await page.getByTestId("patterns-open-filters").click();
  await expect(page.getByTestId("patterns-filter-modal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("patterns-filter-modal")).toHaveCount(0);
  report.filterDialogEscCloses = true;

  // Esc closes the docked chart (focus outside any dialog/input first).
  await page.locator('[data-testid^="patterns-card-"]').first().click();
  await expect(page.getByTestId("patterns-chart-dock-shell")).toBeVisible({ timeout: 10000 });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("patterns-chart-dock-shell")).toHaveCount(0);
  report.dockEscCloses = true;

  await test.info().attach("patterns-keyboard-probe", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
});
