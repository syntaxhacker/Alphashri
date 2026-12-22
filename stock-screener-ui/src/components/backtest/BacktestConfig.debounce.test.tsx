// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestConfig } from "./BacktestConfig";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import "@testing-library/jest-dom/vitest";

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(async () => ({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: false,
    updated_at: null,
    config: { v: 1, strategies: [] },
  })),
  putUserConfig: vi.fn(async (_scope: string, config: unknown) => ({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: true,
    updated_at: "2026-12-18T00:00:00+00:00",
    config,
  })),
}));

// happy-dom has no layout: stub the scroll metrics the component reads.
type ScrollDims = { scrollHeight: number; clientHeight: number; scrollTop: number };
let scrollDims = new WeakMap<Element, ScrollDims>();
const originalDims = new Map<string, PropertyDescriptor | undefined>();

function stubScrollMetrics() {
  scrollDims = new WeakMap();
  for (const key of ["scrollHeight", "clientHeight", "scrollTop"] as const) {
    originalDims.set(key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get() {
        return scrollDims.get(this)?.[key] ?? 0;
      },
      set(value: number) {
        const dims = scrollDims.get(this);
        if (dims) dims[key] = value;
      },
    });
  }
}

function restoreScrollMetrics() {
  for (const key of ["scrollHeight", "clientHeight", "scrollTop"] as const) {
    const original = originalDims.get(key);
    if (original) Object.defineProperty(HTMLElement.prototype, key, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
  originalDims.clear();
}

function Wrapper(props: { children: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

const strategy: Strategy = {
  id: "strategy-1",
  name: "ORB",
  params: [
    { key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 },
    { key: "tp_pct", label: "TP %", type: "number", default: 2, min: 0.1, max: 20, step: 0.1 },
  ],
};

const variation: StrategyVariation = {
  id: "var-1",
  name: "ORB Base",
  strategy_type: "ORB",
  is_template: true,
  description: "Original ORB strategy",
};

function props() {
  return {
    strategies: [strategy],
    variations: [variation],
    selectedStrategy: "orb",
    selectedVariation: null,
    params: {},
    selectedSymbols: [],
    days: 90,
    includeCosts: false,
    isRunning: false,
    saveToHistory: false,
    onStrategyChange: vi.fn(),
    onVariationChange: vi.fn(),
    onParamChange: vi.fn(),
    onDaysChange: vi.fn(),
    onIncludeCostsChange: vi.fn(),
    onSaveToHistoryChange: vi.fn(),
    onSymbolsChange: vi.fn(),
    onReset: vi.fn(),
    onRun: vi.fn(),
    onRunAndSave: vi.fn(),
  };
}

describe("BacktestConfig params measurement", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("coalesces resize bursts into one measurement per frame", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    stubScrollMetrics();
    try {
      render(() => <BacktestConfig {...props()} />, { wrapper: Wrapper });
      const scroll = screen.getByTestId("config-params-scroll");
      scrollDims.set(scroll, { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });

      const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));

      // One latch for the burst, and the region state is deferred with it.
      expect(rafSpy).toHaveBeenCalledTimes(1);
      expect(scroll).not.toHaveAttribute("role");

      vi.advanceTimersByTime(16);
      expect(scroll).toHaveAttribute("role", "region");
      expect(scroll).toHaveAttribute("aria-label", "Backtest parameters — scroll for more");
    } finally {
      restoreScrollMetrics();
    }
  });
});
