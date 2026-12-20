// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { NearTriggerRail } from "./NearTriggerRail";

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: null,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 110,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

describe("NearTriggerRail", () => {
  afterEach(() => cleanup());

  test("renders qualifying hits sorted by absolute distance, excluding far and forming hits", () => {
    const onSelect = vi.fn();
    const hits = [
      makeHit({ id: 1, symbol: "FAR", pct_to_trigger: -4.5 }),
      makeHit({ id: 2, symbol: "MID", pattern_name: "Consolidation", pct_to_trigger: -1.8 }),
      makeHit({ id: 3, symbol: "FORM", status: "forming", pct_to_trigger: -0.2 }),
      makeHit({
        id: 4,
        symbol: "BEAR",
        direction: "bearish",
        pattern_name: "Rising Wedge",
        pct_to_trigger: -1.2,
      }),
      makeHit({ id: 5, symbol: "CLOSE", pct_to_trigger: 0.4 }),
      makeHit({ id: 6, symbol: "EDGE", pct_to_trigger: -2.0 }),
      makeHit({ id: 7, symbol: "OVER", pct_to_trigger: -2.01 }),
    ];
    render(() => <NearTriggerRail hits={hits} onSelect={onSelect} />);

    const rail = screen.getByTestId("near-trigger-rail");
    expect(rail).toHaveTextContent("Near trigger");
    expect(screen.getByTestId("near-trigger-count")).toHaveTextContent("4");

    const chips = within(rail).getAllByTestId(/^near-trigger-chip-/);
    expect(chips.map((chip) => chip.getAttribute("data-symbol"))).toEqual([
      "CLOSE",
      "BEAR",
      "MID",
      "EDGE",
    ]);
    expect(screen.queryByTestId("near-trigger-chip-FAR-falling_wedge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-chip-FORM-falling_wedge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-chip-OVER-falling_wedge")).not.toBeInTheDocument();

    expect(screen.getByTestId("near-trigger-distance-CLOSE")).toHaveTextContent("+0.4%");
    expect(screen.getByTestId("near-trigger-distance-BEAR")).toHaveTextContent("−1.2%");
    const closeChip = screen.getByTestId("near-trigger-chip-CLOSE-falling_wedge");
    const midChip = screen.getByTestId("near-trigger-chip-MID-falling_wedge");
    expect(closeChip).toHaveAttribute("data-nearness", "strong");
    expect(midChip).toHaveAttribute("data-nearness", "normal");
    expect(screen.getByTestId("near-trigger-distance-CLOSE").className).toContain(
      "text-fin-positive",
    );
    expect(screen.getByTestId("near-trigger-distance-MID").className).not.toContain(
      "text-fin-positive",
    );
    expect(within(closeChip).getByText("CLOSE")).toHaveClass("font-bold");
    expect(closeChip).toHaveTextContent("Falling Wedge");
  });

  test("chip sizes to the full pattern name instead of truncating it", () => {
    render(() => (
      <NearTriggerRail
        hits={[
          makeHit({
            id: 1,
            symbol: "INFY",
            pattern_name: "Ascending Channel",
            pct_to_trigger: 0.5,
          }),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const chip = screen.getByTestId("near-trigger-chip-INFY-falling_wedge");
    expect(chip.className).toContain("shrink-0");
    const pattern = within(chip).getByText("Ascending Channel");
    expect(pattern.className).toContain("whitespace-nowrap");
    expect(pattern.className).not.toContain("truncate");
    expect(pattern.className).not.toContain("max-w-24");
    expect(chip.textContent).toBe("INFYAscending Channel1D+0.5%");
  });

  test("clicking a chip forwards that exact hit to onSelect", () => {
    const onSelect = vi.fn();
    const mid = makeHit({ id: 2, symbol: "MID", pct_to_trigger: -1.8 });
    render(() => (
      <NearTriggerRail
        hits={[makeHit({ id: 1, symbol: "AAA", pct_to_trigger: -0.5 }), mid]}
        onSelect={onSelect}
      />
    ));
    fireEvent.click(screen.getByTestId("near-trigger-chip-MID-falling_wedge"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toBe(mid);
  });

  test("is hidden when no hit qualifies", () => {
    const { container } = render(() => (
      <NearTriggerRail
        hits={[
          makeHit({ id: 1, symbol: "FAR", pct_to_trigger: -5 }),
          makeHit({ id: 2, symbol: "FORM", status: "forming", pct_to_trigger: -0.5 }),
          makeHit({ id: 3, symbol: "NONE" }),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.queryByTestId("near-trigger-rail")).not.toBeInTheDocument();
    expect(container.textContent).not.toContain("Near trigger");
  });

  test("caps visible chips at 12 and expands the rail from the remainder", () => {
    const hits = Array.from({ length: 15 }, (_, i) =>
      makeHit({
        id: i + 1,
        symbol: `S${String(i + 1).padStart(2, "0")}`,
        pct_to_trigger: -0.1 * (i + 1),
      }),
    );
    render(() => <NearTriggerRail hits={hits} onSelect={vi.fn()} />);
    expect(screen.getByTestId("near-trigger-count")).toHaveTextContent("15");
    expect(screen.getAllByTestId(/^near-trigger-chip-/)).toHaveLength(12);
    expect(screen.getByTestId("near-trigger-chip-S01-falling_wedge")).toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-chip-S13-falling_wedge")).not.toBeInTheDocument();
    const more = screen.getByTestId("near-trigger-more");
    expect(more).toHaveTextContent("+3 more");
    // The remainder is a control, not a dead-end label: expanding paints the
    // hidden chips and removes the tail.
    expect(more.tagName).toBe("BUTTON");
    fireEvent.click(more);
    expect(screen.getAllByTestId(/^near-trigger-chip-/)).toHaveLength(15);
    expect(screen.getByTestId("near-trigger-chip-S13-falling_wedge")).toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-more")).not.toBeInTheDocument();
  });

  test("falls back to last_close vs trigger level only when pct_to_trigger is absent", () => {
    render(() => (
      <NearTriggerRail
        hits={[
          makeHit({
            id: 1,
            symbol: "CALC",
            last_close: 99,
            trigger_upper: 100,
            breakout_level: 50,
          }),
          makeHit({
            id: 2,
            symbol: "LEVEL",
            last_close: 100.4,
            trigger_upper: null,
            breakout_level: 100,
          }),
          makeHit({
            id: 3,
            symbol: "VERBATIM",
            pct_to_trigger: -0.3,
            last_close: 50,
            trigger_upper: 100,
          }),
        ]}
        onSelect={vi.fn()}
      />
    ));
    const chips = screen.getAllByTestId(/^near-trigger-chip-/);
    expect(chips.map((chip) => chip.getAttribute("data-symbol"))).toEqual([
      "VERBATIM",
      "LEVEL",
      "CALC",
    ]);
    expect(screen.getByTestId("near-trigger-distance-CALC")).toHaveTextContent("−1.0%");
    expect(screen.getByTestId("near-trigger-distance-VERBATIM")).toHaveTextContent("−0.3%");
  });

  test("a present display_status must be armed; breakout and invalid bases are excluded", () => {
    render(() => (
      <NearTriggerRail
        hits={[
          makeHit({ id: 1, symbol: "ARMED", display_status: "armed", pct_to_trigger: -1.0 }),
          makeHit({ id: 2, symbol: "BROKE", display_status: "breakout", pct_to_trigger: 1.0 }),
          makeHit({ id: 3, symbol: "BAD", display_status: "invalid", pct_to_trigger: -1.0 }),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("near-trigger-count")).toHaveTextContent("1");
    expect(screen.getByTestId("near-trigger-chip-ARMED-falling_wedge")).toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-chip-BROKE-falling_wedge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("near-trigger-chip-BAD-falling_wedge")).not.toBeInTheDocument();
  });
});
