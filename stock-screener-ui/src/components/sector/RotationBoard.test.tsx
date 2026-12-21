// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import type { RotationPeriod, RotationRow } from "../../types/rotation";
import { ROTATION_BOARD_ROWS } from "@/stories/components/sector/fixtures";
import { RotationBoard } from "./RotationBoard";

const BASE_RETURNS: Record<RotationPeriod, number> = {
  "1D": 0,
  "1W": 0,
  "1M": 0,
  "3M": 0,
  "6M": 0,
  YTD: 0,
  "1Y": 0,
};

function makeRow(
  id: string,
  name: string,
  periodReturns: Partial<Record<RotationPeriod, number>>,
  overrides: Partial<RotationRow> = {},
): RotationRow {
  return {
    id,
    name,
    kind: "sector",
    category: name,
    members: 10,
    covered: 10,
    returns: { ...BASE_RETURNS, ...periodReturns },
    rs_1m: 5,
    rs_1w: 2,
    rs_pct: 50,
    mom_pct: 50,
    rank: 1,
    rank_delta: 0,
    breadth: 50,
    rel_volume: 1,
    quadrant: "leading",
    status: "neutral",
    top_movers: [],
    ...overrides,
  };
}

function renderBoard(
  rows: RotationRow[],
  period: RotationPeriod,
  selectedId: string | null = null,
  onSelect: (id: string) => void = () => {},
  extra?: {
    hiddenIds?: ReadonlySet<string>;
    onToggleVisible?: (id: string) => void;
  },
) {
  return render(
    () => (
      <RotationBoard
        rows={rows}
        selectedId={selectedId}
        onSelect={onSelect}
        period={period}
        hiddenIds={extra?.hiddenIds}
        onToggleVisible={extra?.onToggleVisible}
      />
    ),
    { wrapper: ({ children }) => <UIProvider>{children}</UIProvider> },
  );
}

function boardRowTestIds(): (string | null)[] {
  const board = screen.getByTestId("rotation-board");
  return within(board)
    .getAllByRole("button")
    .map((element) => element.getAttribute("data-testid"))
    .filter((testId) => testId?.startsWith("rotation-row-"));
}

describe("RotationBoard grouped default", () => {
  afterEach(() => {
    cleanup();
  });

  test("groups Leading→Improving→Weakening→Lagging with counts, Euclidean distance desc within group", () => {
    const rows = [
      makeRow("lag", "Lagging One", { "1M": 50 }, { quadrant: "lagging", rs_pct: 20, mom_pct: 20 }),
      makeRow("lead-near", "Lead Near", { "1M": 99 }, { quadrant: "leading", rs_pct: 55, mom_pct: 55 }),
      makeRow("weak", "Weak One", { "1M": 1 }, { quadrant: "weakening", rs_pct: 80, mom_pct: 40 }),
      makeRow("imp", "Improving One", { "1M": 2 }, { quadrant: "improving", rs_pct: 40, mom_pct: 80 }),
      makeRow("lead-far", "Lead Far", { "1M": -5 }, { quadrant: "leading", rs_pct: 90, mom_pct: 80 }),
    ];
    renderBoard(rows, "1M");

    // Grouped by quadrant (not by return: lead-near has the top return but
    // sits second within Leading by distance-from-centre).
    expect(boardRowTestIds()).toEqual([
      "rotation-row-lead-far",
      "rotation-row-lead-near",
      "rotation-row-imp",
      "rotation-row-weak",
      "rotation-row-lag",
    ]);
    // No position column: group headers + order imply placement.
    expect(document.querySelector('[data-testid^="rotation-board-pos-"]')).toBeNull();
    expect(screen.queryByTestId("rotation-board-header-pos")).not.toBeInTheDocument();

    expect(screen.getByTestId("rotation-board-group-leading")).toHaveTextContent("LEADING");
    expect(screen.getByTestId("rotation-board-group-leading")).toHaveTextContent("2");
    expect(screen.getByTestId("rotation-board-group-improving")).toHaveTextContent("1");
    expect(screen.getByTestId("rotation-board-group-weakening")).toHaveTextContent("1");
    expect(screen.getByTestId("rotation-board-group-lagging")).toHaveTextContent("1");
    const groupHeader = screen.getByTestId("rotation-board-group-leading");
    expect(groupHeader).toHaveClass("sticky");
    expect(groupHeader.getAttribute("style") ?? "").toContain("top:26px");
    // The within-group metric is discoverable from the header itself.
    expect(groupHeader).toHaveAttribute(
      "title",
      "Within-group order: Euclidean distance from centre (50, 50) — sqrt((RS−50)² + (Mom−50)²) — descending",
    );

    expect(screen.getByTestId("rotation-board")).toHaveAttribute("data-period", "1M");

    const returnHeader = screen.getByTestId("rotation-board-sort-return");
    expect(returnHeader).toHaveTextContent("Return 1M");
    expect(returnHeader).not.toHaveTextContent("↓");
    expect(returnHeader).toHaveAttribute("aria-label", "Return 1M — sort by return, descending");
    expect(returnHeader.getAttribute("data-sort-direction")).toBeNull();
    expect(returnHeader.getAttribute("title") ?? "").toContain("largest |return|");

    const deltaHeader = screen.getByTestId("rotation-board-sort-delta");
    expect(deltaHeader).toHaveAttribute(
      "title",
      "Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank.",
    );
    // Grouped mode labels the quadrant on the sticky group header, so the
    // per-row State column is not rendered at all.
    expect(screen.queryByTestId("rotation-board-header-state")).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid^="rotation-board-quadrant-"]')).toBeNull();
  });

  test("within-group order is Euclidean distance desc: Consumer (85,35) beats Retail (55,15)", () => {
    // Round-3 verifier pair, same quadrant: Consumer dist sqrt(35²+15²)=38.1
    // must lead Retail sqrt(5²+35²)=35.4 (input order is Retail-first on purpose).
    const rows = [
      makeRow("retail", "Retail Trade", { "1M": 3 }, { quadrant: "weakening", rs_pct: 55, mom_pct: 15 }),
      makeRow("consumer", "Consumer Non-Durables", { "1M": 2 }, { quadrant: "weakening", rs_pct: 85, mom_pct: 35 }),
    ];
    renderBoard(rows, "1M");
    expect(boardRowTestIds()).toEqual([
      "rotation-row-consumer",
      "rotation-row-retail",
    ]);
  });

  test("within-group distance ties break by name; non-finite percentiles sort last in group", () => {
    const rows = [
      makeRow("zeta", "Zeta Tie", { "1M": 1 }, { quadrant: "leading", rs_pct: 60, mom_pct: 60 }),
      makeRow("aardvark-nan", "Aardvark Missing", { "1M": 9 }, { quadrant: "leading", rs_pct: Number.NaN, mom_pct: 90 }),
      makeRow("alpha", "Alpha Tie", { "1M": 2 }, { quadrant: "leading", rs_pct: 60, mom_pct: 60 }),
      makeRow("centre", "Centre Row", { "1M": 3 }, { quadrant: "leading", rs_pct: 50, mom_pct: 50 }),
    ];
    renderBoard(rows, "1M");
    // Tie pair (both dist sqrt(200)) by name asc; centre row next; NaN row
    // last despite its alphabetically-first name and top return.
    expect(boardRowTestIds()).toEqual([
      "rotation-row-alpha",
      "rotation-row-zeta",
      "rotation-row-centre",
      "rotation-row-aardvark-nan",
    ]);
  });

  test("uses short visible header labels that fit, keeping full names in aria-label and title", () => {
    renderBoard([makeRow("a", "Alpha", { "1M": 1 })], "1M");

    expect(screen.queryByTestId("rotation-board-header-pos")).not.toBeInTheDocument();
    expect(screen.getByTestId("rotation-board-header-visible")).toHaveTextContent(
      "Show on rotation chart",
    );
    expect(screen.getByTestId("rotation-board-sort-group-label")).toHaveTextContent("Group");
    expect(screen.getByTestId("rotation-board-sort-delta-label").textContent).toBe("Δ");
    expect(screen.getByTestId("rotation-board-sort-return-label").textContent).toBe("Return 1M");
    // Short visible labels (round-3 truncation fix); full names stay in aria/title below.
    expect(screen.getByTestId("rotation-board-sort-rs-label").textContent).toBe("RS");
    expect(screen.getByTestId("rotation-board-sort-mom-label").textContent).toBe("Mom");
    // Label+glyph (≈29px "RS", ≈42px "Mom" incl. the 10px sort-arrow slot)
    // fits inside the RS/Mom track minimums, so headers cannot ellipsise.
    const headerMins = [
      ...screen.getByTestId("rotation-board-header").className.matchAll(/minmax\((\d+)px/g),
    ].map((m) => Number(m[1]));
    expect(headerMins[4]).toBeGreaterThan(29);
    expect(headerMins[5]).toBeGreaterThan(42);
    expect(headerMins[1]).toBeGreaterThanOrEqual(150);
    expect(screen.queryByTestId("rotation-board-header-state")).not.toBeInTheDocument();

    for (const key of ["group", "delta", "return", "rs", "mom"] as const) {
      expect(screen.getByTestId(`rotation-board-sort-${key}`).textContent).not.toContain("…");
    }

    const deltaHeader = screen.getByTestId("rotation-board-sort-delta");
    expect(deltaHeader).toHaveAttribute("aria-label", "Δ — sort by Δ rank, descending");
    expect(deltaHeader).toHaveAttribute(
      "title",
      "Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank.",
    );
    expect(screen.getByTestId("rotation-board-sort-rs")).toHaveAttribute(
      "aria-label",
      "RS — sort by RS percentile, descending",
    );
    expect(screen.getByTestId("rotation-board-sort-rs")).toHaveAttribute("title", "RS percentile");
    expect(screen.getByTestId("rotation-board-sort-mom")).toHaveAttribute(
      "aria-label",
      "Mom — sort by momentum percentile, descending",
    );
    expect(screen.getByTestId("rotation-board-sort-mom")).toHaveAttribute(
      "title",
      "Momentum percentile",
    );
  });

  test("re-sorts and repaints when the period prop changes and resets any column sort to grouped", async () => {
    const rows = [
      makeRow("a", "Alpha", { "1W": -2, "1M": 12 }, { rs_pct: 60, mom_pct: 60 }),
      makeRow("b", "Bravo", { "1W": 4, "1M": 2 }, { rs_pct: 90, mom_pct: 90 }),
    ];
    const [period, setPeriod] = createSignal<RotationPeriod>("1W");
    render(
      () => (
        <RotationBoard rows={rows} selectedId={null} onSelect={() => {}} period={period()} />
      ),
      { wrapper: ({ children }) => <UIProvider>{children}</UIProvider> },
    );

    // Grouped: Bravo is further from centre, so it leads regardless of 1W return.
    expect(boardRowTestIds()).toEqual(["rotation-row-b", "rotation-row-a"]);
    expect(screen.getByTestId("rotation-board-value-b")).toHaveTextContent("+4.0%");
    expect(screen.getByTestId("rotation-board-value-a")).toHaveTextContent("-2.0%");

    // An explicit column sort flattens the groups.
    fireEvent.click(screen.getByTestId("rotation-board-sort-group"));
    expect(boardRowTestIds()).toEqual(["rotation-row-a", "rotation-row-b"]);
    expect(screen.queryByTestId("rotation-board-group-leading")).not.toBeInTheDocument();

    setPeriod("1M");
    await waitFor(() =>
      expect(boardRowTestIds()).toEqual(["rotation-row-b", "rotation-row-a"]),
    );
    expect(screen.getByTestId("rotation-board-value-a")).toHaveTextContent("+12.0%");
    expect(screen.getByTestId("rotation-board-value-b")).toHaveTextContent("+2.0%");
    expect(screen.getByTestId("rotation-board-bar-a")).toHaveAttribute("data-width", "50");
    const returnHeader = screen.getByTestId("rotation-board-sort-return");
    expect(returnHeader).toHaveTextContent("Return 1M");
    expect(returnHeader).not.toHaveTextContent("↓");
    expect(returnHeader).toHaveAttribute("aria-label", "Return 1M — sort by return, descending");
    expect(screen.getByTestId("rotation-board-sort-group")).toHaveAttribute(
      "aria-label",
      "Group — sort by group, ascending",
    );
    expect(screen.getByTestId("rotation-board-sort-group")).not.toHaveTextContent("↑");
    expect(screen.getByTestId("rotation-board-sort-group")).not.toHaveTextContent("↓");
    expect(screen.getByTestId("rotation-board-group-leading")).toBeInTheDocument();
  });

  test("cycles the Return header desc -> asc -> grouped default, hiding group headers while sorted", () => {
    const rows = [
      makeRow("a", "Alpha", { "1M": -2 }),
      makeRow("b", "Bravo", { "1M": 4 }),
      makeRow("c", "Charlie", { "1M": 0 }),
    ];
    renderBoard(rows, "1M");
    const header = screen.getByTestId("rotation-board-sort-return");

    // Grouped default: all leading at the centre, distance tie -> name asc.
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);

    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-b",
      "rotation-row-c",
      "rotation-row-a",
    ]);
    expect(header).toHaveTextContent("↓");
    expect(header).toHaveAttribute("aria-label", "Return 1M — sort by return, descending");
    expect(screen.queryByTestId("rotation-board-group-leading")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-board-pos-b")).not.toBeInTheDocument();

    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-c",
      "rotation-row-b",
    ]);
    expect(header).toHaveTextContent("↑");
    expect(header).toHaveAttribute("aria-label", "Return 1M — sort by return, ascending");

    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(header).not.toHaveTextContent("↑");
    expect(header).not.toHaveTextContent("↓");
    expect(header).toHaveAttribute("aria-label", "Return 1M — sort by return, descending");
    expect(screen.getByTestId("rotation-board-group-leading")).toBeInTheDocument();
  });

  test("sorts by Δ rank and by Group alphabetically through their cycles back to grouped", () => {
    const rows = [
      makeRow("c", "Charlie", { "1M": 3 }, { rank_delta: -3 }),
      makeRow("a", "Alpha", { "1M": 2 }, { rank_delta: 4 }),
      makeRow("b", "Bravo", { "1M": 1 }, { rank_delta: 0 }),
    ];
    renderBoard(rows, "1M");

    const deltaHeader = screen.getByTestId("rotation-board-sort-delta");
    fireEvent.click(deltaHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(deltaHeader).toHaveTextContent("↓");

    fireEvent.click(deltaHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-a",
    ]);
    expect(deltaHeader).toHaveTextContent("↑");

    fireEvent.click(deltaHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(deltaHeader).not.toHaveTextContent("↑");
    expect(screen.getByTestId("rotation-board-group-leading")).toBeInTheDocument();

    const groupHeader = screen.getByTestId("rotation-board-sort-group");
    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(groupHeader).toHaveTextContent("↑");
    expect(groupHeader).toHaveAttribute("aria-label", "Group — sort by group, ascending");
    expect(screen.queryByTestId("rotation-board-group-leading")).not.toBeInTheDocument();

    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-a",
    ]);
    expect(groupHeader).toHaveTextContent("↓");

    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(groupHeader).not.toHaveTextContent("↑");
    expect(groupHeader).not.toHaveTextContent("↓");
    expect(screen.getByTestId("rotation-board-group-leading")).toBeInTheDocument();
  });

  test("sorts by RS and Mom percentiles, with non-finite last in both directions", () => {
    const rows = [
      makeRow("a", "Alpha", { "1M": 3 }, { rs_pct: 10, mom_pct: 90 }),
      makeRow("b", "Bravo", { "1M": 2 }, { rs_pct: 90, mom_pct: 10 }),
      makeRow("c", "Charlie", { "1M": 1 }, { rs_pct: 50, mom_pct: 50 }),
      makeRow("d", "Delta", { "1M": 0 }, { rs_pct: Number.NaN, mom_pct: 0 }),
    ];
    renderBoard(rows, "1M");

    const rsHeader = screen.getByTestId("rotation-board-sort-rs");
    fireEvent.click(rsHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-b",
      "rotation-row-c",
      "rotation-row-a",
      "rotation-row-d",
    ]);
    expect(rsHeader).toHaveAttribute("aria-label", "RS — sort by RS percentile, descending");

    fireEvent.click(rsHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-d",
    ]);
    expect(rsHeader).toHaveTextContent("↑");

    const momHeader = screen.getByTestId("rotation-board-sort-mom");
    fireEvent.click(momHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-d",
    ]);
    expect(momHeader).toHaveTextContent("↓");
    expect(momHeader).toHaveAttribute("aria-label", "Mom — sort by momentum percentile, descending");
  });

  test("breaks return ties by name ascending once the Return column is sorted", () => {
    const rows = [
      makeRow("c", "Charlie", { "1M": 5 }),
      makeRow("a", "Alpha", { "1M": 5 }),
      makeRow("b", "Bravo", { "1M": 5 }),
    ];
    renderBoard(rows, "1M");
    const header = screen.getByTestId("rotation-board-sort-return");
    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(header).toHaveTextContent("↓");
  });

  test("keeps non-finite period returns last in both return directions", () => {
    const rows = [
      makeRow("nan", "Missing", { "1M": Number.NaN }),
      makeRow("pos", "Positive", { "1M": 5 }),
      makeRow("neg", "Negative", { "1M": -5 }),
    ];
    renderBoard(rows, "1M");
    // Grouped default first: centre-distance tie -> name asc.
    expect(boardRowTestIds()).toEqual([
      "rotation-row-nan",
      "rotation-row-neg",
      "rotation-row-pos",
    ]);

    fireEvent.click(screen.getByTestId("rotation-board-sort-return"));
    expect(boardRowTestIds()).toEqual([
      "rotation-row-pos",
      "rotation-row-neg",
      "rotation-row-nan",
    ]);

    fireEvent.click(screen.getByTestId("rotation-board-sort-return"));
    expect(boardRowTestIds()).toEqual([
      "rotation-row-neg",
      "rotation-row-pos",
      "rotation-row-nan",
    ]);
  });

  test("renders the single quadrant chip (alpha 0.18), delta glyphs and the exact row aria-label", () => {
    const rows = [
      makeRow(
        "tech",
        "Technology",
        { "1M": 8.8 },
        {
          quadrant: "leading",
          status: "booming",
          rank_delta: 4,
          rs_pct: 82,
          mom_pct: 74,
          covered: 80,
          members: 88,
          breadth: 72,
        },
      ),
      makeRow(
        "lag",
        "Utilities",
        { "1M": -4 },
        { quadrant: "lagging", status: "dumping", rank_delta: -3 },
      ),
      makeRow(
        "flat",
        "Materials",
        { "1M": 0 },
        { quadrant: "improving", status: "neutral", rank_delta: 0 },
      ),
    ];
    renderBoard(rows, "1M", "tech");

    // Grouped rows already carry the quadrant on their sticky group header;
    // the chip is the flat-mode State column, so sorting brings it back.
    expect(screen.queryByTestId("rotation-board-quadrant-tech")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("rotation-board-sort-rs"));

    const quadrant = screen.getByTestId("rotation-board-quadrant-tech");
    expect(quadrant).toHaveAttribute("data-quadrant", "leading");
    expect(quadrant).toHaveTextContent("LEADING");
    expect(quadrant.getAttribute("style") ?? "").toContain("rgba(");
    expect(quadrant.getAttribute("style") ?? "").toContain("0.18");

    // Exactly one chip per row: no status chip anywhere on the board.
    expect(document.querySelectorAll('[data-testid^="rotation-board-status-"]')).toHaveLength(0);
    expect(screen.getByTestId("rotation-board-quadrant-lag")).toHaveAttribute(
      "data-quadrant",
      "lagging",
    );
    expect(screen.getByTestId("rotation-board-quadrant-lag")).toHaveTextContent("LAGGING");
    expect(screen.getByTestId("rotation-board-quadrant-flat")).toHaveTextContent("IMPROVING");

    expect(screen.getByTestId("rotation-board-delta-tech")).toHaveTextContent("▲+4");
    expect(screen.getByTestId("rotation-board-delta-lag")).toHaveTextContent("▼−3");
    expect(screen.getByTestId("rotation-board-delta-flat")).toHaveTextContent("─0");

    const techRow = screen.getByTestId("rotation-row-tech");
    expect(techRow).toHaveAttribute(
      "aria-label",
      "Technology ▲+4 +8.8% 82 74 LEADING, LEADING quadrant, 1M return +8.8%, RS percentile 82, momentum percentile 74, rank change +4, 80 of 88 members covered, breadth 72%",
    );
    expect(screen.getByTestId("rotation-row-lag").getAttribute("aria-label") ?? "").not.toContain(
      "DUMPING",
    );
  });

  test("RS and Mom are plain mono numbers — no percentile tracks, ticks or markers", () => {
    const rows = [
      makeRow("zero", "Zero", { "1M": 4 }, { rs_pct: 0, mom_pct: 100 }),
      makeRow("mid", "Mid", { "1M": 3 }, { rs_pct: 50, mom_pct: 50 }),
      makeRow("top", "Top", { "1M": 2 }, { rs_pct: 100, mom_pct: 0 }),
      makeRow("nan", "Missing", { "1M": 1 }, { rs_pct: Number.NaN, mom_pct: Number.NaN }),
    ];
    renderBoard(rows, "1M");

    expect(screen.getByTestId("rotation-board-rs-zero")).toHaveTextContent("0");
    expect(screen.getByTestId("rotation-board-mom-zero")).toHaveTextContent("100");
    expect(screen.getByTestId("rotation-board-rs-mid")).toHaveTextContent("50");
    expect(screen.getByTestId("rotation-board-rs-top")).toHaveTextContent("100");
    expect(screen.getByTestId("rotation-board-rs-nan")).toHaveTextContent("—");
    expect(screen.getByTestId("rotation-board-mom-nan")).toHaveTextContent("—");

    const board = screen.getByTestId("rotation-board");
    expect(board.querySelector('[data-testid$="-track"]')).toBeNull();
    expect(board.querySelector('[data-testid$="-marker"]')).toBeNull();
    expect(board.querySelector('[data-testid$="-tick"]')).toBeNull();
    expect(board.querySelector('[data-testid$="-value"]')).toBeNull();
  });

  test("drops status and the 1D/1W/1M, raw RS and breadth micros from visible text", () => {
    const row = makeRow(
      "tech",
      "Technology",
      { "1D": 1.1, "1W": 2.2, "1M": 8.8 },
      { rank_delta: 4, breadth: 72, rs_1m: 9.1, status: "booming", covered: 7, members: 10 },
    );
    renderBoard([row], "1M", "tech");
    // The quadrant chip is the flat-mode State column; grouped mode names the
    // quadrant on the sticky group header instead.
    fireEvent.click(screen.getByTestId("rotation-board-sort-return"));

    const rowElement = screen.getByTestId("rotation-row-tech");
    expect(screen.queryByTestId("rotation-board-rank-tech")).toBeNull();
    expect(screen.queryByTestId("rotation-board-pos-tech")).not.toBeInTheDocument();
    expect(rowElement).toHaveTextContent("Technology");
    // Round-4: no visible covered suffix; counts live in title + aria-label.
    expect(rowElement.textContent).not.toContain("stocks");
    expect(screen.getByTestId("rotation-board-name-tech")).toHaveAttribute(
      "title",
      "Technology · Leading · 7 of 10 members",
    );
    expect(rowElement.getAttribute("aria-label") ?? "").toContain("7 of 10 members covered");
    expect(rowElement).toHaveTextContent("LEADING");
    expect(rowElement).toHaveTextContent("+8.8%");
    expect(rowElement.textContent).not.toContain("BOOM");
    expect(rowElement.textContent).not.toContain("+1.1%");
    expect(rowElement.textContent).not.toContain("+2.2%");
    expect(rowElement.textContent).not.toContain("9.10");
    expect(rowElement.textContent).not.toContain("72%");
    expect(rowElement.textContent?.toLowerCase()).not.toContain("breadth");

    expect(rowElement.querySelector("table")).toBeNull();
    expect(rowElement.querySelector('[role="table"]')).toBeNull();
  });

  test("draws signed bars from the centre line, with zero as the tick only", () => {
    const rows = [
      makeRow("pos", "Positive", { "1M": 10 }),
      makeRow("neg", "Negative", { "1M": -5 }),
      makeRow("flat", "Flat", { "1M": 0 }),
    ];
    renderBoard(rows, "1M");

    const positive = screen.getByTestId("rotation-board-bar-pos");
    expect(positive).toHaveAttribute("data-negative", "false");
    expect(positive).toHaveAttribute("data-width", "50");
    expect(positive).toHaveClass("w-[56px]");

    const negative = screen.getByTestId("rotation-board-bar-neg");
    expect(negative).toHaveAttribute("data-negative", "true");
    expect(negative).toHaveAttribute("data-width", "25");
    const negativeFill = negative.querySelectorAll("span")[1]!;
    expect(negativeFill.getAttribute("style") ?? "").toContain("left: 25%");

    const flat = screen.getByTestId("rotation-board-bar-flat");
    expect(flat).toHaveAttribute("data-width", "0");
    expect(flat).toHaveAttribute("data-zero", "true");
    expect(flat.querySelectorAll("span")).toHaveLength(1);
  });

  test("renders zero returns with no plus and neutral ink/bar", () => {
    const flat = makeRow(
      "flat",
      "Flat",
      { "1D": 0, "1W": 0, "1M": 0 },
      { rs_1m: 0, rank_delta: 0, breadth: 50 },
    );
    renderBoard([flat], "1M");

    const value = screen.getByTestId("rotation-board-value-flat");
    expect(value).toHaveTextContent("0.0%");
    expect(value).not.toHaveTextContent("+0.0%");
    expect(value).not.toHaveClass("text-fin-positive");
    expect(value).toHaveClass("text-fin-text-muted");

    const row = screen.getByTestId("rotation-row-flat");
    expect(within(row).getAllByText("0.0%")).toHaveLength(1);

    const bar = screen.getByTestId("rotation-board-bar-flat");
    expect(bar).toHaveAttribute("data-zero", "true");
    expect(bar).toHaveAttribute("data-width", "0");
    expect(bar.querySelectorAll("span")).toHaveLength(1);
  });

  test("keeps rows ~28px single-line inside a labelled sticky-header scroller, no scroll cue", () => {
    const rows = Array.from({ length: 8 }, (_, index) =>
      makeRow(`r${index}`, `Row ${index}`, { "1M": 8 - index }),
    );
    renderBoard(rows, "1M");

    const scroller = screen.getByTestId("rotation-board-scroller");
    expect(scroller).toHaveClass("overflow-y-auto");
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller).toHaveAttribute("role", "region");
    expect(scroller).toHaveAttribute("aria-label", "Rotation board");
    expect(scroller.getAttribute("style") ?? "").toContain("scrollbar-width:thin");
    expect(screen.queryByTestId("rotation-board-scroll-cue")).not.toBeInTheDocument();

    const header = screen.getByTestId("rotation-board-header");
    expect(header).toHaveClass("sticky");
    expect(header).toHaveClass("top-0");
    expect(header).toHaveClass("bg-fin-surface");
    expect(header).toHaveClass("h-[26px]");
    expect(header.className).toContain("minmax(16px,20px)");
    expect(header.className).toContain("minmax(150px,1fr)");
    expect(header.className).toContain("minmax(92px,104px)");
    expect(header.className).toContain("minmax(40px,44px)");
    expect(header.className).toContain("minmax(52px,56px)");
    // Grouped mode drops the State track: the sticky group header names it.
    expect(header.className).not.toContain("minmax(62px,78px)");
    // Round-4 truncation budget: grouped track minimums + 2px gaps + 4px side
    // padding must fit a 460px panel inner width so Group never falls below
    // 150px, while RS/Mom minimums (40/52) leave label+glyph room at their
    // maxes. The State track returns only in flat (sorted) mode.
    const mins = [...header.className.matchAll(/minmax\((\d+)px/g)].map((m) => Number(m[1]));
    expect(mins).toEqual([16, 150, 28, 92, 40, 52]);
    expect(mins.reduce((sum, min) => sum + min, 0) + (mins.length - 1) * 2 + 8).toBeLessThanOrEqual(
      460,
    );
    expect(header).toHaveClass("gap-x-[2px]");
    expect(header).toHaveClass("px-[4px]");

    fireEvent.click(screen.getByTestId("rotation-board-sort-return"));
    expect(header.className).toContain("minmax(62px,78px)");
    expect(screen.getByTestId("rotation-board-header-state")).toHaveTextContent("State");

    const first = screen.getByTestId("rotation-row-r0");
    // Row box (height/padding) lives on the outer container; focus ring on the select button.
    expect(first.parentElement).toHaveClass("min-h-[28px]");
    expect(first.parentElement).toHaveClass("py-[1px]");
    expect(first.parentElement).toHaveClass("px-[4px]");
    expect(first).toHaveClass("focus-visible:outline-fin-primary");
    expect(first).toHaveClass("focus-visible:outline-offset-[-2px]");
  });

  test("truncates a long group name with the category/quadrant/members title", () => {
    const row = makeRow(
      "long",
      "International Consolidated Holdings And Diversified Services",
      { "1M": 2 },
      { category: "Diversified Financials", quadrant: "weakening", members: 42, covered: 7 },
    );
    renderBoard([row], "1M");

    const name = screen.getByTestId("rotation-board-name-long");
    expect(name).toHaveTextContent("International Consolidated Holdings And Diversified Services");
    expect(name).toHaveClass("truncate");
    // Round-4: no visible covered suffix anywhere on the row; the name is the
    // sole occupant of the Group cell with near-zero shrink (last to truncate).
    expect(name.className).toContain("[flex-shrink:0.05]");
    expect(screen.getByTestId("rotation-row-long").textContent).not.toContain("stocks");
    expect(name).toHaveAttribute(
      "title",
      "Diversified Financials · Weakening · 7 of 42 members",
    );
    expect(screen.getByTestId("rotation-row-long").getAttribute("aria-label") ?? "").toContain(
      "7 of 42 members covered",
    );
  });

  test("shows No groups for empty rows, with the header but no group headers", () => {
    renderBoard([], "1M");
    expect(screen.getByTestId("rotation-board")).toHaveTextContent("No groups");
    expect(screen.queryByTestId("rotation-board-header-state")).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid^="rotation-board-group-"]')).toBeNull();
  });

  test("click selects the group id exactly once", () => {
    const onSelect = vi.fn();
    renderBoard([makeRow("sector:energy", "Energy", { "1M": 2 })], "1M", null, onSelect);

    fireEvent.click(screen.getByTestId("rotation-row-sector:energy"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("sector:energy");
  });

  test("Enter and Space each select the group id exactly once", () => {
    const onSelect = vi.fn();
    renderBoard(
      [
        makeRow("sector:energy", "Energy", { "1M": 2 }),
        makeRow("sector:tech", "Technology", { "1M": 1 }),
      ],
      "1M",
      null,
      onSelect,
    );

    fireEvent.keyDown(screen.getByTestId("rotation-row-sector:energy"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith("sector:energy");

    fireEvent.keyDown(screen.getByTestId("rotation-row-sector:tech"), { key: " " });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith("sector:tech");
  });

  test("shows the selected row with a rail, tint and pressed state", () => {
    renderBoard(
      [
        makeRow("sector:energy", "Energy", { "1M": 2 }),
        makeRow("sector:tech", "Technology", { "1M": 1 }),
      ],
      "1M",
      "sector:tech",
    );

    const selected = screen.getByTestId("rotation-row-sector:tech");
    expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(selected).toHaveAttribute("data-active", "true");
    // Selection tint/rail paint the whole row container (button is a subgrid sibling of the checkbox).
    const style = selected.parentElement?.getAttribute("style") ?? "";
    expect(style).toContain("inset 2px");
    expect(style).toContain("rgba(");

    const other = screen.getByTestId("rotation-row-sector:energy");
    expect(other).toHaveAttribute("aria-pressed", "false");
    expect(other).not.toHaveAttribute("data-active");
  });

  test("scrolls an externally changed selection into view but not in-board clicks", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: scrollIntoView,
      writable: true,
      configurable: true,
    });
    try {
      const rows = [
        makeRow("sector:energy", "Energy", { "1M": 2 }),
        makeRow("sector:tech", "Technology", { "1M": 1 }),
      ];
      const [selectedId, setSelectedId] = createSignal<string | null>("sector:energy");
      render(
        () => (
          <RotationBoard
            rows={rows}
            selectedId={selectedId()}
            onSelect={(id) => setSelectedId(id)}
            period="1M"
          />
        ),
        { wrapper: ({ children }) => <UIProvider>{children}</UIProvider> },
      );

      scrollIntoView.mockClear();

      fireEvent.click(screen.getByTestId("rotation-row-sector:tech"));
      expect(selectedId()).toBe("sector:tech");
      expect(scrollIntoView).not.toHaveBeenCalled();

      setSelectedId("sector:energy");
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });
});

describe("RotationBoard RRG visibility checkboxes", () => {
  afterEach(() => {
    cleanup();
  });

  test("uncontrolled: toggling the checkbox hides the group without selecting the row", () => {
    const onSelect = vi.fn();
    renderBoard(
      [
        makeRow("a", "Alpha", { "1M": 2 }),
        makeRow("b", "Bravo", { "1M": 1 }),
      ],
      "1M",
      null,
      onSelect,
    );

    const checkbox = screen.getByTestId("rotation-board-visible-a") as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(checkbox).toHaveAttribute("aria-label", "Show Alpha on rotation chart");

    fireEvent.click(checkbox);
    expect(onSelect).not.toHaveBeenCalled();
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    expect(onSelect).not.toHaveBeenCalled();
    expect(checkbox.checked).toBe(true);
  });

  test("controlled: onToggleVisible fires with the row id and checked follows hiddenIds", async () => {
    const [hiddenIds, setHiddenIds] = createSignal<ReadonlySet<string>>(new Set());
    const onToggleVisible = vi.fn((id: string) =>
      setHiddenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    );
    const onSelect = vi.fn();
    render(
      () => (
        <RotationBoard
          rows={[
            makeRow("a", "Alpha", { "1M": 2 }),
            makeRow("b", "Bravo", { "1M": 1 }),
          ]}
          selectedId={null}
          onSelect={onSelect}
          period="1M"
          hiddenIds={hiddenIds()}
          onToggleVisible={onToggleVisible}
        />
      ),
      { wrapper: ({ children }) => <UIProvider>{children}</UIProvider> },
    );

    const checkbox = screen.getByTestId("rotation-board-visible-b") as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(onToggleVisible).toHaveBeenCalledTimes(1);
    expect(onToggleVisible).toHaveBeenCalledWith("b");
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(checkbox.checked).toBe(false));
    // The row itself stays on the board; only its RRG head/trail is hidden.
    expect(screen.getByTestId("rotation-row-b")).toBeInTheDocument();
  });
});

describe("RotationBoard conditional Heading/Travel columns", () => {
  const tp = (period: string, rs: number, momentum: number) => ({ period, rs, momentum });

  afterEach(() => {
    cleanup();
  });

  test("no trail data: Heading/Travel headers and cells are absent", () => {
    renderBoard([makeRow("a", "Alpha", { "1M": 1 })], "1M");
    expect(screen.queryByTestId("rotation-board-header-heading")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-board-header-travel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-board-heading-a")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-board-travel-a")).not.toBeInTheDocument();
  });

  test("trail data on any row switches both columns on, with heading glyphs and travel scaled to the max", () => {
    const rows = [
      makeRow(
        "ne",
        "North East",
        { "1M": 3 },
        {
          quadrant: "leading",
          rs_pct: 70,
          mom_pct: 70,
          trail: [tp("2026-11-06", 50, 50), tp("2026-11-13", 60, 60), tp("2026-11-20", 0, 0)],
        },
      ),
      makeRow(
        "east",
        "East",
        { "1M": 2 },
        {
          quadrant: "weakening",
          rs_pct: 55,
          mom_pct: 50,
          trail: [tp("2026-11-06", 50, 50), tp("2026-11-13", 52, 50), tp("2026-11-20", 0, 0)],
        },
      ),
      makeRow("plain", "Plain", { "1M": 1 }, { quadrant: "lagging", rs_pct: 40, mom_pct: 40 }),
    ];
    renderBoard(rows, "1M");

    expect(screen.getByTestId("rotation-board-header-heading")).toHaveTextContent("Heading");
    expect(screen.getByTestId("rotation-board-header-travel")).toHaveTextContent("Travel");

    // Last-segment compass: NE row moved (+10,+10); east row (+3,0) after head pinning.
    expect(screen.getByTestId("rotation-board-heading-ne")).toHaveTextContent("↗");
    expect(screen.getByTestId("rotation-board-heading-east")).toHaveTextContent("→");
    expect(screen.getByTestId("rotation-board-heading-plain")).toHaveTextContent("—");

    // Path lengths: NE = 2·√200 ≈ 28.3 (the max), east = 2+3 = 5 → 17.7%, plain = 0.
    expect(screen.getByTestId("rotation-board-travel-ne")).toHaveAttribute("data-pct", "100");
    expect(screen.getByTestId("rotation-board-travel-east")).toHaveAttribute("data-pct", "17.7");
    expect(screen.getByTestId("rotation-board-travel-plain")).toHaveAttribute("data-pct", "0");
  });
});

describe("RotationBoard axe structure (no nested interactive, label-in-name)", () => {
  afterEach(() => {
    cleanup();
  });

  test("row select button has no interactive descendants; the visibility checkbox is its sibling in the row container", () => {
    renderBoard(
      [makeRow("a", "Alpha", { "1M": 2 }), makeRow("b", "Bravo", { "1M": 1 })],
      "1M",
    );

    for (const id of ["a", "b"]) {
      const rowButton = screen.getByTestId(`rotation-row-${id}`);
      expect(rowButton.tagName).toBe("BUTTON");
      expect(
        rowButton.querySelectorAll('button, a, input, select, textarea, [tabindex]'),
      ).toHaveLength(0);
      const checkbox = screen.getByTestId(`rotation-board-visible-${id}`);
      expect(rowButton.contains(checkbox)).toBe(false);
      expect(rowButton.parentElement?.contains(checkbox)).toBe(true);
    }
  });

  test("every sort button accessible name starts with its visible label text", () => {
    renderBoard([makeRow("a", "Alpha", { "1M": 1 })], "1M");

    for (const key of ["group", "delta", "return", "rs", "mom"] as const) {
      const header = screen.getByTestId(`rotation-board-sort-${key}`);
      const visible = screen.getByTestId(`rotation-board-sort-${key}-label`).textContent ?? "";
      expect(visible.length).toBeGreaterThan(0);
      expect((header.getAttribute("aria-label") ?? "").startsWith(visible)).toBe(true);
    }
  });

  test("row accessible name starts with the visible name, delta, return, RS, Mom and quadrant chip sequence", () => {
    renderBoard(
      [
        makeRow(
          "tech",
          "Technology",
          { "1M": 8.8 },
          { quadrant: "leading", rank_delta: 4, rs_pct: 82, mom_pct: 74 },
        ),
      ],
      "1M",
    );
    // The chip only renders once sorting flattens the groups.
    fireEvent.click(screen.getByTestId("rotation-board-sort-return"));

    const row = screen.getByTestId("rotation-row-tech");
    expect(row.getAttribute("aria-label") ?? "").toMatch(
      /^Technology ▲\+4 \+8\.8% 82 74 LEADING, /,
    );
    expect((row.getAttribute("aria-label") ?? "").startsWith("Technology")).toBe(true);
    // Joined visible text must tokenise identically (no merged "8274" RS+Mom token).
    expect(row.textContent).toContain("Technology ▲+4 +8.8% 82 74 LEADING");
  });
});

describe("RotationBoard story fixtures", () => {
  // Mirrors api/rotation.py _quadrant / _status exactly: both rules read the
  // percentiles, and _status additionally reads the raw 1W return.
  const ruleQuadrant = (rsPct: number, momPct: number) =>
    rsPct > 50 && momPct > 50
      ? "leading"
      : rsPct > 50
        ? "weakening"
        : momPct > 50
          ? "improving"
          : "lagging";

  const ruleStatus = (rsPct: number, momPct: number, return1W: number) => {
    if (rsPct >= 75 && momPct >= 60 && return1W > 0) return "booming";
    if (rsPct <= 25 && momPct <= 40 && return1W < 0) return "dumping";
    if (momPct >= 60 && rsPct < 75) return "heating";
    if (momPct <= 40 && rsPct > 25) return "cooling";
    return "neutral";
  };

  test("every board fixture row is quadrant- and status-correct by the backend rules", () => {
    expect(ROTATION_BOARD_ROWS).toHaveLength(20);
    for (const fixtureRow of ROTATION_BOARD_ROWS) {
      expect(fixtureRow.id).toMatch(/^sector:/);
      expect(fixtureRow.quadrant).toBe(ruleQuadrant(fixtureRow.rs_pct, fixtureRow.mom_pct));
      expect(fixtureRow.status).toBe(
        ruleStatus(fixtureRow.rs_pct, fixtureRow.mom_pct, fixtureRow.returns["1W"]),
      );
    }
  });

  test("ranks are a 1..20 permutation and rank_delta never exceeds rank-1", () => {
    expect(ROTATION_BOARD_ROWS.map((row) => row.rank).sort((a, b) => a - b)).toEqual(
      Array.from({ length: ROTATION_BOARD_ROWS.length }, (_, index) => index + 1),
    );
    for (const fixtureRow of ROTATION_BOARD_ROWS) {
      expect(fixtureRow.rank_delta).toBeLessThanOrEqual(fixtureRow.rank - 1);
    }
  });

  test("quandrants and statuses are all covered (quadrant >=4, status >=3 each)", () => {
    for (const quadrant of ["leading", "improving", "weakening", "lagging"] as const) {
      expect(
        ROTATION_BOARD_ROWS.filter((row) => row.quadrant === quadrant).length,
      ).toBeGreaterThanOrEqual(4);
    }
    for (const status of ["booming", "heating", "cooling", "dumping", "neutral"] as const) {
      expect(ROTATION_BOARD_ROWS.filter((row) => row.status === status).length).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  test("exactly one 1M return is NaN, with finite percentile fields", () => {
    const missing = ROTATION_BOARD_ROWS.filter((row) => Number.isNaN(row.returns["1M"]));
    expect(missing).toHaveLength(1);
    expect(Number.isFinite(missing[0]!.rs_pct)).toBe(true);
    expect(Number.isFinite(missing[0]!.mom_pct)).toBe(true);
  });

  test("1W, 1M and 1Y have distinct argmax rows", () => {
    const argmaxId = (period: RotationPeriod) =>
      ROTATION_BOARD_ROWS.filter((row) => Number.isFinite(row.returns[period])).sort(
        (a, b) => b.returns[period] - a.returns[period],
      )[0]!.id;
    expect(new Set([argmaxId("1W"), argmaxId("1M"), argmaxId("1Y")]).size).toBe(3);
  });

  test("exactly one 1M-return tie, one rs_pct tie, and one covered<members row", () => {
    const duplicateGroupCount = (values: number[]) => {
      const counts = new Map<number, number>();
      for (const value of values) {
        if (!Number.isFinite(value)) continue;
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return [...counts.values()].filter((count) => count > 1);
    };
    expect(duplicateGroupCount(ROTATION_BOARD_ROWS.map((row) => row.returns["1M"]))).toHaveLength(1);
    expect(duplicateGroupCount(ROTATION_BOARD_ROWS.map((row) => row.rs_pct))).toHaveLength(1);
    expect(
      ROTATION_BOARD_ROWS.filter((row) => row.covered < row.members),
    ).toHaveLength(1);
  });
});
