// @vitest-environment happy-dom
/**
 * Accessibility gate for the pattern matrix (PatternTfColumnsMatrix).
 *
 * axe-core is already in node_modules (a transitive dependency of
 * @storybook/addon-a11y), so no new dependency is added: the same axe.run
 * harness as src/test/a11y-smoke.test.tsx runs against the real matrix.
 *
 * happy-dom has no layout, so colour contrast and visible focus cannot be
 * judged here; the gate covers the accessibility tree (names, roles, ARIA,
 * table structure) and the keyboard contract.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import axe from "axe-core";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { PatternTfColumnsMatrix, type PatternTfColumnsSection } from "./PatternTfColumnsMatrix";

/** WCAG 2.0/2.1 A+AA, the same bar as the design-system smoke gate. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectNoWcagViolations(target: Element = document.body, minExecutedRules = 10) {
  const result = await axe.run(target, { runOnly: { type: "tag", values: WCAG_TAGS } });
  // Guard against a false green: axe must actually have executed its rules.
  // Sparse surfaces (empty/loading states) execute fewer rules than a full
  // matrix, so callers may lower the floor - never below "some rules ran".
  const executed = [...result.passes, ...result.violations, ...result.incomplete];
  expect(executed.length).toBeGreaterThanOrEqual(minExecutedRules);
  expect(
    result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

function makeRow(symbol: string, hits: PatternMatrixHitDTO[]): PatternMatrixRow {
  return {
    symbol,
    name: `${symbol} Corp`,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits,
    best: hits[0] ?? null,
    hit_count: hits.length,
  };
}

function section(
  timeframe: string,
  rows: PatternMatrixRow[],
  extra: Partial<PatternTfColumnsSection> = {},
): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null, ...extra };
}

function renderMatrix(extra: Partial<Parameters<typeof PatternTfColumnsMatrix>[0]> = {}) {
  return render(() => (
    <PatternTfColumnsMatrix
      sections={[
        section("5m", [
          makeRow("AAA", [makeHit({ id: 11, symbol: "AAA", timeframe: "5m" })]),
          makeRow("BBB", [makeHit({ id: 12, symbol: "BBB", timeframe: "5m", direction: "bearish" })]),
        ]),
        section("1D", [
          makeRow("AAA", [makeHit({ id: 13, symbol: "AAA", timeframe: "1D", pattern_name: "Cup and Handle" })]),
        ]),
        section("15m", []),
      ]}
      onSelect={vi.fn()}
      {...extra}
    />
  ));
}

describe("PatternTfColumnsMatrix accessibility", () => {
  afterEach(() => cleanup());

  test("axe: zero WCAG A/AA violations for the populated matrix", async () => {
    renderMatrix();
    await expectNoWcagViolations();
  });

  test("axe: zero WCAG A/AA violations with a live badge on a cell", async () => {
    renderMatrix({
      liveHits: [
        {
          key: "AAA|5m",
          hit: makeHit({ id: 21, symbol: "AAA", timeframe: "5m" }),
          at: Date.now(),
        },
      ],
      liveNow: Date.now(),
    });
    expect(screen.getByTestId("patterns-tflive-AAA-5m")).toBeInTheDocument();
    await expectNoWcagViolations();
  });

  test("axe: zero WCAG A/AA violations for the error, loading and empty states", async () => {
    const { unmount } = renderMatrix({ sections: [section("5m", [], { error: "boom" })] });
    await expectNoWcagViolations(document.body, 5);
    unmount();

    renderMatrix({ sections: [section("5m", [], { loading: true })] });
    await expectNoWcagViolations(document.body, 5);
    cleanup();

    renderMatrix({ sections: [section("5m", []), section("1D", [])] });
    // The empty surface is nearly an empty DOM: axe legitimately executes
    // only a couple of rules, so the floor is "it ran at all".
    await expectNoWcagViolations(document.body, 1);
  });

  test("keyboard: the matrix region is focusable and chips are native buttons (Enter/Space activate)", () => {
    const onSelect = vi.fn();
    renderMatrix({ onSelect });

    const region = screen.getByTestId("patterns-tfcolumns-scroll");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAccessibleName(/arrow keys move between pattern chips/i);

    const chip = within(screen.getByTestId("patterns-tfcell-AAA-5m")).getByRole("button");
    // A native <button type="button"> gets Enter/Space activation from the
    // browser; the grid's arrow-key navigation is covered in the main suite.
    expect(chip.tagName).toBe("BUTTON");
    expect(chip).toHaveAttribute("type", "button");
    expect(chip).toHaveAttribute("aria-label", expect.stringContaining("AAA"));
    // Focus order: the scroll region comes before the chips in the DOM.
    expect(region.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    chip.focus();
    expect(document.activeElement).toBe(chip);
  });
});
