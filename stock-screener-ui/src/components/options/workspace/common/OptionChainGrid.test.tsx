// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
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

describe("OptionChainGrid", () => {
  it("renders one CE+PE table at wide sizes and a one-sided toggle at narrow sizes", () => {
    renderGrid();

    const wide = screen.getByTestId("chain-grid-wide");
    const narrow = screen.getByTestId("chain-grid-narrow");
    expect(wide.className).toContain("hidden");
    expect(wide.className).toContain("md:block");
    expect(narrow.className).toContain("md:hidden");
    expect(screen.getByTestId("chain-side-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("chain").className).toContain("overflow-x-hidden");
    expect(screen.getByTestId("chain").className).toContain("max-w-full");
  });

  it("shows bid, ask, last, OI and IV on both sides with numeric alignment", () => {
    renderGrid();

    expect(screen.getByTestId("chain-24800-CE-bid")).toHaveTextContent("110");
    expect(screen.getByTestId("chain-24800-CE-ask")).toHaveTextContent("112");
    expect(screen.getByTestId("chain-24800-CE-last")).toHaveTextContent("150");
    expect(screen.getByTestId("chain-24800-CE-oi")).toHaveTextContent("1,200");
    expect(screen.getByTestId("chain-24800-CE-iv")).toHaveTextContent("15.2%");
    expect(screen.getByTestId("chain-24800-PE-bid")).toHaveTextContent("90");
    expect(screen.getByTestId("chain-24800-PE-iv")).toHaveTextContent("16.4%");
    expect(screen.getByTestId("chain-24800-CE-last").className).toContain("font-mono");
    expect(screen.getByTestId("chain-24800-CE-last").className).toContain("tabular-nums");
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

  it("shows a one-line empty state and never nests buttons", () => {
    renderWithProviders(() => (
      <OptionChainGrid rows={[]} spot={24850} onPick={vi.fn()} data-testid="empty-chain" />
    ));

    expect(screen.getByTestId("chain-empty")).toHaveTextContent("No chain");
    expect(document.querySelectorAll("button button")).toHaveLength(0);
  });
});
