// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemo, createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import { RouterContext } from "@solidjs/router";
import { lerpRgb } from "@/components/heatmap/heatmapUtils";
import { contrastRatio } from "@/utils/contrast";
import {
  SECTOR_HEATMAP_FILLS,
  SECTOR_HEATMAP_INK,
  SectorHeatmapView,
  buildSectorTreemapOption,
  buildStockLogoOverlaySeries,
  fitStockLogoVisibility,
  fitTreemapLabelVisibility,
  sectorHeatmapDefaultSector,
  sectorHeatmapFill,
  sectorTileName,
  sectorTileTextColor,
  stockTileInitials,
  stockTileLogoFits,
  stockTileLogoPlacement,
  stockTileLogoSize,
  stockTileLogoTier2Size,
  treemapLabelFits,
  type ViewMode,
} from "./SectorHeatmapView";
import {
  RAMP_GREEN,
  RAMP_NEUTRAL,
  RAMP_RED,
  RAMP_STRONG_GREEN,
  RAMP_STRONG_RED,
  SECTOR_GREEN,
  SECTOR_LIGHT_GREEN,
  SECTOR_LIGHT_RED,
  SECTOR_NEUTRAL,
  SECTOR_RED,
  SECTOR_STRONG_GREEN,
  SECTOR_STRONG_RED,
  TEXT_ON_ACCENT,
} from "@/ui/palette";
import { logoUrl, symbolLogoUrl } from "@/config/logos";
import { SectorHeatmapControls } from "./SectorHeatmapContext";
import type { HeatmapStock } from "../../api/heatmap";
import type { SectorItem } from "../../types/sector";

const chartStub = vi.hoisted(() => ({
  handlers: {} as Record<string, (params: unknown) => void>,
  on: vi.fn(),
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

function stock(symbol: string, change_pct = 1): HeatmapStock {
  return {
    symbol,
    name: symbol,
    sector: "IT",
    market_cap: 100,
    pe_ratio: 20,
    pb_ratio: 3,
    dividend_yield: null,
    perf_1y: 10,
    roe: 15,
    high_52w: 100,
    low_52w: 50,
    price: 90,
    change_pct,
  };
}

const sector: SectorItem = {
  sector: "IT",
  avg_change: 1.2,
  stock_count: 50,
  advances: 30,
  declines: 20,
  avg_rsi: 55,
  avg_adx: 26,
  top_movers: "TCS(1.20%)",
};

function sectorRow(name: string, avgChange: number, stockCount: number): SectorItem {
  return {
    sector: name,
    avg_change: avgChange,
    stock_count: stockCount,
    advances: Math.round(stockCount / 2),
    declines: stockCount - Math.round(stockCount / 2),
    avg_rsi: 55,
    avg_adx: 26,
    top_movers: `${name} leaders`,
  };
}

const SIX_SECTORS: SectorItem[] = [
  sectorRow("IT", 2.5, 50),
  sectorRow("Banking", -1.25, 40),
  sectorRow("Pharma", 0.4, 35),
  sectorRow("Auto", -0.35, 30),
  sectorRow("FMCG", 0, 25),
  sectorRow("Energy", 3.1, 20),
];

const SIX_SECTOR_TABLE = [
  ["IT", "+2.50%", 50],
  ["Banking", "-1.25%", 40],
  ["Pharma", "+0.40%", 35],
  ["Auto", "-0.35%", 30],
  ["FMCG", "0.00%", 25],
  ["Energy", "+3.10%", 20],
] as const;

function renderView(props: {
  viewMode: ViewMode;
  stocks?: HeatmapStock[];
  sectors?: SectorItem[];
  onSymbolClick?: (symbol: string) => void;
}) {
  return render(() => (
    <UIProvider>
      <SectorHeatmapView
        viewMode={props.viewMode}
        stocks={props.stocks ?? []}
        sectors={props.sectors ?? []}
        metric="change_pct"
        onSymbolClick={props.onSymbolClick}
      />
    </UIProvider>
  ));
}

type ChartTile = { name: string; label: { color: string }; itemStyle: { color: string } };

function lastChartTiles(): ChartTile[] {
  const calls = chartStub.setOption.mock.calls;
  const option = calls[calls.length - 1][0] as { series: Array<{ data: ChartTile[] }> };
  return option.series[0].data;
}

function lastChartTileNames(): string[] {
  return lastChartTiles().map((tile) => tile.name);
}

// Resize-capable matchMedia stub: only the heatmap's 900px query flips, and
// listeners receive the change event useMediaQuery subscribes to.
let restoreMatchMedia: (() => void) | null = null;
function stubNarrowMatchMedia(initialNarrow: boolean) {
  let narrow = initialNarrow;
  const listeners = new Set<{ query: string; fn: (event: { matches: boolean }) => void }>();
  const matchesFor = (query: string) => (query.includes("max-width: 900px") ? narrow : false);
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return matchesFor(query);
    },
    media: query,
    onchange: null,
    addListener: (fn: (event: { matches: boolean }) => void) => listeners.add({ query, fn }),
    removeListener: (fn: (event: { matches: boolean }) => void) => {
      for (const entry of listeners) if (entry.fn === fn) listeners.delete(entry);
    },
    addEventListener: (_type: string, fn: (event: { matches: boolean }) => void) =>
      listeners.add({ query, fn }),
    removeEventListener: (_type: string, fn: (event: { matches: boolean }) => void) => {
      for (const entry of listeners) if (entry.fn === fn) listeners.delete(entry);
    },
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  restoreMatchMedia = () => {
    window.matchMedia = original;
    restoreMatchMedia = null;
  };
  return {
    setNarrow: (value: boolean) => {
      if (value === narrow) return;
      narrow = value;
      for (const entry of listeners) entry.fn({ matches: matchesFor(entry.query) });
    },
  };
}

function stockInSector(symbol: string, sectorName: string, change_pct = 1): HeatmapStock {
  return { ...stock(symbol, change_pct), sector: sectorName };
}

const NARROW_SECTORS: SectorItem[] = [
  sectorRow("Finance", 0.45, 71),
  sectorRow("Pharma", -0.2, 40),
  sectorRow("IT", 2.5, 12),
];

const NARROW_STOCKS: HeatmapStock[] = [
  stockInSector("FINA", "Finance", 2),
  stockInSector("FINB", "Finance", -1),
  stockInSector("PHAR", "Pharma", 1),
  stockInSector("ITA", "IT", 3),
];

// Mirrors SectorPage: the filter signal owns the select value, and the stock
// payload is the owner's (already fetch-filtered) list for that filter.
function renderControlledHeatmap(initialMode: ViewMode = "stock") {
  const onSymbolClick = vi.fn();
  let setFilterSignal: ((value: string | null) => void) | null = null;
  let setModeSignal: ((value: ViewMode) => void) | null = null;
  const utils = render(() => {
    const [filter, setFilter] = createSignal<string | null>(null);
    const [mode, setMode] = createSignal<ViewMode>(initialMode);
    setFilterSignal = setFilter;
    setModeSignal = setMode;
    const stocks = createMemo(() =>
      filter() == null ? NARROW_STOCKS : NARROW_STOCKS.filter((s) => s.sector === filter()),
    );
    return (
      <UIProvider>
        <SectorHeatmapControls
          viewMode={mode()}
          onViewModeChange={setMode}
          metric="change_pct"
          onMetricChange={() => {}}
          sectorFilter={filter()}
          sectorOptions={NARROW_SECTORS.map((s) => ({ value: s.sector, label: s.sector }))}
          onSectorFilterChange={setFilter}
        />
        <SectorHeatmapView
          viewMode={mode()}
          sectors={NARROW_SECTORS}
          stocks={stocks()}
          metric="change_pct"
          loading={false}
          error={null}
          onSymbolClick={onSymbolClick}
          sectorFilter={filter()}
          onSectorFilterChange={setFilter}
        />
      </UIProvider>
    );
  });
  return {
    ...utils,
    onSymbolClick,
    setFilter: (value: string | null) => setFilterSignal?.(value),
    setMode: (value: ViewMode) => setModeSignal?.(value),
  };
}

function sectorSelect(): HTMLSelectElement {
  return screen.getByTestId("sector-heatmap-sector-filter").querySelector("select") as HTMLSelectElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  chartStub.handlers = {};
  chartStub.on.mockImplementation((event: string, handler: (params: unknown) => void) => {
    chartStub.handlers[event] = handler;
  });
});

afterEach(() => {
  cleanup();
  restoreMatchMedia?.();
});

describe("SectorHeatmapView symbol clickability", () => {
  test("stock tiles are exposed as focusable buttons with Enter/Space and no raw chart href", () => {
    const onSymbolClick = vi.fn();
    renderView({ viewMode: "stock", stocks: [stock("TCS"), stock("INFY")], onSymbolClick });

    const rail = screen.getByTestId("sector-heatmap-symbol-rail");
    expect(rail).toHaveAttribute("role", "group");
    expect(rail.querySelector('a[href^="/chart/"]')).toBeNull();

    const tcs = screen.getByTestId("sector-heatmap-symbol-TCS");
    expect(tcs.tagName).toBe("BUTTON");
    expect(tcs).toHaveAttribute("aria-label", "Open TCS chart");

    fireEvent.click(tcs);
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("TCS");

    const infy = screen.getByTestId("sector-heatmap-symbol-INFY");
    fireEvent.keyDown(infy, { key: "Enter" });
    expect(onSymbolClick).toHaveBeenLastCalledWith("INFY");
    fireEvent.keyDown(infy, { key: " " });
    expect(onSymbolClick).toHaveBeenCalledTimes(3);
    expect(onSymbolClick).toHaveBeenLastCalledWith("INFY");
  });

  test("canvas tile click opens the same dock handler", async () => {
    const onSymbolClick = vi.fn();
    renderView({ viewMode: "stock", stocks: [stock("TCS")], onSymbolClick });

    await waitFor(() => expect(chartStub.on).toHaveBeenCalledWith("click", expect.any(Function)));
    chartStub.handlers.click?.({ name: "TCS" });

    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("TCS");
  });

  test("sector view has no symbol rail and its sector tiles do not open charts", async () => {
    const onSymbolClick = vi.fn();
    renderView({ viewMode: "sector", sectors: [sector], onSymbolClick });

    expect(screen.queryByTestId("sector-heatmap-symbol-rail")).not.toBeInTheDocument();
    await waitFor(() => expect(chartStub.on).toHaveBeenCalled());
    chartStub.handlers.click?.({ name: "IT" });
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  test("sector canvas click navigates to the market screener seeded with that sector", async () => {
    const navigate = vi.fn();
    const onSymbolClick = vi.fn();
    render(() => (
      <RouterContext.Provider value={{ navigatorFactory: () => navigate } as never}>
        <UIProvider>
          <SectorHeatmapView
            viewMode="sector"
            stocks={[]}
            sectors={[sectorRow("Consumer Non-Durables", 1, 20), sector]}
            metric="change_pct"
            onSymbolClick={onSymbolClick}
          />
        </UIProvider>
      </RouterContext.Provider>
    ));

    await waitFor(() => expect(chartStub.on).toHaveBeenCalledWith("click", expect.any(Function)));
    chartStub.handlers.click?.({ name: "Consumer Non-Durables" });

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(
      "/screener/market?sector=Consumer%20Non-Durables&vis=sector",
    );
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  test("the keyboard rail is capped so a full snapshot cannot mount hundreds of buttons", () => {
    const onSymbolClick = vi.fn();
    const stocks = Array.from({ length: 45 }, (_, i) => stock(`S${i}`, i));
    renderView({ viewMode: "stock", stocks, onSymbolClick });

    expect(screen.getAllByTestId(/^sector-heatmap-symbol-S/)).toHaveLength(40);
  });
});

describe("SectorHeatmapView accessibility and label contrast", () => {
  test("sector heatmap exposes an accessible name, description and focus target", () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });

    const chart = screen.getByTestId("sector-heatmap-chart");
    expect(chart).toHaveAttribute("role", "img");
    expect(chart).toHaveAttribute("aria-label", "Sector performance heatmap");
    expect(chart).toHaveAttribute("tabindex", "0");

    const descriptionId = chart.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    const description = document.getElementById(descriptionId!);
    expect(description).not.toBeNull();
    expect(description).toHaveClass("sr-only");
    expect(description).toHaveTextContent("6 sectors");
    expect(description).toHaveTextContent(/average change/i);
    expect(description).toHaveTextContent(/text table/i);
    expect(description).toBe(screen.getByTestId("sector-heatmap-description"));
  });

  test("hidden data table lists every sector with its average change and stock count", () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });

    const table = screen.getByTestId("sector-heatmap-data");
    expect(table.tagName).toBe("TABLE");
    expect(table).toHaveClass("sr-only");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Sector", "Average change", "Stocks"]);
    expect(within(table).getAllByRole("row")).toHaveLength(SIX_SECTORS.length + 1);

    for (const [name, avgChange, stockCount] of SIX_SECTOR_TABLE) {
      const row = within(table).getByText(name).closest("tr");
      expect(row, `${name} row`).not.toBeNull();
      expect(row).toHaveTextContent(avgChange);
      expect(row).toHaveTextContent(String(stockCount));
    }
  });

  test("uses compact tile labels that fit a phone tile", () => {
    expect(sectorTileName("Consumer Non-Durables", true)).toBe("NonDur");
    expect(sectorTileName("Communications", false)).toBe("Comms");
    expect(sectorTileName("Unknown Sector", true)).toBe("Unknown Sector");
  });

  test("keeps compact legend names unique", () => {
    const names = [
      "Technology Services",
      "Energy Minerals",
      "Non-Energy Minerals",
      "Commercial Services",
      "Producer Manufacturing",
      "Finance",
      "Health Technology",
      "Industrial Services",
      "Utilities",
      "Distribution Services",
      "Process Industries",
      "Electronic Technology",
      "Health Services",
      "Consumer Durables",
      "Communications",
      "Consumer Non-Durables",
      "Transportation",
      "Retail Trade",
      "Consumer Services",
      "Miscellaneous",
    ];
    const compact = names.map((name) => sectorTileName(name, true));
    expect(new Set(compact).size).toBe(compact.length);
    expect(sectorTileName("Health Technology", true)).toBe("HealthTech");
    expect(sectorTileName("Health Services", true)).toBe("HealthSvcs");
  });

  test("requires the real tile rect to fit both label lines", () => {
    // The 390 failure case: a 37px-wide Technology/Utilities tile.
    expect(treemapLabelFits("Tech", "4.02%", 37, 135)).toBe(false);
    expect(treemapLabelFits("Util.", "0.14%", 37, 86)).toBe(false);
    // A tall Finance tile carries the same two lines comfortably.
    expect(treemapLabelFits("Finance", "0.18%", 212, 143)).toBe(true);
    expect(treemapLabelFits("Cons. Non-Dur.", "-0.97%", 208, 68)).toBe(true);
  });

  test("shows a visible direct-label legend for sector tiles too small to label", () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });

    const legend = screen.getByTestId("sector-heatmap-legend");
    expect(screen.getAllByTestId(/^sector-heatmap-legend-/)).toHaveLength(SIX_SECTORS.length);
    for (const [name, avgChange] of SIX_SECTOR_TABLE) {
      expect(legend).toHaveTextContent(name === "FMCG" ? "FMCG" : name);
      expect(legend).toHaveTextContent(avgChange);
    }
    expect(within(legend).getByTestId("sector-heatmap-legend-FMCG")).toHaveTextContent(
      "0.00%",
    );
  });

  test("legend items share one aligned dot/name/value grid at every width", () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });

    const legend = screen.getByTestId("sector-heatmap-legend");
    // Even auto-fill tracks instead of five fixed columns with ragged gaps.
    expect(legend.className).toContain("auto-fill");

    const item = screen.getByTestId("sector-heatmap-legend-IT");
    expect(item.className).toContain("grid-cols-[6px_minmax(0,1fr)_52px]");
    expect(item).toHaveTextContent("+2.50%");
    const value = [...item.querySelectorAll("span")].at(-1) as HTMLElement;
    expect(value).toHaveClass("text-right", "tabular-nums");
  });

  test("signs tile labels exactly like the legend", async () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const calls = chartStub.setOption.mock.calls;
    const option = calls[calls.length - 1][0] as {
      series: Array<{ label: { formatter: (params: unknown) => string } }>;
    };
    const format = option.series[0].label.formatter;
    expect(format({ data: { avg_change: 2.5, displayName: "IT" }, name: "IT" })).toBe("IT\n+2.50%");
    expect(format({ data: { avg_change: -1.25, displayName: "Banking" }, name: "Banking" })).toBe(
      "Banking\n-1.25%",
    );
    expect(format({ data: { avg_change: 0, displayName: "FMCG" }, name: "FMCG" })).toBe(
      "FMCG\n0.00%",
    );
  });

  test("every rendered sector tile label ink clears 4.5:1 against its fill", async () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const tiles = lastChartTiles();
    expect(tiles).toHaveLength(SIX_SECTORS.length);

    for (const tile of tiles) {
      expect(tile.label.color, `${tile.name} ink`).toBe(SECTOR_HEATMAP_INK);
      const ratio = contrastRatio(tile.label.color, tile.itemStyle.color);
      expect(
        ratio,
        `${tile.name}: ${tile.label.color} on ${tile.itemStyle.color} = ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("stock-mode tile labels also clear 4.5:1 against their fills", async () => {
    const stocks = [-10, -5, -2, 0, 2, 5, 10].map((change, i) => stock(`S${i}`, change));
    renderView({ viewMode: "stock", stocks });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const tiles = lastChartTiles();
    expect(tiles).toHaveLength(stocks.length);

    for (const tile of tiles) {
      expect(tile.label.color, `${tile.name} ink`).toBe(sectorTileTextColor(tile.itemStyle.color));
      const ratio = contrastRatio(tile.label.color, tile.itemStyle.color);
      expect(
        ratio,
        `${tile.name}: ${tile.label.color} on ${tile.itemStyle.color} = ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("tile label ink clears AA at every stop of the sector colour ramp", () => {
    for (let step = 0; step <= 100; step++) {
      const fill = lerpRgb(step);
      const ink = sectorTileTextColor(fill);
      const ratio = contrastRatio(ink, fill);
      expect(ratio, `${fill} -> ${ink} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("SectorHeatmapView sector-mode muted fills and encoding caption", () => {
  const BUCKET_SECTORS: SectorItem[] = [
    sectorRow("StrongUp", 3.1, 50),
    sectorRow("FaintUp", 1.0, 40),
    sectorRow("Flat", 0, 30),
    sectorRow("FaintDown", -0.5, 25),
    sectorRow("MildDown", -2.0, 20),
    sectorRow("StrongDown", -3.2, 15),
  ];

  test("sector fills are the exact muted SECTOR_* buckets, never the saturated RAMP_* ramp", async () => {
    expect(sectorHeatmapFill(3.1)).toBe(SECTOR_STRONG_GREEN);
    expect(sectorHeatmapFill(2.5)).toBe(SECTOR_STRONG_GREEN);
    expect(sectorHeatmapFill(1.0)).toBe(SECTOR_LIGHT_GREEN);
    expect(sectorHeatmapFill(0.25)).toBe(SECTOR_LIGHT_GREEN);
    expect(sectorHeatmapFill(0.1)).toBe(SECTOR_NEUTRAL);
    expect(sectorHeatmapFill(0)).toBe(SECTOR_NEUTRAL);
    expect(sectorHeatmapFill(-0.25)).toBe(SECTOR_LIGHT_RED);
    expect(sectorHeatmapFill(-1.25)).toBe(SECTOR_RED);
    expect(sectorHeatmapFill(-2.5)).toBe(SECTOR_STRONG_RED);
    expect(sectorHeatmapFill(Number.NaN)).toBe(SECTOR_NEUTRAL);

    renderView({ viewMode: "sector", sectors: BUCKET_SECTORS });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const rampFills = [RAMP_STRONG_GREEN, RAMP_GREEN, RAMP_NEUTRAL, RAMP_RED, RAMP_STRONG_RED];
    for (const tile of lastChartTiles()) {
      expect(SECTOR_HEATMAP_FILLS, `${tile.name} fill`).toContain(tile.itemStyle.color);
      expect(rampFills, `${tile.name} must not use RAMP_*`).not.toContain(tile.itemStyle.color);
    }
  });

  test("one ink for every sector tile, clearing AA on every fill actually used", () => {
    expect(SECTOR_HEATMAP_INK).toBe(TEXT_ON_ACCENT);
    // SECTOR_GREEN is deliberately not a fill: no single ink clears AA on both
    // it (white = 3.98:1) and the dark stops, so white-on-SECTOR_GREEN never renders.
    expect(SECTOR_HEATMAP_FILLS).not.toContain(SECTOR_GREEN);
    expect(contrastRatio(SECTOR_HEATMAP_INK, SECTOR_GREEN)).toBeLessThan(4.5);
    for (const fill of SECTOR_HEATMAP_FILLS) {
      const ratio = contrastRatio(SECTOR_HEATMAP_INK, fill);
      expect(ratio, `${SECTOR_HEATMAP_INK} on ${fill} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("sector tiles never flip label colour and the legend dot matches the tile fill", async () => {
    renderView({ viewMode: "sector", sectors: BUCKET_SECTORS });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const tiles = lastChartTiles();
    expect(new Set(tiles.map((tile) => tile.label.color))).toEqual(new Set([SECTOR_HEATMAP_INK]));

    const calls = chartStub.setOption.mock.calls;
    const option = calls[calls.length - 1][0] as { series: Array<{ label: { color: string } }> };
    expect(option.series[0].label.color).toBe(SECTOR_HEATMAP_INK);

    const rgbOf = (color: string) => color.match(/\d+/g)?.slice(0, 3).join(",") ?? color;
    const tileByName = new Map(tiles.map((tile) => [tile.name, tile.itemStyle.color]));
    for (const sector of BUCKET_SECTORS) {
      const item = screen.getByTestId(`sector-heatmap-legend-${sector.sector}`);
      const dot = item.querySelector("span") as HTMLElement;
      expect(rgbOf(dot.style.backgroundColor), `${sector.sector} legend dot`).toBe(
        rgbOf(tileByName.get(sector.sector) ?? ""),
      );
    }
  });

  test("a visible one-line caption states what sector tile size and colour encode", () => {
    renderView({ viewMode: "sector", sectors: SIX_SECTORS });

    const caption = screen.getByTestId("sector-heatmap-encoding");
    expect(caption.className).not.toContain("sr-only");
    expect(caption).toHaveTextContent(/size.*number of stocks/i);
    expect(caption).toHaveTextContent(/colour.*average change/i);
  });

  test("stock-mode caption states equal size and the colour metric", () => {
    renderView({ viewMode: "stock", stocks: [stock("TCS", 1.2)] });

    const caption = screen.getByTestId("sector-heatmap-encoding");
    expect(caption.className).not.toContain("sr-only");
    expect(caption).toHaveTextContent(/equal size/i);
    expect(caption).toHaveTextContent(/colour.*Day Change/i);
  });
});

type LogoLabel = {
  show?: boolean;
  position?: string;
  formatter?: string;
  rich?: {
    logo?: { width?: number; height?: number; backgroundColor?: { image?: string } };
    badge?: {
      width?: number;
      height?: number;
      fontSize?: number;
      fontWeight?: number;
      color?: string;
      align?: string;
      verticalAlign?: string;
    };
  };
};
type LogoDatum = {
  name?: string;
  value?: number;
  logoBaseShow?: boolean;
  logoSize?: number;
  itemStyle?: unknown;
  label?: LogoLabel;
};
type LogoSeriesOption = {
  tooltip?: { formatter?: (params: unknown) => string };
  series: Array<{
    type?: string;
    silent?: boolean;
    animation?: boolean;
    tooltip?: { show?: boolean };
    emphasis?: { disabled?: boolean };
    color?: string[];
    itemStyle?: { color?: string; borderWidth?: number };
    data?: LogoDatum[];
  }>;
};

function chartOptions(): LogoSeriesOption[] {
  return chartStub.setOption.mock.calls.map((call) => call[0] as LogoSeriesOption);
}

describe("SectorHeatmapView stock logo badges", () => {
  test("sizes badges by sqrt of value share, clamped to 16..36px, and gates tiny tiles", () => {
    expect(stockTileLogoSize(100, 100)).toBe(36);
    expect(stockTileLogoSize(25, 100)).toBe(18);
    expect(stockTileLogoSize(400, 100)).toBe(36);
    // sqrt(0.01)=0.1 and sqrt(0.19)~0.44 fall under the 16px floor ratio.
    expect(stockTileLogoSize(1, 100)).toBeNull();
    expect(stockTileLogoSize(19, 100)).toBeNull();
    expect(stockTileLogoSize(0, 100)).toBeNull();
    expect(stockTileLogoSize(100, 0)).toBeNull();
    expect(stockTileLogoSize("nope", 100)).toBeNull();
  });

  test("rect gate needs the badge plus padding and the two centred label lines", () => {
    // The label block is centred, so Tier 1 needs (h-26)/2 >= 4+size+4, i.e.
    // h >= 2*size+42 — a 70px tile with a 36px badge put the badge on the text.
    expect(stockTileLogoFits(36, 44, 114)).toBe(true);
    expect(stockTileLogoFits(36, 44, 113)).toBe(false);
    expect(stockTileLogoFits(36, 43, 200)).toBe(false);
    expect(stockTileLogoFits(36, 100, 69)).toBe(false);
    expect(stockTileLogoFits(16, 24, 74)).toBe(true);
    expect(stockTileLogoFits(16, 24, 73)).toBe(false);
  });

  test("Tier 2 size is clamp(min(side)-6, 14, 18) and needs the side to fit badge+4", () => {
    // ~28px uniform sector tiles: capped at 18 (5px breathing room per side).
    expect(stockTileLogoTier2Size(28, 28)).toBe(18);
    expect(stockTileLogoTier2Size(24, 24)).toBe(18);
    expect(stockTileLogoTier2Size(23, 100)).toBe(17);
    expect(stockTileLogoTier2Size(20, 20)).toBe(14);
    expect(stockTileLogoTier2Size(18, 100)).toBe(14);
    // Below an 18px side the 14px floor badge no longer fits with padding.
    expect(stockTileLogoTier2Size(17, 100)).toBeNull();
    expect(stockTileLogoTier2Size(100, 17)).toBeNull();
    expect(stockTileLogoTier2Size(16, 16)).toBeNull();
    expect(stockTileLogoTier2Size(0, 28)).toBeNull();
  });

  test("placement: Tier 1 unchanged for large tiles, Tier 2 centred for ~28px tiles, Tier 3 hidden below", () => {
    expect(stockTileLogoPlacement(36, 120, 120)).toEqual({ tier: 1, size: 36, position: "insideTop" });
    expect(stockTileLogoPlacement(36, 44, 114)).toEqual({ tier: 1, size: 36, position: "insideTop" });
    // A 70px-tall tile cannot stack even a 16px badge over centred text: Tier 2.
    expect(stockTileLogoPlacement(36, 44, 70)).toEqual({ tier: 2, size: 18, position: "inside" });
    // Between the two, the badge shrinks to fit Tier 1 (21px on an 85px tile).
    expect(stockTileLogoPlacement(36, 95, 85)).toEqual({ tier: 1, size: 21, position: "insideTop" });
    // The 1600px all-sectors case: uniform ~28px tiles fail Tier 1 outright.
    expect(stockTileLogoPlacement(36, 28, 28)).toEqual({ tier: 2, size: 18, position: "inside" });
    // Tall narrow strip: shrunk to the 20px its width allows, at insideTop.
    expect(stockTileLogoPlacement(36, 28, 100)).toEqual({ tier: 1, size: 20, position: "insideTop" });
    expect(stockTileLogoPlacement(36, 16, 16)).toBeNull();
    // Value-derived size stays a ceiling in Tier 2 (no inflation).
    expect(stockTileLogoPlacement(16, 28, 28)).toEqual({ tier: 2, size: 16, position: "inside" });
  });

  test("overlay series is a silent transparent insideTop badge layer over the main layout", () => {
    const mainData = [
      { name: "BIG", value: 100, logoid: "big-co", itemStyle: { color: "x" }, label: { color: "y" } },
      { name: "TCS", value: 100 },
      { name: "TINY", value: 1 },
      { name: "", value: 100 },
    ];
    const series = buildStockLogoOverlaySeries(mainData, true) as unknown as LogoSeriesOption["series"][number];
    const data = series.data!;

    expect(series.type).toBe("treemap");
    expect(series.silent).toBe(true);
    expect(series.animation).toBe(false);
    expect(series.tooltip).toEqual({ show: false });
    expect(series.emphasis).toEqual({ disabled: true });
    expect(series.color).toEqual(["transparent"]);
    expect(series.itemStyle?.color).toBe("transparent");
    expect(series.itemStyle?.borderWidth).toBe(0);
    // Same order/values as the main series, so the layout lines up tile-for-tile.
    expect(data.map((d) => [d.name, d.value])).toEqual(mainData.map((d) => [d.name, d.value]));
    expect(data[0].itemStyle).toBeUndefined();

    // Stored logoid wins when present.
    expect(data[0].label?.show).toBe(true);
    expect(data[0].label?.position).toBe("insideTop");
    expect(data[0].label?.formatter).toBe("{logo|}");
    expect(data[0].label?.rich?.logo).toEqual({
      backgroundColor: { image: logoUrl("big-co") },
      width: 36,
      height: 36,
    });
    // HeatmapStock has no logoid: the tile resolves via the symbol logo
    // endpoint (stored symbol->logoid mapping) in the same badge box.
    expect(data[1].label?.formatter).toBe("{logo|}");
    expect(data[1].label?.rich?.logo).toEqual({
      backgroundColor: { image: symbolLogoUrl("TCS") },
      width: 36,
      height: 36,
    });
    expect(data[1].label?.rich?.badge).toBeUndefined();
    expect(data[1].logoSize).toBe(36);
    // Tiny-by-value and nameless tiles carry no badge.
    expect(data[2].label?.show).toBe(false);
    expect(data[2].logoBaseShow).toBe(false);
    expect(data[3].label?.show).toBe(false);
  });

  test("badges stay hidden until the idle reveal (logosReady=false)", () => {
    const series = buildStockLogoOverlaySeries([{ name: "TCS", value: 100 }], false);
    const data = series.data as unknown as LogoDatum[];
    expect(data[0].label?.show).toBe(false);
    expect(data[0].logoBaseShow).toBe(false);
  });

  test("symbols outside the endpoint slug shape (&, _) render initials; plain symbols resolve via the symbol endpoint", () => {
    const series = buildStockLogoOverlaySeries(
      [
        { name: "M&M", value: 100 },
        { name: "NAM_INDIA", value: 100 },
        { name: "TCS", value: 100 },
      ],
      true,
    );
    const data = series.data as unknown as LogoDatum[];
    expect(data[0].label?.show).toBe(true);
    expect(data[0].label?.formatter).toBe("{badge|MM}");
    expect(data[1].label?.show).toBe(true);
    expect(data[1].label?.formatter).toBe("{badge|NA}");
    expect(data[2].label?.show).toBe(true);
    for (const datum of [data[0], data[1]]) {
      expect(datum.label?.rich?.badge).toBeTruthy();
      expect(datum.label?.rich?.logo).toBeUndefined();
      expect(JSON.stringify(datum)).not.toContain("/api/logos/");
    }
    expect(data[2].label?.rich?.badge).toBeUndefined();
    expect(data[2].label?.rich?.logo?.backgroundColor?.image).toBe(symbolLogoUrl("TCS"));
  });

  test("initials are the first two letters of the symbol", () => {
    expect(stockTileInitials("TCS")).toBe("TC");
    expect(stockTileInitials("RELIANCE")).toBe("RE");
    expect(stockTileInitials("M&M")).toBe("MM");
    expect(stockTileInitials("BAJAJ-AUTO")).toBe("BA");
    expect(stockTileInitials("360ONE")).toBe("ON");
    expect(stockTileInitials("A")).toBe("A");
    expect(stockTileInitials("")).toBe("");
    expect(stockTileInitials(undefined)).toBe("");
  });

  test("text badge ink is the AA-checked tile ink at the ramp extremes", () => {
    for (const step of [0, 50, 100]) {
      const fill = lerpRgb(step);
      const series = buildStockLogoOverlaySeries(
        [{ name: "M&M", value: 100, itemStyle: { color: fill } }],
        true,
      );
      const datum = (series.data as unknown as LogoDatum[])[0]!;
      const ink = datum.label?.rich?.badge?.color;
      expect(ink, `${fill} badge ink`).toBe(sectorTileTextColor(fill));
      expect(contrastRatio(ink!, fill), `${fill} -> ${ink}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("rows with a valid logoid or stored logoUrl keep the image badge", () => {
    const series = buildStockLogoOverlaySeries(
      [
        { name: "HASID", value: 100, logoid: "has-id-co" },
        { name: "STORED", value: 100, logoUrl: "/api/logos/stored-co.svg" },
      ],
      true,
    );
    const data = series.data as unknown as LogoDatum[];
    expect(data[0].label?.formatter).toBe("{logo|}");
    expect(data[0].label?.rich?.logo?.backgroundColor?.image).toBe(logoUrl("has-id-co"));
    expect(data[0].label?.rich?.badge).toBeUndefined();
    expect(data[1].label?.rich?.logo?.backgroundColor?.image).toBe("/api/logos/stored-co.svg");
    expect(data[1].label?.rich?.badge).toBeUndefined();
  });

  test("stock-mode labels show on Tier 1 tiles and hide where the centred Tier 2 badge sits", () => {
    const overlay = buildStockLogoOverlaySeries(
      [
        { name: "PNB", value: 100 },
        { name: "CUB", value: 100 },
      ],
      true,
    );
    const mainData = [
      { name: "PNB", metricValue: "+1.0%", label: { show: true } },
      { name: "CUB", metricValue: "+1.0%", label: { show: true } },
    ];
    const option = { series: [{ type: "treemap", data: mainData }, overlay] };
    const node = (name: string, width: number, height: number) => ({
      getModel: () => ({ get: () => name }),
      getLayout: () => ({ width, height }),
    });
    const chart = {
      getModel: () => ({
        getSeriesByIndex: () => ({
          getData: () => ({
            tree: {
              root: {
                children: [node("PNB", 120, 120), node("CUB", 60, 40)],
              },
            },
          }),
        }),
      }),
      setOption: vi.fn(),
    };

    expect(fitTreemapLabelVisibility(chart, option)).toBe(true);
    // Large tile: badge at insideTop, two label lines centred below it.
    expect(mainData[0].label.show).toBe(true);
    // 60x40 fits the text alone, but the Tier 2 badge is centred on the same
    // spot, so the text must stay hidden there.
    expect(mainData[1].label.show).toBe(false);
  });

  test("post-layout fit: large tiles keep Tier 1, ~28px tiles drop to a centred Tier 2 logo, sub-minimum tiles hide", () => {
    const overlay = buildStockLogoOverlaySeries(
      [
        { name: "BIG", value: 100 },
        { name: "SMALL", value: 100 },
        { name: "TINY", value: 100 },
      ],
      true,
    );
    const option = { series: [{ type: "treemap", data: [] }, overlay] };
    const node = (name: string, width: number, height: number) => ({
      getModel: () => ({ get: () => name }),
      getLayout: () => ({ width, height }),
    });
    const chart = {
      getModel: () => ({
        getSeriesByIndex: () => ({
          getData: () => ({
            tree: {
              root: {
                children: [node("BIG", 120, 120), node("SMALL", 28, 28), node("TINY", 16, 16)],
              },
            },
          }),
        }),
      }),
      setOption: vi.fn(),
    };

    expect(fitStockLogoVisibility(chart, option)).toBe(true);
    const data = overlay.data as unknown as LogoDatum[];
    // Tier 1 unchanged for a tile that fits badge + labels (symbol-endpoint
    // logo at 36px here — these fixtures carry no logoid).
    expect(data[0].label?.show).toBe(true);
    expect(data[0].label?.position).toBe("insideTop");
    expect(data[0].label?.rich?.logo?.width).toBe(36);
    expect(data[0].label?.rich?.logo?.height).toBe(36);
    // Tier 2: the ~28px uniform tile that previously rendered blank now
    // carries a centred 18px logo only.
    expect(data[1].label?.show).toBe(true);
    expect(data[1].label?.position).toBe("inside");
    expect(data[1].label?.formatter).toBe("{logo|}");
    expect(data[1].label?.rich?.logo).toEqual({
      backgroundColor: { image: symbolLogoUrl("SMALL") },
      width: 18,
      height: 18,
    });
    expect(JSON.stringify(data[1])).toContain(symbolLogoUrl("SMALL"));
    // Tier 3: below the Tier 2 minimum side the badge is hidden.
    expect(data[2].label?.show).toBe(false);
    expect(chart.setOption).toHaveBeenCalledTimes(1);
    // No overlay series (sector mode) is a no-op.
    expect(fitStockLogoVisibility(chart, { series: [{ type: "treemap", data: [] }] })).toBe(false);
  });

  test("post-layout fit moves tiles between tiers on resize, in both directions", () => {
    const overlay = buildStockLogoOverlaySeries([{ name: "TCS", value: 100 }], true);
    const option = { series: [{ type: "treemap", data: [] }, overlay] };
    let width = 28;
    let height = 28;
    const chart = {
      getModel: () => ({
        getSeriesByIndex: () => ({
          getData: () => ({
            tree: {
              root: {
                children: [
                  { getModel: () => ({ get: () => "TCS" }), getLayout: () => ({ width, height }) },
                ],
              },
            },
          }),
        }),
      }),
      setOption: vi.fn(),
    };
    const datum = () => (overlay.data as unknown as LogoDatum[])[0]!;

    // Small: Tier 2 centred 18px logo.
    expect(fitStockLogoVisibility(chart, option)).toBe(true);
    expect(datum().label?.position).toBe("inside");
    expect(datum().label?.rich?.logo?.width).toBe(18);
    expect(datum().label?.rich?.logo?.height).toBe(18);
    // Grow: the immutable Tier-1 base size (36) returns at insideTop — proving
    // Tier 2 did not overwrite logoSize.
    width = 120;
    height = 120;
    expect(fitStockLogoVisibility(chart, option)).toBe(true);
    expect(datum().label?.position).toBe("insideTop");
    expect(datum().label?.rich?.logo?.width).toBe(36);
    expect(datum().label?.rich?.logo?.height).toBe(36);
    expect(datum().logoSize).toBe(36);
    // Shrink below Tier 2: hidden, and a repeat fit at the same size is stable.
    width = 16;
    height = 16;
    expect(fitStockLogoVisibility(chart, option)).toBe(true);
    expect(datum().label?.show).toBe(false);
    expect(fitStockLogoVisibility(chart, option)).toBe(false);
    // Grow back to Tier 2 size: badge reappears (logoBaseShow intact).
    width = 28;
    height = 28;
    expect(fitStockLogoVisibility(chart, option)).toBe(true);
    expect(datum().label?.show).toBe(true);
    expect(datum().label?.position).toBe("inside");
  });

  test("stock mode appends the logo overlay after the idle reveal and keeps the tooltip logo", async () => {
    renderView({ viewMode: "stock", stocks: [stock("TCS"), stock("INFY")] });

    await waitFor(
      () => {
        const ready = chartOptions().find(
          (opt) => opt.series.length === 2 && opt.series[1].data?.[0]?.label?.show === true,
        );
        expect(ready, "a setOption call with visible logo badges").toBeTruthy();
        const overlay = ready!.series[1];
        expect(overlay.silent).toBe(true);
        expect(overlay.animation).toBe(false);
        expect(overlay.data?.[0]?.label?.position).toBe("insideTop");
        // No logoid on HeatmapStock rows: resolves via the symbol endpoint.
        expect(overlay.data?.[0]?.label?.formatter).toBe("{logo|}");
        expect(overlay.data?.[0]?.label?.rich?.logo?.backgroundColor?.image).toBe(
          symbolLogoUrl("TCS"),
        );
        expect(overlay.data?.[0]?.label?.rich?.logo?.width).toBe(36);
        expect(overlay.data?.[0]?.label?.rich?.badge).toBeUndefined();
      },
      { timeout: 3000 },
    );

    const ready = chartOptions().find((opt) => opt.series.length === 2)!;
    const html = ready.tooltip?.formatter?.({ data: ready.series[0].data?.[0] });
    expect(html).toContain(`<img src="${symbolLogoUrl("TCS")}"`);
  });

  test("sector mode is unchanged: a single series and no logo overlay", async () => {
    renderView({ viewMode: "sector", sectors: [sector] });
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    for (const opt of chartOptions()) {
      expect(opt.series).toHaveLength(1);
      expect(opt.series[0].silent).not.toBe(true);
    }
  });
});

describe("SectorHeatmapView narrow decodable default", () => {
  test("default sector is the largest by stock_count, earliest on a tie, null when empty", () => {
    expect(sectorHeatmapDefaultSector(NARROW_SECTORS)).toBe("Finance");
    expect(
      sectorHeatmapDefaultSector([sectorRow("A", 0, 10), sectorRow("B", 0, 10), sectorRow("C", 0, 5)]),
    ).toBe("A");
    expect(sectorHeatmapDefaultSector([])).toBeNull();
  });

  test("narrow stock mode entering with All lands on the default sector and the select shows it", async () => {
    stubNarrowMatchMedia(true);
    renderControlledHeatmap("stock");

    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["FINA", "FINB"]));
    expect(screen.getByTestId("sector-heatmap-chart")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-sector-picker")).not.toBeInTheDocument();
    // The rail follows the same effective sector, never the full mosaic.
    expect(screen.getByTestId("sector-heatmap-symbol-FINA")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-symbol-PHAR")).not.toBeInTheDocument();
  });

  test("entering Stocks from sector mode on narrow also applies the default sector", async () => {
    stubNarrowMatchMedia(true);
    const harness = renderControlledHeatmap("sector");

    harness.setMode("stock");

    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["FINA", "FINB"]));
  });

  test("explicit All on narrow shows the picker instead of chart or rail; picking a sector renders its tiles", async () => {
    stubNarrowMatchMedia(true);
    renderControlledHeatmap("stock");
    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));

    fireEvent.input(sectorSelect(), { target: { value: "" } });

    const picker = await screen.findByTestId("sector-heatmap-sector-picker");
    expect(picker).toHaveTextContent("Pick a sector");
    expect(picker).toHaveTextContent(/too small to label/i);
    expect(screen.queryByTestId("sector-heatmap-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-symbol-rail")).not.toBeInTheDocument();
    // The -list container also matches the prefix; count only the row buttons.
    expect(
      screen.getAllByTestId(/^sector-heatmap-sector-picker-/).filter((el) => el.tagName === "BUTTON"),
    ).toHaveLength(NARROW_SECTORS.length);
    for (const sector of NARROW_SECTORS) {
      const row = screen.getByTestId(`sector-heatmap-sector-picker-${sector.sector}`);
      expect(row.tagName).toBe("BUTTON");
      expect(row).toHaveTextContent(sector.sector);
      expect(row).toHaveTextContent(`${sector.stock_count} stocks`);
    }
    expect(screen.getByTestId("sector-heatmap-sector-picker-Finance")).toHaveTextContent("+0.45%");
    expect(screen.getByTestId("sector-heatmap-sector-picker-Pharma")).toHaveTextContent("-0.20%");

    fireEvent.keyDown(screen.getByTestId("sector-heatmap-sector-picker-Pharma"), { key: "Enter" });

    await waitFor(() => expect(sectorSelect().value).toBe("Pharma"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["PHAR"]));
    expect(screen.queryByTestId("sector-heatmap-sector-picker")).not.toBeInTheDocument();
    expect(screen.getByTestId("sector-heatmap-chart")).toBeInTheDocument();
  });

  test("desktop stock mode with All keeps the unchanged all-sectors mosaic", async () => {
    stubNarrowMatchMedia(false);
    renderControlledHeatmap("stock");

    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    await waitFor(() =>
      expect([...lastChartTileNames()].sort()).toEqual(["FINA", "FINB", "ITA", "PHAR"]),
    );
    expect(sectorSelect().value).toBe("");
    expect(screen.queryByTestId("sector-heatmap-sector-picker")).not.toBeInTheDocument();
  });

  test("resize narrow to desktop keeps the effective sector; desktop to narrow with All re-applies the default", async () => {
    const media = stubNarrowMatchMedia(false);
    renderControlledHeatmap("stock");
    await waitFor(() =>
      expect([...lastChartTileNames()].sort()).toEqual(["FINA", "FINB", "ITA", "PHAR"]),
    );

    // Desktop -> narrow with All: jump to the default sector.
    media.setNarrow(true);
    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["FINA", "FINB"]));

    // Narrow -> desktop: the effective sector stays selected, no jump to All.
    media.setNarrow(false);
    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["FINA", "FINB"]));

    // Back to narrow still Finance; choosing All there opens the picker.
    media.setNarrow(true);
    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    fireEvent.input(sectorSelect(), { target: { value: "" } });
    await screen.findByTestId("sector-heatmap-sector-picker");

    // Picker (All) on desktop restores the mosaic...
    media.setNarrow(false);
    await waitFor(() =>
      expect([...lastChartTileNames()].sort()).toEqual(["FINA", "FINB", "ITA", "PHAR"]),
    );
    expect(sectorSelect().value).toBe("");
    expect(screen.queryByTestId("sector-heatmap-sector-picker")).not.toBeInTheDocument();

    // ...and shrinking again re-applies the default instead of the mosaic.
    media.setNarrow(true);
    await waitFor(() => expect(sectorSelect().value).toBe("Finance"));
    await waitFor(() => expect(lastChartTileNames()).toEqual(["FINA", "FINB"]));
    expect(screen.queryByTestId("sector-heatmap-sector-picker")).not.toBeInTheDocument();
  });

  test("parent-owned picker state suppresses the view-local default (remount-safe path)", async () => {
    stubNarrowMatchMedia(true);
    const onSectorFilterChange = vi.fn();
    render(() => (
      <UIProvider>
        <SectorHeatmapView
          viewMode="stock"
          sectors={NARROW_SECTORS}
          stocks={NARROW_STOCKS}
          metric="change_pct"
          onSymbolClick={() => {}}
          sectorFilter={null}
          onSectorFilterChange={onSectorFilterChange}
          sectorPickerOpen
        />
      </UIProvider>
    ));

    expect(await screen.findByTestId("sector-heatmap-sector-picker")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-heatmap-chart")).not.toBeInTheDocument();
    expect(onSectorFilterChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("sector-heatmap-sector-picker-Pharma"));
    expect(onSectorFilterChange).toHaveBeenCalledWith("Pharma");
  });

  test("narrow stock mode with no sectors shows the prompt surface, not a mosaic", async () => {
    stubNarrowMatchMedia(true);
    render(() => (
      <UIProvider>
        <SectorHeatmapView
          viewMode="stock"
          sectors={[]}
          stocks={NARROW_STOCKS}
          metric="change_pct"
          onSymbolClick={() => {}}
        />
      </UIProvider>
    ));

    expect(await screen.findByTestId("sector-heatmap-sector-picker")).toHaveTextContent(
      "No sectors available yet",
    );
    expect(screen.queryByTestId("sector-heatmap-chart")).not.toBeInTheDocument();
  });
});

describe("buildSectorTreemapOption tooltip escaping", () => {
  test("escapes sector names and top movers (tooltip content is innerHTML)", () => {
    const payload = `<img src=x onerror="alert(1)">`;
    const option = buildSectorTreemapOption(
      [{ ...sector, sector: payload, top_movers: payload }],
      true,
    ) as {
      tooltip: { formatter: (p: { data?: Record<string, unknown> }) => string };
      series: Array<{ data: Array<Record<string, unknown>> }>;
    };
    const html = option.tooltip.formatter({ data: option.series[0]!.data[0]! });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
