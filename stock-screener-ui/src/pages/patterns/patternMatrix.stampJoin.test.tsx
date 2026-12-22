// @vitest-environment happy-dom
/**
 * Scan-stamp join rule: an entry cached before the summary landed (null
 * stamp) is pre-scan data and must not answer a later, stamped request.
 * The opposite direction (stamped entry, null request during the
 * pre-summary race) still joins.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup } from "@solidjs/testing-library";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
vi.mock("@/api/chartPatterns", () => ({
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
}));

import {
  __resetPatternMatrixCacheForTests,
  createPatternMatrixCache,
  fetchMatrixForTimeframe,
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

describe("fetchMatrixForTimeframe scan-stamp join", () => {
  beforeEach(() => {
    fetchPatternMatrix.mockReset();
    fetchPatternMatrix.mockImplementation(
      (_universe: string, opts: { timeframes?: string[] }) =>
        Promise.resolve(payloadFor(opts?.timeframes?.[0] ?? "")),
    );
    __resetPatternMatrixCacheForTests();
  });

  afterEach(() => {
    cleanup();
    __resetPatternMatrixCacheForTests();
  });

  test("a null-stamped pre-scan entry does not join a later scan stamp", async () => {
    const cache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(1);

    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);
  });

  test("same stamp joins; a null request during the pre-summary race still joins", async () => {
    const cache = createPatternMatrixCache();
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // Same stamp: cached.
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk1");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // Summary not landed yet (null request): the stamped entry answers.
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", null);
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(2);

    // A distinct stamp means a scan landed: replaced.
    await fetchMatrixForTimeframe(cache, "nifty500", "1D", "rk2");
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
  });
});
