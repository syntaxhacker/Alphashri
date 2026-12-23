// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import type { LiveLoopStatus, PatternHitDTO } from "@/state/chartPatterns";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";

function makeModel(overrides: Partial<ResultsPlaceholderModel> = {}): ResultsPlaceholderModel {
  return {
    scanActive: () => false,
    job: () => null,
    scanning: () => false,
    universe: () => "live",
    timeframe: () => "5m",
    emptyCustom: () => false,
    activeChips: () => [],
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    scan: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

function hit(symbol: string, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol,
    name: null,
    timeframe: "5m",
    pattern_id: "bull_flag",
    pattern_name: "Bull Flag",
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: null,
    confidence: 80,
    start_date: "2026-12-20",
    end_date: "2026-12-23",
    start_price: 100,
    end_price: 101,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  } as PatternHitDTO;
}

function renderLive(
  status: LiveLoopStatus | null,
  hits: PatternHitDTO[] = [],
) {
  return render(() => (
    <ResultsPlaceholder
      model={makeModel({
        liveStatus: () => status,
        liveFallbackHits: () => hits,
      })}
      loading={false}
    />
  ));
}

describe("Live placeholder states", () => {
  afterEach(() => cleanup());

  test("a paused seed shows the reason and the read-only stored fallback", async () => {
    renderLive(
      {
        enabled: true,
        seed_pause_reason: "api_budget_reserve",
        seeded_symbols: 120,
        total_symbols: 501,
      },
      [hit("AAA"), hit("BBB")],
    );

    const empty = screen.getByTestId("patterns-empty");
    expect(empty).toHaveTextContent("Live seeding is waiting for API budget");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "API budget reserve reached · 120 / 501 symbols seeded",
    );
    expect(empty).not.toHaveTextContent("Waiting for live hits");

    const fallback = screen.getByTestId("patterns-live-fallback");
    // LiveHitsFeed is code-split, so its rows resolve after the chunk loads.
    expect(await screen.findAllByTestId("patterns-live-fallback-row")).toHaveLength(2);
    expect(fallback).toHaveTextContent("AAA");
    expect(fallback).toHaveTextContent("Bull Flag");
    // The stored-hits fallback has no scan/chart action, only one disclosure
    // toggle per row (collapsed until the user expands it).
    const toggles = within(fallback).getAllByRole("button");
    expect(toggles).toHaveLength(2);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");
  });

  test("a disabled live loop explains the kill switch and still lists stored hits", async () => {
    renderLive({ enabled: false }, [hit("CCC")]);
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("Live Intraday is off");
    await screen.findByTestId("patterns-live-fallback-row");
    expect(screen.getByTestId("patterns-live-fallback")).toHaveTextContent("CCC");
  });

  test("a waiting loop keeps the old copy and hides the fallback", () => {
    renderLive(null, [hit("AAA")]);
    const empty = screen.getByTestId("patterns-empty");
    expect(empty).toHaveTextContent("Waiting for live hits");
    expect(empty).toHaveTextContent("Live Intraday updates automatically during market hours.");
    expect(screen.queryByTestId("patterns-live-fallback")).not.toBeInTheDocument();
  });

  test("a paused loop with no stored hits renders no fallback block", () => {
    renderLive({ seed_pause_reason: "api_budget_exhausted" });
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("Live seeding paused");
    expect(screen.queryByTestId("patterns-live-fallback")).not.toBeInTheDocument();
  });
});
