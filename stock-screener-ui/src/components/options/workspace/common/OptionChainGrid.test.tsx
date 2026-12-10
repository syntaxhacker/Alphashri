// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OptionChainGrid, type ChainGridRow } from "./OptionChainGrid";

afterEach(cleanup);

function rows(): ChainGridRow[] {
  const out: ChainGridRow[] = [];
  for (let strike = 24000; strike <= 25700; strike += 100) {
    out.push({
      strike,
      ce: { bid: 110, ask: 112, last: 150, oi: 1200, iv: 15.2 },
      pe: { bid: 90, ask: 92, last: 120, oi: 900, iv: 16.4 },
    });
  }
  return out;
}

function renderGrid(onPick = vi.fn(), selectedStrike?: number) {
  return renderWithProviders(() => (
    <OptionChainGrid
      rows={rows()}
      spot={24850}
      onPick={onPick}
      selectedStrike={selectedStrike}
      data-testid="chain"
    />
  ));
}

// happy-dom has no layout, so the scrollport geometry is stubbed per test and
// re-measured through the same scroll event a browser resize/scroll fires.
function stubScrollSize(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
}

describe("OptionChainGrid", () => {
  it("renders one CE+PE table at wide sizes and a one-sided toggle at narrow sizes", () => {
    renderGrid();

    const wide = screen.getByTestId("chain-grid-wide");
    const narrow = screen.getByTestId("chain-grid-narrow");
    expect(wide.className).toContain("hidden");
    expect(wide.className).toContain("md:flex");
    expect(narrow.className).toContain("md:hidden");
    expect(screen.getByTestId("chain-side-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("chain").className).toContain("overflow-x-hidden");
    expect(screen.getByTestId("chain").className).toContain("max-w-full");
  });

  it("defaults the wide table to a compact 7-column CE+PE view with no sideways scroll", async () => {
    renderGrid();

    const wide = screen.getByTestId("chain-grid-wide");
    const scroller = screen.getByTestId("chain-wide-scroll");
    const table = screen.getByTestId("chain-wide-table");
    const toggle = screen.getByTestId("chain-oi-iv-toggle");
    expect(toggle).toHaveTextContent("OI/IV");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(wide.className).toContain("md:flex");
    expect(scroller.className).toContain("overflow-auto");
    expect(scroller.className).not.toContain("overflow-x-auto");
    expect(table.className).toContain("table-fixed");
    expect(table.className).not.toContain("min-w-[960px]");

    const cols = table.querySelectorAll("colgroup > col");
    expect(cols).toHaveLength(7);
    expect(Array.from(cols).map((col) => (col as HTMLElement).style.width)).toEqual([
      "14.4%",
      "14.4%",
      "14.4%",
      "13.6%",
      "14.4%",
      "14.4%",
      "14.4%",
    ]);

    // Both sides' Bid/Ask/Last are on screen together; OI/IV are not rendered.
    expect(screen.getByTestId("chain-24800-CE-bid")).toHaveTextContent("110");
    expect(screen.getByTestId("chain-24800-CE-ask")).toHaveTextContent("112");
    expect(screen.getByTestId("chain-24800-CE-last")).toHaveTextContent("150");
    expect(screen.getByTestId("chain-24800-PE-bid")).toHaveTextContent("90");
    expect(screen.getByTestId("chain-24800-PE-ask")).toHaveTextContent("92");
    expect(screen.getByTestId("chain-24800-PE-last")).toHaveTextContent("120");
    expect(screen.queryByTestId("chain-24800-CE-oi")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-24800-CE-iv")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-24800-PE-oi")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-24800-PE-iv")).not.toBeInTheDocument();

    // Group headers label both sides.
    const headerText = Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent);
    expect(headerText).toContain("CE");
    expect(headerText).toContain("PE");
    expect(headerText).toContain("Bid");

    // The OI/IV hint copy must never appear in the compact both-sides view,
    // even when the scrollport geometry would overflow the full table.
    expect(screen.queryByTestId("chain-wide-scroll-hint")).not.toBeInTheDocument();
    stubScrollSize(scroller, 960, 543);
    fireEvent.scroll(scroller);
    expect(screen.queryByTestId("chain-wide-scroll-hint")).not.toBeInTheDocument();
  });

  it("reveals the full 11-column OI/IV table with the accurate sideways hint on toggle", async () => {
    renderGrid();

    const wide = screen.getByTestId("chain-grid-wide");
    const scroller = screen.getByTestId("chain-wide-scroll");
    const table = screen.getByTestId("chain-wide-table");
    const toggle = screen.getByTestId("chain-oi-iv-toggle");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(table.className).toContain("table-fixed");
    expect(table.className).toContain("min-w-[960px]");
    const cols = table.querySelectorAll("colgroup > col");
    expect(cols).toHaveLength(11);
    expect((cols[0] as HTMLElement).style.width).toBe("8.6%");
    expect((cols[5] as HTMLElement).style.width).toBe("14%");

    expect(screen.getByTestId("chain-24800-CE-oi")).toHaveTextContent("1,200");
    expect(screen.getByTestId("chain-24800-CE-iv")).toHaveTextContent("15.2%");
    expect(screen.getByTestId("chain-24800-PE-oi")).toHaveTextContent("900");
    expect(screen.getByTestId("chain-24800-PE-iv")).toHaveTextContent("16.4%");
    // Compact fields stay present in the full view.
    expect(screen.getByTestId("chain-24800-CE-bid")).toHaveTextContent("110");
    expect(screen.getByTestId("chain-24800-PE-bid")).toHaveTextContent("90");

    // No hint until the measured geometry actually overflows.
    expect(screen.queryByTestId("chain-wide-scroll-hint")).not.toBeInTheDocument();
    // The ~543px desktop panel: the 960px table overflows and the hint shows.
    stubScrollSize(scroller, 960, 543);
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.getByTestId("chain-wide-scroll-hint")).toBeInTheDocument());
    const hint = screen.getByTestId("chain-wide-scroll-hint");
    expect(hint).toHaveTextContent("Scroll sideways for OI/IV →");
    expect(hint.querySelector("span")?.className).toContain("whitespace-nowrap");
    // The hint sits outside the scrollport, so it never scrolls with the header.
    expect(scroller.contains(hint)).toBe(false);
    expect(wide.contains(hint)).toBe(true);

    // A panel at least as wide as the table removes the hint again.
    stubScrollSize(scroller, 960, 960);
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(screen.queryByTestId("chain-wide-scroll-hint")).not.toBeInTheDocument(),
    );

    // Toggling back restores the compact both-sides view without OI/IV cells.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(table.className).not.toContain("min-w-[960px]");
    expect(screen.queryByTestId("chain-24800-CE-oi")).not.toBeInTheDocument();
    expect(screen.getByTestId("chain-24800-PE-last")).toHaveTextContent("120");
  });

  it("keeps the narrow chain compact at phone widths with OI/IV behind the same toggle", async () => {
    renderGrid();

    const narrow = screen.getByTestId("chain-grid-narrow");
    expect(narrow.className).toContain("flex");
    expect(narrow.className).toContain("md:hidden");
    expect(screen.getByTestId("chain-side-toggle")).toBeInTheDocument();

    // Default narrow view: Strike + Bid/Ask/Last only, no sideways floor.
    expect(screen.getByTestId("chain-narrow-24800-bid")).toHaveTextContent("110");
    expect(screen.getByTestId("chain-narrow-24800-ask")).toHaveTextContent("112");
    expect(screen.getByTestId("chain-narrow-24800-last")).toHaveTextContent("150");
    expect(screen.queryByTestId("chain-narrow-24800-oi")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-narrow-24800-iv")).not.toBeInTheDocument();

    const table = screen.getByTestId("chain-narrow-table");
    expect(table.className).toContain("table-fixed");
    expect(table.className).not.toContain("min-w-[560px]");
    expect(table.querySelectorAll("colgroup > col")).toHaveLength(4);
    const scroller = screen.getByTestId("chain-narrow-scroll");
    expect(scroller.className).toContain("overflow-auto");
    expect(screen.queryByTestId("chain-narrow-scroll-hint")).not.toBeInTheDocument();

    // The shared OI/IV toggle swaps the narrow ladder to its 560px floor.
    fireEvent.click(screen.getByTestId("chain-oi-iv-toggle"));
    expect(table.className).toContain("min-w-[560px]");
    expect(table.querySelectorAll("colgroup > col")).toHaveLength(6);
    expect(screen.getByTestId("chain-narrow-24800-oi")).toHaveTextContent("1,200");
    expect(screen.getByTestId("chain-narrow-24800-iv")).toHaveTextContent("15.2%");

    // A ~374px phone panel: the 560px narrow table overflows sideways.
    stubScrollSize(scroller, 560, 374);
    fireEvent.scroll(scroller);
    await waitFor(() =>
      expect(screen.getByTestId("chain-narrow-scroll-hint")).toHaveTextContent(
        "Scroll sideways for OI/IV →",
      ),
    );
  });

  it("shows bid, ask and last on both sides by default and OI/IV after the toggle", () => {
    renderGrid();

    expect(screen.getByTestId("chain-24800-CE-bid")).toHaveTextContent("110");
    expect(screen.getByTestId("chain-24800-CE-ask")).toHaveTextContent("112");
    expect(screen.getByTestId("chain-24800-CE-last")).toHaveTextContent("150");
    expect(screen.getByTestId("chain-24800-PE-bid")).toHaveTextContent("90");
    expect(screen.getByTestId("chain-24800-PE-last")).toHaveTextContent("120");
    expect(screen.getByTestId("chain-24800-CE-last").className).toContain("font-mono");
    expect(screen.getByTestId("chain-24800-CE-last").className).toContain("tabular-nums");

    fireEvent.click(screen.getByTestId("chain-oi-iv-toggle"));

    expect(screen.getByTestId("chain-24800-CE-oi")).toHaveTextContent("1,200");
    expect(screen.getByTestId("chain-24800-CE-iv")).toHaveTextContent("15.2%");
    expect(screen.getByTestId("chain-24800-PE-oi")).toHaveTextContent("900");
    expect(screen.getByTestId("chain-24800-PE-iv")).toHaveTextContent("16.4%");
  });

  it("picks a strike with the side from the cell", () => {
    const onPick = vi.fn();
    renderGrid(onPick);

    fireEvent.click(screen.getByTestId("chain-24800-CE-last"));
    expect(onPick).toHaveBeenCalledWith(24800, "C");
    fireEvent.click(screen.getByTestId("chain-24800-PE-bid"));
    expect(onPick).toHaveBeenCalledWith(24800, "P");
  });

  it("switches the narrow side and picks with that side", () => {
    const onPick = vi.fn();
    renderGrid(onPick);

    expect(screen.getByTestId("chain-narrow-24800-last")).toHaveTextContent("150");
    fireEvent.click(screen.getByTestId("chain-side-PE"));
    expect(screen.getByTestId("chain-side-PE")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("chain-narrow-24800-last")).toHaveTextContent("120");

    fireEvent.click(screen.getByTestId("chain-narrow-24800-last"));
    expect(onPick).toHaveBeenCalledWith(24800, "P");
  });

  it("centres the visible window on ATM and can expand to the full chain", () => {
    renderGrid();

    const atm = screen.getByTestId("chain-row-24800");
    expect(atm).toHaveAttribute("data-atm", "true");
    expect(screen.queryByTestId("chain-row-24000")).not.toBeInTheDocument();
    expect(screen.getByTestId("chain-row-24300")).toBeInTheDocument();
    expect(screen.getByTestId("chain-row-25300")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("chain-expand"));
    expect(screen.getByTestId("chain-row-24000")).toBeInTheDocument();
    expect(screen.getByTestId("chain-expand")).toHaveTextContent("Less");
  });

  it("keeps the ATM badge clear of the adjacent PE bid and pads the scroll tail", () => {
    renderGrid();

    // Strike cell carries extra right padding and the first PE cell extra
    // left padding, so the strike number can never mash into the PE bid
    // value. The ATM badge sits on its own centred line under the number
    // (flex-col button), so it needs no inline separation from the number
    // and cannot paint across into the PE bid; the cell and button still
    // clip (overflow-hidden) as the last line of defence.
    const strikeButton = screen.getByTestId("chain-strike-24800");
    const strikeCell = strikeButton.parentElement!;
    expect(strikeCell.className).toContain("pr-2");
    expect(strikeCell.className).toContain("overflow-hidden");
    expect(strikeButton.className).toContain("overflow-hidden");
    expect(strikeButton.className).toContain("flex-col");
    const badge = Array.from(strikeButton.querySelectorAll("span")).find(
      (span) => span.textContent?.trim() === "ATM",
    );
    expect(badge).toBeDefined();
    expect(badge!.className).not.toContain("ml-1");
    // The wide strike column only needs the 6-char number (43.2px at 12px
    // mono) plus cell padding: 13.6% is ~60px at the 438px rail table. The
    // freed width goes to the quote columns so 8-char premiums keep a
    // visible gutter instead of touching. Narrow keeps its roomier 26%.
    const wideCols = screen.getByTestId("chain-wide-table").querySelectorAll("colgroup > col");
    expect((wideCols[3] as HTMLElement).style.width).toBe("13.6%");
    const narrowCols = screen.getByTestId("chain-narrow-table").querySelectorAll("colgroup > col");
    expect((narrowCols[0] as HTMLElement).style.width).toBe("26%");
    const peBidCell = screen.getByTestId("chain-24800-PE-bid").parentElement!;
    expect(peBidCell.className).toContain("pl-2");
    // Narrow variant: same clip on its strike cell, gutter on its first quote cell.
    const narrowStrikeCell = screen.getByTestId("chain-narrow-strike-24800").parentElement!;
    expect(narrowStrikeCell.className).toContain("overflow-hidden");
    expect(screen.getByTestId("chain-narrow-strike-24800").className).toContain("overflow-hidden");
    expect(screen.getByTestId("chain-narrow-24800-bid").parentElement!.className).toContain("pl-2");
    // Scrollports end with row-padding space so the last row is not sliced
    // flush against the panel boundary.
    expect(screen.getByTestId("chain-wide-scroll").className).toContain("pb-2");
    expect(screen.getByTestId("chain-narrow-scroll").className).toContain("pb-2");
  });

  it("keeps 8-character SENSEX premiums separated at the 440px rail width", () => {
    // SENSEX premiums exceed 1,000 ("1,043.05" = 8 chars ≈ 57.6px at the 12px
    // mono floor). At the shell's fixed 440px right rail the table is ~438px,
    // so the compact quote columns must be wide enough that adjacent numerals
    // keep a visible gutter (column width − glyph run) instead of touching.
    renderWithProviders(() => (
      <OptionChainGrid
        rows={[
          {
            strike: 83300,
            ce: { bid: 1043.05, ask: 1092.55, last: 1059.9 },
            pe: { bid: 386.2, ask: 412, last: 411.45 },
          },
          {
            strike: 83800,
            ce: { bid: 769, ask: 794.6, last: 794.7 },
            pe: { bid: 610, ask: 617.85, last: 610.05 },
          },
        ]}
        spot={83839.77}
        onPick={vi.fn()}
        data-testid="sensex-chain"
      />
    ));

    expect(screen.getByTestId("chain-83300-CE-bid")).toHaveTextContent("1,043.05");
    expect(screen.getByTestId("chain-83300-CE-ask")).toHaveTextContent("1,092.55");
    expect(screen.getByTestId("chain-83300-CE-last")).toHaveTextContent("1,059.9");

    // 14.4% of ~438px ≈ 63px per quote column: 63 − 57.6 ≈ 5px visible gutter
    // between neighbouring 8-char numerals (cell padding cancels out).
    const cols = screen.getByTestId("chain-wide-table").querySelectorAll("colgroup > col");
    expect(Array.from(cols).map((col) => (col as HTMLElement).style.width)).toEqual([
      "14.4%",
      "14.4%",
      "14.4%",
      "13.6%",
      "14.4%",
      "14.4%",
      "14.4%",
    ]);

    // Quote cells keep the tabular right-aligned contract the gutter relies on.
    const askCell = screen.getByTestId("chain-83300-CE-ask").parentElement!;
    expect(askCell.className).toContain("px-1");
    expect(screen.getByTestId("chain-83300-CE-ask").className).toContain("tabular-nums");

    // The ATM badge gets its own centred line under the strike number, so the
    // narrower strike column never clips it into the neighbouring PE bid.
    const strikeButton = screen.getByTestId("chain-strike-83800");
    expect(strikeButton.className).toContain("flex-col");
    const badge = Array.from(strikeButton.querySelectorAll("span")).find(
      (span) => span.textContent?.trim() === "ATM",
    );
    expect(badge).toBeDefined();
    expect(badge!.className).not.toContain("ml-1");
    // The accessible name keeps the space ("83,800 ATM") even though the
    // badge renders on its own line.
    expect(strikeButton).toHaveTextContent("83,800 ATM");
  });

  it("marks the selected strike without relying on colour alone", () => {
    renderGrid(vi.fn(), 24900);

    expect(screen.getByTestId("chain-row-24900")).toHaveAttribute("data-selected", "true");
    // Full grouped strike, no `› ` prefix: the old inline glyph pushed the
    // number into an ellipsis at 1600. Selection is carried by data-selected,
    // the row fill and the accessible name instead.
    expect(screen.getByTestId("chain-strike-24900")).toHaveTextContent("24,900");
    // No conflicting aria-label: the strike button's accessible name is its
    // visible text, so label-in-name (WCAG 2.5.3) can never disagree.
    expect(screen.getByTestId("chain-strike-24900")).not.toHaveAttribute("aria-label");
    expect(screen.getByTestId("chain-row-24800")).toHaveAttribute("data-selected", "false");
  });

  it("names every quote button with its visible value and contract context", () => {
    renderGrid();

    // OI/IV cases below live in the full view behind the toggle.
    fireEvent.click(screen.getByTestId("chain-oi-iv-toggle"));

    const cases = [
      ["chain-24800-CE-bid", "110", "CE", "Bid"],
      ["chain-24800-PE-iv", "16.4%", "PE", "IV"],
      ["chain-24800-CE-oi", "1,200", "CE", "OI"],
    ] as const;

    for (const [id, visible, side, field] of cases) {
      const button = screen.getByTestId(id);
      const label = button.getAttribute("aria-label") ?? "";
      expect(button).toHaveTextContent(visible);
      expect(label).toContain(visible);
      expect(label).toContain(side);
      expect(label).toContain(field);
      expect(label).toContain("strike 24,800");
    }

    const narrow = screen.getByTestId("chain-narrow-24800-bid");
    expect(narrow).toHaveTextContent("110");
    expect(narrow.getAttribute("aria-label")).toContain("110");
    expect(narrow.getAttribute("aria-label")).toContain("CE");
  });

  it("shows the empty state with expiry guidance and never nests buttons", () => {
    renderWithProviders(() => (
      <OptionChainGrid rows={[]} spot={24850} onPick={vi.fn()} data-testid="empty-chain" />
    ));

    expect(screen.getByTestId("chain-empty")).toHaveTextContent("No chain");
    expect(screen.getByTestId("chain-empty-guidance")).toHaveTextContent(
      "No strikes for this expiry — pick another expiry or underlying.",
    );
    expect(document.querySelectorAll("button button")).toHaveLength(0);
  });

  it("renders reserved skeleton rows under the ready headers while loading", () => {
    renderWithProviders(() => (
      <OptionChainGrid rows={[]} spot={0} onPick={vi.fn()} loading data-testid="loading-chain" />
    ));

    const root = screen.getByTestId("loading-chain");
    expect(root).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("option-chain-grid-summary")).toHaveTextContent(
      "Option chain: loading.",
    );
    // No spot quote exists yet: a skeleton bar reserves the header height
    // instead of painting a fake "0".
    expect(screen.getByTestId("chain-skeleton-spot")).toBeInTheDocument();

    // The ready column headers stay mounted, so ready paints into the same box.
    const wide = screen.getByTestId("chain-grid-wide");
    const headerText = Array.from(
      screen.getByTestId("chain-wide-table").querySelectorAll("thead th"),
    ).map((th) => th.textContent);
    expect(headerText).toContain("CE");
    expect(headerText).toContain("Strike");
    expect(headerText).toContain("Bid");
    expect(headerText).toContain("PE");

    expect(wide.querySelectorAll('[data-testid^="chain-skeleton-row-"]')).toHaveLength(8);
    expect(
      screen.getByTestId("chain-grid-narrow").querySelectorAll('[data-testid^="chain-narrow-skeleton-row-"]'),
    ).toHaveLength(8);
    // Skeleton rows carry no fake quotes, buttons or the empty state.
    expect(screen.queryByTestId("chain-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-24800-CE-bid")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-row-24800")).not.toBeInTheDocument();
  });

  it("keeps the retained spot text while loading when a spot is known", () => {
    renderWithProviders(() => (
      <OptionChainGrid rows={[]} spot={24850} onPick={vi.fn()} loading data-testid="loading-spot-chain" />
    ));

    expect(screen.queryByTestId("chain-skeleton-spot")).not.toBeInTheDocument();
    expect(screen.getByTestId("loading-spot-chain")).toHaveTextContent("24,850");
    expect(screen.getAllByTestId(/^chain-skeleton-row-/)).toHaveLength(8);
  });

  it("renders no skeleton rows or busy state in the ready grid", () => {
    renderGrid();

    expect(screen.getByTestId("chain")).not.toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("chain-skeleton-spot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-skeleton-row-0")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chain-narrow-skeleton-row-0")).not.toBeInTheDocument();
    expect(screen.getByTestId("chain-24800-CE-bid")).toHaveTextContent("110");
  });
});
