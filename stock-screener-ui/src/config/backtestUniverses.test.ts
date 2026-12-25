import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  BACKTEST_UNIVERSES,
  BACKTEST_UNIVERSE_INDEX_IDS,
  findUniversePreset,
  resolveBacktestUniverse,
  type BacktestUniverseId,
} from "./backtestUniverses";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const constituentsSource = source("chart_patterns/constituents.py");
const indexMembersSource = source("chart_patterns/index_members.py");

function pythonList(name: string): string[] {
  const match = constituentsSource.match(new RegExp(`^${name} = \\[([^\\]]*)\\]`, "m"));
  expect(match, `missing ${name} in chart_patterns/constituents.py`).not.toBeNull();
  return [...match![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

const BACKEND_CONSTANTS: Record<BacktestUniverseId, string> = {
  nifty50: "NIFTY50",
  nifty100: "NIFTY100",
  nifty200: "NIFTY200",
  nifty500: "NIFTY500",
};

describe("backtest universe presets", () => {
  test.each(Object.keys(BACKTEST_UNIVERSES) as BacktestUniverseId[])(
    "%s matches chart_patterns/constituents.py exactly",
    (id) => {
      expect([...BACKTEST_UNIVERSES[id]]).toEqual(pythonList(BACKEND_CONSTANTS[id]));
    },
  );

  test("backend index-members endpoint serves the same static lists", () => {
    // `members_for_index` returns STATIC_MEMBERS verbatim for these ids, which
    // is what /api/chart-patterns/index/{id}/members serializes as `symbols`.
    const staticBlock = indexMembersSource.match(/STATIC_MEMBERS[^=]*=\s*\{([^}]*)\}/)?.[1] ?? "";
    for (const id of Object.keys(BACKTEST_UNIVERSES) as BacktestUniverseId[]) {
      const indexId = BACKTEST_UNIVERSE_INDEX_IDS[id];
      expect(staticBlock).toContain(`"${indexId}": ${BACKEND_CONSTANTS[id]}`);
      expect(pythonList(BACKEND_CONSTANTS[id])).toEqual([...BACKTEST_UNIVERSES[id]]);
    }
  });

  test("resolves preset ids case-insensitively and ignores unknown ids", () => {
    expect(resolveBacktestUniverse("nifty50")).toBe("nifty50");
    expect(resolveBacktestUniverse("  NIFTY100 ")).toBe("nifty100");
    expect(resolveBacktestUniverse("NIFTY")).toBeNull();
    expect(resolveBacktestUniverse("bogus")).toBeNull();
    expect(resolveBacktestUniverse(null)).toBeNull();
  });

  test("matches selected symbols regardless of order, but only for exact sets", () => {
    const nifty50 = [...BACKTEST_UNIVERSES.nifty50];
    expect(findUniversePreset(nifty50)).toBe("nifty50");
    expect(findUniversePreset([...nifty50].reverse())).toBe("nifty50");
    expect(findUniversePreset(nifty50.slice(0, 49))).toBeNull();
    expect(findUniversePreset([...nifty50, "NETWEB"])).toBeNull();
    expect(findUniversePreset([...nifty50, nifty50[0]])).toBeNull();
    expect(findUniversePreset([])).toBeNull();
    expect(findUniversePreset([...BACKTEST_UNIVERSES.nifty200].reverse())).toBe("nifty200");
  });
});
