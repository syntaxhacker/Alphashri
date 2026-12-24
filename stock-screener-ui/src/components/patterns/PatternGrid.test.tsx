// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { createEffect, createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { resetChartPatternsState, setUniverse } from "@/state/chartPatterns";
import { PatternGrid } from "./PatternGrid";

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: (props: { animate?: boolean }) => (
    <div data-testid="mini-stub" data-animate={props.animate ? "true" : "false"} />
  ),
}));

// Render probe: when enabled, each card counts how many times its own `hit`
// prop notifies it, so an update can be attributed per card. Disabled it is the
// real card, so every other test in this file renders normally.
const cardProbe = vi.hoisted(() => ({ enabled: false, runs: new Map<string, number>() }));

vi.mock("./PatternCard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./PatternCard")>();
  return {
    ...actual,
    PatternCard: (props: import("./PatternCard").PatternCardProps) => {
      if (!cardProbe.enabled) return actual.PatternCard(props);
      createEffect(() => {
        const symbol = props.hit.symbol;
        cardProbe.runs.set(symbol, (cardProbe.runs.get(symbol) ?? 0) + 1);
      });
      return <div data-testid={`patterns-card-probe-${props.hit.symbol}`} />;
    },
  };
});

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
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


describe("PatternGrid", () => {
  afterEach(() => cleanup());

  test("outlines only the card that is open in the docked chart", () => {
    const hits = [
      makeHit({ id: 11, symbol: "AAA", start_date: "2026-04-26" }),
      makeHit({ id: 22, symbol: "BBB", start_date: "2026-07-01" }),
    ];
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} activeHit={hits[1]} />);
    const cards = screen.getAllByTestId("patterns-card");
    expect(cards[1]).toHaveAttribute("data-selected", "true");
    expect(cards[0]).not.toHaveAttribute("data-selected");
  });

  test("only the selected card asks its mini chart to animate", () => {
    const hits = [
      makeHit({ id: 11, symbol: "AAA" }),
      makeHit({ id: 22, symbol: "BBB" }),
      makeHit({ id: 33, symbol: "CCC" }),
    ];
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} activeHit={hits[1]} />);
    const stubs = screen.getAllByTestId("mini-stub");
    expect(stubs.map((stub) => stub.getAttribute("data-animate"))).toEqual([
      "false",
      "true",
      "false",
    ]);
  });

  test("marks only the exact hit across symbol, timeframe, pattern, start and end", () => {
    const base = makeHit({
      id: 1,
      symbol: "EXACT",
      timeframe: "1D",
      pattern_id: "falling_wedge",
      start_date: "2026-01-01",
      end_date: "2026-02-01",
    });
    const hits = [
      base,
      makeHit({ id: 2, symbol: "OTHER", timeframe: "1D", pattern_id: "falling_wedge", start_date: "2026-01-01", end_date: "2026-02-01" }),
      makeHit({ id: 3, symbol: "EXACT", timeframe: "1W", pattern_id: "falling_wedge", start_date: "2026-01-01", end_date: "2026-02-01" }),
      makeHit({ id: 4, symbol: "EXACT", timeframe: "1D", pattern_id: "flag", pattern_name: "Flag", start_date: "2026-01-01", end_date: "2026-02-01" }),
      makeHit({ id: 5, symbol: "EXACT", timeframe: "1D", pattern_id: "falling_wedge", start_date: "2026-01-02", end_date: "2026-02-01" }),
      makeHit({ id: 6, symbol: "EXACT", timeframe: "1D", pattern_id: "falling_wedge", start_date: "2026-01-01", end_date: "2026-02-02" }),
    ];

    render(() => <PatternGrid hits={hits} activeHit={base} onSelect={vi.fn()} />);

    const cards = screen.getAllByTestId("patterns-card");
    expect(cards).toHaveLength(6);
    expect(cards[0]).toHaveAttribute("data-selected", "true");
    for (let i = 1; i < cards.length; i += 1) {
      expect(cards[i]).not.toHaveAttribute("data-selected");
    }
  });

  test("renders two hits with the same symbol+pattern+timeframe without duplicate keys", () => {
    const warnings: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const hits = [
        makeHit({ id: 11, start_date: "2026-04-26", end_date: "2026-06-26" }),
        makeHit({ id: 22, start_date: "2026-07-01", end_date: "2026-09-26" }),
      ];
      render(() => <PatternGrid hits={hits} onSelect={vi.fn()} />);
      expect(screen.getAllByTestId("patterns-card")).toHaveLength(2);
      expect(warnings.some((w) => w.includes("duplicate") && w.includes("key"))).toBe(false);
    } finally {
      console.error = origError;
    }
  });
});

describe("PatternGrid layout invariants", () => {
  afterEach(() => cleanup());

  test("grid uses equal columns and an 8px gap", () => {
    render(() => <PatternGrid hits={[makeHit({ id: 1 }), makeHit({ id: 2, symbol: "BBB" })]} onSelect={vi.fn()} />);
    const grid = screen.getByTestId("patterns-grid");
    // Tailwind grid utilities (happy-dom has no stylesheet): the class
    // contract is display:grid + equal repeat columns + gap-2 (8px).
    expect(grid.className).toContain("grid");
    expect(grid.className).toContain("gap-2");
    expect(grid.className).toContain("min-w-0");
  });

  test("column count follows the grid's own width and keeps every card >= 310px", () => {
    render(() => <PatternGrid hits={[makeHit({ id: 1 }), makeHit({ id: 2, symbol: "BBB" })]} onSelect={vi.fn()} />);
    const grid = screen.getByTestId("patterns-grid");
    // auto-fill + minmax(310px, 1fr): a column appears exactly when a 310px
    // card fits. The old @2xl/@5xl/@7xl steps left a single 668px-wide card
    // just under 672px and capped the grid at four columns (583px cards on a
    // 2560 monitor); auto-fill holds the >= 310px contract at every width.
    expect(grid.className).toContain(
      "grid-cols-[repeat(auto-fill,minmax(min(310px,100%),1fr))]",
    );
    expect(grid.className).toContain("grid");
    expect(grid.className).toContain("gap-2");
    expect(grid.className).toContain("min-w-0");
    // No viewport-fixed column count: with the dock open the region narrows
    // and the column count must drop with it.
    expect(grid.className).not.toMatch(/(^|\s)grid-cols-\d/);
  });

  test("a card that opens its Details panel does not stretch its row siblings", () => {
    render(() => <PatternGrid hits={[makeHit({ id: 1 }), makeHit({ id: 2, symbol: "BBB" })]} onSelect={vi.fn()} />);
    // Grid items stretch by default: one open Details panel inflated every
    // card in the row (measured 205 -> 300px at a 1404px grid).
    expect(screen.getByTestId("patterns-grid").className).toContain("items-start");
  });

  test("a card cannot overflow its cell", () => {
    render(() => <PatternGrid hits={[makeHit({ id: 1 })]} onSelect={vi.fn()} />);
    const card = screen.getByTestId("patterns-card-IRCON-falling_wedge");
    expect(card.className).toContain("min-w-0");
    expect(card.className).toContain("overflow-hidden");
  });
});

describe("PatternGrid missing coverage", () => {
  afterEach(() => cleanup());

  test("renders one card per hit", () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA" }),
      makeHit({ id: 2, symbol: "BBB" }),
      makeHit({ id: 3, symbol: "CCC" }),
    ];
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(3);
    expect(screen.getByTestId("patterns-card-AAA-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-BBB-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-CCC-falling_wedge")).toBeInTheDocument();
  });

  test("renders an empty grid with no cards", () => {
    render(() => <PatternGrid hits={[]} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-card")).not.toBeInTheDocument();
  });

  test("same symbol across patterns/timeframes renders without duplicate keys (composite fallback)", () => {
    const warnings: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const hits = [
        {
          ...makeHit({
            pattern_id: "double_bottom",
            pattern_name: "Double Bottom",
            timeframe: "1D",
            start_date: "2026-01-01",
          }),
          id: undefined as unknown as number,
        },
        {
          ...makeHit({
            pattern_id: "flag",
            pattern_name: "Flag",
            timeframe: "1W",
            start_date: "2026-02-01",
          }),
          id: undefined as unknown as number,
        },
      ];
      render(() => <PatternGrid hits={hits} onSelect={vi.fn()} />);
      expect(screen.getAllByTestId("patterns-card")).toHaveLength(2);
      expect(screen.getByTestId("patterns-card-IRCON-double_bottom")).toBeInTheDocument();
      expect(screen.getByTestId("patterns-card-IRCON-flag")).toBeInTheDocument();
      expect(warnings.some((w) => w.includes("duplicate") && w.includes("key"))).toBe(false);
    } finally {
      console.error = origError;
    }
  });

  test("clicking a card calls onSelect with that hit", async () => {
    const onSelect = vi.fn();
    const hits = [makeHit({ id: 1, symbol: "AAA" }), makeHit({ id: 2, symbol: "BBB" })];
    render(() => <PatternGrid hits={hits} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId("patterns-card-BBB-falling_wedge"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(hits[1]);
  });

  test("expand buttons call onExpand with the matching hit without selecting the card", async () => {
    const onSelect = vi.fn();
    const onExpand = vi.fn();
    const hits = [
      makeHit({ id: 1, symbol: "AAA", pattern_id: "flag", pattern_name: "Flag" }),
      makeHit({ id: 2, symbol: "BBB", pattern_id: "flag", pattern_name: "Flag" }),
    ];
    render(() => <PatternGrid hits={hits} onSelect={onSelect} onExpand={onExpand} />);
    fireEvent.click(screen.getByTestId("patterns-card-expand-AAA-flag"));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onExpand).toHaveBeenCalledWith(hits[0]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test("renders no expand buttons when onExpand is omitted", () => {
    render(() => <PatternGrid hits={[makeHit({ id: 1 })]} onSelect={vi.fn()} />);
    expect(
      screen.queryByTestId("patterns-card-expand-IRCON-falling_wedge"),
    ).not.toBeInTheDocument();
  });

  test("renders the 200-hit results limit", () => {
    const hits = Array.from({ length: 200 }, (_, i) => makeHit({ id: 1000 + i, symbol: `S${i}` }));
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(200);
    expect(screen.getAllByTestId("mini-stub")).toHaveLength(200);
    expect(screen.getByTestId("patterns-card-S0-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-S199-falling_wedge")).toBeInTheDocument();
  }, 20000);

  test("a refreshed rows array updates cards in place instead of remounting them", () => {
    const hits = [makeHit({ id: 1, symbol: "AAA" }), makeHit({ id: 2, symbol: "BBB" })];
    const [rows, setRows] = createSignal(hits);
    render(() => <PatternGrid hits={rows()} onSelect={vi.fn()} />);
    const first = screen.getByTestId("patterns-card-AAA-falling_wedge");
    const second = screen.getByTestId("patterns-card-BBB-falling_wedge");

    // Fresh objects for every row, one row's content changed.
    setRows([{ ...hits[0], last_close: 111 }, { ...hits[1] }]);

    // Same DOM nodes: the row identity kept the cards (and their charts).
    expect(screen.getByTestId("patterns-card-AAA-falling_wedge")).toBe(first);
    expect(screen.getByTestId("patterns-card-BBB-falling_wedge")).toBe(second);
    // The changed row still updated its card.
    expect(within(first).getByText("₹111.00")).toBeInTheDocument();
  });
});

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PatternGrid live scope", () => {
  afterEach(() => {
    cleanup();
    cardProbe.enabled = false;
    cardProbe.runs.clear();
    resetChartPatternsState();
  });

  test("fresh hits in the live pseudo-universe get the live badge, and leaving it removes it", async () => {
    setUniverse("live");
    render(() => (
      <PatternGrid
        hits={[makeHit({ id: 1, symbol: "AAA", timeframe: "5m", bars_ago: 1 })]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-card-live-AAA")).toHaveTextContent("5m");
    expect(screen.getByTestId("patterns-grid-controls")).toBeInTheDocument();

    setUniverse("nifty50");
    await flush();
    expect(screen.queryByTestId("patterns-card-live-AAA")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-grid-controls")).not.toBeInTheDocument();
  });

  test("Live only filters to fresh live cards; turning it off restores list, selection and scroll", async () => {
    setUniverse("live");
    const selected = makeHit({ id: 9, symbol: "KEEP", timeframe: "5m", bars_ago: 1 });
    const hits = [
      makeHit({ id: 1, symbol: "AAA", timeframe: "5m", bars_ago: 1 }),
      selected,
      makeHit({ id: 2, symbol: "OLD", timeframe: "5m", bars_ago: 16 }),
    ];
    render(() => (
      <div data-scroll="vertical" data-testid="scroll-region">
        <PatternGrid hits={hits} onSelect={vi.fn()} activeHit={selected} />
      </div>
    ));
    const region = screen.getByTestId("scroll-region");
    region.scrollTop = 240;
    const selectedFlag = (symbol: string) =>
      within(screen.getByTestId(`patterns-card-${symbol}-falling_wedge`))
        .getByTestId("patterns-card")
        .getAttribute("data-selected");

    fireEvent.click(screen.getByTestId("patterns-grid-live-only"));
    expect(screen.getByTestId("patterns-grid-live-only")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("patterns-card-OLD-falling_wedge")).not.toBeInTheDocument();
    expect(selectedFlag("KEEP")).toBe("true");
    // The browser clamps the shorter filtered list while it is filtered.
    region.scrollTop = 0;

    fireEvent.click(screen.getByTestId("patterns-grid-live-only"));
    await flush();
    expect(screen.getByTestId("patterns-card-OLD-falling_wedge")).toBeInTheDocument();
    expect(region.scrollTop).toBe(240);
    expect(selectedFlag("KEEP")).toBe("true");
  });

  test("emits displayed hits for CSV export under live filtering and sorting", async () => {
    setUniverse("live");
    const hits = [
      makeHit({ id: 1, symbol: "OLD", timeframe: "5m", bars_ago: 16 }),
      makeHit({ id: 2, symbol: "F2", timeframe: "5m", bars_ago: 2 }),
      makeHit({ id: 3, symbol: "F0", timeframe: "5m", bars_ago: 0 }),
    ];
    const onOrderChange = vi.fn();
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} onOrderChange={onOrderChange} />);
    const exported = () => {
      const rows = onOrderChange.mock.calls.at(-1)?.[0] as
        | Array<{ symbol: string }>
        | undefined;
      return rows?.map((hit) => hit.symbol) ?? [];
    };
    expect(exported()).toEqual(["OLD", "F2", "F0"]);

    fireEvent.click(screen.getByTestId("patterns-grid-live-only"));
    expect(exported()).toEqual(["F2", "F0"]);

    fireEvent.click(screen.getByTestId("patterns-grid-live-sort"));
    await flush();
    expect(exported()).toEqual(["F0", "F2"]);
  });

  test("Newest live first orders fresh hits by age, stable for non-live cards", () => {
    setUniverse("live");
    const hits = [
      makeHit({ id: 1, symbol: "N1", timeframe: "5m", bars_ago: 16 }),
      makeHit({ id: 2, symbol: "F2", timeframe: "5m", bars_ago: 2 }),
      makeHit({ id: 3, symbol: "N2", timeframe: "5m", bars_ago: 16 }),
      makeHit({ id: 4, symbol: "F0", timeframe: "5m", bars_ago: 0 }),
      makeHit({ id: 5, symbol: "F1", timeframe: "5m", bars_ago: 1 }),
    ];
    render(() => <PatternGrid hits={hits} onSelect={vi.fn()} />);
    const order = () =>
      screen
        .getAllByTestId(/^patterns-card-intent-/)
        .map((el) => el.getAttribute("data-testid")!.replace("patterns-card-intent-", "").split("-")[0]);
    expect(order()).toEqual(["N1", "F2", "N2", "F0", "F1"]);

    const nonLiveCard = screen.getByTestId("patterns-card-intent-N2-falling_wedge");
    fireEvent.click(screen.getByTestId("patterns-grid-live-sort"));
    expect(screen.getByTestId("patterns-grid-live-sort")).toHaveAttribute("aria-pressed", "true");
    // Fresh by the age the badge shows, then non-fresh in their original order.
    expect(order()).toEqual(["F0", "F1", "F2", "N1", "N2"]);
    // Reordering moved the non-live card instead of remounting it.
    expect(screen.getByTestId("patterns-card-intent-N2-falling_wedge")).toBe(nonLiveCard);

    fireEvent.click(screen.getByTestId("patterns-grid-live-sort"));
    expect(order()).toEqual(["N1", "F2", "N2", "F0", "F1"]);
  });

  test("one hit update re-renders only the card whose hit changed", async () => {
    setUniverse("live");
    cardProbe.enabled = true;
    cardProbe.runs.clear();
    const [hits, setHits] = createSignal([
      makeHit({ id: 1, symbol: "AAA", timeframe: "5m", bars_ago: 1 }),
      makeHit({ id: 2, symbol: "BBB", timeframe: "5m", bars_ago: 1 }),
      makeHit({ id: 3, symbol: "CCC", timeframe: "5m", bars_ago: 1 }),
    ]);
    render(() => <PatternGrid hits={hits()} onSelect={vi.fn()} />);
    expect(screen.getAllByTestId(/patterns-card-probe-/)).toHaveLength(3);
    for (const symbol of ["AAA", "BBB", "CCC"]) expect(cardProbe.runs.get(symbol)).toBe(1);

    setHits((prev) =>
      prev.map((hit) => (hit.symbol === "BBB" ? { ...hit, bars_ago: 16 } : hit)),
    );
    await flush();
    // Unchanged rows keep their previous hit object, so their cards never see
    // a prop notification: only the aged-out card re-runs.
    expect(cardProbe.runs.get("AAA")).toBe(1);
    expect(cardProbe.runs.get("BBB")).toBe(2);
    expect(cardProbe.runs.get("CCC")).toBe(1);

    // Reordering moves the keyed cards but must not re-render any of them.
    fireEvent.click(screen.getByTestId("patterns-grid-live-sort"));
    await flush();
    expect(cardProbe.runs.get("AAA")).toBe(1);
    expect(cardProbe.runs.get("BBB")).toBe(2);
    expect(cardProbe.runs.get("CCC")).toBe(1);
  });
});
