// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternGrid } from "./PatternGrid";

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: () => <div data-testid="mini-stub" />,
}));

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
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

const HITS = [
  makeHit({ id: 1, symbol: "AAA" }),
  makeHit({ id: 2, symbol: "BBB" }),
  makeHit({ id: 3, symbol: "CCC" }),
];

function cards(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-window-card]"));
}

function renderGrid(hits: PatternHitDTO[] = HITS, onSelect = vi.fn()) {
  render(() => (
    <UIProvider>
      <button type="button">before</button>
      <PatternGrid
        hits={hits}
        onSelect={onSelect}
        onExpand={vi.fn()}
        onShowMembers={vi.fn()}
        onSymbolOpen={vi.fn()}
      />
    </UIProvider>
  ));
  return onSelect;
}

describe("PatternGrid keyboard navigation", () => {
  afterEach(() => cleanup());

  test("one roving tab stop: Tab enters the active card, arrows rove, Enter/Space activate", async () => {
    const user = userEvent.setup();
    const onSelect = renderGrid();

    expect(cards().map((card) => card.tabIndex)).toEqual([0, -1, -1]);
    expect(screen.getByRole("group", { name: "AAA Falling Wedge" })).toBe(cards()[0]);

    const before = screen.getByRole("button", { name: "before" });
    before.focus();
    await user.tab();
    expect(cards()[0]).toHaveFocus();

    // Only the active card's controls stay in the tab order, so Tab walks
    // within the active card instead of across every card's five controls.
    expect(screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge").tabIndex).toBe(0);
    expect(screen.getByTestId("patterns-card-details-toggle-BBB-falling_wedge").tabIndex).toBe(-1);
    await user.tab();
    expect(cards()[0].contains(document.activeElement)).toBe(true);

    cards()[0].focus();
    await user.keyboard("{ArrowRight}");
    expect(cards()[1]).toHaveFocus();
    expect(cards().map((card) => card.tabIndex)).toEqual([-1, 0, -1]);
    expect(screen.getByTestId("patterns-card-details-toggle-BBB-falling_wedge").tabIndex).toBe(0);
    expect(screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge").tabIndex).toBe(-1);

    await user.keyboard("{ArrowDown}");
    expect(cards()[2]).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(cards()[1]).toHaveFocus();
    await user.keyboard("{Home}");
    expect(cards()[0]).toHaveFocus();
    await user.keyboard("{End}");
    expect(cards()[2]).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(cards()[2]).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenLastCalledWith(HITS[2]);
    await user.keyboard(" ");
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  test("every card's Details is reachable by Tab and toggles with Enter; Escape returns to its toggle", async () => {
    const user = userEvent.setup();
    renderGrid();

    cards()[0].focus();
    for (let i = 0; i < HITS.length; i += 1) {
      if (i > 0) await user.keyboard("{ArrowRight}");
      expect(cards()[i]).toHaveFocus();
      const hit = HITS[i];
      const toggleId = `patterns-card-details-toggle-${hit.symbol}-${hit.pattern_id}`;
      const panelId = `patterns-card-details-${hit.symbol}-${hit.pattern_id}`;
      let guard = 0;
      while (document.activeElement?.getAttribute("data-testid") !== toggleId && guard < 8) {
        await user.tab();
        guard += 1;
      }
      expect(document.activeElement).toHaveAttribute("data-testid", toggleId);
      await user.keyboard("{Enter}");
      expect(screen.getByTestId(toggleId)).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByTestId(panelId)).not.toHaveAttribute("hidden");
      await user.keyboard("{Escape}");
      expect(screen.getByTestId(toggleId)).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByTestId(panelId)).toHaveAttribute("hidden");
      expect(screen.getByTestId(toggleId)).toHaveFocus();
      cards()[i].focus();
    }
  });

  test("Escape closes an open Details from another card control, and from the card wrapper", async () => {
    const user = userEvent.setup();
    renderGrid();
    const toggle = screen.getByTestId("patterns-card-details-toggle-AAA-falling_wedge");
    const expand = screen.getByTestId("patterns-card-expand-AAA-falling_wedge");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expand.focus();
    await user.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    cards()[0].focus();
    await user.keyboard("{Escape}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });

  test("a live update keeps focus in the focused card; removing it moves focus to a surviving card", async () => {
    const user = userEvent.setup();
    const [hits, setHits] = createSignal(HITS);
    render(() => (
      <UIProvider>
        <PatternGrid hits={hits()} onSelect={vi.fn()} />
      </UIProvider>
    ));

    const toggleId = "patterns-card-details-toggle-BBB-falling_wedge";
    const toggle = screen.getByTestId(toggleId);
    toggle.focus();
    await user.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    setHits([HITS[0], { ...HITS[1], confidence: 91 }, HITS[2]]);
    await Promise.resolve();
    expect(screen.getByTestId(toggleId)).toBe(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    setHits([HITS[0], HITS[2]]);
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toHaveAttribute("data-window-card");
    });
    expect(cards().filter((card) => card.tabIndex === 0)).toHaveLength(1);
  });
});
