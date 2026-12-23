// @vitest-environment happy-dom
/**
 * Accessibility gate for the pattern card grid (PatternGrid + PatternCard).
 *
 * axe-core is already in node_modules (a transitive dependency of
 * @storybook/addon-a11y) and runs through the same harness as
 * src/test/a11y-smoke.test.tsx. The mini chart is stubbed: it is a canvas
 * visualisation with no accessibility tree of its own.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import axe from "axe-core";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternGrid } from "./PatternGrid";

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: () => <div data-testid="mini-stub" />,
}));

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectNoWcagViolations() {
  const result = await axe.run(document.body, { runOnly: { type: "tag", values: WCAG_TAGS } });
  const executed = [...result.passes, ...result.violations, ...result.incomplete];
  expect(executed.length).toBeGreaterThan(10);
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
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

function renderGrid() {
  return render(() => (
    <PatternGrid
      hits={[
        makeHit({ id: 11, symbol: "AAA" }),
        // NIFTY is an index with members, so the card renders the Members control.
        makeHit({ id: 22, symbol: "NIFTY", pattern_id: "cup_handle", pattern_name: "Cup and Handle" }),
      ]}
      onSelect={vi.fn()}
      onExpand={vi.fn()}
      onShowMembers={vi.fn()}
      onSymbolOpen={vi.fn()}
    />
  ));
}

describe("PatternGrid accessibility", () => {
  afterEach(() => cleanup());

  test("axe: zero WCAG A/AA violations for the card grid, details closed and open", async () => {
    renderGrid();
    await expectNoWcagViolations();

    fireEvent.click(screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge"));
    expect(screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expectNoWcagViolations();
  });

  test("Escape closes the details disclosure from its toggle", () => {
    renderGrid();
    const toggle = screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("patterns-card-details-AAA-falling_wedge")).toHaveAttribute("hidden");
  });

  test("Escape inside the details panel closes it and returns focus to the toggle", () => {
    renderGrid();
    const toggle = screen.getByTestId("patterns-card-details-toggle-NIFTY-cup_handle");
    fireEvent.click(toggle);

    const members = screen.getByTestId("patterns-card-members-NIFTY");
    members.focus();
    expect(document.activeElement).toBe(members);

    fireEvent.keyDown(members, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(toggle);
  });
});
