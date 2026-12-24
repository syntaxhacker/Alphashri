// @vitest-environment happy-dom
/**
 * Poll-cost probe for the All-timeframes matrix (PatternTfColumnsMatrix).
 *
 * Workload: 40 symbols x 4 timeframes = 160 mounted cells, one chip each
 * (the mounted window at a realistic page size). Every update rebuilds the
 * section objects, row wrappers and hit DTOs the way the page memo does on a
 * poll (`matrixAllSections` maps all sections) — only the content differs.
 *
 * Counts are DOM-observed, so they are independent of any production
 * instrumentation:
 *   - domWrites: MutationObserver records (attribute writes, childList,
 *     characterData) emitted by one update;
 *   - cellsTouched: distinct matrix cells with a mutation record inside them;
 *   - chipsCreated / cellsCreated: nodes absent from the previous snapshot
 *     (Solid's keyed `For` recreates nodes for changed items).
 *
 * Scenario 1, equal poll (fresh DTO arrays, same content):
 *   BEFORE: 320 writes, 160 cells touched, 160 chips created
 *   AFTER:    0 writes,   0 cells touched,   0 chips created
 * Scenario 2, one-cell change (S7 on 5m gets a new pattern):
 *   BEFORE: 320 writes, 160 cells touched, 160 chips created
 *   AFTER:    2 writes,   1 cell touched,    1 chip created
 * Scenario 3, live-hit badge tick (clock advances 15s, no badge expires):
 *   BEFORE: 0 writes, 0 cells touched (Solid guards same-value attributes,
 *           but every cell's live memo and data-live binding re-ran)
 *   AFTER:  0 writes, 0 cells touched (content-equal overlay entries keep
 *           their identity, so cells past the changed entry do not re-run)
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render } from "@solidjs/testing-library";
import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { liveCellKey, type LiveHitEntry } from "@/pages/patterns/patternMatrix";
import { PatternTfColumnsMatrix, type PatternTfColumnsSection } from "./PatternTfColumnsMatrix";

const TFS = ["1D", "1h", "15m", "5m"];
const SYMBOL_COUNT = 40;
const NOW = Date.UTC(2026, 5, 15, 7, 30, 0);
const LIVE_TICK_MS = 15_000;

function makeHit(
  tf: string,
  index: number,
  id: number,
  patternName = "Double Bottom",
): PatternMatrixHitDTO {
  return {
    id,
    symbol: `S${index}`,
    name: `S${index} Corp`,
    timeframe: tf,
    pattern_id: "double_bottom",
    pattern_name: patternName,
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    range_pos: null,
    to_52w_high: null,
    trigger_upper: null,
    trigger_lower: null,
    pct_to_trigger: null,
    display_status: null,
  };
}

/**
 * One full matrix payload with every object freshly allocated (poll shape).
 * Content is identical between calls unless `changedCell` names a cell.
 */
function makeSections(
  options: { changedCell?: { index: number; timeframe: string } } = {},
): PatternTfColumnsSection[] {
  return TFS.map((tf, tfIndex) => ({
    timeframe: tf,
    label: tf,
    loading: false,
    error: null,
    rows: Array.from({ length: SYMBOL_COUNT }, (_, index) => {
      const changed =
        options.changedCell?.index === index && options.changedCell?.timeframe === tf;
      const id = tfIndex * 1_000 + index + (changed ? 100_000 : 0);
      const hit = makeHit(tf, index, id, changed ? "Bull Flag" : "Double Bottom");
      const row: PatternMatrixRow = {
        symbol: `S${index}`,
        name: `S${index} Corp`,
        ltp: 100,
        day_change_pct: 1,
        timeframes: {
          [tf]: {
            best_id: id,
            patterns: [hit.pattern_name],
            direction: "bullish",
            status: "confirmed",
            confidence: 80,
            count: 1,
          },
        },
        hits: [hit],
        best: hit,
        hit_count: 1,
      };
      return row;
    }),
  }));
}

function liveEntry(index: number, tf: string, at: number): LiveHitEntry {
  const hit: PatternHitDTO = {
    id: 500 + index,
    symbol: `S${index}`,
    name: `S${index} Corp`,
    timeframe: tf,
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
  };
  return { key: liveCellKey(hit.symbol, tf), hit, at };
}

interface Counts {
  domWrites: number;
  cellsTouched: number;
  chipsCreated: number;
  cellsCreated: number;
}

const CELL_SELECTOR = '[data-testid^="patterns-tfcell-"]';

function snapshot(root: Element, selector: string): Set<Element> {
  return new Set(root.querySelectorAll(selector));
}

function measure(root: Element, update: () => void): Counts {
  const chipsBefore = snapshot(root, "[data-tf-chip]");
  const cellsBefore = snapshot(root, CELL_SELECTOR);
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
    const cell = element?.closest?.(CELL_SELECTOR);
    if (cell) touched.add(cell);
  }
  const chipsCreated = [...root.querySelectorAll("[data-tf-chip]")].filter(
    (element) => !chipsBefore.has(element),
  ).length;
  const cellsCreated = [...root.querySelectorAll(CELL_SELECTOR)].filter(
    (element) => !cellsBefore.has(element),
  ).length;
  return {
    domWrites: records.length,
    cellsTouched: touched.size,
    chipsCreated,
    cellsCreated,
  };
}

afterEach(() => cleanup());

describe("PatternTfColumnsMatrix poll probe (40 symbols x 4 TFs)", () => {
  test("equal poll with fresh DTO arrays recreates nothing", () => {
    const [sections, setSections] = createSignal(makeSections());
    const { container } = render(() => (
      <PatternTfColumnsMatrix sections={sections()} onSelect={vi.fn()} />
    ));
    expect(container.querySelectorAll("[data-tf-chip]")).toHaveLength(160);

    const counts = measure(container, () => setSections(makeSections()));
    expect(counts).toEqual({
      domWrites: 0,
      cellsTouched: 0,
      chipsCreated: 0,
      cellsCreated: 0,
    });
  });

  test("a one-cell change touches only that cell", () => {
    const [sections, setSections] = createSignal(makeSections());
    const { container } = render(() => (
      <PatternTfColumnsMatrix sections={sections()} onSelect={vi.fn()} />
    ));

    const counts = measure(container, () =>
      setSections(makeSections({ changedCell: { index: 7, timeframe: "5m" } })),
    );
    expect(counts).toEqual({
      domWrites: 2,
      cellsTouched: 1,
      chipsCreated: 1,
      cellsCreated: 0,
    });
    const changed = container.querySelector('[data-testid="patterns-tfcell-S7-5m"]');
    expect(changed).toHaveTextContent("Bull Flag");
  });

  test("a live badge tick with nothing expiring writes no DOM", () => {
    const [liveNow, setLiveNow] = createSignal(NOW);
    const sections = makeSections();
    const liveHits = [
      liveEntry(1, "5m", NOW - 60_000),
      liveEntry(2, "1D", NOW - 50_000),
      liveEntry(3, "15m", NOW - 40_000),
      liveEntry(4, "1h", NOW - 30_000),
      liveEntry(5, "5m", NOW - 20_000),
    ];
    const { container } = render(() => (
      <PatternTfColumnsMatrix
        sections={sections}
        onSelect={vi.fn()}
        liveHits={liveHits}
        liveNow={liveNow()}
      />
    ));
    expect(container.querySelectorAll('[data-testid^="patterns-tflive-"]')).toHaveLength(5);

    const counts = measure(container, () => setLiveNow(NOW + LIVE_TICK_MS));
    expect(counts).toEqual({
      domWrites: 0,
      cellsTouched: 0,
      chipsCreated: 0,
      cellsCreated: 0,
    });
    expect(container.querySelectorAll('[data-testid^="patterns-tflive-"]')).toHaveLength(5);
  });
});
