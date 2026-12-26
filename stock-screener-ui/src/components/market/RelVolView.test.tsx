// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { VIZ_BG, VIZ_DOWN, VIZ_SCALE_PNL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import {
  REL_VOL_LIMIT,
  REL_VOL_THRESHOLD,
  RelVolView,
  filterRelVolRows,
  formatChange,
  formatRelVol,
  relVolColor,
  relVolColorExtent,
  relVolPct,
  relVolTextColor,
  relVolTooltip,
  relVolTrackMax,
  selectRelVolRows,
} from "./RelVolView";

function row(symbol: string, overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: symbol,
    sector: "IT",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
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
    volume: 1_000_000,
    avgVolume: 500_000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: 10_000_000,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    ...overrides,
  };
}

/** 3.4× / 2.4× / 1.8× / 0.9× with mixed signs; a null rel-vol is also present. */
const ROWS: MarketRow[] = [
  row("AAA", { relativeVolume: 3.4, change: 2.5 }),
  row("BBB", { relativeVolume: 2.4, change: -1.5 }),
  row("CCC", { relativeVolume: 1.8, change: 0.5 }),
  row("DDD", { relativeVolume: 0.9, change: -3 }),
];

function renderView(rows: MarketRow[], onSymbolClick?: (symbol: string) => void) {
  const props: VisRenderProps = { rows, onSymbolClick };
  renderWithProviders(() => <RelVolView {...props} />);
}

const findRow = (symbol: string) => screen.getByTestId(`relvol-row-${symbol}`);

function normColor(value: string): string {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(text);
  if (!hex) return text;
  const n = Number.parseInt(hex[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

afterEach(cleanup);

describe("RelVolView", () => {
  test("renders top rows by relative volume descending, formatting values as N×", () => {
    renderView([...ROWS, row("NULL", { relativeVolume: null })]);
    const rows = screen.getByTestId("relvol-list").querySelectorAll("button[data-symbol]");
    expect(Array.from(rows, (item) => item.getAttribute("data-symbol"))).toEqual([
      "AAA",
      "BBB",
      "CCC",
      "DDD",
    ]);
    expect(screen.queryByTestId("relvol-row-NULL")).not.toBeInTheDocument();
    expect(within(findRow("AAA")).getByTestId("relvol-value")).toHaveTextContent("3.4×");
    expect(within(findRow("BBB")).getByTestId("relvol-value")).toHaveTextContent("2.4×");
    expect(screen.getByTestId("relvol-count")).toHaveTextContent("showing 4 of 4");
  });

  test("the filter chips restrict to ≥2× and ≥3× and update the counter", () => {
    renderView(ROWS);
    const visible = () =>
      Array.from(
        screen.getByTestId("relvol-list").querySelectorAll("button[data-symbol]"),
        (item) => item.getAttribute("data-symbol"),
      );

    expect(visible()).toEqual(["AAA", "BBB", "CCC", "DDD"]);
    fireEvent.click(screen.getByTestId("relvol-filter-gte2"));
    expect(visible()).toEqual(["AAA", "BBB"]);
    expect(screen.getByTestId("relvol-count")).toHaveTextContent("showing 2 of 2");
    expect(screen.getByTestId("relvol-filter-gte2")).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByTestId("relvol-filter-gte3"));
    expect(visible()).toEqual(["AAA"]);

    fireEvent.click(screen.getByTestId("relvol-filter-all"));
    expect(visible()).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });

  test("track and dot geometry scales to the max and the 2× reference line is placed", () => {
    renderView(ROWS);
    const dotPct = (symbol: string) =>
      within(findRow(symbol)).getByTestId("relvol-dot").getAttribute("data-dot-pct");
    const trackPct = (symbol: string) =>
      within(findRow(symbol)).getByTestId("relvol-track").getAttribute("data-track-pct");

    expect(dotPct("AAA")).toBe("100.000%");
    expect(trackPct("AAA")).toBe(dotPct("AAA"));
    expect(Number.parseFloat(dotPct("BBB")!)).toBeLessThan(Number.parseFloat(dotPct("AAA")!));
    expect(Number.parseFloat(dotPct("DDD")!)).toBeLessThan(Number.parseFloat(dotPct("CCC")!));
    expect(within(findRow("AAA")).getByTestId("relvol-dot")).toHaveStyle({
      left: "100.000%",
    });

    const threshold = screen.getAllByTestId("relvol-threshold")[0];
    expect(threshold).toHaveAttribute("data-threshold-pct", "58.824%");
    expect(screen.getByTestId("relvol-threshold-label")).toHaveTextContent("2×");
  });

  test("one extreme multiple caps the track and colour scales; ordinary rows keep the exact max", () => {
    const ordinary = Array.from({ length: 10 }, (_, index) =>
      row(`O${index}`, { relativeVolume: index + 1, change: index + 1 }),
    );
    // No domination: both robust ceilings are the plain maxima.
    expect(relVolTrackMax(ordinary)).toBe(10);
    expect(relVolColorExtent(ordinary)).toBe(10);

    const dominated = [...ordinary, row("BIG", { relativeVolume: 1000, change: 1000 })];
    // p90 of 1..10 + 1000 is 10, so the outlier clamps to the rail.
    expect(relVolTrackMax(dominated)).toBe(10);
    expect(relVolColorExtent(dominated)).toBe(10);

    renderView(dominated);
    expect(screen.getByTestId("relvol-track-scale-note")).toHaveTextContent(
      "track scale capped at 10.0×",
    );
    expect(screen.getByTestId("relvol-color-scale-note")).toHaveTextContent(
      "colour scale capped at ±10.00%",
    );
    // The printed multiple stays exact even though the track is clamped.
    expect(within(findRow("BIG")).getByTestId("relvol-value")).toHaveTextContent("1000.0×");
    expect(within(findRow("O0")).getByTestId("relvol-dot")).toHaveAttribute(
      "data-dot-pct",
      "10.000%",
    );
  });

  test("dot uses the P&L ramp but change text uses readable semantic ink", () => {
    renderView(ROWS);
    const dotColor = (symbol: string) =>
      within(findRow(symbol)).getByTestId("relvol-dot").getAttribute("data-dot-color");
    expect(dotColor("AAA")).toBe(VIZ_SCALE_PNL[7]);
    expect(dotColor("DDD")).toBe(VIZ_SCALE_PNL[0]);
    expect(dotColor("AAA")).not.toBe(dotColor("DDD"));

    const upChange = within(findRow("AAA")).getByTestId("relvol-change");
    const downChange = within(findRow("DDD")).getByTestId("relvol-change");
    expect(upChange).toHaveTextContent("+2.50%");
    expect(downChange).toHaveTextContent("-3.00%");
    expect(normColor(upChange.style.color)).toBe(normColor(VIZ_UP));
    expect(normColor(downChange.style.color)).toBe(normColor(VIZ_DOWN));
  });

  test("the 2× label clamps to half its width at the high rail edge", () => {
    renderView([row("EDGE", { relativeVolume: REL_VOL_THRESHOLD })]);
    const label = screen.getByTestId("relvol-threshold-label");
    expect(label).toHaveAttribute("data-threshold-label-pct", "94.000%");
    expect(label).toHaveStyle({ left: "94.000%" });
    expect(screen.getAllByTestId("relvol-threshold")[0]).toHaveAttribute("data-threshold-pct", "100.000%");
  });

  test("the 2× label clamps to half its width at the low rail edge", () => {
    renderView([row("HUGE", { relativeVolume: 200 })]);
    const label = screen.getByTestId("relvol-threshold-label");
    expect(label).toHaveAttribute("data-threshold-label-pct", "6.000%");
    expect(label).toHaveStyle({ left: "6.000%" });
    expect(screen.getAllByTestId("relvol-threshold")[0]).toHaveAttribute("data-threshold-pct", "1.000%");
  });

  test("clicking a row forwards its symbol to onSymbolClick", () => {
    const onClick = vi.fn();
    renderView(ROWS, onClick);
    fireEvent.click(findRow("CCC"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("CCC");
  });

  test("a prefixed raw symbol displays bare in text and tooltip but stays raw in identity and callback", () => {
    const onClick = vi.fn();
    renderView([row("NSE:RELIANCE", { relativeVolume: 4.2 })], onClick);
    const button = findRow("NSE:RELIANCE");
    expect(button).toHaveAttribute("data-symbol", "NSE:RELIANCE");
    expect(button.getAttribute("title") ?? "").toMatch(/^RELIANCE · NSE:RELIANCE · /);
    expect(button.textContent).not.toContain("NSE:RELIANCE");
    expect(within(button).getByText("RELIANCE")).toBeInTheDocument();

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("NSE:RELIANCE");
  });

  test("each row renders a fixed-size SymbolAvatar via the symbol logo endpoint when no logoid is carried", () => {
    renderView(ROWS);
    const list = screen.getByTestId("relvol-list");
    expect(list.querySelectorAll('[data-testid="symbol-avatar"]')).toHaveLength(4);

    const aaa = findRow("AAA");
    const avatar = within(aaa).getByTestId("symbol-avatar");
    expect(avatar).toHaveAttribute("data-symbol", "AAA");
    expect(avatar).toHaveClass("flex-shrink-0");
    expect(avatar.getAttribute("style") ?? "").toContain("18px");
    expect(avatar.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(aaa.querySelector("img")?.getAttribute("src")).toBe("/api/logos/symbol/AAA.svg?v=2");
  });

  test("a stored logoid wins over the symbol endpoint, and a prefixed symbol resolves by its bare ticker", () => {
    renderView([
      row("NSE:RELIANCE", { relativeVolume: 4.2, logoid: "reliance-industries" }),
      row("NSE:TCS", { relativeVolume: 3.1 }),
    ]);
    const reliance = findRow("NSE:RELIANCE");
    const relianceAvatar = within(reliance).getByTestId("symbol-avatar");
    expect(relianceAvatar).toHaveAttribute("data-symbol", "NSE:RELIANCE");
    expect(relianceAvatar).toHaveAttribute("title", "RELIANCE");
    expect(reliance.querySelector("img")?.getAttribute("src")).toBe(
      "/api/logos/reliance-industries.svg?v=2",
    );

    const tcs = findRow("NSE:TCS");
    expect(within(tcs).getByTestId("symbol-avatar")).toHaveAttribute("title", "TCS");
    expect(tcs.querySelector("img")?.getAttribute("src")).toBe("/api/logos/symbol/TCS.svg?v=2");
  });

  test("null and non-finite relative volumes are excluded; the empty state is honest", () => {
    renderView([row("NO_RELVOL", { relativeVolume: null }), row("NAN", { relativeVolume: Number.NaN })]);
    expect(screen.getByTestId("relvol-empty")).toHaveTextContent(
      "No relative-volume data in the current filter.",
    );
    expect(screen.queryByTestId("relvol-list")).not.toBeInTheDocument();
  });

  test("an empty input shows the same empty state", () => {
    renderView([]);
    const empty = screen.getByTestId("relvol-empty");
    expect(empty).toHaveTextContent(
      "No relative-volume data in the current filter.",
    );
    expect(empty.firstElementChild?.tagName).toBe("P");
  });

  test("F7: the empty body collapses to message height instead of holding the full plot", () => {
    renderView([]);
    const empty = screen.getByTestId("relvol-empty");
    expect(empty).toHaveClass("flex-none", "py-6");
    expect(empty).not.toHaveClass("flex-1", "min-h-0");
  });

  test("a filter with no matches shows the empty state", () => {
    renderView([row("LOW", { relativeVolume: 1.2 })]);
    fireEvent.click(screen.getByTestId("relvol-filter-gte2"));
    expect(screen.getByTestId("relvol-empty")).toBeInTheDocument();
  });

  test("rows with a missing symbol are dropped instead of crashing the tie-break sort", () => {
    const onClick = vi.fn();
    renderView(
      [
        row(undefined as unknown as string, { relativeVolume: 3.4, marketCapCr: 1000 }),
        row(null as unknown as string, { relativeVolume: 3.4, marketCapCr: 1000 }),
        row("AAA", { relativeVolume: 3.4, change: 2.5 }),
      ],
      onClick,
    );
    expect(screen.getByTestId("relvol-count")).toHaveTextContent("showing 1 of 1");
    fireEvent.click(findRow("AAA"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith("AAA");
    expect(document.body.textContent).not.toContain("NaN");
  });

  test("negative relative volume is not a plottable magnitude and formats as n/a", () => {
    expect(formatRelVol(-1.5)).toBe("n/a");
    expect(selectRelVolRows([row("NEG", { relativeVolume: -2 })])).toEqual([]);
    renderView([row("NEG", { relativeVolume: -2 }), row("ZERO", { relativeVolume: 0, change: null })]);
    expect(screen.getByTestId("relvol-count")).toHaveTextContent("showing 1 of 1");
    expect(within(findRow("ZERO")).getByTestId("relvol-value")).toHaveTextContent("0.0×");
    expect(within(findRow("ZERO")).getByTestId("relvol-change")).toHaveTextContent("—");
    expect(within(findRow("ZERO")).getByTestId("relvol-dot")).toHaveAttribute("data-dot-pct", "0.000%");
    expect(within(findRow("ZERO")).getByTestId("relvol-dot")).toHaveAttribute(
      "data-dot-color",
      VIZ_SCALE_PNL[4],
    );
  });

  test("null name and NaN traded figures render dashes in the tooltip, never null/NaN text", () => {
    renderView([
      row("AAA", {
        relativeVolume: 3,
        change: Number.NaN,
        name: null as unknown as string,
        valueTraded: Number.NaN,
        volume: null,
      }),
    ]);
    const button = findRow("AAA");
    const title = button.getAttribute("title") ?? "";
    expect(title).toContain("rel vol 3.0×");
    expect(title).toContain("change —");
    expect(title).toContain("value n/a");
    expect(title).toContain("volume n/a");
    expect(title).not.toContain("null");
    expect(title).not.toContain("NaN");
    expect(within(button).getByTestId("relvol-change")).toHaveTextContent("—");
  });

  test("tooltip formats traded value compactly and volume grouped, never the raw floats", () => {
    const raw = row("AAA", {
      relativeVolume: 3.4,
      change: 2.5,
      valueTraded: 17_696_877_057.9,
      volume: 22_173_759,
    });
    const title = relVolTooltip(raw);
    expect(title).toContain("value ₹1769.7Cr");
    expect(title).toContain("volume 2,21,73,759");
    expect(title).not.toContain("17696877057.9");
    expect(title).not.toContain("22173759");

    renderView([raw]);
    const rendered = findRow("AAA").getAttribute("title") ?? "";
    expect(rendered).toContain("value ₹1769.7Cr");
    expect(rendered).toContain("volume 2,21,73,759");
    expect(rendered).not.toContain("17696877057.9");
  });

  test("tooltip formats a USD row in dollars from the row currency, not the universe default", () => {
    const raw = row("AAA", {
      relativeVolume: 2,
      valueTraded: 1_234_000_000,
      volume: 5000,
      currency: "USD",
    });
    expect(relVolTooltip(raw, "INR")).toContain("value $1.2B");
    expect(relVolTooltip(raw)).toContain("volume 5,000");
  });

  test("single row with null change keeps 100% geometry and a neutral dot", () => {
    renderView([row("ONLY", { relativeVolume: 2, change: null })]);
    const only = findRow("ONLY");
    expect(within(only).getByTestId("relvol-dot")).toHaveAttribute("data-dot-pct", "100.000%");
    expect(within(only).getByTestId("relvol-dot")).toHaveAttribute("data-dot-color", VIZ_SCALE_PNL[4]);
    expect(screen.getByTestId("relvol-threshold-label")).toHaveAttribute("data-threshold-label-pct", "94.000%");
  });
});

describe("rel-vol helpers", () => {
  test("selection drops nulls and limits to the top 50", () => {
    const rows = Array.from({ length: REL_VOL_LIMIT + 2 }, (_, i) =>
      row(`S${String(i).padStart(3, "0")}`, { relativeVolume: i + 1 }),
    ).concat(row("NULL", { relativeVolume: null }));
    const selected = selectRelVolRows(rows);
    expect(selected).toHaveLength(REL_VOL_LIMIT);
    expect(selected[0].relativeVolume).toBe(REL_VOL_LIMIT + 2);
    expect(selected.every((item) => (item.relativeVolume ?? 0) >= 3)).toBe(true);
  });

  test("filter thresholds use ≥ and 'all' is a no-op", () => {
    expect(filterRelVolRows(ROWS, "gte2").map((r) => r.symbol)).toEqual(["AAA", "BBB"]);
    expect(filterRelVolRows(ROWS, "gte3").map((r) => r.symbol)).toEqual(["AAA"]);
    expect(filterRelVolRows(ROWS, "all")).toEqual(ROWS);
  });

  test("formatting and geometry helpers are finite and clamped", () => {
    expect(formatRelVol(3.42)).toBe("3.4×");
    expect(formatRelVol(null)).toBe("n/a");
    expect(formatChange(-0.0001)).toBe("0.00%");
    expect(formatChange(1.25)).toBe("+1.25%");
    expect(formatChange(null)).toBe("—");
    expect(formatChange(undefined as unknown as number)).toBe("—");
    expect(formatChange(Number.NaN)).toBe("—");
    expect(relVolColor(null, Number.NaN)).toBe(VIZ_SCALE_PNL[4]);
    expect(relVolPct(3.4, 3.4)).toBe(100);
    expect(relVolPct(5, 3.4)).toBe(100);
    expect(relVolPct(null, 3.4)).toBe(0);
  });

  test("the P&L ramp never inverts gain/loss and null change is neutral", () => {
    expect(relVolColor(5, 5)).toBe(VIZ_SCALE_PNL[8]);
    expect(relVolColor(-5, 5)).toBe(VIZ_SCALE_PNL[0]);
    expect(relVolColor(0, 5)).toBe(VIZ_SCALE_PNL[4]);
    expect(relVolColor(null, 5)).toBe(VIZ_SCALE_PNL[4]);
    expect(normColor(VIZ_UP)).not.toBe(normColor(VIZ_DOWN));
  });

  test("text ink uses semantic tokens while the dot keeps its ramp hue", () => {
    expect(relVolTextColor(2.5)).toBe(VIZ_UP);
    expect(relVolTextColor(-3)).toBe(VIZ_DOWN);
    expect(relVolTextColor(0)).toBe(VIZ_TEXT);
    expect(relVolTextColor(null)).toBe(VIZ_TEXT);
    expect(relVolColor(2.5, 3)).toBe(VIZ_SCALE_PNL[7]);
    expect(relVolColor(-3, 3)).toBe(VIZ_SCALE_PNL[0]);
  });

  test("each change-text ink clears the 4.5:1 floor on VIZ_BG", () => {
    const inks = [
      ["gain", VIZ_UP],
      ["loss", VIZ_DOWN],
      ["flat", VIZ_TEXT],
    ] as const;
    for (const [name, ink] of inks) {
      const ratio = contrastRatio(ink, VIZ_BG);
      expect(ratio, `${name} ${ink} on ${VIZ_BG} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
