// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { PatternListView } from "./PatternListView";
import type { PatternHitDTO } from "@/types/chartPatterns";

/**
 * Full header-click cycle, read from `table/sorting.ts` + `renderers.tsx`:
 * a new numeric column starts descending, a new text column ascending; every
 * further click on the same column flips direction — header clicks toggle
 * desc↔asc ONLY and never clear to no-sort (`enableSortingRemoval={false}`
 * in `PatternListView`, backed by the lifted hook's removal guard). This
 * deliberately replaces the table's former 3-state cycle (desc → asc →
 * cleared), which made a seeded sort vanish under a second click. Only the
 * primary sorter carries an arrow / aria-sort, so every step asserts header
 * state AND the rendered row order together — an indicator that disagrees
 * with the rows would fail here.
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

  test("numeric column: seeded desc → click asc → click desc → click asc (toggle-only, never cleared)", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);

    // Seeded by the rail sort: confidence desc is primary before any click.
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");

    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");

    // Formerly this click cleared the sorter (insertion order, no arrow);
    // the toggle-only contract flips back to descending instead.
    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");

    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");
  });

  test("text column: first click ascends, then toggles desc/asc (never clears)", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);
    expect(rowOrder()).toEqual(CONF_DESC);

    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Symbol", "ascending");

    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Symbol", "descending");

    // Formerly this click cleared Symbol and resurrected the seeded Score
    // sorter; toggle-only flips Symbol back to ascending instead.
    fireEvent.click(headerByText("Symbol"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Symbol", "ascending");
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

  test("seeded ascending numeric column (newest): clicks toggle desc/asc, never clear", () => {
    render(() => <PatternListView hits={HITS} sort="newest" onSelect={vi.fn()} />);

    // bars_ago asc seeded: CCC2, BBB5, AAA9.
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Age", "ascending");

    // Formerly the first click on a seeded-ascending column cleared the
    // sorter; toggle-only flips it to descending instead.
    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Age", "descending");

    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Age", "ascending");

    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Age", "descending");
  });

  test("unseeded distance column: first click takes the table's first-click direction, then toggles", () => {
    render(() => <PatternListView hits={HITS} sort="distance" onSelect={vi.fn()} />);
    // Distance seeds no header sort (client-ordered), so no indicator yet.
    expectIndicator(null, null);

    // Numeric first click descends (the table's descFirst rule)…
    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Age", "descending");

    // …and toggles thereafter, never back to the unseeded empty state.
    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["CCC", "BBB", "AAA"]);
    expectIndicator("Age", "ascending");

    fireEvent.click(headerByText("Age"));
    expect(rowOrder()).toEqual(["AAA", "BBB", "CCC"]);
    expectIndicator("Age", "descending");
  });

  test("keyboard: Enter and Space both flip the seeded sort (never clear)", () => {
    render(() => <PatternListView hits={HITS} sort="confidence" onSelect={vi.fn()} />);
    const score = headerByText("Score");

    fireEvent.keyDown(score, { key: "Enter" });
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");

    fireEvent.keyDown(score, { key: " " });
    expect(rowOrder()).toEqual(CONF_DESC);
    expectIndicator("Score", "descending");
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

  test("timeframe switch while mounted (new hits array) keeps the header sort and its arrow", () => {
    const [hits, setHits] = createSignal<PatternHitDTO[]>(HITS);
    render(() => <PatternListView hits={hits()} sort="confidence" onSelect={vi.fn()} />);
    fireEvent.click(headerByText("Score"));
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");

    // The 15m payload replaces the 1D rows; the component does not remount.
    setHits([
      hit({ id: 4, symbol: "EEE", confidence: 50, timeframe: "15m" }),
      hit({ id: 5, symbol: "DDD", confidence: 10, timeframe: "15m" }),
    ]);
    expect(rowOrder()).toEqual(["DDD", "EEE"]);
    expectIndicator("Score", "ascending");
  });

  test("controlled sort lifted by the owner survives unmount/remount (empty-timeframe gap)", () => {
    // Mirrors the page: the owner signal outlives PatternListView, which a
    // timeframe switch unmounts while its placeholder owns the surface.
    const [sorting, setSorting] = createSignal<{ id: string; desc: boolean }[]>([
      { id: "confidence", desc: true },
    ]);
    const view = () => (
      <PatternListView
        hits={HITS}
        sort="confidence"
        sorting={sorting()}
        onSortingChange={(next) => setSorting(next)}
        onSelect={vi.fn()}
      />
    );
    const first = render(view);
    fireEvent.click(headerByText("Score"));
    expect(sorting()).toEqual([{ id: "confidence", desc: false }]);
    expect(rowOrder()).toEqual(CONF_ASC);
    // A second click toggles back to desc — the controlled owner never sees
    // an empty (cleared) sort from this table.
    fireEvent.click(headerByText("Score"));
    expect(sorting()).toEqual([{ id: "confidence", desc: true }]);
    expect(rowOrder()).toEqual(CONF_DESC);
    fireEvent.click(headerByText("Score"));
    expect(sorting()).toEqual([{ id: "confidence", desc: false }]);
    expect(rowOrder()).toEqual(CONF_ASC);
    first.unmount();

    render(view);
    expect(rowOrder()).toEqual(CONF_ASC);
    expectIndicator("Score", "ascending");
  });
});
