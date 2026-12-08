// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { VIZ_PANEL, VIZ_SCALE_PNL } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import { Range52Histogram, range52HistogramBinColor } from "./Range52Histogram";
import type { Range52Row } from "./range52Metrics";

function makeRow(symbol: string, pos52w: number): Range52Row {
  return {
    symbol,
    name: `${symbol} Corp`,
    sector: "Technology",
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
    high52w: 120,
    low52w: 80,
    pos52w,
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
    volume: 1000,
    avgVolume: 1000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: -16.66,
    from52wLowPct: 25,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    currency: "INR",
    logoid: null,
    highDaysAgo: null,
    lowDaysAgo: null,
    highTouches: null,
    lowTouches: null,
    highLastTouch: null,
    lowLastTouch: null,
  };
}

// Bins: 0→2 (pos 2, 8), 4→1 (45), 5→1 (55), 9→2 (92, 100); median 50, total 6.
const ROWS = [
  makeRow("A", 2),
  makeRow("B", 8),
  makeRow("C", 45),
  makeRow("D", 55),
  makeRow("E", 92),
  makeRow("F", 100),
];

function renderHistogram() {
  renderWithProviders(() => <Range52Histogram rows={ROWS} />);
}

const bin = (index: number) => screen.getByTestId(`range52-histogram-bin-${index}`);
const bar = (index: number) => screen.getByTestId(`range52-histogram-bar-${index}`);
const detail = () => screen.getByTestId("range52-histogram-detail");

afterEach(cleanup);

describe("Range52Histogram", () => {
  test("colours each bin from its nearest VIZ_SCALE_PNL stop (red low → green high)", () => {
    renderHistogram();

    const expectedStops = [0, 1, 2, 3, 4, 4, 5, 6, 7, 8];
    for (const [index, stop] of expectedStops.entries()) {
      expect(bar(index)).toHaveAttribute("data-bin-color", VIZ_SCALE_PNL[stop]);
      expect(range52HistogramBinColor(index)).toBe(VIZ_SCALE_PNL[stop]);
    }
    expect(bar(0)).toHaveAttribute("data-bin-color", VIZ_SCALE_PNL[0]);
    expect(bar(9)).toHaveAttribute("data-bin-color", VIZ_SCALE_PNL[8]);
    expect(bar(4)).toHaveAttribute("data-bin-color", VIZ_SCALE_PNL[4]);
    expect(bar(5)).toHaveAttribute("data-bin-color", VIZ_SCALE_PNL[4]);
  });

  test("every bin button carries the shared inset focus ring and no inline box-shadow overriding it", () => {
    renderHistogram();

    // The ring paints via box-shadow; an inline box-shadow (the old pinned
    // paint) overrides it wholesale, leaving keyboard focus invisible.
    for (let index = 0; index < 10; index += 1) {
      const el = bin(index);
      expect(el.className, `bin-${index}`).toContain("focus-visible:ring-inset");
      expect(el.className, `bin-${index}`).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
      expect(el.className, `bin-${index}`).toContain("focus-visible:ring-2");
      expect(el.style.boxShadow, `bin-${index}`).toBe("");
    }
    // Pinned paint is class-based now, so focus ring and pin coexist.
    fireEvent.click(bin(0));
    expect(bin(0)).toHaveAttribute("data-pinned", "true");
    expect(bin(0).className).toContain("shadow-[inset_0_0_0_2px_var(--color-fin-text)]");
    expect(bin(0).style.boxShadow).toBe("");
  });

  test("keeps the median marker, count header, 0/100 axis and bin heights", () => {
    renderHistogram();

    expect(screen.getByTestId("range52-histogram-count")).toHaveTextContent("6 stocks · median 50%");
    expect(screen.getByTestId("range52-histogram-median")).toHaveAttribute("data-median", "50.00");
    const panel = screen.getByTestId("range52-histogram-panel");
    expect(panel).toHaveTextContent("0");
    expect(panel).toHaveTextContent("100");
    expect(bar(0)).toHaveAttribute("data-count", "2");
    expect(bar(0)).toHaveStyle({ height: "100.0%" });
    expect(bar(1)).toHaveStyle({ height: "2px" });
    expect(detail()).toHaveTextContent("Median 50% · 6 stocks");
    // Bar heights are counts against a visible scale, not decoration: the
    // tallest bin is labelled and the linear axis carries its midpoint tick.
    expect(screen.getByTestId("range52-histogram-max")).toHaveTextContent("2 max per bin");
    expect(screen.getByTestId("range52-histogram-axis-mid")).toHaveTextContent("50");
  });

  test("narrow histogram collapses secondary rows so list rows can peek at 390px", () => {
    renderHistogram();
    // Bars are shorter below sm, and the max/legend/axis rows collapse
    // entirely (wrapper hidden, reappearing at sm+) — the in-frame scale
    // (axis 0/50/100 + median detail) survives in the detail line.
    const rail = screen.getByTestId("range52-histogram");
    expect(rail.className).toContain("h-8");
    expect(rail.className).toContain("sm:h-12");
    for (const testId of ["range52-histogram-max-row", "range52-histogram-legend-row", "range52-histogram-axis-row"]) {
      const row = screen.getByTestId(testId);
      expect(row.className).toContain("hidden");
      expect(row.className).toContain("sm:block");
    }
    const panel = screen.getByTestId("range52-histogram-panel");
    expect(panel.className).toContain("py-1");
    expect(panel.className).toContain("sm:py-2");
  });

  test("legend names the ordered colour scale and the bin width in-frame", () => {
    renderHistogram();

    const legend = screen.getByTestId("range52-histogram-legend");
    for (let index = 0; index < 10; index += 1) {
      expect(screen.getByTestId(`range52-histogram-legend-${index}`)).toHaveAttribute(
        "data-bin-color",
        range52HistogramBinColor(index),
      );
    }
    expect(legend.textContent).toContain("near low");
    expect(legend.textContent).toContain("near high");
    expect(screen.getByTestId("range52-histogram-max")).toHaveTextContent("10%-wide bins");
    // End labels pin the ramp direction: low position left, high right.
    expect(screen.getByTestId("range52-histogram-legend-low")).toHaveTextContent("0% near low");
    expect(screen.getByTestId("range52-histogram-legend-high")).toHaveTextContent("100% near high");
  });

  test("median tick carries an in-plot label at the median position", () => {
    renderHistogram();

    const label = screen.getByTestId("range52-histogram-median-label");
    expect(label).toHaveTextContent("median 50%");
    expect(label.style.left).toBe("50.00%");
    expect(label.style.transform).toContain("-50%");
    // The tick stays decorative: the label is the readable median, the tick
    // itself remains aria-hidden.
    expect(screen.getByTestId("range52-histogram-median")).toHaveAttribute("aria-hidden", "true");
  });

  test("a single stock reads '1 stock', never '1 stocks', in header and detail", () => {
    renderWithProviders(() => <Range52Histogram rows={[makeRow("ONLY", 50)]} />);

    expect(screen.getByTestId("range52-histogram-count")).toHaveTextContent("1 stock · median 50%");
    expect(detail()).toHaveTextContent("Median 50% · 1 stock");
    fireEvent.mouseEnter(bin(5));
    expect(detail()).toHaveTextContent("50–60% of range · 1 of 1 stock (100%)");
    expect(document.body.textContent).not.toContain("1 stocks");
  });

  test("bins are native buttons with position/count aria-labels and a focus ring", () => {
    renderHistogram();

    const mid = bin(4);
    expect(mid.tagName).toBe("BUTTON");
    expect(mid).toHaveAttribute("aria-label", "40 to 50 percent of range, 1 stock");
    expect(mid).toHaveAttribute("aria-pressed", "false");
    // Shared inset ring vocabulary (was ad-hoc ring-1/fin-text, overridden
    // by the old inline pinned box-shadow — see the ring test above).
    expect(mid).toHaveClass(
      "focus-visible:ring-2",
      "focus-visible:ring-inset",
      "focus-visible:ring-[var(--color-fin-state-focus)]",
    );
  });

  test("the bin rail is an announced group and the median marker is decorative", () => {
    renderHistogram();

    const rail = screen.getByTestId("range52-histogram");
    expect(rail).toHaveAttribute("role", "group");
    expect(rail).toHaveAccessibleName(/52-week position histogram/i);
    expect(screen.getByTestId("range52-histogram-median")).toHaveAttribute("aria-hidden", "true");
  });

  test("every bin bar clears the 3:1 meaningful-graphic floor on the panel", () => {
    renderHistogram();

    for (let index = 0; index < 10; index += 1) {
      expect(contrastRatio(range52HistogramBinColor(index), VIZ_PANEL)).toBeGreaterThanOrEqual(3);
    }
  });

  test("hover peeks the bin detail and leaving reverts to the median summary", () => {
    renderHistogram();

    fireEvent.mouseEnter(bin(4));
    expect(detail()).toHaveTextContent("40–50% of range · 1 of 6 stocks (17%)");

    fireEvent.mouseLeave(bin(4));
    expect(detail()).toHaveTextContent("Median 50% · 6 stocks");
  });

  test("focus peeks the bin detail and blur reverts", () => {
    renderHistogram();

    fireEvent.focus(bin(9));
    expect(detail()).toHaveTextContent("90–100% of range · 2 of 6 stocks (33%)");

    fireEvent.blur(bin(9));
    expect(detail()).toHaveTextContent("Median 50% · 6 stocks");
  });

  test("click pins a bin (detail sticks after leave) and clicking again clears", () => {
    renderHistogram();

    fireEvent.click(bin(4));
    expect(bin(4)).toHaveAttribute("aria-pressed", "true");
    expect(bin(4)).toHaveAttribute("data-pinned", "true");
    expect(screen.getByTestId("range52-histogram-clear")).toHaveTextContent("clear");

    fireEvent.mouseEnter(bin(9));
    expect(detail()).toHaveTextContent("90–100% of range · 2 of 6 stocks (33%)");
    fireEvent.mouseLeave(bin(9));
    expect(detail()).toHaveTextContent("40–50% of range · 1 of 6 stocks (17%)");

    fireEvent.click(bin(4));
    expect(bin(4)).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("range52-histogram-clear")).not.toBeInTheDocument();
    expect(detail()).toHaveTextContent("Median 50% · 6 stocks");
  });

  test("the clear affordance unpins without a second bin click", () => {
    renderHistogram();

    fireEvent.click(bin(9));
    expect(bin(9)).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("range52-histogram-clear"));
    expect(bin(9)).toHaveAttribute("aria-pressed", "false");
    expect(detail()).toHaveTextContent("Median 50% · 6 stocks");
  });

  test("Enter on a focused bin pins it, Escape while focused clears", () => {
    renderHistogram();
    const target = bin(5);

    target.focus();
    // Native <button>: Enter activates via click in browsers (user-event is
    // banned by the no-react guard; NavLink.test.tsx uses the same idiom).
    fireEvent.keyDown(target, { key: "Enter" });
    fireEvent.click(target);
    expect(target).toHaveAttribute("aria-pressed", "true");
    expect(detail()).toHaveTextContent("50–60% of range · 1 of 6 stocks (17%)");

    fireEvent.keyDown(target, { key: "Escape" });
    expect(target).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("range52-histogram-clear")).not.toBeInTheDocument();
  });

  // Empty bins are peekable but cannot pin: focusable + aria-disabled, so the
  // "0 stocks" detail is reachable by keyboard while a pin has nothing to show.
  test("empty bins peek 0 stocks with aria-disabled and never pin", () => {
    renderHistogram();
    const empty = bin(1);

    expect(empty).toHaveAttribute("aria-disabled", "true");
    expect(empty).not.toHaveAttribute("disabled");
    expect(empty).toHaveAttribute("aria-label", "10 to 20 percent of range, 0 stocks");

    fireEvent.mouseEnter(empty);
    expect(detail()).toHaveTextContent("10–20% of range · 0 of 6 stocks (0%)");

    fireEvent.click(empty);
    expect(empty).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("range52-histogram-clear")).not.toBeInTheDocument();
  });
});
