// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { OptionChainFilters } from "./OptionChainFilters";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OptionChainFilters", () => {
  it("displays current option type as available option", () => {
    render(() => (
      <OptionChainFilters
        filters={{ optionType: "BOTH", moneyness: "ALL", strikeRange: [0, 100000] }}
        setFilters={vi.fn()}
      />
    ));
    expect(screen.getByText("CE + PE")).toBeInTheDocument();
  });

  it("displays all filter option labels", () => {
    render(() => (
      <OptionChainFilters
        filters={{ optionType: "CE", moneyness: "ITM", strikeRange: [0, 100000] }}
        setFilters={vi.fn()}
      />
    ));
    expect(screen.getByText("Calls")).toBeInTheDocument();
    expect(screen.getByText("ITM")).toBeInTheDocument();
  });

  it("uses option-type labels that fit the 124px control at 390", () => {
    render(() => (
      <OptionChainFilters
        filters={{ optionType: "BOTH", moneyness: "ALL", strikeRange: [0, 100000] }}
        setFilters={vi.fn()}
      />
    ));
    const select = screen.getByTestId("option-type-select").querySelector("select") as HTMLSelectElement;
    const labels = Array.from(select.options).map((option) => option.textContent ?? "");

    expect(labels).toEqual(["CE + PE", "Calls", "Puts"]);
    for (const label of labels) expect(label.length).toBeLessThanOrEqual(7);
  });

  it("keeps BOTH/CE/PE values when an option-type label is chosen", () => {
    const setFilters = vi.fn();
    render(() => (
      <OptionChainFilters
        filters={{ optionType: "BOTH", moneyness: "ALL", strikeRange: [0, 100000] }}
        setFilters={setFilters}
      />
    ));
    const select = screen.getByTestId("option-type-select").querySelector("select") as HTMLSelectElement;

    expect(Array.from(select.options).map((option) => option.value)).toEqual(["BOTH", "CE", "PE"]);
    fireEvent.change(select, { target: { value: "PE" } });
    expect(setFilters).toHaveBeenCalledWith({ optionType: "PE" });
  });

  it("shows strike range inputs with correct labels", () => {
    render(() => (
      <OptionChainFilters
        filters={{ optionType: "BOTH", moneyness: "ALL", strikeRange: [24000, 25000] }}
        setFilters={vi.fn()}
      />
    ));
    expect(screen.getByTestId("strike-min-input")).toBeInTheDocument();
    expect(screen.getByTestId("strike-max-input")).toBeInTheDocument();
    expect(screen.getAllByText("Strike Min").length).toBeGreaterThan(0);
  });
});
