// @vitest-environment happy-dom
import { createRoot } from "solid-js";
import { describe, expect, test } from "vitest";

import {
  DOI_MODE_LABELS,
  buildDoiHeatmap,
  heatPctThresholds,
  heatmapCoverage,
  heatmapEmptyKind,
  tapeSignature,
  type DoiTapeRow,
} from "./doiHeatmap";
import { createStoreState } from "./niftyReportStore.state";
import { HEAT_MODE_KEY } from "./niftyReportStore.types";
import { chainAt, isoAt } from "./reportTestFixtures";

/** Chain from per-strike `[ceOi, peOi]` legs (tuple idx 2/3 per chainTuple). */
function chainOf(entries: Record<number, [number | null, number | null]>): DoiTapeRow["chain"] {
  const out: Record<string, (number | null)[]> = {};
  for (const [strike, [ce, pe]] of Object.entries(entries)) {
    out[strike] = [10, 12, ce, pe, 100, 100];
  }
  return out;
}

function tapeRow(
  min: number,
  spot: number,
  chain: DoiTapeRow["chain"],
  totals?: { ce?: number; pe?: number },
): DoiTapeRow {
  return {
    t: isoAt(min),
    spot,
    chain,
    ce_oi: totals?.ce ?? 0,
    pe_oi: totals?.pe ?? 0,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("buildDoiHeatmap — lag and since-open cells", () => {
  const rows = Array.from({ length: 7 }, (_, i) =>
    tapeRow(i, 10_000, chainOf({ 10_000: [i * 1_000, 0], 10_101: [i * 1_000, i === 0 ? 500 : null] })),
  );
  const model = buildDoiHeatmap(rows, { widthPts: 500 });

  test("d5 uses frame0 as base before the lag window opens, then i-lag", () => {
    expect(model.strikes).toEqual([10_000, 10_101]);
    // frame0 vs itself, frames1-4 vs frame0, frame5 vs frame0, frame6 vs frame1.
    expect(model.cells.d5.map((frame) => frame[0])).toEqual([0, 1_000, 2_000, 3_000, 4_000, 5_000, 5_000]);
  });

  test("since-open is always frame0-based", () => {
    expect(model.cells.since.map((frame) => frame[0])).toEqual([0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000]);
  });

  test("a null leg at either endpoint nulls the whole net cell", () => {
    expect(model.cells.d5[0][1]).toBe(0);
    expect(model.cells.d5[1][1]).toBeNull();
    expect(model.cells.since[6][1]).toBeNull();
  });

  test("frames stay aligned with the sorted input rows", () => {
    expect(model.frames).toHaveLength(7);
    expect(model.frames[6]).toEqual({ t: isoAt(6), spot: 10_000, index: 6 });
    expect(model.forward15).toHaveLength(7);
  });

  test("a strike missing at an endpoint is null, not zero", () => {
    const sparse = [
      tapeRow(0, 10_000, chainOf({ 10_000: [0, 0], 10_100: [0, 0] })),
      tapeRow(1, 10_000, chainOf({ 10_000: [100, 0] })),
    ];
    const m = buildDoiHeatmap(sparse, { widthPts: 500 });
    expect(m.cells.since[1]).toEqual([100, null]);
  });
});

describe("buildDoiHeatmap — median-centred grid, cap 41", () => {
  const strikes = Array.from({ length: 81 }, (_, i) => 8_000 + i * 50);
  const rows = [9_000, 10_000, 11_000].map((spot, i) =>
    tapeRow(i, spot, chainAt(strikes, 1_000, 1_000)),
  );

  test("grid centres on the median spot (10000), not the last spot (11000)", () => {
    const model = buildDoiHeatmap(rows, { widthPts: 10_000 });
    expect(model.medianSpot).toBe(10_000);
    expect(model.strikes).toHaveLength(41);
    expect(model.strikes[0]).toBe(9_000);
    expect(model.strikes[model.strikes.length - 1]).toBe(11_000);
    expect(model.strikes).toContain(10_000);
    expect([...model.strikes].sort((a, b) => a - b)).toEqual(model.strikes);
  });

  test("widthPts filters the union before the cap", () => {
    const model = buildDoiHeatmap(rows, { widthPts: 200 });
    expect(model.strikes).toEqual([9_800, 9_850, 9_900, 9_950, 10_000, 10_050, 10_100, 10_150, 10_200]);
  });

  test("even-count median averages the two middle spots", () => {
    const model = buildDoiHeatmap(
      [tapeRow(0, 10_000, chainAt([10_000], 0, 0)), tapeRow(1, 10_100, chainAt([10_100], 0, 0))],
      { widthPts: 500 },
    );
    expect(model.medianSpot).toBe(10_050);
  });
});

describe("buildDoiHeatmap — rowMax, percentiles, extremes", () => {
  test("percentiles are nearest-rank over nonzero |cell| per mode", () => {
    const ceSeq = [0, 10, 20, 30, 40, 50, 100];
    const rows = ceSeq.map((ce, i) => tapeRow(i, 10_000, chainOf({ 10_000: [ce, 0] })));
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.rowMax).toEqual({ d5: 90, since: 100 });
    // d5 nonzero |v| = [10,20,30,40,50,90]; since = [10,20,30,40,50,100].
    expect(model.percentiles.d5).toEqual([30, 50, 90, 90, 90, 90]);
    expect(model.percentiles.since).toEqual([30, 50, 100, 100, 100, 100]);
  });

  test("heatPctThresholds pins p50..max index math and the empty case", () => {
    expect(heatPctThresholds([0, 5, 15])).toEqual([5, 15, 15, 15, 15, 15]);
    expect(heatPctThresholds([])).toEqual([0, 0, 0, 0, 0, 0]);
    expect(heatPctThresholds([0, 0])).toEqual([0, 0, 0, 0, 0, 0]);
  });

  test("write/cover extremes keep the first occurrence on ties (frame, then strike)", () => {
    const ceByFrame: [number, number][] = [
      [100, 100],
      [100, 100],
      [600, 600],
      [100, 600],
    ];
    const rows = ceByFrame.map(([ce100, ce101], i) =>
      tapeRow(i, 10_000, chainOf({ 10_000: [ce100, 100], 10_100: [ce101, 100] })),
    );
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.extremes.d5.write).toEqual({ frame: 2, strike: 10_000, value: 500 });
    expect(model.extremes.d5.cover).toEqual({ frame: 0, strike: 10_000, value: 0 });
    expect(model.extremes.since.write).toEqual({ frame: 2, strike: 10_000, value: 500 });
  });

  test("column extremes are the max/min column-summed d5 frames", () => {
    const ceByFrame: [number, number][] = [
      [0, 0],
      [100, 0],
      [100, 50],
      [0, 0],
      [-200, 0],
    ];
    const rows = ceByFrame.map(([a, b], i) =>
      tapeRow(i, 10_000, chainOf({ 10_000: [a, 100], 10_100: [b, 100] })),
    );
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.columnExtremes.max).toEqual({ frame: 2, value: 150 });
    expect(model.columnExtremes.min).toEqual({ frame: 4, value: -200 });
  });

  test("side extremes pick the max d5 ΔCE and ΔPE cells independently", () => {
    const rows = [
      tapeRow(0, 10_000, chainOf({ 10_000: [0, 0], 10_100: [0, 0] })),
      tapeRow(1, 10_000, chainOf({ 10_000: [700, 0], 10_100: [0, 300] })),
      tapeRow(2, 10_000, chainOf({ 10_000: [0, 800], 10_100: [900, 300] })),
    ];
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.sideExtremes.ce).toEqual({ frame: 2, strike: 10_100, value: 900 });
    expect(model.sideExtremes.pe).toEqual({ frame: 2, strike: 10_000, value: 800 });
  });
});

describe("buildDoiHeatmap — episodes", () => {
  function episodeRows(
    n: number,
    opt: {
      ce?: (i: number) => number;
      pe?: (i: number) => number;
      spot?: (i: number) => number;
      chain?: (i: number) => DoiTapeRow["chain"];
    } = {},
  ): DoiTapeRow[] {
    return Array.from({ length: n }, (_, i) => ({
      t: isoAt(i),
      spot: opt.spot?.(i) ?? 10_000,
      ce_oi: opt.ce?.(i) ?? 10_000_000,
      pe_oi: opt.pe?.(i) ?? 10_000_000,
      chain: opt.chain?.(i) ?? chainOf({ 10_000: [1_000, 1_000] }),
    }));
  }

  const CALL_DROP = (i: number) => (i < 5 ? 10_000_000 : 7_500_000);

  test("CALL_COVERING at exactly -20 after15 verdicts FELL (boundary is inclusive)", () => {
    const rows = episodeRows(21, {
      ce: CALL_DROP,
      spot: (i) => (i <= 5 ? 10_000 : i === 20 ? 9_980 : 10_000 - (i - 5) * 2),
    });
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.episodes).toHaveLength(1);
    const ep = model.episodes[0];
    expect(ep).toMatchObject({
      start: 0,
      end: 5,
      type: "CALL_COVERING",
      dce: -2_500_000,
      dpe: 0,
      spotDelta: 0,
      after5: -10,
      after15: -20,
      after30: -20,
      verdict: "FELL",
      clamped: true,
    });
    expect(ep.startT).toBe("09:15");
    expect(ep.endT).toBe("09:20");
  });

  test("PUT_COVERING at exactly +20 after15 verdicts RALLY", () => {
    const rows = episodeRows(21, {
      pe: (i) => (i < 5 ? 10_000_000 : 7_500_000),
      spot: (i) => (i <= 5 ? 10_000 : i === 20 ? 10_020 : 10_000 + (i - 5) * 2),
    });
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.episodes).toHaveLength(1);
    expect(model.episodes[0]).toMatchObject({ type: "PUT_COVERING", dpe: -2_500_000, verdict: "RALLY" });
  });

  test("after15 of +19 stays FLAT, and a long tape unclamps the episode", () => {
    const flat = buildDoiHeatmap(
      episodeRows(21, {
        ce: CALL_DROP,
        spot: (i) => (i === 20 ? 10_019 : 10_000),
      }),
      { widthPts: 500 },
    );
    expect(flat.episodes).toHaveLength(1);
    expect(flat.episodes[0].after15).toBe(19);
    expect(flat.episodes[0].verdict).toBe("FLAT");

    const long = buildDoiHeatmap(episodeRows(40, { ce: CALL_DROP }), { widthPts: 500 });
    expect(long.episodes).toHaveLength(1);
    expect(long.episodes[0].clamped).toBe(false);
  });

  test("greedy pick takes the largest |Δ| first and skips ends within 5 frames", () => {
    const ceM = [10, 10, 10, 10, 10, 8, 8, 8, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7];
    const rows = episodeRows(21, { ce: (i) => ceM[i] * 1_000_000 });
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.episodes).toHaveLength(1);
    expect(model.episodes[0]).toMatchObject({ end: 8, type: "CALL_COVERING", dce: -3_000_000 });
  });

  test("WRITING_SURGE needs the best combined +5M inside the first 15 frames", () => {
    const surge = buildDoiHeatmap(
      episodeRows(21, {
        ce: (i) => (i < 5 ? 0 : 3_000_000),
        pe: (i) => (i < 5 ? 0 : 3_000_000),
      }),
      { widthPts: 500 },
    );
    expect(surge.episodes).toHaveLength(1);
    expect(surge.episodes[0]).toMatchObject({ type: "WRITING_SURGE", end: 5, dce: 3_000_000, dpe: 3_000_000 });

    const under = buildDoiHeatmap(
      episodeRows(21, {
        ce: (i) => (i < 5 ? 0 : 2_000_000),
        pe: (i) => (i < 5 ? 0 : 2_000_000),
      }),
      { widthPts: 500 },
    );
    expect(under.episodes).toEqual([]);
  });

  test("topLabel lists the 3 strikes with the largest covering Δ over the window", () => {
    const rows = episodeRows(21, {
      ce: CALL_DROP,
      chain: (i) =>
        chainOf({
          9_900: [i < 5 ? 500_000 : 0, 1_000],
          10_000: [i < 5 ? 2_000_000 : 0, 1_000],
          10_100: [0, 1_000],
        }),
    });
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.episodes).toHaveLength(1);
    const ep = model.episodes[0];
    expect(ep.topStrikes[0]).toEqual({ strike: 10_000, dce: -2_000_000, dpe: 0 });
    expect(ep.topStrikes[1].strike).toBe(9_900);
    expect(ep.topLabel).toBe("10000 CE -2.00M · 9900 CE -0.50M · 10100 CE +0.00M");
  });
});

describe("buildDoiHeatmap — gaps, forward15, immutability", () => {
  test("consecutive rows >90s apart become labelled gaps; exactly 90s does not", () => {
    const rows = [0, 1, 2, 5].map((m) => tapeRow(m, 10_000, chainAt([10_000], 0, 0)));
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.gaps).toEqual([{ fromIdx: 2, toIdx: 3, label: "09:17–09:20" }]);

    const withSecs = [
      { t: "2026-10-14T09:15:00+05:30", spot: 10_000, chain: chainAt([10_000], 0, 0) },
      { t: "2026-10-14T09:16:30+05:30", spot: 10_000, chain: chainAt([10_000], 0, 0) },
      { t: "2026-10-14T09:18:01+05:30", spot: 10_000, chain: chainAt([10_000], 0, 0) },
    ];
    const m2 = buildDoiHeatmap(withSecs, { widthPts: 500 });
    expect(m2.gaps).toEqual([{ fromIdx: 1, toIdx: 2, label: "09:16–09:18" }]);
  });

  test("forward15 is spot+15 clamped to the last frame, minus spot", () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      tapeRow(i, 10_000 + i * 10, chainAt([10_000], 0, 0)),
    );
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(model.forward15[0]).toBe(90);
    expect(model.forward15[5]).toBe(40);
    expect(model.forward15[9]).toBe(0);
  });

  test("input rows are never mutated (deep-frozen, unsorted input stays unsorted)", () => {
    const rows = deepFreeze([
      tapeRow(2, 10_020, chainOf({ 10_000: [300, 100] })),
      tapeRow(0, 10_000, chainOf({ 10_000: [100, 100] })),
      tapeRow(1, 10_010, chainOf({ 10_000: [200, 100] })),
    ]);
    const before = JSON.stringify(rows);
    const model = buildDoiHeatmap(rows, { widthPts: 500 });
    expect(JSON.stringify(rows)).toBe(before);
    expect(rows.map((r) => r.t)).toEqual([isoAt(2), isoAt(0), isoAt(1)]);
    expect(model.frames.map((f) => f.t)).toEqual([isoAt(0), isoAt(1), isoAt(2)]);
    expect(model.cells.since.map((frame) => frame[0])).toEqual([0, 100, 200]);
  });
});

describe("ported helpers — empty kind, coverage, signature", () => {
  test("heatmapEmptyKind args form distinguishes no-data / market-closed / failed", () => {
    expect(heatmapEmptyKind({ hasTape: true, hasChain: false, marketOpen: true, minutes: 600 })).toBe("no-data");
    expect(heatmapEmptyKind({ hasTape: false, hasChain: false, marketOpen: false })).toBe("market-closed");
    expect(heatmapEmptyKind({ hasTape: false, hasChain: false, marketOpen: true, minutes: 600 })).toBe("failed");
    expect(heatmapEmptyKind({ hasTape: false, hasChain: false, marketOpen: true, minutes: 9 * 60 + 19 })).toBe(
      "market-closed",
    );
    expect(
      heatmapEmptyKind({ hasTape: true, hasChain: true, marketOpen: false, pastSession: true }),
    ).toBe("no-data");
  });

  test("heatmapEmptyKind rows form reads tape/chain and a startedAt session anchor", () => {
    const noChain = [tapeRow(0, 10_000, undefined)];
    expect(heatmapEmptyKind(noChain, { marketOpen: true, minutes: 600 })).toBe("no-data");
    expect(heatmapEmptyKind([], { marketOpen: true, minutes: 600 })).toBe("failed");
    expect(heatmapEmptyKind([], { marketOpen: false })).toBe("market-closed");
    const past = [{ t: "2026-10-13T09:15:00+05:30", spot: 10_000, chain: chainAt([10_000], 0, 0) }];
    expect(heatmapEmptyKind(past, "2026-10-14T09:15:00+05:30")).toBe("no-data");
  });

  test("model emptyKind follows the same rules (closed default, grace window, no-data)", () => {
    expect(buildDoiHeatmap([], { widthPts: 500 }).emptyKind).toBe("market-closed");
    expect(buildDoiHeatmap([], { widthPts: 500, marketOpen: true, minutes: 9 * 60 + 19 }).emptyKind).toBe(
      "market-closed",
    );
    expect(buildDoiHeatmap([], { widthPts: 500, marketOpen: true, minutes: 9 * 60 + 20 }).emptyKind).toBe(
      "failed",
    );
    const noChain = buildDoiHeatmap([tapeRow(0, 10_000, undefined)], {
      widthPts: 500,
      marketOpen: true,
      minutes: 600,
    });
    expect(noChain.emptyKind).toBe("no-data");
    expect(noChain.empty).toBe(true);
    expect(noChain.strikes).toEqual([]);
  });

  test("heatmapCoverage counts chain rows, union strikes and first/last labels", () => {
    const rows = [
      tapeRow(2, 10_000, chainAt([10_100, 10_200], 0, 0)),
      tapeRow(0, 10_000, chainAt([10_000, 10_100], 0, 0)),
      tapeRow(1, 10_000, undefined),
    ];
    expect(heatmapCoverage(rows)).toEqual({
      rows: 3,
      chainRows: 2,
      strikes: 3,
      first: "09:15",
      last: "09:17",
    });
  });

  test("tapeSignature is content-stable and changes with row count", () => {
    const a = [tapeRow(0, 10_000, chainAt([10_000], 0, 0))];
    const b = [tapeRow(0, 10_000, chainAt([10_000], 0, 0))];
    expect(tapeSignature(a)).toBe(tapeSignature(b));
    expect(tapeSignature([...a, tapeRow(1, 10_000, chainAt([10_000], 0, 0))])).not.toBe(tapeSignature(a));
    expect(tapeSignature([])).toBe("0");
  });

  test("empty input yields an empty but fully-shaped model", () => {
    const model = buildDoiHeatmap([], { widthPts: 500 });
    expect(model).toMatchObject({
      strikes: [],
      medianSpot: null,
      empty: true,
      rowMax: { d5: 0, since: 0 },
      percentiles: { d5: [0, 0, 0, 0, 0, 0], since: [0, 0, 0, 0, 0, 0] },
      extremes: {
        d5: { write: null, cover: null },
        since: { write: null, cover: null },
      },
      columnExtremes: { max: null, min: null },
      sideExtremes: { ce: null, pe: null },
      episodes: [],
      gaps: [],
      forward15: [],
    });
    expect(model.cells).toEqual({ d5: [], since: [] });
    expect(DOI_MODE_LABELS).toEqual({ d5: "Δ5f", since: "Since open" });
  });
});

describe("heatMode store state", () => {
  test("defaults to d5, setter persists under the new key, seeded key restores", () => {
    window.localStorage.clear();
    const build = () => {
      let state!: ReturnType<typeof createStoreState>;
      let dispose!: () => void;
      createRoot((d) => {
        dispose = d;
        state = createStoreState({});
      });
      return { state, dispose };
    };

    const first = build();
    expect(first.state.heatMode()).toBe("d5");
    first.state.setHeatMode("since");
    expect(first.state.heatMode()).toBe("since");
    expect(window.localStorage.getItem(HEAT_MODE_KEY)).toBe("since");
    first.dispose();

    const second = build();
    expect(second.state.heatMode()).toBe("since");
    second.dispose();

    window.localStorage.setItem(HEAT_MODE_KEY, "bogus");
    const third = build();
    expect(third.state.heatMode()).toBe("d5");
    third.dispose();
    window.localStorage.clear();
  });
});
