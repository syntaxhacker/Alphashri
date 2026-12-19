// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { SymbolChips } from "./SymbolChips";
import { searchSymbols } from "../../api/symbols";
import "@testing-library/jest-dom/vitest";

afterEach(cleanup);

vi.mock("../../api/symbols", () => ({
  searchSymbols: vi.fn(),
}));

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("SymbolChips", () => {
  const mockOnSymbolsChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the multi-select input", () => {
    render(() => <SymbolChips selectedSymbols={[]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("symbol-multiselect")).toBeInTheDocument();
  });

  it("renders with no symbols initially", () => {
    render(() => <SymbolChips selectedSymbols={[]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId("symbol-chips")).not.toBeInTheDocument();
  });

  it("shows no second chip row at ≤5 symbols — MultiSelect chips are the single representation (D08)", () => {
    const symbols = ["TCS", "INFY", "RELIANCE"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId("symbol-chips")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chip-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("symbol-multiselect")).toBeInTheDocument();
  });

  it("collapsed overflow shows only the toggle, no chip row (R10)", () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    const allChips = screen.getAllByTestId(/^(chip-|symbol-expand)/);
    expect(allChips.length).toBe(1);
    expect(screen.getByTestId("symbol-expand-more-btn")).toBeInTheDocument();
    expect(screen.queryByTestId(/^chip-/)).not.toBeInTheDocument();
  });

  it("each symbol appears exactly once in the DOM at >5 symbols (R10)", () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    for (const s of symbols) {
      expect(screen.getAllByText(s)).toHaveLength(1);
    }
  });

  it("overflow toggle is a real <button> with keyboard semantics (A6)", () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    const btn = screen.getByTestId("symbol-expand-more-btn");
    expect(btn.tagName).toBe("BUTTON");
    expect(btn).toHaveAttribute("type", "button");
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(btn).toHaveAttribute("aria-controls", "symbol-chips");
  });

  it("expands to show overflow-only chips when clicking expand button (R10)", async () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("symbol-expand-more-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("chip-ICICI")).toBeInTheDocument();
      const allChips = screen.getAllByTestId(/^(chip-|symbol-expand)/);
      expect(allChips.length).toBe(2);
    });
    expect(screen.getByTestId("symbol-expand-less-btn")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-expand-less-btn")).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByTestId("symbol-expand-more-btn")).not.toBeInTheDocument();
  });

  it("collapses back when clicking collapse button", async () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("symbol-expand-more-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("symbol-expand-less-btn")).toBeInTheDocument();
    });
    await fireEvent.click(screen.getByTestId("symbol-expand-less-btn"));
    await waitFor(() => {
      const allChips = screen.getAllByTestId(/^(chip-|symbol-expand)/);
      expect(allChips.length).toBe(1);
    });
    expect(screen.getByTestId("symbol-expand-more-btn")).toBeInTheDocument();
  });

  it("keeps the overflow row on one scrollable line instead of stacking at 320px", async () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("symbol-expand-more-btn"));
    const row = await screen.findByTestId("symbol-chips");
    // nowrap + horizontal scroll is the documented status-row contract: the
    // pinned top band stays one chip tall however many symbols are selected.
    expect(row.className).toContain("flex-nowrap");
    expect(row.className).not.toContain("flex-wrap");
    expect(row.className).toContain("overflow-x-auto");
    expect(row.className).toContain("min-w-0");
    // Chips keep their intrinsic width inside the scroll row.
    expect(screen.getByTestId("chip-ICICI").className).toContain("shrink-0");
    expect(screen.getByTestId("chip-ICICI").className).toContain("whitespace-nowrap");
    expect(screen.getByTestId("symbol-expand-less-btn").className).toContain("shrink-0");
  });

  it("calls onSymbolsChange when clicking chip X button (expanded overflow row)", async () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("symbol-expand-more-btn"));
    const chipBadge = await screen.findByTestId("chip-ICICI");
    const svg = chipBadge.querySelector("svg");
    expect(svg).toBeInTheDocument();
    if (svg) {
      await fireEvent.click(svg);
    }
    await waitFor(() => {
      expect(mockOnSymbolsChange).toHaveBeenCalledWith(["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC"]);
    });
  });

  it("shows clear button when symbols are selected", () => {
    render(() => <SymbolChips selectedSymbols={["TCS"]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("clear-symbols-btn")).toBeInTheDocument();
  });

  it("does not show clear button when no symbols selected", () => {
    render(() => <SymbolChips selectedSymbols={[]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId("clear-symbols-btn")).not.toBeInTheDocument();
  });

  it("clears all symbols when clear button is clicked", async () => {
    render(() => <SymbolChips selectedSymbols={["TCS", "INFY"]} onSymbolsChange={mockOnSymbolsChange} />,
      { wrapper: Wrapper },
    );
    await fireEvent.click(screen.getByTestId("clear-symbols-btn"));
    expect(mockOnSymbolsChange).toHaveBeenCalledWith([]);
  });

  it("renders no chip row for a single symbol (no expand button either)", () => {
    render(() => <SymbolChips selectedSymbols={["TCS"]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId("chip-TCS")).not.toBeInTheDocument();
    expect(screen.queryByTestId("symbol-chips")).not.toBeInTheDocument();
    expect(screen.queryByTestId("symbol-expand-more-btn")).not.toBeInTheDocument();
  });

  it("handles many symbols", () => {
    const symbols = Array.from({ length: 20 }, (_, i) => `SYM${i}`);
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    const visibleChips = screen.queryAllByTestId(/^chip-/);
    expect(visibleChips.length).toBe(0);
    expect(screen.getByTestId("symbol-expand-more-btn")).toHaveTextContent("+15 more");
  });

  it("search shows results, closes after pick, clears query and emits the symbol", async () => {
    vi.mocked(searchSymbols).mockResolvedValue([
      { symbol: "TATASTEEL", name: "Tata Steel Limited" },
      { symbol: "TATAPOWER", name: "Tata Power Co Ltd" },
    ]);
    render(() => <SymbolChips selectedSymbols={["WAAREEENER"]} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    const input = within(screen.getByTestId("symbol-multiselect")).getByRole("combobox");
    await fireEvent.input(input, { target: { value: "TATA" } });
    expect(screen.getByText("Searching…")).toBeInTheDocument();
    expect(
      await screen.findByText("TATASTEEL - Tata Steel Limited", {}, { timeout: 1500 }),
    ).toBeInTheDocument();
    expect(searchSymbols).toHaveBeenCalledWith("TATA", 20);

    await fireEvent.click(screen.getByText("TATASTEEL - Tata Steel Limited"));
    await waitFor(() =>
      expect(mockOnSymbolsChange).toHaveBeenCalledWith(["WAAREEENER", "TATASTEEL"]),
    );
    // Remote-search results close and reset after picking so the next query
    // starts fresh and tags render as clean symbols.
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
