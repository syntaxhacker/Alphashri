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

  it("each symbol appears exactly once in the DOM at >5 symbols (R10)", () => {
    const symbols = ["TCS", "INFY", "RELIANCE", "WIPRO", "HDFC", "ICICI"];
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    for (const s of symbols) {
      expect(screen.getAllByText(s)).toHaveLength(1);
    }
  });

  it("edits chips from the single composite tab stop", async () => {
    render(() => <SymbolChips selectedSymbols={["TCS", "INFY", "RELIANCE"]} onSymbolsChange={mockOnSymbolsChange} />,
      { wrapper: Wrapper },
    );
    const input = screen.getByRole("combobox");
    input.focus();
    // First Left lands on the last chip; Delete removes it.
    await fireEvent.keyDown(input, { key: "ArrowLeft" });
    await fireEvent.keyDown(input, { key: "Delete" });
    expect(mockOnSymbolsChange).toHaveBeenCalledWith(["TCS", "INFY"]);
  });

  it("ArrowRight from no active chip starts on the first chip", async () => {
    render(() => <SymbolChips selectedSymbols={["TCS", "INFY", "RELIANCE"]} onSymbolsChange={mockOnSymbolsChange} />,
      { wrapper: Wrapper },
    );
    const input = screen.getByRole("combobox");
    input.focus();
    // Right enters from the start (Left enters from the end); Delete proves it.
    await fireEvent.keyDown(input, { key: "ArrowRight" });
    await fireEvent.keyDown(input, { key: "Delete" });
    expect(mockOnSymbolsChange).toHaveBeenCalledWith(["INFY", "RELIANCE"]);
  });

  it("clears all symbols through the field's clear affordance", async () => {
    render(() => <SymbolChips selectedSymbols={["TCS", "INFY"]} onSymbolsChange={mockOnSymbolsChange} />,
      { wrapper: Wrapper },
    );
    await fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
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

  it("keeps one tag row for many symbols with no external overflow control", () => {
    const symbols = Array.from({ length: 20 }, (_, i) => `SYM${i}`);
    render(() => <SymbolChips selectedSymbols={symbols} onSymbolsChange={mockOnSymbolsChange} />, {
      wrapper: Wrapper,
    });
    // happy-dom has no layout, so the MultiSelect keeps all tags; the point is
    // that the row is owned by the field (inline +N in a real layout), not a
    // second external row.
    expect(document.querySelectorAll('[data-part="multiselect-tag"]').length).toBe(20);
    expect(screen.queryByTestId("symbol-expand-more-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("symbol-chips")).not.toBeInTheDocument();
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
