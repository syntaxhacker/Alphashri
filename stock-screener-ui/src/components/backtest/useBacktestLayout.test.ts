// @vitest-environment happy-dom
import { describe, expect, test, beforeEach, afterEach } from "vitest";
import { cleanup, renderHook } from "@solidjs/testing-library";
import {
  useBacktestLayout,
  RAIL_DEFAULT_WIDTH,
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
} from "./useBacktestLayout";

const KEY = "alphashri.backtest.layout.v2";
const LEGACY = "alphashri.backtest.layout.v1";

afterEach(() => {
  cleanup();
});

describe("useBacktestLayout", () => {
  beforeEach(() => localStorage.clear());

  test("defaults: Chart stage, Walk-forward sub-tab, index closed, 360px rail", () => {
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("chart");
    expect(result.robustnessTab()).toBe("walkforward");
    expect(result.indexOpen()).toBe(false);
    expect(result.chartMode()).toBe("all");
    expect(result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
    expect(RAIL_DEFAULT_WIDTH).toBe(360);
  });

  test("stage, robustness sub-tab and index state persist", () => {
    const { result } = renderHook(() => useBacktestLayout());
    result.setStage("robustness");
    result.setRobustnessTab("montecarlo");
    result.toggleIndex();
    expect(result.stage()).toBe("robustness");
    expect(result.robustnessTab()).toBe("montecarlo");
    expect(result.indexOpen()).toBe(true);
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    expect(saved.stage).toBe("robustness");
    expect(saved.robustnessTab).toBe("montecarlo");
    expect(saved.indexOpen).toBe(true);
  });

  test("rail width clamps to 320/560 and persists", () => {
    const { result } = renderHook(() => useBacktestLayout());
    result.setRailWidth(10);
    expect(result.railWidth()).toBe(RAIL_MIN_WIDTH);
    result.setRailWidth(520);
    expect(result.railWidth()).toBe(520);
    result.setRailWidth(1000);
    expect(result.railWidth()).toBe(RAIL_MAX_WIDTH);
    expect(RAIL_MAX_WIDTH).toBe(560);
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    expect(saved.railWidth).toBe(RAIL_MAX_WIDTH);
  });

  test("migrates a v1 payload when v2 is absent and leaves v1 readable", () => {
    localStorage.setItem(
      LEGACY,
      JSON.stringify({
        railWidth: 440,
        stage: "edge",
        panels: { config: true, results: true, trades: true, edge: true, walkforward: true, montecarlo: true },
      }),
    );
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.railWidth()).toBe(440);
    expect(result.stage()).toBe("edge");
    // The migration is written under v2 without panels...
    const migrated = JSON.parse(localStorage.getItem(KEY) || "{}");
    expect(migrated.stage).toBe("edge");
    expect(migrated.panels).toBeUndefined();
    // ...and the legacy key is untouched, still readable.
    const legacy = JSON.parse(localStorage.getItem(LEGACY) || "{}");
    expect(legacy.panels.trades).toBe(true);
  });

  test("v2 wins over v1 when both exist", () => {
    localStorage.setItem(LEGACY, JSON.stringify({ stage: "edge", railWidth: 520 }));
    localStorage.setItem(KEY, JSON.stringify({ stage: "trades", railWidth: 320 }));
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("trades");
    expect(result.railWidth()).toBe(320);
  });

  test("restores a saved stage and clamps a legacy wide rail", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ railWidth: 760, stage: "edge", robustnessTab: "montecarlo", indexOpen: true }),
    );
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.railWidth()).toBe(RAIL_MAX_WIDTH);
    expect(result.stage()).toBe("edge");
    expect(result.robustnessTab()).toBe("montecarlo");
    expect(result.indexOpen()).toBe(true);
  });

  test("ignores the legacy all-panels-open payload: the cram cannot be restored", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        railWidth: 440,
        panels: {
          config: true,
          results: true,
          trades: true,
          edge: true,
          walkforward: true,
          montecarlo: true,
        },
      }),
    );
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("chart");
    expect(result.railWidth()).toBe(440);
    expect(JSON.parse(localStorage.getItem(KEY) || "{}").panels).toBeUndefined();
  });

  test("an unknown saved stage falls back to Chart", () => {
    localStorage.setItem(KEY, JSON.stringify({ stage: "nonsense" }));
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("chart");
  });

  test("chart mode persists", () => {
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.chartMode()).toBe("all");
    result.setChartMode("trades");
    expect(result.chartMode()).toBe("trades");
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    expect(saved.chartMode).toBe("trades");
  });

  test("corrupt storage falls back to defaults without throwing", () => {
    localStorage.setItem(KEY, "{not valid json");
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("chart");
    expect(result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
    expect(result.chartMode()).toBe("all");
  });

  test("a partial legacy payload only fills the fields it carries", () => {
    localStorage.setItem(LEGACY, JSON.stringify({ panels: { trades: true } }));
    const first = renderHook(() => useBacktestLayout());
    expect(first.result.stage()).toBe("chart");
    expect(first.result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
    expect(first.result.indexOpen()).toBe(false);
    first.unmount?.();

    localStorage.clear();
    localStorage.setItem(LEGACY, JSON.stringify({ railWidth: 300 }));
    const second = renderHook(() => useBacktestLayout());
    expect(second.result.railWidth()).toBe(RAIL_MIN_WIDTH);
    expect(second.result.stage()).toBe("chart");
  });

  test("invalid stage and chartMode values fall back to the defaults", () => {
    localStorage.setItem(KEY, JSON.stringify({ stage: "nonsense", chartMode: "sideways" }));
    const { result } = renderHook(() => useBacktestLayout());
    expect(result.stage()).toBe("chart");
    expect(result.chartMode()).toBe("all");
  });

  test("a non-finite width falls back to the default instead of poisoning layout", () => {
    const { result } = renderHook(() => useBacktestLayout());
    result.setRailWidth(Number.NaN);
    expect(result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
    result.setRailWidth(Number.POSITIVE_INFINITY);
    expect(result.railWidth()).toBe(RAIL_MAX_WIDTH);

    cleanup();
    localStorage.clear();
    localStorage.setItem(KEY, JSON.stringify({ railWidth: "abc" }));
    const restored = renderHook(() => useBacktestLayout());
    expect(restored.result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
  });

  test("setters are idempotent: the same value does not re-notify or re-persist", () => {
    const { result } = renderHook(() => useBacktestLayout());
    const persisted = localStorage.getItem(KEY);
    result.setStage("chart");
    result.setChartMode("all");
    result.setIndexOpen(false);
    result.setRailWidth(RAIL_DEFAULT_WIDTH);
    // No state identity change -> the persistence effect never re-runs.
    expect(localStorage.getItem(KEY)).toBe(persisted);
    // A real change still persists.
    result.setStage("results");
    expect(JSON.parse(localStorage.getItem(KEY) || "{}").stage).toBe("results");
  });

  test("reset restores defaults", () => {
    const { result } = renderHook(() => useBacktestLayout());
    result.setStage("trades");
    result.setRailWidth(520);
    result.setIndexOpen(true);
    result.reset();
    expect(result.stage()).toBe("chart");
    expect(result.railWidth()).toBe(RAIL_DEFAULT_WIDTH);
    expect(result.indexOpen()).toBe(false);
  });
});
