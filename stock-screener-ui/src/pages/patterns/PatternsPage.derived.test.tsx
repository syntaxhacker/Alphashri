// @vitest-environment happy-dom
// Harness first: its mock registrations must run before any page imports.
import { SUMMARY, makeHit, makeProps, resetPureHarness, testHooks } from "./PatternsPage.mainHarness";
import type { PatternMatrixHitDTO, PatternMatrixResponse, PatternMatrixRow } from "@/types/chartPatterns";
import {
  buildMatrixRows,
  mergePresetOntoFilters,
  sameFilters,
  sameSequenceFilterArgs,
  sequenceFilterArgs,
  sequenceHits,
  stepIndex,
  summarizeDisplay,
  summarizeMatrixAllDisplay,
  usedMatrixTimeframes,
} from "./patternsDerived";

const { beforeEach, describe, expect, test } = testHooks;

describe("patternsDerived", () => {
  beforeEach(resetPureHarness);
  const baseFilters = makeProps().filters;

  const matrixRow = (symbol: string, best: PatternMatrixHitDTO | null): PatternMatrixRow => ({
    symbol,
    name: null,
    ltp: null,
    day_change_pct: null,
    timeframes: {
      "1D": {
        direction: "bullish",
        status: "confirmed",
        count: best ? 1 : 0,
        confidence: best?.confidence ?? null,
        patterns: best ? [best.pattern_id] : [],
        best_id: best?.id ?? null,
      },
    },
    hits: [],
    best,
    hit_count: 0,
  });

  test("sequence slice maps filter defaults and ignores unrelated filters", () => {
    expect(sequenceFilterArgs(baseFilters)).toEqual({
      enabled: false,
      patternIds: [],
      maxGapDays: 20,
      maxBarsAgo: null,
      stepStatuses: [],
    });
    expect(sequenceFilterArgs({ ...baseFilters, sequence: true, pattern_id: ["only_one"] }).enabled).toBe(false);

    const f = {
      ...baseFilters,
      sequence: true,
      pattern_id: ["falling_wedge", "rising_wedge"],
      sequence_gap_days: 5,
      sequence_max_bars: 3,
      sequence_step_status: ["confirmed", "forming"],
    };
    const a = sequenceFilterArgs(f);
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({ ...f, q: "hello", sort: "confidence" }))).toBe(true);
    // Statuses are consumed through a Set; step order is positional.
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({
      ...f,
      sequence_step_status: ["forming", "confirmed"],
    }))).toBe(true);
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({
      ...f,
      sequence_step_status: ["confirmed", "confirmed"],
    }))).toBe(false);
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({
      ...f,
      pattern_id: ["rising_wedge", "falling_wedge"],
    }))).toBe(false);
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({ ...f, sequence: false }))).toBe(false);
    expect(sameSequenceFilterArgs(a, sequenceFilterArgs({ ...f, sequence_gap_days: 6 }))).toBe(false);
  });

  test("sequenceHits keeps only hits forming the configured sequence", () => {
    const first = makeHit({
      id: 1, symbol: "AAA", pattern_id: "falling_wedge",
      start_date: "2026-08-01", end_date: "2026-08-10",
    });
    const second = makeHit({
      id: 2, symbol: "AAA", pattern_id: "rising_wedge",
      start_date: "2026-08-15", end_date: "2026-08-20",
    });
    const noise = makeHit({
      id: 3, symbol: "BBB", pattern_id: "falling_wedge",
      start_date: "2026-08-01", end_date: "2026-08-10",
    });
    const args = sequenceFilterArgs({
      ...baseFilters,
      sequence: true,
      pattern_id: ["falling_wedge", "rising_wedge"],
    });
    const hits = [first, noise, second];
    expect(sequenceHits(hits, args).map((h) => h.id)).toEqual([1, 2]);
    expect(sequenceHits(hits, { ...args, enabled: false })).toBe(hits);
    expect(sequenceHits(hits, { ...args, maxGapDays: 2 })).toEqual([]);
  });

  test("buildMatrixRows narrows rows, merges quotes and selects recent hits", () => {
    const first = makeHit({ id: 1, symbol: "AAA", end_price: 110, day_change_pct: 2.5 });
    const second = makeHit({
      id: 2, symbol: "AAA", end_price: 120, day_change_pct: null, end_date: "2026-09-27",
    });
    const other = makeHit({ id: 3, symbol: "BBB" });
    const rows = [matrixRow("AAA", first), matrixRow("BBB", other), matrixRow("CCC", null)];

    const out = buildMatrixRows(rows, [first, second, other], 1);
    expect(out.map((r) => r.symbol)).toEqual(["AAA", "BBB"]);
    expect(out[0].ltp).toBe(110);
    expect(out[0].day_change_pct).toBe(2.5);
    expect(out[0].hit_count).toBe(2);
    expect(out[0].hits.map((h) => h.id)).toEqual([2]);
    expect(buildMatrixRows(rows, [], 1)).toEqual([]);
  });

  test("buildMatrixRows never fabricates a day change from the pattern-window move", () => {
    const active = makeHit({
      id: 1, symbol: "AAA", start_price: 100, end_price: 110, day_change_pct: null,
    });
    const out = buildMatrixRows([matrixRow("AAA", active)], [active], 1);
    expect(out[0].ltp).toBe(110);
    expect(out[0].day_change_pct).toBeNull();
  });

  const CANDLES = [
    { t: "2026-09-25", o: 100, h: 105, l: 99, c: 102, v: 1000 },
    { t: "2026-09-26", o: 102, h: 106, l: 101, c: 104, v: 1200 },
  ];

  test("buildMatrixRows returns the enriched hit as best when identity matches by id", () => {
    const slimBest = makeHit({ id: 7, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge" });
    const enriched = { ...slimBest, candles: CANDLES };

    const out = buildMatrixRows([matrixRow("AAA", slimBest)], [enriched], 1);

    expect(out[0].best).toBe(enriched);
    expect(out[0].best?.candles).toHaveLength(2);
    // Quote/ordering inputs stay sourced from the slim row, not the enriched one.
    expect(out[0].hits).toEqual([enriched]);
  });

  test("buildMatrixRows falls back to the slim best when no enriched identity matches", () => {
    const slimBest = makeHit({ id: 7, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge" });
    const otherPattern = makeHit({
      id: 8, symbol: "AAA", timeframe: "1D", pattern_id: "rising_wedge", candles: CANDLES,
    });

    const out = buildMatrixRows([matrixRow("AAA", slimBest)], [otherPattern], 1);

    expect(out[0].best).toBe(slimBest);
    expect(out[0].best?.candles).toBeUndefined();
  });

  test("buildMatrixRows matches symbol/pattern/timeframe when ids are absent", () => {
    const slimBest = makeHit({
      id: null, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge",
    });
    const enriched = { ...slimBest, candles: CANDLES };

    const out = buildMatrixRows([matrixRow("AAA", slimBest)], [enriched], 1);

    expect(out[0].best).toBe(enriched);
    expect(out[0].best?.candles).toHaveLength(2);
  });

  test("buildMatrixRows does not swap across ids when both hits carry one", () => {
    const slimBest = makeHit({ id: 7, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge" });
    const differentId = makeHit({
      id: 8, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge", candles: CANDLES,
    });

    const out = buildMatrixRows([matrixRow("AAA", slimBest)], [differentId], 1);

    expect(out[0].best).toBe(slimBest);
    expect(out[0].best?.candles).toBeUndefined();
  });

  test("buildMatrixRows merges secondary-TF slim hits so the backend best is visible (multi-TF)", () => {
    const feedHit = makeHit({
      id: 1206, symbol: "TECHM", timeframe: "1D", pattern_id: "falling_wedge",
      pattern_name: "Falling Wedge", confidence: 70, bars_ago: 1, candles: CANDLES,
    });
    const slimDaily = makeHit({
      id: 1206, symbol: "TECHM", timeframe: "1D", pattern_id: "falling_wedge",
      pattern_name: "Falling Wedge", confidence: 70, bars_ago: 1,
    });
    const slim15m = makeHit({
      id: 1299, symbol: "TECHM", timeframe: "15m", pattern_id: "consolidation",
      pattern_name: "Consolidation", family: "continuation", confidence: 90, bars_ago: 0,
    });
    const row: PatternMatrixRow = {
      ...matrixRow("TECHM", slim15m),
      hits: [slimDaily, slim15m],
      best: slim15m,
      timeframes: {
        "1D": {
          direction: "bullish", status: "confirmed", count: 1, confidence: 70,
          patterns: ["Falling Wedge"], best_id: 1206,
        },
        "15m": {
          direction: "bullish", status: "confirmed", count: 1, confidence: 90,
          patterns: ["Consolidation"], best_id: 1299,
        },
      },
    };

    const out = buildMatrixRows([row], [feedHit], 1, ["1D", "15m"]);

    expect(out).toHaveLength(1);
    // Backend best (15m) is the row best and is present in the visible hits.
    expect(out[0].best).toBe(slim15m);
    expect(out[0].best?.id).toBe(1299);
    expect(out[0].hits.find((hit) => hit.timeframe === "15m")?.id).toBe(1299);
    // The primary-TF hit stays the enriched feed object, not its slim twin.
    expect(out[0].hits.find((hit) => hit.id === 1206)).toBe(feedHit);
    expect(out[0].hits.find((hit) => hit.id === 1206)?.candles).toHaveLength(2);
    expect(out[0].hit_count).toBe(2);
    // Stepper: the dock sequence is built from row bests, so the backend best
    // the row click opens must be findable in it (never activeIndex -1).
    const sequence = out.flatMap((r) => (r.best ? [r.best] : []));
    const clickedIndex = sequence.findIndex((hit) => hit.id === out[0].best?.id);
    expect(clickedIndex).toBe(0);
    expect(stepIndex(sequence.length, clickedIndex, 1)).toBe(0);
  });

  test("buildMatrixRows leaves single-TF rows unchanged when payload hits are all in the feed TF", () => {
    const enriched = makeHit({
      id: 7, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge", candles: CANDLES,
    });
    const slim = makeHit({ id: 7, symbol: "AAA", timeframe: "1D", pattern_id: "falling_wedge" });
    const row: PatternMatrixRow = { ...matrixRow("AAA", slim), hits: [slim], best: slim };

    const out = buildMatrixRows([row], [enriched], 1, ["1D"]);

    expect(out[0].hits).toEqual([enriched]);
    expect(out[0].hit_count).toBe(1);
    expect(out[0].best).toBe(enriched);
  });

  test("summarizeDisplay recounts from the loaded items, paginated or not", () => {
    const latest = [
      makeHit({ id: 1 }),
      makeHit({
        id: 2, pattern_id: "rising_wedge", family: "continuation",
        direction: "bearish", status: "forming",
      }),
    ];
    expect(summarizeDisplay(null, latest, 2, 2)).toBeNull();

    // Fully loaded: the recount matches the server summary's exact totals
    // (here the two displayed hits stand in for the whole filtered set).
    const out = summarizeDisplay(SUMMARY, latest, 2, 2)!;
    expect(out.patterns).toBe(2);
    expect(out.in_view).toBe(2);
    expect(out.confirmed).toBe(1);
    expect(out.bullish).toBe(1);
    expect(out.bearish).toBe(1);
    expect(out.pattern_counts).toEqual({ falling_wedge: 1, rising_wedge: 1 });
    expect(out.family_counts).toEqual({ reversal: 1, continuation: 1 });
    expect(out.scanned).toBe(SUMMARY.scanned);

    // Paginated (resultCount < total): never present the server totals as
    // in-view counts — Patterns/In view are the loaded count and Confirmed
    // recounts raw `confirmed` status in the loaded items only.
    const paginated = summarizeDisplay(SUMMARY, latest, 1, 971)!;
    expect(paginated).not.toBe(SUMMARY);
    expect(paginated.patterns).toBe(2);
    expect(paginated.in_view).toBe(2);
    expect(paginated.confirmed).toBe(1);
    expect(paginated.bullish).toBe(1);
    expect(paginated.bearish).toBe(1);
    expect(paginated.pattern_counts).toEqual({ falling_wedge: 1, rising_wedge: 1 });
    expect(paginated.family_counts).toEqual({ reversal: 1, continuation: 1 });
    // Scan-level facts still come from the server summary.
    expect(paginated.scanned).toBe(SUMMARY.scanned);
    expect(paginated.data_through).toBe(SUMMARY.data_through);
  });

  test("summarizeDisplay paginated confirmed is the raw-status recount of loaded items", () => {
    const loaded = [
      makeHit({ id: 1, status: "confirmed", direction: "bullish" }),
      makeHit({ id: 2, status: "failed", direction: "bullish" }),
      makeHit({ id: 3, status: "marginal", direction: "bearish" }),
      makeHit({
        id: 4, status: "forming", direction: "bearish",
        pattern_id: "rising_wedge", family: "continuation",
      }),
    ];
    const out = summarizeDisplay(SUMMARY, loaded, 4, 971)!;
    expect(out.patterns).toBe(4);
    expect(out.in_view).toBe(4);
    expect(out.confirmed).toBe(1);
    expect(out.bullish).toBe(2);
    expect(out.bearish).toBe(2);
    expect(out.pattern_counts).toEqual({ falling_wedge: 3, rising_wedge: 1 });
    expect(out.family_counts).toEqual({ reversal: 3, continuation: 1 });
  });

  test("summarizeMatrixAllDisplay derives patterns/in_view/confirmed from deduped section hits", () => {
    const confirmed5m = makeHit({ id: 11, symbol: "AAA", timeframe: "5m", status: "confirmed" });
    const confirmed1d = makeHit({ id: 12, symbol: "AAA", timeframe: "1D", status: "confirmed" });
    const forming15m = makeHit({
      id: 13, symbol: "BBB", timeframe: "15m", status: "forming",
      pattern_id: "rising_wedge", family: "continuation", direction: "bearish",
    });
    // Same logical hit repeated in a second section (id identity): counted once.
    const sections = [
      { rows: [{ hits: [confirmed5m] }] },
      { rows: [{ hits: [confirmed1d, confirmed5m] }] },
      { rows: [{ hits: [forming15m] }] },
    ];
    const out = summarizeMatrixAllDisplay(SUMMARY, sections)!;
    // Header counts are union-SYMBOL counts in All mode: AAA appears on two
    // TFs but is one symbol, so Patterns/In view reconcile with the
    // TF-columns union rows (3 deduped hits, 2 symbols). Confirmed counts
    // symbols with any raw-confirmed hit (AAA), never display_status.
    // pattern_counts/family_counts stay hit-level (filter-rail contract).
    expect(out.patterns).toBe(2);
    expect(out.in_view).toBe(2);
    expect(out.confirmed).toBe(1);
    expect(out.bullish).toBe(1);
    expect(out.bearish).toBe(1);
    expect(out.pattern_counts).toEqual({ falling_wedge: 2, rising_wedge: 1 });
    expect(out.family_counts).toEqual({ reversal: 2, continuation: 1 });
    // Scan-level facts still come from the base summary.
    expect(out.scanned).toBe(SUMMARY.scanned);
    expect(out.data_through).toBe(SUMMARY.data_through);

    // Absent summary: counts still derive, data_through falls back to the
    // caller-supplied section stamp.
    const absent = summarizeMatrixAllDisplay(null, sections, "2026-09-30")!;
    expect(absent.patterns).toBe(2);
    expect(absent.confirmed).toBe(1);
    expect(absent.data_through).toBe("2026-09-30");

    // No visible hits: null, so callers keep the existing summary/zeroes.
    expect(summarizeMatrixAllDisplay(SUMMARY, [{ rows: [{ hits: [] }] }])).toBeNull();
    expect(summarizeMatrixAllDisplay(null, [])).toBeNull();
  });

  test("summarizeMatrixAllDisplay bull/bear follows each symbol's visible backend best, else confidence rank", () => {
    const aaaBull = makeHit({
      id: 31, symbol: "AAA", timeframe: "5m", direction: "bullish",
      status: "forming", confidence: 90, bars_ago: 1,
    });
    const aaaBear = makeHit({
      id: 32, symbol: "AAA", timeframe: "1D", direction: "bearish",
      status: "confirmed", confidence: 10, bars_ago: 1,
      pattern_id: "rising_wedge", family: "continuation",
    });
    const bbbBear = makeHit({
      id: 33, symbol: "BBB", timeframe: "15m", direction: "bearish",
      status: "forming", confidence: 30, bars_ago: 5,
    });
    const bbbBull = makeHit({
      id: 34, symbol: "BBB", timeframe: "15m", direction: "bullish",
      status: "confirmed", confidence: 80, bars_ago: 2,
    });
    const cccNeutral = makeHit({
      id: 35, symbol: "CCC", timeframe: "1D", direction: "neutral",
      status: "forming", confidence: 50, bars_ago: 1,
    });
    const sections = [
      // AAA's backend best is the bearish 1D hit even though the bullish 5m
      // hit outranks it: the section row's `best` wins when visible.
      { rows: [{ symbol: "AAA", hits: [aaaBull], best: aaaBear }] },
      { rows: [{ symbol: "AAA", hits: [aaaBear], best: aaaBear }] },
      // No backend best for BBB: fall back to the backend rank (confidence
      // desc, then bars_ago asc) over BBB's visible hits -> bullish.
      { rows: [{ symbol: "BBB", hits: [bbbBear, bbbBull] }] },
      { rows: [{ symbol: "CCC", hits: [cccNeutral] }] },
    ];
    const out = summarizeMatrixAllDisplay(SUMMARY, sections)!;
    expect(out.patterns).toBe(3);
    expect(out.in_view).toBe(3);
    // AAA (any confirmed) + BBB (bullish hit confirmed); CCC forming only.
    expect(out.confirmed).toBe(2);
    // AAA bearish (backend best), BBB bullish (rank fallback), CCC neutral
    // counts for neither side.
    expect(out.bullish).toBe(1);
    expect(out.bearish).toBe(1);
  });

  test("summarizeMatrixAllDisplay ignores a backend best that is not a visible hit", () => {
    const visible = makeHit({
      id: 41, symbol: "DDD", timeframe: "1D", direction: "bullish",
      status: "forming", confidence: 10, bars_ago: 3,
    });
    const hiddenBest = makeHit({
      id: 99, symbol: "DDD", timeframe: "1D", direction: "bearish",
      status: "confirmed", confidence: 99, bars_ago: 0,
    });
    const out = summarizeMatrixAllDisplay(SUMMARY, [
      { rows: [{ symbol: "DDD", hits: [visible], best: hiddenBest }] },
    ])!;
    expect(out.patterns).toBe(1);
    expect(out.bullish).toBe(1);
    expect(out.bearish).toBe(0);
    // The hidden best's confirmed status must not leak in either.
    expect(out.confirmed).toBe(0);
  });

  test("summarizeMatrixAllDisplay confirmed recounts raw status, not display_status", () => {
    const armedBase = makeHit({
      id: 21, symbol: "CCC", timeframe: "1D", status: "forming",
      pattern_id: "consolidation", direction: "bullish",
    });
    (armedBase as unknown as Record<string, unknown>).display_status = "armed";
    const out = summarizeMatrixAllDisplay(SUMMARY, [{ rows: [{ hits: [armedBase] }] }])!;
    expect(out.patterns).toBe(1);
    expect(out.confirmed).toBe(0);
  });

  test("usedMatrixTimeframes keeps only timeframes present in matrix rows", () => {
    const cell = matrixRow("AAA", makeHit()).timeframes["1D"];
    const data: PatternMatrixResponse = {
      universe: "nifty500",
      timeframes: ["1m", "1D", "1W"],
      data_through: null,
      rows: [
        { ...matrixRow("AAA", null), timeframes: { "1D": cell } },
        { ...matrixRow("BBB", null), timeframes: { "1W": cell } },
      ],
    };
    expect(usedMatrixTimeframes(data)).toEqual(["1D", "1W"]);
    expect(usedMatrixTimeframes(null)).toEqual([]);
  });

  test("stepIndex wraps in both directions and guards an empty sequence", () => {
    expect(stepIndex(0, -1, 1)).toBe(-1);
    expect(stepIndex(3, -1, 1)).toBe(0);
    expect(stepIndex(3, -1, -1)).toBe(2);
    expect(stepIndex(3, 0, 1)).toBe(1);
    expect(stepIndex(3, 0, -1)).toBe(2);
    expect(stepIndex(3, 2, 1)).toBe(0);
  });

  test("mergePresetOntoFilters resets unspecified keys but preserves q and symbol scope", () => {
    const prev = {
      ...baseFilters,
      q: "bank",
      symbols: ["SBIN"],
      symbol: "SBIN",
      family: ["reversal"],
      sort: "newest" as const,
    };
    const merged = mergePresetOntoFilters(prev, { direction: ["bullish"] });
    expect(merged.direction).toEqual(["bullish"]);
    expect(merged.q).toBe("bank");
    expect(merged.symbols).toEqual(["SBIN"]);
    expect(merged.symbol).toBe("SBIN");
    // Unspecified rail keys reset to defaults (complete preset state).
    expect(merged.family).toEqual([]);
    expect(merged.sort).toBe("confidence");
  });

  test("mergePresetOntoFilters lets an explicit preset q win (including empty)", () => {
    const prev = { ...baseFilters, q: "bank" };
    expect(mergePresetOntoFilters(prev, { q: "infy" }).q).toBe("infy");
    expect(mergePresetOntoFilters(prev, { q: "" }).q).toBe("");
  });

  test("sameFilters compares arrays without order sensitivity", () => {
    const a = { ...baseFilters, status: ["confirmed", "forming"] };
    const b = { ...baseFilters, status: ["forming", "confirmed"] };
    expect(sameFilters(a, b)).toBe(true);
    expect(sameFilters(a, { ...a, q: "x" })).toBe(false);
  });
});
