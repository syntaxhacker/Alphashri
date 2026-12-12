// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { computeMarketBreadth } from "./marketBreadth";
import {
  BREADTH_ADVANCER_DAY_MIN,
  BREADTH_DECLINER_DAY_MAX,
  breadthFilterStatValue,
  breadthTitleSentence,
  formatBreadthCluster,
  formatBreadthStatus,
  isBreadthFilterDisabled,
  nextBreadthDayBounds,
  type BreadthDayBounds,
  type BreadthFilterKind,
} from "./MarketBreadthStrip";
import { surfacedRows } from "./surfacedRows";

/**
 * Edge cases for clickable breadth at the pure/predicate level: null and
 * malformed aggregates, day-bound toggle races, cluster forms, and the
 * fail-closed `surfacedRows` breadth predicate. Rendered interactions live
 * in MarketBreadthStrip.test.tsx / MarketScreenerPanel.test.tsx.
 */
const AS_OF = "2026-11-22T09:41:00+05:30";

const ALL_KINDS: BreadthFilterKind[] = [
  "advancers",
  "decliners",
  "unchanged",
  "newHighs",
  "newLows",
  "upVolume",
  "downVolume",
  "medianSort",
];

const FULL = {
  total: 10,
  loadedRows: 12,
  etfsExcluded: 2,
  advances: 5,
  declines: 3,
  unchanged: 2,
  newHighs: 4,
  newLows: 1,
  avgChange: 0.25,
  medianChange: -0.5,
  upVolumeCount: 6,
  downVolumeCount: 2,
  coverages: {
    change: { covered: 10, total: 10 },
    high52: { covered: 10, total: 10 },
    low52: { covered: 10, total: 10 },
    volume: { covered: 10, total: 10 },
  },
};

const THIN = {
  total: 3,
  loadedRows: 4,
  etfsExcluded: 1,
  advances: null,
  declines: null,
  unchanged: null,
  newHighs: null,
  newLows: null,
  avgChange: null,
  medianChange: null,
  upVolumeCount: null,
  downVolumeCount: null,
  coverages: {
    change: { covered: 0, total: 3 },
    high52: { covered: 0, total: 3 },
    low52: { covered: 0, total: 3 },
    volume: { covered: 0, total: 3 },
  },
};

describe("breadth disabled state — null/malformed payloads", () => {
  test("empty breadth (absent/malformed payload) disables every kind", () => {
    for (const input of [undefined, null, "junk", 42, [], {}]) {
      const b = computeMarketBreadth(input);
      expect(b.loadedRows).toBe(0);
      for (const kind of ALL_KINDS) {
        expect(isBreadthFilterDisabled(b, kind), `${String(input)}:${kind}`).toBe(true);
      }
    }
  });

  test("a shipped count with zero loaded rows still disables (empty gate wins)", () => {
    const b = computeMarketBreadth({ advances: 5 });
    expect(b.advances).toBe(5);
    expect(b.loadedRows).toBe(0);
    expect(isBreadthFilterDisabled(b, "advancers")).toBe(true);
  });

  test("per-stat nulls disable only their own kind; a genuine zero stays enabled", () => {
    const b = computeMarketBreadth({
      ...FULL,
      advances: null,
      declines: 0,
      newHighs: "4",
      medianChange: Number.NaN,
    });
    expect(isBreadthFilterDisabled(b, "advancers")).toBe(true);
    expect(isBreadthFilterDisabled(b, "decliners")).toBe(false);
    expect(isBreadthFilterDisabled(b, "newHighs")).toBe(true);
    expect(isBreadthFilterDisabled(b, "medianSort")).toBe(true);
    expect(isBreadthFilterDisabled(b, "newLows")).toBe(false);
  });

  test("breadthFilterStatValue maps every kind to its stat", () => {
    const b = computeMarketBreadth(FULL);
    expect(breadthFilterStatValue(b, "advancers")).toBe(5);
    expect(breadthFilterStatValue(b, "decliners")).toBe(3);
    expect(breadthFilterStatValue(b, "unchanged")).toBe(2);
    expect(breadthFilterStatValue(b, "newHighs")).toBe(4);
    expect(breadthFilterStatValue(b, "newLows")).toBe(1);
    expect(breadthFilterStatValue(b, "upVolume")).toBe(6);
    expect(breadthFilterStatValue(b, "downVolume")).toBe(2);
    expect(breadthFilterStatValue(b, "medianSort")).toBe(-0.5);
    for (const kind of ALL_KINDS) {
      expect(isBreadthFilterDisabled(b, kind)).toBe(false);
    }
  });

  test("non-finite values disable defensively; active kinds stay enabled to toggle off", () => {
    const b = { ...computeMarketBreadth(FULL), advances: Number.POSITIVE_INFINITY };
    expect(isBreadthFilterDisabled(b, "advancers")).toBe(true);
    expect(isBreadthFilterDisabled(b, "advancers", true)).toBe(false);
    const thin = computeMarketBreadth(THIN);
    expect(isBreadthFilterDisabled(thin, "newHighs")).toBe(true);
    expect(isBreadthFilterDisabled(thin, "newHighs", true)).toBe(false);
    expect(isBreadthFilterDisabled(thin, "medianSort", true)).toBe(false);
  });
});

describe("nextBreadthDayBounds — toggle races", () => {
  const valid = (bounds: BreadthDayBounds) =>
    bounds.dayChangeMin === null ||
    bounds.dayChangeMax === null ||
    bounds.dayChangeMin <= bounds.dayChangeMax;

  test("Adv -> Dec -> Unch -> Adv replaces both bounds at every switch", () => {
    let bounds: BreadthDayBounds = { dayChangeMin: null, dayChangeMax: null };
    bounds = nextBreadthDayBounds(bounds, "advancers");
    expect(bounds).toEqual({ dayChangeMin: BREADTH_ADVANCER_DAY_MIN, dayChangeMax: null });
    expect(valid(bounds)).toBe(true);
    bounds = nextBreadthDayBounds(bounds, "decliners");
    expect(bounds).toEqual({ dayChangeMin: null, dayChangeMax: BREADTH_DECLINER_DAY_MAX });
    expect(valid(bounds)).toBe(true);
    bounds = nextBreadthDayBounds(bounds, "unchanged");
    expect(bounds).toEqual({ dayChangeMin: 0, dayChangeMax: 0 });
    expect(valid(bounds)).toBe(true);
    bounds = nextBreadthDayBounds(bounds, "advancers");
    expect(bounds).toEqual({ dayChangeMin: BREADTH_ADVANCER_DAY_MIN, dayChangeMax: null });
    expect(valid(bounds)).toBe(true);
  });

  test("re-clicking the active kind clears both bounds", () => {
    for (const kind of ["advancers", "decliners", "unchanged"] as const) {
      const on = nextBreadthDayBounds({ dayChangeMin: null, dayChangeMax: null }, kind);
      expect(nextBreadthDayBounds(on, kind)).toEqual({ dayChangeMin: null, dayChangeMax: null });
    }
  });

  test("switching from arbitrary rail bounds replaces cleanly (no min>max stuck)", () => {
    const stuck: BreadthDayBounds = { dayChangeMin: 5, dayChangeMax: -5 };
    expect(nextBreadthDayBounds(stuck, "advancers")).toEqual({
      dayChangeMin: BREADTH_ADVANCER_DAY_MIN,
      dayChangeMax: null,
    });
    expect(nextBreadthDayBounds(stuck, "decliners")).toEqual({
      dayChangeMin: null,
      dayChangeMax: BREADTH_DECLINER_DAY_MAX,
    });
    expect(nextBreadthDayBounds(stuck, "unchanged")).toEqual({ dayChangeMin: 0, dayChangeMax: 0 });
    // A near-advancer range the user widened by hand is not the toggle
    // pattern, so Adv activates (replacing the max) instead of clearing.
    expect(nextBreadthDayBounds({ dayChangeMin: 0.01, dayChangeMax: 2 }, "advancers")).toEqual({
      dayChangeMin: BREADTH_ADVANCER_DAY_MIN,
      dayChangeMax: null,
    });
  });
});

describe("cluster forms — thin/empty render dashes, unavailable segments stay minimal", () => {
  test("counts form is Adv/Dec only; compact has no Med; full carries Med", () => {
    const b = computeMarketBreadth(FULL);
    expect(formatBreadthCluster(b, AS_OF, "counts")).toBe("5▲ 3▼");
    expect(formatBreadthCluster(b, AS_OF, "counts")).not.toContain("NH");
    expect(formatBreadthCluster(b, AS_OF, "compact")).not.toContain("Med");
    expect(formatBreadthCluster(b, AS_OF, "full")).toContain("Med -0.50%");
  });

  test("thin and empty breadths render dashes in every form, explained in the title", () => {
    for (const payload of [THIN, undefined, null, {}]) {
      const b = computeMarketBreadth(payload);
      expect(formatBreadthCluster(b, AS_OF, "counts")).toBe("—▲ —▼");
      expect(formatBreadthCluster(b, AS_OF, "compact")).toContain("NH —");
      expect(formatBreadthCluster(b, AS_OF, "full")).toContain("NewH —");
      expect(formatBreadthStatus(b, AS_OF)).toContain("—▲ —▼");
    }
    expect(breadthTitleSentence(computeMarketBreadth(THIN), AS_OF)).toContain("Low field coverage");
    expect(breadthTitleSentence(computeMarketBreadth(THIN), AS_OF)).toContain("New highs —");
  });
});

describe("surfacedRows breadthKind — fail-closed on missing/malformed fields", () => {
  type LooseRow = { symbol: string; [key: string]: unknown };
  const syms = (rows: readonly LooseRow[]) => rows.map((r) => r.symbol);
  const apply = (rows: LooseRow[], kind: "newHighs" | "newLows" | "upVolume" | "downVolume") =>
    syms(surfacedRows(rows, { breadthKind: kind }));

  test("newHighs: missing 52W fields fail closed; session high and string/NaN inputs never count", () => {
    const rows: LooseRow[] = [
      { symbol: "SESSIONONLY", high: 999, close: 100 },
      { symbol: "NOHIGH52", close: 200, low52w: 60 },
      { symbol: "NOCLOSE", high52w: 120, low52w: 60 },
      { symbol: "ZERO52", close: 100, high52w: 0, low52w: null },
      { symbol: "NANPCT", close: null, high52w: null, low52w: null, to52wHighPct: Number.NaN },
      { symbol: "NEGPCT", close: null, high52w: null, low52w: null, to52wHighPct: -0.01 },
      { symbol: "STRINGCLOSE", close: "120", high52w: 120, low52w: 60 },
      { symbol: "AT52", close: 120, high52w: 120, low52w: 60 },
      // The server-derived pct path counts even with no 52W levels shipped.
      { symbol: "PCTONLY", close: null, high52w: null, low52w: null, to52wHighPct: 0 },
    ];
    expect(apply(rows, "newHighs")).toEqual(["AT52", "PCTONLY"]);
  });

  test("newLows: mirrored fail-closed, from52wLowPct path counts with null levels", () => {
    const rows: LooseRow[] = [
      { symbol: "SESSIONLOWONLY", low: 1, close: 100 },
      { symbol: "NOLOW52", close: 1, high52w: 120 },
      { symbol: "ZEROLOW", close: 0, low52w: 0, high52w: 120 },
      { symbol: "POSPCT", close: null, high52w: null, low52w: null, from52wLowPct: 0.01 },
      { symbol: "ATLOW", close: 60, high52w: 120, low52w: 60 },
      { symbol: "PCTLOWONLY", close: null, high52w: null, low52w: null, from52wLowPct: 0 },
    ];
    expect(apply(rows, "newLows")).toEqual(["ATLOW", "PCTLOWONLY"]);
  });

  test("up/downVolume: missing volume, avgVolume or change (incl. NaN/Infinity) fail closed", () => {
    const rows: LooseRow[] = [
      { symbol: "UPOK", change: 1, volume: 1000, avgVolume: 1000 },
      { symbol: "UPNOVOL", change: 1, volume: null, avgVolume: 1000 },
      { symbol: "UPNOAVG", change: 1, volume: 1000, avgVolume: null },
      { symbol: "UPNOCHANGE", change: null, volume: 5000, avgVolume: 1000 },
      { symbol: "UPNANVOL", change: 1, volume: Number.NaN, avgVolume: 1000 },
      { symbol: "UPINFAVG", change: 1, volume: 1000, avgVolume: Number.POSITIVE_INFINITY },
      { symbol: "UPNANCHANGE", change: Number.NaN, volume: 5000, avgVolume: 1000 },
      { symbol: "FLATVOL", change: 0, volume: 5000, avgVolume: 1000 },
      { symbol: "DOWNOK", change: -1, volume: 2000, avgVolume: 1000 },
      { symbol: "DOWNNOCHANGE", change: null, volume: 5000, avgVolume: 1000 },
    ];
    expect(apply(rows, "upVolume")).toEqual(["UPOK"]);
    expect(apply(rows, "downVolume")).toEqual(["DOWNOK"]);
  });

  test("NewH -> NewL switch replaces the predicate (single kind, disjoint sets here)", () => {
    const rows: LooseRow[] = [
      { symbol: "ATHIGH", close: 120, high52w: 120, low52w: 60 },
      { symbol: "ATLOW", close: 60, high52w: 120, low52w: 60 },
      { symbol: "MID", close: 90, high52w: 120, low52w: 60 },
    ];
    expect(apply(rows, "newHighs")).toEqual(["ATHIGH"]);
    expect(apply(rows, "newLows")).toEqual(["ATLOW"]);
  });

  test("Adv day bound AND NewH predicate: only rows satisfying both survive", () => {
    // The panel composes the backend day bound (change >= 0.01) with the
    // surfacedRows breadth predicate; this pins that composition.
    const rows: LooseRow[] = [
      { symbol: "BOTH", change: 2, close: 130, high52w: 120, low52w: 60 },
      { symbol: "ADVONLY", change: 3, close: 100, high52w: 120, low52w: 60 },
      { symbol: "HIGHDECLINER", change: -2, close: 130, high52w: 120, low52w: 60 },
      { symbol: "NEITHER", change: -1, close: 90, high52w: 120, low52w: 60 },
    ];
    const advancers = rows.filter(
      (r) => typeof r.change === "number" && r.change >= BREADTH_ADVANCER_DAY_MIN,
    );
    expect(syms(surfacedRows(advancers, { breadthKind: "newHighs" }))).toEqual(["BOTH"]);
  });
});
