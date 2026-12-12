// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, waitFor } from "@solidjs/testing-library";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
vi.mock("@/api/chartPatterns", () => ({
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
}));

import {
  createPatternMatrixCache,
  usePatternMatrix,
  usePatternMatrixAll,
} from "./patternMatrix";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

function payloadFor(tf: string): PatternMatrixResponse {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows: [],
    data_through: null,
  } as PatternMatrixResponse;
}

describe("patternMatrix hooks: no ownerless computations", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchPatternMatrix.mockReset();
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) =>
      Promise.resolve(payloadFor(opts?.timeframes?.[0] ?? "")),
    );
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    warnSpy.mockRestore();
  });

  test("mount / TF-cycle / unmount x3 emits no outside-root warnings", async () => {
    const outsideRoot = () =>
      warnSpy.mock.calls.filter((c: unknown[]) =>
        String(c[0] ?? "").includes("computations created outside"),
      );

    for (let round = 0; round < 3; round++) {
      const cache = createPatternMatrixCache();
      const [tf, setTf] = createSignal("1D");
      const [all, setAll] = createSignal(false);
      const Probe = () => {
        usePatternMatrix(
          () => "nifty500",
          () => !all(),
          () => "rk1",
          () => [tf()],
          cache,
        );
        const { sections, loading } = usePatternMatrixAll(
          () => "nifty500",
          () => all(),
          () => "rk1",
          () => ["1D", "5m", "15m"],
          cache,
        );
        return (
          <div data-testid="probe">
            {loading() ? "loading" : sections().length}
          </div>
        );
      };
      const { unmount } = render(() => <Probe />);
      await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalled());
      // Cycle the single-TF selection, then flip into All mode.
      setTf("5m");
      await waitFor(() =>
        expect(
          fetchPatternMatrix.mock.calls.some(
            (c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes?.[0] === "5m",
          ),
        ).toBe(true),
      );
      setAll(true);
      await waitFor(() =>
        expect(
          fetchPatternMatrix.mock.calls.filter(
            (c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes?.length === 1,
          ).length,
        ).toBeGreaterThanOrEqual(3),
      );
      unmount();
    }

    expect(outsideRoot()).toEqual([]);
  });
});
