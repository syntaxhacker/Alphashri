// @vitest-environment happy-dom
/**
 * Selectivity probe: how many consumer callbacks / panel projections re-run per
 * snapshot tick, before and after field-scoped publication.
 *
 * Every count is a subscriber run, never wall time. A "panel" is the shape the
 * dock panels actually use: a memo chain over `rows()` whose result feeds a
 * JSX/effect render.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createEffect, createMemo } from "solid-js";
import type { MarketSnapshot } from "../../types/marketScreener";
import { useMarketSnapshotSolid, type UseMarketSnapshotResult } from "./useMarketSnapshotSolid";

const api = vi.hoisted(() => ({
  fetchMarketSnapshot: vi.fn(),
  readCachedMarketSnapshot: vi.fn(),
  writeCachedMarketSnapshot: vi.fn(),
}));

vi.mock("../../api/marketScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: api.fetchMarketSnapshot,
    readCachedMarketSnapshot: api.readCachedMarketSnapshot,
    writeCachedMarketSnapshot: api.writeCachedMarketSnapshot,
  };
});

const clock = vi.hoisted(() => ({
  isMarketOpenNow: vi.fn(() => true),
  isUsMarketOpen: vi.fn(() => true),
}));
vi.mock("../../state/holidays", () => ({ isMarketOpenNow: clock.isMarketOpenNow }));
vi.mock("../../utils/marketClock", () => ({ isUsMarketOpen: clock.isUsMarketOpen }));

const V1 = "2026-11-17T10:00:00Z";
const V2 = "2026-11-17T10:00:05Z";

/** Consumer mix of a desk: several row readers, two whole-snapshot readers. */
const ROWS_CONSUMERS = 4;
const SNAPSHOT_CONSUMERS = 2;
const PANELS = 3;

interface Runs {
  rows: number;
  snapshot: number;
  asOf: number;
  total: number;
  updateMode: number;
  version: number;
  /** One effect reading both a row field and the stream version. */
  combo: number;
  /** One memo chain + render per panel, all driven by rows(). */
  panels: number;
}

function framedSnapshot(): MarketSnapshot {
  return {
    asOf: V1,
    universe: "all_equity",
    total: 2,
    updateMode: "streaming",
    aggregates: { advancers: 1 },
    rows: [
      { symbol: "AAA", close: 100 },
      { symbol: "BBB", close: 200 },
    ],
  } as unknown as MarketSnapshot;
}

const delta = (overrides: Record<string, unknown> = {}) => ({
  version: V2,
  sequence: 2,
  base_version: V1,
  as_of: V2,
  total: 2,
  upserts: [] as Array<Record<string, unknown>>,
  deletes: [] as string[],
  aggregates: { advancers: 1 },
  facets: {},
  ...overrides,
});

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

function mountProbe() {
  let result!: UseMarketSnapshotResult;
  const runs: Runs = {
    rows: 0,
    snapshot: 0,
    asOf: 0,
    total: 0,
    updateMode: 0,
    version: 0,
    combo: 0,
    panels: 0,
  };
  render(() => {
    result = useMarketSnapshotSolid(() => "all_equity");
    for (let i = 0; i < ROWS_CONSUMERS; i += 1) {
      createEffect(() => {
        result.rows();
        runs.rows += 1;
      });
    }
    for (let i = 0; i < SNAPSHOT_CONSUMERS; i += 1) {
      createEffect(() => {
        result.snapshot();
        runs.snapshot += 1;
      });
    }
    createEffect(() => {
      result.asOf();
      runs.asOf += 1;
    });
    createEffect(() => {
      result.total();
      runs.total += 1;
    });
    createEffect(() => {
      result.updateMode();
      runs.updateMode += 1;
    });
    createEffect(() => {
      result.snapshotVersion();
      runs.version += 1;
    });
    createEffect(() => {
      result.rows();
      result.snapshotVersion();
      runs.combo += 1;
    });
    for (let i = 0; i < PANELS; i += 1) {
      const ranked = createMemo(() =>
        [...result.rows()].sort((a, b) => (b.close ?? 0) - (a.close ?? 0)),
      );
      createEffect(() => {
        ranked();
        runs.panels += 1;
      });
    }
    return <div data-testid="probe-host" />;
  });
  return { result, runs };
}

const reset = (runs: Runs) => {
  for (const key of Object.keys(runs) as Array<keyof Runs>) runs[key] = 0;
};

beforeEach(() => {
  vi.clearAllMocks();
  api.readCachedMarketSnapshot.mockReturnValue(null);
  api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
  clock.isMarketOpenNow.mockReturnValue(true);
  clock.isUsMarketOpen.mockReturnValue(true);
});

afterEach(cleanup);

describe("useMarketSnapshotSolid tick selectivity", () => {
  test("changed-row tick: row consumers keep one pass, multi-field consumer coalesces to one", async () => {
    const { result, runs } = mountProbe();
    await flush();
    reset(runs);

    expect(
      result.applyExternalFrame(
        delta({ upserts: [{ symbol: "AAA", close: 101 }], aggregates: { advancers: 2 } }),
      ),
    ).toBe(true);

    // rows genuinely changed: every row consumer (and panel projection) must
    // still re-run exactly once; metadata-only consumers stay quiet.
    expect(runs).toEqual({
      rows: ROWS_CONSUMERS,
      snapshot: SNAPSHOT_CONSUMERS,
      asOf: 1,
      total: 0,
      updateMode: 0,
      version: 1,
      combo: 1,
      panels: PANELS,
    });
  });

  test("aggregate-only tick: no row copy, no row consumer and no panel re-render", async () => {
    const { result, runs } = mountProbe();
    await flush();
    const rowsBefore = result.rows();
    reset(runs);

    expect(
      result.applyExternalFrame(delta({ aggregates: { advancers: 9 }, total: 2 })),
    ).toBe(true);

    expect(runs).toEqual({
      rows: 0,
      snapshot: SNAPSHOT_CONSUMERS,
      asOf: 1,
      total: 0,
      updateMode: 0,
      version: 1,
      combo: 1,
      panels: 0,
    });
    // Stable reference: the rows array was reused, not rebuilt per notify.
    expect(result.rows()).toBe(rowsBefore);
  });

  test("no-op upsert tick: identical row content does not wake row consumers", async () => {
    const { result, runs } = mountProbe();
    await flush();
    const rowsBefore = result.rows();
    reset(runs);

    expect(
      result.applyExternalFrame(delta({ upserts: [{ symbol: "AAA", close: 100 }] })),
    ).toBe(true);

    expect(runs).toEqual({
      rows: 0,
      snapshot: SNAPSHOT_CONSUMERS,
      asOf: 1,
      total: 0,
      updateMode: 0,
      version: 1,
      combo: 1,
      panels: 0,
    });
    expect(result.rows()).toBe(rowsBefore);
  });
});
