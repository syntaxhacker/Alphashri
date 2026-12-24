// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternNarrowResults } from "./PatternNarrowResults";

const PROBE: PatternHitDTO = {
  id: 987654,
  symbol: "ZZPRO",
  name: "Zzprobe Distinctive Co Ltd",
  timeframe: "15m",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  family: "continuation",
  direction: "bearish",
  status: "forming",
  quality: "textbook",
  confidence: 87.346,
  start_date: "2026-01-15",
  end_date: "2026-09-26T04:05:00Z",
  start_price: 1111.111,
  end_price: 2222.222,
  bars_ago: 3,
  volume_confirmed: true,
  base_days: 97,
  range_pos: 68.4,
  last_close: 2345.6789,
  day_change_pct: -3.4567,
  trendlines: [],
  notes: "",
};

describe("PatternNarrowResults crafted row", () => {
  afterEach(() => cleanup());

  test("shows the timeframe with the pattern and formatted score/pos/change/price", () => {
    render(() => <PatternNarrowResults hits={[PROBE]} onSelect={vi.fn()} />);
    const suffix = "ZZPRO-consolidation-987654";
    expect(screen.getByTestId(`patterns-narrow-pattern-${suffix}`)).toHaveTextContent(
      "Consolidation · 15m",
    );
    expect(screen.getByTestId(`patterns-narrow-score-${suffix}`)).toHaveTextContent("87.3%");
    expect(screen.getByTestId(`patterns-narrow-pos-${suffix}`)).toHaveTextContent("68%");
    expect(screen.getByTestId(`patterns-narrow-chg-${suffix}`)).toHaveTextContent("-3.46%");
    expect(screen.getByText("₹2345.68")).toBeInTheDocument();
    expect(screen.getByText("▼")).toBeInTheDocument();
  });

  test("scroll region is a labelled tab stop and direction rides sr-only text, not aria-label on a span", () => {
    render(() => <PatternNarrowResults hits={[PROBE]} onSelect={vi.fn()} />);
    const region = screen.getByTestId("patterns-narrow-results");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("aria-label", "Pattern results");
    expect(region).toHaveAttribute("tabindex", "0");

    const glyph = screen.getByText("▼");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(glyph.parentElement).not.toHaveAttribute("aria-label");
    expect(glyph.parentElement?.querySelector(".sr-only")).toHaveTextContent("Bearish");
    expect(glyph.parentElement?.getAttribute("title")).toBe("Bearish");
  });
});
