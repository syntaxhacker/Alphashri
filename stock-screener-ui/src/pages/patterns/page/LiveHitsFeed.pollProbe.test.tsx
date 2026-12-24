// @vitest-environment happy-dom
/**
 * Poll-cost probe for the live hits feed (LiveHitsFeed).
 *
 * Workload: a realistic 40-hit feed (the live loop's page) painted through the
 * default 8-row window. Every poll re-sends all hits as fresh DTOs with fresh
 * nested candle/trendline arrays (JSON parse), the way `/results/stream`
 * revalidates a page; content is identical unless a scenario says otherwise.
 *
 * Runs with `reducedMotion` so entitle/exit/flash timelines settle
 * synchronously: the probe measures the structural churn underneath (rows
 * recreated, DOM writes), not animation frames. The motion paths themselves are
 * covered by LiveHitsFeed.test.tsx.
 *
 * Counts are DOM-observed:
 *   - domWrites: MutationObserver records (attributes, childList, characterData);
 *   - rowsTouched: distinct feed rows with a mutation record;
 *   - rowsCreated: row elements absent from the previous snapshot (Solid's
 *     keyed `For` recreates a row when its item object changes).
 *
 * Scenario 1, equal poll (fresh DTO arrays, same content):
 *   BEFORE: 16 writes, 0 rows touched, 8 rows created
 *   AFTER:   0 writes, 0 rows touched, 0 rows created
 * Scenario 2, one changed row (confidence on painted index 2):
 *   BEFORE: 16 writes, 0 rows touched, 8 rows created
 *   AFTER:   2 writes, 0 rows touched, 1 row created (only the changed row)
 * Scenario 3, a new hit arriving at the front (cap drops the tail):
 *   BEFORE: 26 writes, 8 rows touched, 8 rows created
 *   AFTER:  19 writes, 8 rows touched, 1 row created (the new row; the rest
 *           of the writes are its first paint, the shifted `data-age`s and the
 *           aged-hit opacity settle - animation work, not row rebuilds)
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO, Trendline } from "@/types/chartPatterns";
import { LiveHitsFeed } from "./LiveHitsFeed";

const FEED_SIZE = 40;

function candle(day: number): ChartCandle {
  return { t: `2026-09-${String(day).padStart(2, "0")}`, o: 100 + day, h: 102 + day, l: 99 + day, c: 101 + day, v: 1000 };
}

function makeHit(id: number): PatternHitDTO {
  return {
    id,
    symbol: `S${id}`,
    name: `S${id} Ltd.`,
    timeframe: "5m",
    pattern_id: "bull_flag",
    pattern_name: "Bull Flag",
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: "2026-09-01",
    end_date: "2026-09-20",
    start_price: 100,
    end_price: 112,
    breakout_level: 112,
    target: 129,
    stop: 102,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    candles: Array.from({ length: 30 }, (_, i) => candle(i + 1)),
    trendlines: [[{ t: "2026-09-01", price: 100 }, { t: "2026-09-20", price: 112 }]] as Trendline[],
    notes: "",
  };
}

function makeFeed(): PatternHitDTO[] {
  return Array.from({ length: FEED_SIZE }, (_, i) => makeHit(i + 1));
}

/** A poll payload: same values, fresh objects all the way down (JSON parse). */
function revalidated(hit: PatternHitDTO, confidenceDelta = 0): PatternHitDTO {
  return {
    ...hit,
    confidence: (hit.confidence ?? 0) + confidenceDelta,
    candles: hit.candles?.map((c) => ({ ...c })),
    trendlines: hit.trendlines?.map((line) => line.map((point) => ({ ...point }))),
  };
}

interface Counts {
  domWrites: number;
  rowsTouched: number;
  rowsCreated: number;
}

const ROW_SELECTOR = "[data-hit-key]";

function snapshot(root: Element): Set<Element> {
  return new Set(root.querySelectorAll(ROW_SELECTOR));
}

function measure(root: Element, update: () => void): Counts {
  const rowsBefore = snapshot(root);
  const observer = new MutationObserver(() => {});
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  update();
  const records = observer.takeRecords();
  observer.disconnect();
  const touched = new Set<Element>();
  for (const record of records) {
    const target = record.target;
    const element =
      target.nodeType === 1 ? (target as Element) : (target.parentElement as Element | null);
    const row = element?.closest?.(ROW_SELECTOR);
    if (row) touched.add(row);
  }
  const rowsCreated = [...root.querySelectorAll(ROW_SELECTOR)].filter(
    (element) => !rowsBefore.has(element),
  ).length;
  return { domWrites: records.length, rowsTouched: touched.size, rowsCreated };
}

afterEach(() => cleanup());

describe("LiveHitsFeed poll probe (40-hit feed, 8 painted)", () => {
  test("probe: equal poll, one changed row, new hit", () => {
    const [hits, setHits] = createSignal(makeFeed());
    const { container } = render(() => <LiveHitsFeed hits={hits()} reducedMotion />);
    expect(container.querySelectorAll(ROW_SELECTOR)).toHaveLength(8);

    // (a) equal poll: every DTO and nested array is fresh, content identical.
    const equal = measure(container, () => setHits((prev) => prev.map((hit) => revalidated(hit))));

    // (b) one changed row: same fresh poll plus a confidence move on a
    // painted row (index 2).
    const oneRow = measure(container, () =>
      setHits((prev) => prev.map((hit, i) => revalidated(hit, i === 2 ? 5 : 0))),
    );

    // (c) a new hit arrives at the front (cap drops the tail row).
    const arriving = measure(container, () =>
      setHits((prev) => [makeHit(999), ...prev.map((hit) => revalidated(hit))]),
    );

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[PROBE] feed=${FEED_SIZE} painted=8` +
        `\n  equalPoll: ${JSON.stringify(equal)}` +
        `\n  oneRow:    ${JSON.stringify(oneRow)}` +
        `\n  arriving:  ${JSON.stringify(arriving)}\n`,
    );

    expect(equal).toEqual({ domWrites: 0, rowsTouched: 0, rowsCreated: 0 });
    expect(oneRow).toEqual({ domWrites: 2, rowsTouched: 0, rowsCreated: 1 });
    expect(arriving).toEqual({ domWrites: 19, rowsTouched: 8, rowsCreated: 1 });
  });
});
