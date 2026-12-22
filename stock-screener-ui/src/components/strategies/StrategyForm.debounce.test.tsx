// @vitest-environment happy-dom
/**
 * StrategyForm custom-stocks search: typing is a high-frequency trigger and
 * each committed term costs a symbol-search request, so bursts collapse into
 * one lookup for the final term, and unmounting clears the pending timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";

const searchSymbols = vi.fn();
vi.mock("../../api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));

import { STRATEGY_SYMBOL_SEARCH_DEBOUNCE_MS, StrategyForm } from "./StrategyForm";

const baseProps = {
  mode: "create" as const,
  template: null,
  opened: true,
  onClose: vi.fn(),
  onSubmit: vi.fn(),
  isBotRunning: false,
};

function mount() {
  return render(() => (
    <UIProvider>
      <StrategyForm {...baseProps} />
    </UIProvider>
  ));
}

function searchBox(): HTMLInputElement {
  return within(screen.getByTestId("strategy-custom-watchlist")).getByRole(
    "combobox",
  ) as HTMLInputElement;
}

describe("StrategyForm symbol-search debounce", () => {
  beforeEach(() => {
    // Only the debounce timer is fake; rAF-driven UI transitions stay real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    searchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("rapid typing fires one lookup for the final term", async () => {
    mount();
    const input = searchBox();
    fireEvent.input(input, { target: { value: "r" } });
    fireEvent.input(input, { target: { value: "re" } });
    fireEvent.input(input, { target: { value: "rel" } });

    await vi.advanceTimersByTimeAsync(STRATEGY_SYMBOL_SEARCH_DEBOUNCE_MS - 1);
    expect(searchSymbols).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(searchSymbols).toHaveBeenCalledTimes(1);
    expect(searchSymbols).toHaveBeenCalledWith("rel", 20);
  });

  it("unmount clears the pending lookup", async () => {
    const { unmount } = mount();
    fireEvent.input(searchBox(), { target: { value: "reli" } });
    unmount();

    await vi.advanceTimersByTimeAsync(1000);
    expect(searchSymbols).not.toHaveBeenCalled();
  });
});
