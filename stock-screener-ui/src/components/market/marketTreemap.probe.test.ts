import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Probe: how many treemap cells the flat-label gate rebuilds across a batch of
 * snapshot ticks, and how many transient policy objects it allocates per cell.
 * The "before" implementation is the pre-fix mapping kept verbatim; the mock
 * only counts calls and delegates, so both paths emit byte-identical options.
 */
const policyCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("./marketTreemap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./marketTreemap")>();
  return {
    ...actual,
    labelPolicy: (...args: Parameters<typeof actual.labelPolicy>) => {
      policyCalls.count++;
      return actual.labelPolicy(...args);
    },
  };
});

import {
  estimatedTileHeightPx,
  FLAT_DENSE_TILE_THRESHOLD,
  FLAT_LABEL_ASPECT_SAFETY,
  FLAT_LABEL_MIN_HEIGHT_PX,
  FLAT_LABEL_MIN_WIDTH_PX,
  isNarrowTreemap,
  labelPolicy,
  MAX_FLAT_LABELS,
  stockTileLabelVisible,
  suppressTinyFlatLabels,
} from "./marketTreemap";

interface ProbeTile {
  value: number;
  name: string;
  symbol: string;
  change: number;
  metricValue: string;
  label?: Record<string, unknown>;
}

type Kind = "none" | "full" | "ticker";

// The pre-fix mapping, kept verbatim as the "before" reference.
function legacySuppressTinyFlatLabels(
  tiles: ProbeTile[],
  widthPx?: number,
  heightPx?: number,
): ProbeTile[] {
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0);
  const sides = tiles.map((tile) => estimatedTileHeightPx(tile.value, total, widthPx, heightPx));
  const dense = tiles.length > FLAT_DENSE_TILE_THRESHOLD;
  const modern = dense && !isNarrowTreemap(widthPx);
  const aspectRoot = Math.sqrt(FLAT_LABEL_ASPECT_SAFETY);
  const kinds: Kind[] = sides.map((side, index) => {
    if (!dense) {
      return stockTileLabelVisible(tiles[index]!.value, total, widthPx, heightPx) ? "full" : "none";
    }
    if (!modern) {
      const tile = tiles[index]!;
      const raw = typeof tile.symbol === "string" ? tile.symbol : tile.name;
      const symbol = typeof raw === "string" ? raw.trim() : "";
      const show =
        symbol.length > 0 &&
        Number.isFinite(side) &&
        side >= FLAT_LABEL_MIN_WIDTH_PX * FLAT_LABEL_ASPECT_SAFETY &&
        side >= FLAT_LABEL_MIN_HEIGHT_PX * FLAT_LABEL_ASPECT_SAFETY;
      return show ? "full" : "none";
    }
    const policy = labelPolicy(tiles[index]!, {
      width: side * aspectRoot,
      height: side / aspectRoot,
    });
    return policy.lines === 2 ? "full" : policy.lines === 1 ? "ticker" : "none";
  });

  // Literal mirror of the module-private LEGACY_MAX_FLAT_LABELS (24).
  const cap = modern ? MAX_FLAT_LABELS : 24;
  const keep = new Set<number>();
  sides
    .map((side, index) => ({ side, index, kind: kinds[index]! }))
    .filter(({ kind }) => kind !== "none")
    .sort(
      (a, b) =>
        (b.kind === "full" ? 1 : 0) - (a.kind === "full" ? 1 : 0) ||
        b.side - a.side ||
        a.index - b.index,
    )
    .slice(0, cap)
    .forEach(({ index }) => keep.add(index));
  const desiredKind = (index: number): Kind => (keep.has(index) ? kinds[index]! : "none");

  let needsChange = false;
  for (let index = 0; index < tiles.length; index++) {
    const label = tiles[index]!.label ?? {};
    const currentKind: Kind | "undecorated" =
      label.show === true
        ? "formatter" in label
          ? "ticker"
          : "full"
        : label.show === false
          ? "none"
          : "undecorated";
    if (currentKind !== desiredKind(index)) {
      needsChange = true;
      break;
    }
  }
  if (!needsChange) return tiles;

  return tiles.map((tile, index) => {
    const kind = desiredKind(index);
    const { formatter: _previous, ...label } = tile.label ?? {};
    if (kind === "ticker") {
      return {
        ...tile,
        label: {
          ...label,
          show: true,
          formatter: (params: { name?: unknown }) =>
            String(params?.name ?? tile.name ?? tile.symbol ?? ""),
        },
      };
    }
    return { ...tile, label: { ...label, show: kind === "full" } };
  });
}

const tile = (symbol: string, value: number): ProbeTile => ({
  value,
  name: symbol,
  symbol,
  change: 0,
  metricValue: "+0.0%",
  label: { color: "#ffffff" },
});

/** Large-universe snapshot: one dominant tile, the rest unit-weight. */
const universe = (count: number) =>
  Array.from({ length: count }, (_, index) => tile(`T${String(index).padStart(4, "0")}`, 1));

/** The dominant tile flips between full-label and no-label every tick. */
const withDominant = (tiles: ProbeTile[], value: number): ProbeTile[] =>
  tiles.map((entry, index) => (index === 0 ? { ...entry, value } : entry));

const json = (tiles: ProbeTile[]) =>
  JSON.stringify(tiles, (_key, value) => (typeof value === "function" ? "[fn]" : value));

const freshCells = (before: ProbeTile[], after: ProbeTile[]) =>
  after.reduce((count, entry, index) => count + (entry !== before[index] ? 1 : 0), 0);

beforeEach(() => {
  policyCalls.count = 0;
});

describe("market heatmap label gate — tick-batch probe", () => {
  test("3,600-tile universe: only moved cells are rebuilt across five ticks", () => {
    const COUNT = 3_600;
    const TICKS = 5;
    // Warm-up tick decorates the map, as the first poll does in production.
    let legacyInput = legacySuppressTinyFlatLabels(universe(COUNT), 1200, 700);
    let newInput = suppressTinyFlatLabels(universe(COUNT), 1200, 700);
    expect(json(newInput)).toBe(json(legacyInput));

    let legacyRebuilt = 0;
    let newRebuilt = 0;
    for (let tick = 0; tick < TICKS; tick++) {
      const dominant = tick % 2 === 0 ? 500 : 1;
      const legacyNext = withDominant(legacyInput, dominant);
      const newNext = withDominant(newInput, dominant);

      const legacyOut = legacySuppressTinyFlatLabels(legacyNext, 1200, 700);
      const newOut = suppressTinyFlatLabels(newNext, 1200, 700);

      // Every tick's painted label state must match the old mapping exactly.
      expect(json(newOut), `tick ${tick}`).toBe(json(legacyOut));
      legacyRebuilt += freshCells(legacyNext, legacyOut);
      newRebuilt += freshCells(newNext, newOut);
      legacyInput = legacyOut;
      newInput = newOut;
    }

    // Before: every tick reallocated the whole universe (5 × 3,600).
    expect(legacyRebuilt).toBe(COUNT * TICKS);
    // After: one cell moved per tick.
    expect(newRebuilt).toBe(TICKS);
  });

  test("a fresh snapshot allocates no per-cell policy objects", () => {
    const tiles = universe(3_600);
    policyCalls.count = 0;
    legacySuppressTinyFlatLabels(tiles, 1200, 700);
    const before = policyCalls.count;
    policyCalls.count = 0;
    suppressTinyFlatLabels(tiles, 1200, 700);
    const after = policyCalls.count;

    // Before: one {show, lines, symbol, change} object per cell per tick.
    expect(before).toBe(3_600);
    // After: the line count is computed without building the policy object.
    expect(after).toBe(0);
  });
});
