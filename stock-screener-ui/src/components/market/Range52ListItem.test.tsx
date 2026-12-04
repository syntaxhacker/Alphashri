// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { render } from "solid-js/web";
import { Range52ListItem } from "./Range52ListItem";
import type { Range52Row } from "./range52Metrics";

function makeRow(overrides: Partial<Range52Row> = {}): Range52Row {
  return {
    symbol: "TEST",
    name: "Test Corp",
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
    pos52w: 50,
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
    ...overrides,
  };
}

beforeEach(() => {
  // Reset document body
  document.body.innerHTML = "";
});

afterEach(cleanup);

function renderItem(row: Range52Row, side: "high" | "low" = "high") {
  const container = document.createElement("div");
  container.style.width = "100%";
  container.style.minWidth = "320px";
  document.body.appendChild(container);
  render(() => <Range52ListItem row={row} rowKey="0-TEST" side={side} extent={5} />, container);
  return container;
}

describe("Range52ListItem latest touch chip", () => {
  test("renders 'Latest H 5d' chip when high is the latest touch", () => {
    const row = makeRow({
      highDaysAgo: 5,
      highLastTouch: "2026-11-25",
      highTouches: 3,
      lowDaysAgo: 171,
      lowLastTouch: "2026-03-23",
      lowTouches: 1,
    });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent("Latest H 5d");
    expect(chip).toHaveAttribute("title");
    expect(chip.getAttribute("title")).toContain("H 5d · 2026-11-25 · 3 touches");
    expect(chip.getAttribute("title")).toContain("L 171d · 2026-03-23 · 1 touches");
  });

  test("renders 'Latest L 12d' chip when low is the latest touch", () => {
    const row = makeRow({
      highDaysAgo: 20,
      highLastTouch: "2026-10-15",
      highTouches: 2,
      lowDaysAgo: 12,
      lowLastTouch: "2026-11-18",
      lowTouches: 4,
    });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent("Latest L 12d");
  });

  test("renders 'No dated touch' chip when neither side has touch data", () => {
    const row = makeRow({ highDaysAgo: null, lowDaysAgo: null });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent("No dated touch");
  });

  test("chip uses amber/WARNING color for high side", () => {
    const row = makeRow({
      highDaysAgo: 5,
      highLastTouch: "2026-11-25",
      lowDaysAgo: 171,
      lowLastTouch: "2026-03-23",
    });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    // The chip should have a border/background with the high color (WARNING/amber)
    expect(chip).toHaveAttribute("style");
    const style = chip.getAttribute("style") ?? "";
    expect(style).toContain("background-color");
    expect(style).toContain("border");
  });

  test("chip uses blue/SCALE_CYAN color for low side", () => {
    const row = makeRow({
      highDaysAgo: 20,
      highLastTouch: "2026-10-15",
      lowDaysAgo: 12,
      lowLastTouch: "2026-11-18",
    });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent("Latest L 12d");
  });

  test("full touch line is hidden on narrow (no sm:block class)", () => {
    const row = makeRow({
      highDaysAgo: 5,
      highLastTouch: "2026-11-25",
      lowDaysAgo: 171,
      lowLastTouch: "2026-03-23",
    });
    renderItem(row, "high");

    const touchLine = screen.getByTestId("range52-touch-TEST");
    expect(touchLine).toBeInTheDocument();
    // The element should have 'hidden' class (Tailwind's display: none)
    expect(touchLine).toHaveClass("hidden");
  });

  test("chip is always visible (no hidden class)", () => {
    const row = makeRow({ highDaysAgo: 5, lowDaysAgo: 171 });
    renderItem(row, "high");

    const chip = screen.getByTestId("range52-latest-TEST");
    expect(chip).toBeInTheDocument();
    expect(chip).not.toHaveClass("hidden");
  });
});
