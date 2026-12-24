// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen, within, fireEvent, waitFor } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternListView } from "./PatternListView";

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
    last_close: 115.2,
    day_change_pct: 2.5,
    to_52w_high: 13.36,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

/** Records observers so a test can emit a width to the list's own observer. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  target: Element | null = null;
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.target = el;
  }
  unobserve() {
    this.target = null;
  }
  disconnect() {
    this.target = null;
  }
  emit(width: number) {
    this.callback(
      [{ contentRect: { width, height: 100 }, target: this.target } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

function stubListResizeObserver() {
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
}

function emitListWidth(width: number) {
  const region = screen.getByTestId("patterns-list-scroll-region");
  const observer = FakeResizeObserver.instances.find((instance) => instance.target === region);
  expect(observer, "PatternListView should observe its scroll region").toBeDefined();
  observer!.emit(width);
}

function headerTexts(): string[] {
  return within(screen.getByTestId("patterns-list"))
    .getAllByRole("columnheader")
    .map((h) => h.textContent?.trim() ?? "");
}


describe("PatternListView", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("copies the display symbol from a list row without opening its chart", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSymbolOpen = vi.fn();
    render(() => (
      <PatternListView
        hits={[makeHit({ symbol: "NSE:RELIANCE" })]}
        onSelect={vi.fn()}
        onSymbolOpen={onSymbolOpen}
      />
    ));

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy).toHaveAttribute("aria-label", "Copy RELIANCE");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(onSymbolOpen).not.toHaveBeenCalled();
  });

  test("symbol column is wide enough for symbol + copy/chart/options + row badges", () => {
    // Dense padding 12px. Worst realistic stack (F&O tag + No-chart badge +
    // members) is ~180px before the symbol text; at 176px the text got 0px.
    // 216px leaves ≥100px (≈14 chars) for the typical F&O row and ≥24px even
    // in the triple-badge case.
    const { container } = render(() => (
      <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />
    ));
    const cell = container.querySelector('[id^="paper-tanstack-cell-symbol-"]');
    expect(cell).not.toBeNull();
    expect((cell as HTMLElement).style.width).toBe("216px");
  });

  test("emits the rendered (header-sorted) order for prev/next navigation", async () => {
    const hits = [
      makeHit({ id: 1, symbol: "BBB", confidence: 90 }),
      makeHit({ id: 2, symbol: "AAA", confidence: 80 }),
    ];
    const onOrderChange = vi.fn();
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} onOrderChange={onOrderChange} />);
    expect(onOrderChange).toHaveBeenLastCalledWith([hits[0], hits[1]]);

    fireEvent.click(within(screen.getByTestId("patterns-list")).getByText("Symbol"));
    expect(onOrderChange).toHaveBeenLastCalledWith([hits[1], hits[0]]);
  });

  test("marks the hit currently shown in the docked chart for sight and AT", () => {
    const hits = [makeHit({ id: 1, symbol: "AAA" }), makeHit({ id: 2, symbol: "BBB" })];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} activeHit={hits[1]} />);
    const active = screen.getByTestId("patterns-list-row-BBB-falling_wedge-2");
    // data-active stays for the visual contract; aria-current announces it.
    expect(active).toHaveAttribute("data-active", "true");
    expect(active).toHaveAttribute("aria-current", "true");
    const idle = screen.getByTestId("patterns-list-row-AAA-falling_wedge-1");
    expect(idle).not.toHaveAttribute("data-active");
    expect(idle).not.toHaveAttribute("aria-current");
  });

  test("keeps one row in the tab order and moves it with arrow/Home/End", async () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA", confidence: 90 }),
      makeHit({ id: 2, symbol: "BBB", confidence: 80 }),
      makeHit({ id: 3, symbol: "CCC", confidence: 70 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const rows = () =>
      within(screen.getByTestId("patterns-list")).getAllByTestId(/^patterns-list-row-/);
    expect(rows().map((row) => row.tabIndex)).toEqual([0, -1, -1]);

    rows()[0].focus();
    fireEvent.keyDown(rows()[0], { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0, -1]);

    fireEvent.keyDown(rows()[1], { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[2]));

    fireEvent.keyDown(rows()[2], { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[0]));

    fireEvent.keyDown(rows()[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows()[0]);
  });

  test("Enter and Space activate the focused row", () => {
    const onSelect = vi.fn();
    const hit = makeHit({ id: 1, symbol: "AAA" });
    render(() => <PatternListView hits={[hit]} onSelect={onSelect} />);
    const row = screen.getByTestId("patterns-list-row-AAA-falling_wedge-1");
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenNthCalledWith(1, hit);
    expect(onSelect).toHaveBeenNthCalledWith(2, hit);
  });

  test("reclaims focus on a surviving row when a live update removes the focused row", async () => {
    const a = makeHit({ id: 1, symbol: "AAA", confidence: 90 });
    const b = makeHit({ id: 2, symbol: "BBB", confidence: 80 });
    const c = makeHit({ id: 3, symbol: "CCC", confidence: 70 });
    const [hits, setHits] = createSignal([a, b, c]);
    render(() => <PatternListView hits={hits()} onSelect={vi.fn()} />);
    const rows = () =>
      within(screen.getByTestId("patterns-list")).getAllByTestId(/^patterns-list-row-/);

    rows()[1].focus();
    expect(document.activeElement).toBe(rows()[1]);
    setHits([a, c]);
    await waitFor(() => expect(document.activeElement).toHaveTextContent("CCC"));
    expect(rows()[1]).toHaveFocus();

    setHits([a]);
    await waitFor(() => expect(document.activeElement).toHaveTextContent("AAA"));
    expect(rows()[0]).toHaveFocus();
  });

  test("a live update never steals focus the user moved outside the table", async () => {
    const a = makeHit({ id: 1, symbol: "AAA", confidence: 90 });
    const b = makeHit({ id: 2, symbol: "BBB", confidence: 80 });
    const [hits, setHits] = createSignal([a, b]);
    render(() => (
      <>
        <button type="button" data-testid="outside">
          outside
        </button>
        <PatternListView hits={hits()} onSelect={vi.fn()} />
      </>
    ));
    const row = screen.getByTestId("patterns-list-row-BBB-falling_wedge-2");
    row.focus();
    const outside = screen.getByTestId("outside");
    outside.focus();
    setHits([a]);
    await Promise.resolve();
    expect(outside).toHaveFocus();
  });

  test("windows a 500-hit result: 80 mounted rows, full aria row count", async () => {
    const hits = Array.from({ length: 500 }, (_, i) =>
      makeHit({ id: i + 1, symbol: `SYM${i}`, confidence: 100 - i }),
    );
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-list");
    const mounted = () => within(table).getAllByTestId(/^patterns-list-row-/);
    // Before windowing this mounted all 500 rows x 13 columns.
    expect(mounted()).toHaveLength(80);
    expect(table).toHaveAttribute("aria-rowcount", "500");
    expect(mounted()[0]).toHaveAttribute("aria-rowindex", "1");
    expect(mounted()[79]).toHaveAttribute("aria-rowindex", "80");

    // End jumps to the last row: the transient focus index mounts it, then
    // clears so a later wheel scroll is not anchored to it.
    mounted()[0].focus();
    fireEvent.keyDown(mounted()[0], { key: "End" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-rowindex")).toBe("500"),
    );
    expect(mounted().length).toBeLessThanOrEqual(80);

    // Wheel-scrolling away must not stay anchored to the focused row: the
    // tab stop follows the viewport, so the mounted window still covers it.
    const scrollport = table.closest(".paper-tanstack-scroll") as HTMLElement;
    Object.defineProperty(scrollport, "clientHeight", { configurable: true, value: 180 });
    scrollport.scrollTop = 200 * 18;
    fireEvent.scroll(scrollport);
    await waitFor(() =>
      expect(
        mounted().some((row) => row.getAttribute("aria-rowindex") === "201"),
      ).toBe(true),
    );
    const tabStops = mounted().filter((row) => row.tabIndex === 0);
    expect(tabStops).toHaveLength(1);
    expect(tabStops[0]).toHaveAttribute("aria-rowindex", "201");
    expect(mounted().length).toBeLessThanOrEqual(80);
  });

  test("renders the dense table with one row per hit and all columns", () => {
    const hits = [makeHit({ id: 1, symbol: "AAA" }), makeHit({ id: 2, symbol: "BBB" })];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-list");
    expect(table).toBeInTheDocument();
    for (const header of ["Symbol", "Pattern", "Dir", "Status", "Q", "52W gap %", "Pos %", "Age", "Price", "Chg %"]) {
      expect(within(table).getAllByText(header).length).toBeGreaterThanOrEqual(1);
    }
    expect(within(table).getAllByText(/Score/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("patterns-list-row-AAA-falling_wedge-1")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-row-BBB-falling_wedge-2")).toBeInTheDocument();
  });

  test("exposes a vertical and horizontal scroll region with a cue and sticky symbol column", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const region = screen.getByTestId("patterns-list-scroll-region");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute(
      "aria-label",
      "Pattern list, scroll vertically for more rows and sideways for more columns",
    );
    expect(region).toHaveAttribute("data-scroll", "vertical");
    expect(region.className).toContain("overflow-x-auto");
    // The table's scrollport owns vertical overflow (and the virtual window).
    expect(region.className).toContain("overflow-y-hidden");
    expect(region.className).toContain("[&_td:first-of-type]:sticky");
    expect(region).toContainElement(screen.getByTestId("patterns-list"));
    // The surrounding region keeps its name while the table gets its own.
    expect(screen.getByTestId("patterns-list")).toHaveAttribute(
      "aria-label",
      "Pattern results, list",
    );
    const cue = screen.getByTestId("patterns-list-scroll-cue");
    expect(cue).toHaveTextContent("Scroll sideways →");
    expect(cue.className).toContain("md:hidden");
    expect(region).not.toContainElement(cue);
  });

  test("opens index members from a broad-index row", async () => {
    const onShowMembers = vi.fn();
    render(() =>       <PatternListView
        hits={[makeHit({ id: 9, symbol: "NIFTY" })]}
        onSelect={vi.fn()}
        onShowMembers={onShowMembers}
      />);

    fireEvent.click(screen.getByTestId("patterns-list-members-NIFTY"));
    expect(onShowMembers).toHaveBeenCalledWith("NIFTY");
  });

  test("Score header clarifies it is pattern-fit, not breakout conviction", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const header = screen.getByText("Score");
    expect(header.getAttribute("title")).toBe(
      "Pattern-fit confidence (geometry fit, R², volume) — not breakout conviction.",
    );
  });

  test("seeds its sort from the rail sort (range_pos → Pos % desc)", () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA", range_pos: 10, confidence: 99 }),
      makeHit({ id: 2, symbol: "BBB", range_pos: 90, confidence: 50 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} sort="range_pos" />);
    const rows = within(screen.getByTestId("patterns-list")).getAllByTestId(/^patterns-list-row-/);
    expect(rows.map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-list-row-BBB-falling_wedge-2",
      "patterns-list-row-AAA-falling_wedge-1",
    ]);
  });

  test("re-seeds when the rail sort changes after mount", () => {
    const [sort, setSort] = createSignal("range_pos");
    const hits = [
      makeHit({ id: 1, symbol: "AAA", range_pos: 10, bars_ago: 1, confidence: 50 }),
      makeHit({ id: 2, symbol: "BBB", range_pos: 90, bars_ago: 9, confidence: 60 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} sort={sort()} />);
    const firstRow = () =>
      within(screen.getByTestId("patterns-list"))
        .getAllByTestId(/^patterns-list-row-/)[0]
        .getAttribute("data-testid");

    expect(firstRow()).toBe("patterns-list-row-BBB-falling_wedge-2");
    setSort("newest");
    expect(firstRow()).toBe("patterns-list-row-AAA-falling_wedge-1");
  });

  test("defaults to confidence desc (highest first)", () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA", confidence: 40 }),
      makeHit({ id: 2, symbol: "BBB", confidence: 95 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const rows = within(screen.getByTestId("patterns-list")).getAllByTestId(/^patterns-list-row-/);
    expect(rows.map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-list-row-BBB-falling_wedge-2",
      "patterns-list-row-AAA-falling_wedge-1",
    ]);
  });

  test("formats price, change, gap and badges", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");
    expect(within(row).getByText("Falling Wedge")).toBeInTheDocument();
    expect(within(row).getByText("₹115.20")).toBeInTheDocument();
    expect(within(row).getByText("+2.50%")).toBeInTheDocument();
    expect(within(row).getByText("13.4%")).toBeInTheDocument();
    expect(within(row).getByText("CONFIRMED")).toBeInTheDocument();
    // Direction is a glyph (canonical value in title + sr-only text, never
    // aria-label on the generic element); quality is a letter.
    const dir = within(row).getByText("▲");
    expect(dir.parentElement?.getAttribute("title")).toBe("Bullish");
    expect(dir.parentElement).not.toHaveAttribute("aria-label");
    expect(dir.parentElement?.querySelector(".sr-only")).toHaveTextContent("Bullish");
    expect(dir.parentElement?.getAttribute("style") ?? "").toContain("var(--ui-badge-positive-text)");
    const quality = within(row).getByTestId("patterns-quality-strong");
    expect(quality).toHaveTextContent("S");
    expect(quality.getAttribute("title")).toMatch(/Strong/);
    expect(quality).not.toHaveAttribute("aria-label");
    expect(quality.querySelector(".sr-only")).toHaveTextContent("Strong");
  });

  test("renders bearish and neutral direction glyphs with the value in title/sr-only text", () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA", direction: "bearish" }),
      makeHit({ id: 2, symbol: "BBB", direction: "neutral" }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const bear = within(screen.getByTestId("patterns-list-row-AAA-falling_wedge-1")).getByText("▼");
    expect(bear.parentElement?.getAttribute("title")).toBe("Bearish");
    expect(bear.parentElement).not.toHaveAttribute("aria-label");
    expect(bear.parentElement?.querySelector(".sr-only")).toHaveTextContent("Bearish");
    // Badge-text ink, not the raw NEGATIVE anchor (4.48:1 on the active-row tint).
    expect(bear.parentElement?.getAttribute("style") ?? "").toContain("var(--ui-badge-negative-text)");
    const neutral = within(screen.getByTestId("patterns-list-row-BBB-falling_wedge-2")).getByText("◆");
    expect(neutral.parentElement?.getAttribute("title")).toBe("Neutral");
    expect(neutral.parentElement).not.toHaveAttribute("aria-label");
    expect(neutral.parentElement?.querySelector(".sr-only")).toHaveTextContent("Neutral");
    expect(neutral.parentElement?.getAttribute("style") ?? "").toContain("var(--ui-badge-muted-text)");
  });

  test("renders quality letters for every tier with the tier in the title", () => {
    const hits = (["textbook", "strong", "fair", "marginal"] as const).map((q, i) =>
      makeHit({ id: i + 1, symbol: `S${i}`, quality: q }),
    );
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);
    const expected: Array<[string, string]> = [
      ["textbook", "T"],
      ["strong", "S"],
      ["fair", "F"],
      ["marginal", "M"],
    ];
    for (const [tier, letter] of expected) {
      const el = screen.getByTestId(`patterns-quality-${tier}`);
      expect(el).toHaveTextContent(letter);
      expect(el.getAttribute("title")).toMatch(new RegExp(tier.charAt(0).toUpperCase() + tier.slice(1)));
    }
  });

  test("shows — for a missing day change and 52W gap, never the pattern-window move", () => {
    render(() =>       <PatternListView
        hits={[makeHit({ day_change_pct: null, last_close: null, to_52w_high: null })]}
        onSelect={vi.fn()}
      />);
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");
    expect(within(row).queryByText("+12.60%")).not.toBeInTheDocument();
    expect(within(row).getByText("₹112.60")).toBeInTheDocument();
    expect(within(row).getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  test("renders the To trigger column verbatim from pct_to_trigger (signed %, null/missing —)", () => {
    render(() =>       <PatternListView
        hits={[
          makeHit({ pattern_id: "consolidation", base_days: 80, id: 1, symbol: "AAA", pct_to_trigger: 4.5 }),
          makeHit({ pattern_id: "consolidation", base_days: 80, id: 2, symbol: "BBB", pct_to_trigger: -4.5 }),
          makeHit({ pattern_id: "consolidation", base_days: 80, id: 3, symbol: "CCC", pct_to_trigger: null }),
          // Field-only rendering: a non-base hit's pct_to_trigger still shows.
          makeHit({ id: 4, symbol: "DDD", pct_to_trigger: 7.8 }),
          makeHit({ pattern_id: "consolidation", base_days: 80, id: 5, symbol: "EEE" }), // field absent
        ]}
        onSelect={vi.fn()}
      />);
    const table = screen.getByTestId("patterns-list");
    expect(within(table).getByText("To trigger")).toBeInTheDocument();
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim() ?? "");
    const triggerIdx = headers.findIndex((h) => h.startsWith("To trigger"));
    expect(triggerIdx).toBeGreaterThanOrEqual(0);
    const col = (rowId: string) => {
      const cells = within(screen.getByTestId(rowId)).getAllByRole("cell");
      return cells[triggerIdx];
    };
    expect(within(col("patterns-list-row-AAA-consolidation-1")).getByText("+4.5%")).toBeInTheDocument();
    expect(within(col("patterns-list-row-BBB-consolidation-2")).getByText("−4.5%")).toBeInTheDocument();
    expect(within(col("patterns-list-row-CCC-consolidation-3")).getByText("—")).toBeInTheDocument();
    expect(within(col("patterns-list-row-DDD-falling_wedge-4")).getByText("+7.8%")).toBeInTheDocument();
    expect(within(col("patterns-list-row-EEE-consolidation-5")).getByText("—")).toBeInTheDocument();
  });

  test("clicking a row selects that hit", async () => {
    const onSelect = vi.fn();
    const hits = [makeHit({ id: 1, symbol: "AAA" }), makeHit({ id: 2, symbol: "BBB" })];
    render(() => <PatternListView hits={hits} onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId("patterns-list-row-BBB-falling_wedge-2"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(hits[1]);
  });

  test("shows the F&O badge for tagged rows only; an ETF tag is tolerated without a badge", () => {
    const hits = [
      makeHit({ id: 1, symbol: "AAA", tags: ["F&O"] } as unknown as Partial<PatternHitDTO>),
      makeHit({ id: 2, symbol: "BBB" }),
      makeHit({ id: 3, symbol: "CCC", tags: ["ETF"] } as unknown as Partial<PatternHitDTO>),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);

    expect(screen.getByTestId("patterns-list-tag-fno-AAA")).toHaveTextContent("F&O");
    expect(screen.queryByTestId("patterns-list-tag-fno-BBB")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list-tag-fno-CCC")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("patterns-list-row-CCC-falling_wedge-3")).queryByText("ETF"),
    ).not.toBeInTheDocument();

    expect(screen.getByTestId("symbol-options-AAA")).toBeInTheDocument();
    expect(screen.queryByTestId("symbol-options-BBB")).not.toBeInTheDocument();
    expect(screen.queryByTestId("symbol-options-CCC")).not.toBeInTheDocument();
  });

  test("numeric columns are mono, tabular and right-aligned", () => {
    render(() => (
      <PatternListView
        hits={[makeHit({ pattern_id: "consolidation", base_days: 80, range_pos: 88 })]}
        onSelect={vi.fn()}
      />
    ));
    // Resolve by header text, not index: adding a column must not silently
    // re-point these assertions at the wrong cell.
    const table = screen.getByTestId("patterns-list");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.trim() ?? "");
    const cells = within(screen.getByTestId("patterns-list-row-IRCON-consolidation-1")).getAllByRole(
      "cell",
    );
    const numeric: Array<[string, string]> = [
      ["Score", "78.4%"],
      ["52W gap %", "13.4%"],
      ["Pos %", "88%"],
      ["Age", "just formed · 2d"],
      ["Price", "₹115.20"],
      ["Chg %", "+2.50%"],
    ];
    for (const [header, text] of numeric) {
      const index = headers.findIndex((h) => h.startsWith(header));
      expect(index, `column ${header} not found in ${headers.join("|")}`).toBeGreaterThanOrEqual(0);
      const value = within(cells[index]).getByText(text);
      expect(value.className).toContain("font-mono");
      expect(value.className).toContain("tabular-nums");
      expect(value.className).toContain("text-right");
    }
  });

  test("Pos % shows — for a reversal (including legacy 0.0) and the real % for a base", () => {
    render(() => (
      <PatternListView
        hits={[
          makeHit({ id: 1, symbol: "REV", range_pos: 0 }),
          makeHit({ id: 2, symbol: "BASE", pattern_id: "consolidation", base_days: 80, range_pos: 62 }),
        ]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-list-pos-REV")).toHaveTextContent("—");
    expect(screen.getByTestId("patterns-list-pos-BASE")).toHaveTextContent("62%");
  });

  test("renders a neutral no-candles marker in the symbol cell when candles are missing", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const marker = screen.getByTestId("patterns-list-no-chart-IRCON");
    expect(marker).toHaveTextContent("No candles");
    expect(marker.getAttribute("title")).toMatch(/No candle data/);
    expect(marker.getAttribute("title")).not.toMatch(/failed to load/i);
  });

  test("omits the No chart badge when candles are present", () => {
    render(() => (
      <PatternListView
        hits={[makeHit({ candles: [{ t: "2026-09-26", o: 1, h: 1, l: 1, c: 1, v: 1 }] })]}
        onSelect={vi.fn()}
      />
    ));
    expect(screen.queryByTestId("patterns-list-no-chart-IRCON")).not.toBeInTheDocument();
  });

  test("renders — without a fabricated letter when quality is missing or unknown", () => {
    render(() => (
      <PatternListView
        hits={[makeHit({ id: 1, symbol: "MISS", quality: null }), makeHit({ id: 2, symbol: "UNK", quality: "sideways" })]}
        onSelect={vi.fn()}
      />
    ));
    const miss = screen.getByTestId("patterns-quality-unknown");
    expect(miss).toHaveTextContent("—");
    expect(miss).not.toHaveTextContent("U");
    const unk = screen.getByTestId("patterns-quality-sideways");
    expect(unk).toHaveTextContent("—");
  });

  test("text and badge columns keep their alignment", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const cells = within(screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1")).getAllByRole(
      "cell",
    );
    expect(within(cells[1]).getByText("Falling Wedge").className).toContain("text-left");
    expect(cells[1].className).toContain("text-left");
    const table = screen.getByTestId("patterns-list");
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent?.trim() ?? "");
    for (const name of ["Dir", "Status", "Q"]) {
      const index = headers.findIndex((h) => h.startsWith(name));
      expect(index).toBeGreaterThanOrEqual(0);
      expect(cells[index].className).toContain("text-center");
    }
    expect(screen.getByTestId("patterns-status-confirmed")).toHaveTextContent("CONFIRMED");
  });

  test("keeps rows at the 24px h-6 contract", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-list");
    const rowH = parseFloat(table.style.getPropertyValue("--tbl-row-h"));
    expect(rowH).toBeLessThanOrEqual(24);
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");
    for (const cell of within(row).getAllByRole("cell")) {
      for (const el of [cell, ...Array.from(cell.querySelectorAll("*"))]) {
        const cls = el.className?.toString() ?? "";
        expect(cls).not.toMatch(/(?:^|\s)(?:py-[2-9]|p-[2-9]|my-[2-9])/);
      }
    }
  });

  test("wide container keeps BO and Dir; narrow hides them and widening restores them", () => {
    stubListResizeObserver();
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);

    emitListWidth(1200);
    let headers = headerTexts();
    expect(headers.some((h) => h.includes("BO"))).toBe(true);
    expect(headers.some((h) => h.startsWith("Dir"))).toBe(true);
    expect(headers.some((h) => h.startsWith("Status"))).toBe(true);

    // The 678px desk panel: through-Status was 702px with BO+DIR, 606px without.
    emitListWidth(678);
    headers = headerTexts();
    expect(headers.some((h) => h.includes("BO"))).toBe(false);
    expect(headers.some((h) => h.startsWith("Dir"))).toBe(false);
    expect(headers.some((h) => h.startsWith("Status"))).toBe(true);
    expect(headers.some((h) => h.startsWith("Symbol"))).toBe(true);
    expect(screen.getByTestId("patterns-status-confirmed")).toBeInTheDocument();
    expect(screen.queryByText("▲")).not.toBeInTheDocument();

    emitListWidth(1200);
    headers = headerTexts();
    expect(headers.some((h) => h.includes("BO"))).toBe(true);
    expect(headers.some((h) => h.startsWith("Dir"))).toBe(true);
  });

  test("breakout sort still orders rows when BO is hidden at narrow width", () => {
    stubListResizeObserver();
    const hits = [
      makeHit({ id: 1, symbol: "AAA", confidence: 90, breakout_score: 10 }),
      makeHit({ id: 2, symbol: "BBB", confidence: 60, breakout_score: 80 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} sort="breakout" />);
    emitListWidth(678);

    expect(headerTexts().some((h) => h.includes("BO"))).toBe(false);
    const rows = within(screen.getByTestId("patterns-list")).getAllByTestId(/^patterns-list-row-/);
    expect(rows.map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-list-row-BBB-falling_wedge-2",
      "patterns-list-row-AAA-falling_wedge-1",
    ]);
  });

  test("compact and micro containers shrink the primary columns and truncate the status badge", () => {
    stubListResizeObserver();
    const { container } = render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const symbolCell = () =>
      container.querySelector('[id^="paper-tanstack-cell-symbol-"]') as HTMLElement;

    emitListWidth(580);
    expect(headerTexts().some((h) => h.includes("BO"))).toBe(false);
    expect(headerTexts().some((h) => h.startsWith("Status"))).toBe(true);
    expect(symbolCell().style.width).toBe("200px");
    let badge = screen.getByTestId("patterns-status-confirmed");
    expect(badge.getAttribute("title")).toContain("CONFIRMED");

    emitListWidth(500);
    expect(headerTexts().some((h) => h.includes("BO"))).toBe(false);
    expect(headerTexts().some((h) => h.startsWith("Dir"))).toBe(false);
    expect(headerTexts().some((h) => h.startsWith("Status"))).toBe(true);
    expect(symbolCell().style.width).toBe("176px");
    badge = screen.getByTestId("patterns-status-confirmed");
    expect(badge).toHaveTextContent("CONFIRMED");
    // Full label stays available on hover when the pill ellipsises.
    expect(badge.getAttribute("title")).toContain("CONFIRMED");
    expect(badge.parentElement?.className).toContain("overflow-hidden");
    expect(badge.parentElement?.className).toContain("[&>span>span]:truncate");
  });

  test("micro symbol cell opens the in-app chart from the symbol text and keeps TradingView on the ↗ icon", () => {
    stubListResizeObserver();
    const onSymbolOpen = vi.fn();
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} onSymbolOpen={onSymbolOpen} />);
    emitListWidth(500);

    const text = screen.getByTestId("patterns-list-tv-IRCON");
    // The symbol body is the in-app action, not an external TradingView link.
    expect(text.tagName).toBe("BUTTON");
    expect(text).not.toHaveAttribute("href");
    expect(text).toHaveAccessibleName("Open IRCON chart");
    // A truncated symbol still names itself on hover.
    const label = within(text).getByTitle("IRCON");
    expect(label).toHaveAttribute("title", "IRCON");
    // The text keeps a width floor instead of collapsing to 0px.
    expect(text.parentElement?.parentElement?.style.minWidth).toBe("3.5ch");

    fireEvent.click(text);
    expect(onSymbolOpen).toHaveBeenCalledWith("IRCON");

    const tv = screen.getByTestId("symbol-tv-IRCON");
    expect(tv.tagName).toBe("A");
    expect(tv).toHaveAttribute("href", "https://www.tradingview.com/chart/?symbol=NSE%3AIRCON");
  });

  test("micro symbol cell caps trailing badges and secondary actions into one +N menu", () => {
    stubListResizeObserver();
    const onShowMembers = vi.fn();
    const onSymbolOpen = vi.fn();
    const onChartPrefetch = vi.fn();
    render(() => (
      <PatternListView
        hits={[makeHit({ symbol: "NIFTY", tags: ["F&O"] } as unknown as Partial<PatternHitDTO>)]}
        onSelect={vi.fn()}
        onShowMembers={onShowMembers}
        onSymbolOpen={onSymbolOpen}
        onChartPrefetch={onChartPrefetch}
      />
    ));
    emitListWidth(500);

    // One tag stays in the cell; everything secondary collapses into +N.
    expect(screen.getByTestId("patterns-list-tag-fno-NIFTY")).toHaveTextContent("F&O");
    const more = screen.getByTestId("patterns-list-symbol-more-NIFTY");
    // copy + chart + options + no candles + members
    expect(more).toHaveTextContent("+5");
    const details = more.closest("details") as HTMLElement;
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByTestId("patterns-list-no-chart-NIFTY")).toBeInTheDocument();
    expect(within(details).getByTestId("patterns-list-members-NIFTY")).toBeInTheDocument();
    expect(within(details).getByTestId("symbol-copy-NIFTY")).toBeInTheDocument();
    expect(within(details).getByTestId("symbol-options-NIFTY")).toBeInTheDocument();

    const chart = within(details).getByTestId("patterns-list-chart-NIFTY");
    fireEvent.mouseEnter(chart);
    expect(onChartPrefetch).toHaveBeenCalledWith("NIFTY");
    fireEvent.click(chart);
    expect(onSymbolOpen).toHaveBeenCalledWith("NIFTY");
    fireEvent.click(within(details).getByTestId("patterns-list-members-NIFTY"));
    expect(onShowMembers).toHaveBeenCalledWith("NIFTY");
  });

  test("crafted row: every cell shows the formatted payload value, TF label and IST age tooltip", () => {
    const probe = makeHit({
      id: 987654,
      symbol: "ZZPRO",
      name: "Zzprobe Distinctive Co Ltd",
      timeframe: "15m",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      direction: "bearish",
      status: "forming",
      quality: "textbook",
      confidence: 87.346,
      end_date: "2026-09-26T04:05:00Z",
      display_status: "armed",
      trigger_upper: 2567.891,
      trigger_lower: 2109.876,
      pct_to_trigger: -7.654,
      bars_ago: 3,
      base_days: 97,
      range_pct: 12.26,
      range_pos: 68.4,
      to_52w_high: -4.26,
      breakout_score: 91.234,
      last_close: 2345.6789,
      day_change_pct: -3.4567,
    });
    render(() => <PatternListView hits={[probe]} onSelect={vi.fn()} />);
    const row = screen.getByTestId("patterns-list-row-ZZPRO-consolidation-987654");
    expect(within(row).getByText("ZZPRO")).toBeInTheDocument();
    const tf = screen.getByTestId("patterns-list-tf-ZZPRO");
    expect(tf).toHaveTextContent("15m");
    expect(tf).toHaveAttribute("title", "15m");
    expect(within(row).getByText("Consolidation")).toBeInTheDocument();
    expect(within(row).getByText("87.3%")).toBeInTheDocument();
    expect(within(row).getByText("91.2")).toBeInTheDocument();
    expect(row.textContent).toContain("▼");
    expect(row.textContent).toContain("Bearish");
    expect(within(row).getByText("FORMED · WAITING")).toBeInTheDocument();
    // Freshness dot (3 bars = recent/amber) before the pattern name, with
    // the bucket sentence as sr-only text; the dot itself is aria-hidden.
    const dot = screen.getByTestId("patterns-list-freshness-ZZPRO");
    expect(dot).toHaveAttribute("data-freshness", "recent");
    expect(dot).toHaveTextContent("formed 3 bars ago");
    expect(dot.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(dot.querySelector(".sr-only")).toHaveTextContent("formed 3 bars ago");
    const quality = screen.getByTestId("patterns-quality-textbook");
    expect(quality.textContent).toContain("T");
    expect(quality.getAttribute("title")).toContain("Textbook");
    expect(within(row).getByText("-4.3%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-pos-ZZPRO")).toHaveTextContent("68%");
    // Bucket text is primary; 04:05Z (09:35 IST) stays in the age tooltip.
    // The age cell carries the formed verb (>2 bars is no longer bare); the
    // freshness dot's sr-only twin reads the same sentence, so the title
    // attribute disambiguates the visible cell.
    const age = row.querySelector('[title^="Pattern completed"]');
    expect(age?.textContent?.trim()).toBe("formed 3 bars ago");
    expect(age?.getAttribute("title")).toBe(
      "Pattern completed 26 Sep, 09:35 — 3 15m bars before the latest scanned bar",
    );
    expect(within(row).getByText("₹2345.68")).toBeInTheDocument();
    expect(within(row).getByText("-3.46%")).toBeInTheDocument();
    expect(within(row).getByText("−7.7%")).toBeInTheDocument();
    expect(row.textContent).not.toContain("2026-09-26T04:05");
    expect(row.textContent).not.toContain("2345.6789");
    expect(row.textContent).not.toContain("87.346");
  });

  test("fresh armed, still-forming and stale rows are glanceably distinct", () => {
    const hits = [
      // Formed base awaiting trigger on the latest bar: FORMED pill + fresh dot.
      makeHit({ id: 1, symbol: "ARMEDFRESH", timeframe: "15m", status: "forming", display_status: "armed", bars_ago: 0, confidence: 90 }),
      // Still developing on the latest bar: FORMING pill + "forming now" age.
      makeHit({ id: 2, symbol: "STILLFORM", timeframe: "15m", status: "forming", bars_ago: 0, confidence: 80 }),
      // Old confirmed pattern: stale dot + plain age bucket.
      makeHit({ id: 3, symbol: "STALEONE", timeframe: "15m", status: "confirmed", bars_ago: 129, confidence: 70 }),
      // Fresh but failed: muted failed dot + "failed · N", never fresh wording.
      makeHit({ id: 4, symbol: "FAILEDFRESH", timeframe: "1D", status: "failed", bars_ago: 2, confidence: 60 }),
      // Still forming well past the fresh bucket: the Age cell alone must
      // say so ("forming · N ago"), not the bare neutral bucket.
      makeHit({ id: 5, symbol: "FORMINGOLD", timeframe: "15m", status: "forming", bars_ago: 42, confidence: 50 }),
    ];
    render(() => <PatternListView hits={hits} onSelect={vi.fn()} />);

    const armedRow = screen.getByTestId("patterns-list-row-ARMEDFRESH-falling_wedge-1");
    expect(within(armedRow).getByText("FORMED · WAITING")).toBeInTheDocument();
    // Age cell + dot sr-only text both carry the bucket sentence.
    expect(within(armedRow).getAllByText("just formed").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("patterns-list-freshness-ARMEDFRESH")).toHaveAttribute("data-freshness", "fresh");

    const formingRow = screen.getByTestId("patterns-list-row-STILLFORM-falling_wedge-2");
    expect(within(formingRow).getByText("FORMING")).toBeInTheDocument();
    expect(within(formingRow).getAllByText("forming now").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("patterns-list-freshness-STILLFORM")).toHaveAttribute("data-freshness", "fresh");
    expect(screen.getByTestId("patterns-list-freshness-STILLFORM")).toHaveTextContent("forming now");

    const staleRow = screen.getByTestId("patterns-list-row-STALEONE-falling_wedge-3");
    // Age cell + dot sr-only both read "formed 129 bars ago" — never bare.
    expect(within(staleRow).getAllByText("formed 129 bars ago").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("patterns-list-freshness-STALEONE")).toHaveAttribute("data-freshness", "stale");
    expect(screen.getByTestId("patterns-list-freshness-STALEONE")).toHaveTextContent("formed 129 bars ago");

    const failedRow = screen.getByTestId("patterns-list-row-FAILEDFRESH-falling_wedge-4");
    expect(within(failedRow).getByText("failed · 2d")).toBeInTheDocument();
    expect(failedRow.textContent).not.toContain("just formed");
    expect(screen.getByTestId("patterns-list-freshness-FAILEDFRESH")).toHaveAttribute("data-freshness", "failed");
    expect(screen.getByTestId("patterns-list-freshness-FAILEDFRESH")).toHaveTextContent("failed 2 days ago");
    expect(within(failedRow).getByText("failed · 2d").getAttribute("title")).toContain("Pattern failed");

    const formingOldRow = screen.getByTestId("patterns-list-row-FORMINGOLD-falling_wedge-5");
    expect(within(formingOldRow).getByText("forming · 42 bars ago")).toBeInTheDocument();
    expect(formingOldRow.textContent).not.toContain("formed 42 bars ago");
  });

  test("list row anatomy matches the shared card spec (status, % confidence, price/change, fixed numeric cells)", () => {
    render(() => <PatternListView hits={[makeHit()]} onSelect={vi.fn()} />);
    const row = screen.getByTestId("patterns-list-row-IRCON-falling_wedge-1");
    expect(within(row).getByText("CONFIRMED")).toBeInTheDocument();
    expect(within(row).getByText("78.4%")).toBeInTheDocument();
    expect(within(row).getByText("₹115.20")).toBeInTheDocument();
    expect(within(row).getByText("+2.50%")).toBeInTheDocument();
    for (const text of ["78.4%", "₹115.20", "+2.50%"]) {
      const cell = within(row).getByText(text);
      expect(cell.className).toContain("tabular-nums");
      expect(cell.className).toContain("whitespace-nowrap");
      expect(cell.className).toContain("text-right");
    }
  });

  test("a null bars_ago row renders an unknown age, never fresh", () => {
    render(() => (
      <PatternListView hits={[makeHit({ id: 5, symbol: "UNKNOWNONE", bars_ago: null, confidence: 40 })]} onSelect={vi.fn()} />
    ));
    const row = screen.getByTestId("patterns-list-row-UNKNOWNONE-falling_wedge-5");
    const dot = screen.getByTestId("patterns-list-freshness-UNKNOWNONE");
    expect(dot).toHaveAttribute("data-freshness", "unknown");
    expect(dot).toHaveTextContent("formation time unknown");
    const age = row.querySelector('[title="Pattern age unavailable"]');
    expect(age).not.toBeNull();
    expect(age?.textContent?.trim()).toBe("—");
  });
});
