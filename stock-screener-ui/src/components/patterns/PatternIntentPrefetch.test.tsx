// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: () => <div data-testid="mini-stub" />,
}));

import { afterEach, describe, expect, test, vi } from "vitest";
import type { JSX } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { SymbolDockContext, type SymbolDockApi } from "@/components/common/symbolDockContext";
import { PatternListView } from "./PatternListView";
import { PatternGrid } from "./PatternGrid";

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

function dockWith(prefetchChartModule: () => void): SymbolDockApi {
  return {
    preview: vi.fn(),
    endPreview: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    pinned: false,
    setOutlet: vi.fn(),
    prefetchChartModule,
  };
}

function renderWithDock(dock: SymbolDockApi, ui: () => JSX.Element) {
  return render(() => (
    <SymbolDockContext.Provider value={dock}>{ui()}</SymbolDockContext.Provider>
  ));
}

describe("pattern result intent prefetch", () => {
  afterEach(() => cleanup());

  test("list row hover warms the chart module and data once, not per pointer move", () => {
    const onChartPrefetch = vi.fn();
    const prefetchChartModule = vi.fn();
    renderWithDock(dockWith(prefetchChartModule), () => (
      <PatternListView hits={[makeHit()]} onSelect={vi.fn()} onChartPrefetch={onChartPrefetch} />
    ));
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");

    // No prefetch without intent.
    expect(prefetchChartModule).not.toHaveBeenCalled();
    expect(onChartPrefetch).not.toHaveBeenCalled();

    fireEvent.mouseEnter(row);
    expect(prefetchChartModule).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledWith("IRCON");

    // Moving within the row is not a new intent.
    fireEvent.mouseMove(row);
    fireEvent.mouseOver(row);
    expect(prefetchChartModule).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
  });

  test("list row focus warms the chart module and data", () => {
    const onChartPrefetch = vi.fn();
    const prefetchChartModule = vi.fn();
    renderWithDock(dockWith(prefetchChartModule), () => (
      <PatternListView hits={[makeHit()]} onSelect={vi.fn()} onChartPrefetch={onChartPrefetch} />
    ));

    fireEvent.focus(screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1"));
    expect(prefetchChartModule).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledWith("IRCON");
  });

  test("grid card hover warms the chart module and data once, not per pointer move", () => {
    const onChartPrefetch = vi.fn();
    const prefetchChartModule = vi.fn();
    renderWithDock(dockWith(prefetchChartModule), () => (
      <PatternGrid hits={[makeHit()]} onSelect={vi.fn()} onChartPrefetch={onChartPrefetch} />
    ));
    const card = screen.getByTestId("patterns-card-intent-IRCON-falling_wedge");

    expect(prefetchChartModule).not.toHaveBeenCalled();
    expect(onChartPrefetch).not.toHaveBeenCalled();

    fireEvent.mouseEnter(card);
    expect(prefetchChartModule).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledWith("IRCON");

    fireEvent.mouseMove(card);
    fireEvent.mouseOver(card);
    expect(prefetchChartModule).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
  });
});
