// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { UIProvider, typeSize } from "@/ui";
import { VIZ_MUTED, VIZ_PANEL } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import type { MarketRow } from "@/types/marketScreener";
import {
  buildRsiAdxOption,
  MAX_RSI_ADX_POINTS,
  RSI_ADX_FIXED_SIZE,
  RSI_ADX_LOGO_LARGE_LIMIT,
  RSI_ADX_LOGO_MID_LIMIT,
  RSI_ADX_LOGO_SIZE_LARGE,
  RSI_ADX_LOGO_SIZE_LARGE_NARROW,
  RSI_ADX_LOGO_SIZE_MIN,
  RSI_ADX_LOGO_SIZE_MIN_NARROW,
  RSI_ADX_LOGO_SIZE_SMALL,
  RSI_ADX_LOGO_SIZE_SMALL_NARROW,
  RSI_ADX_MARK_LABEL_COLOR,
  RsiAdxScatterView,
  rsiAdxColor,
  rsiAdxScales,
  rsiAdxSize,
  selectRsiAdxRows,
  sortRsiAdxByTrending,
} from "./RsiAdxScatterView";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  actions: [] as any[],
  calls: [] as Array<{ option: any; opts: any }>,
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any, opts?: any) => {
        captured.option = option;
        captured.calls.push({ option, opts });
      },
      dispatchAction: (action: any) => {
        captured.actions.push(action);
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

const row = (
  symbol: string,
  rsi: number | null,
  adx: number | null,
  change: number,
  marketCapCr: number | null = 1000,
): MarketRow => ({
  symbol,
  name: `${symbol} Ltd`,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change,
  relativeVolume: 1,
  marketCapCr,
  capTier: "mid",
  rsi,
  adx,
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
  currentRatio: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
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
  fno: false,
  etf: false,
});

const fixture = () => [
  row("AAA", 62, 28, 2.5, 5000),
  row("BBB", 18, 15, -1.5, 2500),
  row("NOADX", 55, null, 3, 900),
  row("NORSI", null, 30, 1, 800),
];

async function renderScatter(rows: MarketRow[], onSymbolClick = vi.fn()) {
  render(() => (
    <UIProvider>
      <RsiAdxScatterView rows={rows} onSymbolClick={onSymbolClick} />
    </UIProvider>
  ));
  await vi.waitFor(() => expect(captured.option).toBeTruthy());
  return onSymbolClick;
}

const data = () => captured.option.series[0].data as any[];

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.actions = [];
  captured.calls = [];
});
afterEach(cleanup);

describe("RsiAdxScatterView — scatter geometry and filtering", () => {
  test("known RSI/ADX pairs land at [rsi, adx] and null indicators are excluded", async () => {
    await renderScatter(fixture());
    const points = data();
    expect(points).toHaveLength(2);
    expect(points.map((p) => p.name)).toEqual(["AAA", "BBB"]);
    expect(points.map((p) => p.value)).toEqual([
      [62, 28],
      [18, 15],
    ]);
    expect(captured.option.xAxis).toMatchObject({ type: "value", min: 0, max: 100 });
    expect(captured.option.yAxis).toMatchObject({ type: "value", min: 0, max: 100 });
    expect(screen.getByTestId("rsi-adx-count")).toHaveTextContent("2 / 4");
  });

  test("the pure builder agrees with the rendered option", () => {
    const { plotted } = selectRsiAdxRows(fixture());
    const built = buildRsiAdxOption(plotted);
    expect(built.series[0].data.map((p: any) => p.value)).toEqual([
      [62, 28],
      [18, 15],
    ]);
    expect(built.series[0].data.find((p: any) => p.name === "AAA").change).toBe(2.5);
    expect(built.series[0].data.find((p: any) => p.name === "BBB").itemStyle.color).not.toBe(
      built.series[0].data.find((p: any) => p.name === "AAA").itemStyle.color,
    );
  });

  test("markLine carries RSI 50/70 and ADX 20/25 with quadrant labels", async () => {
    await renderScatter(fixture());
    const markLine = captured.option.series[0].markLine;
    expect(markLine.label.color).toBe(RSI_ADX_MARK_LABEL_COLOR);
    const axes = markLine.data.map((line: any) => line.xAxis ?? line.yAxis);
    expect(axes).toEqual([50, 70, 20, 25]);
    const labels = markLine.data.map((line: any) => line.label.formatter).join(" | ");
    expect(labels).toContain("RSI 50 · weak");
    expect(labels).toContain("overbought");
    expect(labels).toContain("ADX 25 · trend");
    expect(labels).toContain("ADX 20");
  });
});

describe("RsiAdxScatterView — option layout", () => {
  const option = () => buildRsiAdxOption([]);

  test("threshold labels sit inside the plot ends, never on the axes", () => {
    const lines = option().series[0].markLine.data;
    const positions = lines.map((line: any) => line.label.position);
    expect(positions).toEqual([
      "insideEndTop",
      "insideEndTop",
      "insideEndTop",
      "insideEndTop",
    ]);
    expect(positions.every((position: string) => position.startsWith("inside"))).toBe(true);
    expect(positions.some((position: string) => position === "start")).toBe(false);
    // insideEndTop rotates a vertical markLine's label unless it is pinned flat.
    expect(lines[0].label.rotate).toBe(0);
    expect(lines[1].label.rotate).toBe(0);
  });

  test("threshold chips have a panel background, padding and readable ink", () => {
    const label = option().series[0].markLine.label;
    expect(label).toMatchObject({
      backgroundColor: VIZ_PANEL,
      padding: [2, 4],
      borderRadius: 4,
      fontSize: typeSize("micro"),
    });
    expect(contrastRatio(label.color, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
    expect(label.color).toBe(VIZ_MUTED);
  });

  test("the grid contains axis labels and leaves room for the axis names", () => {
    const grid = option().grid;
    expect(grid.containLabel).toBe(true);
    // Pixel-perfect pass: right inset 36→12 to reclaim dead space at the
    // plot's right edge. Verified live at 1600 (rsi-inset-check-1600.png):
    // containLabel expands padding for the "100" tick + ADX markLine labels,
    // so nothing clips at 12 — the ≤8px dead-space target for canvas edges.
    expect(grid.right).toBe(12);
    expect(grid.top).toBeGreaterThanOrEqual(20);
    expect(grid.bottom).toBeGreaterThanOrEqual(20);
    expect(option().xAxis.name).toBe("RSI");
    expect(option().yAxis.name).toBe("ADX");
  });

  test("axis label font size comes from the shared type scale", () => {
    const built = option();
    expect(built.xAxis.axisLabel.fontSize).toBe(typeSize("micro"));
    expect(built.yAxis.axisLabel.fontSize).toBe(typeSize("micro"));
    expect(typeSize("micro")).toBeGreaterThanOrEqual(12);
  });

  test("verifier: y tick labels clear the rotated ADX name at any zoom", () => {
    const built = option();
    // nameGap 18 + ~6px half-glyph must stay inside the tick-label margin,
    // or a mid-plot tick (e.g. "40" when zoomed) strikes through "ADX".
    expect(built.yAxis.axisLabel.margin).toBeGreaterThanOrEqual(24);
  });

  test("the four threshold labels live on the chart, not in the legend", async () => {
    await renderScatter(fixture());
    const built = buildRsiAdxOption(selectRsiAdxRows(fixture()).plotted);
    const formatters = built.series[0].markLine.data.map((line: any) => line.label.formatter);
    expect(formatters).toEqual([
      "RSI 50 · weak",
      "RSI 70 · overbought",
      "ADX 20",
      "ADX 25 · trend",
    ]);
    const legend = screen.getByTestId("rsi-adx-legend");
    expect(legend).toHaveTextContent("loss ← change → gain");
    expect(legend).toHaveTextContent("area ∝ √market cap");
    for (const duplicated of [
      "thresholds",
      "RSI 50",
      "ADX 20",
      "weak trend",
      "overbought",
      "no trend",
      "trending",
    ]) {
      expect(legend).not.toHaveTextContent(duplicated);
    }
    expect(legend.className).not.toContain("overflow-hidden");
  });

  test("the count is never clipped and carries the full sentence in its title", async () => {
    await renderScatter(fixture());
    const count = screen.getByTestId("rsi-adx-count");
    expect(count).toHaveTextContent("2 / 4");
    expect(count).toHaveAttribute("title", "2 of 4 eligible rows plotted (largest caps first)");
    expect(count.className).toContain("whitespace-nowrap");
    expect(screen.getByTestId("rsi-adx-toolbar").className).not.toContain("overflow-hidden");
  });
});

describe("RsiAdxScatterView — interaction, empty state and size", () => {
  test("clicking a point forwards its symbol to onSymbolClick", async () => {
    const onSymbolClick = await renderScatter(fixture());
    captured.clickHandler?.({ data: { symbol: "AAA" } });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
  });

  test("a prefixed raw symbol displays bare in the rank list, title and tooltip but stays raw for clicks", async () => {
    const prefixed = { ...row("NSE:RELIANCE", 60, 25, 2.5), name: "Reliance Industries" };
    const onSymbolClick = await renderScatter([prefixed]);
    const point = data()[0]!;
    expect(point.sym).toBe("NSE:RELIANCE");
    expect(point.name).toBe("NSE:RELIANCE");

    const rank = screen.getByTestId("rsi-adx-rank-0");
    expect(rank.textContent).toContain("RELIANCE");
    expect(rank.textContent).not.toContain("NSE:RELIANCE");
    expect(rank.getAttribute("title") ?? "").toMatch(/^RELIANCE · /);

    const tooltip = buildRsiAdxOption([prefixed]).tooltip.formatter({ data: point });
    expect(tooltip).toContain("<b>RELIANCE</b>");
    expect(tooltip).not.toContain("NSE:RELIANCE");

    captured.clickHandler?.({ data: point });
    fireEvent.click(rank);
    expect(onSymbolClick).toHaveBeenCalledTimes(2);
    expect(onSymbolClick).toHaveBeenNthCalledWith(1, "NSE:RELIANCE");
    expect(onSymbolClick).toHaveBeenNthCalledWith(2, "NSE:RELIANCE");
  });

  test("a -0.001 day change reads 0.00% in the tooltip, never -0.00%", () => {
    const built = buildRsiAdxOption([row("FLAT", 50, 25, -0.001)]);
    const html = built.tooltip.formatter({ data: built.series[0].data[0] });
    expect(html).toContain("Change 0.00%");
    expect(html).not.toContain("-0.00%");
  });

  test("no plottable indicators renders a filling centred empty state in the canvas panel", () => {
    render(() => (
      <UIProvider>
        <RsiAdxScatterView rows={[row("X", null, null, 0), row("Y", 50, null, 1)]} />
      </UIProvider>
    ));
    const empty = screen.getByTestId("rsi-adx-empty");
    expect(empty).toHaveTextContent("No RSI/ADX data in the current filter.");
    // Canvas fill mode: grows to fill the tall panel and centres, like the
    // heatmap empty overlay — not the compact flex-none strip list modes use.
    expect(empty).toHaveClass("flex-1", "min-h-0", "items-center", "justify-center");
    expect(empty).not.toHaveClass("flex-none");
    expect(screen.queryByTestId("rsi-adx-canvas")).not.toBeInTheDocument();
  });

  test("a null market cap gets the fixed size, never NaN", () => {
    expect(rsiAdxSize(null, 5000)).toBe(RSI_ADX_FIXED_SIZE);
    expect(rsiAdxSize(undefined, 5000)).toBe(RSI_ADX_FIXED_SIZE);
    expect(rsiAdxSize(Number.NaN, 5000)).toBe(RSI_ADX_FIXED_SIZE);
    expect(Number.isNaN(rsiAdxSize(null, 5000))).toBe(false);
  });

  test("one mega-cap caps the shared radius peak; ordinary rows keep the exact max", () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
      row(`S${index}`, 50, 25, index + 1, index + 1),
    );
    // No domination: both robust peaks are the plain maxima.
    expect(rsiAdxScales(rows)).toMatchObject({ sizePeak: 10, sizeCapped: false });
    expect(rsiAdxScales([...rows, row("BIG", 50, 25, 1, 1_000_000)])).toMatchObject({
      sizePeak: 10,
      sizeCapped: true,
    });
  });

  test("a null-cap row still emits a finite marker size in the rendered option", async () => {
    await renderScatter([row("NOCAP", 50, 25, 0, null), row("WITHCAP", 60, 30, 1, 5000)]);
    const noCap = data().find((p) => p.name === "NOCAP");
    const withCap = data().find((p) => p.name === "WITHCAP");
    expect(noCap.symbolSize).toBe(RSI_ADX_FIXED_SIZE);
    expect(Number.isFinite(noCap.symbolSize)).toBe(true);
    expect(withCap.symbolSize).toBeGreaterThan(noCap.symbolSize);
  });

  test("the largest 300 names are plotted and the counter reports the remainder", async () => {
    const rows = Array.from({ length: MAX_RSI_ADX_POINTS + 1 }, (_, i) =>
      row(`S${String(i).padStart(4, "0")}`, 40 + (i % 40), 20 + (i % 30), 1, i + 1),
    );
    await renderScatter(rows);
    expect(data()).toHaveLength(MAX_RSI_ADX_POINTS);
    expect(screen.getByTestId("rsi-adx-count")).toHaveTextContent(
      `${MAX_RSI_ADX_POINTS} / ${MAX_RSI_ADX_POINTS + 1}`,
    );
    expect(screen.getByTestId("rsi-adx-count")).toHaveAttribute(
      "title",
      `${MAX_RSI_ADX_POINTS} of ${(MAX_RSI_ADX_POINTS + 1).toLocaleString()} eligible rows plotted (largest caps first)`,
    );
    expect(data()[0]!.name).toBe(`S${String(MAX_RSI_ADX_POINTS).padStart(4, "0")}`);
  });
});

describe("RsiAdxScatterView — degenerate rows", () => {
  test("a missing symbol with a tied cap is dropped instead of crashing the tie-break sort", async () => {
    const onSymbolClick = await renderScatter([
      row(null as unknown as string, 60, 25, 1, 1000),
      row("AAA", 55, 20, 1, 1000),
    ]);
    expect(data().map((p) => p.name)).toEqual(["AAA"]);
    expect(screen.getByTestId("rsi-adx-count")).toHaveTextContent("1 / 2");
    const rank = screen.getByTestId("rsi-adx-rank-0");
    expect(rank.textContent).toContain("AAA");
    fireEvent.click(rank);
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
  });

  test("the builder drops non-finite indicator rows and clamps out-of-range values to the axes", () => {
    const built = buildRsiAdxOption([
      row("NANRSI", Number.NaN, 25, 1),
      row("NOADX", 50, null, 1),
      row(undefined as unknown as string, 50, 25, 1),
      row("EDGE", 150, -5, 1),
    ]);
    const points = built.series[0].data as any[];
    expect(points.map((p) => p.name)).toEqual(["EDGE"]);
    expect(points[0].value).toEqual([100, 0]);
    expect(Number.isFinite(points[0].symbolSize)).toBe(true);
  });

  test("a null change and a negative cap read as missing in the tooltip, never 0.00% or a negative cap", () => {
    const built = buildRsiAdxOption([
      row("NEGCAP", 50, 25, null as unknown as number, -100),
    ]);
    const point = built.series[0].data[0] as any;
    expect(point.cap).toBeNull();
    expect(point.symbolSize).toBe(RSI_ADX_FIXED_SIZE);
    expect(point.itemStyle.color).toBe(rsiAdxColor(0, 0.5));
    const html = built.tooltip.formatter({ data: point });
    expect(html).toContain("Change —");
    expect(html).toContain("cap n/a");
    expect(html).not.toContain("0.00%");
    expect(html).not.toContain("NaN");
  });

  test("the desktop rank rail uses two-line rows: rank+symbol, then one unwrapped RSI·ADX element", async () => {
    const onSymbolClick = await renderScatter(fixture());
    const ranks = screen.getByTestId("rsi-adx-ranks");
    expect(ranks).toHaveClass("min-[900px]:w-48");
    expect(ranks.className).not.toContain("min-[900px]:w-36");

    const entry = screen.getByTestId("rsi-adx-rank-0");
    expect(entry).toHaveClass("min-[900px]:flex-col");
    const rankCell = within(entry).getByText("1");
    expect(rankCell).toHaveClass("w-6", "text-right", "tabular-nums");
    const symbolCell = within(entry).getByText("AAA");
    expect(symbolCell).toHaveClass("min-w-0", "truncate");
    const valuesCell = within(entry).getByText("RSI 62 · ADX 28");
    expect(valuesCell.textContent).toBe("RSI 62 · ADX 28");
    // pl-8 = button px-1 (4) + rank w-6 (24) + gap (4): values start exactly under the symbol.
    expect(valuesCell.parentElement).toHaveClass("min-[900px]:pl-8", "whitespace-nowrap");

    fireEvent.click(entry);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
  });

  test("a long symbol truncates inside the rank row while the button title keeps the full identity", async () => {
    await renderScatter([row("VERYLONGCOMPANYSYMBOL", 54, 32, 1, 5000)]);
    const entry = screen.getByTestId("rsi-adx-rank-0");
    const symbolCell = within(entry).getByText("VERYLONGCOMPANYSYMBOL");
    expect(symbolCell).toHaveClass("min-w-0", "truncate");
    expect(entry.getAttribute("title") ?? "").toContain("VERYLONGCOMPANYSYMBOL");
    expect(entry.getAttribute("title") ?? "").toContain("RSI 54.0 · ADX 32.0");
  });
});

describe("RsiAdxScatterView — logo overlay series", () => {
  const withLogo = (symbol: string, logoid: string | null, cap = 1000): MarketRow => ({
    ...row(symbol, 60, 25, 1, cap),
    logoid,
  });

  test("series 0 draws every plotted row as a coloured circle; every plotted valid logoid gets a logo overlay", () => {
    const rows = Array.from({ length: MAX_RSI_ADX_POINTS }, (_, i) => {
      const rank = i + 1;
      const logoid = rank === 50 ? "bad slug!" : rank === 101 ? null : `logo-${rank}`;
      return withLogo(`S${String(rank).padStart(3, "0")}`, logoid, 5000 - rank);
    });
    const built = buildRsiAdxOption(rows);
    const [circles, logos] = built.series as any[];

    expect(circles.data).toHaveLength(MAX_RSI_ADX_POINTS);
    expect(circles.data.every((p: any) => p.symbol === "circle")).toBe(true);
    expect(circles.data.every((p: any) => /^#[0-9a-f]{6}$/i.test(p.itemStyle.color))).toBe(true);

    // All 300 plotted rows get logos except the invalid slug at rank 50 and the null at rank 101.
    expect(logos.data).toHaveLength(MAX_RSI_ADX_POINTS - 2);
    expect(logos.data.map((p: any) => p.sym)).not.toContain("S050");
    expect(logos.data.map((p: any) => p.sym)).not.toContain("S101");
    expect(logos.data.map((p: any) => p.sym)).toContain("S102");
    expect(logos.data.map((p: any) => p.sym)).toContain("S300");
    expect(logos.data[logos.data.length - 1].sym).toBe("S300");
    expect(logos.data.every((p: any) => String(p.symbol).startsWith("image://"))).toBe(true);
    expect(logos.data[0].symbol).toContain("/api/logos/logo-1.svg");
    expect(Number(logos.z ?? 0)).toBeGreaterThan(Number(circles.z ?? 0));

    // The overlay datum keeps the circle's change colour and click identity.
    const rank1Circle = circles.data.find((p: any) => p.sym === "S001");
    expect(logos.data[0].itemStyle.color).toBe(rank1Circle.itemStyle.color);
    expect(logos.data[0].name).toBe("S001");

    const html = built.tooltip.formatter({ data: logos.data[0] });
    expect(html).toContain("<b>S001</b>");
    expect(html).toContain("RSI 60.0 · ADX 25.0");
  });

  test("logo size tiers break at ranks 40/41 and 150/151 with no rank cap", () => {
    expect(RSI_ADX_LOGO_LARGE_LIMIT).toBe(40);
    expect(RSI_ADX_LOGO_MID_LIMIT).toBe(150);
    expect(RSI_ADX_LOGO_SIZE_LARGE).toBe(18);
    expect(RSI_ADX_LOGO_SIZE_SMALL).toBe(14);
    expect(RSI_ADX_LOGO_SIZE_MIN).toBe(11);
    const rows = Array.from({ length: MAX_RSI_ADX_POINTS }, (_, i) =>
      withLogo(`S${String(i + 1).padStart(3, "0")}`, `logo-${i + 1}`, 5000 - i),
    );
    const logos = (buildRsiAdxOption(rows).series as any[])[1].data;
    expect(logos).toHaveLength(MAX_RSI_ADX_POINTS);
    expect(logos[RSI_ADX_LOGO_LARGE_LIMIT - 1].sym).toBe("S040");
    expect(logos[RSI_ADX_LOGO_LARGE_LIMIT - 1].symbolSize).toBe(RSI_ADX_LOGO_SIZE_LARGE);
    expect(logos[RSI_ADX_LOGO_LARGE_LIMIT].sym).toBe("S041");
    expect(logos[RSI_ADX_LOGO_LARGE_LIMIT].symbolSize).toBe(RSI_ADX_LOGO_SIZE_SMALL);
    expect(logos[RSI_ADX_LOGO_MID_LIMIT - 1].sym).toBe("S150");
    expect(logos[RSI_ADX_LOGO_MID_LIMIT - 1].symbolSize).toBe(RSI_ADX_LOGO_SIZE_SMALL);
    expect(logos[RSI_ADX_LOGO_MID_LIMIT].sym).toBe("S151");
    expect(logos[RSI_ADX_LOGO_MID_LIMIT].symbolSize).toBe(RSI_ADX_LOGO_SIZE_MIN);
    expect(logos[logos.length - 1].sym).toBe("S300");
    expect(logos[logos.length - 1].symbolSize).toBe(RSI_ADX_LOGO_SIZE_MIN);
  });

  test("the narrow option overlays every valid plotted logo too — no width-based cap", () => {
    const rows = Array.from({ length: MAX_RSI_ADX_POINTS }, (_, i) => {
      const rank = i + 1;
      return withLogo(
        `S${String(rank).padStart(3, "0")}`,
        rank === 50 ? "bad slug!" : rank === 101 ? null : `logo-${rank}`,
        5000 - rank,
      );
    });
    const logos = (buildRsiAdxOption(rows, true).series as any[])[1].data;
    expect(logos).toHaveLength(MAX_RSI_ADX_POINTS - 2);
    expect(logos[logos.length - 1].sym).toBe("S300");
    // Narrow keeps every logo but shrinks the tiers so the small plot is not paved over.
    // (Logo-series indices shift by the two excluded rows at ranks 50 and 101.)
    expect(logos[39].sym).toBe("S040");
    expect(logos[39].symbolSize).toBe(RSI_ADX_LOGO_SIZE_LARGE_NARROW);
    expect(logos[40].sym).toBe("S041");
    expect(logos[40].symbolSize).toBe(RSI_ADX_LOGO_SIZE_SMALL_NARROW);
    expect(logos[147].sym).toBe("S150");
    expect(logos[147].symbolSize).toBe(RSI_ADX_LOGO_SIZE_SMALL_NARROW);
    expect(logos[148].sym).toBe("S151");
    expect(logos[148].symbolSize).toBe(RSI_ADX_LOGO_SIZE_MIN_NARROW);
    expect(logos[logos.length - 1].symbolSize).toBe(RSI_ADX_LOGO_SIZE_MIN_NARROW);
  });

  test("clicking an overlay logo point forwards its raw symbol, and invalid/null logoids stay circle-only", async () => {
    const onSymbolClick = await renderScatter([
      withLogo("AAA", "aaa-logo", 3000),
      withLogo("BBB", "bad slug!", 2000),
      withLogo("CCC", null, 1000),
    ]);
    const [circles, logos] = captured.option.series as any[];
    expect(circles.data.map((p: any) => p.sym)).toEqual(["AAA", "BBB", "CCC"]);
    expect(circles.data.every((p: any) => p.symbol === "circle")).toBe(true);
    expect(logos.data.map((p: any) => p.sym)).toEqual(["AAA"]);
    expect(String(logos.data[0].symbol)).toContain("/api/logos/aaa-logo.svg");

    captured.clickHandler?.({ data: logos.data[0] });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
  });
});

describe("RsiAdxScatterView — poll update path", () => {
  const withLogo = (symbol: string, logoid: string | null, cap = 1000): MarketRow => ({
    ...row(symbol, 60, 25, 1, cap),
    logoid,
  });

  test("both series carry stable ids so merge updates diff instead of rebuilding", () => {
    const built = buildRsiAdxOption([withLogo("AAA", "aaa-logo")]);
    expect(built.series[0].id).toBe("rsi-adx-circles");
    expect(built.series[1].id).toBe("rsi-adx-logos");
  });

  test("logo hrefs are resolved once per logoid, not reconstructed per build", () => {
    const OriginalURL = globalThis.URL;
    let constructions = 0;
    class CountingURL extends OriginalURL {
      constructor(input: string | URL | any, base?: string | URL) {
        super(input as any, base as any);
        constructions++;
      }
    }
    vi.stubGlobal("URL", CountingURL as any);
    try {
      const rows = [
        withLogo("AAA", "cache-probe-aaa"),
        withLogo("BBB", "cache-probe-bbb"),
        withLogo("CCC", "cache-probe-aaa"),
      ];
      buildRsiAdxOption(rows);
      const afterFirst = constructions;
      expect(afterFirst).toBeGreaterThan(0);
      buildRsiAdxOption(rows);
      buildRsiAdxOption(rows);
      expect(constructions - afterFirst).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a poll with identical values reuses the cached option; changed data merges without notMerge", async () => {
    const initial = [withLogo("AAA", "aaa-logo", 3000), withLogo("BBB", "bbb-logo", 2000)];
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    render(() => (
      <UIProvider>
        <RsiAdxScatterView rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const firstOption = captured.option;
    const callsAfterMount = captured.calls.length;
    expect(firstOption.series[0].id).toBe("rsi-adx-circles");

    // Poll tick: fresh array + fresh row objects carrying identical values.
    setRows(rows().map((r) => ({ ...r })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(captured.option).toBe(firstOption);
    expect(captured.calls.length).toBe(callsAfterMount);

    // A real change rebuilds the option but applies it as a merge, not a full rebuild.
    setRows(rows().map((r) => (r.symbol === "AAA" ? { ...r, rsi: 63 } : { ...r })));
    await vi.waitFor(() => expect(captured.option).not.toBe(firstOption));
    const lastCall = captured.calls[captured.calls.length - 1]!;
    expect(lastCall.opts?.notMerge).not.toBe(true);
    expect(captured.option.series[0].id).toBe("rsi-adx-circles");
    expect(captured.option.series[1].id).toBe("rsi-adx-logos");
    expect(captured.option.series[0].data.find((p: any) => p.sym === "AAA").value).toEqual([63, 25]);
    expect(captured.option.series[1].data.map((p: any) => p.sym)).toEqual(["AAA", "BBB"]);
  });
});

describe("RsiAdxScatterView — defect fixes F5 and F10", () => {
  test("F5: at 390 the four threshold labels sit outside the plot, not over a point", async () => {
    let emitWidth: ((width: number) => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: any[], observer: any) => void) {
          emitWidth = (width: number) =>
            callback([{ contentRect: { width, height: 300 } }], {} as any);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      await renderScatter(fixture());
      expect(screen.queryByTestId("rsi-adx-thresholds")).toBeNull();
      expect(captured.option.series[0].markLine.label.show).toBe(true);

      emitWidth!(360);
      await vi.waitFor(() =>
        expect(screen.getByTestId("rsi-adx-thresholds")).toBeInTheDocument(),
      );
      const thresholds = screen.getByTestId("rsi-adx-thresholds");
      for (const label of [
        "RSI 50 · weak",
        "RSI 70 · overbought",
        "ADX 20",
        "ADX 25 · trend",
      ]) {
        expect(thresholds).toHaveTextContent(label);
      }
      await vi.waitFor(() =>
        expect(captured.option.series[0].markLine.label.show).toBe(false),
      );

      emitWidth!(900);
      await vi.waitFor(() =>
        expect(screen.queryByTestId("rsi-adx-thresholds")).toBeNull(),
      );
      await vi.waitFor(() =>
        expect(captured.option.series[0].markLine.label.show).toBe(true),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("F10: plotted squares have direct ranked labels with click parity", async () => {
    const onSymbolClick = await renderScatter(fixture());
    const ranks = screen.getByTestId("rsi-adx-ranks");
    const entries = Array.from(
      ranks.querySelectorAll<HTMLElement>("[data-testid^='rsi-adx-rank-']"),
    );
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.textContent)).toEqual([
      expect.stringContaining("AAA"),
      expect.stringContaining("BBB"),
    ]);
    expect(entries[0]!.textContent).toContain("RSI 62");
    expect(entries[0]!.textContent).toContain("ADX 28");
    expect(ranks.className).toContain("overflow-y-auto");
    for (const entry of entries) {
      expect(entry).toHaveClass("focus-visible:outline-none", "focus-visible:ring-1");
    }

    fireEvent.click(entries[0]!);
    fireEvent.click(entries[1]!);
    expect(onSymbolClick).toHaveBeenCalledTimes(2);
    expect(onSymbolClick).toHaveBeenNthCalledWith(1, "AAA");
    expect(onSymbolClick).toHaveBeenNthCalledWith(2, "BBB");
  });

  test("D2: the 390 rank rail is an exact whole number of 20px rows", async () => {
    await renderScatter(fixture());
    const ranks = screen.getByTestId("rsi-adx-ranks");
    // 1px border + 4px top padding + 16px header + 4 x 20px rows, no bottom padding.
    expect(ranks.className).toContain("max-h-[101px]");
    expect(ranks.className).toContain("pb-0");
    expect(ranks.className).toContain("min-[900px]:pb-1");
    expect(ranks.className).not.toContain("max-h-28");
    expect(ranks.querySelector<HTMLElement>("span")!).toHaveClass("leading-4");
    for (const entry of ranks.querySelectorAll<HTMLElement>("[data-testid^='rsi-adx-rank-']")) {
      expect(entry).toHaveClass("leading-4", "py-0.5");
      for (const cell of entry.querySelectorAll<HTMLElement>("span")) {
        expect(cell).toHaveClass("leading-4");
      }
    }
  });
});

describe("RsiAdxScatterView — right rail trending sort", () => {
  // Cap order is the reverse of trending here, so the two orders cannot pass by accident.
  const trendingFixture = () => [
    row("BIGWEAK", 50, 15, 5, 9000),
    row("SMALLTREND", 60, 40, 0.5, 1000),
    row("ZULUTREND", 55, 30, -4, 3000),
    row("ALPHATREND", 55, 30, 4, 2000),
    row("MIDTREND", 55, 30, -1, 5000),
  ];
  const expectedTrending = ["SMALLTREND", "ALPHATREND", "ZULUTREND", "MIDTREND", "BIGWEAK"];

  test("sortRsiAdxByTrending orders ADX desc, then |change| desc, then symbol, without mutating input", () => {
    const rows = trendingFixture();
    expect(sortRsiAdxByTrending(rows).map((r) => r.symbol)).toEqual(expectedTrending);
    expect(rows.map((r) => r.symbol)).toEqual([
      "BIGWEAK",
      "SMALLTREND",
      "ZULUTREND",
      "ALPHATREND",
      "MIDTREND",
    ]);
    // Missing indicators sink to the 0 floor instead of producing NaN order.
    expect(
      sortRsiAdxByTrending([
        row("NOADX", 50, null, 9, 100),
        row("TREND", 50, 25, 0, 100),
      ]).map((r) => r.symbol),
    ).toEqual(["TREND", "NOADX"]);
  });

  test("the right rail defaults to trending first while plotting still selects largest caps", async () => {
    const onSymbolClick = await renderScatter(trendingFixture());
    // Scatter selection/order unchanged: largest caps first.
    expect(data().map((p) => p.name)).toEqual([
      "BIGWEAK",
      "MIDTREND",
      "ZULUTREND",
      "ALPHATREND",
      "SMALLTREND",
    ]);

    const ranks = screen.getByTestId("rsi-adx-ranks");
    expect(ranks).toHaveTextContent("Trending first");
    expect(ranks).not.toHaveTextContent("Largest caps first");
    const entries = Array.from(
      ranks.querySelectorAll<HTMLElement>("[data-testid^='rsi-adx-rank-']"),
    );
    expect(entries.map((entry) => entry.textContent)).toEqual(
      expectedTrending.map((symbol) => expect.stringContaining(symbol)),
    );
    expect(screen.getByTestId("rsi-adx-rank-0")).toHaveTextContent("SMALLTREND");
    expect(screen.getByTestId("rsi-adx-rank-0")).toHaveTextContent("ADX 40");

    fireEvent.click(entries[0]!);
    expect(onSymbolClick).toHaveBeenCalledWith("SMALLTREND");
  });
});

describe("RsiAdxScatterView — pan/zoom (ECharts dataZoom)", () => {
  test("inside dataZoom covers both axes, slider covers only x slim, toolbox restore present, animation off", () => {
    const built = buildRsiAdxOption(selectRsiAdxRows(fixture()).plotted);
    expect(built.animation).toBe(false);
    const zooms = built.dataZoom as any[];
    const inside = zooms.filter((z) => z.type === "inside");
    expect(inside.some((z) => z.xAxisIndex === 0 || (Array.isArray(z.xAxisIndex) && z.xAxisIndex.includes(0)))).toBe(true);
    expect(inside.some((z) => z.yAxisIndex === 0 || (Array.isArray(z.yAxisIndex) && z.yAxisIndex.includes(0)))).toBe(true);
    const sliders = zooms.filter((z) => z.type === "slider");
    expect(sliders).toHaveLength(1);
    expect(sliders[0].xAxisIndex === 0 || (Array.isArray(sliders[0].xAxisIndex) && sliders[0].xAxisIndex.includes(0))).toBe(true);
    expect(sliders[0].yAxisIndex).toBeUndefined();
    expect(sliders[0].height).toBeLessThanOrEqual(24);
    expect(sliders[0].height).toBeGreaterThan(0);
    expect(built.toolbox.feature.restore).toBeTruthy();
    expect(built.toolbox.feature.restore.title).toBe("Reset view");
    // Slider needs room below the grid so it cannot cover axis labels.
    expect(built.grid.bottom).toBeGreaterThanOrEqual(40);
  });

  test("circles sit at reduced opacity and both series scale the hovered point on emphasis", () => {
    const built = buildRsiAdxOption(selectRsiAdxRows(fixture()).plotted);
    const [circles, logos] = built.series as any[];
    const circleOpacity = circles.itemStyle?.opacity ?? circles.data[0]?.itemStyle?.opacity;
    expect(circleOpacity).toBe(0.85);
    expect(Number(circles.emphasis?.scale)).toBeGreaterThan(1);
    expect(Number(logos.emphasis?.scale)).toBeGreaterThan(1);
  });

  test("Reset view button renders in the toolbar and dispatches restore on the chart", async () => {
    await renderScatter(fixture());
    const button = screen.getByTestId("rsi-adx-zoom-reset");
    expect(button).toHaveTextContent("Reset view");
    expect(button).toHaveAttribute("aria-label", "Reset zoom");
    expect(screen.getByTestId("rsi-adx-toolbar")).toContainElement(button);
    fireEvent.click(button);
    expect(captured.actions).toEqual([{ type: "restore" }]);
  });
});
