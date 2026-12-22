// Temporary measurement probe (deleted after the run): cost of the closed-
// palette index rebuild that GlobalSpotlightHost runs on every hub poll.
import { expect, test } from "vitest";
import { buildGlobalSpotlightIndex, updateGlobalSpotlightIndex } from "./globalSpotlightIndex";

test("measure closed-palette poll rebuild", () => {
  const rows = Array.from({ length: 6000 }, (_, i) => ({
    symbol: `SYM${i}`,
    name: `Company ${i}`,
    sector: `S${i % 12}`,
    exchange: "NSE",
    etf: i % 100 === 0,
    logoid: `logo-${i}`,
  }));
  let index = buildGlobalSpotlightIndex({ universe: "india", rows });
  const times: number[] = [];
  for (let frame = 0; frame < 5; frame += 1) {
    // Fresh row objects, exactly what a snapshot poll hands over.
    const fresh = rows.map((row) => ({ ...row }));
    const start = performance.now();
    index = updateGlobalSpotlightIndex(index, { universe: "india", rows: fresh });
    times.push(performance.now() - start);
  }
  console.log(
    `closed-palette rebuild ms over 5 poll frames: ${times.map((t) => t.toFixed(1)).join(", ")}`,
  );
  expect(index.items.length).toBeGreaterThan(6000);
});
