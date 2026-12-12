// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { PatternListView } from "./PatternListView";
import type { PatternHitDTO } from "@/types/chartPatterns";

/**
 * Full header-click cycle, read from `table/sorting.ts` + `renderers.tsx`:
 * a new numeric column starts descending, a new text column ascending; the
 * next click flips; the click after that clears the sorter (removal is on by
 * default), resurrecting any secondary sorter as primary. Only the primary
 * sorter carries an arrow / aria-sort, so every step asserts header state
 * AND the rendered row order together — an indicator that disagrees with
 * the rows would fail here.
 */

function hit(overrides: Partial<PatternHitDTO> & { id: number }): PatternHitDTO {
  return {
    symbol: `SYM${overrides.id}`,
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    timeframe: "1D",
    status: "confirmed",
    direction: "bearish",
    quality: "strong",
    confidence: 70,
    bars_ago: 3,
    start_date: "2026-01-01",
    end_date: "2026-01-10",
    start_price: 100,
    end_price: 110,
    last_close: 110,
    range_pos: 50,
    to_52w_high: 5,
    ...overrides,
  } as PatternHitDTO;
}

// Insertion CCC,AAA,BBB — every sorted order below differs from insertion
// and from each other, so cleared/flipped/seeded states are distinguishable
// by row order alone. confidence: AAA90 BBB75 CCC60 · BO desc: BBB80 CCC50
// AAA10 · bars_ago: CCC2 BBB5 AAA9.
const HITS = [
  hit({ id: 1, symbol: "CCC", confidence: 60, breakout_score: 50, bars_ago: 2 }),
  hit({ id: 2, symbol: "AAA", confidence: 90, breakout_score: 10, bars_ago: 9 }),
  hit({ id: 3, symbol: "BBB", confidence: 75, breakout_score: 80, bars_ago: 5 }),
];

const INSERTION = ["CCC", "AAA", "BBB"];
const CONF_DESC = ["AAA", "BBB", "CCC"];
const CONF_ASC = ["CCC", "BBB", "AAA"];

function rowOrder(): string[] {
  return within(screen.getByTestId("patterns-list"))
    .getAllByRole("row")
    .map((r) => r.getAttribute("data-testid") ?? "")
    .filter((t) => t.startsWith("patterns-list-row-"))
    .map((t) => t.replace("patterns-list-row-", "").split("-")[0]);
}

function headerByText(label: string): HTMLElement {
  const found = within(screen.getByTestId("patterns-list"))
    .getAllByRole("columnheader")
    .find((h) => (h.textContent ?? "").trim().startsWith(label));
  expect(found, `header ${label}`).toBeDefined();
  return found!;
}

/** Exactly one header may claim the sort (or none, when cleared). */
function expectIndicator(label: string | null, aria: "ascending" | "descending" | null) {
  const headers = within(screen.getByTestId("patterns-list")).getAllByRole("columnheader");
  for (const h of headers) {
    const text = (h.textContent ?? "").trim();
    if (label && text.startsWith(label)) {
      expect(h, `${label} aria-sort`).toHaveAttribute("aria-sort", aria);
      expect(text, `${label} arrow`).toContain(aria === "descending" ? "▼" : "▲");
    } else {
      expect(h, `${text} must not claim a sort`).toHaveAttribute("aria-sort", "none");
      expect(text).not.toMatch(/[▲▼]/);
    }
  }
  if (!label) {
    for (const h of headers) {
      expect(h).toHaveAttribute("aria-sort", "none");
    }
  }
}

describe("PatternListView sort header cycle", () => {
  afterEach(() => cleanup());

  test("numeric column: seeded desc → click asc → click cleared (insertion) → click desc again", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);

    // Seeded by the rail sort: confidence desc is primary before any click.
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");

    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");

    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(INSERTION);
    expectIndicator(null, null);

    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");
  });

  test("text column: first click ascends, second descends, third clears and resurrects the seeded secondary", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);
    expect(rowOrder()).toEqual(CONF_DESC);

    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Symbol", "ascending");

    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Symbol", "descending");

    // Clearing Symbol promotes the still-present confidence sorter back to
    // primary — the indicator must move with the order, not vanish.
    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");
  });

  test("switching columns: new numeric column starts descending; re-clicking the demoted column flips it to primary ascending", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);

    fireEvent.click(headerByText("BO"));
    // BO desc: BBB80, CCC50, AAA10. Score is now secondary: no arrow/aria claim.
    expect(rowOrder()).toEqual(["BBB", "CCC", "AAA"]);
    expectIndicator("BO", "descending");

    fireEvent.click(headerByText("BO"));
    expect(rowOrder()).toEqual(["AAA", "CCC", "BBB"]);
    expectIndicator("BO", "ascending");

    // Score (secondary, desc) is clicked: it flips to asc and becomes primary.
    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");
  });

  test("seeded ascending numeric column (newest): first click clears, then descends, then ascends", () => {
    render(() => <PatternListView hits={HITS} sort="newest" onSelect={vi.fn()} />);

    // bars_ago asc seeded: CCC2, BBB5, AAA9.
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Age", "ascending");

    // The cycle step after ascending is removal — not a flip to descending.
    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(INSERTION);
    expectIndicator(null, null);

    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Age", "descending");

    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Age", "ascending");
  });

  test("keyboard: Enter flips the seeded sort and Space clears it", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);
    const score = headerByText("Score");

    fireEvent.keyDown(score, { key: "Enter" });
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");

    fireEvent.keyDown(score, { key: " " });
    expect(rowOrder()).toEqual(INSERTION);
    expectIndicator(null, null);
  });

  test("a numeric column with every value missing starts ascending on first click; the seeded secondary breaks the all-tie", () => {
    const noBo = HITS.map((h) => ({ ...h, breakout_score: undefined }) as PatternHitDTO);
    render(() => <PatternListView hits={noBo} sort="confidence" onSelect={vi.fn()} />);
    expect(rowOrder()).toEqual(CONF_DESC);

    fireEvent.click(headerByText("BO"));
    // descFirst sampling sees no numeric values and falls back to ascending.
    // Every BO comparison ties (all missing), so the secondary confidence
    // sorter underneath decides the painted order — unchanged from the seed.
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("BO", "ascending");
  });
});
