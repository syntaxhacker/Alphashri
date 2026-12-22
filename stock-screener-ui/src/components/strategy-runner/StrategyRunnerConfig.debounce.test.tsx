// @vitest-environment happy-dom
/**
 * StrategyRunnerConfig symbol search: typing is a high-frequency trigger and
 * each committed term costs a symbol-search request, so bursts collapse into
 * one lookup for the final term, and unmounting clears the pending timer.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

const searchSymbols = vi.fn();
vi.mock("../../api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));
vi.mock("../replay/ScreenerSymbolPicker", () => ({
  ScreenerSymbolPicker: () => <div data-testid="symbol-picker-mock" />,
}));

import { RUNNER_SYMBOL_SEARCH_DEBOUNCE_MS, StrategyRunnerConfig } from "./StrategyRunnerConfig";

const baseProps = {
  config: { bot_uuids: [], date: "", end_date: "", symbols: [] },
  bots: [],
  isRunning: false,
  progress: { currentBot: 0, totalBots: 0, currentBotName: "" },
  setConfig: vi.fn(),
  loadBots: vi.fn().mockResolvedValue(undefined),
  startRunner: vi.fn(),
  stopRunner: vi.fn(),
  reset: vi.fn(),
};

function mount() {
  return render(() => (
    <UIProvider>
      <StrategyRunnerConfig {...baseProps} />
    </UIProvider>
  ));
}

function searchBox(): HTMLInputElement {
  return within(screen.getByTestId("sr-symbols-select")).getByRole("combobox") as HTMLInputElement;
}

describe("StrategyRunnerConfig symbol-search debounce", () => {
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

    await vi.advanceTimersByTimeAsync(RUNNER_SYMBOL_SEARCH_DEBOUNCE_MS - 1);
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
