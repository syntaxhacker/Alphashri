// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  return mockSolidUi();
});

import { PatternNarrowResults } from "./PatternNarrowResults";
import { makeIRCONHit } from "./patternTestFixtures";

describe("PatternNarrowResults", () => {
  afterEach(() => cleanup());

  test("puts the pattern, score, position and change on the same row", () => {
    const hit = makeIRCONHit({
      last_close: 114.2,
      day_change_pct: 1.42,
      range_pos: 68,
    });
    render(() => <PatternNarrowResults hits={[hit]} onSelect={vi.fn()} />);

    const row = screen.getByTestId("patterns-narrow-result-IRCON-falling_wedge-1");
    expect(within(row).getByTestId("patterns-narrow-pattern-IRCON-falling_wedge-1")).toHaveTextContent(
      "Falling Wedge",
    );
    expect(within(row).getByTestId("patterns-narrow-score-IRCON-falling_wedge-1")).toHaveTextContent(
      "78.4",
    );
    // A reversal has no base position; legacy rows store 0.0.
    expect(within(row).getByTestId("patterns-narrow-pos-IRCON-falling_wedge-1")).toHaveTextContent(
      "—",
    );
    expect(within(row).getByTestId("patterns-narrow-chg-IRCON-falling_wedge-1")).toHaveTextContent(
      "+1.42%",
    );
  });

  test("shows — when the day change is missing instead of the pattern-window move", () => {
    const hit = makeIRCONHit({ day_change_pct: null, last_close: null });
    render(() => <PatternNarrowResults hits={[hit]} onSelect={vi.fn()} />);
    expect(
      screen.getByTestId("patterns-narrow-chg-IRCON-falling_wedge-1"),
    ).toHaveTextContent("—");
  });

  test("shows the real position for a consolidation base", () => {
    const hit = makeIRCONHit({
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      base_days: 80,
      range_pos: 68,
    });
    render(() => <PatternNarrowResults hits={[hit]} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-narrow-pos-IRCON-consolidation-1")).toHaveTextContent("68%");
  });

  test("renders the derived display status; a failed bullish hit shows FAILED/error", () => {
    const hit = makeIRCONHit({ status: "failed", direction: "bullish" });
    render(() => <PatternNarrowResults hits={[hit]} onSelect={vi.fn()} />);
    const status = screen.getByTestId("patterns-narrow-status-IRCON-falling_wedge-1");
    expect(status).toHaveTextContent("FAILED");
    expect(status).toHaveAttribute("data-tone", "error");
    // Direction stays a separate glyph.
    expect(screen.getByText("▲")).toBeInTheDocument();
  });

  test("consolidation inside its box shows ARMED, not the raw DB status", () => {
    const box = [
      [{ t: "2026-01-01", price: 110 }],
      [{ t: "2026-01-01", price: 100 }],
    ];
    const hit = makeIRCONHit({
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      base_days: 80,
      direction: "neutral",
      status: "forming",
      last_close: 105,
      trendlines: box,
    });
    render(() => <PatternNarrowResults hits={[hit]} onSelect={vi.fn()} />);
    const status = screen.getByTestId("patterns-narrow-status-IRCON-consolidation-1");
    expect(status).toHaveTextContent("ARMED");
    expect(status).toHaveAttribute("data-tone", "info");
  });

  test("renders a neutral no-candles marker when candles are missing", () => {
    render(() => <PatternNarrowResults hits={[makeIRCONHit()]} onSelect={vi.fn()} />);
    const marker = screen.getByTestId("patterns-narrow-no-chart-IRCON-falling_wedge-1");
    expect(marker).toHaveTextContent("No candles");
    expect(marker.getAttribute("title")).toMatch(/No candle data/);
    expect(marker.getAttribute("title")).not.toMatch(/failed to load/i);
  });

  test("keeps the full pattern name in the title when the badge truncates", () => {
    render(() => <PatternNarrowResults hits={[makeIRCONHit()]} onSelect={vi.fn()} />);
    const pattern = screen.getByTestId("patterns-narrow-pattern-IRCON-falling_wedge-1");
    expect(pattern.className).toContain("min-w-0");
    expect(pattern.className).toContain("truncate");
    expect(pattern.getAttribute("title")).toContain("Falling Wedge");
  });

  test("labels the score and position metrics for assistive tech", () => {
    render(() => <PatternNarrowResults hits={[makeIRCONHit()]} onSelect={vi.fn()} />);
    const score = screen.getByTestId("patterns-narrow-score-IRCON-falling_wedge-1");
    const pos = screen.getByTestId("patterns-narrow-pos-IRCON-falling_wedge-1");
    expect(score.title).toMatch(/confidence/i);
    expect(pos.title).toMatch(/price range/i);
  });

  test("selects the hit from the row", () => {
    const onSelect = vi.fn();
    render(() => <PatternNarrowResults hits={[makeIRCONHit()]} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId("patterns-narrow-result-IRCON-falling_wedge-1"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].symbol).toBe("IRCON");
  });
});
