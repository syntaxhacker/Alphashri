// @vitest-environment happy-dom
/**
 * Window probe for the results surfaces at the server's real cap: the card
 * grid (PatternGrid) and the list table (PatternListView), 1000 hits each.
 *
 * happy-dom has no layout, so geometry is stubbed: the results scroll region
 * reports a 600px viewport, the grid 1400px wide (4 columns of >=310px cards)
 * and every card 180px tall. Mounted counts, DOM node counts and spacer
 * heights are DOM facts; the poll count is observed with a MutationObserver.
 *
 * Recorded before grid row windowing (the grid mounted every hit):
 *   - grid first paint: 1000 cards / 53003 DOM nodes in the results region
 *   - grid after scrolling to the bottom: still 1000 cards / 53003 nodes
 *   - equal poll: 0 DOM writes (card identity already keeps rows stable)
 *   - list at 1000 hits: already windowed (TanStackTable `virtualize`):
 *     80 rows / 4998 nodes
 * After windowing:
 *   - grid at top / middle / end: 32 cards (8 rows x 4 columns) / 1700 nodes
 *   - scrolling to the end mounts S999 as the last card
 *   - equal poll: 0 DOM writes
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { GRID_ROW_WINDOW_BUDGET, PatternGrid } from "./PatternGrid";
import { PatternListView } from "./PatternListView";

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: () => <div data-testid="mini-stub" />,
}));

const GRID_HITS = 1000;
const CARD_HEIGHT = 180;
const GRID_WIDTH = 1400;
const VIEWPORT = 600;
/** 8 mounted rows x 4 columns: the grid's window budget at this width (600px
 *  viewport / 180px rows keeps the visible range under the budget). */
const WINDOW_CARDS = GRID_ROW_WINDOW_BUDGET * 4;

function makeHit(index: number): PatternHitDTO {
  return {
    id: index + 1,
    symbol: `S${index}`,
    name: `S${index} Ltd.`,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112,
    breakout_level: 112,
    target: 129,
    stop: 102,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
}

const makeHits = (count: number): PatternHitDTO[] => Array.from({ length: count }, (_, i) => makeHit(i));

async function frames(count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
  }
}

function stubScrollRegion(region: HTMLElement, viewport = VIEWPORT) {
  let top = 0;
  Object.defineProperty(region, "clientHeight", { configurable: true, get: () => viewport });
  Object.defineProperty(region, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  return {
    scrollTo(value: number) {
      top = value;
      fireEvent.scroll(region);
    },
  };
}

function stubCardRects(height = CARD_HEIGHT): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const card = this.closest?.("[data-window-card]");
    const h = card ? height : 0;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 0,
      bottom: h,
      width: 0,
      height: h,
      toJSON: () => ({}),
    } as DOMRect;
  });
}

function mountedCards(): string[] {
  const windowed = document.querySelectorAll("[data-window-card]");
  if (windowed.length > 0) return [...windowed].map((el) => el.getAttribute("data-window-card") ?? "");
  // Pre-windowing baseline: every intent wrapper mounts a card.
  return [...document.querySelectorAll('[data-testid^="patterns-card-intent-"]')].map(
    (el) => (el.getAttribute("data-testid") ?? "").replace("patterns-card-intent-", ""),
  );
}

function spacerHeight(testId: string): number {
  const spacer = screen.queryByTestId(testId);
  if (!spacer) return 0;
  return Number.parseFloat((spacer as HTMLElement).style.height || "0");
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("PatternGrid window probe (1000 hits)", () => {
  test("mounts a bounded window, reaches the last card and stays quiet on an equal poll", async () => {
    stubCardRects();
    const [hits, setHits] = createSignal(makeHits(GRID_HITS));
    const { container } = render(() => (
      <div data-scroll="vertical" data-testid="grid-scroll" tabIndex={0}>
        <PatternGrid hits={hits()} onSelect={vi.fn()} />
      </div>
    ));
    const region = screen.getByTestId("grid-scroll");
    const grid = screen.getByTestId("patterns-grid");
    Object.defineProperty(grid, "clientWidth", { configurable: true, get: () => GRID_WIDTH });
    const geometry = stubScrollRegion(region);
    fireEvent.scroll(region);
    await frames();

    const top = mountedCards();
    const nodesTop = container.querySelectorAll("*").length;
    const topSpacer = spacerHeight("patterns-grid-spacer-top");
    expect(topSpacer).toBe(0);

    // Equal poll: every DTO is a fresh object with the same content.
    const observer = new MutationObserver(() => {});
    observer.observe(grid, { subtree: true, childList: true, attributes: true, characterData: true });
    setHits((prev) => prev.map((hit) => ({ ...hit })));
    await frames();
    const equalPollWrites = observer.takeRecords().length;
    observer.disconnect();

    // Bottom: the same bounded set, shifted so the last row is mounted.
    geometry.scrollTo(GRID_HITS * CARD_HEIGHT);
    await frames();
    const end = mountedCards();
    const nodesEnd = container.querySelectorAll("*").length;
    const lastAtEnd = screen.queryByTestId("patterns-card-intent-S999-falling_wedge") !== null;
    const topSpacerEnd = spacerHeight("patterns-grid-spacer-top");
    const bottomSpacerEnd = spacerHeight("patterns-grid-spacer-bottom");
    const totalRows = Math.ceil(GRID_HITS / 4);

    process.stdout.write(
      `\n[grid-window-probe] hits=${GRID_HITS}` +
        `\n  top:      cards=${top.length} nodes=${nodesTop} topSpacer=${topSpacer}` +
        `\n  equalPollWrites=${equalPollWrites}` +
        `\n  end:      cards=${end.length} nodes=${nodesEnd} lastAtEnd=${lastAtEnd}` +
        ` topSpacer=${topSpacerEnd} bottomSpacer=${bottomSpacerEnd}\n`,
    );

    // Windowing contract.
    expect(top.length).toBeLessThanOrEqual(WINDOW_CARDS);
    expect(end.length).toBeLessThanOrEqual(WINDOW_CARDS);
    expect(lastAtEnd).toBe(true);
    expect(end[end.length - 1]).toBe("S999|1D|falling_wedge|2026-04-26|2026-09-26");
    expect(spacerHeight("patterns-grid-spacer-top")).toBe((totalRows - 8) * CARD_HEIGHT);
    expect(spacerHeight("patterns-grid-spacer-bottom")).toBe(0);
    expect(equalPollWrites).toBe(0);
  }, 180_000);

  test("a focused card hands focus to the scroll region when the window slides past it", async () => {
    stubCardRects();
    const { container } = render(() => (
      <div data-scroll="vertical" data-testid="grid-scroll" tabIndex={0}>
        <PatternGrid hits={makeHits(200)} onSelect={vi.fn()} />
      </div>
    ));
    const region = screen.getByTestId("grid-scroll");
    const grid = screen.getByTestId("patterns-grid");
    Object.defineProperty(grid, "clientWidth", { configurable: true, get: () => GRID_WIDTH });
    const geometry = stubScrollRegion(region);
    fireEvent.scroll(region);
    await frames();

    const firstCard = container.querySelector<HTMLElement>("[data-window-card]")!;
    const expand = firstCard.querySelector<HTMLElement>("button")!;
    expand.focus();
    fireEvent.focusIn(expand);
    expect(document.activeElement).toBe(expand);

    geometry.scrollTo(200 * CARD_HEIGHT);
    await frames();
    // The card unmounted; focus moved to the region instead of the body.
    expect(firstCard.isConnected).toBe(false);
    expect(document.activeElement).toBe(region);
  }, 180_000);
});

describe("PatternListView window probe (1000 hits)", () => {
  test("the list table mounts only its row window", async () => {
    const { container } = render(() => (
      <PatternListView hits={makeHits(GRID_HITS)} onSelect={vi.fn()} />
    ));
    await frames();
    const rows = document.querySelectorAll('tbody tr[data-row="stock"]').length;
    const nodes = container.querySelectorAll("*").length;
    process.stdout.write(`\n[list-window-probe] hits=${GRID_HITS} rows=${rows} nodes=${nodes}\n`);
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThanOrEqual(120);
  }, 180_000);
});
