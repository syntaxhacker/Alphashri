// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import {
  FullscreenPatternList,
  fullscreenHitKey,
  newestHit,
  sortHitsNewest,
} from "./FullscreenPatternList";
import { compareHitsNewest } from "./selectLastN";
import { PATTERNS_EMPTY_COPY } from "./patternFormat";

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: null,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

const OLD = makeHit({ id: 11, pattern_name: "Falling Wedge", end_date: "2026-08-01", bars_ago: 40, confidence: 95 });
const MID = makeHit({ id: 22, pattern_name: "Rising Wedge", end_date: "2026-09-01", bars_ago: 20, confidence: 60 });
const NEW = makeHit({ id: 33, pattern_name: "Bull Flag", end_date: "2026-09-26", bars_ago: 2, confidence: 70 });


describe("sortHitsNewest", () => {
  test("orders by end_date DESC", () => {
    expect(sortHitsNewest([OLD, NEW, MID]).map((h) => h.id)).toEqual([33, 22, 11]);
  });

  test("ties on end_date break by bars_ago ASC then confidence DESC", () => {
    const a = makeHit({ id: 1, end_date: "2026-09-26", bars_ago: 5, confidence: 60 });
    const b = makeHit({ id: 2, end_date: "2026-09-26", bars_ago: 2, confidence: 50 });
    const c = makeHit({ id: 3, end_date: "2026-09-26", bars_ago: 2, confidence: 90 });
    expect(sortHitsNewest([a, b, c]).map((h) => h.id)).toEqual([3, 2, 1]);
  });

  test("newestHit uses the same documented tie-break as sortHitsNewest", () => {
    const a = makeHit({ id: 1, end_date: "2026-09-26", bars_ago: 5, confidence: 60 });
    const b = makeHit({ id: 2, end_date: "2026-09-26", bars_ago: 2, confidence: 50 });
    const c = makeHit({ id: 3, end_date: "2026-09-26", bars_ago: 2, confidence: 90 });
    // Full tie keeps the first occurrence (stable order), never a later one.
    const d = makeHit({ id: 4, end_date: "2026-09-26", bars_ago: 2, confidence: 90 });
    for (const payload of [[a, b, c], [c, b, a], [b, a, c], [c, d, b]]) {
      expect(newestHit(payload)?.id).toBe(sortHitsNewest(payload)[0].id);
    }
    expect(newestHit([c, d])?.id).toBe(3);
  });

  test("id-less identity keeps two instances with the same start but different ends", () => {
    const early = makeHit({ id: null as unknown as number, start_date: "2026-01-01", end_date: "2026-02-01" });
    const late = makeHit({ id: null as unknown as number, start_date: "2026-01-01", end_date: "2026-03-01" });
    expect(fullscreenHitKey(early)).not.toBe(fullscreenHitKey(late));
    expect(fullscreenHitKey(late)).toContain("2026-03-01");
  });

  test("the fullscreen order and the selection order agree on every tie-break", () => {
    const payload = [
      makeHit({ id: 1, end_date: "2026-09-26", bars_ago: 5, confidence: 60 }),
      makeHit({ id: 2, end_date: "2026-09-26", bars_ago: 2, confidence: 50 }),
      makeHit({ id: 3, end_date: "2026-09-26", bars_ago: 2, confidence: 90 }),
      makeHit({ id: 4, end_date: "2026-09-30", bars_ago: 9, confidence: 10 }),
    ];
    expect(sortHitsNewest(payload).map((h) => h.id)).toEqual(
      [...payload].sort(compareHitsNewest).map((h) => h.id),
    );
  });

  test("newestHit returns the first of the newest-first order (null when empty)", () => {
    expect(newestHit([OLD, NEW, MID])?.id).toBe(33);
    expect(newestHit([])).toBeNull();
  });

  test("newestHit scans the payload without sorting it", () => {
    const sortSpy = vi.spyOn(Array.prototype, "sort");
    try {
      expect(newestHit([OLD, NEW, MID])?.id).toBe(33);
      expect(newestHit([MID, OLD, NEW])?.id).toBe(33);
      expect(sortSpy).not.toHaveBeenCalled();
    } finally {
      sortSpy.mockRestore();
    }
  });

  test("does not mutate the input array", () => {
    const input = [OLD, NEW, MID];
    const original = [...input];
    expect(sortHitsNewest(input).map((h) => h.id)).toEqual([33, 22, 11]);
    expect(input).toEqual(original);
  });
});

describe("FullscreenPatternList", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test("renders only the newest pattern", () => {
    render(() => <FullscreenPatternList hits={[OLD, NEW, MID]} activeKey={null} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-fullscreen-list")).toBeInTheDocument();
    expect(screen.getByText("Patterns (1)")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Bull Flag");
    expect(screen.queryByTestId("patterns-fullscreen-list-item-1")).not.toBeInTheDocument();
  });

  test("keeps newest-first order when input order and activeKey change", () => {
    const [hits, setHits] = createSignal<PatternHitDTO[]>([MID, OLD, NEW]);
    const [activeKey, setActiveKey] = createSignal<string | null>(null);
    render(() => (
      <FullscreenPatternList hits={hits()} activeKey={activeKey()} onSelect={vi.fn()} />
    ));
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Bull Flag");

    setHits([OLD, NEW, MID]);
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Bull Flag");
    expect(screen.queryByTestId("patterns-fullscreen-list-item-1")).not.toBeInTheDocument();

    setActiveKey("33");
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Bull Flag");
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveAttribute("data-selected", "true");
  });

  test("marks the active row selected", () => {
    render(() => <FullscreenPatternList hits={[OLD, NEW, MID]} activeKey="33" onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
  });

  test("clicking the row calls onSelect with the newest hit", () => {
    const onSelect = vi.fn();
    render(() => <FullscreenPatternList hits={[OLD, NEW, MID]} activeKey="33" onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId("patterns-fullscreen-list-item-0"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(NEW);
  });

  test("shows each row's freshness bucket (date in tooltip), status and confidence", () => {
    render(() => <FullscreenPatternList hits={[NEW]} activeKey={null} onSelect={vi.fn()} />);
    const row = screen.getByTestId("patterns-fullscreen-list-item-0");
    expect(row).toHaveTextContent("just formed · 2d");
    expect(row).toHaveTextContent("70.0%");
    expect(screen.getByTestId("patterns-status-confirmed")).toBeInTheDocument();
  });

  // V462: the card used p-1 (4px) against a px-3 rail, and the confidence
  // was plain dimmed text. Card padding is now uniform px-2/py-2 and the
  // confidence is tabular on its own right-aligned slot.
  test("pads the pattern card uniformly and right-aligns tabular confidence", () => {
    render(() => <FullscreenPatternList hits={[NEW]} activeKey={null} onSelect={vi.fn()} />);
    const row = screen.getByTestId("patterns-fullscreen-list-item-0");
    expect(row.className).toContain("px-2");
    expect(row.className).toContain("py-2");
    const confidence = screen.getByTestId("patterns-fullscreen-list-confidence");
    expect(confidence).toHaveTextContent("70.0%");
    expect(confidence.className).toContain("tabular-nums");
  });

  test("renders — (never 0%) when confidence is missing", () => {
    render(() => (
      <FullscreenPatternList
        hits={[makeHit({ confidence: null })]}
        activeKey={null}
        onSelect={vi.fn()}
      />
    ));
    const row = screen.getByTestId("patterns-fullscreen-list-item-0");
    expect(row).not.toHaveTextContent("%");
    expect(row).toHaveTextContent("—");
  });

  test("empty state", () => {
    render(() => <FullscreenPatternList hits={[]} activeKey={null} onSelect={vi.fn()} />);
    expect(screen.getByText("Patterns (0)")).toBeInTheDocument();
    expect(screen.getByText(PATTERNS_EMPTY_COPY)).toBeInTheDocument();
  });

  test("updates when the hits and activeKey props change", () => {
    const [hits, setHits] = createSignal<PatternHitDTO[]>([OLD]);
    const [activeKey, setActiveKey] = createSignal<string | null>(null);
    render(() => (
      <FullscreenPatternList hits={hits()} activeKey={activeKey()} onSelect={vi.fn()} />
    ));
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Falling Wedge");

    setHits([NEW]);
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveTextContent("Bull Flag");
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).not.toHaveAttribute("data-selected");

    setActiveKey("33");
    expect(screen.getByTestId("patterns-fullscreen-list-item-0")).toHaveAttribute(
      "data-selected",
      "true",
    );
  });
});
