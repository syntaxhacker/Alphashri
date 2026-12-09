// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { TableColumnDef } from "../common/TanStackTable";
import { SymbolDockContext } from "../common/symbolDockContext";
import { buildFnoColumns } from "./fnoColumns";
import type { FnoScreenerRow } from "../../api/fnoScreener";

const dockOpen = vi.fn();
const dockClose = vi.fn();

const EXPECTED_DATA_COLUMNS = [
  "symbol",
  "setup",
  "call",
  "spot",
  "d1",
  "d5",
  "vol_ratio",
  "otm_pct",
  "premium",
  "cost_lot",
  "pop",
  "delta",
  "gamma",
  "theta",
  "vega",
  "iv",
  "oi",
  "spread_pct",
  "move_2pct_est",
] as const;

const sampleRow: FnoScreenerRow = {
  symbol: "RELIANCE",
  spot: 2946,
  d1: 1.25,
  d5: 4.6,
  vol_ratio: 1.4,
  above20: 1,
  setup: "BREAKOUT",
  setup_label: "BREAKOUT — at/above 20-day high with volume ≥1.1× average",
  setup_rank: 0,
  call: "CE",
  strike: 3000,
  otm_pct: 1.83,
  premium: 45.5,
  cost_lot: 9100,
  breakeven: 3045.5,
  pop: 62,
  delta: 0.55,
  gamma: 0.012,
  theta: -18.5,
  vega: 0.42,
  iv: 22.5,
  oi: 125000,
  volume: 45000,
  spread_pct: 0.8,
  move_2pct_est: 3.4,
};

type Accessor = (row: FnoScreenerRow) => unknown;

function accessorOf(columns: TableColumnDef<FnoScreenerRow>[], id: string): Accessor {
  const col = columns.find((c) => c.id === id);
  expect(col).toBeDefined();
  return col!.accessorFn as Accessor;
}

describe("buildFnoColumns", () => {
  // Build once, reuse across assertions.
  const columns = buildFnoColumns("call");

  it("symbol column leaves ≥80px for the symbol text after padding and icons", () => {
    // Dense cell padding is 12px; copy (16) + TV ↗ (12) + chart (18) + options
    // (18) + 2px gaps (8) = 72px of affordances. At the old 124px size only
    // ~40px (≈5 chars at text-xs bold) remained, so RELIANCE ellipsized away.
    const symbol = columns.find((c) => c.id === "symbol");
    expect(symbol?.size).toBe(168);
    expect((symbol?.size ?? 0) - 12 - 72).toBeGreaterThanOrEqual(80);
  });

  it("exposes every expected data column plus the expander", () => {
    const ids = columns.map((c) => c.id);
    EXPECTED_DATA_COLUMNS.forEach((id) => expect(ids).toContain(id));
    expect(ids).toContain("expand");
    expect(columns.length).toBe(EXPECTED_DATA_COLUMNS.length + 1);
  });

  it("every data column has a callable accessorFn", () => {
    columns.forEach((col) => {
      if (col.id === "expand") return;
      expect(col.accessorFn).toBeTypeOf("function");
      expect(() => accessorOf(columns, col.id)(sampleRow)).not.toThrow();
    });
  });

  it("accessorFn returns the correct value from a sample row", () => {
    expect(accessorOf(columns, "premium")(sampleRow)).toBe(45.5);
    expect(accessorOf(columns, "pop")(sampleRow)).toBe(62);
    expect(accessorOf(columns, "move_2pct_est")(sampleRow)).toBe(3.4);
  });

  it("expander column has no accessorFn and sorting disabled", () => {
    const expand = columns.find((c) => c.id === "expand");
    expect(expand).toBeDefined();
    expect(expand?.accessorFn).toBeUndefined();
    expect(expand?.enableSorting).toBe(false);
  });

  it("every accessor maps to its matching row field", () => {
    const fieldById: Record<string, keyof FnoScreenerRow> = {
      symbol: "symbol",
      call: "strike",
      spot: "spot",
      d1: "d1",
      d5: "d5",
      vol_ratio: "vol_ratio",
      otm_pct: "otm_pct",
      premium: "premium",
      cost_lot: "cost_lot",
      pop: "pop",
      delta: "delta",
      gamma: "gamma",
      theta: "theta",
      vega: "vega",
      iv: "iv",
      oi: "oi",
      spread_pct: "spread_pct",
      move_2pct_est: "move_2pct_est",
    };
    EXPECTED_DATA_COLUMNS.forEach((id) => {
      if (id === "setup") return; // sorts on setup_rank — asserted separately below
      expect(accessorOf(columns, id)(sampleRow)).toBe(sampleRow[fieldById[id]]);
    });
  });

  it("CALL accessor uses the numeric strike, not the formatted label", () => {
    const call = accessorOf(columns, "call");
    expect(call(sampleRow)).toBe(3000);
    const low = { ...sampleRow, symbol: "LOW", strike: 250, call: "250 CE" };
    const high = { ...sampleRow, symbol: "HIGH", strike: 1000, call: "1000 CE" };
    // Ascending numeric sort: 1000 > 250. A lexicographic sort on "call"
    // ("1000 CE" < "250 CE") would reverse this — the exact regression.
    const asc = [high, low].sort((a, b) => (call(a) as number) - (call(b) as number));
    expect(asc.map((r) => r.symbol)).toEqual(["LOW", "HIGH"]);
    const desc = [low, high].sort((a, b) => (call(b) as number) - (call(a) as number));
    expect(desc.map((r) => r.symbol)).toEqual(["HIGH", "LOW"]);
  });

  it("SETUP accessor sorts on backend setup_rank, not the setup token", () => {
    const setup = accessorOf(columns, "setup");
    const ranked = [
      { ...sampleRow, symbol: "WEAK", setup: "WEAK" as const, setup_rank: 5 },
      { ...sampleRow, symbol: "BASE", setup: "BASE" as const, setup_rank: 3 },
      { ...sampleRow, symbol: "BREAKOUT", setup: "BREAKOUT" as const, setup_rank: 0 },
      { ...sampleRow, symbol: "EXTENDED", setup: "EXTENDED" as const, setup_rank: 4 },
      { ...sampleRow, symbol: "NEAR", setup: "NEAR HIGH" as const, setup_rank: 1 },
      { ...sampleRow, symbol: "WATCH", setup: "WATCH" as const, setup_rank: 2 },
    ].sort((a, b) => (setup(a) as number) - (setup(b) as number));
    expect(ranked.map((r) => r.symbol)).toEqual([
      "BREAKOUT", "NEAR", "WATCH", "BASE", "EXTENDED", "WEAK",
    ]);

    // Data-driven: a WEAK token with setup_rank 0 sorts first — no token derivation.
    const weakFirst = { ...sampleRow, symbol: "WEAK-FIRST", setup: "WEAK" as const, setup_rank: 0 };
    const weakLast = { ...sampleRow, symbol: "WEAK-LAST", setup: "WEAK" as const, setup_rank: 5 };
    expect(setup(weakFirst)).toBe(0);
    const pair = [weakLast, weakFirst].sort(
      (a, b) => (setup(a) as number) - (setup(b) as number),
    );
    expect(pair.map((r) => r.symbol)).toEqual(["WEAK-FIRST", "WEAK-LAST"]);

    // Unknown rank is deterministic last (6), not undefined.
    expect(setup({ ...sampleRow, setup_rank: undefined })).toBe(6);
  });

  it("declares an alignment that matches the rendered cell", () => {
    const numbers = [
      "spot",
      "d1",
      "d5",
      "vol_ratio",
      "otm_pct",
      "premium",
      "cost_lot",
      "pop",
      "delta",
      "gamma",
      "theta",
      "vega",
      "iv",
      "oi",
      "spread_pct",
      "move_2pct_est",
    ];
    const alignOf = (id: string) =>
      (columns.find((c) => c.id === id)?.meta as { align?: string })?.align;
    numbers.forEach((id) => expect(alignOf(id), `${id} is numeric`).toBe("right"));
    expect(alignOf("symbol")).toBe("left");
    expect(alignOf("call")).toBe("left");
    expect(alignOf("setup")).toBe("center");
    expect(alignOf("expand")).toBe("center");
    for (const col of columns) {
      expect((col.meta as { align?: string } | undefined)?.align).toBeTruthy();
    }
  });
});

describe("buildFnoColumns setup cell — tooltip label from the row", () => {
  afterEach(() => cleanup());

  function renderSetupCell(rowOverride: Partial<FnoScreenerRow>) {
    const col = buildFnoColumns("call").find((c) => c.id === "setup")!;
    render(() => (
      <UIProvider>
        {col.cell!({
          row: {
            original: { ...sampleRow, ...rowOverride },
            index: 0,
            isExpanded: () => false,
            toggle: () => {},
          },
          column: col,
        })}
      </UIProvider>
    ));
    const badge = screen.getByTestId("fno-cell-setup-RELIANCE");
    return { badge, wrapper: badge.closest("[aria-label]") as HTMLElement | null };
  }

  it("tooltip text comes from setup_label, not derived from the setup token", async () => {
    const { badge, wrapper } = renderSetupCell({
      setup: "WEAK",
      setup_label: "CUSTOM",
      setup_rank: 5,
    });
    // Badge still presents the token; only the tooltip changed source.
    expect(badge).toHaveTextContent("WEAK");
    expect(wrapper).toHaveAttribute("aria-label", "CUSTOM");

    await fireEvent.mouseEnter(wrapper!);
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeInTheDocument());
    expect(screen.getByRole("tooltip")).toHaveTextContent("CUSTOM");
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("WEAK");
  });

  it("falls back to the setup token when setup_label is absent", () => {
    const { badge, wrapper } = renderSetupCell({
      setup: "WEAK",
      setup_label: undefined,
    });
    expect(badge).toHaveTextContent("WEAK");
    expect(wrapper).toHaveAttribute("aria-label", "WEAK");
  });
});

describe("buildFnoColumns symbol cell — in-app text / TV ↗ inversion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderSymbolCell(
    onSymbolClick: (symbol: string) => void = dockOpen,
    rowClick = vi.fn(),
    rowOverride: Partial<FnoScreenerRow> = {},
  ) {
    const col = buildFnoColumns("call", onSymbolClick).find((c) => c.id === "symbol")!;
    const row = {
      original: { ...sampleRow, ...rowOverride },
      index: 0,
      isExpanded: () => false,
      toggle: () => {},
    };
    render(() => (
      <UIProvider>
        <SymbolDockContext.Provider
          value={{
            open: dockOpen,
            close: dockClose,
            preview: vi.fn(),
            endPreview: vi.fn(),
            pinned: false,
            setOutlet: vi.fn(),
          }}
        >
          <div onClick={rowClick}>{col.cell!({ row, column: col })}</div>
        </SymbolDockContext.Provider>
      </UIProvider>
    ));
    return rowClick;
  }

  it("symbol text opens the dock and never window.open", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const rowClick = renderSymbolCell();

    const text = screen.getByTestId("fno-cell-symbol-RELIANCE");
    expect(text.tagName).toBe("BUTTON");
    expect(text).toHaveTextContent("RELIANCE");
    await fireEvent.click(text);

    expect(dockOpen).toHaveBeenCalledTimes(1);
    expect(dockOpen).toHaveBeenCalledWith("RELIANCE");
    expect(openSpy).not.toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
  });

  it("↗ is a TradingView anchor and does not call onSymbolClick", async () => {
    const onSymbolClick = vi.fn();
    renderSymbolCell(onSymbolClick);

    const external = screen.getByTestId("symbol-tv-RELIANCE");
    expect(external.tagName).toBe("A");
    expect(external).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ARELIANCE",
    );
    expect(external).toHaveAttribute("target", "_blank");
    expect(external.getAttribute("rel")).toContain("noopener");
    await fireEvent.click(external);
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  it("renders an options-chain action that opens the dock in options mode", async () => {
    renderSymbolCell();

    const options = screen.getByTestId("symbol-options-RELIANCE");
    expect(options.tagName).toBe("BUTTON");
    await fireEvent.click(options);

    expect(dockOpen).toHaveBeenCalledTimes(1);
    expect(dockOpen).toHaveBeenCalledWith("RELIANCE", "options");
  });

  it("renders a chart icon alongside the TV ↗ anchor", () => {
    renderSymbolCell();

    expect(screen.getByTestId("symbol-chart-RELIANCE")).toBeInTheDocument();
    const external = screen.getByTestId("symbol-tv-RELIANCE");
    expect(external.tagName).toBe("A");
  });

  it("renders a 16px copy action beside the existing symbol affordances", () => {
    renderSymbolCell();

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy.tagName).toBe("BUTTON");
    expect(copy).toHaveAccessibleName("Copy RELIANCE");
    expect(copy).toHaveStyle({ width: "16px", height: "16px" });
    expect(screen.getByTestId("fno-cell-symbol-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-chart-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-options-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-tv-RELIANCE")).toBeInTheDocument();
  });

  it("copy writes the displayed ticker without opening the dock or the row", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onSymbolClick = vi.fn();
    const rowClick = renderSymbolCell(onSymbolClick, vi.fn(), { symbol: "NSE:RELIANCE" });

    await fireEvent.click(screen.getByTestId("symbol-copy-RELIANCE"));

    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(onSymbolClick).not.toHaveBeenCalled();
    expect(dockOpen).not.toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
  });

  it("chart icon opens the dock in chart mode without bubbling to the row", async () => {
    const onSymbolClick = vi.fn();
    const rowClick = renderSymbolCell(onSymbolClick);
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    const chart = screen.getByTestId("symbol-chart-RELIANCE");
    expect(chart.tagName).toBe("BUTTON");
    await fireEvent.click(chart);

    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("RELIANCE");
    expect(openSpy).not.toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
    // Chart icon must not trigger the options action.
    expect(dockOpen).not.toHaveBeenCalled();
  });

  it("options click does not call onSymbolClick or bubble to the row", async () => {
    const onSymbolClick = vi.fn();
    const rowClick = renderSymbolCell(onSymbolClick);

    await fireEvent.click(screen.getByTestId("symbol-options-RELIANCE"));

    expect(onSymbolClick).not.toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
  });
});

describe("buildFnoColumns put side", () => {
  const putRow: FnoScreenerRow = {
    ...sampleRow,
    side: "put",
    contract: "2900 PE",
    call: "2900 PE",
    pcr: 1.234,
    pe_oi_doi: -12500,
    pe_vol_share: 0.423,
  };

  afterEach(() => cleanup());

  it("adds PCR / PE OI Δ / PUT VOL% only on the put side", () => {
    const putColumns = buildFnoColumns("put");
    const callColumns = buildFnoColumns("call");
    const idsOf = (cols: TableColumnDef<FnoScreenerRow>[]) => cols.map((c) => c.id);

    for (const id of ["pcr", "pe_oi_doi", "pe_vol_share"]) {
      expect(idsOf(putColumns), id).toContain(id);
      expect(idsOf(callColumns), id).not.toContain(id);
    }
    expect(putColumns.find((c) => c.id === "pcr")?.meta?.align).toBe("right");
    expect(putColumns.find((c) => c.id === "pe_oi_doi")?.meta?.align).toBe("right");
    expect(putColumns.find((c) => c.id === "pe_vol_share")?.meta?.align).toBe("right");
  });

  it("labels the contract column PUT on put side and CALL on call side", () => {
    expect(buildFnoColumns("put").find((c) => c.id === "call")?.header).toBe("PUT");
    expect(buildFnoColumns("call").find((c) => c.id === "call")?.header).toBe("CALL");
  });

  it("renders the contract label from `contract` when present", () => {
    const col = buildFnoColumns("put").find((c) => c.id === "call")!;
    render(() => (
      <UIProvider>
        {col.cell!({
          row: { original: putRow, index: 0, isExpanded: () => false, toggle: () => {} },
          column: col,
        })}
      </UIProvider>
    ));
    expect(screen.getByTestId("fno-cell-call-RELIANCE")).toHaveTextContent("2900 PE");
  });

  it("renders PCR at 2dp, sign-prefixed PE OI Δ and PE volume share as a percentage", () => {
    const putColumns = buildFnoColumns("put");
    render(() => (
      <UIProvider>
        {["pcr", "pe_oi_doi", "pe_vol_share"].map((id) => {
          const col = putColumns.find((c) => c.id === id)!;
          return col.cell!({
            row: { original: putRow, index: 0, isExpanded: () => false, toggle: () => {} },
            column: col,
          });
        })}
      </UIProvider>
    ));

    const pcr = screen.getByTestId("fno-cell-pcr-RELIANCE");
    expect(pcr).toHaveTextContent("1.23");
    const doi = screen.getByTestId("fno-cell-pe-oi-doi-RELIANCE");
    expect(doi).toHaveTextContent("-12,500");
    const vol = screen.getByTestId("fno-cell-put-vol-RELIANCE");
    expect(vol).toHaveTextContent("42.3%");

    for (const el of [pcr, doi, vol]) {
      expect(el.className).toContain("font-mono");
      expect(el.className).toContain("tabular-nums");
      expect(el.className).toContain("text-right");
    }
    // OI is not P&L: the sign stays in the text, but the ink stays neutral.
    expect(doi.className).not.toContain("text-fin-positive");
    expect(doi.className).not.toContain("text-fin-negative");
  });

  it("prefixes a positive PE OI Δ with + and sorts on the raw share", () => {
    const putColumns = buildFnoColumns("put");
    const doi = putColumns.find((c) => c.id === "pe_oi_doi")!;
    const vol = putColumns.find((c) => c.id === "pe_vol_share")!;
    expect(doi.accessorFn!(putRow)).toBe(-12500);
    expect(vol.accessorFn!(putRow)).toBe(0.423);

    render(() => (
      <UIProvider>
        {doi.cell!({
          row: {
            original: { ...putRow, pe_oi_doi: 2400 },
            index: 0,
            isExpanded: () => false,
            toggle: () => {},
          },
          column: doi,
        })}
      </UIProvider>
    ));
    expect(screen.getByTestId("fno-cell-pe-oi-doi-RELIANCE")).toHaveTextContent("+2,400");
  });
});
