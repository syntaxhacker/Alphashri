// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createComponent, createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MarketFilterRail, RANGE_COMMIT_DEBOUNCE_MS } from "./MarketFilterRail";
import { defaultMarketFilters, type MarketFilterState } from "./marketFilters";

function mount(initial: Partial<MarketFilterState> = {}) {
  const onChange = vi.fn<(patch: Partial<MarketFilterState>) => void>();
  const [filters, setFilters] = createSignal<MarketFilterState>({
    ...defaultMarketFilters(),
    ...initial,
  });
  render(() =>
    createComponent(MarketFilterRail, {
      get filters() {
        return filters();
      },
      onChange: (patch) => {
        onChange(patch);
        // The panel mirrors the patch straight back, like the real caller.
        setFilters((current) => ({ ...current, ...patch }));
      },
      sectors: [],
    }),
  );
  return { onChange, filters, setFilters };
}

function typeBound(testId: string, value: string): void {
  fireEvent.input(screen.getByTestId(`${testId}-input`), { target: { value } });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MarketFilterRail range commit debounce", () => {
  test("the first keystroke lands at once and the burst settles once more", () => {
    const { onChange } = mount();

    typeBound("market-filter-price-min", "1");
    // Leading edge: the control's first response is never held back.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 1 });

    typeBound("market-filter-price-min", "10");
    typeBound("market-filter-price-min", "100");
    expect(onChange).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS - 1);
    expect(onChange).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 100 });
  });

  test("later fields in the same burst settle together in one trailing patch", () => {
    const { onChange } = mount();

    typeBound("market-filter-price-min", "1");
    typeBound("market-filter-rsi-min", "40");
    expect(onChange).toHaveBeenCalledTimes(2);

    typeBound("market-filter-price-min", "100");
    typeBound("market-filter-rsi-min", "60");
    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);

    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 100, rsiMin: 60 });
  });

  test("the input paints the typed bound before any commit", () => {
    mount();

    typeBound("market-filter-price-min", "42");

    expect(screen.getByTestId("market-filter-price-min-input")).toHaveValue(42);
  });

  test("a slider burst commits the first nudge at once and the last one on settle", () => {
    const { onChange } = mount();
    const thumb = screen.getByTestId("market-filter-price-slider-min");

    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 10 });

    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 30 });
  });

  test("discrete toggles are not debounced", () => {
    const { onChange } = mount();

    fireEvent.click(screen.getByTestId("market-cap-mid"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].capTiers).toEqual(new Set(["mid"]));
  });

  test("an external write cancels the pending trailing commit", () => {
    const { onChange, filters, setFilters } = mount();

    typeBound("market-filter-price-min", "1");
    typeBound("market-filter-price-min", "10");
    // A chip removal / preset / reset owns the filters now.
    setFilters({ ...filters(), priceMin: 5 });

    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 1 });
  });

  test("a reset back to the previous bound still cancels the draft", () => {
    const { onChange, filters, setFilters } = mount();

    typeBound("market-filter-price-min", "1");
    typeBound("market-filter-price-min", "10");
    // priceMin was null before typing and is null again: a value-diff check
    // would miss this write and the draft would re-apply 10 after the reset.
    setFilters({ ...filters(), priceMin: null });

    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 1 });
  });

  test("unmount flushes the pending trailing patch instead of dropping it", () => {
    const { onChange } = mount();

    typeBound("market-filter-price-min", "1");
    typeBound("market-filter-price-min", "10");
    cleanup();

    // The last edit inside the window still reaches the panel...
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 10 });
    // ...and the timer cannot fire a second time afterwards.
    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  test("a preset that rewrites the pending bound to the same value wins", () => {
    const { onChange, filters, setFilters } = mount();

    typeBound("market-filter-price-min", "1");
    typeBound("market-filter-price-min", "10");
    // The preset writes the value that is already applied. A value-equality
    // check would call this our own echo and let "10" land 200ms later.
    setFilters({ ...filters(), priceMin: 1 });

    vi.advanceTimersByTime(RANGE_COMMIT_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({ priceMin: 1 });
  });
});
