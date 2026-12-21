// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { compositeOver, contrastRatio, parseColor } from "@/utils/contrast";
import { TEXT_ON_ACCENT, VIZ_BG, VIZ_PANEL, VIZ_SCALE_PNL } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { MarketSnapshotAggregates } from "./marketTreemap";
import {
  SECTOR_LABEL_MAX_CHARS,
  SECTOR_PERIOD_SMALL_N_ALPHA,
  SectorPeriodView,
  sectorLabelLines,
  sectorPeriodAggregateExtent,
  sectorPeriodColor,
  sectorPeriodExtent,
  sectorPeriodExtents,
  sectorPeriodInkFor,
  sectorPeriodRowsFromAggregates,
  sectorPeriodRowsFromRows,
  type SectorPeriodRow,
} from "./SectorPeriodView";

const viewport = vi.hoisted(() => ({ narrow: false }));
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("min-width: 640px") ? !viewport.narrow : false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList);

const EMPTY_ROW: MarketRow = {
  symbol: "",
  name: "",
  sector: null,
  exchange: "NSE",
  close: 100,
  change: null,
  relativeVolume: null,
  marketCapCr: null,
  capTier: null,
  rsi: null,
  adx: null,
  sma20: null,
  sma50: null,
  sma200: null,
  perfW: null,
  perf1m: null,
  high52w: null,
  low52w: null,
  pos52w: null,
  peRatio: null,
  pbRatio: null,
  dividendYield: null,
  roe: null,
  psRatio: null,
  fcfYield: null,
  revenue: null,
  netIncome: null,
  debtToEquity: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
  fno: false,
  etf: false,
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
};

const row = (symbol: string, overrides: Partial<MarketRow>): MarketRow => ({
  ...EMPTY_ROW,
  symbol,
  ...overrides,
});

/**
 * Deliberately contradictory rows: recomputing medians from these yields
 * Alpha 1D = 2 (see history), NOT the aggregates below. Every unfiltered
 * rendered number must come from `aggregates.sector_period`; the filtered
 * path instead recomputes exactly these 2/+3/+4 medians from the rows.
 */
const ROWS: MarketRow[] = [
  row("A1", { sector: "Alpha", change: 1, perfW: 2, perf1m: 3 }),
  row("A2", { sector: "Alpha", change: 99, perfW: 4, perf1m: 5 }),
  row("A3", { sector: "Alpha", change: 2, perfW: null, perf1m: null }),
  row("B1", { sector: "Beta", change: -1, perfW: -2, perf1m: -3 }),
];

const AGGREGATE_ROWS = [
  {
    sector: "Alpha",
    n: 120,
    cells: [
      { period: "1D", median: 7.5, n: 110 },
      { period: "1W", median: -1.25, n: 115 },
      { period: "1M", median: 0, n: 120 },
    ],
  },
  {
    sector: "Beta",
    n: 80,
    cells: [
      { period: "1D", median: -2.5, n: 80 },
      { period: "1W", median: 3, n: 75 },
      { period: "1M", median: -3, n: 70 },
    ],
  },
];

const AGGREGATES: MarketSnapshotAggregates = { sector_period: AGGREGATE_ROWS };

const renderView = (
  aggregates: MarketSnapshotAggregates | null | undefined = AGGREGATES,
  rows: MarketRow[] = ROWS,
  onSymbolClick = vi.fn(),
  hasActiveFilters?: boolean,
) => {
  renderWithProviders(() => (
    <SectorPeriodView
      rows={rows}
      aggregates={aggregates}
      onSymbolClick={onSymbolClick}
      hasActiveFilters={hasActiveFilters}
    />
  ));
  return onSymbolClick;
};

beforeEach(() => {
  viewport.narrow = false;
});

afterEach(cleanup);

describe("SectorPeriodView — sector × period heatmap (backend aggregates)", () => {
  test("passthrough: shipped cells render verbatim, sorted by shipped 1D desc, extent = max |median| over shipped cells", () => {
    const sectors = sectorPeriodRowsFromAggregates(AGGREGATES);
    expect(sectors.map((entry) => entry.sector)).toEqual(["Alpha", "Beta"]);
    expect(sectors[0]).toEqual({
      sector: "Alpha",
      n: 120,
      cells: [
        { period: "1D", median: 7.5, n: 110 },
        { period: "1W", median: -1.25, n: 115 },
        { period: "1M", median: 0, n: 120 },
      ],
    });
    expect(sectors[1]).toEqual({
      sector: "Beta",
      n: 80,
      cells: [
        { period: "1D", median: -2.5, n: 80 },
        { period: "1W", median: 3, n: 75 },
        { period: "1M", median: -3, n: 70 },
      ],
    });
    // Bare array and {rows, extent} block shapes parse identically.
    expect(sectorPeriodRowsFromAggregates(AGGREGATE_ROWS)).toEqual(sectors);
    expect(sectorPeriodRowsFromAggregates({ sector_period: { rows: AGGREGATE_ROWS, extent: 20 } })).toEqual(
      sectors,
    );
    expect(sectorPeriodExtent(sectors)).toBe(7.5);
    expect(sectorPeriodAggregateExtent(AGGREGATES)).toBeNull();
    expect(sectorPeriodAggregateExtent({ sector_period: { rows: AGGREGATE_ROWS, extent: 20 } })).toBe(20);
    expect(sectorPeriodAggregateExtent({ sector_period_extent: 11 })).toBe(11);
  });

  test("parser hygiene: missing/lowercase periods, blank sectors and junk never fabricate a median", () => {
    const sectors = sectorPeriodRowsFromAggregates([
      { sector: "  Gamma ", n: 5, cells: [{ period: "1d", median: 1.5, n: 4 }] },
      { sector: "   ", n: 9, cells: [{ period: "1D", median: 9, n: 9 }] },
      { sector: "Nansec", n: 2, cells: [{ period: "1D", median: Number.NaN, n: 2 }] },
      null,
      "junk",
    ]);
    expect(sectors.map((entry) => entry.sector)).toEqual(["Gamma", "Nansec"]);
    expect(sectors[0]!.cells).toEqual([
      { period: "1D", median: 1.5, n: 4 },
      { period: "1W", median: null, n: 0 },
      { period: "1M", median: null, n: 0 },
    ]);
    expect(sectors[1]!.cells[0]).toEqual({ period: "1D", median: null, n: 2 });
    expect(sectorPeriodRowsFromAggregates(null)).toEqual([]);
    expect(sectorPeriodRowsFromAggregates("junk")).toEqual([]);
    expect(sectorPeriodRowsFromAggregates(undefined)).toEqual([]);
  });

  test("renders three labelled columns per sector with shipped medians, n and a full title (rows ignored)", () => {
    renderView();
    expect(screen.getByTestId("sector-period-head-1D")).toHaveTextContent("1D");
    expect(screen.getByTestId("sector-period-head-1W")).toHaveTextContent("1W");
    expect(screen.getByTestId("sector-period-head-1M")).toHaveTextContent("1M");
    // Per-period extent subtexts replace the deleted legend ramp: 1D peaks at
    // 7.5, 1W at 3, 1M at 3 — each column scaled to its own max |median|.
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent("±7.50%");
    expect(screen.getByTestId("sector-period-head-extent-1W")).toHaveTextContent("±3.00%");
    expect(screen.getByTestId("sector-period-head-extent-1M")).toHaveTextContent("±3.00%");
    expect(sectorPeriodExtents(sectorPeriodRowsFromAggregates(AGGREGATES), ["1D", "1W", "1M"])).toEqual({
      "1D": 7.5,
      "1W": 3,
      "1M": 3,
    });

    const rows = screen.getAllByTestId(/^sector-period-row-/);
    expect(rows.map((element) => element.getAttribute("data-testid"))).toEqual([
      "sector-period-row-alpha",
      "sector-period-row-beta",
    ]);
    expect(screen.getByTestId("sector-period-n-alpha")).toHaveTextContent("n 120");
    // Stock count is the shipped membership sum (120 + 80), not rows.length (4).
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("2 sectors · 200 stocks");

    const alpha1d = screen.getByTestId("sector-period-cell-alpha-1D");
    expect(alpha1d).toHaveAttribute("data-median", "7.5000");
    expect(alpha1d).toHaveAttribute("data-n", "110");
    expect(screen.getByTestId("sector-period-value-alpha-1D")).toHaveTextContent("+7.50%");
    expect(screen.getByTestId("sector-period-value-beta-1M")).toHaveTextContent("-3.00%");
    expect(screen.getAllByTestId(/^sector-period-cell-/)).toHaveLength(6);

    const title = screen.getByTestId("sector-period-row-alpha").getAttribute("title");
    expect(title).toContain("n 120");
    expect(title).toContain("1D median +7.50% (n 110)");
    expect(title).toContain("1W median -1.25% (n 115)");
    expect(title).toContain("1M median 0.00% (n 120)");
  });

  test("fills are solid PNL stops on per-period linear domains", () => {
    renderView();
    const alphaFill = screen.getByTestId("sector-period-cell-alpha-1D").querySelector(
      "span[aria-hidden]",
    ) as HTMLElement;
    const betaFill = screen.getByTestId("sector-period-cell-beta-1D").querySelector(
      "span[aria-hidden]",
    ) as HTMLElement;
    const alpha = parseColor(alphaFill.style.getPropertyValue("background-color"));
    const beta = parseColor(betaFill.style.getPropertyValue("background-color"));
    expect(alpha.g).toBeGreaterThan(alpha.r);
    expect(beta.r).toBeGreaterThan(beta.g);
    // Alpha 1D is its column's max (7.5 of ±7.5): the solid end stop, uncomposited.
    expect(screen.getByTestId("sector-period-cell-alpha-1D")).toHaveAttribute(
      "data-fill",
      VIZ_SCALE_PNL[8],
    );
    expect(screen.getByTestId("sector-period-cell-alpha-1D")).toHaveAttribute(
      "data-fill",
      sectorPeriodColor(7.5, 7.5),
    );

    // Extremes reach the raw saturated PNL stops — no √ curve, no alpha compositing.
    expect(sectorPeriodColor(2, 2)).toBe(VIZ_SCALE_PNL[8]);
    expect(sectorPeriodColor(-2, 2)).toBe(VIZ_SCALE_PNL[0]);
    // A null median is not the neutral stop: it gets the page fill.
    expect(sectorPeriodColor(null, 2)).toBe(VIZ_BG);
    // Extent floor 0.5: +1% saturates against a tiny domain, 0 sits at the neutral stop.
    expect(sectorPeriodColor(1, 0.5)).toBe(VIZ_SCALE_PNL[8]);
    expect(sectorPeriodColor(0, 0.5)).toBe(VIZ_SCALE_PNL[4]);
    // Linear (not √): +0.25% against a ±6.48% extent is t≈0.04 → still the neutral stop.
    expect(sectorPeriodColor(0.25, 6.48)).toBe(VIZ_SCALE_PNL[4]);
    expect(sectorPeriodColor(0.25, 6.48)).not.toBe(sectorPeriodColor(6.48, 6.48));
  });

  test("per-period extents supersede a backend-shipped global extent", () => {
    renderView({ sector_period: { rows: AGGREGATE_ROWS, extent: 20 } });
    // The shipped global 20 no longer drives colour: Alpha 1D is its own
    // column's max (7.5 of ±7.5) and saturates, whatever the block shipped.
    expect(screen.getByTestId("sector-period-cell-alpha-1D")).toHaveAttribute(
      "data-fill",
      sectorPeriodColor(7.5, 7.5),
    );
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent("±7.50%");
    // The parser helper still reads the shipped extent for shared-mode callers.
    expect(sectorPeriodAggregateExtent({ sector_period: { rows: AGGREGATE_ROWS, extent: 20 } })).toBe(20);
  });

  test("one extreme sector caps a column's colour scale; cell text stays exact", () => {
    const ordinary = Array.from({ length: 10 }, (_, index) => ({
      sector: `S${index}`,
      n: 5,
      cells: [{ period: "1D", median: index + 1, n: 5 }],
    }));
    // No outlier: the column keeps its exact max extent, no cap marker.
    renderView({ sector_period: ordinary });
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent("±10.00%");
    expect(screen.queryByTestId("sector-period-scale-note")).not.toBeInTheDocument();
    cleanup();

    renderView({
      sector_period: [
        ...ordinary,
        { sector: "Boom", n: 5, cells: [{ period: "1D", median: 1000, n: 5 }] },
      ],
    });
    // Drawn domain clamps to p90 (10), the header says so, and the cell still
    // prints the exact shipped median.
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent(
      "±10.00% (cap)",
    );
    expect(screen.getByTestId("sector-period-scale-note")).toHaveTextContent("1D raw ±1000.00%");
    expect(screen.getByTestId("sector-period-value-boom-1D")).toHaveTextContent("+1000.00%");
    expect(screen.getByTestId("sector-period-cell-s9-1D")).toHaveAttribute(
      "data-fill",
      sectorPeriodColor(10, 10),
    );
  });

  test("fill hue is monotonic in the median across the global domain", () => {
    const medians = [-4, -2, -1, 0, 1, 2, 4];
    const greenMinusRed = medians.map((median) => {
      const { r, g } = parseColor(sectorPeriodColor(median, 4));
      return g - r;
    });
    for (let i = 1; i < greenMinusRed.length; i++) {
      expect(greenMinusRed[i]!).toBeGreaterThanOrEqual(greenMinusRed[i - 1]!);
    }
    expect(greenMinusRed[greenMinusRed.length - 1]!).toBeGreaterThan(greenMinusRed[0]!);
  });

  test("every solid fill keeps its picked ink at or above 4.5:1, extremes and faded small-n included", () => {
    renderView();
    const fill = screen.getByTestId("sector-period-cell-beta-1M").getAttribute("data-fill")!;
    const ink = screen.getByTestId("sector-period-value-beta-1M").style.color;
    expect(contrastRatio(ink, fill)).toBeGreaterThanOrEqual(4.5);
    expect(ink).toBe(sectorPeriodInkFor(fill, false));

    // Every stop at full strength, and every stop faded over the panel for
    // small-n cells: the picked ink (TEXT_ON_ACCENT/VIZ_BG anchors) clears AA.
    for (const stop of VIZ_SCALE_PNL) {
      expect(contrastRatio(sectorPeriodInkFor(stop, false), stop), `${stop} solid`).toBeGreaterThanOrEqual(4.5);
      const fadedBg = compositeOver(stop, VIZ_PANEL, SECTOR_PERIOD_SMALL_N_ALPHA);
      expect(
        contrastRatio(sectorPeriodInkFor(stop, true), fadedBg),
        `${stop} faded`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(sectorPeriodInkFor(stop, true)).toBe(
        sectorPeriodInkFor(fadedBg, false),
      );
    }
    expect(TEXT_ON_ACCENT).toBeDefined();
  });

  test("sector rows never forward a click to onSymbolClick", () => {
    const onSymbolClick = renderView();
    expect(screen.getByTestId("sector-period-row-alpha").tagName).toBe("DIV");
    fireEvent.click(screen.getByTestId("sector-period-row-alpha"));
    fireEvent.click(screen.getByTestId("sector-period-cell-beta-1D"));
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  test("absent aggregates show the explicit empty state even when rows carry data (unfiltered: no recompute fallback)", () => {
    renderView(null);
    const empty = screen.getByTestId("sector-period-empty");
    expect(empty).toHaveTextContent("No sector period data.");
    expect(empty).toHaveClass("flex-none", "py-6");
    expect(empty).not.toHaveClass("flex-1", "min-h-0");
    expect(screen.queryAllByTestId(/^sector-period-cell-/)).toHaveLength(0);
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("0 sectors · 0 stocks");
    cleanup();

    renderView({});
    expect(screen.getByTestId("sector-period-empty")).toBeInTheDocument();
  });

  test("no legend ramp at narrow width: footnote note only, extents live in the headers", () => {
    viewport.narrow = true;
    renderView();

    expect(screen.queryByTestId("sector-period-legend")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-period-legend-ramp")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-period-legend-text")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-period-note-text")).toHaveTextContent(
      "median by sector · n = quoted names",
    );
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent("±7.50%");
  });

  test("no legend ramp at wide width either: the footnote and header extents carry the scale", () => {
    renderView();
    expect(screen.queryByTestId("sector-period-legend")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-period-legend-ramp")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-period-note")).toBeInTheDocument();
    expect(screen.getByTestId("sector-period-note-text")).toHaveTextContent(
      "median by sector · n = quoted names",
    );
    expect(screen.getByTestId("sector-period-head-extent-1W")).toHaveTextContent("±3.00%");
  });

  test("a true zero median keeps the solid neutral fill and 0.00% text, distinct from a null cell", () => {
    renderView({
      sector_period: [
        {
          sector: "Zero",
          n: 1,
          cells: [
            { period: "1D", median: 0, n: 1 },
            { period: "1W", median: 0, n: 1 },
            { period: "1M", median: 0, n: 1 },
          ],
        },
        {
          sector: "Nullsec",
          n: 1,
          cells: [
            { period: "1D", median: null, n: 0 },
            { period: "1W", median: null, n: 0 },
            { period: "1M", median: null, n: 0 },
          ],
        },
      ],
    });
    const zeroCell = screen.getByTestId("sector-period-cell-zero-1D");
    expect(zeroCell).toHaveAttribute("data-fill", VIZ_SCALE_PNL[4]);
    // n=1: the fill layer fades (small-n), the value text does not.
    expect(zeroCell).toHaveAttribute("data-faded", "true");
    expect(screen.getByTestId("sector-period-value-zero-1D")).toHaveTextContent("0.00%");
    expect(zeroCell.style.getPropertyValue("border-style")).not.toBe("dashed");

    const nullCell = screen.getByTestId("sector-period-cell-nullsec-1D");
    expect(nullCell).toHaveAttribute("data-fill", VIZ_BG);
    expect(nullCell.style.getPropertyValue("border-style")).toBe("dashed");
    expect(screen.getByTestId("sector-period-value-nullsec-1D")).toHaveTextContent("n/a");
    expect(screen.getByTestId("sector-period-value-nullsec-1D")).not.toHaveTextContent("0.00%");
  });

  test("cells pair their aria-label with an img role and keep the full title", () => {
    renderView();
    const cell = screen.getByTestId("sector-period-cell-alpha-1D");
    expect(cell).toHaveAttribute("role", "img");
    expect(cell).toHaveAttribute("aria-label", "Alpha 1D median +7.50% of 110");
    expect(cell).toHaveAttribute("title", "Alpha · 1D median +7.50% (n 110)");
  });

  test("sector label lines break only at spaces at the 390px column budget", () => {
    expect(SECTOR_LABEL_MAX_CHARS).toBe(14);
    expect(sectorLabelLines("Producer Manufacturing", SECTOR_LABEL_MAX_CHARS)).toEqual([
      "Producer",
      "Manufacturing",
    ]);
    expect(sectorLabelLines("Communications", SECTOR_LABEL_MAX_CHARS)).toEqual(["Communications"]);

    const names = [
      "Producer Manufacturing",
      "Communications",
      "Electronic Technology",
      "Consumer Non-Durables",
      "Retail Trade",
    ];
    for (const name of names) {
      const lines = sectorLabelLines(name, SECTOR_LABEL_MAX_CHARS);
      // Re-joining on a space must reproduce the name: a mid-word cut would
      // insert a space inside a word and fail this equality.
      expect(lines.join(" ")).toBe(name);
      for (const line of lines) {
        expect(name).toContain(line);
        expect(line.length).toBeGreaterThan(0);
      }
    }
  });

  test("shipped null cells render n/a with n 0, never NaN or a fabricated median", () => {
    renderView({
      sector_period: [
        {
          sector: "Alpha",
          n: 2,
          cells: [
            { period: "1D", median: null, n: 0 },
            { period: "1W", median: null, n: 0 },
            { period: "1M", median: null, n: 0 },
          ],
        },
      ],
    });
    for (const period of ["1D", "1W", "1M"]) {
      const cell = screen.getByTestId(`sector-period-cell-alpha-${period}`);
      expect(cell).toHaveAttribute("data-median", "n/a");
      expect(cell).toHaveAttribute("data-n", "0");
      expect(cell).toHaveAttribute("data-fill", VIZ_BG);
      expect(cell.style.getPropertyValue("border-style")).toBe("dashed");
      expect(screen.getByTestId(`sector-period-value-alpha-${period}`)).toHaveTextContent("n/a");
    }
    expect(screen.getByTestId("sector-period-row-alpha")).toHaveAttribute(
      "title",
      "Alpha · n 2 · 1D median n/a (n 0) · 1W median n/a (n 0) · 1M median n/a (n 0)",
    );
    expect(document.body.textContent).not.toContain("NaN");
  });

  test("single-stock shipped sector renders one honest row regardless of the rows prop", () => {
    renderView(
      {
        sector_period: [
          {
            sector: "Solo",
            n: 1,
            cells: [
              { period: "1D", median: 1.5, n: 1 },
              { period: "1W", median: null, n: 0 },
              { period: "1M", median: -2, n: 1 },
            ],
          },
        ],
      },
      [
        row("ONLY", { sector: "Solo", change: 9, perfW: 9, perf1m: 9 }),
        null as unknown as MarketRow,
        row("BLANK", { sector: "   ", change: 9, perfW: 9, perf1m: 9 }),
      ],
    );
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("1 sectors · 1 stocks");
    expect(screen.getByTestId("sector-period-value-solo-1W")).toHaveTextContent("n/a");
    expect(screen.getByTestId("sector-period-value-solo-1D")).toHaveTextContent("+1.50%");
    expect(document.body.innerHTML).not.toContain("NaN");
  });

  test("label and extent helpers survive non-string and null input", () => {
    expect(sectorLabelLines(null as unknown as string, SECTOR_LABEL_MAX_CHARS)).toEqual([""]);
    expect(sectorLabelLines(undefined as unknown as string, SECTOR_LABEL_MAX_CHARS)).toEqual([""]);
    expect(sectorLabelLines(42 as unknown as string, SECTOR_LABEL_MAX_CHARS)).toEqual([""]);
    expect(sectorPeriodExtent(null as unknown as SectorPeriodRow[])).toBe(0.5);
    expect(sectorPeriodColor(Number.NaN, 2)).toBe(VIZ_BG);
  });

  test("rendered label cells truncate on one 28px row and keep the full row title", () => {
    renderView();
    const label = screen.getByTestId("sector-period-label-alpha");
    expect(label).not.toHaveClass("break-words");
    expect(label).toHaveClass("truncate", "min-w-0");
    expect(label).toHaveAttribute("title", "Alpha");
    // 180px label track + capped 120px cells, left-aligned — never billboards.
    const row = screen.getByTestId("sector-period-row-alpha");
    expect(row.style.getPropertyValue("grid-template-columns")).toContain("180px");
    expect(row.style.getPropertyValue("grid-template-columns")).toContain("repeat(3");
    expect(screen.getByTestId("sector-period-cell-alpha-1D")).toHaveClass("h-7");

    expect(row).toHaveAttribute(
      "title",
      "Alpha · n 120 · 1D median +7.50% (n 110) · 1W median -1.25% (n 115) · 1M median 0.00% (n 120)",
    );
  });

  test("no company logos: rows and cells are sector medians, never a single symbol", () => {
    renderView();
    // The aggregate payload carries only sector names and medians — there is
    // no symbol/logoid to badge, so a sector label must never gain an avatar.
    expect(screen.queryAllByTestId("symbol-avatar")).toHaveLength(0);
    expect(document.querySelector('img[src*="/api/logos/"]')).toBeNull();
    expect(screen.getByTestId("sector-period-row-alpha").querySelector('[data-testid="symbol-avatar"]')).toBeNull();
    expect(screen.getByTestId("sector-period-label-alpha")).toHaveTextContent("Alpha");
  });
});

describe("SectorPeriodView — filtered recompute parity with backend _sector_period", () => {
  // Backend field mapping (api/market_screen/snapshot.py): 1D ← `change`,
  // 1W ← `perf_w` (TV `Perf.W` → frontend `perfW`), 1M ← `perf_1m`
  // (TV `Perf.1M` → frontend `perf1m`). Blank/missing sectors are dropped
  // by `_rows_by_sector` entirely (no "Unclassified" bucket here).
  const FILTERED_ROWS: MarketRow[] = [
    row("A1", { sector: "Alpha", change: 1, perfW: 2, perf1m: 3 }),
    row("A2", { sector: "Alpha", change: 99, perfW: 4, perf1m: 5 }),
    row("A3", { sector: "Alpha", change: 2, perfW: null, perf1m: null }),
    row("A4", { sector: "Alpha", change: null, perfW: 1, perf1m: null }),
    row("B1", { sector: "Beta", change: -1, perfW: -2, perf1m: -3 }),
    row("D1", { sector: "Delta", change: -5, perfW: 10, perf1m: -10 }),
    row("D2", { sector: "Delta", change: 5, perfW: -10, perf1m: 10 }),
    row("G1", { sector: "Gamma", change: Number.NaN, perfW: null, perf1m: Number.POSITIVE_INFINITY }),
    row("G2", { sector: "Gamma", change: null, perfW: null, perf1m: null }),
    row("X1", { sector: "   ", change: 1000, perfW: 1000, perf1m: 1000 }),
    row("X2", { sector: null, change: 1000, perfW: 1000, perf1m: 1000 }),
    null as unknown as MarketRow,
  ];

  test("parity: finite-only medians (odd + even), cell n vs membership n, blank sectors dropped, 1D-desc/null-last order, extent over recomputed medians", () => {
    const sectors = sectorPeriodRowsFromRows(FILTERED_ROWS);
    expect(sectors).toEqual([
      {
        sector: "Alpha",
        n: 4,
        cells: [
          { period: "1D", median: 2, n: 3 },
          { period: "1W", median: 2, n: 3 },
          { period: "1M", median: 4, n: 2 },
        ],
      },
      {
        sector: "Delta",
        n: 2,
        cells: [
          { period: "1D", median: 0, n: 2 },
          { period: "1W", median: 0, n: 2 },
          { period: "1M", median: 0, n: 2 },
        ],
      },
      {
        sector: "Beta",
        n: 1,
        cells: [
          { period: "1D", median: -1, n: 1 },
          { period: "1W", median: -2, n: 1 },
          { period: "1M", median: -3, n: 1 },
        ],
      },
      {
        sector: "Gamma",
        n: 2,
        cells: [
          { period: "1D", median: null, n: 0 },
          { period: "1W", median: null, n: 0 },
          { period: "1M", median: null, n: 0 },
        ],
      },
    ]);
    // Extent is over medians (Delta's ±10 raw values cancel to 0 medians), floor 0.5 from below.
    expect(sectorPeriodExtent(sectors)).toBe(4);
    expect(sectorPeriodRowsFromRows(ROWS)).toEqual([
      {
        sector: "Alpha",
        n: 3,
        cells: [
          { period: "1D", median: 2, n: 3 },
          { period: "1W", median: 3, n: 2 },
          { period: "1M", median: 4, n: 2 },
        ],
      },
      {
        sector: "Beta",
        n: 1,
        cells: [
          { period: "1D", median: -1, n: 1 },
          { period: "1W", median: -2, n: 1 },
          { period: "1M", median: -3, n: 1 },
        ],
      },
    ]);
    expect(sectorPeriodRowsFromRows(null)).toEqual([]);
    expect(sectorPeriodRowsFromRows(undefined)).toEqual([]);
    expect(sectorPeriodRowsFromRows([])).toEqual([]);
  });

  test("filtered: groups come from rows even when aggregates (and their shipped extent) differ, with disclosure note", () => {
    renderView({ sector_period: { rows: AGGREGATE_ROWS, extent: 20 } }, ROWS, vi.fn(), true);
    expect(screen.getByTestId("sector-period-filtered-note")).toHaveTextContent("Filtered subset · 4 stocks");
    const alpha1d = screen.getByTestId("sector-period-cell-alpha-1D");
    expect(alpha1d).toHaveAttribute("data-median", "2.0000");
    expect(screen.getByTestId("sector-period-value-alpha-1D")).toHaveTextContent("+2.00%");
    expect(screen.getByTestId("sector-period-cell-beta-1D")).toHaveAttribute("data-median", "-1.0000");
    // Membership counts come from the filtered rows (3 + 1), not the shipped aggregates (120 + 80).
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("2 sectors · 4 stocks");
    expect(screen.getByTestId("sector-period-row-alpha")).toHaveAttribute(
      "title",
      "Alpha · n 3 · 1D median +2.00% (n 3) · 1W median +3.00% (n 2) · 1M median +4.00% (n 2)",
    );
    // Per-period extents recompute over the filtered medians: 1D peaks at
    // Alpha's 2 (not the old global max |4| from 1M, nor the shipped 20).
    expect(alpha1d).toHaveAttribute("data-fill", sectorPeriodColor(2, 2));
    expect(screen.getByTestId("sector-period-head-extent-1D")).toHaveTextContent("±2.00%");
    expect(screen.getByTestId("sector-period-head-extent-1M")).toHaveTextContent("±4.00%");
  });

  test("unfiltered (explicit false): aggregates win and no disclosure note", () => {
    renderView(AGGREGATES, ROWS, vi.fn(), false);
    expect(screen.queryByTestId("sector-period-filtered-note")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-period-cell-alpha-1D")).toHaveAttribute("data-median", "7.5000");
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("2 sectors · 200 stocks");
  });

  test("filtered with no rows: honest empty state, no aggregates fallback and no disclosure note", () => {
    renderView(AGGREGATES, [], vi.fn(), true);
    expect(screen.getByTestId("sector-period-empty")).toHaveTextContent("No sector period data.");
    expect(screen.queryAllByTestId(/^sector-period-cell-/)).toHaveLength(0);
    expect(screen.queryByTestId("sector-period-filtered-note")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-period-count")).toHaveTextContent("0 sectors · 0 stocks");
    cleanup();

    // Blank-sector rows are dropped by the recompute, so they cannot resurrect aggregates either.
    renderView(AGGREGATES, [row("BLANK", { sector: "   ", change: 9, perfW: 9, perf1m: 9 })], vi.fn(), true);
    expect(screen.getByTestId("sector-period-empty")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^sector-period-cell-/)).toHaveLength(0);
  });
});
