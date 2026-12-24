// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within, fireEvent, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternHitDTO } from "@/types/chartPatterns";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import {
  matrixRenderStats,
  matrixRenderStatsReset,
  PatternSymbolMatrix,
} from "./PatternSymbolMatrix";
import type { MatrixCell, PatternMatrixRow } from "./symbolMatrix";

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: null,
    timeframe: "1D",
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
    breakout_level: 110,
    target: 125,
    stop: 98,
    rr: 2,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

function makeCell(overrides: Partial<MatrixCell> = {}): MatrixCell {
  return {
    direction: "bullish",
    status: "confirmed",
    count: 1,
    confidence: 80,
    patterns: ["Double Bottom"],
    best_id: 1,
    ...overrides,
  };
}

function makeRow(overrides: Partial<PatternMatrixRow> = {}): PatternMatrixRow {
  return {
    symbol: "AAA",
    name: null,
    ltp: 100,
    day_change_pct: 1,
    timeframes: { "1D": makeCell() },
    hits: [],
    best: null,
    hit_count: 0,
    ...overrides,
  };
}

function fixtureRows() {
  const hit5m = makeHit({
    id: 11,
    symbol: "AAA",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    direction: "bullish",
    status: "confirmed",
    confidence: 82.5,
    breakout_score: 73.4,
    range_pos: 88,
  });
  const hit1d = makeHit({
    id: 12,
    symbol: "AAA",
    timeframe: "1D",
    pattern_id: "head_shoulders",
    pattern_name: "Head and Shoulders",
    direction: "bearish",
    status: "forming",
    confidence: 55,
    breakout_score: null,
  });
  const hit1w = makeHit({
    id: 21,
    symbol: "BBB",
    timeframe: "1W",
    pattern_id: "ascending_triangle",
    pattern_name: "Ascending Triangle",
    direction: "bullish",
    status: "confirmed",
    confidence: 66.4,
    breakout_score: 41.6,
    range_pos: 61.7,
  });

  const rowA = makeRow({
    symbol: "AAA",
    name: "Alpha Industries Ltd.",
    ltp: 1234.5,
    day_change_pct: 2.5,
    hits: [hit1d, hit5m],
    best: hit5m,
    hit_count: 2,
    timeframes: {
      "5m": makeCell({
        confidence: 82.5,
        patterns: ["Double Bottom"],
        best_id: 11,
      }),
      "1D": makeCell({
        direction: "bearish",
        status: "forming",
        confidence: 55,
        patterns: ["Head and Shoulders"],
        best_id: 12,
      }),
    },
  });

  const rowB = makeRow({
    symbol: "BBB",
    name: null,
    ltp: null,
    day_change_pct: null,
    hits: [hit1w],
    best: hit1w,
    hit_count: 1,
    timeframes: {
      "1W": makeCell({
        confidence: 66.4,
        patterns: ["Ascending Triangle"],
        best_id: 21,
      }),
    },
  });

  return { hit5m, hit1d, hit1w, rowA, rowB };
}


describe("PatternSymbolMatrix", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("copies the display symbol from a matrix row without opening its chart", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSymbolOpen = vi.fn();
    const { rowA } = fixtureRows();
    const row = { ...rowA, symbol: "NSE:RELIANCE" };
    render(() => <PatternSymbolMatrix
        rows={[row]}
        timeframes={["1D"]}
        onSelect={vi.fn()}
        onSymbolOpen={onSymbolOpen}
      />);

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy).toHaveAttribute("aria-label", "Copy RELIANCE");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(onSymbolOpen).not.toHaveBeenCalled();
  });

  test("symbol column is wide enough for symbol + copy/chart/options + row badges", () => {
    // Dense padding 12px. Worst stack (options icon + members + No-chart
    // badge) is ~152px before the symbol text; at 160px the text got ~0px.
    // 228px leaves ≥70px for a common symbol such as IRCON on a No-chart row.
    const { container } = render(() => (
      <PatternSymbolMatrix rows={[fixtureRows().rowA]} timeframes={["1D"]} onSelect={vi.fn()} />
    ));
    const cell = container.querySelector('[id^="paper-tanstack-cell-symbol-"]');
    expect(cell).not.toBeNull();
    expect((cell as HTMLElement).style.width).toBe("228px");
  });

  test("symbol text is non-shrinking so common symbols render fully beside the icon cluster", () => {
    render(() => <PatternSymbolMatrix rows={[fixtureRows().rowA]} timeframes={["1D"]} onSelect={vi.fn()} />);
    const wrap = screen.getByTestId("patterns-matrix-tv-AAA-wrap");
    expect(wrap.className).toContain("shrink-0");
    expect(wrap.className).not.toContain("flex-1");
    const link = screen.getByTestId("patterns-matrix-tv-AAA");
    expect(link.textContent).toBe("AAA");
    const text = link.querySelector("span");
    expect(text?.textContent).toBe("AAA");
    expect(text?.className).toContain("min-w-[36px]");
  });

  test("marks the row whose symbol is docked in the chart for sight and AT", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix
        rows={[rowA, rowB]}
        timeframes={["1D", "5m", "1W"]}
        onSelect={vi.fn()}
        activeSymbol={rowB.symbol}
      />);
    const active = screen.getByTestId(`patterns-matrix-row-${rowB.symbol}`);
    // data-active stays for the visual contract; aria-current announces it.
    expect(active).toHaveAttribute("data-active", "true");
    expect(active).toHaveAttribute("aria-current", "true");
    const idle = screen.getByTestId(`patterns-matrix-row-${rowA.symbol}`);
    expect(idle).not.toHaveAttribute("data-active");
    expect(idle).not.toHaveAttribute("aria-current");
  });

  test("keeps one row in the tab order and moves it with arrow/Home/End", async () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix
        rows={[rowA, rowB]}
        timeframes={["1D", "5m", "1W"]}
        onSelect={vi.fn()}
      />);
    const rows = () => screen.getAllByTestId(/patterns-matrix-row-/);
    expect(rows().map((row) => row.tabIndex)).toEqual([0, -1]);

    rows()[0].focus();
    fireEvent.keyDown(rows()[0], { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
    expect(rows().map((row) => row.tabIndex)).toEqual([-1, 0]);

    fireEvent.keyDown(rows()[1], { key: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[0]));

    fireEvent.keyDown(rows()[0], { key: "End" });
    await waitFor(() => expect(document.activeElement).toBe(rows()[1]));

    // A nested control (the pattern chip) keeps its own arrow semantics.
    const chip = within(rows()[0]).getAllByRole("button", { name: /^Open / })[0];
    chip.focus();
    fireEvent.keyDown(chip, { key: "ArrowDown" });
    expect(document.activeElement).toBe(chip);
  });

  test("reclaims focus on a surviving row after a live update removes the focused row", async () => {
    const { rowA, rowB } = fixtureRows();
    const rowC = makeRow({
      symbol: "CCC",
      hits: [makeHit({ id: 31, symbol: "CCC", timeframe: "1D" })],
      best: makeHit({ id: 31, symbol: "CCC", timeframe: "1D" }),
      hit_count: 1,
    });
    const [rows, setRows] = createSignal([rowA, rowB, rowC]);
    render(() => (
      <PatternSymbolMatrix rows={rows()} timeframes={["1D", "5m", "1W"]} onSelect={vi.fn()} />
    ));
    const trs = () => screen.getAllByTestId(/patterns-matrix-row-/);

    trs()[1].focus();
    expect(trs()[1]).toHaveFocus();
    setRows([rowA, rowC]);
    await waitFor(() => expect(document.activeElement).toHaveTextContent("CCC"));
    expect(trs()[1]).toHaveFocus();

    setRows([rowA]);
    await waitFor(() => expect(document.activeElement).toHaveTextContent("AAA"));
    expect(trs()[0]).toHaveFocus();
  });

  test("windows a 500-row matrix: 80 mounted rows, full aria row count", () => {
    const rows = Array.from({ length: 500 }, (_, i) => {
      const hit = makeHit({
        id: i + 1,
        symbol: `S${i}`,
        confidence: 100 - i,
        timeframe: "1D",
      });
      return makeRow({
        symbol: `S${i}`,
        hits: [hit],
        best: hit,
        hit_count: 1,
        timeframes: { "1D": makeCell({ confidence: 100 - i, best_id: hit.id }) },
      });
    });
    render(() => <PatternSymbolMatrix rows={rows} timeframes={["1D"]} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    const mounted = within(table).getAllByTestId(/patterns-matrix-row-/);
    expect(mounted).toHaveLength(80);
    expect(table).toHaveAttribute("aria-rowcount", "500");
    expect(mounted[0]).toHaveAttribute("aria-rowindex", "1");
    expect(mounted[79]).toHaveAttribute("aria-rowindex", "80");
  });

  test("active-row tint is derived from the primary token, not a hardcoded blue", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix
        rows={[rowA, rowB]}
        timeframes={["1D", "1W"]}
        onSelect={vi.fn()}
        activeSymbol={rowB.symbol}
      />);
    const style = screen.getByTestId(`patterns-matrix-row-${rowB.symbol}`).getAttribute("style") ?? "";
    expect(style).not.toContain("88, 166, 255");
    expect(style).toContain("var(--color-fin-state-selected-subtle)");
  });

  test("a clipped symbol name keeps its full text in the title", () => {
    const { rowA } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["1D"]} onSelect={vi.fn()} />);
    expect(
      within(screen.getByTestId("patterns-matrix-row-AAA")).getByTitle("Alpha Industries Ltd."),
    ).toBeInTheDocument();
  });

  test("renders one row per symbol with mapped timeframe headers", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["1D", "5m", "1W"]} onSelect={vi.fn()} />);

    const table = screen.getByTestId("patterns-symbol-matrix");
    const rows = screen.getAllByTestId(/patterns-matrix-row-/);
    expect(rows.map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-matrix-row-AAA",
      "patterns-matrix-row-BBB",
    ]);
    for (const header of ["Symbol", "LTP", "Chg %", "5m", "1D", "1W", "Score", "Patterns"]) {
      expect(within(table).getAllByText(header).length).toBeGreaterThanOrEqual(1);
    }
  });

  test("renders glyphs for cells and an em dash for missing cells", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);

    const rowAEl = screen.getByTestId("patterns-matrix-row-AAA");
    const cellsA = within(rowAEl).getAllByRole("cell");
    expect(cellsA[1]).toHaveTextContent("₹1234.50");
    expect(cellsA[2]).toHaveTextContent("+2.50%");
    expect(cellsA[3]).toHaveTextContent("▲");
    expect(within(cellsA[3]).getByTitle("1 pattern: Double Bottom")).toBeInTheDocument();
    expect(cellsA[4]).toHaveTextContent("▼");
    expect(cellsA[5]).toHaveTextContent("—");
    expect(cellsA[6]).toHaveTextContent("82.5%");
    // No base hit in the window: Pos % is dropped rather than shipped as dashes.
    expect(within(rowAEl).queryByTestId("patterns-matrix-pos-AAA")).not.toBeInTheDocument();
    expect(cellsA[7]).toHaveTextContent("Double Bottom 5m");

    const rowBEl = screen.getByTestId("patterns-matrix-row-BBB");
    const cellsB = within(rowBEl).getAllByRole("cell");
    expect(cellsB[1]).toHaveTextContent("—");
    expect(cellsB[2]).toHaveTextContent("—");
    expect(cellsB[3]).toHaveTextContent("—");
    expect(cellsB[4]).toHaveTextContent("—");
    expect(cellsB[5]).toHaveTextContent("▲");
    expect(cellsB[6]).toHaveTextContent("66.4%");
    expect(cellsB[7]).toHaveTextContent("Ascending Triangle 1W");
  });

  test("crafted row: symbol+name, two-decimal LTP, signed change, TF glyph/chip and formatted score/pos", () => {
    const hit = makeHit({
      id: 987654,
      symbol: "ZZPRO",
      name: "Zzprobe Distinctive Co Ltd",
      timeframe: "15m",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      direction: "bearish",
      status: "forming",
      confidence: 87.346,
      range_pos: 68.4,
      base_days: 97,
    });
    const row = makeRow({
      symbol: "ZZPRO",
      name: "Zzprobe Distinctive Co Ltd",
      ltp: 2345.6789,
      day_change_pct: -3.4567,
      hits: [hit],
      best: hit,
      hit_count: 1,
      timeframes: {
        "15m": makeCell({
          direction: "bearish",
          status: "forming",
          confidence: 87.346,
          patterns: ["Consolidation"],
          best_id: 987654,
        }),
      },
    });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["15m"]} onSelect={vi.fn()} />);
    const rowEl = screen.getByTestId("patterns-matrix-row-ZZPRO");
    expect(within(rowEl).getByText("ZZPRO")).toBeInTheDocument();
    expect(within(rowEl).getByText("Zzprobe Distinctive Co Ltd")).toBeInTheDocument();
    const cells = within(rowEl).getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("₹2345.68");
    expect(cells[2]).toHaveTextContent("-3.46%");
    expect(cells[3]).toHaveTextContent("▼");
    expect(cells[4]).toHaveTextContent("87.3%");
    expect(cells[5]).toHaveTextContent("68%");
    expect(cells[6]).toHaveTextContent("Consolidation 15m");
    expect(rowEl.textContent).not.toContain("2345.6789");
    expect(rowEl.textContent).not.toContain("87.346");
    expect(rowEl.textContent).not.toContain("-3.4567");
  });

  test("keeps a glyph column for a selected timeframe with no cells in any row", () => {
    const { rowA } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["5m", "15m", "1D"]} onSelect={vi.fn()} />);

    const table = screen.getByTestId("patterns-symbol-matrix");
    expect(within(table).getAllByText("15m").length).toBeGreaterThanOrEqual(1);
    const cells = within(screen.getByTestId("patterns-matrix-row-AAA")).getAllByRole("cell");
    // Symbol, LTP, Chg %, then the glyph columns in ladder order.
    expect(cells[3]).toHaveTextContent("▲");
    expect(cells[4]).toHaveTextContent("—");
    expect(cells[5]).toHaveTextContent("▼");
  });

  test("single timeframe with no matching hits still renders its column header", () => {
    const { rowA } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["15m"]} onSelect={vi.fn()} />);

    const table = screen.getByTestId("patterns-symbol-matrix");
    expect(within(table).getAllByText("15m").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("No patterns match the current filters.")).toBeInTheDocument();
  });

  test("Pos % shows the real value only when the best hit is a base", () => {
    const baseHit = makeHit({
      id: 31,
      symbol: "BASE",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      base_days: 90,
      range_pos: 62,
    });
    const reversalHit = makeHit({ id: 32, symbol: "REV", range_pos: 0 });
    const rows = [
      makeRow({ symbol: "BASE", hits: [baseHit], best: baseHit, hit_count: 1 }),
      makeRow({ symbol: "REV", hits: [reversalHit], best: reversalHit, hit_count: 1 }),
    ];
    render(() => <PatternSymbolMatrix rows={rows} timeframes={["1D"]} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-matrix-pos-BASE")).toHaveTextContent("62%");
    expect(screen.getByTestId("patterns-matrix-pos-REV")).toHaveTextContent("—");
  });

  test("drops the Pos % column when no visible row carries a base position", () => {
    // range_pos comes only from the consolidation detector; every other
    // pattern leaves it null. A window with no base hit must not ship a
    // column that is nothing but dashes.
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    expect(within(table).queryByText("Pos %")).not.toBeInTheDocument();
    expect(screen.queryByTestId(/patterns-matrix-pos-/)).not.toBeInTheDocument();
  });

  test("a non-base range_pos alone does not bring the Pos % column back", () => {
    // Reversal hits can carry a raw range_pos, but it describes no base range.
    const reversalHit = makeHit({ id: 32, symbol: "REV", range_pos: 0 });
    const row = makeRow({ symbol: "REV", hits: [reversalHit], best: reversalHit, hit_count: 1 });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["1D"]} onSelect={vi.fn()} />);
    expect(screen.queryByText("Pos %")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-pos-REV")).not.toBeInTheDocument();
  });

  test("the Pos % header explains that only consolidation bases have a position", () => {
    const baseHit = makeHit({
      id: 31,
      symbol: "BASE",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      range_pos: 62,
    });
    const row = makeRow({ symbol: "BASE", hits: [baseHit], best: baseHit, hit_count: 1 });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["1D"]} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-matrix-pos-BASE")).toHaveTextContent("62%");
    expect(screen.getByText("Pos %").getAttribute("title")).toMatch(/consolidation/i);
  });

  test("slim matrix hit without candle info renders its cell and makes no missing-candles claim", () => {
    // Slim whitelist hits never carry `candles`, so their candle state is
    // unknown — the cell renders (with its chip) and no marker claims otherwise.
    const { rowA } = fixtureRows();
    const onSelect = vi.fn();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["5m", "1D"]} onSelect={onSelect} />);
    expect(screen.getByTestId("patterns-matrix-row-AAA")).toBeInTheDocument();
    expect(screen.getByText("Double Bottom 5m")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-no-chart-AAA")).not.toBeInTheDocument();
  });

  test("pure slim hit (no candles/trendlines keys) renders its chip and selects by identity fields", () => {
    const { trendlines: _trendlines, notes: _notes, ...slimHit } = makeHit({
      id: 71,
      symbol: "SLIM",
      timeframe: "5m",
      pattern_id: "double_bottom",
      pattern_name: "Double Bottom",
    });
    const row = makeRow({ symbol: "SLIM", hits: [slimHit], best: slimHit, hit_count: 1 });
    const onSelect = vi.fn();
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["5m"]} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("Double Bottom 5m"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    const selected = onSelect.mock.calls[0][0];
    expect(selected).toMatchObject({ id: 71, symbol: "SLIM", timeframe: "5m", pattern_id: "double_bottom" });
    expect("candles" in selected).toBe(false);
    expect("trendlines" in selected).toBe(false);
  });

  test("renders a neutral no-candles marker by symbol when the enriched best hit carries empty candles", () => {
    const hit = makeHit({ id: 40, symbol: "AAA", candles: [] });
    const row = makeRow({ symbol: "AAA", hits: [hit], best: hit, hit_count: 1 });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["1D"]} onSelect={vi.fn()} />);
    const marker = screen.getByTestId("patterns-matrix-no-chart-AAA");
    expect(marker).toHaveTextContent("No candles");
    expect(marker.getAttribute("title")).toMatch(/No candle data/);
  });

  test("omits the No chart marker when the best hit has candles", () => {
    const hit = makeHit({
      id: 41,
      symbol: "CHARTED",
      candles: [{ t: "2026-02-01", o: 100, h: 110, l: 99, c: 108, v: 1000 }],
    });
    const row = makeRow({ symbol: "CHARTED", hits: [hit], best: hit, hit_count: 1 });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["1D"]} onSelect={vi.fn()} />);
    expect(screen.queryByTestId("patterns-matrix-no-chart-CHARTED")).not.toBeInTheDocument();
  });

  test("shows the options icon only for F&O-tagged rows", () => {
    const tagged = makeHit({
      id: 51,
      symbol: "AAA",
      tags: ["F&O"],
    } as unknown as Partial<PatternHitDTO>);
    const plain = makeHit({ id: 52, symbol: "BBB" });
    const rows = [
      makeRow({ symbol: "AAA", hits: [tagged], best: tagged, hit_count: 1 }),
      makeRow({ symbol: "BBB", hits: [plain], best: plain, hit_count: 1 }),
    ];
    render(() => <PatternSymbolMatrix rows={rows} timeframes={["1D"]} onSelect={vi.fn()} />);

    expect(screen.getByTestId("symbol-options-AAA")).toBeInTheDocument();
    expect(screen.queryByTestId("symbol-options-BBB")).not.toBeInTheDocument();
  });

  test("orders chips actionable-first and selects the clicked chip, not the row best", async () => {
    const onSelect = vi.fn();
    const { rowA, rowB, hit1d } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={onSelect} />);

    const rowAEl = screen.getByTestId("patterns-matrix-row-AAA");
    const patternsCell = within(rowAEl).getAllByRole("cell")[7];
    const chips = Array.from(patternsCell.querySelectorAll("button")).map((el) => el.textContent);
    expect(chips).toEqual(["Double Bottom 5m", "Head and Shoulders 1D"]);

    fireEvent.click(within(patternsCell).getByText("Head and Shoulders 1D"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(hit1d);
  });

  test("pattern chips tint by STATUS (not direction) with badge text-on-wash tokens", () => {
    // Axe flagged the raw POSITIVE ink on a 14% positive tint (CIPLA Ascending
    // Channel) below AA at 12px; the badge ink/wash pairing is the AA-cleared
    // precedent (contrast.test.ts). Chip wash/border follow status; direction
    // stays on the glyph, so colour never carries two meanings.
    const { rowA } = fixtureRows();
    const neutralHit = makeHit({
      id: 61,
      symbol: "CCC",
      direction: "neutral",
      status: "confirmed",
      pattern_name: "Ascending Channel",
      timeframe: "1D",
    });
    const neutralRow = makeRow({
      symbol: "CCC",
      hits: [neutralHit],
      best: neutralHit,
      hit_count: 1,
      timeframes: {
        "1D": makeCell({ direction: "neutral", status: "confirmed", patterns: ["Ascending Channel"], best_id: 61 }),
      },
    });
    render(() => <PatternSymbolMatrix rows={[rowA, neutralRow]} timeframes={["5m", "1D"]} onSelect={vi.fn()} />);

    const chip = (name: string) => screen.getByRole("button", { name });
    const chipStyle = (name: string) => chip(name).getAttribute("style") ?? "";
    // Bullish + confirmed → confirmed status tone (positive), not direction.
    expect(chipStyle("Open Double Bottom 5m chart")).toContain("var(--ui-badge-positive-wash)");
    expect(chipStyle("Open Double Bottom 5m chart")).toContain("var(--ui-badge-positive-text)");
    expect(chip("Open Double Bottom 5m chart")).toHaveAttribute("data-status", "confirmed");
    // Bearish + forming → forming status tone (info wash), not bearish red.
    expect(chipStyle("Open Head and Shoulders 1D chart")).toContain("var(--ui-badge-info-wash)");
    expect(chipStyle("Open Head and Shoulders 1D chart")).toContain("var(--ui-badge-info-text)");
    expect(chip("Open Head and Shoulders 1D chart")).toHaveAttribute("data-status", "forming");
    // Neutral + confirmed → confirmed status tone (positive), not neutral muted.
    expect(chipStyle("Open Ascending Channel 1D chart")).toContain("var(--ui-badge-positive-wash)");
    expect(chipStyle("Open Ascending Channel 1D chart")).toContain("var(--ui-badge-positive-text)");

    // Timeframe glyphs sit directly on the row surface (no wash), so they use
    // the badge-text ink: the raw NEGATIVE anchor is 4.48:1 on the
    // PRIMARY@12% active-row tint, badge text clears AA there and on SURFACE.
    const glyphStyle = (rowTestId: string, glyph: string) =>
      within(screen.getByTestId(rowTestId)).getByText(glyph).parentElement?.getAttribute("style") ?? "";
    expect(glyphStyle("patterns-matrix-row-AAA", "▲")).toContain("var(--ui-badge-positive-text)");
    expect(glyphStyle("patterns-matrix-row-AAA", "▼")).toContain("var(--ui-badge-negative-text)");
    expect(glyphStyle("patterns-matrix-row-CCC", "◆")).toContain("var(--ui-badge-muted-text)");

    // The glyph is decorative for AT: direction rides sr-only text, never a
    // bare ▲/▼/◆ announcement (and never aria-label on the generic span).
    const glyphEl = within(screen.getByTestId("patterns-matrix-row-AAA")).getByText("▲");
    expect(glyphEl).toHaveAttribute("aria-hidden", "true");
    expect(glyphEl.parentElement?.querySelector(".sr-only")).toHaveTextContent("Bullish");
    // Chip titles carry the canonical display-status label, not the raw status.
    expect(screen.getByRole("button", { name: "Open Double Bottom 5m chart" })).toHaveAttribute(
      "title",
      "Double Bottom 5m — CONFIRMED",
    );
    expect(screen.getByRole("button", { name: "Open Head and Shoulders 1D chart" })).toHaveAttribute(
      "title",
      "Head and Shoulders 1D — FORMING",
    );
  });

  test("matrix chips are keyboard-activatable", async () => {
    const onSelect = vi.fn();
    const { rowA, rowB, hit1d } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={onSelect} />);
    const rowAEl = screen.getByTestId("patterns-matrix-row-AAA");
    const chip = within(rowAEl).getByRole("button", {
      name: "Open Head and Shoulders 1D chart",
    });
    chip.focus();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(hit1d);
  });

  test("clicking a row selects its best hit", async () => {
    const onSelect = vi.fn();
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={onSelect} />);

    fireEvent.click(screen.getByTestId("patterns-matrix-row-BBB"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(rowB.best);
  });

  test("multi-TF row: backend best wins on a conviction tie, chips cover both TFs, click and emitted order carry it", () => {
    const onSelect = vi.fn();
    const feedHit = makeHit({
      id: 1206, symbol: "TECHM", timeframe: "1D", pattern_id: "falling_wedge",
      pattern_name: "Falling Wedge", confidence: 80, bars_ago: 1,
    });
    const backendBest = makeHit({
      id: 1299, symbol: "TECHM", timeframe: "15m", pattern_id: "consolidation",
      pattern_name: "Consolidation", confidence: 80, bars_ago: 1, range_pos: 44,
    });
    const row = makeRow({
      symbol: "TECHM",
      hits: [feedHit, backendBest],
      best: backendBest,
      hit_count: 2,
      timeframes: {
        "15m": makeCell({ confidence: 80, patterns: ["Consolidation"], best_id: 1299 }),
        "1D": makeCell({ confidence: 80, patterns: ["Falling Wedge"], best_id: 1206 }),
      },
    });
    let emitted: PatternMatrixRow[] = [];
    render(() => (
      <PatternSymbolMatrix
        rows={[row]}
        timeframes={["15m", "1D"]}
        onSelect={onSelect}
        onRowsChange={(next) => { emitted = next; }}
      />
    ));

    const rowEl = screen.getByTestId("patterns-matrix-row-TECHM");
    // Chips for every TF cell, not only the primary-TF feed hit.
    expect(within(rowEl).getByText("Consolidation 15m")).toBeInTheDocument();
    expect(within(rowEl).getByText("Falling Wedge 1D")).toBeInTheDocument();
    // Score/Pos come from the backend best (15m consolidation), and the
    // emitted (post-sort) row the dock stepper reads carries the same best.
    const cells = within(rowEl).getAllByRole("cell");
    expect(cells[5]).toHaveTextContent("80.0%");
    expect(cells[6]).toHaveTextContent("44%");
    expect(emitted).toHaveLength(1);
    expect(emitted[0].best?.id).toBe(1299);

    fireEvent.click(rowEl);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(backendBest);

    fireEvent.click(within(rowEl).getByText("Consolidation 15m"));
    expect(onSelect).toHaveBeenLastCalledWith(backendBest);
  });

  test("orders multi-hit rows by best conviction and selects that best hit", () => {
    const onSelect = vi.fn();
    const strong5m = makeHit({
      id: 1,
      symbol: "STR",
      timeframe: "5m",
      pattern_name: "Strong 5m",
      confidence: 90,
      bars_ago: 4,
      range_pos: 90,
    });
    const strong1d = makeHit({
      id: 2,
      symbol: "STR",
      timeframe: "1D",
      pattern_name: "Strong 1D",
      confidence: 40,
      bars_ago: 1,
    });
    const mid5m = makeHit({ id: 3, symbol: "MID", timeframe: "5m", pattern_name: "Mid 5m", confidence: 80 });
    const tie5m = makeHit({ id: 4, symbol: "TIE", timeframe: "5m", pattern_name: "Tie Alpha", confidence: 70, bars_ago: 1 });
    const tie1d = makeHit({ id: 5, symbol: "TIE", timeframe: "1D", pattern_name: "Tie Beta", confidence: 70, bars_ago: 1 });
    const rows = [
      makeRow({ symbol: "STR", hits: [strong5m, strong1d] }),
      makeRow({ symbol: "MID", hits: [mid5m] }),
      makeRow({ symbol: "TIE", hits: [tie5m, tie1d] }),
    ];

    render(() => <PatternSymbolMatrix rows={rows} timeframes={["5m", "1D"]} onSelect={onSelect} />);

    expect(screen.getAllByTestId(/patterns-matrix-row-/).map((el) => el.getAttribute("data-testid"))).toEqual([
      "patterns-matrix-row-STR",
      "patterns-matrix-row-MID",
      "patterns-matrix-row-TIE",
    ]);
    fireEvent.click(screen.getByTestId("patterns-matrix-row-STR"));
    expect(onSelect).toHaveBeenCalledWith(strong5m);
    const cells = within(screen.getByTestId("patterns-matrix-row-STR")).getAllByRole("cell");
    expect(cells[5]).toHaveTextContent("90.0%");
    expect(cells[6]).toHaveTextContent("Strong 5m 5m");
    expect(cells[6]).toHaveTextContent("Strong 1D 1D");
  });

  test("equal conviction keeps the first hit as best while chips still sort by status", () => {
    const onSelect = vi.fn();
    const forming = makeHit({
      id: 1,
      symbol: "TIE",
      timeframe: "5m",
      pattern_name: "Tie Alpha",
      status: "forming",
      confidence: 70,
      bars_ago: 1,
    });
    const confirmed = makeHit({
      id: 2,
      symbol: "TIE",
      timeframe: "1D",
      pattern_name: "Tie Beta",
      status: "confirmed",
      confidence: 70,
      bars_ago: 1,
    });
    const row = makeRow({ symbol: "TIE", hits: [forming, confirmed] });

    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["5m", "1D"]} onSelect={onSelect} />);

    fireEvent.click(screen.getByTestId("patterns-matrix-row-TIE"));
    expect(onSelect).toHaveBeenCalledWith(forming);
    const cells = within(screen.getByTestId("patterns-matrix-row-TIE")).getAllByRole("cell");
    const chips = Array.from(cells[6].querySelectorAll("button")).map((el) => el.textContent);
    expect(chips).toEqual(["Tie Beta 1D", "Tie Alpha 5m"]);
  });

  test("omits rows with no hits in the selected timeframes", () => {
    const otherTf = makeHit({ id: 1, symbol: "OUT", timeframe: "1W", confidence: 99 });
    const rows = [
      makeRow({ symbol: "OUT", hits: [otherTf] }),
      makeRow({ symbol: "EMPTY", hits: [] }),
    ];

    render(() => <PatternSymbolMatrix rows={rows} timeframes={["5m", "1D"]} onSelect={vi.fn()} />);

    expect(screen.queryByTestId("patterns-matrix-row-OUT")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-row-EMPTY")).not.toBeInTheDocument();
    expect(screen.getByText("No patterns match the current filters.")).toBeInTheDocument();
  });

  test("keeps only the latest pattern per timeframe", () => {
    const hits = [
      makeHit({ id: 100, symbol: "CCC", timeframe: "5m", pattern_name: "Older", bars_ago: 5 }),
      makeHit({ id: 101, symbol: "CCC", timeframe: "5m", pattern_name: "Latest", bars_ago: 1 }),
      makeHit({ id: 102, symbol: "CCC", timeframe: "1D", pattern_name: "Daily", bars_ago: 2 }),
    ];
    const row = makeRow({
      symbol: "CCC",
      hits,
      best: hits[1],
      hit_count: 3,
      timeframes: {
        "5m": makeCell({ count: 2, confidence: 70, patterns: ["Latest"], best_id: 101 }),
        "1D": makeCell({ count: 1, confidence: 60, patterns: ["Daily"], best_id: 102 }),
      },
    });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={["5m", "1D"]} onSelect={vi.fn()} />);

    const cells = within(screen.getByTestId("patterns-matrix-row-CCC")).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent("▲2");
    expect(within(cells[3]).getByTitle("2 patterns · latest: Latest")).toBeInTheDocument();
    const chips = Array.from(cells[6].querySelectorAll("button")).map((el) => el.textContent);
    expect(chips).toEqual(["Latest 5m", "Daily 1D"]);
    expect(within(cells[6]).queryByText("+1")).not.toBeInTheDocument();
  });

  test("filters rows, scores and chips to the selected timeframes", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["1D"]} onSelect={vi.fn()} />);

    expect(screen.queryByTestId("patterns-matrix-row-BBB")).not.toBeInTheDocument();
    const cells = within(screen.getByTestId("patterns-matrix-row-AAA")).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent("▼");
    expect(cells[4]).toHaveTextContent("55.0%");
    const chips = Array.from(cells[5].querySelectorAll("button")).map((el) => el.textContent);
    expect(chips).toEqual(["Head and Shoulders 1D"]);
  });

  test("opens index members from a broad-index row", async () => {
    const onShowMembers = vi.fn();
    const { rowA } = fixtureRows();
    const row = { ...rowA, symbol: "NIFTY", name: "Nifty 50" };
    render(() => <PatternSymbolMatrix
        rows={[row]}
        timeframes={["5m", "1D"]}
        onSelect={vi.fn()}
        onShowMembers={onShowMembers}
      />);

    fireEvent.click(screen.getByTestId("patterns-matrix-members-NIFTY"));
    expect(onShowMembers).toHaveBeenCalledWith("NIFTY");
    expect(screen.queryByTestId("patterns-matrix-members-AAA")).not.toBeInTheDocument();
  });

  test("renders the empty message when there are no rows", () => {
    render(() => <PatternSymbolMatrix
        rows={[]}
        timeframes={["5m"]}
        onSelect={vi.fn()}
        emptyMessage="Nothing to show."
      />);
    expect(screen.getByText("Nothing to show.")).toBeInTheDocument();
  });

  test("derives the min table width from the column count and scrolls in its panel", () => {
    const { rowA, rowB } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    expect(table.style.minWidth).toBe(`${Math.max(720, 8 * 76)}px`);
    const panel = table.closest(".paper-tanstack-container") as HTMLElement;
    expect(panel.style.maxHeight).toBe("");
    expect(panel.style.flex).toContain("1 1 0%");
  });

  test("exposes a vertical and horizontal scroll region with a cue and sticky symbol column", () => {
    const { rowA } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);
    const region = screen.getByTestId("patterns-matrix-scroll-region");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute(
      "aria-label",
      "Pattern matrix, scroll vertically for more rows and sideways for more columns",
    );
    expect(region).toHaveAttribute("data-scroll", "vertical");
    expect(region.className).toContain("overflow-x-auto");
    // The table's scrollport owns vertical overflow (and the virtual window).
    expect(region.className).toContain("overflow-y-hidden");
    expect(region.className).toContain("[&_td:first-of-type]:sticky");
    expect(region).toContainElement(screen.getByTestId("patterns-symbol-matrix"));
    // The surrounding region keeps its name while the table gets its own.
    expect(screen.getByTestId("patterns-symbol-matrix")).toHaveAttribute(
      "aria-label",
      "Pattern symbol matrix",
    );
    const cue = screen.getByTestId("patterns-matrix-scroll-cue");
    expect(cue).toHaveTextContent("Scroll sideways →");
    expect(cue.className).toContain("md:hidden");
    expect(region).not.toContainElement(cue);
  });

  test("numeric cells are mono, tabular and right-aligned", () => {
    const { rowA } = fixtureRows();
    render(() => <PatternSymbolMatrix rows={[rowA]} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);
    const cells = within(screen.getByTestId("patterns-matrix-row-AAA")).getAllByRole("cell");
    const numeric: Array<[number, string]> = [
      [1, "₹1234.50"],
      [2, "+2.50%"],
      [6, "82.5%"],
    ];
    for (const [index, text] of numeric) {
      const value = within(cells[index]).getByText(text);
      expect(value.className).toContain("font-mono");
      expect(value.className).toContain("tabular-nums");
      expect(value.className).toContain("text-right");
    }
  });

  test("header alignment matches the columns", () => {
    const { rowA } = fixtureRows();
    // A base hit keeps the conditional Pos % column in the table.
    const baseHit = makeHit({
      id: 33,
      symbol: "BASE",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      range_pos: 50,
    });
    const baseRow = makeRow({ symbol: "BASE", hits: [baseHit], best: baseHit, hit_count: 1 });
    render(() => <PatternSymbolMatrix rows={[rowA, baseRow]} timeframes={["5m", "1D"]} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    const header = (label: string) => within(table).getByText(label).closest("th") as HTMLElement;
    expect(header("Symbol").style.textAlign).toBe("left");
    expect(header("LTP").style.textAlign).toBe("right");
    expect(header("Score").style.textAlign).toBe("right");
    expect(header("Pos %").style.textAlign).toBe("right");
    expect(header("5m").style.textAlign).toBe("center");
  });
});

describe("PatternSymbolMatrix identity and filtering", () => {
  afterEach(() => {
    cleanup();
    matrixRenderStatsReset();
  });

  test("a fresh rows array with the same row objects rebuilds no cells or chips", () => {
    const { rowA, rowB } = fixtureRows();
    const [rows, setRows] = createSignal<PatternMatrixRow[]>([rowA, rowB]);
    matrixRenderStatsReset();
    render(() => <PatternSymbolMatrix rows={rows()} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);

    expect(matrixRenderStats().visibleRowsBuilds).toBe(1);
    expect(matrixRenderStats().patternChipRenders).toBe(3);

    matrixRenderStatsReset();
    setRows([rowA, rowB]);
    const after = matrixRenderStats();
    expect(after.visibleRowsBuilds).toBe(1);
    expect(after.columnsBuilds).toBe(0);
    expect(after.symbolCellRenders).toBe(0);
    expect(after.tfGlyphRenders).toBe(0);
    expect(after.patternChipRenders).toBe(0);
    expect(after.numTextRenders).toBe(0);
    expect(screen.getAllByTestId(/patterns-matrix-row-/)).toHaveLength(2);
  });

  test("one changed row object rebuilds only that row's cells", () => {
    const { rowA, rowB } = fixtureRows();
    const [rows, setRows] = createSignal<PatternMatrixRow[]>([rowA, rowB]);
    render(() => <PatternSymbolMatrix rows={rows()} timeframes={["5m", "1D", "1W"]} onSelect={vi.fn()} />);

    matrixRenderStatsReset();
    setRows([rowA, { ...rowB, ltp: 999 }]);
    const after = matrixRenderStats();
    expect(after.columnsBuilds).toBe(0);
    expect(after.visibleRowsBuilds).toBe(1);
    expect(after.symbolCellRenders).toBe(1);
    expect(after.tfGlyphRenders).toBe(3);
    expect(after.numTextRenders).toBe(3);
    expect(after.patternChipRenders).toBe(1);
    const bCells = within(screen.getByTestId("patterns-matrix-row-BBB")).getAllByRole("cell");
    expect(bCells[1]).toHaveTextContent("₹999.00");
  });

  test("changing the timeframe filter refilters rows, columns and chips", () => {
    const { rowA, rowB } = fixtureRows();
    const [timeframes, setTimeframes] = createSignal(["5m", "1D", "1W"]);
    render(() => <PatternSymbolMatrix rows={[rowA, rowB]} timeframes={timeframes()} onSelect={vi.fn()} />);
    expect(screen.getByTestId("patterns-matrix-row-BBB")).toBeInTheDocument();

    matrixRenderStatsReset();
    setTimeframes(["1D"]);
    const after = matrixRenderStats();
    expect(after.columnsBuilds).toBe(1);
    expect(after.visibleRowsBuilds).toBe(1);
    expect(screen.queryByTestId("patterns-matrix-row-BBB")).not.toBeInTheDocument();
    const cells = within(screen.getByTestId("patterns-matrix-row-AAA")).getAllByRole("cell");
    expect(cells).toHaveLength(6);
    const chips = Array.from(cells[5].querySelectorAll("button")).map((el) => el.textContent);
    expect(chips).toEqual(["Head and Shoulders 1D"]);
  });

  test("post-sort rows keep their object identity across a rows-array swap", () => {
    const { rowA, rowB } = fixtureRows();
    const [rows, setRows] = createSignal<PatternMatrixRow[]>([rowA, rowB]);
    let emitted: PatternMatrixRow[] = [];
    render(() => <PatternSymbolMatrix
        rows={rows()}
        timeframes={["5m", "1D", "1W"]}
        onSelect={vi.fn()}
        onRowsChange={(next) => { emitted = next; }}
      />);
    const first = emitted;
    expect(first.map((row) => row.symbol)).toEqual(["AAA", "BBB"]);

    setRows([rowA, rowB]);
    expect(emitted).not.toBe(first);
    expect(emitted[0]).toBe(first[0]);
    expect(emitted[1]).toBe(first[1]);
  });
});

describe("PatternSymbolMatrix chips and filtered glyphs", () => {
  afterEach(() => cleanup());

  test("chips meet the 24px target and +N is a focusable button that reveals the rest", () => {
    // The chip cell shows one chip per timeframe; ten TFs overflow the page of 8.
    const tfs = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "1D", "1W"];
    const hits = tfs.map((tf, i) =>
      makeHit({
        id: 200 + i,
        symbol: "MANY",
        timeframe: tf,
        pattern_name: `Pattern ${i}`,
        confidence: 90 - i,
        bars_ago: i,
      }),
    );
    const row = makeRow({
      symbol: "MANY",
      hits,
      best: hits[0],
      hit_count: hits.length,
      timeframes: Object.fromEntries(
        tfs.map((tf, i) => [tf, makeCell({ confidence: 90 - i, best_id: hits[i].id })]),
      ),
    });
    render(() => <PatternSymbolMatrix rows={[row]} timeframes={tfs} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    const patternsIndex = within(table)
      .getAllByRole("columnheader")
      .findIndex((h) => (h.textContent ?? "").trim().startsWith("Patterns"));
    const cell = within(screen.getByTestId("patterns-matrix-row-MANY")).getAllByRole("cell")[
      patternsIndex
    ];
    const chips = () => cell.querySelectorAll("button[aria-label^='Open ']");
    expect(chips()).toHaveLength(8);
    for (const chip of chips()) {
      // 16px was below the WCAG 2.5.8 24px target minimum.
      expect(chip.className).toContain("h-6");
    }

    const more = within(cell).getByTestId("patterns-matrix-chips-more-MANY");
    expect(more.tagName).toBe("BUTTON");
    expect(more.tabIndex).toBe(0);
    expect(more).toHaveTextContent("+2");
    expect(more).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(more);
    expect(chips()).toHaveLength(10);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(more).toHaveTextContent("−");

    fireEvent.click(more);
    expect(chips()).toHaveLength(8);

    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    expect(chips()).toHaveLength(10);
  });

  test("Patterns header and cells agree, and sorting follows the displayed chip count", () => {
    const tfs = ["1m", "3m", "5m"];
    // One chip per timeframe: the chip count is the number of TFs the row keeps.
    const row = (symbol: string, count: number, confidence: number) => {
      const kept = tfs.slice(0, count);
      const hits = kept.map((tf, i) =>
        makeHit({
          id: confidence * 10 + i,
          symbol,
          timeframe: tf,
          pattern_name: `${symbol} ${i}`,
          confidence,
        }),
      );
      return makeRow({
        symbol,
        hits,
        best: hits[0],
        hit_count: count,
        timeframes: Object.fromEntries(
          kept.map((tf, i) => [tf, makeCell({ confidence, best_id: hits[i].id })]),
        ),
      });
    };
    const rows = [row("AAA", 1, 90), row("BBB", 3, 80), row("CCC", 2, 70)];
    render(() => <PatternSymbolMatrix rows={rows} timeframes={tfs} onSelect={vi.fn()} />);
    const table = screen.getByTestId("patterns-symbol-matrix");
    const headers = within(table).getAllByRole("columnheader");
    const patternsIndex = headers.findIndex((h) => (h.textContent ?? "").trim().startsWith("Patterns"));
    expect(patternsIndex).toBeGreaterThanOrEqual(0);
    expect(headers[patternsIndex].style.textAlign).toBe("left");

    const order = () =>
      screen.getAllByTestId(/patterns-matrix-row-/).map((el) => el.getAttribute("data-testid"));
    // Rows arrive ordered by best conviction.
    expect(order()).toEqual([
      "patterns-matrix-row-AAA",
      "patterns-matrix-row-BBB",
      "patterns-matrix-row-CCC",
    ]);
    // Numeric first click sorts descending: 3 chips, 2 chips, 1 chip.
    fireEvent.click(headers[patternsIndex]);
    expect(order()).toEqual([
      "patterns-matrix-row-BBB",
      "patterns-matrix-row-CCC",
      "patterns-matrix-row-AAA",
    ]);
    const cells = within(screen.getByTestId("patterns-matrix-row-BBB")).getAllByRole("cell");
    expect(cells[patternsIndex].className).toContain("text-left");
  });

  test("TF glyphs are recomputed from the filtered hits, not the stale backend cell", () => {
    const live = makeHit({
      id: 51,
      symbol: "STALE",
      timeframe: "5m",
      direction: "bullish",
      confidence: 60,
      pattern_name: "Live",
    });
    const stale = makeRow({
      symbol: "STALE",
      hits: [live],
      best: live,
      hit_count: 2,
      timeframes: {
        "5m": makeCell({ confidence: 60, patterns: ["Live"], best_id: 51 }),
        // This 1D hit was filtered out upstream: its cell must not paint a glyph.
        "1D": makeCell({
          direction: "bearish",
          confidence: 99,
          count: 5,
          patterns: ["Gone"],
          best_id: 50,
        }),
      },
    });

    const first = makeHit({ id: 61, symbol: "RECOMP", timeframe: "5m", confidence: 70 });
    const second = makeHit({
      id: 62,
      symbol: "RECOMP",
      timeframe: "5m",
      confidence: 80,
      bars_ago: 1,
    });
    const recomputed = makeRow({
      symbol: "RECOMP",
      hits: [first, second],
      best: second,
      hit_count: 9,
      timeframes: {
        // The backend cell names a hit that is no longer in the row: its
        // count (9) cannot be trusted, so the surviving group is the truth.
        "5m": makeCell({ count: 9, confidence: 90, patterns: ["Gone"], best_id: 999 }),
      },
    });

    render(() => (
      <PatternSymbolMatrix rows={[stale, recomputed]} timeframes={["5m", "1D"]} onSelect={vi.fn()} />
    ));
    const staleCells = within(screen.getByTestId("patterns-matrix-row-STALE")).getAllByRole("cell");
    expect(staleCells[3]).toHaveTextContent("▲");
    expect(within(staleCells[3]).getByTitle("1 pattern: Live")).toBeInTheDocument();
    expect(staleCells[4]).toHaveTextContent("—");

    const reCells = within(screen.getByTestId("patterns-matrix-row-RECOMP")).getAllByRole("cell");
    expect(within(reCells[3]).getByTitle("2 patterns · latest: Double Bottom")).toBeInTheDocument();
  });
});
