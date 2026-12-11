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
) {
  return render(
    () => (
      <RotationBoard rows={rows} selectedId={selectedId} onSelect={onSelect} period={period} />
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

describe("RotationBoard", () => {
  afterEach(() => {
    cleanup();
  });

  test("sorts rows by the selected period descending by default, with header glyph and aria", () => {
    const rows = [
      makeRow("a", "Alpha", { "1W": -2 }),
      makeRow("b", "Bravo", { "1W": 4 }),
      makeRow("c", "Charlie", { "1W": 0 }),
    ];
    renderBoard(rows, "1W");

    expect(boardRowTestIds()).toEqual([
      "rotation-row-b",
      "rotation-row-c",
      "rotation-row-a",
    ]);
    expect(screen.getByTestId("rotation-board")).toHaveAttribute("data-period", "1W");

    const returnHeader = screen.getByTestId("rotation-board-sort-return");
    expect(returnHeader).toHaveTextContent("Return 1W");
    expect(returnHeader).toHaveTextContent("↓");
    expect(returnHeader).toHaveAttribute("aria-label", "Sort by Return 1W, descending");
    expect(returnHeader).toHaveAttribute("data-sort-direction", "desc");
    expect(returnHeader.getAttribute("title") ?? "").toContain("largest |return|");

    const deltaHeader = screen.getByTestId("rotation-board-sort-delta");
    expect(deltaHeader).toHaveAttribute(
      "title",
      "Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank.",
    );
    expect(screen.getByTestId("rotation-board-header-state")).toHaveAttribute(
      "title",
      "Filled = RRG quadrant (RS×Mom vs 50) · Outline = status signal",
    );
  });

  test("uses short visible header labels that fit, keeping full names in aria-label and title", () => {
    renderBoard([makeRow("a", "Alpha", { "1M": 1 })], "1M");

    // Exact visible (short) labels — the cramped Δ/RS/Mom columns must not
    // depend on rendered truncation to fit narrow panels.
    expect(screen.getByTestId("rotation-board-sort-group-label")).toHaveTextContent("Group");
    expect(screen.getByTestId("rotation-board-sort-delta-label").textContent).toBe("Δ");
    expect(screen.getByTestId("rotation-board-sort-return-label").textContent).toBe("Return 1M");
    expect(screen.getByTestId("rotation-board-sort-rs-label").textContent).toBe("RS %");
    expect(screen.getByTestId("rotation-board-sort-mom-label").textContent).toBe("Mom %");
    expect(screen.getByTestId("rotation-board-header-state").textContent).toBe("State");

    for (const key of ["group", "delta", "return", "rs", "mom"] as const) {
      expect(screen.getByTestId(`rotation-board-sort-${key}`).textContent).not.toContain("…");
    }

    // Full accessible names and definitions stay in aria-label / title.
    const deltaHeader = screen.getByTestId("rotation-board-sort-delta");
    expect(deltaHeader).toHaveAttribute("aria-label", "Sort by Δ rank, descending");
    expect(deltaHeader).toHaveAttribute(
      "title",
      "Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank.",
    );
    const rsHeader = screen.getByTestId("rotation-board-sort-rs");
    expect(rsHeader).toHaveAttribute("aria-label", "Sort by RS percentile, descending");
    expect(rsHeader).toHaveAttribute("title", "RS percentile");
    const momHeader = screen.getByTestId("rotation-board-sort-mom");
    expect(momHeader).toHaveAttribute("aria-label", "Sort by Momentum percentile, descending");
    expect(momHeader).toHaveAttribute("title", "Momentum percentile");
  });

  test("re-sorts and repaints when the period prop changes and resets the sort", async () => {
    const rows = [
      makeRow("a", "Alpha", { "1W": -2, "1M": 12 }),
      makeRow("b", "Bravo", { "1W": 4, "1M": 2 }),
    ];
    const [period, setPeriod] = createSignal<RotationPeriod>("1W");
    render(
      () => (
        <RotationBoard rows={rows} selectedId={null} onSelect={() => {}} period={period()} />
      ),
      { wrapper: ({ children }) => <UIProvider>{children}</UIProvider> },
    );

    expect(boardRowTestIds()).toEqual(["rotation-row-b", "rotation-row-a"]);
    expect(screen.getByTestId("rotation-board-value-b")).toHaveTextContent("+4.0%");
    expect(screen.getByTestId("rotation-board-value-a")).toHaveTextContent("-2.0%");

    // Move away from the default sort so the period reset is observable.
    fireEvent.click(screen.getByTestId("rotation-board-sort-group"));
    expect(boardRowTestIds()).toEqual(["rotation-row-a", "rotation-row-b"]);

    setPeriod("1M");
    await waitFor(() =>
      expect(boardRowTestIds()).toEqual(["rotation-row-a", "rotation-row-b"]),
    );
    expect(screen.getByTestId("rotation-board-value-a")).toHaveTextContent("+12.0%");
    expect(screen.getByTestId("rotation-board-value-b")).toHaveTextContent("+2.0%");
    expect(screen.getByTestId("rotation-board-bar-a")).toHaveAttribute("data-width", "50");
    const returnHeader = screen.getByTestId("rotation-board-sort-return");
    expect(returnHeader).toHaveTextContent("Return 1M");
    expect(returnHeader).toHaveTextContent("↓");
    expect(returnHeader).toHaveAttribute("aria-label", "Sort by Return 1M, descending");
    expect(screen.getByTestId("rotation-board-sort-group")).toHaveAttribute(
      "aria-label",
      "Sort by Group, ascending",
    );
    expect(screen.getByTestId("rotation-board-sort-group")).not.toHaveTextContent("↑");
    expect(screen.getByTestId("rotation-board-sort-group")).not.toHaveTextContent("↓");
  });

  test("cycles the Return header desc -> asc -> default", () => {
    const rows = [
      makeRow("a", "Alpha", { "1M": -2 }),
      makeRow("b", "Bravo", { "1M": 4 }),
      makeRow("c", "Charlie", { "1M": 0 }),
    ];
    renderBoard(rows, "1M");
    const header = screen.getByTestId("rotation-board-sort-return");

    expect(boardRowTestIds()).toEqual([
      "rotation-row-b",
      "rotation-row-c",
      "rotation-row-a",
    ]);

    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-c",
      "rotation-row-b",
    ]);
    expect(header).toHaveTextContent("↑");
    expect(header).toHaveAttribute("aria-label", "Sort by Return 1M, ascending");

    fireEvent.click(header);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-b",
      "rotation-row-c",
      "rotation-row-a",
    ]);
    expect(header).not.toHaveTextContent("↑");
    expect(header).not.toHaveTextContent("↓");
    expect(header).toHaveAttribute("aria-label", "Sort by Return 1M, descending");
  });

  test("sorts by Δ rank and by Group alphabetically through their cycles", () => {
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
    expect(deltaHeader).toHaveAttribute("aria-label", "Sort by Δ rank, descending");

    fireEvent.click(deltaHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-a",
    ]);
    expect(deltaHeader).toHaveTextContent("↑");

    fireEvent.click(deltaHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-a",
      "rotation-row-b",
    ]);

    const groupHeader = screen.getByTestId("rotation-board-sort-group");
    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
    expect(groupHeader).toHaveTextContent("↑");
    expect(groupHeader).toHaveAttribute("aria-label", "Sort by Group, ascending");

    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-b",
      "rotation-row-a",
    ]);
    expect(groupHeader).toHaveTextContent("↓");
    expect(groupHeader).toHaveAttribute("aria-label", "Sort by Group, descending");

    fireEvent.click(groupHeader);
    expect(boardRowTestIds()).toEqual([
      "rotation-row-c",
      "rotation-row-a",
      "rotation-row-b",
    ]);
    expect(groupHeader).not.toHaveTextContent("↑");
    expect(groupHeader).not.toHaveTextContent("↓");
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
    expect(rsHeader).toHaveAttribute("aria-label", "Sort by RS percentile, descending");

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
    expect(momHeader).toHaveAttribute("aria-label", "Sort by Momentum percentile, descending");
  });

  test("breaks return ties by name ascending", () => {
    const rows = [
      makeRow("c", "Charlie", { "1M": 5 }),
      makeRow("a", "Alpha", { "1M": 5 }),
      makeRow("b", "Bravo", { "1M": 5 }),
    ];
    renderBoard(rows, "1M");

    expect(boardRowTestIds()).toEqual([
      "rotation-row-a",
      "rotation-row-b",
      "rotation-row-c",
    ]);
  });

  test("keeps non-finite period returns last in both directions", () => {
    const rows = [
      makeRow("nan", "Missing", { "1M": Number.NaN }),
      makeRow("pos", "Positive", { "1M": 5 }),
      makeRow("neg", "Negative", { "1M": -5 }),
    ];
    renderBoard(rows, "1M");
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

  test("renders chips, delta glyphs and the exact row aria-label", () => {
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

    const quadrant = screen.getByTestId("rotation-board-quadrant-tech");
    expect(quadrant).toHaveAttribute("data-quadrant", "leading");
    expect(quadrant).toHaveTextContent("LEADING");
    expect(quadrant.getAttribute("style") ?? "").toContain("rgba(");

    const status = screen.getByTestId("rotation-board-status-tech");
    expect(status).toHaveAttribute("data-status", "booming");
    expect(status).toHaveTextContent("BOOM");

    expect(screen.getByTestId("rotation-board-quadrant-lag")).toHaveAttribute(
      "data-quadrant",
      "lagging",
    );
    expect(screen.getByTestId("rotation-board-quadrant-lag")).toHaveTextContent("LAGGING");
    expect(screen.getByTestId("rotation-board-status-lag")).toHaveAttribute(
      "data-status",
      "dumping",
    );
    expect(screen.getByTestId("rotation-board-status-lag")).toHaveTextContent("DUMP");

    expect(screen.getByTestId("rotation-board-delta-tech")).toHaveTextContent("▲+4");
    expect(screen.getByTestId("rotation-board-delta-lag")).toHaveTextContent("▼−3");
    expect(screen.getByTestId("rotation-board-delta-flat")).toHaveTextContent("─0");

    const techRow = screen.getByTestId("rotation-row-tech");
    expect(techRow).toHaveAttribute(
      "aria-label",
      "Technology, LEADING quadrant, BOOMING status, 1M return +8.8%, RS percentile 82, momentum percentile 74, rank change +4, 80 of 88 members covered, breadth 72%",
    );
    expect(screen.getByTestId("rotation-row-lag")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("DUMPING status"),
    );
  });

  test("places percentile markers at 0/50/100 with a centre tick and hides the marker for NaN", () => {
    const rows = [
      makeRow("zero", "Zero", { "1M": 4 }, { rs_pct: 0, mom_pct: 100 }),
      makeRow("mid", "Mid", { "1M": 3 }, { rs_pct: 50, mom_pct: 50 }),
      makeRow("top", "Top", { "1M": 2 }, { rs_pct: 100, mom_pct: 0 }),
      makeRow("nan", "Missing", { "1M": 1 }, { rs_pct: Number.NaN, mom_pct: Number.NaN }),
    ];
    renderBoard(rows, "1M");

    expect(screen.getByTestId("rotation-board-rs-zero-marker").getAttribute("style") ?? "").toContain(
      "left: 0%",
    );
    expect(screen.getByTestId("rotation-board-mom-zero-marker").getAttribute("style") ?? "").toContain(
      "left: 100%",
    );
    expect(screen.getByTestId("rotation-board-rs-mid-marker").getAttribute("style") ?? "").toContain(
      "left: 50%",
    );
    expect(screen.getByTestId("rotation-board-rs-top-marker").getAttribute("style") ?? "").toContain(
      "left: 100%",
    );
    expect(screen.getByTestId("rotation-board-rs-top-track")).toHaveAttribute("data-pct", "100");
    expect(screen.getByTestId("rotation-board-rs-zero-value")).toHaveTextContent("0");

    for (const id of ["zero", "mid", "top", "nan"]) {
      expect(screen.getByTestId(`rotation-board-rs-${id}-tick`)).toHaveClass(
        "left-1/2",
        "w-[2px]",
        "bg-fin-text-muted",
      );
      expect(screen.getByTestId(`rotation-board-mom-${id}-tick`)).toHaveClass(
        "left-1/2",
        "w-[2px]",
        "bg-fin-text-muted",
      );
    }

    expect(screen.getByTestId("rotation-board-rs-nan-value")).toHaveTextContent("—");
    expect(screen.getByTestId("rotation-board-mom-nan-value")).toHaveTextContent("—");
    expect(screen.queryByTestId("rotation-board-rs-nan-marker")).toBeNull();
    expect(screen.queryByTestId("rotation-board-mom-nan-marker")).toBeNull();
  });

  test("drops position number and the 1D/1W/1M, raw RS and breadth micros from visible text", () => {
    const row = makeRow(
      "tech",
      "Technology",
      { "1D": 1.1, "1W": 2.2, "1M": 8.8 },
      { rank_delta: 4, breadth: 72, rs_1m: 9.1, status: "booming", covered: 7, members: 10 },
    );
    renderBoard([row], "1M", "tech");

    const rowElement = screen.getByTestId("rotation-row-tech");
    expect(screen.queryByTestId("rotation-board-rank-tech")).toBeNull();
    expect(rowElement).toHaveTextContent("Technology");
    expect(rowElement).toHaveTextContent("7 stocks");
    expect(rowElement).toHaveTextContent("BOOM");
    expect(rowElement).toHaveTextContent("+8.8%");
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
    // Only the centre tick remains — no fill for a flat return.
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

  test("keeps rows single-line and compact inside a labelled sticky-header scroller", () => {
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

    const header = screen.getByTestId("rotation-board-header");
    expect(header).toHaveClass("sticky");
    expect(header).toHaveClass("top-0");
    expect(header).toHaveClass("bg-fin-surface");
    // Bounded tracks: Group keeps a floor at narrow panel widths while the
    // fixed columns stay within their min/max instead of starving/clipping.
    expect(header.className).toContain("minmax(52px,1fr)");
    expect(header.className).toContain("minmax(30px,34px)");
    expect(header.className).toContain("minmax(112px,132px)");

    const first = screen.getByTestId("rotation-row-r0");
    expect(first).toHaveClass("min-h-[30px]");
    expect(first).toHaveClass("py-[1px]");
    expect(first).toHaveClass("px-[6px]");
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
    expect(name).toHaveAttribute(
      "title",
      "Diversified Financials · weakening · 42 members",
    );
    expect(screen.getByTestId("rotation-row-long")).toHaveTextContent("7 stocks");
  });

  test("shows No groups for empty rows", () => {
    renderBoard([], "1M");
    expect(screen.getByTestId("rotation-board")).toHaveTextContent("No groups");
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
    const style = selected.getAttribute("style") ?? "";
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
    expect([...ROTATION_BOARD_ROWS.map((row) => row.rank)].sort((a, b) => a - b)).toEqual(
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
